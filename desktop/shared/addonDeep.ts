/** A deep declaration is data. The host generates the entry and runs samples before requesting consent. */
export type DeepExpression =
  | 'originalDays' | number
  | ['round' | 'floor' | 'ceil', DeepExpression]
  | ['add' | 'sub' | 'mul' | 'div' | 'min' | 'max', DeepExpression, DeepExpression]

export interface DeepSelector {
  kind: 'topLevelConstArrow' | 'topLevelFunction'
  name: string
  parameter: string
  bodySha256: string
}

export interface DeepSample { input: number; before: number; after: number }
export interface AddonDeep {
  requires: ['internals', 'internals-raw']
  target: { id: string; version: string; main: string; sha256: string; selector: DeepSelector }
  replace: DeepExpression
  samples: DeepSample[]
}

export enum DeepReason {
  Disabled = 'disabled',
  Declaration = 'invalid-declaration',
  DeclarationChanged = 'declaration-changed',
  SingleBase = 'single-base-required',
  Requires = 'missing-capabilities',
  Selector = 'invalid-selector',
  Expression = 'invalid-expression',
  Samples = 'invalid-samples',
  Unreadable = 'unreadable-package',
  Identity = 'base-id-mismatch',
  Version = 'version-mismatch',
  Entry = 'entry-mismatch',
  EntryHash = 'entry-hash-mismatch',
  Author = 'author-forbids-deep',
  Sealed = 'sealed-base',
  Signed = 'signed-base',
  Unsupported = 'unsupported-package',
  Syntax = 'invalid-source',
  Missing = 'target-missing',
  Ambiguous = 'target-ambiguous',
  Shape = 'target-shape-mismatch',
  BodyHash = 'body-hash-mismatch',
  Scope = 'rewrite-outside-target',
  MutableClosure = 'mutable-closure',
  Unrunnable = 'samples-not-callable',
  Before = 'before-mismatch',
  After = 'after-mismatch',
  Unchanged = 'no-sample-changed',
}

export type DeepFailure = { ok: false; reason: DeepReason; sample?: number }
export type DeepResult<T> = ({ ok: true } & T) | DeepFailure
export const deepFailure = (reason: DeepReason): DeepFailure => ({ ok: false, reason })

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const packageId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v)
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  isObject(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k))
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z_$][\w$]{0,127}$/.test(v) && v !== 'Math'
const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const hasBoth = (v: unknown): boolean => Array.isArray(v) && v.includes('internals') && v.includes('internals-raw')

function validExpression(root: unknown): root is DeepExpression {
  let nodes = 0
  function visit(v: unknown, depth: number): boolean {
    if (++nodes > 64 || depth > 12) return false
    if (numeric(v) || v === 'originalDays') return true
    if (!Array.isArray(v)) return false
    switch (v[0]) {
      case 'round': case 'floor': case 'ceil':
        return v.length === 2 && visit(v[1], depth + 1)
      case 'add': case 'sub': case 'mul': case 'div': case 'min': case 'max':
        return v.length === 3 && visit(v[1], depth + 1) && visit(v[2], depth + 1)
      default: return false
    }
  }
  return visit(root, 0)
}

function sample(v: unknown): v is DeepSample {
  return exact(v, ['input', 'before', 'after']) && numeric(v.input) && numeric(v.before) && numeric(v.after)
}

/** Read raw manifest JSON, before the normal add-on parser can discard a second or malformed base. */
export function parseAddonDeep(m: unknown): DeepResult<{ deep: AddonDeep }> {
  if (!isObject(m) || m.apiVersion !== 2 || !isObject(m.deep)) return deepFailure(DeepReason.Declaration)
  const list = Array.isArray(m.extends) ? m.extends : [m.extends]
  if (list.length !== 1 || !isObject(list[0])) return deepFailure(DeepReason.SingleBase)
  const rule = m.deep
  const { requires, target, replace, samples } = rule
  if (!Array.isArray(requires) || requires.length !== 2 || !hasBoth(requires) || !hasBoth(m.capabilities)) {
    return deepFailure(DeepReason.Requires)
  }
  if (!exact(target, ['id', 'version', 'main', 'sha256', 'selector'])) return deepFailure(DeepReason.Declaration)
  const { id, version, main, sha256, selector: s } = target
  if (!packageId(m.id) || !packageId(id) || list[0].id !== id || m.id === id) {
    return deepFailure(DeepReason.Identity)
  }
  if (typeof version !== 'string' || !version || version.length > 40 || version.trim() !== version || !hash(sha256)) {
    return deepFailure(DeepReason.Declaration)
  }
  if (typeof main !== 'string' || main.length > 120 || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.js$/.test(main)) {
    return deepFailure(DeepReason.Entry)
  }
  if (!exact(s, ['kind', 'name', 'parameter', 'bodySha256']) ||
      (s.kind !== 'topLevelConstArrow' && s.kind !== 'topLevelFunction') ||
      !identifier(s.name) || !identifier(s.parameter) || !hash(s.bodySha256)) return deepFailure(DeepReason.Selector)
  if (!validExpression(replace)) return deepFailure(DeepReason.Expression)
  if (!Array.isArray(samples) || !samples.length || samples.length > 64 || !samples.every(sample)) return deepFailure(DeepReason.Samples)
  if (!exact(rule, ['requires', 'target', 'replace', 'samples'])) return deepFailure(DeepReason.Declaration)
  return { ok: true, deep: {
    requires: ['internals', 'internals-raw'],
    target: { id, version, main, sha256, selector: { kind: s.kind, name: s.name, parameter: s.parameter, bodySha256: s.bodySha256 } },
    replace, samples,
  } }
}

/** Object order has no meaning in a rule. Operator arguments and sample order do. */
export function deepDeclarationJson(rule: unknown): string {
  return JSON.stringify(rule, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

/** Only a fresh host trial of the installed pair supplies this evidence. */
export interface DeepPair {
  baseId: string
  baseVersion: string
  entryHash: string
  addonId: string
  addonVersion: string
  addonDigest: string
  declarationHash: string
  storeInstallation?: string
}
export type DeepCheckEvidence = DeepResult<{ pair: DeepPair; source: 'local' | 'store' | 'unknown'; rows: DeepSample[]; entry?: { original: string; patched: string } }>

export type DeepPage = { id: string; title: string }
export type DeepSurface = { running: string | null; pages: DeepPage[] }
export type DeepWindowPages = DeepSurface & { windowId: number }
export type DeepChange = {
  op: 'enable' | 'disable' | 'original-only' | 'resume'
  recovery?: 'merged' | 'sample-failed'
  baseId: string
  addonId: string
  pair?: DeepPair
  /** null is only valid for switching off an inactive add-on without a restart. */
  pages: DeepWindowPages[] | null
}
export type DeepCommitResult = boolean | 'local'
export type DeepRequest = string | DeepChange | { op: 'failed'; pair: DeepPair } | { op: 'stop-local'; change: DeepChange }
export interface DeepBridge {
  failed(pair: DeepPair): Promise<boolean>
  check(addonId: string, baseId: string): Promise<DeepCheckEvidence>
  pages(baseId: string): Promise<DeepWindowPages[] | null>
  change(change: DeepChange): Promise<boolean>
  listen(handler: (request: DeepRequest) => DeepSurface | boolean | null | Promise<DeepCommitResult>): () => void
}

export const sameDeepPair = (a: DeepPair, b: DeepPair) => a.baseId === b.baseId && a.baseVersion === b.baseVersion && a.entryHash === b.entryHash
  && a.addonId === b.addonId && a.addonVersion === b.addonVersion && a.addonDigest === b.addonDigest && a.declarationHash === b.declarationHash && a.storeInstallation === b.storeInstallation
