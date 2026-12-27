/**
 * 桌面 window.amadeus 转发壳(智库同步第 3 步 U3a,零行为那一包):
 * - 没有 amadeusLocal(网页 / 台架 / 自带 preload)什么都不做;window.amadeus 已被别人装好不盖;只读键、会抛的 getter 不抛;
 * - 装上以后读 / 调 / `in` / 枚举 / 订阅 / 替换方法都和直接用本机桥一样;冻结的本机桥上枚举不撞 Proxy 不变式;
 * - 模块求值即装(main.tsx 紧跟 seed 的那条副作用 import)。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import { getBridgeShell, installBridgeShell } from './bridgeShell'

/** 假本机桥:几个方法 + 一个真订阅(回取消函数)+ hostCaps / scopedTextWrites 这类非函数成员。 */
function fakeLocal() {
  const listeners = new Set<(p: string) => void>()
  const api = {
    listPages: vi.fn(async () => ['a.md']),
    savePage: vi.fn(async () => {}),
    onExternalChange: (cb: (p: string) => void) => { listeners.add(cb); return () => { listeners.delete(cb) } },
    hostCaps: { revealInFileManager: true },
    scopedTextWrites: true as const,
  }
  return { api: api as unknown as AmadeusApi & typeof api, emit: (p: string) => { for (const l of [...listeners]) l(p) }, listeners }
}
type Win = { amadeus?: AmadeusApi; amadeusLocal?: AmadeusApi }

describe('installBridgeShell: leaves other hosts alone', () => {
  it('no amadeusLocal → does nothing (web, harness, the vault-integrity preload)', () => {
    const empty: Win = {}
    expect(installBridgeShell(empty)).toBe(false)
    expect('amadeus' in empty).toBe(false)
    const cb = { listPages: async () => [] } as unknown as AmadeusApi
    const web: Win = { amadeus: cb }
    expect(installBridgeShell(web)).toBe(false)
    expect(web.amadeus).toBe(cb)
  })

  it('window.amadeus already installed by someone else is not overwritten, even with amadeusLocal present', () => {
    const other = { listPages: async () => [] } as unknown as AmadeusApi
    const w: Win = { amadeus: other, amadeusLocal: fakeLocal().api }
    expect(installBridgeShell(w)).toBe(false)
    expect(w.amadeus).toBe(other)
  })

  it('a read-only amadeus key or a throwing getter does not throw (module evaluation must never fail)', () => {
    const ro = { amadeusLocal: fakeLocal().api } as Win
    Object.defineProperty(ro, 'amadeus', { value: undefined, writable: false, configurable: true })
    expect(() => installBridgeShell(ro)).not.toThrow()
    expect(installBridgeShell(ro)).toBe(false)
    expect(ro.amadeus).toBeUndefined()
    const getterOnly = { amadeusLocal: fakeLocal().api } as Win
    Object.defineProperty(getterOnly, 'amadeus', { get: () => undefined, configurable: true }) // 没有 setter:严格模式赋值抛
    expect(installBridgeShell(getterOnly)).toBe(false)
    const throwing = { amadeusLocal: fakeLocal().api } as Win
    Object.defineProperty(throwing, 'amadeus', { get: () => { throw new Error('boom') }, configurable: true })
    expect(installBridgeShell(throwing)).toBe(false)
  })
})

describe('installBridgeShell: forwards to the local bridge', () => {
  it('the key itself is like a contextBridge key: read-only, not deletable, enumerable', () => {
    const w: Win = { amadeusLocal: fakeLocal().api }
    installBridgeShell(w)
    const shell = w.amadeus
    expect(Object.getOwnPropertyDescriptor(w, 'amadeus')).toMatchObject({ writable: false, configurable: false, enumerable: true })
    expect(() => { w.amadeus = {} as AmadeusApi }).toThrow(TypeError)
    expect(() => { delete (w as { amadeus?: unknown }).amadeus }).toThrow(TypeError)
    expect(w.amadeus).toBe(shell)
    expect(installBridgeShell(w)).toBe(false) // 装过一次,再调不动它
  })

  it('reads, calls, `in`, enumeration and spread look exactly like the local bridge', async () => {
    const { api } = fakeLocal()
    const w: Win = { amadeusLocal: api }
    expect(installBridgeShell(w)).toBe(true)
    const shell = w.amadeus!
    expect(shell).not.toBe(api)
    expect(await shell.listPages()).toEqual(['a.md'])
    expect(api.listPages).toHaveBeenCalledTimes(1)
    expect(shell.hostCaps).toBe(api.hostCaps)
    expect(shell.scopedTextWrites).toBe(true)
    expect('savePage' in shell).toBe(true)
    expect('activeVaultGet' in shell).toBe(false) // 能力探测照旧:本机桥没有的成员就是没有
    expect(shell.activeVaultGet).toBeUndefined()
    expect(Object.keys(shell)).toEqual(Object.keys(api))
    expect(Object.keys({ ...shell })).toEqual(Object.keys(api))
    expect(Object.getPrototypeOf(shell)).toBe(Object.getPrototypeOf(api))
  })

  it('subscriptions go to the local bridge and unsubscribe there', () => {
    const local = fakeLocal()
    const w: Win = { amadeusLocal: local.api }
    installBridgeShell(w)
    const got: string[] = []
    const off = w.amadeus!.onExternalChange((p) => got.push(p))
    local.emit('a.md')
    expect(got).toEqual(['a.md'])
    expect(local.listeners.size).toBe(1)
    off()
    expect(local.listeners.size).toBe(0)
    local.emit('b.md')
    expect(got).toEqual(['a.md'])
  })

  it('assignments and deletes land on the local bridge (harness method swaps keep working)', async () => {
    const { api } = fakeLocal()
    const w: Win = { amadeusLocal: api }
    installBridgeShell(w)
    const swapped = vi.fn(async () => ['z.md'])
    w.amadeus!.listPages = swapped
    expect(api.listPages).toBe(swapped)
    expect(await w.amadeus!.listPages()).toEqual(['z.md'])
    delete (w.amadeus as { hostCaps?: unknown }).hostCaps
    expect('hostCaps' in api).toBe(false)
    expect(w.amadeus!.hostCaps).toBeUndefined()
  })

  it('a frozen local bridge (contextBridge copies may be immutable): enumeration works, writes fail just as they would directly', () => {
    const api = Object.freeze({ ...fakeLocal().api }) as AmadeusApi
    const w: Win = { amadeusLocal: api }
    installBridgeShell(w)
    const shell = w.amadeus!
    expect(Object.keys(shell)).toEqual(Object.keys(api)) // 非 configurable 的描述符照实报会撞不变式
    expect(Object.getOwnPropertyDescriptor(shell, 'listPages')?.value).toBe(api.listPages)
    expect(() => { 'use strict'; (api as { listPages: unknown }).listPages = 1 }).toThrow(TypeError)
    expect(() => { 'use strict'; (shell as { listPages: unknown }).listPages = 1 }).toThrow(TypeError)
  })
})

describe('module side effect', () => {
  const g = globalThis as { window?: unknown }
  afterEach(() => { delete g.window; vi.resetModules() })

  it('importing the module installs the shell on window when amadeusLocal is there, and is a no-op otherwise', async () => {
    const { api } = fakeLocal()
    g.window = { amadeusLocal: api }
    vi.resetModules()
    await import('./bridgeShell')
    const win = g.window as Win
    expect(win.amadeus).not.toBe(api)
    expect(await win.amadeus!.listPages()).toEqual(['a.md'])
    g.window = {}
    vi.resetModules()
    await import('./bridgeShell')
    expect('amadeus' in (g.window as Win)).toBe(false)
  })
})

it('rebinds subscriptions and rejects a stale method or a delayed event from the old bridge', async () => {
  const local = fakeLocal()
  const cloud = fakeLocal()
  const w: Win = { amadeusLocal: local.api }
  installBridgeShell(w)
  const got: string[] = []
  const off = w.amadeus!.onExternalChange((path) => got.push(path))
  const late = [...local.listeners][0]
  const staleSave = w.amadeus!.savePage
  const shell = getBridgeShell(w)!
  shell.replace(cloud.api)
  expect(local.listeners.size).toBe(0)
  expect(() => staleSave('a.md', {} as never, {} as never)).toThrow('vault-scope-changed')
  late('stale.md')
  cloud.emit('online.md')
  expect(got).toEqual(['online.md'])
  off()
  expect(cloud.listeners.size).toBe(0)
})

it('uninstalls the local plugin while online without touching a same-named folder in the parked local vault', async () => {
  const uninstallPlugin = vi.fn(async () => ({ dirName: 'notes-format', trashId: 'trash' }))
  const w: Win = { amadeusLocal: { ...fakeLocal().api, uninstallPlugin } }
  installBridgeShell(w)
  getBridgeShell(w)!.replace(fakeLocal().api)
  await expect(w.amadeus!.uninstallPlugin?.('notes-format', { keepSettings: false, vaultFolder: 'Plugins/Notes' })).resolves.toEqual({ dirName: 'notes-format', trashId: 'trash' })
  expect(uninstallPlugin).toHaveBeenCalledExactlyOnceWith('notes-format', { keepSettings: false })
})

it('holds and drains private plugin calls without exposing the issuer on the proxy', async () => {
  const w: Win = { amadeusLocal: fakeLocal().api }
  installBridgeShell(w)
  const shell = getBridgeShell(w)!
  expect('takePluginHost' in w.amadeus!).toBe(false)
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  expect(shell.runLocal(() => pending)).toBe(pending)
  const release = shell.hold()
  const call = vi.fn()
  expect(() => shell.runLocal(call)).toThrow('vault-scope-changed')
  expect(call).not.toHaveBeenCalled()
  const drained = vi.fn()
  const wait = shell.drain().then(drained)
  await Promise.resolve()
  await Promise.resolve()
  expect(drained).not.toHaveBeenCalled()
  resolve()
  await wait
  release()
  shell.runLocal(call)
  expect(call).toHaveBeenCalledOnce()
})

it('ends local index queries before an online switch but keeps waiting for a save', async () => {
  let read!: (icons: Record<string, string>) => void, save!: () => void
  const w: Win = { amadeusLocal: { ...fakeLocal().api,
    pageIcons: () => new Promise(resolve => { read = resolve }),
    savePage: () => new Promise(resolve => { save = resolve }),
  } }
  installBridgeShell(w)
  const shell = getBridgeShell(w)!
  const result = Promise.allSettled([w.amadeus!.pageIcons!()])
  const writing = w.amadeus!.savePage('Note.md', {} as never, {})
  const release = shell.hold()
  const drained = vi.fn()
  const waiting = shell.drain().then(drained)
  try {
    expect(await Promise.race([result, new Promise(resolve => setImmediate(resolve))])).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ message: 'vault-scope-changed' }) },
    ])
    expect(drained).not.toHaveBeenCalled()
    save()
    await writing
    await waiting
    expect(drained).toHaveBeenCalledOnce()
  } finally { read({}); save(); release() }
})

it('ends plugin downloads when draining for a vault switch, and waits for their cleanup', async () => {
  const settle = new Map<string, () => void>()
  const cancelled: unknown[][] = []
  const w: Win = { amadeusLocal: { ...fakeLocal().api,
    pluginNetDownload: (id: string) => new Promise((done) => { settle.set(id, () => done({ ok: false, code: 'net_write_failed', message: 'switched' })) }),
    pluginNetDownloadCancel: async (id: string, vaultSwitch?: boolean) => { cancelled.push([id, vaultSwitch]) },
  } }
  installBridgeShell(w)
  const shell = getBridgeShell(w)!
  const first = w.amadeus!.pluginNetDownload!('one', 'p', 'u', 'f', {})
  settle.get('one')!()
  await first
  const second = w.amadeus!.pluginNetDownload!('two', 'p', 'u', 'f', {})
  const drained = vi.fn()
  const wait = shell.drain().then(drained)
  await new Promise((r) => setTimeout(r))
  expect(cancelled).toEqual([['two', true]]) // the finished one is not touched
  expect(drained).not.toHaveBeenCalled()
  settle.get('two')!()
  await expect(second).resolves.toMatchObject({ ok: false })
  await wait
})

it('keeps installation inspection on the local host while an online vault is open', async () => {
  const inspectLocalPlugins = vi.fn(async () => [])
  const w: Win = { amadeusLocal: { ...fakeLocal().api, inspectLocalPlugins } }
  installBridgeShell(w)
  getBridgeShell(w)!.replace(fakeLocal().api)
  await w.amadeus!.inspectLocalPlugins!()
  expect(inspectLocalPlugins).toHaveBeenCalledOnce()
})
