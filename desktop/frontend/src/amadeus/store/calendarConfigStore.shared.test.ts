/** store 接上共享那半之后:各个写入点在加载闸下不写共享文件、读到之后才合;留本机的库和以前一样一个请求都不发。 */
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { SettingsRead, SettingsWrite } from './calendarSettingsIo'
import type { SettingsKey } from './calendarSettingsSync'
import type { resolveCalendarSettingsKey } from './calendarSettingsKey'

const V = '/fixture/vault'
const accountKey = (acct: string) => createHash('sha256').update(acct).digest('hex').slice(0, 32)
const scopedKey = (acct: string) => 'amadeus.calendar.cfg.account.mirror.' + encodeURIComponent(JSON.stringify([accountKey(acct), V]))
const mergedKey = (acct: string) => 'amadeus.calendar.cfg.account.merged.' + encodeURIComponent(JSON.stringify([accountKey(acct), V]))
let account: string | null
let useRealKey: boolean
let willChange: (() => void) | undefined
let authChanged: ((state: { loggedIn: boolean }) => void) | undefined
let relayChanged: (() => void) | undefined
const KEY = 'amadeus.calendar.cfg'
const srv = {
  doc: null as DbFile | null,
  ver: 0,
  mode: 'absent' as 'ok' | 'absent',
  key: { kind: 'sync', acct: 'A' } as SettingsKey,
}
const read = vi.fn(async (_accountKey?: string): Promise<SettingsRead> => {
  if (srv.mode !== 'ok') return { status: 'unknown' } // 旧引擎:这条接口 404
  return srv.doc ? { status: 'ok', data: JSON.parse(JSON.stringify(srv.doc)), version: `v${srv.ver}` } : { status: 'missing' }
})
const write = vi.fn(async (data: DbFile, version: string | null): Promise<SettingsWrite> => {
  if (srv.mode !== 'ok') return { status: 'unknown' }
  if (version !== (srv.doc ? `v${srv.ver}` : null)) return { status: 'conflict', current: await read() }
  srv.doc = JSON.parse(JSON.stringify(data))
  srv.ver++
  return { status: 'ok', version: `v${srv.ver}` }
})
const resolveKey = vi.fn(async (): Promise<SettingsKey> => srv.key)
vi.mock('./calendarSettingsIo', () => ({ engineSettingsTransport: { read: (key: string) => read(key), write: (d: DbFile, v: string | null) => write(d, v) } }))
vi.mock('../../services/accountTransition', () => ({ onAccountWillChange: (cb: () => void) => { willChange = cb } }))
vi.mock('./calendarSettingsKey', async (orig) => {
  const actual = await orig<{ resolveCalendarSettingsKey: typeof resolveCalendarSettingsKey }>()
  return { resolveCalendarSettingsKey: (root: string) => useRealKey ? actual.resolveCalendarSettingsKey(root) : resolveKey() }
})
// 登录的账号:同步那半每个 await 之后都核对它(和库键里的账号对不上 = 整轮作废)
vi.mock('../../services/engine/targets', async (orig) => ({
  ...(await orig<typeof import('../../services/engine/targets')>()),
  accountStorageId: () => account,
  onAccountStorageChanged: (cb: () => void) => { relayChanged = cb },
  homeKind: () => 'local',
}))

const boot = async () => import('./calendarConfigStore')
const disk = (): Record<string, Record<string, unknown>> => JSON.parse(localStorage.getItem(scopedKey('A')) ?? '{}')

const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  account = 'A'
  useRealKey = false
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, tangu: {
    authStatus: async () => ({ loggedIn: account !== null }),
    onAuthChanged: (cb: typeof authChanged) => { authChanged = cb },
  } })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
    get length() { return data.size },
    key: (i: number) => [...data.keys()][i] ?? null,
  })
  vi.resetModules()
  srv.doc = null; srv.ver = 0; srv.mode = 'absent'; srv.key = { kind: 'sync', acct: 'A' }
  read.mockClear(); write.mockClear(); resolveKey.mockClear()
  vi.useFakeTimers()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const settle = async (m: Awaited<ReturnType<typeof boot>>): Promise<void> => {
  await vi.runOnlyPendingTimersAsync()
  await m.calendarSettingsSync.tick(V)
}

it('waits for a confirmed calendar source and wakes on a missing settings file without seeding it', async () => {
  const m = await boot()
  const checked = vi.fn()
  const release = m.calendarSettingsSync.acquire(() => V, checked)
  try {
    await settle(m)
    expect(checked).toHaveBeenCalled()
    expect(m.calendarDefaultKnown(V)).toBe(false)
    checked.mockClear()
    srv.mode = 'ok'
    await m.calendarSettingsSync.tick(V)
    expect(checked).toHaveBeenCalledOnce()
    expect(m.calendarDefaultKnown(V)).toBe(true)
    expect(write).not.toHaveBeenCalled()
  } finally {
    release()
  }
  checked.mockClear()
  await m.calendarSettingsSync.tick(V)
  expect(checked).not.toHaveBeenCalled()
})

describe('加载闸(接口不存在 = 旧引擎)', () => {
  it('migrate / 定色播种 / ensureMember / addMember / migratePath / 颜色显隐缺省 都不写共享文件;镜像照写,界面照旧', async () => {
    const m = await boot()
    await m.calendarSettingsSync.tick(V)
    const st = m.useCalendarConfig.getState
    st().migrate(V, [{ dbPath: 'old.db', dateCol: 'd' }])
    st().ensureColors(V, ['human://CALENDAR.db', 'old.db', 'ics://1'], true)
    st().addMember(V, 'plug.db', 'pd', undefined, { auto: true }) // 插件 ensureMember 的口径
    st().addMember(V, 'mine.db', 'md') // 日历设置 / 数据库块里的「加入日历」
    st().migratePath(V, 'old.db', 'renamed.db') // dbFileOps 改名
    st().setColor(V, 'mine.db', '#abcdef')
    st().toggleHidden(V, 'renamed.db')
    st().setDefault(V, 'mine.db')
    await settle(m)
    await settle(m)
    expect(write).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalled()
    const v = st().byVault[V]
    expect(Object.keys(v.members).sort()).toEqual(['mine.db', 'plug.db', 'renamed.db'])
    expect(v.colors).toEqual({ 'mine.db': '#abcdef' })
    expect(disk()[V]).toMatchObject({ members: v.members, colors: v.colors, hidden: ['renamed.db'], defaultDbPath: 'mine.db', migrated: true })
    expect(localStorage.getItem(mergedKey('A'))).toBeNull()

    // 接口上线(引擎升级):读到之后才合,一次写进去
    srv.mode = 'ok'
    await settle(m)
    expect(write).toHaveBeenCalledTimes(1)
    const { docToVaultCfg } = await import('./calendarSettingsDoc')
    const shared = docToVaultCfg(srv.doc!)
    expect(Object.keys(shared.members).sort()).toEqual(['mine.db', 'plug.db', 'renamed.db'])
    expect(shared.colors).toEqual({ 'mine.db': '#abcdef' })
    expect(shared.hidden).toEqual(['renamed.db'])
    expect(shared.defaultDbPath).toBe('mine.db')
    expect(Object.keys(shared.autoColors ?? {}).sort()).toEqual(['human://CALENDAR.db', 'renamed.db'])
    expect(JSON.stringify(srv.doc)).not.toContain('ics://')
    expect(localStorage.getItem(mergedKey('A'))).toBe('true')
    expect(st().byVault[V].autoColors?.['ics://1']).toBeTruthy() // 本机独有的留在内存和镜像里
    expect(disk()[V].owner).toBe(accountKey('A'))
  })
})

describe('读到之后', () => {
  const seeded = async () => {
    srv.mode = 'ok'
    const m = await boot()
    await m.calendarSettingsSync.tick(V)
    const st = m.useCalendarConfig.getState
    st().migrate(V, [])
    st().ensureColors(V, ['a.db'], true)
    await settle(m)
    expect(m.calendarSettingsSync.isShared(V)).toBe(true)
    return m
  }
  it('定色:随账号走的库不拿盘上旧镜像的自动色盖内存', async () => {
    const m = await seeded()
    const st = m.useCalendarConfig.getState
    const d = disk()
    d[V] = { ...d[V], autoColors: { ...(d[V].autoColors as object), 'n.db': '#5c9bd1' } } // 旧镜像里留着的别的色
    localStorage.setItem(scopedKey('A'), JSON.stringify(d))
    st().ensureColors(V, ['a.db', 'n.db'], false)
    const planned = m.planAutoColors({ colors: {}, autoColors: { 'a.db': m.EVENT_PALETTE[0] } }, ['a.db', 'n.db'], false)!
    expect(st().byVault[V].autoColors?.['n.db']).toBe(planned['n.db'])
    expect(planned['n.db']).not.toBe('#5c9bd1')
  })
  it('别的窗口写的镜像不盖从共享文件读到的更新值,本机独有项照收', async () => {
    const m = await seeded()
    const st = m.useCalendarConfig.getState
    st().setColor(V, 'a.db', '#111111')
    await settle(m)
    // 另一台设备把它改了,这个窗口重读到了
    const { applySettingOps } = await import('./calendarSettingsDoc')
    srv.doc = applySettingOps(srv.doc!, [{ t: 'set', k: 'sync|color|a.db', v: '#222222' }])
    srv.ver++
    await settle(m)
    expect(st().byVault[V].colors['a.db']).toBe('#222222')
    // 同一台机器的另一个窗口还拿着旧内存,整份写了镜像
    const d = disk()
    localStorage.setItem(scopedKey('A'), JSON.stringify({ ...d, [V]: { ...d[V], colors: { 'a.db': '#111111', 'ics://x': '#333333' } } }))
    const seen: string[] = []
    const off = m.useCalendarConfig.subscribe((x) => { seen.push(x.byVault[V]?.colors['a.db']) })
    m.onCalendarCfgStorage(scopedKey('A'))
    off()
    expect(st().byVault[V].colors).toEqual({ 'a.db': '#222222', 'ics://x': '#333333' })
    expect(seen).not.toContain('#111111') // 中间也不闪回旧值
  })
  it('退役镜像迁移保留共享设置、显式恢复显示和本机迁移记录', async () => {
    const m = await seeded()
    const st = m.useCalendarConfig.getState
    const mirror = '/Mirror'
    const cloud = 'cloud://notes'
    const from = `otherside:${mirror}/Events.db`
    const to = `otherside:${cloud}/Events.db`
    st().setColor(V, 'a.db', '#222222')
    st().setColor(V, from, '#333333')
    st().toggleHidden(V, from)
    st().toggleHidden(V, to)
    st().toggleHidden(V, to)
    await settle(m)
    write.mockClear()

    const d = disk()
    localStorage.setItem(scopedKey('A'), JSON.stringify({ ...d, [V]: { ...d[V], colors: { 'a.db': '#111111', [from]: '#333333' } } }))
    st().migrateRetiredCalendarKeys(V, 'A', mirror, cloud, ['Events.db'])
    expect(st().byVault[V].colors).toEqual({ 'a.db': '#222222', [from]: '#333333', [to]: '#333333' })
    expect(st().byVault[V].hidden).toEqual([from])

    const { applySettingOps } = await import('./calendarSettingsDoc')
    srv.doc = applySettingOps(srv.doc!, [{ t: 'set', k: 'sync|color|a.db', v: '#444444' }])
    srv.ver++
    await settle(m)
    expect(st().byVault[V].colors).toEqual({ 'a.db': '#444444', [from]: '#333333', [to]: '#333333' })
    expect(st().byVault[V].shownCloudCalendars).toEqual([to])
    expect(st().byVault[V].retiredMirrorCalendars).toEqual({ [JSON.stringify(['A', mirror, cloud])]: ['Events.db'] })
    st().clearColor(V, to)
    st().migrateRetiredCalendarKeys(V, 'A', mirror, cloud, ['Events.db'])
    expect(st().byVault[V].colors[to]).toBeUndefined()
    expect(write).not.toHaveBeenCalled()
  })
})

describe('留本机的库:和以前一样', () => {
  it('不读不写共享文件,也不多写 localStorage 别的键', async () => {
    account = null
    srv.key = { kind: 'local' }
    srv.mode = 'ok'
    const m = await boot()
    const st = m.useCalendarConfig.getState
    st().addMember(V, 'a.db', 'd')
    await settle(m)
    st().setColor(V, 'a.db', '#123123')
    st().migrate(V, [{ dbPath: 'b.db', dateCol: 'x' }])
    st().ensureColors(V, ['a.db', 'b.db'], true)
    st().migratePath(V, 'b.db', 'c.db')
    st().addMember(V, 'p.db', 'd', undefined, { auto: true })
    await settle(m)
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect([...data.keys()].filter((k) => k.startsWith(KEY))).toEqual([KEY])
    expect(m.calendarSettingsSync.isShared(V)).toBe(false)
  })
  it('别的窗口写的镜像照旧整份收(不是随账号走的库)', async () => {
    account = null
    srv.key = { kind: 'local' }
    const m = await boot()
    m.useCalendarConfig.getState().setColor(V, 'a.db', '#000000')
    await settle(m)
    localStorage.setItem(KEY, JSON.stringify({ [V]: { colors: { 'a.db': '#ffffff' }, hidden: [], defaultDbPath: null, members: {} } }))
    m.onCalendarCfgStorage(KEY)
    expect(m.useCalendarConfig.getState().byVault[V].colors).toEqual({ 'a.db': '#ffffff' })
  })
})

describe('换号和分区镜像', () => {
  const vault = (acct: string, color: string) => ({
    colors: { 'tasks.db': color }, hidden: [], defaultDbPath: null, members: { [`${acct}.db`]: { dateCol: 'date' } },
    migrated: true, autoColors: {}, owner: accountKey(acct),
  })
  const setAccount = (acct: string | null): void => {
    account = acct
    srv.key = acct ? { kind: 'sync', acct } : { kind: 'local' }
    authChanged?.({ loggedIn: !!acct })
    relayChanged?.()
  }

  it('7e 刚登录的 B 关闭同步仍读写账号分区，设备设置原字节保留', async () => {
    account = null
    useRealKey = true
    srv.mode = 'ok'
    window.amadeus = { listVaults: async () => [
      { root: V, name: 'Fixture', display: V, current: true, sync: false, pinned: true, exists: true },
    ] } as typeof window.amadeus
    const device = JSON.stringify({ [V]: { ...vault('device', '#0000ff'), owner: undefined } })
    localStorage.setItem(KEY, device)
    const m = await boot()
    const current = () => m.useCalendarConfig.getState().byVault[V]
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#0000ff')
    setAccount('B')
    await m.calendarSettingsSync.tick(V)
    expect(read).toHaveBeenLastCalledWith(accountKey('B'))
    expect(write).not.toHaveBeenCalled()
    expect(current()?.colors['tasks.db']).toBeUndefined()
    m.useCalendarConfig.getState().setColor(V, 'tasks.db', '#00ff00')
    m.useCalendarConfig.getState().addMember(V, 'tasks.db', 'date')
    await m.calendarSettingsSync.tick(V)
    const { docToVaultCfg } = await import('./calendarSettingsDoc')
    expect(docToVaultCfg(srv.doc!)).toMatchObject({ colors: { 'tasks.db': '#00ff00' }, members: { 'tasks.db': { dateCol: 'date' } } })
    setAccount(null)
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#0000ff')
    expect(current()?.members['tasks.db']).toBeUndefined()
    expect(localStorage.getItem(KEY)).toBe(device)
    setAccount('B')
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#00ff00')
  })

  it('登录账号打开无默认库绑定的库时，也从自己的库镜像读写', async () => {
    srv.key = { kind: 'local' }
    localStorage.setItem(KEY, JSON.stringify({ [V]: { ...vault('device', '#0000ff'), owner: undefined } }))
    const m = await boot()
    await m.calendarSettingsSync.tick(V)
    expect(m.useCalendarConfig.getState().byVault[V]?.colors['tasks.db']).toBeUndefined()
    m.useCalendarConfig.getState().setColor(V, 'tasks.db', '#00ff00')
    expect(disk()[V]).toMatchObject({ colors: { 'tasks.db': '#00ff00' } })
    expect(JSON.parse(localStorage.getItem(KEY)!)[V].colors).toEqual({ 'tasks.db': '#0000ff' })
    expect(write).not.toHaveBeenCalled()
  })

  it('换号首帧撤掉旧颜色和成员，A → B → A 各自恢复自己的镜像', async () => {
    localStorage.setItem(KEY, JSON.stringify({ [V]: { ...vault('legacy', '#000000'), owner: 'A' } }))
    localStorage.setItem(scopedKey('A'), JSON.stringify({ [V]: vault('A', '#aaaaaa') }))
    const m = await boot()
    const current = () => m.useCalendarConfig.getState().byVault[V]
    const seen: Array<string | undefined> = []
    const off = m.useCalendarConfig.subscribe((s) => seen.push(s.byVault[V]?.colors['tasks.db']))
    expect(current()).toBeUndefined()
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#aaaaaa')
    seen.length = 0
    willChange?.()
    expect(current()).toBeUndefined()
    setAccount('B')
    await m.calendarSettingsSync.tick(V)
    expect(current()?.members).toEqual({})
    expect(seen).not.toContain('#aaaaaa')
    expect(seen).not.toContain('#000000')
    m.useCalendarConfig.getState().setColor(V, 'tasks.db', '#bbbbbb')
    willChange?.()
    setAccount('A')
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#aaaaaa')
    expect(current()?.members).toEqual({ 'A.db': { dateCol: 'date' } })
    willChange?.()
    setAccount('B')
    await m.calendarSettingsSync.tick(V)
    expect(current()?.colors['tasks.db']).toBe('#bbbbbb')
    off()
  })

  it('两窗口只接收当前账号的镜像通知，未登录编辑留设备', async () => {
    const first = await boot()
    await first.calendarSettingsSync.tick(V)
    first.useCalendarConfig.getState().setColor(V, 'tasks.db', '#aaaaaa')
    vi.resetModules()
    const second = await boot()
    await second.calendarSettingsSync.tick(V)
    expect(second.useCalendarConfig.getState().byVault[V]?.colors['tasks.db']).toBe('#aaaaaa')
    willChange?.()
    setAccount('B')
    await second.calendarSettingsSync.tick(V)
    second.onCalendarCfgStorage(scopedKey('A'))
    expect(second.useCalendarConfig.getState().byVault[V]?.colors['tasks.db']).toBeUndefined()
    second.useCalendarConfig.getState().setColor(V, 'tasks.db', '#bbbbbb')
    expect(first.useCalendarConfig.getState().byVault[V]?.colors['tasks.db']).toBe('#aaaaaa')
    willChange?.()
    setAccount(null)
    await second.calendarSettingsSync.tick(V)
    second.useCalendarConfig.getState().setColor(V, 'device.db', '#cccccc')
    willChange?.()
    setAccount('B')
    await second.calendarSettingsSync.tick(V)
    expect(second.useCalendarConfig.getState().byVault[V]?.colors).toEqual({ 'tasks.db': '#bbbbbb' })
    expect(JSON.parse(localStorage.getItem(KEY)!)[V].colors).toEqual({ 'device.db': '#cccccc' })
  })
})
