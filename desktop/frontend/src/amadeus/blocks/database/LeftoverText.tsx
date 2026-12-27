/** 换过列类型后显示不出来的格子:原来的字还在盘上,用灰字画出来,旁边一个小记号。 */
import { useEffect } from 'react'
import { CircleAlert, X } from 'lucide-react'
import { leftover } from '@amadeus-shared/db/convert'
import { isComputedCol } from './rowLink'
import type { CellValue, DbColumn } from '@amadeus-shared/db/schema'
import { fmValueToCell } from '@amadeus-shared/db/pageFrontmatter'
import { registerMessages, useI18n } from '../../../i18n'
import { OverlayAt } from '../../lib/clampMenu'
import { isStamped, resolveBaseType } from './propertyTypes'
import './typeChange.css'

registerMessages({
  'dbconv.kept': { zh: '这格不是{type}，原来的字还留着', en: 'Not a valid {type} value. The original text is kept' },
  'dbconv.clearKept': { zh: '清掉原来的字', en: 'Clear the original text' },
  'dbconv.needNumber': { zh: '这里要填数字', en: 'Enter a number here' },
})

/** 值由用户填、能互相换类型的列。公式、引用、盖章列的值是算出来的;关联、附件、笔记名存的是编号和路径。 */
export const isValueType = (type: string): boolean => !isComputedCol(type) && !isStamped(type) && !['rowlink', 'file', 'page'].includes(type)

export function leftoverOf(raw: CellValue | undefined, col: DbColumn): string | null {
  if (!isValueType(col.type)) return null
  const base = resolveBaseType(col.type)
  // 插件面板拿 0 / 1 填勾选列,那不是换类型留下的
  if (base === 'checkbox' && (raw === 0 || raw === 1)) return null
  return leftover(raw, { type: col.type, base })
}

/** 笔记属性的原值,换类型前的预览按它算。格子装不下的(对象、日期对象)当作没有。 */
export const noteRaw = (raw: unknown): CellValue => (typeof raw === 'string' || typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw)) ? raw : Array.isArray(raw) ? raw.map(String) : null)
/** 笔记视图的一格:属性的原值按列类型折算不出来、或者只折算得了一部分时,把原值交给格子,跟普通表一样显示。 */
export function noteCellValue(raw: unknown, col: DbColumn): CellValue {
  const base = resolveBaseType(col.type), kept = noteRaw(raw)
  return (Array.isArray(kept) && base === 'select') || leftoverOf(kept, col) !== null ? kept : fmValueToCell(raw, base)
}

/** 文本框一类的格子点开就能改能清;勾选、评分这些没有框的,给一个清除按钮。 */
export function LeftoverText({ text, type, onClear }: { text: string; type: string; onClear?: () => void }) {
  const { t } = useI18n()
  return <span className="amx-db-kept" title={t('dbconv.kept', { type })}>
    <CircleAlert size={13} aria-hidden /><span>{text}</span>
    {onClear && <button type="button" className="amx-db-kept-clear" title={t('dbconv.clearKept')} aria-label={t('dbconv.clearKept')} onClick={(e) => { e.stopPropagation(); onClear() }}><X size={12} /></button>}
  </span>
}

/** 数字格里打了别的字:格子下面说一声,过一会儿自己收。 */
export function CellHint({ x, y, anchorTop, onDone }: { x: number; y: number; anchorTop: number; onDone: () => void }) {
  const { t } = useI18n()
  useEffect(() => { const timer = setTimeout(onDone, 2500); return () => clearTimeout(timer) }, []) // eslint-disable-line react-hooks/exhaustive-deps -- 只在出现时起一次
  return <OverlayAt className="amx-db-pop amx-db-cellhint" x={x} y={y} anchorTop={anchorTop} role="status"><CircleAlert size={13} aria-hidden />{t('dbconv.needNumber')}</OverlayAt>
}
