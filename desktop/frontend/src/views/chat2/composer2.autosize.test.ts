// @vitest-environment happy-dom
import fc from 'fast-check'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getView, useNav, useWorkspace } from '@lcl/engine'
import { installEngine } from '../../bootstrapEngine'
import { registerTanguViews } from '../../features/tangu'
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

const voice = vi.hoisted(() => ({ preview: null as VoicePreview | null }))
vi.mock('../../hooks/useVoiceInput', async (load) => {
  const actual = await load<typeof import('../../hooks/useVoiceInput')>()
  return { ...actual, useVoiceInput: (...args: Parameters<typeof actual.useVoiceInput>) => ({
    ...actual.useVoiceInput(...args), preview: voice.preview,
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
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render(props: Partial<Pick<ComponentProps<typeof Composer2>, 'seedText' | 'sentHistory' | 'sessionId' | 'onSend'>> = {}) {
  await act(async () => root.render(createElement(LocaleProvider, null, createElement(Composer2, {
    sessionId: null,
    disabled: false,
    running: false,
    execConfig: { execMode: 'host', approvalMode: 'auto-edit' },
    liveOwner: false,
    onExecConfigChange: () => {},
    onSend: async () => false,
    onStop: () => {},
    ...props,
  }))))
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
