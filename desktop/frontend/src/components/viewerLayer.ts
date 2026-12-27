/** 看图器开着时的根元素。看图器自己是一个 React 根,不进 Root / MobileRoot,通知要盖在它上面就得挂进它里面
 *  (层级规矩:「从谁里面开就盖在谁上」,不靠比 z-index)。看图器登记,NotificationHost 读。 */
import { useSyncExternalStore } from 'react'

let layer: HTMLElement | null = null
const subs = new Set<() => void>()

export function setViewerLayer(el: HTMLElement | null): void {
  if (el === layer) return
  layer = el
  for (const fn of [...subs]) fn()
}

export function useViewerLayer(): HTMLElement | null {
  return useSyncExternalStore((fn) => { subs.add(fn); return () => { subs.delete(fn) } }, () => layer, () => null)
}
