/** 拖一行（看板卡片、表格行手柄）的拖动数据。
 *  行 id 只放在专用类型里：留在 text/plain 里的话，从嵌入的表拖出来松在正文上，编辑器会把 id 当文字插进笔记；
 *  笔记视图的行 id 是笔记路径。外层编辑器也靠这个类型认出「这是表里的行」并让路。 */
const DB_ROW_MIME = 'application/x-forsion-db-row'

export interface DbRowDrag { db: string; id: string }

/** dragstart 时调。先清掉浏览器按选区预填的内容，拖动数据里只留这一行。 */
export function setDbRowDrag(dt: DataTransfer, row: DbRowDrag): void {
  dt.clearData()
  dt.setData(DB_ROW_MIME, JSON.stringify(row))
  dt.effectAllowed = 'move'
}

/** 任何拖放阶段都能用：只看类型，dragover 时浏览器不给读内容。 */
export function hasDbRowDrag(dt: Pick<DataTransfer, 'types'> | null | undefined): boolean {
  return !!dt && Array.from(dt.types).includes(DB_ROW_MIME)
}

/** drop 时读出那一行；不是拖行、或内容坏了 → null。 */
export function readDbRowDrag(dt: Pick<DataTransfer, 'getData'>): DbRowDrag | null {
  try {
    const v = JSON.parse(dt.getData(DB_ROW_MIME)) as Partial<DbRowDrag> | null
    return v && typeof v.db === 'string' && typeof v.id === 'string' ? { db: v.db, id: v.id } : null
  } catch {
    return null
  }
}
