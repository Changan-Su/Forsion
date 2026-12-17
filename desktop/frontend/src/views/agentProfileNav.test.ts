// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backToChats, openAgentCreation, openAgentProfile, openAgentsSpace, openHumanProfile, openSuperCenter } from './agentProfileNav'

const nav = vi.hoisted(() => ({
  space: vi.fn(), beside: vi.fn(() => false), openView: vi.fn(), activateLeaf: vi.fn(), blank: vi.fn(),
  mainTabs: [] as { type: string; id: string }[], focusedChatLeafId: 'recent',
}))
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
})
