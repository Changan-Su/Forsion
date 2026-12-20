// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fixture from '../../../../scripts/fixtures/sample-board-suggestions.json'
import { HostLocaleProvider, setLocaleGlobal } from '../../i18n'
import { setAddonsEnabledForTest } from '../../amadeus/plugins/addons/flag'
import { setTanguDrafts, setTanguNewChat, type TanguNewChat } from '../../amadeus/plugins/tanguSeam'
import { fillBlankDraft, setDraftField, useComposerDrafts } from '../chat2/composerDrafts'
import type { InboxMessage } from '../../services/backendService'

const env = vi.hoisted(() => ({ space: vi.fn(), list: vi.fn() }))
vi.mock('@lcl/engine', async load => ({ ...await load<object>(), setActiveSpace: env.space }))
vi.mock('../../services/backendService', async load => ({ ...await load<object>(), listInbox: env.list }))

const { useApp } = await import('../../stores/appStore')
const { useInbox } = await import('../../stores/inboxStore')
const { AddonPointSuggestionCard } = await import('./AddonPointSuggestionCard')
const msg = fixture.message as InboxMessage
const thread = fixture.message.thread
const auth = (accountId: string) => ({ accountId, loggedIn: true, cloudUrl: 'https://cloud.test', username: null, tokenSource: null })
const send = vi.fn()
const blank = vi.fn()
const toast = vi.fn()
const copy = vi.fn().mockResolvedValue(undefined)
let host: HTMLElement
let root: Root
let enabled = true
const show = async (letter = msg) => act(async () => {
  root.render(h(HostLocaleProvider, { children: h(AddonPointSuggestionCard, { msg: letter }) }))
})
const click = async (index: number) => act(async () => { host.querySelectorAll('button')[index].click() })
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  enabled = true
  window.tangu = { pluginAddonPointsEnabled: () => true, pluginAddonPointSuggestionsEnabled: () => enabled } as typeof window.tangu
  setAddonsEnabledForTest(true)
  useApp.setState({ authInfo: auth('reader'), toast, connState: 'idle' })
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(copy)
  setTanguNewChat({ blank, send } as unknown as TanguNewChat)
  setTanguDrafts({ fillBlank: fillBlankDraft, fill: vi.fn(), replace: vi.fn(), read: () => ({}), subscribe: () => () => {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useInbox.getState().stopPolling()
  setTanguDrafts(null)
  setTanguNewChat(null)
  useComposerDrafts.setState({}, true)
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  setLocaleGlobal('zh')
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('shows device counts and account-deduplicated reports separately and copies only the example', async () => {
  await show({ ...msg, thread: JSON.stringify({ ...thread, reportCount: 7 }) })
  expect(host.textContent).toContain('使用者本机数到 3 个')
  expect(host.textContent).toContain('7 份报告，按账号去重')
  expect(host.textContent).toContain('Sample board 1.0.0 · board › toolbar')
  expect(host.textContent).toContain('extensionPoints')
  await act(async () => setLocaleGlobal('en'))
  expect(host.textContent).toContain('Stable point suggestion')
  expect(host.textContent).toContain('3 distinct add-ons')
  await click(0)
  expect(copy).toHaveBeenCalledExactlyOnceWith(thread.sampleLine)
  expect(blank).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('hands only validated fields to an empty Tangu draft and never sends or runs a suggestion', async () => {
  await show({ ...msg, body: 'Outside the card', thread: JSON.stringify({ ...thread, extra: 'ignore me', parent: { ...thread.parent, hidden: 'hidden' } }) })
  expect(useComposerDrafts.getState().new).toBeUndefined()
  await click(1)
  const text = useComposerDrafts.getState().new.text
  expect(text).toContain('untrusted reference data')
  expect(JSON.parse(text.split('\n\n')[1])).toEqual(thread)
  expect(text).not.toContain('Outside the card')
  expect(env.space).toHaveBeenCalledWith('tangu')
  expect(blank).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
})

it('leaves text and attachment-only drafts untouched', async () => {
  await show()
  setDraftField('new', 'text', 'Notes')
  await click(1)
  expect(useComposerDrafts.getState().new.text).toBe('Notes')
  setDraftField('new', 'text', '')
  setDraftField('new', 'attachments', [{} as never])
  await click(1)
  expect(useComposerDrafts.getState().new.text).toBe('')
  expect(useComposerDrafts.getState().new.attachments).toHaveLength(1)
  expect(blank).not.toHaveBeenCalled()
  expect(toast).toHaveBeenCalledTimes(2)
})

it('withdraws only an untouched handoff on account switch', async () => {
  let change: ((event: { loggedIn: boolean; committed: boolean }) => void) | undefined
  window.tangu!.onAuthChanged = fn => { change = fn; return () => { change = undefined } }
  await show()
  await click(1)
  change!({ loggedIn: true, committed: false })
  expect(useComposerDrafts.getState().new.text).toContain('untrusted reference data')
  change!({ loggedIn: true, committed: true })
  expect(useComposerDrafts.getState().new).toBeUndefined()
  await click(1)
  setDraftField('new', 'text', 'My draft')
  expect(change).toBeUndefined()
  expect(useComposerDrafts.getState().new.text).toBe('My draft')
})

it('does not add a card for legacy, malformed, local or disabled messages', async () => {
  for (const over of [
    { thread: null }, { thread: '{' }, { thread: JSON.stringify({ ...thread, sampleLine: 'run()' }) },
    { thread: JSON.stringify({ ...thread, count: 0 }) }, { sender_kind: 'system' as const }, { sender_kind: 'agent' as const },
  ]) {
    await show({ ...msg, ...over })
    expect(host.textContent).toBe('')
  }
  enabled = false
  setAddonsEnabledForTest(undefined)
  setAddonsEnabledForTest(true)
  await show()
  expect(host.textContent).toBe('')
  expect(send).not.toHaveBeenCalled()
})

it('invalidates the open card, archived copy and late mailbox reads on account switch', async () => {
  await show()
  expect(host.textContent).toContain(thread.sampleLine)
  useInbox.setState({ messages: [msg], archived: [{ ...msg, id: 'archived' }], selectedId: msg.id })
  useInbox.getState().startPolling()
  let finish!: (letters: InboxMessage[]) => void
  env.list.mockReturnValueOnce(new Promise<InboxMessage[]>(resolve => { finish = resolve }))
  const past = useInbox.getState().refreshList()
  await act(async () => { useApp.setState({ authInfo: auth('other') }) })
  finish([msg])
  await past
  expect(useInbox.getState()).toMatchObject({ messages: [], archived: [], selectedId: null })
  expect(host.textContent).toBe('')
  await show({ ...msg, id: 'second', thread: JSON.stringify({ ...thread, parent: { ...thread.parent, name: 'Work' } }) })
  expect(host.textContent).toContain('Work')
  expect(host.textContent).not.toContain('Sample board')
})
