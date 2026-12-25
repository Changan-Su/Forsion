// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { db } = vi.hoisted(() => ({ db: {
  version: 4, name: '报名表', columns: [{ id: 'name', name: '姓名', type: 'text' }], rows: [],
  views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'cal', name: '日程', type: 'calendar' }, { id: 'plug', name: '插件', type: 'some-plugin' }],
} }))
vi.mock('@amadeus/store/dbStore', () => {
  const state = { entries: { 'T.db': { status: 'ok', data: db } }, load: vi.fn(), flushAll: async () => {} }
  return { useDbStore: Object.assign((pick: (s: unknown) => unknown) => pick(state), { getState: () => state }) }
})
vi.mock('@amadeus/store/fileIdentity', () => ({ fileReferenceKey: () => 'T.db' }))
vi.mock('./SettingsPrimitives', () => ({ SettingsSwitch: ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) =>
  React.createElement('button', { role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, onClick: () => onChange(!checked) }) }))
vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string) => key }) }))
const { DbPublishTab } = await import('./DbPublishTab')

type Collab = NonNullable<Window['amadeusCollab']>
let host: HTMLDivElement, root: Root
let live: Array<{ token: string; vaultId: string; viewId: string; path: string; kind: 'read' | 'form'; createdAt: string }>
const toast = vi.fn(), fail = vi.fn()
const viewPublishes = vi.fn(), publishView = vi.fn(), revokeViewPublish = vi.fn()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  live = []; for (const f of [toast, fail, viewPublishes, publishView, revokeViewPublish]) f.mockReset()
  viewPublishes.mockImplementation(async () => ({ publishes: [...live], quota: { collab: 1, publish: 3 }, used: live.length ? 1 : 0 }))
  publishView.mockImplementation(async (path: string, viewId: string) => { live.push({ token: `t-${viewId}`, vaultId: 'v', viewId, path, kind: 'read', createdAt: '' }) })
  revokeViewPublish.mockImplementation(async (token: string) => { live = live.filter((p) => p.token !== token) })
  window.amadeusCollab = { viewPublishes, publishView, revokeViewPublish, publishUrl: (t: string) => `https://x.test/share/${t}` } as unknown as Collab
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.amadeusCollab; vi.unstubAllGlobals() })
const render = () => act(async () => root.render(React.createElement(DbPublishTab, { path: 'T.db', localPath: 'T.db', toast, fail })))
const sw = (name: string) => host.querySelector<HTMLButtonElement>(`[role=switch][aria-label="${name}"]`)!
const links = () => [...host.querySelectorAll('input')].map((i) => i.value)

it('一个视图一条链接,各开各的;关掉一个不影响另一个', async () => {
  await render()
  expect(links()).toEqual([])
  await act(async () => sw('全部').click())
  await act(async () => sw('日程').click())
  expect(links()).toEqual(['https://x.test/share/t-all', 'https://x.test/share/t-cal'])
  await act(async () => sw('全部').click())
  expect(revokeViewPublish).toHaveBeenCalledWith('t-all', 'v')
  expect(links()).toEqual(['https://x.test/share/t-cal'])
})
it('不能发布的视图开关按不动,写明原因', async () => {
  await render()
  expect(sw('插件').disabled).toBe(true)
  expect(host.textContent).toContain('dbpub.block.unknown-view')
})
it('视图改成发不了的类型、视图删了:链接仍列出来,关得掉', async () => {
  live = [{ token: 't1', vaultId: 'v', viewId: 'plug', path: 'T.db', kind: 'read', createdAt: '' }, { token: 't2', vaultId: 'v', viewId: 'gone', path: 'T.db', kind: 'read', createdAt: '' }]
  await render()
  expect(links()).toEqual(['https://x.test/share/t1', 'https://x.test/share/t2'])
  await act(async () => sw('插件').click())
  await act(async () => sw('dbpub.orphan').click())
  expect(revokeViewPublish.mock.calls.map((c) => c[0])).toEqual(['t1', 't2'])
  expect(links()).toEqual([])
})
it('读失败不画成没发布;旧服务端说清要更新', async () => {
  viewPublishes.mockRejectedValueOnce(new Error('net'))
  await render()
  expect(host.querySelector('[role=switch]')).toBeNull()
  expect(host.textContent).toContain('dbpub.loadFailed')
  viewPublishes.mockRejectedValueOnce(new Error('unknown collab fn: viewPublishes'))
  await act(async () => host.querySelector('button')!.click())
  expect(host.textContent).toContain('dbpub.outdated')
})
it('没发布成:开关不动,云端还没有这个视图时说等同步', async () => {
  publishView.mockRejectedValueOnce(new Error("Error invoking remote method 'collab': Error: [STALE] cloud copy differs"))
  await render()
  await act(async () => sw('全部').click())
  expect(sw('全部').getAttribute('aria-checked')).toBe('false')
  expect(toast).toHaveBeenCalledWith('dbpub.lagging', true)
})
