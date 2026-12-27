// @vitest-environment happy-dom
//
// `[[` 补全面板的应用 / 窗口候选与分类条(候选与分类的纯逻辑在 wikiAppRefs.test.ts,这里钉面板本身):
//  · 宿主没有 `window.tangu.appRefs` → 面板与从前一样:没有分类条,←/→ 一个都不拦。
//  · 有 → 多出「全部 / 窗口 / 应用 / 笔记」,←/→ 切类别,选中窗口 / 应用交出 `window://…|标题` / `app://…|名字`。
// 真应用里的观感(胶囊滑动、图标)只能在桌面端看。
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppRefList } from '../../../../../shared/appRefs'
import { WikiSuggest } from './WikiSuggest'
import * as recentPages from '../../lib/recents'
import * as unresolved from '../../lib/vaultUnresolvedLinks'
import * as aliases from '../../lib/vaultAliases'

const LIST: AppRefList = {
  windows: [
    { id: 'com.apple.Safari', app: 'Safari', title: '季度计划 — 飞书文档' },
    { id: 'com.microsoft.VSCode', app: 'Code', title: 'wikilink.ts — genesis' },
  ],
  apps: [
    { id: 'com.apple.Safari', name: 'Safari', running: true },
    { id: 'com.apple.Notes', name: 'Notes', running: false },
  ],
}

let host: HTMLDivElement
let root: Root
const onPick = vi.fn()
const onClose = vi.fn()

const stubHost = (list: AppRefList | null): void => {
  if (!list) { delete (window as unknown as { tangu?: unknown }).tangu; return }
  ;(window as unknown as { tangu: unknown }).tangu = {
    appRefs: { list: async () => list, status: async () => [], icons: async () => ({}), open: async () => ({ ok: true }), frontmost: async () => null },
  }
}
const show = async (query: string, extra: Record<string, unknown> = {}): Promise<void> => {
  await act(async () => {
    root.render(React.createElement(WikiSuggest, {
      query, triggerFrom: 1, captureCaret: () => () => true, left: 10, top: 10,
      getPageNames: () => ['Alpha.md', 'Safari 笔记.md'], onPick, onClose, editorFocused: () => true, ...extra,
    }))
  })
  await act(async () => { await Promise.resolve() }) // 等 list() 回来
}
const press = async (key: string, init: KeyboardEventInit = {}): Promise<boolean> => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  await act(async () => { window.dispatchEvent(e) })
  return e.defaultPrevented
}
const tabs = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.wiki-tabs [role="tab"]')]
const selectedTab = (): string | undefined => tabs().find((el) => el.getAttribute('aria-selected') === 'true')?.dataset.category
const rows = (): string[] => [...host.querySelectorAll<HTMLElement>('.wiki-item')].map((el) => (el.dataset.active !== undefined ? '*' : '') + el.querySelector('.wiki-item-name')!.textContent)
const labels = (): string[] => [...host.querySelectorAll<HTMLElement>('.slash-group-label')].map((el) => el.textContent ?? '')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onPick.mockClear()
  onClose.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  stubHost(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('refreshes ordered page and file snapshots, unresolved names and aliases while the picker stays open', async () => {
  const recents = vi.spyOn(recentPages, 'getRecentPages').mockReturnValue(['gone.md', 'b/Topic.md'])
  vi.spyOn(unresolved, 'useVaultUnresolvedLinks').mockReturnValue([
    { name: 'Topic', count: 2, from: ['Other.md'] },
    { name: 'Topical', count: 1, from: ['Other.md'] },
    { name: 'TopSecret', count: 1, from: ['a/Host.md'] },
  ])
  vi.spyOn(aliases, 'useVaultAliases').mockReturnValue({ aliases: { 'a/Topic.md': ['Alias'] }, pending: false, failed: false })
  let pages = ['a/Topic.md', 'b/Topic.md']
  let files = ['cover.png']
  const extra = { getPageNames: () => pages, getFiles: () => files, sourcePath: 'a/Host.md' }
  await show('', extra)
  expect(rows()).toEqual(['*Topic', 'Topic', 'cover.png'])
  await press('Enter')
  expect(onPick).toHaveBeenLastCalledWith('b/Topic|Topic')
  await show('Top', extra)
  expect(rows()).toEqual(['*Topic', 'Topic', 'Topical', '新建链接 “Top”'])
  await show('Alias', extra)
  await press('Enter')
  // On a cold start Enter is queued until the pinyin dictionary has loaded.
  await act(async () => { await import('pinyinlite/index_full.js') })
  expect(onPick).toHaveBeenCalledTimes(2)
  expect(onPick).toHaveBeenLastCalledWith('a/Topic|Alias')
  recents.mockReturnValue(['a/Topic.md'])
  pages = ['b/Topic.md', 'a/Topic.md', 'Topical.md']
  files = ['new.pdf']
  await show('', extra)
  expect(rows()).toEqual(['*Topic', 'Topic', 'Topical', 'new.pdf'])
  await press('Enter')
  expect(onPick).toHaveBeenLastCalledWith('a/Topic|Topic')
  await show('Topical', extra)
  expect(rows()).toEqual(['*Topical'])
})

describe('没有宿主接口:面板与从前一样', () => {
  it('没有分类条,外壳还是 role=menu;←/→ 不拦(光标照常在查询串里走)', async () => {
    stubHost(null)
    await show('')
    expect(host.querySelector('.wiki-suggest')?.getAttribute('role')).toBe('menu')
    expect(host.querySelector('.wiki-suggest-tabbed, .wiki-tabs, .wiki-suggest-list')).toBeNull()
    expect(rows()).toEqual(['*Alpha', 'Safari 笔记'])
    expect(labels()).toEqual([])
    expect(await press('ArrowRight')).toBe(false)
    expect(await press('ArrowLeft')).toBe(false)
    expect(await press('ArrowDown')).toBe(true)
    expect(rows()).toEqual(['Alpha', '*Safari 笔记'])
  })
  it('手写到一半的 `[[app://…` 不给「新建链接」行(面板不出现,回车照常)', async () => {
    stubHost(null)
    await show('app://com.apple')
    expect(host.querySelector('.wiki-suggest')).toBeNull()
    expect(await press('Enter')).toBe(false)
    await show('appx') // 普通名字照旧可以新建
    expect(rows()).toEqual(['*新建链接 “appx”'])
  })
})

describe('有宿主接口:多出窗口 / 应用两类 + 分类条', () => {
  it('「全部」= 从前那一列在前(回车选中的还是第一篇笔记),窗口、应用跟在后面,各带分组标签', async () => {
    stubHost(LIST)
    await show('')
    expect(tabs().map((el) => `${el.dataset.category}:${el.textContent}`)).toEqual(['all:全部', 'window:窗口', 'app:应用', 'note:笔记'])
    expect(selectedTab()).toBe('all')
    expect(host.querySelector('.wiki-tabs')?.classList.contains('cap-tabs')).toBe(true)
    expect(rows()).toEqual(['*Alpha', 'Safari 笔记', '季度计划 — 飞书文档', 'wikilink.ts — genesis', 'Safari', 'Notes'])
    expect(labels()).toEqual(['链接到页面', '窗口', '应用'])
    await press('Enter')
    expect(onPick).toHaveBeenCalledWith('Alpha')
  })

  // 分类像是接在查询词后面的几个字(同 ⌘P 快切):→ 往右到头停住,← 往回,回到「全部」再按 ← 就不接了(那是移光标改字)
  it('→ 往右一格到头停住,← 往回,在「全部」上按 ← 不拦;带修饰键的不拦;光标在词中间时两个键都不拦', async () => {
    stubHost(LIST)
    await show('')
    expect(await press('ArrowRight')).toBe(true)
    expect(selectedTab()).toBe('window')
    expect(rows()).toEqual(['*季度计划 — 飞书文档', 'wikilink.ts — genesis'])
    expect(labels()).toEqual([])
    expect(await press('ArrowRight', { metaKey: true })).toBe(false)
    expect(await press('ArrowLeft', { shiftKey: true })).toBe(false)
    expect(selectedTab()).toBe('window')
    await press('ArrowRight')
    expect(selectedTab()).toBe('app')
    expect(rows()).toEqual(['*Safari', 'Notes'])
    await press('ArrowRight')
    expect(selectedTab()).toBe('note')
    expect(rows()).toEqual(['*Alpha', 'Safari 笔记'])
    expect(await press('ArrowRight')).toBe(true) // 到头:键吃掉,不绕回「全部」
    expect(selectedTab()).toBe('note')
    for (const back of ['app', 'window', 'all']) { expect(await press('ArrowLeft')).toBe(true); expect(selectedTab()).toBe(back) }
    expect(await press('ArrowLeft')).toBe(false) // 已经在「全部」:放给编辑器移光标
    expect(selectedTab()).toBe('all')
    // 光标回到查询词中间(宿主说的):在「全部」上 → 也只移光标;已经在某一类里则照常在分类里走
    await show('', { caretMidWord: () => true })
    expect(await press('ArrowRight')).toBe(false)
    expect(selectedTab()).toBe('all')
  })

  it('选中窗口 / 应用 → 交出引用的内文(调用方补 `]]` 后就是契约里的 token)', async () => {
    stubHost(LIST)
    await show('')
    await press('ArrowRight')
    await press('ArrowDown')
    await press('Enter')
    expect(onPick).toHaveBeenLastCalledWith('window://com.microsoft.VSCode|wikilink.ts — genesis')
    await press('ArrowRight')
    await press('Tab')
    expect(onPick).toHaveBeenLastCalledWith('app://com.apple.Safari|Safari')
  })

  it('打字过滤:三类一起筛;点分类胶囊也能切', async () => {
    stubHost(LIST)
    await show('saf')
    expect(rows()).toEqual(['*Safari 笔记', '新建链接 “saf”', '季度计划 — 飞书文档', 'Safari'])
    await act(async () => { tabs()[2].click() })
    expect(selectedTab()).toBe('app')
    expect(rows()).toEqual(['*Safari'])
  })

  it('当前这一类没有匹配的:留着分类条和一句提示,回车 / ↑↓ 不拦,Esc 照关', async () => {
    stubHost(LIST)
    await show('alpha')
    await press('ArrowRight')
    expect(selectedTab()).toBe('window')
    expect(rows()).toEqual([])
    expect(host.querySelector('.slash-empty')?.textContent).toBe('这一类里没有匹配的')
    expect(await press('Enter')).toBe(false)
    expect(await press('ArrowDown')).toBe(false)
    expect(onPick).not.toHaveBeenCalled()
    expect(await press('Escape')).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('写笔记的别名 / 锚点(查询里有 | #):不出分类条;`@` 提及走自己那套分类,也不拿窗口标题去撞', async () => {
    stubHost(LIST)
    await show('Alpha|季度')
    expect(host.querySelector('.wiki-suggest')).toBeNull() // 从前就不出面板:回车照常
    expect(await press('Enter')).toBe(false)
    await show('Alpha#')
    expect(tabs()).toEqual([])
    await show('', { dates: true, allowCreate: false, onPickRaw: () => {} })
    expect(tabs().map((el) => el.dataset.category)).toEqual(['all', 'date', 'note'])
    expect(rows().some((r) => r.includes('飞书文档'))).toBe(false)
  })

  it('非笔记库宿主(候选池里没有笔记):不出「笔记」这一格', async () => {
    stubHost(LIST)
    await show('', { getPageNames: () => [] })
    expect(tabs().map((el) => el.dataset.category)).toEqual(['all', 'window', 'app'])
    expect(rows()).toEqual(['*季度计划 — 飞书文档', 'wikilink.ts — genesis', 'Safari', 'Notes'])
  })
})

describe('`@` 提及:全部 / Agent / 日期 / 笔记', () => {
  const agents = [{ slug: 'muse', name: 'Muse' }]
  const mention = (query: string, extra: Record<string, unknown> = {}) =>
    show(query, { dates: true, allowCreate: false, onPickRaw: () => {}, ...extra })

  it('「全部」照旧一列带分组标签;→ 切到某一类只剩那一类、不带标签;←/→ 规则同 [[', async () => {
    await mention('', { agents, onPickAgent: () => {} }) // 没装引擎探针 → 名册取 agents prop
    expect(tabs().map((el) => el.dataset.category)).toEqual(['all', 'agent', 'date', 'note'])
    expect(labels()).toEqual(['交办 Agent', '日期', '链接到页面'])
    expect(await press('ArrowRight')).toBe(true)
    expect(selectedTab()).toBe('agent')
    expect(rows()).toEqual(['*Muse'])
    expect(labels()).toEqual([])
    await press('ArrowRight')
    expect(selectedTab()).toBe('date')
    expect(rows().length).toBe(3)
    await press('ArrowRight')
    expect(selectedTab()).toBe('note')
    expect(rows()).toEqual(['*Alpha', 'Safari 笔记'])
    await press('Enter')
    expect(onPick).toHaveBeenCalledWith('Alpha')
  })

  it('点胶囊也能切;没有 Agent 就不出那一格;只剩日期一类时不出分类条', async () => {
    await mention('')
    expect(tabs().map((el) => el.dataset.category)).toEqual(['all', 'date', 'note'])
    await act(async () => { tabs()[2].click() })
    expect(selectedTab()).toBe('note')
    await mention('', { getPageNames: () => [] })
    expect(tabs()).toEqual([])
    expect(labels()).toEqual(['日期'])
  })

  it('这一类没有匹配的:留着分类条,回车不拦;哪一类都没有 → 面板整个不出现', async () => {
    await mention('Alp')
    await press('ArrowRight')
    expect(selectedTab()).toBe('date')
    expect(host.querySelector('.slash-empty')).not.toBeNull()
    expect(await press('Enter')).toBe(false)
    await mention('zzzzqq')
    expect(host.querySelector('.wiki-suggest')).toBeNull()
  })
})
