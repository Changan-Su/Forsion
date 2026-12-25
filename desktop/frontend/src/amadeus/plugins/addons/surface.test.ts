// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 1 步「地基」:原插件「拓展面」按版本落盘的快照 + 每个拓展上次体检的记录(addons/surface.ts),
 * 以及体检里什么时候记(control.ts noteSurfaces / noteCheckups)。钉:
 *  ① 存取(纯存储):同一版本取并集、内容没变不写、运行中才出现的记进 late;每类名字封顶并记下不完整;每个原插件留 3 个版本,
 *     丢最久没见过的、不丢此刻这一版;坏数据(整份 / 一条)当「不知道」:不写、不覆盖、开发日志只报一次;key 不在 = 还没记过;
 *     存储用不了 = 不知道(也报一次);认不得的字段写回时原样带上;
 *  ② 比较:新增 / 消失 / 不知道 —— 哪一版没记过 / 记录读不出来 → 比不出来(不是「没有这个命令」);不完整的那一类、
 *     运行中才登记的 → 判不了;声明的活动单独比,声明撤掉的那几个新版还见没见它记(证据读不出来 → 判不了);
 *  ③ 沙箱:只记在内存里,localStorage 一个字不写;开发副本:不记、读也当没记过;
 *  ④ 上次体检的记录:变了才写、读不出来不写、写之前读到的那份交回(第 2 步判「版本变了」用);
 *  ⑤ 体检里(真 store):只给装着拓展的原插件记、落定之后才记;运行中才登记的命令并进同一版(记进 late);换版后两版都在、
 *     比得出改名;开发副本的原插件不记;两份都只主窗写;快照被外面改了 → 再并一次补回来,没变就不写;证据读不出来 → logged 记不完整;
 *     快照读不出来时照常体检、照常起拓展(读不到 ≠ 没有,也不当成拓展出错);上次体检只记真在跑时的样子(拓展自己没落定 / 加载失败 /
 *     熔断已立还没拆都不写)、开发副本的拓展不盖安装版那份、被外面改了下次体检重记;原插件登记了坏视图也不拦第 1 期的核对和发信。
 * 负对照(实跑,见 PR):noteAddonSurface 不认「读不出来」直接当空的写 → ①「坏数据」「存储用不了」、⑤「读不出来」三条红;
 *  新来的一版不保证排最新 → ①「3 个版本」红;diffAddonSurface 不看 incomplete → ②「判不了」红;noteSurfaces 去掉「落定」那道 →
 *  ⑤「落定之后才记」红;去掉「开发副本不记」→ ⑤「开发副本」红;noteSurfaces 不限主窗 → ⑤「非主窗」红;
 *  证据读不出来时不标不完整 → ⑤「证据读不出来」红。评审返修那几条(各自一红):开发副本的拓展也写 / 不按整体状态筛 /
 *  拓展不等自己落定 / storage 事件不清 checkedSig / 视图直取 item.id(再去掉隔离 → 第 1 期的挂接核对也停在 ok)/ late 不查子集。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'
import type { AddonHookInput } from './types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  hooksFor: {} as Record<string, Omit<AddonHookInput, 'addonId' | 'baseId'>[]>,
  inbox: [] as { sender: string; title: string; body: string }[],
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
  notifyApp: vi.fn(() => 'n'),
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
const control = await import('./control')
const surface = await import('./surface')
const { addonHooks } = await import('./hookTable')
const { recordAddonFault } = await import('./attribution')

const st = () => usePluginStore.getState()
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
/** 原插件:登记 export / start-review 两条命令、一个 review 视图;`late` = 运行中才登记的那条命令(把 ctx 留在全局,测试里调)。 */
const FC = (version: string, opts: { cmd?: string; events?: string[]; dev?: boolean } = {}) => src('flashcards', `// ${version}
  globalThis.__fc = ctx
  ctx.registerCommand({ id: ${JSON.stringify(opts.cmd ?? 'export')}, title: 'Export', run: () => 'exported' })
  ctx.registerCommand({ id: 'start-review', title: 'Start review', run: () => {} })
  ctx.registerView({ id: 'review', title: 'Review', mount: () => {} })`,
{ version, ...(opts.events ? { events: opts.events.map((name) => ({ name })) } : {}), ...(opts.dev ? { dev: true } : {}) })
const ADDON = (id: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, '', { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], ...over })
const g = globalThis as unknown as { __fc: PluginContext }
const KEY = `${surface.ADDON_SURFACE_PREFIX}flashcards`
const stored = (key = KEY) => { const raw = localStorage.getItem(key); return raw == null ? null : JSON.parse(raw) }
const obs = (version: string, over: Partial<import('./surface').AddonSurfaceObservation> = {}): import('./surface').AddonSurfaceObservation => ({
  baseId: 'flashcards', packageId: 'flashcards', version, commands: [], views: [], events: [], logged: [], ...over,
})

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []
  env.hooksFor = {}
  env.inbox = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  control.resetAddonControlForTest()
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  control.resetAddonControlForTest()
  delete (window as { tangu?: unknown }).tangu
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

describe('① 存取', () => {
  it('同一版本取并集(只增不减);内容没变不写', () => {
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export'], views: ['review'] }), { transition: true, now: 1 })).toBe('wrote')
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['start-review'] }), { transition: false, now: 2 })).toBe('wrote')
    const set = vi.spyOn(localStorage, 'setItem')
    expect(surface.noteAddonSurface(obs('1.0.0', { views: ['stats'] }), { transition: false, now: 3 })).toBe('wrote')
    expect(set).toHaveBeenCalledTimes(1) // 正对照:这个探针看得见写
    set.mockClear()
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export', 'start-review'], views: ['review'] }), { transition: false, now: 3 })).toBe('same')
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true, now: 4 })).toBe('same') // 已是最新那一版:换版也不挪
    expect(set).not.toHaveBeenCalled()
    const r = surface.addonSurface('flashcards', '1.0.0')
    // 第一次(换版那一刻)见到的不算运行中才登记的;后来才出现的 start-review、stats 记进 late
    expect(r.kind === 'ok' && r.value).toMatchObject({ version: '1.0.0', commands: ['export', 'start-review'], views: ['review', 'stats'], incomplete: [], first: 1, seen: 1,
      late: { commands: ['start-review'], views: ['stats'] } })
    expect(stored()).toMatchObject({ v: 1, packageId: 'flashcards' })
  })

  it('每类名字封顶:满了不再加、记下不完整', () => {
    const many = Array.from({ length: surface.ADDON_SURFACE_NAME_CAP + 5 }, (_, i) => `cmd-${i}`)
    surface.noteAddonSurface(obs('1.0.0', { commands: many, views: ['review'] }), { transition: true })
    const r = surface.addonSurface('flashcards', '1.0.0')
    expect(r.kind === 'ok' && r.value.commands.length).toBe(surface.ADDON_SURFACE_NAME_CAP)
    expect(r.kind === 'ok' && r.value.incomplete).toEqual(['commands'])
    const set = vi.spyOn(localStorage, 'setItem')
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: many }), { transition: false })).toBe('same') // 满了:再来也不写
    expect(set).not.toHaveBeenCalled()
  })

  it('每个原插件留 3 个版本:丢最久没见过的,不丢此刻这一版;换回旧版那一版挪到最新', () => {
    surface.noteAddonSurface(obs('1.0.0'), { transition: true, now: 10 })
    surface.noteAddonSurface(obs('1.1.0'), { transition: true, now: 20 })
    surface.noteAddonSurface(obs('1.2.0'), { transition: true, now: 30 })
    surface.noteAddonSurface(obs('1.0.0'), { transition: true, now: 40 }) // 退回 1.0.0:挪到最新
    surface.noteAddonSurface(obs('1.3.0'), { transition: true, now: 50 }) // 第 4 个版本:丢最久没见过的 1.1.0
    expect(stored().versions.map((x: { version: string }) => x.version)).toEqual(['1.2.0', '1.0.0', '1.3.0'])
    // 时钟往回跳:新来的一版照样排在最后、不被自己挤掉
    surface.noteAddonSurface(obs('1.4.0'), { transition: true, now: 1 })
    expect(stored().versions.map((x: { version: string }) => x.version)).toEqual(['1.0.0', '1.3.0', '1.4.0'])
  })

  it('坏数据(整份坏 / 一条坏 / late 不在名单里)= 不知道:不写、不覆盖原值,开发日志同一份原文只报一次', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const entry = { version: '1.0.0', commands: [1], views: [], events: [], logged: [], late: { commands: [], views: [] }, incomplete: [], first: 1, seen: 1 }
    for (const raw of ['{ broken', JSON.stringify({ v: 1, packageId: 'flashcards', versions: [entry] }), JSON.stringify({ v: 1, packageId: 'flashcards', versions: [{ ...entry, commands: [], late: null }] }),
      // late 必须是同一类名单的一部分:不是的话下一次并进去会越过上限、把整份写成读不出来
      JSON.stringify({ v: 1, packageId: 'flashcards', versions: [{ ...entry, commands: ['export'], late: { commands: ['ghost'], views: [] } }] })]) {
      warn.mockClear()
      surface.resetAddonSurfaceForTest()
      localStorage.setItem(KEY, raw)
      expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true })).toBe('unknown')
      expect(surface.noteAddonSurface(obs('1.1.0', { commands: ['export'] }), { transition: true })).toBe('unknown')
      expect(localStorage.getItem(KEY)).toBe(raw)
      expect(Object.keys(localStorage)).toEqual([KEY]) // 不另存原文
      expect(surface.addonSurface('flashcards', '1.0.0')).toEqual({ kind: 'unknown' })
      expect(warn).toHaveBeenCalledTimes(1)
    }
  })

  it('认不得的字段(以后的版本在 v1 里加的)写回时原样带上', () => {
    surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true, now: 1 })
    const rec = stored()
    rec.future = { pending: ['1.0.0', '1.1.0'] }
    rec.versions[0].layout = 'digest'
    localStorage.setItem(KEY, JSON.stringify(rec))
    surface.noteAddonSurface(obs('1.0.0', { commands: ['late-one'] }), { transition: false, now: 2 })
    expect(stored()).toMatchObject({ future: { pending: ['1.0.0', '1.1.0'] }, versions: [{ layout: 'digest', commands: ['export', 'late-one'] }] })
    const ck = `${surface.ADDON_CHECKED_PREFIX}anki`
    localStorage.setItem(ck, JSON.stringify({ v: 1, base: 'flashcards', baseVersion: '1.0.0', addonVersion: '0.1.0', state: 'running', at: 1, pendingFrom: '0.9.0' }))
    surface.noteAddonCheckup('anki', { base: 'flashcards', baseVersion: '1.1.0', addonVersion: '0.1.0', state: 'mismatch' }, 2)
    expect(JSON.parse(localStorage.getItem(ck)!)).toEqual({ v: 1, base: 'flashcards', baseVersion: '1.1.0', addonVersion: '0.1.0', state: 'mismatch', at: 2, pendingFrom: '0.9.0' })
  })

  it('key 不在 = 还没记过;存储用不了 = 不知道(开发日志报一次)', () => {
    expect(surface.addonSurface('flashcards', '1.0.0')).toEqual({ kind: 'none' })
    expect(surface.addonSurfaceRecord('flashcards')).toEqual({ kind: 'none' })
    surface.noteAddonSurface(obs('1.0.0'), { transition: true })
    expect(surface.addonSurface('flashcards', '2.0.0')).toEqual({ kind: 'none' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('SecurityError') })
    expect(surface.addonSurface('flashcards', '1.0.0')).toEqual({ kind: 'unknown' })
    expect(surface.addonSurface('flashcards', '1.0.0')).toEqual({ kind: 'unknown' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['x'] }), { transition: true })).toBe('unknown')
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '2.0.0')).toEqual({ known: false, reason: 'unreadable' })
  })
})

describe('② 比较:新增 / 消失 / 不知道', () => {
  it('两版都记过:命令改名 = 一条消失一条新增;视图、声明的活动同理;声明撤掉的活动新版还见不见它记', () => {
    surface.noteAddonSurface(obs('1.0.0', { commands: ['export', 'start-review'], views: ['review'], events: ['review', 'streak', 'sync'] }), { transition: true, now: 1 })
    surface.noteAddonSurface(obs('1.1.0', { commands: ['export-deck', 'start-review'], views: ['review', 'stats'], events: [], logged: ['sync'] }), { transition: true, now: 2 })
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0')).toEqual({
      known: true, from: '1.0.0', to: '1.1.0',
      commands: { added: ['export-deck'], removed: ['export'], unknown: [] },
      views: { added: ['stats'], removed: [], unknown: [] },
      events: { added: [], removed: ['review', 'streak', 'sync'], unknown: [] },
      // sync 撤了声明但新版照记(体检那边算对上);review / streak 新版还没见它记(体检那边算没对上,记一次就复原)
      stillLogged: { kept: ['sync'], unknown: [] },
    })
  })

  it('比不出来:哪一版没记过 / 记录读不出来 / 开发副本 —— 不是「没有这个命令」', () => {
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0')).toEqual({ known: false, reason: 'not-recorded' })
    surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true })
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0')).toEqual({ known: false, reason: 'not-recorded' })
    surface.noteAddonSurface(obs('1.1.0'), { transition: true })
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0', { dev: true })).toEqual({ known: false, reason: 'not-recorded' })
    localStorage.setItem(KEY, '[]')
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0')).toEqual({ known: false, reason: 'unreadable' })
  })

  it('判不了的进 unknown:不完整的那一类;旧版运行中才登记的;声明撤掉而新版的证据读不出来', () => {
    const many = Array.from({ length: surface.ADDON_SURFACE_NAME_CAP + 1 }, (_, i) => `c${i}`)
    surface.noteAddonSurface(obs('1.0.0', { commands: ['export', 'old-only'], views: ['review'], events: ['review'] }), { transition: true, now: 1 })
    surface.noteAddonSurface(obs('1.0.0', { views: ['popup'] }), { transition: false, now: 1 }) // 旧版运行中才登记的视图
    surface.noteAddonSurface(obs('2.0.0', { commands: ['export', ...many], views: ['review'], loggedUnknown: true }), { transition: true, now: 2 })
    const c = surface.compareAddonSurface('flashcards', '1.0.0', '2.0.0')
    expect(c.known).toBe(true)
    if (!c.known) return
    expect(c.commands.removed).toEqual([]) // 新版那一类满了:旧版有、新版没记到的判不了
    expect(c.commands.unknown).toEqual(['old-only'])
    expect(c.views).toEqual({ added: [], removed: [], unknown: ['popup'] }) // 运行中才登记的:新版可能还没登记
    expect(c.events).toEqual({ added: [], removed: ['review'], unknown: [] }) // 声明是全的:照比
    expect(c.stillLogged).toEqual({ kept: [], unknown: ['review'] }) // 新版那一刻证据读不出来:还记不记判不了
    // 反过来:旧版满了 → 新版多出来的判不了(可能是旧版没记全)
    const back = surface.compareAddonSurface('flashcards', '2.0.0', '1.0.0')
    expect(back.known && back.commands.added).toEqual([])
    expect(back.known && back.commands.unknown).toContain('old-only')
  })
})

describe('③ 沙箱、开发副本', () => {
  it('沙箱(window.tangu.sandbox.self 在):只记在内存里,localStorage 一个字不写;读的是内存那份', () => {
    window.tangu = { sandbox: { self: { pluginId: 'addon-x' } } } as unknown as typeof window.tangu
    const set = vi.spyOn(localStorage, 'setItem')
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true })).toBe('wrote')
    expect(surface.noteAddonCheckup('anki', { base: 'flashcards', baseVersion: '1.0.0', addonVersion: '0.1.0', state: 'running' }).result).toBe('wrote')
    expect(set).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(surface.addonSurface('flashcards', '1.0.0')).toMatchObject({ kind: 'ok', value: { commands: ['export'] } })
    // 用户那份里已有的记录,沙箱里既看不到也不会被改
    delete (window as { tangu?: unknown }).tangu
    localStorage.setItem(KEY, JSON.stringify({ v: 1, packageId: 'flashcards', versions: [] }))
    window.tangu = { sandbox: { self: { pluginId: 'addon-x' } } } as unknown as typeof window.tangu
    surface.noteAddonSurface(obs('9.9.9', { commands: ['sandbox-only'] }), { transition: true })
    delete (window as { tangu?: unknown }).tangu
    expect(stored()).toEqual({ v: 1, packageId: 'flashcards', versions: [] })
  })

  it('开发副本:不记;读也当没记过(同 id 同版本的安装版那份不拿来顶)', () => {
    const set = vi.spyOn(localStorage, 'setItem')
    expect(surface.noteAddonSurface(obs('1.0.0', { commands: ['export'], dev: true }), { transition: true })).toBe('same')
    expect(set).not.toHaveBeenCalled()
    set.mockRestore()
    surface.noteAddonSurface(obs('1.0.0', { commands: ['export'] }), { transition: true })
    expect(surface.addonSurface('flashcards', '1.0.0', { dev: true })).toEqual({ kind: 'none' })
  })
})

describe('④ 上次体检的记录', () => {
  it('变了才写;写之前读到的那份交回;读不出来不写、不覆盖', () => {
    const rec = { base: 'flashcards', baseVersion: '1.0.0', addonVersion: '0.1.0', state: 'running' as const }
    expect(surface.noteAddonCheckup('anki', rec, 5)).toEqual({ result: 'wrote', previous: { kind: 'none' } })
    expect(surface.noteAddonCheckup('anki', rec, 6).result).toBe('same')
    const next = surface.noteAddonCheckup('anki', { ...rec, baseVersion: '1.1.0', state: 'mismatch' }, 7)
    expect(next.result).toBe('wrote')
    expect(next.previous).toEqual({ kind: 'ok', value: { v: 1, ...rec, at: 5 } })
    expect(surface.addonLastCheckup('anki')).toEqual({ kind: 'ok', value: { v: 1, ...rec, baseVersion: '1.1.0', state: 'mismatch', at: 7 } })
    const key = `${surface.ADDON_CHECKED_PREFIX}anki`
    for (const raw of ['nope', JSON.stringify({ v: 1, base: 'flashcards', baseVersion: '1', addonVersion: '0', state: 'exploded', at: 1 })]) {
      localStorage.setItem(key, raw)
      expect(surface.addonLastCheckup('anki')).toEqual({ kind: 'unknown' })
      expect(surface.noteAddonCheckup('anki', rec).result).toBe('unknown')
      expect(localStorage.getItem(key)).toBe(raw)
    }
  })
})

describe('⑤ 体检里什么时候记(真 store)', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('装着拓展的原插件:落定后记下这一版的命令 / 视图 / 声明的活动;运行中才登记的命令并进同一版;没有拓展的插件不记', async () => {
    env.sources = [FC('1.0.0', { events: ['review'] }), ADDON('anki'), src('other', `ctx.registerCommand({ id: 'x', title: 'X', run() {} })`)]
    await st().loadExternal()
    await tick()
    expect(stored()).toMatchObject({ v: 1, packageId: 'flashcards', versions: [{ version: '1.0.0', commands: ['export', 'start-review'], views: ['review'], events: ['review'], logged: [], late: { commands: [], views: [] }, incomplete: [] }] })
    expect(localStorage.getItem(`${surface.ADDON_SURFACE_PREFIX}other`)).toBeNull()
    expect(localStorage.getItem(`${surface.ADDON_SURFACE_PREFIX}anki`)).toBeNull()
    g.__fc.registerCommand({ id: 'late', title: 'Late', run() {} })
    await tick()
    expect(stored().versions[0].commands).toEqual(['export', 'late', 'start-review'])
    expect(stored().versions[0].late).toEqual({ commands: ['late'], views: [] })
    // 运行中撤掉的命令不从快照里删(同一版只增不减)
    const before = localStorage.getItem(KEY)
    usePluginStore.setState((s) => ({ commands: s.commands.filter((c) => c.item.id !== 'late') }))
    await tick()
    expect(localStorage.getItem(KEY)).toBe(before)
  })

  it('拓展被宿主停住(只跑原版)也算「装着拓展」:照记;拓展全都被用户关掉时宿主不起拓展那一层,不记', async () => {
    localStorage.setItem(control.ADDON_CONTROL_KEY, JSON.stringify({ originalOnly: ['flashcards'], order: {} }))
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards'])
    expect(control.addonStatus(st().plugins.find((p) => p.id === 'anki')!).state).toBe('original-only')
    expect(stored()?.versions?.[0]?.commands).toEqual(['export', 'start-review'])
    expect(localStorage.getItem(`${surface.ADDON_CHECKED_PREFIX}anki`)).toBeNull() // 拓展没在跑:不记上次体检
  })

  it('落定之后才记:async setup 还在等时不记半份', async () => {
    // 原插件的 setup 返回一个 promise:同步那段登记了 export,另一条要等 promise 兑现之前才登记
    env.sources = [src('flashcards', `ctx.registerCommand({ id: 'export', title: 'E', run() {} })
      return new Promise((r) => { globalThis.__release = () => { ctx.registerCommand({ id: 'after-await', title: 'A', run() {} }); r() } })`, { version: '1.0.0' }), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toContain('flashcards')
    expect(localStorage.getItem(KEY)).toBeNull()
    ;(globalThis as unknown as { __release: () => void }).__release()
    await tick(); await tick()
    expect(stored()?.versions?.[0]?.commands).toEqual(['after-await', 'export'])
  })

  it('换版:两版各一份、比得出命令改名;退回旧版那一版挪到最新;上次体检记下原插件版本和整体状态(只主窗)', async () => {
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(surface.addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { base: 'flashcards', baseVersion: '1.0.0', addonVersion: '0.1.0', state: 'running' } })
    env.sources = [FC('1.1.0', { cmd: 'export-deck' }), ADDON('anki')]
    await st().reloadOne('flashcards')
    await tick(); await tick()
    expect(control.addonStatus(st().plugins.find((p) => p.id === 'anki')!).state).toBe('mismatch')
    expect(stored().versions.map((x: { version: string }) => x.version)).toEqual(['1.0.0', '1.1.0'])
    expect(surface.compareAddonSurface('flashcards', '1.0.0', '1.1.0')).toMatchObject({ known: true, commands: { added: ['export-deck'], removed: ['export'], unknown: [] } })
    expect(surface.addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.1.0', state: 'mismatch' } })
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().reloadOne('flashcards')
    await tick(); await tick()
    expect(stored().versions.map((x: { version: string }) => x.version)).toEqual(['1.1.0', '1.0.0'])
    expect(surface.addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0', state: 'running' } })
  })

  it('非主窗(设置浮窗 / 独立窗):两份都不写(唯一的写者是主窗)', async () => {
    history.replaceState(null, '', '?window=floating')
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(localStorage.getItem(`${surface.ADDON_CHECKED_PREFIX}anki`)).toBeNull()
  })

  it('体检的证据(见过的活动名)读不出来:这一版的 logged 记成不完整;那份记录原样留着', async () => {
    localStorage.setItem(control.ADDON_EVENTS_KEY, '{ broken')
    env.hooksFor = { anki: [{ kind: 'signal', target: { name: 'activity:review' } }] }
    env.sources = [FC('1.0.0', { events: ['review'] }), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(stored().versions[0]).toMatchObject({ version: '1.0.0', events: ['review'], incomplete: ['logged'] })
  })

  it('开发副本的原插件:快照、上次体检都不记', async () => {
    env.sources = [FC('1.0.0', { dev: true }), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    expect(Object.keys(localStorage).filter((k) => k.startsWith(surface.ADDON_SURFACE_PREFIX) || k.startsWith(surface.ADDON_CHECKED_PREFIX))).toEqual([])
  })

  it('快照被外面改了(开发者工具 / 旧版本的主窗):收到 storage 事件再并一次补回来;没变就不写', async () => {
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    const full = localStorage.getItem(KEY)!
    // 别的窗口用旧的那份覆盖了一次(少了 start-review)
    const lost = JSON.parse(full)
    lost.versions[0].commands = ['export']
    localStorage.setItem(KEY, JSON.stringify(lost))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    await tick()
    expect(stored().versions[0].commands).toEqual(['export', 'start-review'])
    const set = vi.spyOn(localStorage, 'setItem')
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    await tick()
    expect(set).not.toHaveBeenCalled()
    // 上次体检那把 key 的 storage 事件:什么都不触发(不重新对齐、不写)
    window.dispatchEvent(new StorageEvent('storage', { key: `${surface.ADDON_CHECKED_PREFIX}anki` }))
    await tick()
    expect(set).not.toHaveBeenCalled()
  })

  it('快照 / 上次体检读不出来:照常体检、照常起拓展,两份原文原样留着(读不到 ≠ 没有)', async () => {
    localStorage.setItem(KEY, '{ broken')
    localStorage.setItem(`${surface.ADDON_CHECKED_PREFIX}anki`, '{ broken')
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    expect(control.addonStatus(st().plugins.find((p) => p.id === 'anki')!).state).toBe('running')
    expect(addonHooks.byAddon('anki').map((h) => h.status)).toEqual(['ok'])
    expect(localStorage.getItem(KEY)).toBe('{ broken')
    expect(localStorage.getItem(`${surface.ADDON_CHECKED_PREFIX}anki`)).toBe('{ broken')
  })

  it('拓展自己的 async setup:还在等时不记上次体检;兑现后记「照常」;失败了不记(留着上一次真在跑的那份)', async () => {
    const CHECKED = `${surface.ADDON_CHECKED_PREFIX}anki`
    // 拓展的 setup 每次都交出一个等着的 promise,兑现 / 拒绝的把手留在全局(原插件换版时拓展跟着重起,把手换新的)
    const handle = () => (globalThis as unknown as { __anki: { ok: () => void; no: (e: Error) => void } }).__anki
    env.sources = [FC('1.0.0'), ADDON('anki', { code: `return new Promise((ok, no) => { globalThis.__anki = { ok, no } })` })]
    await st().loadExternal()
    await tick()
    expect(localStorage.getItem(CHECKED)).toBeNull()
    handle().ok()
    await tick(); await tick()
    expect(surface.addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0', state: 'running' } })
    const before = localStorage.getItem(CHECKED)
    // 原插件换版、拓展这一次的 setup 失败:不写「加载失败」盖掉上一次在跑的那份
    const first = handle()
    env.sources = [FC('1.1.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await tick()
    expect(handle()).not.toBe(first) // 拓展跟着重起了,这一代还在等
    expect(localStorage.getItem(CHECKED)).toBe(before)
    handle().no(new Error('setup broke'))
    await tick(); await tick()
    expect(control.addonStatus(st().plugins.find((p) => p.id === 'anki')!).state).toBe('failed')
    expect(localStorage.getItem(CHECKED)).toBe(before)
  })

  it('熔断立了、还没拆掉时先跑的那次体检:不把「出错被停」写进上次体检(留着上一次在跑的那份)', async () => {
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'export' } }] }
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    const CHECKED = `${surface.ADDON_CHECKED_PREFIX}anki`
    const before = localStorage.getItem(CHECKED)
    expect(JSON.parse(before!)).toMatchObject({ state: 'running' })
    g.__fc.registerCommand({ id: 'queued', title: 'Q', run() {} }) // 先排一次体检(微任务)
    for (let i = 0; i < 3; i++) recordAddonFault({ addonId: 'anki' }, new Error('anki broke')) // 再立熔断(拆卸排在后面)
    expect(control.addonStatus(st().plugins.find((p) => p.id === 'anki')!).state).toBe('faulted')
    await tick(); await tick()
    expect(st().activeIds).toEqual(['flashcards'])
    expect(localStorage.getItem(CHECKED)).toBe(before)
  })

  it('开发副本的拓展遮住同一身份的安装版:不盖掉安装版的上次体检(原插件的快照照记)', async () => {
    const CHECKED = `${surface.ADDON_CHECKED_PREFIX}anki`
    const installed = JSON.stringify({ v: 1, base: 'flashcards', baseVersion: '0.9.0', addonVersion: '0.1.0', state: 'running', at: 1 })
    localStorage.setItem(CHECKED, installed)
    // 遮住了一份装着的(主进程这时给 shadowsInstalled):第 2 期第 2 步起没遮住的开发副本(本机做的拓展)照记,见下一条
    env.sources = [FC('1.0.0'), ADDON('anki', { dev: true, version: '0.2.0-dev', shadowsInstalled: true })]
    await st().loadExternal()
    await tick()
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    expect(localStorage.getItem(CHECKED)).toBe(installed)
    expect(stored()?.versions?.[0]?.commands).toEqual(['export', 'start-review'])
  })

  it('原插件登记了坏视图(null / 没有 id):快照跳过它,第 1 期的核对和发信照常', async () => {
    env.hooksFor = { anki: [{ kind: 'command-after', target: { name: 'gone' } }] }
    env.sources = [src('flashcards', `ctx.registerCommand({ id: 'export', title: 'E', run() {} })
      ctx.registerView(null)
      ctx.registerView({ title: 'no id', mount() {} })
      ctx.registerView({ id: 'review', title: 'Review', mount() {} })`, { version: '1.0.0' }), ADDON('anki')]
    await st().loadExternal()
    await tick(); await tick()
    // 先看第 1 期的核对和发信(记录那一步出错也拦不下它们),再看快照
    expect(addonHooks.byAddon('anki').map((h) => h.status)).toEqual(['mismatch'])
    expect(env.inbox).toHaveLength(1)
    expect(stored()?.versions?.[0]?.views).toEqual(['review'])
  })

  it('上次体检被外面改了:收到 storage 事件后下一次体检按实况重新记', async () => {
    env.sources = [FC('1.0.0'), ADDON('anki')]
    await st().loadExternal()
    await tick()
    const CHECKED = `${surface.ADDON_CHECKED_PREFIX}anki`
    const good = localStorage.getItem(CHECKED)!
    localStorage.setItem(CHECKED, JSON.stringify({ ...JSON.parse(good), baseVersion: '0.0.1', state: 'mismatch' }))
    window.dispatchEvent(new StorageEvent('storage', { key: CHECKED }))
    g.__fc.registerCommand({ id: 'again', title: 'A', run() {} }) // 随便一次体检
    await tick()
    expect(surface.addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0', state: 'running' } })
  })
})

describe('extension point snapshots', () => {
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    window.tangu = { pluginAddonPointsEnabled: () => true } as typeof window.tangu
  })
  const data = { kind: 'data' as const, name: 'records', version: 2 }
  const menu = { kind: 'menu' as const, name: 'tools' }
  const write = (v: string, more: Partial<import('./surface').AddonSurfaceObservation>) =>
    surface.noteAddonSurface(obs(v, more), { transition: true })
  it('scopes compatible versions to a package digest, including same-version copies', () => {
    const digest = 'ft1:' + 'a'.repeat(64)
    surface.noteAddonCheckup('extra', { base: 'notes', baseVersion: '1', addonVersion: '1', state: 'running', points: [data], pointDigest: digest })
    expect(surface.priorPoints('extra', 'notes', '1', digest)).toEqual([data])
    expect(surface.priorPoints('extra', 'notes', '1', 'ft1:' + 'b'.repeat(64))).toBeUndefined()
    expect(surface.priorPoints('extra', 'notes', '1', null)).toBeUndefined()
  })
  it('does not infer removal from a legacy snapshot with no declaration', () => {
    write('1', { points: [menu] })
    write('2', {})
    expect(surface.compareAddonSurface('flashcards', '1', '2')).toMatchObject({ known: true, points: undefined })
    write('2', { points: [] })
    expect(surface.compareAddonSurface('flashcards', '1', '2')).toMatchObject({ points: { removed: [menu] } })
  })
  it('replaces declarations on a same-version reinstall and keeps runtime-only names separate', () => {
    write('1', { points: [data, menu] })
    const extra = { ...data, content: 'private content' }
    write('1', { points: [extra], runtimePoints: [menu, data] })
    expect(stored().versions[0]).toMatchObject({ points: [data], runtimePoints: [menu] })
    expect(localStorage.getItem(KEY)).not.toContain('private content')
    write('2', { points: [] })
    expect(surface.compareAddonSurface('flashcards', '1', '2')).toMatchObject({ points: { removed: [data] } })
    write('2', { points: [menu] })
    write('2', {})
    expect(stored().versions[1]).not.toHaveProperty('points')
  })
  it('compares names, kinds and data versions only from two complete lists', () => {
    write('1', { points: [data, menu] })
    const newer = { ...data, version: 3 }, mount = { ...menu, kind: 'mount' as const }
    write('2', { points: [newer, mount] })
    expect(surface.compareAddonSurface('flashcards', '1', '2')).toMatchObject({ points: {
      added: [], removed: [], changed: [{ from: data, to: newer }, { from: menu, to: mount }],
    } })
    write('2', { points: Array.from({ length: surface.ADDON_SURFACE_NAME_CAP + 1 }, (_, i) => ({ ...menu, name: 'p' + i })) })
    expect(surface.compareAddonSurface('flashcards', '1', '2')).toMatchObject({ points: undefined })
    expect(surface.compareAddonSurface('flashcards', '2', '1')).toMatchObject({ points: undefined })
    const before = localStorage.getItem(KEY)
    expect(write('3', { pointsUnreadable: true })).toBe('unknown')
    expect(localStorage.getItem(KEY)).toBe(before)
    const bad = stored()
    bad.versions[0].points = [{ kind: 'data', name: 'records' }]
    localStorage.setItem(KEY, JSON.stringify(bad))
    expect(write('3', { points: [] })).toBe('unknown')
    expect(stored()).toEqual(bad)
  })
})

it('preserves opaque point metadata with points off while updating commands and checkups', () => {
  setAddonsEnabledForTest(true)
  surface.noteAddonSurface(obs('1'), { transition: true })
  const record = stored()
  record.versions[0].points = 'opaque'
  localStorage.setItem(KEY, JSON.stringify(record))
  expect(surface.noteAddonSurface(obs('1', { commands: ['save'], pointsUnreadable: true }), { transition: false })).toBe('wrote')
  expect(stored().versions[0]).toMatchObject({ points: 'opaque', commands: expect.arrayContaining(['save']) })
  const checked = { base: 'notes', baseVersion: '1', addonVersion: '1', state: 'running' as const }
  const key = surface.ADDON_CHECKED_PREFIX + 'extra'
  localStorage.setItem(key, JSON.stringify({ ...checked, v: 1, at: 1, points: 'opaque' }))
  expect(surface.noteAddonCheckup('extra', { ...checked, state: 'mismatch' }).result).toBe('wrote')
  expect(stored(key)).toMatchObject({ points: 'opaque', state: 'mismatch' })
})
