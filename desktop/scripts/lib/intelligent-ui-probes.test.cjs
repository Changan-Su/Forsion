const test = require('node:test')
const assert = require('node:assert/strict')
const { reducedCheckboxMotion, recordUsageEvent, interactionUsage } = require('./intelligent-ui-probes.cjs')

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

const sample = (iteration, prompt, completion, total) => ({
  iteration, prompt, completion, total, cacheReported: true, cached: 0, reasoningTokens: 0,
})

test('one run can report two model iterations, and the next run starts at zero again', () => {
  const turns = [
    { runId: 'first', done: true, sequenceGap: false, usages: [
      { ...sample(0, 1200, 100, 1300), cached: 500, reasoning: 18, reasoningTokens: 18 },
      sample(1, 1300, 30, 2630),
    ] },
    { runId: 'next', done: true, sequenceGap: false, usages: [sample(0, 1500, 40, 1540)] },
  ]
  assert.deepEqual(interactionUsage(turns, 2), {
    runPosts: 2, turns: 2, coveredTurns: 2, usageEvents: 3,
    prompt: 4000, completion: 170, tokens: 4170, cached: 500, reasoning: 18,
  })
})

test('explicit zero, unreported cache, and reasoning included in output stay distinct', () => {
  const row = sample(0, 80, 20, 100)
  const read = u => interactionUsage([{ runId: 'r', done: true, sequenceGap: false, usages: [u] }], 1)
  assert.equal(read(row).cached, 0)
  assert.equal(read(row).reasoning, 0)
  assert.equal(read({ ...row, cacheReported: false }).cached, null)
  assert.equal(read({ ...row, cached: 90 }).cached, null)
  assert.equal(read({ ...row, reasoningTokens: undefined }).reasoning, null)
  assert.equal(read({ ...row, reasoningTokens: undefined, reasoning: 8 }).reasoning, 8)
  assert.equal(read({ ...row, reasoningTokens: 8 }).tokens, 100)
  assert.equal(read({ ...row, reasoningTokens: 88 }).reasoning, null)
})

test('partial, repeated and missing events do not produce a task total', () => {
  const first = sample(0, 20, 5, 25)
  const second = sample(1, 40, 6, 71)
  const full = { runId: 'r1', done: true, sequenceGap: false, usages: [first, second] }
  for (const usages of [[], {}, [null], [first, first], [second], [{ ...first, total: 30 }], [sample(0, 0, 0, 0)]]) {
    const value = interactionUsage([full, { runId: 'r2', done: true, sequenceGap: false, usages }], 2)
    assert.equal(value.coveredTurns, 1)
    assert.equal(value.tokens, null)
    assert.equal(value.cached, null)
  }
  assert.equal(interactionUsage([], 0).tokens, null)
  assert.equal(interactionUsage([full], 2).tokens, null)
  assert.equal(interactionUsage([full, full], 2).tokens, null)
  assert.equal(interactionUsage([full, full], 2).usageEvents, 2)
  assert.equal(interactionUsage([{ ...full, sequenceGap: undefined }], 1).tokens, null)
  assert.equal(interactionUsage([{ ...full, done: false }], 1).tokens, null)
  assert.equal(interactionUsage([{ ...full, error: 'ended early' }], 1).tokens, null)
})

test('background work does not count toward the main loop', () => {
  const usage = interactionUsage([{ runId: 'r', done: true, sequenceGap: false, usages: [
    { phase: 'muse-keepalive', prompt: 99, completion: 1 },
    sample(0, 90, 10, 100),
  ] }], 1)
  assert.equal(usage.usageEvents, 1)
  assert.equal(usage.tokens, 100)
})

test('the final rewrite can reuse an iteration, but a missing final usage is unknown', () => {
  const replay = frames => {
    const turn = { runId: 'a', eventCount: 0, sequenceGap: false, usages: [], done: true }
    for (const frame of frames) recordUsageEvent(turn, frame)
    return interactionUsage([turn], 1)
  }
  const frames = [
    { seq: 1, type: 'usage', payload: sample(0, 80, 20, 100) },
    { seq: 2, type: 'status', payload: { phase: 'final_turn_redo' } },
    { seq: 3, type: 'usage', payload: sample(0, 90, 40, 230) },
    { seq: 4, type: 'done' },
  ]
  assert.equal(replay(frames).tokens, 230)
  for (const index of [0, 1, 2]) {
    assert.equal(replay(frames.filter((_, i) => i !== index)).tokens, null)
  }
  assert.equal(replay([frames[0], ...frames]).tokens, null)
})
