import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const service = vi.hoisted(() => ({ ack: vi.fn(), upload: vi.fn(), branch: vi.fn(), receipt: vi.fn(), start: vi.fn(), steer: vi.fn(), compact: vi.fn(), del: vi.fn(), list: vi.fn() }))
vi.mock('../services/agentRunService', async (original) => ({
  ...await original<typeof import('../services/agentRunService')>(),
  sendUiAck: service.ack, checkRunReceipt: service.receipt, startRun: service.start, steerRun: service.steer,
}))
vi.mock('../services/backendService', async (original) => ({
  ...await original<typeof import('../services/backendService')>(),
  uploadWorkspaceFiles:service.upload, branchSession: service.branch, compactSession: service.compact, deleteMessages: service.del, listMessages: service.list,
}))
vi.mock('../agentCommands', async original => ({
  ...await original<typeof import('../agentCommands')>(),
  runAgentCommand: async () => ({ ok: true }),
  readUiValues: () => ({}),
}))
import { bindVoiceStart, voiceStartClient } from '../services/voiceStart'
import { useChildChat } from './childChatStore'
import { CASCADE_VOICE_HINT } from '../services/voiceCascadeHint'
import { useApp } from './appStore'
import * as targets from '../services/engine/targets'
import '../tangu/store/standalone' // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)

// 运行中的 /compact、/refine 排到本轮结束后执行(Codex 同款);排在它们后面的消息也跟着排,不插队 steer。
const initial = useApp.getState()
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.stubGlobal('window', { tangu: {} })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  useApp.setState(initial, true)
  useApp.setState({ activeId: 's', tr: (key) => key, toast: vi.fn(), pushNotice: vi.fn(),
    messagesBySession: { s: [{ id: 'a', role: 'assistant', content: 'working', timestamp: 1, status: 'streaming' }] },
    runningBySession: { s: 'r' }, stoppingBySession: {},
    subscribeRun: vi.fn((sid, runId) => useApp.setState({ runningBySession: { [sid]: runId } })),
  })
  service.steer.mockResolvedValue({ ok: true, userMessageId: 'u-steer' })
  service.list.mockResolvedValue([])
  service.branch.mockResolvedValue({ id: 'backup', title: 'Previous' })
  service.start.mockResolvedValue({ runId: 'next', assistantMessageId: 'next-a', userMessageId: 'next-u' })
})
afterEach(() => { useApp.setState(initial, true); vi.useRealTimers(); vi.unstubAllGlobals() })

const queued = () => (useApp.getState().steerPendingBySession.s || []).filter((p) => p.localOnly).map((p) => p.text)

describe('queued commands while a run is active', () => {
  it('withdrawing a waiting message hands back its attachments with the text', async () => {
    const shot = { name: 'shot.png', mimeType: 'image/png', data: 'AAAA', size: 3 }
    useApp.setState({ steerPendingBySession: { s: [{ id: 'q1', text: 'look at this', attachments: [shot], localOnly: true }] } })
    const back = await useApp.getState().withdrawSteer('s', 'q1')
    expect(back).toEqual({ text: 'look at this', attachments: [shot] })
    expect(useApp.getState().steerPendingBySession.s).toEqual([])
  })

  it('queues /compact, holds later messages behind it, then compacts and sends in order after the run', async () => {
    let finishCompact!: (r: unknown) => void
    service.compact.mockImplementation(() => new Promise((resolve) => { finishCompact = resolve }))

    await useApp.getState().compact('s', 'api surface')
    expect(await useApp.getState().send('continue', [], undefined, undefined, undefined, 's')).toBe(true)
    expect(service.compact).not.toHaveBeenCalled()
    expect(service.steer).not.toHaveBeenCalled() // 排在 /compact 之后:不插进当前 run
    expect(queued()).toEqual(['/compact api surface', 'continue'])

    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    expect(service.compact).toHaveBeenCalledWith(expect.anything(), 's', expect.anything(), 'api surface')
    expect(queued()).toEqual(['continue'])
    // 压缩进行中不起新 run
    expect(service.start).not.toHaveBeenCalled()

    finishCompact({ ok: true, summarizedCount: 3 })
    await vi.advanceTimersByTimeAsync(800)
    expect(service.start).toHaveBeenCalledOnce()
    expect(service.start.mock.calls[0][1]).toMatchObject({ sessionId: 's', message: 'continue' })
    expect(queued()).toEqual([])
  })

  it('keeps both /compact requests at different positions and sends a plain "/compact" text as a message', async () => {
    service.compact.mockResolvedValue({ ok: true })
    await useApp.getState().compact('s')
    await useApp.getState().send('more work', [], undefined, undefined, undefined, 's')
    await useApp.getState().compact('s')
    await useApp.getState().compact('s') // 相邻重复点击只留一条
    await useApp.getState().send('/compact', [], undefined, undefined, undefined, 's') // 实时转写等调用方:正文恰好是 /compact 的普通消息
    expect(queued()).toEqual(['/compact', 'more work', '/compact', '/compact'])
    expect((useApp.getState().steerPendingBySession.s || []).map((p) => p.kind)).toEqual(['compact', undefined, 'compact', undefined])
  })

  it('does not let a new message overtake a queued message whose startRun is still in flight', async () => {
    let resolveStart!: (r: unknown) => void
    service.start.mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve }))
    useApp.setState({ steerPendingBySession: { s: [{ id: 'q1', text: 'first', localOnly: true }] } })
    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start).toHaveBeenCalledOnce()
    await useApp.getState().send('second', [], undefined, undefined, undefined, 's')
    expect(service.start).toHaveBeenCalledOnce() // 在途期间不抢跑
    expect(queued()).toEqual(['second'])
    resolveStart({ runId: 'next', assistantMessageId: 'next-a', userMessageId: 'next-u' })
    await vi.advanceTimersByTimeAsync(0)
    expect(useApp.getState().runningBySession.s).toBe('next')
    expect(queued()).toEqual(['second']) // 等 next 收尾再发
  })

  it('puts a failed queued send back at the head and retries it before newer messages', async () => {
    service.receipt.mockResolvedValueOnce(false)
    service.start.mockRejectedValueOnce(new Error('offline'))
    useApp.setState({ steerPendingBySession: { s: [{ id: 'q1', text: 'first', localOnly: true }, { id: 'q2', text: 'second', localOnly: true }] } })
    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(queued()).toEqual(['first', 'second'])
    expect(useApp.getState().runningBySession.s).toBeUndefined()
    await useApp.getState().send('third', [], undefined, undefined, undefined, 's') // 空闲时有队 → 入队并重试队首
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start).toHaveBeenCalledTimes(2)
    expect(service.start.mock.calls[1][1]).toMatchObject({ message: 'first', requestId: service.start.mock.calls[0][1].requestId })
    expect(queued()).toEqual(['second', 'third'])
  })

  it('releases the dispatch lock if a queued startRun hangs, so the queue is not wedged', async () => {
    service.start.mockImplementationOnce(() => new Promise(() => {})) // 永不返回
    useApp.setState({ steerPendingBySession: { s: [{ id: 'q1', text: 'first', localOnly: true }, { id: 'q2', text: 'second', localOnly: true }] } })
    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(service.start).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(service.start).toHaveBeenCalledTimes(2)
    expect(service.start.mock.calls[1][1]).toMatchObject({ message: 'second' })
  })

  it('queues /retry while running and reruns the last user message once the run ends', async () => {
    service.list.mockResolvedValue([{ id: 'u1', role: 'user', content: 'fix the bug' }])
    service.del.mockResolvedValue({ ok: true })
    useApp.setState({ messagesBySession: { s: [
      { id: 'u1', role: 'user', content: 'fix the bug', timestamp: 1, status: 'done' },
      { id: 'a', role: 'assistant', content: 'working', timestamp: 2, status: 'streaming' },
    ] } })
    await useApp.getState().retry('s')
    expect(queued()).toEqual(['/retry'])
    expect(service.del).not.toHaveBeenCalled()
    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.del).toHaveBeenCalledWith(expect.anything(), 's', ['u1', 'a'])
    expect(service.start).toHaveBeenCalledOnce()
    expect(service.start.mock.calls[0][1]).toMatchObject({ message: 'fix the bug' })
    expect(queued()).toEqual([])
  })

  it('an idle /retry holds the dispatch lock, so /compact during its delete waits instead of racing the resend', async () => {
    service.list.mockResolvedValue([{ id: 'u1', role: 'user', content: 'again' }])
    let finishDelete!: (r: unknown) => void
    service.del.mockImplementation(() => new Promise((resolve) => { finishDelete = resolve }))
    service.compact.mockResolvedValue({ ok: true })
    useApp.setState({ runningBySession: {}, messagesBySession: { s: [
      { id: 'u1', role: 'user', content: 'again', timestamp: 1, status: 'done' },
      { id: 'a', role: 'assistant', content: 'meh', timestamp: 2, status: 'done' },
    ] } })
    await useApp.getState().retry('s')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.del).toHaveBeenCalledOnce()
    expect(queued()).toEqual([]) // 空闲:当场出队
    await useApp.getState().compact('s')
    expect(service.compact).not.toHaveBeenCalled() // 重试还在途:压缩排队
    expect(queued()).toEqual(['/compact'])
    finishDelete({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start).toHaveBeenCalledOnce()
    expect(service.compact).not.toHaveBeenCalled() // 重发起了 run,压缩等这一轮收尾
  })

  it('still steers plain messages when nothing is queued, but queues /refine', async () => {
    await useApp.getState().send('look here', [], undefined, undefined, undefined, 's')
    expect(service.steer).toHaveBeenCalledOnce()
    await useApp.getState().send('/refine tone', [], undefined, undefined, undefined, 's')
    expect(service.steer).toHaveBeenCalledOnce()
    expect(queued()).toEqual(['/refine tone'])
  })
})

// 「另起话题」(11-08):运行中带 newTopic 的这条走 steer 并把旗子带给引擎;普通插话不带;没在跑就是普通起 run(旗子作废)
describe('new topic while a run is active', () => {
  it('passes newTopic to the steer request only when asked', async () => {
    await useApp.getState().send('plain steer', [], undefined, undefined, undefined, 's')
    await useApp.getState().send('ssh port?', [], undefined, undefined, undefined, 's', false, true, { newTopic: true })
    expect(service.steer).toHaveBeenCalledTimes(2)
    expect(service.steer.mock.calls[0][2]).toEqual({ message: 'plain steer', attachments: [] })
    expect(service.steer.mock.calls[1][2]).toEqual({ message: 'ssh port?', attachments: [], newTopic: true })
  })

  // 输入框参数行(composer.make)的设置跟着那一条走
  const film = { kind: 'video' as const, video: { seconds: 8, ratio: '9:16' } }
  it('sends the composer settings with a steer and leaves them out when there are none', async () => {
    await useApp.getState().send('shorter', [], undefined, undefined, undefined, 's', false, true, { make: film })
    expect(service.steer.mock.calls[0][2]).toMatchObject({ message: 'shorter', make: film })
    expect(useApp.getState().steerPendingBySession.s[0].make).toEqual(film)
    await useApp.getState().send('and warmer', [], undefined, undefined, undefined, 's')
    expect(service.steer.mock.calls[1][2]).not.toHaveProperty('make')
  })

  it('a queued message runs with the settings it was queued with, also after a failed send', async () => {
    service.receipt.mockResolvedValueOnce(false)
    service.start.mockRejectedValueOnce(new Error('offline'))
    useApp.setState({ steerPendingBySession: { s: [{ id: 'q1', text: 'first', localOnly: true }] } })
    await useApp.getState().send('a clip', [], undefined, undefined, undefined, 's', false, true, { make: film })
    useApp.setState((s) => ({ steerPendingBySession: { s: s.steerPendingBySession.s.slice(1) } }))
    useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start.mock.calls[0][1]).toMatchObject({ message: 'a clip', make: film })
    await useApp.getState().send('next', [], undefined, undefined, undefined, 's')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start.mock.calls[1][1]).toMatchObject({ message: 'a clip', make: film })
    expect(useApp.getState().messagesBySession.s.find((m) => m.content === 'a clip')?.make).toEqual(film)
  })

  it('an edited or retried message goes out with its own settings', async () => {
    useApp.setState({ runningBySession: {}, messagesBySession: { s: [
      { id: 'u', role: 'user', content: 'a clip', timestamp: 1, status: 'done', make: film }, { id: 'a', role: 'assistant', content: 'here', timestamp: 2, status: 'done' },
    ] } })
    service.del.mockResolvedValue({ success: true })
    void useApp.getState().truncateAndResend(0, 'a longer clip', [], 's')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start.mock.calls[0][1]).toMatchObject({ message: 'a longer clip', make: film })
  })

  it('falls back to a plain new run when the run already ended (409)', async () => {
    service.steer.mockResolvedValueOnce({ ok: false, reason: 'not_active' })
    expect(await useApp.getState().send('ssh port?', [], undefined, undefined, undefined, 's', false, true, { newTopic: true })).toBe(true)
    expect(service.start).toHaveBeenCalledOnce()
    expect(service.start.mock.calls[0][1]).toMatchObject({ sessionId: 's', message: 'ssh port?' })
    expect(service.start.mock.calls[0][1]).not.toHaveProperty('newTopic')
  })
})

it('pins the retry at click time and keeps a review copy when a newer question arrives', async () => {
  const original = { id: 'u', role: 'user' as const, content: 'first', timestamp: 1, status: 'done' as const }
  useApp.setState({ messagesBySession: { s: [original, ...useApp.getState().messagesBySession.s] } })
  await useApp.getState().retry('s')
  useApp.setState({ messagesBySession: { s: [...useApp.getState().messagesBySession.s, { ...original, id: 'u2', content: 'second' }] } })
  useApp.getState().reduceEvent('s', 'r', { current: 'a' }, { seq: 1, type: 'done', payload: { content: 'ok' } })
  await vi.advanceTimersByTimeAsync(0)
  expect(service.del).not.toHaveBeenCalled()
  expect(service.start).not.toHaveBeenCalled()
  expect(useApp.getState().failedBySession.s[0].text).toBe('first')
})

it('keeps an unknown receipt for review and never resends an accepted request', async () => {
  useApp.setState({ runningBySession: {}, messagesBySession: {}, pollSession: vi.fn() })
  service.start.mockRejectedValueOnce(new TypeError('fetch failed'))
  await useApp.getState().send('hello', [], undefined, undefined, undefined, 's', false, true)
  const failed = useApp.getState().failedBySession.s[0]
  service.receipt.mockResolvedValueOnce(null).mockResolvedValueOnce(true)
  await useApp.getState().retryFailed('s', failed.id)
  expect(useApp.getState().failedBySession.s).toHaveLength(1)
  await useApp.getState().retryFailed('s', failed.id)
  expect(service.receipt).toHaveBeenCalledWith(expect.anything(), 's', service.start.mock.calls[0][1].requestId, undefined)
  expect(useApp.getState().failedBySession.s).toHaveLength(0)
  expect(service.start).toHaveBeenCalledOnce()
})

it('retries a failed empty response once without deleting or duplicating the user row', async () => {
  const attachments = [{ name: 'note', mimeType: 'text/plain', data: 'QQ==', size: 1 }]
  useApp.setState({ runningBySession: {}, messagesBySession: {} })
  await useApp.getState().send('first', attachments, undefined, ['skill'], undefined, 's')
  service.list.mockResolvedValue([{ id: 'next-u', role: 'user', content: 'first' }])
  service.start.mockResolvedValue({ runId: 'r2', userMessageId: 'next-u', assistantMessageId: 'a2' })
  useApp.setState({ runningBySession: {}, messagesBySession: { s: useApp.getState().messagesBySession.s.map(m => m.role === 'assistant' ? { ...m, status: 'error' } : m) } })
  await Promise.all([useApp.getState().retry('s'), useApp.getState().retry('s')])
  await vi.advanceTimersByTimeAsync(0)
  expect(service.start).toHaveBeenCalledTimes(2)
  expect(service.start.mock.calls[1][1]).toMatchObject({ retryOf: 'next', message: 'first', attachments, agentConfig: { requestedSkillIds: ['skill'] } })
  expect(service.del).not.toHaveBeenCalled()
  expect(useApp.getState().messagesBySession.s.map(m => m.id)).toEqual(['next-u', 'a2'])
})

it('keeps the original intent through three errors, a successful fourth run and a failed follow-up', async () => {
  useApp.setState({ runningBySession: {}, messagesBySession: {} })
  let n = 0
  service.start.mockImplementation(async (_target, params) => {
    n++
    return { runId: 'r' + n, assistantMessageId: 'a' + n, userMessageId: params.message === 'hello' ? 'u1' : 'u2' }
  })
  const failAndRetry = async (attempt: number, userId: string) => {
    service.list.mockResolvedValue([{ id: userId, role: 'user' }])
    useApp.getState().reduceEvent('s', 'r' + attempt, { current: 'a' + attempt }, { seq: 1, type: 'error', payload: { error: 'unavailable' } })
    await useApp.getState().retry('s')
    useApp.setState({ activeId: 'other' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.start.mock.calls[attempt][1]).toMatchObject({ sessionId: 's', retryOf: 'r' + attempt })
    expect(useApp.getState().messagesBySession.other).toBeUndefined()
    useApp.setState({ activeId: 's' })
  }
  await useApp.getState().send('hello', [], undefined, undefined, undefined, 's')
  for (const attempt of [1, 2, 3]) await failAndRetry(attempt, 'u1')
  useApp.getState().reduceEvent('s', 'r4', { current: 'a4' }, { seq: 1, type: 'done', payload: { content: 'hello back' } })
  await useApp.getState().send('follow-up', [], undefined, undefined, undefined, 's')
  await failAndRetry(5, 'u2')
  expect(service.start.mock.calls.map(c => c[1].message)).toEqual(['hello', 'hello', 'hello', 'hello', 'follow-up', 'follow-up'])
  expect(new Set(service.start.mock.calls.map(c => c[1].requestId)).size).toBe(6)
  expect(useApp.getState().messagesBySession.s.map(m => m.id)).toEqual(['u1', 'a4', 'u2', 'a6'])
  expect(service.del).not.toHaveBeenCalled()
})

describe('pinned retry with only the user message persisted', () => {
  const user = { id: 'u', role: 'user' as const, content: 'first', timestamp: 1, status: 'done' as const,
    attachments: [{ name: 'note', mimeType: 'text/plain', data: 'QQ==', size: 1 }] }
  beforeEach(() => {
    useApp.setState({ runningBySession: {}, messagesBySession: { s: [user] } })
    service.list.mockResolvedValue([user])
  })

  it('backs up the user before DELETE and leaves a changed conversation alone while awaiting its response', async () => {
    let finish!: () => void
    service.del.mockImplementation(() => new Promise(resolve => { finish = () => resolve({ ok: true, deleted: 1 }) }))
    await useApp.getState().retry('s')
    await vi.advanceTimersByTimeAsync(0)
    const newer = { ...user, id: 'u2', content: 'second', timestamp: 2 }
    useApp.setState({ messagesBySession: { s: [user, newer] } })
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.branch).toHaveBeenCalledWith(expect.anything(), 's', 'u', 'chat.oldVersion', 'u')
    expect(service.branch.mock.invocationCallOrder[0]).toBeLessThan(service.del.mock.invocationCallOrder[0])
    expect(useApp.getState().sessions.some(s => s.id === 'backup')).toBe(true)
    expect(useApp.getState().messagesBySession.s).toEqual([user, newer])
    expect(service.start).not.toHaveBeenCalled()
  })

  it.each(['branch', 'delete'])('does not apply results to a new target after %s starts', async phase => {
    const initialTarget = targets.targetForSession('s')
    const target = vi.spyOn(targets, 'targetForSession').mockReturnValue(initialTarget)
    try {
      const switchTarget = () => target.mockReturnValue({ ...initialTarget, base: 'https://other.test' })
      if (phase === 'branch') service.branch.mockImplementation(async () => { switchTarget(); return { id: 'old-target-backup' } })
      else service.del.mockImplementation(async () => { switchTarget(); return { ok: true, deleted: 1 } })
      await useApp.getState().retry('s')
      await vi.advanceTimersByTimeAsync(0)
      expect(service.branch).toHaveBeenCalledOnce()
      expect(service.del).toHaveBeenCalledTimes(phase === 'branch' ? 0 : 1)
      expect(useApp.getState().sessions.some(s => s.id === 'old-target-backup')).toBe(false)
      expect(useApp.getState().messagesBySession.s).toEqual([user])
      expect(service.start).not.toHaveBeenCalled()
    } finally { target.mockRestore() }
  })

  it.each(['unavailable', 'missing'])('does not delete without a verified backup (%s)', async reason => {
    if (reason === 'missing') service.list.mockResolvedValue([])
    else service.branch.mockRejectedValue(new Error('unavailable'))
    await useApp.getState().retry('s')
    await vi.advanceTimersByTimeAsync(0)
    expect(service.del).not.toHaveBeenCalled()
    expect(service.start).not.toHaveBeenCalled()
    expect(useApp.getState().messagesBySession.s).toEqual([user])
  })
})

it('queries a lost retry receipt with the failed run and the original request id', async () => {
  useApp.setState({ runningBySession: {}, messagesBySession: {}, pollSession: vi.fn() })
  service.start.mockRejectedValueOnce(new TypeError('offline'))
  await useApp.getState().send('first', [], undefined, undefined, undefined, 's', false, true, { retryOf: 'failed-run' })
  const failed = useApp.getState().failedBySession.s[0]
  service.receipt.mockResolvedValueOnce(true)
  await useApp.getState().retryFailed('s', failed.id)
  expect(service.receipt).toHaveBeenCalledWith(expect.anything(), 's', failed.requestId, 'failed-run')
  expect(service.start).toHaveBeenCalledOnce()
  expect(useApp.getState().failedBySession.s).toHaveLength(0)
})

it.each([true,false])('retains input when workspace save fails (running=%s)',async running=>{
  if(!running)useApp.setState({runningBySession:{}})
  const files=[{name:'material.txt',size:3,mimeType:'text/plain',data:'QUJD'}]
  const send=()=>useApp.getState().send('please review',[],files,undefined,undefined,'s')
  service.upload.mockResolvedValueOnce({success:true,saved:0,total:1,errors:['docker ps: timeout']})
  expect(await send()).toBe(false)
  expect(service.start).not.toHaveBeenCalled()
  expect(service.steer).not.toHaveBeenCalled()
  expect(useApp.getState().toast).toHaveBeenCalledWith('app.workspaceUploadFail',true)
  service.upload.mockResolvedValueOnce({success:true,saved:1,total:1,errors:[]})
  expect(await send()).toBe(true)
  expect(running?service.steer:service.start).toHaveBeenCalledTimes(1)
})


it('31 delivers a voice start receipt through the sending window and subscribes it as owner', async () => {
  useApp.setState({ runningBySession: {} })
  vi.useRealTimers()
  const owner = bindVoiceStart('s', async (text, requestId) => {
    let receipt = ''
    await useApp.getState().send(text, [], undefined, undefined, undefined, 's', false, false,
      { requestId, voiceStarted: id => { receipt = id } })
    return receipt
  })
  expect(await voiceStartClient(owner)('hello', 'voice-request-0001')).toBe('next')
  expect(service.start.mock.calls[0][1]).toMatchObject({ ephemeralHint: CASCADE_VOICE_HINT, voiceCall: true })
  expect(useApp.getState().subscribeRun).toHaveBeenCalledWith('s', 'next', 'next-a', true)
  useApp.getState().reduceEvent('s', 'next', { current: 'next-a' }, {
    seq: 1, type: 'ui_cmd', payload: { id: 'show-settings', ackId: 'voice-ack' },
  })
  await vi.waitFor(() => expect(service.ack).toHaveBeenCalledWith(expect.anything(), 'next', 'voice-ack', expect.objectContaining({ ok: true })))
})

it('32 uses current child model, media defaults and vision policy in chat calls', async () => {
  const previous = useChildChat.getState()
  useChildChat.setState({ sessions: { s: { model_id: 'child' } as any } })
  try {
    const cfg = { ...initial.cfg, modelId: 'global', imageModelId: 'image', visionModelId: 'vision', visionMode: 'always' as const }
    useApp.setState({ runningBySession: {}, cfg, desktopConfig: { ...initial.desktopConfig, videoModelId: 'video' } as any })
    const voice = useApp.getState().voiceRunParams('s', true)
    expect(voice).toMatchObject({ modelId: 'child', agentConfig: {
      imageModelId: 'image', videoModelId: 'video', visionModelId: 'vision', visionMode: 'always',
    } })
    useChildChat.setState({ sessions: {} })
    useApp.setState({ cfg: { ...cfg, modelId: 'changed' } })
    expect(useApp.getState().voiceRunParams('s', true).modelId).toBe('changed')
  } finally { useChildChat.setState(previous, true) }
})

it('6 the opener cancels a pending receipt after Mini closes', async () => {
  vi.useRealTimers()
  let finish!: (id: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const abort = vi.fn()
  const channel = bindVoiceStart('late-session', () => pending, abort)
  const observer = new BroadcastChannel(channel)
  const closed = new Promise<void>(resolve => {
    observer.onmessage = ({ data }) => { if (data.closed) resolve() }
  })
  try {
    const start = voiceStartClient(channel)
    const receipt = start('do this', 'voice-request-0002')
    start.close?.()
    await closed
    finish('late')
    await receipt
    expect(abort).toHaveBeenCalledWith('late')
  } finally { observer.close() }
})
