// @vitest-environment happy-dom
/** 别的窗口装、卸、更新了插件之后,本窗收到广播的那一段:一批只读一次清单,一个插件出错不挡别的。 */
import { afterAll, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[], log: [] as string[] }))
vi.mock('../api', () => ({
  amadeus: { listPlugins: vi.fn(async () => env.sources), listPages: async () => [], listFiles: async () => [] },
}))
vi.mock('../../userSpaces', () => ({ loadUserSpaces: vi.fn(), settleAsyncStartupSpace: vi.fn() }))
vi.mock('../../windowKind', async (original) => ({ ...await original<typeof import('../../windowKind')>(), windowKind: () => 'floating' }))

const { amadeus } = await import('../api')
const { settleAsyncStartupSpace } = await import('../../userSpaces')
const { installAmadeusPlugins, whenAmadeusPluginsReady } = await import('../../amadeusPlugins')
const deepRuntime = await import('./addons/deepRuntime')

const src = (id: string, label: string): ExternalPluginSource => ({
  id, name: id, version: '1.0.0', apiVersion: 1,
  code: `globalThis.__log.push('up:${label}'); return () => globalThis.__log.push('down:${label}')`,
})

afterAll(() => vi.unstubAllGlobals())

it('一批只读一次清单;一个插件出错按它的 id 记日志,其余照常换代;没点名插件的广播不读', async () => {
  let receive!: (action: string, payload: string) => void
  vi.stubGlobal('__log', env.log)
  vi.stubGlobal('tangu', { onMainAction: (fn: typeof receive) => { receive = fn; return () => {} } })
  const list = vi.mocked(amadeus.listPlugins)
  const settle = vi.mocked(settleAsyncStartupSpace)
  /** 收方处理完一次广播,最后一步是重扫 Space。 */
  const broadcast = (change: { type: string; ids: string[] }) => new Promise<void>((resolve) => {
    settle.mockImplementationOnce(() => resolve())
    receive('extensions-changed', JSON.stringify(change))
  })

  env.sources = ['a', 'b', 'c'].map((id) => src(id, id))
  installAmadeusPlugins()
  await whenAmadeusPluginsReady()
  await vi.waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
  expect(env.log).toEqual(['up:a', 'up:b', 'up:c'])

  env.log.length = 0
  list.mockClear()
  env.sources = ['a', 'b', 'c'].map((id) => src(id, `${id}-v2`))
  const error = new Error('prepare failed')
  vi.spyOn(deepRuntime, 'prepareDeepLoads').mockRejectedValueOnce(error)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await broadcast({ type: 'amadeus-plugin', ids: ['a', 'b', 'c'] })
  expect(list).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledWith('[amadeus] 插件 a 跨窗重载失败', error)
  expect(env.log).toEqual(['down:b', 'up:b-v2', 'down:c', 'up:c-v2'])

  await broadcast({ type: 'space', ids: [] })
  expect(list).toHaveBeenCalledTimes(1)
})
