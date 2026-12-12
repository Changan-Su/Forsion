import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, promises as fs, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const env = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => env.root }, ipcMain: { handle() {} }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => env.root, tanguDataDir: () => join(env.root, 'data'),
  defaultWorkspaceDir: () => join(env.root, 'work'),
}))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('./syncRecordsIpc', () => ({ appendSyncRecord() {} }))
vi.mock('./contentSyncHost', () => ({ contentSyncOwned: () => false }))
import { createSyncTargets } from './syncTargets'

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
})
