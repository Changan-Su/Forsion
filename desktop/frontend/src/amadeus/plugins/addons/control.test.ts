// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 5 步(2026-12-05):熔断、只跑原版、排序、最小体检(addons/control.ts)。钉:
 *  ① 开关关着:addonHeld 恒 false,一个订阅不挂、一个 key 不写(含原插件记活动时见过的活动名那把);
 *  ② 熔断(检查第 5 条):60 秒内 3 次异步里的错 → 只停责任拓展(不拨开关),同一插件上别的拓展和原插件照常;
 *     原插件自己的错不算到拓展头上;第 3 次在 60 秒外不熔断;开发副本不熔断;「重新启用」/ 用户亲手打开 / 拓展换版本都解开;
 *     别的窗口点了重新启用,本窗的错账跟着清;
 *  ③ 只跑原版:停住原插件上的全部拓展,开关一个不动;关掉各自回到原来的开关状态;
 *  ④ 排序:byBase 按用户排的先后,中间那个关了再开回来,顺序仍是列表上的顺序;
 *  ⑤ 体检(检查第 6 条除样例那半句):四种核对结果各管什么;必需的没对上 → 其余挂接跟着停,可有可无的只停那一条;
 *     对上了自动复原;别的步设的状态不碰;原插件换版把命令改名 → 只有挂在它上面的拓展停,退回旧版恢复,只改标题的放行;
 *     主窗发一封收件箱信,同一结果不重发,非主窗不发;
 *  ⑥ 读不出来的记录:不停住谁,写之前先另存原文;
 *  ⑦ Codex 评审(12-05)补的几条:用户在插件卡上打开即解开(在 ②)、开发副本不吃安装版的停住记录、
 *     错账按版本数(开发副本和安装版分开数)、停住记录读不出来先另存 / 存不下照样停住、收件箱信发失败不记「发过」。
 *  ⑧ 点名的活动信号的判法(12-05 补,替掉「信号一律不当真」的临时闸):删了声明 / 整个 events 删了 → 没对上;这一版真记过 → 对上,
 *     而且在发信前复原、这一次的事件送到;记录没有 / 读不出来 = 不知道;只在变了才写,别的窗口写了 → 重新体检但不再写;200 个封顶。
 *     ⑧ 的负对照(12-05 实跑):checkSignalTarget 不查「以前声明过」→ ⑧ 五条 + addons.test 判法那条红;「没声明」直接当 'absent'
 *     → ⑤ 护栏那条、⑧「记录没有」「读不出来」两条 + addons.test / signals.test 各一条红;signals.ts listening 不算 'mismatch'
 *     → ⑧「真记过」那条 + signals.test 对应那条红;updateJson 不认「没改」→ ⑧「只在变了才写」那条红;updateJson 先另存再判改没改
 *     → ⑧「没什么可并的」那条红;体检不认内存里的「这一版记过」→ ⑧「写不进本机记录」那条红。
 *     评审后返修(12-05):证据只为「待证实」的名字收(探针由 control 说了算):setup 里记的也算、别的名字走原样那条路、
 *     detail 收不下照记证据不发信、从没声明过的不写;信号没对上之后记录坏了 / 清了就放开;另存原文的 storage 事件不触发;
 *     同一份原文只另存一次。负对照(实跑):探针恒答是 → ⑧「log(other) 走原样那条路」+ signals.test ③ 对应那条红;
 *     去掉「unknown 放开信号」→ ⑧「写坏 / 清掉」那条红;storage 事件按前缀认 → ⑧「另存原文」那条红;
 *     不记「已另存」→ ⑧「只另存一次」那条红;起动时不读记录 → ⑧「setup 里」「log(other)」两条红;
 *     unknown / not-yet 对所有种类都放开 → ⑧「写坏 / 清掉」那条红(命令的 not-yet 被放开)。
 * 负对照(12-05 在最终代码上实跑过,见 PR):addonHold 不判 `p.dev` → ⑦ 开发副本两条红;checkup 不认 'not-yet' 为「不知道」→ ⑤ 第一条红;
 *  desiredIds 那行去掉 addonHeld → 11 条红(②③④⑥⑦ 和 ⑤ 换版那条:控制是从 addonHeld 懒启动的,去掉就起不来);
 *  错账不分开发副本 / 停住存不下不记内存 / 开发副本打开照解 / 坏的停住记录不另存 → 各自只红 ⑦ 对应那条。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'
import type { AddonHookInput, AddonPresence } from './types'
import { checkHookTarget } from './presence'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  /** 拓展 setup 那一刻替它登记的挂接(模拟第 2–4 步的 ctx.base 成员登记进表)。 */
  hooksFor: {} as Record<string, Omit<AddonHookInput, 'addonId' | 'baseId'>[]>,
  inbox: [] as { sender: string; title: string; body: string }[],
  toasts: [] as unknown[],
}))
vi.mock('../../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [], writeTextFile: async () => {}, readTextFile: async () => '' },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string }) => { env.inbox.push({ sender: m.sender_id ?? '', title: m.title, body: m.body ?? '' }); return { id: 'm' } }),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn((n: unknown) => { env.toasts.push(n); return 'n' }),
}))
vi.mock('./host', async (importOriginal) => {
  const real = await importOriginal<typeof import('./host')>()
  const { addonHooks } = await import('./hookTable')
  return {
    ...real,
    addonContextBuilt: (id: string, ctx: PluginContext, scope: never, plugins: never) => {
      real.addonContextBuilt(id, ctx, scope, plugins)
      const self = (plugins as { id: string; extends?: { id: string }[] }[]).find((p) => p.id === id)
      for (const h of env.hooksFor[id] ?? []) addonHooks.register({ ...h, addonId: id, baseId: self!.extends![0].id }, scope)
    },
  }
})

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const host = await import('./host')
const { addonHooks } = await import('./hookTable')
const { callAddonStep, runAddonStep, addonFaults, resetAddonFaultsForTest } = await import('./attribution')
const control = await import('./control')
const signals = await import('./signals')
const { createEffectScope } = await import('../effectScope')

const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const BASE = (version = '1.4.2', cmd = 'export') => src('flashcards', `
  ctx.registerCommand({ id: ${JSON.stringify(cmd)}, title: 'Export', run: () => 'exported' })
  ctx.registerCommand({ id: 'start-review', title: 'Start review', run: () => { throw new Error('base own error') } })`, { version })
const ADDON = (id: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, '', { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], ...over })
/** 原插件:把 ctx 留给测试(要它记活动),`events` 不给 = manifest 里整个没有这一项。 */
const FC = (version: string, events?: string[]) => src('flashcards', `globalThis.__fc = ctx
  ctx.registerCommand({ id: 'export', title: 'Export', run: () => 'exported' })`, { version, ...(events ? { events: events.map((name) => ({ name })) } : {}) })
/** 原插件:setup 里就记一次 review(这时拓展还没起来、挂接还没登记)。代码带上版本号:代码一样的换版宿主不重起它。 */
const FC_SETUP_LOG = (version: string) => src('flashcards', `// ${version}
  globalThis.__fc = ctx
  ctx.registerCommand({ id: 'export', title: 'Export', run: () => 'exported' })
  ctx.activity.log('review')`, { version })
/** 拓展:真的 ctx.base.on 点名听 activity:review(收到的名字记进 __heard)。 */
const LISTENER = (over: Partial<ExternalPluginSource> = {}) => ADDON('anki', { code: `ctx.base.on('activity:review', (e) => globalThis.__heard.push(e.name))`, ...over })
const g = globalThis as unknown as { __fc: PluginContext & { activity: { log(e: string, d?: Record<string, unknown>): void } }; __heard: string[] }
const ref = (addonId: string) => ({ addonId, alive: () => st().activeIds.includes(addonId) })
const asyncFault = (addonId: string) => runAddonStep(ref(addonId), async () => { throw new Error(`${addonId} broke`) })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const statuses = (addonId: string) => addonHooks.byAddon(addonId).map((h) => `${h.target.name}:${h.status}`)

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []
  env.hooksFor = {}
  env.inbox = []
  env.toasts = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  control.resetAddonControlForTest()
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  control.resetAddonControlForTest()
  vi.useRealTimers()
})

describe('① 开关关着', () => {
  beforeEach(() => setAddonsEnabledForTest(false))

  it('addonHeld 恒 false;不挂订阅、不写任何 key;只跑原版的记录在也不生效', async () => {
    localStorage.setItem(control.ADDON_CONTROL_KEY, JSON.stringify({ originalOnly: ['flashcards'], order: {} }))
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: 1, errors: [] }))
    const before = { ...localStorage }
    env.sources = [BASE(), ADDON('anki', { blocked: 'api' })]
    await st().loadExternal()
    expect(host.addonHeld({ id: 'anki', name: 'a', version: '0.1.0', setup() {}, extends: [{ id: 'flashcards' }] }, st().plugins)).toBe(false)
    control.addonUserEnabled(st().plugins.find((p) => p.id === 'anki')!) // 插件卡上打开:关着时不读不写
    expect(control.addonControlStartedForTest()).toBe(false)
    expect({ ...localStorage }).toEqual(before)
  })

  it('见过的活动名(12-05 补):关着时原插件声明、记活动都不写那把 key,不挂听活动的那一路', async () => {
    const act = vi.fn()
    window.tangu = { act } as unknown as typeof window.tangu
    try {
      const before = { ...localStorage }
      env.sources = [FC('1.0.0', ['review']), LISTENER({ blocked: 'api' })]
      await st().loadExternal()
      g.__fc.activity.log('review')
      g.__fc.activity.log('other')
      await tick()
      expect(act).toHaveBeenCalledWith('plugin:flashcards:review', undefined) // 原插件照常记
      expect(control.addonControlStartedForTest()).toBe(false)
      expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBeNull()
      expect({ ...localStorage }).toEqual(before)
    } finally {
      delete window.tangu
    }
  })
})

describe('② 熔断(检查第 5 条)', () => {
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'))
  })

  const load = async (over: Partial<ExternalPluginSource> = {}) => {
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }], speak: [{ kind: 'command-before', target: { name: 'start-review' } }] }
    env.sources = [BASE(), ADDON('anki', over), ADDON('speak')]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards', 'anki', 'speak'])
  }

  it('60 秒内 3 次异步里的错 → 只停责任拓展,开关不动;别的拓展、原插件照常;通知一次', async () => {
    await load()
    for (let i = 0; i < 3; i++) { vi.setSystemTime(Date.now() + 15_000); await asyncFault('anki') }
    await tick() // 熔断后的对齐推到这一轮之后(免得在起停当中重入)
    expect(st().activeIds).toEqual(['flashcards', 'speak'])
    expect(st().disabledIds).toEqual([]) // 开关表示用户想不想开:没拨
    expect(control.addonHoldReason(st().plugins.find((p) => p.id === 'anki')!, st().plugins)).toBe('faulted')
    expect(control.addonHold(st().plugins.find((p) => p.id === 'anki')!)!.errors).toEqual(['anki broke', 'anki broke', 'anki broke'])
    expect(addonHooks.byAddon('anki')).toEqual([]) // 它的挂接一并撤了
    expect(addonHooks.byAddon('speak')).toHaveLength(1)
    expect(env.toasts).toHaveLength(1)
    // 停住记进各窗口共用的记录(设置浮窗据此画「已暂停 · 连续出错」)
    expect(JSON.parse(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)!)).toMatchObject({ reason: 'faulted', version: '0.1.0' })
    expect(localStorage.getItem(control.ADDON_CONTROL_KEY)).toBeNull() // 熔断不碰「只跑原版 / 排序」那份
  })

  it('同步抛错(界面回调那一路)也算;第 3 次在 60 秒外不熔断', async () => {
    await load()
    callAddonStep(ref('anki'), () => { throw new Error('sync') })
    vi.setSystemTime(Date.now() + 30_000)
    await asyncFault('anki')
    vi.setSystemTime(Date.now() + 31_000) // 离第一次 61 秒
    await asyncFault('anki')
    expect(st().activeIds).toContain('anki')
    vi.setSystemTime(Date.now() + 1_000)
    await asyncFault('anki') // 60 秒内第 3 次(第 2、3、4 次)
    await tick()
    expect(st().activeIds).not.toContain('anki')
  })

  it('原插件自己的错不算到拓展头上', async () => {
    await load()
    const run = st().commands.find((o) => o.pluginId === 'flashcards' && o.item.id === 'start-review')!.item.run
    for (let i = 0; i < 5; i++) { try { run() } catch { /* 原插件自己的错 */ } }
    expect(addonFaults('anki')).toEqual([])
    expect(addonFaults('speak')).toEqual([])
    expect(st().activeIds).toEqual(['flashcards', 'anki', 'speak'])
  })

  it('开发副本不熔断(照 ctx.internals 的口径),只在控制台说一句', async () => {
    await load({ dev: true })
    for (let i = 0; i < 4; i++) await asyncFault('anki')
    await tick()
    expect(st().activeIds).toContain('anki')
    expect(control.addonHoldReason(st().plugins.find((p) => p.id === 'anki')!, st().plugins)).toBeNull()
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/development copies are not paused/))
  })

  it('重新启用 → 解开、清错账、跑起来;用户在插件卡上亲手打开也解开;拓展换了版本自动解开', async () => {
    await load()
    for (let i = 0; i < 3; i++) await asyncFault('anki')
    await tick()
    control.reenableAddon('anki')
    expect(st().activeIds).toContain('anki')
    expect(addonFaults('anki')).toEqual([])
    // 插件卡 / 详情页的开关走 flipPlugin:关了再开 → 先 addonUserEnabled 再 enable
    for (let i = 0; i < 3; i++) await asyncFault('anki')
    await tick()
    expect(st().activeIds).not.toContain('anki')
    st().disable('anki')
    const anki = st().plugins.find((p) => p.id === 'anki')!
    control.addonUserEnabled(anki); st().enable('anki')
    expect(st().activeIds).toContain('anki')
    expect(control.addonHold(anki)).toBeUndefined()
    // 换版本:旧版的停住记录不作用于新版
    for (let i = 0; i < 3; i++) await asyncFault('anki')
    await tick()
    expect(st().activeIds).not.toContain('anki')
    env.sources = [env.sources[0], ADDON('anki', { version: '0.2.0' }), env.sources[2]]
    await st().reloadOne('anki')
    expect(st().activeIds).toContain('anki')
  })

  it('别的窗口点了重新启用(storage 事件)→ 本窗清掉错账、对齐', async () => {
    await load()
    await asyncFault('anki'); await asyncFault('anki'); await asyncFault('anki')
    await tick()
    expect(st().activeIds).not.toContain('anki')
    localStorage.removeItem(`${control.ADDON_HOLD_PREFIX}anki`)
    window.dispatchEvent(new StorageEvent('storage', { key: `${control.ADDON_HOLD_PREFIX}anki` }))
    expect(st().activeIds).toContain('anki')
    expect(addonFaults('anki')).toEqual([])
    await asyncFault('anki'); await asyncFault('anki') // 清了账:两次不够
    expect(st().activeIds).toContain('anki')
  })
})

describe('③ 只跑原版', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('打开:停住原插件上的全部拓展,开关一个不动;关掉:各自回到原来的开关状态', async () => {
    env.sources = [BASE(), ADDON('anki'), ADDON('speak'), ADDON('backup'), src('other', '')]
    await st().loadExternal()
    st().disable('backup') // 用户自己关着的
    control.setOriginalOnly('flashcards', true)
    expect(st().activeIds).toEqual(['flashcards', 'other'])
    expect(st().disabledIds).toEqual(['backup'])
    control.setOriginalOnly('flashcards', false)
    expect(st().activeIds).toEqual(['flashcards', 'other', 'anki', 'speak'])
    expect(st().disabledIds).toEqual(['backup'])
  })
})

describe('④ 排序', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('byBase 按用户排的先后;中间那个关了再开,派发顺序仍是列表上的顺序', async () => {
    env.hooksFor = Object.fromEntries(['a', 'b', 'c'].map((id) => [id, [{ kind: 'command-after' as const, target: { name: 'export' } }]]))
    env.sources = [BASE(), ADDON('a'), ADDON('b'), ADDON('c')]
    await st().loadExternal()
    control.setAddonOrder('flashcards', ['c', 'a', 'b'])
    expect(addonHooks.byBase('flashcards').map((h) => h.addonId)).toEqual(['c', 'a', 'b'])
    expect(control.addonsOf('flashcards', st().plugins).map((p) => p.id)).toEqual(['c', 'a', 'b'])
    st().disable('a'); st().enable('a') // a 重新登记,登记先后变成 b、c、a
    expect(addonHooks.byBase('flashcards').map((h) => h.addonId)).toEqual(['c', 'a', 'b'])
  })
})

describe('⑤ 体检(检查第 6 条)', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  /** 按目标名喂四种结果。 */
  const feed = (by: Record<string, AddonPresence>) => control.resetAddonControlForTest({ check: (h) => by[h.target.name] ?? 'present' })

  it('只认 present / absent;not-yet、unknown 不动;必需的没对上 → 其余挂接跟着停,对上了复原', async () => {
    const answers: Record<string, AddonPresence> = {}
    feed(answers)
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }, { kind: 'view-insert', target: { name: 'review' } }, { kind: 'data-read', target: { name: 'decks' } }] }
    env.sources = [BASE(), ADDON('anki')]
    await st().loadExternal()
    answers.review = 'not-yet'; answers.decks = 'unknown'
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['export:ok', 'review:ok', 'decks:ok'])
    answers.export = 'absent'
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['export:mismatch', 'review:paused', 'decks:paused'])
    expect(control.addonMismatches('anki').required.map((h) => h.target.name)).toEqual(['export'])
    expect(st().activeIds).toContain('anki') // 只停它对原插件的挂接,不拆它
    answers.export = 'present'
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['export:ok', 'review:ok', 'decks:ok'])
  })

  it('可有可无的那条没对上只停那一条;别的步设的状态不碰', async () => {
    const answers: Record<string, AddonPresence> = { menu: 'absent', export: 'absent' }
    feed(answers)
    env.hooksFor = { anki: [{ kind: 'menu-add', target: { name: 'menu' }, optional: true }, { kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [BASE(), ADDON('anki')]
    await st().loadExternal()
    const exportHook = addonHooks.byAddon('anki').find((h) => h.target.name === 'export')!
    addonHooks.setStatus(exportHook.id, 'faulted') // 别的步(或熔断)设的
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['menu:mismatch', 'export:faulted'])
    expect(control.addonMismatches('anki')).toMatchObject({ required: [], optional: [{ target: { name: 'menu' } }] })
  })

  it('原插件换版把命令改名:只有挂在它上面的拓展停,另一个照常;只改标题的放行;退回旧版自动恢复', async () => {
    // 用第 2 步真的命令核对(presence.ts 的 checkHookTarget,不换假的):原插件落定后还没登记 = 没了(settledBases);没落定 = 还没出现
    // 第 2 期第 2 步:这次启动的汇总信已经发过 → 换版走第 1 期按原插件的那封(汇总那条路见 upgrade.test.ts)
    control.resetAddonControlForTest({ check: checkHookTarget, summary: 'done' })
    env.hooksFor = {
      backup: [{ kind: 'command-after', target: { name: 'export' } }],
      rename: [{ kind: 'command-overlay', target: { name: 'start-review' } }],
    }
    env.sources = [BASE('1.4.2'), ADDON('backup'), ADDON('rename')]
    await st().loadExternal()
    await tick()
    expect(statuses('backup')).toEqual(['export:ok'])
    env.sources = [BASE('1.5.0', 'export-deck'), env.sources[1], env.sources[2]]
    await st().reloadOne('flashcards')
    await tick()
    expect(statuses('backup')).toEqual(['export:mismatch'])
    expect(statuses('rename')).toEqual(['start-review:ok'])
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0]).toMatchObject({ sender: 'plugin:flashcards' })
    env.sources = [BASE('1.4.2'), env.sources[1], env.sources[2]]
    await st().reloadOne('flashcards')
    await tick()
    expect(statuses('backup')).toEqual(['export:ok'])
    expect(st().activeIds).toEqual(['flashcards', 'backup', 'rename'])
  })

  it('听原插件没声明的活动名不算没对上:体检不停它、不连带停别的挂接、不发信(活动日志不查声明,照样送得到)', async () => {
    // 用真的 checkHookTarget:「activity:other」这一版没声明、本机也从没见它声明过 → 判不了('unknown'),不算没对上
    control.resetAddonControlForTest({ check: checkHookTarget })
    env.hooksFor = { anki: [{ kind: 'signal', target: { name: 'activity:other' } }, { kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [{ ...BASE(), events: [{ name: 'review' }] }, ADDON('anki')]
    await st().loadExternal()
    await tick()
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['activity:other:ok', 'export:ok'])
    expect(env.inbox).toHaveLength(0)
    // 负对照(NC-e,12-05 补判法后重跑):checkSignalTarget 把「没声明」直接当 'absent' → 这里是 ['activity:other:mismatch', 'export:paused'] 且发一封信
  })

  it('收件箱信:同一原插件版本同一结果只发一次;非主窗不发', async () => {
    const answers: Record<string, AddonPresence> = { export: 'absent' }
    feed(answers)
    env.hooksFor = { backup: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [BASE(), ADDON('backup')]
    await st().loadExternal()
    control.runAddonCheckup(); control.runAddonCheckup()
    st().disable('backup'); st().enable('backup') // 重新登记,结果一样
    control.runAddonCheckup()
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toMatch(/1\.4\.2/)
    localStorage.clear(); control.resetAddonControlForTest({ check: () => 'absent' })
    history.replaceState(null, '', '?window=floating')
    try {
      st().disable('backup'); st().enable('backup')
      control.runAddonCheckup()
      expect(env.inbox).toHaveLength(1)
    } finally {
      history.replaceState(null, '', '/')
    }
  })
})

describe('⑥ 记录读不出来', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('读不出来 = 不知道:不停住任何拓展;写之前先另存原文', async () => {
    localStorage.setItem(control.ADDON_CONTROL_KEY, '{not json')
    env.sources = [BASE(), ADDON('anki')]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    control.setOriginalOnly('flashcards', true)
    const aside = Object.keys(localStorage).filter((k) => k.startsWith(`${control.ADDON_CONTROL_KEY}.unreadable.`))
    expect(aside).toHaveLength(1)
    expect(localStorage.getItem(aside[0])).toBe('{not json')
    expect(st().activeIds).toEqual(['flashcards'])
  })

  it('读不出来的停住记录 = 没停住;另存不成就不写(不拿空的覆盖原文)', async () => {
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, '{broken')
    localStorage.setItem(control.ADDON_CONTROL_KEY, '{broken')
    env.sources = [BASE(), ADDON('anki')]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.includes('.unreadable.')) throw new Error('quota')
      return setItem(k, v)
    })
    try {
      control.setOriginalOnly('flashcards', true)
    } finally {
      spy.mockRestore()
    }
    expect(localStorage.getItem(control.ADDON_CONTROL_KEY)).toBe('{broken')
  })

  it('声明读不出来(检查第 7 条,12-06 第 7 步):这次清单里少了拓展 / 少了原插件 / 整份读失败 → 拓展不起;停住、排序、发信、见过的活动名、拓展面快照、上次体检几份记录逐项不变(先让几份都有内容,发信记录也非空)', async () => {
    control.resetAddonControlForTest({ check: checkHookTarget, summary: 'done' }) // 汇总信已经发过:换版走第 1 期那封(见上)
    env.hooksFor = { backup: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [FC('1.4.2', ['review']), ADDON('backup'), ADDON('anki')]
    const [fc, backup, anki] = env.sources
    await st().loadExternal()
    await tick()
    // 先让几份记录都有内容:排序、anki 熔断停住、原插件声明过的活动名
    control.setAddonOrder('flashcards', ['anki', 'backup'])
    for (let i = 0; i < 3; i++) await asyncFault('anki')
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'backup'])
    // 发信记录(Codex 12-06 第 13 条:以前这份一直是空的,读失败时把它清掉也看不出来):原插件 1.5.0 把 export 改名 →
    // backup 没对上 → 主窗发一封信、记下发过;再换回 1.4.2,backup 复原,发信记录留着
    const renamed = src('flashcards', `globalThis.__fc = ctx
  ctx.registerCommand({ id: 'export-deck', title: 'Export', run: () => 'exported' })`, { version: '1.5.0', events: [{ name: 'review' }] })
    env.sources = [renamed, backup, anki]
    await st().reloadOne('flashcards')
    await tick(); await tick()
    expect(statuses('backup')).toEqual(['export:mismatch'])
    expect(env.inbox).toHaveLength(1)
    env.sources = [fc, backup, anki]
    await st().reloadOne('flashcards')
    await tick()
    expect(statuses('backup')).toEqual(['export:ok'])
    const KEYS = {
      hold: `${control.ADDON_HOLD_PREFIX}anki`, // 停住记录
      prefs: control.ADDON_CONTROL_KEY, // 只跑原版 + 排序
      notified: 'forsion.pluginAddons.notified', // 发信记录
      events: control.ADDON_EVENTS_KEY, // 见过的活动名
      // 第 2 期第 1 步加的两份:原插件拓展面的快照(1.4.2 / 1.5.0 两版)、两个拓展上次体检的记录
      surface: 'forsion.pluginAddons.surface.v1.flashcards',
      checkedBackup: 'forsion.pluginAddons.checked.v1.backup',
      checkedAnki: 'forsion.pluginAddons.checked.v1.anki',
    } as const
    const records = () => Object.fromEntries(Object.entries(KEYS).map(([k, key]) => [k, localStorage.getItem(key)])) as Record<keyof typeof KEYS, string | null>
    const held = records()
    expect(JSON.parse(held.hold ?? 'null')).toMatchObject({ reason: 'faulted', version: '0.1.0' })
    expect(JSON.parse(held.prefs ?? 'null')).toMatchObject({ order: { flashcards: ['anki', 'backup'] } })
    expect(JSON.parse(held.notified ?? 'null')).toEqual({ flashcards: { version: '1.5.0', sent: ['backup:mismatch'] } })
    expect(JSON.parse(held.events ?? 'null')).toMatchObject({ flashcards: { declared: ['review'] } })
    expect(JSON.parse(held.surface ?? 'null').versions.map((x: { version: string }) => x.version)).toEqual(['1.5.0', '1.4.2'])
    expect(JSON.parse(held.checkedBackup ?? 'null')).toMatchObject({ base: 'flashcards', baseVersion: '1.4.2', state: 'running' })
    expect(JSON.parse(held.checkedAnki ?? 'null')).toMatchObject({ base: 'flashcards', baseVersion: '1.4.2' })
    const snap = () => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('forsion.pluginAddons.')).sort().map((k) => [k, localStorage.getItem(k)]))
    const before = snap()
    expect(Object.keys(before).sort()).toEqual(Object.values(KEYS).slice().sort())
    const inbox = env.inbox.length
    /** 逐项比(哪一份变了一眼看出来),再整体比(没有多出别的 key)。 */
    const unchanged = (step: string) => {
      const now = records()
      expect(now.hold, `${step}:停住记录`).toBe(held.hold)
      expect(now.prefs, `${step}:排序`).toBe(held.prefs)
      expect(now.notified, `${step}:发信记录`).toBe(held.notified)
      expect(now.events, `${step}:见过的活动名`).toBe(held.events)
      expect(now.surface, `${step}:拓展面快照`).toBe(held.surface)
      expect(now.checkedBackup, `${step}:上次体检(backup)`).toBe(held.checkedBackup)
      expect(now.checkedAnki, `${step}:上次体检(anki)`).toBe(held.checkedAnki)
      expect(snap(), step).toEqual(before)
    }
    // 拓展的 manifest.json 读不出来:主进程整条不列(ipc.addons.test ③e)→ 它不起,别人照常。
    // 两个都试:被停住的那个(停住记录不能因为这次没列出来就被当成没了、清掉)和没停住的那个
    env.sources = [fc, backup]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'backup'])
    unchanged('少了 anki')
    env.sources = [fc, anki]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards'])
    unchanged('少了 backup')
    // 原插件的 manifest.json 读不出来:拓展等它、不起,不发「没对上」的信
    env.sources = [ADDON('backup'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual([])
    unchanged('少了原插件')
    expect(env.inbox).toHaveLength(inbox)
    // 整份清单读失败(不是「都没了」):保持现状,也不写
    env.sources = [FC('1.4.2', ['review']), ADDON('backup'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'backup'])
    unchanged('读回来')
    const api = await import('../../api')
    const spy = vi.spyOn(api.amadeus, 'listPlugins').mockRejectedValueOnce(new Error('EACCES'))
    try { await st().loadExternal() } finally { spy.mockRestore() }
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'backup'])
    // 读回来以后照原样:anki 仍停住、排序仍是用户排的、发信记录还是那一条
    unchanged('整份读失败')
    expect(addonHooks.byBase('flashcards').map((h) => h.addonId)).toEqual(['backup'])
    expect(env.inbox).toHaveLength(inbox)
    // 负对照(12-06 实跑):runAddonCheckup 里临时加「原插件这次没列出来就清掉发信记录」→ 这条在「少了原插件:发信记录」红;
    // 同一改动下,改之前的这条(发信记录一直是空的)照样绿
  })
})

describe('⑦ 评审补的几条', () => {
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'))
  })

  it('开发副本不吃同 id 同版本安装版留下的停住记录', async () => {
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: 1, errors: ['x'] }))
    env.sources = [BASE(), ADDON('anki', { dev: true })]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
  })

  it('错账按版本数:旧版记的两次不算到新版头上', async () => {
    env.sources = [BASE(), ADDON('anki')]
    await st().loadExternal()
    await asyncFault('anki'); await asyncFault('anki')
    env.sources = [env.sources[0], ADDON('anki', { version: '0.2.0' })]
    await st().reloadOne('anki')
    await asyncFault('anki')
    await tick()
    expect(st().activeIds).toContain('anki')
  })

  it('开发副本的错账不算到同版本的安装版头上;开发副本亲手打开不解安装版的停住记录', async () => {
    env.sources = [BASE(), ADDON('anki', { dev: true })]
    await st().loadExternal()
    await asyncFault('anki'); await asyncFault('anki')
    env.sources = [env.sources[0], ADDON('anki')]
    await st().reloadOne('anki')
    await asyncFault('anki')
    await tick()
    expect(st().activeIds).toContain('anki')
    // 安装版被停住;换成开发副本、在插件卡上亲手打开:那条记录留着(换回安装版仍停住)
    await asyncFault('anki'); await asyncFault('anki')
    await tick()
    expect(st().activeIds).not.toContain('anki')
    env.sources = [env.sources[0], ADDON('anki', { dev: true })]
    await st().reloadOne('anki')
    control.addonUserEnabled(st().plugins.find((p) => p.id === 'anki')!)
    expect(st().activeIds).toContain('anki')
    expect(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)).not.toBeNull()
  })

  it('停住记录读不出来时:熔断写之前先另存原文;存不下也照样在这个窗口停住', async () => {
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, '{broken')
    env.sources = [BASE(), ADDON('anki'), ADDON('speak')]
    await st().loadExternal()
    for (let i = 0; i < 3; i++) await asyncFault('anki')
    await tick()
    expect(st().activeIds).not.toContain('anki')
    const aside = Object.keys(localStorage).filter((k) => k.startsWith(`${control.ADDON_HOLD_PREFIX}anki.unreadable.`))
    expect(aside.map((k) => localStorage.getItem(k))).toEqual(['{broken'])
    // 存储写不进去:speak 照样停住(只在这个窗口),重新启用照样解开
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.startsWith(control.ADDON_HOLD_PREFIX)) throw new Error('quota')
      return setItem(k, v)
    })
    const removeItem = localStorage.removeItem.bind(localStorage)
    const remove = vi.spyOn(localStorage, 'removeItem').mockImplementation((k: string) => {
      if (k === `${control.ADDON_HOLD_PREFIX}speak`) throw new Error('unavailable')
      removeItem(k)
    })
    try {
      for (let i = 0; i < 3; i++) await asyncFault('speak')
      await tick()
      expect(st().activeIds).not.toContain('speak')
      expect(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}speak`)).toBeNull()
      control.reenableAddon('speak')
      expect(st().activeIds).toContain('speak')
    } finally {
      remove.mockRestore()
      spy.mockRestore()
    }
  })

  it('收件箱信发失败:不记「发过」(下次运行还会发),这次运行不反复敲', async () => {
    const { postInboxMessage } = await import('../../../services/backendService')
    const post = vi.mocked(postInboxMessage)
    post.mockClear()
    post.mockRejectedValueOnce(new Error('offline'))
    control.resetAddonControlForTest({ check: () => 'absent' })
    env.hooksFor = { backup: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [BASE(), ADDON('backup')]
    await st().loadExternal()
    control.runAddonCheckup(); await tick()
    control.runAddonCheckup(); await tick()
    expect(post).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('forsion.pluginAddons.notified')).toBeNull()
    // 「下次运行」:这次运行的尝试记号清掉,再核一遍 → 发出去、记下
    control.resetAddonControlForTest({ check: () => 'absent' })
    control.runAddonCheckup(); await tick()
    expect(env.inbox).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('forsion.pluginAddons.notified')!).flashcards).toMatchObject({ version: '1.4.2' })
  })

  it('收件箱信发失败(引擎晚起,12-11):同一次运行里按退避补发,补上之后记「发过」,同一结果不再发', async () => {
    const { postInboxMessage } = await import('../../../services/backendService')
    const post = vi.mocked(postInboxMessage)
    post.mockClear()
    post.mockRejectedValueOnce(new Error('offline'))
    control.resetAddonControlForTest({ check: () => 'absent', inboxRetryMs: 20 })
    env.hooksFor = { backup: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [BASE(), ADDON('backup')]
    await st().loadExternal()
    control.runAddonCheckup(); await tick()
    expect(post).toHaveBeenCalledTimes(1)
    expect(env.inbox).toHaveLength(0)
    for (let i = 0; i < 300 && env.inbox.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(env.inbox).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('forsion.pluginAddons.notified')!).flashcards).toMatchObject({ version: '1.4.2' })
    await new Promise((r) => setTimeout(r, 100))
    control.runAddonCheckup(); await tick()
    expect(post).toHaveBeenCalledTimes(2)
  })
})

describe('⑧ 点名的活动信号:体检判法(12-05 补,去掉「信号一律不当真」那道闸)', () => {
  beforeEach(() => {
    control.resetAddonControlForTest({ summary: 'done' }) // 这一组按第 1 期按原插件的那封信判(这次启动的汇总信已经发过)
    setAddonsEnabledForTest(true)
    window.tangu = { act: vi.fn() } as unknown as typeof window.tangu
    g.__heard = []
    // 拓展的命令挂接(必需):信号那条没对上时它跟着停
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }] }
  })
  afterEach(() => { delete window.tangu })

  const OK = ['export:ok', 'activity:review:ok']
  const BROKEN = ['export:paused', 'activity:review:mismatch']
  const seenRecord = () => JSON.parse(localStorage.getItem(control.ADDON_EVENTS_KEY) ?? 'null')
  const load = async (base: ExternalPluginSource) => {
    env.sources = [base, LISTENER()]
    await st().loadExternal()
    await tick()
  }
  /** 原插件换版(拓展跟着重起、重新登记),等体检落定。 */
  const swapBase = async (base: ExternalPluginSource) => {
    env.sources = [base, ...env.sources.slice(1)]
    await st().reloadOne('flashcards')
    await tick()
  }

  it('原插件新版删掉一个声明过的活动名 → 没对上(其余挂接跟着停、发信);退回旧版(重新声明)自动复原', async () => {
    await load(FC('1.0.0', ['review', 'other']))
    expect(statuses('anki')).toEqual(OK)
    expect(seenRecord()).toEqual({ flashcards: { declared: ['review', 'other'], logged: {} } })
    await swapBase(FC('1.1.0', ['other']))
    expect(statuses('anki')).toEqual(BROKEN)
    expect(control.addonMismatches('anki').required.map((h) => h.target.name)).toEqual(['activity:review'])
    expect(env.inbox).toHaveLength(1)
    await swapBase(FC('1.0.0', ['review', 'other']))
    expect(statuses('anki')).toEqual(OK)
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
  })

  it('原插件新版把整个 events 删了也判得出(按以前见过的声明)', async () => {
    await load(FC('1.0.0', ['review']))
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN)
  })

  it('没声明但这一版真记过 → 对上:证据同步记下、体检在发信前复原,这一次的事件也送到;只认这一版', async () => {
    await load(FC('1.0.0', ['review']))
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN) // 唯一的听众没对上:原插件记活动也要走带上报的那条路,不然证据永远来不了
    g.__fc.activity.log('other') // 别的没声明的名字:不是这条挂接的证据
    await tick()
    expect(statuses('anki')).toEqual(BROKEN)
    g.__fc.activity.log('review', { cards: 5 })
    expect(g.__heard).toEqual([]) // 同步那一刻还没发
    expect(seenRecord().flashcards.logged).toEqual({ review: '1.1.0' }) // 证据同步落进本机记录
    await tick() // 一个宏任务:微任务里的体检先复原,flush 再按当时的挂接表发
    expect(statuses('anki')).toEqual(OK)
    expect(g.__heard).toEqual(['review'])
    expect(env.inbox).toHaveLength(1) // 没对上那会儿发过的那封(复原不再发)
    // 下次运行(内存清掉):凭本机记录照样对上
    control.resetAddonControlForTest()
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(OK)
    // 再换一版、这一版还没记过:又没对上
    await swapBase(FC('1.2.0'))
    expect(statuses('anki')).toEqual(BROKEN)
  })

  it('记录没有:第一次见原插件就是没声明的那一版 → 判不了,照常送达', async () => {
    await load(FC('1.1.0'))
    expect(statuses('anki')).toEqual(OK)
    g.__fc.activity.log('review')
    await tick()
    expect(g.__heard).toEqual(['review'])
    expect(env.inbox).toHaveLength(0)
  })

  it('记录读不出来 = 不知道:不判没对上、不停;写之前先另存原文(多次体检只另存一次);另存不成就不写', async () => {
    const broken = JSON.stringify({ flashcards: { declared: ['review'], logged: 'oops' } }) // 形状不对:整份当读不出来
    localStorage.setItem(control.ADDON_EVENTS_KEY, broken)
    await load(FC('1.1.0', ['other']))
    control.runAddonCheckup(); control.runAddonCheckup()
    expect(statuses('anki')).toEqual(OK)
    const aside = Object.keys(localStorage).filter((k) => k.startsWith(`${control.ADDON_EVENTS_KEY}.unreadable.`))
    expect(aside.map((k) => localStorage.getItem(k))).toEqual([broken])
    expect(seenRecord()).toEqual({ flashcards: { declared: ['other'], logged: {} } })
    // 另存不成:原文原样留着,体检和记活动都不写;照常送达
    localStorage.setItem(control.ADDON_EVENTS_KEY, '{broken')
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.includes('.unreadable.')) throw new Error('quota')
      return setItem(k, v)
    })
    try {
      control.runAddonCheckup()
      g.__fc.activity.log('review')
      await tick()
    } finally {
      spy.mockRestore()
    }
    expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBe('{broken')
    expect(statuses('anki')).toEqual(OK)
    expect(g.__heard).toEqual(['review'])
  })

  it('记录读不出来、原插件又没什么可并的:多次体检一份都不另存、原文不动(没改就不写,不在两个窗口间来回另存)', async () => {
    localStorage.setItem(control.ADDON_EVENTS_KEY, '{broken')
    await load(FC('1.1.0'))
    control.runAddonCheckup(); control.runAddonCheckup(); control.runAddonCheckup()
    expect(statuses('anki')).toEqual(OK)
    expect(Object.keys(localStorage).filter((k) => k.includes('.unreadable.'))).toEqual([])
    expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBe('{broken')
  })

  it('「这一版记过」写不进本机记录(存储满)时,这个窗口照样认:没对上的挂接复原、事件送到', async () => {
    await load(FC('1.0.0', ['review']))
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN)
    const raw = localStorage.getItem(control.ADDON_EVENTS_KEY)
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.startsWith(control.ADDON_EVENTS_KEY)) throw new Error('quota')
      return setItem(k, v)
    })
    try {
      g.__fc.activity.log('review')
      await tick()
    } finally {
      spy.mockRestore()
    }
    expect(statuses('anki')).toEqual(OK)
    expect(g.__heard).toEqual(['review'])
    expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBe(raw)
    expect(seenRecord().flashcards.logged).toEqual({})
  })

  it('只在内容变了才写;别的窗口写了这把 key → 重新体检一次,这次体检不再写', async () => {
    const writes: string[] = []
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.startsWith(control.ADDON_EVENTS_KEY)) writes.push(k)
      return setItem(k, v)
    })
    try {
      await load(FC('1.0.0', ['review']))
      expect(writes).toHaveLength(1)
      control.runAddonCheckup(); control.runAddonCheckup()
      expect(writes).toHaveLength(1)
      await swapBase(FC('1.1.0')) // 没对上;集合没长,不写
      expect(statuses('anki')).toEqual(BROKEN)
      expect(writes).toHaveLength(1)
      // 别的窗口里同一版记过 review,写下了证据(不经这个窗口的 setItem)
      Storage.prototype.setItem.call(localStorage, control.ADDON_EVENTS_KEY, JSON.stringify({ flashcards: { declared: ['review'], logged: { review: '1.1.0' } } }))
      window.dispatchEvent(new StorageEvent('storage', { key: control.ADDON_EVENTS_KEY }))
      await tick()
      expect(statuses('anki')).toEqual(OK)
      expect(writes).toHaveLength(1)
      // 这一版再记两次:证据早就有了,不写
      g.__fc.activity.log('review'); g.__fc.activity.log('review')
      await tick()
      expect(g.__heard).toEqual(['review', 'review'])
      expect(writes).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })

  // ── 12-05 评审后返修:证据只为「待证实」的名字收(control 的探针说了算) ──

  it('待证实的名字在原插件 setup 里(拓展的挂接还没登记)就记成功 → 拓展登记后体检不判没对上(起动、换版都是)', async () => {
    localStorage.setItem(control.ADDON_EVENTS_KEY, JSON.stringify({ flashcards: { declared: ['review'], logged: {} } }))
    await load(FC_SETUP_LOG('1.1.0')) // 以前见它声明过 review;这一版没声明、在 setup 里记
    expect(statuses('anki')).toEqual(OK)
    expect(seenRecord().flashcards.logged).toEqual({ review: '1.1.0' })
    await swapBase(FC_SETUP_LOG('1.2.0')) // 换版:新版的 setup 在体检(微任务)之前就跑了,待证实按此刻装着的版本现算
    expect(statuses('anki')).toEqual(OK)
    expect(seenRecord().flashcards.logged).toEqual({ review: '1.2.0' })
    expect(env.inbox).toHaveLength(0)
  })

  it('只有 review 待证实时:log(other) 走原样那条路(同一个返回值、不入队、不碰 detail);review 记成一次后同一版再记也回到原样那条路', async () => {
    localStorage.setItem(control.ADDON_EVENTS_KEY, JSON.stringify({ flashcards: { declared: ['review'], logged: {} } }))
    env.sources = [FC('1.1.0')]
    await st().loadExternal()
    control.startAddonControl() // 没有拓展时控制不会自己起来;手动起,探针挂上
    const sentinel = { same: true }
    const inner = vi.fn((_e: string, _d?: unknown) => sentinel)
    const ctx = { activity: { log: inner } } as unknown as PluginContext
    signals.tapBaseContext('flashcards', ctx, createEffectScope('flashcards'))
    const log = (ctx.activity as unknown as { log(e: string, d?: unknown): unknown }).log
    let touched = 0
    const count = <T extends unknown[], R>(f: (...a: T) => R) => (...a: T): R => { touched++; return f(...a) }
    const watched = () => new Proxy({}, {
      ownKeys: count((t: object) => Reflect.ownKeys(t)),
      get: count((t: object, k: PropertyKey) => Reflect.get(t, k)),
      getOwnPropertyDescriptor: count((t: object, k: PropertyKey) => Reflect.getOwnPropertyDescriptor(t, k)),
      getPrototypeOf: count((t: object) => Reflect.getPrototypeOf(t)),
    })
    try {
      const d1 = watched()
      expect(log('other', d1)).toBe(sentinel)
      expect(touched).toBe(0) // 先看计数:下面的断言比较参数时自己会碰到它
      expect(inner.mock.lastCall?.[0]).toBe('other')
      expect(inner.mock.lastCall?.[1]).toBe(d1)
      expect(signals.queuedSignalsForTest()).toBe(0)
      log('review') // 待证实:记下证据
      expect(seenRecord().flashcards.logged).toEqual({ review: '1.1.0' })
      await tick()
      const d2 = watched()
      expect(log('review', d2)).toBe(sentinel) // 同一版再记:不再待证实,也没有 ok 的听众
      expect(touched).toBe(0)
      expect(signals.queuedSignalsForTest()).toBe(0)
    } finally {
      signals.resetAddonSignalsForTest()
    }
  })

  it('detail 过不了 IPC(收不下)时:证据照记、挂接复原,但这一次不发信', async () => {
    await load(FC('1.0.0', ['review']))
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN)
    g.__fc.activity.log('review', { fn: () => 1 } as never)
    await tick()
    expect(statuses('anki')).toEqual(OK)
    expect(seenRecord().flashcards.logged).toEqual({ review: '1.1.0' })
    expect(g.__heard).toEqual([])
    g.__fc.activity.log('review')
    await tick()
    expect(g.__heard).toEqual(['review'])
  })

  it('从没声明过的名字(有拓展点名听着)记多少次、换几版都不写记录', async () => {
    const writes: string[] = []
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.startsWith(control.ADDON_EVENTS_KEY)) writes.push(k)
      return setItem(k, v)
    })
    try {
      env.sources = [FC('1.0.0', ['review']), LISTENER({ code: `ctx.base.on('activity:never', (e) => globalThis.__heard.push(e.name))` })]
      await st().loadExternal()
      await tick()
      const before = writes.length
      for (let i = 0; i < 5; i++) g.__fc.activity.log('never')
      await tick()
      await swapBase(FC('1.1.0', ['review']))
      for (let i = 0; i < 5; i++) g.__fc.activity.log('never')
      await tick()
      expect(writes).toHaveLength(before)
      expect(seenRecord().flashcards.logged).toEqual({})
      expect(g.__heard).toHaveLength(10) // 照常送达
    } finally {
      spy.mockRestore()
    }
  })

  it('没对上之后记录被写坏 / 被清掉(storage 事件)→ 信号那条放开、兄弟挂接跟着恢复;命令类的 not-yet 不受影响', async () => {
    const answers: Record<string, AddonPresence> = { gone: 'absent' }
    control.resetAddonControlForTest({ check: (h, e) => (h.kind === 'signal' ? checkHookTarget(h, e) : answers[h.target.name] ?? 'present') })
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }], backup: [{ kind: 'command-after', target: { name: 'gone' } }] }
    env.sources = [FC('1.0.0', ['review']), LISTENER(), ADDON('backup')]
    await st().loadExternal()
    await tick()
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN)
    expect(statuses('backup')).toEqual(['gone:mismatch'])
    answers.gone = 'not-yet'
    // 别的窗口把记录写坏了
    Storage.prototype.setItem.call(localStorage, control.ADDON_EVENTS_KEY, '{broken')
    window.dispatchEvent(new StorageEvent('storage', { key: control.ADDON_EVENTS_KEY }))
    await tick()
    expect(statuses('anki')).toEqual(OK)
    expect(statuses('backup')).toEqual(['gone:mismatch'])
    // 记录又对了(又判得出没了)→ 再被清掉
    Storage.prototype.setItem.call(localStorage, control.ADDON_EVENTS_KEY, JSON.stringify({ flashcards: { declared: ['review'], logged: {} } }))
    window.dispatchEvent(new StorageEvent('storage', { key: control.ADDON_EVENTS_KEY }))
    await tick()
    expect(statuses('anki')).toEqual(BROKEN)
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    await tick()
    expect(statuses('anki')).toEqual(OK)
    expect(statuses('backup')).toEqual(['gone:mismatch'])
  })

  it('另存原文(.unreadable.*)的 storage 事件不触发体检;主记录的才触发', async () => {
    await load(FC('1.0.0', ['review']))
    await swapBase(FC('1.1.0'))
    expect(statuses('anki')).toEqual(BROKEN)
    Storage.prototype.setItem.call(localStorage, control.ADDON_EVENTS_KEY, JSON.stringify({ flashcards: { declared: ['review'], logged: { review: '1.1.0' } } }))
    window.dispatchEvent(new StorageEvent('storage', { key: `${control.ADDON_EVENTS_KEY}.unreadable.1` }))
    await tick()
    expect(statuses('anki')).toEqual(BROKEN)
    window.dispatchEvent(new StorageEvent('storage', { key: control.ADDON_EVENTS_KEY }))
    await tick()
    expect(statuses('anki')).toEqual(OK)
  })

  it('读不出来的同一份原文只另存一次:主记录一直写不进去(存储满)时,每次体检照样试着写,不再多存一份', async () => {
    localStorage.setItem(control.ADDON_EVENTS_KEY, '{broken')
    let backups = 0
    let mainTries = 0
    const setItem = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k === control.ADDON_EVENTS_KEY) { mainTries++; throw new Error('quota') }
      if (k.startsWith(`${control.ADDON_EVENTS_KEY}.unreadable.`)) backups++
      return setItem(k, v)
    })
    try {
      await load(FC('1.1.0', ['other']))
      control.runAddonCheckup(); control.runAddonCheckup(); control.runAddonCheckup()
    } finally {
      spy.mockRestore()
    }
    expect(backups).toBe(1)
    expect(mainTries).toBeGreaterThanOrEqual(3)
    expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBe('{broken')
    expect(statuses('anki')).toEqual(OK)
  })

  it('每个原插件最多记 200 个声明过的名字,满了不再加(也不再写)', async () => {
    const many = Array.from({ length: 250 }, (_, i) => `e${i}`)
    await load(FC('1.0.0', ['review', ...many]))
    const declared = seenRecord().flashcards.declared as string[]
    expect(declared).toHaveLength(control.ADDON_EVENTS_CAP)
    expect(declared[0]).toBe('review')
    const raw = localStorage.getItem(control.ADDON_EVENTS_KEY)
    await swapBase(FC('1.1.0', [...many].reverse()))
    expect(localStorage.getItem(control.ADDON_EVENTS_KEY)).toBe(raw)
    expect(statuses('anki')).toEqual(BROKEN) // review 记在里面:照样判得出删了
  })
})
