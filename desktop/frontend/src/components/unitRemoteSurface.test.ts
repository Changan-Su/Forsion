// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { leaveUnitRemote, openCloudUnit, UnitRemoteSurface, useUnitRemote, type UnitRemoteTarget } from './UnitSwitcher'
import { readRememberedVia } from './unitPanelModel'
import { useUnitRoster } from './unitRoster'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const lan: UnitRemoteTarget = { unitId: 'pc', name: 'PC', key: 'pc:lan', via: 'lan', url: 'http://pc.test/', remember: true }
let host: HTMLElement
let root: Root
const remote = useUnitRemote.getState
const open = (target: UnitRemoteTarget) => act(async () => { remote().open(target) })
const page = () => host.querySelector<HTMLElement>('webview')!
const failure = () => host.querySelector<HTMLElement>('[data-unitfr-state]')?.dataset.unitfrState

// Electron can commit a gateway error page and finish loading without did-fail-load.
function navigate(status: number, isMainFrame = true, url = page().getAttribute('src')): void {
  const el = page()
  el.dispatchEvent(new Event('did-start-loading'))
  el.dispatchEvent(Object.assign(new Event('did-frame-navigate'), { httpResponseCode: status, isMainFrame, url }))
  el.dispatchEvent(new Event('did-finish-load'))
}

beforeEach(async () => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(UnitRemoteSurface)))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useUnitRemote.setState({ target: null, active: false })
  useUnitRoster.getState().clear()
  localStorage.clear()
  delete (window as { tangu?: unknown }).tangu
})

it.each(['lan', 'p2p'] as const)('falls back from %s to the same device on a main-frame 502 without saving the failed route', async (via) => {
  await open({ ...lan, key: 'pc:' + via, via })
  await act(async () => navigate(502))
  expect(remote().target).toMatchObject({ unitId: 'pc', via: 'tunnel', remember: false })
  expect(page().getAttribute('src')).toMatch(/\/api\/units\/pc\/proxy\/$/)
  expect(readRememberedVia('pc')).toBeNull()
})

it('keeps the relay error visible until a retry succeeds and saves only the successful route', async () => {
  const relay: UnitRemoteTarget = { ...lan, key: 'pc:tunnel', via: 'tunnel', url: 'https://cloud.test/api/units/pc/proxy/' }
  await open(relay)
  const first = page()
  await act(async () => navigate(503))
  expect(failure()).toBe('unreachable')
  expect(remote().target).toBe(relay)
  expect(readRememberedVia('pc')).toBeNull()
  await open({ ...relay })
  await act(async () => { first.dispatchEvent(new Event('did-finish-load')) })
  expect(failure()).toBe('unreachable')
  expect(readRememberedVia('pc')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('.unitfr-fail .primary')!.click())
  expect(page()).not.toBe(first)
  await act(async () => navigate(200))
  expect(failure()).toBeUndefined()
  expect(readRememberedVia('pc')).toBe('tunnel')
})

it('does not switch on subframes, blank pages, or manually entered addresses', async () => {
  await open(lan)
  await act(async () => navigate(503, false))
  await act(async () => navigate(502, true, 'about:blank'))
  expect(remote().target).toBe(lan)
  expect(failure()).toBeUndefined()
  const addr = { key: 'addr:' + lan.url, name: 'Address', url: lan.url }
  await open(addr)
  await act(async () => navigate(502))
  expect(remote().target).toBe(addr)
  expect(failure()).toBeUndefined()
})

it('keeps a failed hidden device in the background and falls back only when reopened', async () => {
  await open(lan)
  await act(async () => leaveUnitRemote())
  await act(async () => navigate(504))
  expect(remote().active).toBe(false)
  expect(remote().target).toBe(lan)
  await open({ ...lan })
  expect(remote().target).toMatchObject({ unitId: 'pc', via: 'tunnel' })
})

it('does not carry a deferred failure to another device at the same address', async () => {
  await open(lan)
  await act(async () => leaveUnitRemote())
  await act(async () => navigate(503))
  const other = { ...lan, key: 'other:lan', unitId: 'other' }
  await open(other)
  expect(remote().target).toBe(other)
  expect(failure()).toBeUndefined()
  expect(readRememberedVia('other')).toBeNull()
})

it('cancels deferred fallback when a hidden device recovers before being reopened', async () => {
  await open(lan)
  await act(async () => leaveUnitRemote())
  await act(async () => navigate(502))
  await act(async () => navigate(200))
  await open({ ...lan })
  expect(remote().target).toEqual(lan)
  expect(failure()).toBeUndefined()
})

it('ignores a delayed error while switching addresses for the same device', async () => {
  await open(lan)
  const next = { ...lan, url: 'http://new-pc.test/' }
  await act(async () => {
    remote().open(next)
    navigate(502)
  })
  expect(remote().target).toBe(next)
  expect(failure()).toBeUndefined()
})

it('keeps a known offline device on direct retry', async () => {
  useUnitRoster.setState({ units: [{ id: 'pc', name: 'PC', platform: 'win32', icon: null, online: false }] })
  await open(lan)
  await act(async () => navigate(502))
  expect(remote().target).toBe(lan)
  expect(failure()).toBe('unreachable')
  expect(readRememberedVia('pc')).toBeNull()
})

it('keeps cloud Unit wake-up handling on 503', async () => {
  const url = 'https://cloud.test/api/units/own/proxy/web/'
  ;(window as { tangu?: unknown }).tangu = { unitsBindFrame: async () => ({ ok: true, url }) }
  await act(async () => openCloudUnit({ id: 'own', webUrl: url }))
  await act(async () => {
    Object.assign(page(), { getWebContentsId: () => 1 })
    page().dispatchEvent(new Event('did-attach'))
  })
  await act(async () => navigate(503))
  expect(failure()).toBe('waking')
})
