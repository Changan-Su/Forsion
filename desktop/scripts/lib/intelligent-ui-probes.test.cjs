const test = require('node:test')
const assert = require('node:assert/strict')
const { reducedCheckboxMotion } = require('./intelligent-ui-probes.cjs')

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
