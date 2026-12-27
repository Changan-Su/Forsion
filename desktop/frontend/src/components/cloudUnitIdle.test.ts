// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askCloudPage, CLOUD_UNIT_ASK_MS, CLOUD_UNIT_AWAY_MS, CLOUD_UNIT_CHECK_MS, CLOUD_UNIT_RETRY_MAX_MS, CLOUD_UNIT_RETRY_MS } from './cloudUnitIdle'
import { leaveUnitRemote, openCloudUnit, openSharedUnit, UnitRemoteSurface, useUnitRemote } from './UnitSwitcher'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const URL_ = 'https://own.unit.example/api/units/own/proxy/web/'
const ENGINE = 'https://own.unit.example/api/units/own/proxy/engine/agent/'
const own = { id: 'own', webUrl: URL_ }
let root: Root
let host: HTMLElement
/** What the page reports about the Unit behind it. */
let answer: () => unknown
let asked: number
/** Everything the page and the main process were told, in order. */
let log: string[]
let audible: boolean
/** What the main process says to a request to set or remove the mark. */
let reply: (background: boolean) => boolean

const page = (): HTMLElement | null => document.querySelector('webview')
const run = (f: () => void): Promise<void> => act(async () => { f() })
const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const leave = async (ms: number): Promise<void> => { await run(leaveUnitRemote); await pass(ms) }

beforeEach(async () => {
  vi.useFakeTimers()
  answer = () => 'idle'
  asked = 0
  log = []
  audible = false
  reply = () => true
  ;(window as unknown as { tangu: unknown }).tangu = {
    unitsBindFrame: async () => ({ ok: true, url: URL_ }),
    unitsPageBackground: async (i: { webContentsId: number; background: boolean }) => { log.push(`${i.webContentsId} ${i.background ? 'background' : 'normal'}`); return reply(i.background) },
  }
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  proto.getWebContentsId = () => 7
  proto.isCurrentlyAudible = () => audible
  proto.executeJavaScript = async (code: string) => {
    if (code.startsWith('void fetch(')) { log.push('nudge'); return undefined }
    asked++
    return await answer()
  }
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
  it('is marked after five minutes away, not a moment before, and its page stays', async () => {
    await run(() => openCloudUnit(own))
    const before = page()
    await leave(CLOUD_UNIT_AWAY_MS - 1)
    expect(log).toEqual([])
    await pass(1)
    expect(log).toEqual(['7 background'])
    await pass(CLOUD_UNIT_AWAY_MS * 100)
    expect(new Set(log)).toEqual(new Set(['7 background']))
    expect(page()).toBe(before)
  })

  it('is left alone while it is on screen, however long', async () => {
    await run(() => openCloudUnit(own))
    await pass(CLOUD_UNIT_AWAY_MS * 3)
    expect([asked, log]).toEqual([0, []])
  })

  it('coming back takes the mark off first, then wakes it from the same page', async () => {
    await run(() => openCloudUnit(own))
    const before = page()
    await leave(CLOUD_UNIT_AWAY_MS)
    await run(() => openCloudUnit(own))
    expect(log).toEqual(['7 background', '7 normal', 'nudge'])
    expect(page()).toBe(before)
    await pass(CLOUD_UNIT_AWAY_MS * 3)
    expect(log).toHaveLength(3)
  })

  it('coming back in time never marks it, and the next absence counts from zero', async () => {
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS - 1000)
    await run(() => openCloudUnit(own))
    await pass(CLOUD_UNIT_AWAY_MS * 2)
    await leave(CLOUD_UNIT_AWAY_MS - 1000)
    expect(log).toEqual([])
    await pass(1000)
    expect(log).toEqual(['7 background'])
  })

  it('coming back while the question is still open does not mark it', async () => {
    let done = (_: string): void => {}
    answer = () => new Promise<string>((r) => { done = r })
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    expect(asked).toBe(1)
    await run(() => openCloudUnit(own))
    await act(async () => { done('idle'); await vi.advanceTimersByTimeAsync(CLOUD_UNIT_AWAY_MS) })
    expect(log).toEqual([])
  })

  it('is not marked while something runs there; looked at again every minute', async () => {
    answer = () => 'busy'
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS + CLOUD_UNIT_CHECK_MS * 3)
    expect([asked, log]).toEqual([4, []])
    answer = () => 'idle'
    await pass(CLOUD_UNIT_CHECK_MS)
    expect(log).toEqual(['7 background'])
  })

  it('loses the mark when something starts running there', async () => {
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    answer = () => 'busy'
    await pass(CLOUD_UNIT_CHECK_MS)
    expect(log).toEqual(['7 background', '7 normal', 'nudge'])
  })

  it('keeps the mark once the Unit is asleep or out of reach: taking it off would wake it', async () => {
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    for (const state of ['asleep', 'offline']) { answer = () => state; await pass(CLOUD_UNIT_CHECK_MS * 3) }
    expect(log).toEqual(['7 background'])
  })

  it.each([
    ['asleep', () => 'asleep'],
    ['offline', () => 'offline'],
    ['anything we do not know', () => 'fine'],
    ['nothing', () => undefined],
    ['an error', () => { throw new Error('gone') }],
    ['no answer in time', () => new Promise(() => {})],
  ])('is not marked on %s', async (_name, reply) => {
    answer = reply
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS + CLOUD_UNIT_ASK_MS + CLOUD_UNIT_CHECK_MS)
    expect(asked).toBe(2)
    expect(log).toEqual([])
  })

  const failures: Array<[string, () => boolean]> = [['refused', () => false], ['an error', () => { throw new Error('ipc') }]]

  it.each(failures)('marking that fails (%s) is tried again at the next look', async (_name, fail) => {
    reply = fail
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    expect(log).toEqual(['7 background'])
    await pass(CLOUD_UNIT_CHECK_MS)
    expect(log).toEqual(['7 background', '7 background'])
  })

  it.each(failures)('removing the mark on return is tried until it works (%s), then the Unit is woken', async (_name, fail) => {
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    log = []
    reply = fail
    await run(() => openCloudUnit(own))
    await pass(CLOUD_UNIT_RETRY_MS * 3)
    expect(log).toEqual(['7 normal', '7 normal', '7 normal'])
    reply = () => true
    await pass(CLOUD_UNIT_RETRY_MAX_MS)
    expect(log).toEqual(['7 normal', '7 normal', '7 normal', '7 normal', 'nudge'])
    await pass(CLOUD_UNIT_AWAY_MS)
    expect(log).toHaveLength(5)
  })

  it('a mark that was reported as failed is still removed on return', async () => {
    reply = (background) => !background
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    await run(() => openCloudUnit(own))
    expect(log).toEqual(['7 background', '7 normal', 'nudge'])
  })

  it('stops trying once the page is gone', async () => {
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS)
    log = []
    reply = () => false
    await run(() => useUnitRemote.setState({ target: null, active: false }))
    await pass(CLOUD_UNIT_RETRY_MAX_MS * 4)
    expect(log).toEqual(['7 normal'])
  })

  it('sound still playing there counts as in use', async () => {
    audible = true
    await run(() => openCloudUnit(own))
    await leave(CLOUD_UNIT_AWAY_MS * 2)
    expect([asked, log]).toEqual([0, []])
  })
})

it('a shared Unit and another device are left alone', async () => {
  await run(() => openSharedUnit({ id: 'team', name: 'Team', icon: null, platform: null, webUrl: URL_, shared: { group: { id: 'g', title: { zh: '组', en: 'Group' } }, enter: 'frame' } } as unknown as Parameters<typeof openSharedUnit>[0]))
  await leave(CLOUD_UNIT_AWAY_MS * 3)
  await run(() => useUnitRemote.getState().open({ key: 'mac:tunnel', name: 'Mac', url: URL_, unitId: 'mac', via: 'tunnel' }))
  await leave(CLOUD_UNIT_AWAY_MS * 3)
  expect([asked, log]).toEqual([0, []])
})

describe('the question asked inside the page', () => {
  const ask = async (replies: Record<string, [number, unknown] | Error>): Promise<[string, string[]]> => {
    const urls: string[] = []
    const fetch = vi.fn(async (url: string) => {
      const path = url.replace(ENGINE, '')
      urls.push(path)
      const r = replies[path] ?? [404, null]
      if (r instanceof Error) throw r
      return { status: r[0], json: async () => r[1] }
    })
    vi.stubGlobal('fetch', fetch)
    try { return [await askCloudPage({ executeJavaScript: async (code) => await (0, eval)(code) }, URL_), urls] } finally { vi.unstubAllGlobals() }
  }
  const ALL = 'remote/restart-status', OPEN = 'sessions?limit=500&archived=false', ARCHIVED = 'sessions?limit=500&archived=true'
  const none = [200, { sessions: [{ id: 'a', busy: false }] }] as [number, unknown]

  it('goes by the engine\'s own count where it gives one', async () => {
    expect(await ask({ [ALL]: [200, { tasks: 0, processes: 0 }] })).toEqual(['idle', [ALL]])
    expect((await ask({ [ALL]: [200, { tasks: 1, processes: 0 }] }))[0]).toBe('busy')
    expect((await ask({ [ALL]: [200, { tasks: 0, processes: 1 }] }))[0]).toBe('busy')
    expect((await ask({ [ALL]: [200, {}] }))[0]).toBe('busy')
  })

  const CMDS = 'processes', MUSE = 'special/muse/status'
  const quiet: Record<string, [number, unknown]> = {
    [ALL]: [403, null], [OPEN]: none, [ARCHIVED]: none, [CMDS]: [200, { processes: [{ status: 'exited' }] }], [MUSE]: [200, { status: { running: false } }],
  }

  it('otherwise by background commands and Muse as well', async () => {
    expect(await ask(quiet)).toEqual(['idle', [ALL, OPEN, ARCHIVED, CMDS, MUSE]])
    for (const reply of [[200, { processes: [{ status: 'exited' }, { status: 'running' }] }], [200, { processes: [{}] }], [200, {}], [404, null]] as Array<[number, unknown]>) {
      expect((await ask({ ...quiet, [CMDS]: reply }))[0]).toBe('busy')
    }
    for (const reply of [[200, { status: { running: true } }], [200, { status: {} }], [404, null]] as Array<[number, unknown]>) {
      expect((await ask({ ...quiet, [MUSE]: reply }))[0]).toBe('busy')
    }
    expect((await ask({ ...quiet, [MUSE]: [503, { code: 'UNIT_WAKING' }] }))[0]).toBe('asleep')
  })

  it('otherwise by every conversation, archived ones included', async () => {
    expect((await ask({ ...quiet, [ARCHIVED]: [200, { sessions: [{ id: 'b', busy: true }] }] }))[0]).toBe('busy')
    expect((await ask({ ...quiet, [OPEN]: [200, { sessions: [{ id: 'old engine, no such field' }] }] }))[0]).toBe('busy')
    expect((await ask({ ...quiet, [OPEN]: [500, null] }))[0]).toBe('busy')
  })

  it('tells a sleeping Unit from one that failed to answer', async () => {
    expect((await ask({ [ALL]: [503, { code: 'UNIT_WAKING' }] }))[0]).toBe('asleep')
    expect((await ask({ [ALL]: [503, { code: 'ENGINE_NOT_READY' }] }))[0]).toBe('busy')
    expect((await ask({ [ALL]: new TypeError('Failed to fetch') }))[0]).toBe('offline')
    expect((await ask({ [ALL]: new DOMException('late', 'TimeoutError') as unknown as Error }))[0]).toBe('busy')
  })
})
