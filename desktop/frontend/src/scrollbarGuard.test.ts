// Guard: no ::-webkit-scrollbar styling.
//
// In Chromium, as soon as any ::-webkit-scrollbar rule matches an element, its scrollbar switches from the system's
// overlay scrollbar (floats over content, takes no width, auto-hides) to a classic custom scrollbar that always
// takes layout width. One global rule regresses every scroller in the app. Rules that only hide a scrollbar
// (display: none) are the exception. See the note in desktop/frontend/src/styles/base.css.
import { describe, expect, it } from 'vitest'
import { codeMentioning, read, walk } from './repoScan.testutil'

const RULE = 'Do not style ::-webkit-scrollbar: any such rule turns overlay scrollbars into classic scrollbars that take layout width. '
  + 'The only allowed body is `display: none` (hiding the scrollbar of one specific element).'
const ROOTS = ['desktop/frontend/src', 'lcl', 'web/src', 'mobile/src']
const SCROLLBAR_RULE = /([^{};]*::-webkit-scrollbar[^{};]*)\{([^{}]*)\}/g
const HIDE_ONLY = /^display\s*:\s*none(?:\s*!important)?$/i

interface Rule { rel: string; selector: string; body: string }
function scrollbarRules(rel: string, css: string): Rule[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  return [...bare.matchAll(SCROLLBAR_RULE)].map((m) => ({ rel, selector: m[1].trim().replace(/\s+/g, ' '), body: m[2].trim().replace(/\s+/g, ' ') }))
}
const hideOnly = (r: Rule): boolean => {
  const decls = r.body.split(';').map((d) => d.trim()).filter(Boolean)
  return decls.length > 0 && decls.every((d) => HIDE_ONLY.test(d))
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

  it('every ::-webkit-scrollbar rule only hides the scrollbar', () => {
    expect(rules.filter((r) => !hideOnly(r)).map((r) => `${r.rel}: ${r.selector} { ${r.body} }`), RULE).toEqual([])
  })
})
