import { createContext, useContext } from 'react'
import type { MainAction } from '../../../shared/floatingPanel'
import type { NormalAgentDef } from '../../../../tangu-agent/src/contracts/clientTypes'
import { mainOpensBeside, setActiveSpace, useWorkspace } from '@lcl/engine'
import { isDelegatedAdmin } from '../services/delegatedAdmin'
import type { HumanJump } from '../services/humanCollaboration'
import { openNewChatTab } from '../sessionNav'
import { hostWorkspaceOpen } from '../workspaceOpenHost'
import { windowKind } from '../windowKind'
import { holdPageRelease } from '../../../../tangu-agent/src/contracts/pageRelease'

/** 资料卡「资料」开的浮动面板视图(views/AgentProfileView.tsx 的 AgentPeekView)。 */
export const AGENT_PEEK_VIEW = 'agent-peek'
/** 只在浮动面板里开的视图:深链、Space 配方、「添加内容」都不收(视图自己被停靠时也会关掉)。 */
export const FLOAT_ONLY_VIEWS: ReadonlySet<string> = new Set([AGENT_PEEK_VIEW])

/** 单例默认就地导航,会顶掉前台的非固定标签(包括多开时的聊天)。只在第一次开时显式新建,
 *  之后复用 primary 并合并跳转参数。悬停预览 / 拖放另有「开在旁边」规则。 */
function openProfile(params?: Record<string, unknown>): void {
  const delegated = isDelegatedAdmin()
  setActiveSpace(delegated ? 'agents' : 'tangu')
  if (delegated && !params) return // 独立 Space 自带固定的资料页
  const ws = useWorkspace.getState()
  const target = { reuseKey: 'primary', fromAgentCard: undefined, ...(params ? { superCenter: false } : {}), ...params }
  if (!delegated && !mainOpensBeside() && !ws.mainTabs.some((tab) => tab.type === 'agent-profile')) {
    ws.openView('agent-profile', target, 'main', { newTab: true })
  } else {
    ws.openView('agent-profile', target, 'main')
  }
}

/** Open the existing Agents creation form directly from another Space. */
export function openAgentCreation(copyFrom?: string): void {
  openProfile({ creating: true, me: false, copyFrom })
}

/** 不带选人参数,切回上次正在看的资料或创建表单。 */
export function openAgentsSpace(): void {
  openProfile()
}

export function openSuperCenter(): void {
  if (!isDelegatedAdmin()) openProfile({ creating: false, me: false, superCenter: true })
}

/** 手机:激活主标签会自动收起列表。进名册 / 退回会话列表时,在同一次点击里把列表留在屏上。 */
function keepListVisible(): void {
  const ws = useWorkspace.getState()
  if (!ws.leftVisible) ws.toggleSidebar('left')
}

export function openPhoneAgentsRoster(): void {
  openAgentsSpace()
  keepListVisible()
}

// focusedChatLeafId 只记一项,后台关闭它后无法恢复前一项。两种壳都通过 mainTabs 报告实际激活。
let recentChats: string[] = []
export function trackChatActivations(): () => void {
  recentChats = []
  return useWorkspace.subscribe(({ mainTabs }, prev) => {
    if (mainTabs === prev.mainTabs) return
    const chats = mainTabs.filter(tab => tab.type === 'chat')
    const active = chats.find(tab => tab.active)
    const live = new Set(chats.map(tab => tab.id))
    recentChats = recentChats.filter(id => id !== active?.id && live.has(id))
    if (active) recentChats.unshift(active.id)
  })
}

export function backToChats(phone: boolean): void {
  const ws = useWorkspace.getState()
  const chats = ws.mainTabs.filter((tab) => tab.type === 'chat')
  const last = chats.find(tab => tab.id === recentChats[0])
    ?? chats.find(tab => tab.id === ws.focusedChatLeafId) ?? chats[0]
  if (last) ws.activateLeaf(last.id)
  else openNewChatTab()
  if (phone) keepListVisible()
}

/** 在主区打开某个 Agent 的详情。单独成模块:聊天区(HistorianStatus 的复盘提醒)也要跳过来,
 *  不该为两行导航把整个 AgentProfileView 拖进聊天 chunk。
 *  section:直达某个标签(提醒点开要落在「进化」而不是「配置」);'model' = 概览,并展开卜算子的「后台模型」菜单;sectionAt 让同一 Agent 已打开时也能再次跳转(视图按它重挂)。
 *  reuseKey 'primary':singleton 视图已开着时 openView 只聚焦不换参数(dockviewStore),带上它才会把 agentSlug / section 合并进去 ——
 *  没有它,「Agents 已经开着看 A,再点 B 的详情」只是聚焦回 A。 */
export function openAgentProfile(slug: string, section?: 'evolution' | 'memory' | 'super' | 'model'): void {
  openProfile({ agentSlug: slug, creating: false, me: false, ...(section ? { section, sectionAt: Date.now() } : {}) })
}

/** Open the agent profile in the workbench's centered, in-window panel. */
export function peekAgentProfile(slug: string, name?: string): void {
  if ((window.tangu as { mobile?: boolean } | undefined)?.mobile || isDelegatedAdmin()) { openAgentProfile(slug); return }
  const view = { type: AGENT_PEEK_VIEW, params: { agentSlug: slug } }
  const title = name || slug
  if (windowKind() === 'main') {
    void hostWorkspaceOpen({ type: 'agent-profile', params: { agentSlug: slug, fromAgentCard: true } }, { mode: 'preview', title })
      .then((result) => { if (!result.ok) openAgentProfile(slug) }, () => openAgentProfile(slug))
    return
  }
  // Mini and detached windows have no workbench panel host. Explicit main form avoids the default mini form.
  void hostWorkspaceOpen(view, {
    layer: { float: 'desktop' }, form: 'main', key: 'current', title,
    size: { width: 860, height: 760, minWidth: 560, minHeight: 520 },
  }).then((r) => { if (!r.ok) openAgentProfile(slug) }, () => openAgentProfile(slug))
}

// ── 头像以外的 Agent 名字入口:先就地弹资料卡(随用随走) ──
/** 卡本体(views/chat2/ProfileCard.tsx)是 Tangu 的,宿主入口(主页的 Super 进度…)不能直引:宿主在这里递请求,
 *  Tangu 的 AgentCardHost(经外壳的旁聊挂点一起挂)接。 */
export interface AgentCardRequest { slug: string; anchor: HTMLElement }
export interface AgentCardHost {
  /** 接了(开卡,或再点同一个入口 = 收卡)返回 true;这张卡没有出口时先收掉手上的卡再返回 false,入口去整页。 */
  open(r: AgentCardRequest): boolean
  close(): void
}
// 同一渲染器里短暂挂两份时(重挂交接),谁先卸载都不把还活着的那份挤掉:按挂载顺序叠,用最后挂上的
const agentCardHosts: AgentCardHost[] = []
export function setAgentCardHost(host: AgentCardHost): () => void {
  agentCardHosts.push(host)
  return () => { const i = agentCardHosts.lastIndexOf(host); if (i >= 0) agentCardHosts.splice(i, 1) }
}
/** 点 Agent 名字:贴着它弹资料卡,卡上「资料」再开浮动面板。⌘ / Ctrl 点(先收掉开着的卡)、没人接(Tangu 没激活、台架页)、
 *  接的一方说这张卡没有出口(名册里没有、焦点在别的 Unit)→ 照旧整页 openAgentProfile,不让入口变成死路。 */
export function showAgentCard(slug: string, e: { currentTarget: EventTarget | null; metaKey?: boolean; ctrlKey?: boolean }): void {
  const host = agentCardHosts[agentCardHosts.length - 1]
  const anchor = e.currentTarget instanceof HTMLElement ? e.currentTarget : null
  if (e.metaKey || e.ctrlKey || !anchor) { host?.close(); openAgentProfile(slug); return }
  if (!host?.open({ slug, anchor })) openAgentProfile(slug)
}

/** 「我」资料页(human/ 文件夹):和 Agent 详情同一个视图,参数 me 切过去。human = 一次性跳转令牌(对话里共识那份的更新卡点「查看 / 修改」)。 */
export function openHumanProfile(human?: HumanJump): void {
  openProfile({ me: true, creating: false, ...(human ? { human } : {}) })
}

// ── 资料浮动面板里的出口(原 panelNav.ts) ──
/** 资料浮动面板(agent-peek)里「跳去别处」的统一出口,做法同设置面板的 viaMain(SettingsModal):
 *  - 原生卫星窗:openAgentProfile / setActiveSpace 只会改它自己的 workspace(还会写共享的 active-space 键),
 *    所以请主窗代办(requestMainAction 白名单里的动作);主窗没有对应动作的去处在面板里不出。
 *  - 主窗口内浮层与工作台共用 workspace,直接跳。
 *  两种都在跳完后关面板。不在面板里(Agents 整页、右栏、设置)没有 Provider,照旧就地跳。 */
export interface NavOut { action: MainAction; payload?: string }
export interface PanelNav {
  close(): void
  /** 面板里改了名:面板换成新 slug,不去动主窗。 */
  retarget(slug: string): void
}

const PanelNavContext = createContext<PanelNav | null>(null)
export const PanelNavProvider = PanelNavContext.Provider

export const isNativeAgentProfilePanel = (): boolean => windowKind() === 'floating' && !!window.tangu?.requestMainAction

export function useNavOut(): {
  inPanel: boolean
  /** 这个去处在当前位置到得了吗:卫星窗里只认主窗有对应动作的。 */
  can: (main?: NavOut) => boolean
  go: (here: () => void, main?: NavOut) => void
  retarget?: (slug: string) => void
} {
  const panel = useContext(PanelNavContext)
  if (!panel) return { inPanel: false, can: () => true, go: (here) => here() }
  return {
    inPanel: true,
    can: (main) => !isNativeAgentProfilePanel() || !!main,
    go: (here, main) => {
      if (isNativeAgentProfilePanel()) {
        if (!main) return
        window.tangu!.requestMainAction!(main.action, main.payload)
      } else here()
      panel.close()
    },
    retarget: panel.retarget,
  }
}

// ── 资料页未保存草稿(原 agentProfileDrafts.ts) ──
/** Agent 资料页没保存的草稿,按「surface:slug」各存一份(只在本渲染进程内存里)。
 *  Agents 页有未保存修改时在名册切到别的 Agent:不拦、不丢,草稿留在这里,切回来原样接着改(底栏照旧是「未保存」)。
 *  资料浮动面板照同一规矩:面板里换人 = 草稿留在面板这份;「在 Agents 中打开」= 把这份交给主窗(下面的 handoff),
 *  主窗已经有该 Agent 的草稿时不覆盖;原生面板这份随关闭丢弃。窗内面板按账号与连接分别留草稿。 */
export type StoredProfileDraft = { draft: NormalAgentDef; base: NormalAgentDef; fields: Array<keyof NormalAgentDef> }
export const profileDrafts = new Map<string, StoredProfileDraft>()
holdPageRelease(() => profileDrafts.size > 0)

export function inlineProfileDraftKey(scope: string, slug: string): string {
  return `peek:${scope}:${slug}`
}

export function clearSavedProfileDraft(key: string, saved: StoredProfileDraft | undefined): boolean {
  if (profileDrafts.get(key) !== saved) return false
  profileDrafts.delete(key)
  return true
}

/** Move a preview draft only if its destination has no independent edits. */
export function handoffInlineProfileDraft(scope: string, slug: string, to = `space:${slug}`): void {
  const from = inlineProfileDraftKey(scope, slug)
  const entry = profileDrafts.get(from)
  if (!entry || profileDrafts.has(to)) return
  profileDrafts.set(to, entry)
  profileDrafts.delete(from)
  if (to === `space:${slug}`) window.dispatchEvent(new Event(DRAFT_HANDOFF_EVENT))
}

const HANDOFF_KEY = 'forsion_agent_profile_draft_handoff'
const HANDOFF_TTL_MS = 30_000
export const DRAFT_HANDOFF_EVENT = 'forsion:agent-draft-handoff'

/** 面板(卫星窗)里点「在 Agents 中打开」前调:同源的窗口共用 localStorage,主窗收到 open-agent 时取走。 */
export function stashDraftHandoff(slug: string): void {
  const entry = profileDrafts.get(`space:${slug}`)
  try {
    if (entry) localStorage.setItem(HANDOFF_KEY, JSON.stringify({ slug, at: Date.now(), entry }))
    else localStorage.removeItem(HANDOFF_KEY)
  } catch { /* 存不下就不带,面板关掉草稿随之没了,同关窗 */ }
}

/** 主窗收到 open-agent 时调:只认同一个 Agent、30 秒内的;主窗这个 Agent 已有草稿时不覆盖。取到了返回 true。 */
export function adoptDraftHandoff(slug: string): boolean {
  let raw: string | null = null
  try { raw = localStorage.getItem(HANDOFF_KEY); if (raw) localStorage.removeItem(HANDOFF_KEY) } catch { return false }
  if (!raw) return false
  try {
    const got = JSON.parse(raw) as { slug?: unknown; at?: unknown; entry?: StoredProfileDraft }
    if (got.slug !== slug || typeof got.at !== 'number' || Date.now() - got.at > HANDOFF_TTL_MS || !got.entry?.draft || !got.entry.base || !Array.isArray(got.entry.fields)) return false
    const key = `space:${slug}`
    if (profileDrafts.has(key)) return false
    profileDrafts.set(key, got.entry)
    window.dispatchEvent(new Event(DRAFT_HANDOFF_EVENT))
    return true
  } catch { return false }
}
