import { useEffect, useState, useSyncExternalStore } from 'react'
import { MapPin } from 'lucide-react'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { answerPointOffer, nextPointOffer, pointSuggestionRevision, subscribePointSuggestions, watchPointPreview, type SettingsPreview } from '../amadeus/plugins/addons/pointSuggestions'
import type { MarketPluginUpdate } from '../../../shared/marketPluginUpdates'
import { windowKind } from '../windowKind'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { registerMessages, translate, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'

registerMessages({
  'addonPoint.ask': { zh: '建议「{name}」作者把 {point} 设为稳定位置？', en: 'Suggest a stable point at {point} to the author of {name}?' },
  'addonPoint.explain': { zh: '这台设备上已有 {count} 个不同拓展挂在 {view} 的 {point}。只把下面五项经商店发给作者。', en: '{count} different add-ons used {point} in {view} on this device. Only these five fields go to the author through the store.' },
  'addonPoint.listing': { zh: '商店条目（含 ID）', en: 'Store listing and ID' },
  'addonPoint.version': { zh: '版本', en: 'Version' },
  'addonPoint.view': { zh: '视图', en: 'View' },
  'addonPoint.location': { zh: '公开位置', en: 'Public location' },
  'addonPoint.count': { zh: '不同拓展数', en: 'Distinct add-ons' },
  'addonPoint.private': { zh: '不向作者发送原始选择器、界面截图或文字、笔记原文、账号、拓展名单、代码或安装包。', en: 'The author won’t receive raw selectors, screenshots, interface text, notes, account details, add-on names, code or packages.' },
  'addonPoint.once': { zh: '只同意这一次，下次还会再问。', en: 'This is a one-time choice. We’ll ask again next time.' },
  'addonPoint.decline': { zh: '不发送', en: 'Don’t send' },
  'addonPoint.send': { zh: '仅发送这一次', en: 'Send once' },
  'addonPoint.failed': { zh: '没能确认建议已发出，不会自动重试。', en: 'Couldn’t confirm delivery. There will be no automatic retries.' },
})

export function AddonPointSuggestionNotice({ base, item }: { base: AmadeusPlugin; item: MarketPluginUpdate }) {
  const { t } = useI18n()
  useSyncExternalStore(subscribePointSuggestions, pointSuggestionRevision)
  const account = useApp(s => s.authInfo?.loggedIn ? s.authInfo.accountId : null)
  const floating = windowKind() === 'floating'
  const [preview, setPreview] = useState<SettingsPreview>()
  useEffect(() => {
    setPreview(undefined)
    if (!floating || !account || !MARKET_ITEM_ID.test(base.id)) return
    return watchPointPreview(base, account, setPreview, () => {
      const app = useApp.getState()
      if (app.authInfo?.accountId === account) app.toast(translate('addonPoint.failed'), true)
    })
  }, [base, account, floating])
  const offer = floating ? preview?.offer : nextPointOffer(base)
  if (!offer || item.id !== offer.parentId || !item.name || base.version !== offer.parentVersion || !account || !window.tangu?.cloudFetch) return null
  const { name } = item
  const { viewId, point, count, parentVersion } = offer
  const answer = async (choice: 'send' | 'decline') => {
    if (floating) return preview?.answer(choice)
    const result = await answerPointOffer(base.id, offer, choice, account)
    const app = useApp.getState()
    if (result === 'failed' && app.authInfo?.accountId === account) app.toast(t('addonPoint.failed'), true)
  }
  return (
    <div className="plugin-card plugin-addons-notice" data-addon-point-ask={base.id}>
      <div className="plugin-addons-notice-item">
        <div className="plugin-addons-notice-text">
          <MapPin size={14} aria-hidden />
          <div className="addon-point-ask">
            <b>{t('addonPoint.ask', { name, point: point.name })}</b>
            <p>{t('addonPoint.explain', { count, view: viewId, point: point.name })}</p>
            <dl>
              <div><dt>{t('addonPoint.listing')}</dt><dd title={offer.parentId}>{name}</dd></div>
              <div><dt>{t('addonPoint.version')}</dt><dd>{parentVersion}</dd></div>
              <div><dt>{t('addonPoint.view')}</dt><dd>{viewId}</dd></div>
              <div><dt>{t('addonPoint.location')}</dt><dd>{point.name}</dd></div>
              <div><dt>{t('addonPoint.count')}</dt><dd>{count}</dd></div>
            </dl>
            <p>{t('addonPoint.private')}</p>
          </div>
        </div>
        <div className="plugin-addons-notice-actions addon-point-actions">
          <span>{t('addonPoint.once')}</span>
          <div>
            <button type="button" className="btn ghost sm" onClick={() => void answer('decline')}>{t('addonPoint.decline')}</button>
            <button type="button" className="btn primary sm" onClick={event => {
              if (event.isTrusted === true) void answer('send')
            }}>{t('addonPoint.send')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
