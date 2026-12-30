// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ChatBoxSurface } from '@lcl/components/ChatBox'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEffectScope, type EffectScope } from '../effectScope'
import { addonFaults, clearAddonFaults } from './attribution'
import { createAddonBase } from './context'
import { builtinUiAttached, builtinUiIssues, type BuiltinUiRule } from './builtinUi'
import { addonHooks } from './hookTable'
import { BUILTIN_ADDONS_KEY, ADDON_CONTROL_KEY, originalOnly, setOriginalOnly, resetAddonControlForTest } from './control'

const current = vi.hoisted(() => ({ version: '' }))
vi.mock('../../../coreTangu/load', () => ({ coreTanguInfo: () => current.version ? { version: current.version } : null }))

const scopes: EffectScope[] = []
function setup(addonId = 'reading', version = '2.15.19', id = 'forsion') {
  const scope = createEffectScope(addonId)
  scopes.push(scope)
  const base = createAddonBase({ addonId, scope, base: { id, packageId: id, version } })
  return { scope, base, ui: base.ui! }
}

const render = () => Object.assign(document.createElement('button'), { textContent: 'Review' })
const rule: BuiltinUiRule = { id: 'action', selector: '.reading', position: 'replace', render }
const next = () => new Promise(resolve => setTimeout(resolve, 5))

afterEach(async () => {
  for (const scope of scopes.splice(0)) scope.close()
  await Promise.resolve()
  expect(addonHooks.byBase('forsion')).toHaveLength(0)
  clearAddonFaults('reading')
  current.version = ''
  document.body.replaceChildren()
  localStorage.clear()
  resetAddonControlForTest()
  vi.restoreAllMocks()
})

describe('built-in UI add-ons', () => {
  it('mounts and removes the Tangu skill example on a composer created after setup', async () => {
    const ref = readFileSync(resolve(__dirname, '../../../../../../tangu-agent/skills/forsion-plugin/references/builtin-ui.md'), 'utf8')
    const source = ref.match(/```js\r?\n([\s\S]*?)\r?\n```/)![1]!
    const { base } = setup('chat-reminder')
    const undo = new Function('ctx', source)({ base, getLocale: () => 'en' })
    const pane = document.createElement('main')
    document.body.append(pane)
    const root = createRoot(pane)
    try {
      flushSync(() => root.render(createElement(ChatBoxSurface, { 'data-guide-anchor': 'chat-composer' } as React.ComponentProps<typeof ChatBoxSurface>)))
      await next()
      const composer = pane.firstElementChild!
      expect(composer.nextElementSibling?.textContent).toBe('Check attachments')
      undo()
      expect(composer.isConnected).toBe(true)
      expect(composer.nextElementSibling).toBeNull()
    } finally { root.unmount() }
  })

  it('runs the local clock on real composer surfaces and releases each timer on redraw and unload', async () => {
    const folder = resolve(__dirname, '../../../../../../examples/builtin-addons/session-clock')
    const manifest = JSON.parse(readFileSync(resolve(folder, 'manifest.json'), 'utf8'))
    expect(manifest.extends).toEqual({ id: 'forsion' })
    const entry = new Function('ctx', readFileSync(resolve(folder, manifest.main), 'utf8'))
    const { scope, base } = setup(manifest.id)
    const cleared = vi.spyOn(globalThis, 'clearInterval')
    const el = document.createElement('main')
    document.body.append(el)
    const root = createRoot(el)
    const draw = (keys: string[]) => flushSync(() => root.render(
      keys.map(key => createElement(ChatBoxSurface, { key, 'data-guide-anchor': 'chat-composer' } as React.ComponentProps<typeof ChatBoxSurface>)),
    ))
    try {
      entry({ base })
      draw(['first', 'second'])
      await next()
      expect(el.querySelectorAll('.t2c-card + time')).toHaveLength(2)
      const first = el.querySelector('time')!
      expect(first.dateTime).toMatch(/^\d{4}-/)
      draw(['second'])
      await next()
      expect(el.querySelectorAll('time')).toHaveLength(1)
      expect(first.isConnected).toBe(false)
      expect(cleared).toHaveBeenCalled()
      scope.close()
      expect(el.querySelector('time')).toBeNull()
    } finally { root.unmount() }
  })

  it('requires a separate local opt-in and leaves unrelated preferences intact', () => {
    const old = JSON.stringify({ originalOnly: ['calendar'], order: { calendar: ['work'] } })
    localStorage.setItem(ADDON_CONTROL_KEY, old)
    expect(originalOnly('forsion')).toBe(true)
    expect(originalOnly('calendar')).toBe(true)
    expect(setOriginalOnly('forsion', false)).toBe(true)
    expect(originalOnly('forsion')).toBe(false)
    expect(setOriginalOnly('forsion', true)).toBe(true)
    expect(originalOnly('forsion')).toBe(true)
    expect(localStorage.getItem(ADDON_CONTROL_KEY)).toBe(old)
    localStorage.setItem(BUILTIN_ADDONS_KEY, 'damaged')
    expect(originalOnly('forsion')).toBe(true)
    expect(setOriginalOnly('forsion', false)).toBe(false)
    expect(localStorage.getItem(BUILTIN_ADDONS_KEY)).toBe('damaged')
  })

  it('keeps ordinary bases on their own view API and does not expose plugin data on the app', () => {
    const ordinary = setup('compact', '1.0.0', 'calendar').base
    expect(ordinary.ui).toBeUndefined()
    expect('view' in ordinary && typeof ordinary.view).toBe('function')
    const { base } = setup()
    expect(Object.keys(base).sort()).toEqual(['id', 'packageId', 'ui', 'version'])
  })

  it('follows a new unregistered page and restores the current original across reloads and disputes', async () => {
    const a = setup()
    const b = setup('competing')
    const cancel = a.ui.mount({ ...rule, guard: 'button[type="button"]' })
    const status = () => addonHooks.byAddon('reading')[0]?.status
    expect(status()).toBe('not-shown')
    document.body.innerHTML = '<section><button class="reading" type="button">Open</button></section>'
    await next()
    expect(builtinUiAttached('reading')).toBe(true)
    const button = document.querySelector('.reading')!
    button.textContent = 'Resume'
    const remove = b.ui.mount(rule)
    expect(builtinUiIssues('reading')).toEqual([{ id: 'action', reason: 'conflict' }])
    expect(builtinUiIssues('competing')).toEqual([{ id: 'action', reason: 'conflict' }])
    expect(status()).toBe('mismatch')
    expect(document.body.textContent).toBe('Resume')
    expect(button.hasAttribute('data-forsion-replaced')).toBe(false)
    remove()
    expect(status()).toBe('ok')
    document.body.innerHTML = '<section><a class="reading">Open</a></section>'
    await next()
    expect(builtinUiIssues('reading')[0].reason).toBe('incompatible')
    expect(document.body.textContent).toBe('Open')
    document.body.innerHTML = '<button class="reading" type="button">New</button><button class="reading">Old</button>'
    await next()
    expect(builtinUiIssues('reading')[0].reason).toBe('ambiguous')
    document.body.lastElementChild?.remove()
    await next()
    expect(status()).toBe('ok')
    cancel()
    cancel()
    expect(document.body.innerHTML).toBe('<button class="reading" type="button">New</button>')
    a.scope.close()
    a.ui.mount(rule)
    expect(document.body.textContent).toBe('New')
  })

  it('checks app and separately updated Tangu versions on every load and recovers after rollback', () => {
    document.body.innerHTML = '<div class="reading">Original</div>'
    const guarded = { ...rule, minVersion: '2.15.19', maxVersion: '2.16.0', maxTanguVersion: '2.15.22' }
    for (const [app, tangu, expected] of [
      ['2.15.19', '', true], ['2.16.0', '', false], ['2.15.21', '2.15.22', false],
      ['2.15.21', 'invalid', false], ['2.15.20', '2.15.21', true],
    ] as const) {
      current.version = tangu
      const { ui, scope } = setup('reading', app)
      ui.mount(guarded)
      expect(builtinUiAttached('reading')).toBe(expected)
      expect(builtinUiIssues('reading')).toEqual(expected ? [] : [{ id: 'action', reason: 'incompatible' }])
      scope.close()
      expect(document.body.textContent).toBe('Original')
    }
  })

  it('attributes a render failure to its rule and leaves other contributions mounted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    document.body.innerHTML = '<div class="reading">Original</div>'
    const { ui, scope } = setup()
    ui.mount({ ...rule, render() { throw new Error('render failed') } })
    ui.mount({ ...rule, id: 'second', position: 'after' })
    expect(builtinUiIssues('reading')).toEqual([{ id: 'action', reason: 'faulted' }])
    await Promise.resolve()
    expect(addonFaults('reading')).toHaveLength(1)
    expect(addonFaults('reading')[0].hookId).toBe(addonHooks.byAddon('reading')[0].id)
    expect(document.body.textContent).toBe('OriginalReview')
    expect(() => ui.mount(rule)).toThrow(/unique/)
    scope.close()
    expect(document.body.textContent).toBe('Original')
  })
})
