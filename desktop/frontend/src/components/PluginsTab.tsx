/**
 * 设置 → 插件管理(Obsidian 风):列出所有插件(内置 + 文件夹)+ 启用开关。
 * 有 settings 的插件(开着关着都算),设置页在左栏「扩展 › 插件设置」下(见 SettingsModal,方案 P4),此处给「设置」直达按钮。
 * 插件清单与 agents 由 SettingsModal 统一持有并下传(避免双拉,启用态变更即时反映到 nav)。仅本地后端可用。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { setPluginEnabled, installPluginFromNpm, rescanPlugins, type PluginInfo } from '../services/backendService'
import { panelToast } from './PanelNotice'
import { PluginUninstallDialog } from './UninstallDialog'
import { uninstallEnginePlugin } from './pluginUninstall'
import { LocalPluginVersions } from './MarketPluginAutoUpdate'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import type { TanguDesktopConfig } from '../types'
import { useI18n } from '../i18n'
import { PluginLogo } from './PluginLogo'
import { ReasonSwitch, reportEnginePluginToggle, type LifecycleReason } from './PluginReasons'
import { homeTarget } from '../services/engine/targets'
import { announcePluginRuntimeChanged } from '../pluginRuntimeCheck'
import { dependentsOf, unmetDependencies } from '@amadeus/plugins/pluginDeps'

export const PluginsTab: React.FC<{
  cfg: TanguDesktopConfig
  plugins: PluginInfo[] | null
  onReload: () => void
  onOpenSettings: (id: string) => void
}> = ({ cfg, plugins, onReload, onOpenSettings }) => {
  const refreshAfterChange = () => {
    announcePluginRuntimeChanged()
    onReload()
  }
  const { t, locale } = useI18n()
  const nm = (p: PluginInfo): string => (locale === 'en' && p.nameEn ? p.nameEn : p.name)
  const ds = (p: PluginInfo): string => (locale === 'en' && p.descriptionEn ? p.descriptionEn : p.description)

  // 用户目录(~/.tangu/plugins)里的 manifest id 集合:只有这些可卸载(<pkg>/plugins 首方插件删不到,不给按钮)。
  const [userIds, setUserIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    window.tangu?.pluginsUserInstalled?.().then((l) => setUserIds(new Set(l.map((x) => x.id)))).catch(() => {})
  }, [plugins])

  // Forsion 捆绑包内嵌的引擎插件不在此单列(在统一插件页的对应插件卡片里随父插件启停级联管理)。
  // 仅隐藏「当前胜出实例真来自 bundle」的行:用户目录手装同 id(loader 优先级更高)或首方内置同 id
  // 时,胜出的不是 bundle 版,必须照常单列管理,不许按 id 一刀切隐藏(codex P1-5)。
  const amPlugins = usePluginStore((s) => s.plugins)
  const bundleOwned = useMemo(() => new Set(amPlugins.flatMap((p) => p.bundle?.enginePlugins ?? [])), [amPlugins])
  const shown = useMemo(
    () => (plugins ? plugins.filter((p) => !(bundleOwned.has(p.id) && p.source === 'folder' && !userIds.has(p.id))) : null),
    [plugins, bundleOwned, userIds],
  )
  const hiddenCount = (plugins?.length ?? 0) - (shown?.length ?? 0)

  // 从 npm 一条命令装引擎插件。
  const [spec, setSpec] = useState('')
  const [preferMirror, setPreferMirror] = useState(false)
  const [installing, setInstalling] = useState(false)

  // 前置插件(引擎侧 requiresPlugins,口径同桌面 pluginDeps):开着却休眠的,引擎给 waitingFor;关着的这里自己算 ——
  // 前置没齐就开不了。旧引擎不给 active / version / requiresPlugins,一切按「没声明」处理。
  const sep = t('common.listSep')
  const nodes = useMemo(() => (plugins ?? []).map((x) => ({ id: x.id, version: x.version ?? '', requiresPlugins: x.requiresPlugins })), [plugins])
  const running = (x: PluginInfo): boolean => x.active ?? x.enabled
  const byId = (id: string): PluginInfo | undefined => plugins?.find((x) => x.id === id)
  const label = (id: string): string => { const q = byId(id); return q ? nm(q) : id }
  const missingFor = (p: PluginInfo): string[] => p.enabled
    ? (p.waitingFor ?? []).map((w) => w.id)
    : unmetDependencies(nodes.find((n) => n.id === p.id)!, nodes, (id) => { const q = byId(id); return !!q && running(q) }, (id) => !!byId(id)?.enabled).map((u) => u.dep.id)
  const runningDependents = (p: PluginInfo): PluginInfo[] =>
    dependentsOf(p.id, nodes).map((n) => byId(n.id)!).filter((x) => x && running(x))

  const toggle = async (p: PluginInfo, reason?: LifecycleReason): Promise<void> => {
    const deps = p.enabled ? runningDependents(p) : []
    if (deps.length && !window.confirm(t('settings.plugins.disableDependents', { name: nm(p), list: deps.map(nm).join(sep) }))) return
    try {
      await setPluginEnabled(homeTarget(), p.id, !p.enabled)
      reportEnginePluginToggle(p, !p.enabled, reason) // 匿名遥测 plugin_lifecycle(v3 补上引擎插件开关的漏报)
      refreshAfterChange()
    } catch { /* ignore */ }
  }

  // 运行期重扫:新装 / 更新 / 移除的插件即时生效(引擎 10-02 起热插拔;破不了模块缓存的更新仍要重启,needsRestart 会说)。
  const [rescanning, setRescanning] = useState(false)
  const doRescan = async (): Promise<void> => {
    setRescanning(true)
    try {
      const r = await rescanPlugins(homeTarget())
      const n = r.addedIds.length + (r.reloadedIds?.length ?? 0) + (r.removedIds?.length ?? 0)
      const msg = n ? t('settings.plugins.rescanAdded', { n: String(n) }) : t('settings.plugins.rescanNone')
      panelToast(r.needsRestart ? `${msg} · ${t('settings.plugins.needsRestartHint')}` : msg)
      refreshAfterChange()
    } catch (e: any) {
      panelToast(e?.message || String(e), true)
    } finally { setRescanning(false) }
  }

  // 卸载走统一确认框(components/UninstallDialog):插件文件与设置由引擎挪进回收站(?trash=1;可勾「保留设置」),删完 6 秒内可撤销。
  const [asking, setAsking] = useState<PluginInfo | null>(null)
  const uninstall = async (p: PluginInfo, opts: { keepSettings: boolean; reason?: string }): Promise<void> => {
    if (await uninstallEnginePlugin(p.id, nm(p), opts)) refreshAfterChange()
  }

  const doInstall = async (): Promise<void> => {
    const s = spec.trim()
    if (!s) return
    const norm = s.startsWith('npm:') ? s : `npm:${s}`
    if (!window.confirm(t('settings.plugins.npmInstallConfirm', { spec: norm }))) return
    setInstalling(true)
    try {
      const r = await installPluginFromNpm(homeTarget(), norm, preferMirror)
      panelToast(t('settings.plugins.installed', { id: r.id, version: r.version }))
      setSpec('')
      refreshAfterChange()
    } catch (e: any) {
      panelToast(e?.message || String(e), true)
    } finally { setInstalling(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 6 }}>
        {window.tangu?.openPluginsDir && (
          <button className="btn ghost sm" onClick={() => void window.tangu?.openPluginsDir?.()}>{t('settings.plugins.openFolder')}</button>
        )}
        <button className="btn ghost sm" title={t('settings.plugins.rescanHint')} disabled={rescanning} onClick={() => void doRescan()}>
          {rescanning ? t('settings.plugins.rescanning') : t('settings.plugins.rescan')}
        </button>
      </div>
      <div style={{ border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-lg, 16px)', padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 'var(--ui-font-meta, 12px)', fontWeight: 600 }}>{t('settings.plugins.npmInstallTitle')}</div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="input"
            placeholder="npm:@scope/plugin[@version]"
            value={spec}
            disabled={installing}
            onChange={(e) => setSpec(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void doInstall() }}
            style={{ flex: 1, minWidth: 200 }}
          />
          <label style={{ fontSize: 'var(--ui-font-caption, 11px)', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
            <input type="checkbox" checked={preferMirror} onChange={(e) => setPreferMirror(e.target.checked)} />
            {t('settings.plugins.preferMirror')}
          </label>
          <button className="btn sm" onClick={() => void doInstall()} disabled={installing || !spec.trim()}>
            {installing ? t('settings.plugins.installing') : t('settings.plugins.installBtn')}
          </button>
        </div>
        <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>{t('settings.plugins.npmInstallHint')}</div>
      </div>
      {hiddenCount > 0 && <div className="hint">{t('settings.plugins.bundleOwnedHint', { n: String(hiddenCount) })}</div>}
      {!shown
        ? <div className="hint">{t('common.loading')}</div>
        : !shown.length
          ? <div className="hint">{t('settings.plugins.empty')}</div>
          : shown.map((p) => (
        <div key={p.id} data-engine-plugin={p.id} style={{ border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-lg, 16px)', padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <PluginLogo url={p.iconUrl} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <b style={{ fontSize: 'var(--ui-font-body, 13px)' }}>{nm(p)}</b>
                <span style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-xs)', padding: '0 4px' }}>
                  {p.source === 'folder' ? t('settings.plugins.folder') : t('settings.plugins.builtin')}
                </span>
                {p.needsRestart && (
                  <span title={t('settings.plugins.needsRestartHint')} style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--warn, #b8860b)', border: 'var(--border-width) solid var(--warn, #b8860b)', borderRadius: 'var(--radius-xs)', padding: '0 4px' }}>
                    {t('settings.plugins.needsRestart')}
                  </span>
                )}
                {p.enabled && !running(p) && (p.waitingFor?.length ? (
                  <span data-plugin-waiting title={p.waitingFor.map((w) => label(w.id)).join(sep)} style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--warn, #b8860b)', border: 'var(--border-width) solid var(--warn, #b8860b)', borderRadius: 'var(--radius-xs)', padding: '0 4px' }}>
                    {t('settings.plugins.waitingDeps')}
                  </span>
                ) : p.lastError ? (
                  <span data-plugin-failed title={p.lastError} style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--danger, #c0392b)', border: 'var(--border-width) solid var(--danger, #c0392b)', borderRadius: 'var(--radius-xs)', padding: '0 4px' }}>
                    {t('settings.plugins.loadFailed')}
                  </span>
                ) : p.settling ? (
                  <span data-plugin-settling title={t('settings.plugins.settlingHint')} style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-xs)', padding: '0 4px' }}>
                    {t('settings.plugins.settling')}
                  </span>
                ) : null)}
              </div>
              <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', marginTop: 2 }}>{ds(p)}</div>
            </div>
            {p.settings && (
              <button className="btn ghost sm" onClick={() => onOpenSettings(p.id)}>{t('settings.plugins.openSettings')}</button>
            )}
            {p.source === 'folder' && userIds.has(p.id) && (
              <button className="btn ghost sm" style={{ color: 'var(--danger, #c0392b)' }} onClick={() => setAsking(p)}>
                {t('settings.plugins.uninstall')}
              </button>
            )}
            {(() => {
              const blocked = !p.enabled && missingFor(p).length > 0 // 关着、前置又没齐 → 开不了
              return (
                <span title={blocked ? t('settings.plugins.needsDepsToEnable', { list: missingFor(p).map(label).join(sep) }) : undefined}>
                  <ReasonSwitch checked={p.enabled} disabled={blocked} label={nm(p)} onChange={(_on, reason) => void toggle(p, reason)} />
                </span>
              )
            })()}
          </div>
          {p.source === 'folder' && userIds.has(p.id) && (
            <LocalPluginVersions type="plugin" pluginId={p.id} name={nm(p)} say={panelToast}
              onRolledBack={async () => { const r = await rescanPlugins(homeTarget()).catch(() => null); refreshAfterChange(); return { restart: !r || !!r.needsRestart } }} />
          )}
        </div>
      ))}
      {asking && <PluginUninstallDialog
        name={nm(asking)}
        warning={asking.enabled && runningDependents(asking).length ? t('settings.plugins.uninstallDependents', { name: nm(asking), list: runningDependents(asking).map(nm).join(sep) }) : undefined}
        onConfirm={(opts) => void uninstall(asking, opts)}
        onClose={() => setAsking(null)} />}
    </div>
  )
}
