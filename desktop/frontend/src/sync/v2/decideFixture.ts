/**
 * review.decide 的假数据和假通道:harness(?decide=<场景>)与 DecideReview.test 共用一份。
 * 页面 Handbook 改名成 Handbook(archived),110 个文件跟着走(106 认得准 + 4 可能是);另有 3 个文件找不到。
 */
import type { DecideAction, DecideItem, DecideResult, DecideSet, DecideTarget, DecideView, MissingBlock, MovedGroup } from './types'

const OLD = 'Handbook.fd/', NEW = 'Handbook(archived).fd/'
const pad = (n: number): string => String(n).padStart(2, '0')
const named = (dir: string, stem: string, ext: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${dir}/${stem}-${pad(i + 1)}.${ext}`)
const MAYBE = ['index.md', 'meetings/week-08.md', 'meetings/week-11.md', 'refs/reading.md']
const ALL = [...named('images', 'photo', 'png', 48), ...named('meetings', 'week', 'md', 36), ...named('refs', 'note', 'md', 24), 'index.md', 'refs/reading.md']
const item = (rel: string): DecideItem => ({ path: OLD + rel, to: NEW + rel })
export const SURE_ITEMS = ALL.filter((p) => !MAYBE.includes(p)).sort().map(item)
export const MAYBE_ITEMS = MAYBE.map(item)
export const MISSING_ITEMS: DecideItem[] = [{ path: 'Travel/map.png' }, { path: 'Recipes/Bread.md' }, { path: 'Handbook.fd/plan.md', occupied: true }]

export const setOf = (token: string, items: DecideItem[], over: Partial<DecideSet> = {}): DecideSet => ({ count: items.length, aside: 0, token, sample: items.slice(0, 5), ...over })
export const movedGroup = (over: Partial<MovedGroup> = {}): MovedGroup => ({
  id: 'g-1', kind: 'page', from: 'Handbook.md', to: 'Handbook(archived).md',
  sure: setOf('t-sure', SURE_ITEMS), maybe: setOf('t-maybe', MAYBE_ITEMS), follow: { ok: true, scope: 'add', alsoAdds: 0 }, ...over,
})
export const missingBlock = (over: Partial<MissingBlock> = {}, items = MISSING_ITEMS): MissingBlock => ({
  ...setOf('t-missing', items), occupied: items.filter((i) => i.occupied).length, latched: true, ...over,
})
export const view = (over: Partial<DecideView> = {}): DecideView => {
  const v = { moved: [], movedTotal: 0, missing: null, cloudGone: null, newcomers: [], newcomersTotal: 0, results: [], followed: [], ...over }
  return { ...v, movedTotal: over.movedTotal ?? v.moved.length, newcomersTotal: over.newcomersTotal ?? v.newcomers.length }
}
const GONE: DecideItem[] = [{ path: 'Reading/List.md' }, { path: 'Travel/tickets.pdf' }]
const single = (n: number): MovedGroup => movedGroup({
  id: `one-${n}`, kind: 'file', from: `Recipes/Soup-${n}.pdf`, to: `Archive/Soup-${n}.pdf`, maybe: null,
  sure: setOf(`t-one-${n}`, [{ path: `Recipes/Soup-${n}.pdf`, to: `Archive/Soup-${n}.pdf` }]),
})

export const DECIDE_SCENES: Record<string, () => DecideView> = {
  all: () => view({ moved: [movedGroup()], missing: missingBlock() }),
  one: () => view({ moved: [single(1)] }),
  many: () => view({ moved: [1, 2, 3, 4, 5].map(single) }),
  occupied: () => view({ missing: missingBlock({}, [MISSING_ITEMS[2]]) }),
  gone: () => view({ cloudGone: setOf('t-gone', GONE) }),
  newcomer: () => view({ newcomers: [{ id: 'n-1', path: 'Handbook.md', kind: 'page', files: 37, token: 't-new', movedTo: 'Handbook(archived).md' }] }),
  parked: () => view({ moved: [movedGroup({ sure: setOf('t-sure', SURE_ITEMS, { aside: 106 }), maybe: setOf('t-maybe', MAYBE_ITEMS, { aside: 4 }) })], missing: missingBlock({ aside: 3 }) }),
  working: () => view({ moved: [movedGroup({ sure: setOf('t-sure', SURE_ITEMS, { working: { decisionId: 'd-0', action: 'follow', done: 41, total: 106 } }) })] }),
  failed: () => view({ moved: [movedGroup({ maybe: null, sure: setOf('t-sure', SURE_ITEMS.slice(0, 2), { failed: { action: 'follow', count: 2, items: [{ path: SURE_ITEMS[0].path, code: 'changed' }, { path: SURE_ITEMS[1].path, code: 'target_taken' }] } }) })] }),
  blocked: () => view({ moved: [movedGroup({ follow: { ok: false, reason: 'target_taken' } })] }),
  latched: () => view({ missing: missingBlock({ count: 0, sample: [], occupied: 0 }, []) }),
}

export const countsOf = (v: DecideView): { total: number; aside: number; newcomers: number } => {
  const sets = [...v.moved.flatMap((g) => [g.sure, g.maybe]), v.missing, v.cloudGone].filter((s) => !!s)
  return { total: sets.reduce((n, s) => n + s.count, 0), aside: sets.reduce((n, s) => n + s.aside, 0), newcomers: v.newcomersTotal }
}

/** 一批名单的全量条目。 */
function itemsOf(v: DecideView, t: DecideTarget): { token: string; items: DecideItem[] } | null {
  if (t.block === 'missing') return v.missing && { token: v.missing.token, items: v.missing.sample }
  if (t.block === 'cloudGone') return v.cloudGone && { token: v.cloudGone.token, items: v.cloudGone.sample }
  if (t.block === 'newcomer') return null
  const s = v.moved.find((g) => g.id === t.groupId)?.[t.set]
  if (!s) return null
  return { token: s.token, items: s.count > s.sample.length ? (t.set === 'sure' ? SURE_ITEMS : MAYBE_ITEMS) : s.sample }
}

/** 假的引擎(slow = 收下了但一直没动静):核 token 和 deletes,「先放着」当场生效,别的动作当场做完、进 results。 */
export function fakeDecide(v: DecideView, slow = false): { list: (a: { target: DecideTarget; token: string; offset?: number; limit?: number }) => unknown; apply: (a: { target: DecideTarget; action: DecideAction; token: string; deletes?: number }) => unknown } {
  let n = 0
  return {
    list: (a) => {
      const f = itemsOf(v, a.target)
      if (!f) return { ok: false, error: 'not_found' }
      if (f.token !== a.token) return { ok: false, error: 'list_changed' }
      const from = a.offset ?? 0, to = from + Math.min(a.limit ?? 200, 50) // 每页最多给 50:界面要真的翻页
      return { ok: true, total: f.items.length, items: f.items.slice(from, to), next: to < f.items.length ? to : null }
    },
    apply: (a) => {
      const decisionId = `d-${++n}`
      if (a.target.block === 'newcomer') { v.newcomers = []; v.newcomersTotal = 0; return { ok: true, decisionId, accepted: 1, skipped: 0, skippedItems: [] } }
      const t = a.target
      const g = t.block === 'moved' ? v.moved.find((x) => x.id === t.groupId) : undefined
      const s = t.block === 'moved' ? g?.[t.set] : v[t.block]
      if (!s) return { ok: false, error: 'not_found' }
      if (s.token !== a.token) return { ok: false, error: 'list_changed' }
      const deletes = a.action === 'keepLocal' || a.action === 'deleteCloud' || a.action === 'deleteLocal'
      if (deletes && a.deletes !== s.count) return { ok: false, error: 'count_mismatch' }
      if (slow) return { ok: true, decisionId, accepted: s.count, skipped: 0, skippedItems: [] }
      if (a.action === 'later') { s.aside = s.count; return { ok: true, decisionId, accepted: s.count, skipped: 0, skippedItems: [] } }
      const skipped = a.action === 'bringBack' ? (s as MissingBlock).occupied : 0
      const done: DecideResult = { decisionId, target: t, action: a.action, done: s.count - skipped, reuploaded: 0, skipped, failed: 0, items: [], finishedAt: Date.now() }
      v.results = [done, ...v.results]
      if (t.block === 'moved') { g![t.set] = null; if (!g!.sure && !g!.maybe) { v.moved = v.moved.filter((x) => x !== g); v.movedTotal-- } }
      else v[t.block] = null
      return { ok: true, decisionId, accepted: s.count - skipped, skipped, skippedItems: [] }
    },
  }
}
