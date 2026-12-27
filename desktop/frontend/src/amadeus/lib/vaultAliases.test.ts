// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('../store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const pageAliases = vi.fn()
const pageIcons = vi.fn()
const listeners = new Set<() => void>()
const amadeus = {
  pageAliases, pageIcons,
  listPages: async () => ['Target.md'], listFolders: async () => [], listFiles: async () => [],
  onStructureChange: (cb: () => void) => { listeners.add(cb); return () => listeners.delete(cb) },
}

it('refreshes icons and aliases on desktop index completion even when the page paths stay the same', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('amadeus', amadeus)
  vi.stubGlobal('amadeusLocal', amadeus)
  const root = createRoot(document.createElement('div'))
  try {
    await import('../store/dbAggregateStore')
    const { usePageStore } = await import('../store/pageStore')
    const { useVaultAliases } = await import('./vaultAliases')
    usePageStore.setState({ vaultRoot: 'Notes', pages: ['Target.md'] })
    let aliases: Record<string, string[]> = {}
    function Probe() { aliases = useVaultAliases().aliases; return null }
    pageAliases.mockResolvedValueOnce({ 'Target.md': ['Old'] }).mockResolvedValue({ 'Target.md': ['Topic'] })
    pageIcons.mockResolvedValue({ 'Target.md': '📘' })
    await act(async () => { root.render(createElement(Probe)) })
    expect(aliases).toEqual({ 'Target.md': ['Old'] })
    await act(async () => { for (const notify of listeners) notify() })
    expect(usePageStore.getState().icons).toEqual({ 'Target.md': '📘' })
    expect(aliases).toEqual({ 'Target.md': ['Topic'] })
    expect(pageAliases).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
