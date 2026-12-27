/** 文本格的编辑框:跟着内容长高,一行放不下时也能看全。表格里它盖在原来的格子上展开,不推动别的行。 */
import { useLayoutEffect, useState, type Ref, type TextareaHTMLAttributes } from 'react'
import './longTextInput.css'

/** 表格的滚动区会裁掉伸出底边的部分:上面放得下就往上展开,放不下(只有一两行的表)就把滚动区临时撑高。 */
function keepInView(el: HTMLElement, scroller: HTMLElement): void {
  el.removeAttribute('data-up')
  scroller.style.paddingBottom = ''
  if (!('long' in el.dataset)) return
  const box = el.getBoundingClientRect(), host = scroller.getBoundingClientRect(), over = box.bottom - host.bottom
  if (over <= 0 || !box.height) return
  const cell = el.closest('.amx-db-cell')?.getBoundingClientRect(), head = scroller.querySelector('.amx-db-hrow')?.getBoundingClientRect()
  if (cell && cell.bottom - box.height >= Math.max(host.top, head?.bottom ?? 0)) { el.dataset.up = ''; return }
  // 矩形带界面缩放,样式里的长度不带。
  scroller.style.paddingBottom = `${Math.ceil(over * el.offsetHeight / box.height) + 8}px`
}

export function LongTextInput({ ref, value, ...props }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value'> & { ref: Ref<HTMLTextAreaElement>; value: string }) {
  const [el, setEl] = useState<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    if (!el) return
    const fit = (): void => {
      el.removeAttribute('data-long')
      el.style.height = 'auto'
      const line = parseFloat(getComputedStyle(el).lineHeight) || 20
      if (el.scrollHeight - el.clientHeight > 1 || el.scrollHeight > line * 2) el.dataset.long = ''
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
    }
    fit()
    const scroller = el.closest<HTMLElement>('.amx-db-scroll')
    if (scroller) keepInView(el, scroller)
  }, [el, value])
  useLayoutEffect(() => {
    const scroller = el?.closest<HTMLElement>('.amx-db-scroll')
    return () => { if (scroller) scroller.style.paddingBottom = '' }
  }, [el])
  useLayoutEffect(() => { el?.setSelectionRange(el.value.length, el.value.length) }, [el])
  return <textarea {...props} rows={1} value={value} className="amx-db-input amx-db-longtext"
    ref={(node) => { setEl(node); if (typeof ref === 'function') ref(node); else if (ref) ref.current = node }} />
}
