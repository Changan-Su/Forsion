// @vitest-environment happy-dom
import { afterEach, it, expect, vi } from 'vitest'
import type { Root } from 'react-dom/client'

const harness = vi.hoisted(() => ({ root: null as Root | null }))
vi.mock('react-dom/client', async (actual) => {
  const dom = await actual<typeof import('react-dom/client')>()
  return { ...dom, createRoot: (...args: Parameters<typeof dom.createRoot>) => (harness.root = dom.createRoot(...args)) }
})
const fetchBefore = window.fetch
afterEach(() => {
  harness.root?.unmount()
  harness.root = null
  window.fetch = fetchBefore
  delete window.tangu
  document.body.replaceChildren()
})
vi.mock('./sync/vaultSyncStore', async (actual) => ({
  ...await actual<typeof import('./sync/vaultSyncStore')>(), ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn()
}))
it.each([
  ['held=2', '[data-ssync-human-file]', 2, '另存原稿'],
  ['state=paused&paused=ledger-lost', '[data-ssync-human-action]', 2, '以云端为准'],
  ['deletes=2', '[data-ssync-human-deletes] .ssync-del-row', 2, '确认删除'],
  ['recovery=error', '[data-ssync-recovery] [role="alert"]', 1, '重试'],
  ['recovery=result&restored=0&skipped=3', '[data-ssync-event]', 5, '放回 0 条，3 条之后又改过，没放回'],
  ['recovery=result&dark&lang=en&w=380', '[data-ssync-event]', 5, 'Restored 2. Skipped 1 that changed later.'],
])('%s', async (query, selector, count, message) => {
  vi.resetModules()
  window.history.replaceState({}, '', '/sync-settings-harness.html?' + query)
  document.body.innerHTML = '<div id="root"></div>'
  await import('./syncSettingsHarness')
  await vi.waitFor(() => {
    expect(document.querySelectorAll(selector).length).toBe(count)
    expect(document.body.textContent).toContain(message)
  })
}, 30000)
