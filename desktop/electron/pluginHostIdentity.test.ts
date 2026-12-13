import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IPC, type ExternalPluginSource } from '../shared/amadeus/ipc'
import { attributeCaller, pluginFrames } from '../shared/legacyCaller'
import { HOST_IPC, grantWrites, storageOperations, type HostUsageSummary } from '../shared/pluginHostChannels'
import { createHostIdentity } from './pluginHostIdentity'
import { createHostPreload } from './pluginHostPreload'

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

async function fixture(frames = () => [url]) {
  const identity = createHostIdentity()
  flush = identity.flush
  const handlers = new Map<string, (...args: any[]) => any>()
  const on = (key: string, fn: (...args: any[]) => any) => handlers.set(key, fn)
  identity.register({ on, handle: on } as unknown as Electron.IpcMain, e => e.senderFrame === e.sender.mainFrame, () => new Set(['bundle']), () => home)
  const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: {}, send() {} })
  const event = { sender, senderFrame: sender.mainFrame }
  const sync = (channel: string, ...args: unknown[]) => {
    const e = { ...event, returnValue: null }
    handlers.get(channel)!(e, ...args)
    return e.returnValue
  }
  const result = Promise.resolve({ ok: true })
  const business = vi.fn((_event: unknown, ..._args: unknown[]) => result)
  let last: unknown[] = []
  const invoke = (channel: string, ...wire: unknown[]) => {
    last = wire
    if (channel === grant) return identity.observeGrant('set', business)(event as unknown as Electron.IpcMainInvokeEvent, ...wire)
    return identity.observe(channel, business)(event, ...wire)
  }
  const preload = createHostPreload({ sendSync: sync, invoke } as unknown as Electron.IpcRenderer)
  const factory = preload.take(frames)!
  await identity.list(event, async () => ['reader', 'target'].map(id => ({ id, version: '1' }) as ExternalPluginSource))
  const untrack = factory.track(url, 'reader')
  const usage = (): HostUsageSummary => handlers.get(HOST_IPC.usage)!(event)
  return { factory, preload, result, business, event, sender, invoke, identity, untrack, usage, sync,
    replay: () => invoke(IPC.pluginDataRead, ...last) }
}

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

it.each(['destroyed', 'did-start-navigation', 'render-process-gone'])('invalidates the whole document on %s', async name => {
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

it('counts each legacy class once, including refused writes, without blaming the target', async () => {
  const f = await fixture()
  f.preload.data.pluginStorage({ id: 'target', op: 'list' })
  f.preload.data.peekPluginData('target', 'other')
  f.business.mockImplementationOnce(() => { throw new Error('denied') })
  expect(() => f.preload.set('other', null)).toThrow('denied')
  expect(f.usage()).toEqual(['list', 'peekPluginData', 'set'].map(operation => ({ operation, count: 1, caller: { kind: 'inferred', id: 'reader' } })))
  f.untrack()
  f.preload.data.readPluginData('target')
  expect(f.usage().at(-1)).toEqual({ caller: { kind: 'unknown' }, operation: 'readPluginData', count: 1 })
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
  expect(attributeCaller(map, () => [agent], undefined, stack(url))).toBeNull()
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
