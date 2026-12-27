/** 表单视图(view.type='form')纯逻辑:字段集 / 空值判定 / 必填校验 / 提交前清洗。
 *  无 React、无 store —— FormBody 只是它的壳,规则改这里并过 formLogic.test.ts。 */
import { fillsOf, formColumns, formFields as fieldsOf, shownIds, whenOf, type FormFill } from '@amadeus-shared/db/formView'
import type { CellValue, DbColumn, DbFile, DbView } from '@amadeus-shared/db/schema'

/** 表单字段集:required / defaults / desc 三张配置表的合法键域,指向域外的键一律被后面三个函数忽略。 */
export { formFields } from '@amadeus-shared/db/formView'

/** 「空」= 缺 / null / 空串 / 全空白串 / 空数组 / false(必填勾选 = 必须勾上)。0 不算空。 */
export function isBlank(v: CellValue | undefined): boolean {
  if (v == null || v === false) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  return false
}

/** 必填未填的字段(只看 fields 里的列:required 指向隐藏/已删/计算列的项不会把表单卡成永远提交不了)。 */
export function missingRequired(fields: DbColumn[], required: string[] | undefined, draft: Record<string, CellValue | undefined>): DbColumn[] {
  if (!required?.length) return []
  const req = new Set(required)
  return fields.filter((c) => req.has(c.id) && isBlank(draft[c.id]))
}

/** 提交前清洗:只保留字段集里的键,剥掉 undefined/null(cellValueSchema 没有 undefined 成员,漏一个 = 写盘被静默拒)。
 *  ⚠️ defaults 里混进的盖章列/计算列键也在这里剥:addRow 只保证盖章压最后,计算列键它不管,不剥就落盘破 E5。 */
export function cleanDraft(draft: Record<string, CellValue | undefined>, fields: DbColumn[]): Record<string, CellValue> {
  const allow = new Set(fields.map((c) => c.id))
  const out: Record<string, CellValue> = {}
  for (const [k, v] of Object.entries(draft)) if (allow.has(k) && v != null) out[k] = v
  return out
}

/** 打开表单 / 提交后清空时的初始草稿 = 清洗过的 defaults。 */
export const formDefaults = (view: Pick<DbView, 'form'>, fields: DbColumn[]): Record<string, CellValue> =>
  cleanDraft(view.form?.defaults ?? {}, fields)

/** 填到一半,题目可能已经在别处改了:选中的那项没了、单选换成了多选(或反过来),这一题就当没选。多选里还在的几项留着。 */
export function currentDraft<T extends CellValue | undefined>(fields: DbColumn[], draft: Record<string, T>): Record<string, T> {
  let next = draft
  for (const c of fields) {
    const v = draft[c.id]
    if (v === undefined || (c.type !== 'select' && c.type !== 'multiselect')) continue
    const left = c.type === 'select' ? (typeof v === 'string' && c.options?.includes(v) ? v : undefined)
      : Array.isArray(v) && v.length ? (v.every((x) => c.options?.includes(String(x))) ? v : v.filter((x) => c.options?.includes(String(x)))) : undefined
    if (left === v) continue
    next = { ...next }
    if (left === undefined || (Array.isArray(left) && !left.length)) delete next[c.id]; else next[c.id] = left as T
  }
  return next
}
const picks = (v: CellValue | undefined, option: string): boolean => (Array.isArray(v) ? (v as unknown[]).includes(option) : v === option)
/** 按现在填的样子:哪些题出现着,其中选中的选项要填哪几格。 */
export function onScreen(db: DbFile, view: DbView, draft: Record<string, CellValue | undefined>): { fields: DbColumn[]; fills: FormFill[] } {
  const columns = formColumns(db), all = fieldsOf(columns, view)
  const shown = shownIds(all.map((c) => ({ id: c.id, when: whenOf(columns, view, c.id) })), draft)
  const fields = all.filter((c) => shown.has(c.id))
  return { fields, fills: fields.flatMap((c) => fillsOf(columns, view, c).filter((f) => picks(draft[c.id], f.option))) }
}
/** 提交时的样子:还差哪几格(题目或填空的列编号),能写进表的有哪些。收起来的题不拦,也不写进去。 */
export function readyRow(db: DbFile, view: DbView, typed: Record<string, CellValue | undefined>): { missing: string[]; cells: Record<string, CellValue> } {
  const draft = currentDraft(fieldsOf(formColumns(db), view), typed)
  const { fields, fills } = onScreen(db, view, draft)
  const cells = cleanDraft(draft, fields)
  for (const f of fills) if (!isBlank(draft[f.id])) cells[f.id] = String(draft[f.id]).trim()
  return { missing: [...missingRequired(fields, view.form?.required, draft).map((c) => c.id), ...fills.filter((f) => f.required && isBlank(draft[f.id])).map((f) => f.id)], cells }
}
