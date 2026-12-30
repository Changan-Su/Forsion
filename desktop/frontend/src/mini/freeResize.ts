/** Paint a logical Mini card inside the fixed Windows renderer surface. */
export function installMiniFreeResize(): () => void {
  let latest = 0
  let restore: (() => void) | undefined
  let styledCard: HTMLElement | undefined
  const off = window.tangu?.onMiniFreeResizeLayout?.(({ id, rect, right, bottom, viewport, initial }) => {
    latest = id
    const ackPaint = (card?: HTMLElement): void => {
      const deadline = performance.now() + 400
      const current = (): boolean => latest === id && (!card || card.isConnected)
      const matchesViewport = (): boolean => !viewport ||
        (Math.abs(innerWidth - viewport.width) <= 1 && Math.abs(innerHeight - viewport.height) <= 1)
      const waitForViewport = (): void => {
        if (!current()) return
        if (!matchesViewport()) {
          if (performance.now() < deadline) requestAnimationFrame(waitForViewport)
          return
        }
        // Begin the paint wait only once the native viewport is observable.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (!current()) return
          if (matchesViewport()) window.tangu?.miniFreeResizePainted?.(id)
          else waitForViewport()
        }))
      }
      waitForViewport()
    }
    if (!rect) {
      restore?.()
      restore = undefined
      styledCard = undefined
      ackPaint()
      return
    }
    const card = document.querySelector<HTMLElement>('.mini-card-shell')
    if (!card) return
    if (card !== styledCard) {
      restore?.()
      styledCard = card
      const root = document.documentElement.style
      const original = ['left', 'top', 'width', 'height'].map(name => [name, card.style.getPropertyValue(name), card.style.getPropertyPriority(name)])
      const surface = original.map(([name]) => '--mini-surface-' + name)
      const background = root.getPropertyValue('background'), priority = root.getPropertyPriority('background')
      restore = () => {
        root.setProperty('background', background, priority)
        delete document.documentElement.dataset.miniSurface
        for (const name of surface) root.removeProperty(name)
        for (const [name, value, priority] of original) card.style.setProperty(name, value, priority)
      }
    }
    document.documentElement.style.setProperty('background', getComputedStyle(card).backgroundColor, 'important')
    const zoomed = (value: string): string => `calc((${value}) / var(--uiz, 1))`
    // West and north grips keep the far edges anchored across the native
    // viewport handoff, even before the final renderer message clears layout.
    const fromEdge = (span: string, size: number, inset: number): string =>
      `max(0px, ${zoomed(`${span} - ${size + inset}px`)})`
    card.style.width = zoomed(`${rect.width}px`)
    card.style.height = zoomed(`${rect.height}px`)
    card.style.left = right === undefined ? zoomed(`${rect.x}px`) : fromEdge('100vw', rect.width, right)
    card.style.top = bottom === undefined ? zoomed(`${rect.y}px`) : fromEdge('100vh', rect.height, bottom)
    document.documentElement.dataset.miniSurface = ''
    for (const edge of ['left', 'top', 'width', 'height']) {
      document.documentElement.style.setProperty('--mini-surface-' + edge, card.style.getPropertyValue(edge))
    }
    if (initial) {
      // A hidden Win32 window may not tick animation frames. Tell the host
      // that CSS has been applied so it can request a compositor frame itself.
      window.tangu?.miniFreeResizePainted?.(id)
      return
    }
    ackPaint(card)
  })
  const releaseLostCapture = (event: PointerEvent): void => {
    if (styledCard && event.target instanceof HTMLElement && event.target.matches('.mini-card-edge') &&
      styledCard.contains(event.target)) window.tangu?.miniResize?.(null)
  }
  document.addEventListener('lostpointercapture', releaseLostCapture, true)
  return () => {
    latest++
    restore?.()
    off?.()
    document.removeEventListener('lostpointercapture', releaseLostCapture, true)
  }
}
