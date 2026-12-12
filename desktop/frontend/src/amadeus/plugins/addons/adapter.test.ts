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
    peekPluginData: async (id: string, addonId?: string) => { if (!addonId) throw new Error('addon-data-denied: no-addon'); return env.data.get(id) ?? null },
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

  it('另一边认不准(两份商店安装同一个包名,别名表不认)→ 宁可算还在、留着(Codex 12-09)', async () => {
    const m1 = 'market-11111111-1111-4111-8111-111111111111', m2 = 'market-22222222-2222-4222-8222-222222222222'
    env.sources = [BASE('flash', '1.0.0'), { ...BASE(m1, '1.0.0'), packageId: 'cal' }, { ...BASE(m2, '1.0.0'), packageId: 'cal' }, ADAPTER('bridge', '')]
    await st().loadExternal(); await settle()
    const plan = control.adapterUninstallPlan(plugin('flash'), st().plugins)
    expect(plan.map((x) => [x.addon.id, x.goes])).toEqual([['bridge', false]])
    expect([m1, m2]).toContain(plan[0].other?.id)
    // 负对照(实跑):adapterOtherInstall 只看 basesOfAddon → goes = true(会把它挪进回收站)
  })
})

describe('① 两项对到同一个装着的插件', () => {
  it('一项写包名、一项写那份安装的 market-<UUID> → 拒载(要两个不同的插件)', async () => {
    const { markAddonChains } = await import('../pluginDeps')
    const m = 'market-33333333-3333-4333-8333-333333333333'
    type S = { id: string; packageId?: string; extends?: { id: string }[]; code: string; blocked?: string; blockedReason?: string }
    const out = markAddonChains<S>([{ id: m, packageId: 'cal', code: 'x' }, { id: 'bridge', extends: [{ id: 'cal' }, { id: m }], code: 'y' }, { id: 'ok', extends: [{ id: 'cal' }, { id: 'flash' }], code: 'z' }])
    expect(out[1]).toMatchObject({ blocked: 'invalid', code: '' })
    expect(out[1].blockedReason).toMatch(/same installed plugin/)
    expect(out[2].blocked).toBeUndefined()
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

  it('样例沙箱里只认自有的 baseData / baseDataBy:沙箱里的插件改了 Object.prototype 也放宽不了(Codex 12-09)', () => {
    const solo = { id: 'solo', extends: [{ id: 'flash' }] }
    window.tangu = { sandbox: { self: { pluginId: 'solo', samples: { baseData: false } } } } as unknown as typeof window.tangu
    const proto = Object.prototype as Record<string, unknown>
    proto.baseDataBy = { flash: true }
    try {
      expect(addonBaseDataAllowed(solo, [], 'flash')).toBe(false) // 负对照(实跑):读 samples.baseDataBy 不查自有 → true
    } finally { delete proto.baseDataBy }
    proto.baseData = true
    try {
      window.tangu = { sandbox: { self: { pluginId: 'solo', samples: {} } } } as unknown as typeof window.tangu
      expect(addonBaseDataAllowed(solo, [], 'flash')).toBe(false)
    } finally { delete proto.baseData }
    // 改写 hasOwnProperty 让检查失败:也不落到「本机做的」那一支(被测拓展在样例沙箱里是开发副本)(Codex 12-09 二审)
    const dev = { ...solo, dev: true }
    const saved = Object.prototype.hasOwnProperty
    window.tangu = { sandbox: { self: { pluginId: 'solo', samples: { baseData: false } } } } as unknown as typeof window.tangu
    Object.prototype.hasOwnProperty = () => false
    try {
      expect(addonBaseDataAllowed(dev, [], 'flash')).toBe(false) // 负对照(实跑):用调用时的 hasOwnProperty → 当成不在沙箱里 → true
    } finally { Object.prototype.hasOwnProperty = saved }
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

  it('只有投给它的信号开窗口:命令前后那一步、界面、菜单只压帧 —— 另一边紧跟着的事照报(check:addons AD1)', () => {
    const scope = { ownOnce: () => {} } as never
    cause.noteAdapterBases('z', ['flash', 'cal'], scope)
    cause.withAddonCause({ addonId: 'z' }, () => undefined)
    expect(cause.addonCauseNow('cal')).toBeUndefined() // 负对照(实跑):不看 signal、一律开窗口 → ['z']
    cause.withAddonCause({ addonId: 'z', signal: true }, () => undefined)
    expect(cause.addonCauseNow('cal')).toEqual(['z'])
  })

  it('外面那一帧不丢:X 的回调里同步触发了 Y 的回调,Y 引起的事链上 X 在 Y 前(Codex 12-09)', () => {
    expect(cause.withAddonCause({ addonId: 'x' }, () => cause.withAddonCause({ addonId: 'y' }, () => cause.addonCauseNow('flash')))).toEqual(['x', 'y'])
    expect(cause.withAddonCause({ addonId: 'x', cause: ['w'] }, () => cause.withAddonCause({ addonId: 'y', cause: ['v'] }, () => cause.addonCauseNow('flash')))).toEqual(['w', 'x', 'v', 'y'])
  })

  it('拓展停用 / 重载之后,旧的那段窗口作废;自定义 thenable 不替它多调一次 then(Codex 12-09)', () => {
    cause.noteAdapterBases('z', ['flash', 'cal'], { ownOnce: () => {} } as never)
    cause.withAddonCause({ addonId: 'z', signal: true }, () => undefined)
    expect(cause.addonCauseNow('cal')).toEqual(['z'])
    cause.noteAdapterBases('z', ['flash', 'cal'], { ownOnce: () => {} } as never) // 重载:换了一次装载
    expect(cause.addonCauseNow('cal')).toBeUndefined()
    let thens = 0
    const custom = { then: (ok: (v: boolean) => void) => { thens++; ok(true) } }
    expect(cause.withAddonCause({ addonId: 'z', signal: true }, () => custom)).toBe(custom)
    expect(thens).toBe(0)
  })

  it('兜底阈值:一边一直在报(每秒存一次)、另一边偶尔来一次 → 攒不够、不压;压着时只有还在换边的事续上(Codex 12-09)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      cause.noteAdapterBases('z', ['flash', 'cal'], { ownOnce: () => {} } as never)
      const deliver = (side: string): boolean => { const ok = cause.addonDeliveryAllowed('z', side, undefined); if (ok) cause.addonDeliveryEnded('z'); return ok }
      // 闪卡每秒一次(像每秒存一次的计时器),日历每 5 秒一次,两分钟:一次都不压
      let held = 0
      for (let i = 1; i <= 120; i++) {
        vi.advanceTimersByTime(1000)
        if (!deliver('flash')) held++
        if (i % 5 === 0 && !deliver('cal')) held++
      }
      expect(held).toBe(0) // 负对照(实跑):换边次数不按时间段数 → 这里会压
      // 真绕起来(两边轮流、每 400ms)→ 压住;之后只剩闪卡每秒一次:不续,离最后一次换边过了 GAP 就恢复
      vi.advanceTimersByTime(cause.ADDON_LOOP_GAP_MS + 1)
      let delivered = 0
      for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(400); if (deliver(i % 2 ? 'cal' : 'flash')) delivered++ }
      expect(delivered).toBe(cause.ADDON_LOOP_LIMIT)
      const after: boolean[] = []
      for (let i = 0; i < 4; i++) { vi.advanceTimersByTime(1000); after.push(deliver('flash')) }
      expect(after.slice(2)).toEqual([true, true]) // 负对照(实跑):压着时同一边的事也续 → 一直 false
    } finally {
      vi.useRealTimers()
    }
  })

  it('兜底阈值:慢一点的绕法(回调要 800ms、另一边 1 秒后才反应)和一圈里一边来两次的也拦得住(Codex 12-09 二审)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      cause.noteAdapterBases('z', ['flash', 'cal'], { ownOnce: () => {} } as never)
      let delivered = 0
      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(1000)
        if (!cause.addonDeliveryAllowed('z', i % 2 ? 'cal' : 'flash', undefined)) continue
        delivered++
        vi.advanceTimersByTime(800) // 回调跑 800ms 才结束
        cause.addonDeliveryEnded('z')
      }
      expect(delivered).toBe(cause.ADDON_LOOP_LIMIT) // 负对照(实跑):按 12 秒的时间段数换边 → 20 次全放行
      cause.noteAdapterBases('y', ['flash', 'cal'], { ownOnce: () => {} } as never)
      const sides = ['flash', 'cal', 'cal', 'flash', 'flash', 'cal', 'cal', 'flash', 'flash', 'cal', 'cal', 'flash', 'flash', 'cal', 'cal', 'flash', 'flash', 'cal', 'cal', 'flash']
      let got = 0
      for (const side of sides) { vi.advanceTimersByTime(300); if (cause.addonDeliveryAllowed('y', side, undefined)) { got++; cause.addonDeliveryEnded('y') } }
      expect(got).toBeLessThan(sides.length) // 一来两回也算在绕(同一边连着来不到 ADDON_LOOP_SAME_SIDE_RESET 次不清零)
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
