import { useEffect, useRef, useState } from 'react'
import { Network, RefreshCw } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { serviceIds, selectNode, routeLifetime, type CloudService, type RoutePreference, type ServiceRouteState } from '../../../../tangu-agent/src/contracts/cloudServiceRoutes'
import './cloudRouteSettings.css'

registerMessages({
  'cloudRoutes.title': { zh: '云服务线路', en: 'Cloud service routes' },
  'cloudRoutes.intro': { zh: '每项服务独立选路，从下一次请求起生效。', en: 'Choose a route per service. Changes apply to new requests.' },
  'cloudRoutes.extend': { zh: 'Connect 和智库上传需要支持服务线路的 Forsion Extend。', en: 'Connect and vault uploads require a version of Forsion Extend with service routing.' },
  'cloudRoutes.remote': { zh: '当前使用外部引擎。对话和朗读由引擎所在设备选路。', en: 'An external engine handles chat and speech using its own routes.' },
  'cloudRoutes.probe': { zh: '重新探测', en: 'Probe again' },
  'cloudRoutes.busy': { zh: '探测中…', en: 'Probing…' },
  'cloudRoutes.auto': { zh: '自动', en: 'Automatic' },
  'cloudRoutes.direct': { zh: '北京直连', en: 'Beijing direct' },
  'cloudRoutes.hk': { zh: '香港中转', en: 'Via Hong Kong' },
  'cloudRoutes.offline': { zh: '探测均失败，将尝试北京', en: 'Both probes failed · trying Beijing' },
  'cloudRoutes.chat': { zh: 'AI 对话', en: 'AI chat' },
  'cloudRoutes.tts': { zh: '语音朗读', en: 'Text to speech' },
  'cloudRoutes.catalog': { zh: '模型目录', en: 'Model catalog' },
  'cloudRoutes.market': { zh: '插件市场', en: 'Plugin marketplace' },
  'cloudRoutes.connect': { zh: 'Connect 商店', en: 'Connect store' },
  'cloudRoutes.vault': { zh: '智库上传', en: 'Vault uploads' },
  'cloudRoutes.vaultHelp': { zh: '1–50 MiB 文件在上传前单独检查香港插件就绪状态。', en: 'For 1–50 MiB files, the uploader checks the Hong Kong plugin before dispatch.' },
  'cloudRoutes.timing': { zh: '探测为匿名网络往返，不调用模型。自动模式在至少 6 对有效样本中，香港快 50 ms 且快 15%，并赢得至少七成时切换。', en: 'Probes time anonymous network round trips without running models. Automatic mode needs at least 6 pairs, a 50 ms and 15% saving, and a 70% win rate.' },
  'cloudRoutes.noSample': { zh: '待探测', en: 'Awaiting probes' },
  'cloudRoutes.fallback': { zh: '指定节点不可用，临时回退', en: 'Pinned node unavailable · temporary fallback' },
  'cloudRoutes.unavailable': { zh: '不可用', en: 'offline' },
  'cloudRoutes.error': { zh: '无法更新线路设置，请重试。', en: 'Could not update route settings. Please try again.' },
  'cloudRoutes.official': { zh: '适用于蓬洲云官方账号。自定义云端沿用其现有地址。', en: 'For the official Forsion cloud. Custom cloud servers keep their configured URL.' },
})

export function CloudRouteSettings({ external }: { external: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<ServiceRouteState & { extendReady: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const version = useRef(0)
  const api = window.tangu?.cloudRoutes
  useEffect(() => {
    if (!open || !api) return
    let live = true
    const read = () => {
      const ticket = version.current
      void api.get().then(next => { if (live && ticket === version.current) setState(next) })
        .catch(() => { if (live) setError(true) })
    }
    read()
    const timer = setInterval(read, 3000)
    return () => { live = false; clearInterval(timer) }
  }, [open, api])
  if (!api) return null
  async function update(service?: CloudService, pref?: RoutePreference) {
    if (!api) return
    const ticket = ++version.current
    setBusy(true); setError(false)
    try {
      const next = service && pref ? await api.set(service, pref) : await api.get(true)
      if (ticket === version.current) setState(next)
    } catch { if (ticket === version.current) setError(true) }
    finally { if (ticket === version.current) setBusy(false) }
  }
  const fmt = (ms: number | null) => ms === null ? t('cloudRoutes.unavailable') : ms + ' ms'
  return <details className="settings-panel cloud-service-settings" data-setting-anchor="cloud-routes" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Network size={16}/><strong>{t('cloudRoutes.title')}</strong></summary>
    {open && <div className="cloud-service-body">
      <p>{t('cloudRoutes.intro')} {t('cloudRoutes.official')}</p>
      {state && !state.extendReady && <p>{t('cloudRoutes.extend')}</p>}
      {external && <p>{t('cloudRoutes.remote')}</p>}
      <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void update()}><RefreshCw size={13}/> {t(busy ? 'cloudRoutes.busy' : 'cloudRoutes.probe')}</button>
      {error && <p role="alert">{t('cloudRoutes.error')}</p>}
      {serviceIds.map(id => {
        const pref = state?.preferences[id] ?? 'auto'
        const reading = id === 'vault' || !state || Date.now()-state.measuredAt >= routeLifetime ? undefined : state.readings[id]
        const node = selectNode(pref, reading)
        return <div key={id} className="cloud-service-row">
          <div><label htmlFor={'cloud-route-'+id}>{t(`cloudRoutes.${id}`)}</label>
            <small>{id === 'vault' ? t('cloudRoutes.vaultHelp') : reading
              ? t('cloudRoutes.direct')+' '+fmt(reading.direct)+' · '+t('cloudRoutes.hk')+' '+fmt(reading.hk)
              : t('cloudRoutes.noSample')}</small>
            {reading && <small aria-live="polite">{t(`cloudRoutes.${node}`)}{node !== 'offline' && pref !== 'auto' && pref !== node ? ' · '+t('cloudRoutes.fallback') : ''}</small>}
          </div>
          <select id={'cloud-route-'+id} value={pref} disabled={!state || busy || (!state.extendReady && (id === 'vault' || id === 'connect')) || (external && (id === 'chat' || id === 'tts'))}
            onChange={e => void update(id, e.target.value as RoutePreference)}>
            {(['auto','direct','hk'] as const).map(key => <option key={key} value={key}>{t(`cloudRoutes.${key}`)}</option>)}
          </select>
        </div>
      })}
      <p>{t('cloudRoutes.timing')}</p>
    </div>}
  </details>
}
