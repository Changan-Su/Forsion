import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const env = vi.hoisted(() => ({ root: '', creds: {} as { cloudUrl?: string; token?: string }, handlers: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root },
  ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => env.handlers.set(channel, handler) },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {},
}))
vi.mock('../forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.root, defaultWorkspaceDir: () => env.root }))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => env.creds }))

const configFile = () => join(env.root, 'amadeus-config.json')
const readBytes = () => fs.readFile(configFile(), 'utf8')
const pinned = () => join(env.root, 'Notes')
const local = () => join(env.root, 'Work')
const config = () => ({
  syncVault: pinned(), localVault: local(), lastVault: local(), lastPage: 'Local.md',
  vaults: [{ root: pinned() }, { root: local() }], cloudAccounts: { account: { cloudSync: { vaultId: 'vault-a' } } },
})

beforeEach(async () => {
  vi.resetModules()
  env.handlers.clear()
  env.creds = {}
  env.root = await fs.mkdtemp(join(tmpdir(), 'amadeus-pin-'))
  await fs.mkdir(pinned())
  await fs.mkdir(local())
  await fs.writeFile(configFile(), JSON.stringify(config()))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(env.root, { recursive: true, force: true })
})

it('moves the requested pin on a device without legacy remote sync and preserves the rest of the config', async () => {
  const { legacyRemoteSync, resolveLocalSyncRoot } = await import('../remotesyncIpc')
  const { moveSyncVaultPin, readConfig, writeConfig } = await import('./settings')
  expect(await resolveLocalSyncRoot()).toEqual({ root: await fs.realpath(pinned()) })
  await legacyRemoteSync.touch()
  const otherWrite = writeConfig({ lastPage: 'New.md' })
  expect(await moveSyncVaultPin(pinned())).toBe('moved')
  await otherWrite
  expect(await readConfig()).toMatchObject({ syncVault: local(), lastPage: 'New.md' })
  expect(await resolveLocalSyncRoot()).toEqual({ root: await fs.realpath(local()) })
  expect(JSON.parse(await readBytes())).toEqual({ ...config(), syncVault: local(), lastPage: 'New.md' })
  const once = await readBytes()
  expect(await moveSyncVaultPin(pinned())).toBe('unchanged')
  expect(await readBytes()).toBe(once)
})

it('clears a pin equal to localVault using the vault list path comparison', async () => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin, readConfig } = await import('./settings')
  const { syncVault: _old, ...base } = config()
  await fs.writeFile(configFile(), JSON.stringify({ ...base, syncVault: `${local()}/` }))
  await legacyRemoteSync.touch()
  expect(await moveSyncVaultPin(local())).toBe('moved')
  expect((await readConfig()).syncVault).toBeUndefined()
  expect(JSON.parse(await readBytes())).toEqual(base)
})

it('uses a strict disk read even when a cached config exists, and keeps the pin without a local destination', async () => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin, readConfig } = await import('./settings')
  await legacyRemoteSync.touch()
  expect((await readConfig()).localVault).toBe(local())
  await fs.writeFile(configFile(), '{')
  await expect(moveSyncVaultPin(pinned())).rejects.toThrow('amadeus-config-unparseable')
  expect(await readBytes()).toBe('{')
  const incomplete = JSON.stringify({ ...config(), localVault: undefined })
  await fs.writeFile(configFile(), incomplete)
  expect(await moveSyncVaultPin(pinned())).toBe('local-vault-unavailable')
  expect(await readBytes()).toBe(incomplete)
})

it('does not move an unsealed pin or trust a persisted hold before this launch handshakes', async () => {
  const before = await readBytes()
  const { moveSyncVaultPin } = await import('./settings')
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  await legacyRemoteSync.seal()
  vi.resetModules()
  const restarted = await import('./settings')
  expect(await restarted.moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  const legacy = (await import('../remotesyncIpc')).legacyRemoteSync
  legacy.extendLoaded(false)
  expect(await restarted.moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(before)
})

it('refuses to move while a sealed remote round is still draining', async () => {
  const remote = join(env.root, 'Remote')
  await fs.mkdir(remote)
  await fs.writeFile(join(env.root, 'remotesync.json'), JSON.stringify({ backend: 'folder', folder: { path: remote } }))
  const { legacyRemoteSync, registerRemoteSync, syncTargetsStore } = await import('../remotesyncIpc')
  const { moveSyncVaultPin } = await import('./settings')
  const engine = await import('../remotesync/engine')
  let resume!: () => void
  let entered!: () => void
  const held = new Promise<void>((resolve) => { resume = resolve })
  const started = new Promise<void>((resolve) => { entered = resolve })
  const runSync = engine.runSync
  vi.spyOn(engine, 'runSync').mockImplementationOnce(async (options) => {
    entered()
    await held
    return runSync(options)
  })
  registerRemoteSync(() => true)
  await legacyRemoteSync.touch()
  const invokeRun = env.handlers.get('remotesync:run')!
  const round = invokeRun({}, { dryRun: true })
  await Promise.race([started, round.then(() => { throw new Error('round did not reach the engine') })])
  const seal = legacyRemoteSync.seal()
  const before = await readBytes()
  try {
    await vi.waitFor(async () => expect((await syncTargetsStore.readLegacy()).holder).toBe('v2'))
    expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
    expect(await readBytes()).toBe(before)
  } finally {
    resume()
    await Promise.all([round, seal])
  }
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(before)
})

it('keeps the old root after seal, after archive, and throughout hand-back to the old push target', async () => {
  const remote = join(env.root, 'Remote')
  await fs.mkdir(remote)
  await fs.writeFile(join(pinned(), 'Plan.md'), 'original vault')
  await fs.writeFile(join(local(), 'Plan.md'), 'different vault')
  const legacyFile = join(env.root, 'remotesync.json')
  await fs.writeFile(legacyFile, JSON.stringify({ backend: 'folder', direction: 'push', intervalMin: 5, folder: { path: remote } }))
  const { legacyRemoteSync, registerRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin } = await import('./settings')
  await legacyRemoteSync.touch()
  const snapshot = await legacyRemoteSync.view()
  expect(snapshot?.root).toBe(await fs.realpath(pinned()))
  await legacyRemoteSync.seal()
  const before = await readBytes()
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(before)
  expect((await legacyRemoteSync.view())?.legacyKey).toBe(snapshot?.legacyKey)

  await legacyRemoteSync.archive(join(env.root, 'Archive'), { expectKey: snapshot!.legacyKey! })
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')

  let release!: () => void
  let checking!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  const entered = new Promise<void>((resolve) => { checking = resolve })
  const read = fs.readFile.bind(fs)
  const reader = vi.spyOn(fs, 'readFile').mockImplementation((async (file, ...args) => {
    if (file === legacyFile) { checking(); await paused }
    return Reflect.apply(read, fs, [file, ...args])
  }) as typeof fs.readFile)
  const handBack = legacyRemoteSync.unseal({ expectKey: snapshot!.legacyKey! })
  await entered
  try {
    expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
    expect(await readBytes()).toBe(before)
  } finally {
    release()
    await handBack
    reader.mockRestore()
  }
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  registerRemoteSync(() => true)
  expect((await env.handlers.get('remotesync:run')!({})).ok).toBe(true)
  expect(await fs.readFile(join(remote, 'Plan.md'), 'utf8')).toBe('original vault')
})

it('refuses a disabled, unreadable, or moved-aside legacy config even after handshake', async () => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin } = await import('./settings')
  await legacyRemoteSync.touch()
  const file = join(env.root, 'remotesync.json')
  const before = await readBytes()
  await fs.writeFile(file, '{"backend":"off"}')
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  await fs.writeFile(file, '{')
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  await fs.rename(file, `${file}.unreadable-1`)
  expect(await moveSyncVaultPin(pinned())).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(before)
})

it('checks for legacy config inside its write queue when legacy settings are concurrently saved', async () => {
  const { legacyRemoteSync, registerRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin } = await import('./settings')
  await legacyRemoteSync.touch()
  registerRemoteSync(() => true)
  const before = await readBytes()
  const file = join(env.root, 'remotesync.json')
  let resume!: () => void
  let writing!: () => void
  const held = new Promise<void>((resolve) => { resume = resolve })
  const started = new Promise<void>((resolve) => { writing = resolve })
  const write = fs.writeFile.bind(fs)
  vi.spyOn(fs, 'writeFile').mockImplementation(async (target, ...args) => {
    if (target === file) { writing(); await held }
    await write(target, ...args)
  })
  const readdir = vi.spyOn(fs, 'readdir')
  const save = env.handlers.get('remotesync:set')!({}, { backend: 'off' })
  await started
  const move = moveSyncVaultPin(pinned())
  try {
    await expect(Promise.race([move, new Promise((resolve) => setTimeout(() => resolve('waiting'), 20))])).resolves.toBe('waiting')
    expect(readdir).not.toHaveBeenCalledWith(env.root)
  } finally {
    resume()
    await save
  }
  expect(await move).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(before)
})

it('preflights the implicit pin against a prospective local root without writing either field', async () => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { moveSyncVaultPin } = await import('./settings')
  await legacyRemoteSync.touch()
  const initial = JSON.stringify({ ...config(), localVault: pinned(), lastVault: pinned(), syncVault: undefined })
  await fs.writeFile(configFile(), initial)
  expect(await moveSyncVaultPin(pinned(), { checkOnly: true, nextRoot: local() })).toBe('moved')
  expect(await readBytes()).toBe(initial)
  await fs.writeFile(join(env.root, 'remotesync.json'), JSON.stringify({ backend: 'folder' }))
  expect(await moveSyncVaultPin(pinned(), { checkOnly: true, nextRoot: local() })).toBe('legacy-remotesync-not-paused')
  expect(await readBytes()).toBe(initial)
})

it.each([false, true])('F7 parks the current root online (alternate local root %s)', async (withFallback) => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { cloudAccountNamespace, currentCloudAccountId, moveSyncVaultPin } = await import('./settings')
  env.creds = {
    cloudUrl: 'https://example.invalid',
    token: 'header.' + Buffer.from(JSON.stringify({ userId: 'fixture' })).toString('base64url') + '.signature',
  }
  const online = { libraryId: 'vault-a', vaultId: 'vault-a', prefix: 'Amadeus/' }
  const activeVault = { ...online, kind: 'online', account: cloudAccountNamespace(currentCloudAccountId()), name: 'Notes' }
  const base = { ...config(), syncVault: undefined, localVault: pinned(), lastVault: pinned(), activeVault,
    vaults: withFallback ? config().vaults : [{ root: pinned() }] }
  await fs.writeFile(configFile(), JSON.stringify(base))
  await legacyRemoteSync.touch()
  const options = { online, ...(withFallback ? { nextRoot: local() } : {}) }
  const before = await readBytes()
  expect(await moveSyncVaultPin(pinned(), { ...options, checkOnly: true })).toBe('moved')
  expect(await moveSyncVaultPin(pinned(), { ...options, checkOnly: false }, () => false)).toBe('local-vault-unavailable')
  expect(await readBytes()).toBe(before)
  expect(await moveSyncVaultPin(pinned(), { ...options, checkOnly: false }, () => true)).toBe('moved')
  const after = JSON.parse(await readBytes())
  expect(after.activeVault).toEqual(activeVault)
  expect(after.vaults).toEqual(base.vaults)
  if (withFallback) expect(after).toMatchObject({ localVault: local(), lastVault: local(), syncVault: local() })
  else expect(['localVault', 'lastVault', 'syncVault'].filter((key) => key in after)).toEqual([])
})

it('review 5 uses lastVault for an implicit pin and parks the registered fallback on old configuration', async () => {
  const { legacyRemoteSync } = await import('../remotesyncIpc')
  const { cloudAccountNamespace, currentCloudAccountId, moveSyncVaultPin } = await import('./settings')
  env.creds = {
    cloudUrl: 'https://example.invalid',
    token: 'header.' + Buffer.from(JSON.stringify({ userId: 'fixture' })).toString('base64url') + '.signature',
  }
  const online = { libraryId: 'vault-a', vaultId: 'vault-a', prefix: 'Amadeus/' }
  const activeVault = { ...online, kind: 'online', account: cloudAccountNamespace(currentCloudAccountId()), name: 'Notes' }
  const base = { lastVault: pinned(), lastPage: 'Note.md', vaults: [{ root: local(), lastPage: 'Work.md' }], activeVault }
  await fs.writeFile(configFile(), JSON.stringify(base))
  await legacyRemoteSync.touch()
  const options = { online, nextRoot: local() }
  const before = await readBytes()
  expect(await moveSyncVaultPin(pinned(), { ...options, checkOnly: true })).toBe('moved')
  expect(await readBytes()).toBe(before)
  expect(await moveSyncVaultPin(pinned(), { ...options, checkOnly: false }, () => true)).toBe('moved')
  expect(JSON.parse(await readBytes())).toEqual({
    lastVault: local(), lastPage: 'Work.md', localVault: local(), syncVault: local(),
    vaults: [...base.vaults, { root: pinned() }], activeVault,
  })
})
