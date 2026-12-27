/** 表格里不只落在本表文件上的几种改动怎么记进撤销:关联的另一张表、笔记视图里的笔记属性。都记在动手的那张表名下。 */
import type { CellValue, ColumnType, DbFile } from '@amadeus-shared/db/schema'
import { cellToFmValue } from '@amadeus-shared/db/pageFrontmatter'
import { useDbStore } from '../../store/dbStore'
import { mutateWithUndo, recordUndo } from '../../store/dbUndo'
import { useNoteViewStore } from '../../store/noteViewStore'

/** 改关联列指着的那张表(投影列的真值在那边)。表已经在手里就当场改:等一个 promise 再改会落在 undoGroup 外面,一次操作要撤两下。 */
export function mutateLinked(ref: string, on: string, fn: (d: DbFile) => DbFile): void {
  const store = useDbStore.getState(), entry = store.entries[ref]
  const edit = (): void => mutateWithUndo(ref, fn, { on })
  if (entry?.status === 'ok' && entry.data) { edit(); return }
  // 读的期间切了库:同名的表是另一张,不写
  void store.load(ref, ref).then(() => { if (useDbStore.getState().gen === store.gen) edit() })
}

const fmOf = (folder: string, path: string, key: string): { value: unknown } | null => {
  const note = useNoteViewStore.getState().folders[folder]?.props.find((p) => p.path === path)
  return note ? { value: note.fm[key] } : null
}
const sameFm = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** 笔记视图改一格。撤销前核对笔记里现在还是我写的那个值;写回的是改之前的原值,不是格子里折算过的。 */
export function setNoteCell(on: string, folder: string, path: string, key: string, value: CellValue | undefined, type: ColumnType): void {
  const before = fmOf(folder, path, key), now = cellToFmValue(value, type)
  useNoteViewStore.getState().setProp(folder, path, key, value, type)
  if (!before || sameFm(before.value, now)) return
  recordUndo(on, (dir) => {
    const from = dir === 'undo' ? now : before.value, to = dir === 'undo' ? before.value : now
    const cur = fmOf(folder, path, key)
    if (!cur || !sameFm(cur.value, from)) return { done: 0, skipped: 1 }
    useNoteViewStore.getState().writeProp(folder, path, key, to)
    return { done: 1, skipped: 0 }
  })
}
