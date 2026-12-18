import { useEffect, useRef, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'

/** 「概览搬到右栏了」一次性提示:本版第一次启动、布局落盘之前判一次有没有存过布局,结论记在这个键里。
 *  fresh = 新装(不提示,Tangu Space 右栏缺省展开停在概览);pending = 升级(提示一次);done = 点过 / 关掉 / 已经在看概览;
 *  unknown = 有布局键但一个都解析不了(读失败 ≠ 新装:不提示、不改开合)。 */
export const SUMMARY_MOVED_KEY = 'forsion.summaryMoved.v1'
type Verdict = 'fresh' | 'pending' | 'done' | 'unknown'

function readVerdict(): Verdict | null {
  try { return (localStorage.getItem(SUMMARY_MOVED_KEY) as Verdict | null) } catch { return null }
}

/** 启动早期调一次(registerTanguViews 里,布局还原 / 落盘之前)。已有结论不重判;独立窗口不判(它们的布局键另算)。 */
export function decideSummaryMoved(): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (new URLSearchParams(location.search).get('window')) return
    if (localStorage.getItem(SUMMARY_MOVED_KEY)) return
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && (k.startsWith('tangu2_layout') || k.startsWith('tangu2_named_layouts'))) keys.push(k) // 带 :account: 后缀,按前缀认
    }
    let verdict: Verdict = 'fresh'
    if (keys.length) {
      const parsed = keys.some((k) => { try { return !!JSON.parse(localStorage.getItem(k) || 'null') } catch { return false } })
      verdict = parsed ? 'pending' : 'unknown'
    }
    localStorage.setItem(SUMMARY_MOVED_KEY, verdict)
  } catch { /* localStorage 读不了 = 不知道:什么都不记,也就不提示、不展开 */ }
}

/** 新装(从没存过布局):Tangu Space 右栏缺省展开、停在概览。 */
export const summaryFreshInstall = (): boolean => { decideSummaryMoved(); return readVerdict() === 'fresh' } // 幂等:不依赖注册顺序

export function markSummaryMovedSeen(): void {
  try { if (readVerdict() === 'pending') localStorage.setItem(SUMMARY_MOVED_KEY, 'done') } catch { /* 写不进就下回再提示 */ }
}

/** 升级后第一次进对话:输入框上方一枚提示胶囊,点了展开右栏到概览;点过 / 关掉后不再出现。
 *  `summaryHere` = 概览已经在前台跟着这格 —— 这时直接记成看过,不提示。返回 false = 不画。 */
export function useSummaryMovedHint(enabled: boolean, summaryHere: boolean): { done: () => void } | null {
  const [pending, setPending] = useState(() => readVerdict() === 'pending')
  useEffect(() => { if (pending && summaryHere) { markSummaryMovedSeen(); setPending(false) } }, [pending, summaryHere])
  if (!enabled || !pending || summaryHere) return null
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
 *  只在跑着时算新东西(切会话后异步到的快照不算);点了、概览到过前台、Desk 侧板开过、切会话 → 消失。 */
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
    if (top && top !== s.top && running) setChip({ sessionId, name: top.split('\n')[1] || '' })
    s.top = top
  }, [sessionId, top, running])
  useEffect(() => { if (summaryHere || deskOpen) setChip(null) }, [summaryHere, deskOpen])
  if (!chip || chip.sessionId !== sessionId || summaryHere) return null
  return { name: chip.name, dismiss: () => setChip(null) }
}

export function DeskChip({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="t2-bgstrip-main t2-desk-chip" data-testid="desk-chip" onClick={onClick}>
      <Sparkles size={12} />
      <span className="t2-desk-chip-tx">{name ? `Desk · ${name}` : 'Desk'}</span>
    </button>
  )
}
