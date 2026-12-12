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
describe('Intelligent UI arguments and transcript replay', () => {
  it('uses only the owning answer’s structured web results, inline and in unsegmented history', async () => {
    const url = 'https://example.org/guide'
    const card = { version: 1, id: 'ref', title: 'Guide', inputs: [],
      resources: [{ id: 's', kind: 'source', url, title: 'Supplied', sourceRef: 'w' }],
      blocks: [{ id: 'list', kind: 'sources', resourceIds: ['s'] }] }
    const msg = recordToUi({ ...row,
      tool_calls: [{ id: 'w', function: { name: 'web_search', arguments: '{}' }, ui_content_offset: 7 },
        { id: 'call_0', function: { name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(card) }) }, ui_content_offset: 7 }],
      tool_results: [{ tool_call_id: 'w', content: 'Results', metadata: { sources: [{ url, title: 'From metadata', retrievedAt: Date.UTC(2026, 1, 1) }] } }, ...row.tool_results],
    })
    for (const segments of [msg.segments, undefined]) {
      await render({ ...msg, segments })
      expect(host.querySelector('.iui-source')?.textContent).toMatch(/From metadata.*example.org.*2026/)
      await render({ ...msg, segments, toolEvents: msg.toolEvents?.slice(1) })
      expect(host.querySelector('.iui-source')?.textContent).toMatch(/Supplied.*(链接|Link)/)
    }
  })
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
