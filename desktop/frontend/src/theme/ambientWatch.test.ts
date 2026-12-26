// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_MS, MIN_GAP_MS, SETTLE_MS, watchAmbient } from './ambientWatch'

let stop: (() => void) | undefined
let hidden = false
let hostFocus: (() => void) | undefined
const main = (): HTMLElement => document.querySelector<HTMLElement>('.dv-react-part')!
const tick = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.body.innerHTML = '<div class="shell"><aside></aside><div class="dv-render-overlay" data-lcl-loc="main"><div class="dv-react-part"><p>a</p></div></div></div>'
})
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); document.body.replaceChildren() })

async function start() {
  const sample = vi.fn(async (_force: boolean, _stale: () => boolean) => true)
  stop = watchAmbient(sample, main, (cb) => { hostFocus = cb; return () => { hostFocus = undefined } })
  await tick(SETTLE_MS)
  expect(sample).toHaveBeenCalledTimes(1)
  expect(sample.mock.calls[0][0]).toBe(true)
  await tick(MIN_GAP_MS)
  sample.mockClear()
  return sample
}

describe('ambient color timing', () => {
  it('leaves a static page alone', async () => {
    const sample = await start()
    await tick(60_000)
    expect(sample).not.toHaveBeenCalled()
  })

  it('samples after main content changes and ignores the chrome around it', async () => {
    const sample = await start()
    document.querySelector('aside')!.append('x')
    await tick(5000)
    expect(sample).not.toHaveBeenCalled()
    main().append('x')
    await tick(SETTLE_MS)
    expect(sample).toHaveBeenCalledTimes(1)
    expect(sample.mock.calls[0][0]).toBe(false)
    document.querySelector('.dv-render-overlay')!.setAttribute('data-lcl-visible', 'false')
    await tick(MIN_GAP_MS)
    expect(sample).toHaveBeenCalledTimes(2)
  })

  it('caps continuous changes at one sample per gap and still catches the last one', async () => {
    const sample = await start()
    for (let i = 0; i < 100; i++) { main().append('x'); await tick(50) }
    expect(sample.mock.calls.length).toBeLessThanOrEqual(6)
    const during = sample.mock.calls.length
    await tick(MIN_GAP_MS)
    expect(sample.mock.calls.length).toBeGreaterThan(during)
    sample.mockClear()
    await tick(10_000)
    expect(sample).not.toHaveBeenCalled()
  })

  it('picks up a change made while a sample is in flight', async () => {
    const sample = await start()
    let finish = (): void => {}
    sample.mockImplementationOnce(() => new Promise<boolean>((done) => { finish = () => done(true) }))
    main().append('x')
    await tick(SETTLE_MS)
    main().append('y')
    await tick(50)
    expect(sample.mock.calls[0][1]()).toBe(false)
    finish()
    await tick(MIN_GAP_MS)
    expect(sample).toHaveBeenCalledTimes(2)
  })

  it('waits for scrolling to stop and drops a sample the user scrolled through', async () => {
    const sample = await start()
    for (let i = 0; i < 10; i++) { main().dispatchEvent(new Event('scroll')); await tick(100) }
    expect(sample).not.toHaveBeenCalled()
    await tick(SETTLE_MS)
    expect(sample).toHaveBeenCalledTimes(1)
    expect(sample.mock.calls[0][1]()).toBe(false)
    main().dispatchEvent(new Event('scroll'))
    expect(sample.mock.calls[0][1]()).toBe(true)
  })

  it('checks playing video and canvas slowly, not decoration or a paused video', async () => {
    const sample = await start()
    main().innerHTML = '<canvas aria-hidden="true"></canvas><video></video>'
    await tick(MIN_GAP_MS)
    sample.mockClear()
    await tick(LIVE_MS * 3)
    expect(sample).not.toHaveBeenCalled()
    Object.defineProperty(document.querySelector('video')!, 'paused', { configurable: true, value: false })
    await tick(LIVE_MS * 3)
    expect(sample.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(sample.mock.calls.length).toBeLessThanOrEqual(3)
    Object.defineProperty(document.querySelector('video')!, 'paused', { configurable: true, value: true })
    await tick(MIN_GAP_MS)
    sample.mockClear()
    document.querySelector('video')!.dispatchEvent(new Event('pause'))
    await tick(MIN_GAP_MS)
    expect(sample).toHaveBeenCalledTimes(1)
  })

  it('checks a web page drawn over the main area from outside it', async () => {
    const sample = await start()
    const guest = document.createElement('webview')
    guest.checkVisibility = () => true
    document.querySelector('.shell')!.append(guest)
    await tick(LIVE_MS)
    expect(sample).toHaveBeenCalledTimes(1)
  })

  it('retries a forced sample that came back empty, but not forever', async () => {
    const sample = vi.fn(async () => false)
    stop = watchAmbient(sample, main)
    await tick(SETTLE_MS)
    sample.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await tick(SETTLE_MS * 4)
    expect(sample).toHaveBeenCalledTimes(3)
    stop()
    sample.mockClear()
    stop = watchAmbient(sample, main)
    await tick(60_000)
    expect(sample).toHaveBeenCalledTimes(6)
  })

  it('samples on the host focus notice and lets go of it when stopped', async () => {
    const sample = await start()
    hostFocus!()
    await tick(SETTLE_MS)
    expect(sample.mock.calls.map((c) => c[0])).toEqual([true])
    stop!()
    expect(hostFocus).toBeUndefined()
  })

  it('forces a sample on focus and stops while hidden', async () => {
    const sample = await start()
    window.dispatchEvent(new Event('focus'))
    await tick(SETTLE_MS)
    expect(sample.mock.calls.map((c) => c[0])).toEqual([true])
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    main().append('x')
    await tick(20_000)
    expect(sample).toHaveBeenCalledTimes(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(SETTLE_MS)
    expect(sample).toHaveBeenCalledTimes(2)
    expect(sample.mock.calls[1][0]).toBe(true)
  })
})
