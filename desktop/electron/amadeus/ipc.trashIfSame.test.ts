/**
 * 内容拓展退订用的「还是那个摘要才进回收站」(trash:putIfSame,C7)。真 registerIpc(electron 打桩,照 ipc.unitEvents.test),
 * 经 vaultFace.call 调(主进程就是这么调的):
 *  - 摘要对得上 → 进这个智库的回收站(能恢复),各窗口收到 structureChange;
 *  - 摘要对不上 / 不是普通文件 / 路上有链接 → 不动;
 *  - 核对和挪走在同一把路径写锁里:先排上的保存写完,核对看到的是保存后的内容(改过 → 不挪)。
 */
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => {
  const sent: Array<{ win: number; channel: string; payload: unknown }> = []
  const win = (id: number) => ({ isDestroyed: () => false, webContents: { id, send: (channel: string, payload: unknown) => sent.push({ win: id, channel, payload }) } })
  return { root: '', handlers: new Map<string, (...args: any[]) => any>(), sent, wins: [win(1), win(2)] }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => env.wins }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ sender: env.wins[0].webContents }, ...args)
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
let runtime: Awaited<ReturnType<typeof import('./ipc')['registerIpc']>>
let IPC: typeof import('@amadeus-shared/ipc')['IPC']
let local: string
const DIR = 'Plugins/market-x'
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-trash-if-same-'))
  env.handlers.clear()
  env.sent.length = 0
  local = path.join(env.root, 'notes')
  await fs.mkdir(path.join(local, DIR, 'N3'), { recursive: true })
  await fs.writeFile(path.join(local, DIR, 'a.deck.md'), 'deck a')
  await fs.writeFile(path.join(local, DIR, 'N3', 'b.deck.md'), 'deck b')
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
  const { registerIpc } = await import('./ipc')
  IPC = (await import('@amadeus-shared/ipc')).IPC
  runtime = registerIpc(() => true, () => null)
  await invoke(IPC.restoreVault)
  await invoke(IPC.pageIcons) // The mount notification cannot stand in for a trash event.
  env.sent.length = 0
})
afterEach(async () => { await runtime?.stopSync(); vi.restoreAllMocks(); await fs.rm(env.root, { recursive: true, force: true }) })
const exists = (rel: string) => fs.lstat(path.join(local, rel)).then(() => true, () => false)
const trashList = async () => (await invoke(IPC.listTrash)) as Array<{ original: string }>

it('same digest → into this vault\'s trash (restorable); another digest → stays; windows hear structureChange', async () => {
  const moved = await runtime.vaultFace.call(IPC.trashIfSame, [[{ rel: `${DIR}/a.deck.md`, sha256: sha('deck a') }, { rel: `${DIR}/N3/b.deck.md`, sha256: sha('something else') }]], 'host:market-content')
  expect(moved).toEqual([true, false])
  expect(await exists(`${DIR}/a.deck.md`)).toBe(false)
  expect(await exists(`${DIR}/N3/b.deck.md`)).toBe(true)
  expect((await trashList()).map((x) => x.original)).toEqual([`${DIR}/a.deck.md`])
  expect(env.sent.some((x) => x.channel === IPC.structureChange)).toBe(true)
})

it('not a plain file, a link on the way, a bad request → not moved', async () => {
  const outside = path.join(env.root, 'outside')
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(path.join(outside, 'x.md'), 'deck a')
  await fs.symlink(outside, path.join(local, DIR, 'linked'), 'dir')
  await fs.symlink(path.join(outside, 'x.md'), path.join(local, DIR, 'file-link.md'))
  const moved = await runtime.vaultFace.call(IPC.trashIfSame, [[
    { rel: `${DIR}/linked/x.md`, sha256: sha('deck a') },
    { rel: `${DIR}/file-link.md`, sha256: sha('deck a') },
    { rel: `${DIR}/N3`, sha256: sha('deck b') },
    { rel: `${DIR}/a.deck.md`, sha256: 'not-a-digest' },
    { rel: '../outside/x.md', sha256: sha('deck a') },
  ]], 'host:market-content')
  expect(moved).toEqual([false, false, false, false, false])
  expect(await fs.readFile(path.join(outside, 'x.md'), 'utf8')).toBe('deck a')
  expect(await trashList()).toEqual([])
})

it('a save queued first on the same file finishes before the check: the edited file is not moved', async () => {
  const saving = invoke(IPC.writeTextFile, `${DIR}/a.deck.md`, 'deck a\nreview progress')
  const moved = await runtime.vaultFace.call(IPC.trashIfSame, [[{ rel: `${DIR}/a.deck.md`, sha256: sha('deck a') }]], 'host:market-content')
  await saving
  expect(moved).toEqual([false])
  expect(await fs.readFile(path.join(local, DIR, 'a.deck.md'), 'utf8')).toBe('deck a\nreview progress')
})

it('the trash cannot be written (its record unreadable): an error, never "changed, kept" (the caller keeps its install record)', async () => {
  await fs.mkdir(path.join(local, '.trash'), { recursive: true })
  await fs.writeFile(path.join(local, '.trash', '.meta.json'), '{ not json')
  await expect(runtime.vaultFace.call(IPC.trashIfSame, [[{ rel: `${DIR}/a.deck.md`, sha256: sha('deck a') }]], 'host:market-content')).rejects.toThrow(/could not be moved/)
  expect(await exists(`${DIR}/a.deck.md`)).toBe(true)
})

it('the open vault is not the one the check ran in by the time the move runs → not moved, an error', async () => {
  const vm = runtime.vaultFace as unknown as { call: (...a: unknown[]) => Promise<unknown> }
  const { VaultManager } = await import('./fs/vaultManager')
  const real = VaultManager.prototype.trashEntry
  // the root changes between the digest check and the move (a restore of another vault in between)
  const spy = vi.spyOn(VaultManager.prototype, 'trashEntry').mockImplementation(function (this: InstanceType<typeof VaultManager>, rel: string, expected?: string) {
    return real.call(this, rel, expected === undefined ? undefined : `${expected}-other`)
  })
  await expect(vm.call(IPC.trashIfSame, [[{ rel: `${DIR}/a.deck.md`, sha256: sha('deck a') }]], 'host:market-content')).rejects.toThrow(/could not be moved/)
  expect(spy).toHaveBeenCalled()
  expect(await exists(`${DIR}/a.deck.md`)).toBe(true)
  expect(await trashList()).toEqual([])
})
