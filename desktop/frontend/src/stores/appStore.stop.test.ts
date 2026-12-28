import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const service = vi.hoisted(() => ({ active: vi.fn(), stop: vi.fn(), start: vi.fn(), steer: vi.fn(), cancel: vi.fn(), expedite: vi.fn() }))
vi.mock('../services/agentRunService', async (original) => ({
  ...await original<typeof import('../services/agentRunService')>(),
  listActiveRuns: service.active, abortRunAndWait: service.stop, startRun: service.start, steerRun: service.steer, cancelSteer: service.cancel,
  expediteSteer: service.expedite,
}))
import { clearDraft, setDraftField, useComposerDrafts } from '../views/chat2/composerDrafts'
import { useApp } from './appStore'
import '../tangu/store/standalone' // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)

const initial = useApp.getState()
const event = (type: string, payload: any = {}) => useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type, payload })
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  useApp.setState(initial, true)
  useApp.setState({ activeId: 's', tr: (key) => key, toast: vi.fn(),
    messagesBySession: { s: [{ id: 'a', role: 'assistant', content: 'partial work', timestamp: 1, status: 'streaming' }] },
    runningBySession: { s: 'r' }, stoppingBySession: {},
  })
})
afterEach(() => { clearDraft('s'); useApp.setState(initial, true); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('confirmed stop and restart', () => {
  it.each([true, false])('shows the final copy notice in the stopped bubble (persisted offsets=%s)', async withOffsets => {
    const streamed = 'Edited the file.'
    const tail = '\n\nUnsaved changes remain in the local working copy.'
    useApp.setState({ messagesBySession: { s: [{ id: 'a', role: 'assistant', content: '', timestamp: 1, status: 'streaming' }] } })
    event('token', { delta: streamed })
    event('tool_call', { id: 'w1', name: 'write_file', arguments: '{}' })
    event('tool_result', { id: 'w1', name: 'write_file', result: 'Saved locally.' })
    let confirm!: (status: string) => void
    service.stop.mockImplementation(() => new Promise(resolve => { confirm = resolve }))
    const stopping = useApp.getState().stop('s')
    event('error', {
      aborted: true, content: streamed + tail,
      ...(withOffsets ? { toolOffsets: [{ id: 'w1', offset: streamed.length }] } : {}),
    })
    confirm('aborted')
    expect(await stopping).toBe(true)
    expect(useApp.getState().messagesBySession.s[0]).toMatchObject({
      status: 'stopped', content: streamed + tail,
      segments: [{ t: 'text', text: streamed }, { t: 'tools', ids: ['w1'] }, { t: 'text', text: tail }],
    })
  })

  it('closes a partially generated tool at the steering boundary without claiming execution', () => {
    event('tool_stream', { id: 'partial-call', name: 'write_file', delta: '{"path":' })
    event('turn_boundary', { finalizedAssistantId: 'a', finalizedContent: 'partial work', userMessages: [{ id: 'q', content: 'why?' }], newAssistantId: 'next' })
    const old = useApp.getState().messagesBySession.s.find((m) => m.id === 'a')!
    expect(old.toolEvents?.[0]).toMatchObject({ done: true, isError: true })
    expect(old.toolEvents?.[0].result).toContain('尚未执行')
    expect(useApp.getState().runningBySession.s).toBe('r')
  })
  it('moves the to-do list into the steered segment (the old segment keeps no frozen copy), so stopping there marks it stopped', () => {
    const ref = { current: 'a' }
    const ev = (type: string, payload: any = {}) => useApp.getState().reduceEvent('s', 'r', ref, { seq: 1, type, payload })
    const todos = [{ content: 'step 1', status: 'completed' }, { content: 'step 2', status: 'in_progress' }]
    ev('todo', { todos })
    ev('turn_boundary', { finalizedAssistantId: 'a', finalizedContent: 'partial work', userMessages: [{ id: 'q', content: 'why?' }], newAssistantId: 'next' })
    ev('error', { aborted: true })
    const [a, , next] = useApp.getState().messagesBySession.s
    expect(a).toMatchObject({ id: 'a', status: 'done' })
    expect(a.todos).toBeUndefined()
    expect(next).toMatchObject({ id: 'next', status: 'stopped', todos })
  })
  it('moves the list onto a steered segment that already exists in history (reattach replay)', () => {
    const todos = [{ content: 'step 1', status: 'completed' }, { content: 'step 2', status: 'in_progress' }]
    useApp.setState({ messagesBySession: { s: [
      { id: 'a', role: 'assistant', content: 'part', status: 'streaming', timestamp: 1, todos },
      { id: 'q', role: 'user', content: 'why?', status: 'done', timestamp: 2 },
      { id: 'next', role: 'assistant', content: 'persisted half', status: 'done', timestamp: 3 },
    ] as any } })
    const ref = { current: 'a' }
    useApp.getState().reduceEvent('s', 'r', ref, { seq: 1, type: 'turn_boundary', payload: { finalizedAssistantId: 'a', userMessages: [{ id: 'q', content: 'why?' }], newAssistantId: 'next' } })
    const list = useApp.getState().messagesBySession.s
    expect(list.find((m) => m.id === 'a')?.todos).toBeUndefined()
    expect(list.find((m) => m.id === 'next')).toMatchObject({ status: 'streaming', todos })
  })
  it('expedites the same run without stopping, withdrawing or resending pending attachments', async () => {
    const item = { id: 'draft', text: 'look at this', attachments: [{ name: 'image.png', mimeType: 'image/png', data: 'AAAA', size: 3 }] }
    useApp.setState({ steerPendingBySession: { s: [item] }, send: vi.fn(async () => true) })
    service.expedite.mockResolvedValue({ ok: true })
    await useApp.getState().steerNow('s')
    expect(service.expedite).toHaveBeenCalledWith(expect.anything(), 'r')
    expect(useApp.getState().steerPendingBySession.s).toEqual([item])
    expect(useApp.getState().runningBySession.s).toBe('r')
    expect(service.stop).not.toHaveBeenCalled()
    expect(service.cancel).not.toHaveBeenCalled()
    expect(useApp.getState().send).not.toHaveBeenCalled()
  })

  it('retains the queued message and active task when expediting fails', async () => {
    const item = { id: 'draft', text: 'why?', attachments: [{ name: 'image.png', mimeType: 'image/png', data: 'AAAA', size: 3 }] }
    useApp.setState({ steerPendingBySession: { s: [item] } })
    service.expedite.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: true })
    await useApp.getState().steerNow('s')
    expect(useApp.getState().steerPendingBySession.s).toEqual([item])
    expect(service.stop).not.toHaveBeenCalled()
    expect(useApp.getState().toast).toHaveBeenCalled()
    await useApp.getState().steerNow('s')
    expect(service.expedite).toHaveBeenCalledTimes(2)
  })

  it('keeps the run busy until cancellation and cleanup are confirmed, including an early SSE terminal', async () => {
    let finish!: (status: string) => void
    service.stop.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const stopping = useApp.getState().stop('s')
    expect(useApp.getState().stop('s')).toBe(stopping) // repeated click is idempotent
    expect(service.stop).toHaveBeenCalledOnce()
    event('error', { aborted: true, content: 'partial work' })
    expect(useApp.getState().runningBySession.s).toBe('r')
    expect(useApp.getState().stoppingBySession.s).toBe('r')
    expect(useApp.getState().messagesBySession.s[0].status).toBe('streaming')
    finish('aborted')
    expect(await stopping).toBe(true)
    expect(useApp.getState().runningBySession.s).toBeUndefined()
    expect(useApp.getState().messagesBySession.s[0]).toMatchObject({ status: 'stopped', content: 'partial work' })
    event('token', { delta: 'LATE OUTPUT' })
    expect(useApp.getState().messagesBySession.s[0].content).toBe('partial work')
  })

  it('settles the summary notice when stop is confirmed without an SSE terminal', async () => {
    event('status', { phase: 'compacting', operationId: 'pending', reason: 'idle', skippable: true })
    service.stop.mockResolvedValue('aborted')
    expect(await useApp.getState().stop('s')).toBe(true)
    expect(useApp.getState().messagesBySession.s.find(m => m.compaction)?.compaction).toMatchObject({ status: 'aborted', skippable: false })
    event('status', { phase: 'compacting', operationId: 'pending', reason: 'idle', skippable: true })
    expect(useApp.getState().messagesBySession.s.find(m => m.compaction)?.compaction?.status).toBe('aborted')
  })

  it('a stop confirmed without an SSE terminal also takes down the engine\'s "waiting elsewhere" notice', async () => {
    event('status', { phase: 'engine_notice', notice: { id: 'dsh-approval-A1', text: { zh: 'DSH 在工作台里等你批准', en: 'DSH is waiting for your approval in the workbench' } } })
    expect(useApp.getState().engineNoticesBySession.s).toHaveLength(1)
    service.stop.mockResolvedValue('aborted')
    expect(await useApp.getState().stop('s')).toBe(true)
    expect(useApp.getState().engineNoticesBySession.s).toBeUndefined()
  })

  it('a stop confirmed without an SSE terminal also clears the retry / waiting-for-network banner', async () => {
    event('status', { phase: 'llm_wait_network', since: 1, stage: 'request', error: 'fetch failed' })
    expect(useApp.getState().llmRetryBySession.s?.phase).toBe('wait_network')
    service.stop.mockResolvedValue('aborted')
    expect(await useApp.getState().stop('s')).toBe(true)
    expect(useApp.getState().llmRetryBySession.s).toBeUndefined()
  })

  it('retains the active run on failure, reports it, and permits another stop attempt', async () => {
    service.stop.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('aborted')
    expect(await useApp.getState().stop('s')).toBe(false)
    expect(useApp.getState().runningBySession.s).toBe('r')
    expect(useApp.getState().messagesBySession.s[0].status).toBe('streaming')
    expect(useApp.getState().toast).toHaveBeenLastCalledWith(expect.stringContaining('offline'), true)
    expect(await useApp.getState().stop('s')).toBe(true)
    expect(useApp.getState().runningBySession.s).toBeUndefined()
  })

  it('does not send new work to a run whose stop is still unconfirmed', async () => {
    let fail!: (error: Error) => void
    service.stop.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    const stopping = useApp.getState().stop('s')
    const sending = useApp.getState().send('restart', [], undefined, undefined, undefined, 's')
    expect(service.start).not.toHaveBeenCalled()
    expect(service.steer).not.toHaveBeenCalled()
    fail(new Error('stop failed'))
    expect(await stopping).toBe(false)
    expect(await sending).toBe(false)
    expect(service.start).not.toHaveBeenCalled()
    expect(service.steer).not.toHaveBeenCalled()
  })

  it('starts a fresh run after confirmed stop and ignores old-run events', async () => {
    vi.stubGlobal('window', { tangu: {} })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    let finish!: (status: string) => void
    service.stop.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    service.start.mockResolvedValue({ runId: 'next', assistantMessageId: 'next-a', userMessageId: 'next-u' })
    useApp.setState({ subscribeRun: vi.fn((sid, runId) => useApp.setState({ runningBySession: { [sid]: runId } })) })
    const stopping = useApp.getState().stop('s')
    const sending = useApp.getState().send('continue', [], undefined, undefined, undefined, 's')
    expect(service.start).not.toHaveBeenCalled()
    finish('aborted')
    expect(await stopping).toBe(true)
    expect(await sending).toBe(true)
    expect(service.start).toHaveBeenCalledOnce()
    expect(service.steer).not.toHaveBeenCalled()
    event('error', { aborted: true })
    event('usage', { prompt: 999_999, total: 999_999 })
    expect(useApp.getState().runningBySession.s).toBe('next')
    expect(useApp.getState().messagesBySession.s.find((m) => m.id === 'next-a')?.status).toBe('streaming')
    expect(useApp.getState().usageBySession.s?.ctx).not.toBe(999_999)
  })
})

describe('Stop belongs to the conversation', () => {
  const app = useApp.getState
  const send = (text: string) => app().send(text, [], undefined, undefined, undefined, 's')
  const next = { runId: 'next', assistantMessageId: 'next-a', userMessageId: 'next-u' }
  const local = [
    { id: 'first', text: 'later', localOnly: true },
    { id: 'retry', text: '/retry', kind: 'retry', localOnly: true },
    { id: 'compact', text: '/compact', kind: 'compact', localOnly: true },
  ] as const
  beforeEach(() => {
    vi.stubGlobal('window', { tangu: {} })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    service.start.mockResolvedValue(next)
    service.stop.mockResolvedValue('aborted')
    useApp.setState({ subscribeRun: vi.fn((sid, runId) => useApp.setState(s => ({ runningBySession: { ...s.runningBySession, [sid]: runId } }))) })
  })

  it.each(['done', 'error'])('uses an early %s even if confirmation times out', async type => {
    service.stop.mockRejectedValueOnce(new Error('timeout'))
    const request = app().stop('s')
    event(type, { aborted: type === 'error', content: 'final answer' })
    expect(await request).toBe(false)
    expect(app().runningBySession.s).toBeUndefined()
    expect(app().messagesBySession.s[0]).toMatchObject({ status: type === 'done' ? 'done' : 'stopped', content: 'final answer' })
  })

  it('holds the entire queue, restores undelivered input with its file and resumes in order on send', async () => {
    const file = { name: 'shot.png', mimeType: 'image/png', data: 'AAAA', size: 3 }
    setDraftField('s', 'text', 'draft')
    useApp.setState({ steerPendingBySession: { s: [{ id: 'u', text: 'edit', attachments: [file] }, ...local] } })
    await app().stop('s')
    expect(service.start).not.toHaveBeenCalled()
    expect(app().steerPendingBySession.s).toEqual(local)
    expect(useComposerDrafts.getState().s).toMatchObject({ text: 'edit\n\ndraft', attachments: [file] })
    await send('more')
    expect(service.start).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ message: 'later' }))
    expect(app().steerPendingBySession.s.map(p => p.text)).toEqual(['/retry', '/compact', 'more'])
  })

  it('pauses even when a terminal arrives after a timeout and resumes on withdrawal', async () => {
    service.stop.mockRejectedValueOnce(new Error('timeout'))
    useApp.setState({ steerPendingBySession: { s: [local[2], local[0]] }, compact: vi.fn(), send: vi.fn(async () => true) })
    await app().stop('s')
    event('error', { aborted: true })
    expect(app().compact).not.toHaveBeenCalled()
    expect(await app().withdrawSteer('s', 'compact')).toMatchObject({ text: '/compact' })
    expect(app().send).toHaveBeenCalledWith('later', [], undefined, undefined, undefined, 's', true, false, expect.anything())
  })

  it('does not start a rejected steer even after a later manual send resumes the queue', async () => {
    let conflict!: () => void
    service.steer.mockImplementation(() => new Promise(resolve => { conflict = () => resolve({ ok: false, reason: 'not_active' }) }))
    const pending = send('draft')
    await app().stop('s')
    await send('fresh')
    setDraftField('s', 'text', 'new draft')
    conflict()
    expect(await pending).toBe(false)
    expect(service.start).toHaveBeenCalledOnce()
    expect(useComposerDrafts.getState().s.text).toBe('draft\n\nnew draft')
  })

  it('keeps an unconsumed steer whose acceptance arrives after Stop', async () => {
    let accept!: () => void
    service.steer.mockImplementation(() => new Promise(resolve => { accept = () => resolve({ ok: true, userMessageId: 'unread' }) }))
    setDraftField('s', 'text', 'still here')
    const pending = send('still here')
    await app().stop('s')
    accept()
    expect(await pending).toBe(false)
    expect(useComposerDrafts.getState().s.text).toBe('still here')
    expect(service.start).not.toHaveBeenCalled()
  })

  it('keeps the normal 409 fallback without Stop', async () => {
    service.steer.mockResolvedValue({ ok: false, reason: 'not_active' })
    expect(await send('continue')).toBe(true)
    expect(service.start).toHaveBeenCalledOnce()
  })

  it('allows a programmatic cancellation to advance the queue', async () => {
    useApp.setState({ steerPendingBySession: { s: [local[0]] } })
    await app().stop('s', 'automatic')
    expect(service.start).toHaveBeenCalledOnce()
  })

  it('stops the pending start receipt even after focus changes, exactly once', async () => {
    let receipt!: () => void
    service.start.mockImplementation(() => new Promise(resolve => { receipt = () => resolve(next) }))
    useApp.setState({ runningBySession: { other: 'foreign' } })
    const sending = send('first')
    const stop = app().stop('s')
    expect(app().stoppingBySession.s).toBeTruthy()
    expect(app().stop('s')).toBe(stop)
    useApp.setState({ activeId: 'other' })
    receipt()
    await sending
    expect(await stop).toBe(true)
    expect(service.stop).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'next', 's')
    expect(app().runningBySession).toEqual({ other: 'foreign' })
  })

  it('stops a queued run discovered before its receipt and ignores the late receipt', async () => {
    let receipt!: () => void
    service.start.mockImplementation(() => new Promise(resolve => { receipt = () => resolve(next) }))
    useApp.setState({ runningBySession: {}, connState: 'ok', loadSessionHistory: vi.fn(async () => {}) })
    service.active.mockResolvedValue([{ id: 'next', status: 'queued', assistant_message_id: null }])
    const sending = send('first')
    const stop = app().stop('s')
    await app().attachSessionRuns('s')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.stop).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'next', 's')
    expect(await stop).toBe(true)
    receipt()
    expect(await sending).toBe(true)
    expect(app().subscribeRun).not.toHaveBeenCalled()
    expect(app().runningBySession.s).toBeUndefined()
  })

  it.each(['running', 'queued'])('looks up a %s run only in the pinned conversation', async status => {
    useApp.setState({ activeId: 'other', runningBySession: { other: 'foreign' } })
    service.active.mockResolvedValue([
      { id: 'foreign', status: 'running' }, { id: 'alien', session_id: 'other', status: 'running' },
      { id: 'old', status: 'done' }, { id: 'target', session_id: 's', status, assistant_message_id: null },
    ])
    expect(await app().stop('s')).toBe(true)
    expect(service.active).toHaveBeenCalledWith(expect.anything(), 's')
    expect(service.stop).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'target', 's')
    expect(app().runningBySession.other).toBe('foreign')
  })

  it('exposes queued work without attaching the stream and keeps it on a failed read', async () => {
    useApp.setState({ connState: 'ok', activeId: 'other', runningBySession: {}, loadSessionHistory: vi.fn(async () => {}) })
    service.active.mockResolvedValueOnce([{ id: 'q', status: 'queued', assistant_message_id: 'qa' }])
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    await app().attachSessionRuns('s')
    expect(app().runControlBySession.s?.detached).toBe(true)
    expect(app().subscribeRun).not.toHaveBeenCalled()
    await app().attachSessionRuns('s')
    expect(app().runControlBySession.s?.detached).toBe(true)
    await app().attachSessionRuns('s')
    expect(app().runControlBySession.s?.detached).toBe(false)
  })

  it('leaves a failed lookup retryable and distinguishes an empty read', async () => {
    useApp.setState({ runningBySession: {} })
    service.active.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    expect(await app().stop('s')).toBe(false)
    expect(app().stoppingBySession.s).toBeUndefined()
    expect(app().runControlBySession.s?.unconfirmed).toBe(true)
    expect(await app().stop('s')).toBe(true)
    expect(app().runControlBySession.s?.unconfirmed).toBe(false)
    expect(service.active).toHaveBeenCalledTimes(2)
    expect(service.stop).not.toHaveBeenCalled()
  })
})
