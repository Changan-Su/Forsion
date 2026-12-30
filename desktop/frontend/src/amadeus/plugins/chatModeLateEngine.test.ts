/** 引擎起得慢(机器忙、第一次开,超过半分钟)时,插件模式的界面也要在它就绪后登记上:只登记一次的声明等不到就丢的话,
 *  模式能选、右边的视图却一直不出来,重开窗口才好。registerChatMode 只等 10 秒时这条会红。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const gate = vi.hoisted(() => ({ asked: 0, answers: [] as Array<boolean | null> }))
vi.mock('../../services/backendService', () => ({ pluginModesGateOpen: async () => { gate.asked++; return gate.answers.length ? gate.answers.shift()! : true }, request: async () => ({}) }))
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
afterEach(() => { usePluginStore.getState().disable('late'); setTanguProbe(null); vi.useRealTimers(); gate.asked = 0; gate.answers = [] })
const start = (): void => {
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id: 'late', name: 'late', version: '0', bundle: { agents: [], skills: [], spaces: [], enginePlugins: ['late'] },
    setup: (ctx: import('./types').PluginContext) => { ctx.tangu?.registerChatMode?.({ id: 'm', surround: { side: { view: 'v' } } } as never) } } as never])
}

it('引擎 45 秒后才就绪,模式的界面照样登记上', async () => {
  start()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(chatModeRenders()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(chatModeRenders().map((r) => r.surround?.side?.view)).toEqual(['plugin:late:v'])
})

it('问的时候引擎正在重启(没问到):过一会儿再问,登记上', async () => {
  gate.answers = [null, null]
  start()
  await vi.advanceTimersByTimeAsync(45_100)
  expect([gate.asked, chatModeRenders().length]).toEqual([1, 0])
  await vi.advanceTimersByTimeAsync(120_000)
  expect(chatModeRenders()).toHaveLength(1)
})

it('引擎答了没开:不登记,也不再问', async () => {
  gate.answers = [false]
  start()
  await vi.advanceTimersByTimeAsync(600_000)
  expect([gate.asked, chatModeRenders().length]).toEqual([1, 0])
})

it('还没问到时插件停用了:不再问', async () => {
  gate.answers = [null, null, null]
  start()
  await vi.advanceTimersByTimeAsync(45_100)
  usePluginStore.getState().disable('late')
  await vi.advanceTimersByTimeAsync(600_000)
  expect([gate.asked, chatModeRenders().length]).toEqual([1, 0])
})
