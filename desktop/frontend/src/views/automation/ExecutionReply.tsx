import React, { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { getAutomationReply, type AutomationReply } from '../../services/backendService'
import type { EngineTarget } from '../../services/engine/targets'
import './executionPhase'

/** The expanded row owns the text. No reply bodies in the polling ledger or its cache. */
export function ExecutionDetails({ initial = false, className, children }: {
  initial?: boolean
  className?: string
  children: (open: boolean) => React.ReactNode
}) {
  const [open, setOpen] = useState(initial)
  return <details className={className} open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    {children(open)}
  </details>
}

export function ExecutionReply({ target, triggerId, executionId, runId }: {
  target: EngineTarget
  triggerId: string
  executionId: string
  runId: string
}) {
  const { t } = useI18n()
  const [reply, setReply] = useState<AutomationReply | null>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    let pending = false
    const read = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const value = await getAutomationReply(target, triggerId, executionId, runId)
        if (active) setReply(typeof value?.content === 'string' ? value : null)
      } catch { if (active) setReply(null) }
      finally { pending = false }
    }
    setReply(undefined)
    void read()
    // A message may be removed elsewhere while the panel stays open.
    const timer = setInterval(read, 30000)
    document.addEventListener('visibilitychange', read)
    window.addEventListener('focus', read)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
      window.removeEventListener('focus', read)
    }
  }, [target, triggerId, executionId, runId, attempt])
  if (reply === undefined) return <p role="status">{t('delivery.loading')}</p>
  if (!reply) return <p role="alert">{t('delivery.failed')} <button className="btn ghost sm" onClick={() => retry(n => n + 1)}>{t('delivery.retry')}</button></p>
  return <>
    {reply.content.trim() ? <><strong>{t('delivery.reply')}</strong><p className="auto-reply-text">{reply.content}</p></> : <p>{t('delivery.empty')}</p>}
    {reply.truncated && <p>{t('delivery.truncated')}</p>}
    {reply.needsReview && <p className="auto-execution-error">{t('delivery.review')}</p>}
  </>
}
