/** 勾着几行时底下浮着的一条:改一个属性、复制、删除。 */
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, SlidersHorizontal, Trash2, X } from 'lucide-react'
import type { CellValue, ColumnType, DbColumn } from '@amadeus-shared/db/schema'
import { registerMessages, useI18n } from '../../../i18n'
import { useGrid } from './gridStore'
import type { GridSlot } from './gridSelection'
import type { Grid } from './useGridSelection'

registerMessages({
  'dbbulk.count': { zh: '已选 {n} 行', en: '{n} selected' },
  'dbbulk.edit': { zh: '改一个属性', en: 'Edit a property' },
  'dbbulk.copy': { zh: '复制', en: 'Copy' },
  'dbbulk.delete': { zh: '删除', en: 'Delete' },
  'dbbulk.done': { zh: '取消选中', en: 'Clear selection' },
  'dbbulk.which': { zh: '改哪一项', en: 'Which property' },
  'dbbulk.back': { zh: '返回属性列表', en: 'All properties' },
  'dbbulk.setTo': { zh: '{n} 行的「{name}」都改成', en: 'Set “{name}” in {n} rows to' },
  'dbbulk.checked': { zh: '勾上', en: 'Checked' },
  'dbbulk.unchecked': { zh: '不勾', en: 'Unchecked' },
  'dbbulk.apply': { zh: '应用', en: 'Apply' },
  'dbbulk.clear': { zh: '清空', en: 'Clear' },
  'dbbulk.value': { zh: '新内容', en: 'New value' },
})

export interface BulkColumn { col: DbColumn; base: ColumnType; icon: ReactNode }
interface At { x: number; y: number; anchorTop: number }
export interface BulkBarProps {
  grid: Grid
  readOnly: boolean
  /** 能一次改很多行的列。 */
  columns: () => BulkColumn[]
  chip: (col: DbColumn, label: string) => string
  /** text 按贴进来的字处理(数字、日期换不过去的会报出来)。 */
  onSet: (rows: readonly GridSlot[], col: DbColumn, to: { value: CellValue | undefined } | { text: string }) => void
  onDelete: (rows: readonly GridSlot[]) => void
  renderPop: (at: At, onClose: () => void, children: ReactNode) => ReactNode
}

export function BulkBar({ grid, readOnly, columns, chip, onSet, onDelete, renderPop }: BulkBarProps) {
  const { t } = useI18n()
  const checked = useGrid(grid.store, (s) => s.checked)
  const [pop, setPop] = useState<At | null>(null)
  const [picked, setPicked] = useState<BulkColumn | null>(null)
  const rows = checked.size ? grid.checkedRows() : []
  if (!rows.length) return null
  const open = (e: MouseEvent<HTMLElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    setPicked(null); setPop({ x: r.left, y: r.bottom + 10, anchorTop: r.top - 10 })
  }
  const close = (): void => { setPop(null); setPicked(null) }
  const hold = (e: MouseEvent): void => e.preventDefault() // 焦点留在表里,⌘C 和 Esc 接着能用
  return <><div className="amx-db-bulk">
    <div className="amx-db-bulkbar" role="toolbar" aria-label={t('dbbulk.count', { n: rows.length })} onMouseDown={hold}>
      <span>{t('dbbulk.count', { n: rows.length })}</span>
      <span className="amx-db-bulksep" aria-hidden />
      {!readOnly && <button type="button" data-bulk="edit" aria-haspopup="menu" aria-expanded={!!pop} onClick={open}><SlidersHorizontal />{t('dbbulk.edit')}</button>}
      <button type="button" data-bulk="copy" onClick={() => grid.copy()}><Copy />{t('dbbulk.copy')}</button>
      {!readOnly && <button type="button" data-bulk="delete" data-danger="" onClick={() => onDelete(rows)}><Trash2 />{t('dbbulk.delete')}</button>}
      <span className="amx-db-bulksep" aria-hidden />
      <button type="button" data-bulk="done" aria-label={t('dbbulk.done')} title={t('dbbulk.done')} onClick={() => grid.clear()}><X /></button>
    </div>
  </div>
    {pop && renderPop(pop, close, picked
      ? <BulkValue key={picked.col.id} {...picked} count={rows.length} chip={chip} onBack={() => setPicked(null)} onSet={(to) => { onSet(rows, picked.col, to); close() }} />
      : <>
        <div className="amx-db-bulklabel">{t('dbbulk.which')}</div>
        {columns().map((c) => <button key={c.col.id} type="button" className="amx-db-opt" data-bulk-col={c.col.id} onClick={() => setPicked(c)}>
          <span className="amx-db-th-icon" aria-hidden>{c.icon}</span>{c.col.name}<ChevronRight className="amx-db-bulknext" size={14} aria-hidden />
        </button>)}
      </>)}
  </>
}

function BulkValue({ col, base, count, chip, onBack, onSet }: BulkColumn & { count: number; chip: BulkBarProps['chip']; onBack: () => void; onSet: (to: { value: CellValue | undefined } | { text: string }) => void }) {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [many, setMany] = useState<string[]>([])
  const picks = base === 'select' || base === 'multiselect'
  const dated = base === 'date' || col.type === 'calendarDate'
  const choose = (o: string): void => {
    if (base === 'select') onSet({ value: o })
    else setMany((cur) => (cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]))
  }
  return <>
    <button type="button" className="amx-db-opt" onClick={onBack}><ChevronLeft size={14} aria-hidden />{t('dbbulk.back')}</button>
    <div className="amx-db-bulklabel">{t('dbbulk.setTo', { n: count, name: col.name })}</div>
    {picks && (col.options ?? []).map((o) => <button key={o} type="button" className="amx-db-opt" data-bulk-option={o} aria-pressed={base === 'multiselect' ? many.includes(o) : undefined} onClick={() => choose(o)}>
      <span className={`amx-db-chip ${chip(col, o)}`}>{col.optionLabels?.[o] ?? o}</span>{many.includes(o) && <Check className="amx-db-bulknext" size={14} aria-hidden />}
    </button>)}
    {base === 'checkbox' && <>
      <button type="button" className="amx-db-opt" data-bulk-option="on" onClick={() => onSet({ value: true })}>{t('dbbulk.checked')}</button>
      <button type="button" className="amx-db-opt" data-bulk-option="off" onClick={() => onSet({ value: undefined })}>{t('dbbulk.unchecked')}</button>
    </>}
    {!picks && base !== 'checkbox' && <form className="amx-db-bulkfield" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onSet({ text }) }}>
      <input className="amx-db-pop-input" type={dated ? 'date' : 'text'} inputMode={base === 'number' ? 'decimal' : undefined} autoFocus aria-label={t('dbbulk.value')} placeholder={t('dbbulk.value')} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="amx-db-bulkapply">{t('dbbulk.apply')}</button>
    </form>}
    {many.length > 0 && <div className="amx-db-bulkfield"><button type="button" className="amx-db-bulkapply" onClick={() => onSet({ value: many })}>{t('dbbulk.apply')}</button></div>}
    {base !== 'checkbox' && <button type="button" className="amx-db-opt amx-db-opt-clear" data-bulk-option="clear" onClick={() => onSet({ value: undefined })}>{t('dbbulk.clear')}</button>}
  </>
}
