import { useEffect } from 'react'
import { create } from 'zustand'
import { onAccountWillChange } from '../../services/accountTransition'
import { ensureVaultSyncSubscribed, useVaultSyncRaw } from '../vaultSyncStore'
import { CHANNEL_MISSING, EXTEND_UNAVAILABLE, vaultSync } from './client'

type Retirement = { done?: boolean; failed: boolean; deviceName?: string }
const unknown: Retirement = { failed: false }
const unsupported: Retirement = { done: false, failed: false }
export const useMirrorRetirement = create<Retirement & { accountId: string | null; accountEpoch: number; transitioning: boolean }>(
  () => ({ ...unknown, accountId: null, accountEpoch: 0, transitioning: false }),
)

let account: string | null | undefined
let preparing = false
let checkingAccount = false
let epoch = 0
let revision = 0
let pending: Promise<void> | undefined
const confirmedByAccount = new Map<string | null | undefined, Retirement>()

function cancelRead(): void {
  ++revision
  pending = undefined
}

export function refreshMirrorRetirement(): Promise<void> {
  if (preparing) return Promise.resolve()
  if (pending) return pending
  const request = ++revision
  pending = read(request).finally(() => { if (request === revision) pending = undefined })
  return pending
}

async function read(request: number): Promise<void> {
  const auth = await window.tangu?.authStatus?.().catch(() => null)
  if (request !== revision) return
  const identified = auth?.loggedIn === false ? null : auth?.accountId || undefined
  if (identified !== undefined) {
    if (account !== undefined && account !== identified) ++epoch
    account = identified
  } else if (checkingAccount) {
    // Older Extend may have an auth status without an ID. Do not reuse the previous account for it.
    if (!auth && window.tangu?.authStatus) {
      useMirrorRetirement.setState({ failed: true })
      return
    }
    account = undefined
  }
  checkingAccount = false
  const previous = confirmedByAccount.get(account) ?? unknown
  useMirrorRetirement.setState({
    ...previous, done: previous.done, deviceName: previous.deviceName,
    accountId: account ?? null, accountEpoch: epoch, transitioning: false,
  })
  // Publishing a new account can synchronously cancel or supersede this read.
  if (request !== revision) return
  const result = await vaultSync.get()
  if (request !== revision) return

  let snapshot: Retirement
  if (result.ok && result.value) {
    const { mirrorRetire, mode, device } = result.value
    snapshot = mode === 'full' && mirrorRetire?.phase === 'blocked'
      && (mirrorRetire.reason === 'ledger_unreadable' || mirrorRetire.reason === 'config_unreadable')
      ? { ...previous, failed: true }
      : { done: mode === 'full' && mirrorRetire?.phase === 'done', failed: false, deviceName: device?.name }
  } else if (!result.ok && (result.error === CHANNEL_MISSING || result.error === EXTEND_UNAVAILABLE)) {
    snapshot = unsupported
  } else {
    snapshot = { ...previous, failed: true }
  }
  if (!snapshot.failed) confirmedByAccount.set(account, snapshot)
  useMirrorRetirement.setState({ ...snapshot, done: snapshot.done, deviceName: snapshot.deviceName })
}

let accountPort: Window['tangu']
let stopAccountEvents: (() => void) | undefined

/** Auth invalidation stays live while a view is unmounted, including during an online mount. */
function ensureAccountEvents(): void {
  const port = window.tangu
  if (accountPort === port) return
  stopAccountEvents?.()
  accountPort = port
  account = undefined
  confirmedByAccount.delete(undefined)
  confirmedByAccount.delete(null)
  preparing = false
  checkingAccount = false
  useMirrorRetirement.setState({ ...unknown, done: undefined, deviceName: undefined, accountId: null, transitioning: false })
  if (!port) return

  const willChange = onAccountWillChange(() => {
    preparing = true
    cancelRead()
    useMirrorRetirement.setState({ transitioning: true })
  })
  const changed = port.onAuthChanged?.((info) => {
    preparing = false
    cancelRead()
    checkingAccount = info?.committed !== false
    if (checkingAccount) {
      confirmedByAccount.delete(undefined)
      confirmedByAccount.delete(null)
      useMirrorRetirement.setState({ ...unknown, done: undefined, deviceName: undefined, accountId: null, transitioning: true })
    }
    void refreshMirrorRetirement()
  })
  stopAccountEvents = () => { willChange(); changed?.() }
}

let users = 0
let stop: (() => void) | undefined
/** A single account-scoped get snapshot per renderer, shared by every consumer of mirror retirement. */
export function watchMirrorRetirement(): () => void {
  if (!window.amadeusSync) return () => {}
  if (users++ === 0) {
    ensureAccountEvents()
    ensureVaultSyncSubscribed()
    const status = useVaultSyncRaw.subscribe(({ v2 }, previous) => {
      if (v2?.mode !== previous.v2?.mode || v2?.mirrorRetire?.phase !== previous.v2?.mirrorRetire?.phase
          || v2?.mirrorRetire?.reason !== previous.v2?.mirrorRetire?.reason) {
        cancelRead()
        void refreshMirrorRetirement()
      }
    })
    window.addEventListener('focus', refreshMirrorRetirement)
    void refreshMirrorRetirement()
    stop = () => {
      status()
      window.removeEventListener('focus', refreshMirrorRetirement)
      // A vault mount may remove the last subscriber. It does not change the account.
      cancelRead()
    }
  }
  return () => { if (--users === 0) stop?.() }
}

export function useWatchMirrorRetirement(enabled = true): void {
  useEffect(() => { if (enabled) return watchMirrorRetirement() }, [enabled])
}
