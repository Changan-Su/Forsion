// @vitest-environment happy-dom
// 插件拓展第 4 步:往原插件请宿主弹的菜单里加一项(按条目文字认菜单,唯一对上才加;检查第 12 条:换了界面语言不加到别的菜单上)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const i18n = vi.hoisted(() => ({ locale: 'zh' as 'zh' | 'en' }))
vi.mock('../../../i18n', async (orig) => ({ ...await orig<object>(), currentLocale: () => i18n.locale })) // 只换语言;其余照原样(host → control 会登记文案)
import { createEffectScope } from '../effectScope'
import type { PluginMenuEntry } from '../contextMenuSurface'
import { addonHooks } from './hookTable'
import { addonFaults, resetAddonFaultsForTest } from './attribution'
import { setAddonsEnabledForTest } from './flag'
import { checkMenuTarget, createMenuMembers, menuHookInfo, menuOpen, resetMenuAddonsForTest } from './menu'
import * as host from './host'

const BASE = { id: 'flashcards', packageId: 'flashcards', version: '1.3.0' }
const scopes: { close(): void }[] = []
const facade = (addonId: string) => {
  const scope = createEffectScope(addonId)
  scopes.push(scope)
  return { scope, ...createMenuMembers({ addonId, base: BASE, scope }) }
}

type Item = Extract<PluginMenuEntry, { kind: 'item' }>
const item = (label: unknown): Item => ({ kind: 'item', label, run: vi.fn() })
/** 模仿宿主的 openMenuNow:记下画出来的行;句柄 update 换一份行。 */
function fakeOpen() {
  const painted: (readonly PluginMenuEntry[])[] = []
  let open = true
  const open$ = (items: readonly PluginMenuEntry[]) => {
    painted.push(items)
    return Object.assign(() => { open = false }, { update: (next: readonly PluginMenuEntry[]) => { if (open) painted.push(next) } })
  }
  return { open: open$, painted, last: () => painted[painted.length - 1] }
}
const labels = (rows: readonly PluginMenuEntry[]): string[] => rows.map((r) => (r.kind === 'sep' ? '—' : typeof r.label === 'string' ? r.label : JSON.stringify(r.label)))

/** 两个菜单:卡组菜单(条目是 { zh, en })和卡片菜单(插件自己按语言给纯文字);两个都有「删除」。 */
const deckMenu = (): PluginMenuEntry[] => [
  item({ zh: '重命名', en: 'Rename' }), item({ zh: '导出卡组', en: 'Export deck' }), { kind: 'sep' }, item({ zh: '删除', en: 'Delete' }),
]
const cardMenu = (lang: 'zh' | 'en'): PluginMenuEntry[] => lang === 'zh'
  ? [item('编辑'), item('暂停'), item('删除')]
  : [item('Edit'), item('Suspend'), item('Delete')]

beforeEach(() => { i18n.locale = 'zh'; vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => {
  for (const s of scopes.splice(0)) s.close()
  resetMenuAddonsForTest()
  resetAddonFaultsForTest()
  setAddonsEnabledForTest(undefined)
  vi.restoreAllMocks()
})

describe('认菜单:整条文字相等、唯一对上才加', () => {
  it('ignores late updates without evaluating plugin labels after replacement or close', () => {
    facade('anki').menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run() {} })
    const first = fakeOpen(), second = fakeOpen()
    const old = menuOpen('flashcards', deckMenu(), first.open)
    const ctl = new AbortController()
    const current = menuOpen('flashcards', deckMenu(), second.open, undefined, ctl.signal)
    const label = vi.fn(() => 'Export deck')
    old.update([item(label)])
    ctl.abort()
    current.update([item(label)])
    expect(label).not.toHaveBeenCalled()
    expect(first.painted).toHaveLength(1)
    expect(second.painted).toHaveLength(1)
  })

  it('对上了:加在最后、前面补一条分隔线;原插件那几条的位置、顺序、回调都不动', () => {
    const a = facade('anki')
    const run = vi.fn()
    a.menu({ has: { zh: '导出卡组', en: 'Export deck' } }).add({ id: 'anki', label: { zh: '导出到 Anki', en: 'Export to Anki' }, run })
    const f = fakeOpen()
    const items = deckMenu()
    menuOpen('flashcards', items, f.open)
    const rows = f.last()
    expect(rows.slice(0, items.length)).toEqual(items)
    expect(labels(rows.slice(items.length))).toEqual(['—', JSON.stringify({ zh: '导出到 Anki', en: 'Export to Anki' })])
    ;(rows[rows.length - 1] as Item).run()
    expect(run).toHaveBeenCalledTimes(1)
    expect(menuHookInfo(addonHooks.byAddon('anki')[0].id)).toEqual({ outcome: 'added', menus: 1 })
    expect(checkMenuTarget(addonHooks.byAddon('anki')[0])).toBe('present')
  })

  it('只「含有」不算:「导出」认不成「导出卡组」;别的插件开的菜单不加;小节标题也认', () => {
    const a = facade('anki')
    a.menu({ has: '导出' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    const items = deckMenu()
    expect(menuOpen('flashcards', items, f.open)).toBeTypeOf('function')
    expect(f.last()).toBe(items)
    menuOpen('other-plugin', deckMenu(), f.open)
    expect(labels(f.last())).not.toContain('X')
    const b = facade('head')
    b.menu({ has: 'Export…' }).add({ id: 'y', label: 'Y', run() {} })
    menuOpen('flashcards', [{ kind: 'head', label: 'Export' }, item('CSV')], f.open)
    expect(labels(f.last())).toEqual(['Export', 'CSV', '—', 'Y'])
  })

  it('一段字在一个菜单里对上两条 = 认不准:不加,状态 mismatch,写明对上几条', () => {
    const a = facade('dup')
    a.menu({ has: 'Delete' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Delete'), item('Edit'), item({ zh: '删除', en: 'Delete' })], f.open)
    expect(labels(f.last())).not.toContain('X')
    const hook = addonHooks.byAddon('dup')[0]
    expect(hook.status).toBe('mismatch')
    expect(menuHookInfo(hook.id)).toEqual({ outcome: 'ambiguous-in-menu', menus: 0, matches: 2 })
  })

  it('同一段字出现在两个样子不同的菜单里(重名)= 认不准:第二个不加,之后哪个都不加;给几段字就认得准', () => {
    const a = facade('dup')
    a.menu({ has: { zh: '删除', en: 'Delete' } }).add({ id: 'x', label: 'X', run() {} })
    const b = facade('precise')
    b.menu({ has: [{ zh: '删除', en: 'Delete' }, { zh: '导出卡组', en: 'Export deck' }] }).add({ id: 'y', label: 'Y', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', deckMenu(), f.open)
    expect(labels(f.last()).slice(-3)).toEqual(['—', 'X', 'Y'])
    menuOpen('flashcards', cardMenu('zh'), f.open)
    expect(labels(f.last())).toEqual(['编辑', '暂停', '删除']) // 卡片菜单:X 认不准、Y 对不上
    menuOpen('flashcards', deckMenu(), f.open)
    expect(labels(f.last()).slice(-2)).toEqual(['—', 'Y']) // 认不准之后 X 哪个都不加
    const hx = addonHooks.byAddon('dup')[0]
    expect([hx.status, menuHookInfo(hx.id)?.outcome, checkMenuTarget(hx)]).toEqual(['mismatch', 'ambiguous-menus', 'absent'])
    expect(addonHooks.byAddon('precise')[0].status).toBe('ok')
  })

  it('「同一个菜单」= 条目集合完全一样:两个只差一项的菜单是两个菜单(第二个不加、认不准);条目变了也宁可不加', () => {
    const a = facade('anki')
    a.menu({ has: 'Export' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export'), item('Copy'), item('Rename'), item('Delete')], f.open)
    expect(labels(f.last()).slice(-1)).toEqual(['X'])
    menuOpen('flashcards', [item('Export'), item('Copy'), item('Rename'), item('Archive')], f.open)
    expect(labels(f.last())).toEqual(['Export', 'Copy', 'Rename', 'Archive'])
    expect(menuHookInfo(addonHooks.byAddon('anki')[0].id)?.outcome).toBe('ambiguous-menus')
    menuOpen('flashcards', [item('Export'), item('Copy'), item('Rename'), item('Delete')], f.open)
    expect(labels(f.last())).not.toContain('X') // 认不准之后哪个都不加
  })
})

describe('检查第 12 条:切换界面语言后,要么仍加在对的菜单上,要么不加,不会加到别的菜单上', () => {
  it('条目是 { zh, en } 的菜单:换语言照样加在它上面;插件自己按语言给纯文字的那个:换语言后不加;从没加到另一个菜单上', () => {
    const a = facade('anki')
    a.menu({ has: { zh: '导出卡组', en: 'Export deck' } }).add({ id: 'deck', label: 'Anki', run() {} })
    const b = facade('card')
    b.menu({ has: { zh: '暂停', en: 'Suspend' } }).add({ id: 'card', label: 'Card+', run() {} })
    const f = fakeOpen()
    const seen: Record<string, string[]> = {}
    const openAs = (name: string, rows: PluginMenuEntry[]) => { menuOpen('flashcards', rows, f.open); seen[name] = labels(f.last()) }
    // 中文界面
    openAs('deck-zh', deckMenu())
    openAs('card-zh', cardMenu('zh'))
    // 切到英文界面(宿主求值 { zh, en } 跟着变;插件自己给的纯文字换成英文)
    i18n.locale = 'en'
    openAs('deck-en', deckMenu())
    openAs('card-en', cardMenu('en'))
    openAs('deck-en2', deckMenu())
    // 再切回中文:纯文字那个菜单照常加回来(换语言那一次不算认不准)
    i18n.locale = 'zh'
    openAs('card-zh2', cardMenu('zh'))
    expect(seen['deck-zh'].slice(-2)).toEqual(['—', 'Anki'])
    expect(seen['card-zh'].slice(-2)).toEqual(['—', 'Card+'])
    expect(seen['deck-en'].slice(-2)).toEqual(['—', 'Anki'])
    expect(seen['deck-en2'].slice(-2)).toEqual(['—', 'Anki'])
    expect(seen['card-en']).toEqual(['Edit', 'Suspend', 'Delete']) // 纯文字换了语言 = 样子不同:不加(不会加错)
    expect(seen['card-zh2'].slice(-2)).toEqual(['—', 'Card+'])
    expect(addonHooks.byAddon('card')[0].status).toBe('ok')
    for (const [name, rows] of Object.entries(seen)) {
      if (name.startsWith('deck')) expect(rows).not.toContain('Card+')
      else expect(rows).not.toContain('Anki')
    }
  })

  it('纯文字的 has 只写了中文:英文界面里对不上,不加', () => {
    const a = facade('zh-only')
    a.menu({ has: '暂停' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', cardMenu('en'), f.open)
    expect(labels(f.last())).toEqual(['Edit', 'Suspend', 'Delete'])
    expect(menuHookInfo(addonHooks.byAddon('zh-only')[0].id)?.outcome).toBe('never')
  })
})

describe('update / 回调 / 停用', () => {
  it('菜单 update 换行时再加一遍(同一个菜单);update 只判断不记账;拓展停用 → 开着的那份当场去掉它那一项;迟到的点击作废', () => {
    const a = facade('anki')
    const run = vi.fn()
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run })
    const f = fakeOpen()
    const handle = menuOpen('flashcards', [item('Export deck'), item('Rename')], f.open)
    const stale = f.last()[3] as Item
    handle.update([item('Export deck'), { ...item('Rename'), checked: true }]) // 同一批条目(勾了一项):照样加
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', '—', 'X'])
    handle.update([item('Export deck'), item('Rename'), item('Other')]) // 换成了别的样子:这一次不加,也不记成认不准
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', 'Other'])
    expect(addonHooks.byAddon('anki')[0].status).toBe('ok')
    handle.update([item('Export deck'), item('Rename')])
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', '—', 'X'])
    a.scope.close()
    expect(labels(f.last())).toEqual(['Export deck', 'Rename'])
    stale.run()
    expect(run).not.toHaveBeenCalled()
    handle()
    handle.update([item('Export deck')]) // 关了之后是空操作
    expect(labels(f.last())).toEqual(['Export deck', 'Rename'])
  })

  it('别处标「停住」(paused,第 5 步):开着的菜单(下一个微任务里)去掉那一项、点了也不调、新开的不加、不认菜单、状态不顶掉;标回来放回', async () => {
    const a = facade('anki')
    const xRun = vi.fn()
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run: xRun })
    const b = facade('other')
    b.menu({ has: 'Export deck' }).add({ id: 'y', label: 'Y', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck'), item('Rename')], f.open)
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', '—', 'X', 'Y'])
    const x = addonHooks.byAddon('anki')[0]
    const shown = f.last()[3] as Item
    addonHooks.setStatus(x.id, 'paused')
    shown.run() // 还没重画:点了也不调
    expect(xRun).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', '—', 'Y'])
    // 停着时:新开的菜单不加它;连两个不一样的菜单都对上也不记成认不准(停着的不认菜单),状态仍 paused
    const g = fakeOpen()
    menuOpen('flashcards', [item('Export deck'), item('Rename')], g.open)
    menuOpen('flashcards', [item('Export deck'), item('Delete')], g.open)
    expect(labels(g.painted[0])).toEqual(['Export deck', 'Rename', '—', 'Y'])
    expect(labels(g.painted[1])).toEqual(['Export deck', 'Delete'])
    expect(addonHooks.get(x.id)!.status).toBe('paused')
    expect(menuHookInfo(x.id)).toMatchObject({ outcome: 'added', menus: 1 }) // 停着的没学
    const y = addonHooks.byAddon('other')[0]
    expect(menuHookInfo(y.id)?.outcome).toBe('ambiguous-menus') // 没停的照常判成认不准
    expect(addonHooks.get(y.id)!.status).toBe('mismatch')
    // 标回来:最后开着的那份放回(update 只按认定的菜单判断)
    menuOpen('flashcards', [item('Export deck'), item('Rename')], g.open)
    expect(labels(g.last())).toEqual(['Export deck', 'Rename'])
    addonHooks.setStatus(x.id, 'unchecked')
    await Promise.resolve()
    expect(labels(g.last())).toEqual(['Export deck', 'Rename', '—', 'X'])
    expect(addonHooks.get(x.id)!.status).toBe('unchecked') // 放回不改状态(下一次打开才重新判)
  })

  it('登记那一刻就被标停住(表的 add 通知里):不加;标回来后没认定过菜单的等下次打开', async () => {
    const a = facade('anki')
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], f.open)
    expect(labels(f.last())).toEqual(['Export deck', '—', 'X'])
    const b = facade('late')
    const off = addonHooks.subscribe((c) => { if (c.type === 'add' && c.hook.addonId === 'late') addonHooks.setStatus(c.hook.id, 'paused') })
    b.menu({ has: 'Export deck' }).add({ id: 'y', label: 'Y', run() {} })
    off()
    const y = addonHooks.byAddon('late')[0]
    expect(y.status).toBe('paused')
    const g = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], g.open)
    expect(labels(g.last())).toEqual(['Export deck', '—', 'X'])
    addonHooks.setStatus(y.id, 'unchecked')
    await Promise.resolve()
    // 放回要先认定过菜单:没认定过的,这一次不加(重画只按认定过的判断,不从可能已关掉的菜单学)—— 下一次打开才判
    expect(labels(g.last())).toEqual(['Export deck', '—', 'X'])
    const h = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], h.open)
    expect(labels(h.last())).toEqual(['Export deck', '—', 'X', 'Y'])
  })

  it('打开菜单学的时候,另一条改状态的通知里别处当场停住了前面已收下的那条:这份菜单不画它', () => {
    const a = facade('anki')
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run() {} })
    const b = facade('dup')
    b.menu({ has: 'Rename' }).add({ id: 'y', label: 'Y', run() {} })
    const x = addonHooks.byAddon('anki')[0], y = addonHooks.byAddon('dup')[0]
    const off = addonHooks.subscribe((c) => { if (c.type === 'status' && c.hook.id === y.id && c.hook.status === 'mismatch') addonHooks.setStatus(x.id, 'paused') })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck'), item('Rename'), item('Rename')], f.open) // Rename 两条:y 认不准 → mismatch
    off()
    expect(addonHooks.get(y.id)!.status).toBe('mismatch')
    expect(addonHooks.get(x.id)!.status).toBe('paused')
    expect(labels(f.last())).toEqual(['Export deck', 'Rename', 'Rename'])
  })

  it('别处标了 mismatch 的:换行重画不加;新打开的菜单重新判,对上了照加、状态回到 ok', async () => {
    const a = facade('anki')
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run() {} })
    const x = addonHooks.byAddon('anki')[0]
    const f = fakeOpen()
    const handle = menuOpen('flashcards', [item('Export deck')], f.open)
    expect(labels(f.last())).toEqual(['Export deck', '—', 'X'])
    addonHooks.setStatus(x.id, 'mismatch')
    handle.update([item('Export deck')])
    expect(labels(f.last())).toEqual(['Export deck'])
    const g = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], g.open)
    expect(labels(g.last())).toEqual(['Export deck', '—', 'X'])
    expect(addonHooks.get(x.id)!.status).toBe('ok')
  })

  it('换了语言对不上(other-locale)体检判不了;几个拓展的项按挂接表 byBase 的先后', () => {
    const a = facade('anki')
    a.menu({ has: '暂停' }).add({ id: 'x', label: 'X', run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', cardMenu('zh'), f.open)
    const x = addonHooks.byAddon('anki')[0]
    expect(checkMenuTarget(x)).toBe('present')
    i18n.locale = 'en'
    menuOpen('flashcards', cardMenu('en'), f.open)
    menuOpen('flashcards', [item('暂停'), item('Other')], f.open) // 英文界面里一个带「暂停」的别的菜单
    expect(menuHookInfo(x.id)?.outcome).toBe('other-locale')
    expect(checkMenuTarget(x)).toBe('unknown')
    expect(addonHooks.get(x.id)!.status).toBe('ok')
    // 先后:byBase 给什么顺序就按什么顺序(这里换掉 byBase 模仿第 5 步的用户排序)
    const b = facade('first')
    b.menu({ has: 'Export deck' }).add({ id: 'f', label: 'F', run() {} })
    const c = facade('second')
    c.menu({ has: 'Export deck' }).add({ id: 's', label: 'S', run() {} })
    const real = addonHooks.byBase
    const spy = vi.spyOn(addonHooks, 'byBase').mockImplementation((base, kind) => real(base, kind).slice().reverse())
    const g = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], g.open)
    expect(labels(g.last())).toEqual(['Export deck', '—', 'S', 'F'])
    spy.mockRestore()
  })

  it('label 是函数:画的那一刻经 callAddonStep 求值,抛错记到拓展头上、那一行是空字,不外抛', () => {
    const a = facade('anki')
    let n = 0
    a.menu({ has: 'Export deck' }).add({ id: 'dyn', label: () => `Anki ${++n}`, run() {} })
    a.menu({ has: 'Export deck' }).add({ id: 'bad', label: () => { throw new Error('label boom') }, run() {} })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], f.open)
    const rows = f.last()
    const text = (r: PluginMenuEntry) => (r.kind === 'item' && typeof r.label === 'function' ? (r.label as () => unknown)() : null)
    expect(text(rows[2])).toBe('Anki 1')
    let bad: unknown
    expect(() => { bad = text(rows[3]) }).not.toThrow()
    expect(bad).toBe('')
    expect(addonFaults('anki').map((x) => x.message)).toEqual(['label boom'])
  })

  it('那次装载关了之后迟到的 add:什么都不做,不顶掉新那次装载里同 id 的那一项', () => {
    const old = facade('anki')
    const oldMenu = old.menu({ has: 'Export deck' })
    old.scope.close()
    const now = facade('anki')
    now.menu({ has: 'Export deck' }).add({ id: 'x', label: 'New', run() {} })
    expect(oldMenu.add({ id: 'x', label: 'Stale', run() {} })()).toBeUndefined()
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], f.open)
    expect(labels(f.last())).toEqual(['Export deck', '—', 'New'])
  })

  it('点了拓展那一项:同步抛错 / async 拒绝都记到这个拓展这一条头上,不外抛', async () => {
    const a = facade('anki')
    a.menu({ has: 'Export deck' }).add({ id: 'boom', label: 'Boom', run() { throw new Error('boom') } })
    a.menu({ has: 'Export deck' }).add({ id: 'later', label: 'Later', async run() { throw new Error('later') } })
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], f.open)
    const rows = f.last()
    expect(() => (rows[2] as Item).run()).not.toThrow()
    ;(rows[3] as Item).run()
    await Promise.resolve(); await Promise.resolve()
    expect(addonFaults('anki').map((x) => [x.message, x.hookId])).toEqual([
      ['boom', addonHooks.byAddon('anki')[0].id], ['later', addonHooks.byAddon('anki')[1].id],
    ])
  })

  it('同一个 id 再加一次 = 换掉旧的;撤销函数只撤这一条;没有挂在这个插件上的菜单原样打开', () => {
    const a = facade('anki')
    const m = a.menu({ has: 'Export deck' })
    const off = m.add({ id: 'x', label: 'Old', run() {} })
    m.add({ id: 'x', label: 'New', run() {} })
    m.add({ id: 'y', label: 'Y', run() {} })
    off()
    const f = fakeOpen()
    menuOpen('flashcards', [item('Export deck')], f.open)
    expect(labels(f.last())).toEqual(['Export deck', '—', 'New', 'Y'])
    expect(() => a.menu({ has: [] as never })).toThrow(/has/)
    expect(() => m.add({ id: '', label: 'Z', run() {} })).toThrow(/id/)
  })

  it('开关关着:host.addonMenuOpen 原样打开(同一个数组、同一个句柄),哪怕表里有挂在它上面的', () => {
    const a = facade('anki')
    a.menu({ has: 'Export deck' }).add({ id: 'x', label: 'X', run() {} })
    setAddonsEnabledForTest(false)
    const f = fakeOpen()
    const items = [item('Export deck')]
    const h = host.addonMenuOpen('flashcards', items, f.open)
    expect(f.last()).toBe(items)
    expect(typeof h.update).toBe('function')
    setAddonsEnabledForTest(true)
    host.addonMenuOpen('flashcards', items, f.open)
    expect(labels(f.last())).toEqual(['Export deck', '—', 'X'])
  })
})
