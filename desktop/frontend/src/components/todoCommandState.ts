/** Local display state, separate from the card's editable values, widget hand-off and model snapshot.
 * Never put card text in storage keys. A missing record is distinct from unreadable storage or a newer format. */
import { defaultLock } from '../amadeus/store/calendarSettingsSync'
import { TODO_ADD_KEY, type TodoRequest, type TodoSource } from '../services/todoAdd'
import { fmtStamp, startOfDay } from '../views/calendar/dateUtils'

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

/** Keep the desktop identity and row key byte-for-byte on every platform. */
export async function todoRowId(identity: string, rowKey: string): Promise<string> {
  return 'iui-' + (await sha256(identity + '\u0000' + rowKey)).slice(0, 20)
}

export type TodoPin = { root: string; path: string; side: 'local' | 'cloud' }
export const todoPinKey = async (card: string): Promise<string> => 'forsion_iui_todo_target:' + await sha256(card)

export function readTodoPin(key: string): TodoPin | null | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const v = JSON.parse(raw)
    if (v?.v === 1 && typeof v.root === 'string' && v.root && typeof v.path === 'string' && v.path &&
        (v.side === 'local' || v.side === 'cloud')) return v
  } catch { /* do not overwrite a pin we could not read */ }
  return undefined
}

/** Reserve the destination before handing a mutation to the write queue. Two windows may have resolved different stars. */
export async function pinTodoTarget(key: string, target: TodoPin): Promise<boolean> {
  try {
    return await defaultLock()(key, async () => {
      const pin = readTodoPin(key)
      if (pin === null) localStorage.setItem(key, JSON.stringify({ v: 1, ...target }))
      const saved = pin === null ? readTodoPin(key) : pin
      return !!saved && saved.root === target.root && saved.path === target.path && saved.side === target.side
    })
  } catch { return false }
}

type Selection = { identity: string; source: TodoSource; items: { id: string; itemId?: string }[]; date?: string }
const DAY = /^\d{4}-\d{2}-\d{2}$/
type History = { v: 1; last: string; days: Record<string, string> }

function history(key: string): History | null {
  const raw = localStorage.getItem(key)
  if (raw === null) return null
  const data = JSON.parse(raw)
  if (data?.v !== 1 || typeof data.last !== 'string' || !TODO_ADD_KEY.test(data.last) || !data.days ||
      typeof data.days !== 'object' || Array.isArray(data.days) ||
      Object.entries(data.days).some(([k, d]) => !TODO_ADD_KEY.test(k) || typeof d !== 'string' || !DAY.test(d))) {
    throw new Error('Unreadable to-do receipt')
  }
  return data
}

const historyKey = async (scope: string, identity: string) => 'forsion_iui_todo_cloud:' + await sha256(JSON.stringify([scope, identity]))

async function requestFor(input: Selection, prior: History | null) {
  const { sessionId, callId, documentId, checklistId } = input.source
  // The server includes array order in its request digest. Canonicalize the actual POST as well as the key.
  const items = await Promise.all(input.items.map(async row => {
    if (!row.itemId) throw new Error('Missing source item')
    return { itemId: row.itemId, rowId: await todoRowId(input.identity, row.id) }
  }))
  items.sort((a, b) => a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0)
  const parts = [input.identity, documentId, checklistId, items]
  // Resolve an implicit day on the first press. Retrying tomorrow must still address yesterday's receipt.
  const set = await sha256(JSON.stringify([...parts, input.date ?? null]))
  const day = input.date ?? prior?.days[set] ?? fmtStamp(startOfDay(new Date()), true)
  const idempotencyKey = await sha256(JSON.stringify([...parts, day]))
  const request: TodoRequest = { v: 1, idempotencyKey, sessionId, callId, documentId, checklistId, items, day }
  return { request, set }
}

export async function prepareTodoAdd(scope: string, input: Selection, retryKey?: string): Promise<TodoRequest | null> {
  const key = await historyKey(scope, input.identity)
  return defaultLock()(key, async () => {
    const prior = history(key)
    const { request, set } = await requestFor(input, prior)
    // A checklist edit must not silently turn a retry of an uncertain write into a new submission.
    if (retryKey && request.idempotencyKey !== retryKey) return null
    // Keep only dates and opaque digests. Record before POST so even a lost response or reload keeps the original key.
    if (prior?.last !== request.idempotencyKey) {
      const next: History = { ...prior, v: 1, last: request.idempotencyKey, days: { ...prior?.days, [set]: request.day } }
      localStorage.setItem(key, JSON.stringify(next))
    }
    return request
  })
}

/** Replay the last press even after a checklist edit. On a new device try the current selection and local day, read-only. */
export async function todoReplayKey(scope: string, input: Selection): Promise<string | null> {
  const prior = history(await historyKey(scope, input.identity))
  if (prior) return prior.last
  if (!input.items.length || input.items.some(i => !i.itemId)) return null
  return (await requestFor(input, null)).request.idempotencyKey
}
