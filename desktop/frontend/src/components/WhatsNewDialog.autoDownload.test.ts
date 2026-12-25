// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let root: Root, host: HTMLElement
let mod: typeof import('./WhatsNewDialog')
const download = vi.fn(async (_opts?: { auto?: boolean }) => {})
const dialog = () => host.querySelector('.wn-modal')

beforeEach(async () => {
  vi.resetModules()
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); download.mockClear()
  window.tangu = { downloadUpdate: download, getWebsiteReleases: async () => [] } as any
  mod = await import('./WhatsNewDialog')
  const { LocaleProvider } = await import('../i18n')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(mod.WhatsNewHost) })))
}, 30000) // Cold import loads the renderer graph on CI.
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.tangu })

const emit = (st: any) => act(async () => mod.maybeAutoOpenWhatsNew(st))
const available = { phase: 'available', version: '2.14.4', source: 'github', manualInstall: false }

it('a GitHub update downloads in the background and only pops once it is downloaded', async () => {
  await emit({ ...available, autoDownload: true })
  expect(download).toHaveBeenCalledWith({ auto: true, version: '2.14.4' })
  expect(dialog()).toBeNull()
  await emit({ ...available, autoDownload: true, phase: 'downloading', percent: 40 })
  expect(dialog()).toBeNull()
  await emit({ ...available, autoDownload: true, phase: 'downloaded' })
  expect(dialog()).not.toBeNull()
  expect(download).toHaveBeenCalledTimes(1)
})

it('a failed background download falls back to asking, and a later check retries it', async () => {
  await emit({ ...available, autoDownload: true })
  await emit({ ...available, autoDownload: false })
  expect(dialog()).not.toBeNull()
  expect(download).toHaveBeenCalledTimes(1)
  await emit({ ...available, autoDownload: true }) // 6 小时后再查:又能自动下了
  expect(download).toHaveBeenCalledTimes(2)
})

it('website-source updates, manual-install macs and skipped versions are never downloaded automatically', async () => {
  await emit({ ...available, source: 'website' })
  expect(download).not.toHaveBeenCalled()
  expect(dialog()).not.toBeNull()
  await emit({ ...available, version: '2.14.5', autoDownload: true, manualInstall: true })
  expect(download).not.toHaveBeenCalled()
  localStorage.setItem('forsion_update_skipped_version', '2.14.6')
  await emit({ ...available, version: '2.14.6', autoDownload: true })
  expect(download).not.toHaveBeenCalled()
})

it('after a failed background download was shown, a later successful retry still pops when it is ready', async () => {
  await emit({ ...available, autoDownload: true })
  await emit({ ...available, autoDownload: false }) // 没下成:照常弹,用户点了「稍后」
  expect(dialog()).not.toBeNull()
  const later = [...host.querySelectorAll<HTMLButtonElement>('.wn-modal button')].find((b) => /稍后|Later/.test(b.textContent || ''))
  await act(async () => later!.click())
  expect(dialog()).toBeNull()
  await emit({ ...available, autoDownload: true }) // 6 小时后重试
  await emit({ ...available, autoDownload: true, phase: 'downloaded' })
  expect(dialog()).not.toBeNull()
})

const click = async (selector: string) => {
  const element = host.querySelector<HTMLButtonElement>(selector)
  expect(element, selector).not.toBeNull()
  await act(async () => element!.click())
}

it('claims the native bars until the dialog closes and consumes back probes without taking action', async () => {
  const chrome = await import('@lcl/engine/nativeChrome')
  const page = chrome.claimNativeChrome({ mode: 'page', title: 'Notes', back: 'Back', onBack() {} })
  window.tangu!.getWebsiteReleases = async () => []
  await emit({ ...available, version: '99.0.0' })
  expect(chrome.nativeChromeState().mode).toBe('hidden')
  expect(dialog()?.classList.contains('wn-compact')).toBe(true)
  await click('.wn-history')
  const back = async (probe = false) => {
    const e = new CustomEvent('forsion:mobile-back', { cancelable: true, detail: { probe } })
    await act(async () => { window.dispatchEvent(e) })
    expect(e.defaultPrevented).toBe(true)
  }
  await back(true)
  expect(host.querySelector('.wn-vers.expanded')).not.toBeNull()
  await back()
  expect(host.querySelector('.wn-vers.expanded')).toBeNull()
  expect(chrome.nativeChromeState().mode).toBe('hidden')
  await back()
  expect(chrome.nativeChromeState()).toMatchObject({ mode: 'page', title: 'Notes' })
  page.release()
})

it('keeps the offered package independent of article selection and requires confirmation to lose progress', async () => {
  const swap = vi.fn(async () => true)
  window.tangu!.switchUpdateSource = swap
  window.tangu!.getWebsiteReleases = async () => [
    { version: '99.0.1', date: '', scope: {}, markdown: { en: 'Future' } },
    { version: '98.0.0', date: '', scope: {}, markdown: { en: 'Earlier' } },
  ]
  const status = { ...available, version: '99.0.0', releaseNotes: 'Current', canSwitch: true, size: 224 * 1048576, downloadSize: 32 * 1048576 }
  await emit(status)
  expect(host.querySelector('.wn-title')?.textContent).toContain('99.0.0')
  expect(host.querySelector('.wn-extra')?.textContent).toContain('Earlier')
  expect(host.querySelector('.upd-src')?.textContent).toContain('32 MB')
  await click('.wn-ver')
  expect(host.querySelector('.wn-title')?.textContent).toContain('99.0.1')
  expect(host.querySelector('.wn-target')?.textContent).toBe('99.0.0')
  await click('.upd-src-switch')
  expect(swap).toHaveBeenCalledTimes(1)
  await emit({ ...status, phase: 'downloading', transferred: 12 * 1048576 })
  await click('.upd-src-switch')
  expect(swap).toHaveBeenCalledTimes(1)
  expect(host.querySelector('.upd-src')?.textContent).toContain('12 MB')
  await click('.wn-actions .ghost')
  expect(swap).toHaveBeenCalledTimes(1)
  await click('.upd-src-switch')
  await click('.wn-restart')
  expect(swap).toHaveBeenCalledTimes(2)
  await emit({ ...status, phase: 'downloaded', canSwitch: false })
  expect(host.querySelector('.upd-src-switch')).toBeNull()
  expect(host.querySelector('.wn-more')).toBeNull()
})

it('shows retry for a failed update without reusing the stale source switch', async () => {
  const check = vi.fn(async () => ({ phase: 'checking' as const }))
  window.tangu!.checkForUpdates = check
  window.tangu!.getWebsiteReleases = async () => []
  await emit(available)
  await emit({ ...available, phase: 'error', error: 'disk-full', canSwitch: true })
  expect(host.querySelector('.upd-src-switch')).toBeNull()
  await click('.wn-actions .primary')
  expect(check).toHaveBeenCalledOnce()
})

it('a newer release found while one waits for a restart downloads in the background, and pops once the newer one is ready', async () => {
  await emit({ ...available, phase: 'downloaded', newerVersion: '2.14.5' })
  expect(download).toHaveBeenCalledWith({ auto: true, version: '2.14.5' })
  expect(dialog()).toBeNull() // 手上这份马上要被换掉:不为它弹
  await emit({ ...available, version: '2.14.5', autoDownload: true }) // 主进程换过去时的「有新版」:再调一次,主进程那边已在下
  await emit({ ...available, version: '2.14.5', autoDownload: true, phase: 'downloading', percent: 10 })
  expect(dialog()).toBeNull()
  await emit({ ...available, version: '2.14.5', autoDownload: true, phase: 'downloaded' })
  expect(dialog()).not.toBeNull()
})

it('a skipped newer release is not downloaded over the waiting one, which pops as usual', async () => {
  localStorage.setItem('forsion_update_skipped_version', '2.14.5')
  await emit({ ...available, phase: 'downloaded', newerVersion: '2.14.5' })
  expect(download).not.toHaveBeenCalled()
  expect(dialog()).not.toBeNull()
})

it('when the skip record cannot be read, a newer release is not downloaded over the waiting one', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('SecurityError') }, setItem: () => {}, removeItem: () => {}, clear: () => {} })
  try {
    await emit({ ...available, phase: 'downloaded', newerVersion: '2.14.5' })
    expect(download).not.toHaveBeenCalled() // 读失败 ≠ 没跳过
  } finally { vi.unstubAllGlobals() }
})

it('a version that failed while only GitHub had it is offered again once the website has it, and only once', async () => {
  const website = { ...available, source: 'website', sourceVersions: { website: '2.14.4', github: '2.14.4' } }
  const close = () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })) })
  const open = () => !!host.querySelector('.wn-modal') && !host.querySelector('[data-lcl-exit]')
  await emit({ ...available, autoDownload: false, sourceVersions: { website: '2.14.3', github: '2.14.4' } })
  expect(open()).toBe(true)
  await emit({ ...available, phase: 'error', error: 'github-only' })
  await close()
  await emit({ ...available, autoDownload: false, sourceVersions: { website: '2.14.3', github: '2.14.4' } }) // 官网还是没有:不打扰
  expect(open()).toBe(false)
  await emit(website)
  expect(open()).toBe(true)
  await close()
  await emit(website)
  expect(open()).toBe(false)
})
