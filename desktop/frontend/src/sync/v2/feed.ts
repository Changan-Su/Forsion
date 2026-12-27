/**
 * 智库同步 v2 → 第 1 步的状态契约(契约 §3.11):一个绑定一个 feed,`id = vault:<bindingId>`,`engine:'content'`。
 * 数据来自只读的 `vaultsync:status`(不建会话、不扫盘)。纯函数,单测在 v2.test.ts。
 *
 * 归一化:
 *   没启用 → off;接手中(state takeover)→ checking;要汇总卡 / 要选 / 要回答改名 → paused(带 notice);
 *   phase checking / transferring / paused 原样;error 是没登录 → signed-out,连不上 → offline;
 *   只是有文件在失败退避(errorScope = files)→ idle(那几个在 failures 里),其余 → error。
 *   清单(等你定、进度、出错的文件)要 E 补上 U-2 的字段才有;没有时只报计数:
 *     等你定 → 一条不带路径的 differs(`ref.placeholder`),界面认它只写「N 篇等你定」,不画逐篇按钮。
 */
import type { SyncFailure, SyncFeedPhase, SyncFeedReport, SyncProgress, SyncReviewItem, SyncTarget } from '../../../../shared/vaultSync'
import type { BindingTargetView, DecideView, HeldRef, VaultSyncStatus } from './types'

type StatusBinding = VaultSyncStatus['bindings'][number]

/** 契约 U-2:E 补上以后 status 上会多出来的字段(都是可选,缺 = 老 E)。 */
export interface StatusBindingExtras {
  enabled?: boolean
  paused?: boolean
  progress?: SyncProgress | null
  review?: {
    differs?: Array<{ path: string; newer: 'local' | 'remote' | null; ref: HeldRef }>
    differsTotal?: number
    /** E-11:整份待定名单的指纹,「全部…」(resolveAll)要它 */
    differsToken?: string
    deletes?: { count: number; latched?: boolean; token: string; items: Array<{ path: string; side: 'cloud' | 'local' }> } | null
    moves?: { count: number } | null
    /** decideV1 才有;null = 没在跑,或还没和云端核对完(刚启动、引擎重建) */
    decide?: DecideView | null
  }
  failures?: SyncFailure[]
  failuresTotal?: number
  rateLimitedUntil?: number | null
}

const CONNECTION = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|network|offline|socket hang up/i

export const v2FeedId = (bindingId: string): string => `vault:${bindingId}`

const REMOTE_TARGET: Record<string, SyncTarget> = { dropbox: 'dropbox', webdav: 'webdav', s3: 's3', folder: 'folder', gdrive: 'gdrive' }
export function v2Target(t: BindingTargetView): SyncTarget {
  return t.kind === 'penzor' ? 'penzor' : REMOTE_TARGET[t.backend] ?? 'other'
}

/** Extend 报的 error 只是因为有文件在失败退避、不是整路出错:那几个文件在 failures 里,这一路照常(契约:单个文件的失败不把 feed 打成 error,
 *  否则一件事会弹两条通知)。新 Extend 给 errorScope;老的没有,只能拿报错原文比 —— 它的失败条目没带码时 code 就是报错原文
 *  (bindingReview 的 code ?? reason),带了码的(EACCES 之类)比不上,照旧当整路出错。 */
function fileOnlyError(b: StatusBinding & StatusBindingExtras): boolean {
  const st = b.status, err = st.error
  if (!err) return false
  if (st.errorScope) return st.errorScope === 'files'
  return (b.failures ?? []).some((f) => f.reason === 'failed' && f.code === err)
}

/** 等用户定的文件数。引擎给的 toDecide 优先;没有就从 decide 里数。都没有 = null。 */
export function decideCounts(b: Pick<StatusBinding, 'status'> & StatusBindingExtras): { total: number; aside: number; newcomers: number } | null {
  if (b.status.toDecide) return b.status.toDecide
  const d = b.review?.decide
  if (!d) return null
  const sets = [...d.moved.flatMap((g) => [g.sure, g.maybe]), d.missing, d.cloudGone].filter((s) => !!s)
  return { total: sets.reduce((n, s) => n + s.count, 0), aside: sets.reduce((n, s) => n + s.aside, 0), newcomers: d.newcomersTotal }
}

/** 引擎还没核对完:这时报不出 toDecide,不能当成「没有要定的」。两种样子:这次启动一轮都没跑过(lastSyncAt 空,
 *  上次留下的可能还没从盘上读出来);或手里已经带着上次留下的删除或移动。启动后每个库都会补一轮,只手动的也补。 */
export function recheckingDecisions(b: StatusBinding & StatusBindingExtras): boolean {
  return b.enabled !== false && !b.status.toDecide && b.review?.decide === null && (b.status.lastSyncAt === null || !!(b.review.deletes?.count || b.review.moves?.count))
}

/** 有决定正在做(进度条在走)。 */
export function decisionsWorking(b: StatusBindingExtras): boolean {
  const d = b.review?.decide
  return !!d && [...d.moved.flatMap((g) => [g.sure, g.maybe]), d.missing, d.cloudGone].some((s) => !!s?.working)
}

/** decideV1:等用户定的只从 review.decide 算。review.deletes / deletesPending 是同一批文件,一起算会数两遍。 */
export function v2Feed(b: StatusBinding & StatusBindingExtras, decideV1 = false): SyncFeedReport {
  const id = v2FeedId(b.id)
  const st = b.status
  const err = st.error ?? null
  let phase: SyncFeedPhase
  if (b.enabled === false) phase = 'off'
  else if (b.state === 'takeover') phase = 'checking'
  else if (b.state === 'needs-card' || b.state === 'needs-choice' || b.state === 'needs-rename-answer') phase = 'paused'
  else if (st.phase === 'checking' || st.phase === 'transferring' || st.phase === 'paused' || st.phase === 'idle') phase = st.phase
  else if (err === 'not_signed_in') phase = 'signed-out'
  else if (err && CONNECTION.test(err)) phase = 'offline'
  // 没登录 / 连不上先认(和 contentFeed 同序):文件退避的判断只把「其余 → error」那一档降成 idle
  else if (fileOnlyError(b)) phase = 'idle'
  else phase = 'error'
  if (decideV1 && phase === 'idle' && recheckingDecisions(b)) phase = 'checking' // 不写「已同步」
  const review: SyncReviewItem[] = []
  const differs = b.review?.differs
  if (differs) {
    for (const d of differs) review.push({ kind: 'differs', path: d.path, newer: d.newer === 'remote' ? 'cloud' : d.newer, ref: { feed: id, bindingId: b.id, held: d.ref } })
    // 列出来的少于总数:剩下的算一条不带路径的(界面写「还有 N 篇」)
    const rest = (b.review?.differsTotal ?? differs.length) - differs.length
    for (let i = 0; i < rest; i++) review.push({ kind: 'differs', path: '', newer: null, ref: { feed: id, bindingId: b.id, placeholder: true } })
  } else {
    for (let i = 0; i < st.held; i++) review.push({ kind: 'differs', path: '', newer: null, ref: { feed: id, bindingId: b.id, placeholder: true } })
  }
  const decide = decideV1 ? decideCounts(b) : null
  let setAside: SyncFeedReport['setAside']
  if (decide) {
    const d = b.review?.decide
    const open = decide.total > decide.aside
    if (open || decide.newcomers > 0) {
      const missing = d?.missing?.count ?? 0, cloudGone = d?.cloudGone?.count ?? 0
      review.push({ kind: 'decide', count: open ? decide.total : decide.newcomers, files: open, moved: d ? Math.max(0, decide.total - missing - cloudGone) : 0, missing, cloudGone, newcomers: decide.newcomers, ref: { feed: id, bindingId: b.id } })
    } else if (decide.aside > 0) setAside = { count: decide.aside, blocksDeletes: !!d?.missing?.latched }
  }
  const dels = decideV1 ? null : b.review?.deletes
  if (decideV1) { /* 上面已经算过 */ }
  else if (dels && dels.count > 0) review.push({ kind: 'deletes', count: dels.count, items: dels.items, canRestore: true, accountWide: false, ref: { feed: id, bindingId: b.id, token: dels.token } })
  else if (!dels && st.deletesPending > 0) review.push({ kind: 'deletes', count: st.deletesPending, items: [], canRestore: true, accountWide: false, ref: { feed: id, bindingId: b.id } })
  const failures = (b.failures ?? []).map((f) => ({
    path: f.path, reason: f.reason,
    ...(f.code ? { code: f.code } : {}),
    ...(f.retryAt !== undefined ? { retryAt: f.retryAt } : {}),
    ...(f.size !== undefined ? { size: f.size } : {}),
    ...(f.maxBytes !== undefined ? { maxBytes: f.maxBytes } : {}),
    ...(f.quiet === true ? { quiet: true } : {}),
  }))
  const failuresTotal = Math.max(st.failures, b.failuresTotal ?? 0)
  return {
    id,
    engine: 'content',
    vault: { root: b.root, side: 'local' },
    target: v2Target(b.target),
    scope: b.scope.mode === 'all' ? { kind: 'vault' } : { kind: 'items', count: b.scope.items.length },
    phase,
    progress: b.progress ?? null,
    lastSyncAt: st.lastSyncAt,
    pendingChanges: st.pendingChanges,
    rateLimitedUntil: b.rateLimitedUntil ?? null,
    review,
    ...(setAside ? { setAside } : {}),
    failures,
    ...(failuresTotal > failures.length ? { failuresTotal } : {}),
    error: phase === 'error' || phase === 'signed-out' ? err ?? st.reason ?? 'error' : null,
    ...(phase === 'error' && (st.errorCode || st.errorClass) ? { errorCode: st.errorCode || st.errorClass } : {}),
    ...(st.errorQuiet === true ? { errorQuiet: true } : {}),
    canSyncNow: phase !== 'off' && phase !== 'paused' && b.state === 'active',
    ...(st.notice ? { notice: st.notice } : {}),
  }
}

/** 一条 differs 是不是 U-2 之前的占位(没有路径,处理不了)。 */
export const isPlaceholderReview = (r: SyncReviewItem): boolean => r.kind === 'differs' && !!(r.ref as { placeholder?: boolean }).placeholder

/** status → feeds。compat / 读不到 → 空(兼容模式下状态由第 1 步的老几路报)。 */
export function v2Feeds(s: VaultSyncStatus | null): SyncFeedReport[] {
  if (!s || s.mode !== 'full') return []
  return s.bindings.map((b) => v2Feed(b as StatusBinding & StatusBindingExtras, s.decideV1 === true))
}

/** v2 接管着的本机库根(启用的、主绑定):旧条目同步那一路的 feed 对这些根不再算(接手后旧引擎不为它起来,注册表里可能还留着)。 */
export function v2Roots(s: VaultSyncStatus | null): Set<string> {
  const out = new Set<string>()
  if (!s || s.mode !== 'full') return out
  for (const b of s.bindings as Array<StatusBinding & StatusBindingExtras>) if (b.enabled !== false && (b.role ?? 'primary') === 'primary') out.add(b.root)
  return out
}
