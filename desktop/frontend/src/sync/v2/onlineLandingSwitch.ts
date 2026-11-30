import { create } from 'zustand'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { ONLINE_LANDING_CHECK_MS, isOnlineLandingBlocked, parseOnlineLandingRound, sameOnlineLandingRound, type OnlineLandingSeal } from '@amadeus-shared/onlineLanding'
import { getBridgeShell } from '@amadeus/bridgeShell'
import { switchFromOnline } from '@amadeus/desktopOnlineVault'
import { flushAllScopes, usePageStore } from '@amadeus/store/pageStore'
import { translate } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { holdInteraction } from '../../services/interactionLock'
import { windowKind } from '../../windowKind'
import { ensureVaultSyncSubscribed, useVaultSyncRaw } from '../vaultSyncStore'
import { vaultSync } from './client'
import { downloadSettled, verifyOnlineLanding, type CheckResult } from './download'
import type { BindingView, VaultSyncStatus } from './types'

type LandingBinding = VaultSyncStatus['bindings'][number]
type Attempt = { ref: OnlineVaultRef; id: string; root: string }
type Progress = Attempt & { checking: boolean; result?: CheckResult }
export const useOnlineLanding = create<{ progress: Progress | null }>(() => ({ progress: null }))
const getProgress = () => useOnlineLanding.getState().progress
const setProgress = (progress: Progress | null) => useOnlineLanding.setState({ progress })
let activeCheck: { progress: Progress; cancel(): void } | undefined
const ROUND_POLL_MS = 1_000
const MAX_ROUND_REQUESTS = 2

const matches = (binding: LandingBinding, ref: OnlineVaultRef): boolean =>
  binding.target.kind === 'penzor' && binding.target.vaultId === ref.vaultId && binding.target.prefix === ref.prefix &&
  binding.role === 'primary' && binding.enabled === true && binding.paused === false && binding.scope.mode === 'all' && !binding.scope.ignore?.length && binding.state === 'active'

function sameAttempt(a: Attempt | null, b: Attempt): boolean {
  return !!a && a.ref === b.ref && a.id === b.id && a.root === b.root
}

async function waitForLandingRound(
  sealedAt: number,
  readBinding: () => Promise<BindingView | undefined>,
  requestRound: () => Promise<boolean>,
  whileSealed: <T>(work: Promise<T>) => Promise<T>,
): Promise<BindingView | undefined> {
  let stopped = false
  let nextPoll: ReturnType<typeof setTimeout> | undefined
  let wakePoll: (() => void) | undefined
  const poll = async () => {
    let requests = 0
    while (!stopped) {
      const binding = await readBinding()
      if (stopped || !binding) return
      const settle = downloadSettled(binding, sealedAt)
      const awaitingRound = settle === 'round_before_seal' || (settle === 'no_round' && binding.lastRound === null)
      if (!awaitingRound) return binding
      // Extend acknowledges vaultsync:run immediately. A request that reaches a busy engine
      // can join its current round without starting another. Poll lastRound even after an idle reply.
      const phase = binding.status.phase
      if (requests < MAX_ROUND_REQUESTS && (phase === 'idle' || phase === 'error')) {
        requests++
        if (!(await requestRound())) return
      }
      if (!stopped) await new Promise<void>((resolve) => {
        wakePoll = resolve
        nextPoll = setTimeout(resolve, ROUND_POLL_MS)
      })
    }
  }
  try {
    return await whileSealed(poll())
  } finally {
    stopped = true
    clearTimeout(nextPoll)
    wakePoll?.()
  }
}

async function checkLanding(attempt: Attempt): Promise<void> {
  const before = getProgress()
  if (!sameAttempt(before, attempt) || before?.checking || usePageStore.getState().onlineVault !== attempt.ref) return
  const shell = getBridgeShell(window)
  const local = shell?.local
  if (!shell || !local?.onlineLandingSeal || !local.onlineLandingRelease || !local.vaultFileHashes || !local.switchVault) return
  const ref = attempt.ref
  const progress = { ...attempt, checking: true, result: before?.result }
  const unlock = holdInteraction()
  const deadlineAt = Date.now() + ONLINE_LANDING_CHECK_MS
  const queuedSwitch = new AbortController()
  let cancelled = false
  let dispatching = false
  let seal: OnlineLandingSeal | null = null
  let releaseTask: Promise<void> | undefined
  const releaseSeal = (id: string) => releaseTask ??= Promise.resolve().then(() => local.onlineLandingRelease!(id))
  let rejectCheck!: (error: Error) => void
  const cancellation = new Promise<never>((_, reject) => { rejectCheck = reject })
  const cancel = () => {
    if (cancelled) return
    cancelled = true
    if (dispatching && seal) {
      // Release the host guard, then let G4 report the actual outcome if it already committed.
      void releaseSeal(seal.id).catch(() => {})
      return
    }
    queuedSwitch.abort()
    rejectCheck(new Error('vault-scope-changed'))
  }
  const timer = setTimeout(cancel, deadlineAt - Date.now())
  const bounded = <T,>(work: Promise<T>) => Promise.race([work, cancellation])
  const current = () => getProgress() === progress && usePageStore.getState().onlineVault === ref
  const canContinue = () => current() && !cancelled && Date.now() < deadlineAt
  const readBinding = async () => {
    if (!canContinue()) return
    const data = await bounded(vaultSync.get())
    if (!canContinue() || !data.ok || data.value.mode !== 'full') return
    const binding = data.value.bindings.find((b) => b.id === attempt.id && b.root === attempt.root && matches(b, ref))
    if (binding && !isOnlineLandingBlocked(binding.status?.reason)) return binding
  }
  activeCheck = { progress, cancel }
  setProgress(progress)
  let sealRequest: Promise<OnlineLandingSeal | null> | undefined
  let result: CheckResult = { ready: false, unverified: true, mismatches: [], hidden: [] }
  try {
    const first = await bounded(readBinding())
    if (!first || first.firstRound || typeof first.generation !== 'number' || !Number.isSafeInteger(first.generation)) return
    await bounded(flushAllScopes(true))
    if (!canContinue()) return
    await bounded(shell.drain())
    if (!canContinue()) return
    sealRequest = local.onlineLandingSeal(ref, { bindingId: attempt.id, root: attempt.root, deadlineAt })
    const sealed = seal = await bounded(sealRequest)
    if (!sealed || !canContinue()) return
    if (sealed.hidden.length || sealed.uncertain.length) {
      result = { ...result, hidden: sealed.hidden, unverified: sealed.uncertain.length > 0 }
      return
    }
    const releaseObserved = () => { if (!releaseTask) cancel() }
    void local.onlineLandingWait?.(sealed.id).then(releaseObserved, releaseObserved)
    const after = await waitForLandingRound(sealed.sealedAt, async () => {
      const binding = await readBinding()
      if (binding && binding.generation === first.generation) return binding
    }, async () => canContinue() && (await bounded(vaultSync.runForOnlineLanding(attempt.id, sealed.id))).ok, bounded)
    const round = parseOnlineLandingRound(after?.lastRound)
    if (!after || !round || !canContinue()) return
    result = await bounded(verifyOnlineLanding(after, sealed, async (path) =>
      canContinue() ? (await local.vaultFileHashes!(attempt.root, [path]))[0] ?? null : null,
    ))
    if (!result.ready) return
    // Recheck the exact round and binding after hashing, before entering the G4 switch queue.
    const latest = await readBinding()
    if (!latest || latest.generation !== after.generation || !sameOnlineLandingRound(latest.lastRound, round) ||
      downloadSettled(latest, sealed.sealedAt) !== 'settled') {
      result = { ...result, ready: false, unverified: true }
      return
    }
    const binding = { id: attempt.id, root: attempt.root, generation: first.generation }
    const root = await bounded(switchFromOnline(async (api) => {
      if (!canContinue()) return null
      // From dispatch, the host enforces the same deadline at the configuration commit.
      dispatching = true
      return api.switchVault!(attempt.root, { id: sealed.id, ref, binding, round })
    }, ref, queuedSwitch.signal))
    if (root === attempt.root) {
      useApp.getState().toast(translate('landing.toastDownloaded', { name: ref.name }))
    } else result = { ...result, ready: false, unverified: true }
  } catch {
    result = { ...result, ready: false, unverified: true }
  } finally {
    try {
      if (seal) {
        const releasing = releaseSeal(seal.id)
        if (cancelled) void releasing.catch(() => {})
        else await bounded(releasing)
      } else if (sealRequest) void sealRequest.then((late) => {
        if (late) return releaseSeal(late.id)
      }).catch(() => {})
    } finally {
      clearTimeout(timer)
      unlock()
      if (activeCheck?.progress === progress) activeCheck = undefined
      if (current()) setProgress({ ...attempt, checking: false, result })
    }
  }
}

export function retryOnlineLanding(): void {
  const progress = getProgress()
  if (progress) void checkLanding(progress).catch(() => {})
}

export function trackOnlineDownload(ref: OnlineVaultRef, bindingId: string, root: string): void {
  if (windowKind() !== 'main' || usePageStore.getState().onlineVault !== ref) return
  const attempt = { ref, id: bindingId, root }
  if (!sameAttempt(getProgress(), attempt)) setProgress({ ...attempt, checking: false })
  inspectLanding()
}

function inspectLanding(): void {
  const ref = usePageStore.getState().onlineVault
  const progress = getProgress()
  if (!progress) return
  if (progress.ref !== ref) { setProgress(null); return }
  const status = useVaultSyncRaw.getState().v2
  if (status?.mode !== 'full' || !Array.isArray(status.bindings)) return
  const binding = status.bindings.find((item) => item.id === progress.id && item.root === progress.root)
  if (!binding) {
    // A just-started download may not have appeared in the cached status yet.
    if (progress.checking || progress.result) setProgress(null)
    return
  }
  if (isOnlineLandingBlocked(binding.status?.reason) && activeCheck?.progress === progress) activeCheck.cancel()
  if (progress.checking || progress.result) return
  if (matches(binding, ref) && !binding.firstRound && binding.lastRound?.completed === true) retryOnlineLanding()
}

export function startOnlineLandingMonitor(): void {
  if (windowKind() !== 'main') return
  usePageStore.subscribe((next, prev) => { if (next.onlineVault !== prev.onlineVault) inspectLanding() })
  useVaultSyncRaw.subscribe((next, prev) => { if (next.v2 !== prev.v2) inspectLanding() })
  ensureVaultSyncSubscribed()
  inspectLanding()
}
