/**
 * 个人开着的时候,让属于当前账号的组织 Unit 都在后台跑着(收起窗口),它们的消息提醒才不会漏。无 Electron 依赖,vitest 直测。
 * 只有默认那台用;没有组织的人这里什么也不起。
 */
import type { LocalUnitOrg, OrgLockReason } from '../shared/localUnits'

/** 起来不到这么久就退出 = 没起来。 */
const SETTLED_MS = 60_000
const RETRY_MS = [5_000, 30_000, 120_000]

/** locked = 锁着(orgLock.ts):不拉起,在跑的叫它自己锁上。 */
export interface OrgUnitEntry { id: string; org: LocalUnitOrg; locked?: OrgLockReason }
/** 现在登录的账号:string = 就是它;null = 确实没登录;undefined = 读不出(不知道)。 */
export type CurrentAccount = string | null | undefined

/** 组织的 Unit 归不归现在登录的账号 —— 面板列不列、后台起不起都只问它。不知道 = undefined,调用方保持现状。 */
export const orgUnitIsMine = (org: LocalUnitOrg, account: CurrentAccount): boolean | undefined => (account === undefined ? undefined : org.accountId === account)

export interface OrgBackgroundDeps {
  /** 名册里组织的 Unit;读不出 = null。 */
  units(): OrgUnitEntry[] | null
  account(): CurrentAccount
  /** 上一次问到的、当前账号所在的组织 id;没问到过 = null。 */
  memberOf(): ReadonlySet<string> | null
  /** 肯定没在跑。 */
  stopped(id: string): boolean
  /** 把现在的登录补过去,再收着窗口拉起来。 */
  spawn(entry: OrgUnitEntry, onExit: (code: number | null) => void): boolean
  /** 叫一份收着的退出;正看着的不动。locked = 是因为锁了:正看着的也要转成锁定窗口。 */
  retire(id: string, locked: boolean): void
  onChange(): void
  log(message: string): void
  now?(): number
}

export function createOrgBackground(d: OrgBackgroundDeps) {
  const now = d.now ?? Date.now
  interface Run { startedAt: number; fails: number; timer: ReturnType<typeof setTimeout> | null; starting: boolean }
  const runs = new Map<string, Run>()
  const failed = new Set<string>()
  let stopping = false
  let paused: ReturnType<typeof setTimeout> | null = null
  const setFailed = (id: string, on: boolean): void => {
    if (failed.has(id) === on) return
    if (on) failed.add(id); else failed.delete(id)
    d.onChange()
  }
  const forget = (id: string): void => { const r = runs.get(id); if (r?.timer) clearTimeout(r.timer); runs.delete(id); setFailed(id, false) }

  const wanted = (): { keep: OrgUnitEntry[]; retire: OrgUnitEntry[] } | null => {
    const units = d.units()
    const account = d.account()
    if (!units || account === undefined) return null
    const member = d.memberOf()
    const keep: OrgUnitEntry[] = []
    const retire: OrgUnitEntry[] = []
    for (const u of units) {
      if (!u.locked && orgUnitIsMine(u.org, account) && (!member || member.has(u.org.id))) keep.push(u)
      else retire.push(u)
    }
    return { keep, retire }
  }

  const start = (entry: OrgUnitEntry): void => {
    if (stopping || paused || !d.stopped(entry.id)) return
    const run: Run = runs.get(entry.id) ?? { startedAt: 0, fails: 0, timer: null, starting: false }
    if (run.starting || run.timer) return
    run.startedAt = now()
    run.starting = true
    runs.set(entry.id, run)
    let over = false
    const ended = (code: number | null): void => {
      if (over || runs.get(entry.id) !== run) return
      over = true
      run.starting = false
      // 起来过一阵子才退的(用户退出了它、个人这边叫它重启):从头数
      if (now() - run.startedAt >= SETTLED_MS) run.fails = 0
      if (run.fails >= RETRY_MS.length) { d.log(`[org-background] ${entry.id} did not stay up (exit ${code})`); setFailed(entry.id, true); return }
      run.timer = setTimeout(() => { run.timer = null; sync() }, RETRY_MS[run.fails++])
      run.timer.unref?.()
    }
    if (!d.spawn(entry, ended)) ended(null)
  }
  const sync = (): void => {
    if (stopping) return
    const w = wanted()
    if (!w) return
    for (const { id, locked } of w.retire) { forget(id); if (!d.stopped(id)) d.retire(id, !!locked) }
    for (const u of w.keep) if (!failed.has(u.id)) start(u)
  }
  return {
    sync,
    /** 连上来了 = 起来了。 */
    connected(id: string): void { setFailed(id, false) },
    /** 用户又点了它、登录变了:失败过的也再试。 */
    retry(): void { for (const id of [...failed]) forget(id); sync() },
    /** 要装更新:这么久内不再拉起。更新没装成、这一份还在,到时候自己恢复。 */
    pause(ms: number): void {
      if (paused) clearTimeout(paused)
      paused = setTimeout(() => { paused = null; sync() }, ms)
      paused.unref?.()
    },
    failed: (id: string): boolean => failed.has(id),
    stop(): void { stopping = true; for (const id of [...runs.keys()]) { const r = runs.get(id); if (r?.timer) clearTimeout(r.timer) } },
  }
}
export type OrgBackground = ReturnType<typeof createOrgBackground>
