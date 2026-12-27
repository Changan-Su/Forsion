import { describe, it, expect } from 'vitest'
import { connectFeed, discussions, distinctEvents, refreshFeed, resetFeed, useFeed, type Interaction } from './activitySource'

const event: Interaction = { id: 'one', kind: 'reply', target: 'post', author: 'a', at: '2026-12-14', unread: true, excerpt: 'same text' }
const snapshot = { version: '1', incomplete: false, recipients: [
  { key: 'human', uid: 'h', events: [{ ...event, unread: false }] },
  { key: 'agent:muse', uid: 'm', events: [event, event] },
] }
const open = async () => false

describe('recipient-scoped activity', () => {
  it('keeps different events and recipients even with identical body and thread', async () => {
    const stop = connectFeed({ read: async () => snapshot, open })
    await refreshFeed()
    expect(useFeed.getState().data?.recipients.map(p => p.events?.map(e => e.unread))).toEqual([[false], [true]])
    const groups = discussions(distinctEvents([event, event, { ...event, id: 'two' }, { ...event, id:'follow', kind:'following' }]))
    expect(groups.size).toBe(2)
    expect(groups.get('thread:post')?.map(e => e.id)).toEqual(['one', 'two'])
    stop()
    expect(useFeed.getState().data).toBeNull()
  })

  it('never commits a stale account or disabled source response', async () => {
    const stop = connectFeed({ read: async () => snapshot, open })
    const pending = refreshFeed()
    resetFeed()
    await pending
    expect(useFeed.getState().data).toBeNull()
    const current = connectFeed({ read: async () => { throw Error('offline') }, open })
    stop()
    await refreshFeed()
    expect(useFeed.getState().failed).toBe(true)
    current()
  })
})
