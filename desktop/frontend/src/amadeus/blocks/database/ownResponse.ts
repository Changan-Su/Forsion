/**
 * 填写人看、改自己交的那份问卷答案:公开填写页(web/src/shareFormPage.tsx)用的纯逻辑。
 * ⚠️ 和 FormControl 一样,只能依赖 i18n 和 shared。
 */
import { checkAnswers, type AnswerProblem, type FormQuestion } from '@amadeus-shared/db/formView'
import type { CellValue } from '@amadeus-shared/db/schema'
import { answerOf, answersOf, openFills } from './FormControl'

/** 服务端给的一份。cells 按现在的题目和选项名给;选项已经删掉的照给他当时选的。rev = 内容第几版;until = 看得到哪天。 */
export interface OwnResponse { id: string; submittedAt: string; until: string; rev: number; editable: boolean; cells: Record<string, CellValue> }
/** 正在写的一份。null = 主动清空过。 */
export type Raw = Record<string, CellValue | null | undefined>
/** 比打开时改了什么:题目(含补充那一格)的编号 → 新值,null = 清空。 */
export type Changes = Record<string, CellValue | null>

export const newDraftKey = (token: string): string => `forsion.form.draft:${token}`
export const editDraftKey = (token: string, id: string): string => `forsion.form.edit:${token}:${id}`

const blank = (v: unknown): boolean => v == null || v === '' || v === false || (Array.isArray(v) && !v.length)
const picksOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])
const isChoice = (q: FormQuestion): boolean => q.type === 'select' || q.type === 'multiselect'
/** 每一格的编号和题型,补充的格子算文字。 */
const slots = (questions: FormQuestion[]): Map<string, Pick<FormQuestion, 'type'>> => {
  const out = new Map<string, Pick<FormQuestion, 'type'>>()
  for (const q of questions) { out.set(q.id, q); for (const f of q.fill ?? []) out.set(f.id, { type: 'text' }) }
  return out
}

/** 只读时的一道题:选项只留他选的,已经删掉的也在;没选中的选项后面写过的字不带。 */
function answered(q: FormQuestion, cells: Raw): { q: FormQuestion; empty: boolean } {
  const picks = picksOf(cells[q.id]), base: FormQuestion = { id: q.id, label: q.label, type: q.type }
  const fill = (q.fill ?? []).filter((f) => picks.includes(f.option))
  return { q: isChoice(q) ? { ...base, options: picks, layout: 'tiles', ...(fill.length ? { fill } : {}) } : base, empty: blank(cells[q.id]) }
}
/** 一份回答排成题目。没出现的题不在里面;它看的那个选项已经删掉、判断不了出没出现的,答过就算出现过。 */
export function ownQuestions(questions: FormQuestion[], cells: Raw): Array<{ q: FormQuestion; empty: boolean }> {
  const shown = new Set<string>()
  return questions.flatMap((q) => {
    const on = q.when && questions.find((x) => x.id === q.when!.id)
    if (q.when) {
      const picks = on && shown.has(on.id) ? picksOf(cells[on.id]) : []
      if (!picks.some((p) => q.when!.in.includes(p)) && (blank(cells[q.id]) || !picks.some((p) => !on!.options?.includes(p)))) return []
    }
    shown.add(q.id)
    return [answered(q, cells)]
  })
}

/** 修改时的题目:他选过、现在已经删掉的选项接在后面,照样显示为已选。 */
export const editQuestions = (questions: FormQuestion[], cells: Raw): FormQuestion[] => questions.map((q) => {
  const gone = isChoice(q) ? picksOf(cells[q.id]).filter((p) => !q.options?.includes(p)) : []
  return gone.length ? { ...q, options: [...(q.options ?? []), ...gone] } : q
})

const pick = (questions: FormQuestion[], was: Raw, now: Raw, ids: Iterable<string>): Changes => {
  const type = slots(questions), out: Changes = {}
  for (const id of ids) {
    const value = (raw: Raw): CellValue | null => { const v = answerOf(type.get(id)!, raw[id] ?? undefined); return v === undefined || blank(v) ? null : v }
    const a = value(was), b = value(now)
    if (JSON.stringify(a) !== JSON.stringify(b)) out[id] = b
  }
  return out
}
/** 他动过的每一格,收起来的题里写的字也算。草稿存的是它,「取消」问不问也看它。 */
export const touchedOf = (questions: FormQuestion[], was: Raw, now: Raw): Changes => pick(questions, was, now, slots(questions).keys())
/** 要交的修改:只有屏幕上看得见、又和打开时不一样的格子。没改的一格都不带,带了会把服务端存着、这里显示不出来的原值清掉。 */
export const changesOf = (questions: FormQuestion[], was: Raw, now: Raw): Changes => pick(questions, was, now, answersOf(questions, now).asked)

/** 修改要拦下的问题:只看改过的格子和这次新出现的格子。current = 问卷现在的题目,已经删掉的选项留在改过的题里也算问题。 */
export function editProblems(current: FormQuestion[], was: Raw, now: Raw): Record<string, AnswerProblem> {
  const before = new Set(answersOf(current, was).asked), changes = changesOf(current, was, now)
  const r = checkAnswers(current, answersOf(current, now).answers)
  return r.ok ? {} : Object.fromEntries(Object.entries(r.problems).filter(([id]) => Object.hasOwn(changes, id) || !before.has(id)))
}

/** 没存上的内容,一题一条,给他复制。所在的选项没选中的补充也单独列出来。 */
export function leftover(questions: FormQuestion[], was: Raw, changes: Changes): Array<{ q: FormQuestion; empty: boolean }> {
  const now = { ...was, ...changes }, has = (id: string): boolean => Object.hasOwn(changes, id)
  return questions.flatMap((q) => {
    const open = openFills(q, now[q.id])
    const loose = (q.fill ?? []).filter((f) => !open.includes(f) && has(f.id) && !blank(changes[f.id]))
    return [
      ...(has(q.id) || open.some((f) => has(f.id)) ? [answered(q, now)] : []),
      ...loose.map((f) => ({ q: { id: f.id, label: `${q.label} · ${f.option}`, type: 'text' as const }, empty: false })),
    ]
  })
}

/** 保存修改没成的几种情况。changed = 问卷的题目改过了,stale = 这份回答在别处改过了,gone = 看不到这一份了。 */
export type SaveProblem = 'invalid' | 'changed' | 'stale' | 'locked' | 'closed' | 'expired' | 'gone' | 'login' | 'busy' | 'large' | 'offline'
const BY_CODE: Record<string, SaveProblem> = { INVALID: 'invalid', FORM_CHANGED: 'changed', STALE: 'stale', LOCKED: 'locked', CLOSED: 'closed', EXPIRED: 'expired', LOGIN_REQUIRED: 'login' }
const BY_STATUS: Record<number, SaveProblem> = { 401: 'login', 404: 'gone', 410: 'expired', 413: 'large', 429: 'busy' }
export const saveProblem = (status: number, code?: string): SaveProblem => (code && Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : BY_STATUS[status] ?? 'offline')

/** 同一分钟交的几份,后面的加序号,才分得清。 */
export const distinct = (labels: string[]): string[] => labels.map((l, i) => { const n = labels.slice(0, i).filter((x) => x === l).length; return n ? `${l} (${n + 1})` : l })
