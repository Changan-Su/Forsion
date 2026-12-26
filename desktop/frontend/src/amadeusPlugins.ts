import { setXuanDiscovery } from '@amadeus/blocks/excalidraw/xuanSource'
import { announcePluginRuntimeChanged } from './pluginRuntimeCheck'
import { amadeusAvailable } from './features/runtime'
/** 桌面壳的 Amadeus 插件装载(vendored pluginStore 保持与独立版同构,桌面差异全部收在这里):
 *  - 选择性安装 builtins:callout 标注 + 字数统计。跳过 core-commands(指向未挂载的 Amadeus 面板/与壳重复)、
 *    outline(壳有原生大纲视图)、extra-themes(其 [data-theme=…] 选择器在桌面 EditorScope 下永不命中)。
 *  - 插件贡献的 commands 桥进 engine 命令面板(全局可见,id 前缀 amadeus:)。
 *  - 插件 API 的 openSearch/openSwitcher(uiStore.palette)映射到桌面等价物,外部插件不改也能用。 */
import { builtInXuanPlugin, applyPluginEnableStamp, externalInventoryComplete, externalPluginsLoaded, FILE_OPENERS_KEY, PLUGIN_ENABLE_STAMP_KEY, syncFileOpeners, usePluginStore } from '@amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '@amadeus/plugins/types'
import { databaseCore } from '@amadeus/plugins/databaseCore'
import { calloutBlocks, wordCount } from '@amadeus/plugins/builtins'
import { voiceInputPlugin } from './dictation/voiceInputPlugin'
import { usePageStore } from '@amadeus/store/pageStore'
import { useUiStore } from '@amadeus/store/uiStore'
import { useQuickFind } from './quickFind'
import { addCommand } from '@lcl/engine'
import { translate } from './i18n'
import { installPluginCommandBridge } from './pluginCommandBridge'
import { followMainWindowSpaceHealth, pluginProblemsForAgent, pluginReportForAgent } from './pluginSpaceHealth'
import { followHostDenials } from '@amadeus/plugins/hostDenials'
import { addonsEnabled } from '@amadeus/plugins/addons/flag'
import { windowKind } from './windowKind'
import { openSearchView } from './amadeusCommands'
import { syncPluginViews } from './pluginViews'
import { installPluginStatusBridge } from './pluginStatusBridge'
import { evaluateAndNudge } from './stores/pluginOnboardingStore'
import { installAmadeusAutomationBridge } from './amadeusAutomation'

let installed = false

/** 本窗所有「按磁盘重新对账」的动作排一队:初次装载、发方全量重载、收方按 id 重载。
 *  交错的话,先读到旧磁盘快照的那一个后落定,会把刚装的插件从本窗 store 里抹掉(Codex 评审)。
 *  监听先于初次装载注册,所以启动中的窗口收到的广播一定排在它自己的首次装载之后。 */
let reconcileQueue: Promise<unknown> = Promise.resolve()
let pluginsReady: Promise<void> = Promise.resolve()
export const whenAmadeusPluginsReady = (): Promise<void> => pluginsReady
function enqueueReconcile<T>(job: () => Promise<T>): Promise<T> {
  const next = reconcileQueue.then(job, job)
  reconcileQueue = next.catch(() => {})
  return next
}

let mobileExtensionUpdates: BroadcastChannel | undefined

export function installAmadeusPlugins(): void {
  if (installed) return
  installed = true
  if (window.tangu?.mobile && typeof BroadcastChannel !== 'undefined') {
    mobileExtensionUpdates = new BroadcastChannel('forsion-mobile-extensions')
    mobileExtensionUpdates.onmessage = ({ data }) => {
      if (typeof data === 'string') applyExtensionsChanged(data)
    }
  }
  syncPluginViews() // 插件视图桥先就位:随后的 init/loadExternal 里注册的视图第一时间进 LCL 注册表
  // Calendar keeps its native Space and saved layout; CoreViewSlot replaces only its renderers.
  installPluginStatusBridge() // 状态条项桥同理(→ 全局状态栏)
  if (amadeusAvailable()) installAmadeusAutomationBridge() // Amadeus「按钮」块 → 本地引擎自动化(云端/移动端不注册=按钮显示不支持)
  // Mini/detached renderers share preferences but own plugin instances. Revoke local views
  // immediately when another window disables their owner; do not repeat automation mutations.
  window.addEventListener('storage', (event) => {
    if (event.key === PLUGIN_ENABLE_STAMP_KEY) return applyPluginEnableStamp(event.newValue)
    if (event.key === FILE_OPENERS_KEY) return syncFileOpeners() // 别的窗口改了默认打开方式
    if (event.key !== 'amadeus.plugins.disabled' && event.key !== null) return
    if (event.key === null) syncFileOpeners() // 整个存储被清空:打开方式也回到自动
    usePluginStore.getState().syncDisabledPreferences()
    void import('./userSpaces').then(async (m) => { await m.loadUserSpaces(); m.settleAsyncStartupSpace() })
  })
  // 开发态插件的加载 / 卸载 / 产物进回收站由主进程向**每个窗口**广播:各窗各自重载这些 id(来源没了 = 拆掉)。
  // 只重载发起的那个窗口的话,分离窗 / mini 里那份实例照旧握着笔记库与账号权限。
  window.tangu?.onDevPluginsChanged?.((change) => {
    for (const id of Array.isArray(change?.pluginIds) ? change.pluginIds : []) {
      // 不带 force:来源身份(dev 标志 / 根 / 代码)变了 reloadOne 自己认得出;发起的那个窗口已经显式重载过,这里应当是空转。
      if (typeof id === 'string') void usePluginStore.getState().reloadOne(id, { strict: true }).catch((e) => console.warn(`[amadeus] 开发态插件 ${id} 重载失败`, e))
    }
  })
  // 市场 / 设置住在独立浮窗(09-20 起):那边装、卸、更新只重载得动它自己,主窗要等刷新或重启才看得见。
  // 发方广播 extensions-changed(announceExtensionsChanged),这里各窗自己对账。
  window.tangu?.onMainAction?.((action, payload) => { if (action === 'extensions-changed') applyExtensionsChanged(payload) })
  if (windowKind() !== 'main') followMainWindowSpaceHealth() // Space 出没出现以主窗为准;必须早于本窗第一遍配方装载
  followHostDenials({ owner: windowKind() === 'main' }) // 插件请求被宿主拒掉的记录:谁的窗口撞上的都记进同一份,设置浮窗里的插件详情也看得到(hostDenials.ts)
  // agent 面的只读命令:本窗宿主此刻对插件的记录(在不在跑 / 为什么没在跑 / 注册了哪些视图 / 哪个随包 Space 没出现及原因)。
  // 在它之前这些只进渲染端控制台,agent 只能请用户去翻。人从命令面板点它 = 打开插件设置页(同一份信息在卡片上)。
  // ⚠️ description 引擎截在 300 字符,回执截在 200:别往里加长文。
  addCommand({
    id: 'plugin-status',
    title: () => translate('plugins.cmd.status'),
    keywords: 'plugin status diagnose 插件 状态 诊断',
    run: () => { void import('./stores/appStore').then((m) => m.useApp.getState().openSettings('amadeus-plugins')) },
    invoke: {
      description:
        "Read-only: what this window's plugin host recorded about installed plugins — running or not and why, the views each registered, "
        + 'bundled Spaces that are hidden with the reason, and calls the host refused. Call it first when a plugin, its Space or its view is missing, before asking the user for logs.',
      params: { type: 'object', properties: { id: { type: 'string', description: 'Plugin id from its manifest.json (its name or install folder name usually resolves too). Omit to get whatever is wrong right now.' } } },
      run: (a) => pluginReportForAgent(typeof a.id === 'string' ? a.id.trim() : ''),
      state: pluginProblemsForAgent,
    },
  })
  const store = usePluginStore.getState()
  // 官方「语音输入」(全局听写):只在主进程给了 window.tangu.dictation 的桌面(macOS / Windows)注册,与 Amadeus 在不在无关。
  store.init([builtInXuanPlugin(), ...(amadeusAvailable() ? [calloutBlocks, wordCount, databaseCore] : []), ...(window.tangu?.dictation ? [voiceInputPlugin] : [])])
  pluginsReady = enqueueReconcile(() => store.loadExternal()).then(() => {
    // 捆绑包内嵌的 Space 引用插件自己的视图,必须等插件装完(视图已注册)才过得了 parseSpaceJson 的
    // isViewRegistered 闸 —— bootstrapEngine 那次 loadUserSpaces 跑在插件之前,注定被「未注册视图」跳过。
    // 补跑一次:装了带 Space 的插件,ribbon 顶部(Space 区)末尾即自动出现,无需进设置页或重启。
    // 动态 import:userSpaces → spaces.tsx 在模块顶层读 window,静态引会把它拖进 Composer2 的
    // node 环境单测(ReferenceError: window is not defined)。这里只在真装载完时才需要它。
    const spacesLoaded = import('./userSpaces').then(async (m) => { await m.loadUserSpaces(); m.settleAsyncStartupSpace() })
    void spacesLoaded.catch(() => {})
    // 启动期自动激活的插件不弹检查卡(不伏击):只实测本地两类前置(设置 / 授权),确有未满足才投一次 Inbox;
    // 徽标常驻设置页。check 类(可能打远端)启动期不跑,见 pluginOnboardingStore 文件头。
    const s = usePluginStore.getState()
    for (const p of s.plugins) if (s.activeIds.includes(p.id)) void evaluateAndNudge(p)
    // 插件声明的商店来源:主窗装载落定后才报(别的窗口可能没装外置插件,报上去就是「一个都没有」)
    if (windowKind() === 'main') void import('./storeSourcesSync').then((m) => m.startStoreSourceSync())
    // 订阅的插件拓展换设备装回来(商店,services/marketSubscriptions.ts):主窗、且这次启动开着「插件拓展」才加载;关着(缺省)不发一个请求
    if (windowKind() === 'main' && addonsEnabled()) {
      if (externalPluginsLoaded() && !window.tangu?.sandbox) {
        void import('./amadeus/plugins/addons/rebaseState').then((m) => m.recoverPendingAddonRecords(() => usePluginStore.getState().plugins, externalInventoryComplete))
      }
      void import('./services/marketSubscriptions').then((m) => m.startSubscriptionRestore())
    }
    // 插件沙箱:装载落定 = 卡片从「启动中」变成「运行中 / 失败」,并落到插件的 Space(等配方扫完:插件 Space 是这一遍才注册上的)
    if (window.tangu?.sandbox && windowKind() === 'main') {
      void spacesLoaded.catch(() => {}).then(() => import('./sandbox/sandboxWindow')).then((m) => m.sandboxPluginsLoaded())
    }
  })
  setXuanDiscovery(pluginsReady)
  if (windowKind() === 'main') { const ready = pluginsReady; void import('./orgUnitDesk').then((m) => m.startOrgUnitDesk(ready)) } // 个人和组织的 Unit 的配合

  // 插件 commands → engine 命令面板(全局可见;id 前缀 amadeus:)+ 插件默认键的生效判定。差量同步,见 pluginCommandBridge.ts。
  installPluginCommandBridge()

  // 插件 API 的两个 palette 动作 → 桌面等价物(快切浮层 / 左栏搜索 tab)。
  useUiStore.subscribe((s, p) => {
    if (!s.palette || s.palette === p.palette) return
    const pal = s.palette
    useUiStore.getState().setPalette(null)
    if (pal === 'switch') useQuickFind.getState().openPalette() // 快切已并入全局快速查找(G4-11)
    else if (pal === 'search') openSearchView()
  })
}

type ExtensionKind = 'plugin-runtime' | 'amadeus-plugin' | 'space' | 'theme'

/** 通知其余窗口(主窗 / 分离窗 / mini / 别的浮窗):磁盘上的插件 · Space · 主题变了。ids = 来源有变的插件 id。 */
/** `opts.addonEngine`:换的是带工具 / 技能的拓展(或换上 / 换回让它带上 / 去掉了引擎那一半):主窗口让引擎重扫再点名(第 5 期第 6 步)。 */
export function announceExtensionsChanged(type: ExtensionKind, ids: string[] = [], restoreHolds?: readonly unknown[], opts?: { addonEngine?: boolean }): void {
  if (type === 'plugin-runtime') return announcePluginRuntimeChanged()
  const payload = JSON.stringify({ type, ids, restoreHolds, ...(opts?.addonEngine ? { addonEngine: true } : {}) })
  mobileExtensionUpdates?.postMessage(payload)
  window.tangu?.requestMainAction?.('extensions-changed', payload)
}

export function reloadInstalledPlugin(id: string): Promise<void> {
  installAmadeusPlugins()
  return enqueueReconcile(async () => {
    await usePluginStore.getState().reloadOne(id, { strict: true, force: true })
    announceExtensionsChanged('amadeus-plugin', [id])
  })
}

/** 本窗全量重载外置插件,并把「新装 / 版本变了 / 没了」的 id 广播出去。同版本换了代码比不出来,所以
 *  `also` = 调用方明确知道动过的 id(市场装的那个,同版本重装也算);`all` = 全部点名(设置页「重新加载」:
 *  用户可能原地改了代码没改版本)。收方 reloadOne 对没变的 id 是空转,多点名无害。 */
export function reloadPluginsAndAnnounce(opts?: { all?: boolean; also?: string[] }): Promise<{ before: AmadeusPlugin[]; after: AmadeusPlugin[]; fresh: AmadeusPlugin[]; removed: AmadeusPlugin[] }> {
  return enqueueReconcile(async () => {
    const before = usePluginStore.getState().plugins.filter((p) => !p.builtin)
    await usePluginStore.getState().reloadExternal()
    const after = usePluginStore.getState().plugins.filter((p) => !p.builtin)
    const fresh = after.filter((p) => !before.some((b) => b.id === p.id))
    const removed = before.filter((b) => !after.some((p) => p.id === b.id))
    const changed = opts?.all ? after : after.filter((p) => before.find((b) => b.id === p.id)?.version !== p.version)
    announceExtensionsChanged('amadeus-plugin', [...new Set([...changed, ...removed].map((p) => p.id).concat(opts?.also ?? []))])
    return { before, after, fresh, removed }
  })
}

/** 收方:只重载点名的 id —— 不能 reloadExternal,它会先拆掉**全部**插件,连带关掉用户开着的插件视图。 */
function applyExtensionsChanged(payload?: string): void {
  let change: { type?: unknown; ids?: unknown; restoreHolds?: unknown; addonEngine?: unknown }
  try { change = JSON.parse(payload || '') } catch { return }
  // LocalPluginCheck observes these directly. Never reload views or spaces for a runtime check.
  if (change.type === 'plugin-runtime') return
  if (change.type === 'theme') {
    void import('./stores/themeStore').then((m) => m.useTheme.getState().reloadThemes())
    return
  }
  const ids = Array.isArray(change.ids) ? change.ids.filter((x): x is string => typeof x === 'string') : []
  void enqueueReconcile(async () => {
    if (change.type === 'amadeus-plugin' && ids.length === 1 && Array.isArray(change.restoreHolds)) {
      const { receiveRestoreHolds } = await import('./amadeus/plugins/addons/absorbs')
      const current = usePluginStore.getState().plugins.find((p) => p.id === ids[0])
      if (current) receiveRestoreHolds(current, change.restoreHolds)
    }
    await Promise.all(ids.map((id) => usePluginStore.getState().reloadOne(id).catch((e) => console.warn(`[amadeus] 插件 ${id} 跨窗重载失败`, e))))
    // 沙箱「安装到我的 Forsion」装的是带工具 / 技能的拓展(12-18 起),或「让 Tangu 适配」换上 / 换回了这种拓展(第 6 步):主窗口让引擎重扫后再点名(engineHalf.ts 自己只认主窗口、开关开着)
    if (change.addonEngine === true) void import('./amadeus/plugins/addons/engineHalf').then((m) => m.addonEngineReinstalled())
  })
    // 捆绑包内嵌 Space 要等插件视图注册完才过得了闸;space 类型没有 id,直接重扫。
    .then(() => import('./userSpaces'))
    .then(async (m) => { await m.loadUserSpaces(); m.settleAsyncStartupSpace() })
}

let amadeusBooted = false
let attachToActiveVault = false
/** 幂等应用引导:装插件 + 恢复上次 Vault。
 *  ⚠️ 触发点**不在** amadeus-editor 视图上,而是这几处宿主:左栏 AmadeusPagesView / dbAggregateStore
 *  (日历·待办)/ Composer2 · AgentDesk · ChatWikiLink(聊天引用笔记)/ MobileRoot / MiniRoot。
 *  新壳若只挂 amadeus-editor 则谁都不触发 —— mini 卡片就是这么栽的(只挂主区 leaf,左栏永不挂载
 *  → Amadeus 恒显「打开 Vault 文件夹」空态)。 */
export function ensureAmadeusReady(opts?: { attachOnly?: boolean }): void {
  if (!amadeusAvailable()) return
  if (amadeusBooted) { retryFailedVaultRestore(); return }
  amadeusBooted = true
  installAmadeusPlugins()
  attachToActiveVault = opts?.attachOnly === true
  const state = usePageStore.getState()
  if (state.vaultRoot == null) trackRestore(state.onlineVaultOpening ?? state.restoreVault(opts))
  // 云端冷启动断网(GET /vaults、/tree 失败)时库没装上:网络回来自己重开,不用重启 app。
  // 不只靠 online —— 「请求失败但系统仍算在线」时它不会来,所以再进笔记(任一处调 ensureAmadeusReady)、
  // 回到前台也各重试一次。只在上一次 restoreVault 抛错、且至今没有库时才动,装上了的库绝不重开(会顶掉正在看的笔记)。
  if (typeof window !== 'undefined') {
    window.addEventListener('online', retryFailedVaultRestore)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryFailedVaultRestore() })
  }
}

// 在途去重:vaultLoading 是按面板记的,online 与再进笔记可能同一刻到。
let vaultRetry: Promise<void> | null = null
// 在途时来的重试请求不能丢(Codex 评审 P2):挂住的请求 30 秒才失败,网络早就回来了,online 已经错过。
let retryWanted = false
let idleWatch: (() => void) | null = null
function trackRestore(p: Promise<void>): void {
  vaultRetry = p.finally(() => {
    vaultRetry = null
    if (retryWanted) { retryWanted = false; retryFailedVaultRestore() }
  })
}
function retryFailedVaultRestore(): void {
  const s = usePageStore.getState()
  if (s.vaultRoot != null) { retryWanted = false; return }
  if (vaultRetry) { retryWanted = true; return }
  if (s.vaultLoading) {
    // 别处(换账号、切云端 / 本地)发起的那一趟:等它落地再看要不要重试
    retryWanted = true
    idleWatch ??= usePageStore.subscribe((n) => {
      if (n.vaultLoading) return
      idleWatch?.(); idleWatch = null
      if (retryWanted) { retryWanted = false; retryFailedVaultRestore() }
    })
    return
  }
  if (!s.vaultRestoreFailed) return
  trackRestore(s.restoreVault({ keepOpenNote: true, attachOnly: attachToActiveVault }))
}
