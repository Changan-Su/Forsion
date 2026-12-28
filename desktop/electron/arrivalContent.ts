/**
 * 从「个人」或组织那边切过来、窗口还从没露过面:开屏图让位,工作区画出来了才显示窗口。
 * 等的人在另一个窗口里看着「正在打开」,不用再看一遍开屏图。平常自己打开的那次不经过这里,开屏图照旧。
 * 等到时限(main.ts 给)还没画好也显示,那时开屏图还在,画好了再撤。
 *
 *   主进程 createArrivalContent:每个主窗一份。wait() = 有人要切过来,等页面说内容好了。
 *   preload  revealContent:收到以后等工作区画好、撤掉开屏图、回报。
 */
export interface ArrivalContent {
  /** preload 每次载入页面来问一次:有人要切过来才兑现。窗口露过面以后再载入,开屏图照平常放。 */
  handedOver(): Promise<void>
  /** 页面回报:开屏图撤了,内容画好了。 */
  ready(): void
  /** 窗口露过面了:以后都不用等。 */
  seen(): void
  /** 有人要切过来:等内容,到 limit 为止。 */
  wait(limit: Promise<unknown>): Promise<void>
}
export function createArrivalContent(): ArrivalContent {
  let ask = (): void => {}
  const asked = new Promise<void>((r) => { ask = r })
  let done = (): void => {}
  const content = new Promise<void>((r) => { done = r })
  let shown = false
  return {
    handedOver: () => (shown ? new Promise(() => {}) : asked),
    ready: () => done(),
    seen: () => { shown = true },
    async wait(limit) {
      if (shown) return
      ask()
      await Promise.race([content, limit])
    },
  }
}

const POLL_MS = 40
/** 登录页、出错页没有工作区:根节点有内容这么久了还没有工作区,就照现在的样子显示。 */
const NO_SHELL_MS = 1_500
/** 没显示过的窗口不一定出帧:等两帧,但不超过这么久。 */
const FRAMES_MS = 100

export function revealContent(handedOver: Promise<unknown>, ready: () => void, doc: Document = document): void {
  void handedOver.then(() => {
    let painted = 0
    const look = (): void => {
      const root = doc.getElementById('root')
      if (root?.firstElementChild && !painted) painted = Date.now()
      const shell = !!root?.querySelector('.dv-render-overlay[data-lcl-visible="true"] > .dv-react-part > *')
      if (!shell && (!painted || Date.now() - painted < NO_SHELL_MS)) { setTimeout(look, POLL_MS); return }
      doc.getElementById('tangu-splash')?.remove()
      let told = false
      const tell = (): void => { if (!told) { told = true; ready() } }
      requestAnimationFrame(() => requestAnimationFrame(tell))
      setTimeout(tell, FRAMES_MS)
    }
    look()
  }, () => {})
}
