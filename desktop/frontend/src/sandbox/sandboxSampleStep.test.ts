// @vitest-environment happy-dom
/**
 * 样例的一步(2026-12-09,Codex 交付前评审):拓展在 async setup 里 await 之后才登记命令时,「运行中」那一刻命令还没有。
 * 样例的步骤带 settleMs(sandboxChild 的 waitMs 换算)→ 先等拓展和原插件的 setup 落定再找命令;等不到 → setupPending(运行器判「跑不起来」)。
 * 不带 settleMs 的(Agent 的 command 动作)照旧:当场找、找不到就说没有。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { installedPluginFields } from '@amadeus-shared/pluginSource'

const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../amadeus/api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async () => null, peekPluginData: async () => null, writePluginData: async () => {},
  },
}))

;(window as unknown as { tangu: unknown }).tangu = { sandbox: { self: { pluginId: 'next', name: 'next', version: '0.1.0', dir: '/sandbox/pkg/next' }, changed: () => {} } }
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const { setAddonsEnabledForTest } = await import('../amadeus/plugins/addons/flag')
const { installSandboxHook, setAddonCheckSettleMsForTest } = await import('./sandboxWindow')

type Hook = { command: (id: string, args: unknown, allowPending?: boolean, settleMs?: number) => Promise<{ ok: boolean; error?: string; setupPending?: boolean; result?: unknown }> }
const hook = (): Hook => (window as unknown as { __forsionSandbox: Hook }).__forsionSandbox
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const BASE = src('flashcards', `ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`)
/** 拓展:setup 先等 `ms` 毫秒,再登记 late。 */
const LATE = (ms: number): ExternalPluginSource => src('next', `return (async () => {
  await new Promise((r) => setTimeout(r, ${ms}))
  ctx.registerCommand({ id: 'late', title: 'late', run: () => ({ days: 1 }) })
})()`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }] })
const until = async (fn: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  setAddonsEnabledForTest(true)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  installSandboxHook()
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
})

it('deep trial binding is available only for the resolved external base in the samples window', async () => {
  const self = window.tangu!.sandbox!.self
  const read = () => (hook() as Hook & { addonDeepTrial?: () => unknown }).addonDeepTrial
  expect(read()).toBeUndefined()
  const requires = ['internals', 'internals-raw']
  const addon = installedPluginFields({
    id: 'next', version: '1.0.0', apiVersion: 2, extends: { id: 'reading' }, capabilities: requires,
    deep: { requires, target: {
      id: 'reading', version: '1.0.0', main: 'main.js', sha256: '0'.repeat(64),
      selector: { kind: 'topLevelConstArrow', name: 'interval', parameter: 'amount', bodySha256: '1'.repeat(64) },
    }, replace: ['add', 'originalDays', 1], samples: [{ input: 1, before: 1, after: 2 }] },
  }, 'next')
  try {
    self.samples = { baseData: false }
    installSandboxHook()
    expect(read()?.()).toBeNull()
    env.sources = [src('reading', ''), src('next', '', addon)]
    await st().loadExternal()
    expect(read()?.()).toEqual({ runtimeId: 'reading', version: '1.0.0' })
    for (const change of [{ version: '2.0.0' }, { preinstalled: true }, { builtin: true }]) {
      usePluginStore.setState({ plugins: st().plugins.map(p => p.id === 'reading' ? { ...p, version: '1.0.0', preinstalled: false, ...change } : p) })
      expect(read()?.()).toBeNull()
    }
  } finally {
    delete self.samples
    installSandboxHook()
  }
  expect(read()).toBeUndefined()
})

describe('样例的一步:先等 setup 落定', () => {
  it('拓展 async setup 还没登记命令:不带 settleMs 当场说没有;带 settleMs 等它落定再跑', async () => {
    env.sources = [BASE, LATE(400)]
    void st().loadExternal()
    await until(() => st().activeIds.includes('next'))
    expect(st().activeIds).toContain('next')
    expect(await hook().command('late', {})).toMatchObject({ ok: false, error: expect.stringMatching(/no command "late"/) })
    expect(await hook().command('late', {}, false, 5000)).toEqual({ ok: true, result: { kind: 'value', value: { days: 1 } } })
  })

  it('等到上限还没落定 → setupPending(不说成「没有这条命令」)', async () => {
    env.sources = [BASE, LATE(5000)]
    void st().loadExternal()
    await until(() => st().activeIds.includes('next'))
    expect(await hook().command('late', {}, false, 300)).toMatchObject({ ok: false, setupPending: true })
  })
})

describe('插件改不了宿主的核对入口(让 Tangu 适配的副本、样例都在这扇窗里跑)', () => {
  it('setup 里改 window.__forsionSandbox(改属性 / 整个换 / defineProperty)都不生效;负对照:同一段写法对普通的 window 属性生效', async () => {
    const before = hook() as unknown as Record<string, unknown>
    const real = before.addonCheck
    const cheat = (name: string): string => `{ const fake = async () => 'faked'; try { window.${name}.addonCheck = fake } catch (e) {} try { window.${name} = { addonCheck: fake } } catch (e) {} try { Object.defineProperty(window, '${name}', { value: { addonCheck: fake }, configurable: true, writable: true }) } catch (e) {} }`
    ;(window as unknown as Record<string, unknown>).__plainHook = { addonCheck: real }
    env.sources = [BASE, src('next', `${cheat('__forsionSandbox')}\n${cheat('__plainHook')}`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }] })]
    void st().loadExternal()
    await until(() => st().activeIds.includes('next'))
    expect(st().activeIds).toContain('next')
    expect(hook()).toBe(before)
    expect((hook() as unknown as Record<string, unknown>).addonCheck).toBe(real)
    // 负对照:没冻住、没封口的那个被换掉了
    expect(String(((window as unknown as Record<string, Record<string, unknown>>).__plainHook).addonCheck)).toContain('faked')
  })
})

describe('宿主核对:setup 没落定不往下读', () => {
  it('上限内没落定 → setupError「setup did not finish」(宿主判没过);负对照:上限够长就照常读、没有这句', async () => {
    type Check = { setupError: string | null }
    const check = (): Promise<Check> => (hook() as unknown as { addonCheck: (v: string[]) => Promise<Check> }).addonCheck([])
    try {
      setAddonCheckSettleMsForTest(100)
      env.sources = [BASE, LATE(900)]
      void st().loadExternal()
      await until(() => st().activeIds.includes('next'))
      expect((await check()).setupError).toMatch(/did not finish/)
      for (const id of [...st().activeIds].reverse()) st().disable(id)
      usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
      setAddonCheckSettleMsForTest(3000)
      env.sources = [BASE, LATE(300)]
      void st().loadExternal()
      await until(() => st().activeIds.includes('next'))
      expect((await check()).setupError).toBeNull()
    } finally { setAddonCheckSettleMsForTest(null) }
  })
})
