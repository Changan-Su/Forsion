import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DeepReason, deepFailure, parseAddonDeep, type AddonDeep, type DeepFailure, type DeepResult, type DeepSample } from '../shared/addonDeep'
import { checkDeepEntry, deepTargetProblem, prepareDeepTrial, type DeepBase, type DeepTrialRunner } from '../shared/addonDeepSource'
import { gateDesktopPlugin } from '../shared/amadeus/ipc'
import { builtinPluginIds } from './builtinPlugins'
import { effectivePluginId } from '../shared/products'

export type DeepTrialReport = DeepResult<{ rows: DeepSample[] }>

async function readPlain(root: string, rel: string): Promise<Buffer> {
  const file = join(root, rel)
  if (await realpath(file) !== file || !(await lstat(file)).isFile()) throw new Error('Expected a regular file')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('Unsupported file')
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

async function manifest(root: string) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await readPlain(root, 'manifest.json'))
  const data: unknown = JSON.parse(text)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid manifest')
  return data as Record<string, unknown>
}

async function readTrialPackages(addonDir: string, addonId: string, baseDir: string): Promise<DeepResult<{
  addon: Record<string, unknown>; base: DeepBase; deep: AddonDeep
}>> {
  try {
    const addon = await manifest(await realpath(addonDir))
    if (addon.id !== addonId) return deepFailure(DeepReason.Identity)
    const rule = parseAddonDeep(addon)
    if (!rule.ok) return rule
    const base = await manifest(baseDir)
    const runtimeId = effectivePluginId(basename(baseDir), base.id)
    if (!runtimeId) return deepFailure(DeepReason.Identity)
    const signed = (await readdir(baseDir)).some(name => name.toUpperCase() === 'SIGNATURE')
    const info = { manifest: base, runtimeId, signed }
    const problem = deepTargetProblem(rule.deep.target, info)
    if (problem) return deepFailure(problem)
    const entry = await readPlain(baseDir, rule.deep.target.main)
    return { ok: true, addon, base: { ...info, entry }, deep: rule.deep }
  } catch { return deepFailure(DeepReason.Unreadable) }
}

/** Object key order and whitespace are irrelevant. Array order, including operator arguments, is significant. */
function declarationHash(deep: unknown): string {
  const json = JSON.stringify(deep, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return createHash('sha256').update(json).digest('hex')
}

/** Only the parent reads packages, prepares both entries and compares the returned numbers. */
export async function runDeepTrial(
  addonDir: string, addonId: string, baseDir: string, run: DeepTrialRunner,
): Promise<DeepTrialReport> {
  const pkg = await readTrialPackages(addonDir, addonId, baseDir)
  if (!pkg.ok) return pkg
  const { addon, base, deep } = pkg
  if (builtinPluginIds().has(base.runtimeId) || gateDesktopPlugin(base.manifest, null, { addons: false }).blocked ||
      gateDesktopPlugin(addon, null, { addons: true, selfId: addonId }).blocked) return deepFailure(DeepReason.Unrunnable)
  const plan = await prepareDeepTrial(addon, base)
  if (!plan.ok) return plan
  const hash = declarationHash(addon.deep)
  const { samples } = plan
  const rows = samples.map(s => ({ ...s }))
  let failure: DeepFailure | undefined
  for (const side of ['before', 'after'] as const) {
    const reply = await run({
      side, declarationHash: hash, runtimeId: base.runtimeId, target: deep.target,
      code: side === 'before' ? plan.original : plan.patched,
      probe: side === 'before' ? plan.originalProbe : plan.patchedProbe,
      inputs: samples.map(s => s.input),
      ...(typeof base.manifest.minAppVersion === 'string' && { minAppVersion: base.manifest.minAppVersion }),
      ...(typeof addon.minAppVersion === 'string' && { addonMinAppVersion: addon.minAppVersion }),
    }).catch(() => null)
    if (reply && reply.declarationHash !== hash) return deepFailure(DeepReason.DeclarationChanged)
    if (!reply || reply.side !== side || !Array.isArray(reply.values) || reply.values.length !== samples.length ||
        !samples.every((_, i) => Number.isFinite(reply.values[i]))) {
      failure = deepFailure(DeepReason.Unrunnable)
      break
    }
    for (const [i, sample] of samples.entries()) {
      rows[i][side] = reply.values[i]
      if (rows[i][side] !== sample[side]) failure ??= { ok: false, reason: side === 'before' ? DeepReason.Before : DeepReason.After, sample: i }
    }
  }
  // Check the entry again before the last manifest read. No stale success on replacement or read failure.
  try {
    const current = await manifest(baseDir)
    const checked = await checkDeepEntry(deep.target, {
      runtimeId: base.runtimeId, manifest: current, entry: await readPlain(baseDir, deep.target.main),
      signed: (await readdir(baseDir)).some(name => name.toUpperCase() === 'SIGNATURE'),
    })
    if (!checked.ok) return checked
  } catch { return deepFailure(DeepReason.Unreadable) }
  try {
    const current = await manifest(await realpath(addonDir))
    const parsed = parseAddonDeep(current)
    if (current.id !== addonId || !parsed.ok || declarationHash(current.deep) !== hash) return deepFailure(DeepReason.DeclarationChanged)
  } catch { return deepFailure(DeepReason.DeclarationChanged) }
  if (failure) return failure
  return rows.some(row => row.before !== row.after) ? { ok: true, rows } : deepFailure(DeepReason.Unchanged)
}
