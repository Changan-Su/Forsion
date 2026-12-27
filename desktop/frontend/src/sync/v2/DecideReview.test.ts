// 移走 / 找不到的文件:状态怎么算进「等你定」、名单怎么取全、通知和记录怎么说。界面点一遍在 scripts/sync-decide.check.cjs。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeVaultSync, vaultReviewCount, type FollowedMove, type SyncRoundRecord } from '../../../../shared/vaultSync'
import { setLocaleGlobal, translate } from '../../i18n'
import { takeFollowed } from '../syncNotices'
import { followedText, movePlaces, recordSummary, vaultSyncTip, vaultSyncWords } from '../vaultSyncText'
import { normalizeReply } from './client'
import { DECIDE_SCENES, MISSING_ITEMS, SURE_ITEMS, countsOf, view } from './decideFixture'
import { applyErrorText, groupItems, loadAll, placeText, resultText } from './DecideReview'
import { v2Feed, type StatusBindingExtras } from './feed'
import { VAULT_SYNC_CHANNELS as CH, type DecideView, type VaultSyncStatus } from './types'

type SB = VaultSyncStatus['bindings'][number]
const t = (k: string, v?: Record<string, unknown>): string => translate(k, v)
const binding = (decide: DecideView | null): SB => ({
  id: 'b1', root: '/v/A', name: 'A', state: 'active', enabled: true, role: 'primary',
  target: { kind: 'penzor', vaultId: 'v1', vaultName: 'A', placement: 'own', prefix: '' }, scope: { mode: 'all' },
  status: { phase: 'idle', lastSyncAt: 1, pendingChanges: 0, held: 0, deletesPending: 3, failures: 0, ...(decide ? { toDecide: countsOf(decide) } : {}) },
  review: { decide, deletes: { count: 3, token: 'x', items: [{ path: 'a.md', side: 'cloud' }] } },
} as SB)
const words = (b: SB, v1 = true) => {
  const v = composeVaultSync([v2Feed(b, v1)], { root: '/v/A', side: 'local' }, 1)
  return { v, w: vaultSyncWords(v, 1, t) }
}
afterEach(() => { setLocaleGlobal('zh'); vi.unstubAllGlobals() })

describe('状态', () => {
  it('decideV1:只算 decide,同一批不再当「拦下的删除」数一遍', () => {
    const { v, w } = words(binding(DECIDE_SCENES.all()))
    expect(v.review.map((r) => r.kind)).toEqual(['decide'])
    expect(vaultReviewCount(v)).toBe(113)
    expect(v.review[0]).toMatchObject({ moved: 110, missing: 3, cloudGone: 0 })
    expect([w.text, w.tone]).toEqual(['113 个文件等你定', 'warning'])
  })
  it('旧 Extend:照旧数拦下的删除', () => {
    expect(words(binding(DECIDE_SCENES.all()), false).v.review.map((r) => r.kind)).toEqual(['deletes'])
  })
  it('全部放着:已同步、变灰、留个数,悬停写明以后的删除也会来问', () => {
    const { v, w } = words(binding(DECIDE_SCENES.parked()))
    expect([v.state, w.tone]).toEqual(['synced', 'muted'])
    expect(w.text).toContain('放着 113 个')
    expect(vaultSyncTip(v, w, t)).toContain('以后在这台删的文件也会先来问你')
  })
  it('放着的之外来了新的:重新变黄,数的是全部', () => {
    const d = DECIDE_SCENES.parked()
    d.missing!.aside = 2
    expect(words(binding(d)).w).toMatchObject({ text: '113 个文件等你定', tone: 'warning' })
  })
  it('只剩旧名字被占的那一问:数问题,不说成文件', () => {
    expect(words(binding(DECIDE_SCENES.newcomer())).w.text).toBe('1 项等你定')
  })
  it('没在跑(decide 为 null)还报着个数:照样露出来', () => {
    const b = binding(null)
    b.status.toDecide = { total: 5, aside: 0, newcomers: 0 }
    expect(words(b).w.text).toBe('5 个文件等你定')
  })
  it('刚启动还没核对完、带着上次没定的:写「正在核对」,不写「已同步」', () => {
    const b = binding(null) as SB & StatusBindingExtras
    expect(words(b)).toMatchObject({ v: { state: 'checking' }, w: { text: '正在核对' } })
    b.review!.deletes = null
    expect(words(b).v.state).toBe('synced') // 没有留下来的:照旧
    b.status.lastSyncAt = null
    expect(words(b).v.state).toBe('checking') // 这次启动还没跑过一轮:上次留下的可能还没读出来
    b.status.phase = 'paused'; b.review!.deletes = { count: 3, token: 'x', items: [] }
    expect(words(b).v.state).toBe('paused')
  })
  it('空的 decide 不出任何待定', () => { expect(words(binding(view())).v.review).toEqual([]) })
})

describe('名单', () => {
  const page = (items: unknown[], next: number | null, total: number) => ({ ok: true, value: { ok: true, items, next, total } })
  const batch = [{ target: { block: 'missing' as const }, set: { token: 'k' } }]
  const stub = (...replies: unknown[]) => {
    const f = vi.fn(async (_channel: string, _arg: unknown) => replies.shift())
    vi.stubGlobal('window', { tangu: { cloudInvoke: f } })
    return f
  }
  it('翻页取全,token 每页都带', async () => {
    const f = stub(page(MISSING_ITEMS.slice(0, 2), 2, 3), page(MISSING_ITEMS.slice(2), null, 3))
    expect(await loadAll('b', batch)).toEqual({ ok: true, items: MISSING_ITEMS })
    expect(f.mock.calls.map((c) => c[1])).toMatchObject([{ token: 'k', offset: 0 }, { token: 'k', offset: 2 }])
  })
  it('翻到一半变了 / 数对不上 / offset 不往前:整份不要', async () => {
    stub(page(MISSING_ITEMS.slice(0, 2), 2, 3), { ok: true, value: { ok: false, error: 'list_changed' } })
    expect(await loadAll('b', batch)).toEqual({ ok: false, error: 'list_changed' })
    stub(page(MISSING_ITEMS.slice(0, 2), null, 3))
    expect((await loadAll('b', batch)).ok).toBe(false)
    stub(page(MISSING_ITEMS.slice(0, 2), 0, 3))
    expect((await loadAll('b', batch)).ok).toBe(false)
  })
  it('按第一层文件夹收拢', () => {
    const groups = groupItems([...SURE_ITEMS, { path: 'Handbook.fd/index.md' }], 'Handbook.fd/')
    expect(groups.map((g) => [g.name, g.files.length])).toEqual([['images', 48], ['meetings', 34], ['refs', 24], ['', 1]])
    expect([placeText('A/B.md', 'page'), placeText('A/B', 'folder'), placeText('A/B.md', 'file')]).toEqual(['A/B', 'A/B/', 'A/B.md'])
  })
  it('内层失败算失败;跟不过去的原因带出来,认不得的不带', () => {
    const fail = (reason: string) => normalizeReply(CH.decideApply, { ok: true, value: { ok: false, error: 'not_available', reason } })
    expect(fail('target_taken')).toEqual({ ok: false, error: 'not_available', detail: { followBlock: 'target_taken' } })
    expect(fail('x')).toEqual({ ok: false, error: 'not_available' })
  })
})

describe('说法', () => {
  const move = (over: Partial<FollowedMove> = {}): FollowedMove => ({
    id: 'm1', at: 100, by: 'app', kind: 'page', from: 'Handbook.md', to: 'Handbook(archived).md', files: 110, reuploaded: 0, failed: 0, ...over,
  })
  it('通知:应用内改名、一次好几个文件、这个窗口打开以后的,一处一次', () => {
    const seen = new Set<string>()
    const all = [move(), move({ id: 'a', kind: 'file' }), move({ id: 'b', files: 1 }), move({ id: 'c', by: 'user' }), move({ id: 'd', at: 50 })]
    expect(takeFollowed(seen, all, 50).map((m) => m.id)).toEqual(['m1'])
    expect(takeFollowed(seen, all, 50)).toEqual([])
  })
  it('通知正文:只改名写名字,换了文件夹写整条路径;重传过的照实说', () => {
    expect(followedText(move(), t)).toBe('「Handbook」→「Handbook(archived)」，一共 110 个文件。都没有重新上传，继续同步。')
    expect(followedText(move({ reuploaded: 4 }), t)).toContain('改过的 4 个传了新内容')
    expect(movePlaces({ kind: 'folder', from: 'A/X', to: 'B/X' })).toEqual({ from: 'A/X', to: 'B/X' })
  })
  const rec = (over: Partial<SyncRoundRecord>): SyncRoundRecord => ({
    id: 'r', feed: 'vault:b1', engine: 'content', vault: '/v/A', target: 'penzor', startedAt: 0, finishedAt: 1, completed: true,
    uploaded: 0, downloaded: 0, merged: 0, renamed: 0, deletedCloud: 0, deletedLocal: 0, held: 0, failed: [], failedCount: 0, ...over,
  })
  it('同步记录带上待确认的数量;缺 = 旧 Extend,照旧写', () => {
    expect(recordSummary(rec({}), t)).toBe('没有变化')
    expect(recordSummary(rec({ pending: { total: 0, aside: 0 } }), t)).toBe('没有变化')
    expect(recordSummary(rec({ pending: { total: 113, aside: 0 } }), t)).toBe('没有传输 · 113 个文件等你定')
    expect(recordSummary(rec({ uploaded: 3, pending: { total: 113, aside: 113 } }), t)).toBe('上传 3 · 放着 113 个')
  })
  it('引擎重建的那一刻没记下:说清再点一次,不露代码', () => {
    for (const e of ['content_sync_closed', 'Error: content_sync_closed']) expect(applyErrorText(e, undefined, t, '库')).toBe('同步刚刚在重新准备，这次没记下，什么都没动。请再点一次。')
  })
  it('结果句:云端 / 那边,中英', () => {
    const r = { decisionId: 'd', target: { block: 'missing' as const }, action: 'deleteCloud' as const, done: 2, reuploaded: 0, skipped: 0, failed: 1, items: [], finishedAt: 1 }
    expect(resultText(r, false, t)).toBe('删掉了云端的 2 个，1 个没成。')
    expect(resultText(r, true, t)).toBe('删掉了那边的 2 个，1 个没成。')
    setLocaleGlobal('en')
    expect(resultText(r, false, t)).toBe('2 deleted from the cloud, 1 didn’t go through.')
  })
})
