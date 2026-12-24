/** 和卜算子私聊的末尾那行:「后台停着：ChatGPT 额度用完，X 恢复。在这里聊天不受影响 · 换后台模型 · 试一次」。没停就什么都不画。 */
import { useEffect, useState } from 'react'
import { CirclePause } from 'lucide-react'
import { backText, openMuseModelMenu, useQuotaTry, type QuotaPauseView } from '../../components/museQuotaPause'
import { useI18n } from '../../i18n'
import { getMuseStatus } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import type { MuseStatusInfo } from '../../types'

const pauseOf = (s: MuseStatusInfo): QuotaPauseView | null => (s.enabled && !s.running && s.quotaPause?.phase === 'stopped' ? s.quotaPause : null)

export function QuotaPauseLine({ sessionId }: { sessionId: string }) {
  const { t } = useI18n()
  const [pause, setPause] = useState<QuotaPauseView | null>(null)
  const { trying, tryNow } = useQuotaTry(pause)
  useEffect(() => {
    let alive = true
    // 试着的那一轮正在跑时留着这一行,结果出来再换;读失败也留着上一份
    const load = (): void => { void getMuseStatus(targetForSession(sessionId)).then((s) => { if (alive && !(trying && s.running)) setPause(pauseOf(s)) }, () => {}) }
    load()
    const h = window.setInterval(load, trying ? 3000 : 15_000)
    window.addEventListener('focus', load)
    return () => { alive = false; window.clearInterval(h); window.removeEventListener('focus', load) }
  }, [trying, sessionId])
  if (!pause) return null
  return (
    <div className="t2-sys t2-fallback-line" data-quota-pause="" role="status">
      <CirclePause size={12} />
      <span>{t(`quotaPause.dm.${pause.chatgpt ? 'chatgpt' : 'other'}`, { back: backText(pause, t) })}</span>
      <button type="button" className="t2-failed-btn" data-action="quota-model" onClick={openMuseModelMenu}>{t('quotaPause.change')}</button>
      <button type="button" className="t2-failed-btn" data-action="quota-try" disabled={trying} onClick={tryNow}>{t(trying ? 'quotaPause.trying' : 'quotaPause.try')}</button>
    </div>
  )
}
