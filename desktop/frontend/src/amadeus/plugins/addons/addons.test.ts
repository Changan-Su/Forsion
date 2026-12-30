// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 1 步「地基」(2026-12-05)。钉:
 *  ① 开关关着(缺省):每个调用点原样返回传进来的那个东西 —— 登记进 store 的命令就是插件交来的那个对象,
 *     ctx.app.writeFile 是不加这一层时的那个函数,ctx 上除 register* 以外的成员(saveData、account…)一个没换、一个没加;
 *  ② 开着:extends 算一条前置 —— 原插件先起;拓展开、关、setup 出错,原插件的 setup 不重跑、它登记的视图(开着的标签页)还在
 *     (检查第 1 条);原插件停 / 换代 / 卸掉,拓展先停、跟着回来;
 *  ③ 拓展的 ctx:有 ctx.base(认得出原插件的运行身份,商店装的 market-<UUID> 也认得),成员调用抛「还没实现」;
 *     ctx.account 没有 request(检查第 13 条),原插件的照旧有;拓展的拓展拒载;
 *  ④ 开着时命令包一层:只换 run / invoke.run 的值、不补字段(没声明 invoke.run 的 Agent 回落照旧走 run),this 与返回值原样;
 *  ⑤ 挂接表 / 出错记账 / 「目标还在不在」的缺省实现。
 * 负对照(实跑过):host.ts 的 addonCommandEntry 去掉开关判断 → ① 第一条红;pluginMeta 里不并 extends → ② 的顺序与连带停红;
 *  context.ts 不换 account → ③ 账号那条红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginAccount, PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  writes: [] as unknown[],
  built: new Map<string, Record<string, unknown>>(),
}))
vi.mock('../../api', () => ({
  amadeus: { listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [], writeTextFile: async () => {}, readTextFile: async () => '' },
}))
// 包一层真实现,记下调用点交进来的东西:这样才比得出「加了这一层」和「不加这一层」是不是同一个引用。
vi.mock('./host', async (importOriginal) => {
  const real = await importOriginal<typeof import('./host')>()
  return {
    ...real,
    addonAppWrite: (id: string, write: never) => { env.writes.push(write); return real.addonAppWrite(id, write) },
    addonContextBuilt: (id: string, ctx: PluginContext, scope: never, plugins: never) => {
      env.built.set(id, { ...ctx })
      return real.addonContextBuilt(id, ctx, scope, plugins)
    },
  }
})

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest, addonPointsEnabled, addonPointSuggestionsEnabled, addonReplaceEnabled, addonDeepEnabled } = await import('./flag')
const { addonStatus } = await import('./control')
const host = await import('./host')
const { addonHooks, createAddonHookTable } = await import('./hookTable')
const { callAddonStep, runAddonStep, addonFaults, onAddonFault, resetAddonFaultsForTest } = await import('./attribution')
const { checkHookTarget } = await import('./presence')
const { AddonNotImplementedError } = await import('./types')
const { createEffectScope } = await import('../effectScope')
const { markAddonChains, withExtendsDeps } = await import('../pluginDeps')

type G = { __log: string[]; __ctx: Record<string, PluginContext>; __cmd: Record<string, unknown>; __setups: Record<string, number> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
/** 插件体:记 setup 次数与上下行,把 ctx 留给断言。 */
const body = (id: string, extra = ''): string => `
  globalThis.__setups[${JSON.stringify(id)}] = (globalThis.__setups[${JSON.stringify(id)}] || 0) + 1
  globalThis.__log.push('up:${id}'); globalThis.__ctx[${JSON.stringify(id)}] = ctx; ${extra}
  return () => globalThis.__log.push('down:${id}')`
const BASE_BODY = body('flashcards', `
  const cmd = { id: 'export', title: 'Export', run: (a) => ({ ran: a }), invoke: { description: 'Export the deck', run: (a) => 'agent:' + JSON.stringify(a) } }
  globalThis.__cmd.export = cmd; ctx.registerCommand(cmd)
  const bare = { id: 'open', title: 'Open', run: (a) => 'opened:' + JSON.stringify(a ?? null), invoke: { description: 'Open the review desk' } }
  globalThis.__cmd.open = bare; ctx.registerCommand(bare)
  const method = { id: 'method', title: 'Method', tag: 'mine', run() { return this.tag } }
  globalThis.__cmd.method = method; ctx.registerCommand(method)
  ctx.registerView({ id: 'review', title: 'Review', mount() {} })`)
const ADDON = (id = 'flashcards-anki', base = 'flashcards', over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, body(id), { apiVersion: 2, version: '0.1.0', extends: [{ id: base }], ...over })

const account: PluginAccount = {
  status: async () => ({ loggedIn: true }), login: vi.fn(async () => {}), logout: vi.fn(async () => {}),
  request: vi.fn(async () => new Response('{}')), subscribe: vi.fn(() => vi.fn()),
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []
  env.writes = []
  env.built.clear()
  g.__log = []; g.__ctx = {}; g.__cmd = {}; g.__setups = {}
  window.tangu = { account } as typeof window.tangu
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  delete window.tangu
})

describe('① 开关关着:每个调用点原样返回', () => {
  beforeEach(() => setAddonsEnabledForTest(false))

  it('store 里的命令就是插件交来的那个对象;ctx.app.writeFile 是调用点交进来的那个函数;ctx 成员一个没换、一个没加', async () => {
    env.sources = [src('flashcards', BASE_BODY, { version: '1.3.0' })]
    await st().loadExternal()
    expect(st().commands.find((o) => o.item.id === 'export')!.item).toBe(g.__cmd.export)
    expect(st().commands.find((o) => o.item.id === 'open')!.item).toBe(g.__cmd.open)
    const ctx = g.__ctx.flashcards as unknown as Record<string, unknown>
    expect((ctx.app as { writeFile: unknown }).writeFile).toBe(env.writes.at(-1))
    const before = env.built.get('flashcards')!
    expect(Object.keys(ctx).sort()).toEqual(Object.keys(before).sort())
    for (const key of Object.keys(before)) if (!key.startsWith('register')) expect(ctx[key], key).toBe(before[key])
    expect(ctx.base).toBeUndefined()
    expect(typeof (ctx.account as PluginAccount).request).toBe('function')
    expect(typeof ctx.saveData).toBe('function')
  })

  it('纯函数入口:命令行、菜单、视图、订阅、ctx 都原样', () => {
    const rows = [{ pluginId: 'p', item: { id: 'c', title: 'C', run: () => {} } }]
    expect(host.addonCommandRows(rows)).toBe(rows)
    const resync = vi.fn()
    const off = host.onAddonCommandRowsChanged(resync)
    const scope = createEffectScope('a')
    addonHooks.register({ addonId: 'a', baseId: 'p', kind: 'command-overlay', target: { name: 'c' } }, scope)
    expect(resync).not.toHaveBeenCalled() // 关着不订阅
    off(); scope.close()
    const items = [{ kind: 'item' as const, label: 'x', run: () => {} }]
    const handle = Object.assign(() => {}, { update: () => {} })
    const open = vi.fn(() => handle)
    expect(host.addonMenuOpen('p', items, open)).toBe(handle)
    expect(open).toHaveBeenCalledWith(items)
    const write = async (): Promise<void> => {}
    expect(host.addonAppWrite('p', write)).toBe(write)
    const cmd = { id: 'c', title: 'C', run: () => {} }
    expect(host.addonCommandEntry('p', cmd)).toBe(cmd)
    const root = document.createElement('div')
    expect(() => host.addonViewMounted('p', 'v', root)()).not.toThrow()
    const ctx = { app: {}, account, saveData: async () => {} } as unknown as PluginContext
    const snapshot = { ...ctx }
    host.addonContextBuilt('p', ctx, createEffectScope('p'), [{ id: 'p', name: 'p', version: '1', setup() {}, extends: [{ id: 'q' }] }])
    expect(ctx).toEqual(snapshot)
    expect(ctx.account).toBe(account)
  })

  it('关着时拓展包(主进程列成 blocked api)不跑,原插件照常', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON('flashcards-anki', 'flashcards', { blocked: 'api', code: '' })]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards'])
  })
})

describe('② 开着:extends 算一条前置', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('原插件先起(来源顺序里拓展排在前也一样);extends 并进 requiresPlugins', async () => {
    env.sources = [ADDON(), src('flashcards', BASE_BODY, { version: '1.3.0' })]
    await st().loadExternal()
    expect(g.__log).toEqual(['up:flashcards', 'up:flashcards-anki'])
    expect(st().plugins.find((p) => p.id === 'flashcards-anki')!.requiresPlugins).toEqual([{ id: 'flashcards' }])
  })

  it('检查第 1 条:拓展关、开、setup 出错 —— 原插件 setup 只跑过一次,它登记的视图还在', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON()]
    await st().loadExternal()
    const view = st().views.find((v) => v.pluginId === 'flashcards')
    st().disable('flashcards-anki')
    st().enable('flashcards-anki')
    env.sources = [env.sources[0], ADDON('flashcards-anki', 'flashcards', { code: "globalThis.__setups['flashcards-anki'] = 9; throw new Error('boom')" })]
    await st().reloadOne('flashcards-anki')
    expect(st().lastSetupError['flashcards-anki']).toMatch(/boom/)
    expect(g.__setups.flashcards).toBe(1)
    expect(g.__log.filter((l) => l.endsWith(':flashcards'))).toEqual(['up:flashcards'])
    expect(g.__log).not.toContain('down:flashcards') // 原插件从没被拆:它开着的标签页只在自己被拆时才关(pluginViews.tsx)
    expect(st().activeIds).toEqual(['flashcards'])
    expect(st().views.find((v) => v.pluginId === 'flashcards')).toBe(view)
  })

  it('原插件停用 → 拓展先停;开回来 → 原插件先起、拓展跟着回来', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON()]
    await st().loadExternal()
    g.__log = []
    st().disable('flashcards')
    expect(g.__log).toEqual(['down:flashcards-anki', 'down:flashcards'])
    expect(st().disabledIds).toEqual(['flashcards']) // 拓展的偏好没动:它是在等原插件
    st().enable('flashcards')
    expect(g.__log.slice(2)).toEqual(['up:flashcards', 'up:flashcards-anki'])
  })

  it('原插件换代 → 拓展跟着重起;原插件卸掉 → 拓展停着等它', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON()]
    await st().loadExternal()
    g.__log = []
    env.sources = [src('flashcards', `${BASE_BODY} /* v2 */`), env.sources[1]]
    await st().reloadOne('flashcards')
    expect(g.__log).toEqual(['down:flashcards-anki', 'down:flashcards', 'up:flashcards', 'up:flashcards-anki'])
    g.__log = []
    env.sources = [env.sources[1]]
    await st().reloadExternal()
    expect(g.__log).toEqual(['down:flashcards-anki', 'down:flashcards'])
    expect(st().activeIds).toEqual([])
  })
})

describe('③ 拓展的 ctx', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('ctx.base 认得原插件(商店装的按包名对到 market-<UUID>);成员都已接上(第 2–4 步);原插件自己没有 ctx.base', async () => {
    const market = 'market-11111111-1111-4111-8111-111111111111'
    env.sources = [src(market, BASE_BODY, { packageId: 'flashcards', version: '1.3.0' }), ADDON()]
    await st().loadExternal()
    const base = g.__ctx['flashcards-anki'].base!
    if (base.ui) throw new Error('Expected a plugin base')
    expect({ id: base.id, packageId: base.packageId, version: base.version }).toEqual({ id: market, packageId: 'flashcards', version: '1.3.0' })
    expect(typeof base.commands.before('export', () => {})).toBe('function') // 第 2 步起命令那三个是真的(commands.test.ts)
    expect(typeof base.on('activity:review', () => {})).toBe('function') // 第 3 步已实现(signals.test.ts)
    expect(typeof base.view('review').insert).toBe('function') // 第 4 步:界面锚点 / 菜单已实现
    expect(typeof base.menu({ has: 'CSV' }).add).toBe('function')
    await expect(base.files('**/*.deck.md')).resolves.toEqual([]) // 第 3 步已实现(data.test.ts)
    expect(g.__ctx.flashcards.base).toBeUndefined() // 原插件(它的体把 ctx 记在 flashcards 名下)
  })

  it('检查第 13 条:拓展的 ctx.account 没有 request(叠在谁上面都一样),状态 / 订阅 / 权益照旧;原插件的照旧有', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON(), src('forsion-extend', body('forsion-extend')), ADDON('extend-addon', 'forsion-extend')]
    await st().loadExternal()
    for (const id of ['flashcards-anki', 'extend-addon']) {
      const acc = g.__ctx[id].account!
      expect('request' in acc, id).toBe(false)
      expect(await acc.status()).toEqual({ loggedIn: true })
      expect(typeof acc.subscribe).toBe('function')
      expect(typeof acc.entitlements).toBe('function')
      await expect(acc.entitlements!()).resolves.not.toThrow() // 权益照旧走宿主那条请求,不靠拓展 ctx 上的 request
    }
    expect(typeof g.__ctx.flashcards.account!.request).toBe('function')
    expect(typeof g.__ctx['forsion-extend'].account!.request).toBe('function')
  })

  it('拓展的拓展拒载(按别名认):blocked invalid、不 setup;叠两个原插件的由主进程拒(这里不会以 running 出现)', async () => {
    env.sources = [src('flashcards', BASE_BODY), ADDON(), ADDON('anki-plus', 'flashcards-anki')]
    await st().loadExternal()
    const plus = st().plugins.find((p) => p.id === 'anki-plus')!
    expect(plus.blocked).toBe('invalid')
    expect(plus.blockedReason).toMatch(/is an add-on itself/)
    expect(g.__setups['anki-plus']).toBeUndefined()
    expect(st().activeIds).toEqual(['flashcards', 'flashcards-anki'])
  })
})

describe('③b 开着:只重载一个插件时,「拓展的拓展」的判断跟着整张表走', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('原插件变成了拓展 → 叠在它上面的那个停下、列成 invalid;变回来 → 它跟着回来', async () => {
    env.sources = [src('flashcards', BASE_BODY), src('anki', body('anki')), ADDON('anki-plus', 'anki')]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards', 'anki', 'anki-plus'])
    env.sources = [env.sources[0], ADDON('anki', 'flashcards'), env.sources[2]]
    await st().reloadOne('anki')
    expect(st().plugins.find((p) => p.id === 'anki-plus')).toMatchObject({ blocked: 'invalid' })
    expect(st().activeIds).toEqual(['flashcards', 'anki'])
    env.sources = [env.sources[0], src('anki', body('anki')), env.sources[2]]
    await st().reloadOne('anki')
    expect(st().plugins.find((p) => p.id === 'anki-plus')?.blocked).toBeUndefined()
    expect(st().activeIds).toEqual(['flashcards', 'anki', 'anki-plus'])
  })

  it('被挡下的拓展不改别的插件的起停顺序(开关关着时零影响)', async () => {
    setAddonsEnabledForTest(false)
    env.sources = [ADDON('blocked-addon', 'flashcards', { blocked: 'api' }), src('other', body('other')), src('flashcards', BASE_BODY)]
    await st().loadExternal()
    expect(g.__log.filter((l) => l.startsWith('up:'))).toEqual(['up:other', 'up:flashcards'])
    expect(st().plugins.find((p) => p.id === 'blocked-addon')?.requiresPlugins ?? []).toEqual([])
  })
})

describe('④ 开着:命令登记处包一层', () => {
  beforeEach(() => setAddonsEnabledForTest(true))

  it('只换 run / invoke.run 的值,不加字段、不补字段;返回值原样;this 原样转给原函数', async () => {
    env.sources = [src('flashcards', BASE_BODY)]
    await st().loadExternal()
    const orig = g.__cmd.export as { run: (a: unknown) => unknown; invoke: { run: (a: unknown) => unknown } }
    const item = st().commands.find((o) => o.item.id === 'export')!.item
    expect(item).not.toBe(orig)
    expect(Object.keys(item).sort()).toEqual(Object.keys(orig).sort())
    expect(item.run({ a: 1 })).toEqual({ ran: { a: 1 } })
    expect(item.invoke!.run!({ b: 2 })).toBe('agent:{"b":2}')
    const open = st().commands.find((o) => o.item.id === 'open')!.item
    // 没声明 invoke.run:不补(补了 Agent 回落就改走显式那条:没给参数收到 {}、返回值变回执),invoke 还是原来那个对象
    expect(open.invoke).toBe((g.__cmd.open as { invoke: unknown }).invoke)
    expect(open.invoke!.run).toBeUndefined()
    expect(open.run(undefined)).toBe('opened:null')
    const method = st().commands.find((o) => o.item.id === 'method')!.item
    expect(method.run()).toBe('mine') // 方法写法的 run 读 this:包过之后照样读得到
  })

  it('Agent 回落那一行(addonAgentFallback):开关开不开,返回值都原样交回(promise 也是同一个)', () => {
    const p = Promise.resolve(1)
    expect(host.addonAgentFallback(() => p)).toBe(p)
    setAddonsEnabledForTest(false)
    expect(host.addonAgentFallback(() => p)).toBe(p)
  })
})

describe('⑤ 挂接表 / 出错记账 / 目标在不在', () => {
  it('登记进表、按原插件 / 拓展查;拓展那本账关掉 → 它的条目全撤,别人的不动;关账后的登记不进表', () => {
    const table = createAddonHookTable()
    const changes: string[] = []
    table.subscribe((c) => changes.push(`${c.type}:${c.hook.kind}`))
    const a = createEffectScope('addon-a'), b = createEffectScope('addon-b')
    const { hook: h1 } = table.register({ addonId: 'addon-a', baseId: 'flashcards', kind: 'command-after', target: { name: 'export' } }, a)
    table.register({ addonId: 'addon-a', baseId: 'flashcards', kind: 'view-insert', target: { name: 'review', selector: '.fc-hdr' }, label: 'speak' }, a)
    const { revoke } = table.register({ addonId: 'addon-b', baseId: 'flashcards', kind: 'signal', target: { name: 'activity:review' } }, b)
    expect(table.byBase('flashcards').map((h) => h.kind)).toEqual(['command-after', 'view-insert', 'signal'])
    expect(table.byBase('flashcards', 'signal')).toHaveLength(1)
    expect(table.byAddon('addon-a')).toHaveLength(2)
    expect(h1.status).toBe('ok')
    table.setStatus(h1.id, 'waiting')
    table.setStatus(h1.id, 'waiting') // 没变不通知
    const rev = table.revision()
    a.close()
    expect(table.byBase('flashcards').map((h) => h.addonId)).toEqual(['addon-b'])
    expect(table.revision()).toBeGreaterThan(rev)
    revoke(); revoke()
    expect(table.byBase('flashcards')).toEqual([])
    table.register({ addonId: 'addon-a', baseId: 'flashcards', kind: 'style', target: { name: 'style.css' } }, a)
    expect(table.byAddon('addon-a')).toEqual([])
    expect(changes).toEqual(['add:command-after', 'add:view-insert', 'add:signal', 'status:command-after', 'remove:view-insert', 'remove:command-after', 'remove:signal'])
  })

  it('出错记到拓展与那一条头上,不外抛;那次装载没了的迟到回调作废', async () => {
    const seen: string[] = []
    onAddonFault((f) => seen.push(`${f.addonId}/${f.hookId}`))
    let alive = true
    const ref = { addonId: 'addon-a', hookId: 'addon-a#1', alive: () => alive }
    expect(callAddonStep(ref, () => 7)).toEqual({ ok: true, value: 7 })
    expect(callAddonStep(ref, () => { throw new Error('sync') })).toMatchObject({ ok: false, reason: 'error' })
    expect(await runAddonStep(ref, async () => { throw new Error('async') })).toMatchObject({ ok: false, reason: 'error' })
    callAddonStep(ref, () => Promise.reject(new Error('later')))
    await Promise.resolve(); await Promise.resolve()
    expect(addonFaults('addon-a').map((f) => f.message)).toEqual(['sync', 'async', 'later'])
    expect(seen).toEqual(['addon-a/addon-a#1', 'addon-a/addon-a#1', 'addon-a/addon-a#1'])
    let finish!: (v: number) => void
    const pending = runAddonStep(ref, () => new Promise<number>((r) => { finish = r }))
    alive = false
    finish(1)
    expect(await pending).toEqual({ ok: false, reason: 'stale' })
    expect(callAddonStep(ref, () => { throw new Error('never') })).toEqual({ ok: false, reason: 'stale' })
    expect(addonFaults('addon-a')).toHaveLength(3)
  })

  it('目标在不在的缺省实现:命令看此刻登记没有(没登记 = 还没出现);活动对 manifest events + 本机见过的;界面 / 菜单 / 数据 / 样式判不了', () => {
    const scope = createEffectScope('addon-a')
    const t = createAddonHookTable()
    const mk = (kind: Parameters<typeof t.register>[0]['kind'], name: string) => t.register({ addonId: 'addon-a', baseId: 'fc', kind, target: { name } }, scope).hook
    const env = { commands: [{ pluginId: 'fc', item: { id: 'export' } }], events: [{ name: 'review' }] }
    expect(checkHookTarget(mk('command-before', 'export'), env)).toBe('present')
    expect(checkHookTarget(mk('command-overlay', 'gone'), env)).toBe('not-yet')
    expect(checkHookTarget(mk('signal', 'activity:review'), env)).toBe('present')
    // 活动信号四条(12-05 补判法):没声明本身不算没了(activity.log 不查声明),以前见它声明过才算
    expect(checkHookTarget(mk('signal', 'activity:renamed'), env)).toBe('unknown')
    expect(checkHookTarget(mk('signal', 'activity:renamed'), { ...env, declaredBefore: ['review', 'renamed'] })).toBe('absent')
    expect(checkHookTarget(mk('signal', 'activity:renamed'), { ...env, declaredBefore: ['renamed'], loggedThisVersion: ['renamed'] })).toBe('present')
    expect(checkHookTarget(mk('signal', 'activity:renamed'), { commands: [], declaredBefore: ['renamed'] })).toBe('absent') // 新版整个 events 删了
    expect(checkHookTarget(mk('signal', 'activity:review'), { ...env, declaredBefore: [] })).toBe('present')
    for (const name of ['achievement:renamed', 'file:renamed', 'data', 'activity']) {
      expect(checkHookTarget(mk('signal', name), { commands: [], declaredBefore: ['renamed'], loggedThisVersion: [] }), name).toBe('unknown')
    }
    expect(checkHookTarget(mk('signal', 'data'), env)).toBe('unknown')
    for (const kind of ['view-insert', 'view-on', 'view-text', 'menu-add', 'data-read', 'style'] as const) expect(checkHookTarget(mk(kind, 'x'), env)).toBe('unknown')
  })

  it('withExtendsDeps / markAddonChains:没有 extends 原样返回同一个数组', () => {
    const req = [{ id: 'lib', minVersion: '1.0.0' }]
    expect(withExtendsDeps(req, undefined)).toBe(req)
    expect(withExtendsDeps(undefined, [{ id: 'fc', minVersion: '1.2.0' }])).toEqual([{ id: 'fc', minVersion: '1.2.0' }])
    expect(withExtendsDeps([{ id: 'fc', minVersion: '1.4.0', name: 'Flashcards' }, ...req], [{ id: 'fc', minVersion: '1.2.0', market: 'market-x' }]))
      .toEqual([{ id: 'fc', market: 'market-x', minVersion: '1.4.0', name: 'Flashcards' }, { id: 'lib', minVersion: '1.0.0' }])
    const plain = [src('a', ''), src('b', '')]
    expect(markAddonChains(plain)).toBe(plain)
  })
})

describe('desktop add-on features', () => {
  const flags = () => [addonPointsEnabled(), addonPointSuggestionsEnabled(), addonReplaceEnabled(), addonDeepEnabled()]
  it('reads each synchronous bridge once per window and keeps the startup snapshot', () => {
    const read = vi.fn(() => true)
    Object.assign(window.tangu!, {
      pluginAddonsEnabled: read, pluginAddonPointsEnabled: read, pluginAddonPointSuggestionsEnabled: read,
      pluginAddonReplaceEnabled: read, pluginAddonDeepEnabled: read,
    })
    setAddonsEnabledForTest(undefined)
    expect(flags()).toEqual([true, true, true, true])
    read.mockReturnValue(false)
    expect(flags()).toEqual([true, true, true, true])
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('treats a missing, throwing or non-boolean bridge as off and requires points for suggestions', () => {
    setAddonsEnabledForTest(true)
    const suggestions = vi.fn(() => true)
    Object.assign(window.tangu!, {
      pluginAddonPointSuggestionsEnabled: suggestions, pluginAddonReplaceEnabled: () => { throw Error('old host') },
      pluginAddonDeepEnabled: () => 'true',
    })
    expect(flags()).toEqual([false, false, false, false])
    expect(suggestions).not.toHaveBeenCalled()
  })

  it('leaves the original context and command untouched when add-ons are off', async () => {
    setAddonsEnabledForTest(false)
    const get = vi.fn(() => true)
    Object.assign(window.tangu!, { pluginAddonPointsEnabled: get, pluginAddonReplaceEnabled: get, pluginAddonDeepEnabled: get })
    env.sources = [src('sample-base', BASE_BODY, { extensible: false, extensionPoints: [{ kind: 'mount', name: 'toolbar' }] })]
    await st().loadExternal()
    expect(flags()).toEqual([false, false, false, false])
    expect(get).not.toHaveBeenCalled()
    expect(g.__ctx.flashcards).not.toHaveProperty('ext')
    expect(st().commands[0].item).toBe(g.__cmd.export)
    expect(host.addonHeld({ ...st().plugins[0], id: 'sample-addon', extends: [{ id: 'sample-base' }] }, st().plugins)).toBe(false)
  })

  it('returns inert disposers and rejects reserved add-on calls without changing command dispatch', async () => {
    setAddonsEnabledForTest(true)
    env.sources = [src('sample-base', BASE_BODY, { extensionPoints: [{ name: 'cards', kind: 'data', version: 1 }] }), ADDON('sample-addon', 'sample-base')]
    await st().loadExternal()
    expect(st().plugins.find((p) => p.id === 'sample-base')?.extensionPoints).toEqual(env.sources[0].extensionPoints)
    const cmd = st().commands[0].item
    const run = cmd.run
    const ext = g.__ctx.flashcards.ext!
    const read = vi.fn()
    for (const dispose of [ext.mount('toolbar', document.createElement('div'), {}), ext.collection('formats'), ext.data('cards', read)]) {
      dispose()
      dispose()
    }
    expect(read).not.toHaveBeenCalled()
    const base = g.__ctx['sample-addon'].base!
    if (base.ui) throw new Error('Expected a plugin base')
    for (const call of [() => base.point('toolbar'), () => base.commands.replace('export', read)]) {
      expect(call).toThrow(AddonNotImplementedError)
      expect(call).toThrow(expect.objectContaining({ code: 'addon-not-implemented' }))
    }
    expect(addonHooks.byAddon('sample-addon')).toEqual([])
    expect(st().commands[0].item).toBe(cmd)
    expect(cmd.run).toBe(run)
    expect(await cmd.run({ value: 1 })).toEqual({ ran: { value: 1 } })
  })

  it('honors author opt-out through a store alias, stops an active add-on and resumes without toggling it', async () => {
    setAddonsEnabledForTest(true)
    const id = 'market-11111111-1111-4111-8111-111111111111'
    const original = src(id, BASE_BODY, { packageId: 'sample-base' })
    const a = ADDON('sample-addon', 'sample-base', { overlay: { commands: { export: { hidden: true } } } })
    env.sources = [original, a]
    await st().loadExternal()
    const cmd = st().commands[0].item
    expect(addonHooks.byAddon(a.id)).toHaveLength(1)
    env.sources = [{ ...original, extensible: false }, a]
    await st().loadExternal()
    expect(st().activeIds).toEqual([id])
    expect(addonHooks.byAddon(a.id)).toHaveLength(0)
    expect(addonStatus(st().plugins.find((p) => p.id === a.id)!)).toMatchObject({ state: 'author-closed', holdReason: 'author-closed' })
    expect(st().disabledIds).not.toContain(a.id)
    env.sources = [{ ...original, extensible: { deep: false } }, a]
    await st().loadExternal()
    expect(st().activeIds).toContain(a.id)
    expect(st().commands[0].item).toBe(cmd)
    expect(g.__setups.flashcards).toBe(1)
  })

  it.each(['point', 'replace'] as const)('checks %s against its declared target in the shared hook table', (kind) => {
    const scope = createEffectScope('sample-addon')
    const table = createAddonHookTable()
    const { hook } = table.register({ kind, addonId: 'sample-addon', baseId: 'sample-base', target: { name: 'export' } }, scope)
    expect(table.byBase('sample-base', kind)).toEqual([hook])
    if (kind === 'replace') {
      expect(checkHookTarget(hook, { commands: [] })).toBe('not-yet')
      expect(checkHookTarget(hook, { commands: [], settledBases: ['sample-base'] })).toBe('absent')
      expect(checkHookTarget(hook, { commands: [{ pluginId: 'sample-base', item: { id: 'export' } }] })).toBe('present')
    } else {
      expect(checkHookTarget(hook, { commands: [] })).toBe('unknown')
    }
    scope.close()
    expect(table.byBase('sample-base', kind)).toEqual([])
  })

  it('still respects the author when control initialization fails', async () => {
    setAddonsEnabledForTest(true)
    const plugin = { id: 'sample-base', name: 'Sample', version: '1', setup() {} }
    const a = { ...plugin, id: 'sample-addon', extends: [{ id: plugin.id }] }
    const start = vi.spyOn(await import('./control'), 'startAddonControl').mockImplementation(() => { throw Error('unavailable') })
    try {
      expect(host.addonHeld(a, [a, { ...plugin, extensible: false }])).toBe(true)
      expect(host.addonHeld(a, [a, plugin])).toBe(false)
      expect(start).toHaveBeenCalledTimes(2)
    } finally { start.mockRestore() }
  })

  it('keeps an adapter off when either author has disabled add-ons', async () => {
    setAddonsEnabledForTest(true)
    const a = ADDON('sample-addon', 'sample-base', { extends: [{ id: 'sample-base' }, { id: 'other' }] })
    env.sources = [src('sample-base', BASE_BODY), src('other', body('other'), { extensible: false }), a]
    await st().loadExternal()
    expect(st().activeIds).not.toContain(a.id)
    expect(g.__setups[a.id]).toBeUndefined()
    expect(addonStatus(st().plugins.find((p) => p.id === a.id)!).state).toBe('author-closed')
  })
})
