import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'

const env = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => env.root }, ipcMain: { handle() {} }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => join(env.root, 'home'), tanguDataDir: () => join(env.root, 'data'),
  defaultWorkspaceDir: () => join(env.root, 'work'),
}))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
import { RETIREMENT_FACTS_UNREADABLE } from './legacyRetirementFacts'

// settings keeps a module-level config cache: every test gets a fresh copy.
let mod: typeof import('./legacyRetirementFacts')
let settings: typeof import('./amadeus/settings')

const account = 'https://example.test::A'
const txId = '3f6c1a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b'
const otherTx = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
const p = (name: string) => join(env.root, name)
const dir = (name: string) => { mkdirSync(p(name), { recursive: true }); return p(name) }
const put = (name: string, value: unknown) => {
  mkdirSync(dirname(p(name)), { recursive: true })
  writeFileSync(p(name) + '.tmp', typeof value === 'string' ? value : JSON.stringify(value))
  renameSync(p(name) + '.tmp', p(name))
}
const q = (rows: Array<{ txId: string; root: string; account?: string; identity?: { dev: number; ino: number } }>) => put('legacy-cutover/roots.json', { version: 1, revision: 1, roots: rows })
const read = (over: { txId?: string } = {}) => mod.readLegacyRetirementFacts({
  txId: over.txId ?? txId, accountId: account, workspaceDir: () => p('work'),
  configPaths: () => ({ legacy: p('remotesync.json'), targets: p('sync-targets.json') }),
})
const roots = (facts: Awaited<ReturnType<typeof read>>) => facts.protectedRoots.map((r) => r.root)

beforeEach(async () => {
  vi.resetModules()
  mod = await import('./legacyRetirementFacts')
  settings = await import('./amadeus/settings')
  env.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'retire-facts-')))
  dir('work/Amadeus')
  dir('home')
})
afterEach(() => { vi.restoreAllMocks(); rmSync(env.root, { recursive: true, force: true }) })

describe('legacy retirement facts', () => {
  it('does not let the current transaction block itself, but keeps other reservations and writers', async () => {
    const notes = p('work/Amadeus')
    q([{ txId, root: notes, account }, { txId: otherTx, root: dir('elsewhere'), account: 'other' }])
    // Fenced by our Q (the old engine mask drops it), so not a writer here. The unfenced row is.
    put('amadeus-config.json', { cloudAccounts: {}, entrySync: [{ vaultRoot: notes, entries: [] }, { vaultRoot: dir('entry'), entries: [] }] })
    const facts = await read()
    expect(facts.raw).toEqual({ workspace: p('work'), syncVault: null, localVault: null, lastVault: null })
    expect(facts.workspaceSkipped).toBe(true)
    expect(facts.workspaceDetached).toBe(true)
    expect(roots(facts)).toEqual([p('elsewhere'), p('entry')])
    expect(facts.protectedRoots[0].ancestorIdentities.length).toBe(p('elsewhere').split(sep).length - 1)
  })

  it('fences classification when a reserved directory moved and its parent may be a writer', async () => {
    const original = dir('original')
    const { dev, ino } = statSync(original)
    q([{ txId, root: original, account, identity: { dev, ino } }])
    const moved = p('moved')
    renameSync(original, moved)
    put('amadeus-config.json', { entrySync: [{ vaultRoot: moved, entries: [] }] })
    await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    q([{ txId, root: original, account }])
    expect(roots(await read())).toEqual([moved])
  })

  it.each([
    ['its own directory', 'shared/entry'],
    ['a parent it shares with our reservation', 'shared'],
  ])('throws when a registered entry root cannot be compared because of %s', async (_name, unreadable) => {
    const entry = dir('shared/entry'), notes = dir('shared/notes')
    const { dev, ino } = statSync(notes)
    q([{ txId, root: notes, account, identity: { dev, ino } }])
    put('amadeus-config.json', { entrySync: [{ vaultRoot: entry, entries: [] }] })
    expect(roots(await read())).toEqual([entry])
    // Only the directory ID is unreadable: the path still resolves.
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs')>()
      const denied = (target: unknown) => { if (target === p(unreadable)) throw Object.assign(new Error('denied'), { code: 'EACCES' }) }
      return { ...fs, statSync: (...args: Parameters<typeof fs.statSync>) => { denied(args[0]); return fs.statSync(...args) } }
    })
    try {
      mod = await import('./legacyRetirementFacts')
      await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
    } finally { vi.doUnmock('node:fs') }
  })

  it('refuses a dangling link registered as an entry root', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    symlinkSync(p('nowhere'), p('dangling'))
    put('amadeus-config.json', { entrySync: [{ vaultRoot: p('dangling'), entries: [] }] })
    await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
  })

  it('returns the raw configured roots without promoting lastVault', async () => {
    const pin = dir('Personal'), last = dir('last')
    q([{ txId, root: pin, account }])
    put('amadeus-config.json', { syncVault: pin, lastVault: last })
    expect((await read()).raw).toEqual({ workspace: p('work'), syncVault: pin, localVault: null, lastVault: last })
  })

  it.each([
    ['an unreadable config', () => put('amadeus-config.json', '{not json')],
    ['a corrupt Q', () => put('legacy-cutover/roots.json', '{"version":1,"revision":1,"roots":[{"txId":"x"}]}')],
    ['a missing own reservation', () => q([{ txId: otherTx, root: p('work/Amadeus') }])],
    ['an ownerless reservation', () => q([{ txId, root: p('work/Amadeus') }])],
    ['a reservation owned by another account', () => q([{ txId, root: p('work/Amadeus'), account: 'other' }])],
    ['corrupt sync targets', () => put('sync-targets.json', '[]')],
    ['a corrupt device sync config', () => put('remotesync.json', '{')],
    ['an absent folder target inside the notes tree', () => put('sync-targets.json', { version: 1, targets: { t: { kind: 'folder', label: 't', section: { path: p('work/Amadeus/Later') } } } })],
  ])('throws on %s instead of reporting no writers', async (_name, setup) => {
    q([{ txId, root: p('work/Amadeus'), account }])
    setup()
    await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
  })

  it('throws when Q is missing entirely', async () => {
    await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
  })

  it('skips an absent writer outside the notes tree', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    put('amadeus-config.json', { entrySync: [{ vaultRoot: p('gone'), entries: [] }] })
    expect(roots(await read())).toEqual([])
  })

  it('treats old device sync as a writer on the notes root until v2 holds it', async () => {
    const notes = p('work/Amadeus'), backup = dir('backup')
    q([{ txId, root: notes, account }])
    put('remotesync.json', { backend: 'folder', folder: { path: backup } })
    put('amadeus-config.json', { localVault: notes })
    expect(roots(await read())).toEqual([backup, notes])
    put('sync-targets.json', { version: 1, targets: {}, legacy: { holder: 'v2' } })
    expect(roots(await read())).toEqual([])
  })

  it('includes folder targets and existing cloud mirrors', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    put('sync-targets.json', { version: 1, targets: { disk: { kind: 'folder', label: 'disk', section: { path: dir('disk') } } } })
    const mirror = dir('home/Amadeus Accounts/' + 'b'.repeat(64) + '/Cloud')
    expect(roots(await read())).toEqual([p('disk'), mirror])
  })

  it('is not detached when the workspace itself is a registered vault', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    symlinkSync(p('work'), p('work-alias'))
    put('amadeus-config.json', { vaults: [{ root: p('work-alias') }] })
    expect((await read()).workspaceDetached).toBe(false)
  })

  it('is not skipped when the old engine mounts a stale cached root', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    put('amadeus-config.json', { syncVault: dir('old') })
    await settings.readConfig(account) // roots() reads this cache
    put('amadeus-config.json', {})
    expect((await read()).workspaceSkipped).toBe(false)
  })

  it('refuses a dangling link registered as a writer', async () => {
    q([{ txId, root: p('work/Amadeus'), account }])
    symlinkSync(p('nowhere'), p('dangling'))
    put('sync-targets.json', { version: 1, targets: { t: { kind: 'folder', label: 't', section: { path: p('dangling') } } } })
    await expect(read()).rejects.toThrow(RETIREMENT_FACTS_UNREADABLE)
  })
})
