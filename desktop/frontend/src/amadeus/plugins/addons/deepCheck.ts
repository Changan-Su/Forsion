import { DeepReason, deepDeclarationJson, type DeepCheckEvidence, type DeepPair } from '../../../../../shared/addonDeep'
import { MARKET_ITEM_ID } from '../../../../../shared/products'
import type { AmadeusPlugin } from '../types'
import { baseSealed } from './data'
import { addonDeepEnabled } from './flag'
import { readAddonRecord, setRaw } from './surface'

export const ADDON_DEEP_OK_PREFIX = 'forsion.pluginAddons.deepOk.v1.'
type Decisions = { v: 1; pairs: DeepPair[] }
export type DeepCheck = {
  confirmed: boolean
  pair?: DeepPair
  reason?: DeepReason | 'unreviewed' | 'unchecked' | 'unreadable-confirmation'
}

const hash = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const text = (x: unknown) => typeof x === 'string' && !!x.trim()
function validPair(x: unknown): x is DeepPair {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const p = x as DeepPair
  return Object.keys(p).length === 7 && text(p.baseId) && text(p.baseVersion) && hash(p.entryHash)
    && text(p.addonId) && text(p.addonVersion) && typeof p.addonDigest === 'string'
    && /^(ft1|pt1):[a-f0-9]{64}$/.test(p.addonDigest) && hash(p.declarationHash)
}

function decisions(id: string) {
  return readAddonRecord<Decisions>(ADDON_DEEP_OK_PREFIX + id, raw => {
    const d = raw as Decisions
    return d?.v === 1 && Array.isArray(d.pairs) && d.pairs.every(p => validPair(p) && p.addonId === id) ? d : null
  })
}

const same = (a: DeepPair, b: DeepPair) => a.baseId === b.baseId && a.baseVersion === b.baseVersion && a.entryHash === b.entryHash
  && a.addonId === b.addonId && a.addonVersion === b.addonVersion && a.addonDigest === b.addonDigest && a.declarationHash === b.declarationHash

// Metadata refreshes replace the wrapper but retain the loaded setup. Keep only the current
// trial per add-on and bind successful results to the three independently checked digests.
type Trial = { setup: AmadeusPlugin['setup']; baseSetup: AmadeusPlugin['setup']; pair?: DeepPair; reason?: DeepCheck['reason']; rule?: string }
const trialKey = (p: DeepPair) => JSON.stringify([p.addonId, p.baseId, p.entryHash, p.addonDigest, p.declarationHash])
const trials = new Map<string, Trial>()
const current = new Map<string, string>()
export function forgetDeepTrial(a: AmadeusPlugin): void {
  const key = current.get(a.id)
  if (key) trials.delete(key)
  current.delete(a.id)
}
export function resetDeepTrialsForTest(): void { current.clear(); trials.clear() }

export async function acceptDeepTrial(a: AmadeusPlugin, base: AmadeusPlugin, evidence: DeepCheckEvidence): Promise<void> {
  forgetDeepTrial(a)
  const trial: Trial = { setup: a.setup, baseSetup: base.setup, reason: 'unchecked' }
  const key = evidence.ok && validPair(evidence.pair) ? trialKey(evidence.pair) : 'failed:' + a.id
  current.set(a.id, key)
  trials.set(key, trial)
  if (!evidence.ok) { trial.reason = evidence.reason; return }
  if (evidence.source !== 'local') { trial.reason = 'unreviewed'; return }
  const deep = a.deep
  if (!deep || !validPair(evidence.pair)) { trial.reason = DeepReason.Unreadable; return }
  const pair = { ...evidence.pair }
  if (!Array.isArray(evidence.rows) || !deep.samples.length || deep.samples.length !== evidence.rows.length ||
      !deep.samples.every((s, i) => s.input === evidence.rows[i]?.input && s.before === evidence.rows[i].before && s.after === evidence.rows[i].after) ||
      !deep.samples.some(s => s.before !== s.after)) { trial.reason = DeepReason.Samples; return }
  const rule = deepDeclarationJson(deep)
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rule))
    const digest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
    if (digest !== pair.declarationHash) { trial.reason = DeepReason.DeclarationChanged; return }
    trial.rule = rule
    trial.pair = pair
    delete trial.reason
  } catch { trial.reason = DeepReason.Unreadable }
}

export function deepCheck(a: AmadeusPlugin, base?: AmadeusPlugin): DeepCheck {
  const stop = (reason: DeepCheck['reason']): DeepCheck => ({ confirmed: false, reason })
  if (!addonDeepEnabled()) return stop(DeepReason.Disabled)
  if (!base || base.manifestUnreadable || a.manifestUnreadable || base.blocked || a.blocked) return stop(DeepReason.Unreadable)
  if (!a.deep || a.deepProblem) return stop(a.deepProblem ?? DeepReason.Declaration)
  if (a.extends?.length !== 1) return stop(DeepReason.SingleBase)
  if (base.extensible === false || base.extensible?.deep === false) return stop(DeepReason.Author)
  if (baseSealed(base)) return stop(DeepReason.Sealed)
  if (a.installedFrom === 'store' || MARKET_ITEM_ID.test(a.id) || MARKET_ITEM_ID.test(a.dir ?? '')) return stop('unreviewed')
  const target = a.deep.target
  if (target.id !== (base.packageId ?? base.id) || target.id !== a.extends[0].id) return stop(DeepReason.Identity)
  if (target.version !== base.version) {
    forgetDeepTrial(a)
    return stop(DeepReason.Version)
  }
  const key = current.get(a.id)
  const trial = key && trials.get(key)
  if (!trial || trial.setup !== a.setup || trial.baseSetup !== base.setup) return stop('unchecked')
  const pair = trial.pair
  if (!pair) return stop(trial.reason)
  if (pair.baseId !== base.id || pair.addonId !== a.id) return stop(DeepReason.Identity)
  if (pair.baseVersion !== base.version || pair.addonVersion !== a.version) return stop(DeepReason.Version)
  if (pair.entryHash !== target.sha256 || pair.entryHash !== base.entryHash) return stop(DeepReason.EntryHash)
  if (!a.addonDigest || pair.addonDigest !== a.addonDigest) return stop(DeepReason.DeclarationChanged)
  if (trial.rule !== deepDeclarationJson(a.deep)) return stop(DeepReason.DeclarationChanged)
  const stored = decisions(a.id)
  if (stored.kind === 'unknown') return stop('unreadable-confirmation')
  return { confirmed: stored.kind === 'ok' && stored.value.pairs.some(p => same(p, pair)), pair: { ...pair } }
}

/** Only the main window writes choices. Revocation also works when the trial can no longer run. */
export function setDeepDecision(a: AmadeusPlugin, base: AmadeusPlugin | undefined, shown: DeepPair, allow: boolean): boolean {
  if (!validPair(shown) || shown.addonId !== a.id) return false
  if (allow) {
    const current = deepCheck(a, base).pair
    if (!current || !same(current, shown)) return false
  }
  const prev = decisions(a.id)
  if (prev.kind === 'unknown') return false
  const d: Decisions = prev.kind === 'ok' ? prev.value : { v: 1, pairs: [] }
  const found = d.pairs.findIndex(p => same(p, shown))
  if (allow === (found >= 0)) return true
  if (allow) d.pairs.push(shown)
  else d.pairs.splice(found, 1)
  return setRaw(ADDON_DEEP_OK_PREFIX + a.id, JSON.stringify(d))
}
