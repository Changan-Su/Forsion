import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../tangu/store/standalone'
import { useApp } from '../../stores/appStore'
import { useAttention } from '../../stores/attentionStore'
import { taskNote } from './taskNotes'
import { readAll, readTasksNow, dropReadAll, undoReadAll, useReadHold, UNDO_MS, planBulk, planReadAll, type ReadAllInput } from './readAll'
import type { Interaction } from '../../stores/activitySource'

const base: ReadAllInput = {
  tasks: new Map(),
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
    expect(planReadAll(base)).toEqual({ letters: ['m1'], chats: ['fresh', 'done'], tasks: [], more: false, discussions: [], feedUid: null, feedSource: null })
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
    readAll({ letters: ['a'], chats: [], tasks: [], more: true, discussions: [], feedUid: null, feedSource: null })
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
  const plan = (source: unknown, discussions: string[]) => ({ letters: [], chats: [], tasks: [], more: false, discussions, feedUid: 'me', feedSource: source as never })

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

describe('任务已读回执', () => {
  const initial = useApp.getState()
  const row = { title: null, emoji: null, model_id: null, agent_config: null, archived: false, created_at: '', updated_at: '2026-01-01 10:00:00' }
  const failed = { ...row, id: 'task', last_failure: { run_id: 'r1', at: 100, error: 'error', kind: 'other' as const } }
  const asked = { ...row, id: 'question', awaiting_user: true, last_question: { id: 'message', text: 'Continue?', at: 120 } }
  function setup() {
    vi.useFakeTimers()
    const sessions = [failed, asked]
    const unread = new Set(['task', 'question'])
    const load = vi.fn(async () => {})
    useApp.setState({ sessions, unread, loadSessionHistory: load })
    useAttention.setState({ byTarget: {}, dm: {} })
    const mark = vi.spyOn(useAttention.getState(), 'markRead').mockImplementation(() => {})
    const tasks = new Map(sessions.map(s => [s.id, taskNote(s, useApp.getState(), base.waits)!]))
    const input = { ...base, sessions, done: unread, mail: [], unreadCount: 0, tasks }
    return { mark, load, input, plan: planReadAll(input) }
  }
  afterEach(() => {
    dropReadAll()
    useApp.setState(initial, true)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
  it('只给选中任务标已读，不标未读或归档', () => {
    const { input, plan } = setup()
    expect(plan.tasks).toHaveLength(2)
    expect(planBulk(['session:question'], 'read', input).tasks).toEqual([{ id: 'question', key: 'asked:message', messageId: 'message' }])
    for (const action of ['unread', 'archive'] as const) expect(planBulk(['session:task'], action, input).tasks).toEqual([])
  })
  it('批量标已读当场写，不进撤销期', async () => {
    const { mark, plan } = setup()
    await readTasksNow(plan.tasks)
    expect(mark).toHaveBeenCalledExactlyOnceWith('question', 'message')
    expect(useApp.getState().unread.size).toBe(0)
    expect(useReadHold.getState().undo).toBe(0)
  })
  it('五秒后只清本端失败未读，问句用原消息写回执，不拉历史', async () => {
    const { mark, load, plan } = setup()
    readAll(plan)
    expect(useReadHold.getState().tasks.get('task')).toBe('failed:r1')
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1)
    expect(useApp.getState().unread.size).toBe(2)
    expect(mark).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(mark).toHaveBeenCalledExactlyOnceWith('question', 'message')
    expect(load).not.toHaveBeenCalled()
    expect(useApp.getState().unread.size).toBe(0)
  })
  it.each([true, false])('旧引擎补拉历史后再核对问句，期间换轮=%s', async changed => {
    const { mark, load, input } = setup()
    const old = { ...asked, last_question: undefined }
    useApp.setState({ sessions: [old] })
    const note = taskNote(old, useApp.getState(), base.waits)!
    load.mockImplementation(async () => {
      useApp.setState({ sessions: [changed ? asked : old], messagesBySession: {
        question: [{ id: 'legacy', role: 'assistant', status: 'done', content: 'Continue?', timestamp: 120 }],
      } })
    })
    readAll(planReadAll({ ...input, sessions: [old], tasks: new Map([['question', note]]) }))
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(load).toHaveBeenCalledExactlyOnceWith('question', { preserveUnread: true })
    if (changed) expect(mark).not.toHaveBeenCalled()
    else expect(mark).toHaveBeenCalledExactlyOnceWith('question', 'legacy')
    expect(useApp.getState().unread.has('question')).toBe(changed)
  })
  it('旧引擎固定点击时的消息，历史晚到的新消息不能替它写回执', async () => {
    const { mark, input } = setup()
    const old = { ...asked, last_question: undefined }
    const message = { id: 'old', role: 'assistant' as const, content: 'Continue?', timestamp: 100, status: 'done' as const }
    useApp.setState({ sessions: [old], messagesBySession: { question: [message] } })
    const note = taskNote(old, useApp.getState(), base.waits)!
    readAll(planReadAll({ ...input, sessions: [old], tasks: new Map([['question', note]]) }))
    useApp.setState({ messagesBySession: { question: [message, { ...message, id: 'new', timestamp: 200 }] } })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(mark).toHaveBeenCalledExactlyOnceWith('question', 'old')
  })
  it('撤销期结束后等问句回执返回再解除遮罩', async () => {
    const { mark, plan } = setup()
    let finish!: () => void
    mark.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    readAll(plan)
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(useReadHold.getState().undo).toBe(0)
    expect(useReadHold.getState().tasks.get('question')).toBe('asked:message')
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(useReadHold.getState().tasks.size).toBe(0)
  })
  it('新失败和新问句不跟着旧计划读掉', async () => {
    const { mark, plan } = setup()
    readAll(plan)
    useApp.setState({ sessions: [
      { ...failed, last_failure: { ...failed.last_failure, run_id: 'r2' } },
      { ...asked, last_question: { ...asked.last_question, id: 'next' } },
    ] })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(mark).not.toHaveBeenCalled()
    expect(useApp.getState().unread.size).toBe(2)
  })
  it.each(['undo', 'drop', 'pending'])('%s 不写回执', async mode => {
    const { mark, plan } = setup()
    readAll(plan)
    if (mode === 'undo') undoReadAll()
    if (mode === 'drop') dropReadAll()
    if (mode === 'pending') useAttention.setState({ byTarget: { home: { sessions: ['task', 'question'].map(sessionId => ({ sessionId, approvals: 1, inquiries: 0 })) } } as never })
    await vi.advanceTimersByTimeAsync(UNDO_MS)
    expect(mark).not.toHaveBeenCalled()
    expect(useReadHold.getState().tasks.size).toBe(0)
    expect(useApp.getState().unread.size).toBe(2)
  })
})
