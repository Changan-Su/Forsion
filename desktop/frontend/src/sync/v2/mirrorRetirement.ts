import { useEffect } from 'react'
import { create } from 'zustand'
import { onAccountWillChange } from '../../services/accountTransition'
import { ensureVaultSyncSubscribed, useVaultSyncRaw } from '../vaultSyncStore'
import { CHANNEL_MISSING, EXTEND_UNAVAILABLE, vaultSync } from './client'

type Retirement = { done?: boolean; failed: boolean; deviceName?: string }
const unknown: Retirement = { failed: false }
const unsupported: Retirement = { done: false, failed: false }
export const useMirrorRetirement = create<Retirement & { accountEpoch: number }>(() => ({ ...unknown, accountEpoch: 0 }))

let account: string | number | undefined
let changingAccount = false
let epoch = 0
let revision = 0
let pending: Promise<void> | undefined
const confirmedByAccount = new Map<string | number, Retirement>()

export function refreshMirrorRetirement(): Promise<void> {
  if (changingAccount) return Promise.resolve()
  if (pending) return pending
  const request = ++revision
  pending = read(request).finally(() => { if (request === revision) pending = undefined })
  return pending
}

async function read(request: number): Promise<void> {
  const tangu = window.tangu
  const auth = await tangu?.authStatus?.().catch(() => null)
  if (request !== revision) return
  const identified = auth?.loggedIn === false ? epoch : auth?.accountId ?? account ?? epoch
  if (account !== undefined && account !== identified) {
    confirmedByAccount.delete(epoch)
    ++epoch
  }
  account = typeof identified === 'number' ? epoch : identified
  const previous = confirmedByAccount.get(account) ?? unknown
  useMirrorRetirement.setState({ ...previous, done: previous.done, deviceName: previous.deviceName, accountEpoch: epoch })
  const result = await vaultSync.get()
  if (request !== revision) return

  let snapshot: Retirement
  if (result.ok && result.value) {
    snapshot = {
      done: result.value.mode === 'full' && result.value.mirrorRetire?.phase === 'done',
      failed: false,
      deviceName: result.value.device?.name,
    }
  } else if (!result.ok && (result.error === CHANNEL_MISSING || result.error === EXTEND_UNAVAILABLE)) {
    snapshot = unsupported
  } else {
    snapshot = { ...previous, failed: true }
  }
  confirmedByAccount.set(account, snapshot)
  useMirrorRetirement.setState({ ...snapshot, done: snapshot.done, deviceName: snapshot.deviceName })
}

let users = 0
let stop: (() => void) | undefined
/** A single account-scoped get snapshot per renderer, shared by every consumer of mirror retirement. */
export function watchMirrorRetirement(): () => void {
  if (!window.amadeusSync) return () => {}
  if (users++ === 0) {
    ensureVaultSyncSubscribed()
    const resetAccount = (): void => {
      ++revision
      pending = undefined
      account = undefined
      confirmedByAccount.delete(epoch)
      useMirrorRetirement.setState({ done: undefined, failed: false, deviceName: undefined, accountEpoch: ++epoch })
    }
    const willChange = onAccountWillChange(() => { changingAccount = true; resetAccount() })
    const changed = window.tangu?.onAuthChanged?.(() => {
      changingAccount = false
      resetAccount()
      void refreshMirrorRetirement()
    })
    const status = useVaultSyncRaw.subscribe(({ v2 }, previous) => {
      if (v2?.mode !== previous.v2?.mode || v2?.mirrorRetire?.phase !== previous.v2?.mirrorRetire?.phase) {
        ++revision
        pending = undefined
        void refreshMirrorRetirement()
      }
    })
    window.addEventListener('focus', refreshMirrorRetirement)
    void refreshMirrorRetirement()
    stop = () => {
      willChange()
      changed?.()
      status()
      window.removeEventListener('focus', refreshMirrorRetirement)
      // The account may change when nobody is watching. Re-identify it when the next consumer starts.
      changingAccount = false
      resetAccount()
    }
  }
  return () => { if (--users === 0) stop?.() }
}

export function useWatchMirrorRetirement(enabled = true): void {
  useEffect(() => { if (enabled) return watchMirrorRetirement() }, [enabled])
}
