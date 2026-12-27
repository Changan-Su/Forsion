/** 单选列排序:跟着选项列表的先后走,不在列表里的排在后面(彼此按文字),空格子最后。 */
import type { CellValue, DbColumn, DbRow } from '@amadeus-shared/db/schema'

export function optionRanks(rows: DbRow[], col: Pick<DbColumn, 'id' | 'options'>, labelOf: (v: CellValue | undefined) => string): (row: DbRow) => number {
  const rank = new Map((col.options ?? []).map((o, i) => [o, i]))
  const listed = rank.size
  const extra = [...new Set(rows.map((r) => labelOf(r.cells[col.id])))].filter((v) => v && !rank.has(v)).sort((a, b) => a.localeCompare(b, 'zh'))
  extra.forEach((v, i) => rank.set(v, listed + i))
  return (row) => rank.get(labelOf(row.cells[col.id])) ?? rank.size
}
