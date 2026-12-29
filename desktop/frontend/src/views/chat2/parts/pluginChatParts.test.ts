// @vitest-environment happy-dom
/** 插件的聊天零件(ctx.ui 那五个):和本机画出来是同一份结构和类名、只改动到的那一条重画、字当文本画、收得干净。 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import '../../../i18n.generated'
import { HostLocaleProvider, setLocaleGlobal } from '../../../i18n'
import type { PluginChatItem, PluginContext, PluginMessageList } from '../../../amadeus/plugins/types'
import { setTanguProbe } from '../../../amadeus/plugins/tanguSeam'

vi.mock('../../../amadeus/api', () => ({ amadeus: undefined }))
// happy-dom 没有 Web Animations:开合不放动画
vi.mock('@lcl/engine', async (orig) => ({ ...(await orig<object>()), openPanel: () => null }))
vi.mock('../../../services/backendService', async (orig) => ({ ...(await orig<object>()), listDmTopicTags: async () => [] }))
vi.mock('../../../services/engine/targets', async (orig) => ({ ...(await orig<object>()), targetForSession: () => ({ kind: 'local' }) }))

import { usePluginStore } from '../../../amadeus/plugins/pluginStore'
import { useApp } from '../../../stores/appStore'
import '../../../tangu/store/standalone'
import { DmContactBar } from '../DmParts'
import { dmBubbles } from '../dmBubbles'
import { EditorialMessage } from '../EditorialMessage'
import { ProfileCard } from '../ProfileCard'
import { ConversationRow } from './chatParts'
import { ProfileCardFrame } from './ProfileCardFrame'
import { pluginChatParts } from './pluginChatParts'
import { PluginViewHost } from '../../../pluginViews'

const ctxOf = (id: string) => {
  let ref: PluginContext | null = null
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id, name: id, version: '0', setup: (c) => { ref = c } }])
  return { ui: ref!.ui!, disable: () => usePluginStore.getState().disable(id) }
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const div = (text = '') => { const el = document.createElement('div'); el.textContent = text; return el }
const T0 = new Date(2026, 0, 5, 10, 0).getTime()
const msg = (id: string, over: Record<string, unknown> = {}) => ({ id, side: 'left', at: T0, author: { id: 'a', name: 'Ada' }, text: id, ...over }) as PluginChatItem

let nth = 0 // 停用是记住的:每条用自己的插件 id
let host: HTMLElement
let ui: NonNullable<PluginContext['ui']>
let disable: () => void
let root: Root | null = null
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('en')
  setTanguProbe({ chatParts: async () => pluginChatParts, splitChatText: dmBubbles } as never)
  ;({ ui, disable } = ctxOf(`chat-parts-${++nth}`))
  host = document.body.appendChild(div())
})
afterEach(async () => {
  await act(async () => { root?.unmount(); disable() })
  root = null
  setTanguProbe(null)
  document.body.replaceChildren()
  setLocaleGlobal('zh')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const native = async (node: React.ReactElement): Promise<HTMLElement> => {
  const el = document.body.appendChild(div())
  root = createRoot(el)
  await act(async () => { root!.render(createElement(HostLocaleProvider, null, node)) })
  return el
}
/** 从 `from` 到 `el` 一路的标签和类名;插件自己多包的那层(cp-*)不算。 */
const path = (from: Element, el: Element | null): string[] => {
  const out: string[] = []
  for (let n = el; n && n !== from.parentElement; n = n.parentElement) {
    const cls = [...n.classList].filter((c) => !c.startsWith('cp-') && c !== 't2-userwrap--inline')
    if (cls.length) out.unshift(`${n.tagName.toLowerCase()}.${cls.join('.')}`)
  }
  return out
}
const list = async (o: Partial<PluginMessageList> & { items: PluginChatItem[] }) => {
  const h = ui.mountMessageList!(host, o)
  await settle()
  return h
}

describe('和本机同一份', () => {
  it('message rows: same tags and class names from the row down to the avatar, the name and the bubble', async () => {
    useApp.setState({ agentDefs: [], agentAvatars: {} } as never)
    const nat = await native(createElement('div', null,
      createElement(EditorialMessage, { msg: { id: 'n1', role: 'assistant', content: 'hi', status: 'done', timestamp: T0, agentName: 'Ada' }, dm: true, onProfile: () => {} } as never),
      createElement(EditorialMessage, { msg: { id: 'n2', role: 'user', content: 'yo', status: 'done', timestamp: T0 }, userName: 'Me', dm: true, onProfile: () => {} } as never)))
    const h = await list({ items: [msg('p1'), msg('p2', { side: 'right', author: { id: 'me', name: 'Me' } })], onProfile() {} })
    for (const [row, id, parts] of [['.t2-asst', 'p1', ['.t2-avatar', '.t2-name', '.t2-content']], ['.t2-userwrap', 'p2', ['.t2-avatar', '.t2-username', '.t2-user']]] as const) {
      const a = nat.querySelector(row)!, b = h.element(id)!
      for (const p of parts) expect(path(b, b.querySelector(p)), p).toEqual(path(a, a.querySelector(p)))
    }
    expect(nat.querySelector('.t2-asst')!.hasAttribute('data-dm')).toBe(true)
    expect(h.element('p1')!.hasAttribute('data-dm')).toBe(true)
  })

  it('contact bar and profile card: same structure', async () => {
    useApp.setState({ agentDefs: [], agentAvatars: {}, sessions: [] } as never)
    const bar = (await native(createElement(DmContactBar, { sessionId: null, slug: 'ada', running: false, onProfile() {} }))).querySelector('.t2-dm-bar')!
    ui.mountContactBar!(host, { name: 'Ada', status: { label: 'Idle' }, onProfile() {} })
    await settle()
    const mine = host.querySelector('.t2-dm-bar')!
    for (const p of ['.t2-dm-bar-avatar .agent-avatar-glyph', '.t2-dm-bar-name', '.t2-dm-bar-status']) expect(path(mine, mine.querySelector(p)), p).toEqual(path(bar, bar.querySelector(p)))
    expect(mine.querySelector('.t2-dm-bar-name')!.getAttribute('role')).toBe(bar.querySelector('.t2-dm-bar-name')!.getAttribute('role'))

    await act(async () => { root!.unmount() })
    await native(createElement(ProfileCard, { open: { subject: { kind: 'agent', slug: 'ghost' } as never, anchor: host, from: 'avatar' }, onClose() {} }))
    const card = document.querySelector('.pc-card')!
    const shape = ['.pc-portrait .agent-avatar-glyph', '.pc-name-tx', '.pc-handle', '.pc-note'].map((p) => path(card, card.querySelector(p)))
    await act(async () => { root!.unmount() }); root = null
    ui.openProfileCard!(host, { name: 'ghost', subtitle: '@ghost', note: 'gone' })
    await settle()
    const own = document.querySelector('.pc-card')!
    expect(['.pc-portrait .agent-avatar-glyph', '.pc-name-tx', '.pc-handle', '.pc-note'].map((p) => path(own, own.querySelector(p)))).toEqual(shape)
  })

  it('conversation row is the sidebar row', async () => {
    const nat = (await native(createElement(ConversationRow, { active: true, lead: null, name: 'Ada', preview: 'hey', at: T0, onOpen() {} }))).querySelector('.t2o-row')!
    const h = ui.mountConversationList!(host, { items: [{ id: 'c', name: 'Ada', preview: 'hey', at: T0 }], selected: 'c', onOpen() {} })
    await settle()
    for (const p of ['.t2o-name', '.t2o-preview', '.t2o-time']) expect(path(h.element('c')!, h.element('c')!.querySelector(p))).toEqual(path(nat, nat.querySelector(p)))
  })

  it('native views keep taking these structures from the shared file', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8')
    expect(src('../../OrbitsView.tsx')).toMatch(/<ConversationRow/)
    expect(src('../../OrbitsView.tsx')).not.toMatch(/className=[^\n]*t2o-(row|text|meta)\b/)
    expect(src('../DmParts.tsx')).toMatch(/<ContactBarFrame/)
    expect(src('../DmParts.tsx')).not.toMatch(/className="t2-dm-(bar|time|empty-hero|bar-name)"/)
    expect(src('../EditorialMessage.tsx')).toMatch(/<MessageRow side="left"/)
    expect(src('../ProfileCard.tsx')).not.toMatch(/className="pc-(hero|rows|acts)"/)
  })
})

describe('消息列', () => {
  it('patchItem on 300 messages touches one row; a rebuilt equal array touches none', async () => {
    const items = Array.from({ length: 300 }, (_, i) => msg(`m${i}`, { actions: [{ id: 'reply', icon: 'reply', label: { zh: '回复', en: 'Reply' } }] }))
    const h = await list({ items })
    const seen: Element[] = []
    const mo = new MutationObserver((rs) => rs.forEach((r) => seen.push(r.target.nodeType === 1 ? r.target as Element : r.target.parentElement!)))
    mo.observe(h.scroller, { subtree: true, childList: true, characterData: true, attributes: true })
    act(() => h.patchItem('m150', { foot: 'Read' }))
    expect(h.element('m150')!.querySelector('.cp-foot')!.textContent).toBe('Read')
    await settle()
    expect(seen.length).toBeGreaterThan(0)
    expect(new Set(seen.map((n) => n.closest('[data-chat-item]')?.getAttribute('data-chat-item')))).toEqual(new Set(['m150']))
    seen.length = 0
    act(() => h.update({ items: items.map((x, i) => (i === 150 ? { ...structuredClone(x), foot: 'Read' } as PluginChatItem : structuredClone(x))) }))
    await settle()
    expect(seen).toEqual([])
    mo.disconnect()
  })

  it('time lines and grouping: 5 minutes, another author, a note in between', async () => {
    const h = await list({ names: true, items: [
      msg('1'), msg('2', { at: T0 + 60_000 }), msg('3', { at: T0 + 10 * 60_000 }), msg('4', { at: T0 + 11 * 60_000, author: { id: 'b', name: 'Bo', tag: 'Lead' } }),
      { id: 'n', kind: 'note', text: 'Bo joined' }, msg('5', { at: T0 + 12 * 60_000, author: { id: 'b', name: 'Bo' } }),
    ] })
    expect(h.scroller.querySelectorAll('[data-dm-time]')).toHaveLength(2)
    expect(['1', '2', '3', '4', '5'].map((id) => h.element(id)!.hasAttribute('data-dm-cont'))).toEqual([false, true, false, false, false])
    expect(['1', '2', '4'].map((id) => h.element(id)!.hasAttribute('data-names'))).toEqual([true, false, true])
    expect(h.element('4')!.querySelector('.cp-tag')!.textContent).toBe('Lead')
  })

  it('the same person writing on is marked on both sides; a time line, another person or the other side ends it', async () => {
    const mine = { side: 'right', author: { id: 'a', name: 'Ada' } }
    const h = await list({ items: [
      msg('1', mine), msg('2', { ...mine, at: T0 + 1000 }), msg('3', { at: T0 + 2000 }), msg('4', { at: T0 + 3000 }),
      msg('5', { at: T0 + 10 * 60_000 }), msg('6', { at: T0 + 10 * 60_000 + 1, author: { id: 'b', name: 'Bo' } }),
    ] })
    expect(['1', '2', '3', '4', '5', '6'].map((id) => h.element(id)!.hasAttribute('data-cp-joined'))).toEqual([false, true, false, true, false, false])
    expect(h.element('2')!.hasAttribute('data-dm-cont')).toBe(false)
  })

  it('one message in several bubbles: split like the host’s own chats, everything else once', async () => {
    const said = 'Done, nine items.\n\nTwo have no date.', onContextMenu = vi.fn(), quote = div('quote'), extra = div('extra')
    expect(ui.splitChatText!(said)).toEqual(['Done, nine items.', 'Two have no date.'])
    expect(ui.splitChatText!('a\n\n```js\nx\n```')).toHaveLength(1)
    expect(() => ui.splitChatText!(3 as never)).toThrow(TypeError)
    const h = await list({ onAction: () => {}, onContextMenu, items: [msg('1', { text: said, content: extra, before: quote, foot: 'Read', actions: [{ id: 'copy', icon: 'copy', label: 'Copy' }] })] })
    const row = h.element('1')!, bubbles = () => [...row.querySelectorAll('.t2-content')]
    expect(bubbles()).toHaveLength(1)
    const kept = extra.parentNode
    act(() => h.patchItem('1', { bubbles: [{ text: 'Done, nine items.', content: extra }, { text: 'Two have no date.' }, { text: '' }] }))
    expect(h.element('1')).toBe(row)
    expect(bubbles().map((b) => b.querySelector('.cp-text')!.textContent)).toEqual(['Done, nine items.', 'Two have no date.'])
    expect(extra.parentNode).toBe(kept)
    expect(bubbles()[0].contains(quote)).toBe(true)
    expect([row.querySelectorAll('.cp-foot').length, row.querySelectorAll('.cp-actions').length, row.querySelectorAll('.t2-avatar').length]).toEqual([1, 1, 1])
    act(() => { bubbles()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(onContextMenu.mock.calls[0][0].id).toBe('1')
    act(() => h.patchItem('1', { bubbles: undefined }))
    expect(bubbles().map((b) => b.querySelector('.cp-text')!.textContent)).toEqual([said])
    expect(() => h.patchItem('1', { bubbles: [{ content: quote }] })).toThrow(/already used/)
    expect(() => h.patchItem('1', { bubbles: ['x'] as never })).toThrow(/bubbles\[0\] must be an object/)
  })

  it('text is text; locale switches redraw in place; callbacks get the plugin’s own object', async () => {
    const onAction = vi.fn(), onProfile = vi.fn(), onContextMenu = vi.fn(), onReady = vi.fn()
    const m = msg('x', { text: '<img src=x onerror=1>\nline', actions: [{ id: 'r', icon: 'reply', label: { zh: '回复', en: 'Reply' } }] })
    const h = await list({ items: [m], onAction, onProfile, onContextMenu, onReady })
    expect(onReady).toHaveBeenCalledTimes(1)
    const row = h.element('x')!
    expect(row.querySelector('img')).toBeNull()
    expect(row.querySelector('.cp-text')!.textContent).toBe('<img src=x onerror=1>\nline')
    const btn = row.querySelector<HTMLButtonElement>('[data-act=r]')!
    expect(btn.title).toBe('Reply')
    await act(async () => { setLocaleGlobal('zh') })
    expect(h.element('x')).toBe(row)
    expect(btn.title).toBe('回复')
    act(() => btn.click())
    expect(onAction).toHaveBeenCalledWith(m, 'r', btn)
    const avatar = row.querySelector<HTMLElement>('.t2-avatar')!
    act(() => avatar.click())
    expect(onProfile).toHaveBeenCalledWith(m, avatar, 'avatar')
    act(() => { row.querySelector('.t2-content')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 3, clientY: 4 })) })
    expect(onContextMenu).toHaveBeenCalledWith(m, { x: 3, y: 4 })
    expect(onContextMenu.mock.calls[0][0]).toBe(m)
  })

  it('plugin elements: moved in as they are, kept across updates, handed back on change and dispose', async () => {
    const a = div('A'), b = div('B'), below = div('file')
    const h = await list({ items: [msg('x', { content: a, below })] })
    expect(h.element('x')!.querySelector('.t2-content')!.contains(a)).toBe(true)
    act(() => h.patchItem('x', { foot: 'Edited' }))
    expect(h.element('x')!.contains(a)).toBe(true)
    act(() => h.patchItem('x', { content: b }))
    expect(a.parentNode).toBeNull()
    expect(h.element('x')!.contains(b)).toBe(true)
    h.dispose()
    await settle()
    expect(host.childNodes).toHaveLength(0)
    expect(b.parentNode).toBeNull()
    expect(below.parentNode).toBeNull()
    expect(() => { h.dispose(); h.update({ items: [] }); h.patchItem('x', { foot: '' }) }).not.toThrow()
  })

  it('the scroller is there at once; changes made before the first draw are kept; a second mount takes over', async () => {
    const h = ui.mountMessageList!(host, { items: [msg('x')] })
    expect(host.contains(h.scroller)).toBe(true)
    h.patchItem('x', { text: 'later' })
    expect(h.element('x')).toBeNull()
    await settle()
    expect(h.element('x')!.querySelector('.cp-text')!.textContent).toBe('later')
    const again = ui.mountMessageList!(host, { items: [msg('y')] })
    await settle()
    expect(host.contains(h.scroller)).toBe(false)
    h.dispose()
    expect(host.contains(again.element('y'))).toBe(true)
  })

  it('duplicate ids keep the first; disabling the plugin removes everything', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await list({ items: [msg('x', { text: 'one' }), msg('x', { text: 'two' })] })
    expect(h.scroller.querySelectorAll('[data-chat-item]')).toHaveLength(1)
    expect(warn).toHaveBeenCalled()
    ui.openProfileCard!(host, { name: 'Ada' })
    await settle()
    expect(document.querySelector('.pc-card')).not.toBeNull()
    await act(async () => { disable() })
    await settle()
    expect(host.childNodes).toHaveLength(0)
    expect(document.querySelector('.pc-card')).toBeNull()
  })
})

describe('资料卡', () => {
  const anchor = () => { const a = document.createElement('button'); host.append(a); return a }

  it('one at a time, same anchor closes, aria-expanded follows, onClose runs once', async () => {
    const a = anchor(), b = anchor(), closedA = vi.fn(), closedB = vi.fn()
    ui.openProfileCard!(a, { name: 'Ada', onClose: closedA })
    await settle()
    expect(a.getAttribute('aria-expanded')).toBe('true')
    const h = ui.openProfileCard!(b, { name: 'Bo', onClose: closedB })
    await settle()
    expect(closedA).toHaveBeenCalledTimes(1)
    expect(a.getAttribute('aria-expanded')).toBe('false')
    expect([...document.querySelectorAll('.pc-name-tx')].map((x) => x.textContent)).toEqual(['Bo'])
    act(() => h.update({ name: 'Bob', status: { label: 'Busy', tone: 'active' } }))
    expect(document.querySelector('.pc-name-tx')!.textContent).toBe('Bob')
    expect(document.querySelector('.pc-state.working')!.textContent).toBe('Busy')
    ui.openProfileCard!(b, { name: 'Bo' })
    await settle(); await settle()
    expect(document.querySelector('.pc-card')).toBeNull()
    expect(closedB).toHaveBeenCalledTimes(1)
    h.dispose()
    expect(closedB).toHaveBeenCalledTimes(1)
  })

  it('actions: at most four, false keeps the card, anything else closes it', async () => {
    const act1 = (id: string, r: unknown) => ({ id, icon: 'user', label: id, run: () => r as boolean })
    ui.openProfileCard!(anchor(), { name: 'Ada', actions: [act1('keep', false), act1('go', undefined), act1('c', 1), act1('d', 1), act1('e', 1)] })
    await settle()
    expect(document.querySelectorAll('.pc-acts button')).toHaveLength(4)
    act(() => document.querySelector<HTMLElement>('[data-act=keep]')!.click())
    expect(document.querySelector('.pc-card')).not.toBeNull()
    await act(async () => { document.querySelector<HTMLElement>('[data-act=go]')!.click() })
    await settle()
    expect(document.querySelector('.pc-card')).toBeNull()
  })
})

describe('会话行、联系人条、空状态头', () => {
  it('conversation rows: open, peek, menu, unread, muted, selected', async () => {
    const onOpen = vi.fn(), onPeek = vi.fn(), onContextMenu = vi.fn()
    const h = ui.mountConversationList!(host, { selected: 'a', onOpen, onPeek, onContextMenu, items: [{ id: 'a', name: 'Ada', unread: 3 }, { id: 'b', name: 'Team', icon: 'hash', badge: 'bot', unread: 120, muted: true, working: true }] })
    await settle()
    const a = h.element('a')!, b = h.element('b')!
    expect(a.getAttribute('aria-current')).toBe('true')
    expect(a.hasAttribute('data-unread')).toBe(true)
    expect(b.hasAttribute('data-unread')).toBe(false)
    expect(b.querySelector('.t2s-st-count.is-muted')!.textContent).toBe('99+')
    expect(b.querySelector('.t2s-dot.running')).not.toBeNull()
    expect(b.querySelector('.cp-corner svg')).not.toBeNull()
    act(() => b.click())
    expect(onOpen).toHaveBeenCalledWith('b')
    act(() => { b.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    expect(onPeek).toHaveBeenCalledWith('b')
    act(() => b.querySelector<HTMLElement>('.t2o-tail')!.click())
    expect(onContextMenu.mock.calls[0][0]).toBe('b')
    expect(onContextMenu.mock.calls[0][2]).toBe(b)
    expect(onOpen).toHaveBeenCalledTimes(1)
    act(() => { h.update({ selected: 'b' }); h.patchItem('a', { unread: 0 }) })
    expect(b.classList.contains('active')).toBe(true)
    expect(a.querySelector('.t2s-st-count')).toBeNull()
  })

  it('bar without onProfile has nothing to press; back and action run; hero shows its line', async () => {
    const back = vi.fn(), run = vi.fn()
    const h = ui.mountContactBar!(host, { name: 'Team', icon: 'hash', back: { label: 'Back', run: back }, action: { label: 'Members', icon: 'users', run, pressed: false } })
    await settle()
    expect(host.querySelector('[role=button]')).toBeNull()
    const [b, m] = host.querySelectorAll('button')
    act(() => { b.click(); m.click() })
    expect(back).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(m)
    act(() => h.update({ status: { label: 'Offline', tone: 'warning' } }))
    expect(host.querySelector('.t2-dm-bar-status')!.getAttribute('data-dm-status')).toBe('waiting')
    const el = document.body.appendChild(div())
    ui.mountContactHero!(el, { name: 'Ada', about: 'Runs the build' })
    await settle()
    expect(el.querySelector('.t2-dm-empty-about')!.textContent).toBe('Runs the build')
  })
})

describe('形状', () => {
  it('a wrong shape throws at the call, and a wrong patch leaves what is drawn alone', async () => {
    const bad: Array<() => unknown> = [
      () => ui.openProfileCard!(null as never, { name: 'a' }),
      () => ui.openProfileCard!(host, {} as never),
      () => ui.openProfileCard!(host, { name: 'a', actions: [{ id: 'x', icon: 'user', label: 'x' }] as never }),
      () => ui.mountContactBar!(host, { name: 'a', action: { label: 'x' } as never }),
      () => ui.mountMessageList!(host, { items: {} as never }),
      () => ui.mountMessageList!(host, { items: [{ id: 'x', side: 'left', at: 1 }] as never }),
      () => ui.mountMessageList!(host, { items: [msg('x', { content: '<b>x</b>' })] }),
      () => ui.mountMessageList!(host, { items: [msg('x', { at: Number.NaN })] }),
      () => ui.mountConversationList!(host, { items: [] } as never),
      () => ui.mountContactHero!(host, { name: 'a', about: 3 as never }),
    ]
    for (const [i, f] of bad.entries()) expect(f, String(i)).toThrow(TypeError)
    expect(host.childNodes).toHaveLength(0)
    const h = await list({ items: [msg('x')] })
    expect(() => h.patchItem('x', { side: 'middle' } as never)).toThrow(TypeError)
    expect(h.element('x')).not.toBeNull()
  })

  it('no chat interface, no methods', () => {
    setTanguProbe(null)
    const { ui: bare } = ctxOf('bare')
    for (const k of ['openProfileCard', 'mountContactBar', 'mountMessageList', 'mountConversationList', 'mountContactHero'] as const) expect(bare[k]).toBeUndefined()
  })
})

describe('一次更新都不丢', () => {
  it('the handle works inside onReady: element is there, a patch is drawn', async () => {
    let seen: HTMLElement | null = null
    const h = ui.mountMessageList!(host, { items: [msg('x')], onReady: () => { seen = h.element('x'); h.patchItem('x', { text: 'new' }) } })
    await settle()
    expect(seen).not.toBeNull()
    expect(h.element('x')!.querySelector('.cp-text')!.textContent).toBe('new')
  })

  it('a text function that updates the list while it is being drawn: the last update is drawn', async () => {
    let once = true
    const h = await list({ items: [msg('x'), msg('y')] })
    await act(async () => { h.patchItem('x', { text: () => { if (once) { once = false; h.patchItem('y', { text: 'late' }) } return 'x2' } }) })
    await settle()
    expect(h.element('x')!.querySelector('.cp-text')!.textContent).toBe('x2')
    expect(h.element('y')!.querySelector('.cp-text')!.textContent).toBe('late')
  })

  it('function texts are read again on every update', async () => {
    let n = 1
    const foot = () => `Read by ${n}`
    const h = await list({ items: [msg('x', { foot })] })
    n = 2
    act(() => h.update({}))
    expect(h.element('x')!.querySelector('.cp-foot')!.textContent).toBe('Read by 2')
  })

  it('extra fields of the plugin, cyclic or not, are left alone', async () => {
    const m = msg('x') as PluginChatItem & { thread?: unknown }
    m.thread = { messages: [m] }
    const h = await list({ items: [m] })
    act(() => h.patchItem('x', { text: 'ok' }))
    expect(h.element('x')!.querySelector('.cp-text')!.textContent).toBe('ok')
  })
})

describe('收掉', () => {
  it('closing the view takes its parts along, loaded or still loading, without a cleanup from the plugin', async () => {
    for (const early of [true, false]) {
      let h!: ReturnType<NonNullable<typeof ui.mountMessageList>>
      const onReady = vi.fn(), own = div('mine')
      const mount = (el: HTMLElement) => { h = ui.mountMessageList!(el, { items: [msg('x', { below: own })], onReady }) }
      const box = document.body.appendChild(div())
      const r = createRoot(box)
      const def = { id: 'v', title: 'V', mount }
      const leaf = { id: 'l', type: 'plugin:p:v', params: {}, setParams() {}, close() {} }
      act(() => r.render(createElement(PluginViewHost as never, { def, pluginId: 'p', leaf, params: {} } as never)))
      if (!early) { await settle(); expect(h.element('x')).not.toBeNull() }
      act(() => r.unmount())
      await settle()
      expect(onReady).toHaveBeenCalledTimes(early ? 0 : 1)
      expect(h.element('x')).toBeNull()
      expect(own.parentNode).toBeNull()
    }
  })

  it('after dispose nothing reacts: elements are back at once, old buttons are dead, patches are not even read', async () => {
    const onAction = vi.fn(), below = div('file'), text = vi.fn(() => 'x')
    const h = await list({ items: [msg('x', { text, below, actions: [{ id: 'r', icon: 'reply', label: 'Reply' }] })], onAction })
    const btn = h.element('x')!.querySelector<HTMLElement>('[data-act=r]')!
    text.mockClear()
    h.dispose()
    expect(below.parentNode).toBeNull()
    btn.click()
    expect(onAction).not.toHaveBeenCalled()
    const get = vi.fn(() => 'later')
    h.patchItem('x', Object.defineProperty({}, 'text', { enumerable: true, get }))
    expect(get).not.toHaveBeenCalled()
    await settle()
    expect(text).not.toHaveBeenCalled()
  })

  it('a later mount on the same element ends the first one: elements back, its handle inert', async () => {
    const below = div('file')
    const old = await list({ items: [msg('x', { below })] })
    ui.mountContactBar!(host, { name: 'Ada' })
    await settle()
    expect(below.parentNode).toBeNull()
    expect(host.contains(old.scroller)).toBe(false)
    expect(old.element('x')).toBeNull()
    expect(() => old.update({ items: 3 as never })).not.toThrow()
  })

  it('dispose from onReady leaves nothing behind', async () => {
    const h = ui.mountMessageList!(host, { items: [msg('x')], onReady: () => h.dispose() })
    await settle()
    expect(h.element('x')).toBeNull()
    expect(host.childNodes).toHaveLength(0)
  })

  it('when the parts fail to load, the empty frame does not stay', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setTanguProbe({ chatParts: async () => { throw new Error('offline') } } as never)
    const { ui: broken } = ctxOf('chat-parts-broken')
    broken.mountMessageList!(host, { items: [msg('x')] })
    await settle()
    expect(host.childNodes).toHaveLength(0)
  })
})

describe('插件自己的元素', () => {
  it('typing in an attachment survives actions, text and the side changing around it', async () => {
    const f = { el: div(), input: document.createElement('input') }
    f.el.append(f.input)
    const h = await list({ items: [msg('x', { text: undefined, below: f.el })], onAction() {} })
    f.input.focus()
    const slot = f.el.parentElement
    for (const patch of [{ actions: [{ id: 'r', icon: 'reply', label: 'Reply' }] }, { text: 'hello' }, { side: 'right' }, { side: 'left' }, { text: undefined, actions: [] }] as const) {
      act(() => h.patchItem('x', patch as never))
      expect(document.activeElement, JSON.stringify(patch)).toBe(f.input)
      expect(f.el.parentElement).toBe(slot)
    }
  })

  it('one element in two places is refused, and what is drawn stays', async () => {
    const el = div('file')
    expect(() => ui.mountMessageList!(host, { items: [msg('x', { below: el }), msg('y', { below: el })] })).toThrow(TypeError)
    const h = await list({ items: [msg('x', { below: el }), msg('y')] })
    expect(() => h.patchItem('y', { content: el })).toThrow(TypeError)
    expect(h.element('x')!.contains(el)).toBe(true)
  })

  it('actions come after the attachment, and only when someone listens', async () => {
    const actions = [{ id: 'r', icon: 'reply', label: 'Reply' }]
    const h = await list({ items: [msg('x', { below: div('file'), foot: 'Read', actions })] })
    expect(h.element('x')!.querySelector('.cp-actions')).toBeNull()
    act(() => h.update({ onAction() {} }))
    expect([...h.element('x')!.querySelector('.cp-bubble')!.children].map((n) => ['t2-content', 'cp-below', 'cp-foot', 'cp-actions'].find((c) => n.classList.contains(c)))).toEqual(['t2-content', 'cp-below', 'cp-foot', 'cp-actions'])
  })
})

describe('头像地址', () => {
  it('blob:, bitmap data: and https: are drawn; anything else counts as no picture, everywhere', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const good = ['https://example.com/a.png', 'blob:https://example.com/1', 'data:image/png;base64,AA==']
    const bad = ['http://127.0.0.1:9000/a.png', '/etc/a.png', 'file:///a.png', 'data:image/svg+xml,<svg/>', 'data:text/html,x', 'javascript:0', '//example.com/a.png']
    const h = await list({ items: [...good, ...bad].map((avatar, i) => msg(`m${i}`, { author: { id: `p${i}`, name: 'Ada', avatar } })) })
    expect([...h.scroller.querySelectorAll('img')].map((x) => x.getAttribute('src'))).toEqual(good)
    expect(h.element('m3')!.querySelector('.t2-avatar')!.textContent).toBe('A')
    expect(warn).toHaveBeenCalled()
    const at = () => document.body.appendChild(div())
    const face = { name: 'Ada', avatar: bad[0] }
    ui.mountContactBar!(at(), face)
    ui.mountContactHero!(at(), face)
    ui.mountConversationList!(at(), { items: [{ id: 'c', ...face }], onOpen() {} })
    ui.openProfileCard!(host, face)
    await settle()
    expect(document.querySelector('.pc-card')).not.toBeNull()
    expect([...document.querySelectorAll('img')].filter((x) => !h.scroller.contains(x))).toEqual([])
  })
})

describe('资料卡的收尾', () => {
  const anchor = () => { const a = document.createElement('button'); host.append(a); return a }
  const card = () => document.querySelector('.pc-card')

  it('the anchor leaves the page: the card closes, on the desktop and as a phone sheet', async () => {
    for (const phone of [false, true]) {
      if (phone) vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
      if (phone) vi.stubGlobal('innerWidth', 400)
      const wrap = host.appendChild(div()), a = wrap.appendChild(document.createElement('button')), onClose = vi.fn()
      ui.openProfileCard!(a, { name: 'Ada', onClose })
      await settle()
      expect(card()!.classList.contains('pc-card--sheet')).toBe(phone)
      await act(async () => { wrap.remove() })
      await settle()
      expect(card()).toBeNull()
      expect(onClose).toHaveBeenCalledTimes(1)
    }
  })

  it('an anchor already gone when the parts arrive opens nothing', async () => {
    const a = anchor(), onClose = vi.fn()
    ui.openProfileCard!(a, { name: 'Ada', onClose })
    a.remove()
    await settle()
    expect(card()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('onClose runs when the card is off the page; a second call on the same anchor reports after the first', async () => {
    const a = anchor(), log: string[] = []
    const note = (who: string) => () => { log.push(`${who}:${card() ? 'still there' : 'gone'}`) }
    ui.openProfileCard!(a, { name: 'Ada', onClose: note('first') })
    await settle()
    ui.openProfileCard!(a, { name: 'Ada', onClose: note('second') })
    await settle(); await settle()
    expect(log).toEqual(['first:gone', 'second:gone'])
    expect(a.getAttribute('aria-expanded')).toBe('false')
  })

  it('one card at a time counts the host’s own card too', async () => {
    const a = anchor(), closed = vi.fn()
    await native(createElement(ProfileCardFrame, { anchor: a, from: 'avatar', side: 'right', label: 'Ada', onClose: closed, children: () => null }))
    expect(closed).not.toHaveBeenCalled()
    ui.openProfileCard!(anchor(), { name: 'Bo' })
    await settle()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('a badge coming and going keeps the element the card hangs on', async () => {
    const h = ui.mountContactBar!(host, { name: 'Ada', onProfile() {} })
    await settle()
    const face = host.querySelector('[data-profile-hit=avatar]')
    act(() => h.update({ badge: 'bot' }))
    expect(host.querySelector('.cp-corner')).not.toBeNull()
    expect(host.querySelector('[data-profile-hit=avatar]')).toBe(face)
  })

  it('Escape while an input method is composing is not for the card', async () => {
    ui.openProfileCard!(anchor(), { name: 'Ada' })
    await settle()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true })) })
    await settle()
    expect(card()).not.toBeNull()
  })
})
