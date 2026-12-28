import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'
import { createFolderLock } from './addonRebase'
import { publishNewDirectory } from './nativeFiles'
import { installLocalPluginZip, matchesLocalZip } from './localPluginZip'

let home: string, file: string, dest: string
const manifest = { id: 'reading-log', name: 'Reading Log', version: '0.3.0', apiVersion: 1, main: 'main.js', network: ['example.org'] }
async function archive(over = {}, extra: Record<string, string> = {}, bundle = true) {
  const zip = new JSZip()
  zip.file('pkg/manifest.json', JSON.stringify({ ...manifest, ...over }))
  zip.file('pkg/main.js', 'const x = 1')
  if (bundle) {
    zip.file('pkg/tangu-plugins/sync/tangu-plugin.json', JSON.stringify({ id: 'reading-sync', version: '0.3.0', apiVersion: 1, entry: 'index.mjs' }))
    zip.file('pkg/tangu-plugins/sync/index.mjs', 'export default { activate() {} }')
  }
  for (const [key, content] of Object.entries(extra)) zip.file(key, content)
  await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
}

function fixture() {
  const confirm = vi.fn(async () => true)
  const available = vi.fn(async () => true)
  const controller = new AbortController()
  const opts = { signal: controller.signal, home, appVersion: '2.15.0', platform: 'macos', protectedIds: new Set(['core']),
    exclusive: <T>(fn: () => Promise<T>) => fn(), lock: createFolderLock(), available, confirm }
  return { confirm, controller, available, run: (deadline = Date.now() + 30_000) => installLocalPluginZip(file, deadline, opts) }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'local-zip-'))
  file = join(home, 'Reading Log.zip')
  dest = join(home, 'plugins', manifest.id)
  await archive()
})
afterEach(async () => {
  try { expect((await readdir(home)).filter(p => p.startsWith('.local-plugin-'))).toEqual([]) }
  finally { await rm(home, { recursive: true, force: true }) }
})

describe('confirmed local ZIP', () => {
  it('strips the common folder, shows network and actual engine ids, preserves other plugins and reuses only identical bytes', async () => {
    const other = join(home, 'plugins', 'other')
    await mkdir(other, { recursive: true })
    await writeFile(join(other, 'manifest.json'), '{"id":"other"}')
    const { run, confirm } = fixture()
    const result = await run()
    if (!result.ok) throw new Error(result.code)
    expect(await matchesLocalZip(home, manifest.id, result.digest)).toBe(true)
    expect(result).toMatchObject({ ok: true, id: manifest.id, version: '0.3.0', reused: false, enginePlugins: ['reading-sync'], hasAgents: false })
    expect(confirm).toHaveBeenCalledWith({ file, id: manifest.id, version: '0.3.0', network: ['example.org'], engines: ['reading-sync'], reused: false })
    expect(await run()).toMatchObject({ ok: true, reused: true })
    expect(await readFile(join(other, 'manifest.json'), 'utf8')).toBe('{"id":"other"}')
    await writeFile(join(dest, 'main.js'), 'custom')
    expect(await matchesLocalZip(home, manifest.id, result.digest)).toBe(false)
    expect(await run()).toEqual({ ok: false, code: 'conflict' })
    expect(await readFile(join(dest, 'main.js'), 'utf8')).toBe('custom')
    expect(confirm).toHaveBeenCalledTimes(2)
  })
  it('never exposes a staged plugin on cancellation, deadline or owner change', async () => {
    const { run, confirm, available } = fixture()
    confirm.mockResolvedValueOnce(false)
    expect(await run()).toMatchObject({ code: 'declined' })
    expect((await run(1)).ok).toBe(false)
    available.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await run()).toMatchObject({ code: 'expired' })
    expect(await readdir(home)).toEqual(['Reading Log.zip'])
  })
  it('checks the staged files again and refuses a competing install during confirmation', async () => {
    const { run, confirm } = fixture()
    confirm.mockImplementationOnce(async () => {
      const stage = (await readdir(home)).find(n => n.startsWith('.local-plugin-'))!
      await writeFile(join(home, stage, 'main.js'), 'changed')
      return true
    })
    expect(await run()).toMatchObject({ code: 'conflict' })
    confirm.mockImplementationOnce(async () => {
      await mkdir(dest, { recursive: true })
      return true
    })
    expect(await run()).toMatchObject({ code: 'conflict' })
    expect(await readdir(dest)).toEqual([])
  })
  it('checks cancellation and the final name at publication, including empty folders', async () => {
    const { run, controller, available } = fixture()
    available.mockResolvedValueOnce(true).mockImplementationOnce(async () => { controller.abort(); return true })
    expect(await run()).toMatchObject({ code: 'expired' })
    const stage = join(home, 'test-stage')
    await mkdir(stage)
    await mkdir(dest, { recursive: true })
    expect(publishNewDirectory(stage, dest, () => true)).toBe(false)
    expect(await readdir(stage)).toEqual([])
  })
  it('counts files that FT1 normally ignores when deciding whether to reload', async () => {
    await archive({ main: '._entry.js' }, { 'pkg/._entry.js': 'original' })
    const { run } = fixture()
    expect((await run()).ok).toBe(true)
    await writeFile(join(dest, '._entry.js'), 'changed')
    expect(await run()).toMatchObject({ code: 'conflict' })
  })
  it('uses the reviewed bytes if the original ZIP is replaced', async () => {
    await archive({}, {}, false)
    const { run, confirm } = fixture()
    confirm.mockImplementationOnce(async () => { await archive({}, { 'pkg/main.js': 'replacement' }); return true })
    expect(await run()).toMatchObject({ ok: true, enginePlugins: [] })
    expect(await readFile(join(dest, 'main.js'), 'utf8')).toBe('const x = 1')
  })
  it('refuses a second copy of a store installation before prompting', async () => {
    const market = join(home, 'plugins', 'market-8d6fac48-fb63-483a-a8cb-5603a8ca1c8a')
    await mkdir(market, { recursive: true })
    await writeFile(join(market, 'manifest.json'), JSON.stringify(manifest))
    const { run, confirm } = fixture()
    expect(await run()).toMatchObject({ code: 'conflict' })
    expect(confirm).not.toHaveBeenCalled()
  })
  it('refuses another owner of a nested engine id, explicit global and legacy disables', async () => {
    const { run, confirm } = fixture()
    const existing = join(home, 'plugins', 'another')
    const child = join(existing, 'tangu-plugins', 'other-dir')
    await mkdir(child, { recursive: true })
    await writeFile(join(existing, 'manifest.json'), '{"id":"another"}')
    await writeFile(join(child, 'tangu-plugin.json'), '{"id":"reading-sync"}')
    expect(await run()).toMatchObject({ code: 'conflict' })
    await rm(existing, { recursive: true })
    const legacy = join(home, 'tangu', 'plugins-config', 'reading-sync')
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, 'settings.json'), '{"__enabled":false}')
    expect(await run()).toMatchObject({ code: 'conflict' })
    await rm(legacy, { recursive: true })
    await writeFile(join(home, 'config.json'), '{"plugins":{"global":{"reading-sync":{"__enabled":false}}}}')
    expect(await run()).toMatchObject({ code: 'conflict' })
    expect(confirm).not.toHaveBeenCalled()
  })
  it('refuses an external or missing engine entry and distinguishes expiry from a decline', async () => {
    const { run, confirm, controller } = fixture()
    for (const entry of ['../../main.js', '/main.js', 'missing.js']) {
      await archive({}, { 'pkg/tangu-plugins/sync/tangu-plugin.json': JSON.stringify({ id: 'reading-sync', apiVersion: 1, entry }) }, false)
      expect(await run()).toMatchObject({ code: 'invalid_package' })
    }
    expect(confirm).not.toHaveBeenCalled()
    await archive()
    confirm.mockImplementationOnce(async () => { controller.abort(); return false })
    expect(await run()).toMatchObject({ code: 'expired' })
  })
  it('rejects unsafe paths, ambiguous files, invalid entries, extensions, builtins and incompatible packages', async () => {
    const { run, confirm } = fixture()
    for (const over of [{ id: 'core' }, { id: 'market-x' }, { id: '..' }, { apiVersion: 999 }, { minAppVersion: '99.0.0' },
      { extends: 'host' }, { main: 'absent' }, { main: '../main.js' }]) {
      await archive(over)
      expect(await run(), JSON.stringify(over)).toMatchObject({ code: 'invalid_package' })
    }
    for (const key of ['pkg/../evil', 'pkg/MAIN.js', 'pkg/con.txt', 'pkg/path:stream', 'pkg/manifest.json']) {
      await archive({}, { [key]: key.endsWith('manifest.json') ? 'x'.repeat(1024 * 1024 + 1) : 'bad' })
      expect(await run(), key).toMatchObject({ code: 'invalid_package' })
    }
    expect(confirm).not.toHaveBeenCalled()
  })
})
