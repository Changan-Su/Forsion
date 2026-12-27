// @vitest-environment happy-dom
/**
 * The engine plugin settings form only sends the keys the user changed in it. Values the plugin changed elsewhere
 * after the page loaded (hidden keys, untouched fields) must not be written back from the page's stale copy.
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal } from '../i18n'

const fx = vi.hoisted(() => ({ stored: {} as Record<string, unknown>, puts: [] as Array<Record<string, unknown>>, fail: 0, gate: null as Promise<void> | null }))

vi.mock('../services/backendService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    getPluginSettings: vi.fn(async () => ({ ...fx.stored })),
    putPluginSettings: vi.fn(async (_t: unknown, _id: string, _scope: string, patch: Record<string, unknown>) => {
      fx.puts.push(patch)
      if (fx.gate) await fx.gate
      if (fx.fail > 0) { fx.fail--; throw new Error('write failed') }
      Object.assign(fx.stored, patch)
      return { ...fx.stored }
    }),
    listPluginFiles: vi.fn(async () => []),
    addPluginFile: vi.fn(async () => ({ ok: true, name: 'a.png' })),
    deletePluginFile: vi.fn(async () => ({ ok: true })),
  }
})
vi.mock('../services/engine/targets', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  homeTarget: () => ({ kind: 'home' }),
}))

const { PluginSettingsPage } = await import('./PluginSettingsPage')

let host: HTMLDivElement
let root: Root
const plugin = {
  id: 'example', name: 'Example', description: '', scopes: ['global'], source: 'folder', enabled: true,
  settings: { fields: [
    { key: 'visible', type: 'toggle', label: 'Show activity' },
    { key: 'note', type: 'text', label: 'Note' },
    { key: 'pics', type: 'image-list', label: 'Pictures', itemFields: [] },
  ] },
} as never

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  setLocaleGlobal('en')
  fx.stored = { visible: false, note: 'old note', approval: 'never', pics: [] }
  fx.puts = []
  fx.fail = 0
  fx.gate = null
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
async function render() {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(PluginSettingsPage, { plugin, agents: [] }))) })
  await settle()
}
const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!
const note = () => host.querySelector<HTMLInputElement>('input[type="text"]')!
async function flip() {
  await act(async () => { toggle().click() })
  await settle()
}
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note(), text)
    note().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function blur() {
  await act(async () => { note().dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  await settle()
}
async function upload() {
  // The hidden file input is shared by every image list; the import button records which field it is for.
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plugin-setting="pics"] button')!.click() })
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.png', { type: 'image/png' })] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await vi.waitFor(() => expect(fx.puts.length).toBeGreaterThan(0))
  await settle()
}

it('a switch change sends only its own key, so keys changed elsewhere keep their new values', async () => {
  await render()
  fx.stored.approval = 'every-step' // hidden key
  fx.stored.note = 'new note' // untouched field
  await flip()
  expect(fx.stored).toEqual({ visible: true, note: 'new note', approval: 'every-step', pics: [] })
  expect(fx.puts).toEqual([{ visible: true }])
})

it('a text edit saved on blur sends only the edited key', async () => {
  await render()
  fx.stored.approval = 'every-step'
  fx.stored.visible = true
  await type('edited')
  await blur()
  await blur() // nothing left to save
  expect(fx.puts).toEqual([{ note: 'edited' }])
  expect(fx.stored).toEqual({ visible: true, note: 'edited', approval: 'every-step', pics: [] })
})

it('leaving the page before blur sends only the edited key', async () => {
  await render()
  fx.stored.approval = 'every-step'
  await type('edited')
  await act(async () => root.render(null))
  await settle()
  expect(fx.puts).toEqual([{ note: 'edited' }])
  expect(fx.stored.approval).toBe('every-step')
})

it('a switch that fails to save goes back, and its value is not sent again with the next save', async () => {
  await render()
  fx.fail = 1
  await flip()
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  await type('edited')
  await blur()
  expect(fx.puts).toEqual([{ visible: true }, { note: 'edited' }])
  expect(fx.stored.visible).toBe(false)
})

it('a text edit that fails to save stays on screen and is sent again on the next blur', async () => {
  await render()
  fx.fail = 1
  await type('edited')
  await blur()
  expect(note().value).toBe('edited')
  await blur()
  expect(fx.puts).toEqual([{ note: 'edited' }, { note: 'edited' }])
  expect(fx.stored.note).toBe('edited')
})

it('an image upload sends only the list, and a failed list save is sent again on the next blur', async () => {
  await render()
  fx.stored.approval = 'every-step'
  fx.fail = 1
  await upload()
  await blur()
  expect(fx.puts).toEqual([{ pics: [{ file: 'a.png' }] }, { pics: [{ file: 'a.png' }] }])
  expect(fx.stored).toMatchObject({ approval: 'every-step', pics: [{ file: 'a.png' }] })
})

it('saves go out one at a time in the order they were made', async () => {
  await render()
  let open!: () => void
  fx.gate = new Promise((r) => { open = r })
  await flip()
  await flip()
  expect(fx.puts).toEqual([{ visible: true }])
  open()
  await settle()
  expect(fx.puts).toEqual([{ visible: true }, { visible: false }])
  expect(fx.stored.visible).toBe(false)
})

it('leaving while an earlier save is still going out does not lose that edit if it fails', async () => {
  fx.stored.pics = [{ file: 'a.png' }]
  await render()
  let open!: () => void
  fx.gate = new Promise((r) => { open = r })
  fx.fail = 1
  await type('edited')
  await blur()
  vi.stubGlobal('confirm', () => true)
  await act(async () => { host.querySelector<HTMLButtonElement>('.plugin-settings-image .icon-btn')!.click() })
  await settle()
  await act(async () => root.render(null))
  open()
  await settle()
  vi.unstubAllGlobals()
  expect(fx.puts[0]).toEqual({ note: 'edited' })
  expect(fx.stored).toEqual({ visible: false, note: 'edited', approval: 'never', pics: [] })
})

it('an edit already saved is not sent again by a save queued behind it', async () => {
  await render()
  let open!: () => void
  fx.gate = new Promise((r) => { open = r })
  await type('edited')
  await blur()
  await act(async () => root.render(null))
  open()
  await settle()
  expect(fx.puts).toEqual([{ note: 'edited' }])
})

it('a switch flipped twice with both saves failing goes back to the stored value', async () => {
  await render()
  let open!: () => void
  fx.gate = new Promise((r) => { open = r })
  fx.fail = 2
  await flip()
  await flip()
  open()
  await settle()
  expect(fx.stored.visible).toBe(false)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
})
