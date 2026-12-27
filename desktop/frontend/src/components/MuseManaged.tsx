import type { ReactNode } from 'react'
import { Lock } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import type { MuseControlView } from '../types'
import './specialAgents.css'

registerMessages({
  'museManaged.note': { zh: '带锁的几项由 Forsion 管理，这台电脑上改不了。你原来的设置还留着，停止管理后会恢复。', en: 'Forsion manages the locked settings, so they cannot be changed on this computer. Your own settings are kept and come back when that ends.' },
  'museManaged.unreadable': { zh: '暂时读不到由 Forsion 管理的设置，定时运行已停。能读到后再按管理的设置运行。', en: 'The settings Forsion manages cannot be read right now, so scheduled runs have stopped. They follow the managed settings again once those can be read.' },
  'museManaged.unknown': { zh: '读不到', en: 'Unavailable' },
  'museManaged.cloudEvery': { zh: '跟随云端，{pace}', en: '{pace} (cloud)' },
  'museManaged.model': { zh: '云端后台模型', en: 'Cloud background model' },
  'museManaged.minutes': { zh: '每 {n} 分钟', en: 'Every {n} min' },
  'museManaged.hours': { zh: '{start}:00 至 {end}:00', en: '{start}:00 to {end}:00' },
})

export function MuseManagedNote({ control }: { control: MuseControlView }) {
  const { t } = useI18n()
  return <p className="agent-profile-muted" role="status" data-muse-managed>{t(control.unreadable ? 'museManaged.unreadable' : 'museManaged.note')}</p>
}

/** A setting the admin manages: same place as the control it replaces, with a lock and the value in force. */
export function MuseManagedRow({ field, label, children }: { field: string; label: string; children: ReactNode }) {
  return <div className="muse-pref-row" data-managed-field={field}><span>{label}</span>
    <span className="muse-managed-value"><Lock size={12} aria-hidden="true" />{children}</span></div>
}

/** Stands in for the Muse model picker while the admin manages the model. The Tangu UI gets it through the host seam. */
export function MuseManagedModel({ control, label }: { control: MuseControlView; label: string }) {
  const { t } = useI18n()
  // The picker's own classes, so the row lands on the same grid as the control it replaces.
  return <div className="profile-model-field agent-field" data-managed-field="model"><span>{label}</span>
    <span className="muse-managed-value"><Lock size={12} aria-hidden="true" />{t(control.settings.model ? 'museManaged.model' : 'museManaged.unknown')}</span>
    <MuseManagedNote control={control} /></div>
}
