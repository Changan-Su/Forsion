// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { ViewProps } from '@lcl/engine'

vi.mock('./coreTangu/load', () => ({ loadTanguEntry: async () => () => {} }))
vi.mock('./bootstrapEngine', async () => {
  const { registerAmadeusViews } = await import('./features/amadeus')
  const { installCalendarViews } = await import('./builtins/calendar')
  const { installAmadeusPlugins } = await import('./amadeusPlugins')
  return { installEngine() { registerAmadeusViews(); installCalendarViews(); installAmadeusPlugins() } }
})
vi.mock('./Root', async () => {
  const { getView } = await import('@lcl/engine')
  return { Root: () => <main>
    <section>{getView('amadeus-editor')!.factory({ leaf: { loc: 'main' }, params: {} } as ViewProps)}</section>
    <aside>{getView('todo-list')!.intelligent!.render()}</aside>
  </main> }
})
vi.mock('./views/DashboardCompactViews', () => ({ TodoDashboardCard: () => <button/>, CalendarDashboardCard: () => null }))
vi.mock('./amadeusViews', () => ({ AmadeusEditorView: () => <article/>, NoteTabIcon: () => null, AmadeusBacklinksView: () => null }))
vi.mock('./sync/v2/SyncFocusCapability', () => ({ SyncFocusCapability: () => null }))
vi.mock('./stores/themeStore', async original => {
  const mod = await original<typeof import('./stores/themeStore')>()
  mod.useTheme.setState({ initThemes: async () => {} })
  return mod
})
vi.mock('./theme/loader', async original => ({ ...await original<object>(), applyTheme() {}, preloadAllThemes() {} }))
vi.mock('./userSpaces', () => ({ loadUserSpaces: async () => {}, settleAsyncStartupSpace() {} }))
vi.mock('./storeSourcesSync', () => ({ startStoreSourceSync() {} }))
vi.mock('./orgUnitDesk', () => ({ startOrgUnitDesk() {} }))
vi.mock('./telemetryReport', () => ({ installTelemetryReport() {} }))

const ref = { kind: 'online', account: 'a'.repeat(64), vaultId: 'work', libraryId: 'work', prefix: 'Amadeus/', name: 'Work' }
const read = vi.fn()
const localPages = vi.fn(async () => ['Local.md'])
const write = vi.fn()
const plugins = vi.fn(async () => [{
  id: 'notes', name: 'Notes', apiVersion: 1, version: '1.0.0',
  code: 'ctx.app.listFiles().then(window.captureFiles)',
}])
const parked = vi.fn(async () => ({ root: '/Notes', pages: [] }))
const requests: string[] = []
const waiting = new Map<string, (value: unknown) => void>()
const invoke = async (channel: string, method: string, path: string) => {
  if (channel === 'vaultsync:get') return { ok: true, value: { mode: 'full' } }
  if (channel === 'cloudvault:events:open') return { ok: true, subscriptionId: 'events' }
  if (channel === 'cloudvault:asset-url') return { ok: false }
  if (channel !== 'cloudvault:fetch') return { ok: false }
  if (method !== 'GET') write(method, path)
  if (path.endsWith('/page-props')) return { status: 200, headers: {}, json: {}, accountGeneration: 'host.1' }
  requests.push(path)
  const json = await new Promise(resolve => waiting.set(path, resolve))
  return { status: 200, headers: {}, json, accountGeneration: 'host.1' }
}
vi.stubGlobal('fetch', vi.fn(async () => { throw Error('Unexpected network request') }))
Object.assign(window, {
  captureFiles: read,
  tangu: { cloudInvoke: invoke, onCloudVaultEvent: () => () => {} },
  amadeusLocal: {
    activeVaultGet: async () => ({ ref, selectionVersion: 1 }),
    onlineOpened: async () => {}, activeVaultSet: async () => {}, onOpenOnline: () => () => {},
    restoreVault: parked, listPages: localPages, listFiles: localPages, listPlugins: plugins,
    createVault: write, newPage: write, savePage: write, createFolder: write, writeTextFile: write, writeDatabaseCas: write,
  },
})
document.body.innerHTML = '<div id="root"></div>'
await import('./main')
const { usePageStore } = await import('./amadeus/store/pageStore')

it('mounts the main window before each shared vault request resolves and activates plugins on the final tree', async () => {
  const list = '/amadeus/libraries'
  const shares = '/amadeus/shared-with-me'
  const tree = '/amadeus/vaults/work/tree'
  const pending = async (path: string) => {
    await vi.waitFor(() => expect(waiting.has(path)).toBe(true))
    await vi.waitFor(() => expect(document.querySelector('#root main section .sk')).toBeTruthy())
    expect(document.querySelector('#root main aside .sk')).toBeTruthy()
    expect(document.querySelector('#root main aside button')).toBeNull()
    expect(usePageStore.getState()).toMatchObject({ vaultRoot: null, vaultLoading: true })
    expect(plugins).not.toHaveBeenCalled()
    expect(localPages).not.toHaveBeenCalled()
    expect(parked).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  }
  await pending(list)
  waiting.get(list)!({ libraries: [] })
  await pending(shares)
  waiting.get(shares)!({ items: [{ vaultId: 'work', path: 'Notes', title: 'Work', role: 'viewer', ownerName: null }] })
  await pending(tree)
  waiting.get(tree)!({ pages: [], folders: [], files: [{ path: 'Notes/Work.txt' }] })
  await vi.waitFor(() => expect(document.querySelector('#root main article')).toBeTruthy())
  await vi.waitFor(() => expect(document.querySelector('#root main aside button')).toBeTruthy())
  await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith(['Notes/Work.txt']))
  expect(requests.filter(path => [list, shares, tree].includes(path))).toEqual([list, shares, tree])
  expect(plugins).toHaveBeenCalledOnce()
  expect(localPages).not.toHaveBeenCalled()
  expect(usePageStore.getState()).toMatchObject({ vaultRoot: 'cloud://work', onlineVault: ref, vaultLoading: false })
})
