import { create } from 'zustand'

// Scope is always the current desktop account and local engine. A source owns
// its identities, receipts and navigation. The projection writes receipts only
// through the source's optional mark(), for the local human's loaded events.
export interface Interaction {
  id: string
  author: string
  at: string
  target: string
  muted?: boolean
  reasons?: string[]
  kind: 'mention' | 'discussion' | 'comment' | 'reply' | 'liked' | 'following'
  unread: boolean
  excerpt?: string
}
export interface Recipient {
  key: string
  uid: string
  events: Interaction[] | null
}
interface Snapshot { version: string; recipients: Recipient[]; incomplete: boolean }
export interface FeedSource {
  read(version?: string): Promise<Snapshot | { version: string }>
  open(uid: string, eventId: string): Promise<boolean>
  /** 可选:把 uid(只认本机的「我」)的这几条互动标为已读 / 未读,只动给出的 id。
   *  返回这次真正改动的 id(撤销只退它们);null = 身份已变,什么都没写。没实现的源不参与「全部已读」与批量。 */
  mark?(uid: string, eventIds: string[], read: boolean): Promise<string[] | null>
}
interface Projection { source: FeedSource | null; data: Snapshot | null; failed: boolean }
export const useFeed = create<Projection>(() => ({ source: null, data: null, failed: false }))

// Delivery identity includes the recipient. Identical excerpts or thread IDs
// never suppress distinct replies. An unread reason survives a duplicate.
export function distinctEvents(events: Interaction[]) {
  const unique = new Map<string, Interaction>()
  for (const e of events) if (!unique.has(e.id) || e.unread) unique.set(e.id, e)
  return [...unique.values()]
}

export function discussions(events: Interaction[]) {
  const groups = new Map<string, Interaction[]>()
  for (const event of events) {
    const key = event.kind === 'following' ? 'follow:' + event.id : 'thread:' + event.target
    const items = groups.get(key) ?? []
    items.push(event)
    groups.set(key, items)
  }
  return groups
}

let generation = 0
let pending: Promise<void> | undefined
function reset(source: FeedSource | null) {
  generation++
  pending = undefined
  useFeed.setState({ source, data: null, failed: false })
}
export function resetFeed() { reset(useFeed.getState().source) }
export function connectFeed(source: FeedSource) {
  reset(source)
  return () => { if (useFeed.getState().source === source) reset(null) }
}

/** force:不带版本整份重读(写过回执后用,版本没变也要把投影上的乐观改动换成引擎的真值)。 */
export function refreshFeed(force = false): Promise<void> {
  const { source, data } = useFeed.getState()
  if (!source) return Promise.resolve()
  if (pending) return force ? pending.then(() => refreshFeed(true)) : pending
  const current = generation
  pending = Promise.resolve().then(() => source.read(force || data?.incomplete || data?.recipients.some(r => !r.events) ? undefined : data?.version)).then(result => {
    if (current !== generation) return
    if ('recipients' in result) {
      const recipients = result.recipients.map(r => ({ ...r, events: r.events && distinctEvents(r.events) }))
      useFeed.setState({ data: { ...result, recipients }, failed: false })
    } else if (data && data.version === result.version) useFeed.setState({ failed: false })
    else throw Error('Missing activity snapshot')
  }).catch(() => {
    if (current === generation) useFeed.setState({ failed: true, data: null })
  }).finally(() => { if (current === generation) pending = undefined })
  return pending
}

function patch(uid: string, ids: readonly string[], read: boolean) {
  const changed = new Set(ids)
  const { data } = useFeed.getState()
  if (data && changed.size) useFeed.setState({ data: { ...data, recipients: data.recipients.map(r => r.uid !== uid || !r.events ? r
    : { ...r, events: r.events.map(e => changed.has(e.id) ? { ...e, unread: !read } : e) }) } })
}

/** 回执写入排成一队:撤销、批量按点下去的先后落到引擎,不会后点的先写、先点的又盖回来。 */
let writes: Promise<unknown> = Promise.resolve()

/** 本机「我」的讨论回执写入。ids 给数组 = 当场在投影上改(未读点马上消失 / 回来);给函数 = 轮到它时才定(撤销等原写落地再取真改动的那批)。
 *  source 换了(插件停用 / 重连)就不写。写完整份重读一次,失败也以引擎为准。返回真正改动的 id,null = 没写。 */
export function markFeed(source: FeedSource, uid: string, ids: readonly string[] | (() => Promise<readonly string[] | null>), read: boolean): Promise<string[] | null> {
  if (!source.mark || useFeed.getState().source !== source) return Promise.resolve(null)
  if (Array.isArray(ids)) patch(uid, ids, read)
  const job = writes.then(async () => {
    const list = typeof ids === 'function' ? await ids() : ids
    if (!list?.length || useFeed.getState().source !== source) return null
    if (typeof ids === 'function') patch(uid, list, read)
    try { return await source.mark!(uid, [...list], read) } catch { return null }
    finally { if (useFeed.getState().source === source) void refreshFeed(true) }
  })
  writes = job.catch(() => {})
  return job
}
