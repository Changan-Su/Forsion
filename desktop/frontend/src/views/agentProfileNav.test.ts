// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backToChats, openAgentCreation, openAgentProfile, openAgentsSpace, openHumanProfile, openSuperCenter, peekAgentProfile, setAgentCardHost, showAgentCard } from './agentProfileNav'

const nav = vi.hoisted(() => ({
  space: vi.fn(), beside: vi.fn(() => false), openView: vi.fn(), activateLeaf: vi.fn(), blank: vi.fn(),
  mainTabs: [] as { type: string; id: string }[], focusedChatLeafId: 'recent',
  hostOpen: vi.fn(async () => ({ ok: true }) as { ok: boolean }),
}))
vi.mock('../workspaceOpenHost', () => ({ hostWorkspaceOpen: nav.hostOpen }))
vi.mock('@lcl/engine', () => ({
  setActiveSpace: nav.space, mainOpensBeside: nav.beside, useWorkspace: { getState: () => nav },
}))
vi.mock('../sessionNav', () => ({ openNewChatTab: nav.blank }))

const profile = { id: 'p', type: 'agent-profile' }
const primary = { reuseKey: 'primary' }
const human = { at: 42, edit: true }
beforeEach(() => {
  vi.clearAllMocks()
  nav.mainTabs = [{ id: 'first', type: 'chat' }, { id: 'recent', type: 'chat' }]
})
afterEach(() => vi.unstubAllGlobals())

describe('Agents navigation', () => {
  it('opens a separate tab without replacing either chat, then reuses the profile without resetting its fields', () => {
    openAgentsSpace()
    expect(nav.space).toHaveBeenCalledWith('tangu')
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', primary, 'main', { newTab: true })
    nav.mainTabs.push(profile)
    openAgentsSpace()
    expect(nav.openView).toHaveBeenLastCalledWith('agent-profile', primary, 'main')
  })

  it('keeps the roster in place when opening the overview and returning to a member', () => {
    nav.mainTabs.push(profile)
    openSuperCenter()
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', { ...primary, superCenter: true, creating: false, me: false }, 'main')
    openAgentProfile('writer')
    expect(nav.openView).toHaveBeenLastCalledWith('agent-profile', { ...primary, superCenter: false, creating: false, me: false, agentSlug: 'writer' }, 'main')
  })

  it('opens the creation form in Tangu', () => {
    nav.mainTabs.push(profile)
    openAgentCreation()
    expect(nav.space).toHaveBeenCalledWith('tangu')
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', { ...primary, superCenter: false, creating: true, me: false }, 'main')
  })

  it.each(['evolution', 'memory'] as const)('keeps the %s jump token when reusing the profile', (section) => {
    nav.mainTabs.push(profile)
    openAgentProfile('writer', section)
    expect(nav.space).toHaveBeenCalledWith('tangu')
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', {
      ...primary, superCenter: false, agentSlug: 'writer', section, sectionAt: expect.any(Number), creating: false, me: false,
    }, 'main')
  })

  it('opens Me with the collaboration jump', () => {
    nav.mainTabs.push(profile)
    openHumanProfile(human)
    expect(nav.space).toHaveBeenCalledWith('tangu')
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', { ...primary, superCenter: false, me: true, creating: false, human }, 'main')
  })

  it('preserves the independent Space and its pinned page for delegated admins', () => {
    vi.stubGlobal('tangu', { unitPage: true, delegatedAdmin: {} })
    openAgentsSpace()
    openSuperCenter()
    expect(nav.openView).not.toHaveBeenCalled()
    openAgentCreation()
    openAgentProfile('writer')
    openHumanProfile()
    expect(nav.space.mock.calls).toEqual(Array(4).fill(['agents']))
    expect(nav.openView.mock.calls.map((call) => call.slice(2))).toEqual(Array(3).fill(['main']))
  })

  it('leaves preview clicks to the engine’s open-beside behavior', () => {
    nav.beside.mockReturnValueOnce(true)
    openAgentsSpace()
    expect(nav.openView).toHaveBeenCalledWith('agent-profile', primary, 'main')
  })

  it('returns to the last main chat and falls back to an existing chat if it closed', () => {
    nav.mainTabs.push(profile)
    backToChats(false)
    expect(nav.activateLeaf).toHaveBeenCalledWith('recent')
    nav.mainTabs.splice(1, 1)
    backToChats(false)
    expect(nav.activateLeaf).toHaveBeenLastCalledWith('first')
    expect(nav.blank).not.toHaveBeenCalled()
  })

  it('opens a blank tab when no chat remains', () => {
    nav.mainTabs = [profile]
    backToChats(false)
    expect(nav.blank).toHaveBeenCalledOnce()
    expect(nav.activateLeaf).not.toHaveBeenCalled()
  })

  it('peeks at an agent in a fixed-key main-form Floating Panel without touching the workspace', () => {
    peekAgentProfile('writer', 'Writer')
    expect(nav.hostOpen).toHaveBeenCalledWith({ type: 'agent-peek', params: { agentSlug: 'writer' } }, expect.objectContaining({ layer: { float: 'desktop' }, form: 'main', key: 'current', title: 'Writer' }))
    peekAgentProfile('research')
    expect((nav.hostOpen.mock.calls[1] as unknown[])[1]).toMatchObject({ key: 'current', title: 'research' })
    expect(nav.space).not.toHaveBeenCalled()
    expect(nav.openView).not.toHaveBeenCalled()
  })

  it('keeps the full-page jump on phones, for delegated admins and when no panel can open', async () => {
    vi.stubGlobal('tangu', { mobile: true })
    peekAgentProfile('writer')
    expect(nav.hostOpen).not.toHaveBeenCalled()
    expect(nav.openView).toHaveBeenCalledTimes(1)
    vi.stubGlobal('tangu', { unitPage: true, delegatedAdmin: {} })
    peekAgentProfile('writer')
    expect(nav.hostOpen).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    nav.hostOpen.mockResolvedValueOnce({ ok: false })
    peekAgentProfile('writer')
    await vi.waitFor(() => expect(nav.openView).toHaveBeenCalledTimes(3))
  })

})

describe('Agent name entry card', () => {
  const click = (extra: { metaKey?: boolean; ctrlKey?: boolean } = {}) => ({ currentTarget: document.createElement('button'), ...extra })
  const fullPage = () => nav.openView.mock.calls.some((call) => call[0] === 'agent-profile' && call[1]?.agentSlug === 'writer')

  it('hands the click to the card host and stays put when it takes it', () => {
    const host = vi.fn(() => true)
    const off = setAgentCardHost(host)
    const e = click()
    const owner = document.createElement('div')
    showAgentCard('writer', e, owner)
    off()
    expect(host).toHaveBeenCalledWith({ slug: 'writer', anchor: e.currentTarget, owner })
    expect(nav.space).not.toHaveBeenCalled()
    expect(fullPage()).toBe(false)
  })

  it.each([
    ['no host is mounted', null, {}],
    ['the host declines (no way out on the card)', () => false, {}],
    ['the click is ⌘-click', () => true, { metaKey: true }],
    ['the click is Ctrl-click', () => true, { ctrlKey: true }],
  ] as const)('opens the full profile when %s', (_, host, mods) => {
    const spy = host ? vi.fn(host) : null
    const off = spy ? setAgentCardHost(spy) : () => {}
    showAgentCard('writer', click(mods))
    off()
    if (mods.metaKey || mods.ctrlKey) expect(spy).not.toHaveBeenCalled()
    expect(fullPage()).toBe(true)
  })

  it('an unmounted host does not swallow later clicks, and a stale unmount leaves the new host in place', () => {
    const first = vi.fn(() => true), second = vi.fn(() => true)
    const offFirst = setAgentCardHost(first)
    const offSecond = setAgentCardHost(second)
    offFirst()
    showAgentCard('writer', click())
    expect(second).toHaveBeenCalledTimes(1)
    offSecond()
    showAgentCard('writer', click())
    expect(first).not.toHaveBeenCalled()
    expect(fullPage()).toBe(true)
  })
})
