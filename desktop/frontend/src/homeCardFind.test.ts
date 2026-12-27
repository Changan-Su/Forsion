// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { findHomeCard } from './homeCardFind'

const dom = (html: string): HTMLElement => { const d = document.createElement('div'); d.innerHTML = html; return d }

describe('findHomeCard(系统桌面小组件点按落到主页找卡)', () => {
  it('插件画的主页:data-home-id 优先,收起的图标条其次', () => {
    const root = dom('<button data-home-strip-id="plugin:forsion-calendar/todo"></button><div data-home-id="plugin:forsion-calendar/todo" id="c"></div>')
    expect(findHomeCard(root, 'plugin:forsion-calendar/todo')).toEqual({ el: root.querySelector('#c'), strip: false })
    const narrow = dom('<button data-home-strip-id="plugin:forsion-calendar/todo" id="s"></button>')
    expect(findHomeCard(narrow, 'plugin:forsion-calendar/todo')).toEqual({ el: narrow.querySelector('#s'), strip: true })
  })
  it('仪表盘主页:只在主页容器里按 data-dash-home-id 找(别的仪表盘不算),几张同组件取第一张;没摆就是 null', () => {
    const root = dom('<div data-dash-home-id="plugin:forsion-calendar/todo" id="other"></div><div class="home-grid"><div class="dash3-card" data-dash-home-id="w_abc" id="w"></div><div data-dash-home-id="plugin:forsion-calendar/todo" id="a"></div><div data-dash-home-id="plugin:forsion-calendar/todo" id="b"></div></div>')
    expect(findHomeCard(root, 'plugin:forsion-calendar/todo')?.el.id).toBe('a')
    expect(findHomeCard(root, 'w_abc')?.el.id).toBe('w')
    expect(findHomeCard(root, 'plugin:forsion-calendar/today')).toBeNull()
  })
  it('id 不拼进选择器:带引号 / 括号的也只按原值比', () => {
    const root = dom('<div class="home-grid"><div data-dash-home-id="x" id="x"></div></div>')
    expect(findHomeCard(root, 'x"], [id="x')).toBeNull()
    expect(findHomeCard(root, 'x')?.el.id).toBe('x')
  })
})
