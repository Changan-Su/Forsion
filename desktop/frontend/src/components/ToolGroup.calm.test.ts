// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolEvent } from '../types'
import { ToolGroup } from './ToolGroup'
import { stepCalm, type CalmState, type LineCandidate } from '../tangu/calmLine'

const read = (id: string, done = false): ToolEvent => ({ id, name: 'read_file', arguments: JSON.stringify({ path: `${id}.md` }), done, ...(done ? { result: 'ok' } : {}) })
const bash = (id: string, note: string, done = false): ToolEvent => ({ id, name: 'run_bash', arguments: JSON.stringify({ user_note: note, command: 'make' }), done, ...(done ? { result: 'ok' } : {}) })
const edit = (id: string, done = false): ToolEvent => ({ id, name: 'edit_file', arguments: JSON.stringify({ path: `${id}.ts`, old_string: 'a', new_string: 'b' }), done, ...(done ? { result: 'ok' } : {}) })

describe('calm process line', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.useFakeTimers()
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers() })
  const settle = (): Promise<void> => act(async () => { host.querySelectorAll('.tool-roll-item.is-out').forEach((el) => el.dispatchEvent(new Event('animationend', { bubbles: true }))) })
  const render = async (events: ToolEvent[], props: Record<string, unknown> = {}): Promise<void> => {
    await act(async () => root.render(React.createElement(ToolGroup, { events, running: true, tail: true, ...props } as any)))
    await settle()
  }
  const wait = async (ms: number): Promise<void> => { await act(async () => { vi.advanceTimersByTime(ms) }); await settle() }
  const line = (): string => host.querySelector('.tool-group-cur-copy')?.textContent || ''

  it('keeps the last step through the gap, then says it is thinking', async () => {
    await render([read('a')])
    await render([read('a', true)])
    expect(line()).toContain('a.md')
    await wait(2000)
    expect(line()).toContain('a.md')
    await wait(1500)
    expect(line()).toMatch(/^(思考中|Thinking)$/)
    await render([read('a', true), read('b')])
    expect(line()).toContain('b.md')
  })

  it('a note outlives quick file steps, also into the next row; a long one takes over', async () => {
    await render([bash('n', 'Totals by month')])
    await render([bash('n', 'Totals by month', true)])
    await wait(500)
    await render([bash('n', 'Totals by month', true), edit('x')])
    expect(line()).toBe('Totals by month…')
    expect(host.querySelectorAll('.tool-group-cur')).toHaveLength(1)
    await wait(3100)
    expect(line()).toContain('x.ts')
  })

  it('a file name does not move onto the row of another kind of step', async () => {
    await render([read('a')])
    await render([read('a', true), edit('x')])
    expect(line()).toContain('x.ts')
  })

  it('a finished run, a following answer, or an approval is shown at once', async () => {
    await render([bash('n', 'Totals by month')])
    await render([bash('n', 'Totals by month', true), read('b')], { approvals: [{ status: 'pending', toolCallId: 'b' }] })
    expect(line()).toContain('b.md')
    await render([bash('n', 'Totals by month', true), read('b', true)], { tail: false })
    expect(line()).toBe('')
    await render([bash('n', 'Totals by month', true), read('b', true)], { running: false })
    expect(host.querySelectorAll('.chat-run-shimmer-text')).toHaveLength(0)
  })

  it('a parked step is not kept as if it were running', async () => {
    await render([bash('n', 'Totals by month')])
    await render([{ ...bash('n', 'Totals by month', true), parked: true } as ToolEvent])
    expect(line()).toMatch(/^(思考中|Thinking)$/)
  })

  it('the heading of the thinking just before carries into a new group', async () => {
    await render([read('a')], { headline: 'Comparing totals' })
    expect(line()).toBe('Comparing totals')
    await wait(3100)
    expect(line()).toContain('a.md')
  })

  it('later thinking lights the last row only, not the thinking row on top', async () => {
    await render([read('a', true)], { reasoning: 'x', thinking: true, headline: 'Comparing totals' })
    expect(line()).toBe('Comparing totals')
    expect(host.querySelector('[data-seg="think"] [aria-busy="true"]')).toBeNull()
  })
})

describe('stepCalm', () => {
  it('a note never blocks file steps for more than ten seconds', () => {
    let st: CalmState | null = stepCalm(null, { key: 'n', kind: 'intent' }, 0).state
    const at = (key: string, now: number): string => { const o = stepCalm(st, { key, kind: 'step' } as LineCandidate, now); st = o.state; return st.shown.key }
    for (let s = 1; s < 10; s++) expect(at(`f${s}`, s * 1000)).toBe('n')
    expect(at('f10', 10_000)).toBe('f10')
  })
})
