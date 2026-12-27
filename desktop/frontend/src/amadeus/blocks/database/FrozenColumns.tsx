/** 冻结列:横向滚动时前几列留在左边。只在滚动容器里放一段样式,行和格子的结构不动。
 *  每一行各自是一个 grid,留在左边要知道前面几列一共多宽,列宽又可能是弹性的,所以量表头。 */
import { useId, useLayoutEffect, useRef, useState } from 'react'
import './frozenColumns.css'

/** 冻住的部分至少给后面的列留这么宽,否则没有地方滚。 */
const ROOM = 140

/** 往上找第一个铺了底色的祖先:表格自己是透明的,冻住的格子要盖住底下滚过去的字。 */
function surfaceOf(el: HTMLElement | null): string {
  for (let p = el; p; p = p.parentElement) {
    const color = getComputedStyle(p).backgroundColor
    if (color && color !== 'transparent' && !/^rgba\(.*, 0\)$/.test(color)) return color
  }
  return 'var(--bg)'
}

export function FrozenColumns({ count, layout }: { /** 冻住几列(不含行首的把手)。 */ count: number; /** 列宽变了就重量。 */ layout: string }) {
  const id = useId().replace(/[^\w-]/g, '')
  const style = useRef<HTMLStyleElement>(null)
  const [at, setAt] = useState<{ lefts: number[]; width: number; bg: string } | null>(null)
  useLayoutEffect(() => {
    const host = style.current?.parentElement, head = host?.querySelector<HTMLElement>(':scope > .amx-db-hrow')
    if (!host || !head) return
    const measure = (): void => {
      const cells = [...head.children].slice(0, count + 1) as HTMLElement[]
      let left = 0
      const lefts = cells.map((c) => { const x = left; left += c.offsetWidth; return x })
      const next = left + ROOM > host.clientWidth ? null : { lefts, width: left, bg: surfaceOf(host) }
      setAt((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next))
    }
    measure()
    host.dataset.freeze = id
    const size = new ResizeObserver(measure), theme = new MutationObserver(measure)
    size.observe(host); size.observe(head)
    theme.observe(document.documentElement, { attributes: true })
    return () => { size.disconnect(); theme.disconnect(); delete host.dataset.freeze }
  }, [count, layout, id])
  const row = `.amx-db-scroll[data-freeze="${id}"] .amx-db-row`
  // 键盘走到右边的格子时,滚动位置要让开冻住的那几列;当前格自己是 z-index 1,冻住的压在它上面
  const css = at && `@media (min-width: 641px) {
.amx-db-scroll[data-freeze="${id}"] { scroll-padding-left: ${at.width}px; }
${row} > :nth-child(-n + ${count + 1}) { position: sticky; z-index: 2; background: linear-gradient(var(--fz-row, transparent) 0 0) ${at.bg}; }
${row} > :nth-child(-n + ${count + 1}):has(.amx-db-popwrap) { z-index: 3; }
${row} > :nth-child(${count + 1}) { box-shadow: 1px 0 0 var(--border); } /* shadow-contract: effect, a 1px line at the edge of the frozen block */
${at.lefts.map((x, i) => `${row} > :nth-child(${i + 1}) { left: ${x}px; }`).join('\n')}
}`
  return <style ref={style}>{css}</style>
}
