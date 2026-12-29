/**
 * 视口锚定浮层的唯一真源(右键菜单 / slash 菜单 / 补全 / 弹出层 / sash 刻度…)。
 *
 * 【为什么必须有这个文件】所有这类浮层都是 `position: fixed` + 视口坐标(clientX/clientY、
 * getBoundingClientRect、ProseMirror coordsAtPos)。但**祖先的 CSS zoom 会把 fixed 的 left/top
 * 再乘一遍** —— 实测 body{zoom:1.5} 下 `left:100px` 落在视口 150px 处,而 `offsetWidth` 仍是未缩放
 * 的局部 px(rect.width 才是 ×1.5 的视口 px)。于是浮层「离视口原点越远偏得越多」,肉眼就是
 * 「菜单和鼠标/光标明显对不上」。Forsion 的 zoom 常年非 1:uiZoom 网页端 1.1 / 触屏 1.15、
 * singleColumn 的 .mini-shell .mb-main 0.85。桌面 Electron 默认 1 → 开发机上完全看不见。
 *
 * 【定则】视口坐标 x 要落地 → 写 `left: x / 元素自身的 currentCSSZoom`;跟视口尺寸比大小前,
 * 局部 px 先 `× zoom`。别自己再写一遍,一律走这里。仪器:`npm run check:overlay`;纵向出界(矮窗口翻面 / 封顶 / 搜索框钉住)
 * 是 `npm run check:menuedge`。
 *
 * 【选哪个】React 里、按坐标开(右键、光标)→ `<OverlayAt>` / `useClampedMenu`;
 * 贴着一个元素开、浮层不归 React 管(原生 popover、命令式 DOM)→ `followAnchor`;
 * CSS 已定位(贴按钮 `bottom|top: 100%`)→ `useEdgeNudge`(横向推回 + 纵向翻面 / 封顶,11-17 起)。在别处直接拿 `innerHeight` 算浮层位置会被
 * `overlayPlacement.guard.test.ts` 拦下(那份名单里是存量,只减不增)。
 */
import React, { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import type { TextAnchor } from './textAnchor'

/** 端级 UI 缩放变更事件:改 zoom 不会触发 window.resize,浮层收不到通知就会停在按旧 zoom 算的位置。
 *  由 app 的 uiZoom.apply() 派发(引擎不反向依赖 app,只约定事件名)。 */
export const UI_ZOOM_EVENT = 'forsion:uizoom'

// Native list-first navigation retains the dock inset for its off-screen list.
// Body portals cannot inherit the detail pane's --mb-bottom override.
export function dockIsHidden(doc: Document) {
  return !!doc.body.style.getPropertyValue('--nc-bottom') &&
    !!doc.querySelector('.mb-shell[data-native-chrome][data-list-first][data-nav="detail"]')
}

// getBoundingClientRect uses layout viewport coordinates. A keyboard or pinch
// zoom can move and shrink the visible rectangle without resizing the window.
export function visibleMenuRect() {
  const vv = window.visualViewport
  const css = getComputedStyle(document.body)
  const inset = (key: string) => parseFloat(css.getPropertyValue(key)) || 0
  return menuViewport(window.innerWidth, window.innerHeight, vv, {
    left: inset('--menu-safe-left'), right: inset('--menu-safe-right'),
    top: Math.max(inset('--menu-safe-top'), inset('--nc-top')),
    bottom: Math.max(inset('--menu-safe-bottom'), dockIsHidden(document) ? 0 : inset('--nc-bottom')),
  })
}

export function menuViewport(width: number, height: number,
  vv: Pick<VisualViewport, 'offsetTop' | 'offsetLeft' | 'width' | 'height'> | null,
  insets: { left: number; top: number; right: number; bottom: number },
) {
  const x = vv?.offsetLeft ?? 0, y = vv?.offsetTop ?? 0
  const left = Math.max(x, insets.left), top = Math.max(y, insets.top)
  const right = Math.max(left, Math.min(width - insets.right, x + (vv?.width ?? width)))
  const bottom = Math.max(top, Math.min(height - insets.bottom, y + (vv?.height ?? height)))
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

function watchViewport(resize: () => void, scroll = resize) {
  const vv = window.visualViewport
  vv?.addEventListener('resize', resize)
  vv?.addEventListener('scroll', scroll)
  return () => {
    vv?.removeEventListener('resize', resize)
    vv?.removeEventListener('scroll', scroll)
  }
}

/** 元素的累计 CSS zoom(自身 + 全部祖先)。浮层自己不设 zoom,故 = 祖先累计缩放。 */
export function zoomOf(el: Element | null | undefined): number {
  return (el as (Element & { currentCSSZoom?: number }) | null | undefined)?.currentCSSZoom || 1
}

/** clampMenu / useClampedMenu / OverlayAt 共用的落位选项。 */
export interface AnchorOpts {
  /** 锚点上沿(视口 px):往上展开时菜单底贴它。缺省 = y(在鼠标/光标处翻面)。 */
  anchorTop?: number
  /** 首选方向:'below'(默认,锚点下方展开)/ 'above'(锚点上方,放不下再翻到下方)。 */
  prefer?: 'below' | 'above'
  /** false = 不翻面,首选位置放不下就整体夹回视口(贴在锚点**旁边**的侧卡:顶边对齐锚点、太靠下就往上推)。缺省 true。 */
  flip?: boolean
  /** 水平以 x 为中心(行内工具栏那种居中浮条),缺省是左对齐 x。 */
  center?: boolean
  /** 右缘对齐 x(「⋯」按钮下方往左展开的菜单),缺省是左缘对齐 x。 */
  alignEnd?: boolean
  margin?: number
  /** 横向夹取的左右边界(视口 px),缺省 = 视口。笔记的划线菜单夹在编辑器面板里,不伸到文件树上;
   *  边界比浮层还窄时退回视口。纵向照旧按视口。 */
  boundLeft?: number
  boundRight?: number
}

/**
 * 视口内夹取,全部参数与返回值都是**视口 px**。
 * - 横向:溢出就收进屏幕(不翻面);`center` 时先以 x 为中心再收。
 * - 纵向:按 prefer 先试首选方向,放不下就试另一侧,两侧都放不下才夹取。
 */
export function clampMenu(
  x: number,
  y: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
  opts: AnchorOpts = {},
): { left: number; top: number } {
  const { anchorTop = y, prefer = 'below', flip = true, center = false, alignEnd = false, margin = 8, boundLeft, boundRight } = opts
  let lo = Math.max(0, boundLeft ?? 0)
  let hi = Math.min(vw, boundRight ?? vw)
  if (hi - lo < w + 2 * margin) { lo = 0; hi = vw }
  const left = Math.max(lo + margin, Math.min(center ? x - w / 2 : alignEnd ? x - w : x, hi - w - margin))
  // 半像素容差:h 常是「那一侧的可用高度」本身(useClampedMenu 带 boundary 时按它封顶),两边各自做加减会差出 1e-13,
  // 严格比较就判成两侧都放不下、掉进下面的夹取 —— 夹在首选侧,压住锚点(账号面板 110% 缩放下实测,Codex 评审)
  const fits = (t: number): boolean => t >= margin - 0.5 && t + h <= vh - margin + 0.5
  const below = y
  const above = anchorTop - h
  const order = prefer === 'above' ? [above, below] : [below, above]
  for (const t of flip ? order : order.slice(0, 1)) if (fits(t)) return { left, top: t }
  // 两侧都放不下(菜单比视口还高 / 锚点在视口外):退回夹取首选方向的那个候选。
  return { left, top: Math.max(margin, Math.min(order[0], vh - h - margin)) }
}

/** fitAnchored / followAnchor 的落位选项(局部 px 的 gap / margin 由 followAnchor 乘 zoom 后传进来)。 */
export interface FitAnchoredOpts {
  /** 首选方向,放不下翻到另一侧。缺省 'below'。 */
  prefer?: 'below' | 'above'
  /** 右缘对齐锚点右缘(「⋯」按钮下方往左展开),缺省左缘对齐。 */
  alignEnd?: boolean
  /** 浮层与锚点的间距。缺省 4。 */
  gap?: number
  margin?: number
}

/**
 * 锚在**元素**上的浮层落点,全部视口 px。与 clampMenu 同一套翻面语义,另外多给一个 `maxHeight`:
 * 先试首选一侧,放不下翻到另一侧;两侧都放不下就放在空间大的那侧,高度封顶到那侧可用高度(浮层 overflow:auto 滚)。
 * 锚点自己滚出 / 挤出窗口时也夹回窗口内 —— 结果恒在视口里,这是本函数唯一的承诺。
 */
export function fitAnchored(
  r: { left: number; right: number; top: number; bottom: number },
  w: number,
  h: number,
  vw: number,
  vh: number,
  opts: FitAnchoredOpts = {},
): { left: number; top: number; maxHeight: number } {
  const { prefer = 'below', alignEnd = false, gap = 4, margin = 8 } = opts
  const left = Math.max(margin, Math.min(alignEnd ? r.right - w : r.left, vw - w - margin))
  const below = vh - margin - (r.bottom + gap)
  const above = r.top - gap - margin
  const at = (side: 'below' | 'above', size: number): { top: number; maxHeight: number } =>
    side === 'below' ? { top: r.bottom + gap, maxHeight: below } : { top: r.top - gap - size, maxHeight: above }
  const order: Array<'below' | 'above'> = prefer === 'above' ? ['above', 'below'] : ['below', 'above']
  const room = (s: 'below' | 'above'): number => (s === 'below' ? below : above)
  const fit = order.find((s) => h <= room(s))
  const v = fit ? at(fit, h) : at(room('below') >= room('above') ? 'below' : 'above', Math.max(0, Math.max(below, above)))
  const maxHeight = Math.max(0, Math.min(v.maxHeight, vh - 2 * margin))
  const top = Math.max(margin, Math.min(v.top, vh - margin - Math.min(h, maxHeight)))
  return { left, top, maxHeight }
}

/**
 * 命令式版本:让一个**已挂进 DOM 的 fixed 浮层**(原生 popover、插件 `ctx.ui.popover`、portal 出去的 div)贴住 `anchor`
 * 并一直贴着 —— 内容晚到(React 在 toggle 之后才渲染、列表异步加载)、窗口缩放、端级 zoom、滚动,都重新落位并改写 maxHeight。
 * 返回停止跟随的函数,浮层关掉时调。
 *
 * ⚠️ 为什么不能「打开后 rAF 量一次高度」:popover 打开那一刻 React 内容往往还没提交,量到的是空壳 → 永远判
 * 「下面放得下」,锚点在窗口底部(吸底输入框)时整个掉出窗口(2026-11-08 日历待办的日期 / 关联笔记两个弹层)。
 * 高度一律量 `scrollHeight`(不受上一轮写入的 maxHeight 截断),否则会在「截断 → 判放得下 → 放开 → 放不下」之间来回翻。
 */
export function followAnchor(el: HTMLElement, anchor: Element, opts: FitAnchoredOpts = {}): () => void {
  let last = ''
  let lastWidth = -1
  // 封宽时调用方原来的内联 max / min-width 与自己写进去的值;null = 当前没封。
  // 撤掉时只还原仍是自己写的那条:封宽期间调用方自己改过的留它的,不拿旧快照盖回去(Codex 评审 12-08)。
  let ownW: { max: string; min: string; setMax: string; setMin: string | null } | null = null
  const releaseWidth = (): void => {
    if (!ownW) return
    if (el.style.maxWidth === ownW.setMax) el.style.maxWidth = ownW.max
    if (ownW.setMin !== null && el.style.minWidth === ownW.setMin) el.style.minWidth = ownW.min
    ownW = null
  }
  /** remeasureWidth = false:滚动触发的落位。窗口宽、缩放、浮层尺寸都没变,封宽维持原样不重量 ——
   *  撤掉上限重量会按自然宽做一次布局,内容变矮,浮层里的滚动位置被夹回去(窄窗口里滚悬停卡滚不到底,Codex 评审 12-08)。 */
  const place = (remeasureWidth: boolean): void => {
    if (!anchor.isConnected || !el.isConnected) return
    // 浮层 CSS 自带的高度上限(如 .plugin-popover 的 min(70vh, 520px))只许往下收、不许被这里放大,且要跟着当前窗口算:
    // 每次都临时撤掉自己写的内联值读计算值、立刻还原 —— 只做样式重算不做布局,滚动位置不会被夹回去。百分比 / none 当没有上限。
    const inline = el.style.maxHeight
    el.style.maxHeight = ''
    const cs = getComputedStyle(el)
    const cssMax = cs.maxHeight
    el.style.maxHeight = inline
    // max-height 在 content-box 下不含内边距和边框:换算成整框高度来比、写回时再减掉,否则封顶后仍多出这一截压到锚点
    const chrome = cs.boxSizing === 'content-box'
      ? ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((s, k) => s + (parseFloat(cs[k as 'paddingTop']) || 0), 0)
      : 0
    const cap = cssMax.endsWith('px') ? parseFloat(cssMax) + chrome : Infinity
    // 缩放取浮层自己的:它可能挂在 body / dialog 下,与锚点的累计 zoom 不同(手机抽屉里多一层 1.15)。
    // 还没显示的 popover(display:none)读自己的 currentCSSZoom 恒为 1,这时先借锚点的,显示后 ResizeObserver 会再落一次。
    const z = el.getClientRects().length ? zoomOf(el) : zoomOf(anchor)
    // 比窗口还宽(固定 380 宽的双链悬停卡 × 窄窗口,12-08):fitAnchored 只能把左缘夹进来,右边照样出窗 → 封宽。
    // 先撤掉自己上一轮的封宽再量自然宽:带着上限量会判「放得下」→ 撤掉 → 又放不下,来回翻(同 useClampedMenu)。
    // 宽度先定,高度在它之后量(折行会变高)。
    const margin = (opts.margin ?? 8) * z
    const view = visibleMenuRect()
    const availW = Math.max(0, view.width - 2 * margin)
    if (remeasureWidth || lastWidth !== availW) releaseWidth()
    lastWidth = availW
    if (!ownW && el.offsetWidth * z > availW + 0.5) {
      // content-box 下 max-width 不含左右内边距和边框,同上面 maxHeight 的 chrome
      const chromeW = cs.boxSizing === 'content-box'
        ? ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((s, k) => s + (parseFloat(cs[k as 'paddingLeft']) || 0), 0)
        : 0
      const capW = Math.max(0, availW / z - chromeW)
      const prev = { max: el.style.maxWidth, min: el.style.minWidth }
      el.style.maxWidth = `${capW}px`
      // 样式表 / 调用方的 min-width 比上限还大时会压过 max-width → 只在这时把地板压到同一个值;平时不碰 min-width,
      // 调用方之后自己写个更小的 max-width 能立刻生效,不被这里的地板顶住
      let setMin: string | null = null
      if ((parseFloat(cs.minWidth) || 0) > capW + 0.5) {
        el.style.minWidth = `${capW}px`
        setMin = el.style.minWidth
      }
      ownW = { ...prev, setMax: el.style.maxWidth, setMin }
    }
    const h = Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, cap) * z
    const r = anchor.getBoundingClientRect()
    const v = fitAnchored({
      left: r.left - view.left, right: r.right - view.left,
      top: r.top - view.top, bottom: r.bottom - view.top,
    }, el.offsetWidth * z, h, view.width, view.height, {
      ...opts,
      gap: (opts.gap ?? 4) * z,
      margin,
    })
    v.left += view.left
    v.top += view.top
    // 开在锚点上方时钉**底边**:内容再长高(编辑器异步渲染、列表加载)是往上长、离开锚点;钉顶边的话,在 ResizeObserver
    // 重落之前那一帧会往下盖住锚点 —— 悬停预览就会「盖住链接 → 链接 mouseleave 关卡 → 再弹」来回闪(2026-11-08 实测)。
    const bottom = v.top + Math.min(h, v.maxHeight)
    const up = bottom <= r.top + 0.5
    // 钉底边时内边距跟着窗口高变:窗口高也进 key,否则锚点没动、窗口变高时浮层会随窗口底边漂走、压到锚点(Codex 评审)
    const key = `${v.left}|${v.top}|${v.maxHeight}|${z}|${up ? window.innerHeight : ''}`
    if (key === last) return // 写 maxHeight 会再触发一次 ResizeObserver;同值就停,不进循环
    last = key
    el.style.left = `${v.left / z}px`
    el.style.top = up ? 'auto' : `${v.top / z}px`
    el.style.bottom = up ? `${(window.innerHeight - bottom) / z}px` : 'auto'
    el.style.maxHeight = `${Math.max(0, Math.min(v.maxHeight / z, cap) - chrome)}px`
  }
  const placeAll = (): void => place(true)
  const placeOnScroll = (): void => place(false)
  placeAll()
  const ro = new ResizeObserver(placeAll) // 首次回调在首帧绘制之前 → 不会先闪在错的位置
  ro.observe(el)
  window.addEventListener('resize', placeAll)
  window.addEventListener(UI_ZOOM_EVENT, placeAll)
  const unwatch = watchViewport(placeAll, placeOnScroll)
  document.addEventListener('scroll', placeOnScroll, true)
  return () => {
    ro.disconnect()
    window.removeEventListener('resize', placeAll)
    window.removeEventListener(UI_ZOOM_EVENT, placeAll)
    unwatch()
    document.removeEventListener('scroll', placeOnScroll, true)
    // 同一个浮层换锚点重跟(悬停卡在相邻链接间接力)时,下一份 followAnchor 会把留下的封宽当成调用方的值,窗口放宽也撤不掉
    releaseWidth()
  }
}

/** keep 的纯算术(视口 px):钉住的那一截已经按自己的高度摆在 keptTop;它在锚点上方(底边不越过 anchorTop)而上面
 *  放得下其余 rest 时整块往上长,否则往下长 —— 钉住那一截都不动。 */
export function keptPlacement(keptTop: number, keptH: number, rest: number, anchorTop: number, margin = 8): { top: number; grow: 'up' | 'down' } {
  const above = keptTop + keptH <= anchorTop + 0.5
  const up = above && keptTop - rest >= margin
  return { top: up ? keptTop - rest : keptTop, grow: up ? 'up' : 'down' }
}

/** 跟着一段字走的那几个选项(划线条、结果卡、笔记格式栏;LCL 表面规范 · 划线菜单方案 B)。 */
export interface FollowOpts {
  /** 仅当 boundary 自身也是 fixed 的包含块(如手机预览的 translateZ(0) 设备框)才启用。 */
  boundaryIsContainingBlock?: boolean
  /** 锚在一段字上:每次摆位现量(滚动、视图尺寸、内容变化都重摆);x / y / anchorTop 不再用。
   *  那段字看不见时浮层打 `data-anchor-hidden`(textAnchor.css:淡出、不吃指针),位置停在上一次。 */
  anchor?: TextAnchor | null
  /** 浮层离那段字多远(视口 px),缺省 8。 */
  gap?: number
  /** 钉住的那一截(选择器):按它的高度贴着锚点摆,其余部分往远离锚点的一侧长(在锚点上方 = 往上长,打 data-grow="up");
   *  那一侧放不下才往另一侧。划线条的 ⋯ 面板靠它:展开时那一行不跳。 */
  keep?: string
  /** 横向夹在哪(视口 px,每次摆位现量;覆盖 boundLeft / boundRight)。笔记格式栏夹在编辑器面板里:分栏拖动、窗口缩放后面板边变了,
   *  跟着变,不按打开那一刻的快照夹。只在有 anchor 时生效。 */
  bounds?: () => { left?: number; right?: number } | null | undefined
}

/** 挂在 fixed 浮层根上:量真实尺寸 → 夹取/翻面 → 反补偿 zoom。useLayoutEffect 在绘制前定位,故无闪。
 *  内容变高(异步加载完、筛选)由 ResizeObserver 兜住 —— 故**不需要**调用方传 deps。 */
export function useClampedMenu(xOpt: number, yOpt: number, opts: AnchorOpts & FollowOpts & { boundary?: HTMLElement | null } = {}): {
  ref: RefObject<HTMLDivElement | null>
  style: CSSProperties
} {
  const { anchorTop: anchorTopOpt, prefer, flip, center, alignEnd, margin = 8, boundLeft, boundRight, boundary, boundaryIsContainingBlock, anchor, gap = 8, keep, bounds } = opts
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: xOpt, top: yOpt, maxWidth: undefined as number | undefined, minWidth: undefined as number | undefined, maxHeight: undefined as number | undefined })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // 换成不带锚点的摆法(插件 show() 先给 getRect 后又只给快照)时,上一份锚点留下的标记要清掉,否则浮层一直透明、不吃指针
    if (anchor) el.setAttribute('data-anchor-follow', '')
    else { el.removeAttribute('data-anchor-follow'); el.removeAttribute('data-anchor-hidden') }
    const apply = (): void => {
      let x = xOpt, y = yOpt, anchorTop = anchorTopOpt, bL = boundLeft, bR = boundRight
      if (anchor) {
        const r = anchor.read()
        // 看不见:藏起来、停在上一次的位置(回来时从这里接着摆,不从角落飞过来)
        if (!r) { el.setAttribute('data-anchor-hidden', ''); return }
        el.removeAttribute('data-anchor-hidden')
        x = center ? (r.left + r.right) / 2 : alignEnd ? r.right : r.left
        y = r.bottom + gap
        anchorTop = r.top - gap
        const b = bounds?.()
        if (b) { bL = b.left ?? bL; bR = b.right ?? bR }
      }
      const z = zoomOf(el)
      // offsetWidth/Height = 未缩放局部 px(且不含 pop-in 的 scale 动画)→ ×z 换到视口 px 再比。
      const rect = boundary?.getBoundingClientRect()
      const view = visibleMenuRect()
      const left = Math.max(view.left, rect?.left ?? 0), top = Math.max(view.top, rect?.top ?? 0)
      const right = Math.min(view.right, rect?.right ?? view.right)
      const bottom = Math.min(view.bottom, rect?.bottom ?? view.bottom)
      const vw = Math.max(0, right - left), vh = Math.max(0, bottom - top)
      const availableWidth = Math.max(0, vw - 2 * margin)
      // 上限先留在视口 px 里比:除以 z 再乘回来会多出浮点尾数,offsetHeight 又是取整的 —— 都会让「刚好放得下」判成放不下
      // 宽度先撤掉本钩子上一轮写的上下限再量自然宽(同 useEdgeNudge):带着上一轮的 maxWidth 量,量到的是收窄后的宽 →
      // 判「放得下」→ 撤掉上限 → 变宽又放不下,ResizeObserver 每帧来回翻(12-08 窄窗口里 `@` 面板忽宽忽窄、右边被裁)。
      el.style.maxWidth = ''
      el.style.minWidth = ''
      const tooWide = el.offsetWidth * z > availableWidth + 0.5
      // 比视口还宽(窄屏 × 固定宽度浮层):夹取只能贴左边、右边照样被裁 → 给个局部 px 的上限。
      // CSS 的 min-width 比可用宽还大时会压过 max-width(带分类条的 `@` 面板地板 264),收窄不生效 → 地板压到同一个值
      // (不放成 0:内容比地板窄的面板会缩回内容宽,而不是占满可用宽)。
      // 写回要同步(清空那条也写):同一批更新里先有后无,React 前后都是 undefined 不会替你清(Codex 评审 P2)。
      // content-box 下 max / min-width 不含左右内边距和边框:减掉,否则地板压上去后外框仍多出这一截伸出窗口(Codex 评审 12-08)
      const cw = getComputedStyle(el)
      const chromeW = cw.boxSizing === 'content-box'
        ? ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((s, k) => s + (parseFloat(cw[k as 'paddingLeft']) || 0), 0)
        : 0
      const capW = Math.max(0, availableWidth / z - chromeW)
      const maxWidth = boundary || tooWide ? capW : undefined
      const minWidth = tooWide ? capW : undefined
      el.style.maxWidth = maxWidth === undefined ? '' : `${maxWidth}px`
      el.style.minWidth = minWidth === undefined ? '' : `${minWidth}px`
      const wV = Math.min(el.offsetWidth * z, availableWidth)
      // Keep a shorter author-provided CSS cap. Without a boundary use the
      // whole visible height; point menus can overlap their invocation point.
      const previousHeight = el.style.maxHeight
      el.style.maxHeight = ''
      const cssHeight = cw.maxHeight
      el.style.maxHeight = previousHeight
      const chromeH = cw.boxSizing === 'content-box'
        ? ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, key) => sum + (parseFloat(cw[key as 'paddingTop']) || 0), 0)
        : 0
      const limit = Math.max(0, vh - 2 * margin)
      const room = boundary ? Math.max(0, Math.min(limit, Math.max((anchorTop ?? y) - top - margin, bottom - y - margin))) : limit
      const cssCap = cssHeight.endsWith('px') ? parseFloat(cssHeight) : Infinity
      const available = Math.max(0, room / z - chromeH)
      // Menus with out-of-flow subpanels rely on overflow:visible.
      const plainMenu = el.classList.contains('ctx-menu') && !el.querySelector('.cm-sub, .add-menu-sub')
      const scrollable = plainMenu || cw.overflowY === 'auto' || cw.overflowY === 'scroll'
      const maxHeight = boundary || (scrollable && available < cssCap && el.scrollHeight > available)
        ? Math.min(available, cssCap) : undefined
      el.toggleAttribute('data-menu-capped', plainMenu && maxHeight !== undefined)
      el.style.maxHeight = maxHeight === undefined ? '' : maxHeight + 'px'
      const hV = el.offsetHeight * z
      const place = { anchorTop: anchorTop === undefined ? undefined : anchorTop - top, prefer, flip, center, alignEnd, margin, boundLeft: bL === undefined ? undefined : bL - left, boundRight: bR === undefined ? undefined : bR - left }
      const v = clampMenu(x - left, y - top, wV, hV, vw, vh, place)
      // keep:按钉住那一截的高度贴锚点,其余往远离锚点的一侧长(⋯ 展开时那一行不跳,方案 B §7.5)
      const kept = keep ? el.querySelector<HTMLElement>(keep) : null
      if (kept) {
        const hKeepV = Math.min(hV, (kept.offsetHeight + el.offsetHeight - el.clientHeight) * z)
        const restV = hV - hKeepV
        const k = restV > 0.5 ? keptPlacement(clampMenu(x - left, y - top, wV, hKeepV, vw, vh, place).top, hKeepV, restV, place.anchorTop ?? y - top, margin) : null
        // 钉住那一行、面板往外长,前提是整块放得下;上下都放不下就照旧整块夹取(行会动,但面板不伸出窗口)
        if (k && k.top >= margin - 0.5 && k.top + hV <= vh - margin + 0.5) {
          v.top = k.top
          el.dataset.grow = k.grow
        } else delete el.dataset.grow
      }
      // 先按可见区域夹取，再从视口坐标减去包含块的内边缘。框部分出屏时仍用真实原点。
      const local = boundaryIsContainingBlock && boundary && rect
      const originX = local ? local.left + boundary.clientLeft * zoomOf(boundary) : 0
      const originY = local ? local.top + boundary.clientTop * zoomOf(boundary) : 0
      const next = { left: (v.left + left - originX) / z, top: (v.top + top - originY) / z, maxWidth, minWidth, maxHeight }
      // 同步写进 DOM:setPos 要等下一次渲染才落到元素上,而父组件的 layout effect 在这之前跑(子先父后)——
      // 量浮层矩形的调用方(账号卡的液滴从头像流出,DESIGN §3)会量到没夹过的初始位置。下一次渲染写的是同值。
      if (el.classList.contains('ctx-menu') && (anchor || anchorTopOpt !== undefined || alignEnd)) {
        const above = v.top + hV <= y - top + 1
        el.dataset.menuEdge = above ? 'above' : 'below'
        el.style.setProperty('--menu-origin', `${alignEnd ? 'right' : center ? 'center' : 'left'} ${above ? 'bottom' : 'top'}`)
      } else {
        delete el.dataset.menuEdge
        el.style.removeProperty('--menu-origin')
      }
      el.style.left = `${next.left}px`
      el.style.top = `${next.top}px`
      setPos((prev) => (prev.left === next.left && prev.top === next.top && prev.maxWidth === next.maxWidth && prev.minWidth === next.minWidth && prev.maxHeight === next.maxHeight ? prev : next))
    }
    apply()
    window.addEventListener('resize', apply) // 开着菜单缩窗口时重夹,防跑出屏
    window.addEventListener(UI_ZOOM_EVENT, apply) // 端级 zoom 改了不发 resize,须单独收
    const ro = new ResizeObserver(apply) // 内容异步长高(如共享卡拉到参与者列表)后重新定位
    ro.observe(el)
    if (boundary) ro.observe(boundary)
    // Re-measuring natural width can reflow a wrapped list and clamp its scrollTop.
    // Only movement outside the menu can move its anchor.
    const followScroll = (event: Event) => {
      if (!(event.target instanceof Node && el.contains(event.target))) apply()
    }
    document.addEventListener('scroll', followScroll, true)
    const unwatch = watchViewport(apply)
    const unfollow = anchor?.subscribe(apply) // 视图尺寸 / 内容 / 摘下挂回:锚点自己会报
    return () => {
      window.removeEventListener('resize', apply)
      window.removeEventListener(UI_ZOOM_EVENT, apply)
      ro.disconnect()
      document.removeEventListener('scroll', followScroll, true)
      unwatch()
      unfollow?.()
    }
  }, [xOpt, yOpt, anchorTopOpt, prefer, flip, center, alignEnd, margin, boundLeft, boundRight, boundary, boundaryIsContainingBlock, anchor, gap, keep, bounds])
  return { ref, style: { left: pos.left, top: pos.top, maxWidth: pos.maxWidth, minWidth: pos.minWidth, maxHeight: pos.maxHeight } }
}

/**
 * 「CSS 已经把位置定好、只是会掉出边界」那类浮层的横向兜底 —— 锚在按钮上的 `position:absolute`
 * 菜单(聊天输入区的 add / mode 菜单、ModelPill 的两级菜单、ProjectSelector…)。
 *
 * 【为什么不直接改成 fixed 走 useClampedMenu】聊天区自上而下三层 `container-type: inline-size`
 * (`.t2-chat-view` / `.t2-chat-col` / `.t2c-card`)。container-type 蕴含 `contain: layout`,
 * 而 layout containment 会让元素成为 **fixed 后代的包含块** —— 菜单一改 fixed 就锚到卡片而不是视口,
 * 还得连带 portal 出去,而 portal 又会打断 `closest('[data-cmenu]')` / `wrapRef.contains()` 那套
 * 「点外面关菜单」判定(第一下 mousedown 就把菜单关了 = 用户眼里的「点了没反应」)。
 * 所以这里只做最小事:量真实矩形,溢出就横向推回来,比可用边界还宽再给 max-width。
 * 默认边界是 viewport；Chatbox 等嵌在 Dock View 里的浮层传 `boundary`，不能借相邻 View 的空间。
 *
 * 【为什么用 `translate` 而不是 `transform`】这些菜单的入场动画 `@keyframes pop` 正动着 transform,
 * 写 inline transform 头 160ms 会被它覆盖;`translate` 是独立属性,与 transform 叠加不打架。
 * 【zoom】rect 是视口 px,写回样式是局部 px(手机 body zoom 恒 1.15)→ 一律除 zoomOf。
 */
/**
 * useEdgeNudge 的纯算术部分(仪器打在这里,见 menuAnchor.test.ts)。
 * 入参 left/width/vw 全是**视口 px**;返回的 dx / maxWidth 是**局部 px**(可直接写进 style)。
 * @returns dx 需要横向推移多少(0 = 已经在屏内);maxWidth 仅在浮层比可用宽度还宽时给出。
 */
export function edgeNudge(
  left: number,
  width: number,
  vw: number,
  zoom: number,
  margin = 8,
): { dx: number; maxWidth?: number } {
  // 隐藏中的浮层(display:none → rect 全零)必须原样返回:否则 left=0 < margin 会被当成「掉出左边」,
  // 白推一个 margin/zoom 的偏移进去,一显示就整体歪掉(`.t2c-ctxring-pop` 就是 display:none + hover 显示)。
  // 显示的那一刻尺寸从 0 变真,useEdgeNudge 的 ResizeObserver 会再夹一次,不会漏夹。
  if (width <= 0) return { dx: 0 }
  const avail = Math.max(0, vw - 2 * margin)
  const tooWide = width > avail
  const w = tooWide ? avail : width
  let dx = 0
  if (left < margin) dx = margin - left
  else if (left + w > vw - margin) dx = vw - margin - w - left
  return { dx: dx / zoom, maxWidth: tooWide ? avail / zoom : undefined }
}

/**
 * 二级面板相对一级面板的横向落位。所有坐标都是视口 px；panelWidth / gap / margin
 * 是元素局部 px，内部统一乘累计 zoom 后再比较。边界可以是整个 viewport，也可以是某个 View / 卡片。
 * 两侧都放不下时返回 stacked，由调用方把二级面板叠到一级面板上方。
 */
export type NestedPanelPlacement = 'right' | 'left' | 'stacked'
export function nestedPanelPlacement(
  anchorLeft: number,
  anchorRight: number,
  panelWidth: number,
  boundaryLeft: number,
  boundaryRight: number,
  zoom = 1,
  gap = 6,
  margin = 8,
): NestedPanelPlacement {
  const widthV = panelWidth * zoom
  const gapV = gap * zoom
  const marginV = margin * zoom
  if (anchorRight + gapV + widthV <= boundaryRight - marginV) return 'right'
  if (anchorLeft - gapV - widthV >= boundaryLeft + marginV) return 'left'
  return 'stacked'
}

/**
 * 二级面板在一级菜单内的纵向偏移（局部 CSS px）。优先让面板顶边贴住触发行；若会越过
 * 一级菜单底边或 View 边界则向上夹住。这样靠上的入口不会把短面板甩到菜单最底部，
 * 靠下的入口和长列表仍不会压住输入区。
 */
export function nestedPanelTop(
  anchorTop: number,
  panelHeight: number,
  menuTop: number,
  menuBottom: number,
  boundaryTop: number,
  boundaryBottom: number,
  zoom = 1,
  margin = 8,
): number {
  const safeZoom = zoom > 0 ? zoom : 1
  const marginV = margin * safeZoom
  const minTop = boundaryTop + marginV
  const maxBottom = Math.min(menuBottom, boundaryBottom - marginV)
  const maxTop = Math.max(minTop, maxBottom - panelHeight * safeZoom)
  const top = Math.min(Math.max(anchorTop, minTop), maxTop)
  return (top - menuTop) / safeZoom
}

/**
 * useEdgeNudge 的纵向算术(视口 px 进、视口 px 出;仪器在 menuAnchor.test.ts)。用户 11-17:「列表有时候会被边界挡住」。
 * - 贴着锚点开的(菜单底边贴锚点上沿 / 顶边贴锚点下沿,CSS `bottom|top: 100%` 那种):首选侧放得下就不动;
 *   放不下而另一侧放得下 → 翻面(`side`);两侧都放不下 → 放在空间大的一侧,`maxHeight` 封到那侧可用高度(浮层自己滚)。
 * - 不贴锚点的(按坐标开的右键菜单、一级菜单旁边的二级面板):整体平移 `dy` 回到可见区;比可见区还高就贴顶并封顶高度。
 * `clipTop / clipBottom` = 真正会裁到它的那一圈边界(视口 ∩ 有 overflow 的祖先,见 verticalClip)。
 */
export function edgeVertical(
  top: number,
  height: number,
  clipTop: number,
  clipBottom: number,
  anchor?: { top: number; bottom: number } | null,
  margin = 8,
): { dy: number; side?: 'up' | 'down'; gap?: number; maxHeight?: number } {
  if (height <= 0) return { dy: 0 }
  const lo = clipTop + margin, hi = clipBottom - margin
  const bottom = top + height
  if (anchor) {
    const up = bottom <= anchor.top + 2
    const down = !up && top >= anchor.bottom - 2
    if (up || down) {
      const gap = Math.max(0, up ? anchor.top - bottom : top - anchor.bottom)
      // A panned viewport can leave the trigger behind the keyboard. Pin the
      // chosen edge to the visible rectangle before comparing the two sides.
      const upShift = Math.min(0, hi - (anchor.top - gap))
      const downShift = Math.max(0, lo - (anchor.bottom + gap))
      const roomUp = anchor.top - gap + upShift - lo
      const roomDown = hi - (anchor.bottom + gap + downShift)
      const pref: 'up' | 'down' = up ? 'up' : 'down'
      const other: 'up' | 'down' = up ? 'down' : 'up'
      const roomPref = up ? roomUp : roomDown, roomOther = up ? roomDown : roomUp
      const shift = up ? upShift : downShift, otherShift = up ? downShift : upShift
      if (height <= roomPref + 0.5) return { dy: shift }
      if (height <= roomOther + 0.5) return { dy: otherShift, side: other, gap }
      const flip = roomOther > roomPref
      return { dy: flip ? otherShift : shift, side: flip ? other : undefined, gap, maxHeight: Math.max(0, flip ? roomOther : roomPref) }
    }
  }
  if (height > hi - lo) return { dy: lo - top, maxHeight: Math.max(0, hi - lo) }
  if (bottom > hi) return { dy: hi - bottom }
  if (top < lo) return { dy: lo - top }
  return { dy: 0 }
}

/** 真正会裁到浮层的纵向边界(视口 px):视口 ∩ 它的包含块往上每个 overflow-y 非 visible 的祖先(碰到 fixed 祖先为止)。
 *  absolute 浮层从 offsetParent 起算:夹在它和包含块之间、没定位的 overflow 祖先裁不到它。 */
export function verticalClip(el: HTMLElement, view = visibleMenuRect()): { top: number; bottom: number } {
  let { top, bottom } = view
  const position = getComputedStyle(el).position
  if (position === 'fixed') return { top, bottom }
  let n: Element | null = position === 'absolute' ? el.offsetParent : el.parentElement
  for (; n && n !== document.documentElement && n !== document.body; n = n.parentElement) {
    const cs = getComputedStyle(n)
    if (cs.overflowY !== 'visible') {
      const r = n.getBoundingClientRect(), z = zoomOf(n), h = n as HTMLElement
      top = Math.max(top, r.top + h.clientTop * z)
      bottom = Math.min(bottom, r.top + (h.clientTop + h.clientHeight) * z)
    }
    if (cs.position === 'fixed') break
  }
  return { top, bottom: Math.max(top, bottom) }
}

interface EdgeNudgeOptions {
  margin?: number
  /** 除 viewport 外再收进最近的容器边界，例如 Chat View。找不到时自动回退 viewport。 */
  boundary?: string
  /** 浮层里有绝对定位到它外面的二级面板(.cm-sub):必须 overflow:visible,封顶加滚动会把面板裁掉 → 只翻面不封顶。
   *  面板是悬停后才挂上的,挂上那一刻浮层尺寸不变、不会重量,所以要调用方声明,不能等量的时候去找。 */
  subPanels?: boolean
  /** A bottom-anchored panel may cover its container in a short pane, down to this trigger. */
  overlapUntil?: RefObject<HTMLElement | null>
}

/** @param active 假值 = 关闭(清零);真值同时**兼作重算依赖** —— 调用方把会挪动浮层的状态编进去
 *  (如 ModelPill 的 `${pane}:${flip}`),翻面之后才会重新夹取。
 *  横向:按 `boundary`(缺省视口)推回 / 收窄。纵向(11-17 起):按 `edgeVertical` 翻面 / 封顶 / 平移,边界是真正会裁到它的祖先
 *  (`boundary` 只管横向:Chat 输入区的浮层本来就开在卡片外面)。封顶时浮层打 `data-edge-capped`,
 *  里面标了 `data-edge-pin` 的头部(搜索框)钉在顶上、只滚其余部分(engine.css)。 */
interface EdgeFix { dx: number; maxWidth?: number; dy: number; side?: 'up' | 'down'; gap?: number; maxHeight?: number; scroll?: boolean }
const sameFix = (a: EdgeFix, b: EdgeFix): boolean => Math.abs(a.dx - b.dx) < 0.5 && Math.abs(a.dy - b.dy) < 0.5 && a.maxWidth === b.maxWidth
  && a.side === b.side && Math.abs((a.gap ?? 0) - (b.gap ?? 0)) < 0.5 && Math.abs((a.maxHeight ?? -1) - (b.maxHeight ?? -1)) < 0.5 && !!a.scroll === !!b.scroll
/** 测量前要撤掉的、本钩子写过的内联样式(写回由 React 按返回的 style 渲染,这里只临时撤、量完原样放回)。 */
const EDGE_OWNED = ['translate', 'maxWidth', 'maxHeight', 'top', 'bottom', 'marginTop', 'marginBottom', 'overflowY', 'transformOrigin'] as const
type EdgeOwnedKey = (typeof EDGE_OWNED)[number]
export function useEdgeNudge(
  active: string | number | boolean | null | undefined,
  options: number | EdgeNudgeOptions = 8,
): {
  ref: RefObject<HTMLDivElement | null>
  style: CSSProperties
  shiftY: number
} {
  const margin = typeof options === 'number' ? options : (options.margin ?? 8)
  const boundarySelector = typeof options === 'number' ? undefined : options.boundary
  const overlapUntil = typeof options === 'number' ? undefined : options.overlapUntil
  const subPanels = typeof options === 'number' ? false : !!options.subPanels
  const ref = useRef<HTMLDivElement>(null)
  const [fix, setFix] = useState<EdgeFix>({ dx: 0, dy: 0 })
  const owned = useRef<Set<EdgeOwnedKey>>(new Set())
  useLayoutEffect(() => {
    if (!active) {
      ref.current?.removeAttribute('data-edge-capped')
      return setFix((p) => (sameFix(p, { dx: 0, dy: 0 }) ? p : { dx: 0, dy: 0 }))
    }
    const el = ref.current
    if (!el) return
    const apply = (): void => {
      const z = zoomOf(el)
      // 先撤掉上一次的推移、收窄、翻面和封顶再量,否则每次都在已推过的位置上再推一遍(自我叠加,菜单会一路飞出去);
      // 收窄不撤的话,量到的是收窄后的宽 → 判「放得下」→ 撤掉收窄 → 变宽又放不下,ResizeObserver 来回翻(边界比浮层窄时闪)。
      // translate / maxWidth 一向归本钩子;其余只撤本钩子上次写过的键(按坐标开的菜单 top / left 是调用方的)。
      const saved: Array<[EdgeOwnedKey, string]> = []
      for (const k of EDGE_OWNED) {
        if (k !== 'translate' && k !== 'maxWidth' && !owned.current.has(k)) continue
        if (!el.style[k]) continue
        saved.push([k, el.style[k]])
        el.style[k] = ''
      }
      const r = el.getBoundingClientRect()
      const ow = el.offsetWidth, oh = el.offsetHeight
      const cs = getComputedStyle(el)
      // 纵向几何不吃入场动画的 transform:absolute 的用 offsetTop 推回视口坐标,锚点 = 它的定位祖先(触发按钮的包裹层)。
      const op = cs.position === 'absolute' ? (el.offsetParent as HTMLElement | null) : null
      const opRect = op?.getBoundingClientRect()
      const top = op && opRect ? opRect.top + (op.clientTop + el.offsetTop) * z : r.top
      const view = visibleMenuRect()
      const clip = verticalClip(el, view)
      const chrome = cs.boxSizing === 'content-box'
        ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
        : 0
      // 带二级面板的菜单(.cm-sub 绝对定位在菜单外)必须 overflow:visible,封顶加滚动会把面板整块裁掉 → 只翻面不封顶。
      const canScroll = !subPanels && !el.querySelector('.cm-sub')
      const hidden = cs.display === 'none'
      // ⚠️ cs 是活的:下面把内联样式写回之后再读 overflowY,读到的是上一轮自己写的 auto,会判成「不用补滚动」把滚动丢掉(评审 11-17)
      const naturalOverflowY = cs.overflowY
      for (const [k, v] of saved) el.style[k] = v
      // ⚠️ 这里跑在 useLayoutEffect,而入场动画 `@keyframes pop` 正 `scale(0.97)` 着 —— rect 会**偏窄**,
      // 于是刚好溢出的菜单被判成「放得下」,dx=0,动画结束一还原就露在屏幕外(实测:390 屏上模式菜单
      // 量到 357 宽判定通过,实际 368 宽、右缘 387.5 已经出界)。offsetWidth 不吃 transform,是未缩放的
      // 真实宽(局部 px,×zoom 换到视口 px);pop 只有 translateY,缩放中心横向不动,故用 rect 中线还原左缘。
      const w = ow * z
      const boundary = boundarySelector ? el.closest(boundarySelector)?.getBoundingClientRect() : undefined
      const boundaryLeft = Math.max(view.left, boundary?.left ?? view.left)
      const boundaryRight = Math.min(view.right, boundary?.right ?? view.right)
      const localLeft = (r.left + r.right) / 2 - w / 2 - boundaryLeft
      const { dx, maxWidth } = edgeNudge(localLeft, w, boundaryRight - boundaryLeft, z, margin)
      const trigger = overlapUntil?.current
      let v: ReturnType<typeof edgeVertical>
      if (hidden) v = { dy: 0 }
      else if (trigger && op && canScroll) {
        // Keep the CSS bottom edge until the panel would clip. Then slide it down
        // over the draft, leaving the toolbar usable. A height cap also changes
        // offsetTop, so account for it before calculating the translation.
        const limit = Math.min(clip.bottom, trigger.getBoundingClientRect().top - 6 * z)
        const available = Math.max(0, limit - clip.top - 2 * margin)
        const height = Math.min(oh * z, available)
        const bottom = top + oh * z
        v = { dy: Math.max(0, clip.top + margin + height - bottom), maxHeight: height < oh * z ? height : undefined }
      } else v = edgeVertical(top, oh * z, clip.top, clip.bottom, opRect ? { top: opRect.top, bottom: opRect.bottom } : null, margin)
      const capped = v.maxHeight !== undefined && canScroll
      const next: EdgeFix = {
        dx,
        maxWidth,
        dy: v.dy / z,
        side: v.side,
        gap: v.gap === undefined || !v.side ? undefined : v.gap / z,
        maxHeight: capped ? Math.max(0, v.maxHeight! / z - chrome) : undefined,
        scroll: capped && naturalOverflowY === 'visible',
      }
      el.toggleAttribute('data-edge-capped', capped)
      setFix((p) => (sameFix(p, next) ? p : next))
    }
    apply()
    // 兜住「动画不止 translateY」的将来:入场动画放完再夹一次(尺寸没变时 setFix 会自己短路)。
    void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => { if (ref.current === el) apply() })
    window.addEventListener('resize', apply)
    window.addEventListener(UI_ZOOM_EVENT, apply)
    const ro = new ResizeObserver(apply) // 内容异步长出来(模型列表拉完)后重量
    ro.observe(el)
    const boundaryEl = boundarySelector ? el.closest(boundarySelector) : null
    if (boundaryEl) ro.observe(boundaryEl, { box: 'border-box' })
    const unwatch = watchViewport(apply)
    return () => {
      unwatch()
      window.removeEventListener('resize', apply)
      window.removeEventListener(UI_ZOOM_EVENT, apply)
      ro.disconnect()
    }
  }, [active, margin, boundarySelector, subPanels, overlapUntil])
  const style: CSSProperties = {
    translate: fix.dx || fix.dy ? `${fix.dx}px ${fix.dy}px` : undefined,
    maxWidth: fix.maxWidth,
    maxHeight: fix.maxHeight,
    overflowY: fix.scroll ? 'auto' : undefined,
    // 翻面:原来贴上沿的改贴下沿(反之亦然),间距照原样;原间距若是 margin 给的,这里一并归零
    ...(fix.side === 'down'
      ? { top: `calc(100% + ${fix.gap ?? 0}px)`, bottom: 'auto', marginTop: 0, marginBottom: 0, transformOrigin: 'top' }
      : fix.side === 'up'
        ? { bottom: `calc(100% + ${fix.gap ?? 0}px)`, top: 'auto', marginTop: 0, marginBottom: 0, transformOrigin: 'bottom' }
        : {}),
  }
  owned.current = new Set(EDGE_OWNED.filter((k) => style[k] !== undefined))
  return { ref, style, shiftY: fix.dy }
}

/**
 * 浮层退场(DESIGN §3「动效」):条件渲染的浮层一关就从 DOM 里没了,来不及放退场。这里在卸载那一刻拷一份「替身」
 * 留在原处放完退场再摘 —— 调用方不用改成延迟卸载。
 *
 * - 有没有退场、怎么退由 CSS 决定:替身带 `data-lcl-exit`,命中了退场规则(base.css 那张名单)就放完再摘;
 *   没命中(没有动画)就立刻摘,等于原样。仪器 `check:motion` 钉着进场名单 == 退场名单。
 * - 卸载时父节点可能一起被拆(Ribbon 的 backdrop 包着菜单):替身落进**还在的最近祖先**,作用域类(`.am-app`…)和变量照旧;
 *   拆掉的那几层浅拷一份套在外面(透明、不吃指针),层叠上下文与原来相同。
 * - 替身 inert + aria-hidden + 不吃指针:读屏、焦点、点击都只认真菜单;输入框的值手动带上(cloneNode 不拷 value)。
 * - 组件常驻、靠 `open` 决定画不画的(命令面板、⌘P)传 open:翻成 false 时同样留替身。
 */
export function useExitGhost(ref: RefObject<HTMLElement | null>, open = true, readAnimations: 'now' | 'next-frame' = 'now'): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!open || !el) return
    // 祖先链在挂上时就记下:open 翻成 false 那一次,清理跑在 React 摘掉节点之后(卸载那一次则在之前)。
    const chain: Element[] = []
    for (let p = el.parentElement; p; p = p.parentElement) chain.push(p)
    return () => {
      const next = el.isConnected ? el.nextSibling : null
      const ghost = el.cloneNode(true) as HTMLElement
      const src = el.querySelectorAll('input, textarea')
      ghost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((g, i) => { g.value = (src[i] as HTMLInputElement | undefined)?.value ?? g.value })
      ghost.removeAttribute('id')
      ghost.setAttribute('aria-hidden', 'true')
      ghost.setAttribute('data-lcl-exit', '')
      // 液滴 / 拉伸还在流出时就关掉(点了一行):克隆不带裁切动画,pouring 留着就是一张没底色的卡在淡出
      ghost.classList.remove('lcl-droplet-pouring')
      ghost.inert = true
      ghost.style.pointerEvents = 'none'
      queueMicrotask(() => {
        if (el.isConnected) return // 没真卸(StrictMode 的演习卸载、换 key 前后同位)
        const hostAt = chain.findIndex((p) => p.isConnected)
        if (hostAt < 0) return
        const host = chain[hostAt]
        // 一起被拆的那几层(Ribbon 的 backdrop)照原样套回去,只当定位 / 层叠的壳:不上色、不动画、不吃指针。
        // 少了它,替身落进 .rb 的层叠上下文,会被旁边的侧栏盖住(10-23 实拍)。
        let outer: Element = ghost
        for (const w of chain.slice(0, hostAt)) {
          const shell = w.cloneNode(false) as HTMLElement
          shell.removeAttribute('id')
          shell.setAttribute('aria-hidden', 'true')
          shell.inert = true
          Object.assign(shell.style, { background: 'none', boxShadow: 'none', backdropFilter: 'none', border: '0', animation: 'none', pointerEvents: 'none' })
          shell.appendChild(outer)
          outer = shell
        }
        host.insertBefore(outer, next?.parentNode === host ? next : null)
        const watchExit = (remove: () => void): void => {
          const anims = ghost.getAnimations?.() ?? []
          if (!anims.length) return remove()
          void Promise.allSettled(anims.map((a) => a.finished)).then(remove)
        }
        const doc = ghost.ownerDocument
        const view = doc.defaultView
        if (readAnimations === 'now' || !view?.requestAnimationFrame) return watchExit(() => outer.remove())
        // CSS starts the exit on insertion. Defer only the layout-sensitive read.
        if (doc.hidden) return outer.remove()
        let frame: number | undefined
        const discard = (): void => {
          doc.removeEventListener('visibilitychange', discard)
          if (frame !== undefined) view.cancelAnimationFrame(frame)
          outer.remove()
        }
        frame = view.requestAnimationFrame(() => {
          frame = undefined
          if (!ghost.isConnected) return discard()
          watchExit(discard)
        })
        // Hiding the page can suspend both the frame and an in-flight fade.
        doc.addEventListener('visibilitychange', discard, { once: true })
      })
    }
  }, [ref, open, readAnimations])
}

/** 一行接入版:把 `style={{ left: x, top: y }}` 换成 `<OverlayAt x={x} y={y} className=…>`。关掉时放退场(useExitGhost)。 */
export function OverlayAt({
  x,
  y,
  anchorTop,
  prefer,
  flip,
  center,
  alignEnd,
  margin,
  boundLeft,
  boundRight,
  boundary,
  boundaryIsContainingBlock,
  anchor,
  gap,
  keep,
  bounds,
  innerRef,
  className,
  style,
  children,
  ...rest
}: FollowOpts & {
  x: number
  y: number
  anchorTop?: number
  prefer?: 'below' | 'above'
  flip?: boolean
  center?: boolean
  alignEnd?: boolean
  margin?: number
  boundLeft?: number
  boundRight?: number
  boundary?: HTMLElement | null
  /** 调用方也要拿这个 DOM(如判定「点在菜单外」)时传进来;内部定位仍用自己的 ref。 */
  innerRef?: (el: HTMLDivElement | null) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'style' | 'className' | 'children'>) {
  const p = useClampedMenu(x, y, { anchorTop, prefer, flip, center, alignEnd, margin, boundLeft, boundRight, boundary, boundaryIsContainingBlock, anchor, gap, keep, bounds })
  useExitGhost(p.ref)
  return (
    <div
      ref={(el) => {
        p.ref.current = el
        innerRef?.(el)
      }}
      className={className}
      style={{ ...style, ...p.style }}
      {...rest}
    >
      {children}
    </div>
  )
}

/** DOM-owned popovers share the same exit CSS as OverlayAt. Cleanup runs on the
 * live surface immediately; only an inert visual copy survives until it fades. */
/** 返回的 promise 在替身摘掉之后 resolve(调用方要在那之后收拾空容器;不关心就忽略它)。 */
export function removeOverlayWithExit(el: HTMLElement): Promise<void> {
  if (!el.isConnected) { el.remove(); return Promise.resolve() }
  const ghost = el.cloneNode(true) as HTMLElement
  const inputs = el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
  ghost.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((g, i) => { g.value = inputs[i]?.value ?? g.value })
  ghost.removeAttribute('id')
  ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'))
  ghost.setAttribute('aria-hidden', 'true')
  ghost.dataset.lclExit = ''
  ghost.inert = true
  ghost.style.pointerEvents = 'none'
  el.replaceWith(ghost)
  const animations = ghost.getAnimations?.() ?? []
  if (!animations.length) { ghost.remove(); return Promise.resolve() }
  return Promise.allSettled(animations.map((a) => a.finished)).then(() => ghost.remove())
}
