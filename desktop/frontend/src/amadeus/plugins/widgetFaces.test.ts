// 插件自绘组件(ctx.registerWidget):注册形状、认领(只认自家引擎半身名下的工具,名单没拉到不认)、
// 一条回复里同一参数只留最后一张、超过 5 张收起;停用即摘;旧的结果卡片照旧认领。
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolEvent } from '../../types'

const { usePluginStore } = await import('./pluginStore')
const { toolCardOf, useEngineTools, __resetToolCards } = await import('./toolResultCards')
const { claimWidget, normalizeWidget, planWidgetCards, widgetAsRenderer, markWidgetDeleted, useWidgetDeleted } = await import('./widgetFaces')
type Ctx = import('./types').PluginContext
type Plugin = import('./types').AmadeusPlugin

const bundle = (enginePlugins: string[]) => ({ agents: [], enginePlugins, skills: [], spaces: [] })
const mount = (): void => {}
function ctxOf(id: string, over: Partial<Plugin> = {}): Ctx {
  let ref: Ctx | null = null
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id, name: id, version: '0', setup: (c) => { ref = c }, ...over }])
  return ref!
}
const done = (id: string, name: string, args: unknown, result = '{"id":"p1"}'): ToolEvent => ({ id, name, done: true, result, arguments: JSON.stringify(args) })
const post = { tool: 'local_feed', match: (c: { args: unknown }) => (c.args as { action?: string }).action === 'post', params: (c: { result: string }) => ({ id: JSON.parse(c.result).id }) }

beforeEach(() => { __resetToolCards(); useWidgetDeleted.setState({ keys: {} }) })

describe('normalizeWidget', () => {
  it('收紧形状:id 合规、有 mount 和名字;坏的 tools / sizes / library 只丢那一项', () => {
    expect(normalizeWidget({ id: 'Post', title: 'x', mount })).toBeNull()
    expect(normalizeWidget({ id: 'post', mount })).toBeNull()
    expect(normalizeWidget({ id: 'post', title: 'x' })).toBeNull()
    const w = normalizeWidget({ id: 'post', title: { zh: '帖子', en: 'Post' }, mount, sizes: ['lg', 'huge'], tools: [post, { tool: 'x' }], library: { params: { f: () => 1 } } })!
    expect(w.sizes).toEqual(['lg'])
    expect(w.tools!.map((t) => t.tool)).toEqual(['local_feed'])
    expect(w.library).toBeUndefined()
    expect(normalizeWidget({ id: 'p', title: 'x', mount })!.sizes).toEqual(['md', 'wide', 'lg', 'full'])
  })
  it('数据脸(12-19):mount 和 data 至少一个;只有 data 也收,private 只认 true', () => {
    const data = () => ({ layout: 'stat', value: '1', label: 'x' })
    const d = normalizeWidget({ id: 'stat', title: 'x', data, private: true })!
    expect(d.mount).toBeUndefined()
    expect(d.data).toBe(data)
    expect(d.private).toBe(true)
    expect(normalizeWidget({ id: 'stat', title: 'x', data, private: 'yes' })!.private).toBeUndefined()
    expect(normalizeWidget({ id: 'stat', title: 'x', data: 'nope' })).toBeNull()
  })
})

describe('认领', () => {
  const item = normalizeWidget({ id: 'post', title: 'x', mount, tools: [post] })!
  const w = [{ pluginId: 'luoshu', item }]
  const call = { tool: 'local_feed', args: { action: 'post' }, result: '{"id":"p1"}' }
  it('自家工具 + match + 合规参数 → 认,键带参数;别家 / 名单没拉到 / params 抛错或为空 → 不认', () => {
    expect(claimWidget(w, () => true, call)?.params).toEqual({ id: 'p1' })
    expect(claimWidget(w, () => false, call)).toBeUndefined()
    expect(claimWidget(w, () => true, { ...call, args: { action: 'list' } })).toBeUndefined()
    expect(claimWidget(w, () => true, { ...call, result: 'Error: x' })).toBeUndefined()
    const nul = [{ pluginId: 'luoshu', item: normalizeWidget({ id: 'post', title: 'x', mount, tools: [{ tool: 'local_feed', params: () => null }] })! }]
    expect(claimWidget(nul, () => true, call)).toBeUndefined()
  })

  it('registerWidget → toolCardOf 先认组件,再认旧结果卡片;停用即摘', () => {
    const ctx = ctxOf('luoshu', { bundle: bundle(['luoshu-engine']) })
    ctx.registerWidget!({ id: 'post', title: 'Post', mount, tools: [post] })
    ctx.registerWidget!({ id: 'post', title: 'dup', mount }) // 同 id 第二次拒
    ctx.registerToolResultRenderer!({ tool: 'local_feed', mount })
    expect(usePluginStore.getState().widgetFaces).toHaveLength(1)
    const ev = done('c1', 'local_feed', { action: 'post' })
    expect(toolCardOf(ev), '名单没拉到').toBeUndefined()
    useEngineTools.setState({ byEngine: { 'luoshu-engine': ['local_feed'] } })
    expect(toolCardOf(ev)?.widget?.params).toEqual({ id: 'p1' })
    expect(toolCardOf(done('c2', 'local_feed', { action: 'list' }))?.widget, '组件不认 → 旧结果卡片照旧').toBeUndefined()
    expect(toolCardOf(done('c2', 'local_feed', { action: 'list' }))?.pluginId).toBe('luoshu')
    // 包成渲染器的那一层:同一组件同一键是同一个对象(CardMount 不重挂)
    expect(toolCardOf(ev)!.item).toBe(toolCardOf({ ...ev })!.item)
    usePluginStore.getState().disable('luoshu')
    expect(usePluginStore.getState().widgetFaces).toEqual([])
    expect(toolCardOf(ev)).toBeUndefined()
  })

  it('包成渲染器后 mount 拿到参数、去处、调用,markDeleted 记进「已删除」', () => {
    let got: Record<string, unknown> | null = null
    const it2 = normalizeWidget({ id: 'post', title: 'x', tools: [post], mount: (_el: HTMLElement, c: { params: unknown; surface: string; call?: { id: string }; markDeleted(): void }) => { got = { params: c.params, surface: c.surface, call: c.call?.id }; c.markDeleted() } })!
    const claim = claimWidget([{ pluginId: 'luoshu', item: it2 }], () => true, call)!
    widgetAsRenderer(claim, 'local_feed').mount({} as HTMLElement, { id: 'c9', tool: 'local_feed', args: {}, result: '', surface: 'desk', state: { get: () => undefined, set: () => {} }, quote: () => {} })
    expect(got).toEqual({ params: { id: 'p1' }, surface: 'desk', call: 'c9' })
    expect(useWidgetDeleted.getState().keys[claim.key]).toBe(it2)
    markWidgetDeleted(claim.key, it2)
    expect(Object.keys(useWidgetDeleted.getState().keys)).toHaveLength(1)
  })
})

describe('一条回复里的组件', () => {
  it('同一键只留最后一次,前面的退回通用记录;没有键的(旧结果卡片 / 通用记录)不参与', () => {
    const keys: Record<string, string | undefined> = { a: 'k1', b: 'k2', c: 'k1', d: undefined }
    const p = planWidgetCards(['a', 'b', 'c', 'd'], (id) => keys[id])
    expect([...p.drop]).toEqual(['a'])
    expect(p.hidden.size).toBe(0)
  })
  it('超过 5 张:从第 6 张起收起,按钮在第 6 张的位置写剩几张;展开后不收', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const p = planWidgetCards(ids, (id) => `k-${id}`)
    expect([...p.hidden]).toEqual(['f', 'g', 'h'])
    expect([...p.fold]).toEqual([['f', 3]])
    expect(planWidgetCards(ids, (id) => `k-${id}`, true).hidden.size).toBe(0)
    expect(planWidgetCards(ids.slice(0, 5), (id) => `k-${id}`).hidden.size).toBe(0)
  })
})

describe('卸了之后迟到的 markDeleted 不算', () => {
  it('cleanup 之后再调 markDeleted,不记「已删除」', () => {
    let late: (() => void) | null = null
    const item = normalizeWidget({ id: 'post', title: 'x', tools: [post], mount: (_el: HTMLElement, c: { markDeleted(): void }) => { late = () => c.markDeleted(); return () => {} } })!
    const claim = claimWidget([{ pluginId: 'luoshu', item }], () => true, { tool: 'local_feed', args: { action: 'post' }, result: '{"id":"p2"}' })!
    const off = widgetAsRenderer(claim, 'local_feed').mount({} as HTMLElement, { id: 'c1', tool: 'local_feed', args: {}, result: '', surface: 'inline', state: { get: () => undefined, set: () => {} }, quote: () => {} })
    off?.()
    late!()
    expect(useWidgetDeleted.getState().keys[claim.key]).toBeUndefined()
  })
})
