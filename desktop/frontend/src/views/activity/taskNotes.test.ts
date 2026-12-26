import { describe, expect, it } from 'vitest'
import type { SessionRecord } from '../../types'
import { taskNote } from './taskNotes'

const session = { id: 'task', updated_at: '2026-02-03 12:00:00', last_failure: { kind: 'quota', error: 'low', run_id: 'r1', at: 12 } } as SessionRecord
const state = { configBySession: {}, runningBySession: {}, unread: new Set(['task']) }
const waits = new Map<string, { n: number }>()

describe('动态里的任务', () => {
  it('失败和未读缺一不可', () => {
    expect(taskNote(session, { ...state, unread: new Set() }, waits)).toBeUndefined()
    expect(taskNote({ ...session, last_failure: undefined }, state, waits)).toBeUndefined()
  })
  it('失败优先，同一毫秒再次失败换键', () => {
    const first = taskNote({ ...session, awaiting_user: true }, state, waits)
    expect(first).toMatchObject({ kind: 'failed', why: 'quota', error: 'low', at: 12 })
    expect(taskNote({ ...session, last_failure: { ...session.last_failure!, run_id: 'r2' } }, state, waits)?.key).not.toBe(first!.key)
  })
  it('按助手消息标识问句，不要求本端未读', () => {
    const asked = { ...session, awaiting_user: true, last_question: { text: 'Continue?', id: 'q', at: 23 } }
    expect(taskNote(asked, { ...state, unread: new Set() }, waits)).toEqual({ kind: 'asked', text: 'Continue?', at: 23, key: 'asked:q', messageId: 'q' })
  })
  it('旧引擎回落到会话 UTC 时间，问句留空给界面补文案', () => {
    const at = Date.parse('2026-02-03T12:00:00Z')
    expect(taskNote({ ...session, last_failure: { kind: 'other', error: '' } }, state, waits)).toMatchObject({ at, key: 'failed:' + at })
    expect(taskNote({ ...session, last_failure: undefined, awaiting_user: true }, state, waits)).toMatchObject({ at, text: '', key: 'asked:' + at })
  })
  it('分支、移交和工作间任务照列，子会话不列', () => {
    const child = { ...session, parent_session_id: 'parent' }
    expect(taskNote(child, state, waits)).toBeUndefined()
    expect(taskNote({ ...child, fork_message_id: 'fork' }, state, waits)).toBeTruthy()
    expect(taskNote({ ...child, agent_config: { handoffFrom: 'origin' } as never }, state, waits)).toBeTruthy()
    const workspace = { ...session, kind: 'workspace' }
    expect(taskNote(workspace, state, waits)).toBeTruthy()
  })
  it('不列私聊，优先本端配置', () => {
    const dm = { ...session, agent_config: { soloAgentSlug: 'sample' } }
    expect(taskNote(dm, state, waits)).toBeUndefined()
    expect(taskNote(dm, { ...state, configBySession: { task: {} } }, waits)).toBeTruthy()
    expect(taskNote(session, { ...state, configBySession: { task: { soloEngineId: 'external' } } }, waits)).toBeUndefined()
  })
  it('归档、忙、在跑和待批都不列', () => {
    expect(taskNote({ ...session, archived: true }, state, waits)).toBeUndefined()
    expect(taskNote({ ...session, busy: true }, state, waits)).toBeUndefined()
    expect(taskNote(session, { ...state, runningBySession: { task: 'run' } }, waits)).toBeUndefined()
    expect(taskNote(session, state, new Map([['task', { n: 1 }]]))).toBeUndefined()
  })
})
