// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspace } from '@lcl/engine'
import '../../tangu/store/standalone'
import { useApp } from '../../stores/appStore'
import { usePageStore } from '../../amadeus/store/pageStore'
import type { SessionRecord } from '../../types'
import { Composer2 } from './Composer2'
import { NEW_CHAT_DRAFT, panelDraftKey, sessionCreatedFor, setDraftField, useComposerDrafts } from './composerDrafts'
import { panelScope, readPanelLink, rememberPanelSession, usePanelSession, type PanelSession } from './panelSession'

const scope = (a = 'one', target = 'home', root = '/a', file = 'note:log.md', space = 'notes') =>
  panelScope(a, 1, target, root, file, space)
const before = useApp.getState()
const oldTabs = useWorkspace.getState().mainTabs
const oldVault = usePageStore.getState().vaultRoot
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
let panel: PanelSession
const probe = () => { panel = usePanelSession(); return null }
const session = { id: 'notes', title: 'Interview', archived: false } as SessionRecord
const mount = () => act(async () => { root.render(React.createElement(probe)) })
const open = (filePath: string, front = true) => act(async () => {
  useWorkspace.setState({ mainTabs: [{ id: 'file', type: 'amadeus-editor', active: false, front, title: '', closable: true, followActive: false, sig: '', filePath }] })
})
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  document.body.appendChild(host)
  root = createRoot(host)
  useComposerDrafts.setState({}, true)
  usePageStore.setState({ vaultRoot: '/a' })
  useApp.setState({ activeId: 'travel', sessions: [session], authInfo: { loggedIn: true, accountId: 'one' } as NonNullable<typeof before.authInfo> })
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  useApp.setState(before, true)
  useWorkspace.setState({ mainTabs: oldTabs })
  usePageStore.setState({ vaultRoot: oldVault })
  useComposerDrafts.setState({}, true)
})

it('uses account, target, vault and complete path, and a separate blank for each fileless Space', () => {
  const keys = [scope(), scope('two'), scope('one', 'unit:other'), scope('one', 'home', '/b'),
    scope('one', 'home', '/a', 'note:other/log.md'), scope('one', 'home', '/a', ''), scope('one', 'home', '/a', '', 'other')]
  expect(new Set(keys.map(s => s.key)).size).toBe(keys.length)
  expect(keys[5].storage).toBeNull()
  expect(panelScope(null, 1, 'home', '/a', 'note:log.md', 'notes').storage).toBeNull()
  expect(panelScope('one', 1, 'home', null, 'note:log.md', 'notes').storage).toBeNull()
})

it('never replaces an unreadable link and does not store the title or the draft', () => {
  const doc = scope('private')
  localStorage.setItem(doc.storage!, 'bad json')
  rememberPanelSession(doc, 'new')
  expect(localStorage.getItem(doc.storage!)).toBe('bad json')
  const valid = scope('valid')
  rememberPanelSession(valid, 'own')
  expect(readPanelLink(valid.storage!)).toBe('own')
  const write = vi.fn()
  vi.stubGlobal('localStorage', { getItem: () => { throw Error('offline') }, setItem: write })
  try {
    rememberPanelSession(valid, 'different')
    expect(write).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
  expect(readPanelLink(valid.storage!)).toBe('own')
})

it('opens blank, keeps the current visit, offers a finished chat on return and recovers unfinished work', async () => {
  await open('interview.md')
  await mount()
  expect(panel.activeId).toBeNull()
  expect(panel.resumeTitle).toBeNull()
  const a = panel.draftKey
  setDraftField(NEW_CHAT_DRAFT, 'text', 'main draft')
  await act(async () => { panel.created('notes') })
  expect(panel.activeId).toBe('notes')
  await act(async () => { root.render(null) })
  await mount()
  expect(panel.activeId).toBe('notes')
  await open('elsewhere.md')
  expect(panel.activeId).toBeNull()
  expect(panel.draftKey).not.toBe(a)
  await open('interview.md')
  expect(panel.activeId).toBeNull()
  expect(panel.resumeTitle).toBe('Interview')
  await act(async () => { setDraftField(a, 'quoteDraft', { sid: null, list: ['excerpt'] }) })
  await act(async () => { panel.resume() })
  const boundDraft = panel.draftKey
  expect(boundDraft).not.toBe('notes')
  expect(useComposerDrafts.getState()[boundDraft].quoteDraft).toEqual({ sid: 'notes', list: ['excerpt'] })
  await open('elsewhere.md')
  await open('interview.md')
  expect(panel.activeId).toBe('notes')
  await act(async () => { panel.fresh() })
  expect(panel.activeId).toBeNull()
  expect(useComposerDrafts.getState()[boundDraft].quoteDraft.list).toEqual(['excerpt'])
  expect(useComposerDrafts.getState()[NEW_CHAT_DRAFT].text).toBe('main draft')
  await act(async () => { useComposerDrafts.setState({}, true); useApp.setState({ runningBySession: { notes: 'run' } }) })
  await open('elsewhere.md')
  await open('interview.md')
  expect(panel.activeId).toBe('notes')
  await act(async () => { useApp.setState({ runningBySession: {} }) })
  expect(panel.activeId).toBe('notes')
  await act(async () => { useApp.setState({ sessions: [], archivedSessions: [session] }) })
  expect(panel.activeId).toBeNull()
  expect(panel.resumeTitle).toBeNull()
  expect(useApp.getState().activeId).toBe('travel')
})

it('can return to an earlier draft after starting another session in the same document', async () => {
  await open('two-sessions.md')
  await mount()
  await act(async () => {
    useApp.setState({ sessions: [session, { ...session, id: 'second' }] })
    panel.created('notes')
  })
  const key = panel.draftKey
  await act(async () => { setDraftField(key, 'text', 'unfinished'); panel.fresh() })
  await act(async () => { panel.created('second') })
  await open('different.md')
  expect(panel.olderDrafts).toHaveLength(0)
  await open('two-sessions.md')
  expect(panel.olderDrafts.map(row => row.id)).toEqual(['notes'])
  const fresh = panel.draftKey
  await act(async () => { setDraftField(fresh, 'text', 'another'); panel.resume('notes') })
  expect(panel.activeId).toBe('notes')
  expect(useComposerDrafts.getState()[panel.draftKey].text).toBe('unfinished')
  await act(async () => { panel.fresh() })
  expect(useComposerDrafts.getState()[panel.draftKey].text).toBe('another')
})

it('reads an existing link only for the foreground document, and never reopens archived or missing sessions', async () => {
  const doc = scope('one', 'home', '/a', 'note:past.md')
  localStorage.setItem(doc.storage!, JSON.stringify('notes'))
  await open('past.md', false)
  await mount()
  expect(panel.resumeTitle).toBeNull()
  setDraftField('notes', 'text', 'in the main view only')
  await open('past.md')
  expect(panel.resumeTitle).toBe('Interview')
  expect(panel.activeId).toBeNull()
  await act(async () => { useApp.setState({ sessions: [{ ...session, archived: true }] }) })
  expect(panel.resumeTitle).toBeNull()
  await act(async () => { useApp.setState({ sessions: [] }) })
  expect(panel.resumeTitle).toBeNull()
})

it('a late creation updates only the originating document, including after changing accounts', async () => {
  await open('late.md')
  await mount()
  const resolve = panel.created
  await open('other.md')
  await act(async () => { resolve('notes') })
  expect(panel.activeId).toBeNull()
  expect(panel.resumeTitle).toBeNull()
  await open('late.md')
  expect(panel.resumeTitle).toBe('Interview')
  await act(async () => { useApp.setState({ authInfo: { ...useApp.getState().authInfo!, accountId: 'two' } }) })
  expect(panel.resumeTitle).toBeNull()
  expect(panel.activeId).toBeNull()
})

it('identical concurrent messages keep their own draft, attachments and quote on rejection', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No network in this test')))
  const receipts = new Map<string, { text: string; create: (id: string) => void; finish: (ok: boolean) => void }>()
  const keys = ['first', 'second']
  for (const name of keys) {
    const key = panelDraftKey(name, null)
    setDraftField(key, 'text', 'same')
    setDraftField(key, 'quoteDraft', { sid: null, list: ['quote'] })
    setDraftField(key, 'attachments', [{ name, size: 1, data: 'AA==', mimeType: 'text/plain' }])
  }
  await act(async () => {
    root.render(<>{keys.map(key => <Composer2 key={key} sessionId={null} panel={{ key, file: '', created() {}, openMode() {} }} quotes={['quote']}
      disabled={false} running={false} execConfig={{ execMode: 'host', approvalMode: 'auto-edit' }}
      onExecConfigChange={() => {}} onStop={() => {}} onSend={(_text, _attachments, _ws, _skills, _mentions, opts) =>
        new Promise<boolean>(finish => { receipts.set(key, { text: _text, create: opts!.onPanelCreated!, finish }) })} />)}</>)
  })
  await act(async () => { host.querySelectorAll<HTMLButtonElement>('.t2c-send').forEach(b => b.click()) })
  expect(receipts.size).toBe(2)
  await act(async () => {
    const outgoing = receipts.get('first')!.text
    expect(outgoing).toContain('> quote')
    expect(receipts.get('second')!.text).toBe(outgoing)
    sessionCreatedFor(outgoing, 'main')
    receipts.get('second')!.create('B')
    receipts.get('first')!.create('A')
    setDraftField(panelDraftKey('first', 'A'), 'quoteDraft', { sid: 'A', list: ['quote', 'later'], notes: { later: 'keep' } })
    receipts.get('first')!.finish(true)
    receipts.get('second')!.finish(false)
  })
  const drafts = useComposerDrafts.getState()
  expect(Object.keys(drafts)).toHaveLength(2)
  expect(drafts[panelDraftKey('first', 'A')]).toMatchObject({
    text: '', attachments: [], quoteDraft: { sid: 'A', list: ['later'], notes: { later: 'keep' } },
  })
  expect(drafts[panelDraftKey('second', 'B')]).toMatchObject({ text: 'same', quoteDraft: { sid: 'B', list: ['quote'] }, attachments: [{ name: 'second' }] })
})
