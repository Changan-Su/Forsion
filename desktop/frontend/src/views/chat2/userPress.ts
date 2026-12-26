/**
 * 只认真人按下去的那一下。插件和宿主在同一个页面里,`button.click()`、自己造的事件、从节点上取出 React 的 onClick 直接调,
 * 都能「点」到宿主的按钮;会花钱或会放宽权限的按钮用这里的写法,那几种一律不算。
 *
 * 监听挂在原生事件上,不走 React 的 onClick:React 把处理函数留在 DOM 节点上,同页脚本能取出来、塞一个假事件直接调。
 * 键盘按出来的点击(空格)浏览器也标成真的。
 *
 * 真的点击也可能不是冲着这颗按钮来的:别处放一个 `<label for>` 指着它,点那行字按钮就收到一次真点击;脚本把焦点挪过来,用户正好按空格也是。
 * 所以还要看点击之前的那一下(按下 / 松开鼠标、按键)是不是落在按钮上,焦点是不是用户自己挪来的(Tab 或点击)。
 * 没有「之前那一下」的照收:读屏软件按按钮时页面收不到鼠标和按键。按钮被改了样子、盖住、藏起来,这里认不出来。
 */
import { useCallback, useEffect, useRef } from 'react'

export const isUserPress = (event: Event): boolean => event instanceof Event && event.isTrusted

interface Input { path: EventTarget[]; key: string; at: number }
/** 最近一次真的按下 / 松开鼠标(手指),或按了空格、回车、Tab。 */
let last: Input | null = null
const NEAR_MS = 1000
if (typeof window !== 'undefined') {
  const note = (e: Event): void => {
    const key = e instanceof KeyboardEvent ? e.key : ''
    if (e.isTrusted && ['', ' ', 'Enter', 'Tab'].includes(key)) last = { path: e.composedPath(), key, at: e.timeStamp }
  }
  for (const type of ['pointerdown', 'pointerup', 'keydown', 'keyup']) window.addEventListener(type, note, { capture: true, passive: true }) // 最先听到,页面里别的脚本拦不住
}
const justBefore = (event: Event): Input | null => (last && event.timeStamp - last.at < NEAR_MS ? last : null)

/** 挂在按钮的 ref 上;handler 总是最近一次渲染的那个。 */
export function useUserPress(handler: () => void): (el: HTMLElement | null) => void {
  const latest = useRef(handler)
  useEffect(() => { latest.current = handler })
  const at = useRef<HTMLElement | null>(null)
  const focus = useRef({ byUser: false, away: false }) // away = 整个窗口失去焦点,按钮还是当前那个;回来时不算重新得到焦点
  const listen = useRef((event: Event) => {
    const el = at.current, before = justBefore(event)
    if (!el || !isUserPress(event)) return
    if (before && (!before.path.includes(el) || (before.key && !focus.current.byUser))) return
    latest.current()
  })
  const onFocus = useRef((event: Event) => {
    const before = justBefore(event)
    if (!focus.current.away) focus.current.byUser = !!before && (before.key === 'Tab' || before.path.includes(at.current!))
    focus.current.away = false
  })
  const onBlur = useRef(() => { focus.current.away = !!at.current && at.current.ownerDocument.activeElement === at.current })
  return useCallback((el) => {
    const each = (what: 'addEventListener' | 'removeEventListener'): void => {
      at.current?.[what]('click', listen.current); at.current?.[what]('focus', onFocus.current); at.current?.[what]('blur', onBlur.current)
    }
    each('removeEventListener')
    at.current = el
    focus.current = { byUser: false, away: false }
    each('addEventListener')
  }, [])
}
