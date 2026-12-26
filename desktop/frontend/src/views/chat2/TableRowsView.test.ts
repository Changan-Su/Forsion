/** Table rows on the change card and the approval card: plain text only, same option colours as the table itself. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { TableApproval, TableRows } from '../../../../../tangu-agent/src/contracts/tableChange'
import { OPTION_COLOR_NAMES, optionColorClass } from '../../amadeus/blocks/database/optionColors'
import { chipClass } from '../../amadeus/blocks/database/DatabaseEmbed'
import { setLocaleGlobal, translate } from '../../i18n'
import { tableQuestion } from '../../components/ApprovalCard'
import { TableRowsView, chipTone, dateText } from './TableRowsView'

const columns = [
  { id: 'n', name: 'Item', type: 'text' },
  { id: 'c', name: 'Category', type: 'select', chips: { Food: 0, Travel: 1, Coffee: 'yellow' } },
  { id: 'd', name: 'Date', type: 'date' },
  { id: 'a', name: 'Amount', type: 'number', unitPrefix: '¥' },
]
const row = (id: string, n: string, c: string, a: number) => ({ id, cells: { n, c, d: '2026-12-25', a } })
const rows = (over: Partial<TableRows> = {}): TableRows => ({ columns, added: [], edited: [], deleted: [], counts: { added: 0, edited: 0, deleted: 0 }, ...over })
const html = (r: TableRows, props: Partial<Parameters<typeof TableRowsView>[0]> = {}): string => renderToStaticMarkup(createElement(TableRowsView, { rows: r, first: 5, mode: 'record', ...props }))
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length

afterEach(() => setLocaleGlobal('zh'))

describe('option colours', () => {
  it('match the table: by place in the list, by the colour the user picked', () => {
    const options = Array.from({ length: 12 }, (_, i) => `o${i}`)
    options.forEach((o, i) => expect(`amx-chip-c${chipTone({ id: 'c', name: '', type: 'select', chips: { [o]: i } }, o)}`).toBe(chipClass(o, options)))
    for (const name of OPTION_COLOR_NAMES) expect(`amx-chip-c${chipTone({ id: 'c', name: '', type: 'select', chips: { x: name } }, 'x')}`).toBe(optionColorClass(name))
  })
  it('a value named like an object property has no colour of its own', () => {
    expect(chipTone({ id: 'c', name: '', type: 'select', chips: { a: 1 } }, 'constructor')).toBe(8)
    expect(chipTone({ id: 'c', name: '', type: 'select', chips: { a: 'toString' } }, 'a')).toBe(8)
  })
})

describe('rows', () => {
  it('formats money and dates, right-aligns numbers', () => {
    const s = html(rows({ added: [row('1', 'Lunch', 'Food', 38)], counts: { added: 1, edited: 0, deleted: 0 } }))
    expect(s).toContain('¥38')
    expect(s).toContain(dateText('2026-12-25'))
    expect(s).toContain('data-tone="8"')
    expect(s).toMatch(/<td class="num"/)
    expect(s).toContain('data-kind="added"')
  })
  it('calendar dates read as dates, numbers keep their prefix, new options are named', () => {
    const cols = [{ id: 'k', name: 'When', type: 'calendarDate' }, { id: 'no', name: 'No', type: 'autonumber', prefix: 'INV-' }]
    const s = html(rows({ columns: cols, added: [{ id: '1', cells: { k: '2026-12-25T10:00', no: 7 } }], counts: { added: 1, edited: 0, deleted: 0 }, newOptions: [{ col: 'c', name: '分类', values: ['咖啡', '甜点'] }] }))
    expect(s).toContain(dateText('2026-12-25T10:00')); expect(s).not.toContain('T10:00')
    expect(s).toContain('INV-7')
    expect(s).toContain('「分类」新加了选项：咖啡、甜点')
  })
  it('an edit shows old → new, with the changed columns last', () => {
    const s = html(rows({ edited: [{ ...row('1', 'Latte', 'Coffee', 30), changed: [{ col: 'c', before: 'Food', after: 'Coffee' }] }], counts: { added: 0, edited: 1, deleted: 0 } }))
    expect(s.indexOf('Category')).toBeGreaterThan(s.indexOf('Amount'))
    expect(s.indexOf('Food')).toBeLessThan(s.indexOf('Coffee'))
    expect(s).toContain('trv-old')
  })
  it('a cell that was empty shows only the new value; a cleared one says so', () => {
    const s = html(rows({ edited: [{ ...row('1', 'Latte', 'Coffee', 30), changed: [{ col: 'c', before: null, after: 'Coffee' }, { col: 'd', before: '2026-12-01', after: null }] }], counts: { added: 0, edited: 1, deleted: 0 } }))
    expect(count(s, /trv-old/g)).toBe(1)
    expect(s).toContain(translate('tablerows.empty'))
  })
  it('counts what is not listed from the real total', () => {
    const s = html(rows({ deleted: [1, 2, 3, 4, 5, 6].map((i) => row(String(i), `r${i}`, 'Food', i)), counts: { added: 0, edited: 0, deleted: 26 } }), { first: 3, mode: 'ask' })
    expect(count(s, /data-kind="deleted"/g)).toBe(3)
    expect(s).toContain('还有 23 行')
    expect(s).toMatch(/<button[^>]*trv-more/)
  })
  it('table text stays text: no link, no image, no markup, no hidden or reordering characters', () => {
    const s = html(rows({ added: [row('1', '[x](https://e.example) ![i](https://e.example/a.png) <img src=x>\u202egpj.exe\u200b', 'Food', 1)], counts: { added: 1, edited: 0, deleted: 0 } }))
    expect(s).not.toMatch(/<a |<img|\u202e|\u200b/)
    expect(s).toContain('&lt;img src=x&gt;')
  })
})

describe('approval question', () => {
  const ask = (action: TableApproval['action'], n: number): TableApproval => ({ v: 1, action, name: '账单', db: 'a.db', overwrites: 0, ...rows({ counts: { added: 0, edited: 0, deleted: 0, [{ add: 'added', edit: 'edited', delete: 'deleted' }[action]]: n } as TableRows['counts'] }) })
  const t = (k: string, v?: Record<string, unknown>) => translate(k, v as Record<string, string | number>)
  it('names the table and the number of rows in both languages', () => {
    expect(tableQuestion(ask('delete', 5), t)).toBe('从「账单」删掉 5 行？')
    expect(tableQuestion(ask('edit', 26), t)).toBe('改「账单」的 26 行？')
    setLocaleGlobal('en')
    expect(tableQuestion(ask('add', 1), t)).toBe('Add 1 row to “账单”?')
  })
})
