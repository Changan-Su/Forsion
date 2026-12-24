import { useEffect, useState } from 'react'
import { ArrowLeftRight, Check, ChevronDown, CircleAlert, CircleCheck, ExternalLink, GitBranch, Globe, Waypoints, X } from 'lucide-react'
import { websiteBehind } from '../../../shared/updateSource'
import { registerMessages, useI18n } from '../i18n'
import type { UpdaterStatusInfo } from '../types'
import { UPDATE_ERROR_KEYS, UpdateActions, mb, mbAtLeastOne } from './UpdateActions'

registerMessages({
  'wn.delta': { zh: '差量更新约 {size}，完整安装包 {full}', en: 'About {size} of changes · {full} full package' },
  'wn.full': { zh: '完整安装包 {size}', en: 'Full package · {size}' },
  'wn.restart': { zh: '换源并重下', en: 'Switch and restart' },
  'wn.stay': { zh: '继续下载', en: 'Keep downloading' },
  'wn.confirm': { zh: '切换到{host}重新下载？', en: 'Restart the download from {host}?' },
  'wn.discard': { zh: '已下载的 {size} 不会保留。仅本次更新换源。', en: 'The {size} downloaded will be discarded. This update only.' },
  'wn.restartHint': { zh: '换源后会从头下载，仅影响本次更新。', en: 'Switching restarts this download only.' },
  'wn.failedSwitch': { zh: '未能换源，请重试。', en: 'Could not switch sources. Try again.' },
  'wn.change': { zh: '换源', en: 'Change' },
  'wn.choices': { zh: '本次下载来源', en: 'Download source' },
  'wn.once': { zh: '只影响这一次 APK 下载，不会更改默认设置。', en: 'Applies to this APK only. Your default stays the same.' },
  'wn.browser': { zh: '浏览器下载 APK', en: 'Open in browser' },
  'wn.handoff': { zh: '请在浏览器中下载并打开 APK', en: 'Download and open the APK in your browser' },
  'wn.openFailed': { zh: '未能打开下载链接，请重试。', en: 'Could not open the download link. Try again.' },
  'wn.options': { zh: '返回下载选项', en: 'Back to options' },
  'wn.verified': { zh: '下载完成，校验通过', en: 'Download verified' },
  'wn.retry': { zh: '重新检查', en: 'Check again' },
  'wn.failed': { zh: '更新未完成', en: 'Update incomplete' },
  'wn.noUpdate': { zh: '已是最新版本', en: 'Up to date' },
})

export type UpdateLayer = 'history' | 'more' | 'source' | 'confirm' | null
type Choice = 'auto' | 'website' | 'github'

export function UpdateFooter({ upd, layer, setLayer, onClose }: {
  upd: UpdaterStatusInfo; layer: UpdateLayer; setLayer: (next: UpdateLayer) => void; onClose: () => void
}) {
  const { t } = useI18n()
  // 手机「本次下载来源」:没选过就跟设置里的更新来源;设置不是「自动」时半屏里只列官网 / GitHub 两格
  const [pref, setPref] = useState<Choice>('auto')
  const [picked, setPicked] = useState<Choice | null>(null)
  const choice = picked ?? pref
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const { phase, version, canSwitch } = upd
  const apk = !!window.tangu?.openApkUpdate && phase === 'available' && !!version
  const source = apk && canSwitch && choice !== 'auto' ? choice : upd.source
  const github = source === 'github'
  const site = t('about.update.sourceWebsite')
  const host = github ? 'GitHub' : 'forsion.net'
  const downloading = phase === 'downloading'
  const ready = phase === 'downloaded'
  const offering = !!version && (downloading || ready || phase === 'available')
  const confirm = layer === 'confirm' && downloading && canSwitch
  const showChoice = layer === 'source' && apk && canSwitch
  const percent = Math.max(0, Math.min(100, Math.round(upd.percent || 0)))

  useEffect(() => { setFailure('') }, [phase, source])
  useEffect(() => {
    if (window.tangu?.openApkUpdate) void window.tangu.getUpdateSource?.().then(setPref).catch(() => { /* 读不到就按自动 */ })
  }, [])
  const run = async (action: () => Promise<boolean>, message: string) => {
    if (busy) return
    setBusy(true)
    setFailure('')
    try {
      if (!await action()) setFailure(message)
    } catch { setFailure(message) }
    finally { setBusy(false) }
  }
  const swap = () => {
    setLayer(null)
    void run(() => window.tangu!.switchUpdateSource!(), t('wn.failedSwitch'))
  }
  const open = () => run(async () => {
    const ok = await window.tangu!.openApkUpdate!(version!, canSwitch ? choice : 'auto')
    if (ok) setOpened(true)
    return ok
  }, t('wn.openFailed'))

  let hint = ''
  if (confirm) hint = upd.transferred ? t('wn.discard', { size: mbAtLeastOne(upd.transferred) }) : t('wn.restartHint')
  else if (phase === 'error') hint = upd.error && UPDATE_ERROR_KEYS[upd.error] ? t(UPDATE_ERROR_KEYS[upd.error]) : upd.error || ''
  else if (upd.opened) hint = t('about.update.macOpened')
  else if (upd.selfInstallFailed) hint = t('about.update.macSelfInstallFailed')
  else if (ready) hint = [source && host, version].filter(Boolean).join(' · ')
  else if (downloading) {
    const fallback = upd.fallbackFrom ? t(github ? 'about.update.fellBackToGithub' : 'about.update.fellBackToWebsite') : ''
    hint = [fallback, upd.total && `${mb(upd.transferred || 0)} / ${mb(upd.total)}`].filter(Boolean).join(' · ')
  } else if (offering && upd.size) {
    hint = upd.downloadSize != null && upd.downloadSize < upd.size
      ? t('wn.delta', { size: mbAtLeastOne(upd.downloadSize), full: mb(upd.size) })
      : t('wn.full', { size: mb(upd.size) })
  }

  return <>
    <div className="wn-foot">
      {downloading && <progress className="wn-progress" aria-label={t('about.update.download')} value={upd.percent == null ? undefined : percent} max={100} />}
      <div className="wn-info">
        <div className="wn-source">
          {confirm ? <><CircleAlert size={16} />{t('wn.confirm', { host: github ? site : 'GitHub' })}</>
            : phase === 'error' ? <><CircleAlert size={16} />{t('wn.failed')}</>
            : phase === 'not-available' ? t('wn.noUpdate')
            : ready ? <><CircleCheck size={16} />{t('wn.verified')}</>
            : apk && opened ? <><ExternalLink size={16} />{t('wn.handoff')}</>
            : offering && source && !upd.opened ? <>
              {github ? <GitBranch size={16} /> : <Globe size={16} />}
              {github ? host : <>{site}<small>{host}</small></>}
              {github && websiteBehind(version, upd.sourceVersions) && <small>{t('about.update.websiteNotYet')}</small>}
              {apk && pref === 'auto' && (!canSwitch || choice === 'auto') && <small>{t('about.update.sourceAuto')}</small>}
              {canSwitch && apk && <button className="upd-src-switch" onClick={() => setLayer('source')} disabled={busy}>{t('wn.change')}<ChevronDown size={15} /></button>}
              {canSwitch && !apk && window.tangu?.switchUpdateSource && <button className="upd-src-switch" disabled={busy}
                onClick={() => downloading ? setLayer('confirm') : swap()}>
                <ArrowLeftRight size={15} />{t(github ? 'about.update.useWebsite' : 'about.update.useGithub')}
              </button>}
            </> : null}
        </div>
        {(failure || hint) && <span className="upd-src" role={failure ? 'alert' : undefined}>{failure || hint}</span>}
      </div>
      <div className="wn-actions">
        {confirm ? <>
          <button className="btn ghost sm" onClick={() => setLayer(null)}>{t('wn.stay')}</button>
          <button className="btn primary sm wn-restart" disabled={busy} onClick={swap}>{t('wn.restart')}</button>
        </> : <>
          <button className="btn ghost sm" onClick={onClose}>{t(offering && !upd.opened && !opened ? 'whatsNew.later' : 'whatsNew.close')}</button>
          {apk ? <button className="btn primary sm" disabled={busy} onClick={() => opened ? setOpened(false) : void open()}>
            <ExternalLink size={15} />{t(opened ? 'wn.options' : 'wn.browser')}
          </button> : phase === 'error' && window.tangu?.checkForUpdates
            ? <button className="btn primary sm" onClick={() => void window.tangu?.checkForUpdates?.()}>{t('wn.retry')}</button>
            : ((offering && !upd.opened) || phase === 'checking') && <UpdateActions upd={upd} showVersion busy={busy} />}
        </>}
      </div>
    </div>
    {showChoice && <div className="wn-shade" onClick={() => setLayer(null)}>
      <div className="wn-sheet" role="dialog" aria-label={t('wn.choices')} onClick={e => e.stopPropagation()}>
        <div className="wn-source">{t('wn.choices')}<button className="icon-btn" aria-label={t('whatsNew.close')} onClick={() => setLayer(null)}><X size={18} /></button></div>
        <p>{t('wn.once')}</p>
        {(pref === 'auto' ? ['auto', 'website', 'github'] as const : ['website', 'github'] as const).map(key => <button key={key} className="wn-option" aria-pressed={choice === key}
          onClick={() => { setPicked(key); setLayer(null) }}>
          {key === 'auto' ? <><Waypoints size={17} />{t('about.update.sourceAuto')}<small>{upd.source === 'github' ? 'GitHub' : site}</small></>
            : key === 'website' ? <><Globe size={17} />{site}<small>forsion.net</small></> : <><GitBranch size={17} />GitHub<small>Releases</small></>}
          {choice === key && <Check size={16} />}
        </button>)}
      </div>
    </div>}
  </>
}
