/**
 * 同步通知(智库同步第 1 步起读状态源,和左栏、面板、状态栏同一份):只在状态转移时弹,首次读到(启动 / 新出现的一路)不弹。
 *   - 一路进了「出错」:弹一次,说清哪个库、什么错
 *   - 一轮跑完多了没传上的文件:弹一次,说清是哪个文件、什么原因(一轮里陆续失败的攒到这轮结束再说,不刷屏)
 *   - 从没有到有「等你定」:弹一次
 *   - 一轮跑完(核对 / 同步 → 空闲):沿用「在线同步完成」那条(事件缺省关)
 * 远程服务那一路的通知按它的报告另弹(额度满 / 冲突副本 / 删除闸),这里跳过。
 * 状态源每秒都可能变:判定和记账放同一个纯函数,单测在 syncNotices.test.ts。
 */
import type { FollowedMove, SyncFailure, SyncFeedPhase, SyncFeedReport, SyncTarget } from '../../../shared/vaultSync'
import { vaultReviewCount } from '../../../shared/vaultSync'

export interface FeedMemo {
  /** Review and completion follow the original subscription, independent of v2-only polls. */
  phase?: SyncFeedPhase
  review?: number
  /** First sight of a loud error also counts as seen. */
  errorNotified: boolean
  retryEpisode: boolean
  failures: Set<string>
}

export type SyncNotice =
  | { kind: 'error'; feed: string; vault: SyncFeedReport['vault']; error: string; errorCode?: string }
  | { kind: 'failed'; feed: string; vault: SyncFeedReport['vault']; failures: SyncFailure[]; target: SyncTarget }
  | { kind: 'review'; feed: string; vault: SyncFeedReport['vault']; n: number }
  | { kind: 'done'; feed: string; vault: SyncFeedReport['vault'] }

const running = (p: SyncFeedPhase): boolean => p === 'checking' || p === 'transferring' || p === 'starting'

export function takeSyncNotices(memo: Map<string, FeedMemo> | null, feeds: SyncFeedReport[], errorsOnly = false): { notices: SyncNotice[]; memo: Map<string, FeedMemo> } {
  const next = new Map<string, FeedMemo>()
  const notices: SyncNotice[] = []
  for (const f of feeds) {
    if (f.engine === 'remote' || f.phase === 'off') continue
    const prev = memo?.get(f.id)
    const phase = errorsOnly ? prev?.phase : f.phase
    const review = errorsOnly ? prev?.review : vaultReviewCount(f)
    const active = running(f.phase)
    // Only a round explicitly deferred by Extend spans running polls. Older engines re-arm on phase changes.
    const retryEpisode = (active || f.phase === 'error') && !!(prev?.retryEpisode || f.errorQuiet)
    const loud = f.phase === 'error' && !f.errorQuiet
    const errorNotified = loud || (active && retryEpisode && !!prev?.errorNotified)
    // Extend knows when a retry actually ran. Polls during backoff never make a file eligible.
    const failures = new Set(active ? prev?.failures : undefined)
    const fresh: SyncFailure[] = []
    for (const file of f.failures) {
      if (file.quiet) {
        if (active) failures.delete(file.path)
        continue
      }
      if ((active && prev) || failures.has(file.path)) continue
      failures.add(file.path)
      if (prev && !prev.failures.has(file.path)) fresh.push(file)
    }
    next.set(f.id, { phase, errorNotified, retryEpisode, failures, review })
    if (!prev) continue // 第一次看到:只记,不弹
    // The feed builders use errorScope to keep file-only errors out of the round channel.
    if (loud && !prev.errorNotified) notices.push({ kind: 'error', feed: f.id, vault: f.vault, error: f.error ?? '', ...(f.errorCode ? { errorCode: f.errorCode } : {}) })
    if (fresh.length) notices.push({ kind: 'failed', feed: f.id, vault: f.vault, failures: fresh, target: f.target })
    if (errorsOnly) continue
    if (review && prev.review === 0) notices.push({ kind: 'review', feed: f.id, vault: f.vault, n: review })
    if (prev.phase && running(prev.phase) && f.phase === 'idle' && !f.failures.length && !f.failuresTotal && f.pendingChanges === 0) {
      notices.push({ kind: 'done', feed: f.id, vault: f.vault })
    }
  }
  return { notices, memo: next }
}

/**
 * 「旧同步已停」通知(Extend E3 legacyStop):**不走上面的变化检测** —— 启动时第一眼就是停旧也要说(那里首次只记不弹)。
 * delivered=false 时先认领(penzor:sync:legacyStopSeen),只有拿到 true 才投递一次;拿到 false = 别的窗口 / 进程说过了,
 * 本进程不再问;null(通道不在 / 调用失败)= 不投递、下次再试。同一 noticeId 正在认领或已处理过就不再调认领。
 * 完整模式(新同步在管,isFull)不认领也不投递:切到新同步后不再弹过时的「请更新」;不记 handled,模式退回时照常再判。
 */
export interface LegacyStopMemo { handled: Set<string>; inflight: Set<string> }

export const newLegacyStopMemo = (): LegacyStopMemo => ({ handled: new Set(), inflight: new Set() })

export async function takeLegacyStopNotice(
  memo: LegacyStopMemo,
  stop: { noticeId: string; delivered: boolean } | null,
  claim: (noticeId: string) => Promise<boolean | null>,
  deliver: (noticeId: string) => void,
  isFull: () => boolean = () => false,
): Promise<boolean> {
  if (!stop || stop.delivered || isFull()) return false
  const id = stop.noticeId
  if (memo.handled.has(id) || memo.inflight.has(id)) return false
  memo.inflight.add(id)
  let won: boolean | null = null
  try { won = await claim(id) } catch { won = null } finally { memo.inflight.delete(id) }
  if (won === null) return false
  memo.handled.add(id)
  if (!won) return false
  deliver(id)
  return true
}

/**
 * 应用内改名、云端已经自动跟过去的(review.decide.followed):一次动了好几个文件才说;单个文件、用户自己点的「跟过去」只进同步记录。
 * since = 这个窗口打开的时刻:之前就跟完的不补说。seen 由调用方留着,一处只说一次。
 */
export function takeFollowed(seen: Set<string>, moves: FollowedMove[], since: number): FollowedMove[] {
  return moves.filter((m) => {
    if (m.by !== 'app' || m.kind === 'file' || m.files <= 1 || m.at <= since || seen.has(m.id)) return false
    seen.add(m.id)
    return true
  })
}
