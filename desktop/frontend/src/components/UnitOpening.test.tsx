// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { switchToUnit, UNIT_OPENING_DELAY_MS } from './localUnits'
import { UnitOpening } from './UnitOpening'

type Result = { ok: true } | { ok: false; code: string; message?: string }
let root: Root
let host: HTMLElement
let settle: Array<(r: Result) => void>
let waiting: boolean
const api = {
  switchTo: vi.fn(() => new Promise<Result>((r) => { settle.push(r) })),
  switchWaiting: vi.fn(async () => waiting),
  cancelSwitch: vi.fn(async () => {}),
}
const layer = (): HTMLElement | null => document.querySelector('[data-unit-opening]')
const tick = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  settle = []; waiting = true
  vi.clearAllMocks()
  ;(window as any).tangu = { localUnits: api }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => { root.render(<UnitOpening />) })
})
afterEach(async () => {
  for (const s of settle) s({ ok: true })
  await tick(0)
  await act(async () => { root.unmount() })
  host.remove()
  delete (window as any).tangu
  vi.useRealTimers()
})

it('很快就换好:什么都不出', async () => {
  void switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS - 1)
  settle[0]({ ok: true })
  await tick(1_000)
  expect(layer()).toBeNull()
  expect(api.switchWaiting).not.toHaveBeenCalled()
})

it('对方已经在露面:不说正在打开', async () => {
  waiting = false
  void switchToUnit('a', 'Acme')
  await tick(1_000)
  expect(layer()).toBeNull()
})

it('没换好:写明正在打开谁,换过去以后立刻收起', async () => {
  const done = switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  expect(layer()?.textContent).toContain('Acme')
  settle[0]({ ok: true })
  await tick(0)
  expect(layer()).toBeNull()
  expect(await done).toBeNull()
})

it('没切成:收起,原因交给调用方说', async () => {
  const done = switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  settle[0]({ ok: false, code: 'io', message: 'no answer' })
  await tick(0)
  expect(layer()).toBeNull()
  expect(await done).toContain('no answer')
})

it.each(['button', 'Escape'])('先不去了(%s):不等主进程就收起,撤掉请求,不报错', async (how) => {
  const done = switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  await act(async () => {
    if (how === 'button') layer()!.querySelector('button')!.click()
    else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  })
  expect(layer()).toBeNull()
  expect(api.cancelSwitch).toHaveBeenCalledTimes(1)
  settle[0]({ ok: false, code: 'cancelled' })
  await tick(1_000)
  expect(await done).toBeNull()
  expect(layer()).toBeNull()
})

it('还在等的时候又点了一次:busy 不会收掉第一次的提示', async () => {
  void switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  const second = switchToUnit('b', 'Beta')
  settle[1]({ ok: false, code: 'busy' })
  await second
  await tick(1_000)
  expect(layer()?.textContent).toContain('Acme')
})

it('先不去了,马上再点另一个:提示是新的那个,旧的那次晚回来也不收它', async () => {
  void switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  await act(async () => { layer()!.querySelector('button')!.click() })
  void switchToUnit('b', 'Beta')
  await tick(UNIT_OPENING_DELAY_MS)
  settle[0]({ ok: false, code: 'cancelled' })
  await tick(0)
  expect(layer()?.textContent).toContain('Beta')
})
