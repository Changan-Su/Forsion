/** 对话里的商店推荐卡。Agent 主动提的(工具结果带 offer)多一颗「不感兴趣」,点了收成一行、可以撤销;
 *  用户自己要来的卡、老引擎(没有这个接口)、读不到状态时都没有这颗按钮。 */
import React, { useEffect, useMemo, useState } from 'react'
import { CircleX } from 'lucide-react'
import type { ToolEvent } from '../../types'
import { registerMessages, useI18n } from '../../i18n'
import { MarketPluginCards } from '../../components/MarketPluginCards'
import { marketplaceItemsOf } from '../../../../shared/marketplace'
import { answerStoreOffer, getStoreOffers, type StoreOfferStatus } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'

registerMessages({
  'storeOffer.dismissed': { zh: '不再推荐 {name}', en: '{name} won’t be suggested again' },
  'storeOffer.undo': { zh: '撤销', en: 'Undo' },
})

export function StoreOfferCards({ event, sessionId }: { event: ToolEvent; sessionId?: string }): React.ReactElement | null {
  const { t } = useI18n()
  const item = useMemo(() => marketplaceItemsOf(event.result)[0], [event.result])
  const [status, setStatus] = useState<StoreOfferStatus | null>(null)
  const [busy, setBusy] = useState(false)
  // 用户自己要来的卡不带 offer:以前点过「不感兴趣」也照样是完整的卡
  const id = useMemo(() => { try { return JSON.parse(event.result || '').offer === true ? item?.id : undefined } catch { return undefined } }, [event.result, item])
  useEffect(() => {
    if (!id || !sessionId) return
    let alive = true
    getStoreOffers(targetForSession(sessionId), [id]).then((r) => { if (alive) setStatus(r[id] ?? null) }, () => {})
    return () => { alive = false }
  }, [id, sessionId])
  const answer = async (action: 'dismiss' | 'undo' | 'installed'): Promise<void> => {
    if (!id || !sessionId || busy) return
    setBusy(true)
    try { setStatus((await answerStoreOffer(targetForSession(sessionId), id, action)).status) } catch { /* 没记上:卡片留在原样,可以再点 */ } finally { setBusy(false) }
  }
  if (status === 'dismissed' && item) return (
    <div className="t2-dim t2-dm-receipt t2-store-offer-off" data-store-offer="dismissed">
      <CircleX size={12} /><span>{t('storeOffer.dismissed', { name: item.name })}</span>
      <button type="button" disabled={busy} data-store-offer-undo onClick={() => void answer('undo')}>{t('storeOffer.undo')}</button>
    </div>
  )
  return <MarketPluginCards event={event} onDismiss={status === 'shown' ? () => void answer('dismiss') : undefined}
    onInstalled={status ? () => void answer('installed') : undefined} />
}
