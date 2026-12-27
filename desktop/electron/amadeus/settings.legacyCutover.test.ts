/**
 * G1 admission at the single config write choke point (replaceStored): with a device registry Q present, a write that ADDS an
 * entry-sync registration overlapping a reserved root is rejected; rows already on disk stay writable; an unreadable Q fails closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { watchTempSync } from './fs/tempSync.fixture'

const env = vi.hoisted(() => ({ userData: '', account: 'https://cloud.test/api::alice' as string | null, beforePublish: null as null | (() => Promise<void>) }))
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }))
vi.mock('../forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.userData }))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({ cloudUrl: 'https://cloud.test/api', token: '' }) }))
// Lets a test change the disk between the caller's own read and replaceStored's admission (a concurrent / torn write).
vi.mock('../syncRootAdmission', async (original) => {
  const real = await original<typeof import('../syncRootAdmission')>()
  return { ...real, publishSyncRootConfig: async <T,>(fn: () => Promise<T>): Promise<T> => { const hook = env.beforePublish; env.beforePublish = null; if (hook) await hook(); return real.publishSyncRootConfig(fn) } }
})
vi.mock('../../shared/forsionAccount', () => ({ forsionAccountId: () => env.account }))

const A = 'https://cloud.test/api::alice'
const B = 'https://cloud.test/api::bob'
const TX = '11111111-2222-4333-8444-555555555555'

let s: typeof import('./settings')
let q: typeof import('../legacyCutoverRoots')
let base = ''
let rootA = ''
let other = ''

beforeEach(async () => {
  vi.resetModules()
  env.userData = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'settings-legacy-cutover-')))
  env.account = A
  env.beforePublish = null
  base = path.join(env.userData, 'vaults')
  rootA = path.join(base, 'A')
  other = path.join(base, 'other')
  await fs.mkdir(path.join(rootA, 'child'), { recursive: true })
  await fs.mkdir(other, { recursive: true })
  s = await import('./settings')
  q = await import('../legacyCutoverRoots')
})
afterEach(async () => {
  await fs.rm(env.userData, { recursive: true, force: true })
})

const entry = (vaultRoot: string, n = 1) => ({ vaultRoot, cloudName: 'V', entries: Array.from({ length: n }, (_, i) => ({ path: `${i}.md`, kind: 'page' as const })) })
const file = () => s.amadeusConfigPath()
const bytes = () => fs.readFile(file(), 'utf8')
const tmpLeft = async () => (await fs.readdir(env.userData)).filter((n) => n.includes('.tmp-'))
const roots = async (account = A) => ((await s.readConfig(account)).entrySync ?? []).map((v) => v.vaultRoot)

describe('replaceStored admission against registry Q', () => {
  it('keeps the config and cache on sync failure and only publishes the retry', async () => {
    await s.writeConfig({ lastPage: 'Notes.md' })
    const before = await bytes()
    const publish = vi.fn(async () => {})
    env.beforePublish = publish
    const synced = watchTempSync().mockImplementationOnce(() => { throw new Error('fsync failed') })
    await expect(s.writeConfig({ lastPage: 'Work.md' })).rejects.toThrow('fsync failed')
    expect(publish).not.toHaveBeenCalled()
    expect(await bytes()).toBe(before)
    expect((await s.readConfig()).lastPage).toBe('Notes.md')
    expect(await tmpLeft()).toEqual([])

    await s.writeConfig({ lastPage: 'Work.md' })
    const written = await bytes()
    expect(synced.mock.calls.map(([, data]) => data.toString())).toEqual([written, written])
    expect(publish).toHaveBeenCalledOnce()
    expect(JSON.parse(written).lastPage).toBe('Work.md')
  })

  it('leaves a stale temporary file from the same process id untouched', async () => {
    const stale = `${file()}.tmp-${process.pid}`
    await fs.writeFile(stale, 'keep')
    await s.writeConfig({ lastPage: 'Notes.md' })
    expect(await fs.readFile(stale, 'utf8')).toBe('keep')
    expect(await tmpLeft()).toEqual([path.basename(stale)])
    expect(JSON.parse(await bytes()).lastPage).toBe('Notes.md')
  })

  it('no Q: writes exactly as before and nothing is created', async () => {
    await s.writeConfig({ entrySync: [entry(path.join(rootA, 'child'))] }, A)
    expect(await roots()).toEqual([path.join(rootA, 'child')])
    await expect(fs.readdir(path.join(env.userData, 'legacy-cutover'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a new overlapping registration (child, alias, any account); disk, tmp and cache untouched', async () => {
    await s.writeConfig({ lastPage: 'p.md', entrySync: [entry(other)] }, A)
    q.reserveLegacyCutoverRoots(TX, [rootA])
    const alias = path.join(env.userData, 'alias-of-A')
    await fs.symlink(rootA, alias)
    const before = await bytes()
    for (const [account, root] of [[A, path.join(rootA, 'child')], [A, alias], [A, base], [B, rootA]] as const) {
      await expect(s.writeConfig({ entrySync: [entry(other), entry(root)] }, account)).rejects.toThrow('legacy-cutover-root-reserved')
      expect(await bytes()).toBe(before)
      expect(await tmpLeft()).toEqual([])
    }
    expect(await roots()).toEqual([other]) // the cache did not take the rejected row
    // Writes that add nothing reserved still land.
    await s.writeConfig({ lastPage: 'q.md' }, A)
    await s.writeConfig({ entrySync: [entry(other, 2)] }, B)
    expect((await s.readConfig(A)).lastPage).toBe('q.md')
    expect(await roots(B)).toEqual([other])
  })

  it('a config on disk that cannot be parsed is not read as empty: the write is refused and the file stays as it was', async () => {
    await s.writeConfig({ entrySync: [entry(other)] }, A)
    q.reserveLegacyCutoverRoots(TX, [rootA])
    const torn = '{"entrySync":[{"vaultRoot":'
    env.beforePublish = () => fs.writeFile(file(), torn) // the caller read a good file; admission now meets half a JSON
    await expect(s.writeConfig({ lastPage: 'p.md', entrySync: [entry(other)] }, A)).rejects.toThrow('legacy-cutover-config-unreadable')
    expect(await bytes()).toBe(torn)
    expect(await tmpLeft()).toEqual([])
  })

  it('rows already on disk stay writable: writeSyncOwnershipV2, bump and rewriting the same rows', async () => {
    await s.writeConfig({ entrySync: [entry(rootA)] }, A)
    q.reserveLegacyCutoverRoots(TX, [rootA])
    await s.writeSyncOwnershipV2(A, { entryRoots: [rootA], mirror: 'keep', human: 'engine' })
    expect(await s.bumpSyncOwnershipHumanGeneration(A)).toBe(1)
    await s.writeConfig({ entrySync: [entry(rootA + path.sep, 3)] }, A) // same canonical root, new entries
    expect(await roots()).toEqual([rootA + path.sep])
    // A second, new registration under the reserved root is still refused.
    await expect(s.writeConfig({ entrySync: [entry(rootA), entry(path.join(rootA, 'child'))] }, A)).rejects.toThrow('legacy-cutover-root-reserved')
  })

  const moveRootA = async () => {
    const moved = path.join(env.userData, 'elsewhere', 'Renamed')
    await fs.mkdir(path.dirname(moved), { recursive: true })
    await fs.rename(rootA, moved)
    return moved
  }

  it('refuses the reserved directory by identity after it moved to a path that no longer overlaps', async () => {
    await s.writeConfig({ lastPage: 'p.md', entrySync: [entry(other)] }, A)
    const st = await fs.stat(rootA)
    q.reserveLegacyCutoverRoots(TX, [{ root: rootA, identity: { dev: st.dev, ino: st.ino, ...(st.birthtimeMs > 0 ? { birthtimeMs: st.birthtimeMs } : {}) } }])
    const moved = await moveRootA()
    const link = path.join(env.userData, 'link-to-renamed')
    await fs.symlink(moved, link)
    expect(q.overlapsReserved(moved, [rootA])).toBe(false)
    const before = await bytes()
    for (const [account, root] of [[A, moved], [A, path.join(moved, 'child')], [A, link], [B, moved], [B, path.dirname(moved)]] as const) {
      await expect(s.writeConfig({ entrySync: [entry(other), entry(root)] }, account)).rejects.toThrow('legacy-cutover-root-reserved')
      expect(await bytes()).toBe(before)
      expect(await tmpLeft()).toEqual([])
    }
    await s.writeConfig({ entrySync: [entry(other, 2)] }, A)
    expect(await roots()).toEqual([other])
  })

  it('control: the same move with a reservation that has no identity is admitted (the identity is what refuses)', async () => {
    await s.writeConfig({ entrySync: [entry(other)] }, A)
    q.reserveLegacyCutoverRoots(TX, [rootA])
    const moved = await moveRootA()
    await s.writeConfig({ entrySync: [entry(other), entry(moved)] }, A)
    expect(await roots()).toEqual([other, moved])
  })

  const legacyFixture = () => fs.writeFile(file(), JSON.stringify({
    legacyCloudState: { cloudSync: { vaultId: 'v' }, entrySync: [entry(rootA)] },
    legacyCloudStateExtra: [{ cloudSync: { vaultId: 'w' }, entrySync: [entry(other)] }],
    cloudAccounts: { [s.cloudAccountNamespace(A)]: { cloudSync: { vaultId: 'v' } } },
  }))

  it('control: without Q the same legacy fixture is adopted into the account', async () => {
    await legacyFixture()
    expect(await s.adoptLegacyCloudState(A)).toBe(true)
    expect(await roots()).toEqual([rootA])
  })

  it('account-less legacy rows are one owner: moving a reserved root into an account counts as new', async () => {
    await legacyFixture()
    q.reserveLegacyCutoverRoots(TX, [rootA])
    const before = await bytes()
    await expect(s.writeConfig({ entrySync: [entry(rootA)] }, A)).rejects.toThrow('legacy-cutover-root-reserved')
    expect(await s.adoptLegacyCloudState(A)).toBe(false) // adoption's write is refused (adopt reports false, never throws)
    expect(await bytes()).toBe(before)
    await s.writeConfig({ lastPage: 'p.md' }, A) // the legacy rows themselves stay put and writable
    expect(JSON.parse(await bytes()).legacyCloudState).toEqual(JSON.parse(before).legacyCloudState)
    expect(await roots()).toEqual([])
  })

  it.each([
    ['garbage', async (p: string) => fs.writeFile(p, '{not json')],
    ['a directory', async (p: string) => fs.mkdir(p)],
    ['a dangling link', async (p: string) => fs.symlink(path.join(env.userData, 'nowhere'), p)],
  ])('an unreadable Q (%s) fails closed: every write is rejected, never read as empty', async (_label, make) => {
    await s.writeConfig({ lastPage: 'p.md' }, A)
    const qFile = q.legacyCutoverRootsPath()
    await fs.mkdir(path.dirname(qFile), { recursive: true })
    await make(qFile)
    const before = await bytes()
    await expect(s.writeConfig({ lastPage: 'q.md' }, A)).rejects.toThrow('legacy-cutover-roots-unreadable')
    await expect(s.writeSyncOwnershipV2(A, { entryRoots: [], mirror: 'keep', human: 'engine' })).rejects.toThrow('legacy-cutover-roots-unreadable')
    expect(await bytes()).toBe(before)
    expect(await tmpLeft()).toEqual([])
  })
})

describe('adoptLegacyCloudState pre-checks admission before moving the shadow', () => {
  const h8 = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 8)
  const renameShadow = vi.fn(async (from: string, to: string) => {
    await fs.rename(path.join(env.userData, `${from}.json`), path.join(env.userData, `${to}.json`))
    return true
  })

  it('a root overlapping Q is skipped: no rename, shadow name unchanged, not adopted', async () => {
    await fs.writeFile(file(), JSON.stringify({
      legacyCloudState: { cloudSync: { vaultId: 'v' }, entrySync: [entry(rootA), entry(other)] },
      cloudAccounts: { [s.cloudAccountNamespace(A)]: { cloudSync: { vaultId: 'v' } } },
    }))
    const shadowA = `amadeus-sync-entry-${h8(rootA)}.json`, shadowOther = `amadeus-sync-entry-${h8(other)}.json`
    await fs.writeFile(path.join(env.userData, shadowA), JSON.stringify({ vaultId: 'v', vaultRoot: rootA }))
    await fs.writeFile(path.join(env.userData, shadowOther), JSON.stringify({ vaultId: 'v', vaultRoot: other }))
    q.reserveLegacyCutoverRoots(TX, [path.join(rootA, 'child')])
    renameShadow.mockClear()
    expect(await s.adoptLegacyCloudState(A, renameShadow)).toBe(true) // the unreserved root still lands
    expect(await roots()).toEqual([other])
    expect(renameShadow.mock.calls.map(([from]) => from)).toEqual([`amadeus-sync-entry-${h8(other)}`])
    const names = await fs.readdir(env.userData)
    expect(names).toContain(shadowA) // untouched
    expect(names).not.toContain(shadowOther)
    expect(JSON.parse(await bytes()).legacyCloudState.entrySync.map((e: { vaultRoot: string }) => e.vaultRoot)).toEqual([rootA])
  })
})

describe('writeSyncOwnershipV2 never writes cutoverTxId itself', () => {
  const v2 = async () => JSON.parse(await bytes()).cloudAccounts[s.cloudAccountNamespace(A)].syncOwnershipV2
  const claim = () => ({ entryRoots: [rootA], mirror: 'keep' as const, human: 'engine' as const })

  it('no marker on disk: a snapshot carrying cutoverTxId does not put one there', async () => {
    await s.writeSyncOwnershipV2(A, { ...claim(), cutoverTxId: TX })
    expect(await v2()).not.toHaveProperty('cutoverTxId')
  })

  it('marker on disk: an ordinary write keeps it (and cannot replace it)', async () => {
    await s.writeConfig({ entrySync: [entry(rootA)] }, A)
    await s.commitLegacyCutoverOwnership(A, TX, { expectedGeneration: 0, entryRoots: [rootA] })
    await s.writeSyncOwnershipV2(A, { ...claim(), cutoverTxId: '99999999-2222-4333-8444-555555555555' })
    expect((await v2()).cutoverTxId).toBe(TX)
  })
})
