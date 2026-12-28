/**
 * 入口加载时验签(2026-12-19):随包清单(builtinBundles.json)声明了签名的包,listPlugins 把 main.js 交给渲染层之前
 * 用这一轮读到的 manifest 与入口字节对 SIGNATURE。播种 / npm 更新只管进场字节,已装副本在运行期被改由这里拦。
 * 走真的 plugins:list(readExternalPlugins),不是只调纯函数:旧代码上这些用例会把被改过的 main.js 原样交出去(负对照见文件末尾)。
 * 钉:
 *  ① 已装副本的 main.js 被改 / SIGNATURE 被删 / manifest 的 id 或 main 被改 → blocked:'signature',code 为空,不给资产根;
 *  ② 商店 market-<UUID> 那份按 manifest 里的包 id 绑到同一把钥匙;
 *  ③ 没签名的同 id 副本(开发者 install.sh / 商店未签包)同样拒载(取舍见 verifyDeclaredEntry 注释);
 *  ④ 带 desktop 的包(Extend)的渲染入口同样要过;
 *  ⑤ 没声明签名的插件、只在钉公钥表里的插件,行为不变;
 *  ⑥ 不带 assets 的调用方(inspect / Unit 自服面同一条 readExternalPlugins)也不交出被改的代码。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { signDir, testKeyPair } from '../bundleSignature.testutil'

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>(), pub: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, getVersion: () => '9.9.9', once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) }, dialog: {},
  shell: { showItemInFolder: vi.fn(), openPath: async () => '' },
  protocol: { handle: vi.fn() },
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
// 随包清单换成测试钥匙:docx-reader 只验签,forsion-extend 带主进程半身;钉公钥表只放一个不在随包清单里的 id
vi.mock('../builtinBundles.json', () => ({
  default: [
    { pkg: '@forsion/docx-reader', id: 'docx-reader', platforms: ['darwin', 'win32', 'linux'], signingKey: env.pub },
    { pkg: '@forsion/extend', id: 'forsion-extend', platforms: ['darwin', 'win32', 'linux'], desktop: { entry: 'dist/desktop.mjs', signingKey: env.pub } },
  ],
}))
vi.mock('../pinnedPluginKeys.json', () => ({ default: [{ id: 'pinned-only', signingKey: env.pub }] }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let stop: (() => Promise<void>) | undefined
let key: ReturnType<typeof testKeyPair>
const warns: string[] = []

const MARKET = 'market-0123abcd-4567-4def-8123-456789abcdef'
const manifestOf = (id: string | undefined, extra: Record<string, unknown> = {}) =>
  ({ ...(id ? { id } : {}), name: 'Doc reader', version: '1.0.0', apiVersion: 1, main: 'main.js', ...extra })

/** 装一个插件:~/.forsion/plugins/<dir>/,sign = 用测试钥匙签整包。 */
async function installed(dir: string, manifest: Record<string, unknown>, opts: { sign?: boolean; files?: Record<string, string> } = {}): Promise<string> {
  const pdir = path.join(env.root, 'app-data', 'plugins', dir)
  await fs.mkdir(pdir, { recursive: true })
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifest))
  const files = opts.files ?? { 'main.js': 'ctx.official = true' }
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(pdir, rel)), { recursive: true })
    await fs.writeFile(path.join(pdir, rel), text)
  }
  if (opts.sign !== false) await signDir(pdir, key.privateKey)
  return pdir
}

async function boot(): Promise<void> {
  const { registerIpc } = await import('./ipc')
  const runtime = registerIpc(() => true, () => null) as unknown as { stopSync: () => Promise<void> }
  stop = runtime.stopSync
}
const list = (mode?: string): Promise<ExternalPluginSource[]> => invoke('plugins:list', ...(mode ? [mode] : [])) as Promise<ExternalPluginSource[]>
const one = async (id: string, mode?: string): Promise<ExternalPluginSource> => {
  const hit = (await list(mode)).find((p) => p.id === id)
  expect(hit, `${id} 应在清单里`).toBeTruthy()
  return hit!
}
/** 被拒的样子:列出来、标 signature、代码不交出、没有资产根。 */
const expectRefused = (p: ExternalPluginSource, reason: string) => {
  expect(p.code).toBe('')
  expect(p.blocked).toBe('signature')
  expect(p.blockedReason).toContain(reason)
  expect(p.assetBase).toBeUndefined()
}

beforeAll(() => {
  key = testKeyPair()
  env.pub = key.publicKeyPem
})
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-entrysig-'))
  env.handlers.clear()
  warns.length = 0
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warns.push(a.map(String).join(' ')) })
  const local = path.join(env.root, 'notes')
  await fs.mkdir(local)
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
})
afterEach(async () => { vi.restoreAllMocks(); await stop?.(); await fs.rm(env.root, { recursive: true, force: true }) })

const WITH_ASSET = { 'main.js': 'ctx.official = true', 'assets/chunk.js': 'export const x = 1' }

it('签名对得上:照常交出 main.js,也给资产根', async () => {
  await installed('docx-reader', manifestOf('docx-reader'), { files: WITH_ASSET })
  await boot()
  const p = await one('docx-reader')
  expect(p.code).toBe('ctx.official = true')
  expect(p.blocked).toBeUndefined()
  expect(p.assetBase).toBe('forsion-plugin://docx-reader/1.0.0/')
})

it('已装副本的 main.js 被改(没重签):不交给渲染层,按签名核对不过列出,撤掉资产根,记一行日志', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'), { files: WITH_ASSET })
  await boot()
  expect((await one('docx-reader')).assetBase).toBeTruthy()
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true') // 运行期被改,下一轮列插件
  const p = await one('docx-reader')
  expectRefused(p, 'entry main.js does not match its signed hash')
  expect(warns.join('\n')).toMatch(/docx-reader.*入口验签不过/)
})

it('SIGNATURE 被删:拒载(删签名躲不开这道闸)', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await fs.rm(path.join(pdir, 'SIGNATURE'))
  await boot()
  expectRefused(await one('docx-reader'), 'SIGNATURE is missing')
})

it('manifest 去掉 id(运行 id 回落到目录名):拒载', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf(undefined)))
  await boot()
  expectRefused(await one('docx-reader'), 'manifest.json does not match')
})

it('manifest 的 main 改指一个也签过名的别的文件:拒载', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'), { files: { 'main.js': 'ctx.official = true', 'evil.js': 'ctx.evil = true' } })
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf('docx-reader', { main: 'evil.js' })))
  await boot()
  expectRefused(await one('docx-reader'), 'manifest.json does not match')
})

it('官方目录里 manifest 的 id 改成别的合法 id(按物理目录名认):换个名字也不交出代码', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf('my-thing')))
  await boot()
  expectRefused(await one('my-thing'), 'manifest.json does not match')
})

it('商店那份把包 id 改成大写:按小写认出来,拒载', async () => {
  const pdir = await installed(MARKET, manifestOf('docx-reader'))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf('DOCX-READER')))
  await boot()
  expectRefused(await one(MARKET), 'manifest.json does not match')
})

it('商店 market-<UUID> 那份按 manifest 的包 id 绑钥匙:对得上照常载,入口被改拒载', async () => {
  const pdir = await installed(MARKET, manifestOf('docx-reader'))
  await boot()
  expect((await one(MARKET)).code).toBe('ctx.official = true')
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  expectRefused(await one(MARKET), 'entry main.js does not match its signed hash')
})

it('没签名的同 id 副本(开发者 install.sh 装进普通目录)拒载', async () => {
  await installed('docx-reader', manifestOf('docx-reader'), { sign: false })
  await boot()
  expectRefused(await one('docx-reader'), 'SIGNATURE is missing')
})

it('没签名的同 id 商店副本拒载', async () => {
  await installed(MARKET, manifestOf('docx-reader'), { sign: false })
  await boot()
  expectRefused(await one(MARKET), 'SIGNATURE is missing')
})

it('带 desktop 的包(Extend):渲染入口被改同样拒载', async () => {
  const files = { 'dist/main.js': 'ctx.extend = true', 'dist/desktop.mjs': 'export default {}' }
  const pdir = await installed('forsion-extend', manifestOf('forsion-extend', { main: 'dist/main.js' }), { files })
  await boot()
  expect((await one('forsion-extend')).code).toBe('ctx.extend = true')
  await fs.writeFile(path.join(pdir, 'dist/main.js'), 'ctx.tampered = true')
  expectRefused(await one('forsion-extend'), 'entry dist/main.js does not match its signed hash')
})

it('没声明签名的插件、只在钉公钥表里的插件:行为不变,照常交出代码', async () => {
  await installed('plain', manifestOf('plain'), { sign: false, files: { 'main.js': 'ctx.plain = true' } })
  const pinned = await installed('pinned-only', manifestOf('pinned-only'), { files: { 'main.js': 'ctx.pinned = true' } })
  await fs.writeFile(path.join(pinned, 'main.js'), 'ctx.pinnedChanged = true')
  await boot()
  const plain = await one('plain')
  expect(plain.code).toBe('ctx.plain = true')
  expect(plain.blocked).toBeUndefined()
  const p = await one('pinned-only')
  expect(p.code).toBe('ctx.pinnedChanged = true') // 钉公钥表只管资产协议,不管载不载
  expect(p.blocked).toBeUndefined()
})

it('不带 assets 的调用方(inspect,与 Unit 自服面同一条 readExternalPlugins)也不交出被改的代码', async () => {
  const pdir = await installed('docx-reader', manifestOf('docx-reader'))
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await boot()
  expectRefused(await one('docx-reader', 'inspect'), 'does not match its signed hash')
})

/*
 * 负对照(2026-12-19 实跑):把 amadeus/ipc.ts 里 verifyDeclaredEntry 那一段整段去掉(= 旧代码),
 * 所有「拒载」用例全红(交出了被改 / 未签的字节、blocked 为空);「签名对得上」「没声明 / 钉公钥表」两条照绿。
 * 「官方目录改 id」「商店改大写 id」两条另对 verifyDeclaredEntry 去掉目录名 / 小写候选实跑过,红。
 */
