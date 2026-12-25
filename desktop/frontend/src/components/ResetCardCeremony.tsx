import { ViewportLayer } from '../amadeus/components/Dialogs'
import { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Check, RotateCcw, X } from 'lucide-react'
import { HostLocaleProvider, registerMessages, useI18n } from '../i18n'
import { formatRemaining, isResetCardType, remainingPercent as remainingOf, resetCardHoldings, type AccountQuotaView, type ResetCardType } from '../services/accountQuota'
import './resetCardCeremony.css'

registerMessages({
  'reset.ceremony.eyebrow': { zh: 'FORSION · 重置卡', en: 'FORSION · Reset card' },
  'reset.ceremony.used': { zh: '用掉了 1 张{card}', en: 'Used 1 {card}' },
  'reset.ceremony.title': { zh: '额度已焕新', en: 'Quota restored' },
  'reset.ceremony.both': { zh: '今日与本周额度已恢复', en: "Today's and this week's quota has been restored" },
  'reset.ceremony.dailyLabel': { zh: '今日', en: 'Today' },
  'reset.ceremony.weeklyLabel': { zh: '本周', en: 'This week' },
  'reset.ceremony.remaining': { zh: '重置卡剩余 {n} 张', en: '{n} reset cards remaining' },
  // 分档重置卡(2026-12)的卡全名:用卡动画、头像菜单、提醒条共用,界面上不出现 reset_card_plus 这种代码名
  // 英文卡名句首大写(三端与服务端奖励标签同一写法):Super reset card、Reset card Plus / Pro / Max / Ultra
  'reset.card.name.reset_card': { zh: '超级重置卡', en: 'Super reset card' },
  'reset.card.name.reset_card_plus': { zh: '重置卡 Plus', en: 'Reset card Plus' },
  'reset.card.name.reset_card_pro': { zh: '重置卡 Pro', en: 'Reset card Pro' },
  'reset.card.name.reset_card_max': { zh: '重置卡 Max', en: 'Reset card Max' },
  'reset.card.name.reset_card_ultra': { zh: '重置卡 Ultra', en: 'Reset card Ultra' },
  'reset.ceremony.continue': { zh: '继续使用', en: 'Continue' },
  'reset.ceremony.close': { zh: '关闭', en: 'Close' },
})

export function useResetCardName(): (type: unknown) => string | null {
  const { t } = useI18n()
  return (type) => (isResetCardType(type) ? t(`reset.card.name.${type}`) : null)
}

/** 服务端只收 'both'(周卡 2026-08-05 下线);保留类型名是给调用方一个显式的口径。 */
export type ResetCardScope = 'both'

export interface ResetCardResult {
  scope: ResetCardScope
  before: AccountQuotaView
  after: AccountQuotaView
  remainingCards?: number
  /** 服务端回执里用掉的卡型(分档卡起才有;旧服务端 / 插件调用没有 = 不写是哪张)。 */
  cardType?: string
}

/** 百分比与全端同一口径(services/accountQuota):以服务端剩余量为准,旧宿主只有「已用百分比」时才回退。 */
const remainingPercent = (quota: AccountQuotaView, period: 'daily' | 'weekly'): number | null =>
  remainingOf(quota[`${period}Limit`], quota[`${period}Remaining`], quota[`${period}Percent`])

export function ResetCardCeremony({ result, onClose, returnFocusSelector }: { result: ResetCardResult; onClose: () => void; returnFocusSelector: string }) {
  const { t } = useI18n()
  const cardName = useResetCardName()(result.cardType)
  const closeRef = useRef<HTMLButtonElement>(null)
  const continueRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const rows = useMemo(() => {
    return (['daily', 'weekly'] as const).map((period) => ({
      period,
      before: remainingPercent(result.before, period),
      after: remainingPercent(result.after, period),
    }))
      .filter((row) => row.after !== null)
  }, [result])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current(); return }
      if (event.key !== 'Tab') return
      const first = closeRef.current
      const last = continueRef.current
      if (!first || !last) return
      if (getComputedStyle(last).visibility === 'hidden') {
        event.preventDefault()
        first.focus()
        return
      }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (previousFocus?.isConnected) previousFocus.focus()
      else document.querySelector<HTMLElement>(returnFocusSelector)?.focus()
    }
  }, [returnFocusSelector])

  return createPortal(
    <ViewportLayer className="reset-ceremony-backdrop">
      <section className="reset-ceremony" role="dialog" aria-modal="true" aria-labelledby="reset-ceremony-title" aria-describedby="reset-ceremony-description">
        <button ref={closeRef} className="reset-ceremony-close" aria-label={t('reset.ceremony.close')} onClick={onClose}><X size={16} aria-hidden="true" /></button>
        <div className="reset-ceremony-scene" aria-hidden="true">
          <span className="reset-ceremony-halo" />
          <div className="reset-ceremony-card">
            <div className="reset-ceremony-card-top"><span>FORSION</span><RotateCcw size={19} strokeWidth={1.5} /></div>
            <span className="reset-ceremony-card-mark">F</span>
            <span className="reset-ceremony-card-bottom">QUOTA RESET</span>
            <span className="reset-ceremony-card-sheen" />
          </div>
          <span className="reset-ceremony-seal"><Check size={21} strokeWidth={2.2} /></span>
        </div>
        <div className="reset-ceremony-eyebrow">{cardName ? `FORSION · ${cardName}` : t('reset.ceremony.eyebrow')}</div>
        <h2 id="reset-ceremony-title">{t('reset.ceremony.title')}</h2>
        <p id="reset-ceremony-description">{t('reset.ceremony.both')}</p>
        {cardName && <p className="reset-ceremony-used" data-testid="reset-ceremony-used">{t('reset.ceremony.used', { card: cardName })}</p>}
        {rows.length > 0 && <div className="reset-ceremony-quotas">
          {rows.map(({ period, before, after }) => <div className="reset-ceremony-quota" key={period}>
            <div className="reset-ceremony-quota-copy">
              <span>{t(`reset.ceremony.${period}Label`)}</span>
              <span className="reset-ceremony-values"><span>{before == null ? '—' : formatRemaining(before, '—')}</span><span aria-hidden="true">→</span><strong>{formatRemaining(after, '—')}</strong></span>
            </div>
            <div className="reset-ceremony-track" aria-hidden="true"><span style={{ '--reset-before': `${before ?? 0}%`, '--reset-after': `${after}%` } as React.CSSProperties} /></div>
          </div>)}
        </div>}
        <div className="reset-ceremony-footer">
          {result.remainingCards != null && <span>{t('reset.ceremony.remaining', { n: String(result.remainingCards) })}</span>}
          <button ref={continueRef} className="reset-ceremony-continue" onClick={onClose}>{t('reset.ceremony.continue')}</button>
        </div>
      </section>
    </ViewportLayer>, document.body,
  )
}

/** 不挂在任何组件树上的一次性弹出:菜单用完卡就关了,插件(ctx.app.showResetCardCeremony)也没有 React 树可挂。 */
export function presentResetCardCeremony(result: ResetCardResult, returnFocusSelector = '.ribbon-account, .account-card'): void {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  // 关闭钮的点击还在这棵树的事件里:推到下一拍再卸,免得同步卸载正在派发事件的根
  let closed = false
  const close = (): void => { if (!closed) { closed = true; queueMicrotask(() => { root.unmount(); host.remove() }) } }
  root.render(<HostLocaleProvider><ResetCardCeremony result={result} onClose={close} returnFocusSelector={returnFocusSelector} /></HostLocaleProvider>)
}

// ── 下面放在这个文件里而不是另起一个:它已在 Tangu 界面包的宿主共享表里,共享表只许缩不许增(check:tanguboundary)。
// 分档重置卡(2026-12)的持有行与错误码文案:头像菜单、额度提醒条、用卡动画共用,界面上不出现 reset_card_plus 这种代码名。
registerMessages({
  'reset.card.short.reset_card': { zh: '超级', en: 'Super' },
  'reset.card.held': { zh: '持有重置卡：', en: 'Reset cards held: ' },
  'reset.card.holding': { zh: '{name} ×{n}', en: '{name} ×{n}' },
  'reset.card.tooLowHint': { zh: '{name}：当前会员档位用不了', en: "{name}: can't be used on your current membership tier" },
  'reset.card.tooLowNote': { zh: '（灰色的当前会员档位用不了）', en: ' (greyed out: not usable on your current membership tier)' },
  'reset.card.used': { zh: '已用掉 1 张{card}', en: 'Used 1 {card}' },
  'reset.card.usedGeneric': { zh: '已用掉 1 张重置卡', en: 'Used 1 reset card' },
  'reset.card.err.invalidType': { zh: '这种重置卡用不了，请刷新后再试', en: "This reset card type isn't valid. Refresh and try again." },
  'reset.card.err.notForSale': { zh: '超级重置卡不出售，只能通过活动或发放获得', en: "Super reset cards aren't sold. You can only get them from events or grants." },
  'reset.card.err.tierTooLow': { zh: '你手里的重置卡档位低于当前会员，用不了', en: 'Your reset cards are below your current membership tier and can’t be used' },
  'reset.card.err.notInitialized': { zh: '额度还没准备好，请稍后再试', en: "Your quota isn't ready yet. Try again in a moment." },
  'reset.card.err.noCard': { zh: '没有可用的重置卡', en: 'No reset card available' },
})

/** 用卡失败回包 → 人话;认不出的错误码返回 null,调用方照旧用 detail / 通用失败文案。 */
export function resetCardErrorKey(json: { error?: unknown; code?: unknown } | null | undefined): string | null {
  switch (json?.error ?? json?.code) {
    case 'reset_card_tier_too_low': return 'reset.card.err.tierTooLow'
    case 'quota_not_initialized': return 'reset.card.err.notInitialized'
    case 'invalid_card_type': return 'reset.card.err.invalidType'
    case 'RESET_CARD_NOT_FOR_SALE': return 'reset.card.err.notForSale'
    case 'no_reset_card': return 'reset.card.err.noCard'
    default: return null
  }
}

/** 「超级 ×1 · Max ×2」:只列张数 > 0 的卡型,当前档用不了的变灰并带说明。旧服务端(没有 resetCardsByType)不画。 */
export function ResetCardHoldings({ quota, className }: { quota: Pick<AccountQuotaView, 'resetCards' | 'resetCardsByType' | 'resetCardUsableTypes'> | null | undefined; className?: string }) {
  const { t } = useI18n()
  const rows = resetCardHoldings(quota)
  if (!rows?.length) return null
  return <span className={['reset-card-holdings', className].filter(Boolean).join(' ')} data-testid="reset-card-holdings">
    <span className="reset-card-holdings-label">{t('reset.card.held')}</span>
    {rows.map((row, i) => {
      const name = t(`reset.card.name.${row.type as ResetCardType}`)
      return <span key={row.type}>
        {i > 0 && <span aria-hidden="true"> · </span>}
        <span
          className="reset-card-holding"
          data-card-type={row.type}
          data-usable={row.usable === false ? 'false' : undefined}
          title={row.usable === false ? t('reset.card.tooLowHint', { name }) : name}
        >{t('reset.card.holding', { name: row.type === 'reset_card' ? t('reset.card.short.reset_card') : TIER_LABEL[row.type], n: String(row.count) })}</span>
      </span>
    })}
    {/* 置灰原因写出来,不只靠悬停 title(键盘 / 触屏看不到) */}
    {rows.some((row) => row.usable === false) && <span className="reset-card-holdings-note">{t('reset.card.tooLowNote')}</span>}
  </span>
}

/** 会员档名是专名,中英同形,不进词条。 */
const TIER_LABEL: Record<string, string> = { reset_card_plus: 'Plus', reset_card_pro: 'Pro', reset_card_max: 'Max', reset_card_ultra: 'Ultra' }

/** 用卡成功但用卡后的额度不知道时的提示:写明用掉的是哪张(回执 cardType),认不出就泛称。 */
export function resetCardUsedText(t: (key: string, vars?: Record<string, string>) => string, cardType: unknown): string {
  return isResetCardType(cardType) ? t('reset.card.used', { card: t(`reset.card.name.${cardType}`) }) : t('reset.card.usedGeneric')
}
