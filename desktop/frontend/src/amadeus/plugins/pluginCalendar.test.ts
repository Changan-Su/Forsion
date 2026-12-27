// @vitest-environment happy-dom
/** ctx.calendar 的 'calendar' 能力档(2026-10-17):快照里的成员 / 叠加源 / 颜色和宿主日历一致;叠加源的计时器与日历视图
 *  共用、最后一个使用者走了才停;写口的信任边界(颜色写法、路径只认表或叠加源、成员列类型、叠加源不能当成员 / 默认);
 *  插件停用后订阅不再回调、写口一律 false;设置按 vaultRoot 存(和宿主日历同一个键)。
 *  负对照(10-17 实跑红):释放函数不判 released → 计时器那条红;subscribe 不去重 → 「loading 位」红;
 *  legendPath 不查叠加源 → 改色那条红;setMember 不查列类型 → 成员那条红;vault 键用 `side:root` → 写口五条全红;
 *  回调前不看 scope.alive() → 「停用后」红;订阅不做一次性迁移 / removeMember 不看迁移 → 「迁移」那条红;
 *  签名不含语言 → 「切语言」红;ics.add 不查协议 / 不去重、importText 不查大小、refresh 恒 true、add 不看 alive → ics 三条各红。 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { AgentScheduleInfo } from '../../types'

let human: DbFile | null = null
let humanVersion = 'h0'
const humanWrite = vi.fn(async (data: DbFile, version: string) => {
  if (version !== humanVersion) return { ok: false as const }
  human = structuredClone(data); humanVersion += '+'
  return { ok: true as const, version: humanVersion }
})
let humanMissing: 'absent' | 'unknown' = 'absent'
const humanRead = vi.fn(async () => human ? { status: 'ok' as const, path: 'human://CALENDAR.db', data: structuredClone(human), version: humanVersion } : { status: 'missing' as const, reason: humanMissing })
vi.mock('../store/humanCalendarIo', () => ({
  HUMAN_CAL: 'human://CALENDAR.db', humanCalLegacy: () => '/V/Calendar.db',
  readHumanCal: (...args: []) => humanRead(...args), writeHumanCalCas: (...args: [DbFile, string]) => humanWrite(...args),
}))
const disk: Record<string, DbFile> = {}
const readDatabase = vi.fn(async (p: string) => (disk[p]
  ? { status: 'ok' as const, path: p, data: structuredClone(disk[p]), version: 'v0' }
  : { status: 'missing' as const }))
vi.mock('../api', () => ({
  amadeus: {
    get readDatabase() { return readDatabase },
    writeDatabaseCas: async () => ({ ok: true, version: 'v1' }),
    writeDatabase: async () => {},
    listMarks: async () => [],
    onDbExternalChange: undefined,
  },
}))
vi.mock('../store/automationKick', () => ({ kickAutomation: () => {}, setAutomationKick: () => {} }))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))
const getAgentSchedules = vi.fn(async (): Promise<AgentScheduleInfo[]> => [agent])
vi.mock('../../services/backendService', () => ({ getAgentSchedules: (...a: unknown[]) => getAgentSchedules(...(a as [])) }))

const { useDbStore } = await import('../store/dbStore')
const { usePageStore } = await import('../store/pageStore')
const { useCalendarConfig, EVENT_PALETTE } = await import('../store/calendarConfigStore')
const { useAgentSchedules, acquireAgentSchedulePolling } = await import('../../stores/agentScheduleStore')
const { useIcsCalendars } = await import('../../stores/icsCalendarStore')
const { useNotifications } = await import('../../stores/notificationStore')
const { useOtherSideCal } = await import('../../stores/otherVaultCalStore')
const { createCalendarApi } = await import('./pluginCalendar')
const { createDatabasesApi } = await import('./pluginData')
const { mutateHumanCalendar } = await import('./pluginDb')
const { setLocaleGlobal, currentLocale } = await import('../../i18n')
const { setAggCell, getAggDb } = await import('../store/dbAggregateStore')
const { todoRowsOf } = await import('../store/calendarMembers')
type Snap = import('./types').PluginCalendarSnapshot

const table = (name: string, cols: DbFile['columns']): DbFile => ({ version: 1, name, columns: cols, rows: [{ id: 'r1', cells: { c1: '甲', d1: '2026-10-20' } }] })
const agent: AgentScheduleInfo = {
  slug: 'muse', name: 'Muse',
  db: { version: 1, name: 'S', columns: [{ id: 'n', name: '名称', type: 'text' }, { id: 'd', name: '时间', type: 'calendarDate' }], rows: [{ id: 'a1', cells: { n: '复盘', d: '2026-10-21T09:00' } }] },
  entries: [],
}
const AGENT = 'agent://muse/SCHEDULE.db'
const ICS = 'ics://s1'
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** 假的插件作用域:own 登记退订,dispose = 插件停用(先置死、再统一退订,同 effectScope 的顺序)。 */
const scopes: Array<{ dispose(): void }> = []
function fakeScope() {
  let alive = true
  const offs = new Set<() => void>()
  const s = {
    alive: () => alive,
    own: (off: () => void) => { offs.add(off); return () => { if (offs.delete(off)) off() } },
    dispose: () => { alive = false; for (const off of [...offs]) { offs.delete(off); off() } },
    /** 只置死、还没轮到退订(effectScope 先置死再逐个退订,中间那一拍) */
    kill: () => { alive = false },
  }
  scopes.push(s)
  return s
}

beforeEach(() => {
  vi.clearAllMocks()
  human = null; humanVersion = 'h0'; humanMissing = 'absent'
  delete disk['Calendar.db']
  localStorage.clear()
  disk['T.db'] = table('T', [{ id: 'c1', name: '名称', type: 'text' }, { id: 'd1', name: '日期', type: 'calendarDate' }, { id: 'k1', name: '完成', type: 'checkbox' }])
  disk['Plain.db'] = table('Plain', [{ id: 'c1', name: '名称', type: 'text' }])
  useDbStore.setState({ entries: {} })
  usePageStore.setState({ vaultRoot: '/V', vaultSide: 'local', files: ['T.db', 'Plain.db'], filesPendingFor: null })
  useCalendarConfig.setState({ byVault: {} })
  useAgentSchedules.setState({ schedules: [agent], loaded: true })
  useOtherSideCal.setState({ dbs: [] })
  const ics = { subs: [{ id: 's1', name: '工作', url: '' }], events: { s1: [{ uid: 'u1', summary: '周会', start: '2026-10-22', allDay: true }] } }
  localStorage.setItem('amadeus.calendar.ics', JSON.stringify(ics.subs)) // 增删改以盘上那份为底,只种内存会被下一次写入当成「别的窗口删了」
  localStorage.setItem('amadeus.calendar.ics.cache', JSON.stringify(ics.events))
  useIcsCalendars.setState({ ...ics, errors: {}, loading: {} })
})
afterEach(() => { for (const s of scopes.splice(0)) s.dispose(); vi.useRealTimers() }) // 断言中途失败也别把计时器使用者漏给下一条

describe('ctx.calendar.subscribe', () => {
  it('快照:成员按宿主规则解析,叠加源按图例顺序且带来源,颜色覆盖成员与叠加源', async () => {
    const s = fakeScope()
    const seen: Snap[] = []
    const off = createCalendarApi(s).subscribe((x) => seen.push(x))
    await flush(); await flush()
    const last = seen.at(-1)!
    expect(last.ready).toBe(true)
    // 没迁移过 = 旧行为:有日期列的表就在日历里(首个日期列 + 首个勾选列),没日期列的 Plain 不在
    expect(last.members).toEqual([{ path: 'T.db', dateCol: 'd1', checkboxCol: 'k1' }])
    expect(last.overlays.map((o) => [o.path, o.origin])).toEqual([[AGENT, 'agent'], [ICS, 'ics']])
    expect(last.overlays[0].rows[0]).toMatchObject({ id: 'a1', name: '复盘' })
    expect(Object.keys(last.colors).sort()).toEqual(['T.db', AGENT, ICS].sort())
    expect(last.defaultPath).toBeNull()
    off()
  })

  // 负对照(11-09 实跑红,一次只撤一处):colorForDb 不读 autoColors(后面的来源整体往前挪一格色)/ 订阅里不挂 acquireCalendarColors / 播种后也按序号取 → 这条红。
  it('快照里的颜色定下来就不动:排在前面的成员移除后,后面的 Agent 日程 / 订阅不换色(老规则按序号取,会整体换)', async () => {
    human = table('我的日历', [{ id: 'name', name: '名称', type: 'text' }, { id: 'date', name: '日期', type: 'calendarDate' }])
    const s = fakeScope()
    const api = createCalendarApi(s)
    const seen: Snap[] = []
    api.subscribe((x) => seen.push(x))
    await flush(); await flush(); await flush()
    const before = seen.at(-1)!.colors
    const order = ['human://CALENDAR.db', 'T.db', AGENT, ICS]
    expect(Object.keys(before).sort()).toEqual([...order].sort())
    // 到齐那一刻存下的 = 老规则此刻的结果(升级前后同一套颜色)
    expect(order.map((p) => before[p])).toEqual(order.map((_, i) => EVENT_PALETTE[i]))
    expect(useCalendarConfig.getState().byVault['/V'].autoColors).toEqual(before)
    expect(api.removeMember('T.db')).toBe(true)
    const after = seen.at(-1)!
    expect(after.members.map((m) => m.path)).toEqual(['human://CALENDAR.db'])
    expect(after.colors).toEqual({ 'human://CALENDAR.db': before['human://CALENDAR.db'], [AGENT]: before[AGENT], [ICS]: before[ICS] })
    // 新加一个订阅:取用得最少的色,原来的不动
    const id = api.ics.importText('节假日', 'BEGIN:VCALENDAR\nEND:VCALENDAR')!
    expect(seen.at(-1)!.colors).toEqual({ ...after.colors, [`ics://${id}`]: EVENT_PALETTE[1] })
    // 手选过的颜色照旧优先;清掉回到定下的那个色
    expect(api.setColor(ICS, '#101010')).toBe(true)
    expect(seen.at(-1)!.colors[ICS]).toBe('#101010')
    expect(api.setColor(ICS, null)).toBe(true)
    expect(seen.at(-1)!.colors[ICS]).toBe(before[ICS])
  })

  it('库读完后替插件做一次性迁移(和打开宿主日历一样,成员不变);之后撤掉的成员不会被旧行为补回来', async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    const api = createCalendarApi(fakeScope())
    expect(api.setMember('T.db', 'd1')).toBe(true)
    expect(api.removeMember('T.db')).toBe(false) // 还没迁移:撤了也会被「有日期列即入历」补回来,不许报成功
    const seen: Snap[] = []
    api.subscribe((x) => seen.push(x))
    await flush(); await flush()
    expect(useCalendarConfig.getState().byVault['/V'].migrated).toBe(true)
    expect(seen.at(-1)!.members.map((m) => m.path)).toEqual(['T.db'])
    expect(api.removeMember('T.db')).toBe(true)
    expect(seen.at(-1)!.members).toEqual([])
  })

  it('切语言会推一份新快照(.ics 的列名 / 回退名跟语言走)', async () => {
    const before = currentLocale()
    const seen: Snap[] = []
    createCalendarApi(fakeScope()).subscribe((x) => seen.push(x))
    await flush(); await flush()
    const n = seen.length
    setLocaleGlobal(before === 'zh' ? 'en' : 'zh')
    expect(seen.length).toBe(n + 1)
    setLocaleGlobal(before)
  })

  it('只在输入变了时回调:.ics 的 loading 位不推快照,改设置会推', async () => {
    const s = fakeScope()
    const seen: Snap[] = []
    const api = createCalendarApi(s)
    api.subscribe((x) => seen.push(x))
    await flush(); await flush()
    const n = seen.length
    useIcsCalendars.setState({ loading: { s1: true } })
    expect(seen.length).toBe(n)
    expect(api.setHidden(ICS, true)).toBe(true)
    expect(seen.length).toBe(n + 1)
    expect(seen.at(-1)!.hidden).toEqual([ICS])
    s.dispose()
  })

  it('Agent 日程的计时器与日历视图共用:插件退订不停视图的表,最后一个走了才停;重复退订不多减', async () => {
    vi.useFakeTimers()
    const view = acquireAgentSchedulePolling() // 打开着的日历视图
    expect(getAgentSchedules).toHaveBeenCalledTimes(1)
    const a = fakeScope(), b = fakeScope()
    const offA = createCalendarApi(a).subscribe(() => {})
    createCalendarApi(b).subscribe(() => {})
    expect(getAgentSchedules).toHaveBeenCalledTimes(1) // 不另起一个计时器、不多拉
    offA(); offA() // 重复退订
    b.dispose() // 插件停用
    const raw = acquireAgentSchedulePolling()
    raw(); raw() // 释放函数被调两次(重复清理)也只减一次
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getAgentSchedules).toHaveBeenCalledTimes(2) // 视图还开着,表照走
    view()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(getAgentSchedules).toHaveBeenCalledTimes(2)
  })

  it('插件停用后:订阅不再回调,新订阅是空操作,写口一律 false', async () => {
    const s = fakeScope()
    const seen: Snap[] = []
    const api = createCalendarApi(s)
    api.subscribe((x) => seen.push(x))
    await flush(); await flush()
    const n = seen.length
    s.kill() // 已停用、退订还没轮到:这一拍里的变化也不许回调
    useCalendarConfig.getState().setColor('/V', 'T.db', '#000000')
    expect(seen.length).toBe(n)
    s.dispose()
    useCalendarConfig.getState().setColor('/V', 'T.db', '#111111')
    expect(seen.length).toBe(n)
    const late = vi.fn()
    api.subscribe(late)
    expect(late).not.toHaveBeenCalled()
    expect(api.setColor('T.db', '#112233')).toBe(false)
    expect(api.setHidden('T.db', true)).toBe(false)
    expect(api.setMember('T.db', 'd1')).toBe(false)
    expect(api.setDefault('T.db')).toBe(false)
    expect(api.removeMember('T.db')).toBe(false)
  })
})

describe('ctx.calendar 写口的信任边界', () => {
  beforeEach(async () => {
    await useDbStore.getState().reload('T.db', 'T.db')
    await useDbStore.getState().reload('Plain.db', 'Plain.db')
  })

  it('颜色:只收 #rrggbb;路径只认库里的表或当前叠加源;按 vaultRoot 存', () => {
    const api = createCalendarApi(fakeScope())
    expect(api.setColor('T.db', 'red')).toBe(false)
    expect(api.setColor('T.db', '#abc')).toBe(false)
    expect(api.setColor('T.db', 'url(x)' as string)).toBe(false)
    expect(api.setColor('没有.db', '#112233')).toBe(false)
    expect(api.setColor('ics://别人的', '#112233')).toBe(false)
    expect(api.setColor('T.db', '#AABBCC')).toBe(true)
    expect(api.setColor(ICS, '#112233')).toBe(true)
    expect(api.setColor(AGENT, '#445566')).toBe(true)
    const colors = useCalendarConfig.getState().byVault['/V'].colors // vaultRoot 键,不是 `local:/V`
    expect(colors).toEqual({ 'T.db': '#aabbcc', [ICS]: '#112233', [AGENT]: '#445566' })
    expect(api.setColor('T.db', null)).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].colors['T.db']).toBeUndefined()
  })

  it('显隐:设成同一个值不来回翻', () => {
    const api = createCalendarApi(fakeScope())
    expect(api.setHidden('T.db', 'yes' as unknown as boolean)).toBe(false)
    expect(api.setHidden('T.db', true)).toBe(true)
    expect(api.setHidden('T.db', true)).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].hidden).toEqual(['T.db'])
    expect(api.setHidden('T.db', false)).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].hidden).toEqual([])
  })

  it('成员:日期列须是日期类、勾选列须是勾选类;叠加源 / 不存在的表不收;撤成员只认显式成员', () => {
    const api = createCalendarApi(fakeScope())
    expect(api.setMember('T.db', 'c1')).toBe(false) // 文本列当日期
    expect(api.setMember('T.db', 'd1', 'c1')).toBe(false) // 文本列当勾选
    expect(api.setMember('T.db', 'nope')).toBe(false)
    expect(api.setMember(ICS, 'date')).toBe(false)
    expect(api.setMember(AGENT, 'd')).toBe(false)
    useCalendarConfig.getState().migrate('/V', []) // 迁移过:成员全靠显式登记
    expect(api.removeMember('T.db')).toBe(false) // 还不是显式成员
    expect(api.setMember('T.db', 'd1', 'k1')).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].members['T.db']).toEqual({ dateCol: 'd1', checkboxCol: 'k1' })
    expect(api.setMember('T.db', 'd1')).toBe(true) // 会覆盖映射(和 ensureMember 的分工)
    expect(useCalendarConfig.getState().byVault['/V'].members['T.db']).toEqual({ dateCol: 'd1' })
    expect(api.removeMember('T.db')).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].members['T.db']).toBeUndefined()
  })

  it('默认表:只认可写的成员;叠加源和不在日历里的表不收', () => {
    const api = createCalendarApi(fakeScope())
    useCalendarConfig.getState().migrate('/V', []) // 迁移过:成员全靠显式登记
    expect(api.setDefault('T.db')).toBe(false) // 不是成员
    expect(api.setDefault(ICS)).toBe(false)
    expect(api.setDefault('Plain.db')).toBe(false)
    expect(api.setMember('T.db', 'd1')).toBe(true)
    expect(api.setDefault('T.db')).toBe(true)
    expect(useCalendarConfig.getState().byVault['/V'].defaultDbPath).toBe('T.db')
  })

  it('没有活动库:写口一律 false', () => {
    usePageStore.setState({ vaultRoot: null })
    const api = createCalendarApi(fakeScope())
    expect(api.setColor('T.db', '#112233')).toBe(false)
    expect(api.setMember('T.db', 'd1')).toBe(false)
  })

  it('叠加源不能借 ctx.databases 的写口改(路径不是库里的表)', () => {
    const db = createDatabasesApi(fakeScope())
    expect(db.setCell(AGENT, 'a1', 'n', '改了')).toBe(false)
    expect(db.setCell(ICS, 'u1', 'name', '改了')).toBe(false)
    expect(db.deleteRow(AGENT, 'a1')).toBeNull()
  })
})

describe('ctx.calendar.ics:订阅管理的信任边界', () => {
  const ICS_TEXT = 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:x1\nSUMMARY:评审\nDTSTART;VALUE=DATE:20261020\nEND:VEVENT\nEND:VCALENDAR\n'
  const KEY = 'amadeus.calendar.ics'
  const CACHE = 'amadeus.calendar.ics.cache'
  const blockWrite = (key: string) => {
    const write = localStorage.setItem.bind(localStorage)
    return vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
      if (k === key) throw new DOMException('full', 'QuotaExceededError')
      write(k, value)
    })
  }
  afterEach(() => {
    delete (window as { tangu?: unknown }).tangu
    vi.restoreAllMocks()
    useNotifications.getState().dismissAll()
  })

  it('add:只收 http(s) / webcal;同一个地址不订两份;进快照的 icsSubscriptions', async () => {
    const api = createCalendarApi(fakeScope())
    for (const bad of ['ftp://x/a.ics', 'javascript:alert(1)', '', '   ', 42, 'https://' + 'a'.repeat(2100)]) expect(api.ics.add(bad as string), String(bad).slice(0, 20)).toBeNull()
    const id = api.ics.add(' https://cal.example.com/a.ics ')!
    expect(id).toBeTruthy()
    expect(api.ics.add('https://cal.example.com/a.ics')).toBe(id)
    expect(api.ics.add('webcal://cal.example.com/b.ics')).toBeTruthy()
    const seen: Snap[] = []
    api.subscribe((x) => seen.push(x))
    await flush()
    expect(seen.at(-1)!.icsSubscriptions.find((x) => x.id === id)).toMatchObject({ path: `ics://${id}`, url: 'https://cal.example.com/a.ics' })
  })

  it('importText:得像日历、≤ 8MB;rename / remove 只认现有的 id;refresh 成败如实返回', async () => {
    const api = createCalendarApi(fakeScope())
    expect(api.ics.importText('x', '<html>login</html>')).toBeNull()
    expect(api.ics.importText('x', ICS_TEXT + 'X'.repeat(8 * 1024 * 1024))).toBeNull()
    const imported = api.ics.importText('导入的', ICS_TEXT)!
    expect(imported).toBeTruthy()
    await expect(api.ics.refresh(imported)).resolves.toBe(false) // 导入的快照没地址
    expect(api.ics.rename('没有', '名字')).toBe(false)
    expect(api.ics.rename(imported, '   ')).toBe(false)
    expect(api.ics.rename(imported, '改了')).toBe(true)
    expect(useIcsCalendars.getState().subs.find((x) => x.id === imported)!.name).toBe('改了')
    ;(window as { tangu?: unknown }).tangu = { fetchIcs: vi.fn(async (u: string) => (u.includes('ok') ? { ok: true, text: ICS_TEXT } : { ok: false, error: 'HTTP 404' })) }
    const good = api.ics.add('https://cal.example.com/ok.ics')!
    const bad = api.ics.add('https://cal.example.com/gone.ics')!
    await expect(api.ics.refresh(good)).resolves.toBe(true)
    await expect(api.ics.refresh(bad)).resolves.toBe(false)
    expect(api.ics.remove('没有')).toBe(false)
    expect(api.ics.remove(bad)).toBe(true)
    expect(useIcsCalendars.getState().subs.some((x) => x.id === bad)).toBe(false)
  })

  it('写入失败时有效导入仍有可用的编号，刷新返回 false，恢复写入后刷新成功', async () => {
    const api = createCalendarApi(fakeScope())
    const remote = api.ics.add('https://calendar.example/feed')!
    ;(window as { tangu?: unknown }).tangu = { fetchIcs: async () => ({ ok: true, text: ICS_TEXT }) }
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    const imported = api.ics.importText('Work', ICS_TEXT)!
    const saved = await api.ics.refresh(remote).finally(() => blocked.mockRestore())
    await expect(api.ics.refresh(remote)).resolves.toBe(true)
    expect(saved).toBe(false)
    expect(useIcsCalendars.getState().events[imported]).toHaveLength(1)
  })

  it('较早的刷新被作废，不能在新请求保存失败后报成功', async () => {
    const api = createCalendarApi(fakeScope())
    const id = api.ics.add('https://calendar.example/feed')!
    let finish!: (value: { ok: boolean; text: string }) => void
    const first = new Promise<{ ok: boolean; text: string }>((resolve) => { finish = resolve })
    ;(window as { tangu?: unknown }).tangu = {
      fetchIcs: vi.fn().mockReturnValueOnce(first).mockResolvedValue({ ok: true, text: ICS_TEXT }),
    }
    const blocked = blockWrite(CACHE)
    const earlier = api.ics.refresh(id)
    const later = await api.ics.refresh(id)
    finish({ ok: true, text: 'BEGIN:VCALENDAR\nEND:VCALENDAR' })
    const stale = await earlier
    blocked.mockRestore()
    expect(JSON.parse(localStorage.getItem(CACHE)!)[id]).toBeUndefined()
    expect(useIcsCalendars.getState().events[id]).toHaveLength(1)
    expect([later, stale]).toEqual([false, false])
    expect(useNotifications.getState().items).toMatchObject([{ level: 'error', count: 1 }])
    await expect(api.ics.refresh(id)).resolves.toBe(true)
    expect(useNotifications.getState().items).toEqual([])
  })

  it.each([KEY, CACHE])('导入时 %s 写不进去，编号仍可用，回调单独报告保存结果', (key) => {
    const api = createCalendarApi(fakeScope())
    const report = vi.fn()
    expect(api.ics.importText('Notes', 'invalid', report)).toBeNull()
    expect(report).not.toHaveBeenCalled()
    const blocked = blockWrite(key)
    const id = api.ics.importText('Work', ICS_TEXT, report)!
    blocked.mockRestore()
    expect(useIcsCalendars.getState().events[id]).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(CACHE)!)[id] !== undefined).toBe(key !== CACHE)
    expect(JSON.parse(localStorage.getItem(KEY)!).some((s: { id: string }) => s.id === id)).toBe(key !== KEY)
    expect(report.mock.calls).toEqual([[false]])
    expect(api.ics.importText('Notes', ICS_TEXT, report)).toBeTruthy()
    expect(report.mock.calls).toEqual([[false], [true]])
  })

  it('替换已导入的内容时，替换结果与保存结果分开，重试保存后撤下提示', () => {
    const api = createCalendarApi(fakeScope())
    const report = vi.fn()
    expect(api.ics.replaceText!('s1', 'invalid', report)).toBe(false)
    expect(report).not.toHaveBeenCalled()
    const before = localStorage.getItem(CACHE)
    const blocked = blockWrite(CACHE)
    expect(api.ics.replaceText!('s1', ICS_TEXT, report)).toBe(true)
    blocked.mockRestore()
    expect(localStorage.getItem(CACHE)).toBe(before)
    expect(useIcsCalendars.getState().events.s1[0].uid).toBe('x1')
    expect(report.mock.calls).toEqual([[false]])
    expect(useNotifications.getState().items).toMatchObject([{ level: 'error', text: expect.stringContaining('未能保存导入的日历') }])
    expect(api.ics.replaceText!('s1', ICS_TEXT, report)).toBe(true)
    expect(report.mock.calls).toEqual([[false], [true]])
    expect(JSON.parse(localStorage.getItem(CACHE)!).s1[0].uid).toBe('x1')
    expect(useNotifications.getState().items).toEqual([])
  })

  it('保存回调抛错不改变导入结果，插件停用后不再回调', () => {
    const scope = fakeScope()
    const api = createCalendarApi(scope)
    const report = vi.fn(() => { throw new Error('callback failed') })
    const id = api.ics.importText('Work', ICS_TEXT, report)!
    expect(id).toBeTruthy()
    const off = useIcsCalendars.subscribe(() => scope.dispose())
    try {
      expect(api.ics.replaceText!(id, ICS_TEXT, report)).toBe(true)
      expect(report.mock.calls).toEqual([[true]])
    } finally { off() }
  })

  it.each(['floating', 'disabled', 'main'])('插件在界面挂载前导入，挂载后能看到保存失败的提示（%s）', async (mode) => {
    const { IcsSaveToast } = await import('../../amadeusOverlays')
    const { NotificationHost } = await import('../../components/NotificationHost')
    const api = createCalendarApi(fakeScope())
    const prefs = useNotifications.getState().prefs
    const originalUrl = location.href
    const host = document.createElement('div')
    const root = createRoot(host)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    try {
      if (mode === 'floating') history.replaceState(null, '', '?window=floating')
      if (mode === 'disabled') useNotifications.setState({ prefs: { ...prefs, enabled: false } })
      const blocked = blockWrite(CACHE)
      const id = api.ics.importText('Work', ICS_TEXT)!
      blocked.mockRestore()
      vi.advanceTimersByTime(10000)
      await act(async () => root.render(createElement('div', null,
        mode === 'floating' ? null : createElement(NotificationHost), createElement(IcsSaveToast))))
      expect(host.querySelectorAll('.amx-toast, .ntf-error')).toHaveLength(1)
      expect(host.querySelector(mode === 'main' ? '.ntf-text' : '.amx-toast')?.textContent).toContain('未能保存导入的日历「Work」')
      if (mode !== 'main') expect(useNotifications.getState().items).toEqual([])
      await act(async () => { expect(api.ics.replaceText!(id, ICS_TEXT)).toBe(true) })
      expect(useNotifications.getState().items).toEqual([])
      expect(host.querySelector('.amx-toast:not([data-lcl-exit])')).toBeNull()
    } finally {
      // 断言失败时也让这次挂载的底部提示到期，避免下一扇窗口读到它。
      await act(async () => { vi.advanceTimersByTime(10000) })
      await act(async () => root.unmount())
      history.replaceState(null, '', originalUrl)
      useNotifications.setState({ prefs })
      vi.unstubAllGlobals()
    }
  })

  it('replaceText:连换五次,编号 / 名字 / 颜色 / 显隐都不变,自动色不多留记录;只认导入件、≤ 8MB、得像日历', async () => {
    human = table('我的日历', [{ id: 'date', name: '日期', type: 'calendarDate' }]) // 默认日历答了才会给来源定色
    const api = createCalendarApi(fakeScope())
    const seen: Snap[] = []
    api.subscribe((x) => seen.push(x))
    await flush(); await flush(); await flush()
    const id = api.ics.importText('导入的', ICS_TEXT)!
    const path = `ics://${id}`
    expect(api.setHidden(path, true)).toBe(true)
    await flush()
    const auto = useCalendarConfig.getState().byVault['/V'].autoColors
    expect(auto).toHaveProperty([path])
    const color = seen.at(-1)!.colors[path]
    for (let i = 1; i <= 5; i++) {
      expect(api.ics.replaceText!(id, ICS_TEXT.replace('评审', `第 ${i} 版`))).toBe(true)
      await flush()
    }
    const last = seen.at(-1)!
    expect(last.overlays.find((o) => o.path === path)!.rows.map((r) => r.name)).toEqual(['第 5 版'])
    expect(last.icsSubscriptions.filter((x) => x.id === id)).toMatchObject([{ name: '导入的', url: '' }])
    expect(last.icsSubscriptions).toHaveLength(2)
    expect(last.colors[path]).toBe(color)
    expect(last.hidden).toContain(path)
    expect(useCalendarConfig.getState().byVault['/V'].autoColors).toEqual(auto)

    const remote = api.ics.add('https://cal.example.com/r.ics')!
    for (const [target, text] of [[remote, ICS_TEXT], ['没有', ICS_TEXT], [id, '<html>login</html>'], [id, ICS_TEXT + 'X'.repeat(8 * 1024 * 1024)], [id, 42], [42, ICS_TEXT]]) {
      expect(api.ics.replaceText!(target as string, text as string)).toBe(false)
    }
    expect(useIcsCalendars.getState().events[id].map((e) => e.summary)).toEqual(['第 5 版'])
  })

  it('别的窗口刚改过、storage 事件还没到:同一个地址不重复订,已删的如实返回 false', async () => {
    const KEY = 'amadeus.calendar.ics'
    const api = createCalendarApi(fakeScope())
    const url = 'https://cal.example.com/other.ics'
    localStorage.setItem(KEY, JSON.stringify([{ id: 'o1', name: '别的窗口加的', url }])) // 同时删了 s1
    expect(api.ics.add(url)).toBe('o1')
    localStorage.setItem(KEY, '[]')
    expect(api.ics.rename('o1', '名字')).toBe(false)
    expect(api.ics.remove('o1')).toBe(false)
    await expect(api.ics.refresh('o1')).resolves.toBe(false)
    expect(localStorage.getItem(KEY)).toBe('[]')
  })

  it('插件停用后:增删改刷一律不做', async () => {
    const s = fakeScope()
    const api = createCalendarApi(s)
    s.dispose()
    expect(api.ics.add('https://cal.example.com/a.ics')).toBeNull()
    expect(api.ics.importText('x', ICS_TEXT)).toBeNull()
    expect(api.ics.replaceText!('s1', ICS_TEXT)).toBe(false)
    expect(api.ics.rename('s1', 'n')).toBe(false)
    expect(api.ics.remove('s1')).toBe(false)
    await expect(api.ics.refresh('s1')).resolves.toBe(false)
    expect(useIcsCalendars.getState().subs.map((x) => x.id)).toEqual(['s1'])
  })
})


describe('personal calendar through the npm calendar host contract', () => {
  const H = 'human://CALENDAR.db'
  it('lists the personal calendar first, hides its mirror, edits with CAS and refreshes after focus', async () => {
    human = table('My calendar', [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'd1', name: 'Date', type: 'calendarDate' }, { id: 'k1', name: 'Done', type: 'checkbox' }])
    disk['Calendar.db'] = structuredClone(human)
    usePageStore.setState({ files: ['T.db', 'Calendar.db'], filesPendingFor: null })
    const scope = fakeScope(), cal = createCalendarApi(scope), data = createDatabasesApi(scope, true)
    let calendar: Snap | null = null
    let databases: import('./types').PluginDatabase[] = []
    cal.subscribe((s) => { calendar = s }); data.subscribe((s) => { databases = s.databases })
    await flush(); await flush()
    expect(calendar!.ready).toBe(true)
    expect(calendar!.members.map((m) => m.path)).toEqual([H, 'T.db'])
    expect(calendar!.defaultPath).toBe(H)
    expect(databases.find((d) => d.path === H)?.rows[0].name).toBe('甲')
    expect(cal.setMember(H, 'd1', 'k1')).toBe(false)
    expect(cal.removeMember(H)).toBe(false)
    expect(cal.setDefault(H)).toBe(true)
    expect(cal.setHidden(H, true)).toBe(true)
    expect(cal.setColor(H, '#123456')).toBe(true)
    expect(data.setCell(H, 'r1', 'c1', 'Edited', { value: '甲' })).toBe(true)
    human!.rows.push({ id: 'sync', cells: { c1: 'Synced' } }); humanVersion += '+'
    await useDbStore.getState().flushAll(true)
    expect(human!.rows.map((r) => r.cells.c1)).toEqual(['Edited', 'Synced'])
    human!.rows.push({ id: 'focus', cells: { c1: 'After focus' } }); humanVersion += '+'
    window.dispatchEvent(new Event('focus')); await flush(); await flush()
    expect(databases.find((d) => d.path === H)?.rows.map((r) => r.name)).toContain('After focus')
    scope.dispose(); const calls = humanRead.mock.calls.length
    window.dispatchEvent(new Event('focus')); await flush()
    expect(humanRead).toHaveBeenCalledTimes(calls)
    expect(data.setCell(H, 'r1', 'c1', 'Revoked')).toBe(false)
  })
  it('does not grant databases-only plugins access or accept other human paths', async () => {
    human = table('My calendar', [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'd1', name: 'Date', type: 'calendarDate' }])
    await useDbStore.getState().reload(H, H)
    const plain = createDatabasesApi(fakeScope()), calendar = createDatabasesApi(fakeScope(), true)
    expect(plain.setCell(H, 'r1', 'c1', 'Denied')).toBe(false)
    expect(calendar.setCell('human://OTHER.db', 'r1', 'c1', 'Denied')).toBe(false)
    expect(calendar.setCell('human:/CALENDAR.db', 'r1', 'c1', 'Denied')).toBe(false)
  })
  it('renames the personal calendar through the same CAS bridge without replacing concurrent rows', async () => {
    human = table('Original', [{ id: 'c1', name: 'Name', type: 'text' }])
    let once = false
    expect(await mutateHumanCalendar((db) => {
      if (!once) { once = true; human!.rows.push({ id: 'remote', cells: { c1: 'Other device' } }); humanVersion += '+' }
      return { ...db, name: 'Renamed' }
    }, () => true)).toEqual({ ok: true })
    expect(human!.name).toBe('Renamed')
    expect(human!.rows.some((r) => r.id === 'remote')).toBe(true)
    expect(await mutateHumanCalendar((db) => ({ ...db, name: 'Revoked' }), () => false)).toMatchObject({ ok: false })
    expect(human!.name).toBe('Renamed')
  })

  it('uses a create-only ticket when renaming a calendar before its first disk write', async () => {
    humanVersion = ''
    humanRead.mockResolvedValueOnce({ status: 'ok', path: H, data: table('Empty', [{ id: 'c1', name: 'Name', type: 'text' }]), version: '' })
    expect(await mutateHumanCalendar((db) => ({ ...db, name: 'First name' }), () => true)).toEqual({ ok: true })
    expect(humanWrite).toHaveBeenCalledWith(expect.objectContaining({ name: 'First name' }), '')
  })

})

describe('snapshot.myCalendar:读失败 ≠ 没有', () => {
  const H = 'human://CALENDAR.db'
  const withDate = (): DbFile => table('My calendar', [{ id: 'c1', name: 'Name', type: 'text' }, { id: 'd1', name: 'Date', type: 'calendarDate' }, { id: 'k1', name: 'Done', type: 'checkbox' }])
  const open = async (): Promise<{ snaps: Snap[] }> => {
    const snaps: Snap[] = []
    createCalendarApi(fakeScope()).subscribe((s) => { snaps.push(s) })
    await flush(); await flush()
    return { snaps }
  }
  it('读到了 = ok,并且在成员里', async () => {
    human = withDate()
    const { snaps } = await open()
    expect(snaps.at(-1)!.myCalendar).toBe('ok')
    expect(snaps.at(-1)!.members[0].path).toBe(H)
  })
  it('宿主确认没有 = absent(成员里没有它,ready 照旧)', async () => {
    humanMissing = 'absent'
    const { snaps } = await open()
    expect(snaps.at(-1)!.ready).toBe(true)
    expect(snaps.at(-1)!.myCalendar).toBe('absent')
    expect(snaps.at(-1)!.members.map((m) => m.path)).not.toContain(H)
  })
  it('没问到 = unknown,和「没有」分得开', async () => {
    humanMissing = 'unknown'
    const { snaps } = await open()
    expect(snaps.at(-1)!.ready).toBe(true)
    expect(snaps.at(-1)!.myCalendar).toBe('unknown')
  })
  it('读抛错也算 unknown', async () => {
    humanRead.mockImplementationOnce(async () => { throw new Error('boom') })
    const { snaps } = await open()
    expect(snaps.at(-1)!.myCalendar).toBe('unknown')
  })
  it('先不知道、后来读到:快照推一份 ok 的,成员里补上它', async () => {
    humanMissing = 'unknown'
    const { snaps } = await open()
    expect(snaps.at(-1)!.myCalendar).toBe('unknown')
    human = withDate()
    window.dispatchEvent(new Event('focus')); await flush(); await flush(); await flush()
    expect(snaps.at(-1)!.myCalendar).toBe('ok')
    expect(snaps.at(-1)!.members[0].path).toBe(H)
  })
  it('先不知道、后来确认没有:条目一直是 missing,快照照样推一份 absent', async () => {
    humanMissing = 'unknown'
    const { snaps } = await open()
    expect(snaps.at(-1)!.myCalendar).toBe('unknown')
    humanMissing = 'absent'
    window.dispatchEvent(new Event('focus')); await flush(); await flush(); await flush()
    expect(snaps.at(-1)!.myCalendar).toBe('absent')
  })
  it('并发重读:后到的「没问到」不覆盖先到的成功结果', async () => {
    humanMissing = 'unknown'
    await useDbStore.getState().reload(H, H)
    expect(useDbStore.getState().entries[H]?.reason).toBe('unknown')
    let release!: () => void
    humanRead.mockImplementationOnce(() => new Promise((r) => { release = () => r({ status: 'missing' as const, reason: 'unknown' as const }) }))
    const slow = useDbStore.getState().reload(H, H)
    human = withDate()
    await useDbStore.getState().reload(H, H)
    expect(useDbStore.getState().entries[H]?.status).toBe('ok')
    release(); await slow
    expect(useDbStore.getState().entries[H]?.status).toBe('ok')
  })
  it('已经读到的日历,一次没问到不会被冲成「没有」', async () => {
    human = withDate()
    const { snaps } = await open()
    expect(snaps.at(-1)!.myCalendar).toBe('ok')
    human = null; humanMissing = 'unknown'
    await useDbStore.getState().reloadByPath(H); await flush()
    expect(useDbStore.getState().entries[H]?.status).toBe('ok')
    expect(snaps.at(-1)!.myCalendar).toBe('ok')
  })
})

describe('待办只看表有没有勾选列:行上旧的 _kind 键没人读', () => {
  it('带勾选列的表里每一行都是待办(带旧记号的、有没有日期都算);勾上再撤销,旧键和别的格子原样留着', async () => {
    disk['T.db'] = {
      version: 1, name: 'T',
      columns: [{ id: 'c1', name: '名称', type: 'text' }, { id: 'd1', name: '日期', type: 'calendarDate' }, { id: 'k1', name: '完成', type: 'checkbox' }],
      rows: [
        { id: 'ev', cells: { c1: '周会', d1: '2026-11-10T09:00/2026-11-10T10:00', _kind: 'event' } },
        { id: 'td', cells: { c1: '交周报', d1: '2026-11-10' } },
        { id: 'nodate', cells: { c1: '没排期的', _kind: 'event' } },
      ],
    }
    await useDbStore.getState().reload('T.db', 'T.db')
    const member = { db: getAggDb('T.db')!, dateCol: 'd1', checkboxCol: 'k1' }
    expect(todoRowsOf(member).map((r) => r.rowId)).toEqual(['ev', 'td', 'nodate'])
    setAggCell(member.db, 'ev', 'k1', true)
    expect(useDbStore.getState().entries['T.db']!.data!.rows.find((r) => r.id === 'ev')!.cells)
      .toEqual({ c1: '周会', d1: '2026-11-10T09:00/2026-11-10T10:00', _kind: 'event', k1: true })
    setAggCell(getAggDb('T.db')!, 'ev', 'k1', undefined)
    expect(useDbStore.getState().entries['T.db']!.data!.rows.find((r) => r.id === 'ev')!.cells)
      .toEqual({ c1: '周会', d1: '2026-11-10T09:00/2026-11-10T10:00', _kind: 'event' }) // 不迁移、不顺手删
    expect(todoRowsOf({ ...member, db: getAggDb('T.db')! }).map((r) => r.rowId)).toEqual(['ev', 'td', 'nodate'])
    expect(todoRowsOf({ db: getAggDb('T.db')!, dateCol: 'd1' })).toEqual([]) // 没勾选列 = 纯日历,没有待办
  })
})

it('review 9 hides a cached overlay from the previous vault after a failed read and refuses its settings writes', async () => {
  const { otherSideKey } = await import('../../stores/otherVaultCalStore')
  const otherSideCalDbs = vi.fn(async () => { throw new Error('unreadable') })
  vi.stubGlobal('amadeusSync', { otherSideCalDbs })
  const api = createCalendarApi(fakeScope())
  const seen: Snap[] = []
  const path = 'otherside:/Mirror/Calendar.db'
  try {
    api.subscribe((snapshot) => seen.push(snapshot))
    useOtherSideCal.setState({ loadedFor: otherSideKey(), dbs: [{
      path, name: 'Calendar', readonly: true, isNoteView: false, columns: [], rows: [],
    }] })
    expect(seen.at(-1)?.overlays.some((overlay) => overlay.path === path)).toBe(true)
    expect(api.setColor(path, '#123456')).toBe(true)
    useCalendarConfig.getState().toggleHidden('/Other', path) // an older client already stored this preference
    usePageStore.setState({ vaultRoot: '/Other' })
    await flush()
    expect(otherSideCalDbs).toHaveBeenCalled()
    expect(useOtherSideCal.getState().dbs[0]?.path).toBe(path)
    expect(seen.at(-1)?.overlays.some((overlay) => overlay.path === path)).toBe(false)
    expect(seen.at(-1)?.colors[path]).toBeUndefined()
    expect(seen.at(-1)?.hidden).not.toContain(path)
    expect(api.setColor(path, '#654321')).toBe(false)
    expect(api.setHidden(path, false)).toBe(false)
    expect(useCalendarConfig.getState().byVault['/Other']?.colors[path]).toBeUndefined()
    expect(useCalendarConfig.getState().byVault['/Other']?.hidden).toContain(path)
  } finally { vi.unstubAllGlobals() }
})
