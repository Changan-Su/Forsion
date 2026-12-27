/** 填写人事后看、改自己交的那份问卷答案。纯逻辑,不碰存储;服务端用的是同步过去的拷贝。 */
import { checkAnswer, isFillable, nowNamed, questionType, responseRowId, shownIds, submitterCols, type AnswerCheck, type AnswerProblem, type FormQuestion } from './formView'
import type { CellValue, DbColumn, DbFile } from './schema'

const isEmpty = (v: CellValue | undefined): boolean => v == null || v === '' || v === false || (Array.isArray(v) && !v.length)
/** 多选只看选了哪些,先后不算。 */
const plain = (v: CellValue | undefined): string => JSON.stringify(Array.isArray(v) ? v.map((x) => JSON.stringify(x)).sort() : v)
export const same = (a: CellValue | undefined, b: CellValue | undefined): boolean => (isEmpty(a) ? isEmpty(b) : plain(a) === plain(b))
const at = <T>(cells: Record<string, T>, id: string): T | undefined => (Object.hasOwn(cells, id) ? cells[id] : undefined)
/** 选项换成现在的名字。 */
const named = <T>(c: DbColumn | undefined, v: T | undefined): T | undefined => (c && v !== undefined ? nowNamed(c, v as CellValue) as T : v)

/** 把填写人这次改的几题套到他存着的那份上。changes 只带改过的题(补充那一格也算一题),null = 清空。回套完的整份。
 *  没改的题原值照留,哪怕现在的题型放不下、选项删了、题不在问卷里了。
 *  出现条件:改之前看得见、改完看不见的才清掉;改之前就看不见(主人后来加的条件)的照留。
 *  这次新出现的题,原值放不下、他也没填新的,当没填:那个原值填写页上看不到。选项删掉的原值看得到,仍然要他重新选。
 *  校验只管这次改过的题和这次新出现的题,必填也只拦这两类。 */
export function editAnswers(columns: DbColumn[], questions: FormQuestion[], stored: Record<string, CellValue>, changes: Record<string, unknown>): AnswerCheck {
  const col = new Map(columns.map((c) => [c.id, c])), touched = (id: string): boolean => Object.hasOwn(changes, id)
  const old = (id: string): CellValue | undefined => named(col.get(id), at(stored, id))
  const now = (id: string): unknown => (touched(id) ? named(col.get(id), changes[id]) : old(id))
  const before = Object.fromEntries(questions.map((q) => [q.id, old(q.id)])), after = Object.fromEntries(questions.map((q) => [q.id, now(q.id)]))
  const saw = shownIds(questions, before), sees = shownIds(questions, after)
  const cells = { ...stored }, problems: Record<string, AnswerProblem> = {}
  const take = (q: Pick<FormQuestion, 'id' | 'type' | 'options'> & { required?: boolean }, was: boolean, is: boolean): void => {
    if (!is) { if (was) delete cells[q.id]; return }
    if (was && !touched(q.id)) return
    const got = checkAnswer(q, now(q.id))
    const r = 'problem' in got && got.problem !== 'option' && !touched(q.id) ? { value: undefined } : got
    if ('problem' in r) { problems[q.id] = r.problem; return }
    if (r.value === undefined) { delete cells[q.id]; if (q.required) problems[q.id] = 'required' }
    else if (!same(r.value, old(q.id))) cells[q.id] = r.value
  }
  for (const q of questions) {
    take(q, saw.has(q.id), sees.has(q.id))
    const picked = (shown: Set<string>, answers: Record<string, unknown>, option: string): boolean => shown.has(q.id) && [answers[q.id]].flat().includes(option)
    for (const id of new Set((q.fill ?? []).map((f) => f.id))) {
      const list = q.fill!.filter((f) => f.id === id), on = list.filter((f) => picked(sees, after, f.option))
      take({ id, type: 'text', required: on.some((f) => f.required) }, list.some((f) => picked(saw, before, f.option)), on.length > 0)
    }
  }
  return Object.keys(problems).length ? { ok: false, problems } : { ok: true, cells }
}

/** 一份改过的答案。was = 上次由这份答案写进表里的内容,now = 现在的内容。 */
export interface AnswerEdit { id: string; was: Record<string, CellValue>; now: Record<string, CellValue> }
/** 改完的结果。cells = 到现在为止由这份答案写进表里的内容,下次改的时候当 was;kept = 他改了、表里却没有跟着改的格数。 */
export interface AnswerEdited { id: string; cells: Record<string, CellValue>; kept: number }

/** 刚并进表的一份,实际写进那一行的是什么:选项换过名的是新名字,没地方放的列不在里面。表里没有这一行回 null。 */
export function writtenCells(d: DbFile, id: string, cells: Record<string, CellValue>): Record<string, CellValue> | null {
  const row = d.rows.find((r) => r.id === responseRowId(id)), secret = submitterCols(d)
  return row ? Object.fromEntries(d.columns.filter((c) => isFillable(c.type) && !secret.has(c.id) && Object.hasOwn(cells, c.id) && Object.hasOwn(row.cells, c.id)).map((c) => [c.id, row.cells[c.id]])) : null
}

/** 这个值现在的列放得下。anyOption = 不管选项还在不在,只看是不是这种列的值。 */
const fits = (c: DbColumn, v: CellValue | undefined, anyOption = false): boolean => {
  const type = questionType(c.type)
  return !!type && !('problem' in checkAnswer({ type, options: anyOption ? [v].flat().filter((x): x is string => typeof x === 'string') : c.options }, v))
}

/** 把填写人改过的答案写回他那一行。只写他这次改了、并且表里现在的值还等于上次由这份答案写进去的值的格子;改成空的就清空。
 *  比的是按现在的选项名换算过的旧值:选项改过名不算主人改过,主人自己把格子写回旧名字算。
 *  不写的:主人改过的,列换过类型、旧值或新值放不下的,选项已经删掉的。这三种计入 kept:不会再试,要告诉主人。列没了的和「提交人」那一列不写也不计。
 *  表里没有这一行(主人删了)不加回来;同一个行编号出现两次,分不清是哪一行。这两种整份不动,结果里没有这一份。stamp = 行真的变了才写的格子(修改时间)。 */
export function applyAnswerEdits(d: DbFile, edits: AnswerEdit[], opts: { stamp?: (d: DbFile) => Record<string, CellValue> } = {}): { db: DbFile; done: AnswerEdited[] } {
  const done: AnswerEdited[] = [], secret = submitterCols(d), rows = [...d.rows]
  const where = new Map<string, number>()
  rows.forEach((r, i) => where.set(r.id, where.has(r.id) ? -1 : i))
  let touched = false
  for (const e of edits) {
    const i = where.get(responseRowId(e.id)) ?? -1
    if (i < 0) continue
    const cells = { ...rows[i].cells }, wrote = { ...e.was }
    let kept = 0, changed = false
    for (const c of d.columns) {
      const was = named(c, at(e.was, c.id)), now = named(c, at(e.now, c.id)), here = at(cells, c.id)
      if (secret.has(c.id) || same(was, now)) continue
      if (!fits(c, was, true) || !fits(c, now) || !same(here, was)) { if (!same(here, now)) kept++; continue }
      changed = true
      if (now === undefined || isEmpty(now)) { delete cells[c.id]; delete wrote[c.id] } else cells[c.id] = wrote[c.id] = now
    }
    if (changed) { rows[i] = { ...rows[i], cells: { ...cells, ...opts.stamp?.(d) } }; touched = true }
    done.push({ id: e.id, cells: wrote, kept })
  }
  return { db: touched ? { ...d, rows } : d, done }
}

/** 把 applyAnswerEdits 改的格子写回原文。before、after 的行一一对应。只动变了的那几格,别的照原样:整份重写会丢掉这个版本不认识的字段。 */
export function editText(text: string, before: DbFile, after: DbFile): string {
  if (after === before) return text
  const raw = JSON.parse(text) as { rows: Array<{ id: string; cells?: Record<string, CellValue> }> }
  const rows = new Map<string, (typeof raw.rows)[number] | null>()
  for (const r of raw.rows) rows.set(r.id, rows.has(r.id) ? null : r)
  for (let i = 0; i < after.rows.length; i++) {
    const r = after.rows[i], b = before.rows[i], row = r !== b && r.id === b?.id ? rows.get(r.id) : undefined
    if (!row) continue
    row.cells = { ...row.cells }
    for (const id of new Set([...Object.keys(b.cells), ...Object.keys(r.cells)])) {
      if (!Object.hasOwn(r.cells, id)) delete row.cells[id]
      else if (r.cells[id] !== b.cells[id]) row.cells[id] = r.cells[id]
    }
  }
  return `${JSON.stringify(raw, null, 2)}\n`
}
