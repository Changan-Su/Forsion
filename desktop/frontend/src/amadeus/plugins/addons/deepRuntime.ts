import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import { DeepReason, deepFailure, sameDeepPair, type DeepChange } from '../../../../../shared/addonDeep'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { AmadeusPlugin } from '../types'
import { readDisabledPreference } from '../pluginDisabled'
import { addonDeepEnabled } from './flag'
import { checkedEntry, deepCheck, forgetDeepTrial, installedTrial, prepareDeepEvidence } from './deepCheck'
import {
  addonHold, addonStatus, addonsOf, baseOfAddon, confirmAddonDeep, deepPreferences, releaseDeepHold,
  saveDeepSwitch, setOriginalOnly, waiveAddonMerged, waiveAddonSampleFailure,
} from './control'

type Plugin = AmadeusPlugin
export type DeepLoad = NonNullable<ReturnType<typeof checkedEntry>>

export function dropDeepEvidence(plugins: Plugin[]) {
  let dropped = false
  for (const a of plugins) if (a.deep) { forgetDeepTrial(a); dropped = true }
  return dropped
}

/** Do all asynchronous work before replacing a single running setup. Bind only to the exact sources being installed. */
export async function prepareDeepLoads(sources: ExternalPluginSource[], only?: string) {
  if (!addonDeepEnabled() || window.tangu?.sandbox) return
  if (!window.tangu?.addonDeep) return (plugins: Plugin[]) => dropDeepEvidence(plugins.filter(installedTrial))
  const index = pluginDependencyIndex(sources)
  const bind: ((plugins: Plugin[]) => void)[] = []
  for (const source of sources) {
    if (!source.deep) continue
    const base = index.get(source.deep.target.id)
    if (only && only !== source.id && only !== base?.id) continue
    const api = window.tangu?.addonDeep
    const check = async () => {
      if (!base || !api || source.installedFrom === 'store' || source.blocked || base.blocked ||
          source.deepProblem || !source.addonDigest || !base.entryHash || base.preinstalled || base.agent ||
          'packagedSetup' in base || sources.some(s => s.inventoryIncomplete)) return deepFailure(DeepReason.Unreadable)
      const result = await api.check(source.id, base.id)
      return result.ok && result.entry?.original !== base.code ? deepFailure(DeepReason.EntryHash) : result
    }
    let apply: Awaited<ReturnType<typeof prepareDeepEvidence>> | undefined
    try { apply = await prepareDeepEvidence(source.deep, await check(), true) } catch { /* revoke stale evidence below */ }
    bind.push(plugins => {
      const a = plugins.find(p => p.id === source.id)
      if (!a) return
      const b = baseOfAddon(a, plugins)
      if (apply && b && b.id === base?.id) apply(a, b)
      else forgetDeepTrial(a)
    })
  }
  return (plugins: Plugin[]) => bind.forEach(fn => fn(plugins))
}

/** No ordering tie-breaker. An ambiguous choice leaves every affected add-on stopped. */
export function planDeepLoads(plugins: Plugin[], want: Set<string>, code: Map<string, string>) {
  const loads = new Map<string, DeepLoad>()
  if (typeof window !== 'undefined' && window.tangu?.sandbox?.self?.samples) return loads
  if (!addonDeepEnabled()) {
    for (const a of plugins) if (a.deep) want.delete(a.id)
    return loads
  }
  const blocked = new Set<string>()
  for (const a of plugins) {
    if (!a.deep || !want.has(a.id)) continue
    want.delete(a.id)
    try {
      const b = baseOfAddon(a, plugins)
      if (!b || !want.has(b.id) || blocked.has(b.id) || b.builtin || b.preinstalled || b.agent) continue
      const prefs = deepPreferences(a.id, b.id)
      const off = readDisabledPreference()
      if (!prefs || prefs.only || prefs.held || !off || off.includes(a.id) || off.includes(b.id)) continue
      const entry = checkedEntry(a, b, code.get(b.id))
      if (!entry) continue
      const prev = loads.get(b.id)
      if (prev) {
        want.delete(prev.addonId)
        loads.delete(b.id)
        blocked.add(b.id)
      } else {
        loads.set(b.id, entry)
        want.add(a.id)
      }
    } catch { /* original only */ }
  }
  return loads
}

export function commitDeepChange(change: DeepChange, state: {
  plugins: Plugin[]; activeIds: string[]; disabledIds: string[]
  enable(id: string, save: () => boolean): boolean; disable(id: string, save: () => boolean): boolean
}, retry: (id: string) => void, refresh: () => void): boolean {
  const a = state.plugins.find(p => p.id === change.addonId)
  const b = a && baseOfAddon(a, state.plugins)
  if (!a?.deep || !b || b.id !== change.baseId) return false
  const prefs = deepPreferences(a.id, b.id)
  const off = readDisabledPreference()
  if (!prefs || !off || [a.id, b.id].some(id => off.includes(id) !== state.disabledIds.includes(id))) return false
  const current = deepCheck(a, b)
  const shown = change.pair
  if (shown ? !current.pair || !sameDeepPair(current.pair, shown) : !!current.pair) return false
  if (change.op === 'disable') {
    return !off.includes(a.id) && state.disable(a.id, () =>
      !shown || (!current.confirmed && !current.failed) || saveDeepSwitch(a, shown, false))
  }
  if (!shown || off.includes(b.id) || (!state.activeIds.includes(b.id) && !current.failed)) return false
  if (change.op === 'original-only' || change.op === 'resume') {
    if (prefs.only !== (change.op === 'resume') || !current.confirmed || off.includes(a.id)) return false
    return setOriginalOnly(b.id, !prefs.only, shown)
  }
  if (change.op !== 'enable' || prefs.only || !current.pair ||
      addonsOf(b.id, state.plugins).some(other => other !== a && other.deep && !off.includes(other.id) && deepCheck(other, b).confirmed)) return false
  if (change.recovery) {
    if (!current.confirmed || off.includes(a.id) || addonStatus(a).holdReason !== change.recovery) return false
    return change.recovery === 'merged' ? waiveAddonMerged(a) : change.recovery === 'sample-failed' && waiveAddonSampleFailure(a)
  }
  const paused = prefs.held || !!addonHold(a)
  if (off.includes(a.id)) return state.enable(a.id, () => {
    if (!current.confirmed && !saveDeepSwitch(a, shown, true)) return false
    return !paused || releaseDeepHold(a, shown)
  })
  if (paused && !releaseDeepHold(a, shown)) return false
  if (!current.confirmed) return confirmAddonDeep(a, shown, () => {
    if (current.failed) { retry(b.id); retry(a.id) }
  })
  if (paused) refresh()
  return true
}
