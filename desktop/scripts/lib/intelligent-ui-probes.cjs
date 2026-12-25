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

module.exports = { reducedCheckboxMotion }
