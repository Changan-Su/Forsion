import { describe, expect, it } from 'vitest'
import { translate } from '../../i18n'
import { PHONE_ENGINE_ID } from '../../services/engine/phoneEngine'
import type { SessionRecord } from '../../types'
import { phoneTaskRows, taskNote, taskNoteDetail } from './taskNotes'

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

describe('手机动态里的任务', () => {
  const asked = (id: string, at: number): SessionRecord => ({
    ...session, id, last_failure: undefined, awaiting_user: true, last_question: { id: 'q', text: 'Continue?', at },
  })

  it('合并默认引擎、电脑和手机本机的会话，按提醒时间从新到旧排', () => {
    const rows = phoneTaskRows({ ...state, sessions: [session] }, {
      desktop: { sessions: [asked('first', 24)] },
      [PHONE_ENGINE_ID]: { sessions: [asked('last', 6)] },
    }, waits, {})
    expect(rows.map(r => [r.session.id, r.unit, r.note.at])).toEqual([
      ['first', 'desktop', 24], ['task', undefined, 12], ['last', PHONE_ENGINE_ID, 6],
    ])
  })

  it('打开过的设备会话只列一行，看过以后设备列表里的旧状态不再亮回来', () => {
    const opened = { ...asked('remote', 42), location: { kind: 'unit', unitId: 'desktop' } as const }
    const devices = { desktop: { sessions: [asked('remote', 42)] }, laptop: { sessions: [asked('other', 8)] } }
    const list = (row: SessionRecord) => phoneTaskRows({ ...state, sessions: [row] }, devices, waits, {}).map(r => [r.session.id, r.unit])
    expect(list(opened)).toEqual([['remote', 'desktop'], ['other', 'laptop']])
    expect(list({ ...opened, awaiting_user: false })).toEqual([['other', 'laptop']])
  })

  it('按目标和会话排除等你处理里的行，停用的目标不算', () => {
    const app = { ...state, sessions: [session, asked('local', 8)] }
    const devices = { desktop: { sessions: [asked('remote', 20)] } }
    const targets = {
      home: { sessions: [{ sessionId: 'task' }, { sessionId: 'remote' }] },
      'unit:desktop': { sessions: [{ sessionId: 'remote' }, { sessionId: 'local' }] },
    }
    expect(phoneTaskRows(app, devices, waits, targets).map(r => r.session.id)).toEqual(['local'])
    const disabled = { ...targets, 'unit:desktop': { ...targets['unit:desktop'], disabled: true } }
    expect(phoneTaskRows(app, devices, waits, disabled).map(r => r.session.id)).toEqual(['remote', 'local'])
  })

  it('子会话和仍有待办的会话不列，失败只列未读', () => {
    const child = { ...asked('child', 25), parent_session_id: 'parent' }
    const app = { ...state, sessions: [child, asked('waiting', 26)] }
    const devices = { desktop: { sessions: [session, { ...session, id: 'read' }] } }
    const rows = phoneTaskRows(app, devices, new Map([['waiting', { n: 1 }]]), {})
    expect(rows.map(r => r.session.id)).toEqual(['task'])
  })

  it('未知失败只显示通用原因，缺少问句时显示提示', () => {
    expect(taskNoteDetail({ kind: 'failed', key: 'f', why: 'other', error: 'raw error', at: 1 }, translate)).toBe('失败 · 出错了')
    expect(taskNoteDetail({ kind: 'asked', key: 'q', text: '', at: 2 }, translate)).toBe('在等你回一句')
  })
})
