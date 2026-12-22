/** 从会话外面打开私聊的后台任务:落到那段私聊并记下要跳到哪件;别的会话照常打开。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const app = { sessions: [] as unknown[], configBySession: {}, activeId: null as string | null, setActiveId: (id: string) => { app.activeId = id } }
  const ws = { api: null, pinned: {}, getActiveLeaf: () => undefined, openView: () => {}, activateLeaf: () => {}, leafById: () => undefined }
  return { app, ws }
})
vi.mock('./stores/appStore', () => ({ useApp: { getState: () => h.app } }))
vi.mock('./windowKind', () => ({ windowKind: () => 'main' }))
vi.mock('@lcl/engine', () => ({
  useWorkspace: { getState: () => h.ws }, useSpaceStore: { getState: () => ({}) }, activeMainPanel: () => null,
  setActiveSpace: () => {}, isPinned: () => false, mainOpensBeside: () => false,
}))

import { openSession, openSessionHome } from './sessionNav'
import { useDmTaskJump } from './stores/dmTaskJump'

const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `title ${id}`, project_path: null, parent_session_id: null, fork_message_id: null, agent_config: null, ...over })

beforeEach(() => {
  h.app.activeId = null
  h.app.sessions = [row('dm', { agent_config: { soloAgentSlug: 'helper' } }), row('task', { parent_session_id: 'dm' }), row('plain'), row('kid', { parent_session_id: 'plain' })]
  useDmTaskJump.getState().clear()
})

describe('openSessionHome', () => {
  it('后台任务 → 父私聊,并记下待跳转', () => {
    openSessionHome('task')
    expect(h.app.activeId).toBe('dm')
    expect(useDmTaskJump.getState().target).toMatchObject({ sessionId: 'dm', taskId: 'task', title: 'title task' })
  })
  it('私聊、普通子会话、列表里没有的会话照常打开,不留待跳转', () => {
    for (const id of ['dm', 'kid', 'unknown']) {
      openSessionHome(id)
      expect(h.app.activeId).toBe(id)
      expect(useDmTaskJump.getState().target).toBeNull()
    }
  })
  it('openSession 不改道(「进入完整会话」要看任务本身)', () => {
    openSession('task')
    expect(h.app.activeId).toBe('task')
  })
})
