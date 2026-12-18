import { describe, expect, it } from 'vitest'
import { planBulk, planReadAll, type ReadAllInput } from './readAll'

const base: ReadAllInput = {
  mail: [
    { id: 'm1', read_at: null, archived_at: null },
    { id: 'm2', read_at: '2026-12-18 10:00:00', archived_at: null },
    { id: 'm3', read_at: null, archived_at: '2026-12-18 09:00:00' },
  ],
  unreadCount: 1,
  sessions: [{ id: 'quiet' }, { id: 'fresh' }, { id: 'done' }, { id: 'ask' }, { id: 'approve' }, { id: 'work' }],
  chats: new Set(['quiet', 'fresh', 'done', 'ask', 'approve']),
  dm: {
    fresh: { unread: true, awaiting: false },
    ask: { unread: true, awaiting: true },
    approve: { unread: true, awaiting: false },
    work: { unread: true, awaiting: false },
  },
  done: new Set(['done']),
  waits: new Map([['approve', { n: 1 }], ['request-only', { n: 2 }]]),
}

describe('activity read all', () => {
  it('reads unread mail and chats, never pending requests or questions', () => {
    expect(planReadAll(base)).toEqual({ letters: ['m1'], chats: ['fresh', 'done'], serverWide: false })
  })
  it('skips a chat whose session is waiting for the user', () => {
    const sessions = base.sessions.map(s => s.id === 'fresh' ? { ...s, awaiting_user: true } : s)
    expect(planReadAll({ ...base, sessions }).chats).toEqual(['done'])
  })
  it('falls back to the server only when unread mail is beyond the loaded page', () => {
    const plan = planReadAll({ ...base, unreadCount: 7 })
    expect(plan.serverWide).toBe(true)
    // Undo can only restore the letters the client saw.
    expect(plan.letters).toEqual(['m1'])
  })
  it('bulk actions touch only mail and readable chats', () => {
    const keys = ['mail:m1', 'mail:m2', 'mail:m3', 'session:fresh', 'session:approve', 'thread:post', 'request:x', 'agent-letter']
    expect(planBulk(keys, 'read', base)).toEqual({ letters: ['m1', 'm3'], chats: ['fresh'] })
    expect(planBulk(keys, 'unread', base)).toEqual({ letters: ['m2'], chats: [] })
    expect(planBulk(keys, 'archive', base)).toEqual({ letters: ['m1', 'm2'], chats: [] })
  })
})
