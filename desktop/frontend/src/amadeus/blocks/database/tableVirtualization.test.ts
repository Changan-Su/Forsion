import { describe, expect, it } from 'vitest'
import { tableVirtualIndexAt, tableVirtualLayout, tableVirtualRange, tableVirtualSlices } from './tableVirtualization'

describe('table body viewport window', () => {
  const keys = Array.from({ length: 5_500 }, (_, i) => String(i))
  const total = keys.length * 36

  it.each([33, 72])('preserves measured heights of %i without assigning the difference to a row', (height) => {
    const measured = new Map(keys.slice(0, height === 33 ? keys.length : 3000).map(key => [key, height]))
    const layout = tableVirtualLayout(keys, measured, 36, total)
    expect(layout.heights[0]).toBe(height)
    expect(layout.heights.at(-1)).toBe(height === 33 ? 33 : 36)
    for (const top of [0, total / 2, total - 720]) {
      const range = tableVirtualRange(layout, top, 720)
      const mounted = keys.slice(range.start, range.end).reduce((sum, key) => sum + (measured.get(key) ?? 36), 0)
      expect(range.end - range.start).toBeLessThan(50)
      expect(range.top).toBeLessThanOrEqual(top)
      expect(range.top + mounted).toBeGreaterThanOrEqual(top + 720)
      expect(range.top + mounted + range.bottom).toBeCloseTo(total)
      if (top === 0) expect(range.start).toBe(0)
      if (top === total - 720) expect(range.end).toBe(keys.length)
    }
  })

  it('keeps a tall live first row without expanding the whole table at the buffer boundary', () => {
    const layout = tableVirtualLayout(keys, new Map([['0', 72]]))
    const range = tableVirtualRange(layout, 360, 360)
    expect(range.start).toBe(1)
    const result = tableVirtualSlices(layout, range, [0])!
    expect(result.slices).toEqual([{ start: 0, end: 1, gap: 0 }, { start: 1, end: range.end, gap: 0 }])
    expect(72 + (range.end - 1) * 36 + result.after).toBeCloseTo(total)
  })

  it('lands on the requested middle and final rows', () => {
    const layout = tableVirtualLayout(keys, new Map())
    const middle = tableVirtualRange(layout, layout.offsets[2_750], 360)
    const end = tableVirtualRange(layout, layout.totalHeight - 360, 360)
    expect(middle.start).toBeLessThanOrEqual(2_750)
    expect(middle.end).toBeGreaterThan(2_750)
    expect(end.end).toBe(layout.heights.length)
    expect(tableVirtualIndexAt(layout, layout.offsets[2_750])).toBe(2_750)
    expect(tableVirtualIndexAt(layout, layout.totalHeight)).toBe(5_499)
  })
})
