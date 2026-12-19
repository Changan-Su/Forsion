// @vitest-environment happy-dom
// 数据脸的画法(12-19):三档版式、纯文本不解析 Markdown、读失败保留上一份并写「暂时读不到」、没有上一份时聊天退回通用记录、
// 不认识的版式写「更新 Forsion 后显示」、{ deleted: true } 报「已删除」。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const { DataFaceBody, WidgetDataFace, ManifestDataFace, MANIFEST_PROVIDE_WAIT_MS } = await import('./WidgetDataFace')
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const { provideWidgetDataFn, resetPluginWidgetsForTest, invalidatePluginWidget } = await import('../amadeus/plugins/pluginWidgets')
const { useWidgetDeleted } = await import('../amadeus/plugins/widgetFaces')

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); resetPluginWidgetsForTest() })
const render = (el: Parameters<Root['render']>[0]) => act(() => root.render(el))
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
const q = (sel: string) => host.querySelector(sel)

describe('DataFaceBody', () => {
  it('stat:小档不画 delta,中档画、tone warn 带上;大档居中', () => {
    const face = { layout: 'stat' as const, value: '12', unit: '篇', label: '本周发帖', delta: '+3', tone: 'warn' as const }
    render(h(DataFaceBody, { face, tier: 's' }))
    expect(q('.dface-stat-value')!.textContent).toBe('12篇')
    expect(q('.dface-stat-delta')).toBeNull()
    render(h(DataFaceBody, { face, tier: 'm' }))
    expect(q('.dface-stat-delta')!.getAttribute('data-tone')).toBe('warn')
    render(h(DataFaceBody, { face, tier: 'l' }))
    expect(q('.dface-stat')!.getAttribute('data-tier')).toBe('l')
  })
  it('progress:小档圆环 + 百分比;中档条 + 「6 / 10」;大档多 meta', () => {
    const face = { layout: 'progress' as const, done: 6, total: 10, label: '本月阅读', meta: '还差 4 本' }
    render(h(DataFaceBody, { face, tier: 's' }))
    expect(q('.dface-ring svg')).not.toBeNull()
    expect(q('.dface-ring-mid')!.textContent).toBe('60%')
    render(h(DataFaceBody, { face, tier: 'm' }))
    expect(q('.dface-prog-count')!.textContent).toBe('6 / 10')
    expect((q('.dface-bar > i') as HTMLElement).style.width).toBe('60%')
    expect(q('.dface-prog-sub')).toBeNull()
    render(h(DataFaceBody, { face, tier: 'l' }))
    expect(q('.dface-prog-sub')!.textContent).toBe('还差 4 本')
  })
  it('item:小档只有标题 + 来源不画图;中档缩略图 + 摘要;文字原样(不解析 Markdown / HTML)', () => {
    const face = { layout: 'item' as const, title: '**粗** <b>x</b>', text: '[链接](https://a.test)', source: '示例帖子', time: '2 小时前', thumb: { data: 'data:image/png;base64,AAAA' } }
    // 没有 url、也没有缺省去处:不能点、不显示手型
    render(h(DataFaceBody, { face, tier: 'm', onOpen: () => {} }))
    expect(q('[data-clickable]')).toBeNull()
    render(h(DataFaceBody, { face: { ...face, url: 'forsion://space/x' }, tier: 'm', onOpen: () => {} }))
    expect(q('[data-clickable]')).not.toBeNull()
    render(h(DataFaceBody, { face, tier: 's' }))
    expect(q('img')).toBeNull()
    expect(q('.dface-src')!.textContent).toBe('示例帖子 · 2 小时前')
    render(h(DataFaceBody, { face, tier: 'm' }))
    expect(q('img.dface-thumb')!.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(q('.dface-item-title')!.textContent).toBe('**粗** <b>x</b>')
    expect(q('.dface-item-title b')).toBeNull()
    expect(q('a')).toBeNull()
    // 包内相对路径换不了地址就不画图
    render(h(DataFaceBody, { face: { ...face, thumb: { asset: 'assets/a.png' } }, tier: 'm', thumbUrl: () => null }))
    expect(q('img')).toBeNull()
  })
  it('list 走列表卡那套截行;unsupported 写「更新 Forsion 后显示」', () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ id: String(i), title: `r${i}` }))
    render(h(DataFaceBody, { face: { layout: 'list' as const, list: { rows } }, tier: 'm' }))
    expect(host.querySelectorAll('.hp-wl-row').length).toBe(4)
    render(h(DataFaceBody, { face: { layout: 'unsupported' as const }, tier: 'm' }))
    expect(q('[data-face="unsupported"]')!.textContent).toMatch(/更新 Forsion|Update Forsion/)
  })
})

describe('WidgetDataFace(取数 + 状态)', () => {
  const item = { id: 'w', title: 'x', data: () => null }
  const props = (extra = {}) => ({ pluginId: 'p', widgetId: 'w', params: {}, tier: 'm' as const, surface: 'dashboard' as const, widgetKey: 'k', item, ...extra })
  it('读失败保留上一份并标「暂时读不到」;没有上一份时聊天画通用记录', async () => {
    let fail = false
    provideWidgetDataFn('p', 'w', (() => { if (fail) throw new Error('x'); return { layout: 'stat', value: '7', label: 'n' } }) as never)
    render(h(WidgetDataFace, props()))
    await flush()
    expect(q('.dface-stat-value')!.textContent).toBe('7')
    fail = true
    invalidatePluginWidget('p', 'w')
    await flush()
    expect(q('.dface-stat-value')!.textContent).toBe('7')
    expect(q('[data-face-stale]')).not.toBeNull()
    render(h(WidgetDataFace, props({ params: { id: 'other' }, failedFallback: h('i', { id: 'generic' }) })))
    await flush()
    expect(q('#generic')).not.toBeNull()
  })
  it('{ deleted: true } = markDeleted', async () => {
    provideWidgetDataFn('p', 'w', (() => ({ deleted: true })) as never)
    render(h(WidgetDataFace, props()))
    await flush()
    expect(useWidgetDeleted.getState().keys.k).toBe(item)
  })
})

describe('ManifestDataFace(manifest 写了非 list 版式)', () => {
  const props = { pluginId: 'p', widgetId: 'w', layout: 'stat' as const, tier: 'm' as const, surface: 'dashboard' as const }
  afterEach(() => { vi.useRealTimers(); usePluginStore.setState({ activeIds: [] }) })
  it('插件没 provide:等 10 秒或插件已激活,就退回「暂时没有内容」,不一直转圈;provide 了照常画', async () => {
    vi.useFakeTimers()
    usePluginStore.setState({ activeIds: [] })
    render(h(ManifestDataFace, props))
    expect(q('[data-face="loading"]')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(MANIFEST_PROVIDE_WAIT_MS) })
    expect(q('[data-face="loading"]')).toBeNull()
    expect(q('[data-face="none"]')!.textContent).toMatch(/暂时没有内容|Nothing here yet/)
    act(() => root.unmount()); root = createRoot(host)
    // 插件已激活却没 provide:不等 10 秒
    usePluginStore.setState({ activeIds: ['p'] })
    render(h(ManifestDataFace, props))
    expect(q('[data-face="none"]')).not.toBeNull()
    vi.useRealTimers()
    const { providePluginWidget } = await import('../amadeus/plugins/pluginWidgets')
    act(() => { providePluginWidget('p', 'w', (() => ({ layout: 'stat', value: '3', label: 'n' })) as never) })
    await flush()
    expect(q('.dface-stat-value')!.textContent).toBe('3')
  })
})
