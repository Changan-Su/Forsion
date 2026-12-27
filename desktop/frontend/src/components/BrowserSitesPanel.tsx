import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Globe, X } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { homeTarget } from '../services/engine/targets'
import { listBrowserSites, revokeBrowserSite, type BrowserSiteGrant } from '../services/backendService'
import type { TanguDesktopConfig } from '../types'
import { SettingsPanel, SettingsRow } from './SettingsPrimitives'
import { formatDate } from '../format/time'

registerMessages({
  'settings.browserSites.hint': {
    zh: 'Tangu 在你自己的标签页上点击、输入、按键、后退之前会先问你。审批卡上点「允许 <网站>」后，那个网站就不再问，会列在这里；在页面里运行代码照旧每次都问。',
    en: 'Tangu asks before clicking, typing, pressing keys or going back on your own tabs. Click “Allow <site>” on an approval card to stop asking for that site; it is listed here. Running code in a page still asks every time.',
  },
  'settings.browserSites.empty': { zh: '还没有放行任何网站。', en: 'No sites allowed yet.' },
  'settings.browserSites.since': { zh: '{date} 放行', en: 'Allowed {date}' },
  'settings.browserSites.revoke': { zh: '撤销', en: 'Remove' },
  'settings.browserSites.unreadable': {
    zh: '放行名单读不了（{error}）。在修好之前，所有网站都会照旧问你。',
    en: 'The allowed-sites list can’t be read ({error}). Until it is fixed, every site asks as before.',
  },
  'settings.browserSites.unavailable': { zh: '当前引擎不支持按网站放行（需要本机引擎）。', en: 'The current engine doesn’t support allowing sites (a local engine is required).' },
  'settings.browserSites.revokeFailed': { zh: '没能撤销：{error}', en: 'Couldn’t remove it: {error}' },
})

const hostOf = (origin: string): string => { try { return new URL(origin).host } catch { return origin } }

const sitesOf = (body: unknown): BrowserSiteGrant[] => {
  const sites = (body as { sites?: unknown } | null)?.sites
  if (!Array.isArray(sites)) throw new Error('missing sites list')
  return sites.filter((s): s is BrowserSiteGrant => typeof (s as BrowserSiteGrant | null)?.origin === 'string')
}

/**
 * 设置 → 浏览器控制:按网站放行的名单(12-07,引擎 services/browserSiteGrants.ts)。审批卡上点「允许 <网站>」加进来,
 * 这里逐个撤销。名单读不了 ≠ 空:照实说读不了、所有网站照旧问(引擎那边也是这么判的),不显示成「还没有放行任何网站」。
 * 卡上放行的那一下不会推送到这里 → 开着设置时 5 秒刷新一次(本机读一个小文件)。
 */
export function BrowserSitesPanel({ cfg }: { cfg: TanguDesktopConfig }): React.ReactElement {
  const { t } = useI18n()
  const [sites, setSites] = useState<BrowserSiteGrant[] | null>(null)
  const [error, setError] = useState<{ kind: 'unreadable' | 'unavailable'; detail: string } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const gen = useRef(0) // 换了引擎 / 撤销之后才回来的旧轮询结果作废

  const load = useCallback(async () => {
    const mine = gen.current
    try {
      const r = await listBrowserSites(homeTarget())
      const next = sitesOf(r)
      if (mine === gen.current) { setSites(next); setError(null) }
    } catch (e: unknown) {
      if (mine !== gen.current) return
      const status = (e as { status?: number })?.status
      const detail = String((e as Error)?.message || e)
      setSites(null)
      setError({ kind: status === 500 ? 'unreadable' : 'unavailable', detail })
    }
  }, [cfg])
  useEffect(() => { gen.current++; setSites(null); setError(null); setNote('') }, [cfg])
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { void load() }, 5000)
    return () => window.clearInterval(timer)
  }, [load])

  const revoke = async (origin: string): Promise<void> => {
    const mine = ++gen.current
    setBusy(origin); setNote('')
    try {
      const r = await revokeBrowserSite(homeTarget(), origin)
      const next = sitesOf(r)
      if (mine === gen.current) { gen.current++; setSites(next) }
    } catch (e: unknown) {
      setNote(t('settings.browserSites.revokeFailed', { error: String((e as Error)?.message || e) }))
      void load()
    } finally {
      setBusy(null)
    }
  }

  const fmt = (iso: string): string => formatDate(iso, { year: 'always' }) // 日期只走 format/time.ts 单源(U-29)

  return (
    <SettingsPanel className="settings-browser-sites-panel" anchor="browser-sites" icon={<Globe size={16} />} title={t('settings.browserSites.title')} description={t('settings.browserSites.hint')}>
      <div className="settings-control-list" data-testid="browser-sites-panel">
        {error ? (
          <SettingsRow anchor="browser-sites-status" label={<span className="hint" style={{ color: error.kind === 'unreadable' ? 'var(--danger)' : 'var(--warning)' }} role="status" data-testid="browser-sites-error">{error.kind === 'unreadable' ? t('settings.browserSites.unreadable', { error: error.detail }) : t('settings.browserSites.unavailable')}</span>} />
        ) : sites === null ? null : sites.length === 0 ? (
          <SettingsRow anchor="browser-sites-status" label={<span className="hint" data-testid="browser-sites-empty">{t('settings.browserSites.empty')}</span>} />
        ) : sites.map((s) => (
          <SettingsRow
            key={s.origin}
            anchor={`browser-sites-${hostOf(s.origin)}`}
            fit="inline"
            label={<span data-testid="browser-site" title={s.origin}>{hostOf(s.origin)}</span>}
            description={fmt(s.grantedAt) ? t('settings.browserSites.since', { date: fmt(s.grantedAt) }) : undefined}
            control={(
              <button type="button" className="btn ghost sm" disabled={busy === s.origin} onClick={() => void revoke(s.origin)} data-testid="browser-site-revoke">
                <X size={12} />{t('settings.browserSites.revoke')}
              </button>
            )}
          />
        ))}
        {note && <SettingsRow anchor="browser-sites-status" label={<span className="hint" style={{ color: 'var(--danger)' }} role="status">{note}</span>} />}
      </div>
    </SettingsPanel>
  )
}
