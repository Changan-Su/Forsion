/**
 * 后台额度停摆在界面上的说法和动作:资料页、右栏面板、今日简报的状态卡、私聊末尾一行、信里的卡、最近几轮都用这一份。
 * 状态由引擎算(contracts/quotaPause.ts),这里只负责写成字,不判断停没停。
 */
import { useEffect, useRef, useState } from 'react'
import type { QuotaItemView, QuotaPauseView, RoundQuota } from '../../../../tangu-agent/src/contracts/quotaPause'
import { quotaSource } from '../../../../tangu-agent/src/contracts/quotaSource'
import { registerMessages, useI18n } from '../i18n'
import { formatDateTime } from '../format/time'
import { wakeMuse } from '../services/backendService'
import { homeTarget } from '../services/engine/targets'
import { useApp } from '../stores/appStore'
import { openAgentProfile } from '../views/agentProfileNav'
import type { MuseStatusInfo } from '../types'
import { modelNameById, type NameableModel } from './modelDisplayName'
import './museQuotaPause.css'

export type { QuotaPauseView, RoundQuota }

registerMessages({
  'quotaPause.state': { zh: '停着', en: 'Paused' },
  'quotaPause.why.chatgpt': { zh: 'ChatGPT 额度用完', en: 'ChatGPT quota used up' },
  'quotaPause.why.other': { zh: '模型额度用完', en: 'model quota used up' },
  'quotaPause.sep': { zh: '、', en: '; ' },
  'quotaPause.resets': { zh: '{at} 恢复', en: 'resets {at}' },
  'quotaPause.resetsUnknown': { zh: '没说几点恢复，每小时试一次', en: 'no reset time given, tries every hour' },
  'quotaPause.resetsUnknownAuto': { zh: '没说几点恢复', en: 'no reset time given' },
  'quotaPause.auto': { zh: '{at} 恢复，到点自己接着跑', en: 'Resets {at}, then picks up by itself' },
  'quotaPause.autoUnknown': { zh: '没说几点恢复，每小时试一次，成了就接着跑', en: 'No reset time given. Tries every hour and picks up once it works' },
  'quotaPause.autoShort': { zh: '{at} 恢复后自己接着跑', en: 'resumes by itself {at}' },
  'quotaPause.owedCount.one': { zh: '欠着 {n} 件', en: '{n} item waiting' },
  'quotaPause.owedCount.many': { zh: '欠着 {n} 件', en: '{n} items waiting' },
  'quotaPause.owed.one': { zh: '欠着 {n} 件：{names}', en: '{n} item waiting: {names}' },
  'quotaPause.owed.many': { zh: '欠着 {n} 件：{names}', en: '{n} items waiting: {names}' },
  'quotaPause.done.one': { zh: '补上 {n} 件：{names}', en: 'Caught up on {n} item: {names}' },
  'quotaPause.done.many': { zh: '补上 {n} 件：{names}', en: 'Caught up on {n} items: {names}' },
  'quotaPause.skipped.one': { zh: '没补 {n} 件，已经过时：{names}', en: 'Skipped {n} item, out of date: {names}' },
  'quotaPause.skipped.many': { zh: '没补 {n} 件，已经过时：{names}', en: 'Skipped {n} items, out of date: {names}' },
  'quotaPause.half.one': { zh: '做到一半 {n} 件，没有重做：{names}', en: 'Left {n} item half done, not repeated: {names}' },
  'quotaPause.half.many': { zh: '做到一半 {n} 件，没有重做：{names}', en: 'Left {n} items half done, not repeated: {names}' },
  'quotaPause.tried': { zh: '试过了，额度还没回来，仍按 {at} 等', en: 'Tried again. Still no quota, waiting until {at}' },
  'quotaPause.triedUnknown': { zh: '试过了，额度还没回来，过一小时再试', en: 'Tried again. Still no quota, next try in an hour' },
  'quotaPause.try': { zh: '试一次', en: 'Try now' },
  'quotaPause.trying': { zh: '正在试…', en: 'Trying…' },
  'quotaPause.tryHint': { zh: '额度提前回来了用这个', en: 'In case the quota came back early' },
  'quotaPause.tryFailed': { zh: '没能试成：{e}', en: 'Could not try: {e}' },
  'quotaPause.change': { zh: '换后台模型', en: 'Change background model' },
  'quotaPause.changeHint.chatgpt': { zh: '选不走 ChatGPT 订阅的，选好马上接着跑', en: 'Pick one outside your ChatGPT plan to start right away' },
  'quotaPause.changeHint.other': { zh: '选别的来源的，选好马上接着跑', en: 'Pick one from another source to start right away' },
  'quotaPause.changeHint.automation': { zh: '自动化跟随的是这个模型，选好后下一次触发就用它', en: 'Automations follow this model. They use the new one from their next run' },
  'quotaPause.sameQuota': { zh: '同一份额度，用完了', en: 'Same quota, used up' },
  'quotaPause.modelNote.chatgpt': { zh: '{model} 走 ChatGPT 订阅，额度用完了。换一个不走它的，马上接着跑。', en: '{model} uses your ChatGPT plan, which is out of quota. To continue now, pick one that doesn’t.' },
  'quotaPause.modelNote.other': { zh: '{model} 的额度用完了。换一个别的来源的，马上接着跑。', en: '{model} is out of quota. Pick one from another source to continue now.' },
  'quotaPause.dm.chatgpt': { zh: '后台停着：ChatGPT 额度用完，{back}。在这里聊天不受影响', en: 'Background runs paused: ChatGPT quota used up, {back}. Chatting here still works' },
  'quotaPause.dm.other': { zh: '后台停着：后台模型的额度用完，{back}。在这里聊天不受影响', en: 'Background runs paused: model quota used up, {back}. Chatting here still works' },
  'quotaPause.round.failed': { zh: '没跑成：{why}', en: 'Did not finish: {why}' },
  'quotaPause.round.stopped': { zh: '没跑成：{why}。从这里停下', en: 'Did not finish: {why}. Paused from here' },
  'quotaPause.round.until': { zh: '没跑成：{why}。从这里停到 {at}', en: 'Did not finish: {why}. Paused from here until {at}' },
  'quotaPause.round.catchup': { zh: '补跑', en: 'Catch-up' },
})

type Tr = (key: string, vars?: Record<string, string | number>) => string
const one = (n: number): 'one' | 'many' => (n === 1 ? 'one' : 'many')
const whyText = (chatgpt: boolean, t: Tr): string => t(`quotaPause.why.${chatgpt ? 'chatgpt' : 'other'}`)
export const backText = (p: QuotaPauseView, t: Tr): string => (p.resetAt ? t('quotaPause.resets', { at: formatDateTime(p.resetAt) }) : t(p.automationOnly ? 'quotaPause.resetsUnknownAuto' : 'quotaPause.resetsUnknown'))

/** 「停着 · ChatGPT 额度用完」 */
export const pauseTitle = (p: QuotaPauseView, t: Tr): string => `${t('quotaPause.state')} · ${whyText(p.chatgpt, t)}`
/** 「停着 · ChatGPT 额度用完 · 12月26日 22:03 恢复」 */
export const pauseLine = (p: QuotaPauseView, t: Tr): string => `${pauseTitle(p, t)} · ${backText(p, t)}`
export const pauseWhy = (p: QuotaPauseView, t: Tr): string => whyText(p.chatgpt, t)
/** 「12月26日 22:03 恢复，到点自己接着跑」 */
export const autoText = (p: QuotaPauseView, t: Tr): string => (p.resetAt ? t('quotaPause.auto', { at: formatDateTime(p.resetAt) }) : t('quotaPause.autoUnknown'))
/** 资料页概览行:「停着 · 12月26日 22:03 恢复后自己接着跑 · 欠着 1 件」 */
export const pauseSummary = (p: QuotaPauseView, t: Tr): string => [
  t('quotaPause.state'),
  p.resetAt ? t('quotaPause.autoShort', { at: formatDateTime(p.resetAt) }) : t('quotaPause.resetsUnknown'),
  p.owed.length > 0 && t(`quotaPause.owedCount.${one(p.owed.length)}`, { n: p.owed.length }),
].filter(Boolean).join(' · ')

const itemsText = (kind: 'owed' | 'done' | 'skipped' | 'half', items: QuotaItemView[], t: Tr): string => (items.length
  ? t(`quotaPause.${kind}.${one(items.length)}`, {
    n: items.length,
    // 没补的看时候的事带上原定时刻,不然看不出是哪一次
    names: items.map((i) => (kind === 'skipped' && !i.lasting ? `${formatDateTime(i.dueAt)} ${i.name}` : i.name)).join(t('quotaPause.sep')),
  }) : '')
export const owedText = (p: QuotaPauseView, t: Tr): string => itemsText('owed', p.owed, t)
export const triedText = (p: QuotaPauseView, t: Tr): string => (!p.triedAt ? '' : p.resetAt ? t('quotaPause.tried', { at: formatDateTime(p.resetAt) }) : t('quotaPause.triedUnknown'))
/** 恢复后的结果,每类一行。 */
export const resultLines = (r: Pick<NonNullable<QuotaPauseView['result']>, 'done' | 'skipped' | 'half'>, t: Tr): string[] =>
  [itemsText('done', r.done, t), itemsText('skipped', r.skipped, t), itemsText('half', r.half, t)].filter(Boolean)

/** 最近几轮里和停摆有关的那一行说明;这一轮和停摆无关 → ''。 */
export function roundQuotaText(r: RoundQuota, t: Tr): string {
  if (r.quota) {
    const why = whyText(r.quota === 'chatgpt', t)
    return !r.stopped ? t('quotaPause.round.failed', { why })
      : r.stopped.until ? t('quotaPause.round.until', { why, at: formatDateTime(r.stopped.until) }) : t('quotaPause.round.stopped', { why })
  }
  return r.caught ? resultLines(r.caught, t).join('\n') : ''
}

/** 去换后台模型:打开卜算子资料页的概览,并把「后台模型」菜单展开。 */
export const openMuseModelMenu = (): void => openAgentProfile('muse', 'model')

/** 自动化跟随的后台模型在「默认模型」里换,不在卜算子那一格。 */
export const openAutomationModel = (): void => useApp.getState().openSettings('model/m-models')

/** 菜单里和停摆同一份额度的模型后面那句「同一份额度，用完了」;id '' = 「跟随默认」,按它实际落到的模型判。 */
export const sameQuotaTag = (p: QuotaPauseView | undefined | null, followModel: string | undefined, t: Tr) => (id: string) => {
  const real = id || followModel
  return p && real && quotaSource(real) === quotaSource(p.modelId) ? <small className="sa-warn quota-same-tag">{t('quotaPause.sameQuota')}</small> : null
}

/** 点了「试一次」之后最多等这么久;那一轮被别的事拦住(电脑锁着、你正在用)时按钮回到可点。 */
const TRY_WAIT_MS = 180_000
/** 「试一次」= 叫醒那条接口。没成时引擎更新 triedAt,成了停摆就没了:这两种之前按钮写「正在试…」。 */
export function useQuotaTry(p: Pick<QuotaPauseView, 'id' | 'triedAt'> | null | undefined, onStatus?: (s: MuseStatusInfo) => void): { trying: boolean; tryNow: () => void } {
  const { t } = useI18n()
  const [asked, setAsked] = useState<{ id: string; triedAt: number | null } | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return {
    trying: !!asked && !!p && asked.id === p.id && asked.triedAt === p.triedAt,
    tryNow: () => {
      if (!p) return
      setAsked({ id: p.id, triedAt: p.triedAt })
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setAsked(null), TRY_WAIT_MS)
      wakeMuse(homeTarget()).then((s) => onStatus?.(s), (e) => { setAsked(null); useApp.getState().toast(t('quotaPause.tryFailed', { e: e?.message || String(e) }), true) })
    },
  }
}

/** 资料页「后台模型」下面那行:哪个模型的额度用完了 + 试一次。 */
export function QuotaModelNote({ pause, models, reload }: { pause: QuotaPauseView; models?: readonly NameableModel[] | null; reload: () => void }) {
  const { t } = useI18n()
  const { trying, tryNow } = useQuotaTry(pause)
  const latest = useRef(reload)
  latest.current = reload
  // 资料页平时一分钟读一次;试着的时候要当场看到结果
  useEffect(() => {
    if (!trying) return
    const h = window.setInterval(() => latest.current(), 3000)
    return () => window.clearInterval(h)
  }, [trying])
  return <div className="quota-model-note" data-quota-note="">
    <small className="sa-warn">{t(`quotaPause.modelNote.${pause.chatgpt ? 'chatgpt' : 'other'}`, { model: modelNameById(pause.modelId, models, t) })}</small>
    <button type="button" className="quota-try" data-action="quota-try" disabled={trying} onClick={tryNow}>{t(trying ? 'quotaPause.trying' : 'quotaPause.try')}</button>
    {pause.triedAt && !trying ? <small className="quota-tried" role="status">{triedText(pause, t)}</small> : null}
  </div>
}
