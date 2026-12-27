import { parse, type Expression, type AnyNode, type Program } from 'acorn'
import { SEALED_BASES } from './addonDataAccess'
import { MARKET_ITEM_ID } from './products'
import { DeepReason, deepFailure, parseAddonDeep, type AddonDeep, type DeepExpression, type DeepResult, type DeepSample, type DeepSelector } from './addonDeep'
import type { InstalledPluginManifest } from './amadeus/pluginSource'

/** Data observed by the host for one external package. Only a successful directory read can establish signed=false. */
export interface DeepBase {
  manifest: InstalledPluginManifest
  runtimeId: string
  signed: boolean | null
  entry: Uint8Array
}

export interface DeepTrialSource {
  original: string
  patched: string
  originalProbe: number
  patchedProbe: number
  samples: DeepSample[]
}

/** A disposable sample process receives one checked entry and never reads either installation. */
export interface DeepTrialRequest {
  declarationHash: string
  side: 'before' | 'after'
  runtimeId: string
  target: AddonDeep['target']
  code: string
  probe: number
  inputs: number[]
  minAppVersion?: string
  addonMinAppVersion?: string
}
export interface DeepTrialReply {
  declarationHash: string
  side: DeepTrialRequest['side']
  values: number[]
}
export type DeepTrialRunner = (request: DeepTrialRequest) => Promise<DeepTrialReply | null>

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function parseEntry(text: string): Program {
  return parse(text, { ecmaVersion: 'latest', allowReturnOutsideFunction: true, preserveParens: true })
}

function walk(node: AnyNode, visit: (node: AnyNode, parent?: AnyNode) => void, parent?: AnyNode) {
  visit(node, parent)
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) walk(item, visit, node)
    } else if (child?.type) walk(child, visit, node)
  }
}

// Direct calls are references. Any other occurrence could shadow, reassign or alias the target.
function occurrences(tree: Program, name: string) {
  let count = 0, shadowedMath = false
  walk(tree, (node, parent) => {
    if (node.type !== 'Identifier') return
    if (node.name === name && !(parent?.type === 'CallExpression' && parent.callee === node)) count++
    if (node.name === 'Math' && !(parent?.type === 'MemberExpression' && parent.object === node)) shadowedMath = true
  })
  return { count, shadowedMath }
}

/** Assignment targets can be nested in patterns. A property write does not rebind its owner. */
function bindingNames(node: AnyNode, visit: (name: string) => void): void {
  switch (node.type) {
    case 'Identifier': visit(node.name); break
    case 'ParenthesizedExpression': bindingNames(node.expression, visit); break
    case 'AssignmentPattern': bindingNames(node.left, visit); break
    case 'RestElement': bindingNames(node.argument, visit); break
    case 'ArrayPattern': for (const item of node.elements) if (item) bindingNames(item, visit); break
    case 'ObjectPattern':
      for (const prop of node.properties) bindingNames(prop.type === 'RestElement' ? prop : prop.value, visit)
      break
  }
}

// Follow only bindings used by the calculation, including those read by a helper.
// A possible write anywhere in the entry counts, even in a callback that samples never exercise.
function closureProblem(tree: Program, expr: Expression, parameter: string): DeepReason | undefined {
  const bindings = new Map<string, AnyNode>()
  for (const node of tree.body) {
    if (node.type === 'FunctionDeclaration') bindings.set(node.id.name, node)
    if (node.type === 'VariableDeclaration') {
      for (const decl of node.declarations) {
        bindingNames(decl.id, name => bindings.set(name, decl.init ?? decl))
      }
    }
  }
  const used = new Set<string>()
  if (!calculation(expr, parameter, (name, call) => {
    const binding = bindings.get(name)
    if (!binding) return false
    used.add(name)
    return !call || binding.type === 'FunctionDeclaration' || binding.type === 'ArrowFunctionExpression' ||
      binding.type === 'FunctionExpression'
  })) return DeepReason.Unrunnable
  for (const name of used) {
    walk(bindings.get(name)!, (node, parent) => {
      if (node.type === 'Identifier' && bindings.has(node.name) &&
          !(parent?.type === 'MemberExpression' && !parent.computed && parent.property === node)) used.add(node.name)
    })
  }
  const declared = new Set<string>()
  let mutable = false
  const write = (node: AnyNode, declaration = false) => {
    bindingNames(node, name => {
      if (!used.has(name)) return
      if (!declaration || declared.has(name)) mutable = true
      if (declaration) declared.add(name)
    })
  }
  walk(tree, node => {
    switch (node.type) {
      case 'VariableDeclarator': write(node.id, true); break
      case 'FunctionDeclaration': if (node.id) write(node.id, true); break
      case 'ForInStatement': case 'ForOfStatement': case 'AssignmentExpression': write(node.left); break
      case 'UpdateExpression': write(node.argument); break
      case 'WithStatement': mutable = true; break
      case 'CallExpression': {
        let callee = node.callee
        while (callee.type === 'ParenthesizedExpression') callee = callee.expression
        if (callee.type === 'Identifier' && callee.name === 'eval') mutable = true
        break
      }
    }
  })
  if (mutable) return DeepReason.MutableClosure
}

function calculation(n: Expression, parameter: string, capture: (name: string, call: boolean) => boolean, depth = 0): boolean {
  if (depth > 96) return false
  const child = (v: Expression) => calculation(v, parameter, capture, depth + 1)
  switch (n.type) {
    case 'Literal': return typeof n.value === 'number' && Number.isFinite(n.value)
    case 'Identifier': return n.name === parameter || capture(n.name, false)
    case 'ParenthesizedExpression': return child(n.expression)
    case 'UnaryExpression': return (n.operator === '-' || n.operator === '+') && child(n.argument)
    case 'BinaryExpression': return ['+', '-', '*', '/'].includes(n.operator) && n.left.type !== 'PrivateIdentifier' && child(n.left) && child(n.right)
    case 'CallExpression': {
      const c = n.callee
      if (n.optional || !n.arguments.every(a => a.type !== 'SpreadElement' && child(a))) return false
      if (c.type === 'Identifier') return c.name !== parameter && capture(c.name, true)
      if (c.type !== 'MemberExpression' || c.optional || c.computed ||
          c.object.type !== 'Identifier' || c.object.name !== 'Math' || c.property.type !== 'Identifier') return false
      const method = c.property.name
      const arity = ['round', 'floor', 'ceil'].includes(method) ? 1 : ['min', 'max'].includes(method) ? 2 : 0
      return !!arity && n.arguments.length === arity
    }
    default: return false
  }
}

interface Site { start: number; end: number; body: string; probe: number }

function locate(source: string, s: DeepSelector, rewritten = false): DeepResult<Site> {
  const tree = parseEntry(source)
  const { count, shadowedMath } = occurrences(tree, s.name)
  if (!count) return deepFailure(DeepReason.Missing)
  if (count !== 1) return deepFailure(DeepReason.Ambiguous)
  if (shadowedMath) return deepFailure(DeepReason.Unrunnable)
  for (const node of tree.body) {
    const decl = node.type === 'VariableDeclaration' && node.kind === 'const' && node.declarations.length === 1
      ? node.declarations[0] : null
    const fn = s.kind === 'topLevelConstArrow' && decl?.id.type === 'Identifier' && decl.id.name === s.name &&
      decl.init?.type === 'ArrowFunctionExpression' ? decl.init
      : s.kind === 'topLevelFunction' && node.type === 'FunctionDeclaration' && node.id.name === s.name ? node : null
    if (!fn) continue
    if (fn.async || fn.generator || fn.params.length !== 1 ||
        fn.params[0].type !== 'Identifier' || fn.params[0].name !== s.parameter) return deepFailure(DeepReason.Shape)
    const block = fn.body
    const expr = block.type !== 'BlockStatement' ? block :
      fn.type === 'FunctionDeclaration' && block.body.length === 1 && block.body[0].type === 'ReturnStatement'
        ? block.body[0].argument : null
    if (!expr) return deepFailure(DeepReason.Shape)
    const header = source.slice(node.start, expr.start)
    if (fn.type === 'ArrowFunctionExpression' ? !/\s=>|=>\s/.test(header) : !/\)\s+\{|\{\s+return/.test(header)) {
      return deepFailure(DeepReason.Unsupported)
    }
    if (fn.end - fn.start > 4096) return deepFailure(DeepReason.Unsupported)
    if (!rewritten) {
      const problem = closureProblem(tree, expr, s.parameter)
      if (problem) return deepFailure(problem)
    }
    // A final top-level return commonly supplies a disposer. Earlier exits must miss the probe.
    const last = tree.body.at(-1)
    const probe = last?.type === 'ReturnStatement' ? last.start : source.length
    return { ok: true, start: expr.start, end: expr.end, body: source.slice(expr.start, expr.end), probe }
  }
  return deepFailure(DeepReason.Shape)
}

const operators = { add: '+', sub: '-', mul: '*', div: '/' } as const

function emit(expr: DeepExpression, original: string): string {
  if (typeof expr === 'number') return String(expr)
  if (expr === 'originalDays') return original
  const a = emit(expr[1], original)
  if (expr.length === 2) return 'Math.' + expr[0] + '(' + a + ')'
  const [op, , right] = expr
  const b = emit(right, original)
  if (op === 'min' || op === 'max') return 'Math.' + op + '(' + a + ', ' + b + ')'
  return '(' + a + ' ' + operators[op] + ' ' + b + ')'
}

export function deepTargetProblem(target: AddonDeep['target'], base: Omit<DeepBase, 'entry'>): DeepReason | undefined {
  const { manifest: m, runtimeId, signed } = base
  if (m.extends != null || !runtimeId) return DeepReason.Unsupported
  if (m.id !== target.id) return DeepReason.Identity
  if (SEALED_BASES.has(target.id) || SEALED_BASES.has(runtimeId)) return DeepReason.Sealed
  if (runtimeId !== target.id && !MARKET_ITEM_ID.test(runtimeId)) return DeepReason.Identity
  if (m.extensible === false || (typeof m.extensible === 'object' && m.extensible && 'deep' in m.extensible && m.extensible.deep === false)) {
    return DeepReason.Author
  }
  const policy = m.extensible
  if (policy !== undefined && (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
      ('deep' in policy && typeof policy.deep !== 'boolean'))) return DeepReason.Unreadable
  if (signed !== false) return signed ? DeepReason.Signed : DeepReason.Unreadable
  if (m.version !== target.version) return DeepReason.Version
  if ((m.main === undefined ? 'main.js' : m.main) !== target.main) return DeepReason.Entry
}

/** Verify the same byte snapshot that will be parsed, including any BOM and trailing whitespace. */
export async function checkDeepEntry(target: AddonDeep['target'], base: DeepBase): Promise<DeepResult<{ source: string }>> {
  const problem = deepTargetProblem(target, base)
  if (problem) return deepFailure(problem)
  try {
    const bytes = new Uint8Array(base.entry)
    if (await sha256(bytes) !== target.sha256) return deepFailure(DeepReason.EntryHash)
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return { ok: true, source }
  } catch { return deepFailure(DeepReason.Unreadable) }
}

/** Check the exact bytes and return a single in-memory edit. This result is never an activation decision. */
export async function prepareDeepTrial(addon: unknown, base: DeepBase): Promise<DeepResult<DeepTrialSource>> {
  const parsed = parseAddonDeep(addon)
  if (!parsed.ok) return parsed
  const { target, replace, samples } = structuredClone(parsed.deep)
  const checked = await checkDeepEntry(target, base)
  if (!checked.ok) return checked
  const { source } = checked
  if (/(?:^|[/.-])(?:min|bundle)\.js$/i.test(target.main) || /__webpack_require__|__commonJS\b|sourceMappingURL=/.test(source) ||
      source.split(/[\r\n]/).some(line => line.length > 1024)) {
    return deepFailure(DeepReason.Unsupported)
  }
  try {
    const site = locate(source, target.selector)
    if (!site.ok) return site
    if (await sha256(new TextEncoder().encode(site.body)) !== target.selector.bodySha256) return deepFailure(DeepReason.BodyHash)
    // Evaluate the original once in its own lexical scope, even when the rule uses its value twice.
    const value = target.selector.name === 'originalDays' ? '_originalDays' : 'originalDays'
    const replacement = `((${value}) => typeof ${value} === "number" ? ${emit(replace, value)} : 0/0)(${site.body})`
    const patched = source.slice(0, site.start) + replacement + source.slice(site.end)
    const again = locate(patched, target.selector, true)
    if (!again.ok || again.body !== replacement || again.start !== site.start ||
        patched.slice(0, again.start) + site.body + patched.slice(again.end) !== source) return deepFailure(DeepReason.Scope)
    return { ok: true, original: source, patched, originalProbe: site.probe, patchedProbe: again.probe, samples }
  } catch { return deepFailure(DeepReason.Syntax) }
}
