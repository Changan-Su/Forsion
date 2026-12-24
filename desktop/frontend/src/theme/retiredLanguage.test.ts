/**
 * 退役语言换到 genesis-2 的一次性迁移。
 * genesis-glass:只改语言、配色不动、不再锁明暗、只做一次;lovable(Genesis 1.0):配色还是经典的一起换,挑过别的不动。
 * 读写失败都不落标记;
 * 首帧脚本(三份 index.html)按同一张表画首帧。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { migrateRetiredLanguages, retiredLanguageTarget, PALETTE_STASH_KEY, RETIRED_FLAG } from './retiredLanguage'
import { resolveInitialLang, resolveInitialEffectiveMode, resolveInitialModePref, resolveInitialSkin, resolveInitialBg, themeRegistry } from './registry'
import type { ThemeEntry } from './manifest'
import { resolveSpaceAppearance, type ResolvedAppearance } from './spaceAppearance'

const g = globalThis as unknown as { localStorage?: unknown; window?: unknown }
let ls: Record<string, string>
let failSet = false

function mockSystemDark(dark: boolean): void {
  g.window = { matchMedia: (q: string) => ({ matches: dark && /dark/.test(q) }) }
}

beforeEach(() => {
  ls = {}
  failSet = false
  g.localStorage = {
    getItem: (k: string) => (k in ls ? ls[k] : null),
    setItem: (k: string, v: string) => { if (failSet) throw new Error('QuotaExceeded'); ls[k] = String(v) },
    removeItem: (k: string) => { delete ls[k] },
    key: (i: number) => Object.keys(ls)[i] ?? null,
    get length() { return Object.keys(ls).length },
  }
  mockSystemDark(true)
})
afterEach(() => { delete g.localStorage; delete g.window })

// vitest 下 import.meta.glob(?url)收不到 bundle 语言,注册表是空的:按真实形状补上两项内置语言。
const seeded = ['genesis-2', 'soft']
beforeAll(() => {
  for (const id of seeded) themeRegistry[id] = { manifest: { id, name: id }, cssUrl: `/${id}.css` } as unknown as ThemeEntry
})
afterAll(() => { for (const id of seeded) delete themeRegistry[id] })

/** 一位典型的 Glass 用户:配色自己选过、明暗被锁成跟随系统、调过侧栏滑杆、两个 Space 有覆盖。 */
function glassUser(extra: Record<string, string> = {}): void {
  Object.assign(ls, {
    forsion_theme_lang: 'genesis-glass',
    forsion_theme_skin: 'teal',
    forsion_theme_bg: 'sage',
    forsion_theme: 'dark',
    forsion_theme_forced_scheme: 'system',
    forsion_glass: 'on',
    'theme.genesis-glass.--gl-pane-pct': '40',
    'forsion_space_appearance.work': JSON.stringify({ lang: 'genesis-glass', skin: 'coral', modePref: 'dark' }),
    'forsion_space_appearance.home': JSON.stringify({ lang: 'soft' }),
    'forsion_space_appearance.broken': '{not json',
    ...extra,
  })
}

describe('migrateRetiredLanguages', () => {
  it('Glass 用户换到 genesis-2:配色两轴、滑杆旧键、其他设置都不动;不再锁明暗,没存过偏好的补成 system', () => {
    glassUser()
    const before = { ...ls }
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('genesis-2')
    expect(ls.forsion_theme_skin).toBe('teal')
    expect(ls.forsion_theme_bg).toBe('sage')
    expect(ls.forsion_glass).toBe('on')
    expect(ls['theme.genesis-glass.--gl-pane-pct']).toBe('40') // 不搬、也不删
    expect(ls['theme.genesis-2.--g2-pane-pct']).toBeUndefined()
    expect(ls.forsion_theme_forced_scheme).toBeUndefined()
    expect(ls.forsion_theme_pref).toBe('system')
    expect(JSON.parse(ls['forsion_space_appearance.work'])).toEqual({ lang: 'genesis-2', skin: 'coral', modePref: 'dark' })
    expect(ls['forsion_space_appearance.home']).toBe(before['forsion_space_appearance.home'])
    expect(ls['forsion_space_appearance.broken']).toBe('{not json') // 解析不了 = 不知道,原样留着
    expect(ls[RETIRED_FLAG]).toBe('1')
  })

  it('存过的明暗偏好原样保留(哪怕 Glass 期间被锁着没生效)', () => {
    glassUser({ forsion_theme_pref: 'light' })
    migrateRetiredLanguages()
    expect(ls.forsion_theme_pref).toBe('light')
    expect(resolveInitialEffectiveMode()).toBe('light')
  })

  it('不在用退役语言的人:除了落标记什么都不动', () => {
    Object.assign(ls, { forsion_theme_lang: 'soft', forsion_theme_skin: 'cream', forsion_theme_forced_scheme: 'dark' })
    const before = { ...ls }
    migrateRetiredLanguages()
    expect(ls).toEqual({ ...before, [RETIRED_FLAG]: '1' })
  })

  it('只做一次:落了标记之后,同名的磁盘主题被选中也不会再被切走', () => {
    ls[RETIRED_FLAG] = '1'
    ls.forsion_theme_lang = 'genesis-glass'
    ls['forsion_space_appearance.work'] = JSON.stringify({ lang: 'genesis-glass' })
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('genesis-glass')
    expect(JSON.parse(ls['forsion_space_appearance.work']).lang).toBe('genesis-glass')
  })

  it('写失败不落标记,下次启动重来', () => {
    glassUser()
    failSet = true
    migrateRetiredLanguages()
    expect(ls[RETIRED_FLAG]).toBeUndefined()
    failSet = false
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('genesis-2')
    expect(ls[RETIRED_FLAG]).toBe('1')
  })

  it('补偏好那一步写失败:语言还没写,下次重来时偏好照样补上', () => {
    glassUser()
    const storage = g.localStorage as { setItem: (k: string, v: string) => void }
    const real = storage.setItem
    storage.setItem = (k, v) => { if (k === 'forsion_theme_pref') throw new Error('QuotaExceeded'); real(k, v) }
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('genesis-glass')
    expect(ls[RETIRED_FLAG]).toBeUndefined()
    storage.setItem = real
    migrateRetiredLanguages()
    expect(ls.forsion_theme_pref).toBe('system')
    expect(ls.forsion_theme_lang).toBe('genesis-2')
  })

  it('读某个 Space 时抛错:整段中止、不落标记(读失败 ≠ 没有)', () => {
    glassUser()
    const storage = g.localStorage as { getItem: (k: string) => string | null }
    const real = storage.getItem
    storage.getItem = (k) => { if (k === 'forsion_space_appearance.work') throw new Error('IO'); return real(k) }
    migrateRetiredLanguages()
    expect(ls[RETIRED_FLAG]).toBeUndefined()
    storage.getItem = real
    migrateRetiredLanguages()
    expect(JSON.parse(ls['forsion_space_appearance.work']).lang).toBe('genesis-2')
  })

  it('无存储(读就抛)不报错', () => {
    g.localStorage = { getItem: () => { throw new Error('denied') } }
    expect(() => migrateRetiredLanguages()).not.toThrow()
  })

  it('retiredLanguageTarget 只认表里的 id,原型链上的名字不算', () => {
    expect(retiredLanguageTarget('genesis-glass')).toBe('genesis-2')
    expect(retiredLanguageTarget('lovable')).toBe('genesis-2')
    expect(retiredLanguageTarget('soft')).toBeUndefined()
    expect(retiredLanguageTarget('constructor')).toBeUndefined()
    expect(retiredLanguageTarget(null)).toBeUndefined()
  })
})

describe('Genesis 1.0(lovable)换到 Genesis 2.0', () => {
  const genesis1 = (extra: Record<string, string> = {}): void => {
    // 已经升过级的老用户:v1 标记早就落过了,这一轮不能被它挡住
    Object.assign(ls, { [RETIRED_FLAG]: '1', forsion_theme_lang: 'lovable', forsion_theme_skin: 'cream', forsion_theme_bg: 'cream', ...extra })
  }

  it('经典配色一起换成 genesis2,经典存成换语言前的配色;明暗偏好和锁明暗提示不动', () => {
    genesis1({ forsion_theme: 'dark', forsion_theme_forced_scheme: 'dark' })
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('genesis2')
    expect(resolveInitialBg()).toBe('genesis2')
    expect(JSON.parse(ls[PALETTE_STASH_KEY])).toEqual({ skin: 'cream', bg: 'cream' })
    expect(ls.forsion_theme_pref).toBeUndefined()
    expect(ls.forsion_theme).toBe('dark')
    expect(ls.forsion_theme_forced_scheme).toBe('dark')
  })

  it.each([
    ['两根轴都挑过', { forsion_theme_skin: 'coral', forsion_theme_bg: 'sage' }, 'coral', 'sage'],
    ['只挑过主题色', { forsion_theme_skin: 'teal', forsion_theme_bg: 'cream' }, 'teal', 'cream'],
    ['只挑过背景色', { forsion_theme_skin: 'cream', forsion_theme_bg: 'zhi' }, 'cream', 'zhi'],
    ['自定义颜色', { forsion_theme_skin: 'custom', forsion_theme_bg: 'custom', forsion_theme_seed: '#123456' }, 'custom', 'custom'],
  ])('%s:只换语言,颜色不动', (_label, extra, skin, bg) => {
    genesis1(extra)
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe(skin)
    expect(resolveInitialBg()).toBe(bg)
    expect(ls[PALETTE_STASH_KEY]).toBeUndefined()
    if ('forsion_theme_seed' in extra) expect(ls.forsion_theme_seed).toBe('#123456')
  })

  it('没存颜色键的按经典算;没存背景色的跟着主题色算', () => {
    Object.assign(ls, { forsion_theme_lang: 'lovable' })
    expect(resolveInitialSkin()).toBe('genesis2')
    ls = { forsion_theme_lang: 'lovable', forsion_theme_skin: 'coral' }
    expect(resolveInitialBg()).toBe('coral')
    expect(ls.forsion_theme_lang).toBe('genesis-2')
  })

  it('换过之后自己选回经典配色,下次启动不会再被换走', () => {
    genesis1()
    migrateRetiredLanguages()
    ls.forsion_theme_skin = 'cream'
    ls.forsion_theme_bg = 'cream'
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('cream')
    expect(resolveInitialBg()).toBe('cream')
  })

  it('做完之后又带进来一份旧外观(从没升级的那份切过来):照样换', () => {
    genesis1()
    migrateRetiredLanguages()
    Object.assign(ls, { forsion_theme_lang: 'lovable', forsion_theme_skin: 'cream', forsion_theme_bg: 'cream' })
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('genesis2')
  })

  it('单独设了 1.0 的 Space 也换:经典配色一起换,挑过的和跟随全局的不动', () => {
    genesis1({
      'forsion_space_appearance.a': JSON.stringify({ lang: 'lovable', skin: 'cream', bg: 'cream', modePref: 'dark' }),
      'forsion_space_appearance.b': JSON.stringify({ lang: 'lovable', skin: 'coral', bg: 'cream' }),
      'forsion_space_appearance.c': JSON.stringify({ lang: 'lovable' }),
      'forsion_space_appearance.d': JSON.stringify({ skin: 'cream', bg: 'cream' }),
      'forsion_space_appearance.broken': '{not json',
    })
    migrateRetiredLanguages()
    const space = (id: string): unknown => JSON.parse(ls[`forsion_space_appearance.${id}`])
    expect(space('a')).toEqual({ lang: 'genesis-2', skin: 'genesis2', bg: 'genesis2', modePref: 'dark' })
    expect(space('b')).toEqual({ lang: 'genesis-2', skin: 'coral', bg: 'cream' })
    expect(space('c')).toEqual({ lang: 'genesis-2' })
    expect(space('d')).toEqual({ skin: 'cream', bg: 'cream' })
    expect(ls['forsion_space_appearance.broken']).toBe('{not json')
    // 以后换走时还原成经典;没动过颜色的不存
    expect(JSON.parse(ls[`${PALETTE_STASH_KEY}.a`])).toEqual({ skin: 'cream', bg: 'cream' })
    expect(ls[`${PALETTE_STASH_KEY}.b`]).toBeUndefined()
    expect(ls[`${PALETTE_STASH_KEY}.c`]).toBeUndefined()
  })

  it('只写了一根颜色轴的 Space:另一根跟随的全局也是经典才换', () => {
    const one = { 'forsion_space_appearance.a': JSON.stringify({ lang: 'lovable', bg: 'cream' }) }
    genesis1(one)
    migrateRetiredLanguages()
    expect(JSON.parse(ls['forsion_space_appearance.a'])).toEqual({ lang: 'genesis-2', bg: 'genesis2' })
    ls = {}
    genesis1({ ...one, forsion_theme_skin: 'coral' }) // 主题色跟随全局的陶土 = 挑过颜色
    delete ls.forsion_theme_bg
    migrateRetiredLanguages()
    expect(JSON.parse(ls['forsion_space_appearance.a'])).toEqual({ lang: 'genesis-2', bg: 'cream' })
  })

  it('装回旧版、又给 Space 设了 1.0,再升上来:照样换', () => {
    genesis1()
    migrateRetiredLanguages()
    ls['forsion_space_appearance.a'] = JSON.stringify({ lang: 'lovable', skin: 'cream', bg: 'cream' })
    migrateRetiredLanguages()
    expect(JSON.parse(ls['forsion_space_appearance.a'])).toEqual({ lang: 'genesis-2', skin: 'genesis2', bg: 'genesis2' })
  })

  it.each([['存过主题色', { forsion_theme_skin: 'cream' }], ['没存过主题色', {}]])('背景色写失败(%s):主题色退回去,下次两根一起换', (_label, colors) => {
    Object.assign(ls, { forsion_theme_lang: 'lovable', ...colors })
    const storage = g.localStorage as { setItem: (k: string, v: string) => void }
    const real = storage.setItem
    storage.setItem = (k, v) => { if (k === 'forsion_theme_bg') throw new Error('QuotaExceeded'); real(k, v) }
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('lovable')
    expect(ls.forsion_theme_skin).toBe((colors as Record<string, string>).forsion_theme_skin)
    storage.setItem = real
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('genesis2')
    expect(resolveInitialBg()).toBe('genesis2')
  })

  it('读某个 Space 时抛错:这一轮不写 Space,下次补上;全局语言不受影响', () => {
    genesis1({ 'forsion_space_appearance.a': JSON.stringify({ lang: 'lovable' }) })
    const storage = g.localStorage as { getItem: (k: string) => string | null }
    const real = storage.getItem
    storage.getItem = (k) => { if (k === 'forsion_space_appearance.a') throw new Error('IO'); return real(k) }
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('genesis-2')
    expect(JSON.parse(ls['forsion_space_appearance.a']).lang).toBe('lovable')
    storage.getItem = real
    migrateRetiredLanguages()
    expect(JSON.parse(ls['forsion_space_appearance.a']).lang).toBe('genesis-2')
  })

  it('写失败:语言仍是旧 id,下次启动重来', () => {
    genesis1()
    failSet = true
    migrateRetiredLanguages()
    expect(ls.forsion_theme_lang).toBe('lovable')
    failSet = false
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('genesis2')
  })
})

describe('启动解析器先迁移', () => {
  it('resolveInitialLang 拿到 genesis-2;配色照旧;明暗跟随系统', () => {
    glassUser()
    expect(resolveInitialLang()).toBe('genesis-2')
    expect(resolveInitialSkin()).toBe('teal')
    expect(resolveInitialBg()).toBe('sage')
    expect(resolveInitialModePref()).toBe('system')
    expect(resolveInitialEffectiveMode()).toBe('dark') // 系统是暗色
  })
  it('哪个解析器先被调都一样(mode 先于 lang)', () => {
    glassUser()
    expect(resolveInitialEffectiveMode()).toBe('dark')
    expect(ls.forsion_theme_forced_scheme).toBeUndefined()
    expect(resolveInitialLang()).toBe('genesis-2')
  })
})

describe('Space 外观兜底', () => {
  const global: ResolvedAppearance = {
    lang: 'soft', skin: 'cream', bg: 'cream', seed: '#8b7fd6', bgSeed: '', modePref: 'light', mode: 'light', modeLocked: false,
  }
  it('内存里还留着退役 id 的 Space 按接手的语言解析,不掉回全局语言', () => {
    expect(resolveSpaceAppearance(global, { lang: 'genesis-glass' }).lang).toBe('genesis-2')
    expect(resolveSpaceAppearance(global, { lang: 'no-such-theme' }).lang).toBe('soft')
  })
})

describe('首帧脚本(desktop / web / mobile index.html)', () => {
  /** 把 index.html 里设主题的那段内联脚本抠出来,在假 DOM / 存储上跑一遍。 */
  function runFirstFrame(rel: string, store: Record<string, string>): Record<string, string> {
    const html = readFileSync(resolve(__dirname, rel), 'utf8')
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('forsion_theme_lang'))
    expect(script, rel).toBeTruthy()
    const dataset: Record<string, string> = {}
    const root = { dataset, style: {} as Record<string, string>, classList: { add: () => {} } }
    const storage = { getItem: (k: string) => (k in store ? store[k] : null), setItem: (k: string, v: string) => { store[k] = v } }
    const win = { matchMedia: (q: string) => ({ matches: /dark/.test(q) }) }
    new Function('localStorage', 'document', 'window', 'location', script!)(
      storage, { documentElement: root }, win, { search: '' },
    )
    return dataset
  }
  for (const rel of ['../../index.html', '../../../../web/index.html', '../../../../mobile/index.html']) {
    it(`${rel}: 还没迁移的 Glass 用户首帧就画成 genesis-2`, () => {
      const store: Record<string, string> = { forsion_theme_lang: 'genesis-glass', forsion_theme_skin: 'teal', forsion_theme_bg: 'sage', forsion_theme_forced_scheme: 'system' }
      const d = runFirstFrame(rel, store)
      expect(d.theme).toBe('genesis-2')
      expect(d.skin).toBe('teal')
      expect(d.bg).toBe('sage')
      expect(store.forsion_theme_lang).toBe('genesis-glass') // 首帧只读,写回归启动迁移
    })
    it(`${rel}: 落了标记之后不再映射`, () => {
      const d = runFirstFrame(rel, { forsion_theme_lang: 'genesis-glass', [RETIRED_FLAG]: '1' })
      expect(d.theme).toBe('genesis-glass')
    })
  }
  it('desktop: 没存过偏好的 Glass 用户首帧跟随系统,存过 light 的按 light', () => {
    expect(runFirstFrame('../../index.html', { forsion_theme_lang: 'genesis-glass', forsion_theme_forced_scheme: 'system' }).mode).toBe('dark')
    expect(runFirstFrame('../../index.html', { forsion_theme_lang: 'genesis-glass', forsion_theme_forced_scheme: 'system', forsion_theme_pref: 'light' }).mode).toBe('light')
    // 存了空串(坏值)= 不是「没存过」:和 store 一样落到老键,不补 system
    expect(runFirstFrame('../../index.html', { forsion_theme_lang: 'genesis-glass', forsion_theme_pref: '', forsion_theme: 'light' }).mode).toBe('light')
  })
})
