/**
 * 设置里的两个独立面板(SettingsModal 两个 tab):
 *  - NotificationsTab(通知):总开关 + 测试 + 内置事件开关 + 每插件通知开关(ctx.notify 来源,事件 plugin:<id>)
 *  - StatusBarTab(状态栏):总开关 + 项目开关(隐藏)/拖拽排序(file-row;顺序存 prefs.order)
 * 状态栏行 = 内置元数据 ∪ 当前已注册项(插件项动态出现;禁用插件即消失,偏好键保留无妨)。
 */
import { useMemo, useState } from 'react'
import { GripVertical, MonitorUp, PanelBottom } from 'lucide-react'
import { useStatusStore } from '@lcl/engine'
import { translate, useI18n } from '../i18n'
import { NOTIFY_EVENTS, eventLevel, notifyApp, useNotifications, type EventLevel } from '../stores/notificationStore'
import { readQuotaPrefs, writeQuotaPrefs, type QuotaAlertPrefs, type QuotaThreshold } from '../stores/quotaAlerts'
import { BUILTIN_STATUS_ITEMS } from '../statusbar/items'
import { useSbPrefs } from '../statusbar/prefs'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { guideEnabled, resetGuide, setGuideEnabled } from '@amadeus/plugins/guideTips'
import { SettingsPanel, SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import { SettingsPage } from './SettingsPage'
import type { PluginSettingsGroup, PluginSettingsItem } from '../../../shared/settingsPage'

const switchRow = (checked: boolean, onChange: (on: boolean) => void, name: string, desc?: string, disabled?: boolean) => (
  <SettingsRow
    key={name}
    label={name}
    description={desc}
    className={disabled ? 'is-disabled' : ''}
    control={<SettingsSwitch checked={checked} onChange={onChange} label={name} disabled={disabled} />}
  />
)

/** 「发送测试通知」预览的是主窗右上角那张真卡片:设置住在独立浮窗时由主窗来弹(浮窗不挂 NotificationHost,
 *  在这儿 notify 等于石沉大海);没有这条 IPC(web 覆盖层)就原地发。 */
export function sendTestNotification(): void {
  notifyApp({ text: translate('ntf.testBody'), level: 'info', force: true })
}

/** 第一页换成设置零件的整页描述(2026-10-17):和插件的 ctx.ui.mountSettingsPage 同一份画法,手机上开关留在右边。 */
export function NotificationsTab() {
  const { t } = useI18n()
  const prefs = useNotifications((s) => s.prefs)
  // 手机窄屏上提示是状态栏下的一条横幅(NotificationHost 打开 banner 模式),说明照实说;Pad / 横屏 / 桌面是右上角的卡
  const phoneBanner = useNotifications((s) => s.banner)
  const setEnabled = useNotifications((s) => s.setEnabled)
  const setOsEnabled = useNotifications((s) => s.setOsEnabled)
  const setEventLevel = useNotifications((s) => s.setEventLevel)
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const activePlugins = plugins.filter((p) => activeIds.includes(p.id))
  const off = !prefs.enabled
  const [quota, setQuota] = useState(readQuotaPrefs)
  const [guideOn, setGuideOn] = useState(guideEnabled)
  const [guideReset, setGuideReset] = useState(false)
  const patchQuota = (p: Partial<QuotaAlertPrefs>): void => { const next = { ...quota, ...p }; setQuota(next); writeQuotaPrefs(next) }
  // 每类事件三格胶囊(12-19 方案 B):关 / 应用内 / 系统通知。「系统通知」总开关关着时第三格置灰、选不了;已经选在第三格的照实显示
  // (滑块停在置灰的格上,实际只到应用内 —— 总开关的说明写着),不画成「应用内」:画成应用内的话用户点「应用内」是同值、存不进去
  // (Codex 12-19 第 10 条)。
  const eventLevelItem = (id: string, title: string): PluginSettingsItem => {
    const level = eventLevel(prefs, id)
    return {
      type: 'segmented', id, title, disabled: off,
      value: level,
      options: [
        { value: 'off', label: t('ntf.level.off') },
        { value: 'app', label: t('ntf.level.app') },
        { value: 'os', label: t('ntf.level.os'), disabled: !prefs.osEnabled },
      ],
      onChange: (next: string) => setEventLevel(id, next as EventLevel),
    }
  }

  const groups: PluginSettingsGroup[] = [
    {
      id: 'delivery', icon: 'bell', title: t('ntf.delivery'), desc: t(phoneBanner ? 'ntf.enableHintPhone' : 'ntf.enableHint'),
      actions: [{ label: t('ntf.sendTest'), onClick: () => { window.tangu?.requestMainAction ? window.tangu.requestMainAction('test-notification') : sendTestNotification() } }],
      items: [
        { type: 'switch', id: 'enabled', title: t('ntf.enable'), value: prefs.enabled, onChange: setEnabled },
        { type: 'switch', id: 'os', title: t('ntf.osEnable'), desc: t('ntf.osEnableHint'), value: prefs.osEnabled, disabled: off, onChange: setOsEnabled },
      ],
    },
    {
      // 额度提醒(stores/quotaAlerts.ts):缺省都关;判断与弹卡在主窗(notificationWiring F 段)
      id: 'quota', icon: 'zap', title: t('ntf.quota.group'), desc: t('ntf.quota.groupHint'),
      items: [
        {
          type: 'segmented', id: 'quota-used', title: t('ntf.quota.used'), desc: t('ntf.quota.usedHint'), disabled: off, value: String(quota.threshold),
          options: [{ value: '0', label: t('ntf.quota.off') }, ...[50, 80, 95].map((n) => ({ value: String(n), label: `${n}%` }))],
          onChange: (v: string) => patchQuota({ threshold: Number(v) as QuotaThreshold }),
        },
        { type: 'switch', id: 'quota-left', title: t('ntf.quota.left'), desc: t('ntf.quota.leftHint'), value: quota.weeklyLeft, disabled: off, onChange: (on: boolean) => patchQuota({ weeklyLeft: on }) },
      ],
    },
    // 插件的上手提示(2026-11-02):不走通知总开关 —— 它不是通知,关了通知也照样能用提示
    {
      id: 'guide', icon: 'sparkles', title: t('guideTips.group'), desc: t('guideTips.groupHint'),
      items: [
        { type: 'switch', id: 'guide-tips', title: t('guideTips.enable'), value: guideOn, onChange: (on: boolean) => { setGuideEnabled(on); setGuideOn(on) } },
        { type: 'button', id: 'guide-reset', title: t('guideTips.reset'), desc: guideReset ? t('guideTips.resetDone') : t('guideTips.resetHint'),
          buttons: [{ label: t('guideTips.resetBtn'), onClick: () => { resetGuide(); setGuideReset(true) } }] },
      ],
    },
    {
      id: 'events', icon: 'list-checks', title: t('ntf.events'), desc: t('ntf.eventsHint'),
      items: NOTIFY_EVENTS.filter((ev) => !ev.desktopOnly || window.tangu?.onWaitingPrompt).map((ev) => eventLevelItem(ev.id, t(ev.labelKey))),
    },
  ]
  if (activePlugins.length > 0) {
    groups.push({
      id: 'plugins', icon: 'plug', title: t('ntf.pluginEvents'), desc: t('ntf.pluginEventsHint'),
      items: activePlugins.map((p) => eventLevelItem(`plugin:${p.id}`, p.name)),
    })
  }
  return <SettingsPage schema={{ groups }} />
}

interface SbRow {
  id: string
  label: string
  side: 'left' | 'right'
}

export function StatusBarTab() {
  const { t } = useI18n()
  const sbEnabled = useSbPrefs((s) => s.enabled)
  const sbHidden = useSbPrefs((s) => s.hidden)
  const sbOrder = useSbPrefs((s) => s.order)
  const setSbEnabled = useSbPrefs((s) => s.setEnabled)
  const setSbHidden = useSbPrefs((s) => s.setHidden)
  const setSbOrder = useSbPrefs((s) => s.setOrder)
  const registered = useStatusStore((s) => s.items)
  const plugins = usePluginStore((s) => s.plugins)
  const [dragId, setDragId] = useState<string | null>(null)

  // 行 = 内置元数据 ∪ 已注册(插件项);按当前生效顺序显示(order 里的靠前,其余保持注册序)。
  const rows = useMemo<SbRow[]>(() => {
    const metaById = new Map(BUILTIN_STATUS_ITEMS.map((m) => [m.id, m]))
    const seen = new Set<string>()
    const base: SbRow[] = []
    for (const m of BUILTIN_STATUS_ITEMS) {
      seen.add(m.id)
      base.push({ id: m.id, label: t(m.labelKey), side: m.side })
    }
    for (const it of registered) {
      if (seen.has(it.id)) continue
      seen.add(it.id)
      // 插件项 id = plugin:<pluginId>:<itemId> → 显示「插件名 · 项 id」
      const m = /^plugin:([^:]+):(.+)$/.exec(it.id)
      const pname = m ? plugins.find((p) => p.id === m[1])?.name || m[1] : it.id
      base.push({ id: it.id, label: m ? `${pname} · ${m[2]}` : it.id, side: metaById.get(it.id)?.side ?? it.side ?? 'right' })
    }
    if (!sbOrder.length) return base
    const pos = new Map(sbOrder.map((id, i) => [id, i]))
    return [...base].sort((a, b) => (pos.get(a.id) ?? sbOrder.length) - (pos.get(b.id) ?? sbOrder.length))
  }, [registered, plugins, sbOrder, t])

  const reorder = (from: string, to: string): void => {
    if (from === to) return
    const ids = rows.map((r) => r.id).filter((id) => id !== from)
    const ti = ids.indexOf(to)
    if (ti < 0) return
    ids.splice(ti, 0, from)
    setSbOrder(ids)
  }

  return (
    <>
      <SettingsPanel icon={<PanelBottom size={16} />} title={t('sb.display')} description={t('sb.enableHint')}>
        <div className="settings-control-list">
          {switchRow(sbEnabled, setSbEnabled, t('sb.enable'))}
        </div>
      </SettingsPanel>
      <SettingsPanel icon={<MonitorUp size={16} />} title={t('sb.items')} description={t('sb.itemsHint')}>
        <div className={`settings-drag-list${sbEnabled ? '' : ' is-disabled'}`}>
        {rows.map((r) => (
          <div
            key={r.id}
            className="settings-drag-row"
            draggable
            onDragStart={() => setDragId(r.id)}
            onDragEnd={() => setDragId(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragId && dragId !== r.id) reorder(dragId, r.id)
              setDragId(null)
            }}
            style={{ opacity: dragId === r.id ? 0.45 : 1 }}
          >
            <GripVertical size={13} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
            <input
              type="checkbox"
              checked={!sbHidden.includes(r.id)}
              onChange={(e) => setSbHidden(r.id, !e.target.checked)}
              style={{ accentColor: 'var(--accent-ink)' }}
            />
            <span className="settings-drag-name">{r.label}</span>
            <span className="settings-badge">
              {r.side === 'left' ? t('sb.side.left') : t('sb.side.right')}
            </span>
          </div>
        ))}
        </div>
      </SettingsPanel>
    </>
  )
}
