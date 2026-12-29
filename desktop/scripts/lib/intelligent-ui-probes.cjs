// Runs in the page. The forsion-guard layer in base.css keeps non-spatial feedback even
// under reduced motion. The check mark's scale transition lives on the label's ::after.
function reducedCheckboxMotion(boxes) {
  if (!boxes.length) return false
  const view = boxes[0].ownerDocument.defaultView
  if (!view.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  const allowed = new Set(['none', 'color', 'background-color', 'border-color', 'opacity', 'box-shadow'])
  const still = style => {
    const durations = style.transitionDuration.split(',').map(Number.parseFloat)
    return style.transitionProperty.split(',').every((property, i) =>
      allowed.has(property.trim()) || durations[i % durations.length] === 0)
  }
  return boxes.every(box => {
    const label = box.closest('label')
    return label && still(view.getComputedStyle(box)) && still(view.getComputedStyle(label)) &&
      still(view.getComputedStyle(label, '::after'))
  })
}

// A gap before done can hide the last usage event. Track every frame from
// sequence 1, including non-usage frames. A final rewrite can reuse iteration.
function recordUsageEvent(turn, event) {
  turn.eventCount++
  if (event.seq !== turn.eventCount) turn.sequenceGap = true
  if (event.type === 'usage') turn.usages.push(event.payload || {})
}

// One POST starts a run. Its main loop can report several usage events.
// Each event's total is cumulative within that run. Cache and reasoning are
// already part of prompt and completion respectively.
function interactionUsage(turns, runPosts) {
  const count = n => Number.isSafeInteger(n) && n >= 0
  const events = []
  const runs = new Set()
  let coveredTurns = 0
  for (const turn of turns) {
    if (!turn.runId || runs.has(turn.runId)) continue
    runs.add(turn.runId)
    const rows = Array.isArray(turn.usages) ? turn.usages.filter(u => !u?.phase) : []
    events.push(...rows)
    let total = 0
    if (turn.done && !turn.error && turn.sequenceGap === false && rows.length && rows.every(u => {
      if (!count(u?.prompt) || !count(u.completion)) return false
      total += u.prompt + u.completion
      return count(total) && u.prompt + u.completion > 0 && total === u.total
    })) coveredTurns++
  }
  const complete = runPosts > 0 && runPosts === turns.length && coveredTurns === runPosts
  const sum = get => {
    if (!complete) return null
    const values = events.map(get)
    return values.every(count) ? values.reduce((a, b) => a + b, 0) : null
  }
  const prompt = sum(u => u.prompt)
  const completion = sum(u => u.completion)
  return {
    runPosts, turns: turns.length, coveredTurns, usageEvents: events.length,
    prompt, completion, tokens: complete ? prompt + completion : null,
    cached: sum(u => u.cacheReported === true && u.cached <= u.prompt ? u.cached : null),
    reasoning: sum(u => {
      const value = u.reasoningTokens ?? u.reasoning
      return value <= u.completion ? value : null
    }),
  }
}

module.exports = { reducedCheckboxMotion, recordUsageEvent, interactionUsage }
