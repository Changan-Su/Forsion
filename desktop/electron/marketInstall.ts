/**
 * Market 安装核心:把下载到的 zip 解压到 ~/.tangu/<type>/<slug>/。
 * 只依赖 jszip + fs/path(不 import electron),便于单测路径穿越 / 剥顶层;不碰 I/O 的校验规则在 shared/marketPackage.ts。
 */
import JSZip from 'jszip'
import { createHash } from 'crypto'
import { access, lstat, mkdir, writeFile, readFile, readdir, chmod, mkdtemp, rename, rm } from 'fs/promises'
import { join, dirname, basename } from 'path'
import { effectivePluginId } from '../shared/products'
import { forsionAddonProblem, type ForsionAddonManifest } from '../shared/builtinAddon'
import { verifyBundleSignature } from './bundleSignature'
import { assertMarketplaceRequirements } from '../shared/marketplace'
import { ADDON_AGENTS_REASON, ADDON_ENGINE_ALLOWED_DIRS, ADDON_ENGINE_HALF_REASON, ENGINE_HALF_DIRS, addonEngineHalfProblem, addonUsesVersionProblem, declaresExtends, engineHalfDirs, gateDesktopPlugin, hasEngineHalf, type PluginBundleInfo } from '../shared/amadeus/ipc'
import type { FolderLock, StoreRecord, StoreReinstallRequest, StoreReinstallResult } from './addonRebase'
import type { KeepBeforeResult } from './marketPluginUpdates'
import { compareMarketVersions } from '../shared/marketPluginUpdates'
import {
  MARKET_SUBDIR, MARKET_MANIFEST, isSafeSlug, isJunkPath, computeStripPrefix, safeEntryPath, planZipFiles,
  detectMarketTypeFromNames, toArchiveUrl, downloadCandidates, ZIP_MAGIC, GZIP_MAGIC, hasMagic, ZipPlanError,
} from '../shared/marketPackage'

// 纯校验逻辑(白名单 / slug / 重定根 / 防穿越 / 双类型纠偏 / 镜像候选)住在 shared/marketPackage.ts,
// Android App 的市场安装(mobile/src/plugins/mobileMarket.ts)共用同一份;这里再导出,既有调用方与单测不变。
export { MARKET_SUBDIR, MARKET_MANIFEST, isSafeSlug, isJunkPath, computeStripPrefix, safeEntryPath, toArchiveUrl, downloadCandidates, ZIP_MAGIC, GZIP_MAGIC }

/** 规整版本字符串(去前导 v、去空白);空 → null。 */
function normVer(raw: unknown): string | null {
  const s = String(raw ?? '').trim().replace(/^v/i, '')
  return s || null
}

/**
 * SKILL.md frontmatter 的版本:顶层 `version:`,没有再看 `metadata:` 下缩进的 `version:`(Agent Skills 规范的写法)。
 * ⚠️ 与 server `microserver/market/services/zipVersion.ts` 的 skillField 逐条同口径:服务端读得到、这里读成 null,
 * 这台机器就永远收不到更新提示(2026-10-24 前两边都只认顶层)。
 */
export function skillVersion(text: string): string | null {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  if (!fm) return null
  const top = /(?:^|\n)version\s*:\s*["']?([^"'\n]+)/.exec(fm)
  if (top) return top[1].trim() || null
  const meta = /(?:^|\n)metadata\s*:[ \t]*\r?\n((?:(?:[ \t]+[^\n]*|\r?)(?:\n|$))*)/.exec(fm)?.[1] // 块里的空行照样算块内(YAML 合法)
  const nested = meta && /(?:^|\n)[ \t]+version\s*:\s*["']?([^"'\n]+)/.exec(meta)
  return nested ? nested[1].trim() || null : null
}

/**
 * 读已安装项的版本号(从 manifest),供市场「可更新」检查:
 * skill=SKILL.md frontmatter version(顶层或 metadata.version);plugin=tangu-plugin.json version;agent=config.toml version。读不到 → null。
 */
export async function readInstalledVersion(type: string, dir: string): Promise<string | null> {
  try {
    if (type === 'plugin') {
      return normVer(JSON.parse(await readFile(join(dir, 'tangu-plugin.json'), 'utf8'))?.version)
    }
    if (type === 'space') {
      return normVer(JSON.parse(await readFile(join(dir, 'space.json'), 'utf8'))?.version)
    }
    if (type === 'theme') {
      return normVer(JSON.parse(await readFile(join(dir, 'theme.json'), 'utf8'))?.version)
    }
    if (type === 'amadeus-plugin') {
      return normVer(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))?.version)
    }
    if (type === 'skill') return normVer(skillVersion(await readFile(join(dir, 'SKILL.md'), 'utf8')))
    if (type === 'agent') {
      const m = /(?:^|\n)\s*version\s*=\s*["']([^"'\n]+)["']/.exec(await readFile(join(dir, 'config.toml'), 'utf8'))
      return m ? normVer(m[1]) : null
    }
  } catch { /* manifest 缺失/损坏 → 无版本 */ }
  return null
}

/**
 * 读已安装插件的装载 id(目录名可 ≠ id),供市场「打开设置」直达那个插件自己的设置页。
 * 与两侧装载器同一条规则:Forsion 插件 = effectivePluginId(manifest id 不合法回落目录名);
 * 引擎插件 = tangu-plugin.json 的 kebab id(同 readUserPluginDirs)。非插件类型 / 读不到 → null。
 */
export async function readInstalledPluginId(type: string, dir: string): Promise<string | null> {
  try {
    if (type === 'amadeus-plugin') return effectivePluginId(basename(dir), JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))?.id)
    if (type === 'plugin') {
      const id = JSON.parse(await readFile(join(dir, 'tangu-plugin.json'), 'utf8'))?.id
      return isSafeSlug(id) ? effectivePluginId(basename(dir), id) : null
    }
  } catch { /* manifest 缺失/损坏 → 装载器也不认它 */ }
  return null
}

/**
 * 市场项的安装目录(卸载/探测共用)。**返回 null = 拒绝**,调用方不得自己拼路径。
 *
 * 卸载是删目录的操作,所以这里是安全面:type 必须在 MARKET_SUBDIR 白名单里、slug 必须是
 * 安全 kebab —— 两者任一不合格就返回 null,绝不把未经校验的串拼进 rm 的目标。
 */
export function marketItemDir(home: string, type: string, slug: string): string | null {
  const sub = MARKET_SUBDIR[type]
  if (!sub || !isSafeSlug(slug)) return null
  return join(home, sub, slug)
}

/** 扫用户插件目录,读每个子目录的 tangu-plugin.json,返回 manifest id → 目录名(id 可能 ≠ 目录名)。 */
export async function readUserPluginDirs(pluginsRoot: string): Promise<Array<{ id: string; slug: string }>> {
  let entries
  try { entries = await readdir(pluginsRoot, { withFileTypes: true }) } catch { return [] }
  const out: Array<{ id: string; slug: string }> = []
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue
    try {
      const m = JSON.parse(await readFile(join(pluginsRoot, e.name, 'tangu-plugin.json'), 'utf8'))
      // 只认 kebab id(与 loader/settings/卸载 IPC 同一字符集):非法 id 的插件 loader 也不会加载,不给卸载按钮。
      if (isSafeSlug(m?.id)) out.push({ id: effectivePluginId(e.name, m.id)!, slug: e.name })
    } catch { /* 无/坏 manifest → 跳过 */ }
  }
  return out
}

/** 插件双类型实测判定(规则见 shared/marketPackage.ts 的 detectMarketTypeFromNames):按包内最浅 manifest 纠偏后端 type。 */
export async function detectMarketType(zipBuffer: Buffer, backendType: string): Promise<string> {
  if (backendType !== 'plugin' && backendType !== 'amadeus-plugin') return backendType
  const zip = await JSZip.loadAsync(zipBuffer)
  return detectMarketTypeFromNames(Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name), backendType)
}

/** Check the actual package before creating or replacing any installed directory. */
/** `opts.addonEngine` = 本次启动「拓展的工具和技能」开着(pluginAddonEngineEnabled):拓展包可以带 tangu-plugins/、skills/(agents/ 照拒,
 *  且清单要写够高的 minAppVersion)。不传 = 和以前逐字相同。 */
export async function checkMarketPackage(zipBuffer: Buffer, type: string, appVersion: string, platform: string, protectedIds: ReadonlySet<string> = new Set(), opts: { addonEngine?: boolean } = {}): Promise<void> {
  const zip = await JSZip.loadAsync(zipBuffer)
  const names = MARKET_MANIFEST[type] || []
  const plan = planZipFiles(Object.values(zip.files), names)
  for (const file of plan.filter(f => names.includes(f.rel) && f.rel.endsWith('.json'))) {
    const entry = zip.files[file.name]
    const content = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []; let size = 0
      const stream = entry.nodeStream()
      stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 1024 * 1024) (stream as import('stream').Readable).destroy(new Error('install: manifest too large')); else chunks.push(chunk) })
        .on('error', reject).on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })
    const manifest = JSON.parse(content)
    if (type === 'theme' && manifest.id === 'lovable') throw new Error('install: builtin')
    if (protectedIds.has(manifest.id)) throw new Error('install: builtin')
    if (type === 'amadeus-plugin' && file.rel === 'manifest.json') {
      const problem = forsionAddonProblem(manifest) ?? addonUsesVersionProblem(manifest)
      if (problem) throw new Error(`install: ${problem}`)
    }
    assertMarketplaceRequirements(manifest, appVersion, platform)
    // 插件拓展(manifest extends,2026-12-05+)第 1 期不带引擎那一半:解包之前拒 —— 已发布的旧引擎扫包不看 extends,
    // 文件一落进插件目录它就会照跑(Tangu CLI / TUI 的引擎可以比桌面旧)。方案 4.10、检查第 9 条。
    if (type === 'amadeus-plugin' && file.rel === 'manifest.json' && declaresExtends(manifest) && hasEngineHalf(plan.map((f) => f.rel))) {
      // 「拓展的工具和技能」开着:只收 tangu-plugins/ 与 skills/,清单要写够高的 minAppVersion(addonEngineHalfProblem)
      const problem = opts.addonEngine ? addonEngineHalfProblem(manifest, engineHalfDirs(plan.map((f) => f.rel)), true) : ADDON_ENGINE_HALF_REASON
      if (problem) throw new Error(`install: ${problem}`)
    }
  }
}

/**
 * 商店装拓展之前看一眼目标目录(插件拓展,2026-12-05+)。解包是原地覆盖,上一版留下的文件不会被删:
 * 一个装着的普通插件原地「更新」成拓展,它的 main.js 会被当成拓展的代码、引擎那一半旧引擎照跑(12-05 评审)。所以:
 *  · 目标目录顶层有 tangu-plugins/、skills/、agents/(不分大小写)→ 不装;「拓展的工具和技能」开着时只拒 agents/,
 *    带 tangu-plugins/、skills/ 的那份由 writeStorePlugin 整目录替换(engineSwap);
 *  · 目标目录里装着的不是拓展(或清单读不出来)→ 不装,先卸再装。
 * 读不到目标目录(不是「不存在」)= 不知道,也不装。来的包不是拓展的放过,除非装着的是带 tangu-plugins/、skills/ 的拓展(先卸再装)。
 */
/** 装着的拓展带工具 / 技能、来的包却不是拓展:不原地覆盖,先卸再装(见 assertAddonInstallTarget)。来的也是拓展时由 writeStorePlugin 整目录替换。 */
export const ADDON_ENGINE_IN_PLACE_REASON = 'install: an add-on that carries tools or skills cannot be updated in place by a release that is no longer an add-on; uninstall it first'
export async function assertAddonInstallTarget(zipBuffer: Buffer, dest: string, opts: { addonEngine?: boolean } = {}): Promise<void> {
  const zip = await JSZip.loadAsync(zipBuffer)
  const entry = planZipFiles(Object.values(zip.files), MARKET_MANIFEST['amadeus-plugin'] || []).find((f) => f.rel === 'manifest.json')
  let incoming: unknown
  try { incoming = entry ? JSON.parse(await zip.files[entry.name].async('string')) : null } catch { incoming = null } // 清单好坏 checkMarketPackage 判过
  if (!incoming || typeof incoming !== 'object' || !declaresExtends(incoming as { extends?: unknown })) {
    // 来的不是拓展,但装着的是带工具 / 技能的拓展(第 5 期第 7 步):原地解包不删旧文件,上一版的 tangu-plugins/、skills/ 会留下来、
    // 被引擎当普通捆绑包装上(不再经点名)。同样先卸再装。装着的那份读不出 = 不知道,也不装。
    await assertNoAddonEngineHalfLeft(dest)
    return
  }
  let names: string[]
  try {
    names = await readdir(dest)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return
    throw new Error('install: the installed copy could not be read')
  }
  if (!opts.addonEngine) {
    if (names.some((n) => ENGINE_HALF_DIRS.includes(n.toLowerCase()))) throw new Error(`install: ${ADDON_ENGINE_HALF_REASON}`)
  } else {
    // 「拓展的工具和技能」开着:agents/ 照拒;装着的那份已经带 tangu-plugins/ 或 skills/ 也不原地覆盖
    // (解包不删旧文件,新版删掉的工具 / 技能会留在那里接着被引擎装上),先卸再装
    // 装着的那份已经带 tangu-plugins/ 或 skills/:不原地解包,由 writeStorePlugin 整目录替换(engineSwap,解包不删旧文件,新版删掉的工具 / 技能会留下)
    if (names.some((n) => ENGINE_HALF_DIRS.includes(n.toLowerCase()) && !ADDON_ENGINE_ALLOWED_DIRS.includes(n.toLowerCase()))) throw new Error(`install: ${ADDON_AGENTS_REASON}`)
  }
  if (!names.includes('manifest.json')) return
  let current: unknown
  try { current = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')) } catch { throw new Error('install: the installed copy could not be read') }
  if (!current || typeof current !== 'object' || !declaresExtends(current as { extends?: unknown })) {
    throw new Error('install: an installed plugin cannot be turned into an add-on in place; uninstall it first')
  }
}

/**
 * 装着的那份是带 tangu-plugins/ 或 skills/(不分大小写)的拓展 → 要整目录替换(writeStorePlugin 的 engineSwap)。
 * 不存在 = 不是;装着的是普通插件(清单没写 extends,捆绑包可以带自己的引擎那一半)= 不是,照旧原地解包。
 * 带这两个目录却读不出清单 = 不知道里面是什么,不装(读失败 ≠ 空)。目录不在、旁边却有上次整目录替换没换完留下的
 * .<目录名>.previous(两次改名之间退出了):先把它挪回原位再判,不当成没装。
 */
async function installedEngineHalf(dest: string): Promise<boolean> {
  const unreadable = () => new Error('install: the installed copy could not be read')
  let names: string[]
  try { names = await readdir(dest) } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw unreadable()
    const backup = join(dirname(dest), `.${basename(dest)}.previous`)
    const left = await lstat(backup).then(() => true, (e2: NodeJS.ErrnoException) => { if (e2?.code === 'ENOENT') return false; throw unreadable() })
    if (!left) return false
    await rename(backup, dest)
    try { names = await readdir(dest) } catch { throw unreadable() }
  }
  if (!names.some((n) => ADDON_ENGINE_ALLOWED_DIRS.includes(n.toLowerCase()))) return false
  let m: unknown
  try { m = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')) } catch { throw unreadable() }
  return !!m && typeof m === 'object' && declaresExtends(m as { extends?: unknown })
}

/**
 * 商店换上带工具 / 技能的拓展前,对解出来的那一份做的核对(writeStorePlugin 的 engineSwap):清单读得出、仍是拓展,
 * 过桌面装载器的整道门禁(「拓展的工具和技能」开着那一路:agents/ 拒、minAppVersion 不够拒),读不出一律拒。
 * 和沙箱「安装到我的 Forsion」同一套判法(sandboxAddonInstall.ts),只是来的包不带工具和技能也照装(新版去掉了引擎那一半)。
 */
export async function assertStagedAddon(staging: string, o: { appVersion: string | null; selfId: string | null; addons: boolean }): Promise<void> {
  let m: Record<string, unknown>
  try {
    const v: unknown = JSON.parse(await readFile(join(staging, 'manifest.json'), 'utf8'))
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object')
    m = v as Record<string, unknown>
  } catch { throw new Error('install: invalid manifest') }
  if (!declaresExtends(m)) throw new Error(ADDON_ENGINE_IN_PLACE_REASON)
  // 入口:和装载器同一条(写了 main 就得有;没写 main 时,捆绑包或没有 main.js 的拓展可以不带)
  const entry = await lstat(join(staging, typeof m.main === 'string' && m.main ? m.main : 'main.js')).catch((e: NodeJS.ErrnoException) => e)
  if (entry instanceof Error || !entry.isFile()) {
    if (entry instanceof Error && pluginReadFailed(entry)) throw new Error('install: the package could not be read')
    let bundle: boolean
    try { bundle = !!(await readPluginBundle(staging, { strict: true })) } catch { throw new Error('install: the package could not be read') }
    if (!pluginEntryOptional(m, { bundle, missing: entry instanceof Error && (entry as NodeJS.ErrnoException).code === 'ENOENT' })) throw new Error('install: plugin entry missing')
  }
  let gate: Awaited<ReturnType<typeof gateInstalledPlugin>>
  try {
    gate = await gateInstalledPlugin(staging, m, o.appVersion, { addons: o.addons, ...(o.selfId ? { selfId: o.selfId } : {}), strict: true, addonEngine: true })
  } catch { throw new Error('install: the package could not be read') }
  if (gate.blocked || gate.reason) throw new Error(`install: ${gate.reason ?? `incompatible plugin (${gate.blocked})`}`)
}

/** 目标目录装着一个带引擎那一半的拓展 → 不原地覆盖(ADDON_ENGINE_IN_PLACE_REASON)。不存在 = 放过;读不出 = 拒。 */
async function assertNoAddonEngineHalfLeft(dest: string): Promise<void> {
  let names: string[]
  try { names = await readdir(dest) } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return
    throw new Error('install: the installed copy could not be read')
  }
  if (!names.some((n) => ENGINE_HALF_DIRS.includes(n.toLowerCase())) || !names.includes('manifest.json')) return
  let current: unknown
  try { current = JSON.parse(await readFile(join(dest, 'manifest.json'), 'utf8')) } catch { throw new Error('install: the installed copy could not be read') }
  if (current && typeof current === 'object' && declaresExtends(current as { extends?: unknown })) throw new Error(ADDON_ENGINE_IN_PLACE_REASON)
}

/**
 * 拓展包顶层带没带引擎那一半(tangu-plugins/、skills/、agents/,不分大小写)。按顶层名判:已发布的旧引擎不看 extends,
 * 文件一落进插件目录就照跑。读不到目录 = 不知道,按带着处理(拒)。spaces/ 是主进程读的,不算。
 * 桌面装载器(amadeus/ipc.ts)和商店更新器(marketPluginUpdates.ts)共用这一个。
 */
export async function engineHalfIn(dir: string, opts: { strict?: boolean } = {}): Promise<boolean> {
  try {
    return (await readdir(dir)).some((n) => ENGINE_HALF_DIRS.includes(n.toLowerCase()))
  } catch (e) {
    // 恢复时需区分读失败和确实带引擎目录。装载器沿用默认拒载。
    if (opts.strict) throw e
    return true
  }
}

/**
 * 拓展包顶层带了哪几个引擎目录(小写;口径同 engineHalfIn)。读不到目录 = 不知道 → null(strict 时照抛)。
 * 只给「拓展的工具和技能」开着的那条路用(gateInstalledPlugin 的 addonEngine、开发副本装载器、适配的副本核对);engineHalfIn 不变。
 */
export async function engineHalfDirsIn(dir: string, opts: { strict?: boolean } = {}): Promise<string[] | null> {
  try {
    return [...new Set((await readdir(dir)).map((n) => n.toLowerCase()).filter((n) => ENGINE_HALF_DIRS.includes(n)))]
  } catch (e) {
    if (opts.strict) throw e
    return null
  }
}

/** 判断副本能否被替换或清扫时，仅有路径缺失能当作「没有」。解析和校验失败没有 errno。 */
export function pluginReadFailed(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && code !== 'ENOENT' && code !== 'ENOTDIR'
}

/**
 * 桌面装载器对一个装着的 Forsion 插件文件夹的门禁:gateDesktopPlugin(api / 最低版本 / extends 写得对、最多两个原插件、
 * 叠两个的不写 overlay)+ 拓展包顶层不带引擎那一半(engineHalfIn)。已安装装载器、开发副本装载器(amadeus/ipc.ts)和商店更新器的
 * 暂存 / 换上 / 回退(marketPluginUpdates.ts)都走这一个,别各写一份(12-12 返修 E,R1 P1-4)。`addons` = 本次启动的「插件拓展」开关。
 */
export async function gateInstalledPlugin(
  dir: string,
  m: ForsionAddonManifest,
  appVersion: string | null,
  opts: { addons: boolean; selfId?: string; strict?: boolean; addonEngine?: boolean; local?: boolean; rescue?: boolean },
): Promise<ReturnType<typeof gateDesktopPlugin>> {
  // 「拓展的工具和技能」开着(只有桌面装载器传):按顶层引擎目录判,只收 tangu-plugins/ 与 skills/ 且 minAppVersion 够高
  if (opts.addonEngine && declaresExtends(m)) {
    return gateDesktopPlugin(m, appVersion, { ...opts, engine: { dirs: await engineHalfDirsIn(dir, { strict: opts.strict }) } })
  }
  return gateDesktopPlugin(m, appVersion, { ...opts, engineHalf: declaresExtends(m) && await engineHalfIn(dir, { strict: opts.strict }) })
}

/**
 * 捆绑包(bundle)内嵌内容清点:标志文件识别,manifest 无新增字段。引擎插件取 tangu-plugin.json 的真 id
 * (目录名可与 id 不同;启停级联/引擎列表去重都按 id 对齐),其余三类取目录名 slug。点开头的子目录不算。
 * 桌面已安装装载器(amadeus/ipc.ts)和商店更新器认「是不是捆绑包」都用这一个,别各写一份:更新器以前另有一套认法(认点开头的子目录),
 * 会把装载器拒载的包换上去(12-12 返修 E 第二轮第 9 条,A7)。
 */
export async function readPluginBundle(pdir: string, opts: { strict?: boolean } = {}): Promise<PluginBundleInfo | undefined> {
  const checkRead = (e: unknown) => { if (opts.strict && pluginReadFailed(e)) throw e }
  const subDirs = async (sub: string): Promise<string[]> => {
    try {
      return (await readdir(join(pdir, sub), { withFileTypes: true }))
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
    } catch (e) {
      checkRead(e)
      return [] // 子目录不存在 = 该类内容为空
    }
  }
  const withMarker = async (sub: string, marker: string): Promise<string[]> => {
    const out: string[] = []
    for (const name of await subDirs(sub)) {
      try { await access(join(pdir, sub, name, marker)); out.push(name) } catch (e) { checkRead(e) }
    }
    return out.sort()
  }
  const enginePlugins: string[] = []
  for (const name of await subDirs('tangu-plugins')) {
    try {
      const m = JSON.parse(await readFile(join(pdir, 'tangu-plugins', name, 'tangu-plugin.json'), 'utf8')) as { id?: string }
      enginePlugins.push(m.id || name)
    } catch (e) { checkRead(e) } // 无/坏 manifest 跳过(引擎侧同样不认)
  }
  enginePlugins.sort()
  const [agents, skills, spaces] = await Promise.all([
    withMarker('agents', 'config.toml'),
    withMarker('skills', 'SKILL.md'),
    withMarker('spaces', 'space.json'),
  ])
  return enginePlugins.length || agents.length || skills.length || spaces.length
    ? { dir: basename(pdir), enginePlugins, agents, skills, spaces }
    : undefined
}

/**
 * 代码入口可以没有(读出来是空代码,setup 什么都不做):没写 main,且是捆绑包,或是拓展、入口文件确实不存在(只有「不存在」算没有,
 * 别的读失败照样是读失败)。写了 main 的读不到一律不行。桌面装载器和商店更新器同一条(R1 P1-4)。
 */
export function pluginEntryOptional(m: { main?: unknown; extends?: unknown }, o: { bundle: boolean; missing: boolean }): boolean {
  return !m.main && (o.bundle || (declaresExtends(m) && o.missing))
}

/**
 * 插件家族装完之后:清掉同 slug 在「另一插件目录」里那份**误装的旧副本**(修复前 Forsion 插件被装进引擎位等),消除双份。
 * 只在「对方类型的清单确实不存在(ENOENT)」时删:读到 = 恰好同 slug 的另一个合法插件,保留;别的读错(EACCES / EIO / 锁定)= 不知道,保留。
 * 判定和删除包在对方文件夹那把锁里(键 `<对方目录>/<slug>`,和「让 Tangu 适配」的换上 / 换回、商店重装、回退、卸载同一把):
 * 不拿锁时,对方正被挪开换新的那一刻读到 ENOENT,等删的时候新的已经落进来,合法插件就被删了(12-12 返修 E,R1 P1-1)。
 * 返回删没删。
 */
export async function removeStaleCrossTypeCopy(home: string, effType: string, slug: string, lock: FolderLock): Promise<boolean> {
  if ((effType !== 'plugin' && effType !== 'amadeus-plugin') || !isSafeSlug(slug)) return false
  const otherType = effType === 'plugin' ? 'amadeus-plugin' : 'plugin'
  const otherDir = join(home, MARKET_SUBDIR[otherType], slug)
  return lock(`${MARKET_SUBDIR[otherType]}/${slug}`, async () => {
    const stale = await readFile(join(otherDir, MARKET_MANIFEST[otherType][0]), 'utf8')
      .then(() => false, (e: NodeJS.ErrnoException) => e?.code === 'ENOENT')
    if (stale) await rm(otherDir, { recursive: true, force: true }).catch(() => {})
    return stale
  })
}

/** 「让 Tangu 适配」那一面(addonRebase.ts)里商店安装要用的两样。 */
export interface StoreAddonRebase {
  storeRecord(folder: string): Promise<StoreRecord>
  storeReinstall(req: StoreReinstallRequest): Promise<StoreReinstallResult>
}

/**
 * 手动安装交给 writeStorePlugin 的 keepBefore:incoming = writeStorePlugin 拿来比过的包内清单版本(给了就用它,和比的是同一个);
 * 没给(没比过:开关关着 / 不是拓展)= 照以前用商店目录里的版本。
 */
export function storeKeepBefore<R>(keep: (type: string, slug: string, incoming: string | null | undefined, replace: boolean) => Promise<R>, type: string, slug: string, listed: string | null | undefined) {
  return (replace: boolean, incoming?: string): Promise<R> => keep(type, slug, incoming === undefined ? listed : incoming, replace)
}

/** 记录读不全(不知道有没有换上过)时同版本重装留不了底:这次不装、装着的那份一字不动(R1 P0-1)。渲染层照原文显示;这一句是给它认的码。 */
export const ADDON_KEEP_FAILED = 'install: the installed copy could not be kept, so nothing was replaced'
/** 手动安装的两种插件共用此错误前缀。按规则无需留版的结果仍允许解压。 */
export const PLUGIN_KEEP_FAILED = 'install: the installed version could not be kept, so nothing was replaced'
export function assertKeptBefore(result: KeepBeforeResult | void): void {
  if (result && !result.kept && (result.why === 'unreadable' || result.why === 'failed')) {
    throw new Error(`${PLUGIN_KEEP_FAILED} (${result.why})`)
  }
}

/**
 * 商店装 Forsion 插件写目录这一步(插件拓展,商店那一侧第 1 件,2026-12-11)。调用方拿着这个文件夹的锁
 * (和「让 Tangu 适配」的换上 / 换回排同一个队,addonRebase.ts folderLock)。
 * rebase 不给(插件拓展关着 / 没有那一面)、来的包或装着的不是拓展、这个文件夹没换上过(作业记录读得全、一条都没有)
 * → keepBefore(false) 把装着的那一版留进版本库,留版失败时停止,否则原地解压。
 * 有换上过的作业(或记录读不全 = 不知道,宁可多留一份底):
 *  - 同版本(重新安装;装着的读不出版本、或版本号比不了也算 = 不知道)→ 装着的那份进留底槽、整目录换成商店的包(storeReinstall),「退回重装前」放回;
 *    留底失败一律不回落原地解压:记录读不全时(这个文件夹不是 market-、认不准摘要、换到一半挪回了原样都算)报 ADDON_KEEP_FAILED,
 *    读得全时原样报 storeReinstall 的错;目录都不动(12-12 返修 E,R1 P0-1:以前 unknown 时回落原地解压,本机改过的文件被盖掉);
 *  - 不同版本(手动更新)→ 照常原地解压,装着的那份进旧版;它此刻正是换上的副本('adapted')时,版本库里同版本号已有的那份换成它
 *    (本机适配的进旧版;不是副本时不换,别拿商店原版盖掉版本库里留着的适配那份)。
 * records = 渲染层此刻的本机记录原文(调用方已按这个拓展筛过),只跟着留底走。
 * keepBefore 的第二个参数 = 比过的包内清单版本(只在比过时给;storeKeepBefore 据此判「同版本不留」,和这里比的是同一个)。
 */
export async function writeStorePlugin(o: {
  buf: Buffer
  dest: string
  slug: string
  keepBefore(replace: boolean, incoming?: string): Promise<KeepBeforeResult | void>
  rebase?: StoreAddonRebase | null
  records?: Record<string, string | null> | null
  isBuiltin(id: string): boolean
  /** 「拓展的工具和技能」开着时给:装着的那份带 tangu-plugins/ 或 skills/ → 不原地解包,解到旁边、过这道核对再整目录换上
   *  (原地解包不删旧文件,上一版的工具 / 技能会留下来接着被引擎装上)。关着不给(assertAddonInstallTarget 已经拒了)。 */
  engineSwap?: ((staging: string) => Promise<void>) | null
}): Promise<{ files: number; kept?: { jobId: string; records: Record<string, string | null> | null; adapted: boolean } }> {
  const manifests = MARKET_MANIFEST['amadeus-plugin'] || []
  const swap = o.engineSwap && await installedEngineHalf(o.dest) ? o.engineSwap : null
  const plain = async (replace: boolean, incoming?: string): Promise<{ files: number }> => {
    assertKeptBefore(await o.keepBefore(replace, incoming))
    return { files: await installMarketZip(o.buf, o.dest, manifests, swap ? { check: swap } : {}) }
  }
  if (!o.rebase) return plain(false)
  const zip = await JSZip.loadAsync(o.buf)
  const entry = planZipFiles(Object.values(zip.files), manifests).find((f) => f.rel === 'manifest.json')
  let incoming: Record<string, unknown> | null = null
  try { const v = entry ? JSON.parse(await zip.files[entry.name].async('string')) : null; incoming = v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { /* 清单好坏 checkMarketPackage 判过 */ }
  let installed: Record<string, unknown> | null = null
  try { const v = JSON.parse(await readFile(join(o.dest, 'manifest.json'), 'utf8')); installed = v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { /* 没装 / 读不出:assertAddonInstallTarget 已经挡过读不出的 */ }
  if (!incoming || !installed || !declaresExtends(incoming) || !declaresExtends(installed)) return plain(false)
  const record = await o.rebase.storeRecord(o.slug)
  if (record === 'no') return plain(false)
  const version = normVer(incoming.version)
  const before = normVer(installed.version)
  // 同版本按商店更新器的口径比(1.0 = 1.0.0),和 keepBeforeInstall 判「同版本不留」的那一处一致;
  // 比不了(如 1.0.0.1)= 不知道是不是同版本:和读不出版本一样走留底重装,不按字面判成不同版本后原地盖
  const cmp = version && before ? compareMarketVersions(version, before) : null
  if (version && before && cmp !== null && cmp !== 0) return plain(record === 'adapted', version)
  const addonId = effectivePluginId(o.slug, incoming.id)
  if (!addonId || o.isBuiltin(addonId)) throw new Error('install: builtin')
  if (typeof incoming.id !== 'string' || !version) throw new Error('install: invalid manifest')
  let files = 0
  let r: StoreReinstallResult
  try {
    r = await o.rebase.storeReinstall({
      folder: o.slug, addonId, packageId: incoming.id, name: typeof incoming.name === 'string' ? incoming.name : incoming.id, version,
      // 同版本重装本机适配过的、带工具 / 技能的拓展:解出来的那一份同样先过 engineSwap 那道核对
      extract: async (dir) => { files = await extractZipToDir(o.buf, dir, manifests); if (swap) await swap(dir) },
      records: o.records ?? null,
    })
  } catch (e) {
    // 不回落原地解压:记录读不全 = 不知道这份是不是本机适配过的,原地解压会把它盖掉(读失败 ≠ 空)。storeReinstall 报错时目录没动
    // ('source' / 'digest' 在动目录之前、'untouched' 挪回了原样、'slot' 留底槽写不进),只有 'moved' 例外:装着的那份挪开了、
    // 正在作业的留底里(下次启动挪回)—— 那条不包「什么都没换」,原样报(返修 E 第二轮第 8 条)。code 照带着,渲染层认 message 里的码
    const code = (e as { code?: unknown })?.code
    if (record === 'unknown' && code !== 'moved') throw Object.assign(new Error(`${ADDON_KEEP_FAILED}: ${(e as Error)?.message ?? String(e)}`), { code })
    throw e
  }
  return r.kept ? { files, kept: { jobId: r.jobId, records: r.records, adapted: r.adapted } } : { files }
}

/** 解压 zip 到 destRoot(manifest 感知重定根 + 防穿越)。返回写入文件数。遇到穿越 / 绝对路径条目直接抛错(写盘之前)。
 *  计划按包里的**原名**判(planZipFiles 看 jszip 的 unsafeOriginalName):jszip 读包时会把 `../main.js`、`/main.js`
 *  规整成 `main.js`,只看规整名就会把它当普通文件照装。 */
export async function extractZipToDir(zipBuffer: Buffer, destRoot: string, manifestNames: string[] = []): Promise<number> {
  const zip = await JSZip.loadAsync(zipBuffer)
  let plan: ReturnType<typeof planZipFiles>
  try {
    plan = planZipFiles(Object.values(zip.files), manifestNames)
  } catch (e) {
    if (!(e instanceof ZipPlanError)) throw e
    throw new Error(e.code === 'traversal' ? `压缩包含非法路径: ${e.entry}` : '压缩包为空或无有效文件')
  }
  await mkdir(destRoot, { recursive: true })
  for (const { name, rel } of plan) {
    const out = join(destRoot, rel)
    await mkdir(dirname(out), { recursive: true })
    const f = zip.files[name]
    await writeFile(out, Buffer.from(await f.async('arraybuffer')))
    // Fresh update directories must retain helper executable bits from ZIP/npm archives.
    // Only ordinary permission bits are copied; archive setuid/setgid bits never survive.
    const mode = typeof f.unixPermissions === 'string' ? parseInt(f.unixPermissions, 8) : f.unixPermissions
    if (typeof mode === 'number' && Number.isFinite(mode)) await chmod(out, mode & 0o777)
  }
  return plan.length
}

// A Store installation has its own stable folder. The optional Health bundle is signed with the
// same pinned key as its standalone Tangu reader (extensions/health-public.pem).
export const HEALTH_STORE_SLUG = 'market-8d6fac48-fb63-483a-a8cb-5603a8ca1c8a'
const healthSigningKey = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAD/PpmoFRiTaTNHAVZMoAUzzMNHu35Ei5WryLcREq0Yc=\n-----END PUBLIC KEY-----\n'
const isHealthSlug = (slug: string) => slug === HEALTH_STORE_SLUG || slug === 'forsion-health'

export async function checkHealthStoreDirectory(slug: string, dir: string): Promise<void> {
  if (!isHealthSlug(slug)) return
  const required = ['manifest.json', 'main.js', 'spaces/health/space.json', 'tangu-plugins/health-reader/tangu-plugin.json', 'tangu-plugins/health-reader/index.mjs']
  const verdict = await verifyBundleSignature(dir, healthSigningKey, required)
  if (!verdict.ok) throw new Error(`install: health signature: ${verdict.reason}`)
  const signed = new Set([...verdict.files, 'SIGNATURE'])
  async function checkFiles(rel: string): Promise<void> {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const name = rel ? rel + '/' + entry.name : entry.name
      if (entry.isDirectory()) await checkFiles(name)
      else if (!entry.isFile() || !signed.has(name)) throw new Error('install: unsigned Health file')
    }
  }
  await checkFiles('')
}

export async function installMarketZip(bytes: Buffer, dest: string, manifests: string[], opts: { check?: (staging: string) => Promise<void> } = {}): Promise<number> {
  const slug = basename(dest)
  const health = isHealthSlug(slug)
  if (!health && !opts.check) return extractZipToDir(bytes, dest, manifests)
  // 整目录替换:解到同级的点目录(装载器跳过点目录)、核过再换上;换不上就把装着的那份挪回
  const parent = dirname(dest)
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(join(parent, health ? '.health-install-' : `.${slug}.installing-`))
  const backup = join(parent, '.' + slug + '.previous')
  try {
    const files = await extractZipToDir(bytes, staging, manifests)
    if (health) await checkHealthStoreDirectory(slug, staging)
    if (opts.check) await opts.check(staging)
    // Restore an interrupted swap before retrying. Both names are on the same filesystem.
    const exists = async (dir: string) => readdir(dir).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
      return false
    })
    if (await exists(backup)) {
      // 拓展那一路不删:上次换完却没清掉的那份挪到一边留着(不知道它是不是唯一一份)
      if (await exists(dest)) await (health ? rm(backup, { recursive: true }) : rename(backup, `${backup}-${Date.now()}`))
      else await rename(backup, dest)
    }
    const had = await exists(dest)
    if (had) await rename(dest, backup)
    try { await rename(staging, dest) } catch (err) {
      if (had) await rename(backup, dest)
      throw err
    }
    // 新的已经在位:旧的那份删不掉不算装失败(装载器跳过点目录),记一笔
    if (had) await rm(backup, { recursive: true }).catch((err) => { if (health) throw err; console.warn(`[market] could not remove ${backup}:`, err) })
    return files
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

// ── 下载:候选地址 + 每个候选的连接/断流超时 + 字节进度 ──
// 中国大陆直连 GitHub 的典型失败不是「快速报错」而是 SYN 挂起 / 慢到断流:没有超时,「换下一个地址」永远轮不到。
// fetch 由调用方注入:主进程给 github 源传 electron `net.fetch`(Chromium 网络栈,认系统代理),
// Node 的全局 fetch 不认系统代理 —— 挂着 VPN(系统代理模式)也照样直连被墙。

export interface DownloadProgress { attempt: number; attempts: number; host: string; received: number; total: number | null }

/** 全部候选都失败:message 只含主机名与原因码(语言中立),界面层自己套中英文案。 */
export class DownloadFailed extends Error {
  constructor(readonly attempts: Array<{ host: string; reason: string }>) {
    super(attempts.map((a) => `${a.host}: ${a.reason}`).join(' · '))
  }
}

type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<Response>

// 两个 env 既是单测把超时压到毫秒级的旋钮,也是现场排障(极慢网络)调宽的旋钮。
const connectMs = (): number => Number(process.env.FORSION_MARKET_CONNECT_TIMEOUT_MS) || 15_000 // 到响应头为止
const stallMs = (): number => Number(process.env.FORSION_MARKET_STALL_TIMEOUT_MS) || 20_000 // 下载中多久没新字节算断流
const MAX_ZIP_BYTES = 200 * 1024 * 1024

function hostOf(url: string): string {
  try { return new URL(url).host } catch { return url.slice(0, 60) }
}

/**
 * SRI(`sha256-<base64>` 等,可多值空格分隔)校验:任一对上即可;一个都不认识的算法 → false(拒装,不退到不校验)。
 * 商店给锁版 GitHub 条目下发过审那份包的哈希(服务端 `pinned_integrity`),同手机端 mobileMarket.ts 的 matchesIntegrity。
 */
export function matchesIntegrity(bytes: Buffer, integrity: string): boolean {
  for (const token of integrity.trim().split(/\s+/)) {
    const m = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(token)
    if (m && createHash(m[1]).update(bytes).digest('base64') === m[2]) return true
  }
  return false
}
/**
 * 商店 /install 回包里要核的过审哈希:非 npm 来源(锁版 GitHub 直连,或大陆镜像回的 `source: 'zip'`)带了字符串 integrity 就核。
 * npm 的 integrity 在 npmTarballToZip 里对 .tgz 核,这里不重复;没给(老服务端 / 存量条目)= null,照旧不核。
 */
export function packageIntegrityOf(info: { source?: unknown; integrity?: unknown }): string | null {
  return info.source !== 'npm' && typeof info.integrity === 'string' && info.integrity.trim() ? info.integrity : null
}
/** 有候选下到了、却和服务端给的哈希对不上时,downloadZip 抛的原因码(界面层套文案,见 marketSourceErrors.ts)。 */
export const INTEGRITY_MISMATCH = 'install: package integrity mismatch'

/** 依次尝试候选,返回第一个完整下载到的归档(缺省 zip;传 GZIP_MAGIC 下 .tgz)。每个候选:响应头超时 + 断流超时 +
 *  大小上限 + 魔数(代理站被限流时常回 200 的 HTML 页面,不认魔数就会拿它去解压、把能用的下一个候选错过)。
 *  `integrity`:服务端给的 SRI。给了就逐个核对,对不上换下一个候选;都没过且至少一个是对不上 → 抛 INTEGRITY_MISMATCH(不当成网络问题)。 */
export async function downloadZip(
  urls: string[],
  fetchFn: FetchFn,
  onProgress: (p: DownloadProgress) => void = () => {},
  magic: readonly number[] = ZIP_MAGIC,
  integrity?: string | null,
): Promise<Buffer> {
  const failed: Array<{ host: string; reason: string }> = []
  for (const [i, url] of urls.entries()) {
    const host = hostOf(url)
    const ac = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // 超时既让 race 落败、又 abort 请求:不指望 fetch 实现把 abort 传进 body 流(net.fetch 与 Node fetch 行为不一)。
    // 先 reject 再 abort —— 反过来 fetch 的 AbortError 可能先落定,原因码就成了 aborted 而不是 timeout。
    const deadline = (ms: number, reason: string): Promise<never> => new Promise((_, reject) => {
      clearTimeout(timer)
      timer = setTimeout(() => { reject(new Error(reason)); ac.abort() }, ms)
    })
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    try {
      onProgress({ attempt: i + 1, attempts: urls.length, host, received: 0, total: null })
      const res = await Promise.race([fetchFn(url, { signal: ac.signal }), deadline(connectMs(), 'timeout')])
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const total = Number(res.headers.get('content-length')) || null // codeload / 代理站常不给长度 → 界面显示已收字节
      reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let received = 0
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), deadline(stallMs(), 'stalled')])
        if (done) break
        received += value.byteLength
        if (received > MAX_ZIP_BYTES) throw new Error('too large')
        chunks.push(value)
        onProgress({ attempt: i + 1, attempts: urls.length, host, received, total })
      }
      const buf = Buffer.concat(chunks)
      if (!hasMagic(buf, magic)) throw new Error(magic === ZIP_MAGIC ? 'not a zip' : 'unexpected content')
      if (integrity && !matchesIntegrity(buf, integrity)) throw new Error('integrity mismatch')
      return buf
    } catch (e) {
      const cause = (e as { cause?: { code?: string; message?: string } })?.cause // Node fetch 把真原因(ECONNRESET 等)藏在 cause 里
      failed.push({ host, reason: cause?.code || cause?.message || (e as Error)?.message || String(e) })
      reader?.cancel().catch(() => {})
      ac.abort()
    } finally {
      clearTimeout(timer)
    }
  }
  // 下到了却不是商店审过的那份:安全拒装,不报成「网络不通」(界面不该再附开代理 / 开镜像那条指引)。
  if (failed.some((f) => f.reason === 'integrity mismatch')) throw new Error(INTEGRITY_MISMATCH)
  throw new DownloadFailed(failed)
}

/** Caller holds the marketplace queue and the destination folder lock. No replace or repair in onboarding. */
export async function assertNewPluginFolder(home: string, slug: string): Promise<void> {
  if (!isSafeSlug(slug)) throw new Error('install: invalid plugin slug')
  for (const type of ['amadeus-plugin', 'plugin']) {
    const parent = join(home, MARKET_SUBDIR[type])
    const names = type === 'amadeus-plugin' && isHealthSlug(slug) ? [slug, '.' + slug + '.previous'] : [slug]
    for (const name of names) {
      try { await lstat(join(parent, name)) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      throw new Error('install: already present')
    }
  }
}
