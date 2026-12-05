/** 激活的标签滚进它那一排标签的可见区(12-04 用户:「打开一个文件、自动跳过去之后,标签栏也该跟着过去」)。
 *  dockview 自己在 Tabs.setActivePanel 里做过一份,但它只累加各标签的 clientWidth(不算标签间距),而且在新标签的
 *  标题到位(宽度变化)之前就算完:越靠后的标签偏得越多,新开在末尾的那枚常整枚落在溢出区外(e2e:wikinav B 量过)。
 *  这里按真实矩形算(界面缩放下矩形与滚动坐标不同尺,按 offsetWidth / 矩形宽折算),并在标签宽度稳定前跟一小会儿。 */

/** 激活后这么久之内,标签或标签栏一变宽窄就再对一次:标题晚到(笔记读完盘才定名)会把刚滚好的标签撑出去;
 *  右边的「⌄ N」溢出按钮在新标签排进去之后才出现 / 换位数变宽,会把标签栏挤窄(e2e 实测差 6–42px)。 */
const FOLLOW_MS = 1500
/** 滚到之后与标签栏边缘留的空隙(px,矩形尺)。 */
const PAD = 8
const followers = new WeakMap<Element, () => void>()

/** 一枚标签不在(或只露一截在)它那一排的可见区里 → 滚到刚好整枚露出;已经整枚可见就不动。 */
export function revealTabEl(tab: HTMLElement): void {
  const list = tab.closest<HTMLElement>('.dv-tabs-container')
  if (!list || list.scrollWidth <= list.clientWidth + 1) return
  const lr = list.getBoundingClientRect()
  const tr = tab.getBoundingClientRect()
  if (!lr.width || !tr.width) return
  let delta = 0
  // 比一排还宽的标签:左对齐(先保住图标和标题开头)
  if (tr.left < lr.left - 0.5 || tr.width > lr.width - 2 * PAD) delta = tr.left - lr.left - PAD
  else if (tr.right > lr.right + 0.5) delta = tr.right - lr.right + PAD
  if (!delta) return
  list.scrollLeft += delta * (list.offsetWidth / lr.width)
}

/** 组里当前激活的那枚标签滚进可见区,并在 FOLLOW_MS 内跟住它的宽度变化。下一帧再量:激活当拍新标签可能还没排版。 */
export function followActiveTab(groupEl: HTMLElement | null | undefined): void {
  if (!groupEl || typeof requestAnimationFrame !== 'function') return
  requestAnimationFrame(() => {
    const tab = groupEl.querySelector<HTMLElement>('.dv-tabs-container .dv-tab.dv-active-tab')
    if (!tab) return
    followers.get(groupEl)?.()
    revealTabEl(tab)
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(() => { if (tab.isConnected && tab.classList.contains('dv-active-tab')) revealTabEl(tab) })
    ro.observe(tab)
    const list = tab.closest('.dv-tabs-container')
    if (list) ro.observe(list)
    // 用户自己拨标签栏(滚轮 / 按下拖动)就不再跟:别在 1.5s 里把人家刚翻到的旧标签拽回来(Codex 评审)
    const stop = (): void => {
      ro.disconnect()
      clearTimeout(timer)
      list?.removeEventListener('wheel', stop)
      list?.removeEventListener('pointerdown', stop)
      if (followers.get(groupEl) === stop) followers.delete(groupEl)
    }
    list?.addEventListener('wheel', stop, { passive: true })
    list?.addEventListener('pointerdown', stop)
    const timer = setTimeout(stop, FOLLOW_MS)
    followers.set(groupEl, stop)
  })
}
