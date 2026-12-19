// @vitest-environment happy-dom
// 主页插件卡的取数生命周期(评审 11-07):超时要自己结算、卡重新挂上要重拿。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clampTier, invalidatePluginWidget, providePluginWidget, resetPluginWidgetsForTest, revokePluginWidgets, usePluginWidgetData, type PluginWidgetData } from './pluginWidgets'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
let seen: PluginWidgetData = { status: 'none' }
function Probe({ size = 'm' as const }: { size?: 's' | 'm' | 'l' }) { seen = usePluginWidgetData('p', 'w', { size, surface: 'dashboard' }); return null }
const mount = (size?: 's' | 'm' | 'l') => act(() => root.render(h(Probe, { size })))
const unmount = () => act(() => root.render(null))
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetPluginWidgetsForTest()
  vi.useRealTimers()
})

it('a provider that never settles and ignores the signal still ends as an error after 10 s', async () => {
  providePluginWidget('p', 'w', () => new Promise(() => {}))
  mount()
  await flush()
  expect(seen.status).toBe('loading')
  await act(async () => { vi.advanceTimersByTime(10_000) })
  await flush()
  expect(seen.status).toBe('error')
})

it('remounting the card refetches instead of showing the old rows forever', async () => {
  let n = 0
  const fn = vi.fn(() => [{ title: `v${++n}` }])
  providePluginWidget('p', 'w', fn)
  mount()
  await flush()
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('v1')
  unmount()
  vi.advanceTimersByTime(6_000)
  mount()
  await flush()
  expect(fn).toHaveBeenCalledTimes(2)
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('v2')
  // 几秒内反复挂卸(换断点)不重复拿
  unmount()
  mount()
  await flush()
  expect(fn).toHaveBeenCalledTimes(2)
})

it('the provider gets { size, surface }; another size is its own fetch, a provide reruns only what is shown', async () => {
  const fn = vi.fn((p: { size: string }) => [{ title: p.size }])
  providePluginWidget('p', 'w', fn)
  mount('s')
  await flush()
  expect(fn).toHaveBeenLastCalledWith({ size: 's', surface: 'dashboard' }, expect.anything())
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('s')
  mount('l')
  await flush()
  expect(fn).toHaveBeenLastCalledWith({ size: 'l', surface: 'dashboard' }, expect.anything())
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('l')
  const g = vi.fn((p: { size: string }) => [{ title: 'g' + p.size }])
  providePluginWidget('p', 'w', g) // 插件重载:只重拿还挂着的那份(l),不拿已卸下的 s
  await flush()
  expect(g).toHaveBeenCalledTimes(1)
  expect(g).toHaveBeenCalledWith({ size: 'l', surface: 'dashboard' }, expect.anything())
})

it('a provider queued for the next tick does not run once the plugin is revoked', async () => {
  const fn = vi.fn(() => [{ title: 'x' }])
  mount()
  providePluginWidget('p', 'w', fn) // 卡已挂着:立刻排一次
  revokePluginWidgets('p') // 同一拍里停用
  await flush()
  expect(fn).not.toHaveBeenCalled()
})

it('registering the same function twice: the older dispose handle does not remove the newer registration', async () => {
  const fn = vi.fn(() => [{ title: 'same' }])
  const off1 = providePluginWidget('p', 'w', fn)
  providePluginWidget('p', 'w', fn)
  off1()
  mount()
  await flush()
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('same')
})

it('invalidate while a size is off screen cancels its request, so late rows do not refill the cache', async () => {
  let release: (v: unknown) => void = () => {}
  let n = 0
  providePluginWidget('p', 'w', (_p, { signal }) => (++n === 1 ? new Promise((r) => { release = r; signal.addEventListener('abort', () => {}) }) : [{ title: 'fresh' }]))
  mount('s')
  await flush()
  unmount() // 小档那份还在飞
  invalidatePluginWidget('p', 'w')
  release([{ title: 'stale' }])
  await flush()
  mount('s')
  await flush()
  expect(seen.status === 'ok' && seen.list.rows[0].title).toBe('fresh')
})

it('clampTier picks the nearest supported size', () => {
  expect(clampTier('m', ['s', 'l'])).toBe('l')
  expect(clampTier('m', ['s'])).toBe('s')
  expect(clampTier('l', ['s', 'm'])).toBe('m')
  expect(clampTier('s', ['s', 'm', 'l'])).toBe('s')
})
