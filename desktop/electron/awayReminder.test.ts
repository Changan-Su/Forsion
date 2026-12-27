import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createAwayReminder, noticeClient } from './awayReminder'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000) })
afterEach(() => { vi.useRealTimers() })
const advance = (seconds = 0) => vi.advanceTimersByTimeAsync(seconds * 1000)
function item(id: string, sessionId = id, age = 0) {
  return { id, sessionId, createdAt: new Date(Date.now() - 1000 * age).toISOString(), remote: null }
}
function harness() {
  const start = Date.now()
  const state = { available: true, enabled: true, locked: false, locale: 'zh' as 'zh' | 'en', phone: false }
  const idle = vi.fn(() => (Date.now() - start) / 1000 + 180)
  const status = vi.fn(async () => ({ enabled: state.enabled, available: state.available }))
  const force = vi.fn()
  const send = vi.fn(async (_body: unknown) => true)
  const reminder = createAwayReminder({
    status, send, idleSeconds: idle, isLocked: () => state.locked, force,
    hasPhone: async () => state.phone, locale: () => state.locale, deviceName: async () => 'Study Mac',
    now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id as NodeJS.Timeout),
  })
  return { reminder, state, idle, status, force, send }
}

it('counts sessions at send time and sends only the device, count, UI locale and phone flag', async () => {
  const { reminder, state, send, force } = harness()
  const first = { ...item('a', 'work'), sessionTitle: 'private', tool: 'secret', kind: 'plan' }
  reminder.pending([first])
  await advance(50)
  expect(force).toHaveBeenLastCalledWith('away-reminder', true)
  state.locale = 'en'
  state.phone = true
  reminder.pending([first, item('b', 'work'), item('c', 'work'), item('d'), { ...item('e'), remote: {} }, item('f', '')])
  await advance(9)
  expect(send).not.toHaveBeenCalled()
  await advance(1)
  expect(send).toHaveBeenCalledExactlyOnceWith({ count: 2, deviceName: 'Study Mac', locale: 'en', hasPhone: true })
  expect(force).toHaveBeenLastCalledWith('away-reminder', false)
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores channel-originated prompts, including those with remote null', async () => {
  const { reminder, status, send } = harness()
  reminder.pending([{ ...item('a'), channel: 'chat' }])
  await advance(180)
  expect(status).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('does not keep a timer or read idle time with no local sessions', async () => {
  const { reminder, idle } = harness()
  reminder.pending([item('a', ' '), { ...item('b'), remote: { via: 'lan' } }])
  reminder.screen(true)
  await advance(300)
  expect(idle).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for the user to leave even when the task has been waiting longer', async () => {
  const { reminder, idle, send } = harness()
  idle.mockReturnValue(179)
  reminder.pending([item('a')])
  await advance(190)
  expect(send).not.toHaveBeenCalled()
  idle.mockReturnValue(180)
  await advance(10)
  expect(send).toHaveBeenCalledTimes(1)
})

it('treats unknown idle as present unless a lock lasts a full minute', async () => {
  const { reminder, idle, send } = harness()
  idle.mockImplementation(() => { throw new Error('no sensor') })
  reminder.pending([item('a')])
  await advance(200)
  expect(send).not.toHaveBeenCalled()
  reminder.screen(true)
  await advance(59)
  expect(send).not.toHaveBeenCalled()
  await advance(1)
  expect(send).toHaveBeenCalledTimes(1)
})

it('exposes the same pure away decision used by the reminder loop', async () => {
  const { reminder, idle } = harness()
  idle.mockReturnValue(179)
  expect(reminder.isAway()).toBe(false)
  idle.mockReturnValue(180)
  expect(reminder.isAway()).toBe(true)
  idle.mockImplementation(() => { throw new Error('no sensor') })
  reminder.screen(true)
  await advance(59)
  expect(reminder.isAway()).toBe(false)
  await advance(1)
  expect(reminder.isAway()).toBe(true)
})

it('marks the entire batch once, including young prompts, until each is removed', async () => {
  const { reminder, send } = harness()
  const items = [item('a', 'work', 60), item('b')]
  reminder.pending(items)
  await advance()
  reminder.pending(null)
  reminder.pending([items[1]])
  await advance(3600)
  expect(send).toHaveBeenCalledTimes(1)
  reminder.pending([])
  reminder.pending([item('b')])
  await advance(60)
  expect(send).toHaveBeenCalledTimes(2)
})

it('limits the same absence to one every 30 minutes even across an empty queue', async () => {
  const { reminder, send } = harness()
  reminder.pending([item('a', 'a', 60)])
  await advance()
  reminder.pending([])
  await advance(30)
  reminder.pending([item('b')])
  await advance(1769)
  expect(send).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(send).toHaveBeenCalledTimes(2)
})

it('resets only the cooldown on return and counts old and new sessions on the next departure', async () => {
  const { reminder, idle, send } = harness()
  const old = item('a', 'work', 60)
  reminder.pending([old])
  await advance()
  idle.mockReturnValue(1)
  reminder.pending([old, item('b')])
  await advance(60)
  idle.mockReturnValue(180)
  await advance(10)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2 }))
  reminder.screen(true)
  idle.mockReturnValue(0)
  reminder.screen(false)
  reminder.pending([old])
  await advance(2000)
  expect(send).toHaveBeenCalledTimes(2)
})

it('releases forced wake after five minutes even if the user has not left', async () => {
  const { reminder, idle, force, send } = harness()
  idle.mockReturnValue(0)
  reminder.pending([item('a')])
  await advance(299)
  expect(force).toHaveBeenLastCalledWith('away-reminder', true)
  await advance(1)
  expect(force).toHaveBeenLastCalledWith('away-reminder', false)
  idle.mockReturnValue(180)
  await advance(10)
  expect(send).toHaveBeenCalledTimes(1)
  expect(force).toHaveBeenCalledTimes(2)
})

it.each(['disabled', 'estop', 'unavailable', 'removed', 'offline', 'stopped'])('releases wake when %s', async reason => {
  const { reminder, state, send, force } = harness()
  reminder.pending([item('a')])
  await advance(5)
  expect(force).toHaveBeenCalledExactlyOnceWith('away-reminder', true)
  if (reason === 'disabled') { state.enabled = false; reminder.settingsChanged() }
  if (reason === 'estop') { state.locked = true; reminder.refresh() }
  if (reason === 'unavailable') { state.available = false; reminder.refresh() }
  if (reason === 'removed') reminder.pending([])
  if (reason === 'offline') reminder.pending(null)
  if (reason === 'stopped') reminder.stop()
  await advance()
  expect(force).toHaveBeenLastCalledWith('away-reminder', false)
  await advance(120)
  expect(send).not.toHaveBeenCalled()
})

it('never blocks sleep without a usable channel or with unreadable settings', async () => {
  const { reminder, state, status, send, force } = harness()
  state.available = false
  reminder.pending([item('a')])
  await advance(90)
  status.mockRejectedValue(new Error('unreadable'))
  state.available = true
  await advance(120)
  expect(send).not.toHaveBeenCalled()
  expect(force).not.toHaveBeenCalled()
})

it('a failed attempt leaves the prompt eligible and can never overlap another send', async () => {
  const { reminder, send } = harness()
  let finish!: (ok: boolean) => void
  send.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  reminder.pending([item('a', 's', 60)])
  await advance()
  reminder.refresh()
  await advance(500)
  expect(send).toHaveBeenCalledTimes(1)
  finish(false)
  await advance(50)
  expect(send).toHaveBeenCalledTimes(1)
  await advance(10)
  expect(send).toHaveBeenCalledTimes(2)
})

it('backs off when sending keeps failing', async () => {
  const { reminder, send } = harness()
  send.mockResolvedValue(false)
  reminder.pending([item('a', 's', 60)])
  await advance(600)
  expect(send).toHaveBeenCalledTimes(4) // 0, 1, 3 and 7 minutes
  reminder.settingsChanged()
  await advance()
  expect(send).toHaveBeenCalledTimes(5)
  reminder.pending([])
  reminder.pending([item('b', 's', 60)])
  await advance()
  expect(send).toHaveBeenCalledTimes(6)
})

it('does not poll while disabled and resumes on a settings change', async () => {
  const { reminder, state, force, idle, send } = harness()
  state.enabled = false
  reminder.pending([item('a')])
  await advance(90)
  expect(vi.getTimerCount()).toBe(0)
  expect(force).not.toHaveBeenCalled()
  expect(idle).not.toHaveBeenCalled()
  state.enabled = true
  reminder.settingsChanged()
  await advance()
  expect(send).toHaveBeenCalledExactlyOnceWith({ count: 1, locale: 'zh', deviceName: 'Study Mac', hasPhone: false })
})

it('does not turn a fresh arrival during delivery into a receipt for the previous batch', async () => {
  const { reminder, send } = harness()
  const a = item('a', 's', 60)
  let finish!: (ok: boolean) => void
  send.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  reminder.pending([a])
  await advance()
  reminder.pending([a, item('b')])
  finish(true)
  await advance(1800)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2 }))
})

it('detects a return between two batches without polling in the gap', async () => {
  const { reminder, idle, send } = harness()
  reminder.pending([item('a', 's', 60)])
  await advance()
  reminder.pending([])
  idle.mockClear()
  await advance(600)
  expect(idle).not.toHaveBeenCalled()
  idle.mockReturnValue(200)
  reminder.pending([item('b', 't', 60)])
  await advance()
  expect(send).toHaveBeenCalledTimes(2)
})

it('discards a stale status read when the prompt was resolved', async () => {
  const { reminder, status, force, send } = harness()
  let resolve!: (v: { enabled: boolean; available: boolean }) => void
  status.mockReturnValueOnce(new Promise(r => { resolve = r }))
  reminder.pending([item('a', 'a', 90)])
  reminder.pending([])
  resolve({ enabled: true, available: true })
  await advance(900)
  expect(force).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('stops probing a 404 until the engine changes', async () => {
  const request = vi.fn(async () => new Response(null, { status: 404 }))
  const force = vi.fn()
  const reminder = createAwayReminder({
    ...noticeClient(() => ({ url: 'http://localhost', token: '' }), request),
    idleSeconds: () => 200, isLocked: () => false, force,
    hasPhone: async () => false, locale: () => 'zh', deviceName: async () => '',
  })
  reminder.pending([item('a')])
  await advance(120)
  reminder.pending([item('b')])
  await advance(60)
  expect(request).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  expect(force).not.toHaveBeenCalled()
  reminder.stop()
  reminder.pending([item('c')])
  await advance()
  expect(request).toHaveBeenCalledTimes(2)
})
