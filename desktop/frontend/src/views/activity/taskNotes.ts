import { useMemo } from 'react'
import { isHomeSession } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { isDmTaskRow } from '../../../../../tangu-agent/src/contracts/dmTasks'
import type { RunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'
import { registerMessages, type translate } from '../../i18n'
import { failureWhyKey } from '../../services/engine/messages'
import { targetKeyOf } from '../../services/engine/target'
import { useApp, type AppState } from '../../stores/appStore'
import { parseUtc } from '../../stores/inboxStore'
import type { SessionRecord } from '../../types'

registerMessages({
  'activity.failed': { zh: '失败 · {why}', en: 'Failed · {why}' },
  'activity.asked': { zh: '在等你回一句', en: 'Waiting for your reply' },
})

export type TaskNote =
  | { kind: 'failed'; key: string; why: RunErrorKind; error: string; at: number }
  | { kind: 'asked'; key: string; text: string; at: number; messageId?: string }

type TaskState = Pick<AppState, 'configBySession' | 'runningBySession' | 'unread'>
type Waits = ReadonlyMap<string, { n: number }>

export function taskNoteDetail(note: TaskNote, t: typeof translate) {
  return note.kind === 'failed' ? t('activity.failed', { why: t(failureWhyKey(note.why)) })
    : note.text || t('activity.asked')
}

export function isTaskSession(s: SessionRecord, configs: TaskState['configBySession']) {
  const cfg = configs[s.id] ?? s.agent_config
  return !s.archived && !cfg?.soloAgentSlug && !cfg?.soloEngineId && !isDmTaskRow(s)
}

export function taskNote(s: SessionRecord, app: TaskState, waits: Waits): TaskNote | undefined {
  if (s.busy || app.runningBySession[s.id] || waits.get(s.id)?.n || !isTaskSession(s, app.configBySession)) return
  const time = () => parseUtc(s.updated_at)?.getTime() ?? (Date.parse(s.updated_at) || 0)
  const failure = s.last_failure
  if (failure && app.unread.has(s.id)) {
    const at = failure.at ?? time()
    return { kind: 'failed', key: 'failed:' + (failure.run_id || at), why: failure.kind, error: failure.error, at }
  }
  if (s.awaiting_user) {
    const q = s.last_question
    const at = q?.at ?? time()
    return { kind: 'asked', key: 'asked:' + (q?.id || at), text: q?.text ?? '', at, messageId: q?.id }
  }
}

export function phoneTaskRows(
  app: TaskState & Pick<AppState, 'sessions'>,
  byUnit: Record<string, { sessions: SessionRecord[] }>,
  waits: Waits,
  targets: Record<string, { disabled?: boolean; sessions: { sessionId: string }[] }>,
) {
  const rows: { key: string; session: SessionRecord; unit?: string; note: TaskNote }[] = []
  function collect(sessions: SessionRecord[], unit?: string) {
    const target = unit ? targetKeyOf({ kind: 'unit', unitId: unit }) : 'home'
    const requests = targets[target]
    const seen = new Set(requests?.disabled ? [] : requests?.sessions.map(s => s.sessionId))
    for (const session of sessions) {
      if (seen.has(session.id)) continue
      const note = taskNote(session, app, waits)
      if (!note) continue
      seen.add(session.id)
      rows.push({ key: JSON.stringify([target, session.id]), session, unit, note })
    }
  }
  collect(app.sessions.filter(isHomeSession))
  // 打开过的设备会话在 app.sessions 里另有一份:看过问句只清那一份，列表刷新也会回填它，所以有就用它。
  const opened = new Map(app.sessions.filter(s => s.location?.kind === 'unit').map(s => [s.id, s]))
  for (const [unit, entry] of Object.entries(byUnit)) collect(entry.sessions.map((s) => {
    const own = opened.get(s.id)
    return own?.location?.kind === 'unit' && own.location.unitId === unit ? own : s
  }), unit)
  return rows.sort((a, b) => b.note.at - a.note.at)
}

/** 只订阅会改变提醒的字段，流式消息和普通会话刷新不重绘铃铛。 */
export function useTaskNotes(waits: Waits): Map<string, TaskNote> {
  const signature = useApp(app => {
    const notes: [string, TaskNote][] = []
    for (const s of app.sessions) {
      if (!s.last_failure && !s.awaiting_user) continue
      const note = taskNote(s, app, waits)
      if (note) notes.push([s.id, note])
    }
    return JSON.stringify(notes.sort((a, b) => (a[0] < b[0] ? -1 : 1))) // 会话列表换序不算变
  })
  return useMemo(() => new Map<string, TaskNote>(JSON.parse(signature)), [signature])
}
