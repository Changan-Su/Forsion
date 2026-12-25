/** 引擎起得慢(机器忙、第一次开,超过半分钟)时,插件模式的界面也要在它就绪后登记上:只登记一次的声明等不到就丢的话,
 *  模式能选、右边的视图却一直不出来,重开窗口才好。负对照:pluginStore 的 registerChatMode 改回只等 10 秒 → 红。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../services/backendService', () => ({ pluginModesGateOpen: async () => true, request: async () => ({}) }))
const { usePluginStore } = await import('./pluginStore')
const { setTanguProbe } = await import('./tanguSeam')
const { chatModeRenders } = await import('../../views/chatModes')

beforeEach(() => {
  vi.useFakeTimers()
  setTanguProbe({
    activeModel: () => null, models: () => [], activeSpace: () => null, subscribe: () => () => {}, hostExecution: () => true,
    waitBackend: (ms: number) => new Promise((done) => { setTimeout(() => done(null), ms); setTimeout(() => done({ backendUrl: 'http://t', token: 'tok', modelId: '' }), 45_000) }),
  } as never)
})
afterEach(() => { setTanguProbe(null); vi.useRealTimers() })

it('引擎 45 秒后才就绪,模式的界面照样登记上', async () => {
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id: 'late', name: 'late', version: '0', bundle: { agents: [], skills: [], spaces: [], enginePlugins: ['late'] },
    setup: (ctx: import('./types').PluginContext) => { ctx.tangu?.registerChatMode?.({ id: 'm', surround: { side: { view: 'v' } } } as never) } } as never])
  await vi.advanceTimersByTimeAsync(20_000)
  expect(chatModeRenders()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(chatModeRenders().map((r) => r.surround?.side?.view)).toEqual(['plugin:late:v'])
})
