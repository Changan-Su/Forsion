/** Ribbon 两区排布(纯函数;12-18 方案 C,参考实现 docs/ToBeImproved/Ribbon置顶与自适应方案_2026-12-18/instrument/model.js 的 plan())。
 *  Ribbon.tsx 用实测高度算出 slots 再调这里;单测用 model.js 的常数换算高度。 */

/** 起点:上区 / 命令区各露 5 个(窗口矮到放不下时按高度对半分)。 */
export const RIBBON_TOP_BASE = 5
export const RIBBON_BOTTOM_BASE = 5
/** 上限:上区最多 9 个(含置顶),命令区最多 7 个。 */
export const RIBBON_TOP_MAX = 9
export const RIBBON_BOTTOM_MAX = 7
/** 中间至少空几格(最近使用另算,最多算 3 个)。 */
export const RIBBON_BREATH = 2
/** 置顶组与其余之间的分隔线占的高度:线 1px + 上下各 4px(组内 gap)。 */
export const RIBBON_SEP_H = 9

/** `len ≤ max ? len : max + 1`:cut 留一格给「+N」后正好露 max 个。 */
const capOf = (len: number, max: number): number => (len <= max ? len : max + 1)

/** 两区能用的槽数。availPx = 去掉固定件后的可用高度;sepH = 置顶组和非置顶组**都非空**就扣(不看露不露得出来,
 *  按可见性扣会和 slots 循环、在临界高度来回跳)。 */
export function ribbonSlots(availPx: number, slotH: number, sepH: number): number {
  return Math.max(2, Math.floor((availPx - sepH) / slotH))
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
  // 置顶也算在上区 9 格硬顶里:置顶超过 9 个时上区只露 9 个,多出的置顶排进「+N」最前(cutZone 的 n < pins 分支)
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

/** 一个区切出来的样子:露出的一窗 + 其余(进「+N」)。
 *  fixed = shown 最前面不随滚轮平移的个数(上区的置顶);start / max = 非置顶那段的窗口起点与滚轮最多挪几格。 */
export interface ZoneCut<T> { shown: T[]; tail: T[]; start: number; max: number; fixed: number }

/** 溢出从「+N」那一端吃起 —— 上区「+N」在下,吃列表尾;命令区「+N」在上,吃列表头(fromFront)。
 *  pins = list 最前面几个是置顶的:永远露出、不进「+N」、不随滚轮平移;只有窄到连置顶的都放不下时,
 *  置顶组末尾的才进「+N」(在浮层里仍排最前)。off = 滚轮挪过的格数(只对非置顶那段)。 */
export function cutZone<T>(list: T[], cap: number, fromFront: boolean, off: number, limit: number, pins = 0): ZoneCut<T> {
  // cap 包含「+N」的槽,刚好 N+1 项时也必须收纳,不能把该槽当第 N+1 个图标。
  if (list.length <= cap && list.length <= limit) return { shown: list, tail: [], start: 0, max: 0, fixed: pins }
  const n = Math.max(0, Math.min(cap - 1, limit)) // 留一格给「+N」;露出的永远不超过 limit
  if (n < pins) return { shown: list.slice(0, n), tail: list.slice(n), start: 0, max: 0, fixed: n }
  const head = list.slice(0, pins)
  const rest = list.slice(pins)
  const m = n - pins
  if (m === 0) return { shown: head, tail: rest, start: 0, max: 0, fixed: pins } // 非置顶一格不露:全进「+N」,原序,无可滚
  const max = rest.length - m
  const o = Math.min(Math.max(0, off), max)
  const start = fromFront ? rest.length - m - o : o
  return { shown: [...head, ...rest.slice(start, start + m)], tail: [...rest.slice(0, start), ...rest.slice(start + m)], start, max, fixed: pins }
}
