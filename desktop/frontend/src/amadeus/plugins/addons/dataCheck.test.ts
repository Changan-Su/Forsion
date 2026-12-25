// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 2 步「数据格式变了 · 等你确认」的比对与两份记录(addons/dataCheck.ts)。钉:
 *  ① 字段比对的每一支:没了(父对象还在)/ 类型变了 / 父对象没了(只算父那一条)/ 父对象换了类型 / 空数组 / 数组元素里的字段没了不判 /
 *     数组元素类型变了照判 / null 不算证据 / 像数据的键名不判没了 / 拓展枚举过的对象、探过的键不判没了 / 上一版没读过任何字段 /
 *     节点太多 / 同一路径多种类型;
 *  ② 判定与记录:没有基线 → 以这一版起;版本没变不判;变了 → 停、记判定、allowed 不动;一样 → 推基线(连同看到的形状);
 *     「上一版什么都没读过」→ 推;别的「不知道」→ 不推;字段记录 / 基线读不出来 → 放行且一个字不写;没确认「重启」后照样停;
 *     1.0→1.1(变了)→1.2 仍拿 1.0 读过的字段比;确认后基线推到 1.1、再换版拿确认时看到的形状重判;退回放行过的那一版判定作废;
 *     确认记录读不出来 = 没确认过(保持暂停),点「仍然启用」先另存原文再写,另存不成不写;只读的窗口判了也不写。
 * 负对照(12-08 实跑):「没了」那一支不看父对象在不在(直接判没了)→ ①「父对象没了」「父对象换了类型」「键名像数据」(带点的键名
 *  被拆错,只有父对象那一道兜着)「根换了类型」四条红。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ADDON_DATA_NODE_CAP, ADDON_DATA_OK_PREFIX, ADDON_DATA_PREFIX, addonDataBaseline, addonDataPaused, compareDataShape, confirmAddonData,
  judgeAddonData, type AddonDataJudgeInput,
} from './dataCheck'
import { resetAddonSurfaceForTest } from './surface'

beforeEach(() => {
  localStorage.clear()
  resetAddonSurfaceForTest()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

const FIELDS = { '$': 'object', '$.settings': 'object', '$.settings.limit': 'number', '$.deck': 'object', '$.deck.name': 'string' }
const changedPaths = (v: ReturnType<typeof compareDataShape>) => (v.kind === 'changed' ? v.changed.map((c) => `${c.path}:${c.now}`) : v.kind)

describe('① 字段比对每一支(compareDataShape)', () => {
  it('一样:字段都在、类型都对 → same,连同看到的形状', () => {
    const v = compareDataShape(FIELDS, { settings: { limit: 20 }, deck: { name: 'S' }, extra: true })
    expect(v).toEqual({ kind: 'same', seen: FIELDS })
  })

  it('没了:父对象还在、这个字段没了 → changed(now = missing)', () => {
    expect(changedPaths(compareDataShape(FIELDS, { settings: { dailyLimit: 20 }, deck: { name: 'S' } }))).toEqual(['$.settings.limit:missing'])
  })

  it('类型变了:字段还在、类型不在记过的集合里 → changed(now = 现在的类型)', () => {
    expect(changedPaths(compareDataShape(FIELDS, { settings: { limit: '20' }, deck: { name: 'S' } }))).toEqual(['$.settings.limit:string'])
  })

  it('父对象没了:只算父那一条(子那一条不另算)', () => {
    expect(changedPaths(compareDataShape(FIELDS, { deck: { name: 'S' } }))).toEqual(['$.settings:missing'])
  })

  it('父对象换了类型:只算父那一条', () => {
    expect(changedPaths(compareDataShape(FIELDS, { settings: [20], deck: { name: 'S' } }))).toEqual(['$.settings:array'])
  })

  it('路径经过空数组 → 判不了(不判没了);数组还在、类型没变 → 一样', () => {
    const f = { '$': 'object', '$.cards': 'array', '$.cards[]': 'object', '$.cards[].due': 'number' }
    expect(compareDataShape(f, { cards: [] })).toMatchObject({ kind: 'same' })
  })

  it('数组元素里的字段没了不判(元素里的可选字段常常只是这批数据里没有);元素类型变了照判', () => {
    const f = { '$': 'object', '$.cards': 'array', '$.cards[]': 'object', '$.cards[].due': 'number' }
    expect(compareDataShape(f, { cards: [{ front: 'Q' }] })).toMatchObject({ kind: 'same' })
    expect(changedPaths(compareDataShape(f, { cards: [{ due: 'soon' }] }))).toEqual(['$.cards[].due:string'])
    expect(changedPaths(compareDataShape(f, { cards: ['Q'] }))).toEqual(['$.cards[]:string'])
    // 各元素的类型取并集:有一个还是数字就不算变
    expect(compareDataShape(f, { cards: [{ due: 'soon' }, { due: 3 }] })).toMatchObject({ kind: 'same' })
  })

  it('null 不算类型证据:数字变 null / null 变文字都不判', () => {
    const f = { '$.a': 'number', '$.b': 'null' }
    expect(compareDataShape(f, { a: null, b: 'x' })).toEqual({ kind: 'unknown', why: 'nothing-comparable' })
    expect(compareDataShape({ ...f, '$.c': 'number' }, { a: null, b: 'x', c: 1 })).toMatchObject({ kind: 'same' })
    expect(compareDataShape({ '$': 'object', ...f }, { a: null, b: 'x' })).toMatchObject({ kind: 'same' }) // 根还是对象:可比的只剩根
  })

  it('键名像数据(带数字 / 点 / 斜杠 / 空格、太长)不判没了:卡片 id、日期、文件名', () => {
    const f = { '$': 'object', '$.decks': 'object', '$.decks.c1': 'object', '$.decks.2026-12-08': 'number', '$.decks.Plugins/a.md': 'string' }
    expect(compareDataShape(f, { decks: {} })).toMatchObject({ kind: 'same' })
  })

  it('拓展枚举过的对象(<路径>{})、探过的键(<路径>?)没了不判:它本来就按「可能没有」写的', () => {
    const map = { '$': 'object', '$.decks': 'object', '$.decks{}': 'keys', '$.decks.Spanish': 'object' }
    expect(compareDataShape(map, { decks: { French: {} } })).toMatchObject({ kind: 'same' })
    const probed = { ...FIELDS, '$.settings.limit?': 'probe' }
    expect(compareDataShape(probed, { settings: {}, deck: { name: 'S' } })).toMatchObject({ kind: 'same' })
    // 标记本身不当字段比
    expect(compareDataShape({ '$.decks{}': 'keys', '$.x?': 'probe' }, {})).toEqual({ kind: 'unknown', why: 'no-fields' })
  })

  it('上一版没读过任何字段 → 不知道(no-fields)', () => {
    expect(compareDataShape({}, { a: 1 })).toEqual({ kind: 'unknown', why: 'no-fields' })
  })

  it('节点太多 → 不知道(too-big),不当成一样也不当成变了', () => {
    expect(compareDataShape({ '$': 'object', '$.list': 'array' }, { list: new Array(ADDON_DATA_NODE_CAP + 1).fill(0) })).toEqual({ kind: 'unknown', why: 'too-big' })
  })

  it('同一路径记过几种类型(`|` 连):现在是其中一种 → 一样', () => {
    expect(compareDataShape({ '$': 'object', '$.v': 'number|string' }, { v: 'x' })).toMatchObject({ kind: 'same' })
    expect(changedPaths(compareDataShape({ '$': 'object', '$.v': 'number|string' }, { v: true }))).toEqual(['$.v:boolean'])
  })

  it('根换了类型(对象 → 数组)→ 变了', () => {
    expect(changedPaths(compareDataShape(FIELDS, [1]))).toEqual(['$:array'])
  })
})

describe('② 判定与两份记录', () => {
  const BASE = (version: string) => ({ id: 'flashcards', version })
  /** 拓展每一版读过的字段(测试里按版本给)。 */
  let fields: Record<string, Record<string, string>> = {}
  const judge = (version: string, json: unknown, over: Partial<AddonDataJudgeInput> = {}) =>
    judgeAddonData({ addonId: 'anki', base: BASE(version), json, fieldsAt: (v) => fields[v] ?? {}, write: true, now: 1000, ...over })
  const baseline = () => { const r = addonDataBaseline('anki'); return r.kind === 'ok' ? r.value : r.kind }
  const OLD = { settings: { limit: 20 }, deck: { name: 'S' } }
  const NEW = { settings: { dailyLimit: 20 }, deck: { name: 'S' } }
  beforeEach(() => { fields = { '1.0.0': FIELDS } })

  it('没有基线:放行;写的窗口以这一版为起点,只读的窗口不写', () => {
    expect(judge('1.0.0', OLD, { write: false })).toEqual({ paused: false })
    expect(baseline()).toBe('none')
    expect(judge('1.0.0', OLD)).toEqual({ paused: false })
    expect(baseline()).toMatchObject({ v: 1, base: 'flashcards', allowed: '1.0.0' })
  })

  it('版本没变不判:allowed 就是这一版,哪怕形状不一样也放行', () => {
    judge('1.0.0', OLD)
    expect(judge('1.0.0', NEW)).toEqual({ paused: false })
    expect(baseline()).toMatchObject({ allowed: '1.0.0' })
  })

  it('换版、读过的字段没了 → 停,记下判定(allowed 不动);只看记录的那一处也说停着;没确认「重启」后照样停', () => {
    judge('1.0.0', OLD)
    const r = judge('1.1.0', NEW)
    expect(r).toEqual({ paused: true, changed: [{ path: '$.settings.limit', was: 'number', now: 'missing' }] })
    expect(baseline()).toMatchObject({ allowed: '1.0.0', pending: { to: '1.1.0', changed: [{ path: '$.settings.limit', now: 'missing' }] } })
    expect(addonDataPaused('anki', BASE('1.1.0'))).toMatchObject({ paused: true, allowed: '1.0.0' })
    // 「重启」:内存里什么都没有,记录还在 → 照样停(再读一次照样比出来)
    resetAddonSurfaceForTest()
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(true)
    expect(judge('1.1.0', NEW).paused).toBe(true)
  })

  it('换版、一样 → 放行并把基线推到这一版(连同这次看到的形状)', () => {
    judge('1.0.0', OLD)
    expect(judge('1.1.0', { ...OLD, more: 1 })).toMatchObject({ paused: false, verdict: { kind: 'same' } })
    expect(baseline()).toMatchObject({ allowed: '1.1.0', shape: { version: '1.1.0', fields: FIELDS } })
  })

  it('「上一版什么都没读过」→ 放行、推基线;别的「不知道」(节点太多)→ 放行、不推(下次再比)', () => {
    judge('1.0.0', OLD)
    fields = {}
    expect(judge('1.1.0', NEW)).toMatchObject({ paused: false, verdict: { kind: 'unknown', why: 'no-fields' } })
    expect(baseline()).toMatchObject({ allowed: '1.1.0' })
    fields = { '1.1.0': { '$': 'object', '$.list': 'array' } }
    expect(judge('1.2.0', { list: new Array(ADDON_DATA_NODE_CAP + 1).fill(0) })).toMatchObject({ paused: false, verdict: { kind: 'unknown', why: 'too-big' } })
    expect(baseline()).toMatchObject({ allowed: '1.1.0' })
  })

  it('字段记录读不出来 / 基线读不出来 → 放行,一个字不写(原文留着)', () => {
    judge('1.0.0', OLD)
    const before = localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)
    expect(judge('1.1.0', NEW, { fieldsAt: () => 'unknown' })).toEqual({ paused: false })
    expect(localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)).toBe(before)
    localStorage.setItem(`${ADDON_DATA_PREFIX}anki`, '{broken')
    expect(judge('1.1.0', NEW)).toEqual({ paused: false })
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(false)
    expect(localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)).toBe('{broken')
  })

  it('1.0→1.1(变了,没确认)→1.2:仍拿 1.0 读过的字段比', () => {
    judge('1.0.0', OLD)
    judge('1.1.0', NEW)
    fields['1.1.0'] = { '$': 'object' } // 停着的那一版拓展几乎什么都没读到
    const r = judge('1.2.0', { settings: { limit: 'twenty' }, deck: { name: 'S' } })
    expect(r).toEqual({ paused: true, changed: [{ path: '$.settings.limit', was: 'number', now: 'string' }] })
    expect(baseline()).toMatchObject({ allowed: '1.0.0', pending: { to: '1.2.0' } })
  })

  it('退回放行过的那一版:不停,(写的窗口)判定作废', () => {
    judge('1.0.0', OLD)
    judge('1.1.0', NEW)
    expect(addonDataPaused('anki', BASE('1.0.0')).paused).toBe(false)
    expect(judge('1.0.0', OLD)).toEqual({ paused: false })
    expect(baseline()).not.toHaveProperty('pending')
    expect(baseline()).toMatchObject({ allowed: '1.0.0' })
  })

  it('「仍然启用」:按「拓展 + 原插件版本」落盘;放行后写的窗口把基线推到这一版、记下确认时看到的形状;原插件再换版拿它重判', () => {
    judge('1.0.0', OLD)
    judge('1.1.0', NEW)
    expect(confirmAddonData('anki', BASE('1.1.0'), 2000)).toBe(true)
    expect(JSON.parse(localStorage.getItem(`${ADDON_DATA_OK_PREFIX}anki`)!)).toEqual({ v: 1, base: 'flashcards', versions: { '1.1.0': { at: 2000 } } })
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(false)
    // 主窗收到确认(不读 JSON 那一支):基线推到 1.1.0,形状 = 判出变化时看到的
    expect(judge('1.1.0', undefined)).toEqual({ paused: false })
    expect(baseline()).toMatchObject({ allowed: '1.1.0', shape: { version: '1.1.0', fields: { '$': 'object', '$.settings': 'object', '$.deck': 'object', '$.deck.name': 'string' } } })
    expect(baseline()).not.toHaveProperty('pending')
    // 1.2:拓展在 1.1 没再读,拿确认时看到的形状比 → deck.name 换了类型 → 停
    const r = judge('1.2.0', { settings: {}, deck: { name: 7 } })
    expect(r).toEqual({ paused: true, changed: [{ path: '$.deck.name', was: 'string', now: 'number' }] })
    // 确认按版本记:1.1 → 1.0 → 1.1 不用再确认(1.1 的确认还在)
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(false)
  })

  it('确认记录读不出来 = 没确认过(保持暂停);点「仍然启用」先原样另存再写;另存不成就不写、回 false', () => {
    judge('1.0.0', OLD)
    judge('1.1.0', NEW)
    localStorage.setItem(`${ADDON_DATA_OK_PREFIX}anki`, '{"v":1,"base":"flashcards","versions":{"1.1.0":{"at":"x"}}}')
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(true)
    expect(judge('1.1.0', undefined).paused).toBe(true)
    expect(confirmAddonData('anki', BASE('1.1.0'), 3000)).toBe(true)
    expect(localStorage.getItem(`${ADDON_DATA_OK_PREFIX}anki.unreadable.3000`)).toContain('"x"')
    expect(addonDataPaused('anki', BASE('1.1.0')).paused).toBe(false)
    // 另存不成:不写、回 false、原文不动
    localStorage.setItem(`${ADDON_DATA_OK_PREFIX}anki`, '{broken')
    const set = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.includes('.unreadable.')) throw new Error('quota')
      return set(k, v)
    })
    expect(confirmAddonData('anki', BASE('1.1.0'), 4000)).toBe(false)
    spy.mockRestore()
    expect(localStorage.getItem(`${ADDON_DATA_OK_PREFIX}anki`)).toBe('{broken')
  })

  it('这一版判过「变了」、没确认:就按那次判定停 —— 字段记录读不出来、晚回来的一次旧探测(JSON 还是旧形状)都放不开', () => {
    judge('1.0.0', OLD)
    judge('1.1.0', NEW)
    expect(judge('1.1.0', NEW, { fieldsAt: () => 'unknown' }).paused).toBe(true)
    expect(judge('1.1.0', OLD).paused).toBe(true)
    expect(baseline()).toMatchObject({ allowed: '1.0.0', pending: { to: '1.1.0' } })
  })

  it('推基线时带上没比到的证据:枚举过的对象在新版本没再读,再换版照样不判它里面的键没了', () => {
    fields = { '1.0.0': { '$': 'object', '$.decks': 'object', '$.decks{}': 'keys', '$.decks.Spanish': 'object' } }
    judge('1.0.0', { decks: { Spanish: {} } })
    expect(judge('1.1.0', { decks: { Spanish: {} } })).toMatchObject({ paused: false, verdict: { kind: 'same' } })
    // 拓展在 1.1 没再读(fields['1.1.0'] 没有):1.2 里 Spanish 删了 → 不停
    expect(judge('1.2.0', { decks: { French: {} } })).toMatchObject({ paused: false })
    expect(baseline()).not.toHaveProperty('pending')
  })

  it('推基线时带上没比到的字段:这一版数组是空的(比不了元素),下一版元素类型变了照样判得出', () => {
    fields = { '1.0.0': { '$': 'object', '$.cards': 'array', '$.cards[]': 'object', '$.cards[].due': 'number' } }
    judge('1.0.0', { cards: [{ due: 1 }] })
    expect(judge('1.1.0', { cards: [] })).toMatchObject({ paused: false, verdict: { kind: 'same' } })
    expect(judge('1.2.0', { cards: [{ due: 'soon' }] })).toEqual({ paused: true, changed: [{ path: '$.cards[].due', was: 'number', now: 'string' }] })
  })

  it('退回以前去过的版本:那一版当年读的字段和现在的数据对不上的不算证据(新版迁走了数据、用户确认过,再退回、再换版不误停)', () => {
    judge('1.0.0', OLD) // 1.0 读过 settings.limit(fields['1.0.0'])
    judge('1.1.0', NEW)
    confirmAddonData('anki', BASE('1.1.0'), 2000)
    fields['1.1.0'] = { '$': 'object', '$.settings': 'object' } // 1.1 上读的时候 limit 已经没了
    expect(judge('1.1.0', NEW).paused).toBe(false)
    expect(judge('1.0.0', NEW)).toMatchObject({ paused: false, verdict: { kind: 'same' } }) // 退回 1.0:数据还是新格式
    expect(baseline()).toMatchObject({ allowed: '1.0.0', shape: { version: '1.0.0', drop: ['$.settings.limit'] } })
    expect(judge('1.2.0', NEW)).toMatchObject({ paused: false }) // 1.0 当年的 limit 不拿来比
  })

  it('这一版只看到 null 时不丢掉以前的类型:数字 → null(别的字段照常)→ 文字,照样判得出', () => {
    fields = { '1.0.0': { '$': 'object', '$.a': 'number', '$.b': 'string' } }
    judge('1.0.0', { a: 1, b: 'x' })
    expect(judge('1.1.0', { a: null, b: 'x' })).toMatchObject({ paused: false, verdict: { kind: 'same' } })
    expect(judge('1.2.0', { a: 'one', b: 'x' })).toEqual({ paused: true, changed: [{ path: '$.a', was: 'null|number', now: 'string' }] })
  })

  it('只读的窗口:判出变化也不写(谁写只主窗);换了原插件的旧基线不拿来比', () => {
    judge('1.0.0', OLD)
    const before = localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)
    expect(judge('1.1.0', NEW, { write: false }).paused).toBe(true)
    expect(localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)).toBe(before)
    expect(judgeAddonData({ addonId: 'anki', base: { id: 'other-base', version: '2.0.0' }, json: NEW, fieldsAt: () => FIELDS, write: true }).paused).toBe(false)
    expect(baseline()).toMatchObject({ base: 'other-base', allowed: '2.0.0' })
  })
})
