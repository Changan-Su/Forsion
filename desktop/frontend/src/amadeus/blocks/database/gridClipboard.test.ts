// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { DbColumn, DbFile } from '@amadeus-shared/db/schema'
import { applyWrites, decodeHtml, decodeTsv, encodeHtml, encodeTsv, filterInitial, fitCell, hasRepeatedIds, planClear, planFill, planPaste, readClipboard, resolveWrites, withSeen, type CellWrite, type FitCtx, type RawGrid } from './gridClipboard'
import { selectAll, single, slotOf, targetsOf, type GridSel, type GridShape } from './gridSelection'

const columns: DbColumn[] = [
  { id: 'title', name: 'Title', type: 'text' }, { id: 'score', name: 'Score', type: 'number', unitSuffix: '元' },
  { id: 'pick', name: 'Pick', type: 'select', options: ['A', 'B'] }, { id: 'tags', name: 'Tags', type: 'multiselect', options: ['x'] },
  { id: 'day', name: 'Day', type: 'date' }, { id: 'no', name: 'No', type: 'autonumber' }, { id: 'ok', name: 'OK', type: 'checkbox' },
] as DbColumn[]
const table = (): DbFile => ({ version: 1, name: 'T', columns, rows: ['r1', 'r2', 'r3'].map((id, i) => ({ id, cells: { title: `t${i + 1}`, score: i + 1, no: i + 1 } })) }) as unknown as DbFile
const ctx: FitCtx = {
  baseOf: (t) => (t === 'autonumber' ? 'number' : t) as never, locked: (c) => c.type === 'autonumber',
  stamp: (d) => ({ no: Math.max(0, ...d.rows.map((r) => Number(r.cells.no) || 0)) + 1 }), self: ['t.db'],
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
    expect(resolveWrites(table(), w, [], ctx).failed).toBe(2)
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

describe('only the selected cells', () => {
  const ticked: GridSel = { kind: 'rows', keys: ['r1', 'r3'], last: 'r3' }, g = shape(['r1', 'r2', 'r3'], ['title', 'score'])
  const titles = (d: DbFile) => d.rows.map((r) => r.cells.title)
  it('puts pasted rows on the ticked rows and leaves the ones between alone', () => {
    const p = planPaste({ text: [['one'], ['two'], ['three']] }, ticked, g, ids())!
    expect(p).toMatchObject({ newRows: [], droppedRows: 1 })
    expect(titles(applyWrites(table(), p.writes, p.newRows, ctx))).toEqual(['one', 't2', 'two'])
  })
  it('fills the ticked rows with a single value', () => {
    const p = planPaste({ text: [['7']] }, ticked, g, ids())!
    expect(applyWrites(table(), p.writes, [], ctx).rows.map((r) => [r.cells.title, r.cells.score])).toEqual([['7', 7], ['t2', 2], ['7', 7]])
  })
  it('changes nothing when groups that repeat a row are copied and pasted back in place', () => {
    const d = table(), groups: GridShape = { cols: ['title', 'score'], slots: [slotOf('r1', 'x'), slotOf('r2', 'x'), slotOf('r1', 'y'), slotOf('r3', 'y')] }
    const all = selectAll(groups), area = targetsOf(all, groups)!
    const text = area.slots.map((s) => area.cols.map((c) => String(d.rows.find((r) => r.id === s.rowId)!.cells[c])))
    const p = planPaste({ text }, all, groups, ids())!
    expect(p.newRows).toEqual([])
    expect(applyWrites(d, p.writes, p.newRows, ctx)).toBe(d)
  })
  it('writes nothing to a table that repeats a row or column id', () => {
    const rows = { ...table(), rows: [...table().rows, table().rows[0]] }, cols = { ...table(), columns: [...columns, columns[0]] }
    expect([hasRepeatedIds(table()), hasRepeatedIds(rows), hasRepeatedIds(cols)]).toEqual([false, true, true])
    for (const d of [rows, cols]) expect(applyWrites(d, [{ rowId: 'r1', colId: 'title', text: 'x' }], ['n'], ctx)).toBe(d)
  })
})

describe('rows added by a paste', () => {
  it('adds no row and no choice when nothing in it fits', () => {
    const d = table()
    expect(applyWrites(d, [{ rowId: 'n1', colId: 'score', text: 'abc' }, { rowId: 'n2', colId: 'no', text: '5' }], ['n1', 'n2'], ctx)).toBe(d)
    expect(applyWrites(d, [{ rowId: 'gone', colId: 'pick', text: 'New' }], [], ctx)).toBe(d)
  })
  it('adds no choice when the view does not allow new ones', () => {
    const d = table()
    const fixed = { ...ctx, noNewOptions: true }
    expect(applyWrites(d, [{ rowId: 'r1', colId: 'pick', text: 'New' }, { rowId: 'r1', colId: 'tags', text: 'x, y' }], [], fixed)).toBe(d)
    const next = applyWrites(d, [{ rowId: 'r1', colId: 'pick', text: 'B' }, { rowId: 'r2', colId: 'pick', text: 'New' }], [], fixed)
    expect(next.rows[0].cells.pick).toBe('B')
    expect(next.rows[1].cells.pick).toBeUndefined()
    expect(next.columns.find((c) => c.id === 'pick')?.options).toEqual(['A', 'B'])
  })
  it('keeps an empty line between two pasted rows', () => {
    const out = applyWrites(table(), ['a', '', 'b'].map((text, i) => ({ rowId: `n${i}`, colId: 'title', text })), ['n0', 'n1', 'n2'], ctx)
    expect(out.rows.slice(3).map((r) => [r.cells.title, r.cells.no])).toEqual([['a', 4], [undefined, 5], ['b', 6]])
  })
  it('starts new rows with what the view asks for, and lets pasted text win', () => {
    const initial = filterInitial({ filters: [{ colId: 'pick', op: 'eq', value: 'A' }, { colId: 'score', op: 'gt', value: 3 }, { colId: 'ok', op: 'checked' }, { colId: 'tags', op: 'has', value: 'x' }] }, columns, ctx)
    expect(initial).toEqual({ pick: 'A', ok: true, tags: ['x'] })
    const out = applyWrites(table(), [{ rowId: 'n', colId: 'title', text: 'a' }, { rowId: 'n', colId: 'pick', text: 'B' }, { rowId: 'n', colId: 'ok', text: '' }], ['n'], { ...ctx, initial })
    expect(out.rows[3].cells).toEqual({ title: 'a', pick: 'B', ok: true, tags: ['x'], no: 4 })
    expect(filterInitial({ filterMode: 'or', filters: [{ colId: 'pick', op: 'eq', value: 'A' }] }, columns, ctx)).toEqual({})
  })
  it('keeps titles on one line', () => {
    expect(applyWrites(table(), [{ rowId: 'r1', colId: 'title', text: 'a \n b' }], [], ctx).rows[0].cells.title).toBe('a b')
  })
})

// 撤销记的是第一次写入的前后值。重放要是盖掉别人的新值,撤销会把它还原成更早的旧值,别人的改动就没了
describe('running again on a table someone else changed', () => {
  const cell = (d: DbFile, r: string, c: string) => d.rows.find((x) => x.id === r)?.cells[c]
  const changed = (r: string, c: string, v: unknown): DbFile => ({ ...table(), rows: table().rows.map((x) => (x.id === r ? { ...x, cells: { ...x.cells, [c]: v } } : x)) }) as DbFile
  const w = (writes: CellWrite[]) => withSeen(writes, table())
  it('writes the same result twice when nothing else changed', () => {
    const writes = w([{ rowId: 'r1', colId: 'title', text: 'B' }]), once = applyWrites(table(), writes, [], ctx)
    expect(cell(once, 'r1', 'title')).toBe('B')
    expect(applyWrites(table(), writes, [], ctx)).toEqual(once)
    expect(applyWrites(once, writes, [], ctx)).toBe(once)
  })
  it('leaves a cell alone when its value changed in the meantime', () => {
    const writes = w([{ rowId: 'r1', colId: 'title', text: 'B' }, { rowId: 'r2', colId: 'title', text: 'B' }])
    const out = applyWrites(changed('r1', 'title', 'C'), writes, [], ctx)
    expect([cell(out, 'r1', 'title'), cell(out, 'r2', 'title')]).toEqual(['C', 'B'])
  })
  it('leaves a column alone when its type changed in the meantime', () => {
    const d = { ...table(), columns: columns.map((c) => (c.id === 'title' ? { ...c, type: 'select', options: [] } : c)) } as DbFile
    expect(applyWrites(d, w([{ rowId: 'r1', colId: 'title', text: 'B' }]), [], ctx)).toBe(d)
  })
  it('does not fill down a value whose source changed in the meantime', () => {
    const g = shape(['r1', 'r2'], ['score']), plan = w(planFill(single({ ...slotOf('r1'), col: 'score' }), g, columns, (r, c) => cell(table(), r, c), 1))
    expect(cell(applyWrites(table(), plan, [], ctx), 'r2', 'score')).toBe(1)
    const d = changed('r1', 'score', 9)
    expect(applyWrites(d, plan, [], ctx)).toBe(d)
  })
  it('does not bring back a choice that was deleted', () => {
    const d = { ...table(), columns: columns.map((c) => (c.id === 'pick' ? { ...c, options: ['A'] } : c)) } as DbFile
    expect(applyWrites(d, w([{ rowId: 'r1', colId: 'pick', raw: { type: 'select', value: 'B' }, picked: true }]), [], ctx)).toBe(d)
  })
})

describe('values that do not belong in a column', () => {
  const col = (type: string, over = {}): DbColumn => ({ id: 'c', name: 'C', type, ...over }) as DbColumn
  const raw = (type: string, value: unknown, over = {}) => ({ raw: { type, value, ...over } }) as CellWrite
  it('does not copy leftovers of an earlier column type', () => {
    expect(fitCell(raw('date', '2026-02-30'), col('date'), 'date')).toBeNull()
    expect(fitCell(raw('number', '12abc'), col('number'), 'number')).toBeNull()
    expect(fitCell(raw('number', '12'), col('number'), 'number')).toEqual({ value: 12 })
    expect(fitCell(raw('text', true), col('text'), 'text')).toBeNull()
    expect(fitCell(raw('multiselect', [' x ', 'x', '']), col('multiselect'), 'multiselect')).toEqual({ value: ['x'], labels: ['x'] })
  })
  it('clears on an empty field only, not on one that holds spaces', () => {
    expect(fitCell({ text: '' }, col('number'), 'number')).toEqual({ value: undefined })
    for (const type of ['number', 'date', 'checkbox', 'select'] as const) expect(fitCell({ text: ' \t' }, col(type), type)).toBeNull()
    expect(fitCell({ text: '', raw: { type: 'rowlink', value: 'id' } }, col('text'), 'text')).toBeNull()
  })
  it('checks where links and files point before copying them', () => {
    const one = col('rowlink', { refDb: 'b.db' }), many = col('rowlink', { refDb: 'b.db', multiple: true })
    expect(fitCell(raw('rowlink', ['x', 'y'], { refDb: 'b.db', multiple: true }), one, 'text')).toBeNull()
    expect(fitCell(raw('rowlink', 'x', { refDb: 'b.db' }), many, 'text')).toEqual({ value: ['x'] })
    expect(fitCell(raw('rowlink', 'x', { refDb: 'c.db' }), one, 'text')).toBeNull()
    expect(fitCell(raw('file', ['[[a.png]]'], { table: 'other/t.db' }), col('file'), 'text', ['t.db'])).toBeNull()
    expect(fitCell(raw('file', ['[[a.png]]'], { table: 't.db' }), col('file'), 'text', ['t.db'])).toEqual({ value: ['[[a.png]]'] })
  })
  it('does not let a row become its own parent, directly or through others', () => {
    const d = { ...table(), columns: [...columns, { id: 'up', name: 'Up', type: 'rowlink', refDb: 't.db' }] } as DbFile
    const tree = { ...d, rows: d.rows.map((r) => (r.id === 'r2' ? { ...r, cells: { ...r.cells, up: 'r1' } } : r)) }, c = { ...ctx, tree: 'up' }
    const link = (rowId: string, value: string): CellWrite => ({ rowId, colId: 'up', raw: { type: 'rowlink', refDb: 't.db', value } })
    expect(applyWrites(tree, [link('r3', 'r3')], [], ctx)).toBe(tree)
    expect(applyWrites(tree, [link('r1', 'r2')], [], c)).toBe(tree)
    expect(cell(applyWrites(tree, [link('r1', 'r2'), link('r3', 'r2')], [], c), 'r3')).toBe('r2')
    function cell(x: DbFile, r: string) { return x.rows.find((y) => y.id === r)!.cells.up }
  })
  it('takes only known column fields from the clipboard', () => {
    const cells = JSON.stringify({ cols: [{ type: 'text', value: null, refDb: 5 }], cells: [['x']] }).replace(/"/g, '&quot;')
    const grid = decodeHtml(`<table data-amx-cells="${cells}"><tr><td>x</td></tr></table>`)!
    expect(grid.raw).toEqual({ cols: [{ type: 'text' }], cells: [['x']] } satisfies RawGrid)
    expect(planPaste(grid, at('r1', 'title'), shape(['r1']), null)!.writes[0].raw!.value).toBe('x')
  })
  it('reads merged web tables from the table, where columns stay in place', () => {
    const html = '<table><tr><td colspan="2">a</td><td>b</td></tr><tr><td>c</td><td>d</td><td>e</td></tr></table>'
    expect(readClipboard('a\tb\nc\td\te', html)!.text).toEqual([['a', '', 'b'], ['c', 'd', 'e']])
  })
})
