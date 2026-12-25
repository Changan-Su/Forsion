// @vitest-environment happy-dom
/** 分享卡在不能共享 / 发布时写什么、给什么按钮;建到一半发现不能建时也一样。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ toast: vi.fn(), open: vi.fn(), recheck: vi.fn(), target: { kind: 'checking' } as unknown }))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ toast: h.toast }) } }))
vi.mock('@amadeus/store/pageStore', () => ({ flushAllScopes: vi.fn(), usePageStore: (pick: (s: unknown) => unknown) => pick({ vaultRoot: '/lib', vaultSide: 'local' }) }))
vi.mock('../stores/entrySyncStore', () => ({ useEntrySync: (pick: (s: unknown) => unknown) => pick({ vaults: [] }), isSyncedEntry: () => false }))
vi.mock('../stores/shareTarget', () => ({ useShareTarget: () => ({ target: h.target, recheck: h.recheck }) }))
vi.mock('./DbPublishTab', () => ({ DbPublishTab: () => null }))
vi.mock('./CloudSyncDialog', () => ({ openCloudSyncDialog: vi.fn() }))
vi.mock('../sync/v2/entries', () => ({ entryLabel: () => 'entry', runEntry: vi.fn(), useV2EntrySync: () => 'covered' }))
vi.mock('../sync/v2/mode', () => ({ useLegacySync: () => false }))
vi.mock('../sync/v2/openSyncSettings', () => ({ openSyncSettings: h.open }))
vi.mock('@lcl/engine', () => ({ OverlayAt: ({ children }: { children: React.ReactNode }) => React.createElement('section', null, children) }))
const { ShareCard } = await import('./ShareCard')
const { ShareStopError } = await import('../services/desktopShare')

const onClose = vi.fn()
const createPublish = vi.fn(), verify = vi.fn()
const api = { pageShare: async () => ({ share: null, quota: { collab: 2, publish: 3 } }), publishes: async () => ({ shares: [], quota: { collab: 2, publish: 3 } }), createPublish }
let host: HTMLDivElement, root: Root
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  for (const f of [h.toast, h.open, h.recheck, onClose, createPublish, verify]) f.mockReset()
  window.amadeusCollab = { publishUrl: (t: string) => t, inviteUrl: (t: string) => t } as never
  host = document.createElement('div'); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); delete window.amadeusCollab; vi.useRealTimers(); vi.unstubAllGlobals() })
const render = (path = 'sub/A.md') => act(async () => root.render(React.createElement(ShareCard, { path, anchor: { x: 0, y: 0 }, onClose, initialTab: 'publish' })))
const body = () => host.querySelector<HTMLElement>('[data-share-stop]')
const button = () => body()?.querySelector('button') ?? null

const ROOT = { root: '/lib' }
it.each([
  ['not-synced', '这一篇还没有同步到云端', '同步这篇…', { ...ROOT, path: 'sub/A.md', kind: 'page' }],
  ['remote', '这个库同步在网盘上，共享和发布只能用于蓬洲云里的库', null, null],
  ['stopped', '这个库的同步停着，云端那份可能是旧的', '同步设置…', ROOT],
  ['syncing', '正在同步，完成后就能共享', null, null],
  ['held', '这一篇两边不一样，先选留哪一份', '去处理', ROOT],
  ['outdated', '需要更新 Forsion Extend', null, null],
  ['failed', '没有查到这一篇在云端的位置', '重试', null],
  ['mismatch', '云端这个位置已经是另一个文件，没有建立链接', '重新同步', null],
] as const)('%s:写明原因,不出现共享和发布的按钮', async (why, text, label, focus) => {
  h.target = { kind: 'stopped', why }
  await render()
  expect(body()?.dataset.shareStop).toBe(why)
  expect(body()!.textContent).toContain(text)
  expect(button()?.textContent ?? null).toBe(label)
  expect(host.querySelectorAll('button')).toHaveLength(3 + (label ? 1 : 0)) // 两个页签、关闭,加这一个
  if (label) await act(async () => button()!.click())
  if (focus) { expect(h.open).toHaveBeenCalledExactlyOnceWith(focus); expect(onClose).toHaveBeenCalled() }
  else if (label) expect(h.recheck).toHaveBeenCalledOnce()
})
it('多维表点「同步这篇…」按文件加进范围', async () => {
  h.target = { kind: 'stopped', why: 'not-synced' }
  await render('T.db')
  await act(async () => button()!.click())
  expect(h.open).toHaveBeenCalledWith({ ...ROOT, path: 'T.db', kind: 'file' })
})
it('建链接时发现编号对不上:写明没有建立;重新同步后再核一次,对上了才放回发布按钮', async () => {
  h.target = { kind: 'ready', vaultId: 'v', path: 'A.md', api, verify }
  createPublish.mockRejectedValue(new ShareStopError('mismatch'))
  await render()
  const publish = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('发布到公开链接'))
  await act(async () => publish()!.click())
  expect(body()?.dataset.shareStop).toBe('mismatch')
  expect(publish()).toBeUndefined()
  expect(h.toast).not.toHaveBeenCalled()
  verify.mockRejectedValueOnce(new ShareStopError('mismatch')).mockResolvedValueOnce(undefined)
  await act(async () => button()!.click())
  expect(body()?.dataset.shareStop).toBe('mismatch')
  await act(async () => button()!.click())
  expect(body()).toBeNull()
  expect(publish()).toBeTruthy()
})
it('建链接时还在同步:过几秒自己再核一次', async () => {
  h.target = { kind: 'ready', vaultId: 'v', path: 'A.md', api, verify }
  createPublish.mockRejectedValueOnce(new ShareStopError('syncing')); verify.mockResolvedValue(undefined)
  await render()
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('发布到公开链接'))!.click())
  expect(body()?.dataset.shareStop).toBe('syncing')
  await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
  expect(verify).toHaveBeenCalledOnce()
  expect(body()).toBeNull()
})
it('停手以后云端那一份换了编号:上一次的原因不再留着', async () => {
  h.target = { kind: 'ready', vaultId: 'v', path: 'A.md', api, verify }
  createPublish.mockRejectedValueOnce(new ShareStopError('mismatch'))
  await render()
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('发布到公开链接'))!.click())
  expect(body()?.dataset.shareStop).toBe('mismatch')
  h.target = { kind: 'ready', vaultId: 'v', path: 'A.md', api: { ...api }, verify }
  await render()
  expect(body()).toBeNull()
})
