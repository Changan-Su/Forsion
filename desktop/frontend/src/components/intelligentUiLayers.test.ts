// @vitest-environment happy-dom
// 原生分层结构图(layers 块):真组件渲染。钉:栏数写在 data-columns 上(排版交给 container query)、块标题即图标题、
// tone 只落 strong / warn、badge、栏底说明、row 连线条数与落点(同 fs-layers 的 lyLink),文字是文本节点不是 HTML。
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { IntelligentUi } from './IntelligentUi'
import { layerLinkLefts } from './IntelligentUiLayers'
import type { ToolEvent } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const mount = (doc: unknown) => {
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  act(() => root.render(React.createElement(IntelligentUi, {
    event: { id: `call-${Math.random()}`, name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }), done: true, result: 'Intelligent UI rendered: x', isError: false } as unknown as ToolEvent,
    live: false,
  })))
  return { host, unmount: () => { act(() => root.unmount()); host.remove() } }
}
const FOUR = [
  { label: 'A 源码分支', layers: [{ label: '插件的文件', items: [{ label: '改动 1', tone: 'warn' }, '改动 2'], detail: '改动和原代码混在一起' }], notes: ['作者出新版 → 文本合并', '一处冲突，整份跑不了'] },
  { label: 'B 拓展包', badge: '建议', layers: [{ row: [{ label: '拓展 1' }, { label: '拓展 2' }, { label: '拓展 3' }] }, { label: '宿主的挂接表', detail: '用的时候合成' }, { label: '原插件', tone: 'strong' }], notes: ['逐条看锚点'] },
  { label: 'C 组件式内核', layers: [{ label: '拓展 = 组件' }, { label: '<b>新内核</b>', tone: 'focus' }] },
  { label: 'D 覆盖层', layers: [{ label: '我的调整' }, { label: '原插件', tone: 'strong' }], notes: ['永远不会坏'] },
]
const doc = (columns: unknown[], extra: Record<string, unknown> = {}) => ({ version: 1, id: 'ly', title: 'Card', inputs: [], resources: [],
  blocks: [{ id: 'fig', kind: 'layers', title: '四种做法', caption: '底注', columns, ...extra }] })

describe('native layers block', () => {
  it('draws one figure: the block title is its heading, columns counted for the container query, caption below', () => {
    const { host, unmount } = mount(doc(FOUR))
    const fig = host.querySelector('figure.iui-layers')!
    expect(fig).not.toBeNull()
    const title = fig.querySelector('h4.iui-ly-title')!
    expect(title.textContent).toBe('四种做法')
    expect(fig.getAttribute('aria-labelledby')).toBe(title.id)
    // 外层不再另画一个 h4(OWN_TITLE)
    expect(host.querySelectorAll('.iui-block-layers h4')).toHaveLength(1)
    expect(fig.querySelector('.iui-ly-cols')!.getAttribute('data-columns')).toBe('4')
    expect(fig.querySelectorAll('.iui-ly-col')).toHaveLength(4)
    expect(fig.querySelector('figcaption')!.textContent).toBe('底注')
    unmount()
  })

  it('tone, badge, items, detail and notes as in fs-layers; unknown tones are not drawn', () => {
    const { host, unmount } = mount(doc(FOUR))
    const cols = [...host.querySelectorAll('.iui-ly-col')]
    expect(cols[1].querySelector('.iui-ly-badge')!.textContent).toBe('建议')
    expect(cols[0].querySelector('.iui-ly-badge')).toBeNull()
    expect([...host.querySelectorAll('[data-tone]')].map(e => e.getAttribute('data-tone'))).toEqual(['warn', 'strong', 'strong'])
    expect([...cols[0].querySelectorAll('.iui-ly-item')].map(e => e.textContent)).toEqual(['改动 1', '改动 2'])
    // 小条在说明之前(同 fs-layers 的追加次序)
    const box = cols[0].querySelector('.iui-ly-box')!
    expect([...box.children].map(e => e.className)).toEqual(['iui-ly-label', 'iui-ly-items', 'iui-ly-detail'])
    expect([...cols[0].querySelectorAll('.iui-ly-notes li')].map(e => e.textContent)).toEqual(['作者出新版 → 文本合并', '一处冲突，整份跑不了'])
    expect(cols[2].querySelector('.iui-ly-notes')).toBeNull()
    // 文字一律文本节点
    expect(cols[2].querySelector('b')).toBeNull()
    expect(cols[2].textContent).toContain('<b>新内核</b>')
    unmount()
  })

  it('connectors: a three-box row fans in, each link is hidden from screen readers', () => {
    const { host, unmount } = mount(doc(FOUR))
    const b = host.querySelectorAll('.iui-ly-col')[1]
    const links = [...b.querySelectorAll('.iui-ly-link')]
    expect(links).toHaveLength(2)
    expect(links.every(l => l.getAttribute('aria-hidden') === 'true')).toBe(true)
    expect(links.map(l => l.querySelectorAll('i').length)).toEqual([3, 1])
    expect((b.querySelector('.iui-ly-row') as HTMLElement).style.getPropertyValue('--iui-ly-k')).toBe('3')
    unmount()
  })

  it('link positions match fs-layers lyLink: box centres, never the gap', () => {
    const row = (k: number) => ({ row: Array.from({ length: k }, (_, i) => ({ label: `b${i}` })) })
    expect(layerLinkLefts({ label: 'top' }, row(2))).toEqual(['calc(25% + -1.5px)', 'calc(75% + 1.5px)'])
    expect(layerLinkLefts(row(3), { label: 'bottom' })).toHaveLength(3)
    expect(layerLinkLefts(row(2), row(3))).toHaveLength(3)
    expect(layerLinkLefts({ label: 'a' }, { label: 'b' })).toEqual(['calc(50% + 0px)'])
  })

  it('a single column says so; an untitled figure has no heading', () => {
    const { host, unmount } = mount(doc([FOUR[0]], { title: undefined }))
    expect(host.querySelector('.iui-ly-cols')!.getAttribute('data-columns')).toBe('1')
    expect(host.querySelector('.iui-ly-title')).toBeNull()
    expect(host.querySelector('figure.iui-layers')!.hasAttribute('aria-labelledby')).toBe(false)
    unmount()
  })
})
