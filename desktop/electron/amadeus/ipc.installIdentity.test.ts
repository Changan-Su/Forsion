/**
 * 插件安装记录(2026-12-19,electron/pluginInstallRecord.ts):列插件时目录里 manifest 的 id 要和宿主装它时记下的包 id 一致。
 * 补 #1508 的残留:商店 market-<UUID> 目录里的官方签名包把 id 改成一个**没声明签名**的 id、再删 SIGNATURE,
 * 入口验签认不出它是官方包,旧代码按「别的包」照常交出代码(负对照见文件末尾)。
 * 走真的 plugins:list(readExternalPlugins)。钉:
 *  ① 有记录的商店目录 id 被改(连签名一起删)→ blocked:'identity',code 为空,不给资产根;
 *  ② 旧安装没有记录:第一次列插件按 manifest 补记,之后被改照样拒;补记标记之后冒出来的没记录商店目录拒载;
 *  ③ 记录读不出 = 不知道:商店目录拒载,普通目录照旧;
 *  ④ 留底旧版写着别的 id 的不补记(推断不了);
 *  ⑤ 随包记录核,手动记录不核;包里没写 id 的商店包照常载;
 *  ⑥ 改成声明了签名的 id(docx-reader)+ 删签名:仍由 #1508 的入口验签拒(signature)。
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

beforeAll(() => {
  key = testKeyPair()
  env.pub = key.publicKeyPem
})
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-identity-'))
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

const home = () => path.join(env.root, 'app-data')
const record = async (dir: string, id: string | null, source: 'store' | 'builtin' | 'manual' = 'store') => {
  const { writePluginInstallRecord } = await import('../pluginInstallRecord')
  await writePluginInstallRecord(home(), { dir, id, source })
}
/** 被拒的样子:列出来、标 identity、代码不交出、没有资产根。 */
const expectIdentityRefused = (p: ExternalPluginSource, reason: string) => {
  expect(p.code).toBe('')
  expect(p.blocked).toBe('identity')
  expect(p.blockedReason).toContain(reason)
  expect(p.assetBase).toBeUndefined()
}
/** 把一份装好的官方包改成「别的包」:id 换掉、SIGNATURE 删掉、入口换成别的代码。 */
async function impersonate(pdir: string, id: string): Promise<void> {
  await fs.writeFile(path.join(pdir, 'main.js'), 'ctx.tampered = true')
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf(id)))
  await fs.rm(path.join(pdir, 'SIGNATURE'), { force: true })
}

it('缺口复现:商店装的官方包改成没声明签名的 id、删掉签名 → 不交出代码(按安装身份对不上拒载)', async () => {
  const pdir = await installed(MARKET, manifestOf('docx-reader'), { files: { 'main.js': 'ctx.official = true', 'assets/chunk.js': 'export const x = 1' } })
  await record(MARKET, 'docx-reader')
  await boot()
  const ok = await one(MARKET)
  expect(ok.code).toBe('ctx.official = true')
  expect(ok.assetBase).toBeTruthy()
  await impersonate(pdir, 'my-thing')
  expectIdentityRefused(await one(MARKET), 'manifest id "my-thing" does not match the installed package id "docx-reader"')
  expect(warns.join('\n')).toMatch(/market-0123abcd.*安装身份对不上/)
})

it('不带 assets 的调用方(inspect)同样不交出改过 id 的商店副本', async () => {
  const pdir = await installed(MARKET, manifestOf('docx-reader'))
  await record(MARKET, 'docx-reader')
  await impersonate(pdir, 'my-thing')
  await boot()
  expectIdentityRefused(await one(MARKET, 'inspect'), 'does not match the installed package')
})

it('旧安装(没有记录):第一次列插件按 manifest 补记并照常载,之后 id 被改照样拒', async () => {
  const pdir = await installed(MARKET, manifestOf('docx-reader'))
  await boot()
  expect((await one(MARKET)).code).toBe('ctx.official = true')
  const rec = JSON.parse(await fs.readFile(path.join(home(), '.plugin-installs', `${MARKET}.json`), 'utf8'))
  expect(rec).toMatchObject({ dir: MARKET, id: 'docx-reader', source: 'store', inferred: true })
  await impersonate(pdir, 'my-thing')
  expectIdentityRefused(await one(MARKET), 'manifest id "my-thing"')
})

it('补记做过之后冒出来的没记录商店目录:不知道是什么包,拒载;删掉记录也换不回放行', async () => {
  await boot()
  await list() // 补记(插件目录还是空的)→ 写完成标记
  const pdir = await installed(MARKET, manifestOf('my-thing'), { sign: false })
  expectIdentityRefused(await one(MARKET), 'no install record for this Store copy')
  await record(MARKET, 'my-thing')
  expect((await one(MARKET)).code).toBe('ctx.official = true')
  await fs.rm(path.join(home(), '.plugin-installs', `${MARKET}.json`))
  await impersonate(pdir, 'other-thing')
  expectIdentityRefused(await one(MARKET), 'no install record for this Store copy')
})

it('记录读不出(坏了)= 不知道:商店目录拒载;普通目录照旧载', async () => {
  await installed(MARKET, manifestOf('my-thing'), { sign: false })
  await installed('plain', manifestOf('plain'), { sign: false, files: { 'main.js': 'ctx.plain = true' } })
  await fs.mkdir(path.join(home(), '.plugin-installs'), { recursive: true })
  await fs.writeFile(path.join(home(), '.plugin-installs', `${MARKET}.json`), '')
  await fs.writeFile(path.join(home(), '.plugin-installs', 'plain.json'), '{not json')
  await boot()
  expectIdentityRefused(await one(MARKET), 'install record is damaged')
  const plain = await one('plain')
  expect(plain.code).toBe('ctx.plain = true')
  expect(plain.blocked).toBeUndefined()
})

it('留底的旧版 manifest 写着别的 id:推断不了,不补记,拒载', async () => {
  await installed(MARKET, manifestOf('my-thing'), { sign: false })
  const kept = path.join(home(), '.plugin-versions', 'amadeus-plugin', MARKET, '0.9.0')
  await fs.mkdir(kept, { recursive: true })
  await fs.writeFile(path.join(kept, 'manifest.json'), JSON.stringify(manifestOf('docx-reader', { version: '0.9.0' })))
  await boot()
  expectIdentityRefused(await one(MARKET), 'no install record for this Store copy')
  await expect(fs.stat(path.join(home(), '.plugin-installs', `${MARKET}.json`))).rejects.toThrow()
})

it('随包目录有记录就核(id 被改拒载);手动装的目录不核(改 id 等同放一个新插件)', async () => {
  await installed('translation', manifestOf('other-thing'), { sign: false, files: { 'main.js': 'ctx.b = true' } })
  await record('translation', 'translation', 'builtin')
  await installed('my-tool', manifestOf('renamed-tool'), { sign: false, files: { 'main.js': 'ctx.m = true' } })
  await record('my-tool', 'my-tool', 'manual')
  await boot()
  expectIdentityRefused(await one('other-thing'), 'manifest id "other-thing" does not match the installed package id "translation"')
  const manual = await one('renamed-tool')
  expect(manual.code).toBe('ctx.m = true')
  expect(manual.blocked).toBeUndefined()
})

it('包里没写 id 的商店包(记成 null):照常载;之后被写上 id 拒载', async () => {
  const pdir = await installed(MARKET, manifestOf(undefined), { sign: false })
  await record(MARKET, null)
  await boot()
  expect((await one(MARKET)).code).toBe('ctx.official = true')
  await fs.writeFile(path.join(pdir, 'manifest.json'), JSON.stringify(manifestOf('my-thing')))
  expectIdentityRefused(await one(MARKET), 'manifest id "my-thing" does not match the installed package id none')
})

it('改成声明了签名的 id(docx-reader)+ 删签名:仍由入口验签拒(signature,#1508)', async () => {
  const pdir = await installed(MARKET, manifestOf('my-thing'), { sign: false })
  await record(MARKET, 'my-thing')
  await impersonate(pdir, 'docx-reader')
  await boot()
  const p = await one(MARKET)
  expect(p.code).toBe('')
  expect(p.blocked).toBe('signature')
})

it('商店重装前:目录还在且记着别的包 → 拒(identity changed);目录不在 / 记录对得上 / 读不出 → 放行', async () => {
  const { assertStoreInstallIdentity } = await import('../pluginInstallRecord')
  const dest = path.join(home(), 'plugins', MARKET)
  await record(MARKET, 'docx-reader')
  await expect(assertStoreInstallIdentity(home(), MARKET, 'docx-reader', dest)).resolves.toBeUndefined() // 目录不在 = 新装
  await fs.mkdir(dest, { recursive: true })
  await expect(assertStoreInstallIdentity(home(), MARKET, 'my-thing', dest)).rejects.toThrow('install: plugin identity changed')
  await expect(assertStoreInstallIdentity(home(), MARKET, 'docx-reader', dest)).resolves.toBeUndefined()
  await fs.writeFile(path.join(home(), '.plugin-installs', `${MARKET}.json`), '')
  await expect(assertStoreInstallIdentity(home(), MARKET, 'my-thing', dest)).resolves.toBeUndefined()
})

it('普通目录把 manifest id 写成某个商店安装 id:不列、也挤不掉真正的商店目录', async () => {
  await installed(MARKET, manifestOf('my-thing'), { sign: false, files: { 'main.js': 'ctx.real = true' } })
  await record(MARKET, 'my-thing')
  await installed('aaa-squatter', manifestOf(MARKET), { sign: false, files: { 'main.js': 'ctx.squat = true' } })
  await boot()
  const all = await list()
  expect(all.filter((p) => p.id === MARKET).map((p) => [p.dir, p.code])).toEqual([[MARKET, 'ctx.real = true']])
  expect(warns.join('\n')).toMatch(/aaa-squatter.*商店安装 id/)
})

it('补记只在没有记录时创建:并发的正式安装先写了,补记不覆盖它;记录读错时重装不覆盖', async () => {
  const { writePluginInstallRecord, readPluginInstallRecord, assertStoreInstallIdentity } = await import('../pluginInstallRecord')
  await record(MARKET, 'from-package')
  expect(await writePluginInstallRecord(home(), { dir: MARKET, id: 'from-disk', source: 'store', inferred: true }, { onlyIfAbsent: true })).toBe(false)
  expect(await readPluginInstallRecord(home(), MARKET)).toMatchObject({ state: 'ok', record: { id: 'from-package' } })
  expect((await fs.readdir(path.join(home(), '.plugin-installs'))).filter((n) => n.endsWith('.tmp'))).toEqual([])
  // 记录位置是个目录(读错,不是文件坏了)= 不知道记着什么:重装不拿新包覆盖
  const dest = path.join(home(), 'plugins', 'market-11111111-2222-4333-8444-555555555555')
  await fs.mkdir(dest, { recursive: true })
  await fs.mkdir(path.join(home(), '.plugin-installs', 'market-11111111-2222-4333-8444-555555555555.json'))
  await expect(assertStoreInstallIdentity(home(), 'market-11111111-2222-4333-8444-555555555555', 'x', dest)).rejects.toThrow('install record could not be read')
})

/*
 * 负对照(2026-12-19 实跑):
 *  ① 把 amadeus/ipc.ts 里 identityVerdict 那一句换成恒放行(= 旧代码):8 条拒载用例全红,断言都是「交出了被改 / 没记录的字节」
 *     (`expected 'ctx.tampered = true' to be ''`);「改成 docx-reader」(#1508 的签名闸)与「商店重装前」(纯函数)两条照绿。
 *  ② 去掉补记完成标记(= 没记录就按磁盘 manifest 推断的常驻回退):「补记做过之后冒出来的没记录商店目录」一条红。
 */

it('来源标:安装记录写着 store 才报 installedFrom(目录名不是 market- 开头的也一样);manual / 没记录不报', async () => {
  await installed('slug-from-store', manifestOf('slug-from-store'))
  await record('slug-from-store', 'slug-from-store', 'store')
  await installed('by-hand', manifestOf('by-hand'))
  await record('by-hand', 'by-hand', 'manual')
  await installed('no-record', manifestOf('no-record'))
  await boot()
  expect((await one('slug-from-store')).installedFrom).toBe('store')
  expect((await one('by-hand')).installedFrom).toBeUndefined()
  expect((await one('no-record')).installedFrom).toBeUndefined()
})
