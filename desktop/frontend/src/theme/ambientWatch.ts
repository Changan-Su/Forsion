/** 决定什么时候该重新取色。取色要把整块画面读回来,静止的页面上一次都不该做:只在内容可能变了的时候做。
 *  - 滚动停下、窗口变大小、内容变动、图片到位、动画结束:等 SETTLE_MS 再取;连续变动时最多每 MIN_GAP_MS 一次。
 *  - 播放中的视频、画布和内嵌网页变了页面收不到通知:有它们在,每 LIVE_MS 看一次。视频停下时再补一次,留住最后一帧。
 *  - 刚挂上、回到可见、窗口拿到焦点:一定取(force);其余由取色方按窗口是否在前台决定取不取。
 *    一定要取的没取到(上一个 Space 的那次还没完)就再试,静止页面上没有别的机会。 */
export const SETTLE_MS = 260
export const MIN_GAP_MS = 1000
export const LIVE_MS = 5000
const RETRIES = 5

/** 标签页容器连同里面的内容:换标签页只改容器自己的属性。 */
const CONTENT = '.dv-render-overlay[data-lcl-loc="main"], .dv-content-container, .mb-main'
/** 标了 aria-hidden 的画布是装饰(堆雪人之类),不值得为它读回画面。 */
const LIVE = 'video, canvas:not([aria-hidden="true"]), webview, iframe'

const inContent = (node: EventTarget | null): boolean => !!(node instanceof Element ? node : (node as Node | null)?.parentElement)?.closest(CONTENT)

/** @param sample 取一次色,返回有没有取到;stale() 为真 = 取的途中滚动过或变了大小,这次的结果别用
 *  @param paper 当前主内容区
 *  @param onWindowFocus 宿主的窗口得焦通知:焦点直接落进内嵌网页时,本页收不到 focus */
export function watchAmbient(sample: (force: boolean, stale: () => boolean) => Promise<boolean>, paper: () => HTMLElement | undefined, onWindowFocus?: (cb: () => void) => () => void): () => void {
  let disposed = false
  let running = false
  let forced = false
  let moved = false
  let retries = 0
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let live: ReturnType<typeof setInterval> | undefined

  const run = async (): Promise<void> => {
    timer = undefined
    const force = forced
    forced = moved = false; running = true; last = Date.now()
    listen() // 先听再取:取的途中变了的,下一次补上
    let ok = false
    try { ok = await sample(force, () => disposed || document.hidden || moved) } finally { running = false }
    if (ok || !force) retries = 0
    else if (retries++ < RETRIES) schedule(SETTLE_MS, true)
  }
  const schedule = (delay = SETTLE_MS, force = false): void => {
    if (disposed || document.hidden) return
    forced ||= force
    if (timer === undefined) timer = setTimeout(() => { if (running) { timer = undefined; schedule() } else void run() }, delay)
  }
  const changed = (): void => {
    mutations.disconnect() // 流式输出时每秒有几百条变动:知道「变了」就够,下次取时再听
    schedule(Math.max(SETTLE_MS, last + MIN_GAP_MS - Date.now()))
  }
  const mutations = new MutationObserver((records) => { if (records.some((r) => inContent(r.target))) changed() })
  const listen = (): void => {
    if (disposed || document.hidden) return
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'src', 'hidden', 'data-lcl-visible'] })
  }

  const onEvent = (e: Event): void => { if (inContent(e.target)) changed() }
  const onScroll = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    moved = true
    schedule()
  }
  const onResize = (): void => { moved = true; schedule() }
  const onFocus = (): void => schedule(SETTLE_MS, true)
  const onLive = (): void => {
    const el = paper()
    // 造物和代码预览的 webview 盖在主内容区上,但 DOM 里不在它里面
    const inPaper = (n: HTMLElement): boolean => !!el?.contains(n) || (n.localName === 'webview' && n.checkVisibility())
    if ([...document.querySelectorAll<HTMLElement>(LIVE)].some((n) => inPaper(n) && !(n instanceof HTMLVideoElement && n.paused))) schedule()
  }
  // 隐藏 / 最小化时全停,回到可见再起(挂上时就是隐藏的窗口也不起)
  const onVisibility = (): void => {
    if (document.hidden) {
      if (timer !== undefined) clearTimeout(timer)
      if (live !== undefined) clearInterval(live)
      timer = live = undefined
      mutations.disconnect()
      return
    }
    live ??= setInterval(onLive, LIVE_MS)
    listen()
    schedule(SETTLE_MS, true)
  }

  const events = ['load', 'transitionend', 'animationend', 'seeked', 'pause', 'ended'] as const // 图片和视频的事件不冒泡,靠捕获阶段收
  for (const name of events) document.addEventListener(name, onEvent, true)
  document.addEventListener('scroll', onScroll, true)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('resize', onResize)
  window.addEventListener('focus', onFocus)
  const offWindowFocus = onWindowFocus?.(onFocus)
  onVisibility()
  return () => {
    disposed = true
    if (timer !== undefined) clearTimeout(timer)
    if (live !== undefined) clearInterval(live)
    mutations.disconnect()
    for (const name of events) document.removeEventListener(name, onEvent, true)
    document.removeEventListener('scroll', onScroll, true)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('resize', onResize)
    window.removeEventListener('focus', onFocus)
    offWindowFocus?.()
  }
}
