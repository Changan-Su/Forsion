import { installActivitySources } from './views/activity/databaseSources'
import { Bell as ActivityIcon } from 'lucide-react'
import { ActivityButton, ActivityView } from './views/activity/ActivityView'
import { activityEnabled, openActivity, useActivity } from './views/activity/activity'
import { navigationParams, navigationSig } from '@lcl/engine/navigationTarget'
import { openMiniWindow } from './mini/openMiniWindow'
import { registerAmadeusViews } from './features/amadeus'
import { inboxAvailable, desktopActivityAvailable } from './features/runtime'
import { registerOperationsViews } from './features/operations'
import { amadeusAvailable } from './features/runtime'
import { registerMiniViews } from './mini/miniViews'
/** 真实引擎装配:注册视图(会话/对话)+ ribbon + 命令 + 默认布局。替代 demoBootstrap。 */
import { FileVideo, Folder, Plus, Command as CommandIcon, Moon, Languages, Store, Settings, FileText, ListTree, Search, Inbox, Mail, PanelLeft, PanelRight, PanelBottom, Code2, Activity, AppWindow, Sun, TextCursorInput } from 'lucide-react'
import type { LucideIcon, LucideProps } from 'lucide-react'
import { onLeafClose, ensurePinnedTopSeed, registerView, addCommand, addRibbonIcon, openCommandPalette, useCommandStore, useWorkspace, useSpaceStore, getActiveSpace, setActiveSpace, openRedirectType, seedSpaceWindowLayout, BOOT_ACTIVE_SPACE_ID, getView, label, recordNav, useNav, activeMainPanel, setEngineI18n, setRibbonActions, openObject, UI_MODE, WINDOW_SPACE_ID, supportsMiniPanel, LCL_MESSAGES, installViewModeCommands } from '@lcl/engine'
import { toggleSpaceOrganizer } from './views/SpaceOrganizer'
import { requestHomeEdit } from './views/homeWidgets'
import type { ViewProps } from '@lcl/engine'
import { useEffect } from 'react'
import { refreshModelPreferences } from './services/modelPreferences'
import { chosenEngineKey, subscribeTranslationChoice } from './amadeus/plugins/translationEngines'
import { focusRef } from './services/engine/targets'
import { windowKind } from './windowKind'
import { agentSettingsTargets, resolveAgentSettingsTarget, suggestSettingsTargets } from './components/settingsTarget'
import { SETTINGS_SEARCH_INDEX } from './components/settingsSearchIndex'
import { askString } from '@amadeus/components/askString'
import { useQuickFind } from './quickFind'
import { findSupported, openFindBar } from './findInPage'
import { useRecentViews } from './recentViews'
import { planChatRestore, planSpaceSwitch } from './sessionOpenPlan'
import { registerSpaces, applyStartupLanding } from './spaces'
import { resolveSpaceLanding } from './spaceLanding'
import { loadUserSpaces, settleAsyncStartupSpace, parkOnStartupFallback, saveCurrentAsSpace, createBlankSpace } from './userSpaces'
import { installAmadeusPlugins } from './amadeusPlugins'
import { resetGuide } from '@amadeus/plugins/guideTips'
import { installTanguProbe } from './tanguProbe'
import { installBuiltins } from './builtins'
import { AccountCard, accountCardWanted, settingsInAvatarMenu } from './components/AccountCard'
import { RestartUpdateButton } from './components/RestartUpdateButton'
import { UnitSwitcher } from './components/UnitSwitcher'
import { installTanguSlice, useApp } from './stores/appStore'
import { PRODUCT } from './product'
import { useTheme, useVisualTheme, toggleVisibleMode } from './stores/themeStore'
import { notifyApp, useNotifications } from './stores/notificationStore'
import { cycleLocale, registerMessages, subscribeLocale, translate, useI18n } from './i18n'
import { forgetPlayer, playerKey } from './media/playerLease'
import { MediaPlayerView } from './media/MediaPlayerView'
import { installMediaLayer } from './media/browser'
import { installObjectLayer } from './objects/install'
import { WorkspaceView, OutlineView } from './views/WorkspaceView'
import { NewTabView } from './views/NewTabView'
import { HomeEmptyView } from './views/HomeEmpty'
import { InboxReaderView } from './views/inbox/InboxReaderView'
import { registerInboxListSource } from './views/inbox/inboxListSource'
import { INBOX_WORKSPACE_MODE } from './views/workspaceMode'
import { WsFileView } from './views/WsFileView'
import { CodeStudioView } from './views/CodeStudioView'
import { CodingNavigationView } from './views/coding/CodingNavigationView'
import { ChangelogView } from './views/ChangelogView'
import { initUiZoom } from './uiZoom'
import { syncDevCommands } from './devCommands'
import { achievementsVisible, setAchievementsEntry, watchAchievementsVisible } from './achievementsEntry'
import { isSmoothCaretOn, setSmoothCaret } from './smoothCaret'
import { matchFileType, fileTypeBaseName, setResetCardCeremonyHandler } from './amadeus/plugins/pluginStore'
import { moveModeLastOnce, reorderCommandsOnce } from './amadeus/plugins/ribbonAction'
import { installFeedbackIcon, installFeedbackCommand } from './feedbackChannel'
import { MusePreferences } from './components/SpecialAgentsTab'
import type { TanguHost } from './amadeus/plugins/tanguSeam'
import { ActivityLogView } from './views/ActivityLogView'
import { ActiveWindowView } from './views/ActiveWindowView'
import { ActivityDashboardCard, InboxDashboardCard } from './views/DashboardCompactViews'
import { initCloudAchievements, track } from './achievements/store'
import { openLetterReference } from './views/activity/letterReference'
import { installDeepLinks, registerDeepLinkOpener } from './deepLinkInstall'
import { installFormIntake } from './amadeus/store/formIntake'
import { installOpenFiles } from './openFileInstall'
import { FILE_VIEW_PARAM } from './viewFileMatch'
import { installFileTabMenu } from './fileTabMenu'
import { presentResetCardCeremony } from './components/ResetCardCeremony'
import type { AccountQuotaView } from './services/accountQuota'
import { trackChatActivations } from './views/agentProfileNav'
import { isDelegatedAdmin } from './services/delegatedAdmin'
import { iconForPath } from './services/fileKinds'

// 本文件自有的词条(命名空间 `bootengine.*`,勿与别处撞键)。视图 displayName / 命令 title 都是
// **惰性**求值的函数,所以一律在函数体里调 translate(),语言切换后重取即新文案(勿提到模块常量里)。
registerMessages({
  'bootengine.view.dashboard': { zh: '仪表盘', en: 'Dashboard' },
  'bootengine.view.image': { zh: '图片', en: 'Image' },
  'bootengine.view.media': { zh: '媒体', en: 'Media' },
  'bootengine.view.pluginFile': { zh: '插件文件', en: 'Plugin file' },
  'bootengine.cmd.quickFind': { zh: '快速查找', en: 'Quick find' },
  'bootengine.cmd.openNote': { zh: '打开笔记', en: 'Open note' },
  'bootengine.cmd.setActiveSpace': { zh: '切换 Space', en: 'Switch Space' },
  'bootengine.cmd.findInPage': { zh: '页内查找', en: 'Find in page' },
  'bootengine.cmd.openMini': { zh: '打开 Mini 卡片', en: 'Open mini card' },
})

const ws = () => useWorkspace.getState()
const app = () => useApp.getState()
/** 空占位内容(订阅 i18n,语言切换即时生效)。同一个视图服务左右侧栏与**底部面板**,
 *  故文案按所在区取:底部说「面板」不说「侧栏」。tab 标题在 displayName 里拿不到 leaf,
 *  只能在这儿按区改写(WbTab 订阅了 onDidTitleChange,改完即刷)。 */
/** 库外文件标签按种类给图标(同 Desk 名字胶囊,fileKinds.iconForPath;11-23 Desk 标签栏互通方案 ③),不再一律一张纸。 */
function WsFileTabIcon({ params, size }: { params: Record<string, unknown>; size: number }) {
  const Icon = iconForPath(String(params.path || params.name || ''))
  return <Icon size={size} className="wb-tab-ic" />
}

function SidebarEmptyView({ leaf }: ViewProps) {
  const { t } = useI18n()
  const bottom = leaf.loc === 'bottom'
  useEffect(() => { if (bottom) leaf.setTitle(t('panel.emptyTitle')) }, [bottom, leaf, t])
  return <div className="wb-sidebar-empty">{t(bottom ? 'panel.empty' : 'sidebar.empty')}</div>
}
/** Ribbon 明暗钮的图标跟随当前明暗:暗色显示 Sun(点了变亮),亮色显示 Moon(点了变暗)。
 *  做成读 store 的组件而不是换注册:RibbonItem.icon 是静态字段,主页坞 / 移动单列壳也直接拿它渲染。 */
const ThemeModeIcon = ((props: LucideProps) => {
  const dark = useVisualTheme((s) => s.mode === 'dark')
  return dark ? <Sun {...props} /> : <Moon {...props} />
}) as unknown as LucideIcon

let installed = false
/** 委托管理员下命令面板 / 快捷键留下的命令(见 installEngine 末尾的剪枝)。 */
const DELEGATED_COMMANDS = new Set(['toggle-left', 'toggle-right', 'theme-mode', 'theme-skin', 'theme-lang', 'toggle-locale', 'nav-back', 'nav-forward', 'reset-layout', 'open-settings'])

/** activateTangu = Tangu 唯一的入口(features/tangu.tsx 导出的那个):静态 import 进来的(dev / 网页 / 手机),
 *  或者打包版从界面包里取出来的(coreTangu/load.ts,界面热更新 4b)。这里不静态引它:一引,打包版的主产物里
 *  就多了一份 Tangu 的模块状态,和运行时加载的那份各管各的。 */
export function installEngine(activateTangu: (host: TanguHost) => void, options: { explicitMediaResume?: boolean } = {}): void {
  if (installed) return
  installed = true

  // LCL 引擎的 i18n 接缝:注入宿主 hook + 非 hook 的 translate(引擎自身不依赖 desktop 的 i18n 实现);
  // 引擎自带的 lcl.* 文案先并进宿主字典,切语言走宿主 context 当场生效。
  registerMessages(LCL_MESSAGES)
  setEngineI18n(useI18n, translate)
  // 对象层(LCL 对象统一):能力 / 确认 / 失败上报 + Space 等对象类型与动作。三端都经这里装,不另补。
  installMediaLayer(undefined, options.explicitMediaResume)
  installObjectLayer()
  installFileTabMenu()
  // 标签页标题是建面板那一刻快照进布局的:切语言后没被视图改过名的面板(「主页」等)按新语言重取(W-10)
  subscribeLocale(() => useWorkspace.getState().retitleDefaults?.())

  // 内置插件(浏览器 / 终端):默认开,可在 设置 → Forsion 插件 关掉。**放最前面**——它同时接管
  // 主进程回投的外链(app:open-url),排在几十个 registerView 之后的话,那些调用里任一处抛错
  // 都会让全应用的外链彻底失效(主进程已不再自己 openExternal)。也满足「早于布局恢复」的要求。
  installBuiltins()

  // 统一「工作区」视图(合并 原会话列表/工作区文件/笔记库):非 singleton —— 左右侧栏各放一个,
  // 各自独立的模式覆盖(存 leaf params);同侧防重复靠 openView 的「同侧同类型复用」。
  registerView({ type: 'workspace', kind: 'collection', displayName: () => app().tr('view.workspace'), icon: Folder, factory: (props) => <WorkspaceView {...props} /> })
  // 统一「大纲」视图(合并 原目录/Amadeus 大纲):随活动主视图切换采集器。
  registerView({ type: 'outline', kind: 'aux', embeddable: true, displayName: () => app().tr('view.outline'), icon: ListTree, factory: (props) => <OutlineView {...props} />, singleton: true })
  // Tangu 唯一的入口:store 半身 + 视图 + 给宿主的接缝 + ctx.tangu 探针 + 命令(界面热更新 3b / 3c)。排在这里同时满足两条:
  // 早于布局恢复(视图要先进注册表),早于 installAmadeusPlugins(ctx.tangu 的有无在建 plugin context 那一刻定)。
  activateTangu({ MusePreferences, installSlice: installTanguSlice, installProbe: installTanguProbe })
  // 新建标签页(空白启动器):列出所有视图按 主区/侧区 分类,选中即在对应区打开。
  registerView({ type: 'launcher', kind: 'page', displayName: () => app().tr('newtab.title'), icon: Plus, factory: (props) => <NewTabView {...props} /> })
  // 工作区文件预览标签页(多实例,params.path 随布局持久化;打开一律走 views/wsFileNav.openWsFile,
  // 替代原 chatbox 上方的浮层预览 —— 浮层暂时停用,见 appStore.setFilePreview)。无条件注册:
  // Tangu Web 恢复含 wsfile 的布局不被整份丢弃,视图内对缺失的 host 能力自兜底占位。
  registerView({ type: 'media-player', kind: 'page', displayName: () => translate('media.player'), icon: FileVideo, factory: props => <MediaPlayerView {...props} /> })
  onLeafClose(leaf => {
    if (leaf.type === 'media-player') forgetPlayer(playerKey(useSpaceStore.getState().activeSpaceId, leaf.id))
  })
  registerView({ type: 'wsfile', kind: 'entity', rightCompanions: [{ type: 'chat-panel', params: { followActive: true } }], idParam: 'path', displayName: () => app().tr('view.wsfile'), icon: FileText, TabIcon: WsFileTabIcon, factory: (props) => <WsFileView {...props} /> })
  // Coding Space 主界面(Code | Preview 工作台);仅在产品档案点名 coding 时注册。
  if (PRODUCT.nativeFeatures === undefined && PRODUCT.spaces.includes('coding')) {
    registerView({ type: 'code-studio', kind: 'page', rightCompanions: [{ type: 'workspace', params: { mode: 'files' } }], displayName: () => app().tr('view.codeStudio'), icon: Code2, factory: (props) => <CodeStudioView {...props} />, singleton: true })
    registerView({ type: 'coding-navigation', kind: 'collection', displayName: () => app().tr('space.coding'), icon: Code2, factory: () => <CodingNavigationView /> })
  }
  registerOperationsViews()
  // 「更新」标签页(更新日志 + 下载/安装):检测到新版自动弹出;任何产品变体都注册。
  registerView({ type: 'changelog', kind: 'page', embeddable: true, displayName: () => app().tr('view.changelog'), icon: FileText, factory: () => <ChangelogView />, singleton: true })
  // 活动日志实时视图(开发者工具):恒注册,⌘K 入口由开发者选项开关控制(activityViewCommand)。
  registerView({
    type: 'activity-log', kind: 'page', embeddable: true,
    displayName: () => app().tr('view.activityLog'), icon: Activity,
    factory: () => <ActivityLogView />, singleton: true,
    dashboard: { sizes: ['wide', 'lg', 'full'], defaultSize: 'wide', surface: 'summary', factory: (_props, ctx) => <ActivityDashboardCard size={ctx.size} /> },
  })
  // 前台窗口采样调试面板(开发者工具):同款纪律 —— 视图恒注册,⌘K 入口跟着采样开关走。
  registerView({ type: 'active-window', kind: 'page', embeddable: true, displayName: () => app().tr('view.activeWindow'), icon: AppWindow, factory: () => <ActiveWindowView />, singleton: true })
  // 空侧栏占位:侧栏关空/拖空后由 closeLeaf/dropView 自动补上,保住 group 作拖放靶(整组只剩它时 tab 条隐藏,见 engine.css)。
  registerView({ type: 'sidebar-empty', kind: 'page', displayName: () => app().tr('sidebar.emptyTitle'), icon: PanelLeft, factory: (props) => <SidebarEmptyView {...props} />, closable: false })
  // 主区空态占位:关掉最后一个主区 tab 后 closeLeaf 就地把该 leaf 变成它(Forsion 品牌图 + 新建;tab 条隐藏机关同 sidebar-empty)。
  registerView({ type: 'home', kind: 'page', displayName: () => app().tr('newtab.title'), icon: Plus, factory: () => <HomeEmptyView />, closable: false })

  registerAmadeusViews()

  // Inbox: desktop/Unit engine inbox, or Web/mobile client storage fed by cloud broadcasts.
  // Registration and polling share inboxAvailable(); public Unit visitors use Extend's account channel.
  if (inboxAvailable()) {
    // 收件箱列表 = 统一「工作区」视图的一个列表源(2026-09-11,与青鸟收藏夹同一条契约);阅读面板声明 workspaceSource,
    // 它做活动主视图时左栏自动切到收件箱。inbox-list 类型保留给仪表盘卡片;整页渲染也换成 WorkspaceView ——
    // 移动端单列壳的持久化布局不跑 lcl 的退役迁移,留着的 inbox-list 叶子照样落到新 UI。
    registerInboxListSource()
    registerView({
      type: 'inbox-list', kind: 'collection', embeddable: true,
      displayName: () => app().tr('inbox.list'), icon: Inbox, factory: (props) => <WorkspaceView {...props} defaultMode={INBOX_WORKSPACE_MODE} />, singleton: true,
      dashboard: { sizes: ['wide', 'lg', 'full'], defaultSize: 'lg', surface: 'summary', factory: (_props, ctx) => <InboxDashboardCard size={ctx.size} /> },
    })
    registerView({ type: 'inbox-reader', kind: 'page', displayName: () => app().tr('inbox.reader'), icon: Mail, factory: (props) => <InboxReaderView leaf={props.leaf} />, singleton: true, workspaceSource: INBOX_WORKSPACE_MODE })
  }

  // Space:注册(注册序 = ribbon 顶部默认序,排在商店等功能图标之上;每个 Space 贡献一个可拖动的 ribbon 顶部图标)。
  // 同时按当前活动 Space 设侧栏默认,使恢复的非 Tangu Space 在首次 toggle 前即正确。
  trackChatActivations()
  registerMiniViews()
  registerSpaces()
  // 启动策略(仅主窗、非移动端)。「设置 → Spaces → 启动时进入」:
  //  · 上次退出的那个 Space(LAST_EXIT_SPACE):id 不动,布局键原样交给 tryRestoreLayout
  //    → 连同上次开着的标签页一起回来。仍走一次归档(from===to 只写命名槽、不碰布局键),
  //    好让此后切到别的 Space 再切回来时槽里是新的。
  //  · 固定某 Space:冷启动进**那个 Space 自己上次的布局**(不是上次退出那个 Space 的布局 ——
  //    那是原来的 bug;也不是每次都推倒重建 —— 那是修那个 bug 时的过头做法,表现为
  //    「每次重启都丢上次打开的文件」)。
  // 卫星窗(detached/mini)有各自隔离的布局键 → 跳过,各恢复自身布局。
  // 手机 App 也走这里(UI_MODE 在那里是 'desktop'):它的单列存档由 adoptSpaceLayoutCold 一并交接(singleColumnStore 同名导出),
  // 赶在 SingleColumnHost 还原之前。网页单列壳仅在公开主页入口读取启动偏好。其他网页
  // 除显式 Unit 目标和旧入口迁移外，恢复上次退出的 Space。
  if (windowKind() === 'main' && UI_MODE !== 'mobile') {
    // 上次退出在哪:用模块装载时的快照,**不是**此刻的 activeSpaceId —— 上面的 registerSpaces()
    // 已经把「尚未注册」的用户 Space id 归一成了产品默认(见 BOOT_ACTIVE_SPACE_ID 的注释)。
    if (applyStartupLanding(BOOT_ACTIVE_SPACE_ID).waitingFor !== null) parkOnStartupFallback()
  } else if (windowKind() === 'main' && UI_MODE === 'mobile' &&
      (PRODUCT.publicWebHome || resolveSpaceLanding(BOOT_ACTIVE_SPACE_ID).page || (window.tangu?.unitPage && window.tangu.unitLaunchSpace))) {
    applyStartupLanding(BOOT_ACTIVE_SPACE_ID, true)
  }
  // Space 窗口(整个 Space 开在自己的窗口里):第一次打开照这个 Space 存着的布局摆,之后记自己的。须在 Dockview 就绪之前。
  seedSpaceWindowLayout()
  const activeSpace = getActiveSpace()
  if (activeSpace) {
    ws().setSidebarDefaults(activeSpace.sidebarDefaults)
    ws().setSideProfile(activeSpace.id, activeSpace.resizableSides ?? {}, activeSpace.sideDefaultScale, activeSpace.bottomSpan) // 首启 Space 的可拖宽侧栏画像(须先于 onReady 的 pinSides)
    // 固定 View 只在主窗生效:卫星窗(detached / mini)里只有被撕出去的那几个视图,不该被别人的固定清单管着。
    // Space 窗口是整个 Space,固定清单照样管(晚注册的 Space 由 DetachedRoot 等到之后再配一遍)。
    if (windowKind() === 'main' || WINDOW_SPACE_ID) ws().setPinned(activeSpace.pinned)
  }
  // Forsion 插件在启动期就装(此前只在 Amadeus/Calendar/聊天输入框挂载时懒引导 → 从 Inbox 之类的 Space
  // 冷启动时插件根本没装):插件视图要尽早进注册表,内嵌 Space 才通得过「视图已注册」闸、旧布局引用
  // 插件视图也才恢复得回来。装完由 installAmadeusPlugins 自己补跑 loadUserSpaces。vault 恢复仍然懒。
  // unit 设备页(B 端渲染)没有 vault 桥(window.amadeus 缺席,本地 vault 面=v2.1)但**必须装宿主**:
  // 对方设备的插件清单经 unit/plugins 分发,视图/命令类插件不依赖 vault 即可工作(方案 §11.4)。
  // 插件的 Tangu 只读探针(ctx.tangu)已由上面的 activateTangu 装好(必须早于这里)。见 amadeus/plugins/tanguSeam.ts。
  // 委托管理员不装插件:插件前端自己发请求、自己加入口,全在那台设备的白名单外(unit/plugins 放行只为老壳启动不报错)。
  const delegatedAdmin = isDelegatedAdmin()
  // 置顶迁移只依赖本地存档,在异步插件与用户 Space 装载前先请求写锁。
  if (!delegatedAdmin) void ensurePinnedTopSeed(window.tangu?.spacesUserExists)
  if ((window.amadeus || window.tangu?.unitPage) && !delegatedAdmin) installAmadeusPlugins()
  // 插件的 ctx.app.openSettings(插件层发窗口事件,这里转给应用层;口径同宿主深链)
  window.addEventListener('forsion:open-settings', (e) => {
    const target = (e as CustomEvent<unknown>).detail
    if (typeof target === 'string' && target) useApp.getState().openSettings(target as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0])
  })
  // ctx.handoff 的按钮:要的插件没装或太旧,去商店里找它
  window.addEventListener('forsion:open-market', (e) => {
    const query = (e as CustomEvent<unknown>).detail
    if (window.tangu?.marketList) useApp.getState().openMarket(typeof query === 'string' ? query : undefined)
  })
  // 插件的 ctx.app.showResetCardCeremony(pluginStore 已只放行首方内置包):弹与账号菜单同一张用卡动画。
  // 缺的上限按 -1(不限)补 → 那一行不画,不会凭空编出百分比
  setResetCardCeremonyHandler((r) => {
    const view = (q?: { dailyLimit?: unknown; dailyRemaining?: unknown; weeklyLimit?: unknown; weeklyRemaining?: unknown }): AccountQuotaView => ({
      dailyLimit: Number(q?.dailyLimit ?? -1), dailyRemaining: q?.dailyRemaining as number | undefined,
      weeklyLimit: Number(q?.weeklyLimit ?? -1), weeklyRemaining: q?.weeklyRemaining as number | undefined,
    })
    const left = Number(r?.remainingCards)
    // cardType:Extend 分档重置卡起带上服务端回执里用掉的卡型,动画写明用的是哪张;认不出 / 没有就不写
    presentResetCardCeremony({ scope: 'both', before: view(r?.before), after: view(r?.after), remainingCards: Number.isFinite(left) ? left : undefined, cardType: typeof r?.cardType === 'string' ? r.cardType : undefined })
  })
  // 用户自定义 Space(L0 数据 Space):~/.tangu/spaces 异步装载(注册完成后 ribbon 自动出现);仅桌面。
  // 上面的同步策略跑在装载之前,若目标是某个用户 Space,那时它还没注册 → 装载完成后补定位。两种补法:
  //  · 固定启动 Space:走正常切换(此时已晚于 onReady,api 就绪),它会存出回退 Space 的布局并还原目标
  //    Space 上次的(没有才重建默认)。仅此情形有一瞬 Tangu→目标;目标是内置 Space 时整段早退不闪。
  //  · 上次退出的 Space:布局键里本来就是它的现场(tryRestoreLayout 已吃下),只是 registerSpaces() 把
  //    活动 id 归一成了产品默认 → **冷**定位回去(setActiveSpace 会把这份现场 saveNamed 进产品默认的槽
  //    = 归档到别人名下),顺手补该 Space 的侧栏默认/可拖宽画像。
  if (window.tangu?.spacesList && !delegatedAdmin) void loadUserSpaces().then(settleAsyncStartupSpace).catch(() => {})

  // 「当前会话」按 Space 分账(2026-08-23):切 Space 时把老 Space 那条存进账本、还原新 Space 上次那条。
  // 不分账的话所有跟随档 chat leaf 共用一个 activeId —— Tangu 主 tab 开的会话会原样出现在 Amadeus 侧栏
  // 那份陪伴聊天里,且双向互拖(用户实报)。判定见 planSpaceSwitch;Space **内部**的跟随语义原样不动。
  // 只留内存:多窗口按 URL 参数隔离(勿写 localStorage),重启后照旧走 appStore 的启动兜底。
  const spaceSessions = new Map<string, string | null>()
  // 使用指南「换一个 Space」那条任务的计数。启动后 3s 内的切换不算:冷启动恢复上次的 Space 也会改 activeSpaceId。
  // ponytail: 3s 是估的;真被冷启动误计,改成只在 Ribbon 点击 / 快捷键那几处 track。
  const spaceSwitchFrom = Date.now() + 3000
  useSpaceStore.subscribe((s, p) => {
    if (s.activeSpaceId === p.activeSpaceId || Date.now() <= spaceSwitchFrom) return
    track('space.switch')
    if (s.activeSpaceId === 'muse') track('muse.open') // 指南「Muse」那章:Muse / Historian 缺省就开着,任务是去看一眼
  })
  useSpaceStore.subscribe((s, p) => {
    if (s.activeSpaceId === p.activeSpaceId) return
    // 手机主页(一页式 Space)里点开的会话是被带到 Tangu 去开的(引擎的 redirectOpenFromOnePage):此刻的 activeId 就是正要开的
    // 那条(「新对话」则是 null),不能换成 Tangu 上次那条。主页自己没有会话,这一下不进账本。
    if (openRedirectType() === 'chat') return
    const a = app()
    const alive = (id: string): boolean => a.sessions.some((x) => x.id === id) || a.archivedSessions.some((x) => x.id === id)
    // Space 账本只是恢复该 Space 上次的聊天焦点,不是一次用户「进入 Project」动作。
    // 若走 setActiveId 的默认副作用,切回 Tangu 会把该会话所属项目(常见即默认工作区)强制展开。
    a.setActiveId(planSpaceSwitch(spaceSessions, p.activeSpaceId, s.activeSpaceId, a.activeId, alive), { revealWorkspace: false })
  })

  // 对话会话切换 → 喂 per-tab 导航历史 + 启动器「最近使用」。
  // 时序:点会话列表是 setActiveId → openView,订阅同步 fire 时目标 chat leaf 可能尚未就位/激活,
  // 推迟一拍(microtask)再问当前活动主 leaf。back/forward 复原:restore() 同步触发本订阅时
  // go() 的该 leaf 恢复事务仍在运行,microtask 里 record 仍被闸。
  // ⚠️ 归属必须是**主区活动 leaf**,不能用 focusedChatLeafId:它跟着「最后被激活的聊天」跑,而侧栏那份
  //    常驻陪伴聊天一被点就把它抢走 —— 历史记进侧栏的栈,箭头只读主区活动 tab 的栈 → 箭头恒灰(实报的
  //    「有时候失效」)。侧栏聊天自身不记历史(用户 2026-08-17 拍板:谁都不记)。
  useApp.subscribe((s, p) => {
    const id = s.activeId
    if (!id || id === p.activeId) return
    const originSpace = useSpaceStore.getState().activeSpaceId
    queueMicrotask(() => {
      if (useSpaceStore.getState().activeSpaceId !== originSpace || app().activeId !== id) return
      // openSession sets activeId before opening/activating its destination. Read
      // the settled owner here: capturing the source would pollute it on ⌘-click.
      // Dockview's activePanel may be a sidebar; keep using the focused main group.
      // The mobile shell has no Dockview API and exposes its main leaf directly.
      const api = ws().api
      const main = api ? activeMainPanel(api) : null
      const owner = api ? main ? ws().leafById(main.id) : null : ws().getActiveLeaf()
      // Pinned Mini chats record the visible session through mainTabs below.
      // The global active ID can change during boot while that session stays pinned.
      const pinnedMini = windowKind() === 'mini' && owner?.params.followActive === false
      const leafId = owner?.loc === 'main' && owner.type === 'chat' && !pinnedMini ? owner.id : null
      recordNav(leafId, `chat:${id}`, (context) => {
        if (context && !context.isCurrent()) return
        // 状态在**复原当时**现读:主聊天可能已被冻成钉住档(见 sessionNav.freezeMainPrimary)。
        const w = ws()
        const cur = leafId ? w.leafById(leafId) : null
        if (!cur) throw new Error('Navigation View no longer exists')
        switch (planChatRestore(cur)) {
          case 'follow': app().setActiveId(id); break
          case 'pin': cur!.setParams({ sessionId: id }); break
          case 'navigate': w.navigateLeaf(leafId!, 'chat', { sessionId: id, followActive: false }); break
        }
      }, app().sessions.find(session => session.id === id)?.title ?? undefined)
    })
    const title = s.sessions.find((x) => x.id === id)?.title
    useRecentViews.getState().record({ key: `chat:${id}`, kind: 'chat', id, title: title || app().tr('workbench.chat') })
  })

  // 「最近使用」扩展到所有主区文件 + 功能视图(chat/note 已在上面 / amadeusViews 记账,此处只补其余):
  // 订阅主区标签变化 → 看活动主 leaf 的 __type + 身份参数记账。无身份的辅助视图(工作区/大纲/启动器等)不记。
  // 只认 mainTabs 引用变化 —— 2026-08-20 起 refreshTabs 把「身份参数指纹」(identitySig)算进比对、
  //   setParams 也发 refreshTabs,所以「同一个 tab 里换一个文件」这类**就地跳转**同样会到达这里
  //   (此前一律看不见 → 用户实报「同一个 View 里页面跳转,前进后退无法识别」)。
  const RECENT_FILE_PARAM: Record<string, string> = {
    ...FILE_VIEW_PARAM, // 与树行高亮共用一张(曾各抄一份,仪表盘改名后两份都漏)
    'wsfile': 'path', // 工作区文件预览:只记有 path 的(tkey 瞬态目标无 path → 天然排除,重开不了)
  }
  const RECENT_VIEW_TYPES = new Set(['calendar', 'todo-list', 'inbox-reader', 'agents-detail', 'code-studio', 'automation-detail'])
  let lastRecentKey = ''
  useWorkspace.subscribe((st, prev) => {
    if (st.mainTabs === prev.mainTabs) return // 主区标签(含激活)变化才看
    const api = ws().api
    // ⚠️ 移动单列壳 `api` 恒 null → 退回激活的主 tab + leafById(两壳都有);类型取 tab.type,
    //    单列壳 navigateLeaf 存的是裸参数、不带 __type。不退:手机上文件/功能视图一条历史、一条最近使用都不记,
    //    安卓返回键从 PDF 直接关标签(笔记丢了),check:parity 抓不到。桌面 api 为空时 mainTabs 恒 [],行为不变。
    //    迷你面板也是单列 store,但不退:它的主 leaf 是紧凑视图(插件的 plugin:*:mini 适配器),记进与主窗共享的
    //    最近使用 = 主窗把紧凑适配器开进主区(Codex 评审);同理 amadeusViews 的仪表盘跳过在迷你面板里不生效。
    const tab = api || windowKind() === 'mini' ? undefined : st.mainTabs.find((t) => t.active)
    const p = api ? activeMainPanel(api) : tab ? ws().leafById(tab.id) : null
    const params = (p?.params ?? {}) as Record<string, unknown>
    const type = tab ? tab.type : typeof params.__type === 'string' ? params.__type : ''
    const fileParam = RECENT_FILE_PARAM[type]
    // Record every changed View, including a non-focused half of a split. Recently-used
    // presentation below still follows the focused View; navigation belongs to its owner.
    for (const tab of st.mainTabs) {
      const old = prev.mainTabs.find(item => item.id === tab.id)
      if (old && old.type === tab.type && old.sig === tab.sig && old.title === tab.title) continue
      const owner = ws().leafById(tab.id)
      if (!owner) continue
      const snapshot = navigationParams(owner.params)
      const field = RECENT_FILE_PARAM[owner.type]
      // 对话 Space 的 Mini 那一格(mini-tangu)也按会话记:Mini 里换会话(下拉 / 对话里的会话链接)前进后退得回得去(12-04)。
      const miniChat = owner.type === 'mini-tangu' && windowKind() === 'mini'
      const sid = owner.type === 'chat' || miniChat ? (snapshot.followActive === false ? snapshot.sessionId : app().activeId) : undefined
      const key = sid ? `chat:${String(sid)}`
        : field && typeof snapshot[field] === 'string' ? `file:${owner.type}:${String(snapshot[field])}`
          : RECENT_VIEW_TYPES.has(owner.type) || owner.type.startsWith('plugin:') ? `view:${owner.type}:${navigationSig(snapshot)}` : null
      if (!key) continue
      const targetType = owner.type, targetId = owner.id
      recordNav(targetId, key, (context) => {
        if (context && !context.isCurrent()) return
        if (!ws().leafById(targetId)) throw new Error('Navigation View no longer exists')
        ws().navigateLeaf(targetId, targetType, sid ? { ...snapshot, sessionId: sid, followActive: false } : snapshot)
        if (miniChat && sid) app().setActiveId(String(sid)) // 同 Mini 会话下拉:活动会话跟着换(发消息、标题都读它)
      }, tab.title)
    }
    if (fileParam && typeof params[fileParam] === 'string') {
      const path = params[fileParam] as string
      const key = `file:${type}:${path}`
      if (key === lastRecentKey) return
      lastRecentKey = key
      // 插件复合后缀文件与树上/tab 同口径剥全后缀(Foo.canvas.md → Foo),别的文件保持原样文件名。
      const ft = type === 'amadeus-plugin-file' ? matchFileType(path) : undefined
      const title = ft ? fileTypeBaseName(path, ft.extensions) : path.split(/[\\/]/).pop() || path
      useRecentViews.getState().record({ key, kind: 'file', id: path, viewType: type, title })
    } else if (RECENT_VIEW_TYPES.has(type) || type.startsWith('plugin:')) {
      const key = `view:${type}`
      if (key === lastRecentKey) return
      lastRecentKey = key
      const def = getView(type)
      useRecentViews.getState().record({ key, kind: 'view', id: type, viewType: type, title: def ? label(def.displayName) : type })
    }
  })

  // Ribbon：主位 + 5 个 Space；命令区常驻后 5 项，头像与 pinned 控件另计。
  // 默认命令顺序(上 → 下):成就 → 设备互联 → 明暗 →(活动)→ 商店 → 反馈 → 命令面板 → 设置
  // (2026-11-07 用户定,从下往上读是 设置 / 命令面板 / 反馈 / 商店 / 活动 / 明暗 / 设备;取代 11-02 的「明暗最后」)。
  // 下区只露最后 5 格:有活动时露 活动 / 商店 / 反馈 / 命令面板 / 设置,成就 / 设备 / 明暗进「…」。
  // 无持久顺序时注册序即上下序；已有自定义排序不覆盖。移动端设备入口仍在 head。
  // 红点 = 有「已达成未领取」的成就(本机 + 已登录时的云端;收进「更多」时红点挂到「更多」上,见 RibbonItem.dot)。
  if (!delegatedAdmin && windowKind() === 'main' && desktopActivityAvailable()) {
    let timer: ReturnType<typeof setTimeout>
    let pending = Promise.resolve()
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        pending = pending.then(async () => {
          const { authInfo, modelsResp } = useApp.getState()
          if (!authInfo?.loggedIn || !authInfo.accountId || authInfo.tokenValid === false || !modelsResp || focusRef().kind !== 'home') return
          await refreshModelPreferences(authInfo.accountId, modelsResp, !!chosenEngineKey())
        }).catch(() => { /* Optional reporting never blocks model selection. */ })
      }, 1200)
    }
    useApp.subscribe((s, prev) => {
      if (s.authInfo !== prev.authInfo || s.modelsResp !== prev.modelsResp ||
          s.cfg.modelId !== prev.cfg.modelId || s.cfg.imageModelId !== prev.cfg.imageModelId ||
          (s.desktopConfig !== prev.desktopConfig && ([
            'asrBackend', 'asrModelId', 'backgroundModelId', 'visionModelId', 'quotaFallbackModelId', 'translateModelId',
            'fimModelId', 'ttsModelId', 'ttsModelUnset', 'realtimeModelId', 'realtimeModelUnset',
          ] as const).some(k => s.desktopConfig?.[k] !== prev.desktopConfig?.[k]))) schedule()
    })
    subscribeTranslationChoice(schedule)
    schedule()
  }
  initCloudAchievements() // 云端成就:有 cloudFetch 桥(桌面装了 Extend / Android)才启动,首拉延后几秒,登录状态变化重拉
  setAchievementsEntry(achievementsVisible()) // 成就入口缺省隐藏,开发者选项打开「显示成就」才注册,见 achievementsEntry.ts
  watchAchievementsVisible()
  // Unit 切换器(设备互联):吸收原「本地|云端」胶囊,列表式切换 本地/云端/其他设备。
  // 默认顺序为成就 → 设备互联 → 明暗；用户保存的自定义顺序仍优先。
  // 桌面 = preload 的 unitsList IPC;mobile 垫片也有 unitsList(UnitsSheet 数据面)→ 移动端照旧挂 head:
  // SingleColumnHost 的「⋯」sheet 只渲染 side=bottom 的项,挂 bottom 会和移动端自己的入口(rb-units-mobile)重复。
  // webShim / unitShim 无此方法 → 不注册;vault 切换仍走 VaultSideSwitch 的 mobile 分支/云端固定形态。
  // 名册(unitsList)自 Forsion Extend 0.6 起随包出现;没有 Extend 的桌面仍有 unitHostStatus(宿主)→ 切换器照样上架,
  // 只是不列账号名下的设备:本地 / 按地址直连 / 「允许其他设备连接本机」与已配对设备都不经云端。
  if (window.tangu?.unitsList || window.tangu?.unitHostStatus) {
    // ⚠️「单列壳」不能只看 UI_MODE:Android App 不经 uiMode 选壳(MobileRoot 直接渲染 SingleColumnHost),UI_MODE 在那里恒为 'desktop'。
    //   只按它判,切换器会掉进 App 的「⋯」:与 rb-units-mobile 重复,还因为它是组件、把原生「⋯」半屏整张逼回网页版(2026-10-04 合并后实测)。
    const singleColumn = UI_MODE === 'mobile' || !!window.tangu?.mobile
    addRibbonIcon({ id: 'rb-unit', side: singleColumn ? 'head' : 'bottom', component: UnitSwitcher })
  }
  // 主题锁定明暗时 toggleMode 静默无效 → tooltip 改说明「由主题决定」,悬停即知为何点不动(codex Low-2)。
  addRibbonIcon({ id: 'rb-mode', side: 'bottom', icon: ThemeModeIcon, tooltip: () => useVisualTheme.getState().modeLocked ? app().tr('settings.theme.modeLocked') : app().tr('theme.changeMode'), onClick: () => toggleVisibleMode() })
  if (window.tangu?.marketList) addRibbonIcon({ id: 'rb-market', side: 'bottom', icon: Store, tooltip: () => app().tr('market.title'), onClick: () => app().openMarket() })
  // 反馈入口(图标 + 下面的 open-feedback 命令 + 输入框的 /feedback)认 submitFeedback 这个键:桌面启动时就在;
  // 网页主入口 / 手机由 Forsion Extend 装好后经 ctx.app.provideFeedbackChannel 交来,那时再注册(feedbackChannel.ts)。
  if (window.tangu?.submitFeedback) installFeedbackIcon()
  // 单列壳(手机)的「⋯」里也叫「命令面板」(末尾的 ⌘K 由 moreRowLabel 剥掉)。10-05 改叫过「搜索」+ 放大镜:
  // 排在一串插件命令上面读不出是命令面板,用户自己都没认出来 → 2026-10-13 改回,别再另起名字。
  if (!delegatedAdmin) addRibbonIcon({ id: 'rb-cmd', side: 'bottom', icon: CommandIcon, tooltip: () => app().tr('command.palette'), onClick: openCommandPalette })
  // 底部常驻(side:'bottom'),无持久顺序时注册序即上下序:… → 命令 → 设置 → 账号(账号钉死最底)。
  // 用户拖过底部区后 bottomOrder 非空,新注册项按 rankIds 排到区末尾(反馈那条由注册处的一次性迁移兜住)。
  // ⚠️快速查找/语言**刻意不在条上**(2026-08-31):下区是杂物抽屉,八个同色图标一列谁也认不出,
  //   商店与成就被埋没。两者都是低频动作 → 只留命令面板(想要的人可从 ⌘K 钉回命令区)。
  //   反馈当时一并撤下,2026-09-17 按用户要求放回,排在商店之上;2026-11-07 用户改到商店之下、命令面板之上。
  // 账号卡复用 AccountCard,随 ribbon 展开切换「完整卡 / 紧凑头像」;原聊天列表底部那份已移除,避免重复。
  // 设置(2026-12-18 用户定,方案页 docs/ToBeImproved/头像并入设置方案_2026-12-18/order.html ②):桌面 Ribbon 上有头像时齿轮撤下,
  // 设置是头像菜单最底下那一行(AccountCard),⌘, 与命令面板照旧。判别式单源在 settingsInAvatarMenu(与头像卡挂不挂同一次判定)。
  // ⚠️注册项本身不能删:手机单列壳(抽屉底排、「我」页、Android 头像半屏的 accountMenuRows)按 id 取 rb-settings。
  // 没头像的桌面窗口(委托管理员、没 Extend 也没本机多 Unit)照旧挂齿轮,否则鼠标进不了设置。
  // 老存档里的 rb-settings(拖过的位置、收纳夹成员)不迁移:没注册的 id 由 Ribbon 当退役图标略过(rankIds / liveCount / 「+N」只算活项)。
  if (!settingsInAvatarMenu(delegatedAdmin)) addRibbonIcon({ id: 'rb-settings', side: 'bottom', icon: Settings, tooltip: () => app().tr('settings.title'), onClick: () => app().openSettings() })
  moveModeLastOnce() // 老存档里明暗还在旧默认位(紧跟商店)→ 挪到最后,只一次(11-02 那版默认;下一行再接着换成 11-07 的)
  reorderCommandsOnce() // 老存档还是 11-02 默认(反馈在商店上、明暗最后)→ 换成 11-07 默认,只一次
  if (!delegatedAdmin && activityEnabled()) {
    registerView({ type: 'activity', kind: 'page', displayName: () => translate('activity.title'), icon: ActivityIcon,
      factory: p => <ActivityView {...p}/>, copyParams: () => ({ letter: useActivity.getState().recipient || useActivity.getState().discussion ? null : useActivity.getState().mail }) })
    registerDeepLinkOpener('activity', openLetterReference)
    installActivitySources()
    addRibbonIcon({ id: 'rb-activity', side: 'bottom', pinned: true, component: ActivityButton })
    addCommand({ id: 'activity', icon: ActivityIcon, title: () => translate('activity.title'), keywords: 'inbox 收件箱', run: () => { void openActivity() } })
  }
  if (window.tangu?.restartForUpdate) addRibbonIcon({ id: 'rb-restart-update', side: 'bottom', pinned: true, component: RestartUpdateButton })
  // 账号卡随 Forsion Extend 出现:登录 / 登出 / 切号 / 状态那五个通道都住在 Extend(authStatus 是它们的桥键);
  // 没装 Extend(验签失败 / 缺包)连卡都不画,引擎重启入口仍在设置 → 连接。Unit 网页投射装了账号提供方时照旧(tangu.account)。
  // 委托管理员:这一页的「账号」是那台设备,不是来访的管理员(名册顶上已写明是谁在管)—— 不挂账号卡。
  // 本机多 Unit:没 Extend 的主窗也挂(头像面板是回到这台电脑、添加 Unit 的唯一入口)。判别式单源在 accountCardWanted。
  if (accountCardWanted(delegatedAdmin)) addRibbonIcon({
    id: 'rb-account',
    side: 'bottom',
    pinned: true, // 账号卡钉死最底:不参与拖拽/收纳/溢出
    component: ({ expanded }) => (
      <AccountCard
        weeklyRing={UI_MODE !== 'mobile' && !window.tangu?.mobile}
        compact={!expanded}
        onToast={app().toast}
        onAuthChange={PRODUCT.agentBackend ? () => setTimeout(() => void app().connect(app().cfg), 1500) : undefined}
      />
    ),
  })

  // ribbon 空白/＋ 号菜单的 feature 动作(引擎不 import feature 代码):新建空白 Space + 文本输入用 askString
  // (Electron 无 window.prompt)。newSpace 仅桌面(需 spacesSave 落盘);无则菜单不显示该项。
  setRibbonActions({
    // 委托管理员:Ribbon 只看不改(新建 Space / 添加命令 / 收纳夹都不给)
    ...(delegatedAdmin ? { editable: false } : {}),
    newSpace: window.tangu?.spacesSave ? () => { void askString(app().tr('spaces.namePrompt')).then((v) => { const name = v?.trim(); if (name) void createBlankSpace(name) }) } : undefined,
    prompt: (title, initial) => askString(title, initial),
    // 引擎的一次性提示(如「已恢复默认布局 · 撤销」)→ 宿主通知。独立事件 id:不挂在 system.generic 上。
    // 带撤销钮的是**操作回执**(receipt):通知总开关 / 事件开关关着也照样给(Codex 第一轮 C-2),停留约 8 秒(U-06);
    // 仅应用内 —— 从设置浮窗触发时主窗恰好没焦点,不该为用户眼前的操作再弹一条系统横幅。
    // 返回收回函数:撤销快照作废(重置后用户已改了布局)时引擎把这条提示连同按钮撤掉(Codex 第一轮 C-1)。
    notify: (text, action) => {
      const id = notifyApp({ text, level: 'info', event: 'workspace.layout', dedupeKey: 'workspace.layout', action, durationMs: action ? 8000 : undefined, inAppOnly: true, receipt: !!action })
      return id ? () => useNotifications.getState().dismiss(id) : undefined
    },
  })

  // commands
  // Tangu 的命令(新对话、旁聊、分屏、对话面板、停止 / 压缩 / 分支)和应用 / 窗口引用的双 ⌘ 已由上面的 activateTangu 注册
  // hotkey 从 mod+b 改到 mod+/:mod+b 与 Amadeus 编辑器的加粗(commonmark Mod-b)冲突,编辑时会同时切侧栏。
  // 换 mod+/ 是因为 mod+shift+b 也被编辑器占(blockquote),mod+\ 被 split-right 占;mod+/ app 命令表与编辑器 keymap 皆空闲。
  addCommand({ id: 'toggle-left', icon: PanelLeft, checked: () => ws().leftVisible, title: () => app().tr('command.toggleLeft'), keywords: 'sidebar 左栏', hotkey: 'mod+/', run: () => ws().toggleSidebar('left') })
  addCommand({ id: 'open-media-player', icon: FileVideo, title: () => translate('media.open'), keywords: 'media player video stream HLS 视频流 播放器', run: () => { ws().openView('media-player', {}, 'main') } })
  addCommand({ id: 'quick-find', icon: Search, title: () => translate('bootengine.cmd.quickFind'), keywords: 'search find quick 搜索 查找 快速', hotkey: 'mod+p', run: () => useQuickFind.getState().openPalette() })
  // 页内查找(Cmd/Ctrl+F):壳级浮条 + 活动 View 的 DOM 扫描,见 findInPage.tsx。
  //  · 注册成命令而不是某个组件上的 onKeyDown —— 这样它自动进命令面板、进设置里的快捷键表、
  //    可改键,而且**所有 View 都够得着**(老实现只绑在 Amadeus 编辑器宿主 div 上,三十多个
  //    View 一个都没有)。
  //  · hotkey 按能力挂:浏览器不支持 CSS 自定义高亮时不注册 mod+f,让浏览器原生查找接管
  //    (命令本身仍在面板里)。这是 CSS 特性探测,不是 window.tangu 门控,不进 KNOWN_GATES。
  //  · run() 里让开自带查找的面:CodeMirror(searchKeymap)与 <webview> 客体各有自己的 Cmd+F。
  addCommand({
    id: 'find-in-page',
    icon: Search,
    title: () => translate('bootengine.cmd.findInPage'),
    keywords: 'find search page 页内 查找 搜索 本页',
    hotkey: findSupported ? 'mod+f' : undefined,
    run: () => {
      const el = document.activeElement
      if (el instanceof Element && el.closest('.cm-editor, webview')) return
      openFindBar()
    },
  })
  addCommand({ id: 'toggle-right', icon: PanelRight, checked: () => ws().rightVisible, title: () => app().tr('command.toggleRight'), keywords: 'sidebar 右栏', hotkey: 'mod+alt+b', run: () => ws().toggleSidebar('right') }) // ⌥⌘B(同 VS Code 副侧栏;12-18 核过 hotkey 表、菜单 accelerator、编辑器键位都没占)
  // mod+j 与 VS Code 的面板热键对齐;app 命令表与编辑器 keymap 皆空闲(mod+/ 已被左栏占,见上)。
  // ⚠️仅桌面壳:移动单列壳没有底部面板,而 singleColumnStore.toggleSidebar 是
  // `side === 'left' ? 左 : 右` 的二元三目 —— 传 'bottom' 会**去开右抽屉**(命令面板在移动端也在,
  // 不 gate 就真能点到)。同理它的 bucketOf/sidebarDefaults 也没有 bottom 桶。
  if (UI_MODE !== 'mobile') addCommand({ id: 'toggle-bottom', icon: PanelBottom, checked: () => ws().bottomVisible, title: () => app().tr('command.toggleBottom'), keywords: 'panel bottom terminal 底部 面板 终端', hotkey: 'mod+j', run: () => ws().toggleSidebar('bottom') })
  addCommand({ id: 'theme-mode', icon: ThemeModeIcon, title: () => app().tr('theme.changeMode'), keywords: 'theme dark 明暗', run: () => toggleVisibleMode() })
  addCommand({ id: 'theme-skin', title: () => app().tr('theme.changeSkin'), keywords: 'theme skin 配色', run: () => useTheme.getState().cycleSkin() })
  addCommand({ id: 'theme-lang', title: () => app().tr('theme.changeLanguage'), keywords: 'theme language genesis soft', run: () => useTheme.getState().cycleLang() })
  // ⚠️别与上一条混:theme-lang = 主题的「语言层」(genesis-2/soft),这条才是界面中英文。
  addCommand({ id: 'toggle-locale', icon: Languages, title: () => app().tr('locale.toggleTitle'), keywords: 'locale language i18n 语言 中英文 chinese english', run: () => cycleLocale() })
  addCommand({ id: 'toggle-smooth-caret', icon: TextCursorInput, checked: isSmoothCaretOn, title: () => app().tr('command.toggleSmoothCaret'), keywords: 'smooth caret cursor 光标 丝滑 word', run: () => {
    setSmoothCaret(!isSmoothCaretOn())
  } })
  installViewModeCommands() // ⌥⌘V 切活动视图的下一种看法 + 命令面板「看法：X」(lcl/engine/viewModes)
  // per-tab 前进/后退(Ctrl/⌘+{ 与 }):只走当前活动主 leaf 的历史栈;与主区左上角箭头同源。
  const navGo = (dir: 'back' | 'forward'): void => {
    const api = ws().api
    const id = api ? activeMainPanel(api)?.id : ws().getActiveLeaf()?.id
    if (id) useNav.getState()[dir](id)
  }
  window.tangu?.onViewNavigation?.(navGo)
  addCommand({ id: 'nav-back', title: () => app().tr('command.navBack'), keywords: 'back history 后退 历史', hotkey: 'mod+shift+[', run: () => navGo('back') })
  addCommand({ id: 'nav-forward', title: () => app().tr('command.navForward'), keywords: 'forward history 前进 历史', hotkey: 'mod+shift+]', run: () => navGo('forward') })
  addCommand({ id: 'reset-layout', title: () => app().tr('command.resetLayout'), keywords: 'layout reset default 布局 默认 黄金分割', run: () => ws().resetLayout({ undoable: true }) })
  // Mini 悬浮卡片(全局快捷键 ⌘/Ctrl+⇧+M 亦可):仅桌面(openMini 存在)。
  if (window.tangu?.openMini) addCommand({ id: 'open-mini', title: () => translate('bootengine.cmd.openMini'), keywords: 'mini card floating 悬浮 卡片 迷你 mini', run: () => {
    const space = getActiveSpace(), leaf = ws().getActiveLeaf()
    void openMiniWindow(space && supportsMiniPanel(space)
      ? { spaceId: space.id, params: leaf?.type === space.mini!.mainView.type ? leaf.params : undefined }
      : { sessionId: app().activeId || undefined })
  } })
  // 另存为 Space:当前布局序列化成 ~/.tangu/spaces/<slug>/space.json 并注册(仅桌面)。
  if (window.tangu?.spacesSave) addCommand({ id: 'save-as-space', title: () => app().tr('command.saveAsSpace'), keywords: 'space 空间 另存 保存 custom', run: () => {
    void askString(app().tr('spaces.namePrompt')).then((v) => { const name = v?.trim(); if (name) void saveCurrentAsSpace(name) })
  } })
  addCommand({ id: 'save-layout', title: () => app().tr('command.saveLayout'), keywords: 'layout workspace save 命名布局', run: () => {
    const name = window.prompt(app().tr('layout.namePrompt'))?.trim()
    if (name) app().toast(ws().saveNamed(name) ? app().tr('layout.saved', { name }) : app().tr('layout.saveFailed'))
  } })
  addCommand({ id: 'apply-layout', title: () => app().tr('command.applyLayout'), keywords: 'layout workspace restore 命名布局', run: () => {
    const saved = ws().namedLayouts()
    if (!saved) { app().toast(app().tr('layout.readFailed')); return }
    const names = saved.filter((n) => !n.startsWith('space:')) // 隐藏 Space 内部保留布局
    if (!names.length) { app().toast(app().tr('layout.none')); return }
    const name = window.prompt(app().tr('layout.applyPrompt', { names: names.join(', ') }), names[0])?.trim()
    // 用户起名存的布局可能是在别的 Space / 固定 View 之前存的:应用后把本 Space 缺的固定项补回
    if (name && names.includes(name)) {
      if (ws().applyNamed(name)) ws().ensurePinned()
      else app().toast(app().tr('layout.applyFailed'))
    }
  } })
  // 商店/成就此前**只有 ribbon 图标一个入口**,⌘K 搜不到 —— 这是「用户发现不了」的一半根因。
  if (window.tangu?.marketList) addCommand({ id: 'open-market', icon: Store, title: () => app().tr('market.title'), keywords: 'store market marketplace plugin theme skill agent space 商店 应用市场 应用商店 市场 商店 插件 主题 技能 扩展', run: () => app().openMarket() })
  addCommand({ id: 'guide-reset', title: () => app().tr('guideTips.command'), keywords: 'tips guide onboarding hint reset 上手 提示 引导 重置', run: () => { resetGuide(); app().toast(app().tr('guideTips.resetDone')) } })
  if (window.tangu?.submitFeedback) installFeedbackCommand()
  addCommand({ id: 'open-settings', icon: Settings, title: () => app().tr('settings.title'), keywords: 'settings 设置 preferences', hotkey: 'mod+,', run: () => app().openSettings() , invoke: {
    // ⚠️ ≤300 字符(引擎 normalizeUiCommands 的截断上限)。「not documented on the web」那半句是真模型台架量出来的:
    //    没有它,grok 打开对的页之后还会连搜五六次网页去找「这页有什么」(live:harness --only settingsnav)。
    description: "Open Forsion's settings window, optionally at one page or at the page holding one specific setting. To answer 'where/how do I set X', open that page and say which page you opened; these settings are not documented on the web, so do not search for them. Unknown targets are rejected.",
    params: {
      type: 'object',
      properties: { tab: { type: 'string', description: `A page id or a setting id. Omit for the default page. ${agentSettingsTargets()}` } },
    },
    // ⚠️ 必须自校验:SettingsModal 对未知页静默落到第一页,不验就是「打开了常规页,回报已打开语音设置」(反馈 6a239e58)。
    run: (a) => {
      const want = typeof a.tab === 'string' ? a.tab.trim() : ''
      const target = want ? resolveAgentSettingsTarget(want) : undefined
      if (target === null) {
        const near = suggestSettingsTargets(want)
        throw new Error(`no settings page or setting "${want}".${near.length ? ` Did you mean: ${near.join(', ')}?` : ''} Valid targets are listed in this command's \`tab\` parameter.`)
      }
      const path = target ? (target.sub ? `${target.tab}/${target.sub}` : target.tab) : undefined
      app().openSettings((target?.anchor === 'strict-background' ? want : path) as never)
      // 回执 = 实际打开的页(不进目录的 state:窗口随时会被用户关掉)。设置项的搜索别名顺带回给模型:
      // 它不知道这页有什么,别名(朗读 / 音色 / 通话…)是现成的一句话提示。
      const hint = SETTINGS_SEARCH_INDEX.find((entry) => entry.id === want)?.keywords
      return `opened ${path || 'the default page'}${hint ? ` (covers: ${hint})` : ''}`
    },
  } })
  // ── agent 面专属命令(不进命令面板的人类语汇,而是补上模型独缺的两个原语)──────────────
  // 为什么这两条是新增而不是给现有命令加 invoke:命令表里 22 条「开面板」对模型价值极低,
  // 真正缺的是「把我刚写的东西摆到用户眼前」和「切到那个 Space」。二者都有现成函数,只是从来
  // 没被声明成命令(因为 run(): void 收不了参数)。
  if (amadeusAvailable()) addCommand({
    id: 'open-note',
    title: () => translate('bootengine.cmd.openNote'),
    keywords: 'note open 打开 笔记',
    run: () => { /* 人类走侧栏点开,命令面板里这条只作 agent 面载体 */ },
    invoke: {
      description:
        'Open a note (or drawing, dashboard, PDF, database — it routes by file type) in front of the user, '
        + 'in the window they are talking to you from. Call this right after you create or edit a note so they '
        + 'can see it, instead of only telling them the path. Optionally land on a heading or a block anchor.',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Vault-relative path, e.g. "Projects/plan.md" — the same path amadeus_write_note takes.' },
          heading: { type: 'string', description: 'Scroll to this heading text.' },
          block_id: { type: 'string', description: 'Scroll to this block anchor id.' },
          new_tab: { type: 'boolean', description: 'Open in a new tab instead of the active one. Ignored when heading or block_id is given.' },
        },
        required: ['path'],
      },
      run: async (a) => {
        const path = String(a.path || '').trim()
        if (!path) throw new Error('path is required')
        // ⚠️ 开之前先验存在:openNote / openFile 都把「打不开」吞掉(waitForActive 超时也算 resolve),
        //    不验的话拿一个拼错的路径过来会静静地什么都不发生,然后回报「已打开」(Codex 评审 P2-10)。
        const { usePageStore } = await import('./amadeus/store/pageStore')
        const { requireVaultEntry } = await import('./amadeus/lib/requireVaultEntry')
        const norm = await requireVaultEntry(path, usePageStore.getState)
        const nav = await import('./amadeusNav')
        const newTab = a.new_tab === true ? { newTab: true } : undefined
        if (typeof a.heading === 'string' && a.heading) await nav.openNoteAtHeading(norm, a.heading)
        else if (typeof a.block_id === 'string' && a.block_id) await nav.openNoteAtBlock(norm, String(a.block_id))
        // ⚠️ 非 .md 一律交 openFile 路由:PDF / .db / 图片 / 媒体的分派都在那儿,openNote 接不住。
        //    描述里承诺了按类型路由,就得真的路由(同上条评审)。
        else if (/\.md$/i.test(norm)) await nav.openNote(norm, newTab)
        else nav.openFile(norm, newTab)
      },
    },
  })
  // 主页编辑态(主页第四轮):摆小组件、挪时钟 / 输入框 / 坞。只给人用,不进 Agent 的命令面。
  addCommand({
    id: 'edit-home',
    title: () => translate('home.edit'),
    keywords: 'home edit widgets layout 主页 编辑 小组件 摆放',
    run: () => {
      if (useSpaceStore.getState().activeSpaceId !== 'home') setActiveSpace('home')
      requestHomeEdit()
    },
  })
  addCommand({
    id: 'set-active-space',
    title: () => translate('bootengine.cmd.setActiveSpace'),
    keywords: 'space switch 空间 切换 收纳 organizer',
    // 人用的那一半:开合 Space 收纳(主页上开主页那块,别处开外层那块,见 views/SpaceOrganizer)。agent 走下面的 invoke。
    hotkey: 'mod+shift+o',
    run: toggleSpaceOrganizer,
    invoke: {
      description:
        'Switch the window the user is talking to you from to another Space (workspace layout). '
        + 'Only ids listed in `state` exist on this device — Spaces differ per device and per install.',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Space id, one of the ids listed in this entry\'s state.' } },
        required: ['id'],
      },
      // ⚠️ 必须自校验:setActiveSpace 对未知 id 会走 resetLayout→build(),把用户的布局清成空白。
      run: (a) => {
        const id = String(a.id || '').trim()
        const known = useSpaceStore.getState().spaces.map((sp) => sp.id)
        if (!known.includes(id)) throw new Error(`no such Space "${id}" here. Available: ${known.join(', ')}`)
        // 走对象层的打开(认 Space 窗口锁);打不开(锁着又开不了新窗口)要让 Agent 知道
        return openObject({ type: 'space', id }, 'here', { kind: 'agent' }).then((r) => {
          if (!r.ok) throw new Error(`could not open Space "${id}": ${r.reason}`)
        })
      },
      state: () => {
        const st = useSpaceStore.getState()
        return `active=${st.activeSpaceId}; available=${st.spaces.map((sp) => sp.id).join(',')}`
      },
    },
  })

  // UI 缩放:应用持久值 + 注册放大/缩小/重置命令。端默认:桌面 Electron 1 / 触屏窄屏 1.15(同
  // singleColumn.css 移动 zoom 段) / 桌面浏览器(网页端) 1.1 / 移动端平板 1。
  {
    const w = window as { tangu?: { mobile?: boolean } }
    const coarse = ((): boolean => { try { return window.matchMedia('(pointer: coarse) and (max-width: 820px)').matches } catch { return false } })()
    initUiZoom(w.tangu && !w.tangu.mobile ? 1 : coarse ? 1.15 : w.tangu?.mobile ? 1 : 1.1)
  }
  // 开发者选项那三个 ⌘K 入口:真源在 localStorage × 主进程 config,单源重算见 devCommands.ts
  // (设置浮窗里拨开关时会请主窗再跑一次这个函数 —— 命令注册表每个渲染进程各一份)。
  syncDevCommands()

  // 委托管理员:命令面板 / 快捷键只留与 Agent 管理无关痛痒的界面命令(布局、明暗、语言、设置)。别的命令(新对话、打开笔记、
  // 快速查找、成就…)通向的面都在那台设备的白名单外;晚注册的(Tangu、视图看法、开发者命令)同样随注随剪。
  if (delegatedAdmin) {
    const keep = (id: string): boolean => DELEGATED_COMMANDS.has(id)
    const prune = (): void => {
      const { commands } = useCommandStore.getState()
      if (commands.some((c) => !keep(c.id))) useCommandStore.setState({ commands: commands.filter((c) => keep(c.id)) })
    }
    prune()
    useCommandStore.subscribe(prune)
  }

  // forsion:// deep link(仅桌面主窗;内部自门控 window.tangu?.onDeepLink,web/mobile 各有通道)。
  installDeepLinks()
  installFormIntake()
  // 外部文件打开(Finder 打开方式 / 拖到 Dock / 命令行参数;同上仅桌面主窗,内部自门控 window.tangu?.onOpenFile)。
  installOpenFiles()
}

/** 默认布局 = 当前活动 Space 的 build()(WorkspaceHost 无保存布局时调用,经 buildDefault prop)。 */
export function buildDefaultLayout(): void {
  getActiveSpace()?.build()
}
