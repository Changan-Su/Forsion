// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let root: Root, host: HTMLElement
let mod: typeof import('./UpdateFooter')
const openApk = vi.fn(async (_version: string, _source: string) => true)

beforeEach(async () => {
  vi.resetModules()
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); localStorage.setItem('forsion_locale', 'zh'); openApk.mockClear()
  window.tangu = {} as any
  mod = await import('./UpdateFooter')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
}, 30000)
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.tangu })

const render = async (upd: any, layer: any = null) => {
  const { LocaleProvider } = await import('../i18n')
  await act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(mod.UpdateFooter, { upd, layer, setLayer: () => {}, onClose: () => {} }),
  })))
}
const NOTE = /官网还没上传这一版|Not on the website yet/
const only = { phase: 'available', version: '2.15.13', source: 'github', canSwitch: false, manualInstall: false, sourceVersions: { website: '2.15.12', github: '2.15.13' } }

it('says the website does not have the version yet only when that is known', async () => {
  await render(only)
  expect(host.querySelector('.wn-source')!.textContent).toMatch(NOTE)
  for (const sourceVersions of [undefined, { github: '2.15.13' }, { website: '2.15.13', github: '2.15.13' }]) {
    await render({ ...only, sourceVersions })
    expect(host.querySelector('.wn-source')!.textContent).not.toMatch(NOTE)
  }
  await render({ ...only, version: '2.16.0-beta.1' })
  expect(host.querySelector('.wn-source')!.textContent).not.toMatch(NOTE)
})

it('explains a GitHub-only download failure instead of showing the raw code', async () => {
  await render({ ...only, phase: 'error', error: 'github-only' })
  expect(host.textContent).not.toContain('github-only')
  expect(host.textContent).toMatch(/官网上传后会再提醒你|reminded once it does/)
})

it('phone: "this download only" starts from the saved update source and drops Auto when one side is chosen', async () => {
  window.tangu = { openApkUpdate: openApk, getUpdateSource: async () => 'github' } as any
  const both = { ...only, canSwitch: true, sourceVersions: { website: '2.15.13', github: '2.15.13' } }
  await render(both, 'source')
  const options = [...host.querySelectorAll('.wn-option')]
  expect(options).toHaveLength(2)
  expect(options.map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
  await act(async () => (host.querySelector('.wn-actions .primary') as HTMLButtonElement).click())
  expect(openApk).toHaveBeenLastCalledWith('2.15.13', 'github')
})
