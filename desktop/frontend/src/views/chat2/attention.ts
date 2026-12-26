/** 估计有没有人在看,装饰动画(XyraSnowman)据此决定要不要动。只看 document.hidden 不够:窗口被别的窗口盖住时它可能仍是 false。 */

/** 「可见且在前台」。桌面端以主进程的窗口焦点为准:焦点进了同一窗口的内嵌网页时,本页会收到 blur,窗口其实还在前台。
 *  主进程答复之前算不在前台。手机 App 没有窗口焦点,可见就算;preload 没有失焦通知时也只看可见。 */
export function watchForeground(onChange: () => void): { active(): boolean; stop(): void } {
  const host = window.tangu
  let focused = !host?.onWindowActive
  const offs: Array<() => void> = []
  const on = (target: EventTarget, name: string, f: () => void): void => { target.addEventListener(name, f); offs.push(() => target.removeEventListener(name, f)) }
  let ready = false // 订阅还没返回时不回调:调用方手里还没有 active
  const set = (next: boolean): void => { if (next !== focused) { focused = next; if (ready) onChange() } }
  if (host?.onWindowActive) offs.push(host.onWindowActive(set))
  else if (!host?.mobile && !host?.onWindowFocused) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = (): void => {
      clearTimeout(timer); timer = undefined
      if (document.hidden) return
      set(document.hasFocus()) // 焦点在内嵌页里也是 true
      // 焦点在内嵌页里时,切走和切回本页都收不到事件,只能隔一会儿看一次
      // webhost-ok: 只看焦点在不在内嵌页里,这里不创建内嵌页
      if (document.activeElement?.localName === 'iframe') timer = setTimeout(read, 2000)
    }
    const soon = (): void => { clearTimeout(timer); timer = setTimeout(read, 0) } // blur 那一刻焦点还没落到内嵌页上
    on(window, 'focus', soon); on(window, 'blur', soon); on(document, 'visibilitychange', read)
    read()
    offs.push(() => clearTimeout(timer))
  }
  on(document, 'visibilitychange', onChange)
  ready = true
  return { active: () => focused && !document.hidden, stop: () => { for (const off of offs) off() } }
}

const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart', 'touchmove'] as const

/** 最近 ms 毫秒里本页有没有收到键鼠或触摸操作;刚挂上算有。内嵌网页里的操作本页收不到,不算。每次操作只记一个时间,计时器到点才看还差多久。 */
export function watchIdle(ms: number, onChange: () => void): { idle(): boolean; touch(): void; stop(): void } {
  let last = Date.now()
  let idle = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = (): void => {
    const left = last + ms - Date.now()
    if (left > 0) { timer = setTimeout(check, left); return }
    timer = undefined; idle = true; onChange()
  }
  const touch = (): void => {
    last = Date.now()
    if (!idle) return
    idle = false; timer = setTimeout(check, ms); onChange()
  }
  timer = setTimeout(check, ms)
  for (const name of INPUTS) window.addEventListener(name, touch, { capture: true, passive: true })
  return {
    idle: () => idle, touch,
    stop: () => { clearTimeout(timer); for (const name of INPUTS) window.removeEventListener(name, touch, { capture: true }) },
  }
}
