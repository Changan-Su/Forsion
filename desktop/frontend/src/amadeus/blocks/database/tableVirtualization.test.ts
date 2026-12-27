import { describe, expect, it } from 'vitest'
import { tableVirtualIndexAt, tableVirtualLayout, tableVirtualRange, TABLE_ROW_ESTIMATE, TABLE_VIRTUAL_THRESHOLD } from './tableVirtualization'

describe('table body viewport window', () => {
  it('keeps a fixed mount-time total while using measured and estimated row heights', () => {
    const keys = Array.from({ length: 5_500 }, (_, i) => `row-${i}`)
    const measured = new Map([['row-0', 48], ['row-1', 24]])
    const initial = tableVirtualLayout(keys, new Map())
    const layout = tableVirtualLayout(keys, measured, TABLE_ROW_ESTIMATE, initial.totalHeight)
    expect(layout.totalHeight).toBe(initial.totalHeight)
    expect(layout.heights[0]).toBe(48)
    expect(layout.heights[1]).toBe(24)
    expect(layout.offsets.at(-1)).toBe(layout.totalHeight)
    const range = tableVirtualRange(layout, layout.totalHeight / 2, 720)
    expect(range.start).toBeGreaterThan(0)
    expect(range.end).toBeLessThan(keys.length)
    expect(range.top + (layout.offsets[range.end] - layout.offsets[range.start]) + range.bottom).toBe(layout.totalHeight)
  })

  it('lands on the requested middle and final rows', () => {
    const layout = tableVirtualLayout(Array.from({ length: 5_500 }, (_, i) => String(i)), new Map())
    const middle = tableVirtualRange(layout, layout.offsets[2_750], 360)
    const end = tableVirtualRange(layout, layout.totalHeight - 360, 360)
    expect(middle.start).toBeLessThanOrEqual(2_750)
    expect(middle.end).toBeGreaterThan(2_750)
    expect(end.end).toBe(layout.heights.length)
    expect(tableVirtualIndexAt(layout, layout.offsets[2_750])).toBe(2_750)
    expect(tableVirtualIndexAt(layout, layout.totalHeight)).toBe(5_499)
  })

  it('does not window a table at or below the threshold', () => {
    const count = TABLE_VIRTUAL_THRESHOLD
    expect(count > TABLE_VIRTUAL_THRESHOLD).toBe(false)
    const layout = tableVirtualLayout(Array.from({ length: count }, (_, i) => String(i)), new Map())
    const range = tableVirtualRange(layout, 0, layout.totalHeight)
    expect(range.start).toBe(0)
    expect(range.end).toBe(count)
  })
})
