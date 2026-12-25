/**
 * 只认真人按下去的那一下。插件和宿主在同一个页面里,`button.click()`、自己造的事件、从节点上取出 React 的 onClick 直接调,
 * 都能「点」到宿主的按钮;会花钱或会放宽权限的按钮用这里的写法,那几种一律不算。
 *
 * 监听挂在原生事件上,不走 React 的 onClick:React 把处理函数留在 DOM 节点上,同页脚本能取出来、塞一个假事件直接调。
 * 键盘按出来的点击(空格)浏览器也标成真的。
 */
import { useCallback, useEffect, useRef } from 'react'

export const isUserPress = (event: Event): boolean => event instanceof Event && event.isTrusted

/** 挂在按钮的 ref 上;handler 总是最近一次渲染的那个。 */
export function useUserPress(handler: () => void): (el: HTMLElement | null) => void {
  const latest = useRef(handler)
  useEffect(() => { latest.current = handler })
  const at = useRef<HTMLElement | null>(null)
  const listen = useRef((event: Event) => { if (isUserPress(event)) latest.current() })
  return useCallback((el) => {
    at.current?.removeEventListener('click', listen.current)
    at.current = el
    el?.addEventListener('click', listen.current)
  }, [])
}
