/** 只观察已显示且工作区就绪的主窗。开屏淡出时仍会挡住点击。 */
export function observeStartupUi(mark: (stage: 'clickable' | 'inputReady') => void, onBlocked?: (blocked: boolean) => void): () => void {
  const root = document.getElementById('root')
  if (!root) return () => {}
  const splash = document.getElementById('tangu-splash')
  const reveal = () => {
    mark('clickable')
    return observeComposer(root, () => mark('inputReady'), onBlocked)
  }
  if (!splash) return reveal()
  let stopComposer: (() => void) | undefined
  const observer = new MutationObserver(() => {
    if (splash.isConnected) return
    observer.disconnect()
    stopComposer = reveal()
  })
  observer.observe(document.body, { childList: true })
  return () => { observer.disconnect(); stopComposer?.() }
}

function observeComposer(root: HTMLElement, ready: () => void, onBlocked?: (blocked: boolean) => void): () => void {
  const selector = '[data-guide-anchor="chat-composer"] textarea.t2c-ta:not(:disabled):not([readonly])'
  const blocked = new Set<Element>()
  let paused = false
  // 引导退场和弹窗关闭都可能不改变交叉比例。只在被挡住时监听外壳和同层遮罩。
  const changes = new MutationObserver(() => {
    changes.disconnect()
    if (paused) { paused = false; onBlocked?.(false) }
    for (const el of blocked) {
      if (root.contains(el) && el.matches(selector)) recheck(el)
    }
    blocked.clear()
  })
  let stopped = false
  const visible = new IntersectionObserver(entries => {
    if (stopped) return
    for (const { target, isIntersecting, intersectionRect } of entries) {
      if (!isIntersecting || !root.contains(target) || !target.matches(selector)) continue
      const { left, top, width, height } = intersectionRect
      const modal = document.activeElement?.closest('[aria-modal="true"], dialog[open]')
      const hit = document.elementFromPoint(left + width / 2, top + height / 2)
      if (!target.checkVisibility({ visibilityProperty: true }) || target.closest('[inert]') ||
          (modal && !modal.contains(target)) || hit !== target) {
        blocked.add(target)
        const shell = target.closest<HTMLElement>('.shell-host')
        if (!paused && (shell?.style.visibility === 'hidden' || modal || hit?.closest('.ob-shell, .u-backdrop, [aria-modal="true"]'))) {
          paused = true
          onBlocked?.(true)
        }
        if (shell) changes.observe(shell, { attributes: true, attributeFilter: ['style', 'class', 'inert'] })
        changes.observe(shell?.parentElement ?? root, { childList: true })
        changes.observe(document.body, { childList: true })
        continue
      }
      stop()
      ready()
      return
    }
  })
  function recheck(el: Element): void {
    visible.unobserve(el)
    visible.observe(el)
  }
  function onReady({ target }: Event): void {
    if (target instanceof HTMLTextAreaElement && target.matches(selector)) recheck(target)
  }
  function stop(): void {
    stopped = true
    root.removeEventListener('forsion:composer-ready', onReady)
    changes.disconnect()
    blocked.clear()
    visible.disconnect()
  }
  root.addEventListener('forsion:composer-ready', onReady)
  // 已在开屏下启用的输入框不会再次通知。
  root.querySelectorAll(selector).forEach(el => visible.observe(el))
  return stop
}
