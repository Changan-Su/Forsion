// HTML 卡渲染回执的客户端一侧(#1089):只有直播中的卡回报、先看得见的补发、每个 phase 一次、终态只一个、cancelled 晚发可被顶掉。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CANCEL_DELAY_MS, forgetSketchRun, markLiveSketch, reportSketchReceipt, resetSketchReceiptsForTest, setSketchReceiptSink, sketchReceiptKey, watchSketchEdit } from './sketchReceipts'

const run = { runId: 'r1', sessionId: 's1' }
/** 测试里键就是调用 id(真实的键带会话:消息前缀,见最后一条) */
const live = (key: string, r: { runId: string; sessionId: string } = run): void => markLiveSketch(key, { ...r, callId: key })
let sent: Array<{ runId: string; callId: string; body: any }>

beforeEach(() => {
  resetSketchReceiptsForTest()
  sent = []
  setSketchReceiptSink((r, callId, body) => { sent.push({ runId: r.runId, callId, body }) })
})
afterEach(() => { vi.useRealTimers(); resetSketchReceiptsForTest() })

describe('sketchReceipts', () => {
  it('never posts for cards that are not live (history, notes, other windows)', () => {
    reportSketchReceipt('hist', 'ready', { rev: 0 })
    reportSketchReceipt('hist', 'error', { stage: 'syntax' })
    reportSketchReceipt('note-sketch', 'first-visible', { rev: 0 })
    expect(sent).toEqual([])
  })

  it('posts each phase once and only one terminal phase per card', () => {
    live('c1', run)
    reportSketchReceipt('c1', 'first-visible', { rev: 0 })
    reportSketchReceipt('c1', 'first-visible', { rev: 0 })
    reportSketchReceipt('c1', 'error', { stage: 'runtime', message: 'boom', count: 2, rev: 0 })
    reportSketchReceipt('c1', 'ready', { rev: 0 })
    reportSketchReceipt('c1', 'error', { stage: 'syntax' })
    expect(sent.map((s) => s.body.phase)).toEqual(['first-visible', 'error'])
    expect(sent[1]).toEqual({ runId: 'r1', callId: 'c1', body: { phase: 'error', stage: 'runtime', message: 'boom', count: 2, rev: 0 } })
  })

  it('buffers first-visible seen before the tool result and flushes it with beforeAccept', () => {
    reportSketchReceipt('c2', 'first-visible', { rev: 0 })
    expect(sent).toEqual([])
    live('c2', run)
    expect(sent).toEqual([{ runId: 'r1', callId: 'c2', body: { phase: 'first-visible', rev: 0, beforeAccept: true } }])
    live('c2', run) // 重复标记不重发
    expect(sent).toHaveLength(1)
  })

  it('keeps the early buffer bounded', () => {
    for (let i = 0; i < 60; i++) reportSketchReceipt(`e${i}`, 'first-visible', { rev: 0 })
    live('e0', run) // 最早的已被挤掉
    live('e59', run)
    expect(sent.map((s) => s.callId)).toEqual(['e59'])
  })

  it('bounds and filters the fields it sends', () => {
    live('c3', run)
    reportSketchReceipt('c3', 'error', { stage: 'x'.repeat(40), message: 'm'.repeat(1000), count: 1e6, rev: 1.7, blank: 'yes' as any, extra: 1 } as any)
    expect(sent[0].body).toEqual({ phase: 'error', stage: 'x'.repeat(16), message: 'm'.repeat(300), count: 99, rev: 1 })
  })

  it('sends cancelled late, and a terminal phase from a remounted card wins over it', () => {
    vi.useFakeTimers()
    live('c4', run)
    reportSketchReceipt('c4', 'cancelled', { rev: 0 })
    expect(sent).toEqual([])
    reportSketchReceipt('c4', 'ready', { rev: 0 })
    vi.advanceTimersByTime(CANCEL_DELAY_MS + 10)
    expect(sent.map((s) => s.body.phase)).toEqual(['ready'])
    live('c5', run)
    reportSketchReceipt('c5', 'cancelled', { rev: 0 })
    vi.advanceTimersByTime(CANCEL_DELAY_MS + 10)
    expect(sent.map((s) => s.body.phase)).toEqual(['ready', 'cancelled'])
  })

  it('cancels a pending edit when its final view leaves, before the ordinary iframe grace period', async () => {
    vi.useFakeTimers()
    markLiveSketch('edit', { ...run, callId: 'edit' }, true)
    const leave = watchSketchEdit('edit', false)!
    const other = watchSketchEdit('edit', false)!
    leave()
    reportSketchReceipt('edit', 'cancelled')
    await vi.advanceTimersByTimeAsync(CANCEL_DELAY_MS + 1)
    expect(sent).toHaveLength(0)
    other()
    await Promise.resolve()
    reportSketchReceipt('edit', 'ready')
    expect(sent.map(s => s.body.phase)).toEqual(['cancelled'])
  })

  it('keeps a same-commit replacement and a view mounted before tool acceptance alive', async () => {
    vi.useFakeTimers()
    const leave = watchSketchEdit('edit', false)!
    markLiveSketch('edit', { ...run, callId: 'edit' }, true)
    await vi.advanceTimersByTimeAsync(CANCEL_DELAY_MS + 1)
    leave()
    const replacement = watchSketchEdit('edit', false)!
    await Promise.resolve()
    reportSketchReceipt('edit', 'ready')
    replacement()
    await Promise.resolve()
    expect(sent.map(s => s.body.phase)).toEqual(['ready'])
  })

  it('cancels an already superseded edit and one that never mounts, without posting for history or finished runs', async () => {
    vi.useFakeTimers()
    for (const key of ['superseded', 'absent', 'finished']) markLiveSketch(key, { ...run, runId: key, callId: key }, true)
    watchSketchEdit('history', false)!()
    watchSketchEdit('superseded', true)
    watchSketchEdit('finished', false)!()
    forgetSketchRun('finished')
    await Promise.resolve()
    expect(sent.map(s => s.callId)).toEqual(['superseded'])
    await vi.advanceTimersByTimeAsync(CANCEL_DELAY_MS + 1)
    expect(sent.map(s => [s.callId, s.body.phase])).toEqual([['superseded', 'cancelled'], ['absent', 'cancelled']])
  })

  it('forgets a finished run: later reports and pending cancels go nowhere', () => {
    vi.useFakeTimers()
    live('c6', run)
    live('c7', { runId: 'r2', sessionId: 's1' })
    reportSketchReceipt('c6', 'cancelled')
    forgetSketchRun('r1')
    vi.advanceTimersByTime(CANCEL_DELAY_MS + 10)
    reportSketchReceipt('c6', 'ready')
    reportSketchReceipt('c7', 'ready')
    expect(sent.map((s) => [s.callId, s.body.phase])).toEqual([['c7', 'ready']])
  })

  it('swallows sink failures', () => {
    setSketchReceiptSink(() => { throw new Error('offline') })
    live('c8', run)
    expect(() => reportSketchReceipt('c8', 'ready')).not.toThrow()
  })

  it('keys receipts by the card\'s message as well as the call id (providers that omit ids reuse call_0)', () => {
    const liveKey = sketchReceiptKey('s1:m2', 'call_0')
    markLiveSketch(liveKey, { ...run, callId: 'call_0' })
    reportSketchReceipt(sketchReceiptKey('s1:m1', 'call_0'), 'error', { stage: 'runtime', rev: 0 }) // 同会话的历史卡
    reportSketchReceipt(sketchReceiptKey('s1:m1', 'call_0'), 'cancelled', { rev: 0 })
    expect(sent).toEqual([])
    reportSketchReceipt(liveKey, 'ready', { rev: 0 })
    expect(sent).toEqual([{ runId: 'r1', callId: 'call_0', body: { phase: 'ready', rev: 0 } }])
    reportSketchReceipt('', 'error', { stage: 'runtime' }) // 没有所属消息的卡(笔记块)
    expect(sent).toHaveLength(1)
  })
})
