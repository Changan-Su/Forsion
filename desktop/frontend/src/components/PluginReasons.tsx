/**
 * 卸载插件时可选的「为什么」(遥测 v3 契约 §19 plugin_lifecycle.reason:unused | broken | slow | mistake):
 * 确认框里一行理由药丸(单选,再点一下取消),随「卸载」那一下报。理由只进匿名计数,不附原文。
 * 停用不问理由:开关一拨就关。
 * 没有遥测通道(网页 / 手机、没装载 Extend 的桌面)就不画理由:选了也没处去。
 */
import { registerMessages, useI18n } from '../i18n'
import { LIFECYCLE_REASONS, type LifecycleReason } from '../../../shared/telemetryKeys'
import { sendTelemetry, telemetryOn } from '../telemetrySend'
import { telemetryPluginRef } from '../telemetryPluginId'
import './feedbackReasons.css'

registerMessages({
  'pluginReason.uninstallQuestion': { zh: '为什么卸载？（可不选）', en: 'Why uninstall? (optional)' },
  'pluginReason.unused': { zh: '用不上', en: 'Don’t need it' },
  'pluginReason.broken': { zh: '有问题', en: 'Something’s broken' },
  'pluginReason.slow': { zh: '太慢', en: 'Too slow' },
  'pluginReason.mistake': { zh: '装错了', en: 'Installed by mistake' },
})

export type { LifecycleReason }
const options = (t: (k: string) => string) => LIFECYCLE_REASONS.map((id) => ({ id, label: t(`pluginReason.${id}`) }))

/** 卸载确认框里的理由药丸:单选、可不选。 */
export function UninstallReasonChips({ value, onChange }: { value: LifecycleReason | null; onChange: (r: LifecycleReason | null) => void }) {
  const { t } = useI18n()
  if (!telemetryOn()) return null
  return (
    <div className="fr-prompt fr-pick" role="group" aria-label={t('pluginReason.uninstallQuestion')} data-uninstall-reasons>
      <span className="fr-q">{t('pluginReason.uninstallQuestion')}</span>
      <div className="fr-chips">
        {options(t).map((r) => (
          <button key={r.id} type="button" aria-pressed={value === r.id} data-reason={r.id} onClick={() => onChange(value === r.id ? null : r.id)}>{r.label}</button>
        ))}
      </div>
    </div>
  )
}

/** 引擎插件开关拨成功之后的 plugin_lifecycle(v3 补上的漏报)。官方签名包 / 引擎内置的算内置,其余 local。 */
export function reportEnginePluginToggle(p: { id: string; source?: string; official?: boolean }, on: boolean): void {
  sendTelemetry('plugin_lifecycle', {
    ...telemetryPluginRef({ id: p.id, builtin: p.source === 'builtin' || p.official === true }, 'plugin'),
    action: on ? 'enable' : 'disable',
  })
}
