// @vitest-environment happy-dom
/**
 * 限时开放的本地时钟(useModelTrialClock):到点翻回锁住靠它。
 * 钉住 Codex 评审第 3 条:额度回包在路上时开放就到期了 → now 不能停在到期之前(否则选择器一直显示能用)。
 */
import { StrictMode, act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useModelTrialClock, type ModelTrials } from './modelTierLock'
import { confirmPointsWrite, pointsReadToken, reconcilePointsRead, resetPointsWriteState, subscribeAccountQuota } from './accountQuota'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const T0 = Date.parse('2026-11-20T00:00:00Z')
let host: HTMLDivElement, root: Root, seen = 0
const Probe = ({ trials }: { trials: ModelTrials }) => { seen = useModelTrialClock(trials); return null }
const render = (trials: ModelTrials) => act(() => root.render(h(StrictMode, null, h(Probe, { trials }))))

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

it('额度回包路上开放已到期:拿到回包那一刻 now 拨到现在(不再停在到期之前)', () => {
  render({})
  expect(seen).toBe(T0)
  vi.setSystemTime(T0 + 5_000) // 回包在路上走了 5 秒,开放在第 2 秒到期
  render({ fable: T0 + 2_000 })
  expect(seen).toBeGreaterThanOrEqual(T0 + 2_000)
})

it('开放还在:到期那一刻(+250ms)自己往后跳', () => {
  render({ fable: T0 + 60_000 })
  expect(seen).toBe(T0)
  act(() => { vi.advanceTimersByTime(60_000 + 300) })
  expect(seen).toBeGreaterThanOrEqual(T0 + 60_000)
})

it.each([
  ['本窗口确认关闭', () => confirmPointsWrite(false)],
  ['设置窗口关闭后，新读取先回包', () => reconcilePointsRead({ pointsAutoDeduct: false }, pointsReadToken())],
])('旧额度读取不能覆盖积分续用状态：%s', async (_label, confirmOff) => {
  type QuotaReply = { status: number; json: { pointsAutoDeduct: boolean } }
  let resolve!: (value: QuotaReply) => void
  const accountQuota = vi.fn(() => new Promise<QuotaReply>((done) => { resolve = done }))
  vi.stubGlobal('tangu', { accountQuota })
  const onQuota = vi.fn()
  const unsubscribe = subscribeAccountQuota(onQuota)
  try {
    render({ fable: T0 + 1000 })
    act(() => vi.advanceTimersByTime(1250))
    expect(accountQuota).toHaveBeenCalledTimes(1)
    confirmOff()
    await act(async () => resolve({ status: 200, json: { pointsAutoDeduct: true } }))
    expect(onQuota).toHaveBeenLastCalledWith({ pointsAutoDeduct: false })
  } finally {
    unsubscribe()
    resetPointsWriteState()
    vi.unstubAllGlobals()
  }
})
