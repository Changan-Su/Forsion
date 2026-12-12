/**
 * 同步通知(智库同步第 1 步起读状态源,和左栏、面板、状态栏同一份):只在状态转移时弹,首次读到(启动 / 新出现的一路)不弹。
 *   - 一路进了「出错」:弹一次,说清哪个库、什么错
 *   - 一轮跑完多了没传上的文件:弹一次,说清是哪个文件、什么原因(一轮里陆续失败的攒到这轮结束再说,不刷屏)
 *   - 从没有到有「等你定」:弹一次
 *   - 一轮跑完(核对 / 同步 → 空闲):沿用「在线同步完成」那条(事件缺省关)
 * 远程服务那一路的通知按它的报告另弹(额度满 / 冲突副本 / 删除闸),这里跳过。
 * 状态源每秒都可能变:判定和记账放同一个纯函数,单测在 syncNotices.test.ts。
 */
import type { SyncFailure, SyncFeedPhase, SyncFeedReport, SyncTarget } from '../../../shared/vaultSync'
import { vaultReviewCount } from '../../../shared/vaultSync'

export interface FeedMemo {
  phase: SyncFeedPhase
  /** First sight of a loud error also counts as seen. */
  errorNotified: boolean
  /** Only coalesce a retry if both the round and a file deferred the same error. */
  sharedQuietError?: string
  failures: Set<string>
  review: number
}

export type SyncNotice =
  | { kind: 'error'; feed: string; vault: SyncFeedReport['vault']; error: string }
  | { kind: 'failed'; feed: string; vault: SyncFeedReport['vault']; failures: SyncFailure[]; target: SyncTarget }
  | { kind: 'review'; feed: string; vault: SyncFeedReport['vault']; n: number }
  | { kind: 'done'; feed: string; vault: SyncFeedReport['vault'] }

const running = (p: SyncFeedPhase): boolean => p === 'checking' || p === 'transferring' || p === 'starting'

export function takeSyncNotices(memo: Map<string, FeedMemo> | null, feeds: SyncFeedReport[]): { notices: SyncNotice[]; memo: Map<string, FeedMemo> } {
  const next = new Map<string, FeedMemo>()
  const notices: SyncNotice[] = []
  for (const f of feeds) {
    if (f.engine === 'remote' || f.phase === 'off') continue
    const prev = memo?.get(f.id)
    const review = vaultReviewCount(f)
    const active = running(f.phase)
    const errorNotified = f.phase === 'error' && !f.errorQuiet
    const notifyError = errorNotified && !prev?.errorNotified
    let sharedQuietError = active ? prev?.sharedQuietError : undefined
    // Extend knows when a retry actually ran. Polls during backoff never make a file eligible.
    const failures = new Set(active ? prev?.failures : undefined)
    const fresh: SyncFailure[] = []
    for (const file of f.failures) {
      if (file.quiet) {
        if (f.errorQuiet && f.error && file.code === f.error) sharedQuietError = f.error
        if (active) failures.delete(file.path)
        continue
      }
      if (active && prev) continue
      failures.add(file.path)
      if (!prev || prev.failures.has(file.path)) continue
      if (notifyError && f.error && prev.sharedQuietError === f.error && file.code === f.error) continue
      fresh.push(file)
    }
    next.set(f.id, { phase: f.phase, errorNotified, sharedQuietError, failures, review })
    if (!prev) continue // 第一次看到:只记,不弹
    if (notifyError) notices.push({ kind: 'error', feed: f.id, vault: f.vault, error: f.error ?? '' })
    if (fresh.length) notices.push({ kind: 'failed', feed: f.id, vault: f.vault, failures: fresh, target: f.target })
    if (review > 0 && prev.review === 0) notices.push({ kind: 'review', feed: f.id, vault: f.vault, n: review })
    if (running(prev.phase) && f.phase === 'idle') notices.push({ kind: 'done', feed: f.id, vault: f.vault })
  }
  return { notices, memo: next }
}
