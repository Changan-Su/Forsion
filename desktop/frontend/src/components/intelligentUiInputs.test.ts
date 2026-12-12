// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolEvent } from '../types'
import { normalizeUIStateSnapshots } from '../../../../tangu-agent/src/contracts/intelligentUiSnapshot'
import { useApp } from '../stores/appStore'
import '../tangu/store/standalone'
import { IntelligentUi } from './IntelligentUi'
import { formIssue, UI_STATE_PREFIX, uiStateKey } from './intelligentUiState'
import { markUICardsSent, pendingUICards } from './intelligentUiSnapshot'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const options = [{ id: 'a', label: 'Art' }, { id: 'b', label: 'Books' }, { id: 'c', label: 'Cooking' }]
const base = { version: 2, id: 'trip', title: 'Trip', inputs: [], resources: [] }
const multi = { ...base, inputs: [{ id: 'pick', kind: 'choice', label: 'Interests', multiple: true, min: 2, max: 2, options }],
  blocks: [{ id: 'in', kind: 'controls', inputIds: ['pick'] }] }
const form = { ...base, blocks: [{ id: 'plan', kind: 'form', fields: [
  { id: 'place', label: 'Destination', kind: 'text', maxLength: 500, required: true },
  { id: 'count', label: 'People', kind: 'number', min: 1, max: 10, step: 1, required: true },
  { id: 'day', label: 'Day', kind: 'date', required: true },
  { id: 'pick', label: 'Interest', kind: 'choice', options },
] }] }
const url = 'https://example.org/page'
const research = (sourceRef?: string) => ({ ...base, resources: [{ id: 's', kind: 'source', url, sourceRef, title: 'Supplied title' }],
  blocks: [{ id: 'list', kind: 'sources', resourceIds: ['s'] }, { id: 'plot', kind: 'chart', chart: 'bar', basis: 'retrieved', sourceIds: ['s'], data: [{ label: 'A', value: 1 }] }] })
const search: ToolEvent = { id: 'search', name: 'web_search', done: true, sources: [{ url, site: 'example.org', title: 'Real title', date: '2020-01-01', retrievedAt: Date.UTC(2026, 9, 21) }] }
const cleanups: (() => void)[] = []
const initial = useApp.getState()
// Two independent renderers share an origin lock manager. Queue by the requested name, as Web Locks does.
const locks = new Map<string, Promise<unknown>>()
const attempts: { name: string; saved: boolean }[] = []
beforeEach(() => {
  localStorage.clear(); useApp.setState({ messagesBySession: {} })
  locks.clear(); attempts.length = 0
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request(name: string, work: () => unknown) {
      const next = (locks.get(name) ?? Promise.resolve()).then(() => {
        const result = work()
        attempts.push({ name, saved: result !== false })
        return result
      })
      locks.set(name, next)
      return next
    },
  } })
  cleanups.push(() => {
    if (original) Object.defineProperty(navigator, 'locks', original)
    else Reflect.deleteProperty(navigator, 'locks')
  })
})
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); useApp.setState(initial, true) })
function mount(doc: unknown, before: ToolEvent[] = [], sid = 's', after: ToolEvent[] = []) {
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  const event: ToolEvent = { id: 'ui', startedAt: 1000, parallelGroup: 'cards', name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }), done: true, result: 'Intelligent UI rendered: Trip' }
  const messageEvents = [...before, event, ...after]
  const composed: string[] = []
  const pending = () => pendingUICards(sid, [{ id: 'm', role: 'assistant', toolEvents: messageEvents }], 'en')
  const render = () => act(() => root.render(React.createElement(IntelligentUi, {
    event, messageEvents, live: false, sessionId: sid, messageId: 'm', stateScope: sid + ':m',
    onCompose: text => { composed.push(text) },
  })))
  render()
  cleanups.push(() => { act(() => root.unmount()); host.remove() })
  return { host, pending, render, event, composed }
}
function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  act(() => {
    const select = el instanceof HTMLSelectElement
    const set = Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!
    set.call(el, value)
    el.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }))
  })
}
const click = (el: HTMLElement) => act(async () => el.click())

describe('inputs on a previous card version', () => {
  const doc = { ...multi, blocks: [...multi.blocks, ...form.blocks,
    { id: 'tasks', kind: 'checklist', items: [{ id: 'one', label: 'Read' }] },
    { id: 'next', kind: 'actions', items: [{ id: 'edit', kind: 'compose', label: 'Edit', prompt: 'Revise trip' }] },
  ] }
  const key = UI_STATE_PREFIX + uiStateKey('s:m', 'ui', 'trip')
  async function supersede(host: HTMLElement, event: ToolEvent) {
    const receipt = { callId: event.id, documentId: doc.id, title: doc.title, lists: 0, done: 0, total: 0, doneLabels: [] }
    await act(async () => { useApp.setState({ messagesBySession: { s: [
      { id: 'm', role: 'assistant', status: 'done', content: '', timestamp: 1, toolEvents: [event] },
      { id: 'q', role: 'user', content: 'Revise', timestamp: 2, uiCarry: { cards: [receipt] } },
      { id: 'new', role: 'assistant', status: 'done', content: '', timestamp: 3, toolEvents: [{ ...event, id: 'next' }] },
    ] } }) })
    const toggle = host.querySelector<HTMLButtonElement>('.iui10-stub')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  }
  it('locks both selected and unselected options on reopen while keeping the compose action usable', async () => {
    const { host, event, composed } = mount(doc)
    const [a, b] = host.querySelectorAll<HTMLInputElement>('.iui-choice input')
    await click(a)
    const before = localStorage.getItem(key)
    await supersede(host, event)
    expect([a.checked, b.checked]).toEqual([true, false])
    expect([a.disabled, b.disabled]).toEqual([true, true])
    await click(a); await click(b)
    expect(localStorage.getItem(key)).toBe(before)
    await click(host.querySelector<HTMLButtonElement>('[data-block-id="next"] button')!)
    expect(composed).toEqual(['Revise trip'])
  })
  it('keeps all four form fields and the draft visible but rejects edits and submission on reopen', async () => {
    const { host, event } = mount(doc)
    const form = host.querySelector('form')!
    const [place, count, day] = form.querySelectorAll('input')
    const pick = form.querySelector('select')!
    type(place, 'Work'); type(count, '3'); type(day, '2028-02-29'); type(pick, 'a')
    await click(form.querySelector('button')!)
    type(place, 'Notes')
    const before = localStorage.getItem(key)
    await supersede(host, event)
    expect([place.value, count.value, day.value, pick.value]).toEqual(['Notes', '3', '2028-02-29', 'a'])
    expect([place, count, day, pick, form.querySelector('button')!].every(el => el.disabled)).toBe(true)
    type(place, 'Changed')
    act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(localStorage.getItem(key)).toBe(before)
    act(() => { useApp.setState({ messagesBySession: {} }) })
    expect(place.disabled || pick.disabled || form.querySelector('button')!.disabled).toBe(false)
    expect(place.value).toBe('Notes')
  })
  it('does not commit a queued selection or allow a retry after a newer version takes over', async () => {
    const { host, event } = mount(doc)
    let release!: () => void
    locks.set(key, new Promise<void>(resolve => { release = resolve }))
    const box = host.querySelector<HTMLInputElement>('.iui-choice input')!
    act(() => box.click())
    await supersede(host, event)
    await act(async () => { release(); await locks.get(key) })
    expect(localStorage.getItem(key)).toBeNull()
    expect(box.checked).toBe(true)
    const retry = host.querySelector<HTMLButtonElement>('.iui-choice [role="alert"] button')!
    expect(retry.disabled).toBe(true)
    await click(retry)
    expect(attempts).toEqual([{ name: key, saved: false }])
  })
})

describe('native short inputs', () => {
  it('serializes two windows competing for the last slot and keeps the losing draft through sync and retry', async () => {
    const doc = { ...multi, inputs: [{ ...multi.inputs[0], min: 1, max: 1 }] }
    const first = mount(doc), second = mount(doc)
    const [a] = first.host.querySelectorAll<HTMLInputElement>('input')
    const [otherA, otherB] = second.host.querySelectorAll<HTMLInputElement>('input')
    const key = UI_STATE_PREFIX + uiStateKey('s:m', 'ui', 'trip')
    let release!: () => void
    locks.set(key, new Promise<void>(resolve => { release = resolve }))
    act(() => { a.click(); otherB.click() })
    expect(localStorage.getItem(key)).toBeNull()
    await act(async () => { release(); await locks.get(key) })
    expect(attempts).toEqual([{ name: key, saved: true }, { name: key, saved: false }])
    expect(first.pending()[0].snapshot.inputs[0].value).toBe('Art')
    expect(first.host.querySelector('[role=alert]')).toBeNull()
    expect(second.host.querySelector('[role=alert]')?.textContent).toContain('尚未保存')
    expect([otherA.checked, otherB.checked]).toEqual([true, true])
    // Once A frees the slot, B's unsaved choice is still present, but has not leaked into storage.
    await click(a)
    expect([otherA.checked, otherB.checked]).toEqual([false, true])
    expect(second.pending()).toHaveLength(0)
    await click(second.host.querySelector<HTMLButtonElement>('[role=alert] button')!)
    expect(first.pending()[0].snapshot.inputs[0].value).toBe('Books')
    expect(second.host.querySelector('[role=alert]')).toBeNull()
  })
  it('keeps a retryable draft if cross-window locking is unavailable', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    const { host } = mount(multi)
    const first = host.querySelector<HTMLInputElement>('input')!
    await click(first)
    expect(first.checked).toBe(true)
    expect(host.querySelector('[role=alert]')?.textContent).toContain('尚未保存')
    expect(localStorage.getItem(UI_STATE_PREFIX + uiStateKey('s:m', 'ui', 'trip'))).toBeNull()
  })
  it('respects a second click that cancels a pick before its first save completes', async () => {
    const { host } = mount(multi)
    const first = host.querySelector<HTMLInputElement>('input')!
    await act(async () => { first.click(); first.click() })
    expect(first.checked).toBe(false)
    expect(mount(multi).host.querySelectorAll('input:checked')).toHaveLength(0)
  })
  it('saves a legal replacement after lowering max on a field named toString', async () => {
    const revision = (max: number) => ({
      ...multi, inputs: [{ ...multi.inputs[0], id: 'toString', min: 1, max, options: [...options, { id: 'd', label: 'Dance' }] }],
      blocks: [{ id: 'in', kind: 'controls', inputIds: ['toString'] }],
    })
    const old = mount(revision(3))
    for (const el of [...old.host.querySelectorAll<HTMLInputElement>('input')].slice(0, 3)) await click(el)
    expect(old.pending()[0].snapshot.inputs[0].value).toBe('Art · Books · Cooking')
    const current = mount(revision(2))
    expect(current.host.querySelectorAll('input:checked')).toHaveLength(0)
    await click(current.host.querySelector<HTMLInputElement>('input[value="d"]')!)
    expect(current.host.querySelector('[role=alert]')).toBeNull()
    expect(current.pending()[0].snapshot.inputs).toEqual([{ id: 'toString', label: 'Interests', value: 'Dance' }])
    expect(mount(revision(2)).host.querySelector<HTMLInputElement>('input[value="d"]')!.checked).toBe(true)
  })
  it('keeps unsaved multi-select edits retryable and out of follow-ups when storage is unreadable', async () => {
    const key = UI_STATE_PREFIX + uiStateKey('s:m', 'ui', 'trip')
    localStorage.setItem(key, '{incomplete')
    const { host, pending, render } = mount(multi)
    const [a, b] = host.querySelectorAll<HTMLInputElement>('input')
    await click(a)
    await click(b)
    render()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('尚未保存')
    expect([a.checked, b.checked]).toEqual([true, true])
    expect(localStorage.getItem(key)).toBe('{incomplete')
    expect(pending()).toHaveLength(0)
    localStorage.removeItem(key)
    await click(host.querySelector<HTMLButtonElement>('[role="alert"] button')!)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(pending()[0].snapshot.inputs[0].value).toBe('Art · Books')
    expect(mount(multi).host.querySelectorAll('input:checked')).toHaveLength(2)
  })
  it('shows the merged limit conflict and allows the user to resolve it without losing the other window’s choice', async () => {
    const first = mount(multi), second = mount(multi)
    const [a, b] = first.host.querySelectorAll<HTMLInputElement>('input')
    const [otherA, otherB, otherC] = second.host.querySelectorAll<HTMLInputElement>('input')
    // Click before either view's notification microtask has run.
    await act(async () => { a.click(); b.click(); otherC.click() })
    expect(first.pending()[0].snapshot.inputs[0].value).toBe('Art · Books')
    expect(second.host.querySelector('[role="alert"]')?.textContent).toContain('超过上限')
    expect([otherA.checked, otherB.checked, otherC.checked]).toEqual([true, true, true])
    await click(otherB)
    expect(second.host.querySelector('[role="alert"]')).toBeNull()
    expect(second.pending()[0].snapshot.inputs[0].value).toBe('Art · Cooking')
  })
  it('keeps partial selections local, enforces the maximum, and replays confirmed labels', async () => {
    const { host, pending } = mount(multi)
    const [a, b, c] = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    await click(a)
    expect(host.querySelector('.iui-field-error')).not.toBeNull()
    expect(pending()).toHaveLength(0)
    await click(b)
    expect(host.querySelector('.iui-field-error')).toBeNull()
    expect(c.disabled).toBe(true)
    expect(pending()[0].snapshot.inputs).toEqual([{ id: 'pick', label: 'Interests', value: 'Art · Books' }])
    const restored = mount(multi).host
    expect(restored.querySelectorAll('input:checked')).toHaveLength(2)
    await click(a)
    expect(c.disabled).toBe(false)
    await click(c)
    expect(pending()[0].snapshot.inputs[0].value).toBe('Books · Cooking')
  })
  it('keeps invalid raw fields through re-renders, focuses the error and sends only valid confirmations', async () => {
    const { host, pending, render } = mount(form)
    const [place, count, day] = host.querySelectorAll<HTMLInputElement>('input')
    const pick = host.querySelector('select')!
    const button = host.querySelector('button')!
    expect(host.querySelectorAll('button')).toHaveLength(1)
    expect(place.maxLength).toBe(500)
    type(place, '   ')
    type(count, '2.5')
    type(day, '2026-02-29')
    type(pick, 'b')
    await click(button)
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(3)
    expect(document.activeElement).toBe(place)
    expect(count.getAttribute('aria-describedby')).toBe(count.nextElementSibling?.id)
    render()
    expect([count.value, day.value, pick.value]).toEqual(['2.5', '2026-02-29', 'b'])
    expect(pending()).toHaveLength(0)
    const long = 'x'.repeat(400)
    type(place, long)
    const oversized = '0'.repeat(501) + '1'
    type(count, oversized)
    await click(button)
    expect(count.value).toBe(oversized)
    expect(count.getAttribute('aria-invalid')).toBe('true')
    expect(pending()).toHaveLength(0)
    type(count, '3')
    type(day, '2028-02-29')
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0)
    expect(pending()).toHaveLength(0)
    await click(button)
    const snapshot = pending()[0].snapshot
    expect(normalizeUIStateSnapshots([snapshot])[0].inputs.map(i => i.value)).toEqual([long, '3', '2028-02-29', 'Books'])
    expect(mount(form).host.querySelector('input')!.value).toBe(long)
    expect(mount(form, [], 'other').host.querySelector('input')!.value).toBe('')
    markUICardsSent(pending())
    type(count, 'bad')
    await click(button)
    expect(pending()).toHaveLength(0)
    expect(count.value).toBe('bad')
    type(count, '4')
    type(pick, '')
    await click(button)
    expect(pending()[0].snapshot.inputs.map(i => i.value)).toEqual([long, '4', '2028-02-29'])
  })
  it('retains the draft without overwriting unreadable storage or claiming confirmation', async () => {
    const key = UI_STATE_PREFIX + uiStateKey('s:m', 'ui', 'trip')
    localStorage.setItem(key, '{incomplete')
    const { host, pending } = mount(form)
    const [place, count, day] = host.querySelectorAll<HTMLInputElement>('input')
    type(place, 'Work')
    type(count, '1')
    type(day, '2028-02-29')
    await click(host.querySelector('button')!)
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/未能保存|Could not save/)
    expect(place.value).toBe('Work')
    expect(localStorage.getItem(key)).toBe('{incomplete')
    expect(pending()).toHaveLength(0)
  })
  it('validates optional empty numbers, zero, bounds, step, text and calendar days without coercing blanks', () => {
    const n = { id: 'n', label: 'Number', kind: 'number', required: false, min: -1, max: 2, step: 0.1 } as const
    expect(['', ' ', '0', '-0.7', '1.1'].map(v => formIssue(n, v))).toEqual(Array(5).fill(undefined))
    expect(['1 2', '1e3', 'NaN', '-2', '3', '1.15'].map(v => formIssue(n, v))).toEqual(['number', 'number', 'number', 'min', 'max', 'step'])
    expect(formIssue({ ...n, kind: 'text', maxLength: 2 }, 'abc')).toBe('length')
    expect(formIssue({ ...n, kind: 'choice', options }, 'z')).toBe('choice')
    expect(formIssue({ ...n, kind: 'date' }, '2026-04-31')).toBe('date')
  })
})

describe('host source links', () => {
  it('renders trusted metadata and retrieval time at both the list and chart, without using publication time', () => {
    const { host } = mount(research('search'), [search])
    const links = host.querySelectorAll<HTMLAnchorElement>('.iui-source a,.iui-chart-basis a')
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link.getAttribute('href')).toBe(url)
      expect(link.textContent).toMatch(/Real title.*example.org.*2026/)
      expect(link.textContent).not.toMatch(/2020|Supplied title/)
    }
  })
  it('labels URL-only sources as links without retrieval claims', () => {
    const { host } = mount(research())
    for (const sel of ['.iui-source', '.iui-chart-basis']) {
      expect(host.querySelector(sel)?.textContent).toMatch(/链接|Link/)
      expect(host.querySelector(sel)?.textContent).not.toMatch(/检索|取回|Retrieved|Data from|数据来源/)
    }
  })
  it('does not borrow the same URL and call id from a different session, a later result or an unresolved id', () => {
    expect(mount(research(), [search]).host.textContent).toContain('Real title')
    for (const view of [mount(research('search'), [], 'other'), mount(research('missing'), [search]), mount(research(), [], 's', [search]),
      mount(research(), [{ ...search, parallelGroup: 'cards' }]), mount(research(), [{ ...search, startedAt: 900, elapsedMs: 200 }]),
      mount(research(), [{ ...search, sources: [{ url, site: 'example.org', retrievedAt: 100 }] }])]) {
      expect(view.host.textContent).not.toContain('Real title')
      expect(view.host.textContent).toMatch(/链接|Link/)
    }
  })
})
