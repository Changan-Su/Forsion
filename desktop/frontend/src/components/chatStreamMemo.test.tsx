// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Processor } from 'unified'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePageStore } from '../amadeus/store/pageStore'
import { LocaleProvider } from '../i18n'
import { useApp } from '../stores/appStore'
import '../tangu/store/standalone'
import type { ToolEvent, UiMessage } from '../types'
import { EditorialMessage, type FileCtx } from '../views/chat2/EditorialMessage'
import * as refs from './chatFileRefs'

// Count the parser installed on ReactMarkdown, including hits in the Markdown tree cache.
const parsed = vi.hoisted(() => vi.fn())
vi.mock('./markdownParse', async load => {
  const actual = await load<typeof import('./markdownParse')>()
  return { ...actual, remarkCachedParse(this: Processor) {
    actual.remarkCachedParse.call(this)
    const parse = this.parser!
    this.parser = (source, file) => {
      parsed(source)
      return parse(source, file)
    }
  } }
})

const initial = useApp.getState()
const vaultRoot = usePageStore.getState().vaultRoot
const fileCtx: FileCtx = { sessionId: 'chat', execMode: 'host', cfg: initial.cfg }
const finished: ToolEvent = {
  id: 'first', name: 'write_file', done: true, result: 'ok',
  arguments: JSON.stringify({ path: 'Work.ts', content: 'completed-body-' + 'x'.repeat(24000) }),
}
const pending: ToolEvent = { id: 'second', name: 'write_file', arguments: '{"path":"Notes.ts","content":"', done: false }
let host: HTMLDivElement, root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')))
  vi.stubGlobal('tangu', { readHostFile: vi.fn() })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useApp.setState({ configBySession: { chat: { cwd: '/Work', execMode: 'host' } }, desktopConfig: { ...initial.desktopConfig!, mode: 'managed' } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useApp.setState(initial, true)
  usePageStore.setState({ vaultRoot })
  parsed.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render(event: ToolEvent, tail = '', displayFiles?: UiMessage['displayFiles']) {
  const content = 'See Work.ts and Notes.ts.\n\nMore details.\n\nTail ' + tail
  const msg: UiMessage = {
    id: 'answer', role: 'assistant', status: 'streaming', timestamp: 1, content, displayFiles,
    segments: [{ t: 'text', text: content }, { t: 'tools', ids: [finished.id, event.id] }],
    toolEvents: [finished, event],
  }
  act(() => root.render(<LocaleProvider><EditorialMessage msg={msg} fileCtx={fileCtx} /></LocaleProvider>))
}

it('keeps completed Markdown and the file index across 50 argument and text deltas', () => {
  const index = vi.spyOn(refs, 'chatFileIndex')
  const paragraphs = () => parsed.mock.calls.filter(([source]) => source.startsWith('See Work.ts'))
  render(pending)
  expect(paragraphs()).toHaveLength(1)
  expect(index).toHaveBeenCalled()
  parsed.mockClear()
  index.mockClear()
  for (let i = 1; i <= 50; i++) render({ ...pending, arguments: pending.arguments + 'x'.repeat(i) }, String(i))
  expect(host.textContent).toContain('Tail 50')
  expect(parsed).toHaveBeenCalled()
  expect(paragraphs()).toHaveLength(0)
  expect(index).toHaveBeenCalledTimes(0)
})

it('does not serialize a completed write while another call streams', () => {
  render(pending)
  const stringify = vi.spyOn(JSON, 'stringify')
  render({ ...pending, arguments: pending.arguments + 'x' })
  const copies = stringify.mock.results.filter(r => r.type === 'return' && r.value?.includes('completed-body-')).length
  stringify.mockRestore()
  expect(copies).toBe(0)
})

const links = () => Array.from(host.querySelectorAll('.t2-content [data-chat-file]'), a => a.getAttribute('data-chat-file'))

it('updates links when display files, the working directory or the vault change', () => {
  const file = { name: 'Notes.ts', path: 'Notes.ts' }
  render(pending, '', [file])
  expect(links()).toContain('/Work/Notes.ts')
  render(pending, '', [{ ...file, sourceSessionId: 'other' }])
  expect(links()).not.toContain('/Work/Notes.ts')
  act(() => useApp.setState({ configBySession: { chat: { cwd: '/Notes', execMode: 'host' } } }))
  expect(links()).toEqual(['/Notes/Work.ts'])
  act(() => usePageStore.setState({ vaultRoot: '/Notes' }))
  expect(links()).toEqual([])
})

it('links a completed file in existing Markdown and removes ineligible links', async () => {
  const open = vi.fn()
  useApp.setState({ activeId: 'chat', desktopConfig: { ...useApp.getState().desktopConfig!, agentDeskEnabled: true }, deskShowFile: open })
  render(pending)
  expect(links()).toEqual(['/Work/Work.ts'])
  const complete = { ...pending, done: true, result: 'ok', arguments: '{"path":"Notes.ts"}' }
  render(complete)
  expect(links()).toEqual(['/Work/Work.ts', '/Work/Notes.ts'])
  await act(async () => {
    host.querySelector<HTMLElement>('[data-chat-file="/Work/Notes.ts"]')!.click()
    await vi.dynamicImportSettled()
  })
  expect(open).toHaveBeenCalledWith('chat', '/Work/Notes.ts', expect.objectContaining({ type: 'wsfile' }))
  for (const patch of [{ isError: true }, { parked: true }, { result: 'Error: denied' }, { result: undefined }]) {
    render({ ...complete, ...patch })
    expect(links()).toEqual(['/Work/Work.ts'])
    render(complete)
    expect(links()).toContain('/Work/Notes.ts')
  }
})
