import { describe, expect, it, vi } from 'vitest'
import { planBulk, planReadAll, type ReadAllInput } from './readAll'
import type { Interaction } from '../../stores/activitySource'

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
    expect(planReadAll(base)).toEqual({ letters: ['m1'], chats: ['fresh', 'done'], more: false, discussions: [], feedUid: null, feedSource: null })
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
    expect(planBulk(keys, 'read', base)).toMatchObject({ letters: ['m1', 'm3'], chats: ['fresh'], discussions: [] })
    expect(planBulk(keys, 'unread', base)).toMatchObject({ letters: ['m2'], chats: [], discussions: [] })
    expect(planBulk(keys, 'archive', base)).toMatchObject({ letters: ['m1', 'm2'], chats: [], discussions: [] })
  })
})

const ev = (id: string, target: string, unread: boolean, extra: Partial<Interaction> = {}): Interaction =>
  ({ id, author: 'muse', at: '2026-12-18T10:00:00Z', target, kind: 'reply', unread, ...extra })
const stubSource = { read: async () => ({ version: 'v' }), open: async () => false, mark: async () => [] }
const feed = { source: stubSource, uid: 'me', events: [
  ev('r1', 'post', true), ev('r2', 'post', false), ev('r3', 'quiet', true, { muted: true }),
  ev('f1', 'me', true, { kind: 'following' }), ev('r4', 'other', false),
] }

describe('activity read all · discussions', () => {
  it('reads every loaded unread discussion event of mine, muted threads included', () => {
    expect(planReadAll({ ...base, feed })).toMatchObject({ discussions: ['r1', 'r3', 'f1'], feedUid: 'me' })
  })
  it('leaves discussions out when the source cannot write receipts', () => {
    expect(planReadAll({ ...base, feed: null })).toMatchObject({ discussions: [], feedUid: null })
  })
  it('still counts as something to read when only discussions are unread', () => {
    const plan = planReadAll({ ...base, mail: [], unreadCount: 0, dm: {}, done: new Set(), feed })
    expect(plan.letters.length + plan.chats.length).toBe(0)
    expect(plan.discussions.length).toBe(3)
  })
  it('expands selected thread rows to their loaded events, read and unread symmetric, never archive', () => {
    const keys = ['thread:post', 'follow:f1', 'thread:other', 'mail:m1', 'request:x']
    expect(planBulk(keys, 'read', { ...base, feed })).toMatchObject({ letters: ['m1'], discussions: ['r1', 'f1'], feedUid: 'me' })
    expect(planBulk(keys, 'unread', { ...base, feed })).toMatchObject({ discussions: ['r2', 'r4'], feedUid: 'me' })
    expect(planBulk(keys, 'archive', { ...base, feed })).toMatchObject({ discussions: [], feedUid: null })
    expect(planBulk(['thread:post'], 'read', base)).toMatchObject({ discussions: [], feedUid: null })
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
    readAll({ letters: ['a'], chats: [], more: true, discussions: [], feedUid: null, feedSource: null })
    await vi.waitFor(() => expect(backend.patches.map(p => p[0]).sort()).toEqual(['a', 'old']))
    expect(useInbox.getState().unreadCount).toBe(0)
    undoReadAll()
    await vi.waitFor(() => expect(backend.patches).toHaveLength(4))
    expect(backend.patches.slice(2)).toEqual([['a', { read: false }], ['old', { read: false }]])
    expect(useInbox.getState().unreadCount).toBe(2)
    dropReadAll()
  })
})

describe('activity read all · discussion writes', () => {
  const setup = async (mark: (uid: string, ids: string[], read: boolean) => Promise<string[] | null>) => {
    vi.stubGlobal('window', globalThis)
    const { connectFeed, useFeed } = await import('../../stores/activitySource')
    const events = [ev('r1', 'post', true), ev('r2', 'post', true), ev('later', 'post', true)]
    const source = { read: async () => ({ version: 'v', recipients: [{ key: 'human', uid: 'me', events }], incomplete: false }), open: async () => false, mark }
    const stop = connectFeed(source)
    useFeed.setState({ data: { version: 'v', recipients: [{ key: 'human', uid: 'me', events }], incomplete: false } })
    return { source, stop, useFeed }
  }
  const plan = (source: unknown, discussions: string[]) => ({ letters: [], chats: [], more: false, discussions, feedUid: 'me', feedSource: source as never })

  it('writes at once and undo reverts only what that write added, queued behind it', async () => {
    const { readAll, undoReadAll, dropReadAll } = await import('./readAll')
    const calls: [string, string[], boolean][] = []
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    // r2 已经在小洛书里读过:引擎只报 r1 是这次加上的
    const { source, stop, useFeed } = await setup(async (uid, ids, read) => { calls.push([uid, ids, read]); if (read) { await gate; return ['r1'] } return ids })
    readAll(plan(source, ['r1', 'r2']))
    // 投影马上按已读画,没写的那条不动
    expect(useFeed.getState().data!.recipients[0].events!.map(e => e.unread)).toEqual([false, false, true])
    undoReadAll()
    await new Promise(r => setTimeout(r, 0))
    expect(calls).toEqual([['me', ['r1', 'r2'], true]])
    release()
    await vi.waitFor(() => expect(calls).toEqual([['me', ['r1', 'r2'], true], ['me', ['r1'], false]]))
    dropReadAll()
    stop()
  })
  it('a bulk action clicked after undo lands after it', async () => {
    const { readAll, undoReadAll, markDiscussionsNow, dropReadAll } = await import('./readAll')
    const calls: boolean[] = []
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const { source, stop } = await setup(async (_u, ids, read) => { calls.push(read); if (calls.length === 1) await gate; return ids })
    readAll(plan(source, ['r1']))
    undoReadAll()
    void markDiscussionsNow(plan(source, ['r1']), true)
    release()
    await vi.waitFor(() => expect(calls).toEqual([true, false, true]))
    dropReadAll()
    stop()
  })
  it('does not revert when the write was refused, or after an account switch', async () => {
    const { readAll, undoReadAll, dropReadAll } = await import('./readAll')
    const calls: boolean[] = []
    let { source, stop } = await setup(async (_u, _i, read) => { calls.push(read); return null })
    readAll(plan(source, ['r1']))
    undoReadAll()
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toEqual([true])
    stop()
    calls.length = 0
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    ;({ source, stop } = await setup(async (_u, ids, read) => { calls.push(read); await gate; return ids }))
    readAll(plan(source, ['r1']))
    undoReadAll()
    dropReadAll()
    release()
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toEqual([true])
    stop()
  })
  it('never writes through a source that replaced the planned one', async () => {
    const { readAll, dropReadAll } = await import('./readAll')
    const calls: boolean[] = []
    const first = await setup(async () => { calls.push(true); return [] })
    first.stop()
    const second = await setup(async () => { calls.push(true); return [] })
    readAll(plan(first.source, ['r1']))
    await new Promise(r => setTimeout(r, 10))
    expect(calls).toEqual([])
    dropReadAll()
    second.stop()
  })
})
