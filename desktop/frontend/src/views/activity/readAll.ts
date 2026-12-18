/** 「全部已读」与浮层批量操作的写集合。纯函数:算出要动哪几封信 / 哪几场私聊 / 哪几条讨论,撤销按同一份集合原样退回。
 *  边界(12-18 用户定):只作用于收件人「我」;待处理请求(审批 / 询问,铃铛上的数字)一律不碰;
 *  讨论只在数据源实现了 FeedSource.mark 时纳入,只写已加载的「我」的互动(本机,不跨设备);Agent 信箱是人看信不改回执,不碰。 */
import { create } from 'zustand'
import { discussions, markFeed, type FeedSource, type Interaction } from '../../stores/activitySource'
import { useAttention } from '../../stores/attentionStore'
import { useApp } from '../../stores/appStore'
import { useInbox } from '../../stores/inboxStore'
import { listInbox } from '../../services/backendService'
import { homeTarget } from '../../services/engine/targets'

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
  /** 本机「我」已加载的讨论互动;数据源不能写回执、快照不完整、或正在看别人的收件箱时传 null。 */
  feed?: { source: FeedSource; uid: string; events: readonly Interaction[] } | null
}

/** 私聊能不能代标已读:有未读点,且不是在等你做决定(待批 / 等你回话)。 */
export function chatReadable(id: string, input: Pick<ReadAllInput, 'sessions' | 'chats' | 'dm' | 'done' | 'waits'>): boolean {
  if (!input.chats.has(id) || input.waits.get(id)?.n) return false
  const d = input.dm[id]
  if (d?.awaiting || input.sessions.find(s => s.id === id)?.awaiting_user) return false
  return !!d?.unread || input.done.has(id)
}

/** 计划里记下写给谁、经哪个数据源:点下去之后源换了(插件重连)就不写,不按当时最新的源去找。 */
function feedTarget(feed: ReadAllInput['feed']) {
  return { feedUid: feed?.uid ?? null, feedSource: feed?.source ?? null }
}

export function planReadAll(input: ReadAllInput) {
  // 逐封写、记下 id:撤销按同一份 id 原样退回(服务端整批 read-all 会动到没记下的信,撤销对不上)。
  // 列表一页装不下全部未读时(more),再按「未读」拉一遍补齐 id,照样逐封写。
  const letters = input.mail.filter(m => !m.read_at && !m.archived_at).map(m => m.id)
  const chats = input.sessions.map(s => s.id).filter(id => chatReadable(id, input))
  // 讨论只写已加载的未读(含静音线程,同小洛书自己的「全部已读」);不像信件那样补拉没加载的。
  const ids = input.feed ? [...new Set(input.feed.events.filter(e => e.unread).map(e => e.id))] : []
  return { letters, chats, more: input.unreadCount > letters.length, discussions: ids, ...feedTarget(ids.length ? input.feed : null) }
}

export type BulkAction = 'read' | 'unread' | 'archive'
/** 选中行的 key → 各动作真正落到哪些对象上。Agent 来信、待处理请求没有可写的回执,不参与;
 *  讨论行(thread: / follow:)展开成这一组已加载的互动:已读 = 其中未读的,未读 = 其中已读的,归档不适用。 */
export function planBulk(keys: readonly string[], action: BulkAction, input: Pick<ReadAllInput, 'mail' | 'sessions' | 'chats' | 'dm' | 'done' | 'waits' | 'feed'>) {
  const letters: string[] = []
  const chats: string[] = []
  const threads = input.feed && action !== 'archive' ? discussions([...input.feed.events]) : null
  const picked = new Set<string>()
  for (const key of keys) {
    const group = threads?.get(key)
    if (group) {
      for (const e of group) if (e.unread === (action === 'read')) picked.add(e.id)
      continue
    }
    if (key.startsWith('mail:')) {
      const m = input.mail.find(x => x.id === key.slice(5))
      if (!m) continue
      if (action === 'archive' ? !m.archived_at : action === 'read' ? !m.read_at : !!m.read_at) letters.push(m.id)
    } else if (key.startsWith('session:') && action === 'read' && chatReadable(key.slice(8), input)) chats.push(key.slice(8))
  }
  return { letters, chats, discussions: [...picked], ...feedTarget(picked.size ? input.feed : null) }
}

/** 撤销窗口内被当作已读的私聊:列表与铃铛都按已读画,5 秒后才真写回引擎(私聊没有「标为未读」接口,只能先压着)。 */
export const useReadHold = create(() => ({ chats: [] as string[], undo: 0 }))
export const UNDO_MS = 5000

/** 账号 / 收件通道换了就 +1:之前排着的回执一律作废,await 回来也要再核一次。 */
let epoch = 0

/** 点下去那一刻这场私聊读到哪条(同 chatReadReceipt:有主动未读就得是那条主动消息)。没拉过历史先拉(不清本端未读)。
 *  回执只到这条为止:引擎按它的时间戳记水位,之后才到的消息 / 新的「等你」不会被一起读掉。 */
async function watermark(id: string, at: number) {
  if (!useApp.getState().messagesBySession[id]?.length) await useApp.getState().loadSessionHistory(id, { preserveUnread: true })
  if (at !== epoch) return null
  const dm = useAttention.getState().dm[id]
  return [...(useApp.getState().messagesBySession[id] || [])].reverse()
    .find(m => m.role === 'assistant' && m.status !== 'streaming' && (!dm?.unread || m.origin?.startsWith('proactive')))?.id ?? null
}

/** 写回执前再核一次:期间变成待处理 / 等你回话的不碰。 */
function stillReadable(id: string) {
  const app = useApp.getState()
  const dm = useAttention.getState().dm[id]
  if (dm?.awaiting || app.sessions.find(s => s.id === id)?.awaiting_user) return false
  return !Object.values(useAttention.getState().byTarget).some(t => t.sessions.some(s => s.sessionId === id))
}

async function commit(id: string, message: string | null, at: number) {
  if (at !== epoch || !stillReadable(id)) return
  // 清本端「做完没看」:同打开会话(历史已拉过时这里只清标记,不重拉)
  if (useApp.getState().unread.has(id)) await useApp.getState().loadSessionHistory(id)
  if (at !== epoch || !stillReadable(id)) return
  if (message) useAttention.getState().markRead(id, message)
}

/** 浮层批量「已读」:当场定水位并写。 */
export async function readChatsNow(ids: readonly string[]) {
  const at = epoch
  await Promise.all(ids.map(async id => commit(id, await watermark(id, at), at)))
}

type FeedWrite = { source: FeedSource; uid: string; written: Promise<string[] | null> }
let pending: { letters: string[]; chats: Promise<[string, string | null][]>; feed: FeedWrite | null; timer: ReturnType<typeof setTimeout>; at: number; undone: { value: boolean } } | null = null
type FeedPlan = { discussions: string[]; feedUid: string | null; feedSource: FeedSource | null }

/** 讨论回执当场写(同信件):撤销按这次真正改动的那批 id 退回。 */
function writeFeed(plan: FeedPlan, read: boolean): FeedWrite | null {
  if (!plan.feedUid || !plan.feedSource || !plan.discussions.length) return null
  return { source: plan.feedSource, uid: plan.feedUid, written: markFeed(plan.feedSource, plan.feedUid, plan.discussions, read) }
}

/** 浮层批量:讨论的已读 / 未读。 */
export function markDiscussionsNow(plan: FeedPlan, read: boolean) {
  return writeFeed(plan, read)?.written ?? Promise.resolve(null)
}

function flush() {
  if (!pending) return
  const { chats, timer, at } = pending
  clearTimeout(timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
  void chats.then(marks => Promise.all(marks.map(([id, message]) => commit(id, message, at)))).catch(() => {})
}

/** 全部已读:信件与讨论马上写(撤销按同一份 id 退回);私聊在点下去时定好水位,压 5 秒再写,撤销 = 不写。 */
export function readAll(plan: ReturnType<typeof planReadAll>) {
  flush()
  if (!plan.chats.length && !plan.letters.length && !plan.more && !plan.discussions.length) return
  const at = epoch
  const inbox = useInbox.getState()
  const letters = [...plan.letters]
  const undone = { value: false }
  for (const id of letters) inbox.markRead(id, true)
  const chats = Promise.all(plan.chats.map(async id => [id, await watermark(id, at).catch(() => null)] as [string, string | null]))
  const feed = writeFeed(plan, true)
  pending = { letters, chats, feed, timer: setTimeout(flush, UNDO_MS), at, undone }
  if (plan.more) void listInbox(homeTarget(), 'unread').then(rows => {
    if (at !== epoch || undone.value) return
    for (const m of rows) if (!m.read_at && !m.archived_at && !letters.includes(m.id)) {
      letters.push(m.id)
      useInbox.getState().markRead(m.id, true)
    }
  }).catch(() => {})
  useReadHold.setState({ chats: plan.chats, undo: Date.now() })
}

export function undoReadAll() {
  if (!pending) return
  const { letters, feed, timer, at, undone } = pending
  undone.value = true
  clearTimeout(timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
  if (at !== epoch) return
  const inbox = useInbox.getState()
  for (const id of letters) inbox.markRead(id, false)
  // 当场排进写队列(排在原写后面,也排在之后点的批量前面);轮到时取原写真正加上的那批,
  // 原写没成(身份变了 / 失败)、期间切了账号或换了收件通道就不退。
  if (feed) void markFeed(feed.source, feed.uid, async () => {
    const added = await feed.written
    return at === epoch ? added : null
  }, false)
}

/** 切账号 / 换收件通道:压着的私聊回执作废,在途的 await 回来也不再写(不能写到下一个账号去)。 */
export function dropReadAll() {
  epoch++
  if (pending) clearTimeout(pending.timer)
  pending = null
  useReadHold.setState({ chats: [], undo: 0 })
}
