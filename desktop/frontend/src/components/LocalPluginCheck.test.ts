// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocaleProvider, setLocaleGlobal } from '../i18n'
import { LocalPluginCheck, readLocalInventory } from './LocalPluginCheck'
import { PluginsTab } from './PluginsTab'
import { EnginePluginSettingsHostPage } from './PluginSettingsHost'
import * as backend from '../services/backendService'
import type { TanguDesktopConfig } from '../types'
import { readPluginRuntime } from '../services/engine/pluginRuntime'

vi.mock('./PluginSettingsPage', () => ({ PluginSettingsPage: () => null }))

const local = vi.hoisted(() => ({
  mode: 'managed',
  target: { base: 'http://127.0.0.1:1234', via: 'local', headers: vi.fn(async () => ({})) },
}))
vi.mock('../services/engine/targets', async original => ({
  ...await original<typeof import('../services/engine/targets')>(),
  homeTarget: () => local.target, hostDesktopMode: () => local.mode,
}))

const engine = { slug: 'folder', id: 'worker', version: '2' }
const runtime = { ...engine, source: 'plugin', state: 'active', diskVersion: '2', loadedVersion: '1', comparison: 'different', needsRestart: true }
const response = (over = {}) => Response.json({ runtime: { ...runtime, ...over } })
const fetchLocal = vi.fn<typeof fetch>()
const installed = vi.fn(async () => ({ plugin: [engine], 'amadeus-plugin': [{ ...engine, id: 'reader' }] }))
let host: HTMLElement, root: Root
const mount = (engineOnly = true) => act(async () => root.render(React.createElement(LocaleProvider, {
  children: React.createElement(LocalPluginCheck, { slug: engine.slug, engineOnly }),
})))
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  local.mode = 'managed'
  local.target.base = 'http://127.0.0.1:1234'
  local.target.via = 'local'
  vi.stubGlobal('fetch', fetchLocal.mockReset())
  vi.stubGlobal('tangu', { marketInstalled: installed.mockClear() })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('reads the standalone engine without a renderer bridge and ignores a stale response after focus', async () => {
  let release!: (r: Response) => void
  fetchLocal.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    .mockResolvedValueOnce(response({ loadedVersion: '2', comparison: 'same', needsRestart: false }))
    .mockResolvedValueOnce(response())
  await mount()
  expect(fetchLocal).toHaveBeenCalledWith('http://127.0.0.1:1234/agent/plugins/worker/runtime', expect.objectContaining({ redirect: 'error' }))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await act(async () => { release(response()) })
  expect(host.textContent).toContain('引擎已加载 2')
  expect(host.textContent).not.toContain('需重启')
  await act(async () => { window.dispatchEvent(new Event('forsion:plugin-runtime-changed')) })
  expect(host.textContent).toContain('本机安装 2')
  expect(host.textContent).toContain('引擎已加载 1')
  expect(host.textContent).toContain('需重启助理引擎')
  expect(host.textContent).toContain('功能未验证')
})

it('binds bundled components by host directory, hides inactive versions and keeps read failures unknown', async () => {
  vi.stubGlobal('amadeus', { inspectLocalPlugins: async () => [{ id: 'reader', dir: 'folder', version: '2', bundle: { dir: 'folder', enginePlugins: ['worker'] } }] })
  fetchLocal.mockResolvedValueOnce(response({ source: 'bundle', slug: 'another' }))
    .mockResolvedValueOnce(response({ source: 'bundle', state: 'failed', needsRestart: false }))
    .mockResolvedValueOnce(response({ source: 'bundle', diskVersion: '7', loadedVersion: '6' }))
    .mockResolvedValueOnce(new Response('', { status: 401 }))
  await mount(false)
  const retry = () => act(async () => { host.querySelector('button')!.click() })
  expect(host.textContent).toContain('本机引擎状态未确认')
  await retry()
  expect(host.textContent).toContain('引擎插件加载失败')
  expect(host.textContent).not.toContain('引擎已加载')
  await retry()
  expect(host.textContent).toContain('本机安装 7')
  expect(host.textContent).toContain('引擎已加载 6')
  await retry()
  expect(host.textContent).toContain('本机引擎状态未确认')
  expect(host.textContent).not.toContain('引擎已加载')
})

it('uses only read-only mobile inventory, including on resume, and never checks a remote engine', async () => {
  const scan = vi.fn(async () => [{ id: 'reader', dir: 'folder', version: '2' }])
  vi.stubGlobal('amadeus', { inspectLocalPlugins: scan })
  vi.stubGlobal('tangu', { mobile: true, marketInstalled: installed })
  await mount(false)
  expect(host.textContent).toContain('引擎部分不适用')
  scan.mockRejectedValueOnce(new Error('unavailable'))
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(host.textContent).toContain('暂时无法核对本机安装记录')
  vi.stubGlobal('tangu', { mobile: true })
  expect((await readLocalInventory()).plugins[0].slug).toBe('folder')
  expect(installed).not.toHaveBeenCalled()
  expect(fetchLocal).not.toHaveBeenCalled()
})

it('never probes external engines, cloud, mobile or unit pages, even when their endpoint looks local', async () => {
  const check = () => readPluginRuntime('worker', 'folder', 'plugin', new AbortController().signal)
  local.mode = 'external'
  await check()
  local.mode = 'managed'
  local.target.base = 'https://example.invalid'
  await check()
  local.target.base = 'http://127.0.0.1:1234'
  local.target.via = 'cloud'
  await check()
  local.target.via = 'local'
  vi.stubGlobal('tangu', { unitPage: true })
  await check()
  vi.stubGlobal('tangu', { mobile: true })
  await check()
  expect(fetchLocal).not.toHaveBeenCalled()
})

it.each(['list', 'settings'])('announces an engine disable from %s only after the host accepts it', async view => {
  const send = vi.fn()
  vi.stubGlobal('tangu', { requestMainAction: send })
  const pl: backend.PluginInfo = { id: 'worker', name: 'Worker', description: '', enabled: true, source: 'folder', scopes: ['global'], settings: null }
  const toggle = vi.spyOn(backend, 'setPluginEnabled').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: true, enabled: false })
  const props = { plugins: [pl], onReload: vi.fn() }
  const children = view === 'list'
    ? React.createElement(PluginsTab, { ...props, cfg: {} as TanguDesktopConfig, onOpenSettings: vi.fn() })
    : React.createElement(EnginePluginSettingsHostPage, { ...props, plugin: pl, agents: [] })
  await act(async () => root.render(React.createElement(LocaleProvider, { children })))
  const click = () => act(async () => { host.querySelector<HTMLButtonElement>('[role="switch"]')!.click() })
  await click()
  expect(send).not.toHaveBeenCalledWith('extensions-changed', expect.anything())
  await click()
  expect(toggle).toHaveBeenCalledWith(local.target, 'worker', false)
  expect(props.onReload).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] }))
})

it('updates an open engine card on a peer disable without focus or a renderer plugin host', async () => {
  let receive!: (action: string, payload: string) => void
  vi.stubGlobal('tangu', { marketInstalled: installed, onMainAction: (fn: typeof receive) => { receive = fn; return () => {} } })
  fetchLocal.mockResolvedValueOnce(response()).mockResolvedValueOnce(response({ state: 'inactive', needsRestart: false }))
  await mount()
  expect(host.textContent).toContain('引擎已加载 1')
  await act(async () => { receive?.('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] })) })
  expect(host.textContent).toContain('引擎插件未运行')
  expect(host.textContent).not.toContain('引擎已加载')
})
