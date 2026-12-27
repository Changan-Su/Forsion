/**
 * 随 App 内置的 Forsion 插件捆绑包(bundle)—— 启动早期播种进 `<home>/plugins/<id>/`。
 *
 * 为什么是「播种」而不是「加第二个搜索根」:桌面(readExternalPlugins)与引擎(bundles.ts)都只认
 * `<home>/plugins` 这一个根,卸载/级联/Space 归属/技能扫描全部挂在它上面。多一个根 = 每一处都要再学一遍;
 * 播种一次,读取侧零改动。「内置与外置的唯一区别是提前装好了」(mindmap 迁出时的原则)在这里是字面意思。
 *
 * 替换规则只看版本号(manifest.version,cmpVersion):
 *   · 目标不存在            → 装
 *   · 随包版本 > 已装版本   → 原子替换(staging + rename,失败回滚,绝不留空壳 —— 空壳会被宿主扫到,比没装更糟)
 *   · 其余(相同 / 已装更新) → 不碰。用户从市场装了更新的版本、或开发者 install.sh 装了在做的版本,都不能被降级。
 * 不用技能播种那套目录树哈希:插件目录是安装产物不是用户编辑的东西,版本号就是它的身份;
 * 而「版本相同内容不同」正是开发者在迭代,他有 install.sh。
 *
 * 播种来源:打包版 = `resources/bundled-plugins/<name>`(electron-builder extraResources 从 node_modules 里的
 * 随包 npm 包复制);dev = `<appPath>/node_modules/<pkg>`(同一个包)。随包版本 = desktop/package.json 里钉死的
 * npm 精确版本,Dependabot 在 npm 发了新版时提 PR 升级。别用本地构建替换它:本地 build:native 是 ad-hoc 签名,
 * 会让 Mac 用户重新授权(release-content.check 会拦)。
 * 内置包清单 = builtinBundles.json(单一来源:这里、builtinUpdates、electron-builder.config.cjs、release-content.check.cjs、
 * dependabot 绑定测试都读它):每个包自己声明 platforms(电脑操作只 darwin / win32 —— 它的 Linux helper 从未真机验收,
 * 在没有工具面的平台上多一张插件卡只是噪音;Forsion Extend 全平台),不在名单里的平台既不播种也不更新。
 * 带 `desktop` 的包还有主进程半身:入口由 cloudHost.ts 在播种后 import 进主进程,所以来源(随包 / npm 暂存)
 * 换上之前先用钉在清单里的公钥核包内签名(bundleSignature.ts),验不过的那份不换。
 * 带 `signingKey` 的包(只验签、不载主进程,2026-12-19):入口交给渲染层执行,同样先整包验签再装 / 换(verifyBuiltinBytes)。
 *
 * 第二个来源 = npm 更新器(builtinUpdates.ts)下载好的新版,暂存在 `<pluginsRoot>/.pending/<随包目录名>/`:
 * 同 id、比随包新、过 gatePluginManifest(apiVersion / minAppVersion)才顶替随包来源,之后走同一套替换规则。
 * 每次播种结束整个 `.pending/` 清掉(用过的、过时的、不兼容的、崩溃留下的半成品都删),更新器按需重下。
 * 播种仍是启动期唯一的写点。
 *
 * 播种过的 id 记在进程内(builtinPluginIds),readExternalPlugins 据此标 `builtin`:设置页显示「内置」、
 * 不给卸载按钮(不想用就关开关;删了目录下次启动也会种回来 —— 内置的语义就是「一直在」)。
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { cmpVersion, gatePluginManifest } from '@amadeus-shared/ipc'
import bundlesJson from './builtinBundles.json'
import { verifyBundleSignature } from './bundleSignature'
import { safeEntryPath } from '../shared/marketPackage'
import { writePluginInstallRecord } from './pluginInstallRecord'

export interface BuiltinBundle {
  /** npm 包名(dev 从 node_modules 取;打包版按包名去 scope 落在 resources/bundled-plugins/)。 */
  pkg: string
  /** 随包 manifest.json 必须是这个 id(release-content 核;cloudHost 装载前也核)。 */
  id: string
  /** 只在这些平台播种 / 更新。 */
  platforms: readonly string[]
  /** 主进程半身:entry 相对包根;signingKey = 核 SIGNATURE 的 ed25519 公钥(SPKI PEM)。有 desktop 就必须验签。 */
  desktop?: { entry: string; signingKey: string }
  /** 只验签、不载主进程(2026-12-19):没有主进程半身、但入口 main.js 会交给渲染层执行的包(文档阅读器这类)。
   *  ed25519 公钥(SPKI PEM)。播种 / npm 更新对「进场的字节」(随包来源、暂存区)整包验签:manifest.json 与它点名的渲染入口
   *  必须签到、目录里不许有签名清单之外的文件;验不过不装、不换,保留旧版。已装副本不因验签失败被驱逐(市场 / install.sh 装的
   *  同 id 副本是用户的,不在这里替他删),版本比较照常。不和 desktop 同时出现(desktop.signingKey 已经管全包)。
   *  没签名的随包包不加这一项,行为不变;迁移办法见 docs/security-build-contracts.md「随包插件签名」。 */
  signingKey?: string
  /** 宿主要求的最低随包版本:宿主每删掉一块原生实现(账号面 / Connect …)就抬到提供那块的包版本,
   *  release-content 与 builtinBundles.test 核「钉的版本 ≥ 它」—— 否则钉着旧版的干净构建会静默丢功能。 */
  minVersion?: string
  /** 只在带这个产品能力的档案里播种 / 更新 / 打包(电脑操作要 agent 后端);缺省 = 全产品(Forsion Extend:Amadeus 单品也是云产品)。 */
  requires?: 'agentBackend'
  /** Only products that include this native Space bundle its replacement renderer. */
  requiresSpace?: string
}

/** 随 App 内置的捆绑包清单(builtinBundles.json)。 */
export const BUILTIN_BUNDLES: readonly BuiltinBundle[] = bundlesJson as readonly BuiltinBundle[]
export const BUILTIN_BUNDLE_PACKAGES: readonly string[] = BUILTIN_BUNDLES.map((b) => b.pkg)

/** 打包版落点目录名 = 包名去掉 scope(与 electron-builder.config.cjs 的 extraResources `to` 同一约定)。 */
export const bundledDirName = (pkg: string): string => pkg.replace(/^@[^/]+\//, '')

export interface BuiltinSourceOpts {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  platform?: NodeJS.Platform
  /** 产品档案是否带 agent 后端(缺省 true):清单里 requires: 'agentBackend' 的包在单品变体里既不播种也不更新。 */
  agentBackend?: boolean
  spaces?: readonly string[]
}

/** 清单项 + 随包来源目录。 */
export interface BuiltinSource extends BuiltinBundle {
  dir: string
}

/** 当前平台要播种的内置包及其随包来源目录(存在与否不在这里判,seedBuiltinBundles 逐个 stat)。 */
export function builtinBundleSources(o: BuiltinSourceOpts): BuiltinSource[] {
  const platform = o.platform ?? process.platform
  const agentBackend = o.agentBackend ?? true
  return BUILTIN_BUNDLES.filter((b) => b.platforms.includes(platform) && (!b.requires || agentBackend) && (!b.requiresSpace || !o.spaces || o.spaces.includes(b.requiresSpace))).map((b) => ({
    ...b,
    dir: o.isPackaged
      ? path.join(o.resourcesPath, 'bundled-plugins', bundledDirName(b.pkg))
      : path.join(o.appPath, 'node_modules', ...b.pkg.split('/')),
  }))
}

// Bundles whose installer copy is built from this checkout (extensions/<id>), not pinned from npm:
// a clean build always carries main's source, and tests read the same files. They still update like
// the npm bundles: `pkg` names the npm package that builtinUpdates checks and stages in .pending/,
// published from the same folder (.github/workflows/publish-luoshu.yml). Seeding keeps the higher version.
export function sourceBundles(o: BuiltinSourceOpts): BuiltinSource[] {
  if (!o.agentBackend) return []
  const id = 'forsion-luoshu'
  return [{
    id, pkg: '@forsion/luoshu', platforms: ['darwin', 'win32', 'linux'], requires: 'agentBackend',
    dir: o.isPackaged ? path.join(o.resourcesPath, 'bundled-plugins', id) : path.resolve(o.appPath, '../extensions', id),
  }]
}

const SAFE_PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

const builtinIds = new Set<string>()
/** 本进程播种/确认过的内置插件 id(manifest id)。设置页据此标「内置」+ 隐藏卸载。 */
export const builtinPluginIds = (): ReadonlySet<string> => builtinIds
const lockedIds = new Set<string>()
/** 其中带主进程半身(清单 desktop)的:主进程半身开机前装载、没有卸载路径,启停要**重启才生效**(见下面的停用名单)。 */
export const lockedPluginIds = (): ReadonlySet<string> => lockedIds

// 停用的主进程半身(桌面配置 disabledBundles,main.ts 装载前读):开机那一刻的名单 vs 现在的名单,两者不同 = 待重启生效。
// ⚠️ 别拿「装上了没有」判待重启:验签 / 版本闸挡下的包重启也装不上,提示会永远挂着。
let offAtStart: ReadonlySet<string> = new Set()
const offNow = new Set<string>()
export function initBundleSwitches(ids: readonly string[]): void {
  offAtStart = new Set(ids)
  offNow.clear()
  for (const id of ids) offNow.add(id)
}
export const bundleOff = (id: string): boolean => offNow.has(id)
export const bundleRestartPending = (id: string): boolean => offAtStart.has(id) !== offNow.has(id)
export function setBundleOff(id: string, off: boolean): void {
  if (off) offNow.add(id)
  else offNow.delete(id)
}

export interface SeedBundlesReport {
  installed: string[]
  updated: string[]
  kept: string[]
  skipped: string[]
}

export interface BundleManifest {
  id: string
  version: string
  apiVersion?: unknown
  minAppVersion?: unknown
}

export async function readManifest(dir: string): Promise<BundleManifest | null> {
  try {
    const m = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>
    if (typeof m.id !== 'string' || !SAFE_PLUGIN_ID.test(m.id)) return null
    return {
      id: m.id,
      version: typeof m.version === 'string' && m.version ? m.version : '0.0.0',
      apiVersion: m.apiVersion,
      minAppVersion: m.minAppVersion,
    }
  } catch {
    return null
  }
}

/** manifest.main 解析出的渲染入口(相对包根,缺省 main.js;与资产协议 checkManifest 同一口径)。不合法 = null。 */
function rendererEntry(m: { main?: unknown }): string | null {
  if (m.main === undefined || m.main === null || m.main === '') return 'main.js'
  return typeof m.main === 'string' ? safeEntryPath(m.main, '') : null
}

export type BuiltinTrustVerdict = { ok: true } | { ok: false; reason: string }

/**
 * 内置包的一份字节(随包来源 / 暂存区 / 已装副本 / 换位前的 staging 拷贝)过不过清单里钉的签名。清单项没声明签名 = null(不验)。
 *  · desktop:主进程入口 + manifest.json 必须签到,全部签过的文件哈希一致(多余文件容忍,cloudHost 同一口径);
 *  · signingKey(只验签):manifest.json + 它点名的渲染入口必须签到,且入口与 id 取自**摘要对得上签名清单的那一份** manifest 字节,
 *    id 必须等于清单项 id(同一把钥匙签了几个包,装错兄弟包也要拒);incoming = 原样的发布包(随包来源 / 暂存区 / staging)时
 *    整包验,多一个未签的文件也不行。已装目录不用 incoming(宿主 / 插件会往里写自己的东西)。
 */
export async function verifyBuiltinBytes(b: Pick<BuiltinBundle, 'desktop' | 'signingKey'> & { id?: string }, dir: string, incoming: boolean): Promise<BuiltinTrustVerdict | null> {
  if (b.desktop) return verifyBundleSignature(dir, b.desktop.signingKey, [b.desktop.entry, 'manifest.json'])
  if (!b.signingKey) return null
  let raw: Buffer
  let m: { id?: unknown; main?: unknown }
  try {
    raw = await fs.readFile(path.join(dir, 'manifest.json'))
    m = JSON.parse(raw.toString('utf8')) as typeof m
  } catch (e) {
    return { ok: false, reason: `no readable manifest.json: ${(e as Error)?.message || e}` }
  }
  if (b.id !== undefined && m?.id !== b.id) return { ok: false, reason: `manifest id ${JSON.stringify(m?.id)} is not ${b.id}` }
  const entry = rendererEntry(m ?? {})
  if (!entry) return { ok: false, reason: 'manifest.json has no usable renderer entry' }
  const v = await verifyBundleSignature(dir, b.signingKey, ['manifest.json', entry], undefined, { exact: incoming })
  if (v.ok && createHash('sha256').update(raw).digest('hex') !== v.digests['manifest.json']) {
    return { ok: false, reason: 'manifest.json changed while it was being verified' }
  }
  return v
}

/** npm 更新器的暂存目录 `<pluginsRoot>/.pending/<随包目录名>`。点开头:桌面 readExternalPlugins 与引擎 bundleDirs 都看不见。 */
export const pendingDirFor = (pluginsRoot: string, source: string): string =>
  path.join(pluginsRoot, '.pending', path.basename(source))

/** 已装同 id 的目录(目录名可与 id 不同:市场按 install_slug 落目录,readExternalPlugins 认 manifest id)。 */
export async function installedDirFor(pluginsRoot: string, id: string): Promise<string | null> {
  const direct = path.join(pluginsRoot, id)
  if (await readManifest(direct).then((m) => m?.id === id)) return direct
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(pluginsRoot, { withFileTypes: true })
  } catch {
    return null
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === id) continue
    const dir = path.join(pluginsRoot, e.name)
    if ((await readManifest(dir))?.id === id) return dir
  }
  return null
}

/** 实际生效的那份捆绑包:已装的同 id 副本(播种保证它不比随包旧;npm 更新 / install.sh 装的会更新),没装才退回随包来源。
 *  凡是要「跑包里的脚本」的地方(桌面权限引导装 helper)都必须用这份:跑随包旧版会和引擎侧的新版互相把 helper
 *  换来换去,ad-hoc 签名每换一次 macOS 就要重新授权。 */
export async function activeBundleDir(pluginsRoot: string, source: string): Promise<string> {
  const bundled = await readManifest(source)
  return (bundled && (await installedDirFor(pluginsRoot, bundled.id))) || source
}

/** 原子落位:同盘 staging 整拷(解引用符号链接,播种结果自包含)→ 旧的挪开 → staging 换位 → 删旧;任一步失败回滚。
 *  中间目录一律 `.` 开头:硬杀进程留下的孤儿带着同一份 manifest.json,桌面 readExternalPlugins 与引擎 bundleDirs
 *  都跳过点开头的目录,否则孤儿会成为第二个同 id 的 bundle 根(07-27「同 id 旧副本会赢」那类事故)。 */
async function replaceDir(src: string, dest: string, verify?: (staging: string) => Promise<string | null>): Promise<void> {
  const staging = path.join(path.dirname(dest), `.${path.basename(dest)}.staging-${process.pid}`)
  const old = path.join(path.dirname(dest), `.${path.basename(dest)}.old-${process.pid}`)
  await fs.rm(staging, { recursive: true, force: true })
  try {
    await fs.cp(src, staging, { recursive: true, dereference: true, errorOnExist: false })
    // 来源验过不等于拷过来的就是那份(拷贝期间来源被换 / 文件换成链接):声明了签名的包对要换上的这份 staging 再验一次,
    // 验不过就不动旧的(staging 在 finally 里删掉)。
    const rejected = verify ? await verify(staging) : null
    if (rejected) throw new Error(`copy failed verification: ${rejected}`)
    const had = await fs.stat(dest).then(() => true, () => false)
    if (had) await fs.rename(dest, old)
    try {
      await fs.rename(staging, dest)
    } catch (e) {
      if (had) await fs.rename(old, dest).catch(() => {}) // 换不过去就把旧的放回来
      throw e
    }
    if (had) await fs.rm(old, { recursive: true, force: true })
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
  }
}

// 暂存区(.pending/)的写入与播种互斥:首次启动的预取超时后还在后台下载(corePluginUpdates.prefetchOnFirstBoot),
// 它晚到的写入不能和播种里「读暂存 + 整个清掉暂存区」交错 —— 交错会留下文件缺了一半、manifest 还在的暂存目录,
// 下次启动被当成完整更新换上。平常更新器在播种之后才跑,这把锁没人争。
let pendingChain: Promise<unknown> = Promise.resolve()
export function withPendingLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = pendingChain.then(fn, fn)
  pendingChain = run.catch(() => {})
  return run
}

/**
 * 把各内置捆绑包播种进 pluginsRoot。逐包吞错(一个坏包不能挡住启动,也不能挡住别的包),错误进 log。
 * 必须在引擎 spawn 与首次 listPlugins 之前 await 完 —— 引擎只在启动时扫一次 bundle 根。
 */
export function seedBuiltinBundles(...args: Parameters<typeof seedUnlocked>): Promise<SeedBundlesReport> {
  return withPendingLock(() => seedUnlocked(...args))
}

/**
 * 只播种 sources 里 id 这一个包(就是调 seedBuiltinBundles,规则一条不改),回播种后生效那份的目录(installedDirFor);
 * id 不是这些内置包之一 / 播种后也找不到 = null。插件沙箱测拓展时用:原插件本身是内置包时,先定出胜出的那份再读它点名的依赖
 * (pluginSandbox.sandboxSeedPlugins 的 seedBase;12-06 Codex 评审第 6 条)。之后整批播种再碰到它 = 已是这一版,不动。
 */
export async function seedOneBundle(pluginsRoot: string, sources: readonly BuiltinSource[], id: string,
  opts: { log?: (m: string) => void; appVersion?: string | null } = {}): Promise<string | null> {
  const s = sources.find((x) => x.id === id)
  if (!s) return null
  await seedBuiltinBundles(pluginsRoot, [s], opts)
  return installedDirFor(pluginsRoot, id)
}

async function seedUnlocked(
  pluginsRoot: string,
  sources: ReadonlyArray<string | BuiltinSource>,
  opts: { log?: (m: string) => void; appVersion?: string | null } = {},
): Promise<SeedBundlesReport> {
  const report: SeedBundlesReport = { installed: [], updated: [], kept: [], skipped: [] }
  const log = opts.log ?? ((m: string) => console.log(m))
  for (const source of sources) {
    const src = typeof source === 'string' ? source : source.dir
    const entry = typeof source === 'string' ? undefined : source
    const pendingPath = pendingDirFor(pluginsRoot, src)
    try {
      const bundled = await readManifest(src)
      if (!bundled) {
        report.skipped.push(src)
        log(`[builtin-plugins] 随包来源缺失,跳过:${src}`) // 单品变体 / 包没装是常态;打包版由 release-content.check 拦
        continue
      }
      // 声明了签名的包(desktop 主进程半身 / signingKey 只验签):换上之前先验签。验不过的那份不用 ——
      // 暂存的退回随包来源,随包的整包跳过(已装的旧版原样留着)。
      const trusted = async (dir: string, what: string, incoming: boolean): Promise<boolean> => {
        const v = entry ? await verifyBuiltinBytes(entry, dir, incoming) : null
        if (v && !v.ok) log(`[builtin-plugins] ${bundled.id} ${what}验签失败,不用这份(${dir}):${v.reason}`)
        return !v || v.ok
      }
      // 换位前对 staging 拷贝再验(进场字节口径);没声明签名的包不验
      const verifyCopy = entry && (entry.desktop || entry.signingKey)
        ? async (staging: string): Promise<string | null> => {
          const v = await verifyBuiltinBytes(entry, staging, true)
          return v && !v.ok ? v.reason : null
        }
        : undefined
      const pending = await readManifest(pendingPath)
      const usePending = !!pending && pending.id === bundled.id && cmpVersion(pending.version, bundled.version) > 0
        && !gatePluginManifest(pending, opts.appVersion ?? null) && (await trusted(pendingPath, '暂存的新版', true))
      const from = usePending ? pendingPath : src
      const offered = usePending ? pending! : bundled
      const how = usePending ? 'npm 更新' : '随 App 更新'
      const current = await installedDirFor(pluginsRoot, bundled.id)
      const installed = current ? await readManifest(current) : null
      // 「永不降级」的唯一例外:已装那份是带主进程半身的包却验不过签名 —— 那不是我们发的字节,版本号写多高都不算数,
      // 换成可信的那份(装载器本来就不会载它,更新器也不把它的版本当基线;不换掉它就会永远卡在那里)。
      // 只验签的包(signingKey)不套这条例外:已装的同 id 副本可能是用户从商店 / install.sh 装的,不替他删,版本比较照常。
      const installedTrusted = !installed || !entry?.desktop || (await trusted(current!, '已装副本', false))
      const replace = !installed || !installedTrusted || cmpVersion(offered.version, installed.version) > 0
      if (replace && !usePending && !(await trusted(src, '随包那份', true))) {
        report.skipped.push(src)
        if (installed && installedTrusted) {
          // 旧版留着照常用:仍是内置(设置页不放卸载),主进程半身照旧锁着
          log(`[builtin-plugins] ${bundled.id} 保留已装的 ${installed.version}(${current})`)
          builtinIds.add(bundled.id)
          if (entry?.desktop) lockedIds.add(bundled.id)
        }
        continue
      }
      if (!installed) {
        // 目录名被别的东西占着(用户自己的同名插件、没有 manifest 的文件夹):不覆盖,整包跳过 —— 那是用户的数据。
        // 11-22 翻译插件随包时 Codex 指出:`translation` 这种通用名比 forsion-calendar 容易撞得多。
        const target = path.join(pluginsRoot, bundled.id)
        if (await fs.lstat(target).then(() => true, () => false)) {
          report.skipped.push(src)
          log(`[builtin-plugins] ${target} 已被别的内容占用(不是 ${bundled.id}),不覆盖,跳过内置 ${bundled.id}`)
          continue
        }
        await fs.mkdir(pluginsRoot, { recursive: true })
        await replaceDir(from, target, verifyCopy)
        await recordBuiltin(pluginsRoot, target, bundled.id, log)
        report.installed.push(bundled.id)
        log(`[builtin-plugins] 已内置 ${bundled.id}@${offered.version}(${how})`)
      } else if (replace) {
        await replaceDir(from, current!, verifyCopy)
        await recordBuiltin(pluginsRoot, current!, bundled.id, log)
        report.updated.push(bundled.id)
        log(`[builtin-plugins] ${bundled.id} ${installed.version} → ${offered.version}(${how}${installedTrusted ? '' : ';已装副本验签失败,换掉'})`)
      } else {
        report.kept.push(bundled.id)
      }
      builtinIds.add(bundled.id)
      if (entry?.desktop) lockedIds.add(bundled.id)
    } catch (e) {
      log(`[builtin-plugins] 播种 ${src} 失败(忽略,下次启动再试):${(e as Error)?.message || e}`)
    }
  }
  // 暂存区只活到下一次播种:用过的、过时的、不兼容的、换失败的(下次退回随包来源,不让一份坏下载每次启动都卡住)、
  // 更新器被杀留下的 staging 半成品,一律清掉。更新器按需重下。
  await fs.rm(path.join(pluginsRoot, '.pending'), { recursive: true, force: true }).catch(() => {})
  return report
}

/** 安装记录(pluginInstallRecord.ts):这个目录装的是随包的这个包。记录在 <home>/.plugin-installs,home = 插件目录的上一级。
 *  写不成只记日志:随包目录按物理目录名绑签名(#1508),没有记录照旧加载。 */
async function recordBuiltin(pluginsRoot: string, dir: string, id: string, log: (m: string) => void): Promise<void> {
  await writePluginInstallRecord(path.dirname(pluginsRoot), { dir: path.basename(dir), id, source: 'builtin' })
    .catch((e) => log(`[builtin-plugins] ${id} 安装记录没写成(忽略):${(e as Error)?.message || e}`))
}

/** 测试用:清掉进程内的内置 id 集。 */
export function _resetBuiltinIdsForTest(): void {
  builtinIds.clear()
  lockedIds.clear()
  initBundleSwitches([])
}
