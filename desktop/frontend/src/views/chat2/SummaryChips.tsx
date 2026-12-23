import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { AgentDeskIcon } from './AgentDeskIcon'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { markSummaryMovedSeen, readSummaryMoved } from '../../stores/summaryHost'

/** 升级后第一次进对话:输入框上方一枚提示胶囊,点了展开右栏到概览;点过 / 关掉后不再出现。
 *  `summaryHere` = 概览已经在前台跟着这格 —— 这时直接记成看过,不提示。返回 false = 不画。 */
export function useSummaryMovedHint(enabled: boolean, summaryHere: boolean): { done: () => void } | null {
  const [pending, setPending] = useState(() => readSummaryMoved() === 'pending')
  useEffect(() => { if (pending && summaryHere) { markSummaryMovedSeen(); setPending(false) } }, [pending, summaryHere])
  // 状态是挂载时读的:之后升级补展开(backfillSummaryOpen)把它记成看过了,这里每次画再核一遍。
  if (!enabled || !pending || summaryHere || readSummaryMoved() !== 'pending') return null
  return { done: () => { markSummaryMovedSeen(); setPending(false) } }
}

export function SummaryMovedHint({ onOpen, onDismiss }: { onOpen: () => void; onDismiss: () => void }) {
  const { t } = useI18n()
  return (
    <span className="t2-summary-moved" data-testid="summary-moved-hint">
      <button type="button" className="t2-bgstrip-main" onClick={() => { onDismiss(); onOpen() }}>{t('tsum.moved')}</button>
      <button type="button" className="t2-summary-moved-x" title={t('tsum.movedDismiss')} aria-label={t('tsum.movedDismiss')} onClick={onDismiss}><X size={12} /></button>
    </span>
  )
}

/** Agent 往 Desk 放了新东西(概览不在前台时)对话里冒一枚「Desk · 文件名」胶囊。
 *  只在跑着时算新东西(切会话后异步到的快照不算),Desk 侧板开着时来的不算;点了、概览到过前台、Desk 侧板开过、Desk 清空、切会话 → 消失。 */
export function useDeskChip(sessionId: string | null, running: boolean, summaryHere: boolean): { name: string; dismiss: () => void } | null {
  const top = useApp((s) => {
    const items = sessionId ? s.deskBySession[sessionId]?.items ?? [] : []
    const own = items.slice(0, 2).filter((x) => !x.pin)
    return own.length ? `${own.map((x) => x.key).join('|')}\n${own[0].name ?? ''}` : null
  })
  const deskOpen = useApp((s) => !!sessionId && s.deskBySession[sessionId]?.mode === 'open')
  const seen = useRef({ sessionId, top })
  const [chip, setChip] = useState<{ sessionId: string | null; name: string } | null>(null)
  useEffect(() => {
    const s = seen.current
    if (s.sessionId !== sessionId) { seen.current = { sessionId, top }; setChip(null); return }
    if (!top) setChip(null) // Desk 清空了:胶囊指向的东西没了
    else if (top !== s.top && running && !deskOpen) setChip({ sessionId, name: top.split('\n')[1] || '' }) // 侧板开着 = 已经看得见,不冒
    s.top = top
  }, [sessionId, top, running, deskOpen])
  useEffect(() => { if (summaryHere || deskOpen) setChip(null) }, [summaryHere, deskOpen])
  if (!chip || chip.sessionId !== sessionId || summaryHere) return null
  return { name: chip.name, dismiss: () => setChip(null) }
}

export function DeskChip({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="t2-bgstrip-main t2-desk-chip" data-testid="desk-chip" onClick={onClick}>
      <AgentDeskIcon size={12} />
      <span className="t2-desk-chip-tx">{name ? `Desk · ${name}` : 'Desk'}</span>
    </button>
  )
}
