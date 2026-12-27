import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORG_LOCK_CHANNELS } from '../shared/orgLock'
import { ORG_LOCK_GRACE_MS, createOrgLockGuard, orgLockFile, orgLockReason, readOrgLock, recordOrgMembership, tickOrgLock, type OrgLockTarget } from './orgLock'
import { orgLockLogin, type OrgLockLoginInput } from './orgLockLogin'
import { fetchOrgs, orgUnitLogin, type OrgUnitLogin } from './orgUnits'

const DAY = 24 * 3600_000
const T0 = 1_800_000_000_000
const jwt = (userId: string) => `h.${Buffer.from(JSON.stringify({ userId, iat: 1 })).toString('base64url')}.s`
const login = (userId = 'u1'): OrgUnitLogin => orgUnitLogin({ cloudUrl: 'https://cloud.example', token: jwt(userId) })!
let root = ''
let t: OrgLockTarget
let clock = T0

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'forsion-orglock-')))
  clock = T0
  t = { registryFile: join(root, 'local-units.json'), unitId: '11111111-1111-4111-8111-111111111111', org: { id: 'org-1', accountId: login().accountId } }
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

type Answer = Response | Error | (() => Response)
const reply = (orgs: unknown, status = 200) => new Response(JSON.stringify({ orgs }), { status })
const mine = (access = 'write') => reply([{ id: 'org-1', name: 'Example Org', access }])
/** 从登录、请求到落盘都走真的,只换掉网络和时钟。 */
function guard(o: { login?: () => OrgUnitLogin | null; onLocked?: (r: string) => void } = {}) {
  let answer: Answer = new Error('offline')
  const request = vi.fn(async () => { if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer() : answer })
  const g = createOrgLockGuard({ target: t, login: o.login ?? (() => login()), orgs: (l, ms) => fetchOrgs(l, request, ms), onLocked: o.onLocked, log: () => {}, now: () => clock })
  return { g, request, ask: (a: Answer) => { answer = a; return g.check() } }
}

describe('锁不锁', () => {
  it('200,列表里没有这个组织:锁,原因 removed', async () => {
    const onLocked = vi.fn()
    const { ask } = guard({ onLocked })
    expect(await ask(reply([{ id: 'org-2', name: 'Other', access: 'write' }]))).toMatchObject({ reason: 'removed', asked: true })
    expect(onLocked).toHaveBeenCalledWith('removed')
    expect((await ask(reply([]))).reason).toBe('removed')
    expect(orgLockReason(t, clock)).toBe('removed') // 落了盘,重新启动还是锁着
  })

  it('200,列表里有(包括只读、过期、冻结):不锁,记下核对时间', async () => {
    for (const access of ['write', 'read', 'expired', 'frozen']) {
      clock += DAY
      expect((await guard().ask(mine(access))).reason).toBeNull()
      expect(readOrgLock(t)).toMatchObject({ state: 'ok', record: { member: true, verifiedAt: clock, usedMs: 0 } })
    }
  })

  it('非 200、断网、坏形状、401、没登录、登录读不出:保持上一次的结论', async () => {
    const bad: Answer[] = [reply([], 500), reply([], 401), reply([], 403), new Error('timeout'), reply('nope'), reply([{ id: 'org-2' }]), new Response('<html>', { status: 200 }), new Response('null', { status: 200 })]
    for (const [first, want] of [[mine(), null], [reply([]), 'removed']] as const) {
      await guard().ask(first)
      const { ask, request } = guard()
      for (const a of bad) expect(await ask(a)).toMatchObject({ reason: want, asked: false, account: 'ok' })
      expect(request).toHaveBeenCalledTimes(bad.length)
      expect(await guard({ login: () => null }).ask(mine())).toMatchObject({ reason: want, asked: false, account: 'none' })
      expect(await guard({ login: () => { throw new Error('unreadable') } }).ask(reply([]))).toMatchObject({ reason: want, asked: false, account: 'none' })
    }
  })

  it('距上次核对成功超过 14 天:锁,原因 unverified;核对成功就解开', async () => {
    await guard().ask(mine())
    clock += ORG_LOCK_GRACE_MS
    expect((await guard().ask(new Error('offline'))).reason).toBeNull()
    clock += 1
    expect((await guard().ask(new Error('offline'))).reason).toBe('unverified')
    expect((await guard().ask(mine())).reason).toBeNull()
    clock += 13 * DAY
    expect((await guard().ask(new Error('offline'))).reason).toBeNull()
  })

  it('状态文件损坏:要求核对,原文件不动;核对成功后原件挪到一旁', async () => {
    for (const raw of ['', '{"schema":1', '{"schema":2}', JSON.stringify({ schema: 1, org: { id: 'org-9', accountId: 'x' }, member: true, verifiedAt: T0, usedMs: 0, seenAt: T0 })]) {
      writeFileSync(orgLockFile(t), raw)
      expect((await guard().ask(new Error('offline'))).reason).toBe('unreadable')
      expect(readFileSync(orgLockFile(t), 'utf8')).toBe(raw)
      clock += 1000
      expect((await guard().ask(mine())).reason).toBeNull()
      expect(readFileSync(`${orgLockFile(t)}.bad-${clock}`, 'utf8')).toBe(raw)
      expect(orgLockReason(t, clock)).toBeNull()
    }
  })

  it('状态文件读不出(不是不存在):当不知道,不当没有', async () => {
    mkdirSync(orgLockFile(t))
    expect((await guard().ask(new Error('offline'))).reason).toBe('unreadable')
  })
})

describe('期限', () => {
  it('升级后第一次运行不锁,从这时起算 14 天', async () => {
    expect(orgLockReason(t, clock)).toBeNull()
    expect(await tickOrgLock(t, clock)).toBeNull()
    expect(readOrgLock(t)).toMatchObject({ state: 'ok', record: { member: null, verifiedAt: null, seenAt: T0 } })
    expect(await tickOrgLock(t, clock + ORG_LOCK_GRACE_MS)).toBeNull()
    expect(await tickOrgLock(t, clock + ORG_LOCK_GRACE_MS + 1)).toBe('unverified')
  })

  it('时钟往回拨:用掉的不退还,之后照样往上累计', async () => {
    await recordOrgMembership(t, true, clock, clock)
    await tickOrgLock(t, clock + 10 * DAY)
    expect(await tickOrgLock(t, clock - 30 * DAY)).toBeNull()
    expect(await tickOrgLock(t, clock - 26 * DAY)).toBeNull()
    expect(await tickOrgLock(t, clock - 26 * DAY + 1)).toBe('unverified')
  })

  it('往前跳再拨回来:照样锁着,联网核对成功就恢复', async () => {
    await recordOrgMembership(t, true, clock, clock)
    expect(await tickOrgLock(t, clock + 400 * DAY)).toBe('unverified')
    expect(await tickOrgLock(t, clock)).toBe('unverified')
    expect(await recordOrgMembership(t, true, clock, clock)).toBeNull()
    expect(await tickOrgLock(t, clock + DAY)).toBeNull()
  })

  it('时钟在未来时问到过,拨回来以后新的结论照样算数', async () => {
    await recordOrgMembership(t, true, clock + 400 * DAY, clock + 400 * DAY)
    expect(await recordOrgMembership(t, false, clock, clock)).toBe('removed')
    expect(orgLockReason(t, clock)).toBe('removed')
  })
})

describe('谁问到的', () => {
  it('登录的是别的账号:不去问,既不锁也不解锁', async () => {
    for (const [member, answer, want] of [[true, reply([]), null], [false, mine(), 'removed']] as const) {
      clock += 1000
      await recordOrgMembership(t, member, clock, clock)
      const other = guard({ login: () => login('u2') })
      expect(await other.ask(answer)).toMatchObject({ reason: want, asked: false, account: 'other' })
      expect(other.request).not.toHaveBeenCalled()
    }
  })

  it('先发出、后到的旧回答,不盖掉别的进程后来问到的', async () => {
    await recordOrgMembership(t, false, clock + 10, clock + 20)
    expect(await recordOrgMembership(t, true, clock, clock + 30)).toBe('removed')
    expect(await recordOrgMembership(t, true, clock + 40, clock + 50)).toBeNull()
  })

  it('别的进程写了「该锁」,这边不问云端也看得到', async () => {
    const onLocked = vi.fn()
    const { g, request } = guard({ onLocked })
    expect(g.look()).toBeNull()
    await recordOrgMembership(t, false, clock, clock)
    expect(g.look()).toBe('removed')
    expect(onLocked).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  })

  it('结论写不进盘:这一次运行里照问到的来', async () => {
    const { g, ask } = guard()
    rmSync(root, { recursive: true, force: true })
    writeFileSync(root, 'not a folder')
    expect((await ask(reply([]))).reason).toBe('removed')
    expect((await ask(new Error('offline'))).reason).toBe('removed')
    expect(g.current()).toBe('removed')
  })

  it('窗口反复拿到焦点,十分钟内只问一次', async () => {
    const { g, request, ask } = guard()
    await ask(mine())
    await g.check(600_000)
    expect(request).toHaveBeenCalledTimes(1)
    clock += 600_000
    await g.check(600_000)
    expect(request).toHaveBeenCalledTimes(2)
  })
})

it('重新加入后解开,Unit 文件夹里的东西逐字节不变', async () => {
  const unit = join(root, 'unit')
  mkdirSync(join(unit, 'home'), { recursive: true })
  mkdirSync(join(unit, 'Forsion'))
  const bytes = Buffer.from([0, 1, 2, 255, 10, 13])
  const files = ['forsion-unit.json', 'home/auth.json', 'home/state.db', 'Forsion/note.md']
  for (const f of files) writeFileSync(join(unit, f), Buffer.concat([Buffer.from(f), bytes]))
  await guard().ask(mine())
  expect((await guard().ask(reply([]))).reason).toBe('removed')
  clock += 40 * DAY
  expect((await guard().ask(new Error('offline'))).reason).toBe('removed')
  expect((await guard().ask(mine())).reason).toBeNull()
  for (const f of files) expect(readFileSync(join(unit, f))).toEqual(Buffer.concat([Buffer.from(f), bytes]))
  expect((readdirSync(unit, { recursive: true }) as string[]).length).toBe(files.length + 2)
})

describe('锁定窗口里的登录', () => {
  const run = (polls: Array<Response | Error>, over: Partial<OrgLockLoginInput> = {}) => {
    const onCode = vi.fn()
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('/start')) return Response.json({ verification_uri: 'https://cloud.example/cli', user_code: 'AB CD', device_code: 'd', interval: 1, expires_in: 5 })
      const r = polls.shift() ?? Response.json({ status: 'pending' })
      if (r instanceof Error) throw r
      return r
    })
    return { onCode, request, result: orgLockLogin({ cloudUrl: 'https://cloud.example/', accountId: login().accountId, request, onCode, signal: new AbortController().signal, sleep: async () => {}, ...over }) }
  }
  const approved = (user: string) => Response.json({ status: 'approved', token: jwt(user) })

  it('批准了、是同一个账号:收下;中间断一次网不算失败', async () => {
    const r = run([Response.json({ status: 'pending' }), new Error('offline'), approved('u1')])
    expect(await r.result).toEqual({ state: 'ok', login: login() })
    expect(r.onCode).toHaveBeenCalledWith('https://cloud.example/cli?code=AB%20CD', 'AB CD')
  })
  it('登成别的账号、过期、连不上、取消:都不给登录', async () => {
    expect(await run([approved('u2')]).result).toEqual({ state: 'other' })
    expect(await run([new Response('', { status: 410 })]).result).toEqual({ state: 'expired' })
    expect(await run([]).result).toEqual({ state: 'expired' })
    expect(await run([], { request: async () => { throw new Error('offline') } }).result).toEqual({ state: 'failed' })
    expect(await run([], { request: async () => Response.json({ verification_uri: 'file:///etc', user_code: 'x', device_code: 'd' }) }).result).toEqual({ state: 'failed' })
    const ctl = new AbortController()
    expect(await run([approved('u1')], { signal: ctl.signal, sleep: async () => ctl.abort() }).result).toEqual({ state: 'cancelled' })
  })
})

it('preload 的通道名和主进程一致', () => {
  const src = readFileSync(join(__dirname, 'orgLockPreload.ts'), 'utf8')
  for (const c of Object.values(ORG_LOCK_CHANNELS)) expect(src).toContain(`'${c}'`)
})
