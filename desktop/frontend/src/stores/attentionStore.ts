/**
 * 会话列表「等你处理」点的数据源(设备能力 MCP 方案 P1 · K3 §3.7)。desktop 与 mobile 经 useBootstrap 共用。
 *
 * 两路合并(mergeAttention):
 *   ① 引擎的待批索引 GET /agent/approvals/pending(只给按会话的计数,远端经隧道可读)—— 覆盖**没订阅**的会话:
 *      手机驱动的远程 run、后台 Agent、别的窗口开着的会话。20s 轮询(后台继续，以便发系统通知) + 回前台立即拉,?rev= 未变只回几十字节。
 *   ② 本地派生:订阅着的会话(runningBySession)以本地 messagesBySession 的待批卡为准 —— 更新鲜(事件流实时),
 *      答掉的那一刻点就灭,不等下一轮轮询。
 *
 * 目标来源 = K6 的 knownTargets()(INTEGRATION R-20:今天只有 home;S4 起含有绑定会话的 unit)。持有的是 home 的**活目标**,
 * 跨引擎重启 / 重连 base 与 token 自动跟上 —— 不要换成 asTarget(cfg) 快照(6649c760 专为这个轮询修过)。
 * 某个目标回 404(云端 worker / 老引擎)→ 标 disabled,本次启动不再拉;离线 / 5xx → 保留旧值、下一轮再拉。
 * 会话键 = 裸会话 id(uuid,R-20 删掉了 sessionKeyOf)。
 */
import { desktopActivityAvailable } from '../features/runtime'
import { useMemo } from 'react'
import { create } from 'zustand'
import { engineFetch, homeTarget, knownTargets, targetForSession } from '../services/engine/targets'
import type { UiMessage } from '../types'
import { mergeStatus, rowStatus, type RowStatus } from '../../../../tangu-agent/src/contracts/sessionStatus'
import { dmTaskParents } from '../../../../tangu-agent/src/contracts/dmTasks'
import { setActiveSpace } from '@lcl/engine'
import { useApp } from './appStore'
import { notifyApp } from './notificationStore'

export interface SessionAttention {
  sessionId: string
  approvals: number
  inquiries: number
  localOnly: number
  oldestAt: string
  remote: boolean
}

export interface TargetAttention {
  rev: string | null
  sessions: SessionAttention[]
  /** 404:这个目标没有待批索引(云端 / 老引擎),本次启动不再拉。 */
  disabled?: boolean
  at: number
}

/** 私聊的「有新消息 / 等你」(引擎 GET /agent/sessions/attention,只拉本端):Muse 主动发来的未读、它问了一句在等回答、
 *  它后台有待批(pending_approvals,不在上面那份 run 内存索引里)。run 跑完的未读照旧在 appStore.unread。 */
export interface DmAttention { unread: boolean; awaiting: boolean; count: number }

interface AttentionState {
  byTarget: Record<string, TargetAttention>
  dm: Record<string, DmAttention>
  /** 只确认实际显示过的消息；以引擎回执为准，不用全局 activeId 推断已读。 */
  markRead(sessionId: string, messageId: string): void | Promise<void>
  /** 装轮询(幂等,可重复调用 —— StrictMode 双 effect 只装一份);返回卸载。 */
  install(): () => void
  refresh(targetKey?: string): Promise<void>
}

export const ATTENTION_POLL_MS = 20_000
const REQUEST_TIMEOUT_MS = 10_000
const MAX_SESSIONS = 500

const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? Math.min(v, 999) : 0)
/** 响应清洗:远端经隧道来的 JSON,形状不对的行丢掉(渲染层据此画点,不能被一行脏数据炸掉)。 */
function sanitizeSessions(raw: unknown): SessionAttention[] {
  if (!Array.isArray(raw)) return []
  const out: SessionAttention[] = []
  for (const r of raw.slice(0, MAX_SESSIONS)) {
    if (!r || typeof r !== 'object' || typeof (r as any).sessionId !== 'string' || !(r as any).sessionId || (r as any).sessionId.length > 64) continue
    const o = r as Record<string, unknown>
    out.push({
      sessionId: o.sessionId as string, approvals: count(o.approvals), inquiries: count(o.inquiries), localOnly: count(o.localOnly),
      oldestAt: typeof o.oldestAt === 'string' ? o.oldestAt.slice(0, 40) : '', remote: o.remote === true,
    })
  }
  return out
}

function sanitizeDm(raw: unknown): Record<string, DmAttention> {
  const out: Record<string, DmAttention> = {}
  if (!Array.isArray(raw)) return out
  for (const r of raw.slice(0, MAX_SESSIONS)) {
    if (!r || typeof r.id !== 'string' || !r.id || r.id.length > 64) continue
    out[r.id] = { unread: r.unread === true, awaiting: r.awaiting === true, count: r.unread === true ? count(r.count) : 0 } // 老引擎不回 count → 0,行尾照旧只画点
  }
  return out
}

const inflight = new Set<string>()
const acknowledged = new Map<string, string>() // Successful rendered-message receipts, including still-pending child reports.
const readAttemptAt = new Map<string, number>()
const reading = new Set<string>() // POST /read 在途的会话 id(列表引用每变一次都会问一遍,别叠请求)
let dmDisabled = false // 老引擎没有这个端点(404):本次启动不再拉
let dmLoaded = false
/** 引擎上一次报的每条私聊「最近一条主动消息」签名(at (旧引擎回退 count))。markRead 不改它,免得把「刚读过」当成新来的;
 *  读过后再来一条时条数可能不变,所以要带 at(老引擎不报 at = 只能按条数认,读过后同数的那条认不出,Codex 11-04)。 */
let lastDmSig: Record<string, string> = {}
const listTried = new Set<string>() // 为它补拉过会话列表的私聊 id(见 refresh)
let installs = 0
let teardown: (() => void) | null = null

export const useAttention = create<AttentionState>((set, get) => ({
  byTarget: {},
  dm: {},

  markRead(sessionId, messageId) {
    const cur = get().dm[sessionId]
    const listed = useApp.getState().sessions.some((x) => x.id === sessionId && x.awaiting_user)
    if ((!cur?.unread && !listed) || !messageId) return
    if (reading.has(sessionId) || acknowledged.get(sessionId) === messageId) return
    const attemptKey = `${sessionId}:${messageId}`
    if (Date.now() - (readAttemptAt.get(attemptKey) ?? 0) < REQUEST_TIMEOUT_MS) return
    readAttemptAt.set(attemptKey, Date.now())
    // 等你不在本地先熄:引擎说了算(Muse 后台待批、回报没送回的子会话读了也留着;老引擎不回 awaiting = 没清)。
    reading.add(sessionId)
    return engineFetch(targetForSession(sessionId), `/agent/sessions/${encodeURIComponent(sessionId)}/read`, { method: 'POST', body: JSON.stringify({ messageId }), headers: { 'Content-Type': 'application/json' } }, { timeoutMs: REQUEST_TIMEOUT_MS })
      .then(async (r) => {
        const j = r.ok ? await r.json().catch(() => null) as { awaiting?: unknown; unread?: unknown } | null : null
        if (j?.unread === false && j.awaiting === false) acknowledged.set(sessionId, messageId)
        // Only the engine can acknowledge the observed watermark; a newer arrival stays unread.
        if (j?.unread === false && get().dm[sessionId] === cur) set((s) => ({ dm: { ...s.dm, [sessionId]: { ...s.dm[sessionId], unread: false, count: 0 } } }))
        if (j?.awaiting !== false) return
        useApp.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === sessionId && x.awaiting_user
          && (!x.last_question || x.last_question.id === messageId) ? { ...x, awaiting_user: false } : x)) }))
        if (get().dm[sessionId]?.awaiting) void get().refresh('home') // 私聊的等你来自轮询,重拉一次(待批那路照样亮)
      })
      .catch(() => {})
      .finally(() => reading.delete(sessionId))
  },

  async refresh(targetKey) {
    if (useApp.getState().connState !== 'ok') return
    let targets
    try { targets = knownTargets() } catch { return } // 宿主还没装(启动极早期)
    if (!dmDisabled && (!targetKey || targetKey === 'home') && !inflight.has('dm')) {
      inflight.add('dm')
      void engineFetch(homeTarget(), '/agent/sessions/attention', {}, { timeoutMs: REQUEST_TIMEOUT_MS })
        .then(async (r) => {
          if (r.status === 404) { dmDisabled = true; return }
          if (!r.ok) return
          const j = await r.json().catch(() => null) as { sessions?: unknown } | null
          if (!j) return
          const dm = sanitizeDm(j.sessions)
          const prev = get().dm
          const first = !dmLoaded
          dmLoaded = true
          set({ dm })
          // 后台第一次建出的私聊(用户从没点开过 Muse 那一行)不在本地会话列表里:角标与通知都按列表找会话,
          // 先拉一遍列表再弹(Codex 10-18 #2)。每个 id 只补拉一次 —— 列表分页没带上它时不至于每 20s 重拉。
          const st = useApp.getState()
          const unknown = Object.keys(dm).filter((id) => !st.sessions.some((x) => x.id === id) && !listTried.has(id))
          // 已在列表里的私聊又来了新的主动消息:引擎那边 updated_at 已前移,重拉列表它才排到最上面(列表按最近活动排)
          const sig: Record<string, string> = {}
          for (const r of Array.isArray(j.sessions) ? j.sessions as any[] : []) {
            if (dm[r?.id]?.unread) sig[r.id] = Number(r.at) > 0 ? String(Number(r.at)) : `count:${dm[r.id].count}`
          }
          const fresh = !first && Object.entries(sig).some(([id, v]) => v !== lastDmSig[id])
          const previousSig = lastDmSig
          lastDmSig = sig
          if (unknown.length || fresh) { unknown.forEach((id) => listTried.add(id)); await st.refreshSessions(st.cfg).catch(() => {}) }
          if (!first) notifyNewWaits(prev, dm, previousSig, sig) // 启动那一拉不弹:那些是之前就在等的
        })
        .catch(() => {})
        .finally(() => inflight.delete('dm'))
    }
    await Promise.all(targets.filter((t) => !targetKey || t.key === targetKey).map(async (t) => {
      const prev = get().byTarget[t.key]
      if (prev?.disabled || inflight.has(t.key)) return
      inflight.add(t.key)
      try {
        const q = prev?.rev ? `?rev=${encodeURIComponent(prev.rev)}` : ''
        const r = await engineFetch(t, `/agent/approvals/pending${q}`, {}, { timeoutMs: REQUEST_TIMEOUT_MS })
        if (r.status === 404) {
          set((s) => ({ byTarget: { ...s.byTarget, [t.key]: { rev: null, sessions: [], disabled: true, at: Date.now() } } }))
          return
        }
        if (!r.ok) return // 离线 / 5xx / 401:保留旧值,下一轮再拉
        const j = await r.json().catch(() => null) as { rev?: unknown; unchanged?: unknown; sessions?: unknown } | null
        if (!j || typeof j.rev !== 'string') return
        if (j.unchanged === true && prev && j.rev === prev.rev) {
          set((s) => ({ byTarget: { ...s.byTarget, [t.key]: { ...prev, at: Date.now() } } }))
          return
        }
        set((s) => ({ byTarget: { ...s.byTarget, [t.key]: { rev: j.rev as string, sessions: sanitizeSessions(j.sessions), at: Date.now() } } }))
      } catch { /* 网络异常:保留旧值 */ } finally {
        inflight.delete(t.key)
      }
    }))
  },

  install() {
    installs++
    if (!teardown && typeof window !== 'undefined') {
      const tick = (): void => {
        void get().refresh()
      }
      const timer = window.setInterval(tick, ATTENTION_POLL_MS)
      const onVis = (): void => { if (typeof document !== 'undefined' && !document.hidden) void get().refresh() }
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
      // 连上时立即拉；已读只来自 ChatView 的可见消息回执。
      let prevConn = useApp.getState().connState
      const unsub = useApp.subscribe((s) => {
        if (s.connState === 'ok' && prevConn !== 'ok') void get().refresh()
        prevConn = s.connState
      })
      tick()
      teardown = () => {
        window.clearInterval(timer)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
        unsub()
      }
    }
    let done = false
    return () => {
      if (done) return
      done = true
      if (--installs > 0) return
      teardown?.()
      teardown = null
    }
  },
}))

/** 主动消息按消息签名通知；待批状态单独通知。awaiting 只来自收尾问句和 Muse 的后台待批;私聊跑到一半停在审批 / 提问上不在里面,由 waitingNotify 报。同一消息轮询不重复，新消息不会被旧的等待状态吞掉。 */
function notifyNewWaits(prev: Record<string, DmAttention>, next: Record<string, DmAttention>, previousSig: Record<string, string>, sig: Record<string, string>): void {
  const st = useApp.getState()
  for (const [id, d] of Object.entries(next)) {
    const newMessage = d.unread && sig[id] !== previousSig[id]
    const newWait = d.awaiting && !prev[id]?.awaiting
    if (!newMessage && !newWait) continue
    const x = st.sessions.find((s) => s.id === id)
    if (!x || !soloOf(st.configBySession[id] ?? x.agent_config)) continue
    // 桌面动态能力可用时:和在动态里点这段会话一样弹预览卡,当前在哪个 Space 都不切走;不可用(手机等)直接进 Tangu。
    const card = desktopActivityAvailable()
    const open = (): void => {
      if (card) void import('../views/activity/replyCard').then((m) => m.openReplyCard(id))
      else { setActiveSpace('tangu'); void import('../sessionNav').then((m) => m.openSession(id)) }
    }
    notifyApp({
      event: newWait ? 'dm.waiting' : 'dm.message', level: 'info', dedupeKey: `dm:${id}:${sig[id] || 'waiting'}`,
      urgent: newWait || undefined, // 它停着在等人:手机上不受节流
      title: x.title || '', text: st.tr(newWait ? 'ntf.dmWaiting' : 'ntf.dmMessage'),
      action: { label: st.tr('ntf.view'), reply: newMessage && card ? open : undefined, run: open },
      os: { id: `dm:${id}`, open: () => { void import('./attentionOpen').then((m) => m.openSessionFromApproval(id)) } },
    })
  }
}

/**
 * 纯函数:合并索引与本地派生 → 会话 id → { n, localOnly }(n = 等你处理的审批 + 询问数)。
 * 订阅着的会话(runningBySession 里有)以本地为准:事件流实时、比 20s 一轮的索引新 —— 本地说 0 就是 0(刚答掉)。
 * 其余用索引(多个目标的同一会话 id 相加;id 是 uuid,正常不会撞)。
 */
export function mergeAttention(
  index: Record<string, SessionAttention>,
  messagesBySession: Record<string, UiMessage[] | undefined>,
  runningBySession: Record<string, string>,
): Map<string, { n: number; localOnly: boolean }> {
  const out = new Map<string, { n: number; localOnly: boolean }>()
  for (const [sid, a] of Object.entries(index)) {
    if (runningBySession[sid]) continue
    const n = a.approvals + a.inquiries
    if (n > 0) out.set(sid, { n, localOnly: a.localOnly > 0 })
  }
  for (const sid of Object.keys(runningBySession)) {
    let n = 0
    let localOnly = false
    for (const m of messagesBySession[sid] || []) {
      for (const a of m.approvals || []) if (a.status === 'pending') { n++; if (a.localOnly) localOnly = true }
      for (const q of m.inquiries || []) if (q.status === 'pending') n++
    }
    if (n > 0) out.set(sid, { n, localOnly })
  }
  return out
}

/** byTarget → 按会话 id 汇总的索引(给 mergeAttention)。disabled 的目标不计。 */
export function attentionIndex(byTarget: Record<string, TargetAttention>): Record<string, SessionAttention> {
  const out: Record<string, SessionAttention> = {}
  for (const t of Object.values(byTarget)) {
    if (t.disabled) continue
    for (const a of t.sessions) {
      const cur = out[a.sessionId]
      out[a.sessionId] = cur
        ? { ...cur, approvals: cur.approvals + a.approvals, inquiries: cur.inquiries + a.inquiries, localOnly: cur.localOnly + a.localOnly, remote: cur.remote || a.remote }
        : { ...a }
    }
  }
  return out
}

/**
 * 订阅着的会话的本地待批签名(`sid:n:lo`,排序后拼接)。组件用它作 zustand 选择器:字符串相等就不重渲染 ——
 * 直接订阅 messagesBySession 会让整个侧栏每个 token 重绘一遍。
 */
export function localAttentionSignature(s: { messagesBySession: Record<string, UiMessage[] | undefined>; runningBySession: Record<string, string> }): string {
  const parts: string[] = []
  for (const sid of Object.keys(s.runningBySession)) {
    let n = 0
    let lo = false
    for (const m of s.messagesBySession[sid] || []) {
      if (m.approvals) for (const a of m.approvals) if (a.status === 'pending') { n++; if (a.localOnly) lo = true }
      if (m.inquiries) for (const q of m.inquiries) if (q.status === 'pending') n++
    }
    parts.push(`${sid}:${n}:${lo ? 1 : 0}`)
  }
  return parts.sort().join('|')
}

// 同一次通知里，侧栏、会话和概览读到同一份快照。下一次通知须重新核对待批状态。
const signatures = new WeakMap<Parameters<typeof localAttentionSignature>[0], string>()
function signature(state: Parameters<typeof localAttentionSignature>[0]): string {
  const previous = signatures.get(state)
  if (previous !== undefined) return previous
  const value = localAttentionSignature(state)
  signatures.set(state, value)
  return value
}

/** 会话列表用:会话 id → { n, localOnly }(索引 × 本地派生,见 mergeAttention)。只在计数真变了时才给新 Map。 */
export function useSessionAttention(enabled = true): Map<string, { n: number; localOnly: boolean }> {
  const byTarget = useAttention((s) => enabled ? s.byTarget : null)
  const sig = useApp((s) => enabled ? signature(s) : '')
  return useMemo(() => {
    if (!byTarget) return new Map()
    const st = useApp.getState()
    return mergeAttention(attentionIndex(byTarget), st.messagesBySession, st.runningBySession)
    // sig 是本地那半的变化信号(读的是 getState 的现值)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byTarget, sig])
}

/** @internal 测试用 */
export function __resetAttentionForTests(): void {
  teardown?.()
  teardown = null
  installs = 0
  inflight.clear()
  dmDisabled = false
  dmLoaded = false
  lastDmSig = {}
  listTried.clear()
  reading.clear()
  acknowledged.clear()
  readAttemptAt.clear()
  useAttention.setState({ byTarget: {}, dm: {} })
}

const soloOf = (c: { soloAgentSlug?: string; soloEngineId?: string } | null | undefined): boolean => !!(c?.soloAgentSlug || c?.soloEngineId)

/**
 * 私聊(Agent / 引擎的单人会话)→ 行尾状态:run 待批 / Muse 后台待批 / 它问了一句 = 等你;在跑;Muse 主动发来没看 / run 跑完没看 = 有新消息。
 * 侧栏 Agent 轨道行与 Tangu Space 角标共用这一份(方案 B:角标数 = 有新消息或在等你的私聊个数)。
 * 后台任务(dmTasks)的等你 / 在跑并到父私聊上:它们不在左栏露面,私聊行得替它们说。做完没看的不并:引擎会在私聊里发一条消息,
 * 私聊自己就是未读;并进来的话点开私聊也清不掉。
 * enabled=false 时选择器直接回空串,不为每颗 Space 按钮扫一遍会话。
 */
export function useSoloStatus(enabled = true): Map<string, RowStatus> {
  const dm = useAttention((s) => enabled ? s.dm : null)
  const attention = useSessionAttention(enabled)
  const sig = useApp((s) => {
    if (!enabled) return ''
    const parts: string[] = []
    const tasks = dmTaskParents(s.sessions, s.configBySession)
    for (const x of s.sessions) {
      const dmId = tasks.get(x.id)
      if (dmId) { parts.push(`${dmId}>${x.id}:${x.busy ? 1 : 0}${x.awaiting_user ? 1 : 0}${s.runningBySession[x.id] ? 1 : 0}`); continue }
      if (!soloOf(s.configBySession[x.id] ?? x.agent_config)) continue
      parts.push(`${x.id}:${x.busy ? 1 : 0}${x.awaiting_user ? 1 : 0}${s.unread.has(x.id) ? 1 : 0}${s.runningBySession[x.id] ? 1 : 0}`)
    }
    return parts.join('|')
  })
  return useMemo(() => {
    const out = new Map<string, RowStatus>()
    if (!sig || !dm) return out
    const st = useApp.getState()
    const tasks = dmTaskParents(st.sessions, st.configBySession)
    const fromTasks = new Map<string, RowStatus>()
    for (const x of st.sessions) {
      const dmId = tasks.get(x.id)
      if (dmId) fromTasks.set(dmId, mergeStatus([fromTasks.get(dmId) ?? '', rowStatus(x, !!attention.get(x.id), !!st.runningBySession[x.id], false)]))
    }
    for (const x of st.sessions) {
      if (tasks.has(x.id) || !soloOf(st.configBySession[x.id] ?? x.agent_config)) continue
      const d = dm[x.id]
      const v = rowStatus({ busy: x.busy, awaiting_user: x.awaiting_user || d?.awaiting }, !!attention.get(x.id), !!st.runningBySession[x.id], st.unread.has(x.id) || !!d?.unread)
      const merged = mergeStatus([v, fromTasks.get(x.id) ?? ''])
      if (merged) out.set(x.id, merged)
    }
    return out
  }, [sig, dm, attention])
}

/** Tangu 角标:有新消息或在等你的私聊个数;有一条在等你就用警示色。 */
export function soloBadge(status: Map<string, RowStatus>): { n: number; wait: boolean } {
  let n = 0
  let wait = false
  for (const v of status.values()) {
    if (v === 'wait') { n++; wait = true } else if (v === 'done') n++
  }
  return { n, wait }
}
