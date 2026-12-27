/** 表格上的 ⌘Z / ⇧⌘Z(Windows 是 Ctrl+Z / Ctrl+Y)和「删了 1 行 · 撤销」提示条。 */
import { useEffect, type RefObject } from 'react'
import { registerMessages, translate } from '../../../i18n'
import { notifyApp } from '../../../stores/notificationStore'
import { lastUndo, redoDb, undoDb, undoEntry, undoGroup, type UndoCount } from '../../store/dbUndo'

registerMessages({
  'dbundo.undo': { zh: '撤销', en: 'Undo' },
  'dbundo.skipped': { zh: '有 {n} 处已经被改过，没有动', en: 'Skipped {n}: changed elsewhere since' },
  'dbundo.gone': { zh: '这一步已经撤销过了', en: 'Already undone' },
  'dbundo.rowDeleted': { zh: '删了 1 行', en: 'Deleted 1 row' },
  'dbundo.rowsDeleted': { zh: '删了 {n} 行', en: 'Deleted {n} rows' },
  'dbundo.colDeleted': { zh: '删了「{name}」这一列', en: 'Deleted the “{name}” column' },
  'dbundo.typeChanged': { zh: '「{name}」换成了{type}', en: 'Changed “{name}” to {type}' },
  'dbundo.optMerged': { zh: '「{from}」并进了「{to}」', en: 'Merged “{from}” into “{to}”' },
  'dbundo.optDeleted': { zh: '删了选项「{name}」', en: 'Deleted the option “{name}”' },
})

const TOGGLES = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'])
/** 焦点在能打字的地方:撤销归输入框自己。勾选框也是 input,但它没有自己的撤销。 */
export const isTyping = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  if (target.dataset.gridInput !== undefined) return false // 选中一格时拿着焦点的看不见的输入框,里面没有字可撤
  return target.isContentEditable || target.tagName === 'TEXTAREA' || (target instanceof HTMLInputElement && !TOGGLES.has(target.type))
}
type Key = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'>
export function undoDirection(e: Key): 'undo' | 'redo' | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return null
  const key = e.key.toLowerCase() // 按着 Shift 时 key 是 'Z'
  return key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' && e.ctrlKey && !e.shiftKey ? 'redo' : null
}

const report = (r: UndoCount | null): void => {
  if (r?.skipped) notifyApp({ text: translate('dbundo.skipped', { n: r.skipped }), receipt: true })
}
/** 按键是撤销或重做、又确实有可撤的,就做掉并拦下。没有可撤的放行,让外面(笔记编辑器)接。 */
export function handleUndoKey(e: Key & { target: EventTarget | null; defaultPrevented: boolean; preventDefault(): void; stopPropagation(): void }, ref: string): boolean {
  const dir = undoDirection(e)
  if (!dir || e.defaultPrevented || isTyping(e.target)) return false
  const done = dir === 'undo' ? undoDb(ref) : redoDb(ref)
  if (!done) return false
  e.preventDefault(); e.stopPropagation()
  report(done)
  return true
}

/** 删掉的行、撤掉的列带走了焦点就把它留在表里,紧接着的 ⌘Z 才到得了这张表。tabindex 用完就撤:
 *  常驻的话,点表里的空白会从笔记正文抢走焦点。 */
export function keepFocus(root: HTMLElement | null): void {
  requestAnimationFrame(() => {
    if (!root?.isConnected || (document.activeElement && document.activeElement !== document.body)) return
    root.tabIndex = -1
    root.addEventListener('blur', () => root.removeAttribute('tabindex'), { once: true })
    root.focus({ preventScroll: true })
  })
}

/** 挂在表的根元素上。用原生监听:嵌在笔记里时外层是编辑器自己的 DOM 监听,React 的合成事件拦不住它。 */
export function useDbUndoKeys(root: RefObject<HTMLElement | null>, ref: string | undefined): void {
  useEffect(() => {
    const el = root.current
    if (!el || ref === undefined) return
    const onKey = (e: KeyboardEvent): void => { if (handleUndoKey(e, ref)) keepFocus(el) }
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  })
}

/** 做一件事,记成一步,弹「… · 撤销」。没记上(没变化、编号重复的表)就不弹:否则按钮撤掉的是上一步别的改动。 */
export function withUndoToast(ref: string | undefined, text: string, act: () => void): void {
  if (ref === undefined) { act(); return }
  const before = lastUndo(ref)
  undoGroup(ref, text, act)
  const entry = lastUndo(ref)
  if (!entry || entry === before) return
  notifyApp({ text, receipt: true, durationMs: 8000, action: { label: translate('dbundo.undo'), run: () => { const r = undoEntry(ref, entry); if (r) report(r); else notifyApp({ text: translate('dbundo.gone'), receipt: true }) } } })
}

/** 连着删几次,屏幕上还是一条:「删了 n 行」,撤销把这一条里算进去的几次都退掉。它离开屏幕后重新数。 */
const deleting = new Map<string, { rows: number; entries: NonNullable<ReturnType<typeof lastUndo>>[] }>()
export function withRowsDeleted(ref: string | undefined, rows: number, act: () => void): void {
  if (ref === undefined) { act(); return }
  const before = lastUndo(ref)
  undoGroup(ref, undefined, act)
  const entry = lastUndo(ref)
  if (!entry || entry === before) return
  // 中间撤销过或又改了别的,就从这次重新数:一条提示只退它说的那几行
  const cur = deleting.get(ref), going = cur && cur.entries[cur.entries.length - 1] === before ? cur : { rows: 0, entries: [] }
  const run = { rows: going.rows + rows, entries: [...going.entries, entry] }
  deleting.set(ref, run)
  notifyApp({
    text: run.rows === 1 ? translate('dbundo.rowDeleted') : translate('dbundo.rowsDeleted', { n: run.rows }),
    receipt: true, durationMs: 8000, dedupeKey: `db-rows-deleted:${ref}`, replace: true,
    onClose: () => { if (deleting.get(ref) === run) deleting.delete(ref) },
    action: { label: translate('dbundo.undo'), run: () => {
      const back = [...run.entries].reverse().flatMap((e) => undoEntry(ref, e) ?? [])
      if (back.length) report({ done: back.reduce((n, r) => n + r.done, 0), skipped: back.reduce((n, r) => n + r.skipped, 0) })
      else notifyApp({ text: translate('dbundo.gone'), receipt: true })
    } },
  })
}
