/** 盖在表上的选区:外框、淡底、右下角的小方块,和拿着焦点的那个看不见的输入框。连同行首的勾选。 */
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'
import { registerMessages, useI18n } from '../../../i18n'
import { checkedSlots, type GridSlot } from './gridSelection'
import { useGrid, type GridStore } from './gridStore'
import type { Box } from './gridPaint'
import type { Grid } from './useGridSelection'
import './gridSelection.css'

registerMessages({
  'dbgrid.input': { zh: '选中的单元格', en: 'Selected cell' },
  'dbgrid.checkRow': { zh: '选中这一行', en: 'Select row' },
  'dbgrid.checkAll': { zh: '选中全部行', en: 'Select all rows' },
})

const at = (b: Box): CSSProperties => ({ left: b.x, top: b.y, width: b.w, height: b.h })
/** 起点那格从淡底里挖掉。 */
const without = (b: Box, h?: Box): CSSProperties => {
  if (!h) return at(b)
  const x = h.x - b.x, y = h.y - b.y, r = x + h.w, d = y + h.h
  return { ...at(b), clipPath: `path(evenodd, "M0 0H${b.w}V${b.h}H0ZM${x} ${y}H${r}V${d}H${x}Z")` }
}
export function GridLayer({ store, inputRef, readOnly }: { store: GridStore; inputRef: RefObject<HTMLTextAreaElement | null>; readOnly: boolean }) {
  const { t } = useI18n()
  const p = useGrid(store, (s) => s.painted)
  return <>
    {p.fills.map((f, i) => <div key={`f${i}`} className="amx-db-selfill" style={without(f.box, f.hole)} />)}
    {p.frames.map((b, i) => <div key={`b${i}`} className="amx-db-selframe" data-cut={b.cut || undefined} style={at(b)} />)}
    {p.handle && <div className="amx-db-fillhandle" style={{ left: p.handle.x, top: p.handle.y }} />}
    <textarea ref={inputRef} className="amx-db-gridinput" data-grid-input="" rows={1} readOnly={readOnly} aria-label={t('dbgrid.input')}
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} style={p.origin && at(p.origin)} />
  </>
}

const Tick = ({ state }: { state: boolean | 'mixed' }) => <span className="amx-db-tick" data-state={state === 'mixed' ? 'mixed' : state ? 'on' : undefined} aria-hidden>
  {state !== false && <svg viewBox="0 0 12 12"><path d={state === 'mixed' ? 'M3 6h6' : 'M2.6 6.2 5 8.5l4.4-5'} /></svg>}
</span>
export function RowCheck({ grid, slot }: { grid: Grid; slot: string }) {
  const { t } = useI18n()
  const on = useGrid(grid.store, (s) => s.checked.has(slot))
  const ref = useRef<HTMLButtonElement>(null)
  // 整行的淡底挂在行上;行由大表画,勾一下不该让它重画
  useLayoutEffect(() => { ref.current?.closest('.amx-db-row')?.toggleAttribute('data-checked', on) })
  return <button ref={ref} type="button" className="amx-db-rowcheck" role="checkbox" aria-checked={on} aria-label={t('dbgrid.checkRow')} title={t('dbgrid.checkRow')} tabIndex={-1}
    onMouseDown={(e) => e.preventDefault()} onClick={(e) => grid.toggle(slot, e.shiftKey)}><Tick state={on} /></button>
}
export function AllCheck({ grid, slots }: { grid: Grid; slots: () => readonly GridSlot[] }) {
  const { t } = useI18n()
  const checked = useGrid(grid.store, (s) => s.checked)
  const n = checked.size ? checkedSlots(grid.store.get().sel, slots()).length : 0
  const state = !n ? false : n === slots().length ? true : 'mixed'
  const ref = useRef<HTMLButtonElement>(null)
  // 勾着行的时候,没勾的行也把空框露出来
  useLayoutEffect(() => { ref.current?.closest('.amx-db-scroll')?.toggleAttribute('data-checking', n > 0) })
  return <button ref={ref} type="button" className="amx-db-rowcheck" role="checkbox" aria-checked={state} aria-label={t('dbgrid.checkAll')} title={t('dbgrid.checkAll')} tabIndex={-1}
    onMouseDown={(e) => e.preventDefault()} onClick={() => grid.toggleAll()}><Tick state={state} /></button>
}
