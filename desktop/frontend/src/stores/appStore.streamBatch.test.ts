import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRunEvent } from '../types'
import { setCallPresence } from '../services/realtimeCall'
import { speakMessage } from '../services/ttsService'
vi.mock('../services/ttsService', async (original) => ({
  ...await original<typeof import('../services/ttsService')>(), speakMessage: vi.fn(),
}))
const service = vi.hoisted(() => ({
  subscribe: vi.fn(), stop: vi.fn(), active: vi.fn(), messages: vi.fn(), history: vi.fn(), page: vi.fn(),
}))
vi.mock('../services/agentRunService', async (original) => ({
  ...await original<typeof import('../services/agentRunService')>(),
  subscribeRunEvents: service.subscribe, abortRunAndWait: service.stop, listActiveRuns: service.active,
}))
vi.mock('../services/backendService', async (original) => ({
  ...await original<typeof import('../services/backendService')>(),
  listMessages: service.messages, listAllMessages: service.history, listHistory: service.page,
}))
import { useApp } from './appStore'
import { abortAllTanguRuns } from '../tangu/store/tanguSlice'
import '../tangu/store/standalone'

const initial = useApp.getState()
let receive: (event: AgentRunEvent) => void
let reject: (error: Error) => void
let seq = 0
const emit = (type: string, payload: unknown = {}) => receive({ seq: ++seq, type, payload })
beforeEach(() => {
  vi.useFakeTimers(); vi.resetAllMocks(); seq = 0
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  useApp.setState(initial, true)
  useApp.setState({ activeId: 'batch-session', tr: (k) => k, toast: vi.fn(),
    messagesBySession: { 'batch-session': [{ id: 'a', role: 'assistant', content: '', status: 'streaming', timestamp: Date.now() }] },
    runningBySession: {}, stoppingBySession: {},
  })
  service.subscribe.mockImplementation((_target, _run, callback, signal: AbortSignal) => {
    receive = callback
    return new Promise<void>((resolve, fail) => { reject = fail; signal.addEventListener('abort', () => resolve(), { once: true }) })
  })
  service.stop.mockResolvedValue('aborted')
  // 引擎记的终态是 done(看门狗只在明确 done 时按库里的正文标完成;列表里查不到 = 不知道,见 appStore.interrupted.test.ts)
  service.active.mockResolvedValue([{ id: 'batch-run', status: 'done' }])
  service.messages.mockResolvedValue([{ id: 'a', content: 'AB' }])
  useApp.getState().subscribeRun('batch-session', 'batch-run', 'a')
})
afterEach(async () => { abortAllTanguRuns(); await Promise.resolve(); useApp.setState(initial, true); vi.useRealTimers(); vi.unstubAllGlobals() })
const message = () => useApp.getState().messagesBySession['batch-session'][0]

describe('run subscription batching × real store lifecycle', () => {
  it.each([
    ['batch-session', 'chat', 0],
    ['another-session', 'chat', 1],
    ['batch-session', 'realtime', 1],
    [null, 'realtime', 1],
  ] as const)('avoids duplicate auto-read only for the same chat call (%s, %s)', async (session, mode, count) => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage),
    })
    Object.assign(window, { tangu: { getConfig: async () => ({ ttsModelId: 'voice', ttsAutoSpeak: true }) } })
    vi.mocked(speakMessage).mockResolvedValue(undefined)
    setCallPresence(session, mode)
    emit('done', { content: 'Answer.' })
    await Promise.resolve()
    expect(speakMessage).toHaveBeenCalledTimes(count)
  })

  it('settles the exact last delta before done, without leaving timers or corrupting another session', async () => {
    emit('token', { delta: 'A' }); emit('token', { delta: 'B' }); emit('token', { delta: 'C' })
    expect(message().content).toBe('A')
    useApp.setState({ activeId: 'another-session' })
    emit('done')
    expect(message()).toMatchObject({ content: 'ABC', status: 'done' })
    expect(useApp.getState().runningBySession['batch-session']).toBeUndefined()
    await vi.advanceTimersByTimeAsync(100)
    expect(message().content).toBe('ABC')
  })
  it('flushes buffered output on a confirmed stop even when no terminal frame arrives', async () => {
    emit('token', { delta: 'A' }); emit('token', { delta: 'B' })
    expect(await useApp.getState().stop('batch-session')).toBe(true)
    expect(message()).toMatchObject({ content: 'AB', status: 'stopped' })
    emit('token', { delta: 'LATE' })
    await vi.advanceTimersByTimeAsync(100)
    expect(message().content).toBe('AB')
  })
  it('keeps tool arguments intact across call/result boundaries', () => {
    emit('tool_stream', { id: 'tool', name: 'test_tool', delta: '{"text":' })
    emit('tool_stream', { id: 'tool', name: 'test_tool', delta: '"🙂"}' })
    emit('tool_call', { id: 'tool', name: 'test_tool', arguments: '{"text":"🙂"}' })
    expect(message().toolEvents?.[0]).toMatchObject({ arguments: '{"text":"🙂"}', done: false })
    emit('token', { delta: 'after' }); emit('token', { delta: ' tool' }); emit('done')
    expect(message().content).toBe('after tool')
  })
  it('flushes before a transport failure and rejects delayed data from an invalidated run', async () => {
    emit('token', { delta: 'A' }); emit('token', { delta: 'B' })
    reject(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(1)
    expect(message()).toMatchObject({ content: 'AB', status: 'error' })
    expect(useApp.getState().runningBySession['batch-session']).toBeUndefined()
  })
  it('flushes BEFORE the watchdog applies the authoritative database snapshot', async () => {
    await vi.advanceTimersByTimeAsync(29999)
    emit('token', { delta: 'A' }); emit('token', { delta: 'B' })
    expect(message().content).toBe('A')
    await vi.advanceTimersByTimeAsync(1)
    expect(message()).toMatchObject({ content: 'AB', status: 'done' }) // old order produced ABB
    expect(useApp.getState().runningBySession['batch-session']).toBeUndefined()
  })
  it('ignores a watchdog database read that resolves after the run has been replaced', async () => {
    let finish!: (rows: unknown[]) => void
    service.messages.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    await vi.advanceTimersByTimeAsync(30000)
    useApp.setState({ runningBySession: { 'batch-session': 'new-run' } })
    finish([{ id: 'a', content: 'STALE DATABASE' }])
    await vi.advanceTimersByTimeAsync(1)
    expect(message().content).toBe('')
    expect(useApp.getState().runningBySession['batch-session']).toBe('new-run')
  })
})

describe('sequence gap recovery', () => {
  const recover = () => service.subscribe.mock.calls[0][4]() as Promise<void>
  const persisted = {
    id: 'a', role: 'model', content: 'AB',
    tool_calls: [{ id: 'call_0', function: { name: 'intelligent_ui', arguments: '{"document":"complete"}' }, ui_content_offset: 1 }],
    tool_results: [{ tool_call_id: 'call_0', content: 'Rendered' }],
  }
  it('lets the first cursor retry finish even if the watchdog polls a settled run', async () => {
    await vi.advanceTimersByTimeAsync(29999)
    service.subscribe.mock.calls[0][5]()
    await vi.advanceTimersByTimeAsync(2)
    expect(service.messages).not.toHaveBeenCalled()
    expect(message().status).toBe('streaming')
    emit('token', { delta: 'first' })
    emit('turn_boundary', { finalizedAssistantId: 'a', userMessages: [{ id: 'u', content: 'next' }], newAssistantId: 'a2' })
    emit('token', { delta: 'last' })
    emit('done')
    expect(useApp.getState().messagesBySession['batch-session'].map(m => m.content)).toEqual(['first', 'next', 'last'])
  })
  it('anchors at a confirmed steer when the empty first segment was never persisted', async () => {
    const sid = 'batch-session'
    useApp.setState({ steerPendingBySession: { [sid]: [{ id: 'u2', text: 'next' }] } })
    service.messages.mockResolvedValue([
      { id: 'old', role: 'model', content: 'unrelated earlier message' },
      { id: 'u2', role: 'user', content: 'next' },
      { id: 'a2', role: 'model', content: 'last' },
    ])
    await recover()
    expect(useApp.getState().messagesBySession[sid].map(m => m.id)).toEqual(['u2', 'a2'])
    expect(useApp.getState().steerRestoreBySession[sid]).toBeUndefined()
    expect(useApp.getState().steerPendingBySession[sid]).toEqual([])
  })
  it('restores missed turns once and only returns unconsumed steers to the composer', async () => {
    const sid = 'batch-session'
    useApp.setState({
      steerPendingBySession: { [sid]: [{ id: 'u2', text: 'second' }, { id: 'u3', text: 'third' }, { id: 'other', text: 'pending' }] },
      messagesBySession: { [sid]: [message(), { id: 'u2', role: 'user', content: 'second', timestamp: 2 }] },
    })
    service.messages.mockResolvedValue([
      { id: 'old', role: 'user', content: 'outside this run' }, persisted,
      { id: 'u2', role: 'user', content: 'second', timestamp: 2 },
      { id: 'a2', role: 'model', content: 'reply two', timestamp: 3 },
      { id: 'u3', role: 'user', content: 'third', timestamp: 4 },
      { id: 'a3', role: 'model', content: 'reply three', timestamp: 5 },
    ])
    await recover()
    const state = useApp.getState()
    expect(state.messagesBySession[sid].map(m => [m.id, m.content, m.status])).toEqual([
      ['a', 'AB', 'done'], ['u2', 'second', 'done'], ['a2', 'reply two', 'done'],
      ['u3', 'third', 'done'], ['a3', 'reply three', 'done'],
    ])
    expect(state.steerRestoreBySession[sid]).toBe('pending')
    expect(state.runningBySession[sid]).toBeUndefined()
  })
  it('reads across the history page boundary without accepting a partial tail as the whole turn', async () => {
    const tail = Array.from({ length: 500 }, (_, i) => ({ id: 'row-' + i, role: i % 2 ? 'model' : 'user', content: String(i) }))
    service.messages.mockResolvedValue(tail)
    service.history.mockResolvedValueOnce({ messages: tail, complete: false }).mockResolvedValueOnce({ messages: [persisted, ...tail], complete: true })
    await recover()
    expect(message().status).toBe('streaming')
    await recover()
    const restored = useApp.getState().messagesBySession['batch-session']
    expect(restored).toHaveLength(501)
    expect(restored.at(-1)).toMatchObject({ id: 'row-499', content: '499', status: 'done' })
  })
  it('discards an unscoped watchdog read that races the second gap', async () => {
    let stale!: (records: unknown[]) => void, scoped!: (records: unknown[]) => void
    service.messages.mockImplementationOnce(() => new Promise(resolve => { stale = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { scoped = resolve }))
    await vi.advanceTimersByTimeAsync(30000)
    service.subscribe.mock.calls[0][5]()
    const recovery = recover()
    await vi.advanceTimersByTimeAsync(1)
    const later = { id: 'later', role: 'model', content: 'next run' }
    stale([persisted, later])
    await vi.advanceTimersByTimeAsync(1)
    expect(message().status).toBe('streaming')
    scoped([{ ...persisted, recovery_run_id: 'batch-run' }, { ...later, recovery_run_id: null }])
    await recovery
    expect(useApp.getState().messagesBySession['batch-session'].map(m => [m.id, m.status])).toEqual([['a', 'done']])
  })
  it('does not mark an earlier reply stopped if the next segment was never written', async () => {
    service.active.mockResolvedValue([{ id: 'batch-run', status: 'aborted', assistant_message_id: 'a' }])
    service.messages.mockResolvedValue([{ ...persisted, recovery_run_id: 'batch-run' },
      { id: 'u', role: 'user', content: 'last steer', recovery_run_id: 'batch-run' },
    ])
    await recover()
    const state = useApp.getState()
    expect(state.messagesBySession['batch-session'].map(m => [m.id, m.status])).toEqual([['a', 'done'], ['u', 'done']])
    expect(state.runningBySession['batch-session']).toBeUndefined()
  })
  it('keeps a confirmed steer when a quota failure saved only that message without a boundary', async () => {
    const sid = 'batch-session'
    useApp.setState({ steerPendingBySession: { [sid]: [{ id: 'u', text: 'delivered' }] } })
    service.active.mockResolvedValue([{ id: 'batch-run', status: 'failed', assistant_message_id: 'a' }])
    service.page.mockResolvedValue({
      messages: [{ id: 'u', role: 'user', content: 'delivered', recovery_run_id: null }],
      failedRuns: [{ assistant_message_id: 'a', error: 'token_quota_exceeded' }],
    })
    await recover()
    const state = useApp.getState()
    expect(service.page).toHaveBeenCalledWith(expect.anything(), sid, 500, undefined, { recoveryRun: 'batch-run' })
    expect(state.messagesBySession[sid].map(m => [m.id, m.status])).toEqual([['u', 'done'], ['a', 'error']])
    expect(state.messagesBySession[sid][1].error).toBe('token_quota_exceeded')
    expect(state.steerRestoreBySession[sid]).toBeUndefined()
    expect(state.runningBySession[sid]).toBeUndefined()
  })
  it('recovers the first team speaker and summary even if the opening placeholder never changed ID locally', async () => {
    service.messages.mockResolvedValue([
      { id: 'member', role: 'model', content: 'speaker', recovery_run_id: 'batch-run' },
      { id: 'summary', role: 'model', content: 'conclusion', recovery_run_id: 'batch-run' },
    ])
    await recover()
    expect(useApp.getState().messagesBySession['batch-session'].map(m => [m.id, m.status])).toEqual([
      ['member', 'done'], ['summary', 'done'],
    ])
  })
  it('ignores older terminal runs without a saved anchor on legacy engines', async () => {
    service.active.mockResolvedValue([
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
      { id: 'older', status: 'done', assistant_message_id: 'never-written' },
    ])
    service.messages.mockResolvedValue([persisted, { id: 'u', role: 'user', content: 'remote steer' },
      { id: 'last', role: 'model', content: 'partial' }])
    await recover()
    expect(useApp.getState().messagesBySession['batch-session'].map(m => [m.id, m.status])).toEqual([
      ['a', 'done'], ['u', 'done'], ['last', 'stopped'],
    ])
  })
  it('uses persisted membership even when another run started after the status poll', async () => {
    const sid = 'batch-session'
    service.active.mockResolvedValue([{ id: 'batch-run', status: 'aborted', assistant_message_id: 'a' }])
    service.messages.mockResolvedValue([{ ...persisted, recovery_run_id: 'batch-run' },
      { id: 'from-other-device', role: 'user', content: 'our steer', recovery_run_id: 'batch-run' },
      { id: 'ours', role: 'model', content: 'our answer', recovery_run_id: 'batch-run' },
      { id: 'new', role: 'user', content: 'next question', recovery_run_id: null },
      { id: 'later', role: 'model', content: 'still running', recovery_run_id: null },
    ])
    await recover()
    expect(service.messages).toHaveBeenCalledWith(expect.anything(), sid, 500, undefined, 'batch-run')
    expect(useApp.getState().messagesBySession[sid].map(m => [m.id, m.status])).toEqual([
      ['a', 'done'], ['from-other-device', 'done'], ['ours', 'stopped'],
    ])
  })
  it('does not claim an unrelated assistant row even when there is no intervening user row', async () => {
    service.messages.mockResolvedValue([{ ...persisted, recovery_run_id: 'batch-run' },
      { id: 'later', role: 'model', content: 'unrelated', recovery_run_id: null },
    ])
    await recover()
    expect(useApp.getState().messagesBySession['batch-session'].map(m => m.id)).toEqual(['a'])
  })
  it('does not attribute a later run to the interrupted subscription', async () => {
    service.active.mockResolvedValue([
      { id: 'new-run', status: 'running', assistant_message_id: 'later' },
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
    ])
    service.messages.mockResolvedValue([persisted,
      { id: 'other-question', role: 'user', content: 'another turn' },
      { id: 'later', role: 'model', content: 'partial answer' },
    ])
    await recover()
    expect(useApp.getState().messagesBySession['batch-session'].map(m => [m.id, m.status])).toEqual([['a', 'stopped']])
  })
  it.each(['later', 'not-persisted', null])('keeps a delivered steer before a different run with placeholder %s', async assistantId => {
    const sid = 'batch-session'
    useApp.setState({ steerPendingBySession: { [sid]: [
      { id: 'inserted', text: 'follow-up' }, { id: 'waiting', text: 'still waiting' },
    ] } })
    service.active.mockResolvedValue([
      { id: 'other-run', status: 'running', assistant_message_id: assistantId },
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
    ])
    service.messages.mockResolvedValue([persisted,
      { id: 'inserted', role: 'user', content: 'follow-up' },
      { id: 'other-question', role: 'user', content: 'follow-up' },
      { id: 'later', role: 'model', content: 'still in progress' },
    ])
    await recover()
    const state = useApp.getState()
    expect(state.messagesBySession[sid].map(m => [m.id, m.status])).toEqual([['a', 'done'], ['inserted', 'done']])
    expect(state.steerRestoreBySession[sid]).toBe('still waiting')
    expect(state.runningBySession[sid]).toBeUndefined()
  })
  it('keeps an answer to our confirmed steer when the following run has no saved placeholder', async () => {
    const sid = 'batch-session'
    useApp.setState({ steerPendingBySession: { [sid]: [{ id: 'inserted', text: 'follow-up' }] } })
    service.active.mockResolvedValue([
      { id: 'other-run', status: 'running', assistant_message_id: 'not-persisted' },
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
    ])
    service.messages.mockResolvedValue([persisted,
      { id: 'inserted', role: 'user', content: 'follow-up' },
      { id: 'a2', role: 'model', content: 'last segment' },
      { id: 'other-question', role: 'user', content: 'new question' },
      { id: 'after-boundary', role: 'model', content: 'not ours' },
    ])
    await recover()
    const state = useApp.getState()
    expect(state.messagesBySession[sid].map(m => [m.id, m.status])).toEqual([
      ['a', 'done'], ['inserted', 'done'], ['a2', 'stopped'],
    ])
    expect(state.steerRestoreBySession[sid]).toBeUndefined()
  })
  it('retains a delivered steer when neither the first reply nor a reply to the steer was saved before abort', async () => {
    const sid = 'batch-session'
    useApp.setState({ steerPendingBySession: { [sid]: [{ id: 'inserted', text: 'delivered' }] } })
    service.active.mockResolvedValue([
      { id: 'other-run', status: 'done', assistant_message_id: 'unwritten' },
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
    ])
    service.messages.mockResolvedValue([
      { id: 'inserted', role: 'user', content: 'delivered' },
      { id: 'other-question', role: 'user', content: 'another turn' },
      { id: 'later', role: 'model', content: 'a different answer' },
    ])
    await recover()
    const state = useApp.getState()
    expect(state.messagesBySession[sid].map(m => [m.id, m.status])).toEqual([['inserted', 'done'], ['a', 'stopped']])
    expect(state.steerRestoreBySession[sid]).toBeUndefined()
    expect(state.runningBySession[sid]).toBeUndefined()
  })
  it('does not use a local-only draft to claim another question', async () => {
    const sid = 'batch-session'
    const draft = { id: 'draft', text: 'leave here', localOnly: true }
    // Keep the queue paused so finishing this run cannot dispatch the draft.
    useApp.setState({ steerPendingBySession: { [sid]: [draft] }, runControlBySession: { [sid]: { paused: true } } })
    service.active.mockResolvedValue([
      { id: 'other-run', status: 'queued', assistant_message_id: null },
      { id: 'batch-run', status: 'aborted', assistant_message_id: 'a' },
    ])
    service.messages.mockResolvedValue([persisted,
      { id: draft.id, role: 'user', content: draft.text },
      { id: 'later', role: 'model', content: 'not ours' },
    ])
    await recover()
    expect(useApp.getState().messagesBySession[sid].map(m => m.id)).toEqual(['a'])
    expect(useApp.getState().steerPendingBySession[sid]).toEqual([draft])
  })
  it('restores delivered files, plans and sketches while retaining runtime fields', async () => {
    useApp.getState().patchMessage('batch-session', 'a', m => ({ ...m, reasoningMs: 123, agentId: 'writer' }))
    const files = [{ name: 'report.pdf', path: 'Work/report.pdf' }]
    service.messages.mockResolvedValue([{
      ...persisted, display_files: files,
      tool_calls: [
        { id: 'p', function: { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: 'Saved plan' }) } },
        { id: 's', function: { name: 'sketch', arguments: JSON.stringify({ html: '<p>Saved</p>' }) } },
      ],
      tool_results: [{ tool_call_id: 's', content: 'Rendered' }],
    }])
    await recover()
    expect(message()).toMatchObject({ content: 'AB', status: 'done', displayFiles: files, reasoningMs: 123, agentId: 'writer',
      planProposal: 'Saved plan', sketches: [{ callId: 's', html: '<p>Saved</p>' }] })
  })
  it('accepts a file-only terminal reply', async () => {
    const files = [{ name: 'plot.png', path: 'Work/plot.png' }]
    service.messages.mockResolvedValue([{ id: 'a', role: 'model', content: null, display_files: files }])
    await recover()
    expect(message()).toMatchObject({ status: 'done', displayFiles: files })
  })
  it('settles the text, ordered parts and tool arguments together from a terminal snapshot', async () => {
    service.messages.mockResolvedValue([persisted])
    emit('token', { delta: 'A' })
    emit('tool_stream', { id: 'call_0', name: 'intelligent_ui', delta: '{"doc' })
    await recover()
    expect(service.messages).toHaveBeenCalledOnce()
    expect(message()).toMatchObject({
      content: 'AB', status: 'done',
      segments: [{ t: 'text', text: 'A' }, { t: 'tools', ids: ['call_0'] }, { t: 'text', text: 'B' }],
      toolEvents: [{ id: 'call_0', arguments: '{"document":"complete"}', done: true, result: 'Rendered' }],
    })
    emit('token', { delta: 'late' })
    await vi.advanceTimersByTimeAsync(100)
    expect(message().content).toBe('AB')
    expect(useApp.getState().runningBySession['batch-session']).toBeUndefined()
  })
  it('cannot lose the recovered tools when the watchdog reads the terminal row first', async () => {
    let finish!: (rows: unknown[]) => void
    service.messages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue([persisted])
    emit('tool_stream', { id: 'call_0', name: 'intelligent_ui', delta: '{"doc' })
    const recovery = recover()
    await vi.advanceTimersByTimeAsync(30000)
    finish([persisted])
    await recovery
    expect(message().toolEvents?.[0]).toMatchObject({ done: true, arguments: '{"document":"complete"}' })
    expect(message().segments).toEqual([{ t: 'text', text: 'A' }, { t: 'tools', ids: ['call_0'] }, { t: 'text', text: 'B' }])
  })
  it('accepts a card-only answer without requiring a text token', async () => {
    service.messages.mockResolvedValue([{ ...persisted, content: '', tool_calls: [{ ...persisted.tool_calls[0], ui_content_offset: 0 }] }])
    await recover()
    expect(message()).toMatchObject({ content: '', status: 'done', segments: [{ t: 'tools', ids: ['call_0'] }] })
  })
  it('leaves the contiguous prefix alone while active and when the snapshot is unreadable or missing', async () => {
    emit('token', { delta: 'A' })
    service.active.mockResolvedValueOnce([{ id: 'batch-run', status: 'running' }])
    await recover()
    expect(service.messages).not.toHaveBeenCalled()
    service.messages.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...persisted, role: 'user' }])
    for (let i = 0; i < 3; i++) {
      await recover()
      expect(message()).toMatchObject({ content: 'A', status: 'streaming' })
    }
    emit('token', { delta: 'B' })
    emit('done')
    expect(message().content).toBe('AB')
  })
  it('honours an explicitly replaced final answer without leaking an earlier draft into it', async () => {
    emit('token', { delta: 'discarded' })
    emit('tool_stream', { id: 'call_0', name: 'intelligent_ui', delta: 'draft' })
    service.messages.mockResolvedValue([{ id: 'a', role: 'model', content: 'Final', origin: 'refused' }])
    await recover()
    expect(message()).toMatchObject({ content: 'Final', status: 'done', refused: true })
    expect(message().segments).toBeUndefined()
    expect(message().toolEvents).toBeUndefined()
  })
  it('cannot replace a newer run with a late snapshot', async () => {
    let finish!: (rows: unknown[]) => void
    service.messages.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = recover()
    await vi.advanceTimersByTimeAsync(1)
    useApp.setState({ runningBySession: { 'batch-session': 'another' } })
    finish([persisted])
    await pending
    expect(message().content).toBe('')
    expect(message().toolEvents).toBeUndefined()
    expect(useApp.getState().runningBySession['batch-session']).toBe('another')
  })
})

describe('unconfirmed Stop', () => {
  it.each(['watchdog', 'gap', 'transport'])('allows %s recovery after cancellation fails', async path => {
    service.stop.mockRejectedValueOnce(new Error('timeout'))
    expect(await useApp.getState().stop('batch-session')).toBe(false)
    expect(message().status).toBe('streaming')
    if (path === 'gap') {
      service.messages.mockResolvedValue([{ id: 'a', role: 'model', content: 'AB' }])
      await service.subscribe.mock.calls[0][4]()
    }
    if (path === 'watchdog') await vi.advanceTimersByTimeAsync(30000)
    if (path === 'transport') {
      reject(new Error('lost stream'))
      await vi.advanceTimersByTimeAsync(1)
    }
    expect(message().status).toBe(path === 'transport' ? 'error' : 'done')
    expect(useApp.getState().runningBySession['batch-session']).toBeUndefined()
  })
})
