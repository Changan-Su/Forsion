import { create } from 'zustand'

// Scope is always the current desktop account and local engine. A source owns
// its identities, receipts and navigation. This projection never writes them.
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

export function refreshFeed(): Promise<void> {
  const { source, data } = useFeed.getState()
  if (!source) return Promise.resolve()
  if (pending) return pending
  const current = generation
  pending = Promise.resolve().then(() => source.read(data?.incomplete || data?.recipients.some(r => !r.events) ? undefined : data?.version)).then(result => {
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
