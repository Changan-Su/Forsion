import { mainOpensBeside, setActiveSpace, useWorkspace } from '@lcl/engine'
import { isDelegatedAdmin } from '../services/delegatedAdmin'
import type { HumanJump } from '../services/humanCollaboration'
import { openNewChatTab } from '../sessionNav'
import { hostWorkspaceOpen } from '../workspaceOpenHost'

/** 单例默认就地导航,会顶掉前台的非固定标签(包括多开时的聊天)。只在第一次开时显式新建,
 *  之后复用 primary 并合并跳转参数。悬停预览 / 拖放另有「开在旁边」规则。 */
function openProfile(params?: Record<string, unknown>): void {
  const delegated = isDelegatedAdmin()
  setActiveSpace(delegated ? 'agents' : 'tangu')
  if (delegated && !params) return // 独立 Space 自带固定的资料页
  const ws = useWorkspace.getState()
  const target = { reuseKey: 'primary', ...(params ? { superCenter: false } : {}), ...params }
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
 *  section:直达某个标签(提醒点开要落在「进化」而不是「配置」);sectionAt 让同一 Agent 已打开时也能再次跳转(视图按它重挂)。
 *  reuseKey 'primary':singleton 视图已开着时 openView 只聚焦不换参数(dockviewStore),带上它才会把 agentSlug / section 合并进去 ——
 *  没有它,「Agents 已经开着看 A,再点 B 的详情」只是聚焦回 A。 */
export function openAgentProfile(slug: string, section?: 'evolution' | 'memory' | 'super'): void {
  openProfile({ agentSlug: slug, creating: false, me: false, ...(section ? { section, sectionAt: Date.now() } : {}) })
}

/** 资料卡「资料」:开一扇 Floating Panel 看这个 Agent 的紧凑资料,主窗的 Space 和当前标签不动(桌面 = 独立窗口,
 *  网页 = 页内浮层)。按类型字符串开,不 import AgentProfileView(理由同上)。key 固定:点另一个 Agent 时同一扇面板换内容。
 *  form 'main' 必须显式给:workspaceOpen 缺省是 mini。手机没有 Floating Panel、委托管理员只有独立的 Agents Space,照旧跳整页。 */
export const AGENT_PEEK_VIEW = 'agent-peek'
export function peekAgentProfile(slug: string, name?: string): void {
  if ((window.tangu as { mobile?: boolean } | undefined)?.mobile || isDelegatedAdmin()) { openAgentProfile(slug); return }
  void hostWorkspaceOpen({ type: AGENT_PEEK_VIEW, params: { agentSlug: slug } }, {
    layer: { float: 'desktop' }, form: 'main', key: 'current', title: name || slug,
    size: { width: 520, height: 700, minWidth: 420, minHeight: 480 },
  }).then((r) => { if (!r.ok) openAgentProfile(slug) }, () => openAgentProfile(slug))
}

/** 面板里的「打开完整资料页」:面板在卫星窗里时,openAgentProfile 只会改它自己的 workspace,得请主窗代办。 */
export function openAgentProfileFromPanel(slug: string): void {
  if (window.tangu?.requestMainAction) window.tangu.requestMainAction('open-agent', slug)
  else openAgentProfile(slug)
}

/** 「我」资料页(human/ 文件夹):和 Agent 详情同一个视图,参数 me 切过去。human = 一次性跳转令牌(对话里共识那份的更新卡点「查看 / 修改」)。 */
export function openHumanProfile(human?: HumanJump): void {
  openProfile({ me: true, creating: false, ...(human ? { human } : {}) })
}
