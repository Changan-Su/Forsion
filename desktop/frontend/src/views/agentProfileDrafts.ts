import type { NormalAgentDef } from '../../../../tangu-agent/src/contracts/clientTypes'

/** Agent 资料页没保存的草稿,按「surface:slug」各存一份(只在本渲染进程内存里)。
 *  Agents 页有未保存修改时在名册切到别的 Agent:不拦、不丢,草稿留在这里,切回来原样接着改(底栏照旧是「未保存」)。
 *  资料浮动面板照同一规矩:面板里换人 = 草稿留在面板这份;「在 Agents 中打开」= 把这份交给主窗(下面的 handoff),
 *  主窗那个 Agent 已有自己的草稿时不覆盖(两份都是用户写的,不替用户挑),面板这份随面板关掉。 */
export type StoredProfileDraft = { draft: NormalAgentDef; base: NormalAgentDef; fields: Array<keyof NormalAgentDef> }
export const profileDrafts = new Map<string, StoredProfileDraft>()

const HANDOFF_KEY = 'forsion_agent_profile_draft_handoff'
const HANDOFF_TTL_MS = 30_000
export const DRAFT_HANDOFF_EVENT = 'forsion:agent-draft-handoff'

/** 面板(卫星窗)里点「在 Agents 中打开」前调:同源的窗口共用 localStorage,主窗收到 open-agent 时取走。 */
export function stashDraftHandoff(slug: string): void {
  const entry = profileDrafts.get(`space:${slug}`)
  try {
    if (entry) localStorage.setItem(HANDOFF_KEY, JSON.stringify({ slug, at: Date.now(), entry }))
    else localStorage.removeItem(HANDOFF_KEY)
  } catch { /* 存不下就不带,面板关掉草稿随之没了,同关窗 */ }
}

/** 主窗收到 open-agent 时调:只认同一个 Agent、30 秒内的;主窗这个 Agent 已有草稿时不覆盖。取到了返回 true。 */
export function adoptDraftHandoff(slug: string): boolean {
  let raw: string | null = null
  try { raw = localStorage.getItem(HANDOFF_KEY); if (raw) localStorage.removeItem(HANDOFF_KEY) } catch { return false }
  if (!raw) return false
  try {
    const got = JSON.parse(raw) as { slug?: unknown; at?: unknown; entry?: StoredProfileDraft }
    if (got.slug !== slug || typeof got.at !== 'number' || Date.now() - got.at > HANDOFF_TTL_MS || !got.entry?.draft || !got.entry.base || !Array.isArray(got.entry.fields)) return false
    const key = `space:${slug}`
    if (profileDrafts.has(key)) return false
    profileDrafts.set(key, got.entry)
    window.dispatchEvent(new Event(DRAFT_HANDOFF_EVENT))
    return true
  } catch { return false }
}
