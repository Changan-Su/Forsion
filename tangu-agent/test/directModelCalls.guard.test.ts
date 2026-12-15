// Guard: every direct model call in the engine states its thinking level.
//
// `buildProviderPayload` without `thinkingLevel` silently means "thinking off" on both the direct and the hosted
// path: no error, no warning, just a weaker answer (see docs/direct-model-calls.md). So each call site must pass
// the key explicitly, even when the level it wants is off. A conditional spread such as
// `...(level ? { thinkingLevel: level } : {})` counts: the decision is still written at the call site.
//
// Calls whose argument is not an object literal are only allowed inside a function that is itself named
// `buildProviderPayload` (the forwarding layers: runtime seam, multi-brain, plugin models, lazy aliases).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

const SRC = join(__dirname, '../src');
const RULE = 'Every direct model call must pass thinkingLevel to buildProviderPayload explicitly: leaving it out silently '
  + 'turns thinking off (models that cannot turn it off fall back to their lowest level). Choose the level the task needs '
  + "(or 'off'), and list the call in tangu-agent/docs/direct-model-calls.md.";

/** Call sites that still rely on "omitted = off" (file#enclosing function → count). Their callers are user-facing
 *  quick answers or a vision helper where omitting differs from an explicit 'off' for plugin models and the hosted
 *  path, so they are left as they are. This list may only shrink. */
const OMITS_THINKING_LEVEL: Record<string, number> = {
  'services/inlineAi.ts#completeInline': 1,
  'services/gitActions.ts#generateCommitMessage': 1,
  'services/visionService.ts#describeImages': 1,
  'services/historian.ts#summarizeSession': 1,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function nameOf(fn: ts.Node): string {
  const named = fn as ts.Node & { name?: ts.Node };
  if (named.name && (ts.isIdentifier(named.name) || ts.isStringLiteral(named.name))) return named.name.text;
  const p = fn.parent;
  if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && ts.isIdentifier(p.name)) return p.name.text;
  return '<anonymous>';
}
/** Nearest named enclosing function (anonymous callbacks are skipped so `ensure(() => build(...))` names the outer function). */
function enclosing(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) { const n = nameOf(p); if (n !== '<anonymous>') return n; }
  }
  return '<module>';
}
function unwrap(e: ts.Expression): ts.Expression {
  while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  return e;
}
function hasThinkingLevel(obj: ts.ObjectLiteralExpression): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && n.name && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && n.name.text === 'thinkingLevel') { found = true; return; }
    // descend into the object itself and into conditional spreads, not into nested call arguments
    if (n === obj || ts.isSpreadAssignment(n) || ts.isParenthesizedExpression(n) || ts.isConditionalExpression(n) || ts.isBinaryExpression(n) || ts.isObjectLiteralExpression(n)) ts.forEachChild(n, visit);
  };
  for (const prop of obj.properties) visit(prop);
  return found;
}

/** `x.buildProviderPayload`, `x?.buildProviderPayload`, `x['buildProviderPayload']`, bare `buildProviderPayload`. */
function isTarget(e: ts.Expression): boolean {
  e = unwrap(e);
  if (ts.isIdentifier(e)) return e.text === 'buildProviderPayload';
  if (ts.isPropertyAccessExpression(e)) return e.name.text === 'buildProviderPayload';
  if (ts.isElementAccessExpression(e)) return ts.isStringLiteralLike(e.argumentExpression) && e.argumentExpression.text === 'buildProviderPayload';
  return false;
}
/** The function is taken under another name (`const f = llm.buildProviderPayload`, `.bind(...)`, renamed destructuring),
 *  so later calls would not be recognised. */
function isAlias(n: ts.Node): boolean {
  if (ts.isBindingElement(n)) {
    const prop = n.propertyName;
    return !!prop && (ts.isIdentifier(prop) || ts.isStringLiteral(prop)) && prop.text === 'buildProviderPayload' && !(ts.isIdentifier(n.name) && n.name.text === 'buildProviderPayload');
  }
  if (!(ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) || !isTarget(n)) return false;
  let p = n.parent;
  while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p))) p = p.parent;
  if (ts.isVariableDeclaration(p) || ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === n) return true;
  if (ts.isPropertyAccessExpression(p) && ['bind', 'call', 'apply'].includes(p.name.text)) return true;
  return ts.isCallExpression(p) && p.arguments.some((a) => a === n);
}

interface Call { where: string; fn: string; arg: 'literal-with' | 'literal-without' | 'forward' }
function scan(): Call[] {
  const calls: Call[] = [];
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('buildProviderPayload')) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = relative(SRC, file).split(sep).join('/');
    const visit = (n: ts.Node): void => {
      const fn = (): string => enclosing(n);
      const where = (): string => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} in ${fn()}()`;
      if (ts.isCallExpression(n) && isTarget(n.expression)) {
        const arg = n.arguments[0] ? unwrap(n.arguments[0]) : undefined;
        calls.push({
          where: where(),
          fn: `${rel}#${fn()}`,
          arg: arg && ts.isObjectLiteralExpression(arg) ? (hasThinkingLevel(arg) ? 'literal-with' : 'literal-without') : 'forward',
        });
      } else if (isAlias(n)) {
        calls.push({ where: where(), fn: `${rel}#${fn()}`, arg: 'forward' }); // treated like forwarding: only inside buildProviderPayload
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return calls;
}

describe('direct model calls pass thinkingLevel', () => {
  const calls = scan();

  it('finds the engine call sites', () => {
    // main loop, sub-agents, historian, dream, compaction, ...: a moved source tree must not turn this guard green by finding nothing
    expect(calls.filter((c) => c.arg !== 'forward').length).toBeGreaterThanOrEqual(15);
    expect(calls.some((c) => c.fn.startsWith('services/agentLoop.ts#') && c.arg === 'literal-with')).toBe(true);
  });

  it('every object-literal call passes thinkingLevel (no new omissions)', () => {
    const counts: Record<string, number> = {};
    for (const c of calls) if (c.arg === 'literal-without') counts[c.fn] = (counts[c.fn] || 0) + 1;
    const fresh = calls.filter((c) => c.arg === 'literal-without' && (counts[c.fn] ?? 0) > (OMITS_THINKING_LEVEL[c.fn] ?? 0)).map((c) => c.where);
    expect(fresh, RULE).toEqual([]);
    const stale = Object.entries(OMITS_THINKING_LEVEL).filter(([fn, n]) => (counts[fn] ?? 0) < n).map(([fn]) => fn);
    expect(stale, 'These call sites now pass thinkingLevel: lower or remove their entry in OMITS_THINKING_LEVEL (the list may only shrink).').toEqual([]);
  });

  it('non-literal arguments and aliases only appear in forwarding layers', () => {
    const loose = calls.filter((c) => c.arg === 'forward' && !c.fn.endsWith('#buildProviderPayload')).map((c) => c.where);
    expect(loose, `${RULE} Call buildProviderPayload by that name with an object literal, so the thinkingLevel decision is visible at the call site; only a function that is itself named buildProviderPayload may forward its options or hold the function under another name.`).toEqual([]);
  });
});
