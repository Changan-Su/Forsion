import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { ONLINE_LANDING_IPC as ch, type OnlineLandingSeal } from '@amadeus-shared/onlineLanding'
import { createOnlineLandingHost } from './onlineLanding'

const account = 'a'.repeat(64)
const own: OnlineVaultRef = { kind: 'online', account, vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/', name: 'Notes' }
const legacy: OnlineVaultRef = { ...own, vaultId: 'default', libraryId: 'default:Amadeus/Work/', prefix: 'Amadeus/Work/', name: 'Work' }
const receipt = { fileId: 'file-id', seq: 7, hash: 'b'.repeat(64) }
const ok = (json = {}) => ({ status: 200, json })

function fixture(ref = own, canSeal = true) {
  const wc = () => Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send: vi.fn() })
  const main = wc(), peer = wc()
  const event = (sender: typeof main) => ({ sender, senderFrame: sender.mainFrame }) as unknown as IpcMainInvokeEvent
  const handlers = new Map<string, (...args: any[]) => any>()
  const host = createOnlineLandingHost({
    main: () => main as unknown as WebContents, trusted: () => true, opened: () => ref, account: () => account, canSeal: () => canSeal,
  })
  host.register({ handle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) } as unknown as IpcMain)
  const call = (channel: string, window: typeof main, ...args: unknown[]) => handlers.get(channel)!(event(window), ...args)
  return { host, main, peer, event, call }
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
  expect(peer.send).toHaveBeenCalledWith(ch.prepare, { id, ref: own })
  expect(host.canCommit(event(main), id, own)).toBe(false)
  call(ch.prepared, peer, id, true)
  await Promise.resolve()
  await expect(write(event(peer), 'PUT', '/amadeus/vaults/notes/file', { json: { path: 'Late.md' } })).resolves.toMatchObject({ status: 423 })
  expect(relay).toHaveBeenCalledTimes(1)
  finish(ok(receipt))
  await first
  await expect(waiting).resolves.toMatchObject({ id, receipts: [{ path: 'Note.md', ...receipt }], uncertain: [], hidden: [] })
  expect(host.canCommit(event(main), id, own)).toBe(true)
  expect(host.canCommit(event(peer), id, own)).toBe(false)
  await call(ch.release, main, id)
  expect(peer.send).toHaveBeenCalledWith(ch.released, id)
  expect(host.canCommit(event(main), id, own)).toBe(false)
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

it('F5 keeps an unconfirmed writing scope open when Tangu is not covered', async () => {
  const { call, main } = fixture(own, false)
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
