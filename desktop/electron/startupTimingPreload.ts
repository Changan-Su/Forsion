/** 只观察已显示且工作区就绪的主窗。开屏淡出时仍会挡住点击。 */
export function observeStartupUi(mark: (stage: 'clickable' | 'inputReady') => void): void {
  const root = document.getElementById('root')
  if (!root) return
  const splash = document.getElementById('tangu-splash')
  const reveal = () => {
    mark('clickable')
    observeComposer(root, () => mark('inputReady'))
  }
  if (!splash) return reveal()
  const observer = new MutationObserver(() => {
    if (splash.isConnected) return
    observer.disconnect()
    reveal()
  })
  observer.observe(document.body, { childList: true })
}

function observeComposer(root: HTMLElement, ready: () => void): void {
  const selector = '[data-guide-anchor="chat-composer"] textarea.t2c-ta:not(:disabled):not([readonly])'
  const visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !root.contains(target) || !target.matches(selector)) continue
      if (!target.checkVisibility({ visibilityProperty: true }) || target.closest('[inert]')) continue
      stop()
      ready()
      return
    }
  })
  function onReady({ target }: Event): void {
    if (!(target instanceof HTMLTextAreaElement) || !target.matches(selector)) return
    visible.unobserve(target)
    visible.observe(target)
  }
  function stop(): void {
    clearTimeout(timeout)
    root.removeEventListener('forsion:composer-ready', onReady)
    visible.disconnect()
  }
  const timeout = setTimeout(stop, 60_000)
  root.addEventListener('forsion:composer-ready', onReady)
  // 已在开屏下启用的输入框不会再次通知。
  root.querySelectorAll(selector).forEach(el => visible.observe(el))
}
