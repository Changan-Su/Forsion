import { describe, expect, it } from 'vitest'
import { checkedSlots, extendTo, rectOf, selectAll, single, slotOf, stepSel, targetsOf, toggleRow, type GridPoint, type GridSel, type GridShape } from './gridSelection'

const cols = ['a', 'b', 'c']
const flat: GridShape = { slots: ['r1', 'r2', 'r3'].map((r) => slotOf(r)), cols }
const at = (row: string, col: string, group?: string): GridPoint => ({ ...slotOf(row, group), col })
const from = (a: GridPoint, b: GridPoint): GridSel => ({ kind: 'cells', anchor: a, focus: b })

describe('cell selection', () => {
  it('covers the same block whichever corner the drag started from', () => {
    expect(rectOf(from(at('r3', 'c'), at('r1', 'b')), flat)).toEqual({ r0: 0, r1: 2, c0: 1, c1: 2 })
  })
  it('extends from the first cell and collapses on a plain arrow key', () => {
    let s: GridSel | null = single(at('r1', 'a'))
    s = stepSel(s, flat, 'right', true); s = stepSel(s, flat, 'down', true)
    expect(rectOf(s, flat)).toEqual({ r0: 0, r1: 1, c0: 0, c1: 1 })
    expect(rectOf(stepSel(s, flat, 'down', false), flat)).toEqual({ r0: 1, r1: 1, c0: 0, c1: 0 })
    expect(extendTo(single(at('r2', 'b')), at('r1', 'a'))).toMatchObject({ anchor: { rowId: 'r2' }, focus: { rowId: 'r1' } })
  })
  it('stops at the edges and lets Tab wrap to the next row', () => {
    expect(stepSel(single(at('r1', 'a')), flat, 'left', false)).toEqual(single(at('r1', 'a')))
    expect(stepSel(single(at('r1', 'c')), flat, 'next', false)).toEqual(single(at('r2', 'a')))
    expect(stepSel(single(at('r3', 'c')), flat, 'next', false)).toEqual(single(at('r3', 'c')))
  })
  it('follows the row after a sort and disappears when the row is filtered out', () => {
    const s = from(at('r1', 'a'), at('r2', 'a'))
    expect(rectOf(s, { cols, slots: ['r3', 'r2', 'r1'].map((r) => slotOf(r)) })).toMatchObject({ r0: 1, r1: 2 })
    expect(rectOf(s, { cols, slots: [slotOf('r1')] })).toBeNull()
  })
  it('selects every shown cell, or nothing in an empty table', () => {
    expect(rectOf(selectAll(flat), flat)).toEqual({ r0: 0, r1: 2, c0: 0, c1: 2 })
    expect(selectAll({ slots: [], cols })).toBeNull()
  })
})

describe('a row shown in two groups', () => {
  const g: GridShape = { cols, slots: [slotOf('r1', 'x'), slotOf('r2', 'x'), slotOf('r1', 'y'), slotOf('r3', 'y')] }
  it('selects the copy that was clicked', () => {
    expect(rectOf(single(at('r1', 'a', 'y')), g)).toMatchObject({ r0: 2, r1: 2 })
    expect(rectOf(from(at('r1', 'a', 'y'), at('r3', 'a', 'y')), g)).toMatchObject({ r0: 2, r1: 3 })
  })
  it('counts it once when both copies are ticked', () => {
    let s = toggleRow(null, g.slots, g.slots[0].key); s = toggleRow(s, g.slots, g.slots[2].key)
    expect(checkedSlots(s, g.slots)).toHaveLength(2)
    expect(targetsOf(s, g)!.slots.map((x) => x.rowId)).toEqual(['r1'])
  })
  it('follows the row when it moves to another group', () => {
    expect(rectOf(single(at('r2', 'a', 'x')), { cols, slots: [slotOf('r1', 'x'), slotOf('r2', 'z')] })).toMatchObject({ r0: 1 })
  })
})

describe('ticked rows', () => {
  it('ticks a range with Shift and ends with no selection once all are cleared', () => {
    let s = toggleRow(null, flat.slots, 'r1'); s = toggleRow(s, flat.slots, 'r3', true)
    expect(targetsOf(s, flat)!.slots.map((x) => x.rowId)).toEqual(['r1', 'r2', 'r3'])
    for (const r of ['r1', 'r2', 'r3']) s = toggleRow(s, flat.slots, r)
    expect(s).toBeNull()
  })
})
