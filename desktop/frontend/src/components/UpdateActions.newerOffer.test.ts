// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SKIP_KEY, newerOfferFor } from './updateSkip'

let root: Root, host: HTMLElement
let UpdateActions: typeof import('./UpdateActions').UpdateActions
let LocaleProvider: typeof import('../i18n').LocaleProvider
const getNewer = vi.fn(async (_version: string) => ({ ok: true }))
const install = vi.fn(async () => ({ ok: true }))
/** 2.14.4 已下好、等重启;2.14.5 出了,但不自动换(只提示) */
const downloaded = { phase: 'downloaded', version: '2.14.4', source: 'website', newerManual: '2.14.5' } as const

beforeEach(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); getNewer.mockClear(); install.mockClear()
  getNewer.mockImplementation(async () => ({ ok: true }))
  window.tangu = { getNewerUpdate: getNewer, installUpdate: install } as any
  ;({ UpdateActions } = await import('./UpdateActions'))
  ;({ LocaleProvider } = await import('../i18n'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
}, 30000) // Cold import loads the renderer graph on CI.
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.tangu; vi.restoreAllMocks() })

const render = (upd: any) => act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(UpdateActions, { upd }) })))
const buttons = () => [...host.querySelectorAll('button')]
const offer = () => buttons().find((b) => /改下最新版|Get the latest/.test(b.textContent || ''))
const restart = () => buttons().find((b) => /重启并安装|Restart & install/.test(b.textContent || ''))

it('offers the newer version beside "Restart & install", which stays the primary button, and the click asks the main process for exactly that version', async () => {
  await render(downloaded)
  expect(host.textContent).toContain('2.14.5')
  expect(offer()).toBeTruthy()
  expect(offer()!.className).toContain('ghost')
  expect(restart()!.className).toContain('primary')
  expect(host.querySelectorAll('.btn.primary')).toHaveLength(1)
  await act(async () => offer()!.click())
  expect(getNewer).toHaveBeenCalledWith('2.14.5')
  expect(getNewer).toHaveBeenCalledTimes(1)
  expect(install).not.toHaveBeenCalled()
})

it('says so next to the button when the main process could not switch, and the button can be pressed again', async () => {
  getNewer.mockImplementation(async () => ({ ok: false }))
  await render(downloaded)
  await act(async () => offer()!.click())
  expect(host.querySelector('[role="alert"]')).not.toBeNull()
  expect(offer()!.disabled).toBe(false)
})

it('shows nothing extra for a skipped version, when the skip record cannot be read, while preparing, without newerManual, or on an older host', async () => {
  localStorage.setItem(SKIP_KEY, '2.14.5')
  await render(downloaded)
  expect(offer()).toBeUndefined()
  expect(restart()).toBeTruthy()
  localStorage.clear()

  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('SecurityError') }, setItem: () => {}, removeItem: () => {}, clear: () => {} })
  try {
    await render({ ...downloaded, percent: 1 })
    expect(offer()).toBeUndefined() // 读失败 ≠ 没跳过
  } finally { vi.unstubAllGlobals() }

  await render({ ...downloaded, preparing: true })
  expect(offer()).toBeUndefined()
  await render({ ...downloaded, newerManual: undefined, newerVersion: '2.14.5' }) // 自动换的那条路不在卡片上提示
  expect(offer()).toBeUndefined()
  await render({ ...downloaded, phase: 'available' })
  expect(offer()).toBeUndefined()

  window.tangu = { installUpdate: install } as any // 老主进程:没有这条 IPC
  await render({ ...downloaded, version: '2.14.4' })
  expect(offer()).toBeUndefined()
  expect(restart()).toBeTruthy()
})

it('newerOfferFor: only a downloaded card with a different, unskipped newerManual', () => {
  expect(newerOfferFor(downloaded as any)).toBe('2.14.5')
  expect(newerOfferFor({ ...downloaded, newerManual: '2.14.4' } as any)).toBeNull()
  localStorage.setItem(SKIP_KEY, '2.14.4') // 跳过的是手上这一版,不影响提示更新的那一版
  expect(newerOfferFor(downloaded as any)).toBe('2.14.5')
  localStorage.setItem(SKIP_KEY, '2.14.5')
  expect(newerOfferFor(downloaded as any)).toBeNull()
})

it('the About page puts the offer on its own row: UpdateActions leaves it out, NewerOffer field renders it in a field (or nothing at all)', async () => {
  const { NewerOffer } = await import('./UpdateActions')
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(UpdateActions, { upd: downloaded, newerOffer: false }) })))
  expect(offer()).toBeUndefined()
  expect(restart()).toBeTruthy()
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(NewerOffer, { upd: downloaded, field: true }) })))
  expect(host.querySelector('.field .upd-newer')).not.toBeNull()
  await act(async () => offer()!.click())
  expect(getNewer).toHaveBeenCalledWith('2.14.5')
  localStorage.setItem(SKIP_KEY, '2.14.5')
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(NewerOffer, { upd: { ...downloaded }, field: true }) })))
  expect(host.querySelector('.field')).toBeNull() // 不提示时整行不出
})
