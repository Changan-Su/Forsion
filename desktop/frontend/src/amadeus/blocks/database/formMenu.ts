/** 问卷编辑页里的小弹层:外壳由数据库给(PopShell),这里只管位置和 Esc。 */
import { useEffect, useRef, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'

export type FormMenu = ComponentType<{ x: number; y: number; anchorTop?: number; /** x 是弹层的右边。 */ alignEnd?: boolean; onClose: () => void; children: ReactNode }>
export interface MenuAt { x: number; y: number; anchorTop: number }
/** 弹层贴在按钮下面。 */
export const menuUnder = (el: Element): MenuAt => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4, anchorTop: r.top - 4 } }

/** 菜单打开时把焦点放到当前选着的那一项,没有就放第一项。给菜单容器当 ref 用;函数不能写在组件里,否则每次重画都抢一次焦点。 */
export const focusMenu = (el: HTMLElement | null): void => {
  if (el && !el.contains(document.activeElement)) (el.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ?? el.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true })
}
/** 菜单里上下方向键换一项,Home / End 到头尾。Esc 由 useMenuEsc 接。 */
export function menuKeys(e: ReactKeyboardEvent<HTMLElement>): void {
  if (e.nativeEvent.isComposing) return
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')], at = items.indexOf(document.activeElement as HTMLElement)
  const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? (at < 0 ? -1 : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null
  if (to === null || !items.length) return
  e.preventDefault()
  const next = items[(to + items.length) % items.length]
  next.focus({ preventScroll: true })
  next.scrollIntoView({ block: 'nearest' })
}
/** 刚点的按钮跟着这次改动消失了:焦点交给旁边的一个,不然键盘要从头走。焦点还在别处就不动。 */
export const refocus = (find: () => HTMLElement | null | undefined): void => {
  requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) find()?.focus({ preventScroll: true }) })
}

/** 弹层开着时按 Esc 就关,不管焦点还在按钮上还是进了菜单:在 document 上先接,外面的题目才不会跟着取消选中。
 *  弹层里正在改字的框例外,Esc 先归它自己退出编辑。 */
export function useMenuEsc(open: boolean, close: () => void): void {
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || (e.target as Element | null)?.closest?.('.amx-db-popwrap :is(input, textarea, select)')) return
      e.preventDefault(); e.stopPropagation()
      latest.current()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [open])
}
