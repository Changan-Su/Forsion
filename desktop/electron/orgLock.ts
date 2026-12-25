/**
 * 组织的 Unit 现在能不能打开。无 Electron 依赖,vitest 直测。
 *
 * 规矩:
 *   · 只有云端明确说「这个账号不在这个组织里」才按移出锁;没问到(断网、没登录、登录过期、回包不对)= 不知道,保持上一次的结论;
 *   · 只认这份 Unit 所属账号的登录问到的结果;
 *   · 连续 14 天没核对成功也锁,核对成功就解开。从没核对过的,从第一次运行起算;
 *   · 结论放在名册旁边,一台 Unit 一个文件。读不出 = 不知道:不改那个文件,联网核对成功以后把它挪到一旁再写新的;
 *   · 锁只决定开不开。这里不碰 Unit 文件夹里的任何文件。
 *
 * 期限按「用掉了多少」累计,不拿两个时刻相减:时钟往回拨,已经用掉的不退还。
 */
import { readFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { LocalUnitOrg, OrgLockReason } from '../shared/localUnits'
import { isLocalUnitId, withRegistryLock, writeAtomicSync } from './localUnits'
import type { OrgMembership, OrgUnitLogin } from './orgUnits'

export const ORG_LOCK_PREFIX = 'org-lock-'
export const ORG_LOCK_GRACE_MS = 14 * 24 * 3600_000

export interface OrgLockTarget { registryFile: string; unitId: string; org: LocalUnitOrg }
export const orgLockFile = (t: Pick<OrgLockTarget, 'registryFile' | 'unitId'>): string => {
  if (!isLocalUnitId(t.unitId)) throw new Error('invalid local Unit id')
  return join(dirname(t.registryFile), `${ORG_LOCK_PREFIX}${t.unitId}.json`)
}

export interface OrgLockRecord {
  schema: 1
  org: LocalUnitOrg
  /** 上一次问到的结论;null = 从没问到过。 */
  member: boolean | null
  /** 上一次问到是什么时候(那时的时钟)。 */
  verifiedAt: number | null
  /** 从上一次问到(没问到过就从第一次运行)起,已经用掉多久。 */
  usedMs: number
  /** 上一次累计时的时钟。 */
  seenAt: number
}
export type OrgLockRead = { state: 'ok'; record: OrgLockRecord } | { state: 'missing' } | { state: 'unreadable' }

export function readOrgLock(t: OrgLockTarget): OrgLockRead {
  let raw: string
  try { raw = readFileSync(orgLockFile(t), 'utf8') } catch (e) { return { state: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' } }
  try {
    const j = JSON.parse(raw) as Partial<OrgLockRecord> | null
    const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
    const ok = j?.schema === 1 && j.org?.id === t.org.id && j.org.accountId === t.org.accountId
      && (j.member === null ? j.verifiedAt === null : typeof j.member === 'boolean' && num(j.verifiedAt)) && num(j.usedMs) && num(j.seenAt)
    return ok ? { state: 'ok', record: j as OrgLockRecord } : { state: 'unreadable' }
  } catch { return { state: 'unreadable' } }
}

const freshRecord = (org: LocalUnitOrg, now: number): OrgLockRecord => ({ schema: 1, org: { id: org.id, accountId: org.accountId }, member: null, verifiedAt: null, usedMs: 0, seenAt: now })
/** 累计到 now。时钟比上次还早 = 被拨回过:这一段不知道多长,记 0,从新的时刻接着累计。 */
export const advanceOrgLock = (r: OrgLockRecord, now: number): OrgLockRecord => ({ ...r, usedMs: r.usedMs + Math.max(0, now - r.seenAt), seenAt: now })

/** null = 可以打开。 */
export function judgeOrgLock(read: OrgLockRead, now: number): OrgLockReason | null {
  if (read.state === 'missing') return null
  if (read.state === 'unreadable') return 'unreadable'
  if (read.record.member === false) return 'removed'
  return advanceOrgLock(read.record, now).usedMs > ORG_LOCK_GRACE_MS ? 'unverified' : null
}
/** 只看,不写。 */
export const orgLockReason = (t: OrgLockTarget, now = Date.now()): OrgLockReason | null => judgeOrgLock(readOrgLock(t), now)

const save = (t: OrgLockTarget, r: OrgLockRecord, mine: () => boolean): void => writeAtomicSync(orgLockFile(t), `${JSON.stringify(r, null, 2)}\n`, mine, 0o600)

/** 累计时间;第一次运行时开始计。读不出的文件不动。 */
export function tickOrgLock(t: OrgLockTarget, now = Date.now()): Promise<OrgLockReason | null> {
  return withRegistryLock(t.registryFile, (mine) => {
    const read = readOrgLock(t)
    if (read.state !== 'unreadable') save(t, read.state === 'ok' ? advanceOrgLock(read.record, now) : freshRecord(t.org, now), mine)
    return judgeOrgLock(read, now)
  })
}

/** 问到了,记下来。askedAt = 发出请求的时刻:别的进程在那之后已经问到过,就以它的为准(这一份可能是更早的情况)。 */
export function recordOrgMembership(t: OrgLockTarget, member: boolean, askedAt: number, now = Date.now()): Promise<OrgLockReason | null> {
  return withRegistryLock(t.registryFile, (mine) => {
    const read = readOrgLock(t)
    if (read.state === 'ok' && read.record.verifiedAt !== null && read.record.verifiedAt > askedAt && read.record.verifiedAt <= now) return judgeOrgLock(read, now)
    if (read.state === 'unreadable') renameSync(orgLockFile(t), `${orgLockFile(t)}.bad-${now}`) // 原样留着
    save(t, { ...freshRecord(t.org, now), member, verifiedAt: now }, mine)
    return member ? null : 'removed'
  })
}

export interface OrgLockGuardDeps {
  target: OrgLockTarget
  /** 这份 Unit 现在的登录;没登录 = null;读不出时抛。 */
  login(): OrgUnitLogin | null
  /** null = 没问到。 */
  orgs(login: OrgUnitLogin, timeoutMs?: number): Promise<OrgMembership[] | null>
  /** 每次核对完、发现该锁时调。 */
  onLocked?(reason: OrgLockReason): void
  log(message: string): void
  now?(): number
}
/** asked = 这一次问到了没有;account = 登录对不对得上(none = 没登录、读不出)。 */
export interface OrgLockCheck { reason: OrgLockReason | null; asked: boolean; account: 'ok' | 'none' | 'other' }

/** 组织的 Unit 自己用的那一份:问云端、记结论、累计期限。 */
export function createOrgLockGuard(d: OrgLockGuardDeps) {
  const now = d.now ?? Date.now
  let last = -Infinity
  let running: Promise<OrgLockCheck> | null = null
  /** 盘写不进去时,这一次运行里照问到的来。 */
  let unsaved: { reason: OrgLockReason | null } | null = null
  const current = (): OrgLockReason | null => (unsaved ? unsaved.reason : orgLockReason(d.target, now()))
  const round = async (timeoutMs?: number): Promise<OrgLockCheck> => {
    last = now()
    let login: OrgUnitLogin | null = null
    try { login = d.login() } catch { /* 不知道 */ }
    const account = !login ? 'none' as const : login.accountId === d.target.org.accountId ? 'ok' as const : 'other' as const
    const askedAt = now()
    const orgs = login && account === 'ok' ? await d.orgs(login, timeoutMs).catch(() => null) : null
    let reason: OrgLockReason | null
    if (orgs) {
      const member = orgs.some((o) => o.id === d.target.org.id)
      try { reason = await recordOrgMembership(d.target, member, askedAt, now()); unsaved = null } catch (e) {
        d.log(`[org-lock] could not save the result: ${(e as Error)?.message || e}`)
        reason = member ? null : 'removed'
        unsaved = { reason }
      }
    } else {
      try { reason = await tickOrgLock(d.target, now()) } catch (e) {
        d.log(`[org-lock] could not save the elapsed time: ${(e as Error)?.message || e}`)
        reason = current()
      }
      if (unsaved) reason = unsaved.reason
    }
    if (reason) d.onLocked?.(reason)
    return { reason, asked: !!orgs, account }
  }
  return {
    current,
    /** 不问云端,只看现在的结论(别的进程可能刚写过)。 */
    look(): OrgLockReason | null {
      const reason = current()
      if (reason) d.onLocked?.(reason)
      return reason
    },
    /** minGapMs = 距上次问不足这么久就跳过,只看现在的结论。 */
    check(minGapMs = 0, timeoutMs?: number): Promise<OrgLockCheck> {
      if (running) return running
      if (minGapMs && now() - last < minGapMs && now() >= last) {
        const reason = current()
        if (reason) d.onLocked?.(reason)
        return Promise.resolve({ reason, asked: false, account: 'ok' })
      }
      running = round(timeoutMs).finally(() => { running = null })
      return running
    },
  }
}
export type OrgLockGuard = ReturnType<typeof createOrgLockGuard>
