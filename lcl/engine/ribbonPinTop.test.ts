// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  useRibbonStore, seedPinnedTop, ensurePinnedTopSeed, readIdList, pinFirst, pinnedAfterDrop, orderAfterUnpin, slotIndexAt, rankIds,
  PIN_TOP_DEFAULTS, folderMembersOfV2, syncPinnedTopFromDisk, recentRoom,
} from './ribbonRegistry'
import { ribbonCaps, ribbonSlots, cutZone, RIBBON_BREATH } from './ribbonLayout'

const PIN_KEY = 'forsion_tangu_ribbon_pinned_top'
const SNAPSHOT_KEY = 'forsion_tangu_ribbon_v3'
const snapshot = () => JSON.parse(localStorage.getItem(SNAPSHOT_KEY)!)
const ORDER_KEY = 'forsion_tangu_ribbon_order'
const V2_KEY = 'forsion_tangu_ribbon_v2'
const DEFAULTS = ['tangu', 'amadeus', 'calendar', 'luoshu', 'forsion-penzor'].map((id) => 'space:' + id) // = homeSlot.tsx

const reset = (): void => {
  localStorage.clear()
  useRibbonStore.setState({ items: [], order: [], bottomOrder: [], folders: [], commandItems: [], commandIcons: {}, pinnedTop: [], pinReadFailed: false, migrationPending: false, defaultTopOrder: [] })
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

describe('seedPinnedTop:默认四项强制排在最前', () => {
  it('全新、旧部分置顶、旧自定义置顶都按相同顺序,额外置顶保留', () => {
    expect(PIN_TOP_DEFAULTS).toEqual(DEFAULTS.slice(0, 4))
    expect(seedPinnedTop([])).toEqual([...PIN_TOP_DEFAULTS])
    expect(seedPinnedTop(['space:tangu', 'space:amadeus'])).toEqual([...PIN_TOP_DEFAULTS])
    expect(seedPinnedTop(['space:x', 'space:luoshu', 'space:y', 'space:tangu'])).toEqual([...PIN_TOP_DEFAULTS, 'space:x', 'space:y'])
  })
})

describe('ensurePinnedTopSeed:升级迁移走真 store', () => {
  beforeEach(reset)
  const add = (id: string): void => useRibbonStore.getState().addRibbonIcon({ id, side: 'top' })
  const userOrder = ['space:inbox', 'space:tangu', 'space:amadeus', 'space:bluebird', 'space:luoshu', 'space:calendar']
  it.each([{ pinned: null }, { pinned: [] }, { pinned: ['space:tangu', 'space:amadeus'] }, { pinned: ['space:x', 'space:calendar'] }])('旧存档置顶 $pinned 都迁移,不改普通排序', ({ pinned }) => {
    localStorage.setItem(ORDER_KEY, JSON.stringify(userOrder))
    useRibbonStore.setState({ order: userOrder })
    if (pinned !== null) localStorage.setItem(PIN_KEY, JSON.stringify(pinned))
    add('space:tangu') // 日历、小洛书晚注册
    ensurePinnedTopSeed()
    for (const id of userOrder) add(id)
    ensurePinnedTopSeed()
    const expected = [...PIN_TOP_DEFAULTS, ...(pinned?.includes('space:x') ? ['space:x'] : [])]
    expect(snapshot().pinnedTop).toEqual(expected)
    expect(useRibbonStore.getState().pinnedTop).toEqual(expected)
    expect(snapshot().seeded).toBe(true)
    expect(snapshot().order).toEqual(userOrder)
    expect(localStorage.getItem(ORDER_KEY)).toBe(JSON.stringify(userOrder))
    expect(pinFirst(rankIds(userOrder, userOrder), expected).ids.slice(0, 4)).toEqual(PIN_TOP_DEFAULTS)
  })
  it('迁移后用户取消全部置顶,再次启动尊重用户修改', () => {
    ensurePinnedTopSeed()
    for (const id of PIN_TOP_DEFAULTS) useRibbonStore.getState().unpinTop(id)
    expect(snapshot().pinnedTop).toEqual([])
    ensurePinnedTopSeed()
    expect(snapshot().pinnedTop).toEqual([])
    expect(useRibbonStore.getState().pinnedTop).toEqual([])
  })
  it('置顶或收纳夹存档损坏时不写回,修复后可以再迁移', () => {
    localStorage.setItem(PIN_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBe('{broken')
    expect(snapshot()).toBeNull()
    expect(useRibbonStore.getState().pinReadFailed).toBe(true)
    localStorage.setItem(PIN_KEY, '[]')
    localStorage.setItem(V2_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(PIN_KEY)).toBe('[]')
    expect(localStorage.getItem(V2_KEY)).toBe('{broken')
    expect(snapshot()).toBeNull()
    localStorage.removeItem(V2_KEY)
    ensurePinnedTopSeed()
    expect(useRibbonStore.getState().pinnedTop).toEqual(PIN_TOP_DEFAULTS)
    expect(useRibbonStore.getState().pinReadFailed).toBe(false)
  })
  it('顺序存档损坏也能置顶,顺序原文不写回', () => {
    localStorage.setItem(ORDER_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(localStorage.getItem(ORDER_KEY)).toBe('{broken')
    expect(snapshot().pinnedTop).toEqual(PIN_TOP_DEFAULTS)
  })
  it('从收纳夹移出默认四项,保留其余成员与存档字段', () => {
    const v2 = { folders: [{ id: 'folder:f', name: 'Work', zone: 'top', items: ['space:calendar', 'space:x', 'space:luoshu', 'space:y'] }], commandItems: ['a'], bottomOrder: ['cmd:a'], extra: 'keep' }
    localStorage.setItem(V2_KEY, JSON.stringify(v2))
    ensurePinnedTopSeed()
    expect(snapshot().pinnedTop).toEqual(PIN_TOP_DEFAULTS)
    expect(snapshot()).toMatchObject({ ...v2, folders: [{ ...v2.folders[0], items: ['space:x', 'space:y'] }] })
    expect(useRibbonStore.getState().folders[0].items).toEqual(['space:x', 'space:y'])
  })
  it('快照写失败保留旧档与内存,恢复后重试,用户之后的修改跨重启保留', () => {
    const old = JSON.stringify({ folders: [{ id: 'folder:f', items: ['space:calendar', 'space:x'] }] })
    localStorage.setItem(V2_KEY, old)
    localStorage.setItem(PIN_KEY, '["space:tangu"]')
    const failed = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('storage full') })
    try {
      ensurePinnedTopSeed()
      window.dispatchEvent(new StorageEvent('storage', { key: V2_KEY }))
      expect(useRibbonStore.getState().pinReadFailed).toBe(true)
    } finally { failed.mockRestore() }
    expect(snapshot()).toBeNull()
    expect(localStorage.getItem(V2_KEY)).toBe(old)
    expect(localStorage.getItem(PIN_KEY)).toBe('["space:tangu"]')
    expect(useRibbonStore.getState().pinReadFailed).toBe(true)
    ensurePinnedTopSeed()
    expect(snapshot()).toMatchObject({ seeded: true, pinnedTop: PIN_TOP_DEFAULTS, folders: [{ items: ['space:x'] }] })
    useRibbonStore.getState().moveIntoFolder('folder:f', 'space:calendar')
    useRibbonStore.setState({ folders: [], pinnedTop: [] })
    ensurePinnedTopSeed()
    expect(useRibbonStore.getState().folders[0].items).toEqual(['space:x', 'space:calendar'])
    expect(useRibbonStore.getState().pinnedTop).not.toContain('space:calendar')
  })
  it('旧窗口收到通知前不能覆盖已提交的置顶与收纳夹', () => {
    const stale = { id: 'folder:f', name: 'Work', zone: 'top' as const, items: ['space:calendar', 'space:x'] }
    localStorage.setItem(V2_KEY, JSON.stringify({ folders: [stale], commandItems: ['current'] }))
    ensurePinnedTopSeed()
    const committed = snapshot()
    useRibbonStore.setState({ folders: [stale], pinnedTop: ['space:tangu'], commandItems: ['stale'] })
    useRibbonStore.getState().setFolderItems(stale.id, stale.items)
    expect(useRibbonStore.getState().folders[0].items).toEqual(['space:x'])
    useRibbonStore.setState({ pinnedTop: ['space:tangu'] })
    useRibbonStore.getState().setPinnedTop(['space:tangu', 'space:y'])
    expect(snapshot()).toEqual(committed)
    useRibbonStore.getState().unpinTop('space:calendar')
    useRibbonStore.setState({ folders: [stale] })
    useRibbonStore.getState().setFolderItems(stale.id, stale.items)
    expect(snapshot().folders[0].items).toEqual(['space:x'])
  })
  it('新快照损坏时不能退回旧档覆盖它', () => {
    localStorage.setItem(PIN_KEY, '[]')
    localStorage.setItem(SNAPSHOT_KEY, '{broken')
    ensurePinnedTopSeed()
    useRibbonStore.getState().setPinnedTop([])
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBe('{broken')
    expect(useRibbonStore.getState().pinReadFailed).toBe(true)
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

// 测试的固定件高度及槽距;上区 14 个,前 4 个置顶,命令区 8 个,最近使用 3 个。
const T = { slot: 36, padTop: 30, padBot: 8, head: 32, home: 36, foot: 44, slack: 48 }
const slotsAt = (H: number): number =>
  ribbonSlots(H - T.padTop - T.padBot - T.head - T.foot - T.home - 2 * T.slot - T.slack, T.slot)
const visible = (H: number, pins = 4, lenT = 14, lenB = 8, recent = 3): { t: number; b: number; cutT: ReturnType<typeof cutZone<string>> } => {
  const slots = slotsAt(H)
  const c = ribbonCaps({ slots, lenT, lenB, pins, recent })
  const top = Array.from({ length: lenT }, (_, i) => `t${i}`)
  const bot = Array.from({ length: lenB }, (_, i) => `b${i}`)
  const cutT = cutZone(top, c.capT, false, 0, c.limT, pins)
  return { t: cutT.shown.length, b: cutZone(bot, c.capB, true, 0, c.limB).shown.length, cutT }
}

describe('两区排布(上区 ≤9 含置顶、命令区 ≤7,起点 5 / 5,中间留 最近使用 + 2)', () => {
  it('slots 换算', () => {
    expect([700, 820, 980, 1300].map((H) => slotsAt(H))).toEqual([11, 15, 19, 28])
  })
  it('700 / 820 / 980 / 1300 高 → 4/5、5/5、7/5、9/7', () => {
    expect([700, 820, 980, 1300].map((H) => { const v = visible(H); return `${v.t}/${v.b}` })).toEqual(['4/5', '5/5', '7/5', '9/7'])
  })
  it('980 高、最近使用设 5 个:扩展让位,中间空白仍是 2 格', () => {
    const slots = slotsAt(980)
    const c = ribbonCaps({ slots, lenT: 14, lenB: 8, pins: 4, recent: 5 })
    const recent = recentRoom(5, slots, c.capT, c.capB, false)
    expect(recent).toBe(5)
    expect(slots - c.capT - c.capB - recent).toBe(RIBBON_BREATH)
  })
  it('置顶排在初始窗口最前,滚轮移动整列,滚出窗口的置顶进入 +N', () => {
    const v = visible(700)
    expect(v.cutT.shown.slice(0, 4)).toEqual(['t0', 't1', 't2', 't3'])
    expect(v.cutT.visiblePins).toBe(4)
    const c = cutZone(Array.from({ length: 14 }, (_, i) => `t${i}`), 8, false, 3, 9, 4)
    expect(c.shown).toEqual(['t3', 't4', 't5', 't6', 't7', 't8', 't9'])
    expect(c.max).toBe(7)
    expect(c.tail).toEqual(['t0', 't1', 't2', 't10', 't11', 't12', 't13'])
    expect(c.visiblePins).toBe(1)
  })
  it('置顶多、窗口矮:即使首屏全置顶,仍可继续滚动', () => {
    const v = visible(560, 6)
    expect(v.cutT.visiblePins).toBe(v.t)
    expect(v.t).toBeLessThan(6)
    expect(v.cutT.tail.slice(0, 6 - v.t)).toEqual(Array.from({ length: 6 - v.t }, (_, i) => `t${v.t + i}`))
    expect(v.cutT.max).toBe(14 - v.t)
  })
  it('没有置顶时退回原来的切法', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    expect(cutZone(list, 6, false, 1, 5)).toEqual({ shown: ['b', 'c', 'd', 'e', 'f'], tail: ['a', 'g'], start: 1, max: 2, visiblePins: 0 })
    expect(cutZone(list, 6, true, 0, 5)).toEqual({ shown: ['c', 'd', 'e', 'f', 'g'], tail: ['a', 'b'], start: 2, max: 2, visiblePins: 0 })
  })
})

describe('置顶键读失败 → 同步有效配置或迁移成功前暂停写入', () => {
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
    expect(snapshot().pinnedTop).toEqual(['space:b'])
    expect(localStorage.getItem(ORDER_KEY)).toBe('{broken')
    expect(useRibbonStore.getState().order).toEqual([])
  })
})

describe('别的窗口改了置顶键(storage 事件)', () => {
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

describe('主位槽', () => {
  beforeEach(reset)
  it('默认 Space 在主位时仍保留置顶顺序,换出主位即可进入置顶组', () => {
    useRibbonStore.getState().addRibbonIcon({ id: 'space:tangu', side: 'home' })
    ensurePinnedTopSeed()
    expect(snapshot().pinnedTop).toEqual(PIN_TOP_DEFAULTS)
  })
})

describe('收纳夹成员从刚读的 V2 原文取,结构不对 = 不播种', () => {
  beforeEach(reset)
  it('folderMembersOfV2:没有 = [];坏的 / 结构不对 = undefined', () => {
    expect(folderMembersOfV2(null)).toEqual([])
    expect(folderMembersOfV2('{"folders":[{"items":["space:a"]},{"items":[]}]}')).toEqual(['space:a'])
    expect(folderMembersOfV2('{"bottomOrder":[]}')).toBeUndefined()
    for (const raw of ['null', '{"folders":{}}', '[]', '{"folders":[null]}', '{"folders":[{"items":[1]}]}', '{"folders":[{}]}', '{oops']) {
      expect(folderMembersOfV2(raw), raw).toBeUndefined()
    }
  })
  it('V2 = null / {"folders":{}} → 不播种;合法 V2 里的默认 Space 移出收纳夹', () => {
    for (const raw of ['null', '{"folders":{}}']) {
      reset()
      localStorage.setItem(V2_KEY, raw)
      ensurePinnedTopSeed()
      expect(localStorage.getItem(PIN_KEY), raw).toBeNull()
    }
    reset()
    localStorage.setItem(V2_KEY, '{"folders":[{"id":"folder:f","items":["space:calendar"]}]}')
    ensurePinnedTopSeed()
    expect(snapshot().pinnedTop).toEqual(PIN_TOP_DEFAULTS)
  })
})

describe('上区 9 格硬顶含置顶;首屏全置顶也能滚', () => {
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
  it('首屏四格全置顶,向后滑三格后只剩一个置顶', () => {
    expect(cutZone(ids(8), 5, false, 3, 9, 4)).toEqual({ shown: ['t3', 't4', 't5', 't6'], tail: ['t0', 't1', 't2', 't7'], start: 3, max: 4, visiblePins: 1 })
    expect(cutZone(ids(8), 5, false, 4, 9, 4).visiblePins).toBe(0)
    expect(cutZone(ids(8), 1, false, 3, 9, 4)).toEqual({ shown: [], tail: ids(8), start: 0, max: 0, visiblePins: 0 })
  })
})

describe('迁移提交的一致性', () => {
  const folder = { id: 'folder:f', name: 'Work', zone: 'top' as const, items: ['space:calendar', 'space:x'] }
  const legacy = JSON.stringify({ folders: [folder] })
  const state = useRibbonStore.getState
  beforeEach(() => { reset(); localStorage.setItem(V2_KEY, legacy) })
  it.each([{ zone: 'invalid' }, { name: 3 }])('坏的收纳夹字段不被无关编辑覆盖 %j', (bad) => {
    ensurePinnedTopSeed()
    const raw = JSON.stringify({ ...snapshot(), folders: [{ ...folder, ...bad }] })
    localStorage.setItem(SNAPSHOT_KEY, raw)
    state().setCommandIcon('a', 'star')
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBe(raw)
    expect(state().pinReadFailed).toBe(true)
  })
  it.each([true, false])('夹内拖动保留另一窗口刚加入的成员,松手前已同步 %s', (synced) => {
    ensurePinnedTopSeed()
    state().moveIntoFolder(folder.id, 'b')
    const start = state().folders[0]
    const updated = { ...start, items: [...start.items, 'c'] }
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot(), folders: [updated] }))
    if (synced) window.dispatchEvent(new StorageEvent('storage', { key: SNAPSHOT_KEY }))
    state().reorderFolderItem(start.id, 'b', 0)
    expect(snapshot().folders[0].items).toEqual(['b', 'space:x', 'c'])
    expect(state().folders[0].items).toEqual(['b', 'space:x', 'c'])
  })
  it('松手前另一窗口已移出被拖项,夹内重排不会将它加回', () => {
    ensurePinnedTopSeed()
    const start = state().folders[0]
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot(), folders: [{ ...start, items: ['c'] }] }))
    state().reorderFolderItem(start.id, 'space:x', 0)
    expect(snapshot().folders[0].items).toEqual(['c'])
    expect(state().folders[0].items).toEqual(['c'])
  })
  it('迁移申请写锁失败后收到旧档事件仍须先完成迁移', async () => {
    const locks = vi.spyOn(navigator, 'locks', 'get').mockReturnValue({ request: () => Promise.reject(Error('denied')) } as unknown as LockManager)
    try {
      await ensurePinnedTopSeed()
      expect(state()).toMatchObject({ migrationPending: true, pinReadFailed: true })
    } finally { locks.mockRestore() }
    localStorage.setItem(PIN_KEY, '["space:tangu"]')
    window.dispatchEvent(new StorageEvent('storage', { key: PIN_KEY }))
    expect(snapshot()).toMatchObject({ seeded: true, pinnedTop: PIN_TOP_DEFAULTS })
    expect(state()).toMatchObject({ migrationPending: false, pinReadFailed: false })
  })
  it('出夹排队时后续上区排序也必须等待同一把锁', async () => {
    ensurePinnedTopSeed()
    const queue: (() => Promise<void>)[] = []
    const { locks } = fakeLocks([], queue)
    try {
      state().moveOutOfFolder('space:x', ['space:x', 'space:y'])
      state().setZoneOrder('top', ['space:y', 'space:x'], 'space:y')
      expect(queue).toHaveLength(2)
      expect(localStorage.getItem(ORDER_KEY)).toBeNull()
      for (const run of queue) await run()
      expect(snapshot().order).toEqual(['space:y', 'space:x'])
    } finally { locks.mockRestore() }
  })
  it('只在首次恢复旧排序时采用它,迟到写入不生效', () => {
    localStorage.setItem(ORDER_KEY, '{broken')
    ensurePinnedTopSeed()
    expect(snapshot().orderPending).toBe(true)
    localStorage.setItem(ORDER_KEY, '["b","a"]')
    window.dispatchEvent(new StorageEvent('storage', { key: ORDER_KEY }))
    expect(snapshot().order).toEqual(['b', 'a'])
    expect(snapshot().orderPending).toBeUndefined()
    localStorage.setItem(ORDER_KEY, '["stale"]')
    window.dispatchEvent(new StorageEvent('storage', { key: ORDER_KEY }))
    state().pinTop('another')
    expect(snapshot().order).toEqual(['b', 'a'])
  })
  it('首次写置顶保留当前已装载的普通排序', () => {
    localStorage.clear()
    useRibbonStore.setState({ order: ['b', 'a'] })
    state().setPinnedTop(['b'])
    expect(snapshot().order).toEqual(['b', 'a'])
    state().setPinnedTop(['a', 'b'])
    expect(state().order).toEqual(['b', 'a'])
  })
  it('旧档没有自定义排序时,迟到的旧顺序不能重新接管', () => {
    ensurePinnedTopSeed()
    localStorage.setItem(ORDER_KEY, '["stale"]')
    window.dispatchEvent(new StorageEvent('storage', { key: ORDER_KEY }))
    state().pinTop('another')
    expect(snapshot().order).toEqual([])
    expect(state().order).toEqual([])
  })
  it('过期的菜单落点不能把其他夹成员写回普通排序', () => {
    ensurePinnedTopSeed()
    state().moveIntoFolder(folder.id, 'other', [folder.id])
    state().moveOutOfFolder('space:x', [folder.id, 'other', 'space:x'])
    expect(snapshot().order).toEqual([folder.id, 'space:x'])
    state().removeFolder(folder.id)
    expect(snapshot().order).toEqual(['other', 'space:x'])
  })
  it.each([true, false])('目录删除后写入中断,再次启动按目录存在性 %s 恢复', async (present) => {
    ensurePinnedTopSeed()
    const before = snapshot()
    const write = localStorage.setItem.bind(localStorage)
    let count = 0
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (++count > 1) throw Error('quota')
      write(key, value)
    })
    try {
      const result = state().deleteWithRibbonCleanup('space:x', 'x', async () => { if (present) throw Error('delete failed') })
      if (present) await expect(result).rejects.toThrow('delete failed')
      else expect(await result).toBe(true)
    } finally { spy.mockRestore() }
    expect(state().folders[0].items).toEqual(before.folders[0].items)
    expect(snapshot()).toMatchObject({ ...before, ribbonWriteSeq: before.ribbonWriteSeq + 1, pendingDelete: { id: 'space:x', slug: 'x' } })
    await ensurePinnedTopSeed(async () => { throw Error('unreadable') })
    expect(snapshot().pendingDelete).toBeDefined()
    await ensurePinnedTopSeed(async () => present)
    expect(snapshot().pendingDelete).toBeUndefined()
    expect(snapshot().folders[0].items).toEqual(present ? ['space:x'] : [])
  })
  it('另一窗口先改普通排序,入夹和出夹只移动目标项', () => {
    localStorage.setItem(ORDER_KEY, '["a","b","folder:f"]')
    ensurePinnedTopSeed()
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot(), order: ['b', 'a', folder.id] }))
    state().moveOutOfFolder('space:x', ['a', 'b', folder.id, 'space:x'])
    expect(snapshot().order).toEqual(['b', 'a', folder.id, 'space:x'])
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ ...snapshot(), order: ['a', 'b', folder.id, 'space:x'] }))
    state().moveIntoFolder(folder.id, 'space:x', ['b', 'a', folder.id])
    expect(snapshot().order).toEqual(['a', 'b', folder.id])
    expect(snapshot().folders[0].items).toEqual(['space:x'])
  })
  it('普通排序只写快照,失败时界面和重新启动后的顺序一致', () => {
    localStorage.setItem(ORDER_KEY, '["a","b"]')
    ensurePinnedTopSeed()
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('full') })
    try { state().setZoneOrder('top', ['b', 'a']) } finally { spy.mockRestore() }
    expect(state().order).toEqual(['a', 'b'])
    expect(snapshot().order).toEqual(['a', 'b'])
    state().setZoneOrder('top', ['b', 'a'])
    localStorage.setItem(ORDER_KEY, '["stale"]')
    ensurePinnedTopSeed()
    expect(state().order).toEqual(['b', 'a'])
  })
  it('出夹提交失败时上区顺序和成员都不变', () => {
    ensurePinnedTopSeed()
    const original = snapshot()
    const write = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === SNAPSHOT_KEY) throw Error('quota')
      write(key, value)
    })
    try { state().moveOutOfFolder('space:x', ['space:x']) } finally { spy.mockRestore() }
    expect(snapshot()).toEqual(original)
    expect(localStorage.getItem(ORDER_KEY)).toBeNull()
    expect(state().order).toEqual([])
    expect(state().folders[0].items).toEqual(['space:x'])
  })
  it('迟到的旧夹关系不会在取消置顶后复活', () => {
    ensurePinnedTopSeed()
    localStorage.setItem(V2_KEY, legacy)
    window.dispatchEvent(new StorageEvent('storage', { key: V2_KEY }))
    state().unpinTop('space:calendar')
    ensurePinnedTopSeed()
    expect(state().folders[0].items).toEqual(['space:x'])
  })
  it('独立完成标记不可写也不会覆盖用户的新调整', () => {
    const write = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'forsion_tangu_ribbon_pin_defaults_v2') throw Error('quota')
      write(key, value)
    })
    try { ensurePinnedTopSeed() } finally { spy.mockRestore() }
    state().moveIntoFolder(folder.id, 'space:calendar')
    ensurePinnedTopSeed()
    expect(state().pinnedTop).not.toContain('space:calendar')
    expect(state().folders[0].items).toEqual(['space:x', 'space:calendar'])
  })
  it('读失败时不能把置顶项重新塞进夹里', () => {
    ensurePinnedTopSeed()
    localStorage.setItem(SNAPSHOT_KEY, '{broken')
    state().setFolderItems(folder.id, folder.items)
    expect(state().folders[0].items).toEqual(['space:x'])
  })
})

const receipt = (seq: number): string => SNAPSHOT_KEY + ':written:' + seq
function fakeLocks(sequences: number[], queue?: (() => Promise<void>)[], denied?: string) {
  const held = new Set(sequences.map(receipt))
  const query = vi.fn(async () => ({ held: [...held].map(name => ({ name })) }))
  const locks = vi.spyOn(navigator, 'locks', 'get').mockReturnValue({
    query,
    request: async (key: string, run: () => Promise<void>, reserve?: (lock: object | null) => Promise<void>) => {
      if (!reserve) {
        expect(key).toBe(SNAPSHOT_KEY)
        if (queue) { queue.push(run); return }
        return run()
      }
      if (held.has(key) || denied === key) return reserve(null)
      held.add(key)
      try { await reserve({ name: key }) } finally { held.delete(key) }
    },
  } as unknown as LockManager)
  return { held, locks, query }
}

describe('Ribbon 窗口间交接', () => {
  beforeEach(() => { reset(); vi.useFakeTimers() })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
  const save = (seq: number, pins: string[]) => localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({
    seeded: true, folders: [], pinnedTop: pins, ribbonWriteSeq: seq, extra: 'kept',
  }))
  const pin = (id: string) => useRibbonStore.getState().pinTop(id)
  it('A、B 两个窗口已提交,C 先获得锁后收到快照,只从最后的真值追加', async () => {
    save(1, ['a'])
    const { held } = fakeLocks([3, 2])
    const next = pin('d')
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshot().pinnedTop).toEqual(['a'])
    save(2, ['a', 'b'])
    window.dispatchEvent(new StorageEvent('storage', { key: SNAPSHOT_KEY, newValue: '{"ribbonWriteSeq":3}' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshot().pinnedTop).toEqual(['a', 'b'])
    save(3, ['a', 'b', 'c'])
    window.dispatchEvent(new StorageEvent('storage', { key: SNAPSHOT_KEY }))
    await next
    expect(snapshot()).toMatchObject({ pinnedTop: ['a', 'b', 'c', 'd'], ribbonWriteSeq: 4, extra: 'kept' })
    expect(held.has(receipt(4))).toBe(true)
    await vi.advanceTimersByTimeAsync(5100)
    expect(held.has(receipt(4))).toBe(false)
  })
  it('断窗后已知落后的请求仍超时退出,清空或还原后可重试', async () => {
    save(1, ['a'])
    const { held } = fakeLocks([2])
    const next = pin('b')
    await vi.advanceTimersByTimeAsync(0)
    held.clear()
    await vi.advanceTimersByTimeAsync(2500)
    await next
    expect(snapshot().pinnedTop).toEqual(['a'])
    expect(useRibbonStore.getState().pinReadFailed).toBe(false)
    const retry = pin('c')
    await vi.advanceTimersByTimeAsync(2500)
    await retry
    expect(snapshot().pinnedTop).toEqual(['a'])
    localStorage.clear()
    await pin('c')
    expect(snapshot().pinnedTop).toEqual(['c'])
  })
  it('部分更新不等于全部到达,明确还原更早版本后才从还原内容继续', async () => {
    save(2, ['a', 'b'])
    const { held } = fakeLocks([4])
    const waiting = pin('e')
    await vi.advanceTimersByTimeAsync(2500)
    await waiting
    held.clear()
    save(3, ['a', 'b', 'c'])
    const retry = pin('e')
    await vi.advanceTimersByTimeAsync(2500)
    await retry
    expect(snapshot().pinnedTop).toEqual(['a', 'b', 'c'])
    save(1, ['restored'])
    await pin('e')
    expect(snapshot().pinnedTop).toEqual(['restored', 'e'])
  })
  it.each([null, -1, 1.5, '3'])('不能写回序号损坏的快照 %j', async (ribbonWriteSeq) => {
    fakeLocks([])
    const bad = JSON.stringify({ seeded: true, pinnedTop: ['a'], folders: [], ribbonWriteSeq })
    localStorage.setItem(SNAPSHOT_KEY, bad)
    await pin('b')
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBe(bad)
    expect(useRibbonStore.getState().pinReadFailed).toBe(true)
  })
  it('从旧档迁移一次,空操作和写失败不发布新的序号', async () => {
    const { held } = fakeLocks([])
    localStorage.setItem(PIN_KEY, '["space:custom"]')
    await ensurePinnedTopSeed()
    expect(snapshot()).toMatchObject({ ribbonWriteSeq: 1, pinnedTop: [...PIN_TOP_DEFAULTS, 'space:custom'] })
    await ensurePinnedTopSeed()
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('quota') })
    await pin('b')
    expect(snapshot().ribbonWriteSeq).toBe(1)
    expect([...held]).toEqual([receipt(1)])
  })
  it('删除前读档失败或等待超时,沿用保存失败的返回值', async () => {
    const { query } = fakeLocks([2])
    const remove = vi.fn(async () => {})
    const run = () => useRibbonStore.getState().deleteWithRibbonCleanup('space:x', 'x', remove)
    save(1, ['space:x'])
    const waiting = run()
    await vi.advanceTimersByTimeAsync(2500)
    await expect(waiting).resolves.toBe(false)
    expect(snapshot().ribbonWriteSeq).toBe(1)
    query.mockRejectedValueOnce(new Error('denied'))
    await expect(run()).resolves.toBe(false)
    localStorage.setItem(SNAPSHOT_KEY, '{broken')
    await expect(run()).resolves.toBe(false)
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBe('{broken')
    expect(remove).not.toHaveBeenCalled()
  })
  it('删除需要两个序号,不足时不写意图、不删目录', async () => {
    fakeLocks([])
    save(Number.MAX_SAFE_INTEGER - 1, ['space:x'])
    const remove = vi.fn(async () => {})
    await expect(useRibbonStore.getState().deleteWithRibbonCleanup('space:x', 'x', remove)).resolves.toBe(false)
    expect(remove).not.toHaveBeenCalled()
    expect(snapshot().pendingDelete).toBeUndefined()
  })
  it('第二个序号未获准,释放第一个且不写意图、不删目录', async () => {
    const { held } = fakeLocks([], undefined, receipt(3))
    save(1, ['space:x'])
    const before = snapshot()
    const remove = vi.fn(async () => {})
    await expect(useRibbonStore.getState().deleteWithRibbonCleanup('space:x', 'x', remove)).resolves.toBe(false)
    expect(remove).not.toHaveBeenCalled()
    expect(snapshot()).toEqual(before)
    expect(held.size).toBe(0)
  })
  it('目录已删除但结果落盘失败,只留下意图及其对应序号', async () => {
    const { held } = fakeLocks([])
    save(1, ['space:x'])
    await useRibbonStore.getState().deleteWithRibbonCleanup('space:x', 'x', async () => {
      vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('quota') })
    })
    expect(snapshot()).toMatchObject({ ribbonWriteSeq: 2, pendingDelete: { id: 'space:x', slug: 'x' } })
    expect([...held]).toEqual([receipt(2)])
  })
  it('删除抛错也发布回滚版本,临时意图不占用交接标记', async () => {
    const { held } = fakeLocks([])
    save(1, ['space:x'])
    const run = useRibbonStore.getState().deleteWithRibbonCleanup('space:x', 'x', async () => { throw Error('denied') })
    await expect(run).rejects.toThrow('denied')
    expect(snapshot()).toMatchObject({ pinnedTop: ['space:x'], ribbonWriteSeq: 3 })
    expect(snapshot().pendingDelete).toBeUndefined()
    expect([...held]).toEqual([receipt(3)])
  })
})
