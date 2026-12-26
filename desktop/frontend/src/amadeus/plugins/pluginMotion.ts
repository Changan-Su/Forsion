/** 插件界面的宿主动效里 CSS 做不到的两件事(关键帧在 base.css 的 data-motion="list" / "shake")。
 *  数值与写法:docs/customization/ui-components.md「宿主自动给的动效」。量法:desktop/scripts/plugin-motion.check.cjs。 */
import { motion } from '../../theme/motionTokens'
import { reducedMotion } from '@lcl/engine/spring'

const KIND: Record<string, string> = { 'ui-list-in': 'list', 'ui-shake': 'shake' }

/** 放完就把 `list` / `shake` 从 data-motion 上摘掉。留着的话,面板藏起来再显示时关键帧会从头再放一遍,
 *  同一个节点第二次答错也晃不起来(属性没变,动画不重启)。返回停止监听的函数。 */
export function settleMotion(surface: Element): () => void {
  const over = (e: Event): void => {
    const { animationName: name, target } = e as AnimationEvent
    const kind = KIND[name]
    if (!kind || !(target instanceof Element)) return
    const box = kind === 'list' ? target.parentElement : target
    const words = box?.getAttribute('data-motion')?.split(/\s+/).filter(Boolean) ?? []
    if (!box || !words.includes(kind)) return
    // 列表要等最后一行;刚被插件重新挂上的那一次也还在放,留给它自己的结束事件
    const moving = kind === 'list' ? [...box.children] : [box]
    if (moving.some((n) => n.getAnimations().some((a) => (a as CSSAnimation).animationName === name))) return
    const rest = words.filter((w) => w !== kind).join(' ')
    if (rest) box.setAttribute('data-motion', rest)
    else box.removeAttribute('data-motion')
  }
  surface.addEventListener('animationend', over)
  surface.addEventListener('animationcancel', over) // 放到一半被藏起来
  return () => {
    surface.removeEventListener('animationend', over)
    surface.removeEventListener('animationcancel', over)
  }
}

const sliding = new WeakMap<Element, Animation>()

/** ctx.ui.slideFrom:`el` 已经在新位置上,从 `from`(重画前量的 getBoundingClientRect())滑过来。没有旧位置、没挪动、
 *  元素不在页面上、减少动态效果时什么都不做。用叠加的 `translate`,不碰元素自己的位移和正在放的进场 / 晃动。 */
export function slideFrom(el: Element | null | undefined, from: { left: number; top: number } | null | undefined): void {
  if (!el?.isConnected || !from) return
  sliding.get(el)?.cancel() // 同一个节点上一次还没滑完:先停掉,下面量到的才是新位置
  if (reducedMotion()) return
  const to = el.getBoundingClientRect()
  // 量到的是屏幕像素,translate 用元素自己的像素,中间差一个界面缩放
  const zoom = (el as Element & { currentCSSZoom?: number }).currentCSSZoom || 1
  const dx = (from.left - to.left) / zoom, dy = (from.top - to.top) / zoom
  if (!to.width || !to.height || !(Math.abs(dx) + Math.abs(dy) >= 0.5)) return
  sliding.set(el, el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
    { duration: motion.ms('slow'), easing: motion.css('surface'), composite: 'add' }))
}
