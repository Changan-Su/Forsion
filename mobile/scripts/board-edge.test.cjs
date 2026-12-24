/**
 * Which stretch of the screen's edge a whiteboard takes from the back gesture, and which backs it holds
 * (mobile/src/boardEdge.ts) — `npm run test:boardedge`, no build, no device. What only a device can show (that Android
 * honours the stretch and what it does to a stroke) is `npm run emu:boardink`.
 */
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')

const src = buildSync({ entryPoints: [path.resolve(__dirname, '../src/boardEdge.ts')], bundle: true, write: false, logLevel: 'silent', platform: 'node', format: 'cjs' }).outputFiles[0].text

const canvas = { tagName: 'CANVAS', closest: () => ({}) }
const other = { tagName: 'BUTTON', closest: () => ({}) }

/** A 400×800 page: native bar down to 80, canvas below it, a tool island (10 px in from both sides) over 700…760. */
function page() {
  const on = {}
  const listen = { addEventListener: (t, f) => { (on[t] ||= []).push(f) }, removeEventListener() {} }
  const s = { drawing: true, sent: [], dirty: null }
  const at = (x, y) => (!s.drawing ? null : y >= 700 && y < 760 && x >= 10 && x < 390 ? other : canvas)
  const win = { innerWidth: 400, innerHeight: 800, ...listen }
  const doc = { hidden: false, ...listen, querySelector: () => (s.drawing ? {} : null), elementFromPoint: at, body: { style: { getPropertyValue: () => '80' } } }
  const mod = { exports: {} }
  let frame = null
  new Function('module', 'exports', 'window', 'document', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', src)(
    mod, mod.exports, win, doc, class { observe() {} disconnect() {} }, (f) => { frame = f; return 1 }, () => {})
  const edge = mod.exports.installBoardEdge((b) => s.sent.push(b), (cb) => { s.dirty = cb; return () => {} })
  const fire = (type, x, y, more = {}) => { for (const f of on[type]) f({ pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, target: at(x, y), ...more }) }
  const settle = () => { const f = frame; frame = null; f?.() }
  settle()
  return { ...mod.exports, s, edge, fire, settle, last: () => s.sent.at(-1), px: () => s.sent.at(-1).left.map((b) => [Math.round(b.top * 800), Math.round(b.bottom * 800)]) }
}
const run = (name, f) => { const p = page(); try { f(p); console.log(`ok  ${name}`) } finally { p.edge.dispose() } }

run('at most 200, inside the canvas, around the last stroke, without the rows of the island', (p) => {
  assert.deepEqual(p.s.sent[0], { left: [], right: [] }) // whatever an earlier page left behind
  assert.deepEqual(p.px(), [[340, 540]])
  assert.deepEqual(p.last().left, p.last().right)
  p.fire('pointerdown', 200, 90); p.fire('pointerup', 200, 90); p.settle()
  assert.deepEqual(p.px(), [[80, 280]])
  p.fire('pointerdown', 200, 690); p.s.dirty(); p.settle(); assert.deepEqual(p.px(), [[80, 280]]) // not in the middle of a stroke
  p.fire('pointerup', 200, 690); p.settle()
  assert.deepEqual(p.px(), [[590, 704], [752, 790]])
})
run('taken back with the tool, and with the page', (p) => {
  p.s.drawing = false; p.s.dirty(); p.settle()
  assert.deepEqual(p.last(), { left: [], right: [] })
})
run('a stroke from the edge that the system cancelled holds one back', (p) => {
  p.fire('pointerdown', 3, 300); assert.ok(p.edge.holdsBack())
  p.fire('pointercancel', 20, 300); assert.ok(p.edge.holdsBack())
  p.edge.settle(); assert.ok(!p.edge.holdsBack())
})
run('and none after a new touch, on the page or on the native bar', (p) => {
  p.fire('pointerdown', 3, 300); p.fire('pointercancel', 20, 300)
  p.edge.touchElsewhere(); assert.ok(!p.edge.holdsBack())
  p.fire('pointerdown', 3, 300); p.fire('pointercancel', 20, 300)
  p.fire('pointerdown', 200, 720); assert.ok(!p.edge.holdsBack())
})
run('nor long after: a gesture given up is not reported before Android 14', (p) => {
  const now = Date.now
  try {
    p.fire('pointerdown', 3, 300); p.fire('pointercancel', 20, 300)
    Date.now = () => now() + 3000; assert.ok(p.edge.holdsBack())
    Date.now = () => now() + 6000; assert.ok(!p.edge.holdsBack())
  } finally { Date.now = now }
})
run('a finished stroke, one cancelled in the middle of the canvas, and the gap beside the island hold nothing', (p) => {
  p.fire('pointerdown', 3, 300); p.fire('pointerup', 90, 300); assert.ok(!p.edge.holdsBack())
  p.fire('pointerdown', 200, 300); p.fire('pointercancel', 220, 300); assert.ok(!p.edge.holdsBack())
  p.fire('pointerdown', 3, 720); p.fire('pointercancel', 20, 720); assert.ok(!p.edge.holdsBack())
})
run('a pen still writing holds the back whatever a palm does', (p) => {
  p.fire('pointerdown', 200, 300, { pointerId: 7, pointerType: 'pen' })
  p.fire('pointerdown', 200, 720); p.fire('pointerup', 200, 720)
  p.edge.settle(); assert.ok(p.edge.holdsBack())
  p.fire('pointerup', 210, 300, { pointerId: 7, pointerType: 'pen' }); assert.ok(!p.edge.holdsBack())
})
