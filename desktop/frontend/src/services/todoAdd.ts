/** The cloud calendar command. Capability discovery and receipt lookup are safe during transcript replay. */
import { create } from 'zustand'
import { accountStorageId, engineFetch, homeTarget, refForSession } from './engine/targets'
import { currentPlatform } from './platform'

const ENDPOINT = '/agent/human/CALENDAR.db/todo-add'
export const TODO_ADD_KEY = /^[0-9a-f]{64}$/
const TIMEOUT = { timeoutMs: 8000 }
const GET = { method: 'GET', cache: 'no-store' } as const

// A device-bound session doesn't live on the cloud endpoint, even when viewed on a phone.
export function todoCloudScope(sessionId?: string): string | null {
  if (currentPlatform() === 'desktop' || homeTarget().via !== 'cloud' ||
      (sessionId !== undefined && (!sessionId || refForSession(sessionId).kind !== 'home'))) return null
  try { return JSON.stringify([homeTarget().base, accountStorageId()]) } catch { return null }
}

type Support = 'ready' | 'absent' | 'unknown'
type Discovery = { scope: string | null; status: Support; retryAt: number }
export const useTodoAddSupport = create<Discovery>(() => ({ scope: null, status: 'unknown', retryAt: 0 }))
let pending: { scope: string; result: Promise<Support> } | undefined

async function discover(): Promise<Support> {
  try {
    const r = await engineFetch(homeTarget(), ENDPOINT + '/capabilities', GET, { timeoutMs: 2500 })
    if (r.status === 404) return 'absent'
    if (!r.ok) return 'unknown'
    const body = await r.json()
    return body?.v === 1 && body.ready === true && Array.isArray(body.commands) && body.commands.includes('todo.add')
      && Array.isArray(body.targets) && body.targets.includes('human') ? 'ready' : 'unknown'
  } catch { return 'unknown' }
}

/** Share the in-flight request across runs and cards. Recheck transient failures on a later demand. */
export async function probeTodoAdd(sessionId?: string): Promise<Support> {
  const scope = todoCloudScope(sessionId)
  if (!scope || !globalThis.crypto?.subtle) return 'unknown'
  const cached = useTodoAddSupport.getState()
  if (cached.scope === scope && Date.now() < cached.retryAt) return cached.status
  if (pending?.scope !== scope) {
    const result = discover().then(status => {
      if (pending?.result === result) {
        pending = undefined
        useTodoAddSupport.setState({ scope, status, retryAt: status === 'unknown' ? Date.now() + 30_000 : Infinity })
      }
      return status
    })
    pending = { scope, result }
  }
  const status = await pending.result
  return todoCloudScope(sessionId) === scope ? status : 'unknown'
}

export type TodoSource = { sessionId: string; callId: string; documentId: string; checklistId: string }
export type TodoRequest = TodoSource & {
  v: 1; idempotencyKey: string; day: string; items: { itemId: string; rowId: string }[]
}
export type TodoFailure = 'no-target' | 'conflict' | 'invalid' | 'not-found' | 'too-large' | 'ambiguous' | 'denied' | 'busy' | 'unavailable'
type Outcome =
  | { status: 'success'; added: number; kept: number }
  | { status: 'error'; reason: TodoFailure; terminalKey?: string }
  | { status: 'unknown' }
type Receipt = Outcome | { status: 'none' }

type Reply = { status?: unknown; reason?: unknown; error?: unknown; added?: unknown; kept?: unknown; rowIds?: unknown }

function failure(code: number, body: Reply | null): Extract<Outcome, { status: 'error' }> {
  const reason = body?.status === 'no-target' || body?.reason === 'no-target' || body?.error === 'IUI_NO_TARGET' ? 'no-target'
    : code === 409 ? 'conflict' : code === 404 ? 'not-found'
    : code === 413 || body?.error === 'HUMAN_CALENDAR_TOO_LARGE' ? 'too-large'
    : code === 401 || code === 403 ? 'denied' : code === 503 || code === 429 ? 'busy'
    : body?.error === 'HUMAN_CALENDAR_CORRUPT' ? 'unavailable'
    : body?.error === 'IUI_CALL_AMBIGUOUS' ? 'ambiguous' : 'invalid'
  return { status: 'error', reason }
}

function outcome(body: Reply | null, expected?: TodoRequest['items']): Outcome {
  if (body?.status === 'error' || body?.status === 'no-target') return failure(422, body)
  if (body?.status !== 'success') return { status: 'unknown' }
  const { added, kept, rowIds } = body
  if (typeof added !== 'number' || !Number.isSafeInteger(added) || added < 0 ||
      typeof kept !== 'number' || !Number.isSafeInteger(kept) || kept < 0 ||
      !Array.isArray(rowIds) || !rowIds.length || rowIds.length !== added + kept || new Set(rowIds).size !== rowIds.length ||
      !rowIds.every(id => typeof id === 'string' && /^iui-[0-9a-f]{20}$/.test(id)) ||
      (expected && (expected.length !== rowIds.length || expected.some((item, i) => item.rowId !== rowIds[i])))) return { status: 'unknown' }
  return { status: 'success', added, kept }
}

export async function lookupTodoAdd(key: string, expected?: TodoRequest['items']): Promise<Receipt> {
  if (!TODO_ADD_KEY.test(key)) return { status: 'unknown' }
  try {
    const r = await engineFetch(homeTarget(), ENDPOINT + '/' + key, GET, TIMEOUT)
    const body = await r.json()
    if (r.status === 404 && body?.status === 'none') return { status: 'none' }
    if (r.ok && (body?.status === 'done' || body?.status === 'error')) {
      const result = outcome(body.result, expected)
      if (body.status === 'done' && result.status === 'success') return result
      // Only a terminal entry in this key's ledger proves that no write landed.
      if (body.status === 'error' && result.status === 'error') return { ...result, terminalKey: key }
    }
  } catch { /* an unreadable receipt cannot disprove a write */ }
  return { status: 'unknown' }
}

/** A missing receipt immediately after a timeout does not rule out an in-flight write. Never retry a POST here. */
export async function submitTodoAdd(request: TodoRequest, scope: string): Promise<Outcome> {
  const live = () => todoCloudScope(request.sessionId) === scope
  if (!live()) return { status: 'unknown' }
  try {
    const r = await engineFetch(homeTarget(), ENDPOINT, { method: 'POST', body: JSON.stringify(request) }, TIMEOUT)
    const body = await r.json().catch(() => null)
    if (!live()) return { status: 'unknown' }
    // A rejected retry (including 429) says nothing about an earlier POST still in flight.
    if (r.status === 503 || (r.status >= 400 && r.status < 500 && !(r.status === 404 && body?.status === 'none'))) return failure(r.status, body)
    if (r.ok) {
      const result = outcome(body, request.items)
      if (result.status !== 'unknown') return result
    }
  } catch { /* lost response: look up this exact request once */ }
  if (!live()) return { status: 'unknown' }
  const receipt = await lookupTodoAdd(request.idempotencyKey, request.items)
  return live() && receipt.status !== 'none' ? receipt : { status: 'unknown' }
}
