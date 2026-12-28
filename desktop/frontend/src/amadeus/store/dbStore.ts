/** Database(.db 文件)渲染端共享 store:key = `![[ ]]` 的 ref 原文 → 同一 db 的多处嵌入
 *  (同页多块 / 多标签同页)命中同一 entry,数据共享、写穿互见,不互踩。
 *  写穿:mutate 纯函数换 data + per-ref 500ms 防抖落盘(照 pageStore 模块级 saveTimer 先例);
 *  外部改动经 watcher 的 onDbExternalChange → reloadByPath 热重载;missing/corrupt 态另有「重试」手动 reload。 */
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
  /** 缓存代次:**整片作废**时 +1(切库,见本模块末尾的 vaultRoot 订阅)。
   *  存在的理由:消费者的加载 effect 依赖的是 `[pagePath, ref]`,清空 entries 不会让它们重跑 ——
   *  于是「启动时 vault 还没打开就挂上的多维表」被清成 undefined 后**永远**停在「读取数据库…」
   *  (用户实报:一进 ERP Space 就一直显示在加载)。把 gen 写进 deps,清空即重读。
   *  **重读必然读得到**:清空是 restoreVault/switchSide 那一次 `set({ vaultRoot })` 触发的,而那时
   *  IPC 早已返回 —— 主进程的 root 在 activateRoot 里就设好了。所以 gen 触发的这一发不会再撞空根。 */
  gen: number
  /** 幂等加载:已 ok 的 ref 跳过(多个嵌入共用一次载入)。 */
  load(pagePath: string, ref: string): Promise<void>
  /** 强制重读(missing/corrupt 态「重试」)。 */
  reload(pagePath: string, ref: string, reuse?: boolean): Promise<boolean>
  /** 外部改了某 vault 相对路径的 .db(如 agent 直连磁盘)→ 重读所有解析到该路径的已载条目。 */
  reloadByPath(dbPath: string): Promise<void>
  /** 纯函数换 data + 防抖写穿;非 ok 态 no-op(损坏文件绝不回写)。 */
  mutate(ref: string, fn: (d: DbFile) => DbFile): void
  /** strict is the account-switch barrier: unresolved writes must reject. */
  flushAll(strict?: boolean, retainOnline?: boolean): Promise<void>
  /** 文件改名后清场:清 timer + 删所有解析到该路径的条目,不落盘(防 stale entry 把数据写回旧路径)。 */
  dropByPath(dbPath: string): void
}

const identityOf = (ref: string): string => useDbStore.getState().entries[ref]?.identity ?? ref
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const SAVE_DELAY = 500

/** 未落盘的纯函数改动(按 ref 累积,落盘成功即清)。
 *  存在的理由:防抖窗口里别人(引擎的自动化动作 / 另一个进程)改了同一个 .db,我们不能拿旧快照
 *  盖回去,也不能把用户刚敲的东西丢掉 —— 唯一两全的办法是**重读磁盘 + 把这些改动重放上去**。
 *  能这么做全靠 mutate 的入参本来就是纯函数 `(d) => d`。 */
type DbOperation = (data: DbFile) => DbFile
const pendingOps = new Map<string, DbOperation[]>()
const SAVE_WARNING_DELAY = 3000
const RETRY_DELAY = 3000
const failures = new Map<string, { timer: ReturnType<typeof setTimeout>; notice?: string | null }>()

/** 手动重试只冲刷这张表。已撤销的操作和正在保存的批次都不能重复提交。 */
export function retryDbSave(ref: string): void {
  ref = identityOf(ref)
  if (!pendingOps.has(ref) || inFlight.has(ref)) return
  clearTimeout(saveTimers.get(ref))
  saveTimers.delete(ref)
  void persist(ref)
}

function showSaveWarning(ref: string): void {
  const failure = failures.get(ref)
  const entry = useDbStore.getState().entries[ref]
  if (!failure || !entry?.data || !pendingOps.has(ref)) return
  if (!entry.saveFailed) set0(ref, cur => ({ ...cur, saveFailed: true }))
  failure.notice = notifyApp({
    text: translate(entry.needsRefresh ? 'dbstore.unconfirmed' : 'dbstore.unsaved', { name: entry.data.name || entry.path }),
    level: 'warning', sticky: true, dedupeKey: `db-save:${ref}`, replace: true, inAppOnly: true,
    action: { label: translate('common.retry'), run: () => {
      // 换掉动作对象后，通知中心会保留这条提示，直到保存成功。
      showSaveWarning(ref)
      retryDbSave(ref)
    } },
  })
}

function clearSaveWarning(ref: string): void {
  const failure = failures.get(ref)
  if (!failure) return
  failures.delete(ref)
  clearTimeout(failure.timer)
  if (failure.notice) useNotifications.getState().dismiss(failure.notice)
  if (useDbStore.getState().entries[ref]?.saveFailed) set0(ref, cur => ({ ...cur, saveFailed: false }))
}

/** Reuse the CAS replay queue when credentials expired before this window could flush. */
const parkedOps = new Map<string, Map<string, DbOperation[]>>()
function onlineScope(state: ReturnType<typeof usePageStore.getState>): string | null {
  return state.onlineVault && state.vaultRoot ? JSON.stringify([state.onlineVault.account, state.vaultRoot]) : null
}

function parkOnlineOps(scope: string, entries: Record<string, DbEntry>): void {
  const parked = parkedOps.get(scope) ?? new Map<string, DbOperation[]>()
  for (const [identity, ops] of pendingOps) {
    const path = entries[identity]?.path
    if (path && path !== HUMAN_CAL) parked.set(path, [...(parked.get(path) ?? []), ...ops])
  }
  if (parked.size) {
    parkedOps.set(scope, parked)
    console.warn('[amadeus] Retained unsaved database edits in memory for the previous online vault')
  }
}


/** per-ref 单飞:persist 是异步的,没有它两次落盘会并发跑,第二次可能把第一次已提交的 op 再应用一遍
 *  (append 类 op 重复应用 = 凭空多一行)。 */
const inFlight = new Map<string, Promise<void>>()
const quitSaveChanged = registerQuitSave({
  unsaved: () => saveTimers.size > 0 || pendingOps.size > 0 || inFlight.size > 0,
  save: async () => {
    await useDbStore.getState().flushAll()
    // 表打开后 persist 按新身份查找，绑定写入可能还登记在原路径下。
    await Promise.allSettled(inFlight.values())
  },
})

/** 正在跑的 persist(inFlight 里除去 writePinnedDb 的那部分:它写的是现读的内容,不带 pendingOps,自己还要在写完后重读)。
 *  和一次保存有重叠的读,读到的内容可能已含、也可能不含那批还没确认的 op,重放与否都可能错,只能等保存有了结果再读。 */
const saving = new Map<string, Promise<void>>()
/** 每个 identity 最近一次保存结束时的序号;比读开始时的序号大 = 读的期间有保存结束。 */
const savedAt = new Map<string, number>()
let saveSeq = 0

/** 只删**本次真正提交进去**的那些 op(按前缀 ack)。整队列 delete 会把 CAS 等待期间用户新加的
 *  改动一起丢掉 —— 那些 op 还没被写进任何一次提交。 */
function ackOps(ref: string, committed: ((d: DbFile) => DbFile)[]): void {
  const cur = pendingOps.get(ref)
  if (!cur) return
  const rest = cur.slice(committed.length)
  if (rest.length) pendingOps.set(ref, rest)
  else pendingOps.delete(ref)
}

/** 连续冲突最多立即重放三次，之后由定时器重试，退出保存不等定时器。 */
const MAX_CAS_RETRY = 3

function applyOps(data: DbFile, ops: ((d: DbFile) => DbFile)[]): DbFile {
  return ops.reduce((d, fn) => fn(d), data)
}

/** 仅本轮按当前路径确认过的缺失、损坏或表编号不符可以暂停自动保存。 */
interface SaveAttempt { ref: string; unconfirmedPath?: string }

function persist(ref: string): Promise<void> {
  ref = identityOf(ref)
  const existing = inFlight.get(ref)
  if (existing) return existing // Flush must wait for the real write, not merely observe it.
  const first = pendingOps.get(ref)?.[0]
  const save: SaveAttempt = { ref }
  const running = persistInner(save, 0).finally(() => {
    if (inFlight.get(ref) === running) {
      inFlight.delete(ref)
      quitSaveChanged()
    }
    if (saving.get(ref) !== running) return // 切库已清场:旧库的保存不碰新库的记录
    saving.delete(ref)
    savedAt.set(ref, ++saveSeq)
    // 只看保存开始时的队首。写入过程中追加的操作有自己的防抖时间。
    if (first && pendingOps.get(ref)?.[0] === first) {
      if (!failures.has(ref)) failures.set(ref, { timer: setTimeout(() => showSaveWarning(ref), SAVE_WARNING_DELAY) })
    } else {
      clearSaveWarning(ref)
    }
    // 写入期间新编辑的防抖可能已经到期，只等到了本次保存。仍在等待的定时器保留原到期时间。
    const entry = useDbStore.getState().entries[ref]
    if (entry?.needsRefresh && entry.path === save.unconfirmedPath) return
    if (pendingOps.has(ref) && !saveTimers.has(ref)) arm(ref, entry?.saveFailed ? RETRY_DELAY : SAVE_DELAY)
  })
  inFlight.set(ref, running)
  saving.set(ref, running)
  quitSaveChanged()
  return running
}

async function persistInner(save: SaveAttempt, attempt: number, gen = useDbStore.getState().gen): Promise<void> {
  const { ref } = save
  if (gen !== useDbStore.getState().gen) return
  let e = useDbStore.getState().entries[ref]
  if (e?.needsRefresh) {
    const path = e.path
    if (!path || !await readEntry(path, path, false, save) || gen !== useDbStore.getState().gen) return
    e = useDbStore.getState().entries[ref]
    if (e?.path !== path || e.needsRefresh) return
  }
  if (!e || e.status !== 'ok' || !e.path || !e.data) return
  const ops = [...(pendingOps.get(ref) ?? [])] // 快照:CAS 等待期间用户可能又 mutate,那些不属于本批
  try {
    // 宿主没有比对交换写(云端 / 移动端桥),或这份数据没有票据 → 老路无条件写。默认日历(human/)一律走引擎的比对交换写。
    const human = e.path === HUMAN_CAL || ref === HUMAN_CAL
    if (!human && (!amadeus.writeDatabaseCas || !e.version)) {
      await amadeus.writeDatabase(e.path, e.data)
      if (gen !== useDbStore.getState().gen) return
      ackOps(ref, ops)
      return
    }
    const r = human ? await writeHumanCalCas(e.data, e.version ?? '') : await amadeus.writeDatabaseCas!(e.path, e.data, e.version!)
    if (gen !== useDbStore.getState().gen) return
    if (r.ok) {
      ackOps(ref, ops)
      set0(ref, (cur) => ({ ...cur, version: r.version }))
      kickAutomation() // 让盯这张表的 db_changed 规则 ~2s 内看到,而不是等下一个巡检周期
      return
    }
    // 版本冲突、锁内读不到文件或没拿到锁都要重读，重放本地改动后再写。
    if (attempt >= MAX_CAS_RETRY) return
    const loaded = await readEntry(e.path, e.path, false, save)
    if (!loaded || gen !== useDbStore.getState().gen) return
    const fresh = useDbStore.getState().entries[ref]
    if (!fresh || fresh.status !== 'ok' || !fresh.data) return
    // readEntry 已把**当前全部** pending(含等待期间新加的,不只本批快照)重放到磁盘版上。
    await persistInner(save, attempt + 1, gen)
  } catch {
    // 校验拒写或磁盘出错时保留改动，由 persist 统一安排重试。
  }
}

/** 这个 ref 还有没落盘 / 正在落盘的改动。 */
export const dbBusy = (ref: string): boolean => { const key = identityOf(ref); return saveTimers.has(key) || !!pendingOps.get(key)?.length || inFlight.has(key) }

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
 *  Not the mutate queue: an ordinary CAS recreates a missing file, and persistInner replays its operations onto whatever is at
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
    if (pendingOps.get(ref)?.length) arm(ref)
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
  if (!pendingOps.has(ref)) return
  const t = saveTimers.get(ref)
  if (t) clearTimeout(t)
  saveTimers.set(ref, setTimeout(() => { saveTimers.delete(ref); void persist(ref) }, delay))
  quitSaveChanged()
}

/** 就地改一个 entry(不动其余)。 */
function set0(ref: string, fn: (e: DbEntry) => DbEntry): void {
  useDbStore.setState((s) => {
    const cur = s.entries[ref]
    return cur ? { entries: publishFileEntry(s.entries, ref, fn(cur)) } : s
  })
}

/** 读一个 .db 并换上条目;还没落盘的改动在同一步里重放到读到的内容上(分两步的话,两次重读交错会重放两遍)。
 *  save 表示保存流程为确认写入目标或处理冲突发起的重读，不能等待自身的 saving。 */
async function readEntry(pagePath: string, ref: string, reuse = false, save?: SaveAttempt): Promise<boolean> {
  const { getState: get, setState: set } = useDbStore
  const gen = get().gen
  const key = fileReferenceKey(pagePath, ref)
  const previous = get().entries[key]
  const startedAt = saveSeq
  const unreadable = (): false => {
    if (gen !== get().gen) return false
    const now = get().entries[key]
    if (now?.status === 'loading' || now?.status === 'missing') set0(key, cur => ({ ...cur, status: 'missing', reason: 'unknown' }))
    return false
  }
  if (!previous) set((s) => ({ entries: { ...s.entries, [key]: { status: 'loading', path: null, data: null } } }))
  try {
    const r = ref === HUMAN_CAL ? await readHumanCal() : await amadeus.readDatabase(pagePath, ref)
    if (gen !== get().gen) return false
    const reason = r.status === 'missing' ? r.reason : undefined
    if (reason === 'unknown') return unreadable()
    const now = get().entries[key]
    // An exact recovery read can finish after a move, deletion or replacement.
    if (pagePath === ref && previous?.identity && previous.path === ref &&
      (now?.identity !== previous.identity || now.path !== ref)) return false
    // 默认日历由引擎比对版本。重读失败时保留待写改动和原票据，交给保存流程重试。
    if (ref === HUMAN_CAL && r.status !== 'ok' && now?.data && now.identity && pendingOps.has(now.identity)) return false
    // 普通写口能新建文件。缺失、损坏或表编号不符时，保留改动，先确认写入目标。
    if (now?.status === 'ok' && now.identity && now.path !== HUMAN_CAL &&
      (r.status !== 'ok' || (now.data?.tableId && now.data.tableId !== r.data.tableId))) {
      if (pendingOps.has(now.identity)) {
        if (!now.needsRefresh) set0(now.identity, cur => ({ ...cur, needsRefresh: true }))
        if (save?.ref === now.identity && pagePath === ref && now.path === ref) save.unconfirmedPath = ref
        return false
      }
      if (saving.has(now.identity) || (savedAt.get(now.identity) ?? 0) > startedAt) return false
    }
    // 读的过程中本机写成功过一次:读到的可能是写之前的,盖上去界面就退回旧内容(那批改动已经确认,不会再重放)。重读一次。
    if (r.status === 'ok' && previous?.version && now?.version && now.version !== previous.version && r.version !== now.version) return readEntry(pagePath, ref, reuse, save)
    const existing = r.status !== 'missing' ? Object.values(get().entries).find(e => e.path === r.path && e.identity) : undefined
    const id = existing?.identity
    if (r.status === 'ok' && id && !reuse && !save) {
      const running = saving.get(id)
      if (running) await running // persistInner 自己接住错误,不会 reject
      if (gen !== get().gen) return false
      if (running || (savedAt.get(id) ?? 0) > startedAt) {
        // 等的时候文件被挪走 / 删掉 / 清场:别再去旧路径读,读到的「缺失」会盖到已经改指新路径的条目上。
        if (get().entries[id]?.path !== r.path && get().entries[key]?.status !== 'loading') return false
        return readEntry(pagePath, ref, reuse)
      }
    }
    const entry: DbEntry = reuse && existing ? existing : r.status === 'ok'
      ? { status: 'ok', path: r.path, data: r.data, version: r.version, identity: existing?.identity ?? newFileIdentity() }
      : r.status === 'corrupt'
        ? { status: 'corrupt', path: r.path, data: null, message: r.message, identity: existing?.identity ?? newFileIdentity() }
        : { status: 'missing', path: null, data: null, identity: previous?.identity, ...(reason ? { reason } : {}) }
    const unsaved = entry !== existing && entry.identity ? pendingOps.get(entry.identity) : undefined
    if (entry.data && unsaved?.length) {
      entry.data = applyOps(entry.data, unsaved)
      if (existing?.saveFailed) entry.saveFailed = true
    }
    // Only resolve the online scope when an exact read can recover parked edits.
    const scope = parkedOps.size > 0 && r.status === 'ok' && r.path === ref
      ? onlineScope(usePageStore.getState())
      : null
    const parked = scope ? parkedOps.get(scope) : undefined
    const recovered = parked?.get(ref)
    if (entry.status === 'ok' && entry.identity && entry.data && recovered?.length && !pendingOps.has(entry.identity)) {
      entry.data = applyOps(entry.data, recovered)
      pendingOps.set(entry.identity, recovered)
      parked!.delete(entry.path!)
      if (!parked!.size) parkedOps.delete(scope!)
      arm(entry.identity)
    }
    set((s) => ({ entries: publishFileEntry(s.entries, key, entry) }))
    if (!save && existing?.needsRefresh && !entry.needsRefresh && entry.identity && unsaved?.length) arm(entry.identity)
    return r.status === 'ok'
  } catch {
    return unreadable()
  }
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
    // 外部改动落地时防抖窗口里没落盘的本地改动由 readEntry 重放,不会被重读冲掉。
    const known = Object.values(get().entries).some((e) => e.path === dbPath)
    if (known) await get().reload(dbPath, dbPath)
  },

  mutate(ref, fn) {
    ref = identityOf(ref)
    const e = get().entries[ref]
    if (!e || e.status !== 'ok' || !e.data) return
    if (e.path && get().renaming.has(e.path)) throw new Error(translate('dbstore.renamePending'))
    // `updated`(修改时间)列的盖章点:所有写口(setCell / 行操作 / 日历改期 / 看板拖动)都汇到这里。
    // 盖章包在 op **里面**而不是只盖一次结果:CAS 冲突重放 / 外部热重载重放的是 op,裸 fn 重放会把章丢掉。
    const op = (d: DbFile): DbFile => stampUpdatedRows(d, fn(d))
    const next = op(e.data)
    pendingOps.set(ref, [...(pendingOps.get(ref) ?? []), op]) // 冲突时按同样的顺序重放到最新磁盘数据上
    quitSaveChanged()
    set0(ref, cur => ({ ...cur, data: next }))
    arm(ref)
  },

  async flushAll(strict = false, retainOnline = false) {
    // 也要冲刷「有 pending 但 timer 已消失」的 ref(CAS 重试耗尽/异常路径),否则这批改动只留在内存。
    const refs = [...new Set([...saveTimers.keys(), ...pendingOps.keys(), ...inFlight.keys()])]
    for (const t of saveTimers.values()) clearTimeout(t)
    saveTimers.clear()
    await Promise.all(refs.map((r) => persist(r)))
    const canPark = retainOnline && onlineScope(usePageStore.getState()) &&
      [...pendingOps.keys()].every((ref) => {
        const path = get().entries[ref]?.path
        return !!path && path !== HUMAN_CAL
      })
    if (strict && pendingOps.size && !canPark) {
      // persistInner preserves pending operations on disk errors/CAS exhaustion.
      // A resolved promise is therefore not proof that it is safe to switch roots.
      throw new Error(`Database changes could not be saved: ${[...pendingOps.keys()].join(', ')}`)
    }
  },

  dropByPath(dbPath) {
    const refs = Object.entries(get().entries)
      .filter(([, e]) => e.path === dbPath)
      .map(([ref]) => ref)
    if (!refs.length) return
    for (const ref of refs) {
      const t = saveTimers.get(ref)
      if (t) clearTimeout(t)
      saveTimers.delete(ref)
      pendingOps.delete(ref) // 改名清场:这些改动的落点已经不存在了,重放只会写回旧路径
      clearSaveWarning(ref)
    }
    quitSaveChanged()
    set((s) => {
      const entries = { ...s.entries }
      for (const ref of refs) {
        if (ref === entries[ref].identity) delete entries[ref]
        else entries[ref] = { status: 'missing', path: null, data: null }
      }
      return { entries }
    })
  },
}))

// Own this invalidation here so every database consumer is protected, including
// views that never import dbAggregateStore. Root switches flush before this reset.
usePageStore.subscribe((s, p) => {
  const before = onlineScope(p)
  const after = onlineScope(s)
  if (s.vaultRoot === p.vaultRoot && before === after) return
  if (before && pendingOps.size) parkOnlineOps(before, useDbStore.getState().entries)
  useDbStore.setState((d) => ({ entries: {}, renaming: new Set(), gen: d.gen + 1 }))
  if (after) for (const path of parkedOps.get(after)?.keys() ?? []) {
    void useDbStore.getState().reload(path, path, true)
  }
})
useDbStore.subscribe((s, p) => {
  if (s.gen === p.gen) {
    // Explicit cache replacement/drop retires queues belonging to removed identities.
    for (const ref of pendingOps.keys()) if (!s.entries[ref]) {
      clearTimeout(saveTimers.get(ref)); saveTimers.delete(ref); pendingOps.delete(ref)
      clearSaveWarning(ref)
      quitSaveChanged()
    }
    for (const [ref, failure] of failures) {
      if (failure.notice && !!s.entries[ref]?.needsRefresh !== !!p.entries[ref]?.needsRefresh) showSaveWarning(ref)
    }
    return
  }
  for (const timer of saveTimers.values()) clearTimeout(timer)
  saveTimers.clear()
  pendingOps.clear()
  for (const ref of failures.keys()) clearSaveWarning(ref)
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
    for (const ref of refs) {
      clearTimeout(saveTimers.get(ref))
      saveTimers.delete(ref)
      pendingOps.delete(ref)
      clearSaveWarning(ref)
    }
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
  window.addEventListener('beforeunload', () => { void useDbStore.getState().flushAll() })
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
