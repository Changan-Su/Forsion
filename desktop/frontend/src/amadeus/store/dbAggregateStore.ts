/** 跨库聚合层:枚举全库 .db → 读出各多维表 → 摊平成统一行,供 ToDo/Calendar 视图按属性类型消费。
 *  经典表 + 笔记视图都覆盖(笔记视图行来自 noteViewStore/listPageProps)。数据与表格嵌入共用
 *  dbStore/noteViewStore —— 视图里改一格 = 表格里改一格,live 一致;写回也复用它们的写穿/防抖。
 *  刷新时机(非热路径):视图挂载 / 新增 .db(structureChange)/ vault 切换。.db 无 watcher,
 *  外部改 .db 不自动回灌(与表格嵌入同现状)。 // ponytail: 量大再上增量;先全量够用 */
import { useEffect, useMemo } from 'react'
import { coerceForDisplay, dbId, type CellValue, type DbColumn } from '@amadeus-shared/db/schema'
import { fmValueToCell } from '@amadeus-shared/db/pageFrontmatter'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { isStamped, newRowCells, resolveBaseType } from '../blocks/database/propertyTypes'
import { dropSelfRefs, type DroppedRef } from '../blocks/database/rowLink'
import '../blocks/database/propertyTypes.builtins' // 确保内置 todo/calendarDate 在场
import { useDbStore } from './dbStore'
import { HUMAN_CAL } from './humanCalendarIo'
import { useNoteViewStore } from './noteViewStore'
import { flushAllScopes, usePageStore } from './pageStore'
import { ensureAmadeusReady } from '../../amadeusPlugins'
import { amadeus } from '../api'
import { actDebounced, shortVal } from '../../activity/log'
import { registerMessages, translate } from '../../i18n'

registerMessages({
  'dbagg.copyName': { zh: '{name} 副本', en: '{name} copy' },
  'dbagg.confirmDeleteNote': {
    zh: '删除此事件会一并删除对应的笔记文件，确定？',
    en: 'Deleting this event also deletes its note file. Continue?',
  },
})

const DB_RE = /\.db$/i

export interface AggRow {
  rowId: string
  name: string
  cells: Record<string, CellValue>
  /** 经典表记录正文必须随日历的复制/删除快照保留；笔记视图正文仍由笔记文件管理。 */
  body?: string
}
export interface AggDb {
  path: string
  name: string
  isNoteView: boolean
  folder?: string
  columns: DbColumn[]
  rows: AggRow[]
  /** 只读源(如 agent 日程 `agent://…` 合成库):Calendar 不可拖拽/编辑,图例无默认库星标。 */
  readonly?: boolean
  /** **可编辑投影**的写回接缝(目前只有笔记正文 `@` 标记源 `mdnote://`):这类源在磁盘上没有 .db,
   *  真源是别处的一行 markdown。给了这个函数 = 单元格可写(拖动/改期照常走 setAggCell),
   *  但 `readonly` **仍然为真** —— 删除、复制、当默认库、成为快速添加目标一律照旧关着。 */
  writeCell?(rowId: string, colId: string, value: CellValue | undefined): void
  /** 「打开来源」的去处。合成源在磁盘上没有 .db,openDb(db.path) 是个假路径 —— 由源自己说去哪。 */
  openRow?(rowId: string): void
  /** 所属 Vault 标签(纯展示):跨侧/多 Vault 汇总时图例淡显后缀,标注该日历归属。 */
  vaultLabel?: string
}

/** 任意 cell → 展示文本(供名称列/其它列只读展示)。 */
export const cellText = (v: CellValue | undefined): string => {
  const s = coerceForDisplay(v ?? null, 'text')
  return typeof s === 'string' ? s : String(s ?? '')
}

/** 聚合全库所有多维表(含笔记视图);随底层 store 变化重渲染。不做类型过滤。
 *  .db 路径直接取自 pageStore.files(vault 就绪 / 结构变更即到位)—— 重启后无需手动刷新即自动出现。 */
export function useAllDatabases(): AggDb[] {
  const files = usePageStore((s) => s.files)
  const entries = useDbStore((s) => s.entries)
  const folders = useNoteViewStore((s) => s.folders)
  const paths = useMemo(() => files.filter((f) => DB_RE.test(f)), [files])

  // Calendar/ToDo 视图挂载即确保 vault 已恢复(否则直接进 Calendar Space 时 vault 从未加载 → files 空)。
  useEffect(() => {
    ensureAmadeusReady()
  }, [])

  // 路径就绪即加载各 .db(重启:vault 恢复 → files 到位 → 这里自动触发)。
  useEffect(() => {
    for (const p of paths) void useDbStore.getState().load(p, p)
  }, [paths])

  // 笔记视图库:额外加载其数据来源文件夹。
  useEffect(() => {
    for (const p of paths) {
      const folder = entries[p]?.data?.source?.folder
      if (folder !== undefined) void useNoteViewStore.getState().load(folder)
    }
  }, [paths, entries])

  return useMemo(() => aggregateDatabases(paths, entries, folders), [paths, entries, folders])
}

type DbEntries = ReturnType<typeof useDbStore.getState>['entries']
type NoteFolders = ReturnType<typeof useNoteViewStore.getState>['folders']

/** 一张表摊平成 AggDb;没加载好 / 读坏了 = null。 */
function aggOne(p: string, entries: DbEntries, folders: NoteFolders): AggDb | null {
  const e = entries[p]
  const db = e?.status === 'ok' ? e.data : null
  if (!db) return null
  const folder = db.source?.folder
  if (folder !== undefined) {
    const props = folders[folder]?.props ?? []
    const rows: AggRow[] = props.map((pr) => ({
      rowId: pr.path,
      name: pr.title,
      cells: Object.fromEntries(
        db.columns.map((c) => [c.id, c.type === 'page' ? pr.title : fmValueToCell(pr.fm[c.id], resolveBaseType(c.type))]),
      ),
    }))
    return { path: p, name: db.name, isNoteView: true, folder, columns: db.columns, rows }
  }
  const nameId = db.columns[0]?.id ?? ''
  // 名称空就是空:不回落 r.id(随机编码曾漏进日历/待办显示),消费方自己决定兜底文案或隐藏。
  const rows: AggRow[] = db.rows.map((r) => ({ rowId: r.id, name: cellText(r.cells[nameId]), cells: r.cells, ...(r.body !== undefined ? { body: r.body } : {}) }))
  return { path: p, name: db.name, isNoteView: false, columns: db.columns, rows }
}

/** useAllDatabases 的纯函数本体(插件 ctx.databases 也走它)。 */
export function aggregateDatabases(paths: string[], entries: DbEntries, folders: NoteFolders): AggDb[] {
  return paths.map((p) => aggOne(p, entries, folders)).filter((x): x is AggDb => !!x)
}

/** 按路径取当前一张表(写口用,不全量重算)。 */
export function getAggDb(path: string): AggDb | null {
  if (path !== HUMAN_CAL && (!DB_RE.test(path) || !usePageStore.getState().files.includes(path))) return null
  return aggOne(path, useDbStore.getState().entries, useNoteViewStore.getState().folders)
}

/** 非 React 版 useAllDatabases(插件 ctx.databases):立刻回调一次,之后底层 store 一变就回调。
 *  ready = 库已打开、文件清单已到、每张 .db 与笔记视图文件夹都落定(读坏 / 不存在也算落定)——
 *  用来区分「还在加载」与「库里真没有表」。
 *  ⚠️加载只在路径集合变化时发(笔记视图文件夹:路径或条目变化时),**不能**跟着每次 store 变化发:
 *  dbStore.load 会重读 missing 的条目、noteViewStore.load 会重刷没 ok 的文件夹,跟着变化发 = 一张坏表引发重读风暴。 */
export function watchAllDatabases(cb: (dbs: AggDb[], ready: boolean) => void, selected?: ReadonlySet<string>): () => void {
  ensureAmadeusReady()
  let files: string[] | null = null
  let entries: DbEntries | null = null
  let folders: NoteFolders | null = null
  let paths: string[] = []
  const run = (): void => {
    const pg = usePageStore.getState()
    const en = useDbStore.getState().entries
    const fo = useNoteViewStore.getState().folders
    if (pg.files === files && en === entries && fo === folders) return
    const filesChanged = pg.files !== files
    const entriesChanged = en !== entries
    files = pg.files; entries = en; folders = fo
    if (filesChanged) {
      paths = pg.files.filter((f) => DB_RE.test(f) && (!selected || selected.has(f)))
      for (const p of paths) void useDbStore.getState().load(p, p)
    }
    const noteFolders = paths.map((p) => en[p]?.data?.source?.folder).filter((f): f is string => f !== undefined)
    if (filesChanged || entriesChanged) for (const f of noteFolders) void useNoteViewStore.getState().load(f)
    const ready = !!pg.vaultRoot && pg.filesPendingFor === null
      && paths.every((p) => { const st = en[p]?.status; return !!st && st !== 'loading' })
      && noteFolders.every((f) => { const st = fo[f]?.status; return !!st && st !== 'loading' })
    cb(aggregateDatabases(paths, en, fo), ready)
  }
  const offs = [usePageStore.subscribe(run), useDbStore.subscribe(run), useNoteViewStore.subscribe(run)]
  run()
  return () => { for (const off of offs) off() }
}

/** 「含某属性类型列」的子集(旧接口保留;新日历/待办改走成员制)。 */
export function useAggregatedDatabases(type: string): AggDb[] {
  const all = useAllDatabases()
  return useMemo(() => all.filter((db) => db.columns.some((c) => c.type === type)), [all, type])
}

/** 日历锚点日期列 = primitive/自定义 baseType=date,或富类型 calendarDate / created(baseType=text;
 *  created 存 `YYYY-MM-DDTHH:mm` 与 calendarDate 单侧串同款)。 */
export const isDateCol = (c: DbColumn): boolean => resolveBaseType(c.type) === 'date' || c.type === 'calendarDate' || c.type === 'created'
/** 完成/待办勾选列 = baseType=checkbox(含 primitive checkbox 与旧 todo 类型)。 */
export const isCheckboxCol = (c: DbColumn): boolean => resolveBaseType(c.type) === 'checkbox'
/** 缺省日期列:created 只当兜底 —— 它排在真日期列前面时不能抢走日历锚点。 */
export const firstDateCol = (db: AggDb): DbColumn | undefined =>
  db.columns.find((c) => isDateCol(c) && c.type !== 'created') ?? db.columns.find(isDateCol)
export const firstCheckboxCol = (db: AggDb): DbColumn | undefined => db.columns.find(isCheckboxCol)

/** 全库 .db 是否都已「落定」(非 loading)——一次性迁移前用它等齐,防只迁到先加载好的那几个。 */
export function useDatabasesReady(): boolean {
  const files = usePageStore((s) => s.files)
  const entries = useDbStore((s) => s.entries)
  const paths = useMemo(() => files.filter((f) => DB_RE.test(f)), [files])
  return paths.length > 0 && paths.every((p) => { const st = entries[p]?.status; return !!st && st !== 'loading' })
}

/** 写回一格:经典表 → dbStore.mutate;笔记视图 → noteViewStore.setProp。自定义类型按 baseType 落盘。 */
export function setAggCell(db: AggDb, rowId: string, colId: string, value: CellValue | undefined, expected?: { value: CellValue | undefined }): void {
  const col = db.columns.find((c) => c.id === colId)
  if (isStamped(col?.type ?? '')) return // 盖章列(自动编号/创建时间)建行即定,与 DatabaseEmbed.setCell 同一道闸
  const base = resolveBaseType(col?.type ?? 'text')
  // 活动日志:行属性变更(通用,任何列类型)——row.edit db+p=列名+v=新值+行标题;同格 10s 防抖取末态
  // (日期拖拽实时更新高频调用)。Calendar/Todo List/事件卡全走此收口。待办勾选即 p=待办 v=true。
  if (col) {
    const name = colId === db.columns[0]?.id ? shortVal(value) : db.rows.find((r) => r.rowId === rowId)?.name
    actDebounced('row.edit', { db: db.name, p: col.name, v: shortVal(value), text: name }, `${db.path}|${rowId}|${colId}`)
  }
  if (db.writeCell) { // 可编辑投影:写回真源(那一行 markdown),不碰 useDbStore
    db.writeCell(rowId, colId, value)
    return
  }
  if (db.isNoteView && db.folder !== undefined) {
    useNoteViewStore.getState().setProp(db.folder, rowId, colId, value, base)
    return
  }
  const expectedTable = useDbStore.getState().entries[db.path]?.data?.tableId
  useDbStore.getState().mutate(db.path, (d) => expected && d.tableId !== expectedTable ? d : ({
    ...d,
    rows: d.rows.map((r) => {
      if (r.id !== rowId) return r
      if (expected && !sameCell(r.cells[colId], expected.value)) return r // Recheck when a CAS replay sees later edits.
      const cells = { ...r.cells }
      if (value === undefined) delete cells[colId]
      else cells[colId] = value
      return { ...r, cells }
    }),
  }))
}

/** 经典表的记录正文(插件 mountRecord 的 body):与 DatabaseEmbed 行预览同一条 mutate,正文从 v2 起才有。
 *  笔记视图(正文是笔记文件)、只读源 / 可编辑投影一律不写。 */
export function setAggBody(db: AggDb, rowId: string, body: string, expected?: { body: string }): void {
  if (db.isNoteView || db.readonly || db.writeCell) return
  // expected:插件 ctx.databases.setBody 的比对交换 —— 落盘重放时正文已被别处改过就不写(同 setAggCell 的 expected)
  useDbStore.getState().mutate(db.path, (d) => ({ ...d, version: Math.max(d.version, 2), rows: d.rows.map((r) => r.id === rowId && (!expected || (r.body ?? '') === expected.body) ? { ...r, body } : r) }))
}

/** 新建一个事件行(双击创建):经典表 push 新行;笔记视图新建笔记 + 写日期 frontmatter。
 *  返回新行的 rowId(经典)/ 笔记路径(笔记视图),供旁弹卡片定位。 */
export function createAggEvent(db: AggDb, calColId: string, value: string, name: string): Promise<string> {
  return addAggRow(db, { [calColId]: value }, name)
}

/** 笔记视图建行要跨几次 await:之后再写属性前确认还在原来的库(路径是库相对的,换了库就写进别的笔记),
 *  且调用方(插件)没喊停;不满足就抛。 */
function stillHere(ok?: () => boolean): () => void {
  const vault = usePageStore.getState().vaultRoot
  return () => { if (usePageStore.getState().vaultRoot !== vault || (ok && !ok())) throw new Error('aborted: vault switched or caller gone') }
}

/** 新建一行(带初值):经典表 push 新行(name 写首列,cells 里已给首列就不覆盖);笔记视图新建笔记、
 *  有 name 就改名、再逐列写属性(page 身份列 = 笔记标题,跳过)。返回 rowId / 笔记路径。 */
export async function addAggRow(db: AggDb, init: Record<string, CellValue>, name = '', ok?: () => boolean): Promise<string> {
  const nameCol = db.columns[0]
  if (db.isNoteView && db.folder !== undefined) {
    const still = stillHere(ok)
    let notePath = await useNoteViewStore.getState().addNote(db.folder)
    still()
    // 先改名再写属性:setProp 的防抖写按路径落,反过来会在旧路径上把文件写活。
    if (name.trim()) notePath = await useNoteViewStore.getState().renameNote(db.folder, notePath, name)
    still()
    for (const [colId, v] of Object.entries(init)) {
      const col = db.columns.find((c) => c.id === colId)
      if (col && col.type !== 'page') useNoteViewStore.getState().setProp(db.folder, notePath, colId, v, resolveBaseType(col.type))
    }
    return notePath
  }
  const rowId = dbId()
  const cells: Record<string, CellValue> = { ...init }
  if (nameCol && !(nameCol.id in cells) && name) cells[nameCol.id] = name
  // 盖章(自动编号/创建时间)在回调**内**按 d.rows 算(CAS 重放拿最新行,见 propertyTypes.newRowCells)。
  // 盖章压在**最后**:created 也算日期列(兜底),日历若以它为锚建事件,点击日不得伪造成创建时间
  // (codex 抓的)—— 这种表上新事件落在「现在」,与该列只读语义一致;真日期列不受影响(盖章键与它不重叠)。
  useDbStore.getState().mutate(db.path, (d) => ({ ...d, rows: [...d.rows, { id: rowId, cells: { ...cells, ...newRowCells(d) } }] }))
  return rowId
}

/** 删除一个事件行:经典表删行;笔记视图删对应笔记(二次确认,删的是文件)。
 *  返回本次从同文件自引用列里摘掉的引用清单(笔记视图 / 无人引用 = 空数组),交给 restoreAggRow 撤销时条件回填 ——
 *  否则撤销只回来一行孤儿,别的行指向它的关联已经丢了(Codex 评审抓的)。
 *  ⚠️ 清单在 mutate 回调**内**收集(CAS 冲突重放会再跑一次回调,以最后一次为准),返回的是同一个数组引用。 */
export function deleteAggRow(db: AggDb, rowId: string, expected?: AggRow): DroppedRef[] {
  const removed: DroppedRef[] = []
  if (db.isNoteView && db.folder !== undefined) {
    if (window.confirm(translate('dbagg.confirmDeleteNote'))) void useNoteViewStore.getState().deleteNote(db.folder, rowId)
    return removed
  }
  // 与 DatabaseEmbed.delRow 同一道清理:只摘同文件内的自引用,跨文件悬空刻意不级联(rowLink.dropSelfRefs)
  useDbStore.getState().mutate(db.path, (d) => {
    removed.length = 0 // 重放从头记
    if (expected) {
      const row = d.rows.find((r) => r.id === rowId)
      const stamps = new Set(d.columns.filter((c) => c.type === 'updated').map((c) => c.id))
      const cells = (v: Record<string, CellValue>): string => JSON.stringify(Object.keys(v).filter((k) => !stamps.has(k) && v[k] != null).sort().map((k) => [k, v[k]]))
      // This predicate is part of the replayed operation, not just the optimistic UI check.
      if (!row || row.body !== expected.body || cells(row.cells) !== cells(expected.cells)) return d
    }
    return dropSelfRefs({ ...d, rows: d.rows.filter((r) => r.id !== rowId) }, rowId, [db.path], removed)
  })
  return removed
}

const sameCell = (a: CellValue | undefined, b: CellValue | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Calendar 删除后的轻量撤销：仅经典表可无损恢复原 row；笔记视图仍走文件删除确认，不伪造文件级撤销。
 *  ⚠️ **不盖章**(不调 newRowCells):恢复的是原来那一行(连 rowId 都复用),重新盖章会把原编号/原创建时间
 *  改掉 —— 撤销就不再是撤销了。别在「统一走 newRowCells」的重构里顺手把这里一起改了。
 *  removed = deleteAggRow 返回的自引用清单:逐格**条件**回填 —— 该格现在的值仍等于「摘除后的值」才写回原值,
 *  用户在删与撤销之间改过那一格就不动它(撤销不能吞掉用户的新编辑)。 */
export function restoreAggRow(db: AggDb, row: AggRow, removed: DroppedRef[] = []): void {
  if (db.readonly || db.isNoteView) return
  useDbStore.getState().mutate(db.path, (d) => {
    if (d.rows.some((r) => r.id === row.rowId)) return d
    const byRow = new Map<string, DroppedRef[]>()
    for (const x of removed) byRow.set(x.rowId, [...(byRow.get(x.rowId) ?? []), x])
    const rows = byRow.size ? d.rows.map((r) => {
      const list = byRow.get(r.id)
      if (!list) return r
      let cells: Record<string, CellValue> | null = null
      for (const x of list) {
        if (!sameCell(r.cells[x.colId], x.after)) continue // 此后被改过:保留用户的值
        cells ??= { ...r.cells }
        if (x.before === undefined) delete cells[x.colId]
        else cells[x.colId] = Array.isArray(x.before) ? [...x.before] : x.before
      }
      return cells ? { ...r, cells } : r
    }) : d.rows
    return { ...d, rows: [...rows, { id: row.rowId, cells: { ...row.cells }, ...(row.body !== undefined ? { body: row.body } : {}) }] }
  })
}

/** 复制一行(键盘粘贴):经典表克隆全部单元格为新行(同日期/时间的原位副本);
 *  笔记视图新建笔记 + 逐列拷贝属性(page 身份列除外)。返回新 rowId / 笔记路径,失败返回 null。 */
export async function duplicateAggRow(db: AggDb, rowId: string, ok?: () => boolean, noteText?: string): Promise<string | null> {
  if (db.readonly) return null
  const src = db.rows.find((r) => r.rowId === rowId)
  if (!src) return null
  if (db.isNoteView && db.folder !== undefined) {
    const still = stillHere(ok)
    // Copy the complete note, including its body, instead of silently dropping document content.
    if (noteText === undefined) {
      await flushAllScopes(true)
      still()
      noteText = (await amadeus.readTextFile(src.rowId)) ?? undefined
      still()
    }
    if (noteText === undefined) return null
    const notePath = await useNoteViewStore.getState().addNote(db.folder, translate('dbagg.copyName', { name: src.name || translate('amadeus.default.note') }))
    still()
    const written = await amadeus.writeTextFile(notePath, noteText, { base: textFingerprint('') })
    still()
    if (written && !written.ok) throw new Error('duplicate aborted: destination changed')
    await useNoteViewStore.getState().refresh(db.folder)
    still()
    const stamps = newRowCells({ version: 1, name: db.name, columns: db.columns, rows: db.rows.map((r) => ({ id: r.rowId, cells: r.cells })) })
    for (const c of db.columns) {
      if (c.type === 'page') continue // 身份列 = 笔记标题,由 addNote 定,不覆盖
      const v = isStamped(c.type) ? stamps[c.id] : src.cells[c.id]
      if (v !== undefined) useNoteViewStore.getState().setProp(db.folder, notePath, c.id, v, resolveBaseType(c.type))
    }
    return notePath
  }
  const newId = dbId()
  // 合并序与新建**相反**:盖章压掉从源行复制来的自动编号/创建时间,否则粘贴一次就重号、创建时间还是老的。
  useDbStore.getState().mutate(db.path, (d) => ({ ...d, rows: [...d.rows, { id: newId, cells: { ...src.cells, ...newRowCells(d) }, ...(src.body !== undefined ? { body: src.body } : {}) }] }))
  return newId
}

/** 写回名称:笔记视图(page 身份列)= 重命名笔记;经典表 = 写首列。 */
export function setAggName(db: AggDb, rowId: string, value: string): void {
  const nameCol = db.columns[0]
  if (db.isNoteView && db.folder !== undefined && nameCol?.type === 'page') {
    if (value.trim()) void useNoteViewStore.getState().renameNote(db.folder, rowId, value.trim())
    return
  }
  setAggCell(db, rowId, nameCol?.id ?? '', value || undefined)
}

// 结构变更(新增/删除文件,含 .db)→ 刷新 pageStore.files(paths 反应式跟随;Calendar-only 空间下
// 也生效,不依赖 Amadeus 编辑器视图挂载)。vault 切换的缓存作废由 dbStore 自身负责。
if (typeof window !== 'undefined' && window.amadeus) {
  amadeus.onStructureChange?.(() => void usePageStore.getState().refreshStructure())
}
