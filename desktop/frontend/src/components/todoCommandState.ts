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

type Selection = { identity: string; source: TodoSource; items: { id: string; itemId?: string }[]; date?: string }
const DAY = /^\d{4}-\d{2}-\d{2}$/
type History = { v: 1; last: string; days: Record<string, string>; pending?: TodoRequest | null }

function history(key: string): History | null {
  const raw = localStorage.getItem(key)
  if (raw === null) return null
  const data = JSON.parse(raw)
  if (data?.v !== 1 || typeof data.last !== 'string' || !TODO_ADD_KEY.test(data.last) || !data.days ||
      typeof data.days !== 'object' || Array.isArray(data.days) ||
      Object.entries(data.days).some(([k, d]) => !TODO_ADD_KEY.test(k) || typeof d !== 'string' || !DAY.test(d))) {
    throw new Error('Unreadable to-do receipt')
  }
  if (data.pending != null && (data.pending.v !== 1 || data.pending.idempotencyKey !== data.last ||
      !DAY.test(data.pending.day) || !Array.isArray(data.pending.items))) throw new Error('Unreadable pending request')
  return data
}

const historyKey = async (scope: string, identity: string) => 'forsion_iui_todo_cloud:' + await sha256(JSON.stringify([scope, identity]))

async function orderedItems(input: Selection) {
  // The server includes array order in its request digest. Canonicalize the actual POST as well as the key.
  const items = await Promise.all(input.items.map(async row => {
    if (!row.itemId) throw new Error('Missing source item')
    return { itemId: row.itemId, rowId: await todoRowId(input.identity, row.id) }
  }))
  items.sort((a, b) => a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0)
  return items
}

async function requestFor(input: Selection, prior: History | null, items: TodoRequest['items']) {
  const { sessionId, callId, documentId, checklistId } = input.source
  const parts = [input.identity, documentId, checklistId, items]
  // Resolve an implicit day on the first press. Retrying tomorrow must still address yesterday's receipt.
  const set = await sha256(JSON.stringify([...parts, input.date ?? null]))
  const day = input.date ?? prior?.days[set] ?? fmtStamp(startOfDay(new Date()), true)
  const idempotencyKey = await sha256(JSON.stringify([...parts, day]))
  const request: TodoRequest = { v: 1, idempotencyKey, sessionId, callId, documentId, checklistId, items, day }
  return { request, set }
}

type Preflight = 'starred' | 'unavailable'
export async function prepareTodoAdd(scope: string, input: Selection, retryKey: string | undefined,
  check: () => Promise<Preflight | null>): Promise<TodoRequest | { pending: string } | { blocked: Preflight }> {
  const key = await historyKey(scope, input.identity)
  return defaultLock()(key, async () => {
    const prior = history(key)
    // Older records have no pending field. A missing receipt cannot clear those either.
    const pending = prior && prior.pending !== null ? prior.last : retryKey
    const items = await orderedItems(input)
    if (prior?.pending && JSON.stringify(prior.pending.items) !== JSON.stringify(items)) return { pending: prior.last }
    const { request, set } = await requestFor(input, prior, items)
    if (pending && (request.idempotencyKey !== pending ||
        (prior?.pending && JSON.stringify(prior.pending) !== JSON.stringify(request)))) return { pending }
    const blocked = await check()
    if (blocked) return { blocked }
    // Save only identifiers and the resolved day. Reconstruct and compare the entire body before retrying.
    if (!prior?.pending) {
      const next: History = { ...prior, v: 1, last: request.idempotencyKey, pending: request, days: { ...prior?.days, [set]: request.day } }
      localStorage.setItem(key, JSON.stringify(next))
    }
    return request
  })
}

/** An older response must never unlock a newer selection. A failed local update leaves the lock intact. */
export async function settleTodoAdd(scope: string, identity: string, receiptKey: string): Promise<void> {
  const key = await historyKey(scope, identity)
  await defaultLock()(key, async () => {
    const prior = history(key)
    if (prior?.last === receiptKey && prior.pending !== null) localStorage.setItem(key, JSON.stringify({ ...prior, pending: null }))
  })
}

/** On a new device try the current selection and local day, read-only. */
export async function todoReplayKey(scope: string, input: Selection, receiptKey?: string): Promise<{ key: string; pending: boolean; items?: TodoRequest['items'] } | null> {
  const prior = history(await historyKey(scope, input.identity))
  if (receiptKey && receiptKey !== prior?.last) return { key: receiptKey, pending: true }
  if (prior) return { key: prior.last, pending: prior.pending !== null, items: prior.pending?.items }
  if (!input.items.length || input.items.some(i => !i.itemId)) return null
  const items = await orderedItems(input)
  return { key: (await requestFor(input, null, items)).request.idempotencyKey, pending: false, items }
}

/** Desktop: the calendar a card's to-dos went to on its first press (#1086), so reloads, a moved star, renames and moves keep
 *  writing to that one table. table = DbFile.tableId of a vault table, or 'human' for My calendar (human://CALENDAR.db, which
 *  cannot be renamed or deleted). path = where it was last seen: a hint only, the table id decides. No tombstone is kept: every
 *  press and check decides again, so a table restored from the trash works again. */
export type TodoPin = { v: 1; table: string; path: string }
export const TODO_PIN_HUMAN = 'human'

/** Per account, vault, vault side and card action; the card text never goes into the key. */
export const todoPinKey = async (account: string | null, root: string, side: string, identity: string): Promise<string> =>
  'forsion_iui_todo_pin:' + await sha256(JSON.stringify([account, root, side, identity]))

/** null = no pin yet. Throws when the record cannot be read (bad JSON, a version this build does not know): the caller treats
 *  that as unavailable and never writes over it. */
export function readTodoPin(key: string): TodoPin | null {
  const raw = localStorage.getItem(key)
  if (raw === null) return null
  const data = JSON.parse(raw)
  if (data?.v !== 1 || typeof data.table !== 'string' || !data.table || typeof data.path !== 'string') throw new Error('Unreadable to-do target pin')
  return data as TodoPin
}

export function writeTodoPin(key: string, pin: TodoPin): void {
  localStorage.setItem(key, JSON.stringify(pin))
}

/** Remember where the pinned table is now. Only over a record that still reads as the same table. */
export function moveTodoPin(key: string, pin: TodoPin, path: string): void {
  try {
    const cur = readTodoPin(key)
    if (cur?.table === pin.table && cur.path !== path) writeTodoPin(key, { ...cur, path })
  } catch { /* unreadable: leave it alone */ }
}

/** Undo a pin this press created when nothing was handed over, only if the record is still the one it wrote. */
export function dropTodoPin(key: string, pin: TodoPin): void {
  try {
    const cur = readTodoPin(key)
    if (cur && cur.table === pin.table) localStorage.removeItem(key) // the path hint may have moved during the press
  } catch { /* unreadable: leave it alone */ }
}
