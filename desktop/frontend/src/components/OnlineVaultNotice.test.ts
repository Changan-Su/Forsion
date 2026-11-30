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

it.each([
  {
    title: 'the dot-path count alongside mismatches', mismatches: ['Work/Note.md'],
    mismatchCopy: '落盘下完了，还有 1 篇和云端对不上：Work/Note.md。对上以后自动换成这台的那份；在这之前照旧在线打开。',
  },
  { title: 'only the dot-path count', mismatches: [], mismatchCopy: '' },
])('F5 shows $title and wires the retry action', async ({ mismatches, mismatchCopy }) => {
  const ref: OnlineVaultRef = { kind: 'online', account: 'fixture', libraryId: 'notes', vaultId: 'notes', name: 'Notes', prefix: 'Amadeus/' }
  retry.mockClear()
  state.onlineVault = ref
  state.progress = { ref, checking: false, result: { ready: false, unverified: false, mismatches, hidden: ['.cache/state'] } }
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  const locale = currentLocale()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    setLocaleGlobal('zh')
    await act(async () => root.render(createElement(HostLocaleProvider, null, createElement(OnlineVaultNotice))))
    const notice = node.querySelector('[data-online-vault-notice]')!
    const status = notice.querySelector('[role=status]')!
    const dotPathCopy = '另有 1 个以点开头的文件不同步'
    expect(status.textContent).toBe(mismatchCopy + dotPathCopy)
    expect(status.querySelector('.amx-online-hidden')?.textContent).toBe(dotPathCopy)
    expect(status.textContent).not.toContain('.cache/state')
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
