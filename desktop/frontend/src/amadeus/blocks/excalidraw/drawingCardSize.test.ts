/** 笔记里白板卡片的缺省高度:按场景包围盒的比例算(不等引擎挂上再量),夹到 [240, 640]。 */
import { describe, it, expect } from 'vitest'
import { autoCardHeight, sceneBounds, CARD_EMPTY_H, CARD_MAX_H, CARD_MIN_H } from './drawingCardSize'

describe('sceneBounds', () => {
  it('跳过已删除;框按 x/y/宽高', () => {
    expect(sceneBounds([
      { x: 10, y: 20, width: 100, height: 50 },
      { x: -500, y: -500, width: 10, height: 10, isDeleted: true },
    ])).toEqual({ minX: 10, minY: 20, maxX: 110, maxY: 70 })
  })
  it('线 / 箭头 / 手绘按 points 算(点可以往负方向走)', () => {
    expect(sceneBounds([{ x: 100, y: 100, width: 80, height: 40, points: [[0, 0], [-80, 40]] }]))
      .toEqual({ minX: 20, minY: 100, maxX: 100, maxY: 140 })
  })
  it('旋转 90° 的框按转过的四角算', () => {
    const b = sceneBounds([{ x: 0, y: 0, width: 200, height: 100, angle: Math.PI / 2 }])!
    expect(Math.round(b.minX)).toBe(50)
    expect(Math.round(b.maxX)).toBe(150)
    expect(Math.round(b.minY)).toBe(-50)
    expect(Math.round(b.maxY)).toBe(150)
  })
  it('没有元素 → null', () => {
    expect(sceneBounds([])).toBeNull()
    expect(sceneBounds(null)).toBeNull()
  })
})

describe('autoCardHeight', () => {
  it('内容铺满卡宽:宽 720 的卡、600×340 的内容 → 上下留白 152 + 340×1.12', () => {
    expect(autoCardHeight([{ x: 0, y: 0, width: 600, height: 340 }], 720)).toBe(533)
  })
  it('夹到 [240, 640]', () => {
    expect(autoCardHeight([{ x: 0, y: 0, width: 1000, height: 20 }], 720)).toBe(CARD_MIN_H)
    expect(autoCardHeight([{ x: 0, y: 0, width: 200, height: 2000 }], 720)).toBe(CARD_MAX_H)
  })
  it('缩放封顶 2(很小的内容不会把卡撑满)', () => {
    expect(autoCardHeight([{ x: 0, y: 0, width: 100, height: 100 }], 720)).toBe(152 + 200)
  })
  it('空白板 / 还没量到宽 → 缺省高', () => {
    expect(autoCardHeight([], 720)).toBe(CARD_EMPTY_H)
    expect(autoCardHeight([{ x: 0, y: 0, width: 10, height: 10 }], 0)).toBe(CARD_EMPTY_H)
  })
})
