/** Ribbon 两区可见槽分配与滑动窗口。Ribbon.tsx 测量可用高度后调用这些纯函数。 */

/** 起点:上区 / 命令区各露 5 个(窗口矮到放不下时按高度对半分)。 */
export const RIBBON_TOP_BASE = 5
export const RIBBON_BOTTOM_BASE = 5
/** 上限:上区最多 9 个(含置顶),命令区最多 7 个。 */
export const RIBBON_TOP_MAX = 9
export const RIBBON_BOTTOM_MAX = 7
/** 中间至少空几格(最近使用另算,最多算 3 个)。 */
export const RIBBON_BREATH = 2
/** `len ≤ max ? len : max + 1`:cut 留一格给「+N」后正好露 max 个。 */
const capOf = (len: number, max: number): number => (len <= max ? len : max + 1)

/** 两区能用的槽数。availPx 是扣除固定件、控件及预留间距后的可用高度;分隔线画在既有的槽间距里。 */
export function ribbonSlots(availPx: number, slotH: number): number {
  return Math.max(2, Math.floor(availPx / slotH))
}

export interface RibbonCaps {
  /** 各区占几格(含「+N」那格)。 */
  capT: number
  capB: number
  /** 各区最多露几个(cut 的 limit)。 */
  limT: number
  limB: number
}

/** 两区上限:起点 5 / 5(上区起点至少 = 置顶数);放得下起点时,多出的格先给上区(到 9 个),再给命令区(到 7 个),
 *  中间留「最近使用(按设置的个数)+ 2」格不许扩展占用。放不下起点时走原来的对半分(空区给 0)。
 *  recent = 此刻能列的最近使用个数(已受设置上限约束、切片前的数,别用切完的,会和 capT / capB 循环)。 */
export function ribbonCaps(a: { slots: number; lenT: number; lenB: number; pins: number; recent: number }): RibbonCaps {
  const { slots, lenT, lenB, pins } = a
  // 置顶也算在上区 9 格硬顶里:置顶超过 9 个时上区只露 9 个,多出的置顶排进「+N」最前
  const floorT = Math.min(RIBBON_TOP_MAX, Math.max(RIBBON_TOP_BASE, pins))
  const baseT = capOf(lenT, floorT)
  const baseB = capOf(lenB, RIBBON_BOTTOM_BASE)
  let capT = baseT
  let capB = baseB
  if (capT + capB > slots) {
    // 窗口矮到连起点都放不下:按高度两区分配。空区给 0(否则 max(1,…) 白占一格,挤掉另一区,见 codex#5);两区都非空时各保至少一半。
    if (lenT === 0) { capT = 0; capB = slots }
    else if (lenB === 0) { capT = slots; capB = 0 }
    else {
      const half = Math.floor(slots / 2)
      capT = Math.max(1, Math.min(baseT, Math.max(half, slots - baseB)))
      capB = Math.max(1, Math.min(baseB, slots - capT))
    }
  } else {
    // 最近使用按用户实际设的个数扣(设到 4–5 个就少扩展),空白 2 格固定保留,不许被最近使用挤掉
    let spare = slots - capT - capB - (Math.max(0, a.recent) + RIBBON_BREATH)
    const wantT = capOf(lenT, RIBBON_TOP_MAX)
    const wantB = capOf(lenB, RIBBON_BOTTOM_MAX)
    const gT = Math.max(0, Math.min(wantT - capT, spare)) // 先给 Space 区
    capT += gT
    spare -= gT
    capB += Math.max(0, Math.min(wantB - capB, spare))
  }
  return { capT, capB, limT: RIBBON_TOP_MAX, limB: RIBBON_BOTTOM_MAX }
}

/** 一个区的可见窗口与溢出项。visiblePins 是窗口开头的置顶项数。 */
export interface ZoneCut<T> { shown: T[]; tail: T[]; start: number; max: number; visiblePins: number }

/** 上区从列表头开始,命令区从列表尾开始。置顶影响排序,整列一起滑动。 */
export function cutZone<T>(list: T[], cap: number, fromFront: boolean, off: number, limit: number, pins = 0): ZoneCut<T> {
  if (list.length <= cap && list.length <= limit) return { shown: list, tail: [], start: 0, max: 0, visiblePins: pins }
  const n = Math.max(0, Math.min(cap - 1, limit)) // 留一格给「+N」
  if (n === 0) return { shown: [], tail: list, start: 0, max: 0, visiblePins: 0 }
  const max = list.length - n
  const o = Math.min(Math.max(0, off), max)
  const start = fromFront ? max - o : o
  return {
    shown: list.slice(start, start + n),
    tail: [...list.slice(0, start), ...list.slice(start + n)],
    start, max, visiblePins: Math.max(0, Math.min(n, pins - start)),
  }
}
