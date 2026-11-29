import { create } from 'zustand'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import type { OnlineLandingSeal } from '@amadeus-shared/onlineLanding'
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
const ROUND_POLL_MS = 1_000
const ROUND_WAIT_MS = 120_000 // Use the step34 P-20 verification ceiling for the round wait.
const MAX_ROUND_REQUESTS = 2
// Extend excludes these bindings before starting an engine. Engine errors such as offline can retry.
const ROUND_START_BLOCKERS: ReadonlySet<string> = new Set([
  'root_missing', 'root_renamed', 'double_engine',
  'vault_moving', 'vault_moved_duplicate', 'move_in_progress', 'cloud_deleted',
])

const matches = (binding: LandingBinding, ref: OnlineVaultRef): boolean =>
  binding.target.kind === 'penzor' && binding.target.vaultId === ref.vaultId && binding.target.prefix === ref.prefix &&
  binding.role === 'primary' && binding.enabled === true && binding.paused === false && binding.scope.mode === 'all' && binding.state === 'active'

function sameAttempt(a: Attempt | null, b: Attempt): boolean {
  return !!a && a.ref === b.ref && a.id === b.id && a.root === b.root
}

async function waitForLandingRound(
  sealedAt: number,
  readBinding: () => Promise<BindingView | undefined>,
  requestRound: () => Promise<boolean>,
): Promise<BindingView | undefined> {
  let expired = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  let nextPoll: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => {
    deadline = setTimeout(() => { expired = true; resolve(undefined) }, ROUND_WAIT_MS)
  })
  const poll = async () => {
    let requests = 0
    while (!expired) {
      const binding = await readBinding()
      if (expired || !binding) return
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
      if (!expired) await new Promise<void>((resolve) => { nextPoll = setTimeout(resolve, ROUND_POLL_MS) })
    }
  }
  try { return await Promise.race([timeout, poll()]) } finally {
    clearTimeout(deadline)
    clearTimeout(nextPoll)
  }
}

async function checkLanding(attempt: Attempt): Promise<void> {
  const before = getProgress()
  if (!sameAttempt(before, attempt) || before?.checking || usePageStore.getState().onlineVault !== attempt.ref) return
  const shell = getBridgeShell(window)
  const local = shell?.local
  if (!shell || !local?.onlineLandingSeal || !local.onlineLandingRelease || !local.vaultFileHashes || !local.switchVault) return
  const ref = attempt.ref
  const current = () => sameAttempt(getProgress(), attempt) && usePageStore.getState().onlineVault === ref
  const readBinding = async () => {
    if (!current()) return
    const data = await vaultSync.get()
    if (!current() || !data.ok || data.value.mode !== 'full') return undefined
    const binding = data.value.bindings.find((b) => b.id === attempt.id && b.root === attempt.root && matches(b, ref))
    if (binding && !ROUND_START_BLOCKERS.has(binding.status?.reason ?? '')) return binding
  }
  setProgress({ ...attempt, checking: true, result: before?.result })
  const unlock = holdInteraction()
  let seal: OnlineLandingSeal | null = null
  let result: CheckResult = { ready: false, unverified: true, mismatches: [], hidden: [] }
  try {
    const first = await readBinding()
    if (!first || first.firstRound || typeof first.generation !== 'number' || !Number.isSafeInteger(first.generation)) return
    await flushAllScopes(true)
    await shell.drain()
    if (!current()) return
    seal = await local.onlineLandingSeal(ref)
    if (!seal || !current()) return
    const sealed = seal
    if (sealed.hidden.length || sealed.uncertain.length) {
      result = { ...result, hidden: sealed.hidden, unverified: sealed.uncertain.length > 0 }
      return
    }
    const after = await waitForLandingRound(sealed.sealedAt, async () => {
      const binding = await readBinding()
      if (binding && binding.generation === first.generation) return binding
    }, async () => current() && (await vaultSync.run(attempt.id)).ok)
    if (!after || !current()) return
    result = await verifyOnlineLanding(after, sealed, async (path) => (await local.vaultFileHashes!(attempt.root, [path]))[0] ?? null)
    if (!result.ready) return
    // Recheck the exact round and binding after hashing, before entering the G4 switch queue.
    const latest = await readBinding()
    if (!latest || latest.generation !== after.generation || latest.lastRound?.startedAt !== after.lastRound?.startedAt ||
      downloadSettled(latest, sealed.sealedAt) !== 'settled') {
      result = { ...result, ready: false, unverified: true }
      return
    }
    const binding = { id: attempt.id, root: attempt.root, generation: first.generation }
    const root = await switchFromOnline((api) => api.switchVault!(attempt.root, { id: sealed.id, ref, binding }), ref)
    if (root === attempt.root) {
      useApp.getState().toast(translate('landing.toastDownloaded', { name: ref.name }))
    } else result = { ...result, ready: false, unverified: true }
  } catch {
    result = { ...result, ready: false, unverified: true }
  } finally {
    try {
      if (seal) await local.onlineLandingRelease(seal.id)
    } finally {
      unlock()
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
