// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askCloudPage, CLOUD_UNIT_ASK_MS, CLOUD_UNIT_RECHECK_MS, CLOUD_UNIT_RELEASE_MS } from './cloudUnitIdle'
import { leaveUnitRemote, openCloudUnit, openSharedUnit, UnitRemoteSurface, useUnitRemote } from './UnitSwitcher'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const URL_ = 'https://cloud.example/api/units/own/proxy/'
const own = { id: 'own', webUrl: URL_ }
let root: Root
let host: HTMLElement
/** What the page answers when asked whether it can go. */
let answer: () => unknown
let asked: number
let audible: boolean
const bind = vi.fn(async () => ({ ok: true, url: URL_ }))

const page = (): HTMLElement | null => document.querySelector('webview')
const run = (f: () => void): Promise<void> => act(async () => { f() })
const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(async () => {
  vi.useFakeTimers()
  answer = () => true
  asked = 0
  audible = false
  bind.mockClear()
  ;(window as unknown as { tangu: unknown }).tangu = { unitsBindFrame: bind }
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.getWebContentsId = () => 7
  proto.isCurrentlyAudible = () => audible
  proto.executeJavaScript = async () => { asked++; return await answer() }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(createElement(UnitRemoteSurface)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useUnitRemote.setState({ target: null, active: false })
  for (const k of ['getWebContentsId', 'isCurrentlyAudible', 'executeJavaScript']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
  delete (window as unknown as { tangu?: unknown }).tangu
  vi.useRealTimers()
})

describe('own cloud Unit left in the background', () => {
  it('is let go after five minutes away, not a moment before', async () => {
    await run(() => openCloudUnit(own))
    expect(page()?.getAttribute('src')).toBe(URL_)
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS - 1)
    expect(page()).not.toBeNull()
    await pass(1)
    expect(page()).toBeNull()
    expect(useUnitRemote.getState()).toMatchObject({ target: null, active: false })
  })

  it('stays while it is on screen, however long', async () => {
    await run(() => openCloudUnit(own))
    await pass(CLOUD_UNIT_RELEASE_MS * 3)
    expect(page()).not.toBeNull()
    expect(asked).toBe(0)
  })

  it('coming back in time finds the same page, and the next absence counts from zero', async () => {
    await run(() => openCloudUnit(own))
    const before = page()
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS - 1000)
    await run(() => openCloudUnit(own))
    await pass(CLOUD_UNIT_RELEASE_MS * 2)
    expect(page()).toBe(before)
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS - 1000)
    expect(page()).toBe(before)
    await pass(1000)
    expect(page()).toBeNull()
  })

  it('coming back while the page is still saving keeps it', async () => {
    let done = (_: boolean): void => {}
    answer = () => new Promise<boolean>((r) => { done = r })
    await run(() => openCloudUnit(own))
    const before = page()
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS)
    expect(asked).toBe(1)
    await run(() => openCloudUnit(own))
    await act(async () => { done(true); await vi.advanceTimersByTimeAsync(0) })
    expect(page()).toBe(before)
  })

  it('opening it again after that loads a new page and binds it again', async () => {
    await run(() => openCloudUnit(own))
    const before = page()
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS)
    expect(bind).toHaveBeenCalledTimes(1)
    await run(() => openCloudUnit(own))
    expect(page()).not.toBeNull()
    expect(page()).not.toBe(before)
    expect(page()?.getAttribute('src')).toBe(URL_)
    expect(bind).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-unitfr-state]')).toBeNull()
  })

  it('stays while something in it cannot be cut short; the full wait starts once that is over', async () => {
    answer = () => false
    await run(() => openCloudUnit(own))
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS * 4)
    expect(page()).not.toBeNull()
    answer = () => true
    await pass(CLOUD_UNIT_RECHECK_MS)
    await pass(CLOUD_UNIT_RELEASE_MS - CLOUD_UNIT_RECHECK_MS)
    expect(page()).not.toBeNull()
    await pass(CLOUD_UNIT_RECHECK_MS)
    expect(page()).toBeNull()
  })

  it.each([
    ['an older page that does not know the question', () => undefined],
    ['anything that is not exactly true', () => 'true'],
    ['an error', () => { throw new Error('gone') }],
    ['no answer in time', () => new Promise(() => {})],
  ])('stays on %s', async (_name, reply) => {
    answer = reply
    await run(() => openCloudUnit(own))
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS + CLOUD_UNIT_ASK_MS)
    expect(asked).toBe(1)
    expect(page()).not.toBeNull()
    await pass(CLOUD_UNIT_RECHECK_MS)
    expect(asked).toBe(2)
  })
})

describe('everything else keeps its page', () => {
  it('a shared Unit and another device', async () => {
    await run(() => openSharedUnit({ id: 'team', name: 'Team', icon: null, platform: null, webUrl: URL_, shared: { group: { id: 'g', title: { zh: '组', en: 'Group' } }, enter: 'frame' } } as unknown as Parameters<typeof openSharedUnit>[0]))
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS * 3)
    expect(page()).not.toBeNull()
    await run(() => useUnitRemote.getState().open({ key: 'mac:tunnel', name: 'Mac', url: URL_, unitId: 'mac', via: 'tunnel' }))
    await run(leaveUnitRemote)
    await pass(CLOUD_UNIT_RELEASE_MS * 3)
    expect(page()).not.toBeNull()
    expect(asked).toBe(0)
  })
})

describe('askCloudPage', () => {
  it('sound still playing in the page = in use, without asking', async () => {
    const executeJavaScript = vi.fn(async () => true)
    expect(await askCloudPage({ executeJavaScript, isCurrentlyAudible: () => true })).toBe(false)
    expect(executeJavaScript).not.toHaveBeenCalled()
    expect(await askCloudPage({ executeJavaScript, isCurrentlyAudible: () => false })).toBe(true)
  })
})
