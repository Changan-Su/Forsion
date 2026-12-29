// @vitest-environment happy-dom
import fc from 'fast-check'
import { act, createElement, Profiler, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getView, useCommandStore, useNav, useWorkspace } from '@lcl/engine'
import { usePageStore } from '../../amadeus/store/pageStore'
import { installEngine } from '../../bootstrapEngine'
import { registerTanguCommands, registerTanguViews } from '../../features/tangu'
import { observeStartupUi } from '../../../../electron/startupTimingPreload'
import { LocaleProvider } from '../../i18n'
import type { VoicePreview } from '../../services/voiceInputStream'
import { useApp } from '../../stores/appStore'
import '../../tangu/store/standalone'
import { openSpecial } from '../SpecialViews'
import { Composer2 } from './Composer2'
import { NEW_CHAT_DRAFT, clearDraft, setDraftField } from './composerDrafts'

vi.mock('@lcl/engine/workspaceStore', async () => import('@lcl/engine/singleColumnStore'))

vi.mock('../../services/backendService', async (load) => ({
  ...await load<typeof import('../../services/backendService')>(),
  getCustomCommands: async () => [],
}))

const voice = vi.hoisted(() => ({ preview: null as VoicePreview | null, recording: false, toggle: vi.fn() }))
vi.mock('../../hooks/useVoiceInput', async (load) => {
  const actual = await load<typeof import('../../hooks/useVoiceInput')>()
  return { ...actual, useVoiceInput: (...args: Parameters<typeof actual.useVoiceInput>) => ({
    ...actual.useVoiceInput(...args), preview: voice.preview, recording: voice.recording, toggle: voice.toggle,
  }) }
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  clearDraft(NEW_CHAT_DRAFT)
  voice.preview = null
  voice.recording = false
  voice.toggle.mockClear()
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(props: Partial<Pick<ComponentProps<typeof Composer2>, 'seedText' | 'sentHistory' | 'autoRefFromMain' | 'skills' | 'sessionId' | 'onSend' | 'disabled' | 'onStop' | 'running'>> = {}, onRender?: () => void) {
  const tree = createElement(LocaleProvider, null, createElement(Composer2, {
    sessionId: null,
    disabled: false,
    running: false,
    execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
    liveOwner: false,
    onExecConfigChange: () => {},
    onSend: async () => false,
    onStop: () => {},
    ...props,
  }))
  await act(async () => root.render(onRender ? createElement(Profiler, { id: 'composer', onRender }, tree) : tree))
  return host.querySelector<HTMLTextAreaElement>('.t2c-ta')!
}

function measure(field: HTMLTextAreaElement) {
  const height = vi.fn(() => 24 * field.value.split('\n').length)
  Object.defineProperty(field, 'scrollHeight', { get: height })
  return height
}

function input(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

const nextFrame = () => act(async () => { vi.advanceTimersToNextFrame() })

it('builds skill commands only when the current draft contains a slash', async () => {
  let reads = 0
  const skill = { get id() { reads++; return 'summary' }, name: 'Summary', description: '', icon: null, category: null }
  const field = await render({ skills: [skill] })
  await act(async () => input(field, 'Notes '))
  expect(reads).toBe(0)
  await act(async () => input(field, 'Notes /skill:su'))
  expect(host.querySelector('.t2c-menu-cmd')?.textContent).toBe('/skill:summary')
  await act(async () => input(field, 'Notes'))
  expect(host.querySelector('.t2c-menu')).toBeNull()
})

it('reads the latest note names and icons only while picking a reference', async () => {
  const { pages, icons } = usePageStore.getState()
  const commits = vi.fn()
  const field = await render({}, commits)
  const note = () => host.querySelector('.t2c-menu--refs .t2c-menu-cmd')?.textContent
  try {
    commits.mockClear()
    await act(async () => usePageStore.setState({ pages: ['A.md'], icons: { 'A.md': '🌱' } }))
    expect(commits).not.toHaveBeenCalled()
    await act(async () => input(field, '[['))
    expect(note()).toBe('🌱 A')
    await act(async () => usePageStore.setState({ pages: ['B.md'], icons: { 'B.md': '🍁' } }))
    expect(note()).toBe('🍁 B')
  } finally { await act(async () => usePageStore.setState({ pages, icons })) }
})

it('keeps automatic references tied to the visible file when enabled', async () => {
  const { mainTabs } = useWorkspace.getState()
  const { vaultRoot } = usePageStore.getState()
  const tab = { id: 'note', type: 'amadeus-editor', active: false, front: true, title: '', closable: true, followActive: false, sig: '' }
  const open = (filePath: string) => act(async () => useWorkspace.setState({ mainTabs: [{ ...tab, filePath }] }))
  try {
    usePageStore.setState({ vaultRoot: '/notes' })
    await open('first.md')
    await render({ autoRefFromMain: true })
    expect(host.querySelector('.t2c-refrow')?.textContent).toContain('first.md')
    await open('second.md')
    expect(host.querySelector('.t2c-refrow')?.textContent).toContain('second.md')
    await render({ autoRefFromMain: false })
    expect(host.querySelector('.t2c-refrow')).toBeNull()
  } finally {
    await act(async () => { useWorkspace.setState({ mainTabs }); usePageStore.setState({ vaultRoot }) })
  }
})

it('keeps a pinned composer out of unrelated session switches', async () => {
  const { activeId } = useApp.getState()
  const commits = vi.fn()
  await render({ sessionId: 'pinned' }, commits)
  commits.mockClear()
  try {
    await act(async () => useApp.setState({ activeId: 'other' }))
    expect(commits).not.toHaveBeenCalled()
  } finally { await act(async () => useApp.setState({ activeId })) }
})

describe('background agent commands', () => {
  const ws = useWorkspace.getState
  const { activeSpecial, specialEnabled, detailWsKey } = useApp.getState()
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected request')))
    installEngine(registerTanguViews)
    vi.stubGlobal('tangu', { backendStatus: vi.fn() })
    useApp.setState({ specialEnabled: { historian: true, muse: false } })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await act(async () => {
      useApp.setState({ activeSpecial, specialEnabled, detailWsKey })
      useWorkspace.setState(useWorkspace.getInitialState(), true)
      useNav.getState().reset()
    })
  })

  async function select(command: string, trigger: 'click' | 'Enter') {
    const onSend = vi.fn(async () => false)
    const field = await render({ onSend })
    await act(async () => input(field, `Notes ${command}`))
    expect(host.querySelector('.t2c-menu-cmd')?.textContent).toBe(command)
    await act(async () => {
      if (trigger === 'click') host.querySelector<HTMLButtonElement>('.t2c-menu-item')!.click()
      else field.dispatchEvent(new KeyboardEvent('keydown', { key: trigger, bubbles: true, cancelable: true }))
    })
    expect(onSend).not.toHaveBeenCalled()
    expect(field.value).toBe('Notes ')
    expect(host.querySelector('.t2c-menu')).toBeNull()
  }

  it('requests the shared page for /muse with only Historian enabled and keeps the draft without a local tab', async () => {
    const openView = vi.spyOn(ws(), 'openView').mockReturnValue(null)
    await select('/muse', 'Enter')
    expect(openView).toHaveBeenCalledExactlyOnceWith('agents-detail', {}, 'main')
    expect(useNav.getState().stacks).toEqual({})
  })

  it('targets the pinned chat for the Stop command', () => {
    registerTanguCommands()
    const stop = vi.spyOn(useApp.getState(), 'stop').mockResolvedValue(true)
    ws().openView('chat', { followActive: false, sessionId: 'pinned' }, 'main')
    useCommandStore.getState().run('stop-run')
    expect(stop).toHaveBeenCalledExactlyOnceWith('pinned')
  })

  it('opens /historian beside a pinned chat with one history entry', async () => {
    ws().setPinned({ main: [{ type: 'chat', params: {} }] })
    const chat = ws().openView('chat', { followActive: false, sessionId: 'Notes' }, 'main')!
    expect(getView('agents-detail')?.singleton).toBe(true)
    await select('/historian', 'click')
    const target = ws().getActiveLeaf()!
    expect(target).toMatchObject({ type: 'agents-detail', loc: 'main' })
    expect(target.id).not.toBe(chat.id)
    expect(useNav.getState().stacks[target.id].entries.map(entry => entry.key)).toEqual(['view:agents-detail:{}'])
  })

  it('opens /muse in place and returns to the chat with one Back action', async () => {
    useApp.setState({ specialEnabled: { historian: false, muse: true } })
    const chat = ws().openView('chat', { followActive: false, sessionId: 'Notes' }, 'main')!
    await select('/muse', 'Enter')
    expect(ws().getActiveLeaf()).toMatchObject({ id: chat.id, type: 'agents-detail' })
    expect(useNav.getState().stacks[chat.id].entries.map(entry => entry.key)).toEqual(['chat:Notes', 'view:agents-detail:{}'])
    await act(async () => useNav.getState().back(chat.id))
    expect(ws().getActiveLeaf()).toMatchObject({ type: 'chat', params: { sessionId: 'Notes' } })
  })

  it.each(['/historian', '/muse'])('explains why %s is unavailable without opening a view', async (command) => {
    if (command === '/historian') vi.stubGlobal('tangu', { cloudWeb: true })
    else useApp.setState({ specialEnabled: { historian: false, muse: false } })
    const openView = vi.spyOn(ws(), 'openView')
    await select(command, 'Enter')
    expect(openView).not.toHaveBeenCalled()
    expect(host.querySelector('.t2c-hint')?.textContent).toContain('本地引擎')
  })

  it('restores the workspace key on back between workspace details', async () => {
    openSpecial('workspace', 'Notes')
    openSpecial('workspace', 'Work')
    const target = ws().getActiveLeaf()!
    expect(useApp.getState().detailWsKey).toBe('Work')
    await act(async () => useNav.getState().back(target.id))
    expect(useApp.getState().detailWsKey).toBe('Notes')
  })
})

it.each(['splash', 'disabled', 'onboarding', 'modal', 'focus trap'])('reports typing only after an editable composer is accessible (%s)', async scenario => {
  const splashShown = scenario === 'splash'
  const mark = vi.fn()
  const blocked = vi.fn()
  const observed = new Set<Element>()
  const observe = vi.fn((el: Element) => { observed.add(el) })
  let report!: (entries: Partial<IntersectionObserverEntry>[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof report) { report = callback }
    observe = observe
    unobserve(el: Element) { observed.delete(el) }
    disconnect() { observed.clear() }
  })
  vi.stubGlobal('tangu', { mainPanelReady: vi.fn() })
  host.id = 'root'
  document.documentElement.dataset.window = 'main'
  const splash = document.createElement('div')
  splash.id = 'tangu-splash'
  if (splashShown) document.body.prepend(splash)
  const hit = vi.spyOn(document, 'elementFromPoint')
  try {
    const field = await render({ disabled: scenario === 'disabled' })
    const shell = host.firstElementChild as HTMLElement
    shell.classList.add('shell-host')
    const backdrop = document.createElement('div')
    if (scenario === 'onboarding') shell.style.visibility = 'hidden'
    if (scenario === 'modal' || scenario === 'focus trap') {
      backdrop.className = 'u-backdrop'
      const dialog = backdrop.appendChild(document.createElement('div'))
      dialog.setAttribute('aria-modal', 'true')
      host.appendChild(backdrop)
      if (scenario === 'focus trap') dialog.appendChild(document.createElement('button')).focus()
    }
    hit.mockImplementation(() => scenario === 'modal' && backdrop.isConnected ? backdrop : field)
    Object.defineProperty(field, 'checkVisibility', { value: () => shell.style.visibility !== 'hidden' })
    const entry = { target: field, isIntersecting: true, intersectionRect: new DOMRect(4, 8, 80, 24) }
    observeStartupUi(mark, blocked)
    if (splashShown) {
      expect(mark).not.toHaveBeenCalled()
      splash.remove()
      await vi.waitFor(() => expect(mark).toHaveBeenCalledWith('clickable'))
    } else if (scenario === 'disabled') {
      expect(observed.size).toBe(0)
      await render({ disabled: false })
    }
    expect(observed.has(field)).toBe(true)
    report([{ target: field, isIntersecting: false }])
    expect(mark.mock.calls).toEqual([['clickable']])
    field.readOnly = true
    report([entry])
    expect(mark).toHaveBeenCalledTimes(1)
    field.readOnly = false
    if (scenario === 'onboarding' || backdrop.isConnected) {
      report([entry])
      expect(mark.mock.calls).toEqual([['clickable']])
      expect(blocked.mock.calls).toEqual([[true]])
      shell.style.removeProperty('visibility')
      backdrop.remove()
      await vi.waitFor(() => expect(observe).toHaveBeenCalledTimes(2))
      expect(blocked.mock.calls).toEqual([[true], [false]])
    }
    report([entry])
    expect(hit).toHaveBeenLastCalledWith(44, 20)
    expect(mark.mock.calls).toEqual([['clickable'], ['inputReady']])
    expect(observed.size).toBe(0)
  } finally {
    hit.mockRestore()
    splash.remove()
    delete document.documentElement.dataset.window
  }
})

it('measures committed textarea input once and clears the inline height for an empty draft', async () => {
  const field = await render()
  const height = measure(field)
  await act(async () => input(field, 'one\ntwo\nthree'))
  expect(field.style.height).toBe('72px')
  await nextFrame()
  expect(height).toHaveBeenCalledTimes(1)
  await act(async () => input(field, ''))
  expect(field.style.height).toBe('')
  expect(height).toHaveBeenCalledTimes(1)
})

it('measures a seeded draft once while keeping the deferred focus', async () => {
  const field = await render()
  const height = measure(field)
  await render({ seedText: 'one\ntwo' })
  await nextFrame()
  expect(field.style.height).toBe('48px')
  expect(document.activeElement).toBe(field)
  expect(height).toHaveBeenCalledTimes(1)
})

it('recalls multiline history with one measurement and moves the caret to the end', async () => {
  const recalled = 'one\ntwo'
  const field = await render({ sentHistory: [recalled] })
  const height = measure(field)
  await act(async () => {
    field.focus()
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  })
  await nextFrame()
  expect(field.value).toBe(recalled)
  expect(field.style.height).toBe('48px')
  expect(field.selectionStart).toBe(recalled.length)
  expect(field.selectionEnd).toBe(recalled.length)
  expect(height).toHaveBeenCalledTimes(1)
})

it('keeps the composer out of animation frames between toolbar breakpoints', async () => {
  type Notify = (entries: { contentRect: { width: number } }[]) => void
  const callbacks = new Set<Notify>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: Notify) {}
    observe(el: Element) { if (el.classList.contains('t2c-card')) callbacks.add(this.callback) }
    disconnect() { callbacks.delete(this.callback) }
  })
  const commits = vi.fn()
  const resize = (width: number) => act(async () => {
    for (const notify of [...callbacks]) notify([{ contentRect: { width } }])
  })
  const input = await render({ running: true }, commits)
  const toolbar = () => host.querySelector('.t2c-row')!
  await resize(760)
  commits.mockClear()
  for (const width of [755, 718, 649, 600, 526, 488, 480.5]) await resize(width)
  expect(commits).not.toHaveBeenCalled()
  await resize(480)
  expect(toolbar().hasAttribute('data-compact')).toBe(true)
  commits.mockClear()
  for (const width of [479, 426, 370]) await resize(width)
  expect(commits).not.toHaveBeenCalled()
  const tip = input.placeholder
  await resize(360)
  expect(input.placeholder).not.toBe(tip)
  const short = input.placeholder
  commits.mockClear()
  for (const width of [359, 348, 292]) await resize(width)
  expect(commits).not.toHaveBeenCalled()
  await resize(260)
  expect(toolbar().hasAttribute('data-tight')).toBe(true)
  expect(input.placeholder).toBe(short)
  await resize(260.5)
  expect(toolbar().hasAttribute('data-tight')).toBe(false)
  await resize(481)
  expect(toolbar().hasAttribute('data-compact')).toBe(false)
  expect(input.placeholder).not.toBe(short)
})

it('remeasures when a hidden draft gains width and ignores resize notices at the same width', async () => {
  let resize: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe(element: Element) {
      if (element instanceof HTMLTextAreaElement) resize = this.callback
    }
    disconnect() {}
  })

  const field = await render()
  let width = 0
  let visible = true
  Object.defineProperty(field, 'clientWidth', { get: () => visible ? width : 0 })
  const height = vi.fn(() => !visible || width === 0 ? 0 : width < 200 ? 96 : 48)
  Object.defineProperty(field, 'scrollHeight', { get: height })
  await act(async () => input(field, 'one\ntwo'))
  expect(field.style.height).toBe('auto')
  expect(resize).toBeTypeOf('function')
  width = 320
  resize?.()
  expect(field.style.height).toBe('48px')
  resize?.()
  expect(height).toHaveBeenCalledTimes(2)
  width = 160
  resize?.()
  expect(field.style.height).toBe('96px')

  visible = false
  await act(async () => input(field, 'new\ndraft'))
  expect(field.style.height).toBe('auto')
  visible = true
  resize?.()
  expect(field.style.height).toBe('96px')
})

it('follows the voice preview and restores the draft height when the preview ends', async () => {
  const field = await render()
  measure(field)
  await act(async () => input(field, 'draft'))
  voice.preview = { text: 'first\nsecond\nthird', pending: '' }
  await render()
  expect(field.value).toBe('draft first\nsecond\nthird')
  expect(field.style.height).toBe('72px')
  expect(field.scrollTop).toBe(72)
  voice.preview = null
  await render()
  expect(field.value).toBe('draft')
  expect(field.style.height).toBe('24px')
})

it('94745cb04 cd766c0de 1ba64f5b3 • leaving recall restores the draft unless a real edit superseded it', async () => {
  const text = fc.array(fc.constantFrom('x', '中', '🙂', ' ', '\n'), { maxLength: 14 }).map(a => a.join(''))
  await fc.assert(fc.asyncProperty(text, text, fc.constantFrom('recall', 'typing', 'card'), async (first, second, action) => {
    const a = { sessionId: 'A', sentHistory: ['old\nmessage'] }
    const field = await render(a)
    await act(async () => input(field, 'A' + first))
    field.focus()
    field.setSelectionRange(0, 0)
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    await nextFrame()
    expect(field.value).toBe('old\nmessage')
    if (action === 'typing') await act(async () => input(field, 'edited' + first))
    if (action === 'card') await act(async () => setDraftField('A', 'text', 'edited' + first))
    const other = await render({ sessionId: 'B' })
    expect(other.value).toBe('')
    await act(async () => input(other, 'B' + second))
    expect((await render(a)).value).toBe((action === 'recall' ? 'A' : 'edited') + first)
    expect((await render({ sessionId: 'B' })).value).toBe('B' + second)
    await render()
    clearDraft('A')
    clearDraft('B')
  }), { seed: 94745, numRuns: 18 })
})

describe('run Stop', () => {
  const sid = 'stop-test'
  const original = useApp.getState()
  afterEach(async () => {
    await act(async () => {
      clearDraft(sid)
      useApp.setState({ sessions: original.sessions, stoppingBySession: original.stoppingBySession, runControlBySession: original.runControlBySession })
    })
  })
  it('keeps Stop reachable during a pending upload with the draft intact', async () => {
    let finish!: (ok: boolean) => void
    const onStop = vi.fn()
    const onSend = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
    setDraftField(sid, 'text', 'draft')
    setDraftField(sid, 'wsFiles', [{ name: 'draft.txt', data: 'QQ==', size: 1, mimeType: 'text/plain' }])
    const field = await render({ sessionId: sid, running: true, onStop, onSend })
    await act(async () => host.querySelector<HTMLButtonElement>('.t2c-send')!.click())
    try {
      expect(onSend).toHaveBeenCalledOnce()
      expect(host.querySelector('.t2c-upstatus')).toBeTruthy()
      const stop = host.querySelector<HTMLButtonElement>('.t2c-stop')!
      stop.click()
      expect(onStop).toHaveBeenCalledOnce()
      expect(field.value).toBe('draft')
      await act(async () => useApp.setState({ stoppingBySession: { [sid]: 'r' } }))
      expect(stop.textContent).toContain('正在停止')
    } finally {
      await act(async () => finish?.(false))
    }
  })

  it('keeps run Stop separate from the recording control with a draft and files', async () => {
    voice.recording = true
    const onStop = vi.fn()
    setDraftField(sid, 'text', 'draft')
    setDraftField(sid, 'wsFiles', [{ name: 'draft.txt', data: 'QQ==', size: 1, mimeType: 'text/plain' }])
    const field = await render({ sessionId: sid, running: true, onStop })
    expect(host.querySelector('.t2c-voicestop')).toBeTruthy()
    const stop = host.querySelector<HTMLButtonElement>('.t2c-stop')
    expect(stop?.disabled).toBe(false)
    stop!.click()
    expect(onStop).toHaveBeenCalledOnce()
    expect(voice.toggle).not.toHaveBeenCalled()
    expect(field.value).toBe('draft')
  })

  it('offers Stop for a busy chat while the run list is unavailable', async () => {
    useApp.setState({ sessions: [{ id: sid, busy: true }] as typeof original.sessions })
    await render({ sessionId: sid })
    expect(host.querySelector('.t2c-stop')).toBeTruthy()
    await act(async () => useApp.setState({ runControlBySession: { [sid]: { detached: false } } }))
    expect(host.querySelector('.t2c-stop')).toBeNull()
  })

  it('shows feedback before confirmation, including when only a start or queued run is known', async () => {
    useApp.setState({ runControlBySession: { [sid]: { starting: { scope: 'test', receipt: new Promise(() => {}) } } } })
    await render({ sessionId: sid })
    const button = () => host.querySelector<HTMLButtonElement>('.t2c-stop')
    expect(button()).toBeTruthy()
    await act(async () => useApp.setState({ runControlBySession: { [sid]: { detached: true } } }))
    expect(button()).toBeTruthy()
    await act(async () => useApp.setState({ stoppingBySession: { [sid]: 'r' } }))
    expect(button()?.getAttribute('aria-label')).toContain('正在停止')
    expect(button()?.getAttribute('aria-busy')).toBe('true')
    await act(async () => useApp.setState({ stoppingBySession: {}, runControlBySession: { [sid]: { detached: true, unconfirmed: true } } }))
    expect(button()?.disabled).toBe(false)
    expect(button()?.textContent).toContain('正在停止')
  })
})
