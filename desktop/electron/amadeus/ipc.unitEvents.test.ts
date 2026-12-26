/**
 * Unit 远程写 ↔ 本机回灌的**通道映射**(评审 G1-04)。真 registerIpc(electron 打桩,照 ipc.move.test),
 * 量两个派发口实际发出去的事件名:
 *  - RPC 起源(另一台设备经 /vault/rpc 写,vaultFace.call)→ 本机每个窗口;
 *  - 渲染层起源(本机编辑器写,ipcMain handle)→ Unit 设备页的 SSE(vaultFace.onEvent)。
 * v4 笔记只走 `writeTextFile` 落盘,而 UnifiedPage 只听 externalChange(onExternalChange)——
 * 映射成 fileChange 就只进插件 watchFile,开着的编辑器永不回灌,下一击键把远端改动整篇盖掉。
 * 非笔记文件(按 isPagePath:插件片段 .js、画板、插件自定义 `.md` 文件类型)保持 fileChange,进插件 watchFile。
 * (与 watcher 的分流不同:watcher 对一切 .md 都发 externalChange、只有非 .md 发 fileChange。)
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PathGoneEvent } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => {
  const sent: Array<{ win: number; channel: string; payload: unknown }> = []
  const win = (id: number) => ({ isDestroyed: () => false, webContents: { id, mainFrame: {}, send: (channel: string, payload: unknown) => sent.push({ win: id, channel, payload }) } })
  return { root: '', handlers: new Map<string, (...args: any[]) => any>(), sent, wins: [win(1), win(2)] }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.root, once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => env.wins }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
  tanguDataDir: () => path.join(env.root, 'data'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))

// 渲染层 invoke 的 sender 是窗口 1 的 webContents(D 包的 notifyPeers 按对象身份排除发起窗口)。
const fromWindow = (sender: typeof env.wins[number]['webContents']) => ({ sender, senderFrame: sender.mainFrame })
const invoke = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!(fromWindow(env.wins[0].webContents), ...args)
let runtime: Awaited<ReturnType<typeof import('./ipc')['registerIpc']>>
let remote: Array<{ channel: string; payload: unknown; origin: string | null }>
let local: string
beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-unit-events-'))
  env.handlers.clear()
  env.sent.length = 0
  local = path.join(env.root, 'notes')
  await fs.mkdir(path.join(local, 'Snippets'), { recursive: true })
  await fs.writeFile(path.join(local, 'A.md'), '# A\n\nbase\n')
  const { writeConfig } = await import('./settings')
  await writeConfig({ localVault: local, lastVault: local })
  // 插件声明的自定义文件类型(`.mindmap.md` 这类):不是笔记,listPages 排除,事件也不该当页面发。
  const { VaultManager } = await import('./fs/vaultManager')
  const orig = VaultManager.prototype.setPluginFileExtensions
  vi.spyOn(VaultManager.prototype, 'setPluginFileExtensions').mockImplementation(function (this: InstanceType<typeof VaultManager>, exts: string[]) {
    orig.call(this, [...exts, '.mindmap.md'])
  })
  const { registerIpc } = await import('./ipc')
  const { IPC } = await import('@amadeus-shared/ipc')
  runtime = registerIpc(e => env.wins.some(w => Object.is(w.webContents, e.sender) && e.senderFrame === w.webContents.mainFrame), () => null)
  await invoke(IPC.restoreVault)
  remote = []
  runtime.vaultFace.onEvent((channel, payload, origin) => { remote.push({ channel, payload, origin }) })
  env.sent.length = 0
})
afterEach(async () => { await runtime?.stopSync(); vi.restoreAllMocks(); await fs.rm(env.root, { recursive: true, force: true }) })

it('refuses embedded vault writes before changing files or notifying peers, and accepts both windows', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const main = env.wins[0].webContents
  const write = env.handlers.get(IPC.writeTextFile)!
  const guest = { ...main, id: 3, getType: () => 'webview', mainFrame: {} }
  for (const event of [fromWindow(guest), { sender: main, senderFrame: {} }]) {
    await expect(write(event, 'A.md', 'changed')).rejects.toThrow('forbidden')
  }
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe('# A\n\nbase\n')
  expect(remote).toEqual([])
  expect(env.sent).toEqual([])
  for (const w of env.wins) {
    const text = 'window ' + w.webContents.id
    await write(fromWindow(w.webContents), 'A.md', text)
    expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe(text)
  }
})

it('checks the local vault registry separately from remote dispatch', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const frame = { sender: env.wins[0].webContents, senderFrame: {} }
  for (const ch of [IPC.listVaults, IPC.listVaultsForMenu, IPC.pluginVaults, IPC.forgetVault, IPC.revealVault]) {
    await expect(env.handlers.get(ch)!(frame), ch).rejects.toThrow('forbidden')
    await expect(runtime.vaultFace.call(ch, [], 'peer'), ch).rejects.toThrow('unknown vault channel')
  }
  await expect(invoke(IPC.listVaults)).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ root: local })]))
})

it('keeps pending database edits in the other window when a path notification is refused', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const { emptyDb } = await import('@amadeus-shared/db/schema')
  const file = 'Notes.db'
  await invoke(IPC.dbWrite, file, emptyDb('Notes'))
  const [source, peer] = env.wins.map(w => w.webContents)
  const change = { from: file, kind: 'file', to: null, root: local } as const
  const peerCall = (channel: string) => (...args: unknown[]) => env.handlers.get(channel)!(fromWindow(peer), ...args)
  vi.doMock('@/amadeus/api', () => ({
    amadeus: { readDatabase: peerCall(IPC.dbRead), writeDatabaseCas: peerCall(IPC.dbWriteCas) },
  }))
  vi.doMock('@/amadeus/store/pageStore', () => ({
    usePageStore: { subscribe: vi.fn(), getState: () => ({ vaultRoot: local }) },
    onNotePathGone: (listener: (from: string, kind: string, to: string | null) => void) => {
      const send = peer.send
      vi.spyOn(peer, 'send').mockImplementation((channel, payload) => {
        if (channel === IPC.pathGone) {
          const event = payload as typeof change
          listener(event.from, event.kind, event.to)
        }
        return send(channel, payload)
      })
    },
  }))
  try {
    const { useDbStore, dbBusy } = await import('@/amadeus/store/dbStore')
    const db = useDbStore.getState()
    await db.load(file, file)
    db.mutate(file, data => ({ ...data, name: 'Work' }))
    expect(dbBusy(file)).toBe(true)
    env.sent.length = 0
    remote.length = 0
    const notify = env.handlers.get(IPC.pathGone)!
    for (const event of [{ sender: source, senderFrame: {} }, { sender: source, senderFrame: null }, { sender: { id: 3 } }]) {
      await notify(event, change)
    }
    await expect(runtime.vaultFace.call(IPC.pathGone, [change], 'peer')).rejects.toThrow('unknown vault channel')
    expect(env.sent).toEqual([])
    expect(remote).toEqual([])
    await db.flushAll(true)
    expect(await invoke(IPC.dbRead, file, file)).toMatchObject({ status: 'ok', data: { name: 'Work' } })
    env.sent.length = 0
    await invoke(IPC.pathGone, change)
    expect(env.sent).toEqual([{ win: peer.id, channel: IPC.pathGone, payload: change }])
    expect(useDbStore.getState().entries[file].status).toBe('missing')
  } finally {
    vi.doUnmock('@/amadeus/api')
    vi.doUnmock('@/amadeus/store/pageStore')
  }
})

describe('local database edits across navigation', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function openTable(peerRoot: string) {
    const { IPC } = await import('@amadeus-shared/ipc')
    const { emptyDb } = await import('@amadeus-shared/db/schema')
    const [source, peer] = env.wins.map(w => w.webContents)
    const file = 'Notes.db'
    await invoke(IPC.dbWrite, file, emptyDb('Notes'))
    const original = await invoke(IPC.dbRead, file, file)
    const call = (channel: string) => (...args: unknown[]) => env.handlers.get(channel)!(fromWindow(peer), ...args)
    const send = peer.send
    const amadeus = {
      readDatabase: peerRoot === local ? call(IPC.dbRead) : async () => original,
      writeDatabaseCas: vi.fn(call(IPC.dbWriteCas)),
      broadcastPathGone: vi.fn(),
      onPathGone: (receive: (event: PathGoneEvent) => void) => {
        vi.spyOn(peer, 'send').mockImplementation((channel, payload) => {
          if (channel === IPC.pathGone) receive(payload as PathGoneEvent)
          return send(channel, payload)
        })
      },
    }
    vi.stubGlobal('window', { amadeus, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const { pageStoreFor, MAIN_SCOPE } = await import('@/amadeus/store/pageStore')
    pageStoreFor(MAIN_SCOPE).setState({ vaultRoot: peerRoot })
    const { useDbStore, dbBusy } = await import('@/amadeus/store/dbStore')
    const db = useDbStore.getState()
    await db.load(file, file)
    vi.useFakeTimers()
    db.mutate(file, data => ({ ...data, rows: [...data.rows, { id: 'pending', cells: {} }] }))
    expect(dbBusy(file)).toBe(true)
    env.sent.length = 0
    remote.length = 0
    return { IPC, file, source, peer, amadeus, db, dbBusy, entry: () => useDbStore.getState().entries[file] }
  }

  it('delivers the committed rename once even if the initiating frame is replaced, and saves both batches to the new file', async () => {
    const { IPC, file, source, peer, amadeus, db, entry } = await openTable(local)
    const renamed = invoke(IPC.renameDbFile, './' + file, 'Work')
    source.mainFrame = {}
    await expect(renamed).resolves.toEqual({ newPath: 'Work.db', rewrittenPages: [] })
    expect(env.sent.filter(s => s.channel === IPC.pathGone)).toEqual([{
      win: peer.id, channel: IPC.pathGone, payload: { root: local, from: file, to: 'Work.db', kind: 'file' },
    }])
    expect(remote.some(s => s.channel === IPC.pathGone)).toBe(false)
    expect(amadeus.broadcastPathGone).not.toHaveBeenCalled()
    expect(entry().path).toBe('Work.db')
    await db.flushAll(true)
    const read = async () => JSON.parse(await fs.readFile(path.join(local, 'Work.db'), 'utf8'))
    expect(await read()).toMatchObject({ name: 'Work', rows: [expect.anything(), { id: 'pending' }] })
    db.mutate('Work.db', data => ({ ...data, rows: [...data.rows, { id: 'later', cells: {} }] }))
    await db.flushAll(true)
    expect(await read()).toMatchObject({ name: 'Work', rows: [expect.anything(), { id: 'pending' }, { id: 'later' }] })
    expect(amadeus.writeDatabaseCas.mock.calls.every(([p]) => p === 'Work.db')).toBe(true)
    await expect(fs.stat(path.join(local, file))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['collision', 'unchanged path', 'different vault'])('keeps the peer path and pending edit (%s)', async reason => {
    const other = reason === 'different vault'
    const { IPC, file, dbBusy, entry, amadeus } = await openTable(other ? path.join(env.root, 'Other') : local)
    if (reason === 'collision') {
      await fs.copyFile(path.join(local, file), path.join(local, 'Work.db'))
      await expect(invoke(IPC.renameDbFile, file, 'Work')).rejects.toThrow()
    } else {
      await expect(invoke(IPC.renameDbFile, file, other ? 'Work' : 'Notes')).resolves.toMatchObject({ newPath: other ? 'Work.db' : file })
    }
    expect(env.sent.filter(s => s.channel === IPC.pathGone)).toHaveLength(other ? 1 : 0)
    expect(entry()).toMatchObject({ path: file, data: { rows: [expect.anything(), { id: 'pending' }] } })
    expect(dbBusy(file)).toBe(true)
    expect(amadeus.writeDatabaseCas).not.toHaveBeenCalled()
  })

  it('keeps remote renames on the structure change channel', async () => {
    const { IPC } = await import('@amadeus-shared/ipc')
    const { emptyDb } = await import('@amadeus-shared/db/schema')
    await invoke(IPC.dbWrite, 'Notes.db', emptyDb('Notes'))
    env.sent.length = 0
    remote.length = 0
    await runtime.vaultFace.call(IPC.renameDbFile, ['Notes.db', 'Work'], 'peer')
    expect(env.sent.map(s => s.channel)).toEqual([IPC.structureChange, IPC.structureChange])
    expect(remote).toEqual([{ channel: IPC.structureChange, payload: undefined, origin: 'peer' }])
  })

  it('rejects embedded, missing and replaced frames before rename, CAS or path relay, and finishes an admitted CAS', async () => {
    const { IPC } = await import('@amadeus-shared/ipc')
    const { emptyDb } = await import('@amadeus-shared/db/schema')
    const file = 'Notes.db'
    await invoke(IPC.dbWrite, file, emptyDb('Notes'))
    const { version } = await invoke(IPC.dbRead, file, file)
    const data = emptyDb('Saved')
    const [source, peer] = env.wins.map(w => w.webContents)
    const guest = { ...source, id: 3, mainFrame: {}, getType: () => 'webview' }
    const change = { root: local, from: file, to: 'Work.db', kind: 'file' }
    const stale = fromWindow(source)
    source.mainFrame = {}
    env.sent.length = 0
    remote.length = 0
    for (const event of [fromWindow(guest), { sender: source, senderFrame: {} }, { sender: source, senderFrame: null }, stale]) {
      await expect(env.handlers.get(IPC.renameDbFile)!(event, file, 'Work')).rejects.toThrow('forbidden')
      await expect(env.handlers.get(IPC.dbWriteCas)!(event, file, data, version)).rejects.toThrow('forbidden')
      await env.handlers.get(IPC.pathGone)!(event, change)
    }
    expect(env.sent).toEqual([])
    expect(remote).toEqual([])
    expect(await invoke(IPC.dbRead, file, file)).toMatchObject({ version, data: { name: 'Notes' } })
    await expect(fs.stat(path.join(local, change.to))).rejects.toMatchObject({ code: 'ENOENT' })
    const saving = invoke(IPC.dbWriteCas, file, data, version)
    source.mainFrame = {}
    await expect(saving).resolves.toMatchObject({ ok: true })
    expect(await invoke(IPC.dbRead, file, file)).toMatchObject({ data: { name: 'Saved' } })
    await invoke(IPC.pathGone, change)
    expect(env.sent).toEqual([{ win: peer.id, channel: IPC.pathGone, payload: change }])
  })
})

it('另一台设备经 Unit RPC 写 v4 笔记 → 本机每个窗口收到 externalChange(开着的编辑器回灌),不是只进插件 watchFile 的 fileChange', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await runtime.vaultFace.call(IPC.writeTextFile, ['A.md', '# A\n\nfrom phone\n'], 'phone-1')
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe('# A\n\nfrom phone\n')
  const toWindows = env.sent.filter((s) => s.payload === 'A.md')
  expect(toWindows.map((s) => `${s.win}:${s.channel}`).sort()).toEqual([`1:${IPC.externalChange}`, `2:${IPC.externalChange}`])
  // 其余 Unit 设备页同样按外部改动回灌;写入者自己按 origin 丢回声。
  expect(remote).toEqual([{ channel: IPC.externalChange, payload: 'A.md', origin: 'phone-1' }])
})

it('反方向:本机编辑器写 v4 笔记 → Unit 设备页 SSE 收到 externalChange(origin=host),远端开着的编辑器回灌', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await invoke(IPC.writeTextFile, 'A.md', '# A\n\nfrom desktop\n')
  expect(remote).toEqual([{ channel: IPC.externalChange, payload: 'A.md', origin: 'host' }])
  // 本机:发起窗口不回发,其余窗口由 D 包的 notifyPeers 回灌(G1-01),这里只核它没被改坏。
  expect(env.sent.map((s) => `${s.win}:${s.channel}:${String(s.payload)}`)).toEqual([`2:${IPC.externalChange}:A.md`])
})

it.each([
  ['Snippets/latex.js', 'export default []\n'],
  ['Boards/plan.excalidraw.md', '---\nexcalidraw-plugin: parsed\n---\n'],
  ['Maps/idea.mindmap.md', '# idea\n'],
])('非笔记文件 %s:两个方向都保持 fileChange(插件 watchFile 的既有契约)', async (file, text) => {
  const { IPC } = await import('@amadeus-shared/ipc')
  await fs.mkdir(path.join(local, path.dirname(file)), { recursive: true })
  await runtime.vaultFace.call(IPC.writeTextFile, [file, text], 'phone-1')
  expect(env.sent.map((s) => `${s.win}:${s.channel}:${String(s.payload)}`).sort()).toEqual([`1:${IPC.fileChange}:${file}`, `2:${IPC.fileChange}:${file}`])
  expect(remote).toEqual([{ channel: IPC.fileChange, payload: file, origin: 'phone-1' }])
  remote.length = 0
  env.sent.length = 0
  await invoke(IPC.writeTextFile, file, `${text}\n`)
  expect(remote).toEqual([{ channel: IPC.fileChange, payload: file, origin: 'host' }])
  expect(env.sent).toEqual([])
})

// 收口 N-9:带 base 的 writeTextFile 与 dbWriteCas 是比对交换写 —— 被拒(`{ ok:false }`)= 什么都没写,不许叫别的
// 编辑器 / 设备回灌(同 unit/localVault 的派发口)。两个派发口都量:RPC 起源(vaultFace.call)与渲染层起源(ipcMain handle)。
it('CAS 被拒(过期 base 的 writeTextFile / 过期版本的 dbWriteCas)= 没写:两个派发口都不发回灌事件', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  expect(await runtime.vaultFace.call(IPC.writeTextFile, ['A.md', '# A\n\nstale phone\n', { base: 'stale-fingerprint' }], 'phone-1')).toMatchObject({ ok: false, current: '# A\n\nbase\n' })
  expect(await invoke(IPC.writeTextFile, 'A.md', '# A\n\nstale desktop\n', { base: 'stale-fingerprint' })).toMatchObject({ ok: false, current: '# A\n\nbase\n' })
  expect(await fs.readFile(path.join(local, 'A.md'), 'utf8')).toBe('# A\n\nbase\n')
  expect(remote).toEqual([])
  expect(env.sent).toEqual([])

  const { emptyDb } = await import('@amadeus-shared/db/schema')
  await invoke(IPC.dbWrite, 'T.db', emptyDb('T'))
  const saved = await invoke(IPC.dbRead, '', 'T.db') as { status: string; data: unknown; version: string }
  expect(saved.status).toBe('ok')
  remote.length = 0
  env.sent.length = 0
  expect(await runtime.vaultFace.call(IPC.dbWriteCas, ['T.db', saved.data, 'stale-version'], 'phone-1')).toMatchObject({ ok: false })
  expect(await invoke(IPC.dbWriteCas, 'T.db', saved.data, 'stale-version')).toMatchObject({ ok: false })

  expect(remote).toEqual([])
  expect(env.sent).toEqual([])
  // 对照:版本对得上的 CAS 写照常广播(判据只拦被拒的那种)
  expect(await runtime.vaultFace.call(IPC.dbWriteCas, ['T.db', saved.data, saved.version], 'phone-1')).toMatchObject({ ok: true })
  expect(remote).toEqual([{ channel: IPC.dbChange, payload: 'T.db', origin: 'phone-1' }])
})

it('drawing CAS has one winner for a shared base and notifies peer windows and Unit clients, excluding its origin', async () => {
  const { IPC } = await import('@amadeus-shared/ipc')
  const { textFingerprint } = await import('@amadeus-shared/writeConflict')
  const file = 'board.excalidraw.md'
  await fs.writeFile(path.join(local, file), 'base')
  const outcomes = await Promise.all([
    invoke(IPC.drawingWrite, file, 'desktop', textFingerprint('base')),
    runtime.vaultFace.call(IPC.drawingWrite, [file, 'unit', textFingerprint('base')], 'phone-1'),
  ])
  expect(outcomes.filter(r => r.ok)).toHaveLength(1)
  expect(outcomes.filter(r => !r.ok)).toHaveLength(1)
  const winner = await fs.readFile(path.join(local, file), 'utf8')
  expect(remote).toEqual([{ channel: IPC.externalChange, payload: file, origin: winner === 'desktop' ? 'host' : 'phone-1' }])
  expect(env.sent.map(e => e.win)).toEqual(winner === 'desktop' ? [2] : [1, 2])
  expect(env.sent.every(e => e.channel === IPC.externalChange)).toBe(true)
  remote.length = 0
  env.sent.length = 0
  await fs.unlink(path.join(local, file))
  expect(await invoke(IPC.drawingWrite, file, 'resurrection', textFingerprint(winner))).toEqual({ ok: false, current: null })
  expect(remote).toEqual([])
  expect(env.sent).toEqual([])
})
