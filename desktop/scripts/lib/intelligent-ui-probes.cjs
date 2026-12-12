const assert = require('node:assert/strict')

// The chat follows layout changes via ResizeObserver, including the frame's own height report.
// Never scroll it into view here. The chat must reach the bottom by itself.
async function aimAtSketch(frame, mouse, poll) {
  let moved, sample
  const ready = await poll(async () => {
    sample = await frame.evaluate(el => {
      const stream = el.closest('.t2-stream'), doc = el.ownerDocument
      const rect = el.getBoundingClientRect()
      const x = Math.floor(rect.left + rect.width / 2), y = Math.floor(rect.top + rect.height / 2)
      const hit = doc.elementFromPoint(x, y)
      const gap = Math.round(stream.scrollHeight - stream.scrollTop - stream.clientHeight)
      return { x, y, gap, onFrame: hit === el, hit: hit?.tagName ?? 'outside viewport',
        viewport: [doc.defaultView.innerWidth, doc.defaultView.innerHeight] }
    })
    if (!(sample.onFrame && sample.gap < 40)) { moved = undefined; return false }
    // Recheck the actual point after mouse.move, in case hovering or a late resize moved the card.
    if (moved?.x === sample.x && moved.y === sample.y) return true
    await mouse.move(sample.x, sample.y)
    moved = sample
    return false
  }, 5000)
  assert.ok(ready, `setup: following the bottom with the pointer over the Sketch (${JSON.stringify(sample)})`)
}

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

module.exports = { aimAtSketch, reducedCheckboxMotion }
