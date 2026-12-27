// @vitest-environment happy-dom
// C5 复核 P2-8 余下:「已并入」的放行记录读不出来(unsure)那一行要给「仍然启用」重新确认 —— 同一行已经有样例没过 /
// 数据格式变了的那颗「仍然启用」时,原来这一颗被藏掉。这里真把设置页那一节画出来,断言两颗按钮都在(不是只测辅助函数)。
// 负对照(实跑,见 PR):撤掉 PluginAddonsSection 的改动(`&& !view.action` 那一判回来)→ 两条「两颗都在」红。
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import type { AddonStatus } from '../amadeus/plugins/addons/control'

const env = vi.hoisted(() => ({ status: null as unknown as AddonStatus, addons: [] as AmadeusPlugin[] }))
vi.mock('../amadeus/plugins/addons/control', async (importOriginal) => ({
  ...await importOriginal<object>(),
  addonStatus: () => env.status,
  addonsOf: () => env.addons,
}))

const { PluginAddonsSection } = await import('./PluginAddonsSection')
const { LocaleProvider } = await import('../i18n')
const { setAddonsEnabledForTest } = await import('../amadeus/plugins/addons/flag')
const { usePluginStore } = await import('@amadeus/plugins/pluginStore')

const BASE = { id: 'flashcards', name: '闪卡', version: '2.0.0', dir: 'flashcards', setup: () => {} } as unknown as AmadeusPlugin
const ADDON = { id: 'anki', name: 'Anki 同步', version: '0.1.0', dir: 'anki', extends: [{ id: 'flashcards' }], setup: () => {} } as unknown as AmadeusPlugin
const status = (over: Partial<AddonStatus>): AddonStatus => ({ state: 'running', hooks: [], mismatched: { required: [], optional: [] }, counts: {}, holdReason: null, ...over } as AddonStatus)
const unsure = { kind: 'unsure' as const, base: BASE }

let host: HTMLDivElement
let root: Root
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
async function render(): Promise<void> {
  await act(async () => {
    root.render(React.createElement(LocaleProvider, null, React.createElement(PluginAddonsSection, { base: BASE, renderSwitch: () => null, blockedLabel: () => '' })))
  })
  await settle()
}
const controls = () => document.body.querySelector<HTMLElement>('[data-addon-controls="anki"]')

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); localStorage.setItem('tangu_locale', 'zh')
  setAddonsEnabledForTest(true)
  env.addons = [ADDON]
  usePluginStore.setState({ plugins: [BASE, ADDON], activeIds: ['flashcards'], disabledIds: [], lastSetupError: {}, commands: [], views: [] })
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove()
  setAddonsEnabledForTest(undefined)
  usePluginStore.setState({ plugins: [], activeIds: [] })
})

describe('设置行:「已并入」放行记录读不出来时的「仍然启用」不被同一行别的按钮藏掉(C5 复核 P2-8)', () => {
  it('样例没过 + 放行记录读不出来:样例那颗和「已并入」那颗都在', async () => {
    env.status = status({
      state: 'sample-failed', holdReason: 'sample-failed', absorbed: unsure,
      sample: { kind: 'failed', run: { result: 'failed', case: 'due', index: 0, expected: '1', got: '2' }, waived: false, baseVersion: '2.0.0' },
    })
    await render()
    const c = controls()!
    expect(c.querySelector('[data-addon-confirm-samples="anki"]')?.textContent).toBe('仍然启用')
    expect(c.querySelector('[data-addon-keep-merged="anki"]')?.textContent).toBe('仍然启用（原版已有）') // 两颗并排:字不一样,分得清
    expect(document.body.querySelector('[data-addon-absorbed-note="anki"]')?.textContent).toContain('读不出你之前是否选了仍然启用')
  })

  it('数据格式变了 + 放行记录读不出来:数据确认那颗和「已并入」那颗都在', async () => {
    env.status = status({ state: 'data-changed', absorbed: unsure, dataChanges: [{ path: '$.cards', was: 'array', now: 'missing' }] as never })
    await render()
    const c = controls()!
    expect(c.querySelector('[data-addon-confirm-data="anki"]')?.textContent).toBe('仍然启用')
    expect(c.querySelector('[data-addon-keep-merged="anki"]')?.textContent).toBe('仍然启用（原版已有）')
  })

  it('只有放行记录读不出来(照常跑):照旧一颗「仍然启用」', async () => {
    env.status = status({ absorbed: unsure })
    await render()
    expect(controls()!.querySelectorAll('[data-addon-keep-merged="anki"]')).toHaveLength(1)
    expect(controls()!.querySelector('[data-addon-keep-merged="anki"]')?.textContent).toBe('仍然启用') // 单独一颗:字照旧(和那行小字说的一致)
    expect(controls()!.querySelector('[data-addon-confirm-samples], [data-addon-confirm-data]')).toBeNull()
  })
})

it.each([['zh', '原插件的作者关掉了拓展'], ['en', "The plugin's author turned off add-ons"]])('explains the author opt-out in %s', async (locale, line) => {
  localStorage.setItem('tangu_locale', locale)
  env.status = status({ state: 'author-closed', holdReason: 'author-closed' })
  await render()
  expect(host.textContent).toContain(line)
})
