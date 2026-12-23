import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, mkdir, writeFile, readFile, readdir, rm, rename, symlink, lstat, chmod, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import JSZip from 'jszip'
import { createMarketPluginUpdater, type MarketUpdateItem } from './marketPluginUpdates'
import { compareMarketVersions, type MarketPluginType } from '../shared/marketPluginUpdates'
import { MARKET_MANIFEST, marketItemDir, storeKeepBefore, writeStorePlugin } from './marketInstall'
import { assertNotContentAddon } from './marketContentIpc'
import { writePluginInstallRecord } from './pluginInstallRecord'
import { denyFixtureReads } from './fsPermissions.testutil'

const homes: string[] = []
afterEach(async () => { await Promise.all(homes.splice(0).map((h) => rm(h, { recursive: true, force: true }))) })
async function fixture(type: MarketPluginType = 'amadeus-plugin') {
  const home = await mkdtemp(join(tmpdir(), 'market-updates-test-')); homes.push(home)
  const item: MarketUpdateItem = { id: 'market-id', name: 'Test Plugin', type, installSlug: 'test-plugin', latestVersion: '1.1.0' }
  const target = marketItemDir(home, type, item.installSlug)!
  const manifest = { id: 'different-id', version: '1.0.0', apiVersion: 1, ...(type === 'plugin' ? { entry: 'main.js' } : {}) }
  await mkdir(target, { recursive: true }); await writeFile(join(target, MARKET_MANIFEST[type][0]), JSON.stringify(manifest)); await writeFile(join(target, 'main.js'), 'old')
  let offered: Record<string, unknown> = { ...manifest, version: '1.1.0' }
  const lookup = vi.fn(async (_id: string) => ({ ...item })), download = vi.fn(async (_item: MarketUpdateItem) => new JSZip().file(MARKET_MANIFEST[type][0], JSON.stringify(offered)).file('main.js', 'new').generateAsync({ type: 'nodebuffer' }))
  const options = { home, appVersion: '2.12.1', protectedIds: () => new Set<string>(), lookup, download, broadcast: vi.fn() }
  const updater = createMarketPluginUpdater(options); await updater.init()
  return { home, item, target, updater, options, lookup, download, offer: (next: Record<string, unknown>) => { offered = next } }
}
it.each(['plugin', 'amadeus-plugin'] as const)('opt-in %s updates stage once, preserve active code and apply on the next startup', async (type) => {
  const f = await fixture(type)
  await f.updater.check(); expect(f.download).not.toHaveBeenCalled()
  await mkdir(join(f.home, 'plugins-data')); await writeFile(join(f.home, 'plugins-data', 'different-id.json'), '{"enabled":false,"secret":"kept"}')
  await writeFile(join(f.home, 'config.json'), '{"plugins":{"global":{"different-id":{"__enabled":false}}}}')
  await f.updater.setAutoUpdate(f.item.id, true)
  const a = f.updater.check(), b = f.updater.check(); expect(a).toBe(b); await a
  expect(f.download).toHaveBeenCalledTimes(1)
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  expect(f.updater.snapshot().items[0]).toMatchObject({ autoUpdate: true, phase: 'staged', pendingVersion: '1.1.0' })
  await f.updater.check(); expect(f.download).toHaveBeenCalledTimes(1)
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(next.snapshot().items[0]).toMatchObject({ autoUpdate: true, installedVersion: '1.1.0' }); expect(next.snapshot().items[0].pendingVersion).toBeUndefined()
  expect(await readFile(join(f.home, 'plugins-data', 'different-id.json'), 'utf8')).toContain('kept')
  expect(await readFile(join(f.home, 'config.json'), 'utf8')).toContain('"__enabled":false')
})
it('a copy whose manifest id was edited is checked against the host install record, so the store update replaces it (pluginInstallRecord.ts)', async () => {
  const f = await fixture()
  await writePluginInstallRecord(f.home, { dir: f.item.installSlug, id: 'different-id', source: 'store' })
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify({ id: 'my-thing', version: '1.0.0', apiVersion: 1 }))
  await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(JSON.parse(await readFile(join(f.target, 'manifest.json'), 'utf8')).id).toBe('different-id')
})
it('an update whose package id differs from the install record is refused even when the edited manifest matches it', async () => {
  const f = await fixture()
  await writePluginInstallRecord(f.home, { dir: f.item.installSlug, id: 'recorded-id', source: 'store' })
  await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
})
it('turning off persists and prevents future downloads', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.setAutoUpdate(f.item.id, false)
  const next = createMarketPluginUpdater(f.options); await next.init(); await next.check()
  expect(next.snapshot().items[0].autoUpdate).toBe(false); expect(f.download).not.toHaveBeenCalled()
})
it('disabling during a download prevents publishing it', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true)
  const original = f.options.download
  let release!: () => void, started!: () => void
  const start = new Promise<void>((r) => { started = r }), pause = new Promise<void>((r) => { release = r })
  f.options.download = vi.fn(async (item) => { started(); await pause; return original(item) })
  const run = f.updater.check(); await start; await f.updater.setAutoUpdate(f.item.id, false); release(); await run
  expect(f.updater.snapshot().items[0]).toMatchObject({ autoUpdate: false, phase: 'idle' }); expect(f.updater.snapshot().items[0].pendingVersion).toBeUndefined()
})
it('an opt-in added while another download is running is checked in the same run', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true)
  const second = { ...f.item, id: 'second-market-id', installSlug: 'second-plugin' }
  const target = marketItemDir(f.home, second.type, second.installSlug)!
  await mkdir(target, { recursive: true }); await writeFile(join(target, 'manifest.json'), '{"id":"different-id","version":"1.0.0"}'); await writeFile(join(target, 'main.js'), 'old')
  f.options.lookup = vi.fn(async (id: string) => id === second.id ? second : f.item)
  const original = f.options.download
  let release!: () => void, started!: () => void
  const start = new Promise<void>((r) => { started = r }), pause = new Promise<void>((r) => { release = r })
  f.options.download = vi.fn(async (item) => { if (item.id === f.item.id) { started(); await pause }; return original(item) })
  const run = f.updater.check(); await start; await f.updater.setAutoUpdate(second.id, true); release(); await run
  expect(f.updater.snapshot().items.filter((x) => x.pendingVersion === '1.1.0')).toHaveLength(2)
})
it.each([
  { id: 'another-plugin', version: '1.1.0' },
  { id: 'different-id', version: '1.1.0', apiVersion: 99 },
  { id: 'different-id', version: '1.1.0', minAppVersion: '9.0.0' },
  { id: 'different-id', version: '1.0.9' },
  { id: 'different-id', version: '1.1.0', main: 'missing.js' },
])('rejects an invalid update and leaves the installed package usable: %j', async (offered) => {
  const f = await fixture(); f.offer(offered); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  expect(f.updater.snapshot().items[0].phase).toBe('error'); expect(f.updater.snapshot().items[0].pendingVersion).toBeUndefined()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
})
it('failed rechecks retain a previously staged version and recover on retry', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  f.lookup.mockRejectedValueOnce(new Error('offline')); await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error', pendingVersion: '1.1.0', error: 'offline' })
  await f.updater.check(); expect(f.updater.snapshot().items[0].phase).toBe('staged')
})
it('uninstall clearing removes the preference and pending package; deleted plugins are never resurrected', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  await f.updater.exclusive(async () => { await rm(f.target, { recursive: true }); await f.updater.forget(f.item.type, f.item.installSlug) })
  const next = createMarketPluginUpdater(f.options); await next.init(); await next.check()
  expect(next.snapshot().items).toEqual([]); await expect(lstat(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('startup rejects a tampered pending identity and restores interrupted package activation', async () => {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  const pending = join(f.home, '.market-updates', f.item.type, f.item.installSlug)
  await writeFile(join(pending, 'manifest.json'), '{"id":"impostor","version":"1.1.0"}')
  await rename(f.target, join(f.home, '.market-updates', f.item.type, '.test-plugin.previous'))
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old'); expect(next.snapshot().items[0].phase).toBe('error')
})
it('core packages, uninstalled items, non-plugin content and linked dev roots cannot opt in', async () => {
  const f = await fixture(); f.options.protectedIds = () => new Set(['different-id'])
  await expect(f.updater.setAutoUpdate(f.item.id, true)).rejects.toThrow('protected')
  f.options.protectedIds = () => new Set(); f.item.type = 'skill'
  await expect(f.updater.setAutoUpdate(f.item.id, true)).rejects.toThrow('not a market plugin')
  f.item.type = 'amadeus-plugin'; await rename(f.target, `${f.target}-dev`); await symlink(`${f.target}-dev`, f.target)
  await expect(f.updater.setAutoUpdate(f.item.id, true)).rejects.toThrow('protected')
})
it('version comparison rejects unknown versions and respects prerelease order', () => {
  expect(compareMarketVersions('HEAD', '1.0.0')).toBeNull()
  expect(compareMarketVersions('1.1.0-rc.2', '1.1.0-rc.1')).toBe(1)
  expect(compareMarketVersions('1.1.0', '1.1.0-rc.2')).toBe(1)
  expect(compareMarketVersions('v1.1.0+build', '1.1.0')).toBe(0)
  expect(compareMarketVersions('1.0.0', '2.0.0')).toBe(-1)
})

// ── 11-06: default on, global switch, version store, rollback and pin ──
async function installed(home: string, type: MarketPluginType, slug: string, manifest: Record<string, unknown>, body = 'code') {
  const dir = marketItemDir(home, type, slug)!
  await rm(dir, { recursive: true, force: true }); await mkdir(dir, { recursive: true })
  await writeFile(join(dir, MARKET_MANIFEST[type][0]), JSON.stringify(manifest)); await writeFile(join(dir, 'main.js'), body)
  return dir
}
const kept = (home: string, type: MarketPluginType, slug: string, version: string) => join(home, '.plugin-versions', type, slug, version)
async function catalogFixture() {
  const f = await fixture()
  const options = { ...f.options, catalog: vi.fn(async () => [{ ...f.item }, { id: 'other', name: 'Other', type: 'skill', installSlug: 'test-plugin' }]) }
  const updater = createMarketPluginUpdater(options); await updater.init()
  return { ...f, options, updater }
}
it('default on: a store install without its own choice is found through the catalog and updated', async () => {
  const f = await catalogFixture()
  await f.updater.check()
  expect(f.download).toHaveBeenCalledTimes(1)
  expect(f.updater.snapshot()).toMatchObject({ autoUpdateAll: true, items: [{ id: 'market-id', autoUpdate: true, pendingVersion: '1.1.0' }] })
  expect(f.updater.snapshot().items[0].autoUpdateChoice).toBeUndefined()
})
it('an explicit per-plugin off from an older build stays off; the global switch only moves plugins without a choice', async () => {
  const f = await fixture()
  await mkdir(join(f.home, '.market-updates'), { recursive: true })
  await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify({ items: [{ id: 'market-id', name: 'Test', type: 'amadeus-plugin', slug: 'test-plugin', autoUpdate: false, phase: 'idle' }] }))
  const a = createMarketPluginUpdater(f.options); await a.init(); await a.check()
  expect(a.snapshot().items[0]).toMatchObject({ autoUpdate: false, autoUpdateChoice: false }); expect(f.download).not.toHaveBeenCalled()
  const g = await catalogFixture(); await g.updater.setAutoUpdateAll(false); await g.updater.check()
  expect(g.download).not.toHaveBeenCalled(); expect(g.updater.snapshot().items[0]).toMatchObject({ autoUpdate: false })
  const again = createMarketPluginUpdater(g.options); await again.init(); expect(again.snapshot().autoUpdateAll).toBe(false)
  await again.setAutoUpdateAll(true); await again.check(); expect(g.download).toHaveBeenCalledTimes(1)
})
it('an unreadable state file is not rewritten from defaults', async () => {
  const f = await fixture()
  await mkdir(join(f.home, '.market-updates'), { recursive: true }); await writeFile(join(f.home, '.market-updates', 'state.json'), '{"items":[{"id":')
  const u = createMarketPluginUpdater({ ...f.options, catalog: async () => [f.item] })
  await expect(u.init()).rejects.toThrow(); await u.check()
  expect(f.download).not.toHaveBeenCalled(); expect(await readFile(join(f.home, '.market-updates', 'state.json'), 'utf8')).toBe('{"items":[{"id":')
})
it('an applied update keeps the old version; rollback swaps it back, pins, and resuming auto-update releases the pin', async () => {
  const f = await catalogFixture(); await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(await readFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), 'main.js'), 'utf8')).toBe('old')
  expect(next.snapshot().items[0].keptVersions).toMatchObject([{ version: '1.0.0', compatible: true }])
  const r = await next.rollback('amadeus-plugin', 'test-plugin', '1.0.0')
  expect(r).toEqual({ ok: true, type: 'amadeus-plugin', slug: 'test-plugin', version: '1.0.0' })
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  expect(next.snapshot().items[0]).toMatchObject({ pinnedVersion: '1.0.0', autoUpdate: false, installedVersion: '1.0.0', keptVersions: [{ version: '1.1.0', compatible: true }] })
  await next.check(); expect(f.download).toHaveBeenCalledTimes(1) // pinned: no download
  await next.setAutoUpdateAll(true); await next.check(); expect(f.download).toHaveBeenCalledTimes(1) // the global switch does not unpin
  await next.setAutoUpdate('market-id', true); expect(next.snapshot().items[0].pinnedVersion).toBeUndefined()
  await next.check(); expect(f.download).toHaveBeenCalledTimes(2)
})
it.runIf(process.platform === 'win32')('a Windows directory lock defers rollback until startup and keeps the version pinned', async () => {
  const f = await fixture('plugin')
  await f.updater.setAutoUpdate(f.item.id, true)
  await f.updater.check()
  const installed = createMarketPluginUpdater(f.options)
  await installed.init()
  const entry = join(f.target, 'main.js')
  expect(await readFile(entry, 'utf8')).toBe('new')

  // Windows keeps a directory in use while a process has it as its working directory.
  const holder = spawn(process.execPath, ['-e', 'process.stdin.resume(); console.log("ready")'], {
    cwd: f.target, windowsHide: true,
  })
  const exited = once(holder, 'exit')
  try {
    await Promise.race([
      once(holder.stdout, 'data', { signal: AbortSignal.timeout(2000) }),
      exited.then(() => { throw new Error('Directory lock process exited before it was ready') }),
    ])
    expect(await installed.exclusive(() => installed.rollback('plugin', f.item.installSlug, '1.0.0')))
      .toMatchObject({ ok: true, deferred: true })
    expect(await readFile(entry, 'utf8')).toBe('new')
    const stillBusy = createMarketPluginUpdater(f.options)
    await stillBusy.init()
    expect(stillBusy.snapshot().items[0]).toMatchObject({
      installedVersion: '1.1.0', pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0',
    })
  } finally {
    holder.kill()
    await exited
  }

  const restarted = createMarketPluginUpdater(f.options)
  await restarted.init()
  await restarted.check()
  expect(await readFile(entry, 'utf8')).toBe('old')
  expect(restarted.snapshot().items[0]).toMatchObject({ installedVersion: '1.0.0', pinnedVersion: '1.0.0', autoUpdate: false })
  expect(restarted.snapshot().items[0].pendingVersion).toBeUndefined()
  expect(f.download).toHaveBeenCalledTimes(1)
})
it('pinning by installing an older version drops an update staged before it', async () => {
  const f = await catalogFixture(); await f.updater.check()
  expect(f.updater.snapshot().items[0].pendingVersion).toBe('1.1.0')
  await f.updater.exclusive(() => f.updater.recordInstall({ id: 'market-id', type: 'amadeus-plugin', slug: 'test-plugin', pinned: true }))
  expect(f.updater.snapshot().items[0]).toMatchObject({ pinnedVersion: '1.0.0', autoUpdate: false }); expect(f.updater.snapshot().items[0].pendingVersion).toBeUndefined()
  await expect(lstat(join(f.home, '.market-updates', 'amadeus-plugin', 'test-plugin'))).rejects.toMatchObject({ code: 'ENOENT' })
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
})
it('a staged update from a store source is not swapped in after the source is removed or switched off', async () => {
  const f = await fixture()
  await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  const next = createMarketPluginUpdater({ ...f.options, paused: () => true }); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  // Paused is not "delete": the downloaded package stays (the source table may just be unreadable this launch).
  expect(next.snapshot().items[0]).toMatchObject({ pendingVersion: '1.1.0', phase: 'staged' })
  const back = createMarketPluginUpdater(f.options); await back.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
})
it('a source removed while its update downloads keeps the update from being staged', async () => {
  const f = await fixture()
  let gone = false
  const u = createMarketPluginUpdater({ ...f.options, paused: () => gone, download: async (item: MarketUpdateItem) => { const buf = await f.download(item); gone = true; return buf } })
  await u.init(); await u.setAutoUpdate(f.item.id, true); await u.check()
  expect(u.snapshot().items[0].pendingVersion).toBeUndefined()
})
it('a staged update is discarded at startup when the plugin was pinned after it was downloaded', async () => {
  const f = await catalogFixture(); await f.updater.check()
  const state = JSON.parse(await readFile(join(f.home, '.market-updates', 'state.json'), 'utf8'))
  state.items[0].pinnedVersion = '1.0.0'
  await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify(state))
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old'); expect(next.snapshot().items[0].pendingVersion).toBeUndefined()
})
it('manual installs keep the replaced version, the store keeps the two most recent, and uninstall removes it', async () => {
  const f = await catalogFixture()
  for (const v of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) {
    await f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', `${v}-next`))
    await installed(f.home, 'amadeus-plugin', 'test-plugin', { id: 'different-id', version: `${v}-next` }, v)
    await new Promise((r) => setTimeout(r, 15))
  }
  await f.updater.exclusive(() => f.updater.recordInstall({ id: 'market-id', type: 'amadeus-plugin', slug: 'test-plugin', pinned: false }))
  expect(f.updater.snapshot().items[0].keptVersions!.map((v) => v.version)).toEqual(['1.2.0-next', '1.1.0-next'])
  await f.updater.exclusive(() => f.updater.forget('amadeus-plugin', 'test-plugin'))
  await expect(lstat(join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('automatic update of a locally adapted add-on (applied at startup): the adapted copy goes to the old versions, over a same-version copy kept there (as on main)', async () => {
  const f = await fixture()
  const at = kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0')
  await mkdir(at, { recursive: true })
  await writeFile(join(at, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0', apiVersion: 1 })); await writeFile(join(at, 'main.js'), 'store original')
  await writeFile(join(f.target, 'main.js'), 'adapted'); await writeFile(join(f.target, 'adapted-extra.js'), 'x')
  await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  await expect(lstat(join(f.target, 'adapted-extra.js'))).rejects.toMatchObject({ code: 'ENOENT' }) // whole-folder swap: nothing left over
  expect(await readFile(join(at, 'main.js'), 'utf8')).toBe('adapted')
  expect(await readFile(join(at, 'adapted-extra.js'), 'utf8')).toBe('x')
})
it('manual update of a locally adapted add-on: its copy replaces the one already kept under that version (adapted goes to the old versions); without replace the kept one stays', async () => {
  for (const replace of [false, true]) {
    const f = await catalogFixture()
    const at = kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0')
    // the Store original of 1.0.0 is already in the version store (an earlier rollback / deferred swap left it there)
    await mkdir(at, { recursive: true })
    await writeFile(join(at, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0', apiVersion: 1 })); await writeFile(join(at, 'main.js'), 'store original')
    // the live folder is the copy adapted on this device (same version number)
    await writeFile(join(f.target, 'main.js'), 'adapted')
    await f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.1.0', replace))
    expect(await readFile(join(at, 'main.js'), 'utf8')).toBe(replace ? 'adapted' : 'store original')
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('adapted') // the live folder is only copied
    expect((await readdir(join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin'))).filter((n) => n.startsWith('.'))).toEqual([]) // no leftovers
  }
})
it('keeping the adapted copy fails (version store unwritable): with replace the install stops before anything is overwritten; without, it is logged and skipped as before', async () => {
  for (const replace of [false, true]) {
    const f = await catalogFixture()
    await mkdir(join(f.home, '.plugin-versions', 'amadeus-plugin'), { recursive: true })
    await writeFile(join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin'), 'not a folder')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.1.0', replace))
    if (replace) await expect(run).rejects.toThrow(/could not be kept/)
    else await expect(run).resolves.toEqual({ kept: false, why: 'failed' })
    warn.mockRestore()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  }
})
// ── B1 follow-up (independent review P2, 12-11): with `replace` the caller learns whether the adapted copy was kept ──
const storeTree = async (home: string): Promise<string[]> => {
  const root = join(home, '.plugin-versions', 'amadeus-plugin', 'test-plugin')
  const out: string[] = []
  const walk = async (d: string, rel: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(p, r); else out.push(`${r}=${await readFile(p, 'utf8').catch(() => '?')}`)
    }
  }
  await walk(root, '')
  return out.sort()
}
it('replace + not kept because of a read error (the folder can\'t be walked / the manifest can\'t be read): the install stops, nothing moves; without replace it is skipped as before', async () => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return
  for (const broken of ['walk', 'manifest'] as const) {
    for (const replace of [true, false]) {
      const f = await catalogFixture()
      const sub = join(f.target, 'locked')
      if (broken === 'walk') { await mkdir(sub); await writeFile(join(sub, 'x.js'), 'x'); await chmod(sub, 0o000) }
      else await writeFile(join(f.target, 'manifest.json'), '{ not json')
      const before = await storeTree(f.home)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const run = f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.1.0', replace))
        if (replace) await expect(run).rejects.toThrow(/could not be kept/)
        else await expect(run).resolves.toEqual({ kept: false, why: broken === 'walk' ? 'unreadable' : 'not-installed' })
      } finally { warn.mockRestore(); if (broken === 'walk') await chmod(sub, 0o755) }
      expect(await storeTree(f.home)).toEqual(before)
      expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
    }
  }
})
it('replace + not kept by rule (over the size cap / a version that can\'t name a store folder): goes on as on main and says why; a same-version call with replace stops (the versions disagree)', async () => {
  // over the cap: a sparse file reports > 200 MB without using the disk
  {
    const f = await catalogFixture()
    await truncate(join(f.target, 'big.bin'), 201 * 1024 * 1024).catch(async () => { await writeFile(join(f.target, 'big.bin'), ''); await truncate(join(f.target, 'big.bin'), 201 * 1024 * 1024) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.1.0', true))).resolves.toEqual({ kept: false, why: 'too-big' })
    expect(warn.mock.calls.flat().join(' ')).toMatch(/not kept \(larger than/)
    warn.mockRestore()
    expect(await storeTree(f.home)).toEqual([])
  }
  // a version string the store can't use as a folder name (the update manifest check refuses it too)
  {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0.1', apiVersion: 1 }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.1.0', true))).resolves.toEqual({ kept: false, why: 'version' })
    warn.mockRestore()
  }
  // same version with replace: never silently skipped
  {
    const f = await catalogFixture()
    await expect(f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.0', true))).rejects.toThrow(/same version/)
    await expect(f.updater.exclusive(() => f.updater.keepBeforeInstall('amadeus-plugin', 'test-plugin', '1.0', false))).resolves.toEqual({ kept: false, why: 'same-version' })
  }
})
it('manual install wiring (storeKeepBefore × writeStorePlugin × the real keepBeforeInstall): the Store listing still says the installed version, the package says 1.1.0 → the adapted copy is kept under 1.0.0', async () => {
  const f = await catalogFixture()
  const addon = (version: string) => ({ id: 'different-id', version, apiVersion: 1, extends: { id: 'flashcards' } })
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0'))); await writeFile(join(f.target, 'main.js'), 'adapted')
  const buf = await new JSZip().file('manifest.json', JSON.stringify(addon('1.1.0'))).file('main.js', 'store 1.1.0').generateAsync({ type: 'nodebuffer' })
  const rebase = { storeRecord: async () => 'adapted' as const, storeReinstall: async () => { throw new Error('not a reinstall') } }
  await f.updater.exclusive(() => writeStorePlugin({
    buf, dest: f.target, slug: 'test-plugin', rebase, isBuiltin: () => false,
    keepBefore: storeKeepBefore(f.updater.keepBeforeInstall, 'amadeus-plugin', 'test-plugin', '1.0.0' /* stale listing */),
  }))
  expect(await readFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), 'main.js'), 'utf8')).toBe('adapted')
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('store 1.1.0')
})
// Store add-on packages (manifest `extends`, add-on API 2): compatible only while "Plugin add-ons" is on for this launch.
describe('add-on packages and the "Plugin add-ons" switch', () => {
  const addon = (version: string) => ({ id: 'different-id', version, apiVersion: 2, extends: { id: 'flashcards' } })
  async function addonFixture(on: boolean) {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0')))
    f.offer(addon('1.1.0'))
    const options = { ...f.options, addonsOn: async () => on }
    const updater = createMarketPluginUpdater(options); await updater.init()
    return { ...f, options, updater }
  }
  it.each([true, false])('automatic update (switch on: %s): on → staged and swapped in at the next launch; off → refused as before', async (on) => {
    const f = await addonFixture(on)
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject(on ? { phase: 'staged', pendingVersion: '1.1.0' } : { phase: 'error' })
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe(on ? 'new' : 'old')
  })
  it.each([true, false])('a kept add-on version (switch on: %s): listed as compatible and rolled back only when on', async (on) => {
    const f = await addonFixture(on)
    const at = kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0')
    await mkdir(at, { recursive: true })
    await writeFile(join(at, 'manifest.json'), JSON.stringify(addon('0.9.0'))); await writeFile(join(at, 'main.js'), 'kept 0.9.0')
    await f.updater.check(); await f.updater.refresh()
    expect(f.updater.snapshot().items[0].keptVersions).toMatchObject([{ version: '0.9.0', compatible: on }])
    const run = f.updater.rollback('amadeus-plugin', 'test-plugin', '0.9.0')
    if (on) await run; else await expect(run).rejects.toThrow('incompatible')
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe(on ? 'kept 0.9.0' : 'old')
  })
})
it('a kept version this Forsion cannot run is listed as incompatible and refused', async () => {
  const f = await catalogFixture()
  await mkdir(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), { recursive: true })
  await writeFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', minAppVersion: '9.0.0' }))
  await writeFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), 'main.js'), 'ancient')
  await f.updater.check(); await f.updater.refresh()
  expect(f.updater.snapshot().items[0].keptVersions).toMatchObject([{ version: '0.9.0', compatible: false }])
  await expect(f.updater.rollback('amadeus-plugin', 'test-plugin', '0.9.0')).rejects.toThrow('incompatible')
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
})
it('hand-copied plugins keep each version they show and can roll back; linked dev roots and core packages are left alone', async () => {
  const f = await fixture()
  const dir = await installed(f.home, 'amadeus-plugin', 'hand-made', { id: 'hand-made', version: '1.0.0' }, 'v1')
  await installed(f.home, 'amadeus-plugin', 'core-pkg', { id: 'core-pkg', version: '1.0.0' })
  await mkdir(join(f.home, 'dev-src'), { recursive: true }); await writeFile(join(f.home, 'dev-src', 'manifest.json'), '{"id":"dev","version":"1.0.0"}'); await writeFile(join(f.home, 'dev-src', 'main.js'), 'x')
  await symlink(join(f.home, 'dev-src'), marketItemDir(f.home, 'amadeus-plugin', 'dev')!)
  const u = createMarketPluginUpdater({ ...f.options, protectedIds: () => new Set(['core-pkg']) }); await u.init()
  await u.exclusive(() => u.keepLocalVersions())
  await installed(f.home, 'amadeus-plugin', 'hand-made', { id: 'hand-made', version: '1.1.0' }, 'v2')
  await u.exclusive(() => u.keepLocalVersions())
  expect(u.snapshot().local.map((x) => x.slug).sort()).toEqual(['hand-made', 'test-plugin'])
  expect(u.snapshot().local.find((x) => x.slug === 'hand-made')).toMatchObject({ version: '1.1.0', keptVersions: [{ version: '1.0.0', compatible: true }] })
  await expect(lstat(join(f.home, '.plugin-versions', 'amadeus-plugin', 'dev'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(lstat(join(f.home, '.plugin-versions', 'amadeus-plugin', 'core-pkg'))).rejects.toMatchObject({ code: 'ENOENT' })
  await u.exclusive(() => u.rollback('amadeus-plugin', 'hand-made', '1.0.0'))
  expect(await readFile(join(dir, 'main.js'), 'utf8')).toBe('v1')
  expect(u.snapshot().local.find((x) => x.slug === 'hand-made')).toMatchObject({ version: '1.0.0', keptVersions: [{ version: '1.1.0', compatible: true }] })
})
it('startup puts back a live folder left mid-rollback, and files a finished one as a kept version', async () => {
  const f = await fixture()
  const store = join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin')
  await mkdir(store, { recursive: true }); await rename(f.target, join(store, '.swap-crash'))
  const a = createMarketPluginUpdater(f.options); await a.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  await installed(f.home, 'amadeus-plugin', 'stray', { id: 'stray', version: '2.0.0' }, 'live')
  const strayStore = join(f.home, '.plugin-versions', 'amadeus-plugin', 'stray'); await mkdir(join(strayStore, '.swap-done'), { recursive: true })
  await writeFile(join(strayStore, '.swap-done', 'manifest.json'), '{"id":"stray","version":"2.1.0"}'); await writeFile(join(strayStore, '.swap-done', 'main.js'), 'replaced')
  const b = createMarketPluginUpdater(f.options); await b.init()
  expect(await readFile(join(strayStore, '2.1.0', 'main.js'), 'utf8')).toBe('replaced')
  expect(b.snapshot().local.find((x) => x.slug === 'stray')?.keptVersions).toMatchObject([{ version: '2.1.0' }])
})
it('a normal reinstall keeps the plugin pinned (at the version now installed)', async () => {
  const f = await catalogFixture()
  await f.updater.exclusive(() => f.updater.recordInstall({ id: 'market-id', type: 'amadeus-plugin', slug: 'test-plugin', pinned: true }))
  await installed(f.home, 'amadeus-plugin', 'test-plugin', { id: 'different-id', version: '1.0.5' })
  await f.updater.exclusive(() => f.updater.recordInstall({ id: 'market-id', type: 'amadeus-plugin', slug: 'test-plugin', pinned: false }))
  expect(f.updater.snapshot().items[0]).toMatchObject({ pinnedVersion: '1.0.5', autoUpdate: false })
})
it('uninstall then restore from the trash keeps the explicit choice and a pin that still matches', async () => {
  const f = await catalogFixture()
  await f.updater.setAutoUpdate('market-id', false)
  await f.updater.exclusive(() => f.updater.recordInstall({ id: 'market-id', type: 'amadeus-plugin', slug: 'test-plugin', pinned: true }))
  const saved = join(f.home, 'trash-copy'); await rename(f.target, saved)
  await f.updater.exclusive(() => f.updater.forget('amadeus-plugin', 'test-plugin'))
  expect(f.updater.snapshot().items).toEqual([])
  await rename(saved, f.target) // Undo
  const next = createMarketPluginUpdater(f.options); await next.init(); await next.check()
  expect(next.snapshot().items[0]).toMatchObject({ autoUpdate: false, autoUpdateChoice: false, pinnedVersion: '1.0.0' }); expect(f.download).not.toHaveBeenCalled()
})
it('rolling back a store plugin the catalog has not matched yet registers it and persists the pin', async () => {
  const f = await fixture()
  await mkdir(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), { recursive: true })
  await writeFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0' }))
  await writeFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '0.9.0'), 'main.js'), 'older')
  await f.updater.rollback('amadeus-plugin', 'test-plugin', '0.9.0', { id: 'market-id', name: 'Test Plugin' })
  const next = createMarketPluginUpdater({ ...f.options, catalog: async () => [f.item] }); await next.init(); await next.check()
  expect(next.snapshot().items[0]).toMatchObject({ id: 'market-id', pinnedVersion: '0.9.0', autoUpdate: false }); expect(f.download).not.toHaveBeenCalled()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('older')
})

// ── Plugin add-ons phase 2 step 3: "Hold updates when an add-on won't match" ──
const HOLD = (version: string) => ({ version, at: 1, addons: [{ id: 'addon-a', name: 'Add-on A', reason: 'event-gone', detail: 'review' }] })
async function stagedFixture() {
  const f = await fixture(); await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  return f
}
const stateOf = async (home: string) => JSON.parse(await readFile(join(home, '.market-updates', 'state.json'), 'utf8'))
it('a recorded hold keeps exactly that staged version staged at the next launch, and only while the switch is on', async () => {
  const f = await stagedFixture()
  // The switch is off by default: the main window's conclusion is refused, nothing held.
  await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
  expect(f.updater.snapshot().items[0].addonHold).toBeUndefined()
  await f.updater.setHoldOnAddonMismatch(f.item.id, true)
  await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
  expect((await stateOf(f.home)).items[0]).toMatchObject({ holdOnAddonMismatch: true, addonHold: { version: '1.1.0' } })
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  expect(next.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0', addonHold: { version: '1.1.0' } })
  // Held again at the launch after that (the conclusion is persisted, not re-judged by the main process).
  const again = createMarketPluginUpdater(f.options); await again.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  // Released by the main window (no add-on stops any more) → swaps in at the next launch.
  await again.setAddonHold(f.item.id, null)
  const after = createMarketPluginUpdater(f.options); await after.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(after.snapshot().items[0].addonHold).toBeUndefined()
})
it('a hold is ignored when the switch was turned off, names an older staged version, or the user clicked "Update anyway"', async () => {
  // switch turned off (written by hand, e.g. an older build): the hold does nothing
  {
    const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true); await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
    const st = await stateOf(f.home); st.items[0].holdOnAddonMismatch = false
    await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify(st))
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
    expect(next.snapshot().items[0].addonHold).toBeUndefined()
  }
  // the hold names the version staged before (a newer download replaced it): void, swaps in
  {
    const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true)
    const st = await stateOf(f.home); st.items[0].addonHold = HOLD('1.0.5')
    await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify(st))
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
    expect((await stateOf(f.home)).items[0].addonHold).toBeUndefined()
  }
  // "Update anyway"
  {
    const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true); await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
    await f.updater.updateAnyway(f.item.id, '1.1.0')
    expect(f.updater.snapshot().items[0]).toMatchObject({ addonHoldWaived: '1.1.0' }); expect(f.updater.snapshot().items[0].addonHold).toBeUndefined()
    // the main window re-checks and would hold again: refused for the waived version
    await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
    expect(f.updater.snapshot().items[0].addonHold).toBeUndefined()
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
    const after = (await stateOf(f.home)).items[0]
    expect(after.addonHoldWaived).toBeUndefined(); expect(after.holdOnAddonMismatch).toBe(true) // the user's switch stays
  }
})
it('a hold never applies with a paused store source either way, nor to a rollback; turning the switch off drops it', async () => {
  const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true); await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
  // paused and held at the same time: still staged, nothing deleted
  const both = createMarketPluginUpdater({ ...f.options, paused: () => true }); await both.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old'); expect(both.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  await both.setHoldOnAddonMismatch(f.item.id, false)
  expect((await stateOf(f.home)).items[0]).toMatchObject({ holdOnAddonMismatch: false }); expect((await stateOf(f.home)).items[0].addonHold).toBeUndefined()
  // a refused hold: version that isn't staged
  await both.setHoldOnAddonMismatch(f.item.id, true)
  await both.setAddonHold(f.item.id, HOLD('1.2.0')); expect(both.snapshot().items[0].addonHold).toBeUndefined()
  await expect(both.setAddonHold(f.item.id, { version: '1.1.0', at: 1, addons: [{ id: 'a', name: 'A', reason: 'whatever' }] })).rejects.toThrow()
  await expect(both.setAddonHold('unknown-id', HOLD('1.1.0'))).rejects.toThrow()
  // a staged rollback is never held
  const st = await stateOf(f.home); st.items[0].pendingRollback = true; st.items[0].addonHold = HOLD('1.1.0')
  await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify(st))
  const rb = createMarketPluginUpdater(f.options); await rb.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
})
it('with the "Plugin add-ons" switch off (or unreadable) at launch, a recorded hold is ignored', async () => {
  for (const addonsOn of [async () => false, async () => { throw new Error('config unreadable') }]) {
    const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true); await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
    const on = createMarketPluginUpdater({ ...f.options, addonsOn: async () => true }); await on.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old') // switch on: held
    const off = createMarketPluginUpdater({ ...f.options, addonsOn }); await off.init()
    expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
    expect((await stateOf(f.home)).items[0]).toMatchObject({ installedVersion: '1.1.0', holdOnAddonMismatch: true }) // the user's switch stays
  }
})
it('staging a newer version voids the hold for the one staged before', async () => {
  const f = await stagedFixture(); await f.updater.setHoldOnAddonMismatch(f.item.id, true); await f.updater.setAddonHold(f.item.id, HOLD('1.1.0'))
  f.lookup.mockImplementation(async () => ({ ...f.item, latestVersion: '1.2.0' })); f.offer({ id: 'different-id', version: '1.2.0', apiVersion: 1 })
  await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.2.0' }); expect(f.updater.snapshot().items[0].addonHold).toBeUndefined()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(next.snapshot().items[0]).toMatchObject({ installedVersion: '1.2.0' })
})
it('malformed hold fields from a hand edit or another build are ignored, never block the swap', async () => {
  const f = await stagedFixture()
  const st = await stateOf(f.home)
  Object.assign(st.items[0], { holdOnAddonMismatch: 'yes', addonHold: { version: '1.1.0', at: 'x', addons: [] }, addonHoldWaived: '../x', extra: { kept: true } })
  await writeFile(join(f.home, '.market-updates', 'state.json'), JSON.stringify(st))
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect((await stateOf(f.home)).items[0].extra).toEqual({ kept: true }) // unknown fields survive a rewrite
})
it('passes sanitized positions, diagnostics and author restrictions to the pre-swap check', async () => {
  const f = await fixture()
  f.offer({ id: 'different-id', version: '1.1.0', apiVersion: 1, extensible: { deep: false },
    extensionPoints: [{ name: 'cards', kind: 'data' }, { name: 'cards', kind: 'menu' }] })
  await f.updater.setAutoUpdate(f.item.id, true)
  await f.updater.check()
  expect((await f.updater.stagedPlugin(f.item.id))?.manifest).toMatchObject({
    extensionPoints: [{ name: 'cards', kind: 'data', version: 1 }], extensible: { deep: false },
    extensionPointProblems: [expect.stringContaining('duplicates')],
  })
})

it('stagedPlugin reads only the package staged for that store item: sanitized manifest, gate and changelog head', async () => {
  const f = await fixture()
  expect(await f.updater.stagedPlugin(f.item.id)).toBeNull() // nothing staged
  f.offer({ id: 'different-id', version: '1.1.0', apiVersion: 1, events: [{ name: 'review', label: 'Review' }, { name: 'Bad Name' }], minAppVersion: '2.0.0' })
  await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
  const dir = join(f.home, '.market-updates', 'amadeus-plugin', 'test-plugin')
  await writeFile(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## 1.1.0\n\n- New things\n')
  const info = await f.updater.stagedPlugin(f.item.id)
  expect(info).toMatchObject({ id: f.item.id, slug: 'test-plugin', version: '1.1.0', rollback: false, manifestId: 'different-id', gate: null, manifest: { apiVersion: 1, minAppVersion: '2.0.0', events: [{ name: 'review', label: 'Review' }] } })
  expect(info?.changelog).toContain('## 1.1.0')
  // the changelog is optional: unreadable → the manifest is still reported, without it
  await chmod(join(dir, 'CHANGELOG.md'), 0o000)
  // chmod can't make it unreadable as root or on Windows: then only the manifest half is asserted
  const blocked = await readFile(join(dir, 'CHANGELOG.md'), 'utf8').then(() => false, () => true)
  const noLog = await f.updater.stagedPlugin(f.item.id)
  await chmod(join(dir, 'CHANGELOG.md'), 0o644)
  expect(noLog).toMatchObject({ version: '1.1.0', gate: null }); if (blocked) expect(noLog?.changelog).toBeUndefined()
  expect(await f.updater.stagedPlugin('../test-plugin')).toBeNull()
  // the staged folder replaced by a link (or a version that no longer matches the state): unknown, nothing read through it
  const real = join(f.home, 'elsewhere'); await rename(dir, real); await symlink(real, dir)
  expect(await f.updater.stagedPlugin(f.item.id)).toBeNull()
  await rm(dir); await rename(real, dir)
  // …or the type folder above it
  const typeDir = join(f.home, '.market-updates', 'amadeus-plugin'), realType = join(f.home, 'elsewhere-type')
  await rename(typeDir, realType); await symlink(realType, typeDir)
  expect(await f.updater.stagedPlugin(f.item.id)).toBeNull()
  await rm(typeDir); await rename(realType, typeDir)
  expect(await f.updater.stagedPlugin(f.item.id)).not.toBeNull()
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.7', apiVersion: 1 }))
  expect(await f.updater.stagedPlugin(f.item.id)).toBeNull()
})
it('stagedPlugin reports the app gate of this machine for the staged manifest', async () => {
  const f = await stagedFixture()
  const dir = join(f.home, '.market-updates', 'amadeus-plugin', 'test-plugin')
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.1.0', apiVersion: 1, minAppVersion: '9.0.0' }))
  expect((await f.updater.stagedPlugin(f.item.id))?.gate).toBe('minApp')
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.1.0', apiVersion: 7 }))
  expect((await f.updater.stagedPlugin(f.item.id))?.gate).toBe('api')
})
it('the switch survives uninstall and restore like the auto-update choice', async () => {
  const f = await catalogFixture(); await f.updater.check(); await f.updater.setHoldOnAddonMismatch(f.item.id, true)
  await f.updater.forget(f.item.type, f.item.installSlug)
  expect((await stateOf(f.home)).removed?.[0]).toMatchObject({ id: f.item.id, holdOnAddonMismatch: true })
  const next = createMarketPluginUpdater(f.options); await next.init(); await next.check()
  expect(next.snapshot().items.find((x) => x.id === f.item.id)).toMatchObject({ holdOnAddonMismatch: true })
})


// ── 返修 E(12-12,Codex 补评 R1 P0-4 / P1-3 / P1-4):拓展包的自动更新和手动安装、桌面装载器用同一道闸 ──
describe('add-on packages: automatic updates pass the same gates as a manual install and the desktop loader', () => {
  const addon = (version: string, extra: Record<string, unknown> = {}) => ({ id: 'different-id', version, apiVersion: 2, extends: { id: 'flashcards' }, ...extra })
  const zipOf = (files: Record<string, string>) => { const z = new JSZip(); for (const [n, t] of Object.entries(files)) z.file(n, t); return z.generateAsync({ type: 'nodebuffer' }) }
  /** The gate main.ts hands in: the very function a manual install runs (marketContentIpc.ts), with the Store's answer stubbed. */
  const kindGate = (answer: { kind: string | null } | null, asked: string[] = []) => (id: string, buf: Buffer) => { asked.push(id); return assertNotContentAddon(buf, id, async () => answer) }
  async function addonFixture(on: boolean, more: Record<string, unknown> = {}) {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0')))
    f.offer(addon('1.1.0'))
    const options = { ...f.options, addonsOn: async () => on, ...more }
    const updater = createMarketPluginUpdater(options); await updater.init()
    return { ...f, options, updater }
  }
  const mainJs = (f: { target: string }) => readFile(join(f.target, 'main.js'), 'utf8').catch((e) => `(${e.code})`)
  const pendingDir = (f: { home: string }) => join(f.home, '.market-updates', 'amadeus-plugin', 'test-plugin')

  it('explains a missing minimum app version and leaves the installed add-on unchanged', async () => {
    const f = await addonFixture(true, { assertAddonKind: kindGate({ kind: 'feature' }) })
    f.offer(addon('1.1.0', { extends: { id: 'sample-base', uses: { replace: ['export'] } } }))
    await f.updater.setAutoUpdate(f.item.id, true)
    await f.updater.check()
    const item = f.updater.snapshot().items[0]
    expect(item).toMatchObject({ phase: 'error', error: expect.stringContaining('minAppVersion') })
    expect(item.pendingVersion).toBeUndefined()
    expect(await mainJs(f)).toBe('old')
  })

  // P0-4:负对照 = 撤掉 check() 里的种类闸 → 这两例照样暂存、下次启动换上(红)。
  it.each([
    [{ kind: 'content' }, 'install: content add-on'],
    [null, 'resolve: add-on kind unreadable'],
    [{ kind: null }, 'resolve: add-on kind unreadable'], // 返修 E 第二轮第 4 条:服务端答了、却没说种类 = 不知道
  ] as const)('switch on, the Store answers %j: the automatic update is refused like a manual install; nothing staged, the installed copy stays (R1 P0-4)', async (answer, error) => {
    const asked: string[] = []
    const f = await addonFixture(true, { assertAddonKind: kindGate(answer, asked) })
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(asked).toEqual([f.item.id])
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error', error })
    expect(f.updater.snapshot().items[0].pendingVersion).toBeUndefined()
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await mainJs(f)).toBe('old')
  })
  it('switch on and the Store says feature: staged and swapped in; switch off: the Store is never asked (as before) (R1 P0-4)', async () => {
    for (const on of [true, false]) {
      const asked: string[] = []
      const f = await addonFixture(on, { assertAddonKind: kindGate({ kind: 'feature' }, asked) })
      await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
      expect({ on, asked }).toEqual({ on, asked: on ? [f.item.id] : [] })
      const next = createMarketPluginUpdater(f.options); await next.init()
      expect({ on, main: await mainJs(f) }).toEqual({ on, main: on ? 'new' : 'old' })
    }
  })
  // 返修 E 第二轮第 4 条:v2 在条目是功能拓展时暂存、过了种类闸;之后商店把条目改判成内容(或种类读不出),v3 被拒 ——
  // v2 那份旧的通过记号随之作废,下次启动不换上 v2 的代码。负对照:只拒 v3、不动 v2 的记号 → 下次启动 v2 照样换上(红)。
  it('a later check that finds the item marked as content (or its kind unreadable) voids the approval of the version staged before: not swapped in (R1 P0-4)', async () => {
    for (const answer of [{ kind: 'content' }, null, { kind: null }] as const) {
      let store: { kind: string | null } | null = { kind: 'feature' }
      const f = await addonFixture(true, { assertAddonKind: (id: string, buf: Buffer) => assertNotContentAddon(buf, id, async () => store) })
      await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
      expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
      store = answer
      f.item.latestVersion = '1.2.0'; f.offer(addon('1.2.0'))
      await f.updater.check()
      expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error' })
      const next = createMarketPluginUpdater(f.options); await next.init()
      expect({ answer, main: await mainJs(f) }).toEqual({ answer, main: 'old' })
    }
  })
  // 第 4 条的另一面:只有种类闸的判定作废记号;下载 / 校验失败(和种类无关)不动已暂存那版的记号,下次启动照常换上。
  it('a later check that fails for another reason (a bad download) leaves the staged version approved: swapped in at the next launch', async () => {
    const f = await addonFixture(true, { assertAddonKind: kindGate({ kind: 'feature' }) })
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    f.item.latestVersion = '1.2.0'; f.offer(addon('1.2.0', { apiVersion: 99 }))
    await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error', pendingVersion: '1.1.0' })
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await mainJs(f)).toBe('new')
  })
  // 返修 E 第二轮第 2 条:没代码的拓展更新,新目录落地后、.previous 归档前进程没了;再启动时开关关着 → 读 .previous 的清单因为缺 main.js
  // 被拒,以前当「版本不明」整个删掉。现在归档只要版本号(从清单原文读);连原文都读不出的 .previous 留在原处。负对照:照旧 stash('') → 旧版没了(红)。
  it('a code-less add-on whose update landed just before the app died: with the switch off at the next launch the old copy is filed under its version, not deleted', async () => {
    const f = await addonFixture(true)
    await rm(join(f.target, 'main.js'))
    f.options.download = vi.fn(async () => zipOf({ 'manifest.json': JSON.stringify(addon('1.1.0')) }))
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    // init's two renames happened, the state was not written yet
    const previous = join(f.home, '.market-updates', 'amadeus-plugin', '.test-plugin.previous')
    await rename(f.target, previous); await rename(pendingDir(f), f.target)
    const off = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await off.init()
    expect(JSON.parse(await readFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), 'manifest.json'), 'utf8').catch((e) => `"${e.code}"`))).toMatchObject({ version: '1.0.0' })
    await expect(lstat(previous)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  // 同一个毛病在版本库收拾里:换存进版本库时被打断留下的 .old-*(替它的那份没落地)。没代码的拓展在 init 读开关之前读不过清单,
  // 以前当坏的删掉;现在按清单原文的版本号放回去。负对照:照旧 manifest() → 删掉(红)。
  it('a kept code-less add-on version left as .old-* by an interrupted filing is put back under its version, not deleted', async () => {
    const f = await addonFixture(true)
    const store = join(f.home, '.plugin-versions', 'amadeus-plugin', 'test-plugin')
    await mkdir(join(store, '.old-0b6f2d4e-3a51-4c1b-9f7e-2d8c5a1b3e4f'), { recursive: true })
    await writeFile(join(store, '.old-0b6f2d4e-3a51-4c1b-9f7e-2d8c5a1b3e4f', 'manifest.json'), JSON.stringify(addon('0.9.0')))
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(JSON.parse(await readFile(join(store, '0.9.0', 'manifest.json'), 'utf8').catch((e) => `"${e.code}"`))).toMatchObject({ version: '0.9.0' })
  })
  // 返修 E 第二轮第 5 条:暂存清单读一次失败(真实权限错误，不是坏文件)= 不知道:回退意图、钉版、暂存包都留着,
  // 下次再判;读得到了照常回退。开关开着关着都一样。负对照:照旧落进外层 catch → pendingRollback / pendingVersion 清掉、钉版留着(红)。
  it.skipIf(process.getuid?.() === 0)('a staged manifest that can\'t be read this time (a read error, not a bad file) keeps the queued rollback, its pin and the package for the next launch (R1 P1-3)', async () => {
    for (const on of [true, false]) {
      const f = await addonFixture(true)
      await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
      const applied = createMarketPluginUpdater(f.options); await applied.init() // 1.1.0 live, 1.0.0 kept
      await cp(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), pendingDir(f), { recursive: true })
      const stateFile = join(f.home, '.market-updates', 'state.json')
      const st = JSON.parse(await readFile(stateFile, 'utf8'))
      st.items[0] = { ...st.items[0], pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0', phase: 'staged' }
      await writeFile(stateFile, JSON.stringify(st))
      const manifest = join(pendingDir(f), 'manifest.json')
      const restore = denyFixtureReads(manifest)
      try {
        await expect(readFile(manifest)).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) })
        const u = createMarketPluginUpdater({ ...f.options, addonsOn: async () => on }); await u.init()
        expect({ on, item: u.snapshot().items[0] }).toMatchObject({ on, item: { pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0' } })
        expect(await mainJs(f)).toBe('new')
      } finally { restore() }
      const again = createMarketPluginUpdater(f.options); await again.init()
      expect({ on, main: await mainJs(f) }).toEqual({ on, main: 'old' })
    }
  })
  it('an add-on version staged without passing the kind gate (an older build staged it) is not swapped in; it goes through the gate again (R1 P0-4)', async () => {
    const f = await addonFixture(true) // no gate: stands for the build before this fix
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    const gated = { ...f.options, assertAddonKind: kindGate({ kind: 'content' }) }
    const next = createMarketPluginUpdater(gated); await next.init()
    expect(await mainJs(f)).toBe('old')
    expect(next.snapshot().items[0].pendingVersion).toBeUndefined()
    await next.check()
    expect(f.download).toHaveBeenCalledTimes(2)
    expect(next.snapshot().items[0]).toMatchObject({ phase: 'error', error: 'install: content add-on' })
  })

  // P1-3:负对照 = 关态照旧走 validate → 抛 incompatible → 外层 catch 清掉 pendingVersion / pendingRollback(红)。
  it('a staged add-on update survives a launch with the switch off, and is swapped in at the next launch with it on (R1 P1-3)', async () => {
    const f = await addonFixture(true)
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    const off = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await off.init()
    expect(off.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    expect(await mainJs(f)).toBe('old')
    expect((await lstat(pendingDir(f))).isDirectory()).toBe(true)
    const on = createMarketPluginUpdater(f.options); await on.init()
    expect(await mainJs(f)).toBe('new')
    expect(on.snapshot().items[0]).toMatchObject({ installedVersion: '1.1.0' })
  })
  it('a rollback to an add-on version queued for the next launch survives a launch with the switch off: pin and intent kept (R1 P1-3)', async () => {
    const f = await addonFixture(true)
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    const applied = createMarketPluginUpdater(f.options); await applied.init() // 1.1.0 live, 1.0.0 kept
    expect(await mainJs(f)).toBe('new')
    // What rollback() leaves when Windows keeps the folder busy (its deferred branch): the kept copy staged, pinned, pendingRollback.
    await cp(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), pendingDir(f), { recursive: true })
    const stateFile = join(f.home, '.market-updates', 'state.json')
    const st = JSON.parse(await readFile(stateFile, 'utf8'))
    st.items[0] = { ...st.items[0], pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0', phase: 'staged' }
    await writeFile(stateFile, JSON.stringify(st))
    const off = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await off.init()
    expect(off.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0' })
    expect(await mainJs(f)).toBe('new')
    const on = createMarketPluginUpdater(f.options); await on.init()
    expect(await mainJs(f)).toBe('old')
    expect(on.snapshot().items[0]).toMatchObject({ installedVersion: '1.0.0', pinnedVersion: '1.0.0' })
    expect(on.snapshot().items[0].pendingRollback).toBeUndefined()
  })
  it('switch off: a staged update that is not an add-on is swapped in exactly as before (R1 P1-3, off unchanged)', async () => {
    const f = await catalogFixture()
    const off = { ...f.options, addonsOn: async () => false }
    const u = createMarketPluginUpdater(off); await u.init(); await u.check()
    expect(u.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    const next = createMarketPluginUpdater(off); await next.init()
    expect(await mainJs(f)).toBe('new')
    expect(next.snapshot().items[0]).toMatchObject({ phase: 'current', installedVersion: '1.1.0' })
  })

  // P1-4:负对照 = 更新器只用 gatePluginManifest、入口照旧必须有 → 前两例被换上、第三例报 plugin entry missing(红)。
  it.each([
    ['extends: [] (the loader refuses it)', { 'manifest.json': JSON.stringify(addon('1.1.0', { extends: [] })), 'main.js': 'new' }],
    ['engine content (tangu-plugins/)', { 'manifest.json': JSON.stringify(addon('1.1.0')), 'main.js': 'new', 'tangu-plugins/x/tangu-plugin.json': '{"id":"x","entry":"index.mjs","apiVersion":1}' }],
  ])('switch on, a new version the desktop loader would refuse (%s) is not staged; the installed copy stays (R1 P1-4)', async (_name, files) => {
    const f = await addonFixture(true)
    f.options.download = vi.fn(async () => zipOf(files))
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error', error: 'install: incompatible plugin' })
    expect(f.updater.snapshot().items[0].pendingVersion).toBeUndefined()
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await mainJs(f)).toBe('old')
  })
  // 返修 E 第二轮第 9 条(A7):更新器和桌面装载器认「捆绑包」用同一个函数(readPluginBundle)。装载器不认点开头的子目录(spaces/.hidden/),
  // main.js 是个目录时它读不了、拒载;更新器以前按自己的认法当捆绑包放行,换上之后插件就坏了。负对照:更新器照旧自己认 → 暂存、下次启动换上(红)。
  it('switch on, an add-on whose main.js is a folder and whose only bundle marker sits in a dot folder is refused, as the desktop loader refuses it (A7)', async () => {
    const f = await addonFixture(true)
    f.options.download = vi.fn(async () => zipOf({ 'manifest.json': JSON.stringify(addon('1.1.0')), 'main.js/index.js': 'x', 'spaces/.hidden/space.json': '{}' }))
    await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'error', error: 'install: plugin entry missing' })
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await mainJs(f)).toBe('old')
  })
  // 「拓展的工具和技能」:装着的拓展带 tangu-plugins/,自动更新按装载器开关开着那一路判(addonEngine),整目录换上;
  // 负对照:assertCompatible 不带 addonEngine → 开着那一轮也是 'install: incompatible plugin'、v1 留着(红)
  it('an add-on that carries tools: updated (whole folder) only with "Add-on tools and skills" on; off, the staged package waits for a launch with it on', async () => {
    const engineAddon = (v: string) => addon(v, { minAppVersion: '2.15.3' })
    const pkg = (v: string, files: Record<string, string>) => zipOf({ 'manifest.json': JSON.stringify(engineAddon(v)), 'main.js': 'new', ...files })
    for (const engine of [true, false]) {
      const f = await catalogFixture()
      await writeFile(join(f.target, 'manifest.json'), JSON.stringify(engineAddon('1.0.0')))
      for (const t of ['a', 'b']) { await mkdir(join(f.target, 'tangu-plugins', t), { recursive: true }); await writeFile(join(f.target, 'tangu-plugins', t, 'tangu-plugin.json'), '{}') }
      const options = { ...f.options, appVersion: '2.15.3', addonsOn: async () => true, addonEngineOn: async () => engine, download: vi.fn(async () => pkg('1.1.0', { 'tangu-plugins/a/tangu-plugin.json': '{"v":2}' })) }
      const updater = createMarketPluginUpdater(options); await updater.init()
      await updater.setAutoUpdate(f.item.id, true); await updater.check()
      expect({ engine, item: updater.snapshot().items[0] }).toMatchObject({ engine, item: engine ? { phase: 'staged', pendingVersion: '1.1.0' } : { phase: 'error', error: 'install: incompatible plugin' } })
      if (!engine) continue
      // staged with the switch on, then a launch with it off: waits, nothing moves
      const off = createMarketPluginUpdater({ ...options, addonEngineOn: async () => false }); await off.init()
      expect(off.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
      expect(await mainJs(f)).toBe('old')
      expect(await readdir(join(f.target, 'tangu-plugins'))).toEqual(expect.arrayContaining(['a', 'b']))
      // a launch with it on: the whole folder is replaced (tool b, dropped in 1.1.0, is gone), the old version is kept
      const on = createMarketPluginUpdater(options); await on.init()
      expect(await mainJs(f)).toBe('new')
      expect(await readdir(join(f.target, 'tangu-plugins'))).toEqual(['a'])
      expect(on.snapshot().items[0]).toMatchObject({ installedVersion: '1.1.0' })
      expect((await lstat(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'))).isDirectory()).toBe(true)
    }
  })
  it('an installed add-on that carries tools is never updated to a release that is no longer an add-on', async () => {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0', { minAppVersion: '2.15.3' })))
    await mkdir(join(f.target, 'tangu-plugins', 'a'), { recursive: true })
    for (const engine of [true, false]) {
      const options = { ...f.options, appVersion: '2.15.3', addonsOn: async () => true, addonEngineOn: async () => engine, download: vi.fn(async () => zipOf({ 'manifest.json': JSON.stringify({ id: 'different-id', version: '1.1.0', apiVersion: 1 }), 'main.js': 'new', 'tangu-plugins/a/tangu-plugin.json': '{}' })) }
      const updater = createMarketPluginUpdater(options); await updater.init()
      await updater.setAutoUpdate(f.item.id, true); await updater.check()
      expect({ engine, item: updater.snapshot().items[0] }).toMatchObject({ engine, item: { phase: 'error', error: expect.stringContaining('no longer an add-on') } })
      expect(await mainJs(f)).toBe('old')
    }
  })
  it('an add-on that carries agents/ is never staged, switch on or off', async () => {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0', { minAppVersion: '2.15.3' })))
    const options = { ...f.options, appVersion: '2.15.3', addonsOn: async () => true, addonEngineOn: async () => true, download: vi.fn(async () => zipOf({ 'manifest.json': JSON.stringify(addon('1.1.0', { minAppVersion: '2.15.3' })), 'main.js': 'new', 'agents/x/config.toml': '' })) }
    const updater = createMarketPluginUpdater(options); await updater.init()
    await updater.setAutoUpdate(f.item.id, true); await updater.check()
    expect(updater.snapshot().items[0]).toMatchObject({ phase: 'error', error: 'install: incompatible plugin' })
    expect(await mainJs(f)).toBe('old')
  })
  it('an add-on without code (no main, no main.js) is staged and swapped in while the switch is on, as the desktop loader accepts it; off: the same error as before (R1 P1-4)', async () => {
    for (const on of [true, false]) {
      const f = await addonFixture(on)
      f.options.download = vi.fn(async () => zipOf({ 'manifest.json': JSON.stringify(addon('1.1.0')) }))
      await f.updater.setAutoUpdate(f.item.id, true); await f.updater.check()
      expect({ on, item: f.updater.snapshot().items[0] }).toMatchObject({ on, item: on ? { phase: 'staged', pendingVersion: '1.1.0' } : { phase: 'error', error: 'install: plugin entry missing' } })
      const next = createMarketPluginUpdater(f.options); await next.init()
      expect({ on, main: await mainJs(f) }).toEqual({ on, main: on ? '(ENOENT)' : 'old' })
      if (on) expect(next.snapshot().items[0]).toMatchObject({ installedVersion: '1.1.0' })
    }
  })
})

// 返修 E 第二轮第 6 条(关态逐字不变):源已暂停、暂存清单被截断 —— 改前保持延期(staged、暂存包在);这条在改前的代码上也是绿的。
// 负对照:关态的拓展探测先解析清单、解析错往外抛 → 外层 catch 清掉 pendingVersion(红)。
it('switch off, a paused store source and a staged manifest cut short: stays staged as before (off unchanged)', async () => {
  const f = await catalogFixture()
  await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  const pending = join(f.home, '.market-updates', 'amadeus-plugin', 'test-plugin')
  await writeFile(join(pending, 'manifest.json'), '{"id":"different-id","vers')
  const off = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false, paused: () => true }); await off.init()
  expect(off.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  expect((await lstat(pending)).isDirectory()).toBe(true)
})

// ── 返修 E 第三轮(Codex 复核第二轮):开关关着、普通插件的缺省路径 ──
const prevDir = (home: string) => join(home, '.market-updates', 'amadeus-plugin', '.test-plugin.previous')
const pendingOf = (home: string) => join(home, '.market-updates', 'amadeus-plugin', 'test-plugin')
const quarantined = async (home: string) => (await readdir(join(home, '.market-updates', 'amadeus-plugin'))).filter((n) => n.startsWith('.test-plugin.previous.unreadable-'))

// 第 1 条(第二轮带进来的回归):崩溃留下一份缺 main.js 的普通插件 .previous,而版本库里已有这个版本的好副本。第二轮按坏副本清单原文的
// 版本号归档,替掉了好副本。现在:按原文版本号归档只给本来就没代码的拓展包;过不了门禁的副本不替换已有的同版本副本,坏的那份改名隔离。
// 负对照:照第二轮按原文版本号 stash → 版本库里 1.0.0 的 main.js 没了(红)。
it('switch off, a damaged .previous (an ordinary plugin missing main.js) never replaces the good copy of that version already kept; it is set aside', async () => {
  const f = await catalogFixture()
  const off = { ...f.options, addonsOn: async () => false }
  const u = createMarketPluginUpdater(off); await u.init(); await u.check()
  const applied = createMarketPluginUpdater(off); await applied.init() // 1.1.0 live, a good 1.0.0 kept
  const good = kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0')
  const before = { manifest: await readFile(join(good, 'manifest.json'), 'utf8'), main: await readFile(join(good, 'main.js'), 'utf8') }
  await mkdir(prevDir(f.home), { recursive: true })
  await writeFile(join(prevDir(f.home), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0', apiVersion: 1 })) // no main.js
  const next = createMarketPluginUpdater(off); await next.init()
  expect({ manifest: await readFile(join(good, 'manifest.json'), 'utf8'), main: await readFile(join(good, 'main.js'), 'utf8').catch((e) => e.code) }).toEqual(before)
  await expect(lstat(prevDir(f.home))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await quarantined(f.home)).toHaveLength(1)
})

// 第 2 条(关态行为变了):普通插件的暂存清单因权限不可读,改前清掉自动更新指针、下次重新检查下载;第二轮保留了指针,
// 下次启动会不经新检查就换上旧下载。读失败保留只给回退意图和拓展包。这条在改前代码上绿,在第二轮代码上红。
it.skipIf(process.getuid?.() === 0)('an ordinary plugin whose staged manifest can\'t be read: the automatic update pointer is cleared as before, switch on or off (a fresh check downloads it again)', async () => {
  for (const on of [true, false]) {
    const f = await catalogFixture()
    await f.updater.check()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    const manifest = join(pendingOf(f.home), 'manifest.json')
    const restore = denyFixtureReads(manifest)
    try {
      await expect(readFile(manifest)).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) })
      const u = createMarketPluginUpdater({ ...f.options, addonsOn: async () => on }); await u.init()
      expect({ on, phase: u.snapshot().items[0].phase, pending: u.snapshot().items[0].pendingVersion }).toEqual({ on, phase: 'error', pending: undefined })
      expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
    } finally { restore() }
  }
})

// 第 3 条:.previous 的清单永久截断。第二轮每次启动都跳过这个插件的激活(卸载重装也不清 .previous)。现在读不出的 .previous 不删、也不卡住:
// 改名隔离(不进版本库、不参与恢复),照常往下走。负对照:第二轮那样留在原处、这一项报错不换 → 暂存的更新一直换不上(红)。
it('a .previous whose manifest is cut short is set aside (renamed, not deleted, not filed) and the staged update still goes in', async () => {
  const f = await catalogFixture()
  await f.updater.check()
  await mkdir(prevDir(f.home), { recursive: true })
  await writeFile(join(prevDir(f.home), 'manifest.json'), '{"id":"different-id","vers')
  await writeFile(join(prevDir(f.home), 'main.js'), 'whatever was there')
  const next = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(next.snapshot().items[0]).toMatchObject({ phase: 'current', installedVersion: '1.1.0' })
  const aside = await quarantined(f.home)
  expect(aside).toHaveLength(1)
  expect(await readFile(join(f.home, '.market-updates', 'amadeus-plugin', aside[0], 'main.js'), 'utf8')).toBe('whatever was there')
})

// 第 5 条:版本号带空格("1.0.0 ")过了更新器的校验(比较时会去掉空格),换上新版后 stash 却因为它不能当文件夹名把旧版删掉。
// 现在 stash 和校验用同一个口径(去掉首尾空格)。负对照:照旧 → 旧版没了(红)。
it('an installed version written with a stray space ("1.0.0 ") is still kept as 1.0.0 when an update replaces it, not deleted', async () => {
  const f = await catalogFixture()
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0 ', apiVersion: 1 }))
  await f.updater.check()
  expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(await readFile(join(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), 'main.js'), 'utf8').catch((e) => e.code)).toBe('old')
})

// 第 6 条:排着的回退在查入口文件时读出错(入口放在子目录 lib/ 里,lib 不可进入 → EACCES;清单本身读得到)。第二轮把它当一般校验错误
// (plugin entry missing)清掉了回退意图、留下钉版。现在和清单读出错同一个口径:意图、钉版、暂存都留着,下次再判。负对照:照旧清掉(红)。
it.skipIf(process.getuid?.() === 0)('a queued rollback whose entry file can\'t be checked this time (a read error) keeps its intent and pin for the next launch', async () => {
  const f = await catalogFixture()
  const m = (version: string) => ({ id: 'different-id', version, apiVersion: 1, main: 'lib/main.js' })
  await rm(join(f.target, 'main.js'))
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify(m('1.0.0'))); await mkdir(join(f.target, 'lib')); await writeFile(join(f.target, 'lib', 'main.js'), 'old')
  f.options.download = vi.fn(async () => new JSZip().file('manifest.json', JSON.stringify(m('1.1.0'))).file('lib/main.js', 'new').generateAsync({ type: 'nodebuffer' }))
  await f.updater.check()
  const applied = createMarketPluginUpdater(f.options); await applied.init() // 1.1.0 live, 1.0.0 kept
  expect(await readFile(join(f.target, 'lib', 'main.js'), 'utf8')).toBe('new')
  await cp(kept(f.home, 'amadeus-plugin', 'test-plugin', '1.0.0'), pendingOf(f.home), { recursive: true })
  const stateFile = join(f.home, '.market-updates', 'state.json')
  const st = JSON.parse(await readFile(stateFile, 'utf8'))
  st.items[0] = { ...st.items[0], pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0', phase: 'staged' }
  await writeFile(stateFile, JSON.stringify(st))
  const lib = join(pendingOf(f.home), 'lib')
  const restore = denyFixtureReads(lib)
  try {
    await expect(lstat(join(lib, 'main.js'))).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) })
    const u = createMarketPluginUpdater(f.options); await u.init()
    expect(u.snapshot().items[0]).toMatchObject({ pendingVersion: '1.0.0', pendingRollback: true, pinnedVersion: '1.0.0' })
  } finally { restore() }
  const again = createMarketPluginUpdater(f.options); await again.init()
  expect(await readFile(join(f.target, 'lib', 'main.js'), 'utf8')).toBe('old')
})

// ── 后续小包 G-main(12-12,Codex 补评 E 第三轮 A1 / A5 / B 节、E 第一轮 P1「Stale kind approval」)──
const keptMain = (home: string, version: string) => readFile(join(kept(home, 'amadeus-plugin', 'test-plugin', version), 'main.js'), 'utf8').catch((e) => `(${e.code})`)
async function keepGood(home: string, version: string, body = 'good kept', extra: Record<string, unknown> = {}) {
  const dir = kept(home, 'amadeus-plugin', 'test-plugin', version)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ id: 'different-id', version, apiVersion: 1, ...extra })); await writeFile(join(dir, 'main.js'), body)
  return dir
}

// ① + A5:清单版本 "1.0.0 " 存成 1.0.0 之后,列旧版本和退回用原文比较看不见它 / 拒它。现在读清单时规范一次,存、列、退回同一个键。
// 负对照:列表 / 退回照旧比原文 → keptVersions 里没有 1.0.0、退回报 plugin identity changed(红)。
it('a version written with a stray space ("1.0.0 ") is kept, listed and rolled back to as 1.0.0', async () => {
  const f = await catalogFixture()
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0 ', apiVersion: 1 }))
  await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect((next.snapshot().items[0].keptVersions ?? []).map((v) => v.version)).toEqual(['1.0.0'])
  await next.exclusive(() => next.rollback('amadeus-plugin', 'test-plugin', '1.0.0'))
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  expect(next.snapshot().items[0]).toMatchObject({ installedVersion: '1.0.0', pinnedVersion: '1.0.0' })
})
// ① B 节 P1:版本库里已有 1.0.0 的好副本,再把 "1.0.0 " 那份存进去,以前删掉好副本、换成写法不对的那份。现在同一规范版本已有好副本时
// 不替换它;新来的那份另放一边(改名、登记,不删)。负对照:照旧 newest wins → 版本库里 1.0.0 的 main.js 成了 'old'(红)。
it('a copy whose version needed trimming never replaces a good copy already kept under that version; it is set aside, not deleted', async () => {
  const f = await catalogFixture()
  await writeFile(join(f.target, 'manifest.json'), JSON.stringify({ id: 'different-id', version: '1.0.0 ', apiVersion: 1 }))
  await keepGood(f.home, '1.0.0')
  await f.updater.check()
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(await keptMain(f.home, '1.0.0')).toBe('good kept')
  const aside = await quarantined(f.home)
  expect(aside).toHaveLength(1)
  expect(await readFile(join(f.home, '.market-updates', 'amadeus-plugin', aside[0], 'main.js'), 'utf8')).toBe('old')
})
// ④ + A1:恢复路径的候选(.previous)不过兼容门禁(带 main.js、apiVersion 99)时,以前照样替掉版本库里同版本的好副本。现在过与安装 / 更新
// 同一道完整门禁;过不了的不替换已有副本,改名放一边(不删),装着的那份不动。空槽照旧归档(列表里显示不兼容、退回会拒)。
// 负对照:恢复不过门禁 → 好副本的 main.js 成了 'apiVersion 99'(红)。
it('a .previous that fails the compatibility gate never replaces the kept copy of its version; it is set aside; into a free slot it is filed as before', async () => {
  for (const occupied of [true, false]) {
    const f = await catalogFixture()
    await f.updater.check() // 1.1.0 staged
    if (occupied) await keepGood(f.home, '0.9.0')
    await mkdir(prevDir(f.home), { recursive: true })
    await writeFile(join(prevDir(f.home), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', apiVersion: 99 }))
    await writeFile(join(prevDir(f.home), 'main.js'), 'apiVersion 99')
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect({ occupied, main: await readFile(join(f.target, 'main.js'), 'utf8') }).toEqual({ occupied, main: 'new' })
    expect({ occupied, kept: await keptMain(f.home, '0.9.0') }).toEqual({ occupied, kept: occupied ? 'good kept' : 'apiVersion 99' })
    expect({ occupied, aside: (await quarantined(f.home)).length }).toEqual({ occupied, aside: occupied ? 1 : 0 })
    await expect(lstat(prevDir(f.home))).rejects.toMatchObject({ code: 'ENOENT' })
  }
})
// 关态逐字不变:开关关着、普通插件崩溃留下的完整 .previous(过门禁)照旧按版本归档,同版本 newest wins(改前就是这样)。
it('switch off, a crash-left .previous of an ordinary plugin that passes the gate is filed under its version as before (newest copy wins)', async () => {
  const f = await catalogFixture()
  const off = { ...f.options, addonsOn: async () => false }
  const u = createMarketPluginUpdater(off); await u.init(); await u.check()
  await keepGood(f.home, '0.9.0')
  await mkdir(prevDir(f.home), { recursive: true })
  await writeFile(join(prevDir(f.home), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', apiVersion: 1 }))
  await writeFile(join(prevDir(f.home), 'main.js'), 'crash-left')
  const next = createMarketPluginUpdater(off); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('new')
  expect(await keptMain(f.home, '0.9.0')).toBe('crash-left')
  expect(await quarantined(f.home)).toHaveLength(0)
})

// ⑤ .previous.unreadable-* 的清理:新的删除路径,照 .stages 的教训 —— 改名那一刻登记(设备号 + inode + 时间),只删登记过、dev / inode
// 对得上、登记满 30 天的;没登记的、对不上的一律留着、只撤登记,绝不按名字删。负对照:不登记 / 不清 → 第 31 天那次照样在(红)。
describe('set-aside copies (.previous.unreadable-*): registered when set aside, removed only when registered, the same folder, 30 days on', () => {
  const DAY = 24 * 3600_000
  async function setAsideOnce() {
    const f = await catalogFixture()
    await f.updater.check()
    await mkdir(prevDir(f.home), { recursive: true })
    await writeFile(join(prevDir(f.home), 'manifest.json'), '{"id":"different-id","vers')
    await writeFile(join(prevDir(f.home), 'main.js'), 'whatever was there')
    const t0 = Date.now()
    const at = (days: number) => createMarketPluginUpdater({ ...f.options, now: () => t0 + days * DAY })
    await at(0).init()
    const aside = await quarantined(f.home)
    expect(aside).toHaveLength(1)
    return { ...f, at, aside: join(f.home, '.market-updates', 'amadeus-plugin', aside[0]) }
  }
  it('registered: kept for 30 days, then removed', async () => {
    const f = await setAsideOnce()
    await f.at(29).init()
    expect((await lstat(f.aside)).isDirectory()).toBe(true)
    await f.at(31).init()
    await expect(lstat(f.aside)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await quarantined(f.home)).toEqual([])
  })
  it('a folder with the same kind of name that was never registered is never removed (no name patterns)', async () => {
    const f = await setAsideOnce()
    const stray = join(f.home, '.market-updates', 'amadeus-plugin', '.test-plugin.previous.unreadable-1700000000000-0a1b2c3d')
    await mkdir(stray, { recursive: true }); await writeFile(join(stray, 'main.js'), 'a backup someone left here')
    await f.at(400).init()
    expect(await readFile(join(stray, 'main.js'), 'utf8')).toBe('a backup someone left here')
    await expect(lstat(f.aside)).rejects.toMatchObject({ code: 'ENOENT' }) // the registered one went
  })
  it('registered, then a different folder put at that name (another inode): not removed; the registration is dropped', async () => {
    const f = await setAsideOnce()
    // registered the moment it was set aside (Codex round 1, C: assert the registration itself, not only that nothing was removed)
    const marker = join(f.home, '.market-updates', '.aside', 'amadeus-plugin', basename(f.aside))
    expect(JSON.parse(await readFile(marker, 'utf8'))).toMatchObject({ dev: expect.any(String), ino: expect.any(String), at: expect.any(Number) })
    await rename(f.aside, `${f.aside}-moved`) // keeps the original inode alive elsewhere, so the replacement can't reuse it
    await mkdir(f.aside); await writeFile(join(f.aside, 'main.js'), 'restored from a backup')
    await f.at(31).init()
    expect(await readFile(join(f.aside, 'main.js'), 'utf8')).toBe('restored from a backup')
    await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' }) // the registration is dropped
    await f.at(62).init()
    expect(await readFile(join(f.aside, 'main.js'), 'utf8')).toBe('restored from a backup')
    expect(await readFile(join(`${f.aside}-moved`, 'main.js'), 'utf8')).toBe('whatever was there')
  })
})

// ⑨(E 第一轮 P1「Stale kind approval」、C 节「Older staged version after reclassification」):v1.1.0 在条目是功能拓展时暂存、过了种类闸;
// 之后商店把条目改判成内容(或种类成了不知道),但没有更新的版本 —— 以前 1.1.0 的过闸记号还在,下次启动照样换上带代码的包。
// 现在每次检查拿到条目种类时,不论有没有新版本,种类不是 feature / adapter 就作废已暂存那版的记号,激活时拒、保留现装版本。
// 负对照:只在有新版本时才作废(改前)→ 下次启动 main.js 是 'new'(红)。
describe('the Store\'s kind for the item, read at each update check, voids the staged version\'s approval when it is not a code kind (⑨)', () => {
  const addon = (version: string) => ({ id: 'different-id', version, apiVersion: 2, extends: { id: 'flashcards' } })
  const kindOf = (item: MarketUpdateItem & { addon?: { kind?: unknown } | null }) => (item.addon && typeof item.addon.kind === 'string' && ['feature', 'adapter'].includes(item.addon.kind) ? 'code' as const : 'not-code' as const)
  async function staged(on = true) {
    const f = await catalogFixture()
    await writeFile(join(f.target, 'manifest.json'), JSON.stringify(addon('1.0.0')))
    f.offer(addon('1.1.0'))
    let answer: { kind: string | null } | null | 'offline' = { kind: 'feature' }
    const asked: string[] = []
    const options = {
      ...f.options, addonsOn: async () => on,
      assertAddonKind: (id: string, buf: Buffer) => assertNotContentAddon(buf, id, async () => (answer === 'offline' ? null : answer)),
      lookup: vi.fn(async (id: string) => { if (answer === 'offline') throw new Error('offline'); return { ...f.item, ...(answer ? { addon: answer } : {}) } }),
      addonKindOf: (item: MarketUpdateItem) => { asked.push(item.id); return kindOf(item) },
    }
    const updater = createMarketPluginUpdater(options); await updater.init()
    await updater.setAutoUpdate(f.item.id, true); await updater.check()
    return { ...f, options, updater, asked, answer: (a: typeof answer) => { answer = a } }
  }
  const mainJs = (f: { target: string }) => readFile(join(f.target, 'main.js'), 'utf8').catch((e) => `(${e.code})`)
  it.each([[{ kind: 'content' }], [{ kind: null }], [null]] as const)('same version, the Store now answers %j: not swapped in at the next launch; the installed version stays', async (answer) => {
    const f = await staged()
    expect(f.updater.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
    f.answer(answer)
    await f.updater.check()
    const next = createMarketPluginUpdater(f.options); await next.init()
    expect(await mainJs(f)).toBe('old')
    expect(next.snapshot().items[0].pendingVersion).toBeUndefined()
  })
  it('the item still a feature, or the Store unreachable (no answer at all): the approval stays, swapped in at the next launch', async () => {
    for (const answer of [{ kind: 'feature' }, 'offline'] as const) {
      const f = await staged()
      f.answer(answer)
      await f.updater.check()
      const next = createMarketPluginUpdater(f.options); await next.init()
      expect({ answer, main: await mainJs(f) }).toEqual({ answer, main: 'new' })
    }
  })
  // 关态逐字不变:开关关着,条目种类不问、记号不因此作废(暂存的拓展版本照旧延期;开关开了照常换上)
  it('switch off: the kind is not consulted and the approval is left as it is', async () => {
    const f = await staged()
    const off = createMarketPluginUpdater({ ...f.options, addonsOn: async () => false }); await off.init()
    f.answer({ kind: 'content' })
    f.asked.length = 0
    await off.check()
    expect(f.asked).toEqual([])
    expect(JSON.parse(await readFile(join(f.home, '.market-updates', 'state.json'), 'utf8')).items[0].kindChecked).toBe('1.1.0')
  })
})

// 关态逐字不变(返修 G 复核):开关关着时,带代码的拓展包过不了关着那道闸,只是因为开关关着。崩溃留下的这种 .previous 在同版本槽位有副本时,
// 改前(main)照旧 newest wins 归档;不能因为 ④ 改成放一边(30 天后清掉)。判法同关态的延期探测:开关开着能过 = 不算不兼容。
// 负对照:恢复只认当前开关的闸 → 版本库里 0.9.0 还是 'good kept'、多一份放一边的(红)。
it('switch off: a crash-left add-on .previous that passes with the switch on is filed as before (newest copy wins), not set aside', async () => {
  const f = await catalogFixture()
  const off = { ...f.options, addonsOn: async () => false }
  const u = createMarketPluginUpdater(off); await u.init(); await u.check()
  await keepGood(f.home, '0.9.0', 'good kept', { apiVersion: 2, extends: { id: 'flashcards' } })
  await mkdir(prevDir(f.home), { recursive: true })
  await writeFile(join(prevDir(f.home), 'manifest.json'), JSON.stringify({ id: 'different-id', version: '0.9.0', apiVersion: 2, extends: { id: 'flashcards' } }))
  await writeFile(join(prevDir(f.home), 'main.js'), 'crash-left add-on')
  const next = createMarketPluginUpdater(off); await next.init()
  expect(await keptMain(f.home, '0.9.0')).toBe('crash-left add-on')
  expect(await quarantined(f.home)).toHaveLength(0)
})
// 旧版本写下的「先别更新」记号(版本带空格):载入时和暂存版本同一个口径去空格,挡着的照旧挡着(返修 G 复核)。
// 负对照:只去暂存版本的空格、不去记号的 → 记号作废、重启就换上了(红)。
it('a hold an older build recorded for a version written with stray spaces still holds after the versions are trimmed on load', async () => {
  const f = await catalogFixture()
  await f.updater.check()
  const stateFile = join(f.home, '.market-updates', 'state.json')
  const st = JSON.parse(await readFile(stateFile, 'utf8'))
  st.items[0] = { ...st.items[0], holdOnAddonMismatch: true, pendingVersion: '1.1.0 ', addonHold: { version: '1.1.0 ', at: 1, addons: [{ id: 'addon-a', name: 'Add-on A', reason: 'event-gone' }] } }
  await writeFile(stateFile, JSON.stringify(st))
  const next = createMarketPluginUpdater(f.options); await next.init()
  expect(await readFile(join(f.target, 'main.js'), 'utf8')).toBe('old')
  expect(next.snapshot().items[0]).toMatchObject({ phase: 'staged', pendingVersion: '1.1.0' })
})

it('keeps the pending review private until activation and clears it on rollback', async () => {
  const { randomUUID, createHash } = await import('node:crypto')
  const { ft1OfFiles } = await import('./addonDigest')
  const { deepDeclarationJson } = await import('../shared/addonDeep')
  const { storeDeepReceipt } = await import('./marketDeepApproval')
  const { readPluginInstallRecord } = await import('./pluginInstallRecord')
  const f = await fixture()
  const id = randomUUID(), slug = 'market-' + id
  const dir = marketItemDir(f.home, 'amadeus-plugin', slug)!
  await rename(f.target, dir)
  const manifest = JSON.parse(await readFile('scripts/fixtures/shorter-intervals/manifest.json', 'utf8'))
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  await writePluginInstallRecord(f.home, { dir: slug, id: manifest.id, source: 'store' })
  const item = { ...f.item, id, installSlug: slug }
  const next = { ...manifest, version: item.latestVersion }
  const bytes = Buffer.from(JSON.stringify(next))
  const buf = await new JSZip().file('manifest.json', bytes).generateAsync({ type: 'nodebuffer' })
  const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
  const deep = storeDeepReceipt(id, {
    ...item, version: next.version, source: 'zip', addonKind: 'feature',
    deepApproval: { parentId: randomUUID(), targetId: next.deep.target.id, targetVersion: next.deep.target.version,
      addonVersion: next.version, packageSha256: hash(buf), packageDigest: ft1OfFiles([{ path: 'manifest.json', bytes }]),
      entrySha256: next.deep.target.sha256, deepSha256: hash(deepDeclarationJson(next.deep)) },
  }, buf, next)
  expect(deep).toBeDefined()
  const start = async () => {
    const updates = createMarketPluginUpdater({ ...f.options, appVersion: '2.15.3', lookup: async () => item, download: async () => ({ buf, deep }) })
    await updates.init()
    return updates
  }
  const updates = await start()
  await updates.setAutoUpdate(id, true)
  await updates.check()
  expect(updates.snapshot().items[0]).toMatchObject({ phase: 'staged' })
  expect(updates.snapshot().items[0]).not.toHaveProperty('pendingDeep')
  const check = async () => {
    const record = await readPluginInstallRecord(f.home, slug)
    if (record.state !== 'ok') throw Error('missing install record')
    return record.record.deep
  }
  expect(await check()).toBeUndefined()
  const reboot = await start()
  expect(await check()).toEqual(deep)
  await reboot.rollback('amadeus-plugin', slug, manifest.version)
  expect(await check()).toBeUndefined()
})
