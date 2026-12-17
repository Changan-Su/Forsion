import { useEffect, useState } from 'react'
import { registerMessages, useI18n } from '../i18n'
import { modelPreferences, sharingRequest, type Sharing } from '../services/modelPreferences'
import type { ModelsResponse } from '../types'
import { SettingsPanel, SettingsRow, SettingsSwitch } from './SettingsPrimitives'

registerMessages({
  'dm.privacy': { zh: '隐私', en: 'Privacy' },
  'dm.share': { zh: '向 Forsion 管理员共享默认模型设置', en: 'Share default model settings with Forsion admins' },
  'dm.shareHint': {
    zh: '共享此账号各桌面端最近一次的选择方式和云端模型名称，不含私有模型名称、密钥或对话。关闭后删除快照。',
    en: 'Share the latest choices and cloud model names across desktops on this account. Private model names, keys and chats are excluded. Turning this off deletes the snapshot.',
  },
  'dm.shareFailed': { zh: '未能确认共享状态，请重试。', en: 'Could not confirm sharing status. Try again.' },
  'dm.retry': { zh: '重试', en: 'Retry' },
})

export function ShareModelPreferences({ account, models, plugin }: { account: string; models: ModelsResponse | null; plugin: boolean }) {
  const { t } = useI18n()
  const [state, setState] = useState<Sharing>()
  const enabled = state?.enabled
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    void sharingRequest(account, 'GET').then(value => {
      if (live) { setState(value); setFailed(false) }
    }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [account, attempt])
  const toggle = async (next: boolean) => {
    if (!state || busy) return
    setBusy(true)
    try {
      if (next) {
        const config = await window.tangu!.getConfig()
        if (config.forsionSyncAccountId !== account || models?.forsion?.status !== 'ok') throw new Error('unavailable')
        setState(await sharingRequest(account, 'PUT', { consent: true, generation: state.generation ?? undefined, choices: modelPreferences(config, models, plugin) }))
      } else if (state.generation) setState(await sharingRequest(account, 'DELETE', undefined, state.generation))
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  if (enabled === undefined && !failed) return null
  return <SettingsPanel title={t('dm.privacy')}>
    <SettingsRow anchor="share-model-preferences" label={t('dm.share')} description={t(failed ? 'dm.shareFailed' : 'dm.shareHint')} control={
      failed ? <button className="btn ghost sm" onClick={() => retry(n => n + 1)}>{t('dm.retry')}</button>
        : <SettingsSwitch label={t('dm.share')} checked={!!enabled} disabled={busy || (!enabled && models?.forsion?.status !== 'ok')} onChange={toggle} />
    } />
  </SettingsPanel>
}
