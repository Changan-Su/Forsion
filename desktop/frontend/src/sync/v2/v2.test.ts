// 智库同步第 2 步 U 包的纯函数:两层回复的拆法、v2 feed 与旧条目 feed 的去重、范围计算、模式判定、入口状态、错误码文案。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { composeVaultSync } from '../../../../shared/vaultSync'
import { CHANNEL_MISSING, EXTEND_UNAVAILABLE, normalizeReply } from './client'
import { isPlaceholderReview, v2Feed, v2Roots } from './feed'
import { takeSyncNotices } from '../syncNotices'
import { isDesktopExtendOff, isLegacySync, modeFrom, modeFromStatus, setSyncMode, useSyncMode } from './mode'
import { parseSyncFocus } from './openSyncSettings'
import { addedItems, closureItems, isExcluded, mergeScope, rebaseScope, removeItem, scopeCovers, topLevelEntries } from './scope'
import { entrySyncState } from './entries'
import { K4_CODES, syncErrorText } from './errors'
import { feedsOf } from '../vaultSyncStore'
import { syncNow } from '../vaultSyncActions'
import type { AmadeusSyncStatus } from '../../types'
import { CREATE_CANDIDATE, VAULT_SYNC_CHANNELS as CH, type BindingScope, type VaultSyncStatus } from './types'
import { translate } from '../../i18n'

const t = (k: string, v?: Record<string, unknown>): string => translate(k, v)
type SB = VaultSyncStatus['bindings'][number]
const binding = (over: Partial<SB> = {}): SB => ({
  id: 'b1', root: '/v/A', name: 'A', state: 'active', enabled: true, role: 'primary',
  target: { kind: 'penzor', vaultId: 'v1', vaultName: 'A', placement: 'own', prefix: '' },
  scope: { mode: 'all' },
  status: { phase: 'idle', lastSyncAt: 1, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0 },
  ...over,
})
const legacyStatus = (binding: string): AmadeusSyncStatus => ({
  binding, enabled: true, state: 'idle', lastSyncAt: 1, pending: 0, conflicts: 0, skipped: [],
  error: null, pendingDeletions: 0, held: [],
})

describe('normalizeReply(两层信封)', () => {
  it('外层 ok:false → 失败,带错误码', () => {
    expect(normalizeReply(CH.get, { ok: false, error: 'compat_mode' })).toEqual({ ok: false, error: 'compat_mode' })
    expect(normalizeReply(CH.get, null)).toEqual({ ok: false, error: 'invalid_reply' })
  })
  it('软失败通道:内层 {error} 或 {ok:false,error} 都算失败', () => {
    expect(normalizeReply(CH.apply, { ok: true, value: { error: 'stale' } })).toEqual({ ok: false, error: 'stale' })
    expect(normalizeReply(CH.resolve, { ok: true, value: { ok: false, error: 'stale' } })).toEqual({ ok: false, error: 'stale' })
    expect(normalizeReply(CH.setScope, { ok: true, value: { error: 'preview_required' } })).toEqual({ ok: false, error: 'preview_required' })
  })
  it('软失败通道成功:BindingView 原样(有 error 字段也不误判,#884)', () => {
    const view = { id: 'b1', status: { error: 'x' } }
    expect(normalizeReply(CH.apply, { ok: true, value: view })).toEqual({ ok: true, value: view })
  })
  it('只读通道:value 里的 error 不当失败', () => {
    expect(normalizeReply(CH.get, { ok: true, value: { error: 'x', mode: 'full' } })).toEqual({ ok: true, value: { error: 'x', mode: 'full' } })
  })
})

describe('modeFrom / setSyncMode', () => {
  afterEach(() => useSyncMode.setState({ mode: 'unknown', compatReason: undefined, error: undefined }))
  it('Extend 不在 = off;通道缺位 = 老 Extend 走旧界面', () => {
    expect(modeFrom({ ok: false, error: EXTEND_UNAVAILABLE }).mode).toBe('off')
    expect(modeFrom({ ok: false, error: CHANNEL_MISSING }).mode).toBe('legacy')
  })
  it('full / compat / 读不出', () => {
    expect(modeFrom({ ok: true, value: { mode: 'full' } }).mode).toBe('full')
    expect(modeFrom({ ok: true, value: { mode: 'compat', compatReason: 'content-sync-active' } })).toEqual({ mode: 'legacy', compatReason: 'content-sync-active' })
    expect(modeFrom({ ok: true, value: { mode: 'compat', compatReason: 'state-unreadable' } }).mode).toBe('unreadable')
  })
  it('偶发出错不盖掉已问出来的模式(入口别在 full / legacy 间来回跳)', () => {
    setSyncMode({ mode: 'full' })
    setSyncMode({ mode: 'unknown', error: 'timeout' })
    expect(useSyncMode.getState().mode).toBe('full')
  })
})

describe('v2 feed', () => {
  it('passes through only true retry hints, keeping the error, failures and pending count visible', () => {
    const file = { path: 'a.md', reason: 'failed' as const, code: 'EBUSY', retryAt: 70_000 }
    const status = { ...binding().status, phase: 'error' as const, error: 'timeout', errorScope: 'round' as const, pendingChanges: 3, failures: 1 }
    const plain = v2Feed({ ...binding({ status }), failures: [file] })
    expect(plain).not.toHaveProperty('errorQuiet')
    expect(plain.failures).toStrictEqual([file])
    const marked = (quiet: boolean) => v2Feed({
      ...binding({ status: { ...status, errorQuiet: quiet } }), failures: [{ ...file, quiet }],
    })
    expect(marked(false)).toStrictEqual(plain)
    expect(marked(true)).toStrictEqual({ ...plain, errorQuiet: true, failures: [{ ...file, quiet: true }] })
    const view = composeVaultSync([marked(true)], plain.vault)
    expect(view).toMatchObject({ state: 'error', error: 'timeout', failures: [file], pendingChanges: 3 })
  })

  it('reports a failed rename once when the file code differs from the status detail', () => {
    const file = { path: 'renamed.md', reason: 'failed' as const, code: 'STORAGE_BUSY', retryAt: 70_000 }
    const b = binding({ status: { ...binding().status, phase: 'error', errorScope: 'files', error: 'storage is busy', failures: 1, pendingChanges: 1 } })
    const waiting = v2Feed({ ...b, failures: [{ ...file, quiet: true }] })
    expect(waiting.phase).toBe('idle')
    const first = takeSyncNotices(takeSyncNotices(null, [v2Feed(binding())]).memo, [waiting])
    expect(first.notices).toEqual([])
    const retry = takeSyncNotices(first.memo, [v2Feed({ ...b, failures: [file] })])
    expect(retry.notices).toMatchObject([{ kind: 'failed', failures: [file] }])
  })

  it('keeps a manifest 503 and independent file paths even when the error text is identical', () => {
    const code = 'content_http_503'
    const status = { ...binding().status, phase: 'error' as const, errorScope: 'round' as const, error: code, failures: 2, pendingChanges: 2 }
    const files = ['a.md', 'b.md'].map((path) => ({ path, reason: 'failed' as const, code, retryAt: 70_000 }))
    const first = v2Feed({ ...binding({ status: { ...status, errorQuiet: true } }), failures: files.map((f) => ({ ...f, quiet: true })) })
    const waiting = takeSyncNotices(takeSyncNotices(null, [v2Feed(binding())]).memo, [first])
    expect(waiting.notices).toEqual([])
    const loud = v2Feed({ ...binding({ status }), failures: files })
    const retry = takeSyncNotices(waiting.memo, [loud])
    expect(retry.notices).toMatchObject([{ kind: 'error', error: code }, { kind: 'failed', failures: files }])
    expect(takeSyncNotices(retry.memo, [loud]).notices).toEqual([])
  })

  it('does not announce completion for a binding with only a failure count', () => {
    const active = v2Feed(binding({ status: { ...binding().status, phase: 'checking' } }))
    const idle = v2Feed(binding({ status: { ...binding().status, failures: 1 } }))
    expect(takeSyncNotices(takeSyncNotices(null, [active]).memo, [idle]).notices).toEqual([])
  })

  it('关着 = off;needs-* = paused;没登录 / 断网分开', () => {
    expect(v2Feed({ ...binding(), enabled: false }).phase).toBe('off')
    expect(v2Feed(binding({ state: 'needs-choice' })).phase).toBe('paused')
    expect(v2Feed(binding({ status: { ...binding().status, phase: 'error', error: 'not_signed_in' } })).phase).toBe('signed-out')
    expect(v2Feed(binding({ status: { ...binding().status, phase: 'error', error: 'fetch failed' } })).phase).toBe('offline')
  })
  it('error 只是有文件在失败退避:这一路不算出错(那几个在 failures 里),一件事只弹一条通知', () => {
    const failing = { path: 'board.excalidraw.md', reason: 'failed' as const, code: 'CLOUD_CHANGED', retryAt: 70_000 }
    const errored = (status: Partial<SB['status']>, failures = [failing]) => binding({ status: { ...binding().status, phase: 'error', failures: 1, error: 'Cloud file changed during download', ...status }, failures } as Partial<SB>)
    // 新 Extend:errorScope 说了算(失败条目带的是码,和报错原文对不上也照样认)
    const files = v2Feed(errored({ errorScope: 'files' }))
    expect(files.phase).toBe('idle'); expect(files.error).toBeNull(); expect(files.failures).toEqual([failing])
    expect(v2Feed(errored({ errorScope: 'round' })).phase).toBe('error')
    // 老 Extend 没有 errorScope:失败条目没带码时 code 就是报错原文,拿它比
    expect(v2Feed(errored({}, [{ ...failing, code: 'Cloud file changed during download' }])).phase).toBe('idle')
    expect(v2Feed(errored({}, [{ ...failing, code: 'EACCES' }])).phase).toBe('error') // 比不上:照旧当整路出错
    expect(v2Feed(errored({}, [])).phase).toBe('error')
    // 没登录 / 连不上照旧先认,不因为 errorScope = files 被降成 idle
    expect(v2Feed(errored({ errorScope: 'files', error: 'fetch failed' })).phase).toBe('offline')
    expect(v2Feed(errored({ errorScope: 'files', error: 'not_signed_in' })).phase).toBe('signed-out')
    // 通知:一轮跑完只有文件那一条(原来进 error 还要再弹一条「同步出错」)
    const idle = v2Feed(binding()), running = v2Feed(binding({ status: { ...binding().status, phase: 'transferring' } }))
    let r = takeSyncNotices(null, [idle]); r = takeSyncNotices(r.memo, [running])
    r = takeSyncNotices(r.memo, [files])
    expect(r.notices.map((n) => n.kind)).toEqual(['failed'])
    const old = takeSyncNotices(takeSyncNotices(takeSyncNotices(null, [idle]).memo, [running]).memo, [v2Feed(errored({ errorScope: 'round' }))])
    expect(old.notices.map((n) => n.kind)).toEqual(['error', 'failed']) // 整路级的照旧两条都说
  })
  it('等你定:没有清单(U-2 之前)给占位条目,只算数', () => {
    const f = v2Feed(binding({ status: { ...binding().status, held: 2 } }))
    const differs = f.review.filter((r) => r.kind === 'differs')
    expect(differs).toHaveLength(2)
    expect(differs.every(isPlaceholderReview)).toBe(true)
  })
  it('v2Roots 只收启用的主绑定', () => {
    const st: VaultSyncStatus = { mode: 'full', bindings: [binding(), binding({ id: 'b2', root: '/v/B', enabled: false }), binding({ id: 'b3', root: '/v/C', role: 'backup' })] }
    expect([...v2Roots(st)]).toEqual(['/v/A'])
  })
  it('feedsOf:v2 接手了的根,旧条目同步那条不再算(不出两个状态)', () => {
    const feeds = feedsOf({
      legacy: {}, content: null, remote: null, pinnedRoot: null,
      entryVaults: [{ vaultRoot: '/v/A', entries: [{ rootRel: 'x', cloudPath: 'Amadeus/A/x' }] } as never],
      v2: { mode: 'full', bindings: [binding()] },
    })
    expect(feeds.map((f) => f.id)).toEqual(['vault:b1'])
  })

  it.each([
    {
      name: 'a paused Windows binding and its old entry', bindingRoot: 'C:/Work/Notes', currentRoot: 'C:/Work/Notes',
      oldRoot: 'C:\\Work\\Notes', reportedRoot: 'C:\\Work\\Notes',
    },
    {
      name: 'a paused UNC binding reported by the old engine in another spelling', bindingRoot: '//server/share/Notes', currentRoot: '//server/share/Notes',
      oldRoot: '//server/share\\Notes', reportedRoot: '\\\\server\\share\\Notes',
    },
    {
      name: 'a paused POSIX binding spelled with different case and Unicode normalization',
      bindingRoot: '/Users/me/Caf\u00e9/Notes', currentRoot: '/users/me/cafe\u0301/notes/',
      oldRoot: '/users/me/caf\u00e9/notes', reportedRoot: '/users/me/cafe\u0301/notes',
    },
  ])('does not dispatch sync for $name', async ({ bindingRoot, currentRoot, oldRoot, reportedRoot }) => {
    const v2 = binding({ root: bindingRoot, status: { ...binding().status, phase: 'paused' } })
    const feeds = feedsOf({
      legacy: { ['legacy:entry:' + reportedRoot]: legacyStatus(reportedRoot) },
      content: null, remote: null, pinnedRoot: null,
      entryVaults: [{ vaultRoot: oldRoot, cloudName: 'Notes', entries: [{ path: 'A.md', kind: 'page' }] }],
      v2: { mode: 'full', bindings: [v2] },
    })
    const view = composeVaultSync(feeds, { root: currentRoot, side: 'local' }, 10_000)
    const legacyRun = vi.fn(async () => {})
    const cloudInvoke = vi.fn(async (_channel: string) => ({ ok: false, error: 'unavailable' }))
    vi.useFakeTimers()
    vi.stubGlobal('window', { amadeusSync: { syncNow: legacyRun }, tangu: { cloudInvoke } })
    try {
      await syncNow(view.feeds)
      expect(cloudInvoke.mock.calls.some(([channel]) => channel === CH.run)).toBe(false)
      expect(legacyRun).not.toHaveBeenCalled()
      expect(view.state).toBe('paused')
      expect(view.feeds.map((feed) => feed.id)).toEqual(['vault:b1'])
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('范围计算', () => {
  const some = { mode: 'some' as const, items: [{ path: 'Work', kind: 'folder' as const }, { path: 'Note.md', kind: 'page' as const }], exclude: ['Work/Old'] }
  it('scopeCovers:显式项 / 被盖住 / 被排除 / 页面的子页目录', () => {
    expect(scopeCovers(some, 'Work')).toBe('explicit')
    expect(scopeCovers(some, 'Work/a.md')).toBe('covered')
    expect(scopeCovers(some, 'Work/Old/b.md')).toBe(false)
    expect(scopeCovers(some, 'Note.fd/sub.md')).toBe('covered')
    expect(scopeCovers({ mode: 'all' }, 'anything')).toBe('covered')
    expect(scopeCovers(null, 'x')).toBe(false)
  })
  it('removeItem:只去正好那一项;不是显式项 / 去掉后一项不剩 → null', () => {
    expect(removeItem(some, 'Work')).toEqual({ mode: 'some', items: [{ path: 'Note.md', kind: 'page' }], exclude: ['Work/Old'] })
    expect(removeItem(some, 'Work/a.md')).toBeNull()
    expect(removeItem({ mode: 'some', items: [{ path: 'Work', kind: 'folder' }] }, 'Work')).toBeNull()
  })
  it('closureItems:关联笔记 + 附件进范围,上次剔除的子页面保持剔除', () => {
    const r = closureItems('Note.md', 'page', { pages: ['Ref.md'], files: ['img/a.png'], subPages: ['Note.fd/A.md', 'Note.fd/B.md'] }, (p) => p === 'Note.fd/B.md')
    expect(r.items).toEqual([{ path: 'Note.md', kind: 'page' }, { path: 'Ref.md', kind: 'page' }, { path: 'img/a.png', kind: 'file' }])
    expect(r.exclude).toEqual(['Note.fd/B.md'])
    expect(closureItems('a.png', 'file', null, () => false).items).toEqual([{ path: 'a.png', kind: 'file' }])
  })
  it('mergeScope:去重;新点名的路径从排除里拿掉;整个库原样', () => {
    const m = mergeScope(some, [{ path: 'Work/Old', kind: 'folder' }, { path: 'Note.md', kind: 'page' }])
    expect(m).toEqual({ mode: 'some', items: [...some.items, { path: 'Work/Old', kind: 'folder' }] })
    expect(mergeScope({ mode: 'all' }, [{ path: 'x', kind: 'file' }])).toEqual({ mode: 'all' })
    // 原来被排除的 Work/Old 重新点名 = 新加的(要出汇总卡)
    expect(addedItems(some, m)).toEqual([{ path: 'Work/Old', kind: 'folder' }])
    expect(addedItems(some, mergeScope(some, [{ path: 'New', kind: 'folder' }]))).toEqual([{ path: 'New', kind: 'folder' }])
  })
  it('topLevelEntries:文件夹在前;X.fd 跟着 X.md;点开头的不列', () => {
    expect(topLevelEntries(['b.md', 'Work/x.md', 'b.fd/c.md', '.trash/z.md'], ['img/a.png', 'top.pdf'])).toEqual([
      { path: 'img', kind: 'folder' }, { path: 'Work', kind: 'folder' }, { path: 'b.md', kind: 'page' }, { path: 'top.pdf', kind: 'file' },
    ])
  })
})

describe('入口与落点', () => {
  it('entrySyncState 只看启用的主绑定', () => {
    const st: VaultSyncStatus = { mode: 'full', bindings: [binding({ scope: { mode: 'some', items: [{ path: 'Work', kind: 'folder' }] } })] }
    expect(entrySyncState('/v/A', 'Work', st)).toBe('explicit')
    expect(entrySyncState('/v/A', 'Work/a.md', st)).toBe('covered')
    expect(entrySyncState('/v/A', 'Other', st)).toBe(false)
    expect(entrySyncState('/v/B', 'Work', st)).toBe(false)
    expect(entrySyncState('/v/A', 'Work', { mode: 'full', bindings: [binding({ enabled: false })] })).toBe(false)
  })
  it('parseSyncFocus 逐个字段核类型(别的窗口传来的)', () => {
    expect(parseSyncFocus({ root: '/v/A', path: 'x.md', kind: 'page', intent: 'start' })).toEqual({ root: '/v/A', path: 'x.md', kind: 'page', intent: 'start' })
    expect(parseSyncFocus({ root: 3, kind: 'bad', intent: 'x' })).toEqual({})
    expect(parseSyncFocus(null)).toBeUndefined()
  })
  it('syncErrorText:带前缀的错误码也认得;认不得的给原文', () => {
    expect(syncErrorText('Error invoking remote method: Error: entry_sync_active', t)).toBe(t('ssync.err.entryActive'))
    expect(syncErrorText('root_nested', t)).toBe(t('ssync.err.overlap'))
    expect(syncErrorText('reserved', t, 'X')).toBe(t('ssync.err.reserved', { name: 'X' }))
    expect(syncErrorText('target-location-changed', t)).toBe(t('ssync.targetChanged'))
    expect(syncErrorText('weird thing', t)).toContain('weird thing')
  })
})

describe('Codex 评审返修(第 2 步 U)', () => {
  const W = (p: string) => ({ path: p, kind: 'folder' as const })
  const P = (p: string) => ({ path: p, kind: 'page' as const })
  it('rebases only the exclusion edits when the vault changed to selected items', () => {
    const base: BindingScope = { mode: 'all', ignore: ['.obsidian'] }
    const next: BindingScope = { mode: 'all', ignore: [] }
    const fresh: BindingScope = { mode: 'some', items: [{ path: 'Papers', kind: 'folder' }], ignore: ['.obsidian', 'Private'] }
    expect(rebaseScope(base, next, fresh)).toEqual({ ...fresh, ignore: ['Private'] })
  })
  it('rebaseScope:过期重来按差量套到引擎此刻的范围,别处去掉的不加回、别处加的不抹掉(P1-1)', () => {
    const base: BindingScope = { mode: 'some', items: [P('A.md'), P('B.md')] }
    const next = mergeScope(base, [P('C.md')])
    // 期间右键停了 B、别处又加了 D
    const fresh: BindingScope = { mode: 'some', items: [P('A.md'), P('D.md')] }
    expect(rebaseScope(base, next, fresh)).toEqual({ mode: 'some', items: [P('A.md'), P('D.md'), P('C.md')] })
    // 这次本身去掉了 A、加了 C:套上去照样去掉 A
    expect(rebaseScope(base, { mode: 'some', items: [P('B.md'), P('C.md')] }, fresh)).toEqual({ mode: 'some', items: [P('D.md'), P('C.md')] })
    // 期间变成整个库:不往回收
    expect(rebaseScope(base, next, { mode: 'all' })).toEqual({ mode: 'all' })
    // 排除的增减也按差量
    const b2: BindingScope = { mode: 'some', items: [W('Work')], exclude: ['Work/Old'] }
    const n2: BindingScope = { mode: 'some', items: [W('Work'), P('X.md')], exclude: ['Work/Old', 'Work/Tmp'] }
    expect(rebaseScope(b2, n2, { mode: 'some', items: [W('Work')], exclude: ['Work/Old', 'Work/Draft'] })).toEqual({ mode: 'some', items: [W('Work'), P('X.md')], exclude: ['Work/Old', 'Work/Draft', 'Work/Tmp'] })
  })
  it('isExcluded:排除的笔记不因被链接就跟着进来;mergeScope 只解开点名的那一项(P1-2)', () => {
    const scope: BindingScope = { mode: 'some', items: [W('Work')], exclude: ['Private.md'] }
    const { items } = closureItems('Plan.md', 'page', { pages: ['Private.md', 'Work/M.md'], files: [] }, () => false)
    const kept = items.filter((it) => it.path === 'Plan.md' || (!scopeCovers(scope, it.path) && !isExcluded(scope, it.path)))
    expect(kept.map((x) => x.path)).toEqual(['Plan.md'])
    expect((mergeScope(scope, kept) as { exclude?: string[] }).exclude).toEqual(['Private.md'])
    // 右键点的就是被排除的那篇:用户明说要同步,解开
    expect((mergeScope(scope, [P('Private.md')]) as { exclude?: string[] }).exclude).toBeUndefined()
  })
  it('停止同步这一项:去掉后还被别的项盖着 = 不算停掉(P1-2)', () => {
    const scope: BindingScope = { mode: 'some', items: [W('Work'), P('Work/A.md'), P('Other.md')] }
    const next = removeItem(scope, 'Work/A.md')!
    expect(scopeCovers(next, 'Work/A.md')).toBe('covered')
  })
  it('preview / 找回 / 删除确认的内层 {error} 当失败;get 成功但没 value 不崩(P2-1)', () => {
    expect(normalizeReply(CH.preview, { ok: true, value: { error: 'scope_unreadable' } })).toEqual({ ok: false, error: 'scope_unreadable' })
    expect(normalizeReply(CH.recoveryRestore, { ok: true, value: { error: 'not_found' } })).toEqual({ ok: false, error: 'not_found' })
    expect(normalizeReply(CH.deletesConfirm, { ok: true, value: undefined })).toEqual({ ok: true, value: undefined })
    expect(modeFrom({ ok: true, value: undefined as never }).mode).toBe('unknown')
  })
  it('按名字新建的候选是 E 认的 {kind:new}(3164e7c);新错误码有人话', () => {
    expect(CREATE_CANDIDATE).toEqual({ kind: 'new' })
    expect(syncErrorText('takeover_in_progress', t)).toBe(t('ssync.err.takeoverBusy'))
    expect(syncErrorText('Error: binding_not_found', t)).toBe(t('ssync.err.bindingGone'))
  })
  it('接手旧网盘同步(D)封着的那几种,每种(归档前 / 后 × 撞目录 / 撞库 / 同库另一条 × 有没有库名)都有文案', () => {
    for (const stage of ['held', 'archived']) for (const kind of ['InUse', 'Primary', 'Nested']) for (const anon of kind === 'Nested' ? [''] : ['', 'Anon']) {
      const key = `ssync.dhold.${stage}${kind}${anon}`
      expect(t(key, { name: '归档' })).not.toBe(key)
    }
    expect(t('ssync.dhold.openOld')).not.toBe('ssync.dhold.openOld')
  })
  it('远端目录被别的库占着(E-17):value 里的失败带着 inUseBy 留下来;文案写出库名,和同一个库的 remote_dir_nested 分开', () => {
    const r = normalizeReply(CH.preview, { ok: true, value: { ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: 'b2', name: '归档' } } })
    expect(r).toEqual({ ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: 'b2', name: '归档' } })
    expect(normalizeReply(CH.setEnabled, { ok: true, value: { ok: false, error: 'remote_dir_in_use', inUseBy: { name: 7 } } })).toEqual({ ok: false, error: 'remote_dir_in_use' })
    const named = syncErrorText('remote_dir_in_use', t, '研究笔记', { name: '归档' })
    expect(named).toBe(t('ssync.err.remoteDirInUse', { name: '归档' }))
    expect(named).toContain('归档')
    expect(syncErrorText('remote_dir_in_use', t)).toBe(t('ssync.err.remoteDirInUseAnon'))
    expect(syncErrorText('remote_dir_nested', t)).not.toBe(syncErrorText('remote_dir_in_use', t))
  })
  it('E-19:原来的网盘同步占着(bindingId null + source remotesync)留下来,外层失败也留;文案按旧同步说,读不出时不带库名', () => {
    const legacy = { bindingId: null, name: '归档', source: 'remotesync' }
    expect(normalizeReply(CH.apply, { ok: true, value: { ok: false, error: 'remote_dir_in_use', inUseBy: legacy } })).toEqual({ ok: false, error: 'remote_dir_in_use', inUseBy: legacy })
    expect(normalizeReply(CH.preview, { ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: 'b2', name: '研究笔记' } })).toEqual({ ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: 'b2', name: '研究笔记' } })
    expect(normalizeReply(CH.setEnabled, { ok: true, value: { ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: 3, name: '', source: 'x' } } })).toEqual({ ok: false, error: 'remote_dir_in_use', inUseBy: { bindingId: null, name: '' } })
    expect(syncErrorText('remote_dir_in_use', t, '研究笔记', legacy)).toBe(t('ssync.err.legacyInUse', { name: '归档' }))
    expect(syncErrorText('remote_dir_in_use', t, '研究笔记', { ...legacy, name: '' })).toBe(t('ssync.err.legacyInUseAnon'))
    // 占着的是接手建的那条:不叫人去停它
    const tk = syncErrorText('remote_dir_in_use', t, '研究笔记', { name: '归档', takeover: true })
    expect(tk).toBe(t('ssync.err.remoteDirInUseTakeover', { name: '归档' }))
    expect(tk).not.toContain('停止同步')
    // 退回的拒绝码(契约 H-14)
    for (const [code, key] of [['takeover_round_running', 'ssync.err.takeoverRoundRunning'], ['nothing_to_revert', 'ssync.err.nothingToRevert'], ['legacy_config_unreadable', 'ssync.err.legacyConfigUnreadable'], ['legacy_root_unavailable', 'ssync.err.legacyRootUnavailable'], ['takeover_finished', 'ssync.err.takeoverFinished'], ['legacy_config_changed', 'ssync.err.legacyConfigChanged']] as const) {
      expect(syncErrorText(`Error invoking remote method 'vaultsync:takeoverRevert': Error: ${code}`, t)).toBe(t(key))
      expect(t(key)).not.toBe(key)
    }
    for (const k of ['ssync.reason.remote_dir_in_use_legacy', 'ssync.note.overlapsLegacyAnon']) expect(t(k)).not.toBe(k)
    for (const k of ['ssync.reason.remote_dir_in_use_takeover', 'ssync.note.overlapsLegacy', 'ssync.dhold.heldInUseTakeover', 'ssync.dhold.heldPrimaryTakeover', 'ssync.dhold.archivedInUseTakeover', 'ssync.dhold.archivedPrimaryTakeover']) {
      expect(t(k, { name: '归档' })).not.toBe(k)
      expect(t(k, { name: '归档' })).not.toContain('停止同步')
    }
  })
  it('换去处(含蓬洲云 ↔ 网盘 / 文件夹,E-16 附)的拒绝码各有一句人话,不落到「没做成」', () => {
    const generic = (c: string) => t('ssync.err.generic', { error: c })
    for (const [code, key] of [
      ['not_signed_in', 'ssync.err.signedOut'], ['compat_mode', 'ssync.err.compatMode'],
      ['move_in_progress', 'ssync.err.moveBusy'], ['retarget_in_progress', 'ssync.err.retargetBusy'],
      ['unbind_in_progress', 'ssync.err.unbindBusy'], ['unbinding_in_progress', 'ssync.err.unbindBusy'],
      ['takeover_in_progress', 'ssync.err.takeoverBusy'], ['binding_not_active', 'ssync.err.notActive'],
      ['first_round_in_progress', 'ssync.err.firstRound'], ['backup_remote_only', 'ssync.err.backupRemoteOnly'],
      ['already_local', 'ssync.err.alreadyLocal'], ['mirror_root', 'ssync.err.overlap'],
      ['target-kind-unsupported', 'ssync.targetErr.target-kind-unsupported'],
    ] as const) {
      const text = syncErrorText(`Error invoking remote method 'vaultsync:preview': Error: ${code}`, t)
      expect(text).toBe(t(key))
      expect(text).not.toBe(generic(code))
      expect(text).not.toBe(key) // 字典里有这个键
    }
  })
})

describe('旧流程照旧的模式(网页 / 手机没有 v2 通道 = off,旧流程是唯一那套)', () => {
  afterEach(() => useSyncMode.setState({ mode: 'unknown', compatReason: undefined, error: undefined }))
  it('legacy / off 给旧流程;unknown / unreadable / full 不给', () => {
    for (const [m, ok] of [['legacy', true], ['off', true], ['unknown', false], ['unreadable', false], ['full', false]] as const) {
      useSyncMode.setState({ mode: m })
      expect(isLegacySync()).toBe(ok)
    }
  })
  it('isDesktopExtendOff 只在桌面宿主(有设置 › 同步这一页)上成立,网页 / 手机的 off 照旧去蓬洲云', () => {
    useSyncMode.setState({ mode: 'off' })
    expect(isDesktopExtendOff()).toBe(false) // 测试环境 = 没有 tangu / amadeus / remoteSync,同网页
  })
})

describe('status 在兼容模式下不带原因:用 get 补(台架 probe-states unreadable 实测)', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('get 问不出 → unknown(不放旧写入口);get 说读不出 → unreadable;带了原因的 / full 原样', async () => {
    let getReply: unknown = { ok: false, error: 'timeout' }
    vi.stubGlobal('window', { tangu: { cloudInvoke: async (ch: string) => (ch === CH.get ? getReply : { ok: true, value: { mode: 'compat', bindings: [] } }) } })
    const st = { ok: true as const, value: { mode: 'compat' as const } }
    expect((await modeFromStatus(st)).mode).toBe('unknown') // 问不出不缓存
    getReply = { ok: true, value: { mode: 'compat', compatReason: 'state-unreadable' } }
    expect((await modeFromStatus(st)).mode).toBe('unreadable')
    expect((await modeFromStatus({ ok: true, value: { mode: 'compat', compatReason: 'content-sync-active' } as never })).mode).toBe('legacy')
    expect((await modeFromStatus({ ok: true, value: { mode: 'full' } })).mode).toBe('full')
  })
})

describe('云端删库(Extend #146)与 E-21(Extend #148)', () => {
  it('legacy_remote_same_root:value 里和外层的 uncovered 都留下来,形状不对就不带', () => {
    const holder = { bindingId: null, name: '研究笔记', source: 'remotesync' }
    expect(normalizeReply(CH.preview, { ok: true, value: { ok: false, error: 'legacy_remote_same_root', inUseBy: holder, uncovered: ['Work/', 'Plan.md'] } }))
      .toEqual({ ok: false, error: 'legacy_remote_same_root', inUseBy: holder, uncovered: ['Work/', 'Plan.md'] })
    expect(normalizeReply(CH.apply, { ok: false, error: 'legacy_remote_same_root', inUseBy: { ...holder, name: '' }, uncovered: 'all' }))
      .toEqual({ ok: false, error: 'legacy_remote_same_root', inUseBy: { ...holder, name: '' }, uncovered: 'all' })
    expect(normalizeReply(CH.setEnabled, { ok: true, value: { ok: false, error: 'legacy_remote_same_root', uncovered: ['a', 3] } }))
      .toEqual({ ok: false, error: 'legacy_remote_same_root' })
  })
  it('legacy_remote_same_root 的文案:有名字写名字、列出没盖住的(超过 3 项收起)、读不出不带名字;三个出口都在', () => {
    const named = syncErrorText('legacy_remote_same_root', t, 'A', { name: '研究笔记', source: 'remotesync', uncovered: ['Work/', 'Plan.md'] })
    expect(named).toContain('研究笔记')
    expect(named).toContain('Work/')
    expect(named).toContain(t('ssync.err.legacySameRoot.exits'))
    const many = syncErrorText('legacy_remote_same_root', t, 'A', { name: 'A', uncovered: ['a', 'b', 'c', 'd', 'e'] })
    expect(many).toContain(t('ssync.err.legacySameRoot.more', { items: ['a', 'b', 'c'].join(t('ssync.err.legacySameRoot.sep')), n: 5 }))
    expect(many).not.toContain('d')
    const anon = syncErrorText('legacy_remote_same_root', t, 'A', { name: '', uncovered: 'all' })
    expect(anon).toBe(t('ssync.err.legacySameRoot.whoAnon') + t('ssync.err.legacySameRoot.all') + t('ssync.err.legacySameRoot.exits'))
    // create / download 只回码:不带 inUseBy 也说得通
    expect(syncErrorText('legacy_remote_same_root', t)).toBe(anon)
  })
  it('另外四个准入码与 vault_deleted 各有一句,不落进通用失败', () => {
    const generic = syncErrorText('__nope__', t)
    for (const [code, key] of [
      ['folder_target_nested', 'ssync.err.folderTargetNested'], ['content_sync_active', 'ssync.err.contentSyncActive'],
      ['sync_targets_unreadable', 'ssync.err.targetsUnreadable'], ['vault_list_unreadable', 'ssync.err.vaultListUnreadable'],
      ['vault_deleted', 'ssync.err.vaultDeleted'],
    ] as const) {
      expect(syncErrorText(code, t)).toBe(t(key))
      expect(syncErrorText(code, t)).not.toBe(generic)
      expect(t(key)).not.toBe(key)
    }
    // folder_target_nested 不再说成「两个库套在一起」
    expect(syncErrorText('folder_target_nested', t)).not.toBe(t('ssync.err.overlap'))
  })
  it('K4 码表带上 E-21 的五个码(K4 被拒时才回读「原来那条已停」),别的码不算', () => {
    for (const code of ['legacy_remote_same_root', 'folder_target_nested', 'content_sync_active', 'sync_targets_unreadable', 'vault_list_unreadable', 'remote_dir_in_use']) {
      expect(K4_CODES.test(code)).toBe(true)
      expect(K4_CODES.test(`Error: ${code}`)).toBe(true)
    }
    for (const code of ['vault_deleted', 'stale', 'preview_required', 'signed_out']) expect(K4_CODES.test(code)).toBe(false)
  })
  it('cloud_deleted 的几种说法中英文都在', () => {
    for (const k of ['plain', 'auto', 'manual', 'until', 'purging', 'purged', 'reverted']) {
      expect(t(`ssync.reason.cloud_deleted.${k}`, { date: '2026-12-28' })).not.toBe(`ssync.reason.cloud_deleted.${k}`)
    }
    expect(t('ssync.act.openPenzor')).not.toBe('ssync.act.openPenzor')
    expect(t('ssync.act.reupload')).not.toBe('ssync.act.reupload')
    expect(t('ssync.act.backToLegacy', { name: 'Lab' })).toContain('Lab')
  })
})
