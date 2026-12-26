/**
 * 「任务在等你」:本机任务停在审批、计划或提问上时提醒一次(桌面主窗装,见 notificationWiring)。
 *   - 条目来自主进程的待批流(shared/waitingPrompt.ts);手机发起的任务另由主进程弹通知,不经这里。
 *   - 停下 WAIT_MS 后还在等才提醒;那一刻窗口在前台、会话正露在屏上就不提醒。每个条目只提醒一次。
 *   - 每条会话一张卡、一条系统通知。卡还在时又来一项,原地改成「有 N 项在等你」,不重发系统通知。
 *   - 卡到点自己收,系统通知留着;条目都撤下(批了、答了、别处答了、任务停了)时两样一起收走。
 *   - 私聊(含它的后台任务)归 dm.waiting 那一档,其余归 agent.waiting。
 */
import type { WaitingPrompt, WaitingPromptChange } from '../../../shared/waitingPrompt'
import { dmTaskParents } from '../../../../tangu-agent/src/contracts/dmTasks'
import { ENGINE_UNTITLED_SESSION, soloSessionTitle } from '../sessionTitle'
import { onScreen } from '../views/activity/replyCard'
import { useApp } from './appStore'
import { openSessionFromApproval, viewSession } from './attentionOpen'
import { notifyApp, useNotifications, windowInFront, withdrawOsNotice } from './notificationStore'

export const WAIT_MS = 1500
export const CARD_MS = 8000
/** 会话不在列表里时最多等列表刷这么久。 */
const LOAD_MS = 5000

export interface WaitingNotifyDeps {
  /** 取名和分档要用会话列表:列表里没有这一条时先刷一次。必须有时限。 */
  ready(sessionId: string): Promise<void>
  /** 用户正用着的窗口里露着这条会话。 */
  looking(sessionId: string): Promise<boolean>
  /** 弹卡并发系统通知;卡没弹(这一档关着)回 false。gone:卡离开屏幕时调。 */
  show(sessionId: string, items: WaitingPrompt[], gone: () => void): boolean
  /** 原地改卡上的字。 */
  update(sessionId: string, items: WaitingPrompt[]): void
  /** 收走卡和系统通知。 */
  withdraw(sessionId: string): void
}

/** new = 还没到点;quiet = 不为它提醒(启动时早就在等,或到点时正看着),只算进件数;told = 为它提醒过。 */
interface Item { prompt: WaitingPrompt; at: number; state: 'new' | 'quiet' | 'told' }
interface Session { items: Map<string, Item>; timer: ReturnType<typeof setTimeout> | null; card: boolean }

export function createWaitingNotify(d: WaitingNotifyDeps): { change(c: WaitingPromptChange): void } {
  const sessions = new Map<string, Session>()
  const counted = (s: Session): WaitingPrompt[] => [...s.items.values()].filter((i) => i.state !== 'new').map((i) => i.prompt)

  const arm = (sid: string, s: Session): void => {
    if (s.timer) return
    const due = [...s.items.values()].filter((i) => i.state === 'new').map((i) => i.at + WAIT_MS)
    if (due.length) s.timer = setTimeout(() => { void fire(sid, s) }, Math.max(0, Math.min(...due) - Date.now()))
  }
  const fire = async (sid: string, s: Session): Promise<void> => {
    // 等的时候 timer 还占着:期间来的条目不会另起一个
    await d.ready(sid)
    const looking = await d.looking(sid)
    s.timer = null
    if (sessions.get(sid) !== s) return // 等的时候都撤下了
    const now = Date.now()
    const ripe = [...s.items.values()].filter((i) => i.state === 'new' && now - i.at >= WAIT_MS)
    if (ripe.length) {
      const tell = s.card || !looking
      for (const i of ripe) i.state = tell ? 'told' : 'quiet'
      if (s.card) d.update(sid, counted(s))
      else if (tell) s.card = d.show(sid, counted(s), () => { s.card = false })
    }
    arm(sid, s)
  }

  return {
    change(c) {
      if (c.type === 'added') {
        const { id, sessionId } = c.item
        let s = sessions.get(sessionId)
        if (!s) sessions.set(sessionId, (s = { items: new Map(), timer: null, card: false }))
        if (s.items.has(id)) return
        s.items.set(id, { prompt: c.item, at: Date.now(), state: c.known ? 'quiet' : 'new' })
        arm(sessionId, s)
        return
      }
      for (const [sid, s] of sessions) {
        const gone = s.items.get(c.id)
        if (!gone) continue
        s.items.delete(c.id)
        if (!s.items.size) {
          sessions.delete(sid)
          if (s.timer) clearTimeout(s.timer)
        }
        // 提醒过的都撤下了就收走,哪怕还剩不为它提醒的;剩下没到点的,到点再说
        if (![...s.items.values()].some((i) => i.state === 'told')) d.withdraw(sid)
        else if (s.card && gone.state !== 'new') d.update(sid, counted(s))
        return
      }
    },
  }
}

const tr = (k: string, vars?: Record<string, string | number>): string => useApp.getState().tr(k, vars)
const noticeKey = (sid: string): string => `wait:${sid}`
const listed = (sid: string): boolean => {
  const s = useApp.getState()
  return s.sessions.some((x) => x.id === sid) || s.archivedSessions.some((x) => x.id === sid)
}

function waitText(items: WaitingPrompt[]): string {
  if (items.length > 1) return tr('ntf.waitMany', { n: items.length })
  return tr(items[0].kind === 'inquiry' ? 'ntf.waitAnswer' : 'ntf.waitApproval')
}

function describe(sid: string, items: WaitingPrompt[]): { event: string; title: string; text: string } {
  const st = useApp.getState()
  const x = st.sessions.find((s) => s.id === sid) || st.archivedSessions.find((s) => s.id === sid)
  const cfg = x && (st.configBySession[sid] ?? x.agent_config)
  const raw = (x?.title || items[0].sessionTitle || '').trim()
  const agent = cfg?.soloAgentSlug ? st.agentDefs.find((a) => a.slug === cfg.soloAgentSlug) : undefined
  const dm = !!(cfg?.soloAgentSlug || cfg?.soloEngineId) || dmTaskParents(st.sessions, st.configBySession).has(sid)
  return {
    event: dm ? 'dm.waiting' : 'agent.waiting',
    title: agent ? soloSessionTitle(raw, agent, tr) : !raw || raw === ENGINE_UNTITLED_SESSION ? tr('ntf.untitledSession') : raw,
    text: waitText(items),
  }
}

let installed = false
export function installWaitingNotify(): void {
  const bridge = window.tangu
  if (installed || !bridge?.onWaitingPrompt) return
  installed = true
  const cards = new Map<string, string>()
  const dismissCard = (sid: string): void => {
    const id = cards.get(sid)
    if (id) useNotifications.getState().dismiss(id)
  }
  const core = createWaitingNotify({
    ready: async (sid) => {
      if (listed(sid)) return
      const st = useApp.getState()
      await Promise.race([st.refreshSessions(st.cfg).catch(() => {}), new Promise((r) => setTimeout(r, LOAD_MS))])
    },
    looking: async (sid) => (windowInFront() ? onScreen(sid) : !!(await bridge.sessionInFocus?.(sid).catch(() => false))),
    show: (sid, items, gone) => {
      const { event, title, text } = describe(sid, items)
      const id = notifyApp({
        event, level: 'info', title, text, durationMs: CARD_MS, dedupeKey: noticeKey(sid),
        // 不在会话列表里的(Agent 之间的讨论)打不开:只说一声,不给「查看」
        action: listed(sid) ? { label: tr('ntf.view'), run: () => { void viewSession(sid) } } : undefined,
        os: { id: noticeKey(sid), open: () => { dismissCard(sid); void openSessionFromApproval(sid) } },
        onClose: () => { cards.delete(sid); gone() },
      })
      if (id) cards.set(sid, id)
      return !!id
    },
    // settle:换字不算重复(不出 ×N),也不重发系统通知
    update: (sid, items) => { notifyApp({ ...describe(sid, items), level: 'info', durationMs: CARD_MS, dedupeKey: noticeKey(sid), settle: true }) },
    withdraw: (sid) => { dismissCard(sid); withdrawOsNotice(noticeKey(sid)) },
  })
  // 先订阅再拉底数:窗口重载前就在等的只记数
  const gone = new Set<string>() // 底数回来之前就撤下的
  let listing = true
  bridge.onWaitingPrompt((c) => {
    if (listing && c.type === 'removed') gone.add(c.id)
    core.change(c)
  })
  void bridge.waitingPrompts?.()
    .then((list) => { for (const item of list) if (!gone.has(item.id)) core.change({ type: 'added', item, known: true }) })
    .catch(() => {})
    .finally(() => { listing = false; gone.clear() })
}
