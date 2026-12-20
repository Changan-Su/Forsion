import { parse, type Expression, type Node, type Program } from 'acorn'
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
  patched: string
  originalFunction: string
  patchedFunction: string
  samples: DeepSample[]
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function parseEntry(text: string): Program {
  return parse(text, { ecmaVersion: 'latest', allowReturnOutsideFunction: true, preserveParens: true })
}

// Direct calls are references. Any other occurrence could shadow, reassign or alias the target.
function occurrences(tree: Program, name: string) {
  let count = 0, shadowedMath = false
  function visit(node: Node, parent?: Node) {
    if (node.type === 'Identifier' && 'name' in node) {
      if (node.name === name && !(parent?.type === 'CallExpression' && 'callee' in parent && parent.callee === node)) count++
      if (node.name === 'Math' && !(parent?.type === 'MemberExpression' && 'object' in parent && parent.object === node)) shadowedMath = true
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) visit(item, node)
      } else if (child?.type) visit(child, node)
    }
  }
  visit(tree)
  return { count, shadowedMath }
}

/** A standalone calculation cannot read a closure, invoke plugin helpers, or touch the host. */
function standalone(n: Expression, parameter: string, depth = 0): boolean {
  if (depth > 96) return false
  const child = (v: Expression) => standalone(v, parameter, depth + 1)
  switch (n.type) {
    case 'Literal': return typeof n.value === 'number' && Number.isFinite(n.value)
    case 'Identifier': return n.name === parameter
    case 'ParenthesizedExpression': return child(n.expression)
    case 'UnaryExpression': return (n.operator === '-' || n.operator === '+') && child(n.argument)
    case 'BinaryExpression': return ['+', '-', '*', '/'].includes(n.operator) && n.left.type !== 'PrivateIdentifier' && child(n.left) && child(n.right)
    case 'CallExpression': {
      const c = n.callee
      if (n.optional || c.type !== 'MemberExpression' || c.optional || c.computed ||
          c.object.type !== 'Identifier' || c.object.name !== 'Math' || c.property.type !== 'Identifier') return false
      const method = c.property.name
      const arity = ['round', 'floor', 'ceil'].includes(method) ? 1 : ['min', 'max'].includes(method) ? 2 : 0
      return !!arity && n.arguments.length === arity && n.arguments.every(a => a.type !== 'SpreadElement' && child(a))
    }
    default: return false
  }
}

interface Site { start: number; end: number; body: string; fn: string }

function locate(source: string, s: DeepSelector): DeepResult<Site> {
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
    if (!standalone(expr, s.parameter)) return deepFailure(DeepReason.Unrunnable)
    return { ok: true, start: expr.start, end: expr.end, body: source.slice(expr.start, expr.end), fn: source.slice(fn.start, fn.end) }
  }
  return deepFailure(DeepReason.Shape)
}

const operators = { add: '+', sub: '-', mul: '*', div: '/' } as const

function emit(expr: DeepExpression, original: string): string {
  if (typeof expr === 'number') return String(expr)
  if (expr === 'originalDays') return '(' + original + ')'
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
    const replacement = emit(replace, site.body)
    const patched = source.slice(0, site.start) + replacement + source.slice(site.end)
    const again = locate(patched, target.selector)
    if (!again.ok || again.body !== replacement || again.start !== site.start ||
        patched.slice(0, again.start) + site.body + patched.slice(again.end) !== source) return deepFailure(DeepReason.Scope)
    return { ok: true, patched, originalFunction: site.fn, patchedFunction: again.fn, samples }
  } catch { return deepFailure(DeepReason.Syntax) }
}
