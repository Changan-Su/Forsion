// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installHotkeys, useCommandStore } from '@lcl/engine/commandRegistry'
import { useShortcuts } from '@lcl/engine/shortcutStore'
import { installLocalFileOpen } from './localFileOpen'
import { installFileDropGuard } from './fileDropGuard'

vi.mock('@lcl/engine', async () => ({
  ...await import('@lcl/engine/commandRegistry'),
  useWorkspace: { getState: () => ({ api: null }) },
}))

const open = vi.fn()
let remove: () => void
let picker: HTMLInputElement
beforeEach(() => {
  document.body.innerHTML = `
    <div class="dv-tabs-and-actions-container"><div class="dv-tab"></div><button class="dv-new-tab"></button></div>
    <div class="dv-tabs-and-actions-container"><div id="side"></div></div>
    <div class="wb-view wb-view--main"><div class="newtab"><span></span></div>
      <div class="wb-home"></div><div class="amx-welcome"></div><div class="hp-root"></div>
      <div class="agent-desk"><div class="wsfile-body"></div></div><div class="t2-chat-view"><div class="t2-stream"><div class="t2-stream-inner"></div></div><div class="t2c-card"><textarea></textarea></div></div><div contenteditable="true" class="ProseMirror"></div>
    </div><div class="wb-view wb-view--left"><div class="amx-tree"></div></div>`
  const off = installLocalFileOpen(f => f.name === 'virtual' ? '' : '/local/' + f.name, open)
  const keys = installHotkeys()
  const guard = installFileDropGuard()
  remove = () => { off(); keys(); guard() }
  picker = document.querySelector('input[type=file]')!
  vi.spyOn(picker, 'click').mockImplementation(() => {})
})
afterEach(() => {
  remove()
  useShortcuts.setState({ overrides: {}, recording: false })
  vi.clearAllMocks()
})

function key(init: KeyboardEventInit = {}) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, cancelable: true, ...init }))
}

it('uses one bindable shortcut without a palette entry and ignores repeat, recording and canceled selection', () => {
  expect(useCommandStore.getState().commands.find(c => c.id === 'open-local-file')?.shortcutOnly).toBe(true)
  key()
  key({ metaKey: true, ctrlKey: false })
  key({ repeat: true })
  key({ shiftKey: true })
  useShortcuts.setState({ recording: true })
  key()
  useShortcuts.setState({ recording: false, overrides: { 'open-local-file': '' } })
  key()
  expect(picker.click).toHaveBeenCalledTimes(2)
  picker.dispatchEvent(new Event('cancel'))
  expect(open).not.toHaveBeenCalled()
  Object.defineProperty(picker, 'files', { value: [new File([], 'note.md')] })
  picker.dispatchEvent(new Event('change'))
  expect(open).toHaveBeenCalledWith(['/local/note.md'])
})

function drag(selector: string, type = 'drop', types = ['Files']) {
  const dataTransfer = {
    types, dropEffect: 'none',
    files: ['note.md', 'virtual', 'note.md', 'folder', 'other.txt'].map(name => new File([], name)),
    items: Array.from({length: 5}, (_, i) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: i === 3 }) })),
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  document.querySelector(selector)!.dispatchEvent(event)
  return dataTransfer.dropEffect
}

it.each(['.dv-tab', '.newtab span', '.wb-home', '.amx-welcome', '.hp-root'])('opens only disk files over %s, once per path', selector => {
  drag(selector, 'dragenter')
  expect(document.documentElement.hasAttribute('data-local-file-drag')).toBe(true)
  expect(drag(selector, 'dragover')).toBe('copy')
  drag(selector)
  expect(open).toHaveBeenCalledExactlyOnceWith(['/local/note.md', '/local/other.txt'])
  expect(document.documentElement.hasAttribute('data-local-file-drag')).toBe(false)
})

it('leaves even the empty message stream to the chat attachment handler', () => {
  const receive = vi.fn((e: Event) => e.preventDefault())
  const chat = document.querySelector('.t2-chat-view')!
  chat.addEventListener('drop', receive)
  for (const target of ['.t2-chat-view', '.t2-stream', '.t2-stream-inner', 'textarea']) drag(target)
  expect(receive).toHaveBeenCalledTimes(4)
  expect(open).not.toHaveBeenCalled()
})

it('preserves attachment, import, sidebar and internal drop behavior', () => {
  for (const selector of ['.amx-tree', '.wsfile-body', 'textarea', '.t2c-card', '.ProseMirror', '#side']) {
    const handle = vi.fn((e: Event) => e.preventDefault())
    document.querySelector(selector)!.addEventListener('drop', handle)
    drag(selector)
    expect(handle).toHaveBeenCalledOnce()
  }
  drag('.dv-tab', 'drop', ['text/uri-list'])
  document.documentElement.setAttribute('data-dv-dragging', '')
  try { drag('.newtab') } finally { document.documentElement.removeAttribute('data-dv-dragging') }
  expect(open).not.toHaveBeenCalled()
})
