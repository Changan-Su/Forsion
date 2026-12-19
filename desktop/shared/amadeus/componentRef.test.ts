// 插件组件引用(组件 id + 参数)的键与看板围栏:同一组参数恒为同一个键;不合规的参数一律拒;
// 两张不同参数的同一组件在板上是两张,拿掉一张不连带另一张(去重按完整键,不按组件 id)。
import { describe, expect, it } from 'vitest'
import { componentKey, isComponentKey, paramsJson, parseComponentKey } from './componentRef'
import { addWidgetToBoard, parseWidgetRef, readBoardWidgets, removeWidgetFromBoard, widgetRefSource } from './widgetBoard'

describe('componentKey', () => {
  it('键序、空白不同的同一组参数 → 同一个键;能解回参数', () => {
    const a = componentKey('forsion-luoshu', 'post', { kind: 'post', id: 'x1' })!
    const b = componentKey('forsion-luoshu', 'post', JSON.parse('{ "id": "x1",  "kind": "post" }'))!
    expect(a).toBe(b)
    expect(isComponentKey(a)).toBe(true)
    expect(parseComponentKey(a)).toEqual({ pluginId: 'forsion-luoshu', widgetId: 'post', params: { id: 'x1', kind: 'post' } })
  })
  it('中文和反引号:反引号转义成 \\u0060,围栏撑不破', () => {
    const k = componentKey('p', 'w', { t: '雨后 ``` 小路' })!
    expect(paramsJson(parseComponentKey(k)!.params)).not.toContain('`')
    expect(parseComponentKey(k)!.params).toEqual({ t: '雨后 ``` 小路' })
  })
  it('不合规的拒:插件 / 组件 id、非对象、函数、NaN、太深、超过 1 KB', () => {
    expect(componentKey('Bad', 'w', {})).toBeNull()
    expect(componentKey('p', 'W_', {})).toBeNull()
    expect(componentKey('p', 'w', [1] as never)).toBeNull()
    expect(componentKey('p', 'w', { f: () => 1 })).toBeNull()
    expect(componentKey('p', 'w', { n: NaN })).toBeNull()
    expect(componentKey('p', 'w', { a: { b: { c: { d: { e: 1 } } } } })).toBeNull()
    expect(componentKey('p', 'w', { s: 'x'.repeat(1100) })).toBeNull()
    expect(componentKey('p', 'w', { d: new Date() })).toBeNull()
  })
  it('非规范形的键(手改的)不认:一组参数只有一个身份', () => {
    const json = '{"kind":"post","id":"x1"}' // 键序没排
    const raw = Buffer.from(json).toString('base64url')
    expect(parseComponentKey(`pw:p/w~${raw}`)).toBeNull()
    expect(parseComponentKey('w_abc')).toBeNull()
  })
})

describe('看板围栏', () => {
  const k1 = componentKey('forsion-luoshu', 'post', { kind: 'post', id: 'a' })!
  const k2 = componentKey('forsion-luoshu', 'post', { kind: 'post', id: 'b' })!
  it('写成 component + params 两行,读回同一个键;scope 保留', () => {
    const src = widgetRefSource({ id: k1, scope: 'all' })
    expect(src).toBe('```widget\ncomponent: forsion-luoshu/post\nparams: {"id":"a","kind":"post"}\nscope: all\n```')
    expect(parseWidgetRef(src)).toEqual({ id: k1, scope: 'all' })
    expect(parseWidgetRef('```widget\ncomponent: forsion-luoshu/post\n```')?.id).toBe(componentKey('forsion-luoshu', 'post', {}))
    expect(parseWidgetRef('```widget\ncomponent: Bad/post\nparams: {}\n```')).toBeNull()
    expect(parseWidgetRef('```widget\ncomponent: p/w\nparams: {oops\n```')).toBeNull()
  })
  it('同一组件两组参数是两张;拿掉一张,另一张和 Agent 小组件都还在', () => {
    let raw = addWidgetToBoard(null, 'Dashboards/今天.dashboard.md', '今天', { id: 'w_agent1' })
    if (!raw.ok) throw new Error(raw.error)
    for (const id of [k1, k2, k1]) {
      const r = addWidgetToBoard(raw.text, 'Dashboards/今天.dashboard.md', '今天', { id })
      if (!r.ok) throw new Error(r.error)
      if (r.changed) raw = r
    }
    const ids = (t: string) => { const b = readBoardWidgets(t, 'Dashboards/今天.dashboard.md'); return b.ok ? b.items.map((w) => w.ref.id) : [] }
    expect(ids(raw.text)).toEqual(['w_agent1', k1, k2])
    const r = removeWidgetFromBoard(raw.text, 'Dashboards/今天.dashboard.md', k1)
    if (!r.ok) throw new Error(r.error)
    expect(ids(r.text)).toEqual(['w_agent1', k2])
  })
})
