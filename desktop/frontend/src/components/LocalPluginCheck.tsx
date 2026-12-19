import { useCallback, useEffect, useState } from 'react'
import { pluginWanted, onPluginSetupSettled, verifiedPluginSwitch, usePluginStore, windowPluginStatus } from '../amadeus/plugins/pluginStore'
import { readPluginRuntime, type EnginePluginRuntime } from '../services/engine/pluginRuntime'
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
  'localCheck.engine': { zh: '引擎 · {id}', en: 'Engine · {id}' },
  'localCheck.engineNone': { zh: '引擎部分不适用', en: 'Engine not applicable' },
  'localCheck.engineUnknown': { zh: '本机引擎状态未确认', en: 'Local engine status unconfirmed' },
  'localCheck.engineLoaded': { zh: '引擎已加载 {version}', en: 'Engine loaded {version}' },
  'localCheck.enginePending': { zh: '引擎插件正在启停', en: 'Engine plugin starting or stopping' },
  'localCheck.engineFailed': { zh: '引擎插件加载失败', en: 'Engine plugin failed to load' },
  'localCheck.engineInactive': { zh: '引擎插件未运行', en: 'Engine plugin inactive' },
  'localCheck.engineManifest': { zh: '清单版本变化，代码未变', en: 'Manifest version changed, code unchanged' },
  'localCheck.engineDifferent': { zh: '引擎代码或包解析配置与磁盘不同', en: 'Engine code or package resolution differs from disk' },
  'localCheck.engineUnreadable': { zh: '无法确认引擎代码是否一致', en: 'Cannot confirm whether engine code matches' },
  'localCheck.engineRestart': { zh: '需重启助理引擎才能加载此版本', en: 'Restart the assistant engine to load this version' },
  'localCheck.reloadWindow': { zh: '请在本窗口重新加载插件', en: 'Reload plugins in this window' },
  'localCheck.unverified': { zh: '功能未验证', en: 'Functionality unverified' },
  'localCheck.switchVerified': { zh: '本窗已验证「{label}」开关保存和回读，其他功能未验证', en: 'This window verified saving and reading back “{label}”. Other features unverified' },
  'localCheck.retry': { zh: '重新检查', en: 'Check again' },
  'localCheck.reading': { zh: '正在读取本机清单', en: 'Reading local inventory' },
  'localCheck.unavailable': { zh: '暂时无法核对本机安装记录', en: 'Local installation records unavailable' },
})

type Row = InstalledItem & { enabled?: boolean; engineIds?: string[] } & ReturnType<typeof windowPluginStatus>
export async function readLocalInventory(engineOnly = false) {
  // Use the local bridge only. Unit pages can resolve plugins over the network.
  if (!window.tangu || window.tangu.unitPage || '__FORSION_UNIT_PAGE__' in window
    || (!window.tangu.mobile && !window.tangu.marketInstalled)
    || (!engineOnly && !window.amadeus?.inspectLocalPlugins)) throw new Error('Local inventory unavailable')
  // Android marketInstalled performs install recovery. Use only the locked read-only scan there.
  const mobile = window.tangu.mobile
  const [items, sources] = await Promise.all([
    mobile ? undefined : listInstalled(), engineOnly ? undefined : window.amadeus?.inspectLocalPlugins?.().catch(() => undefined),
  ])
  if (mobile && !sources) throw new Error('Local inventory unavailable')
  const installed = mobile
    ? (sources ?? []).map(s => ({ slug: s.dir ?? s.id, id: s.id, version: s.version }))
    : items?.['amadeus-plugin'] ?? []
  const complete = sources && !sources.some(s => s.inventoryIncomplete)
  const byId = new Map(sources?.map(s => [s.id, s]))
  const byDir = new Map(sources?.map(s => [s.dir ?? s.id, s]))
  const catalog = new Map(usePluginStore.getState().plugins.map(p => [p.id, p]))
  const plugins: Row[] = installed.map(entry => {
    const source = entry.id ? byId.get(entry.id) : byDir.get(entry.slug)
    const id = entry.id ?? source?.id ?? entry.slug
    const matches = complete && source && (!source.dir || source.dir === entry.slug) && entry.version && entry.version === source.version
    const plugin = catalog.get(id)
    const enabled = plugin && !plugin.dev && (!plugin.dir || plugin.dir === entry.slug) ? pluginWanted(plugin) : undefined
    const engineIds = matches && !source.dev && (!source.bundle?.dir || source.bundle.dir === entry.slug)
      ? source.bundle?.enginePlugins ?? [] : undefined
    return { ...entry, id, enabled, engineIds, ...windowPluginStatus(id, matches ? source : undefined) }
  })
  return { plugins, skills: items?.skill ?? [], engine: items?.plugin ?? [] }
}

export function useLocalInventory(engineOnly = false) {
  const [data, setData] = useState<Awaited<ReturnType<typeof readLocalInventory>> | null>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(n => n + 1), [])
  const active = usePluginStore(s => s.activeIds)
  const plugins = usePluginStore(s => s.plugins)
  const disabled = usePluginStore(s => s.disabledIds)
  const errors = usePluginStore(s => s.lastSetupError)
  useEffect(() => {
    const visible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('focus', refresh)
    const stop = onPluginSetupSettled(refresh)
    const off = window.tangu?.onMarketUpdateStatus?.(refresh)
    return () => {
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('focus', refresh)
      stop()
      off?.()
    }
  }, [refresh])
  useEffect(() => {
    let current = true
    setData(undefined)
    readLocalInventory(engineOnly).then(result => { if (current) setData(result) }, () => { if (current) setData(null) })
    return () => { current = false }
  }, [revision, active, plugins, errors, disabled, engineOnly])
  return { data, refresh }
}

export function PluginComparison({ row }: { row: Row }) {
  const { t } = useI18n()
  return <span>
    {t('localCheck.installed', { version: row.version || '?' })} · {row.enabled !== undefined && <>{t(row.enabled ? 'localCheck.enabled' : 'localCheck.disabled')} · </>}{row.loaded && <>{t('localCheck.loaded', { version: row.loaded })} · </>}
    {t(`localCheck.${row.status}`)}
  </span>
}

/** store = 宿主的安装记录写着从商店装的:这一行「功能未验证」说的是本窗没做功能自检,放在商店安装上读起来像对这个插件的警告,
 *  所以不显示;不换成任何「已验证」的说法(开关保存回读核过的那句照显示)。 */
export function PluginFeatureCheck({ id, store = false }: { id?: string; store?: boolean }) {
  const { t } = useI18n()
  const label = id && verifiedPluginSwitch(id)
  if (!label && store) return null
  return <div className="mk-muted" data-plugin-feature-check role="status">
    {label ? t('localCheck.switchVerified', { label }) : t('localCheck.unverified')}
  </div>
}

function EngineCheck({ id, entry, standalone }: { id: string; entry: InstalledItem; standalone: boolean }) {
  const { slug, version } = entry
  const { t } = useI18n()
  // A completed inventory read is a new observation even if the version string
  // is unchanged. React may batch loading and ready into a single render.
  const [result, setResult] = useState<{ entry: InstalledItem; value: EnginePluginRuntime | null }>()
  const runtime = result?.entry === entry ? result.value : undefined
  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(() => { abort.abort(); setResult({ entry, value: null }) }, 4000)
    void readPluginRuntime(id, slug, standalone ? 'plugin' : 'bundle', abort.signal).then(r => {
      clearTimeout(timer)
      if (!abort.signal.aborted) setResult({ entry, value: r ?? null })
    })
    return () => { clearTimeout(timer); abort.abort() }
  }, [id, slug, standalone, entry])
  const loaded = runtime?.state === 'active' && runtime.loadedVersion
  const disk = standalone ? version : runtime?.diskVersion
  const detail = !runtime ? t(runtime === undefined ? 'localCheck.reading' : 'localCheck.engineUnknown')
    : runtime.state === 'inactive' ? t('localCheck.engineInactive')
    : runtime.state === 'failed' ? t('localCheck.engineFailed')
    : runtime.state === 'pending' ? t('localCheck.enginePending')
    : !loaded ? t('localCheck.engineUnknown')
    : !disk || disk !== runtime.diskVersion || runtime.comparison === 'unknown' ? t('localCheck.engineUnreadable')
    : runtime.comparison === 'different' ? t('localCheck.engineDifferent')
    : runtime.comparison === 'manifest' ? t('localCheck.engineManifest') : ''
  return <div data-plugin-engine-check={id}>
    {t('localCheck.engine', { id })}
    {disk && <> · {t('localCheck.installed', { version: disk })}</>}
    {loaded && <> · {t('localCheck.engineLoaded', { version: loaded })}</>}
    {detail && <> · {detail}</>}
    {runtime?.needsRestart && <div>{t('localCheck.engineRestart')}</div>}
  </div>
}

export function LocalPluginCheck({ slug, engineOnly = false, store = false }: { slug: string; engineOnly?: boolean; store?: boolean }) {
  const { t } = useI18n()
  const { data, refresh } = useLocalInventory(engineOnly)
  const row = !engineOnly ? data?.plugins.find(p => p.slug === slug) : undefined
  const engine = engineOnly ? data?.engine.find(p => p.slug === slug) : undefined
  const entry = row ?? engine
  const ids = window.tangu?.mobile ? [] : engine?.id ? [engine.id] : row?.engineIds
  useEffect(() => {
    const off = window.tangu?.onBackendStatus?.(refresh)
    // Standalone engine cards can mount without the renderer plugin bootstrap.
    const offPeer = window.tangu?.onMainAction?.((action, payload) => {
      if (action !== 'extensions-changed' || !payload) return
      try { if (JSON.parse(payload)?.type === 'plugin-runtime') refresh() } catch { /* unrelated payload */ }
    })
    window.addEventListener('forsion:plugin-runtime-changed', refresh)
    return () => {
      off?.()
      offPeer?.()
      window.removeEventListener('forsion:plugin-runtime-changed', refresh)
    }
  }, [refresh])
  return <div className="mk-muted" data-plugin-check={slug} style={{ overflowWrap: 'anywhere' }}>
    <div role="status">
      {row && <PluginComparison row={row} />}
      {row?.status === 'different' && <div>{t('localCheck.reloadWindow')}</div>}
      {!row && !engine && t(data === undefined ? 'localCheck.reading' : 'localCheck.unavailable')}
      {engine && !engine.id && t('localCheck.installed', { version: engine.version || '?' })}
      {entry && (!ids ? <div>{t('localCheck.engineUnknown')}</div>
        : !ids.length ? <div>{t('localCheck.engineNone')}</div>
        : ids.map(id => <EngineCheck key={id} id={id} entry={entry} standalone={engineOnly} />))}
    </div>
    <PluginFeatureCheck id={row?.status === 'same' ? row.id : undefined} store={store} />
    <button type="button" className="btn sm ghost" onClick={refresh}>{t('localCheck.retry')}</button>
  </div>
}
