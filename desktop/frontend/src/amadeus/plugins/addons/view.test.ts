// @vitest-environment happy-dom
// 插件拓展第 4 步:界面锚点接进挂接表、视图挂上 / 卸下、按打开次数记账、样式、新建标签页归属。
// DOM 那一层(重新挂、只听不拦、硬闸)在 viewAnchors.test.ts;真 Electron × 真闪卡 / React 视图 / 打包过的首方插件在
// scripts/addon-smoke.electron.cjs(npm run check:addons)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createEffectScope } from '../effectScope'
import { addonHooks } from './hookTable'
import { addonFaults, resetAddonFaultsForTest } from './attribution'
import { setAddonsEnabledForTest } from './flag'
import { ANCHOR_ATTR } from './viewAnchors'
import {
  ANCHOR_HISTORY_KEY, AddonStyleError, baseRootSelector, checkViewTarget, createViewMembers, resetViewAddonsForTest,
  scopedStyleRules, viewGroupOf, viewHookInfo, viewMounted,
} from './view'
import * as host from './host'
import { launcherTiles } from '../../../views/newTabModel'

const BASE = { id: 'flashcards', packageId: 'flashcards', version: '1.3.0' }
const scopes: { close(): void }[] = []
const facade = (addonId: string, base = BASE) => {
  const scope = createEffectScope(addonId)
  scopes.push(scope)
  return { scope, ...createViewMembers({ addonId, base, scope }) }
}

/** 模仿闪卡 1.3.0 的复习台:根下一个 .fc-root,render() 用 innerHTML 整块重画(main.js:1325)。`hdr` 换类名模拟作者改了界面。 */
function fakeFlashcards(view: HTMLElement, hdr = 'fc-hdr') {
  const root = document.createElement('div')
  root.className = 'fc-root'
  view.append(root)
  let flipped = false
  let renders = 0
  const render = (): void => {
    renders++
    root.innerHTML = `<div class="${hdr}"><span data-title>Flashcards</span><button class="fc-btn" data-refresh>Refresh</button></div>
<div class="fc-body"><div class="fc-card"><div class="fc-face">Question ${renders}</div>${flipped ? '<div class="fc-rate"><button class="fc-btn" data-grade="3">3</button></div>' : '<button class="fc-btn" data-flip>Show answer</button>'}</div></div>`
    root.querySelector('[data-flip]')?.addEventListener('click', () => { flipped = true; render() })
    root.querySelector('[data-grade]')?.addEventListener('click', () => { flipped = false; render() })
  }
  render()
  return { root, render, flip: () => { flipped = true; render() }, get renders() { return renders } }
}

const micro = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve() }
const macro = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const addonNodes = (el: Element): Element[] => Array.from(el.querySelectorAll(`[${ANCHOR_ATTR}]`))
const button = (label: string): HTMLButtonElement => { const b = document.createElement('button'); b.textContent = label; b.className = 'speak'; return b }
const viewHost = (owner = 'flashcards'): HTMLElement => {
  const el = document.createElement('div')
  el.setAttribute('data-plugin-view-host', '')
  el.setAttribute('data-guide-owner', owner)
  document.body.append(el)
  return el
}
const hookOf = (addonId: string, label: string) => addonHooks.byAddon(addonId).find((h) => h.label === label)!
/** 打开一次复习台:宿主先接锚点、插件再画;返回关掉它的函数。 */
const open = (opts: { hdr?: string; flip?: boolean } = {}) => {
  const el = viewHost()
  const detach = viewMounted('flashcards', 'review', el)
  const fc = fakeFlashcards(el, opts.hdr)
  if (opts.flip) fc.flip()
  return { el, fc, close: () => { detach(); el.remove() } }
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  for (const s of scopes.splice(0)) s.close() // 挂接表是全窗口一张:每条测试的拓展都关账
  resetViewAddonsForTest()
  resetAddonFaultsForTest()
  setAddonsEnabledForTest(undefined)
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('检查第 10 条:重画 20 次按钮恰好一个、放回次数 = 重画次数;停用后没有节点和监听', () => {
  it('视图没开着时登记照样成立(还没出现),开了就挂;整块重画 20 次每次之后恰好一个;停用后摘干净', async () => {
    const a = facade('speak')
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const hook = hookOf('speak', 'speak')
    expect(hook).toMatchObject({ kind: 'view-insert', baseId: 'flashcards', target: { name: 'review', selector: '.fc-hdr' }, status: 'not-shown' })

    const el = viewHost()
    const added: string[] = [], removed: string[] = []
    const addL = el.addEventListener.bind(el), rmL = el.removeEventListener.bind(el)
    el.addEventListener = ((t: string, f: EventListener, o?: boolean) => { added.push(`${t}:${o}`); addL(t, f, o) }) as typeof el.addEventListener
    el.removeEventListener = ((t: string, f: EventListener, o?: boolean) => { removed.push(`${t}:${o}`); rmL(t, f, o) }) as typeof el.removeEventListener
    const detach = viewMounted('flashcards', 'review', el)
    a.view('review').on('[data-refresh]', 'click', () => {}, { id: 'listen' })
    const fc = fakeFlashcards(el)
    await micro()
    expect(el.querySelectorAll('.fc-hdr > [data-forsion-addon] > .speak')).toHaveLength(1)
    expect(addonHooks.get(hook.id)!.status).toBe('ok')
    for (let i = 0; i < 20; i++) {
      fc.render()
      await micro()
      expect(el.querySelectorAll('.speak')).toHaveLength(1)
      expect(el.querySelector('.fc-hdr')!.lastElementChild!.getAttribute(ANCHOR_ATTR)).toBe('speak/speak')
    }
    // 放回次数 = 第一次画 + 20 次重画(没有打转)
    expect(viewHookInfo(hook.id)).toMatchObject({ status: 'ok', state: 'attached', matches: 1, placements: 21, openViews: 1 })
    expect(added).toEqual(['click:true']) // 只听:视图根上一条捕获阶段的委托
    a.scope.close() // 停用拓展 = 关那本账
    expect(addonNodes(el)).toEqual([])
    expect(removed).toEqual(['click:true'])
    expect(addonHooks.byAddon('speak')).toEqual([])
    fc.render(); await micro()
    expect(addonNodes(el)).toEqual([])
    detach()
  })

  it('撤销函数只撤这一条;同一个 id 再登记一次 = 换掉旧的(表里一条、界面一个)', async () => {
    const a = facade('speak')
    const o = open()
    const off = a.view('review').insert('.fc-hdr', button('A'), { id: 'speak' })
    a.view('review').insert('.fc-body', button('B'), { id: 'note' })
    a.view('review').insert('.fc-hdr', button('C'), { id: 'speak' })
    await micro()
    expect(addonHooks.byAddon('speak').map((h) => h.label)).toEqual(['note', 'speak'])
    expect(Array.from(o.el.querySelectorAll('.speak')).map((b) => b.textContent)).toEqual(['C', 'B'])
    off() // 旧的撤销函数作废
    expect(o.el.querySelectorAll('.speak')).toHaveLength(2)
    addonHooks.byAddon('speak').forEach(() => {})
    o.close()
  })

  it('那次装载已关账之后的登记(过期续体):什么都不挂、表里没有', async () => {
    const a = facade('speak')
    a.scope.close()
    const o = open()
    expect(a.view('review').insert('.fc-hdr', button('late'), { id: 'late' })()).toBeUndefined()
    await micro()
    expect(addonNodes(o.el)).toEqual([])
    expect(addonHooks.byAddon('speak')).toEqual([])
    o.close()
  })

  it('选择器写错 / 缺 id / 位置不认识:当场抛给拓展,不登记', () => {
    const a = facade('speak')
    expect(() => a.view('review').insert('.fc-hdr[', button('x'), { id: 'x' })).toThrow()
    expect(() => a.view('review').insert('.fc-hdr', button('x'), { id: '' })).toThrow(/opts\.id/)
    expect(() => a.view('review').insert('.fc-hdr', button('x'), { id: 'x', position: 'middle' as never })).toThrow(/position/)
    expect(() => a.view('review').on('.fc-hdr', 'click', 'nope' as never)).toThrow(/listener/)
    expect(addonHooks.byAddon('speak')).toEqual([])
  })
})

describe('检查第 11 条:原插件改了一个类名,只有那一条标「没对上」;要点进去才出现的记「还没出现」', () => {
  it('按打开次数:连着 3 次打开没见到才算;同一拓展别的几条、别的拓展、原插件都照常;见到即恢复', async () => {
    const a = facade('speak')
    const b = facade('other')
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    a.view('review').insert('.fc-body', button('Note'), { id: 'note', position: 'start' })
    a.view('review').insert('.fc-rate', button('Rate'), { id: 'rate', position: 'start' })
    b.view('review').insert('.fc-body', button('Other'), { id: 'other' })
    const st = (addon: string, id: string) => addonHooks.get(hookOf(addon, id).id)!.status
    // 1.3.0 下打开一次、翻面:全见到了
    let o = open({ flip: true }); await micro()
    expect([st('speak', 'speak'), st('speak', 'note'), st('speak', 'rate'), st('other', 'other')]).toEqual(['ok', 'ok', 'ok', 'ok'])
    o.close()
    // 不翻面:评分区这一次「还没出现」,不停、不报错
    o = open(); await micro()
    expect(st('speak', 'rate')).toBe('not-shown')
    o.fc.flip(); await micro()
    expect(st('speak', 'rate')).toBe('ok')
    o.close()
    // 原插件升到 2.0,头部类名改成 fc-head:同一份拓展重新装载(版本跟着新的原插件)
    a.scope.close(); b.scope.close()
    const v2 = { ...BASE, version: '2.0.0' }
    const a2 = facade('speak', v2), b2 = facade('other', v2)
    a2.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    a2.view('review').insert('.fc-body', button('Note'), { id: 'note', position: 'start' })
    a2.view('review').insert('.fc-rate', button('Rate'), { id: 'rate', position: 'start' })
    b2.view('review').insert('.fc-body', button('Other'), { id: 'other' })
    for (let i = 1; i <= 3; i++) {
      o = open({ hdr: 'fc-head', flip: true }); await micro()
      expect(st('speak', 'speak')).toBe('not-shown') // 前 3 次打开:还没出现
      o.close()
    }
    expect(st('speak', 'speak')).toBe('mismatch') // 关着的时候按账:连着 3 次没见到
    o = open({ hdr: 'fc-head', flip: true }); await micro()
    expect([st('speak', 'speak'), st('speak', 'note'), st('speak', 'rate'), st('other', 'other')]).toEqual(['mismatch', 'ok', 'ok', 'ok'])
    expect(checkViewTarget(hookOf('speak', 'speak'))).toBe('absent')
    expect(checkViewTarget(hookOf('speak', 'note'))).toBe('present')
    // 原插件自己照常:头部还在、按钮照样能点,拓展的东西只有那三个
    expect(o.el.querySelector('.fc-head [data-refresh]')).not.toBeNull()
    expect(addonNodes(o.el)).toHaveLength(3)
    o.close()
    // 适配:拓展换成新类名(重新登记同一个 id)→ 重新记账,马上就挂上
    o = open({ hdr: 'fc-head' })
    a2.view('review').insert('.fc-head', button('Speak'), { id: 'speak' })
    await micro()
    expect(st('speak', 'speak')).toBe('ok')
    expect(addonFaults('speak')).toEqual([])
    o.close()
  })

  it('原插件什么都没画出来的那次(挂载失败被清空、立刻关掉)不算一次打开', () => {
    const a = facade('speak')
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    for (let i = 0; i < 5; i++) {
      const el = viewHost()
      viewMounted('flashcards', 'review', el)() // 没画就关
      el.remove()
    }
    expect(addonHooks.get(hookOf('speak', 'speak').id)!.status).toBe('not-shown')
    expect(localStorage.getItem(ANCHOR_HISTORY_KEY)).toBeNull()
  })

  it('记账存在 localStorage;读不出来 = 不知道:只记内存、不拿空账写回', async () => {
    const a = facade('speak')
    a.view('review').insert('.fc-nowhere', button('x'), { id: 'x' })
    let o = open(); await micro(); o.close()
    const saved = JSON.parse(localStorage.getItem(ANCHOR_HISTORY_KEY)!)
    expect(Object.values(saved.entries)).toEqual([expect.objectContaining({ streak: 1, confirmed: [] })])
    localStorage.setItem(ANCHOR_HISTORY_KEY, '{oops')
    for (let i = 0; i < 3; i++) { o = open(); await micro(); o.close() }
    expect(localStorage.getItem(ANCHOR_HISTORY_KEY)).toBe('{oops')
    expect(addonHooks.get(hookOf('speak', 'x').id)!.status).toBe('mismatch') // 内存里接着数(1 + 3 次里读坏那次起从 0 数)
  })
})

describe('一个视图开着两份;回调出错;只听不拦;硬闸', () => {
  it('insert 的节点只放在先开的那一份;它关了挪到下一份;on() 两份都听', async () => {
    const a = facade('speak')
    const clicks: string[] = []
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    a.view('review').on('[data-refresh]', 'click', (_e, m) => { clicks.push(m.closest('[data-plugin-view-host]')!.id) })
    const x = open(); x.el.id = 'x'
    const y = open(); y.el.id = 'y'
    await micro()
    expect([x.el.querySelectorAll('.speak').length, y.el.querySelectorAll('.speak').length]).toEqual([1, 0])
    ;(x.el.querySelector('[data-refresh]') as HTMLElement).click()
    ;(y.el.querySelector('[data-refresh]') as HTMLElement).click()
    expect(clicks).toEqual(['x', 'y'])
    x.close(); await micro()
    expect(y.el.querySelectorAll('.speak')).toHaveLength(1)
    expect(viewHookInfo(hookOf('speak', 'speak').id)).toMatchObject({ status: 'ok', openViews: 1 })
    y.close()
  })

  it('回调抛错 / async 拒绝:各记一次、记到这个拓展和这一条头上,原插件和别的拓展照常;preventDefault 不起作用也不算错', async () => {
    const a = facade('speak')
    const b = facade('other')
    const seen: string[] = []
    a.view('review').on('[data-refresh]', 'click', () => { throw new Error('sync boom') }, { id: 'sync' })
    a.view('review').on('[data-refresh]', 'click', async () => { throw new Error('async boom') }, { id: 'async' })
    a.view('review').on('[data-refresh]', 'click', (e) => { e.preventDefault(); e.stopPropagation() }, { id: 'stop' })
    b.view('review').on('[data-refresh]', 'click', () => { seen.push('other') })
    const o = open()
    let baseRan = 0
    o.el.addEventListener('click', (e) => { if ((e.target as Element).matches('[data-refresh]')) { baseRan++; expect(e.defaultPrevented).toBe(false) } })
    ;(o.el.querySelector('[data-refresh]') as HTMLElement).click()
    await macro()
    expect(baseRan).toBe(1)
    expect(seen).toEqual(['other'])
    expect(addonFaults('speak').map((f) => [f.message, f.hookId])).toEqual([['sync boom', hookOf('speak', 'sync').id], ['async boom', hookOf('speak', 'async').id]])
    expect(addonFaults('other')).toEqual([])
    o.close()
  })

  it('原插件一看到外来节点就重画(跟宿主打起来):硬闸停这一条、标 faulted、记一次错;原插件照常;这次装载里重开也不再挂', async () => {
    const a = facade('speak')
    // 硬闸分不清是谁招的,只停超限里最后登记的那个(引擎的已知限制):无辜的那条先登记,才看得出「只停这一条」
    a.view('review').insert('.fc-body', button('Fine'), { id: 'fine' })
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const el = viewHost()
    const detach = viewMounted('flashcards', 'review', el)
    const fc = fakeFlashcards(el)
    let redraws = 0
    new MutationObserver(() => { if (redraws < 1000 && el.querySelector('.fc-hdr [data-forsion-addon]')) { redraws++; fc.render() } }).observe(el, { childList: true, subtree: true })
    fc.render()
    await macro()
    expect(redraws).toBeLessThan(1000) // 硬闸停下了,没有一直打转
    expect(addonHooks.get(hookOf('speak', 'speak').id)!.status).toBe('faulted')
    expect(addonHooks.get(hookOf('speak', 'fine').id)!.status).toBe('ok')
    expect(addonFaults('speak').map((f) => f.hookId)).toContain(hookOf('speak', 'speak').id)
    expect(el.querySelector('.fc-root .fc-hdr')).not.toBeNull()
    detach()
    const again = open(); await micro()
    expect(again.el.querySelectorAll('.fc-hdr .speak')).toHaveLength(0)
    again.close()
  })
})

describe('评审补的边角(Codex 12-05 第 4 步)', () => {
  it('那次装载关了之后迟到的 insert:什么都不做,不顶掉新那次装载里同 id 的登记', async () => {
    const old = facade('speak')
    const oldView = old.view('review')
    old.scope.close()
    const now = facade('speak')
    now.view('review').insert('.fc-hdr', button('New'), { id: 'speak' })
    expect(oldView.insert('.fc-hdr', button('Stale'), { id: 'speak' })()).toBeUndefined()
    const o = open(); await micro()
    expect(Array.from(o.el.querySelectorAll('.speak')).map((b) => b.textContent)).toEqual(['New'])
    expect(addonHooks.byAddon('speak')).toHaveLength(1)
    o.close()
  })

  it('insert 和 on 用同一个 id 不会互相顶掉', async () => {
    const a = facade('speak')
    const heard: string[] = []
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'toolbar' })
    a.view('review').on('[data-refresh]', 'click', () => { heard.push('click') }, { id: 'toolbar' })
    const o = open(); await micro()
    ;(o.el.querySelector('[data-refresh]') as HTMLElement).click()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(1)
    expect(heard).toEqual(['click'])
    expect(addonHooks.byAddon('speak').map((h) => [h.kind, h.status])).toEqual([['view-insert', 'ok'], ['view-on', 'ok']])
    o.close()
  })

  it('放进去那一刻(自定义元素的 connectedCallback)拓展就被停了:不留没人管的节点', async () => {
    const a = facade('speak')
    let connected = 0
    class Revoker extends HTMLElement { connectedCallback(): void { connected++; a.scope.close() } }
    customElements.define('addon-revoker-test', Revoker)
    const o = open(); await micro()
    a.view('review').insert('.fc-hdr', document.createElement('addon-revoker-test'), { id: 'boom' })
    await micro()
    expect(connected).toBe(1)
    expect(addonNodes(o.el)).toEqual([])
    expect(addonHooks.byAddon('speak')).toEqual([])
    o.close()
  })

  it('只收拓展自己的新元素:原插件的节点、带 <style> / <link> / <script> 的,当场拒', async () => {
    const a = facade('speak')
    const o = open(); await micro()
    expect(() => a.view('review').insert('.fc-body', o.el.querySelector('[data-refresh]')!, { id: 'steal' })).toThrow(/new element/)
    const withStyle = document.createElement('div'); withStyle.innerHTML = '<style>body{color:red}</style>'
    expect(() => a.view('review').insert('.fc-body', withStyle, { id: 'css' })).toThrow(/style/)
    expect(addonHooks.byAddon('speak')).toEqual([])
    // 已经挂过的拓展元素再登记一次(换位置)是可以的
    const b = button('Move')
    a.view('review').insert('.fc-hdr', b, { id: 'move' }); await micro()
    a.view('review').insert('.fc-body', b, { id: 'move2', position: 'start' }); await micro()
    expect(o.el.querySelector('.fc-body')!.firstElementChild!.getAttribute(ANCHOR_ATTR)).toBe('speak/move2')
    o.close()
  })

  it('同一个视图开着两份:放不下元素的那几份照样数「见没见到」(打开次数不漏记)', async () => {
    const a = facade('speak')
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const st = () => addonHooks.get(hookOf('speak', 'speak').id)!.status
    const home = open({ hdr: 'fc-head' }) // 先开的那份一直开着(元素在它那里),作者把头部改了名
    await micro()
    for (let i = 0; i < 3; i++) { const b = open({ hdr: 'fc-head' }); await micro(); b.close() }
    expect(st()).toBe('mismatch') // 后开的三份各算一次打开
    const seen = open() // 这一份里见到了:当场恢复
    await micro()
    expect(st()).toBe('ok')
    expect(seen.el.querySelectorAll('.speak')).toHaveLength(0) // 元素仍在先开的那份(它那里没有这一块,所以不显示)
    seen.close(); home.close()
  })

  it('关之前那一刻才画出来的那一块(观察器还没回调)也算见到', () => {
    const a = facade('speak')
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const el = viewHost()
    const detach = viewMounted('flashcards', 'review', el)
    fakeFlashcards(el) // 同步画完立刻关,不等微任务
    detach()
    const saved = JSON.parse(localStorage.getItem(ANCHOR_HISTORY_KEY)!)
    expect(Object.values(saved.entries)).toEqual([expect.objectContaining({ streak: 0, confirmed: ['1.3.0'] })])
  })

  it('记账里有一条坏的:整份当读不出来,不覆盖', async () => {
    const bad = JSON.stringify({ v: 1, entries: { other: { streak: 'x', confirmed: [], at: 1 } } })
    localStorage.setItem(ANCHOR_HISTORY_KEY, bad)
    const a = facade('speak')
    a.view('review').insert('.fc-nowhere', button('x'), { id: 'x' })
    const o = open(); await micro(); o.close()
    expect(localStorage.getItem(ANCHOR_HISTORY_KEY)).toBe(bad)
  })

  it('只读字的那一条:重开视图后不用再调 text(),核对就看得到在不在', async () => {
    const a = facade('speak')
    let o = open(); await micro()
    expect(a.view('review').text('.fc-face')).toBe('Question 1')
    o.close()
    o = open(); await micro()
    expect(checkViewTarget(addonHooks.byAddon('speak', 'view-text')[0])).toBe('present')
    o.close()
  })
})

describe('text() / React 画的视图', () => {
  it('text():读显示的字(不含拓展加的),视图没开着 → null;一个选择器只记一条挂接', async () => {
    const a = facade('speak')
    a.view('review').insert('.fc-face', button(' (speak)'), { id: 'speak' })
    expect(a.view('review').text('.fc-face')).toBeNull()
    const o = open(); await micro()
    for (let i = 0; i < 5; i++) expect(a.view('review').text('.fc-face')).toBe('Question 1')
    expect(a.view('review').text('.fc-none')).toBeNull()
    expect(addonHooks.byAddon('speak', 'view-text').map((h) => [h.target.selector, h.status])).toEqual([['.fc-face', 'ok'], ['.fc-none', 'not-shown']])
    o.close()
  })

  it('React 画的视图:条件渲染、带 key 重排、文字更新都不报错,按钮始终恰好一个;停用后不留', async () => {
    const a = facade('speak')
    a.view('review').insert('.toolbar', button('Speak'), { id: 'speak', position: 'start' })
    a.view('review').insert('.list', button('Tail'), { id: 'tail' })
    const el = viewHost()
    const detach = viewMounted('flashcards', 'review', el)
    let set!: (n: number) => void
    const App = () => {
      const [n, setN] = useState(0)
      set = setN
      const items = n % 2 ? ['a', 'b', 'c'] : ['c', 'a', 'b']
      return createElement('div', { className: 'app' },
        createElement('div', { className: 'toolbar' }, n % 3 === 0 ? createElement('b', null, `count ${n}`) : null, createElement('span', null, `n=${n}`)),
        createElement('ul', { className: 'list' }, ...items.map((k) => createElement('li', { key: k }, `${k}${n}`))),
        n % 4 === 3 ? null : createElement('p', { className: 'tail' }, 'tail'))
    }
    const reactErrors: unknown[] = []
    const root = createRoot(el, { onUncaughtError: (e) => reactErrors.push(e), onRecoverableError: (e) => reactErrors.push(e) })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await act(async () => { root.render(createElement(App)) })
    await micro()
    for (let i = 1; i <= 20; i++) {
      await act(async () => { set(i) })
      await micro()
      expect(el.querySelectorAll('.toolbar .speak')).toHaveLength(1)
      expect(el.querySelector('.toolbar')!.firstElementChild!.getAttribute(ANCHOR_ATTR)).toBe('speak/speak')
      expect(el.querySelectorAll('.list > [data-forsion-addon]')).toHaveLength(1)
      expect([i, el.querySelector('.list')!.outerHTML]).toEqual([i, expect.stringMatching(/<span data-forsion-addon="speak\/tail"[^>]*><button[^>]*>Tail<\/button><\/span><\/ul>$/)])
    }
    expect(reactErrors).toEqual([])
    a.scope.close()
    expect(addonNodes(el)).toEqual([])
    await act(async () => { set(99) })
    expect(addonNodes(el)).toEqual([])
    detach()
    await act(async () => { root.unmount() })
  })
})

describe('样式:圈在原插件的视图里、不许引外部资源、停用时撤掉', () => {
  it('合规的:浏览器序列化后包进 @scope(原插件的视图根);撤销 / 停用拓展都摘掉', () => {
    const a = facade('speak')
    const off = a.style('.fc-hdr .speak { color: red } @media (min-width: 1px) { .fc-btn { background: url("data:image/png;base64,AA") } }')
    const tags = () => Array.from(document.head.querySelectorAll('style[data-forsion-addon-style]'))
    expect(tags()).toHaveLength(1)
    const text = tags()[0].textContent!
    expect(text.startsWith(`@scope (${baseRootSelector('flashcards')}) {`)).toBe(true)
    expect(text).toContain('.fc-hdr .speak')
    expect(addonHooks.byAddon('speak', 'style')).toHaveLength(1)
    off()
    expect(tags()).toEqual([])
    expect(addonHooks.byAddon('speak', 'style')).toEqual([])
    a.style('.x { color: blue }')
    a.scope.close()
    expect(tags()).toEqual([])
  })

  it.each([
    ['@import', '@import url(https://evil.example/x.css); .a { color: red }'],
    ['url(http)', '.a { background: url(https://evil.example/x.png) }'],
    ['url("http")', '.a { background: url( "https://evil.example/x.png" ) }'],
    ['custom property', '.a { --bg: url(https://evil.example/x.png); background: var(--bg) }'],
    ['image-set', '.a { background: image-set("https://evil.example/x.png" 1x) }'],
    ['-webkit-image-set', '.a { background: -webkit-image-set("x.png" 1x) }'],
    ['escaped url', '.a { background: u\\72l(https://evil.example/x.png) }'],
    ['@font-face', '@font-face { font-family: x; src: local(Arial) }'],
    ['@keyframes (global name)', '@keyframes spin { from { opacity: 0 } }'],
    ['nested @scope', '@scope (body) { div { color: red } }'],
    ['unterminated string', '.a { content: "oops }'],
    ['unterminated comment', '.a { color: red } /* oops'],
  ])('拒收:%s', (_name, css) => {
    const a = facade('speak')
    expect(() => a.style(css)).toThrow(AddonStyleError)
    expect(document.head.querySelectorAll('style[data-forsion-addon-style]')).toHaveLength(0)
    expect(addonHooks.byAddon('speak')).toEqual([])
  })

  it('括号跑出去的写法也逃不出视图根:用的是浏览器序列化后的规则,不是原文', () => {
    const out = scopedStyleRules('} body { color: red } .a {')
    expect(out).not.toMatch(/^\s*}/)
    expect(`@scope (x) {\n${out}\n}`.split('{').length).toBe(`@scope (x) {\n${out}\n}`.split('}').length)
  })
})

describe('别处标「停住」(paused,第 5 步的体检 / 熔断):这一条不生效、状态不顶掉;标回来重新挂上', () => {
  it('insert / on / style / text 停住:摘掉、不听、样式撤下、读不到;重画、重开视图都不回来,状态仍是 paused;标回来恰好一个', async () => {
    const a = facade('speak')
    const other = facade('other') // 同一视图里另一个拓展照常:它的每一轮处理都会重算这个视图上的状态
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const heard: string[] = []
    a.view('review').on('[data-refresh]', 'click', () => { heard.push('refresh') }, { id: 'listen' })
    a.style('.fc-btn { scroll-margin-top: 7px }')
    const ob = button('Other'); ob.className = 'other'
    other.view('review').insert('.fc-body', ob, { id: 'other' })
    let o = open()
    await micro()
    expect(a.view('review').text('.fc-face')).toBe('Question 1')
    const mine = addonHooks.byAddon('speak')
    expect(mine.map((h) => h.kind).sort()).toEqual(['style', 'view-insert', 'view-on', 'view-text'])
    // 生效的样式:停住的那段留在原位、media = not all
    const tags = () => document.head.querySelectorAll('style[data-forsion-addon-style]:not([media])').length
    expect(o.el.querySelectorAll('.speak')).toHaveLength(1)
    expect(tags()).toBe(1)

    for (const h of mine) addonHooks.setStatus(h.id, 'paused')
    // 同一个任务里(对齐还没到):节点还在,但点了不调拓展
    ;(o.el.querySelector('[data-refresh]') as HTMLElement).click()
    expect(heard).toEqual([])
    await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(0)
    expect(tags()).toBe(0)
    expect(document.head.querySelectorAll('style[data-forsion-addon-style]')).toHaveLength(1)
    ;(o.el.querySelector('[data-refresh]') as HTMLElement).click()
    await micro()
    expect(heard).toEqual([])
    expect(a.view('review').text('.fc-face')).toBeNull()
    for (let i = 0; i < 5; i++) { o.fc.render(); await micro() }
    o.close()
    o = open()
    await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(0)
    expect(o.el.querySelectorAll('.other')).toHaveLength(1) // 别的拓展照常
    expect(addonHooks.byAddon('speak').map((h) => h.status)).toEqual(['paused', 'paused', 'paused', 'paused'])

    // 标回来(标它的那一步复原成别的状态):重新挂上、重算状态
    for (const h of mine) addonHooks.setStatus(h.id, 'unchecked')
    await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(1)
    expect(tags()).toBe(1)
    expect(addonHooks.get(mine.find((h) => h.kind === 'view-insert')!.id)!.status).toBe('ok')
    ;(o.el.querySelector('[data-refresh]') as HTMLElement).click()
    await micro()
    expect(heard).toEqual(['refresh'])
    expect(a.view('review').text('.fc-face')).toMatch(/^Question /)
    for (let i = 0; i < 5; i++) { o.fc.render(); await micro(); expect(o.el.querySelectorAll('.speak')).toHaveLength(1) }
    o.close()
  })

  it('登记时就已停住(拓展整个被停着):不挂、样式不生效;\'mismatch\' 不摘(没对上的还得接着找)', async () => {
    const a = facade('speak')
    // 模仿第 5 步在登记那一刻(表的 add 通知里)就标停住
    const off = addonHooks.subscribe((c) => { if (c.type === 'add' && c.hook.addonId === 'speak') addonHooks.setStatus(c.hook.id, 'paused') })
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    a.style('.fc-btn { scroll-margin-top: 7px }')
    off()
    const o = open()
    await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(0)
    expect(document.head.querySelectorAll('style[data-forsion-addon-style]:not([media])')).toHaveLength(0)
    expect(addonHooks.byAddon('speak').map((h) => h.status)).toEqual(['paused', 'paused'])
    // 'mismatch' 只是状态:节点照样挂着、照样找
    const b = facade('tail')
    const tb = button('Tail'); tb.className = 'tail'
    b.view('review').insert('.fc-body', tb, { id: 'tail' })
    await micro()
    const tail = hookOf('tail', 'tail')
    addonHooks.setStatus(tail.id, 'mismatch')
    o.fc.render(); await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(0)
    expect(o.el.querySelectorAll('.fc-body > [data-forsion-addon] > .tail')).toHaveLength(1)
    expect(addonHooks.get(tail.id)!.status).toBe('ok') // 见到了:这里照常重算(不是停住)
    o.close()
  })
})

describe('停住 / 标回来发生在状态通知当中(别处的订阅同步改状态,Codex 12-05 第二轮)', () => {
  it('必需的那块重新出现 → 它的 ok 通知里别处当场把另一条标回来:那条挂上、状态是 ok(不被旧快照顶成 not-shown)', async () => {
    const a = facade('pair')
    const rb = button('Rate'); rb.className = 'rate-x'
    a.view('review').insert('.fc-rate', rb, { id: 'rate' })
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const rate = hookOf('pair', 'rate'), speak = hookOf('pair', 'speak')
    addonHooks.setStatus(speak.id, 'paused')
    // 模仿第 5 步:rate 见到了 → 当场把 speak 标回来;没见到 → 当场停住 speak
    const off = addonHooks.subscribe((c) => {
      if (c.type !== 'status' || c.hook.id !== rate.id) return
      addonHooks.setStatus(speak.id, c.hook.status === 'ok' ? 'unchecked' : 'paused')
    })
    const o = open()
    await micro()
    expect(o.el.querySelectorAll('.speak')).toHaveLength(0)
    o.fc.flip()
    await micro(); await micro()
    expect(o.el.querySelectorAll('.rate-x')).toHaveLength(1)
    expect(o.el.querySelectorAll('.speak')).toHaveLength(1)
    expect(addonHooks.get(speak.id)!.status).toBe('ok')
    off()
    o.close()
  })

  it('第一次放进去那一刻(connectedCallback,还在 attach 里)拓展把自己停住又标回来:最后恰好一个;再停住 → 0;撤销 → 0', async () => {
    const a = facade('flip')
    let armed = true
    class Flicker extends HTMLElement {
      connectedCallback(): void {
        const h = addonHooks.byAddon('flip', 'view-insert')[0]
        if (!armed || !h) return
        armed = false
        addonHooks.setStatus(h.id, 'paused')
        addonHooks.setStatus(h.id, 'unchecked')
      }
    }
    customElements.define('addon-flicker-x', Flicker)
    const o = open()
    await micro()
    const off = a.view('review').insert('.fc-hdr', document.createElement('addon-flicker-x'), { id: 'flick' })
    expect(armed).toBe(false) // 确实在第一次放进去时触发了
    await micro(); await micro()
    const hookId = hookOf('flip', 'flick').id
    expect(addonNodes(o.el)).toHaveLength(1)
    for (let i = 0; i < 3; i++) { o.fc.render(); await micro() }
    expect(addonNodes(o.el)).toHaveLength(1)
    addonHooks.setStatus(hookId, 'paused')
    await micro()
    expect(addonNodes(o.el)).toHaveLength(0)
    o.fc.render(); await micro()
    expect(addonNodes(o.el)).toHaveLength(0)
    off()
    addonHooks.setStatus(hookId, 'unchecked') // 撤掉之后再改状态:表里已没有它,什么都不发生
    await micro()
    o.fc.render(); await micro()
    expect(addonNodes(o.el)).toHaveLength(0)
    o.close()
  })

  it('一个视图开着两份时停住:两份都不调拓展(停住那一刻起)、都摘干净;标回来两份各听一次', async () => {
    const a = facade('two')
    const heard: string[] = []
    a.view('review').on('[data-refresh]', 'click', () => { heard.push('x') }, { id: 'listen' })
    const o1 = open(), o2 = open()
    await micro()
    const h = hookOf('two', 'listen')
    const click = (o: { el: HTMLElement }) => (o.el.querySelector('[data-refresh]') as HTMLElement).click()
    click(o1); click(o2)
    expect(heard).toHaveLength(2)
    addonHooks.setStatus(h.id, 'paused')
    click(o2); click(o1)
    await micro()
    click(o1); click(o2)
    expect(heard).toHaveLength(2)
    addonHooks.setStatus(h.id, 'unchecked')
    await micro()
    click(o1); click(o2)
    expect(heard).toHaveLength(4)
    o1.close(); o2.close()
  })

  it('读字那一刻改状态的通知里被停住:text() 给 null', async () => {
    const a = facade('reader')
    const o = open()
    await micro()
    expect(a.view('review').text('.fc-face')).toBe('Question 1')
    const t = addonHooks.byAddon('reader', 'view-text')[0]
    addonHooks.setStatus(t.id, 'not-shown')
    const off = addonHooks.subscribe((c) => { if (c.type === 'status' && c.hook.id === t.id && c.hook.status === 'ok') addonHooks.setStatus(t.id, 'paused') })
    expect(a.view('review').text('.fc-face')).toBeNull()
    expect(addonHooks.get(t.id)!.status).toBe('paused')
    off()
    o.close()
  })

  it('标回来排回原位:同一拓展同一位置的两个 insert、两段样式,次序和停住之前一样', async () => {
    const a = facade('order')
    const one = button('One'); one.className = 'one'
    const two = button('Two'); two.className = 'two'
    a.view('review').insert('.fc-hdr', one, { id: 'one' })
    a.view('review').insert('.fc-hdr', two, { id: 'two' })
    a.style('.fc-btn { color: red }')
    a.style('.fc-btn { color: blue }')
    const o = open()
    await micro()
    const order = () => Array.from(o.el.querySelectorAll('.fc-hdr > [data-forsion-addon]')).map((n) => n.getAttribute(ANCHOR_ATTR))
    const styleOrder = () => Array.from(document.head.querySelectorAll('style[data-forsion-addon-style]')).map((t) => (t.textContent!.includes('red') ? 'red' : 'blue'))
    expect(order()).toEqual(['order/one', 'order/two'])
    expect(styleOrder()).toEqual(['red', 'blue'])
    const first = hookOf('order', 'one')
    const red = addonHooks.byAddon('order', 'style')[0]
    addonHooks.setStatus(first.id, 'paused'); addonHooks.setStatus(red.id, 'paused')
    await micro()
    expect(order()).toEqual(['order/two'])
    addonHooks.setStatus(first.id, 'unchecked'); addonHooks.setStatus(red.id, 'unchecked')
    await micro()
    expect(order()).toEqual(['order/one', 'order/two'])
    expect(styleOrder()).toEqual(['red', 'blue'])
    expect(document.head.querySelectorAll('style[data-forsion-addon-style][media]')).toHaveLength(0)
    o.close()
  })
})

describe('同一位置上几个拓展的先后:按挂接表 byBase(第 5 步的详情页排序),这次打开里固定、改了下次打开生效', () => {
  it('两个拓展挂在同一处:顺序跟 byBase;重画不变;byBase 换了顺序,重开视图才换', async () => {
    const a = facade('first')
    const b = facade('second')
    const ab = button('A'); ab.className = 'a'
    const bb = button('B'); bb.className = 'b'
    a.view('review').insert('.fc-hdr', ab, { id: 'a' })
    b.view('review').insert('.fc-hdr', bb, { id: 'b' })
    const order = (el: Element) => Array.from(el.querySelectorAll('.fc-hdr > [data-forsion-addon]')).map((n) => n.getAttribute(ANCHOR_ATTR))
    let o = open()
    await micro()
    expect(order(o.el)).toEqual(['first/a', 'second/b'])
    const real = addonHooks.byBase
    const spy = vi.spyOn(addonHooks, 'byBase').mockImplementation((base, kind) => real(base, kind).slice().reverse())
    for (let i = 0; i < 3; i++) { o.fc.render(); await micro() }
    expect(order(o.el)).toEqual(['first/a', 'second/b']) // 这次打开里不变
    o.close()
    o = open()
    await micro()
    expect(order(o.el)).toEqual(['second/b', 'first/a'])
    spy.mockRestore()
    o.close()
  })
})

describe('拓展自己加的视图归到原插件名下(新建标签页);开关关着原样', () => {
  const plugins = [
    { id: 'flashcards', name: 'Flashcards', version: '1.3.0', setup() {} },
    { id: 'speak', name: 'Speak', version: '0.1.0', setup() {}, extends: [{ id: 'flashcards' }] },
    { id: 'blocked-addon', name: 'X', version: '0.1.0', setup() {}, extends: [{ id: 'flashcards' }], blocked: 'api' as const },
  ]
  const space = { id: 'fc-space', name: 'Flashcards' } as never
  const getView = () => ({ kind: 'page' as const })
  const types = ['plugin:flashcards:review', 'plugin:speak:speak-list', 'plugin:blocked-addon:x']

  it('开着:拓展的视图进原插件那一格;被挡下的拓展不算', () => {
    setAddonsEnabledForTest(true)
    const groupOf = host.addonLauncherGroupOf(plugins)!
    expect(groupOf('speak')).toBe('flashcards')
    expect(groupOf('blocked-addon')).toBe('blocked-addon')
    const r = launcherTiles([space], getView, (id) => (id === 'fc-space' ? 'flashcards' : undefined), types, groupOf)
    expect(r.tiles[0].views.map((v) => v.type)).toEqual(['plugin:flashcards:review', 'plugin:speak:speak-list'])
    expect(r.free).toEqual(['plugin:blocked-addon:x'])
    expect(viewGroupOf(plugins)('flashcards')).toBe('flashcards')
  })

  it('关着:addonLauncherGroupOf 给 undefined,launcherTiles 和不传时逐项相同;视图挂上是空操作', async () => {
    setAddonsEnabledForTest(false)
    expect(host.addonLauncherGroupOf(plugins)).toBeUndefined()
    const owner = (id: string) => (id === 'fc-space' ? 'flashcards' : undefined)
    expect(launcherTiles([space], getView, owner, types, host.addonLauncherGroupOf(plugins))).toEqual(launcherTiles([space], getView, owner, types))
    const a = facade('speak') // 关着时宿主根本不会给拓展装 ctx.base;这里只证明调用点不接
    a.view('review').insert('.fc-hdr', button('Speak'), { id: 'speak' })
    const el = viewHost()
    host.addonViewMounted('flashcards', 'review', el)
    fakeFlashcards(el)
    await micro()
    expect(addonNodes(el)).toEqual([])
  })
})
