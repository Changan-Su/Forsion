// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  useRibbonStore, seedPinnedTop, ensurePinnedTopSeed, readIdList, pinFirst, pinnedAfterDrop, orderAfterUnpin, slotIndexAt, rankIds,
  PIN_TOP_DEFAULTS, folderMembersOfV2, syncPinnedTopFromDisk, recentRoom,
} from './ribbonRegistry'
import { ribbonCaps, ribbonSlots, cutZone, RIBBON_SEP_H, RIBBON_BREATH } from './ribbonLayout'

const PIN_KEY = 'forsion_tangu_ribbon_pinned_top'
const ORDER_KEY = 'forsion_tangu_ribbon_order'
const V2_KEY = 'forsion_tangu_ribbon_v2'
const DEFAULTS = ['tangu', 'amadeus', 'calendar', 'luoshu', 'forsion-penzor'].map((id) => 'space:' + id) // = homeSlot.tsx

const reset = (): void => {
  localStorage.clear()
  useRibbonStore.setState({ items: [], order: [], bottomOrder: [], folders: [], commandItems: [], commandIcons: {}, pinnedTop: [], pinReadFailed: false, defaultTopOrder: [] })
}

describe('readIdList:读失败 ≠ 不存在', () => {
  beforeEach(reset)
  it('不存在 = null;读到数组 = 数组;解析失败 / 不是字符串数组 = undefined', () => {
    expect(readIdList(PIN_KEY)).toBeNull()
    localStorage.setItem(PIN_KEY, '[]')
    expect(readIdList(PIN_KEY)).toEqual([])
    localStorage.setItem(PIN_KEY, '["space:a"]')
    expect(readIdList(PIN_KEY)).toEqual(['space:a'])
    localStorage.setItem(PIN_KEY, '{oops')
    expect(readIdList(PIN_KEY)).toBeUndefined()
    localStorage.setItem(PIN_KEY, '[1, "space:a"]')
    expect(readIdList(PIN_KEY)).toBeUndefined()
    localStorage.setItem(PIN_KEY, '""')
    expect(readIdList(PIN_KEY)).toBeUndefined()
  })
})

describe('seedPinnedTop:缺省置顶只播种一次', () => {
  const base = { defaults: DEFAULTS, folderMembers: [] as string[] }
  it('键不存在 + order 空 → 四个全置顶(装没装都算)', () => {
    expect(seedPinnedTop({ ...base, pinned: null, order: null })).toEqual([...PIN_TOP_DEFAULTS])
    expect(seedPinnedTop({ ...base, pinned: null, order: [] })).toEqual([...PIN_TOP_DEFAULTS])
    expect(PIN_TOP_DEFAULTS).toEqual(DEFAULTS.slice(0, 4))
  })
  it('order 非空 → 只置顶从第一格起连着排的那段,顺序一格不变', () => {
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:tangu', 'space:amadeus', 'space:inbox', 'space:calendar'] }))
      .toEqual(['space:tangu', 'space:amadeus'])
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:inbox', 'space:tangu'] })).toEqual([])
    // order 没列全:按 rankIds 同一规则并上 defaults 往下数
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:tangu'] })).toEqual([...PIN_TOP_DEFAULTS])
    // order 里排前面的没装(或插件还没到):一律当「占着一格的别的东西」,前缀到它为止
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:tangu', 'space:gone', 'space:amadeus'] })).toEqual(['space:tangu'])
    // 四个里没装的那个排在前缀里:照样置顶(装回来就进置顶组),不打断前缀
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:tangu', 'space:luoshu', 'space:amadeus', 'space:x'] }))
      .toEqual(['space:tangu', 'space:luoshu', 'space:amadeus'])
  })
  it('读失败(pinned 或 order)→ 不播种', () => {
    expect(seedPinnedTop({ ...base, pinned: undefined, order: [] })).toBeUndefined()
    expect(seedPinnedTop({ ...base, pinned: null, order: undefined })).toBeUndefined()
  })
  it('已存 [](用户全取消)→ 不再播种', () => {
    expect(seedPinnedTop({ ...base, pinned: [], order: [] })).toBeUndefined()
    expect(seedPinnedTop({ ...base, pinned: ['space:x'], order: [] })).toBeUndefined()
  })
  it('收纳夹成员不进结果、也不算格;order 非空而 defaults 还没注入 → 等', () => {
    expect(seedPinnedTop({ ...base, pinned: null, order: [], folderMembers: ['space:calendar'] }))
      .toEqual(['space:tangu', 'space:amadeus', 'space:luoshu'])
    expect(seedPinnedTop({ ...base, pinned: null, order: ['space:tangu', 'space:calendar', 'folder:f', 'space:amadeus'], folderMembers: ['space:calendar'] }))
      .toEqual(['space:tangu'])
    expect(seedPinnedTop({ pinned: null, order: ['space:tangu'], defaults: [], folderMembers: [] })).toBeUndefined()
  })
})

describe('ensurePinnedTopSeed:走真 store', () => {
  beforeEach(reset)
  const add = (id: string): void => useRibbonStore.getState().addRibbonIcon({ id, side: 'top' })
  const ALL = ['space:home', 'space:luoshu', 'space:bluebird', 'space:tangu', 'space:amadeus', 'space:calendar', 'space:inbox']
  const userOrder = ['space:tangu', 'space:amadeus', 'space:calendar', 'space:bluebird', 'space:luoshu', 'space:inbox']
  const run = (registerFirst: string[], registerLater: string[]): string[] => {
    reset()
    localStorage.setItem(ORDER_KEY, JSON.stringify(userOrder))
    useRibbonStore.setState({ order: userOrder, defaultTopOrder: DEFAULTS })
    for (const id of registerFirst) add(id)
    ensurePinnedTopSeed()
    for (const id of registerLater) add(id)
    ensurePinnedTopSeed() // 第二次:键已在,只收下不再种
    return JSON.parse(localStorage.getItem(PIN_KEY) || 'null')
  }
  it('先少后多(小洛书 / 插件 Space 晚注册)与一次到齐结果一样', () => {
    const once = run(ALL, [])
    expect(once).toEqual(['space:tangu', 'space:amadeus', 'space:calendar'])
    expect(run(['space:tangu'], ALL)).toEqual(once)
    expect(run([], ALL)).toEqual(once)
  })
  it('用户排第一的插件 Space 晚到:Tangu 不被误判成第一格', () => {
    const order = ['space:bluebird', 'space:tangu', 'space:amadeus']
    localStorage.setItem(ORDER_KEY, JSON.stringify(order))
    useRibbonStore.setState({ order, defaultTopOrder: DEFAULTS })
    add('space:tangu'); add('space:amadeus') // bluebird 还没注册
    ensurePinnedTopSeed()
    expect(JSON.parse(localStorage.getItem(PIN_KEY)!)).toEqual([])
  })
  it('播种后取消光(存 [])不再种;读失败不写回', () => {
    ensurePinnedTopSeed()
    expect(useRibbonStore.getState().pinnedTop).toEqual([...PIN_TOP_DEFAULTS])
    for (const id of PIN_TOP_DEFAULTS) useRibbonStore.getState().unpinTop(id)
    expect(localStorage.getItem(PIN_KEY)).toBe('[]')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBe('[]')

    reset()
    localStorage.setItem(PIN_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBe('{broken')
    expect(useRibbonStore.getState().pinnedTop).toEqual([])

    reset()
    localStorage.setItem(ORDER_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBeNull()

    reset()
    localStorage.setItem(V2_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBeNull()
  })
  it('收纳夹不能置顶、成员也不置顶;置顶的进了收纳夹就摘出置顶组', () => {
    useRibbonStore.setState({ folders: [{ id: 'folder:f', name: 'f', zone: 'top', items: ['space:x'] }] })
    useRibbonStore.getState().pinTop('folder:f')
    useRibbonStore.getState().pinTop('space:x')
    expect(useRibbonStore.getState().pinnedTop).toEqual([])
    useRibbonStore.getState().pinTop('space:y')
    useRibbonStore.getState().moveIntoFolder('folder:f', 'space:y')
    expect(useRibbonStore.getState().pinnedTop).toEqual([])
  })
  it('取消置顶排到非置顶组第一格', () => {
    useRibbonStore.setState({ order: ['space:a', 'space:b', 'space:c'], pinnedTop: ['space:a', 'space:b'] })
    useRibbonStore.getState().unpinTop('space:a')
    const s = useRibbonStore.getState()
    expect(s.pinnedTop).toEqual(['space:b'])
    expect(pinFirst(rankIds(['space:a', 'space:b', 'space:c'], s.order), s.pinnedTop).ids).toEqual(['space:b', 'space:a', 'space:c'])
  })
})

describe('pinFirst:置顶在前,⌘ 编号从第一个置顶起', () => {
  it('按 pinnedTop 的顺序排最前;没装的 / 收纳夹不算', () => {
    const r = pinFirst(['space:a', 'space:b', 'folder:f', 'space:c'], ['space:c', 'space:gone', 'folder:f', 'space:a'])
    expect(r).toEqual({ ids: ['space:c', 'space:a', 'space:b', 'folder:f'], pins: 2 })
    // runSlot(i) 跳 topE[i]、slotHint(at) 标 at = topE 下标:同一份顺序,⌘1 = 第一个置顶
    expect(r.ids.indexOf('space:c')).toBe(0)
  })
})

describe('拖过分隔线', () => {
  const pins = ['space:a', 'space:gone', 'space:b']
  it('落在置顶格 = 置顶 / 组内重排;落在线下 = 取消;收纳夹拒收', () => {
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'space:x', 'space:b')).toEqual(['space:a', 'space:gone', 'space:x', 'space:b'])
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'space:a', 'space:b')).toEqual(['space:gone', 'space:b', 'space:a'])
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'space:b', 'space:x')).toEqual(['space:a', 'space:gone'])
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'space:b', null)).toEqual(['space:a', 'space:gone'])
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'folder:f', 'space:a')).toBeNull()
    expect(pinnedAfterDrop(pins, ['space:a', 'space:b'], 'space:x', 'space:y')).toBe(pins)
  })
  it('置顶的拖到线下落在目标之下(和让位预览一致),不看它在 order 里的旧位置', () => {
    expect(orderAfterUnpin(['space:x', 'space:y', 'space:a'], 'space:a', 'space:x')).toEqual(['space:x', 'space:a', 'space:y'])
    expect(orderAfterUnpin(['space:a', 'space:x', 'space:y'], 'space:a', null)).toEqual(['space:x', 'space:y', 'space:a'])
  })
  it('slotIndexAt 认分隔线:过了两格中点才算线下,线高不吃槽', () => {
    const g = { top: 0, pitch: 36, grabDy: 0, sepAt: 2, sepPx: 9 }
    expect(slotIndexAt(36, 5, g)).toBe(1)
    expect(slotIndexAt(58, 5, g)).toBe(1) // 中点 = 1.5×36 + 4.5 = 58.5
    expect(slotIndexAt(59, 5, g)).toBe(2)
    expect(slotIndexAt(72 + 9, 5, g)).toBe(2)
    expect(slotIndexAt(108 + 9, 5, g)).toBe(3)
    expect(slotIndexAt(108, 5, { top: 0, pitch: 36, grabDy: 0 })).toBe(3) // 不带线照旧
  })
})

// model.js 的常数(T)与演示数据(DATA:上区 14 个,前 4 个置顶;命令区 8 个;最近使用 3 个)
const T = { slot: 36, padTop: 30, padBot: 8, head: 32, home: 36, foot: 44, slack: 48, sep: 9 }
const slotsAt = (H: number, sepH: number): number =>
  ribbonSlots(H - T.padTop - T.padBot - T.head - T.foot - T.home - 2 * T.slot - T.slack, T.slot, sepH)
const visible = (H: number, pins = 4, lenT = 14, lenB = 8, recent = 3): { t: number; b: number; cutT: ReturnType<typeof cutZone<string>> } => {
  const sepH = pins && lenT > pins ? RIBBON_SEP_H : 0
  const slots = slotsAt(H, sepH)
  const c = ribbonCaps({ slots, lenT, lenB, pins, recent })
  const top = Array.from({ length: lenT }, (_, i) => `t${i}`)
  const bot = Array.from({ length: lenB }, (_, i) => `b${i}`)
  const cutT = cutZone(top, c.capT, false, 0, c.limT, pins)
  return { t: cutT.shown.length, b: cutZone(bot, c.capB, true, 0, c.limB).shown.length, cutT }
}

describe('排布 C(上区 ≤9 含置顶、命令区 ≤7,起点 5 / 5,中间留 最近使用 + 2)', () => {
  it('slots 换算(已扣 9px 分隔线)', () => {
    expect([700, 820, 980, 1300].map((H) => slotsAt(H, RIBBON_SEP_H))).toEqual([11, 15, 19, 28])
  })
  it('700 / 820 / 980 / 1300 高 → 4/5、5/5、7/5、9/7', () => {
    expect([700, 820, 980, 1300].map((H) => { const v = visible(H); return `${v.t}/${v.b}` })).toEqual(['4/5', '5/5', '7/5', '9/7'])
  })
  it('980 高、最近使用设 5 个:扩展让位,中间空白仍是 2 格', () => {
    const slots = slotsAt(980, RIBBON_SEP_H)
    const c = ribbonCaps({ slots, lenT: 14, lenB: 8, pins: 4, recent: 5 })
    const recent = recentRoom(5, slots, c.capT, c.capB, false)
    expect(recent).toBe(5)
    expect(slots - c.capT - c.capB - recent).toBe(RIBBON_BREATH)
  })
  it('置顶不进 +N:+N 只收非置顶的尾巴;滚轮只平移非置顶那段', () => {
    const v = visible(700)
    expect(v.cutT.shown.slice(0, 4)).toEqual(['t0', 't1', 't2', 't3'])
    expect(v.cutT.fixed).toBe(4)
    const c = cutZone(Array.from({ length: 14 }, (_, i) => `t${i}`), 8, false, 3, 9, 4) // 露 7 = 4 置顶 + 3
    expect(c.shown).toEqual(['t0', 't1', 't2', 't3', 't7', 't8', 't9'])
    expect(c.max).toBe(7)
    expect(c.tail[0]).toBe('t4')
  })
  it('置顶 6 个、窗口很矮:放不下的置顶末尾进 +N,在浮层里排最前', () => {
    const v = visible(560, 6)
    expect(v.cutT.fixed).toBe(v.t)
    expect(v.t).toBeLessThan(6)
    expect(v.cutT.tail.slice(0, 6 - v.t)).toEqual(Array.from({ length: 6 - v.t }, (_, i) => `t${v.t + i}`))
    expect(v.cutT.tail[6 - v.t]).toBe('t6')
  })
  it('没有置顶时退回原来的切法', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(cutZone(list, 6, false, 1, 5)).toEqual({ shown: ['b', 'c', 'd', 'e', 'f'], tail: ['a', 'g'], start: 1, max: 2, fixed: 0 })
    expect(cutZone(list, 6, true, 0, 5)).toEqual({ shown: ['c', 'd', 'e', 'f', 'g'], tail: ['a', 'b'], start: 2, max: 2, fixed: 0 })
  })
})

describe('返修 1:置顶键读失败 → 这次运行里改置顶的入口一律不写盘', () => {
  beforeEach(reset)
  it('启动 / 播种时读失败置标记;pinTop / setPinnedTop / unpinTop / moveIntoFolder 都不写、不改内存', () => {
    localStorage.setItem(PIN_KEY, '{broken')
    ensurePinnedTopSeed()
    const st = useRibbonStore.getState
    expect(st().pinReadFailed).toBe(true)
    st().pinTop('space:a')
    st().setPinnedTop(['space:b'])
    expect(localStorage.getItem(PIN_KEY)).toBe('{broken')
    expect(st().pinnedTop).toEqual([])
    // 别的窗口改坏前内存里已有置顶:取消 / 收进夹都不做(收进夹会破「夹成员不置顶」)
    localStorage.setItem(ORDER_KEY, '["space:x"]')
    useRibbonStore.setState({ order: ['space:x'], pinnedTop: ['space:a'], folders: [{ id: 'folder:f', name: 'f', zone: 'top', items: [] }] })
    st().unpinTop('space:a')
    st().moveIntoFolder('folder:f', 'space:a')
    expect(st().pinnedTop).toEqual(['space:a'])
    expect(st().folders[0].items).toEqual([])
    expect(localStorage.getItem(PIN_KEY)).toBe('{broken')
    expect(localStorage.getItem(ORDER_KEY)).toBe('["space:x"]')
  })
  it('顺序键读失败、置顶正常:取消置顶只改置顶,不写 order', () => {
    localStorage.setItem(ORDER_KEY, '{broken')
    localStorage.setItem(PIN_KEY, '["space:a","space:b"]')
    useRibbonStore.setState({ order: [], pinnedTop: ['space:a', 'space:b'] })
    useRibbonStore.getState().unpinTop('space:a')
    expect(localStorage.getItem(PIN_KEY)).toBe('["space:b"]')
    expect(localStorage.getItem(ORDER_KEY)).toBe('{broken')
    expect(useRibbonStore.getState().order).toEqual([])
  })
})

describe('返修 2:别的窗口改了置顶键(storage 事件)', () => {
  beforeEach(reset)
  const fire = (): void => { window.dispatchEvent(new StorageEvent('storage', { key: PIN_KEY })) }
  it('合法数组 → 跟上并清标记;读失败 → 置标记、内存不动;键被删 → 不动', () => {
    useRibbonStore.setState({ pinnedTop: ['space:a'] })
    localStorage.setItem(PIN_KEY, '["space:b","space:c"]')
    fire()
    expect(useRibbonStore.getState().pinnedTop).toEqual(['space:b', 'space:c'])
    localStorage.setItem(PIN_KEY, '{broken')
    fire()
    expect(useRibbonStore.getState()).toMatchObject({ pinnedTop: ['space:b', 'space:c'], pinReadFailed: true })
    useRibbonStore.getState().setPinnedTop([])
    expect(localStorage.getItem(PIN_KEY)).toBe('{broken')
    localStorage.removeItem(PIN_KEY)
    syncPinnedTopFromDisk()
    expect(useRibbonStore.getState()).toMatchObject({ pinnedTop: ['space:b', 'space:c'], pinReadFailed: true })
    localStorage.setItem(PIN_KEY, '[]')
    fire()
    expect(useRibbonStore.getState()).toMatchObject({ pinnedTop: [], pinReadFailed: false })
  })
})

describe('返修 3:主位槽里那个不算格', () => {
  beforeEach(reset)
  const order = ['space:home', 'space:tangu', 'space:amadeus', 'space:inbox', 'space:calendar']
  it('seedPinnedTop 的 skip 跳过它、也不进结果', () => {
    expect(seedPinnedTop({ pinned: null, order, defaults: DEFAULTS, folderMembers: [], skip: ['space:home'] })).toEqual(['space:tangu', 'space:amadeus'])
    expect(seedPinnedTop({ pinned: null, order, defaults: DEFAULTS, folderMembers: [] })).toEqual([])
  })
  it('ensurePinnedTopSeed 从 items 里 side === home 的取 skip', () => {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order))
    useRibbonStore.setState({ order, defaultTopOrder: DEFAULTS })
    useRibbonStore.getState().addRibbonIcon({ id: 'space:home', side: 'home' })
    ensurePinnedTopSeed()
    expect(JSON.parse(localStorage.getItem(PIN_KEY)!)).toEqual(['space:tangu', 'space:amadeus'])
  })
})

describe('返修 4:收纳夹成员从刚读的 V2 原文取,结构不对 = 不播种', () => {
  beforeEach(reset)
  it('folderMembersOfV2:没有 = [];坏的 / 结构不对 = undefined', () => {
    expect(folderMembersOfV2(null)).toEqual([])
    expect(folderMembersOfV2('{"folders":[{"items":["space:a"]},{"items":[]}]}')).toEqual(['space:a'])
    expect(folderMembersOfV2('{"bottomOrder":[]}')).toBeUndefined()
    for (const raw of ['null', '{"folders":{}}', '[]', '{"folders":[null]}', '{"folders":[{"items":[1]}]}', '{"folders":[{}]}', '{oops']) {
      expect(folderMembersOfV2(raw), raw).toBeUndefined()
    }
  })
  it('V2 = null / {"folders":{}} → 不播种;合法 V2 里的成员不进结果(不看内存里的 folders)', () => {
    for (const raw of ['null', '{"folders":{}}']) {
      reset()
      localStorage.setItem(V2_KEY, raw)
      ensurePinnedTopSeed()
      expect(localStorage.getItem(PIN_KEY), raw).toBeNull()
    }
    reset()
    localStorage.setItem(V2_KEY, '{"folders":[{"id":"folder:f","items":["space:calendar"]}]}')
    ensurePinnedTopSeed()
    expect(JSON.parse(localStorage.getItem(PIN_KEY)!)).toEqual(['space:tangu', 'space:amadeus', 'space:luoshu'])
  })
})

describe('返修 5 / 7:上区 9 格硬顶含置顶;非置顶一格不露时不滚', () => {
  const ids = (n: number, p = 't'): string[] => Array.from({ length: n }, (_, i) => `${p}${i}`)
  it('slots=28、上区 14 个、置顶 10 个 → 露 9 个(全是置顶),多的置顶排 +N 最前', () => {
    const c = ribbonCaps({ slots: 28, lenT: 14, lenB: 0, pins: 10, recent: 0 })
    expect(c.limT).toBe(9)
    expect(c.capT).toBeLessThanOrEqual(10)
    const cut = cutZone(ids(14), c.capT, false, 0, c.limT, 10)
    expect(cut.shown).toEqual(ids(9))
    expect(cut.tail).toEqual(['t9', 't10', 't11', 't12', 't13'])
  })
  it('上区 10 个全置顶:按 capOf 语义(最多露 9 + 一格 +N)→ 露 9、+N 收 1', () => {
    const c = ribbonCaps({ slots: 28, lenT: 10, lenB: 0, pins: 10, recent: 0 })
    expect(c.capT).toBe(10)
    const cut = cutZone(ids(10), c.capT, false, 0, c.limT, 10)
    expect(cut.shown).toEqual(ids(9))
    expect(cut.tail).toEqual(['t9'])
  })
  it('cutZone 溢出分支保证露出 ≤ limit(cap 比 limit + 1 大时也一样)', () => {
    const cut = cutZone(ids(14), 13, false, 0, 9, 2)
    expect(cut.shown.length).toBe(9)
    expect([...cut.shown, ...cut.tail].sort()).toEqual(ids(14).sort())
  })
  it('非置顶可露格数 m = 0:start = max = 0,尾巴完整且按原序(两个方向、带偏移都一样)', () => {
    for (const fromFront of [false, true]) {
      const cut = cutZone(ids(8), 5, fromFront, 3, 9, 4)
      expect(cut).toEqual({ shown: ids(4), tail: ['t4', 't5', 't6', 't7'], start: 0, max: 0, fixed: 4 })
    }
  })
})
