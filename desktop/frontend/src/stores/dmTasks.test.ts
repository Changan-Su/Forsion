// @vitest-environment happy-dom
/** 私聊的后台任务:左栏收走的每一条都要在父私聊的话题里;状态并到私聊那一行。 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./notificationStore', () => ({ notifyApp: () => undefined }))

import type { SessionRecord } from '../../../../tangu-agent/src/contracts/clientTypes'
import { dmTopicsOf } from '../views/chat2/dm'
import { useApp } from './appStore'
import { __resetAttentionForTests, useSoloStatus } from './attentionStore'
import { dmTaskParents } from '../../../../tangu-agent/src/contracts/dmTasks'

const row = (id: string, over: Record<string, unknown> = {}): SessionRecord => ({
  id, title: id, project_path: null, parent_session_id: null, fork_message_id: null, agent_config: null,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z', ...over,
}) as unknown as SessionRecord
const dm = row('dm', { agent_config: { soloAgentSlug: 'helper' } })
const task = (id: string, over: Record<string, unknown> = {}): SessionRecord => row(id, { parent_session_id: 'dm', ...over })

describe('dmTaskParents', () => {
  const sessions = [
    dm, task('t1'), task('t2', { agent_config: { handoffFrom: { sessionId: 'dm' } } }), task('fork', { fork_message_id: 'm1' }),
    task('inProject', { project_path: '/work/site' }), task('orphan', { parent_session_id: 'archived-dm' }),
    row('engineDm', { agent_config: { soloAgentSlug: 'x', soloEngineId: 'codex' } }), task('engineKid', { parent_session_id: 'engineDm' }),
    row('plain'), task('plainKid', { parent_session_id: 'plain' }),
  ]
  it('只收私聊开出去的后台任务', () => {
    expect([...dmTaskParents(sessions, {})]).toEqual([['t1', 'dm']])
  })
  it('父私聊归档了就不收走(私聊里已经点不到它)', () => {
    expect(dmTaskParents([{ ...dm, archived: true } as SessionRecord, task('t1')], {}).size).toBe(0)
  })
  it('收走的每一条都在父私聊的话题里', () => {
    for (const [id, parent] of dmTaskParents(sessions, {})) {
      expect(dmTopicsOf(parent, sessions, () => '').map((t) => t.id)).toContain(id)
    }
  })
  it('私聊身份以 configBySession 为准;私聊自己带同一个目录时照收', () => {
    expect(dmTaskParents([row('p'), task('k', { parent_session_id: 'p' })], { p: { soloAgentSlug: 'helper' } }).get('k')).toBe('p')
    const at = { project_path: '/work/site' }
    expect(dmTaskParents([row('p', { ...at, agent_config: { soloAgentSlug: 'helper' } }), task('k', { ...at, parent_session_id: 'p' })], {}).get('k')).toBe('p')
  })
})

describe('useSoloStatus 汇总后台任务', () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const initial = useApp.getState()
  afterEach(() => { __resetAttentionForTests(); useApp.setState(initial, true) })
  const status = (sessions: SessionRecord[], unread: string[] = [], running: Record<string, string> = {}): string | undefined => {
    useApp.setState({ sessions, configBySession: {}, unread: new Set(unread), runningBySession: running, messagesBySession: {} } as never)
    let seen: ReadonlyMap<string, string> = new Map()
    const Probe = (): null => { seen = useSoloStatus(); return null }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe)))
    act(() => root.unmount())
    expect([...seen.keys()].filter((k) => k !== 'dm')).toEqual([])
    return seen.get('dm')
  }
  it('等你 > 在做 > 新消息', () => {
    expect(status([dm, task('a', { busy: true })])).toBe('run')
    expect(status([dm, task('a', { busy: true })], ['dm'])).toBe('run')
    expect(status([dm, task('a', { busy: true }), task('b', { awaiting_user: true })])).toBe('wait')
    expect(status([dm, task('a')], [], { a: 'run-1' })).toBe('run')
  })
  it('后台任务做完没看的不算到私聊上', () => {
    expect(status([dm, task('a')], ['a'])).toBeUndefined()
    expect(status([dm, task('a')], ['a', 'dm'])).toBe('done')
  })
})
