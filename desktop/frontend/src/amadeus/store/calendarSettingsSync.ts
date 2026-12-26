/** Calendar settings reconcile the active account and vault with the settings endpoint.
 * A round owns its account key and generation. Only an acknowledged write can clear its pending edits. */
import type { DbFile } from '@amadeus-shared/db/schema'
import { sha1Hex } from '@amadeus-shared/sha1'
import {
  applySettingOps, docToVaultCfg, emptySettingsDoc, mergeContribution, projectShared, sameSettings, vaultCfgEntries,
  type SettingOp, type VaultCfg,
} from './calendarSettingsDoc'
import type { SettingsRead, SettingsTransport } from './calendarSettingsIo'

export type SettingsKey = { kind: 'sync'; acct: string } | { kind: 'local' } | { kind: 'unknown' }

export interface SettingsStorage {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
  removeItem(k: string): void
  /** 此刻全部键(按前缀列挂起改动用)。抛 = 列不出来 = 不知道。 */
  keys(): string[]
}

/** 跨窗口互斥:拿到锁才跑 fn,fn 结束放锁。 */
export type SettingsLock = <T>(name: string, fn: () => Promise<T>) => Promise<T>

export interface SettingsSyncDeps {
  io: SettingsTransport
  /** null = 没有存储的环境(node 单测):挂起改动 / 「合过了」只活在内存里。 */
  storage: SettingsStorage | null
  prepare?(): Promise<void>
  resolveKey(root: string): Promise<SettingsKey>
  /** Activate the already verified storage scope before taking a local base or issuing I/O. */
  activate?(root: string, key: SettingsKey): void
  /** 内存里这个库此刻的设置。 */
  getVc(root: string): VaultCfg | undefined
  /** 把内存换成这一份并照写镜像(不再记改动)。 */
  applyVc(root: string, vc: VaultCfg): void
  /** 此刻登录的账号(同步拿):一轮里每个 await 之后都核对它,变了整轮作废。缺省不核(单测)。 */
  account?(): string | null
  /** 本机镜像这一程读得出来吗:读不出来(启动时内存是空的)= 不知道本机有什么,不做第一次合并、不记合过了。缺省可信。 */
  localTrusted?(root: string): boolean
  /** 这个库在本次启动时本机有没有设置:没有 = 这台设备上这个库是新的,第一次合并不贡献
   *  (之后日历一打开就会按本机的表跑一遍迁移,那是「有日期列即入历」的推断,不是用户的选择,不拿去并进共享成员)。缺省 = 看此刻内存。 */
  hadLocalAtStart?(root: string): boolean
  /** 改动之后多久踢一次落盘;单测传一个不排队的,自己调 tick。 */
  schedule?(fn: () => void, ms: number): unknown
  /** 跨窗口锁。缺省:有 navigator.locks 用它,没有退回进程内互斥;null = 强制进程内互斥。 */
  lock?: SettingsLock | null
  /** 传输是不是远端(网页 / 手机打 server,或桌面外部模式):定时重读放慢。缺省 false(本机引擎)。 */
  remote?(): boolean
}

export const MERGED_KEY = 'amadeus.calendar.cfg.account.merged.'
/** One key per operation, scoped to its account and vault. */
export const OP_PREFIX = 'amadeus.calendar.cfg.account.op.'
/** 本机(任一窗口)最后一次写成共享文件的标记:`<前缀><账号>`。 */
export const SEEN_PREFIX = 'amadeus.calendar.cfg.account.seen.'
export const LOCK_PREFIX = 'amadeus.calendar.cfg.sync.'
/** 409 重放上限:每次都重读最新再重放,还撞说明有人在狂写,留在队列里等下一次。 */
export const MAX_CAS_RETRY = 3

/** 定时重读间隔。本机引擎不低于 15 秒;远端(server)不低于 60 秒。连续「不知道」(接口不存在 / 读失败)按档退避。 */
export const POLL_LOCAL_MS = 15_000
export const POLL_REMOTE_MS = 60_000
export const BACKOFF_LOCAL_MS = [15_000, 30_000, 120_000, 300_000]
export const BACKOFF_REMOTE_MS = [60_000, 120_000, 300_000]
/** 库键还算不出来(账号没到 / 库清单没刷完)时的追赶:这不发设置请求,只重算库键。 */
export const NOKEY_RETRY_MS = [3_000, 10_000, 30_000]

/** 一条挂起改动。 */
export interface OpRecord {
  v: 1
  id: string
  /** The account that owned the edit when it was made. */
  acct: string
  /** 产生改动的库根。 */
  root: string
  /** 产生顺序:时间 → 窗口 → 窗口内序号。 */
  ts: number
  win: string
  seq: number
  op: SettingOp
  /** 迁移推断出来的(「有日期列即入历」),不是用户的选择:新设备第一次合并时丢掉。 */
  inferred?: true
  /** 库键还不知道时记的:算出库键后认领(账号对得上)或丢。 */
  u?: true
  /** 同一账号暂停同步期间的改动，恢复后重放。 */
  l?: true
}

interface Live {
  acct: string
  /** 上一次读到的共享那份(ok 才有)。 */
  doc: DbFile | null
  read: SettingsRead['status'] | 'loading'
  /** 内存此刻是不是由共享那份投出来的(合过了且读到过)。 */
  shared: boolean
}

/** 一轮:绑定的账号 / 库 / 代次,以及进锁时看到的「本机最后写成」标记。 */
interface Round { root: string; acct: string; epoch: number; seen: string }

type CommitResult =
  | { t: 'done'; doc: DbFile }
  /** 对端确认没有、这边也没有东西可写:没建文件(不能记合过了)。 */
  | { t: 'empty' }
  /** 没写成(不知道 / 被拒 / 撞满上限 / 写闸):base = 最后一次见到的那份。 */
  | { t: 'failed'; base: SettingsRead }
  /** 账号 / 库键 / 代次变了,或别的窗口写过:整轮作废。 */
  | { t: 'aborted' }
  | { t: 'account-unavailable' }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isSettingOp = (x: unknown): x is SettingOp =>
  isObj(x) && typeof x.k === 'string' && (x.t === 'del' || ((x.t === 'set' || x.t === 'setIfAbsent') && typeof x.v === 'string'))
const isRecord = (x: unknown): x is OpRecord =>
  isObj(x) && x.v === 1 && typeof x.id === 'string' && !!x.id && typeof x.acct === 'string' && typeof x.root === 'string' &&
  typeof x.ts === 'number' && typeof x.win === 'string' && typeof x.seq === 'number' && isSettingOp(x.op) &&
  (x.inferred === undefined || x.inferred === true) && (x.u === undefined || x.u === true) && (x.l === undefined || x.l === true)
const scopeKey = (acct: string, root: string): string => encodeURIComponent(JSON.stringify([acct, root]))
export const mergedKeyOf = (acct: string, root: string): string => MERGED_KEY + scopeKey(acct, root)
const opScope = (acct: string, root: string): string => `${OP_PREFIX}${scopeKey(acct, root)}.`
export const opKeyOf = (acct: string, root: string, id: string): string => opScope(acct, root) + id
const seenKeyOf = (acct: string): string => SEEN_PREFIX + encodeURIComponent(acct)
const byOrder = (a: OpRecord, b: OpRecord): number => a.ts - b.ts || (a.win < b.win ? -1 : a.win > b.win ? 1 : 0) || a.seq - b.seq
const stripFlags = (r: OpRecord, keep: { l?: boolean } = {}): OpRecord => {
  const { u: _u, l: _l, ...rest } = r
  return keep.l ? { ...rest, l: true } : rest
}

/** 本机这份要不要等:还没迁移 / 还没播种的先在本机跑完(否则没迁移的设备会丢隐式成员,没播种的会跳过播种)。 */
const localReady = (vc: VaultCfg): boolean => !!vc.migrated && !!vc.autoColors

/** 一份设置里能进共享文件的那些项,原样投成设置(去掉本机独有项)。 */
const portableOf = (vc: VaultCfg | undefined): VaultCfg =>
  docToVaultCfg(applySettingOps(emptySettingsDoc(), [...vaultCfgEntries(vc ?? { colors: {}, hidden: [], defaultDbPath: null, members: {} })].map(([k, v]) => ({ t: 'set' as const, k, v }))))

// ── 锁 ──
/** 进程内互斥(按名字排队)。没有 Web Locks 的环境用它:那种环境按单窗口假设 —— 同一份 localStorage 的别的窗口不受它管,
 *  只剩「本机最后写成」标记那一道(投影前发现别的窗口写过就丢掉这次读)。 */
const processQueues = new Map<string, Promise<void>>()
export const processLock: SettingsLock = (name, fn) => {
  const prev = processQueues.get(name) ?? Promise.resolve()
  let release!: () => void
  const mine = new Promise<void>((r) => { release = r })
  const tail = prev.then(() => mine)
  processQueues.set(name, tail)
  return prev.then(async () => {
    try { return await fn() } finally {
      release()
      if (processQueues.get(name) === tail) processQueues.delete(name)
    }
  })
}
interface LockManagerLike { request(name: string, cb: () => Promise<unknown>): Promise<unknown> }
/** navigator.locks(同源各窗口共享);没有 / 调用就抛 → 进程内互斥。 */
export function defaultLock(): SettingsLock {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: LockManagerLike }) : undefined
  const locks = nav?.locks
  if (!locks || typeof locks.request !== 'function') return processLock
  return <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    let p: Promise<unknown>
    try { p = locks.request(name, () => fn()) } catch { return processLock(name, fn) }
    return p as Promise<T>
  }
}

export function createCalendarSettingsSync(deps: SettingsSyncDeps) {
  const lock: SettingsLock = deps.lock === null ? processLock : deps.lock ?? defaultLock()
  const win = Math.random().toString(36).slice(2, 8) || 'w'
  const mem: { merged: Set<string>; seen: Map<string, string> } = { merged: new Set(), seen: new Map() }
  /** 本机存的挂起改动 / 「合过了」读不出来 = 不知道:这一程不写共享那份(不拿「读失败当成的空」去合并)。 */
  const blocked = new Set<string>()
  let seq = 0
  let lastTs = 0
  const checked = new Set<(root: string) => void>()
  const keys = new Map<string, SettingsKey>()
  /** 落盘没成功的记录(配额满)、以及没有存储的环境里的全部记录:盖在盘上那份之上,ack 时一起删。 */
  const overlay = new Map<string, OpRecord>()
  const live = new Map<string, Live>()
  /** 同一个账号连续拒掉的那份内容(票据 + 内容的指纹):挂起内容或共享基线变了之前不再重试。 */
  const rejected = new Map<string, string>()
  /** 读的健康度:连续「不知道」几次(退避用)、上一轮是不是库键都没算出来。 */
  const health = { streak: 0, nokey: false }

  const block = (acct: string, root: string): void => {
    const key = scopeKey(acct, root)
    if (!blocked.has(key)) console.warn('[amadeus] 日历设置的同步状态读不出来，本次运行暂停这个库的设置同步')
    blocked.add(key)
  }
  const isBlocked = (acct: string, root: string): boolean => blocked.has(scopeKey(acct, root))

  // ── 「合过了」 ──
  const mergedFor = (acct: string, root: string): boolean => {
    const key = mergedKeyOf(acct, root)
    if (!deps.storage) return mem.merged.has(key)
    try {
      const raw = deps.storage.getItem(key)
      if (raw === 'true') return true
      if (raw !== null) block(acct, root)
    } catch { block(acct, root) }
    return false
  }
  const markMerged = (acct: string, root: string): void => {
    const key = mergedKeyOf(acct, root)
    if (!deps.storage) { mem.merged.add(key); return }
    if (isBlocked(acct, root)) return
    try { deps.storage.setItem(key, 'true') } catch { /* Safe to redo the fill-only contribution. */ }
  }

  // ── 「本机最后写成」标记 ──
  const readSeen = (acct: string): string => {
    if (!deps.storage) return mem.seen.get(acct) ?? ''
    try { return deps.storage.getItem(seenKeyOf(acct)) ?? '' } catch { return '?' }
  }
  const bumpSeen = (acct: string): string => {
    const v = `${Date.now().toString(36)}-${win}-${(++seq).toString(36)}`
    if (!deps.storage) { mem.seen.set(acct, v); return v }
    try { deps.storage.setItem(seenKeyOf(acct), v) } catch { /* 写不进去:别的窗口看不到,靠锁 */ }
    return readSeen(acct)
  }

  // ── 单条记录 ──
  /** A read failure leaves this account and vault's queue and baseline untouched. */
  function listOps(acct: string, root: string): OpRecord[] | null {
    if (isBlocked(acct, root)) return null
    const out = new Map<string, OpRecord>()
    const prefix = opScope(acct, root)
    try {
      if (deps.storage) for (const key of deps.storage.keys()) {
        if (!key.startsWith(prefix)) continue
        const raw = deps.storage.getItem(key)
        if (raw === null) continue // A different window acknowledged it.
        const r: unknown = JSON.parse(raw)
        if (!isRecord(r) || opKeyOf(r.acct, r.root, r.id) !== key) throw new Error('Invalid calendar settings operation')
        out.set(r.id, r)
      }
    } catch {
      block(acct, root)
      return null
    }
    for (const r of overlay.values()) if (r.acct === acct && r.root === root) out.set(r.id, r)
    return [...out.values()].sort(byOrder)
  }
  const put = (r: OpRecord): void => {
    if (!deps.storage) { overlay.set(r.id, r); return }
    try { deps.storage.setItem(opKeyOf(r.acct, r.root, r.id), JSON.stringify(r)); overlay.delete(r.id) } catch { overlay.set(r.id, r) }
  }
  const remove = (r: OpRecord): void => {
    overlay.delete(r.id)
    if (!deps.storage) return
    try { deps.storage.removeItem(opKeyOf(r.acct, r.root, r.id)) } catch { /* 删不掉:下次再重放一遍,改动幂等 */ }
  }
  const sameBucket = (a: OpRecord, b: OpRecord): boolean => a.acct === b.acct && a.root === b.root && !!a.u === !!b.u && !!a.l === !!b.l
  /** 追加一批。set / del 完全决定这一项:同一桶里同一项更早的记录删掉(不让留本机期 / 未登录期的记录无界增长)。 */
  function append(list: OpRecord[]): boolean {
    if (!list.length) return false
    const all = listOps(list[0].acct, list[0].root) ?? []
    for (const r of list) {
      put(r)
      if (deps.storage && overlay.has(r.id)) continue
      if (r.op.t === 'setIfAbsent') continue
      for (const old of all) if (old.op.k === r.op.k && sameBucket(old, r) && byOrder(old, r) < 0) remove(old)
    }
    return list.every((r) => !overlay.has(r.id))
  }
  const mint = (acct: string, root: string, op: SettingOp, flags: { inferred?: boolean; u?: boolean; l?: boolean }): OpRecord => {
    const ts = Math.max(Date.now(), lastTs)
    lastTs = ts
    const s = ++seq
    return {
      v: 1, id: `${ts.toString(36)}-${win}-${s.toString(36)}`, acct, root, ts, win, seq: s, op,
      ...(flags.inferred ? { inferred: true as const } : {}), ...(flags.u ? { u: true as const } : {}), ...(flags.l ? { l: true as const } : {}),
    }
  }
  /** 这个账号在这个库上要重放的(不含还没认领的 u)。null = 挂起改动读不出来(不知道)。 */
  const pendingFor = (acct: string, root: string): OpRecord[] | null =>
    listOps(acct, root)?.filter((r) => !r.u) ?? null

  // ── 账号代次 ──
  let epoch = 0
  let lastAcct: string | null | undefined
  const invalidate = (): void => {
    epoch++
    keys.clear()
    live.clear()
    health.nokey = false
    health.streak = 0
  }
  const observe = (): string | null | undefined => {
    if (!deps.account) return undefined
    const a = deps.account()
    if (a !== lastAcct) { lastAcct = a; invalidate() }
    return a
  }
  /** 这一轮还算数:登录的账号没变(也没在两次核对之间变过)、库键还是这个账号的同步库。 */
  const alive = (c: Round): boolean => {
    if (deps.account && observe() !== c.acct) return false
    if (c.epoch !== epoch) return false
    const k = keys.get(c.root)
    return k?.kind === 'sync' && k.acct === c.acct
  }
  /** 还算数,且这一轮之外没有别的窗口写过共享文件(不拿可能过时的读去投影 / 写 / ack)。 */
  const still = (c: Round): boolean => alive(c) && readSeen(c.acct) === c.seen

  const kick = (root: string, ms = 300): void => {
    const run = (): void => { void tick(root) }
    if (deps.schedule) deps.schedule(run, ms)
    else setTimeout(run, ms)
  }

  /** When classification is pending, keep the edit with its captured account and vault. */
  function record(root: string, ops: SettingOp[], opts: { inferred?: boolean } = {}): boolean {
    if (!root || !ops.length) return false
    const now = observe()
    const key = keys.get(root)
    const acct = deps.account ? now : key?.kind === 'sync' ? key.acct : deps.getVc(root)?.owner
    if (!acct) return false
    const inferred = !!opts.inferred
    if (key?.kind === 'local') {
      if (deps.getVc(root)?.owner !== acct) return false
      // Keep explicit changes from before the first successful merge in the same
      // ordered queue as later edits, including deletions made during a pause.
      return append(ops.filter((op) => op.t !== 'setIfAbsent').map((op) => mint(acct, root, op, { inferred, l: true })))
    }
    const persisted = append(ops.map((op) => mint(acct, root, op, { inferred, u: key?.kind !== 'sync' })))
    kick(root)
    return persisted
  }

  function settleUnresolved(root: string, acct: string, sync: boolean): void {
    for (const r of listOps(acct, root) ?? []) {
      if (!r.u) continue
      if (sync) put(stripFlags(r))
      else if (deps.getVc(root)?.owner === acct && r.op.t !== 'setIfAbsent') put(stripFlags(r, { l: true }))
      else remove(r)
    }
  }

  /** 内存 = 共享那份 + 挂起改动 + 本机独有的不可移植项。只在持锁的那一轮、核对过之后调。 */
  function project(c: Round, doc: DbFile): void {
    const l = live.get(c.root)
    if (!l || l.acct !== c.acct) return
    const pending = pendingFor(c.acct, c.root)
    if (!pending) return // 挂起改动读不出来:不知道该叠什么,不投影
    l.doc = doc
    l.shared = true
    const local = deps.getVc(c.root)
    const shared = docToVaultCfg(applySettingOps(doc, pending.map((r) => r.op)))
    const next = projectShared(shared, local?.owner === c.acct ? local : undefined, c.acct)
    if (JSON.stringify(next) !== JSON.stringify(local)) deps.applyVc(c.root, next)
  }

  /** 带票据写;409 换成带回的那份再重放。extra 每次现算(锁里、拿最新的本机那份)。 */
  async function commit(
    c: Round, base: SettingsRead, extra: () => SettingOp[], mode: 'all' | 'fresh' | 'explicit' = 'all',
  ): Promise<CommitResult> {
    for (let attempt = 0; attempt <= MAX_CAS_RETRY; attempt++) {
      if (base.status !== 'ok' && base.status !== 'missing') return { t: 'failed', base }
      if (!still(c)) return { t: 'aborted' }
      const pending = pendingFor(c.acct, c.root) // 每一轮都重读:写的时候用户又改了的也带上
      if (!pending) return { t: 'aborted' }
      const queued = mode === 'explicit' ? pending.filter((r) => !r.inferred && r.op.t !== 'setIfAbsent') : pending
      const ops: SettingOp[] = [...extra(), ...queued.filter((r) => mode !== 'fresh' || !r.inferred).map((r) => r.op)]
      const from = base.status === 'ok' ? base.data : emptySettingsDoc()
      const next = applySettingOps(from, ops)
      if (base.status === 'ok' && sameSettings(next, from)) { for (const r of queued) remove(r); return { t: 'done', doc: from } }
      if (base.status === 'missing' && !ops.length) return { t: 'empty' } // 两边都没有东西:不建空文件
      if (isBlocked(c.acct, c.root)) return { t: 'failed', base }
      const print = sha1Hex(`${base.status === 'ok' ? base.version : '-'}\n${JSON.stringify(next)}`)
      if (rejected.get(c.acct) === print) return { t: 'failed', base } // 同一份内容对同一个基线被拒过:不再撞
      const w = await deps.io.write(next, base.status === 'ok' ? base.version : null, c.acct)
      if (w.status === 'ok') {
        if (!alive(c)) return { t: 'aborted' }
        rejected.delete(c.acct)
        for (const r of queued) remove(r) // 已经写进去了:不 ack 的话之后重放这些旧改动会盖掉别人更新的值
        // 响应在路上的时候别的窗口写过:我这份可能已经不是最新,不改标记、不投影,重读
        if (readSeen(c.acct) !== c.seen) return { t: 'aborted' }
        c.seen = bumpSeen(c.acct)
        return { t: 'done', doc: next }
      }
      if (!alive(c)) return { t: 'aborted' }
      if (w.status === 'account-unavailable') return { t: 'account-unavailable' }
      if (w.status === 'rejected') { rejected.set(c.acct, print); return { t: 'failed', base } }
      if (w.status !== 'conflict') return { t: 'failed', base } // 不知道写没写进去:改动留着,下次重读再重放(都幂等)
      base = w.current
    }
    return { t: 'failed', base }
  }

  async function locked(c: Round): Promise<void> {
    const { root, acct } = c
    if (!alive(c) || isBlocked(acct, root)) return
    c.seen = readSeen(acct)
    if (c.seen === '?') return
    let l = live.get(root)
    if (!l || l.acct !== acct) { l = { acct, doc: null, read: 'loading', shared: false }; live.set(root, l) }
    const r = await deps.io.read(acct)
    if (!alive(c)) return
    // 读的这段时间里库键可能变了(关了同步 / 换了库):写之前重算一次,变了整轮作废
    const k2 = await deps.resolveKey(root)
    if (!alive(c)) return
    if (k2.kind !== 'sync' || k2.acct !== acct) { keys.set(root, k2); deps.activate?.(root, k2); return }
    health.nokey = false
    const priorStreak = health.streak
    if (r.status === 'account-unavailable') { retryAccount(root, priorStreak); return }
    health.streak = r.status === 'unknown' ? health.streak + 1 : 0
    l.read = r.status
    if (r.status !== 'ok' && r.status !== 'missing') return // corrupt / unknown:不写、不记合过了;内存照旧
    if (!still(c)) { kick(root); return } // 读的时候别的窗口写过:这份可能旧了,重读
    if (deps.localTrusted && !deps.localTrusted(root)) return
    const mineNow = (): VaultCfg | undefined => {
      const local = deps.getVc(root)
      return local?.owner === acct ? local : undefined
    }
    if (!mergedFor(acct, root)) { // 锁里重读:别的窗口可能刚合完
      const fresh = deps.hadLocalAtStart ? !deps.hadLocalAtStart(root) : !deps.getVc(root)
      const mine = fresh ? undefined : mineNow()
      // A database embed can accept explicit edits before the calendar view has
      // finished its migration and color seeding. Keep the rest of that mirror intact.
      const awaitingSeed = mine && !localReady(mine)
      if (awaitingSeed && !pendingFor(acct, root)?.some((r) => !r.inferred && r.op.t !== 'setIfAbsent')) return
      const contribution = (): SettingOp[] => {
        if (fresh || awaitingSeed || mergedFor(acct, root)) return []
        const mine = mineNow()
        return mine ? mergeContribution(mine) : []
      }
      const res = await commit(c, r, contribution, awaitingSeed ? 'explicit' : fresh ? 'fresh' : 'all')
      if (res.t === 'account-unavailable') { retryAccount(root, priorStreak); return }
      if (res.t === 'aborted') { kick(root); return }
      if (res.t !== 'done' || awaitingSeed) return
      if (!still(c)) return
      markMerged(acct, root)
      project(c, res.doc)
      return
    }
    if (r.status === 'missing') {
      // 合过之后共享那份不见了(文件被删 / 被隔离 / 引擎换了家目录):**不拿空的去盖内存**。用本账号这份镜像按「只补」重建;
      // 镜像不可信(读不出来 / 属于别的账号)就什么都不动,等下一次。
      if (!mineNow()) return
      const res = await commit(c, r, () => { const m = mineNow(); return m ? mergeContribution(m) : [] })
      if (res.t === 'account-unavailable') { retryAccount(root, priorStreak); return }
      if (res.t === 'aborted') { kick(root); return }
      if (res.t !== 'done' || !still(c)) return
      project(c, res.doc)
      return
    }
    const res = await commit(c, r, () => [])
    if (res.t === 'account-unavailable') { retryAccount(root, priorStreak); return }
    if (res.t === 'aborted') { kick(root); return }
    if (!still(c)) return
    const doc = res.t === 'done' ? res.doc : res.t === 'failed' && res.base.status === 'ok' ? res.base.data : null
    if (doc) project(c, doc)
  }

  async function tickInner(root: string): Promise<void> {
    if (deps.prepare) await deps.prepare()
    observe()
    const generation = epoch
    const key = await deps.resolveKey(root)
    const now = observe()
    if (epoch !== generation || (deps.account && key.kind === 'sync' && key.acct !== now)) return
    keys.set(root, key)
    deps.activate?.(root, key)
    health.nokey = key.kind === 'unknown'
    if (key.kind !== 'sync') {
      live.delete(root)
      if (key.kind === 'local' && now) settleUnresolved(root, now, false)
      return
    }
    const { acct } = key
    settleUnresolved(root, acct, true)
    const c: Round = { root, acct, epoch, seen: '' }
    await lock(LOCK_PREFIX + encodeURIComponent(acct), () => locked(c))
  }

  // ── 单飞 + 尾随 ──
  type Reason = 'poll' | 'change'
  interface Flight { trail: Reason | null; done: Promise<void> }
  const flights = new Map<string, Flight>()
  let users = 0
  function retryAccount(root: string, priorStreak: number): void {
    health.streak = priorStreak + 1
    if (!users && health.streak === 1) kick(root, deps.remote?.() ? POLL_REMOTE_MS : POLL_LOCAL_MS)
  }
  /** 同一个库同时只跑一轮;跑着的时候又来的并成一次尾随(change 优先于 poll)。返回的 promise 等尾随那轮也跑完。
   *  没人看日历了:纯轮询触发的尾随取消(有挂起改动的那一轮由 change 触发,照跑)。 */
  function tick(root: string, reason: Reason = 'change'): Promise<void> {
    if (!root) return Promise.resolve()
    observe()
    const f = flights.get(root)
    if (f) {
      if (f.trail !== 'change') f.trail = reason
      return f.done
    }
    const fl: Flight = { trail: null, done: Promise.resolve() }
    flights.set(root, fl)
    fl.done = (async () => {
      let next: Reason | null = reason
      while (next) {
        fl.trail = null
        try { await tickInner(root) } catch (e) { console.warn('[amadeus] 日历设置同步失败', e) }
        next = fl.trail
        if (next === 'poll' && users === 0) next = null
      }
      flights.delete(root)
      for (const notify of checked) notify(root)
    })()
    return fl.done
  }

  // ── 定时重读:有人在看日历(acquire)时才跑 ──
  let stop: (() => void) | null = null
  const roots = new Set<() => string | null>()
  const nextDelay = (nokeyRuns: number): number => {
    const remote = deps.remote ? deps.remote() : false
    if (health.streak > 0) {
      const ladder = remote ? BACKOFF_REMOTE_MS : BACKOFF_LOCAL_MS
      return ladder[Math.min(health.streak - 1, ladder.length - 1)]
    }
    if (health.nokey && nokeyRuns < NOKEY_RETRY_MS.length) return NOKEY_RETRY_MS[nokeyRuns]
    return remote ? POLL_REMOTE_MS : POLL_LOCAL_MS
  }
  function start(): () => void {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let nokeyRuns = 0
    const runAll = (): Promise<unknown> =>
      Promise.all([...new Set([...roots].map((f) => f()))].filter((r): r is string => !!r).map((r) => tick(r, 'poll')))
    const loop = async (first: boolean): Promise<void> => {
      timer = undefined
      if (stopped) return
      if (first || typeof document === 'undefined' || document.visibilityState !== 'hidden') await runAll()
      if (stopped) return
      const d = nextDelay(nokeyRuns)
      nokeyRuns = health.nokey ? nokeyRuns + 1 : 0
      timer = setTimeout(() => { void loop(false) }, d)
    }
    void loop(true)
    const onFocus = (): void => { void runAll() } // 聚焦:立即试一次(不打乱定时)
    const hasWin = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasWin) window.addEventListener('focus', onFocus)
    return () => {
      stopped = true
      if (hasWin) window.removeEventListener('focus', onFocus)
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }
  }

  /** 镜像变化只取本机独有项，可移植项沿用当前内存。 */
  function projectMirror(root: string, mirror: VaultCfg | undefined): VaultCfg | undefined {
    const l = live.get(root)
    if (!l?.shared) return
    return projectShared(portableOf(deps.getVc(root)), mirror, l.acct)
  }

  return {
    record,
    invalidate,
    refresh: () => { for (const get of roots) { const root = get(); if (root) void tick(root) } },
    tick: (root: string): Promise<void> => tick(root, 'change'),
    /** 有人在看日历:起定时重读(多处共用,最后一个释放时停;释放函数只生效一次)。currentRoot = 此刻打开的库。 */
    acquire(currentRoot: () => string | null, onChecked?: () => void): () => void {
      const notify = (root: string) => { if (root === currentRoot()) onChecked?.() }
      if (onChecked) checked.add(notify)
      roots.add(currentRoot)
      if (++users === 1) stop = start()
      else { const r = currentRoot(); if (r) void tick(r, 'poll') }
      let released = false
      return () => {
        if (released) return
        released = true
        checked.delete(notify)
        roots.delete(currentRoot)
        if (--users === 0) { stop?.(); stop = null }
      }
    },
    // A missing settings document is a confirmed result even when there was nothing to merge or publish.
    sourceKnown: (root: string): boolean => keys.get(root)?.kind === 'local' ||
      (keys.get(root)?.kind === 'sync' && (!!live.get(root)?.shared || live.get(root)?.read === 'missing')),
    /** 这个库此刻的内存是不是由共享那份投出来的:是的话本机镜像只写不读(别的窗口写的镜像不拿来盖它)。 */
    isShared: (root: string): boolean => !!live.get(root)?.shared,
    projectMirror,
    /** 别的窗口写了镜像:对随账号走的库,可移植项保持此刻内存里的(不拿上一次读到的旧共享那份重投,也不收镜像里可能更旧的),
     *  只把镜像里的本机独有项叠进来,再去重读(重读在锁里,读到的才投影)。 */
    onMirrorChanged(root: string, mirror: VaultCfg | undefined): void {
      const next = projectMirror(root, mirror)
      if (!next) return
      if (JSON.stringify(next) !== JSON.stringify(deps.getVc(root))) deps.applyVc(root, next)
      kick(root, 0)
    },
    /** 单测 / 诊断用。 */
    debugState: (root: string) => ({ key: keys.get(root), live: live.get(root), blocked: !!lastAcct && isBlocked(lastAcct, root), health: { ...health }, overlay: overlay.size }),
  }
}

export type CalendarSettingsSync = ReturnType<typeof createCalendarSettingsSync>
