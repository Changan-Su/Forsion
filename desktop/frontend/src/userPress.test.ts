// @vitest-environment happy-dom
/**
 * useUserPress(lcl/components/userPress.ts):「开拍」、交文件这些按钮都靠它。同页的脚本不只能派假事件,
 * 还能从节点上 React 留下的东西里取出 props、hook 里的值和 effect 直接调:这些一样不算按。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { duringUserPress, isUserPress, useUserPress } from '@lcl/components'

let host: HTMLElement, root: Root, done: string[]
const button = () => host.querySelector('button')!
function Pay({ what }: { what: string }) {
  const press = useUserPress(() => { done.push(`${what}:${duringUserPress()}`) })
  return React.createElement('button', { ref: press, type: 'button' }, what)
}
const real = (): Event => Object.defineProperty(new MouseEvent('click', { bubbles: true }), 'isTrusted', { value: true })
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  done = []; host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(React.createElement(Pay, { what: 'a' })))
})
afterEach(async () => { try { await act(async () => root.unmount()) } catch { /* 有一条故意把 hook 调坏 */ } host.remove(); vi.unstubAllGlobals() })

/** 从节点往上,每个组件的 props、hook 里的值、effect 里能取到的函数。 */
function reachable(el: Element): Function[] {
  const out = new Set<Function>(), seen = new Set<unknown>()
  const dig = (v: unknown, depth: number): void => {
    if (typeof v === 'function') { out.add(v); return }
    if (!v || typeof v !== 'object' || v instanceof Node || seen.has(v) || depth > 8) return
    seen.add(v)
    for (const k of Object.keys(v)) if (!['return', 'child', 'sibling', 'alternate', 'stateNode', '_owner', 'type', 'elementType'].includes(k)) dig((v as Record<string, unknown>)[k], depth + 1)
  }
  let fiber = Object.entries(el).find(([k]) => k.startsWith('__reactFiber$'))![1] as { type: unknown; return: never }
  do dig(fiber, 0); while (fiber.type !== Pay && (fiber = fiber.return))
  return [...out]
}

it('真按一下跑最近一次渲染的那个;跑的时候问得到,跑完就问不到', async () => {
  await act(async () => root.render(React.createElement(Pay, { what: 'b' })))
  button().dispatchEvent(real())
  expect([done, duringUserPress()]).toEqual([['b:true'], false])
})

it('从节点上取出来的函数,空手调、拿别处的真点击重放、塞假事件,都不算按', async () => {
  const old = real(); document.body.dispatchEvent(old)
  const fake = { isTrusted: true, currentTarget: button(), timeStamp: 0, composedPath: () => [button()] }
  const reach = reachable(button())
  expect(reach.length).toBeGreaterThan(1)
  // 调坏了也算试过:有的是 hook 的 setState,之后重渲染会抛
  try { await act(async () => { for (const f of reach) for (const args of [[], [old], [fake]]) try { f(...args) } catch { /* 同上 */ } }) } catch { /* 同上 */ }
  expect(done).toEqual([])
})

it('换掉 hook 里的那个对象,等组件把处理函数交过来:交过来的跑不动,塞给另一颗按钮也不行', async () => {
  let fiber = Object.entries(button()).find(([k]) => k.startsWith('__reactFiber$'))![1] as { type: unknown; return: never; memoizedState: { memoizedState: { keep(f: () => void): void } } }
  while (fiber.type !== Pay) fiber = fiber.return
  const stolen: Array<() => void> = []
  fiber.memoizedState.memoizedState.keep = (f) => { stolen.push(f) }
  await act(async () => root.render(React.createElement(Pay, { what: 'c' })))
  expect(stolen).toHaveLength(1)
  stolen[0]()
  expect(done).toEqual([])
  // 塞给另一颗按钮,等用户真按那一颗
  const other = document.createElement('div'), second = createRoot(other)
  document.body.append(other)
  await act(async () => second.render(React.createElement(Pay, { what: 'other' })))
  const b = other.querySelector('button')!
  let at = Object.entries(b).find(([k]) => k.startsWith('__reactFiber$'))![1] as typeof fiber
  while (at.type !== Pay) at = at.return
  at.memoizedState.memoizedState.keep(stolen[0])
  b.dispatchEvent(real())
  expect(done).toEqual([])
  await act(async () => second.unmount()); other.remove()
})

it('假事件、样子像事件的对象不是真的(照着 Event 捏一个的那种,只有真浏览器里分得出)', () => {
  expect(isUserPress(new MouseEvent('click'))).toBe(false)
  expect(isUserPress({ isTrusted: true } as never)).toBe(false)
  expect(isUserPress(real())).toBe(true)
})
