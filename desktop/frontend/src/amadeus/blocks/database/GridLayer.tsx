/** 盖在表上的选区:外框、淡底、右下角的小方块,和拿着焦点的那个看不见的输入框。连同行首的勾选。 */
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react'
import { registerMessages, useI18n } from '../../../i18n'
import { checkedSlots } from './gridSelection'
import { useChecked, useGrid, type GridStore } from './gridStore'
import type { Box } from './gridPaint'
import type { Grid } from './useGridSelection'
import './gridSelection.css'

registerMessages({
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
  const p = useGrid(store, (s) => s.painted)
  // 每样至少留着一个,用不上就藏起来:往这个容器里增减元素,浏览器会把整张表的样式重算一遍,几千行时要几十毫秒
  const slots = (n: number): number[] => Array.from({ length: Math.max(1, n) }, (_, i) => i)
  return <>
    {slots(p.fills.length).map((i) => { const f = p.fills[i]; return <div key={`f${i}`} className="amx-db-selfill" hidden={!f} style={f && without(f.box, f.hole)} /> })}
    {slots(p.frames.length).map((i) => { const b = p.frames[i]; return <div key={`b${i}`} className="amx-db-selframe" hidden={!b} data-cut={b?.cut || undefined} style={b && at(b)} /> })}
    {!readOnly && <div className="amx-db-fillhandle" hidden={!p.handle} style={p.handle && { left: p.handle.x, top: p.handle.y }} />}
    <textarea ref={inputRef} className="amx-db-gridinput" data-grid-input="" tabIndex={-1} rows={1} readOnly={readOnly} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} style={p.origin && at(p.origin)} />
  </>
}

const Tick = ({ state }: { state: boolean | 'mixed' }) => <span className="amx-db-tick" data-state={state === 'mixed' ? 'mixed' : state ? 'on' : undefined} aria-hidden>
  {state !== false && <svg viewBox="0 0 12 12"><path d={state === 'mixed' ? 'M3 6h6' : 'M2.6 6.2 5 8.5l4.4-5'} /></svg>}
</span>
/** 留着 Tab 位:从表头按 Tab 走进行里时总有一处能落,useGridSelection 再把它带到第一格。 */
export function RowCheck({ grid, slot }: { grid: Grid; slot: string }) {
  const { t } = useI18n()
  const on = useChecked(grid.store, slot)
  const ref = useRef<HTMLButtonElement>(null)
  // 整行的淡底挂在行上;行由大表画,勾一下不该让它重画
  useLayoutEffect(() => { ref.current?.closest('.amx-db-row')?.toggleAttribute('data-checked', on) })
  return <button ref={ref} type="button" className="amx-db-rowcheck" role="checkbox" aria-checked={on} aria-label={t('dbgrid.checkRow')} title={t('dbgrid.checkRow')}
    onMouseDown={(e) => e.preventDefault()} onClick={(e) => grid.toggle(slot, e.shiftKey)}><Tick state={on} /></button>
}
export function AllCheck({ grid }: { grid: Grid }) {
  const { t } = useI18n()
  const checked = useGrid(grid.store, (s) => s.checked)
  const n = checked.size ? checkedSlots(grid.store.get().sel, grid.slots()).length : 0
  const state = !n ? false : n === grid.slots().length ? true : 'mixed'
  const ref = useRef<HTMLButtonElement>(null)
  // 勾着行的时候,没勾的行也把空框露出来
  useLayoutEffect(() => { ref.current?.closest('.amx-db-scroll')?.toggleAttribute('data-checking', n > 0) })
  return <button ref={ref} type="button" className="amx-db-rowcheck" role="checkbox" aria-checked={state} aria-label={t('dbgrid.checkAll')} title={t('dbgrid.checkAll')} tabIndex={-1}
    onMouseDown={(e) => e.preventDefault()} onClick={() => grid.toggleAll()}><Tick state={state} /></button>
}
