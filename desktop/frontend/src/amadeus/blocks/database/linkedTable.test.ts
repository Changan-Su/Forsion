import { describe, expect, it } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { WidgetTableLink } from '../../../../../../tangu-agent/src/contracts/widgetLink'
import { MISSING_FIELD } from '../../../../../../tangu-agent/src/contracts/intelligentUiExpr'
import { linkedRowsOf } from './linkedTable'

const db = (): DbFile => ({
  version: 2, name: 'Bills', tableId: 't1',
  columns: [
    { id: 'a', name: 'Item', type: 'text' }, { id: 'b', name: 'Amount', type: 'number' }, { id: 'd', name: 'Shop', type: 'rowlink', refDb: 'Shops.db' },
    { id: 'e', name: 'Double', type: 'formula', formula: '{Amount} * 2' },
  ],
  rows: [{ id: 'r1', cells: { a: 'Tea', b: 3, d: 's1' } }, { id: 'r2', cells: { a: 'Rice', b: 12 } }, { id: 'r3', cells: { a: 'Soup' } }],
  views: [{ id: 'v1', name: 'All', type: 'table' }, { id: 'v2', name: 'Big first', type: 'table', filters: [{ colId: 'b', op: 'gt', value: 1 }], sorts: [{ colId: 'b', dir: 'desc' }] }],
} as unknown as DbFile)
const shops = { version: 2, name: 'Shops', columns: [{ id: 'n', name: 'Name', type: 'text' }], rows: [{ id: 's1', cells: { n: 'Corner' } }] } as unknown as DbFile
const link: WidgetTableLink = { v: 1, t: 't1', db: 'Bills.db', name: 'Bills', at: '', fields: [{ f: 'Item', c: 'a', n: 'Item' }, { f: 'cost', c: 'b', n: 'Amount' }] }
const rows = (over: Partial<WidgetTableLink> = {}, data = db()) => linkedRowsOf({ ...link, ...over }, data, ['Item', 'cost', 'Double', 'Shop'], (p) => (p === 'Shops.db' ? shops : null))

describe('rows of a linked table as the records of a card', () => {
  it('reads by column id, with computed columns, and titles of linked rows', () => {
    const r = rows()
    expect(r.rows[0]).toEqual({ id: 'r1', cells: { Item: 'Tea', cost: 3, Double: 6, Shop: ['Corner'] } })
    expect(r.rows[2].cells.cost).toBeNull()
    expect(r).toMatchObject({ gone: [], unmatched: [], sorted: false })
  })
  it('follows the saved view: its filter and its order', () => {
    expect(rows({ view: 'v2' })).toMatchObject({ sorted: true, rows: [{ id: 'r2' }, { id: 'r1' }] })
  })
  it('shows all rows when the view was deleted', () => {
    expect(rows({ view: 'gone' }).rows).toHaveLength(3)
  })
  it('goes on after a rename, and marks a column that was deleted', () => {
    const named = db(); named.columns[1].name = 'Price'
    expect(rows({}, named).rows[1].cells.cost).toBe(12)
    const cut = db(); cut.columns = cut.columns.filter((c) => c.id !== 'b')
    const r = rows({}, cut)
    expect(r.gone.map((x) => x.f)).toEqual(['cost'])
    expect(r.rows[0].cells.cost).toBe(MISSING_FIELD)
  })
  it('shows a dash for a lookup through a table that cannot be read', () => {
    const d = db(); d.columns.push({ id: 'f', name: 'Town', type: 'lookup', lookupRel: 'd', lookupCol: 'n' } as never)
    expect(linkedRowsOf(link, d, ['Town'], () => null).rows[0].cells.Town).toBe(MISSING_FIELD)
  })
  it('knows which values are dates', () => {
    const d = db(); d.columns.push({ id: 'g', name: 'Day', type: 'date' } as never)
    d.rows[0].cells = { ...d.rows[0].cells, a: '2026-01-02', g: '2026-12-01' }
    expect([...linkedRowsOf(link, d, ['Day'], () => null).dates]).toEqual(['2026-12-01'])
  })
})
