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
import { onScreen, openReplyCard } from '../views/activity/replyCard'
import { useApp } from './appStore'
import { openSessionFromApproval } from './attentionOpen'
import { liveWaits } from './attentionStore'
import { notifyApp, useNotifications, windowInFront, withdrawOsNotice } from './notificationStore'

export const WAIT_MS = 1500
export const CARD_MS = 8000

export interface WaitingNotifyDeps {
  /** 判断和取名要用会话列表;列表里没有这一条时先刷一次。 */
  ready(sessionId: string): Promise<void> | null
  /** 窗口在前台且这条会话正露在屏上。 */
  looking(sessionId: string): boolean
  /** 弹卡并发系统通知;卡没弹(这一档关着)回 false。gone:卡离开屏幕时调。 */
  show(sessionId: string, items: WaitingPrompt[], gone: () => void): boolean
  /** 原地改卡上的字。 */
  update(sessionId: string, items: WaitingPrompt[]): void
  /** 收走卡和系统通知。 */
  withdraw(sessionId: string): void
}

interface Item { prompt: WaitingPrompt; at: number; told: boolean }
interface Session { items: Map<string, Item>; timer: ReturnType<typeof setTimeout> | null; card: boolean }

export function createWaitingNotify(d: WaitingNotifyDeps): { change(c: WaitingPromptChange): void } {
  const sessions = new Map<string, Session>()
  const prompts = (s: Session): WaitingPrompt[] => [...s.items.values()].map((i) => i.prompt)

  const arm = (sid: string, s: Session): void => {
    if (s.timer) return
    const due = [...s.items.values()].filter((i) => !i.told).map((i) => i.at + WAIT_MS)
    if (due.length) s.timer = setTimeout(() => { void fire(sid, s) }, Math.max(0, Math.min(...due) - Date.now()))
  }
  const fire = async (sid: string, s: Session): Promise<void> => {
    const loading = d.ready(sid)
    if (loading) await loading.catch(() => {}) // timer 还占着:期间来的条目不会另起一个
    s.timer = null
    if (sessions.get(sid) !== s) return // 等的时候都撤下了
    const now = Date.now()
    if ([...s.items.values()].some((i) => !i.told && now - i.at >= WAIT_MS)) {
      for (const i of s.items.values()) i.told = true // 没满时长的也数进这张卡里了
      if (s.card) d.update(sid, prompts(s))
      else if (!d.looking(sid)) s.card = d.show(sid, prompts(s), () => { s.card = false })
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
        s.items.set(id, { prompt: c.item, at: Date.now(), told: c.known === true })
        arm(sessionId, s)
        return
      }
      for (const [sid, s] of sessions) {
        const gone = s.items.get(c.id)
        if (!gone) continue
        s.items.delete(c.id)
        const told = [...s.items.values()].some((i) => i.told)
        if (!s.items.size) {
          sessions.delete(sid)
          if (s.timer) clearTimeout(s.timer)
        }
        if (!told) d.withdraw(sid) // 剩下的还没满时长:旧提醒先收走,到点再说它们
        else if (s.card && gone.told) d.update(sid, prompts(s))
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
    ready: (sid) => (listed(sid) ? null : useApp.getState().refreshSessions(useApp.getState().cfg).then(() => {})),
    looking: (sid) => windowInFront() && onScreen(sid),
    show: (sid, items, gone) => {
      const { event, title, text } = describe(sid, items)
      // 不在会话列表里的(Agent 之间的讨论)打不开:只说一声,不给「查看」
      const canOpen = listed(sid)
      liveWaits.add(sid)
      const id = notifyApp({
        event, level: 'info', title, text, durationMs: CARD_MS, dedupeKey: noticeKey(sid),
        action: canOpen ? { label: tr('ntf.view'), run: () => {
          if (useApp.getState().sessions.some((x) => x.id === sid)) openReplyCard(sid)
          else void openSessionFromApproval(sid)
        } } : undefined,
        os: { id: noticeKey(sid), open: () => { dismissCard(sid); if (canOpen) void openSessionFromApproval(sid) } },
        onClose: () => { cards.delete(sid); gone() },
      })
      if (id) cards.set(sid, id)
      return !!id
    },
    // settle:换字不算重复(不出 ×N),也不重发系统通知
    update: (sid, items) => { notifyApp({ ...describe(sid, items), level: 'info', durationMs: CARD_MS, dedupeKey: noticeKey(sid), settle: true }) },
    withdraw: (sid) => { liveWaits.delete(sid); dismissCard(sid); withdrawOsNotice(noticeKey(sid)) },
  })
  // 先订阅再拉底数:窗口重载前就在等的只记数
  bridge.onWaitingPrompt((c) => core.change(c))
  void bridge.waitingPrompts?.().then((list) => { for (const item of list) core.change({ type: 'added', item, known: true }) }).catch(() => {})
}
