// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 5 步(2026-12-09):适配拓展 —— 叠在两个插件上的拓展。真插件表 + 真 ctx(pluginStore.loadExternal),钉:
 *  ① ctx.bases:两边各一份门面,挂接记在各自的原插件上;ctx.base 碰一下就抛错并点名 ctx.bases;单原插件的拓展 ctx.bases[包名] === ctx.base;
 *     两个原插件的详情页都列出它(addonsOf);
 *  ② 少装一个原插件 →「等它装上」(base-waiting,点名缺的那个),不进熔断、不发信;装上就照常起来;
 *  ③ 任一边开着「只跑原版」→ 整个停(original-only,originalOnlyBy 是开的那一边);
 *  ④ 一边升级只查一边:闪卡换版把它接着的命令删了 → 只停挂在闪卡上的那几条,日历那边照跑(整体「少一处」,闪卡那一面「没对上」);
 *     上次体检 / 待写的换版按 <拓展>~<原插件> 分开记,单原插件的 key 不变;汇总信里它只出现一次;
 *  ⑤ 卸载:卸掉一个 → 留着(等它装上);两个都不在 → 跟着进回收站(计划里 goes);开发副本永远留着;
 *  ⑥ 读数据的闸按原插件判(样例沙箱里按 baseDataBy 的那一项;没有那张表时适配拓展一律不给);
 *  ⑦ 防绕圈:闪卡记一笔 → 拓展在日历里记一笔 → 日历那件事带着 cause=[拓展],不再报回给它;单原插件的拓展照收(带 cause);
 *     两个不同的适配拓展互相绕 → 链上都有就停;链长到上限不投;原插件在回调结束很久之后才反应 → 兜底阈值停下来。
 * 负对照(实跑,见 PR):见各条末尾的「负对照」注。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  data: new Map<string, string>(),
  inbox: [] as { sender: string; title: string; body: string }[],
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async (id: string) => env.data.get(id) ?? null,
    peekPluginData: async (id: string) => env.data.get(id) ?? null,
    writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string }) => {
    env.inbox.push({ sender: m.sender_id ?? '', title: m.title, body: m.body ?? '' })
    return { id: 'm' }
  }),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { resetAddonFaultsForTest, addonFaults } = await import('./attribution')
const { resetAddonDataForTest, addonBaseDataAllowed } = await import('./data')
const { addonLastCheckup } = await import('./surface')
const { addonHooks } = await import('./hookTable')
const cause = await import('./cause')
const control = await import('./control')

type Act = { activity: { log(e: string, d?: Record<string, unknown>): void } }
type G = { __ctx: Record<string, PluginContext & Act>; __heard: string[]; __err: string; __later: (() => void)[] }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const keep = (id: string): string => `globalThis.__ctx[${JSON.stringify(id)}] = ctx`
const BASE = (id: string, version: string, cmds: string[] = ['export']): ExternalPluginSource =>
  src(id, `// ${version}
  ${keep(id)}
  ${cmds.map((c) => `ctx.registerCommand({ id: ${JSON.stringify(c)}, title: ${JSON.stringify(c)}, run: () => 'ok' })`).join('\n')}`, { version, events: [{ name: 'review' }, { name: 'added' }] })
/** 适配拓展:闪卡 + 日历。`code` = 它的 main.js(拿得到 globalThis.__ctx)。 */
const ADAPTER = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, `${keep(id)}\n${code}`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flash' }, { id: 'cal', name: 'Calendar' }], ...over })
const SINGLE = (id: string, base: string, code: string): ExternalPluginSource => src(id, `${keep(id)}\n${code}`, { apiVersion: 2, version: '0.1.0', extends: [{ id: base }] })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick() }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.data.clear(); env.inbox = []
  g.__ctx = {}; g.__heard = []; g.__err = ''; g.__later = []
  window.tangu = { act: vi.fn() } as unknown as typeof window.tangu
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  control.resetAddonControlForTest({ summarySettleMs: 0 })
  cause.resetAddonCauseForTest()
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  control.resetAddonControlForTest()
  cause.resetAddonCauseForTest()
  delete (window as { tangu?: unknown }).tangu
})

describe('① ctx.bases', () => {
  it('两边各一份门面,挂接记在各自的原插件上;ctx.base 抛错并点名 ctx.bases;两个详情页都列出它', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', `
      ctx.bases.flash.on('activity:review', () => {})
      ctx.bases.cal.on('activity:added', () => {})
      try { ctx.base.on('activity:review', () => {}) } catch (e) { globalThis.__err = e.code + ' ' + e.message }`)]
    await st().loadExternal()
    await settle()
    expect(st().activeIds).toContain('bridge')
    expect(addonHooks.byAddon('bridge').map((h) => `${h.baseId}:${h.target.name}`).sort()).toEqual(['cal:activity:added', 'flash:activity:review'])
    expect(g.__err).toMatch(/^addon-use-bases .*ctx\.bases\["flash"\] or ctx\.bases\["cal"\]/)
    expect(Object.keys(g.__ctx.bridge.bases!)).toEqual(['flash', 'cal'])
    expect(control.addonsOf('flash', st().plugins).map((p) => p.id)).toEqual(['bridge'])
    expect(control.addonsOf('cal', st().plugins).map((p) => p.id)).toEqual(['bridge'])
    expect(control.addonStatus(plugin('bridge')).state).toBe('running')
  })

  it('单原插件的拓展:ctx.bases[包名] 就是 ctx.base', async () => {
    env.sources = [BASE('flash', '1.0.0'), SINGLE('solo', 'flash', '')]
    await st().loadExternal()
    await settle()
    expect(g.__ctx.solo.bases!.flash).toBe(g.__ctx.solo.base)
  })
})

describe('② 少装一个原插件', () => {
  it('等它装上:不跑、点名缺的那个(作者写的名字)、不算出错、不发信;装上就照常起来', async () => {
    env.sources = [BASE('flash', '1.0.0'), ADAPTER('bridge', `ctx.bases.flash.on('activity:review', () => {})`)]
    await st().loadExternal()
    await settle()
    const s = control.addonStatus(plugin('bridge'))
    expect(st().activeIds).not.toContain('bridge')
    expect(s.state).toBe('base-waiting')
    expect(s.waitingFor).toEqual([{ id: 'cal', name: 'Calendar' }])
    expect(addonFaults('bridge')).toEqual([])
    expect(env.inbox).toEqual([])
    // 两个都没装 = 原插件没装
    env.sources = [ADAPTER('bridge', '')]
    await st().loadExternal(); await settle()
    expect(control.addonStatus(plugin('bridge')).state).toBe('base-missing')
    // 装上了
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', `ctx.bases.flash.on('activity:review', () => {})`)]
    await st().loadExternal(); await settle()
    expect(st().activeIds).toContain('bridge')
    expect(control.addonStatus(plugin('bridge')).state).toBe('running')
  })
})

describe('③ 只跑原版', () => {
  it('任一边开着 → 整个停,说是哪一边', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', '')]
    await st().loadExternal(); await settle()
    control.setOriginalOnly('cal', true)
    await settle()
    expect(st().activeIds).not.toContain('bridge')
    const s = control.addonStatus(plugin('bridge'))
    expect(s.state).toBe('original-only')
    expect(s.originalOnlyBy?.id).toBe('cal')
    control.setOriginalOnly('cal', false)
    await settle()
    expect(st().activeIds).toContain('bridge')
  })
})

describe('④ 一边升级只查一边', () => {
  it('闪卡删了它接着的命令 → 只停闪卡那几条,日历照跑;记录按 <拓展>~<原插件> 分开;单原插件的 key 不变', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', `
      ctx.bases.flash.commands.after('export', () => {})
      ctx.bases.cal.on('activity:added', (e) => globalThis.__heard.push('cal:' + e.name))`), SINGLE('solo', 'flash', `ctx.base.on('activity:review', () => {})`)]
    await st().loadExternal(); await settle(10)
    expect(addonLastCheckup('bridge~flash')).toMatchObject({ kind: 'ok', value: { base: 'flash', baseVersion: '1.0.0', state: 'running' } })
    expect(addonLastCheckup('bridge~cal')).toMatchObject({ kind: 'ok', value: { base: 'cal', baseVersion: '1.0.0' } })
    expect(addonLastCheckup('solo')).toMatchObject({ kind: 'ok', value: { base: 'flash' } })
    expect(addonLastCheckup('bridge').kind).not.toBe('ok')

    env.sources = [BASE('flash', '2.0.0', ['export-v2']), env.sources[1], env.sources[2], env.sources[3]]
    await st().reloadOne('flash'); await settle(12)
    const flashSide = addonHooks.byAddon('bridge').filter((h) => h.baseId === 'flash').map((h) => h.status)
    const calSide = addonHooks.byAddon('bridge').filter((h) => h.baseId === 'cal').map((h) => h.status)
    expect(flashSide).toEqual(['mismatch'])
    expect(calSide).toEqual(['ok'])
    expect(control.addonStatus(plugin('bridge')).state).toBe('partial')
    expect(control.addonStatus(plugin('bridge'), 'flash').state).toBe('mismatch')
    expect(control.addonStatus(plugin('bridge'), 'cal').state).toBe('running')
    // 日历那边照常送达
    g.__ctx.cal.activity.log('added'); await settle(2)
    expect(g.__heard).toEqual(['cal:added'])
    // 上次体检:闪卡那一边记下新版本,日历那一边不动
    expect(addonLastCheckup('bridge~flash')).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0', state: 'mismatch' } })
    expect(addonLastCheckup('bridge~cal')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0', state: 'running' } })
    // 汇总信:闪卡一段,适配拓展只出现一次(不重复数)
    await settle(6)
    const letters = env.inbox.filter((m) => /2\.0\.0/.test(m.body))
    expect(letters.length).toBeGreaterThan(0)
    expect((letters[0].body.match(/bridge/g) ?? []).length).toBe(1)
  })
})

describe('⑤ 卸载', () => {
  it('另一个还装着 → 留着;两个都不在了 → 跟着进回收站;开发副本永远留着', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', ''), ADAPTER('mine', '', { dev: true })]
    await st().loadExternal(); await settle()
    expect(control.adapterUninstallPlan(plugin('flash'), st().plugins).map((x) => [x.addon.id, x.goes, x.other?.id])).toEqual([['bridge', false, 'cal'], ['mine', false, 'cal']])
    // 日历已经卸了:再卸闪卡,适配拓展跟着走(开发副本照旧留着)
    env.sources = [BASE('flash', '1.0.0'), ADAPTER('bridge', ''), ADAPTER('mine', '', { dev: true })]
    await st().loadExternal(); await settle()
    expect(control.adapterUninstallPlan(plugin('flash'), st().plugins).map((x) => [x.addon.id, x.goes])).toEqual([['bridge', true], ['mine', false]])
    // 「插件拓展」关着:什么都不列
    setAddonsEnabledForTest(false)
    expect(control.adapterUninstallPlan(plugin('flash'), st().plugins)).toEqual([])
  })
})

describe('⑥ 读数据的闸按原插件判', () => {
  it('样例沙箱里:按 baseDataBy 的那一项;没有那张表时适配拓展一律不给,单原插件照 baseData', () => {
    const self = { id: 'bridge', extends: [{ id: 'flash' }, { id: 'cal' }] }
    const solo = { id: 'solo', extends: [{ id: 'flash' }] }
    const sandbox = (samples: Record<string, unknown>, pluginId = 'bridge') => { window.tangu = { sandbox: { self: { pluginId, samples } } } as unknown as typeof window.tangu }
    sandbox({ baseData: true, baseDataBy: { flash: true, cal: false } })
    expect(addonBaseDataAllowed(self, [], 'flash')).toBe(true)
    expect(addonBaseDataAllowed(self, [], 'cal')).toBe(false)
    expect(addonBaseDataAllowed(self, [], undefined)).toBe(false)
    sandbox({ baseData: true })
    expect(addonBaseDataAllowed(self, [], 'flash')).toBe(false)
    sandbox({ baseData: true }, 'solo')
    expect(addonBaseDataAllowed(solo, [], 'flash')).toBe(true)
  })
})

describe('⑦ 防绕圈', () => {
  /** 拓展:闪卡记了 review → 替它在日历里记一笔 added;日历记了 added → 回头在闪卡记一笔 review。 */
  const LOOP = (id: string) => ADAPTER(id, `
    ctx.bases.flash.on('activity:review', (e) => { globalThis.__heard.push('${id}<-review:' + (e.cause || []).join('>')); globalThis.__ctx.cal.activity.log('added') })
    ctx.bases.cal.on('activity:added', (e) => { globalThis.__heard.push('${id}<-added:' + (e.cause || []).join('>')); globalThis.__ctx.flash.activity.log('review') })`)

  it('自己引起的不报回给自己;单原插件的拓展照收(带 cause)', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), LOOP('bridge'), SINGLE('watch', 'cal', `ctx.base.on('activity:added', (e) => globalThis.__heard.push('watch<-added:' + (e.cause || []).join('>')))`)]
    await st().loadExternal(); await settle()
    g.__ctx.flash.activity.log('review')
    await settle(20)
    expect(g.__heard).toEqual(['bridge<-review:', 'watch<-added:bridge'])
    // 负对照(实跑):addonDeliveryAllowed 恒回 true → 这里一路绕下去(__heard 远超两条)
  })

  it('两个适配拓展互相绕:链上都有就停', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'),
      ADAPTER('x', `ctx.bases.flash.on('activity:review', (e) => { globalThis.__heard.push('x:' + (e.cause || []).join('>')); globalThis.__ctx.cal.activity.log('added') })`),
      ADAPTER('y', `ctx.bases.cal.on('activity:added', (e) => { globalThis.__heard.push('y:' + (e.cause || []).join('>')); globalThis.__ctx.flash.activity.log('review') })`)]
    await st().loadExternal(); await settle()
    g.__ctx.flash.activity.log('review')
    await settle(20)
    expect(g.__heard).toEqual(['x:', 'y:x'])
  })

  it('链长到上限不再投给适配拓展', () => {
    const scope = { ownOnce: () => {} } as never
    cause.noteAdapterBases('z', ['flash', 'cal'], scope)
    expect(cause.addonDeliveryAllowed('z', 'flash', ['a', 'b', 'c'])).toBe(true)
    expect(cause.addonDeliveryAllowed('z', 'flash', ['a', 'b', 'c', 'd'])).toBe(false)
    expect(cause.addonDeliveryAllowed('plain', 'flash', ['a', 'b', 'c', 'd', 'plain'])).toBe(true) // 单原插件的拓展一点不变
  })

  it('回调结束很久之后才反应(链断了)→ 兜底阈值停下来', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      const scope = { ownOnce: () => {} } as never
      cause.noteAdapterBases('z', ['flash', 'cal'], scope)
      let delivered = 0
      // 两边轮流、每次在上一次回调结束 400ms 后才来(超过 ADDON_CAUSE_TAIL_MS,链断了)
      for (let i = 0; i < 30; i++) {
        vi.advanceTimersByTime(400)
        if (cause.addonDeliveryAllowed('z', i % 2 ? 'cal' : 'flash', undefined)) { delivered++; cause.addonDeliveryEnded('z') }
      }
      expect(delivered).toBe(cause.ADDON_LOOP_LIMIT)
      // 静下来之后恢复
      vi.advanceTimersByTime(cause.ADDON_LOOP_GAP_MS + 1)
      expect(cause.addonDeliveryAllowed('z', 'flash', undefined)).toBe(true)
      // 同一边连着来(批量导入)不算绕圈
      for (let i = 0; i < 30; i++) { vi.advanceTimersByTime(10); expect(cause.addonDeliveryAllowed('z', 'flash', undefined)).toBe(true); cause.addonDeliveryEnded('z') }
    } finally {
      vi.useRealTimers()
    }
  })

  it('异步:回调还没落定时另一边做成的事也算它的;叫醒它的那一边不算', async () => {
    env.sources = [BASE('flash', '1.0.0'), BASE('cal', '1.0.0'), ADAPTER('bridge', `
      ctx.bases.flash.on('activity:review', async (e) => { globalThis.__heard.push('review:' + (e.cause || []).join('>')); await new Promise((r) => globalThis.__later.push(r)) })
      ctx.bases.cal.on('activity:added', (e) => globalThis.__heard.push('added:' + (e.cause || []).join('>')))
      ctx.bases.flash.on('activity:other', (e) => globalThis.__heard.push('other:' + (e.cause || []).join('>')))`)]
    await st().loadExternal(); await settle()
    g.__ctx.flash.activity.log('review'); await settle(2)
    g.__ctx.cal.activity.log('added') // 回调还挂着:算它的,不报回
    g.__ctx.flash.activity.log('other') // 叫醒它的那一边:用户接着做的,照报
    await settle(2)
    expect(g.__heard).toEqual(['review:', 'other:'])
    for (const r of g.__later.splice(0)) r()
    await settle(2)
    await new Promise((r) => setTimeout(r, cause.ADDON_CAUSE_TAIL_MS + 20))
    g.__ctx.cal.activity.log('added')
    await settle(2)
    expect(g.__heard).toEqual(['review:', 'other:', 'added:'])
  })
})
