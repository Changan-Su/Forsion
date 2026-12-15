/**
 * 输入框上下文环的详情弹层(09-26,对标 Claude 的 Context window 面板):
 * 头部「已用 / 窗口 tokens(%)」+ 分段条 + 自动压缩线;点头部展开分项、窗口来源与指令文件;
 * 登录 Forsion 再列今日 / 本周托管额度;当前模型是直连模型(订阅 / 自带 key)时改列该来源的额度或余额(来源支持查询才有)。
 *
 * 分项口径:引擎 context_info 只给系统提示各段与历史消息的**估算**,工具定义不单列 → 真实占用减去两者的余数
 * 记作「工具与本轮」。按「系统段 → 历史 → 余数」依次截断:压缩后占用回落、分项仍是 run 开始时的值,也不会出负数。
 */
import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react'
import { ChevronRight } from 'lucide-react'
import type { CtxInfo, ProviderQuota } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { TierBadge } from '../../components/TierBadge'
import { formatDateTime } from '../../format/time'
import { msToDailyReset, pointsReadToken, publishAccountQuota, QUOTA_DAY_MS, quotaPace, reconcilePointsRead, remainingPercent, subscribeAccountQuota, tightestPace, weeklyResetTime, type AccountQuotaView, type QuotaPace } from '../../services/accountQuota'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

registerMessages({
  'ctx.pop.title': { zh: '上下文窗口', en: 'Context window' },
  'ctx.pop.compact': { zh: '立即压缩', en: 'Compact now' },
  'ctx.grp.tools': { zh: '工具与本轮', en: 'Tools & this run' },
  'ctx.grp.system': { zh: '系统提示', en: 'System prompt' },
  'ctx.sec.human': { zh: '协作说明', en: 'Collaboration handbook' },
  'ctx.grp.memory': { zh: '记忆', en: 'Memory' },
  'ctx.grp.project': { zh: '项目与资料', en: 'Project & files' },
  'ctx.grp.skills': { zh: '技能', en: 'Skills' },
  'ctx.grp.used': { zh: '已用', en: 'Used' },
  'ctx.grp.buffer': { zh: '自动压缩预留', en: 'Auto-compact buffer' },
  'ctx.grp.free': { zh: '剩余可用', en: 'Free space' },
  'ctx.untilCompact': { zh: '还剩 {left} 触发自动压缩（{n}，{pct}%）', en: '{left} until auto-compact ({n}, {pct}%)' },
  'ctx.limit.title': { zh: 'Forsion 额度', en: 'Forsion usage limits' },
  'ctx.limit.resetsIn': { zh: '{h} 小时 {m} 分钟后重置', en: 'Resets in {h} hr {m} min' },
  'ctx.limit.resetsAt': { zh: '{when} 重置', en: 'Resets {when}' },
  'ctx.limit.used': { zh: '已用 {pct}%', en: '{pct}% used' },
  'ctx.limit.points': { zh: '积分', en: 'Points' },
  'ctx.quota.title': { zh: '{provider} 额度', en: '{provider} usage limits' },
  'ctx.quota.5h': { zh: '5 小时', en: '5 hours' },
  'ctx.quota.week': { zh: '本周', en: 'This week' },
  'ctx.quota.hours': { zh: '{n} 小时', en: '{n} hours' },
  'ctx.quota.days': { zh: '{n} 天', en: '{n} days' },
  'ctx.quota.balance': { zh: '余额', en: 'Balance' },
  'ctx.pace.day': { zh: '现在：第 {n} 天 / 共 {total} 天', en: 'Now: day {n} of {total}' },
  'ctx.pace.hours': { zh: '现在：已过 {h} 小时 / {total} 小时', en: 'Now: {h} of {total} hr' },
  'ctx.pace.minutes': { zh: '现在：已过 {m} 分钟 / {total} 小时', en: 'Now: {m} min of {total} hr' },
  'ctx.pace.ahead': { zh: '{name}用得偏快：照现在的速度，约 {when} 用完，比重置早 {early}。', en: '{name}: running fast. At this pace it runs out around {when}, {early} before the reset.' },
  'ctx.pace.earlyDay': { zh: '1 天', en: '1 day' },
  'ctx.pace.earlyDays': { zh: '{n} 天', en: '{n} days' },
  'ctx.pace.earlyHours': { zh: '{n} 小时', en: '{n} hr' },
  'ctx.pace.earlyMinutes': { zh: '{n} 分钟', en: '{n} min' },
  'ctx.pace.onTrack': { zh: '节奏正常，到重置前还有余量。', en: 'On track. You should reach the reset with room to spare.' },
})

/** token 计数进位:满千 k、满百万 M,一位小数。截断而非四舍五入 —— 999,999 是 999.9k,不是 1000k。 */
export const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${Math.floor(n / 1e5) / 10}M` : n >= 1e3 ? `${Math.floor(n / 100) / 10}k` : String(n)

/** 引擎已知的注入段;未来新增的段显示 key 本身并归进「系统提示」,别渲染成 'ctx.sec.xxx' 原始键。 */
const CTX_SEC_KEYS = new Set(['persona', 'harness', 'human', 'guidance', 'profile', 'project', 'agentFolder', 'memory', 'skills', 'environment', 'hooks', 'plan'])

// 没有分类色板:借模型标签的蓝 / 紫 + 语义绿 / 琥珀 + 主题色调和。不用 --danger —— 弹层里它是「预警」的意思。
const BLUE = 'var(--model-tag-blue)'
const GROUPS = [
  { id: 'system', keys: ['persona', 'guidance', 'environment', 'hooks', 'plan'], color: 'var(--warning)' },
  { id: 'memory', keys: ['memory', 'profile', 'harness', 'human'], color: 'var(--green)' },
  { id: 'project', keys: ['project', 'agentFolder'], color: 'color-mix(in srgb, var(--accent-ink) 55%, transparent)' },
  { id: 'skills', keys: ['skills'], color: 'color-mix(in srgb, var(--model-tag-blue) 45%, var(--green))' },
]

export interface CtxSegment {
  id: string
  label: string
  tokens: number
  color: string
  parts?: Array<{ label: string; tokens: number }>
}

/** 真实占用 used 按分项切段(见文件头口径);没有 context_info(本次启动还没跑过 run)只给一段「已用」。 */
export function ctxSegments(used: number, info: CtxInfo | null, t: (k: string, v?: Record<string, unknown>) => string): CtxSegment[] {
  if (!info) return used > 0 ? [{ id: 'used', label: t('ctx.grp.used'), tokens: used, color: BLUE }] : []
  let left = Math.max(0, used)
  const take = (n: number): number => { const v = Math.min(left, Math.max(0, n)); left -= v; return v }
  const groups: CtxSegment[] = GROUPS.map((g) => {
    const parts = info.sections.filter((s) => g.keys.includes(s.k) || (g.id === 'system' && !CTX_SEC_KEYS.has(s.k)))
    const sum = parts.reduce((n, s) => n + s.tokens, 0)
    const tokens = take(sum)
    return {
      id: g.id,
      label: t(`ctx.grp.${g.id}`),
      color: g.color,
      tokens,
      // 被截断了(压缩后)就不列子项:子项还是 run 开始时的估算,会比父项大
      parts: tokens === sum ? parts.map((s) => ({ label: CTX_SEC_KEYS.has(s.k) ? t(`ctx.sec.${s.k}`) : s.k, tokens: s.tokens })) : undefined,
    }
  })
  const messages = { id: 'messages', label: t('ctx.sec.history', { n: info.historyCount }), tokens: take(info.historyTokens), color: BLUE }
  const tools = { id: 'tools', label: t('ctx.grp.tools'), tokens: left, color: 'var(--model-tag-purple)' }
  return [messages, tools, ...groups].filter((s) => s.tokens > 0)
}

export { msToDailyReset, weeklyResetTime } from '../../services/accountQuota'

interface Props {
  open: boolean
  contextWindow: number
  ctxTokens?: number
  sessionTokens?: number
  runCost?: number
  costLimit?: number
  ctxInfo?: CtxInfo | null
  onCompact?: () => void
  /** 当前模型是直连模型(订阅 / 自带 key)时传:弹层底部改列这个来源的额度,不列 Forsion 托管额度。
   *  load 由调用方拼好(Composer2 → getModelQuota),本组件不碰引擎目标,台架可以直接塞假数据。 */
  directModel?: { id: string; load: () => Promise<ProviderQuota | null> }
}

export function ContextUsagePop({ open, contextWindow, ctxTokens, sessionTokens, runCost, costLimit, ctxInfo, onCompact, directModel }: Props) {
  const { t } = useI18n()
  const [detail, setDetail] = useState(false)
  const used = ctxTokens || 0
  const pct = (n: number): number => (n / contextWindow) * 100
  const fmtPct = (n: number): string => `${Math.round(pct(n) * 10) / 10}%`
  // 超出窗口(模型实际窗口比登记的大)时分段按窗口封顶,否则图例百分比加起来超过 100%;头部仍写真实占用
  const segs = ctxSegments(Math.min(used, contextWindow), ctxInfo ?? null, t)
  const compactAt = ctxInfo?.compactAt && ctxInfo.compactAt < contextWindow ? ctxInfo.compactAt : 0
  const buffer = compactAt ? Math.max(0, contextWindow - Math.max(compactAt, used)) : 0
  const free = Math.max(0, contextWindow - used - buffer)
  return (
    <>
      <button type="button" className="t2c-cu-head" aria-expanded={detail} onClick={() => setDetail((v) => !v)}>
        <span className="t2c-cu-title">{t('ctx.pop.title')}</span>
        <span className="t2c-cu-num">{fmtTokens(used)} / {fmtTokens(contextWindow)} tokens ({Math.min(100, Math.round(pct(used)))}%)</span>
        <ChevronRight size={13} className="t2c-cu-chev" aria-hidden="true" />
      </button>
      <span className="t2c-cu-bar" aria-hidden="true">
        {segs.map((s) => <span key={s.id} style={{ width: `${pct(s.tokens)}%`, background: s.color }} />)}
        {buffer > 0 && <span className="t2c-cu-buffer" style={{ width: `${pct(buffer)}%` }} />}
      </span>
      {/* 被缺省上限封了顶(模型本身更大、没手动覆盖):说清楚分母为什么不是模型窗口 —— 不藏进详情,一眼要看到 */}
      {ctxInfo && ctxInfo.ctxWindowSource !== 'override' && (ctxInfo.ctxWindowMax ?? 0) > ctxInfo.ctxWindow && (
        <span className="t2c-ctxinfo-src">{t('ctx.windowCapped', { max: fmtTokens(ctxInfo.ctxWindowMax!), n: fmtTokens(ctxInfo.ctxWindow) })}</span>
      )}
      {detail && (
        <span className="t2c-cu-detail" data-motion="enter">
          <span className="t2c-cu-legend">
            {segs.map((s) => (
              <Fragment key={s.id}>
                <span className="t2c-cu-row"><i style={{ background: s.color }} /><span>{s.label}</span><span>{fmtTokens(s.tokens)}</span><span>{fmtPct(s.tokens)}</span></span>
                {s.parts && s.parts.length > 1 && s.parts.map((p) => (
                  <span key={p.label} className="t2c-cu-row is-sub"><i /><span>{p.label}</span><span>~{fmtTokens(p.tokens)}</span><span /></span>
                ))}
              </Fragment>
            ))}
            {buffer > 0 && <span className="t2c-cu-row"><i className="t2c-cu-buffer" /><span>{t('ctx.grp.buffer')}</span><span>{fmtTokens(buffer)}</span><span>{fmtPct(buffer)}</span></span>}
            <span className="t2c-cu-row"><i className="is-free" /><span>{t('ctx.grp.free')}</span><span>{fmtTokens(free)}</span><span>{fmtPct(free)}</span></span>
          </span>
          {/* 窗口来源:family/default 是猜的,要标注 */}
          {ctxInfo && (
            <span className="t2c-ctxinfo-src">
              {t(`ctx.windowSource.${['override', 'model', 'learned', 'family', 'default'].includes(ctxInfo.ctxWindowSource) ? ctxInfo.ctxWindowSource : 'default'}`)}
            </span>
          )}
          {!!sessionTokens && sessionTokens > 0 && <span className="t2c-ctxinfo-src">{t('input.sessionTokens', { n: fmtTokens(sessionTokens) })}</span>}
          {/* 空态也要说话:不显示这一节时,「这个工作区没有指令文件」和「这功能坏了」长得一模一样(08-18 真机走查的假 ❌)。 */}
          {ctxInfo && (
            <span className="t2c-ctxinfo-files">
              <span className="t2c-ctxinfo-label">{t('ctx.files.label')}{ctxInfo.filesTruncated ? ` ${t('ctx.files.truncated')}` : ''}</span>
              {ctxInfo.files.length > 0
                ? ctxInfo.files.map((f) => <span key={f} className="t2c-ctxinfo-file" title={f}>{f.split(/[/\\]/).slice(-2).join('/')}</span>)
                : <span className="t2c-ctxinfo-file dim">{t('ctx.files.none')}</span>}
            </span>
          )}
        </span>
      )}
      <span className="t2c-cu-foot">
        {/* 触发线用引擎算好的 compactAt(窗口 − 预留,再被设置里的百分比往下拉),不在客户端另算一份 */}
        {compactAt > 0 && <span>{t('ctx.untilCompact', { left: fmtTokens(Math.max(0, compactAt - used)), n: fmtTokens(compactAt), pct: Math.round(pct(compactAt)) })}</span>}
        {onCompact && <button type="button" className="t2c-ctxring-compact" onClick={onCompact} title={t('input.slash.compact')}>{t('ctx.pop.compact')}</button>}
      </span>
      {runCost != null && costLimit != null && costLimit > 0 && (
        <span className="t2c-ctxinfo-src" data-warn={runCost >= costLimit * 0.8 || undefined}>{t('input.runCost', { used: Math.round(runCost).toLocaleString(), limit: costLimit.toLocaleString() })}</span>
      )}
      {directModel ? <ProviderLimits open={open} model={directModel} /> : <QuotaLimits open={open} />}
    </>
  )
}

/**
 * 登录 Forsion 才有:今日 / 本周托管额度(用量口径同账号菜单;后台 Agent 额度与重置卡仍只在账号菜单)。
 * 不限的那一档不画(11-20 用户定:写一行「不限」没信息量);积分余额跟在后面(额度用完可用积分继续),服务端没给就不画。
 */
function QuotaLimits({ open }: { open: boolean }) {
  const { t, locale } = useI18n()
  // 账号身份进依赖:A 直接切到 B 时清掉 A 的额度、作废 A 在途的请求(只看「登没登录」会串号)
  const account = useApp((s) => (s.authInfo?.loggedIn && s.authInfo.tokenValid !== false ? `${s.authInfo.accountId ?? ''}:${s.authInfo.username ?? ''}` : null))
  const can = account !== null && !!window.tangu?.accountQuota
  const tier = useApp((s) => s.authInfo?.membershipTier)
  const [quota, setQuota] = useState<AccountQuotaView | null>(null)
  // 每收到一次别处推来的新额度(重置卡、提示条刷新)就进一代;在途的旧请求回来发现代数变了就作废,别把新值盖回旧值
  const gen = useRef(0)
  useEffect(() => subscribeAccountQuota((q) => { gen.current++; setQuota(q) }), [])
  useEffect(() => { setQuota(null) }, [account])
  useEffect(() => {
    if (!can || !open) return
    let alive = true
    const mine = ++gen.current
    const pointsToken = pointsReadToken()
    void window.tangu!.accountQuota!().then((r) => {
      if (!alive || mine !== gen.current || r?.status !== 200 || !r.json) return
      const next = reconcilePointsRead(r.json as AccountQuotaView, pointsToken)
      setQuota(next)
      publishAccountQuota(next, pointsToken) // 顺手同步额度提示条 / 账号菜单
    }).catch(() => {})
    return () => { alive = false }
  }, [open, account, can])
  if (!can || !quota) return null
  const now = Date.now()
  const left = msToDailyReset(now)
  const weekly = weeklyResetTime(quota.weeklyResetAt)
  const rows = [
    {
      key: 'daily', label: t('sidebar.account.menu.daily'),
      rem: remainingPercent(quota.dailyLimit, quota.dailyRemaining, quota.dailyPercent),
      reset: t('ctx.limit.resetsIn', { h: Math.floor(left / 3600e3), m: Math.floor((left % 3600e3) / 60e3) }),
    },
    {
      key: 'weekly', label: t('sidebar.account.menu.weekly'),
      rem: remainingPercent(quota.weeklyLimit, quota.weeklyRemaining, quota.weeklyPercent),
      reset: weekly ? t('ctx.limit.resetsAt', { when: formatDateTime(weekly, { locale }) }) : '',
    },
  ].flatMap((r) => (r.rem === null ? [] : [{
    ...r,
    rem: r.rem,
    pace: r.key === 'daily'
      ? quotaPace(100 - r.rem, now + left, QUOTA_DAY_MS, now)
      : weekly ? quotaPace(100 - r.rem, weekly.getTime(), 7 * QUOTA_DAY_MS, now) : null,
  }]))
  // 不用 pointsBalanceOf:它夹到 0,后台调成负数时这里要照实写(和账号菜单的背包那行一致)
  const points = typeof quota.pointsBalance === 'number' && Number.isFinite(quota.pointsBalance) ? quota.pointsBalance : null
  if (!rows.length && points === null) return null
  return (
    <span className="t2c-cu-limits">
      <span className="t2c-cu-limits-title">{t('ctx.limit.title')}<TierBadge tier={tier} /></span>
      <PaceHead rows={rows.map((r) => ({ label: r.label, pace: r.pace, exhausted: r.rem <= 0 }))} />
      {rows.map((r) => (
        <span key={r.key} className="t2c-cu-limit" data-limit={r.key}>
          <span className="t2c-cu-limit-line">
            <span className="t2c-cu-limit-name">{r.label}</span>
            <span className="t2c-cu-limit-reset">{r.reset}</span>
            <span>{t('ctx.limit.used', { pct: Math.round(100 - r.rem) })}</span>
          </span>
          <LimitBar usedPct={100 - r.rem} warn={r.rem <= 15} pace={r.pace} />
        </span>
      ))}
      {points !== null && (
        <span className="t2c-cu-limit" data-limit="points">
          <span className="t2c-cu-limit-line">
            <span className="t2c-cu-limit-name">{t('ctx.limit.points')}</span>
            <span>{points.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US')}</span>
          </span>
        </span>
      )}
    </span>
  )
}

/** 直连来源的额度:订阅按窗口列「已用 %」+ 条(画法同上面的 Forsion 额度),自带 key 列余额。查不到不显示。 */
function ProviderLimits({ open, model }: { open: boolean; model: { id: string; load: () => Promise<ProviderQuota | null> } }) {
  const { t, locale } = useI18n()
  const [quota, setQuota] = useState<ProviderQuota | null>(null)
  // load 每次渲染都是新函数:放 ref 里,别进依赖(进了就是开着弹层时每渲染一次请求一次)
  const load = useRef(model.load)
  load.current = model.load
  useEffect(() => { setQuota(null) }, [model.id])
  useEffect(() => {
    if (!open) return
    let alive = true
    // 引擎按来源缓存 5 分钟,每次打开都问一遍不会打穿上游
    void load.current().then((q) => { if (alive) setQuota(q) }).catch(() => {})
    return () => { alive = false }
  }, [open, model.id])
  if (!quota || (!quota.windows?.length && !quota.balance)) return null
  const winName = (s: number): string =>
    s === 18000 ? t('ctx.quota.5h') : s === 604800 ? t('ctx.quota.week') : s % 86400 === 0 ? t('ctx.quota.days', { n: s / 86400 }) : t('ctx.quota.hours', { n: Math.round(s / 3600) })
  const resetText = (at?: number): string => {
    if (!at) return ''
    const left = Math.max(0, at - Date.now())
    return left < 86400e3
      ? t('ctx.limit.resetsIn', { h: Math.floor(left / 3600e3), m: Math.floor((left % 3600e3) / 60e3) })
      : t('ctx.limit.resetsAt', { when: formatDateTime(new Date(at), { locale }) })
  }
  const money = (b: { currency: string; amount: number }): string => {
    try { return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { style: 'currency', currency: b.currency }).format(b.amount) } catch { return `${b.amount} ${b.currency}` }
  }
  const now = Date.now()
  const windows = (quota.windows ?? []).map((w) => ({ ...w, label: winName(w.seconds), pace: w.resetAt ? quotaPace(w.usedPercent, w.resetAt, w.seconds * 1000, now) : null }))
  return (
    <span className="t2c-cu-limits">
      <span className="t2c-cu-limits-title">{t('ctx.quota.title', { provider: quota.providerId })}</span>
      <PaceHead rows={windows.map((w) => ({ label: w.label, pace: w.pace, exhausted: w.usedPercent >= 100 }))} />
      {windows.map((w) => (
        <span key={w.seconds} className="t2c-cu-limit" data-limit={`w${w.seconds}`}>
          <span className="t2c-cu-limit-line">
            <span className="t2c-cu-limit-name">{w.label}</span>
            <span className="t2c-cu-limit-reset">{resetText(w.resetAt)}</span>
            <span>{t('ctx.limit.used', { pct: Math.round(w.usedPercent) })}</span>
          </span>
          <LimitBar usedPct={w.usedPercent} warn={w.usedPercent >= 85} pace={w.pace} />
        </span>
      ))}
      {quota.balance && (
        <span className="t2c-cu-limit" data-limit="balance">
          <span className="t2c-cu-limit-line">
            <span className="t2c-cu-limit-name">{t('ctx.quota.balance')}</span>
            <span>{money(quota.balance)}</span>
          </span>
        </span>
      )}
    </span>
  )
}

/**
 * 额度条 + 节奏刻度(2026-12-13 用户定「影子 + 缺口」,对标 Claude 用量页的时间刻度):
 * 起点到匀速点铺一段填充色的淡影子;填充越过匀速点时,缺口在填充上切出匀速点。条下写「现在:第 n 天 / 共 7 天」。
 * 方案页 docs/ToBeImproved/额度节奏刻度方案_2026-12-13/round2.html。
 */
function LimitBar({ usedPct, warn, pace }: { usedPct: number; warn: boolean; pace: QuotaPace | null }) {
  const { t } = useI18n()
  const at = pace ? `${pace.elapsed * 100}%` : ''
  return (
    <>
      <span className="t2c-cu-bar" data-warn={warn || undefined} data-pace={pace ? '' : undefined} aria-hidden="true">
        {pace && <i className="t2c-cu-pace-ghost" style={{ width: at }} />}
        <span style={{ width: `${Math.max(0, Math.min(100, usedPct))}%` }} />
        {pace && <i className="t2c-cu-pace-notch" style={{ left: at }} />}
      </span>
      {pace && <span className="t2c-cu-pace-now" style={paceAlign(pace.elapsed)}>{paceNowText(pace, t)}</span>}
    </>
  )
}

/** 「现在」那行贴着匀速点:过半右对齐,否则左对齐;5em 是让字的中段大致落在刻度下。 */
function paceAlign(x: number): CSSProperties {
  return x > 0.5
    ? { textAlign: 'right', paddingRight: `max(0px, calc(${(1 - x) * 100}% - 5em))` }
    : { paddingLeft: `max(0px, calc(${x * 100}% - 5em))` }
}

export function paceNowText(p: QuotaPace, t: (k: string, v?: Record<string, unknown>) => string): string {
  const H = 3600e3
  if (p.span >= 2 * QUOTA_DAY_MS) {
    const total = Math.round(p.span / QUOTA_DAY_MS)
    return t('ctx.pace.day', { n: Math.min(total, Math.floor(p.elapsedMs / QUOTA_DAY_MS) + 1), total })
  }
  const total = Math.round(p.span / H)
  return p.elapsedMs < H ? t('ctx.pace.minutes', { m: Math.floor(p.elapsedMs / 60e3), total }) : t('ctx.pace.hours', { h: Math.floor(p.elapsedMs / H), total })
}

/** 比重置早多久:满一天按天(一位小数),满一小时按小时,否则按分钟。 */
export function paceEarlyText(early: number, t: (k: string, v?: Record<string, unknown>) => string): string {
  if (early >= QUOTA_DAY_MS) {
    const n = Math.round((early / QUOTA_DAY_MS) * 10) / 10
    return n === 1 ? t('ctx.pace.earlyDay') : t('ctx.pace.earlyDays', { n })
  }
  return early >= 3600e3 ? t('ctx.pace.earlyHours', { n: Math.round(early / 3600e3) }) : t('ctx.pace.earlyMinutes', { n: Math.max(1, Math.round(early / 60e3)) })
}

/** 标题下一句节奏判断:最紧的那条偏快就写约何时用完(警示色),否则「节奏正常」;已有一条用尽时让给现有的用尽提示,不叠这句。 */
function PaceHead({ rows }: { rows: Array<{ label: string; pace: QuotaPace | null; exhausted: boolean }> }) {
  const { t, locale } = useI18n()
  if (!rows.some((r) => r.pace) || rows.some((r) => r.exhausted)) return null
  const worst = tightestPace(rows)
  if (!worst) return <span className="t2c-cu-pace-head">{t('ctx.pace.onTrack')}</span>
  const early = worst.pace.end - worst.pace.runOutAt
  return (
    <span className="t2c-cu-pace-head" data-ahead="">
      {t('ctx.pace.ahead', {
        name: worst.label,
        when: formatDateTime(new Date(worst.pace.runOutAt), { locale }),
        early: paceEarlyText(early, t),
      })}
    </span>
  )
}
