// @vitest-environment happy-dom
// 界面锚点引擎(viewAnchors.ts,草稿 PR #1034 原型转正)的规矩逐条钉住。接进挂接表那层在 view.test.ts;真 Electron 那半在 scripts/addon-smoke.electron.cjs。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANCHOR_ATTR, createViewAnchors, type AnchorError, type AnchorHistory, type AnchorHistoryRecord, type ViewAnchorsOptions } from './viewAnchors'

/** 模仿闪卡 1.3.0 的复习台:根下一个 .fc-root,render() 用 innerHTML 整块重画(main.js:1325) */
function fakeFlashcards(view: HTMLElement) {
  const root = document.createElement('div')
  root.className = 'fc-root'
  view.append(root)
  let flipped = false
  let renders = 0
  const render = (): void => {
    renders++
    root.innerHTML = `
<div class="fc-hdr">
  <span data-title>Flashcards</span>
  <span style="flex:1"></span>
  <span class="fc-muted" data-count>${renders}</span>
  <button class="fc-btn ghost sm" data-refresh>Refresh</button>
</div>
<div class="fc-body"><div data-main></div></div>`
    const main = root.querySelector('[data-main]')!
    const card = document.createElement('div')
    card.className = 'fc-card'
    card.innerHTML = '<div class="front">勉強</div>'
    if (!flipped) {
      const b = document.createElement('button')
      b.className = 'fc-btn primary'
      b.dataset.flip = ''
      b.textContent = 'Show answer'
      b.addEventListener('click', () => { flipped = true; render() })
      card.append(b)
    } else {
      const rate = document.createElement('div')
      rate.className = 'fc-rate'
      for (const g of [1, 2, 3, 4]) {
        const b = document.createElement('button')
        b.className = 'fc-btn'
        b.dataset.grade = String(g)
        b.textContent = String(g)
        b.addEventListener('click', () => { flipped = false; render() })
        rate.append(b)
      }
      card.append(rate)
    }
    main.append(card)
  }
  render()
  return { root, render, get renders() { return renders }, flip: () => { flipped = true; render() }, rate: () => { flipped = false; render() } }
}

const micro = async (): Promise<void> => { for (let i = 0; i < 3; i++) await Promise.resolve() }
const macro = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const addonNodes = (el: Element): Element[] => Array.from(el.querySelectorAll(`[${ANCHOR_ATTR}]`))
const button = (label: string): HTMLButtonElement => { const b = document.createElement('button'); b.textContent = label; return b }

let view: HTMLElement
let errors: AnchorError[]
const make = (opts: ViewAnchorsOptions = {}) => createViewAnchors(view, { onError: (e) => errors.push(e), ...opts })

beforeEach(() => {
  view = document.createElement('div')
  view.setAttribute('data-plugin-view-host', '')
  document.body.append(view)
  errors = []
})
afterEach(() => { document.body.replaceChildren() })

describe('只在视图根里找', () => {
  it('视图外同名的那一块不碰(它在文档里排在前面)', async () => {
    const outside = document.createElement('div')
    outside.className = 'fc-hdr'
    document.body.prepend(outside)
    fakeFlashcards(view)
    const va = make()
    const s = va.scope('speak')
    s.insert('.fc-hdr', button('Read'), { id: 'speak' })
    expect(addonNodes(outside)).toHaveLength(0)
    expect(addonNodes(view)).toHaveLength(1)
    expect(addonNodes(view)[0].parentElement).toBe(view.querySelector('.fc-hdr'))
    va.close()
  })

  it('拓展加进去的东西不算锚点:另一个拓展指 button 也挂不到它上面(它在文档里排在原插件按钮前面)', () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('a').insert('.fc-hdr', button('A'), { id: 'a', position: 'start' })
    va.scope('b').insert('.fc-hdr button', button('B'), { id: 'b', position: 'after' })
    const b = view.querySelector(`[${ANCHOR_ATTR}="b/b"]`)!
    expect(b.previousElementSibling!.hasAttribute('data-refresh')).toBe(true)
    va.close()
  })
})

describe('重画后重新挂,恰好一个', () => {
  it('innerHTML 整块重画 50 次,每一次之后都恰好一个,宿主每次重画只放回一次', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    expect(addonNodes(view)).toHaveLength(1)
    for (let i = 1; i <= 50; i++) {
      fc.render()
      await micro()
      const nodes = addonNodes(view)
      expect(nodes).toHaveLength(1)
      expect(nodes[0].parentElement).toBe(view.querySelector('.fc-hdr'))
      expect(view.querySelector('.fc-hdr')!.lastChild).toBe(nodes[0])
      expect(va.stats().callbacks).toBe(i)
    }
    const [hook] = va.hooks()
    expect(hook.placements).toBe(51) // 登记时一次 + 50 次重画
    expect(hook.state).toBe('attached')
    // 自家的写入没有引出额外回调:回调数 = 重画数,处理轮数 = 回调数 + 登记那一轮
    expect(va.stats()).toMatchObject({ callbacks: 50, passes: 51, writes: 51 })
    va.close()
  })

  it('同一个任务里连着重画 50 次:合成一次回调、一轮处理、一个节点', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    for (let i = 0; i < 50; i++) fc.render()
    await micro()
    expect(va.stats()).toMatchObject({ callbacks: 1, passes: 2 })
    expect(addonNodes(view)).toHaveLength(1)
    va.close()
  })

  it('已经摆对的一轮零写入:原插件改了不相干的地方,宿主一个节点都不动', async () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    const writes0 = va.stats().writes
    const seen: MutationRecord[] = []
    const spy = new MutationObserver((r) => seen.push(...r))
    spy.observe(view, { childList: true, subtree: true, attributes: true, characterData: true })
    view.querySelector('[data-count]')!.textContent = '99'
    view.querySelector('[data-main]')!.append(document.createElement('hr'))
    await micro()
    expect(va.stats().passes).toBe(2)
    expect(va.stats().writes).toBe(writes0)
    expect(seen.length).toBeGreaterThan(0) // 独立观察者确实看到了原插件那两处
    expect(seen.every((r) => !(r.target instanceof Element && r.target.hasAttribute(ANCHOR_ATTR)))).toBe(true)
    // 独立观察者只看到原插件那两处改动,没有宿主的写入
    expect(seen.every((r) => !Array.from(r.addedNodes).concat(Array.from(r.removedNodes)).some((n) => n instanceof Element && n.hasAttribute(ANCHOR_ATTR)))).toBe(true)
    spy.disconnect()
    va.close()
  })

  it('拓展改自己按钮里的字不算原插件的变化,不处理', async () => {
    fakeFlashcards(view)
    const va = make()
    const b = button('Read')
    va.scope('speak').insert('.fc-hdr', b, { id: 'speak' })
    b.textContent = 'Reading…'
    b.append(document.createElement('i'))
    await micro()
    expect(va.stats()).toMatchObject({ callbacks: 1, ignored: 1, passes: 1 })
    va.close()
  })

  it('负对照 noIgnoreOwn:不丢自家记录,回调翻倍(第二层「摆对零写入」兜住,仍不打转、仍一个)', async () => {
    const fc = fakeFlashcards(view)
    const va = make({ faults: { noIgnoreOwn: true } })
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    await micro() // 登记那一轮自己写的记录也会回来
    const c0 = va.stats().callbacks
    for (let i = 0; i < 10; i++) { fc.render(); await micro() }
    expect(va.stats().callbacks - c0).toBe(20)
    expect(addonNodes(view)).toHaveLength(1)
    va.close()
  })

  it('负对照 noRemount:只挂第一次,重画一次就没了(「恰好一个」的断言抓得住)', async () => {
    const fc = fakeFlashcards(view)
    const va = make({ faults: { noRemount: true } })
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    fc.render()
    await micro()
    expect(addonNodes(view)).toHaveLength(0)
    expect(va.hooks()[0].state).toBe('pending')
    va.close()
  })

  it('原插件只往头部末尾追加了一个节点:放回末尾;两个挂在末尾的不互相抢位', async () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('a').insert('.fc-hdr', button('A'), { id: 'a' })
    va.scope('b').insert('.fc-hdr', button('B'), { id: 'b' })
    const hdr = view.querySelector('.fc-hdr')!
    hdr.append(document.createElement('em'))
    await micro()
    await micro()
    const kids = Array.from(hdr.children)
    expect(kids.slice(-2).map((k) => k.getAttribute(ANCHOR_ATTR))).toEqual(['a/a', 'b/b'])
    expect(va.stats()).toMatchObject({ callbacks: 1, passes: 3 })
    va.close()
  })
})

describe('同一位置多个挂件,顺序固定', () => {
  it('两个挂件同一位置,重画 20 次顺序不变;按 order 排,不按登记先后', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('second', { order: 2 }).insert('.fc-hdr', button('2'), { id: 'x' })
    va.scope('first', { order: 1 }).insert('.fc-hdr', button('1'), { id: 'x' })
    const orderNow = () => Array.from(view.querySelector('.fc-hdr')!.children).filter((c) => c.hasAttribute(ANCHOR_ATTR)).map((c) => c.textContent)
    expect(orderNow()).toEqual(['1', '2'])
    for (let i = 0; i < 20; i++) {
      fc.render()
      await micro()
      expect(orderNow()).toEqual(['1', '2'])
    }
    va.close()
  })

  it('start / before / after 也成组有序,重画后照旧', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    const a = va.scope('a')
    const b = va.scope('b')
    a.insert('.fc-hdr', button('S1'), { id: 's', position: 'start' })
    b.insert('.fc-hdr', button('S2'), { id: 's', position: 'start' })
    a.insert('[data-refresh]', button('B1'), { id: 'bf', position: 'before' })
    b.insert('[data-refresh]', button('B2'), { id: 'bf', position: 'before' })
    a.insert('[data-refresh]', button('A1'), { id: 'af', position: 'after' })
    b.insert('[data-refresh]', button('A2'), { id: 'af', position: 'after' })
    const check = () => {
      const kids = Array.from(view.querySelector('.fc-hdr')!.children)
      const ref = kids.findIndex((k) => k.hasAttribute('data-refresh'))
      expect(kids.slice(0, 2).map((k) => k.textContent)).toEqual(['S1', 'S2'])
      expect(kids.slice(ref - 2, ref).map((k) => k.textContent)).toEqual(['B1', 'B2'])
      expect(kids.slice(ref + 1, ref + 3).map((k) => k.textContent)).toEqual(['A1', 'A2'])
      expect(addonNodes(view)).toHaveLength(6)
    }
    check()
    for (let i = 0; i < 5; i++) { fc.render(); await micro(); check() }
    va.close()
  })

  it('同一个 id 再登记一次 = 换掉旧的;旧的撤销函数作废', () => {
    fakeFlashcards(view)
    const va = make()
    const s = va.scope('speak')
    const undoOld = s.insert('.fc-hdr', button('old'), { id: 'speak' })
    s.insert('.fc-hdr', button('new'), { id: 'speak' })
    expect(addonNodes(view).map((n) => n.textContent)).toEqual(['new'])
    undoOld()
    expect(addonNodes(view).map((n) => n.textContent)).toEqual(['new'])
    va.close()
  })
})

describe('on():根上委托、回调包住、只听不拦', () => {
  it('重画后照样听得到;原插件的处理器把目标重画掉了也能认出点的是哪一块', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    const hits: string[] = []
    va.scope('log').on('[data-flip]', 'click', (_e, m) => hits.push(m.textContent ?? ''), { id: 'flip' })
    va.scope('log').on('.fc-rate .fc-btn[data-grade="3"]', 'click', (_e, m) => hits.push('grade ' + (m as HTMLElement).dataset.grade), { id: 'grade' })
    // 指到多处只认第一处(和 insert 一样):.fc-rate .fc-btn 指的是 1 分那个,点 3 分不算
    va.scope('log').on('.fc-rate .fc-btn', 'click', (_e, m) => hits.push('first ' + (m as HTMLElement).dataset.grade), { id: 'first' })
    ;(view.querySelector('[data-flip]') as HTMLElement).click() // 原插件的处理器同步重画,按钮被冲掉
    await micro()
    ;(view.querySelector('[data-grade="3"]') as HTMLElement).click()
    await micro()
    fc.render(); await micro()
    ;(view.querySelector('[data-flip]') as HTMLElement).click()
    expect(hits).toEqual(['Show answer', 'grade 3', 'Show answer'])
    expect(fc.renders).toBe(5)
    va.close()
  })

  it('拓展自己加的节点上的点击不触发别的 on()', () => {
    fakeFlashcards(view)
    const va = make()
    const hits: string[] = []
    const mine = button('Read')
    va.scope('speak').insert('.fc-body', mine, { id: 'speak' })
    va.scope('log').on('.fc-body', 'click', () => hits.push('body'))
    mine.click()
    expect(hits).toEqual([])
    ;(view.querySelector('[data-main]') as HTMLElement).click()
    expect(hits).toEqual(['body'])
    va.close()
  })

  it('匹配和 insert 同一套:视图根自己不算(closest 不越过根),:scope 指视图根', () => {
    fakeFlashcards(view)
    view.classList.add('zone')
    const va = make()
    const hits: string[] = []
    va.scope('log').on('.zone', 'click', () => hits.push('zone'))
    va.scope('log2').on(':scope > .fc-root', 'click', () => hits.push('scope'))
    ;(view.querySelector('[data-title]') as HTMLElement).click()
    expect(hits).toEqual(['scope'])
    expect(va.hooks().map((h) => [h.selector, h.state])).toEqual([['.zone', 'pending'], [':scope > .fc-root', 'attached']])
    va.close()
  })

  it('回调抛错:报到对应拓展 + 挂件头上,别的拓展和原插件照常', () => {
    const fc = fakeFlashcards(view)
    const va = make()
    const hits: string[] = []
    va.scope('bad').on('[data-flip]', 'click', () => { throw new Error('boom') }, { id: 'oops' })
    va.scope('good').on('[data-flip]', 'click', () => hits.push('good'))
    ;(view.querySelector('[data-flip]') as HTMLElement).click()
    expect(hits).toEqual(['good'])
    expect(fc.renders).toBe(2) // 原插件的处理器照跑(翻面重画了)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ owner: 'bad', id: 'oops', kind: 'callback' })
    va.close()
  })

  it('stopPropagation / preventDefault 不生效,原插件的处理器照跑,记一笔 blocked', () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('rude').on('[data-flip]', 'click', (e) => { e.stopPropagation(); e.stopImmediatePropagation(); e.preventDefault(); expect(e.type).toBe('click') }, { id: 'stop' })
    const notCanceled = view.querySelector('[data-flip]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(notCanceled).toBe(true)
    expect(fc.renders).toBe(2)
    expect(errors.map((e) => [e.owner, e.kind])).toEqual([['rude', 'blocked'], ['rude', 'blocked'], ['rude', 'blocked']])
    va.close()
  })
})

describe('text()', () => {
  it('读显示的字,不含拓展加的东西;没有这一块 → null;只在根里找', () => {
    fakeFlashcards(view)
    const outside = document.createElement('div')
    outside.className = 'only-outside'
    outside.textContent = 'x'
    document.body.append(outside)
    const va = make()
    const s = va.scope('speak')
    s.insert('.fc-card', button('朗读'), { id: 'speak' })
    expect(s.text('.fc-card .front')).toBe('勉強')
    expect(s.text('.fc-card')).toBe('勉強Show answer')
    expect(s.text('.fc-rate')).toBeNull()
    expect(s.text('.only-outside')).toBeNull()
    va.close()
  })
})

describe('撤销摘干净', () => {
  it('撤销后没有容器、根上没有监听、观察器停了(再重画回调数不动)', async () => {
    const fc = fakeFlashcards(view)
    const added: string[] = []
    const removed: string[] = []
    const add = view.addEventListener.bind(view)
    const rem = view.removeEventListener.bind(view)
    const flag = (o: unknown) => (typeof o === 'boolean' ? o : !!(o as { capture?: boolean } | undefined)?.capture)
    vi.spyOn(view, 'addEventListener').mockImplementation((t, l, o) => { added.push(`${t}:${flag(o)}`); add(t, l, o) })
    vi.spyOn(view, 'removeEventListener').mockImplementation((t, l, o) => { removed.push(`${t}:${flag(o)}`); rem(t, l, o) })
    const va = make()
    const s = va.scope('speak')
    const undo1 = s.insert('.fc-hdr', button('Read'), { id: 'speak' })
    const undo2 = s.on('[data-flip]', 'click', () => {})
    const undo3 = va.scope('other').on('.fc-card', 'click', () => {})
    for (let i = 0; i < 5; i++) { fc.render(); await micro() }
    undo1(); undo2(); undo3()
    expect(addonNodes(view)).toHaveLength(0)
    expect(added).toEqual(['click:true'])
    expect(removed).toEqual(['click:true'])
    const c = va.stats().callbacks
    for (let i = 0; i < 5; i++) { fc.render(); await micro() }
    expect(va.stats().callbacks).toBe(c)
    expect(va.hooks()).toEqual([])
  })

  it('scope.dispose 只撤这一个拓展的;close 全撤', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    const a = va.scope('a')
    a.insert('.fc-hdr', button('A'), { id: 'a' })
    a.on('.fc-card', 'click', () => {})
    va.scope('b').insert('.fc-hdr', button('B'), { id: 'b' })
    a.dispose()
    fc.render(); await micro()
    expect(addonNodes(view).map((n) => n.getAttribute(ANCHOR_ATTR))).toEqual(['b/b'])
    va.close()
    expect(addonNodes(view)).toHaveLength(0)
    expect(() => va.scope('c').insert('.fc-hdr', button('C'), { id: 'c' })).toThrow()
  })
})

describe('还没出现 / 没对上', () => {
  it('翻面才出现的评分区:翻面前「还没出现」、翻面后挂上、翻回去又是「还没出现」;重画再多也不算错', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.fc-rate', button('R'), { id: 'rate', position: 'start' })
    const st = () => va.hooks()[0]
    expect(st().state).toBe('pending')
    for (let i = 0; i < 30; i++) { fc.render(); await micro() } // 没翻面一直重画(刷新、语言、索引更新)
    expect(st().state).toBe('pending')
    expect(st().maxMissRun).toBeGreaterThanOrEqual(30)
    expect(errors).toEqual([])
    fc.flip(); await micro()
    expect(st().state).toBe('attached')
    expect(view.querySelector('.fc-rate')!.firstElementChild!.getAttribute(ANCHOR_ATTR)).toBe('speak/rate')
    fc.rate(); await micro()
    expect(st().state).toBe('pending')
    expect(addonNodes(view)).toHaveLength(0)
    va.close()
  })

  it('类名切换让那一块出现(没有 childList 变化)也挂得上', async () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.is-open', button('R'), { id: 'open' })
    expect(va.hooks()[0].state).toBe('pending')
    view.querySelector('.fc-body')!.classList.add('is-open')
    await micro()
    expect(va.hooks()[0].state).toBe('attached')
    va.close()
  })

  it('「没对上」按打开次数算:连着 3 次打开都没见到才算;同版本见过一次就不算;见到即恢复;只标那一条', async () => {
    const store = new Map<string, AnchorHistoryRecord>()
    const history: AnchorHistory = { get: (k) => store.get(k), set: (k, v) => { store.set(k, v) } }
    const open = (version: string, show: boolean) => {
      view.replaceChildren()
      const fc = fakeFlashcards(view)
      if (show) fc.flip()
      const va = make({ history, version, missLimit: 3 })
      const s = va.scope('speak')
      s.insert('.fc-rate', button('R'), { id: 'rate' })
      s.insert('.fc-hdr', button('H'), { id: 'hdr' })
      const state = (id: string) => va.hooks().find((h) => h.id === id)!.state
      return { va, fc, state }
    }
    // 1.0 下见过一次评分区 → 之后 5 次打开都没翻面,仍是「还没出现」
    let o = open('1.0', true); expect(o.state('rate')).toBe('attached'); o.va.close()
    for (let i = 0; i < 5; i++) { o = open('1.0', false); expect(o.state('rate')).toBe('pending'); o.va.close() }
    // 升到 2.0,作者改了评分区类名(这里用「从不翻面」模拟找不到):前 3 次「还没出现」,第 4 次「没对上」
    for (let i = 0; i < 3; i++) { o = open('2.0', false); expect(o.state('rate')).toBe('pending'); o.va.close() }
    o = open('2.0', false)
    expect(o.state('rate')).toBe('unmatched')
    expect(o.state('hdr')).toBe('attached') // 同一拓展的别的挂件照常
    expect(addonNodes(view)).toHaveLength(1)
    o.va.close()
    // 退回 1.0:那个版本确认过,不算「没对上」
    o = open('1.0', false); expect(o.state('rate')).toBe('pending'); o.va.close()
    // 回到 2.0 仍是「没对上」;这一次里翻面见到了 → 立刻恢复,2.0 也就确认了
    o = open('2.0', false)
    expect(o.state('rate')).toBe('unmatched')
    o.fc.flip(); await micro()
    expect(o.state('rate')).toBe('attached')
    o.va.close()
    for (let i = 0; i < 5; i++) { o = open('2.0', false); expect(o.state('rate')).toBe('pending'); o.va.close() }
    expect(errors).toEqual([])
  })

  it('适配后换了选择器 = 重新记账', () => {
    const store = new Map<string, AnchorHistoryRecord>()
    const history: AnchorHistory = { get: (k) => store.get(k), set: (k, v) => { store.set(k, v) } }
    for (let i = 0; i < 3; i++) {
      const va = make({ history, version: '2.0' })
      va.scope('speak').insert('.fc-rate-old', button('R'), { id: 'rate' })
      va.close()
    }
    let va = make({ history, version: '2.0' })
    va.scope('speak').insert('.fc-rate-old', button('R'), { id: 'rate' })
    expect(va.hooks()[0].state).toBe('unmatched')
    va.close()
    va = make({ history, version: '2.0' })
    va.scope('speak').insert('.fc-rate-new', button('R'), { id: 'rate' })
    expect(va.hooks()[0].state).toBe('pending')
    va.close()
  })
})

describe('出错只停那一条', () => {
  it('选择器写错:停这一条、报到它头上,别的照常', () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('bad').insert('.fc-hdr[', button('x'), { id: 'broken' })
    va.scope('good').insert('.fc-hdr', button('ok'), { id: 'fine' })
    const hooks = va.hooks()
    expect(hooks.find((h) => h.id === 'broken')).toMatchObject({ state: 'stopped', reason: 'selector' })
    expect(hooks.find((h) => h.id === 'fine')!.state).toBe('attached')
    expect(errors.map((e) => [e.owner, e.id, e.kind])).toEqual([['bad', 'broken', 'selector']])
    va.close()
  })

  it('原插件一看到外来节点就重画(会跟宿主打起来):硬闸停这一条,原插件和别的挂件照常,不卡死', async () => {
    const fc = fakeFlashcards(view)
    // 敌对的原插件:头部里出现不认识的节点就整块重画
    const hostile = new MutationObserver(() => {
      const hdr = view.querySelector('.fc-hdr')
      if (hdr && hdr.querySelector(`[${ANCHOR_ATTR}="loop/fight"]`)) fc.render()
    })
    hostile.observe(view, { childList: true, subtree: true })
    const tasks: Array<() => void> = []
    const va = make({ loopLimit: 20, nextTask: (fn) => tasks.push(fn) })
    va.scope('calm').insert('.fc-body', button('calm'), { id: 'calm' })
    va.scope('loop').insert('.fc-hdr', button('fight'), { id: 'fight' })
    for (let i = 0; i < 60; i++) await micro()
    const fight = va.hooks().find((h) => h.id === 'fight')!
    expect(fight).toMatchObject({ state: 'stopped', reason: 'loop' })
    expect(fight.placements).toBe(21)
    // 原插件整块重画时 calm 也被一起重新挂了同样多次;硬闸只停超限里最后登记的 fight
    expect(errors.map((e) => [e.owner, e.id, e.kind])).toEqual([['loop', 'fight', 'loop']])
    expect(va.hooks().find((h) => h.id === 'calm')!.state).toBe('attached')
    expect(addonNodes(view).map((n) => n.getAttribute(ANCHOR_ATTR))).toEqual(['calm/calm'])
    const r = fc.renders
    for (let i = 0; i < 10; i++) await micro()
    expect(fc.renders).toBe(r) // 停下了
    hostile.disconnect()
    va.close()
  })

  it('缺省硬闸不误伤:一个任务里靠 promise 连着重画 100 次也不停', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    for (let i = 0; i < 100; i++) { fc.render(); await micro() }
    expect(va.hooks()[0].state).toBe('attached')
    expect(errors).toEqual([])
    va.close()
  })

  it('任务之间硬闸计数清零:正常的快速重画(跨任务)不会被误停', async () => {
    const fc = fakeFlashcards(view)
    const va = make({ loopLimit: 5 })
    va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    for (let i = 0; i < 40; i++) { fc.render(); await macro() }
    expect(va.hooks()[0].state).toBe('attached')
    expect(errors).toEqual([])
    va.close()
  })
})

describe('评审补的边角(Codex 12-05)', () => {
  it('原插件刚重画、观察器还没回调就撤掉另一个挂件:留下的挂件照样放回', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    va.scope('a').insert('.fc-hdr', button('A'), { id: 'a' })
    const undoB = va.scope('b').insert('.fc-body', button('B'), { id: 'b' })
    fc.render()
    undoB()
    await micro()
    expect(addonNodes(view).map((n) => n.getAttribute(ANCHOR_ATTR))).toEqual(['a/a'])
    expect(addonNodes(view)[0].parentElement).toBe(view.querySelector('.fc-hdr'))
    va.close()
  })

  it('原插件用 innerHTML += 重画(把容器复制了一份):副本摘掉,仍恰好一个;撤销后不留副本', async () => {
    const fc = fakeFlashcards(view)
    const va = make()
    const undo = va.scope('speak').insert('.fc-hdr', button('Read'), { id: 'speak' })
    fc.root.innerHTML += '<footer></footer>'
    await micro()
    expect(addonNodes(view)).toHaveLength(1)
    undo()
    expect(addonNodes(view)).toHaveLength(0)
    va.close()
  })

  it('只改 data-* 属性让那一块出现也挂得上', async () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('speak').insert('[data-ready] .fc-hdr', button('R'), { id: 'r' })
    expect(va.hooks()[0].state).toBe('pending')
    view.querySelector('.fc-root')!.setAttribute('data-ready', '')
    await micro()
    expect(va.hooks()[0].state).toBe('attached')
    va.close()
  })

  it('async 回调里的错也报到拓展 + 挂件头上', async () => {
    fakeFlashcards(view)
    const va = make()
    va.scope('bad').on('[data-flip]', 'click', async () => { await Promise.resolve(); throw new Error('later') }, { id: 'async' })
    ;(view.querySelector('[data-flip]') as HTMLElement).click()
    await micro()
    expect(errors.map((e) => [e.owner, e.id, e.kind])).toEqual([['bad', 'async', 'callback']])
    va.close()
  })

  it('onError 里关掉整个视图的锚点:这一轮处理完才报,不会把挂件又放回去', () => {
    fakeFlashcards(view)
    let va: ReturnType<typeof make> | null = null
    va = make({ onError: () => va!.close() })
    va.scope('good').insert('.fc-hdr', button('ok'), { id: 'fine' })
    va.scope('bad').insert('.fc-hdr[', button('x'), { id: 'broken' })
    expect(addonNodes(view)).toHaveLength(0)
    expect(va.hooks()).toEqual([])
  })

  it('见到过之后撤了又登记同一个挂件:这一次打开仍算见过,不记一次「没见到」', () => {
    const store = new Map<string, AnchorHistoryRecord>()
    const history: AnchorHistory = { get: (k) => store.get(k), set: (k, v) => { store.set(k, v) } }
    fakeFlashcards(view)
    const va = make({ history, version: '1.0' })
    const s = va.scope('speak')
    s.insert('.fc-hdr', button('R'), { id: 'x' })
    view.querySelector('.fc-root')!.innerHTML = ''
    s.insert('.fc-hdr', button('R'), { id: 'x' })
    va.close()
    expect([...store.values()]).toEqual([{ streak: 0, confirmed: ['1.0'] }])
  })

  it('history 写失败:close 照样摘干净', () => {
    fakeFlashcards(view)
    const va = make({ history: { get: () => undefined, set: () => { throw new Error('disk full') } } })
    va.scope('speak').insert('.fc-hdr', button('R'), { id: 'x' })
    va.scope('speak').on('.fc-card', 'click', () => {})
    expect(() => va.close()).not.toThrow()
    expect(addonNodes(view)).toHaveLength(0)
    expect(va.hooks()).toEqual([])
  })

  it('close 之后再 insert:报错,但不把拓展的元素从原处摘走', () => {
    fakeFlashcards(view)
    const va = make()
    va.close()
    const holder = document.createElement('div')
    const b = button('R')
    holder.append(b)
    expect(() => va.scope('speak').insert('.fc-hdr', b, { id: 'x' })).toThrow()
    expect(b.parentElement).toBe(holder)
  })

  it('因为打转被停的挂件,这一次打开里重新登记同一个 id 仍是停着的', async () => {
    const fc = fakeFlashcards(view)
    const hostile = new MutationObserver(() => {
      if (view.querySelector(`.fc-hdr [${ANCHOR_ATTR}="loop/fight"]`)) fc.render()
    })
    hostile.observe(view, { childList: true, subtree: true })
    const va = make({ loopLimit: 10, nextTask: () => {} })
    const s = va.scope('loop')
    s.insert('.fc-hdr', button('fight'), { id: 'fight' })
    for (let i = 0; i < 30; i++) await micro()
    expect(va.hooks()[0].state).toBe('stopped')
    const r = fc.renders
    s.insert('.fc-hdr', button('fight again'), { id: 'fight' })
    for (let i = 0; i < 30; i++) await micro()
    expect(va.hooks()[0]).toMatchObject({ state: 'stopped', reason: 'loop' })
    expect(fc.renders).toBe(r)
    hostile.disconnect()
    va.close()
  })
})
