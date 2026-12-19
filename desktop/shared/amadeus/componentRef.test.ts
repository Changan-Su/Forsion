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

describe('Codex 中途复核补的', () => {
  const LS = String.fromCharCode(0x2028)
  it('U+2028 转义:围栏按行读也读回同一组参数;两组不同参数不塌成一个', () => {
    const k = componentKey('p', 'w', { t: `a${LS}b` })!
    const src = widgetRefSource({ id: k })
    expect(src.includes(LS)).toBe(false)
    expect(parseWidgetRef(src)?.id).toBe(k)
    expect(k).not.toBe(componentKey('p', 'w', {}))
  })
  it('__proto__ / constructor 键名拒;按 UTF-8 字节算上限,编得出的键都能解回', () => {
    expect(componentKey('p', 'w', JSON.parse('{"__proto__":null,"id":1}'))).toBeNull()
    expect(componentKey('p', 'w', { constructor: 1 })).toBeNull()
    expect(componentKey('p', 'w', { a: '雪'.repeat(352) })).toBeNull()
    const k = componentKey('p', 'w', { a: '雪'.repeat(300) })!
    expect(isComponentKey(k)).toBe(true)
  })
  it('一块里几道围栏连着(中间有段落)不认;老围栏有合法 id 就是 Agent 小组件;params 写坏 / 空的不当 {}', () => {
    expect(parseWidgetRef('```widget\nid: w_a\n```\n\n一段话\n\n```widget\ncomponent: p/w\n```')).toBeNull()
    expect(parseWidgetRef('```widget\nid: w_old\ncomponent: p/w\n```')).toEqual({ id: 'w_old' })
    expect(parseWidgetRef('```widget\ncomponent: p/w\nparams:\n```')).toBeNull()
  })
  it('板上有读不懂的插件组件围栏 → 拒写;摆不合法的 id(别名键、乱写)→ 拒', () => {
    const ok = addWidgetToBoard(null, 'B.dashboard.md', 'B', { id: componentKey('p', 'w', {})! })
    if (!ok.ok) throw new Error(ok.error)
    const broken = ok.text.replace('params: {}', 'params: {oops')
    expect(addWidgetToBoard(broken, 'B.dashboard.md', 'B', { id: 'w_x' }).ok).toBe(false)
    const alias = `pw:p/w~${Buffer.from('{ "a":1 }').toString('base64url')}`
    expect(addWidgetToBoard(ok.text, 'B.dashboard.md', 'B', { id: alias }).ok).toBe(false)
    expect(addWidgetToBoard(ok.text, 'B.dashboard.md', 'B', { id: 'nope' }).ok).toBe(false)
  })
})
