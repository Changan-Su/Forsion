// 打开会话 / 新对话的统一门面(会话列表 / ⌘K 快切 / 新标签页的最近使用等都走这里)——
// 语义与 Amadeus 的 openNote 逐字对齐:已有钉住该会话的标签 → 激活它;⌘/Ctrl 点击(newTab)→ 新开一个钉住它的标签;
// 否则落进「当前聚焦的主 leaf」(含你刚点 ＋ 开出来的空白标签)。决策见 planSessionOpen。
//
// ⚠️ 会话开进**别的** leaf 时,必须先把主区那个「跟随档」聊天就地冻结成它此刻显示的会话 ——
//    否则 activeId 一变就把它一起拖走,用户明明在新标签里开东西,老标签的内容却被换掉
//    (2026-08-16 用户实报:「他们都会直接替换 A chatview」)。侧栏的聊天不冻:那份是 Space 配方里的
//    常驻陪伴视图(Coding/Amadeus 空间),冻了等于把用户的主力聊天锁死。
import { create } from 'zustand'
import { useApp } from './stores/appStore'
import { useWorkspace, activeMainPanel, useSpaceStore, setActiveSpace, isPinned, mainOpensBeside } from '@lcl/engine'
import { planNewChat, planSessionOpen, type ChatLeaf } from './sessionOpenPlan'
import { registerMessages, translate } from './i18n'
import { windowKind } from './windowKind'
import { useChildChat } from './stores/childChatStore'
import { dmTaskParents } from '../../../tangu-agent/src/contracts/dmTasks'

registerMessages({
  'orbits.rotate.queued': { zh: '已开新会话，正在后台总结上一段的记忆', en: 'New session started; summarizing the previous one in the background' },
  'orbits.rotate.skipped': { zh: '已开新会话（这次没有采集记忆：记忆补记没开或正忙）', en: 'New session started (memory was not collected this time: memory fill-in is off or busy)' },
  'orbits.rotate.none': { zh: '已开新会话', en: 'New session started' },
})

/**
 * 从私聊外面(通知、搜索、活动页、最近使用)打开后台任务时,落点是父私聊里那件任务的位置。
 * 私聊这时可能还没挂载、历史还没拉完,所以先把目标记在这里,由 ChatView 等消息画出来再跳(见 jumpToTopic),跳完清掉。
 */
export interface DmTaskJump { sessionId: string; taskId: string; title: string; seq: number }

let jumpSeq = 0

export const useDmTaskJump = create<{ target: DmTaskJump | null; set: (x: Omit<DmTaskJump, 'seq'>) => void; clear: () => void }>((set) => ({
  target: null,
  set: (x) => set({ target: { ...x, seq: ++jumpSeq } }), // 连点同一件也要再跳一次
  clear: () => set({ target: null }),
}))

interface PanelLike { id: string; params?: Record<string, unknown> }

const paramsOf = (p: PanelLike | null | undefined): Record<string, unknown> => (p?.params ?? {}) as Record<string, unknown>
const panelsOf = (): PanelLike[] => ((useWorkspace.getState() as unknown as { api?: { panels: PanelLike[] } }).api?.panels ?? [])

/** 主区那个「跟随 activeId」的聊天 leaf(没有则 null)。 */
function mainPrimaryChat(): PanelLike | null {
  return panelsOf().find((p) => {
    const q = paramsOf(p)
    return q.__type === 'chat' && q.__loc === 'main' && q.followActive !== false
  }) ?? null
}

/** 把主区跟随档聊天冻结成它此刻显示的那个会话(= 从此不再被 activeId 拖着走)。
 *  它本来就是空白新对话(没有会话可冻)→ 该关掉:留着也是个永远空白、再也接不到新会话的死标签。
 *  ⚠️但**不在这里关**:返回它的 id,调用方等接任的聊天开出来之后再关(retire)。先关的话主区有一瞬间没有聊天;
 *  聊天是固定 View 时更糟 —— 区内最后一个关不掉,它留下来跟着 activeId 也显示目标会话,两个标签撞成同一个会话。
 *  所以这里只先摘掉「跟随」。 */
function freezeMainPrimary(prevSessionId: string | null, exceptLeafId?: string): string | null {
  const primary = mainPrimaryChat()
  if (!primary || primary.id === exceptLeafId) return null
  useWorkspace.getState().leafById(primary.id)?.setParams({ ...(prevSessionId ? { sessionId: prevSessionId } : {}), followActive: false, reuseKey: undefined })
  return prevSessionId ? null : primary.id
}
const retire = (leafId: string | null): void => { if (leafId) useWorkspace.getState().leafById(leafId)?.close() }

/** 聊天是主区固定 View 时,「回主聊天」回的是哪个:跟随档主聊天;它被冻成钉住档之后(⌘ 点开过别的会话)就是
 *  最近聚焦过的那个聊天标签,再不行取第一个。 */
function pinnedChatTarget(): { id: string; follows: boolean } | undefined {
  const primary = mainPrimaryChat()
  if (primary) return { id: primary.id, follows: true }
  const chats = panelsOf().filter((p) => paramsOf(p).__type === 'chat' && paramsOf(p).__loc === 'main')
  const last = chats.find((p) => p.id === useWorkspace.getState().focusedChatLeafId) ?? chats[0]
  return last ? { id: last.id, follows: false } : undefined
}

/**
 * 「随用随走」(12-19):聊天里点到别的会话(正文 [[会话]]、「来自 / 父会话」、分支行、「来自 xx」会话消息)→
 * 先在眼前这段对话右边的迷你会话小窗(ChildChatPanel)里打开:能看最近的消息、能接着回一句,头上有「进入完整会话」(= openSession)。
 * ⌘/Ctrl 点照旧开新标签。不改活动会话、不建父子关系(peer 目标不继承父会话的引擎路由,按它自己的绑定走)。
 * host = 小窗挂在哪个会话下(ChatView 经 ChatWikiLink 的 SessionPeekHost 给);没有(新对话、Mini、手机、子会话小窗里、悬停预览)→ 照旧整页。
 */
export function peekSession(host: string | null | undefined, id: string, title: string, e?: { metaKey?: boolean; ctrlKey?: boolean; stopPropagation?: () => void }): void {
  if (e?.metaKey || e?.ctrlKey) { openSession(id, { newTab: true }); return }
  if (!host) { openSession(id); return }
  // 进了小窗就别再冒泡:画布卡片的点击会顺手 pick() 切走主区那一支,小窗跟着消失
  e?.stopPropagation?.()
  // 指回挂点自己(小窗里点「来自 A」,A 就是眼前这段)= 回到眼前:收起小窗,不走全局导航
  if (host === id) { useChildChat.getState().close(host); return }
  useChildChat.getState().open(host, { id: `peek:${id}`, sessionId: id, title, peer: true })
}

let stopWaiting: (() => void) | null = null

/** 从会话外面(通知、搜索、活动页、最近使用、深链)打开一条会话:私聊的后台任务落到那段私聊,并跳到任务开始的地方;其余照 openSession。
 *  聊天里的「进入完整会话」、已归档列表要看的就是任务本身,仍直接用 openSession。
 *  列表里还没有这一条(冷启动深链、刚建的任务)时先照常打开,等列表带来它再改道。 */
export function openSessionHome(id: string, opts?: { newTab?: boolean }): void {
  stopWaiting?.()
  stopWaiting = null
  const s = useApp.getState()
  const row = s.sessions.find((x) => x.id === id)
  const parent = dmTaskParents(s.sessions, s.configBySession).get(id)
  if (!parent) {
    openSession(id, opts)
    if (row) return
    let last = s.sessions
    const off = useApp.subscribe((st) => {
      if (st.sessions === last) return
      last = st.sessions
      if (!st.sessions.some((x) => x.id === id)) return
      off()
      if (stopWaiting === off) stopWaiting = null
      // 用户已经去看别的会话了就不拉回来
      if (st.activeId === id && dmTaskParents(st.sessions, st.configBySession).has(id)) openSessionHome(id)
    })
    stopWaiting = off
    return
  }
  openSession(parent, opts)
  // 放在 openSession 之后:哪一块聊天来消费要看此刻的焦点(taskJumpLeaf)
  useDmTaskJump.getState().set({ sessionId: parent, taskId: id, title: row?.title || '' })
}

/** 同一段私聊可能同时开在几块聊天里:只让一块去跳。优先最近聚焦的那块,它没在显示这段就取第一块;都不在布局里(Mini 窗)回 null = 谁都可以。 */
export function taskJumpLeaf(sessionId: string): string | null {
  const activeId = useApp.getState().activeId
  const shown = panelsOf().filter((p) => {
    const q = paramsOf(p)
    return q.__type === 'chat' && (q.followActive === false ? q.sessionId : activeId) === sessionId
  })
  return (shown.find((p) => p.id === useWorkspace.getState().focusedChatLeafId) ?? shown[0])?.id ?? null
}

export function openSession(id: string, opts?: { newTab?: boolean }): void {
  const ws = useWorkspace.getState()
  const miniChat = windowKind() === 'mini' ? ws.getActiveLeaf() : undefined
  if (miniChat?.type === 'chat') {
    // Mini has one content surface. Keep it pinned so history can restore each
    // session and the compact chat retains its window-specific parameters.
    ws.navigateLeaf(miniChat.id, 'chat', { ...miniChat.params, sessionId: id, followActive: false, miniSurface: true })
    return
  }
  if (miniChat?.type === 'mini-tangu') {
    // 对话 Space 的 Mini 那一格(12-04):同会话下拉的「选一个」(mini/miniViews MiniTangu.select)—— 就地换成它并钉住。
    // 只改活动会话不够:按会话打开的 Mini 本来就是钉住的,链接点了不换;钉住还让前进后退能逐个会话复原(mainTabs 记账)。
    useApp.getState().setActiveId(id)
    miniChat.setParams({ ...miniChat.params, sessionId: id, followActive: false })
    return
  }
  // 悬停预览里点了 Tangu 的会话(人在别的 Space):开在当前标签旁边(已经开着就切过去,见引擎 openBeside.ts),
  // 不动本 Space 的跟随聊天,也不改活动会话 —— 那是 Tangu 自己的状态,真切过去才算数。
  if (mainOpensBeside()) { ws.openView('chat', { sessionId: id, followActive: false }, 'main', { newTab: true }); return }
  const leaves: ChatLeaf[] = panelsOf()
    .filter((p) => paramsOf(p).__type === 'chat')
    .map((p) => ({ id: p.id, sessionId: paramsOf(p).sessionId as string | undefined, followActive: paramsOf(p).followActive as boolean | undefined }))
  const focused = ws.api ? activeMainPanel(ws.api) : null
  const fp = paramsOf(focused as PanelLike | null)
  const plan = planSessionOpen(
    focused ? { type: fp.__type as string | undefined, followActive: fp.followActive as boolean | undefined } : null,
    { sessionId: id, leaves, newTab: opts?.newTab, pinnedChat: isPinned(ws.pinned, 'main', 'chat') ? pinnedChatTarget() : undefined },
  )
  // 冻结要在 setActiveId 之前:此刻的 activeId 才是老标签正显示的那个会话。
  const stale = plan.act !== 'follow' ? freezeMainPrimary(useApp.getState().activeId, plan.act === 'activate' ? plan.leafId : undefined) : null
  useApp.getState().setActiveId(id) // 侧栏高亮 + 「跟随主聊天」据此切换会话
  switch (plan.act) {
    case 'activate':
      ws.activateLeaf(plan.leafId) // 已经开着 → 切过去,别在别的标签里再开一份
      break
    case 'newtab':
      // 钉住该会话(followActive:false),否则它会跟着侧栏高亮乱跑,等于两个标签永远显示同一个会话。
      ws.openView('chat', { sessionId: id, followActive: false }, 'main', { newTab: true })
      break
    case 'follow':
      break // 跟随主聊天已随 activeId 切到该会话,无需动 leaf
    case 'pin':
      // 就地把聚焦 leaf 固定成该会话的聊天;bootstrapEngine 的跟随订阅对固定 leaf 放行不回拽。
      ws.navigateLeaf(plan.leafId ?? focused!.id, 'chat', { sessionId: id, followActive: false })
      break
    case 'fresh':
      ws.openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
      break
  }
  retire(stale) // 接任的聊天已经在了,空白的老主聊天这才退位
}

/** 插件开一段对话(ctx.tangu.openSession):主区已有标签正显示它就切过去,没有才新开一个标签。 */
export function showSession(id: string): void {
  const primary = mainPrimaryChat()
  if (primary && useApp.getState().activeId === id && windowKind() === 'main' && !mainOpensBeside()) { useWorkspace.getState().activateLeaf(primary.id); return }
  const pinned = panelsOf().some((p) => { const q = paramsOf(p); return q.__type === 'chat' && q.__loc === 'main' && q.followActive === false && q.sessionId === id })
  openSession(id, { newTab: !pinned })
}

/** 显式另开空白聊天,保留当前标签。 */
export function openNewChatTab(): void {
  const app = useApp.getState()
  const stale = freezeMainPrimary(app.activeId)
  app.setActiveId(null); app.setNewChatWs(null); app.setNewChatCfg(() => ({})); app.setNewChatModel(null)
  useWorkspace.getState().openView('chat', { followActive: true, reuseKey: 'primary' }, 'main', { newTab: true })
  retire(stale)
}

/** 「新对话」的统一门面(侧栏入口 / 新标签页卡片都走这里)。
 *  站在**空白标签**(＋ 开出来的启动器 / Space 空白首页)里点新对话 → 就开在这个标签,老的主聊天
 *  原地冻结、内容留在它自己的标签里。站在别处(笔记/已有聊天)→ 照旧复用主聊天,与「新建笔记」复用
 *  已有编辑器同一口径。 */
export function openNewChat(): void {
  const app = useApp.getState()
  const ws = useWorkspace.getState()
  const focused = ws.api ? activeMainPanel(ws.api) : null
  const ftype = paramsOf(focused as PanelLike | null).__type
  const primary = mainPrimaryChat()
  const where = planNewChat(focused ? { type: ftype as string | undefined, id: focused.id } : null, primary?.id)
  const prevSession = app.activeId
  // 悬停预览里点了 Tangu 的「新对话」(人在别的 Space):新对话开成当前标签旁边的新标签;本 Space 的跟随聊天先冻在它
  // 正显示的会话上 —— 不冻的话下面一清 activeId,它当场变成空白新对话(Codex 评审实证)。
  if (mainOpensBeside()) return openNewChatTab()
  app.setActiveId(null); app.setNewChatWs(null); app.setNewChatCfg(() => ({})); app.setNewChatModel(null)
  if (where === 'here') {
    // 先让空白标签接任,再让老的退位 —— 反过来会有一瞬间主区没有聊天(布局保存可能拍到那一帧)。
    ws.navigateLeaf(focused!.id, 'chat', { followActive: true, reuseKey: 'primary' })
    retire(freezeMainPrimary(prevSession, focused!.id))
    return
  }
  ws.openView('chat', { followActive: true, reuseKey: 'primary' }, 'main')
}

/** 从一条会话开出空白的任务对话,留在它的项目里。插件模式建会话时定死,输入框模式菜单的「任务」在那种会话里走这里。 */
export function openTaskChat(sessionId: string): void {
  const app = useApp.getState()
  const from = app.sessions.find((x) => x.id === sessionId)
  app.setSessionMode('work')
  openNewChat()
  const path = from?.project_path
  if (path) app.setNewChatWs({ key: path, name: from.project_name || path.split('/').filter(Boolean).pop() || path, kind: 'local', path })
}

/** 私聊(Agent 轨道的单人形态)的统一入口 —— 侧栏私聊行 / 引擎行、Agent 选择器的「私聊」都只认这一扇门。
 *  `kind='agent'` 时 id = agent slug,`kind='engine'` 时 id = 外部引擎 id。
 *  P1 只钉签名:真正的「解析该 agent 最新未归档的 soloAgentSlug 会话,没有就经 rotate 端点新建」落在 P2,
 *  换实现时**不动调用点**(方案 §3.4 / §5)。 */
/** 主页 Space 没有聊天主区:从主页(选择条右键「私聊」等)进轨道会话要先切到 Tangu Space,否则会把主页 leaf 原地导航成聊天。 */
function leaveHomeSpace(): void {
  if (useSpaceStore.getState().activeSpaceId === 'home') setActiveSpace('tangu')
}

export function openSolo(kind: 'agent' | 'engine', id: string): void {
  void useApp.getState().ensureSoloSession(kind, id).then((s) => { if (s) { leaveHomeSpace(); openSession(s.id) } })
}

/** 私聊「新会话(先总结记忆)」:引擎侧归档旧会话 + 建新(Agent 私聊后台采记忆);旧会话还在跑 → store 已提示,这里不动。 */
export function rotateSolo(kind: 'agent' | 'engine', id: string): Promise<void> {
  return useApp.getState().rotateSoloSession(kind, id).then((r) => {
    if (!r) return
    leaveHomeSpace()
    openSession(r.session.id)
    useApp.getState().toast(translate(r.memory === 'queued' ? 'orbits.rotate.queued' : r.memory === 'skipped' ? 'orbits.rotate.skipped' : 'orbits.rotate.none'))
  })
}

/** 独立团队(Agent 轨道的持久团队)的统一入口:该团队最新未归档会话,没有就建;不内联展开(方案 §3.4)。 */
export function openTeam(slug: string, opts?: { newTab?: boolean }): void {
  void useApp.getState().ensureTeamSession(slug).then((s) => { if (s) { leaveHomeSpace(); openSession(s.id, opts) } })
}
