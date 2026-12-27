/** 表格的复制、粘贴、清空、向下填,只有逻辑:剪贴板上的字怎么读写、一片内容落到哪几格、每一格换得过去吗。
 *  落格分两步:先按显示顺序排出「哪一格写什么」(planPaste / planClear / planFill),再对着最新的表算出值(applyWrites)。
 *  第二步放在表的改动函数里跑,存盘冲突后重放到更新的表上也对。 */
import { isRealDate, parseCalDate } from '@amadeus-shared/db/calDate'
import { splitLabels } from '@amadeus-shared/db/convert'
import { addOptions } from '@amadeus-shared/db/options'
import type { CellValue, ColumnType, DbColumn, DbFile } from '@amadeus-shared/db/schema'
import { cellDraftValue } from './cellInteraction'
import { rectOf, targetsOf, uniqueRows, type GridSel, type GridShape } from './gridSelection'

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
export interface RawGrid { cols: { type: string; refDb?: string }[]; cells: (CellValue | undefined)[][] }
export interface ClipGrid { text: string[][]; raw?: RawGrid }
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
    return ok ? r : undefined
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
  // 合并的格子:字留在左上角,盖住的地方空着,后面的列才不会错位
  trs.forEach((tr, r) => {
    let c = 0
    for (const td of tr.children) {
      if (!/^T[DH]$/.test(td.tagName)) continue
      while (text[r][c] !== undefined) c++
      const w = Math.min(200, Math.max(1, Number(td.getAttribute('colspan')) || 1)), h = Math.max(1, Number(td.getAttribute('rowspan')) || 1)
      for (let y = r; y < Math.min(trs.length, r + h); y++) for (let x = c; x < c + w; x++) text[y][x] = ''
      text[r][c] = cellTextOf(td)
      c += w
    }
  })
  const rows = text.filter((r) => r.length).map((r) => Array.from(r, (x) => x ?? ''))
  if (!rows.length) return null
  const raw = readRaw(table!.getAttribute(RAW_ATTR), rows)
  return raw ? { text: rows, raw } : { text: rows }
}
/** 剪贴板 → 一片格子。自己复制的认 HTML 里的原值;别处来的先看制表符文字(格子里的换行它有引号兜着),没有制表符才看 HTML 表格。 */
export function readClipboard(plain: string, html: string): ClipGrid | null {
  const table = html ? decodeHtml(html) : null
  if (table && (table.raw || !plain.includes('\t'))) return table
  return plain ? { text: decodeTsv(plain) } : table
}

// —— 哪一格写什么 ——

export interface CellWrite { rowId: string; colId: string; /** 没给 text 也没给 raw = 清空。 */ text?: string; raw?: { value: CellValue | undefined; type: string; refDb?: string } }
export interface PastePlan { writes: CellWrite[]; /** 行不够时要加的行。 */ newRows: string[]; droppedCols: number; droppedRows: number }

const cellOf = (data: ClipGrid, r: number, c: number): Pick<CellWrite, 'text' | 'raw'> => ({
  text: data.text[r][c] ?? '',
  ...(data.raw ? { raw: { value: data.raw.cells[r][c], ...data.raw.cols[c] } } : {}),
})
/** 从选区左上角往右下铺;一个值贴进一片就填满。同一行在几个组里各出现一次时只算一行。newId = null:这张表不能加行。 */
export function planPaste(data: ClipGrid, sel: GridSel | null, g: GridShape, newId: (() => string) | null): PastePlan | null {
  const area = targetsOf(sel, g), width = Math.max(0, ...data.text.map((r) => r.length))
  if (!area || !width) return null
  const one = data.text.length === 1 && width === 1
  if (one && sel?.kind !== 'rows') {
    const cell = cellOf(data, 0, 0)
    return { writes: uniqueRows(area.slots).flatMap((s) => area.cols.map((colId) => ({ rowId: s.rowId, colId, ...cell }))), newRows: [], droppedCols: 0, droppedRows: 0 }
  }
  const top = g.slots.findIndex((s) => s.key === area.slots[0].key), left = g.cols.indexOf(area.cols[0])
  const rowIds = uniqueRows(g.slots.slice(top)).slice(0, data.text.length).map((s) => s.rowId)
  const short = data.text.length - rowIds.length, newRows = newId ? Array.from({ length: short }, newId) : []
  const into = [...rowIds, ...newRows]
  const writes = into.flatMap((rowId, r) => data.text[r].flatMap((_, c) => (g.cols[left + c] ? [{ rowId, colId: g.cols[left + c], ...cellOf(data, r, c) }] : [])))
  return { writes, newRows, droppedCols: Math.max(0, left + width - g.cols.length), droppedRows: data.text.length - into.length }
}
export function planClear(sel: GridSel | null, g: GridShape): CellWrite[] {
  const area = targetsOf(sel, g)
  return area ? uniqueRows(area.slots).flatMap((s) => area.cols.map((colId) => ({ rowId: s.rowId, colId }))) : []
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
  return into.flatMap((s, i) => cols.map((c) => ({
    rowId: s.rowId, colId: c.id, raw: { value: valueOf(from[i % from.length].rowId, c.id), type: c.type, ...(c.refDb ? { refDb: c.refDb } : {}) },
  })))
}

// —— 每一格换得过去吗 ——

export interface FitCtx {
  baseOf(type: string): ColumnType
  /** 不收内容的列:公式、引用、自动编号、创建时间。悄悄跳过,不算「填不进去」。 */
  locked(col: DbColumn): boolean
  /** 新行自带的值(自动编号、创建时间);压在最后,贴进来的字顶不掉。 */
  stamp(d: DbFile): Record<string, CellValue>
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

export function fitCell(w: Pick<CellWrite, 'text' | 'raw'>, col: DbColumn, base: ColumnType): Fitted {
  const picks = base === 'select' || base === 'multiselect'
  if (w.raw && w.raw.type === col.type && (w.raw.refDb ?? '') === (col.refDb ?? '')) {
    const v = w.raw.value ?? undefined
    if (v === '' || v === undefined || (Array.isArray(v) && !v.length)) return { value: undefined }
    // 换类型之前留下的旧值照原样搬会在新格子里显示不出来,按文字再试一次
    if (!picks && (base !== 'number' || typeof v === 'number') && (base !== 'checkbox' || typeof v === 'boolean')) return { value: v }
    if (base === 'select' && typeof v === 'string') return { value: v, labels: [v] }
    if (base === 'multiselect' && Array.isArray(v)) return { value: v, labels: v }
  }
  const raw = w.text ?? (w.raw?.value == null ? '' : String(w.raw.value)), text = raw.trim()
  if (!text) return { value: undefined }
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
  return { value: cellDraftValue(col.type, raw, undefined) }
}

export interface Resolved { cells: { rowId: string; colId: string; value: CellValue | undefined }[]; options: Map<string, string[]>; failed: number }
/** 对着这一刻的列算出每一格的值。换不过去的不写,只计数。 */
export function resolveWrites(columns: readonly DbColumn[], writes: readonly CellWrite[], ctx: FitCtx): Resolved {
  const byId = new Map(columns.map((c) => [c.id, c])), options = new Map<string, string[]>(), cells: Resolved['cells'] = []
  let failed = 0
  for (const w of writes) {
    const col = byId.get(w.colId)
    if (!col || ctx.locked(col)) continue
    const fit = fitCell(w, col, ctx.baseOf(col.type))
    if (!fit) { failed++; continue }
    cells.push({ rowId: w.rowId, colId: w.colId, value: fit.value })
    const fresh = fit.labels?.filter((l) => !col.options?.includes(l)) ?? []
    if (fresh.length) options.set(col.id, [...(options.get(col.id) ?? []), ...fresh])
  }
  return { cells, options, failed }
}
export const withNewOptions = (d: DbFile, options: ReadonlyMap<string, string[]>): DbFile => [...options].reduce((acc, [colId, labels]) => addOptions(acc, colId, labels), d)

/** 写进表里:加选项、加行、改格子一次做完。newRows 之外的行已经不在表里就跳过,不凭空造出来。 */
export function applyWrites(d: DbFile, writes: readonly CellWrite[], newRows: readonly string[], ctx: FitCtx): DbFile {
  const { cells, options } = resolveWrites(d.columns, writes, ctx)
  let next = withNewOptions(d, options)
  const byRow = new Map<string, Resolved['cells']>()
  for (const c of cells) byRow.set(c.rowId, [...(byRow.get(c.rowId) ?? []), c])
  const put = (base: Record<string, CellValue>, rowId: string): Record<string, CellValue> => {
    const out = { ...base }
    for (const c of byRow.get(rowId) ?? []) { if (c.value === undefined) delete out[c.colId]; else out[c.colId] = c.value }
    return out
  }
  const same = (a: CellValue | undefined, b: CellValue | undefined): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]))
  let touched = false
  const rows = next.rows.map((r) => {
    if (!byRow.get(r.id)?.some((c) => !same(r.cells[c.colId], c.value))) return r
    touched = true
    return { ...r, cells: put(r.cells, r.id) }
  })
  if (touched) next = { ...next, rows }
  for (const id of newRows) if (!next.rows.some((r) => r.id === id)) next = { ...next, rows: [...next.rows, { id, cells: { ...put({}, id), ...ctx.stamp(next) } }] }
  return next
}
