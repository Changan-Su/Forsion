/**
 * Android App 插件体系的装配点(2026-10-02):插件宿主(window.amadeus 的 listPlugins / uninstallPlugin /
 * readPluginData / writePluginData)+ 应用市场数据层(window.tangu.market*)+ 插件包里带的 Space(window.tangu.spacesList)。
 *
 * ⚠️ 只由 mobile/src/main.tsx 调用,且必须在 `import('./mobileEntry')` **之前**:
 *   · bootstrapEngine 按 `window.tangu?.marketList` 决定注册不注册 rb-market / open-market —— 晚一拍入口就没了;
 *     `window.tangu?.spacesList` 同理(启动那一趟 loadUserSpaces 看它在不在);
 *   · 本链路引用 @capacitor/filesystem,而 web 包图(网页版手机视口也装 mobileEntry)没有它的桩 ——
 *     放进 mobileEntry / MobileRoot 的静态图会让 build-web CI 红。main.tsx 只属于 App。
 * 插件代码本身的求值(new Function)在渲染层 pluginStore;所以 mobile/index.html 的 CSP 带 'unsafe-eval'。
 */
import { registerMessages, translate } from '@/i18n'
import { APP_VERSION } from '@/changelog'
import { capacitorPluginFs, hasCoreUpdates, hasNativeMarketDownload, isDebuggableAndroid, nativeMarketDownload } from './capacitorPluginFs'
import { createPluginHost, type MobilePluginHost } from './pluginHost'
import type { PluginFs } from './pluginFs'
import { createFetchDownload, createMobileMarket, type MobileMarket } from './mobileMarket'
import { xuanCoreBundle, withBundledXuan } from './bundledXuan'
import { calendarCoreBundle, withBundledCalendar } from './bundledCalendar'
import { extendCoreBundle, withBundledExtend } from './bundledExtend'
import { isCorePlugin } from '../../../desktop/shared/corePlugins'
import { registryOrder } from '../../../desktop/shared/npmRegistry'
import { rejectCoreRuntime, confirmCoreBoot, createCoreUpdater, readActiveCoreUpdates, prepareCoreUpdates, type CoreBundle, type VerifiedCopy } from './coreUpdates'

registerMessages({
  'mobilemarket.noCloud': { zh: '还没有连接 Forsion 云端，无法使用应用市场', en: 'Not connected to Forsion cloud, so the market is unavailable' },
  'mobilemarket.desktopOnlyType': {
    zh: '这一项需要在 Forsion 桌面端安装（手机上只能安装 Forsion 插件）',
    en: 'This item must be installed from Forsion for desktop (only Forsion plugins can be installed on a phone)',
  },
  'mobilemarket.desktopOnlyPlugin': {
    zh: '这个插件声明了「仅支持桌面端」，无法安装到手机上',
    en: 'This plugin is marked "Desktop only" and can’t be installed on a phone',
  },
  'mobilemarket.addonUnsupported': {
    zh: '这是一个插件拓展，手机上暂不支持，无法安装',
    en: 'This is a plugin add-on. Add-ons aren’t supported on phones yet, so it can’t be installed',
  },
  'mobilemarket.unsupportedPlatform': {
    zh: '这个插件不支持安卓手机，无法安装到手机上',
    en: 'This plugin doesn’t support Android and can’t be installed on a phone',
  },
  'mobilemarket.unsupportedIos': {
    zh: '这个插件不支持 iPhone 和 iPad，无法安装',
    en: 'This plugin doesn’t support iPhone or iPad and can’t be installed',
  },
  'mobilemarket.incompatibleVersion': {
    zh: '这个插件要求 Forsion 版本 {req}，当前是 {current}，无法安装',
    en: 'This plugin requires Forsion {req} (this app is {current}) and can’t be installed',
  },
  'mobilemarket.requiresDesktopApp': {
    zh: '这个插件要配合电脑上的应用「{app}」使用，无法安装到手机上',
    en: 'This plugin works with the desktop app "{app}" and can’t be installed on a phone',
  },
  'mobilemarket.badArchive': { zh: '安装包已损坏，无法解压', en: 'The package is damaged and can’t be unpacked' },
  'mobilemarket.emptyArchive': { zh: '安装包是空的，没有可安装的文件', en: 'The package is empty' },
  'mobilemarket.unsafePath': { zh: '安装包里有越界路径（{path}），已拒绝安装', en: 'The package contains an unsafe path ({path}), so it was rejected' },
  'mobilemarket.tooLarge': { zh: '安装包解压后超过 {mb} MB，手机上无法安装', en: 'The unpacked package exceeds {mb} MB, too large for a phone' },
  'mobilemarket.tooManyFiles': { zh: '安装包里的文件超过 {n} 个，手机上无法安装', en: 'The package contains more than {n} files, too many for a phone' },
  'mobilemarket.badManifest': { zh: '安装包里没有有效的 manifest.json', en: 'The package has no valid manifest.json' },
  'mobilemarket.noMain': { zh: '安装包里缺少入口文件（{path}），无法安装', en: 'The package is missing its entry file ({path}) and can’t be installed' },
  'mobilemarket.builtin': { zh: '这个插件与内置插件同名，无法安装', en: 'This plugin has the same id as a built-in plugin and can’t be installed' },
  'mobilemarket.invalidTarget': { zh: '无法卸载：目标无效', en: 'Can’t uninstall: invalid target' },
  'mobilemarket.notInstalled': { zh: '这一项不在已安装目录中', en: 'This item isn’t in the installed folder' },
})

export interface MobilePluginWiring {
  host: MobilePluginHost
  market: MobileMarket
}

/** 装上市场桥(挂到 window.tangu)并返回插件宿主(由 main.tsx 叠在 window.amadeus 的转发壳上,两种库模式共用)。 */
export function installMobilePlugins(opts: { cloudApiBase: () => string }): MobilePluginWiring {
  const fs = capacitorPluginFs()
  // 门禁用的宿主版本 = 渲染层随包的 CHANGELOG 版本(移动端与桌面同一份渲染层源码,插件 API 能力按它算);
  // 顶节是 Unreleased 时 APP_VERSION 为空 → 传 null,不按 0.0.0 误杀声明了 minAppVersion 的插件。
  const version = () => APP_VERSION || null
  // 核心插件的 npm 更新(coreUpdates.ts):上次下好的新版在插件第一次清点之前换上,所以宿主的每个方法先等这一步。
  const coreBundles: CoreBundle[] = [calendarCoreBundle, extendCoreBundle, xuanCoreBundle]
  const spaceWindow = new URLSearchParams(location.search).get('window') === 'detached'
  window.addEventListener('forsion:xuan-runtime-failed', event => {
    const version = (event as CustomEvent<unknown>).detail
    if (typeof version === 'string') void rejectCoreRuntime(fs, xuanCoreBundle.manifest.id, version).catch(console.warn)
  })
  const loadCore = spaceWindow ? readActiveCoreUpdates : prepareCoreUpdates
  const coreReady = loadCore(fs, coreBundles, version()).catch(() => new Map<string, VerifiedCopy>())
  if (!spaceWindow) void coreReady.then((using) => confirmWhenStarted(fs, using))
  const host = afterCoreReady(withBundledXuan(withBundledExtend(withBundledCalendar(createPluginHost(fs, { appVersion: version }), version, coreReady), version, coreReady), version, coreReady), coreReady)
  const mirror = async (): Promise<string> => {
    const cfg = (await window.tangu?.getConfig?.().catch(() => null)) as { mirror?: unknown } | null
    return typeof cfg?.mirror === 'string' ? cfg.mirror : 'default'
  }
  const download = hasNativeMarketDownload() ? nativeMarketDownload() : createFetchDownload()
  const market = createMobileMarket({
    fs,
    appVersion: () => APP_VERSION,
    platform: window.tangu?.mobilePlatform,
    cloudApiBase: opts.cloudApiBase,
    fetch: (input, init) => window.fetch(input, init),
    // 真机:原生下载(不吃 CORS、流式落盘、字节上限在传输中强制);浏览器台架 / dev 预览:fetch(下载主机得给 CORS,同样读到上限即停)。
    download,
    // 下载地址只认 https;debug 包额外放行回环明文(台架用 adb reverse 从宿主机发包,原生层按同一条件放行)。
    allowLoopbackHttp: isDebuggableAndroid(),
    mirror,
    reservedIds: async () => {
      const { usePluginStore } = await import('@/amadeus/plugins/pluginStore')
      return usePluginStore.getState().plugins.filter((p) => p.builtin || isCorePlugin(p)).map((p) => p.id)
    },
    t: (key, vars) => translate(key, vars),
  })
  // 只在正式包里自动更新(同桌面 enabled: app.isPackaged);debug 包可在 localStorage 指一个回环 registry 给台架用。
  const devRegistry = isDebuggableAndroid() ? loopbackRegistry() : null
  const core = createCoreUpdater({
    fs, bundles: coreBundles, appVersion: version, download,
    enabled: hasCoreUpdates() && (!isDebuggableAndroid() || !!devRegistry),
    registries: async () => devRegistry ? [devRegistry] : registryOrder(await mirror()),
    fetch: (url, init) => window.fetch(url, init),
  })
  if (!spaceWindow) core.schedule()
  const t = window.tangu as unknown as Record<string, unknown> | undefined
  if (t) {
    // 设置页「核心插件更新」卡(CorePluginUpdates.tsx)按这两个在不在出现;手机上「重启」= 重新载入 WebView,换版在下次启动做。
    t.getCorePluginUpdates = async () => core.snapshot()
    t.onCorePluginUpdates = core.subscribe
    t.relaunchApp = async () => { window.location.reload() }
    const checkApp = t.checkForUpdates as (() => Promise<unknown>) | undefined
    if (checkApp) t.checkForUpdates = () => { void core.check(); return checkApp() }
    // Only this app build has the verified bundled renderer and host account transport.
    if (typeof window.tangu?.account?.request === 'function' && typeof window.tangu?.account?.status === 'function') t.extendMobile = true
    t.marketTypes = market.marketTypes
    t.marketList = market.marketList
    t.marketDetail = market.marketDetail
    t.marketRead = market.marketRead
    t.marketInstall = market.marketInstall
    t.onMarketInstallProgress = market.onMarketInstallProgress
    t.marketInstalled = market.marketInstalled
    t.marketUninstall = market.marketUninstall
    // 插件包里带的 Space 配方(userSpaces.loadUserSpaces 读它)。只有读:手机上没有用户自建 Space 的目录,
    // 所以不给 spacesSave / spacesDelete —— 「另存为 Space」「新建 Space」这些入口按它们在不在门控,照旧不出现。
    t.spacesList = host.listSpaces
  }
  return { host, market }
}

/** 宿主的每个方法先等核心插件换版(prepareCoreUpdates)做完:换版要在第一次清点之前,而 main.tsx 一装好就开始清点。 */
function afterCoreReady(host: MobilePluginHost, ready: Promise<unknown>): MobilePluginHost {
  const wrapped = {} as Record<string, unknown>
  for (const [k, fn] of Object.entries(host)) wrapped[k] = async (...args: unknown[]) => { await ready; return (fn as (...a: unknown[]) => unknown)(...args) }
  return wrapped as unknown as MobilePluginHost
}

/** 激活之后再等这么久没报 setup 失败才算起来了:async setup 的 reject 在激活之后才到(activeIds 先加)。 */
const SETTLE_MS = 5000

/** 用下载版启动的核心插件:setup 成功(或被用户关着、这次没挑下载版)就删启动标记;setup 失败 → 留着,连续两次就退回随包版。
 *  ponytail: 「激活后 5 秒没报错」当作 async setup 成功;更慢才 reject 的会被当成成功,要更准就让 pluginStore 记 setup 落定。 */
async function confirmWhenStarted(fs: PluginFs, using: Map<string, VerifiedCopy>): Promise<void> {
  if (!using.size) return
  const { usePluginStore } = await import('@/amadeus/plugins/pluginStore')
  const pending = new Map([...using].map(([id, c]) => [id, c.version]))
  const settling = new Set<string>()
  const confirm = (id: string, version: string): void => { pending.delete(id); void confirmCoreBoot(fs, id, version).catch(() => {}) }
  const judge = (s: ReturnType<typeof usePluginStore.getState>): void => {
    if (!s.initialized) return
    for (const [id, version] of pending) {
      if (s.lastSetupError[id]) { pending.delete(id); continue }
      const p = s.plugins.find((x) => x.id === id)
      if (s.disabledIds.includes(id) || (p && p.version !== version)) confirm(id, version)
      else if (s.activeIds.includes(id) && !settling.has(id)) {
        settling.add(id)
        setTimeout(() => {
          const now = usePluginStore.getState()
          if (pending.has(id) && !now.lastSetupError[id] && now.activeIds.includes(id)) confirm(id, version)
          if (!pending.size) off()
        }, SETTLE_MS)
      }
    }
    if (!pending.size) off()
  }
  const off = usePluginStore.subscribe(judge)
  judge(usePluginStore.getState())
}

/** debug 包:localStorage `forsion.dev.coreRegistry` 指一个回环 registry(台架经 adb reverse 发假包)。别的地址一律不认。 */
function loopbackRegistry(): string | null {
  let v = ''
  try { v = (localStorage.getItem('forsion.dev.coreRegistry') || '').replace(/\/+$/, '') } catch { return null }
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(v) ? v : null
}
