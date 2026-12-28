// @vitest-environment happy-dom
// 动态浮层里的会话条目找迷你小窗的挂点(随用随走第 6 项):只认登记过、还在页面上、量得到尺寸的聊天;
// 藏起来的(别的 Space)、摘掉的、零尺寸的、注销的都不算,都没有就 null(调用方照旧整页)。
// 分屏取最近被点过 / 聚焦过的那块;同一节点登记两次,旧的注销不摘掉新的。
import { afterEach, expect, it } from 'vitest'
import { registerPeekHost, visiblePeekHost, visiblePeekHosts } from './childChatStore'

const offs: Array<() => void> = []
afterEach(() => { while (offs.length) offs.pop()!(); document.body.replaceChildren() })
const node = (visible: boolean, attached = true) => {
  const el = document.createElement('div')
  if (attached) document.body.append(el)
  el.getClientRects = () => ({ length: visible ? 1 : 0 }) as DOMRectList
  el.getBoundingClientRect = () => ({ width: visible ? 400 : 0, height: visible ? 300 : 0 }) as DOMRect
  return el
}
const reg = (el: HTMLElement, id: string) => { const off = registerPeekHost(el, id); offs.push(off); return off }

it('picks only a registered chat that is on the page and has a size', () => {
  expect(visiblePeekHost()).toBeNull()
  reg(node(false), 'hidden-space')
  reg(node(true, false), 'detached')
  expect(visiblePeekHost()).toBeNull()
  reg(node(true), 'left')
  const offRight = reg(node(true), 'right')
  expect(visiblePeekHosts()).toEqual(['left', 'right'])
  offRight()
  expect(visiblePeekHost()).toBe('left')
})

it('in a split, the chat clicked or focused last wins', () => {
  const left = node(true), right = node(true)
  reg(left, 'left'); reg(right, 'right')
  expect(visiblePeekHost()).toBe('right')
  left.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  expect(visiblePeekHost()).toBe('left')
  right.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  expect(visiblePeekHost()).toBe('right')
})

it('a stale unregister does not drop a newer registration of the same element', () => {
  const el = node(true)
  const old = reg(el, 'a')
  reg(el, 'a')
  old()
  expect(visiblePeekHost()).toBe('a')
})
