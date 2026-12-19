/**
 * 主页上按卡 id 找到那张卡(系统桌面小组件点按 / forsion://widget/<id>,deepLinkInstall.focusHomeWidget 用)。
 * 经典主页:栏 / 下排里的卡是 data-home-id;窄窗下侧栏收成图标条时是 data-home-strip-id(要点开浮层)。
 * 主页是仪表盘:卡外壳上的 data-dash-home-id(widgetBoard.homeIdOfBlock 算的,插件组件 = plugin:<插件>/<组件>,
 * Agent 小组件 = w_…);只认主页容器(.home-grid)里的;同一个组件摆了几张,取文档顺序第一张。
 */
export type HomeCardHit = { el: HTMLElement; strip: boolean }

/** 按属性值逐个比对,不把 id 拼进选择器(id 来自外部链接)。 */
const byAttr = (root: ParentNode, attr: string, id: string): HTMLElement | null =>
  [...root.querySelectorAll<HTMLElement>(`[${attr}]`)].find((el) => el.getAttribute(attr) === id) ?? null

export function findHomeCard(root: ParentNode, id: string): HomeCardHit | null {
  const card = byAttr(root, 'data-home-id', id)
  if (card) return { el: card, strip: false }
  const strip = byAttr(root, 'data-home-strip-id', id)
  if (strip) return { el: strip, strip: true }
  // 仪表盘卡只在主页容器里找:同一窗口里别的仪表盘(侧栏 / 拆出的面板)也带这个属性
  for (const home of root.querySelectorAll('.home-grid')) {
    const dash = byAttr(home, 'data-dash-home-id', id)
    if (dash) return { el: dash, strip: false }
  }
  return null
}
