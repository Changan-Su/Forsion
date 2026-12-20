import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { DeepReason, deepFailure, parseAddonDeep, type AddonDeep, type DeepResult, type DeepSample } from '../shared/addonDeep'
import { checkDeepEntry, deepTargetProblem, prepareDeepTrial, type DeepBase } from '../shared/addonDeepSource'
import { effectivePluginId } from '../shared/products'

export type DeepTrialReport = DeepResult<{ rows: DeepSample[] }>

// Never run setup or a test export supplied by the add-on. Both functions have passed the standalone AST check.
// The two contexts receive only numbers and each returns a string. Neither holds a reference to host objects.
function evaluate(fn: string, inputs: number[]): (number | null)[] {
  const script = '"use strict"; const calculate = (' + fn + '); JSON.stringify(' +
    JSON.stringify(inputs) + '.map(input => calculate(input)))'
  return JSON.parse(runInNewContext(script, Object.create(null), {
    timeout: 500, contextCodeGeneration: { strings: false, wasm: false },
  }))
}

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

/** Recheck the installation before asking a running sandbox to use its earlier copy. */
export async function checkTrialOriginal(addonDir: string, addonId: string, baseDir: string): Promise<DeepResult<{ deep: AddonDeep }>> {
  const pkg = await readTrialPackages(addonDir, addonId, baseDir)
  if (!pkg.ok) return pkg
  const checked = await checkDeepEntry(pkg.deep.target, pkg.base)
  return checked.ok ? { ok: true, deep: pkg.deep } : checked
}

/** The child selects the copied directory. The renderer may veto a stale binding, never supply a path or code. */
export async function runDeepTrial(
  addonDir: string, addonId: string, baseDir: string, binding: unknown,
): Promise<DeepTrialReport> {
  const pkg = await readTrialPackages(addonDir, addonId, baseDir)
  if (!pkg.ok) return pkg
  const plan = await prepareDeepTrial(pkg.addon, pkg.base)
  if (!plan.ok) return plan
  if (!binding || typeof binding !== 'object' || !('runtimeId' in binding) || binding.runtimeId !== pkg.base.runtimeId ||
      !('version' in binding) || binding.version !== pkg.base.manifest.version) return deepFailure(DeepReason.Unrunnable)
  const inputs = plan.samples.map(s => s.input)
  let before, after
  try {
    before = evaluate(plan.originalFunction, inputs)
    after = evaluate(plan.patchedFunction, inputs)
  } catch { return deepFailure(DeepReason.Unrunnable) }
  const rows: DeepSample[] = []
  for (const [i, sample] of plan.samples.entries()) {
    const a = before[i], b = after[i]
    if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)) return deepFailure(DeepReason.Unrunnable)
    if (a !== sample.before) return { ok: false, reason: DeepReason.Before, sample: i }
    if (b !== sample.after) return { ok: false, reason: DeepReason.After, sample: i }
    rows.push({ input: sample.input, before: a, after: b })
  }
  return rows.some(row => row.before !== row.after) ? { ok: true, rows } : deepFailure(DeepReason.Unchanged)
}
