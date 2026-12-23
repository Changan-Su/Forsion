import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalUnit, listLocalUnits, localUnitPaths, readLocalUnitMarker, readLocalUnitRegistry, removeLocalUnit, writeLocalUnitMarker, writeLocalUnitRunRecord } from './localUnits'
import { createOrgUnitWatch, ensureOrgUnit, fetchUsableOrgs, orgOfUnit, orgUnitLedgerFile, orgUnitLogin, rebuildOrgUnit, refreshOrgUnitLogin, withOrgUnitCheck, type OrgMembership, type OrgUnitLogin } from './orgUnits'

const jwt = (userId: string, iat: number) => `h.${Buffer.from(JSON.stringify({ userId, iat })).toString('base64url')}.s`
const login = (userId = 'u1', iat = 100): OrgUnitLogin => orgUnitLogin({ cloudUrl: 'https://cloud.example', token: jwt(userId, iat) })!
const ORG = { id: 'org-1', name: 'Example Org' }
let root = ''
let registryFile = ''
let units = ''
let ctx: { registryFile: string; channel: 'dev'; self: null; home: string; defaultParent: string; fallbackName: string }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'forsion-orgunits-')))
  registryFile = join(root, 'ud', 'local-units.json')
  units = join(root, 'units')
  mkdirSync(join(root, 'ud'))
  ctx = { registryFile, channel: 'dev', self: null, home: root, defaultParent: units, fallbackName: 'Organization' }
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const ensure = (over: Partial<Parameters<typeof ensureOrgUnit>[0]> = {}) => ensureOrgUnit({ ...ctx, org: ORG, accountId: login().accountId, login: () => login(), ...over })
const rows = () => { const r = readLocalUnitRegistry(registryFile); return r.state === 'ok' ? r.registry.units : null }
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'))
const folders = () => (existsSync(units) ? readdirSync(units).sort() : [])

describe('建组织的 Unit', () => {
  it('建好就带着登录、配置和组织归属,登记进名册', async () => {
    const r = await ensure()
    expect(r.state).toBe('created')
    const [row] = rows()!
    const p = localUnitPaths(row.path)
    expect(readLocalUnitMarker(row.path)).toMatchObject({ schema: 2, name: 'Example Org', org: { id: 'org-1', accountId: 'https://cloud.example::u1' } })
    expect(readJson(join(p.home, 'auth.json'))).toEqual({ cloudUrl: 'https://cloud.example', token: login().token })
    expect(readJson(join(p.home, 'config.json'))).toEqual({ cloud: { url: 'https://cloud.example' } })
    expect(readJson(join(p.appData, 'tangu-desktop-config.json'))).toEqual({ mode: 'managed' })
    if (process.platform !== 'win32') expect(statSync(join(p.home, 'auth.json')).mode & 0o777).toBe(0o600)
    expect(listLocalUnits(ctx).units).toMatchObject([{ state: 'stopped', org: { id: 'org-1' } }])
  })

  it('重复触发、同时触发都只有一份', async () => {
    const all = await Promise.all([ensure(), ensure(), ensure()])
    expect(all.filter((r) => r.state === 'created')).toHaveLength(1)
    expect((await ensure()).state).toBe('exists')
    expect(rows()).toHaveLength(1)
    expect(folders()).toEqual(['Example Org'])
  })

  it('别的组织、别的账号各有各的;同名文件夹不碰,换个名字', async () => {
    mkdirSync(join(units, 'Example Org'), { recursive: true })
    writeFileSync(join(units, 'Example Org', 'mine.txt'), 'x')
    await ensure()
    await ensure({ org: { id: 'org-2', name: 'Example Org' } })
    await ensure({ accountId: login('u2').accountId, login: () => login('u2') })
    expect(folders()).toEqual(['Example Org', 'Example Org 2', 'Example Org 3', 'Example Org 4'])
    expect(readdirSync(join(units, 'Example Org'))).toEqual(['mine.txt'])
    expect(rows()).toHaveLength(3)
  })

  it('用户从列表移除了,或删了文件夹:不再自动建回来', async () => {
    const r = await ensure()
    rmSync(rows()![0].path, { recursive: true })
    expect((await ensure()).state).toBe('exists')
    expect(await removeLocalUnit({ ...ctx, id: 'unitId' in r ? r.unitId : '' })).toEqual({ ok: true })
    expect((await ensure()).state).toBe('dismissed')
    expect(rows()).toEqual([])
    expect(folders()).toEqual([])
  })

  it('文件夹没了,用户点了重建:换一份新的;文件夹还在、账号不对、组织不在了都不建', async () => {
    const first = await ensure()
    const id = 'unitId' in first ? first.unitId : ''
    const rebuild = (over: Partial<Parameters<typeof rebuildOrgUnit>[0]> = {}, orgs: typeof ORG[] | null = [ORG]) => rebuildOrgUnit({ ...ctx, login: () => login(), ...over }, id, async () => orgs)
    expect((await rebuild()).state).toBe('exists')
    rmSync(rows()![0].path, { recursive: true })
    expect(orgOfUnit(registryFile, id)).toEqual({ id: ORG.id, accountId: login().accountId })
    expect((await rebuild({ login: () => login('u2') })).state).toBe('failed')
    expect((await rebuild({}, null)).state).toBe('unknown')
    expect((await rebuild({}, [])).state).toBe('unknown')
    expect(rows()!.map((r) => r.id)).toEqual([id])
    const made = await rebuild()
    expect(made.state).toBe('created')
    expect(rows()!.map((r) => r.id)).toEqual(['unitId' in made ? made.unitId : ''])
    expect(rows()![0].id).not.toBe(id)
    expect((await ensure()).state).toBe('exists')
    expect(folders()).toEqual(['Example Org'])
  })

  it('用户自己加进来的同一个组织的 Unit 认得出,不另建', async () => {
    const made = await createLocalUnit({ ...ctx, name: 'Brought in', icon: '' })
    const dir = made.ok ? made.unit.path : ''
    writeLocalUnitMarker(dir, { ...readLocalUnitMarker(dir)!, schema: 2, org: { id: ORG.id, accountId: login().accountId } })
    expect((await ensure()).state).toBe('exists')
    expect(rows()).toHaveLength(1)
  })

  it('名册、账本读不出,或名册里有一份的标记读不出 → 什么都不建,原文件不动', async () => {
    writeFileSync(registryFile, '')
    expect((await ensure()).state).toBe('unknown')
    expect(readFileSync(registryFile, 'utf8')).toBe('')
    rmSync(registryFile)

    writeFileSync(orgUnitLedgerFile(registryFile), '{"schema":1,"orgs":[{}]}')
    expect((await ensure()).state).toBe('unknown')
    expect(readFileSync(orgUnitLedgerFile(registryFile), 'utf8')).toBe('{"schema":1,"orgs":[{}]}')
    rmSync(orgUnitLedgerFile(registryFile))

    const made = await createLocalUnit({ ...ctx, name: 'Plain', icon: '' })
    writeFileSync(localUnitPaths(made.ok ? made.unit.path : '').marker, '{')
    expect((await ensure()).state).toBe('unknown')
    expect(folders()).toEqual(['Plain'])
  })

  it('名册里有一份的文件夹已经不在,不耽误建', async () => {
    const made = await createLocalUnit({ ...ctx, name: 'Gone', icon: '' })
    rmSync(made.ok ? made.unit.path : '', { recursive: true })
    expect((await ensure()).state).toBe('created')
  })

  it('上次崩在登记之前:接着用那个文件夹,不留第二份', async () => {
    await ensure()
    const [row] = rows()!
    const p = localUnitPaths(row.path)
    writeFileSync(registryFile, JSON.stringify({ schema: 1, units: [] }))
    const ledger = readJson(orgUnitLedgerFile(registryFile))
    expect(ledger.orgs[0].state).toBe('done')
    writeFileSync(orgUnitLedgerFile(registryFile), JSON.stringify({ ...ledger, orgs: [{ ...ledger.orgs[0], state: 'creating' }] }))
    rmSync(join(p.home, 'auth.json'))
    expect(await ensure()).toEqual({ state: 'created', unitId: row.id })
    expect(existsSync(join(p.home, 'auth.json'))).toBe(true)
    expect(folders()).toEqual(['Example Org'])
    expect(readJson(orgUnitLedgerFile(registryFile)).orgs[0].state).toBe('done')
  })

  it('接着建的时候不碰已经有的文件;那份的标记读不出就停下,账本里的相对路径当读不出', async () => {
    await ensure()
    const p = localUnitPaths(rows()![0].path)
    const ledger = readJson(orgUnitLedgerFile(registryFile))
    const crash = (over = {}) => {
      writeFileSync(registryFile, JSON.stringify({ schema: 1, units: [] }))
      writeFileSync(orgUnitLedgerFile(registryFile), JSON.stringify({ schema: 1, orgs: [{ ...ledger.orgs[0], state: 'creating', ...over }] }))
    }
    crash({ path: 'units/Example Org' })
    expect((await ensure()).state).toBe('unknown')
    const marker = readFileSync(p.marker, 'utf8')
    writeFileSync(p.marker, '{')
    crash()
    expect((await ensure()).state).toBe('unknown')
    writeFileSync(p.marker, marker)
    writeFileSync(join(p.home, 'auth.json'), 'someone else')
    writeFileSync(join(p.home, 'config.json'), '{"mine":1}')
    expect((await ensure()).state).toBe('created')
    expect(readFileSync(join(p.home, 'auth.json'), 'utf8')).toBe('someone else')
    expect(readFileSync(join(p.home, 'config.json'), 'utf8')).toBe('{"mine":1}')
    expect(folders()).toEqual(['Example Org'])
  })

  it('等名册锁的时候换了账号、退出了、登录读不出 → 不建', async () => {
    for (const now of [() => login('u2'), () => null, () => { throw new Error('unreadable') }]) {
      expect((await ensure({ login: now })).state).toBe('unknown')
    }
    expect(folders()).toEqual([])
    expect(existsSync(orgUnitLedgerFile(registryFile))).toBe(false)
  })

  it('组织名当不了文件夹名 → 用缺省名', async () => {
    await ensure({ org: { id: 'org-1', name: '...' } })
    expect(folders()).toEqual(['Organization'])
  })
})

describe('组织列表', () => {
  const answer = (status: number, body: unknown) => fetchUsableOrgs(login(), async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
  it('只留能用的;带的是同一份登录', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ orgs: [{ id: 'a', name: 'A', access: 'write' }, { id: 'b', name: 'B', access: 'read' }, { id: 'c', name: 'C', access: null }] })))
    expect(await fetchUsableOrgs(login(), request)).toEqual([{ id: 'a', name: 'A' }])
    expect(request).toHaveBeenCalledWith('https://cloud.example/api/org/me', expect.objectContaining({ headers: { Authorization: `Bearer ${login().token}` } }))
  })
  it('没连上、不是 200、结构不对 = 不知道(null),不是「没有组织」', async () => {
    expect(await answer(200, { orgs: [] })).toEqual([])
    expect(await answer(404, { orgs: [] })).toBeNull()
    expect(await answer(200, 'not json')).toBeNull()
    expect(await answer(200, {})).toBeNull()
    expect(await answer(200, { orgs: [{ id: 'a', name: 'A', access: 'write' }, { id: 7 }] })).toBeNull()
    expect(await fetchUsableOrgs(login(), async () => { throw new Error('offline') })).toBeNull()
  })
})

describe('打开前补登录', () => {
  const make = async () => { await ensure(); const dir = rows()![0].path; return { dir, org: readLocalUnitMarker(dir)!.org!, auth: join(localUnitPaths(dir).home, 'auth.json') } }
  it('没登录就补上;同一个账号、这边更新就换;一样新或更旧不动', async () => {
    const u = await make()
    writeFileSync(u.auth, JSON.stringify({ cloudUrl: 'https://cloud.example', model: 'm' }))
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 50))).toBe(true)
    expect(readJson(u.auth)).toEqual({ cloudUrl: 'https://cloud.example', model: 'm', token: jwt('u1', 50) })
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 50))).toBe(false)
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 40))).toBe(false)
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 60))).toBe(true)
  })
  it('账号对不上、里面登的是别人、读不出、正开着 → 不动', async () => {
    const u = await make()
    const before = readFileSync(u.auth, 'utf8')
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u2', 900))).toBe(false)
    expect(refreshOrgUnitLogin(u.dir, u.org, null)).toBe(false)
    writeLocalUnitRunRecord(localUnitPaths(u.dir).appData, process.pid)
    expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 900))).toBe(false)
    expect(readFileSync(u.auth, 'utf8')).toBe(before)
    for (const text of ['', JSON.stringify({ cloudUrl: 'https://cloud.example', token: jwt('u2', 1) })]) {
      writeFileSync(u.auth, text)
      expect(refreshOrgUnitLogin(u.dir, u.org, login('u1', 900), () => false)).toBe(false)
      expect(readFileSync(u.auth, 'utf8')).toBe(text)
    }
  })
})

describe('什么时候查', () => {
  it('没登录、登录读不出、列表不知道 → 不建;要建时交代列表是哪个账号的', async () => {
    const make = vi.fn(async (..._a: unknown[]) => ({ state: 'exists' as const, unitId: 'x' }))
    const run = (l: () => OrgUnitLogin | null, orgs: () => Promise<OrgMembership[] | null>) => createOrgUnitWatch({ login: l, orgs, ensure: make, log: () => {} }).check()
    await run(() => null, async () => [{ ...ORG, usable: true }])
    await run(() => { throw new Error('unreadable') }, async () => [{ ...ORG, usable: true }])
    await run(() => login(), async () => null)
    expect(make).not.toHaveBeenCalled()
    await run(() => login(), async () => [{ ...ORG, usable: true }])
    expect(make.mock.calls).toEqual([[ORG, login().accountId]])
    await run(() => login(), async () => [{ ...ORG, usable: false }]) // 到期的组织:在里面,但不建
    expect(make).toHaveBeenCalledTimes(1)
  })
  it('同一时刻只跑一轮;跑的时候又被叫,跑完补一轮;带间隔的不补', async () => {
    let t = 1000
    const orgs = vi.fn(async () => [] as OrgMembership[])
    const w = createOrgUnitWatch({ login: () => login(), orgs, ensure: vi.fn(), log: () => {}, now: () => t })
    await Promise.all([w.check(), w.check(500), w.check()])
    expect(orgs).toHaveBeenCalledTimes(2)
    await w.check(500)
    expect(orgs).toHaveBeenCalledTimes(2)
    t += 600
    await w.check(500)
    expect(orgs).toHaveBeenCalledTimes(3)
  })
  it('加入组织之后立刻查,拉名册时限频查;读请求和别的通道不查', async () => {
    const check = vi.fn(async () => {})
    const call = (channel: string, input?: unknown) => withOrgUnitCheck(channel, async (..._a: unknown[]) => 'answer', check)({}, input)
    expect(await call('cloud:fetch', { path: '/org/join', method: 'POST' })).toBe('answer')
    expect(check).toHaveBeenLastCalledWith()
    await call('units:directory')
    expect(check).toHaveBeenLastCalledWith(60_000)
    check.mockClear()
    for (const i of [{ path: '/org/me' }, { path: '/org/me', method: 'get' }, { path: '/organic', method: 'POST' }, undefined]) await call('cloud:fetch', i)
    await call('units:list')
    expect(check).not.toHaveBeenCalled()
  })
})
