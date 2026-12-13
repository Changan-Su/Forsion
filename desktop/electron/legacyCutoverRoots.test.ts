import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const env = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => env.root } }))
vi.mock('./forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.root }))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({}) }))

const TX_A = '11111111-2222-4333-8444-555555555555'
const TX_B = '99999999-8888-4777-8666-555555555555'

type Cfg = { cloudAccountId?: string | null; cloudSync?: { enabled?: boolean }; entrySync?: Array<{ vaultRoot: string; entries: unknown[] }> }

let mod: typeof import('./legacyCutoverRoots')
let host: typeof import('./contentSyncHost')
let base: string

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-cutover-roots-')))
  base = path.join(env.root, 'vaults')
  await fs.mkdir(path.join(base, 'A', 'child'), { recursive: true })
  await fs.mkdir(path.join(base, 'other'), { recursive: true })
  mod = await import('./legacyCutoverRoots')
  host = await import('./contentSyncHost')
})
afterEach(async () => {
  await fs.rm(env.root, { recursive: true, force: true })
})

/** What amadeus/ipc.ts wires into readMaskedAmadeusConfig. */
const maskedWithQ = (cfg: Cfg, v2: null | { entryRoots: string[]; mirror: 'keep' | 'off'; human: 'engine' } = null) =>
  host.readMaskedAmadeusConfig<Cfg>({
    readConfig: async () => cfg,
    looseReadFailed: () => false,
    readV2: async () => v2 as never,
    legacyOwned: () => false,
    reservedRoots: () => mod.readLegacyCutoverRoots()?.roots ?? null,
  })

describe('legacy cutover root registry Q', () => {
  it('missing Q = no reservations, and the path sits beside the Amadeus config', async () => {
    expect(mod.legacyCutoverRootsPath()).toBe(path.join(env.root, 'legacy-cutover', 'roots.json'))
    const settings = await import('./amadeus/settings')
    expect(path.dirname(path.dirname(mod.legacyCutoverRootsPath()))).toBe(path.dirname(settings.amadeusConfigPath()))
    expect(mod.readLegacyCutoverRoots()).toBeNull()
  })

  it('corrupt Q fails closed: read throws, reserve does not overwrite it, the mask goes fully closed', async () => {
    const file = mod.legacyCutoverRootsPath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    for (const raw of ['{not json', '[]', JSON.stringify({ version: 2, revision: 0, roots: [] }), JSON.stringify({ version: 1, revision: 0, roots: [{ txId: 'x', root: '/a' }] })]) {
      await fs.writeFile(file, raw)
      expect(() => mod.readLegacyCutoverRoots()).toThrow('legacy-cutover-roots-unreadable')
      expect(() => mod.reserveLegacyCutoverRoots(TX_A, [path.join(base, 'A')])).toThrow('legacy-cutover-roots-unreadable')
      expect(await fs.readFile(file, 'utf8')).toBe(raw)
      const cfg: Cfg = { cloudAccountId: 'B', cloudSync: { enabled: true }, entrySync: [{ vaultRoot: path.join(base, 'other'), entries: [1] }] }
      expect(await maskedWithQ(cfg)).toEqual({ cloudAccountId: 'B', cloudSync: { enabled: false }, entrySync: [] })
    }
    // A dangling link is an existing entry, not "no file".
    await fs.rm(file)
    await fs.symlink(path.join(env.root, 'nowhere.json'), file)
    expect(() => mod.readLegacyCutoverRoots()).toThrow('legacy-cutover-roots-unreadable')
  })

  it('reserve is idempotent for the same txId and rejects a different root set under it', async () => {
    const rootA = path.join(base, 'A')
    const first = mod.reserveLegacyCutoverRoots(TX_A, [rootA, rootA + path.sep])
    expect(first).toEqual({ version: 1, revision: 1, roots: [{ txId: TX_A, root: rootA }] })
    const bytes = await fs.readFile(mod.legacyCutoverRootsPath(), 'utf8')
    const stat = await fs.stat(mod.legacyCutoverRootsPath())
    expect(mod.reserveLegacyCutoverRoots(TX_A, [rootA])).toEqual(first)
    expect(await fs.readFile(mod.legacyCutoverRootsPath(), 'utf8')).toBe(bytes)
    expect((await fs.stat(mod.legacyCutoverRootsPath())).ino).toBe(stat.ino) // no rewrite
    expect(() => mod.reserveLegacyCutoverRoots(TX_A, [path.join(base, 'other')])).toThrow('legacy-cutover-tx-mismatch')
    const second = mod.reserveLegacyCutoverRoots(TX_B, [path.join(base, 'other')])
    expect(second.revision).toBe(2)
    expect(mod.readLegacyCutoverRoots()).toEqual(second)
    expect((await fs.readdir(path.dirname(mod.legacyCutoverRootsPath()))).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('overlap covers equal, parent, child and realpath alias; unrelated roots do not overlap', async () => {
    const rootA = path.join(base, 'A')
    const alias = path.join(env.root, 'alias-of-A')
    await fs.symlink(rootA, alias)
    expect(mod.overlapsReserved(rootA, [rootA])).toBe(true)
    expect(mod.overlapsReserved(base, [rootA])).toBe(true) // parent
    expect(mod.overlapsReserved(path.join(rootA, 'child'), [rootA])).toBe(true) // child
    expect(mod.overlapsReserved(alias, [rootA])).toBe(true) // alias
    expect(mod.overlapsReserved(path.join(alias, 'child'), [rootA])).toBe(true) // child through alias
    expect(mod.overlapsReserved(path.join(base, 'other'), [rootA])).toBe(false)
    expect(mod.overlapsReserved(path.join(base, 'other'), [])).toBe(false)
  })

  it("masks another account's reserved root (whole rows, never entries: [])", async () => {
    // Account A's cutover reserved base/A; the current account B still has rows under / aliasing it.
    mod.reserveLegacyCutoverRoots(TX_A, [path.join(base, 'A')])
    const alias = path.join(env.root, 'alias-of-A')
    await fs.symlink(path.join(base, 'A'), alias)
    const keep = { vaultRoot: path.join(base, 'other'), entries: [{ id: 'k' }] }
    const cfg: Cfg = {
      cloudAccountId: 'B',
      cloudSync: { enabled: true },
      entrySync: [{ vaultRoot: path.join(base, 'A', 'child'), entries: [{ id: 'x' }] }, { vaultRoot: alias, entries: [{ id: 'y' }] }, keep],
    }
    const masked = await maskedWithQ(cfg)
    expect(masked).toEqual({ cloudAccountId: 'B', cloudSync: { enabled: true }, entrySync: [keep] })
    // Same with a V2 claim for B that knows nothing about base/A.
    expect((await maskedWithQ(cfg, { entryRoots: [path.join(base, 'other')], mirror: 'keep', human: 'engine' })).entrySync).toEqual([])
    expect(cfg.entrySync).toHaveLength(3) // input untouched
  })

  it('a rewrite keeps unknown row keys and unknown top-level keys (richer writer forward compatibility)', async () => {
    const file = mod.legacyCutoverRootsPath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    const rich = {
      version: 1, revision: 4, writer: { app: 'next', build: 9 }, epochs: { a: 2 },
      roots: [{ txId: TX_A, root: path.join(base, 'A'), accountHash: 'h'.repeat(64), deviceId: 'dev-1', accountEpoch: 3, rootIdentity: { dev: 1, ino: 2 } }],
    }
    await fs.writeFile(file, JSON.stringify(rich))
    expect(mod.readLegacyCutoverRoots()).toEqual(rich)
    expect(mod.reserveLegacyCutoverRoots(TX_A, [path.join(base, 'A')])).toEqual(rich) // same tx, same roots: no-op
    const next = mod.reserveLegacyCutoverRoots(TX_B, [path.join(base, 'other')])
    expect(next).toEqual({ ...rich, revision: 5, roots: [...rich.roots, { txId: TX_B, root: path.join(base, 'other') }] })
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(next)
  })

  it('no Q file: the mask output is unchanged', async () => {
    const cfg: Cfg = { cloudAccountId: 'B', cloudSync: { enabled: true }, entrySync: [{ vaultRoot: path.join(base, 'A'), entries: [1] }, { vaultRoot: path.join(base, 'other'), entries: [] }] }
    const none = await maskedWithQ(cfg)
    expect(none).toBe(cfg)
    const v2 = { entryRoots: [path.join(base, 'other')], mirror: 'keep' as const, human: 'engine' as const }
    expect(JSON.stringify(await maskedWithQ(cfg, v2))).toBe(JSON.stringify(host.maskAmadeusConfig(cfg, { kind: 'v2', value: v2 }, false)))
    await expect(fs.readdir(path.join(env.root, 'legacy-cutover'))).rejects.toMatchObject({ code: 'ENOENT' }) // reading creates nothing
  })

  it('rows keep their directory identity; a malformed stored identity makes Q unreadable', async () => {
    const rootA = path.join(base, 'A')
    const identity = { dev: 7, ino: 42, birthtimeMs: 1234.5, volumeId: 'vol-1' }
    const next = mod.reserveLegacyCutoverRoots(TX_A, [{ root: rootA, identity: { ...identity, extra: 1 } as never }])
    expect(next.roots).toEqual([{ txId: TX_A, root: rootA, identity }])
    expect(mod.readLegacyCutoverRoots()!.roots[0].identity).toEqual(identity)
    const file = mod.legacyCutoverRootsPath()
    for (const bad of [{ dev: -1, ino: 1 }, { dev: 1, ino: 0 }, { dev: 1, ino: 2, birthtimeMs: 0 }, { dev: 1, ino: 2, volumeId: '' }, 'x']) {
      await fs.writeFile(file, JSON.stringify({ version: 1, revision: 1, roots: [{ txId: TX_A, root: rootA, identity: bad }] }))
      expect(() => mod.readLegacyCutoverRoots()).toThrow('legacy-cutover-roots-unreadable')
    }
  })

  it('allowNew:false refuses a txId with no row and writes nothing; a known txId still answers', async () => {
    const rootA = path.join(base, 'A')
    expect(() => mod.reserveLegacyCutoverRoots(TX_A, [rootA], undefined, { allowNew: false })).toThrow('legacy-cutover-new-transactions-disabled')
    expect(mod.readLegacyCutoverRoots()).toBeNull()
    const first = mod.reserveLegacyCutoverRoots(TX_A, [rootA])
    expect(mod.reserveLegacyCutoverRoots(TX_A, [rootA], undefined, { allowNew: false })).toEqual(first)
    expect(() => mod.reserveLegacyCutoverRoots(TX_B, [path.join(base, 'other')], undefined, { allowNew: false })).toThrow('legacy-cutover-new-transactions-disabled')
    expect(mod.readLegacyCutoverRoots()).toEqual(first)
  })

  it('sameReservedDirectory finds a reserved directory by identity after a move, also from inside it or through a link', async () => {
    const rootA = path.join(base, 'A')
    const st = await fs.stat(rootA)
    const identity = { dev: st.dev, ino: st.ino, ...(st.birthtimeMs > 0 ? { birthtimeMs: st.birthtimeMs } : {}) }
    const reserved = [{ txId: TX_A, root: rootA, identity }]
    const moved = path.join(env.root, 'elsewhere', 'Renamed')
    await fs.mkdir(path.dirname(moved), { recursive: true })
    await fs.rename(rootA, moved)
    const link = path.join(env.root, 'link-to-moved')
    await fs.symlink(moved, link)
    const child = path.join(moved, 'child')
    const childLink = path.join(env.root, 'link-to-child')
    await fs.mkdir(child, { recursive: true })
    await fs.symlink(child, childLink)
    expect(mod.overlapsReserved(moved, [rootA])).toBe(false) // the path rule alone no longer sees it
    expect(mod.sameReservedDirectory(moved, reserved)).toBe(true)
    expect(mod.sameReservedDirectory(path.join(moved, 'child'), reserved)).toBe(true)
    expect(mod.sameReservedDirectory(path.join(moved, 'not-yet', 'deeper'), reserved)).toBe(true)
    expect(mod.sameReservedDirectory(link, reserved)).toBe(true)
    expect(mod.sameReservedDirectory(childLink, reserved)).toBe(true)
    // Controls: unrelated directory, a reservation without identity, another device number, another birth time.
    expect(mod.sameReservedDirectory(path.join(base, 'other'), reserved)).toBe(false)
    expect(mod.sameReservedDirectory(moved, [{ root: rootA }])).toBe(false)
    expect(mod.sameReservedDirectory(moved, [{ root: rootA, identity: { ...identity, dev: st.dev + 1 } }])).toBe(false)
    if (identity.birthtimeMs) expect(mod.sameReservedDirectory(moved, [{ root: rootA, identity: { ...identity, birthtimeMs: identity.birthtimeMs + 1 } }])).toBe(false)
    // A volume id means the device number may have changed (reboot): inode + birth time decide.
    expect(mod.sameReservedDirectory(moved, [{ root: rootA, identity: { ...identity, dev: st.dev + 1, volumeId: 'vol' } }])).toBe(true)
  })

  it('the old engine mask also drops a row naming a reserved directory by identity after it moved; without identity it stays', async () => {
    const rootA = path.join(base, 'A')
    const st = await fs.stat(rootA)
    mod.reserveLegacyCutoverRoots(TX_A, [{ root: rootA, identity: { dev: st.dev, ino: st.ino, ...(st.birthtimeMs > 0 ? { birthtimeMs: st.birthtimeMs } : {}) } }])
    const moved = path.join(env.root, 'elsewhere', 'Renamed')
    await fs.mkdir(path.dirname(moved), { recursive: true })
    await fs.rename(rootA, moved)
    const keep = { vaultRoot: path.join(base, 'other'), entries: [{ id: 'k' }] }
    const cfg: Cfg = { cloudAccountId: 'B', cloudSync: { enabled: true }, entrySync: [{ vaultRoot: moved, entries: [{ id: 'm' }] }, { vaultRoot: path.join(moved, 'child'), entries: [] }, keep] }
    expect(await maskedWithQ(cfg)).toEqual({ cloudAccountId: 'B', cloudSync: { enabled: true }, entrySync: [keep] })
    // Control: the same rows against a Q row without identity (paths only) are not dropped.
    const file = mod.legacyCutoverRootsPath()
    await fs.writeFile(file, JSON.stringify({ version: 1, revision: 1, roots: [{ txId: TX_A, root: rootA }] }))
    expect(await maskedWithQ(cfg)).toBe(cfg)
    // Plain string lists (older callers) still work.
    expect(host.maskAmadeusConfig(cfg, { kind: 'none' }, false, [moved]).entrySync).toEqual([keep])
  })
})
