/** 测试用:按真鼠标的顺序派一整套事件。只调 `.click()` 等于跳过「先选中」这一步。 */
import { act } from 'react'

export const pressCell = (el: Element, init: MouseEventInit & { pointerType?: string } = {}): Promise<void> => act(async () => {
  const at = { bubbles: true, cancelable: true, button: 0, ...init }
  el.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', ...at }))
  const down = new MouseEvent('mousedown', at)
  el.dispatchEvent(down)
  if (!down.defaultPrevented) (el as HTMLElement).focus?.()
  document.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse', ...at }))
  el.dispatchEvent(new MouseEvent('mouseup', at))
  el.dispatchEvent(new MouseEvent('click', at))
  await new Promise((r) => requestAnimationFrame(() => r(undefined)))
})
