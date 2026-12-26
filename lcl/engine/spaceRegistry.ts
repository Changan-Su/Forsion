/** Space 注册表 + 单选切换。zustand store,Ribbon 顶部成组订阅。
 *  Space = 取代「App」的功能组合(见 types.SpaceDefinition)。切换 = 整体换布局:
 *  存出当前 Space 的命名布局 → 设新 Space 侧栏默认 → 还原其命名布局(无则 build)。
 *  只依赖引擎自身(useWorkspace),不 import feature 代码。 */
import { create } from 'zustand'
import { IS_MINI_PANEL, IS_TRANSIENT_MINI_PANEL, IS_MAIN_WINDOW, WINDOW_SPACE_ID } from './uiMode'
import { supportsMiniPanel } from './miniPanel'
import type { SpaceDefinition } from './types'
import { useWorkspace, liveLayoutOwner, bootLayoutFellThrough, adoptSingleColumnLayoutCold } from './workspaceStore'
import { loadLayout, saveLayout, clearLayout, desktopLayouts } from './layoutPersist'
import { clearSingleColumnLayouts } from './singleColumnStore'
import { onePageRedirect, mainPageLanding } from './pinnedViews'
import { getView } from './viewRegistry'
import { mainOpensBeside } from './openBeside'
import { beginNavSpace, finishNavSpace, forgetNavSpace } from './navStore'

const ACTIVE_KEY = IS_MINI_PANEL ? 'forsion_mini_active_space' : 'forsion_tangu_active_space'
/** 每个 Space 的布局存进既有命名布局表,用此前缀的保留名。 */
export const spaceLayoutName = (id: string): string => `space:${id}`

/** 最近用过的 Space(最近的在前),Ribbon 中间那一段照它画。只有主窗记、只有主窗落盘。 */
const RECENT_KEY = 'forsion_tangu_recent_spaces'
const RECENT_KEEP = 12 // 比最多露出的 5 个多留几个:里面会有已经卸掉的 Space
function loadRecent(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [] } catch { return [] }
}
/** 切到 to(从 from 切过来)之后的「最近使用」:to 在最前,from 紧跟(第一次切之前没人记过它)。 */
export function bumpRecent(list: string[], to: string, from: string): string[] {
  return [to, from, ...list.filter((x) => x !== to && x !== from)].slice(0, RECENT_KEEP)
}

function loadActive(): string {
  if (WINDOW_SPACE_ID) return WINDOW_SPACE_ID
  if (IS_TRANSIENT_MINI_PANEL) return 'tangu'
  try { return localStorage.getItem(ACTIVE_KEY) || 'tangu' } catch { return 'tangu' }
}

/** 模块装载那一刻的活动 Space id = 「上次退出时在哪」的**原样**快照。
 *  ⚠️ 冷启动的布局归档必须用它,不能用 `useSpaceStore.getState().activeSpaceId` —— `registerSpaces()`
 *  会把「此刻尚未注册」的 id 就地归一成产品默认(用户 L0 Space 走异步装载、或该 Space 已被删),
 *  它跑在 installEngine 的启动策略**之前**。读归一后的值 = 把上一程的布局归档到别人名下:
 *  上次退出在用户 Space U → 归一成 tangu → U 的现场被写进 `space:tangu`,U 自己的槽还停在上上次
 *  (Codex 评审 2026-08-13 抓的 High)。
 *  这份快照可信的前提:归一 / 回落后的值**从不落盘**(registerSpaces 只改内存;启动点名的 Space 还没注册时
 *  bootstrapEngine 落在回落 Space 上,也只改内存 —— setActiveSpaceCold 的 persist=false)。落了盘,下一程的快照就是
 *  回落 Space,等于把上面那个坑挪到下次启动再踩。 */
export const BOOT_ACTIVE_SPACE_ID: string = loadActive()

interface SpaceState {
  spaces: SpaceDefinition[]
  activeSpaceId: string
  /** 最近用过的 Space id(最近的在前;可能含已注销的,用的人自己滤)。 */
  recent: string[]
  /** 注册一个 Space(按 id upsert,保持注册序)。 */
  registerSpace(def: SpaceDefinition): void
  /** 注销一个 Space(用户自定义 Space 删除用)。调用方须先切走活动 Space,再清 ribbon/命名布局。 */
  unregisterSpace(id: string): void
  /** 切到某 Space(整体换布局)。同 id 则 no-op。 */
  setActiveSpace(id: string): void
}

export const useSpaceStore = create<SpaceState>((set, get) => ({
  spaces: [],
  activeSpaceId: loadActive(),
  recent: loadRecent(),

  registerSpace: (def) =>
    set((s) => ({ spaces: [...s.spaces.filter((x) => x.id !== def.id), def] })),

  unregisterSpace: (id) => { forgetNavSpace(id); set((s) => ({ spaces: s.spaces.filter((x) => x.id !== id) })) },

  setActiveSpace: (toId) => {
    const { spaces, activeSpaceId: fromId } = get()
    if (toId === fromId) return
    const toSpace = spaces.find((s) => s.id === toId)
    if (!toSpace) return
    if (IS_MINI_PANEL && !supportsMiniPanel(toSpace)) return
    // Space 窗口锁在自己的 Space:不切,也就不会把本窗的布局存进共用的命名槽、把共用的活动键改掉。
    if (WINDOW_SPACE_ID) return
    // 悬停预览里点了别的 Space 的左栏:这一下不切 Space,要开的东西进当前 Space 的新标签(见 openBeside.ts)。
    // 视图自己会先切再开的(Agent 资料页、从主页开会话)也一并留在原地。
    if (mainOpensBeside()) return
    const ws = useWorkspace.getState()

    // 1. 存出当前布局,存进**它的主人**的槽。平时主人就是 fromId;启动还原出异步 Space 的现场、而它还没就位时
    //    (内存里的活动 id 是回落 Space),屏上是那个 Space 的,按 fromId 存就写进了回落 Space 的槽。
    //    ⚠️ 启动还原落空、又还没有任何 Space 设过画像(纯插件产品:Space 全靠插件异步就位,插件的视图恒比 Dockview 就绪得晚)
    //    → 屏上是空布局,谁的现场都不是。存了就写进 space:<上次退出的那个 Space>,之后再进它就是一片空白(2026-10-13 实报)。
    if (!IS_MINI_PANEL && !(bootLayoutFellThrough() && liveLayoutOwner() === null)) ws.saveNamed(spaceLayoutName(liveLayoutOwner() ?? fromId))
    const recent = IS_MAIN_WINDOW ? bumpRecent(get().recent, toId, fromId) : get().recent
    beginNavSpace(liveLayoutOwner() ?? fromId, toId)
    set({ activeSpaceId: toId, recent })   // 2. 先切 id(defaultBuilder 经 getActiveSpace 取新 Space)
    try {
      if (!IS_TRANSIENT_MINI_PANEL) localStorage.setItem(ACTIVE_KEY, toId)
      if (IS_MAIN_WINDOW) localStorage.setItem(RECENT_KEY, JSON.stringify(recent))
    } catch { /* ignore */ }
    if (IS_MINI_PANEL) {
      // Never restore the old Mini/mobile workspace blob or build desktop sidebars.
      ws.resetLayout()
      finishNavSpace(useWorkspace.getState().mainTabs.map(tab => tab.id))
      return
    }
    ws.setSidebarDefaults(toSpace.sidebarDefaults) // 3. 两路都需(applyNamed 不跑 build)
    ws.setSideProfile(toId, toSpace.resizableSides ?? {}, toSpace.sideDefaultScale, toSpace.bottomSpan) // 载入该 Space 记住的可拖宽侧栏宽度(须先于 applyNamed/build 的 pinSides)
    ws.setPinned(toSpace.pinned)

    // 4. 还原目标 Space:有命名布局则应用(applyNamed 不持久化,补 saveCurrent);否则 resetLayout 重建+持久化
    // Both stores return false for missing layouts. Listing them first parses the entire archive twice.
    // per-tab 历史由 applyNamed / resetLayout 各自在换布局时清(两种 store 都是)。⚠️ 这里别再补一次 reset:
    // 它跑在重建之后,会把还原出来的前台文件视图刚记下的栈底一起清掉 → 后退恒灰(09-16 active-tab.e2e)。
    // 已存布局里缺了固定 View(插件停用时被清场、Space 后来新增了固定项…)→ 补回来;resetLayout 那一路由 build() 负责。
    try {
      if (ws.applyNamed(spaceLayoutName(toId))) { ws.ensurePinned(); runRestoredHook(toId); ws.saveCurrent() }
      else ws.resetLayout()
      landOnMainPage()
    } finally {
      finishNavSpace(useWorkspace.getState().mainTabs.map(tab => tab.id))
      // Layout reconstruction emits temporary identities. Seed only the settled layout,
      // after its own Space's histories have returned.
      useWorkspace.setState({ mainTabs: [] })
      useWorkspace.getState().refreshTabs()
    }
  },
}))

/** 已存布局刚还原成 `id` 这个 Space:调它的 restored 钩子(types.ts)。钩子出错只记日志,不连累换布局。 */
export function runRestoredHook(id: string | null | undefined): void {
  if (!id) return
  const space = useSpaceStore.getState().spaces.find((s) => s.id === id)
  try { space?.restored?.() } catch (e) { console.error('[lcl] space restored hook failed', e) }
}

let openRedirect: string | null = null
/** 正在进行的这次切 Space 是不是「把一个正要开的视图带去它自己的 Space」(redirectOpenFromOnePage):是则返回那个视图的类型。
 *  订阅 activeSpaceId 的人据此区分「人换了个 Space」和「东西被带过去开」—— 后者不该把目标 Space 上次的现场套回来
 *  (bootstrapEngine 的「当前会话按 Space 分账」:带过去的那条会话不能被换成 Tangu 上次那条)。 */
export const openRedirectType = (): string | null => openRedirect

/** 人在一页式 Space(主页,types.ts 的 onePage)里、主区要开 `type`:它有主人就先切过去(同步),调用方接着照常开。
 *  只由手机单列壳接上(SingleColumnHost → singleColumnStore.setBeforeMainOpenHook)。判定见 pinnedViews.onePageRedirect。 */
export function redirectOpenFromOnePage(type: string): boolean {
  const { spaces, activeSpaceId } = useSpaceStore.getState()
  const owner = onePageRedirect(spaces, activeSpaceId, type)
  if (!owner) return false
  openRedirect = type
  try { useSpaceStore.getState().setActiveSpace(owner) } finally { openRedirect = null }
  return useSpaceStore.getState().activeSpaceId === owner
}

/** 进 Space 的落点:当前 Space 声明了默认主页(types.ts 的 mainPage)就把它顶到前台,没开着就开出来。别的 Space 是空操作。
 *  入口:setActiveSpace 末尾、两种宿主的冷启动、手机进 Space 后的落点钩子、人已在里面时再点一次它的图标(SpaceButton / 手机底栏)。
 *  幂等(手机上一次切换会跑两遍):已在前台什么都不做。东西正被带去这个 Space 开(redirectOpenFromOnePage)时不落 ——
 *  调用方接着就地 openView,会把刚顶上来的那一页换走。Mini 没有标签,不落。视图还没注册(插件 Space 冷启动)也不落。
 *  普通分离窗口(拖出去的标签,URL 带 window 但不是 Space 窗口)不落:它不属于任何 Space,活动 Space 是从共用的键读的主窗那个,
 *  重载时会在它里面多开一份主页并盖住它自己的标签(Codex 评审)。主区一个标签都没有 = 还没摆上布局(单列壳挂载前的补定位),
 *  不落:先开出一个 leaf,随后的冷启动还原见主区非空就跳过存档,存着的标签全丢(Codex 评审 High)。 */
export function landOnMainPage(): void {
  const page = getActiveSpace()?.mainPage
  if (!page || IS_MINI_PANEL || (!IS_MAIN_WINDOW && !WINDOW_SPACE_ID) || openRedirect !== null || !getView(page.type)) return
  const ws = useWorkspace.getState()
  ws.refreshTabs() // 桌面冷启动时 mainTabs 要到 onReady 末尾才第一次刷,先刷一次免得「找不到 → 再开一份」
  const tabs = useWorkspace.getState().mainTabs
  if (!tabs.length) return
  const { activate, open } = mainPageLanding(getActiveSpace(), tabs)
  if (activate) ws.activateLeaf(activate)
  else if (open) ws.openView(open.type, open.params, 'main', open.newTab ? { newTab: true } : undefined)
}

/** 当前活动 Space(找不到回退首个;无 Space 时 undefined)。 */
export const getActiveSpace = (): SpaceDefinition | undefined => {
  const { spaces, activeSpaceId } = useSpaceStore.getState()
  // Space 窗口只认自己的 Space:它暂时不在表里(还没装载完 / 插件更新时先注销再注册)也不拿别的 Space 顶上 ——
  // 顶上了,这期间任何一次「按默认重建」摆出来的就是别人的布局,还会存进本窗的布局键。
  if (WINDOW_SPACE_ID) return spaces.find((s) => s.id === WINDOW_SPACE_ID)
  return spaces.find((s) => s.id === activeSpaceId) ?? spaces[0]
}

/** 冷启动定位:直接把活动 Space 钉到 id + 写 ACTIVE_KEY,不存旧布局、不套命名布局 ——
 *  布局交给 onReady 的 buildDefault 重建成该 Space 的干净默认(「默认 Space」启动设置用)。
 *  id 未注册(如用户 L0 Space 尚未异步装载)则不动,调用方自行回退。
 *  persist=false:id 只是回落值(启动点名的 Space 还没注册)→ 只改内存,盘上仍是「上次退出在哪」。 */
export function setActiveSpaceCold(id: string, persist = true): void {
  const { spaces } = useSpaceStore.getState()
  if (!spaces.some((s) => s.id === id)) return
  useSpaceStore.setState({ activeSpaceId: id })
  try { if (persist && !IS_TRANSIENT_MINI_PANEL && !WINDOW_SPACE_ID) localStorage.setItem(ACTIVE_KEY, id) } catch { /* ignore */ }
}

/** Space 窗口第一次打开:照这个 Space 存着的布局摆(主窗切走 / 开窗前存的那份),没有就落空走它的默认布局。
 *  之后这扇窗记自己的 —— 布局键按窗口隔离(layoutPersist.computeLayoutKey),一个 Space 一扇窗、id 固定,所以再开还是上次的样子。
 *  纯 Storage 搬运(须在 Dockview 就绪之前跑):只读共用的命名槽,只写本窗自己的键。 */
export function seedSpaceWindowLayout(): void {
  if (!WINDOW_SPACE_ID || loadLayout()) return
  const seed = desktopLayouts.forRestore(spaceLayoutName(WINDOW_SPACE_ID))
  if (seed) saveLayout({ ...seed, space: WINDOW_SPACE_ID })
}

/** 冷启动的每-Space 布局交接。**纯 Storage 搬运**,故可以跑在 Dockview api 就绪之前(onReady 之前
 *  没有 api,saveNamed/applyNamed 都是空转)。
 *  ① 先把本窗布局键归档进「上次退出的那个 Space」的命名槽 —— 会话中只有**切走**才写命名槽,
 *     直接退出的那个 Space 槽里还是上上次的样子,不补这一手就等于每次退出都丢一次。
 *  ② 再把目标 Space 的命名布局搬进布局键,交给 onReady 的 tryRestoreLayout 自然吃到;没有则清空,
 *     落空 → buildDefault 建该 Space 的干净默认。
 *  from === to(最常见:固定启动 Space 恰好就是上次退出那个)只归档,布局键原样留着。
 *
 *  布局键是给谁摆的,认**信封自己记的归属**(layout.space,与布局同一次写盘),老存档没记才信 fromId。
 *  两者对不上,多半是上一程目标 Space 始终没就位(插件没装上 / 配方没过闸 / 没等到它就退出了),屏上一直是回落 Space、
 *  从它的默认布局起步:fromId 仍是目标 Space,布局键却是回落 Space 的。只信 fromId 就会把它归档进目标 Space 的槽。
 *  少数是真现场:上一程换 Space 时归档没落盘,布局键被下面那道闸保住了,活动 id 却已写成目标。 */
export function adoptSpaceLayoutCold(fromId: string, toId: string): void {
  // 手机 App(单列壳)的那一份存档另有键,同一套口径搬一遍(singleColumnStore 同名导出;桌面构建里是 no-op)。
  // 放在最前:下面几处 return 是桌面存档自己的事,不该拦住它。
  adoptSingleColumnLayoutCold(fromId, toId, useSpaceStore.getState().activeSpaceId)
  const cur = loadLayout()
  const owner = cur?.space || fromId
  const slot = spaceLayoutName(owner)
  // 归属对不上的那份,只在主人的槽还空着时才归档(没东西可盖,它又是仅存的一份)。槽里已有存档就不动:
  // 进 space:<fromId> 是记到别人名下;盖进 space:<owner> 是拿一份「默认布局起步」的东西顶掉回落 Space 自己攒下的存档
  // (正常启动里插件就位前那一两秒退出,布局键里就是一份原样的默认)。
  // ponytail: 于是回落 Space 已有存档时,那一程在它里面开的标签只活在布局键里,目标 Space 回来 / 改成固定启动别的 Space
  // 时随之丢掉(期间切过一次 Space 就已由 setActiveSpace 存进槽)。要保住得先能分清「原样的默认」和「用户动过的」。
  const mismatch = owner !== fromId
  let table = desktopLayouts.read()
  const previous = desktopLayouts.forRestore(slot, table)
  if (!table || previous === undefined) return
  const archive = !!cur && (!mismatch || !previous)
  if (archive && !table.write({ ...table.entries, [slot]: cur })) return
  if (owner === toId) return
  // 布局键正是此刻内存里的活动 Space 自己的(目标还没注册 → 活动的是回落 Space,onReady 给它摆)→ 留着原样还原,
  // 目标就位后由 settleAsyncStartupSpace 换过去。目标永远不来(插件已删 / 单品变体存着别家的 id)就一直这样用、照常存。
  if (mismatch && owner === useSpaceStore.getState().activeSpaceId) return
  // 槽里可能还有较早的存档。确认本次归档可读且内容一致后，才能替换当前布局。
  if (archive) {
    table = desktopLayouts.read()
    if (JSON.stringify(desktopLayouts.forRestore(slot, table)) !== JSON.stringify(cur)) return
  }
  const next = desktopLayouts.forRestore(spaceLayoutName(toId), table)
  if (next === undefined) return
  if (next) saveLayout({ ...next, space: toId }) // 槽里的就是 toId 的:归属以槽名为准(老存档没记 / 记的是别人)
  else clearLayout()
}

/** 丢掉**全部** Space 的已存布局 + 本窗当前布局,下次进入各自按默认重建。布局规则换代时的一次性迁移用
 *  (2026-10-03 固定 View:此前的布局里固定项可能早被关掉 / 顶掉 / 拖走)。按前缀清而不是按已注册的 Space 清:
 *  插件 / 用户 Space 异步注册,启动这一刻还不在表里。桌面与单列两套存档一起清(同源可能两种壳都跑过)。 */
let layoutsResetThisBoot = false
/** 本次启动做过 resetSpaceLayouts():当前布局键是空的,onReady 摆出来的是回落 Space 的默认布局而不是「上次退出」那个
 *  Space 的现场 —— 异步就位的 Space 据此重建自己的默认布局,而不是把回落 Space 的内容认成自己的。 */
export const spaceLayoutsWereReset = (): boolean => layoutsResetThisBoot

export function resetSpaceLayouts(only?: string): void {
  const table = desktopLayouts.read()
  if (table) {
    const names = Object.keys(table.entries).filter((name) => (only ? name === spaceLayoutName(only) : name.startsWith('space:')) && table.get(name))
    for (const name of names) delete table.entries[name]
    if (!names.length || table.write(table.entries)) {
      if (!only || (loadLayout()?.space ?? BOOT_ACTIVE_SPACE_ID) === only) clearLayout()
      if (!only) layoutsResetThisBoot = true
    }
  }
  if (only) {
    // 只丢一个 Space 的(它的固定 View 换了边:单例复用不看位置,旧布局还原回来,新位置上那个就开不出来)。命名槽按名字丢。
    // 当前布局要先认清是谁的:两种存档都认自己记的归属,老存档没记时桌面的看「上次退出在哪」;单列的不看那把键 ——
    // 它两种壳共用,证明不了单列存档是谁的(在单列壳里停在 Tangu、回桌面壳后在这个 Space 退出 → 那份是 Tangu 的现场):
    // 只有主区里摆着这个 Space 的固定主视图才算它的,认不出就留着 —— 留错了只是那台设备上旧排布多活一阵,删错了丢的是别人的现场。
    // ⚠️不置 layoutsResetThisBoot:那面旗说的是「全部 Space 都重置了」,置了会让无关的异步启动 Space 被当成要重建,
    // 它刚还原的现场被清掉、切走时再把默认布局存进它的槽(Codex 评审)。`only` 自己若是异步注册的 Space,调用方另行处理。
    const mainTypes = useSpaceStore.getState().spaces.find((space) => space.id === only)?.pinned?.main?.map((view) => view.type) ?? []
    clearSingleColumnLayouts({ space: only, mainTypes })
    return
  }
  clearSingleColumnLayouts()
}

/** 「把这个 Space 固定到系统桌面」的宿主接缝(2026-08-20)。引擎不认识 Capacitor / 安卓,
 *  由 mobile 侧在启动时注册实现;没注册(桌面 / web)时 pinSpaceToHome 返回 false,调用方当无事发生。
 *  接缝形态与 setRibbonActions / setEngineI18n 同款:引擎只留一个口子,绝不 import feature。 */
let spacePin: ((id: string, name: string) => void) | null = null
export function setSpacePinHandler(fn: ((id: string, name: string) => void) | null): void { spacePin = fn }
/** 宿主能不能把 Space 钉到手机主屏(对象层的能力 `caps.pinHome`)。 */
export function canPinSpaceToHome(): boolean { return !!spacePin }
/** 有宿主实现则请求固定(系统自己弹确认框),返回是否发出了请求。 */
export function pinSpaceToHome(id: string, name: string): boolean {
  if (!spacePin) return false
  spacePin(id, name)
  return true
}

export const registerSpace = (def: SpaceDefinition): void => useSpaceStore.getState().registerSpace(def)
export const unregisterSpace = (id: string): void => useSpaceStore.getState().unregisterSpace(id)
export const setActiveSpace = (id: string): void => useSpaceStore.getState().setActiveSpace(id)
