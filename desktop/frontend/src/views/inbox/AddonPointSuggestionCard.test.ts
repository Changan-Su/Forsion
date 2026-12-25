// @vitest-environment happy-dom
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fixture from '../../../../scripts/fixtures/sample-board-suggestions.json'
import { HostLocaleProvider, setLocaleGlobal } from '../../i18n'
import { setAddonsEnabledForTest } from '../../amadeus/plugins/addons/flag'
import { setTanguDrafts, setTanguNewChat, type TanguNewChat } from '../../amadeus/plugins/tanguSeam'
import { fillBlankDraft, setDraftField, useComposerDrafts, watchInboxDraftAccounts } from '../chat2/composerDrafts'
import type { InboxMessage } from '../../services/backendService'
import { provideInboxChannel } from '../../services/inboxChannel'

const env = vi.hoisted(() => ({ space: vi.fn(), list: vi.fn() }))
vi.mock('@lcl/engine', async load => ({ ...await load<object>(), setActiveSpace: env.space }))
vi.mock('../../services/backendService', async load => ({ ...await load<object>(), listInbox: env.list, getInboxUnreadCount: async () => ({ count: 0, latestId: null }) }))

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
let stopDraftAccounts: () => void
const show = async (letter = msg) => act(async () => {
  useInbox.setState({ messages: [letter], selectedId: letter.id })
  root.render(h(HostLocaleProvider, { children: h(AddonPointSuggestionCard, { msg: letter }) }))
})
const click = async (index: number) => act(async () => { host.querySelectorAll('button')[index].click() })
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  enabled = true
  window.tangu = { pluginAddonPointsEnabled: () => true, pluginAddonPointSuggestionsEnabled: () => enabled } as typeof window.tangu
  setAddonsEnabledForTest(true)
  stopDraftAccounts = watchInboxDraftAccounts(useApp)
  useApp.setState({ authInfo: auth('reader'), toast, connState: 'idle', newChatCfg: {}, newChatModel: null, newChatWs: null })
  useInbox.setState({ messages: [], archived: [], selectedId: null, listLoaded: false, archivedLoaded: false, unreadCount: 0 })
  env.list.mockReset().mockResolvedValue([])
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
  provideInboxChannel('test', null)
  stopDraftAccounts()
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

const changeAccount = (id: string | null) => act(async () => {
  useApp.setState({ authInfo: id === null ? null : auth(id) })
})

it('parks an edited suggestion with its attachments and restores each account separately', async () => {
  await show()
  await click(1)
  setDraftField('new', 'text', 'Reader edits')
  setDraftField('new', 'attachments', [{ name: 'Notes' } as never])
  const edited = useComposerDrafts.getState().new
  await show({ ...msg, thread: null })
  await changeAccount(null)
  expect(useComposerDrafts.getState().new).toBeUndefined()
  await changeAccount('other')
  expect(useComposerDrafts.getState().new).toBeUndefined()
  await show({ ...msg, id: 'second' })
  await click(1)
  setDraftField('new', 'text', 'Other edits')
  await changeAccount('reader')
  expect(useComposerDrafts.getState().new).toEqual(edited)
  await changeAccount('other')
  expect(useComposerDrafts.getState().new.text).toBe('Other edits')
  expect(useComposerDrafts.getState().new.attachments).toEqual([])
})

it('keeps an ordinary draft made while the originating account is away', async () => {
  await show()
  await click(1)
  const original = useComposerDrafts.getState().new.text
  await changeAccount('other')
  setDraftField('new', 'text', 'Work')
  await changeAccount('reader')
  expect(useComposerDrafts.getState().new.text).toBe(original)
  await changeAccount('other')
  expect(useComposerDrafts.getState().new.text).toBe('Work')
})

it.each([
  { newChatWs: { kind: 'local', key: 'Notes', name: 'Notes', path: 'Notes' } as const },
  { newChatModel: 'selected-model' },
  { newChatCfg: { agentSlug: 'writer' } },
])('protects previously selected chat settings %j', async config => {
  useApp.setState(config)
  await show()
  await click(1)
  expect(blank).not.toHaveBeenCalled()
  expect(useComposerDrafts.getState().new).toBeUndefined()
  expect(useApp.getState()).toMatchObject(config)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('先清空或另开一个对话'), true)
})

it('keeps the mailbox during transient authentication loss', async () => {
  await show()
  useInbox.setState({ archived: [{ ...msg, id: 'archived' }], archivedLoaded: true, listLoaded: true, unreadCount: 4 })
  useInbox.getState().startPolling()
  const before = useInbox.getState()
  await changeAccount(null)
  expect(useInbox.getState()).toBe(before)
  expect(host.textContent).not.toContain(thread.sampleLine)
  await changeAccount('reader')
  expect(useInbox.getState()).toBe(before)
  expect(host.textContent).toContain(thread.sampleLine)
  expect(env.list).not.toHaveBeenCalled()
})

it('does not observe account changes when suggestions are disabled', async () => {
  enabled = false
  await show()
  useInbox.getState().startPolling()
  const before = useInbox.getState()
  await changeAccount(null)
  await changeAccount('other')
  expect(useInbox.getState()).toBe(before)
  expect(env.list).not.toHaveBeenCalled()
})

it('reloads both lists only when the new account is ready after an unknown interval', async () => {
  await show()
  useInbox.getState().startPolling()
  const fresh = { ...msg, id: 'fresh' }
  const archived = { ...msg, id: 'fresh-archived' }
  env.list.mockImplementation(async (_target, filter) => [filter === 'archived' ? archived : fresh])
  await changeAccount(null)
  await changeAccount('other')
  expect(useInbox.getState()).toMatchObject({ messages: [], archived: [], selectedId: null })
  expect(env.list).not.toHaveBeenCalled()
  await act(async () => { useApp.setState({ connState: 'ok' }) })
  expect(useInbox.getState()).toMatchObject({ messages: [fresh], archived: [archived], listLoaded: true, archivedLoaded: true })
  expect(env.list).toHaveBeenCalledTimes(2)
})

it('reloads the archive when a replacement inbox channel becomes ready after sign-out', async () => {
  await show()
  useInbox.getState().startPolling()
  await act(async () => { useApp.setState({ authInfo: { ...auth('reader'), loggedIn: false } }) })
  expect(useInbox.getState().messages).toEqual([])
  await changeAccount('other')
  expect(env.list).not.toHaveBeenCalled()
  const archived = { ...msg, id: 'other-archived' }
  env.list.mockImplementation(async (_target, filter) => filter === 'archived' ? [archived] : [])
  await act(async () => {
    provideInboxChannel('test', {
      list: vi.fn(), unreadCount: vi.fn(), patch: vi.fn(), readAll: vi.fn(), remove: vi.fn(), claim: vi.fn(),
    })
  })
  expect(useInbox.getState()).toMatchObject({ messages: [], archived: [archived], listLoaded: true, archivedLoaded: true })
  expect(env.list).toHaveBeenCalledTimes(2)
})

it('shows a placeholder while identity is unknown then resolves the same letter', async () => {
  await changeAccount(null)
  useInbox.getState().startPolling()
  await show()
  expect(host.querySelector('[aria-busy="true"]')).toBeTruthy()
  expect(host.querySelector('button')).toBeNull()
  await changeAccount('reader')
  expect(host.textContent).toContain(thread.sampleLine)
  expect(host.querySelectorAll('button')).toHaveLength(2)
})

it('does not revive a previous generation when the same account returns', async () => {
  await show()
  useInbox.getState().startPolling()
  await changeAccount('other')
  await changeAccount('reader')
  expect(host.querySelector('button')).toBeNull()
  await show({ ...msg, thread: JSON.stringify({ ...thread, parent: { ...thread.parent, name: 'Fresh' } }) })
  expect(host.textContent).toContain('Fresh')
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
