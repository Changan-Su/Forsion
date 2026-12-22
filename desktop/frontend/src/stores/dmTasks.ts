/**
 * Agent 私聊的后台任务:私聊里开出去的子会话,引擎把长活放在那里跑。它们不进左栏会话列表,只在私聊里露面(话题、联系人条、时间行)。
 * 不变量:左栏收走的每一条,都能在父私聊的话题里点到。所以「话题有哪些」(isDmTaskRow)和「左栏收走哪些」(dmTaskParent)都在这里判,
 * dmTaskParent 只会更严。这里只放纯函数:attentionStore 和 views/chat2/dm.ts 都要用,后者又引用前者。
 */
import type { AgentConfig, SessionRecord } from '../../../../tangu-agent/src/contracts/clientTypes'

type SoloIdentity = Pick<AgentConfig, 'soloAgentSlug' | 'soloEngineId'>

/** Agent 私聊(本机 Agent 轨道,含卜算子、Tangu 自己的私聊)。外部引擎私聊 / 项目对话 / 团队 / 编码都不是。 */
export function isAgentDm(cfg: SoloIdentity | null | undefined): boolean {
  return !!cfg?.soloAgentSlug && !cfg.soloEngineId
}

/** 有父会话的后台任务:不含分支(fork_message_id)和 hand_off_task 挪出去的(handoffFrom),同引擎 childSessions.directTopics。 */
export function isDmTaskRow(x: SessionRecord): boolean {
  return !!x.parent_session_id && !x.fork_message_id && !(x.agent_config as { handoffFrom?: unknown } | null)?.handoffFrom
}

/** 这条会话是哪段私聊的后台任务;不是就回 null。
 *  父会话不在列表里(归档了、还没加载)时不知道它是不是私聊,按不是算:宁可多列一行,也不让人找不到。
 *  放在项目里的会话(自己有项目目录、父私聊没有)也不算,它属于那个项目。 */
export function dmTaskParent(
  x: SessionRecord,
  sessionOf: (id: string) => SessionRecord | undefined,
  configOf: (s: SessionRecord) => SoloIdentity | null | undefined,
): string | null {
  if (!isDmTaskRow(x)) return null
  const parent = sessionOf(x.parent_session_id!)
  if (!parent || !isAgentDm(configOf(parent))) return null
  if (x.project_path && x.project_path !== parent.project_path) return null
  return parent.id
}

/** 一次算完整份列表:后台任务 id → 父私聊 id。 */
export function dmTaskParents(
  sessions: SessionRecord[],
  configBySession: Record<string, SoloIdentity | undefined>,
): Map<string, string> {
  const out = new Map<string, string>()
  if (!sessions.some(isDmTaskRow)) return out
  const byId = new Map(sessions.map((x) => [x.id, x]))
  for (const x of sessions) {
    const p = dmTaskParent(x, (id) => byId.get(id), (s) => configBySession[s.id] ?? s.agent_config)
    if (p) out.set(x.id, p)
  }
  return out
}
