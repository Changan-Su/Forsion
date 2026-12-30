// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { FORSION_ADDON_PROBLEMS } from '../../../shared/builtinAddon'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../amadeus/api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [] },
}))
vi.mock('../amadeusPlugins', async original => ({ ...await original<object>(), installAmadeusPlugins() {} }))

const { AmadeusPluginsTab } = await import('./AmadeusPluginsTab')
const { LocaleProvider } = await import('../i18n')
const { usePluginStore } = await import('@amadeus/plugins/pluginStore')
const { resetAddonControlForTest, originalOnly } = await import('@amadeus/plugins/addons/control')
const { setAddonsEnabledForTest } = await import('@amadeus/plugins/addons/flag')
const state = usePluginStore.getState
const addon = (id: string, options = ''): ExternalPluginSource => ({
  id, name: id, version: '1.0.0', dir: id, apiVersion: 2, minAppVersion: '2.15.19', extends: [{ id: 'forsion' }],
  code: `ctx.base.ui.mount({
    id: '${id}-rule', selector: '.future-title', position: 'replace', ${options}
    render() { const el = document.createElement('span'); el.textContent = '${id}'; return el }
  })`,
})

let host: HTMLDivElement
let root: Root
let page: HTMLElement
const el = (selector: string) => host.querySelector<HTMLElement>(selector)
const card = '[data-plugin-id="forsion"]'
const original = '[data-addon-original-only]'
const toggle = (id: string) => `[data-addon-controls="${id}"] [data-plugin-switch]`
const click = (selector: string) => act(async () => { el(selector)!.click() })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }))
  vi.stubGlobal('tangu', { appVersion: async () => '2.15.21' })
  localStorage.clear()
  env.sources = []
  setAddonsEnabledForTest(true)
  resetAddonControlForTest()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], lastSetupError: {}, initialized: false })
  state().init([])
  host = document.createElement('div')
  page = document.createElement('section')
  page.innerHTML = '<h2 class="future-title">Original</h2>'
  document.body.append(page, host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  env.sources = []
  await state().reloadExternal()
  resetAddonControlForTest()
  setAddonsEnabledForTest(undefined)
  page.remove()
  host.remove()
  vi.unstubAllGlobals()
})

async function render(locale = 'zh') {
  localStorage.setItem('tangu_locale', locale)
  await state().loadExternal()
  await act(async () => root.render(<LocaleProvider><AmadeusPluginsTab /></LocaleProvider>))
}

it('keeps the app out of the plugin list until there is a UI add-on', async () => {
  await render()
  expect(el(card)).toBeNull()
})

it('shows localized loader decisions without offering marketplace or adaptation actions', async () => {
  env.sources = [
    { ...addon('old'), blocked: 'invalid', blockedReason: FORSION_ADDON_PROBLEMS.outdated },
    { ...addon('paused'), blocked: 'invalid', blockedReason: FORSION_ADDON_PROBLEMS.rescue },
  ]
  await render()
  expect(el('[data-plugin-id="old"]')?.textContent).toContain('超出兼容范围')
  await click(card)
  expect(el('[data-addon-controls="old"] [data-addon-state="incompatible"]')).toBeTruthy()
  expect(el('[data-addon-touched="paused"]')?.textContent).toContain('本次启动已暂停本体拓展')
  expect(el(toggle('paused'))?.hasAttribute('disabled')).toBe(true)
  expect(el('[data-addon-rebase], [data-addon-hold-updates], [data-addon-data-switch]')).toBeNull()
})

it('lets users resolve a conflict and restore the app without changing their add-on choices', async () => {
  env.sources = [addon('first'), addon('second')]
  await render()
  expect(el(card)?.textContent).toContain('Forsion 本体拓展')
  expect(el(card)?.hasAttribute('data-forsion-protected')).toBe(true)
  expect(el(`${card} [data-plugin-switch]`)).toBeNull()
  await click(card)
  expect(el('[data-plugin-detail="forsion"][data-forsion-protected]')).toBeTruthy()
  expect(el('[data-plugin-uninstall], [data-addon-grip], [data-addon-rebase]')).toBeNull()
  expect(el(original)?.getAttribute('aria-checked')).toBe('true')
  expect(el(toggle('second'))?.getAttribute('aria-checked')).toBe('true')
  await click(original)
  expect(originalOnly('forsion')).toBe(false)
  expect(host.querySelectorAll('[data-addon-state="conflict"]')).toHaveLength(2)
  expect(el('[data-addon-touched="first"]')?.textContent).toContain('停用冲突的拓展')
  expect(page.textContent).toBe('Original')
  await click(toggle('second'))
  expect(el('[data-addon-state="conflict"]')).toBeNull()
  expect(el('[data-addon-touched="first"]')?.textContent).toContain('界面修改已生效')
  expect(page.textContent).toContain('first')
  await click(original)
  expect(page.textContent).toBe('Original')
  expect(el(toggle('second'))?.getAttribute('aria-checked')).toBe('false')
  await click(original)
  expect(page.textContent).toContain('first')
  expect(el(toggle('second'))?.getAttribute('aria-checked')).toBe('false')
})

it('explains unsupported and ambiguous changes, then clears the warning when a unique target returns', async () => {
  env.sources = [addon('old', "maxVersion: '2.15.21',"), addon('unique')]
  page.appendChild(page.firstElementChild!.cloneNode(true))
  await render('en')
  await click(card)
  await click(original)
  expect(el('[data-addon-controls="old"] [data-addon-state="incompatible"]')).toBeTruthy()
  expect(el('[data-addon-touched="old"]')?.textContent).toContain('old-rule')
  expect(el('[data-addon-controls="unique"] [data-addon-state="ambiguous"]')?.textContent).toBe('Multiple matches')
  expect(el('[data-addon-rebase]')).toBeNull()
  await act(async () => { page.lastElementChild!.remove() })
  expect(el('[data-addon-state="ambiguous"]')).toBeNull()
  expect(el('[data-addon-touched="unique"]')?.textContent).toBe('Interface changes are active.')
  expect(el('[data-addon-state="incompatible"]')).toBeTruthy()
})
