/**
 * 插件拓展(manifest `extends`,2026-12-05+)在主进程插件装载器里的那一半(检查第 9 条的桌面一半 + 第 1 步的装载口径)。钉:
 *  ① 「插件拓展」关着(缺省):拓展包列成 blocked 'api'、代码一行不读,原因写明是开关关着 —— 和旧宿主的处理一样;
 *  ② 开着:合规的拓展照常发代码,extends 原样带出;没写 main、也没有 main.js 的(纯数据调整)照样装(代码为空);
 *  ③ 开着也拒:带引擎那一半的、叠三个及以上原插件的(两个是适配拓展,12-09 起收)、apiVersion 不是 2 的,代码都不读;
 *  ④ 开发副本(Sandbox / 本机做的拓展走这条)同一套:合规的装、没有 main.js 的装、带引擎那一半的拒;
 *  ⑤ 普通插件:开关开不开,列出来的东西逐字一样。
 * 负对照(12-05 实跑,脚本思路见 PR):主进程闸不查引擎那一半 → ③ 红。
 */
import { accessSync, constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { storageVaultKey } from '@amadeus-shared/pluginStorage'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { denyFixtureReads } from '../fsPermissions.testutil'

// 每条都重新加载整个 ipc.ts,机器忙时光加载就可能超过缺省的 5 秒。
vi.setConfig({ testTimeout: 30_000 })

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>(), seq: 0, addons: false, engine: false }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, getVersion: () => '9.9.9', once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) }, dialog: {},
  shell: { showItemInFolder: () => {}, openPath: async () => '' },
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false,
  forsionHomeDir: () => path.join(env.root, 'app-data'),
  tanguDataDir: () => path.join(env.root, 'app-data', 'tangu'),
  defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))
vi.mock('../pluginAddonsFlag', () => ({ pluginAddonsEnabled: () => env.addons, initPluginAddons: () => {}, pluginAddonEngineEnabled: () => env.engine, pluginAddonPointsEnabled: () => false, pluginAddonDeepEnabled: () => false }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let stop: (() => Promise<void>) | undefined

async function write(dir: string, files: Record<string, string>): Promise<string> {
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fs.writeFile(path.join(dir, name), text)
  }
  return dir
}
const installed = (dir: string, manifest: Record<string, unknown>, files: Record<string, string> = { 'main.js': `ctx.${dir.replace(/-/g, '_')} = 1` }) =>
  write(path.join(env.root, 'app-data', 'plugins', dir), { 'manifest.json': JSON.stringify(manifest), ...files })

async function project(dir: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): Promise<void> {
  const pdir = path.join(env.root, 'workspace', 'Project', dir)
  const id = `p_${(++env.seq).toString(16).padStart(12, '0')}`
  await write(pdir, { '.forsion-product.json': JSON.stringify({ version: 1, id, createdAt: Date.now() }), 'manifest.json': JSON.stringify(manifest), ...files })
  const { setDevLoad } = await import('../devLoadStore')
  setDevLoad(path.join(env.root, 'app-data'), { id, root: await fs.realpath(pdir) }, true)
}

const BASE = { id: 'flashcards', name: 'Flashcards', version: '1.3.0', apiVersion: 1, main: 'main.js' }
const ADDON = { id: 'flashcards-anki', name: 'Anki', version: '0.1.0', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards', minVersion: '1.3.0' } }

async function register(): Promise<void> {
  const { registerIpc } = await import('./ipc')
  const runtime = registerIpc(() => true, () => null) as unknown as { stopSync: () => Promise<void> }
  stop = runtime.stopSync
}

async function list(): Promise<Record<string, ExternalPluginSource>> {
  await register()
  return Object.fromEntries(((await invoke('plugins:list')) as ExternalPluginSource[]).map((p) => [p.id, p]))
}

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-addons-'))
  env.handlers.clear()
  env.addons = false
  env.engine = false
  const local = path.join(env.root, 'notes')
  await fs.mkdir(local)
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
})
afterEach(async () => { await stop?.(); stop = undefined; await fs.rm(env.root, { recursive: true, force: true }) })

describe('A6 add-on storage', () => {
  let root: string
  const storage = (op: 'readText' | 'list', file = '', extra = {}) =>
    invoke('plugins:storage', { id: BASE.id, addon: ADDON.id, op, path: file, ...extra }) as Promise<unknown>
  const denied = 'addon-data-denied: app-layer-only'

  beforeEach(async () => {
    env.addons = true
    await installed(BASE.id, BASE)
    await register()
    root = path.join(env.root, 'app-data', 'tangu', 'plugin-data', BASE.id)
    const layer = path.join(root, 'vaults', storageVaultKey(path.join(env.root, 'notes')))
    await write(layer, { 'x.json': 'vault data' })
    await write(root, { 'app.json': 'app data' })
    await fs.symlink(path.join(layer, 'x.json'), path.join(root, 'file-link'), 'file')
    await fs.symlink(layer, path.join(root, 'dir-link'), 'dir')
  }, 25_000)

  it('denies readText through a vault file link', async () => {
    await expect(storage('readText', 'file-link', { appLayerOnly: false })).rejects.toThrow(denied)
  })

  it('denies list through a vault directory link', async () => {
    await expect(storage('list', 'dir-link')).rejects.toThrow(denied)
  })

  it('denies readText through a vault directory link', async () => {
    await expect(storage('readText', 'dir-link/x.json')).rejects.toThrow(denied)
  })

  async function relocateVaults(to = 'library-data') {
    const vaults = path.join(root, 'vaults')
    const target = path.join(root, to)
    await fs.rename(vaults, target)
    await fs.symlink(target, vaults, 'dir')
  }

  it('denies readText under relocated vaults but preserves owner reads', async () => {
    await relocateVaults()
    expect(await invoke('plugins:storage', { id: BASE.id, op: 'readText', path: 'file-link' })).toBe('vault data')
    await expect(storage('readText', 'file-link')).rejects.toThrow(denied)
  })

  it('denies listing the real target of linked vaults', async () => {
    await relocateVaults()
    await expect(storage('list', 'library-data')).rejects.toThrow(denied)
  })

  it('hides relocated vaults from a listing of their parent', async () => {
    await write(root, { 'data/library-data-old': 'app data' })
    await relocateVaults('data/library-data')
    await fs.symlink('data', path.join(root, 'alias'), 'dir')
    expect(await storage('list', 'alias')).toEqual([expect.objectContaining({ path: 'alias/library-data-old' })])
  })

  it('checks the first real segment case-insensitively', async () => {
    await write(path.join(root, 'VaUlTs'), { 'mixed.json': 'vault data' })
    await fs.symlink(path.join(root, 'VaUlTs', 'mixed.json'), path.join(root, 'mixed'), 'file')
    await expect(storage('readText', 'mixed')).rejects.toThrow(denied)
  })

  it('reads app data under a symlinked plugin root', async () => {
    const target = path.join(env.root, 'real-root')
    await fs.rename(root, target)
    await fs.symlink(target, root, 'dir')
    await fs.symlink('app.json', path.join(root, 'app-link'), 'file')
    expect(await storage('readText', 'app.json')).toBe('app data')
    expect(await storage('readText', 'app-link')).toBe('app data')
  })

  it('omits vaults and links from the root listing', async () => {
    expect(await storage('list')).toEqual([expect.objectContaining({ path: 'app.json' })])
  })

  it('omits vaults when listing an alias of the root', async () => {
    await fs.symlink(root, path.join(root, 'alias'), 'dir')
    expect(await storage('list', 'alias')).toEqual([expect.objectContaining({ path: 'alias/app.json' })])
  })

  it('denies links outside the real root', async () => {
    await write(env.root, { 'outside.json': 'outside' })
    await fs.symlink(path.join(env.root, 'outside.json'), path.join(root, 'outside'), 'file')
    await expect(storage('readText', 'outside')).rejects.toThrow(denied)
  })

  it.skipIf(process.getuid?.() === 0)('denies storage access when realpath reports a permission error', async () => {
    const locked = await write(path.join(root, 'locked'), { 'x.json': 'app data' })
    const restore = denyFixtureReads(locked)
    try {
      await expect(fs.realpath(path.join(locked, 'x.json'))).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) })
      await expect(storage('readText', 'locked/x.json')).rejects.toThrow(denied)
      await expect(storage('list', 'locked/sub')).rejects.toThrow(denied)
    } finally { restore() }
    expect(await storage('readText', 'locked/x.json')).toBe('app data')
  })

  it('denies realpath ELOOP', async () => {
    await fs.symlink('loop', path.join(root, 'loop'))
    await expect(storage('list', 'loop')).rejects.toThrow(denied)
    await expect(storage('readText', 'loop')).rejects.toThrow(denied)
  })

  it('keeps missing file and directory results', async () => {
    expect(await storage('readText', 'missing')).toBeNull()
    expect(await storage('list', 'missing')).toEqual([])
  })

  it.each(['outside', 'vault', 'relocated vault'])('denies missing descendants of a link to %s', async (target) => {
    if (target === 'relocated vault') await relocateVaults()
    if (target === 'outside') await fs.symlink(env.root, path.join(root, 'outside'), 'dir')
    const missing = (target === 'outside' ? 'outside' : 'dir-link') + '/missing/child'
    await expect(storage('readText', missing)).rejects.toThrow(denied)
    await expect(storage('list', missing)).rejects.toThrow(denied)
  })

  it('keeps missing results under an app link without vaults', async () => {
    await fs.rename(path.join(root, 'vaults'), path.join(root, 'data'))
    await fs.symlink('data', path.join(root, 'alias'), 'dir')
    expect(await storage('readText', 'alias/missing/child')).toBeNull()
    expect(await storage('list', 'alias/missing/child')).toEqual([])
    expect(await storage('readText', 'app.json')).toBe('app data')
  })

  it('distinguishes an absent plugin root from a dangling root link', async () => {
    await fs.rename(root, path.join(env.root, 'saved'))
    expect(await storage('readText', 'missing')).toBeNull()
    expect(await storage('list')).toEqual([])
    await fs.symlink(path.join(env.root, 'absent'), root, 'dir')
    await expect(storage('readText', 'missing')).rejects.toThrow(denied)
    await expect(storage('list')).rejects.toThrow(denied)
  })

  it.each(['open', 'readFile', 'readdir'] as const)('propagates %s EIO after validation', async (stage) => {
    await fs.symlink(root, path.join(root, 'alias'), 'dir')
    const error = Object.assign(new Error('I/O error'), { code: 'EIO' })
    const open = fs.open
    const spy = stage === 'readdir' ? vi.spyOn(fs, 'readdir').mockRejectedValueOnce(error)
      : vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
        if (stage === 'open') throw error
        const file = await open(...args)
        vi.spyOn(file, 'readFile').mockRejectedValueOnce(error)
        return file
      })
    try {
      const result = stage === 'readdir' ? storage('list', 'alias') : storage('readText', 'alias/app.json')
      await expect(result).rejects.toBe(error)
    } finally { spy.mockRestore() }
  })

  it('preserves owner reads through a vault link', async () => {
    expect(await invoke('plugins:storage', { id: BASE.id, op: 'readText', path: 'file-link' })).toBe('vault data')
  })
})

it.each(['manifest', 'entry'])('G3 C1 marks a partial inventory after a failed %s read and clears the flag on a clean scan', async (failure) => {
  env.addons = true
  await installed('flashcards', BASE)
  const dir = await installed(ADDON.id, ADDON)
  if (failure === 'manifest') await fs.writeFile(path.join(dir, 'manifest.json'), '{')
  else await fs.unlink(path.join(dir, 'main.js'))
  const partial = await list()
  expect(partial[ADDON.id]).toBeUndefined()
  expect(partial.flashcards.code).toBeTruthy()
  expect(partial.flashcards.inventoryIncomplete).toBe(true)
  await fs.rm(dir, { recursive: true })
  expect(await invoke('plugins:list')).toEqual([expect.not.objectContaining({ inventoryIncomplete: true })])
})

it('G3 C1 an unreadable inventory cannot look like a successful empty scan', async () => {
  env.addons = true
  const dir = await installed(ADDON.id, ADDON, {})
  await expect(list()).rejects.toThrow('EMPTY_INCOMPLETE_PLUGIN_INVENTORY')
  await fs.rm(dir, { recursive: true })
  expect(await invoke('plugins:list')).toEqual([])
  const root = path.dirname(dir)
  await fs.rmdir(root)
  await fs.writeFile(root, 'not a directory')
  await expect(invoke('plugins:list')).rejects.toThrow('EMPTY_INCOMPLETE_PLUGIN_INVENTORY')
})

it('① 开关关着:拓展列成 blocked api、代码不读、原因写明;原插件照常', async () => {
  await installed('flashcards', BASE)
  await installed('flashcards-anki', ADDON)
  const p = await list()
  expect(p.flashcards.blocked).toBeUndefined()
  expect(p['flashcards-anki']).toMatchObject({ blocked: 'api', code: '', blockedReason: 'plugin add-ons are turned off on this computer', extends: [{ id: 'flashcards', minVersion: '1.3.0' }] })
})

it('② 开着:合规的拓展发代码;纯数据调整(没写 main、没有 main.js)照样装,代码为空', async () => {
  env.addons = true
  await installed('flashcards', BASE)
  await installed('flashcards-anki', ADDON)
  const { main: _main, ...noMain } = ADDON
  await installed('flashcards-rename', { ...noMain, id: 'flashcards-rename', overlay: { commands: { 'flashcards-open': { hidden: true } } } }, {})
  const p = await list()
  expect(p['flashcards-anki']).toMatchObject({ code: 'ctx.flashcards_anki = 1', extends: [{ id: 'flashcards', minVersion: '1.3.0' }] })
  expect(p['flashcards-anki'].blocked).toBeUndefined()
  expect(p['flashcards-rename']).toMatchObject({ code: '', extends: [{ id: 'flashcards', minVersion: '1.3.0' }] })
  expect(p['flashcards-rename'].blocked).toBeUndefined()
})

it('③ 开着也拒:带引擎那一半 / 叠三个原插件(两个是适配拓展,12-09 起收)/ apiVersion 1 / 写了 main 却读不到', async () => {
  env.addons = true
  await installed('flashcards', BASE)
  await installed('with-engine', { ...ADDON, id: 'with-engine' }, { 'main.js': 'x', 'tangu-plugins/k/tangu-plugin.json': JSON.stringify({ id: 'k' }) })
  await installed('with-skill', { ...ADDON, id: 'with-skill' }, { 'main.js': 'x', 'skills/s/SKILL.md': '---\nname: s\n---' })
  await installed('two-bases', { ...ADDON, id: 'two-bases', extends: [{ id: 'flashcards' }, { id: 'calendar' }] })
  await installed('three-bases', { ...ADDON, id: 'three-bases', extends: [{ id: 'flashcards' }, { id: 'calendar' }, { id: 'notes' }] })
  await installed('api-one', { ...ADDON, id: 'api-one', apiVersion: 1 })
  await installed('lost-main', { ...ADDON, id: 'lost-main', main: 'dist/main.js' })
  const p = await list()
  expect(p['with-engine']).toMatchObject({ blocked: 'invalid', code: '' })
  expect(p['with-engine'].blockedReason).toMatch(/engine content/)
  expect(p['with-skill']).toMatchObject({ blocked: 'invalid', code: '' })
  expect(p['two-bases'].blocked ?? null).toBeNull() // 适配拓展(第 2 期第 5 步)
  expect(p['two-bases'].code).toBeTruthy()
  expect(p['three-bases']).toMatchObject({ blocked: 'invalid', code: '' })
  expect(p['three-bases'].blockedReason).toMatch(/more than 2 plugins/)
  expect(p['api-one']).toMatchObject({ blocked: 'api', code: '', blockedReason: 'add-ons must declare "apiVersion": 2' })
  expect(p['lost-main']).toBeUndefined() // 显式声明的 main 读不到:与普通插件同口径,整个不列
})

it('③e 声明读不出来(检查第 7 条,12-06 第 7 步):拓展 / 原插件的 manifest.json 坏了或读不了 → 整个不列、对应的 main.js 一次都不读(当不知道,不当成别的什么装上);chmod 拦不住读的机器(root / Windows)上「读不了」那半不判,只判坏 JSON 那半', async () => {
  env.addons = true
  await installed('flashcards', BASE)
  await installed('broken-json', { ...ADDON, id: 'broken-json' })
  await fs.writeFile(path.join(env.root, 'app-data', 'plugins', 'broken-json', 'manifest.json'), '{ "id": "broken-json", "apiVersion": 2, "extends": ')
  await installed('no-read', { ...ADDON, id: 'no-read' })
  // resolvePluginMain passes the physical path to readFile even when the temporary directory is a symlink.
  const plugins = await fs.realpath(path.join(env.root, 'app-data', 'plugins'))
  const noRead = path.join(plugins, 'no-read', 'manifest.json')
  await fs.chmod(noRead, 0o000)
  // 先看是不是真读不了:以 root 跑(CI 容器常见)或在 Windows 上,chmod 000 拦不住读,那时 no-read 会照常列出(那是对的)
  let unreadable = true
  try { accessSync(noRead, fsConstants.R_OK); unreadable = false } catch { /* 真读不了 */ }
  // 记下装载器读过哪些文件(和 ipc.ts 是同一个 fs.promises,照常读,只记路径):代码读了再丢掉也算读过
  const readSpy = vi.spyOn(fs, 'readFile')
  try {
    const p = await list()
    const rawReads = readSpy.mock.calls.map((c) => String(c[0]))
    readSpy.mockRestore()
    // 装载器读入口用 realpath 后的路径(resolvePluginMain),读清单用原路径;macOS 的临时目录 /var 是 /private/var 的软链,两种写法不同。
    // 两边都 realpath 再比,否则下面的「没读过」恒真。入口文件在盘上,realpath 失败就让测试红。
    const reads = await Promise.all(rawReads.map((file) => fs.realpath(file).catch(() => file)))
    const entryOf = (dir: string) => fs.realpath(path.join(plugins, dir, 'main.js'))
    expect(reads).toContain(await entryOf('flashcards')) // 正对照:探针看得见装载器读入口
    expect(p['broken-json']).toBeUndefined()
    expect(reads).not.toContain(await entryOf('broken-json'))
    expect(Object.values(p).some((x) => /broken_json/.test(x.code ?? ''))).toBe(false)
    if (unreadable) {
      expect(p['no-read']).toBeUndefined()
      expect(reads).not.toContain(await entryOf('no-read'))
      expect(Object.values(p).some((x) => /no_read/.test(x.code ?? ''))).toBe(false)
    } else {
      expect(p['no-read']).toMatchObject({ code: 'ctx.no_read = 1' }) // 读得了:就是一个合规的拓展,照常列
    }
    expect(p.flashcards).toMatchObject({ code: 'ctx.flashcards = 1' })
    // 原插件的清单读不了:原插件不列,拓展照常列出(渲染层把它当前置没齐、等着,不起;control.test ⑥ 同名那条)
    await fs.chmod(noRead, 0o644)
    await fs.writeFile(path.join(plugins, 'flashcards', 'manifest.json'), '{ broken')
    const q = await list()
    expect(q.flashcards).toBeUndefined()
    expect(q['no-read']).toMatchObject({ extends: [{ id: 'flashcards', minVersion: '1.3.0' }] })
    expect(q['no-read'].blocked).toBeUndefined()
  } finally {
    readSpy.mockRestore()
    await fs.chmod(noRead, 0o644).catch(() => {})
  }
})

it('③b 引擎那一半按顶层文件夹名认:不分大小写、点开头的技能目录也算;没写 main 的 main.js 只有「不存在」才算没有', async () => {
  env.addons = true
  const { main: _main, ...noMain } = ADDON
  await installed('flashcards', BASE)
  await installed('mixed-case', { ...ADDON, id: 'mixed-case' }, { 'main.js': 'x', 'Skills/s/skill.md': '---\nname: s\n---' })
  await installed('dot-skill', { ...ADDON, id: 'dot-skill' }, { 'main.js': 'x', 'skills/.s/SKILL.md': '---\nname: s\n---' })
  await installed('main-is-dir', { ...noMain, id: 'main-is-dir' }, { 'main.js/keep.txt': 'not a file' })
  await project('main-is-dir-dev', { ...noMain, id: 'main-is-dir-dev' }, { 'main.js/keep.txt': 'not a file' })
  const p = await list()
  for (const id of ['mixed-case', 'dot-skill']) {
    expect(p[id], id).toMatchObject({ blocked: 'invalid', code: '' })
    expect(p[id].blockedReason, id).toMatch(/engine content/)
  }
  expect(p['main-is-dir']).toBeUndefined() // 读失败 ≠ 没有:和普通插件读不到入口同口径,整个不列
  expect(p['main-is-dir-dev']).toMatchObject({ dev: true, blocked: 'invalid', code: '' })
})

it('③c Unit 的 /__unit/plugins(不传 addons)开关开着也拿不到拓展的代码', async () => {
  env.addons = true
  await installed('flashcards', BASE)
  await installed('flashcards-anki', ADDON)
  const { registerIpc } = await import('./ipc')
  const runtime = registerIpc(() => true, () => null) as unknown as { stopSync: () => Promise<void>; readExternalPlugins: () => Promise<ExternalPluginSource[]> }
  stop = runtime.stopSync
  const unit = Object.fromEntries((await runtime.readExternalPlugins()).map((x) => [x.id, x]))
  expect(unit['flashcards-anki']).toMatchObject({ blocked: 'api', code: '' })
  expect(unit.flashcards.code).toBe('ctx.flashcards = 1')
  // 本机桌面那条(plugins:list)照常收
  const desk = Object.fromEntries(((await invoke('plugins:list')) as ExternalPluginSource[]).map((x) => [x.id, x]))
  expect(desk['flashcards-anki']).toMatchObject({ code: 'ctx.flashcards_anki = 1' })
  expect(desk['flashcards-anki'].blocked).toBeUndefined()
})

it('③d agent 自建 Space 声明了 extends:开关开不开都拒(apiVersion 1 / 2 一样),代码不读', async () => {
  env.addons = true
  const space = (slug: string, manifest: Record<string, unknown>) =>
    write(path.join(env.root, 'app-data', 'tangu', 'agents', slug, 'Space'), { 'manifest.json': JSON.stringify(manifest), 'main.js': 'ctx.space = 1' })
  await space('muse-a', { name: 'A', version: '1.0.0', apiVersion: 1, extends: { id: 'flashcards' } })
  await space('muse-b', { name: 'B', version: '1.0.0', apiVersion: 2, extends: { id: 'flashcards' } })
  await space('muse-c', { name: 'C', version: '1.0.0', apiVersion: 1 })
  const p = await list()
  expect(p['agent-muse-a']).toMatchObject({ blocked: 'api', code: '' })
  expect(p['agent-muse-b']).toMatchObject({ blocked: 'api', code: '' })
  expect(p['agent-muse-c']).toMatchObject({ code: 'ctx.space = 1' })
})

it('reads JSON and storage for a loaded Agent Space base and rejects unreadable or blocked sources', async () => {
  env.addons = true
  const id = 'agent-sample'
  const addon = 'sample-addon'
  const home = path.join(env.root, 'app-data')
  const space = path.join(home, 'tangu', 'agents', 'sample', 'Space')
  const manifest = { name: 'Sample', version: '1.0.0', apiVersion: 1 }
  await write(space, { 'manifest.json': JSON.stringify(manifest), 'main.js': 'void 0' })
  await installed(addon, { ...ADDON, id: addon, extends: { id } })
  await write(path.join(home, 'plugins-data'), { [`${id}.json`]: '{"count":2}' })
  await write(path.join(home, 'tangu', 'plugin-data', id), { 'note.txt': 'sample text' })

  const sources = await list()
  expect(sources[id]).toMatchObject({ agent: 'sample', code: 'void 0' })
  expect(sources[addon].blocked).toBeUndefined()
  const peek = () => invoke('plugins:data-peek', id, addon)
  const read = () => invoke('plugins:storage', { id, addon, op: 'readText', path: 'note.txt' })
  await expect(peek()).resolves.toBe('{"count":2}')
  await expect(read()).resolves.toBe('sample text')

  const file = path.join(space, 'manifest.json')
  await fs.writeFile(file, JSON.stringify({ ...manifest, extensible: { data: false } }))
  await expect(read()).rejects.toThrow('addon-data-denied: author-closed')
  await fs.writeFile(file, '{')
  await expect(peek()).rejects.toThrow('addon-data-denied: sealed')

  await fs.writeFile(file, JSON.stringify({ ...manifest, main: 'missing.js' }))
  expect(await invoke('plugins:list')).toContainEqual(expect.objectContaining({ id, blocked: 'invalid' }))
  await expect(peek()).rejects.toThrow('addon-data-denied: sealed')
})

it('④ 开发副本同一套:合规的装、没有 main.js 的装、带引擎那一半的拒', async () => {
  env.addons = true
  const { main: _main, ...noMain } = ADDON
  await project('anki-dev', { ...ADDON, id: 'anki-dev' }, { 'main.js': 'ctx.dev = 1' })
  await project('rename-dev', { ...noMain, id: 'rename-dev' })
  await project('engine-dev', { ...ADDON, id: 'engine-dev' }, { 'main.js': 'x', 'agents/a/config.toml': 'name = "a"' })
  const p = await list()
  expect(p['anki-dev']).toMatchObject({ dev: true, code: 'ctx.dev = 1', extends: [{ id: 'flashcards', minVersion: '1.3.0' }] })
  expect(p['anki-dev'].blocked).toBeUndefined()
  expect(p['rename-dev']).toMatchObject({ dev: true, code: '' })
  expect(p['rename-dev'].blocked).toBeUndefined()
  expect(p['engine-dev']).toMatchObject({ dev: true, blocked: 'invalid', code: '' })
  expect(p['engine-dev'].blockedReason).toMatch(/engine content/)
})

it('④c 拓展的工具和技能开着:开发副本遮住商店版 → 报出被遮住的目录名(清单记不完整);开关关着不报', async () => {
  const store = 'market-00000000-0000-4000-8000-0000000000e1'
  await installed('flashcards', BASE)
  await installed(store, { ...ADDON, minAppVersion: '2.15.3' }, { 'main.js': 'x', 'tangu-plugins/kit/package.json': '{}' })
  await project('anki-dev', ADDON, { 'main.js': 'ctx.dev = 1' })
  env.addons = true
  env.engine = true
  const on = await list()
  expect(on[store]).toBeUndefined()
  expect(on[ADDON.id]).toMatchObject({ dev: true, shadowsInstalled: true, shadowedDirs: [store] })
  expect(Object.values(on).some((s) => s.inventoryIncomplete)).toBe(true)
  await stop?.()
  env.engine = false
  const off = Object.fromEntries(((await invoke('plugins:list')) as ExternalPluginSource[]).map((p) => [p.id, p]))
  expect(off[ADDON.id]).toMatchObject({ dev: true, shadowsInstalled: true })
  expect(off[ADDON.id].shadowedDirs).toBeUndefined()
})

it('④d 拓展的工具和技能开着:拓展的顶层目录读不出来 → 照样列着,但标「带没带不知道」;开关关着不标', async () => {
  if (process.getuid?.() === 0 || process.platform === 'win32') return // chmod 拦不住读的机器上不判
  await installed('flashcards', BASE)
  const dir = await installed(ADDON.id, { ...ADDON, minAppVersion: '2.15.3' }, { 'main.js': 'x', 'tangu-plugins/kit/package.json': '{}' })
  env.addons = true
  env.engine = true
  await fs.chmod(dir, 0o311)
  try {
    const on = await list()
    expect(on[ADDON.id]?.addonEngineHalfUnknown).toBe(true)
    expect(on[ADDON.id]?.addonEngineHalf).toBeUndefined()
    expect(Object.values(on).some((s) => s.inventoryIncomplete)).toBe(true)
    env.engine = false
    const off = Object.fromEntries(((await invoke('plugins:list')) as ExternalPluginSource[]).map((p) => [p.id, p]))
    expect(off[ADDON.id]?.addonEngineHalfUnknown).toBeUndefined()
  } finally {
    await fs.chmod(dir, 0o755)
  }
})

it('④b 开关关着:开发副本里的拓展同样 blocked api、代码不读', async () => {
  await project('anki-dev', { ...ADDON, id: 'anki-dev' }, { 'main.js': 'ctx.dev = 1' })
  const p = await list()
  expect(p['anki-dev']).toMatchObject({ dev: true, blocked: 'api', code: '', blockedReason: 'plugin add-ons are turned off on this computer' })
})

it('⑤ 普通插件:开关开不开,列出来的东西逐字一样', async () => {
  await installed('flashcards', BASE)
  await installed('bundle-only', { id: 'bundle-only', name: 'B', version: '1.0.0', apiVersion: 1 }, { 'skills/s/SKILL.md': '---\nname: s\n---' })
  await project('plain-dev', { id: 'plain-dev', name: 'P', version: '0.1.0', apiVersion: 1, main: 'main.js' }, { 'main.js': 'ctx.p = 1' })
  const off = await list()
  await stop?.()
  vi.resetModules()
  env.addons = true
  const on = await list()
  const strip = (s: ExternalPluginSource) => ({ ...s, devProductId: undefined })
  for (const id of ['flashcards', 'bundle-only', 'plain-dev']) expect(strip(on[id])).toEqual(strip(off[id]))
})

it.each([false, true])('keeps declarations and diagnoses bad entries in installed and development copies (addons=%s)', async (on) => {
  env.addons = on
  const fields = { extensionPoints: [{ name: 'cards', kind: 'data' }, { name: 'Bad', kind: 'mount' }], extensible: false }
  await installed('sample-base', { ...BASE, ...fields, id: 'sample-base' })
  await project('sample-dev', { ...BASE, ...fields, id: 'sample-dev' }, { 'main.js': 'void 0' })
  const sources = await list()
  for (const id of ['sample-base', 'sample-dev']) {
    expect(sources[id].blocked).toBeUndefined()
    expect(sources[id].code).toBeTruthy()
    expect(sources[id]).toMatchObject({
      extensible: false, extensionPoints: [{ name: 'cards', kind: 'data', version: 1 }],
      extensionPointProblems: [expect.stringContaining('extensionPoints[1].name')],
    })
  }
})

it('checks the selected development copy for JSON and storage reads, including after a manifest read failure', async () => {
  env.addons = true
  const id = 'sample-base'
  await installed(id, { ...BASE, id })
  await project('sample-dev', { ...BASE, id, extensible: { data: false } }, { 'main.js': 'void 0' })
  expect((await list())[id]).toMatchObject({ dev: true, extensible: { data: false } })
  const peek = () => invoke('plugins:data-peek', id, 'sample-addon')
  await expect(peek()).rejects.toThrow('addon-data-denied: author-closed')
  await expect(invoke('plugins:storage', { id, addon: 'sample-addon', op: 'list' })).rejects.toThrow('addon-data-denied: author-closed')
  await fs.writeFile(path.join(env.root, 'workspace', 'Project', 'sample-dev', 'manifest.json'), '{')
  await expect(peek()).rejects.toThrow('addon-data-denied: sealed')
})

it('refuses installed and development add-ons missing a required minAppVersion before loading code', async () => {
  env.addons = true
  const m = { ...ADDON, extends: { id: 'sample-base', uses: { points: ['toolbar'] } } }
  await installed('sample-addon', { ...m, id: 'sample-addon' })
  await project('sample-dev', { ...m, id: 'sample-dev' }, { 'main.js': 'void 0' })
  const sources = await list()
  for (const id of ['sample-addon', 'sample-dev']) {
    expect(sources[id]).toMatchObject({ blocked: 'invalid', code: '', blockedReason: expect.stringContaining('minAppVersion') })
  }
})

describe('Forsion UI add-on source selection', () => {
  const addon = (id: string) => ({ ...ADDON, id, minAppVersion: '2.15.19', extends: { id: 'forsion' } })
  beforeEach(() => { env.addons = true; vi.stubEnv('FORSION_DISABLE_BUILTIN_ADDONS', undefined) })
  afterEach(() => vi.unstubAllEnvs())

  it('reads only local, compatible UI add-ons and skips conflicting app identities before registration', async () => {
    const { writePluginInstallRecord } = await import('../pluginInstallRecord')
    const home = path.join(env.root, 'app-data')
    const store = 'market-aaaaaaaa-1111-2222-3333-444444444444'
    const alias = 'market-bbbbbbbb-1111-2222-3333-444444444444'
    env.engine = true
    await project('preview', addon('preview'), { 'main.js': 'preview()' })
    await project('bad-dev', { ...addon('bad-dev'), deep: {} }, { 'main.js': 'bad()' })
    await project('reserved-dev', { ...BASE, id: 'forsion' }, { 'main.js': 'bad()' })
    await installed('reserved', { ...BASE, id: 'forsion' })
    await installed(alias, { ...BASE, id: 'forsion' })
    await installed('badge', addon('badge'))
    await installed('extra', addon('extra'), { 'main.js': 'bad()', 'skills/tip/SKILL.md': 'tip' })
    await installed('outdated', { ...addon('outdated'), maxAppVersion: '9.9.9' })
    await installed('corrupt', addon('corrupt'))
    await write(path.join(home, '.plugin-installs'), { 'corrupt.json': '{' })
    for (const [dir, source] of [[store, 'store'], ['legacy', 'store'], ['core', 'builtin'], ['local', 'manual']] as const) {
      await installed(dir, addon(dir))
      await writePluginInstallRecord(home, { dir, id: dir, source })
    }

    const spy = vi.spyOn(fs, 'readFile')
    try {
      const plugins = await list()
      expect(plugins.forsion).toBeUndefined()
      expect(plugins[alias]).toBeUndefined()
      expect(plugins.badge).toMatchObject({ code: 'ctx.badge = 1', extends: [{ id: 'forsion' }] })
      expect(plugins.local.code).toBe('ctx.local = 1')
      expect(plugins.preview).toMatchObject({ dev: true, code: 'preview()' })
      for (const id of [store, 'bad-dev', 'extra', 'outdated', 'corrupt', 'legacy', 'core']) {
        expect(plugins[id]).toMatchObject({ blocked: 'invalid', code: '' })
      }
      const read = spy.mock.calls.map(([p]) => String(p)).filter(p => path.basename(p) === 'main.js').map(p => path.basename(path.dirname(p)))
      expect(new Set(read)).toEqual(new Set(['badge', 'local', 'preview']))
    } finally { spy.mockRestore() }
  })

  it('pauses only host add-ons for one launch and keeps both local copies enabled for the next one', async () => {
    await installed('badge', addon('badge'))
    await project('preview', addon('preview'), { 'main.js': 'preview()' })
    await installed('flashcards', BASE)
    await installed('anki', { ...ADDON, id: 'anki' })
    vi.stubEnv('FORSION_DISABLE_BUILTIN_ADDONS', '1')
    const paused = await list()
    for (const id of ['badge', 'preview']) {
      expect(paused[id]).toMatchObject({ blocked: 'invalid', code: '', blockedReason: expect.stringContaining('FORSION_DISABLE_BUILTIN_ADDONS') })
    }
    expect(paused.flashcards.code).toBe('ctx.flashcards = 1')
    expect(paused.anki.code).toBe('ctx.anki = 1')
    await stop?.()
    vi.stubEnv('FORSION_DISABLE_BUILTIN_ADDONS', undefined)
    const resumed = await list()
    expect(resumed.badge.code).toBe('ctx.badge = 1')
    expect(resumed.preview.code).toBe('preview()')
  })
})
