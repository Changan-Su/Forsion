/** 填写人事后看、改自己交的那份问卷答案。纯逻辑,不碰存储;服务端用的是同步过去的拷贝。 */
import { checkAnswer, questionType, responseRowId, submitterCols } from './formView'
import type { CellValue, DbColumn, DbFile } from './schema'

/** 交的时候选项还叫旧名字:换成现在的。旧名字又被重新加成了选项,就照原样。
 *  口径和 formView.ts 并表时的 nowNamed 一样(那边没有导出),同目录的单测拿两边的结果对着比。 */
export function optionNow<T extends CellValue | undefined>(c: Pick<DbColumn, 'type' | 'options' | 'optionWas'>, v: T): T | CellValue {
  const { optionWas: was } = c
  if (!was || (c.type !== 'select' && c.type !== 'multiselect')) return v
  const one = (s: string): string => (c.options?.includes(s) || !Object.hasOwn(was, s) ? s : was[s])
  return Array.isArray(v) ? [...new Set(v.map(one))] : typeof v === 'string' ? one(v) : v
}

/** 一份改过的答案。was = 上次由这份答案写进表里的内容,now = 现在的内容。 */
export interface AnswerEdit { id: string; was: Record<string, CellValue>; now: Record<string, CellValue> }
/** 改完的结果。cells = 到现在为止由这份答案写进表里的内容,下次改的时候当 was;kept = 主人改过、没有动的格数。 */
export interface AnswerEdited { id: string; cells: Record<string, CellValue>; kept: number }

const isEmpty = (v: CellValue | undefined): boolean => v == null || v === '' || v === false || (Array.isArray(v) && !v.length)
const same = (a: CellValue | undefined, b: CellValue | undefined): boolean => (isEmpty(a) ? isEmpty(b) : JSON.stringify(a) === JSON.stringify(b))
const at = (cells: Record<string, CellValue>, id: string): CellValue | undefined => (Object.hasOwn(cells, id) ? cells[id] : undefined)
/** 这个值现在的列放得下。anyOption = 不管选项还在不在,只看是不是这种列的值。 */
const fits = (c: DbColumn, v: CellValue | undefined, anyOption = false): boolean => {
  const type = questionType(c.type)
  return !!type && !('problem' in checkAnswer({ type, options: anyOption ? [v].flat().filter((x): x is string => typeof x === 'string') : c.options }, v))
}

/** 把填写人改过的答案写回他那一行。只写他这次改了、并且表里现在的值还等于上次由这份答案写进去的值的格子;改成空的就清空。
 *  不写的:主人改过的(计入 kept),列没了,列换过类型、旧值或新值放不下的,选项已经删掉的,「提交人」那一列。
 *  表里没有这一行(主人删了)就不加回来,结果里也没有这一份。stamp = 行真的变了才写的格子(修改时间)。 */
export function applyAnswerEdits(d: DbFile, edits: AnswerEdit[], opts: { stamp?: (d: DbFile) => Record<string, CellValue> } = {}): { db: DbFile; done: AnswerEdited[] } {
  const done: AnswerEdited[] = [], secret = submitterCols(d), rows = [...d.rows]
  let touched = false
  for (const e of edits) {
    const i = rows.findIndex((r) => r.id === responseRowId(e.id))
    if (i < 0) continue
    const cells = { ...rows[i].cells }, wrote = { ...e.was }
    let kept = 0, changed = false
    for (const c of d.columns) {
      const raw = at(e.was, c.id), was = optionNow(c, raw), now = optionNow(c, at(e.now, c.id)), here = at(cells, c.id)
      if (secret.has(c.id) || same(was, now) || !fits(c, was, true) || !fits(c, now)) continue
      if (!same(here, was) && !same(here, raw)) { if (!same(here, now)) kept++; continue }
      changed = true
      if (now === undefined || isEmpty(now)) { delete cells[c.id]; delete wrote[c.id] } else cells[c.id] = wrote[c.id] = now
    }
    if (changed) { rows[i] = { ...rows[i], cells: { ...cells, ...opts.stamp?.(d) } }; touched = true }
    done.push({ id: e.id, cells: wrote, kept })
  }
  return { db: touched ? { ...d, rows } : d, done }
}

/** 把 applyAnswerEdits 改的格子写回原文。只动变了的那几格,别的照原样:整份重写会丢掉这个版本不认识的字段。 */
export function editText(text: string, before: DbFile, after: DbFile): string {
  if (after === before) return text
  const raw = JSON.parse(text) as { rows: Array<{ id: string; cells?: Record<string, CellValue> }> }
  const was = new Map(before.rows.map((r) => [r.id, r])), done = new Set<string>()
  for (const r of after.rows) {
    const b = was.get(r.id), row = b && b !== r && !done.has(r.id) ? raw.rows.find((x) => x.id === r.id) : undefined
    if (!b || !row) continue
    done.add(r.id)
    row.cells = { ...row.cells }
    for (const id of new Set([...Object.keys(b.cells), ...Object.keys(r.cells)])) {
      if (!Object.hasOwn(r.cells, id)) delete row.cells[id]
      else if (r.cells[id] !== b.cells[id]) row.cells[id] = r.cells[id]
    }
  }
  return `${JSON.stringify(raw, null, 2)}\n`
}
