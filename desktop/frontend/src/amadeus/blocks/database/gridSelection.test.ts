import { describe, expect, it } from 'vitest'
import { checkedSlots, extendTo, rectOf, seenOf, selectAll, settle, single, slotOf, stepSel, targetsOf, toggleRow, type GridPoint, type GridSel, type GridShape } from './gridSelection'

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
  it('follows a single cell when its row moves to another group, but not when the group is folded', () => {
    const one = single(at('r2', 'a', 'x')), seen = seenOf(one, g)
    expect(settle(one, seen, { cols, slots: [slotOf('r1', 'x'), slotOf('r2', 'z')] })).toMatchObject({ anchor: { group: 'z' } })
    const y = single(at('r1', 'a', 'y'))
    expect(settle(y, seenOf(y, g), { cols, slots: [slotOf('r1', 'x'), slotOf('r2', 'x')], folded: ['y'] })).toBeNull()
  })
})

describe('a table that changes under the selection', () => {
  const block = from(at('r1', 'a'), at('r2', 'b')), seen = seenOf(block, flat)
  const now = (rows: string[], c = cols, scope?: string): GridShape => ({ slots: rows.map((r) => slotOf(r)), cols: c, scope })
  it('stays when the same rows and columns are still inside, in any order', () => {
    expect(settle(block, seen, now(['r1', 'r2', 'r3']))).toBe(block)
    expect(settle(block, seen, now(['r3', 'r2', 'r1']))).toBe(block)
  })
  it.each([
    ['a row was inserted', now(['r1', 'new', 'r2', 'r3'])], ['another row moved in', now(['r1', 'r3', 'r2'])],
    ['a hidden column came back', now(['r1', 'r2', 'r3'], ['a', 'x', 'b', 'c'])], ['the far end was filtered out', now(['r1', 'r3'])],
    ['the view changed', now(['r1', 'r2', 'r3'], cols, 'other view')],
  ])('falls back to the first cell when %s', (_, shape) => { expect(settle(block, seen, shape)).toEqual(single(at('r1', 'a'))) })
  it('is cancelled when the first cell is gone too', () => {
    expect(settle(block, seen, now(['r2', 'r3']))).toBeNull()
    expect(settle(block, seen, now(['r1', 'r2'], ['b', 'c']))).toBeNull()
  })
  it('turns a whole column into its first cell when rows come or go', () => {
    const col: GridSel = { kind: 'cols', anchor: 'b', focus: 'b' }
    expect(settle(col, seenOf(col, flat), now(['r0', 'r1', 'r2', 'r3']))).toEqual(single(at('r0', 'b')))
  })
  it('forgets ticks on rows that are no longer shown, so they do not come back later', () => {
    const s: GridSel = { kind: 'rows', keys: ['r1', 'r2'], last: 'r2' }
    expect(settle(s, null, now(['r1', 'r3']))).toEqual({ kind: 'rows', keys: ['r1'], last: 'r1' })
    expect(settle(s, null, now(['r3']))).toBeNull()
  })
})

describe('leaving a large selection by keyboard', () => {
  it('keeps the cell you were in after selecting everything', () => {
    const all = selectAll(flat, single(at('r2', 'b')))
    expect(all).toMatchObject({ active: { rowId: 'r2', col: 'b' } })
    expect(stepSel(all, flat, 'down', false)).toEqual(single(at('r3', 'b')))
  })
  it('goes from a column to its top cell and from ticked rows to the last ticked one', () => {
    expect(stepSel({ kind: 'cols', anchor: 'b', focus: 'b' }, flat, 'down', false)).toEqual(single(at('r1', 'b')))
    expect(stepSel({ kind: 'cols', anchor: 'b', focus: 'b' }, flat, 'right', false)).toEqual(single(at('r1', 'c')))
    expect(stepSel({ kind: 'rows', keys: ['r1', 'r2'], last: 'r2' }, flat, 'right', false)).toEqual(single(at('r2', 'a')))
  })
})

describe('ticked rows', () => {
  it('counts a Shift range from the row clicked last', () => {
    const slots = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((r) => slotOf(r))
    let s = toggleRow(null, slots, 'r5'); s = toggleRow(s, slots, 'r3', true); s = toggleRow(s, slots, 'r1', true)
    expect((s as { keys: string[] }).keys.sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])
    s = toggleRow(null, slots, 'r5'); s = toggleRow(s, slots, 'r2'); s = toggleRow(s, slots, 'r5')
    expect((toggleRow(s, slots, 'r6', true) as { keys: string[] }).keys.sort()).toEqual(['r2', 'r5', 'r6'])
  })
  it('ticks a range with Shift and ends with no selection once all are cleared', () => {
    let s = toggleRow(null, flat.slots, 'r1'); s = toggleRow(s, flat.slots, 'r3', true)
    expect(targetsOf(s, flat)!.slots.map((x) => x.rowId)).toEqual(['r1', 'r2', 'r3'])
    for (const r of ['r1', 'r2', 'r3']) s = toggleRow(s, flat.slots, r)
    expect(s).toBeNull()
  })
})
