/** 「全部已读」与浮层批量操作的写集合。纯函数:算出要动哪几封信 / 哪几场私聊,撤销按同一份集合原样退回。
 *  边界(12-18 用户定):只作用于收件人「我」;待处理请求(审批 / 询问,铃铛上的数字)一律不碰;
 *  讨论 feed 与 Agent 信箱没有给人用的回执接口(activitySource / /agent/activity/mail),这里也不碰。 */
import { create } from 'zustand'
import { useAttention } from '../../stores/attentionStore'
import { useApp } from '../../stores/appStore'
import { useInbox } from '../../stores/inboxStore'

export interface ReadAllInput {
  mail: readonly { id: string; read_at: string | null; archived_at: string | null }[]
  unreadCount: number
  sessions: readonly { id: string; awaiting_user?: boolean }[]
  /** 能在小窗里私聊的会话(solo Agent / 引擎)。 */
  chats: ReadonlySet<string>
  dm: Readonly<Record<string, { unread: boolean; awaiting: boolean }>>
  /** 本端「做完没看」(appStore.unread)。 */
  done: ReadonlySet<string>
  waits: ReadonlyMap<string, { n: number }>
}

/** 私聊能不能代标已读:有未读点,且不是在等你做决定(待批 / 等你回话)。 */
export function chatReadable(id: string, input: Pick<ReadAllInput, 'sessions' | 'chats' | 'dm' | 'done' | 'waits'>): boolean {
  if (!input.chats.has(id) || input.waits.get(id)?.n) return false
  const d = input.dm[id]
  if (d?.awaiting || input.sessions.find(s => s.id === id)?.awaiting_user) return false
  return !!d?.unread || input.done.has(id)
}

export function planReadAll(input: ReadAllInput) {
  const letters = input.mail.filter(m => !m.read_at && !m.archived_at).map(m => m.id)
  const chats = input.sessions.map(s => s.id).filter(id => chatReadable(id, input))
  // 手上的列表没装下全部未读(超出第一页)时只能走服务端整批;撤销照样只退回手上这份。
  return { letters, chats, serverWide: input.unreadCount > letters.length }
}

export type BulkAction = 'read' | 'unread' | 'archive'
/** 选中行的 key → 各动作真正落到哪些对象上。讨论、Agent 来信、待处理请求没有可写的回执,不参与。 */
export function planBulk(keys: readonly string[], action: BulkAction, input: Pick<ReadAllInput, 'mail' | 'sessions' | 'chats' | 'dm' | 'done' | 'waits'>) {
  const letters: string[] = []
  const chats: string[] = []
  for (const key of keys) {
    if (key.startsWith('mail:')) {
      const m = input.mail.find(x => x.id === key.slice(5))
      if (!m) continue
      if (action === 'archive' ? !m.archived_at : action === 'read' ? !m.read_at : !!m.read_at) letters.push(m.id)
    } else if (key.startsWith('session:') && action === 'read' && chatReadable(key.slice(8), input)) chats.push(key.slice(8))
  }
  return { letters, chats }
}

/** 撤销窗口内被当作已读的私聊:列表与铃铛都按已读画,5 秒后才真写回引擎(私聊没有「标为未读」接口,只能先压着)。 */
export const useReadHold = create(() => ({ chats: [] as string[], undo: 0 }))
export const UNDO_MS = 5000

/** 真正告诉引擎这场私聊读过了:要一条已渲染的消息 id(同 chatReadReceipt),没拉过历史就先拉。
 *  loadSessionHistory 顺带清本端「做完没看」,同打开会话。 */
export async function commitChatRead(id: string) {
  const app = useApp.getState()
  if (!app.messagesBySession[id]?.length || app.unread.has(id)) await app.loadSessionHistory(id)
  const dm = useAttention.getState().dm[id]
  const message = [...(useApp.getState().messagesBySession[id] || [])].reverse()
    .find(m => m.role === 'assistant' && m.status !== 'streaming' && (!dm?.unread || m.origin?.startsWith('proactive')))
  if (message) useAttention.getState().markRead(id, message.id)
}

let pending: { letters: string[]; chats: string[]; timer: number } | null = null

function flush() {
  if (!pending) return
  const { chats, timer } = pending
  window.clearTimeout(timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
  for (const id of chats) void commitChatRead(id).catch(() => {})
}

/** 全部已读:信件马上写(可按同一份 id 退回);私聊压 5 秒,撤销 = 不写。 */
export function readAll(plan: ReturnType<typeof planReadAll>) {
  flush()
  const inbox = useInbox.getState()
  if (plan.serverWide) inbox.readAll()
  else for (const id of plan.letters) inbox.markRead(id, true)
  if (!plan.chats.length && !plan.letters.length && !plan.serverWide) return
  pending = { letters: plan.letters, chats: plan.chats, timer: window.setTimeout(flush, UNDO_MS) }
  useReadHold.setState({ chats: plan.chats, undo: Date.now() })
}

export function undoReadAll() {
  if (!pending) return
  const { letters, timer } = pending
  window.clearTimeout(timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
  const inbox = useInbox.getState()
  for (const id of letters) inbox.markRead(id, false)
}

/** 切账号 / 换收件通道:压着的私聊回执作废(不能写到下一个账号去)。 */
export function dropReadAll() {
  if (pending) window.clearTimeout(pending.timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
}
