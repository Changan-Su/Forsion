/**
 * 插件沙箱 · 父进程这侧(用户正在用的那份 Forsion)。契约 tangu-agent/docs/plugin-sandbox.md。
 *
 * 沙箱 = 按需另起的一份 Forsion 进程,只装一个插件的开发副本。隔离靠**目录**,不靠逐条改 IPC:
 *   <forsionHome>/sandbox/<插件 id>/{userdata, home, workspace, vault}
 *   ↳ --user-data-dir(单实例锁按它走,所以能与用户的 Forsion 并存)、TANGU_HOME、FORSION_WORKSPACE_DIR、智库配置都指进去。
 * 子进程不登录(home 里没有 auth.json)、引擎地址指向死端口、不连电脑操作助手;精简启动的开关在子进程那侧(sandboxChild.ts)。
 *
 * 控制通道:父进程开一个本机 socket(unix socket / Windows 命名管道),子进程启动后带一次性令牌连上来,
 * 之后按行收发 JSON —— 父 → 子是请求(status / screenshot / command / reload / show / quit),子 → 父是事件(用户在沙箱窗口里点的
 * 报告问题 / 安装 / 重置)。不开远程调试端口:那个端口本机任何进程都能连。
 *
 * ⚠️ 本模块不 import electron(单测直跑);窗口、对话框、IPC 都在 main.ts 接线。
 * ⚠️ 同一时刻只有一个沙箱:起另一个插件先停前一个。
 *
 * 被测的是插件拓展(manifest `extends`,2026-12-05 起)时多两件:把用户那份 Forsion 里装着的原插件(只拷包,不带它的数据)拷进
 * 沙箱的插件文件夹,沙箱自己的「插件拓展」开关打开(只在这时写;被测的是普通插件时配置和以前逐项相同)。拓展在里面跟着原插件起停。
 * 适配拓展(`extends` 写两项,12-09 起)两个原插件都拷进来;状态的 addon 仍是第一个,addons 报全部。单原插件的拓展逐字节同以前。
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { effectivePluginId } from '../shared/products'
import { declaresExtends, sanitizeRequiresPlugins } from '../shared/amadeus/ipc'
import type { AddonFeatures } from './pluginAddonsFlag'
import { SANDBOX_ADDON_INSTALL_OFF } from './sandboxAddonInstall'
import { sanitizeNetworkPatterns } from '../shared/pluginNetwork'
import { parseSandboxCommandValue, parseSandboxStatus, type SandboxAddon, type SandboxInstalled, type SandboxStatus } from '../../tangu-agent/src/contracts/pluginSandbox'
import { ADDON_SAMPLE_LIMITS, parseAddonSamples, runAddonSampleCases, sanitizeAddonSamplesPath, type AddonSampleStepAnswer } from '../shared/addonSamples'
import { defineMainMessages } from './mainI18n'
import { DEFAULT_APPEARANCE } from '../shared/startupAppearance'
import { DeepReason, deepFailure } from '../shared/addonDeep'
import type { DeepTrialRunner } from '../shared/addonDeepSource'
import type { DeepTrialReport } from './addonDeepTrial'

/** 「安装到我的 Forsion」确认框(main.ts 弹)。 */
export const PLUGIN_SANDBOX_MESSAGES = defineMainMessages({
  'main.pluginSandbox.zipWarning': {
    zh: '请只安装来源可信的 ZIP。这个插件未经商店审核，能访问你的智库。捆绑的引擎代码可以读写本机文件并联网。',
    en: 'Only install a ZIP you trust. This plugin has not been reviewed by the Store and can access your vault. Bundled engine code can read and write local files and access the network.',
  },
  'main.pluginSandbox.zipFile': { zh: '本地文件：{file}', en: 'Local file: {file}' },
  'main.pluginSandbox.zipEngines': { zh: '引擎插件：{ids}', en: 'Engine plugins: {ids}' },
  'main.pluginSandbox.zipReload': { zh: '已安装相同的「{id}」{version}。重新加载它？', en: 'The same copy of “{id}” {version} is installed. Reload it?' },
  'main.pluginSandbox.reload': { zh: '重新加载', en: 'Reload' },
  'main.pluginSandbox.installTitle': { zh: '安装插件', en: 'Install plugin' },
  'main.pluginSandbox.installMessage': { zh: '把「{name}」{version} 安装到你的 Forsion？', en: 'Install "{name}" {version} in your Forsion?' },
  'main.pluginSandbox.installDetail': {
    zh: '会从 {dir} 复制一份到你的插件文件夹。装好后它拿到 manifest.json 里声明的权限，能访问你的智库。',
    en: 'A copy of {dir} goes into your plugins folder. Once installed it gets the permissions declared in its manifest.json and can access your vault.',
  },
  'main.pluginSandbox.installNetwork': { zh: '会访问：{domains}', en: 'Accesses: {domains}' },
  'main.pluginSandbox.installAddon': {
    // 最后一句(装上的代价)的正本在 tangu-agent/src/contracts/addonInstallCopy.ts;主进程字典要能静态取值,这里只能照抄(pluginSandbox.test.ts 核对)
    zh: '这是一个拓展，带着给 Tangu 的工具或技能：装好后它们进 Tangu，引擎里的代码能读写本机文件、联网。这个拓展在 Forsion 中加载着的开发副本会撤下，由装好的这份接替。装好的拓展不算本机做的：它的界面那一半读不到原插件另存的数据，要读得由它带的工具去读。',
    en: 'This is an add-on that brings tools or skills for Tangu. Once installed they go into Tangu, and the engine code can read and write local files and access the network. Its development copy loaded in Forsion is taken down and the installed copy takes over. An installed add-on does not count as made on this device: its UI half cannot read the saved data of the plugin it extends; reading that data is left to the tool it brings.',
  },
  'main.pluginSandbox.install': { zh: '安装', en: 'Install' },
  'main.pluginSandbox.updateMessage': { zh: '用沙箱里这份更新你 Forsion 里的「{name}」？', en: 'Update "{name}" in your Forsion with the sandbox copy?' },
  'main.pluginSandbox.update': { zh: '更新', en: 'Update' },
  'main.pluginSandbox.reinstallMessage': { zh: '你的 Forsion 里已经是这一份「{name}」{version}。再装一遍，覆盖装好的那份？', en: 'Your Forsion already has this copy of "{name}" {version}. Install it again over the installed one?' },
  'main.pluginSandbox.reinstall': { zh: '重新安装', en: 'Install again' },
  'main.pluginSandbox.cancel': { zh: '取消', en: 'Cancel' },
  'main.pluginSandbox.windowTitle': { zh: 'Forsion 沙箱 · {name}', en: 'Forsion sandbox · {name}' },
})

/** 带给沙箱首屏的界面状态:语言 + 父进程渲染层的主题那几把 localStorage 键(子进程只收 forsion_theme* / forsion_glass*)。 */
export interface PluginSandboxUiSeed { locale: 'zh' | 'en'; storage: Record<string, string> }

/** network:manifest `network` 里认得出的主机名模式(装好后 ctx.net 只许访问这些);没声明就没有这一项。
 *  extendsId:被测的是拓展时,原插件的包名(manifest `extends` 的 id;适配拓展 = 第一个);普通插件没有这一项。
 *  extendsIds:被测的是拓展时,全部原插件的包名(按 extends 的顺序,最多两个;12-09 适配拓展起),第一项 = extendsId;普通插件没有这一项。 */
export interface SandboxManifest { pluginId: string; name: string; version: string; network?: string[]; extendsId?: string; extendsIds?: string[] }

const PKG_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
/** manifest `extends` → 原插件的包名:字符串、`{ id }`、数组取第一项(第 1 期只放开一个原插件);写坏的 / 没写 = ''。 */
export function sandboxExtendsId(m: { extends?: unknown } | null | undefined): string {
  const e = m?.extends
  const first = Array.isArray(e) ? e[0] : e
  const id = typeof first === 'string' ? first : first && typeof first === 'object' ? (first as { id?: unknown }).id : undefined
  return typeof id === 'string' && PKG_ID.test(id.trim()) ? id.trim() : ''
}

/** 拓展最多叠几个原插件(同 shared/amadeus/ipc.ts ADDON_MAX_BASES)。 */
const SANDBOX_MAX_BASES = 2
/** manifest `extends` → 全部原插件的包名(12-09 适配拓展起),按 extends 的顺序、最多两个。第一项就是 sandboxExtendsId:
 *  它写坏了 = [](当不是拓展,和 sandboxExtendsId 一致,宿主也拒这种清单);后面写坏的 / 重复的 / 点名自己的跳过。 */
export function sandboxExtendsIds(m: { id?: unknown; extends?: unknown } | null | undefined): string[] {
  const first = sandboxExtendsId(m)
  if (!first) return []
  const out = [first]
  const e = m?.extends
  for (const x of Array.isArray(e) ? e.slice(1) : []) {
    if (out.length >= SANDBOX_MAX_BASES) break
    const raw = typeof x === 'string' ? x : x && typeof x === 'object' && !Array.isArray(x) ? (x as { id?: unknown }).id : undefined
    const id = typeof raw === 'string' && PKG_ID.test(raw.trim()) ? raw.trim() : ''
    if (id && !out.includes(id) && id !== m?.id) out.push(id)
  }
  return out
}

/** 样例实例(samples/)起子进程时写进 FORSION_SANDBOX_INFO 的 samples 段(12-09):baseData = 被测拓展能不能读原插件另存的数据
 *  (适配拓展 = 第一个原插件);baseDataBy = 适配拓展按原插件包名逐个的结论(单原插件没有这一项,段和以前逐字节相同)。 */
export interface SandboxSamplesGrant { baseData: boolean; baseDataBy?: Record<string, boolean> }

/** 给模型 / 卡片的失败:code 走 clientAck 的结果码字符集。 */
export interface SandboxResult { ok: boolean; code?: string; error?: string; text?: string; image?: string }

export class SandboxError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** 读插件项目的清单(只认 manifest.json;id 规则与宿主装载同一条)。 */
export async function readSandboxManifest(dir: string): Promise<SandboxManifest> {
  if (!isAbsolute(dir)) throw new SandboxError('invalid_args', 'the plugin folder must be an absolute path')
  const st = await stat(dir).catch(() => null)
  if (!st?.isDirectory()) throw new SandboxError('invalid_args', `no such folder: ${dir}`)
  let m: Record<string, unknown>
  try {
    m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  } catch (e) {
    throw new SandboxError('invalid_args', `${dir} has no readable manifest.json (${e instanceof Error ? e.message : String(e)}), so it is not a Forsion plugin`)
  }
  const pluginId = effectivePluginId(dir.split(sep).filter(Boolean).pop() || '', m?.id)
  if (!pluginId || pluginId.startsWith('market-')) throw new SandboxError('invalid_args', 'manifest.json needs an "id" in kebab-case (a-z, 0-9, -)')
  const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const { patterns: network } = sanitizeNetworkPatterns(m.network)
  const extendsId = sandboxExtendsId(m)
  const extendsIds = sandboxExtendsIds(m)
  return { pluginId, name: str(m.name, 120) || pluginId, version: str(m.version, 40), ...(network.length ? { network } : {}), ...(extendsId ? { extendsId } : {}), ...(extendsIds.length ? { extendsIds } : {}) }
}

/** 两种槽位各占一个父目录:开发沙箱在 sandbox/<插件 id>,演示舞台在 stages/<插件 id>(分开放:id 以 stage- 开头的插件不会撞上舞台)。 */
/** 槽位的父目录:sandbox = 开发沙箱(Agent / 用户);stages = 演示舞台;samples = 宿主跑拓展样例(第 2 期第 4 步,12-09,各自一个实例,互不顶掉)。 */
export type SandboxBase = 'sandbox' | 'stages' | 'samples'

/** 拓展包里样例文件的内容(manifest `samples` 指的那个;12-09 起)。不是拓展 / 没写 / 路径不合规 / 不在包里 / 是链接 / 太大 → 抛错(说清哪样)。 */
export async function readSamplesFile(dir: string): Promise<string> {
  let m: Record<string, unknown>
  try { m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown> } catch { throw new Error('manifest.json can\'t be read') }
  if (!m || typeof m !== 'object' || m.extends == null || m.apiVersion !== 2) throw new Error('only an add-on package (apiVersion 2 with "extends") can carry samples')
  if (m.samples === undefined) throw new Error('this add-on has no samples (manifest "samples" is not set)')
  const rel = sanitizeAddonSamplesPath(m.samples)
  if (!rel) throw new Error('manifest "samples" must be a relative path to a .json file inside the package, like "samples.json"')
  const file = join(dir, ...rel.split('/'))
  const st = await lstat(file).catch(() => null)
  if (!st || !st.isFile()) throw new Error(`the samples file "${rel}" is missing (or is a link)`)
  if (st.size > ADDON_SAMPLE_LIMITS.fileBytes) throw new Error(`the samples file is larger than ${ADDON_SAMPLE_LIMITS.fileBytes / 1024} KB`)
  const real = await realpath(file), root = await realpath(dir)
  if (!real.startsWith(root + sep)) throw new Error('the samples file must be inside the package')
  // 按打开的那一个读、最多读上限 + 1 字节(Codex 12-09:查完大小到读之间被换成大文件 / 链接,不能绕过上限)
  const fh = await open(real, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)).catch(() => null)
  if (!fh) throw new Error(`the samples file "${rel}" is missing (or is a link)`)
  try {
    if (!(await fh.stat()).isFile()) throw new Error(`the samples file "${rel}" is missing (or is a link)`)
    const buf = Buffer.alloc(ADDON_SAMPLE_LIMITS.fileBytes + 1)
    let n = 0
    while (n < buf.length) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n > ADDON_SAMPLE_LIMITS.fileBytes) throw new Error(`the samples file is larger than ${ADDON_SAMPLE_LIMITS.fileBytes / 1024} KB`)
    return buf.subarray(0, n).toString('utf8')
  } finally {
    await fh.close().catch(() => {})
  }
}

export function sandboxPaths(forsionHome: string, pluginId: string, base: SandboxBase = 'sandbox') {
  const root = join(forsionHome, base, pluginId)
  return { root, userData: join(root, 'userdata'), home: join(root, 'home'), workspace: join(root, 'workspace'), vault: join(root, 'vault') }
}

/** 控制通道地址。macOS 的 unix socket 路径上限 104 字节:放 tmpdir,别放在可能很深的数据目录里。 */
export function sandboxSockPath(platform: NodeJS.Platform, pid: number, rand: string): string {
  return platform === 'win32' ? `\\\\.\\pipe\\forsion-sbx-${pid}-${rand}` : join(tmpdir(), `forsion-sbx-${pid}-${rand}.sock`)
}

/** 子进程的环境:父进程自己的 TANGU_HOME(dev 会被 bindDevTanguHome 设上)等一律换成沙箱的。 */
export function sandboxEnv(base: NodeJS.ProcessEnv, p: ReturnType<typeof sandboxPaths>, extra: { dir: string; sock: string; token: string; info: string; backendUrl?: string }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) if (!/^(TANGU_HOME|FORSION_WORKSPACE_DIR|FORSION_SANDBOX.*|PI_CU_SOCKET_PATH|TANGU_BACKEND_URL)$/.test(k)) env[k] = v
  return {
    ...env,
    FORSION_SANDBOX: '1',
    FORSION_SANDBOX_PLUGIN: extra.dir,
    FORSION_SANDBOX_SOCK: extra.sock,
    FORSION_SANDBOX_TOKEN: extra.token,
    FORSION_SANDBOX_INFO: extra.info,
    TANGU_HOME: p.home,
    FORSION_WORKSPACE_DIR: p.workspace,
    // 引擎指向死端口:沙箱不起、不连任何引擎(界面照常,Tangu 那几页显示连不上)。
    // 舞台选了脚本回放(engine: 'scripted')时指向父进程起的回放服务(stageEngine.ts),只在本机回环上
    TANGU_BACKEND_URL: extra.backendUrl ?? 'http://127.0.0.1:1',
    // 电脑操作助手的 socket 指到不存在的地方:沙箱绝不连上用户那份助手
    PI_CU_SOCKET_PATH: join(p.root, 'no-computer-use.sock'),
    // 子进程的窗口一律 showInactive:不抢用户前台(用户从卡片 / Coding Studio 点「打开沙箱窗口」才叫到前面)
    TANGU_HARNESS_QUIET: '1',
  }
}

/** 沙箱子进程只播种被测插件 requiresPlugins 点名的内置包;清单读不出就一个也不要(沙箱会把它报成拒载)。
 *  拓展的原插件(`extends`)也算点名:原插件是随包的内置插件时照样播种;不是内置的,由父进程从用户那份拷进来(copySandboxBase)。 */
export async function sandboxRequiredPlugins(dir: string): Promise<Set<string>> {
  const m = await readRequiresManifest(dir)
  const out = new Set(requiresOf(m))
  // 适配拓展(12-09):两个原插件都算点名
  for (const base of sandboxExtendsIds(m)) out.add(base)
  return out
}

type RequiresManifest = { id?: unknown; version?: unknown; requiresPlugins?: unknown; extends?: unknown } | null
/** 清单读不出 / 写坏 = 空对象(调用方当「什么都没点名」)。 */
async function readRequiresManifest(dir: string): Promise<RequiresManifest> {
  try { return JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as RequiresManifest } catch { return {} }
}
/** requiresPlugins 点名的包名,口径同 sanitizeRequiresPlugins(点名自己的去掉、写坏的不认)。 */
const requiresOf = (m: RequiresManifest): string[] =>
  (sanitizeRequiresPlugins(m?.requiresPlugins, typeof m?.id === 'string' ? m.id : undefined) ?? []).map((d) => d.id)

/** 原插件自己 requiresPlugins 点名的(12-06 第 7 步):拓展的沙箱里原插件要跑起来,它依赖的随包内置包也得播种。
 *  baseDir = 原插件的包目录(父进程:用户那份,findSandboxBase;子进程:拷进沙箱的那份,sandboxCopiedBase)。读不出 = 空。 */
export async function sandboxBaseRequires(baseDir: string): Promise<string[]> {
  return requiresOf(await readRequiresManifest(baseDir))
}

/**
 * start 判重起的键(12-06 Codex 评审第 5 条):被测插件点名的(含 extends 的原插件)、extends、原插件那一段 ——
 * 原插件的目录名、版本、它自己点名的依赖(每项带 minVersion,按 id 排好)单独成一段,不再并进被测插件点名的集合:
 * 拓展已经点名了日历、原插件后来也点名日历,并集不变,但沙箱里那份原插件的清单是旧的;只改 minVersion 也一样。
 * base:父进程 start 给用户那份(findSandboxBase),spawnChild 给拷进沙箱的那份(拷完、起子进程之前读)—— 两边同一个函数。
 * 用 JSON 编:版本号是自由文本,不拿分隔符拼。原插件清单读不出来 = 版本空、依赖空(口径同 sandboxBaseRequires)。
 */
export async function sandboxNeedsKey(dir: string, extendsId: string | undefined, base: { dir: string; folder: string } | null,
  second?: { id: string; base: { dir: string; folder: string } | null }): Promise<string> {
  const own = [...await sandboxRequiredPlugins(dir)].sort()
  const basePart = async (b: { dir: string; folder: string } | null): Promise<unknown> => {
    if (!b) return null
    const m = await readRequiresManifest(b.dir)
    const version = typeof m?.version === 'string' ? m.version.trim().slice(0, 40) : ''
    const deps = (sanitizeRequiresPlugins(m?.requiresPlugins, typeof m?.id === 'string' ? m.id : undefined) ?? [])
      .map((d) => [d.id, d.minVersion ?? ''])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return [b.folder, version, deps]
  }
  // 适配拓展(12-09):第二个原插件(extends[1])再多一段 [包名, 它那一段];单原插件的键和以前逐字节相同(没有这一段)。
  // 两边(start 按用户那份、spawnChild 按拷进去的那份)都按 extends 的下标对齐,没找到的那一位 = null,不跳过
  return JSON.stringify([own, extendsId ?? '', await basePart(base), ...(second ? [[second.id, await basePart(second.base)]] : [])])
}

/** 子进程这侧:父进程拷进沙箱的那份原插件(<沙箱根>/addon-base.json 记的目录名,在 <沙箱 home>/plugins/ 下)。
 *  sandboxHome = 沙箱子进程的 forsionHomeDir()(= <沙箱根>/home)。没有标记 / 标记坏了 / 目录名不安全 = null。只读,不删不写。 */
export async function sandboxCopiedBase(sandboxHome: string): Promise<string | null> {
  if (!sandboxHome || !isAbsolute(sandboxHome)) return null
  let mark: { folder?: unknown } | null = null
  try { mark = JSON.parse(await readFile(join(dirname(sandboxHome), BASE_MARK), 'utf8')) as { folder?: unknown } | null } catch { return null }
  return mark && typeof mark.folder === 'string' && safeFolder(mark.folder) ? join(sandboxHome, 'plugins', mark.folder) : null
}

/** 标记里记的全部目录名(12-09 起 `folders`;只有 `folder` 的旧标记 = 那一个)。每一项都过 safeFolder,去重;坏的跳过。 */
function markFolders(mark: unknown): string[] {
  const r = mark && typeof mark === 'object' && !Array.isArray(mark) ? (mark as { folder?: unknown; folders?: unknown }) : null
  if (!r) return []
  const out: string[] = []
  for (const f of [r.folder, ...(Array.isArray(r.folders) ? r.folders.slice(0, 8) : [])]) {
    if (typeof f === 'string' && safeFolder(f) && !out.includes(f)) out.push(f)
  }
  return out
}

/** 子进程这侧:父进程拷进沙箱的全部原插件(适配拓展两个,12-09 起;标记的 `folders`,旧标记只有 `folder`)。第一项 = sandboxCopiedBase。
 *  没有标记 / 标记坏了 / 目录名不安全的跳过。只读,不删不写。 */
export async function sandboxCopiedBases(sandboxHome: string): Promise<string[]> {
  if (!sandboxHome || !isAbsolute(sandboxHome)) return []
  let mark: unknown = null
  try { mark = JSON.parse(await readFile(join(dirname(sandboxHome), BASE_MARK), 'utf8')) } catch { return [] }
  return markFolders(mark).map((f) => join(sandboxHome, 'plugins', f))
}

/** 这个插件文件夹装的是不是包名为 packageId 的插件(认法同 findSandboxBase:商店目录按清单 id,普通目录按生效 id)。 */
function folderIsPackage(folder: string, m: Record<string, unknown> | null, packageId: string): boolean {
  if (!m || typeof m !== 'object') return false
  return MARKET_DIR.test(folder) ? m.id === packageId : effectivePluginId(folder, m.id) === packageId
}

/**
 * 沙箱子进程启动时播种哪些随包内置包(main.ts 调):被测插件点名的(sandboxRequiredPlugins),被测的是拓展时再加上
 * 原插件自己 requiresPlugins 点名的(12-06 第 7 步:以前漏了,原插件依赖的内置包在沙箱里不在)。
 * 读的是沙箱里那份(父进程刚按用户那份拷进来),不是用户那份。被测的是普通插件 = 和 sandboxRequiredPlugins 相同,标记不看、seedBase 不调。
 *
 * seedBase(Codex 12-06 第 6 条):原插件本身是随包内置包时,播种器可能把拷进来的那份换成随包那份(随包版本更新 / 已装那份验签不过;
 * 沙箱子进程不是整机主人,内置包的 npm 更新检查一个都不跑,沙箱 home 里没有 .pending)—— 那时该读的是换上去的那份;用户那份没有这个
 * 原插件(没拷)时沙箱里也是随包那份。main.ts 给的 seedBase = builtinPlugins.seedOneBundle(就是 seedBuiltinBundles 只播这一个,规则一条不改),
 * 回胜出那份的目录;不是内置包 = null,读拷进来的那份。播种出错同样退回拷进来的那份。
 */
export async function sandboxSeedPlugins(dir: string, sandboxHome: string, opts: { seedBase?: (baseId: string) => Promise<string | null> } = {}): Promise<Set<string>> {
  const out = await sandboxRequiredPlugins(dir)
  const baseIds = sandboxExtendsIds(await readRequiresManifest(dir))
  if (!baseIds.length) return out
  if (baseIds.length === 1) {
    const seeded = opts.seedBase ? await opts.seedBase(baseIds[0]).catch(() => null) : null
    const base = seeded ?? await sandboxCopiedBase(sandboxHome)
    if (base) for (const id of await sandboxBaseRequires(base)) out.add(id)
    return out
  }
  // 适配拓展(12-09):每个原插件各自 seedBase,不是内置包就读拷进来的那份 —— 标记只记目录名、不记包名(没找到的那个不占位),
  // 所以按清单认是哪一份(认法同 findSandboxBase),不按下标配对
  const copied: Array<{ dir: string; m: Record<string, unknown> | null }> = []
  for (const d of await sandboxCopiedBases(sandboxHome)) copied.push({ dir: d, m: await readRequiresManifest(d) as Record<string, unknown> | null })
  for (const baseId of baseIds) {
    const seeded = opts.seedBase ? await opts.seedBase(baseId).catch(() => null) : null
    const base = seeded ?? copied.find((c) => folderIsPackage(basename(c.dir), c.m, baseId))?.dir ?? null
    if (base) for (const id of await sandboxBaseRequires(base)) out.add(id)
  }
  return out
}

/** 用户那份 Forsion 里装着的原插件(拓展的 `extends.id` = 原插件的包名),认法和宿主一样(shared/pluginAliases):
 *  正好一个商店目录 market-<uuid> 的清单 id 是它 → 就是那个(它顶掉同包名的普通目录);两个以上商店目录都声明它 → 认不准,
 *  只在有生效 id 正好是它的普通目录时用那个,否则当没装;没有商店目录 → 普通目录。软链目录不认(装载器也不认)。
 *  原插件自己又是拓展(清单带 extends)→ 当没装:装载器不收拓展的拓展。找不到 = null。 */
export async function findSandboxBase(forsionHome: string, packageId: string): Promise<{ dir: string; folder: string; version: string } | null> {
  if (!PKG_ID.test(packageId)) return null
  const root = join(forsionHome, 'plugins')
  let plain: { dir: string; folder: string; version: string } | null = null
  const store: { dir: string; folder: string; version: string }[] = []
  for (const e of (await readdir(root, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || !safeFolder(e.name) || INSTALL_TEMP.test(e.name)) continue
    const dir = join(root, e.name)
    let m: Record<string, unknown> | null = null
    try { m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown> } catch { continue }
    if (!m || typeof m !== 'object' || m.extends != null) continue
    const version = typeof m.version === 'string' ? m.version.trim().slice(0, 40) : ''
    if (MARKET_DIR.test(e.name)) { if (m.id === packageId) store.push({ dir, folder: e.name, version }) }
    else if (!plain && effectivePluginId(e.name, m.id) === packageId) plain = { dir, folder: e.name, version }
  }
  const pick = store.length === 1 ? store[0] : plain
  return pick ? { ...pick, dir: await realpath(pick.dir) } : null
}

/** 能当插件文件夹名、也能安全拼进 <沙箱>/home/plugins/ 的名字(删和拷用同一条):不含路径分隔、不是 . / ..、不以点开头。 */
const safeFolder = (name: string): boolean => !!name && name.length <= 200 && !name.startsWith('.') && !/[\\/\0]/.test(name)

/** 父进程拷进沙箱插件文件夹的那份原插件,记在 <沙箱根>/addon-base.json:下次起沙箱先删掉它再按需重拷(原插件换了版本 / 拓展换了原插件)。 */
const BASE_MARK = 'addon-base.json'

/**
 * 拓展的原插件拷进沙箱(<沙箱根>/home/plugins/<目录名>,保留 market-<uuid> 身份,不带它的数据:数据在用户那份的 plugins-data / storage 里)。
 * 先删上一次拷进来的那份。被测的不是拓展 / 用户那份没装原插件:只删不拷。copy 由调用方给(pluginStage.copyPluginPackage:里面的软链不跟)。
 */
export async function copySandboxBase(forsionHome: string, paths: ReturnType<typeof sandboxPaths>, extendsId: string | undefined,
  copy: (src: { dir: string; folder: string }, pluginsDir: string) => Promise<void>): Promise<SandboxAddon | null> {
  return (await copySandboxBases(forsionHome, paths, extendsId ? [extendsId] : [], copy))[0] ?? null
}

/**
 * 拓展的全部原插件拷进沙箱(适配拓展两个,12-09 起;单原插件 = copySandboxBase)。回的一项对一个原插件、按 extendsIds 的顺序
 * (用户那份没装的那项 found = false,别的照拷);不是拓展 = []。
 * 标记写 `{ folder: <第一个拷进来的>, folders: [拷进来的全部] }`;下次起先删掉旧标记里 folder 和 folders 记的全部目录(只有 folder 的旧标记照认)。
 */
export async function copySandboxBases(forsionHome: string, paths: ReturnType<typeof sandboxPaths>, extendsIds: readonly string[],
  copy: (src: { dir: string; folder: string }, pluginsDir: string) => Promise<void>): Promise<SandboxAddon[]> {
  const plugins = join(paths.home, 'plugins')
  await mkdir(plugins, { recursive: true })
  const markFile = join(paths.root, BASE_MARK)
  // 标记坏了(断电写了一半)不挡沙箱起来:当没有,删掉它(Codex 12-05:原先 JSON.parse 抛错连普通插件都起不来)
  let prev: unknown = null
  try { prev = JSON.parse(await readFile(markFile, 'utf8')) } catch { prev = null }
  for (const f of markFolders(prev)) await rm(join(plugins, f), { recursive: true, force: true })
  await rm(markFile, { force: true })
  if (!extendsIds.length) return []
  const found: Array<{ dir: string; folder: string; version: string } | null> = []
  for (const id of extendsIds) found.push(await findSandboxBase(forsionHome, id))
  const folders = [...new Set(found.flatMap((f) => (f ? [f.folder] : [])))]
  // 先记再拷:拷到一半失败,下次起照样认得出、删得掉
  if (folders.length) await writeFile(markFile, JSON.stringify({ folder: folders[0], folders }))
  for (const folder of folders) {
    const f = found.find((x) => x?.folder === folder)!
    await rm(join(plugins, f.folder), { recursive: true, force: true })
    await copy(f, plugins)
  }
  return extendsIds.map((id, i) => {
    const f = found[i]
    return f ? { base: id, found: true, folder: f.folder, version: f.version, hostSwitch: null } : { base: id, found: false, folder: '', version: '', hostSwitch: null }
  })
}

/** 删沙箱目录前的最后一道:只删 <forsionHome>/sandbox/<合法 id>(舞台:stages/<合法 id>)。 */
export function isSandboxRoot(forsionHome: string, p: string, folder: SandboxBase = 'sandbox'): boolean {
  const base = normalize(join(forsionHome, folder)) + sep
  const n = normalize(p)
  return n.startsWith(base) && /^[a-z0-9][a-z0-9-]{0,63}$/.test(n.slice(base.length))
}

/** 删 / 写沙箱目录前再按真实路径核一遍:<forsionHome> 自己是软链没关系(dev 的 ~/.forsion-dev 就是),sandbox/<id> 和下面那几层不能是。 */
export async function insideSandbox(forsionHome: string, p: ReturnType<typeof sandboxPaths>, dirs: string[] = [], folder: SandboxBase = 'sandbox'): Promise<boolean> {
  if (!isSandboxRoot(forsionHome, p.root, folder)) return false
  const base = await realpath(join(forsionHome, folder)).catch(() => null)
  // 父目录本身也不能是软链(Codex 11-20:stages 若被链到 plugins,清空舞台就成了删真插件目录):它的真实路径必须正好是 <home 的真实路径>/<folder>
  const homeReal = await realpath(forsionHome).catch(() => null)
  if (!base || !homeReal || base !== join(homeReal, folder)) return false
  const root = join(base, basename(p.root))
  for (const d of [p.root, ...dirs]) if ((await realpath(d).catch(() => null)) !== join(root, relative(p.root, d))) return false
  return true
}

/** 「安装到我的 Forsion」不拷的东西。 */
export const INSTALL_SKIP = /(^|[\\/])(node_modules|\.git|\.forsion|\.DS_Store)([\\/]|$)/

/** 比对上限:超了就不比(unknown,按钮照旧能装),免得带大素材的插件每次重载都去读几百兆。 */
const DIGEST_MAX_FILES = 4000
const DIGEST_MAX_BYTES = 256 * 1024 * 1024

/** 插件目录的逐文件摘要(相对路径 → sha256),范围和「安装」拷的一样:按真实目录走、软链跟进去、跳过 INSTALL_SKIP。超上限 / 读不了 = null。 */
export async function pluginDigest(dir: string, limits = { files: DIGEST_MAX_FILES, bytes: DIGEST_MAX_BYTES }): Promise<Map<string, string> | null> {
  const root = await realpath(dir).catch(() => null)
  if (!root) return null
  const out = new Map<string, string>()
  let bytes = 0
  // 读不了的目录 / 文件 = 比不了(null),不当没有;同一个目录被软链两处 cp 会拷两份,这里也各算一份,只有绕回祖先才停
  const walk = async (abs: string, rel: string, up: ReadonlySet<string>): Promise<boolean> => {
    const real = await realpath(abs).catch(() => null)
    if (!real) return false
    if (up.has(real)) return true
    const chain = new Set(up).add(real)
    const names = await readdir(abs).catch(() => null)
    if (!names) return false
    for (const name of names.sort()) {
      const r = rel ? `${rel}/${name}` : name
      if (INSTALL_SKIP.test(`/${r}`)) continue
      const p = join(abs, name)
      const st = await stat(p).catch(() => null)
      if (!st) return false
      if (st.isDirectory()) { if (!(await walk(p, r, chain))) return false; continue }
      if (!st.isFile()) continue
      bytes += st.size
      if (out.size >= limits.files || bytes > limits.bytes) return false
      const data = await readFile(p).catch(() => null)
      if (!data) return false
      out.set(r, createHash('sha256').update(data).digest('hex'))
    }
    return true
  }
  return (await walk(root, '', new Set())) ? out : null
}

/** 安装换目录时的临时目录。新的以点开头(装载器跳过点目录);老版本留下的 <id>.installing- / .old- 也不算另装了一份。 */
const INSTALL_TEMP = /\.(installing|old)-[0-9a-f]+$/
const MARKET_DIR = /^market-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * 用户那份 Forsion 里这个插件装没装、装的是不是沙箱里这一份(契约 SandboxInstalled)。同一个 id 以别的目录名装着(商店的
 * market-… / install_slug)= store,和 install 的拒绝条件一致。比不了(太大 / 读不了)= unknown。
 */
export async function sandboxInstalledState(forsionHome: string, dir: string, pluginId: string, limits?: { files: number; bytes: number }): Promise<SandboxInstalled> {
  const root = join(forsionHome, 'plugins')
  const blank = { version: '', changed: 0, folder: '' }
  // 读不到 = null;读到了解析不了 = id 未知(.then 的第二个参数接不住 JSON.parse 抛的错,所以 parse 自己兜)
  const manifestOf = (d: string): Promise<{ id: unknown; version: string } | null> => readFile(join(d, 'manifest.json'), 'utf8').then((t) => {
    let m: Record<string, unknown> | null = null
    try { m = JSON.parse(t) as Record<string, unknown> | null } catch { /* 写坏了 */ }
    return { id: m?.id, version: typeof m?.version === 'string' ? m.version.trim().slice(0, 40) : '' }
  }, () => null)
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name === pluginId || e.name.startsWith('.') || INSTALL_TEMP.test(e.name)) continue
    const m = await manifestOf(join(root, e.name))
    if (!m) continue
    // 普通目录(install_slug)按 manifest id 跑;商店的 market-<uuid> 按目录名跑,但装载器会拿它顶掉同 manifest id 的普通目录
    // (supersededPlainInstalls)—— 装进 plugins/<id> 的这份就不会被装载,所以也算另装着一份
    if (effectivePluginId(e.name, m.id) === pluginId || (MARKET_DIR.test(e.name) && m.id === pluginId)) return { ...blank, state: 'store', version: m.version, folder: e.name }
  }
  const dest = join(root, pluginId)
  const there = await lstat(dest).then(() => true, () => false)
  if (!there) return { ...blank, state: 'none' }
  // 目录在、清单读不了 / 写坏了:仍是「装着一份(坏的)」,按逐文件比对算,好让「更新」把它修好
  const mine = (await manifestOf(dest)) ?? { id: undefined, version: '' }
  const [a, b] = await Promise.all([pluginDigest(dir, limits), pluginDigest(dest, limits)])
  if (!a || !b) return { ...blank, state: 'unknown', version: mine.version }
  let changed = 0
  for (const [k, h] of a) if (b.get(k) !== h) changed++
  for (const k of b.keys()) if (!a.has(k)) changed++
  return { ...blank, state: changed ? 'older' : 'same', version: mine.version, changed }
}

/** 安装的结果。code:no_sandbox 没在跑 / changed 确认期间沙箱换了插件 / store 同一个插件以别的目录名装着 / same 装的就是这一份(要 force 才重装)/ error 其余。 */
export interface SandboxInstallResult {
  ok: boolean; pluginId?: string; code?: 'no_sandbox' | 'changed' | 'store' | 'same' | 'addon' | 'error'; error?: string; installed?: SandboxInstalled | null; cancelled?: boolean
  /** 装进去的是拓展(12-18 起,带工具 / 技能、开关开着才装得进去):宿主装完要撤下它的开发副本、让引擎重扫。 */
  addon?: boolean
  /** 拓展装上了,但它的开发副本没撤下来(授权名单读不出):开发副本照旧遮住安装版,引擎那一半不会点名。 */
  devCopyKept?: boolean
}

export interface SandboxDeps {
  focusWindow?(hwnd: number, pid: number): Promise<boolean>
  forsionHome(): string
  spawn(args: string[], env: NodeJS.ProcessEnv): ChildProcess
  /** dev = [app 路径];打包态 = []。 */
  appArgs: string[]
  platform: NodeJS.Platform
  pid: number
  ui(): PluginSandboxUiSeed
  onChange(state: SandboxPublicState): void
  /** 用户在沙箱窗口里点的:报告问题 / 安装 / 重置;系统投错给沙箱的链接 / 文件(forward)。 */
  onChildEvent(ev: SandboxChildEvent): void
  log(msg: string): void
  /** 闲置多久自动停(缺省 15 分钟;测试注入)。 */
  idleMs?: number
  /** 闲置检查的间隔(缺省 1 分钟,单测调小)。自停前提前一个间隔在沙箱窗口里提示。 */
  idleTickMs?: number
  /** Parent deadline for one disposable deep sample, independent of renderer timers. */
  deepTrialTimeoutMs?: number
  /** 槽位的父目录(缺省 sandbox = 开发沙箱;演示舞台另起一个实例,用 stages)。 */
  base?: SandboxBase
  /** 用户这份 Forsion 的「插件拓展」开关(启动快照,pluginAddonsFlag.ts):被测的是拓展时报给 agent。没给 = 不知道。 */
  addonsEnabled?(): boolean
  /** 拓展的原插件拷进沙箱用的(缺省 pluginStage.copyPluginPackage;单测注入)。 */
  copyPackage?(src: { dir: string; folder: string }, pluginsDir: string): Promise<void>
  /** 用户这份 Forsion 的「拓展的工具和技能」开关(启动快照,pluginAddonEngineEnabled):开着时带工具 / 技能的拓展可以在沙箱里跑、
   *  可以「安装到我的 Forsion」(状态 addonInstall)。没给 = 关,和以前一样。 */
  addonEngineEnabled?(): boolean
  addonFeatures?(): Partial<AddonFeatures>
  /** 安装时对拓展的那道闸(sandboxAddonInstall.ts;main.ts 接上开关和 app 版本)。没给 = 拓展一律不装。 */
  addonInstallGate?: {
    /** selfId = 要装进去的那个身份(判拷到旁边的临时目录时,目录名不是它)。 */
    source(dir: string, selfId?: string): Promise<{ ok: true; addon: boolean } | { ok: false; error: string }>
    target(dest: string): Promise<{ ok: true; addon: boolean } | { ok: false; error: string }>
  }
}

export function sandboxAddonConfig(addon: boolean, deps: Pick<SandboxDeps, 'addonFeatures' | 'addonEngineEnabled'>) {
  if (!addon) return {}
  let engine = false
  try { engine = deps.addonEngineEnabled?.() === true } catch { /* Unavailable on this host. */ }
  let features: Partial<AddonFeatures> = {}
  try { features = deps.addonFeatures?.() ?? {} } catch { /* Keep the defaults. */ }
  return { pluginAddonsEnabled: true, ...features, ...(engine && { pluginAddonEngineEnabled: true }) }
}

/** 演示舞台(pluginStage.ts)起子进程时额外带的:写进 FORSION_SANDBOX_INFO 的 stage 段、起进程前的准备(拷演示库 / 插件包)、
 *  首屏界面(不跟用户的主题走)、多给的命令行开关、引擎地址(脚本回放)。 */
export interface StageSpawn {
  info: Record<string, unknown>
  prepare(paths: ReturnType<typeof sandboxPaths>): Promise<void>
  ui: PluginSandboxUiSeed
  args: string[]
  backendUrl?: string
  /** 回放服务只认的令牌(每次起舞台现生成);没有 = 'sandbox'。 */
  backendToken?: string
}

export interface SandboxPublicState {
  running: boolean
  pluginId?: string
  name?: string
  version?: string
  dir?: string
  /** 发起这个沙箱的对话(报告问题往那里发;右栏的沙箱卡只在这个对话里出现)。 */
  sessionId?: string
  status?: SandboxStatus | null
  /** 用户那份 Forsion 里装没装这一份(11-28;status 里也有一份,status 还没回来时看这里)。 */
  installed?: SandboxInstalled | null
  /** 最近一步(agent 或卡片做的):op = 契约里的动作名,target = 点 / 输入的那个元素(插件的字)。 */
  lastOp?: { op: string; at: number; target?: string }
  /** 最近一张截图的时刻;图本身另向 lastShot 要(几百 KB,不跟着每次状态广播走)。 */
  shotAt?: number
  /** 没在跑时:上一个沙箱是谁、为什么停的(卡片据此显示「闲置已停」+ 重新启动)。 */
  last?: SandboxLast
}

export interface SandboxLast { pluginId: string; name: string; version: string; dir: string; sessionId?: string; reason: 'stopped' | 'idle' | 'exited'; at: number }

/** 只看、不动沙箱界面的动作:不算「最近一步」。 */
const QUIET_OPS = new Set(['status', 'logs'])
/** 转给子进程原样做的动作(11-03 起;settings 11-15 起);回来的 action 挂在 text 的 `action` 键上。 */
const CHILD_OPS = new Set(['read', 'click', 'type', 'press', 'scroll', 'space', 'files', 'settings'])

export type SandboxChildEvent =
  | { event: 'report'; note: string; sessionId?: string; pluginId: string; name: string }
  | { event: 'install'; pluginId: string; force?: boolean }
  /** gen = 发出这个按钮的那一个沙箱:排队的工夫被换成了新的一个,就不动新的(11-28 评审)。 */
  | { event: 'reset'; pluginId: string; gen?: number }
  /** 沙箱窗口回执卡上的「在我的 Forsion 打开」/「关闭沙箱」(11-28)。 */
  | { event: 'openHost'; pluginId: string; settings?: boolean }
  | { event: 'close'; pluginId: string; gen?: number }
  | { event: 'forward'; kind: 'url' | 'file'; value: string }

interface TrialProcess {
  home: string
  child?: Child
}

interface Child {
  proc: ChildProcess
  server: Server
  sockPath: string
  sock: Socket | null
  manifest: SandboxManifest
  dir: string
  paths: ReturnType<typeof sandboxPaths>
  sessionId?: string
  pending: Map<number, (msg: Record<string, unknown>) => void>
  seq: number
  exited: boolean
  /** 进程没了(正常退出 / 被杀 / 根本没起来)且通道已收拾干净。 */
  done: Promise<void>
  lastUsed: number
  status: SandboxStatus | null
  lastOp?: { op: string; at: number; target?: string }
  shot?: string
  shotAt?: number
  /** 重起键(sandboxNeedsKey):起它时被测插件点名的 + extends + 这次真正拷进沙箱的那份原插件(目录、版本、带 minVersion 的依赖)。
   *  变了 = start 要重起而不是就地重载。演示舞台不走 start,没有这一项。 */
  needs?: string
  /** 用户那份 Forsion 里装没装这一份(refreshInstalled 算);正在算时又要算 = again。 */
  installed?: SandboxInstalled | null
  refreshing?: Promise<void> | null
  again?: boolean
  /** 闲置自停的提示已经推给沙箱窗口的时刻(0 = 没在提示)。 */
  idleWarnAt?: number
  /** 第几个沙箱(进程级递增):确认框 / 安装 / 回执都绑在点按钮那一刻的这一个上,重置换了一个就不算数。 */
  gen: number
  /** 被测的是拓展:原插件拷进来没有、用户那份的开关(状态里的 addon;适配拓展 = 第一个原插件)。普通插件 = null。 */
  addon?: SandboxAddon | null
  /** 被测拓展的全部原插件(状态里的 addons,12-09 起):单原插件 = [addon],适配拓展两项,普通插件 = []。 */
  addons?: SandboxAddon[]
  /** 状态里的 addonInstall(拓展带工具 / 技能、用户那份开着「拓展的工具和技能」;refreshInstalled 跟着算)。 */
  addonInstall?: boolean
}
let sandboxGen = 0

const HELLO_MS = 45_000
const SETTLE_MS = 30_000
const REQ_MS = 15_000

export function createPluginSandbox(deps: SandboxDeps) {
  let child: Child | null = null
  let disposed = false
  const idleMs = deps.idleMs ?? 15 * 60_000
  const idleTick = deps.idleTickMs ?? 60_000
  const folder: SandboxBase = deps.base ?? 'sandbox'

  // 起 / 停 / 重置 / 安装 / 闲置停 / 退出排成一队,一件做完再做下一件:agent、卡片、沙箱窗口三处都能点,
  // 交错起来会出「停先返回、起后落地」或「重置删数据时另一次 start 已经起在同一个目录上」。
  let chain: Promise<unknown> = Promise.resolve()
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn)
    chain = p.catch(() => {})
    return p
  }
  const fail = (e: unknown): SandboxResult =>
    ({ ok: false, code: e instanceof SandboxError ? e.code : 'error', error: e instanceof Error ? e.message : String(e) })

  let last: SandboxLast | null = null
  const remember = (c: Child, reason: SandboxLast['reason']): void => {
    last = { pluginId: c.manifest.pluginId, name: c.manifest.name, version: c.manifest.version, dir: c.dir, sessionId: c.sessionId, reason, at: Date.now() }
  }
  const publicState = (): SandboxPublicState => child && !child.exited
    ? { running: true, pluginId: child.manifest.pluginId, name: child.manifest.name, version: child.manifest.version, dir: child.dir, sessionId: child.sessionId, status: child.status, installed: child.installed ?? null, lastOp: child.lastOp, shotAt: child.shotAt }
    : { running: false, ...(last ? { last } : {}) }
  /** 记最近一步与最近一张图(卡片的缩略图 / 「最近一步」行)。 */
  const note = (c: Child, op: string, r: SandboxResult, target?: string): SandboxResult => {
    if (!QUIET_OPS.has(op)) c.lastOp = { op, at: Date.now(), ...(target ? { target: target.slice(0, 120) } : {}) }
    if (r.image) { c.shot = r.image; c.shotAt = Date.now() }
    if (child === c) changed()
    return r
  }
  const changed = (): void => { try { deps.onChange(publicState()) } catch { /* 监听方的错不连累沙箱 */ } }

  function request(c: Child, op: string, args: Record<string, unknown> = {}, timeoutMs = REQ_MS): Promise<Record<string, unknown>> {
    if (!c.sock || c.exited) return Promise.reject(new SandboxError('no_sandbox', 'the sandbox window is not running'))
    const id = ++c.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { c.pending.delete(id); reject(new SandboxError('error', `the sandbox did not answer "${op}" in time`)) }, timeoutMs)
      c.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
      c.sock!.write(JSON.stringify({ id, op, args }) + '\n')
    })
  }

  async function readStatus(c: Child): Promise<SandboxStatus | null> {
    const r = await request(c, 'status')
    const st = parseSandboxStatus(r.status)
    if (st) { st.installed = c.installed ?? null; st.addon = c.addon ?? null; st.addons = c.addons ?? []; st.addonInstall = c.addonInstall === true; c.status = st; changed() }
    return st
  }

  /** 父 → 子的通知(id 0:子进程不回)。 */
  const installedOfInflight = new Map<string, Promise<SandboxInstalled | null>>()
  /** 有人用了(agent 的动作、用户切进窗口、点「继续用」):闲置从头算,正在提示的「快自动停了」收回去。 */
  const touch = (c: Child): void => {
    c.lastUsed = Date.now()
    if (c.idleWarnAt) { c.idleWarnAt = 0; push(c, 'idleWarn', { on: false }) }
  }
  const push = (c: Child, op: string, args: Record<string, unknown>): void => {
    try { if (c.sock && !c.exited) c.sock.write(JSON.stringify({ id: 0, op, args }) + '\n') } catch { /* 通道断了 */ }
  }

  /** 重算「用户那份装没装这一份」:起好 / 重载完 / 装完各一次。变了就广播(卡片)并告诉沙箱窗口(顶条的按钮)。舞台不装,不算。 */
  // 正在算时又要算:记一笔 again,等的人拿到的是那一轮(含补算)算完的结果,不是开头那份旧的
  /** 本次启动「拓展的工具和技能」开着吗(没给 / 抛错 = 关)。 */
  function addonEngineOn(): boolean {
    try { return deps.addonEngineEnabled?.() === true } catch { return false }
  }

  /** 能不能装:和安装那一步同一道闸(开关、带 tangu-plugins/ 或 skills/、门禁;读不出 = 不能)。目标那边(装着普通插件)装时再说。 */
  async function addonInstallable(dir: string, pluginId: string): Promise<boolean> {
    if (!addonEngineOn() || !deps.addonInstallGate) return false
    const v = await deps.addonInstallGate.source(dir, pluginId).catch(() => null)
    return !!v && v.ok && v.addon
  }

  function refreshInstalled(c: Child): Promise<void> {
    if (folder !== 'sandbox') return Promise.resolve()
    if (c.refreshing) { c.again = true; return c.refreshing }
    const run = (async () => {
      do {
        c.again = false
        const next = await sandboxInstalledState(deps.forsionHome(), c.dir, c.manifest.pluginId).catch(() => null)
        // 拓展带没带工具 / 技能跟着文件变(保存即重载也走这里);开关关着 / 不是拓展 = false,和以前一样
        const installable = !!c.addon && await addonInstallable(c.dir, c.manifest.pluginId)
        if (child !== c || c.exited) return
        const same = JSON.stringify(next) === JSON.stringify(c.installed ?? null) && installable === (c.addonInstall === true)
        c.installed = next
        c.addonInstall = installable
        if (c.status) c.status = { ...c.status, installed: next, addon: c.addon ?? null, addons: c.addons ?? [], addonInstall: installable }
        if (!same) { changed(); push(c, 'installed', { installed: next }) }
      } while (c.again)
    })().finally(() => { c.refreshing = null })
    c.refreshing = run
    return run
  }

  /** 等插件装载落定(不是 starting)。超时就按当时的样子报,不当失败。 */
  async function settle(c: Child): Promise<SandboxStatus | null> {
    const end = Date.now() + SETTLE_MS
    let st: SandboxStatus | null = null
    while (Date.now() < end && !c.exited) {
      st = await readStatus(c).catch(() => null)
      if (st && st.state !== 'starting') return st
      await new Promise((r) => setTimeout(r, 400))
    }
    return st
  }

  async function shoot(c: Child, view?: string, settleFirst = false): Promise<string | undefined> {
    return (await shootIn(c, { view, settle: settleFirst })).image
  }
  /** window = 'settings':截设置窗口(没开着 → error 说清楚)。 */
  async function shootIn(c: Child, o: { view?: string; settle?: boolean; window?: string }): Promise<{ image?: string; error?: string }> {
    const r = await request(c, 'screenshot', { ...(o.view ? { view: o.view } : {}), ...(o.settle ? { settle: true } : {}), ...(o.window === 'settings' ? { window: 'settings' } : {}) }, 20_000).catch(() => null)
    return { ...(typeof r?.image === 'string' ? { image: r.image } : {}), ...(typeof r?.error === 'string' ? { error: r.error.slice(0, 300) } : {}) }
  }

  const ok = (st: SandboxStatus | null, image?: string, error?: string): SandboxResult =>
    st ? { ok: true, text: JSON.stringify(st), ...(image ? { image } : {}), ...(error ? { error } : {}) } : { ok: false, code: 'error', error: 'the sandbox did not report its status' }

  function onLine(c: Child, line: string, repliesOnly: boolean): void {
    let msg: Record<string, unknown>
    try { msg = JSON.parse(line) } catch { return }
    if (!msg || typeof msg !== 'object') return
    if (typeof msg.id === 'number') { c.pending.get(msg.id)?.(msg); c.pending.delete(msg.id); return }
    if (repliesOnly) return // Disposable instances cannot install, reset or forward events.
    const ev = msg.event
    if (ev === 'state') {
      const st = parseSandboxStatus(msg.status)
      // 用户切进 / 切出沙箱窗口都会报一次:在用的时候和刚离开的那一刻都算「用过」,闲置从离开那一刻算起
      if (st) {
        const was = c.status?.windowVisible
        // 保存即重载过(loads 变了):插件文件变了,「已安装」可能变成「更新」
        const reloaded = !!c.status && st.loads !== c.status.loads
        st.installed = c.installed ?? null
        st.addon = c.addon ?? null
        st.addons = c.addons ?? []
        st.addonInstall = c.addonInstall === true
        c.status = st
        if (st.windowVisible || was) touch(c)
        changed()
        if (reloaded) void refreshInstalled(c)
      }
      return
    }
    if (ev === 'report') {
      deps.onChildEvent({ event: 'report', note: typeof msg.note === 'string' ? msg.note.slice(0, 2000) : '', sessionId: c.sessionId, pluginId: c.manifest.pluginId, name: c.manifest.name })
      return
    }
    if (ev === 'install') deps.onChildEvent({ event: 'install', pluginId: c.manifest.pluginId, ...(msg.force === true ? { force: true } : {}) })
    if (ev === 'openHost') deps.onChildEvent({ event: 'openHost', pluginId: c.manifest.pluginId, ...(msg.settings === true ? { settings: true } : {}) })
    if (ev === 'reset' || ev === 'close') deps.onChildEvent({ event: ev, pluginId: c.manifest.pluginId, gen: c.gen })
    // 闲置提示上的「继续用」(子进程只在沙箱窗口有焦点时才转过来,插件代码在后台续不了命)
    if (ev === 'keepAlive') touch(c)
    if (ev === 'forward' && (msg.kind === 'url' || msg.kind === 'file') && typeof msg.value === 'string') deps.onChildEvent({ event: 'forward', kind: msg.kind, value: msg.value.slice(0, 4096) })
  }

  async function spawnChild(dir: string, manifest: SandboxManifest, sessionId?: string, stage?: StageSpawn, samples?: SandboxSamplesGrant, trial?: TrialProcess): Promise<Child> {
    const home = trial?.home ?? deps.forsionHome()
    const paths = sandboxPaths(home, manifest.pluginId, folder)
    const dirs = [paths.userData, `${paths.userData}-dev`, paths.home, paths.workspace, paths.vault]
    for (const d of dirs) await mkdir(d, { recursive: true })
    if (!(await insideSandbox(home, paths, dirs, folder))) throw new SandboxError('error', `refusing to use ${paths.root}: it links outside the sandbox folder`)
    if (stage) await stage.prepare(paths)
    // 拓展:原插件从用户那份拷进来(上一次拷的先删);插件文件夹也得在沙箱里面(不是软链出去的)
    let addon: SandboxAddon | null = null
    let addons: SandboxAddon[] = []
    let needs: string | undefined
    if (!stage && !trial) {
      await mkdir(join(paths.home, 'plugins'), { recursive: true })
      if (!(await insideSandbox(home, paths, [join(paths.home, 'plugins')], folder))) throw new SandboxError('error', `refusing to use ${paths.root}: its plugins folder links outside the sandbox folder`)
      const copy = deps.copyPackage ?? (async (src: { dir: string; folder: string }, to: string) => {
        const { copyPluginPackage } = await import('./pluginStage')
        await copyPluginPackage({ ref: src.folder, id: src.folder, dir: src.dir, folder: src.folder, name: src.folder, version: '', capabilities: [] }, to)
      })
      // 适配拓展(12-09):两个原插件都拷进来;addon = 第一个(extends[0]),状态里另报全部(addons)
      addons = await copySandboxBases(home, paths, manifest.extendsIds ?? [], copy)
      addon = addons[0] ?? null
      if (addons.length) { let on: boolean | null = null; try { on = deps.addonsEnabled ? deps.addonsEnabled() === true : null } catch { /* 不知道 */ } for (const a of addons) a.hostSwitch = on }
      // 重起键记这次真正拷进去的那份(Codex 第 5 条):拷完就读、在起子进程之前 —— 起来以后子进程的播种器可能把随包内置的原插件
      // 原地换成随包那份,那时再读就永远对不上用户那份,每次 start 都重起
      const copiedOf = (a: SandboxAddon | undefined): { dir: string; folder: string } | null => (a?.found ? { dir: join(paths.home, 'plugins', a.folder), folder: a.folder } : null)
      needs = await sandboxNeedsKey(dir, manifest.extendsId, copiedOf(addons[0]), addons.length > 1 ? { id: addons[1].base, base: copiedOf(addons[1]) } : undefined)
    }
    // 先删再写:配置文件若是软链,写穿到别处
    const put = async (f: string, data: unknown): Promise<void> => { await rm(f, { force: true }); await writeFile(f, JSON.stringify(data)) }
    // 两份 userData 都写:dev 态的 Electron 会给 --user-data-dir 再挂一个 -dev(main.ts)
    // 「插件拓展」开关(启动快照):只在被测的是拓展时写开;普通插件的配置和以前逐项相同(不写这个键 = 缺省关)
    const addonConfig = sandboxAddonConfig(!!addon, deps)
    for (const d of [paths.userData, `${paths.userData}-dev`]) {
      await put(join(d, 'tangu-desktop-config.json'), { mode: 'external', backendUrl: stage?.backendUrl ?? 'http://127.0.0.1:1', token: stage?.backendToken ?? 'sandbox', ...addonConfig })
      for (const f of ['amadeus-config.json', 'amadeus-config.dev.json']) await put(join(d, f), { localVault: paths.vault, lastVault: paths.vault })
      // 不放开屏:沙箱窗口压在普通窗口之下,开屏等不到「窗口已显示」会一直盖到 10 秒上限,第一张截图拍到的全是它
      await put(join(d, 'startup-appearance.json'), { ...DEFAULT_APPEARANCE, showSplash: false })
    }
    const token = randomBytes(24).toString('base64url')
    const sockPath = sandboxSockPath(deps.platform, deps.pid, randomBytes(6).toString('hex'))
    if (deps.platform !== 'win32') await rm(sockPath, { force: true })
    const server = createServer()
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(sockPath, () => { server.off('error', reject); resolve() }) })
    const ui = stage ? stage.ui : deps.ui()
    // 样例实例(samples/)恒带 samples 段:子进程据此对话框一律取消、读原插件数据照 baseData(缺省 = 不给),不按开发副本算(12-09)
    // 适配拓展再带 baseDataBy(按原插件包名逐个);单原插件没有这个键,段和以前逐字节相同
    const samplesInfo = folder === 'samples' ? { samples: { baseData: samples?.baseData === true, ...(samples?.baseDataBy ? { baseDataBy: samples.baseDataBy } : {}) } } : {}
    const info = JSON.stringify({ pluginId: manifest.pluginId, name: manifest.name, version: manifest.version, dir, vault: paths.vault, root: paths.root, ui, ...(stage ? { stage: stage.info } : {}), ...samplesInfo, ...(trial && { deepTrial: true }) })
    const args = [...deps.appArgs, `--user-data-dir=${paths.userData}`, `--lang=${ui.locale === 'en' ? 'en' : 'zh-CN'}`, ...(stage?.args ?? []), ...(deps.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])]
    const dropServer = (): void => { server.close(); if (deps.platform !== 'win32') void rm(sockPath, { force: true }) }
    let proc: ChildProcess
    try {
      proc = deps.spawn(args, sandboxEnv(process.env, paths, { dir, sock: sockPath, token, info, ...(stage?.backendUrl ? { backendUrl: stage.backendUrl } : {}) }))
    } catch (e) {
      dropServer()
      throw new SandboxError('error', `could not start the sandbox: ${e instanceof Error ? e.message : String(e)}`)
    }
    let markDone!: () => void
    const c: Child = { proc, server, sockPath, sock: null, manifest, dir, paths, sessionId, pending: new Map(), seq: 0, exited: false, done: new Promise((r) => { markDone = r }), lastUsed: Date.now(), status: null, gen: ++sandboxGen, addon, addons, needs }
    if (trial) trial.child = c
    let helloFail: (e: Error) => void = () => {}
    // 正常退出 / 被杀 / 根本没起来(spawn 失败只发 error + close,不发 exit)都走这一条,只收拾一次
    const finish = (why: string): void => {
      if (c.exited) return
      c.exited = true
      helloFail(new SandboxError('error', 'the sandbox window exited while starting'))
      for (const fn of c.pending.values()) fn({ ok: false, error: 'exited' })
      c.pending.clear()
      dropServer()
      deps.log(`[plugin-sandbox] ${manifest.pluginId} ${why}`)
      if (child === c) { remember(c, 'exited'); child = null; changed() }
      markDone()
    }
    proc.once('exit', (code) => finish(`exited (${code})`))
    proc.once('close', (code) => finish(`closed (${code})`))
    proc.on('error', (e) => {
      // A failed kill does not certify that a disposable writer has stopped.
      if (!trial || !proc.pid) finish(`spawn failed: ${e.message}`)
    })
    const hello = new Promise<void>((resolve, reject) => {
      helloFail = reject
      const timer = setTimeout(() => reject(new SandboxError('error', 'the sandbox window did not start in time')), HELLO_MS)
      server.on('connection', (sock) => {
        if (c.sock) { sock.destroy(); return } // 只收一个:令牌只给了这一个子进程
        let buf = ''
        let authed = false
        sock.setEncoding('utf8')
        sock.on('data', (chunk: string) => {
          buf += chunk
          if (buf.length > 16 * 1024 * 1024) { sock.destroy(); return }
          let i: number
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i)
            buf = buf.slice(i + 1)
            if (!authed) {
              let m: Record<string, unknown> | null = null
              try { m = JSON.parse(line) } catch { /* 不是 JSON */ }
              if (!m || m.hello !== token) { sock.destroy(); return }
              authed = true
              c.sock = sock
              clearTimeout(timer)
              resolve()
              continue
            }
            onLine(c, line, !!trial)
          }
        })
        sock.on('close', () => { if (c.sock === sock) c.sock = null })
        sock.on('error', () => {})
      })
      void c.done.then(() => clearTimeout(timer))
    })
    if (!trial) {
      child = c
      changed()
    }
    try {
      await hello
    } catch (e) {
      if (!trial) await stop()
      throw e
    }
    deps.log(`[plugin-sandbox] ${manifest.pluginId} started (pid ${proc.pid})`)
    return c
  }

  // Each side gets a new Electron profile, data home, workspace and empty vault. No package is installed.
  const runTrialSide: DeepTrialRunner = async task => {
    const trial: TrialProcess = { home: await mkdtemp(join(tmpdir(), 'forsion-deep-')) }
    const paths = sandboxPaths(trial.home, task.runtimeId, 'samples')
    let answered = false
    try {
      const c = await spawnChild(paths.workspace, {
        pluginId: task.runtimeId, name: task.target.id, version: task.target.version,
      }, undefined, undefined, undefined, trial)
      const reply = await request(c, 'addonDeepTrial', { task }, deps.deepTrialTimeoutMs ?? REQ_MS)
      answered = !!reply.trial
      return (reply.trial ?? null) as Awaited<ReturnType<DeepTrialRunner>>
    } finally {
      const c = trial.child
      const clean = () => rm(trial.home, { recursive: true, force: true, maxRetries: 3 })
      if (c && !c.exited) {
        if (answered) {
          push(c, 'quit', {})
          await waitForExit(c, 1_000)
        }
        if (!c.exited) {
          try { c.proc.kill('SIGKILL') } catch { /* wait for confirmed exit */ }
          if (!await waitForExit(c, 5_000)) {
            void c.done.then(clean).catch(() => deps.log('[plugin-sandbox] trial cleanup failed'))
            throw new Error('Trial did not exit')
          }
        }
      }
      await clean()
    }
  }

  /** 样例的一步:跑一条已登记的命令、等它跑完(不走 pending)。拿到命令的回答 = answer(含它抛的错);
   *  没拿到(沙箱没了 / 跑不完 / 页面没好)= infra:样例运行器据此判「跑不起来」,不判「没过」。 */
  async function stepIn(c: Child, command: string, args: Record<string, unknown> | undefined, deadline?: number): Promise<AddonSampleStepAnswer> {
    if (!c.sock || c.exited) return { kind: 'infra', error: 'the sandbox is not running' }
    // 有期限(Agent 的 samples 动作:引擎那头等的时间有限)时,这一步最多等到期限前 2 秒;剩不到 1 秒就不跑了
    const waitMs = typeof deadline === 'number' ? Math.min(ADDON_SAMPLE_LIMITS.stepMs, deadline - Date.now() - 2_000) : ADDON_SAMPLE_LIMITS.stepMs
    if (waitMs < 1_000) return { kind: 'infra', error: 'ran out of time for this action (call it again to run the rest, or fewer cases)', timeout: true }
    let r: Record<string, unknown>
    try {
      r = await request(c, 'command', { command, args: args ?? {}, waitMs }, waitMs + 5_000)
    } catch (e) {
      return { kind: 'infra', error: e instanceof Error ? e.message : String(e), timeout: true }
    }
    if (c.exited) return { kind: 'infra', error: 'the sandbox exited during the step' }
    if (r.timeout === true) return { kind: 'infra', error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'the command did not finish', timeout: true }
    if (r.infra === true) return { kind: 'infra', error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'the sandbox page did not answer' }
    if (r.ok === false || typeof r.error === 'string') return { kind: 'answer', ok: false, error: typeof r.error === 'string' ? r.error.slice(0, 300) : 'failed', result: null }
    return { kind: 'answer', ok: true, result: parseSandboxCommandValue(r.result) }
  }

  /** 开着的沙箱里被测插件的样例(manifest `samples`):读不了 / 不是拓展 / 没带 → error;否则逐条跑、全部跑完。 */
  async function samplesOf(c: Child, deadline?: number): Promise<{ error?: string; cases: unknown[] }> {
    const text = await readSamplesFile(c.dir).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
    if (typeof text !== 'string') return { error: text.error, cases: [] }
    const parsed = parseAddonSamples(text)
    if (!parsed.ok) return { error: `the samples file can't be read: ${parsed.error}`, cases: [] }
    const run = await runAddonSampleCases(parsed.samples, (st) => stepIn(c, st.command, st.args, deadline), { stopAtFirstFailure: false })
    // 某一步没拿到回答(跑不完 / 沙箱没了):停在这里,说清是哪条哪步;前面跑完的照报
    return { ...(run.infra ? { error: `case "${run.infra.case}", step ${run.infra.step}: ${run.infra.error}` } : {}), cases: run.cases }
  }

  /** 停掉的子进程里还没真退出的(SIGKILL 之后又等了 5 秒还在):清槽位(wipe)看到有就不删(Codex 12-09)。 */
  const lingering = new Set<Child>()
  function waitForExit(c: Child, ms: number): Promise<boolean> {
    return new Promise(resolve => {
      const t = setTimeout(() => resolve(false), ms)
      void c.done.then(() => { clearTimeout(t); resolve(true) })
    })
  }

  /** 停掉当前这个:先请它自己退,5 秒不退就 SIGKILL,再等它真退出(最多 5 秒)。回 true = 已经没有在跑的子进程。 */
  async function stop(reason: SandboxLast['reason'] = 'stopped'): Promise<boolean> {
    const c = child
    if (!c) return true
    remember(c, reason)
    child = null
    changed()
    if (c.exited) return true
    try { c.sock?.write(JSON.stringify({ id: 0, op: 'quit' }) + '\n') } catch { /* 通道已断 */ }
    if (await waitForExit(c, 5_000)) return true
    try { c.proc.kill('SIGKILL') } catch { /* 已退 */ }
    if (await waitForExit(c, 5_000)) return true
    lingering.add(c)
    void c.done.then(() => lingering.delete(c))
    return false
  }

  async function start(dir: string, sessionId?: string, opts: { shot?: boolean; samples?: SandboxSamplesGrant } = {}): Promise<SandboxResult> {
    if (disposed) return { ok: false, code: 'error', error: 'Forsion is quitting' }
    const manifest = await readSandboxManifest(dir)
    let c = child && !child.exited ? child : null
    // 改了 requiresPlugins:内置包只在子进程启动时播种,就地重载装不上新点名的那个,得重起(Codex 评审)
    // 拓展叠在谁上面也算进去:普通插件(requiresPlugins 里已点名原插件)改成它的拓展,点名集合不变,但要重起才拷原插件、开开关(Codex 12-05)
    // 12-06 第 7 步:用户那份的原插件也算进去 —— 找到的目录、版本、它自己点名的依赖(带 minVersion,单独一段,见 sandboxNeedsKey)
    // (原插件升级 / 换了目录 / 换了依赖 / 后来才装上:原插件只在起沙箱时拷,就地重载拿不到新的那份)
    // 正在跑的那个记的是起它时真正拷进去的那份(spawnChild 里算),这里按用户那份现算,对不上就重起重拷
    // 适配拓展(12-09):第二个原插件同样算一段(按 extends 的下标对齐,和 spawnChild 那边同一个形状)
    const find = (id: string | undefined) => (id ? findSandboxBase(deps.forsionHome(), id).catch(() => null) : Promise.resolve(null))
    const base = await find(manifest.extendsId)
    const secondId = manifest.extendsIds?.[1]
    const needs = await sandboxNeedsKey(dir, manifest.extendsId, base, secondId ? { id: secondId, base: await find(secondId) } : undefined)
    if (c && (c.dir !== dir || c.manifest.pluginId !== manifest.pluginId || c.needs !== needs)) { await stop(); c = null }
    // 样例实例每次都起一份新的(读数据的授权写在起进程时的 info 里,不能沿用上一份的)
    if (c && folder === 'samples') { await stop(); c = null }
    if (c) {
      // 同一个插件:就地重载(改过 manifest 也算),不重开窗口
      if (sessionId) c.sessionId = sessionId
      await request(c, 'reload', {}, 30_000)
    } else {
      c = await spawnChild(dir, manifest, sessionId, undefined, opts.samples)
    }
    await refreshInstalled(c)
    const st = await settle(c)
    // 等界面落定再截:插件的 Space / 视图是装载落定之后才开出来的,马上截只截到一页空白(11-03 台架抓到)
    // 样例(opts.shot === false):不截图
    return note(c, 'start', ok(st, opts.shot === false ? undefined : await shoot(c, undefined, true)))
  }

  async function reset(): Promise<SandboxResult> {
    const c = child
    if (!c) return { ok: false, code: 'no_sandbox', error: 'no sandbox is running' }
    const { dir, sessionId, paths } = c
    await stop()
    const home = deps.forsionHome()
    const there = await lstat(paths.root).then(() => true, () => false)
    if (there && !(await insideSandbox(home, paths, [], folder))) return { ok: false, code: 'error', error: 'refusing to wipe an unexpected folder' }
    if (there) await rm(paths.root, { recursive: true, force: true })
    return start(dir, sessionId)
  }

  /**
   * origin.deadline = 引擎给这次动作的期限(本机时钟);排队排过了就不做了 —— 引擎那边已按「可能发生了」兑现。
   * origin.reveal = 用户在界面上点的(卡片 / Coding Studio):起好后把沙箱窗口叫到前面。agent 起的不叫,不抢用户前台。
   */
  async function exec(op: string, args: Record<string, unknown>, origin: { sessionId?: string; deadline?: number; reveal?: boolean } = {}): Promise<SandboxResult> {
    const expired = (): boolean => typeof origin.deadline === 'number' && Date.now() > origin.deadline
    const queued = (fn: () => Promise<SandboxResult>): Promise<SandboxResult> =>
      serial(() => (expired() ? Promise.resolve({ ok: false, code: 'error', error: 'timed out waiting for another sandbox action' }) : fn().catch(fail)))
    try {
      if (op === 'start') {
        const r = await revealed(queued(() => start(typeof args.dir === 'string' ? args.dir : '', origin.sessionId)), origin.reveal)
        // 同一个插件再 start = 就地重载,还是原来那个沙箱:算用过,正挂着的「快自动停了」收回(11-28 评审)
        if (r.ok && child && !child.exited) touch(child)
        return r
      }
      if (op === 'stop') return await queued(async () => { await stop(); return { ok: true, text: JSON.stringify({ stopped: true }) } })
      if (op === 'reset') return await revealed(queued(reset), origin.reveal)
      const c = child && !child.exited ? child : null
      if (!c || !c.sock) return { ok: false, code: 'no_sandbox', error: 'no sandbox is running' }
      touch(c)
      if (op === 'status' || op === 'logs') return ok(await readStatus(c))
      if (op === 'screenshot') {
        const view = typeof args.view === 'string' ? args.view : undefined
        const shot = await shootIn(c, { view, window: typeof args.window === 'string' ? args.window : undefined })
        return note(c, op, ok(await readStatus(c), shot.image, shot.image ? undefined : shot.error || 'no screenshot'))
      }
      if (op === 'command') {
        const r = await request(c, 'command', { command: args.command, args: args.args ?? {}, ...(args.allowPending === true ? { allowPending: true } : {}) }, 20_000)
        // shot:做完顺手截一张(命令多半改了界面,agent 不必再要一次;还在等它自己弹的框时截到的正是那个框)
        const image = args.shot === true ? await shoot(c, undefined, true) : undefined
        const res = ok(await readStatus(c), image, typeof r.error === 'string' ? r.error.slice(0, 300) : undefined)
        // 命令开始了还没跑完(多半在等它自己弹的选择框)/ 跑完了带回的返回值(12-09 起):挂在 text 的 command 键上,老引擎不看它
        const result = r.pending === true ? null : parseSandboxCommandValue(r.result)
        if ((r.pending === true || result) && res.text) res.text = JSON.stringify({ ...JSON.parse(res.text), command: r.pending === true ? { pending: true } : { result } })
        return note(c, op, res, typeof args.command === 'string' ? args.command : undefined)
      }
      if (op === 'samples') {
        // 被测拓展自带的样例逐条跑一遍(12-09 起;Tangu 在沙箱里试拓展时用):和动手的动作排同一队,逐条回结论
        return await queued(async () => {
          if (child !== c || c.exited) return { ok: false, code: 'no_sandbox', error: 'the sandbox stopped meanwhile' }
          const report = await samplesOf(c, origin.deadline)
          const st = await readStatus(c)
          const res = ok(st)
          if (res.text) res.text = JSON.stringify({ ...JSON.parse(res.text), samples: report })
          return note(c, op, res)
        })
      }
      if (CHILD_OPS.has(op)) {
        // 动手的动作排进同一队:两个对话同时 type 会先后把焦点抢走,字打进别的框、回执也串(Codex 评审)
        return await queued(async () => {
        if (child !== c || c.exited) return { ok: false, code: 'no_sandbox', error: 'the sandbox stopped meanwhile' }
        // settings 要等一扇新窗口起来、插件在里面装上:给足时间
        const r = await request(c, op, args, op === 'settings' ? 40_000 : 25_000)
        const st = await readStatus(c)
        const base = ok(st, typeof r.image === 'string' ? r.image : undefined, typeof r.error === 'string' ? r.error.slice(0, 500) : undefined)
        const action = r.action && typeof r.action === 'object' ? { ...(r.action as Record<string, unknown>) } : null
        if (st && action) {
          // 状态 + 大纲要一起放进 client_cmd 结果 text 的 48k 帽:超了先削大纲
          let text = JSON.stringify({ ...st, action })
          const over = text.length - 46_000
          if (over > 0 && typeof action.outline === 'string') { action.outline = `${action.outline.slice(0, Math.max(0, action.outline.length - over - 40))}\n… (cut)`; text = JSON.stringify({ ...st, action }) }
          base.text = text
        }
        return note(c, op, base, typeof action?.target === 'string' ? action.target : undefined)
        })
      }
      return { ok: false, code: 'unsupported', error: `unknown sandbox action "${op}"` }
    } catch (e) {
      return fail(e)
    }
  }

  /**
   * 演示舞台(pluginStage.ts)起一份:先停掉同一槽位里的前一份、清空舞台目录(每次都从演示库重新开始,上一次留下的标签页、
   * localStorage 不带过来),再按 stage 带的准备 / 开关 / 首屏起。等子进程报就绪:渲染层判「点名的插件都列出来、装载落定」。
   * dir = 舞台根目录:子进程在舞台模式下不装开发副本、不监视目录。
   */
  function openStage(owner: SandboxManifest, stage: StageSpawn): Promise<SandboxResult> {
    return serial(async () => {
      if (disposed) return { ok: false, code: 'error', error: 'Forsion is quitting' }
      await stop()
      const home = deps.forsionHome()
      const paths = sandboxPaths(home, owner.pluginId, folder)
      const there = await lstat(paths.root).then(() => true, () => false)
      if (there && !(await insideSandbox(home, paths, [], folder))) return { ok: false, code: 'error', error: 'refusing to wipe an unexpected folder' }
      if (there) await rm(paths.root, { recursive: true, force: true })
      const c = await spawnChild(paths.root, owner, undefined, stage)
      const st = await settle(c)
      return note(c, 'start', ok(st))
    }).catch(fail)
  }

  /** 舞台自己的动作(capture / recordStart / recordStop):原样转给子进程、原样回,和动手的动作排同一队。 */
  function raw(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    return serial(async () => {
      const c = child && !child.exited ? child : null
      if (!c || !c.sock) throw new SandboxError('no_sandbox', 'no sandbox is running')
      touch(c)
      return request(c, op, args, timeoutMs)
    })
  }

  /** 不排队的 raw:只给舞台录像的暂停 / 继续。动作(点击、按键)在子进程里要等 1.5 秒左右画面稳住才回,排在它后面的暂停
   *  只能等动作整个做完才生效,插件就剪不掉这段收尾(11-26 台架:每步至少录进 1.6 秒)。子进程按消息并发处理、
   *  回包按 id 对,暂停 / 继续只动渲染层的 MediaRecorder,不改舞台结构,所以可以插队。 */
  function rawNow(op: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const c = child && !child.exited ? child : null
    if (!c || !c.sock) return Promise.reject(new SandboxError('no_sandbox', 'no sandbox is running'))
    touch(c)
    return request(c, op, args, timeoutMs)
  }

  /** 把沙箱窗口叫到前面(卡片 / Coding Studio 的「打开沙箱窗口」)。 */
  /** 新起的沙箱窗口压在所有窗口之下(子进程是静默模式):用户自己点出来的起 / 重置,成功了就叫到前面。 */
  async function revealed(p: Promise<SandboxResult>, reveal?: boolean): Promise<SandboxResult> {
    const r = await p
    if (reveal && r.ok) await show()
    return r
  }

  async function show(): Promise<boolean> {
    const c = child && !child.exited ? child : null
    if (!c) return false
    touch(c)
    const reply = await request(c, 'show').catch(() => null)
    if (deps.focusWindow) {
      const hwnd = reply?.hwnd
      const pid = c.proc.pid
      if (child !== c || c.exited || !pid || typeof hwnd !== 'number' || !Number.isSafeInteger(hwnd) || hwnd <= 0) return false
      return deps.focusWindow(hwnd, pid)
    }
    return true
  }

  /**
   * 「安装到我的 Forsion」:拷进 <forsionHome>/plugins/<插件 id>(先拷到旁边再换,失败不留半截)。确认框由 main.ts 先弹,
   * expect = 确认框里给用户看的那个插件:等用户点的工夫沙箱换了插件 / manifest 换了 id,就不拿这次同意去装别的。
   */
  /** install 里判拷出来的那一份时顺带记下是不是拓展(串行体内,一次只有一个安装)。 */
  let installingAddon = false
  /** 拷出来的那一份能不能换上去:true = 行;'changed' = 清单的 id 变了;{ error } = 拓展那道闸拒了(或读不出)。 */
  // confirmed = 确认框按哪一种问的用户(true = 拓展、带上引擎那一半的提示;false = 普通插件;没给 = 不核):拷出来的那一份对不上就不装
  async function installVerdict(tmp: string, srcName: string, pluginId: string, dest: string, confirmed?: boolean): Promise<true | 'changed' | { error: string }> {
    installingAddon = false
    let m: Record<string, unknown>
    try { m = JSON.parse(await readFile(join(tmp, 'manifest.json'), 'utf8')) as Record<string, unknown> } catch { return 'changed' }
    if (!m || typeof m !== 'object' || effectivePluginId(srcName, m.id) !== pluginId) return 'changed'
    if (!declaresExtends(m)) return confirmed === true ? 'changed' : true
    if (confirmed === false) return 'changed'
    const gate = deps.addonInstallGate
    if (!gate) return { error: SANDBOX_ADDON_INSTALL_OFF }
    const source = await gate.source(tmp, pluginId).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    if (!source.ok) return { error: source.error }
    if (!source.addon) return 'changed'
    const target = await gate.target(dest).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    if (!target.ok) return { error: target.error }
    installingAddon = true
    return true
  }

  async function install(expect: { pluginId?: string; dir?: string; gen?: number; addon?: boolean }, opts: { force?: boolean } = {}): Promise<SandboxInstallResult> {
    const c = child && !child.exited ? child : null
    if (!c) return { ok: false, code: 'no_sandbox', error: 'no sandbox is running' }
    const changedMeanwhile: SandboxInstallResult = { ok: false, code: 'changed', error: 'the sandbox changed while you were confirming; try installing again' }
    if (c.dir !== expect.dir || c.manifest.pluginId !== expect.pluginId || (expect.gen !== undefined && c.gen !== expect.gen)) return changedMeanwhile
    const rand = randomBytes(4).toString('hex')
    let tmp = ''
    try {
      const manifest = await readSandboxManifest(c.dir)
      if (manifest.pluginId !== expect.pluginId) return changedMeanwhile
      const root = join(deps.forsionHome(), 'plugins')
      await mkdir(root, { recursive: true })
      // 同一个插件已从商店装在别的目录名下(market-<uuid> 或 install_slug):再装一份就是两个同 id 的插件抢位置;
      // 装的就是这一份:不悄悄再覆盖一遍(用户在沙箱窗口回执卡上点「重新安装」才带 force)
      const inst = await sandboxInstalledState(deps.forsionHome(), c.dir, manifest.pluginId)
      if (inst.state === 'store') return { ok: false, code: 'store', error: `the same plugin is already installed in plugins/${inst.folder}; uninstall it first`, installed: inst }
      if (inst.state === 'same' && !opts.force) return { ok: false, code: 'same', error: 'this exact copy is already installed', installed: inst }
      const dest = join(root, manifest.pluginId)
      // 临时目录以点开头:装载器跳过点目录,中途崩了留下的半截不会被当成第二份插件装上
      tmp = join(root, `.${manifest.pluginId}.installing-${rand}`)
      const old = join(root, `.${manifest.pluginId}.old-${rand}`)
      // 插件目录常是软链(开发者把项目链过来):按真实目录拷,里面的软链也拷成实体,装好的是一份真目录
      const src = await realpath(c.dir)
      await cp(src, tmp, { recursive: true, dereference: true, filter: (p) => !INSTALL_SKIP.test(p.slice(src.length)) })
      // 判的是拷出来的这一份(就是要换上去的字节):拷的工夫清单换了 id → 不拿这次同意去装;是拓展 → 过拓展那道闸(源 + 目标)
      const verdict = await installVerdict(tmp, c.dir.split(sep).filter(Boolean).pop() || '', manifest.pluginId, dest, expect.addon)
      if (verdict !== true) {
        await rm(tmp, { recursive: true, force: true }).catch(() => {})
        tmp = ''
        return verdict === 'changed' ? changedMeanwhile : { ok: false, code: 'addon', error: verdict.error }
      }
      const addon = installingAddon
      const had = await lstat(dest).then(() => true, () => false)
      if (had) await rename(dest, old)
      try {
        await rename(tmp, dest)
      } catch (e) {
        if (had) await rename(old, dest).catch((r) => deps.log(`[plugin-sandbox] could not put the previous copy back from ${old}: ${r instanceof Error ? r.message : String(r)}`))
        throw e
      }
      // 旧的那份删不掉不算装失败(新的已经在位),记一笔
      if (had) await rm(old, { recursive: true, force: true }).catch((r) => deps.log(`[plugin-sandbox] could not remove the previous copy ${old}: ${r instanceof Error ? r.message : String(r)}`))
      await refreshInstalled(c)
      return { ok: true, pluginId: manifest.pluginId, installed: c.installed ?? null, ...(addon ? { addon: true } : {}) }
    } catch (e) {
      if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {})
      return { ok: false, code: 'error', error: e instanceof Error ? e.message : String(e) }
    }
  }

  // 闲置自动停:沙箱窗口不在前台、15 分钟没人用(agent 没调、用户没切进去过)。只有一份新鲜的「在前台」才留它;
  // 状态要不回来(插件把渲染层卡死了)也停。停前一个检查间隔(1 分钟)先在沙箱窗口里提示「快自动停了」(11-28 细节页第 4 条):
  // 胶囊换字 + 一张「继续用 / 停掉」;提示推出去满一个间隔才真停,用户切回来正好看得到
  const idle = setInterval(() => {
    const c = child
    if (!c || c.exited || Date.now() - c.lastUsed < idleMs - idleTick) return
    void serial(async () => {
      const quiet = (): boolean => child === c && !c.exited && Date.now() - c.lastUsed >= idleMs - idleTick
      if (!quiet()) return
      const st = await readStatus(c).catch(() => null)
      // 等状态的工夫有人用过(录像的暂停 / 继续走 rawNow 不排队,会插在这中间):不算闲置
      if (st?.windowVisible || !quiet()) return
      if (!c.idleWarnAt) {
        c.idleWarnAt = Date.now()
        push(c, 'idleWarn', { on: true, stopAt: c.idleWarnAt + idleTick, idleMinutes: Math.max(1, Math.round(idleMs / 60_000)) })
        return
      }
      // 提示要挂过一个间隔才停(下一次检查就停;按半个间隔判,两次读状态快慢不一也不会多拖一整轮)
      if (Date.now() - c.lastUsed < idleMs || Date.now() - c.idleWarnAt < idleTick / 2) return
      deps.log(`[plugin-sandbox] ${c.manifest.pluginId} idle, stopping`)
      await stop('idle')
    })
  }, idleTick)
  idle.unref?.()

  return {
    exec,
    show,
    /** gen:只停这一个沙箱(沙箱窗口自己的「关闭沙箱 / 停掉」);排到时已经换成别的就不动。 */
    stop: (gen?: number) => serial(async (): Promise<void> => { if (gen === undefined || (child && !child.exited && child.gen === gen)) await stop() }),
    // 直接调的重置都是用户点的(卡片 / Coding Studio / 沙箱窗口自己的按钮);agent 的走 exec
    reset: (gen?: number) => revealed(serial(() => (gen === undefined || (child && !child.exited && child.gen === gen)
      ? reset().catch(fail) : Promise.resolve<SandboxResult>({ ok: false, code: 'no_sandbox', error: 'the sandbox changed; nothing was reset' }))), true),
    install: (expect: { pluginId?: string; dir?: string; gen?: number; addon?: boolean }, opts?: { force?: boolean }) => serial(() => install(expect, opts)),
    /** 现在这个沙箱是第几个(没在跑 = null):main.ts 在用户点按钮那一刻记下,确认 / 安装 / 回执都对它。 */
    gen: (): number | null => (child && !child.exited ? child.gen : null),
    /** 重算一次装没装再回(要弹框前用:缓存的那份可能是用户在设置里卸载之前的)。 */
    installedNow: async (): Promise<SandboxInstalled | null> => {
      const c = child && !child.exited ? child : null
      if (!c) return null
      await refreshInstalled(c)
      return c.installed ?? null
    },
    /** 用户那份的插件变了(商店装 / 卸、设置里卸):重算。 */
    hostPluginsChanged: (): void => { const c = child && !child.exited ? child : null; if (c) void refreshInstalled(c) },
    /**
     * 沙箱窗口里点的安装:确认框挂在沙箱窗口上(子进程弹的系统框 —— 插件的网页代码和沙箱条同在一个渲染层,画在网页里的「同意」
     * 插件能自己点掉,系统框它够不着)。回用户点的按钮下标;通道断了 / 等不回来 = null。不排队:等人点的工夫别的动作照做。
     */
    confirmInChild: async (gen: number, box: { title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }): Promise<number | null> => {
      const c = child && !child.exited ? child : null
      if (!c || c.gen !== gen) return null
      touch(c)
      const r = await request(c, 'confirmInstall', box, 15 * 60_000).catch(() => null)
      return typeof r?.response === 'number' && child === c ? r.response : null
    },
    /** 用户那份 Forsion 弹确认框期间:沙箱里钉住的浮窗 / 桌面小窗先让开(on = false 放回去)。 */
    yieldChild: (on: boolean): void => { const c = child && !child.exited ? child : null; if (c) push(c, 'yieldPinned', { on }) },
    /** 装完告诉沙箱窗口(顶条换「已安装」、从沙箱窗口点的那次垂回执卡 / 报错)。 */
    tellInstallResult: (gen: number, r: SandboxInstallResult & { origin: 'sandbox' | 'host' }): void => { const c = child && !child.exited ? child : null; if (c && c.gen === gen) push(c, 'installResult', { ...r }) },
    /** 卡片上沙箱已经停了的那份:还是要知道装没装(只读;不是插件目录 = null)。 */
    installedOf: (dir: string): Promise<SandboxInstalled | null> => {
      if (folder !== 'sandbox') return Promise.resolve(null)
      // 对话里好几张历史卡同时问同一个目录:并成一次
      const hit = installedOfInflight.get(dir)
      if (hit) return hit
      const run = (async () => {
        const m = await readSandboxManifest(dir).catch(() => null)
        return m ? sandboxInstalledState(deps.forsionHome(), dir, m.pluginId).catch(() => null) : null
      })().finally(() => installedOfInflight.delete(dir))
      installedOfInflight.set(dir, run)
      return run
    },
    state: publicState,
    /** 样例(第 2 期第 4 步):起一份、不截图(窗口照旧压在下面、不抢前台)。baseDataBy:适配拓展按原插件包名逐个的读数据结论(12-09;只收布尔)。 */
    startQuiet: (dir: string, o: { baseData?: boolean; baseDataBy?: Record<string, boolean> } = {}): Promise<SandboxResult> => {
      // 没给 / 一项也不剩 = 不带这个键(单原插件的 samples 段和以前逐字节相同)
      const by = o.baseDataBy && typeof o.baseDataBy === 'object' ? Object.entries(o.baseDataBy).filter(([k, v]) => PKG_ID.test(k) && typeof v === 'boolean').slice(0, SANDBOX_MAX_BASES) : []
      return serial(() => start(dir, undefined, { shot: false, samples: { baseData: o.baseData === true, ...(by.length ? { baseDataBy: Object.fromEntries(by) as Record<string, boolean> } : {}) } })).catch(fail)
    },
    /** 样例的一步(见 stepIn)。和起停排同一队。 */
    step: (command: string, args?: Record<string, unknown>): Promise<AddonSampleStepAnswer> =>
      serial(async () => { const c = child && !child.exited ? child : null; return c ? stepIn(c, command, args) : { kind: 'infra' as const, error: 'the sandbox is not running' } }),
    checkInstalledDeep: (addon: Parameters<typeof import('./addonDeepTrial').checkInstalledDeep>[0], baseDir: string) =>
      serial(async () => {
        const config = sandboxAddonConfig(true, deps)
        if (folder !== 'samples' || disposed || !('pluginAddonDeepEnabled' in config) || !config.pluginAddonDeepEnabled) {
          return deepFailure(DeepReason.Disabled)
        }
        return (await import('./addonDeepTrial')).checkInstalledDeep(addon, baseDir, runTrialSide)
      }),
    /** Explicit diagnostics only. The feature switch never turns a passing trial into permission to load code. */
    deepTrial: (dir?: string) => serial(async (): Promise<DeepTrialReport & { active: false; blocked?: DeepReason.Disabled }> => {
      const config = sandboxAddonConfig(true, deps)
      const blocked = 'pluginAddonDeepEnabled' in config && config.pluginAddonDeepEnabled === true ? {} : { blocked: DeepReason.Disabled as const }
      const inactive = { active: false as const, ...blocked }
      const addonDir = dir ?? child?.dir
      if (folder !== 'samples' || !addonDir || disposed) return { ...deepFailure(DeepReason.Unrunnable), ...inactive }
      try {
        // Passing a directory does not require starting any resident plug-in, even for the original setup.
        const addon = await readSandboxManifest(addonDir)
        if (addon.extendsIds?.length !== 1) return { ...deepFailure(DeepReason.SingleBase), ...inactive }
        const base = await findSandboxBase(deps.forsionHome(), addon.extendsIds[0])
        if (!base || (!dir && (child?.manifest.pluginId !== addon.pluginId || child.addon?.folder !== base.folder))) {
          return { ...deepFailure(DeepReason.Unreadable), ...inactive }
        }
        const { runDeepTrial } = await import('./addonDeepTrial')
        return { ...await runDeepTrial(addonDir, addon.pluginId, base.dir, runTrialSide), ...inactive }
      } catch { return { ...deepFailure(DeepReason.Unreadable), ...inactive } }
    }),
    /** 停掉并清掉这个插件的槽位目录(<forsionHome>/<槽位>/<插件 id>);只删核过真实路径的。起之前也调一次(上次跑挂了留下的不算数)。 */
    wipe: (pluginId: string): Promise<boolean> => serial(async () => {
      // 子进程真退出了才删(还在跑的会接着往槽位里写;下一轮也不能和它叠着)
      if (!(await stop()) || [...lingering].some((x) => !x.exited)) return false
      const home = deps.forsionHome()
      const paths = sandboxPaths(home, pluginId, folder)
      if (!isSandboxRoot(home, paths.root, folder)) return false
      // 父目录(<home>/<槽位>)在的话必须就是它自己、不是软链出去的:不然「槽位不在」时调用方接着往里拷,就拷到链出去的那头了
      if (await lstat(join(home, folder)).then(() => true, () => false)) {
        const base = await realpath(join(home, folder)).catch(() => null)
        const homeReal = await realpath(home).catch(() => null)
        if (!base || !homeReal || base !== join(homeReal, folder)) return false
      }
      const there = await lstat(paths.root).then(() => true, () => false)
      if (!there) return true
      if (!(await insideSandbox(home, paths, [], folder))) return false
      await rm(paths.root, { recursive: true, force: true })
      return true
    }),
    openStage,
    raw,
    rawNow,
    /** 最近一张截图(右栏卡的缩略图):只给发起这个沙箱的对话。 */
    lastShot: (sessionId?: string): { image: string; at: number } | null => {
      const c = child && !child.exited ? child : null
      return c?.shot && c.shotAt && sessionId && c.sessionId === sessionId ? { image: c.shot, at: c.shotAt } : null
    },
    dispose: () => { disposed = true; clearInterval(idle); return serial(() => stop()) },
  }
}

export type PluginSandbox = ReturnType<typeof createPluginSandbox>
