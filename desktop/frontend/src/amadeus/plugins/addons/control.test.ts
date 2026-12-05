// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 5 步(2026-12-05):熔断、只跑原版、排序、最小体检(addons/control.ts)。钉:
 *  ① 开关关着:addonHeld 恒 false,一个订阅不挂、一个 key 不写;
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

const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const BASE = (version = '1.4.2', cmd = 'export') => src('flashcards', `
  ctx.registerCommand({ id: ${JSON.stringify(cmd)}, title: 'Export', run: () => 'exported' })
  ctx.registerCommand({ id: 'start-review', title: 'Start review', run: () => { throw new Error('base own error') } })`, { version })
const ADDON = (id: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, '', { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], ...over })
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
    control.resetAddonControlForTest({ check: checkHookTarget })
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
    // 用真的 checkHookTarget:它按 manifest events 答「activity:other」= absent;体检对信号不当真
    control.resetAddonControlForTest({ check: checkHookTarget })
    env.hooksFor = { anki: [{ kind: 'signal', target: { name: 'activity:other' } }, { kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [{ ...BASE(), events: [{ name: 'review' }] }, ADDON('anki')]
    await st().loadExternal()
    await tick()
    control.runAddonCheckup()
    expect(statuses('anki')).toEqual(['activity:other:ok', 'export:ok'])
    expect(env.inbox).toHaveLength(0)
    // 负对照(NC-e):去掉 control.ts 的 decisive(信号也按 presence 当真)→ 这里是 ['activity:other:mismatch', 'export:paused'] 且发一封信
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
    try {
      for (let i = 0; i < 3; i++) await asyncFault('speak')
      await tick()
      expect(st().activeIds).not.toContain('speak')
      expect(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}speak`)).toBeNull()
    } finally {
      spy.mockRestore()
    }
    control.reenableAddon('speak')
    expect(st().activeIds).toContain('speak')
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
})
