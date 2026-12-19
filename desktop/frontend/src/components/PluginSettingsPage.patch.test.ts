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

const fx = vi.hoisted(() => ({ stored: {} as Record<string, unknown>, puts: [] as Array<Record<string, unknown>> }))

vi.mock('../services/backendService', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    getPluginSettings: vi.fn(async () => ({ ...fx.stored })),
    putPluginSettings: vi.fn(async (_t: unknown, _id: string, _scope: string, patch: Record<string, unknown>) => {
      fx.puts.push(patch)
      Object.assign(fx.stored, patch)
      return { ...fx.stored }
    }),
    listPluginFiles: vi.fn(async () => []),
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
  ] },
} as never

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  setLocaleGlobal('en')
  fx.stored = { visible: false, note: 'old note', approval: 'never' }
  fx.puts = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => { root.render(React.createElement(LocaleProvider, null, React.createElement(PluginSettingsPage, { plugin, agents: [] }))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

it('a switch change sends only its own key, so a hidden key changed elsewhere is not restored', async () => {
  await render()
  // The plugin's own page changes a hidden key and an untouched field after this form loaded.
  fx.stored.approval = 'every-step'
  fx.stored.note = 'new note'
  const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!
  await act(async () => { sw.click() })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  expect(fx.puts).toEqual([{ visible: true }])
  expect(fx.stored).toEqual({ visible: true, note: 'new note', approval: 'every-step' })
})

it('a text edit saved on blur sends only the edited key', async () => {
  await render()
  fx.stored.approval = 'every-step'
  fx.stored.visible = true
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, 'edited')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  expect(fx.puts).toEqual([{ note: 'edited' }])
  expect(fx.stored).toEqual({ visible: true, note: 'edited', approval: 'every-step' })
})
