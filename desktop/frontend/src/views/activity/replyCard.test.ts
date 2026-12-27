/** 私聊的后台任务不弹回复卡,落到父私聊;别的会话照常弹卡。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  app: { sessions: [] as unknown[], configBySession: {} },
  engine: { canPreview: vi.fn(() => true), closePreview: vi.fn(), setActiveSpace: vi.fn(), workspaceOpen: vi.fn() },
  openSessionHome: vi.fn(),
}))
vi.mock('@lcl/engine', () => h.engine)
vi.mock('../../sessionNav', () => ({ openSessionHome: h.openSessionHome }))
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => h.app } }))
vi.mock('../../stores/childChatStore', () => ({ useChildChat: { getState: () => ({ close: () => {} }) }, sessionOnScreen: () => false }))
vi.mock('../../i18n', () => ({ translate: (key: string) => key }))

import { openReplyCard } from './replyCard'

const row = (id: string, over: Record<string, unknown> = {}) => ({ id, title: id, project_path: null, parent_session_id: null, fork_message_id: null, agent_config: null, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('document', { querySelectorAll: () => [] })
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  h.app.sessions = [row('dm', { agent_config: { soloAgentSlug: 'helper' } }), row('task', { parent_session_id: 'dm' }), row('plain')]
})

describe('openReplyCard', () => {
  it('私聊的后台任务:不弹卡,走 openSessionHome', () => {
    openReplyCard('task')
    expect(h.engine.workspaceOpen).not.toHaveBeenCalled()
    expect(h.engine.closePreview).toHaveBeenCalled()
    expect(h.engine.setActiveSpace).toHaveBeenCalledWith('tangu')
    expect(h.openSessionHome).toHaveBeenCalledWith('task')
  })

  it('别的会话:弹链接预览卡,不切 Space', () => {
    openReplyCard('plain')
    expect(h.engine.workspaceOpen).toHaveBeenCalledWith(
      { type: 'chat', params: { sessionId: 'plain', followActive: false, replyCard: true } },
      { mode: 'preview', title: 'plain', from: 'activity.title' },
    )
    expect(h.engine.setActiveSpace).not.toHaveBeenCalled()
  })
})
