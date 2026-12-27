// @vitest-environment happy-dom
/**
 * 换上后的再体检(R3 P1-8)走真读口:真 pluginStore + 真 control,postCheckAddon 用缺省的读口(lastSetupError、pluginSetupSettled、addonStatus),
 * 只有原插件的 async setup 由测试决定什么时候 reject。钉:这一趟等过的原插件 setup 失败了 → store 里确实记下 lastSetupError,
 * 再体检据此判没过(原因写原插件的名字和报错),不因为拓展跟着停成 base-off、自己没有报错就判过。
 * 负对照(实跑,见 PR):把缺省读口的 setupError 那一项拿掉 → 这条红(判成 base-off 过了)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async () => null, peekPluginData: async () => null, writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async () => ({ id: 'm' })),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))

const { usePluginStore, pluginSetupSettled } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { resetAddonFaultsForTest } = await import('./attribution')
const { resetAddonDataForTest } = await import('./data')
const { postCheckAddon } = await import('./rebase')
const control = await import('./control')

type G = { __rejectBase?: (e: Error) => void }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
/** 原插件:命令同步登记,setup 交回一个由测试 reject 的 Promise。 */
const BASE = (): ExternalPluginSource => src('flashcards', `ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })
  return new Promise((_, reject) => { globalThis.__rejectBase = reject })`, { name: '闪卡', dir: 'flashcards' })
const ADDON = (): ExternalPluginSource => src('anki', `ctx.base.commands.after('export', () => {})`, { apiVersion: 2, extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await tick() }
const active = (id: string) => st().activeIds.includes(id)

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []
  delete g.__rejectBase
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  control.resetAddonControlForTest({ summarySettleMs: 0 })
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  vi.restoreAllMocks()
})

it('G3 C1 only a complete inventory can confirm removal before ACK', async () => {
  const store = await import('../pluginStore')
  const { recoverPendingAddonRecords } = await import('./rebaseState')
  const row = { jobId: '0123456789abcdef', addonId: 'anki', records: {}, since: null }
  const ack = vi.fn(async () => ({ ok: true }))
  ;(window as any).tangu = { addonsRebase: { pendingRecords: async () => [row], ackPendingRecords: ack } }
  try {
    const recover = () => recoverPendingAddonRecords(() => st().plugins, store.externalInventoryComplete)
    env.sources = [src('flashcards', '', { inventoryIncomplete: true })]
    await st().loadExternal()
    expect(st().plugins.some((p) => p.id === 'flashcards')).toBe(true)
    await recover()
    expect(ack).not.toHaveBeenCalled()
    // The only healthy plugin was uninstalled. A broken one remains on disk.
    const { amadeus } = await import('../../api')
    vi.spyOn(amadeus, 'listPlugins').mockRejectedValueOnce(Error("Error invoking remote method 'plugins:list': Error: EMPTY_INCOMPLETE_PLUGIN_INVENTORY"))
    await st().loadExternal()
    expect(st().plugins.some((p) => p.id === 'flashcards')).toBe(false)
    await recover()
    expect(ack).not.toHaveBeenCalled()
    env.sources = []
    await st().loadExternal()
    await recover()
    expect(ack).toHaveBeenCalledExactlyOnceWith(row.jobId)
  } finally { delete (window as any).tangu }
})

it('清单完整标记:整份重读按读到的升降;单插件重载只降不升(它只落一行,别的行还是上次残缺那一轮的)', async () => {
  const store = await import('../pluginStore')
  env.sources = [src('flashcards', '', { dir: 'flashcards', inventoryIncomplete: true })]
  await st().loadExternal()
  expect(store.externalInventoryComplete()).toBe(false)
  env.sources = [src('flashcards', '', { dir: 'flashcards' })]
  await st().reloadOne('flashcards')
  expect(store.externalInventoryComplete()).toBe(false) // 一次单插件重载读到完整的一份,不足以证明别的行
  await st().loadExternal()
  expect(store.externalInventoryComplete()).toBe(true)
  env.sources = [src('flashcards', '', { dir: 'flashcards', inventoryIncomplete: true })]
  await st().reloadOne('flashcards')
  expect(store.externalInventoryComplete()).toBe(false)
})

it('装载器报的点名辅助字段(顶层目录读不出来 / 遮住的安装版目录)原样进插件表', async () => {
  env.sources = [
    src('flashcards', '', { dir: 'flashcards', addonEngineHalfUnknown: true }),
    src('anki', '', { dev: true, shadowsInstalled: true, shadowedDirs: ['market-0001'] }),
  ]
  await st().loadExternal()
  expect(st().plugins.find((p) => p.id === 'flashcards')?.addonEngineHalfUnknown).toBe(true)
  expect(st().plugins.find((p) => p.id === 'anki')?.shadowedDirs).toEqual(['market-0001'])
})

it('顶层目录读不出来的拓展(门禁挡着):开关开着、原插件开着 → 不算明确停了(不撤);关掉它或关掉原插件 → 算', async () => {
  const { addonEngineCandidates } = await import('./host')
  const { pluginWanted } = await import('../pluginStore')
  env.sources = [
    src('flashcards', '', { dir: 'flashcards' }),
    src('anki', '', { apiVersion: 2, dir: 'anki', extends: [{ id: 'flashcards' }], blocked: 'invalid', addonEngineHalfUnknown: true }),
  ]
  await st().loadExternal()
  const cand = () => addonEngineCandidates(st().plugins, (p) => pluginWanted(p, st().disabledIds)).find((c) => c.id === 'anki')
  expect(st().plugins.find((p) => p.id === 'anki')?.blocked).toBe('invalid')
  expect(cand()).toMatchObject({ dir: 'anki', halfUnknown: true, stopped: false })
  st().disable('flashcards')
  expect(cand()?.stopped).toBe(true)
  st().enable('flashcards')
  expect(cand()?.stopped).toBe(false)
  st().disable('anki') // 门禁挡着的插件 enable 不接,所以关它放在最后
  expect(cand()?.stopped).toBe(true)
})

describe('换上后的再体检:原插件 setup 失败(R3 P1-8,真读口)', () => {
  it('等着的原插件 async setup reject → lastSetupError 记下,再体检判没过,原因写原插件和报错', async () => {
    env.sources = [BASE(), ADDON()]
    await st().loadExternal()
    await settle()
    expect(active('flashcards')).toBe(true)
    expect(active('anki')).toBe(true)
    expect(pluginSetupSettled('flashcards')).toBe(false) // 原插件还在 setup:再体检得等它
    const check = postCheckAddon('anki')
    setTimeout(() => g.__rejectBase!(new Error('base exploded')), 200)
    const r = await check
    expect(st().lastSetupError.flashcards).toBe('base exploded')
    expect(active('anki')).toBe(false) // 拓展跟着停了(base-off,自己没有报错)
    expect(r).toEqual({ pass: false, detail: '原插件「闪卡」启动时出错：base exploded' })
  }, 10_000)
})
