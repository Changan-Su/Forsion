// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 3 步「听事」(2026-12-05)。真 pluginStore 造的 ctx(真 saveData / writeFile / activity.log /
 * achievements.track),一个原插件 + 一个拓展,拓展经 ctx.base.on 点名听。钉:
 *  ① 四路各自:做成了才报(名字、消毒后的 detail、计数)、失败 / 停用后 / 主进程会丢的不报、不点名不给(没有通配,听这一路收不到别路);
 *  ② 原插件的写入语义不变:听的人抛错 / 很慢,原插件的返回值、拒绝原因、unhandledrejection 次数都和不听时相同;
 *     原插件 await 之后的那段先跑,通知后到;没有拓展在听时原样调、原样返回(同一个返回值);
 *  ③ 撤销 / 拓展停用 / 挂接被停(状态不是 ok)之后不再收;发信按发信那一刻的挂接表查;
 *     听众只剩没对上的、名字又不待证实时照旧原样那条路(12-05;待证实的那几条在 control.test.ts ⑧)。
 * 负对照(12-05 实跑过,各只红对应那一条):tapAsync 改成同时挂失败那一支、返回原 promise → ② unhandledrejection 那条;
 *  flush 改成微任务 → ② 先后那条;tapAppWrite 的活性不看 → ① 写文件那条。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  data: new Map<string, string>(),
  files: new Map<string, string>(),
  failData: null as Error | null,
  failFile: null as Error | null,
  refuse: false,
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [], readTextFile: async () => '',
    statPath: async () => null,
    scopedTextWrites: true,
    writeTextFile: async (p: string, text: string) => { if (env.failFile) throw env.failFile; if (env.refuse) return { ok: false }; env.files.set(p, text) },
    readPluginData: async (id: string) => env.data.get(id) ?? null,
    writePluginData: async (id: string, text: string) => { if (env.failData) throw env.failData; env.data.set(id, text) },
  },
}))

const { usePluginStore } = await import('../pluginStore')
const { usePageStore } = await import('../../store/pageStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { addonHooks } = await import('./hookTable')
const { addonFaults, resetAddonFaultsForTest } = await import('./attribution')
const { parseSignal, sanitizeActivityDetail, tapAppWrite, queuedSignalsForTest, resetAddonSignalsForTest } = await import('./signals')
const { formatActivityLine } = await import('../../../../../electron/activityLog')

type Heard = { as: string; route: string; name?: string; detail?: Record<string, string>; count?: number }
type G = { __ctx: Record<string, PluginContext>; __heard: Heard[]; __log: string[]; __offs: Record<string, () => void>; __listen: Record<string, (e: Heard) => void> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const BASE = src('flashcards', `globalThis.__ctx.flashcards = ctx`, { version: '1.3.0', events: [{ name: 'review' }] })
/** 拓展体:按 signals 逐个点名听;收到的事记进 __heard(as = 听的那个写法)。也可以由测试换掉某一路的回调(__listen)。 */
const ADDON = (signals: string[], id = 'flashcards-anki'): ExternalPluginSource => src(id, `
  globalThis.__ctx[${JSON.stringify(id)}] = ctx
  for (const s of ${JSON.stringify(signals)}) {
    globalThis.__offs[s] = ctx.base.on(s, (e) => (globalThis.__listen[s] || ((x) => globalThis.__heard.push({ as: s, ...x })))(e))
  }`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }] })
type Ctx = PluginContext & {
  saveData(v: unknown): Promise<void>
  activity: { log(e: string, d?: Record<string, unknown>): void }
  achievements: { track(e: string, n?: number): void; subscribe(cb: () => void): () => void; count(e: string, o?: { own?: boolean }): number }
}
const base = (): Ctx => g.__ctx.flashcards as Ctx
/** 原插件停一下再起来:旧 ctx 变哑,拓展跟着停、跟着起(新的一份接着听)。 */
const restartBase = async (): Promise<Ctx> => {
  const old = base()
  st().disable('flashcards')
  st().enable('flashcards')
  await vi.waitFor(() => expect(st().activeIds).toEqual(['flashcards', 'flashcards-anki']))
  expect(base()).not.toBe(old)
  return old
}
/** 等一个宏任务:通知排在 setTimeout 里发。 */
const drain = () => new Promise<void>((r) => setTimeout(r, 0))
const heard = () => g.__heard.map(({ as, route, name, detail, count }) => ({ as, route, name, ...(detail ? { detail } : {}), ...(count !== undefined ? { count } : {}) }))

const resetStore = (): void => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
}
beforeEach(() => {
  resetStore()
  env.sources = []; env.data.clear(); env.files.clear(); env.failData = null; env.failFile = null
  g.__ctx = {}; g.__heard = []; g.__log = []; g.__offs = {}; g.__listen = {}
  window.tangu = { act: vi.fn() } as unknown as typeof window.tangu
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
})
afterEach(async () => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  await drain()
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonSignalsForTest()
  delete window.tangu
})

const load = async (...signals: string[]): Promise<void> => {
  env.sources = [BASE, ADDON(signals)]
  await st().loadExternal()
  expect(st().activeIds).toEqual(['flashcards', 'flashcards-anki'])
}

describe('① 四路:做成了才报、失败不报、不点名不给', () => {
  it('活动:点名的那个名字收到一次,detail 是消毒后的副本;别的名字、别的路收不到', async () => {
    await load('activity:review', 'activity:other', 'achievement')
    const detail = { cards: 12, text: '  first   line\n"quoted"  ', 'bad key': 1, nested: { a: 1 }, empty: '' }
    base().activity.log('review', detail)
    expect(heard()).toEqual([]) // 同步那一刻还没发
    await drain()
    expect(heard()).toEqual([{ as: 'activity:review', route: 'activity', name: 'review', detail: { cards: '12', nested: '[object Object]', text: "first line 'quoted'" } }])
    expect(detail.cards).toBe(12) // 原插件的对象没被动过
    expect((window.tangu as unknown as { act: ReturnType<typeof vi.fn> }).act).toHaveBeenCalledWith('plugin:flashcards:review', detail)
  })

  it('活动的 detail 和日志行同一套消毒(electron/activityLog.ts formatActivityLine)', () => {
    const detail = { n: 3, f: 'Notes/a b.md', q: 'say "hi"', long: 'x'.repeat(200), text: 'y'.repeat(100), K_1: true, '1x': 1 }
    const clean = sanitizeActivityDetail(detail)!
    const line = formatActivityLine('plugin:x:e', detail, new Date(2026, 11, 5, 1, 2))!
    for (const [k, v] of Object.entries(clean)) {
      if (k === 'text') expect(line).toContain(`"${v}"`)
      else expect(line).toContain(/[\s"=]/.test(v) ? `${k}="${v}"` : `${k}=${v}`)
    }
    expect(Object.keys(clean).sort()).toEqual(['K_1', 'f', 'long', 'n', 'q', 'text'])
  })

  it('活动没做成不报:没有桥、事件名主进程会丢、detail 过不了 IPC、原插件已停用', async () => {
    await load('activity')
    const ctx = base()
    ctx.activity.log('Bad Name')
    ctx.activity.log('review', { fn: () => 1 } as never)
    const tangu = window.tangu
    delete window.tangu
    ctx.activity.log('review')
    window.tangu = tangu
    const old = await restartBase() // 旧 ctx 变哑;新起来的拓展接着听
    old.activity.log('review')
    await drain()
    expect(heard()).toEqual([])
    base().activity.log('review') // 正对照:同一个场景里活着的那份照报
    await drain()
    expect(heard()).toHaveLength(1)
  })

  it('成就:计数真涨了才报(带涨了多少);n ≤ 0、停用后不报;只听活动的收不到', async () => {
    await load('achievement:card', 'activity')
    base().achievements.track('card')
    base().achievements.track('card', 3)
    base().achievements.track('card', 0)
    base().achievements.track('other')
    await drain()
    expect(heard()).toEqual([
      { as: 'achievement:card', route: 'achievement', name: 'card', count: 1 },
      { as: 'achievement:card', route: 'achievement', name: 'card', count: 3 },
    ])
    const old = await restartBase()
    old.achievements.track('card')
    await drain()
    expect(heard()).toHaveLength(2)
  })

  it('存数据:落盘成功报一次(不带值);写失败、存不成 JSON 的不报,原插件拿到的是同一个拒绝原因', async () => {
    await load('data')
    await expect(base().saveData({ remind: '2026-12-05' })).resolves.toBeUndefined()
    await drain()
    expect(heard()).toEqual([{ as: 'data', route: 'data', name: undefined }])
    const boom = new Error('disk full')
    env.failData = boom
    await expect(base().saveData({ x: 1 })).rejects.toBe(boom)
    await expect(base().saveData(() => 1)).rejects.toBeInstanceOf(TypeError)
    await drain()
    expect(heard()).toHaveLength(1)
  })

  it('写文件:落盘成功报规整后的路径(名字可以是 glob);写失败不报、拒绝原因不变;原插件停用后(写入当场「成功」却没写)不报', async () => {
    await load('file:**/*.deck.md', 'file:Plugins/flashcards/.deck-index.json', 'file')
    await base().app.writeFile('./Decks/Smoke.deck.md', 'Q :: A')
    await base().app.writeFile('Plugins\\flashcards\\.deck-index.json', '{}')
    await drain()
    expect(heard().map((h) => `${h.as} ← ${h.name}`)).toEqual([
      'file:**/*.deck.md ← Decks/Smoke.deck.md', 'file ← Decks/Smoke.deck.md',
      'file:Plugins/flashcards/.deck-index.json ← Plugins/flashcards/.deck-index.json', 'file ← Plugins/flashcards/.deck-index.json',
    ])
    g.__heard = []
    const boom = new Error('EACCES')
    env.failFile = boom
    await expect(base().app.writeFile('Decks/b.deck.md', 'x')).rejects.toBe(boom)
    env.failFile = null
    const old = await restartBase()
    await old.app.writeFile('Decks/c.deck.md', 'x')
    await drain()
    expect(env.files.has('Decks/c.deck.md')).toBe(false)
    expect(heard()).toEqual([])
  })

  it('writeFileScoped 和 writeFile 报同一路:写成才报,宿主回 false(拒写)或抛错不报,返回值不变', async () => {
    await load('file:**/*.deck.md')
    const root = usePageStore.getState().vaultRoot as string
    await expect(base().app.writeFileScoped!('Decks\\Smoke.deck.md', 'x', root)).resolves.toBe(true)
    await drain()
    expect(heard().map((h) => h.name)).toEqual(['Decks/Smoke.deck.md'])
    env.refuse = true
    try { await expect(base().app.writeFileScoped!('Decks/b.deck.md', 'x', root)).resolves.toBe(false) } finally { env.refuse = false }
    await expect(base().app.writeFileScoped!('Decks/c.deck.md', 'x', 'another vault')).rejects.toThrow('Vault changed')
    await drain()
    expect(heard()).toHaveLength(1)
  })

  it('不点名不给:通配、空名字、不认得的路、data 带名字都当场拒;听一路收不到别路', async () => {
    env.sources = [BASE, ADDON([])]
    await st().loadExternal()
    const b = g.__ctx['flashcards-anki'].base!
    if (b.ui) throw new Error('Expected a plugin base')
    for (const bad of ['*', '', 'all', 'activity:', 'file:  ', 'data:blob', 'events:review', 42 as unknown as string]) {
      expect(() => b.on(bad, () => {}), String(bad)).toThrow(TypeError)
    }
    expect(() => b.on('activity', 'nope' as never)).toThrow(TypeError)
    expect(parseSignal('activity:review')).toEqual({ route: 'activity', name: 'review' })
    expect(parseSignal('file:./a\\b.md')).toEqual({ route: 'file', name: 'a/b.md' })
    expect(addonHooks.byAddon('flashcards-anki')).toEqual([])
  })
})

describe('①b 12-05 Codex 复核补的', () => {
  it('活动:detail 带 getter 的不替原插件多调(getter 调用次数和没人听时一样)、不报;事件名按主进程那样整条 trim', async () => {
    await load('activity:review')
    let reads = 0
    const detail = { get count() { reads++; return 3 } }
    base().activity.log('review', detail)
    const when = new Date(0)
    let coerced = 0
    Object.defineProperty(when, Symbol.toPrimitive, { value: () => { coerced++; return 'x' } })
    base().activity.log('review', { when }) // Date 不收(转字符串会调到它的钩子)
    base().activity.log('review ' as string)
    await drain()
    expect(reads).toBe(0) // act 是假桥(不克隆);真桥里 ipcRenderer.send 照样只调它那一次
    expect(coerced).toBe(0)
    expect(heard()).toEqual([{ as: 'activity:review', route: 'activity', name: 'review' }])
  })

  it('成就同步重入:原插件在成就变化的回调里又 track 同一个,两次各报涨的那一截,合起来等于真涨的', async () => {
    await load('achievement:card')
    const ctx = base()
    const start = ctx.achievements.count('card', { own: true }) // 成就计数是全局 store,前面的用例也加过
    let again = true
    ctx.achievements.subscribe(() => { if (again) { again = false; ctx.achievements.track('card', 2) } })
    ctx.achievements.track('card', 1)
    await drain()
    expect(heard().map((h) => h.count)).toEqual([2, 1])
    expect(ctx.achievements.count('card', { own: true }) - start).toBe(3)
  })

  it('写文件的名字按落盘口径折好(sub/../deck.md → deck.md);没有写盘的桥时 saveData「成功」却没写,不报', async () => {
    await load('file:deck.md', 'data', 'file:a.md ')
    await base().app.writeFile('sub/../deck.md', 'x')
    await base().app.writeFile('a.md ', 'x') // 末尾空格是文件名的一部分(mac):不当成 a.md
    const api = (await import('../../api')).amadeus as unknown as Record<string, unknown>
    const write = api.writePluginData
    delete api.writePluginData
    try { await base().saveData({ a: 1 }) } finally { api.writePluginData = write }
    await drain()
    expect(heard()).toEqual([{ as: 'file:deck.md', route: 'file', name: 'deck.md' }, { as: 'file:a.md ', route: 'file', name: 'a.md ' }])
  })
})

describe('② 原插件的写入语义不变', () => {
  it('听的人抛错、拒绝、很慢:原插件的结果不变,错记在拓展头上;原插件 await 之后那段先跑', async () => {
    await load('data', 'file', 'activity')
    g.__listen.data = () => { g.__log.push('heard:data'); throw new Error('listener boom') }
    g.__listen.file = async () => { g.__log.push('heard:file'); throw new Error('async boom') }
    g.__listen.activity = () => { const t = Date.now(); while (Date.now() - t < 30) { /* 卡住 30ms */ } g.__log.push('heard:activity') }
    const ctx = base()
    const p = ctx.saveData({ a: 1 }).then((v) => { g.__log.push('after-save'); return v })
    await expect(p).resolves.toBeUndefined()
    await ctx.app.writeFile('a.md', 'x').then(() => g.__log.push('after-write'))
    ctx.activity.log('review'); g.__log.push('after-log')
    expect(g.__log).toEqual(['after-save', 'after-write', 'after-log'])
    await drain(); await drain()
    expect(g.__log.slice(3).sort()).toEqual(['heard:activity', 'heard:data', 'heard:file'])
    expect(env.data.get('flashcards')).toBe('{"a":1}')
    expect(env.files.get('a.md')).toBe('x')
    expect(addonFaults('flashcards-anki').map((f) => f.message).sort()).toEqual(['async boom', 'listener boom'])
    expect(st().activeIds).toEqual(['flashcards', 'flashcards-anki'])
  })

  it('原插件没 await 的写入失败:有没有拓展在听,unhandledrejection 次数和原因都一样', async () => {
    const count = async (listen: boolean, handled: boolean): Promise<unknown[]> => {
      const seen: unknown[] = []
      const on = (r: unknown): void => { seen.push(r) }
      process.on('unhandledRejection', on)
      try {
        if (listen) await load('data'); else { env.sources = [BASE]; await st().loadExternal() }
        const boom = new Error(`boom-${listen}-${handled}`)
        env.failData = boom
        const p = base().saveData({ a: 1 })
        if (handled) p.catch(() => {})
        await drain(); await drain(); await drain()
        return seen.map((r) => (r === boom ? 'same-reason' : r))
      } finally {
        process.off('unhandledRejection', on)
        for (const id of [...st().activeIds].reverse()) st().disable(id)
        resetStore()
        env.failData = null
      }
    }
    expect(await count(false, false)).toEqual(['same-reason'])
    expect(await count(true, false)).toEqual(['same-reason'])
    expect(await count(false, true)).toEqual([])
    expect(await count(true, true)).toEqual([])
  })

  it('换上去的成员样子照旧:length / name 和原来一样、不能 new', async () => {
    await load()
    const ctx = base()
    for (const fn of [ctx.saveData, ctx.app.writeFile, ctx.activity.log, ctx.achievements.track] as unknown as Array<new () => unknown>) {
      expect(() => new fn()).toThrow(TypeError)
    }
    expect(ctx.app.writeFile.length).toBe(2)
    expect(ctx.activity.log.length).toBe(2)
  })

  it('同步抛错原样外抛;没有拓展在听:原样调、原样返回同一个值', async () => {
    const p = Promise.resolve()
    const inner = vi.fn((_p: string, _t: string) => p)
    const tapped = tapAppWrite('nobody', inner)
    expect(tapped('a.md', 'x')).toBe(p)
    expect(inner).toHaveBeenCalledWith('a.md', 'x')
    const err = new TypeError('sync')
    const throws = (_p: string, _t: string): Promise<void> => { throw err }
    expect(() => tapAppWrite('nobody', throws)('a', 'b')).toThrow(err)
    await load('file')
    const thrower = tapAppWrite('flashcards', throws)
    expect(() => thrower('a', 'b')).toThrow(err) // 有人在听写文件这一路也一样:同步抛错原样外抛
  })
})

describe('③ 撤销、停用、被停', () => {
  it('撤销后不收;拓展停用后不收;发信那一刻已撤的不发;状态不是 ok 的不发', async () => {
    await load('activity:review', 'data')
    base().activity.log('review')
    g.__offs['activity:review']!() // 排着队的这一条也不发了
    await drain()
    expect(heard()).toEqual([])
    const [dataHook] = addonHooks.byAddon('flashcards-anki', 'signal')
    addonHooks.setStatus(dataHook.id, 'faulted')
    await base().saveData({ a: 1 })
    await drain()
    expect(heard()).toEqual([])
    addonHooks.setStatus(dataHook.id, 'ok')
    await base().saveData({ a: 2 })
    await drain()
    expect(heard()).toHaveLength(1)
    st().disable('flashcards-anki')
    await base().saveData({ a: 3 })
    await drain()
    expect(heard()).toHaveLength(1)
    expect(addonHooks.byAddon('flashcards-anki')).toEqual([])
  })

  it('听众只剩没对上的(mismatch)、名字又不待证实(12-05):活动、写文件都走原样那条路,不入队、不发信', async () => {
    await load('activity:review', 'file')
    for (const h of addonHooks.byAddon('flashcards-anki', 'signal')) addonHooks.setStatus(h.id, 'mismatch')
    base().activity.log('review') // 这一版声明着 review:不待证实
    expect(queuedSignalsForTest()).toBe(0)
    const p = Promise.resolve()
    const inner = vi.fn((_p: string, _t: string) => p)
    expect(tapAppWrite('flashcards', inner)('a.md', 'x')).toBe(p) // 写文件:原样调、原样返回同一个值
    await drain()
    expect(heard()).toEqual([])
  })

  it('开关关着:拓展不装,原插件的 saveData / activity.log / track 照常、没人收', async () => {
    setAddonsEnabledForTest(false)
    env.sources = [BASE, ADDON(['data', 'activity'])]
    await st().loadExternal()
    expect(st().activeIds).toEqual(['flashcards'])
    await base().saveData({ a: 1 })
    base().activity.log('review')
    await drain()
    expect(env.data.get('flashcards')).toBe('{"a":1}')
    expect(heard()).toEqual([])
  })
})
