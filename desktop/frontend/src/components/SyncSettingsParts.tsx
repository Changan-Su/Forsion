/**
 * 设置 › 同步(智库同步第 2 步 U 包)的几块零件:页底汇总卡(3B / 2B)、等你定(v2)、被换掉的那份(30 天找回)、
 * 同步记录、Extend 停用 / 读不出时的说明、接手卡(V10,面板顶上用)。数据与动作一律经 sync/v2/client.ts。
 */
import { useEffect, useState } from 'react'
import { AlertCircle, Cloud, FileText, History, Info, RefreshCw, TriangleAlert } from 'lucide-react'
import { useI18n } from '../i18n'
import { formatDateTime, formatTime } from '../format/time'
import { useSyncRecords } from '../sync/useSyncRecords'
import { recordSummary, failureText } from '../sync/vaultSyncText'
import { openSyncRecords } from '../sync/SyncRecordList'
import { bytesText } from '../sync/VaultSyncPanel'
import { vaultSync } from '../sync/v2/client'
import { humanSyncError, syncErrorText } from '../sync/v2/errors'
import { durationText } from '../sync/v2/cadence'
import type { CadenceSetting, HeldRef, HumanOriginal, MirrorRetireView, RecoveryEventView, ScopeItem, SyncDirection, VaultSyncPreview } from '../sync/v2/types'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import './syncSettingsMessages'

const MB = 1024 * 1024
const baseName = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')
const folderName = (root: string): string => root.split(/[\\/]/).filter(Boolean).pop() ?? root

/** ⑦A，紧跟默认库「云端笔记」那行。退役账只给汇总数。 */
export function MirrorRetireNotice({ retire, retry }: { retire: MirrorRetireView; retry: () => Promise<void> }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const { pending, unconfirmedBytes } = retire

  if (retire.phase === 'done') {
    if (typeof unconfirmedBytes !== 'number' || !Number.isSafeInteger(unconfirmedBytes) || unconfirmedBytes <= 0) return null
    return (
      <div className="ssync-held ssync-mirror-retire" data-ssync-mirror-retire="archived" role="status">
        <div className="ssync-held-head">
          <Info size={14} aria-hidden="true" />
          <span>{t(retire.dirRetiredInPlace ? 'ssync.mirrorRetire.inPlace' : 'ssync.mirrorRetire.archive', { size: bytesText(unconfirmedBytes) })}</span>
        </div>
      </div>
    )
  }

  if (typeof pending !== 'number' || !Number.isSafeInteger(pending) || pending <= 0) return null
  const runAgain = async (): Promise<void> => {
    setBusy(true)
    try {
      await retry()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ssync-held ssync-mirror-retire" data-ssync-mirror-retire="pending">
      <div className="ssync-held-head">
        <TriangleAlert size={14} aria-hidden="true" />
        <span role="status">{t(pending === 1 ? 'ssync.mirrorRetire.pendingOne' : 'ssync.mirrorRetire.pending', { n: pending })}</span>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void runAgain()}>
          {t('ssync.mirrorRetire.retry')}
        </button>
      </div>
    </div>
  )
}

/** 页底汇总卡(方案 V9b,3B 的内容 + 2B 的主按钮):四格 + 太大,不一样的前几篇,三颗按钮。 */
export function SummaryCard({ name, preview, busy, kind, added, dest, remote, onApply, onCancel }: {
  name: string
  /** 去处是网盘 / 本地文件夹(换过去的卡,或网盘那一行改范围的卡):另一边说「那边」,不说「云端」 */
  remote?: boolean
  /** 去处一句话(蓬洲云 · 哪个库);库名和去处要看得见 */
  dest?: string
  /** 这一次新加进范围的项(右键带来的那一项 + 关联闭包),标「刚勾上」 */
  added?: ScopeItem[]
  preview: VaultSyncPreview | null
  busy: boolean
  /** cloud = 云端已有(按名字对上 / 原位置);new = 新建库;scope = 已有绑定里新加的部分 */
  kind: 'cloud' | 'new' | 'scope' | 'target'
  onApply: (onDiffer: 'newer' | 'hold') => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  const [all, setAll] = useState(false)
  const [notSame, setNotSame] = useState(false)
  const title = kind === 'scope' ? t(remote ? 'ssync.sum.titleScopeThere' : 'ssync.sum.titleScope') : kind === 'target' ? t('ssync.sum.titleTarget') : kind === 'new' ? t('ssync.sum.titleNew') : t('ssync.sum.titleCloud')
  if (!preview) {
    return (
      <section className="ssync-sum" aria-live="polite" data-ssync-summary="comparing">
        <div className="ssync-sum-head"><Cloud size={15} aria-hidden="true" /><b>{title}</b></div>
        <div className="ssync-sum-line ssync-faint"><RefreshCw size={13} className="spin" aria-hidden="true" /> {t('ssync.sum.comparing')}</div>
      </section>
    )
  }
  const differ = preview.differ
  const shown = all ? differ : differ.slice(0, 3)
  const tiles: Array<[string, number, boolean]> = [
    [t('ssync.sum.same'), preview.same, false],
    [t('ssync.sum.onlyLocal'), preview.onlyLocal, false],
    ...(preview.onlyRemote > 0 ? [[t(remote ? 'ssync.sum.onlyThere' : 'ssync.sum.onlyRemote'), preview.onlyRemote, false] as [string, number, boolean]] : []),
    [t('ssync.sum.differ'), differ.length, differ.length > 0],
    [t('ssync.sum.tooLarge'), preview.tooLarge.length, false],
  ]
  const maxMb = preview.tooLarge[0] ? Math.round(preview.tooLarge[0].maxBytes / MB) : 0
  return (
    <section className="ssync-sum" role="region" aria-label={title} data-ssync-summary="ready">
      <div className="ssync-sum-head">
        <Cloud size={15} aria-hidden="true" /><b>{title}</b>
        <span className="ssync-faint">{t('ssync.sum.lead')}</span>
      </div>
      {dest && <div className="ssync-sum-dest" data-ssync-dest="">{t('ssync.dest.line', { name, dest })}</div>}
      {!!added?.length && (
        <div className="ssync-sum-added" title={added.map((a) => a.path).join('\n')}>
          <span className="ssync-tag">{t('ssync.scope.justAdded')}</span>
          <span className="ssync-sum-added-names">{added.slice(0, 4).map((a) => baseName(a.path)).join(t('ssync.listSep'))}{added.length > 4 ? ` ${t('ssync.sum.more', { n: added.length - 4 })}` : ''}</span>
        </div>
      )}
      <div className="ssync-sum-tiles">
        {tiles.map(([label, n, warn]) => (
          <div key={label} className={`ssync-sum-tile${warn ? ' is-warn' : ''}`}><b>{n}</b><span>{label}</span></div>
        ))}
      </div>
      {differ.length > 0 && (
        <div className="ssync-sum-list">
          {shown.map((d) => (
            <div key={d.path} className="ssync-sum-row" title={d.path}>
              <span className="ssync-sum-name">{baseName(d.path)}</span>
              <span className={d.newer ? 'ssync-warn' : 'ssync-faint'}>{d.newer === 'local' ? t('ssync.sum.newerHere') : d.newer === 'remote' ? t(remote ? 'ssync.sum.newerThere' : 'ssync.sum.newerCloud') : t('ssync.sum.newerUnknown')}</span>
            </div>
          ))}
          {differ.length > 3 && (
            <div className="ssync-sum-row">
              <span className="ssync-faint">{all ? '' : t('ssync.sum.more', { n: differ.length - 3 })}</span>
              <button type="button" className="ssync-link" onClick={() => setAll((v) => !v)}>{all ? t('ssync.sum.collapse') : t('ssync.sum.all')}</button>
            </div>
          )}
        </div>
      )}
      {preview.tooLarge.length > 0 && (
        <div className="ssync-sum-line ssync-faint" title={preview.tooLarge.map((x) => x.path).join('\n')}>
          {t('ssync.sum.tooLargeList', { mb: maxMb })} {preview.tooLarge.slice(0, 3).map((x) => baseName(x.path)).join(t('ssync.listSep'))}{preview.tooLarge.length > 3 ? '…' : ''}
        </div>
      )}
      <p className="ssync-sum-foot">{differ.length ? t('ssync.sum.foot') : t('ssync.sum.footNoDiffer')}</p>
      {notSame && <p className="ssync-sum-foot">{t('ssync.sum.notSameHint')}</p>}
      <div className="ssync-sum-acts">
        {kind === 'cloud' && <button type="button" className="ssync-link ssync-sum-notsame" onClick={() => setNotSame((v) => !v)}>{t('ssync.sum.notSame')}</button>}
        <span className="ssync-grow" />
        <button type="button" className="btn sm" disabled={busy} onClick={onCancel}>{t('ssync.sum.cancel')}</button>
        {differ.length > 0 && <button type="button" className="btn sm" disabled={busy} data-ssync-apply="hold" onClick={() => onApply('hold')}>{t('ssync.sum.hold')}</button>}
        <button type="button" className="btn primary sm" disabled={busy} data-ssync-apply="newer" onClick={() => onApply(differ.length ? 'newer' : 'hold')}>
          {differ.length ? t('ssync.sum.newer') : t('ssync.sum.start')}
        </button>
      </div>
      <span className="ssync-sr" aria-live="polite">{name}</span>
    </section>
  )
}

/** 等你定(v2):有清单(契约 U-2)就逐篇给四个出口;没有只写计数。 */
export function HeldReview({ bindingId, count, items, token, direction, onDone }: {
  bindingId: string
  count: number
  items: Array<{ path: string; newer: 'local' | 'remote' | null; ref: HeldRef }> | null
  /** E-11 的 differsToken:有它才给「全部…」(整份名单对得上才动,对不上一条不动) */
  token?: string
  /** 网盘那一行的方向:只往外推(push,备份都是)只给「用本机」,只往里拉(pull)只给「用云端」;别的出口引擎回 direction_forbids(契约 E-13 第 8 条) */
  direction?: SyncDirection
  onDone: () => void
}) {
  const { t } = useI18n()
  // 网盘 / 本地文件夹那一行(只有它带方向):另一边不叫「云端」
  const remote = direction !== undefined
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  if (!count) return null
  // 「留较新的」判到允许的那边时引擎照做(push 时本机较新、pull 时云端较新);「全部…」照给,判不了的引擎算进 cannotDecide(Codex)
  const actions = direction === 'push' ? (['local', 'newer'] as const) : direction === 'pull' ? (['cloud', 'newer'] as const) : (['local', 'cloud', 'both', 'newer'] as const)
  const newerOk = (n: 'local' | 'remote' | null): boolean => !!n && (direction === 'push' ? n === 'local' : direction === 'pull' ? n === 'remote' : true)
  const all = async (action: 'local' | 'cloud' | 'both' | 'newer'): Promise<void> => {
    if (!token) return
    setBusy('*'); setError(null); setNote(null)
    const r = await vaultSync.resolveAll(bindingId, action, token)
    setBusy(null)
    if (!r.ok) setError(syncErrorText(r.error, t))
    else if (r.value) setNote(t('ssync.review.allDone', { n: r.value.resolved, left: r.value.cannotDecide + r.value.stale + r.value.failed }))
    onDone()
  }
  const act = async (ref: HeldRef, action: 'local' | 'cloud' | 'both' | 'newer'): Promise<void> => {
    setBusy(ref.path); setError(null)
    const r = await vaultSync.resolve(ref, action)
    setBusy(null)
    if (!r.ok) setError(syncErrorText(r.error, t))
    onDone()
  }
  return (
    <div className="ssync-held" data-binding={bindingId}>
      <div className="ssync-held-head"><span className="vsync-dot is-warning" aria-hidden="true" />{t('ssync.review.count', { n: count })}</div>
      {!items?.length && <div className="ssync-faint ssync-held-note">{t('ssync.review.noList')}</div>}
      {items?.map((h) => (
        <div key={h.path} className="ssync-held-row" title={h.path}>
          <FileText size={13} aria-hidden="true" />
          <span className="ssync-held-name">{baseName(h.path)}</span>
          <span className="ssync-faint">{h.newer === 'local' ? t('ssync.sum.newerHere') : h.newer === 'remote' ? t(remote ? 'ssync.sum.newerThere' : 'ssync.sum.newerCloud') : t('vsync.panel.newerUnknown')}</span>
          <span className="ssync-grow" />
          {actions.map((a) => (
            <button key={a} type="button" className="btn ghost sm" disabled={busy !== null || (a === 'newer' && !newerOk(h.newer))} onClick={() => void act(h.ref, a)}>
              {t(a === 'local' ? 'ssync.review.useLocal' : a === 'cloud' ? (remote ? 'ssync.review.useThere' : 'ssync.review.useCloud') : a === 'both' ? 'ssync.review.both' : 'ssync.review.newer')}
            </button>
          ))}
        </div>
      ))}
      {token && !!items?.length && (
        <div className="ssync-held-row ssync-held-all" data-ssync-held-all="">
          <span className="ssync-faint">{t('ssync.review.all', { n: count })}</span>
          <span className="ssync-grow" />
          {actions.map((a) => (
            <button key={a} type="button" className="btn ghost sm" disabled={busy !== null} onClick={() => void all(a)}>
              {t(a === 'local' ? 'ssync.review.useLocal' : a === 'cloud' ? (remote ? 'ssync.review.useThere' : 'ssync.review.useCloud') : a === 'both' ? 'ssync.review.both' : 'ssync.review.newer')}
            </button>
          ))}
        </div>
      )}
      {note && <div className="ssync-faint ssync-held-note" role="status">{note}</div>}
      {error && <div className="ssync-error" role="alert">{error}</div>}
    </div>
  )
}

type Message = (key: string, vars?: Record<string, unknown>) => string
// The picker does not create the destination. Extend performs the exclusive
// write after validating the original, the account and both root snapshots.
export async function saveHumanOriginal(source: HumanOriginal, path: string, current: () => boolean, t: Message): Promise<string | null> {
  if (!window.tangu?.pickNewFile) return t('vsync.code.rootsUnsupported')
  let destination
  try { destination = await window.tangu.pickNewFile(path.split('/').pop() ?? '') }
  catch (e) { return t(String(e).includes('destination_exists') ? 'vsync.code.destinationExists' : 'vsync.code.invalidDestination') }
  if (!destination || !current()) return null
  const r = await vaultSync.humanRecovery({ ...source, action: 'saveOriginal', destination })
  if (!r.ok) return humanSyncError(r.error, t)
  return r.value && 'saved' in r.value && r.value.saved ? t('ssync.recovery.saved', { path: r.value.path }) : t('vsync.code.invalidDestination')
}

/** The same review list for vaults and profile files. Never authorize a
 * batch without showing its paths, sides and any truncated count. */
export function DeleteReview({ count, deletes, human = false, busy, onChoose }: {
  count: number
  deletes: { token: string; items: Array<{ path: string; side: 'cloud' | 'local' }> } | null
  human?: boolean
  busy: boolean
  onChoose: (remove: boolean, token: string) => void
}) {
  const { t } = useI18n()
  const items = deletes?.items?.slice(0, 20) ?? []
  return (
    <div className="ssync-note ssync-ask" data-ssync-human-deletes={human || undefined}>
      <span>{t('ssync.review.deletes', { n: count })}</span>
      {!!items.length && <div className="ssync-del-list" aria-label={t('ssync.review.deletesList')}>
        {items.map(d => (
          <div key={`${d.side}:${d.path}`} className="ssync-del-row" title={d.path}>
            {/* side is the copy still present, which confirmation would delete. */}
            {human
              ? <div className="ssync-sum-dest">{t(d.side === 'cloud' ? 'ssync.human.deleteCloudCopy' : 'ssync.human.deleteLocalCopy', { path: d.path })}</div>
              : <><span className="ssync-del-side">{t(d.side === 'cloud' ? 'ssync.review.deletesCloud' : 'ssync.review.deletesLocal')}</span><span>{d.path}</span></>}
          </div>
        ))}
        {count > items.length && <div className="ssync-faint">{t('ssync.sum.more', { n: count - items.length })}</div>}
      </div>}
      {human && deletes?.token && !!items.length && <span>{t('ssync.human.keepExplanation')}</span>}
      {deletes?.token && !!items.length && <div className="ssync-ask-acts">
        <button type="button" className="btn sm" disabled={busy} onClick={() => onChoose(false, deletes.token)}>{t(human ? 'ssync.human.keep' : 'ssync.review.deletesAbandon')}</button>
        <button type="button" className="btn danger sm" disabled={busy} onClick={() => {
          if (!human || window.confirm(t('ssync.human.confirmDelete', { n: count }))) onChoose(true, deletes.token)
        }}>{t(human ? 'ssync.human.delete' : 'ssync.review.deletesConfirm')}</button>
      </div>}
    </div>
  )
}

const humanOrigins = new Set(['first-contact', 'conflict', 'use-cloud', 'merge-both', 'legacy-held'])
type RecoveryAction = 'restore' | 'copy' | 'view' | 'saveOriginal' | 'recoverRows'
export function RecoveryList({ refreshKey, countError, reload, isCurrentAccount }: {
  refreshKey: string; countError?: string; reload: () => Promise<void>; isCurrentAccount: () => boolean
}) {
  const { t, locale } = useI18n()
  const [rows, setRows] = useState<RecoveryEventView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ id: string; path: string; text: string } | null>(null)
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null)
  useEffect(() => {
    if (countError) { setRows(null); setPreview(null); return }
    let alive = true
    void vaultSync.recoveryList().then((r) => {
      if (!alive || !isCurrentAccount()) return
      if (r.ok && Array.isArray(r.value)) {
        setRows(r.value)
        setError(null)
        setPreview(prev => prev && r.value.some(e => e.eventId === prev.id && e.actions?.includes('view')) ? prev : null)
      }
      else { setRows(null); setError(r.ok ? 'recover_unreadable' : r.error) }
    })
    return () => { alive = false }
  }, [refreshKey, countError, retry, isCurrentAccount])
  const act = async (ev: RecoveryEventView, action: RecoveryAction): Promise<void> => {
    if (busy || !isCurrentAccount()) return
    const { eventId, path } = ev
    if (action === 'view' && preview?.id === eventId) { setPreview(null); return }
    if (action === 'recoverRows' && !window.confirm(t('ssync.recovery.confirmRows', { path }))) return
    if (!isCurrentAccount()) return
    setBusy(true)
    setNotice(null)
    const say = (text: string) => setNotice({ id: eventId, text })
    try {
      if (action === 'restore') {
        const r = await vaultSync.recoveryRestore(eventId)
        say(r.ok ? t('ssync.recoveryRestored', { path: r.value?.path ?? path }) : syncErrorText(r.error, t))
      } else if (action === 'saveOriginal') {
        const text = await saveHumanOriginal({ eventId }, path, isCurrentAccount, t)
        if (text) say(text)
      } else {
        const r = await vaultSync.humanRecovery({ eventId, action: action === 'copy' ? 'view' : action })
        if (!isCurrentAccount()) return
        if (!r.ok) { say(humanSyncError(r.error, t)); return }
        const v = r.value
        if (action === 'recoverRows' && v && 'restored' in v) {
          say(t('ssync.recovery.result', { restored: v.restored, skipped: v.skipped }))
        } else if (v && 'text' in v && typeof v.text === 'string') {
          if (action === 'copy') {
            try { await navigator.clipboard.writeText(v.text); say(t('ssync.recovery.copied')) }
            catch { say(t('ssync.recovery.copyFailed')) }
          } else setPreview({ id: eventId, path: v.path, text: v.text })
        } else say(t('vsync.code.recoveryUnreadable'))
      }
    } finally { setBusy(false) }
  }
  const problem = countError || error
  const shown = !problem && rows ? (all ? rows : rows.slice(0, 5)) : []
  return (
    <div data-ssync-recovery="">
      <div className="ssync-block">
        <p className="ssync-faint ssync-block-lead">{t(!rows || rows.some(ev => ev.reason === 'legacy-held') ? 'ssync.recovery.local' : 'ssync.recoveryDesc')}</p>
        {problem && <div className="ssync-note" role="alert">
          <span className="ssync-error">{humanSyncError(problem, t)}</span>
          <button type="button" className="btn sm" disabled={busy} onClick={() => {
            if (countError) void reload()
            else setRetry(n => n + 1)
          }}>{t('ssync.retry')}</button>
        </div>}
        {!problem && rows && !rows.length && <div className="ssync-faint ssync-empty">{t('ssync.recoveryNone')}</div>}
      </div>
      {shown.map(ev => {
        const human = ev.bindingId === 'kind-human'
        const view = preview?.id === ev.eventId ? preview : null
        const button = (action: RecoveryAction, label: string) => (
          <button type="button" className="btn ghost sm" disabled={busy} data-ssync-recovery-action={action} onClick={() => void act(ev, action)}>{t(label)}</button>
        )
        return <div key={ev.eventId} className="ssync-vault ssync-block" data-ssync-event={ev.eventId}>
          <div className="ssync-rec-row" title={ev.path}>
            <History size={13} aria-hidden="true" />
            <span className="ssync-rec-name">{human ? ev.path : baseName(ev.path)}</span>
            <span className="ssync-faint">{t(ev.side === 'cloud' ? 'ssync.recoverySide.cloud' : 'ssync.recoverySide.local')} · {formatDateTime(ev.at, { locale: locale === 'zh' ? 'zh' : 'en' })}</span>
            <span className="ssync-grow" />
            {!human && button('restore', 'ssync.recoveryRestore')}
          </div>
          {human && <div className="ssync-note">
            {humanOrigins.has(ev.reason) && <span>{t(`ssync.recovery.${ev.reason}`)}</span>}
            <div className="ssync-ask-acts">
              {ev.actions?.includes('view') && <>{button('view', view ? 'ssync.recovery.close' : 'ssync.recovery.view')}{button('copy', 'ssync.recovery.copy')}</>}
              {ev.actions?.includes('saveOriginal') && button('saveOriginal', 'ssync.recovery.save')}
              {ev.actions?.includes('recoverRows') && button('recoverRows', 'ssync.recovery.rows')}
            </div>
          </div>}
          {notice?.id === ev.eventId && <div className="ssync-note ssync-sum-dest" role="status">{notice.text}</div>}
          {human && view && ev.actions?.includes('view') && <div className="ssync-ignore">
            <span className="ssync-sum-dest">{view.path}</span>
            <textarea aria-label={view.path} readOnly rows={6} value={view.text} />
          </div>}
        </div>
      })}
      {!problem && rows && rows.length > 5 && <div className="ssync-block"><button type="button" className="ssync-link" onClick={() => setAll((v) => !v)}>{all ? t('ssync.sum.collapse') : t('ssync.recoveryMore', { n: rows.length - 5 })}</button></div>}
    </div>
  )
}


/** 同步记录:最近 4 轮(所有库,带库名)+「全部记录（30 天）」。 */
export function RecordsBlock() {
  const { t } = useI18n()
  const { rows, unavailable } = useSyncRecords({ limit: 4, enabled: true })
  if (!window.syncRecords) return null
  const now = Date.now()
  const sameDay = (a: number): boolean => new Date(a).toDateString() === new Date(now).toDateString()
  return (
    <div className="ssync-block" data-ssync-records="">
      {unavailable && <div className="ssync-faint">{t('vsync.panel.recordsUnavailable')}</div>}
      {rows && !rows.length && <div className="ssync-faint ssync-empty">{t('vsync.panel.noRecords')}</div>}
      {rows?.map((r) => (
        <div key={r.id} className="ssync-rec-row" data-failed={r.failedCount > 0 || undefined}>
          <b className="ssync-rec-vault">{r.vault ? folderName(r.vault) : t('ssync.cloudNotes')}</b>
          <span className="ssync-rec-time">{sameDay(r.finishedAt) ? formatTime(r.finishedAt) : formatDateTime(r.finishedAt)}</span>
          <span className="ssync-rec-sum">{recordSummary(r, t)}</span>
          <span className="ssync-grow" />
          {r.failedCount > 0 && (
            <span className="ssync-warn" title={r.failed.map((f) => `${f.path} · ${failureText(f, r.target, t)}`).join('\n')}><AlertCircle size={14} aria-hidden="true" /></span>
          )}
        </div>
      ))}
      <button type="button" className="ssync-link ssync-rec-all" onClick={openSyncRecords}>{t('ssync.recordsAll')} ›</button>
      <p className="ssync-faint ssync-block-foot">{t('ssync.recordsLocal')}</p>
    </div>
  )
}

/** Forsion Extend 停用 / 没加载时的说明 + 启用按钮(契约 §7 第 1 条:停用 Extend 同步也停)。 */
export function ExtendOffNotice() {
  const { t } = useI18n()
  const ext = usePluginStore((s) => s.plugins.find((p) => p.id === 'forsion-extend'))
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(!!ext?.restartPending)
  const off = !!ext?.bundleOff
  const enable = async (): Promise<void> => {
    if (!window.tangu?.setBundleEnabled || !ext) return
    setBusy(true)
    try {
      const { restartPending } = await window.tangu.setBundleEnabled(ext.id, true)
      usePluginStore.setState((s) => ({ plugins: s.plugins.map((x) => (x.id === ext.id ? { ...x, bundleOff: false, restartPending } : x)) }))
      usePluginStore.getState().enable(ext.id, { quiet: true })
      setPending(true)
    } finally { setBusy(false) }
  }
  return (
    <div className="ssync-off" role="status" data-ssync-off={off ? 'disabled' : 'not-loaded'}>
      <AlertCircle size={16} aria-hidden="true" />
      <div className="ssync-off-copy">
        <b>{off || pending ? t('ssync.off.title') : t('ssync.off.notLoaded')}</b>
        <p>{off || pending ? t('ssync.off.desc') : t('ssync.off.notLoadedDesc')}</p>
        {pending && <p className="ssync-faint">{t('ssync.off.restartPending')}</p>}
      </div>
      <div className="ssync-off-acts">
        {off && !pending && window.tangu?.setBundleEnabled && <button type="button" className="btn primary sm" disabled={busy} onClick={() => void enable()}>{t('ssync.off.enable')}</button>}
        {pending && window.tangu?.relaunchApp && <button type="button" className="btn primary sm" onClick={() => void window.tangu!.relaunchApp!()}>{t('ssync.off.restart')}</button>}
        {!off && !pending && <button type="button" className="btn sm" onClick={() => window.dispatchEvent(new CustomEvent('forsion:open-settings', { detail: 'amadeus-plugins' }))}>{t('ssync.off.plugins')}</button>}
      </div>
    </div>
  )
}

/** 接手卡(方案 V10):接手完成后在同步面板顶上出一次,数字照实写。dismiss 通道 E 还没有时不画「知道了」(契约 U-1 第 2 条)。 */
export function HandoverCard({ bindingId, items, cadence, card, remoteLabel, onDismissed }: {
  bindingId: string
  /** 网盘 / 本地文件夹那一行:去处名字 */
  remoteLabel?: string
  items: number
  /** 这一条实际按什么跑(新版 Extend 是这个库自己的实际间隔;老的 = 默认间隔),不到一分钟的写秒 */
  cadence: CadenceSetting
  card: { adopted: number; filled: number; held: number; revived: number }
  onDismissed: () => void
}) {
  const { t } = useI18n()
  const [canDismiss, setCanDismiss] = useState(true)
  const every = cadence.kind === 'interval' ? t('ssync.everyLower', { d: durationText(cadence.seconds, t) }) : t('ssync.handover.manual')
  // 网盘 / 本地文件夹那一行的接手卡(旧网盘同步交过来的,来源 D):不说「一项项开着的」「云端的位置」;只手动时不说「定时」(Codex P2)
  const manual = cadence.kind !== 'interval'
  return (
    <div className="ssync-handover" role="status" data-ssync-handover={bindingId}>
      <b>{t(manual ? 'ssync.handover.titleManual' : 'ssync.handover.title')}</b>
      <p>{manual
        ? (remoteLabel ? t('ssync.handover.bodyRemoteManual', { label: remoteLabel }) : t('ssync.handover.bodyManual', { items }))
        : (remoteLabel ? t('ssync.handover.bodyRemote', { label: remoteLabel, cadence: every }) : t('ssync.handover.body', { items, cadence: every }))}</p>
      <p className="ssync-faint">{t('ssync.handover.counts', { adopted: card.adopted, filled: card.filled, held: card.held })}</p>
      {card.revived > 0 && <p className="ssync-faint">{t('ssync.handover.revived', { n: card.revived })}</p>}
      {canDismiss && (
        <button type="button" className="btn sm" onClick={() => void vaultSync.dismissCard(bindingId).then((r) => { if (r.ok) onDismissed(); else setCanDismiss(false) })}>
          {t('ssync.handover.ok')}
        </button>
      )}
    </div>
  )
}
