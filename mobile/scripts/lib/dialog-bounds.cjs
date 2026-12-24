/** Is the update dialog whole on the screen? Asked by hit testing, not by getBoundingClientRect: engines before
 *  Chrome 128 report rects unzoomed, so under `body { zoom: 1.15 }` a dialog that runs off the screen measures as if
 *  it fitted. What elementFromPoint finds is on the screen on every engine.
 *  Used by update-remind.e2e.cjs (current Chromium) and dialog-bounds-emu.cjs (the WebView of a device). */
const STEP = 3

function measure(step) {
  const modal = document.querySelector('.wn-modal')
  const parts = [modal, ...modal.querySelectorAll('.wn-head button, .wn-actions button')].filter((el) => el.offsetWidth)
  const seen = new Map(parts.map((el) => [el, [Infinity, Infinity, -1, -1]]))
  for (let y = 0; y < innerHeight; y += step) for (let x = 0; x < innerWidth; x += step) {
    for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
      const b = seen.get(el)
      if (b) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
    }
  }
  const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1
  return {
    zoom, screen: [innerWidth, innerHeight], native: 'currentCSSZoom' in Element.prototype,
    layer: modal.parentElement.style.width, compact: modal.classList.contains('wn-compact'),
    parts: parts.map((el) => ({ name: el === modal ? 'dialog' : (el.getAttribute('aria-label') || el.textContent).trim(), want: [el.offsetWidth * zoom, el.offsetHeight * zoom], seen: seen.get(el) })),
  }
}

/** → list of what is wrong, empty when the whole dialog and each of its buttons can be reached. */
function faults(m) {
  const slack = STEP * 2 + 1
  const bad = []
  if (Math.abs(m.zoom - 1.15) > 0.01) bad.push(`body zoom is ${m.zoom}, not the phone's 1.15: nothing was tested`)
  if (!m.compact) bad.push('not the compact dialog: it fills the screen by design, nothing was tested')
  for (const { name, want, seen: [l, t, r, b] } of m.parts) {
    if (r - l < want[0] - slack || b - t < want[1] - slack) bad.push(`"${name}" is cut off: ${Math.round(want[0])}×${Math.round(want[1])}, on screen ${r - l}×${b - t}`)
  }
  const [l, t, r, b] = m.parts[0].seen
  const gap = 12 * m.zoom // whatsNew.css: calc(100% - 24px)
  for (const [side, d] of [['left', l], ['right', m.screen[0] - r]]) if (Math.abs(d - gap) > slack) bad.push(`${side} margin is ${Math.round(d)}, not ${Math.round(gap)}`)
  if (t < 1 || b > m.screen[1] - 1 - STEP) bad.push(`touches the top or bottom edge: ${t}–${b} of ${m.screen[1]}`)
  return bad
}

module.exports = { MEASURE: `(${measure})(${STEP})`, faults }
