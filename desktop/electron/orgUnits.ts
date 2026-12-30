/**
 * 组织的 Unit:登录的账号加入了组织,就在这台电脑上给它单独建一份 Forsion,带着现在的登录。无 Electron 依赖,vitest 直测。
 * 只有这台电脑的主人那台会调到这里(main.ts 按 isMachineOwner() 接线)。
 *
 * 规矩:
 *   · 组织列表由主进程自己向云端要(fetchUsableOrgs),渲染层最多说一句「去查一下」,不能指定组织;
 *   · 不知道就不建:登录、组织列表、名册、账本读不出,或名册里有一份的标记读不出(它可能就是要找的那份),都什么也不做;
 *   · 按「账号 + 组织」只建一份。判断和建都在名册锁里;
 *   · 账本 org-units.json 在名册旁边,记着建过哪些。用户从列表移除了、删了文件夹,都不再自动建回来;
 *   · 账本先记 creating 再登记名册。半途崩掉的,下次认得那个文件夹,接着登记;
 *   · 登录和配置在登记之前写好:名册里不会出现一份没登录的。
 */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { isValidLocalUnitName, localUnitFolderName, parseLocalUnitOrg, type LocalUnitMarker, type LocalUnitOrg } from '../shared/localUnits'
import { forsionAccountId } from '../shared/forsionAccount'
import {
  localUnitFolderSafe, localUnitOverlap, localUnitParent, localUnitPaths, localUnitRunState, mutateLocalUnitRegistry, readLocalUnitMarkerState,
  writeAtomicSync, writeLocalUnitMarker, type LocalUnitPaths, type LocalUnitsContext,
} from './localUnits'

export const ORG_UNIT_LEDGER = 'org-units.json'
export const orgUnitLedgerFile = (registryFile: string): string => join(dirname(registryFile), ORG_UNIT_LEDGER)
/** 图标取宿主图标名(与 Space 同一套)。 */
const ORG_UNIT_ICON = 'briefcase'
const SAME_NAME_MAX = 50

/** 一次读到的登录;accountId 由它推出。整轮只用这一份,不重读。 */
export interface OrgUnitLogin { cloudUrl: string; token: string; accountId: string }
export function orgUnitLogin(creds: { cloudUrl?: string; token?: string }): OrgUnitLogin | null {
  const { cloudUrl, token } = creds
  if (!cloudUrl || !token) return null
  const accountId = forsionAccountId(cloudUrl, token)
  return accountId ? { cloudUrl, token, accountId } : null
}

// ── 组织列表 ──────────────────────────────────────────────────────────────────────────

export interface OrgSummary { id: string; name: string }
/** 账号所在的组织;usable = access 是 write(试用中或有效)。 */
export interface OrgMembership extends OrgSummary { usable: boolean }

/** `GET /api/org/me`。null = 不知道(没连上、不是 200、结构不对);[] = 确实没有。 */
export async function fetchOrgs(login: OrgUnitLogin, request: (url: string, init: RequestInit) => Promise<Response>, timeoutMs = 15_000): Promise<OrgMembership[] | null> {
  try {
    const res = await request(`${login.cloudUrl.replace(/\/+$/, '')}/api/org/me`, { headers: { Authorization: `Bearer ${login.token}` }, signal: AbortSignal.timeout(timeoutMs) })
    if (res.status !== 200) return null
    const orgs = ((await res.json()) as { orgs?: unknown } | null)?.orgs
    if (!Array.isArray(orgs)) return null
    const out: OrgMembership[] = []
    for (const o of orgs as Array<Record<string, unknown> | null>) {
      if (!o || typeof o.name !== 'string' || !parseLocalUnitOrg({ id: o.id, accountId: login.accountId })) return null
      out.push({ id: o.id as string, name: o.name, usable: o.access === 'write' })
    }
    return out
  } catch { return null }
}
/** 只要能用的。 */
export const fetchUsableOrgs = async (...a: Parameters<typeof fetchOrgs>): Promise<OrgSummary[] | null> =>
  (await fetchOrgs(...a))?.filter((o) => o.usable).map(({ id, name }) => ({ id, name })) ?? null

// ── 账本 ──────────────────────────────────────────────────────────────────────────────

interface LedgerEntry { accountId: string; orgId: string; unitId: string; path: string; state: 'creating' | 'done'; at: number }
interface Ledger { schema: 1; orgs: LedgerEntry[] }

/** null = 读不出(只有 ENOENT 才是空账本)。 */
function readLedger(file: string): Ledger | null {
  let raw: string
  try { raw = readFileSync(file, 'utf8') } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { schema: 1, orgs: [] } : null }
  try {
    const j = JSON.parse(raw) as Partial<Ledger> | null
    const ok = j?.schema === 1 && Array.isArray(j.orgs) && j.orgs.every((o) => !!o && [o.accountId, o.orgId, o.unitId, o.path].every((v) => typeof v === 'string' && v !== '')
      && isAbsolute(o.path) && (o.state === 'creating' || o.state === 'done') && typeof o.at === 'number')
    return ok ? (j as Ledger) : null
  } catch { return null }
}

/** 账本里这台 Unit 属于哪个组织;没有记录 / 账本读不出 = null。文件夹没了、读不到标记时用。 */
export function orgOfUnit(registryFile: string, unitId: string): LocalUnitOrg | null {
  const e = readLedger(orgUnitLedgerFile(registryFile))?.orgs.find((o) => o.unitId === unitId)
  return e ? { id: e.orgId, accountId: e.accountId } : null
}

// ── 建 ────────────────────────────────────────────────────────────────────────────────

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`

/** 给一份从没打开过的 Unit 补齐登录和配置,已经有的文件不碰(上次没建完的,用户可能动过)。
 *  config.json 先写:引擎首启看到「没有 config.json、有 auth.json」会当旧配置收走,等于退出登录。 */
function seedNewUnit(p: LocalUnitPaths, login: OrgUnitLogin): void {
  for (const d of [p.home, p.appData, p.workspace]) mkdirSync(d, { recursive: true })
  const fill = (file: string, content: unknown): void => {
    try { lstatSync(file); return } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    writeAtomicSync(file, json(content), undefined, 0o600)
  }
  fill(join(p.home, 'config.json'), { cloud: { url: login.cloudUrl } })
  fill(join(p.appData, 'tangu-desktop-config.json'), { mode: 'managed' })
  fill(join(p.home, 'auth.json'), { cloudUrl: login.cloudUrl, token: login.token })
}

export interface EnsureOrgUnitInput extends LocalUnitsContext {
  org: OrgSummary
  /** 组织列表是用哪个账号要来的。 */
  accountId: string
  /** 现在的登录(读不出时抛)。拿到名册锁之后再读:等锁的时候可能已经换了账号或退出。 */
  login(): OrgUnitLogin | null
  defaultParent: string
  /** 组织名用不了当文件夹名时(比如只有符号)用它。 */
  fallbackName: string
  now?: number
  newId?: () => string
  /** 用户点了「重新建一份」:这台的标记文件找不到了,另建一份新的;标记还在或读不出就不建。留在原处的文件不动。 */
  rebuild?: string
}
/** created = 这次建的(含接上次没建完的);exists = 早就有;dismissed = 建过、用户移除了;unknown = 有东西读不出,没动;failed = 建不了。 */
export type EnsureOrgUnitResult =
  | { state: 'created' | 'exists' | 'dismissed'; unitId: string }
  | { state: 'unknown' | 'failed'; reason: string }

export async function ensureOrgUnit(ctx: EnsureOrgUnitInput): Promise<EnsureOrgUnitResult> {
  const ledgerFile = orgUnitLedgerFile(ctx.registryFile)
  const org: LocalUnitOrg = { id: ctx.org.id, accountId: ctx.accountId }
  const sameOrg = (o: LocalUnitOrg | undefined): boolean => o?.id === org.id && o.accountId === org.accountId
  const now = ctx.now ?? Date.now()

  const r = await mutateLocalUnitRegistry<EnsureOrgUnitResult>(ctx.registryFile, (reg, mine) => {
    let login: OrgUnitLogin | null
    try { login = ctx.login() } catch { return { result: { state: 'unknown', reason: 'the login is unreadable' } } }
    if (login?.accountId !== org.accountId) return { result: { state: 'unknown', reason: 'the signed-in account changed' } }
    const ledger = readLedger(ledgerFile)
    if (!ledger) return { result: { state: 'unknown', reason: 'the organization Unit ledger is unreadable' } }
    const record = (e: Pick<LedgerEntry, 'unitId' | 'path' | 'state'>): void => {
      const rest = ledger.orgs.filter((o) => o.orgId !== org.id || o.accountId !== org.accountId)
      writeAtomicSync(ledgerFile, json({ schema: 1, orgs: [...rest, { accountId: org.accountId, orgId: org.id, ...e, at: now }] } satisfies Ledger), mine, 0o600)
    }
    const register = (unitId: string, path: string) => ({
      next: { schema: 1 as const, units: [...reg.units, { id: unitId, path, addedAt: now }] },
      result: { state: 'created' as const, unitId },
    })
    let known = ledger.orgs.find((o) => o.orgId === org.id && o.accountId === org.accountId)
    if (ctx.rebuild) {
      const row = reg.units.find((u) => u.id === ctx.rebuild)
      if (!row || known?.unitId !== ctx.rebuild) return { result: { state: 'unknown', reason: 'that Unit is not this organization\'s' } }
      const m = readLocalUnitMarkerState(row.path)
      if (m.state !== 'missing') return { result: m.state === 'valid' ? { state: 'exists', unitId: row.id } : { state: 'unknown', reason: 'its marker is unreadable' } }
      reg = { ...reg, units: reg.units.filter((u) => u.id !== row.id) } // 新的那份登记时一起写回
      known = undefined
    }
    if (known) {
      if (reg.units.some((u) => u.id === known.unitId)) {
        if (known.state === 'creating') record({ unitId: known.unitId, path: known.path, state: 'done' })
        return { result: { state: 'exists', unitId: known.unitId } }
      }
      if (known.state === 'done') return { result: { state: 'dismissed', unitId: known.unitId } }
      // 上次崩在登记之前:从没打开过,文件夹还在就补齐配置、接着登记;文件夹不在了、或那里已经是别的 Unit,就另建一个
      const m = readLocalUnitMarkerState(known.path)
      if (m.state === 'unreadable') return { result: { state: 'unknown', reason: `the marker of Unit ${known.unitId} is unreadable` } }
      if (m.state === 'valid' && m.marker.id === known.unitId && m.marker.channel === ctx.channel && sameOrg(m.marker.org)
        && localUnitFolderSafe(known.path) && !localUnitOverlap(known.path, ctx.guard)) {
        seedNewUnit(localUnitPaths(known.path), login)
        return register(known.unitId, known.path)
      }
    } else {
      // 账本里没有:可能是用户自己「添加已有」加进来的
      let unreadable = ''
      for (const u of reg.units) {
        const m = readLocalUnitMarkerState(u.path)
        if (m.state === 'valid' && m.marker.id === u.id && m.marker.channel === ctx.channel && sameOrg(m.marker.org)) {
          record({ unitId: u.id, path: u.path, state: 'done' })
          return { result: { state: 'exists', unitId: u.id } }
        }
        if (m.state === 'unreadable') unreadable = u.id
      }
      if (unreadable) return { result: { state: 'unknown', reason: `the marker of Unit ${unreadable} is unreadable` } }
    }

    const parent = localUnitParent(ctx.defaultParent, ctx.defaultParent)
    if (!parent) return { result: { state: 'failed', reason: 'the Units folder is not writable' } }
    const name = isValidLocalUnitName(ctx.org.name) ? ctx.org.name.trim() : ctx.fallbackName
    const folder = localUnitFolderName(name)
    if (!folder) return { result: { state: 'failed', reason: 'no usable folder name' } }
    // 同名文件夹不碰,往后加序号
    let target = ''
    for (let n = 1; n <= SAME_NAME_MAX && !target; n++) {
      const dir = join(parent, n === 1 ? folder : `${folder} ${n}`)
      if (localUnitOverlap(dir, ctx.guard)) return { result: { state: 'failed', reason: 'the Units folder overlaps the default data' } }
      try { mkdirSync(dir); target = dir } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    }
    if (!target) return { result: { state: 'failed', reason: 'too many folders with the same name' } }
    const unitId = (ctx.newId ?? randomUUID)()
    try {
      record({ unitId, path: target, state: 'creating' })
      const marker: LocalUnitMarker = { schema: 2, id: unitId, name, icon: ORG_UNIT_ICON, channel: ctx.channel, createdAt: now, org }
      writeLocalUnitMarker(target, marker, mine) // 先写标记再放登录:半途崩掉也认得出这是自己建的
      seedNewUnit(localUnitPaths(target), login)
    } catch (e) {
      try { rmdirSync(target) } catch { /* 只收空文件夹;有标记的下次接着用 */ }
      throw e
    }
    return register(unitId, target)
  }, ctx.lockOptions)
  if (!r.ok) return { state: r.code === 'registry_unreadable' ? 'unknown' : 'failed', reason: r.detail ?? r.code }
  // 名册已落盘,账本从 creating 转 done(没转成的,下次读到「已在名册里」时补)
  if (r.result.state === 'created') await ensureOrgUnit({ ...ctx, rebuild: undefined })
  return r.result
}

/** 组织的 Unit 文件夹被删了,重新建一份空的:组织还在、登录的还是那个账号才建。 */
export async function rebuildOrgUnit(ctx: Omit<EnsureOrgUnitInput, 'org' | 'accountId' | 'rebuild'>, unitId: string, orgs: (login: OrgUnitLogin) => Promise<OrgSummary[] | null>): Promise<EnsureOrgUnitResult> {
  const owner = orgOfUnit(ctx.registryFile, unitId)
  if (!owner) return { state: 'unknown', reason: 'no record of its organization' }
  let login: OrgUnitLogin | null
  try { login = ctx.login() } catch { return { state: 'unknown', reason: 'the login is unreadable' } }
  if (login?.accountId !== owner.accountId) return { state: 'failed', reason: 'signed in to another account' }
  const org = (await orgs(login))?.find((o) => o.id === owner.id)
  if (!org) return { state: 'unknown', reason: 'the organization list is unavailable or no longer includes it' }
  return ensureOrgUnit({ ...ctx, org, accountId: owner.accountId, rebuild: unitId })
}

// ── 已有的那份:补登录 ────────────────────────────────────────────────────────────────

function issuedAt(token: string): number {
  try {
    const iat = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { iat?: unknown }).iat
    return typeof iat === 'number' ? iat : 0
  } catch { return 0 }
}

/** 打开组织的 Unit 之前:它没登录、或同一个账号的登录比这边旧,就换成这边的。里面登的是别的账号、auth.json 读不出、它正开着且有登录 → 不动。 */
export function refreshOrgUnitLogin(dir: string, org: LocalUnitOrg, login: OrgUnitLogin | null, alive?: (pid: number) => boolean): boolean {
  if (!login || login.accountId !== org.accountId || !localUnitFolderSafe(dir)) return false
  const p = localUnitPaths(dir)
  const file = join(p.home, 'auth.json')
  let cur: { cloudUrl?: unknown; token?: unknown } = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    cur = parsed
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false }
  if (cur.token) {
    if (typeof cur.token !== 'string' || typeof cur.cloudUrl !== 'string') return false
    if (forsionAccountId(cur.cloudUrl, cur.token) !== login.accountId || issuedAt(login.token) <= issuedAt(cur.token)) return false
    if (localUnitRunState(p.appData, alive).state !== 'stopped') return false
  }
  mkdirSync(p.home, { recursive: true })
  writeAtomicSync(file, json({ ...cur, cloudUrl: login.cloudUrl, token: login.token }), undefined, 0o600)
  return true
}

// ── 什么时候查 ────────────────────────────────────────────────────────────────────────

export interface OrgUnitWatchDeps {
  /** 现在的登录;没登录 = null;读不出时抛。 */
  login(): OrgUnitLogin | null
  orgs(login: OrgUnitLogin): Promise<OrgMembership[] | null>
  /** 问到了这个账号所在的组织(能用的都建过了)。 */
  onOrgs?(accountId: string, orgs: OrgMembership[], askedAt: number): void | Promise<void>
  ensure(org: OrgSummary, accountId: string): Promise<EnsureOrgUnitResult>
  log(message: string): void
  now?(): number
}
/** 查一轮并补建。同一时刻只跑一轮;跑的时候又来了,跑完再补一轮。minGapMs = 距上次查不足这么久就跳过(窗口拿到焦点那种高频触发用)。 */
export function createOrgUnitWatch(d: OrgUnitWatchDeps): { check(minGapMs?: number): Promise<void> } {
  const now = d.now ?? Date.now
  let last = -Infinity
  let running: Promise<void> | null = null
  let again = false
  const round = async (): Promise<void> => {
    last = now()
    let login: OrgUnitLogin | null
    try { login = d.login() } catch { return }
    if (!login) return
    const askedAt = now()
    const orgs = await d.orgs(login)
    if (!orgs) return
    for (const { usable, ...org } of orgs) {
      if (!usable) continue
      const r = await d.ensure(org, login.accountId)
      if (r.state === 'created') d.log(`[org-units] created a Unit for organization ${org.id}: ${r.unitId}`)
      else if (r.state === 'unknown' || r.state === 'failed') d.log(`[org-units] organization ${org.id}: ${r.state}, ${r.reason}`)
    }
    await d.onOrgs?.(login.accountId, orgs, askedAt)
  }
  return {
    check(minGapMs = 0) {
      if (running) { if (!minGapMs) again = true; return running }
      if (now() - last < minGapMs) return Promise.resolve()
      running = (async () => {
        do { again = false; await round().catch((e) => d.log(`[org-units] check failed: ${(e as Error)?.message || e}`)) } while (again)
      })().finally(() => { running = null })
      return running
    },
  }
}

const isOrgWrite = (input: unknown): boolean => {
  const { path, method } = (input ?? {}) as { path?: unknown; method?: unknown }
  return typeof path === 'string' && /^\/org(\/|$)/.test(path) && typeof method === 'string' && !['GET', 'HEAD'].includes(method.toUpperCase())
}
/** 云端通道的旁听:对 /org 做了写操作(加入、新建组织)之后查一次;拉设备与组织名册(打开账号面板)时也查,一分钟最多一次。只看路径和方法,不改请求和回包。 */
export function withOrgUnitCheck<F extends (...args: any[]) => unknown>(channel: string, fn: F, check: (minGapMs?: number) => Promise<void>): F { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (channel !== 'cloud:fetch' && channel !== 'units:directory') return fn
  return (async (...args: unknown[]) => {
    try { return await fn(...args) } finally {
      if (channel === 'units:directory') void check(60_000)
      else if (isOrgWrite(args[1])) void check()
    }
  }) as unknown as F
}
