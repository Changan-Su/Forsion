// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { HostLocaleProvider, currentLocale, setLocaleGlobal } from '../i18n'
import { OnlineVaultNotice } from './OnlineVaultNotice'

const { state, retry } = vi.hoisted(() => ({
  state: { onlineVault: null as OnlineVaultRef | null, progress: null as unknown },
  retry: vi.fn(),
}))
vi.mock('@amadeus/store/pageStore', () => ({ usePageStore: (select: (value: typeof state) => unknown) => select(state) }))
vi.mock('@amadeus/api', () => ({ amadeus: {} }))
vi.mock('../sync/v2/onlineLandingSwitch', () => ({
  useOnlineLanding: (select: (value: typeof state) => unknown) => select(state), retryOnlineLanding: retry,
}))
vi.mock('../sync/v2/openSyncSettings', () => ({}))
vi.mock('../stores/appStore', () => ({}))
vi.mock('./DownloadVaultDialog', () => ({ DownloadVaultDialog: () => null }))

it('F5 puts mismatches and dot paths below the online notice and wires the approved retry action', async () => {
  const ref: OnlineVaultRef = { kind: 'online', account: 'fixture', libraryId: 'notes', vaultId: 'notes', name: 'Notes', prefix: 'Amadeus/' }
  state.onlineVault = ref
  state.progress = { ref, checking: false, result: { ready: false, mismatches: ['Work/Note.md'], hidden: ['.cache/state'] } }
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  const locale = currentLocale()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    setLocaleGlobal('zh')
    await act(async () => root.render(createElement(HostLocaleProvider, null, createElement(OnlineVaultNotice))))
    const notice = node.querySelector('[data-online-vault-notice]')!
    expect(notice.querySelector('[role=status]')?.textContent).toContain('落盘下完了，还有 1 篇和云端对不上：Work/Note.md。')
    expect(notice.querySelector('[role=status] .amx-online-hidden')?.textContent).toContain('以下路径以点开头，不会落盘：.cache/state。')
    const button = notice.querySelector('button')!
    expect(button.textContent).toBe('再核对一次')
    await act(async () => button.click())
    expect(retry).toHaveBeenCalledOnce()

    state.progress = { ref, checking: false, result: { ready: false, unverified: true, mismatches: ['Work/Note.md'], hidden: [] } }
    await act(async () => root.render(createElement(HostLocaleProvider, null, createElement(OnlineVaultNotice))))
    expect(notice.querySelector('[role=status]')?.textContent).toBe('这次还没能核实落盘结果，继续在线打开。')
    await act(async () => setLocaleGlobal('en'))
    expect(notice.querySelector('[role=status]')?.textContent).toBe('The download could not be verified yet. It stays open online.')
  } finally {
    await act(async () => root.unmount())
    setLocaleGlobal(locale)
    node.remove()
    vi.unstubAllGlobals()
  }
})
