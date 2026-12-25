import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, ArrowLeftRight, ArrowUpRight, Coins, RotateCcw, Settings2, X } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import {
  accountQuotaEpoch,
  backgroundAdvisoryFor,
  claimPointsContinuationNotice,
  clearPointsContinuationNotice,
  formatRemaining,
  mergeQuotaView,
  pickQuotaAdvisory,
  pointsBalanceOf,
  pointsContinuationPeriod,
  pointsReadToken,
  reconcilePointsRead,
  requestResetCardUse,
  settleResetCardUse,
  subscribeAccountQuotaScope,
  publishAccountQuota,
  quotaAdvisoryFor,
  quotaOverdraftFor,
  remainingPercent,
  subscribeAccountQuota,
  type AccountQuotaView,
  type QuotaAdvisory,
} from '../services/accountQuota'
import { pointsAutoDeductAvailable, pointsPhaseBusy, pointsPhaseUnknown, pointsWritePhase, recoverPointsState, setPointsAutoDeduct, settlePointsFromRead, subscribePointsWritePhase } from '../tangu/pointsAutoDeduct'
import { museAvailable } from '../features/runtime'
import { useApp } from '../stores/appStore'
import { ResetCardCeremony, ResetCardHoldings, resetCardErrorKey, resetCardUsedText, type ResetCardResult } from './ResetCardCeremony'
import { tanguQuotaPrompt, tanguQuotaPromptVisible } from '../tangu/telemetry'

/** 这条提醒在额度操作 / 下单请求里的入口(服务端随账号记),也是匿名计数 quota_prompt 的入口。 */
const ENTRY = 'chat-banner'

/** 横幅上「从 AI 额度转入」一次转限额的这个百分比(本周期有效;「Forsion 云端 → 额度与积分」另有 5 / 10 / 20 可选)。 */
const BANNER_CONVERT_PERCENT = 10

registerMessages({
  // 用词与口径全端统一(2026-09-28 个人中心盘点 C4 / C8):AI 额度 / 后台额度 / 重置卡(2026-12 起分超级卡与分档卡);{percent} 已带 %(<1% 也在内)
  'quota.banner.period.daily': { zh: '今日 AI 额度', en: "Today's AI quota" },
  'quota.banner.period.weekly': { zh: '本周 AI 额度', en: "This week's AI quota" },
  'quota.banner.low': { zh: '{period}剩余 {percent}', en: '{period} has {percent} remaining' },
  'quota.banner.near': { zh: '{period}即将用尽，仅剩 {percent}', en: '{period} is almost used up, with {percent} remaining' },
  'quota.banner.critical': { zh: '{period}严重不足，仅剩 {percent}', en: '{period} is critically low, with {percent} remaining' },
  'quota.banner.exhausted': { zh: '{period}已用尽', en: '{period} is exhausted' },
  'quota.banner.overdraftUsed': { zh: '{period}已用尽，已使用预支额度', en: '{period} is exhausted. Overdraft was used.' },
  'quota.banner.overdraftCapped': { zh: '{period}已用尽，预支已达上限', en: '{period} is exhausted. Overdraft limit reached.' },
  'quota.banner.overdraftBefore.daily': { zh: '生成途中额度用尽时可预支 {percent}，从下日额度扣回', en: 'A reply in progress can borrow {percent} from the next daily quota' },
  'quota.banner.overdraftBefore.weekly': { zh: '生成途中额度用尽时可预支 {percent}，从下周额度扣回', en: 'A reply in progress can borrow {percent} from the next weekly quota' },
  'quota.banner.overdraftAfter.daily': { zh: '已预支 {used} / {limit} 点（上限 {percent}），从下日额度扣回', en: 'Borrowed {used} of {limit} quota units ({percent} limit) from the next daily quota' },
  'quota.banner.overdraftAfter.weekly': { zh: '已预支 {used} / {limit} 点（上限 {percent}），从下周额度扣回', en: 'Borrowed {used} of {limit} quota units ({percent} limit) from the next weekly quota' },
  'quota.banner.upgrade': { zh: '升级会员', en: 'Upgrade membership' },
  'quota.banner.useReset': { zh: '使用重置卡（{n}）', en: 'Use a reset card ({n})' },
  'quota.banner.confirmReset': { zh: '再次点击确认', en: 'Click again to confirm' },
  // 额度用完后用积分继续(2026-11-13):只讲开关、余额、一句说明,不显示汇率与点数
  'quota.banner.usePoints': { zh: '用积分继续', en: 'Continue with points' },
  'quota.banner.confirmPoints': { zh: '确认用积分继续', en: 'Confirm: continue with points' },
  'quota.banner.usePointsTip': { zh: '打开后，额度用完时用积分继续；可随时在「额度与积分」里关掉', en: 'When your quota runs out, keep going with points. You can turn this off anytime in Quota & points.' },
  'quota.banner.recharge': { zh: '充值积分', en: 'Buy points' },
  'quota.banner.pointsOn': { zh: '{period}已用完，已开启「用积分继续」', en: '{period} is used up. Continue with points is on.' },
  'quota.banner.pointsOut': { zh: '{period}已用完，积分也用完了', en: '{period} is used up, and so are your points' },
  'quota.banner.pointsBalance': { zh: '积分余额 {n}', en: 'Balance: {n} points' },
  'quota.banner.pointsFail': { zh: '没能打开积分继续', en: "Couldn't turn on continuing with points" },
  'quota.banner.pointsUnknown': { zh: '{period}已用尽，暂时确认不了「用积分继续」开没开', en: "{period} is used up; couldn't confirm whether continuing with points is on" },
  'quota.banner.retry': { zh: '重试', en: 'Retry' },
  'quota.banner.pointsUnavailable': { zh: '积分继续暂时开不了，请稍后再试', en: "Continuing with points isn't available right now. Try again later." },
  'quota.banner.resetFail': { zh: '重置额度失败', en: 'Failed to reset quota' },
  'quota.banner.close': { zh: '关闭额度提示', en: 'Dismiss quota notice' },
  'quota.banner.bg.period.daily': { zh: '今日后台额度', en: "Today's background quota" },
  'quota.banner.bg.period.weekly': { zh: '本周后台额度', en: "This week's background quota" },
  'quota.banner.bg.exhausted': { zh: '{period}已用尽，使用云端默认后台模型的 Super Agent 和自动化已暂停', en: '{period} is exhausted; Super Agents and automations on the cloud default background model are paused' },
  'quota.banner.bg.autoMain': { zh: '{period}已用尽，正在用 AI 额度继续', en: '{period} is exhausted; continuing on your AI quota' },
  'quota.banner.bg.convert': { zh: '从 AI 额度转入 {percent}%', en: 'Move {percent}% from AI quota' },
  'quota.banner.bg.convertDone': { zh: '已从 AI 额度转入 {percent}%，本周期有效', en: 'Moved {percent}% from your AI quota for this period' },
  'quota.banner.bg.convertFail': { zh: '转入失败', en: 'Failed to move quota' },
  'quota.banner.bg.noMain': { zh: 'AI 额度已用完，没有可转入的额度', en: 'Your AI quota is used up; there is nothing to move' },
  'quota.banner.bg.settings': { zh: '后台额度设置', en: 'Background quota settings' },
})

interface Props {
  loggedIn: boolean
  account?: string | null
  messageAnchor?: string | null
  visible?: boolean
  atTail?: boolean
  blocked?: boolean
  tailHost?: HTMLDivElement | null
  onToast?: (text: string, error?: boolean) => void
}

export function QuotaAdvisoryBanner({ loggedIn, account = null, messageAnchor = null, visible = true, atTail = true, blocked = false, tailHost, onToast }: Props) {
  const { t, locale } = useI18n()
  const [quota, setQuota] = useState<AccountQuotaView | null>(null)
  const [pointsNotice, setPointsNotice] = useState<{ anchor: string; period: QuotaAdvisory['period']; balance: number } | null>(null)
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [ceremony, setCeremony] = useState<ResetCardResult | null>(null)
  const [confirmConvert, setConfirmConvert] = useState(false)
  const [converting, setConverting] = useState(false)
  const [confirmPoints, setConfirmPoints] = useState(false)
  /** 写开关在途 / 结果不确定是账号级共享状态(tangu/pointsAutoDeduct):分栏里每条提醒条看到的都是同一份 */
  const pointsPhase = useSyncExternalStore(subscribePointsWritePhase, pointsWritePhase, pointsWritePhase)
  const pointsBusy = pointsPhaseBusy(pointsPhase)
  const quotaScope = useSyncExternalStore(subscribeAccountQuotaScope, accountQuotaEpoch)
  const quotaRequest = useRef(0)
  const resetRequest = useRef(0)
  /** 积分开关自己的请求号:与用卡 / 转入分开,谁也别把对方的结果当旧的丢掉 */
  const pointsRequest = useRef(0)

  const refresh = useCallback(() => {
    if (!loggedIn || !window.tangu?.accountQuota) {
      setQuota(null)
      return
    }
    const id = ++quotaRequest.current
    const token = pointsReadToken()
    void window.tangu.accountQuota()
      .then((response) => {
        if (id !== quotaRequest.current) return
        // 发出之后开关被写过:用已确认的值,别让这份旧读取盖掉
        const next = reconcilePointsRead(response?.status === 200 && response.json ? response.json as AccountQuotaView : null, token)
        // 写的结果不确定时,这份读取若是在那之后发出的,就是服务端确认:清掉「状态未知」(所有提醒条一起)
        settlePointsFromRead(next, token)
        if (next) publishAccountQuota(next, token)
      })
      .catch(() => {})
  }, [loggedIn])

  useEffect(() => {
    if (!loggedIn) {
      ++quotaRequest.current
      ++resetRequest.current
      setQuota(null)
      setPointsNotice(null)
      setDismissedKey(null)
      setResetting(false)
      setConfirmReset(false)
      setConverting(false)
      setConfirmConvert(false)
      ++pointsRequest.current
      setConfirmPoints(false)
      setCeremony(null)
      return
    }
    refresh()
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      ++quotaRequest.current
      ++resetRequest.current
      window.removeEventListener('focus', onFocus)
    }
  }, [loggedIn, account, quotaScope, refresh])

  // 换号(登出 / 切号):上个账号的请求都作废,按新账号重读
  useEffect(() => subscribeAccountQuotaScope(() => {
    ++quotaRequest.current
    ++resetRequest.current
    ++pointsRequest.current
    setPointsNotice(null)
    setDismissedKey(null)
    setConfirmReset(false)
    setResetting(false)
    setConfirmConvert(false)
    setConverting(false)
    setConfirmPoints(false)
    setCeremony(null)
  }), [])

  useEffect(() => subscribeAccountQuota((next) => {
    if (loggedIn) setQuota(next)
  }), [loggedIn])

  const main = useMemo(() => quotaAdvisoryFor(quota), [quota])
  const balance = pointsBalanceOf(quota)
  const pointsUnknown = pointsPhaseUnknown(pointsPhase)
  const pointsContinuing = !blocked && main?.exhausted && !pointsUnknown && quota?.pointsAutoDeduct === true && balance !== null && balance > 0
  // 额度恢复、积分用尽或关掉开关，下一段积分续用再提醒。读失败、部分回包不会重置这次提醒。
  useEffect(() => {
    if (!loggedIn || !quota || pointsUnknown) return
    const daily = remainingPercent(quota.dailyLimit, quota.dailyRemaining, quota.dailyPercent)
    const weekly = remainingPercent(quota.weeklyLimit, quota.weeklyRemaining, quota.weeklyPercent)
    const recovered = (quota.dailyLimit < 0 || (daily !== null && daily > 0))
      && (quota.weeklyLimit < 0 || (weekly !== null && weekly > 0))
    if (quota.pointsAutoDeduct === false || balance === 0 || recovered) {
      clearPointsContinuationNotice(account)
      setPointsNotice(null)
    } else if (visible && atTail && messageAnchor && pointsContinuing && claimPointsContinuationNotice(account, pointsContinuationPeriod(quota))) {
      setPointsNotice({ anchor: messageAnchor, period: main.period, balance })
    }
  }, [loggedIn, quota, account, balance, pointsUnknown, pointsContinuing, main, visible, atTail, messageAnchor])
  useEffect(() => {
    setPointsNotice((notice) => notice?.anchor === messageAnchor ? notice : null)
  }, [messageAnchor])

  // 一个提醒位两个桶；积分续用已经确认时，仍保留独立的后台额度提示。
  const picked = pickQuotaAdvisory(pointsContinuing ? null : main, museAvailable() ? backgroundAdvisoryFor(quota) : null)
  const advisory = picked?.advisory ?? null
  const isBg = picked?.bucket === 'background'
  const overdraft = advisory && !isBg ? quotaOverdraftFor(quota, advisory.period) : null
  const overdraftState = advisory?.exhausted && overdraft && overdraft.borrowed > 0
    ? overdraft.capped ? 'capped' : 'used'
    : null
  const pointsState = !picked || isBg || !picked.advisory.exhausted ? null
    : pointsUnknown ? 'unknown'
    : !quota?.pointsAutoDeduct ? 'off'
    : balance === 0 ? 'out' : null
  const advisoryKey = picked ? [picked.bucket, picked.advisory.period, picked.advisory.threshold, pointsState, overdraftState].filter((value) => value !== null).join(':') : null
  useEffect(() => {
    setConfirmReset(false)
    setConfirmConvert(false)
    setConfirmPoints(false)
    if (!advisoryKey) setDismissedKey(null)
  }, [advisoryKey])
  // 匿名遥测 v3:「从不显示变成显示」计一次露出(分栏里几条同时挂着、重渲染都不重复计;等级变了算新的一次)
  const shownPointsNotice = pointsNotice?.anchor === messageAnchor && (!quota || pointsContinuing) ? pointsNotice : null
  const shownKey = loggedIn && visible
    ? shownPointsNotice ? 'main:points-on' : dismissedKey !== advisoryKey ? advisoryKey : null
    : null
  useEffect(() => (shownKey ? tanguQuotaPromptVisible(ENTRY, shownKey) : undefined), [shownKey])

  const inTail = (notice: ReactElement) => tailHost ? createPortal(notice, tailHost) : notice
  const ceremonyEl = ceremony && <ResetCardCeremony result={ceremony} onClose={() => setCeremony(null)} returnFocusSelector=".t2c-ta" />
  if (!loggedIn || !visible) return ceremonyEl
  const quotaNumber = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { maximumFractionDigits: 4 }).format
  if (shownPointsNotice) {
    const period = t(`quota.banner.period.${shownPointsNotice.period}`)
    return <>
      {ceremonyEl}
      {inTail(<div className="t2-quota-advisory t2-thread-quota" data-level="info" data-bucket="main" data-points="on" role="status">
        <span className="t2-quota-advisory-copy">
          <Coins size={14} aria-hidden="true" />
          <span className="t2-quota-advisory-text">
            <span>{t('quota.banner.pointsOn', { period })}</span>
            <span className="t2-quota-advisory-sub">{t('quota.banner.pointsBalance', { n: quotaNumber(shownPointsNotice.balance) })}</span>
          </span>
        </span>
        <button className="t2-quota-dismiss" title={t('quota.banner.close')} aria-label={t('quota.banner.close')} onClick={() => { tanguQuotaPrompt(ENTRY, 'dismiss'); setPointsNotice(null) }}>
          <X size={13} aria-hidden="true" />
        </button>
      </div>)}
    </>
  }
  if (!quota || !advisory || dismissedKey === advisoryKey) return ceremonyEl

  const period = t(isBg ? `quota.banner.bg.period.${advisory.period}` : `quota.banner.period.${advisory.period}`)
  const percent = formatRemaining(advisory.remainingPercent, '')
  const messageKey = advisory.exhausted
    ? (isBg
      ? (quota.background?.autoMain ? 'quota.banner.bg.autoMain' : 'quota.banner.bg.exhausted')
      : pointsState === 'out' ? 'quota.banner.pointsOut'
        : pointsState === 'unknown' ? 'quota.banner.pointsUnknown'
          : overdraftState === 'capped' ? 'quota.banner.overdraftCapped'
            : overdraftState === 'used' ? 'quota.banner.overdraftUsed' : 'quota.banner.exhausted')
    : advisory.threshold === 5 ? 'quota.banner.critical'
      : advisory.threshold === 10 ? 'quota.banner.near'
        : 'quota.banner.low'
  const resetCards = Math.max(0, Number(quota.resetCards) || 0)
  const willUsePoints = quota.pointsAutoDeduct === true && balance !== null && balance > 0
  const overdraftText = overdraft && (overdraftState
    ? t(`quota.banner.overdraftAfter.${advisory.period}`, {
      used: quotaNumber(overdraft.borrowed), limit: quotaNumber(overdraft.allowance), percent: `${overdraft.percent}%`,
    })
    : advisory.critical && !willUsePoints
      ? t(`quota.banner.overdraftBefore.${advisory.period}`, { percent: `${overdraft.percent}%` })
      : null)
  const canPay = !!window.tangu?.openPayCenter

  const redeemResetCard = async (): Promise<void> => {
    // 用卡与开积分互斥:任一在途另一个不动(两边结果互不覆盖)
    if (!resetCards || resetting || pointsBusy || !window.tangu?.accountUseResetCard) return
    if (!confirmReset) {
      setConfirmReset(true)
      setConfirmPoints(false)
      return
    }
    setResetting(true)
    tanguQuotaPrompt(ENTRY, 'card')
    const id = ++resetRequest.current
    const token = pointsReadToken()
    try {
      const response = await requestResetCardUse(ENTRY)
      if (id !== resetRequest.current) return
      if (response?.status === 200 && response.json?.success) {
        // 回包缺额度 / 分档字段时不沿用用卡前的值,重读一次(settleResetCardUse)
        const settled = await settleResetCardUse(quota, response.json, token)
        if (id !== resetRequest.current) return
        setQuota(settled.quota)
        publishAccountQuota(settled.quota)
        if (settled.progressKnown) setCeremony({ scope: 'both', before: quota, after: settled.quota, remainingCards: response.json.resetCards, cardType: response.json.cardType })
        else onToast?.(resetCardUsedText(t, response.json.cardType), false)
      } else {
        const errKey = resetCardErrorKey(response?.json)
        onToast?.(errKey ? t(errKey) : String(response?.json?.detail || t('quota.banner.resetFail')), true)
      }
    } catch (error: any) {
      if (id === resetRequest.current) onToast?.(String(error?.message || error || t('quota.banner.resetFail')), true)
    } finally {
      if (id === resetRequest.current) {
        setResetting(false)
        setConfirmReset(false)
      }
    }
  }

  /** 从主额度等额转入后台额度(两击确认,与重置卡同一姿势;转的是限额的百分比,本周期有效)。 */
  const convertToBackground = async (): Promise<void> => {
    if (converting || !window.tangu?.accountBgConvert) return
    if (!confirmConvert) {
      setConfirmConvert(true)
      return
    }
    setConverting(true)
    tanguQuotaPrompt(ENTRY, 'bgConvert')
    const id = ++resetRequest.current
    const token = pointsReadToken()
    try {
      const response = await window.tangu.accountBgConvert(BANNER_CONVERT_PERCENT, ENTRY)
      if (id !== resetRequest.current) return
      if (response?.status === 200 && response.json?.success) {
        const next = mergeQuotaView(quota, reconcilePointsRead(response.json.quota, token))
        setQuota(next)
        publishAccountQuota(next)
        onToast?.(t('quota.banner.bg.convertDone', { percent: String(BANNER_CONVERT_PERCENT) }))
      } else {
        onToast?.(response?.json?.error === 'insufficient_main_quota' ? t('quota.banner.bg.noMain') : String(response?.json?.detail || t('quota.banner.bg.convertFail')), true)
      }
    } catch (error: any) {
      if (id === resetRequest.current) onToast?.(String(error?.message || error || t('quota.banner.bg.convertFail')), true)
    } finally {
      if (id === resetRequest.current) {
        setConverting(false)
        setConfirmConvert(false)
      }
    }
  }

  /** 打开「额度用完后用积分继续」(两击确认,与用卡同一姿势)。成功后横幅显示已开启。
   *  在途与不确定是共享状态:按钮在所有提醒条上一起禁用 / 变成「状态未知 + 重试」。 */
  const enablePoints = async (): Promise<void> => {
    if (pointsBusy || resetting || !pointsAutoDeductAvailable(quota)) return
    if (!confirmPoints) {
      setConfirmPoints(true)
      setConfirmReset(false)
      return
    }
    const id = ++pointsRequest.current
    tanguQuotaPrompt(ENTRY, 'points')
    try {
      const result = await setPointsAutoDeduct(true, quota, ENTRY)
      if (result.ok) {
        // 已在模块里确认;广播给所有读额度的人(本条提醒条也经订阅收到)
        publishAccountQuota(result.quota)
        if (id === pointsRequest.current) setQuota(result.quota)
      } else if (result.reason === 'unknown') {
        // 确定不了:服务端可能已经打开了。重读一次,以服务端为准;重读也失败 → 停在「状态未知 + 重试」
        const recovered = await recoverPointsState()
        if (recovered.ok && id === pointsRequest.current) setQuota(recovered.quota)
      } else if (result.reason !== 'busy' && result.reason !== 'stale') {
        // no-bridge:扩展没有这条通道(宿主比扩展新),按钮随即消失;一下点击别白点,照样说一句
        if (id === pointsRequest.current) onToast?.(result.reason === 'failed' ? result.detail || t('quota.banner.pointsFail') : t('quota.banner.pointsUnavailable'), true)
      }
    } catch (error: any) {
      if (id === pointsRequest.current) onToast?.(String(error?.message || error || t('quota.banner.pointsFail')), true)
    } finally {
      if (id === pointsRequest.current) setConfirmPoints(false)
    }
  }

  const retryPoints = async (): Promise<void> => {
    const id = ++pointsRequest.current
    const recovered = await recoverPointsState()
    if (recovered.ok && id === pointsRequest.current) setQuota(recovered.quota)
  }

  const level = advisory.critical ? 'critical' : advisory.threshold === 10 ? 'near' : 'low'
  const upgradeButton = canPay && (
    <button className="t2-quota-action upgrade" onClick={() => { tanguQuotaPrompt(ENTRY, 'upgrade'); void window.tangu?.openPayCenter?.({ entry: ENTRY }) }}>
      {t('quota.banner.upgrade')} <ArrowUpRight size={12} aria-hidden="true" />
    </button>
  )
  const rechargeButton = canPay && (
    <button className="t2-quota-action recharge" onClick={() => { tanguQuotaPrompt(ENTRY, 'topup'); void window.tangu?.openPayCenter?.({ entry: ENTRY }) }}>
      <Coins size={12} aria-hidden="true" /> {t('quota.banner.recharge')}
    </button>
  )
  // 积分那条路:开关没开 → 有余额给「用积分继续」(要有写通道),余额 0 给「充值积分」;余额读不到 = 不知道,两样都不给
  const pointsButton = pointsState === 'off' && balance !== null && (
    balance > 0
      ? pointsAutoDeductAvailable(quota) && (
        <button className="t2-quota-action points" disabled={pointsBusy || resetting} title={t('quota.banner.usePointsTip')} onClick={() => void enablePoints()}>
          <Coins size={12} className={pointsBusy ? 'spin' : undefined} aria-hidden="true" />
          {confirmPoints ? t('quota.banner.confirmPoints') : t('quota.banner.usePoints')}
        </button>
      )
      : pointsAutoDeductAvailable(quota) && rechargeButton
  )

  return <>
    {ceremonyEl}
    {inTail(<div
      className="t2-quota-advisory t2-thread-quota"
      data-level={level}
      data-bucket={isBg ? 'background' : 'main'}
      data-points={pointsState || undefined}
      data-overdraft={overdraftState || undefined}
      role="status"
      aria-live="polite"
    >
      <span className="t2-quota-advisory-copy">
        <AlertTriangle size={14} aria-hidden="true" />
        <span className="t2-quota-advisory-text">
          <span>{t(messageKey, { period, percent })}</span>
          {overdraftText && <span className="t2-quota-advisory-overdraft">{overdraftText}</span>}
          {!isBg && <ResetCardHoldings quota={quota} className="t2-quota-advisory-cards" />}
        </span>
      </span>
      {isBg ? <span className="t2-quota-advisory-actions">
        {!!window.tangu?.accountBgConvert && (
          <button className="t2-quota-action convert" disabled={converting} onClick={() => void convertToBackground()}>
            <ArrowLeftRight size={12} className={converting ? 'spin' : undefined} aria-hidden="true" />
            {confirmConvert ? t('quota.banner.confirmReset') : t('quota.banner.bg.convert', { percent: String(BANNER_CONVERT_PERCENT) })}
          </button>
        )}
        <button className="t2-quota-action settings" onClick={() => { tanguQuotaPrompt(ENTRY, 'bgSettings'); useApp.getState().openSettings('forsion/fx:forsion-extend:quota' as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0]) }}>
          <Settings2 size={12} aria-hidden="true" /> {t('quota.banner.bg.settings')}
        </button>
      </span> : <span className="t2-quota-advisory-actions">
        {pointsState === 'out' ? rechargeButton : null}
        {upgradeButton}
        {/* 重置卡不能再买 / 兑换(2026-11-13):手里有卡才给这条路,没有卡不再挂一颗灰按钮 */}
        {resetCards > 0 && !!window.tangu?.accountUseResetCard && (
          <button
            className="t2-quota-action reset"
            disabled={resetting || pointsBusy}
            onClick={() => void redeemResetCard()}
          >
            <RotateCcw size={12} className={resetting ? 'spin' : undefined} aria-hidden="true" />
            {confirmReset ? t('quota.banner.confirmReset') : t('quota.banner.useReset', { n: String(resetCards) })}
          </button>
        )}
        {pointsButton}
        {pointsState === 'unknown' && (
          <button className="t2-quota-action points" disabled={pointsBusy} onClick={() => void retryPoints()}>
            <RotateCcw size={12} className={pointsBusy ? 'spin' : undefined} aria-hidden="true" /> {t('quota.banner.retry')}
          </button>
        )}
      </span>}
      <button className="t2-quota-dismiss" title={t('quota.banner.close')} aria-label={t('quota.banner.close')} onClick={() => { tanguQuotaPrompt(ENTRY, 'dismiss'); setDismissedKey(advisoryKey) }}>
        <X size={13} aria-hidden="true" />
      </button>
    </div>)}
  </>
}
