/** 文本格的编辑框:跟着内容长高,一行放不下时也能看全。表格里它盖在原来的格子上展开,不推动别的行。 */
import { useLayoutEffect, useState, type Ref, type TextareaHTMLAttributes } from 'react'
import './longTextInput.css'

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
  }, [el, value])
  useLayoutEffect(() => { el?.setSelectionRange(el.value.length, el.value.length) }, [el])
  return <textarea {...props} rows={1} value={value} className="amx-db-input amx-db-longtext"
    ref={(node) => { setEl(node); if (typeof ref === 'function') ref(node); else if (ref) ref.current = node }} />
}
