const { test } = require('node:test')
const assert = require('node:assert/strict')
const { colorRole, BASE_REL } = require('./color-role.cjs')

const rules = (css, rel = 'desktop/frontend/src/components/x.css') => colorRole(css, rel).map((h) => h.rule)

test('accent-raw: var(--accent) used directly as a color is red', () => {
  assert.deepEqual(rules('.a { background: var(--accent); }'), ['accent-raw'])
  assert.deepEqual(rules('.a { box-shadow: inset 0 2px 0 0 var(--accent, #6c5ce7); }'), ['accent-raw'])
  const [hit] = colorRole('.a { accent-color: var(--accent); }', 'x.css')
  assert.match(hit.hint, /--action-fill/)
  assert.match(hit.hint, /--accent-ink/)
})
test('accent-raw: a fallback of another var(), or inside color-mix, is not accent-raw', () => {
  assert.deepEqual(rules('.a { color: var(--accent-ink, var(--accent)); }'), [])
  assert.deepEqual(rules('.a { background: color-mix(in srgb, var(--accent) 12%, transparent); }'), ['hand-mix'])
  assert.deepEqual(rules('.a { color: var(--accent-ink); border-color: var(--accent-line); }'), [])
})

test('hand-mix: color-mix with accent / accent-ink / signal, and rgba(var(--accent-rgb)) are red', () => {
  assert.deepEqual(rules('.a { background: color-mix(in oklab, var(--accent-ink) 12%, var(--bg-card)); }'), ['hand-mix'])
  assert.deepEqual(rules('.a { background: color-mix(in oklab, 40% var(--accent-ink, red), var(--bg)); }'), ['hand-mix'])
  assert.deepEqual(rules('.a { border-color: color-mix(in srgb, var(--signal) 50%, transparent); }'), ['hand-mix'])
  assert.deepEqual(rules('.a { background: rgba(var(--accent-rgb), 0.12); }'), ['hand-mix'])
  assert.deepEqual(rules('.a { background: rgb(var(--accent-rgb) / 12%); }'), ['hand-mix'])
})
test('hand-mix: hints follow the accent share', () => {
  const hint = (css) => colorRole(css, 'x.css')[0].hint
  assert.match(hint('.a { background: color-mix(in oklab, var(--accent-ink) 12%, var(--bg-card)); }'), /--accent-wash.*--accent-tint/)
  assert.match(hint('.a { background: color-mix(in oklab, var(--bg) 85%, var(--accent)); }'), /15%.*--accent-wash/)
  assert.match(hint('.a { border-color: color-mix(in oklab, var(--accent-ink) 50%, var(--bg)); }'), /--accent-line/)
  assert.match(hint('.a { border-color: color-mix(in oklab, var(--accent-ink), var(--bg)); }'), /50%.*--accent-line/)
  assert.match(hint('.a { border-color: color-mix(in oklab, var(--signal) 60%, var(--bg)); }'), /--signal-line.*--signal-mark/)
  assert.match(hint('.a { background: rgba(var(--accent-rgb), 0.1); }'), /--accent-wash/)
  assert.match(hint('.a { background: color-mix(in oklab, var(--accent-ink) 85%, var(--bg)); }'), /^用具名色阶$/)
})
test('hand-mix: mixing other variables is green; scale token definitions in base.css are exempt', () => {
  assert.deepEqual(rules('.a { border-color: color-mix(in oklab, var(--border) 60%, var(--text)); }'), [])
  assert.deepEqual(rules('.a { background: color-mix(in srgb, currentColor 10%, transparent); }'), [])
  assert.deepEqual(rules('.a { background: color-mix(in oklab, var(--signal-mark) 40%, var(--bg)); }'), [])
  assert.deepEqual(rules('.a { background: color-mix(in oklab, var(--text) 26%, var(--bg)); }'), [])
  const defs = `:root {
    --accent-ink: var(--accent);
    --accent-line: color-mix(in oklab, var(--accent-ink) 50%, var(--bg));
    --signal-line: color-mix(in oklab, var(--signal) 50%, var(--bg));
    --sel-fill: color-mix(in oklab, var(--accent-ink) 7%, var(--bg-card));
    --action-fill-hover: color-mix(in srgb, var(--accent-ink) 88%, var(--text));
    --hover-line: color-mix(in oklab, var(--accent-ink) 26%, var(--bg));
  }`
  assert.deepEqual(rules(defs, BASE_REL), [])
  // only base.css, and only the token family: the same declarations elsewhere are counted
  assert.equal(rules(defs).length, 6)
  assert.deepEqual(rules(':root { --chip-fill: color-mix(in oklab, var(--accent-ink) 7%, var(--bg)); }', BASE_REL), ['hand-mix'])
})

test('hover-chroma: a plain hover painting border / outline / box-shadow from accent or signal is red', () => {
  assert.deepEqual(rules('.a:hover { border-color: var(--accent-ink); }'), ['hover-chroma'])
  assert.deepEqual(rules('.a:hover { outline: 1px solid var(--signal-line); }'), ['hover-chroma'])
  assert.deepEqual(rules('.a, .b:hover { box-shadow: 0 0 0 1px var(--sel-line); }'), ['hover-chroma'])
  assert.match(colorRole('.a:hover { border-color: var(--signal); }', 'x.css')[0].hint, /--hover-line/)
})
test('hover-chroma: a selected / focused context on the same segment, or hover changing background / color, is green', () => {
  for (const ctx of [':focus-visible', '[data-active]', '.active', '.selected', '[aria-selected="true"]', ':checked', '[aria-pressed="true"]', '[aria-current="page"]']) {
    assert.deepEqual(rules(`.a${ctx}:hover { border-color: var(--signal-line); }`), [], ctx)
  }
  assert.deepEqual(rules('.a:hover { background: var(--accent-wash); color: var(--accent-ink); }'), [])
  assert.deepEqual(rules('.a:hover { border-color: var(--hover-line); }'), [])
  // the context must be on the hovered segment itself
  assert.deepEqual(rules('.a.active, .b:hover { border-color: var(--signal-line); }'), ['hover-chroma'])
})

test('skin-hardcode: a [data-skin] selector is red, block background data is not', () => {
  assert.deepEqual(rules(":root[data-skin='teal'] .a { color: red; }"), ['skin-hardcode'])
  assert.match(colorRole("[data-skin=coral] .a { color: red; }", 'x.css')[0].hint, /--signal/)
  assert.deepEqual(rules(".blk[data-bg='orange'] { background: #fde; }"), [])
})

test('sig ignores line numbers and the hit carries the declaration line', () => {
  const a = colorRole('.a { background: var(--accent); }', 'x.css')[0]
  const b = colorRole('\n\n\n.a {\n  background:   var(--accent);\n}', 'x.css')[0]
  assert.equal(a.sig, b.sig)
  assert.equal(a.sig, '.a | accent-raw: background: var(--accent)')
  assert.equal(b.line, 5)
})
