/**
 * Forsion 托管额度在账号菜单、Chat View 提示条和 run 收尾检查之间的轻量同步接缝。
 * token 始终留在宿主；渲染层只接收 `/api/token-quota/my` 的视图结果。
 */

export interface AccountQuotaView {
  dailyLimit: number
  dailyUsed?: number
  dailyRemaining?: number
  dailyPercent?: number
  weeklyLimit: number
  weeklyUsed?: number
  weeklyRemaining?: number
  weeklyPercent?: number
  weeklyResetAt?: string
  /** 单轮生成预支的上限占周期额度的百分比。旧服务端没有此字段。 */
  runOverdraftPercent?: number
  /** 当前会员档**能用**的重置卡张数(分档卡上线后服务端按档算;旧服务端 = 全部张数)。按钮和主数字只看它。 */
  resetCards?: number
  /** 各卡型**持有**张数(2026-12 分档重置卡起;旧服务端没有 / null = 只显示 resetCards,不画分档行)。 */
  resetCardsByType?: Partial<Record<string, number>> | null
  /** 当前会员档能用的卡型(服务端较新版本才有;null / 没有 = 不知道,从 resetCards 与 resetCardsByType 反推)。 */
  resetCardUsableTypes?: string[] | null
  /** 额度用完后用积分继续(用户手动开,缺省关;2026-11-13 起服务端真按它扣积分,之前恒 false)。 */
  pointsAutoDeduct?: boolean
  /** 积分余额(2026-11-13 起随额度视图下发;旧服务端没有 = 不知道,别当 0)。 */
  pointsBalance?: number
  /** 这个账号能用的模型倍率上限,-1 = 不限(2026-11-13 起;旧服务端没有 = 不知道,不标任何模型)。 */
  modelMultiplierCap?: number
  /** 限时开放中、开放给的档位含这个账号的模型(2026-11-15 起;旧服务端没有 = 没有开放)。 */
  modelTrials?: ModelTrialView[]
  /** 后台额度(Super Agent / 自动化用云端默认后台模型时;2026-09-24 起服务端才下发,旧服务端无此字段)。 */
  background?: BackgroundQuotaView
}

/**
 * 后台额度:主额度之外额外一桶(限额 × sharePercent + 本期从主额度转入的量),只收「后台智能体 × 云端默认后台模型」的用量。
 * 字段口径同主额度:-1 = 不限,percent = 已用百分比。modelId = 计入的那个模型;null = 服务端没配,桶不生效。
 */
export interface BackgroundQuotaView {
  sharePercent?: number
  dailyLimit: number
  dailyUsed?: number
  dailyRemaining?: number
  dailyPercent?: number
  weeklyLimit: number
  weeklyUsed?: number
  weeklyRemaining?: number
  weeklyPercent?: number
  /** 用尽后改用主额度继续(缺省 false = 用这个模型的 Super Agent / 自动化暂停) */
  autoMain?: boolean
  modelId?: string | null
}

export type QuotaAdvisory = {
  period: 'daily' | 'weekly'
  /** 未取整的剩余百分比，用于准确跨越 15 / 10 / 5 / 0 阈值。 */
  remainingPercent: number
  /** 0 是耗尽态；其余值是当前所在的提醒档位。 */
  threshold: 0 | 5 | 10 | 15
  exhausted: boolean
  critical: boolean
}

/**
 * 写操作(用卡 / 转入 / 开关)的回包只带部分额度视图:auto-deduct 不含 resetCards / pointsBalance,用卡另给 resetCards。
 * 回包里没有的字段留旧值,有的覆盖 —— 各处都照这个合并,别再「展开回包 + 手补一个字段」把别的新字段丢掉。
 */
export function mergeQuotaView(prev: AccountQuotaView | null | undefined, patch: Partial<AccountQuotaView> | null | undefined, extra: Partial<AccountQuotaView> = {}): AccountQuotaView {
  const out: Record<string, unknown> = { ...(prev || {}) }
  for (const source of [patch || {}, extra]) {
    for (const [key, value] of Object.entries(source)) if (value !== undefined) out[key] = value
  }
  return out as unknown as AccountQuotaView
}

/** 积分余额:不是有限数 = 不知道(旧服务端 / 读失败),返回 null,调用方别把它当 0 去提示充值。 */
export function pointsBalanceOf(quota: AccountQuotaView | null | undefined): number | null {
  const n = quota?.pointsBalance
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : null
}

export const ACCOUNT_QUOTA_EVENT = 'tangu:account-quota'

/** 同步所有已挂载的账号额度 UI；只传无凭证的服务端视图。 */
let latestQuotaRevision = 0
let quotaTransitioning = false

let latestPublishedQuota: AccountQuotaView | null = null

export function publishAccountQuota(quota: AccountQuotaView | null, revision = pointsReadToken()): void {
  if (quota && (quotaTransitioning || revision < latestQuotaRevision)) return
  latestQuotaRevision = revision
  latestPublishedQuota = quota
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<AccountQuotaView | null>(ACCOUNT_QUOTA_EVENT, { detail: quota }))
}

/**
 * 读额度的序号 = 发出 GET 前取的 pointsReadToken()。发出之后已有更新的结果发布过(用卡回包、别处更晚发出的读取)= 这份是旧的,
 * 别拿它覆盖界面或再发布:用卡前发出、用卡后才到的 GET 会把已经用掉的卡加回来。
 */
export function isStaleQuotaRead(token: number): boolean { return token < latestQuotaRevision }
/** 最近一次发布的额度视图(旧读取被丢弃时,界面改用它)。 */
export function latestAccountQuota(): AccountQuotaView | null { return latestPublishedQuota }

export function subscribeAccountQuota(listener: (quota: AccountQuotaView | null) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onQuota = (event: Event): void => listener((event as CustomEvent<AccountQuotaView | null>).detail)
  window.addEventListener(ACCOUNT_QUOTA_EVENT, onQuota)
  return () => window.removeEventListener(ACCOUNT_QUOTA_EVENT, onQuota)
}

export function remainingPercent(
  limitValue: unknown,
  remainingValue: unknown,
  usedPercentValue: unknown,
): number | null {
  // null / 空串按缺失算:Number(null) === 0 会把「没给 remaining」当成剩 0、走不到下面的已用百分比回退(与 Extend quota.ts 的 toNum 同口径)
  const num = (v: unknown): number => (v == null || v === '' ? NaN : Number(v))
  const limit = num(limitValue)
  if (!Number.isFinite(limit) || limit < 0) return null // -1 = unlimited
  if (limit === 0) return 0
  const remaining = num(remainingValue)
  if (Number.isFinite(remaining)) return Math.max(0, Math.min(100, (remaining / limit) * 100))
  // 兼容只返回旧 percent 字段的宿主；percent 的语义是「已用」。
  const usedPercent = Number(usedPercentValue)
  if (!Number.isFinite(usedPercent)) return null
  return Math.max(0, Math.min(100, 100 - usedPercent))
}

/**
 * 剩余百分比的**唯一**显示口径(2026-09-28,个人中心盘点 C4:同一个数原来四种算法,剩 0.4% 时有的写 0%、有的写 <1%):
 * 向下取整、夹到 0–100;还有剩余但不足 1% 写「<1%」;null(不限)写 unlimited。
 * 头像菜单、提醒条、用卡前后对比、Muse 页、Extend 的额度页与网页个人中心都照此显示,别再各算各的。
 */
export function formatRemaining(pct: number | null, unlimited: string): string {
  if (pct === null) return unlimited
  const floor = Math.max(0, Math.min(100, Math.floor(pct)))
  return pct > 0 && floor === 0 ? '<1%' : `${floor}%`
}

export function quotaOverdraftFor(quota: AccountQuotaView | null | undefined, period: QuotaAdvisory['period']) {
  const percent = quota?.runOverdraftPercent
  const limit = period === 'daily' ? quota?.dailyLimit : quota?.weeklyLimit
  const used = period === 'daily' ? quota?.dailyUsed : quota?.weeklyUsed
  if (percent == null || !Number.isFinite(percent) || percent <= 0 || percent > 100 || limit == null || !(limit > 0)) return null
  const allowance = limit * percent / 100
  const borrowed = used != null && Number.isFinite(used) ? Math.max(0, used - limit) : 0
  const capped = used != null && used >= limit + allowance
  return { percent, allowance, borrowed, capped }
}

/**
 * 今日和本周任一周期都会成为真实用量闸；选择剩余比例更低的那一个提醒。
 * 阈值用精确 remaining / limit 判定，不依赖服务端四舍五入后的 used percent。
 */
export function quotaAdvisoryFor(quota: AccountQuotaView | null | undefined): QuotaAdvisory | null {
  if (!quota) return null
  const candidates = [
    { period: 'daily' as const, pct: remainingPercent(quota.dailyLimit, quota.dailyRemaining, quota.dailyPercent) },
    { period: 'weekly' as const, pct: remainingPercent(quota.weeklyLimit, quota.weeklyRemaining, quota.weeklyPercent) },
  ].filter((item): item is { period: 'daily' | 'weekly'; pct: number } => item.pct !== null)
  if (!candidates.length) return null
  const graceRemaining = (period: QuotaAdvisory['period']): number => {
    const overdraft = quotaOverdraftFor(quota, period)
    if (!overdraft) return Infinity
    return overdraft.capped ? 0 : overdraft.allowance - overdraft.borrowed
  }
  candidates.sort((a, b) => {
    if (a.pct !== 0 || b.pct !== 0) return a.pct - b.pct
    const left = graceRemaining(a.period)
    const right = graceRemaining(b.period)
    return left === right ? 0 : left - right
  })
  const tightest = candidates[0]
  const threshold = tightest.pct <= 0 ? 0
    : tightest.pct <= 5 ? 5
      : tightest.pct <= 10 ? 10
        : tightest.pct <= 15 ? 15
          : null
  if (threshold === null) return null
  return {
    period: tightest.period,
    remainingPercent: tightest.pct,
    threshold,
    exhausted: threshold === 0,
    critical: threshold === 0 || threshold === 5,
  }
}

/**
 * 后台额度提醒:桶生效(有计入模型)且本期真的用过才提醒 —— 从没让 Muse 跑过云端默认模型的人,
 * 不该被一条「后台额度已用尽」吓到(份额被 admin 调成 0 时上限就是 0)。
 */
export function backgroundAdvisoryFor(quota: AccountQuotaView | null | undefined): QuotaAdvisory | null {
  const bg = quota?.background
  if (!bg?.modelId) return null
  if (!(Number(bg.dailyUsed) > 0 || Number(bg.weeklyUsed) > 0)) return null
  return quotaAdvisoryFor(bg)
}

/** 聊天框只有一个提醒位:剩余比例更低的那条赢,打平时主额度优先(那是用户自己的对话)。 */
export function pickQuotaAdvisory(
  main: QuotaAdvisory | null,
  background: QuotaAdvisory | null,
): { advisory: QuotaAdvisory; bucket: 'main' | 'background' } | null {
  if (main && (!background || main.remainingPercent <= background.remainingPercent)) return { advisory: main, bucket: 'main' }
  return background ? { advisory: background, bucket: 'background' } : null
}

// ── 「用积分继续」开关的读写代数(2026-11-13)──────────────────────────────────────────────
/**
 * 旧额度回包不能覆盖最近一次确认的积分开关。确认可以来自本窗口的写入，也可以来自设置窗口修改之后的一次读取。
 * 每次请求发出前取序号。请求发出之后若发生写入或较新的读取已完成，就沿用已确认的值。
 * 放在这里(而不是写开关的模块里):账号菜单(宿主)与提醒条 / run 收尾(Tangu 界面)都要用,这是两边共用的额度接缝。
 */
let pointsSequence = 0
let pointsWriteGen = 0
let pointsConfirmedGen = 0
let pointsConfirmed: boolean | undefined
export function pointsReadToken(): number { return ++pointsSequence }
export function isCurrentPointsRead(token: number): boolean { return token > pointsWriteGen && token >= pointsConfirmedGen }
export function reconcilePointsRead<T extends Partial<AccountQuotaView> | null | undefined>(view: T, token: number): T {
  if (!view) return view
  if (!isCurrentPointsRead(token)) return pointsConfirmed === undefined ? view : { ...view, pointsAutoDeduct: pointsConfirmed }
  if (typeof view.pointsAutoDeduct === 'boolean') {
    pointsConfirmed = view.pointsAutoDeduct
    pointsConfirmedGen = token
  }
  return view
}
/** 写开关开始:之前发出的读取都算旧的,已确认值作废。 */
export function beginPointsWrite(): void { pointsWriteGen = ++pointsSequence; pointsConfirmed = undefined }
/** 写开关得到服务端回包:记下它说的值;写期间发出的读取也算旧的。 */
export function confirmPointsWrite(value: boolean): void { pointsWriteGen = ++pointsSequence; pointsConfirmed = value }
/** 仅测试用(换号时由 resetAccountQuotaScope 一并清)。 */
export function resetPointsWriteState(): void { beginPointsWrite(); pointsConfirmedGen = 0 }

// 按账号记住这一段积分续用已提醒，同一账号切会话或重启后也不重复。
const pointsNoticeKey = 'tangu:points-continuation-notice:'
const pointsNotices = new Map<string | null, string>()
const BEIJING = 8 * 3600e3
const DAY = 86400e3

/** weeklyResetAt 是北京日历日 YYYY-MM-DD:手工拆,不过 new Date(str)(按 UTC 解析,西时区会差一天)。 */
export function weeklyResetTime(d?: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '')
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - BEIJING) : null
}

/** 托管额度按北京时间 0 点换日。 */
export const msToDailyReset = (now: number): number => DAY - ((now + BEIJING) % DAY)

/**
 * 额度节奏(2026-12-13 用户定,对标 Claude 用量页的时间刻度):这个周期走到了哪(elapsed),按现在的速度会不会在重置前用完。
 * 匀速点 = elapsed;已用越过它就是用得偏快。runOutAt 只在「明显偏快且会在重置前用完」时给,别为一点抖动吓人:
 * 周期过了 4% 以上、已用比匀速多 3 个百分点以上、线性外推的用完时刻早于重置。
 */
export interface QuotaPace {
  /** 周期已流逝的比例 0–1 */
  elapsed: number
  /** 已用比例 0–1 */
  used: number
  /** 周期总长(ms),用来写「现在:第 n 天 / 共 7 天」 */
  span: number
  /** 已流逝的毫秒数 */
  elapsedMs: number
  /** 重置时刻 */
  end: number
  /** 照现在的速度用完的时刻;没偏快或到重置都用不完 = null */
  runOutAt: number | null
}

export function quotaPace(usedPercent: number | null | undefined, end: number | null | undefined, span: number, now = Date.now()): QuotaPace | null {
  if (usedPercent == null || !Number.isFinite(usedPercent) || end == null || !Number.isFinite(end) || !(span > 0)) return null
  const start = end - span
  const elapsedMs = Math.max(0, Math.min(span, now - start))
  const elapsed = elapsedMs / span
  const used = Math.max(0, Math.min(1, usedPercent / 100))
  let runOutAt: number | null = null
  if (elapsed > 0.04 && used - elapsed > 0.03 + 1e-9 && used < 1) {
    const at = now + (1 - used) / (used / elapsedMs)
    if (at < end) runOutAt = at
  }
  return { elapsed, used, span, elapsedMs, end, runOutAt }
}

/** 几条额度里最紧的那条偏快的(最早用完);都没偏快 = null。 */
export function tightestPace<T extends { pace: QuotaPace | null }>(rows: T[]): (T & { pace: QuotaPace & { runOutAt: number } }) | null {
  let best: (T & { pace: QuotaPace & { runOutAt: number } }) | null = null
  for (const r of rows) {
    const at = r.pace?.runOutAt
    if (at != null && (!best || at < best.pace.runOutAt)) best = r as T & { pace: QuotaPace & { runOutAt: number } }
  }
  return best
}

export const QUOTA_DAY_MS = DAY

export function pointsContinuationPeriod(quota: AccountQuotaView, now = Date.now()): string {
  if (remainingPercent(quota.weeklyLimit, quota.weeklyRemaining, quota.weeklyPercent) === 0) {
    return `weekly:${quota.weeklyResetAt ?? ''}`
  }
  return `daily:${now + msToDailyReset(now)}`
}

export function claimPointsContinuationNotice(account: string | null, period: string): boolean {
  if (account) {
    try {
      const key = pointsNoticeKey + account
      if (localStorage.getItem(key) === period) return false
      localStorage.setItem(key, period)
      return true
    } catch { /* 存储不可用时在本次登录内去重。 */ }
  }
  if (pointsNotices.get(account) === period) return false
  pointsNotices.set(account, period)
  return true
}

export function clearPointsContinuationNotice(account: string | null): void {
  pointsNotices.delete(account)
  if (account) {
    try { localStorage.removeItem(pointsNoticeKey + account) } catch { /* 存储不可用。 */ }
  }
}

// ── 账号作用域(换号 / 登出)─────────────────────────────────────────────────────────────────
/**
 * 额度相关的模块级状态都按账号算:开关已确认值、读写代数、倍率上限、写入在途 / 不确定。
 * 换号信号沿用宿主现成的 onAuthChanged(appStore 那条处理里调 resetAccountQuotaScope),这里只负责推进账号代数、
 * 清掉开关状态、广播 null(= 不知道),并通知订阅者(上限读法、写开关模块)按新账号重来。
 * 发请求前记下 accountQuotaEpoch(),回来时变了就整个丢弃 —— A 的晚到回包别落到 B 头上。
 */
export const ACCOUNT_QUOTA_SCOPE_EVENT = 'tangu:account-quota-scope'
let accountEpoch = 0
export function accountQuotaEpoch(): number { return accountEpoch }
export function resetAccountQuotaScope(transitioning = false): void {
  quotaTransitioning = transitioning
  accountEpoch++
  pointsNotices.clear()
  resetPointsWriteState()
  seenTrials = {}
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(ACCOUNT_QUOTA_SCOPE_EVENT))
  publishAccountQuota(null)
}
export function subscribeAccountQuotaScope(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(ACCOUNT_QUOTA_SCOPE_EVENT, listener)
  return () => window.removeEventListener(ACCOUNT_QUOTA_SCOPE_EVENT, listener)
}

// ── 模型倍率门槛(2026-11-13)───────────────────────────────────────────────────────────────
/**
 * 每档会员只能用倍率不高于上限的 Forsion 云端模型,严格大于才用不了。上限 = 额度视图的 modelMultiplierCap(-1 = 不限)。
 * 拿不到(没登录 / 老扩展 / 旧服务端 / 读失败)= 不知道,一个都不标 —— 读失败不能把整张模型表锁死。
 * 用户自己接的模型没有 multiplier,天然不受影响。
 */
export function modelMultiplierCapOf(quota: AccountQuotaView | null | undefined): number | null {
  const cap = quota?.modelMultiplierCap
  return typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 ? cap : null
}

/**
 * 限时开放(2026-11-15):后台把倍率超上限的模型临时开给某档及以上,服务端在额度视图里列出「对这个账号正开放着的」。
 * 模型 id → 到期时间(毫秒)。没下发 / 读失败 = 没有开放,照常按上限锁(收紧那侧)。到点由界面自己翻回锁住(见 useModelTrialClock)。
 */
export interface ModelTrialView { modelId: string; endsAt: string }
export type ModelTrials = Readonly<Record<string, number>>
const NO_TRIALS: ModelTrials = Object.freeze({})
/** 见过的开放(模型 id → 到期毫秒):开放刚结束时报错卡要说「限时体验已于 … 结束」,那时额度视图里已经没有它了。换号清空。 */
let seenTrials: Record<string, number> = {}
export function modelTrialsOf(quota: AccountQuotaView | null | undefined): ModelTrials {
  const list = quota?.modelTrials
  if (!Array.isArray(list) || !list.length) return NO_TRIALS
  const out: Record<string, number> = {}
  for (const x of list) {
    const at = typeof x?.endsAt === 'string' ? Date.parse(x.endsAt) : NaN
    if (typeof x?.modelId === 'string' && x.modelId && Number.isFinite(at)) { out[x.modelId] = at; seenTrials[x.modelId] = at }
  }
  return out
}
/** 这个模型的限时开放结束了几天以内(默认 7 天)就给结束时间,否则 null。只认这台机器这次登录里见过的开放。 */
export function recentlyEndedTrial(modelId: string | null | undefined, now = Date.now(), withinMs = 7 * 86_400_000): number | null {
  const at = modelId ? seenTrials[modelId] : undefined
  return typeof at === 'number' && at <= now && now - at <= withinMs ? at : null
}

/** 倍率超过上限、而且没有正开放着的限时体验 = 用不了。服务端同一口径(modelTierGate:严格大于、开放中放行)。 */
export function isModelTierLocked(
  model: { id?: string; multiplier?: number | null; source?: string } | null | undefined,
  cap: number | null | undefined,
  trials: ModelTrials = NO_TRIALS,
  now = Date.now(),
): boolean {
  if (!model || typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0) return false
  if (model.source && model.source !== 'forsion') return false
  if (!(typeof model.multiplier === 'number' && Number.isFinite(model.multiplier) && model.multiplier > cap)) return false
  return trialEndsAt(model, cap, trials, now) == null
}

/** 限时开放真把这个模型解锁了(倍率 > 上限、正开放着)→ 到期毫秒;否则 null。选择器据它在第二行标「[限时] 至 …」。 */
export function trialEndsAt(
  model: { id?: string; multiplier?: number | null; source?: string } | null | undefined,
  cap: number | null | undefined,
  trials: ModelTrials = NO_TRIALS,
  now = Date.now(),
): number | null {
  if (!model?.id || typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0) return null
  if (model.source && model.source !== 'forsion') return null
  if (!(typeof model.multiplier === 'number' && Number.isFinite(model.multiplier) && model.multiplier > cap)) return null
  const at = trials[model.id]
  return typeof at === 'number' && now < at ? at : null
}

/** 旧版客户端看的「限时 Trial」标签(服务端补在 /brain/models 的 tags 里,kind: 'trial'):新版自己在第二行画,不显示它。 */
export function visibleModelTags<T extends { text: string }>(tags: readonly T[] | null | undefined): T[] {
  return (tags || []).filter((tag) => (tag as { kind?: unknown }).kind !== 'trial')
}

/**
 * 服务端拦下用不了的模型:主链路 SSE `{ t:'error', status:403, message:'model_tier_locked', detail }`,引擎把它变成 run 错误串
 * `model_tier_locked`;HTTP 403 那条路(非流式 / 补全)到这里是整段 JSON 回包。两种都不锚定地认这个码。
 * 文案键 chat.err.tierLocked / tierLockedBare 在 i18n.tsx 的主字典里(宿主与 Tangu 界面包都要用)。
 */
export const TIER_LOCKED_RE = /model_tier_locked/i

export function isTierLockedError(raw: string | null | undefined): boolean {
  return !!raw && TIER_LOCKED_RE.test(raw)
}

/** 回包里带了 modelName 就用它(HTTP 403 的 JSON);只有裸码时返回 ''。 */
export function tierLockedModelName(raw: string): string {
  const start = raw.indexOf('{')
  if (start < 0) return ''
  try {
    const body = JSON.parse(raw.slice(start))
    const name = body?.modelName ?? body?.detail?.modelName
    return typeof name === 'string' ? name.trim() : ''
  } catch { return '' }
}

/** 服务端那句「限时体验已结束」(SSE 的人话,中英两半都认):提前结束时客户端记着的到期还在以后,只能靠它认出来 */
const TRIAL_ENDED_RE = /限时体验已结束|free trial of .+ has ended/i

/** HTTP 403 的 JSON 回包里服务端给的开放结束时刻(毫秒);没有 = null。比本机见过的到期准(后台可能提前结束了) */
export function trialEndedAtOf(raw: string | null | undefined): number | null {
  const start = raw ? raw.indexOf('{') : -1
  if (start < 0) return null
  try {
    const body = JSON.parse(raw!.slice(start))
    const at = Date.parse(body?.trialEndedAt ?? body?.detail?.trialEndedAt)
    return Number.isFinite(at) ? at : null
  } catch { return null }
}

/**
 * 人话:有模型名说名字,没有就说「这个模型」。fallbackName = 调用方确认过「确实还锁着」的那个模型的显示名。
 * trialEndedDate = 这个模型的限时开放刚结束(recentlyEndedTrial, 日期走 format/time 的 formatDate):有名字时改说「限时体验已于 {date} 结束」。
 */
export function tierLockedText(raw: string, t: (key: string, vars?: Record<string, string>) => string, fallbackName = '', trialEndedDate = ''): string {
  const model = tierLockedModelName(raw) || fallbackName
  if (model && trialEndedDate) return t('chat.err.trialEnded', { model, date: trialEndedDate })
  if (model && TRIAL_ENDED_RE.test(raw)) return t('chat.err.trialEndedBare', { model }) // 服务端说结束了,但不知道哪天
  return model ? t('chat.err.tierLocked', { model }) : t('chat.err.tierLockedBare')
}

/**
 * 分档重置卡(2026-12):超级卡(`reset_card`)能重置任何档;Plus / Pro / Max / Ultra 卡只能重置同档和低档账号。
 * 用卡一律不带 cardType,服务端自动挑「能用的里档位最低」的那张,超级卡最后用。
 */
export const RESET_CARD_TYPES = ['reset_card', 'reset_card_plus', 'reset_card_pro', 'reset_card_max', 'reset_card_ultra'] as const
export type ResetCardType = typeof RESET_CARD_TYPES[number]

export function isResetCardType(value: unknown): value is ResetCardType {
  return typeof value === 'string' && (RESET_CARD_TYPES as readonly string[]).includes(value)
}

export interface ResetCardHolding {
  type: ResetCardType
  count: number
  /** false = 当前会员档用不了;null = 推不出来(不画灰)。 */
  usable: boolean | null
}

/**
 * 持有的卡型,只列张数 > 0 的,按超级、Plus、Pro、Max、Ultra 排。`resetCardsByType` 缺失 / 不是对象 → null(旧服务端,照旧只显示 resetCards)。
 * 哪些卡型当前档用不了,不靠客户端读会员档(提醒条拿不到,读不到时服务端也是拒绝):服务端的 resetCards = 能用的张数,
 * 用不了的一定是档位最低的那几种分档卡,所以从低往高累加,恰好凑够「持有 − 能用」的那一段就是用不了的;凑不齐 = 推不出来,不画灰。
 */
export function resetCardHoldings(quota: Pick<AccountQuotaView, 'resetCards' | 'resetCardsByType' | 'resetCardUsableTypes'> | null | undefined): ResetCardHolding[] | null {
  const byType = quota?.resetCardsByType
  if (!byType || typeof byType !== 'object') return null
  const held = RESET_CARD_TYPES
    .map((type) => ({ type, count: Math.max(0, Math.floor(Number(byType[type]) || 0)) }))
    .filter((row) => row.count > 0)
  // 服务端直接给了能用的卡型:按数组原样判(空数组 = 全部用不了,超级卡也一样)
  const usableTypes = quota?.resetCardUsableTypes
  if (Array.isArray(usableTypes)) return held.map((row) => ({ ...row, usable: usableTypes.includes(row.type) }))
  const total = held.reduce((sum, row) => sum + row.count, 0)
  const usableTotal = Number(quota?.resetCards)
  const unusable = Number.isFinite(usableTotal) ? total - Math.max(0, usableTotal) : NaN
  let cut = -1 // held 里下标 1..cut 的分档卡用不了(下标 0 若是超级卡永远能用)
  if (unusable === 0) cut = 0
  else if (unusable > 0) {
    let acc = 0
    for (let i = 0; i < held.length; i++) {
      if (held[i].type === 'reset_card') continue
      acc += held[i].count
      if (acc === unusable) { cut = i + 1; break }
      if (acc > unusable) break
    }
  }
  return held.map((row, i) => ({
    ...row,
    usable: row.type === 'reset_card' ? true : cut < 0 ? null : i >= cut,
  }))
}

type ResetCardUseResponse = { status: number; json: any } | undefined

/**
 * 发起用卡(不带 cardType,服务端自动挑)。回 quota_not_initialized(这个账号还没建额度行)时先 GET 一次额度
 * (服务端读额度时会建好这一行)再重试一次;还失败就把这次的回包交给调用方提示。
 */
export async function requestResetCardUse(entry: string): Promise<ResetCardUseResponse> {
  const use = window.tangu?.accountUseResetCard
  if (!use) return undefined
  const first = await use('both', entry)
  if (first?.json?.error !== 'quota_not_initialized' || !window.tangu?.accountQuota) return first
  await window.tangu.accountQuota().catch(() => undefined)
  return use('both', entry)
}

export interface SettledResetCardUse {
  quota: AccountQuotaView
  /** false = 用卡后的额度不知道(回包没带、重读也失败):只提示用卡成功,别播「恢复了」的进度。 */
  progressKnown: boolean
}

/**
 * 用卡成功回包 → 用卡后的额度视图。回包缺 quota / resetCardsByType / resetCardUsableTypes(null 或没有,旧服务端或服务端软失败)时
 * 不沿用用卡前的值:这几项先置为未知,立刻重读一次 /token-quota/my 并以重读结果为准;重读也失败就留着未知。
 */
export async function settleResetCardUse(before: AccountQuotaView, json: any, token: number): Promise<SettledResetCardUse> {
  const hasQuota = !!json?.quota && typeof json.quota === 'object'
  const merged = mergeQuotaView(before, hasQuota ? reconcilePointsRead(json.quota as AccountQuotaView, token) : null, {
    resetCards: json?.resetCards,
    resetCardsByType: json?.resetCardsByType ?? null,
    resetCardUsableTypes: json?.resetCardUsableTypes ?? null,
  })
  if (hasQuota && json?.resetCardsByType != null && json?.resetCardUsableTypes != null) return { quota: merged, progressKnown: true }
  const readToken = pointsReadToken()
  try {
    const res = await window.tangu?.accountQuota?.()
    if (res?.status === 200 && res.json) return { quota: reconcilePointsRead(res.json as AccountQuotaView, readToken), progressKnown: true }
  } catch { /* 重读失败:下面按未知处理 */ }
  return { quota: merged, progressKnown: hasQuota }
}

/**
 * 宿主重读一次额度并发布(插件 ctx.app.accountQuotaChanged 的落点:Extend 背包 / 额度页用完卡后调)。
 * 插件只能触发重读,不能直接写额度状态;发布按读取发出时的序号走 publishAccountQuota 的修订号,
 * 所以这份读取若被更新的结果抢先,就丢掉;更早发出、更晚到的读取也盖不掉它。
 */
export async function refreshAccountQuota(): Promise<AccountQuotaView | null> {
  const read = typeof window === 'undefined' ? undefined : window.tangu?.accountQuota
  if (!read) return null
  const token = pointsReadToken()
  try {
    const res = await read()
    if (res?.status !== 200 || !res.json || isStaleQuotaRead(token)) return null
    const next = reconcilePointsRead(res.json as AccountQuotaView, token)
    publishAccountQuota(next, token)
    return next
  } catch { return null }
}
