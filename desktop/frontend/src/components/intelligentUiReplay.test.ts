// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTanguIntelligentUi } from '../amadeus/plugins/tanguSeam'
import { HostLocaleProvider } from '../i18n'
import { useApp } from '../stores/appStore'
import { recordToUi } from '../tangu/store/tanguSlice'
import '../tangu/store/standalone'
import type { UiMessage } from '../types'
import { EditorialMessage } from '../views/chat2/EditorialMessage'
import { IntelligentUi, NativeDocument } from './IntelligentUi'
import { readUIState, uiStateKey } from './intelligentUiState'

const effects = vi.hoisted(() => ({ add: vi.fn(), probe: vi.fn(async () => ({ status: 'absent' })), ask: vi.fn(), compose: vi.fn() }))
vi.mock('./intelligentUiCommands', () => ({
  useTodoCommandAvailability: () => ({ available: true }), probeTodos: effects.probe, addTodos: effects.add,
}))
const doc = {
  version: 1, id: 'plan', title: 'Plan', resources: [],
  inputs: [{ id: 'days', kind: 'number', label: 'Days', initial: 1, min: 1, max: 7, step: 1 }],
  blocks: [
    { kind: 'controls', id: 'controls', inputIds: ['days'] },
    { kind: 'text', id: 'body', markdown: 'Keep this paragraph.' },
    { kind: 'checklist', id: 'tasks', items: [{ id: 'one', label: 'Read' }, { id: 'two', label: 'Write' }] },
    { kind: 'actions', id: 'links', items: [
      { id: 'add', kind: 'command', command: 'todo.add', checklist: 'tasks', label: 'Add tasks' },
      { id: 'edit', kind: 'compose', label: 'Draft', prompt: 'Edit plan' },
      { id: 'ask', kind: 'model', label: 'Refine', prompt: 'Refine plan' },
    ] },
  ],
}
const args = JSON.stringify({ document: JSON.stringify(doc) })
const row = {
  id: 'a', role: 'model', content: 'Before.After.', timestamp: 2,
  tool_calls: [{ id: 'call_0', function: { name: 'intelligent_ui', arguments: args }, ui_content_offset: 7 }],
  tool_results: [{ tool_call_id: 'call_0', content: 'Rendered' }],
}
function freeze<T>(input: T): T {
  if (input && typeof input === 'object') {
    for (const value of Object.values(input)) freeze(value)
    Object.freeze(input)
  }
  return input
}
const initial = useApp.getState()
let host: HTMLDivElement, root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in fixture')))
  localStorage.clear()
  vi.clearAllMocks()
  setTanguIntelligentUi({ IntelligentUi, NativeDocument })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  setTanguIntelligentUi(null)
  host.remove()
  useApp.setState(initial, true)
  vi.unstubAllGlobals()
})

async function render(msg: UiMessage) {
  const before = JSON.stringify(msg)
  freeze(msg)
  await act(async () => {
    useApp.setState({ messagesBySession: { s: [msg] } })
    root.render(createElement(HostLocaleProvider, {
      children: createElement(EditorialMessage, { msg, handlers: { onSuggest: effects.ask, onCompose: effects.compose },
        fileCtx: { cfg: initial.cfg, sessionId: 's', onOpenPreview: () => {} } as never }),
    }))
  })
  expect(JSON.stringify(msg)).toBe(before)
}
const stream = (raw: string, id = 'call_0') => render({
  ...recordToUi(row), status: 'streaming', toolEvents: [{ id, name: 'intelligent_ui', arguments: raw, done: false }],
  segments: [{ t: 'text', text: 'Before.' }, { t: 'tools', ids: [id] }, { t: 'text', text: 'After.' }],
})
function checkCard() {
  expect([...host.querySelectorAll('[data-block-id]')].map(b => b.getAttribute('data-block-id'))).toEqual(['controls', 'body', 'tasks', 'links'])
  expect(host.textContent).toMatch(/Before\.[\s\S]*Keep this paragraph\.[\s\S]*After\./)
  for (const text of ['Before.', 'Keep this paragraph.', 'After.']) expect(host.textContent!.split(text)).toHaveLength(2)
  expect(effects.add).not.toHaveBeenCalled()
  expect(effects.ask).not.toHaveBeenCalled()
  expect(effects.compose).not.toHaveBeenCalled()
}

describe('Intelligent UI version presentation', () => {
  const list = (id: string) => ({ kind: 'checklist', id, title: id, items: [{ id: 'one', label: 'Read' }, { id: 'two', label: 'Write' }] })
  const question: UiMessage = { id: 'q', timestamp: 3, role: 'user', content: 'Revise', uiCarry: { cards: [
    { callId: 'call_0', documentId: 'plan', title: 'Plan', lists: 1, done: 1, total: 2, doneLabels: ['Read'] },
  ] } }
  const card = (id: string, plan: boolean): UiMessage => {
    const blocks = [list('tasks'), ...(plan ? [list('other'), list('last')] : []),
      { kind: 'text', id: 'note', markdown: id }, ...(id === 'b' ? [{ kind: 'text', id: 'below', markdown: 'Extra' }] : [])]
    const document = JSON.stringify({ ...doc, inputs: [], blocks })
    return { id, role: 'assistant', timestamp: id === 'a' ? 2 : 4, status: 'done', content: '',
      toolEvents: [{ id: 'call_0', name: 'intelligent_ui', arguments: JSON.stringify({ document }), done: true, result: 'Rendered' }] }
  }
  async function show(rows: UiMessage[]) {
    await act(async () => {
      useApp.setState({ messagesBySession: { s: rows } })
      root.render(rows.filter(m => m.role === 'assistant').map(m => createElement(IntelligentUi, {
        key: m.id, sessionId: 's', messageId: m.id, stateScope: `s:${m.id}`, event: m.toolEvents![0], live: m.status === 'streaming',
      })))
    })
  }
  const rect = (top: number) => new DOMRect(20, top, 320, 60)
  const oldKey = uiStateKey('s:a', 'call_0', 'plan')
  it.each([true, false])('folds, expands read-only and restores editing when the receipt disappears (plan=%s)', async plan => {
    const a = card('a', plan), b = card('b', plan)
    await show([a])
    const old = host.querySelector<HTMLElement>('.intelligent-ui')!
    const box = old.querySelector<HTMLInputElement>('input')!
    const clear = old.querySelector<HTMLButtonElement>('button[aria-label^="清空"]')!
    const body = old.querySelector<HTMLElement>('.iui10-body')!
    body.getBoundingClientRect = () => rect(plan ? 80 : -500)
    await act(async () => box.click())
    expect(box.checked && !clear.disabled).toBe(true)
    const checks = readUIState(oldKey).purchased
    await show([a, question, b])
    const stub = old.querySelector<HTMLButtonElement>('.iui10-stub')!
    expect(stub.getAttribute('aria-expanded')).toBe('false')
    expect(body.hasAttribute('inert')).toBe(true)
    expect(body.hasAttribute('data-instant')).toBe(!plan)
    expect(old.querySelector('.iui10-stubwrap')?.textContent).toContain('第 1 版 · 已有第 2 版')
    expect(host.querySelector('.iui10-meta')?.textContent).toContain('第 2 版 · 接续上一版，带入已完成 1 项')
    await act(async () => stub.click())
    expect(stub.getAttribute('aria-expanded')).toBe('true')
    expect(body.hasAttribute('inert')).toBe(false)
    expect(old.querySelector('input')).toBe(box)
    expect(old.querySelectorAll('input[type="checkbox"]:enabled')).toHaveLength(0)
    expect(clear.disabled).toBe(true)
    expect(old.querySelector<HTMLButtonElement>('button[aria-label^="复制"]')?.disabled).toBe(false)
    await act(async () => { box.click(); clear.click() })
    expect(box.checked).toBe(true)
    expect(readUIState(oldKey).purchased).toEqual(checks)
    expect(host.querySelectorAll('.intelligent-ui')[1].querySelector<HTMLInputElement>('input')?.disabled).toBe(false)
    await act(async () => old.querySelector<HTMLButtonElement>('.iui10-link')!.click())
    expect(useApp.getState().jumpTarget).toMatchObject({ sessionId: 's', messageId: 'b' })
    await act(async () => stub.click())
    await show([a, { ...question, uiCarry: undefined }, b])
    expect(host.querySelector('.iui10-stub')).toBeNull()
    expect(body.hasAttribute('inert')).toBe(false)
    expect(box.disabled || clear.disabled).toBe(false)
  })
  it('distinguishes a confirmed zero from a missing checklist count', async () => {
    const a = card('a', false), b = card('b', false)
    const receipt = { ...question.uiCarry!.cards[0], done: 0, doneLabels: [] }
    await show([a, { ...question, uiCarry: { cards: [receipt] } }, b])
    expect(host.querySelector('.iui10-meta')?.textContent).toContain('第 2 版 · 接续上一版，带入已完成 0 项')
    await show([a, { ...question, uiCarry: { cards: [{ ...receipt, lists: 0 }] } }, b])
    expect(host.querySelector('.iui10-meta')?.textContent).toBe('第 2 版')
  })
  it.each([true, false])('flashes visible changes only on live completion, never on reopen (reduced=%s)', async calm => {
    const a = card('a', false), b = card('b', false)
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: calm && query.includes('reduced-motion') }))
    // Supply geometry before the first frame of a remount too: happy-dom otherwise measures
    // a zero-height block and would silently pass even if a replay requested another flash.
    const pending: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => pending.push(cb))
    const paint = () => pending.splice(0).forEach(cb => cb(0))
    // A successful tool result before the answer has finished must not consume the flash.
    await show([a, question, { ...b, status: 'streaming' }])
    const [old, current] = host.querySelectorAll<HTMLElement>('.intelligent-ui')
    host.className = 't2-stream'
    host.getBoundingClientRect = () => new DOMRect(0, 50, 400, 200)
    current.style.setProperty('--flash-duration', calm ? '0.9s' : '1100ms')
    expect(old.querySelector('input')?.disabled).toBe(false)
    old.querySelector<HTMLElement>('.iui10-body')!.getBoundingClientRect = () => rect(80)
    const visible = vi.fn(), unchanged = vi.fn(), outside = vi.fn()
    for (const [id, animate] of [['note', visible], ['tasks', unchanged], ['below', outside]] as const) {
      const block = current.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!
      block.getBoundingClientRect = () => rect(id === 'below' ? 300 : 100)
      Object.assign(block, { animate })
    }
    paint()
    expect(visible).not.toHaveBeenCalled()
    await show([a, question, b])
    paint()
    expect(old.querySelector('.iui10-body')?.hasAttribute('data-instant')).toBe(calm)
    expect(visible).toHaveBeenCalledTimes(1)
    const [frames, timing] = visible.mock.calls[0]
    expect(frames.map((f: Keyframe) => f.offset)).toEqual(calm ? [0, .7, 1] : [0, .22, .5, .72, 1])
    expect(frames.at(-1).backgroundColor).toBe('transparent')
    expect(timing).toMatchObject({ id: 'iui10-flash', duration: calm ? 900 : 1100 })
    expect(unchanged).not.toHaveBeenCalled()
    expect(outside).not.toHaveBeenCalled()
    await show([a, question, { ...b }])
    paint()
    expect(visible).toHaveBeenCalledTimes(1)
    await act(async () => root.render(null))
    await show([a, question, b])
    const replay = host.querySelectorAll<HTMLElement>('.intelligent-ui')[1].querySelector<HTMLElement>('[data-block-id="note"]')!
    replay.getBoundingClientRect = () => rect(100)
    Object.assign(replay, { animate: visible })
    paint()
    expect(visible).toHaveBeenCalledTimes(1)
  })
})

describe('Intelligent UI arguments and transcript replay', () => {
  it('keeps the body, each block once and the edited value through a duplicate, rewind, malformed tail and completion', async () => {
    const prefix = args.slice(0, -4)
    await stream(prefix)
    checkCard()
    const step = host.querySelector<HTMLButtonElement>('[aria-label="Days +"]')!
    await act(async () => step.click())
    const short = args.slice(0, args.indexOf('Keep this'))
    for (const raw of [prefix, short, '', short + 'bad }', prefix + ',{oops', args, args]) {
      await stream(raw)
      checkCard()
      expect(host.querySelector('[aria-label="Days +"]')).toBe(step)
      expect(host.querySelector('.iui-stepper output')?.textContent).toBe('2')
      expect(host.querySelectorAll('.iui-actions button:disabled')).toHaveLength(3)
    }
    await render(recordToUi(row))
    checkCard()
    expect(host.querySelector('.iui-stepper output')?.textContent).toBe('2')
    expect(readUIState(uiStateKey('s:a', 'call_0', 'plan')).values.days).toBe(2)
  })
  it('reopens a frozen transcript twice without changing its parts or firing any action', async () => {
    const saved = freeze(row)
    for (let i = 0; i < 2; i++) {
      await render(recordToUi(saved))
      checkCard()
      expect([...host.querySelectorAll<HTMLButtonElement>('.iui-actions button')].map(b => b.disabled)).toEqual([false, false, false])
      await act(async () => root.render(null))
    }
    expect(effects.probe).toHaveBeenCalledTimes(2) // Read-only status lookup, never a write.
  })
  it('accepts a shorter replacement with a new header even when it is interrupted', async () => {
    await stream(args)
    const replacement = JSON.stringify({ document: JSON.stringify({ ...doc, title: 'Revised', blocks: doc.blocks.slice(0, 1) }) })
    await render({ ...recordToUi(row), status: 'stopped', toolEvents: [{ id: 'call_0', name: 'intelligent_ui', arguments: replacement, done: true }] })
    expect(host.querySelector('.iui-title')?.textContent).toBe('Revised')
    expect(host.querySelectorAll('[data-block-id]')).toHaveLength(1)
    expect(host.textContent).not.toContain('Keep this paragraph.')
  })
  it('does not reuse the last draft for another call', async () => {
    await stream(args)
    checkCard()
    await stream('{', 'call_1')
    expect(host.querySelector('[data-block-id]')).toBeNull()
    expect(host.textContent).toMatch(/Before\.[\s\S]*After\./)
  })
})
