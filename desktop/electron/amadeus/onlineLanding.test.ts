import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { ONLINE_LANDING_IPC as ch, type OnlineLandingSeal } from '@amadeus-shared/onlineLanding'
import { createOnlineLandingHost } from './onlineLanding'
import type { OnlineLandingEngineLease } from './onlineLandingEngine'

const account = 'a'.repeat(64)
const own: OnlineVaultRef = { kind: 'online', account, vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/', name: 'Notes' }
const legacy: OnlineVaultRef = { ...own, vaultId: 'default', libraryId: 'default:Amadeus/Work/', prefix: 'Amadeus/Work/', name: 'Work' }
const receipt = { fileId: 'file-id', seq: 7, hash: 'b'.repeat(64) }
const currentBinding = {
  id: 'binding', root: '/workspace/Notes', generation: 4, enabled: true, paused: false, state: 'active', role: 'primary',
  scope: { mode: 'all' }, target: { kind: 'penzor', vaultId: own.vaultId, prefix: own.prefix },
}
const bindingReply = (bindings: unknown[] = [currentBinding]) => ({ ok: true, value: { mode: 'full', bindings } })
const ok = (json = {}) => ({ status: 200, json })

function fixture(ref = own, sealEngine?: Parameters<typeof createOnlineLandingHost>[0]['sealEngine'], drain = vi.fn(async () => {}), cutoverTimeoutMs?: number,
  engineIdentity?: () => object | null) {
  const wc = () => Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send: vi.fn() })
  const main = wc(), peer = wc(), newcomer = wc()
  const event = (sender: typeof main) => ({ sender, senderFrame: sender.mainFrame }) as unknown as IpcMainInvokeEvent
  const handlers = new Map<string, (...args: any[]) => any>()
  const host = createOnlineLandingHost({
    main: () => main as unknown as WebContents, trusted: () => true, opened: () => ref, account: () => account, sealEngine,
    drainLocalWrites: drain, prepareTimeoutMs: 100, cutoverTimeoutMs, engineIdentity,
  })
  host.register({ handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) } as unknown as IpcMain)
  const call = (channel: string, window: typeof main, ...args: unknown[]) => handlers.get(channel)!(event(window), ...args)
  const read = vi.fn(async () => bindingReply())
  host.wrap('vaultsync:get', read)
  return { host, main, peer, newcomer, event, call, read, drain }
}

it('F5 flushes the peer, drains the in-flight write, blocks new writes, and releases both windows', async () => {
  const { host, call, main, peer, event } = fixture()
  call(ch.mounted, peer, own)
  let finish!: (reply: unknown) => void
  const relay = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue(ok(receipt))
  const write = host.wrap('cloudvault:fetch', relay)
  const first = write(event(peer), 'PUT', '/amadeus/vaults/notes/file', { json: { path: 'Note.md' } })
  const waiting: Promise<OnlineLandingSeal> = call(ch.seal, main, own)
  const { id } = peer.send.mock.lastCall![1]
  expect(peer.send).toHaveBeenCalledWith(ch.prepare, { id, kind: 'online', ref: own })
  const landing = { id, ref: own, binding: currentBinding }
  await expect(host.commitGuard(event(main), landing)).resolves.toBeNull()
  call(ch.prepared, peer, id, true)
  await Promise.resolve()
  await expect(write(event(peer), 'PUT', '/amadeus/vaults/notes/file', { json: { path: 'Late.md' } })).resolves.toMatchObject({ status: 423 })
  expect(relay).toHaveBeenCalledTimes(1)
  finish(ok(receipt))
  await first
  await expect(waiting).resolves.toMatchObject({ id, receipts: [{ path: 'Note.md', ...receipt }], uncertain: [], hidden: [] })
  const guard = await host.commitGuard(event(main), landing)
  expect(guard?.()).toBe(true)
  await expect(host.commitGuard(event(peer), landing)).resolves.toBeNull()
  await call(ch.release, main, id)
  expect(peer.send).toHaveBeenCalledWith(ch.released, id)
  expect(guard?.()).toBe(false)
  await expect(write(event(peer), 'PUT', '/amadeus/vaults/notes/file', { json: { path: 'Late.md' } })).resolves.toMatchObject({ status: 200 })
})

it('F5 uses REST-relative paths for legacy receipts, hidden writes and unrelated libraries', async () => {
  const { host, call, main, event } = fixture(legacy)
  const write = host.wrap('cloudvault:fetch', vi.fn(async () => ok(receipt)))
  const upload = host.wrap('cloudvault:upload', vi.fn(async () => ok({ ...receipt, path: 'Work/Asset.bin' })))
  const path = '/amadeus/vaults/default/file'
  for (const note of ['Work/Note.md', 'Work/.cache/State.md', 'Personal/Note.md']) {
    await write(event(main), 'PUT', path, { json: { path: note } })
  }
  await upload(event(main), '/amadeus/vaults/default/binary', [{ name: 'path', bytes: new TextEncoder().encode('Work/Asset.bin') }], {})
  const seal: OnlineLandingSeal = await call(ch.seal, main, legacy)
  expect(seal.receipts).toEqual([{ path: 'Note.md', ...receipt }, { path: 'Asset.bin', ...receipt }])
  expect(seal.hidden).toEqual(['.cache/State.md'])
  await expect(write(event(main), 'PUT', path, { json: { path: 'Personal/More.md' } })).resolves.toMatchObject({ status: 200 })
  await expect(write(event(main), 'DELETE', '/amadeus/vaults/default/folders', { query: { path: 'Work' } })).resolves.toMatchObject({ status: 423 })
  call(ch.release, main, seal.id)
})

it('F5 keeps an unconfirmed writing scope open when the Tangu engine is unreachable', async () => {
  const { call, main } = fixture(own, () => null)
  await expect(call(ch.seal, main, own)).resolves.toBeNull()
})

it('F5 tracks a download from settings only for the active online library', () => {
  const { call, main, peer } = fixture()
  const download = { libraryId: 'notes', bindingId: 'binding', root: '/workspace/Notes' }
  call(ch.track, peer, { ...download, libraryId: 'other' })
  expect(main.send).not.toHaveBeenCalled()
  call(ch.track, peer, download)
  expect(main.send).toHaveBeenCalledExactlyOnceWith(ch.tracked, { ...download, ref: own })
})

it('F5 does not mistake a POST read for an unconfirmed content write', async () => {
  const { host, call, main, event } = fixture()
  const relay = host.wrap('cloudvault:fetch', vi.fn(async () => ok({ files: [] })))
  await relay(event(main), 'POST', '/amadeus/vaults/notes/replace-sources', { json: { paths: ['Note.md'] } })
  const seal: OnlineLandingSeal = await call(ch.seal, main, own)
  expect(seal.uncertain).toEqual([])
  await expect(relay(event(main), 'POST', '/amadeus/vaults/notes/replace-sources', { json: { paths: ['Note.md'] } })).resolves.toMatchObject({ status: 200 })
  call(ch.release, main, seal.id)
})

it('review 1 holds other local windows and drains their admitted writes before returning a stop receipt', async () => {
  let finish!: () => void
  const drain = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  const { host, call, main, peer, newcomer, event } = fixture(own, undefined, drain)
  const root = currentBinding.root
  host.localMounted(event(peer), root)
  const waiting = call(ch.stop, main, root)
  const { id } = peer.send.mock.lastCall![1]
  expect(peer.send).toHaveBeenCalledWith(ch.prepare, { id, kind: 'local', root })
  expect(drain).not.toHaveBeenCalled()
  expect(host.blocksLocalWrite(root, event(peer).sender)).toBe(false)
  expect(host.blocksLocalWrite(root, event(newcomer).sender)).toBe(true)
  const unmountWait = host.waitForLocalMount(event(newcomer), root)
  expect(unmountWait).toBeInstanceOf(Promise)
  call(ch.prepared, peer, id, true)
  await Promise.resolve()
  expect(host.blocksLocalWrite(root, event(peer).sender)).toBe(true)
  expect(drain).toHaveBeenCalledOnce()
  finish()
  await expect(waiting).resolves.toBe(id)
  call(ch.release, main, id)
  await unmountWait
  expect(host.blocksLocalWrite(root, event(peer).sender)).toBe(false)
  expect(peer.send).toHaveBeenCalledWith(ch.released, id)
})

it.each(['failure', 'timeout', 'owner timeout'])('review 1 releases the local hold on peer %s without a stop receipt', async (reason) => {
  const { host, call, main, peer, event, drain } = fixture()
  const participant = reason === 'owner timeout' ? main : peer
  host.localMounted(event(participant), currentBinding.root)
  const waiting = call(ch.stop, main, currentBinding.root)
  const { id } = participant.send.mock.lastCall![1]
  if (reason === 'failure') call(ch.prepared, peer, id, false)
  await expect(waiting).resolves.toBeNull()
  expect(drain).not.toHaveBeenCalled()
  expect(participant.send).toHaveBeenCalledWith(ch.released, id)
})

it('review 2 tracks and seals plugin account content writes without sealing account operations', async () => {
  const { host, call, main, peer, event } = fixture({ ...legacy, vaultId: 'default-id', libraryId: 'default-id:Amadeus/Work/' })
  let finish!: (result: unknown) => void
  const fetch = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue(ok(receipt))
  const plugin = host.wrap('cloud:fetch', fetch)
  const path = '/amadeus/vaults/default/file'
  const inFlight = plugin(event(peer), { method: 'PUT', path, body: { path: 'Work/Note.md' } })
  const checking: Promise<OnlineLandingSeal> = call(ch.seal, main, { ...legacy, vaultId: 'default-id', libraryId: 'default-id:Amadeus/Work/' })
  await Promise.resolve()
  expect(await plugin(event(peer), { method: 'DELETE', path: path + '?path=Work%2FNote.md' })).toMatchObject({ status: 423 })
  expect(await plugin(event(peer), { method: 'POST', path: '/account/profile' })).toMatchObject({ status: 200 })
  expect(await plugin(event(peer), { method: 'PUT', path, body: { path: 'Personal/Note.md' } })).toMatchObject({ status: 200 })
  finish(ok(receipt))
  await inFlight
  const seal = await checking
  expect(seal.receipts).toEqual([{ path: 'Note.md', ...receipt }])
  call(ch.release, main, seal.id)
})

it.each(['removed', 'generation', 'root'])('review 3 refuses a binding whose %s changed before host commit', async (change) => {
  const { host, call, main, event, read } = fixture()
  const seal: OnlineLandingSeal = await call(ch.seal, main, own)
  const rows = change === 'removed' ? [] : [{ ...currentBinding,
    ...(change === 'generation' ? { generation: 5 } : { root: '/workspace/Other' }),
  }]
  read.mockResolvedValueOnce(bindingReply(rows))
  await expect(host.commitGuard(event(main), { id: seal.id, ref: own, binding: currentBinding })).resolves.toBeNull()
  call(ch.release, main, seal.id)
})

it('review 3 revokes an already checked commit guard when unbind enters before configuration is saved', async () => {
  const { host, call, main, peer, event } = fixture()
  const seal: OnlineLandingSeal = await call(ch.seal, main, own)
  const guard = await host.commitGuard(event(main), { id: seal.id, ref: own, binding: currentBinding })
  expect(guard?.()).toBe(true)
  const unbind = host.wrap('vaultsync:unbind', async () => ({ ok: true }))
  await unbind(event(peer), { bindingId: currentBinding.id })
  expect(guard?.()).toBe(false)
  call(ch.release, main, seal.id)
})

it('review 4 gives a new online View a wait receipt rather than treating the seal as a failed read', async () => {
  const { call, main, newcomer } = fixture()
  const seal: OnlineLandingSeal = await call(ch.seal, main, own)
  expect(call(ch.mounted, newcomer, own)).toEqual({ state: 'waiting', id: seal.id })
  let released = false
  const wait = call(ch.wait, newcomer, seal.id).then(() => { released = true })
  await Promise.resolve()
  expect(released).toBe(false)
  call(ch.release, main, seal.id)
  await wait
  expect(call(ch.mounted, newcomer, own)).toBeUndefined()
})

const engineLease = (result: OnlineLandingEngineLease['result'] = Promise.resolve({ state: 'sealed', receipts: [], uncertain: [] })) => ({
  result, valid: vi.fn(() => true), renew: vi.fn(async () => true), release: vi.fn(async () => {}),
})
const rest = '/amadeus/vaults/notes/file'

it.each(['busy', 'failed', 'unsupported', null] as const)('F5 rolls back the window barrier when Tangu reports %s', async (state) => {
  const engine = engineLease(Promise.resolve(state ? { state } : null))
  const attach = vi.fn(() => engine)
  const { host, call, main, peer, event } = fixture(own, attach)
  call(ch.mounted, peer, own)
  const pending = call(ch.seal, main, own)
  const { id } = peer.send.mock.lastCall![1]
  expect(attach).not.toHaveBeenCalled()
  call(ch.prepared, peer, id, true)
  await expect(pending).resolves.toBeNull()
  expect(attach).toHaveBeenCalledWith(own, id)
  expect(engine.release).toHaveBeenCalledOnce()
  expect(peer.send).toHaveBeenLastCalledWith(ch.released, id)
  expect(engine.release.mock.invocationCallOrder[0]).toBeLessThan(peer.send.mock.invocationCallOrder.at(-1)!)
  const write = host.wrap('cloudvault:fetch', async () => ok(receipt))
  await expect(write(event(peer), 'PUT', rest, { json: { path: 'Note.md' } })).resolves.toMatchObject({ status: 200 })
})

it('F5 seals Tangu after draining window writes, merges receipts, then releases Tangu before windows', async () => {
  let finishWrite!: (reply: unknown) => void
  let finishRelease!: () => void
  const engine = engineLease(Promise.resolve({ state: 'sealed',
    receipts: [{ path: 'Note.md', ...receipt, seq: 8 }, { path: '.hidden.md', ...receipt }],
    uncertain: ['Removed.md'],
  }))
  engine.release.mockImplementation(() => new Promise<void>((resolve) => { finishRelease = resolve }))
  const attach = vi.fn(() => engine)
  const { host, call, main, peer, event } = fixture(own, attach)
  call(ch.mounted, peer, own)
  const relay = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finishWrite = resolve })).mockResolvedValue(ok(receipt))
  const write = host.wrap('cloudvault:fetch', relay)
  const first = write(event(peer), 'PUT', rest, { json: { path: 'Note.md' } })
  const pending = call(ch.seal, main, own)
  const { id } = peer.send.mock.lastCall![1]
  call(ch.prepared, peer, id, true)
  await Promise.resolve()
  await expect(write(event(peer), 'PUT', rest, { json: { path: 'Other.md' } })).resolves.toMatchObject({ status: 423 })
  expect(attach).not.toHaveBeenCalled()
  finishWrite(ok(receipt))
  await first
  const sealed: OnlineLandingSeal = await pending
  expect(sealed).toMatchObject({ id, receipts: [{ path: 'Note.md', ...receipt, seq: 8 }], hidden: ['.hidden.md'], uncertain: ['Removed.md'] })
  const guard = await host.commitGuard(event(main), { id, ref: own, binding: currentBinding })
  expect(engine.renew).toHaveBeenCalledOnce()
  expect(guard?.()).toBe(true)
  const releasing = call(ch.release, main, id)
  expect(guard?.()).toBe(false)
  expect(peer.send).not.toHaveBeenCalledWith(ch.released, id)
  await expect(write(event(peer), 'PUT', rest, { json: { path: 'Late.md' } })).resolves.toMatchObject({ status: 423 })
  finishRelease()
  await releasing
  expect(peer.send).toHaveBeenCalledWith(ch.released, id)
})

it('F5 releases Tangu when its seal request stalls, and ignores its late success', async () => {
  let answer!: (reply: Awaited<OnlineLandingEngineLease['result']>) => void
  const engine = engineLease(new Promise((resolve) => { answer = resolve }))
  const { call, main, host, event } = fixture(own, () => engine)
  await expect(call(ch.seal, main, own)).resolves.toBeNull()
  expect(engine.release).toHaveBeenCalledOnce()
  answer({ state: 'sealed', receipts: [], uncertain: [] })
  await expect(host.wrap('cloudvault:fetch', async () => ok(receipt))(event(main), 'PUT', rest, { json: { path: 'Note.md' } }))
    .resolves.toMatchObject({ status: 200 })
})

it('F5 drops both barriers when Tangu cannot renew before committing the switch', async () => {
  const engine = engineLease()
  const { host, call, main, peer, event } = fixture(own, () => engine)
  call(ch.mounted, peer, own)
  const waiting = call(ch.seal, main, own)
  const { id } = peer.send.mock.lastCall![1]
  call(ch.prepared, peer, id, true)
  await waiting
  engine.renew.mockResolvedValueOnce(false)
  await expect(host.commitGuard(event(main), { id, ref: own, binding: currentBinding })).resolves.toBeNull()
  expect(engine.release).toHaveBeenCalledOnce()
  expect(peer.send).toHaveBeenCalledWith(ch.released, id)
})

it('F5 releases the engine when the cutover exceeds its deadline', async () => {
  const engine = engineLease()
  const { host, call, main, event } = fixture(own, () => engine, undefined, 25)
  const { id } = await call(ch.seal, main, own)
  await call(ch.wait, main, id)
  expect(engine.release).toHaveBeenCalledOnce()
  await expect(host.commitGuard(event(main), { id, ref: own, binding: currentBinding })).resolves.toBeNull()
})

it.each(['same engine', 'restarted engine', 'unknown at tracking'] as const)('G4c review 5 anchors the confirmation ledger at tracking (%s)', async (state) => {
  const first = {}
  let instance: object | null = state === 'unknown at tracking' ? null : first
  const attach = vi.fn(() => engineLease())
  const { host, call, main, peer, event } = fixture(own, attach, undefined, undefined, () => instance)
  const attempt = { libraryId: own.libraryId, bindingId: currentBinding.id, root: currentBinding.root }
  call(ch.track, peer, attempt)
  if (state !== 'same engine') instance = {}
  // A second notification for the same download cannot rebase its ledger.
  call(ch.track, peer, attempt)
  const start = call(ch.seal, main, own, attempt)
  if (state !== 'same engine') {
    await expect(start).resolves.toBeNull()
    expect(attach).not.toHaveBeenCalled()
  } else {
    const sealed = await start
    expect(sealed).toMatchObject({ receipts: [] })
    expect(attach).toHaveBeenCalledOnce()
    instance = {}
    await expect(host.commitGuard(event(main), { id: sealed.id, ref: own, binding: currentBinding })).resolves.toBeNull()
    await call(ch.release, main, sealed.id)
  }
})
