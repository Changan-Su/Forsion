import { VIEWS, type TodoView } from './todoGroups'

export interface TodoParams {
  /** 只看这一个来源库(vault 相对 .db 路径);缺省 = 全部。 */
  db?: string
  /** 数据源:多维表行 / 笔记正文任务 / 全部(缺省)。 */
  src: 'db' | 'md' | 'all'
  /** 住在日历右栏(calendar-side)里:N 聚焦快速添加、拖进日历排时段。 */
  side?: boolean
  /** 顶栏筛选:今天 / 计划 / 全部(缺省)。 */
  view: TodoView
}

/** params 读端 —— **只许有这一个**。
 *  Dashboard 卡片(dashboardViewCard)只落标量且一律 `String(v)`,所以到这里的值可能是
 *  `'true'` 这种字符串;侧栏/主区 openView 传的则是原类型。两侧都得能吃。 */
export function readTodoParams(p?: Record<string, unknown>): TodoParams {
  const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
  const src = str(p?.src)
  const view = str(p?.view)
  return {
    db: str(p?.db) || undefined,
    src: src === 'db' || src === 'md' ? src : 'all',
    side: p?.side === true || p?.side === 'true',
    view: (VIEWS as string[]).includes(view) ? view as TodoView : 'all',
  }
}
