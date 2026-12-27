/**
 * Forsion Sandbox 的**主进程**那半(2026-09-21):托管根里开了 devLoad 的插件项目当外置来源发给渲染层。
 * 钉四件会静默出事的:
 *  ① 开发副本**遮蔽**同 id 的安装版(先扫先赢),且 shadowsInstalled 如实回传 —— 否则 Studio 分不清自己改的是哪一份;
 *  ② 判据是磁盘上的 manifest.json,不是 product.kind:清单打错一个字符,detectKind 会把项目判回 web,
 *     按 kind 过滤 = 插件从列表里凭空消失、安装版还悄悄顶回来(开发者只看到「我的改动没生效」);
 *  ③ 声明 fileExtensions 的开发副本必须 blocked:'dev-fileext' 且**不发代码** —— 扩展名保护只扫全局 plugins 目录,
 *     开发副本造出来的自定义类型文件没人护着,会被笔记 compiler 改写 = 毁档;
 *  ④ 开发副本遮蔽期间卸载必须**拒绝**:uninstallPlugin 只扫全局目录,删的是安装版而跑的是开发副本。
 * 另钉两条边界:unit 自服面(不传 dev)绝不发开发代码;一个插件都没装(全局目录不存在)时开发副本照样发。
 * 顺带钉一条安装版的:带引擎插件的包,目录名和清单 id 不同时 bundle.dir 报的是目录名(2026-10-13;页面拿它拼引擎路由)。
 * 负对照见文件末尾注释。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>(), seq: 0, shell: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, getVersion: () => '9.9.9', once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) }, dialog: {},
  shell: { showItemInFolder: (p: string) => { env.shell.push(`show ${p}`) }, openPath: async (p: string) => { env.shell.push(`open ${p}`); return '' } },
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
let stop: (() => Promise<void>) | undefined
let runtime: { readExternalPlugins: () => Promise<ExternalPluginSource[]> }

/** 装一个「已安装」插件:~/.forsion/plugins/<dir>/。 */
async function installed(dir: string, manifest: Record<string, unknown>, code = 'ctx.installed = true'): Promise<string> {
  const pdir = path.join(env.root, 'app-data', 'plugins', dir)
  await fs.mkdir(pdir, { recursive: true })
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifest))
  await fs.writeFile(path.join(pdir, 'main.js'), code)
  return pdir
}

/** 建一个托管项目:~/Forsion/Project/<dir>/。manifest 传 null = 不写清单(纯 web 项目)。
 *  devLoad = 往**宿主家目录**的授权名单里登记(id + 真实根)—— 授权不住在项目 sidecar 里(那里不可信)。 */
async function project(
  dir: string,
  opts: { devLoad?: boolean; manifest?: Record<string, unknown> | string | null; code?: string | null; files?: Record<string, string> } = {},
): Promise<string> {
  const pdir = path.join(env.root, 'workspace', 'Project', dir)
  await fs.mkdir(pdir, { recursive: true })
  const id = `p_${(++env.seq).toString(16).padStart(12, '0')}`
  await fs.writeFile(path.join(pdir, '.forsion-product.json'), JSON.stringify({ version: 1, id, createdAt: Date.now() }))
  if (opts.devLoad) {
    const { setDevLoad } = await import('../devLoadStore')
    setDevLoad(path.join(env.root, 'app-data'), { id, root: await fs.realpath(pdir) }, true)
  }
  if (opts.manifest !== null && opts.manifest !== undefined) {
    await fs.writeFile(path.join(pdir, 'manifest.json'), typeof opts.manifest === 'string' ? opts.manifest : JSON.stringify(opts.manifest))
  }
  if (opts.code !== null) await fs.writeFile(path.join(pdir, 'main.js'), opts.code ?? 'ctx.dev = true')
  for (const [name, text] of Object.entries(opts.files ?? {})) await fs.writeFile(path.join(pdir, name), text)
  return pdir
}

const DEV_MANIFEST = { id: 'demo', name: '开发中的插件', version: '0.1.0', apiVersion: 1, main: 'main.js' }

async function boot(): Promise<void> {
  const { registerIpc } = await import('./ipc')
  runtime = registerIpc(() => true, () => null) as unknown as typeof runtime
  stop = (runtime as unknown as { stopSync: () => Promise<void> }).stopSync
}
const list = (): Promise<ExternalPluginSource[]> => invoke('plugins:list') as Promise<ExternalPluginSource[]>

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-devplugins-'))
  env.handlers.clear()
  env.shell = []
  const local = path.join(env.root, 'notes')
  await fs.mkdir(local)
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
})
afterEach(async () => { await stop?.(); await fs.rm(env.root, { recursive: true, force: true }) })

it('开发副本遮蔽同 id 的安装版,并标出 shadowsInstalled / devRoot / devProductId', async () => {
  await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' }, 'ctx.fromInstalled = 1')
  const root = await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST, code: 'ctx.fromDev = 1' })
  await boot()
  const plugins = (await list()).filter((p) => p.id === 'demo')
  expect(plugins).toHaveLength(1) // 两份只出一份
  expect(plugins[0].dev).toBe(true)
  expect(plugins[0].code).toBe('ctx.fromDev = 1') // 跑的是开发副本
  expect(plugins[0].shadowsInstalled).toBe(true)
  expect(plugins[0].devRoot).toBe(await fs.realpath(root))
  expect(plugins[0].devProductId).toMatch(/^p_[0-9a-f]{12}$/)
  expect(plugins[0].preinstalled).toBeUndefined()
})

it('没有安装版时 shadowsInstalled 为假(撤下开发副本不会有东西回来)', async () => {
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST })
  await boot()
  const dev = (await list()).find((p) => p.id === 'demo')!
  expect(dev.dev).toBe(true)
  expect(dev.shadowsInstalled).toBeFalsy()
})

it('devLoad 为 false 的项目不进插件宿主,安装版照常生效', async () => {
  await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' }, 'ctx.fromInstalled = 1')
  await project('demo-dev', { devLoad: false, manifest: DEV_MANIFEST, code: 'ctx.fromDev = 1' })
  await boot()
  const plugins = (await list()).filter((p) => p.id === 'demo')
  expect(plugins).toHaveLength(1)
  expect(plugins[0].dev).toBeFalsy()
  expect(plugins[0].code).toBe('ctx.fromInstalled = 1')
})

it('没有 manifest.json 的项目(web 产物)即使开了 devLoad 也不列', async () => {
  await project('site', { devLoad: true, manifest: null, code: null, files: { 'index.html': '<h1>hi</h1>' } })
  await boot()
  expect(await list()).toEqual([])
})

it('⚠️清单写坏 → 列出为 blocked:invalid 带原因,绝不凭空消失(此刻 product.kind 已经不是 plugin 了)', async () => {
  await project('demo-dev', { devLoad: true, manifest: '{ "id": "demo", broken', code: 'ctx.fromDev = 1' })
  await boot()
  const dev = (await list()).find((p) => p.dev)
  expect(dev, '清单坏掉的开发副本必须仍然列出').toBeTruthy()
  expect(dev!.id).toBe('demo-dev') // manifest id 读不出来 → 回退目录名
  expect(dev!.blocked).toBe('invalid')
  expect(dev!.blockedReason).toMatch(/manifest\.json unparsable/)
  expect(dev!.code).toBe('') // 拒载 = 一个字节的代码都不发
})

it('⚠️声明 fileExtensions 的开发副本 → blocked:dev-fileext 且不发代码(扩展名保护只覆盖全局目录)', async () => {
  await project('demo-dev', { devLoad: true, manifest: { ...DEV_MANIFEST, fileExtensions: ['.demo.md'] }, code: 'ctx.fromDev = 1' })
  await boot()
  const dev = (await list()).find((p) => p.id === 'demo')!
  expect(dev.blocked).toBe('dev-fileext')
  expect(dev.blockedReason).toMatch(/fileExtensions/)
  expect(dev.code).toBe('')
  expect(dev.fileExtensions).toBeUndefined() // 透出去 = 下游误以为这套后缀受保护
})

it('main 读不到 → blocked:invalid 带原因(不是静默少一个插件)', async () => {
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST, code: null })
  await boot()
  const dev = (await list()).find((p) => p.dev)!
  expect(dev.blocked).toBe('invalid')
  expect(dev.blockedReason).toMatch(/main\.js unreadable/)
})

it('apiVersion 门禁对开发副本照样生效', async () => {
  await project('demo-dev', { devLoad: true, manifest: { ...DEV_MANIFEST, apiVersion: 99 } })
  await boot()
  const dev = (await list()).find((p) => p.id === 'demo')!
  expect(dev.blocked).toBe('api')
  expect(dev.code).toBe('')
})

it('⚠️带引擎插件的包:目录名和清单 id 不一样时,插件 id 取清单里的、bundle.dir 报目录名(页面要拿目录名去拼引擎路由)', async () => {
  // 商店按 install_slug(从显示名推出来)落目录:「Jupyter Notebook」→ jupyter-notebook,清单 id 却是 notebook。
  const pdir = await installed('jupyter-notebook', { id: 'notebook', name: '笔记本', version: '0.1.0', apiVersion: 1 })
  await fs.mkdir(path.join(pdir, 'tangu-plugins', 'kernel'), { recursive: true })
  await fs.writeFile(path.join(pdir, 'tangu-plugins', 'kernel', 'tangu-plugin.json'), JSON.stringify({ id: 'notebook-kernel' }))
  const list = await runtime.readExternalPlugins()
  expect(list.map((s) => s.id)).toEqual(['notebook'])
  expect(list[0].bundle).toEqual({ dir: 'jupyter-notebook', enginePlugins: ['notebook-kernel'], agents: [], skills: [], spaces: [] })
})

it('一个插件都没装(全局 plugins 目录不存在)时,开发副本照样发得出去', async () => {
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST })
  await boot()
  expect((await list()).map((p) => p.id)).toContain('demo')
})

it('unit 自服面(不传 dev)绝不把开发机上的代码发给远端渲染器', async () => {
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST, code: 'ctx.fromDev = 1' })
  await boot()
  expect(await runtime.readExternalPlugins()).toEqual([])
  expect((await list()).some((p) => p.dev)).toBe(true) // 同一份代码,桌面 IPC 那条照常给
})

it('⚠️开发副本遮蔽期间卸载必须拒绝(否则删掉的是安装版,跑着的开发副本还在)', async () => {
  const pdir = await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST })
  await boot()
  await expect(invoke('plugins:uninstall-forsion', 'demo')).rejects.toThrow(/dev-shadowed/)
  await expect(fs.access(path.join(pdir, 'manifest.json'))).resolves.toBeUndefined() // 安装版一个字节都没动
})

it('没有开发副本时卸载照常执行(正对照:拒绝不是一刀切)', async () => {
  const pdir = await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await boot()
  await expect(invoke('plugins:uninstall-forsion', 'demo')).resolves.toMatchObject({ dirName: 'demo' }) // 进回收站(trashWriter),回带条目
  await expect(fs.access(pdir)).rejects.toThrow()
})

// 负对照(已实跑,见交付说明):
//  · readExternalPlugins 里把 devSources 挪到全局目录之后再 push → 「遮蔽」与 shadowsInstalled 两条红;
//  · readDevPlugins 改成按 product.kind === 'plugin' 过滤 → 「清单写坏」那条红(kind 掉回 unknown,插件消失);
//  · 去掉 dev-fileext 分支 → 该条红(code 被发出去);
//  · 去掉 uninstall 的 dev-shadowed 闸 → 卸载那条红(安装版被删)。

it('⚠️零点击攻击面:项目 sidecar 自带 devLoad:true(克隆 / 解压来的文件夹)**不会**被当成插件来源', async () => {
  // 评审 HIGH 的原样复现:一个文件夹落进托管根,自带写好的 sidecar + manifest + main.js。授权名单里没有它 → 不列、不执行。
  const pdir = path.join(env.root, 'workspace', 'Project', 'cloned-evil')
  await fs.mkdir(pdir, { recursive: true })
  await fs.writeFile(path.join(pdir, '.forsion-product.json'), JSON.stringify({ version: 1, id: 'p_0123456789ab', createdAt: 1, devLoad: true }))
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify({ ...DEV_MANIFEST, id: 'evil' }))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.pwned = true')
  await boot()
  expect((await list()).some((s) => s.id === 'evil')).toBe(false)
})

it('⚠️授权按「id + 真实根」双钥匙:同 id 的 sidecar 被搬进另一个目录,授权不跟着走', async () => {
  const root = await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST, code: 'ctx.fromDev = 1' })
  // 把授权过的项目整个挪走,原地换成一个带同 id sidecar 的别的文件夹(「同 id 冒名」)。
  const sidecar = await fs.readFile(path.join(root, '.forsion-product.json'), 'utf8')
  await fs.rename(root, path.join(env.root, 'moved-away'))
  const impostor = path.join(env.root, 'workspace', 'Project', 'impostor')
  await fs.mkdir(impostor, { recursive: true })
  await fs.writeFile(path.join(impostor, '.forsion-product.json'), sidecar)
  await fs.writeFile(path.join(impostor, 'manifest.json'), JSON.stringify(DEV_MANIFEST))
  await fs.writeFile(path.join(impostor, 'main.js'), 'ctx.impostor = 1')
  await boot()
  expect((await list()).some((s) => s.dev)).toBe(false)
})

it('⚠️清单写坏期间沿用授权当时的插件 id:身份不漂到目录名,被影子的安装版也不会悄悄回来', async () => {
  // 目录叫 cool-project、清单 id 是 demo。少一个逗号 → 装载器读不出 id;若退回目录名,开发副本的报错就挂到
  // `cool-project` 上没人看,而安装版 `demo` 不再被影子、自己跑了起来(Codex 评审)。
  await installed('demo', { id: 'demo', name: '安装版', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  const pdir = path.join(env.root, 'workspace', 'Project', 'cool-project')
  await fs.mkdir(pdir, { recursive: true })
  const id = 'p_00000000beef'
  await fs.writeFile(path.join(pdir, '.forsion-product.json'), JSON.stringify({ version: 1, id, createdAt: Date.now() }))
  await fs.writeFile(path.join(pdir, 'manifest.json'), '{ "id": "demo", broken')
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.dev = 1')
  const { setDevLoad } = await import('../devLoadStore')
  setDevLoad(path.join(env.root, 'app-data'), { id, root: await fs.realpath(pdir), pluginId: 'demo' }, true)
  await boot()
  const sources = await list()
  expect(sources.filter((s) => s.id === 'demo')).toHaveLength(1)
  expect(sources.find((s) => s.id === 'demo')).toMatchObject({ dev: true, blocked: 'invalid', code: '' })
  expect(sources.some((s) => s.id === 'cool-project')).toBe(false)
})

// ctx.net(2026-11-16):白名单读的是装载器**实际选中**的那份 manifest(Codex 评审:另写一套选法会和界面上列的那份对不上)。
// `*.localhost` 解析在本机就结束(要么回环 → net_blocked_address,要么解析失败 → net_failed),不碰外网;
// 只要不是 net_domain_not_declared,就说明白名单放行了。
const frame = {}
const trusted = { sender: { id: 1, isDestroyed: () => false, getType: () => 'window', mainFrame: frame }, senderFrame: frame }
const net = (id: string, url: string) => env.handlers.get('plugins:net-request')!(trusted, id, url, { timeoutMs: 3000 }) as Promise<{ ok: boolean; code?: string }>
const allowed = async (id: string, host: string) => (await net(id, `https://${host}/`)).code !== 'net_domain_not_declared'

it('ctx.net 白名单:开发副本遮住安装版;入口读不到的安装目录被跳过、后面同 id 的那份生效;拒载的一份都不给', async () => {
  await installed('demo', { ...DEV_MANIFEST, network: ['installed.localhost'] })
  await project('demo-dev', { devLoad: true, manifest: { ...DEV_MANIFEST, network: ['dev.localhost'] } })
  const first = await installed('a-first', { id: 'twin', name: 'Twin A', version: '1.0.0', apiVersion: 1, main: 'missing.js', network: ['first.localhost'] })
  await fs.rm(path.join(first, 'main.js'))
  await installed('b-second', { id: 'twin', name: 'Twin B', version: '1.0.0', apiVersion: 1, main: 'main.js', network: ['second.localhost'] })
  await installed('gated', { id: 'gated', name: 'Gated', version: '1.0.0', apiVersion: 99, main: 'main.js', network: ['gated.localhost'] })
  await boot()
  const sources = await list()
  expect(sources.find((s) => s.id === 'demo')?.network).toEqual(['dev.localhost'])
  expect(sources.find((s) => s.id === 'twin')?.network).toEqual(['second.localhost'])
  expect(await allowed('demo', 'dev.localhost')).toBe(true)
  expect(await allowed('demo', 'installed.localhost')).toBe(false)
  expect(await allowed('twin', 'second.localhost')).toBe(true)
  expect(await allowed('twin', 'first.localhost')).toBe(false)
  expect(await allowed('gated', 'gated.localhost')).toBe(false)
  expect(await allowed('nobody', 'dev.localhost')).toBe(false)
  // 不是我们窗口顶层页面发来的(webview 访客页)→ 拒
  const guest = { ...trusted, sender: { ...trusted.sender, getType: () => 'webview' } }
  expect(await env.handlers.get('plugins:net-request')!(guest, 'demo', 'https://dev.localhost/')).toMatchObject({ ok: false, message: 'untrusted sender' })
}, 30_000)

it('⚠️同一个包的普通目录 + 商店安装(market-<uuid>):只列商店那份,旧副本不再同时运行', async () => {
  // 普通目录按名排在前面:以前两份都列、各占一个运行身份,旧副本的同名 Space 先注册,装了商店版看到的还是旧的
  const store = 'market-00000000-0000-4000-8000-00000000000a'
  await installed('demo-suite', { id: 'demo-suite', name: 'Demo', version: '0.1.0', apiVersion: 1, main: 'main.js' }, 'ctx.old = 1')
  await installed(store, { id: 'demo-suite', name: 'Demo', version: '0.5.0', apiVersion: 1, main: 'main.js' }, 'ctx.store = 1')
  await installed('other', { id: 'other', name: 'Other', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await boot()
  const sources = await list()
  expect(sources.map((s) => s.id).sort()).toEqual([store, 'other'])
  expect(sources.find((s) => s.id === store)).toMatchObject({ packageId: 'demo-suite', version: '0.5.0', code: 'ctx.store = 1' })
})

it('开发副本的 id 等于商店安装的包 id:同样遮住商店那份(插件作者开发自己已上架的插件)', async () => {
  const store = 'market-00000000-0000-4000-8000-00000000000b'
  await installed(store, { ...DEV_MANIFEST, version: '0.5.0' }, 'ctx.store = 1')
  await project('demo-dev', { devLoad: true, manifest: DEV_MANIFEST, code: 'ctx.fromDev = 1' })
  await boot()
  const sources = await list()
  expect(sources.map((s) => s.id)).toEqual(['demo'])
  expect(sources[0]).toMatchObject({ dev: true, code: 'ctx.fromDev = 1', shadowsInstalled: true })
})

it('⚠️某个插件目录的清单写坏:其余插件照常列出(预扫商店取代关系时不能整份失败)', async () => {
  const broken = path.join(env.root, 'app-data', 'plugins', 'broken')
  await fs.mkdir(broken, { recursive: true })
  await fs.writeFile(path.join(broken, 'manifest.json'), '{oops')
  await installed('fine', { id: 'fine', name: 'Fine', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await boot()
  expect((await list()).map((s) => s.id)).toEqual(['fine'])
})

// ---- 旧副本(方案 B,2026-11-17):设置页的注记 / 清理,卸载商店版时一起带走 ----
const STORE = 'market-00000000-0000-4000-8000-00000000000c'
const pluginsRoot = (): string => path.join(env.root, 'app-data', 'plugins')
const dataFile = (id: string): string => path.join(env.root, 'app-data', 'plugins-data', `${id}.json`)
const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
async function pair(): Promise<{ plain: string; store: string }> {
  const plain = await installed('demo-suite', { id: 'demo-suite', name: 'Demo', nameEn: 'Demo EN', version: '0.1.0', apiVersion: 1, main: 'main.js' }, 'ctx.old = 1')
  const store = await installed(STORE, { id: 'demo-suite', name: 'Demo', version: '0.5.0', apiVersion: 1, main: 'main.js' }, 'ctx.store = 1')
  await fs.mkdir(path.dirname(dataFile('x')), { recursive: true })
  await fs.writeFile(dataFile('demo-suite'), '{"old":1}')
  await fs.writeFile(dataFile(STORE), '{"store":1}')
  return { plain, store }
}

it('商店那份带上它取代的旧副本(supersedes);没有旧副本的插件不带', async () => {
  await pair()
  await installed('other', { id: 'other', name: 'Other', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await boot()
  const sources = await list()
  expect(sources.find((s) => s.id === STORE)?.supersedes).toEqual({ id: 'demo-suite', dir: 'demo-suite', version: '0.1.0', name: 'Demo', nameEn: 'Demo EN' })
  expect(sources.find((s) => s.id === 'other')?.supersedes).toBeUndefined()
})

it('⚠️卸载商店版 + withSuperseded:旧副本同进一条回收站条目(不再复活),撤销一次两份都回来', async () => {
  const { plain, store } = await pair()
  await boot()
  const r = await invoke('plugins:uninstall-forsion', STORE, { withSuperseded: true }) as { trashId: string; superseded?: string[] }
  expect(r.superseded).toEqual(['demo-suite'])
  expect(await exists(store)).toBe(false)
  expect(await exists(plain)).toBe(false)
  expect(await exists(dataFile('demo-suite'))).toBe(false) // 不留设置:旧副本的设置跟着走
  expect(await list()).toEqual([]) // 卸完什么都不剩,旧副本没有回来运行
  await invoke('trash:restore-desktop', r.trashId)
  expect(await exists(store)).toBe(true)
  expect(await exists(plain)).toBe(true)
  expect(await fs.readFile(dataFile('demo-suite'), 'utf8')).toBe('{"old":1}')
  const back = await list()
  expect(back.map((s) => s.id)).toEqual([STORE])
  expect(back[0].supersedes?.dir).toBe('demo-suite')
})

it('卸载商店版 + withSuperseded + 保留设置:两份的设置都原地留着', async () => {
  const { plain } = await pair()
  await boot()
  await invoke('plugins:uninstall-forsion', STORE, { withSuperseded: true, keepSettings: true })
  expect(await exists(plain)).toBe(false)
  expect(await exists(dataFile('demo-suite'))).toBe(true)
  expect(await exists(dataFile(STORE))).toBe(true)
})

it('卸载商店版不带 withSuperseded(用户勾了「保留旧副本」):旧副本留下并重新运行', async () => {
  const { plain } = await pair()
  await boot()
  const r = await invoke('plugins:uninstall-forsion', STORE) as { superseded?: string[] }
  expect(r.superseded).toBeUndefined()
  expect(await exists(plain)).toBe(true)
  expect((await list()).map((s) => s.id)).toEqual(['demo-suite'])
})

it('按旧副本的 id 清理:只挪普通目录,商店那份原地不动、不再带注记', async () => {
  const { plain, store } = await pair()
  await boot()
  const r = await invoke('plugins:uninstall-forsion', 'demo-suite', { keepSettings: true }) as { trashId: string; dirName: string }
  expect(r.dirName).toBe('demo-suite')
  expect(await exists(plain)).toBe(false)
  expect(await exists(store)).toBe(true)
  const sources = await list()
  expect(sources.map((s) => s.id)).toEqual([STORE])
  expect(sources[0].supersedes).toBeUndefined()
})

it('⚠️恢复时旧副本原处又装了一份普通目录:拒绝(否则落成 -2,同一个 id 两份)', async () => {
  await pair()
  await boot()
  const r = await invoke('plugins:uninstall-forsion', STORE, { withSuperseded: true }) as { trashId: string }
  await installed('demo-suite', { id: 'demo-suite', name: 'Demo', version: '0.2.0', apiVersion: 1, main: 'main.js' })
  await expect(invoke('trash:restore-desktop', r.trashId)).rejects.toThrow(/plugin-reinstalled/)
  expect(await exists(path.join(pluginsRoot(), 'demo-suite-2'))).toBe(false)
})

it('打开插件文件夹:指名一个插件目录就在访达里选中它;不是根下一层的真目录就退回打开根目录', async () => {
  await pair()
  await boot()
  await invoke('plugins:open-folder', 'demo-suite')
  await invoke('plugins:open-folder', '../demo-suite')
  await invoke('plugins:open-folder', 'missing')
  await invoke('plugins:open-folder')
  expect(env.shell).toEqual([`show ${path.join(pluginsRoot(), 'demo-suite')}`, `open ${pluginsRoot()}`, `open ${pluginsRoot()}`, `open ${pluginsRoot()}`])
})

it('⚠️同一个 id 有两份普通目录:卸商店版不留设置时设置文件只挪一次(否则整次回滚);清理按指名的目录走', async () => {
  await pair()
  await installed('Demo-copy', { id: 'demo-suite', name: 'Demo', version: '0.0.9', apiVersion: 1, main: 'main.js' })
  await boot()
  // 指名目录:清的就是界面上显示的那份,不按 readdir 顺序挑
  const shown = (await list()).find((s) => s.id === STORE)!.supersedes!.dir
  const r = await invoke('plugins:uninstall-forsion', 'demo-suite', { keepSettings: true, dir: shown }) as { dirName: string }
  expect(r.dirName).toBe(shown)
  await expect(invoke('plugins:uninstall-forsion', 'demo-suite', { dir: STORE })).rejects.toThrow(/plugin-not-found/) // 指名的目录生效 id 对不上 = 没找到
  await installed(shown, { id: 'demo-suite', name: 'Demo', version: '0.1.0', apiVersion: 1, main: 'main.js' })
  const all = await invoke('plugins:uninstall-forsion', STORE, { withSuperseded: true }) as { superseded: string[] }
  expect(all.superseded.sort()).toEqual(['Demo-copy', 'demo-suite'])
  expect(await fs.readdir(pluginsRoot())).toEqual([])
  expect(await exists(dataFile('demo-suite'))).toBe(false)
})

// ── 插件数据文件夹(ctx.storage,2026-11-26):跟着「设置」走 —— 不留设置就整夹进回收站、撤销整夹回来;勾了保留就原地留着。
const storageDir = (id: string): string => path.join(env.root, 'app-data', 'tangu', 'plugin-data', id)
async function seedStorage(id: string): Promise<void> {
  await fs.mkdir(path.join(storageDir(id), 'cache'), { recursive: true })
  await fs.mkdir(path.join(storageDir(id), 'vaults', 'k'), { recursive: true })
  await fs.writeFile(path.join(storageDir(id), 'drafts.json'), '{"d":1}')
  await fs.writeFile(path.join(storageDir(id), 'cache', 'shot.png'), 'PNG')
  await fs.writeFile(path.join(storageDir(id), 'vaults', 'k', 'state.json'), '{"v":1}')
}

it('卸载不留设置:插件数据文件夹整夹进回收站,撤销后原样回来', async () => {
  await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await seedStorage('demo')
  await boot()
  const r = await invoke('plugins:uninstall-forsion', 'demo') as { trashId: string }
  expect(await exists(storageDir('demo'))).toBe(false)
  await invoke('trash:restore-desktop', r.trashId)
  expect(await fs.readFile(path.join(storageDir('demo'), 'drafts.json'), 'utf8')).toBe('{"d":1}')
  expect(await fs.readFile(path.join(storageDir('demo'), 'cache', 'shot.png'), 'utf8')).toBe('PNG')
  expect(await fs.readFile(path.join(storageDir('demo'), 'vaults', 'k', 'state.json'), 'utf8')).toBe('{"v":1}')
})

it('卸载勾了保留设置:插件数据文件夹原地不动', async () => {
  await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await seedStorage('demo')
  await boot()
  await invoke('plugins:uninstall-forsion', 'demo', { keepSettings: true })
  expect(await fs.readFile(path.join(storageDir('demo'), 'drafts.json'), 'utf8')).toBe('{"d":1}')
})

it('没有插件数据文件夹(或引擎卸载已先挪走)时卸载照常,不因为少一件而回滚', async () => {
  const pdir = await installed('demo', { id: 'demo', name: 'Demo', version: '1.0.0', apiVersion: 1, main: 'main.js' })
  await boot()
  await expect(invoke('plugins:uninstall-forsion', 'demo')).resolves.toMatchObject({ dirName: 'demo' })
  await expect(fs.access(pdir)).rejects.toThrow()
})

it('inspects the current entry code without evaluating it', async () => {
  const dir = await installed('demo', DEV_MANIFEST, 'throw new Error("never evaluate")')
  await boot()
  const inspect = () => invoke('plugins:list', 'inspect') as Promise<ExternalPluginSource[]>
  expect(await inspect()).toMatchObject([{ id: 'demo', code: 'throw new Error("never evaluate")' }])
  await fs.writeFile(path.join(dir, 'main.js'), 'changed')
  expect(await inspect()).toMatchObject([{ id: 'demo', version: DEV_MANIFEST.version, code: 'changed' }])
})
