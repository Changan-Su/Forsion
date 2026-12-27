/** 表格选区挂事件的那一半:指针、键盘、剪贴板。算什么在 gridSelection / gridClipboard,画什么在 GridLayer。
 *
 *  选中时焦点在一个看不见的输入框上(GridLayer 里那个):输入法的第一下就有地方落字,复制粘贴事件也有地方来。
 *  它只在用户点了表、或在表里按了键之后才拿焦点;挂载、重画、选区恢复都不拿,嵌在笔记里时不会抢正文的焦点。
 *  指针一律用原生监听:外层的笔记编辑器在自己的 DOM 上听 mousedown,React 的合成事件拦不住它选字和搬块。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { CellValue, DbColumn } from '@amadeus-shared/db/schema'
import { besideRows } from './cellFocus'
import { keepFocus } from './dbUndoKeys'
import { encodeHtml, encodeTsv, planClear, planFill, planPaste, readClipboard, type CellWrite, type ClipGrid } from './gridClipboard'
import { cellIn, forgetRows, frozenEdge, NOTHING, paint, rowEls } from './gridPaint'
import { checkedSlots, extendTo, isSingle, rectOf, rowIndexOf, seenOf, selectAll, settle, single, stepSel, targetsOf, toggleRow, uniqueRows, type GridPoint, type GridSel, type GridShape, type GridSlot, type GridStep } from './gridSelection'
import { createGridStore, type GridStore } from './gridStore'

export interface GridHost {
  /** 关掉时一个监听都不挂,表照旧点一下就编辑。 */
  enabled: boolean
  readOnly: boolean
  /** 哪张表。换了表,编号相同的行也不是同一行,选区作废。 */
  table: string
  shape(): GridShape
  columns: readonly DbColumn[]
  valueOf(rowId: string, colId: string): CellValue | undefined
  copyOf(slots: readonly GridSlot[], cols: readonly string[]): ClipGrid
  /** 一次写完、记成一步撤销。 */
  write(writes: readonly CellWrite[], newRows: readonly string[]): void
  /** 删掉这几行,和行首、浮条上的「删除」是同一件事。false = 没删,选区留着。 */
  remove(slots: readonly GridSlot[]): boolean
  /** 念给读屏听的:列名、行标题和值。没选中某一格时给个统称。 */
  describe(at: GridPoint | null): string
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
  /** 显示出来的每一处行。 */
  slots(): readonly GridSlot[]
  /** 勾着的行(一行出现几处只算一次)。 */
  checkedRows(): GridSlot[]
  copy(): void
  remove(slots: readonly GridSlot[]): void
  clear(): void
}

/** 点下去就办自己的事,不用先选中:链接、附件、关联的芯片、展开收起、打开记录。 */
const DIRECT = 'a[href], .wikilink, .amx-db-wikilink, .amx-db-filethumb, .amx-db-urlcell .amx-db-chip, .amx-db-edit, .amx-db-treecaret, .amx-db-rowopen, .amx-db-actbtn, [data-act], [data-coltype="checkbox"] :is(input, button), audio, video'
const POPUP = '.amx-db-popwrap, .amx-db-pop'
/** 这些开着时按键归它们,不归选区。 */
const MENU = '.amx-db-popwrap, .ctx-menu'
const ROW = '.amx-db-row[data-slot]'
const EDGE = 28
const FIELD = 'input:not([type="checkbox"]):not([type="file"]), textarea, select, [contenteditable="true"]'

/** 看不见的输入框眼下代表哪一格。弹层关掉后要从那一格接着走。 */
export function cellOfGridInput(el: Element | null | undefined): HTMLElement | null {
  const host = el instanceof HTMLElement && el.dataset.gridInput !== undefined ? el.closest<HTMLElement>('.amx-db-scroll') : null
  return host ? cellIn(rowEls(host).get((el as HTMLElement).dataset.slot ?? ''), (el as HTMLElement).dataset.col ?? '') : null
}

const setNative = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
/** 进入编辑,按列类型找入口:附件、关联的格子里还有打开文件、跳到笔记、删除这些按钮,不能随便点一个。
 *  seed = 已经打出来的字,接着往下写。 */
function openEditor(cell: HTMLElement, type: string, seed?: string): void {
  const find = <T extends HTMLElement = HTMLElement>(q: string): T | null => cell.querySelector<T>(q)
  const value = find('[data-db-value]')
  if (value) {
    // 日期框不收散字,带着一个「2」进去会把它当成新日期
    value.dispatchEvent(new CustomEvent('db-cell-edit', { detail: cell.dataset.coltype === 'date' ? undefined : seed }))
    return
  }
  // 勾选和选文件都接不住打出来的字
  if (cell.dataset.coltype === 'checkbox') { if (seed === undefined) find('input.amx-db-checkbox')?.click(); return }
  if (type === 'file') { if (seed === undefined) find(':is(.amx-db-fileadd, .amx-db-filemore) input[type="file"]')?.click(); return }
  const button = find('button.amx-db-cellbtn') ?? (type === 'relation' ? find('button.amx-db-edit') : null)
  if (!button) {
    const field = find<HTMLInputElement | HTMLTextAreaElement>('input:not([type="checkbox"]):not([type="file"]):not([hidden]), textarea')
    if (field) { field.focus(); if (seed) setNative(field, seed) }
    return
  }
  button.click()
  if (seed) requestAnimationFrame(() => {
    const search = document.activeElement
    if (search instanceof HTMLInputElement && search.closest(POPUP) && /^(text|search|)$/.test(search.type) && !search.value) setNative(search, seed)
  })
}

export function useGridSelection(root: RefObject<HTMLElement | null>, api: GridHost): Grid {
  const [store] = useState(createGridStore)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const live = useRef(api); live.current = api
  const cache = useRef<GridShape | null>(null); cache.current = null
  /** 正在拖填:填到第几行,和按下时各行的先后。中途先后变了,第几行就指到别的行去了。 */
  const fill = useRef<{ order: string; to?: number } | null>(null)
  /** 选中那一刻的行和列;盖住了哪些等表变了才算,拖选时每一帧都在换选区。 */
  const seen = useRef<{ sel: GridSel | null; g: GridShape } | null>(null)
  /** 用户自己换了几次选区;表变了之后自动退回一格的不算。 */
  const turn = useRef(0)
  const cancelDrag = useRef<(() => void) | null>(null)
  const enabled = api.enabled

  const act = useMemo(() => {
    const shape = (): GridShape => (cache.current ??= live.current.shape())
    const orderOf = (g: GridShape): string => JSON.stringify([g.scope, g.cols, g.slots.map((s) => s.key)])
    const select = (sel: GridSel | null): void => { turn.current++; seen.current = { sel, g: shape() }; store.select(sel) }
    /** 表重画之后:选过的格子还是那些才留着。 */
    const check = (): void => {
      const { sel } = store.get(), was = seen.current, next = was?.g === shape() ? sel : settle(sel, was && seenOf(was.sel, was.g), shape())
      if (fill.current && fill.current.order !== orderOf(shape())) cancelDrag.current?.()
      if (next !== sel) { seen.current = { sel: next, g: shape() }; store.select(next) }
    }
    const sync = (el: HTMLElement | null): void => {
      const { sel } = store.get(), input = inputRef.current, at = sel?.kind === 'cells' ? sel.active ?? sel.anchor : null
      if (input && at) { input.dataset.slot = at.key; input.dataset.col = at.col }
      else if (input) { delete input.dataset.slot; delete input.dataset.col }
      input?.setAttribute('aria-label', live.current.describe(at))
      if (!el || !sel || sel.kind === 'rows') { store.paint(NOTHING); return }
      const p = paint(el, sel, shape(), { fillTo: fill.current?.to, handle: !live.current.readOnly })
      // 正在写的那格自己有框,输入框可能比格子高
      const rect = rectOf(sel, shape()), writing = document.activeElement?.closest<HTMLElement>('[data-gcol]')
      const editing = !!rect && isSingle(rect) && !!writing && el.contains(writing) && document.activeElement !== inputRef.current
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
    return { shape, orderOf, select, check, sync, focus, cellAt, reveal, copyOf }
  }, [store])

  const clear = useCallback((): void => { act.select(null); act.sync(null); keepFocus(root.current) }, [act, root])
  const remove = useCallback((slots: readonly GridSlot[]): void => { if (live.current.remove(slots)) clear() }, [clear])
  // 行序、列宽、内容变了,框都要重新量
  useLayoutEffect(() => { if (host) forgetRows(host); if (enabled && host && store.get().sel) { act.check(); act.sync(host) } })
  useLayoutEffect(() => () => { act.select(null) }, [act, api.table])
  useLayoutEffect(() => { if (!enabled) { act.select(null); store.paint(NOTHING) } }, [enabled, act, store])

  useEffect(() => {
    if (!enabled || !host) return
    const doc = host.ownerDocument, offs: (() => void)[] = []
    const on = <E extends Event>(t: EventTarget, type: string, fn: (e: E) => void, capture = false): void => {
      t.addEventListener(type, fn as EventListener, capture); offs.push(() => t.removeEventListener(type, fn as EventListener, capture))
    }
    const { shape, sync, focus } = act
    const select = (sel: GridSel | null): void => { act.select(sel); sync(host) }
    const active = (): GridPoint | null => { const { sel } = store.get(); return sel?.kind === 'cells' ? sel.active ?? sel.anchor : null }
    const pointOf = (cell: Element | null): GridPoint | null => {
      const row = cell?.closest<HTMLElement>('.amx-db-row[data-slot]'), key = row?.dataset.slot
      const slot = key === undefined ? undefined : shape().slots[rowIndexOf(shape().slots, { key })], col = (cell as HTMLElement | null)?.dataset.gcol
      return slot && col !== undefined && host.contains(row!) ? { ...slot, col } : null
    }
    const cellFrom = (t: EventTarget | null): HTMLElement | null =>
      t instanceof Element && host.contains(t) && !t.closest(POPUP) ? t.closest<HTMLElement>('[data-gcol]') : null
    /** 这一格里正有个输入框拿着焦点。 */
    const editingIn = (cell: HTMLElement): boolean => cell !== doc.activeElement && cell.contains(doc.activeElement) && !!doc.activeElement!.matches(FIELD)
    const isAnchor = (p: GridPoint): boolean => {
      const { sel } = store.get(), rect = rectOf(sel, shape())
      return sel?.kind === 'cells' && !!rect && isSingle(rect) && sel.anchor.key === p.key && sel.anchor.col === p.col
    }

    // —— 打出来的字 ——
    /** 输入法正在拼的那一串算哪一格的。中途点了别处,拼到一半的字还是写进原来那格;'left' = 已经写好,等输入法收尾。 */
    const input = inputRef.current
    const typed = {
      at: null as GridPoint | 'left' | null,
      leave(): void {
        if (!input || !typed.at || typed.at === 'left') return
        const p = typed.at, text = input.value, col = live.current.columns.find((c) => c.id === p.col)
        typed.at = 'left'; input.value = ''; delete input.dataset.composing
        if (text && col && act.cellAt(host, p)?.querySelector('[data-db-value]') && col.type !== 'date') live.current.write([{ rowId: p.rowId, colId: p.col, text }], [])
      },
    }

    // —— 指针 ——
    /** 这一次按下只选中,跟着来的 click 不给格子里的控件。 */
    let swallow = false
    let press: { cell: HTMLElement; second: boolean } | null = null
    /** before:按下时的选区,取消就回到它。 */
    let drag: { kind: 'select' | 'fill'; pointer: number; before: GridSel | null; moved: boolean; x: number; y: number; frame: number; stale: boolean } | null = null
    const scroller = (): HTMLElement | null => {
      for (let p = host.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p
      return null
    }
    /** 指针底下是哪一格;拖出表外、落在两组之间时认最近的。按行列的位置算:elementsFromPoint 在几千行的表里一次要二十多毫秒。 */
    const under = (x: number, y: number): GridPoint | null => {
      const els = rowEls(host), rows = shape().slots.filter((s) => els.has(s.key))
      if (!rows.length) return null
      let a = 0, b = rows.length - 1
      while (a < b) { const m = (a + b + 1) >> 1; if (els.get(rows[m].key)!.getBoundingClientRect().top <= y) a = m; else b = m - 1 }
      const box = host.getBoundingClientRect(), row = els.get(rows[a].key)!
      const cx = Math.min(Math.min(box.right, doc.documentElement.clientWidth) - 3, Math.max(box.left, x)), edge = frozenEdge(host, row)
      let best: { col: string; far: number } | null = null
      for (const cell of row.querySelectorAll<HTMLElement>(':scope > [data-gcol]')) {
        const r = cell.getBoundingClientRect(), left = edge !== null && getComputedStyle(cell).position !== 'sticky' ? Math.max(edge, r.left) : r.left
        if (r.right < left) continue // 整格滚进了冻住的列底下
        const far = Math.max(left - cx, cx - r.right, 0)
        if (!best || far < best.far) best = { col: cell.dataset.gcol!, far }
      }
      return best && { ...rows[a], col: best.col }
    }
    const track = (): void => {
      if (!drag) return
      drag.stale = false
      const p = under(drag.x, drag.y)
      if (!p) return
      if (drag.kind === 'fill') {
        const at = rowIndexOf(shape().slots, p), rect = rectOf(store.get().sel, shape())
        if (fill.current) fill.current.to = rect && at > rect.r1 ? at : undefined
        sync(host)
      } else {
        const { sel } = store.get()
        if (sel?.kind === 'cells' && sel.focus.key === p.key && sel.focus.col === p.col) return
        drag.moved = true
        select(extendTo(sel, p))
      }
    }
    /** 拖着的时候每帧一次:指针动过就重新量一遍;拖到边上就滚,越靠外越快。 */
    const onFrame = (): void => {
      if (!drag) return
      const speed = (at: number, lo: number, hi: number): number => (at < lo + EDGE ? Math.max(-18, (at - lo - EDGE) / 3) : at > hi - EDGE ? Math.min(18, (at - hi + EDGE) / 3) : 0)
      const r = host.getBoundingClientRect(), v = scroller(), vr = v?.getBoundingClientRect()
      const dx = speed(drag.x, r.left, Math.min(r.right, doc.documentElement.clientWidth)), dy = vr ? speed(drag.y, vr.top, vr.bottom) : 0
      const x0 = host.scrollLeft, y0 = v?.scrollTop ?? 0
      host.scrollLeft += dx
      if (v) v.scrollTop += dy
      if (host.scrollLeft !== x0 || (v && v.scrollTop !== y0) || drag.stale) track()
      if (drag) drag.frame = requestAnimationFrame(onFrame)
    }
    const onMove = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.pointer) return
      if (!(e.buttons & 1)) { endDrag(false); return } // 在窗口外面松的手,没等到 pointerup
      const near = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4
      if (!drag.frame && near) return // 手抖几个像素不算拖
      drag.x = e.clientX; drag.y = e.clientY; drag.stale = true
      if (!drag.frame) drag.frame = requestAnimationFrame(onFrame)
    }
    const endDrag = (commit: boolean): void => {
      if (commit && drag?.stale) track() // 松手前那一下还没轮到画
      const d = drag, to = fill.current?.to
      if (!d) return
      cancelAnimationFrame(d.frame)
      drag = null; fill.current = null
      doc.removeEventListener('pointermove', onMove, true); doc.removeEventListener('pointerup', onUp, true); doc.removeEventListener('pointercancel', onCancel, true)
      doc.removeEventListener('keydown', onEscape, true); doc.defaultView?.removeEventListener('blur', onBlur)
      if (d.moved) swallow = true
      const { sel } = store.get()
      if (!commit) { if (d.moved) act.select(d.before) } else if (d.kind === 'fill' && to !== undefined && sel?.kind === 'cells') {
        const g = shape(), rect = rectOf(sel, g)
        if (rect) {
          act.select({ kind: 'cells', anchor: { ...g.slots[rect.r0], col: g.cols[rect.c0] }, focus: { ...g.slots[to], col: g.cols[rect.c1] } })
          live.current.write(planFill(sel, g, live.current.columns, live.current.valueOf, to), [])
        }
      }
      sync(host)
    }
    const onUp = (e: PointerEvent): void => { if (e.pointerId === drag?.pointer) endDrag(true) }
    const onCancel = (e: PointerEvent): void => { if (e.pointerId === drag?.pointer) endDrag(false) }
    const onEscape = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endDrag(false) } }
    const onBlur = (): void => endDrag(false)
    const startDrag = (kind: 'select' | 'fill', e: PointerEvent): void => {
      endDrag(false)
      drag = { kind, pointer: e.pointerId, before: store.get().sel, moved: false, x: e.clientX, y: e.clientY, frame: 0, stale: false }
      fill.current = kind === 'fill' ? { order: act.orderOf(shape()) } : null
      doc.addEventListener('pointermove', onMove, true); doc.addEventListener('pointerup', onUp, true); doc.addEventListener('pointercancel', onCancel, true)
      doc.addEventListener('keydown', onEscape, true); doc.defaultView?.addEventListener('blur', onBlur)
    }
    cancelDrag.current = () => endDrag(false)
    on<PointerEvent>(host, 'pointerdown', (e) => {
      swallow = false; press = null
      host.toggleAttribute('data-touch', e.pointerType === 'touch')
      if (e.button !== 0 || e.pointerType === 'touch') return
      if ((e.target as Element).closest?.('.amx-db-fillhandle')) {
        // 指针交给小方块:拖到哪里都是十字光标
        try { (e.target as Element).setPointerCapture(e.pointerId) } catch { /* 指针已经松开了 */ }
        startDrag('fill', e)
        return
      }
      const cell = cellFrom(e.target), p = pointOf(cell)
      if (!cell || !p || editingIn(cell)) return
      const direct = !e.shiftKey && !!(e.target as Element).closest(DIRECT), second = !e.shiftKey && isAnchor(p)
      press = { cell, second: second || direct }
      if (!second) typed.leave()
      swallow = !second && !direct
      if (!second) select(e.shiftKey ? extendTo(store.get().sel, p) : single(p))
      // 光标要放进输入框时,拖动归它选字
      if (!direct && !(second && (e.target as Element).matches(FIELD))) startDrag('select', e)
    }, true)
    on<MouseEvent>(host, 'mousedown', (e) => {
      if ((e.target as Element).closest?.('.amx-db-fillhandle')) { e.preventDefault(); e.stopPropagation(); return }
      const cell = cellFrom(e.target)
      if (!press || !cell || press.cell !== cell) return
      // 再点一下落在常驻的输入框上:光标让浏览器放
      if (press.second && (e.target as Element).matches(FIELD)) { e.stopPropagation(); return }
      e.preventDefault(); e.stopPropagation()
      focus()
    }, true)
    on<MouseEvent>(host, 'click', (e) => {
      if (!swallow || !cellFrom(e.target)) return
      swallow = false
      e.preventDefault(); e.stopPropagation()
    }, true)
    let tabbed = false
    on<KeyboardEvent>(doc, 'keydown', (e) => { tabbed = e.key === 'Tab' }, true)
    on(doc, 'keyup', () => { tabbed = false }, true)
    // 别处把焦点还给了某一格(编辑完往下走、弹层关掉):选中它,焦点交给看不见的输入框
    on<FocusEvent>(host, 'focusin', (e) => {
      const t = e.target as HTMLElement, cell = cellFrom(t), p = pointOf(cell), from = e.relatedTarget as Element | null
      // 按 Tab 从表外走进行里:落到选中的格子上,没有就落在第一格,不在每行的按钮上一个个停
      if (tabbed && from && t !== input && from !== input && t.closest(ROW) && !from.closest(`${ROW}, ${POPUP}`)) {
        const g = shape()
        if (!store.get().sel && g.slots.length && g.cols.length) { const first = { ...g.slots[0], col: g.cols[0] }; select(single(first)); act.reveal(host, first) }
        focus(); sync(host)
        return
      }
      if (cell && p && (t === cell || t.matches('button.amx-db-cellbtn, input.amx-db-checkbox'))) { select(single(p)); focus() }
      sync(host)
    })
    on(host, 'focusout', () => { requestAnimationFrame(() => sync(host)) })
    on(host, 'scroll', () => { if (host.dataset.freeze !== undefined && store.get().sel) sync(host) })
    on<PointerEvent>(doc, 'pointerdown', (e) => {
      const t = e.target as Element
      if (!store.get().sel || root.current?.contains(t) || t.closest?.(`${POPUP}, .ctx-menu, [role="menu"], [role="dialog"]`)) return
      typed.leave()
      select(null)
    }, true)
    const size = new ResizeObserver(() => { if (store.get().sel) sync(host) })
    size.observe(host)
    offs.push(() => size.disconnect(), () => endDrag(false), () => { cancelDrag.current = null })

    // —— 键盘和剪贴板 ——
    if (input) {
      const busy = (): boolean => !!doc.querySelector(MENU)
      const done = (e: Event): void => { e.preventDefault(); e.stopPropagation() }
      const edit = (seed?: string): void => {
        const p = active(), cell = p && !live.current.readOnly ? act.cellAt(host, p) : null
        input.value = ''
        if (!p || !cell) return
        select(single(p))
        openEditor(cell, live.current.columns.find((c) => c.id === p.col)?.type ?? '', seed)
      }
      on<InputEvent>(input, 'beforeinput', (e) => { if (!active() || busy()) e.preventDefault() })
      on<KeyboardEvent>(input, 'keydown', (e) => {
        if (e.isComposing || e.keyCode === 229 || busy()) return
        const { sel } = store.get(), mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
        if (e.key === 'Escape') { if (sel) { done(e); select(null); input.blur(); keepFocus(root.current) } return }
        if (mod && !e.altKey && !e.shiftKey && key === 'a') { done(e); select(selectAll(shape(), sel)); return }
        // 系统菜单里的「复制」没有选中文字时可能是灰的,先垫一个字让它有东西可复制
        if (mod && (key === 'c' || key === 'x')) { input.value = ' '; input.select(); return }
        if (!sel) return
        const steps: Record<string, GridStep> = mod
          ? { ArrowLeft: 'home', ArrowRight: 'end', ArrowUp: 'top', ArrowDown: 'bottom', Home: 'first', End: 'last' }
          : { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', Tab: e.shiftKey ? 'previous' : 'next' }
        const step = e.altKey ? undefined : steps[e.key]
        if (step) {
          const next = stepSel(sel, shape(), step, e.shiftKey && e.key !== 'Tab'), was = active()
          if (e.key === 'Tab' && next?.kind === 'cells' && was && next.anchor.key === was.key && next.anchor.col === was.col) { // 走到头了,焦点出表
            const out = besideRows(host, e.shiftKey)
            if (out) { done(e); out.focus() }
            return
          }
          done(e); select(next)
          if (next?.kind === 'cells') act.reveal(host, next.focus)
          return
        }
        if (e.key === 'Enter' && mod) {
          const p = active(), cell = p && act.cellAt(host, p), open = cell?.parentElement?.querySelector<HTMLElement>('.amx-db-rowopen')
          if (open) { done(e); open.click() }
          return
        }
        if (live.current.readOnly) return
        if (e.key === 'Enter' || e.key === 'F2') { done(e); edit(); return }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          done(e)
          if (sel.kind === 'rows') remove(checkedSlots(sel, shape().slots)); else live.current.write(planClear(sel, shape()), [])
          return
        }
        if (mod && !e.altKey && !e.shiftKey && key === 'd' && sel.kind !== 'rows') { done(e); live.current.write(planFill(sel, shape(), live.current.columns, live.current.valueOf), []); return }
        if (e.key === ' ' && sel.kind === 'cells') {
          const p = active(), cell = p && act.cellAt(host, p)
          if (cell?.dataset.coltype === 'checkbox') { done(e); openEditor(cell, 'checkbox') }
        }
      })
      // 打出来的字先落在这里。一般的键一下就是一个字,带着它进格子;输入法要等这一串选定了再进,中途换输入框会把它打断。
      const landed = (): void => { const text = input.value; if (text && active() && !busy() && !live.current.readOnly) edit(text); else input.value = '' }
      on<InputEvent>(input, 'input', (e) => { if (!e.isComposing && !typed.at) landed() })
      on(input, 'compositionstart', () => { typed.at = active(); if (typed.at) input.dataset.composing = '' })
      on(input, 'compositionend', () => {
        const at = typed.at
        delete input.dataset.composing
        if (!at || at === 'left') { typed.at = null; input.value = ''; return }
        setTimeout(() => {
          const p = active()
          if (typed.at !== at) { if (typed.at === 'left') { typed.at = null; input.value = '' } return }
          if (doc.activeElement === input && p?.key === at.key && p.col === at.col) { typed.at = null; landed() } else { typed.leave(); typed.at = null }
        })
      })
      on(input, 'blur', () => typed.leave())
      const copied = (e: ClipboardEvent): boolean => {
        const grid = act.copyOf()
        input.value = ''
        if (!grid || !e.clipboardData || busy()) return false
        done(e)
        e.clipboardData.setData('text/plain', encodeTsv(grid.text)); e.clipboardData.setData('text/html', encodeHtml(grid))
        return true
      }
      on<ClipboardEvent>(input, 'copy', copied)
      on<ClipboardEvent>(input, 'cut', (e) => { if (copied(e) && !live.current.readOnly) live.current.write(planClear(store.get().sel, shape()), []) })
      on<ClipboardEvent>(input, 'paste', (e) => {
        done(e)
        const { sel } = store.get(), data = e.clipboardData && readClipboard(e.clipboardData.getData('text/plain'), e.clipboardData.getData('text/html'))
        if (live.current.readOnly || !data || busy()) return
        const g = shape(), area = targetsOf(sel, g), plan = planPaste(data, sel, g, live.current.newId)
        if (!area || !plan) return
        const mine = turn.current
        live.current.write(plan.writes, plan.newRows)
        if (plan.droppedCols || plan.droppedRows) live.current.onDropped(plan.droppedCols, plan.droppedRows)
        const rowIds = [...new Set(plan.writes.map((w) => w.rowId))], width = Math.max(...data.text.map((r) => r.length))
        if (sel?.kind === 'rows' || rowIds.length * width <= 1 || (data.text.length === 1 && width === 1)) return
        const left = g.cols.indexOf(area.cols[0]), start: GridPoint = { ...area.slots[0], col: area.cols[0] }
        const lastRow = plan.newRows.length ? null : uniqueRows(g.slots.slice(g.slots.findIndex((s) => s.key === start.key)))[rowIds.length - 1]
        // 新行要等表重画之后才排得出位置。排序、筛选之后写进去的行不再连着的,只选起点那一格:框住它们会把没贴过的行也圈进来
        requestAnimationFrame(() => {
          if (turn.current !== mine) return
          const now = shape(), end = lastRow ?? now.slots.filter((s) => s.rowId === rowIds[rowIds.length - 1]).at(-1)
          const pasted: GridSel | null = end ? { kind: 'cells', anchor: start, focus: { ...end, col: g.cols[Math.min(g.cols.length, left + width) - 1] } } : null
          const got = targetsOf(pasted, now)
          select(got && got.slots.length === rowIds.length && got.slots.every((s) => rowIds.includes(s.rowId)) ? pasted : settle(single(start), null, now))
        })
      })
    }
    return () => offs.forEach((off) => off())
  }, [enabled, host, store, act, root, remove])

  const hostRef = useCallback((el: HTMLDivElement | null) => setHost(el), [])
  const set = (sel: GridSel | null): void => { act.select(sel); act.sync(host) }
  const back = (): void => { if (store.get().sel) act.focus(); else keepFocus(root.current) }
  return {
    enabled, store, hostRef, inputRef,
    selectCol: (id, extend) => { const { sel } = store.get(); set({ kind: 'cols', anchor: extend && sel?.kind === 'cols' ? sel.anchor : id, focus: id }); act.focus() },
    toggle: (key, range) => { set(toggleRow(store.get().sel, act.shape().slots, key, range)); back() },
    toggleAll: () => {
      const { slots } = act.shape(), all = checkedSlots(store.get().sel, slots).length === slots.length
      set(all || !slots.length ? null : { kind: 'rows', keys: slots.map((s) => s.key), last: slots[slots.length - 1].key }); back()
    },
    slots: () => act.shape().slots,
    checkedRows: () => uniqueRows(checkedSlots(store.get().sel, act.shape().slots)),
    copy: () => { const el = inputRef.current; if (el) { el.value = ' '; el.focus({ preventScroll: true }); el.select(); document.execCommand('copy'); el.value = '' } },
    remove, clear,
  }
}
