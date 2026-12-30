import { activityEnabled } from './views/activity/activity'
import { AUTOMATION_WORKSPACE_MODE } from './views/automation/automationListSource'
import { hasNativeFeature, amadeusAvailable, inboxAvailable } from './features/runtime'
/** 具体的 Space 定义 + 注册入口。Space = 取代「App」的功能组合(见 engine/types.SpaceDefinition)。
 *  每个 Space 贡献一个 ribbon 顶部图标(可拖动改序,默认排在折叠钮之下、商店之上),点击切换。
 *  Tangu Space = 会话/对话/Agent 管理/主体详情/文件/目录;独立 Agents Space 只给委托管理员。 */
import { Bot, Inbox, NotebookText, Code2, Workflow, Users } from 'lucide-react'
import { INBOX_WORKSPACE_MODE } from './views/workspaceMode'
import { adoptSingleColumnLayoutCold } from '@lcl/engine/singleColumnStore'
import { setActiveSpaceCold, adoptSpaceLayoutCold, setActiveSpace, unregisterSpace, removeRibbonIcon, registerSpace, addRibbonIcon, useSpaceStore, useWorkspace, getView, deleteNamedLayout, clearLayout, resetSpaceLayouts, WINDOW_SPACE_ID, loadLayout, loadNamedLayout, spaceLayoutName, BOOT_ACTIVE_SPACE_ID } from '@lcl/engine'
import type { SpaceDefinition, PersistedPanel, SidebarDefaults } from '@lcl/engine'
import { SUMMARY_VIEW, summaryAvailable, consumeSummaryFresh, backfillSummaryOpen } from './stores/summaryHost'
import { useApp } from './stores/appStore'
import { VIEW_FILE_MATCH } from './viewFileMatch'
import { PRODUCT } from './product'
import { installAmadeusCommands } from './amadeusCommands'
import { migrateTanguDetailsLayouts } from './tanguDetailsLayout'
import './views/agentProfileMessages'
import { SpaceButton } from './components/SpaceButton'
import { builtinEnabled, useBuiltins } from './builtins'
import { calendarAvailable, calendarSpace, calendarSidesAreOld } from './builtins/calendar'
import { standaloneMuse } from './builtins/musePreference'
import { museAvailable, museSpace } from './builtins/muse'

import { homepageAvailable, homepageSpace } from './builtins/homepage'
import { imageStudioAvailable, imageStudioSpace } from './builtins/imageStudio'
import { artificialAvailable, artificialSpace } from './builtins/artificial'
import { HOME_SLOT_KEY, homeSlotChoice, homeSlotSpaceId, installHomeSlot } from './homeSlot'
import { businessSpace } from './businessPlace'
import { windowKind } from './windowKind'
import { isDelegatedAdmin } from './services/delegatedAdmin'
import { artificialInTangu, automationInTangu, resolveSpaceLanding, type LandingPage } from './spaceLanding'
import { spaceWindowLanding } from './spaceWindowLanding'
import { openLandingPage } from './views/tanguPageNav'

const ws = () => useWorkspace.getState()
const app = () => useApp.getState()

/** 「启动时进入的 Space」设置(设置 → Spaces)。值 = HOME_SLOT_SPACE | LAST_EXIT_SPACE | Space id。
 *  **缺省(未设)= HOME_SLOT_SPACE**(2026-08-28 用户要求):启动进 ribbon 主位槽指着的那个 Space
 *  (默认即主页)。组织的 Unit 例外,缺省进商业版的 Space,见 startsInBusiness。⚠️这条**改过两次**:最早是固定 PRODUCT.defaultSpace,2026-08-13 改成
 *  LAST_EXIT_SPACE,2026-08-28 再改成主位槽。从没动过这项设置的老用户,升级后启动落点会跟着变。
 *  · LAST_EXIT_SPACE:id 不动,布局键原样交给 tryRestoreLayout → 连同上次开着的标签页一起回来。
 *  · 固定某个 Space / 主位槽:冷启动进**那个 Space 自己上次的布局**。
 *  实际启动决策见 bootstrapEngine.installEngine(仅主窗读取),解析一律走下面的 resolveStartupTarget。 */
export const DEFAULT_SPACE_KEY = 'forsion_default_space'
export const LAST_EXIT_SPACE = '__last__'
/** 「跟随 ribbon 主位槽」这一档。`__` 前缀与 LAST_EXIT_SPACE 同款,永不与真实 Space id 相撞。 */
export const HOME_SLOT_SPACE = '__home__'
/** 读「启动时进入」设置的唯一入口 —— 缺省值只在这里写一次(bootstrapEngine 与设置面板都读它)。 */
export function startupSpacePref(): string {
  try { return localStorage.getItem(DEFAULT_SPACE_KEY) || HOME_SLOT_SPACE } catch { return HOME_SLOT_SPACE } // private mode
}

/**
 * 组织的 Unit(window.tangu.orgUnit)里,启动缺省进商业版的 Space。
 * 「启动时进入」和主位槽都没设过才算:设过的,哪怕和缺省一样,都照设的走。读不出来 = 不知道设没设过,按设过处理。
 * 只读不写。
 */
export function startsInBusiness(): boolean {
  if (window.tangu?.orgUnit !== true || isDelegatedAdmin()) return false
  try { return localStorage.getItem(DEFAULT_SPACE_KEY) === null && localStorage.getItem(HOME_SLOT_KEY) === null } catch { return false }
}

/** 安卓壳在系统还原本页时注入(见 mobile AppActivity):进程在后台被杀 / 渲染进程被收后回来,而不是用户新开。 */
export const launchRestored = (): boolean => (window as { __forsionRestored?: boolean }).__forsionRestored === true

/** 冷启动和异步补定位共用。旧 Agents / 自动化 / 造物落点要在主位 / 未注册 Space 回落之前认出来(page = Tangu 里开哪页)。
 *  解析本身不写盘。主位和启动偏好始终保留原值。 */
export function resolveStartupLanding(lastExit: string, restore = launchRestored()) {
  if (isDelegatedAdmin()) return { id: agentsSpace.id, page: null, waitingFor: null }
  const requested = window.tangu?.unitPage && window.tangu.unitLaunchSpace
  const business = !requested && !restore && startsInBusiness() ? businessSpace() : null
  if (business) return { id: business, page: null, waitingFor: null }
  const pref = requested || (restore ? LAST_EXIT_SPACE : startupSpacePref())
  const named = pref === HOME_SLOT_SPACE ? homeSlotChoice() : pref === LAST_EXIT_SPACE ? lastExit : pref
  const has = (id: string) => useSpaceStore.getState().spaces.some((s) => s.id === id)
  // A user recipe can still own this ID. Keep the fallback temporary until recipes arrive.
  const homeFallback = has('home')
  if (named === 'forsion-guide' && !has(named)) return { id: homeFallback ? 'home' : PRODUCT.defaultSpace, page: null, waitingFor: named }
  if (named === 'muse' && !has('muse') && homeFallback) return { id: 'home', page: null, waitingFor: null }
  const landing = named && resolveSpaceLanding(named)
  if (landing && landing.page && has(landing.id)) return { ...landing, waitingFor: null }
  if (pref === LAST_EXIT_SPACE) return { id: lastExit, page: null, waitingFor: null }
  const waitingFor = named && !has(named) ? named : null
  const id = pref === HOME_SLOT_SPACE ? homeSlotSpaceId() ?? PRODUCT.defaultSpace : waitingFor ? PRODUCT.defaultSpace : pref
  return { id, page: null, waitingFor }
}

/** 活动键记录实际布局的主人,不是启动偏好。只有等异步注册的临时回落和委托管理员不落盘。
 *  窄屏网页只交接单列布局。公开主页入口跟随启动偏好，其他入口默认恢复上次退出。手机 App 经引擎替换走常规交接。 */
export function applyStartupLanding(lastExit: string, narrowWeb = false) {
  const followPreference = narrowWeb && PRODUCT.publicWebHome && startupSpacePref() !== LAST_EXIT_SPACE
  const landing = resolveStartupLanding(lastExit, (narrowWeb && !followPreference) || launchRestored())
  const { id, page, waitingFor } = landing
  if (narrowWeb && waitingFor) {
    // Let the plugin finish registering its views. A user switch cancels the pending launch.
    if (followPreference) {
      let cancelled = false
      const stop = useSpaceStore.subscribe((state, previous) => {
        if (state.activeSpaceId !== previous.activeSpaceId) {
          cancelled = true
          return stop()
        }
        if (state.spaces === previous.spaces || !state.spaces.some(s => s.id === waitingFor)) return
        queueMicrotask(() => {
          stop()
          if (!cancelled && useSpaceStore.getState().activeSpaceId !== waitingFor &&
              resolveStartupLanding(lastExit).id === waitingFor) setActiveSpace(waitingFor)
        })
      })
    }
    return landing
  }
  if (narrowWeb && !followPreference && !page && !(window.tangu?.unitPage && window.tangu.unitLaunchSpace)) return landing
  setActiveSpaceCold(id, waitingFor === null && !isDelegatedAdmin())
  if (narrowWeb) adoptSingleColumnLayoutCold(lastExit, id, id)
  else adoptSpaceLayoutCold(lastExit, id)
  if (page) openStartupPage(page)
  return landing
}

export function resolveStartupTarget(lastExit: string): string {
  return resolveStartupLanding(lastExit).id
}

/** 「启动时进入」**点名**的那个 Space 此刻还没注册 → 它的 id,否则 null。点名 = 固定档的设置值 / 主位档下用户自己放进
 *  主位槽的那个(没设过 = 主页,宿主内置,不会晚到)。没注册多半是异步就位的插件 / 用户 Space 还在路上(也可能已经删了)。
 *  非 null 时 resolveStartupTarget() 给的只是**回落值**:启动先落在它上面,但
 *   · 不落盘(bootstrapEngine)—— 盘上的活动 id 是「上次退出在哪」的唯一记录;
 *   · 补定位不算完(settleAsyncStartupSpace)—— 点名的那个一注册就把人带过去。
 *  「上次退出」档不在此列:目标没注册时 resolveStartupTarget 原样返回那个 id,两个消费点本来就在等它。 */
export function awaitedStartupSpace(): string | null {
  return resolveStartupLanding(BOOT_ACTIVE_SPACE_ID).waitingFor
}

/** 还原旧布局和首次构建都在壳挂载后才有主标签。等这一轮同步布局全部结束,只打开一次。 */
export function openStartupPage(page: LandingPage): void {
  const open = () => queueMicrotask(() => {
    if (useSpaceStore.getState().activeSpaceId === resolveSpaceLanding(page).id && ws().mainTabs.length) openLandingPage(page)
  })
  if (ws().mainTabs.length) return open()
  const off = useWorkspace.subscribe((s) => {
    if (!s.mainTabs.length) return
    off()
    open()
  })
}

/** 工作区视图的档位由 Space 写死在条目上(2026-10-03 锁档):不再跟着主区活动标签换档,也没有切档菜单。
 *  没带 mode 的条目(老的插件配方)才回落 workspaceMode.autoWorkspaceMode 的旧规则。 */
const WS_FILES: PersistedPanel = { type: 'workspace', params: { mode: 'files' } }
const TANGU_MAIN: PersistedPanel = { type: 'chat', params: { followActive: true, reuseKey: 'primary' } }
const TANGU_LEFT: PersistedPanel = { type: 'workspace', params: { mode: 'orbits' } }

/** Tangu Space 的侧栏默认:左=工作区(会话);右=概览/Tangu 详情/工作区(文件)/大纲 同组 tab。
 *  右栏这组 = 主区视图没声明 rightCompanions 时用的缺省;对话自己声明的就是同一组(features/tangu.tsx 的 CHAT_RIGHT)。
 *  概览(12-18)排首位:规则按类型认缺省项;老存档的组键是后三项,rightRules.groupChanged 把「组首多一项」当同组 —— 升级不抢前台、收着只改暂存。
 *  手机不注册概览,展开时宿主按已注册的滤掉。 */
const TANGU_SIDE_VIEWS: SidebarDefaults = {
  left: [TANGU_LEFT],
  right: [
    ...(summaryAvailable() ? [{ type: SUMMARY_VIEW, params: {} }] : []),
    { type: 'tangu-details', params: {} },
    WS_FILES,
    { type: 'outline', params: {} },
  ],
  // 底部面板预置终端(默认折叠,见 build())。终端被禁用 / 非桌面宿主时 getView('terminal') 为空,
  // toggleSidebar 展开路径的 known 过滤会自动跳过 → 退回空停靠区,不会开出一个死面板。
  bottom: [{ type: 'terminal', params: {} }],
}

const tanguSpace: SpaceDefinition = {
  id: 'tangu',
  mini: { name: 'Tangu', view: { type: 'mini-tangu', params: { followActive: true } }, mainView: { type: 'chat' } },
  name: () => app().tr('space.tangu'),
  icon: Bot,
  // 主区没有硬规则(启动器等)时左栏落新版会话侧栏;对话和 Agents 主区由 registerView 的
  // workspaceSource 声明位管(features/tangu.tsx)。
  autoWorkspaceMode: 'orbits',
  sidebarDefaults: TANGU_SIDE_VIEWS,
  // 固定:主区聊天、左栏会话。右栏不固定(2026-10-20 用户定):右栏跟主区前台视图走(lcl rightRules.ts),
  // 回到对话 Tangu 详情自己就回来;固定着的话开笔记时右栏 5 个标签、详情还占在最前面。
  pinned: { main: [TANGU_MAIN], left: [TANGU_LEFT] },
  /** 升级用户第一次把 Tangu 的已存布局还原上来:右栏收着就补展开一次、停在概览(stores/summaryHost.ts)。 */
  restored: backfillSummaryOpen,
  /** 对话(主)→ 工作区(左,会话)→ 右栏(概览 / 详情 / 文件 / 大纲,展开停在概览)。 */
  build() {
    ws().setSidebarDefaults(TANGU_SIDE_VIEWS)
    ws().openView(TANGU_MAIN.type, TANGU_MAIN.params, 'main')
    ws().openView(TANGU_LEFT.type, TANGU_LEFT.params, 'left')
    // 右栏内容先入 stash,再展开:新建布局(新装、重置布局、存档读坏重建)一律展开、停在组首的概览(12-19 用户定)。
    // 已存布局的开合尊重用户(applyNamed 路径不跑 build);升级用户补展开一次走 restored 钩子。没注册概览(手机)照旧收着。
    ws().initializeSidebar('right', false)
    if (getView(SUMMARY_VIEW)) { ws().toggleSidebar('right'); consumeSummaryFresh() }
    // 底部面板同样默认折叠,但 stash 里已放好终端 → 用户点开就是终端,而不是空停靠区。
    ws().initializeSidebar('bottom', false)
  },
}

const agentsSpace: SpaceDefinition = {
  id: 'agents', name: () => app().tr('agentProfile.space'), icon: Users,
  sidebarDefaults: { left: [{ type: 'agents-roster', params: {} }], right: [], bottom: [] },
  pinned: { main: [{ type: 'agent-profile', params: {} }], left: [{ type: 'agents-roster', params: {} }] },
  build() {
    ws().setSidebarDefaults({ left: [{ type: 'agents-roster', params: {} }], right: [], bottom: [] })
    ws().openView('agent-profile', {}, 'main')
    ws().openView('agents-roster', {}, 'left')
    ws().initializeSidebar('bottom', false)
    ws().initializeSidebar('right', false)
  },
}

/** Inbox Space:左=统一「工作区」(自动档 = 收件箱列表源,2026-09-11 起;独立的 inbox-list 左栏已退役,
 *  老布局由 lcl 的 RETIRED_VIEW_MAP 迁成 workspace);右=工作区(文件,默认收起,toggle 可展)。主区 = 阅读面板。
 *  不定义 newPage(曾指向 singleton 的 inbox-reader,使 ＋ 键永远只是重激活已有面板 = 死键):
 *  ＋ 与「关掉最后一个主区 view」统一落 launcher,与 Tangu/Amadeus 一致 —— 主区是启动器时左栏靠 autoWorkspaceMode 仍是收件箱。 */
const INBOX_LEFT: PersistedPanel = { type: 'workspace', params: { mode: INBOX_WORKSPACE_MODE } }
const INBOX_SIDE_VIEWS: Record<'left' | 'right', PersistedPanel[]> = {
  left: [INBOX_LEFT],
  right: [WS_FILES],
}

const inboxSpace: SpaceDefinition = {
  id: 'inbox',
  name: () => app().tr('space.inbox'),
  icon: Inbox,
  sidebarDefaults: INBOX_SIDE_VIEWS,
  pinned: { main: [{ type: 'inbox-reader', params: {} }], left: [INBOX_LEFT] },
  autoWorkspaceMode: INBOX_WORKSPACE_MODE,
  // 消息列表住在左栏:可拖宽 + 起手比黄金分割宽 30%(标题不再截到 8 个字),主区照样留足阅读宽度(U-10)。
  resizableSides: { left: true },
  sideDefaultScale: { left: 1.3 },
  build() {
    ws().setSidebarDefaults(INBOX_SIDE_VIEWS)
    ws().openView('inbox-reader', {}, 'main')
    ws().openView(INBOX_LEFT.type, INBOX_LEFT.params, 'left')
    ws().initializeSidebar('right', false)
  },
}

/** Amadeus Space 的侧栏默认:左=工作区(自动→笔记)/搜索/标签 同组 tab;右=对话/大纲/反链/关系图 同组 tab。
 *  右栏首位 = 对话(2026-08-14 用户要求的默认视图):展开右栏即在笔记旁边聊天,且会自动引用主区当前这篇
 *  (见 Composer2 的「已选择」引用条)。**排第一位就是默认选中**——展开时无记忆则取 stash 首项(dockviewStore.toggleSidebar)。
 *  `chat-panel` 视图只在含 tangu 的产品档案里注册(bootstrapEngine),Amadeus 单品档案没有它 → 那儿不排进来,
 *  否则侧栏会多出一个渲染不出内容的空 tab。 */
const AMADEUS_HAS_CHAT = hasNativeFeature('tangu')
const AMADEUS_LEFT: PersistedPanel = { type: 'workspace', params: { mode: 'notes' } }
const AMADEUS_SIDE_VIEWS: Record<'left' | 'right', PersistedPanel[]> = {
  left: [
    AMADEUS_LEFT,
    { type: 'amadeus-search', params: {} },
    { type: 'amadeus-tags', params: {} },
  ],
  right: [
    ...(AMADEUS_HAS_CHAT ? [{ type: 'chat-panel', params: { followActive: true } }] : []),
    { type: 'outline', params: {} },
    { type: 'amadeus-backlinks', params: {} },
    { type: 'amadeus-graph', params: {} },
  ],
}

const amadeusSpace: SpaceDefinition = {
  id: 'amadeus',
  mini: { name: 'Amadeus', view: { type: 'mini-amadeus' }, mainView: { type: 'amadeus-editor' } },
  name: () => app().tr('space.amadeus'),
  icon: NotebookText,
  sidebarDefaults: AMADEUS_SIDE_VIEWS,
  // 固定:只固定左栏笔记树。主区编辑器**刻意不固定** —— 笔记 / PDF / 多维表 / 白板是不同的视图类型,
  // 固定编辑器之后点一个 PDF 就会另开标签,「点文件就地换」的手感没了;而笔记树在,点任何一篇都回得到编辑器。
  pinned: { left: [AMADEUS_LEFT] },
  // 主区的文件视图都算这个 Space 的:主区不固定(见上),「这种视图归哪个 Space」就靠这份清单认 —— 手机主页里点开一篇
  // 笔记 / PDF 会被带到这里来开(引擎的 onePageRedirect)。全是没带身份参数的 entity 视图,启动器按 launchable 滤掉,不多出格子。
  launcherViews: [...Object.keys(VIEW_FILE_MATCH), 'amadeus-media', 'amadeus-plugin-file'].map((type) => ({ type, params: {} })),
  // 左栏(笔记/搜索/标签)= 可自由拖宽 + 记住宽度(否则每次钉回黄金分割默认,折叠再开也丢用户调节的宽度)。
  resizableSides: { left: true, right: true },
  // 主区没有硬规则时(启动器/搜索/图谱/日历…)左栏回笔记树,而不是全局默认的会话。
  autoWorkspaceMode: 'notes',
  // 手机的列表层只画笔记列表:标签是它里面的一档,点标签 / 检索集合出来的全文检索也画在它里面(AmadeusPagesView),
  // 不再靠顶上的下拉在三个左栏视图之间切。
  soleList: true,
  // 不定义 newPage:＋ 与「关掉最后一个主区 view」统一落到 launcher 启动器(与 Tangu Space 一致),
  // 启动器按当前 Space 列出可用视图 + 最近使用;「新建笔记」成为启动器里的一项。
  /** 编辑器(主)→ 左栏(笔记 + 搜索/标签 同组 tab)→ 右栏(大纲/反链/关系图,默认折叠)。
   *  openView 会把新面板设为活动 tab,故最后把左栏「笔记」拉回活动态。 */
  build() {
    ws().setSidebarDefaults(AMADEUS_SIDE_VIEWS)
    ws().openView('amadeus-editor', {}, 'main')
    const pagesLeaf = ws().openView(AMADEUS_LEFT.type, AMADEUS_LEFT.params, 'left')
    ws().openView('amadeus-search', {}, 'left')
    ws().openView('amadeus-tags', {}, 'left')
    // 右栏默认折叠 —— 内容入 stash,toggle 可展(仅作用于全新布局;已存布局尊重用户,见 spaceRegistry.applyNamed 路径)。
    ws().initializeSidebar('right', false)
    if (pagesLeaf) ws().activateLeaf(pagesLeaf.id)
  },
}

/** Coding Space:未选项目时左=项目导航,进入项目后左=对话;主=项目索引或 Code|Preview;右=文件树。
 *  左栏使用原生 View 槽位,CodeStudioView 随项目状态切换导航与 Chat View。
 *  新会话默认落 Coding Agent(不改全局 defaultSlug,只设新会话草稿)。 */
const CODING_SIDE_VIEWS: SidebarDefaults = {
  left: [{ type: 'coding-navigation', params: {} }],
  right: [WS_FILES],
  bottom: [{ type: 'terminal', params: {} }],
}

const codingSpace: SpaceDefinition = {
  id: 'coding',
  name: () => app().tr('space.coding'),
  icon: Code2,
  sidebarDefaults: CODING_SIDE_VIEWS,
  // 固定:主区工作台 + 左栏项目导航。进项目时对话作为左栏的第二个标签开出来(CodeStudioView),导航一直在。
  pinned: { main: [{ type: 'code-studio', params: {} }], left: [{ type: 'coding-navigation', params: {} }] },
  // 左栏 = 项目导航 + 对话:可自由拖宽 + 记住宽度。
  resizableSides: { left: true },
  // 导航比旧对话更精简,起手用标准侧栏宽度;手动调整仍照常记住。
  sideDefaultScale: { left: 1 },
  build() {
    ws().setSidebarDefaults(CODING_SIDE_VIEWS)
    ws().openView('code-studio', {}, 'main')
    ws().openView('coding-navigation', {}, 'left')
    ws().initializeSidebar('right', false)
    ws().initializeSidebar('bottom', false)
  },
}

/** Automation Space:统一工作区列表 + 主区流程；配置与运行记录由主 View 按需打开 Extend View。 */
const AUTOMATION_LEFT: PersistedPanel = { type: 'workspace', params: { mode: AUTOMATION_WORKSPACE_MODE } }
const AUTOMATION_SIDE_VIEWS: Record<'left' | 'right', PersistedPanel[]> = {
  left: [AUTOMATION_LEFT],
  right: [],
}

const automationSpace: SpaceDefinition = {
  id: 'automation',
  autoWorkspaceMode: AUTOMATION_WORKSPACE_MODE,
  name: () => app().tr('space.automation'),
  icon: Workflow,
  sidebarDefaults: AUTOMATION_SIDE_VIEWS,
  pinned: { main: [{ type: 'automation-detail', params: {} }], left: [AUTOMATION_LEFT] },
  resizableSides: { left: true, right: true },
  build() {
    ws().setSidebarDefaults(AUTOMATION_SIDE_VIEWS)
    ws().openView('automation-detail', {}, 'main')
    ws().openView(AUTOMATION_LEFT.type, AUTOMATION_LEFT.params, 'left')
  },
}

/** 注册序 = ribbon 顶部默认序。在 installEngine 内、商店图标注册之前调用。
 * Amadeus 需要可用的文件桥；Unit 还必须由安装包显式声明该功能。
 * 没有安装清单的旧桌面/Web 档案保留原有能力判断。 */
export const AMADEUS_ENABLED = PRODUCT.nativeFeatures === undefined || hasNativeFeature('amadeus')
// 产品档案过滤 × 运行时能力门控 叠加:档案没点名的 Space 直接不注册(单品变体);点名的仍受能力闸约束。
// 委托管理员:只注册 Agent 管理(别的 Space 的数据面全在那台设备的白名单外)。
const builtInSpaces = (): SpaceDefinition[] => isDelegatedAdmin() ? (hasNativeFeature('tangu') ? [agentsSpace] : []) : [
  // 主页也是**内置插件**(builtins/homepage:Space + homepage 视图随插件启停)。排第一 = ribbon 顶格,
  // 与旧 Forsion Desktop 的「先看到桌面首页」一致;插件页关掉后下次启动即整条不出现。
  ...(homepageAvailable() && builtinEnabled('home') ? [homepageSpace] : []),
  // 默认序:Tangu → 笔记 → 日历 → 收件箱 → 编码 → 图像 → 其余。
  // 没有自定义上区排序的用户,直接跟这里走;拖过的保留自己的。
  ...(hasNativeFeature('tangu') ? [tanguSpace] : []),
  ...(hasNativeFeature('amadeus') && amadeusAvailable() && AMADEUS_ENABLED ? [amadeusSpace] : []),
  // Calendar 已是**内置插件**(builtins/calendar:Space + 三个视图随插件启停)。这里仍按槽位声明式带上,
  // 保住 ribbon 默认序与「上次退出停在日历」的启动恢复;插件页关掉后下次启动即整条不出现。
  ...(calendarAvailable() && builtinEnabled('calendar') ? [calendarSpace] : []),
  // Inbox 与视图、轮询共用 inboxAvailable:桌面/Unit 引擎,或 Web/mobile 客户端收件箱。
  ...(inboxAvailable() ? [inboxSpace] : []),
  // Coding 依赖 host 文件桥 + 本地静态预览服务器(仅桌面 electron;Tangu Web 无 codePreviewServe → 不注册)。
  ...(PRODUCT.nativeFeatures === undefined && PRODUCT.spaces.includes('coding') && window.tangu?.codePreviewServe && !artificialInTangu() ? [codingSpace] : []),
  ...(imageStudioAvailable() && builtinEnabled('image-studio') && !artificialInTangu() ? [imageStudioSpace] : []),
  // 造物也是**内置插件**(builtins/artificial:Space + artificial/product 两个视图随插件启停)。
  // 插件页关掉后下次启动即整条不出现。12-12 起有 Tangu 时并进 Tangu(左栏入口行 + 主区标签),不再单独注册。
  ...(artificialAvailable() && builtinEnabled('artificial') && !artificialInTangu() ? [artificialSpace] : []),
  // Automation 依赖本地 tangu 后端(triggers/automation 端点都是本地特性;Tangu Web 无 backendStatus → 不注册)。
  // 同上:有 Tangu 时并进 Tangu 下钻;只装了自动化没装 Tangu 的 Unit 仍是独立 Space。
  ...(hasNativeFeature('automation') && window.tangu?.backendStatus && !automationInTangu() ? [automationSpace] : []),
  // Muse 也是**内置插件**(builtins/muse:Space + 两个视图随插件启停;本地后端特性)。同 Calendar 的槽位纪律。
  ...(museAvailable() && builtinEnabled('muse') && standaloneMuse() ? [museSpace] : []),

]

// When Creations is disabled the two studios still have independent entry points.
let stopWatchingStudios: (() => void) | undefined
function syncStudioSpaces(): void {
  const wanted = builtInSpaces()
  for (const sp of [codingSpace, imageStudioSpace]) {
    const state = useSpaceStore.getState()
    const present = state.spaces.some(s => s.id === sp.id)
    if (wanted.includes(sp) === present) continue
    if (present) {
      if (state.activeSpaceId === sp.id) setActiveSpace('tangu')
      unregisterSpace(sp.id)
      removeRibbonIcon(`space:${sp.id}`)
    } else {
      registerSpace(sp)
      addRibbonIcon({ id: `space:${sp.id}`, side: 'top', component: ({ expanded }) => <SpaceButton space={sp} expanded={expanded} /> })
    }
  }
}

export function registerSpaces(): void {
  stopWatchingStudios?.()
  stopWatchingStudios = useBuiltins.subscribe((next, prev) => {
    if (next.enabled.artificial !== prev.enabled.artificial) syncStudioSpaces()
  })
  if (hasNativeFeature('tangu')) migrateTanguDetailsLayouts()
  const spaces = builtInSpaces()
  for (const sp of spaces) {
    registerSpace(sp)
    // Keep legacy Space links and saved layouts resolvable.
    if (sp.id === 'inbox' && activityEnabled()) continue
    addRibbonIcon({ id: `space:${sp.id}`, side: 'top', component: ({ expanded }) => <SpaceButton space={sp} expanded={expanded} /> })
  }
  // 主位槽:把它指着的那个 Space 的图标从上区搬到中间的 home 槽(改 side,不动持久顺序)。
  // 必须在上面那轮 addRibbonIcon 之后 —— 它靠 upsert 覆盖刚注册的那一份。
  // 委托管理员只有一个 Space、Ribbon 只读:不装主位槽(它的右键菜单会改主位指向)
  if (!isDelegatedAdmin()) installHomeSlot()
  if (spaceWindowLanding?.page) openStartupPage(spaceWindowLanding.page)
  // 活动 Space 不在本产品档案里 → 回落档案默认(单品变体首启:localStorage 可能存着全家桶的 'tangu')。
  // ⚠️ 只改内存,**不写 localStorage**:此刻不在表里的 id 多半是异步注册的用户 / 插件 Space,盘上那个值是「上次退出在哪」
  // 的唯一记录(下次启动的 BOOT_ACTIVE_SPACE_ID)。写回由真正定了位的人做 —— bootstrapEngine 的 setActiveSpaceCold、
  // settleAsyncStartupSpace、用户自己切 Space。这里落盘的话,只要写回没发生,盘上就成了「活动 = 回落 Space、布局键 =
  // 上次退出那个 Space 的现场」,下次启动那份现场被归档进回落 Space 的槽(10-03 实报:space:tangu 里是视频工作室的面板)。
  // 写回不发生根本不需要故障:卫星窗(设置 / 市场浮窗、分离窗)也跑到这里,而它们从不补定位。
  if (new URLSearchParams(location.search).get('window') === 'mini') return
  const activeId = useSpaceStore.getState().activeSpaceId
  // Space 窗口不归一:它的活动 id 恒为自己那个 Space,没注册上来就等(DetachedRoot),不落到别的 Space 上。
  if (!WINDOW_SPACE_ID && spaces.length && !spaces.some((sp) => sp.id === activeId)) {
    const fallback = spaces.some((sp) => sp.id === PRODUCT.defaultSpace) ? PRODUCT.defaultSpace : spaces[0].id
    useSpaceStore.setState({ activeSpaceId: fallback })
  }
  // 固定 View + 工作区锁档(2026-10-03,用户拍板「升级后重置每个 Space 的默认布局」):此前存下的布局里,
  // 固定项可能早被关掉 / 顶掉 / 拖走,工作区条目也没带档位 → 一次性丢掉全部 Space 的已存布局,各自按新默认重建。
  // 只在主窗做:卫星窗的 clearLayout 清的是它自己那把键,却会把这面旗子先插上,主窗的当前布局就漏掉了。
  try {
    if (windowKind() === 'main' && localStorage.getItem('forsion_pinned_layout_v1') !== '1') {
      resetSpaceLayouts()
      localStorage.setItem('forsion_pinned_layout_v1', '1')
    }
  } catch { /* ignore */ }
  // 图像工作室改成「项目 + 详情」(2026-10-04):对话的固定位从左栏换到右栏,左栏换成项目导航。此前存下的布局里对话还在
  // 左边 —— 单例复用不看位置,它占着左边,右栏那个就开不出来 → 一次性丢掉这个 Space 的已存布局,按新默认重建。
  // 只在主窗做(理由同上);别的 Space 的布局不动。只影响 10-03 之后跑过这个 Space 的人:更早的存档已被上面那面旗整份清掉。
  try {
    if (windowKind() === 'main' && localStorage.getItem('forsion_image_studio_layout_v2') !== '1') {
      resetSpaceLayouts('image-studio')
      localStorage.setItem('forsion_image_studio_layout_v2', '1')
    }
  } catch { /* ignore */ }
  // 日历 Space 桌面两侧对调(2026-10-16 用户定方案 B):左 = 小月历 + 日历列表,右 = 待办 / 事件详情。旧存档里左边还是待办、
  // 右边是日历设置(单例),原样还原的话新位置开不出来 → 同上一次性重建这个 Space 的布局。只在两侧还是旧的默认摆法时重建
  // (方案页定的「你自己挪过的不动」);认的是最新那份:上次就停在日历 = 布局键,否则 = 它的命名槽。手机的存档不在这把键里,读到 null 不动。
  try {
    if (windowKind() === 'main' && localStorage.getItem('forsion_calendar_layout_v2') !== '1') {
      const cur = loadLayout()
      const blob = (cur?.space ?? BOOT_ACTIVE_SPACE_ID) === calendarSpace.id ? cur : loadNamedLayout(spaceLayoutName(calendarSpace.id))
      if (calendarSidesAreOld(blob)) resetSpaceLayouts(calendarSpace.id)
      localStorage.setItem('forsion_calendar_layout_v2', '1')
    }
  } catch { /* ignore */ }
  // 右栏默认折叠(2026-07-18):旧 Amadeus/Tangu 命名布局是「右栏展开」时存的,会经 applyNamed/tryRestoreLayout
  // 恢复、绕过新的 build()(其默认折叠右栏)→ 老用户永远看不到折叠。一次性清掉这两个空间的旧布局
  // (+ 若当前正停留其一则清当前布局),下次进入按新默认重建(右栏折叠)。代价=这两个空间的布局微调丢一次。
  // 不 gate 在 window.amadeus:Tangu 空间在无 amadeus 桥的端(Tangu Web)也存在、也要迁移。
  try {
    if (localStorage.getItem('forsion_rightpanel_collapse_v1') !== '1') {
      deleteNamedLayout('space:amadeus')
      deleteNamedLayout('space:tangu')
      const active = localStorage.getItem('forsion_tangu_active_space')
      if (active === 'amadeus' || active === 'tangu') clearLayout()
      localStorage.setItem('forsion_rightpanel_collapse_v1', '1')
    }
  } catch { /* ignore */ }
  if (amadeusAvailable() && AMADEUS_ENABLED) {
    installAmadeusCommands()
    // 旧 space:amadeus 命名布局没有新加的 搜索/标签/关系图 侧栏 tab → 一次性删除,下次进入按新默认重建。
    try {
      if (localStorage.getItem('amadeus_layout_v2') !== '1') {
        deleteNamedLayout('space:amadeus')
        // 上次退出停留在 Amadeus → 当前布局(LAYOUT_KEY)就是旧 Amadeus 布局,启动恢复会绕过命名布局迁移;
        // 一并清掉,onReady 落空走 buildDefault 按新默认重建(代价=丢一次该空间的布局微调,与命名布局同权衡)。
        if (localStorage.getItem('forsion_tangu_active_space') === 'amadeus') clearLayout()
        localStorage.setItem('amadeus_layout_v2', '1')
      }
      // v3(2026-08-14):右栏加了「对话」并置于首位。老布局的右栏 stash 里没有它 → 同 v2 一次性重建。
      if (AMADEUS_HAS_CHAT && localStorage.getItem('amadeus_layout_v3') !== '1') {
        deleteNamedLayout('space:amadeus')
        if (localStorage.getItem('forsion_tangu_active_space') === 'amadeus') clearLayout()
        localStorage.setItem('amadeus_layout_v3', '1')
      }
    } catch { /* ignore */ }
  }
}
