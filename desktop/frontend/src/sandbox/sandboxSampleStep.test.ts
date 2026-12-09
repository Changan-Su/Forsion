// @vitest-environment happy-dom
/**
 * 样例的一步(2026-12-09,Codex 交付前评审):拓展在 async setup 里 await 之后才登记命令时,「运行中」那一刻命令还没有。
 * 样例的步骤带 settleMs(sandboxChild 的 waitMs 换算)→ 先等拓展和原插件的 setup 落定再找命令;等不到 → setupPending(运行器判「跑不起来」)。
 * 不带 settleMs 的(Agent 的 command 动作)照旧:当场找、找不到就说没有。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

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
const { installSandboxHook } = await import('./sandboxWindow')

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
