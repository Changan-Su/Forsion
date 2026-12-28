import type { CellValue, ColumnType } from './types.js'

/** 列类型切换是非破坏式的(只改 column.type 不动 cells):渲染经此宽容折算,编辑时才写规范值。
 *  切错类型再切回来数据无损(Notion 同款行为)。 */
export function coerceForDisplay(v: CellValue | undefined, type: ColumnType): CellValue {
  switch (type) {
    case 'text':
    case 'url':
    case 'page': // page 单元格 = 笔记标题(字符串);文件名/路径由列的 targetFolder 推导
      if (typeof v === 'string') return v
      if (typeof v === 'number') return String(v)
      if (Array.isArray(v)) return v.join(', ')
      return ''
    case 'number': {
      if (typeof v === 'number' && Number.isFinite(v)) return v
      if (typeof v === 'string') {
        const n = Number.parseFloat(v)
        if (Number.isFinite(n)) return n
      }
      return null
    }
    case 'checkbox':
      return v === true
    case 'date':
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
    case 'select':
      if (typeof v === 'string') return v
      if (Array.isArray(v)) return v[0] ?? ''
      return ''
    case 'multiselect':
      if (Array.isArray(v)) return v
      if (typeof v === 'string' && v !== '') return [v]
      return []
  }
}
