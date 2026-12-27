const { test } = require('node:test')
const assert = require('node:assert/strict')
const { colorRole, BASE_REL, ledgerDiff, entryProblems, updateLedger } = require('./color-role.cjs')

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
  // hand-mix carries the property name
  assert.equal(colorRole('.a { background: color-mix(in srgb, var(--accent) 12%, transparent); }', 'x.css')[0].sig,
    '.a | hand-mix: background: color-mix(in srgb, var(--accent) 12%, transparent)')
  assert.equal(b.line, 5)
})

test('hover-chroma: :not() is stripped before judging, :is() / :where() are expanded per branch', () => {
  const red = (sel) => assert.deepEqual(rules(`${sel} { border-color: var(--accent-ink); }`), ['hover-chroma'], sel)
  const green = (sel) => assert.deepEqual(rules(`${sel} { border-color: var(--accent-ink); }`), [], sel)
  red('.a:hover:not(.active)')
  red('.a:not(.selected):hover')
  green('.a:not(:hover)')
  red('.a:is(:hover, :focus-visible)')
  red('.a:where(.b:hover, .c.active)')
  green('.a:is(.active:hover, :focus-visible:hover)')
  green('.a:is(.b, .c)')
})
test('hover-chroma: context is matched exactly', () => {
  const red = (sel) => assert.deepEqual(rules(`${sel} { border-color: var(--signal-line); }`), ['hover-chroma'], sel)
  const green = (sel) => assert.deepEqual(rules(`${sel} { border-color: var(--signal-line); }`), [], sel)
  red('.a.active-icon:hover')
  red('.a.selected-row:hover')
  red('.a:checked-ish:hover')
  red('.a[aria-selected="false"]:hover')
  red(".a[aria-pressed='false']:hover")
  red('.a[aria-current=false]:hover')
  green('.a[ aria-selected ]:hover')
  green('.a[aria-pressed = "true"]:hover')
  green('.a[ data-active ]:hover')
  green('.a:focus-within:hover')
})
test('hover-chroma: only properties that paint a color', () => {
  for (const prop of ['border-radius', 'border-width', 'border-style', 'outline-offset', 'border-spacing', 'border-collapse', 'border-image', 'border-image-source', 'border-top-width']) {
    assert.deepEqual(rules(`.a:hover { ${prop}: var(--accent-line); }`), [], prop)
  }
  for (const prop of ['border', 'border-top', 'border-left-color', 'border-block-end-color', 'outline', 'outline-color', 'box-shadow']) {
    assert.deepEqual(rules(`.a:hover { ${prop}: 1px solid var(--accent-line); }`), ['hover-chroma'], prop)
  }
})
test('sig is never truncated: long selectors sharing a tail stay distinct', () => {
  const tail = ' .very-long-shared-descendant-chain .and-more .and-even-more .still-going .nearly-there .the-end'
  const a = colorRole(`.alpha${tail} { color: var(--accent); }`, 'x.css')[0]
  const b = colorRole(`.beta${tail} { color: var(--accent); }`, 'x.css')[0]
  assert.notEqual(a.sig, b.sig)
  assert.ok(a.sig.startsWith('.alpha'))
  assert.ok(a.selector.length <= 90, 'display selector is clipped')
})
test('base.css exemption only covers scale definitions in the :root / gallery-preview blocks', () => {
  assert.deepEqual(rules(':root { --accent-line: color-mix(in oklab, var(--accent-ink) 50%, var(--bg)); }', BASE_REL), [])
  assert.deepEqual(rules(':root, .lcl-gallery-preview { --signal-line: color-mix(in oklab, var(--signal) 50%, var(--bg)); }', BASE_REL), [])
  assert.deepEqual(rules("html:root[data-mode='dark'], .lcl-gallery-preview[data-mode='dark'] { --accent-wash: color-mix(in oklab, var(--accent-ink) 9%, var(--bg-card)); }", BASE_REL), [])
  assert.deepEqual(rules('@supports (color: color-mix(in srgb, red 50%, transparent)) { :root, .lcl-gallery-preview { --accent-tint: color-mix(in oklab, var(--accent-ink) 11%, var(--bg-card)); } }', BASE_REL), [])
  assert.deepEqual(rules('.chip { --accent-widget: color-mix(in oklab, var(--signal) 40%, var(--bg)); }', BASE_REL), ['hand-mix'])
  assert.deepEqual(rules(':root.dark { --accent-ink: var(--accent); }', BASE_REL), ['accent-raw'])
})

const hit = (sig) => ({ sig, line: 1, selector: sig, problem: 'p', hint: 'h' })
test('ledger: items and hand-written exceptions both count as on record', () => {
  const entry = { why: 'w', items: ['a', 'a', 'b'], exceptions: [{ sig: 'c', why: '数据本身的颜色' }] }
  const d = ledgerDiff([hit('a'), hit('c'), hit('a')], entry)
  assert.deepEqual(d.extra, [])
  assert.deepEqual(d.gone, ['b'])
  assert.deepEqual(d.goneExceptions, [])
  // a third copy of the same sig is new
  assert.deepEqual(ledgerDiff([hit('a'), hit('a'), hit('a')], entry).extra.map((h) => h.sig), ['a'])
  assert.deepEqual(ledgerDiff([hit('z')], undefined).extra.map((h) => h.sig), ['z'])
})
test('ledger: reasons are required (empty / blank / TODO is not a reason)', () => {
  assert.deepEqual(entryProblems({ why: '存量', items: ['a'], exceptions: [{ sig: 'c', why: '理由' }] }), [])
  assert.deepEqual(entryProblems({ exceptions: [{ sig: 'c', why: '理由' }] }), [], 'exceptions-only entry needs no file why')
  assert.equal(entryProblems({ why: '  ', items: ['a'] }).length, 1)
  assert.equal(entryProblems({ why: 'TODO: later', items: ['a'] }).length, 1)
  assert.equal(entryProblems({ exceptions: [{ sig: 'c', why: '   ' }] }).length, 1)
  assert.equal(entryProblems({ exceptions: [{ sig: 'c', why: 'todo 补' }] }).length, 1)
  assert.equal(entryProblems({ exceptions: [{ why: '理由' }] }).length, 1)
})
test('ledger --update only shrinks: drops what is gone, never adds, reports new hits', () => {
  const ledger = { 'x.css': { why: 'w', items: ['a', 'b'], exceptions: [{ sig: 'c', why: 'r' }, { sig: 'd', why: 'r' }] }, 'gone.css': { why: 'w', items: ['q'] } }
  const shrink = updateLedger(ledger, { 'x.css': [hit('a'), hit('c')] })
  assert.deepEqual(shrink.extra, [])
  assert.deepEqual(shrink.next, { 'x.css': { why: 'w', items: ['a'], exceptions: [{ sig: 'c', why: 'r' }] } })
  const grow = updateLedger(ledger, { 'x.css': [hit('a'), hit('new')], 'fresh.css': [hit('n')] })
  assert.deepEqual(grow.extra.map((x) => `${x.file}:${x.hit.sig}`), ['fresh.css:n', 'x.css:new'])
  assert.equal(grow.next['fresh.css'], undefined)
  assert.deepEqual(grow.next['x.css'].items, ['a'])
})
