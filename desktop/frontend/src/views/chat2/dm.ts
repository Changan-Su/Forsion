/**
 * Agent 私聊「像聊天」的共用判定与数据(方案 docs/ToBeImproved/私聊聊天化方案_2026-12-18,12-18 用户选 A,第一步界面)。
 * - isAgentDm:这条会话是不是 Agent 私聊。外部引擎私聊(soloEngineId)不算,它们不变。
 * - 时间行、「用了 N 分钟」、话题(= 引擎现成的 topic:私聊开出去的子会话,同引擎 childSessions.directTopics 的筛法)、
 *   联系人条状态小字都从这里取,联系人条、概览话题卡、手机原生顶栏读同一份。
 * 第一步话题只读;第二步加了自动话题(引擎 dm_message_topics,Historian 顺手打标):时间行在换话题时也出一行、写上话题名,
 * 话题能改名、这一段能挪到别的话题;列表里分出去的大活和聊天里的话题排在一起。
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { SessionRecord, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { useApp } from '../../stores/appStore'
import { isAgentDm, isDmTaskRow } from '../../../../../tangu-agent/src/contracts/dmTasks'
import { useSessionAttention } from '../../stores/attentionStore'
import { rowStatus, type RowStatus } from './sessionTree'
import { listDmTopicTags, type DmTopicTag } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'

export { isAgentDm }

export function useIsAgentDm(sessionId: string | null | undefined): boolean {
  return useApp((s) => !!sessionId && isAgentDm(s.configBySession[sessionId]))
}

const GAP_MS = 5 * 60_000
const OLDER_MS = 30 * 24 * 3600_000
const dayKey = (at: number): string => { const d = new Date(at); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

/** 时间行:第一条、隔 5 分钟以上、换了话题、或从这里交出去一件后台任务才出一行。一天里的第一行带日子(今天 / 昨天 / 周几 / 日期),同一天后面的只写时刻。
 *  topicOf 给了时:话题和上一行不同的那一行带上话题名(没分的消息不算换话题,沿用上一段);ids = 这一行管到下一行之前的消息(「这一段挪到」用)。
 *  tasks 给了时:每件任务在它的起点那一行写上名字,起点规则见 taskStarts。
 *  返回 message id → 行;只看可见的用户 / 助手消息。 */
export interface DmTaskStart { id: string; title: string }
export interface DmTimeRowInfo { at: number; withDay: boolean; topic?: string; tasks?: DmTaskStart[]; ids: string[] }

type DmTimed = Pick<UiMessage, 'id' | 'role' | 'timestamp'>

/** 任务的起点 = 用户提出这件事的那条消息:任务建好之前最后一条消息,是助手的回答就退到它前面那条提问。
 *  任务比手上最早的消息还早(在没拉下来的分页里,或「从头开始」过户来的)就没有起点,不出行。 */
function taskStarts(shown: DmTimed[], tasks: Array<DmTaskStart & { createdAt: number }>): Map<string, DmTaskStart[]> {
  const out = new Map<string, DmTaskStart[]>()
  for (const x of [...tasks].sort((a, b) => a.createdAt - b.createdAt)) {
    let i = shown.length - 1
    while (i >= 0 && shown[i].timestamp! > x.createdAt) i--
    if (i < 0) continue
    if (i > 0 && shown[i].role === 'assistant' && shown[i - 1].role === 'user') i--
    const at = shown[i].id
    out.set(at, [...(out.get(at) ?? []), { id: x.id, title: x.title }])
  }
  return out
}

export function dmTimeRows(messages: DmTimed[], topicOf?: (id: string) => string | undefined, tasks?: Array<DmTaskStart & { createdAt: number }>): Map<string, DmTimeRowInfo> {
  const out = new Map<string, DmTimeRowInfo>()
  const shown = messages.filter((m) => m.role !== 'system' && !!m.timestamp)
  const starts = taskStarts(shown, tasks ?? [])
  let prev = 0
  let lastDay = ''
  let topic: string | undefined
  let cur: DmTimeRowInfo | undefined
  for (const m of shown) {
    const tag = topicOf?.(m.id)
    const switched = !!tag && tag !== topic
    const begun = starts.get(m.id)
    if (!prev || m.timestamp! - prev >= GAP_MS || switched || begun) {
      const day = dayKey(m.timestamp!)
      cur = { at: m.timestamp!, withDay: day !== lastDay, ids: [] }
      if (switched) cur.topic = tag
      if (begun) cur.tasks = begun
      out.set(m.id, cur)
      lastDay = day
    }
    if (tag) topic = tag
    cur?.ids.push(m.id)
    prev = m.timestamp!
  }
  return out
}

// ── 自动话题(第二步):各处(时间行、联系人条、概览话题卡)读同一份缓存,按会话拉一次 ──
const EMPTY_TAGS: DmTopicTag[] = []
const tagCache = new Map<string, DmTopicTag[]>()
const tagListeners = new Set<() => void>()
const tagInflight = new Map<string, Promise<void>>()
const tagAgain = new Set<string>()
const emitTags = (): void => { for (const f of tagListeners) f() }

/** 拉一次这条私聊的话题。读失败 = 不知道:留着上一次的,不当成「没有话题」。
 *  正在拉时又要拉(比如刚改完名):等这一次完了再拉一次,返回的 Promise 等到那一次 —— 免得旧的读覆盖掉刚改的。 */
export function refreshDmTags(sessionId: string): Promise<void> {
  const running = tagInflight.get(sessionId)
  if (running) { tagAgain.add(sessionId); return running.then(() => tagInflight.get(sessionId) ?? undefined) }
  const job: Promise<void> = listDmTopicTags(targetForSession(sessionId), sessionId)
    .then((rows) => { tagCache.set(sessionId, rows); emitTags() })
    .catch(() => {})
    .finally(() => {
      tagInflight.delete(sessionId)
      if (tagAgain.delete(sessionId)) void refreshDmTags(sessionId)
    })
  tagInflight.set(sessionId, job)
  return job
}

/** 此刻缓存里的话题标签(不订阅;手机原生半屏点开那一下读一次)。 */
export function dmTagsNow(sessionId: string): DmTopicTag[] {
  return tagCache.get(sessionId) ?? EMPTY_TAGS
}

export function useDmTags(sessionId: string | null | undefined): DmTopicTag[] {
  return useSyncExternalStore(
    (f) => { tagListeners.add(f); return () => { tagListeners.delete(f) } },
    () => (sessionId ? tagCache.get(sessionId) ?? EMPTY_TAGS : EMPTY_TAGS),
  )
}

/** ChatView 里挂一次:打开私聊时拉;每跑完一轮,Historian 在后台打标要几十秒,过 15 / 60 / 100 秒各再拉一次。 */
export function useDmTagSync(sessionId: string | null | undefined, running: boolean): void {
  const was = useRef(running)
  useEffect(() => { if (sessionId) void refreshDmTags(sessionId) }, [sessionId])
  useEffect(() => {
    const ended = was.current && !running
    was.current = running
    if (!sessionId || !ended) return
    // Historian 有 90 秒预算:最后一次放在预算之后
    const timers = [15_000, 60_000, 100_000].map((ms) => window.setTimeout(() => void refreshDmTags(sessionId), ms))
    return () => { for (const x of timers) window.clearTimeout(x) }
  }, [sessionId, running])
}

/** 聊天里的话题(不是分出去的大活)排成列表行:id = `chat:<名字>`,没有在做 / 等你的状态;和某个大活同名的不重复列。 */
export const CHAT_TOPIC_PREFIX = 'chat:'
export function dmChatTopicsOf(tags: DmTopicTag[], taskTitles: Array<string | null>, now = Date.now()): DmTopic[] {
  const taken = new Set(taskTitles.filter(Boolean).map((x) => String(x).trim()))
  const by = new Map<string, { at: number; first: number }>()
  for (const r of tags) {
    if (taken.has(r.topic)) continue
    const g = by.get(r.topic)
    if (!g) by.set(r.topic, { at: r.at, first: r.at })
    else { g.at = Math.max(g.at, r.at); g.first = Math.min(g.first, r.at) }
  }
  return [...by].map(([name, g]) => ({ id: CHAT_TOPIC_PREFIX + name, title: name, status: '' as RowStatus, at: g.at, createdAt: g.first, older: now - g.at > OLDER_MS }))
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/
/** 拆了会改意思的 Markdown:代码块(围栏 / 缩进)、表格(带不带头尾竖线)、标题(# / 下划线式)、引用、链接定义、公式块、HTML 块。 */
const NO_SPLIT = /```|~~~|\$\$|^\s*\||^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$|^\s{0,3}#{1,6}\s|^\s{0,3}(?:=+|-{2,})\s*$|^\s*>|^\s{0,3}\[[^\]]+\]:|^(?: {4}|\t)\S|^\s*<[a-zA-Z]/m
/** 私聊里一段正文按空行拆成几个气泡(私聊契约让模型「连发几条 = 空行分开」;方案:一句一条)。
 *  只在纯文字时拆:见 NO_SPLIT,命中就整段留一个气泡;列表项和缩进的续行并回前一个气泡。不拆 = 原样一项。 */
export function dmBubbles(text: string): string[] {
  const norm = text.replace(/\r\n?/g, '\n')
  if (NO_SPLIT.test(norm)) return [text]
  const out: string[] = []
  for (const part of norm.split(/\n[ \t]*\n+/)) {
    if (!part.trim()) continue
    if (out.length && (LIST_ITEM.test(part) || /^[ \t]/.test(part))) out[out.length - 1] += '\n\n' + part.trim()
    else out.push(part.trim())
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

const ms = (iso: string | null | undefined): number => { const n = iso ? Date.parse(iso) : NaN; return Number.isFinite(n) ? n : 0 }

/** 私聊开出去的话题(子会话):不含分支(fork_message_id)和 hand_off_task 挪出去的(handoffFrom),同引擎 directTopics。
 *  等你回复的排最前,其余按最近提到;30 天没提到的标 older(列表最下面「更早」一组)。
 *  ponytail: 会话列表是引擎 LIMIT 200 的非归档会话,话题极多时会少数几个;真有人报再单独拉 directTopics。 */
export function dmTopicsOf(sessionId: string, sessions: SessionRecord[], status: (s: SessionRecord) => RowStatus, now = Date.now()): DmTopic[] {
  const rank = (s: RowStatus): number => (s === 'wait' ? 0 : 1)
  return sessions
    .filter((x) => x.parent_session_id === sessionId && isDmTaskRow(x))
    .map((x) => {
      const at = ms(x.updated_at) || ms(x.created_at)
      return { id: x.id, title: x.title, status: status(x), at, createdAt: ms(x.created_at), older: now - at > OLDER_MS }
    })
    .sort((a, b) => rank(a.status) - rank(b.status) || b.at - a.at)
}

export function useDmTopics(sessionId: string | null | undefined): DmTopic[] {
  const sessions = useApp((s) => sessionId ? s.sessions : null)
  const running = useApp((s) => sessionId ? s.runningBySession : null)
  const unread = useApp((s) => sessionId ? s.unread : null)
  const attention = useSessionAttention(!!sessionId)
  const tags = useDmTags(sessionId)
  return useMemo(() => {
    if (!sessionId || !sessions || !running || !unread) return []
    const tasks = dmTopicsOf(sessionId, sessions, (k) => rowStatus(k, !!attention.get(k.id), !!running[k.id], unread.has(k.id)))
    const chat = dmChatTopicsOf(tags, tasks.map((x) => x.title))
    if (!chat.length) return tasks
    // 等你回复的排最前,其余按最近提到(同 dmTopicsOf)
    const rank = (x: DmTopic): number => (x.status === 'wait' ? 0 : 1)
    return [...tasks, ...chat].sort((a, b) => rank(a) - rank(b) || b.at - a.at)
  }, [sessionId, sessions, running, unread, attention, tags])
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
