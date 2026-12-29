/** Table change cards: one per table per message, after its last write; several changes read as one. */
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolEvent } from '../../types'
import { tableResultMeta, type TableChange, type TableRows } from '../../../../../tangu-agent/src/contracts/tableChange'
import { setLocaleGlobal, translate } from '../../i18n'
import { partitionToolSegment } from './EditorialMessage'
import { joinChanges, planTableCards, planTableQueries } from './tableCardPlan'
import { tableCardTitle, tableMadeTitle, tableUndoNote } from './TableChangeCards'

const columns = [{ id: 'n', name: 'Item', type: 'text' }, { id: 'a', name: 'Amount', type: 'number' }]
const change = (id: string, over: Partial<TableRows>, db = 'Finance/Bills.db'): TableChange => {
  const r = { columns, added: [], edited: [], deleted: [], ...over }
  return { v: 1, changeId: id, db, name: 'Bills', ...r, counts: { added: r.added.length, edited: r.edited.length, deleted: r.deleted.length, ...over.counts } }
}
const add = (id: string, n: string, a: number) => ({ id, cells: { n, a } })
const edit = (id: string, n: string, before: number, after: number) => ({ id, cells: { n, a: after }, changed: [{ col: 'a', before, after }] })
const ev = (id: string, tableChange?: TableChange, over: Partial<ToolEvent> = {}): ToolEvent => ({ id, name: 'amadeus_edit_rows', done: true, result: '{}', ...(tableChange ? { tableChange } : {}), ...over })
const t = (k: string, v?: Record<string, string | number>) => translate(k, v)
afterEach(() => setLocaleGlobal('zh'))

describe('planTableCards', () => {
  it('one card per table, on its last successful write, with every change id', () => {
    const events = [
      ev('q', undefined, { name: 'amadeus_query_table' }),
      ev('1', change('c1', { added: [add('r1', 'Lunch', 38)] })),
      ev('2', change('c2', { added: [add('x', 'Other', 1)] }, 'Other.db')),
      ev('3', change('c3', { edited: [edit('r9', 'Taxi', 20, 26)] })),
      ev('4', change('c4', { deleted: [add('r8', 'Old', 1)] }), { isError: true }),
      ev('5', change('c5', { deleted: [add('r8', 'Old', 1)] }), { parked: true }),
    ]
    const plan = planTableCards(events)
    expect([...plan.keys()].sort()).toEqual(['2', '3'])
    expect(plan.get('3')).toMatchObject({ ids: ['c1', 'c3'], counts: { added: 1, edited: 1, deleted: 0 } })
    const parts = partitionToolSegment(events, undefined, false, undefined, undefined, undefined, undefined, (e) => plan.get(e.id))
    expect(parts.filter((p) => p.t === 'table')).toHaveLength(2)
    expect(parts[0].t).toBe('tools')
  })
})

describe('planTableQueries', () => {
  const ask = (id: string, db: string, over: Partial<ToolEvent> = {}): ToolEvent => ({ id, name: 'amadeus_query_table', done: true, result: '{}', dbCard: { v: 1, db }, ...over })
  const ids = (events: ToolEvent[]): string[] => [...planTableQueries(events).keys()]
  it('one card per table: the last query wins', () => {
    expect(ids([ask('1', 'a.db'), ask('2', 'b.db'), ask('3', 'a.db')])).toEqual(['3', '2'])
    expect(ids([ask('1', 'a.db'), ask('2', 'a.db', { isError: true }), ask('3', 'a.db', { done: false }), ask('4', 'a.db', { dbCard: undefined })])).toEqual(['1'])
  })
  it('the same path in two libraries is two tables', () => {
    expect(ids([ask('1', 'a.db'), ask('2', 'a.db', { dbCard: { v: 1, db: 'a.db', vault: 'x' } })])).toEqual(['1', '2'])
    // the last query has no card: an earlier one with other conditions does not stand in for it
    expect(ids([ask('1', 'a.db'), ask('2', 'a.db', { dbCard: { v: 1, db: 'a.db', none: true } }), ask('3', 'b.db')])).toEqual(['3'])
  })
  it('a table the message also changed keeps only its change card', () => {
    const c = change('c1', { added: [add('r1', 'x', 1)] }, 'a.db')
    expect(ids([ask('1', 'a.db'), ask('2', 'b.db'), ev('3', c), ask('4', 'a.db')])).toEqual(['2'])
  })
})

describe('joinChanges', () => {
  it('a row added then edited is one added row with its final values', () => {
    const j = joinChanges([change('1', { added: [add('r1', 'Lunch', 38)] }), change('2', { edited: [edit('r1', 'Lunch', 38, 40)] })])
    expect(j.added).toEqual([{ id: 'r1', cells: { n: 'Lunch', a: 40 } }])
    expect(j.counts).toEqual({ added: 1, edited: 0, deleted: 0 })
  })
  it('a cell edited twice goes from its first value to its last; back to the start = no change', () => {
    const a = joinChanges([change('1', { edited: [edit('r1', 'Taxi', 20, 26)] }), change('2', { edited: [edit('r1', 'Taxi', 26, 30)] })])
    expect(a.edited[0].changed).toEqual([{ col: 'a', before: 20, after: 30 }])
    expect(a.counts.edited).toBe(1)
    const b = joinChanges([change('1', { edited: [edit('r1', 'Taxi', 20, 26)] }), change('2', { edited: [edit('r1', 'Taxi', 26, 20)] })])
    expect([b.edited.length, b.counts.edited]).toEqual([0, 0])
  })
  it('added then deleted is not there; edited then deleted shows the row as it was', () => {
    const j = joinChanges([
      change('1', { added: [add('r1', 'Lunch', 38)], edited: [edit('r2', 'Taxi', 20, 26)] }),
      change('2', { deleted: [add('r1', 'Lunch', 38), add('r2', 'Taxi', 26)] }),
    ])
    expect(j.added).toEqual([]); expect(j.edited).toEqual([])
    expect(j.deleted).toEqual([add('r2', 'Taxi', 20)])
    expect(j.counts).toEqual({ added: 0, edited: 0, deleted: 1 })
  })
  it('a cell emptied by a later edit is empty on the card, and new options add up', () => {
    const clear = { id: 'r1', cells: { n: 'Lunch' }, changed: [{ col: 'a', before: 38, after: null }] }
    const o = (v: string) => ({ col: 'c', name: 'Category', values: [v] })
    expect(joinChanges([change('1', { added: [add('r1', 'Lunch', 38)] }), change('2', { edited: [clear] })]).added).toEqual([{ id: 'r1', cells: { n: 'Lunch' } }])
    expect(joinChanges([change('1', { edited: [edit('r1', 'Lunch', 20, 38)] }), change('2', { edited: [clear] })]).edited[0].cells).toEqual({ n: 'Lunch' })
    expect(joinChanges([change('1', { added: [add('r1', 'a', 1)], newOptions: [o('x')] }), change('2', { added: [add('r2', 'b', 1)], newOptions: [o('y')] })]).newOptions).toEqual([o('x'), o('y')])
  })
  it('totals follow the calls when the lists were cut', () => {
    const j = joinChanges([change('1', { added: [add('r1', 'a', 1)], counts: { added: 120, edited: 0, deleted: 0 } }), change('2', { added: [add('r2', 'b', 1)] })])
    expect(j.counts.added).toBe(121)
  })
})

describe('texts', () => {
  it('title and undo note', () => {
    expect(tableCardTitle({ name: '账单', counts: { added: 2, edited: 0, deleted: 0 } }, t)).toBe('账单 · 加了 2 行')
    expect(tableUndoNote({ removed: 2, restored: 0, reinserted: 0, kept: 0 }, t)).toBe('已撤销新增的 2 行')
    expect(tableUndoNote({ removed: 0, restored: 3, reinserted: 0, kept: 1 }, t)).toBe('还原了 3 处，1 处之后又改过，保留未动')
    setLocaleGlobal('en')
    expect(tableCardTitle({ name: 'Bills', counts: { added: 1, edited: 4, deleted: 0 } }, t)).toBe('Bills · added 1 row, changed 4 rows')
    expect(tableUndoNote({ removed: 0, restored: 1, reinserted: 0, kept: 0 }, t)).toBe('Restored 1 place')
  })
})

describe('tableResultMeta', () => {
  it('reads only the table tools, and nothing malformed', () => {
    const tableChange = change('c1', { added: [add('r1', 'a', 1)] })
    expect(tableResultMeta('amadeus_add_rows', { tableChange }).tableChange?.changeId).toBe('c1')
    expect(tableResultMeta('mcp__x__add', { tableChange })).toEqual({})
    expect(tableResultMeta('amadeus_add_rows', { tableChange: { ...tableChange, columns: 1 } })).toEqual({})
    expect(tableResultMeta('amadeus_query_table', { dbCard: { v: 1, db: 'a.db' } })).toEqual({ dbCard: { v: 1, db: 'a.db' } })
    expect(tableResultMeta('amadeus_query_table', { dbCard: { v: 1, db: 'a'.repeat(2000) } })).toEqual({})
  })
})

describe('a table the message made', () => {
  const design = { v: 1 as const, action: 'create' as const, changeId: 'tc_new', db: 'New.db', name: 'New', columns: 3, views: 1 }
  const made = (over: Partial<ToolEvent> = {}): ToolEvent => ev('m', undefined, { name: 'amadeus_create_table', tableDesign: design, dbCard: { v: 1, db: 'New.db', view: 'v1' }, ...over })
  it('has its table card with the line above, also when a later query draws the card', () => {
    expect(planTableQueries([made()]).get('m')).toMatchObject({ db: 'New.db', made: design })
    const later = ev('q', undefined, { name: 'amadeus_query_table', dbCard: { v: 1, db: 'New.db' } })
    expect([...planTableQueries([made(), later])]).toMatchObject([['q', { made: design }]])
  })
  it('keeps the line when there is no card to draw', () => {
    expect(planTableQueries([made({ dbCard: undefined })]).get('m')).toMatchObject({ made: design, lineOnly: true })
    expect([...planTableQueries([made({ isError: true })])]).toEqual([])
  })
  it('with rows added: one change card, and undo starts from the new table', () => {
    const events = [made(), ev('a', change('c1', { added: [add('r1', 'Lunch', 38)] }, 'New.db'))]
    expect([...planTableQueries(events)]).toEqual([])
    expect(planTableCards(events).get('a')).toMatchObject({ ids: ['tc_new', 'c1'], made: design })
    const noUndo = [made({ tableDesign: { ...design, changeId: undefined } }), events[1]!]
    expect(planTableCards(noUndo).get('a')!.ids).toEqual(['c1'])
  })
  it('says what was made and what undo did, in both languages', () => {
    const none = { restored: 0, removed: 0, reinserted: 0, kept: 0 }
    expect(tableMadeTitle(design, t)).toBe('新建了「New」：3 列、1 个视图')
    expect(tableUndoNote({ ...none, removed: 2, table: 'removed' }, t)).toBe('这张表已移到回收站')
    expect(tableUndoNote({ ...none, removed: 2, table: 'removed' }, t, true)).toBe('这张表已从在线智库里移除')
    expect(tableUndoNote({ ...none, removed: 1, table: 'failed' }, t)).toBe('已撤销新增的 1 行。表还在，这次没能移除，可以再撤销一次')
    expect(tableUndoNote({ ...none, removed: 1, table: 'kept' }, t)).toBe('已撤销新增的 1 行。表后来有改动，已保留整张表')
    setLocaleGlobal('en')
    expect(tableMadeTitle(design, t)).toBe('Created “New”: 3 columns, 1 view')
    expect(tableUndoNote({ ...none, removed: 1, table: 'kept' }, t)).toBe('Removed 1 added row. The table changed since, so it stays')
  })
})

describe('a table whose setup the message changed', () => {
  const setup = (id: string, lines: object[], over: object = {}) => ({ v: 1 as const, action: 'change' as const, changeId: id, db: 'Sign.db', name: 'Sign', lines, ...over }) as never
  const line = { k: 'q+', name: 'Diet?', n: 2, what: ['required'], form: 'Form' }
  it('one card with rows of the same message: setup first, one undo, and no table card next to it', () => {
    const events = [
      ev('s', undefined, { name: 'amadeus_change_table', tableSetup: setup('t1', [line], { form: 'Form' }) }),
      ev('a', change('c1', { added: [add('r1', 'Lunch', 38)] }, 'Sign.db')),
      ev('s2', undefined, { name: 'amadeus_change_table', tableSetup: setup('t2', [{ k: 'col+', name: 'X', type: 'text' }]) }),
      ev('q', undefined, { name: 'amadeus_query_table', dbCard: { v: 1, db: 'Sign.db', view: 'v' } }),
    ]
    const cards = planTableCards(events)
    expect([...cards.keys()]).toEqual(['s2'])
    expect(cards.get('s2')).toMatchObject({ ids: ['t1', 'c1', 't2'], form: 'Form', lines: [{ k: 'q+' }, { k: 'col+' }], counts: { added: 1 } })
    expect(planTableQueries(events).size).toBe(0)
    expect(tableCardTitle(cards.get('s2')!, t)).toBe('Sign · 改了 2 处，加了 1 行')
    setLocaleGlobal('en')
    expect(tableCardTitle(cards.get('s2')!, t)).toBe('Sign · made 2 changes, added 1 row')
  })
  it('is read from the result of its own tool only, and nothing malformed', () => {
    const good = setup('t1', [line])
    expect(tableResultMeta('amadeus_change_table', { tableDesign: good })).toEqual({ tableSetup: good })
    expect(tableResultMeta('amadeus_create_table', { tableDesign: good })).toEqual({})
    expect(tableResultMeta('amadeus_change_table', { tableDesign: setup('t1', 'x' as never) })).toEqual({})
  })
})
