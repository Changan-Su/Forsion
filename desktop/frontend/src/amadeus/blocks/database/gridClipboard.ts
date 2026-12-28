/** 表格的复制、粘贴、清空、向下填,只有逻辑:剪贴板上的字怎么读写、一片内容落到哪几格、每一格换得过去吗。
 *  落格分两步:先按显示顺序排出「哪一格写什么」(planPaste / planClear / planFill),再对着最新的表算出值(applyWrites)。
 *  第二步放在表的改动函数里跑,存盘冲突后会在别人改过的表上重放一遍。撤销记的是第一次跑的结果,所以重放只写那些
 *  旧值和列类型都没变的格子(CellWrite.seen),别人改过的留着。 */
import { isRealDate, parseCalDate } from '@amadeus-shared/db/calDate'
import { splitLabels } from '@amadeus-shared/db/convert'
import { addOptions } from '@amadeus-shared/db/options'
import type { CellValue, ColumnType, DbColumn, DbFile, DbRow, DbView } from '@amadeus-shared/db/schema'
import { parentIdOf } from '@amadeus-shared/db/tree'
import { cellDraftValue } from './cellInteraction'
import { rectOf, targetsOf, uniqueRows, type GridSel, type GridShape } from './gridSelection'
import { isSelfRefCol, rowLinkIds, selfPathSet } from './rowLink'

// —— 制表符分隔的文字 ——

/** 表格软件的规矩:带制表符、换行、引号的格子整个包进引号,里面的引号写两遍。 */
const quote = (s: string): string => (/[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
export const encodeTsv = (rows: readonly string[][]): string => rows.map((r) => r.map(quote).join('\t')).join('\n')

/** 读回来。引号没配对、或收尾引号后面还有字的,当普通文字。末尾那个换行不算一行。 */
export function decodeTsv(text: string): string[][] {
  const s = text.replace(/\r\n?/g, '\n')
  const rows: string[][] = [[]]
  let i = 0
  for (;;) {
    let cell: string | null = null
    if (s[i] === '"') {
      let j = i + 1, out = ''
      for (;;) {
        const q = s.indexOf('"', j)
        if (q < 0) break
        out += s.slice(j, q)
        if (s[q + 1] === '"') { out += '"'; j = q + 2; continue }
        if (q + 1 >= s.length || s[q + 1] === '\t' || s[q + 1] === '\n') { cell = out; i = q + 1 }
        break
      }
    }
    if (cell === null) {
      let j = i
      while (j < s.length && s[j] !== '\t' && s[j] !== '\n') j++
      cell = s.slice(i, j); i = j
    }
    rows[rows.length - 1].push(cell)
    if (i >= s.length) break
    if (s[i] === '\n') { if (i + 1 >= s.length) break; rows.push([]) }
    i++
  }
  return rows
}

// —— HTML 表格 ——

/** 原值跟着 HTML 走:关联、附件、带单位的数字只看文字还原不出来。 */
export interface RawCol { type: string; refDb?: string; multiple?: boolean }
/** table = 从哪张表复制的。附件的路径从表所在的文件夹算起,换一张表就指到别处去了。 */
export interface RawGrid { table?: string; cols: RawCol[]; cells: (CellValue | undefined)[][] }
export interface ClipGrid { text: string[][]; raw?: RawGrid; /** 有合并的格子。 */ merged?: boolean }
const RAW_ATTR = 'data-amx-cells'
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export function encodeHtml({ text, raw }: ClipGrid): string {
  const cell = (s: string): string => `<td>${esc(s).replace(/\n/g, '<br>')}</td>`
  const kept = raw ? ` ${RAW_ATTR}="${esc(JSON.stringify({ ...raw, cells: raw.cells.map((r) => r.map((v) => v ?? null)) }))}"` : ''
  return `<table${kept}><tbody>${text.map((r) => `<tr>${r.map(cell).join('')}</tr>`).join('')}</tbody></table>`
}

const isValue = (v: unknown): v is CellValue =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (Array.isArray(v) && v.every((x) => typeof x === 'string'))
function readRaw(json: string | null, text: string[][]): RawGrid | undefined {
  if (!json) return undefined
  try {
    const r = JSON.parse(json) as RawGrid
    const ok = Array.isArray(r.cols) && r.cols.every((c) => typeof c?.type === 'string') && Array.isArray(r.cells) &&
      r.cells.length === text.length && r.cells.every((row, i) => Array.isArray(row) && row.length === text[i].length && row.length === r.cols.length && row.every(isValue))
    // 只取认得的字段:剪贴板谁都能写
    return ok ? {
      ...(typeof r.table === 'string' ? { table: r.table } : {}), cells: r.cells,
      cols: r.cols.map((c) => ({ type: c.type, ...(typeof c.refDb === 'string' ? { refDb: c.refDb } : {}), ...(c.multiple === true ? { multiple: true } : {}) })),
    } : undefined
  } catch { return undefined }
}
const cellTextOf = (td: Element): string => {
  const copy = td.cloneNode(true) as Element
  copy.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  return (copy.textContent ?? '').replace(/\u00a0/g, ' ').trim()
}
export function decodeHtml(html: string): ClipGrid | null {
  if (!/<table/i.test(html)) return null
  const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table')
  const trs = table ? [...table.querySelectorAll('tr')].filter((tr) => tr.closest('table') === table) : []
  const text: string[][] = trs.map(() => [])
  let merged = false
  // 合并的格子:字留在左上角,盖住的地方空着,后面的列才不会错位
  trs.forEach((tr, r) => {
    let c = 0
    for (const td of tr.children) {
      if (!/^T[DH]$/.test(td.tagName)) continue
      while (text[r][c] !== undefined) c++
      const w = Math.min(1000, Math.max(1, Number(td.getAttribute('colspan')) || 1)), h = Math.max(1, Number(td.getAttribute('rowspan')) || 1)
      merged ||= w > 1 || h > 1
      for (let y = r; y < Math.min(trs.length, r + h); y++) for (let x = c; x < c + w; x++) text[y][x] = ''
      text[r][c] = cellTextOf(td)
      c += w
    }
  })
  const rows = text.filter((r) => r.length).map((r) => Array.from(r, (x) => x ?? ''))
  if (!rows.length) return null
  const raw = readRaw(table!.getAttribute(RAW_ATTR), rows)
  return { text: rows, ...(raw ? { raw } : {}), ...(merged ? { merged } : {}) }
}
/** 剪贴板 → 一片格子。自己复制的认 HTML 里的原值;别处来的先看制表符文字(格子里的换行它有引号兜着),没有制表符才看 HTML 表格。
 *  有合并格的网页表格例外:它的纯文字不给盖住的地方留空位,后面的列会往左错。 */
export function readClipboard(plain: string, html: string): ClipGrid | null {
  const table = html ? decodeHtml(html) : null
  if (table && (table.raw || table.merged || !plain.includes('\t'))) return table
  return plain ? { text: decodeTsv(plain) } : table
}

// —— 哪一格写什么 ——

export interface CellWrite {
  rowId: string
  colId: string
  /** 没给 text 也没给 raw = 清空。 */
  text?: string
  raw?: RawCol & { value: CellValue | undefined; table?: string }
  /** 动手时这一格的值和列类型。最新的表上对不上就不写。 */
  seen?: { value: CellValue | undefined; type: string }
  /** 向下填的源格。源变了,抄过来的值就不是用户看到的那个了。 */
  from?: { rowId: string; value: CellValue | undefined }
  /** 只在现有的选项里挑:选项已经被删掉就不写,也不把它加回来。 */
  picked?: true
}
export interface PastePlan { writes: CellWrite[]; /** 行不够时要加的行。 */ newRows: string[]; droppedCols: number; droppedRows: number }

const cellOf = (data: ClipGrid, r: number, c: number): Pick<CellWrite, 'text' | 'raw'> => ({
  text: data.text[r][c] ?? '',
  ...(data.raw ? { raw: { ...data.raw.cols[c], value: data.raw.cells[r][c], table: data.raw.table ?? '' } } : {}),
})
/** 从选区左上角往右下铺;一个值贴进一片就填满。同一行在几个组里各出现一次时只算一行。newId = null:这张表不能加行。
 *  勾选的整行可以不相连,只落在勾着的行上,多出来的行不贴。 */
export function planPaste(data: ClipGrid, sel: GridSel | null, g: GridShape, newId: (() => string) | null): PastePlan | null {
  const area = targetsOf(sel, g), width = Math.max(0, ...data.text.map((r) => r.length))
  if (!area || !width) return null
  if (data.text.length === 1 && width === 1) {
    const cell = cellOf(data, 0, 0)
    return { writes: area.slots.flatMap((s) => area.cols.map((colId) => ({ rowId: s.rowId, colId, ...cell }))), newRows: [], droppedCols: 0, droppedRows: 0 }
  }
  const checked = sel?.kind === 'rows', left = g.cols.indexOf(area.cols[0])
  const room = checked ? area.slots : uniqueRows(g.slots.slice(g.slots.findIndex((s) => s.key === area.slots[0].key)))
  const rowIds = room.slice(0, data.text.length).map((s) => s.rowId)
  const newRows = newId && !checked ? Array.from({ length: data.text.length - rowIds.length }, newId) : []
  const into = [...rowIds, ...newRows]
  const writes = into.flatMap((rowId, r) => data.text[r].flatMap((_, c) => (g.cols[left + c] ? [{ rowId, colId: g.cols[left + c], ...cellOf(data, r, c) }] : [])))
  return { writes, newRows, droppedCols: Math.max(0, left + width - g.cols.length), droppedRows: data.text.length - into.length }
}
export function planClear(sel: GridSel | null, g: GridShape): CellWrite[] {
  const area = targetsOf(sel, g)
  return area ? area.slots.flatMap((s) => area.cols.map((colId) => ({ rowId: s.rowId, colId }))) : []
}
/** 向下填到第 to 行(显示顺序的下标),源是选区;一片往下填就循环着来。不给 to:源是选区第一行,填到选区末行;
 *  只选了一行就照抄上面那行。 */
export function planFill(sel: GridSel | null, g: GridShape, columns: readonly DbColumn[], valueOf: (rowId: string, colId: string) => CellValue | undefined, to?: number): CellWrite[] {
  const rect = rectOf(sel, g)
  if (!rect || rect.r1 < rect.r0) return []
  const src = to !== undefined ? [rect.r0, rect.r1] : rect.r0 === rect.r1 ? [rect.r0 - 1, rect.r0 - 1] : [rect.r0, rect.r0]
  if (src[0] < 0) return []
  const from = uniqueRows(g.slots.slice(src[0], src[1] + 1)), have = new Set(from.map((s) => s.rowId))
  const into = uniqueRows(g.slots.slice(src[1] + 1, (to ?? rect.r1) + 1)).filter((s) => !have.has(s.rowId))
  const cols = g.cols.slice(rect.c0, rect.c1 + 1).flatMap((id) => columns.find((c) => c.id === id) ?? [])
  return into.flatMap((s, i) => cols.map((c) => {
    const src = from[i % from.length].rowId, value = valueOf(src, c.id)
    return { rowId: s.rowId, colId: c.id, from: { rowId: src, value }, raw: { ...rawCol(c), value } }
  }))
}
export const rawCol = (c: DbColumn): RawCol => ({ type: c.type, ...(c.refDb ? { refDb: c.refDb } : {}), ...(c.multiple ? { multiple: true } : {}) })
/** 记下动手时每一格的值和列类型。rows 是盘上的原值,不是显示时折算过的。 */
export function withSeen(writes: readonly CellWrite[], d: Pick<DbFile, 'columns' | 'rows'>): CellWrite[] {
  const rows = new Map(d.rows.map((r) => [r.id, r])), types = new Map(d.columns.map((c) => [c.id, c.type]))
  return writes.map((w) => ({ ...w, seen: { value: rows.get(w.rowId)?.cells[w.colId], type: types.get(w.colId) ?? '' } }))
}

// —— 每一格换得过去吗 ——

export interface FitCtx {
  baseOf(type: string): ColumnType
  /** 不收内容的列:公式、引用、自动编号、创建时间。悄悄跳过,不算「填不进去」。 */
  locked(col: DbColumn): boolean
  /** 新行自带的值(自动编号、创建时间);压在最后,贴进来的字顶不掉。 */
  stamp(d: DbFile): Record<string, CellValue>
  /** 新行的初值(所在的组、筛选条件);贴进来的内容盖过它。 */
  initial?: Record<string, CellValue>
  /** 本表的路径,两种写法都算自己。 */
  self: readonly string[]
  /** 当前视图按哪一列排层级;这一列不许绕成环,一成环整棵树就平铺了。 */
  tree?: string
  /** 选项不许增加:要新加选项才放得下的,算填不进去。 */
  noNewOptions?: boolean
}
/** undefined = 清空;null = 换不过去,原来的值留着。 */
type Fitted = { value: CellValue | undefined; labels?: string[] } | null

const YES = new Set(['true', 'yes', 'y', '1', '✓', '✔', '是', '对']), NO = new Set(['false', 'no', 'n', '0', '否', '✗', '×'])
function numberOf(text: string, col: DbColumn): number | null {
  let s = text.trim().replace(/[\u2212\uff0d]/g, '-')
  const sign = s.startsWith('-') ? '-' : ''
  s = s.slice(sign.length)
  if (col.unitPrefix && s.startsWith(col.unitPrefix)) s = s.slice(col.unitPrefix.length)
  if (col.unitSuffix && s.endsWith(col.unitSuffix)) s = s.slice(0, -col.unitSuffix.length)
  s = s.trim()
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '')
  return /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) && Number.isFinite(Number(sign + s)) ? Number(sign + s) : null
}
const pad = (s: string): string => s.padStart(2, '0')
function dateOf(text: string): string | null {
  const s = text.trim()
  const m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(s)
  if (m) {
    const day = `${m[1]}-${pad(m[2])}-${pad(m[3])}`
    if (!isRealDate(day) || Number(m[4] ?? 0) > 23 || Number(m[5] ?? 0) > 59) return null
    return m[4] ? `${day}T${pad(m[4])}:${m[5]}` : day
  }
  const range = parseCalDate(s)
  return range && s === (range.end ? `${range.start}/${range.end}` : range.start) && isRealDate(range.start) && (!range.end || isRealDate(range.end)) ? s : null
}
/** 用户给选项起过显示名的话,贴进来的可能是显示名。 */
const optionOf = (label: string, col: DbColumn): string =>
  col.options?.includes(label) ? label : Object.entries(col.optionLabels ?? {}).find(([, shown]) => shown === label)?.[0] ?? label

/** 标题只有一行:换行换成空格。单格编辑和成片写入都走它。 */
export const titleLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ')

export const isBlank = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)
/** 同一类型的原值。先看它在这一列里读不读得出来:换过类型的列里会留着旧字,照抄只会把读不出来的东西又写一份。 */
function fitRaw(raw: NonNullable<CellWrite['raw']>, col: DbColumn, base: ColumnType, self: readonly string[]): Fitted {
  const v = raw.value as CellValue
  if (col.type === 'file') return raw.table === undefined || (!!raw.table && self.includes(raw.table)) ? { value: v } : null
  if (col.type === 'rowlink') {
    if ((raw.refDb ?? '') !== (col.refDb ?? '')) return null
    const ids = rowLinkIds(v)
    if (!ids.length || (!col.multiple && ids.length > 1)) return null
    return { value: col.multiple ? (Array.isArray(v) ? v : ids) : ids[0] }
  }
  if (base === 'multiselect' && Array.isArray(v)) {
    const labels = [...new Set(v.map((x) => x.trim()).filter(Boolean))]
    return labels.length ? { value: labels, labels } : null
  }
  if (base === 'number' && typeof v === 'number') return { value: v }
  if (base === 'checkbox' && typeof v === 'boolean') return { value: v }
  if (typeof v === 'boolean' || Array.isArray(v)) return null
  if (typeof v === 'string' && (base === 'text' || base === 'url' || base === 'page')) return v.trim() ? { value: v } : null
  return fitText(String(v), col, base)
}
export function fitCell(w: Pick<CellWrite, 'text' | 'raw'>, col: DbColumn, base: ColumnType, self: readonly string[] = []): Fitted {
  if (w.raw && w.raw.type === col.type) return isBlank(w.raw.value) ? { value: undefined } : fitRaw(w.raw, col, base, self)
  const text = w.text ?? (isBlank(w.raw?.value) ? '' : String(w.raw!.value))
  // 原来有值、只是显示不出来的,不能当成「清空」
  if (!text) return isBlank(w.raw?.value) ? { value: undefined } : null
  return fitText(text, col, base)
}
function fitText(raw: string, col: DbColumn, base: ColumnType): Fitted {
  const text = raw.trim()
  if (!text) return base === 'text' && col.type !== 'calendarDate' ? { value: raw } : null
  if (col.type === 'rowlink' || col.type === 'file') return null
  if (base === 'number') { const n = numberOf(text, col); return n === null ? null : { value: n } }
  if (base === 'checkbox') { const k = text.toLowerCase(); return YES.has(k) ? { value: true } : NO.has(k) ? { value: undefined } : null }
  if (col.type === 'calendarDate') { const d = dateOf(text); return d ? { value: d } : null }
  if (base === 'date') { const d = dateOf(text); return d && !d.includes('/') ? { value: d.slice(0, 10) } : null }
  if (base === 'select') { const o = optionOf(text, col); return { value: o, labels: [o] } }
  if (base === 'multiselect') {
    const os = [...new Set((col.options?.includes(text) ? [text] : splitLabels(text)).map((l) => optionOf(l, col)))]
    return os.length ? { value: os, labels: os } : null
  }
  const value = cellDraftValue(col.type, raw, undefined)
  return value === undefined ? null : { value }
}

/** 筛选条件里说定了的值:新行带着它才留得在当前视图里。「包含」「大于」这类说不定是什么的不管。 */
export function filterInitial(view: Pick<DbView, 'filters' | 'filterMode'>, columns: readonly DbColumn[], ctx: Pick<FitCtx, 'baseOf' | 'locked'>): Record<string, CellValue> {
  const out: Record<string, CellValue> = {}
  if (view.filterMode === 'or') return out
  for (const f of view.filters ?? []) {
    const col = columns.find((c) => c.id === f.colId)
    if (!col || ctx.locked(col) || col.type === 'rowlink' || col.type === 'file') continue
    const base = ctx.baseOf(col.type)
    if (f.op === 'checked') out[col.id] = true
    else if ((f.op === 'eq' || (f.op === 'on' && base === 'date') || (f.op === 'has' && base === 'multiselect')) && (typeof f.value === 'string' || typeof f.value === 'number')) {
      const fit = fitText(String(f.value), col, base)
      if (fit?.value !== undefined) out[col.id] = fit.value
    }
  }
  return out
}

const same = (a: CellValue | undefined, b: CellValue | undefined): boolean =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]))
/** 老表里可能有重复的行编号或列编号:按编号写会一次改到好几行,撤销也认不出是哪一行。 */
export const hasRepeatedIds = (d: Pick<DbFile, 'columns' | 'rows'>): boolean =>
  new Set(d.rows.map((r) => r.id)).size !== d.rows.length || new Set(d.columns.map((c) => c.id)).size !== d.columns.length

export interface Resolved {
  cells: { rowId: string; colId: string; value: CellValue | undefined }[]
  options: Map<string, string[]>
  /** 要加的行。一格都填不进去的不加。 */
  newRows: string[]
  /** 换不过去的格数。 */
  failed: number
}
/** 对着这一刻的表算出每一格的值。换不过去的只计数;列没了、行没了、值或类型已经和动手时不一样的跳过。 */
export function resolveWrites(d: DbFile, writes: readonly CellWrite[], newRows: readonly string[], ctx: FitCtx): Resolved {
  const out: Resolved = { cells: [], options: new Map(), newRows: [], failed: 0 }
  if (hasRepeatedIds(d)) return out
  const cols = new Map(d.columns.map((c) => [c.id, c])), rows = new Map(d.rows.map((r) => [r.id, r])), self = selfPathSet([...ctx.self])
  const fresh = new Map(newRows.filter((id) => !rows.has(id)).map((id) => [id, { filled: 0, cleared: 0, failed: 0 }]))
  const labels = new Map<string, Set<string>>()
  for (const w of writes) {
    const col = cols.get(w.colId), row = rows.get(w.rowId), added = fresh.get(w.rowId)
    if (!col || ctx.locked(col) || (!row && !added)) continue
    if (w.seen && (w.seen.type !== col.type || (row && !same(row.cells[col.id], w.seen.value)))) continue
    if (w.from && !same(rows.get(w.from.rowId)?.cells[col.id], w.from.value)) continue
    let fit = fitCell(w, col, ctx.baseOf(col.type), ctx.self)
    if (fit && isSelfRefCol(col, self) && rowLinkIds(fit.value).includes(w.rowId)) fit = null
    if (fit?.labels && (w.picked || ctx.noNewOptions) && fit.labels.some((l) => !col.options?.includes(l))) fit = null
    if (!fit) { out.failed++; if (added) added.failed++; continue }
    const value = typeof fit.value === 'string' && col === d.columns[0] ? titleLine(fit.value) : fit.value
    if (added) { if (value === undefined) added.cleared++; else added.filled++ }
    out.cells.push({ rowId: w.rowId, colId: col.id, value })
    for (const l of fit.labels ?? []) if (!col.options?.includes(l)) labels.set(col.id, (labels.get(col.id) ?? new Set()).add(l))
  }
  for (const [id, n] of fresh) if (n.filled || (n.cleared && !n.failed)) out.newRows.push(id)
  out.options = new Map([...labels].map(([id, set]) => [id, [...set]]))
  return ctx.tree ? withoutLoops(d, out, ctx.tree) : out
}
/** 去掉会让层级绕成环的父行。只退这次写在环上的那几格,挂在环外的照写。 */
function withoutLoops(d: DbFile, r: Resolved, tree: string): Resolved {
  const parent = new Map(d.rows.map((row) => [row.id, parentIdOf(row.cells[tree])])), old = new Map(parent)
  const mine = r.cells.filter((c) => c.colId === tree).map((c) => c.rowId)
  for (const c of r.cells) if (c.colId === tree) parent.set(c.rowId, parentIdOf(c.value))
  const skip = new Set<string>()
  for (const id of mine) {
    const seen = new Set<string>()
    let at = parent.get(id)
    while (at && at !== id && !seen.has(at)) { seen.add(at); at = parent.get(at) }
    if (at === id && parent.get(id) !== old.get(id)) { skip.add(id); parent.set(id, old.get(id) ?? '') }
  }
  return skip.size ? { ...r, cells: r.cells.filter((c) => c.colId !== tree || !skip.has(c.rowId)), failed: r.failed + skip.size } : r
}
export const withNewOptions = (d: DbFile, options: ReadonlyMap<string, string[]>): DbFile => [...options].reduce((acc, [colId, labels]) => addOptions(acc, colId, labels), d)

/** 写进表里:加选项、加行、改格子一次做完。没有要改的就原样还回来。 */
export function applyWrites(d: DbFile, writes: readonly CellWrite[], newRows: readonly string[], ctx: FitCtx): DbFile {
  const plan = resolveWrites(d, writes, newRows, ctx)
  const byRow = new Map<string, Resolved['cells']>()
  for (const c of plan.cells) { const list = byRow.get(c.rowId); if (list) list.push(c); else byRow.set(c.rowId, [c]) }
  let next = withNewOptions(d, plan.options), touched = false
  const rows: DbRow[] = next.rows.map((r) => {
    const todo = byRow.get(r.id)?.filter((c) => !same(r.cells[c.colId], c.value))
    if (!todo?.length) return r
    touched = true
    const cells = { ...r.cells }
    for (const c of todo) { if (c.value === undefined) delete cells[c.colId]; else cells[c.colId] = c.value }
    return { ...r, cells }
  })
  if (touched) next = { ...next, rows }
  if (!plan.newRows.length) return next
  const all = [...next.rows]
  next = { ...next, rows: all }
  for (const id of plan.newRows) {
    const cells: Record<string, CellValue> = Object.fromEntries(Object.entries(ctx.initial ?? {}).filter(([colId]) => next.columns.some((c) => c.id === colId)))
    for (const c of byRow.get(id) ?? []) if (c.value !== undefined) cells[c.colId] = c.value
    all.push({ id, cells: { ...cells, ...ctx.stamp(next) } }) // 编号要看着前面几行算,所以一行一行地加
  }
  return next
}
