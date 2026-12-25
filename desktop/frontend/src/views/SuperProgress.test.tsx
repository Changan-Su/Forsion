// @vitest-environment happy-dom
// 主页 Super 进度的「管理 Super Agent」= 头像以外的 Agent 名字入口:先就地弹聊天头像那张资料卡(经 agentProfileNav.showAgentCard
// → Tangu 的 AgentCardHost),再点同一个按钮收卡;⌘ 点、名册里没有、焦点在别的 Unit 照旧整页。卡本体换成桩,只看接线。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SuperProgress from './SuperProgress'
import { AgentCardHost } from './chat2/AgentCardHost'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const s = vi.hoisted(() => ({
  defs: [{ slug: 'xyra', name: 'Xyra' }] as Array<{ slug: string; name: string }>,
  focus: 'home',
  openView: vi.fn(),
  space: vi.fn(),
  cards: [] as Array<{ subject: unknown; anchor: HTMLElement; from: string }>,
  observers: [] as Array<{ cb: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void; targets: Element[]; live: boolean }>,
}))
// 卡盯锚点可见性(IntersectionObserver):桩成手动触发,测试里模拟「入口被藏起 / 摘掉」
class FakeIO {
  rec: (typeof s.observers)[number]
  constructor(cb: (typeof s.observers)[number]['cb']) { this.rec = { cb, targets: [], live: true }; s.observers.push(this.rec) }
  observe(el: Element) { this.rec.targets.push(el) }
  disconnect() { this.rec.live = false }
}
vi.stubGlobal('IntersectionObserver', FakeIO)
vi.mock('@lcl/engine', () => ({ setActiveSpace: s.space, mainOpensBeside: () => false, useWorkspace: { getState: () => ({ openView: s.openView, mainTabs: [] }) } }))
vi.mock('../workspaceOpenHost', () => ({ hostWorkspaceOpen: vi.fn(async () => ({ ok: true })) }))
vi.mock('../sessionNav', () => ({ openNewChatTab: vi.fn() }))
vi.mock('../services/delegatedAdmin', () => ({ isDelegatedAdmin: () => false }))
vi.mock('../services/engine/targets', () => ({
  homeTarget: () => ({ via: 'local' }),
  useEngineFocus: { getState: () => ({ ref: { kind: s.focus } }) },
}))
vi.mock('../services/backendService', () => ({
  superSettings: async () => ({ enabled: true, entries: [{ id: 'e1', at: 1, from: 'xyra', to: [], kind: 'post', text: 'Drafted the weekly notes' }] }),
}))
vi.mock('../stores/appStore', () => {
  const getState = () => ({ authInfo: { accountId: 'acct' }, agentDefs: s.defs })
  return { useApp: Object.assign((select: (x: unknown) => unknown) => select(getState()), { getState }) }
})
vi.mock('../i18n', () => ({ registerMessages: vi.fn(), useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../format/time', () => ({ formatDayTime: () => 'today' }))
vi.mock('./chat2/ProfileCard', () => ({
  ProfileCard: ({ open }: { open: (typeof s.cards)[number] }) => { s.cards.push(open); return <div className="pc-card" data-card-for={(open.subject as { slug: string }).slug} /> },
}))

let root: Root, box: HTMLDivElement
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }
const button = () => box.querySelector<HTMLButtonElement>('[data-agent-card="xyra"]')!
const click = async (init: MouseEventInit = {}) => {
  // 真人只点得到展开后的按钮:先展开进度
  box.querySelector('details')!.open = true
  await act(async () => { button().dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) }); await flush()
}
const hideAnchor = async () => { await act(async () => { for (const o of s.observers.filter((x) => x.live)) o.cb(o.targets.map((target) => ({ target, isIntersecting: false }))) }); await flush() }
const card = () => box.ownerDocument.querySelector('.pc-card')
const fullPage = () => s.openView.mock.calls.some((c) => c[0] === 'agent-profile' && c[1]?.agentSlug === 'xyra')

beforeEach(async () => {
  s.defs = [{ slug: 'xyra', name: 'Xyra' }]; s.focus = 'home'; s.cards = []; s.observers = []
  vi.clearAllMocks()
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
  await act(async () => { root.render(<><div className="home-grid"><SuperProgress slug="xyra" /></div><AgentCardHost /></>) })
  await flush()
})
afterEach(() => { act(() => root.unmount()); box.remove() })

describe('Super progress opens the agent card in place', () => {
  it('opens the card anchored on the button (name-bar placement: below, flips above) without leaving the page', async () => {
    await click()
    expect(card()?.getAttribute('data-card-for')).toBe('xyra')
    const open = s.cards.at(-1)!
    expect(open).toMatchObject({ subject: { kind: 'agent', slug: 'xyra' }, from: 'name' })
    expect(open.anchor).toBe(button())
    expect(s.space).not.toHaveBeenCalled()
    expect(fullPage()).toBe(false)
  })

  it('a second click on the same button closes the card', async () => {
    await click()
    await click()
    expect(card()).toBeNull()
    expect(fullPage()).toBe(false)
  })

  it('closes when the entry goes away (view hidden, unmounted, scrolled out)', async () => {
    await click()
    await hideAnchor()
    expect(card()).toBeNull()
    expect(fullPage()).toBe(false)
  })

  it('⌘-click while the card is open closes it and goes to the full profile', async () => {
    await click()
    await click({ metaKey: true })
    expect(card()).toBeNull()
    expect(fullPage()).toBe(true)
  })

  it('a second click still closes the card after the roster lost the agent meanwhile', async () => {
    await click()
    s.defs = []
    await click()
    expect(card()).toBeNull()
    expect(fullPage()).toBe(false)
  })

  it.each([
    ['⌘-click', () => {}, { metaKey: true }],
    ['the agent is not in the roster', () => { s.defs = [] }, {}],
    ['focus is on another Unit', () => { s.focus = 'unit' }, {}],
  ] as const)('goes to the full profile on %s', async (_, arrange, init) => {
    arrange()
    await click(init)
    expect(card()).toBeNull()
    expect(fullPage()).toBe(true)
  })
})
