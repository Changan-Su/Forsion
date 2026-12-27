/** Pure layout helpers for the table body's viewport window. */

export const TABLE_VIRTUAL_THRESHOLD = 200
export const TABLE_ROW_ESTIMATE = 36
export const TABLE_OVERSCAN = 8

export interface TableVirtualLayout {
  heights: number[]
  offsets: number[]
  totalHeight: number
}

export interface TableVirtualRange {
  start: number
  end: number
  top: number
  bottom: number
}

/**
 * Build a layout from the measurements available at mount time. When a fixed
 * total is supplied, later measurements replace estimates while preserving
 * the original height of an embedded table.
 */
export function tableVirtualLayout(
  keys: readonly string[],
  measured: ReadonlyMap<string, number>,
  estimate: number = TABLE_ROW_ESTIMATE,
  fixedTotal?: number,
): TableVirtualLayout {
  const heights = keys.map((key) => {
    const height = measured.get(key)
    return Number.isFinite(height) && (height as number) > 0 ? height as number : estimate
  })
  if (fixedTotal !== undefined && heights.length) {
    const isMeasured = (key: string): boolean => {
      const height = measured.get(key)
      return Number.isFinite(height) && (height as number) > 0
    }
    const measuredTotal = keys.reduce((sum, key) => {
      const height = measured.get(key)
      return sum + (isMeasured(key) ? height as number : 0)
    }, 0)
    const unknown = heights.length - keys.filter(isMeasured).length
    const target = Math.max(0, fixedTotal)
    if (unknown > 0 && measuredTotal <= target) {
      const remainder = (target - measuredTotal) / unknown
      for (let index = 0; index < keys.length; index += 1) {
        if (!isMeasured(keys[index])) heights[index] = remainder
      }
    } else if (measuredTotal > target) {
      const scale = Math.max(0, (target - unknown) / measuredTotal)
      for (let index = 0; index < keys.length; index += 1) {
        if (isMeasured(keys[index])) heights[index] = Math.max(0, heights[index] * scale)
        else heights[index] = 1
      }
    }
  }
  const offsets: number[] = [0]
  for (const height of heights) {
    offsets.push(offsets[offsets.length - 1] + height)
  }
  const totalHeight = fixedTotal === undefined ? offsets[offsets.length - 1] : Math.max(heights.length, fixedTotal)
  if (fixedTotal !== undefined && offsets[offsets.length - 1] !== totalHeight) {
    heights[heights.length - 1] += totalHeight - offsets[offsets.length - 1]
    offsets[offsets.length - 1] = totalHeight
  }
  return { heights, offsets, totalHeight }
}

/** Return the mounted slice and the two placeholder heights around it. */
export function tableVirtualRange(
  layout: TableVirtualLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan: number = TABLE_OVERSCAN,
): TableVirtualRange {
  const count = layout.heights.length
  if (!count) return { start: 0, end: 0, top: 0, bottom: 0 }
  const topEdge = Math.max(0, scrollTop)
  const bottomEdge = Math.max(topEdge, topEdge + Math.max(0, viewportHeight))
  let start = 0
  while (start < count && layout.offsets[start + 1] <= topEdge) start += 1
  let end = start
  while (end < count && layout.offsets[end] < bottomEdge) end += 1
  start = Math.max(0, start - overscan)
  end = Math.min(count, end + overscan)
  const top = layout.offsets[start]
  const bottom = Math.max(0, layout.totalHeight - layout.offsets[end])
  return { start, end, top, bottom }
}

export function tableVirtualIndexAt(layout: TableVirtualLayout, offset: number): number {
  const target = Math.max(0, Math.min(layout.totalHeight, offset))
  let low = 0
  let high = layout.heights.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (layout.offsets[mid + 1] <= target) low = mid + 1
    else high = mid
  }
  return Math.min(layout.heights.length - 1, low)
}
