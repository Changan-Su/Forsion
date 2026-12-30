import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** `.amx-db-pop` 的 portal 落点。宿主容器带 `container-type`(插件面板就是)时,`position:fixed` 的包含块
 *  变成那个容器 —— 弹层会锚到面板而不是视口,还被面板的 overflow 裁掉。给了落点就整个弹层壳(遮罩 + 浮层)
 *  一起 portal 出去:**只搬浮层不搬遮罩**的话,「点面板外面」关不掉菜单。
 *  ⚠️ 点外关闭走的是遮罩的 React onMouseDown —— 合成事件穿 portal 照常冒泡到 DbTable,所以 portal 之后
 *  「点弹层里面」仍被 stopPropagation 挡住,不会被当成外面。 */
export const PopHostCtx = createContext<HTMLElement | null>(null)
export function PopLayer({ children }: { children: ReactNode }): ReactNode {
  const host = useContext(PopHostCtx)
  return host ? createPortal(children, host) : children
}
