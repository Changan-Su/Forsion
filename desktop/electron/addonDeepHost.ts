import { realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deepFailure, DeepReason, type DeepChange, type DeepCheckEvidence } from '../shared/addonDeep'
import type { ExternalPluginSource } from '../shared/amadeus/ipc'
import { MARKET_INSTALL_DIR } from '../shared/pluginAliases'
import { readPluginInstallRecord } from './pluginInstallRecord'
import type { PluginSandbox } from './pluginSandbox'

/** Resolve both runtime IDs against a fresh desktop inventory. No renderer-supplied paths or provenance. */
export async function installedDeepEvidence(
  home: string, inventory: () => Promise<ExternalPluginSource[]>, sandbox: Pick<PluginSandbox, 'checkInstalledDeep'>,
  addonId: string, baseId: string,
): Promise<DeepCheckEvidence> {
  const unknown = deepFailure(DeepReason.Unreadable)
  try {
    const plugins = await inventory()
    const a = plugins.find(p => p.id === addonId)
    const b = plugins.find(p => p.id === baseId)
    if (!a?.deep || !b || plugins.some(p => p.inventoryIncomplete) || a.deepProblem || !a.addonDigest ||
        [a, b].some(p => p.blocked || p.preinstalled || p.agent || p.manifestUnreadable) ||
        b.extends?.length || !b.entryHash || a.deep.target.id !== (b.packageId ?? b.id)) return unknown
    if (a.installedFrom === 'store' || MARKET_INSTALL_DIR.test(a.id) || MARKET_INSTALL_DIR.test(a.dir ?? '')) return unknown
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
    if (!a.dev) {
      const record = await readPluginInstallRecord(home, a.dir!)
      if (record.state === 'unknown' || (record.state === 'ok' &&
          (record.record.source !== 'manual' || record.record.id !== a.id))) return unknown
    }
    const evidence = await sandbox.checkInstalledDeep({ id: a.id, dir, source: a.dev ? 'dev' : 'local' }, baseDir)
    if (evidence.ok && (evidence.pair.addonDigest !== a.addonDigest || evidence.pair.baseId !== b.id ||
        evidence.pair.entryHash !== b.entryHash || evidence.entry?.original !== b.code)) return unknown
    return evidence
  } catch { return unknown }
}

export type DeepWindow = { id: number; ask(request: string | DeepChange): Promise<unknown> }

/** A missing window reply is not an empty page list. Recount immediately before handing the change to the main renderer. */
export async function deepPages(windows: DeepWindow[], id: string): Promise<string[] | null> {
  if (!windows.length) return null
  const replies = await Promise.all(windows.map(w => w.ask(id).catch(() => null)))
  if (!replies.every((r): r is string[] => Array.isArray(r) && r.every(t => typeof t === 'string' && !!t.trim()))) return null
  return replies.flat().sort()
}

export async function applyDeepChange(windows: () => DeepWindow[], main: DeepWindow, change: DeepChange): Promise<boolean> {
  if (!change || !['enable', 'disable', 'original-only', 'resume'].includes(change.op) ||
      typeof change.baseId !== 'string' || typeof change.addonId !== 'string' || !Array.isArray(change.pages)) return false
  const before = windows()
  const pages = await deepPages(before, change.baseId)
  if (!pages || JSON.stringify(pages) !== JSON.stringify(change.pages) ||
      before.map(w => w.id).join() !== windows().map(w => w.id).join()) return false
  return await main.ask(change) === true
}
