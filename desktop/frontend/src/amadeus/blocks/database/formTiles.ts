/** 选择题的选项横排还是竖排。公开的填写页也加载,别引别的模块。 */

/** 和 formControl.css 的 .fq-tiles 一致:一格最窄多少、格子之间多宽、一格里文字以外占多宽(左右留白 + 圆点 + 间距)。 */
export const TILE = { min: 132, gap: 6, chrome: 48 }
/** 横着排时每一项都能写在一行里。有一项写不下就整题改竖排。 */
export function tilesFit(textWidths: number[], width: number): boolean {
  if (width <= 0) return true // 还没排版(藏着的页签),别先跳成竖排
  const min = Math.min(TILE.min, width)
  const cols = Math.max(1, Math.floor((width + TILE.gap) / (min + TILE.gap)))
  const room = (width - TILE.gap * (cols - 1)) / cols - TILE.chrome
  return textWidths.every((w) => Math.ceil(w) <= room)
}
