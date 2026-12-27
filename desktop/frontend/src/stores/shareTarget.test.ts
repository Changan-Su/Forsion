// @vitest-environment happy-dom
/** 眼前这一篇对着云端的哪一份:三种路线各走各的,查不准时不给位置。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi, UseBoundStore } from 'zustand'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ use: null as never as UseBoundStore<StoreApi<Page>> }))
type Page = { vaultRoot: string | null; onlineVault: object | null; vaultSurface?: string; vaultSide?: string }
const local = vi.hoisted(() => ({ locate: vi.fn(), verify: vi.fn(), changed: [] as Array<() => void> }))
const online = vi.hoisted(() => ({ locate: vi.fn() }))
vi.mock('@amadeus/store/pageStore', async () => {
  const { create: make } = await import('zustand')
  page.use = make(() => ({ vaultRoot: '/lib', onlineVault: null, vaultSide: 'local' })) as never
  return { usePageStore: page.use }
})
vi.mock('../../../../web/src/amadeus/cloudBridge', () => ({ activeCloudFileLocation: online.locate }))
vi.mock('../sync/v2/mode', async () => ({ useSyncMode: (await import('zustand')).create(() => ({ mode: 'full' })) }))
vi.mock('../sync/vaultSyncStore', async () => ({ useVaultSyncRaw: (await import('zustand')).create(() => ({ v2: null })) }))
vi.mock('./sharedVaultStore', async () => ({ useSharedVault: (await import('zustand')).create(() => ({ onlineReceived: null })) }))
// 旧注册表里留着接手前的路径
vi.mock('./entrySyncStore', async () => ({ useEntrySync: (await import('zustand')).create(() => ({ vaults: ['stale'] })), cloudPathFor: (_v: unknown, _r: unknown, _k: unknown, p: string) => `Before takeover/${p}` }))
vi.mock('../services/desktopShare', () => {
  class ShareStopError extends Error { constructor(readonly stop: string) { super(stop) } }
  return {
    ShareStopError, shareStopOf: (e: unknown) => (e instanceof ShareStopError ? e.stop : null), locateLocal: local.locate,
    localShare: (root: string, path: string, at: object, changed: () => void) => { local.changed.push(changed); return { actions: { tag: 'local', root, path, at }, verify: local.verify } },
    onlineShare: (locate: () => unknown) => ({ actions: { tag: 'online', locate } }),
  }
})
const { useCanShare, useShareTarget } = await import('./shareTarget')
const { ShareStopError } = await import('../services/desktopShare')
const { useSyncMode } = await import('../sync/v2/mode')
const { useVaultSyncRaw } = await import('../sync/vaultSyncStore')
const { useSharedVault } = await import('./sharedVaultStore')

let host: HTMLDivElement, root: Root
let seen: ReturnType<typeof useShareTarget>, can: boolean
const AT = { vaultId: 'v2', path: 'Folder/A.md', fileId: 'file-1' }
const status = (over: object = {}) => ({ bindings: [{ id: 'b', state: 'active', status: { held: 0 }, lastRound: { endedAt: 1 }, ...over }] })
function Probe({ path }: { path: string }): null { seen = useShareTarget(path); can = useCanShare(); return null }
const render = (path = 'A.md') => act(async () => root.render(React.createElement(Probe, { path })))
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  page.use.setState({ vaultRoot: '/lib', onlineVault: null, vaultSide: 'local', vaultSurface: undefined })
  useSyncMode.setState({ mode: 'full', error: undefined }); useVaultSyncRaw.setState({ v2: status() as never }); useSharedVault.setState({ onlineReceived: null })
  local.locate.mockReset().mockResolvedValue(AT); online.locate.mockReset(); local.changed.length = 0
  window.amadeusCollab = { tag: 'legacy' } as never; window.tangu = { cloudInvoke: vi.fn() } as never
  host = document.createElement('div'); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); delete window.amadeusCollab; delete (window as { tangu?: unknown }).tangu; vi.useRealTimers(); vi.unstubAllGlobals() })

it('完整同步的本机库:位置取自同步账,旧注册表里的路径不用', async () => {
  await render()
  expect(local.locate).toHaveBeenCalledExactlyOnceWith('/lib', 'A.md')
  expect(seen.target).toMatchObject({ kind: 'ready', vaultId: 'v2', path: 'Folder/A.md', api: { tag: 'local' } })
})
it('查不准时给出原因,不给位置;查询失败也一样', async () => {
  for (const [error, why] of [[new ShareStopError('held' as never), 'held'], [new ShareStopError('outdated' as never), 'outdated'], [new Error('boom'), 'failed']] as const) {
    local.locate.mockRejectedValueOnce(error)
    await render(`${why}.md`)
    expect(seen.target).toEqual({ kind: 'stopped', why })
  }
})
it('正在同步时自动重查', async () => {
  local.locate.mockRejectedValueOnce(new ShareStopError('syncing' as never))
  await render()
  expect(seen.target).toEqual({ kind: 'stopped', why: 'syncing' })
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(seen.target).toMatchObject({ kind: 'ready', path: 'Folder/A.md' })
})
it('又跑完一轮就重查:位置没变时留着原来那份,停下来了就停手,碰上正在同步不闪', async () => {
  await render()
  const first = seen.target
  await act(async () => useVaultSyncRaw.setState({ v2: status({ lastRound: { endedAt: 2 } }) as never }))
  expect(local.locate).toHaveBeenCalledTimes(2)
  expect(seen.target).toBe(first)
  local.locate.mockRejectedValueOnce(new ShareStopError('syncing' as never))
  await act(async () => useVaultSyncRaw.setState({ v2: status({ lastRound: { endedAt: 3 } }) as never }))
  expect(seen.target).toBe(first)
  local.locate.mockRejectedValueOnce(new ShareStopError('stopped' as never))
  await act(async () => useVaultSyncRaw.setState({ v2: status({ paused: true }) as never }))
  expect(seen.target).toEqual({ kind: 'stopped', why: 'stopped' })
})
it('云端换成了另一个文件、换了账号:换一份新的', async () => {
  await render()
  const first = seen.target
  local.locate.mockResolvedValue({ ...AT, fileId: 'file-2' })
  await act(async () => seen.recheck())
  const second = seen.target
  expect(second).not.toBe(first)
  await act(async () => local.changed.at(-1)!())
  expect(seen.target).not.toBe(second)
})
it('换到另一篇的那一下不沿用上一篇的位置', async () => {
  await render()
  local.locate.mockReturnValue(new Promise(() => {}))
  await render('B.md')
  expect(seen.target).toEqual({ kind: 'checking' })
})
it('桌面在线打开的库:位置由在线库的桥给;别人共享来的不给入口', async () => {
  const ref = { account: 'a', libraryId: 'l', vaultId: 'v3' }
  page.use.setState({ onlineVault: ref })
  online.locate.mockResolvedValue({ vaultId: 'v3', path: 'X/A.md' })
  await render()
  expect(seen.target).toMatchObject({ kind: 'ready', vaultId: 'v3', path: 'X/A.md', api: { tag: 'online' } })
  expect(local.locate).not.toHaveBeenCalled()
  expect(can).toBe(true)
  await act(async () => useSharedVault.setState({ onlineReceived: { ref, items: [] } as never }))
  expect(can).toBe(false)
})
it('还没问出同步模式时先等;读不出同步记录时停手', async () => {
  useSyncMode.setState({ mode: 'unknown' })
  await render()
  expect(seen.target).toEqual({ kind: 'checking' })
  await act(async () => useSyncMode.setState({ mode: 'unreadable' }))
  expect(seen.target).toEqual({ kind: 'stopped', why: 'stopped' })
  expect(local.locate).not.toHaveBeenCalled()
})
it('网页、手机和旧同步:照旧翻路径、用 window.amadeusCollab', async () => {
  delete (window as { tangu?: unknown }).tangu
  page.use.setState({ vaultSurface: 'online', vaultRoot: 'cloud://x' }); useSyncMode.setState({ mode: 'unknown' })
  await render()
  expect(seen.target).toMatchObject({ kind: 'ready', path: 'Before takeover/A.md', api: { tag: 'legacy' } })
  page.use.setState({ vaultSurface: undefined, vaultRoot: '/lib' }); useSyncMode.setState({ mode: 'legacy' })
  await render()
  expect(seen.target).toMatchObject({ kind: 'ready', api: { tag: 'legacy' } })
  expect(local.locate).not.toHaveBeenCalled()
})
