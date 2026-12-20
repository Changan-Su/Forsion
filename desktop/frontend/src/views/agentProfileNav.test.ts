// @vitest-environment happy-dom
import { closeWebFloatingPanel, getWebFloatingPanel } from '../pluginPanelSeam'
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
afterEach(() => { vi.unstubAllGlobals(); closeWebFloatingPanel(); window.history.replaceState(null, '', '/') })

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

  it('opens the profile in the current workbench even when native panels are available', () => {
    const openFloatingPanel = vi.fn()
    vi.stubGlobal('tangu', { openFloatingPanel, requestMainAction: vi.fn() })
    peekAgentProfile('writer', 'Writer')
    expect(getWebFloatingPanel()).toEqual({ id: 'agent-peek#current', title: 'Writer', view: { type: 'agent-peek', params: { agentSlug: 'writer' } } })
    peekAgentProfile('research')
    expect(getWebFloatingPanel()).toMatchObject({ id: 'agent-peek#current', title: 'research', view: { params: { agentSlug: 'research' } } })
    expect(openFloatingPanel).not.toHaveBeenCalled()
    expect(nav.hostOpen).not.toHaveBeenCalled()
    expect(nav.space).not.toHaveBeenCalled()
    expect(nav.openView).not.toHaveBeenCalled()
  })

  it('keeps the full-page jump on phones and for delegated admins', () => {
    vi.stubGlobal('tangu', { mobile: true })
    peekAgentProfile('writer')
    expect(nav.openView).toHaveBeenCalledTimes(1)
    vi.stubGlobal('tangu', { unitPage: true, delegatedAdmin: {} })
    peekAgentProfile('writer')
    expect(nav.openView).toHaveBeenCalledTimes(2)
    expect(getWebFloatingPanel()).toBeNull()
    expect(nav.hostOpen).not.toHaveBeenCalled()
  })

  it('keeps the native panel fallback in a mini window', async () => {
    window.history.replaceState(null, '', '/?window=mini')
    nav.hostOpen.mockResolvedValueOnce({ ok: false })
    peekAgentProfile('writer')
    expect(nav.hostOpen).toHaveBeenCalledWith({ type: 'agent-peek', params: { agentSlug: 'writer' } }, expect.objectContaining({ layer: { float: 'desktop' }, form: 'main', key: 'current' }))
    await vi.waitFor(() => expect(nav.openView).toHaveBeenCalledTimes(1))
  })

})

describe('Agent name entry card', () => {
  const click = (extra: { metaKey?: boolean; ctrlKey?: boolean } = {}) => ({ currentTarget: document.createElement('button'), ...extra })
  const fullPage = () => nav.openView.mock.calls.some((call) => call[0] === 'agent-profile' && call[1]?.agentSlug === 'writer')
  const hostOf = (accept: boolean) => ({ open: vi.fn(() => accept), close: vi.fn() })

  it('hands the click to the card host and stays put when it takes it', () => {
    const host = hostOf(true)
    const off = setAgentCardHost(host)
    const e = click()
    showAgentCard('writer', e)
    off()
    expect(host.open).toHaveBeenCalledWith({ slug: 'writer', anchor: e.currentTarget })
    expect(nav.space).not.toHaveBeenCalled()
    expect(fullPage()).toBe(false)
  })

  it.each([
    ['no host is mounted', null],
    ['the host declines (no way out on the card)', false],
  ] as const)('opens the full profile when %s', (_, accept) => {
    const host = accept === null ? null : hostOf(accept)
    const off = host ? setAgentCardHost(host) : () => {}
    showAgentCard('writer', click())
    off()
    expect(fullPage()).toBe(true)
  })

  it.each([{ metaKey: true }, { ctrlKey: true }])('a modified click (%o) closes any open card and goes to the full profile', (mods) => {
    const host = hostOf(true)
    const off = setAgentCardHost(host)
    showAgentCard('writer', click(mods))
    off()
    expect(host.open).not.toHaveBeenCalled()
    expect(host.close).toHaveBeenCalled()
    expect(fullPage()).toBe(true)
  })

  it.each([['older first', 0], ['newer first', 1]] as const)('keeps the live host whichever unmounts first (%s)', (_, firstOff) => {
    const a = hostOf(true), b = hostOf(true)
    const offs = [setAgentCardHost(a), setAgentCardHost(b)]
    offs[firstOff]()
    showAgentCard('writer', click())
    expect((firstOff === 0 ? b : a).open).toHaveBeenCalledTimes(1)
    offs[1 - firstOff]()
    showAgentCard('writer', click())
    expect(a.open.mock.calls.length + b.open.mock.calls.length).toBe(1)
    expect(fullPage()).toBe(true)
  })
})
