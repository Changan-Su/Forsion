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

it('对方多半马上就好:先不说;一直没好再说', async () => {
  waiting = false
  void switchToUnit('a', 'Acme')
  await tick(300)
  expect(layer()).toBeNull()
  waiting = true
  await tick(UNIT_OPENING_DELAY_MS)
  expect(layer()?.textContent).toContain('Acme')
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

it('没有能点的,盖着的时候按键不落到工作区;收起后焦点回到原处', async () => {
  const input = host.parentElement!.appendChild(document.createElement('input'))
  const typed = vi.fn()
  input.addEventListener('keydown', typed)
  input.focus()
  const done = switchToUnit('a', 'Acme')
  await tick(UNIT_OPENING_DELAY_MS)
  expect(layer()!.querySelector('button, a, input')).toBeNull()
  for (const key of ['Escape', 'Enter', 'x']) input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  expect(typed).not.toHaveBeenCalled()
  expect(layer()).not.toBeNull()
  settle[0]({ ok: false, code: 'io', message: 'gone' })
  await tick(0)
  expect(await done).toContain('gone')
  expect(document.activeElement).toBe(input)
  input.remove()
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
