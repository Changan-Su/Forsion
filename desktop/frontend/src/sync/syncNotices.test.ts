/** 同步通知只在转移时弹、首次读到不弹;同步记录那句话;远程服务报告里的问题怎么分。 */
import { describe, expect, it, vi } from 'vitest'
import { remoteReportProblems, type SyncFeedReport, type SyncRoundRecord } from '../../../shared/vaultSync'
import { newLegacyStopMemo, takeLegacyStopNotice, takeSyncNotices } from './syncNotices'
import { legacyStopOf } from './vaultSyncStore'
import { recordFeedLabel, recordSummary } from './vaultSyncText'

const t = (k: string, v?: Record<string, string | number>): string => (v ? `${k}${JSON.stringify(v)}` : k)
const feed = (over: Partial<SyncFeedReport> = {}): SyncFeedReport => ({
  id: 'content', engine: 'content', vault: { root: '/v/Notes', side: 'local' }, target: 'penzor', scope: { kind: 'vault' },
  phase: 'idle', progress: null, lastSyncAt: 1, pendingChanges: 0, rateLimitedUntil: null, review: [], failures: [], error: null, canSyncNow: true,
  ...over,
})

describe('sync notices', () => {
  it('first sighting is silent, even with errors and failures already there', () => {
    const { notices } = takeSyncNotices(null, [feed({ phase: 'error', error: 'x', failures: [{ path: 'a.md', reason: 'failed' }] })])
    expect(notices).toEqual([])
  })

  it('failures that appear during a round are told once, when the round ends, naming the file', () => {
    let { memo } = takeSyncNotices(null, [feed()])
    const mid = takeSyncNotices(memo, [feed({ phase: 'transferring', failures: [{ path: 'big.mp4', reason: 'too-large', maxBytes: 5 << 20 }] })])
    expect(mid.notices).toEqual([])
    const end = takeSyncNotices(mid.memo, [feed({ phase: 'idle', failures: [{ path: 'big.mp4', reason: 'too-large', maxBytes: 5 << 20 }] })])
    expect(end.notices.map((n) => n.kind)).toEqual(['failed'])
    expect(end.notices[0]).toMatchObject({ failures: [{ path: 'big.mp4' }] })
    memo = end.memo
    // 下一轮同一个文件还是没传上:不再弹
    const again = takeSyncNotices(memo, [feed({ phase: 'idle', failures: [{ path: 'big.mp4', reason: 'too-large' }] })])
    expect(again.notices).toEqual([])
  })

  it('entering error and getting review items are told once; the remote feed is left to its own report', () => {
    const { memo } = takeSyncNotices(null, [feed(), feed({ id: 'remote', engine: 'remote' })])
    const r = takeSyncNotices(memo, [
      feed({ phase: 'error', error: 'boom', review: [{ kind: 'differs', path: 'a.md', newer: 'local', ref: { feed: 'content' } }] }),
      feed({ id: 'remote', engine: 'remote', phase: 'error', error: 'x' }),
    ])
    expect(r.notices.map((n) => n.kind)).toEqual(['error', 'review'])
    expect(takeSyncNotices(r.memo, [feed({ phase: 'error', error: 'boom', review: [{ kind: 'differs', path: 'a.md', newer: 'local', ref: { feed: 'content' } }] })]).notices).toEqual([])
  })
})

describe('temporary sync failures', () => {
  const file = { path: 'a.md', reason: 'failed' as const, code: 'timeout' }
  const quiet = feed({ failures: [{ ...file, quiet: true }] })
  const loud = feed({ failures: [file] })
  const error = feed({ phase: 'error', error: 'content_http_503' })
  const quietError = { ...error, errorQuiet: true }
  const start = () => takeSyncNotices(null, [feed()]).memo

  it('keeps a quiet file out of the memo until a real retry makes it reportable', () => {
    const first = takeSyncNotices(start(), [quiet])
    expect(first.notices).toEqual([])
    expect(first.memo.get(quiet.id)?.failures).toEqual(new Set())
    const retry = takeSyncNotices(first.memo, [loud])
    expect(retry.notices).toMatchObject([{ kind: 'failed', failures: [file] }])
    expect(takeSyncNotices(retry.memo, [loud]).notices).toEqual([])
  })

  it('does not count polls or intervening rounds during backoff', () => {
    let memo = start()
    for (const phase of ['idle', 'idle', 'checking', 'transferring', 'idle', 'idle'] as const) {
      const tick = takeSyncNotices(memo, [{ ...quiet, phase }])
      expect(tick.notices).toEqual([])
      expect(tick.memo.get(quiet.id)?.failures.has(file.path)).toBe(false)
      memo = tick.memo
    }
  })

  it('stays silent when a file succeeds and later has a new quiet failure', () => {
    let memo = start()
    for (const f of [quiet, feed(), quiet]) {
      const tick = takeSyncNotices(memo, [f])
      expect(tick.notices).toEqual([])
      memo = tick.memo
    }
  })

  it.each(['STORAGE_QUOTA_EXCEEDED', 'CLIENT_UPGRADE_REQUIRED'])('reports %s immediately alongside a quiet file', (code) => {
    const other = { ...file, path: 'b.md', code }
    const tick = takeSyncNotices(start(), [feed({ failures: [...quiet.failures, other] })])
    expect(tick.notices).toMatchObject([{ kind: 'failed', failures: [other] }])
    expect(tick.memo.get(quiet.id)?.failures).toEqual(new Set([other.path]))
  })

  it.each([false, true])('reports a quiet round once it becomes loud (observed running: %s)', (running) => {
    const first = takeSyncNotices(start(), [quietError])
    expect(first.notices).toEqual([])
    const waiting = takeSyncNotices(first.memo, [quietError])
    expect(waiting.notices).toEqual([])
    const before = running ? takeSyncNotices(waiting.memo, [feed({ phase: 'checking' })]) : waiting
    expect(before.notices).toEqual([])
    const retry = takeSyncNotices(before.memo, [error])
    expect(retry.notices).toMatchObject([{ kind: 'error', error: error.error }])
    expect(takeSyncNotices(retry.memo, [error]).notices).toEqual([])
  })

  it('records first sight silently and distinguishes quiet from already loud errors', () => {
    const seen = takeSyncNotices(null, [error])
    expect(seen.notices).toEqual([])
    expect(takeSyncNotices(seen.memo, [error]).notices).toEqual([])
    const waiting = takeSyncNotices(null, [quietError])
    expect(waiting.notices).toEqual([])
    expect(takeSyncNotices(waiting.memo, [error]).notices).toMatchObject([{ kind: 'error' }])
  })

  it.each(['checking', 'transferring'] as const)('notifies only once across three manifest 503s with %s polls', (phase) => {
    const active = feed({ phase })
    let memo = start()
    const tick = (f: SyncFeedReport) => {
      const result = takeSyncNotices(memo, [f])
      memo = result.memo
      return result.notices.map((n) => n.kind)
    }
    expect([quietError, active, error, active, active, error].map(tick)).toEqual([[], [], ['error'], [], [], []])
    expect([feed(), quietError, active, error].map(tick)).toEqual([[], [], [], ['error']])
  })

  it('requires a clean result before reporting completion', () => {
    const active = takeSyncNotices(start(), [feed({ phase: 'checking' })]).memo
    expect(takeSyncNotices(active, [feed({ pendingChanges: 1 })]).notices).toEqual([])
    expect(takeSyncNotices(active, [quiet]).notices).toEqual([])
    expect(takeSyncNotices(active, [feed()]).notices).toMatchObject([{ kind: 'done' }])
  })

  it.each(['content_http_503', 'QUOTA'])('keeps an independent new %s file when a quiet round ends', (code) => {
    const first = takeSyncNotices(start(), [quietError])
    const other = { ...file, path: 'b.md', code }
    const retry = takeSyncNotices(first.memo, [{ ...error, error: code, failures: [other] }])
    expect(retry.notices).toMatchObject([{ kind: 'error', error: code }, { kind: 'failed', failures: [other] }])
  })

  it('leaves offline silent and unmarked errors tied to entering the error phase', () => {
    const offline = takeSyncNotices(start(), [feed({ phase: 'offline', pendingChanges: 3 })])
    expect(offline.notices).toEqual([])
    const first = takeSyncNotices(offline.memo, [error])
    expect(first.notices).toMatchObject([{ kind: 'error' }])
    const same = takeSyncNotices(first.memo, [{ ...error, error: 'timeout' }])
    expect(same.notices).toEqual([])
    const running = takeSyncNotices(same.memo, [feed({ phase: 'checking' })])
    expect(takeSyncNotices(running.memo, [error]).notices).toMatchObject([{ kind: 'error' }])
  })
})

const rec = (over: Partial<SyncRoundRecord> = {}): SyncRoundRecord => ({
  id: 'r', feed: 'content', engine: 'content', vault: '/v/Notes', target: 'penzor', startedAt: 0, finishedAt: 66_000, completed: true,
  uploaded: 0, downloaded: 0, merged: 0, renamed: 0, deletedCloud: 0, deletedLocal: 0, held: 0, failed: [], failedCount: 0, ...over,
})

describe('record summary', () => {
  it('one line per round, in the order the proposal shows', () => {
    expect(recordSummary(rec({ uploaded: 3, downloaded: 1 }), t)).toBe('vsync.rec.uploaded{"n":3} · vsync.rec.downloaded{"n":1}')
    expect(recordSummary(rec(), t)).toBe('vsync.rec.idle')
    expect(recordSummary(rec({ uploaded: 12, failedCount: 1 }), t)).toBe('vsync.rec.uploaded{"n":12} · vsync.rec.failed{"n":1}')
    expect(recordSummary(rec({ first: true, uploaded: 471 }), t)).toBe('vsync.rec.first · vsync.rec.uploaded{"n":471} · vsync.rec.took{"d":"vsync.rec.minSec{\\"m\\":1,\\"s\\":\\"06\\"}"}')
    expect(recordSummary(rec({ completed: false, uploaded: 2 }), t)).toBe('vsync.rec.uploaded{"n":2} · vsync.rec.stopped')
  })
  it('labels which feed a row belongs to', () => {
    expect(recordFeedLabel(rec(), t)).toBe('vsync.rec.feed{"name":"Notes","target":"vsync.target.penzor"}')
    expect(recordFeedLabel(rec({ feed: 'legacy:mirror', vault: null }), t)).toBe('vsync.rec.feed{"name":"vsync.rec.mirror","target":"vsync.target.penzor"}')
  })
})

describe('remote report problems', () => {
  it('per-file errors name the file; round-level errors are not dressed up as files', () => {
    const r = remoteReportProblems({
      skippedLarge: ['video/a.mov'],
      errors: ['push Course A/L1.md: HTTP 500', 'pull C:\\Notes\\Draft.md: Access denied', 'unsafe remote key skipped: "../x"', 'setup: ENOTFOUND', 'save state: EACCES'],
    })
    expect(r.failures).toEqual([
      { path: 'video/a.mov', reason: 'too-large' },
      { path: 'Course A/L1.md', reason: 'failed', code: 'HTTP 500' },
      { path: 'C:\\Notes\\Draft.md', reason: 'failed', code: 'Access denied' },
      { path: '../x', reason: 'invalid-name' },
    ])
    expect(r.roundErrors).toEqual(['setup: ENOTFOUND', 'save state: EACCES'])
  })
})

describe('legacy stop notice (claim before deliver, independent of change detection)', () => {
  const stop = (over: Partial<{ noticeId: string; delivered: boolean }> = {}) => ({ noticeId: 'n1', delivered: false, ...over })

  it('(a) delivered:false + claim true → delivers exactly once', async () => {
    const memo = newLegacyStopMemo()
    const claim = vi.fn(async () => true)
    const deliver = vi.fn()
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith('n1')
  })

  it('(b) claim false (another window took it) → not delivered, not asked again', async () => {
    const memo = newLegacyStopMemo()
    const claim = vi.fn(async () => false)
    const deliver = vi.fn()
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    expect(deliver).not.toHaveBeenCalled()
    expect(claim).toHaveBeenCalledTimes(1)
  })

  it('(c) same noticeId on consecutive polls → claim called once, even while the first claim is in flight', async () => {
    const memo = newLegacyStopMemo()
    let release!: (v: boolean) => void
    const claim = vi.fn(() => new Promise<boolean | null>((r) => { release = r }))
    const deliver = vi.fn()
    const first = takeLegacyStopNotice(memo, stop(), claim, deliver)
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    release(true)
    await first
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    expect(claim).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('full mode (new sync in charge) → not claimed, not delivered; re-judged once out of full', async () => {
    const memo = newLegacyStopMemo()
    const claim = vi.fn(async () => true)
    const deliver = vi.fn()
    await takeLegacyStopNotice(memo, stop(), claim, deliver, () => true)
    expect(claim).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
    await takeLegacyStopNotice(memo, stop(), claim, deliver, () => false)
    expect(claim).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('(d) the very first sighting already being a legacy stop still delivers', async () => {
    const deliver = vi.fn()
    await takeLegacyStopNotice(newLegacyStopMemo(), stop(), async () => true, deliver)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('claim failure / missing channel → no delivery, retried next poll', async () => {
    const memo = newLegacyStopMemo()
    const claim = vi.fn<(id: string) => Promise<boolean | null>>().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(true)
    const deliver = vi.fn()
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    expect(deliver).not.toHaveBeenCalled()
    await takeLegacyStopNotice(memo, stop(), claim, deliver)
    expect(claim).toHaveBeenCalledTimes(3)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('delivered:true / no legacyStop → nothing claimed', async () => {
    const claim = vi.fn(async () => true)
    const deliver = vi.fn()
    await takeLegacyStopNotice(newLegacyStopMemo(), stop({ delivered: true }), claim, deliver)
    await takeLegacyStopNotice(newLegacyStopMemo(), null, claim, deliver)
    expect(claim).not.toHaveBeenCalled()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('legacyStopOf keeps only noticeId / delivered; old Extend (no field) → null', () => {
    expect(legacyStopOf({ legacyStop: { state: 'legacy-disabled', code: 'CLIENT_UPGRADE_REQUIRED', reason: 'LEGACY_CONTENT_DISABLED', noticeId: 'n1', delivered: false, extra: 1 } })).toEqual({ noticeId: 'n1', delivered: false })
    expect(legacyStopOf({ running: false })).toBeNull()
    expect(legacyStopOf(null)).toBeNull()
    expect(legacyStopOf({ legacyStop: { state: 'other', noticeId: 'n1', delivered: false } })).toBeNull()
  })
})
