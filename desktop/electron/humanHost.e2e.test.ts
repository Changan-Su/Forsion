import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { vaultSync, type VsResult } from '../frontend/src/sync/v2/client'
import { forsionTokenUserId } from '../../tangu-agent/src/contracts/forsionAccount'

const engineUrl = 'http://engine.test'
const localToken = 'local-engine-token'
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const read = (file: string) => readFileSync(file, 'utf8')
function value<T>(reply: VsResult<T>) {
  if (!reply.ok) throw Error(reply.error)
  return reply.value
}

// Use Extend's Vitest source modules, including its content server, but never boot its host double.
async function loadExtend() {
  const sibling = resolve(__dirname, '../../../Forsion-Extend')
  const dir = process.env.EXTEND_DIR ? resolve(process.env.EXTEND_DIR)
    : existsSync(sibling) ? sibling : resolve(__dirname, '../../../../Forsion-Extend')
  const load = (file: string) => import(/* @vite-ignore */ join(dir, file))
  if (!existsSync(join(dir, 'test/fixtures/humanJourney.ts'))) {
    throw Error('Set EXTEND_DIR to a Forsion-Extend source checkout with the Human journey fixtures')
  }
  const manifest = JSON.parse(read(join(dir, 'manifest.json')))
  if (manifest.id !== 'forsion-extend' || !manifest.version) throw Error('Invalid Extend manifest')
  const version = process.env.EXTEND_VERSION ?? manifest.version
  console.info(`Extend manifest ${manifest.version}` + (process.env.EXTEND_VERSION === undefined ? '' : `. Simulating loaded version ${version}.`))
  // Same seam as humanJourneys: retain real directory stats, omit macOS's external volume probe.
  const identity = await load('src/desktop/directoryIdentity.ts')
  const readIdentity = identity.readDirectoryIdentity
  vi.spyOn(identity, 'readDirectoryIdentity').mockImplementation(root => readIdentity(root, async () => undefined))
  const { setCoreHost } = await load('src/core/host.ts')
  const { nodeCoreHost, setAmadeusWriteLock } = await load('src/desktop/nodeHost.ts')
  setCoreHost(nodeCoreHost)
  const { registerVaultSync } = await load('src/desktop/sync/ipc.ts')
  const fixture = await load('test/fixtures/humanJourney.ts')
  return { version, fixture, registerVaultSync, setAmadeusWriteLock }
}

// As in the engine's humanSettingsRoutes test, dispatch synchronously into Express.
// This also lets a calendar PUT contend while the host's synchronous commit holds the lock.
async function startEngine(creds: { cloudUrl: string; token: string }) {
  const { configureTangu } = await import('../../tangu-agent/src/seams/runtime')
  const { createTanguProfile } = await import('../../tangu-agent/src/profiles/index')
  const { createSqliteHost } = await import('../../tangu-agent/src/adapters/standalone/sqliteHost')
  const { createHttpBrain } = await import('../../tangu-agent/src/adapters/standalone/httpBrain')
  const { createNoopBilling } = await import('../../tangu-agent/src/adapters/standalone/noopBilling')
  const { toSqliteDDL } = await import('../../tangu-agent/src/core/dialectDDL')
  const { STANDALONE_SCHEMA } = await import('../../tangu-agent/src/db/schemaStandalone')
  const { runMigration } = await import('../../tangu-agent/src/db/migrate')
  const { default: human } = await import('../../tangu-agent/src/routes/human')
  const { default: memory } = await import('../../tangu-agent/src/routes/memory')
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken, userId: 'local' })
  onTestFinished(() => { db.close() })
  db.exec(toSqliteDDL(STANDALONE_SCHEMA))
  configureTangu({ host, brain: createHttpBrain(creds), billing: createNoopBilling(), profile: createTanguProfile({ sandboxMode: 'none' }) })
  await runMigration()
  const express = createRequire(import.meta.url)('../../tangu-agent/node_modules/express')
  const app = express()
  app.use(human)
  app.use(memory)
  const requests: string[] = []
  function dispatch(url: URL, init: RequestInit) {
    const req = new IncomingMessage(new Socket())
    req.url = url.pathname + url.search
    req.method = init.method ?? 'GET'
    req.headers = Object.fromEntries(new Headers(init.headers))
    if (req.headers['content-type'] === 'application/json' && init.body) Object.assign(req, { body: JSON.parse(String(init.body)) })
    const res = new ServerResponse(req)
    return new Promise<Response>((resolve, reject) => {
      res.end = ((chunk: string | Buffer) => {
        requests.push(`${req.method} ${url.pathname} ${res.statusCode}`)
        resolve(new Response(chunk.toString(), { status: res.statusCode, headers: res.getHeaders() as HeadersInit }))
        return res
      }) as typeof res.end
      app(req, res, (error?: Error) => reject(error ?? Error(`Unmatched engine route ${req.url}`)))
    })
  }
  const cloud = globalThis.fetch // fakeHumanServer installed this transport.
  vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    if (url.origin === engineUrl) return dispatch(url, init)
    if (url.origin !== creds.cloudUrl) throw Error(`Unexpected origin ${url.origin}`)
    return cloud(input, init)
  })
  function put(path: string, data: unknown, version: string | null, accountKey?: string) {
    return fetch(engineUrl + '/agent/' + path, {
      method: 'PUT', body: JSON.stringify({ data, version }),
      headers: { Authorization: 'Bearer ' + localToken, 'Content-Type': 'application/json', ...(accountKey && { 'X-Forsion-Account': accountKey }) },
    })
  }
  return { requests, put }
}

it.skipIf(process.env.HUMAN_HOST_E2E !== '1').each([
  { scenario: 'no V2', hasV2: false, resume: false },
  { scenario: 'pre-existing V2 with mirror keep', hasV2: true, resume: false },
  { scenario: 'resume after handover on the previous host', hasV2: true, resume: true },
])('migrates the legacy Human library through Genesis and the engine ($scenario)', async ({ hasV2, resume }) => {
  vi.resetModules() // Each migration has its own home, config cache and engine.
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'human-host-')))
  onTestFinished(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    rmSync(temp, { recursive: true, force: true })
  })
  const home = join(temp, 'home'), data = join(home, 'tangu'), human = join(data, 'human')
  const workspace = join(temp, 'work'), vault = join(workspace, 'Amadeus'), entry = join(temp, 'entry')
  const output = join(temp, 'exports'), alias = join(temp, 'alias')
  for (const dir of [human, join(data, 'agents', 'agent-one'), vault, entry, output]) mkdirSync(dir, { recursive: true })
  symlinkSync(home, alias, 'junction')
  vi.stubEnv('HOME', temp)
  vi.stubEnv('USERPROFILE', temp)
  vi.stubEnv('TANGU_HOME', data)
  vi.stubEnv('TANGU_MULTI_ACCOUNT', undefined)
  vi.stubEnv('FORSION_DEFAULT_CALENDAR', undefined)
  vi.stubEnv('FORSION_WORKSPACE_DIR', workspace)
  vi.doMock('electron', () => ({
    app: { getPath: () => home }, ipcMain: { handle() {} }, BrowserWindow: { getAllWindows: () => [] },
  }))
  const negative = process.env.HUMAN_HOST_NEG ?? ''
  if (!['', 'drop-drained', 'ignore-owned', 'skip-fold'].includes(negative)) throw Error('HUMAN_HOST_NEG must be drop-drained, ignore-owned or skip-fold')
  const { fixture, version, registerVaultSync, setAmadeusWriteLock } = await loadExtend()
  const { origin, token, account, profile, cal, settings, oldDb } = fixture
  const cloud = fixture.fakeHumanServer()
  const creds = { cloudUrl: origin, token }
  const engine = await startEngine(creds)
  const paths = await import('./forsionHome')
  paths.bindFolderUnitWorkspace(workspace)
  expect([paths.forsionHomeDir(), paths.tanguDataDir(), paths.defaultWorkspaceDir()]).toEqual([home, data, workspace])
  const { saveTanguCreds, loadTanguCreds } = await import('./forsionAuth')
  saveTanguCreds(creds)
  const cfg = await import('./amadeus/settings')
  expect(cfg.currentCloudAccountId()).toBe(account)
  const { setAgentSyncPermission, cloudAccountScope, contentSyncOwnership } = await import('../../tangu-agent/src/services/cloudSyncAccount')
  const scope = cloudAccountScope(origin, forsionTokenUserId(token)!)
  writeFileSync(join(data, 'agents/agent-one/config.toml'), 'name = "Test agent"\n')
  setAgentSyncPermission('agent-one', scope, true, true)
  await cfg.writeConfig({ cloudSync: { enabled: true, vaultId: 'test-vault' }, entrySync: [{ vaultRoot: entry, cloudName: 'Notes', entries: [] }] })
  const other = join(temp, 'v2-entry')
  const stored = hasV2 ? { entryRoots: [other], mirror: 'keep' as const, human: 'engine' as const } : null
  if (stored) {
    mkdirSync(other)
    await cfg.writeSyncOwnershipV2(account, stored)
  }
  const baseline = fixture.database({ a: 'one' })
  const remote = cloud.cloud(cal, baseline)
  const ledger = fixture.legacyInput(cal, {}, baseline, { account, id: remote.id, version: remote.version })
  await ledger.before({ home, workspace, human })
  const original = 'Local profile\n'
  writeFileSync(join(data, profile), original)
  writeFileSync(join(data, cal), oldDb)
  writeFileSync(join(human, 'AGENT.md'), 'Local instructions\n')
  cloud.cloud(profile, 'Cloud profile\n')

  const { createLegacyHumanGate, LEGACY_HUMAN_RECORD } = await import('./legacyHumanGate')
  const { createContentSyncHost } = await import('./createContentSyncHost')
  const { createSyncTargets } = await import('./syncTargets')
  const { readMaskedAmadeusConfig } = await import('./contentSyncHost')
  const legacy = await import('./legacySyncOwnership')
  // Reproduce the old get and bump preference for stored V2 without changing the mask or the ledger.
  const synthesize = legacy.legacySyncOwnership
  const oldHost = resume || (hasV2 && negative === 'skip-fold')
    ? vi.spyOn(legacy, 'legacySyncOwnership').mockImplementation((roots, v2) => v2 ?? synthesize(roots))
    : undefined
  const masked = () => readMaskedAmadeusConfig({
    readConfig: cfg.readConfig, looseReadFailed: cfg.looseConfigReadFailed,
    readV2: cfg.readSyncOwnershipV2, legacyOwned: legacy.contentSyncOwnedStrict,
  })
  const gate = createLegacyHumanGate(paths.forsionHomeDir)
  gate.setLoadedExtend(version)
  const retire = vi.spyOn(gate, 'retire')
  const sync = createContentSyncHost({
    gate, workspaceDir: paths.defaultWorkspaceDir, accountId: cfg.currentCloudAccountId,
    dataDir: () => join(alias, 'tangu'), // Extend canonicalizes this path before committing.
    engineToken: () => localToken, backendStatus: () => ({ state: 'ready', url: engineUrl }),
    ensureBackend: async () => { throw Error('Unexpected restart') }, loadConfig: async () => ({ mode: 'managed' }),
    stopSync: () => undefined, restartSync: () => undefined, trash: async () => { throw Error('Unexpected trash') },
  })
  const before = await masked()
  expect(contentSyncOwnership(scope)).toEqual({ human: false, agents: false })
  expect(before).toMatchObject({ cloudSync: { enabled: false }, entrySync: [] })
  expect(await cfg.readSyncOwnershipV2(account)).toEqual(stored)
  const claim = await sync.ownership.get(account)
  const roots = hasV2 ? [entry, other].sort() : [entry]
  expect.soft(claim, 'effective ownership before handover').toEqual(resume ? stored : { entryRoots: roots, mirror: 'off', human: hasV2 ? 'engine' : 'content' })
  const generation = (claim.humanGeneration ?? 0) + 1
  const expected = { entryRoots: roots, mirror: 'off', human: 'content', humanGeneration: generation }
  const consent = vi.spyOn(sync.agentFiles, 'humanConsent')
  const handover = vi.fn(sync.ownership.handoverHuman!)
  sync.ownership.handoverHuman = async id => {
    // Only the bump reads .owned during handover. Leave discovery and the ledger itself intact.
    if (!hasV2 && negative === 'ignore-owned') vi.spyOn(legacy, 'contentSyncOwnedStrict').mockReturnValueOnce(false)
    const receipt = await handover(id)
    // A later get can repair a bad bump, so inspect the raw record before Extend validates the receipt.
    if (!resume) {
      expect.soft(legacy.contentSyncOwnedStrict(account)).toBe(true)
      expect.soft(await masked(), 'old-sync mask at handover').toEqual(before)
      expect.soft(await cfg.readSyncOwnershipV2(account), 'persisted mask at handover').toEqual(expected)
    }
    if (resume || negative !== 'drop-drained') return receipt
    const damaged = { ...receipt }
    Reflect.deleteProperty(damaged, 'drained')
    return damaged
  }
  type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>
  const handlers = new Map<string, Handler>()
  const host = {
    homeDir: paths.forsionHomeDir, readCreds: loadTanguCreds, accountId: cfg.currentCloudAccountId,
    handle: (name: string, fn: Handler) => handlers.set(name, fn),
    syncRecords: { append() {} }, log: console.info, appVersion: () => 'test', isTrustedSender: () => true,
    syncTargets: createSyncTargets(), contentSync: { ...sync, libraryKinds: ['human'] },
  }
  setAmadeusWriteLock(host.contentSync.withWriteLock)
  const key = sha(account).slice(0, 32), partition = join(human, '.account-settings', key)
  const kindsFile = join(home, 'vault-sync', sha(account), 'kinds.json')
  const unit = async () => (await fixture.readSide({ kindsFile })).units.human
  const prefs = {
    version: 2, name: 'calendar-settings',
    columns: [{ id: 'k', name: 'key', type: 'text' }, { id: 'v', name: 'value', type: 'text' }],
    rows: [{ id: 's1234567890abcdef', cells: { k: 'theme', v: 'light' } }],
  }
  // The migration has reserved a missing partition. Its first write comes from the engine.
  const writeSettings = vi.fn(async () => {
    expect(existsSync(partition)).toBe(false)
    expect((await host.syncTargets.strictSyncRoots!()).roots).toContain(partition)
    const response = await engine.put(settings, prefs, null, key)
    expect(response.headers.get('X-Forsion-Account')).toBe(key)
    expect(await response.json()).toMatchObject({ ok: true })
  })
  // Keep unrelated vault discovery and heartbeats offline, as in Extend's journeys.
  const offline = async () => { throw Object.assign(Error('offline'), { status: 0 }) }
  const api = { snapshot: () => ({ account, api }), libraries: offline, libraryList: offline, devices: async () => [], putDevice: async () => {} }
  const boot = (humanCrash: (at: string) => Promise<void>) => registerVaultSync(host, {
    api: () => api, watch: false, startDelayMs: 1e9, heartbeatMs: 1e9, humanCrash,
  })
  if (resume) {
    const interrupted = boot(async at => { if (at === 'copy-state') throw Error('interrupted after handover') })
    try {
      await interrupted.started
      const { migration } = await fixture.readSide({ kindsFile })
      expect(migration.steps).toContainEqual(expect.objectContaining({ name: 'handover', done: true }))
      expect(migration.steps.at(-1)).toMatchObject({ name: 'freeze', done: false })
      expect(legacy.contentSyncOwnedStrict(account)).toBe(true)
      expect(await cfg.readSyncOwnershipV2(account)).toEqual({ ...stored, human: 'content', humanGeneration: generation })
    } finally { await interrupted.close() }
    oldHost!.mockRestore()
    handover.mockClear()
    // Inspect the move itself. A later cold-start ownership check can request another handover.
    const atMove = vi.fn(async () => ({
      handovers: handover.mock.calls.length, ownership: await cfg.readSyncOwnershipV2(account), mask: await masked(),
    }))
    const resumed = boot(async at => { if (at === 'legacy-renamed') await atMove() })
    try {
      await resumed.started
      expect(atMove).toHaveBeenCalledOnce()
      expect(await atMove.mock.results[0].value).toEqual({ handovers: 0, ownership: expected, mask: before })
      expect(existsSync(fixture.legacyFile(home, account))).toBe(false)
      expect(await masked()).toEqual(before)
    } finally { await resumed.close() }
    return
  }
  const rt = boot(async at => { if (at === 'copy-state') await writeSettings() })
  try {
    await rt.started
    const cloudInvoke = (name: string, ...args: unknown[]) => handlers.get(name)!({}, ...args)
    vi.stubGlobal('window', { tangu: { cloudInvoke } })
    const view = async () => value(await vaultSync.get()).kinds?.human
    const first = await view()
    expect(consent, JSON.stringify(first)).toHaveBeenCalledWith(scope)
    expect(await consent.mock.results[0].value).toEqual({ master: null, agentShared: true })
    expect(handover, JSON.stringify(first)).toHaveBeenCalledExactlyOnceWith(account)
    expect(await handover.mock.results[0].value, 'Genesis handover receipt').toEqual({ generation, uncertain: [], drained: true })
    expect(engine.requests).toContain('POST /agent/sync/human-handover 200')
    expect(engine.requests).toContain('GET /agent/sync/content-owner 200')
    expect(contentSyncOwnership(scope)).toEqual({ human: true, agents: false })
    await writeSettings.mock.results[0]?.value // Surface failures caught by the migration runtime.
    const retirement = retire.mock.settledResults[0]
    if (retirement?.type === 'rejected') {
      const min = retire.mock.calls[0][0].minExtend
      if ((retirement.value as Error).message !== 'min_extend_above_loaded') throw retirement.value
      throw Error(`Legacy Human gate blocked Extend ${version} (minExtend ${min}, min_extend_above_loaded). Run EXTEND_VERSION=${min} npm run e2e:humanhost to simulate that loaded version.`)
    }
    expect(first, `Human migration after handover (${first?.reason ?? 'no reason'})`).toMatchObject({ state: 'running' })
    expect(writeSettings).toHaveBeenCalledOnce()
    expect(retire).toHaveBeenCalledOnce()
    expect(existsSync(fixture.legacyFile(home, account))).toBe(false)
    expect(legacy.contentSyncOwnedStrict(account)).toBe(false)
    expect(await masked(), 'old-sync mask after .owned ledger retirement').toEqual(before)
    expect(await cfg.readSyncOwnershipV2(account)).toEqual(expected)
    expect(await cfg.readConfig()).toMatchObject({ cloudSync: { enabled: true }, entrySync: [{ vaultRoot: entry }] })
    expect(JSON.parse(read(join(home, LEGACY_HUMAN_RECORD)))).toMatchObject({ minExtend: retire.mock.calls[0][0].minExtend })
    const { dev, ino } = statSync(partition)
    const bound = await unit()
    expect(bound).toMatchObject({
      state: 'bound', enabled: true, source: 'legacy', root: human, generation, firstRound: { paths: {} },
      settingsRoot: partition, settingsIdentity: { dev, ino }, migration: { settingsIdentity: { dev, ino }, handover: { generation, uncertain: [] } },
    })
    expect(engine.requests).toContain('PUT /agent/human/Settings/calendar.db 200')
    await rt.runNow('kind-human')
    expect(await view()).toMatchObject({ state: 'running', lastRound: { completed: true, failures: 0 } })
    expect((await unit()).firstRound).toBeNull()
    expect(engine.requests).toContain('POST /agent/sync/content-touched 200')
    expect(cloud.missingTickets).toEqual([])
    for (const [path, bytes] of Object.entries({
      [cal]: oldDb, [profile]: 'Cloud profile\nLocal profile\n', 'human/AGENT.md': 'Local instructions\n',
      [settings]: read(join(partition, 'calendar.db')),
    })) {
      expect(cloud.bytes.get(path), path).toBe(bytes)
      expect(cloud.node(path)).toMatchObject({ hash: sha(bytes), backing: { provider: 'agent-content', address: path } })
    }
    expect(JSON.parse(cloud.bytes.get(settings))).toEqual(prefs)
    expect(read(join(data, profile))).toBe(cloud.bytes.get(profile))

    const roots = await host.syncTargets.strictSyncRoots!()
    expect(roots.roots).toEqual(expect.arrayContaining([entry, human, partition]))
    const events = value(await vaultSync.recoveryList())
    const event = events.find(e => e.path === profile && e.side === 'local')
    expect(event).toMatchObject({ bindingId: 'kind-human', reason: 'first-contact' })
    const save = (destination: string) => vaultSync.humanRecovery({ eventId: event!.eventId, action: 'saveOriginal', destination })
    expect(await save(join(entry, 'original.md'))).toMatchObject({ ok: false, error: 'recovery_in_sync_root' })
    expect(existsSync(join(entry, 'original.md'))).toBe(false)
    const destination = join(output, 'original.md')
    expect(value(await save(destination))).toEqual({ saved: true, path: destination })
    expect(read(destination)).toBe(original)

    const calendar = join(data, cal), update = JSON.parse(fixture.database({ c: 'engine edit' }))
    const written = oldDb + '\n'
    let competing!: Promise<Response>
    await host.contentSync.withWriteLock(calendar, () => {
      writeFileSync(calendar, written)
      competing = engine.put(cal, update, sha(written))
    })
    const busy = await competing
    expect(busy.status).toBe(500)
    expect(await busy.json()).toMatchObject({ error: 'HUMAN_FAILED', detail: expect.stringContaining('locked by another writer') })
    expect(read(calendar)).toBe(written)
    expect((await engine.put(cal, update, sha(written))).status).toBe(200)
    expect(JSON.parse(read(calendar))).toEqual(update)
  } finally {
    await rt.close()
  }
}, 60_000)
