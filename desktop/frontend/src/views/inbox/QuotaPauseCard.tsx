/**
 * 「后台停下了：额度用完」那封信下面的卡:停着 → 欠着什么、换后台模型 / 试一次;恢复后 → 看补跑的那一轮
 * (补了什么、没补什么写在信的正文里:手机和远程设备上没有这张卡,也要看得到)。
 * 样子照审批卡(.t2-taskcard + 编号行)。状态按停摆编号从引擎现读,信里的字只当信封。
 */
import { useEffect, useState } from 'react'
import { CardTop, ChoiceRows } from '../../components/ChoiceRows'
import { backText, openAutomationModel, openMuseModelMenu, owedText, triedText, useQuotaTry, type QuotaPauseView } from '../../components/museQuotaPause'
import { formatDateTime } from '../../format/time'
import { registerMessages, useI18n } from '../../i18n'
import { getMuseQuotaPause } from '../../services/backendService'
import { homeTarget } from '../../services/engine/targets'
import { openSession } from '../../sessionNav'

registerMessages({
  'quotaCard.resuming': { zh: '正在恢复', en: 'Resuming' },
  'quotaCard.resumingWhy': { zh: '这就接着跑', en: 'picking up again now' },
  'quotaCard.done': { zh: '已恢复', en: 'Resumed' },
  'quotaCard.doneWhy': { zh: '{at} 接着跑了', en: 'picked up again {at}' },
  'quotaCard.open': { zh: '看补跑的那一轮', en: 'Open the catch-up run' },
  'quotaCard.readFail': { zh: '没读到现在的状态', en: 'Could not read the current state' },
  'quotaCard.retry': { zh: '重试', en: 'Retry' },
})

export function QuotaPauseCard({ id, onNavigate }: { id: string; onNavigate?: () => void }) {
  const { t } = useI18n()
  // null = 引擎里没有这次停摆(换过数据目录、引擎太旧):信的正文照看,不画卡
  const [pause, setPause] = useState<QuotaPauseView | null | 'loading' | 'error'>('loading')
  const [tick, setTick] = useState(0)
  const live = pause && typeof pause === 'object' ? pause : null
  const { trying, tryNow } = useQuotaTry(live)
  useEffect(() => { setPause('loading') }, [id])
  useEffect(() => {
    let alive = true
    let timer = 0
    getMuseQuotaPause(homeTarget(), id)
      .then((p) => { if (alive) setPause(p) })
      // 读过一次的留着上一份;从没读到才说没读到
      .catch((e: { status?: number }) => { if (alive) setPause((old) => (e?.status === 404 ? null : old && typeof old === 'object' ? old : 'error')) })
      .finally(() => { if (alive) timer = window.setTimeout(() => setTick((n) => n + 1), trying ? 3000 : 15_000) })
    return () => { alive = false; window.clearTimeout(timer) }
  }, [id, tick, trying])
  if (pause === 'loading' || pause === null) return null
  if (pause === 'error') return <div className="ibx-cards"><div className="t2-taskcard ibx-approval" data-quota-card="error"><div className="t2-taskcard-actions">
    <span className="ibx-approval-err">{t('quotaCard.readFail')}</span><button type="button" onClick={() => setTick((n) => n + 1)}>{t('quotaCard.retry')}</button>
  </div></div></div>
  const { phase, result } = pause
  const waiting = phase !== 'done'
  const [kind, why] = phase === 'stopped' ? [t('quotaPause.state'), backText(pause, t)]
    : phase === 'resuming' ? [t('quotaCard.resuming'), t('quotaCard.resumingWhy')]
      : [t('quotaCard.done'), result ? t('quotaCard.doneWhy', { at: formatDateTime(result.at) }) : '']
  const lines = [owedText(pause, t), phase === 'stopped' ? triedText(pause, t) : '']
  return (
    <div className="ibx-cards" data-inbox-quota-card={id}>
      <div className="t2-taskcard ibx-approval" data-approval-status={waiting ? 'pending' : 'approved'} data-quota-card={phase}>
        <CardTop kind={kind} why={why} whyAttrs={waiting ? { className: 'ibx-approval-wait' } : undefined} />
        {lines.filter(Boolean).map((line) => <div key={line} className="ibx-approval-meta">{line}</div>)}
        {phase === 'stopped' && <ChoiceRows className="t2-taskcard-choices" busy={trying} choices={[
          { id: 'quota-model', label: t('quotaPause.change'), hint: t(`quotaPause.changeHint.${pause.automationOnly ? 'automation' : pause.chatgpt ? 'chatgpt' : 'other'}`), onPick: () => { (pause.automationOnly ? openAutomationModel : openMuseModelMenu)(); onNavigate?.() } },
          // 「试一次」叫醒的是卜算子:只有自动化停着时没有可叫醒的
          ...(pause.automationOnly ? [] : [{ id: 'quota-try', label: t(trying ? 'quotaPause.trying' : 'quotaPause.try'), hint: trying ? undefined : t('quotaPause.tryHint'), onPick: tryNow }]),
        ]} />}
        {result?.sessionId && <ChoiceRows className="t2-taskcard-choices" choices={[{ id: 'quota-open', label: t('quotaCard.open'), onPick: () => { openSession(result.sessionId); onNavigate?.() } }]} />}
      </div>
    </div>
  )
}
