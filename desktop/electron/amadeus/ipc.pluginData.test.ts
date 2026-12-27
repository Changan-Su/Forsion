/**
 * 插件私有数据的**主进程**那半(2026-11-17,读失败 ≠ 没写过):
 *  ① 文件不存在 → null;② 读出错(这里用「同名的是个目录」造 EISDIR,root 跑也造得出来)→ 抛,不再回 null;
 *  ③ 零字节 / 半截 JSON → 原文照回(由渲染层 pluginLocalData 判成读失败),但记下来;
 *  ④ 读到坏内容之后插件仍要写 → 先把原件另存成 <id>.json.unreadable-<时间>,再写;读成功过的不另存;
 *  ⑤ 读出错之后连原件都拷不出来 → 拒绝这次写,原件不动;
 *  ⑥ 记号不被之后别处的成功读取清掉(拿到读失败的插件手里仍是默认值);⑦⑧ 同一个文件的并发写排队,临时文件 / 备份名不撞;
 *  ⑨ 渲染层要求先另存(同步拉云端那份盖「读失败后按默认值存下的」本机数据)→ 现有那份另存成 <id>.json.replaced-<时间>;
 *     没有现有那份就直接写;拷不出来 → 拒写,原件不动。
 * 负对照:把 pluginDataRead 改回 catch 一律 null → ② 红;去掉写之前的另存 → ④ 红;另存失败照写 → ⑤ 红;
 *  成功读取清记号 → ⑥ 红;写不排队 → ⑦ 或 ⑧ 红(看是否撞在同一毫秒)。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { expectSingleWindowsRename, watchTempSync } from './fs/tempSync.fixture'

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, getVersion: () => '9.9.9', once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) }, dialog: {},
  shell: { showItemInFolder: vi.fn(), openPath: async () => '' },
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

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
const read = (id: string) => invoke('plugins:data-read', id) as Promise<string | null>
const write = (id: string, text: string, opts?: { backup?: boolean }) => invoke('plugins:data-write', id, text, opts) as Promise<void>
const dataDir = () => path.join(env.root, 'app-data', 'plugins-data')
const backups = async (id: string) => (await fs.readdir(dataDir())).filter((n) => n.startsWith(`${id}.json.unreadable-`))
const backupContents = async (id: string) => Promise.all((await backups(id)).map(name => fs.readFile(path.join(dataDir(), name), 'utf8')))
let stop: (() => Promise<void>) | undefined

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-plugindata-'))
  env.handlers.clear()
  const local = path.join(env.root, 'notes')
  await fs.mkdir(local)
  await fs.mkdir(dataDir(), { recursive: true })
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
  const { registerIpc } = await import('./ipc')
  stop = (registerIpc(() => true, () => null) as unknown as { stopSync: () => Promise<void> }).stopSync
})
afterEach(async () => { await stop?.(); await fs.rm(env.root, { recursive: true, force: true }) })

it('Windows 改名遇到占用就报错，保留其他写入者的新内容', async () => {
  const file = path.join(dataDir(), 'demo.json')
  await fs.writeFile(file, '{}')
  await expectSingleWindowsRename(file, () => write('demo', '{"notes":[]}'))
  expect(await fs.readdir(dataDir())).toEqual(['demo.json'])
})

it.each(['备份', '刷盘'])('%s期间另一处再读到坏 JSON 并保存，两次覆盖前的内容都有备份', async (stage) => {
  const broken = '{"notes":'
  const first = '{"notes":["Work"]}'
  const second = '{"notes":["Notes"]}'
  await fs.writeFile(path.join(dataDir(), 'demo.json'), broken)
  expect(await read('demo')).toBe(broken)
  let queued: Promise<void> | undefined
  const readAndSave = async () => {
    expect(await backupContents('demo')).toEqual([broken])
    expect(await read('demo')).toBe(broken)
    queued = write('demo', second)
  }
  const synced = watchTempSync()
  const copy = fs.copyFile
  const spy = vi.spyOn(fs, 'copyFile')
  if (stage === '备份') {
    spy.mockImplementationOnce(async (...args) => {
      await copy(...args)
      await readAndSave()
    })
  } else synced.mockImplementationOnce(readAndSave)
  try {
    await write('demo', first)
    await queued
  } finally { spy.mockRestore() }
  expect(synced.mock.calls.map(([, bytes]) => bytes.toString())).toEqual([first, second])
  expect(await read('demo')).toBe(second)
  expect((await backupContents('demo')).sort()).toEqual([broken, first])
})

it('改名失败后重试仍备份其他写入者的新内容', async () => {
  const file = path.join(dataDir(), 'demo.json')
  await fs.writeFile(file, '{')
  await read('demo')
  await expectSingleWindowsRename(file, () => write('demo', '{}'))
  await write('demo', '{}')
  expect((await backupContents('demo')).sort()).toEqual(['{', '{"external":true}'])
})

it('刷盘失败后重试，原件在两次写入之间变动仍会备份', async () => {
  const file = path.join(dataDir(), 'demo.json')
  const broken = '{"notes":'
  await fs.writeFile(file, broken)
  await read('demo')
  const synced = watchTempSync().mockImplementationOnce(() => { throw new Error('fsync failed') })
  await expect(write('demo', '{}')).rejects.toThrow('fsync failed')
  expect(await fs.readFile(file, 'utf8')).toBe(broken)
  const saved = await backups('demo')
  expect(saved).toHaveLength(1)
  expect(await fs.readFile(path.join(dataDir(), saved[0]), 'utf8')).toBe(broken)
  expect((await fs.readdir(dataDir())).filter(n => n.includes('.tmp-'))).toEqual([])
  const changed = '{"notes":["Work"]}'
  await fs.writeFile(file, changed)
  await write('demo', '{"notes":[]}')
  expect(await read('demo')).toBe('{"notes":[]}')
  expect(synced.mock.calls.map(([, bytes]) => bytes.toString())).toEqual(['{}', '{"notes":[]}'])
  expect((await backupContents('demo')).sort()).toEqual([broken, changed])
  await write('demo', '{}')
  expect(await backups('demo')).toHaveLength(2)
})

it('① 没写过 → null;写了读回原文', async () => {
  expect(await read('demo')).toBeNull()
  await write('demo', '{"a":1}')
  expect(await read('demo')).toBe('{"a":1}')
  expect(await backups('demo')).toEqual([])
})

it('② 读出错 → 抛出去,不当没写过', async () => {
  await fs.mkdir(path.join(dataDir(), 'demo.json'))
  await expect(read('demo')).rejects.toThrow()
})

it('③ 零字节 / 半截 JSON → 原文照回(渲染层判读失败)', async () => {
  await fs.writeFile(path.join(dataDir(), 'zero.json'), '')
  await fs.writeFile(path.join(dataDir(), 'half.json'), '{"snippets":"abc')
  expect(await read('zero')).toBe('')
  expect(await read('half')).toBe('{"snippets":"abc')
})

it('④ 读到坏内容后插件仍要写 → 先另存原件再写;读成功过的不另存', async () => {
  const original = '{"snippetsSourceText":"[{trigger:\\"mk\\", replacement: \\"$$0$\\"}'
  await fs.writeFile(path.join(dataDir(), 'demo.json'), original)
  await read('demo')
  await write('demo', '{"fresh":true}')
  const saved = await backups('demo')
  expect(saved).toHaveLength(1)
  expect(await fs.readFile(path.join(dataDir(), saved[0]), 'utf8')).toBe(original)
  expect(await read('demo')).toBe('{"fresh":true}')
  await write('demo', '{"fresh":2}') // 已经读成功过:不再另存
  expect(await backups('demo')).toHaveLength(1)
})

it('⑤ 读出错之后原件拷不出来 → 拒绝这次写,原件不动', async () => {
  const target = path.join(dataDir(), 'demo.json')
  await fs.writeFile(target, '{"user":"data"}')
  const eio = Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
  const readSpy = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(eio)
  const copySpy = vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(eio)
  try {
    await expect(read('demo')).rejects.toThrow(/EIO/)
    await expect(write('demo', '{"defaults":true}')).rejects.toThrow(/not overwriting/)
  } finally {
    readSpy.mockRestore(); copySpy.mockRestore()
  }
  expect(await fs.readFile(target, 'utf8')).toBe('{"user":"data"}')
  await write('demo', '{"defaults":true}')
  expect(await backupContents('demo')).toEqual(['{"user":"data"}'])
})

it('⑥ 读出错过一次,之后别处读成功了,拿到读失败的那个插件再写 → 照样先另存原件', async () => {
  const target = path.join(dataDir(), 'demo.json')
  await fs.writeFile(target, '{"user":"data"}')
  const spy = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }))
  try { await expect(read('demo')).rejects.toThrow(/EBUSY/) } finally { spy.mockRestore() }
  expect(await read('demo')).toBe('{"user":"data"}') // 另一个窗口 / 设备页读成功
  await write('demo', '{"defaults":true}') // 拿到读失败的插件按默认值存
  const saved = await backups('demo')
  expect(saved).toHaveLength(1)
  expect(await fs.readFile(path.join(dataDir(), saved[0]), 'utf8')).toBe('{"user":"data"}')
})

it('⑦ 同一个文件并发写(挤在同一毫秒):逐个写完,不撞临时文件,最后是最后一次的内容', async () => {
  await Promise.all(Array.from({ length: 12 }, (_, i) => write('demo', JSON.stringify({ n: i }))))
  expect(JSON.parse(await fs.readFile(path.join(dataDir(), 'demo.json'), 'utf8'))).toEqual({ n: 11 })
  expect((await fs.readdir(dataDir())).filter((n) => n.includes('.tmp-'))).toEqual([])
})

it('⑧ 读到坏内容后并发写两次:两次都写成(备份名不撞),原件留着', async () => {
  await fs.writeFile(path.join(dataDir(), 'demo.json'), '{"half":')
  await read('demo')
  await Promise.all([write('demo', '{"a":1}'), write('demo', '{"a":2}')])
  const saved = await backups('demo')
  expect(saved).toHaveLength(1)
  expect(await fs.readFile(path.join(dataDir(), saved[0]), 'utf8')).toBe('{"half":')
  expect(await read('demo')).toBe('{"a":2}')
})

it('⑨ 要求先另存 → 现有那份另存成 .replaced-<时间> 再写;没有现有那份直接写;拷不出来就拒写', async () => {
  const target = path.join(dataDir(), 'demo.json')
  await fs.writeFile(target, '{"defaults":1}')
  await write('demo', '{"from":"cloud"}', { backup: true })
  const replaced = (await fs.readdir(dataDir())).filter((n) => n.startsWith('demo.json.replaced-'))
  expect(replaced).toHaveLength(1)
  expect(await fs.readFile(path.join(dataDir(), replaced[0]), 'utf8')).toBe('{"defaults":1}')
  expect(await read('demo')).toBe('{"from":"cloud"}')

  await write('fresh', '{"a":1}', { backup: true })
  expect((await fs.readdir(dataDir())).filter((n) => n.startsWith('fresh.json.replaced-'))).toEqual([])
  expect(await read('fresh')).toBe('{"a":1}')

  const spy = vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
  try {
    await expect(write('demo', '{"from":"cloud2"}', { backup: true })).rejects.toThrow(/not overwriting/)
  } finally { spy.mockRestore() }
  expect(await read('demo')).toBe('{"from":"cloud"}')
})

async function installBase(id: string) {
  const dir = path.join(env.root, 'app-data', 'plugins', id)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id }))
}

// 插件拓展读原插件那份(2026-12-05,addons/data.ts):只读口 plugins:data-peek 和 read 回的一样,但读到坏内容不记账 ——
// 原插件之后那次写照常、不另存(记了账的话另存不成就会拒写)。负对照:peek 改成走 read 的记账 → 这条红。
it('⑩ 只读口 peek:开关关着拒;不存在 → null、读出错照抛、坏内容原文照回、符号链接拒;读到坏内容不记账,原插件之后的写不另存', async () => {
  // C3(12-11):peek 只为插件拓展存在(addons/data.ts 的门面与 control.ts 的格式探测),调用时带上代哪个拓展读;
  // 这里用一个本机做的(非商店)拓展 id —— 主进程对它照旧放行,商店拓展的选择另见 addonDataAccess.test.ts
  const peek = (id: string) => invoke('plugins:data-peek', id, 'demo-addon') as Promise<string | null>
  await expect(peek('demo')).rejects.toThrow(/turned off/) // 「插件拓展」关着(启动快照缺省关)
  ;(await import('../pluginAddonsFlag')).initPluginAddons(true)
  await installBase('demo')
  await installBase('open')
  await installBase('dir')
  expect(await peek('demo')).toBeNull()
  // 不说代哪个拓展读 → 拒(没有别的调用方);封存的原插件 → 拒
  await expect(invoke('plugins:data-peek', 'demo')).rejects.toThrow(/addon-data-denied: no-addon/)
  await expect(invoke('plugins:data-peek', 'server-admin', 'demo-addon')).rejects.toThrow(/addon-data-denied: sealed/)
  await fs.writeFile(path.join(dataDir(), 'demo.json'), '{"half":')
  expect(await peek('demo')).toBe('{"half":')
  await write('demo', '{"a":1}')
  expect(await backups('demo')).toEqual([])
  expect(await peek('demo')).toBe('{"a":1}')
  await fs.mkdir(path.join(dataDir(), 'dir.json'))
  await expect(peek('dir')).rejects.toThrow()
  await fs.writeFile(path.join(dataDir(), 'sealed.json'), '{"token":"t"}')
  await fs.symlink(path.join(dataDir(), 'sealed.json'), path.join(dataDir(), 'open.json'))
  await expect(peek('open')).rejects.toThrow(/symbolic link/)
})

// 返修 E(12-12,Codex 补评 R2 P0-3):代拓展读原插件的数据文件夹(plugins:storage 带 addon)只给跟应用的那一层(ctx.base.storage 的契约)。
// 以前 vault 原样交给存储宿主,目标是当前库时读得到原插件库那一层(vaults/<库标识>/)的东西。现在带 vault 一律拒,请求只用核过的
// id / op / path 重建。负对照:去掉拒 vault 那一行 → 当前库那一例读回 'vault secret'(红)。
it('⑪ 代拓展读原插件的数据:只给跟应用那层;带 vault(库那层,哪怕就是当前库)拒,不读', async () => {
  ;(await import('../pluginAddonsFlag')).initPluginAddons(true)
  await installBase('demo')
  const { storageVaultKey } = await import('@amadeus-shared/pluginStorage')
  const local = path.join(env.root, 'notes')
  const opened = await invoke('vault:restore') as { root?: string } | null // 打开上次的库(= 当前库)
  const roots = [...new Set([local, await fs.realpath(local), ...(opened?.root ? [opened.root] : [])])]
  const pluginRoot = path.join(env.root, 'app-data', 'tangu', 'plugin-data', 'demo')
  await fs.mkdir(pluginRoot, { recursive: true })
  await fs.writeFile(path.join(pluginRoot, 'note.txt'), 'app layer')
  for (const root of roots) {
    const layer = path.join(pluginRoot, 'vaults', storageVaultKey(root))
    await fs.mkdir(layer, { recursive: true })
    await fs.writeFile(path.join(layer, 'secret.txt'), 'vault secret')
  }
  const call = (req: Record<string, unknown>) => invoke('plugins:storage', req) as Promise<unknown>
  expect(await call({ id: 'demo', op: 'readText', path: 'note.txt', addon: 'demo-addon' })).toBe('app layer')
  const outcome = (p: Promise<unknown>) => p.then((v) => ({ got: v }), (e: Error) => ({ refused: e.message }))
  const tried = []
  for (const vault of roots) {
    tried.push({ vault, op: 'readText', ...(await outcome(call({ id: 'demo', op: 'readText', path: 'secret.txt', addon: 'demo-addon', vault }))) })
    tried.push({ vault, op: 'list', ...(await outcome(call({ id: 'demo', op: 'list', addon: 'demo-addon', vault }))) })
  }
  // 先看有没有读到库那层的东西(改前:当前库那一例读回 'vault secret'),再看是不是按这条原因拒的
  expect(tried.filter((x) => 'got' in x)).toEqual([])
  for (const x of tried) expect(x).toMatchObject({ refused: expect.stringMatching(/addon-data-denied: app-layer-only/) })
  // 插件读自己那份(不带 addon)照旧:库那层由存储宿主按当前库核
  const own = await Promise.all(roots.map((vault) => call({ id: 'demo', op: 'readText', path: 'secret.txt', vault }).then((v) => v, () => 'refused')))
  expect(own).toContain('vault secret')
})
