export const TABLE_VIRTUAL_THRESHOLD = 200
export const TABLE_ROW_ESTIMATE = 36
const TABLE_OVERSCAN = 8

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

// Offsets are natural row positions. Only spacers absorb the difference between
// their sum and the height reserved at mount, even when every row has been measured.
export function tableVirtualLayout(
  keys: readonly string[],
  measured: ReadonlyMap<string, number>,
  estimate: number = TABLE_ROW_ESTIMATE,
  fixedTotal = keys.length * estimate,
): TableVirtualLayout {
  const offsets = [0]
  const heights = keys.map((key) => {
    const value = measured.get(key)
    const height = value && Number.isFinite(value) && value > 0 ? value : estimate
    offsets.push(offsets[offsets.length - 1] + height)
    return height
  })
  return { heights, offsets, totalHeight: fixedTotal }
}

export function tableVirtualRange(
  layout: TableVirtualLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = TABLE_OVERSCAN,
): TableVirtualRange {
  const { offsets, heights, totalHeight } = layout
  const count = heights.length
  if (!count) return { start: 0, end: 0, top: 0, bottom: 0 }
  // Match the two scrollable distances so the first and last rows stay flush.
  const distance = Math.max(0, totalHeight - viewportHeight)
  const y = Math.max(0, Math.min(scrollTop, distance))
  const natural = distance ? y * Math.max(0, offsets[count] - viewportHeight) / distance : 0
  const start = Math.max(0, tableVirtualIndexAt(layout, natural) - overscan)
  const end = Math.min(count, tableVirtualIndexAt(layout, natural + viewportHeight) + 1 + overscan)
  const spare = totalHeight - (offsets[end] - offsets[start])
  const top = Math.max(0, Math.min(spare, offsets[start] + y - natural))
  return { start, end, top, bottom: spare - top }
}

// Keep live controls and drag handles as keyed siblings. Reserve their actual
// heights before distributing the remaining space among unmounted rows.
export function tableVirtualSlices(layout: TableVirtualLayout, range: TableVirtualRange, keep: number[]) {
  const { offsets, heights } = layout
  const { start, end, top, bottom } = range
  const slices: { start: number; end: number; gap: number }[] = []
  const pinned = [...new Set(keep)].sort((a, b) => a - b)
  const above = pinned.filter(i => i < start)
  const below = pinned.filter(i => i >= end)
  const occupied = (indices: number[]) => indices.reduce((n, i) => n + heights[i], 0)
  const first = occupied(above)
  const last = occupied(below)
  const spare = top + bottom - first - last
  if (spare < 0) return null
  const before = above.length === start ? 0 : below.length === heights.length - end ? spare
    : Math.min(spare, Math.max(0, top - first))

  function split(from: number, to: number, indices: number[], space: number, liveHeight: number) {
    const skipped = offsets[to] - offsets[from] - liveHeight
    const scale = skipped > 0 ? space / skipped : 0
    for (const i of indices) {
      const gap = (offsets[i] - offsets[from]) * scale
      slices.push({ start: i, end: i + 1, gap })
      space -= gap
      from = i + 1
    }
    return Math.max(0, space)
  }
  const gap = split(0, start, above, before, first)
  slices.push({ start, end, gap })
  const after = split(end, heights.length, below, spare - before, last)
  return { slices, after }
}

export function tableVirtualIndexAt(layout: TableVirtualLayout, offset: number): number {
  let low = 0
  let high = layout.heights.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (layout.offsets[mid + 1] <= offset) low = mid + 1
    else high = mid
  }
  return Math.min(layout.heights.length - 1, low)
}
