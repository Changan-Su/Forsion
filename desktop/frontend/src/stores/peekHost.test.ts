// 动态浮层里的会话条目找迷你小窗的挂点(随用随走第 6 项):只认登记过、还在页面上、量得到尺寸的聊天;
// 藏起来的(别的 Space)、摘掉的、注销的都不算,都没有就 null(调用方照旧整页)。分屏取最后登记的那块。
import { expect, it } from 'vitest'
import { registerPeekHost, visiblePeekHost } from './childChatStore'

const node = (connected: boolean, visible: boolean) => ({ isConnected: connected, getClientRects: () => ({ length: visible ? 1 : 0 }) }) as unknown as HTMLElement

it('picks only a registered chat that is on the page and visible', () => {
  expect(visiblePeekHost()).toBeNull()
  const offA = registerPeekHost(node(true, false), 'hidden-space')
  const offB = registerPeekHost(node(false, true), 'detached')
  expect(visiblePeekHost()).toBeNull()
  const offC = registerPeekHost(node(true, true), 'left')
  const offD = registerPeekHost(node(true, true), 'right')
  expect(visiblePeekHost()).toBe('right')
  offD()
  expect(visiblePeekHost()).toBe('left')
  offC(); offA(); offB()
  expect(visiblePeekHost()).toBeNull()
})

it('a stale unregister does not drop a newer registration of the same element', () => {
  const el = node(true, true)
  const old = registerPeekHost(el, 'a')
  const off = registerPeekHost(el, 'b')
  old()
  expect(visiblePeekHost()).toBe('b')
  off()
  expect(visiblePeekHost()).toBeNull()
})
