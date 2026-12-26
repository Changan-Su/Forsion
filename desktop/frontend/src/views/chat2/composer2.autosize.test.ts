// @vitest-environment happy-dom
import fc from 'fast-check'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspace } from '@lcl/engine'
import { LocaleProvider } from '../../i18n'
import type { VoicePreview } from '../../services/voiceInputStream'
import { useApp } from '../../stores/appStore'
import '../../tangu/store/standalone'
import { Composer2 } from './Composer2'
import { NEW_CHAT_DRAFT, clearDraft, setDraftField } from './composerDrafts'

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

async function render(props: Pick<ComponentProps<typeof Composer2>, 'seedText' | 'sentHistory' | 'sessionId'> = {}) {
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

it.each([['/historian', 'click'], ['/muse', 'Enter']])('opens background agents for %s via %s and keeps the surrounding draft', async (command, trigger) => {
  const field = await render()
  const previous = useApp.getState().activeSpecial
  const openView = vi.spyOn(useWorkspace.getState(), 'openView').mockReturnValue(null)
  try {
    await act(async () => input(field, `Notes ${command}`))
    expect(host.querySelector('.t2c-menu-cmd')?.textContent).toBe(command)
    await act(async () => {
      if (trigger === 'click') host.querySelector<HTMLButtonElement>('.t2c-menu-item')!.click()
      else field.dispatchEvent(new KeyboardEvent('keydown', { key: trigger, bubbles: true, cancelable: true }))
    })
    expect(openView).toHaveBeenCalledExactlyOnceWith('agents-detail', {}, 'main')
    expect(field.value).toBe('Notes ')
    expect(host.querySelector('.t2c-menu')).toBeNull()
  } finally {
    openView.mockRestore()
    useApp.getState().setActiveSpecial(previous)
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
