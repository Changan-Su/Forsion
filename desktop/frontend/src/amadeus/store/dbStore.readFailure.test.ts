import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./pageStore', () => ({ onNotePathGone: () => () => {}, usePageStore: { getState: () => ({ vaultRoot: '/vault' }), subscribe: () => () => {} } }))
vi.mock('./automationKick', () => ({ kickAutomation: () => {} }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
it('does not replay pending append onto an already edited entry after failed external reload', async () => {
  vi.useFakeTimers(); vi.resetModules()
  const base = { version: 1, name: 'db', columns: [], rows: [] as Array<{ id: string; cells: {} }> }
  let reads = 0
  let committed: any
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    readDatabase: async () => { if (++reads > 1) throw new Error('temporary read failure'); return { status: 'ok', path: 'data.db', data: structuredClone(base), version: 'base-v1' } },
    writeDatabaseCas: async (_path: string, data: any) => { committed = structuredClone(data); return { ok: true, version: 'v2' } },
  } })
  const { useDbStore } = await import('./dbStore')
  await useDbStore.getState().load('data.db', 'data.db')
  useDbStore.getState().mutate('data.db', d => ({ ...d, rows: [...d.rows, { id: 'one-user-append', cells: {} }] }))
  await useDbStore.getState().reloadByPath('data.db')
  await useDbStore.getState().flushAll(true)
  expect(committed.rows.map((r: any) => r.id)).toEqual(['one-user-append'])
})
it('重读发出以后本机写成功了一次:晚到的旧内容不盖住界面', async () => {
  vi.useFakeTimers(); vi.resetModules()
  let disk: any = { version: 1, name: 'db', columns: [], rows: [] }, version = 1
  let release: (() => void) | null = null, hold = false
  vi.stubGlobal('window', { addEventListener: () => {}, amadeus: {
    readDatabase: async () => {
      const r = { status: 'ok', path: 'data.db', data: structuredClone(disk), version: `v${version}` }
      if (hold) { hold = false; await new Promise<void>((done) => { release = done }) }
      return r
    },
    writeDatabaseCas: async (_path: string, data: any) => { disk = structuredClone(data); return { ok: true, version: `v${++version}` } },
  } })
  const { useDbStore } = await import('./dbStore')
  const rows = () => useDbStore.getState().entries['data.db'].data!.rows.length
  await useDbStore.getState().load('data.db', 'data.db')
  hold = true
  const late = useDbStore.getState().reloadByPath('data.db')
  useDbStore.getState().mutate('data.db', (d) => ({ ...d, rows: [...d.rows, { id: 'one', cells: {} }] }))
  await useDbStore.getState().flushAll(true)
  release!(); await late
  expect(rows()).toBe(1)
  expect(useDbStore.getState().entries['data.db'].version).toBe('v2')
})
