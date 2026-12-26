import { useMemo } from 'react'
import { isDmTaskRow } from '../../../../../tangu-agent/src/contracts/dmTasks'
import type { RunErrorKind } from '../../../../../tangu-agent/src/contracts/runErrorKind'
import { useApp, type AppState } from '../../stores/appStore'
import { parseUtc } from '../../stores/inboxStore'
import type { SessionRecord } from '../../types'

export type TaskNote =
  | { kind: 'failed'; key: string; why: RunErrorKind; error: string; at: number }
  | { kind: 'asked'; key: string; text: string; at: number; messageId?: string }

type TaskState = Pick<AppState, 'configBySession' | 'runningBySession' | 'unread'>
type Waits = ReadonlyMap<string, { n: number }>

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
