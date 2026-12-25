// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { AgentsSpaceView } from './AgentProfileView'
import { translate } from '../i18n'

const api = vi.hoisted(() => {
  const agent = { slug: 'writer', name: 'Writer', systemPrompt: 'Write well', shareDefaultMemory: false, cloudSync: true, activityAccess: false }
  return { agent, openView: vi.fn(), save: vi.fn(async (_target: unknown, patch: Record<string, unknown>) => ({ ...agent, ...patch })) }
})
vi.mock('../services/backendService', async () => ({
  ...await import('../services/musePortrait'),
  listAgents: async () => [api.agent], saveAgentDef: api.save,
  superSettings: async () => ({ enabled: false, entries: [], impressions: {}, spent: 0 }),
  listSkills: async () => [], listTools: async () => ({}), fetchToolCatalog: async () => [],
  getAgentHarness: async () => ({}), getBuiltinUpdate: async () => null,
  getAgentSchedules: async () => [], onSuperChange: () => () => {},
}))
vi.mock('../stores/appStore', () => {
  const state = { agentDefs: [api.agent], agentAvatars: {}, sessions: [], runningBySession: {}, engines: [], refreshAgents: vi.fn() }
  return { useApp: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state, setState: vi.fn() }), defaultModelOf: () => undefined }
})
vi.mock('@lcl/engine', () => ({
  ViewErrorBoundary: ({ children }: React.PropsWithChildren) => children,
  useWorkspace: { getState: () => ({ leftLeaves: [], openView: api.openView }) },
  reducedMotion: () => true,
}))
vi.mock('../services/engine/targets', () => ({ useComposerRef: () => ({ kind: 'home' }), targetKeyOf: () => 'home', homeKind: () => 'local', homeTarget: () => ({}), focusRef: () => ({ kind: 'home' }), accountStorageId: () => null, onAccountStorageChanged: () => () => {} }))
vi.mock('../achievements/store', () => ({ track: vi.fn() }))
// Keep unrelated profile panels and their stores out of this test.
vi.mock('./ProjectProfile', () => ({}))
vi.mock('./HumanProfile', () => ({}))
vi.mock('./TeamProfile', () => ({}))
vi.mock('./AgentSkillsPanel', () => ({}))
vi.mock('../components/Markdown', () => ({}))
vi.mock('../components/AgentMemoryPanel', () => ({}))
vi.mock('../components/AgentMemoryModal', () => ({}))
vi.mock('../components/AgentLogPanel', () => ({}))
vi.mock('../components/AgentHarnessPanel', () => ({}))
vi.mock('../components/AgentSchedulePanel', () => ({}))
vi.mock('../components/HumanCollaborationPanel', () => ({}))
vi.mock('../components/UninstallDialog', () => ({}))
vi.mock('./EngineHarnessRows', () => ({}))
vi.mock('../components/phoneList', () => ({}))
// 导航函数不需要;面板出口 / 草稿表(同模块)给最小替身:不在面板里 = 就地跳
vi.mock('./agentProfileNav', () => ({
  useNavOut: () => ({ inPanel: false, can: () => true, go: (here: () => void) => here() }),
  PanelNavProvider: ({ children }: { children?: unknown }) => children,
  profileDrafts: new Map(), stashDraftHandoff: () => {}, DRAFT_HANDOFF_EVENT: 'forsion:agent-draft-handoff',
}))
vi.mock('../components/CapabilityMenu', () => ({ CapabilityMenu: () => null }))
vi.mock('./AgentStandIns', () => ({ AgentStandInGroup: () => null }))

it.each([false, true])('only restores a standalone left roster for delegated administrators (delegated=%s)', async (delegated) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', delegated ? { unitPage: true, delegatedAdmin: {} } : {})
  api.openView.mockClear()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    const props = { params: { agentSlug: 'writer' }, leaf: { setParams: vi.fn() } } as unknown as React.ComponentProps<typeof AgentsSpaceView>
    await act(async () => root.render(React.createElement(AgentsSpaceView, props)))
    expect(api.openView.mock.calls).toEqual(delegated ? [['agents-roster', {}, 'left']] : [])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('5a94325a9 • editing the active profile never changes a sealed sync preference', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('tangu', { authStatus: async () => ({ loggedIn: true }) })
  try {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), fc.boolean(), async (cloudSync, activityAccess, shareDefaultMemory) => {
      Object.assign(api.agent, { cloudSync, activityAccess, shareDefaultMemory })
      api.save.mockClear()
      const host = document.body.appendChild(document.createElement('div'))
      const root = createRoot(host)
      try {
        const props = { params: { agentSlug: 'writer' }, leaf: { setParams: vi.fn() } } as unknown as React.ComponentProps<typeof AgentsSpaceView>
        await act(async () => root.render(React.createElement(AgentsSpaceView, props)))
        // 资料页默认落「概览」(12-18);封住的云同步在「配置 › 高级」里
        await act(async () => host.querySelector<HTMLButtonElement>('[role=tab][title="' + translate('agentProfile.config') + '"]')!.click())
        const field = host.querySelector('[data-field="cloudSync"][data-sealed]')!
        expect(field.textContent).toContain(translate('sync.sealed'))
        expect(field.querySelector('input,button')).toBeNull()
        await act(async () => host.querySelector<HTMLInputElement>('[data-field="activityAccess"] input')!.click())
        await act(async () => host.querySelector<HTMLButtonElement>('.agent-profile-save button.primary')!.click())
        expect(api.save).toHaveBeenCalledTimes(1)
        expect(api.save.mock.calls[0][1]).toEqual({ activityAccess: !activityAccess })
        await expect(api.save.mock.results[0].value).resolves.toMatchObject({ cloudSync, shareDefaultMemory, systemPrompt: 'Write well' })
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    }), { seed: 27112026, numRuns: 12 })
  } finally { vi.unstubAllGlobals() }
}, 20000)
