/** 发布一个视图时发给访客的那份表:只剩这个视图里看得到的列和行。
 *
 *  服务端的公开接口用它裁剪(正本在这里,桌面 `shared/amadeus/db/` 转出口,`server/scripts/sync-amadeus-shared.mjs` 拷过去),客户端用同一份判断
 *  「这个视图能不能单独发布」。输出仍是合法的 DbFile:只有一个视图,筛选和排序已经算完并从配置里去掉,
 *  所以访客端照常交给 DatabaseEmbed 画,不用认识新格式。
 *
 *  ⚠️ 应用里遇到不认识的筛选条件是忽略它、照样显示(见 viewQuery.applyFilters),这里反过来:判断不了就不发。
 *  应用里多显示一行没有后果,这里多发一行就是泄露。 */
import { evalRowFormulas } from './formula.js'
import { orderColumns } from './viewCols.js'
import { applyFilters, applySorts, FILTER_OPS } from './viewQuery.js'
import { groupValueKey, rowGroupValues, GROUP_TYPES } from './groupRows.js'
import { fileRefs } from './fileCell.js'
import { fingerprint, publicForm, submitterCols } from './formView.js'
import { coerceForDisplay } from './coerce.js'
import { sortsOf, viewsOf, resolveViewSelector, type CellValue, type ColumnType, type DbColumn, type DbFile, type DbRow, type DbView } from './types.js'

const PRIMITIVE = new Set<string>(['text', 'number', 'checkbox', 'date', 'select', 'multiselect', 'url', 'page'])
const DATEISH = new Set(['date', 'calendarDate', 'created'])
/** 值就是给人看的内容、可以原样发出去的列类型 → 基类。不在这里的(关联、引用、插件类型)一律留空。 */
const PUBLIC_BASE: Record<string, ColumnType> = {
  todo: 'checkbox', calendarDate: 'text', created: 'text', updated: 'text', autonumber: 'number',
  person: 'text', relation: 'text', file: 'text',
}
const baseOf = (type: string): ColumnType | null => (PRIMITIVE.has(type) ? (type as ColumnType) : PUBLIC_BASE[type] ?? null)
const known = (type: string): boolean => !!baseOf(type) || type === 'rowlink' || type === 'formula'
/** 没自选颜色的选项按它在选项池里的位置取色(渲染端 chipClass 的 CHIP_ORDER)。选项删减后位置会变,所以把原来的颜色写明。 */
export const DEFAULT_OPTION_COLORS = ['grey', 'blue', 'green', 'yellow', 'purple', 'orange', 'teal', 'magenta', 'red']
const KNOWN_OPS = new Set(Object.values(FILTER_OPS).flat())

export const READ_VIEW_TYPES = new Set(['table', 'list', 'kanban', 'calendar', 'gallery', 'chart', 'gantt'])

/** 能不能单独发布。form 走问卷那条路,不在这里裁剪。 */
export type PublishBlock = 'note-view' | 'combined' | 'unknown-view' | 'lookup-filter' | 'submitter'
export type PublishKind = 'read' | 'form'
export function publishKindOf(db: DbFile, view: DbView): { kind: PublishKind } | { block: PublishBlock } {
  if (db.source) return { block: 'note-view' }
  if (view.combined || view.type === 'combined') return { block: 'combined' }
  if (view.type === 'form') return { kind: 'form' }
  if (!READ_VIEW_TYPES.has(view.type)) return { block: 'unknown-view' }
  // 引用列要读别的表才算得出,插件列的取值规则只有插件自己知道:按它们筛选或藏分组,这里都算不准谁该露面
  const type = new Map(db.columns.map((c) => [c.id, c.type]))
  const unsure = (id: string | undefined): boolean => { const t = id === undefined ? undefined : type.get(id); return t !== undefined && !known(t) }
  if (view.filters?.some((f) => unsure(f.colId)) || (view.type === 'table' && !!view.groupHidden?.length && unsure(view.groupBy))) return { block: 'lookup-filter' }
  // 图表、看板按「提交人」摆:那一列不发,换一列摆又会公开主人自己看不到的列
  const secret = submitterCols(db)
  if (view.type !== 'table' && structure(db, view, undefined).cols.some((id) => secret.has(id))) return { block: 'submitter' }
  return { kind: 'read' }
}

export type ProjectResult = { ok: true; db: DbFile; files: string[] } | { ok: false; reason: PublishBlock }

/** 视图靠它摆出来的列(看板泳道、日历日期、图表分组…):就算在「隐藏列」里,值也显示在界面上,所以算看得到。
 *  没指定时和渲染端自动挑的是同一列,并写回配置:裁掉列以后再让渲染端自己挑,可能挑成另一列。 */
function structure(db: DbFile, view: DbView, tree: DbColumn | undefined): { cols: string[]; patch: Partial<DbView>; only: boolean } {
  const cols = db.columns
  const has = (id: string | undefined): DbColumn | undefined => (id ? cols.find((c) => c.id === id) : undefined)
  const select = (c: DbColumn): boolean => baseOf(c.type) === 'select'
  switch (view.type) {
    case 'kanban': {
      const want = has(view.groupBy)
      const g = want && select(want) ? want : cols.find(select)
      return g ? { cols: [g.id], patch: { groupBy: g.id }, only: false } : { cols: [], patch: {}, only: false }
    }
    case 'calendar': {
      const want = has(view.dateCol)
      // 创建时间只当兜底,同渲染端 firstDateish
      const d = want && DATEISH.has(want.type) ? want : cols.find((c) => DATEISH.has(c.type) && c.type !== 'created') ?? cols.find((c) => DATEISH.has(c.type))
      return d ? { cols: [d.id], patch: { dateCol: d.id }, only: false } : { cols: [], patch: {}, only: false }
    }
    case 'gantt': {
      const cands = cols.filter((c) => c.type === 'calendarDate')
      const s = cands.find((c) => c.id === view.gantt?.startCol) ?? cands[0]
      const e = cands.find((c) => c.id === view.gantt?.endCol) ?? s
      return s ? { cols: [s.id, e.id], patch: { gantt: { ...view.gantt, startCol: s.id, endCol: e.id } }, only: false } : { cols: [], patch: {}, only: false }
    }
    case 'chart': {
      // 图上只有分组和数值:别的列(包括第一列)不发
      const g = has(view.groupBy) ?? cols.find(select) ?? cols[1] ?? cols[0]
      const v = view.agg === 'sum' || view.agg === 'avg' ? has(view.valueCol) : undefined
      return { cols: [...(g ? [g.id] : []), ...(v ? [v.id] : [])], patch: { groupBy: g?.id, valueCol: v?.id }, only: true }
    }
    case 'table': {
      if (tree) return { cols: [tree.id], patch: { groupBy: undefined }, only: false }
      const g = has(view.groupBy)
      // 应用里附件、关联、引用列不参与分组(DatabaseEmbed 的 groupColumns):留着旧的 groupBy 不算看得到
      return g && g.type !== 'file' && baseOf(g.type) ? { cols: [g.id], patch: {}, only: false } : { cols: [], patch: { groupBy: undefined }, only: false }
    }
    default:
      return { cols: [], patch: {}, only: false }
  }
}

/** 视图链接的访客端拿这个名字当表的路径:真路径会带出文件夹名。 */
export const PUBLIC_DB_PATH = 'table.db'

/** 裁剪。ownPath = 这张表在库里的路径(认「上级行」这种指回自己的关联列);publicPath = 发出去的那份里写的路径。 */
export function projectView(db: DbFile, view: DbView, ownPath: string, now: Date = new Date(), publicPath: string = ownPath): ProjectResult {
  const can = publishKindOf(db, view)
  if ('block' in can) return { ok: false, reason: can.block }
  const shell = (columns: DbColumn[], rows: DbRow[], v: DbView): DbFile => ({ version: db.version, name: db.name, columns, rows, views: [v] })
  // 表单的行就是别人的回答。嵌在公开笔记里的表单也不发一行
  if (can.kind === 'form') return { ok: true, files: [], db: shell([], [], { id: view.id, name: view.name, type: 'table' }) }

  const byId = new Map(db.columns.map((c) => [c.id, c]))
  const kindOf = (id: string): ColumnType | null => {
    const c = byId.get(id)
    if (!c) return null
    if (c.type === 'rowlink') return c.multiple ? 'multiselect' : 'select'
    if (DATEISH.has(c.type)) return 'date'
    return baseOf(c.type) ?? 'text'
  }

  // 公式先按整行算好:它引用的列可能是隐藏的,裁掉以后访客那边算不出来
  const hasFormula = db.columns.some((c) => c.type === 'formula')
  const full = hasFormula ? db.rows.map((r) => ({ ...r, cells: { ...r.cells, ...evalRowFormulas(db.columns, r.cells) } })) : db.rows

  // 这个版本没听说过的筛选方式 = 判断不了谁该露面,一行都不发。列删了、列类型改过留下的旧条件照应用的规矩忽略
  const unknown = view.filters?.some((f) => byId.has(f.colId) && !KNOWN_OPS.has(f.op))
  let rows = unknown ? [] : applyFilters(full, view.filters, kindOf, view.filterMode, now)

  // 层级树只认指回自己的关联列;认不出就和应用一样当作没开
  const treeCol = view.type === 'table' ? byId.get(view.treeCol ?? '') : undefined
  const tree = treeCol?.type === 'rowlink' && treeCol.refDb === ownPath ? treeCol : undefined
  // 问卷里填写人的名字只给主人看:筛选、排序和藏分组照样按它算,列和值不发
  const secret = submitterCols(db)
  const open = db.columns.filter((c) => !secret.has(c.id))
  const st = structure({ ...db, columns: open }, view, tree)
  const hidden = new Set(view.hidden ?? [])
  const ordered = orderColumns(db.columns, view.order)
  const shown = ordered.filter((c, i) => !secret.has(c.id) && (st.only ? st.cols.includes(c.id) : i === 0 || !hidden.has(c.id) || st.cols.includes(c.id)))

  // 表格分组里隐藏的分组:组和组里的行都不发
  const groupCol = view.type === 'table' && !tree && (st.cols[0] === view.groupBy || secret.has(view.groupBy ?? '')) ? byId.get(view.groupBy ?? '') : undefined
  const groupKind = groupCol ? kindOf(groupCol.id) : null
  const hiddenKeys = new Set(view.groupHidden ?? [])
  const hides = !!groupCol && !!groupKind && GROUP_TYPES.has(groupKind)
  const grouped = hides && !secret.has(groupCol.id)
  if (hides && hiddenKeys.size) {
    rows = rows.filter((r) => rowGroupValues(r.cells[groupCol.id], groupKind, view.groupUnit).some((v) => !hiddenKeys.has(groupValueKey(v))))
  }

  const sorts = sortsOf(view)
  if (sorts.length) {
    rows = applySorts(rows, sorts, (r, id) => {
      const raw = r.cells[id]
      if (byId.get(id)?.type === 'formula') return typeof raw === 'number' ? raw : String(raw ?? '')
      const k = kindOf(id)
      if (k === 'number') return typeof raw === 'number' ? raw : Number.NEGATIVE_INFINITY
      if (k === 'checkbox') return raw === true ? 1 : 0
      return String(coerceForDisplay(raw ?? null, 'text'))
    })
  }

  // 公式也能带出填写人的名字:筛选和排序用真值,发出去的按没有那一列重算
  if (hasFormula && open.length < db.columns.length) {
    const drop = new Set([...secret, ...db.columns.filter((c) => c.type === 'formula').map((c) => c.id)])
    rows = rows.map((r) => { const cells = Object.fromEntries(Object.entries(r.cells).filter(([id]) => !drop.has(id))); return { ...r, cells: { ...cells, ...evalRowFormulas(db.columns, cells) } } })
  }

  const rowIds = new Set(rows.map((r) => r.id))
  const files = new Set<string>()
  const usedOptions = (c: DbColumn): Set<string> => new Set(rows.flatMap((r) => { const v = r.cells[c.id]; return Array.isArray(v) ? v : typeof v === 'string' ? [v] : [] }))

  const columns = shown.map((c): DbColumn => {
    const out: DbColumn = { id: c.id, name: c.name, type: c.type }
    if (c.width !== undefined) out.width = c.width
    if (c.precision !== undefined) out.precision = c.precision
    if (c.unitPrefix !== undefined) out.unitPrefix = c.unitPrefix
    if (c.unitSuffix !== undefined) out.unitSuffix = c.unitSuffix
    if (c.prefix !== undefined) out.prefix = c.prefix
    if (tree && c.id === tree.id) return { ...out, type: 'rowlink', refDb: publicPath }
    if (c.type === 'formula') {
      const vals = rows.map((r) => r.cells[c.id]).filter((v) => v != null)
      out.type = vals.length && vals.every((v) => typeof v === 'number') ? 'number' : 'text'
      return out
    }
    if (!baseOf(c.type)) { out.type = 'text'; return out }
    if (c.options) {
      // 看板的泳道、分组表格的空组把选项名画了出来;别处只发看得到的行里用到的选项(按客户筛出来的视图不该带着其他客户的名字)
      const used = usedOptions(c)
      const lanes = (view.type === 'kanban' && c.id === st.cols[0]) || (grouped && c.id === groupCol.id && !view.groupHideEmpty)
      out.options = c.options.filter((o) => used.has(o) || (lanes && !(grouped && hiddenKeys.has(groupValueKey(o)))))
      const pick = (m: Record<string, string> | undefined): Record<string, string> | undefined =>
        m && Object.fromEntries(Object.entries(m).filter(([k]) => out.options!.includes(k)))
      if (c.optionLabels) out.optionLabels = pick(c.optionLabels)
      out.optionColors = Object.fromEntries(out.options.map((o) => [o, c.optionColors?.[o] ?? DEFAULT_OPTION_COLORS[c.options!.indexOf(o) % DEFAULT_OPTION_COLORS.length]]))
    }
    return out
  })

  const publicRows = rows.map((r): DbRow => {
    const cells: Record<string, CellValue> = {}
    for (const c of shown) {
      const v = r.cells[c.id]
      if (v == null) continue
      if (tree && c.id === tree.id) { if (typeof v === 'string' && rowIds.has(v)) cells[c.id] = v; continue }
      if (c.type === 'formula') { cells[c.id] = columns.find((x) => x.id === c.id)!.type === 'number' ? v : String(coerceForDisplay(v, 'text')) || String(v); continue }
      const kind = baseOf(c.type)
      if (!kind) continue
      if (c.type === 'file') { for (const f of fileRefs(v)) files.add(f); cells[c.id] = v; continue }
      // 列换过类型时旧值还留在格子里,界面上不显示:按现在的类型过一遍再发
      const out = PUBLIC_BASE[c.type] === 'text' && Array.isArray(v) ? v : coerceForDisplay(v, kind)
      if (out === null || out === '' || out === false || (Array.isArray(out) && !out.length)) continue
      cells[c.id] = out
    }
    return { id: r.id, cells }
  })

  const seen = new Set(shown.map((c) => c.id))
  const v: DbView = { id: view.id, name: view.name, type: view.type }
  if (view.openMode) v.openMode = view.openMode
  if (view.order) v.order = view.order.filter((id) => seen.has(id))
  if (view.widths) v.widths = Object.fromEntries(Object.entries(view.widths).filter(([id]) => seen.has(id)))
  if (view.autoSize !== undefined) v.autoSize = view.autoSize
  if (view.stats) v.stats = Object.fromEntries(Object.entries(view.stats).filter(([id]) => seen.has(id)))
  if (view.type === 'chart') { v.chartKind = view.chartKind; v.agg = view.agg }
  if (view.groupBy && seen.has(view.groupBy)) v.groupBy = view.groupBy
  if (grouped) {
    v.groupUnit = view.groupUnit
    v.groupSort = view.groupSort
    v.groupHideEmpty = view.groupHideEmpty
    // 手动排过的顺序里可能有筛掉的行的取值:只留看得到的行和泳道里有的
    const keys = new Set(publicRows.flatMap((r) => rowGroupValues(r.cells[groupCol.id], groupKind!, view.groupUnit).map(groupValueKey)))
    for (const o of columns.find((c) => c.id === groupCol.id)?.options ?? []) keys.add(groupValueKey(o))
    if (view.groupOrder) v.groupOrder = view.groupOrder.filter((k) => keys.has(k) && !hiddenKeys.has(k))
  }
  if (tree) { v.treeCol = tree.id; if (hidden.has(tree.id)) v.hidden = [tree.id] }
  // 折叠按隐藏列收行时,折叠本身就透露了那一列:整个不带
  if (view.fold && [...(view.fold.by ?? []), ...(view.fold.timeCol ? [view.fold.timeCol] : [])].every((id) => seen.has(id))) v.fold = view.fold
  Object.assign(v, st.patch)
  if (tree) delete v.groupBy
  for (const k of Object.keys(v) as Array<keyof DbView>) if (v[k] === undefined) delete v[k]
  return { ok: true, db: shell(columns, publicRows, v), files: [...files] }
}

/** 决定「谁看得到什么」的那几项配置的指纹。发布时客户端带上自己看到的,和云端那份对不上就先不发:
 *  刚藏的列、刚加的筛选还没同步上去时,云端会按旧配置公开。只取两边都认识的字段,键的顺序不影响结果。 */
export function viewGuard(db: DbFile, view: DbView): string {
  if (view.type === 'form') return `form-${fingerprint(JSON.stringify(publicForm(db, view)))}` // 问卷公开的就是这一份
  const text = JSON.stringify([
    view.type, [...(view.hidden ?? [])].sort(), (view.filters ?? []).map((f) => [f.colId, f.op, f.value ?? null]), view.filterMode ?? '',
    view.groupBy ?? '', [...(view.groupHidden ?? [])].sort(), db.columns.map((c) => [c.id, c.type]),
  ])
  return fingerprint(text)
}

/** 笔记里 `![[x.db|视图]]` 的视图段 → 视图。没写 = 第一个;写了但对不上 = null(应用里也不显示这一块)。 */
export function embeddedView(db: DbFile, selector: string | null | undefined): DbView | null {
  const views = viewsOf(db)
  return selector ? resolveViewSelector(views, selector) ?? null : views[0]
}
