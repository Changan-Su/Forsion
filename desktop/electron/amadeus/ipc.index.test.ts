import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IPC } from '@amadeus-shared/ipc'
import type { AmadeusSyncHostDeps } from './cloudSeam'

const env = vi.hoisted(() => ({
  root: '', send: vi.fn(), detached: vi.fn(), handlers: new Map<string, (...args: any[]) => Promise<any>>(),
}))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [env.send, env.detached].map((send, i) => ({ isDestroyed: () => false, webContents: { id: i + 1, send } })) },
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => Promise<any>) => env.handlers.set(channel, fn) },
  dialog: {}, shell: {},
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
  tanguDataDir: () => path.join(env.root, 'data'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let notes: string, work: string
let runtime: ReturnType<typeof import('./ipc').registerIpc>
let host: AmadeusSyncHostDeps
const icons = { 'Target.md': '📘' }
const aliases = { 'Target.md': ['Topic'] }
const notifications = () => env.send.mock.calls.filter(([ch]) => ch === IPC.structureChange)

beforeEach(async () => {
  vi.resetModules()
  env.handlers.clear()
  env.send.mockReset()
  env.detached.mockReset()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-open-'))
  notes = path.join(env.root, 'Notes')
  work = path.join(env.root, 'Work')
  await fs.mkdir(notes)
  await fs.mkdir(work)
  await fs.writeFile(path.join(notes, 'Target.md'), '---\nicon: 📘\naliases: [Topic]\n---\nBody')
  await fs.writeFile(path.join(notes, 'A.md'), '[[Target]] #items')
  await fs.writeFile(path.join(notes, 'Z.md'), '[[Target]] #items')
  await fs.writeFile(path.join(work, 'Target.md'), '---\nicon: W\n---\nWork')
  const { writeConfig } = await import('./settings')
  await writeConfig({ lastVault: notes, localVault: notes, lastPage: 'Target.md', vaults: [{ root: notes }, { root: work }] })
  const { registerIpc } = await import('./ipc')
  runtime = registerIpc(() => true, () => null, deps => {
    host = deps
    return { start() {}, stopAllSync: async () => {}, restartAllSync: async () => {} }
  })
})
afterEach(async () => {
  await runtime.closeWatcher()
  await runtime.stopSync()
  vi.restoreAllMocks()
  await fs.rm(env.root, { recursive: true, force: true })
})

function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

function holdLastNote() {
  const started = gate(), release = gate()
  const original = fs.readFile
  let held = false
  vi.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    const raw = await Reflect.apply(original, fs, args)
    if (!held && args[0] === path.join(notes, 'Z.md')) {
      held = true
      started.open()
      await release.wait
    }
    return raw
  }) as typeof fs.readFile)
  return { started: started.wait, release: release.open }
}

it('returns the tree and last page before reading any note, then scans a fresh listing once', async () => {
  const { VaultWatcher } = await import('./fs/watcher')
  const { VaultManager } = await import('./fs/vaultManager')
  const start = vi.spyOn(VaultWatcher.prototype, 'start')
  const tree = vi.spyOn(VaultManager.prototype, 'listPageTree')
  const list = vi.spyOn(VaultManager.prototype, 'listPages')
  const read = vi.spyOn(fs, 'readFile')
  const bodies = () => read.mock.calls.filter(([file]) => String(file).endsWith('.md'))
  const opened = await invoke(IPC.restoreVault)
  expect(opened).toEqual({ root: notes, pages: ['A.md', 'Target.md', 'Z.md'], folders: [], lastPage: 'Target.md', strictExistingWrites: true })
  expect(bodies()).toHaveLength(0)
  expect(await invoke(IPC.pageIcons)).toEqual(icons)
  expect(bodies()).toHaveLength(3)
  expect(start.mock.invocationCallOrder[0]).toBeLessThan(tree.mock.invocationCallOrder[0])
  expect(tree.mock.invocationCallOrder[0]).toBeLessThan(list.mock.invocationCallOrder[0])
  await invoke(IPC.restoreVault, true)
  expect(list).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledTimes(1)
  read.mockClear()
  expect(await invoke(IPC.switchVault, work)).toMatchObject({ root: work, pages: ['Target.md'] })
  expect(bodies()).toHaveLength(0)
  expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
  expect(bodies()).toHaveLength(1)
})

it('waits for the last note on every index read while the first page opens independently', async () => {
  for (let i = 0; i < 15; i++) await fs.writeFile(path.join(notes, `Note-${i}.md`), 'Body')
  const held = holdLastNote()
  const opening = invoke(IPC.restoreVault)
  await held.started
  const reads = [
    invoke(IPC.backlinks, 'Target.md'), invoke(IPC.pageIcons), invoke(IPC.pageAliases),
    invoke(IPC.search, 'items', 'replace-candidates'), invoke(IPC.pagesByTag, 'items'),
    runtime.vaultFace.call(IPC.search, ['items']), host.relatedClosure('Z.md', 'page'),
    invoke(IPC.listTags), invoke(IPC.listMarks), invoke(IPC.exclusiveAssets, 'Target.md'),
    invoke(IPC.resolveEmbed, 'Target'), invoke(IPC.blockBacklinks, 'Target#1'),
    invoke(IPC.unresolvedLinks), invoke(IPC.unlinkedMentions, 'Target.md'),
  ]
  const settled = vi.fn()
  for (const read of reads) void read.then(settled, settled)
  try {
    expect((await invoke(IPC.loadPage, 'Target.md')).manifest).toBeTruthy()
    expect(settled).not.toHaveBeenCalled()
    expect(notifications()).toHaveLength(0)
  } finally { held.release(); await opening }
  const results = await Promise.all(reads)
  expect(results[0].map((hit: { path: string }) => hit.path)).toEqual(['A.md', 'Z.md'])
  expect(results.slice(1, 5)).toEqual([icons, aliases, ['A.md', 'Z.md'], ['A.md', 'Z.md']])
  expect(results[5]).toHaveLength(2)
  expect(results[6]).toMatchObject({ pages: ['Target.md'] })
  expect(results[10]).toMatchObject({ owner: 'Target.md', content: 'Body' })
  expect(notifications()).toHaveLength(1)
})

it('rejects old waiters and publishes the new root before the old disk read completes', async () => {
  const held = holdLastNote()
  const opening = invoke(IPC.restoreVault)
  await held.started
  host.bindRenderer(2, notes)
  const old = Promise.allSettled([invoke(IPC.backlinks, 'Target.md'), runtime.vaultFace.call(IPC.pageAliases, [])])
  try {
    expect(await Promise.race([old, nextTurn('waiting')])).toBe('waiting')
    await invoke(IPC.switchVault, work)
    expect(await old).toEqual(Array(2).fill({ status: 'rejected', reason: expect.objectContaining({ message: 'vault-scope-changed' }) }))
    expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
  } finally { held.release(); await opening }
  await nextTurn()
  expect(notifications()).toHaveLength(1)
  expect(env.detached).not.toHaveBeenCalled()
  expect(await invoke(IPC.search, 'items')).toEqual([])
  expect(await invoke(IPC.pageAliases)).toEqual({})
  expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
})

it.each(['build', 'list', 'directory', 'note'])('rejects waiting and later queries on %s failure until an explicit reindex', async failure => {
  const { VaultIndex } = await import('./fs/vaultIndex')
  const { VaultManager } = await import('./fs/vaultManager')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  if (failure === 'build') build.mockRejectedValueOnce(Error('build failed'))
  if (failure === 'list') vi.spyOn(VaultManager.prototype, 'listPages').mockRejectedValueOnce(Error('list failed'))
  if (failure === 'directory') vi.spyOn(VaultManager.prototype, 'listPages').mockImplementationOnce(async unreadable => {
    unreadable?.('Sub')
    return ['Target.md']
  })
  if (failure === 'note') vi.spyOn(VaultManager.prototype, 'listPages').mockResolvedValueOnce(['Target.md', 'Missing.md'])
  await invoke(IPC.restoreVault)
  const error = failure === 'build' ? 'build failed' : 'vault-index-incomplete'
  await expect(invoke(IPC.backlinks, 'Target.md')).rejects.toThrow(error)
  await expect(invoke(IPC.pageIcons)).rejects.toThrow(error)
  await expect(runtime.vaultFace.call(IPC.search, ['items'])).rejects.toThrow(error)
  await expect(host.relatedClosure('A.md', 'page')).rejects.toThrow(error)
  expect(notifications()).toHaveLength(0)
  expect(build).toHaveBeenCalledTimes(1)
  await invoke(IPC.reindex)
  expect(await invoke(IPC.backlinks, 'Target.md')).toHaveLength(2)
  expect(build).toHaveBeenCalledTimes(2)
})
