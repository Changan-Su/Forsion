/** Paint a logical Mini card inside the fixed Windows renderer surface. */
export function installMiniFreeResize(): () => void {
  let latest = 0
  let restore: (() => void) | undefined
  let styledCard: HTMLElement | undefined
  const off = window.tangu?.onMiniFreeResizeLayout?.(({ id, rect }) => {
    latest = id
    if (!rect) {
      restore?.()
      restore = undefined
      styledCard = undefined
      return
    }
    const card = document.querySelector<HTMLElement>('.mini-card-shell')
    if (!card) return
    if (card !== styledCard) {
      restore?.()
      styledCard = card
      const root = document.documentElement.style
      const original = ['left', 'top', 'width', 'height'].map(name => [name, card.style.getPropertyValue(name), card.style.getPropertyPriority(name)])
      const background = root.getPropertyValue('background'), priority = root.getPropertyPriority('background')
      restore = () => {
        root.setProperty('background', background, priority)
        for (const [name, value, priority] of original) card.style.setProperty(name, value, priority)
      }
    }
    document.documentElement.style.setProperty('background', getComputedStyle(card).backgroundColor, 'important')
    for (const [name, value] of [['left', rect.x], ['top', rect.y], ['width', rect.width], ['height', rect.height]])
      card.style.setProperty(String(name), `calc(${value}px / var(--uiz, 1))`)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (latest === id && card.isConnected) window.tangu?.miniFreeResizePainted?.(id)
    }))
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
