/** 让 128 以前的 Chrome 内核也按现行标准报矩形。
 *
 *  手机页面有 CSS zoom(`body` 1.15,左侧列表里再叠 1.15)。现行标准(Chrome 128 起、Firefox、当前 WebKit)下,
 *  getBoundingClientRect / getClientRects 给屏上的位置,和 clientX、innerWidth、elementFromPoint 同一个单位;更早的内核
 *  给的是「屏上的位置 ÷ 该元素的累计 zoom」,而且没有 `currentCSSZoom`。渲染层和插件都按现行标准换算,在旧内核上占满
 *  窗口的弹窗会宽出 15%,贴右边、贴下边的菜单会出屏。系统 WebView 由手机厂商更新,低于 128 的安卓机不少。
 *
 *  这里在旧内核上补上 `currentCSSZoom`,并把 Element 和 Range 的矩形乘回累计 zoom。是不是旧口径用一个带 zoom 的元素
 *  实测,不看版本号;现行内核上什么都不改。
 *
 *  - 必须最先执行:`windowEntry.ts` 的第一条 import。本文件因此不能 import 应用代码。
 *  - 页面里的插件看到的也是现行口径。判断内核新旧一律看 `'currentCSSZoom' in Element.prototype`,别再各自乘一遍 zoom。
 *  - 没改的接口:IntersectionObserver 条目里的矩形在旧内核上仍是除过 zoom 的,要用位置就现量元素。
 *  - Range 按起点所在的元素取 zoom:起点和终点落在不同 zoom 里的 Range,后半段不准。 */

/** 与 lcl/engine/menuAnchor.tsx 的 UI_ZOOM_EVENT 同值(desktop/frontend/src/mobileLegacyZoom.test.ts 核对)。 */
const ZOOM_CHANGED = 'forsion:uizoom'

/** 元素自己的 zoom,只在当前这段同步代码里有效:读一次要取一遍计算样式,一次布局里几百个元素共用同一串祖先。
 *  只存「自己的」不存累计值,换了父节点不用作废 —— 祖先链每次现走。同一段同步代码里改了 zoom 又马上量,要派发 ZOOM_CHANGED。 */
let own = new WeakMap<Element, number>()
let filled = false
const forget = (): void => { own = new WeakMap(); filled = false }

function ownZoom(el: Element): number {
  const known = own.get(el)
  if (known !== undefined) return known
  const zoom = Number.parseFloat(getComputedStyle(el).zoom) || 1
  if (!el.isConnected) return zoom // 还没挂上的元素没有计算样式,挂上后要重读
  own.set(el, zoom)
  if (!filled) { filled = true; queueMicrotask(forget) }
  return zoom
}

/** 包着这个节点的元素;在 Shadow DOM 顶层就是宿主。 */
const above = (node: Node): Element | null => {
  if (node.parentElement) return node.parentElement
  const root = node.getRootNode()
  return root !== node && root instanceof ShadowRoot ? root.host : null
}

function totalZoom(el: Element): number {
  let zoom = 1
  for (let e: Element | null = el; e; e = above(e)) zoom *= ownZoom(e)
  return zoom
}

/** Range 里第一个节点所在的元素。 */
function rangeElement(range: Range): Element | null {
  const first = range.startContainer.childNodes[range.startOffset] ?? range.startContainer
  return first instanceof Element ? first : above(first)
}

type Measured = Pick<Element, 'getBoundingClientRect' | 'getClientRects'>

function scaleRects<T extends Measured>(proto: T, elementOf: (target: T) => Element | null): void {
  const box = proto.getBoundingClientRect
  const boxes = proto.getClientRects
  const scaled = (r: DOMRect, zoom: number): DOMRect => new DOMRect(r.x * zoom, r.y * zoom, r.width * zoom, r.height * zoom)
  proto.getBoundingClientRect = function (this: T) {
    const r = box.call(this)
    if (!r.width && !r.height && !r.x && !r.y) return r
    const el = elementOf(this)
    const zoom = el ? totalZoom(el) : 1
    return zoom === 1 ? r : scaled(r, zoom)
  }
  proto.getClientRects = function (this: T) {
    const list = boxes.call(this)
    if (!list.length) return list
    const el = elementOf(this)
    const zoom = el ? totalZoom(el) : 1
    if (zoom === 1) return list
    const out = Array.from(list, (r) => scaled(r, zoom))
    return Object.assign(out, { item: (i: number) => out[i] ?? null }) as unknown as DOMRectList
  }
}

/** 没有 `currentCSSZoom` 的内核才动手;返回动没动。 */
export function installLegacyZoom(): boolean {
  // DOM 类型里已有这个属性,不转成 object 的话 TS 会把后面的 Element.prototype 收窄成 never
  if ('currentCSSZoom' in (Element.prototype as object)) return false
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;width:10px;height:0;zoom:2'
  document.documentElement.appendChild(probe)
  const divided = Math.abs(probe.getBoundingClientRect().width - 10) < 1 // 现行口径是 20
  probe.remove()
  const boxes = Element.prototype.getClientRects
  Object.defineProperty(Element.prototype, 'currentCSSZoom', {
    configurable: true,
    enumerable: true,
    get(this: Element) {
      // 没在渲染的元素按标准返回 1。checkVisibility(Chrome 105)不触发布局;它把 content-visibility: hidden 里面的
      // 也算看不见,那些元素仍有矩形、仍按标准给累计值
      const rendered = this.checkVisibility?.() || boxes.call(this).length > 0
      return rendered ? totalZoom(this) : 1
    },
  })
  if (divided) {
    scaleRects(Element.prototype, (el) => el)
    scaleRects(Range.prototype, rangeElement)
  }
  window.addEventListener(ZOOM_CHANGED, forget, true)
  return true
}

installLegacyZoom()
