/** Read receipts belong to rendered chat surfaces, never the global sidebar selection. */
import { isDmTaskRow } from '../../../../../tangu-agent/src/contracts/dmTasks'
import { useAttention } from '../../stores/attentionStore'
import { useApp } from '../../stores/appStore'

export function messageIsVisible(element: HTMLElement, viewport: HTMLElement): boolean {
  const doc = element.ownerDocument
  if (doc.hidden || !doc.hasFocus() || !element.isConnected) return false
  const r = element.getBoundingClientRect()
  const v = viewport.getBoundingClientRect()
  const left = Math.max(r.left, v.left, 0), right = Math.min(r.right, v.right, doc.documentElement.clientWidth)
  const top = Math.max(r.top, v.top, 0), bottom = Math.min(r.bottom, v.bottom, doc.documentElement.clientHeight)
  if (right <= left || bottom - top < Math.min(24, r.height) || r.height <= 0) return false
  // Hit testing also excludes hidden Space/tab panels and overlays (including the composer).
  const hit = doc.elementFromPoint((left + right) / 2, (top + bottom) / 2)
  return !!hit && element.contains(hit)
}

export function trackChatReadReceipt(viewport: HTMLElement, sessionId: string): () => void {
  let stopped = false
  const check = (): void => {
    if (stopped) return
    const app = useApp.getState()
    const sessions = new Set([sessionId, ...Array.from(viewport.querySelectorAll<HTMLElement>('[data-read-session-id]')).map((el) => el.dataset.readSessionId!).filter(Boolean)])
    for (const id of sessions) {
      const dm = useAttention.getState().dm[id]
      const session = app.sessions.find(s => s.id === id)
      const config = app.configBySession[id] ?? session?.agent_config
      const failed = session?.last_failure && app.unread.has(id) && !session.busy && !app.runningBySession[id]
        && !config?.soloAgentSlug && !config?.soloEngineId && !isDmTaskRow(session)
      if (!failed && !dm?.unread && !session?.awaiting_user) continue
      const visible = (messageId: string) => Array.from(viewport.querySelectorAll<HTMLElement>('[id^="tocmsg-"]'))
        .some(el => el.id === `tocmsg-${messageId}` && messageIsVisible(el, viewport))
      const messages = app.messagesBySession[id] || []
      const last = messages.at(-1)
      // 只认失败那一行:历史还没追上时末条是上一轮的回答,看见它不算看过这次失败
      if (failed && last?.status === 'error' && visible(last.id)) app.clearUnread([id])
      if (!dm?.unread && !session?.awaiting_user) continue
      // Unread proactive messages require seeing the proactive message itself. An ordinary
      // reply with an equal/later timestamp cannot acknowledge an unseen proactive message.
      // Canvas cards/readers carry their own session, independent of the global selection.
      const question = !dm?.unread && session?.last_question
      const message = question ? messages.find(m => m.id === question.id && m.role === 'assistant')
        : [...messages].reverse().find(m => m.role === 'assistant' && (!dm?.unread || m.origin?.startsWith('proactive')))
      if (!message || message.status === 'streaming') continue
      if (visible(message.id)) useAttention.getState().markRead(id, message.id)
    }
  }
  const timer = setInterval(check, 750)
  viewport.addEventListener('scroll', check, { passive: true })
  const win = viewport.ownerDocument.defaultView
  win?.addEventListener('focus', check)
  return () => {
    stopped = true
    clearInterval(timer)
    viewport.removeEventListener('scroll', check)
    win?.removeEventListener('focus', check)
  }
}
