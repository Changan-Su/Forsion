/** Mobile contributes these rows to the existing Advanced panel via the phone surface. */
import { useState } from 'react'
import { useI18n, registerMessages } from '@/i18n'
import { SettingsRow, SettingsSwitch } from '@/components/SettingsPrimitives'
import { openAccessibilitySettings, setPhoneControlEnabled, usePhoneControlStatus, type HandsState } from './phoneControl'

registerMessages({
  'phone.row.label': { zh: '允许 Tangu 操作这台手机', en: 'Allow Tangu to operate this phone' },
  'phone.row.hint': {
    zh: '可以打开 App、导航、设置闹钟和起草消息。云端会话的指令和草稿会经过 Forsion 云端。',
    en: 'Open apps, start navigation, set alarms and draft messages. In cloud sessions, commands and drafts go through Forsion cloud.',
  },
  'phone.row.privacy': {
    zh: '云端会话的指令和草稿会经过 Forsion 云端，并存入对话记录。',
    en: 'In cloud sessions, commands and drafts go through Forsion cloud and appear in chat history.',
  },
  'phone.hands.label': { zh: '屏幕操作（仅本机引擎）', en: 'Screen control (on-device engine only)' },
  'phone.hands.off': { zh: '请先允许 Tangu 操作这台手机。', en: 'First allow Tangu to operate this phone.' },
  'phone.hands.engineMissing': {
    zh: '请在「在哪运行」里选择「这台手机」，按提示安装本机环境。',
    en: 'Open Run on, select This phone and follow the steps to install the local environment.',
  },
  'phone.hands.engineUpdate': {
    zh: '请在「在哪运行」中展开「这台手机」的详情，检查并安装引擎更新。',
    en: 'Open Run on, expand This phone and check for an engine update.',
  },
  'phone.hands.missing': {
    zh: '需要扶桑之手。请下载与 Forsion 同版本的 Hands.zip，解压后安装其中的 APK。',
    en: 'Download Hands.zip from the matching Forsion release, unzip it and install the APK.',
  },
  'phone.hands.signature': {
    zh: '扶桑之手的签名不匹配，已拒绝连接。请核实安装来源。',
    en: 'The Forsion Hands signature does not match. Connection refused. Check the installation source.',
  },
  'phone.hands.version': {
    zh: '版本不匹配。请从同一个发布版本安装 Forsion 和扶桑之手。',
    en: 'Version mismatch. Install Forsion and Forsion Hands from the same release.',
  },
  'phone.hands.disabled': {
    zh: '请在系统无障碍设置中手动开启「扶桑之手」。回到这里会自动刷新。',
    en: 'Turn on Forsion Hands in Android accessibility settings. Status refreshes when you return.',
  },
  'phone.hands.ready': {
    zh: '已就绪。每次任务需你在手机上确认，操作时可随时点顶部的「停止」。',
    en: 'Ready. Confirm each task on this phone. Tap Stop at the top of the screen to end control.',
  },
  'phone.hands.privacy': {
    zh: '屏幕文字和截图可能发送给所选模型，并存入对话记录。敏感页面和提交按钮可能漏判，请留意屏幕。',
    en: 'Screen text and screenshots may go to your model and appear in chat history. Watch for sensitive screens and submit buttons that checks may miss.',
  },
  'phone.hands.releases': { zh: '查看发布页', en: 'View releases' },
  'phone.hands.settings': { zh: '打开无障碍设置', en: 'Open accessibility settings' },
})

export function PhoneControlRow() {
  const { t } = useI18n()
  const status = usePhoneControlStatus()
  const [busy, setBusy] = useState(false)
  const label = t('phone.row.label')
  const hints: Record<HandsState, string> = {
    engine_missing: t('phone.hands.engineMissing'),
    engine_update: t('phone.hands.engineUpdate'),
    missing: t('phone.hands.missing'),
    disabled: t('phone.hands.disabled'),
    signature_mismatch: t('phone.hands.signature'),
    proto_mismatch: t('phone.hands.version'),
    ready: t('phone.hands.ready'),
  }
  const hands = status?.hands
  const install = hands === 'missing' || hands === 'proto_mismatch' || hands === 'signature_mismatch'
  return (
    <>
      <SettingsRow
        anchor="phone-control"
        fit="inline"
        label={label}
        description={t('phone.row.hint')}
        control={(
          <SettingsSwitch
            checked={!!status?.enabled}
            disabled={busy || !status}
            label={label}
            onChange={(next) => {
              setBusy(true)
              void setPhoneControlEnabled(next).finally(() => setBusy(false))
            }}
          />
        )}
      />
      {hands && Object.hasOwn(hints, hands) && (
        <SettingsRow
          anchor="phone-hands"
          fit="wrap"
          label={t('phone.hands.label')}
          description={status.enabled ? (
            <>{hints[hands]}{(hands === 'ready' || hands === 'disabled') && <><br />{t('phone.hands.privacy')}</>}</>
          ) : t('phone.hands.off')}
          control={install ? (
            <button type="button" className="btn ghost sm" disabled={!status.enabled}
              onClick={() => void window.tangu?.openExternal?.('https://github.com/Changan-Su/Forsion/releases')}>
              {t('phone.hands.releases')}
            </button>
          ) : hands === 'disabled' && (
            <button type="button" className="btn ghost sm" disabled={!status.enabled}
              onClick={() => void openAccessibilitySettings()}>
              {t('phone.hands.settings')}
            </button>
          )}
        />
      )}
    </>
  )
}
