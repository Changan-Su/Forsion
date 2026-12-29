/** Database(Notion 式表格)的文件格式与纯逻辑:vault 内独立 `.db` JSON 文件,笔记里 `![[xxx.db]]` 嵌入。
 *  主进程(写前校验)与渲染层(表格操作)双端引用;显示名存文件内,文件名只作 ![[ ]] 解析用。 */
import { z } from 'zod'
import type { ColumnType, CombinedSpec, DbFile, DbView } from './types'

// 形状和默认视图的正本在 tangu-agent/src/contracts/db/types.ts,引擎和服务端用同一份。
export * from './types'

// v2 adds record page content. Older clients reject it instead of stripping unknown body fields on save.
// v3 protects combined view definitions. Keep ordinary new databases compatible with v2 clients.
// v4 protects source-to-column mappings from v3 writers.
export const DB_VERSION = 4
export const DEFAULT_DB_VERSION = 2

const combinedLayout = z.enum(['list', 'table', 'week', 'board', 'timeline', 'gallery', 'chart'])
export const combinedSchema = z.object({
  mappings: z.array(z.object({
    source: z.string().min(1),
    title: z.string().min(1).optional(),
    date: z.string().min(1).optional(),
    done: z.string().min(1).optional(),
  })).optional(),
  sources: z.array(z.string().min(1)).min(1),
  left: combinedLayout,
  right: combinedLayout.optional(),
  linked: z.boolean(),
  unfinished: z.boolean().optional(),
}) satisfies z.ZodType<CombinedSpec>

/** 用户可选的列类型(picker 列表)。'page' 不在内:它是笔记视图自动创建的唯一身份列(Page Name),系统专用。 */
export const COLUMN_TYPES: ColumnType[] = ['text', 'number', 'checkbox', 'date', 'select', 'multiselect', 'url']

/** 笔记视图内置身份列的 id(= cell key);单元格值 = 笔记标题/文件名。一张视图至多一个。 */
export const PAGE_NAME_KEY = '__page_name'

const cellValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()])
/** 视图筛选 / 关联候选限定(DbColumn.refFilter)共用同一条件形状:单源,别各写各的。 */
const dbViewFilterSchema = z.object({ colId: z.string().min(1), op: z.string().min(1), value: cellValueSchema.optional() })
const dbColumnSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // 放行任意非空 type 字符串:插件注册的自定义类型(渲染层折算成 baseType)才能写盘不被拒。
  // 值本身仍由 cellValueSchema 严格校验,未知类型只会渲染回退为文本,不丢数据。
  type: z.string().min(1),
  options: z.array(z.string()).optional(),
  optionLabels: z.record(z.string(), z.string()).optional(),
  // 颜色名不在这里校验:认不出的名字只是退回按顺序取色,拒进会让整张表打不开。
  optionColors: z.record(z.string(), z.string()).optional(),
  optionWas: z.record(z.string(), z.string()).optional(),
  width: z.number().positive().optional(),
  formula: z.string().optional(),
  refDb: z.string().optional(),
  // ⚠️ z.object 默认 strip 未知键:DbColumn 接口新增字段必须同步加到这里,否则读端 parseDb
  // 与写端 dbFileSchema.parse 各剥一次 → 用户开的配置保存即丢、零报错(schema.test 的往返用例会抓)。
  multiple: z.boolean().optional(),
  titleCol: z.string().optional(),
  refFilter: z.array(dbViewFilterSchema).optional(),
  refFilterMode: z.enum(['and', 'or']).optional(),
  lookupRel: z.string().optional(),
  lookupBackCol: z.string().optional(),
  lookupCol: z.string().optional(),
  lookupAgg: z.string().optional(),
  lookupKind: z.enum(['links']).optional(),
  prefix: z.string().optional(),
  // 数字显示格式(接口 DbColumn.precision / unitPrefix / unitSuffix;strip 陷阱同上)。
  // precision 是整数且夹在 [0,6]:超界的配置一律拒进(渲染端 clampPrecision 再兜一层,坏文件不至于崩 Intl)。
  precision: z.number().int().min(0).max(6).optional(),
  unitPrefix: z.string().optional(),
  unitSuffix: z.string().optional(),
})
const dbRowSchema = z.object({
  id: z.string().min(1),
  cells: z.record(z.string(), cellValueSchema),
  body: z.string().optional(),
})
const dbViewSchema = z.object({
  combined: combinedSchema.optional(),
  previousNames: z.array(z.string()).optional(),
  id: z.string().min(1),
  name: z.string(),
  type: z.string().min(1), // 未知类型放行:渲染端回退表格,不丢配置
  openMode: z.enum(['side', 'center', 'full']).optional(),
  groupBy: z.string().optional(),
  // 表格日期分组档位 / 表格层级树列(接口 DbView.groupUnit / treeCol;strip 陷阱同上,漏这里 = 菜单一选保存即丢)
  groupUnit: z.enum(['day', 'month']).optional(),
  groupSort: z.enum(['manual', 'asc', 'desc']).optional(),
  groupOrder: z.array(z.string()).optional(),
  groupHidden: z.array(z.string()).optional(),
  groupHideEmpty: z.boolean().optional(),
  treeCol: z.string().optional(),
  // 规则行折叠(接口 DbViewFold;strip 陷阱同上)。minutes 只拒非正数,上限由读端 foldMinutesOf 夹。
  fold: z.object({
    by: z.array(z.string()).optional(),
    timeCol: z.string().optional(),
    minutes: z.number().positive().optional(),
  }).optional(),
  chartKind: z.string().optional(),
  agg: z.string().optional(),
  valueCol: z.string().optional(),
  dateCol: z.string().optional(),
  filters: z.array(dbViewFilterSchema).optional(),
  filterMode: z.string().optional(),
  sort: z.object({ colId: z.string().min(1), dir: z.enum(['asc', 'desc']) }).optional(),
  sorts: z.array(z.object({ colId: z.string().min(1), dir: z.enum(['asc', 'desc']) })).optional(),
  hidden: z.array(z.string()).optional(),
  // 每视图列序 / 列宽 / 自适应模式(接口 DbView.order / widths / autoSize;strip 陷阱同上,漏这里 = 开关一开保存即丢)
  order: z.array(z.string()).optional(),
  freezeCol: z.string().optional(),
  widths: z.record(z.string(), z.number().positive()).optional(),
  autoSize: z.boolean().optional(),
  stats: z.record(z.string(), z.string()).optional(),
  // 表单视图嵌套配置:接口 DbViewForm 加字段必须同步到这里(strip 陷阱同上)。
  form: z.object({
    required: z.array(z.string()).optional(),
    defaults: z.record(z.string(), cellValueSchema).optional(),
    desc: z.record(z.string(), z.string()).optional(),
    title: z.string().optional(),
    submitText: z.string().optional(),
    after: z.enum(['stay', 'table']).optional(),
    fields: z.array(z.string()).optional(),
    labels: z.record(z.string(), z.string()).optional(),
    intro: z.string().optional(),
    layout: z.record(z.string(), z.enum(['tiles', 'menu'])).optional(),
    submitterCol: z.string().optional(),
    fills: z.record(z.string(), z.record(z.string(), z.object({ col: z.string(), optional: z.boolean().optional() }))).optional(),
    when: z.record(z.string(), z.object({ col: z.string(), in: z.array(z.string()) })).optional(),
  }).optional(),
  // 甘特视图嵌套配置:接口 DbViewGantt 加字段必须同步到这里(strip 陷阱同上)。
  gantt: z.object({
    startCol: z.string().optional(),
    endCol: z.string().optional(),
    scale: z.enum(['day', 'week']).optional(),
  }).optional(),
})
export const dbFileSchema = z.object({
  version: z.number().int().min(1),
  name: z.string(),
  source: z.object({ folder: z.string() }).optional(),
  columns: z.array(dbColumnSchema),
  rows: z.array(dbRowSchema),
  views: z.array(dbViewSchema).optional(),
  // Without this key zod strips it on every read and write, and a renamed table loses its identity.
  tableId: z.string().min(1).optional(),
  intake: z.record(z.string(), z.number()).optional(),
})

/** 短随机 id(列/行):8 位 base36,表格规模下碰撞可忽略。 */
export const dbId = (): string => Math.random().toString(36).slice(2, 10)

/** Old named embeds keep their original owner even if another view later reuses the label. */
export function resolveViewSelector(views: DbView[], selector?: string | null): DbView | undefined {
  if (!selector) return
  const named = views.find(v => v.previousNames?.includes(selector)) ?? views.find(v => v.name === selector)
  if (named) return named
  const keyed = /^@+view\/(.*)$/.exec(selector)
  return keyed ? views.find(v => encodeURIComponent(v.id) === keyed[1]) : undefined
}

export function selectorForView(views: DbView[], view: DbView): string {
  if (view.name && view.name === view.name.trim() && !/[|\]\r\n]/.test(view.name) && resolveViewSelector(views, view.name)?.id === view.id) return view.name
  let key = '@view/' + encodeURIComponent(view.id)
  while (resolveViewSelector(views, key)?.id !== view.id) key = '@' + key
  return key
}

export function patchDbView(views: DbView[], id: string, patch: Partial<DbView>): DbView[] {
  const original = views.find(v => v.id === id)
  if (!original || !patch.name || patch.name === original.name) return views.map(v => v.id === id ? { ...v, ...patch } : v)
  const destination = resolveViewSelector(views, patch.name)
  const former = resolveViewSelector(views, original.name)
  return views.map(v => {
    const next = v.id === id ? { ...v, ...patch } : v
    const reserve = v.id === former?.id && v.id === id ? original.name
      : v.id === destination?.id && v.id !== id ? patch.name : undefined
    return reserve ? { ...next, previousNames: [...new Set([...(v.previousNames ?? []), reserve])] } : next
  })
}

/** 新数据库种子:1 个文本列 + 1 个空行(创建即可打字,不是空壳)。 */
export function emptyDb(name: string): DbFile {
  return {
    version: DEFAULT_DB_VERSION,
    name,
    // 默认「标题 + 文本」两列:只给一列身份列的话,新建的表第一件事永远是手动加一列
    // 才能记点东西。首列恒为身份列(columns[0]),第二列给正文。
    columns: [
      { id: dbId(), name: '标题', type: 'text' },
      { id: dbId(), name: '文本', type: 'text' },
    ],
    rows: [{ id: dbId(), cells: {} }],
  }
}

/** 新「笔记视图」种子:只含 Page Name 身份列;行来自 folder 里的笔记(不写 rows)。
 *  列(属性)在指向文件夹后按笔记 frontmatter 键的并集补全。 */
export function emptyNoteView(name: string, folder: string): DbFile {
  return {
    version: DEFAULT_DB_VERSION,
    name,
    source: { folder },
    columns: [{ id: PAGE_NAME_KEY, name: 'Page Name', type: 'page' }],
    rows: [],
  }
}

export type DbParseResult = { ok: true; data: DbFile } | { ok: false; error: string }

/** 宽容读 + 严格拒:JSON 损坏 / 结构不符 / 版本过新(前向保护)都返回错误而非异常。 */
export function parseDb(text: string): DbParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: 'JSON 解析失败' }
  }
  const r = dbFileSchema.safeParse(raw)
  if (!r.success) return { ok: false, error: '不是有效的 Database 文件结构' }
  if (r.data.version > DB_VERSION) return { ok: false, error: `版本过新(v${r.data.version}),请升级应用` }
  return { ok: true, data: withDbFormatVersion(r.data) }
}

/** Legacy tables remain v1 until they contain page content; promotion is deliberately one-way. */
export function withDbFormatVersion(db: DbFile): DbFile {
  if (db.version < 4 && db.views?.some(view => view.combined?.mappings?.length)) return { ...db, version: 4 }
  if (db.version < 3 && db.views?.some(view => view.combined || view.type === 'combined')) return { ...db, version: 3 }
  return db.version < 2 && db.rows.some((row) => row.body !== undefined) ? { ...db, version: 2 } : db
}

/** 两空格缩进 + 尾换行:vault 常入 git,保持可 diff。 */
export function serializeDb(db: DbFile): string {
  return `${JSON.stringify(withDbFormatVersion(db), null, 2)}\n`
}

// 单元格的宽容折算在 ./coerce(正本在 tangu-agent/src/contracts/db/,引擎的多维表工具用同一份)。
export { coerceForDisplay } from './coerce'
