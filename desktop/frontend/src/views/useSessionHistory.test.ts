// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const env = vi.hoisted(() => ({ account: 0, admin: false, status: 200, reads: [] as string[], hold: null as Promise<void> | null }))
vi.mock('../services/http', () => ({
  authFetch: async (url: string) => {
    const id = /\/agent\/sessions\/([^/]+)\/messages\?/.exec(String(url))?.[1]
    if (!id) return new Response('{}', { status: 200 })
    env.reads.push(id)
    if (env.hold) await env.hold
    return env.status === 200
      ? Response.json({ messages: [{ id: `${id}-m`, role: 'user', content: 'Saved', timestamp: 1 }] })
      : Response.json({ detail: 'Session not found' }, { status: env.status })
  },
  setUnauthorizedHandler: () => {},
}))
vi.mock('../tangu/delegatedRole', async (original) => ({ ...await original<object>(), tanguDelegatedAdmin: () => env.admin }))
vi.mock('../stores/appStore', async (original) => ({ ...await original<object>(), currentAuthGeneration: () => env.account }))

const { useApp } = await import('../stores/appStore')
await import('../tangu/store/standalone')
const { resetTanguAuthScope } = await import('../tangu/store/tanguSlice')
const { bindSession, clearSessionBindings } = await import('../services/engine/targets')
const { useTargetHealth } = await import('../services/engine/health')
const { useSessionHistory } = await import('./useSessionHistory')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const initial = useApp.getState()
const toast = vi.fn()
let root: Root

function Probe({ id, preserveUnread = false }: { id: string; preserveUnread?: boolean }) {
  useSessionHistory(id, preserveUnread, id === 'pinned')
  return null
}
const open = (id: string, preserveUnread?: boolean) => act(async () => { root.render(createElement(Probe, { id, preserveUnread })) })
const connection = (connState: 'idle' | 'ok') => act(async () => { useApp.setState({ connState }) })
const messages = (id: string) => useApp.getState().messagesBySession[id]?.map((m) => m.content)

beforeEach(() => {
  Object.assign(env, { account: 0, admin: false, status: 200, reads: [], hold: null })
  resetTanguAuthScope()
  toast.mockClear()
  useApp.setState({ ...initial, tr: (k: string) => k, toast, connState: 'idle', desktopMode: 'external',
    cfg: { backendUrl: 'http://127.0.0.1:1', token: 't', modelId: '' }, messagesBySession: {}, unread: new Set(['a']) }, true)
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  clearSessionBindings()
  useTargetHealth.setState({ byKey: {} })
})

it('reads the history once the engine connects after the view mounted', async () => {
  await open('a')
  expect(env.reads).toEqual([])
  await connection('ok')
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
  expect(env.reads).toEqual(['a'])
  expect(useApp.getState().unread.has('a')).toBe(false)
})

it('neither rereads nor clears unread again when a loaded session reconnects', async () => {
  await connection('ok')
  await open('a')
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
  useApp.setState({ unread: new Set(['a']) })
  await connection('idle')
  await connection('ok')
  expect(env.reads).toEqual(['a'])
  expect(useApp.getState().unread.has('a')).toBe(true)
})

it('keeps the unread mark when the surface asks for it', async () => {
  await open('a', true)
  await connection('ok')
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
  expect(useApp.getState().unread.has('a')).toBe(true)
})

it('shares one read with the window restoring the same session', async () => {
  await open('a')
  await act(async () => {
    useApp.setState({ connState: 'ok' })
    useApp.getState().setActiveId('a')
  })
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
  expect(env.reads).toEqual(['a'])
})

it('waits for the computer the session lives on, not for this one', async () => {
  const unitId = '7f0e8a52-0000-4000-8000-00000000000a'
  bindSession('remote', { kind: 'unit', unitId })
  const load = vi.fn(async () => {})
  const health = (state: string) => act(async () => { useTargetHealth.setState({ byKey: { [`unit:${unitId}`]: { state } } } as never) })
  useApp.setState({ loadSessionHistory: load })
  await health('offline')
  await open('remote')
  load.mockClear()
  await connection('ok')
  expect(load).not.toHaveBeenCalled()
  await health('ready')
  expect(load).toHaveBeenCalledTimes(1)
})

/** 卡住第一次读取，途中发生 change，再放行。 */
const interrupt = async (change: () => void) => {
  let release!: () => void
  env.hold = new Promise((r) => { release = r })
  await open('a')
  await connection('ok')
  expect(env.reads).toEqual(['a'])
  env.hold = null
  await act(async () => { change() })
  await act(async () => { release() })
}

it('reads again when the session turns out to live on another computer mid-read', async () => {
  await interrupt(() => { bindSession('a', { kind: 'unit', unitId: '7f0e8a52-0000-4000-8000-00000000000a' }) })
  // 本机那次的结果不能用。这里没有云端地址，向那台电脑读会失败并提示，提示就是读过它的证据
  await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
  expect(env.reads).toEqual(['a'])
  expect(messages('a')).toBeUndefined()
})

it('reads a local session again when the account changes mid-read', async () => {
  useApp.setState({ desktopMode: 'managed' })
  await interrupt(() => {
    env.account++
    resetTanguAuthScope()
    useApp.setState({ connState: 'idle', historyLoading: {} })
  })
  await connection('ok')
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
  expect(env.reads).toEqual(['a', 'a'])
})

it('retries a failed read on the next connection and reports it only once', async () => {
  env.status = 500
  await connection('ok')
  await open('a')
  await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
  await connection('idle')
  await connection('ok')
  await vi.waitFor(() => expect(env.reads).toHaveLength(2))
  await vi.waitFor(() => expect(useApp.getState().historyLoading.a).toBeUndefined())
  expect(toast).toHaveBeenCalledTimes(1)
  env.status = 200
  await connection('idle')
  await connection('ok')
  await vi.waitFor(() => expect(messages('a')).toEqual(['Saved']))
})

it.each([
  ['external', []],
  ['managed', ['a']],
] as const)('after an account switch, a %s engine reads %j', async (desktopMode, expected) => {
  useApp.setState({ desktopMode })
  await open('a')
  env.account++
  await connection('ok')
  expect(env.reads).toEqual(expected)
})

it('sends nothing in a delegated admin window', async () => {
  env.admin = true
  await open('a')
  await connection('ok')
  expect(env.reads).toEqual([])
})

it.each([[404, 0], [500, 1]])('a late read failing with %i shows %i notices', async (status, notices) => {
  env.status = status
  await open('a')
  await connection('ok')
  await vi.waitFor(() => expect(useApp.getState().historyLoading.a).toBeUndefined())
  expect(env.reads).toEqual(['a'])
  expect(toast).toHaveBeenCalledTimes(notices)
})


it('checks a pinned chat for queued work after load until a stream is attached', async () => {
  await connection('ok')
  await open('pinned')
  await vi.waitFor(() => expect(messages('pinned')).toEqual(['Saved']))
  const check = vi.spyOn(useApp.getState(), 'attachSessionRuns').mockResolvedValue(undefined)
  vi.useFakeTimers()
  try {
    await open('other')
    await open('pinned')
    await act(async () => vi.advanceTimersByTimeAsync(4000))
    expect(check).toHaveBeenCalledWith('pinned')
    check.mockClear()
    await act(async () => useApp.setState({ runningBySession: { pinned: 'r' } }))
    await act(async () => vi.advanceTimersByTimeAsync(4000))
    expect(check).not.toHaveBeenCalled()
  } finally {
    check.mockRestore()
    vi.useRealTimers()
  }
})
