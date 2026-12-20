import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deepFailure, DeepReason, type DeepChange, type DeepCheckEvidence, type DeepRequest, type DeepSurface, type DeepWindowPages } from '../shared/addonDeep'
import type { ExternalPluginSource } from '../shared/amadeus/ipc'
import { MARKET_INSTALL_DIR, pluginDependencyIndex } from '../shared/pluginAliases'
import { matchesDeep, reviewStillCurrent, type DeepLookup, type StoreDeepReceipt } from './marketDeepApproval'
import { readPluginInstallRecord } from './pluginInstallRecord'
import type { PluginSandbox } from './pluginSandbox'

/** Resolve both runtime IDs against a fresh desktop inventory. No renderer-supplied paths or provenance. */
export async function installedDeepEvidence(
  home: string, inventory: () => Promise<ExternalPluginSource[]>, sandbox: Pick<PluginSandbox, 'checkInstalledDeep'>,
  addonId: string, baseId: string, lookup?: DeepLookup,
): Promise<DeepCheckEvidence> {
  const unknown = deepFailure(DeepReason.Unreadable)
  try {
    const plugins = await inventory()
    const a = plugins.find(p => p.id === addonId)
    const b = plugins.find(p => p.id === baseId)
    if (!a?.deep || !b || plugins.some(p => p.inventoryIncomplete) || a.deepProblem || !a.addonDigest ||
        [a, b].some(p => p.blocked || p.preinstalled || p.agent || p.manifestUnreadable) ||
        b.extends?.length || !b.entryHash || a.deep.target.id !== (b.packageId ?? b.id)) return unknown
    const store = a.installedFrom === 'store' || MARKET_INSTALL_DIR.test(a.id) || MARKET_INSTALL_DIR.test(a.dir ?? '')
    const receipt = async () => {
      if (a.dev || b.dev || a.dir !== a.id || b.dir !== b.id || a.installedFrom !== 'store' || b.installedFrom !== 'store' ||
          pluginDependencyIndex(plugins).get(a.deep!.target.id) !== b) return
      const [addon, parent] = await Promise.all([readPluginInstallRecord(home, a.id), readPluginInstallRecord(home, b.id)])
      if (addon.state !== 'ok' || parent.state !== 'ok' || parent.record.source !== 'store' || parent.record.inferred ||
          parent.record.id !== a.deep!.target.id || addon.record.id !== (a.packageId ?? a.id)) return
      const r = addon.record.deep
      // Legacy parents have an installation timestamp only. A replacement always generates a new instance.
      const parentInstance = parent.record.instance ?? parent.record.at
      if (!parentInstance || !addon.record.instance) return
      if (r && b.id === 'market-' + r.approval.parentId && matchesDeep(r.approval, a.deep!, a.version) &&
          r.approval.packageDigest === a.addonDigest && b.version === r.approval.targetVersion &&
          b.entryHash === r.approval.entrySha256) {
        const installation = createHash('sha256').update(JSON.stringify([parentInstance, addon.record.instance])).digest('hex')
        return { ...r, installation }
      }
    }
    let review: (StoreDeepReceipt & { installation: string }) | undefined
    if (store) {
      review = await receipt()
      if (!review || !lookup || !await reviewStillCurrent(review, lookup)) return unknown
    }
    const root = await realpath(join(home, 'plugins'))
    const directory = async (p: ExternalPluginSource) => {
      if (p.dev && p.devRoot) return realpath(p.devRoot)
      if (!p.dir || p.dev || basename(p.dir) !== p.dir || p.dir.startsWith('.')) return
      const dir = join(root, p.dir)
      return await realpath(dir) === dir ? dir : undefined
    }
    const dir = await directory(a)
    const baseDir = await directory(b)
    if (!dir || !baseDir || dir === baseDir) return unknown
    if (!a.dev && !store) {
      const record = await readPluginInstallRecord(home, a.dir!)
      if (record.state === 'unknown' || (record.state === 'ok' &&
          (record.record.source !== 'manual' || record.record.id !== a.id))) return unknown
    }
    const evidence = await sandbox.checkInstalledDeep(review
      ? { id: a.id, dir, source: 'store', packageId: review.packageId }
      : { id: a.id, dir, source: a.dev ? 'dev' : 'local' }, baseDir)
    if (evidence.ok && (evidence.pair.addonDigest !== a.addonDigest || evidence.pair.baseId !== b.id ||
        evidence.pair.entryHash !== b.entryHash || evidence.entry?.original !== b.code)) return unknown
    if (review && evidence.ok) {
      if (evidence.source !== 'store' || evidence.pair.addonId !== a.id || evidence.pair.addonVersion !== a.version ||
          evidence.pair.baseVersion !== b.version || evidence.pair.declarationHash !== review.approval.deepSha256 ||
          JSON.stringify(await receipt()) !== JSON.stringify(review)) return unknown
      return { ...evidence, pair: { ...evidence.pair, storeInstallation: review.installation } }
    }
    return evidence
  } catch { return unknown }
}

export type DeepWindow = { id: number; ask(request: DeepRequest): Promise<unknown> }

export function deepHostWindows<T extends { id: number; isDestroyed(): boolean }>(hosts: {
  main: T | null; detached: Iterable<T>; mini: Iterable<T>; autoMini: T | null; floating: Iterable<T>; pip: T | null
}): T[] {
  const all = [hosts.main, ...hosts.detached, ...hosts.mini, hosts.autoMini, ...hosts.floating, hosts.pip]
  return [...new Set(all.filter((w): w is T => !!w && !w.isDestroyed()))].sort((a, b) => a.id - b.id)
}

function surface(x: unknown): x is DeepSurface {
  const s = x as DeepSurface
  return !!s && (s.running === null || typeof s.running === 'string') && Array.isArray(s.pages) &&
    s.pages.every(p => typeof p?.id === 'string' && p.id && typeof p.title === 'string' && p.title.trim())
}

/** Keep window and instance identities even when the visible page titles happen to be identical. */
export async function deepPages(windows: DeepWindow[], id: string): Promise<DeepWindowPages[] | null> {
  if (!windows.length) return null
  const replies = await Promise.all(windows.map(w => w.ask(id).catch(() => null)))
  if (!replies.every(surface)) return null
  return replies.map((reply, i) => ({ windowId: windows[i].id, running: reply.running, pages: reply.pages }))
}

export async function applyDeepChange(windows: () => DeepWindow[], main: DeepWindow, change: DeepChange, caller = main): Promise<boolean> {
  if (!change || !['enable', 'disable', 'original-only', 'resume'].includes(change.op) ||
      typeof change.baseId !== 'string' || typeof change.addonId !== 'string') return false
  const before = windows()
  const pages = await deepPages(before, change.baseId)
  if (!pages || !before.some(w => w.id === main.id) || before.map(w => w.id).join() !== windows().map(w => w.id).join()) return false
  if (change.pages === null) {
    if (change.op !== 'disable' || pages.some(w => w.running === change.addonId)) return false
  } else if (JSON.stringify(pages) !== JSON.stringify(change.pages)) return false
  const result = await main.ask(change)
  if (result !== 'local') return result === true
  // A local stop generates no storage event. Mirror it only in the settings window that requested it.
  if (change.op !== 'disable' && change.op !== 'original-only') return false
  if (caller.id === main.id) return true
  return before.some(w => w.id === caller.id) && await caller.ask({ op: 'stop-local', change }) === 'local'
}
