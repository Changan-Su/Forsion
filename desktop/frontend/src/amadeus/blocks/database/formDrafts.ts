/**
 * 公开填写页没交上去的内容:存哪、谁写的、题目或回答变了以后怎么接着用。
 * ⚠️ 和 ownResponse 一样,只能依赖 i18n、shared 和 FormControl。
 */
import type { FormQuestion } from '@amadeus-shared/db/formView'
import type { CellValue } from '@amadeus-shared/db/schema'
import { answersOf } from './FormControl'
import { blank, eq, slots, type Raw } from './ownResponse'

/** 问卷里放不下的一段:题名(认不出是哪题时空着)和他写的字。 */
export interface LeftText { label: string; text: string }
/** answers 里的 null = 主动清空过,缺省值不再填回来。收起来的题、没选中的选项,写过的字也留着,提交时才挑。 */
export interface Draft {
  key: string
  answers: Raw
  /** 他动过的格子和当时的题名。没有这个键 = 旧版页面存的。 */
  labels?: Record<string, string>
  /** 动过、但因为他自己改了前面的选项而收起来的。 */
  hid?: string[]
  /** 题目没了、换了类型、选项删了,放不回问卷的。他点「不用留了」才清。 */
  left?: LeftText[]
  /** 改的时候:照第几版改的,动过的格子那时是什么。 */
  rev?: number
  was?: Raw
}

/** 要登录的问卷按账号分开存:同一个浏览器换个人登录,看不到上一个人写的。who 缺 = 不要求登录。 */
export const newDraftKey = (token: string, who?: string): string => `forsion.form.draft:${token}${who ? `:${who}` : ''}`
export const editDraftKey = (token: string, who: string, id: string): string => `forsion.form.edit:${token}:${who}:${id}`

/** 几个标签页共用一处存储。这里记着这一页最后读到或写下的是哪一份:存着的不是它,就是别的标签页写的,不能删。 */
export function draftStore(storage: () => Storage = () => localStorage) {
  const seen = new Map<string, string | null>()
  /** 浏览器不让存的留在页面里。 */
  const memory = new Map<string, Draft>()
  const disk = (key: string): string | null => { try { return storage().getItem(key) } catch { return null } }
  const mine = (key: string): boolean => disk(key) === (seen.get(key) ?? null)
  return {
    mine,
    read(key: string): Draft | null {
      const kept = memory.get(key)
      if (kept) return kept
      const raw = disk(key)
      seen.set(key, raw)
      try {
        const d = JSON.parse(raw ?? 'null') as Draft | null
        return d && typeof d.key === 'string' && d.answers && typeof d.answers === 'object' ? d : null
      } catch { return null }
    },
    write(key: string, d: Draft): void {
      const raw = JSON.stringify(d)
      try { storage().setItem(key, raw); seen.set(key, raw); memory.delete(key) } catch { memory.set(key, d) }
    },
    drop(key: string): void {
      memory.delete(key)
      if (!mine(key)) return
      try { storage().removeItem(key); seen.delete(key) } catch { /* 删不掉就留着 */ }
    },
  }
}

/** 草稿里的值还适不适合这道题。回 undefined = 放不下。 */
function fitting(q: Pick<FormQuestion, 'type' | 'options'>, v: CellValue): CellValue | undefined {
  switch (q.type) {
    case 'checkbox': return typeof v === 'boolean' ? v : undefined
    case 'number': return typeof v === 'number' || typeof v === 'string' ? v : undefined
    case 'select': return typeof v === 'string' && q.options?.includes(v) ? v : undefined
    case 'multiselect': { const list = Array.isArray(v) ? (v as string[]).filter((x) => q.options?.includes(x)) : []; return list.length ? list : undefined }
    default: return typeof v === 'string' ? v : undefined
  }
}
const textOf = (v: CellValue): string => (Array.isArray(v) ? v.map(String).join('\n') : v === true ? '✓' : String(v))

/** 每一格的题名,补充的格子带上它跟着的选项。 */
export const labelsOf = (questions: FormQuestion[]): Record<string, string> =>
  Object.fromEntries(questions.flatMap((q) => [[q.id, q.label], ...(q.fill ?? []).map((f) => [f.id, `${q.label} · ${f.option}`])]))
/** 动过、现在收着的格子。 */
export function hiddenOf(questions: FormQuestion[], answers: Raw, touched: string[]): string[] {
  const asked = new Set(answersOf(questions, answers).asked)
  return touched.filter((id) => !asked.has(id))
}

/** 把草稿套到现在的题目上。
 *  answers = 还能接着用的;left = 放不下的,连同以前留下的;clash = 他改过的格子在别处也改成了别的,要他确认过才能覆盖。
 *  base = 没动过的格子显示什么:填新的是缺省值,改的时候是服务端现在的那份,rev 是它的版本。改的时候和 base 一样的不算动过。 */
export function settle(questions: FormQuestion[], base: Raw, draft: Draft, rev?: number): { answers: Raw; left: LeftText[]; clash: boolean } {
  const cells = slots(questions), answers: Raw = {}, left = [...(draft.left ?? [])], names = draft.labels
  const spare = (id: string, v: CellValue | null | undefined): void => { if (!blank(v) && (!names || Object.hasOwn(names, id))) left.push({ label: names?.[id] ?? '', text: textOf(v!) }) }
  for (const [id, v] of Object.entries(draft.answers)) {
    const q = cells.get(id)
    if (v === null || v === undefined) { if (q) answers[id] = null; continue }
    const fit = q && fitting(q, v)
    if (fit === undefined) { if (Array.isArray(v) && !v.length && q) answers[id] = v; else spare(id, v); continue }
    if (Array.isArray(v)) spare(id, (v as string[]).filter((x) => !(fit as string[]).includes(x)))
    answers[id] = fit
  }
  if (rev !== undefined) for (const id of Object.keys(answers)) if (eq(cells.get(id)!, answers[id], base[id])) delete answers[id]
  // 不是他自己收起来的:前面的题在别处改过,或者出现条件变了
  if (names) for (const id of hiddenOf(questions, { ...base, ...answers }, Object.keys(answers))) {
    if (blank(answers[id]) || !Object.hasOwn(names, id) || draft.hid?.includes(id)) continue
    spare(id, answers[id])
    delete answers[id]
  }
  const clash = rev !== undefined && draft.rev !== undefined && draft.rev !== rev && Object.keys(answers).some((id) => !eq(cells.get(id)!, base[id], draft.was?.[id]))
  return { answers, left, clash }
}
