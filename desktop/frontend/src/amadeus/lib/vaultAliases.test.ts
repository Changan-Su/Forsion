// @vitest-environment happy-dom
import { act, createElement } from 'react'
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { promises as fs } from 'node:fs'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '@amadeus-shared/ipc'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

vi.mock('../store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))
vi.mock('../../amadeusNav', () => ({ openNote: vi.fn(), openDb: vi.fn(), openFile: vi.fn() }))
vi.mock('../../features/runtime', async original => ({
  ...await original<object>(), sessionsAvailable: () => false,
}))
vi.mock('./useNameSearch', async original => ({
  ...await original<object>(), useNameDictionary: () => ({ pending: false }),
}))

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
  vi.stubGlobal('React', React)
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
  await import('../../objects/note')
  const { useApp } = await import('../../stores/appStore')
  useApp.setState({ sessions: [] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await runtime.closeWatcher()
  await runtime.stopSync()
  vi.unstubAllGlobals()
  await fs.rm(dir, { recursive: true, force: true })
})

async function vault(name: string, files: Record<string, string>) {
  const folder = await fs.mkdtemp(path.join(dir, name))
  for (const [p, text] of Object.entries(files)) await fs.writeFile(path.join(folder, p), text)
  return fs.realpath(folder)
}

async function switchTo(root: string) {
  const { usePageStore } = await import('../store/pageStore')
  const { writeConfig } = await import('../../../../electron/amadeus/settings')
  await writeConfig({ vaults: [{ root }] })
  const info = await window.amadeusLocal!.switchVault!(root)
  usePageStore.setState({ vaultRoot: info.root, pages: info.pages })
  return usePageStore
}

function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

function holdRead(file: string, fail = false) {
  const started = gate(), release = gate()
  const read = fs.readFile
  vi.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    if (args[0] === file) {
      started.open()
      await release.wait
      if (fail) throw Error('unreadable')
    }
    return Reflect.apply(read, fs, args)
  }) as typeof fs.readFile)
  return { started: started.wait, release: release.open }
}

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
  }
})

it('stops the whole delete batch if the vault changes during the first attachment check', async () => {
  const { executeAction, setObjectHost, objectCaps } = await import('@lcl/engine')
  const { installNoteObject, noteRef } = await import('../../objects/note')
  const notes = await vault('Notes', { 'A.md': '![](image.png)', 'image.png': 'data', 'B.md': 'Original' })
  const work = await vault('Work', { 'B.md': 'Keep' })
  await switchTo(notes)
  const api = window.amadeusLocal!
  await api.pageIcons!()
  const caps = objectCaps()
  const confirm = vi.fn(async () => true)
  setObjectHost({ caps: () => caps, confirm, report: vi.fn() })
  installNoteObject()
  const checking = gate(), checked = gate()
  const scan = holdRead(path.join(work, 'B.md'))
  const stat = fs.stat
  vi.spyOn(fs, 'stat').mockImplementation((async (...args: unknown[]) => {
    if (args[0] === path.join(notes, 'image.png')) { checking.open(); await checked.wait }
    return Reflect.apply(stat, fs, args)
  }) as typeof fs.stat)
  invoke.mockClear()
  const batch = executeAction('note.delete', ['A.md', 'B.md'].map(noteRef), { place: { kind: 'tree' }, caps })
  try {
    await checking.wait
    expect(confirm).toHaveBeenCalledOnce()
    const store = await switchTo(work)
    expect(store.getState().pages).toEqual(['B.md'])
    await scan.started
    checked.open()
    await new Promise<void>(resolve => setImmediate(resolve))
  } finally { checked.open(); scan.release() }
  const results = await batch
  await api.pageIcons!()
  expect(results.map(r => r.ok)).toEqual([false, false])
  expect(invoke.mock.calls.filter(([ch]) => ch === IPC.exclusiveAssets)).toEqual([[IPC.exclusiveAssets, 'A.md']])
  expect(invoke.mock.calls.some(([ch]) => ch === IPC.trashEntry || ch === IPC.deletePage)).toBe(false)
  expect(await fs.readFile(path.join(work, 'B.md'), 'utf8')).toBe('Keep')
})

it('writes the last toggle against the refreshed occurrence even when its debounce expires during a rebuild', async () => {
  const { useMdMarkStore: marks, patchMark } = await import('../store/mdMarkStore')
  const task = '- [ ] Task @todo'
  const done = '- [x] Task @todo'
  const body = ['~~~', done, done, '~~~', task, task].join('\n')
  const notes = await vault('Notes', { 'Tasks.md': body, 'Other.md': 'Other' })
  await switchTo(notes)
  await marks.getState().load()
  const target = marks.getState().marks[1]
  expect(target).toMatchObject({ line: 6, checked: false, occ: 1 })
  const scan = holdRead(path.join(notes, 'Other.md'))
  const rebuild = window.amadeusLocal!.reindex()
  await scan.started
  invoke.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    expect(patchMark(target, { checked: true })).toBe(true)
    await vi.advanceTimersByTimeAsync(400)
    const first = invoke.mock.calls.findIndex(([ch]) => ch === IPC.patchMark)
    expect(await invoke.mock.results[first].value).toBe(true)
    expect(await fs.readFile(path.join(notes, 'Tasks.md'), 'utf8')).toBe(body.slice(0, -task.length) + done)
    expect(invoke.mock.calls.some(([ch]) => ch === IPC.listMarks)).toBe(true)
    expect(patchMark(target, { checked: false })).toBe(true)
    await vi.advanceTimersByTimeAsync(400)
    void marks.getState().load()
  } finally { vi.useRealTimers(); scan.release(); await rebuild }
  await vi.waitFor(() => expect(marks.getState().overlay).toEqual({}))
  expect(invoke.mock.calls.filter(([ch]) => ch === IPC.patchMark)).toEqual([
    [IPC.patchMark, 'Tasks.md', task, 1, done],
    [IPC.patchMark, 'Tasks.md', done, 2, task],
  ])
  expect(await fs.readFile(path.join(notes, 'Tasks.md'), 'utf8')).toBe(body)
  expect(marks.getState().marks.map(m => m.checked)).toEqual([false, false])
})

it('keeps an embedded block when another note fails to load, then asks for confirmation after recovery', async () => {
  const notes = await vault('Notes', { 'A.md': 'Body', 'B.md': '![[A#b1]]', 'C.md': 'Other' })
  const scan = holdRead(path.join(notes, 'C.md'), true)
  const store = await switchTo(notes)
  const api = window.amadeusLocal!
  const block = { id: 'b1', type: 'markdown', content: 'Body' }
  const manifest = {
    blocks: { b1: { type: 'markdown' } },
    root: { type: 'stack', children: [{ type: 'row', id: 'r1', columns: [{ id: 'c1', width: 1, children: [{ ref: 'b1' }] }] }] },
  }
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  store.setState({ activePage: 'A.md', manifest: manifest as never, blocks: { b1: block } as never })
  const commit = vi.fn(store.getState()._commit)
  const original = store.getState()._commit
  store.setState({ _commit: commit })
  try {
    await scan.started
    invoke.mockClear()
    const removing = store.getState().deleteBlock('b1')
    scan.release()
    await removing
    await store.getState().flushSave()
    expect(confirm).not.toHaveBeenCalled()
    expect(commit).not.toHaveBeenCalled()
    expect(invoke.mock.calls.some(([ch]) => ch === IPC.savePage)).toBe(false)
    expect(store.getState().blocks.b1).toEqual(block)
    vi.mocked(fs.readFile).mockRestore()
    await api.reindex()
    await store.getState().deleteBlock('b1')
    expect(confirm).toHaveBeenCalledOnce()
    expect(commit).not.toHaveBeenCalled()
    expect(store.getState().blocks.b1).toEqual(block)
  } finally {
    scan.release()
    store.setState({ activePage: null, manifest: null, blocks: {}, _commit: original })
  }
})

async function typeQuery(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it.each([true, false])('resolves a queued Enter using only a successful alias lookup (read fails: %s)', async fail => {
  const { QuickFind, useQuickFind } = await import('../../quickFind')
  const { openNote } = await import('../../amadeusNav')
  const notes = await vault('Notes', { 'Target.md': '---\naliases: [Topic]\n---\nBody', 'Other.md': 'Other' })
  const scan = holdRead(path.join(notes, 'Other.md'), fail)
  const store = await switchTo(notes)
  const create = vi.fn(async () => {})
  const original = store.getState().createWikiPage
  store.setState({ createWikiPage: create })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  vi.mocked(openNote).mockClear()
  try {
    await scan.started
    useQuickFind.setState({ open: true })
    await act(async () => { root.render(createElement(QuickFind)) })
    const input = host.querySelector('input')!
    await typeQuery(input, 'Topic')
    expect(host.textContent).toContain('新建笔记「Topic」')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(create).not.toHaveBeenCalled()
    expect(openNote).not.toHaveBeenCalled()
    await act(async () => {
      scan.release()
      const aliases = window.amadeusLocal!.pageAliases!()
      if (fail) await expect(aliases).rejects.toThrow('vault-index-incomplete')
      else expect(await aliases).toEqual({ 'Target.md': ['Topic'] })
    })
    expect(create).not.toHaveBeenCalled()
    if (fail) {
      expect(openNote).not.toHaveBeenCalled()
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      expect(create).not.toHaveBeenCalled()
      await act(async () => { host.querySelector<HTMLButtonElement>('.amx-qf-row')!.click() })
      expect(create).toHaveBeenCalledExactlyOnceWith('Topic')
    } else {
      expect(openNote).toHaveBeenCalledExactlyOnceWith('Target.md', expect.anything())
    }
  } finally {
    scan.release()
    await act(async () => root.unmount())
    host.remove()
    store.setState({ createWikiPage: original })
  }
})

it('clears hits on query and vault changes and distinguishes a failed search from zero matches', async () => {
  const { AmadeusSearchView } = await import('../../amadeusPanels')
  const notes = await vault('Notes', { 'First.md': '甲', 'Second.md': '乙', 'C.md': 'Other' })
  const work = await vault('Work', { 'Third.md': '乙' })
  await switchTo(notes)
  const api = window.amadeusLocal!
  await api.pageIcons!()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const hits = () => Array.from(host.querySelectorAll('.amx-list-item'), e => e.getAttribute('title'))
  const search = () => act(async () => { await vi.advanceTimersByTimeAsync(120) })
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { root.render(createElement(AmadeusSearchView, {})) })
    const input = host.querySelector('input')!
    await typeQuery(input, '甲')
    await search()
    expect(hits()).toEqual(['First.md'])
    const scan = holdRead(path.join(notes, 'C.md'), true)
    const rebuild = api.reindex()
    await scan.started
    try {
      await typeQuery(input, '乙')
      expect(hits()).toEqual([])
      expect(host.textContent).not.toContain('无结果')
      await search()
    } finally {
      await act(async () => {
        scan.release()
        await expect(rebuild).rejects.toThrow('vault-index-incomplete')
      })
    }
    expect(hits()).toEqual([])
    expect(host.textContent).toContain('搜索失败')
    expect(host.textContent).not.toContain('无结果')
    vi.mocked(fs.readFile).mockRestore()
    invoke.mockClear()
    await act(async () => { await api.reindex() })
    await search()
    expect(invoke.mock.calls.filter(([ch]) => ch === IPC.search)).toHaveLength(0)
    await typeQuery(input, '')
    await typeQuery(input, '乙')
    await search()
    expect(hits()).toEqual(['Second.md'])
    await act(async () => { await switchTo(work); await api.pageIcons!() })
    expect(hits()).toEqual([])
    await search()
    expect(hits()).toEqual(['Third.md'])
    await typeQuery(input, '甲')
    await search()
    expect(host.textContent).toContain('无结果')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

it('skips expired reminder data on store changes and poll ticks until the next successful read', async () => {
  const { useMdMarkStore: marks } = await import('../store/mdMarkStore')
  const { installNotificationWiring } = await import('../../stores/notificationWiring')
  const notifications = await import('../../stores/notificationStore')
  const notify = vi.spyOn(notifications, 'notifyApp').mockReturnValue(null)
  const key = 'forsion.noteRemind.fired'
  const reminder = 'Task @remind:2026-09-01T10:01'
  const notes = await vault('Notes', { 'A.md': reminder, 'C.md': 'Other' })
  await switchTo(notes)
  const api = window.amadeusLocal!
  await api.pageIcons!()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date(2026, 8, 1, 10))
  installNotificationWiring()
  await marks.getState().load()
  expect(marks.getState().marks[0].remind).toBe('2026-09-01T10:01')
  await fs.writeFile(path.join(notes, 'A.md'), 'Task')
  const scan = holdRead(path.join(notes, 'C.md'), true)
  scan.release()
  await expect(api.reindex()).rejects.toThrow('vault-index-incomplete')
  await marks.getState().load()
  expect(marks.getState().ready).toBe(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(notify).not.toHaveBeenCalled()
  expect(localStorage.getItem(key)).toBeNull()
  vi.mocked(fs.readFile).mockRestore()
  await api.reindex()
  await marks.getState().load()
  expect(marks.getState()).toMatchObject({ ready: true, marks: [] })
  expect(notify).not.toHaveBeenCalled()
  expect(localStorage.getItem(key)).toBeNull()
  await fs.writeFile(path.join(notes, 'A.md'), reminder.replace('Task', 'Active'))
  await api.reindex()
  await marks.getState().load()
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ event: 'note.reminder', text: 'Active' }))
  expect(localStorage.getItem(key)).toContain('Active')
})
