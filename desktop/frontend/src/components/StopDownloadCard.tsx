import { useRef, useState } from 'react'
import { Cloud, Folder, RefreshCw, TriangleAlert } from 'lucide-react'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { useI18n } from '../i18n'
import { vaultSync } from '../sync/v2/client'
import { finishStopLanding, prepareStopLanding, stopBindingConfirmation, stopOnlinePlan } from '../sync/v2/finishStopLanding'
import { runStopLanding, stopPreflight, type StopPhase, type StopRun } from '../sync/v2/stopLanding'
import type { BindingView, VaultSyncGet } from '../sync/v2/types'
import { refreshVaultSync } from '../sync/vaultSyncStore'
import { holdDesktopLocalVaultForStop, waitForDesktopOnlineMount } from '../amadeus/desktopOnlineVault'
import { landingError } from './vaultLandingMessages'
import { VaultLandingDialog } from './VaultLandingDialog'

export function StopDownloadCard({ binding, blocked, onlineCapable, onClose, onReview, onStopped }: {
  binding: BindingView
  blocked?: boolean
  onlineCapable?: boolean
  onClose: () => void
  onReview: () => void
  onStopped: (forgot: boolean, problem?: string) => void
}) {
  const { t } = useI18n()
  const [opening] = useState(() => stopBindingConfirmation(binding))
  const [confirmed, setConfirmed] = useState(opening)
  const [snapshot, setSnapshot] = useState(binding)
  const [result, setResult] = useState<StopRun | null>(null)
  const [phase, setPhase] = useState<StopPhase | null>(null)
  const inFlight = useRef(false)
  const preflight = stopPreflight(snapshot)
  const canStart = !blocked && preflight.eligible && !!confirmed
  const name = snapshot.name
  const close = () => { if (!inFlight.current) onClose() }
  const currentBinding = (data?: VaultSyncGet) => data?.mode === 'full'
    ? data.bindings.find((b) => b.id === binding.id && b.root === binding.root) : undefined
  const requireConfirmation = (current?: BindingView) => {
    const next = current ? stopBindingConfirmation(current) : null
    if (current && next && next.identity === opening?.identity &&
      next.expectedGeneration !== undefined && next.expectedGeneration !== confirmed?.expectedGeneration) {
      setConfirmed(next)
      setSnapshot(current)
    } else setConfirmed(null)
    setResult({ kind: 'binding_changed' })
  }
  const run = async (syncFirst: boolean, directConfirmed = false) => {
    if (inFlight.current || !canStart || !confirmed) return
    inFlight.current = true
    setPhase(syncFirst ? 'syncing' : 'stopping')
    let release: (() => Promise<void>) | null = null
    try {
      const fresh = await vaultSync.get()
      if (!fresh.ok) { setResult({ kind: 'failed', code: fresh.error }); return }
      const current = currentBinding(fresh.value)
      const actual = current ? stopBindingConfirmation(current) : null
      if (!current || actual?.identity !== confirmed.identity || actual.expectedGeneration !== confirmed.expectedGeneration) {
        requireConfirmation(current)
        return
      }
      const pre = stopPreflight(current)
      if (!pre.eligible) { setResult({ kind: 'busy', code: pre.reason }); return }
      if (!syncFirst && !directConfirmed && pre.recommendSyncFirst) { setSnapshot(current); return }

      const openRoot = usePageStore.getState().vaultRoot
      const canOpenOnline = fresh.value.onlineCapable === true && openRoot === binding.root
      const listed = canOpenOnline ? await vaultSync.libraries() : null
      const online = stopOnlinePlan(current, canOpenOnline, listed?.ok && !listed.value.stale ? listed.value.list.libraries : undefined)
      const problem = await prepareStopLanding(amadeus, binding.root, openRoot, online.target)
      if (problem) { setResult({ kind: 'failed', code: problem }); return }

      release = await holdDesktopLocalVaultForStop(binding.root)
      if (!release) {
        setResult({ kind: 'failed', code: 'vault-switch-failed' })
        return
      }
      const destination = online.target
      const { identity, ...expected } = confirmed
      const r = await runStopLanding(vaultSync, { bindingId: current.id, syncFirst, ...expected })
      if (r.kind === 'binding_changed') {
        const latest = await vaultSync.get()
        requireConfirmation(latest.ok ? currentBinding(latest.value) : undefined)
        return
      }
      setResult(r)
      if (r.kind === 'stopped') {
        const after = await vaultSync.get()
        const unbound = r.root === binding.root && after.ok && after.value?.mode === 'full' && !after.value.bindings.some((b) => b.root === r.root)
        const problem = unbound ? await finishStopLanding(amadeus, r.root, () => usePageStore.getState().vaultRoot,
          (root) => usePageStore.getState().switchLocalVault(root), destination ? {
            target: destination,
            open: async () => {
              const opened = await vaultSync.openOnline(destination.libraryId)
              if (!opened.ok) return false
              return waitForDesktopOnlineMount(destination)
            },
          } : undefined) : null
        const forgot = unbound && !problem && await amadeus.forgetVault?.(r.root).catch(() => false) === true
        onClose()
        if (problem) onStopped(false, problem)
        else onStopped(forgot)
      }
    } catch { setResult({ kind: 'failed', code: 'failed' }) }
    finally {
      try { await release?.() } catch { /* The host also releases when this document is gone. */ }
      inFlight.current = false
      setPhase(null)
      refreshVaultSync()
    }
  }

  const pending = result?.kind === 'pending' || result?.kind === 'unconfirmed'
  const direct = pending || result?.kind === 'not_running'
  const changed = result?.kind === 'binding_changed'
  const extra = preflight.eligible && preflight.recommendSyncFirst
  const code = blocked ? 'local-vault-unavailable' : !preflight.eligible ? preflight.reason
    : result?.kind === 'gone' ? 'binding_not_found' : result?.kind === 'not_running' ? 'binding_not_running'
      : result?.kind === 'failed' || result?.kind === 'busy' ? result.code : null
  const status = changed ? t(canStart ? 'landing.err.binding_changed' : 'landing.err.stop-binding-changed')
    : result?.kind === 'pending' ? t('landing.pending', { n: result.pending + result.failures, m: result.held })
      : result?.kind === 'unconfirmed' ? t('landing.unconfirmed')
        : result?.kind === 'local_pending' ? t('landing.localPending', { name })
          : code ? landingError(t, code, name) : null
  const terminal = !!status && !pending && !direct && !(changed && canStart)
  const rows = [
    { Icon: Folder, title: t('landing.stopFolder', { path: binding.root }), detail: t('landing.stopFolderDesc'), fate: t('landing.kept') },
    { Icon: Cloud, title: t('landing.stopCloud', { name }), detail: t(onlineCapable ? 'landing.stopCloudDesc' : 'landing.stopCloudKeptDesc'), fate: t('landing.unchanged') },
    { Icon: RefreshCw, title: t('landing.stopLink'), detail: t('landing.stopLinkDesc'), fate: t('landing.stops') },
  ]

  return <VaultLandingDialog kind="stop" title={t('landing.stopTitle', { name })} onClose={close}>
    {result?.kind !== 'local_pending' && <div className="un-list">{rows.map(({ Icon, title, detail, fate }) => <div className="un-row" key={title}>
      <Icon size={15} /><div className="un-tx">{title}<small>{detail}</small></div><span className="un-pill">{fate}</span>
    </div>)}</div>}
    {status && <div className="dialog-msg" role="status">{status}</div>}
    {extra && (!status || (changed && canStart)) && <div className="dialog-msg landing-box landing-stop-warning"><TriangleAlert size={15} aria-hidden="true" />{preflight.unknown ? t('landing.leftoverUnknown') : t('landing.leftover', { n: preflight.unsynced, m: preflight.held })}</div>}
    <div className="dialog-actions">
      {canStart && !terminal && (extra || direct) && <button type="button" className="dialog-btn landing-button-first" disabled={!!phase} onClick={() => void run(false, true)}>{t('landing.stopNow')}</button>}
      {pending && <button type="button" className="dialog-btn" disabled={!!phase} onClick={() => { close(); onReview() }}>{t('landing.seeWhich')}</button>}
      <button type="button" className="dialog-btn" data-primary={terminal || pending || undefined} autoFocus={!extra || terminal}
        disabled={!!phase} onClick={close}>{t(terminal ? (changed ? 'common.close' : 'landing.ok') : pending ? 'landing.keepSyncing' : 'amdlg.cancel')}</button>
      {canStart && !terminal && !direct && <button type="button" className="dialog-btn" data-primary autoFocus={extra} disabled={!!phase}
        onClick={() => void run(extra)}>{t(phase ? `landing.${phase}` : extra ? 'landing.syncFirst' : 'landing.stopConfirm')}</button>}
    </div>
  </VaultLandingDialog>
}
