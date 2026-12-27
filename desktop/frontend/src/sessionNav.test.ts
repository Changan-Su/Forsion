/** 从会话外面打开私聊的后台任务:落到那段私聊并记下要跳到哪件;别的会话照常打开。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const app = { sessions: [] as unknown[], configBySession: {}, activeId: null as string | null, setActiveId: (id: string | null) => { app.activeId = id }, setSessionMode: vi.fn(), newChatWs: null as unknown, setNewChatWs: (ws: unknown) => { app.newChatWs = ws }, setNewChatCfg: vi.fn(), setNewChatModel: vi.fn() }
  const ws = { api: null as { panels: unknown[] } | null, focusedChatLeafId: null as string | null, pinned: {}, getActiveLeaf: () => undefined, openView: vi.fn(), activateLeaf: vi.fn(), leafById: () => undefined }
  const listeners = new Set<(st: unknown) => void>()
  return { app, ws, listeners }
})
vi.mock('./stores/appStore', () => ({ useApp: { getState: () => h.app, subscribe: (fn: (st: unknown) => void) => { h.listeners.add(fn); return () => h.listeners.delete(fn) } } }))
vi.mock('./windowKind', () => ({ windowKind: () => 'main' }))
vi.mock('@lcl/engine', () => ({
  useWorkspace: { getState: () => h.ws }, useSpaceStore: { getState: () => ({}) }, activeMainPanel: () => null,
  setActiveSpace: () => {}, isPinned: () => false, mainOpensBeside: () => false,
}))

import { openSession, openSessionHome, openTaskChat, showSession, taskJumpLeaf, useDmTaskJump } from './sessionNav'

const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `title ${id}`, project_path: null, parent_session_id: null, fork_message_id: null, agent_config: null, ...over })

beforeEach(() => {
  h.app.activeId = null
  h.ws.api = null
  h.ws.focusedChatLeafId = null
  h.listeners.clear()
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
  const arrive = () => {
    h.app.sessions = [...h.app.sessions, row('late', { parent_session_id: 'dm' })]
    for (const fn of [...h.listeners]) fn(h.app)
  }
  it('列表后到(冷启动深链):先照常打开,认出是后台任务再改道', () => {
    openSessionHome('late')
    expect(h.app.activeId).toBe('late')
    arrive()
    expect(h.app.activeId).toBe('dm')
    expect(useDmTaskJump.getState().target).toMatchObject({ sessionId: 'dm', taskId: 'late' })
    expect(h.listeners.size).toBe(0)
  })
  it('列表后到时用户已经在看别的会话:不拉回来', () => {
    openSessionHome('late')
    h.app.activeId = 'plain'
    arrive()
    expect(h.app.activeId).toBe('plain')
    expect(useDmTaskJump.getState().target).toBeNull()
  })
})

describe('openTaskChat:从插件模式的会话回到任务', () => {
  it('打开空白的任务对话,留在原来的项目', () => {
    h.app.sessions = [row('film', { project_path: '/work/film', project_name: 'Film', mode: 'plugin:forsion-media/media' })]
    h.app.activeId = 'film'
    openTaskChat('film')
    expect(h.app.activeId).toBeNull()
    expect(h.app.setSessionMode).toHaveBeenLastCalledWith('work')
    expect(h.app.newChatWs).toEqual({ key: '/work/film', name: 'Film', kind: 'local', path: '/work/film' })
  })
  it('原会话没有项目 → 走缺省项目', () => {
    openTaskChat('plain')
    expect(h.app.newChatWs).toBeNull()
  })
})

describe('taskJumpLeaf:同一段私聊开在几块聊天里只让一块去跳', () => {
  const chat = (id: string, sessionId: string) => ({ id, params: { __type: 'chat', followActive: false, sessionId } })
  it('取最近聚焦的那块;它没在显示这段就取第一块;没有面板时谁都可以', () => {
    h.ws.api = { panels: [chat('a', 'dm'), chat('b', 'dm'), chat('c', 'plain')] }
    h.ws.focusedChatLeafId = 'b'
    expect(taskJumpLeaf('dm')).toBe('b')
    h.ws.focusedChatLeafId = 'c'
    expect(taskJumpLeaf('dm')).toBe('a')
    h.ws.api = null
    expect(taskJumpLeaf('dm')).toBeNull()
  })
  it('跟随当前会话的那块按 activeId 算', () => {
    h.app.activeId = 'dm'
    h.ws.api = { panels: [chat('a', 'plain'), { id: 'f', params: { __type: 'chat' } }] }
    expect(taskJumpLeaf('dm')).toBe('f')
  })
})

describe('showSession:插件开一段对话', () => {
  const chat = (id: string, params: Record<string, unknown>) => ({ id, params: { __type: 'chat', __loc: 'main', ...params } })
  beforeEach(() => { h.ws.openView.mockClear(); h.ws.activateLeaf.mockClear() })
  it('主聊天正显示它 → 切到主聊天,不多开一个标签', () => {
    h.app.activeId = 'plain'
    h.ws.api = { panels: [chat('main', { followActive: true }), { id: 'x', params: { __type: 'plugin:a:b', __loc: 'main' } }] }
    showSession('plain')
    expect(h.ws.activateLeaf).toHaveBeenCalledWith('main')
    expect(h.ws.openView).not.toHaveBeenCalled()
  })
  it('钉住它的标签在 → 切过去,活动会话跟着换', () => {
    h.app.activeId = 'dm'
    h.ws.api = { panels: [chat('main', { followActive: true }), chat('pin', { followActive: false, sessionId: 'plain' })] }
    showSession('plain')
    expect(h.ws.activateLeaf).toHaveBeenCalledWith('pin')
    expect(h.ws.openView).not.toHaveBeenCalled()
    expect(h.app.activeId).toBe('plain')
  })
  it('没有标签在显示它(侧栏里的不算)→ 新开一个', () => {
    h.app.activeId = 'dm'
    h.ws.api = { panels: [chat('main', { followActive: true }), chat('side', { followActive: true, __loc: 'right' })] }
    showSession('plain')
    expect(h.ws.openView).toHaveBeenCalledWith('chat', { sessionId: 'plain', followActive: false }, 'main', { newTab: true })
  })
})
