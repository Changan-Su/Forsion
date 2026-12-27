import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPluginStorage } from '../frontend/src/amadeus/plugins/pluginStorageCtx'
import { IPC, type ExternalPluginSource } from '../shared/amadeus/ipc'
import { attributeCaller, pluginFrames } from '../shared/legacyCaller'
import { HOST_IPC, grantWrites, storageOperations, type GrantWrite, type HostUsageSummary } from '../shared/pluginHostChannels'
import { createHostIdentity } from './pluginHostIdentity'
import { createHostPreload } from './pluginHostPreload'
import { createAddonDataAccess, type AddonDataPatch } from './addonDataAccess'

let home: string
let flush: () => Promise<void> | undefined
const url = 'forsion-host/1/main.js'
const grant = grantWrites.set.channel
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'host-identity-'))
  vi.spyOn(console, 'debug').mockImplementation(() => {})
})
afterEach(async () => {
  await flush?.()
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
})

async function fixture(frames = () => [url], userData = home, probe?: (channel: string, preload: boolean, main: boolean) => void) {
  const identity = createHostIdentity()
  flush = identity.flush
  const handlers = new Map<string, (...args: any[]) => any>()
  const on = (key: string, fn: (...args: any[]) => any) => handlers.set(key, fn)
  identity.register({ on, handle: on } as unknown as Electron.IpcMain, e => e.senderFrame === e.sender.mainFrame,
    () => new Set(['bundle']), { getPath: name => name === 'userData' ? userData : home })
  const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: {}, send() {} })
  const event = { sender, senderFrame: sender.mainFrame }
  const sync = (channel: string, ...args: unknown[]) => {
    const e = { ...event, returnValue: null }
    handlers.get(channel)!(e, ...args)
    return e.returnValue
  }
  const result = Promise.resolve({ ok: true })
  const business = vi.fn((_event: unknown, ..._args: unknown[]): Promise<unknown> => result)
  let last: unknown[] = []
  const invoke = (channel: string, ...wire: unknown[]) => {
    last = wire
    const op = (Object.keys(grantWrites) as GrantWrite[]).find(key => grantWrites[key].channel === channel)
    if (op) return identity.observeGrant(op, business)(event as unknown as Electron.IpcMainInvokeEvent, ...wire)
    return identity.observe(channel, business)(event, ...wire)
  }
  const preload = createHostPreload({ sendSync: sync, invoke } as unknown as Electron.IpcRenderer)
  const factory = preload.take(frames, probe)!
  await identity.list(event, async () => ['reader', 'target'].map(id => ({ id, version: '1' }) as ExternalPluginSource))
  const untrack = factory.track(url, 'reader')
  const usage = (): HostUsageSummary => handlers.get(HOST_IPC.usage)!(event)
  return { factory, preload, result, business, event, sender, invoke, identity, untrack, usage, sync,
    replay: () => invoke(IPC.pluginDataRead, ...last) }
}

it('keeps separate userData ledgers for two instances sharing a home', async () => {
  const a = join(home, 'profile-a')
  const b = join(home, 'profile-b')
  const first = await fixture(undefined, a)
  const second = await fixture(undefined, b)
  first.preload.data.peekPluginData('target', 'reader')
  second.preload.set('reader', null)
  await Promise.all([first.identity.flush(), second.identity.flush()])
  const operations = async (dir: string) => {
    const saved = JSON.parse(await readFile(join(dir, 'plugin-host-usage.v1.json'), 'utf8'))
    return saved.rows.map((r: { operation: string }) => r.operation)
  }
  expect(await operations(a)).toEqual(['peekPluginData'])
  expect(await operations(b)).toEqual(['set'])
  await expect(operations(home)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('claims the factory and document once, verifies discovery and version', async () => {
  const f = await fixture()
  expect(!!f.preload.take(() => [])).toBe(false)
  expect(!!f.sync(HOST_IPC.claim)).toBe(false)
  expect(!!f.factory.open('missing', '1')).toBe(false)
  expect(!!f.factory.open('reader', '2')).toBe(false)
  expect(!!f.factory.open('bundle', '1')).toBe(true)
  expect(!!f.factory.open('core-commands', '1')).toBe(true)
})

it('closes one activation synchronously without deleting its successor', async () => {
  const f = await fixture()
  const old = f.factory.open('reader', '1')!
  const next = f.factory.open('reader', '1')!
  old.readPluginData('reader')
  old.close()
  old.close()
  await expect(old.readPluginData('reader')).rejects.toThrow('plugin-disposed')
  expect(f.replay).toThrow('Invalid plugin activation')
  expect(next.readPluginData('reader')).toBe(f.result)
  expect(f.business).toHaveBeenCalledTimes(2)
})

it('keeps both identities when navigation starts but is cancelled', async () => {
  const f = await fixture()
  const bridge = f.factory.open('reader', '1')!
  f.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  f.sender.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED')
  expect(bridge.readPluginData('reader')).toBe(f.result)
  expect(f.factory.grant('set', 'reader', null)).toBe(f.result)
  expect(f.usage()).toEqual([])
})

it.each(['destroyed', 'did-navigate', 'render-process-gone'])('invalidates the whole document on %s', async name => {
  const f = await fixture()
  const bridge = f.factory.open('reader', '1')!
  f.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  expect(bridge.readPluginData('reader')).toBe(f.result)
  f.sender.emit(name, { isMainFrame: true, isSameDocument: false })
  expect(() => bridge.readPluginData('reader')).toThrow('Invalid plugin activation')
  expect(() => f.factory.grant('set', 'reader', null)).toThrow('Invalid plugin activation')
  expect(f.business).toHaveBeenCalledOnce()
})

it('rejects a foreign frame and a different window', async () => {
  const f = await fixture()
  const bridge = f.factory.open('reader', '1')!
  f.event.senderFrame = {}
  expect(() => bridge.readPluginData('reader')).toThrow()
  f.event.senderFrame = f.sender.mainFrame
  f.sender.id++
  expect(() => bridge.readPluginData('reader')).toThrow()
  expect(f.business).not.toHaveBeenCalled()
})

it('a host-only channel answers the claimed factory and nobody else', async () => {
  const f = await fixture()
  const seen = vi.fn((_e: unknown, ...args: unknown[]) => args)
  const only = f.identity.hostOnly(seen)
  const wires: unknown[][] = []
  const preload = createHostPreload({ sendSync: f.sync, on() {}, invoke: (_c: string, ...wire: unknown[]) => { wires.push(wire); return Promise.resolve() } } as unknown as Electron.IpcRenderer)
  expect(preload.take(() => [url])).toBeNull() // taken once per document
  f.sender.emit('did-navigate')
  const host = createHostPreload({ sendSync: f.sync, on() {}, invoke: (_c: string, ...wire: unknown[]) => { wires.push(wire); return Promise.resolve() } } as unknown as Electron.IpcRenderer).take(() => [url])!
  await host.handoff('stop', 'one')
  const event = f.event as unknown as Electron.IpcMainInvokeEvent
  expect(only(event, ...wires[0])).toEqual(['stop', 'one'])
  const [key, stamp, , args] = wires[0]
  for (const forged of [['stop', 'one'], [key, null, null, args], [key, 'x', null, args], ['plugin-host/v1:x', stamp, null, args], [key, stamp, null, 'stop']]) expect(() => only(event, ...forged)).toThrow('Host only')
  expect(() => only({ ...f.event, senderFrame: {} } as unknown as Electron.IpcMainInvokeEvent, ...wires[0])).toThrow('Host only')
  expect(seen).toHaveBeenCalledOnce()
})
it('rejects mismatched self-reports only on the signed route', async () => {
  const f = await fixture()
  const bridge = f.factory.open('reader', '1')!
  expect(() => bridge.readPluginData('target')).toThrow()
  expect(() => bridge.writePluginData('target', '{}')).toThrow()
  expect(() => bridge.peekPluginData('target', 'other')).toThrow()
  expect(() => bridge.pluginStorage({ id: 'target', op: 'usage' })).toThrow()
  expect(() => bridge.pluginStorage({ id: 'target', op: 'list', addon: 'other' })).toThrow()
  expect(f.business).not.toHaveBeenCalled()
  expect(f.invoke(IPC.pluginDataRead, 'target')).toBe(f.result)
  expect(f.business.mock.calls[0].slice(1)).toEqual(['target'])
})

it('unwraps without editing the arguments and excludes host and plugin calls', async () => {
  const f = await fixture()
  const signed = f.factory.open('reader', '1')!
  const req = { id: 'target', op: 'list', addon: 'reader' } as const
  signed.readPluginData('reader')
  signed.writePluginData('reader', '{}', { backup: true })
  signed.peekPluginData('target', 'reader')
  signed.pluginStorage(req)
  f.factory.host.pluginStorage({ id: 'target', op: 'clearCache' })
  f.factory.host.peekPluginData('target', 'reader')
  f.factory.grant('set', 'reader', null)
  f.factory.grant('set', 'reader', {}, { target: true })
  expect(f.business.mock.calls.map(c => c.slice(1))).toEqual([
    ['reader'], ['reader', '{}', { backup: true }], ['target', 'reader'], [req], [{ id: 'target', op: 'clearCache' }],
    ['target', 'reader'], ['reader', null], ['reader', {}, { target: true }],
  ])
  expect(f.usage()).toEqual([])
})

it('preserves grant arguments and records only public attempts with the add-on id, never the account', async () => {
  const f = await fixture()
  const writes = [
    ['confirm', ['account', 'target', {}, false]],
    ['queueSetting', ['account', 'target', 'base', 1, 'parent', true]],
    ['annotate', ['account', 'target', 'base', 1, {}]],
    ['settle', ['account', 'target', 'base', 1, 'done']],
    ['retire', ['account', 'target', 'base', 1]],
    ['fill', ['target', {}, {}]],
    ['unsubscribed', ['account', 'target', null]],
    ['importLegacy', ['account', []]],
  ] as const
  for (const [op, args] of writes) {
    expect(f.factory.grant(op, ...args)).toBe(f.result)
    expect(f.business).toHaveBeenLastCalledWith(f.event, ...args)
    f.business.mockImplementationOnce(() => { throw new Error('denied') })
    expect(() => f.preload.grant(op, ...args)).toThrow('denied')
    expect(f.business).toHaveBeenLastCalledWith(f.event, ...args)
  }
  await f.identity.flush()
  const { rows } = JSON.parse(await readFile(join(home, 'plugin-host-usage.v1.json'), 'utf8'))
  expect(rows).toHaveLength(writes.length)
  for (const [operation] of writes) {
    expect(rows).toContainEqual(expect.objectContaining({
      channel: 'addons:dataAccess:' + operation, operation, count: 1,
      claimedId: operation === 'importLegacy' ? null : 'target',
    }))
  }
})

it('counts each legacy class once, including refused writes, without blaming the target', async () => {
  const f = await fixture()
  f.factory.open('reader', '1')
  f.preload.data.pluginStorage({ id: 'target', op: 'list' })
  f.preload.data.peekPluginData('target', 'other')
  f.business.mockImplementationOnce(() => { throw new Error('denied') })
  expect(() => f.preload.set('other', null)).toThrow('denied')
  expect(f.usage()).toEqual(['list', 'peekPluginData', 'set'].map(operation => ({ operation, count: 1, caller: { kind: 'inferred', id: 'reader' } })))
  f.untrack()
  f.preload.data.readPluginData('target')
  expect(f.usage().at(-1)).toEqual({ caller: { kind: 'unknown' }, operation: 'readPluginData', count: 1 })
})

it('checks attribution against live activations even after an incomplete rescan', async () => {
  const f = await fixture()
  const reader = f.factory.open('reader', '1')!
  await f.identity.list(f.event, async () => [])
  f.preload.data.peekPluginData('target', 'reader')
  expect(f.usage()[0].caller).toEqual({ kind: 'inferred', id: 'reader' })
  expect(!!f.factory.open('reader', '1')).toBe(false)
  reader.close()
  await f.identity.list(f.event, async () => [{ id: 'reader', version: '1' } as ExternalPluginSource])
  f.preload.data.peekPluginData('target', 'reader')
  expect(f.usage().at(-1)?.caller).toEqual({ kind: 'unknown' })
})

it('falls back to unknown when the stack collector fails', async () => {
  const f = await fixture(() => { throw new Error('unavailable') })
  expect(f.preload.data.peekPluginData('target', 'reader')).toBe(f.result)
  expect(f.usage()[0].caller).toEqual({ kind: 'unknown' })
})

it('uses complete active locations only, preferring preload, with no ambiguous or stale attribution', () => {
  const agent = 'forsion-agent-space/notes/3/main.js'
  const internal = 'forsion-plugin/work/2/main.js'
  const map = new Map([[url, 'reader'], [agent, 'notes'], [internal, 'work']])
  const stack = (u: string) => '    at run (' + u + ':4:12)'
  const probe = vi.fn()
  expect(attributeCaller(map, () => [agent], probe, stack(url))).toBe('reader')
  expect(probe).toHaveBeenCalledWith(true, true)
  expect(attributeCaller(map, () => pluginFrames(stack(internal)), undefined, '')).toBe('work')
  expect(attributeCaller(map, () => [agent], undefined, '')).toBe('notes')
  expect(attributeCaller(map, () => [], undefined, stack(url) + '\n' + stack(agent))).toBeNull()
  expect(attributeCaller(map, () => [], undefined, 'Error: ' + url + ':4:12\n' + stack('prefix/' + url))).toBeNull()
  map.delete(url)
  expect(attributeCaller(map, () => [], undefined, stack(url))).toBeNull()
})

it('ignores revoked frames before checking uniqueness in either world', () => {
  const next = 'forsion-host/2/main.js'
  const active = new Map([[next, 'reader']])
  const stale = '    at old (' + url + ':1:1)'
  const mixed = stale + '\n    at current (' + next + ':1:1)'
  expect(attributeCaller(active, () => [], undefined, mixed)).toBe('reader')
  expect(attributeCaller(active, () => [url, next], undefined, '')).toBe('reader')
  expect(attributeCaller(active, () => [next], undefined, stale)).toBe('reader')
})

const cases: Array<[string, string, unknown[], (api: ReturnType<typeof createHostPreload>) => unknown]> = []
for (const op of storageOperations) {
  const req = { id: 'target', op, path: 'a', to: 'b', data: 'text' }
  cases.push([op, IPC.pluginStorage, [req], api => api.data.pluginStorage(req as never)])
}
cases.push(
  ['peek', IPC.pluginDataPeek, ['target', 'reader'], api => api.data.peekPluginData('target', 'reader')],
  ['set-2', grant, ['reader', null], api => api.set('reader', null)],
  ['set-3', grant, ['reader', {}, { target: true }], api => api.set('reader', {}, { target: true })],
  ['read', IPC.pluginDataRead, ['target'], api => api.data.readPluginData('target')],
  ['write', IPC.pluginDataWrite, ['target', '{}', undefined], api => api.data.writePluginData('target', '{}', { backup: false })],
)

it.each(cases)('returns the original promise, errors and arguments for %s', async (_name, channel, args, call) => {
  const f = await fixture()
  const bare = f.business(f.event, ...args)
  expect(f.invoke(channel, ...args)).toBe(bare)
  expect(call(f.preload)).toBe(bare)
  for (const c of f.business.mock.calls) expect(c.slice(1)).toStrictEqual(args)
  const error = new Error('original')
  f.business.mockImplementation(() => { throw error })
  for (const run of [() => f.business(f.event, ...args), () => f.invoke(channel, ...args), () => call(f.preload)]) {
    let thrown: unknown
    try { run() } catch (e) { thrown = e }
    expect(thrown).toBe(error)
  }
  const rejected = Promise.reject(error)
  f.business.mockImplementation(() => rejected)
  expect(call(f.preload)).toBe(rejected)
  await expect(rejected).rejects.toBe(error)
})

it('passes arbitrary bare arguments through and keeps Unit RPC out of observation', async () => {
  const f = await fixture()
  const args = ['target', 'extra', {}, []]
  expect(f.invoke(IPC.pluginDataRead, ...args)).toBe(f.result)
  expect(f.business.mock.calls[0].slice(1)).toStrictEqual(args)
  const remote = f.identity.observe(IPC.pluginDataRead, f.business)
  expect(remote(null, 'reader')).toBe(f.result)
  expect(f.usage()).toEqual([{ operation: 'readPluginData', caller: { kind: 'unknown' }, count: 1 }])
})

it('runs the probe reader through the real grant handler in setup and the button callback offline', async () => {
  const { readerCode, verifyAttribution } = createRequire(import.meta.url)('../scripts/check-host-handle.electron.cjs')
  const stacks: object[] = []
  let stage = 'setup'
  const f = await fixture(undefined, home, (channel, preload, main) => stacks.push({ stage, channel, preload, main }))
  const id = 'probe-reader'
  await f.identity.list(f.event, async () => [{ id, version: '1' } as ExternalPluginSource])
  const bridge = f.factory.open(id, '1')!
  f.factory.track(url, id)
  const grants = createAddonDataAccess({ home: () => home })
  const storage = createPluginStorage({ pluginId: id, call: bridge.pluginStorage, alive: () => true,
    vaultRoot: () => null, importRoots: () => [] })
  let own: unknown
  f.business.mockImplementation(async (_event, target, patch) => {
    if (target === 'probe-target' && patch === id) return '{"demo":true}'
    if (typeof target === 'string') {
      try { return await grants.update(target, patch as AddonDataPatch) }
      catch (e) { throw new Error("Error invoking remote method '" + grant + "': " + String(e)) }
    }
    const req = target as { id: string; op: string; data: unknown }
    if (req.id === 'probe-target') return 'fixture'
    if (req.op === 'write') own = req.data
    return own
  })
  const button = { onclick: () => {} }
  const win = { amadeusLocal: f.preload.data, tangu: { addonDataAccess: { set: f.preload.set } }, __hostChecks: [] as object[] }
  const run = new Function('ctx', 'window', 'document', 'sessionStorage', 'location', readerCode)
  run({ storage, host: { data: { storage } } }, win, { createElement: () => button, body: { appendChild() {} } },
    { getItem: () => '1' }, { search: '' })
  for (stage of ['setup', 'button']) {
    if (stage === 'button') await button.onclick()
    await vi.waitFor(() => expect(win.__hostChecks).toHaveLength(stage === 'setup' ? 2 : 4))
    expect(win.__hostChecks.at(-2)).toMatchObject({ stage, part: true, error: expect.stringContaining('bad add-on id (only Store add-ons)') })
    expect(win.__hostChecks.at(-1)).toEqual({ stage, peek: true, read: true, refused: true, grant: true, own: true })
  }
  const market = 'market-11111111-1111-4111-8111-111111111111'
  expect(await grants.grant(market, 'probe-target')).toBe(false)
  await f.factory.grant('set', market, { 'probe-target': true })
  expect(await grants.grant(market, 'probe-target')).toBe(true)
  await f.identity.flush()
  const { rows } = JSON.parse(await readFile(join(home, 'plugin-host-usage.v1.json'), 'utf8'))
  expect(verifyAttribution(rows, stacks)).toContainEqual({ operation: 'set', actual: Array(4).fill(id) })
  expect(() => verifyAttribution(rows.map((r: { claimedId: string }) =>
    r.claimedId === market ? { ...r, claimedId: id } : r), stacks)).toThrow()
})

it('a plugin-only channel knows its caller by the activation, and ends with it', async () => {
  const f = await fixture()
  const seen = vi.fn((who: { pluginId: string }, ...args: unknown[]) => [who.pluginId, ...args])
  const handler = f.identity.pluginOnly(seen)
  let wire: unknown[] = []
  const preload = createHostPreload({ sendSync: f.sync, on() {}, invoke: async (_c: string, ...w: unknown[]) => { wire = w; return handler(f.event as unknown as Electron.IpcMainInvokeEvent, ...w) } } as unknown as Electron.IpcRenderer)
  f.sender.emit('did-navigate') // the fixture took this page's keys; a new document takes its own
  const factory = preload.take(() => [])!
  await f.identity.list(f.event, async () => ['reader', 'target'].map((id) => ({ id, version: '1' }) as ExternalPluginSource))
  const reader = factory.open('reader', '1')!, target = factory.open('target', '1')!
  // The name in the arguments is only an argument.
  expect(await reader.sites('net', 'target')).toEqual(['reader', 'net', 'target'])
  const signed = wire
  await target.sites('list')
  const stampOf = (w: unknown[]) => w[1]
  expect(stampOf(wire)).not.toBe(stampOf(signed))
  const send = (...w: unknown[]) => () => handler(f.event as unknown as Electron.IpcMainInvokeEvent, ...w)
  // Unsigned calls, a guessed stamp and the host's own key are not a plugin.
  for (const w of [['net', 'x'], [signed[0], 'guess', null, ['net']], [signed[0], null, 'reader', ['net']], ['plugin-host/v1:guess', signed[1], null, ['net']]]) expect(send(...w)).toThrow('Plugin only')
  const life = seen.mock.calls[0][0] as unknown as { signal: AbortSignal }
  expect(life.signal.aborted).toBe(false)
  reader.close()
  expect(life.signal.aborted).toBe(true)
  await expect(reader.sites('net')).rejects.toThrow('plugin-disposed')
  expect(send(...signed)).toThrow('Plugin only')
  const other = seen.mock.calls[1][0] as unknown as { signal: AbortSignal }
  f.sender.emit('did-navigate')
  expect(other.signal.aborted).toBe(true)
})
