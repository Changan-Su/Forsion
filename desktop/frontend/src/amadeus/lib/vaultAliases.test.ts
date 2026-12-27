// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { promises as fs } from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '@amadeus-shared/ipc'
import { beforeAll, expect, it, vi } from 'vitest'

vi.mock('../store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const handlers = new Map<string, (...args: any[]) => Promise<any>>()
const events = new EventEmitter()
const invoke = vi.fn((ch: string, ...args: unknown[]) => handlers.get(ch)!({ sender: { id: 1 } }, ...args))
let dir: string
vi.mock('electron', () => ({
  app: { getPath: () => dir, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: {
    id: 1, send: (ch: string, payload: unknown) => events.emit(ch, {}, payload),
  } }] },
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => Promise<any>) => handlers.set(ch, fn) },
  ipcRenderer: Object.assign(events, { invoke, sendSync: () => [] }),
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => vi.stubGlobal(name, api) },
  dialog: {}, shell: {},
}))
vi.mock('../../../../electron/forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(dir, 'data'), defaultWorkspaceDir: () => path.join(dir, 'workspace'),
  tanguDataDir: () => path.join(dir, 'data'),
}))
vi.mock('../../../../electron/forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../../../../electron/activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

let file: string
let runtime: ReturnType<typeof import('../../../../electron/amadeus/ipc').registerIpc>
beforeAll(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'index-ready-'))
  const notes = path.join(dir, 'Notes')
  file = path.join(notes, 'Target.md')
  await fs.mkdir(notes)
  await fs.writeFile(file, '---\nicon: O\naliases: [Old]\n---\nBody')
  const { writeConfig } = await import('../../../../electron/amadeus/settings')
  await writeConfig({ lastVault: notes, localVault: notes })
  const { registerIpc } = await import('../../../../electron/amadeus/ipc')
  runtime = registerIpc(() => true, () => null)
  await import('../../../../electron/amadeus/preload')
  vi.stubGlobal('amadeus', window.amadeusLocal!)
  await import('../store/dbAggregateStore')
})

it('refreshes icons and aliases on desktop index completion even when the page paths stay the same', async () => {
  const root = createRoot(document.createElement('div'))
  try {
    const api = window.amadeusLocal!
    const { usePageStore } = await import('../store/pageStore')
    const { useVaultAliases } = await import('./vaultAliases')
    const restore = async () => {
      const info = (await api.restoreVault())!
      usePageStore.setState({ vaultRoot: info.root, pages: info.pages })
    }
    await restore()
    await api.pageIcons!()
    let aliases: Record<string, string[]> = {}
    function Probe() { aliases = useVaultAliases().aliases; return null }
    await act(async () => { root.render(createElement(Probe)) })
    expect(aliases).toEqual({ 'Target.md': ['Old'] })
    expect(usePageStore.getState().icons).toEqual({ 'Target.md': 'O' })
    await act(async () => { usePageStore.setState({ pages: ['Target.md'] }) })
    expect(invoke.mock.calls.filter(([ch]) => ch === IPC.pageAliases)).toHaveLength(1)
    await fs.writeFile(file, '---\nicon: 📘\naliases: [Topic]\n---\nBody')
    await act(restore)
    await act(async () => { await api.pageIcons!() })
    expect(usePageStore.getState().icons).toEqual({ 'Target.md': '📘' })
    expect(aliases).toEqual({ 'Target.md': ['Topic'] })
    expect(invoke.mock.calls.filter(([ch]) => ch === IPC.pageAliases)).toHaveLength(2)
    const { VaultManager } = await import('../../../../electron/amadeus/fs/vaultManager')
    vi.spyOn(VaultManager.prototype, 'listPages').mockRejectedValueOnce(Error('unreadable'))
    await act(async () => {
      await restore()
      await expect(api.pageIcons!()).rejects.toThrow('vault-index-incomplete')
    })
    expect(usePageStore.getState().pages).toEqual(['Target.md'])
    expect(aliases).toEqual({ 'Target.md': ['Topic'] })
    expect(invoke.mock.calls.filter(([ch]) => ch === IPC.listPages || ch === IPC.listFolders || ch === IPC.listFiles)).toHaveLength(0)
  } finally {
    await act(async () => root.unmount())
    await runtime.closeWatcher()
    await runtime.stopSync()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
