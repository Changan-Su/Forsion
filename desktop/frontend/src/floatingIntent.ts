// Only the host's own ribbon buttons and pinned home shortcuts. Ignore drag/reorder and
// passing over a button on the way to another one. A click never waits for this timer.
export function installFloatingIntent(): void {
  const prepare = window.tangu?.prepareFloatingPanel
  if (!prepare) return
  const selector = '.rb-slot[data-id] .rb-btn, .hp-pinned-zone [data-fixed-id]'
  document.addEventListener('pointerover', (event) => {
    if (event.buttons || event.pointerType !== 'mouse' || !(event.target instanceof Element)) return
    const button = event.target.closest(selector)
    if (!button || (event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) return
    const id = button.getAttribute('data-fixed-id') ?? button.closest('[data-id]')?.getAttribute('data-id')
    if (!id || !/^rb-(settings|market|achievements|feedback)$/.test(id)) return
    const timer = setTimeout(() => {
      if (button.isConnected && button.matches(':hover')) prepare(id.slice(3))
    }, 45)
    button.addEventListener('pointerleave', () => clearTimeout(timer), { once: true })
  })
}
