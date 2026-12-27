/** 表格选区挂事件的那一半:指针、键盘、剪贴板。算什么在 gridSelection / gridClipboard,画什么在 GridLayer。
 *
 *  选中时焦点在一个看不见的输入框上(GridLayer 里那个):输入法的第一下就有地方落字,复制粘贴事件也有地方来。
 *  它只在用户点了表、或在表里按了键之后才拿焦点;挂载、重画、选区恢复都不拿,嵌在笔记里时不会抢正文的焦点。
 *  指针一律用原生监听:外层的笔记编辑器在自己的 DOM 上听 mousedown,React 的合成事件拦不住它选字和搬块。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { CellValue, DbColumn } from '@amadeus-shared/db/schema'
import { keepFocus } from './dbUndoKeys'
import { encodeHtml, encodeTsv, planClear, planFill, planPaste, readClipboard, type CellWrite, type ClipGrid } from './gridClipboard'
import { cellIn, frozenEdge, NOTHING, paint, rowEls } from './gridPaint'
import { checkedSlots, extendTo, isSingle, rectOf, selectAll, single, slotOf, stepSel, targetsOf, toggleRow, uniqueRows, type GridPoint, type GridSel, type GridShape, type GridSlot, type GridStep } from './gridSelection'
import { createGridStore, type GridStore } from './gridStore'

export interface GridHost {
  /** 关掉时一个监听都不挂,表照旧点一下就编辑。 */
  enabled: boolean
  readOnly: boolean
  shape(): GridShape
  columns: readonly DbColumn[]
  valueOf(rowId: string, colId: string): CellValue | undefined
  copyOf(slots: readonly GridSlot[], cols: readonly string[]): ClipGrid
  /** 一次写完、记成一步撤销。 */
  write(writes: readonly CellWrite[], newRows: readonly string[]): void
  /** 给新行取编号;null = 这张表不能从粘贴里加行。 */
  newId: (() => string) | null
  /** 贴不下的行和列。 */
  onDropped(cols: number, rows: number): void
}
export interface Grid {
  enabled: boolean
  store: GridStore
  hostRef: (el: HTMLDivElement | null) => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  selectCol(id: string, extend: boolean): void
  toggle(key: string, range: boolean): void
  toggleAll(): void
  /** 勾着的行(一行出现几处只算一次)。 */
  checkedRows(): GridSlot[]
  copy(): void
  clear(): void
}

/** 点下去就办自己的事,不用先选中:链接、附件、关联的芯片、展开收起、打开记录。 */
const DIRECT = 'a[href], .wikilink, .amx-db-wikilink, .amx-db-filethumb, .amx-db-urlcell .amx-db-chip, .amx-db-edit, .amx-db-treecaret, .amx-db-rowopen, [data-coltype="checkbox"] :is(input, button), audio, video'
const POPUP = '.amx-db-popwrap, .amx-db-pop'
const EDGE = 28

/** 看不见的输入框眼下代表哪一格。弹层关掉后要从那一格接着走。 */
export function cellOfGridInput(el: Element | null | undefined): HTMLElement | null {
  const host = el instanceof HTMLElement && el.dataset.gridInput !== undefined ? el.closest<HTMLElement>('.amx-db-scroll') : null
  return host ? cellIn(rowEls(host).get((el as HTMLElement).dataset.slot ?? ''), (el as HTMLElement).dataset.col ?? '') : null
}

const setNative = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
/** 进入编辑。seed = 已经打出来的字,接着往下写。返回 false:这一格没有可编辑的东西。 */
function openEditor(cell: HTMLElement, seed?: string): boolean {
  const value = cell.querySelector<HTMLElement>('[data-db-value]')
  if (value) {
    // 日期框不收散字,带着一个「2」进去会把它当成新日期
    value.dispatchEvent(new CustomEvent('db-cell-edit', { detail: cell.dataset.coltype === 'date' ? undefined : seed }))
    return true
  }
  const el = cell.querySelector<HTMLElement>('button.amx-db-cellbtn, input.amx-db-checkbox') ?? cell.querySelector<HTMLElement>('input, textarea, select, button:not(.amx-db-rowopen)')
  if (!el) return false
  if (cell.dataset.coltype === 'checkbox') { if (seed === undefined) el.click(); return seed === undefined }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) { el.focus(); if (seed) setNative(el, seed); return true }
  el.click()
  if (seed) requestAnimationFrame(() => {
    const search = document.activeElement
    if (search instanceof HTMLInputElement && search.closest(POPUP) && /^(text|search|)$/.test(search.type) && !search.value) setNative(search, seed)
  })
  return true
}

export function useGridSelection(root: RefObject<HTMLElement | null>, api: GridHost): Grid {
  const [store] = useState(createGridStore)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const live = useRef(api); live.current = api
  const cache = useRef<GridShape | null>(null); cache.current = null
  const fillTo = useRef<number | undefined>(undefined)
  const enabled = api.enabled

  const act = useMemo(() => {
    const shape = (): GridShape => (cache.current ??= live.current.shape())
    const sync = (el: HTMLElement | null): void => {
      const { sel } = store.get(), input = inputRef.current
      if (input && sel?.kind === 'cells') { input.dataset.slot = sel.anchor.key; input.dataset.col = sel.anchor.col }
      else if (input) { delete input.dataset.slot; delete input.dataset.col }
      if (!el || !sel || sel.kind === 'rows') { store.paint(NOTHING); return }
      const p = paint(el, sel, shape(), { fillTo: fillTo.current, handle: !live.current.readOnly })
      // 正在写的那格自己有框,输入框可能比格子高
      const rect = rectOf(sel, shape()), at = document.activeElement?.closest<HTMLElement>('[data-gcol]')
      const editing = !!rect && isSingle(rect) && !!at && el.contains(at) && document.activeElement !== inputRef.current
      store.paint(editing ? { ...NOTHING, origin: p.origin } : p)
    }
    const focus = (): void => { const el = inputRef.current; if (el) { el.value = ''; el.focus({ preventScroll: true }) } }
    const cellAt = (el: HTMLElement, p: GridPoint): HTMLElement | null => cellIn(rowEls(el).get(p.key), p.col)
    const reveal = (el: HTMLElement, p: GridPoint): void => {
      const cell = cellAt(el, p), row = cell?.parentElement
      if (!cell || !row) return
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      const edge = getComputedStyle(cell).position === 'sticky' ? null : frozenEdge(el, row)
      if (edge !== null) el.scrollLeft -= Math.max(0, edge - cell.getBoundingClientRect().left)
    }
    const copyOf = (): ClipGrid | null => {
      const area = targetsOf(store.get().sel, shape())
      return area && live.current.copyOf(area.slots, area.cols)
    }
    return { shape, sync, focus, cellAt, reveal, copyOf }
  }, [store])

  // 行序、列宽、内容变了,框都要重新量
  useLayoutEffect(() => { if (enabled && host && store.get().sel) act.sync(host) })
  useLayoutEffect(() => { if (!enabled) { store.select(null); store.paint(NOTHING) } }, [enabled, store])

  useEffect(() => {
    if (!enabled || !host) return
    const doc = host.ownerDocument, offs: (() => void)[] = []
    const on = <E extends Event>(t: EventTarget, type: string, fn: (e: E) => void, capture = false): void => {
      t.addEventListener(type, fn as EventListener, capture); offs.push(() => t.removeEventListener(type, fn as EventListener, capture))
    }
    const { shape, sync, focus } = act
    const select = (sel: GridSel | null): void => { store.select(sel); sync(host) }
    const pointOf = (cell: Element | null): GridPoint | null => {
      const row = cell?.closest<HTMLElement>('.amx-db-row[data-slot]'), key = row?.dataset.slot
      const slot = key === undefined ? undefined : shape().slots.find((s) => s.key === key), col = (cell as HTMLElement | null)?.dataset.gcol
      return slot && col !== undefined && host.contains(row!) ? { ...slot, col } : null
    }
    const cellFrom = (t: EventTarget | null): HTMLElement | null =>
      t instanceof Element && host.contains(t) && !t.closest(POPUP) ? t.closest<HTMLElement>('[data-gcol]') : null
    /** 这一格里正有个输入框拿着焦点。 */
    const editingIn = (cell: HTMLElement): boolean => cell !== doc.activeElement && cell.contains(doc.activeElement) && !!doc.activeElement!.matches('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]')
    const isAnchor = (p: GridPoint): boolean => {
      const { sel } = store.get(), rect = rectOf(sel, shape())
      return sel?.kind === 'cells' && !!rect && isSingle(rect) && sel.anchor.key === p.key && sel.anchor.col === p.col
    }

    // —— 指针 ——
    /** 这一次按下只选中,跟着来的 click 不给格子里的控件。 */
    let swallow = false
    let press: { cell: HTMLElement; second: boolean } | null = null
    let drag: { kind: 'select' | 'fill'; from: Element | null; moved: boolean; x: number; y: number; frame: number } | null = null
    const scroller = (): HTMLElement | null => {
      for (let p = host.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p
      return null
    }
    /** 指针拖出表外时,认离它最近的那一格。 */
    const under = (x: number, y: number): GridPoint | null => {
      const r = host.getBoundingClientRect(), rows = rowEls(host), slots = shape().slots.filter((s) => rows.has(s.key))
      if (!slots.length) return null
      const top = rows.get(slots[0].key)!.getBoundingClientRect(), bottom = rows.get(slots[slots.length - 1].key)!.getBoundingClientRect()
      const cx = Math.min(Math.min(r.right, doc.documentElement.clientWidth) - 3, Math.max(r.left + 32, x)), cy = Math.min(bottom.bottom - 2, Math.max(top.top + 2, y))
      return pointOf(doc.elementsFromPoint(cx, cy).map((el) => el.closest('[data-gcol]')).find((el) => el && host.contains(el)) ?? null)
    }
    const track = (): void => {
      if (!drag) return
      const p = under(drag.x, drag.y)
      if (!p) return
      if (drag.kind === 'fill') {
        const at = shape().slots.findIndex((s) => s.key === p.key), rect = rectOf(store.get().sel, shape())
        fillTo.current = rect && at > rect.r1 ? at : undefined
        sync(host)
      } else {
        const { sel } = store.get()
        if (sel?.kind === 'cells' && sel.focus.key === p.key && sel.focus.col === p.col) return
        drag.moved = true
        select(extendTo(sel, p))
      }
    }
    /** 拖到边上就滚,越靠外越快。 */
    const edgeScroll = (): void => {
      if (!drag) return
      const speed = (at: number, lo: number, hi: number): number => (at < lo + EDGE ? Math.max(-18, (at - lo - EDGE) / 3) : at > hi - EDGE ? Math.min(18, (at - hi + EDGE) / 3) : 0)
      const r = host.getBoundingClientRect(), v = scroller(), vr = v?.getBoundingClientRect()
      const dx = speed(drag.x, r.left, Math.min(r.right, doc.documentElement.clientWidth)), dy = vr ? speed(drag.y, vr.top, vr.bottom) : 0
      const x0 = host.scrollLeft, y0 = v?.scrollTop ?? 0
      host.scrollLeft += dx
      if (v) v.scrollTop += dy
      if (host.scrollLeft !== x0 || (v && v.scrollTop !== y0)) track()
      drag.frame = requestAnimationFrame(edgeScroll)
    }
    const onMove = (e: PointerEvent): void => {
      if (!drag) return
      const near = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4
      if (!drag.frame && near) return // 手抖几个像素不算拖
      drag.x = e.clientX; drag.y = e.clientY
      if (!drag.frame) drag.frame = requestAnimationFrame(edgeScroll)
      track()
    }
    const endDrag = (commit: boolean): void => {
      const d = drag, to = fillTo.current
      if (!d) return
      cancelAnimationFrame(d.frame)
      drag = null; fillTo.current = undefined
      host.removeAttribute('data-grid-drag')
      doc.removeEventListener('pointermove', onMove, true); doc.removeEventListener('pointerup', onUp, true); doc.removeEventListener('pointercancel', onCancel, true)
      if (d.moved) swallow = true
      const { sel } = store.get()
      if (d.kind === 'fill' && commit && to !== undefined && sel?.kind === 'cells') {
        const g = shape(), rect = rectOf(sel, g)
        if (rect) {
          live.current.write(planFill(sel, g, live.current.columns, live.current.valueOf, to), [])
          store.select({ kind: 'cells', anchor: { ...g.slots[rect.r0], col: g.cols[rect.c0] }, focus: { ...g.slots[to], col: g.cols[rect.c1] } })
        }
      }
      sync(host)
    }
    const onUp = (): void => endDrag(true)
    const onCancel = (): void => endDrag(false)
    const startDrag = (kind: 'select' | 'fill', e: PointerEvent): void => {
      endDrag(false)
      drag = { kind, from: null, moved: false, x: e.clientX, y: e.clientY, frame: 0 }
      host.setAttribute('data-grid-drag', kind)
      doc.addEventListener('pointermove', onMove, true); doc.addEventListener('pointerup', onUp, true); doc.addEventListener('pointercancel', onCancel, true)
    }
    on<PointerEvent>(host, 'pointerdown', (e) => {
      swallow = false; press = null
      if (e.button !== 0 || e.pointerType === 'touch') return
      if ((e.target as Element).closest?.('.amx-db-fillhandle')) { startDrag('fill', e); return }
      const cell = cellFrom(e.target), p = pointOf(cell)
      if (!cell || !p || editingIn(cell)) return
      const direct = !!(e.target as Element).closest(DIRECT), second = !e.shiftKey && isAnchor(p)
      press = { cell, second: second || direct }
      swallow = !second && !direct
      if (!second) select(e.shiftKey ? extendTo(store.get().sel, p) : single(p))
      if (!direct) startDrag('select', e)
    }, true)
    on<MouseEvent>(host, 'mousedown', (e) => {
      if ((e.target as Element).closest?.('.amx-db-fillhandle')) { e.preventDefault(); e.stopPropagation(); return }
      const cell = cellFrom(e.target)
      if (!press || !cell || press.cell !== cell) return
      // 再点一下落在常驻的输入框上:光标让浏览器放
      if (press.second && (e.target as Element).matches('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]')) { e.stopPropagation(); return }
      e.preventDefault(); e.stopPropagation()
      focus()
    }, true)
    on<MouseEvent>(host, 'click', (e) => {
      if (!swallow || !cellFrom(e.target)) return
      swallow = false
      e.preventDefault(); e.stopPropagation()
    }, true)
    // 别处把焦点还给了某一格(编辑完往下走、弹层关掉):选中它,焦点交给看不见的输入框
    on<FocusEvent>(host, 'focusin', (e) => {
      const t = e.target as HTMLElement, cell = cellFrom(t), p = pointOf(cell)
      if (cell && p && (t === cell || t.matches('button.amx-db-cellbtn, input.amx-db-checkbox'))) { select(single(p)); focus() }
      sync(host)
    })
    on(host, 'focusout', () => { requestAnimationFrame(() => sync(host)) })
    on(host, 'scroll', () => { if (host.dataset.freeze !== undefined && store.get().sel) sync(host) })
    on<PointerEvent>(doc, 'pointerdown', (e) => {
      const t = e.target as Element
      if (!store.get().sel || root.current?.contains(t) || t.closest?.(`${POPUP}, .ctx-menu, [role="menu"], [role="dialog"]`)) return
      select(null)
    }, true)
    const size = new ResizeObserver(() => { if (store.get().sel) sync(host) })
    size.observe(host)
    offs.push(() => size.disconnect(), () => endDrag(false))

    // —— 键盘和剪贴板 ——
    const input = inputRef.current
    if (input) {
      const done = (e: Event): void => { e.preventDefault(); e.stopPropagation() }
      const edit = (seed?: string): void => {
        const { sel } = store.get()
        const cell = sel?.kind === 'cells' && !live.current.readOnly ? act.cellAt(host, sel.anchor) : null
        input.value = ''
        if (sel?.kind !== 'cells' || !cell) return
        select(single(sel.anchor))
        openEditor(cell, seed)
      }
      on<KeyboardEvent>(input, 'keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return
        const { sel } = store.get(), mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
        if (e.key === 'Escape') { if (sel) { done(e); select(null); input.blur(); keepFocus(root.current) } return }
        if (mod && !e.altKey && !e.shiftKey && key === 'a') { done(e); select(selectAll(shape())); return }
        // 系统菜单里的「复制」没有选中文字时可能是灰的,先垫一个字让它有东西可复制
        if (mod && (key === 'c' || key === 'x')) { input.value = ' '; input.select(); return }
        if (!sel) return
        const steps: Record<string, GridStep> = mod
          ? { ArrowLeft: 'home', ArrowRight: 'end', ArrowUp: 'top', ArrowDown: 'bottom', Home: 'first', End: 'last' }
          : { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', Tab: e.shiftKey ? 'previous' : 'next' }
        const step = e.altKey ? undefined : steps[e.key]
        if (step) {
          const next = stepSel(sel, shape(), step, e.shiftKey && e.key !== 'Tab')
          if (e.key === 'Tab' && next?.kind === 'cells' && sel.kind === 'cells' && next.anchor.key === sel.anchor.key && next.anchor.col === sel.anchor.col) return // 走到头了,让焦点出表
          done(e); select(next)
          if (next?.kind === 'cells') act.reveal(host, next.focus)
          return
        }
        if (e.key === 'Enter' && mod) {
          const cell = sel.kind === 'cells' ? act.cellAt(host, sel.anchor) : null, open = cell?.parentElement?.querySelector<HTMLElement>('.amx-db-rowopen')
          if (open) { done(e); open.click() }
          return
        }
        if (live.current.readOnly) return
        if (e.key === 'Enter' || e.key === 'F2') { done(e); edit(); return }
        if (e.key === 'Delete' || e.key === 'Backspace') { done(e); live.current.write(planClear(sel, shape()), []); return }
        if (mod && !e.altKey && !e.shiftKey && key === 'd') { done(e); live.current.write(planFill(sel, shape(), live.current.columns, live.current.valueOf), []); return }
        if (e.key === ' ' && sel.kind === 'cells') {
          const cell = act.cellAt(host, sel.anchor)
          if (cell?.dataset.coltype === 'checkbox') { done(e); openEditor(cell) }
        }
      })
      // 打出来的字先落在这里。一般的键一下就是一个字,带着它进格子;输入法要等这一串选定了再进,中途换输入框会把它打断。
      const landed = (): void => { const text = input.value; if (text && !live.current.readOnly) edit(text) }
      on<InputEvent>(input, 'input', (e) => { if (!e.isComposing && input.dataset.composing === undefined) landed() })
      on(input, 'compositionstart', () => { input.dataset.composing = '' })
      on(input, 'compositionend', () => { delete input.dataset.composing; setTimeout(landed) })
      const copied = (e: ClipboardEvent): boolean => {
        const grid = act.copyOf()
        input.value = ''
        if (!grid || !e.clipboardData) return false
        done(e)
        e.clipboardData.setData('text/plain', encodeTsv(grid.text)); e.clipboardData.setData('text/html', encodeHtml(grid))
        return true
      }
      on<ClipboardEvent>(input, 'copy', copied)
      on<ClipboardEvent>(input, 'cut', (e) => { if (copied(e) && !live.current.readOnly) live.current.write(planClear(store.get().sel, shape()), []) })
      on<ClipboardEvent>(input, 'paste', (e) => {
        done(e)
        const { sel } = store.get(), data = e.clipboardData && readClipboard(e.clipboardData.getData('text/plain'), e.clipboardData.getData('text/html'))
        if (live.current.readOnly || !data) return
        const g = shape(), area = targetsOf(sel, g), plan = planPaste(data, sel, g, live.current.newId)
        if (!area || !plan) return
        live.current.write(plan.writes, plan.newRows)
        if (plan.droppedCols || plan.droppedRows) live.current.onDropped(plan.droppedCols, plan.droppedRows)
        const rowIds = [...new Set(plan.writes.map((w) => w.rowId))], width = Math.max(...data.text.map((r) => r.length))
        if (sel?.kind === 'rows' || rowIds.length * width <= 1 || (data.text.length === 1 && width === 1)) return
        const left = g.cols.indexOf(area.cols[0]), start: GridPoint = { ...area.slots[0], col: area.cols[0] }
        const lastRow = plan.newRows.length ? slotOf(rowIds[rowIds.length - 1]) : uniqueRows(g.slots.slice(g.slots.findIndex((s) => s.key === start.key)))[rowIds.length - 1]
        const pasted: GridSel = { kind: 'cells', anchor: start, focus: { ...lastRow, col: g.cols[Math.min(g.cols.length, left + width) - 1] } }
        // 新行要等表重画之后才排得出位置;排不出来(被筛掉了)就留着原来的选区
        requestAnimationFrame(() => { if (store.get().sel === sel && rectOf(pasted, shape())) select(pasted) })
      })
    }
    return () => offs.forEach((off) => off())
  }, [enabled, host, store, act, root])

  const hostRef = useCallback((el: HTMLDivElement | null) => setHost(el), [])
  const set = (sel: GridSel | null): void => { store.select(sel); act.sync(host) }
  return {
    enabled, store, hostRef, inputRef,
    selectCol: (id, extend) => { const { sel } = store.get(); set({ kind: 'cols', anchor: extend && sel?.kind === 'cols' ? sel.anchor : id, focus: id }); act.focus() },
    toggle: (key, range) => { set(toggleRow(store.get().sel, act.shape().slots, key, range)); act.focus() },
    toggleAll: () => {
      const { slots } = act.shape(), all = checkedSlots(store.get().sel, slots).length === slots.length
      set(all || !slots.length ? null : { kind: 'rows', keys: slots.map((s) => s.key) }); act.focus()
    },
    checkedRows: () => uniqueRows(checkedSlots(store.get().sel, act.shape().slots)),
    copy: () => { const el = inputRef.current; if (el) { el.value = ' '; el.focus({ preventScroll: true }); el.select(); document.execCommand('copy'); el.value = '' } },
    clear: () => { set(null); keepFocus(root.current) },
  }
}
