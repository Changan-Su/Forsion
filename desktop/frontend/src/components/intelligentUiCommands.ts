/**
 * Intelligent UI domain commands (#1086 03b): what a card's `command` action runs on this host. The card names a command
 * from the closed set in the contract (tangu-agent/src/contracts/intelligentUi.ts UI_COMMANDS); the code lives here.
 *
 * On desktop, todo.add saves checklist items as to-dos in the user's own calendar, in the same place the To-do list's quick-add input
 * writes (TodoListView addTargets / addTarget / submitDraft → createAggEvent → addAggRow), through dbStore. File destinations use an existing-only
 * CAS on a verified version: a delayed operation must never be replayed into a replacement file.
 *
 * Web and mobile use the cloud command and its receipt. All clients use todoRowId(identity, item.id), the same on every
 * device, and the pure function handed to dbStore.mutate appends only ids that are not already in the rows it is given.
 * dbStore replays that function on the latest disk data after a CAS conflict and after an external change, and calendar
 * rows sync and merge by row id, so double clicks, retries after a timeout, reloads and a second device never add a row twice.
 * This only holds within one table: the target must not drift between attempts, which is why resolution reports "could not
 * tell" instead of falling through to the next calendar when a read failed or is still running.
 *
 * Results: success only once the rows are confirmed written; 'unknown' once the write was handed over but not confirmed
 * (the caller probes before telling the user anything); 'error' only when nothing was handed over.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { CellValue, DbFile } from '@amadeus-shared/db/schema'
import { amadeus } from '../amadeus/api'
import { newRowCells } from '../amadeus/blocks/database/propertyTypes'
import { defaultDbPath, isMigrated, memberOf, readCalendarCommandConfig, readCalendarStar, useCalendarConfig } from '../amadeus/store/calendarConfigStore'
import { resolveCalendarMembers, withHumanCal, type CalMemberDb } from '../amadeus/store/calendarMembers'
import { getAggDb, type AggDb } from '../amadeus/store/dbAggregateStore'
import { dbBusy, mutateExistingDb, useDbStore } from '../amadeus/store/dbStore'
import { HUMAN_CAL } from '../amadeus/store/humanCalendarIo'
import { usePageStore } from '../amadeus/store/pageStore'
import { translate } from '../i18n'
import { accountStorageId, onAccountStorageChanged, useSessionBindings } from '../services/engine/targets'
import { currentPlatform } from '../services/platform'
import { lookupTodoAdd, probeTodoAdd, submitTodoAdd, todoCloudScope, useTodoAddSupport, type TodoFailure, type TodoSource } from '../services/todoAdd'
import { fmtStamp, startOfDay } from '../views/calendar/dateUtils'
import { pinTodoTarget, prepareTodoAdd, readTodoPin, settleTodoAdd, todoPinKey, todoReplayKey, todoRowId, type TodoPin } from './todoCommandState'

export { todoRowId }
export type UITodoItem = { id: string; label: string; itemId?: string }
export type UITodoSource = TodoSource & { cardIdentity: string }
type CommandInput = { identity: string; source?: UITodoSource; items: UITodoItem[]; date?: string; path?: string; receiptKey?: string }
export type UICommandFailure = TodoFailure | 'failed' | Blocked
export type UICommandTarget = { path: string; name: string }
export type UICommandResult =
  | { status: 'success'; added: number; kept: number; target: UICommandTarget }
  | { status: 'error'; reason: UICommandFailure; target?: UICommandTarget }
  /** The write was handed over but not confirmed in time; probe before telling the user anything. */
  | { status: 'unknown'; target?: UICommandTarget; receiptKey?: string }
export type UICommandProbe =
  | { status: 'found'; found: number; target: UICommandTarget; confirmed?: boolean } // found ≥ 1 of the asked ids
  | { status: 'none'; target: UICommandTarget } // target read OK, none of the ids there
  | { status: 'unknown'; receiptKey?: string } // could not read (no target, load failed): NOT the same as none
  | { status: 'error'; reason: UICommandFailure }

const DEFAULT_TIMEOUT_MS = 8000
const PROBE_TIMEOUT_MS = 8000
/** How long a probe waits for a queued write on the target to settle (the debounce is 500 ms). Reads only, so it never flushes. */
const PROBE_BUSY_MS = 2000
const LABEL_MAX = 200
const POLL_MS = 25
/** flushAll rounds while our ref stays busy: a write already in flight when we queued ours re-arms the timer for ours. */
const FLUSH_ROUNDS = 3
const DB_RE = /\.db$/i
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

type Blocked = 'starred' | 'unavailable' | 'merged' | 'lost'
const cloudTarget = (): UICommandTarget => ({ path: HUMAN_CAL, name: translate('humancal.name') })

async function cloudBlock(): Promise<'starred' | 'unavailable' | null> {
  const { vaultRoot, vaultRestoreFailed } = usePageStore.getState()
  if (!vaultRoot || vaultRestoreFailed) return 'unavailable'
  const star = await readCalendarStar(vaultRoot)
  if (star === undefined || usePageStore.getState().vaultRestoreFailed || vaultRoot !== usePageStore.getState().vaultRoot) return 'unavailable'
  return star !== null && star !== HUMAN_CAL ? 'starred' : null
}

export function todoCommandAvailable(sessionId?: string): boolean {
  const vault = usePageStore.getState().vaultRoot
  if (currentPlatform() === 'desktop') return !!vault
  const support = useTodoAddSupport.getState()
  const star = vault && defaultDbPath(vault, useCalendarConfig.getState().byVault)
  return !!vault && !usePageStore.getState().vaultRestoreFailed && !!sessionId && support.status === 'ready' && support.scope === todoCloudScope(sessionId) && (!star || star === HUMAN_CAL)
}

/** Older UI bundles don't pass a source call, so they can only execute the desktop command. */
export function useTodoCommandAvailable(): boolean {
  const vault = usePageStore(s => s.vaultRoot)
  return currentPlatform() === 'desktop' && !!vault
}

// A file path alone cannot distinguish a replacement. A first-write row must still be present on disk.
// The host can resolve a missing reference by basename, so always require the exact path as well.
function checkDesktopPin(pin: TodoPin | null | undefined): 'lost' | 'unavailable' | null {
  const { vaultRoot, vaultSide, files, filesPendingFor } = usePageStore.getState()
  if (pin === undefined || !vaultRoot || filesPendingFor !== null) return 'unavailable'
  if (!pin) return null
  if (pin.deleted || pin.root !== vaultRoot || pin.side !== vaultSide) return 'lost'
  if (pin.path === HUMAN_CAL) return null
  if (!files.includes(pin.path) || !pin.rows?.length) return 'lost'
  return null
}

async function verifyTable(path: string, pin: TodoPin | null): Promise<{ version: string } | 'lost' | 'unavailable'> {
  try {
    const fresh = await amadeus.readDatabase(path, path)
    if (fresh.status === 'missing' || (fresh.status === 'ok' && fresh.path !== path)) return pin ? 'lost' : 'unavailable'
    if (fresh.status !== 'ok' || !fresh.version) return 'unavailable'
    if (pin) {
      const ids = new Set(pin.rows)
      if (!fresh.data.rows.some(row => ids.has(row.id))) return 'lost'
    }
    return { version: fresh.version }
  } catch { return 'unavailable' }
}

async function desktopBlock(card: string, vault: string): Promise<Blocked | null> {
  const pin = readTodoPin(await todoPinKey(card))
  const blocked = checkDesktopPin(pin)
  if (blocked) return blocked
  if (pin && pin.path !== HUMAN_CAL) {
    const checked = await verifyTable(pin.path, pin)
    if (typeof checked === 'string') return checked
  }
  return await readCalendarCommandConfig(vault) ? null : 'unavailable'
}

/** Cards can be replayed without starting a run. Follow the same capability probe, vault and local star as the submit path. */
export function useTodoCommandAvailability(source: UITodoSource | undefined, items: UITodoItem[], identity?: string): { available: boolean; blocked?: Blocked; cloud?: boolean } {
  const vault = usePageStore(s => s.vaultRoot)
  const side = usePageStore(s => s.vaultSide)
  const failed = usePageStore(s => s.vaultRestoreFailed)
  const config = useCalendarConfig(s => vault ? s.byVault[vault] : undefined)
  const account = useSyncExternalStore(onAccountStorageChanged, accountStorageId)
  useSessionBindings(s => s.version)
  const sid = source?.sessionId
  const desktop = currentPlatform() === 'desktop'
  const files = usePageStore(s => desktop && s.filesPendingFor === null ? s.files : null)
  const scope = sid && todoCloudScope(sid)
  const ready = useTodoAddSupport(s => desktop || (!!scope && s.scope === scope && s.status === 'ready'))
  const card = source?.cardIdentity ?? identity
  // Invalidate the old answer synchronously on a vault, account or card change.
  const context = useMemo(() => ({ card, vault, desktop, ready, failed }), [card, vault, desktop, ready, failed, scope, config, side, account, files])
  const [checked, setChecked] = useState<{ context: typeof context; blocked: Blocked | null }>()
  useEffect(() => {
    if (sid && scope) void probeTodoAdd(sid)
  }, [sid, scope])
  useEffect(() => {
    if (!context.ready || !context.card || !context.vault || context.failed) return
    let gone = false
    const check = context.desktop ? desktopBlock(context.card, context.vault) : cloudBlock()
    void check.catch(() => 'unavailable' as const).then(blocked => {
      if (!gone) setChecked({ context, blocked })
    })
    return () => { gone = true }
  }, [context])
  if (checked?.context !== context) return { available: false }
  const blocked = checked.blocked ?? (!desktop && items.some(i => !i.itemId) ? 'merged' : undefined)
  return { available: !blocked && todoCommandAvailable(sid), blocked, cloud: !desktop }
}

async function addCloudTodos(input: CommandInput): Promise<UICommandResult> {
  const { source, items } = input
  const scope = source && todoCloudScope(source.sessionId)
  if (!source || !scope || !items.length || await probeTodoAdd(source.sessionId) !== 'ready') return { status: 'error', reason: 'unavailable' }
  if (items.some(i => !i.itemId)) return { status: 'error', reason: 'merged' }
  try {
    const blocked = await cloudBlock()
    if (blocked) return { status: 'error', reason: blocked }
    const request = await prepareTodoAdd(scope, { ...input, source }, input.receiptKey, cloudBlock)
    if ('pending' in request) return { status: 'unknown', receiptKey: request.pending }
    if ('blocked' in request) return { status: 'error', reason: request.blocked }
    const result = await submitTodoAdd(request, scope)
    if (result.status === 'unknown') return { status: 'unknown', receiptKey: request.idempotencyKey }
    if (result.status === 'success' || result.rejected) {
      await settleTodoAdd(scope, input.identity, request.idempotencyKey).catch(() => {})
    }
    return result.status === 'error' ? { status: 'error', reason: result.reason } : { ...result, target: cloudTarget() }
  } catch { return { status: 'error', reason: 'unavailable' } }
}

async function probeCloudTodos(input: CommandInput): Promise<UICommandProbe> {
  const { source } = input
  const scope = source && todoCloudScope(source.sessionId)
  if (!source || !scope || await probeTodoAdd(source.sessionId) !== 'ready') return { status: 'unknown' }
  try {
    const replay = input.receiptKey ? { key: input.receiptKey, pending: true } : await todoReplayKey(scope, { ...input, source })
    const key = replay?.key
    if (!key || todoCloudScope(source.sessionId) !== scope) return { status: 'unknown' }
    const receipt = await lookupTodoAdd(key)
    if (todoCloudScope(source.sessionId) !== scope) return { status: 'unknown' }
    if (receipt.status === 'error') return receipt
    if (receipt.status === 'unknown' || (receipt.status === 'none' && replay.pending)) return { status: 'unknown', receiptKey: key }
    if (receipt.status === 'success') await settleTodoAdd(scope, input.identity, key).catch(() => {})
    const target = cloudTarget()
    return receipt.status === 'none' ? { status: 'none', target } : { status: 'found', found: receipt.added + receipt.kept, target, confirmed: true }
  } catch { return { status: 'unknown' } }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Poll until cond holds or the deadline passes. Polling, not subscribing: dbBusy reads module maps that change without a store update. */
async function until(cond: () => boolean, deadline: number): Promise<boolean> {
  for (;;) {
    if (cond()) return true
    const left = deadline - Date.now()
    if (left <= 0) return false
    await sleep(Math.min(POLL_MS, left))
  }
}

/** p, or 'timeout' once the deadline passes (the timer is cleared either way). */
async function beforeDeadline<T>(p: Promise<T>, deadline: number): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), Math.max(0, deadline - Date.now())) })
  try { return await Promise.race([p, late]) } finally { clearTimeout(timer) }
}

type Resolution =
  | { kind: 'ok'; member: CalMemberDb; target: UICommandTarget; root: string; gen: number; version?: string; star: string | null }
  | { kind: 'lost' }
  | { kind: 'none' } // everything read; no writable to-do calendar
  | { kind: 'unknown' } // no vault, still loading at the deadline, a read failed, or the vault switched meanwhile

const finished = (p: string): boolean => { const st = useDbStore.getState().entries[p]?.status; return !!st && st !== 'loading' }
/** A read that failed (engine starting, IPC error) is not an answer: falling through to the next calendar would move the target. */
const readFailed = (p: string): boolean => { const e = useDbStore.getState().entries[p]; return e?.status === 'missing' && e.reason === 'unknown' }

/** The To-do list quick-add's default target, without React hooks. Keep in step with TodoListView (addTargets / addTarget):
 *  members = useCalendarMembers (withHumanCal ∘ resolveCalendarMembers over the vault's tables) → to-do sources (with a done
 *  column) → writable classic tables (not readonly, not a note view) → the starred default calendar if it is one of them, else
 *  the first. Only the hand-picked "Add to" and the list filter of an open To-do list are left out: a card has neither.
 *  Never migrates the calendar settings (the calendar views do that); before migration the resolver already reads the same way. */
async function resolveTarget(deadline: number, pin: TodoPin | null | undefined): Promise<Resolution> {
  const { vaultRoot: root, vaultSide } = usePageStore.getState()
  if (!root || pin === undefined || usePageStore.getState().vaultRestoreFailed) return { kind: 'unknown' }
  const sameVault = (): boolean => usePageStore.getState().vaultRoot === root && usePageStore.getState().vaultSide === vaultSide
  // A freshly opened vault publishes vaultRoot before its file list; members resolved before it would miss the vault's tables.
  if (!(await until(() => !sameVault() || usePageStore.getState().filesPendingFor === null, deadline)) || !sameVault()) return { kind: 'unknown' }
  const gen = useDbStore.getState().gen
  const files = usePageStore.getState().files
  const checked = checkDesktopPin(pin)
  if (checked) return { kind: checked === 'lost' ? 'lost' : 'unknown' }
  const cfg = await readCalendarCommandConfig(root).catch(() => undefined)
  if (!cfg || !sameVault()) return { kind: 'unknown' }
  const tables = files.filter((f) => DB_RE.test(f) && (!pin || pin.path === f))
  // After migration only configured members can be in the calendar; before it, any table with a date column can.
  const paths = isMigrated(root, cfg) ? tables.filter((p) => memberOf(root, cfg, p)) : tables
  const all = [HUMAN_CAL, ...paths]
  // load() skips entries that are ok or already loading and re-reads missing ones, so a calendar the engine could not
  // answer for last time gets another read here. That re-read leaves the old 'missing' entry in place until it answers, so
  // wait for the reads themselves too: deciding on the stale entry could pick another table now and this one next time.
  const reads = Promise.all(all.map((p) => useDbStore.getState().load(p, p).catch(() => undefined)))
  const live = (): boolean => sameVault() && useDbStore.getState().gen === gen
  if ((await beforeDeadline(reads, deadline)) === 'timeout') return { kind: 'unknown' }
  if (!(await until(() => !live() || all.every(finished), deadline)) || !live()) return { kind: 'unknown' }
  if (all.some(readFailed)) return { kind: 'unknown' }
  const byVault = await readCalendarCommandConfig(root).catch(() => undefined)
  if (!byVault || !live() || defaultDbPath(root, cfg) !== defaultDbPath(root, byVault)) return { kind: 'unknown' }
  const dbs = paths.map((p) => getAggDb(p)).filter((db): db is AggDb => !!db)
  const members = withHumanCal(getAggDb(HUMAN_CAL), resolveCalendarMembers(dbs, root, byVault), root)
  const targets = members.filter((m) => m.checkboxCol && !m.db.readonly && !m.db.isNoteView)
  const def = pin?.path ?? defaultDbPath(root, byVault)
  const member = targets.find((m) => m.db.path === def) ?? (def ? undefined : targets[0])
  if (!member) return { kind: pin && pin.path !== HUMAN_CAL ? 'lost' : 'none' }
  const path = member.db.path
  let version: string | undefined
  if (path !== HUMAN_CAL) {
    const verified = await beforeDeadline(verifyTable(path, pin), deadline)
    if (typeof verified === 'string') return { kind: verified === 'lost' ? 'lost' : 'unknown' }
    if (!live() || dbBusy(path) || useDbStore.getState().renaming.has(path)) return { kind: 'unknown' }
    version = verified.version
    if (version !== useDbStore.getState().entries[path]?.version) {
      await useDbStore.getState().reloadByPath(path)
      return { kind: 'unknown' }
    }
  }
  return { kind: 'ok', member, target: { path, name: member.db.name || path }, root, gen, version, star: defaultDbPath(root, byVault) }
}

/** Trim, collapse whitespace, cap at LABEL_MAX characters; drop empty labels and repeated item ids (first one wins). */
function normalizeItems(items: UITodoItem[]): UITodoItem[] {
  const seen = new Set<string>()
  const out: UITodoItem[] = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it.id !== 'string' || !it.id || seen.has(it.id)) continue
    // Model-written text going into the user's calendar: no control, zero-width or bidi-override characters (same set as the engine's sanitizers).
    const label = Array.from(String(it.label ?? '').replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, LABEL_MAX).join('').trim()
    if (!label) continue
    seen.add(it.id)
    out.push({ id: it.id, label })
  }
  return out
}

/** Wait for the write queued on ref to reach disk / the engine. dbStore exports no per-ref flush, only flushAll (which writes
 *  every table's pending edits now instead of after their debounce — harmless, it is what beforeunload does) and dbBusy(ref).
 *  Not busy alone is not proof: a vault switch (gen bump), a rename/delete clean-up or a dropped entry clears the queue without
 *  writing, and a plain reload can replace the data under pending edits. So: same gen, entry still ok, not busy, rows present. */
async function confirmWritten(ref: string, gen: number, ids: string[], deadline: number): Promise<boolean> {
  const live = (): boolean => useDbStore.getState().gen === gen && useDbStore.getState().entries[ref]?.status === 'ok'
  for (let round = 0; round < FLUSH_ROUNDS && live() && dbBusy(ref); round++) {
    // Non-strict: strict throws when any other table still has unsaved edits. A failed write keeps its edits and re-arms.
    if ((await beforeDeadline(useDbStore.getState().flushAll().catch(() => undefined), deadline)) === 'timeout') return false
  }
  // A failing write re-arms its own timer (persistInner); watch it to the deadline instead of flushing in a tight loop.
  if (!(await until(() => !live() || !dbBusy(ref), deadline)) || !live()) return false
  const have = new Set((useDbStore.getState().entries[ref]?.data?.rows ?? []).map((r) => r.id))
  return ids.every((id) => have.has(id))
}

/** path: the calendar an earlier, unconfirmed write of this card went to. A retry goes there or nowhere: row ids only dedupe
 *  within one table, so writing to a newly starred default while the first write may still land would add the rows twice. */
export async function addTodos(input: CommandInput, opts?: { timeoutMs?: number }): Promise<UICommandResult> {
  const deadline = Date.now() + (opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (input.date !== undefined && !DAY_RE.test(input.date)) return { status: 'error', reason: 'failed' }
  if (currentPlatform() !== 'desktop') return addCloudTodos(input)
  const items = normalizeItems(input.items)
  const { vaultRoot, vaultSide } = usePageStore.getState()
  const key = await todoPinKey(input.source?.cardIdentity ?? input.identity)
  if (vaultRoot !== usePageStore.getState().vaultRoot || vaultSide !== usePageStore.getState().vaultSide) return { status: 'error', reason: 'unavailable' }
  const pin = readTodoPin(key)
  const resolved = await resolveTarget(deadline, pin)
  if (resolved.kind === 'lost') return { status: 'error', reason: 'lost' }
  if (resolved.kind === 'none') return { status: 'error', reason: 'no-target' }
  if (resolved.kind === 'unknown') return { status: 'error', reason: 'unavailable' }
  const { member, target, root, gen } = resolved
  if (input.path !== undefined && input.path !== target.path) return { status: 'unknown' }
  if (!items.length) return { status: 'success', added: 0, kept: 0, target }
  const ids = await Promise.all(items.map((it) => todoRowId(input.identity, it.id)))
  const rows = items.map((it, i) => ({ id: ids[i], label: it.label }))

  // Nothing has been handed over yet: past the deadline, after a vault switch or with the table gone, stop without writing.
  const ref = member.db.path
  const current = () => Date.now() < deadline && useDbStore.getState().gen === gen &&
    usePageStore.getState().vaultRoot === root && usePageStore.getState().vaultSide === vaultSide &&
    !usePageStore.getState().vaultRestoreFailed && (ref === HUMAN_CAL || (
      useDbStore.getState().entries[ref]?.version === resolved.version && !dbBusy(ref) && !useDbStore.getState().renaming.has(ref)))
  const destination = { root, side: vaultSide, path: ref, ...(ref === HUMAN_CAL ? {} : { rows: ids }) }
  if (!await pinTodoTarget(key, destination, async () => (await readCalendarStar(root)) === resolved.star && current())) {
    return { status: 'error', reason: 'unavailable', target }
  }
  const st = useDbStore.getState()
  const entry = st.entries[ref]
  if (!current() || entry?.status !== 'ok' || !entry.data) {
    return { status: 'error', reason: 'unavailable', target }
  }
  // Same cell layout as the quick add (createAggEvent → addAggRow): the date in the member's date column, the label in the
  // first column unless that is the date column, stamps (auto number / created) last and computed inside the function.
  const day = input.date ?? fmtStamp(startOfDay(new Date()), true)
  const dateCol = member.dateCol
  const nameCol = member.db.columns[0]
  // Counted inside the function, reset on every run: its last run is the one applied to what is on disk (a CAS replay after
  // another device wrote the same rows adds nothing, and the card must not say it added them).
  let added = 0
  const append = (d: DbFile): DbFile => {
    // This check must live inside the function: dbStore replays it on the latest disk data after a CAS conflict
    // (another device may already have written these rows) and after an external change.
    const have = new Set(d.rows.map((r) => r.id))
    let out = d
    added = 0
    for (const r of rows) {
      if (have.has(r.id)) continue
      have.add(r.id)
      added++
      const cells: Record<string, CellValue> = { [dateCol]: day }
      if (nameCol && !(nameCol.id in cells)) cells[nameCol.id] = r.label
      out = { ...out, rows: [...out.rows, { id: r.id, cells: { ...cells, ...newRowCells(out) } }] }
    }
    return out
  }
  if (ref !== HUMAN_CAL) {
    const saved = await beforeDeadline(mutateExistingDb(ref, append), deadline)
    if (saved !== true) return { status: 'unknown', target }
    return { status: 'success', added, kept: rows.length - added, target }
  }
  try {
    useDbStore.getState().mutate(ref, append)
  } catch {
    return { status: 'error', reason: 'failed', target } // thrown before queueing (the table is being renamed)
  }
  return (await confirmWritten(ref, gen, ids, deadline))
    ? { status: 'success', added, kept: rows.length - added, target }
    : { status: 'unknown', target }
}

/** Reads only (never flushes or writes): how many of these items' rows the target holds. Rows still waiting in the write queue
 *  are optimistic (a timed-out add would read as saved), so a target still busy after PROBE_BUSY_MS is 'unknown'. */
/** path: the calendar an earlier write went to. Row ids only dedupe within one table, so when the default now resolves to another
 *  one (the star moved, another vault is open) the answer is unknown, never "none" about the wrong calendar. */
export async function probeTodos(input: Omit<CommandInput, 'items'> & { itemIds: string[]; items?: UITodoItem[] }): Promise<UICommandProbe> {
  if (currentPlatform() !== 'desktop') return probeCloudTodos({ ...input, items: input.items ?? [] })
  const deadline = Date.now() + PROBE_TIMEOUT_MS
  const key = await todoPinKey(input.source?.cardIdentity ?? input.identity)
  const resolved = await resolveTarget(deadline, readTodoPin(key))
  if (resolved.kind !== 'ok') return { status: 'unknown' }
  const { target, gen } = resolved
  if (input.path !== undefined && input.path !== target.path) return { status: 'unknown' }
  const ref = target.path
  const ids = new Set(await Promise.all((Array.isArray(input.itemIds) ? input.itemIds : []).map((id) => todoRowId(input.identity, String(id)))))
  const live = (): boolean => useDbStore.getState().gen === gen && useDbStore.getState().entries[ref]?.status === 'ok'
  if (!(await until(() => !live() || !dbBusy(ref), Math.min(deadline, Date.now() + PROBE_BUSY_MS))) || !live()) return { status: 'unknown' }
  const have = new Set((useDbStore.getState().entries[ref]?.data?.rows ?? []).map((r) => r.id))
  const found = [...ids].filter((id) => have.has(id)).length
  return found ? { status: 'found', found, target } : { status: 'none', target }
}
