// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { DbColumn, DbFile } from '@amadeus-shared/db/schema'
import { applyWrites, decodeHtml, decodeTsv, encodeHtml, encodeTsv, planClear, planFill, planPaste, readClipboard, resolveWrites, type FitCtx } from './gridClipboard'
import { single, slotOf, type GridSel, type GridShape } from './gridSelection'

const columns: DbColumn[] = [
  { id: 'title', name: 'Title', type: 'text' }, { id: 'score', name: 'Score', type: 'number', unitSuffix: '元' },
  { id: 'pick', name: 'Pick', type: 'select', options: ['A', 'B'] }, { id: 'tags', name: 'Tags', type: 'multiselect', options: ['x'] },
  { id: 'day', name: 'Day', type: 'date' }, { id: 'no', name: 'No', type: 'autonumber' }, { id: 'ok', name: 'OK', type: 'checkbox' },
] as DbColumn[]
const table = (): DbFile => ({ version: 1, name: 'T', columns, rows: ['r1', 'r2', 'r3'].map((id, i) => ({ id, cells: { title: `t${i + 1}`, score: i + 1, no: i + 1 } })) }) as unknown as DbFile
const ctx: FitCtx = {
  baseOf: (t) => (t === 'autonumber' ? 'number' : t) as never, locked: (c) => c.type === 'autonumber',
  stamp: (d) => ({ no: Math.max(0, ...d.rows.map((r) => Number(r.cells.no) || 0)) + 1 }),
}
const shape = (rows: string[], cols = columns.map((c) => c.id)): GridShape => ({ slots: rows.map((r) => slotOf(r)), cols })
const at = (row: string, col: string): GridSel => single({ ...slotOf(row), col })
const ids = (): (() => string) => { let n = 0; return () => `new${++n}` }

describe('tab separated text', () => {
  it('round-trips quotes, line breaks and tabs', () => {
    const rows = [['a', 'say "hi"', 'two\nlines'], ['tab\there', '', '"'], ['', 'x', '']]
    expect(decodeTsv(encodeTsv(rows))).toEqual(rows)
    expect(encodeTsv([['say "hi"', 'plain']])).toBe('"say ""hi"""\tplain')
  })
  it('reads Windows line ends, ignores the trailing one and keeps stray quotes as text', () => {
    expect(decodeTsv('a\tb\r\nc\td\r\n')).toEqual([['a', 'b'], ['c', 'd']])
    expect(decodeTsv('"hi" there\t"open')).toEqual([['"hi" there', '"open']])
    expect(decodeTsv('a\n\nb')).toEqual([['a'], [''], ['b']])
  })
})

describe('html tables', () => {
  it('round-trips text and the values behind it', () => {
    const grid = { text: [['1,234元', 'a\nb'], ['<b>', '"q"']], raw: { cols: [{ type: 'number' }, { type: 'text' }], cells: [[1234, 'a\nb'], [null, '"q"']] } }
    expect(decodeHtml(encodeHtml(grid))).toEqual(grid)
  })
  it('keeps columns in place around merged cells', () => {
    expect(decodeHtml('<table><tr><td colspan="2">a</td><td>b</td></tr><tr><td rowspan="2">c</td><td>d</td><td>e</td></tr><tr><td>f</td><td>g</td></tr></table>')!.text)
      .toEqual([['a', '', 'b'], ['c', 'd', 'e'], ['', 'f', 'g']])
  })
  it('ignores a damaged value list and prefers tabs from other apps', () => {
    expect(decodeHtml('<table data-amx-cells="{&quot;cols&quot;:1}"><tr><td>a</td></tr></table>')).toEqual({ text: [['a']] })
    expect(readClipboard('a\tb', '<table><tr><td>z</td></tr></table>')).toEqual({ text: [['a', 'b']] })
    expect(readClipboard('a b', '<table><tr><td>a</td><td>b</td></tr></table>')).toEqual({ text: [['a', 'b']] })
    expect(readClipboard('', '')).toBeNull()
  })
})

describe('pasting', () => {
  it('starts at the selected cell, adds missing rows and drops extra columns', () => {
    const p = planPaste({ text: [['true', 'zzz'], ['true', 'zzz'], ['no', 'zzz']] }, at('r3', 'ok'), shape(['r1', 'r2', 'r3']), ids())!
    expect(p).toMatchObject({ newRows: ['new1', 'new2'], droppedCols: 1, droppedRows: 0 })
    const out = applyWrites(table(), p.writes, p.newRows, ctx)
    expect(out.rows.map((r) => [r.id, r.cells.ok, r.cells.no])).toEqual([['r1', undefined, 1], ['r2', undefined, 2], ['r3', true, 3], ['new1', true, 4], ['new2', undefined, 5]])
  })
  it('says how many rows did not fit when it cannot add any', () => {
    expect(planPaste({ text: [['a'], ['b']] }, at('r3', 'title'), shape(['r3']), null)).toMatchObject({ newRows: [], droppedRows: 1 })
  })
  it('follows the order on screen after filtering and sorting', () => {
    const p = planPaste({ text: [['one'], ['two']] }, at('r3', 'title'), shape(['r3', 'r1']), ids())!
    expect(applyWrites(table(), p.writes, p.newRows, ctx).rows.map((r) => r.cells.title)).toEqual(['two', 't2', 'one'])
  })
  it('fills a block with one value', () => {
    const sel: GridSel = { kind: 'cells', anchor: { ...slotOf('r1'), col: 'title' }, focus: { ...slotOf('r3'), col: 'title' } }
    const p = planPaste({ text: [['same']] }, sel, shape(['r1', 'r2', 'r3']), ids())!
    expect(applyWrites(table(), p.writes, p.newRows, ctx).rows.map((r) => r.cells.title)).toEqual(['same', 'same', 'same'])
  })
  it('writes a row shown in two groups once', () => {
    const g: GridShape = { cols: ['title'], slots: [slotOf('r1', 'x'), slotOf('r1', 'y'), slotOf('r2', 'y')] }
    const p = planPaste({ text: [['one'], ['two']] }, single({ ...g.slots[0], col: 'title' }), g, ids())!
    expect(p.writes.map((w) => [w.rowId, w.text])).toEqual([['r1', 'one'], ['r2', 'two']])
  })
  it('leaves the old value alone when the new one does not fit, and counts it', () => {
    const w = [{ rowId: 'r1', colId: 'score', text: 'abc' }, { rowId: 'r2', colId: 'score', text: '1,200元' }, { rowId: 'r3', colId: 'day', text: '2026-02-30' }, { rowId: 'r1', colId: 'day', text: '2026/2/3' }, { rowId: 'r1', colId: 'no', text: '99' }]
    expect(resolveWrites(columns, w, ctx).failed).toBe(2)
    const out = applyWrites(table(), w, [], ctx)
    expect(out.rows[0].cells).toMatchObject({ score: 1, day: '2026-02-03', no: 1 })
    expect(out.rows[1].cells.score).toBe(1200)
    expect(out.rows[2].cells.day).toBeUndefined()
  })
  it('adds unknown choices and splits several in one cell', () => {
    const out = applyWrites(table(), [{ rowId: 'r1', colId: 'pick', text: 'C' }, { rowId: 'r2', colId: 'pick', text: 'C' }, { rowId: 'r1', colId: 'tags', text: 'x、y, z' }], [], ctx)
    expect(out.columns[2].options).toEqual(['A', 'B', 'C'])
    expect(out.columns[3].options).toEqual(['x', 'y', 'z'])
    expect(out.rows[0].cells.tags).toEqual(['x', 'y', 'z'])
  })
  it('never recreates a row someone else deleted, and changes nothing when nothing fits', () => {
    const d = table()
    expect(applyWrites(d, [{ rowId: 'gone', colId: 'title', text: 'x' }, { rowId: 'r1', colId: 'score', text: 'x' }], [], ctx)).toBe(d)
  })
})

describe('clearing and filling down', () => {
  const g = shape(['r3', 'r1', 'r2'])
  const value = (d: DbFile) => (r: string, c: string) => d.rows.find((x) => x.id === r)?.cells[c]
  it('clears the selected cells but not numbered columns', () => {
    const out = applyWrites(table(), planClear({ kind: 'cols', anchor: 'score', focus: 'no' }, g), [], ctx)
    expect(out.rows.map((r) => r.cells)).toEqual([1, 2, 3].map((n) => ({ title: `t${n}`, no: n })))
  })
  it('copies the first row down the block, in screen order', () => {
    const d = table(), sel: GridSel = { kind: 'cells', anchor: { ...slotOf('r3'), col: 'title' }, focus: { ...slotOf('r2'), col: 'score' } }
    expect(applyWrites(d, planFill(sel, g, columns, value(d)), [], ctx).rows.map((r) => [r.cells.title, r.cells.score])).toEqual([['t3', 3], ['t3', 3], ['t3', 3]])
  })
  it('copies the cell above when only one is selected, and nothing in the first row', () => {
    const d = table()
    expect(planFill(at('r1', 'title'), g, columns, value(d))).toMatchObject([{ rowId: 'r1', raw: { value: 't3' } }])
    expect(planFill(at('r3', 'title'), g, columns, value(d))).toEqual([])
  })
  it('repeats the block when the handle is dragged down', () => {
    const d = table()
    expect(planFill(at('r3', 'title'), g, columns, value(d), 2).map((w) => [w.rowId, w.raw!.value])).toEqual([['r1', 't3'], ['r2', 't3']])
  })
})
