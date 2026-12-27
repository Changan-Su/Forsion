/**
 * ctx.net.download 接到宿主上的那一层(下载本身见 ../pluginNetDownload.test.ts):
 *  ① 只认自己窗口的顶层页面;白名单读磁盘上的 manifest;下好之后同步、设备页听得到;
 *  ② 换智库不等下载,停掉它,两边的库都干净;正在「放进库里」的那一步换库要等;
 *  ③ 在线智库、正在封库的窗口、还停在旧库的窗口:不许写;
 *  ④ 页面重新载入 / 关掉 → 停;⑤ 打开智库时清上次留下的临时文件。
 */
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NetHopResponse } from '../pluginNet'

const env = vi.hoisted(() => ({
  root: '', online: null as string | null,
  handlers: new Map<string, (...args: any[]) => any>(),
  respond: (() => { throw new Error('no response set') }) as (o: { patterns: readonly string[]; signal: AbortSignal }) => Promise<NetHopResponse>,
}))
vi.mock('electron', () => ({
  app: { getPath: () => env.root, getVersion: () => '0.0.0', once: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({}) }, dialog: {}, shell: {},
  ipcMain: { handle: (channel: string, fn: (...args: any[]) => any) => env.handlers.set(channel, fn) },
}))
vi.mock('../forsionHome', () => ({
  isDevMode: () => false, forsionHomeDir: () => path.join(env.root, 'app-data'), tanguDataDir: () => path.join(env.root, 'app-data'), defaultWorkspaceDir: () => path.join(env.root, 'workspace'),
}))
vi.mock('../forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('../activityLog', () => ({ logActivity: vi.fn(), logNoteEdit: vi.fn() }))
vi.mock('chokidar', () => ({ default: { watch: () => ({ on: vi.fn().mockReturnThis(), close: async () => {} }) } }))
vi.mock('./activeVault', async (original) => ({ ...(await original<object>()), currentOnlineRoot: () => env.online }))
vi.mock('../pluginNet', async (original) => ({
  ...(await original<object>()),
  followHops: async (o: { patterns: readonly string[]; signal: AbortSignal }) => ({ res: await env.respond(o), url: new URL('https://x.example.com/'), method: 'GET' }),
}))

class Page extends EventEmitter {
  static n = 0
  id = ++Page.n
  mainFrame = {}
  sent: unknown[][] = []
  type = 'window'
  isDestroyed = () => false
  getType = () => this.type
  send = (...a: unknown[]) => { this.sent.push(a) }
}
let page: Page, a = '', b = ''
let IPC: typeof import('@amadeus-shared/ipc')['IPC']
let runtime: ReturnType<typeof import('./ipc')['registerIpc']>
let sealed: unknown = null
const call = (channel: string, from: Page, ...args: unknown[]) => env.handlers.get(channel)!({ sender: from, senderFrame: from.mainFrame }, ...args)
const download = (id: string, rel: string, from = page, plugin = 'my-plugin') => call(IPC.pluginNetDownload, from, id, plugin, 'https://x.example.com/', rel, {})
const reply = (body: AsyncIterable<Uint8Array>): NetHopResponse => ({ status: 200, headers: { 'content-type': 'text/plain' }, body, discard: () => {} })
/** 给一半就停住,等 go。 */
function half() {
  let reach!: () => void, go!: () => void
  const reached = new Promise<void>((r) => { reach = r }), gate = new Promise<void>((r) => { go = r })
  env.respond = async () => reply((async function* () { yield Buffer.from('half'); reach(); await gate })())
  return { reached, go }
}
const names = (dir: string) => fs.readdir(dir).then((n) => n.sort())

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-ipc-download-')))
  env.handlers.clear()
  env.online = null
  sealed = null
  a = path.join(env.root, 'A'); b = path.join(env.root, 'B')
  await fs.mkdir(a); await fs.mkdir(b)
  await fs.writeFile(path.join(env.root, 'amadeus-config.json'), JSON.stringify({ lastVault: a, localVault: a, vaults: [{ root: a }, { root: b }] }))
  const plugin = path.join(env.root, 'app-data', 'plugins', 'my-plugin')
  await fs.mkdir(plugin, { recursive: true })
  await fs.writeFile(path.join(plugin, 'manifest.json'), JSON.stringify({ id: 'my-plugin', name: 'P', version: '1.0.0', apiVersion: 1, network: ['x.example.com'] }))
  await fs.writeFile(path.join(plugin, 'main.js'), '')
  ;({ IPC } = await import('@amadeus-shared/ipc'))
  const { registerIpc } = await import('./ipc')
  runtime = registerIpc(() => true, () => null, null, undefined, undefined, {
    commitGuard: vi.fn(), committed: vi.fn(), localMounted: vi.fn(), waitForLocalMount: () => undefined,
    blocksLocalWrite: (_root: string | null, wc?: unknown) => !!sealed && wc === sealed,
  } as unknown as Parameters<typeof registerIpc>[5])
  page = new Page()
  await call(IPC.restoreVault, page)
})
afterEach(async () => { await fs.rm(env.root, { recursive: true, force: true }) })

it('① saves into the open vault with the manifest allowlist, and tells the device page', async () => {
  let seen: readonly string[] = []
  env.respond = async (o) => { seen = o.patterns; return reply((async function* () { yield Buffer.from('data') })()) }
  const events: unknown[][] = []
  runtime.vaultFace.onEvent((...e) => { events.push(e) })
  expect(await download('1', 'Files/a.txt')).toEqual({ ok: true, path: 'Files/a.txt', bytes: 4, contentType: 'text/plain' })
  expect(seen).toEqual(['x.example.com'])
  expect(await fs.readFile(path.join(a, 'Files/a.txt'), 'utf8')).toBe('data')
  expect(events).toContainEqual([IPC.fileChange, 'Files/a.txt', 'host'])
  expect(page.sent.at(-1)).toEqual([IPC.pluginNetDownloadProgress, { id: '1', bytes: 4, total: null }])
  expect(await download('2', '../b.txt')).toMatchObject({ ok: false, code: 'net_bad_request' })

  const guest = Object.assign(new Page(), { type: 'webview' })
  expect(await download('3', 'x.txt', guest)).toMatchObject({ ok: false })
  expect(await env.handlers.get(IPC.pluginNetDownload)!({ sender: page, senderFrame: {} }, '4', 'my-plugin', 'https://x.example.com/', 'x.txt', {})).toMatchObject({ ok: false })
  // the page navigated away before its call was handled
  expect(await env.handlers.get(IPC.pluginNetDownload)!({ sender: page, senderFrame: null }, '6', 'my-plugin', 'https://x.example.com/', 'x.txt', {})).toMatchObject({ ok: false })
  await expect(runtime.vaultFace.call(IPC.pluginNetDownload, ['5', 'my-plugin', 'https://x.example.com/', 'x.txt', {}], 'remote')).rejects.toThrow('unknown vault channel')
  expect(await names(a)).toEqual(['Files'])
})

it('② switching the vault does not wait for a download, it stops it', async () => {
  const h = half()
  const run = download('1', 'Files/a.txt')
  await h.reached
  expect(await names(a)).toHaveLength(1)
  expect(await call(IPC.switchVault, page, b)).toMatchObject({ root: b })
  expect(await run).toMatchObject({ ok: false, code: 'net_write_failed' })
  expect([await names(a), await names(b)]).toEqual([[], []])
})

it('② a switch waits for the moment the file is put in place', async () => {
  env.respond = async () => reply((async function* () { yield Buffer.from('data') })())
  let linking!: () => void, go!: () => void
  const reached = new Promise<void>((r) => { linking = r }), gate = new Promise<void>((r) => { go = r })
  const mkdir = fs.mkdir
  const spy = vi.spyOn(fs, 'mkdir').mockImplementation((async (p: string, o: object) => { if (String(p) === path.join(a, 'Files')) { linking(); await gate } return mkdir(p, o) }) as never)
  const run = download('1', 'Files/a.txt')
  await reached
  let switched = false
  const change = call(IPC.switchVault, page, b).then(() => { switched = true })
  await new Promise((r) => setTimeout(r, 50))
  expect(switched).toBe(false)
  go()
  expect(await run).toMatchObject({ ok: true })
  await change
  spy.mockRestore()
  expect([await names(a), await names(path.join(a, 'Files')), await names(b)]).toEqual([['Files'], ['a.txt'], []])
})

it('③ refuses while an online vault is open, for a sealed window, and for a window still on the former vault', async () => {
  const none = { ok: false, code: 'net_write_failed' }
  env.respond = async () => { throw new Error('must not connect') }
  env.online = 'cloud://v/l'
  expect(await download('1', 'x')).toMatchObject(none)
  env.online = null
  sealed = page
  expect(await download('2', 'x')).toMatchObject(none)
  sealed = null
  const other = new Page()
  await call(IPC.restoreVault, other)
  await call(IPC.switchVault, other, b)
  expect(await download('3', 'x')).toMatchObject(none)

  const h = half() // 封库发生在下载途中:最后一步放不进去
  const run = download('4', 'x', other)
  await h.reached
  sealed = other
  h.go()
  expect(await run).toMatchObject(none)
  expect([await names(a), await names(b)]).toEqual([[], []])
})

it('④ a page that reloads or closes takes its downloads with it; another page cannot stop them', async () => {
  for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
    const p = new Page()
    await call(IPC.restoreVault, p)
    const h = half()
    const run = download('same-id', 'x', p)
    await h.reached
    await call(IPC.pluginNetDownloadCancel, page, 'same-id')
    expect(await names(a), event).toHaveLength(1)
    p.emit(event)
    expect(await run, event).toMatchObject({ ok: false, aborted: true })
    expect(await names(a), event).toEqual([])
  }
})

it('⑤ opening a vault clears temporary files an earlier run left behind', async () => {
  const left = path.join(b, '.forsion-download.tmp-1-2-3')
  await fs.writeFile(left, 'half')
  await fs.utimes(left, new Date(0), new Date(0))
  await call(IPC.switchVault, page, b)
  await vi.waitFor(async () => expect(await names(b)).toEqual([]))
})
