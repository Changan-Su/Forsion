/**
 * Market plugin updates under one-shot filesystem errors (a transient EIO / ENOMEM that chmod can't make): the updater must take a
 * read error for "don't know", never for "not there", and must not read again in the same pass and go on as if nothing happened.
 * The fs hook is pass-through unless a test sets it (same pattern as addonRebase.test.ts).
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { createMarketPluginUpdater, type MarketUpdateItem } from './marketPluginUpdates'
import { MARKET_MANIFEST, marketItemDir } from './marketInstall'

const fsHook = vi.hoisted(() => ({
  lstat: null as null | ((p: string) => Error | null),
  readFile: null as null | ((p: string) => Error | null),
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    lstat: ((p: string, ...rest: unknown[]) => { const e = fsHook.lstat?.(String(p)); return e ? Promise.reject(e) : (real.lstat as (...a: unknown[]) => Promise<unknown>)(p, ...rest) }) as typeof real.lstat,
    readFile: ((p: string, ...rest: unknown[]) => { const e = fsHook.readFile?.(String(p)); return e ? Promise.reject(e) : (real.readFile as (...a: unknown[]) => Promise<unknown>)(p, ...rest) }) as typeof real.readFile,
  }
})
const errno = (code: string, syscall: string, p: string): Error => Object.assign(new Error(`${code}: ${syscall} '${p}'`), { code, syscall, path: p })
/** Fails the first `times` matching calls, then passes through. */
const failing = (match: (p: string) => boolean, code: string, syscall: string, times = 1) => {
  let left = times
  return (p: string): Error | null => (match(p) && left-- > 0 ? errno(code, syscall, p) : null)
}

const homes: string[] = []
afterEach(async () => { fsHook.lstat = null; fsHook.readFile = null; await Promise.all(homes.splice(0).map((h) => rm(h, { recursive: true, force: true }))) })

const addon = (version: string, extra: Record<string, unknown> = {}) => ({ id: 'different-id', version, apiVersion: 2, extends: { id: 'flashcards' }, ...extra })
async function fixture(o: { manifest?: Record<string, unknown>; offered?: Record<string, unknown>; files?: Record<string, string>; addonsOn?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'market-updates-faults-')); homes.push(home)
  const type = 'amadeus-plugin' as const
  const item: MarketUpdateItem = { id: 'market-id', name: 'Test Plugin', type, installSlug: 'test-plugin', latestVersion: '1.1.0' }
  const target = marketItemDir(home, type, item.installSlug)!
  await mkdir(target, { recursive: true })
  await writeFile(join(target, MARKET_MANIFEST[type][0]), JSON.stringify(o.manifest ?? { id: 'different-id', version: '1.0.0', apiVersion: 1 }))
  await writeFile(join(target, 'main.js'), 'old')
  const offered = o.offered ?? { id: 'different-id', version: '1.1.0', apiVersion: 1 }
  const download = vi.fn(async () => { const z = new JSZip().file('manifest.json', JSON.stringify(offered)); for (const [n, t] of Object.entries(o.files ?? { 'main.js': 'new' })) z.file(n, t); return z.generateAsync({ type: 'nodebuffer' }) })
  const options = {
    home, appVersion: '2.12.1', protectedIds: () => new Set<string>(), lookup: vi.fn(async () => ({ ...item })), download, broadcast: vi.fn(),
    catalog: vi.fn(async () => [{ ...item }]), addonsOn: async () => o.addonsOn ?? true,
  }
  const updater = createMarketPluginUpdater(options); await updater.init()
  return { home, item, target, updater, options }
}
const mainJs = (f: { target: string }) => readFile(join(f.target, 'main.js'), 'utf8').catch((e) => `(${e.code})`)
const pendingDir = (home: string) => join(home, '.market-updates', 'amadeus-plugin', 'test-plugin')
const prevDir = (home: string) => join(home, '.market-updates', 'amadeus-plugin', '.test-plugin.previous')
const keptDir = (home: string, version: string) => join(home, '.plugin-versions', 'amadeus-plugin', 'test-plugin', version)
const asideOf = async (home: string) => (await readdir(join(home, '.market-updates', 'amadeus-plugin'))).filter((n) => n.startsWith('.test-plugin.previous.unreadable-'))

// ② A one-shot lstat EIO on an occupied version slot was taken for "free": recovering a code-less add-on's `.previous` then filed it
// over the good copy (stash renames the kept copy aside and deletes it). Now only ENOENT is "free"; any other error = don't know: the
// `.previous` stays where it is for the next launch, the kept copy is not touched. Negative control: the old `exists()` → the kept
// copy's main.js is gone (red).
it('a one-shot read error on the version slot is "don\'t know", not "free": the good copy kept there stays, the .previous waits for the next launch', async () => {
  const f = await fixture({ manifest: addon('1.1.0'), addonsOn: false })
  await rm(join(f.target, 'main.js'))
  // registered store item (with the switch off a code-less add-on can't be located, so the state is written as a launch would leave it)
  await mkdir(join(f.home, '.market-updates'), { recursive: true })
  await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify({ autoUpdateAll: true, items: [{ id: f.item.id, name: f.item.name, type: 'amadeus-plugin', slug: 'test-plugin', phase: 'idle', installedVersion: '1.1.0' }] }))
  // a good 1.0.0 already kept; a code-less 1.0.0 `.previous` left by a crash (with the switch off its full check fails: no main.js)
  await mkdir(keptDir(f.home, '1.0.0'), { recursive: true })
  await writeFile(join(keptDir(f.home, '1.0.0'), 'manifest.json'), JSON.stringify(addon('1.0.0'))); await writeFile(join(keptDir(f.home, '1.0.0'), 'main.js'), 'good kept')
  await mkdir(prevDir(f.home), { recursive: true }); await writeFile(join(prevDir(f.home), 'manifest.json'), JSON.stringify(addon('1.0.0')))
  fsHook.lstat = failing((p) => p === keptDir(f.home, '1.0.0'), 'EIO', 'lstat')
  const u = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await u.init()
  fsHook.lstat = null
  expect(await readFile(join(keptDir(f.home, '1.0.0'), 'main.js'), 'utf8').catch((e) => `(${e.code})`)).toBe('good kept')
  expect((await lstat(prevDir(f.home))).isDirectory()).toBe(true)
  // next launch, the slot reads: occupied → the code-less copy never replaces the kept one; it is set aside, not deleted
  const again = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await again.init()
  expect(await readFile(join(keptDir(f.home, '1.0.0'), 'main.js'), 'utf8')).toBe('good kept')
  await expect(lstat(prevDir(f.home))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await asideOf(f.home)).toHaveLength(1)
})

// A2: switch off, an ordinary staged update, the off-state probe's read of the staged manifest fails once (EIO) and the next read works.
// It used to read again further down and swap the update in without a fresh check. Now the probe's read error is this pass's read:
// the update goes the way a read error went before add-ons existed (an ordinary automatic update: pointer cleared, the next check
// downloads it again). Negative control: the re-read → main.js is 'new' (red).
it('switch off: a one-shot read error in the off-state probe is not read again in the same pass; the staged update is not swapped in', async () => {
  const f = await fixture({ addonsOn: false })
  await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  fsHook.readFile = failing((p) => p === join(pendingDir(f.home), 'manifest.json'), 'EIO', 'open')
  const u = createMarketPluginUpdater(f.options); await u.init()
  fsHook.readFile = null
  expect(await mainJs(f)).toBe('old')
  expect({ phase: u.snapshot().items[0].phase, pending: u.snapshot().items[0].pendingVersion }).toEqual({ phase: 'error', pending: undefined })
})
// The other half (off unchanged): a paused store source is decided before the staged package is read, as before add-ons existed:
// the same one-shot error leaves it staged.
it('switch off: a paused source with a one-shot read error in the probe stays staged, as before', async () => {
  const f = await fixture({ addonsOn: false })
  await f.updater.check()
  fsHook.readFile = failing((p) => p === join(pendingDir(f.home), 'manifest.json'), 'EIO', 'open')
  const u = createMarketPluginUpdater({ ...f.options, paused: () => true }); await u.init()
  fsHook.readFile = null
  expect(await mainJs(f)).toBe('old')
  expect(u.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  expect((await lstat(pendingDir(f.home))).isDirectory()).toBe(true)
})

// ③ ENOMEM opening a file is transient on Linux (open(2)): a queued rollback whose staged manifest hits it keeps its intent and pin for
// the next launch, like EIO. Negative control: ENOMEM missing from the read-failure list → intent cleared, pin left behind (red).
it('a queued rollback whose staged manifest can\'t be opened this time (ENOMEM) keeps its intent and pin for the next launch', async () => {
  const f = await fixture()
  await f.updater.check()
  const applied = createMarketPluginUpdater(f.options); await applied.init() // 1.1.0 live, 1.0.0 kept
  expect(await mainJs(f)).toBe('new')
  await cp(keptDir(f.home, '1.0.0'), pendingDir(f.home), { recursive: true })
  const stateFile = join(f.home, '.market-updates', 'state.json')
  const st = JSON.parse(await readFile(stateFile, 'utf8'))
  st.items[0] = { ...st.items[0], pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0', phase: 'staged' }
  await writeFile(stateFile, JSON.stringify(st))
  fsHook.readFile = failing((p) => p === join(pendingDir(f.home), 'manifest.json'), 'ENOMEM', 'open', 99)
  const u = createMarketPluginUpdater(f.options); await u.init()
  fsHook.readFile = null
  expect(u.snapshot().items[0]).toMatchObject({ pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0' })
  expect(await mainJs(f)).toBe('new')
  const again = createMarketPluginUpdater(f.options); await again.init()
  expect(await mainJs(f)).toBe('old')
})

// ② in the version store's own clean-up: an `.old-*` copy (its replacement never landed) is put back only into a free slot. A one-shot
// lstat EIO on the slot is "don't know": the `.old-*` stays for the next launch (it used to be renamed onto the slot, which fails on a
// non-empty folder — so this one is defensive: it is green before the fix too).
it('version store clean-up: an .old-* copy whose slot can\'t be checked this time stays for the next launch; the kept copy is untouched', async () => {
  const f = await fixture()
  const store = join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin')
  await mkdir(keptDir(f.home, '0.9.0'), { recursive: true })
  await writeFile(join(keptDir(f.home, '0.9.0'), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', apiVersion: 1 })); await writeFile(join(keptDir(f.home, '0.9.0'), 'main.js'), 'good kept')
  const old = join(store, '.old-0b6f2d4e-3a51-4c1b-9f7e-2d8c5a1b3e4f')
  await mkdir(old, { recursive: true })
  await writeFile(join(old, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', apiVersion: 1 })); await writeFile(join(old, 'main.js'), 'interrupted')
  fsHook.lstat = failing((p) => p === keptDir(f.home, '0.9.0'), 'EIO', 'lstat')
  const u = createMarketPluginUpdater(f.options); await u.init()
  fsHook.lstat = null
  expect(await readFile(join(keptDir(f.home, '0.9.0'), 'main.js'), 'utf8')).toBe('good kept')
  expect((await lstat(old)).isDirectory()).toBe(true)
})
