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
const notifications = () => env.send.mock.calls.filter(([ch]) => ch === IPC.indexReady)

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

it('lists the tree alongside slow last-page settings without starting the index early', async () => {
  const settings = await import('./settings')
  const { VaultManager } = await import('./fs/vaultManager')
  const listed = gate(), config = gate()
  const tree = VaultManager.prototype.listPageTree
  vi.spyOn(VaultManager.prototype, 'listPageTree').mockImplementationOnce(async function (this: InstanceType<typeof VaultManager>) {
    const result = await tree.call(this)
    listed.open()
    return result
  })
  const read = settings.readConfig
  vi.spyOn(settings, 'readConfig').mockImplementationOnce(async () => { await config.wait; return read() })
  const scan = vi.spyOn(VaultManager.prototype, 'listPages')
  const opened = host.activateRoot(notes, true)
  try {
    await listed.wait
    expect(await Promise.race([opened, nextTurn('waiting')])).toBe('waiting')
    expect(scan).not.toHaveBeenCalled()
  } finally { config.open() }
  expect(await opened).toMatchObject({ root: notes, lastPage: 'Target.md' })
  expect(await invoke(IPC.pageIcons)).toEqual(icons)
  expect(scan).toHaveBeenCalledOnce()
})

it('waits for the last note on every index read while the first page opens independently', async () => {
  for (let i = 0; i < 15; i++) await fs.writeFile(path.join(notes, `Note-${i}.md`), 'Body')
  const held = holdLastNote()
  const opened = await invoke(IPC.restoreVault)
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
    expect(opened.pages).toContain(opened.lastPage)
    const page = await invoke(IPC.loadPage, opened.lastPage)
    expect(Object.values(page.blocks)).toEqual([expect.objectContaining({ content: 'Body' })])
    expect(settled).not.toHaveBeenCalled()
    expect(notifications()).toHaveLength(0)
  } finally { held.release() }
  const results = await Promise.all(reads)
  expect(results[0].map((hit: { path: string }) => hit.path)).toEqual(['A.md', 'Z.md'])
  expect(results.slice(1, 5)).toEqual([icons, aliases, ['A.md', 'Z.md'], ['A.md', 'Z.md']])
  expect(results[5]).toHaveLength(2)
  expect(results[6]).toMatchObject({ pages: ['Target.md'] })
  expect(results[10]).toMatchObject({ owner: 'Target.md', content: 'Body' })
  expect(notifications()).toEqual([[IPC.indexReady, notes]])
  expect(env.send.mock.calls.some(([ch]) => ch === IPC.structureChange)).toBe(false)
})

it('rejects old waiters and publishes the new root before the old disk read completes', async () => {
  const { VaultIndex } = await import('./fs/vaultIndex')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  const held = holdLastNote()
  await invoke(IPC.restoreVault)
  await held.started
  host.bindRenderer(2, notes)
  const scan = build.mock.results[0].value
  try {
    await runtime.vaultFace.call(IPC.restoreVault, [true], 'reader')
    const old = Promise.allSettled([
      invoke(IPC.backlinks, 'Target.md'), runtime.vaultFace.call(IPC.search, ['items'], 'reader'), invoke(IPC.reindex),
    ])
    expect(await Promise.race([old, nextTurn('waiting')])).toBe('waiting')
    await invoke(IPC.switchVault, work)
    expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
    expect(await Promise.race([old, nextTurn('waiting')])).toEqual(Array(3).fill({
      status: 'rejected', reason: expect.objectContaining({ message: 'vault-scope-changed' }),
    }))
  } finally { held.release(); await scan }
  expect(notifications()).toEqual([[IPC.indexReady, work]])
  expect(env.detached).not.toHaveBeenCalled()
  expect(await invoke(IPC.search, 'items')).toEqual([])
  expect(await invoke(IPC.pageAliases)).toEqual({})
  expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
})

it('shares a pending scan with a device restoring the same vault without an attach flag', async () => {
  const { VaultManager } = await import('./fs/vaultManager')
  const list = vi.spyOn(VaultManager.prototype, 'listPages')
  const held = holdLastNote()
  await invoke(IPC.restoreVault)
  await held.started
  const waiting = invoke(IPC.backlinks, 'Target.md')
  const settled = vi.fn()
  void waiting.then(settled, settled)
  try {
    expect(await runtime.vaultFace.call(IPC.restoreVault, [], 'reader')).toMatchObject({ root: notes, lastPage: 'Target.md' })
    expect(settled).not.toHaveBeenCalled()
  } finally { held.release() }
  expect(await waiting).toHaveLength(2)
  expect(await runtime.vaultFace.call(IPC.pageIcons, [], 'reader')).toEqual(icons)
  expect(list).toHaveBeenCalledTimes(1)
})

it('finishes the old trash write before switching without waiting for the old background scan', async () => {
  const { VaultManager } = await import('./fs/vaultManager')
  const { VaultIndex } = await import('./fs/vaultIndex')
  const settings = await import('./settings')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  const held = holdLastNote()
  await invoke(IPC.restoreVault)
  await held.started
  const writing = gate(), commit = gate(), selected = gate()
  const trash = VaultManager.prototype.trashEntry
  vi.spyOn(VaultManager.prototype, 'trashEntry').mockImplementationOnce(async function (this: InstanceType<typeof VaultManager>, ...args) {
    writing.open()
    await commit.wait
    return trash.apply(this, args)
  })
  const select = settings.updateLocalVaultConfig
  vi.spyOn(settings, 'updateLocalVaultConfig').mockImplementationOnce(async (...args) => {
    const result = await select(...args)
    selected.open()
    return result
  })
  const moving = invoke(IPC.trashEntry, 'A.md')
  await writing.wait
  const switching = invoke(IPC.switchVault, work)
  try {
    await selected.wait
    await nextTurn()
    expect(runtime.getVaultRoot()).toBe(notes)
    commit.open()
    await vi.waitFor(() => expect(runtime.getVaultRoot()).toBe(work))
    await moving
    expect(await switching).toMatchObject({ root: work })
    expect(await invoke(IPC.pageIcons)).toEqual({ 'Target.md': 'W' })
    await expect(fs.stat(path.join(notes, 'A.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    commit.open()
    held.release()
    await Promise.all([moving, switching, build.mock.results[0].value])
  }
})

it.each(['success', 'failure', 'removal'])('accounts for a late incremental read during the first scan (%s)', async outcome => {
  const { VaultIndex } = await import('./fs/vaultIndex')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  await fs.writeFile(path.join(notes, 'A.md'), 'Before')
  for (let i = 0; i < 15; i++) await fs.writeFile(path.join(notes, `Note-${i}.md`), 'Body')
  const held = holdLastNote()
  await invoke(IPC.restoreVault)
  await held.started
  const index = build.mock.contexts[0] as InstanceType<typeof VaultIndex>
  const waiting = invoke(IPC.backlinks, 'Target.md')
  const settled = vi.fn()
  void waiting.then(settled, settled)
  const edit = gate()
  await fs.writeFile(path.join(notes, 'A.md'), '[[Target]]')
  vi.mocked(fs.readFile).mockImplementationOnce((async () => {
    await edit.wait
    if (outcome !== 'success') throw Error('unreadable')
    return '[[Target]]'
  }) as typeof fs.readFile)
  const update = index.update('A.md')
  try {
    if (outcome !== 'success') { edit.open(); await update }
    if (outcome === 'removal') index.remove('A.md')
    held.release()
    await nextTurn()
    if (outcome === 'success') expect(settled).not.toHaveBeenCalled()
  } finally { edit.open(); held.release(); await update }
  if (outcome === 'failure') {
    await expect(waiting).rejects.toThrow('vault-index-incomplete')
    expect(notifications()).toHaveLength(0)
  } else {
    expect((await waiting).map((hit: { path: string }) => hit.path)).toEqual(outcome === 'success' ? ['A.md', 'Z.md'] : ['Z.md'])
  }
})

it('reports a failed final listing to both the opening reads and a concurrent manual rebuild', async () => {
  const { VaultManager } = await import('./fs/vaultManager')
  const list = vi.spyOn(VaultManager.prototype, 'listPages')
  const held = holdLastNote()
  await invoke(IPC.restoreVault)
  await held.started
  list.mockRejectedValueOnce(Error('list failed'))
  const queries = Promise.allSettled([invoke(IPC.reindex), invoke(IPC.pageIcons)])
  held.release()
  expect(await queries).toEqual(Array(2).fill({
    status: 'rejected', reason: expect.objectContaining({ message: 'vault-index-incomplete' }),
  }))
  expect(list).toHaveBeenCalledTimes(2)
  expect(notifications()).toHaveLength(0)
})

it('refuses exclusive attachment results after an incomplete rebuild and accepts the next complete structure scan', async () => {
  await fs.writeFile(path.join(notes, 'A.md'), '![](image.png)')
  await fs.writeFile(path.join(notes, 'image.png'), 'data')
  await invoke(IPC.restoreVault)
  expect(await invoke(IPC.exclusiveAssets, 'A.md')).toEqual(['image.png'])
  const file = path.join(notes, 'B.md')
  await fs.writeFile(file, '![](image.png)')
  const read = fs.readFile
  const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
    if (args[0] === file) throw Error('unreadable')
    return Reflect.apply(read, fs, args)
  }) as typeof fs.readFile)
  await expect(invoke(IPC.reindex)).rejects.toThrow('vault-index-incomplete')
  await expect(invoke(IPC.exclusiveAssets, 'A.md')).rejects.toThrow('vault-index-incomplete')
  spy.mockRestore()
  await invoke(IPC.trashEntry, 'Z.md')
  expect(await invoke(IPC.exclusiveAssets, 'A.md')).toEqual([])
  expect(notifications()).toHaveLength(2)
})

it.each(['switch', 'rebuild'])('discards an attachment result interrupted by a %s', async action => {
  await fs.writeFile(path.join(notes, 'A.md'), '![](image.png)')
  const image = path.join(notes, 'image.png')
  await fs.writeFile(image, 'data')
  await invoke(IPC.restoreVault)
  await invoke(IPC.pageIcons)
  const started = gate(), release = gate()
  const stat = fs.stat
  vi.spyOn(fs, 'stat').mockImplementation((async (...args: unknown[]) => {
    if (args[0] === image) { started.open(); await release.wait }
    return Reflect.apply(stat, fs, args)
  }) as typeof fs.stat)
  const assets = invoke(IPC.exclusiveAssets, 'A.md')
  try {
    await started.wait
    if (action === 'switch') await invoke(IPC.switchVault, work)
    else {
      await fs.writeFile(path.join(notes, 'B.md'), '![](image.png)')
      await invoke(IPC.reindex)
    }
    await invoke(IPC.pageIcons)
  } finally { release.open() }
  await expect(assets).rejects.toThrow(action === 'switch' ? 'vault-scope-changed' : 'vault-index-incomplete')
  expect(await invoke(IPC.exclusiveAssets, 'A.md')).toEqual([])
})

it.each(['build', 'throw', 'list', 'directory', 'note'])('rejects waiting and later queries on %s failure until an explicit reindex', async failure => {
  const { VaultIndex } = await import('./fs/vaultIndex')
  const { VaultManager } = await import('./fs/vaultManager')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  if (failure === 'build') build.mockRejectedValueOnce(Error('build failed'))
  if (failure === 'throw') build.mockImplementationOnce(() => { throw Error('build failed') })
  if (failure === 'list') vi.spyOn(VaultManager.prototype, 'listPages').mockRejectedValueOnce(Error('list failed'))
  if (failure === 'directory') vi.spyOn(VaultManager.prototype, 'listPages').mockImplementationOnce(async unreadable => {
    unreadable?.('Sub')
    return ['Target.md']
  })
  if (failure === 'note') vi.spyOn(VaultManager.prototype, 'listPages').mockResolvedValueOnce(['Target.md', 'Missing.md'])
  await invoke(IPC.restoreVault)
  const error = failure === 'build' || failure === 'throw' ? 'build failed' : 'vault-index-incomplete'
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
