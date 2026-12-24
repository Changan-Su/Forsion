// @vitest-environment happy-dom
/** mobile/src/legacyZoom.ts:旧内核上补 currentCSSZoom、把矩形乘回累计 zoom。
 *  这里没有布局,矩形由每个元素的 data-at(屏上的位置)按旧内核的口径除出来;真页面里的位置由
 *  mobile 的 `npm run e2e:oldkernel` 核对。 */
import { UI_ZOOM_EVENT } from '@lcl/engine'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Zoomed = Element & { currentCSSZoom?: number }
const native = {
  box: Element.prototype.getBoundingClientRect, boxes: Element.prototype.getClientRects,
  rangeBox: Range.prototype.getBoundingClientRect, rangeBoxes: Range.prototype.getClientRects,
  visible: Element.prototype.checkVisibility, style: window.getComputedStyle,
}
let reads = 0
const own = (el: Element): number => Number((el as HTMLElement).dataset?.zoom) || 1
const total = (el: Element | null): number => {
  let z = 1
  for (let e = el; e; e = e.parentElement ?? (e.getRootNode() as ShadowRoot).host ?? null) z *= own(e)
  return z
}
/** 屏上 left = data-at,宽高 100×20;`divided` = 旧口径。 */
function kernel(divided: boolean): void {
  const at = (el: Element): DOMRect => {
    const probe = (el as HTMLElement).style.width === '10px'
    const z = divided ? (probe ? 2 : total(el)) : 1
    const left = Number((el as HTMLElement).dataset?.at) || 0
    return new DOMRect(left / z, left / z, (probe ? 20 : 100) / z, 20 / z)
  }
  const list = (r: DOMRect): DOMRectList => Object.assign([r], { item: () => r }) as unknown as DOMRectList
  Element.prototype.getBoundingClientRect = function () { return at(this) }
  Element.prototype.getClientRects = function () { return (this as HTMLElement).style.display === 'none' ? [] as unknown as DOMRectList : list(at(this)) }
  const of = (r: Range): Element => (r.startContainer.childNodes[r.startOffset] as Element | undefined) ?? r.startContainer.parentElement!
  Range.prototype.getBoundingClientRect = function () { return at(of(this)) }
  Range.prototype.getClientRects = function () { return list(at(of(this))) }
}
const load = async (): Promise<boolean> => {
  vi.resetModules()
  await import('../../../mobile/src/legacyZoom')
  return 'currentCSSZoom' in Element.prototype
}

beforeEach(() => {
  reads = 0
  Element.prototype.checkVisibility = function () { return (this as HTMLElement).style.display !== 'none' }
  window.getComputedStyle = ((el: Element) => { reads++; return { zoom: String(own(el)) } }) as typeof window.getComputedStyle
  globalThis.getComputedStyle = window.getComputedStyle
  document.body.dataset.zoom = '1.15'
  document.body.innerHTML = `<main data-zoom="1.15"><p id="a" data-at="230">text</p><p id="b" data-at="46"></p></main><i id="c" data-at="115"></i>`
})
afterEach(() => {
  delete (Element.prototype as Zoomed).currentCSSZoom
  Object.assign(Element.prototype, { getBoundingClientRect: native.box, getClientRects: native.boxes, checkVisibility: native.visible })
  Object.assign(Range.prototype, { getBoundingClientRect: native.rangeBox, getClientRects: native.rangeBoxes })
  window.getComputedStyle = native.style
  globalThis.getComputedStyle = native.style
})
const $ = (id: string): Zoomed & HTMLElement => document.getElementById(id)!

it('gives rectangles in screen px on a kernel that divides them by the zoom', async () => {
  kernel(true)
  expect($('a').getBoundingClientRect().left).toBeCloseTo(230 / 1.3225)
  expect(await load()).toBe(true)
  expect($('a').currentCSSZoom).toBeCloseTo(1.3225)
  expect($('c').currentCSSZoom).toBeCloseTo(1.15)
  for (const [id, left] of [['a', 230], ['b', 46], ['c', 115]] as const) {
    const r = $(id).getBoundingClientRect()
    expect([r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100)).toEqual([left, left, 100, 20])
    const l = $(id).getClientRects()
    expect([l.length, l[0].left, l.item(0)!.right, l.item(1)].map((n) => (n === null ? n : Math.round(n)))).toEqual([1, left, left + 100, null])
  }
})

it('scales a Range by the element its first node is in', async () => {
  kernel(true)
  await load()
  const range = document.createRange()
  range.selectNodeContents($('a').firstChild!)
  expect(range.getBoundingClientRect().left).toBeCloseTo(230)
  range.selectNode($('b')) // the container is <main>, the rectangle is the paragraph's
  expect(range.getClientRects()[0].left).toBeCloseTo(46)
})

it('counts the zoom above a shadow root', async () => {
  kernel(true)
  await load()
  const inner = document.createElement('b')
  inner.dataset.at = '92'
  $('b').attachShadow({ mode: 'open' }).append(inner)
  expect((inner as Zoomed).currentCSSZoom).toBeCloseTo(1.3225)
  expect(inner.getBoundingClientRect().left).toBeCloseTo(92)
  const range = document.createRange() // starts in the shadow root itself, not in an element
  range.selectNode(inner)
  expect(range.getBoundingClientRect().left).toBeCloseTo(92)
})

it('follows a move to another parent, a change of the UI zoom, and showing an element, within one task', async () => {
  kernel(true)
  await load()
  const el = $('a')
  expect(el.currentCSSZoom).toBeCloseTo(1.3225)
  document.body.append(el)
  expect(el.currentCSSZoom).toBeCloseTo(1.15)
  expect(el.getBoundingClientRect().left).toBeCloseTo(230)
  el.style.display = 'none'
  expect(el.currentCSSZoom).toBe(1)
  el.style.display = ''
  expect(el.currentCSSZoom).toBeCloseTo(1.15)
  document.body.dataset.zoom = '1.5'
  window.dispatchEvent(new Event(UI_ZOOM_EVENT))
  expect(el.currentCSSZoom).toBeCloseTo(1.5)
  expect(el.getBoundingClientRect().left).toBeCloseTo(230)
})

it('reads each zoom once per task, and again in the next one', async () => {
  kernel(true)
  await load()
  await Promise.resolve()
  reads = 0
  for (let i = 0; i < 50; i++) { $('a').getBoundingClientRect(); $('b').getBoundingClientRect() }
  expect(reads).toBe(5) // a, b, main, body, html
  await new Promise((r) => setTimeout(r))
  document.body.dataset.zoom = '2' // no event: a style sheet did it
  expect($('c').currentCSSZoom).toBe(2)
})

it('only adds the property when the rectangles are in screen px already', async () => {
  kernel(false)
  const box = Element.prototype.getBoundingClientRect
  expect(await load()).toBe(true)
  expect(Element.prototype.getBoundingClientRect).toBe(box)
  expect($('a').currentCSSZoom).toBeCloseTo(1.3225)
  expect($('a').getBoundingClientRect().left).toBe(230)
})

it('leaves a kernel with the property alone', async () => {
  kernel(false)
  Object.defineProperty(Element.prototype, 'currentCSSZoom', { configurable: true, get: () => 7 })
  const box = Element.prototype.getBoundingClientRect
  await load()
  expect(Element.prototype.getBoundingClientRect).toBe(box)
  expect($('a').currentCSSZoom).toBe(7)
})
