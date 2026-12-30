// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { db, steps } = vi.hoisted(() => ({ steps: [] as string[], db: {
  version: 4, name: '报名表', columns: [{ id: 'name', name: '姓名', type: 'text' }], rows: [],
  views: [{ id: 'all', name: '全部', type: 'table' }, { id: 'cal', name: '日程', type: 'calendar' }, { id: 'plug', name: '插件', type: 'some-plugin' }, { id: 'f', name: '问卷', type: 'form' }],
} }))
vi.mock('@amadeus/store/dbStore', () => {
  const state = { entries: { 'T.db': { status: 'ok', data: db as never } }, load: vi.fn(), flushAll: async () => { steps.push('flush') }, mutate: (_ref: string, fn: (d: never) => never) => { steps.push('mutate'); state.entries['T.db'] = { status: 'ok', data: fn(state.entries['T.db'].data) } } }
  return { useDbStore: Object.assign((pick: (s: unknown) => unknown) => pick(state), { getState: () => state }) }
})
vi.mock('@amadeus/store/formIntake', () => ({ formColumnNames: () => ({ time: '提交时间', submitter: '提交人' }) }))
vi.mock('@amadeus/store/fileIdentity', () => ({ fileReferenceKey: () => 'T.db' }))
vi.mock('./SettingsPrimitives', () => ({ SettingsSwitch: ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) =>
  React.createElement('button', { role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, onClick: () => onChange(!checked) }) }))
vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string) => key }) }))
const { DbPublishTab } = await import('./DbPublishTab')
const { useDbStore } = await import('@amadeus/store/dbStore')
import type { AmadeusViewPublish } from '../types'

type Collab = NonNullable<Window['amadeusCollab']>
let host: HTMLDivElement, root: Root
let live: AmadeusViewPublish[]
const views0 = db
const toast = vi.fn(), fail = vi.fn()
const viewPublishes = vi.fn(), publishView = vi.fn(), revokeViewPublish = vi.fn(), updateViewPublish = vi.fn()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  live = []; steps.length = 0; useDbStore.getState().entries['T.db'] = { status: 'ok', data: structuredClone(views0) } as never; for (const f of [toast, fail, viewPublishes, publishView, revokeViewPublish]) f.mockReset()
  viewPublishes.mockImplementation(async () => ({ publishes: [...live], quota: { collab: 1, publish: 3 }, used: live.length ? 1 : 0 }))
  publishView.mockImplementation(async (path: string, viewId: string) => { live.push({ token: `t-${viewId}`, vaultId: 'v', viewId, path, kind: 'read', createdAt: '' }); return live.at(-1) })
  revokeViewPublish.mockImplementation(async (token: string) => { live = live.filter((p) => p.token !== token) })
  window.amadeusCollab = { viewPublishes, publishView, revokeViewPublish, updateViewPublish, publishUrl: (t: string) => `https://x.test/share/${t}` } as unknown as Collab
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete window.amadeusCollab; vi.unstubAllGlobals() })
const render = () => act(async () => root.render(React.createElement(DbPublishTab, { collab: window.amadeusCollab as never, path: 'T.db', localPath: 'T.db', toast, fail })))
const sw = (name: string) => host.querySelector<HTMLButtonElement>(`[role=switch][aria-label="${name}"]`)!
const links = () => [...host.querySelectorAll<HTMLInputElement>('input[readonly]')].map((i) => i.value)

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
it('建链接前停手:原样交给分享卡写原因,不当成同步慢去重试,也不弹没有原因的失败', async () => {
  const { ShareStopError } = await import('../services/desktopShare')
  publishView.mockRejectedValueOnce(new ShareStopError('mismatch'))
  await render()
  await act(async () => sw('全部').click())
  expect(publishView).toHaveBeenCalledOnce()
  expect(fail.mock.calls[0][0]).toBeInstanceOf(ShareStopError)
  expect(toast).not.toHaveBeenCalled()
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
it('没发布成:开关不动;云端一直没追上时说等同步', async () => {
  vi.useFakeTimers()
  try {
    publishView.mockRejectedValue(new Error("Error invoking remote method 'collab': Error: [STALE] cloud copy differs"))
    await render()
    await act(async () => { sw('全部').click(); await vi.advanceTimersByTimeAsync(30_000) })
    expect(publishView.mock.calls.length).toBeGreaterThan(1)
    expect(sw('全部').getAttribute('aria-checked')).toBe('false')
    expect(toast).toHaveBeenCalledWith('dbpub.lagging', true)
  } finally { vi.useRealTimers() }
})
const formLive = (over: Partial<AmadeusViewPublish> = {}): AmadeusViewPublish => ({ token: 't-f', vaultId: 'v', viewId: 'f', path: 'T.db', kind: 'form', createdAt: '', state: 'open', received: 7,
  settings: { login: false, once: false, closesAt: null, max: 500, thanks: '', notify: true }, ...over })
const table = () => useDbStore.getState().entries['T.db'].data!
it('only offers link cards for public views and open forms, keeping copy and QR controls', async () => {
  const available = vi.fn(async () => ['qq'])
  window.tangu = { socialShare: { available } } as unknown as Window['tangu']
  try {
    const view = { token: 't-all', path: 'T.db', viewId: 'all', kind: 'read', createdAt: '' } as const
    live = [view, formLive(), { ...view, viewId: 'gone', token: 'deleted' }, { ...view, viewId: 'plug', token: 'unsupported' }]
    await render()
    expect(available.mock.calls).toEqual([['https://x.test/share/t-all'], ['https://x.test/share/t-f']])
    const actions = host.querySelector('[data-view="f"]')!
    for (const key of ['socialShare.title', 'dbpub.copy', 'dbpub.qr']) expect(actions.querySelector(`[aria-label="${key}"]`)).toBeTruthy()
    live = [view, formLive({ state: 'expired' })]
    await act(async () => sw('全部').click())
    expect(host.querySelector('button[aria-label="socialShare.title"]')).toBeNull()
  } finally { delete window.tangu }
})

it('发布问卷:先写死题目、补提交时间,落盘以后才建链接', async () => {
  publishView.mockImplementation(async () => { steps.push('publish'); live.push(formLive()); return formLive() })
  await render()
  await act(async () => sw('问卷').click())
  expect(steps).toEqual(['mutate', 'flush', 'publish'])
  expect(table().views!.find((v) => v.id === 'f')!.form!.fields).toEqual(['name'])
  expect(table().columns.map((c) => c.id)).toEqual(['name', 'form_time'])
  expect(links()).toContain('https://x.test/share/t-f')
})
it('停止的问卷:开关是关的,再打开走同一条;改设置按改的那一项发', async () => {
  live = [formLive({ state: 'paused' })]
  await render()
  expect(sw('问卷').getAttribute('aria-checked')).toBe('false')
  publishView.mockImplementation(async () => { live = [formLive()]; return formLive() })
  await act(async () => sw('问卷').click())
  expect(revokeViewPublish).not.toHaveBeenCalled()
  updateViewPublish.mockImplementation(async (_t: string, patch: object) => formLive({ settings: { ...formLive().settings!, ...patch } }))
  await act(async () => sw('dbpub.form.login').click())
  expect(updateViewPublish).toHaveBeenCalledWith('t-f', { login: true }, 'v')
  expect(table().columns.some((c) => c.id === 'form_user')).toBe(true)
  expect(sw('dbpub.form.once')).toBeTruthy()
})
it('连着改两项设置:一个个存,都留下;没存成的退回原来的', async () => {
  let kept = formLive().settings!
  const gates: Array<() => void> = []
  live = [formLive()]
  await render()
  updateViewPublish.mockReset().mockImplementation((_t: string, patch: object) => new Promise((ok) => gates.push(() => { kept = { ...kept, ...patch }; live = [formLive({ settings: kept })]; ok(live[0]) })))
  await act(async () => { sw('dbpub.form.notify').click(); sw('dbpub.form.login').click() })
  expect(updateViewPublish).toHaveBeenCalledTimes(1)
  expect([sw('dbpub.form.notify'), sw('dbpub.form.login')].map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'true'])
  await act(async () => gates.shift()!())
  await act(async () => gates.shift()!())
  expect(kept).toMatchObject({ notify: false, login: true })
  updateViewPublish.mockRejectedValue(new Error('offline'))
  await act(async () => sw('dbpub.form.notify').click())
  expect(fail).toHaveBeenCalled(); expect(sw('dbpub.form.notify').getAttribute('aria-checked')).toBe('false')
})

const own = (over: object = {}, features: string[] | undefined = ['fill', 'when', 'viewOwn', 'editOwn']) => formLive({ features, settings: { ...formLive().settings!, viewOwn: false, editOwn: false, ...over } })
const off = (key: string) => sw(`dbpub.form.${key}`).disabled
const isOn = (key: string) => sw(`dbpub.form.${key}`).getAttribute('aria-checked') === 'true'
it('看、改自己的回答:前一个没开就按不动,原因只写一次;依次打开', async () => {
  live = [own()]
  updateViewPublish.mockReset().mockImplementation(async (_t: string, patch: object) => { live = [own({ ...live[0].settings, ...patch })]; return live[0] })
  await render()
  expect([off('viewOwn'), off('editOwn')]).toEqual([true, true])
  expect(host.textContent!.split('dbpub.form.ownNeedsLogin').length).toBe(2)
  await act(async () => sw('dbpub.form.login').click())
  expect([off('viewOwn'), off('editOwn')]).toEqual([false, true])
  expect(host.textContent).not.toContain('dbpub.form.ownNeedsLogin')
  await act(async () => sw('dbpub.form.viewOwn').click())
  await act(async () => sw('dbpub.form.editOwn').click())
  expect(updateViewPublish.mock.calls.map((c) => c[1])).toEqual([{ login: true }, { viewOwn: true }, { editOwn: true }])
  expect([isOn('viewOwn'), isOn('editOwn')]).toEqual([true, true])
})
it('关登录、关查看:靠它的开关在同一次请求里一起关', async () => {
  live = [own({ login: true, viewOwn: true, editOwn: true })]
  updateViewPublish.mockReset().mockImplementation(async (_t: string, patch: object) => own({ login: true, viewOwn: true, editOwn: true, ...patch }))
  await render()
  await act(async () => sw('dbpub.form.viewOwn').click())
  expect(updateViewPublish).toHaveBeenLastCalledWith('t-f', { viewOwn: false, editOwn: false }, 'v')
  await act(async () => sw('dbpub.form.login').click())
  expect(updateViewPublish).toHaveBeenLastCalledWith('t-f', { login: false, viewOwn: false, editOwn: false }, 'v')
  expect(updateViewPublish).toHaveBeenCalledTimes(2)
  expect([isOn('viewOwn'), isOn('editOwn')]).toEqual([false, false])
})
it('服务端暂时不支持修改:已经开着的照样显示、能关,关了不能再开', async () => {
  const some = ['fill', 'when', 'viewOwn']
  live = [own({ login: true, viewOwn: true, editOwn: true }, some)]
  updateViewPublish.mockReset().mockImplementation(async (_t: string, patch: object) => { live = [own({ ...live[0].settings, ...patch }, some)]; return live[0] })
  await render()
  expect(isOn('editOwn')).toBe(true)
  expect(host.textContent).toContain('dbpub.formHintOwn'); expect(host.textContent!.replaceAll('dbpub.formHintOwn', '')).not.toContain('dbpub.formHint')
  await act(async () => sw('dbpub.form.viewOwn').click())
  expect(updateViewPublish).toHaveBeenLastCalledWith('t-f', { viewOwn: false, editOwn: false }, 'v')
  expect(sw('dbpub.form.editOwn')).toBeNull()
  expect(host.textContent).not.toContain('dbpub.formHintOwn')
})
it('服务端没有的功能不画开关,关登录也不带它的键', async () => {
  live = [own({ login: true }, ['fill', 'when', 'viewOwn'])]
  await render()
  expect(sw('dbpub.form.viewOwn')).toBeTruthy(); expect(sw('dbpub.form.editOwn')).toBeNull()
  live = [own({ login: true }, [])]
  updateViewPublish.mockReset().mockImplementation(async (_t: string, patch: object) => own({ login: true, ...patch }, []))
  await act(async () => root.unmount()); root = createRoot(host); await render()
  expect(sw('dbpub.form.viewOwn')).toBeNull()
  await act(async () => sw('dbpub.form.login').click())
  expect(updateViewPublish).toHaveBeenLastCalledWith('t-f', { login: false }, 'v')
})
