// Guard: no ::-webkit-scrollbar styling.
//
// In Chromium, as soon as any ::-webkit-scrollbar rule matches an element, its scrollbar switches from the system's
// overlay scrollbar (floats over content, takes no width, auto-hides) to a classic custom scrollbar that always
// takes layout width. One global rule regresses every scroller in the app. Rules that only hide a scrollbar
// (display: none) are the exception. See the note in desktop/frontend/src/styles/base.css.
import { describe, expect, it } from 'vitest'
import { codeMentioning, read, walk } from './repoScan.testutil'

const RULE = 'Do not style ::-webkit-scrollbar: any such rule turns overlay scrollbars into classic scrollbars that take layout width. '
  + 'The only allowed rule hides the scrollbar of one specific element: a class / id / attribute selector right before the '
  + 'pseudo-element and a body of just `display: none`.'
const ROOTS = ['desktop/frontend/src', 'lcl', 'web/src', 'mobile/src']
const HIDE_ONLY = /^display\s*:\s*none(?:\s*!\s*important)?$/i

interface Rule { rel: string; selector: string; body: string }
/** Every rule whose prelude mentions ::-webkit-scrollbar, with its whole block (nested blocks included). */
function scrollbarRules(rel: string, css: string): Rule[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
  const rules: Rule[] = []
  const seen = new Set<number>()
  for (const m of bare.matchAll(/::-webkit-scrollbar/g)) {
    const at = m.index ?? 0
    const start = Math.max(bare.lastIndexOf('{', at), bare.lastIndexOf('}', at), bare.lastIndexOf(';', at)) + 1
    const open = bare.indexOf('{', at)
    if (open < 0 || seen.has(start)) continue
    seen.add(start)
    let depth = 1, end = open + 1
    for (; end < bare.length && depth; end++) { if (bare[end] === '{') depth++; else if (bare[end] === '}') depth-- }
    rules.push({ rel, selector: bare.slice(start, open).trim().replace(/\s+/g, ' '), body: bare.slice(open + 1, end - 1).trim().replace(/\s+/g, ' ') })
  }
  return rules
}
/** Split a selector list on top-level commas (not the ones inside `:is(...)`). */
const splitList = (sel: string): string[] => {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const c of sel) {
    if (c === '(') depth++
    else if (c === ')') depth--
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue }
    cur += c
  }
  return [...out, cur]
}
/** Each scrollbar selector in the list scopes the pseudo-element to a class, id or attribute (not `*`, a tag or nothing). */
const scoped = (selector: string): boolean => splitList(selector).filter((s) => s.includes('::-webkit-scrollbar')).every((s) => {
  const head = s.trim().split('::-webkit-scrollbar')[0]
  const last = head.split(/[\s>+~]+/).filter(Boolean).pop() ?? ''
  return /[.#[]/.test(last.replace(/:(?:is|where|not|has)\([^)]*\)/g, ''))
})
const hideOnly = (r: Rule): boolean => {
  if (r.body.includes('{')) return false
  const decls = r.body.split(';').map((d) => d.trim()).filter(Boolean)
  return decls.length > 0 && decls.every((d) => HIDE_ONLY.test(d)) && scoped(r.selector)
}

describe('no ::-webkit-scrollbar styling', () => {
  const rules = [
    ...ROOTS.flatMap((root) => walk(root, /\.css$/)).flatMap((rel) => scrollbarRules(rel, read(rel))),
    // CSS written from TS/TSX (style tags, injected sheets): comments already stripped
    ...codeMentioning(ROOTS, '-webkit-scrollbar').flatMap((f) => scrollbarRules(f.rel, f.code)),
  ]

  it('finds the existing hide-only rules (the scan reaches the stylesheets)', () => {
    expect(rules.filter(hideOnly).length).toBeGreaterThanOrEqual(3)
  })

  it('the scanner itself: scope check and nested blocks', () => {
    const cases: Array<[string, boolean]> = [
      ['.mb-spacebar::-webkit-scrollbar { display: none }', true],
      [':is(.a, [data-b]) .list::-webkit-scrollbar { display: none ! important; }', true],
      ['::-webkit-scrollbar { display: none }', false],
      ['*::-webkit-scrollbar { display: none }', false],
      ['body ::-webkit-scrollbar { display: none }', false],
      [':not(.x)::-webkit-scrollbar { display: none }', false],
      ['.a::-webkit-scrollbar, ::-webkit-scrollbar { display: none }', false],
      ['.a::-webkit-scrollbar { width: 6px }', false],
      ['.a::-webkit-scrollbar { display: none; @media (min-width: 1px) { width: 8px } }', false],
    ]
    for (const [css, ok] of cases) expect([css, scrollbarRules('x.css', css).every(hideOnly)]).toEqual([css, ok])
  })

  it('every ::-webkit-scrollbar rule only hides the scrollbar', () => {
    expect(rules.filter((r) => !hideOnly(r)).map((r) => `${r.rel}: ${r.selector} { ${r.body} }`), RULE).toEqual([])
  })
})
