/** 更新操作按钮(按 updater 阶段渲染)。About tab 与更新标签页共用,避免两处分叉。 */
import { useEffect, useState } from 'react'
import { Loader2, Download, RefreshCw, Check } from 'lucide-react'
import { useCorePluginUpdates } from './CorePluginUpdates'
import { useI18n } from '../i18n'
import type { UpdaterStatusInfo } from '../types'
import { newerOfferFor } from './updateSkip'
import './whatsNew.css'

/** 更新服务回来的稳定错误代码 → 文案键;其余是原文,照样显示。 */
export const UPDATE_ERROR_KEYS: Record<string, string> = {
  unreachable: 'about.update.unreachable', 'disk-full': 'about.update.diskFull', 'no-permission': 'about.update.noPermission', 'file-busy': 'about.update.fileBusy',
}

const RELEASES_URL = 'https://github.com/Changan-Su/Forsion/releases/latest'

/** newerOffer = false:「有更新的版本 · 改下最新版」由调用方另起一行放 NewerOffer(关于页那一行放不下) */
export function UpdateActions({ upd, showVersion, busy, newerOffer = true }: { upd: UpdaterStatusInfo; showVersion?: boolean; busy?: boolean; newerOffer?: boolean }) {
  const { t } = useI18n()
  const core = useCorePluginUpdates()
  // mac 能不能自装由主进程判(Developer ID 签名 + 可写)写进状态;老主进程不带这格 → mac 照旧手动
  const manual = upd.manualInstall ?? window.tangu?.platform === 'darwin'
  // 无 IPC(浏览器/旧 preload)→ 回退打开站点(保持原行为)。
  const check = (): void => {
    if (window.tangu?.checkForUpdates) void window.tangu.checkForUpdates()
    else window.open('https://forsion.net', '_blank')
  }
  // mac 不能自装:在浏览器里直接开这一版 .dmg(主进程按下载来源挑官网 / GitHub);老主进程退回 Releases 页。
  const openInstaller = (): void => {
    if (window.tangu?.openUpdateInstaller) void window.tangu.openUpdateInstaller()
    else window.open(RELEASES_URL, '_blank')
  }
  if (core.checking && ['idle', 'not-available', 'error'].includes(upd.phase)) return <button className="btn ghost sm" disabled><Loader2 size={12} className="spin" /> {t('about.update.checking')}</button>
  switch (upd.phase) {
    case 'checking':
      return <button className="btn ghost sm" disabled><Loader2 size={12} className="spin" /> {t('about.update.checking')}</button>
    case 'available':
      return manual
        ? <button className="btn primary sm" disabled={busy} onClick={openInstaller}><Download size={12} /> {t('about.update.downloadInstaller')}</button>
        : <button className="btn primary sm" disabled={busy} onClick={() => window.tangu?.downloadUpdate?.()}><Download size={12} /> {t('about.update.download')}{showVersion && <span className="wn-target">{upd.version}</span>}</button>
    case 'downloading':
      return <button className="btn ghost sm" disabled><Loader2 size={12} className="spin" /> {t('about.update.downloading', { percent: upd.percent ?? 0 })}</button>
    case 'downloaded':
      if (upd.preparing) return <button className="btn ghost sm" disabled><Loader2 size={12} className="spin" /> {t('about.update.preparing')}</button>
      return <>
        {newerOffer && <NewerOffer upd={upd} />}
        <button className="btn primary sm" onClick={() => window.tangu?.installUpdate?.()}><RefreshCw size={12} /> {t('about.update.install')}</button>
      </>
    case 'not-available':
      return <button className="btn ghost sm" onClick={check}><Check size={12} /> {t(core.items.some((item) => item.phase !== 'current') ? 'about.update.check' : 'about.update.upToDate')}</button>
    case 'unsupported':
      return <span className="hint">{t('about.update.unsupported')}</span>
    default:
      return <button className="btn ghost sm" onClick={check}><RefreshCw size={12} /> {t('about.update.check')}</button>
  }
}

/**
 * 已下好、等重启时又出了更新的一版、主进程不自动换(newerManual:首选官网 / mac 手动装 / 卡片上换过源 / GitHub 上没这台的包):
 * 「重启并安装」旁边一行提示 + 次级按钮「改下最新版」。用户点了主进程才作废手上那份、改下这一版(能应用内装就直接开始下)。
 * 更新日志、What's new 底栏经 UpdateActions 放在按钮旁;关于页那一行放不下,在下面单独一行(field)。
 * 跳过了这一版 / 读不出跳过记录 / 老主进程没有这条 IPC → 不显示(field 那一行也整行不出)。
 */
export function NewerOffer({ upd, field }: { upd: UpdaterStatusInfo; field?: boolean }) {
  const { t } = useI18n()
  // 在点的 / 没成的都记着是哪一版:提示换了版本(或收起又出来)就不显示旧的那次(多窗口、晚回来的结果)
  const [busy, setBusy] = useState<string | null>(null)
  const [failedFor, setFailedFor] = useState<string | null>(null)
  const version = newerOfferFor(upd)
  useEffect(() => { setFailedFor(null) }, [version])
  if (!version || !window.tangu?.getNewerUpdate) return null
  const failed = failedFor === version
  const get = async (): Promise<void> => {
    if (busy === version) return
    const v = version
    setBusy(v)
    setFailedFor(null)
    let lost = false
    try {
      const r = await window.tangu!.getNewerUpdate!(v)
      // busy(别的窗口正在换 / 锁着)、stale(那一版已不是最新,卡片随后换成新的)不算失败
      lost = !r?.ok && r?.state !== 'busy' && r?.state !== 'stale'
    } catch { lost = true }
    setBusy((b) => (b === v ? null : b))
    if (lost) setFailedFor(v)
  }
  const offer = (
    <span className="upd-newer">
      <span className="upd-src" role={failed ? 'alert' : undefined}>{failed ? t('about.update.getLatestFailed') : t('about.update.newerOut', { version })}</span>
      <button className="btn ghost sm" disabled={busy === version} onClick={() => void get()}>
        {busy === version ? <Loader2 size={12} className="spin" /> : <Download size={12} />} {t('about.update.getLatest')}
      </button>
    </span>
  )
  return field ? <div className="field">{offer}</div> : offer
}

/**
 * 订阅更新状态,再补读一次当前快照:状态是一次性广播,页面晚于广播打开(更新日志页、关于页)就只剩 idle(Codex 评审 P2)。
 * 先订阅后读快照;快照回来之前已经收到广播,就不用快照(别让旧快照盖掉新事件)。返回退订。
 */
export function subscribeUpdaterStatus(set: (st: UpdaterStatusInfo) => void): () => void {
  let heard = false
  let live = true
  const off = window.tangu?.onUpdaterStatus?.((st) => { heard = true; set(st) })
  void window.tangu?.getUpdaterStatus?.()?.then((st) => { if (live && !heard && st) set(st) }).catch(() => {})
  return () => { live = false; off?.() }
}

export const mb = (bytes: number): string => `${Math.round(bytes / 1048576)} MB`
/** 差量的量可能不到 1 MB:别写成「0 MB」 */
export const mbAtLeastOne = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1048576))} MB`

/** 按钮旁的一行小字:这次从哪儿下、多大(差量估出来时写真正要下的量)/ 下到哪了 / 自动换过源 / 从哪边下完 / mac 下一步怎么装。
 *  下载前和下载中都带「换 GitHub / 换官网」(主进程给了 canSwitch 才有)。 */
export function UpdateSourceNote({ upd }: { upd: UpdaterStatusInfo }) {
  const { t } = useI18n()
  if (upd.opened && upd.phase === 'available') return <span className="upd-src">{t('about.update.macOpened')}</span>
  if (upd.selfInstallFailed && upd.phase === 'available') return <span className="upd-src">{t('about.update.macSelfInstallFailed')}</span>
  if (!upd.source) return null
  const host = upd.source === 'website' ? 'forsion.net' : 'GitHub'
  const switchButton = upd.canSwitch && window.tangu?.switchUpdateSource ? (
    <button type="button" className="upd-src-switch" onClick={() => void window.tangu?.switchUpdateSource?.()}>
      {t(upd.source === 'website' ? 'about.update.useGithub' : 'about.update.useWebsite')}
    </button>
  ) : null
  if (upd.phase === 'available') {
    // 差量估出来了:写真正要下的量,括号里带上整包大小;估不出来照旧写整包大小
    const delta = upd.downloadSize != null && !!upd.size && upd.downloadSize < upd.size
    const text = delta
      ? t('about.update.fromSizeDelta', { host, size: mbAtLeastOne(upd.downloadSize!), full: mb(upd.size!) })
      : upd.size ? t('about.update.fromSize', { host, size: mb(upd.size) }) : t('about.update.from', { host })
    return (
      <>
        <span className="upd-src">{text}</span>
        {switchButton}
      </>
    )
  }
  if (upd.phase === 'downloaded') return <span className="upd-src">{t('about.update.downloadedFrom', { host })}</span>
  if (upd.phase !== 'downloading') return null
  const progress = upd.total ? `${mb(upd.transferred ?? 0)} / ${mb(upd.total)}` : ''
  const text = upd.fallbackFrom
    ? [t(upd.source === 'github' ? 'about.update.fellBackToGithub' : 'about.update.fellBackToWebsite'), progress].filter(Boolean).join(' · ')
    : progress ? t('about.update.fromProgress', { host, done: mb(upd.transferred ?? 0), total: mb(upd.total!) }) : t('about.update.from', { host })
  return (
    <>
      <span className="upd-src">{text}</span>
      {switchButton}
    </>
  )
}
