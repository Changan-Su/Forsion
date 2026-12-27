import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({ root: '', handlers: new Map<string, (...args: any[]) => any>() }))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: { id: 1 } }, ...args)
let stop: (() => Promise<void>) | undefined
let local: string
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-move-'))
  env.handlers.clear()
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
})
afterEach(async () => { await stop?.(); await fs.rm(env.root, { recursive: true, force: true }) })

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
