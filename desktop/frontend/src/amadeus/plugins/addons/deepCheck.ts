import { sameDeepPair, DeepReason, deepDeclarationJson, type DeepCheckEvidence, type DeepPair, type DeepSample } from '../../../../../shared/addonDeep'
import { MARKET_ITEM_ID } from '../../../../../shared/products'
import type { AmadeusPlugin } from '../types'
import { baseSealed } from './data'
import { addonDeepEnabled } from './flag'
import { readAddonRecord, setRaw } from './surface'

export const ADDON_DEEP_OK_PREFIX = 'forsion.pluginAddons.deepOk.v1.'
type Decisions = { v: 1; pairs: DeepPair[]; failed?: DeepPair }
export type DeepCheck = {
  confirmed: boolean
  failed?: boolean
  pair?: DeepPair
  rows?: DeepSample[]
  reason?: DeepReason | 'unreviewed' | 'unchecked' | 'unreadable-confirmation'
}

const hash = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const text = (x: unknown) => typeof x === 'string' && !!x.trim()
function validPair(x: unknown): x is DeepPair {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const p = x as DeepPair
  const shape = p.storeInstallation === undefined ? Object.keys(p).length === 7 :
    Object.keys(p).length === 8 && hash(p.storeInstallation) &&
      MARKET_ITEM_ID.test(p.baseId) && MARKET_ITEM_ID.test(p.addonId) && p.addonId !== p.baseId
  return shape && text(p.baseId) && text(p.baseVersion) && hash(p.entryHash)
    && text(p.addonId) && text(p.addonVersion) && typeof p.addonDigest === 'string'
    && /^(ft1|pt1):[a-f0-9]{64}$/.test(p.addonDigest) && hash(p.declarationHash)
}

function decisions(id: string) {
  return readAddonRecord<Decisions>(ADDON_DEEP_OK_PREFIX + id, raw => {
    const d = raw as Decisions
    return d?.v === 1 && Array.isArray(d.pairs) && d.pairs.every(p => validPair(p) && p.addonId === id)
      && (d.failed === undefined || (validPair(d.failed) && d.failed.addonId === id)) ? d : null
  })
}

// Metadata refreshes replace the wrapper but retain the loaded setup. Keep only the current
// trial per add-on and bind successful results to the three independently checked digests.
type Trial = { installed: boolean; entry?: { original: string; patched: string }; rows?: DeepSample[]; setup: AmadeusPlugin['setup']; baseSetup: AmadeusPlugin['setup']; pair?: DeepPair; reason?: DeepCheck['reason']; rule?: string }
const trialKey = (p: DeepPair) => JSON.stringify([p.addonId, p.baseId, p.entryHash, p.addonDigest, p.declarationHash, p.storeInstallation])
const trials = new Map<string, Trial>()
const current = new Map<string, string>()
// A failed save must never turn into permission to retry in this process.
const unsavedFailures = new Map<string, DeepPair>()
export function forgetDeepTrial(a: AmadeusPlugin): void {
  const key = current.get(a.id)
  if (key) trials.delete(key)
  current.delete(a.id)
}
export function installedTrial(a: AmadeusPlugin): boolean {
  const key = current.get(a.id)
  return !!key && trials.get(key)?.installed === true
}
export function resetDeepTrialsForTest(): void { current.clear(); trials.clear(); unsavedFailures.clear() }

export function hasDeepHistory(id: string): boolean {
  const stored = decisions(id)
  return unsavedFailures.has(id) || stored.kind === 'unknown' || (stored.kind === 'ok' && (!!stored.value.failed || stored.value.pairs.length > 0))
}

export async function prepareDeepEvidence(deep: NonNullable<AmadeusPlugin['deep']>, evidence: DeepCheckEvidence, installed = false) {
  const result: Omit<Trial, 'setup' | 'baseSetup'> = { installed }
  if (!evidence.ok) result.reason = evidence.reason
  else if (evidence.source === 'store' ? !installed || !evidence.pair?.storeInstallation :
      evidence.source !== 'local' || evidence.pair?.storeInstallation !== undefined) result.reason = 'unreviewed'
  else if (!validPair(evidence.pair) || !evidence.entry || typeof evidence.entry.original !== 'string' ||
      typeof evidence.entry.patched !== 'string' || !evidence.entry.patched || evidence.entry.original === evidence.entry.patched) {
    result.reason = DeepReason.Unreadable
  } else if (!Array.isArray(evidence.rows) || !deep.samples.length || deep.samples.length !== evidence.rows.length ||
      !deep.samples.every((s, i) => s.input === evidence.rows[i]?.input && s.before === evidence.rows[i].before && s.after === evidence.rows[i].after) ||
      !deep.samples.some(s => s.before !== s.after)) result.reason = DeepReason.Samples
  else {
    const rule = deepDeclarationJson(deep)
    try {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rule))
      const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
      if (digest !== evidence.pair.declarationHash) result.reason = DeepReason.DeclarationChanged
      else Object.assign(result, { rule, pair: { ...evidence.pair }, rows: evidence.rows.map(row => ({ ...row })), entry: { ...evidence.entry } })
    } catch { result.reason = DeepReason.Unreadable }
  }
  return (a: AmadeusPlugin, base: AmadeusPlugin) => {
    forgetDeepTrial(a)
    const key = result.pair ? trialKey(result.pair) : 'failed:' + a.id
    current.set(a.id, key)
    trials.set(key, { ...result, setup: a.setup, baseSetup: base.setup })
  }
}

/** The exact entry returned by the installed-package trial, never a sandbox adaptation or a stored source string. */
export function checkedEntry(a: AmadeusPlugin, base: AmadeusPlugin, original: string | undefined) {
  const check = deepCheck(a, base)
  if (!check.confirmed || !check.pair) return
  const key = trialKey(check.pair)
  const entry = trials.get(key)?.entry
  if (!entry || entry.original !== original || !entry.patched || entry.patched === original) return
  return { key, pair: check.pair, addonId: a.id, code: entry.patched }
}

export function deepCheck(a: AmadeusPlugin, base?: AmadeusPlugin): DeepCheck {
  const stop = (reason: DeepCheck['reason']): DeepCheck => ({ confirmed: false, reason })
  if (!addonDeepEnabled()) return stop(DeepReason.Disabled)
  if (!base || base.manifestUnreadable || a.manifestUnreadable || base.blocked || a.blocked) return stop(DeepReason.Unreadable)
  if (!a.deep || a.deepProblem) return stop(a.deepProblem ?? DeepReason.Declaration)
  if (a.extends?.length !== 1) return stop(DeepReason.SingleBase)
  if (base.extensible === false || base.extensible?.deep === false) return stop(DeepReason.Author)
  if (baseSealed(base)) return stop(DeepReason.Sealed)
  const store = a.installedFrom === 'store' || MARKET_ITEM_ID.test(a.id) || MARKET_ITEM_ID.test(a.dir ?? '')
  const key = current.get(a.id)
  const trial = key && trials.get(key)
  if (store && (!trial || !trial.installed || !trial.pair?.storeInstallation || a.installedFrom !== 'store' ||
      base.installedFrom !== 'store' || a.id !== a.dir || base.id !== base.dir)) return stop('unreviewed')
  const target = a.deep.target
  if (target.id !== (base.packageId ?? base.id) || target.id !== a.extends[0].id) return stop(DeepReason.Identity)
  if (target.version !== base.version) {
    forgetDeepTrial(a)
    return stop(DeepReason.Version)
  }
  if (!trial || (trial.installed && !window.tangu?.addonDeep) || trial.setup !== a.setup || trial.baseSetup !== base.setup) return stop('unchecked')
  const pair = trial.pair
  if (!pair) return stop(trial.reason)
  if (!!pair.storeInstallation !== store) return stop('unreviewed')
  if (pair.baseId !== base.id || pair.addonId !== a.id) return stop(DeepReason.Identity)
  if (pair.baseVersion !== base.version || pair.addonVersion !== a.version) return stop(DeepReason.Version)
  if (pair.entryHash !== target.sha256 || pair.entryHash !== base.entryHash) return stop(DeepReason.EntryHash)
  if (!a.addonDigest || pair.addonDigest !== a.addonDigest) return stop(DeepReason.DeclarationChanged)
  if (trial.rule !== deepDeclarationJson(a.deep)) return stop(DeepReason.DeclarationChanged)
  const stored = decisions(a.id)
  if (stored.kind === 'unknown') return stop('unreadable-confirmation')
  const failure = unsavedFailures.get(a.id) ?? (stored.kind === 'ok' ? stored.value.failed : undefined)
  const failed = !!failure && sameDeepPair(failure, pair)
  return { confirmed: !failed && stored.kind === 'ok' && stored.value.pairs.some(p => sameDeepPair(p, pair)),
    failed, pair: { ...pair }, rows: trial.rows }
}

/** Only the exact pair that failed loses approval. Do not tear down or retry during setup's error handler. */
export function pauseFailedDeep(pair: DeepPair): boolean {
  if (!validPair(pair)) return false
  const prev = decisions(pair.addonId)
  if (prev.kind === 'ok') {
    const pairs = prev.value.pairs.filter(p => !sameDeepPair(p, pair))
    if (pairs.length === prev.value.pairs.length) return true
    if (setRaw(ADDON_DEEP_OK_PREFIX + pair.addonId, JSON.stringify({ ...prev.value, pairs, failed: pair }))) return true
  }
  unsavedFailures.set(pair.addonId, pair)
  return false
}

/** Only the main window writes choices. Revocation also works when the trial can no longer run. */
export function setDeepDecision(a: AmadeusPlugin, base: AmadeusPlugin | undefined, shown: DeepPair, allow: boolean): boolean {
  if (!validPair(shown) || shown.addonId !== a.id) return false
  if (allow) {
    const current = deepCheck(a, base).pair
    if (!current || !sameDeepPair(current, shown)) return false
  }
  const prev = decisions(a.id)
  if (prev.kind === 'unknown') return false
  const d: Decisions = prev.kind === 'ok' ? prev.value : { v: 1, pairs: [] }
  const found = d.pairs.findIndex(p => sameDeepPair(p, shown))
  const failed = d.failed && sameDeepPair(d.failed, shown)
  if (allow === (found >= 0) && !failed && !unsavedFailures.has(a.id)) return true
  if (allow && found < 0) d.pairs.push(shown)
  if (!allow && found >= 0) d.pairs.splice(found, 1)
  if (failed) delete d.failed
  if (!setRaw(ADDON_DEEP_OK_PREFIX + a.id, JSON.stringify(d))) return false
  unsavedFailures.delete(a.id)
  return true
}
