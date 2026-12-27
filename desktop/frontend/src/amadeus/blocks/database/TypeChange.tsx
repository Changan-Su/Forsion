/** 换列类型前先看一眼:原值 → 换成后的值。只在有格子换不过去、只换过去一部分、选项太多、或者可以拆开时出现。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, CircleAlert } from 'lucide-react'
import { MANY_OPTIONS, needsLook, previewConvert, splitLabels, type ConvertOptions, type ConvertTarget } from '@amadeus-shared/db/convert'
import type { CellValue, DbColumn, DbRow } from '@amadeus-shared/db/schema'
import { registerMessages, useI18n } from '../../../i18n'
import { dbIcon } from './databaseIcons'
import { isValueType } from './LeftoverText'
import { resolveBaseType } from './propertyTypes'
import './typeChange.css'

registerMessages({
  'dbconv.some': { zh: '{n} 格里 {ok} 格能换，{none} 格换不过去', en: '{ok} of {n} cells convert, {none} don’t' },
  'dbconv.partly': { zh: '{n} 格都能换，其中 {part} 格只换过去一部分', en: 'All {n} cells convert, {part} only in part' },
  'dbconv.all': { zh: '{n} 格都能换', en: 'All {n} cells convert' },
  'dbconv.newOptions': { zh: '会新建 {n} 个选项', en: 'Creates {n} options' },
  'dbconv.many': { zh: '会新建 {n} 个选项，更像是随便写的文字', en: 'Creates {n} options. This looks more like free text' },
  'dbconv.split': { zh: '按逗号、顿号拆开', en: 'Split at commas' },
  'dbconv.now': { zh: '现在', en: 'Now' },
  'dbconv.after': { zh: '换成{type}后', en: 'As {type}' },
  'dbconv.keepNote': { zh: '换不过去的格子留着原来的字，改了才会换掉。', en: 'Cells that don’t convert keep their text until you edit them.' },
  'dbconv.partNote': { zh: '只换过去一部分的，原来的内容也还在，换回原来的类型就能看到。', en: 'Partly converted cells keep their original content. Switch the type back to see it.' },
  'dbconv.cancel': { zh: '先不换', en: 'Not now' },
  'dbconv.apply': { zh: '换成{type}', en: 'Change to {type}' },
})

export const convertTarget = (type: string): ConvertTarget => ({ type, base: resolveBaseType(type) })
const canSplit = (rows: DbRow[], col: DbColumn, type: string): boolean =>
  type === 'multiselect' && rows.some((r) => { const v = r.cells[col.id]; return typeof v === 'string' && splitLabels(v).length > 1 })

/** 值类型之间换才走预览;换成公式、关联、引用这些要另外配置的,照旧直接换。 */
export const isConversion = (from: string, to: string): boolean => from !== to && isValueType(from) && isValueType(to)
export const wantsLook = (rows: DbRow[], col: DbColumn, type: string, split: boolean): boolean =>
  isConversion(col.type, type) && (needsLook(previewConvert(rows, col, convertTarget(type))) || (split && canSplit(rows, col, type)))

export function TypeChange({ col, type, label, rows, split: allowSplit, chip, onBack, onApply }: {
  col: DbColumn
  type: string
  label: string
  rows: DbRow[]
  /** 能不能改格子(拆开要写格子;笔记视图的格子在笔记里,不拆)。 */
  split: boolean
  /** 选项小块用什么颜色,跟换完以后一致。 */
  chip: (label: string, options: string[]) => string
  onBack: () => void
  onApply: (opts: ConvertOptions) => void
}) {
  const { t } = useI18n()
  const [split, setSplit] = useState(false)
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { back.current?.focus() }, [])
  const p = useMemo(() => previewConvert(rows, col, convertTarget(type), { split }, 5), [rows, col, type, split])
  const options = [...(col.options ?? []), ...p.newOptions]
  const show = (v: CellValue, was = false): ReactNode =>
    Array.isArray(v) ? v.map((x) => <span key={x} className={`amx-db-chip ${chip(x, options)}`}>{x}</span>)
      : typeof v === 'boolean' ? (v ? '✓' : '')
        : !was && resolveBaseType(type) === 'select' && v != null ? <span className={`amx-db-chip ${chip(String(v), options)}`}>{String(v)}</span> : <span className="amx-db-conv-text" title={String(v ?? '')}>{String(v ?? '')}</span>
  const head = p.none ? t('dbconv.some', { n: p.filled, ok: p.filled - p.none, none: p.none })
    : p.part ? t('dbconv.partly', { n: p.filled, part: p.part }) : t('dbconv.all', { n: p.filled })
  const many = p.newOptions.length > MANY_OPTIONS
  return (
    <div className="amx-db-type-menu amx-db-conv" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBack() }
    }}>
      <button ref={back} type="button" className="amx-db-opt amx-db-menu-back" onClick={onBack}>{dbIcon('moveLeft')}{t('dbembed.changeType')}</button>
      <p className="amx-db-conv-head">{head}</p>
      {p.newOptions.length > 0 && <div className="amx-db-conv-new">
        <span data-many={many || undefined}>{t(many ? 'dbconv.many' : 'dbconv.newOptions', { n: p.newOptions.length })}</span>
        <div>{p.newOptions.slice(0, 8).map((o) => <span key={o} className={`amx-db-chip ${chip(o, options)}`}>{o}</span>)}{p.newOptions.length > 8 && <span className="amx-db-blank">…</span>}</div>
      </div>}
      {allowSplit && canSplit(rows, col, type) && <button type="button" className="amx-db-opt amx-db-conv-split" role="switch" aria-checked={split} onClick={() => setSplit(!split)}>
        {t('dbconv.split')}<span className={`switch${split ? ' on' : ''}`} aria-hidden />
      </button>}
      <div className="amx-db-conv-table">
        <div><span>{t('dbconv.now')}</span><span /><span>{t('dbconv.after', { type: label })}</span></div>
        {p.sample.map((c) => <div key={c.rowId} data-fit={c.fit}>
          <span>{show(c.from, true)}</span><ArrowRight size={13} aria-hidden />
          <span>{c.fit === 'none' ? <span className="amx-db-kept"><CircleAlert size={13} aria-hidden /><span>{show(c.from, true)}</span></span> : show(c.to)}</span>
        </div>)}
      </div>
      {(p.none > 0 || p.part > 0) && <p className="amx-db-conv-note">{t(p.none ? 'dbconv.keepNote' : 'dbconv.partNote')}</p>}
      <div className="amx-db-conv-foot">
        <button type="button" className="btn ghost sm" onClick={onBack}>{t('dbconv.cancel')}</button>
        <button type="button" className="btn primary sm" onClick={() => onApply({ split })}>{t('dbconv.apply', { type: label })}</button>
      </div>
    </div>
  )
}
