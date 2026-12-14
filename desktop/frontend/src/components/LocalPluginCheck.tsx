import { useCallback, useEffect, useState } from 'react'
import { pluginWanted, onPluginSetupSettled, usePluginStore, windowPluginStatus } from '../amadeus/plugins/pluginStore'
import { listInstalled, type InstalledItem } from '../services/marketService'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'localCheck.installed': { zh: '本机安装 {version}', en: 'Installed here {version}' },
  'localCheck.enabled': { zh: '已启用', en: 'Enabled' },
  'localCheck.disabled': { zh: '已停用', en: 'Disabled' },
  'localCheck.loaded': { zh: '本窗加载时 {version}', en: 'Loaded in this window {version}' },
  'localCheck.same': { zh: '本窗已加载相同入口代码', en: 'This window loaded the same entry code' },
  'localCheck.manifest': { zh: '清单版本已变，入口代码未变', en: 'Manifest version changed, entry code unchanged' },
  'localCheck.different': { zh: '本窗代码或加载来源与安装项不同', en: 'Window code or source differs from the installation' },
  'localCheck.development': { zh: '本窗使用开发副本', en: 'This window uses a development copy' },
  'localCheck.failed': { zh: '本窗初始化失败', en: 'Setup failed in this window' },
  'localCheck.inactive': { zh: '本窗未加载', en: 'Not loaded in this window' },
  'localCheck.starting': { zh: '本窗加载中', en: 'Loading in this window' },
  'localCheck.unknown': { zh: '暂时无法核对加载来源', en: 'Cannot confirm the loaded source' },
  'localCheck.retry': { zh: '重新检查', en: 'Check again' },
  'localCheck.reading': { zh: '正在读取本机清单', en: 'Reading local inventory' },
  'localCheck.unavailable': { zh: '暂时无法核对本机安装记录', en: 'Local installation records unavailable' },
})

type Row = InstalledItem & { enabled?: boolean } & ReturnType<typeof windowPluginStatus>
export async function readLocalInventory() {
  // Use the local bridge only. Unit pages can resolve plugins over the network.
  if (!window.amadeus?.inspectLocalPlugins || !window.tangu?.marketInstalled || '__FORSION_UNIT_PAGE__' in window) throw new Error('Local inventory unavailable')
  // Android marketInstalled performs install recovery. Use only the locked read-only scan there.
  const mobile = window.tangu.mobile
  const [items, sources] = await Promise.all([
    mobile ? undefined : listInstalled(), window.amadeus.inspectLocalPlugins().catch(() => undefined),
  ])
  const installed = mobile
    ? (sources ?? []).map(s => ({ slug: s.dir ?? s.id, id: s.id, version: s.version }))
    : items?.['amadeus-plugin'] ?? []
  const complete = !sources?.some(s => s.inventoryIncomplete)
  const byId = new Map(sources?.map(s => [s.id, s]))
  const byDir = new Map(sources?.map(s => [s.dir ?? s.id, s]))
  const catalog = new Map(usePluginStore.getState().plugins.map(p => [p.id, p]))
  const plugins: Row[] = installed.map(entry => {
    const source = entry.id ? byId.get(entry.id) : byDir.get(entry.slug)
    const id = entry.id ?? source?.id ?? entry.slug
    const matches = complete && source && (!source.dir || source.dir === entry.slug) && entry.version && entry.version === source.version
    const plugin = catalog.get(id)
    const enabled = plugin && !plugin.dev && (!plugin.dir || plugin.dir === entry.slug) ? pluginWanted(plugin) : undefined
    return { ...entry, id, enabled, ...windowPluginStatus(id, matches ? source : undefined) }
  })
  return { plugins, skills: items?.skill ?? [], engine: items?.plugin ?? [] }
}

export function useLocalInventory() {
  const [data, setData] = useState<Awaited<ReturnType<typeof readLocalInventory>> | null>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(n => n + 1), [])
  const active = usePluginStore(s => s.activeIds)
  const plugins = usePluginStore(s => s.plugins)
  const disabled = usePluginStore(s => s.disabledIds)
  const errors = usePluginStore(s => s.lastSetupError)
  useEffect(() => {
    window.addEventListener('focus', refresh)
    const stop = onPluginSetupSettled(refresh)
    const off = window.tangu?.onMarketUpdateStatus?.(refresh)
    return () => { window.removeEventListener('focus', refresh); stop(); off?.() }
  }, [refresh])
  useEffect(() => {
    let current = true
    setData(undefined)
    readLocalInventory().then(result => { if (current) setData(result) }, () => { if (current) setData(null) })
    return () => { current = false }
  }, [revision, active, plugins, errors, disabled])
  return { data, refresh }
}

export function PluginComparison({ row }: { row: Row }) {
  const { t } = useI18n()
  return <span>
    {t('localCheck.installed', { version: row.version || '?' })} · {row.enabled !== undefined && <>{t(row.enabled ? 'localCheck.enabled' : 'localCheck.disabled')} · </>}{row.loaded && <>{t('localCheck.loaded', { version: row.loaded })} · </>}
    {t(`localCheck.${row.status}`)}
  </span>
}

export function LocalPluginCheck({ slug }: { slug: string }) {
  const { t } = useI18n()
  const { data, refresh } = useLocalInventory()
  const row = data?.plugins.find(p => p.slug === slug)
  return <div className="mk-muted">
    <div role="status">{row ? <PluginComparison row={row} /> : t(data === undefined ? 'localCheck.reading' : 'localCheck.unavailable')}</div>
    <button type="button" className="btn sm ghost" onClick={refresh}>{t('localCheck.retry')}</button>
  </div>
}
