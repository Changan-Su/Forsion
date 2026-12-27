import { promises as fs } from 'node:fs'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({
  root: '', handlers: new Map<string, (...args: any[]) => any>(),
  listeners: [] as EventEmitter[], send: vi.fn(),
}))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { id: 1, send: env.send } }] }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
  tanguDataDir: () => path.join(env.root, 'data'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => {
  const listener = Object.assign(new EventEmitter(), { close: async () => {} })
  env.listeners.push(listener)
  return listener
} } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let stop: (() => Promise<void>) | undefined
let local: string
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-move-'))
  env.handlers.clear()
  env.listeners.length = 0
  env.send.mockReset()
  local = path.join(env.root, 'notes')
  await fs.mkdir(local)
  await fs.writeFile(path.join(local, 'A.md'), '# A\n\nOriginal content\n')
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
  const { registerIpc } = await import('./ipc')
  const { IPC } = await import('@amadeus-shared/ipc')
  const runtime = registerIpc(() => true, () => null)
  stop = runtime.stopSync
  await invoke(IPC.restoreVault)
  await invoke(IPC.pageIcons) // Count only scans and notifications caused by the operation under test.
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await stop?.()
  await fs.rm(env.root, { recursive: true, force: true })
})

async function structure() {
  const { IPC } = await import('@amadeus-shared/ipc')
  const { VaultIndex } = await import('./fs/vaultIndex')
  const { VaultManager } = await import('./fs/vaultManager')
  const build = vi.spyOn(VaultIndex.prototype, 'build')
  const icons: Promise<Record<string, string>>[] = []
  env.send.mockImplementation((channel: string) => {
    if (channel === IPC.structureChange) icons.push(invoke(IPC.pageIcons))
  })
  const listener = env.listeners.at(-1)!
  const emit = (kind: string, rel: string) => listener.emit(kind, path.join(local, rel))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(300)
    await vi.waitFor(() => expect(icons).toHaveLength(1))
    return icons[0]
  }
  return { IPC, VaultManager, VaultIndex, build, icons, emit, flush }
}

const note = (icon: string) => `---\nicon: ${icon}\n---\nBody`

it.each(['Notes', 'A.fd'])('creates a note under a new %s directory with one debounced scan', async dir => {
  const { IPC, build, emit, flush } = await structure()
  const page = dir + '/New.md'
  await invoke(IPC.writeTextFile, page, note('N'), { create: true })
  expect(build).not.toHaveBeenCalled()
  expect(await invoke(IPC.pageIcons)).toEqual({ [page]: 'N' })
  emit('addDir', dir)
  emit('add', page)
  expect(await flush()).toEqual({ [page]: 'N' })
  expect(build).toHaveBeenCalledTimes(1)
})

it('reindexes an external attachment addition and rereads the notes before broadcasting', async () => {
  const { build, emit, flush } = await structure()
  await fs.writeFile(path.join(local, 'A.md'), note('A'))
  await fs.writeFile(path.join(local, 'image.png'), 'image')
  emit('add', 'image.png')
  expect(await flush()).toEqual({ 'A.md': 'A' })
  expect(build).toHaveBeenCalledTimes(1)
})

it('does not credit a later external replacement to a missing create echo', async () => {
  const { IPC, build, emit, flush } = await structure()
  await invoke(IPC.writeTextFile, 'New.md', note('N'), { create: true })
  await fs.writeFile(path.join(local, 'New.md'), note('X'))
  emit('add', 'New.md')
  expect(await flush()).toEqual({ 'New.md': 'X' })
  expect(build).toHaveBeenCalledTimes(1)
})

it('keeps the legacy create operation incremental until the watcher fires', async () => {
  const { IPC, build, emit, flush } = await structure()
  await invoke(IPC.newPage, 'New.md')
  expect(build).not.toHaveBeenCalled()
  emit('add', 'New.md')
  await flush()
  expect(build).toHaveBeenCalledTimes(1)
})

it('matches a nested move in either event order using the original directory contents', async () => {
  const { IPC, VaultManager, build, emit, flush } = await structure()
  await fs.mkdir(path.join(local, 'Notes', 'Sub'), { recursive: true })
  await fs.writeFile(path.join(local, 'Notes/Sub/New.md'), note('N'))
  const move = VaultManager.prototype.moveEntry
  vi.spyOn(VaultManager.prototype, 'moveEntry').mockImplementationOnce(async function (this: InstanceType<typeof VaultManager>, ...args) {
    await move.apply(this, args)
    emit('addDir', 'Work')
    emit('unlink', 'Notes/Sub/New.md')
    emit('addDir', 'Work/Sub')
    emit('add', 'Work/Sub/New.md')
    emit('unlinkDir', 'Notes/Sub')
    emit('unlinkDir', 'Notes')
  })
  await invoke(IPC.renameFolder, 'Notes', 'Work')
  expect(await flush()).toEqual({ 'Work/Sub/New.md': 'N' })
  expect(build).toHaveBeenCalledTimes(1)
})

function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { wait, open }
}

it.each(['deletePage', 'renamePageFile', 'movePage'] as const)(
  'a read started before %s cannot revive the old path', async channel => {
    const { IPC, VaultIndex, build } = await structure()
    await fs.writeFile(path.join(local, 'A.md'), note('A'))
    await invoke(IPC.reindex)
    const index = build.mock.contexts[0] as InstanceType<typeof VaultIndex>
    build.mockClear()
    const started = gate(), release = gate()
    const read = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementationOnce((async (file: string) => {
      const old = await read(file, 'utf8')
      started.open()
      await release.wait
      return old
    }) as never)
    const pending = index.update('A.md')
    await started.wait
    try { await invoke(IPC[channel], 'A.md', channel === 'deletePage' ? undefined : 'Work') }
    finally { release.open(); await pending }
    expect(await invoke(IPC.pageIcons)).not.toHaveProperty(['A.md'])
    expect(build).not.toHaveBeenCalled()
  },
)

it('does not assume a missing folder produced an unlink', async () => {
  const { IPC, build, emit, flush } = await structure()
  await invoke(IPC.deleteFolder, 'Absent')
  emit('unlink', 'Absent')
  await flush()
  expect(build).toHaveBeenCalledTimes(2)
})

it('does not suppress a same-path removal if the scan picked up a replacement', async () => {
  const { IPC, VaultManager, build, emit, flush } = await structure()
  const file = path.join(local, 'A.md')
  const trash = VaultManager.prototype.trashEntry
  vi.spyOn(VaultManager.prototype, 'trashEntry').mockImplementationOnce(async function (this: InstanceType<typeof VaultManager>, ...args) {
    await trash.apply(this, args)
    await fs.writeFile(file, note('B'))
    const read = fs.readFile.bind(fs)
    vi.spyOn(fs, 'readFile').mockImplementationOnce((async (p: string) => {
      const text = await read(p, 'utf8')
      await fs.unlink(file)
      emit('unlink', 'A.md')
      return text
    }) as never)
  })
  await invoke(IPC.trashEntry, 'A.md')
  expect(await invoke(IPC.pageIcons)).toEqual({ 'A.md': 'B' })
  expect(await flush()).toEqual({})
  expect(build).toHaveBeenCalledTimes(2)
})

it('a failed type probe cannot turn a committed trash or restore into a failure', async () => {
  const { IPC, VaultManager, build, emit, flush } = await structure()
  vi.spyOn(VaultManager.prototype, 'statEntry').mockRejectedValue(Error('unreadable'))
  await invoke(IPC.trashEntry, 'A.md')
  emit('unlink', 'A.md')
  await flush()
  const [item] = await invoke(IPC.listTrash)
  expect(await invoke(IPC.restoreTrash, item.name)).toBe('A.md')
  expect(build).toHaveBeenCalledTimes(3)
})

it.each(['echo', 'mixed', 'failed'] as const)('waits for the trash scan before notifying windows (%s)', async mode => {
  const { IPC, VaultManager, build, emit, flush, icons } = await structure()
  await fs.writeFile(path.join(local, 'A.md'), note('A'))
  await invoke(IPC.reindex)
  build.mockClear()
  const started = gate(), release = gate()
  const list = VaultManager.prototype.listPages
  vi.spyOn(VaultManager.prototype, 'listPages').mockImplementationOnce(async function (this: InstanceType<typeof VaultManager>, ...args) {
    const pages = await list.apply(this, args)
    started.open()
    await release.wait
    if (mode === 'failed') throw Error('unreadable')
    return pages
  })
  const trash = invoke(IPC.trashEntry, 'A.md')
  await started.wait
  try {
    emit('unlink', 'A.md')
    if (mode === 'mixed') {
      await fs.writeFile(path.join(local, 'Other.md'), note('B'))
      emit('add', 'Other.md')
    }
    await vi.advanceTimersByTimeAsync(300)
    expect(icons).toHaveLength(0)
  } finally {
    release.open()
    await trash
  }
  expect(await flush()).toEqual(mode === 'mixed' ? { 'Other.md': 'B' } : {})
  expect(build).toHaveBeenCalledTimes(mode === 'echo' ? 1 : 2)
})

it.each(['readFile', 'readdir'] as const)('keeps shared references and rechecks an incomplete %s scan', async method => {
  const { IPC, build, emit, flush } = await structure()
  await fs.mkdir(path.join(local, 'Notes'))
  const shared = '![](image.png)'
  await fs.writeFile(path.join(local, 'A.md'), shared)
  await fs.writeFile(path.join(local, 'image.png'), 'image')
  await fs.writeFile(path.join(local, 'Notes', 'B.md'), '![](../image.png)')
  await fs.writeFile(path.join(local, 'C.md'), 'C')
  await invoke(IPC.reindex)
  expect(await invoke(IPC.exclusiveAssets, 'A.md')).toEqual([])
  build.mockClear()
  const target = path.join(local, method === 'readFile' ? 'Notes/B.md' : 'Notes')
  const original = fs[method]
  let failed = false
  vi.spyOn(fs, method).mockImplementation((async (...args: unknown[]) => {
    if (!failed && args[0] === target) {
      failed = true
      emit('unlink', 'C.md')
      throw Object.assign(Error('unreadable'), { code: 'EIO' })
    }
    return Reflect.apply(original, fs, args)
  }) as never)
  await invoke(IPC.trashEntry, 'C.md')
  expect(failed).toBe(true)
  await expect(invoke(IPC.exclusiveAssets, 'A.md')).rejects.toThrow('vault-index-incomplete')
  await flush()
  expect(build).toHaveBeenCalledTimes(2)
  expect(await invoke(IPC.exclusiveAssets, 'A.md')).toEqual([])
})

it('drops the previous watcher’s queued and late events when mounting another vault', async () => {
  const { IPC, build, emit, icons } = await structure()
  emit('add', 'Old.md')
  await invoke(IPC.createVault, 'Work')
  await invoke(IPC.pageIcons)
  expect(icons).toHaveLength(0)
  build.mockClear()
  emit('unlink', 'Old.md')
  await vi.advanceTimersByTimeAsync(300)
  expect(build).not.toHaveBeenCalled()
  expect(icons).toHaveLength(0)
})

it.each(['loadPage', 'reconcilePage'] as const)('a late %s after move must not recreate an empty note at the old path', async (method) => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const page = await invoke(IPC.loadPage, 'A.md')
  expect(await invoke(IPC.movePage, 'A.md', 'Dest')).toBe('Dest/A.md')
  await expect(invoke(IPC[method], 'A.md', page.manifest, {})).rejects.toThrow()
  expect(await fs.readdir(local)).toEqual(['Dest'])
  expect(await fs.readFile(path.join(local, 'Dest/A.md'), 'utf8')).toBe('# A\n\nOriginal content\n')
})

it('explicit newPage still creates a note and existing empty notes still load', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await invoke(IPC.newPage, 'New.md')
  expect((await invoke(IPC.loadPage, 'New.md')).manifest).toBeTruthy()
  await fs.writeFile(path.join(local, 'Empty.md'), '')
  expect((await invoke(IPC.loadPage, 'Empty.md')).manifest).toBeTruthy()
  expect(await fs.readFile(path.join(local, 'Empty.md'), 'utf8')).toBe('')
})

// 跨接缝的物理回滚(Codex 0.4 评审 P2):Extend 的写钩子(条目移动的配置 / 云端移动日志)抛错时,宿主 VaultManager 要把已挪走的文件放回原路径。
// 引擎那半的配置 / scope 回滚在 Extend 的 amadeusCloud.entrymove.test;这里用一个只会抛错的假工厂钉宿主这半。
it('a cloud move hook that throws makes movePage reject and the file is put back where it was', async () => {
  await stop?.()
  env.handlers.clear()
  const { registerIpc } = await import('./ipc')
  const { IPC } = await import('@amadeus-shared/ipc')
  const runtime = registerIpc(() => true, () => null, (deps) => {
    deps.setMutationHooks(() => {}, async () => { throw Object.assign(new Error('ENOSPC journal'), { code: 'ENOSPC' }) }, () => undefined)
    return { start() {}, stopAllSync: async () => {}, restartAllSync: async () => {} }
  })
  stop = runtime.stopSync
  await invoke(IPC.restoreVault)
  await expect(invoke(IPC.movePage, 'A.md', 'Dest')).rejects.toThrow('ENOSPC')
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe('# A\n\nOriginal content\n')
  await expect(fs.access(path.join(local, 'Dest', 'A.md'))).rejects.toThrow()
})

it('a failed last-page preference write must not report a committed move as failed', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await fs.mkdir(path.join(local, '.assets'))
  await fs.writeFile(path.join(local, '.assets', 'a.png'), 'fixture')
  await fs.writeFile(path.join(local, 'A.md'), '# A\n\n![pic](.assets/a.png)\n')
  const rename = fs.rename.bind(fs)
  const blocked = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('amadeus-config.json')) throw Object.assign(new Error('EBUSY last-page preference'), { code: 'EBUSY' })
    return rename(from, to)
  })
  try {
    await expect(invoke(IPC.movePage, 'A.md', 'Dest')).resolves.toBe('Dest/A.md')
    await expect(fs.access(path.join(local, 'A.md'))).rejects.toThrow()
    expect(await fs.readFile(path.join(local, 'Dest/A.md'), 'utf8')).toBe('# A\n\n![pic](../.assets/a.png)\n')
  } finally { blocked.mockRestore() }
})

async function entry(source: string, dest = '', mode: 'copy' | 'cut' = 'copy', skip = false) {
  const { IPC } = await import('@amadeus-shared/ipc')
  const { stamp } = await invoke(IPC.transferEntry, { root: local, source, mode: 'inspect' })
  return invoke(IPC.transferEntry, { root: local, source, dest, stamp, mode, skip })
}

it('copies paired notes exclusively, preserves binary children and rebases only the new note', async () => {
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.writeFile(path.join(local, 'A.fd/img.png'), new Uint8Array([0, 255]))
  await fs.writeFile(path.join(local, 'A.md'), '![pic](A.fd/img.png)')
  await expect(entry('A.md', '', 'copy', true)).rejects.toThrow('Name conflict')
  const r = await entry('A.md')
  expect(r.paths).toEqual([['A.md', 'A (2).md'], ['A.fd', 'A (2).fd']])
  expect(await fs.readFile(path.join(local, 'A (2).fd/img.png'))).toEqual(Buffer.from([0, 255]))
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe('![pic](A.fd/img.png)')
  expect(decodeURI(await fs.readFile(path.join(local, 'A (2).md'), 'utf8'))).toContain('A (2).fd/img.png')
})

it('moves paired notes to a fresh name and updates referring notes', async () => {
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.mkdir(path.join(local, 'B/A.fd'), { recursive: true })
  await fs.writeFile(path.join(local, 'ref.md'), '[[/A]]')
  const result = await entry('A.md', 'B', 'cut')
  expect(result.paths).toEqual([['A.md', 'B/A (2).md'], ['A.fd', 'B/A (2).fd']])
  expect(result.warning).toBeUndefined()
  expect(decodeURI(await fs.readFile(path.join(local, 'ref.md'), 'utf8'))).toContain('B/A (2)')
})

it('refuses stale source, switched vault, symlinks, hidden roots and recursive moves', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const req = { root: local, source: 'A.md', mode: 'inspect' }
  const { stamp } = await invoke(IPC.transferEntry, req)
  await fs.rename(path.join(local, 'A.md'), path.join(local, 'B.md'))
  await fs.writeFile(path.join(local, 'A.md'), 'different')
  await expect(invoke(IPC.transferEntry, { ...req, stamp, mode: 'copy' })).rejects.toThrow()
  await expect(invoke(IPC.transferEntry, { ...req, root: env.root })).rejects.toThrow()
  await fs.mkdir(path.join(local, 'd/e'), { recursive: true })
  await fs.symlink(env.root, path.join(local, 'link'), 'junction')
  for (const p of ['link', '../notes', '.trash']) await expect(entry('A.md', p)).rejects.toThrow()
  await expect(entry('d', 'd/e', 'cut')).rejects.toThrow()
})

it('rolls back a paired cut when the child move fails', async () => {
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.mkdir(path.join(local, 'B'))
  const rename = fs.rename.bind(fs)
  const fail = vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
    if (String(b).endsWith('.fd')) throw Error('denied')
    return rename(a, b)
  })
  try {
    await expect(entry('A.md', 'B', 'cut')).rejects.toThrow('denied')
    expect(await fs.readdir(path.join(local, 'B'))).toEqual([])
    expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toContain('Original')
  } finally { fail.mockRestore() }
})

it('recovers a split note after interrupted rollback on restart', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.mkdir(path.join(local, 'B'))
  const rename = fs.rename.bind(fs)
  const fail = vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
    if (String(b).endsWith('.fd') || String(b) === path.join(local, 'A.md')) throw Error('locked')
    return rename(a, b)
  })
  try { expect((await entry('A.md', 'B', 'cut')).warning).toBe('rollback') }
  finally { fail.mockRestore() }
  await stop?.()
  env.handlers.clear()
  const { registerIpc } = await import('./ipc')
  stop = registerIpc(() => true, () => null).stopSync
  await invoke(IPC.restoreVault)
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toContain('Original')
  expect(await fs.readdir(path.join(local, 'B'))).toEqual([])
})

it('does not remove a replacement while unwinding a failed copy', async () => {
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.writeFile(path.join(local, 'A.fd/child.md'), 'child')
  const replacement = path.join(local, 'A (2).md')
  const link = fs.link.bind(fs)
  const fail = vi.spyOn(fs, 'link').mockImplementation(async (a, b) => {
    if (String(b).endsWith('/child.md') || String(b).endsWith('\\child.md')) {
      await fs.unlink(replacement)
      await fs.writeFile(replacement, 'external')
      throw Error('locked')
    }
    return link(a, b)
  })
  try { await expect(entry('A.md')).rejects.toThrow('Incomplete copy cleanup') }
  finally { fail.mockRestore() }
  expect(await fs.readFile(replacement, 'utf8')).toBe('external')
})

it('does not hand the editor a rolled-back destination if journal removal fails', async () => {
  await fs.mkdir(path.join(local, 'A.fd'))
  await fs.mkdir(path.join(local, 'B'))
  const rename = fs.rename.bind(fs), unlink = fs.unlink.bind(fs)
  const failMove = vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
    if (String(b).endsWith('.fd')) throw Error('locked')
    return rename(a, b)
  })
  const failCleanup = vi.spyOn(fs, 'unlink').mockImplementation(async a => {
    if (String(a).includes('pending-note-moves')) throw Error('busy')
    return unlink(a)
  })
  try { await expect(entry('A.md', 'B', 'cut')).rejects.toThrow('locked') }
  finally { failMove.mockRestore(); failCleanup.mockRestore() }
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toContain('Original')
  expect(await fs.readdir(path.join(local, 'B'))).toEqual([])
})
