// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let root: Root, host: HTMLElement
let mod: typeof import('./UpdateActions')
const switchSource = vi.fn(async () => true)

beforeEach(async () => {
  vi.resetModules()
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  switchSource.mockClear()
  window.tangu = { switchUpdateSource: switchSource } as any
  mod = await import('./UpdateActions')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.tangu })

const render = async (upd: any) => {
  const { LocaleProvider } = await import('../i18n')
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(mod.UpdateSourceNote, { upd }) })))
}
const MB = 1048576
const available = { phase: 'available', version: '2.14.4', source: 'website', size: 501 * MB }

it('shows what a differential download actually fetches, with the full size alongside', async () => {
  await render({ ...available, downloadSize: 163 * MB })
  expect(host.textContent).toContain('163 MB')
  expect(host.textContent).toContain('501 MB')
  expect(host.textContent).toContain('forsion.net')
})

it('falls back to the full size when there is no estimate (or it is not smaller)', async () => {
  await render(available)
  expect(host.textContent).toContain('501 MB')
  await render({ ...available, downloadSize: 600 * MB })
  expect(host.textContent).not.toContain('600 MB')
})

it('never writes a tiny differential as 0 MB', async () => {
  await render({ ...available, downloadSize: 200_000 })
  expect(host.textContent).toContain('1 MB')
  expect(host.textContent).not.toContain(' 0 MB')
})

it('offers switching the source before the download when the main process allows it', async () => {
  await render({ ...available, canSwitch: true })
  const btn = host.querySelector('.upd-src-switch') as HTMLButtonElement
  expect(btn).not.toBeNull()
  await act(async () => btn.click())
  expect(switchSource).toHaveBeenCalledTimes(1)
  // 老主进程在 available 时不带 canSwitch:不出按钮
  await render(available)
  expect(host.querySelector('.upd-src-switch')).toBeNull()
})
