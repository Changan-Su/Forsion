/** 换列类型:先算出每一格换过去是什么样,再决定直接换还是先给人看一眼。表格的列菜单和问卷的题型共用。
 *
 *  约定(coerce.ts):换类型只改列的 type,格子里的旧值不动,显示时再折算,换回来还在。这里只有两种情况会改格子:
 *  数字换成单选 / 多选(选项是文字,`3` 写成 `'3'`,换回数字原样读得出来),和用户自己点了「按逗号、顿号拆开」。 */
import { parseCalDate } from './calDate.js'
import { coerceForDisplay } from './coerce.js'
import type { CellValue, ColumnType, DbColumn, DbFile, DbRow } from './types.js'

/** 目标类型和它折算成的基础类型(插件类型由渲染层的 resolveBaseType 折算好再传进来)。 */
export interface ConvertTarget { type: string; base: ColumnType }
export interface ConvertOptions { /** 换成多选时,把一格里用逗号、顿号隔开的字拆成几项。 */ split?: boolean }

/** full = 原样过去;part = 只过去一部分(「30 分钟」→ 30、多选 → 单选只留第一项);none = 过不去,格子里的字留着。 */
export type Fit = 'full' | 'part' | 'none'
export interface ConvertCell { rowId: string; from: CellValue; to: CellValue; fit: Fit }
export interface ConvertPreview {
  /** 有内容的格子数。 */
  filled: number
  /** 不是原样过去的格子,按表里的顺序。 */
  affected: ConvertCell[]
  part: number
  none: number
  /** 前几格,给预览表用;affected 排在前面。 */
  sample: ConvertCell[]
  /** 换成单选 / 多选时要新加的选项。 */
  newOptions: string[]
}
/** 不同的值多过这个数,更像是随便写的文字,先提醒。 */
export const MANY_OPTIONS = 50

const isEmpty = (v: CellValue | undefined): boolean => v == null || v === '' || v === false || (Array.isArray(v) && !v.length) || (typeof v === 'string' && !v.trim())
export const splitLabels = (s: string): string[] => [...new Set(s.split(/[,，、]/).map((x) => x.trim()).filter(Boolean))]
const picks = (t: ConvertTarget): boolean => t.type === 'select' || t.type === 'multiselect'

function fitOf(v: CellValue, to: ConvertTarget, opts: ConvertOptions): { to: CellValue; fit: Fit } {
  if (to.type === 'calendarDate') return typeof v === 'string' && parseCalDate(v) ? { to: v, fit: 'full' } : { to: null, fit: 'none' }
  if (picks(to) && typeof v === 'number') return { to: to.type === 'select' ? String(v) : [String(v)], fit: 'full' }
  if (to.type === 'multiselect' && opts.split && typeof v === 'string') {
    const labels = splitLabels(v)
    return labels.length ? { to: labels, fit: 'full' } : { to: null, fit: 'none' } // 只有标点的格子拆完什么也不剩
  }
  const shown = coerceForDisplay(v, to.base)
  if (isEmpty(shown)) return { to: null, fit: 'none' }
  if (to.base === 'number' && typeof v === 'string') return { to: shown, fit: Number(v.trim()) === shown ? 'full' : 'part' }
  if (to.base === 'select' && Array.isArray(v) && v.length > 1) return { to: shown, fit: 'part' }
  return { to: shown, fit: 'full' }
}
const labelsOf = (v: CellValue): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
const newOptionsOf = (col: DbColumn, to: ConvertTarget, cells: ConvertCell[]): string[] =>
  picks(to) ? [...new Set(cells.flatMap((c) => labelsOf(c.to)))].filter((o) => !col.options?.includes(o)) : []

const convertCells = (rows: DbRow[], colId: string, to: ConvertTarget, opts: ConvertOptions): ConvertCell[] =>
  rows.flatMap((r) => { const v = r.cells[colId]; return isEmpty(v) ? [] : [{ rowId: r.id, from: v!, ...fitOf(v!, to, opts) }] })

export function previewConvert(rows: DbRow[], col: DbColumn, to: ConvertTarget, opts: ConvertOptions = {}, sampleSize = 6): ConvertPreview {
  const cells = convertCells(rows, col.id, to, opts), affected = cells.filter((c) => c.fit !== 'full')
  return {
    filled: cells.length, affected,
    part: affected.filter((c) => c.fit === 'part').length, none: affected.filter((c) => c.fit === 'none').length,
    sample: [...affected, ...cells.filter((c) => c.fit === 'full')].slice(0, sampleSize),
    newOptions: newOptionsOf(col, to, cells),
  }
}
/** 换之前要不要先给人看:有格子不能原样过去,或者会冒出太多选项。 */
export const needsLook = (p: ConvertPreview): boolean => p.affected.length > 0 || p.newOptions.length > MANY_OPTIONS

/** 真的换。按传进来的表现算,存盘冲突后重放到更新的表上也对。 */
export function convertColumn(d: DbFile, colId: string, to: ConvertTarget, opts: ConvertOptions = {}): DbFile {
  const col = d.columns.find((c) => c.id === colId)
  if (!col || col.type === to.type) return d
  const cells = convertCells(d.rows, colId, to, opts), fresh = newOptionsOf(col, to, cells)
  const columns = d.columns.map((c) => (c.id === colId ? { ...c, type: to.type, ...(fresh.length ? { options: [...(c.options ?? []), ...fresh] } : {}) } : c))
  const rewrites = (v: CellValue | undefined): boolean => picks(to) && (typeof v === 'number' || (!!opts.split && to.type === 'multiselect' && typeof v === 'string'))
  if (!cells.some((c) => c.to !== null && rewrites(c.from))) return { ...d, columns }
  return { ...d, columns, rows: d.rows.map((r) => {
    const v = r.cells[colId], next = isEmpty(v) || !rewrites(v) ? null : fitOf(v!, to, opts).to
    return next === null ? r : { ...r, cells: { ...r.cells, [colId]: next } }
  }) }
}

/** 这一格的字在当前类型下显示不出来(换类型之前留下的)。返回留着的原文,界面用灰字画;能正常显示的返回 null。 */
export function leftover(v: CellValue | undefined, to: ConvertTarget): string | null {
  if (isEmpty(v) || fitOf(v!, to, {}).fit !== 'none') return null
  return Array.isArray(v) ? v.join(', ') : v === true ? '✓' : String(v)
}
