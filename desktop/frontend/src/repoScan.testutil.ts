// Shared helpers for the source-scanning guard tests (reloadGuard, scrollbarGuard, reducedMotionGuard,
// bundledGitEnvGuard). Paths are repo-relative with forward slashes, so failure messages read the same on every OS.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'

/** The Genesis repo root. */
export const GENESIS = join(__dirname, '../../..')
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'outputs', '.vite-cache'])
/** Tests, probes and test helpers may name a forbidden pattern on purpose (to assert it is absent). */
export const isTestSource = (rel: string): boolean => /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) || /\.testutil\.[cm]?[jt]sx?$/.test(rel)

/** Every file under `root` (repo-relative) whose name matches `ext`, skipping dependency and build folders. */
export function walk(root: string, ext: RegExp): string[] {
  const out: string[] = []
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) visit(join(dir, e.name)); continue }
      if (e.isFile() && ext.test(e.name)) out.push(relative(GENESIS, join(dir, e.name)).split(sep).join('/'))
    }
  }
  visit(join(GENESIS, root))
  return out
}

export const read = (rel: string): string => readFileSync(join(GENESIS, rel), 'utf8')

/** Source code with every comment removed (TypeScript parser + printer), so a rule mentioned in a comment is not a hit.
 *  String and template literals are kept as written. */
export function codeWithoutComments(rel: string, text = read(rel)): string {
  const kind = /\.[jt]sx$/.test(rel) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(rel) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, kind)
  return ts.createPrinter({ removeComments: true }).printFile(sf)
}

/** TS/TSX/JS sources (not tests) under the given roots whose raw text contains `needle`, with comments stripped. */
export function codeMentioning(roots: string[], needle: string | RegExp): Array<{ rel: string; code: string }> {
  const hit = (s: string): boolean => (typeof needle === 'string' ? s.includes(needle) : needle.test(s))
  const out: Array<{ rel: string; code: string }> = []
  for (const root of roots) {
    for (const rel of walk(root, /\.(?:[cm]?[jt]sx?)$/)) {
      if (isTestSource(rel) || rel.endsWith('.d.ts')) continue
      const text = read(rel)
      if (!hit(text)) continue
      const code = codeWithoutComments(rel, text)
      if (hit(code)) out.push({ rel, code })
    }
  }
  return out
}
