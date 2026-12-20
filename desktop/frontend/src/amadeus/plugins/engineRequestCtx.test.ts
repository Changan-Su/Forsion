// ctx.tangu.request 拼路由用的是包的**安装目录名**,不是插件 id(2026-10-13)。
// 引擎把包内引擎插件的路由挂在 `/extensions/<目录名>/<引擎插件 id>` 下(tangu-agent 的 registerScopedRoutes;
// lifecycle.test.ts 钉着),商店又按 install_slug 落目录、和清单里的 id 可以不一样 —— 以前这里拿插件 id 去拼,
// 两者不同的包(显示名「Jupyter Notebook」→ 目录 jupyter-notebook,id 是 notebook)页面调引擎那一半一律 404。
// 负对照(已实跑红):pluginStore 里改回 pluginRequestPath(pluginId, …) → 第一条红。
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import type { TanguDesktopConfig } from '../../types'

const routes: string[] = []
vi.mock('../../services/backendService', () => ({
  request: vi.fn(async (_target: unknown, route: string) => { routes.push(route); return { ok: true } }),
}))

const { usePluginStore } = await import('./pluginStore')
const { setPluginRouteHost, setTanguProbe } = await import('./tanguSeam')
type Ctx = import('./types').PluginContext

const CFG: TanguDesktopConfig = { backendUrl: 'http://t', token: 'tok', modelId: '' }

function ctxOf(id: string, bundle: { dir?: string; enginePlugins: string[] }, preinstalled = false): Ctx {
  let ref: Ctx | null = null
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id, preinstalled, name: id, version: '0', setup: (c: Ctx) => { ref = c }, bundle: { agents: [], skills: [], spaces: [], ...bundle } } as never])
  return ref!
}

beforeEach(() => {
  routes.length = 0
  setTanguProbe({
    activeModel: () => null, models: () => [], activeSpace: () => null, subscribe: () => () => {},
    waitBackend: async () => CFG, hostExecution: () => true,
    localPortrait: (slug: string | null) => slug ?? 'self',
  } as never)
})
afterEach(() => { setTanguProbe(null); setPluginRouteHost(null) })

it('isolated local routes work without registering a chat or model provider', async () => {
  setTanguProbe(null)
  const bundle = { dir: 'widget', enginePlugins: ['worker'] }
  expect(ctxOf('widget', bundle).tangu).toBeUndefined()
  let local = true
  setPluginRouteHost({
    hostExecution: () => local, hostExecutionBlock: () => local ? null : 'external-engine',
    waitBackend: async () => CFG, activeSpace: () => 'example', subscribe: () => () => {},
  })
  const ctx = ctxOf('widget', bundle)
  expect(ctx.tangu?.activeModel()).toBeNull()
  expect(ctx.tangu?.models()).toEqual([])
  expect(ctx.tangu?.activeSpace()).toBe('example')
  expect(ctx.tangu?.startChat).toBeUndefined()
  expect(ctx.tangu?.askInChat).toBeUndefined()
  expect(ctx.tangu?.connectChannel).toBeUndefined()
  await ctx.tangu!.request!('worker', '/job', { method: 'POST' })
  await expect(ctx.tangu!.request!('other', '/job')).rejects.toThrow()
  local = false
  await expect(ctx.tangu!.request!('worker', '/status')).rejects.toThrow('local engine')
  expect(routes).toEqual(['/extensions/widget/worker/job'])
})

it('refuses a stale isolated context when the engine changes or the request is cancelled', async () => {
  setTanguProbe(null)
  const host = {
    hostExecution: () => true, hostExecutionBlock: () => null, waitBackend: async () => CFG,
    activeSpace: () => null, subscribe: () => () => {},
  }
  setPluginRouteHost(host)
  const ctx = ctxOf('sample', { enginePlugins: ['worker'] })
  const signal = AbortSignal.abort()
  await expect(ctx.tangu!.request!('worker', '/status', { signal })).rejects.toThrow('cancelled')
  const pending = ctx.tangu!.request!('worker', '/status')
  setPluginRouteHost({ ...host })
  await expect(pending).rejects.toThrow('unavailable')
  await expect(ctx.tangu!.request!('worker', '/status')).rejects.toThrow('local engine')
  setPluginRouteHost(null)
  await expect(ctx.tangu!.request!('worker', '/status')).rejects.toThrow('local engine')
  expect(routes).toEqual([])
})

it('checks the host again after the engine finishes starting', async () => {
  setTanguProbe(null)
  let pending = true
  setPluginRouteHost({
    hostExecution: () => false, hostExecutionBlock: () => pending ? 'pending' : 'external-engine',
    waitBackend: async () => { pending = false; return CFG },
    activeSpace: () => null, subscribe: () => () => {},
  })
  const ctx = ctxOf('sample', { enginePlugins: ['worker'] })
  await expect(ctx.tangu!.request!('worker', '/status')).rejects.toThrow('unavailable')
  expect(pending).toBe(false)
  expect(routes).toEqual([])
})

describe('ctx.tangu.request 的路由', () => {
  it('安装目录名和插件 id 不一样:按目录名拼', async () => {
    const ctx = ctxOf('notebook', { dir: 'jupyter-notebook', enginePlugins: ['notebook-kernel'] })
    await ctx.tangu!.request!('notebook-kernel', '/status', { method: 'POST', body: {} })
    expect(routes).toEqual(['/extensions/jupyter-notebook/notebook-kernel/status'])
  })

  it('旧主进程 / 旧的远端宿主不报目录名:退回插件 id(从前的行为)', async () => {
    const ctx = ctxOf('notebook', { enginePlugins: ['notebook-kernel'] })
    await ctx.tangu!.request!('notebook-kernel', '/status')
    expect(routes).toEqual(['/extensions/notebook/notebook-kernel/status'])
  })

  it('不是本包的引擎插件照旧调不到', async () => {
    const ctx = ctxOf('notebook', { dir: 'jupyter-notebook', enginePlugins: ['notebook-kernel'] })
    await expect(ctx.tangu!.request!('someone-else', '/status')).rejects.toThrow(/not owned/)
    expect(routes).toEqual([])
  })
})

it('exposes local portraits only to the preinstalled Luoshu bundle', () => {
  const bundle = { enginePlugins: ['luoshu'] }
  expect(ctxOf('other', bundle, true).tangu).not.toHaveProperty('localPortrait')
  expect(ctxOf('forsion-luoshu', bundle).tangu).not.toHaveProperty('localPortrait')
  expect(ctxOf('other', bundle, true).tangu).not.toHaveProperty('openFeedSurface')
  expect(ctxOf('forsion-luoshu', bundle).tangu).not.toHaveProperty('openFeedSurface')
  expect(ctxOf('forsion-luoshu', bundle, true).tangu).toHaveProperty('openFeedSurface')
  const ui = ctxOf('forsion-luoshu', bundle, true).tangu as unknown as { localPortrait(slug: string | null): string }
  expect(ui.localPortrait(null)).toBe('self')
  expect(ui.localPortrait('muse')).toBe('muse')
})
