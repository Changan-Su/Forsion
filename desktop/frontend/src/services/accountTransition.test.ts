// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdInteraction } from './interactionLock'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
const fixture = vi.hoisted(() => ({
  side: 'cloud',
  online: null as OnlineVaultRef | null,
  flush: vi.fn(), reset: vi.fn(), retire: vi.fn(), restoreOnline: vi.fn(),
  restore: vi.fn(), initSide: vi.fn(), setState: vi.fn(),
}))
vi.mock('../amadeus/store/pageStore', () => ({
  flushAllScopes: fixture.flush,
  resetAllScopeDocs: fixture.reset,
  invalidateVaultRestore: vi.fn(),
  usePageStore: { getState: () => ({ vaultSide: fixture.side, vaultRoot: '/Notes', onlineVault: fixture.online, restoreVault: fixture.restore, initVaultSide: fixture.initSide }), setState: fixture.setState },
}))
vi.mock('../amadeus/desktopOnlineVault', () => ({ restoreDesktopOnlineAfterAccountChange: fixture.restoreOnline }))
vi.mock('../amadeus/unified/lifecycle', () => ({ retireAllUnifiedScopes: fixture.retire }))
import { installAccountTransition, onAccountWillChange } from './accountTransition'

let prepare: () => Promise<void>
let changed: (committed?: boolean) => void
let dispose: () => void
beforeEach(() => {
  vi.clearAllMocks()
  fixture.side = 'cloud'
  fixture.online = null
  document.body.inert = false
  for (const fn of [fixture.flush, fixture.restore, fixture.initSide, fixture.restoreOnline]) fn.mockResolvedValue(undefined)
  document.body.innerHTML = '<div id="root"></div>'
  window.amadeus = {} as any
  window.tangu = {
    onAuthWillChange: (cb) => { prepare = cb; return () => {} },
    onAuthChanged: (cb) => { changed = (committed) => cb({ loggedIn: true, committed }); return () => {} },
  } as typeof window.tangu
  dispose = installAccountTransition()
})
afterEach(() => { dispose(); delete window.tangu; Reflect.deleteProperty(window, 'amadeus'); document.body.innerHTML = '' })
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

it('tells in-window listeners before anything flushes, and one failing listener stops nothing', async () => {
  const order: string[] = []
  fixture.flush.mockImplementationOnce(async () => { order.push('flush') })
  const off = [onAccountWillChange(() => { throw new Error('boom') }), onAccountWillChange(() => order.push('listener'))]
  await prepare()
  off.forEach((fn) => fn())
  expect(order).toEqual(['listener', 'flush'])
})

it('flushes every editor before retiring cloud documents and acknowledging the host', async () => {
  let finish!: () => void
  fixture.flush.mockImplementationOnce(() => new Promise<void>((r) => { finish = r }))
  const pending = prepare()
  await vi.waitFor(() => expect(fixture.flush).toHaveBeenCalledWith(true))
  expect(document.body.inert).toBe(true)
  expect(fixture.retire).not.toHaveBeenCalled()
  finish()
  await pending
  expect(fixture.retire).not.toHaveBeenCalled()
  changed() // Old hosts omit the commit flag.
  await settled()
  expect(fixture.retire).toHaveBeenCalledOnce()
  expect(fixture.reset).toHaveBeenCalledOnce()
  expect(fixture.setState).toHaveBeenCalledWith(expect.objectContaining({ vaultRoot: null, pages: [] }))
  expect(fixture.restore).toHaveBeenCalledOnce()
  expect(document.body.inert).toBe(false)
})

it('preserves the public local notebook while flushing pending edits', async () => {
  fixture.side = 'local'
  await prepare()
  changed()
  await settled()
  expect(fixture.flush).toHaveBeenCalledWith(true)
  expect(fixture.reset).not.toHaveBeenCalled()
  expect(fixture.retire).not.toHaveBeenCalled()
  expect(fixture.restore).not.toHaveBeenCalled()
  expect(document.body.inert).toBe(false)
})

it('rejects failed saves and retains the document for recovery', async () => {
  fixture.flush.mockRejectedValueOnce(new Error('Disk full'))
  await expect(prepare()).rejects.toThrow('Disk full')
  expect(fixture.reset).not.toHaveBeenCalled()
  expect(fixture.retire).not.toHaveBeenCalled()
  expect(document.body.inert).toBe(false)
})

it('does not retire documents after the host cancels a slow preparation', async () => {
  let finish!: () => void
  fixture.flush.mockImplementationOnce(() => new Promise<void>((r) => { finish = r }))
  const pending = prepare()
  await vi.waitFor(() => expect(fixture.flush).toHaveBeenCalled())
  changed(false)
  finish()
  await pending
  expect(fixture.reset).not.toHaveBeenCalled()
  expect(document.body.inert).toBe(false)
})

it('drains a previous vault restore before preparing the next account switch', async () => {
  let finishRestore!: () => void
  fixture.restore.mockImplementationOnce(() => new Promise<void>((r) => { finishRestore = r }))
  await prepare()
  changed()
  await vi.waitFor(() => expect(fixture.restore).toHaveBeenCalledOnce())
  const next = prepare()
  await settled()
  expect(fixture.flush).toHaveBeenCalledTimes(1)
  finishRestore()
  await next
  expect(fixture.flush).toHaveBeenCalledTimes(2)
  expect(fixture.initSide).toHaveBeenCalledOnce()
  expect(fixture.reset).toHaveBeenCalledOnce()
  expect(document.body.inert).toBe(true)
})

const online: OnlineVaultRef = { kind: 'online', account: 'A', vaultId: 'v', libraryId: 'v', prefix: 'Amadeus/', name: 'Notes' }

it('keeps a prepared online vault mounted if the account switch did not commit', async () => {
  fixture.online = online
  await prepare()
  changed(false)
  await settled()
  expect(fixture.restoreOnline).not.toHaveBeenCalled()
  expect(fixture.reset).not.toHaveBeenCalled()
  expect(fixture.setState).not.toHaveBeenCalled()
  expect(document.body.inert).toBe(false)
})

it('passes a save acknowledgement only after this window successfully saved the same online vault', async () => {
  fixture.online = online
  await prepare()
  expect(fixture.flush).toHaveBeenCalledWith(true, { retainOnlineDb: true })
  changed(true)
  await settled()
  expect(fixture.restoreOnline).toHaveBeenLastCalledWith({ saved: online })
  fixture.flush.mockRejectedValueOnce(new Error('account_changed'))
  await expect(prepare()).rejects.toThrow('account_changed')
  changed(true)
  await settled()
  expect(fixture.restoreOnline).toHaveBeenLastCalledWith({ saved: undefined })
})

it.each([false, true])('shares the interaction lock with a vault switch (initial inert: %s)', async (initial) => {
  document.body.inert = initial
  const releaseVaultSwitch = holdInteraction()
  await prepare()
  releaseVaultSwitch()
  expect(document.body.inert).toBe(true)
  changed(false)
  await settled()
  expect(document.body.inert).toBe(initial)
})
