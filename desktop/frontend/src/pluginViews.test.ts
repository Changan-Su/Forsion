// @vitest-environment happy-dom
/**
 * 插件视图挂载失败 → 失败卡(报错首行 +「重试」);重试只重跑这一个视图的 mount。
 * 负对照(2026-10-29 实跑红过):effect 依赖里去掉 attempt → 点了重试 mount 不再调,「重试后挂上」红;
 * 失败卡不绑「出错的那一次」、改回在 effect 开头收 → 新 mount 时挂载点还是 hidden,「重试」与「def 换人」两条红。
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginViewHost, errorLine } from './pluginViews'
import { HostLocaleProvider, setLocaleGlobal } from './i18n'
import type { PluginViewContext } from '@amadeus/plugins/types'
import type { ViewContribution } from '@amadeus/plugins/types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let box: HTMLDivElement
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove() })

function render(def: ViewContribution): void {
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  const leaf = { id: 'leaf-1', type: 'plugin:p:v', params: {}, setParams: vi.fn(), close: vi.fn() }
  act(() => root!.render(h(PluginViewHost as never, { def, pluginId: 'p', leaf, params: {} })))
}

describe('PluginViewHost 挂载失败卡', () => {
  it('抛错 → 卡上写首行;重试 → 只重跑 mount,好了就挂上', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const hiddenAtMount: HTMLElement['hidden'][] = []
    const mount = vi.fn((el: HTMLElement) => {
      hiddenAtMount.push(el.hidden)
      if (++calls === 1) throw new TypeError('data.items is undefined\n    at mount (main.js:12)')
      el.innerHTML = '<p data-ok>ok</p>'
    })
    render({ id: 'v', title: 'V', mount } as unknown as ViewContribution)
    const card = box.querySelector('[data-plugin-view-failed]')
    expect(card?.textContent).toContain('插件视图加载失败')
    expect(card?.textContent).toContain('TypeError: data.items is undefined')
    expect(card?.textContent).not.toContain('main.js:12')
    expect(box.querySelector<HTMLElement>('[data-plugin-view-host]')!.hidden).toBe(true)

    act(() => box.querySelector<HTMLButtonElement>('[data-action="plugin-view-retry"]')!.click())
    expect(mount).toHaveBeenCalledTimes(2)
    expect(hiddenAtMount).toEqual([false, false]) // 重试那次 mount 时挂载点已经不是 hidden(量得到尺寸)
    expect(box.querySelector('[data-plugin-view-failed]')).toBeNull()
    const host = box.querySelector<HTMLElement>('[data-plugin-view-host]')!
    expect(host.hidden).toBe(false)
    expect(host.querySelector('[data-ok]')).not.toBeNull()
  })

  it('失败后插件换了新代码(def 换人):卡作废,新 mount 挂在可见的容器上', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render({ id: 'v', title: 'V', mount: () => { throw new Error('old') } } as unknown as ViewContribution)
    expect(box.querySelector('[data-plugin-view-failed]')).not.toBeNull()
    let hidden: HTMLElement['hidden'] | null = null
    const leaf = { id: 'leaf-1', type: 'plugin:p:v', params: {}, setParams: vi.fn(), close: vi.fn() }
    const next = { id: 'v', title: 'V', mount: (el: HTMLElement) => { hidden = el.hidden; el.textContent = 'new' } } as unknown as ViewContribution
    act(() => root!.render(h(PluginViewHost as never, { def: next, pluginId: 'p', leaf, params: {} })))
    expect(hidden).toBe(false)
    expect(box.querySelector('[data-plugin-view-failed]')).toBeNull()
  })

  it('async mount reject 同样出卡', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render({ id: 'v', title: 'V', mount: () => Promise.reject(new Error('fetch failed')) } as unknown as ViewContribution)
    await act(async () => { await Promise.resolve() })
    expect(box.querySelector('[data-plugin-view-failed]')?.textContent).toContain('fetch failed')
  })

  it('errorLine:去掉通用 Error 前缀、只留首行、过长截断', () => {
    expect(errorLine(new Error('boom\nstack'))).toBe('boom')
    expect(errorLine(new RangeError('bad'))).toBe('RangeError: bad')
    expect(errorLine('plain')).toBe('plain')
    expect(errorLine(undefined)).toBe('')
    expect(errorLine('x'.repeat(300))).toHaveLength(200)
  })
})

describe('view.setTitle', () => {
  const draw = (def: ViewContribution, setTitle: (t: string | null) => void): void => {
    if (!root) { box = document.body.appendChild(document.createElement('div')); root = createRoot(box) }
    const leaf = { id: 'leaf-1', type: 'plugin:p:v', params: {}, setParams: vi.fn(), close: vi.fn(), setTitle }
    act(() => root!.render(h(HostLocaleProvider, null, h(PluginViewHost as never, { def, pluginId: 'p', leaf, params: {} }))))
  }
  const view = (mount: (el: HTMLElement, v: PluginViewContext) => void): ViewContribution => ({ id: 'v', title: 'V', mount } as unknown as ViewContribution)

  it('改名、跟语言、传空退回;收掉后再叫就抛,标题也退回', () => {
    const setTitle = vi.fn()
    let ctx!: PluginViewContext
    draw(view((_el, v) => { ctx = v }), setTitle)
    expect(setTitle).not.toHaveBeenCalled() // 没改过名的视图,宿主不碰标签
    ctx.setTitle!({ zh: '发布会', en: 'Launch' })
    expect(setTitle).toHaveBeenLastCalledWith('发布会')
    try {
      act(() => setLocaleGlobal('en'))
      expect(setTitle).toHaveBeenLastCalledWith('Launch')
    } finally { act(() => setLocaleGlobal('zh')) }
    ctx.setTitle!(null)
    expect(setTitle).toHaveBeenLastCalledWith(null)
    ctx.setTitle!('  ')
    expect(setTitle).toHaveBeenLastCalledWith(null)
    expect(() => ctx.setTitle!(3 as never)).toThrow(TypeError)
    ctx.setTitle!('A')
    act(() => root!.unmount()); root = null
    expect(setTitle).toHaveBeenLastCalledWith(null)
    expect(() => ctx.setTitle!('B')).toThrow('disposed')
  })

  it('插件换了新代码、挂载失败:旧名字不留下', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const setTitle = vi.fn()
    draw(view((_el, v) => v.setTitle!('A')), setTitle)
    draw(view(() => {}), setTitle)
    expect(setTitle.mock.calls).toEqual([['A'], [null]])
    draw(view((_el, v) => { v.setTitle!('C'); throw new Error('x') }), setTitle)
    expect(setTitle).toHaveBeenLastCalledWith(null)
  })
})
