/**
 * Agent 私聊「像聊天」的共用判定与数据(方案 docs/ToBeImproved/私聊聊天化方案_2026-12-18,12-18 用户选 A,第一步界面)。
 * - isAgentDm:这条会话是不是 Agent 私聊。外部引擎私聊(soloEngineId)不算,它们不变。
 * - 时间行、「用了 N 分钟」、话题(= 引擎现成的 topic:私聊开出去的子会话,同引擎 childSessions.directTopics 的筛法)、
 *   联系人条状态小字都从这里取,联系人条、概览话题卡、手机原生顶栏读同一份。
 * 第一步话题只读:不改名、不挪段、不写新的用户数据。
 */
import { useMemo } from 'react'
import type { AgentConfig, SessionRecord, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { useApp } from '../../stores/appStore'
import { useSessionAttention } from '../../stores/attentionStore'
import { rowStatus, type RowStatus } from './sessionTree'

/** Agent 私聊(本机 Agent 轨道,含卜算子、Tangu 自己的私聊)。外部引擎私聊 / 项目对话 / 团队 / 编码都不是。 */
export function isAgentDm(cfg: Pick<AgentConfig, 'soloAgentSlug' | 'soloEngineId'> | null | undefined): boolean {
  return !!cfg?.soloAgentSlug && !cfg.soloEngineId
}

export function useIsAgentDm(sessionId: string | null | undefined): boolean {
  return useApp((s) => !!sessionId && isAgentDm(s.configBySession[sessionId]))
}

const GAP_MS = 5 * 60_000
const dayKey = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

/** 时间行:第一条、隔 5 分钟以上才出一行。一天里的第一行带日子(今天 / 昨天 / 周几 / 日期),同一天后面的只写时刻。
 *  返回 message id → { at, withDay };只看可见的用户 / 助手消息。 */
export function dmTimeRows(messages: Array<Pick<UiMessage, 'id' | 'role' | 'timestamp'>>): Map<string, { at: number; withDay: boolean }> {
  const out = new Map<string, { at: number; withDay: boolean }>()
  let prev = 0
  let lastDay = ''
  for (const m of messages) {
    if (m.role === 'system' || !m.timestamp) continue
    if (!prev || m.timestamp - prev >= GAP_MS) {
      const day = dayKey(m.timestamp)
      out.set(m.id, { at: m.timestamp, withDay: day !== lastDay })
      lastDay = day
    }
    prev = m.timestamp
  }
  return out
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/
/** 私聊里一段正文按空行拆成几个气泡(私聊契约让模型「连发几条 = 空行分开」;方案:一句一条)。
 *  只在纯文字时拆:带代码块、表格、标题、引用的整段留一个气泡(拆了会断语法);列表项并回前一个气泡。不拆 = 原样一项。 */
export function dmBubbles(text: string): string[] {
  if (/```|~~~|^\s*\||^\s{0,3}#{1,6}\s|^\s*>/m.test(text)) return [text]
  const out: string[] = []
  for (const part of text.split(/\n[ \t]*\n+/)) {
    const t = part.trim()
    if (!t) continue
    if (out.length && LIST_ITEM.test(t)) out[out.length - 1] += '\n\n' + t
    else out.push(t)
  }
  return out.length ? out : [text]
}

/** 这条回答里过程(思考 + 工具)用了多久:工具事件的起止(重载后还在)跨度,再加思考时长;量不出来 = null。 */
export function processSpanMs(msg: Pick<UiMessage, 'toolEvents' | 'reasoningMs'>): number | null {
  let start = Infinity
  let end = 0
  for (const ev of msg.toolEvents ?? []) {
    if (ev.startedAt == null) continue
    start = Math.min(start, ev.startedAt)
    end = Math.max(end, ev.startedAt + (ev.elapsedMs ?? 0))
  }
  const tools = end > start ? end - start : 0
  const total = tools + (msg.reasoningMs ?? 0)
  return total > 0 ? total : null
}

export function hasProcess(msg: Pick<UiMessage, 'toolEvents' | 'reasoning'>): boolean {
  return !!msg.reasoning || !!msg.toolEvents?.length
}

export interface DmTopic {
  id: string
  title: string | null
  status: RowStatus
  /** 最近提到的时间(会话 updated_at,ms)。 */
  at: number
  createdAt: number
  older: boolean
}

const OLDER_MS = 30 * 24 * 3600_000
const ms = (iso: string | null | undefined): number => { const n = iso ? Date.parse(iso) : NaN; return Number.isFinite(n) ? n : 0 }

/** 私聊开出去的话题(子会话):不含分支(fork_message_id)和 hand_off_task 挪出去的(handoffFrom),同引擎 directTopics。
 *  等你回复的排最前,其余按最近提到;30 天没提到的标 older(列表最下面「更早」一组)。
 *  ponytail: 会话列表是引擎 LIMIT 200 的非归档会话,话题极多时会少数几个;真有人报再单独拉 directTopics。 */
export function dmTopicsOf(sessionId: string, sessions: SessionRecord[], status: (s: SessionRecord) => RowStatus, now = Date.now()): DmTopic[] {
  const rank = (s: RowStatus): number => (s === 'wait' ? 0 : 1)
  return sessions
    .filter((x) => x.parent_session_id === sessionId && !x.fork_message_id && !(x.agent_config as { handoffFrom?: unknown } | null)?.handoffFrom)
    .map((x) => {
      const at = ms(x.updated_at) || ms(x.created_at)
      return { id: x.id, title: x.title, status: status(x), at, createdAt: ms(x.created_at), older: now - at > OLDER_MS }
    })
    .sort((a, b) => rank(a.status) - rank(b.status) || b.at - a.at)
}

export function useDmTopics(sessionId: string | null | undefined): DmTopic[] {
  const sessions = useApp((s) => s.sessions)
  const running = useApp((s) => s.runningBySession)
  const unread = useApp((s) => s.unread)
  const attention = useSessionAttention()
  return useMemo(() => (sessionId
    ? dmTopicsOf(sessionId, sessions, (k) => rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id)))
    : []), [sessionId, sessions, running, unread, attention])
}

export type DmPresence =
  | { kind: 'offline' } | { kind: 'typing' } | { kind: 'waiting' } | { kind: 'online' }
  | { kind: 'working'; title: string | null; more: number }

/** 联系人条那行小字:离线(引擎没连上)> 正在输入…(这条私聊在跑)> 等你回复 > 正在{任务名}…(最近开始的那件,另有几件写「等 N 件」)> 在线。 */
export function dmPresence(p: { online: boolean; running: boolean; waiting: boolean; topics: DmTopic[] }): DmPresence {
  if (!p.online) return { kind: 'offline' }
  if (p.running) return { kind: 'typing' }
  if (p.waiting || p.topics.some((x) => x.status === 'wait')) return { kind: 'waiting' }
  const busy = p.topics.filter((x) => x.status === 'run').sort((a, b) => b.createdAt - a.createdAt)
  if (busy.length) return { kind: 'working', title: busy[0].title, more: busy.length - 1 }
  return { kind: 'online' }
}
