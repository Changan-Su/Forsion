/**
 * Resize divider 的两件事(单例 fixed DOM + document 委托,不侵入 dockview):
 * 1. tick 刻度:鼠标悬停/拖拽 dockview sash 时,在鼠标位置显示一段垂直于分界线的短把手。
 * 2. 卡缘校准:主区浮卡(content 内缩 CARD_INSET)让视觉边界偏离组缝——按 sash 两侧组的
 *    类型(浮卡/平铺)几何判定,把 data-lcl-shift 标到 sash 上,CSS 据此把 1px 中线与热区
 *    偏到卡缘(规则在 engine.css「Resize divider」段)。
 */

import { zoomOf } from './menuAnchor'

/** 主区浮卡的内缩量:与 engine.css 主区卡规则同读 --lcl-card-inset(缺省 8px)。 */
const DEFAULT_CARD_INSET = 8
function cardInset(): number {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--lcl-card-inset').trim()
    if (!raw) return DEFAULT_CARD_INSET
    const n = parseFloat(raw)
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CARD_INSET
  } catch { return DEFAULT_CARD_INSET }
}

const shiftOf = (sash: HTMLElement): number => {
  const inset = cardInset()
  return sash.dataset.lclShift === 'end' ? inset : sash.dataset.lclShift === 'start' ? -inset : 0
}

/** 全量校准:对每个 sash,几何匹配紧贴两侧的组,浮卡侧(tab 无图标=主区)记为线的偏移方向。 */
function calibrate(): void {
  const groups = Array.from(document.querySelectorAll('.dv-groupview'))
    // 右栏(布局协调器给组标的 data-lcl-loc)的内容区也是纸:主区 | 右栏这条缝两侧都是纸,线和热区居中落在接缝细线上(12-19 方案 B)。
    .map((g) => ({ r: g.getBoundingClientRect(), papery: !g.querySelector('.wb-tab--icon') || (g as HTMLElement).dataset.lclLoc === 'right' }))
    .filter((g) => g.r.width > 0 && g.r.height > 0)
  const EPS = 3
  for (const sash of document.querySelectorAll<HTMLElement>('.dv-sash')) {
    const horizontal = !!sash.closest('.dv-split-view-container.dv-horizontal')
    const r = sash.getBoundingClientRect()
    if (!r.width && !r.height) continue
    const c = horizontal ? r.left + r.width / 2 : r.top + r.height / 2
    const [sLo, sHi] = horizontal ? [r.top, r.bottom] : [r.left, r.right]
    let before: boolean | null = null // 缝前侧(左/上)组是浮卡?
    let after: boolean | null = null
    for (const g of groups) {
      const [gLo, gHi, gCrossLo, gCrossHi] = horizontal
        ? [g.r.left, g.r.right, g.r.top, g.r.bottom]
        : [g.r.top, g.r.bottom, g.r.left, g.r.right]
      if (gCrossHi <= sLo || gCrossLo >= sHi) continue // 与 sash 展向范围无重叠
      if (before === null && Math.abs(gHi - c) <= EPS) before = g.papery
      if (after === null && Math.abs(gLo - c) <= EPS) after = g.papery
    }
    // 仅一侧浮卡才偏(双浮卡=分屏,线居中等距两卡缘;双平铺=侧栏内部,线即贴边界)。
    // 方向照常标(换语言时不重算);主区满铺(inset 0)时 CSS 与 shiftOf 自然偏 0。
    const shift = before === false && after === true ? 'end' : before === true && after === false ? 'start' : ''
    if (shift) sash.dataset.lclShift = shift
    else delete sash.dataset.lclShift
  }
}

export function installSashAffordance(): () => void {
  const tick = document.createElement('div')
  tick.className = 'lcl-sash-tick'
  document.body.appendChild(tick)

  // 拖拽期间鼠标常在 sash rect 之外(view 尺寸有 min/max 钳制),记住按下的 sash 保持跟随。
  let activeSash: Element | null = null
  let raf = 0

  const place = (sash: HTMLElement, e: PointerEvent): void => {
    const horizontal = !!sash.closest('.dv-split-view-container.dv-horizontal') // 竖分界线(左右拖)
    const shift = shiftOf(sash)
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      const r = sash.getBoundingClientRect()
      // A held elastic divider can keep moving after the last pointer event.
      if (sash.dataset.lclElastic && activeSash === sash) {
        if (!sash.hasAttribute('data-lcl-dragging')) { clear(); return }
        place(sash, e)
      }
      tick.classList.add('show')
      tick.classList.toggle('h', !horizontal)
      // 视口坐标 ÷ 自身累计 zoom:tick 挂在 body 下,body 的 CSS zoom(网页 1.1/触屏 1.15)会把
      // fixed 的 left/top 再乘一遍 → 刻度离鼠标越来越远。见 menuAnchor.tsx。
      const z = zoomOf(tick)
      if (horizontal) {
        tick.style.left = `${(r.left + r.width / 2 + shift) / z}px`
        tick.style.top = `${Math.min(Math.max(e.clientY, r.top), r.bottom) / z}px`
      } else {
        tick.style.left = `${Math.min(Math.max(e.clientX, r.left), r.right) / z}px`
        tick.style.top = `${(r.top + r.height / 2 + shift) / z}px`
      }
    })
  }

  const sashOf = (t: EventTarget | null): HTMLElement | null =>
    t instanceof Element ? t.closest('.dv-sash') : null

  const onMove = (e: PointerEvent): void => {
    const sash = activeSash instanceof HTMLElement ? activeSash : sashOf(e.target)
    if (sash) place(sash, e)
    else if (tick.classList.contains('show')) {
      cancelAnimationFrame(raf)
      tick.classList.remove('show')
    }
  }
  const onDown = (e: PointerEvent): void => {
    activeSash = sashOf(e.target)
  }
  const clear = (): void => {
    activeSash = null
    cancelAnimationFrame(raf)
    tick.classList.remove('show')
  }
  const onUp = (e: PointerEvent): void => {
    if (!activeSash) return
    if (activeSash.hasAttribute('data-lcl-elastic')) { clear(); return }
    activeSash = null
    if (!sashOf(e.target)) {
      cancelAnimationFrame(raf)
      tick.classList.remove('show')
    }
  }

  // 布局结构变化(sash/组增删、面板拖动重排)→ 防抖全量重校准;聊天流等无关 mutation 快速滤掉。
  let calTimer = 0
  const scheduleCalibrate = (): void => {
    window.clearTimeout(calTimer)
    calTimer = window.setTimeout(calibrate, 120)
  }
  const structural = (n: Node): boolean =>
    n instanceof Element && (n.matches('.dv-sash, .dv-view, .dv-groupview') || !!n.querySelector('.dv-sash, .dv-groupview'))
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of [...m.addedNodes, ...m.removedNodes]) {
        if (structural(n)) {
          scheduleCalibrate()
          return
        }
      }
    }
  })
  mo.observe(document.body, { childList: true, subtree: true })
  scheduleCalibrate() // 挂载时 dockview 可能尚未 ready,首轮也走防抖

  document.addEventListener('pointermove', onMove, { passive: true })
  // Capture phase: LayoutCoordinator keeps sidebar sash presses from reaching Dockview (it drives that drag itself).
  document.addEventListener('pointerdown', onDown, { passive: true, capture: true })
  document.addEventListener('pointerup', onUp, { passive: true })
  document.addEventListener('pointercancel', clear)
  window.addEventListener('blur', clear)
  return () => {
    mo.disconnect()
    window.clearTimeout(calTimer)
    cancelAnimationFrame(raf)
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerdown', onDown, { capture: true })
    document.removeEventListener('pointerup', onUp)
    document.removeEventListener('pointercancel', clear)
    window.removeEventListener('blur', clear)
    tick.remove()
  }
}
