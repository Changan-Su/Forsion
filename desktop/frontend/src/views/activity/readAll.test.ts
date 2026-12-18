import { describe, expect, it, vi } from 'vitest'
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
    expect(planReadAll(base)).toEqual({ letters: ['m1'], chats: ['fresh', 'done'], more: false })
  })
  it('skips a chat whose session is waiting for the user', () => {
    const sessions = base.sessions.map(s => s.id === 'fresh' ? { ...s, awaiting_user: true } : s)
    expect(planReadAll({ ...base, sessions }).chats).toEqual(['done'])
  })
  it('flags unread mail beyond the loaded page instead of writing server-wide', () => {
    const plan = planReadAll({ ...base, unreadCount: 7 })
    expect(plan.letters).toEqual(['m1'])
    expect(plan.more).toBe(true)
  })
  it('bulk actions touch only mail and readable chats', () => {
    const keys = ['mail:m1', 'mail:m2', 'mail:m3', 'session:fresh', 'session:approve', 'thread:post', 'request:x', 'agent-letter']
    expect(planBulk(keys, 'read', base)).toEqual({ letters: ['m1', 'm3'], chats: ['fresh'] })
    expect(planBulk(keys, 'unread', base)).toEqual({ letters: ['m2'], chats: [] })
    expect(planBulk(keys, 'archive', base)).toEqual({ letters: ['m1', 'm2'], chats: [] })
  })
})

const backend = vi.hoisted(() => ({ rows: [] as { id: string; read_at: string | null; archived_at: string | null }[], patches: [] as [string, unknown][] }))
vi.mock('../../services/backendService', async (original) => ({
  ...(await original<typeof import('../../services/backendService')>()),
  listInbox: vi.fn(async () => backend.rows),
  patchInboxMessage: vi.fn(async (_t: unknown, id: string, patch: unknown) => { backend.patches.push([id, patch]); return { ok: true } }),
}))
vi.mock('../../services/engine/targets', async (original) => ({
  ...(await original<typeof import('../../services/engine/targets')>()),
  homeTarget: () => ({ key: 'home' }),
}))

describe('activity read all writes', () => {
  it('fills in unread letters beyond the page, one PATCH each, and undo reverts the same set', async () => {
    vi.stubGlobal('window', globalThis)
    const { useInbox } = await import('../../stores/inboxStore')
    const { readAll, undoReadAll, dropReadAll } = await import('./readAll')
    const letter = (id: string) => ({ id, title: id, body: '', sender_kind: 'system' as const, sender_id: null, origin_broadcast_id: null, read_at: null, archived_at: null, created_at: '2026-12-18 10:00:00' })
    useInbox.setState({ messages: [letter('a')], unreadCount: 2 })
    backend.rows = [letter('a'), letter('old')]
    backend.patches = []
    readAll({ letters: ['a'], chats: [], more: true })
    await vi.waitFor(() => expect(backend.patches.map(p => p[0]).sort()).toEqual(['a', 'old']))
    expect(useInbox.getState().unreadCount).toBe(0)
    undoReadAll()
    await vi.waitFor(() => expect(backend.patches).toHaveLength(4))
    expect(backend.patches.slice(2)).toEqual([['a', { read: false }], ['old', { read: false }]])
    expect(useInbox.getState().unreadCount).toBe(2)
    dropReadAll()
  })
})
