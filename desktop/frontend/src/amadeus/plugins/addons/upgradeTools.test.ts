// @vitest-environment happy-dom
/**
 * 升级体检补上引擎那一半(插件二次拓展第 5 期第 6 步):真 pluginStore + 真 control,引擎插件列表用假的。钉:
 *  ① 原插件换版把拓展声明用到的工具改了名 → 汇总信点名这个拓展、缺哪个工具;拓展照常跑(只报,不停)。
 *  ② 引擎那头读不到(没答 / 原插件引擎插件没在跑 / 要重启)→ 不知道:不说「受影响」,信照发。
 *  ③ 开关「拓展的工具和技能」关着(没接探测那一面):信和今天逐字一样,不问引擎、不记工具名。
 *  ④ 没声明 uses.tools → 不推断。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource, PluginBundleInfo } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'
import type { PluginInfo } from '../../../services/backendService'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  data: new Map<string, string>(),
  inbox: [] as { sender: string; title: string; body: string }[],
  failInbox: false, hangInbox: false, lateInbox: false, holdOnce: false,
  pending: [] as { ok: () => void; fail: () => void }[],
  posts: 0, keys: [] as (string | undefined)[], peeks: 0,
  holdPeek: null as null | { release: () => void; wait: Promise<void> },
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async (id: string) => env.data.get(id) ?? null,
    peekPluginData: async (id: string, addonId?: string) => { if (!addonId) throw new Error('addon-data-denied: no-addon'); env.peeks++; if (env.holdPeek) await env.holdPeek.wait; return env.data.get(id) ?? null },
    writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string; idempotencyKey?: string }) => {
    env.posts++
    env.keys.push(m.idempotencyKey)
    const letter = { sender: m.sender_id ?? '', title: m.title, body: m.body ?? '' }
    if (env.hangInbox || env.lateInbox) {
      const late = env.lateInbox
      if (late) env.inbox.push(letter)
      if (env.holdOnce) { env.hangInbox = false; env.lateInbox = false }
      return new Promise((res, rej) => { env.pending.push({ ok: () => { if (!late) env.inbox.push(letter); res({ id: 'm' }) }, fail: () => rej(new Error('offline')) }) })
    }
    if (env.failInbox) throw new Error('offline')
    env.inbox.push(letter)
    return { id: 'm' }
  }),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { runAddonStep, resetAddonFaultsForTest } = await import('./attribution')
const { resetAddonDataForTest } = await import('./data')
const { ADDON_DATA_PREFIX, addonDataBaseline } = await import('./dataCheck')
const { addonLastCheckup } = await import('./surface')
const control = await import('./control')
const { setTanguProbe } = await import('../tanguSeam')

const { attachAddonBaseToolsDeps, resetAddonBaseToolsForTest } = await import('./engineTools')
const { addonSurface } = await import('./surface')

type G = { __ctx: Record<string, PluginContext>; __after: string[] }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const keep = (id: string): string => `globalThis.__ctx[${JSON.stringify(id)}] = ctx`
const bundle = (skills: string[] = ['fc-skill']): PluginBundleInfo => ({ dir: 'flashcards', enginePlugins: ['fc-engine'], agents: [], skills, spaces: [] })
const BASE = (version: string): ExternalPluginSource => src('flashcards', `// ${version}
  ${keep('flashcards')}
  ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`, { version, bundle: bundle() })
const ADDON = (uses?: string[]): ExternalPluginSource => src('anki', `${keep('anki')}
  ctx.base.commands.after('export', () => { globalThis.__after.push('anki') })`,
  { apiVersion: 2, version: '0.1.0', name: 'Anki 同步', extends: [{ id: 'flashcards', ...(uses ? { uses: { tools: uses } } : {}) }], dev: true })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick() }
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, timeout = 3000): Promise<void> => { const end = Date.now() + timeout; while (!fn() && Date.now() < end) await wait(10) }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!

/** 假引擎:fc-engine 这一版名下的工具;null = 引擎没答。 */
const engine = { list: null as PluginInfo[] | null, calls: 0, gate: null as Promise<void> | null }
const fcRow = (tools: string[], over: Partial<PluginInfo> = {}): PluginInfo[] => [{ id: 'fc-engine', name: 'fc', description: '', scopes: ['global'], settings: null, source: 'folder', enabled: true, active: true, tools, ...over }]
function engineOn(on = true): void {
  attachAddonBaseToolsDeps(on ? { on: () => true, target: async () => ({}) as never, list: async () => { engine.calls++; if (engine.gate) await engine.gate; return engine.list }, tools: async () => (engine.list ? engine.list.flatMap((r) => r.tools ?? []) : null) } : null)
}

/** 「重启」:拆掉所有插件,只留本机记录(拓展的几份、读过的字段),内存里的全清掉,再起一次。 */
async function relaunch(sources: ExternalPluginSource[], opts: { summary?: 'open' | 'done'; inboxRetryMs?: number; inboxTimeoutMs?: number; engine?: boolean } = {}): Promise<void> {
  await settle(2) // 读过的字段落盘(setTimeout 0)
  const kept = Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.') || k.startsWith('amadeus.addon.dataFields.'))
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  for (const [k, v] of kept) localStorage.setItem(k, v)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  resetAddonDataForTest()
  resetAddonFaultsForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0, ...opts })
  resetAddonBaseToolsForTest({ retryMs: 0 })
  engineOn(opts.engine ?? true)
  g.__ctx = {}
  env.sources = sources
  await st().loadExternal()
  await settle()
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.keys = []; env.data.clear(); env.inbox = []; env.failInbox = false; env.posts = 0
  g.__ctx = {}; g.__after = []
  engine.list = null; engine.calls = 0; engine.gate = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  control.resetAddonControlForTest({ summarySettleMs: 0 })
  resetAddonBaseToolsForTest({ retryMs: 0 })
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  control.resetAddonControlForTest()
  resetAddonBaseToolsForTest()
})

/** 1.0.0 起来(引擎报 fc_review)、记下上次体检;再「重启」到 1.1.0(引擎报 next)。 */
async function upgrade(uses: string[] | undefined, next: PluginInfo[] | null, opts: { engine?: boolean } = {}): Promise<void> {
  engineOn(opts.engine ?? true)
  engine.list = fcRow(['fc_review'])
  env.sources = [BASE('1.0.0'), ADDON(uses)]
  await st().loadExternal(); await settle()
  await until(() => control.addonStatus(plugin('anki')).state === 'running')
  await settle(10)
  engine.list = next
  await relaunch([BASE('1.1.0'), ADDON(uses)], opts)
  await until(() => env.inbox.length > 0)
}

describe('升级体检:拓展用到的原插件工具', () => {
  it('① 工具改了名 → 汇总信点名受影响的拓展和缺的工具;拓展照常跑(只报,不停)', async () => {
    await upgrade(['fc_review'], fcRow(['fc_review_today']))
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0：1 个照常（「Anki 同步」）。')
    expect(env.inbox[0].body).toContain('「Anki 同步」用到的工具 fc_review 这一版里没有了，可能要更新这个拓展。')
    expect(control.addonStatus(plugin('anki')).state).toBe('running')
    // 快照记下了两版的工具名(第 6 步给后面比对用)和包里的技能名
    expect(addonSurface('flashcards', '1.0.0')).toMatchObject({ kind: 'ok', value: { tools: ['fc_review'], skills: ['fc-skill'] } })
    expect(addonSurface('flashcards', '1.1.0')).toMatchObject({ kind: 'ok', value: { tools: ['fc_review_today'] } })
  })

  it('引擎晚答:汇总信等它答了才写(不先按「不知道」发掉)', async () => {
    let release = (): void => {}
    engineOn()
    engine.list = fcRow(['fc_review'])
    env.sources = [BASE('1.0.0'), ADDON(['fc_review'])]
    await st().loadExternal(); await settle()
    await until(() => control.addonStatus(plugin('anki')).state === 'running')
    await settle(10)
    engine.gate = new Promise<void>((r) => { release = r })
    engine.list = fcRow(['fc_review_today'])
    await relaunch([BASE('1.1.0'), ADDON(['fc_review'])])
    await settle(20)
    expect(env.inbox).toHaveLength(0)
    release()
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('「Anki 同步」用到的工具 fc_review 这一版里没有了')
  })

  it('工具还在 → 不说', async () => {
    await upgrade(['fc_review'], fcRow(['fc_review', 'fc_more']))
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).not.toContain('用到的工具')
  })

  it('② 读不到 = 不知道:引擎没答 / 原插件引擎插件没在跑 / 要重启,都不说「受影响」,信照发', async () => {
    for (const next of [null, fcRow([], { active: false }), fcRow(['fc_review_today'], { needsRestart: true })]) {
      localStorage.clear(); env.inbox = []
      usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
      control.resetAddonControlForTest({ summarySettleMs: 0 }); resetAddonBaseToolsForTest({ retryMs: 0 })
      await upgrade(['fc_review'], next)
      expect(env.inbox).toHaveLength(1)
      expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）')
      expect(env.inbox[0].body).not.toContain('用到的工具')
      for (const id of [...st().activeIds].reverse()) st().disable(id)
    }
  })

  it('③ 开关关着:不问引擎、不记工具名,信和今天一样', async () => {
    await upgrade(['fc_review'], fcRow(['fc_review_today']), { engine: false })
    expect(engine.calls).toBe(0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).not.toContain('用到的工具')
    const s = addonSurface('flashcards', '1.1.0')
    expect(s.kind).toBe('ok')
    expect(s.kind === 'ok' && 'tools' in s.value).toBe(false)
    expect(s.kind === 'ok' && 'skills' in s.value).toBe(false)
  })

  it('④ 没声明 uses.tools → 不推断', async () => {
    await upgrade(undefined, fcRow(['fc_review_today']))
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).not.toContain('用到的工具')
  })
})
