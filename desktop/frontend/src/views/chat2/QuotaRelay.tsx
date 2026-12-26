/**
 * 额度用完接力的界面半(方案 docs/ToBeImproved/借鉴magpie方案_2026-10-28/relay.html,A + 「换之前先问我」)。
 * 引擎半在 tangu-agent/src/llm/quotaRelay.ts:换了就发 status model_fallback(和服务端停用模型同一种事件),
 * 「先问我」开着时这一轮以 `[quota_fallback_ask:<模型>]` 结尾的错误停下。
 */
import { useEffect, useState } from 'react'
import { ArrowRightLeft, Bell } from 'lucide-react'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { formatDateTime, formatTime } from '../../format/time'
import type { UiMessage } from '../../types'
import { getModelQuota } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import { SUB_PROVIDER_LABELS } from '../../components/OnboardingWizard'
import { catalogStatusOf, isOpaqueModelId, modelNameById } from '../../components/ModelPill'
import { reminderResetAt, useQuotaReminders } from '../../tangu/store/quotaReminders'
import { turnHasOutput } from './continueTurn'
import { QUOTA_EXHAUSTED_RE, quotaExhaustedText } from '../../../../../tangu-agent/src/contracts/runErrorKind'

registerMessages({
  'relay.line.quota': { zh: '{from} 的额度用完了（{time} 重置），这一轮改用 {to}', en: '{from} is out of quota (resets {time}), so this turn used {to}' },
  'relay.line.quotaNoTime': { zh: '{from} 的额度用完了，这一轮改用 {to}', en: '{from} is out of quota, so this turn used {to}' },
  'relay.line.quotaBare': { zh: '额度用完了，这一轮改用 {to}', en: 'Quota ran out, so this turn used {to}' },
  'relay.line.disabled': { zh: '{from} 已停用，这一轮改用 {to}', en: '{from} is disabled, so this turn used {to}' },
  'relay.line.disabledBare': { zh: '原模型已停用，这一轮改用 {to}', en: 'The model was disabled, so this turn used {to}' },
  'relay.settings': { zh: '设置', en: 'Settings' },
  'relay.wait': { zh: '等重置', en: 'Wait for reset' },
  'relay.switch': { zh: '改用 {to}', en: 'Use {to}' },
  'relay.always': { zh: '以后额度用完都改用 {to}', en: 'Always use {to} when quota runs out' },
  'quotaRemind.button': { zh: '到时提醒我', en: 'Remind me then' },
  'quotaRemind.set': { zh: '{time} 提醒你', en: 'Reminder set for {time}' },
  'quotaRemind.cancel': { zh: '取消', en: 'Cancel' },
  'quotaRemind.cardTitle': { zh: '{provider} 订阅 · 额度回来了', en: '{provider} plan · Limit reset' },
  'quotaRemind.cardText': { zh: '「{session}」那一轮可以继续了。', en: 'You can continue “{session}” now.' },
  'quotaRemind.cardTextBare': { zh: '那一轮可以继续了。', en: 'You can continue now.' },
  'quotaRemind.continue': { zh: '继续', en: 'Continue' },
})

/** 和引擎同一条规则(contracts/runErrorKind.ts,引擎 llm/retry.ts 也从那里取):订阅额度 / 账单配额 / 余额用完(几小时才重置或要充值);
 *  写着一分钟窗口的是限流。11-23 起含「You have no credits remaining」一族,别在这里另抄一份。 */
export const QUOTA_RE = QUOTA_EXHAUSTED_RE
export const isQuotaText = (raw: string): boolean => quotaExhaustedText(raw)
const ASK_RE = /\s*\[quota_fallback_ask:([^\]\s]+)\]/
export const stripQuotaAsk = (raw: string): string => raw.replace(ASK_RE, '')

/** 重置时刻:今天的只写「19:40」,跨天带日期。 */
const resetText = (ms: number): string => (new Date(ms).toDateString() === new Date().toDateString() ? formatTime(ms) : formatDateTime(ms))
/** 引擎报错尾巴「(resets … at 2026-10-28T11:40:00.000Z)」里的重置时刻。 */
export function quotaResetMsFromError(raw: string): number | undefined {
  const m = /\bat (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/.exec(raw)
  const ms = m ? Date.parse(m[1]) : NaN
  return ms > Date.now() ? ms : undefined
}
export function quotaResetFromError(raw: string): string {
  const ms = quotaResetMsFromError(raw)
  return ms ? resetText(ms) : ''
}

function useModelName(): (id?: string) => string {
  const { t } = useI18n()
  const models = useApp((s) => s.modelsResp?.models)
  const status = useApp((s) => catalogStatusOf(s.modelsResp, s.modelsFailed))
  // 名字规则走 modelNameById:没名字的云端模型 / 已下架的 `pr-` 哈希都不露 ID;目录外的普通 ID 照旧只留最后一段
  return (id) => {
    if (!id) return ''
    const name = modelNameById(id, models, t, undefined, status)
    return name === id ? id.split('/').pop() || id : name
  }
}

/** 改用的那个模型叫什么:引擎带来的 toName 是目录里的 name,没名字的云端模型那里填的就是 `pr-` 哈希 → 不用它,按 ID 走名字规则。 */
const toNameOf = (fb: NonNullable<UiMessage['fallback']>, name: (id?: string) => string): string =>
  fb.toName && !isOpaqueModelId(fb.toName) && !/pr-[a-f0-9]{32,}/i.test(fb.toName) ? fb.toName : name(fb.to)

/** 回答者名字后面的实际模型:「Tangu · GPT-6 Luna」。 */
export function FallbackModelName({ fb }: { fb: NonNullable<UiMessage['fallback']> }) {
  const name = useModelName()
  return <span className="t2-name-model"> · {toNameOf(fb, name)}</span>
}

/** 回答前面那一行:「X 的额度用完了（19:40 重置），这一轮改用 Y · 设置」。 */
export function FallbackLine({ fb }: { fb: NonNullable<UiMessage['fallback']> }) {
  const { t } = useI18n()
  const name = useModelName()
  const from = name(fb.from), to = toNameOf(fb, name)
  const quota = fb.reason === 'quota'
  const key = quota ? (!from ? 'relay.line.quotaBare' : fb.resetsAt ? 'relay.line.quota' : 'relay.line.quotaNoTime') : from ? 'relay.line.disabled' : 'relay.line.disabledBare'
  return (
    <div className="t2-sys t2-fallback-line" data-fallback={fb.reason || 'disabled'}>
      <ArrowRightLeft size={12} />
      <span>{t(key, { from, to, time: fb.resetsAt ? resetText(fb.resetsAt) : '' })}</span>
      {quota && <button type="button" className="t2-failed-btn" onClick={() => useApp.getState().openSettings('model/m-models')}>{t('relay.settings')}</button>}
    </div>
  )
}

/** 额度用完那条错误后面的按钮:先问我 → 「等重置 / 改用 X」;没设后备 → 「以后额度用完都改用 X」(点了才写进设置)。 */
export function QuotaChips({ error, messageId, sessionId, modelId }: { error?: string; messageId: string; sessionId?: string; modelId?: string }) {
  const { t } = useI18n()
  const name = useModelName()
  const cloudDefault = useApp((s) => s.modelsResp?.defaultModelId)
  const [hidden, setHidden] = useState(false)
  const [fallbackSet, setFallbackSet] = useState<boolean | null>(null)
  const quota = !!error && isQuotaText(error)
  const ask = error ? ASK_RE.exec(error)?.[1] : undefined
  const canSaveFallback = quota && !!window.tangu?.setConfig && !window.tangu.modelConfigOnly
  useEffect(() => {
    if (!canSaveFallback || ask || !window.tangu?.getConfig) return
    let alive = true
    void window.tangu.getConfig().then((c) => { if (alive) setFallbackSet(!!c.quotaFallbackModelId) }).catch(() => {})
    return () => { alive = false }
  }, [canSaveFallback, ask])
  if (!canSaveFallback || hidden || !sessionId) return null
  const sid = sessionId
  // 这一轮已有产出(正文 / 工具调用)→ 换模型接着写,不删已生成的;什么都没出来才整轮重发(两者此时等价)
  const retry = (quotaFallback?: boolean) => {
    const st = useApp.getState()
    const opts = quotaFallback ? { quotaFallback } : undefined
    const list = st.messagesBySession[sid]
    // 只有失败的正是最新这一轮才续写:老气泡上留着的额度按钮不许去续后来那一轮(Codex 评审)
    if (list?.at(-1)?.id === messageId && turnHasOutput(list)) void st.continueRun(sid, opts)
    else st.regenerate(messageId, sid, opts)
  }
  if (ask) return (
    <span className="t2-failed">
      <button type="button" className="t2-failed-btn" onClick={() => setHidden(true)}>{t('relay.wait')}</button>
      <button type="button" className="t2-failed-btn primary" onClick={() => retry(true)}>{t('relay.switch', { to: name(ask) })}</button>
    </span>
  )
  if (fallbackSet !== false || !cloudDefault || cloudDefault === modelId) return null
  // 写进设置后重发:原模型在引擎里记着「用完到几点」,这一轮直接走后备并画「改用了」那一行
  return (
    <button type="button" className="t2-failed-btn primary" onClick={() => void window.tangu!.setConfig({ quotaFallbackModelId: cloudDefault }).then(() => { setHidden(true); retry() })}>
      {t('relay.always', { to: name(cloudDefault) })}
    </button>
  )
}

/** 本机订阅来源只在桌面引擎上:网页 / 手机的 window.tangu 是垫片，只能认 UA。 */
const DESKTOP = typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent)

/**
 * 额度用完、没接上后备(没设，或后备也用完)时错误条上的「到时提醒我」(借鉴 magpie 第三轮第 20 条 A)。
 * 「先问我」那种停下(还有后备可选)不出。重置时刻先认报错里的，没有再用额度显示里满了的窗口;
 * 来源的额度读不到就不出 —— 到点没法确认回没回来。点了换成「19:40 提醒你 · 取消」。
 */
export function QuotaRemindChip({ error, sessionId, modelId }: { error?: string; sessionId?: string; modelId?: string }) {
  const { t } = useI18n()
  const reminder = useQuotaReminders((s) => (sessionId ? s.items[sessionId] : undefined))
  const title = useApp((s) => s.sessions.find((x) => x.id === sessionId)?.title || '')
  const [found, setFound] = useState<{ resetAt: number; provider: string } | null>(null)
  const quota = DESKTOP && !!error && isQuotaText(error) && !ASK_RE.test(error)
  useEffect(() => {
    setFound(null)
    if (!quota || !sessionId || !modelId || reminder) return
    let alive = true
    void getModelQuota(targetForSession(sessionId), modelId).then(({ quota: q }) => {
      if (!alive || !q?.windows?.length) return
      const resetAt = reminderResetAt(quotaResetMsFromError(error!), q.windows, Date.now())
      if (resetAt) setFound({ resetAt, provider: SUB_PROVIDER_LABELS[q.providerId] || q.providerId })
    }).catch(() => {})
    return () => { alive = false }
  }, [quota, sessionId, modelId, error, !!reminder])
  if (!quota || !sessionId) return null
  if (reminder) return (
    <span className="t2-remind-set">
      {t('quotaRemind.set', { time: resetText(reminder.resetAt) })} · <button type="button" onClick={() => useQuotaReminders.getState().cancel(sessionId)}>{t('quotaRemind.cancel')}</button>
    </span>
  )
  if (!found || !modelId) return null
  return (
    <button type="button" className="t2-relogin" onClick={() => useQuotaReminders.getState().set({ sessionId, modelId, title, ...found })}>
      <Bell size={12} /> {t('quotaRemind.button')}
    </button>
  )
}
