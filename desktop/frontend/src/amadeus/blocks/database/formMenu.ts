/** 问卷编辑页里的小弹层:外壳由数据库给(PopShell),这里只管位置和 Esc。 */
import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'

export type FormMenu = ComponentType<{ x: number; y: number; anchorTop?: number; /** x 是弹层的右边。 */ alignEnd?: boolean; onClose: () => void; children: ReactNode }>
export interface MenuAt { x: number; y: number; anchorTop: number }
/** 弹层贴在按钮下面。 */
export const menuUnder = (el: Element): MenuAt => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 4, anchorTop: r.top - 4 } }

/** 弹层打开后焦点还在按钮上,弹层自己收不到 Esc:在这里接。正在改字的框先归它自己退出编辑。 */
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
