/**
 * Rows of a table as plain, read-only text: the body of the change card (views/chat2/TableChangeCards) and of the approval
 * card. Every name and value comes from the user's table, possibly typed by someone else, so nothing here is a link, an
 * image or markup, and characters that hide or reorder text are taken out.
 */
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import type { CellValue } from '../../../../../tangu-agent/src/contracts/db/types'
import type { TableColumnInfo, TableRowEdit, TableRowInfo, TableRows } from '../../../../../tangu-agent/src/contracts/tableChange'
import { formatNumber } from '@amadeus-shared/db/numberFormat'
import { parseCalDate, splitSide } from '../../../../../tangu-agent/src/contracts/db/calDate'
import { registerMessages, useI18n } from '../../i18n'
import { formatDate, toDate } from '../../format/time'
import { cleanTableText } from '../../approvalReason'
import './TableRowsView.css'

registerMessages({
  'tablerows.more': { zh: '还有 {n} 行', en: '{n} more rows' },
  'tablerows.oneMore': { zh: '还有 1 行', en: '1 more row' },
  'tablerows.newOptions': { zh: '「{name}」新加了选项：{values}', en: 'New options in “{name}”: {values}' },
  'tablerows.sep': { zh: '、', en: ', ' },
  'tablerows.empty': { zh: '空', en: 'Empty' },
  'tablerows.yes': { zh: '是', en: 'Yes' },
  'tablerows.no': { zh: '否', en: 'No' },
  'tablerows.untitled': { zh: '（没有名字）', en: '(no name)' },
})

/** Same order as DatabaseEmbed's option colours (CHIP_ORDER) and names (optionColors CHIP_OF); TableRowsView.test compares them. */
const CHIP_ORDER = [8, 5, 3, 2, 6, 1, 4, 7, 0]
const CHIP_NAMES: Record<string, number> = { red: 0, orange: 1, yellow: 2, green: 3, teal: 4, blue: 5, purple: 6, magenta: 7, grey: 8, brown: 10 }
export function chipTone(col: TableColumnInfo, value: string): number {
  const at = col.chips && Object.hasOwn(col.chips, value) ? col.chips[value] : undefined
  if (typeof at === 'string') return Object.hasOwn(CHIP_NAMES, at) ? CHIP_NAMES[at] : 8
  return typeof at === 'number' && at >= 0 ? CHIP_ORDER[Math.trunc(at) % CHIP_ORDER.length] : 8
}

const blank = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)
const DATES = new Set(['date', 'calendarDate', 'created', 'updated'])

/** `2026-12-25` → Dec 25; with times and ranges as the table writes them. Anything unreadable stays as stored. */
export function dateText(v: string): string {
  const cal = parseCalDate(v)
  if (!cal) return v
  const side = (s: string): { day: string; time: string; ok: boolean } => {
    const { date, time } = splitSide(s)
    const at = toDate(`${date}T00:00:00`)
    return { day: at ? formatDate(at) : '', time, ok: !!at }
  }
  const a = side(cal.start)
  if (!a.ok) return v
  const left = a.time ? `${a.day} ${a.time}` : a.day
  if (!cal.end) return left
  const b = side(cal.end)
  if (!b.ok) return v
  if (a.day === b.day) return b.time ? `${left}–${b.time}` : left
  return `${left} → ${b.time ? `${b.day} ${b.time}` : b.day}`
}

type T = (k: string, v?: Record<string, string | number>) => string

function cellText(col: TableColumnInfo, v: CellValue | undefined, t: T): string {
  if (blank(v)) return ''
  if (typeof v === 'boolean') return t(v ? 'tablerows.yes' : 'tablerows.no')
  if (col.type === 'autonumber') return cleanTableText(`${col.prefix ?? ''}${v}`)
  if (typeof v === 'number') return cleanTableText(formatNumber(v, col))
  if (Array.isArray(v)) return cleanTableText(v.join(', '))
  return cleanTableText(DATES.has(col.type) ? dateText(v as string) : String(v))
}

function Cell({ col, v }: { col: TableColumnInfo; v: CellValue | undefined }): ReactNode {
  const { t } = useI18n()
  const text = cellText(col, v, t)
  if (!text) return null
  const chips = col.type === 'select' && typeof v === 'string' ? [v] : col.type === 'multiselect' && Array.isArray(v) ? v : null
  if (!chips && !(col.chips && typeof v === 'string' && Object.hasOwn(col.chips, v))) return <>{text}</>
  return <>{(chips ?? [String(v)]).map((x, i) => <span key={i} className="trv-chip" data-tone={chipTone(col, x)}>{cleanTableText(x)}</span>)}</>
}

type Kind = 'added' | 'edited' | 'deleted'
interface Line { kind: Kind; row: TableRowInfo; changed?: TableRowEdit['changed'] }

const isNumber = (c: TableColumnInfo, lines: Line[]): boolean => c.type === 'number' || (!!lines.length && lines.some((l) => typeof l.row.cells[c.id] === 'number') && lines.every((l) => blank(l.row.cells[c.id]) || typeof l.row.cells[c.id] === 'number'))

export interface TableRowsViewProps {
  rows: TableRows
  /** Draw this many rows first; the rest unfold. */
  first: number
  /** `record`: what happened (new rows tinted, deleted rows struck). `ask`: what is about to happen, all rows readable. */
  mode: 'record' | 'ask'
  /** Right end of the last line (the open button, a warning). */
  foot?: ReactNode
}

export function TableRowsView({ rows, first, mode, foot }: TableRowsViewProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const lines = useMemo<Line[]>(() => [
    ...rows.added.map((row): Line => ({ kind: 'added', row })),
    ...rows.edited.map((row): Line => ({ kind: 'edited', row, changed: row.changed })),
    ...rows.deleted.map((row): Line => ({ kind: 'deleted', row })),
  ], [rows])
  // Only edits: the columns that change go last, next to each other, after the ones that tell the rows apart.
  const columns = useMemo(() => {
    if (lines.some((l) => l.kind !== 'edited')) return rows.columns
    const hit = new Set(lines.flatMap((l) => l.changed!.map((c) => c.col)))
    const [head, ...rest] = rows.columns
    return head ? [head, ...rest.filter((c) => !hit.has(c.id)), ...rest.filter((c) => hit.has(c.id))] : []
  }, [rows, lines])
  const shown = open ? lines : lines.slice(0, first)
  const total = rows.counts.added + rows.counts.edited + rows.counts.deleted
  const left = Math.max(0, total - shown.length)
  const leftText = left === 1 ? t('tablerows.oneMore') : t('tablerows.more', { n: left })
  return (
    <div className="trv" data-mode={mode} data-table-rows={shown.length}>
      <div className="trv-scroll">
        <table className="trv-table">
          <thead>
            <tr>{columns.map((c) => <th key={c.id} scope="col" className={isNumber(c, lines) ? 'num' : undefined}>{cleanTableText(c.name)}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((l) => (
              <tr key={`${l.kind}:${l.row.id}`} data-kind={l.kind}>
                {columns.map((c, i) => {
                  const edit = l.changed?.find((x) => x.col === c.id)
                  const cls = [i === 0 ? 'name' : '', isNumber(c, lines) ? 'num' : '', DATES.has(c.type) && !edit ? 'dim' : ''].filter(Boolean).join(' ') || undefined
                  if (!edit) return <td key={c.id} className={cls}>{i === 0 && blank(l.row.cells[c.id]) ? <span className="trv-none">{t('tablerows.untitled')}</span> : <span className="trv-val"><Cell col={c} v={l.row.cells[c.id]} /></span>}</td>
                  return (
                    <td key={c.id} className={cls} data-changed="">
                      <span className="trv-edit">
                        {!blank(edit.before) && <Fragment><span className="trv-old"><Cell col={c} v={edit.before} /></span><span className="trv-arrow" aria-hidden="true">→</span></Fragment>}
                        {blank(edit.after) ? <span className="trv-none">{t('tablerows.empty')}</span> : <span className="trv-new"><Cell col={c} v={edit.after} /></span>}
                      </span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.newOptions?.map((o, i) => <div key={i} className="trv-note">{t('tablerows.newOptions', { name: cleanTableText(o.name), values: o.values.map((x) => cleanTableText(String(x))).join(t('tablerows.sep')) })}</div>)}
      {(left > 0 || foot) && (
        <div className="trv-foot">
          {left > 0 && (shown.length < lines.length
            ? <button type="button" className="trv-more" onClick={() => setOpen(true)}>{leftText}</button>
            : <span>{leftText}</span>)}
          {foot && <span className="trv-foot-end">{foot}</span>}
        </div>
      )}
    </div>
  )
}
