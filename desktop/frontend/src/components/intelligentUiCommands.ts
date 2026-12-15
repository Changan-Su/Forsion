/**
 * Intelligent UI domain commands (#1086 03b): what a card's `command` action runs on this host. The card names a command
 * from the closed set in the contract (tangu-agent/src/contracts/intelligentUi.ts UI_COMMANDS); the code lives here.
 *
 * On desktop, todo.add saves checklist items as to-dos in the user's own calendar, in the same place the To-do list's quick-add input
 * writes (TodoListView addTargets / addTarget / submitDraft → createAggEvent → addAggRow), through the same dbStore write
 * path (debounce, CAS write, re-read and replay on conflict), so open calendars and to-do lists update at once.
 *
 * Web and mobile use the cloud command and its receipt. All clients use todoRowId(identity, item.id), the same on every
 * device, and the pure function handed to dbStore.mutate appends only ids that are not already in the rows it is given.
 * dbStore replays that function on the latest disk data after a CAS conflict and after an external change, and calendar
 * rows sync and merge by row id, so double clicks, retries after a timeout, reloads and a second device never add a row twice.
 * This only holds within one table: the target must not drift between attempts, which is why resolution reports "could not
 * tell" instead of falling through to the next calendar when a read failed or is still running, and why the desktop pins the
 * table of the first press (DbFile.tableId, kept across renames and moves) and never writes anywhere else afterwards.
 *
 * Results: success only once the rows are confirmed written; 'unknown' once the write was handed over but not confirmed
 * (the caller probes before telling the user anything); 'error' only when nothing was handed over.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { CellValue, DbColumn, DbFile } from '@amadeus-shared/db/schema'
import type { DbFindResult } from '@amadeus-shared/ipc'
import { amadeus } from '../amadeus/api'
import { newRowCells } from '../amadeus/blocks/database/propertyTypes'
import { defaultDbPath, isMigrated, memberOf, readCalendarStar, useCalendarConfig } from '../amadeus/store/calendarConfigStore'
import { resolveCalendarMembers, withHumanCal, type CalMemberDb } from '../amadeus/store/calendarMembers'
import { defaultLock } from '../amadeus/store/calendarSettingsSync'
import { getAggDb, isDateCol, type AggDb } from '../amadeus/store/dbAggregateStore'
import { dbBusy, pinnedWritesSupported, useDbStore, writePinnedDb, type DbEntry } from '../amadeus/store/dbStore'
import { HUMAN_CAL } from '../amadeus/store/humanCalendarIo'
import { usePageStore } from '../amadeus/store/pageStore'
import { translate } from '../i18n'
import { accountStorageId, onAccountStorageChanged, useSessionBindings } from '../services/engine/targets'
import { currentPlatform } from '../services/platform'
import { lookupTodoAdd, probeTodoAdd, submitTodoAdd, todoCloudScope, useTodoAddSupport, type TodoFailure, type TodoSource } from '../services/todoAdd'
import { fmtStamp, startOfDay } from '../views/calendar/dateUtils'
import { dropTodoPin, moveTodoPin, prepareTodoAdd, readTodoPin, settleTodoAdd, TODO_PIN_HUMAN, todoPinKey, todoReplayKey, todoRowId, writeTodoPin, type TodoPin } from './todoCommandState'

export { todoRowId }
export type UITodoItem = { id: string; label: string; itemId?: string; sourceLink?: string }
export type UITodoSource = TodoSource
type CommandInput = { identity: string; source?: UITodoSource; items: UITodoItem[]; date?: string; path?: string; receiptKey?: string }
/** gone: the calendar this card first wrote to no longer exists (desktop pin); nothing is written anywhere else. */
export type UICommandFailure = TodoFailure | 'failed' | 'gone' | Blocked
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
  | { status: 'gone' } // desktop: the pinned calendar was read as deleted (every table read, none is it)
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

type Blocked = 'starred' | 'unavailable' | 'merged'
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

/** Cards can be replayed without starting a run. Follow the same capability probe, vault and local star as the submit path. */
export function useTodoCommandAvailability(source: UITodoSource | undefined, items: UITodoItem[]): { available: boolean; blocked?: Blocked; cloud?: boolean } {
  const vault = usePageStore(s => s.vaultRoot)
  const side = usePageStore(s => s.vaultSide)
  const failed = usePageStore(s => s.vaultRestoreFailed)
  const config = useCalendarConfig(s => vault ? s.byVault[vault] : undefined)
  const account = useSyncExternalStore(onAccountStorageChanged, accountStorageId)
  useSessionBindings(s => s.version)
  const sid = source?.sessionId
  const desktop = currentPlatform() === 'desktop'
  const scope = sid && todoCloudScope(sid)
  const ready = useTodoAddSupport(s => !!scope && s.scope === scope && s.status === 'ready')
  // Invalidate an earlier star check synchronously on account or vault changes.
  const context = useMemo(() => ({ vault, ready, failed }), [vault, ready, failed, scope, config, side, account])
  const [checked, setChecked] = useState<{ context: typeof context; blocked: Blocked | null }>()
  useEffect(() => {
    if (sid && scope) void probeTodoAdd(sid)
  }, [sid, scope])
  useEffect(() => {
    if (!context.ready || !context.vault || context.failed) return
    let gone = false
    void cloudBlock().catch(() => 'unavailable' as const).then(blocked => {
      if (!gone) setChecked({ context, blocked })
    })
    return () => { gone = true }
  }, [context])
  if (desktop) return { available: !!vault }
  if (checked?.context !== context) return { available: false }
  const blocked = checked.blocked ?? (items.some(i => !i.itemId) ? 'merged' : undefined)
  return { available: !blocked && todoCommandAvailable(sid), blocked, cloud: true }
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
    if (result.status === 'success' || result.terminalKey === request.idempotencyKey) {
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
    const replay = await todoReplayKey(scope, { ...input, source }, input.receiptKey)
    const key = replay?.key
    if (!key || todoCloudScope(source.sessionId) !== scope) return { status: 'unknown' }
    const receipt = await lookupTodoAdd(key, replay.items)
    if (todoCloudScope(source.sessionId) !== scope) return { status: 'unknown' }
    if (receipt.status === 'unknown' || (receipt.status === 'none' && replay.pending)) return { status: 'unknown', receiptKey: key }
    if (receipt.status === 'success' || (receipt.status === 'error' && receipt.terminalKey === key)) {
      await settleTodoAdd(scope, input.identity, key).catch(() => {})
    }
    if (receipt.status === 'error') return { status: 'error', reason: receipt.reason }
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
  | { kind: 'ok'; member: CalMemberDb; target: UICommandTarget; root: string; gen: number }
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
async function resolveTarget(deadline: number): Promise<Resolution> {
  const root = usePageStore.getState().vaultRoot
  if (!root) return { kind: 'unknown' }
  const sameVault = (): boolean => usePageStore.getState().vaultRoot === root
  // A freshly opened vault publishes vaultRoot before its file list; members resolved before it would miss the vault's tables.
  if (!(await until(() => !sameVault() || usePageStore.getState().filesPendingFor === null, deadline)) || !sameVault()) return { kind: 'unknown' }
  const gen = useDbStore.getState().gen
  const files = usePageStore.getState().files
  const cfg = useCalendarConfig.getState().byVault
  const tables = files.filter((f) => DB_RE.test(f))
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
  const byVault = useCalendarConfig.getState().byVault
  const dbs = paths.map((p) => getAggDb(p)).filter((db): db is AggDb => !!db)
  const members = withHumanCal(getAggDb(HUMAN_CAL), resolveCalendarMembers(dbs, root, byVault), root)
  const targets = members.filter((m) => m.checkboxCol && !m.db.readonly && !m.db.isNoteView)
  const def = defaultDbPath(root, byVault)
  const member = targets.find((m) => m.db.path === def) ?? targets[0]
  if (!member) return { kind: 'none' }
  return { kind: 'ok', member, target: { path: member.db.path, name: member.db.name || member.db.path }, root, gen }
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
    const sourceLink = typeof it.sourceLink === 'string' && /^\[(?:查看原信|View original letter)\]\(forsion:\/\/open\?view=activity&letter=[a-zA-Z0-9_.:%-]{1,480}\)$/.test(it.sourceLink)
      ? it.sourceLink : undefined
    out.push({ id: it.id, label, sourceLink })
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

/** The cell layout of the quick add (createAggEvent → addAggRow): the date in the date column, the label in the first column
 *  unless that is the date column, stamps (auto number / created) last and computed inside the function. The "already there"
 *  check must live inside it: it is replayed on the latest disk data after a CAS conflict (another device may already have
 *  written these rows) and after an external change. added is counted inside and reset on every run: its last run is the one
 *  applied to what is on disk, and the card must not claim rows another device added. */
function appender(rows: { id: string; label: string; sourceLink?: string }[], day: string, dateCol: string, nameCol: DbColumn | undefined) {
  let added = 0
  const fn = (d: DbFile): DbFile => {
    added = 0
    // The columns were resolved from an earlier read. A replay runs on newer data: if its date or label column is gone (the
    // schema changed in between), write nothing; the rows are then not there, so the caller cannot confirm them.
    if (!d.columns.some((c) => c.id === dateCol) || (nameCol && !d.columns.some((c) => c.id === nameCol.id))) return d
    const have = new Set(d.rows.map((r) => r.id))
    let out = d
    for (const r of rows) {
      if (have.has(r.id)) continue
      have.add(r.id)
      added++
      const cells: Record<string, CellValue> = { [dateCol]: day }
      if (nameCol && !(nameCol.id in cells)) cells[nameCol.id] = r.label
      out = { ...out, rows: [...out.rows, { id: r.id, ...(r.sourceLink ? { body:r.sourceLink } : {}), cells: { ...cells, ...newRowCells(out) } }] }
    }
    return out
  }
  return { fn, added: () => added }
}

type Cols = { dateCol: string; nameCol?: DbColumn }

/** Through dbStore's own write path (debounce, CAS, re-read and replay on conflict), then wait for it to be confirmed. For My
 *  calendar (cannot be renamed or deleted) and for a vault table on a bridge without bound writes (online vault). */
async function appendViaStore(ref: string, gen: number, root: string, cols: Cols, rows: { id: string; label: string; sourceLink?: string }[], day: string,
  target: UICommandTarget, deadline: number, valid: () => boolean): Promise<UICommandResult> {
  // Nothing has been handed over yet: past the deadline, after a vault switch or with the table gone, stop without writing.
  const st = useDbStore.getState()
  const entry = st.entries[ref]
  if (Date.now() >= deadline || st.gen !== gen || usePageStore.getState().vaultRoot !== root || !valid() || entry?.status !== 'ok' || !entry.data) {
    return { status: 'error', reason: 'unavailable', target }
  }
  const add = appender(rows, day, cols.dateCol, cols.nameCol)
  try {
    useDbStore.getState().mutate(ref, add.fn)
  } catch {
    return { status: 'error', reason: 'failed', target } // thrown before queueing (the table is being renamed)
  }
  return (await confirmWritten(ref, gen, rows.map((r) => r.id), deadline))
    ? { status: 'success', added: add.added(), kept: rows.length - add.added(), target }
    : { status: 'unknown', target }
}

/** Account, vault and vault side a press started in (the pin key is made of them), and the dbStore generation then. */
type PinScope = { account: string | null; root: string; side: string; gen: number }
function pinScope(): PinScope | null {
  const { vaultRoot, vaultSide } = usePageStore.getState()
  return vaultRoot ? { account: accountStorageId(), root: vaultRoot, side: vaultSide, gen: useDbStore.getState().gen } : null
}
/** Still the scope the press started in? A press waits for the card lock; another account or vault meanwhile must not get
 *  its rows, nor have its table's id saved under this scope's key. */
const inScope = (scope: PinScope) => (): boolean => {
  const { vaultRoot, vaultSide } = usePageStore.getState()
  return vaultRoot === scope.root && vaultSide === scope.side && accountStorageId() === scope.account && useDbStore.getState().gen === scope.gen
}
/** This card's pin record key in a scope. */
const pinKeyIn = (scope: PinScope, identity: string): Promise<string> => todoPinKey(scope.account, scope.root, scope.side, identity)
async function pinKeyOf(identity: string): Promise<string | null> {
  const scope = pinScope()
  return scope ? pinKeyIn(scope, identity) : null
}

type Located = { kind: 'ok'; path: string; data: DbFile; gen: number } | { kind: 'gone' } | { kind: 'unknown' }
const targetOf = (loc: { path: string; data: DbFile }): UICommandTarget => ({ path: loc.path, name: loc.data.name || loc.path })

/** Read p through dbStore (load skips an entry that is already ok) and wait for that read to settle. */
async function loaded(p: string, deadline: number): Promise<DbEntry | undefined> {
  const cur = useDbStore.getState().entries[p]
  // This key already followed a move (its entry points at the new path): re-reading p would publish "missing" over that table
  // under every key it has, stranding its open views and queued edits. Leave it as it is.
  if (cur?.status === 'ok' && cur.path !== p) return cur
  if ((await beforeDeadline(useDbStore.getState().load(p, p).catch(() => undefined), deadline)) === 'timeout') return undefined
  if (!(await until(() => finished(p), deadline))) return undefined
  return useDbStore.getState().entries[p]
}
const holds = (e: DbEntry | undefined, p: string, table: string): e is DbEntry & { data: DbFile } =>
  e?.status === 'ok' && !!e.data && (table === TODO_PIN_HUMAN ? p === HUMAN_CAL : e.path === p && e.data.tableId === table)

/** Where the pinned table is now; reads only. My calendar: there, or gone when the engine says this host has none. A vault
 *  table: the last known path if it still carries the id (skipHint: not even that), else the main process looks the id up
 *  across the vault. gone only when every table there was read and none carries it; anything unread is unknown. */
async function locatePin(pin: TodoPin, deadline: number, skipHint = false): Promise<Located> {
  const root = usePageStore.getState().vaultRoot
  const gen = useDbStore.getState().gen
  const same = (): boolean => usePageStore.getState().vaultRoot === root && useDbStore.getState().gen === gen
  if (pin.table === TODO_PIN_HUMAN) {
    const e = await loaded(HUMAN_CAL, deadline)
    if (!same()) return { kind: 'unknown' }
    if (holds(e, HUMAN_CAL, pin.table)) return { kind: 'ok', path: HUMAN_CAL, data: e.data, gen }
    return e?.status === 'missing' && e.reason === 'absent' ? { kind: 'gone' } : { kind: 'unknown' }
  }
  if (!pinnedWritesSupported()) return { kind: 'unknown' }
  if (!skipHint && DB_RE.test(pin.path)) {
    // The entry under the last known path may already have followed a rename here: then look where it went.
    const moved = useDbStore.getState().entries[pin.path]
    const at = moved?.status === 'ok' && moved.path && moved.path !== pin.path ? moved.path : pin.path
    const e = await loaded(at, deadline)
    if (!same()) return { kind: 'unknown' }
    if (holds(e, at, pin.table)) return { kind: 'ok', path: at, data: e.data, gen }
  }
  const found = await beforeDeadline(amadeus.findDatabaseByTableId!(pin.table, pin.path).catch((): DbFindResult => ({ status: 'unknown' })), deadline)
  if (!same() || found === 'timeout') return { kind: 'unknown' }
  if (found.status === 'none') return { kind: 'gone' }
  if (found.status !== 'found') return { kind: 'unknown' } // ambiguous (a copy) or something could not be read
  let e = await loaded(found.path, deadline)
  // An entry already open there may predate the move (another table used to live at that path): read it once more.
  if (same() && e?.status === 'ok' && !holds(e, found.path, pin.table)) {
    await useDbStore.getState().reloadByPath(found.path)
    e = useDbStore.getState().entries[found.path]
  }
  if (!same()) return { kind: 'unknown' }
  return holds(e, found.path, pin.table) ? { kind: 'ok', path: found.path, data: e.data, gen } : { kind: 'unknown' }
}

/** The pinned table's date column: its calendar member mapping while it still is a member, else the first date / calendar
 *  date column (a "created" stamp is not one). None (or a note view) = cannot add here. */
function pinnedColumns(root: string, path: string, d: DbFile): Cols | null {
  if (d.source) return null
  const stored = path === HUMAN_CAL ? undefined : memberOf(root, useCalendarConfig.getState().byVault, path)?.dateCol
  const dateCol = (stored && d.columns.some((c) => c.id === stored) ? stored : undefined) ?? d.columns.find((c) => isDateCol(c) && c.type !== 'created')?.id
  return dateCol ? { dateCol, nameCol: d.columns[0] } : null
}

const newTableId = (): string => typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

/** Give the table an identity before anything is pinned to it: a write of its own that only sets tableId. A table that already
 *  has one keeps it, and one tagged by someone else meanwhile is adopted (writePinnedDb re-reads after a lost claim). */
async function claimTable(path: string, deadline: number, valid: () => boolean): Promise<string | null> {
  const mine = newTableId()
  // "human" is the pin of My calendar: a vault table carrying that id would send the rows there. Never adopt it.
  const r = await writePinnedDb(path, (d) => d.source || d.tableId === TODO_PIN_HUMAN ? null
    : d.tableId ? { table: d.tableId, next: d }
    : { table: mine, claim: true, next: { ...d, tableId: mine } }, deadline, valid)
  return r.status === 'ok' ? r.table : null
}

/** Add the rows to the pinned table, wherever it is now. Never to another table: gone when it is gone, unavailable when that
 *  cannot be told. A vault table is written with writePinnedDb (bound to its id, never recreated); My calendar as before. */
async function addToPin(pin: TodoPin, key: string, items: UITodoItem[], input: CommandInput, deadline: number, valid: () => boolean): Promise<UICommandResult> {
  const root = usePageStore.getState().vaultRoot
  let loc = await locatePin(pin, deadline)
  if (!valid()) return { status: 'error', reason: 'unavailable' } // the vault or account changed: nothing of this scope is here
  if (loc.kind === 'gone') return { status: 'error', reason: 'gone' }
  if (loc.kind !== 'ok' || !root) return { status: 'error', reason: 'unavailable' }
  if (pin.table !== TODO_PIN_HUMAN) moveTodoPin(key, pin, loc.path)
  let target = targetOf(loc)
  if (!items.length) return { status: 'success', added: 0, kept: 0, target }
  const ids = await Promise.all(items.map((it) => todoRowId(input.identity, it.id)))
  const rows = items.map((it, i) => ({ id: ids[i], label: it.label, sourceLink:it.sourceLink }))
  const day = input.date ?? fmtStamp(startOfDay(new Date()), true)
  if (pin.table === TODO_PIN_HUMAN) {
    const cols = pinnedColumns(root, HUMAN_CAL, loc.data)
    return cols ? appendViaStore(HUMAN_CAL, loc.gen, root, cols, rows, day, target, deadline, valid) : { status: 'error', reason: 'unavailable', target }
  }
  for (let round = 0; ; round++) {
    const cols = pinnedColumns(root, loc.path, loc.data)
    if (!cols) return { status: 'error', reason: 'unavailable', target }
    const add = appender(rows, day, cols.dateCol, cols.nameCol)
    const r = await writePinnedDb(loc.path, (d) => d.tableId === pin.table && !d.source ? { table: pin.table, next: add.fn(d) } : null, deadline, valid)
    if (r.status === 'ok') {
      // Committed, but are the rows in it? The append writes nothing when its columns are gone from the data it ran on.
      const have = new Set(r.data.rows.map((row) => row.id))
      return rows.every((row) => have.has(row.id)) ? { status: 'success', added: add.added(), kept: rows.length - add.added(), target } : { status: 'unknown', target }
    }
    if (r.status === 'unknown') return { status: 'unknown', target }
    if ((r.status !== 'missing' && r.status !== 'mismatch') || round) return { status: 'error', reason: 'unavailable', target }
    // Renamed, moved, replaced or deleted since it was located: look the id up once more in the main process. What this window
    // holds for the old path is left to the rename / delete broadcast (re-reading it now would mark the table missing before
    // that broadcast can move its open views and queued edits to the new path).
    const again = await locatePin(pin, deadline, true)
    if (!valid()) return { status: 'error', reason: 'unavailable', target }
    if (again.kind === 'gone') return { status: 'error', reason: 'gone' }
    if (again.kind !== 'ok') return { status: 'error', reason: 'unavailable', target }
    loc = again
    moveTodoPin(key, pin, loc.path)
    target = targetOf(loc)
  }
}

/** Under the card's lock. First press: resolve the default as the To-do list does, tag the table, save the pin, then write. */
async function addLocked(input: CommandInput, key: string, deadline: number, valid: () => boolean): Promise<UICommandResult> {
  // The lock may have been waited for: the account or vault the key was made for may be gone by now.
  if (!valid()) return { status: 'error', reason: 'unavailable' }
  const items = normalizeItems(input.items)
  let pin: TodoPin | null
  try { pin = readTodoPin(key) } catch { return { status: 'error', reason: 'unavailable' } } // never written over
  if (pin) return addToPin(pin, key, items, input, deadline, valid) // the pin decides; a path the card kept from an unknown is moot
  const resolved = await resolveTarget(deadline)
  if (!valid()) return { status: 'error', reason: 'unavailable' }
  if (resolved.kind === 'none') return { status: 'error', reason: 'no-target' }
  if (resolved.kind === 'unknown') return { status: 'error', reason: 'unavailable' }
  const { member, target, root, gen } = resolved
  if (input.path !== undefined && input.path !== target.path) return { status: 'unknown' }
  if (!items.length) return { status: 'success', added: 0, kept: 0, target }
  const ref = member.db.path
  if (ref !== HUMAN_CAL && !pinnedWritesSupported()) {
    // A bridge without bound writes (online vault): no pin; the To-do list's own write, as before pins existed.
    const ids = await Promise.all(items.map((it) => todoRowId(input.identity, it.id)))
    const rows = items.map((it, i) => ({ id: ids[i], label: it.label, sourceLink:it.sourceLink }))
    const day = input.date ?? fmtStamp(startOfDay(new Date()), true)
    return appendViaStore(ref, gen, root, { dateCol: member.dateCol, nameCol: member.db.columns[0] }, rows, day, target, deadline, valid)
  }
  // Order: tag the table (a write of only its id) → save the pin → write the rows. A pin is never saved without an identity
  // in the file, and no row is written before the pin is saved.
  const table = ref === HUMAN_CAL ? TODO_PIN_HUMAN : await claimTable(ref, deadline, valid)
  if (!table || !valid()) return { status: 'error', reason: 'unavailable', target }
  const fresh: TodoPin = { v: 1, table, path: ref }
  try { writeTodoPin(key, fresh) } catch { return { status: 'error', reason: 'unavailable', target } }
  const result = await addToPin(fresh, key, items, input, deadline, valid)
  if (result.status === 'error') dropTodoPin(key, fresh) // nothing was handed over: as if never pressed
  return result
}

/** Desktop: the first press pins the calendar it writes to (see TodoPin); later presses write there or nowhere. Row ids only
 *  dedupe within one table, so a retry must never land in a newly starred default while the first write may still land. */
export async function addTodos(input: CommandInput, opts?: { timeoutMs?: number }): Promise<UICommandResult> {
  const deadline = Date.now() + (opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  if (input.date !== undefined && !DAY_RE.test(input.date)) return { status: 'error', reason: 'failed' }
  if (currentPlatform() !== 'desktop') return addCloudTodos(input)
  const scope = pinScope()
  if (!scope) return { status: 'error', reason: 'unavailable' }
  const key = await pinKeyIn(scope, input.identity)
  // One press per card at a time, across windows (the lock prepareTodoAdd uses): a double click or a second window never
  // pins two tables, and the pin is read, created and used together. Every step re-checks the scope the key was made in.
  return defaultLock()(key, () => addLocked(input, key, deadline, inScope(scope)))
}

/** Reads only (never flushes or writes, never tags a table): how many of these items' rows the target holds. Rows still waiting
 *  in the write queue are optimistic (a timed-out add would read as saved), so a target still busy after PROBE_BUSY_MS is
 *  'unknown'. With a pin: the pinned table wherever it is now, or gone. Without one, the default as the press would resolve it;
 *  path (an earlier write went there) other than that is unknown, never "none" about the wrong calendar. */
export async function probeTodos(input: Omit<CommandInput, 'items'> & { itemIds: string[]; items?: UITodoItem[] }): Promise<UICommandProbe> {
  if (currentPlatform() !== 'desktop') return probeCloudTodos({ ...input, items: input.items ?? [] })
  const deadline = Date.now() + PROBE_TIMEOUT_MS
  const key = await pinKeyOf(input.identity)
  let pin: TodoPin | null = null
  if (key) {
    try { pin = readTodoPin(key) } catch { return { status: 'error', reason: 'unavailable' } }
  }
  let ref: string, gen: number, target: UICommandTarget
  if (pin) {
    const loc = await locatePin(pin, deadline)
    if (loc.kind === 'gone') return { status: 'gone' }
    if (loc.kind !== 'ok') return { status: 'unknown' }
    ;({ path: ref, gen } = loc)
    target = targetOf(loc)
  } else {
    const resolved = await resolveTarget(deadline)
    if (resolved.kind !== 'ok') return { status: 'unknown' }
    if (input.path !== undefined && input.path !== resolved.target.path) return { status: 'unknown' }
    ;({ target, gen } = resolved)
    ref = target.path
  }
  const table = pin?.table
  const ids = new Set(await Promise.all((Array.isArray(input.itemIds) ? input.itemIds : []).map((id) => todoRowId(input.identity, String(id)))))
  const live = (): boolean => {
    const e = useDbStore.getState().entries[ref]
    return useDbStore.getState().gen === gen && e?.status === 'ok' && (!table || holds(e, ref, table))
  }
  if (!(await until(() => !live() || !dbBusy(ref), Math.min(deadline, Date.now() + PROBE_BUSY_MS))) || !live()) return { status: 'unknown' }
  const have = new Set((useDbStore.getState().entries[ref]?.data?.rows ?? []).map((r) => r.id))
  const found = [...ids].filter((id) => have.has(id)).length
  return found ? { status: 'found', found, target } : { status: 'none', target }
}
