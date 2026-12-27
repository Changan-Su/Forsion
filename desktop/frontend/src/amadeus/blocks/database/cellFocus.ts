/** 编辑完一格之后焦点去哪里。表格里和记录页里走的是同一套。 */
import { nextGridCellIndex, type GridMove } from './cellInteraction'

/** Navigation follows the rendered grid, including collapsed groups and per-view column order.
 * Capture the destination BEFORE commit: sorting/filtering may move or remove the source row. */
export function gridDestination(cell: HTMLElement, move: GridMove): HTMLElement | null {
  const properties = cell.closest('.amx-db-roweditor')
  const grid = properties ?? cell.closest('.amx-db-scroll') ?? cell.closest('.amx-db')
  if (!grid) return null
  const cells = Array.from(grid.querySelectorAll<HTMLElement>('[data-db-cell]'))
  const row = cell.closest('[data-row]')
  const width = properties ? 1 : row?.querySelectorAll('[data-db-cell]').length ?? 0
  const index = nextGridCellIndex(cells.indexOf(cell), cells.length, width, move)
  return index < 0 ? null : cells[index]
}
export function focusGridCell(cell: HTMLElement | null, edit = false, seed?: string): void {
  if (!cell?.isConnected) return
  cell.focus({ preventScroll: true })
  cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (edit) {
    const value = cell.querySelector<HTMLElement>('[data-db-value]')
    if (value) value.dispatchEvent(new CustomEvent('db-cell-edit', { detail: seed }))
    else cell.querySelector<HTMLButtonElement | HTMLInputElement>('button.amx-db-cellbtn, input.amx-db-checkbox')?.focus()
  }
}
/** 先选中再编辑的表格。那里 Tab 到下一格只是选中它。 */
export const inSelectGrid = (cell: HTMLElement | null): boolean => cell?.dataset.gcol !== undefined

interface LeaveKey { key: string; shiftKey: boolean; currentTarget: HTMLElement; preventDefault(): void }
/** 编辑框里按下回车、Tab 或 Esc:finish 存下(或放弃),焦点往下一格走。最后一格的 Tab 不拦,焦点自己走出表格。 */
export function leaveCell(event: LeaveKey, finish: () => void): void {
  const cell = event.currentTarget.closest<HTMLElement>('[data-db-cell]'), tab = event.key === 'Tab'
  const target = cell && event.key !== 'Escape'
    ? gridDestination(cell, tab ? (event.shiftKey ? 'previous' : 'next') : (event.shiftKey ? 'up' : 'down'))
    : cell
  if (tab && (!target || target === cell)) {
    finish()
    // 编辑框就要拆掉了,先把焦点放到表格末尾那个输入框上,Tab 才从表格后面接着走
    if (inSelectGrid(cell)) cell!.closest('.amx-db-scroll')?.querySelector<HTMLElement>('[data-grid-input]')?.focus({ preventScroll: true })
    return
  }
  event.preventDefault()
  finish()
  requestAnimationFrame(() => focusGridCell(target ?? cell, tab && !inSelectGrid(target)))
}
