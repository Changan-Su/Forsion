const test = require('node:test')
const assert = require('node:assert/strict')
const { aimAtSketch, reducedCheckboxMotion } = require('./intelligent-ui-probes.cjs')

// Advance one layout per poll. No browser, wall clock or programmatic scrolling.
async function replay(layouts) {
  const moves = []
  let layout
  const el = {
    tagName: 'IFRAME',
    closest: () => ({ scrollHeight: 1800, scrollTop: 1000 - layout.gap, clientHeight: 800 }),
    getBoundingClientRect: () => ({ left: 100, top: layout.top, width: 400, height: 80 }),
    ownerDocument: {
      defaultView: { innerWidth: 1200, innerHeight: 820 },
      elementFromPoint: (x, y) => y >= 820 ? null : layout.cover || el,
    },
  }
  await aimAtSketch({ evaluate: fn => fn(el) }, { move: (x, y) => moves.push([x, y]) }, async check => {
    for (layout of layouts) if (await check()) return true
    return false
  })
  return moves
}

test('Sketch waits for bottom follow and re-aims if the frame moves under the pointer', async () => {
  const moves = await replay([{ top: 950, gap: 410 }, { top: 580, gap: 40 }, { top: 540, gap: 0 },
    { top: 490, gap: 0 }, { top: 490, gap: 0 }])
  assert.deepEqual(moves, [[300, 580], [300, 530]])
})

test('Sketch still fails if off screen, short of the bottom or covered by another iframe', async () => {
  for (const layout of [{ top: 900, gap: 0 }, { top: 550, gap: 40 }, { top: 550, gap: 0, cover: { tagName: 'IFRAME' } }]) {
    await assert.rejects(replay([layout, layout]), /following the bottom.*"gap":/)
  }
})

function checkbox({ reduce = true, input, label, mark } = {}) {
  const guard = { transitionProperty: 'color, background-color, border-color, opacity, box-shadow', transitionDuration: '0.15s' }
  const parent = { style: label, mark }
  const box = { style: input, closest: () => parent }
  box.ownerDocument = { defaultView: {
    matchMedia: query => ({ matches: reduce && query === '(prefers-reduced-motion: reduce)' }),
    getComputedStyle: (el, pseudo) => (pseudo === '::after' ? el.mark : el.style) ?? guard,
  } }
  return box
}

test('reduced motion permits the theme feedback on a checkbox and its mark', () => {
  assert.ok(reducedCheckboxMotion([checkbox(), checkbox({ mark: { transitionProperty: 'none', transitionDuration: '0s' } })]))
  assert.equal(reducedCheckboxMotion([]), false)
  assert.equal(reducedCheckboxMotion([checkbox({ reduce: false })]), false)
})

test('reduced motion rejects active movement on any input, label or check mark', () => {
  for (const [target, property] of [['input', 'all'], ['label', 'transform'], ['mark', 'scale']]) {
    const motion = { transitionProperty: 'opacity, ' + property, transitionDuration: '0s, 0.15s' }
    assert.equal(reducedCheckboxMotion([checkbox(), checkbox({ [target]: motion })]), false, target)
  }
})
