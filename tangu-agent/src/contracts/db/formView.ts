/** 表单视图 = 问卷。题目清单、公开的问卷定义、答案校验、并入表里,都在这里;服务端和客户端用同一份
 *  (正本在这里,桌面 `shared/amadeus/db/` 转出口,`server/scripts/sync-amadeus-shared.mjs` 拷过去)。纯逻辑,不碰存储。
 *
 *  ⚠️ DbViewForm 的 fields / labels / intro / layout / submitterCol / fills / when 和 DbFile.intake 都可选:不认识它们的客户端存一次表,这几项就没了。
 *  fields 没了不能按 hidden 推题目:后来加的列会跟着跑进已经公开的问卷。发布过的问卷在服务端有一份(FormKeep),从那里补;没发布过的补不回来。 */
import { parseCalDate } from './calDate.js'
import { localMinuteStamp } from './stamp.js'
import { viewsOf, type CellValue, type DbColumn, type DbFile, type DbRow, type DbView, type DbViewForm } from './types.js'

export type QuestionType = 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multiselect' | 'url'
const QUESTION: Record<string, QuestionType> = {
  text: 'text', number: 'number', checkbox: 'checkbox', todo: 'checkbox', date: 'date', calendarDate: 'date', select: 'select', multiselect: 'multiselect', url: 'url',
}
/** 这种列在公开的问卷里是哪种题;null = 不开放(关联、人员、附件、插件列)。 */
export const questionType = (type: string): QuestionType | null => (Object.hasOwn(QUESTION, type) ? QUESTION[type] : null)
/** 值由程序写、填表时改不了的列:公式、引用、自动编号、创建 / 修改时间。 */
const NOT_FILLABLE = new Set(['formula', 'lookup', 'autonumber', 'created', 'updated'])
export const isFillable = (type: string): boolean => !NOT_FILLABLE.has(type)

/** 选项在这个数以内平铺,更多收成下拉。 */
export const TILE_MAX = 8
export const FORM_LIMITS = { text: 5000, url: 2000, bytes: 64 * 1024 }

/** 不认识的客户端存盘时会丢的那几项设置。问卷发布着,服务端就留有一份。 */
export type FormKeep = Pick<DbViewForm, 'labels' | 'intro' | 'layout' | 'submitterCol' | 'fills' | 'when'> & { fields: string[] }
export const keepOf = (view: DbView): FormKeep | null => {
  const f = view.form
  return f?.fields ? { fields: f.fields, labels: f.labels, intro: f.intro, layout: f.layout, submitterCol: f.submitterCol, fills: f.fills, when: f.when } : null
}
/** 补上丢了的设置。表里有题目清单就用表里的,没有才整份换成 keep。
 *  fills 和 when 各看各的:客户端可能只认得题目清单,存盘时只丢这两样。键在、值是 {} 表示用户清空过,不补。
 *  keep 为空(没发布过、还没读到)时原样返回。编辑、应用内填写和公开页都要先过这一步,看到的才是同一份问卷。 */
export const withKeep = (view: DbView, keep: FormKeep | null | undefined): DbView => {
  const f = view.form
  if (!keep) return view
  if (!f?.fields) return { ...view, form: { ...f, ...keep } }
  return (f.fills || !keep.fills) && (f.when || !keep.when) ? view : { ...view, form: { ...f, fills: f.fills ?? keep.fills, when: f.when ?? keep.when } }
}

/** 问卷里的列,按题目顺序。没有题目清单的老表单:表里的列序减去隐藏的。 */
export function formFields(columns: DbColumn[], view: Pick<DbView, 'hidden' | 'form'>): DbColumn[] {
  const ok = columns.filter((c) => isFillable(c.type))
  const ids = view.form?.fields
  if (ids) return ids.flatMap((id) => ok.find((c) => c.id === id) ?? [])
  const hidden = new Set(view.hidden ?? [])
  return ok.filter((c) => !hidden.has(c.id))
}
/** 能进数据库、能原样显示的文字:去掉 NUL,落单的半个代理对换成替换符(数据库的 JSON 列两样都不收)。 */
const cleanText = (s: string): string => s.replace(/\u0000/g, '').replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
export function cleanJson<T>(v: T): T {
  if (typeof v === 'string') return cleanText(v) as T
  if (Array.isArray(v)) return v.map(cleanJson) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanText(k), cleanJson(x)])) as T
  return v
}
export const formLabel = (view: Pick<DbView, 'form'>, col: DbColumn): string => (Object.hasOwn(view.form?.labels ?? {}, col.id) ? view.form!.labels![col.id] : col.name)

/** 换题目清单。hidden 跟着写,老客户端看到的题目才一致;程序写的列原来藏没藏不变。 */
export function withFields(columns: DbColumn[], view: DbView, fields: string[]): DbView {
  const own = new Set(columns.filter((c) => isFillable(c.type)).map((c) => c.id))
  const hidden = [...(view.hidden ?? []).filter((id) => !own.has(id)), ...columns.filter((c) => own.has(c.id) && !fields.includes(c.id)).map((c) => c.id)]
  return { ...view, hidden, form: { ...view.form, fields } }
}
/** 表里加了列:没进题目清单的,在各张表单里都藏起来。老表单按 hidden 推题目,不藏就会自己跑进去。 */
export function keepNewColumnsOut(before: DbFile, after: DbFile): DbFile {
  if (after.columns === before.columns) return after
  const had = new Set(before.columns.map((c) => c.id))
  const added = after.columns.filter((c) => !had.has(c.id)).map((c) => c.id)
  if (!added.length || !after.views?.some((v) => v.type === 'form')) return after
  return { ...after, views: after.views.map((v) => {
    const hide = v.type === 'form' ? added.filter((id) => !v.form?.fields?.includes(id) && !v.hidden?.includes(id)) : []
    return hide.length ? { ...v, hidden: [...(v.hidden ?? []), ...hide] } : v
  }) }
}
/** 问卷的题目、填空、条件只从这些列里取。装着填写人名字的列不在内。 */
export const formColumns = (db: DbFile): DbColumn[] => { const secret = submitterCols(db); return db.columns.filter((c) => !secret.has(c.id)) }
/** 改这张问卷之前先把题目清单写死。fills、when 缺着就让它缺着:替用户写成 {} 等于说「清空过」,以后读到 keep 也不会补。 */
export const pinFields = (columns: DbColumn[], view: DbView, keep?: FormKeep | null): DbView => {
  const v = withKeep(view, keep)
  return withFields(columns, v, v.form?.fields ?? formFields(columns, v).map((c) => c.id))
}

// ── 选中后填空、满足条件才出现 ───────────────────────────────────────────────

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined)
const isChoice = (type: string): boolean => type === 'select' || type === 'multiselect'
/** 填空写进去的那些列。它们跟着题目走,不单独当题,也不出现在「还没放进来的列」里。 */
export const fillCols = (view: DbView): Set<string> => new Set(Object.values(view.form?.fills ?? {}).flatMap((m) => Object.values(m).map((x) => x.col)))
/** 这道题哪些选项选中后要填空。选项或列没了、列不是文字了、列自己就是一道题:不算。 */
export function fillsOf(columns: DbColumn[], view: DbView, col: DbColumn): FormFill[] {
  const map = isChoice(col.type) ? own(view.form?.fills, col.id) : undefined
  return !map ? [] : [...new Set(col.options ?? [])].flatMap((option) => {
    const f = own(map, option), to = f && columns.find((c) => c.id === f.col)
    return to?.type === 'text' && !view.form?.fields?.includes(to.id) ? [{ option, id: to.id, required: !f!.optional }] : []
  })
}
/** 这道题的出现条件。看的那道题得排在它前面、还是选择题、选项还在;不成立就没有条件,一直显示。 */
export function whenOf(columns: DbColumn[], view: DbView, colId: string): FormWhen | undefined {
  const w = own(view.form?.when, colId), list = w ? formFields(columns, view) : [], at = list.findIndex((c) => c.id === w?.col)
  if (!w || at < 0 || at >= list.findIndex((c) => c.id === colId) || !isChoice(list[at].type)) return undefined
  const picks = w.in.filter((o) => list[at].options?.includes(o))
  return picks.length ? { id: w.col, in: picks } : undefined
}
/** 去掉已经不成立的条件(看的题移走了、排到后面去了)。only = 只收拾这几道题的。dropped = 去掉了哪几道题的。 */
export function pruneWhen(columns: DbColumn[], view: DbView, only?: string[]): { view: DbView; dropped: string[] } {
  const dropped = Object.keys(view.form?.when ?? {}).filter((id) => (!only || only.includes(id)) && !whenOf(columns, view, id))
  if (!dropped.length) return { view, dropped }
  return { view: { ...view, form: { ...view.form, when: Object.fromEntries(Object.entries(view.form!.when!).filter(([id]) => !dropped.includes(id))) } }, dropped }
}
/** 按现在的答案,哪些题该出现。看的那道题自己没出现,它也不出现。list 按题目顺序。 */
export function shownIds(list: Array<{ id: string; when?: FormWhen }>, answers: Record<string, unknown>): Set<string> {
  const shown = new Set<string>()
  for (const q of list) {
    if (q.when) {
      const v = shown.has(q.when.id) ? own(answers, q.when.id) : undefined
      if (!(Array.isArray(v) ? v : [v]).some((x) => typeof x === 'string' && q.when!.in.includes(x))) continue
    }
    shown.add(q.id)
  }
  return shown
}
/** 关着的补充列里,哪些能还给这个选项:一列文字,不是任何一张问卷的题目、填空或提交人,而且有字的每一行在这道题上都选了它。
 *  后一条防止把别的选项收来的回答接到它名下。written = 里面有字;空列谁都能用。 */
export function idleFills(d: DbFile, colId: string, option: string): Array<{ column: DbColumn; written: boolean }> {
  const taken = new Set([...submitterCols(d), ...viewsOf(d).flatMap((v) => [
    ...(v.form?.fields ?? []), ...(v.type === 'form' ? formFields(d.columns, v).map((c) => c.id) : []), ...fillCols(v)])])
  return d.columns.flatMap((column) => {
    if (column.type !== 'text' || column.id === colId || taken.has(column.id)) return []
    const rows = d.rows.filter((r) => String(r.cells[column.id] ?? '').trim())
    const mine = rows.every((r) => { const v = r.cells[colId]; return Array.isArray(v) ? v.includes(option) : v === option })
    return mine ? [{ column, written: rows.length > 0 }] : []
  })
}
/** 给一个选项加上填空。已经开着的、选项不在了的,原样返回。
 *  有同名又能还给它的旧列就接着用,那一列的位置和显隐不动;没有就新建:排在题目那一列右边,有自己列序的视图里也排在它右边。
 *  问卷里不多出一道题。column.id 要在外面取好,存盘冲突重放时用同一个编号,才不会建出两列;这个编号已经有别的列在用就不动。 */
export function addFill(d: DbFile, viewId: string, colId: string, option: string, column: { id: string; name: string }): DbFile {
  const col = d.columns.find((c) => c.id === colId), view = viewsOf(d).find((v) => v.id === viewId)
  if (!col || !view || !isChoice(col.type) || !col.options?.includes(option) || fillsOf(d.columns, view, col).some((f) => f.option === option)) return d
  const same = idleFills(d, colId, option).filter((x) => x.column.name === column.name), old = (same.find((x) => x.written) ?? same[0])?.column
  if (!old && d.columns.some((c) => c.id === column.id)) return d
  const id = old?.id ?? column.id
  const columns = old ? d.columns : d.columns.flatMap((c) => (c.id === colId ? [c, { id, name: column.name, type: 'text' }] : [c]))
  const next = keepNewColumnsOut(d, { ...d, columns })
  return { ...next, views: viewsOf(next).map((v) => {
    const at = v.order?.includes(id) ? -1 : v.order?.indexOf(colId) ?? -1
    const o = at < 0 ? v : { ...v, order: [...v.order!.slice(0, at + 1), id, ...v.order!.slice(at + 1)] }
    return v.id !== viewId ? o : { ...o, form: { ...o.form, fills: { ...o.form?.fills, [colId]: { ...own(o.form?.fills, colId), [option]: { col: id } } } } }
  }) }
}

// ── 公开的问卷 ───────────────────────────────────────────────────────────────

export interface FormQuestion {
  id: string
  label: string
  type: QuestionType
  required?: true
  desc?: string
  options?: string[]
  layout?: 'tiles' | 'menu'
  value?: CellValue
  /** 选中后要填空的选项;答案按 id 单独交。 */
  fill?: FormFill[]
  when?: FormWhen
}
export interface FormFill { option: string; id: string; required: boolean }
export interface FormWhen { id: string; in: string[] }
export interface PublicForm { title: string; intro?: string; submitText?: string; questions: FormQuestion[]; rev: string }

const layoutOf = (view: DbView, col: DbColumn, options: string[]): 'tiles' | 'menu' => view.form?.layout?.[col.id] ?? (options.length <= TILE_MAX ? 'tiles' : 'menu')

/** 一道题。值不合规矩的缺省值不带。给了 columns 才带填空和出现条件。 */
export function questionOf(view: DbView, col: DbColumn, columns?: DbColumn[]): FormQuestion | null {
  const type = questionType(col.type)
  if (!type) return null
  const f = view.form ?? {}
  const q: FormQuestion = { id: col.id, label: formLabel(view, col), type }
  if (f.required?.includes(col.id)) q.required = true
  if (f.desc?.[col.id]) q.desc = f.desc[col.id]
  if (type === 'select' || type === 'multiselect') { q.options = [...new Set(col.options ?? [])]; q.layout = layoutOf(view, col, q.options) }
  const value = f.defaults && Object.hasOwn(f.defaults, col.id) ? checkAnswer(q, f.defaults[col.id]) : null
  if (value && 'value' in value && value.value !== undefined) q.value = value.value
  const fill = columns ? fillsOf(columns, view, col) : [], when = columns && whenOf(columns, view, col.id)
  if (fill.length) q.fill = fill
  if (when) q.when = when
  return q
}

/** 发给填写人的那一份:只有放进问卷、又能对外的列。 */
export function publicForm(db: DbFile, view: DbView): PublicForm {
  const f = view.form ?? {}
  const columns = formColumns(db)
  const questions = cleanJson(formFields(columns, view).flatMap((c) => questionOf(view, c, columns) ?? []))
  return cleanJson({
    title: f.title?.trim() || view.name,
    ...(f.intro?.trim() ? { intro: f.intro.trim() } : {}),
    ...(f.submitText?.trim() ? { submitText: f.submitText.trim() } : {}),
    questions,
    // 没有填空和条件时不往指纹里加东西:只多了空位置也会让正开着的填写页白白重新取题
    rev: fingerprint(JSON.stringify(questions.map((q) => [q.id, q.type, !!q.required, q.options ?? null, ...(q.fill || q.when ? [q.fill ?? null, q.when ?? null] : [])]))),
  })
}
export function fingerprint(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `${text.length.toString(36)}-${(h >>> 0).toString(36)}`
}

// ── 答案校验 ─────────────────────────────────────────────────────────────────

export type AnswerProblem = 'required' | 'type' | 'long' | 'option'
const EMPTY = { value: undefined }

/** 一个答案 → 可以落进格子的值。没填回 { value: undefined }。 */
export function checkAnswer(q: Pick<FormQuestion, 'type' | 'options'>, raw: unknown): { value: CellValue | undefined } | { problem: AnswerProblem } {
  if (raw === undefined || raw === null || raw === '' || raw === false) return EMPTY
  switch (q.type) {
    case 'text': {
      if (typeof raw !== 'string') return { problem: 'type' }
      const s = cleanText(raw).trim()
      return !s ? EMPTY : s.length > FORM_LIMITS.text ? { problem: 'long' } : { value: s }
    }
    case 'number': return typeof raw === 'number' && Number.isFinite(raw) ? { value: raw } : { problem: 'type' }
    case 'checkbox': return raw === true ? { value: true } : { problem: 'type' }
    case 'date': return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && parseCalDate(raw) && !Number.isNaN(Date.parse(raw)) && new Date(raw).toISOString().startsWith(raw) ? { value: raw } : { problem: 'type' }
    case 'select': return typeof raw === 'string' && q.options?.includes(raw) ? { value: raw } : { problem: 'option' }
    case 'multiselect': {
      if (!Array.isArray(raw)) return { problem: 'type' }
      const picked = [...new Set(raw)]
      if (!picked.every((x): x is string => typeof x === 'string' && !!q.options?.includes(x))) return { problem: 'option' }
      return picked.length ? { value: picked } : EMPTY
    }
    case 'url': {
      if (typeof raw !== 'string') return { problem: 'type' }
      const s = cleanText(raw).trim()
      if (!s) return EMPTY
      if (s.length > FORM_LIMITS.url) return { problem: 'long' }
      const full = /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(\/|$)/.test(s) ? s : `https://${s}`
      try { const u = new URL(full); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? { value: full } : { problem: 'type' } } catch { return { problem: 'type' } }
    }
  }
}

export type AnswerCheck = { ok: true; cells: Record<string, CellValue> } | { ok: false; problems: Record<string, AnswerProblem> }
/** 只看 questions 里的题;别的键一律丢掉,不报错。没出现的题不收也不拦,没选中的选项后面填的字不收。 */
export function checkAnswers(questions: FormQuestion[], answers: Record<string, unknown>, enforceRequired = true): AnswerCheck {
  const cells: Record<string, CellValue> = {}, problems: Record<string, AnswerProblem> = {}
  const shown = shownIds(questions, answers)
  const take = (q: Pick<FormQuestion, 'id' | 'type' | 'options' | 'required'>): void => {
    const r = checkAnswer(q, own(answers, q.id))
    if ('problem' in r) problems[q.id] = r.problem
    else if (r.value !== undefined) cells[q.id] = r.value
    else if (q.required && enforceRequired) problems[q.id] = 'required'
  }
  for (const q of questions) {
    if (!shown.has(q.id)) continue
    take(q)
    const v = own(cells, q.id), picked = Array.isArray(v) ? v : [v]
    for (const f of q.fill ?? []) if (picked.includes(f.option)) take({ id: f.id, type: 'text', ...(f.required ? { required: true } : {}) })
  }
  return Object.keys(problems).length ? { ok: false, problems } : { ok: true, cells }
}

// ── 并入表里 ─────────────────────────────────────────────────────────────────

/** 服务端交来的一份答案。 */
export interface FormResponse { id: string; token: string; viewId: string; seq: number; cells: Record<string, CellValue>; submittedAt: string; submitter?: string }
export interface FormColumnNames { time: string; submitter: string }
/** 两台设备可能同时补这两列,编号固定才会合成一列。 */
const TIME_COL = 'form_time', SUBMITTER_COL = 'form_user'
/** 装着填写人名字的列。任何公开的内容里都不带。 */
export const submitterCols = (db: DbFile): Set<string> => new Set([SUBMITTER_COL, ...viewsOf(db).flatMap((v) => v.form?.submitterCol ?? [])])

/** 补「提交时间」「提交人」两列。表里已有创建时间列就用它。新列在各个问卷和 hideIn 里的视图中都藏起来:
 *  那些视图是公开的,提交人的名字不能跟着出现。 */
export function ensureFormColumns(d: DbFile, viewId: string, names: FormColumnNames, opts: { submitter?: boolean; hideIn?: string[] } = {}): DbFile {
  const columns = [...d.columns], added: string[] = []
  const add = (id: string, name: string, type: string): void => { if (!columns.some((c) => c.id === id)) { columns.push({ id, name, type } as DbColumn); added.push(id) } }
  if (!columns.some((c) => c.type === 'created')) add(TIME_COL, names.time, 'created')
  const form = viewsOf(d).find((v) => v.id === viewId)?.form
  const needUser = !!opts.submitter && !columns.some((c) => c.id === form?.submitterCol)
  if (needUser) add(SUBMITTER_COL, names.submitter, 'text')
  if (!added.length && !needUser) return d
  const views = viewsOf(d).map((v) => {
    const hide = added.filter((id) => (v.type === 'form' || opts.hideIn?.includes(v.id)) && !v.hidden?.includes(id))
    const next = hide.length ? { ...v, hidden: [...(v.hidden ?? []), ...hide] } : v
    return needUser && v.id === viewId ? { ...next, form: { ...next.form, submitterCol: SUBMITTER_COL } } : next
  })
  return { ...d, columns, views }
}

/** 交给一台设备的一批答案。fileId = 交的时候这个路径上的那份文件。
 *  resets:表里记的进度比发出去的序号还大(表谁都能改),照着跳会把后面的答案全丢掉;链接 → 看到的坏值和该退回的数。 */
export interface FormClaim { fileId: string; responses: FormResponse[]; hideIn: string[]; resets: Record<string, { from: number; to: number }> }

/** 把并入的结果写回原文。只动新行、新列、进度和视图里为它们改的两处,别的照原样:
 *  整份重写会丢掉这个版本不认识的字段,而并入是后台做的,没人看着。 */
export function intakeText(text: string, before: DbFile, after: DbFile): string {
  const raw = JSON.parse(text) as Record<string, unknown> & { rows: unknown[]; columns: unknown[]; views?: Array<Record<string, any>> }
  const rowIds = new Set(before.rows.map((r) => r.id)), colIds = new Set(before.columns.map((c) => c.id))
  raw.rows = [...raw.rows, ...after.rows.filter((r) => !rowIds.has(r.id))]
  raw.columns = [...raw.columns, ...after.columns.filter((c) => !colIds.has(c.id))]
  if (after.views !== before.views) {
    // 按位置对:编号重复的两个视图各改各的。hidden 只追加,原来藏着的不会露出来
    const was = viewsOf(before), now = viewsOf(after)
    raw.views = raw.views?.length ? raw.views.map((v, i) => {
      const a = was[i], b = now[i]
      if (!a || !b || a === b) return v
      const hide = (b.hidden ?? []).filter((id) => !a.hidden?.includes(id))
      return { ...v, ...(hide.length ? { hidden: [...(v.hidden ?? []), ...hide] } : {}), ...(b.form?.submitterCol !== a.form?.submitterCol ? { form: { ...v.form, submitterCol: b.form?.submitterCol } } : {}) }
    }) : after.views
  }
  raw.intake = after.intake
  return `${JSON.stringify(raw, null, 2)}\n`
}

/** 建行时只有客户端才算得出值的列:自动编号,和插件注册的列(可能有自己的初值)。有这种列的表,答案留给客户端来并。 */
const SERVER_KNOWN = new Set([...Object.keys(QUESTION), 'page', 'rowlink', 'relation', 'person', 'file', 'formula', 'lookup', 'created', 'updated'])
export const needsClientIntake = (d: DbFile): boolean => !!d.source || d.columns.some((c) => !SERVER_KNOWN.has(c.type))

export const responseRowId = (id: string): string => `fr_${id}`
/** 交的时候选项还叫旧名字:换成现在的。旧名字又被重新加成了选项,就照原样。 */
export const nowNamed = (c: DbColumn, v: CellValue): CellValue => {
  const one = (s: string): string => (c.options?.includes(s) ? s : own(c.optionWas, s) ?? s)
  return !isChoice(c.type) || !c.optionWas ? v : Array.isArray(v) ? !v.every((x) => typeof x === 'string') ? v : [...new Set(v.map(one))] : typeof v === 'string' ? one(v) : v
}

/** 把一批答案并进表。纯函数,重放多次结果一样:
 *  已经并到第几份记在 intake 里,和新行一起写盘;小于等于它的跳过,用户删掉的行不会再冒出来;行编号由答案编号定。
 *  stamp = 建行时程序写的格子(自动编号等),按当时的表算。 */
export function mergeResponses(d: DbFile, items: FormResponse[], names: FormColumnNames, opts: { hideIn?: string[]; resets?: FormClaim['resets']; stamp?: (d: DbFile) => Record<string, CellValue>; /** 时刻 → 写进「提交时间」的字;缺 = 本机时区。 */ at?: (d: Date) => string } = {}): DbFile {
  let next = d
  const intake = { ...(d.intake ?? {}) }
  // 只认服务端看见的那个坏值:别的设备可能刚并过更新的答案,进度比手里这批大是正常的
  for (const [token, r] of Object.entries(opts.resets ?? {})) if (intake[token] === r.from) intake[token] = r.to
  for (const it of [...items].sort((a, b) => a.seq - b.seq)) {
    if (it.seq <= (intake[it.token] ?? 0)) continue
    intake[it.token] = it.seq
    const id = responseRowId(it.id)
    if (next.rows.some((r) => r.id === id)) continue
    next = ensureFormColumns(next, it.viewId, names, { submitter: !!it.submitter, hideIn: opts.hideIn })
    const cells: Record<string, CellValue> = {}
    for (const c of next.columns) if (isFillable(c.type) && Object.hasOwn(it.cells, c.id) && it.cells[c.id] != null) cells[c.id] = nowNamed(c, it.cells[c.id])
    Object.assign(cells, opts.stamp?.(next))
    for (const c of next.columns) if (c.type === 'created') cells[c.id] = (opts.at ?? localMinuteStamp)(new Date(it.submittedAt))
    const user = it.submitter ? viewsOf(next).find((v) => v.id === it.viewId)?.form?.submitterCol ?? SUBMITTER_COL : null
    if (user && next.columns.some((c) => c.id === user)) cells[user] = it.submitter!
    next = { ...next, rows: [...next.rows, { id, cells } satisfies DbRow] }
  }
  const same = Object.keys(intake).every((k) => intake[k] === d.intake?.[k])
  return same && next === d ? d : { ...next, intake }
}
