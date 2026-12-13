import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, promises as fs, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const env = vi.hoisted(() => ({ root: '', q: undefined as string | undefined }))
// Default = the real Q path (derived from the unmocked settings); a test may point it elsewhere.
vi.mock('./legacyCutoverRoots', async importOriginal => {
  const m = await importOriginal<typeof import('./legacyCutoverRoots')>()
  return { ...m, legacyCutoverRootsPath: () => env.q ?? m.legacyCutoverRootsPath() }
})
vi.mock('electron', () => ({ app: { getPath: () => env.root }, ipcMain: { handle() {} }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => env.root, tanguDataDir: () => join(env.root, 'data'),
  defaultWorkspaceDir: () => join(env.root, 'work'),
}))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('./syncRecordsIpc', () => ({ appendSyncRecord() {} }))
vi.mock('./contentSyncHost', () => ({ contentSyncOwned: () => false }))
import { createSyncTargets } from './syncTargets'
import { publishSyncRootConfig } from './syncRootAdmission'
import { writeConfig } from './amadeus/settings'

const path = (name: string) => join(env.root, name)
const dir = (name: string) => { mkdirSync(path(name), { recursive: true }); return path(name) }
const put = (name: string, value: unknown) => {
  const file = path(name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.tmp', typeof value === 'string' ? value : JSON.stringify(value))
  renameSync(file + '.tmp', file)
}
const registry = 'amadeus-config.json'
const scope = 'a'.repeat(64)
const snapshot = () => createSyncTargets().strictSyncRoots!()
beforeEach(() => {
  env.root = mkdtempSync(join(tmpdir(), 'sync-roots-'))
  env.q = undefined
  for (const name of ['work/Amadeus', 'data/human', 'data/agents']) dir(name)
})
afterEach(() => { vi.restoreAllMocks(); rmSync(env.root, { recursive: true, force: true }) })

describe('strictSyncRoots', () => {
  it('includes raw, removed, masked, paused, device, legacy and managed roots, keeping aliases', async () => {
    const entries = (name: string) => [{ vaultRoot: dir(name), entries: [] }]
    symlinkSync(dir('vault'), path('alias'), 'junction')
    put(registry, {
      vaults: [{ root: path('alias') }, { root: path('vault') }], lastVault: dir('last'), localVault: dir('local'), syncVault: dir('pin'),
      entrySync: entries('top'), legacyCloudState: { entrySync: entries('legacy') }, legacyCloudStateExtra: [{ entrySync: entries('extra') }],
      cloudAccounts: {
        a: { entrySync: entries('masked'), syncOwnershipV2: { human: 'content', mirror: 'off', entryRoots: [dir('masked'), dir('owned')] } },
        b: { entrySync: entries('other'), cloudSync: { enabled: false } },
      },
    })
    const binding = (name: string) => ({ root: dir(name), enabled: false, paused: true, target: { kind: 'penzor' } })
    put('vault-sync/' + scope + '.json', { version: 2, bindings: [binding('removed')] })
    put('vault-sync/' + scope + '/bindings.default.json', { version: 1, bindings: [binding('side')] })
    put('vault-sync/device.json', { version: 3, bindings: [{ ...binding('device'), target: { kind: 'remote', targetId: 'disk', dir: 'nested' } }] })
    put('vault-sync/roots.json', { version: 1, roots: [{ root: dir('oldHuman') }] })
    put('sync-targets.json', { version: 1, targets: { disk: { kind: 'folder', label: 'disk', section: { path: dir('disk') } } } })
    put('remotesync.json', { backend: 'off', folder: { path: dir('oldDisk') } })
    const mirrors = ['Amadeus Cloud', 'work/Amadeus Cloud', 'Amadeus Accounts/a/Cloud', 'Amadeus Accounts/b/Cloud']
    for (const name of [...mirrors, 'disk/nested', 'work/human']) dir(name)
    const result = await snapshot()
    expect(result.roots).toEqual(expect.arrayContaining([...mirrors, 'work', 'work/human', 'data/human', 'data/agents', 'alias', 'vault', 'last',
      'local', 'pin', 'top', 'legacy', 'extra', 'masked', 'owned', 'other', 'removed', 'side', 'oldHuman', 'device', 'disk', 'disk/nested', 'oldDisk'].map(path)))
    expect(result.version).toBeTruthy()
    expect(await snapshot()).toEqual(result)
  })
  it('changes revision even if the configured path changes back between observations', async () => {
    const a = { localVault: dir('first') }
    put(registry, a)
    const first = await snapshot()
    put(registry, { localVault: dir('second') })
    put(registry, a)
    const again = await snapshot()
    expect(again.roots).toEqual(first.roots)
    expect(again.version).not.toBe(first.version)
    renameSync(path('first'), path('old'))
    dir('first')
    expect((await snapshot()).version).not.toBe(again.version)
  })
  it('rejects a read failure instead of skipping an account', async () => {
    const file = 'vault-sync/' + scope + '.json'
    put(file, { version: 2, bindings: [] })
    const read = fs.readFile
    vi.spyOn(fs, 'readFile').mockImplementation(async (name, ...args) => {
      if (name === path(file)) throw Object.assign(Error('fixture'), { code: 'EACCES' })
      return read(name, ...args)
    })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('rejects changing configurations during collection', async () => {
    put(registry, { localVault: dir('first') })
    put('remotesync.json', {})
    const read = fs.readFile
    vi.spyOn(fs, 'readFile').mockImplementation(async (name, ...args) => {
      if (name === path('remotesync.json')) put(registry, { localVault: dir('second') })
      return read(name, ...args)
    })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('rejects a new entry root registered after the last registry read', async () => {
    put(registry, {})
    put('remotesync.json', {})
    const read = fs.readFile
    let reads = 0
    vi.spyOn(fs, 'readFile').mockImplementation(async (name, ...args) => {
      if (name === path('remotesync.json') && ++reads === 2) {
        put(registry, { entrySync: [{ vaultRoot: dir('late-entry'), entries: [] }] })
      }
      return read(name, ...args)
    })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    expect((await snapshot()).roots).toContain(path('late-entry'))
  })
  it('tracks disabled Human units and unfinished migrations across accounts, including aliases and revisions', async () => {
    const id = { dev: 1, ino: 2 }
    const book = 'vault-sync/' + scope + '/kinds.json'
    const other = 'vault-sync/' + 'b'.repeat(64) + '/kinds.json'
    const unit = {
      id: 'kind-human', state: 'bound', enabled: false, ask: null, paused: 'ledger-lost', generation: 1,
      source: 'none', handover: { generation: 1, at: 10 }, publishedAt: 11, firstRound: null,
      root: dir('retained'), rootIdentity: id, settingsRoot: dir('previous-settings'), settingsIdentity: id,
    }
    symlinkSync(dir('migrating'), path('migration-alias'), 'junction')
    const migration = {
      id: 'a'.repeat(36), source: 'none', enabled: true, ask: null, paused: false, live: false, steps: [],
      root: path('migration-alias'), rootIdentity: id, settingsRoot: dir('staging'), settingsIdentity: null,
    }
    const save = () => put(book, { version: 1, kinds: { human: { units: { human: unit } } } })
    save()
    put(other, { version: 1, kinds: { human: { migration, units: {} } } })
    const first = await snapshot()
    expect(first.roots).toEqual(expect.arrayContaining([unit.root, unit.settingsRoot, migration.root, migration.settingsRoot]))
    expect(await snapshot()).toEqual(first)
    unit.root = dir('relocated')
    save()
    const next = await snapshot()
    expect(next.roots).toContain(unit.root)
    expect(next.version).not.toBe(first.version)
    save()
    expect((await snapshot()).version).not.toBe(next.version)
    put(other, { version: 1, kinds: { human: { migration: { ...migration, settingsRoot: null }, units: {} } } })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it.each(['{', { version: 1, kinds: [] }, { version: 1, kinds: { human: { units: { human: { root: '/' } } } } },
    { version: 1, kinds: { human: { units: {}, migration: {} } } }])('refuses a damaged Human ledger %j', async raw => {
    put('vault-sync/' + scope + '/kinds.json', raw)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it.each([
    [registry, '{'], [registry, { vaultRegistryRecoveryPending: true }], [registry, { vaults: [{ root: 'relative' }] }],
    [registry, { cloudAccounts: { b: { entrySync: 'broken' } } }], ['vault-sync/device.json', { version: 2 }],
    ['vault-sync/device.json', { version: 2, bindings: [{ root: '/', target: { kind: 'remote', targetId: 'missing', dir: '' } }] }],
    ['sync-targets.json', ''], ['remotesync.json', { backend: 'folder' }], ['vault-sync/roots.json', { version: 1, roots: [null] }],
  ] as const)('rejects unreadable %s', async (name, value) => {
    put(name, value)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('refuses unverified roots, broken aliases and unenumerable registries', async () => {
    put(registry, { lastVault: path('missing') })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    symlinkSync(path('missing'), path('link'), 'dir')
    put(registry, { lastVault: path('link') })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    put(registry, {})
    put('vault-sync', {})
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('refuses export while another window has submitted a registry rename', async () => {
    put(registry, {})
    const rename = fs.rename
    let release!: () => void, started!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const publishing = new Promise<void>(resolve => { started = resolve })
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === path(registry)) { started(); await pending }
      await rename(from, to)
    })
    const root = dir('incoming')
    const writing = writeConfig({ entrySync: [{ vaultRoot: root, cloudName: 'Notes', entries: [] }] }, 'account')
    try {
      await publishing
      await expect(snapshot()).rejects.toThrow('state_unreadable')
    } finally { release(); await writing }
    expect((await snapshot()).roots).toContain(root)
  })
  it('holds host publication through the final synchronous create after the snapshot', async () => {
    put(registry, {})
    const root = dir('incoming')
    const order: string[] = []
    const { roots } = await snapshot()
    const update = publishSyncRootConfig(() => {
      put(registry, { localVault: root })
      order.push('registered')
    })
    await Promise.resolve()
    expect(roots).not.toContain(root)
    writeFileSync(join(root, 'original.db'), 'fixture', { flag: 'wx' })
    order.push('created')
    await update
    expect(order).toEqual(['created', 'registered'])
    expect((await snapshot()).roots).toContain(root)
  })
  const kindsFile = 'vault-sync/' + scope + '/kinds.json'
  const saveUnit = (human: unknown) => put(kindsFile, { version: 1, kinds: { human: { units: { human } } } })
  function boundUnit() {
    const identity = { dev: 3, ino: 9 }
    const steps = ['handover', 'prepare', 'publish', 'retire', 'owner', 'bound'].map(name => ({
      name, done: true, intent: { from: 'old', to: 'next', hashes: {} },
    }))
    const migration = {
      id: 'c'.repeat(36), source: 'none', live: false, enabled: true, ask: null, paused: false,
      root: dir('prior'), rootIdentity: identity, settingsRoot: dir('prior/settings'), settingsIdentity: null,
      handover: { generation: 2, at: 100, uncertain: [] }, steps,
    }
    return {
      id: 'kind-human', state: 'bound', source: 'none', enabled: true, ask: null, paused: null,
      generation: 2, handover: { generation: 2, at: 100 }, publishedAt: 200, firstRound: { paths: {} },
      root: dir('current'), rootIdentity: identity, settingsRoot: null, migration,
    }
  }
  it('validates the published migration and retains both spellings after a unit moves', async () => {
    const unit = boundUnit(), { migration } = unit
    saveUnit(unit)
    expect((await snapshot()).roots).toEqual(expect.arrayContaining([migration.root, migration.settingsRoot, unit.root]))
    migration.steps[1].done = false
    saveUnit(unit)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('accepts an older migration receipt only after a Human history recheck', async () => {
    // Extend src/desktop/sync/kinds.ts:210-239 (validRecheck, validHumanUnit): the original migration stays immutable.
    const recheck = {
      id: '11111111-2222-4333-8444-555555555555', phase: 'ready', legacy: null,
      b: { 'human/CALENDAR.db': { seq: 1, hash: scope, pending: false } },
      paths: { 'human/CALENDAR.db': { version: '1:' + scope }, 'human/MEMORY.md': null },
    }
    const unit = { ...boundUnit(), generation: 3, handover: { generation: 3, at: 300 } }
    saveUnit(unit)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    saveUnit({ ...unit, recheck })
    expect((await snapshot()).roots).toEqual(expect.arrayContaining([unit.root, unit.migration.root, unit.migration.settingsRoot]))
    for (const bad of [null, {}, { ...recheck, phase: 'unknown' }, { ...recheck, b: { 'human/CALENDAR.db': {} } },
      { ...recheck, paths: { 'human/CALENDAR.db': { version: 'invalid' } } }]) {
      saveUnit({ ...unit, recheck: bad })
      await expect(snapshot()).rejects.toThrow('state_unreadable')
    }
    saveUnit({ ...unit, recheck, handover: { generation: 2, at: 100 } })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    unit.migration.handover.generation = 4
    saveUnit({ ...unit, recheck })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it.each(['unit', 'migration'])('reserves missing Settings without an identity on a %s and versions creation', async kind => {
    const unit = boundUnit(), settingsRoot = path('current/.account-settings/' + scope.slice(0, 32))
    if (kind === 'unit') saveUnit({ ...unit, settingsRoot })
    else {
      const migration = { ...unit.migration, settingsRoot, steps: [], handover: undefined }
      put(kindsFile, { version: 1, kinds: { human: { units: {}, migration } } })
    }
    const absent = await snapshot()
    expect(absent.roots).toContain(settingsRoot)
    expect(await snapshot()).toEqual(absent)
    mkdirSync(settingsRoot, { recursive: true })
    const present = await snapshot()
    expect(present.roots).toEqual(absent.roots)
    expect(present.version).not.toBe(absent.version)
  })
  it('keeps identified, multiply registered and dangling Settings roots strict', async () => {
    const unit = boundUnit(), settingsRoot = path('unavailable')
    const migration = { ...unit.migration, settingsRoot }
    saveUnit({ ...unit, settingsRoot, settingsIdentity: unit.rootIdentity, migration })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    saveUnit({ ...unit, settingsRoot, migration: { ...migration, settingsIdentity: unit.rootIdentity } })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    saveUnit({ ...unit, settingsRoot, migration })
    put(registry, { lastVault: settingsRoot })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    put(registry, {})
    symlinkSync(path('gone'), settingsRoot, 'dir')
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })

  // Extend K v2: { version: 2, legacyFence: true, cutover } fences the legacy engine.
  const uuid = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`
  function cutover(root?: string) {
    const origin = { ledgerHash: 'd'.repeat(64), rulesHash: 'e'.repeat(64), enabled: true, paused: false, owned: true,
      ...(root ? { root, rootIdentity: { dev: 1, ino: 2 } } : {}) }
    return { protocol: 1, legacyFence: true, txId: uuid('1'), accountHash: scope, deviceId: 'dev-1', accountEpoch: uuid('2'),
      phase: 'W01', outcome: 'undecided', initial: { ...origin }, origin, steps: [], handover: { state: 'pending' }, outbox: [],
      firstCheck: 'not-applicable' } as Record<string, unknown>
  }
  const saveV2 = (c: unknown, kinds: unknown = {}) => put(kindsFile, { version: 2, legacyFence: true, cutover: c, kinds })
  it('reads a K v2 and reserves its cutover origin, present or missing', async () => {
    saveV2(cutover(path('origin')))
    expect((await snapshot()).roots).toContain(path('origin'))
    dir('origin')
    expect((await snapshot()).roots).toContain(path('origin'))
    saveV2({ ...cutover(path('origin')), phase: 'W03', outcome: 'history-only', snapshotHash: 'f'.repeat(64) })
    expect((await snapshot()).roots).toContain(path('origin'))
    saveV2(cutover())
    expect((await snapshot()).roots).not.toContain(path('origin'))
    // The fenced Human registration is still projected, and its own roots stay strict.
    const unit = boundUnit()
    saveV2(cutover(path('origin')), { human: { units: { human: unit } } })
    expect((await snapshot()).roots).toEqual(expect.arrayContaining([path('origin'), path('current'), path('prior')]))
    rmSync(path('current'), { recursive: true })
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('reserves the initial root too when the cutover origin moved off it', async () => {
    const moved = cutover(path('origin'))
    saveV2({ ...moved, initial: { ...(cutover(path('initial')).initial as object) }, phase: 'W03', outcome: 'history-only', snapshotHash: 'f'.repeat(64) })
    expect((await snapshot()).roots).toEqual(expect.arrayContaining([path('origin'), path('initial')]))
  })
  it.each([
    ['wrong account', { version: 2, legacyFence: true, cutover: { ...cutover(), accountHash: 'b'.repeat(64) }, kinds: {} }],
    ['no fence', { version: 2, cutover: cutover(), kinds: {} }],
    ['no cutover', { version: 2, legacyFence: true, kinds: {} }],
    ['W01 with a snapshot', { version: 2, legacyFence: true, cutover: { ...cutover(), snapshotHash: 'f'.repeat(64) }, kinds: {} }],
    ['W01 origin drift', { version: 2, legacyFence: true, cutover: { ...cutover(), initial: { ...cutover().initial as object, paused: true } }, kinds: {} }],
    ['relative origin', { version: 2, legacyFence: true, cutover: cutover('relative'), kinds: {} }],
    ['v1 with cutover', { version: 1, cutover: cutover(), kinds: {} }],
    ['v1 with fence', { version: 1, legacyFence: true, kinds: {} }],
    ['v3', { version: 3, legacyFence: true, cutover: cutover(), kinds: {} }],
  ])('refuses a K with %s', async (_, raw) => {
    put(kindsFile, raw)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('keeps plain K v1 as before', async () => {
    put(kindsFile, { version: 1, kinds: {} })
    const empty = await snapshot()
    saveUnit(boundUnit())
    expect((await snapshot()).roots).toEqual(expect.arrayContaining([path('current'), path('prior'), path('prior/settings')]))
    expect(empty.roots).not.toContain(path('current'))
  })
  const qFile = 'legacy-cutover/roots.json'
  it('leaves the digest alone without a Q file and reserves Q roots when present', async () => {
    const before = await snapshot()
    env.q = path('elsewhere/roots.json') // An absent Q contributes nothing, whatever its path.
    expect(await snapshot()).toEqual(before)
    env.q = undefined
    put(qFile, { version: 1, revision: 1, roots: [{ txId: uuid('3'), root: path('qRoot') }] })
    const reserved = await snapshot()
    expect(reserved.roots).toContain(path('qRoot'))
    expect(reserved.version).not.toBe(before.version)
    dir('qRoot')
    expect((await snapshot()).roots).toContain(path('qRoot'))
    rmSync(path(qFile))
    expect((await snapshot()).roots).toEqual(before.roots)
  })
  it.each(['{', { version: 2, revision: 1, roots: [] }, { version: 1, revision: 1, roots: [{ txId: 'x', root: '/' }] },
    { version: 1, revision: 1, roots: [{ txId: uuid('3'), root: 'relative' }] }])('fails closed on a corrupt Q %j', async raw => {
    put(qFile, raw)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
  it('fails closed when Q is not a file', async () => {
    dir(qFile)
    await expect(snapshot()).rejects.toThrow('state_unreadable')
    rmSync(path(qFile), { recursive: true })
    symlinkSync(path('gone'), path(qFile))
    await expect(snapshot()).rejects.toThrow('state_unreadable')
  })
})
