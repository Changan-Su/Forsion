/** 同一文件的嵌入和独立视图共享条目。更新先显示，500ms 后按文件身份串行保存。 */
import { create } from 'zustand'
import { fileReferenceKey, newFileIdentity, publishFileEntry, refreshCachedFiles } from './fileIdentity'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { DbWriteCasResult } from '@amadeus-shared/ipc'
import { stampUpdatedRows } from '@amadeus-shared/db/stamp'
import { amadeus } from '../api'
import { kickAutomation } from './automationKick'
import { HUMAN_CAL, readHumanCal, writeHumanCalCas, type HumanCalMissingReason } from './humanCalendarIo'
import { onNotePathGone, usePageStore } from './pageStore'
import { registerMessages, translate } from '../../i18n'
import { notifyApp, useNotifications } from '../../stores/notificationStore'
import { registerQuitSave } from '../../views/openMdEditors'
import { accountStorageId, onAccountStorageChanged, watchCloudLogin } from '../../services/engine/targets'
import { DB_DRAFT_PREFIX, discard, memory, sameScope, sameTable, saveDraft, settle, type Backup, type DbDraft, type DbScope } from './dbDrafts'
import { DraftRecovery } from './dbDraftRecovery'

registerMessages({
  'dbstore.unsaved': { zh: '「{name}」的改动还没存上，正在重试。', en: 'Changes to “{name}” aren’t saved yet. Retrying.' },
  'dbstore.unconfirmed': { zh: '「{name}」的改动还没存上，请重试。', en: 'Changes to “{name}” aren’t saved yet. Please try again.' },
  'dbstore.renamePending': { zh: '多维表正在重命名，请稍后再试。', en: 'The database is being renamed. Try again in a moment.' },
  'dbstore.vaultChanged': { zh: '智库已切换，请在原智库里重命名。', en: 'The vault has changed. Rename the database in its original vault.' },
})

export interface DbEntry {
  identity?: string
  status: 'loading' | 'ok' | 'missing' | 'corrupt'
  /** ok/corrupt 时为解析出的 vault 相对路径(写回/reveal 用)。 */
  path: string | null
  data: DbFile | null
  /** 在线表最后一次确认的云端内容。data 是包含所有待写编辑的整表。 */
  base?: DbFile
  message?: string
  /** unknown 表示读取失败，absent 表示宿主确认没有默认日历。普通文件缺失时不带 reason。 */
  reason?: HumanCalMissingReason
  /** 同一批改动从首次保存失败起满三秒仍未写入。 */
  saveFailed?: boolean
  /** 读到这份数据时的磁盘票据(宿主支持比对交换写才有;见 ipc.ts DbReadResult.version)。 */
  version?: string
  /** 文件缺失、损坏或表编号不符时，写入前须按当前路径确认目标。暂时读不到时保留改动，定时重读。 */
  needsRefresh?: boolean
}

interface DbStoreState {
  renaming: ReadonlySet<string>
  entries: Record<string, DbEntry>
  /** 切库后重新加载已挂载的视图，旧库的读写结果作废。 */
  gen: number
  /** 幂等加载:已 ok 的 ref 跳过(多个嵌入共用一次载入)。 */
  load(pagePath: string, ref: string): Promise<void>
  /** 强制重读(missing/corrupt 态「重试」)。 */
  reload(pagePath: string, ref: string, reuse?: boolean): Promise<boolean>
  /** 外部改了某 vault 相对路径的 .db(如 agent 直连磁盘)→ 重读所有解析到该路径的已载条目。 */
  reloadByPath(dbPath: string): Promise<void>
  /** 纯函数换 data + 防抖写穿;非 ok 态 no-op(损坏文件绝不回写)。 */
  mutate(ref: string, fn: (d: DbFile) => DbFile): void
  /** 严格冲刷拦住待写和待核实记录。账号切换允许停放已留底的在线表。 */
  flushAll(strict?: boolean, retainOnline?: boolean): Promise<void>
  /** 改名后解除绑定，在线改动留底，不再写回旧路径。 */
  dropByPath(dbPath: string): void
}

const identityOf = (ref: string): string => useDbStore.getState().entries[ref]?.identity ?? ref
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const SAVE_DELAY = 500

type DbOperation = (data: DbFile) => DbFile
// ops 只用于普通拒写。接手留底或写入抛错后整表结算，直到待写清空。
interface Pending { ops?: DbOperation[]; sent?: DbFile; backup?: Backup; refresh?: boolean }
const pending = new Map<string, Pending>()
const failures = new Map<string, { timer: ReturnType<typeof setTimeout>; notice?: string | null }>()
const inFlight = new Map<string, Promise<void>>()
// 绑定表的写也占用 inFlight，但它自己会重读，读操作只等普通保存。
const saving = new Map<string, Promise<void>>()
const savedAt = new Map<string, number>()
let saveSeq = 0
const entryOf = (ref: string) => useDbStore.getState().entries[ref]
let mounted: DbScope | null = null
let recovery: DraftRecovery
let sameLogin = () => true

function stopTimer(ref: string) {
  clearTimeout(saveTimers.get(ref))
  saveTimers.delete(ref)
}

export function retryDbSave(ref: string): void {
  ref = identityOf(ref)
  if (!pending.has(ref) || inFlight.has(ref)) return
  stopTimer(ref)
  void persist(ref)
}

function showSaveWarning(ref: string): void {
  const failure = failures.get(ref), entry = entryOf(ref)
  if (!failure || !entry?.data || !pending.has(ref) || (entry.base && !sameLogin())) return
  if (!entry.saveFailed) set0(ref, cur => ({ ...cur, saveFailed: true }))
  failure.notice = notifyApp({
    text: memory.has(pending.get(ref)?.backup?.key ?? '') ? translate('dbstore.noBackup') :
      translate(entry.needsRefresh ? 'dbstore.unconfirmed' : 'dbstore.unsaved', { name: entry.data.name || entry.path }),
    level: 'warning', sticky: true, dedupeKey: `db-save:${ref}`, replace: true, inAppOnly: true,
    action: { label: translate('common.retry'), run: () => { showSaveWarning(ref); retryDbSave(ref) } },
  })
}

function warn(ref: string) {
  if (!failures.has(ref)) failures.set(ref, { timer: setTimeout(() => showSaveWarning(ref), 3000) })
}

function clearSaveWarning(ref: string): void {
  const failure = failures.get(ref)
  if (!failure) return
  failures.delete(ref)
  clearTimeout(failure.timer)
  if (failure.notice) useNotifications.getState().dismiss(failure.notice)
  if (entryOf(ref)?.saveFailed) set0(ref, cur => ({ ...cur, saveFailed: false }))
}

function retain(ref: string, entry = entryOf(ref)): boolean {
  const q = pending.get(ref)
  if (!mounted || !q || !entry?.path || !entry.base || !entry.data) return false
  const unsafe = q.backup && memory.has(q.backup.key)
  q.backup = saveDraft(mounted, recovery.owner, entry.path, { base: entry.base, mine: entry.data, sent: q.sent }, q.backup)
  const saved = !memory.has(q.backup.key)
  if (!saved && (!unsafe || !failures.has(ref))) { warn(ref); showSaveWarning(ref) }
  if (saved && unsafe) showSaveWarning(ref)
  return saved
}

function retainPending(): boolean {
  let ok = true
  for (const ref of pending.keys()) if (!retain(ref)) ok = false
  return ok
}

function cancelOps(ref: string, previous = entryOf(ref)) {
  if (!pending.has(ref)) return
  retain(ref, previous)
  pending.delete(ref)
  stopTimer(ref)
  clearSaveWarning(ref)
}

function confirmed(ref: string) {
  discard(pending.get(ref)?.backup)
  pending.delete(ref)
  stopTimer(ref)
  clearSaveWarning(ref)
  quitSaveChanged()
}

const quitSaveChanged = registerQuitSave({
  unsaved: () => !!(pending.size || inFlight.size || recovery?.busy || memory.size),
  save: async () => {
    if (mounted) retainPending()
    const flush = useDbStore.getState().flushAll().then(() => Promise.allSettled(inFlight.values()))
    if (!mounted) { await flush; return }
    const calendar = inFlight.get(identityOf(HUMAN_CAL))
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>(done => { timer = setTimeout(done, SAVE_DELAY) })
    try { await Promise.all([calendar, Promise.race([flush, timeout])]) }
    finally { clearTimeout(timer); retainPending() }
  },
})

const MAX_CAS_RETRY = 3
interface SaveAttempt { ref: string; unconfirmedPath?: string; saved?: boolean }

function persist(ref: string): Promise<void> {
  ref = identityOf(ref)
  const current = inFlight.get(ref)
  if (current) return current
  const q = pending.get(ref)
  if (!q) return Promise.resolve()
  const save: SaveAttempt = { ref }
  const running = persistInner(save, q).finally(() => {
    if (saving.get(ref) !== running) return
    inFlight.delete(ref)
    saving.delete(ref)
    savedAt.set(ref, ++saveSeq)
    quitSaveChanged()
    if (pending.get(ref) !== q) return
    const e = entryOf(ref)
    if (!save.saved) warn(ref)
    if (e?.base) {
      retain(ref)
      if (!sameLogin()) return
    }
    if (e?.needsRefresh && e.path === save.unconfirmedPath) return
    if (!saveTimers.has(ref)) arm(ref, e?.saveFailed ? 3000 : SAVE_DELAY)
  })
  inFlight.set(ref, running)
  saving.set(ref, running)
  quitSaveChanged()
  return running
}

async function persistInner(save: SaveAttempt, q: Pending) {
  const { ref } = save
  for (let attempt = 0; attempt <= MAX_CAS_RETRY; attempt++) {
    let e = entryOf(ref)
    if (!e?.path || (e.base && !sameLogin())) return
    if (attempt || e.needsRefresh || q.sent || q.refresh) {
      const path = e.path
      if (!await readEntry(path, path, false, save)) return
      e = entryOf(ref)
      if (e?.path !== path || e.needsRefresh) return
    }
    if (pending.get(ref) !== q || !e.data || !e.path || e.status !== 'ok' || (e.base && !sameLogin())) return
    const count = q.ops?.length ?? 0
    let timer: ReturnType<typeof setTimeout> | undefined
    if (e.base) {
      q.sent = e.data
      timer = setTimeout(() => { if (pending.get(ref) === q) retain(ref) }, 1000)
    }
    try {
      // 缺少比对交换写口或版本票据时走普通写。默认日历始终由引擎核对版本。
      const r = e.path === HUMAN_CAL || ref === HUMAN_CAL ? await writeHumanCalCas(e.data, e.version ?? '') :
        amadeus.writeDatabaseCas && e.version ? await amadeus.writeDatabaseCas(e.path, e.data, e.version) :
          await amadeus.writeDatabase(e.path, e.data)
      if (pending.get(ref) !== q) return
      q.sent = undefined
      if (r && !r.ok) { q.refresh = !q.ops; continue }
      save.saved = true
      q.ops?.splice(0, count)
      if (q.ops ? !q.ops.length : entryOf(ref)?.data === e.data) confirmed(ref)
      else clearSaveWarning(ref)
      if (e.base || r) set0(ref, cur => ({ ...cur, base: e.base && e.data!, version: r ? r.version : cur.version }))
      if (r) kickAutomation()
      return
    } catch {
      if (q.sent) q.ops = undefined
      return
    } finally { clearTimeout(timer) }
  }
}

export const dbBusy = (ref: string): boolean => { const key = identityOf(ref); return pending.has(key) || inFlight.has(key) }

/** What a table-bound write wants to do with the data now on disk: the table it is bound to, whether it may tag a table
 *  that has no tableId yet (claim), and the new data (=== d: nothing left to write). null: this is not the table any more. */
export type PinnedPlan = (d: DbFile) => { table: string; claim?: boolean; next: DbFile } | null
export type PinnedWriteResult =
  /** Committed at this path (wrote: false = nothing was left to write). table = the id the file carries now; data = what is
   *  on disk now as far as this write knows (the body it committed, or the data it found nothing to change in). */
  | { status: 'ok'; table: string; wrote: boolean; data: DbFile }
  /** Not this table at this path (any more): nothing written. */
  | { status: 'missing' | 'mismatch' | 'unreadable' }
  /** Nothing written: never handed over (busy, deadline, read failed) or every attempt was refused on its version. */
  | { status: 'failed' }
  /** A write was handed over and its outcome is not known (it threw, or was still running at the deadline). */
  | { status: 'unknown' }

const PINNED_POLL_MS = 25
const pinnedSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** True when the current bridge can write bound to a table identity (desktop main process). The online-vault and Unit
 *  bridges forward only three arguments of writeDatabaseCas and would turn a bound write into one that recreates files. */
export const pinnedWritesSupported = (): boolean =>
  typeof amadeus?.writeDatabaseCas === 'function' && typeof amadeus?.findDatabaseByTableId === 'function'

/** A write that goes only to the table that carries `plan`'s tableId, at exactly this path (#1086 desktop to-do target).
 *  Not the mutate queue: an ordinary CAS recreates a missing file, and the ordinary edit queue may replay operations onto the file at
 *  the path now. Each attempt reads the file fresh, re-runs plan (which re-checks the identity) and sends a bound CAS; the main
 *  process checks path, identity and version in the same queue as renames and deletes. Registered in inFlight, so rename and
 *  vault-switch barriers (flushAll) wait for it and the debounced writer of this table holds off until it is done.
 *  Every read and the refresh after a write give up at the deadline, so past it only a CAS already sent (which can still
 *  commit) keeps the barrier up. stillValid: the caller's scope (account, vault) still holds; checked before every write. */
export async function writePinnedDb(path: string, plan: PinnedPlan, deadline: number, stillValid: () => boolean = () => true): Promise<PinnedWriteResult> {
  if (!pinnedWritesSupported()) return { status: 'failed' }
  const gen = useDbStore.getState().gen
  const live = (): boolean => useDbStore.getState().gen === gen && stillValid()
  for (;;) {
    if (!live() || Date.now() >= deadline) return { status: 'failed' }
    if (!dbBusy(path) && !useDbStore.getState().renaming.has(path)) break
    await pinnedSleep(Math.min(PINNED_POLL_MS, Math.max(0, deadline - Date.now())))
  }
  const ref = identityOf(path)
  let pending = false // a CAS is out and has not answered
  let landed: PinnedWriteResult | null = null // a CAS answered ok (the reload after it may still be running)
  let closed = false // the caller has had its answer: never send another write
  const open = (): boolean => live() && !closed && Date.now() < deadline
  /** p, or 'late' at the deadline (p itself is not cancelled; it just stops holding this write up). */
  const bounded = <T,>(p: Promise<T>): Promise<T | 'late'> => {
    let t: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((res) => { t = setTimeout(() => res('late'), Math.max(0, deadline - Date.now())) })
    return Promise.race([p, late]).finally(() => clearTimeout(t))
  }
  const work = (async (): Promise<PinnedWriteResult> => {
    for (let attempt = 0; attempt <= MAX_CAS_RETRY; attempt++) {
      if (!open()) return { status: 'failed' } // no new write once the deadline has passed
      const r = await bounded(amadeus.readDatabase(path, path).catch(() => null))
      if (r === 'late' || r === null) return { status: 'failed' } // a read that never answers must not hold the barrier
      if (r.status === 'missing' && r.reason === 'unknown') return { status: 'failed' }
      if (r.status === 'missing' || (r.status !== 'corrupt' && r.path !== path)) return { status: 'missing' }
      if (r.status === 'corrupt') return { status: 'unreadable' }
      if (!r.version) return { status: 'failed' }
      const p = plan(r.data)
      if (!p) return { status: 'mismatch' }
      if (p.next === r.data) return r.data.tableId === p.table ? { status: 'ok', table: p.table, wrote: false, data: r.data } : { status: 'mismatch' }
      if (!open()) return { status: 'failed' }
      const body: DbFile = { ...stampUpdatedRows(r.data, p.next), tableId: p.table }
      let w: DbWriteCasResult
      pending = true
      try { w = await amadeus.writeDatabaseCas!(path, body, r.version, p.claim ? { table: p.table, claim: true } : { table: p.table }) }
      catch { return { status: 'unknown' } }
      finally { pending = false }
      if (w.ok) {
        landed = { status: 'ok', table: p.table, wrote: true, data: body }
        if (live()) {
          kickAutomation()
          await bounded(useDbStore.getState().reloadByPath(path)) // open views and their version tickets follow
        }
        return landed
      }
      // A claim that lost to another tag reads again and takes that id (plan adopts it); any other refusal stops here.
      if (w.table && !(w.table === 'mismatch' && p.claim)) return { status: w.table }
    }
    return { status: 'failed' }
  })()
  const barrier = work.then(() => undefined, () => undefined)
  inFlight.set(ref, barrier)
  quitSaveChanged()
  void barrier.then(() => {
    if (inFlight.get(ref) === barrier) inFlight.delete(ref)
    // Edits made meanwhile waited for this write (persist returned the barrier): write them now, whatever this write's outcome.
    arm(ref)
    quitSaveChanged()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((res) => { timer = setTimeout(() => { closed = true; res('late') }, Math.max(0, deadline - Date.now())) })
  try {
    const out = await Promise.race([work.catch((): PinnedWriteResult => ({ status: 'unknown' })), late])
    return out !== 'late' ? out : landed ?? (pending ? { status: 'unknown' } : { status: 'failed' })
  } finally { clearTimeout(timer) }
}

function arm(ref: string, delay = SAVE_DELAY): void {
  // 删除或清场后到达的失败回包不能重排已撤销的操作。
  if (!pending.has(ref)) return
  const t = saveTimers.get(ref)
  if (t) clearTimeout(t)
  saveTimers.set(ref, setTimeout(() => {
    saveTimers.delete(ref)
    if (inFlight.has(ref) && pending.get(ref)?.backup) retain(ref)
    void persist(ref)
  }, delay))
  quitSaveChanged()
}

/** 就地改一个 entry(不动其余)。 */
function set0(ref: string, fn: (e: DbEntry) => DbEntry): void {
  useDbStore.setState((s) => {
    const cur = s.entries[ref]
    return cur ? { entries: publishFileEntry(s.entries, ref, fn(cur)) } : s
  })
}

type Source = { draft: DbDraft; backup: Backup }

/** 读和写重叠时，等写结束后重新读。缺失和身份判断只用最后一次有效的读。 */
async function readEntry(pagePath: string, ref: string, reuse = false, save?: SaveAttempt, source?: Source): Promise<boolean> {
  const { getState: get, setState: set } = useDbStore
  const gen = get().gen, session = recovery, startedAt = saveSeq
  const key = fileReferenceKey(pagePath, ref), previous = entryOf(key)
  const live = () => gen === get().gen && (ref === HUMAN_CAL || !mounted || session.live())
  const again = () => readEntry(pagePath, ref, reuse, save, source)
  const unreadable = (): false => {
    const now = entryOf(key)
    if (live() && (now?.status === 'loading' || now?.status === 'missing')) {
      set0(key, cur => ({ ...cur, status: 'missing', reason: 'unknown' }))
    }
    return false
  }
  if (!live()) return false
  if (!previous) set(s => ({ entries: { ...s.entries, [key]: { status: 'loading', path: null, data: null } } }))
  try {
    const r = ref === HUMAN_CAL ? await readHumanCal() : await amadeus.readDatabase(pagePath, ref)
    if (!live()) return false
    const now = entryOf(key), exact = pagePath === ref
    if (exact && previous?.identity && previous.path === ref && (now?.identity !== previous.identity || now.path !== ref)) return false
    const reason = r.status === 'missing' ? r.reason : undefined
    if (reason === 'unknown') return unreadable()
    if (source && (r.status === 'corrupt' || (r.status === 'ok' && r.path !== ref))) return unreadable()
    const existing = r.status === 'missing' || now?.path === r.path ? now : entryOf(r.path)
    const id = existing?.identity ?? newFileIdentity()
    if (reuse && existing?.identity && r.status === 'ok' && existing.path === r.path) {
      set(s => ({ entries: publishFileEntry(s.entries, key, existing) }))
      return true
    }
    if (!save) {
      const running = saving.get(id)
      if (running) await running
      if (!live()) return false
      if (running || (savedAt.get(id) ?? 0) > startedAt) {
        if (entryOf(id)?.path !== existing?.path && entryOf(key)?.status !== 'loading') return false
        return again()
      }
    }
    if (r.status === 'ok' && previous?.version && now?.version && now.version !== previous.version && r.version !== now.version) return again()
    const q = pending.get(id)
    if (source && q) return false
    const entry: DbEntry = r.status === 'ok'
      ? { status: 'ok', path: r.path, data: r.data, version: r.version, identity: id }
      : r.status === 'corrupt'
        ? { status: 'corrupt', path: r.path, data: null, message: r.message, identity: id }
        : { status: 'missing', path: null, data: null, identity: existing?.identity, ...(reason ? { reason } : {}) }
    if (mounted && entry.data && entry.path !== HUMAN_CAL) entry.base = entry.data
    const snapshot = source?.draft ?? (q && !q.ops && existing?.base && existing.data
      ? { base: existing.base, mine: existing.data, sent: q.sent } : null)
    if (snapshot) {
      if (r.status === 'corrupt' || (!exact && r.status === 'missing') || (exact && r.status === 'ok' && r.path !== ref)) return false
      const result = settle(snapshot, entry.data)
      if (result.copy) {
        const path = existing?.path ?? ref
        if (!await session.copy(path, snapshot.mine, source?.draft.at ?? q?.backup?.at ?? Date.now(), result.copy)) return false
        if (!live() || pending.get(id) !== q || entryOf(key) !== now || (existing?.identity && entryOf(id)?.data !== existing.data)) return false
      }
      if (result.data === entry.data) {
        if (source) discard(source.backup)
        else confirmed(id)
      } else {
        entry.data = result.data
        if (source) pending.set(id, { backup: source.backup })
        else if (q) { q.sent = undefined; q.refresh = false }
        if (!save) { retain(id, entry); arm(id) }
      }
    } else if (q && existing?.data) {
      if (ref === HUMAN_CAL && r.status !== 'ok') return false
      if (r.status !== 'ok' || (existing.base ? !sameTable(existing.base, r.data) :
        existing.data.tableId && existing.data.tableId !== r.data.tableId)) {
        if (!existing.needsRefresh) set0(id, cur => ({ ...cur, needsRefresh: true }))
        if (save?.ref === id && exact && existing.path === ref) save.unconfirmedPath = ref
        return false
      }
      entry.data = q.ops!.reduce((data, fn) => fn(data), r.data)
      if (!save && existing.needsRefresh) arm(id)
    }
    if (existing?.saveFailed && pending.has(id)) entry.saveFailed = true
    set(s => ({ entries: publishFileEntry(s.entries, key, entry) }))
    return !!source || r.status === 'ok'
  } catch { return unreadable() }
}

function enqueueMutation(ref: string, fn: DbOperation): void {
  ref = identityOf(ref)
  const e = entryOf(ref)
  if (!e || e.status !== 'ok' || !e.data) return
  if (e.path && useDbStore.getState().renaming.has(e.path)) throw new Error(translate('dbstore.renamePending'))
  // 修改时间也要随普通拒写重放。
  const op = (d: DbFile): DbFile => stampUpdatedRows(d, fn(d))
  const next = op(e.data)
  const q: Pending = pending.get(ref) ?? { ops: [] }
  q.ops?.push(op)
  pending.set(ref, q)
  set0(ref, cur => ({ ...cur, data: next }))
  arm(ref)
}

export const useDbStore = create<DbStoreState>((set, get) => ({
  renaming: new Set(),
  entries: {},
  gen: 0,

  async load(pagePath, ref) {
    const key = fileReferenceKey(pagePath, ref)
    const cur = get().entries[key]
    // Loading placeholders have no resolved path yet; the same reference key
    // already owns that read even for standalone load(path, path) consumers.
    if (cur?.status === 'loading' || (cur && cur.status !== 'missing' && (pagePath !== ref || cur.path === ref))) return
    await get().reload(pagePath, ref, true)
  },

  reload: (pagePath, ref, reuse = false) => readEntry(pagePath, ref, reuse),

  async reloadByPath(dbPath) {
    // entry.path 是 readDatabase 解析出的确切 vault 相对路径;传它作 pagePath 让 basename ref 也能正确重解析。
    const known = Object.values(get().entries).some((e) => e.path === dbPath)
    if (known) await get().reload(dbPath, dbPath)
  },

  mutate: enqueueMutation,

  async flushAll(strict = false, retainOnline = false) {
    const refs = new Set([...pending.keys(), ...inFlight.keys()])
    for (const ref of refs) stopTimer(ref)
    await Promise.all([...refs].map(persist))
    if (!strict) return
    const park = retainOnline && mounted && retainPending()
    if (recovery.busy || (!park && pending.size) || [...memory.values()].some(({ draft }) => sameScope(draft, mounted))) {
      throw new Error(`Database changes could not be saved: ${[...pending.keys()].join(', ')}`)
    }
  },

  dropByPath(dbPath) {
    const entries = { ...get().entries }
    for (const [ref, entry] of Object.entries(entries)) {
      if (entry.path !== dbPath) continue
      cancelOps(ref)
      if (ref === entry.identity) delete entries[ref]
      else entries[ref] = { status: 'missing', path: null, data: null }
    }
    set({ entries })
    quitSaveChanged()
  },
}))

function startRecovery(rebind = false) {
  recovery?.stop()
  recovery = new DraftRecovery(mounted, sameLogin, source => readEntry(source.draft.path, source.draft.path, false, undefined, source), dbBusy, quitSaveChanged)
  if (rebind) retainPending()
  recovery.scan()
  quitSaveChanged()
}

function mount(s: ReturnType<typeof usePageStore.getState>) {
  const root = s?.vaultRoot
  const cloud = !s?.onlineVault && root?.startsWith('cloud://')
  mounted = root && (s.onlineVault || cloud) ? { root, account: s.onlineVault?.account ?? accountStorageId() ?? '' } : null
  sameLogin = cloud ? watchCloudLogin() : () => true
  startRecovery()
}

usePageStore.subscribe((s, p) => {
  if (s.vaultRoot === p.vaultRoot && s.onlineVault?.account === p.onlineVault?.account) return
  if (mounted && [...pending.keys()].some(ref => entryOf(ref)?.base)) console.warn('[amadeus] Parking unsaved online database edits')
  useDbStore.setState(d => ({ entries: {}, renaming: new Set(), gen: d.gen + 1 }))
  mount(s)
})

useDbStore.subscribe((s, p) => {
  if (s.gen === p.gen) {
    for (const ref of pending.keys()) if (!s.entries[ref]) {
      cancelOps(ref, p.entries[ref])
      quitSaveChanged()
    }
    for (const [ref, failure] of failures) {
      if (failure.notice && !!s.entries[ref]?.needsRefresh !== !!p.entries[ref]?.needsRefresh) showSaveWarning(ref)
    }
    return
  }
  for (const ref of pending.keys()) cancelOps(ref, p.entries[ref])
  inFlight.clear()
  saving.clear()
  savedAt.clear()
  quitSaveChanged()
})

// 树上挪走 / 删除之后(本窗发起,或别的窗口经主进程转来):攥着旧路径的条目别再往那儿写 —— db:write-cas
// 缺文件即新建。挪走 → 条目改指新路径,待写照常落过去(本窗发起的在动盘前已由 flushAllScopes 冲过,
// 这里接的是之后还挂着旧引用的地方继续改、以及别的窗口转来本窗来不及冲的那批);删除 → 清掉待写,标缺失。
onNotePathGone((from, kind, to) => {
  const dead = (p: string | null): p is string => !!p && (kind === 'file' ? p === from : p === from || p.startsWith(`${from}/`))
  const refs = Object.keys(useDbStore.getState().entries).filter((ref) => dead(useDbStore.getState().entries[ref].path))
  if (!refs.length) return
  if (!to) {
    for (const ref of refs) cancelOps(ref)
    quitSaveChanged()
  }
  useDbStore.setState((s) => {
    const entries = { ...s.entries }
    for (const ref of refs) {
      const e = entries[ref]
      if (!dead(e.path)) continue
      const updated: DbEntry = to ? { ...e, path: kind === 'file' ? to : to + e.path!.slice(from.length) } : { status: 'missing', path: null, data: null, identity: e.identity }
      Object.assign(entries, publishFileEntry(entries, ref, updated))
    }
    return { entries }
  })
})

// 单独关窗或重载不会收到应用退出问询。
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    void useDbStore.getState().flushAll()
    if (mounted) retainPending()
  })
  window.addEventListener('storage', event => {
    if (event.key == null || event.key.startsWith(DB_DRAFT_PREFIX)) recovery.scan()
  })
  onAccountStorageChanged(() => {
    if (!mounted) return startRecovery()
    if (usePageStore.getState().onlineVault) return
    if (!sameLogin()) {
      // 旧请求仍可能落到云端。连同 sent 停放，迟到的答复不能清掉这份留底。
      for (const ref of pending.keys()) if (entryOf(ref)?.base) {
        cancelOps(ref)
        saving.delete(ref)
        inFlight.delete(ref)
      }
      return startRecovery()
    }
    mounted.account = accountStorageId() ?? ''
    startRecovery(true)
    for (const ref of pending.keys()) if (entryOf(ref)?.base) arm(ref)
  })
}
// 外部改 .db(如 agent 直连磁盘改日历)→ 热重载对应条目,Calendar/表格实时刷新。
if (typeof window !== 'undefined' && window.amadeus) {
  amadeus.onDbExternalChange?.((dbPath) => { void useDbStore.getState().reloadByPath(dbPath) })
  amadeus.onStructureChange?.((reason) => {
    if (reason !== 'replay-gap') return
    void refreshCachedFiles(useDbStore.getState, async path => {
      if (path !== HUMAN_CAL) await useDbStore.getState().reloadByPath(path)
    })
  })
}

mount(usePageStore.getState())
