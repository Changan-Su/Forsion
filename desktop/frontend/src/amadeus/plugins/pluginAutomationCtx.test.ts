// ctx.automation.ensure / ctx.calendar.ensureMember 的宿主侧(2026-09-02):
//  ① 闸:探针给不出 waitBackend(台架假探针 / 旧宿主 / 非 Tangu)→ ctx.automation 整个不存在;calendar 不受探针闸;
//  ② 等待:库没恢复就等,超时(60s)整批拒且零下发;库晚到也能发;后端超时整批拒;
//  ③ 单条坏规则只进 errors,其余照发;单条 HTTP 失败只记那一条;
//  ④ 用户禁用插件 → 只把 `plugin:<id>:` 前缀且 enabled 的规则 upsert 成 enabled:false,别家/已停的不动,where 原样带回;
//  ⑤ calendar:已成员 no-op;库晚到延后登记。
// 负对照(已实跑红):闸改成 readTangu() 本身 → ①红;disablePluginRules 去掉前缀过滤 → ④红;
// ensureMember 去掉 memberOf 判断 → ⑤「已成员 no-op」红;waitVaultRoot 超时 resolve('') 也下发 → ②「零下发」红。
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import type { MuseTriggerInfo, MuseTriggerUpsert, TanguDesktopConfig } from '../../types'

const calls = {
  save: [] as MuseTriggerUpsert[],
  list: [] as MuseTriggerInfo[],
  failIds: new Set<string>(),
  /** 给交错用:非空时引擎名册按「已发生的 save」派生,静态 list 量不出下发与停用的先后。 */
  listOf: null as null | (() => MuseTriggerInfo[]),
  /** 给交错用:挂住**第一笔** save(用完即清),模拟 ensure 正发到一半。 */
  hold: null as null | Promise<void>,
  /** 插件触发源的下发顺序:+ 登记、- 注销、! 事件。 */
  triggers: [] as string[],
  failDrop: false,
  /** 模板 pause / resume 与拉名单的先后(pause:<id> / resume:<id> / list)。 */
  order: [] as string[],
  failSwitch: false,
  /** pause / resume 回 409 stale-seq(引擎见过更新的一次)。 */
  staleSwitch: false,
  /** 每次 pause / resume 带的 seq(按发出顺序)。 */
  seqs: [] as number[],
}
vi.mock('../api', () => ({ amadeus: { listPlugins: async () => [] } }))
vi.mock('../../services/backendService', () => ({
  saveMuseTrigger: vi.fn(async (_cfg: unknown, input: MuseTriggerUpsert) => {
    if (calls.failIds.has(String(input.id))) throw new Error('HTTP 400')
    if (calls.hold) { const h = calls.hold; calls.hold = null; await h }
    calls.save.push(input)
    return { ...input }
  }),
  getMuseTriggers: vi.fn(async () => { calls.order.push('list'); return calls.listOf?.() ?? calls.list }),
  switchPluginTemplates: vi.fn(async (_t: unknown, plugin: string, on: boolean, seq: number) => {
    calls.seqs.push(seq)
    if (calls.failSwitch) throw new Error('HTTP 500')
    if (calls.staleSwitch) throw Object.assign(new Error('A newer switch of this plugin already happened'), { status: 409, code: 'stale-seq' })
    calls.order.push(`${on ? 'resume' : 'pause'}:${plugin}`)
    return { ok: true, ids: [] }
  }),
  registerAutomationTrigger: vi.fn(async (_cfg: unknown, pluginId: string, trigger: { id: string }) => {
    calls.triggers.push(`+${pluginId}:${trigger.id}`)
    return { ok: true }
  }),
  unregisterAutomationTrigger: vi.fn(async (_cfg: unknown, pluginId: string, key: string) => {
    if (calls.failDrop) throw new Error('HTTP 500')
    calls.triggers.push(`-${pluginId}:${key}`)
    return { ok: true }
  }),
  emitAutomationTrigger: vi.fn(async (_cfg: unknown, pluginId: string, key: string, payload: unknown) => {
    calls.triggers.push(`!${pluginId}:${key}:${JSON.stringify(payload)}`)
    return { ok: true }
  }),
}))

const { usePluginStore, getPluginDisableState, getPluginResumeState } = await import('./pluginStore')
const { usePageStore } = await import('../store/pageStore')
const { setTanguProbe } = await import('./tanguSeam')
const { useCalendarConfig, memberOf } = await import('../store/calendarConfigStore')
type Ctx = import('./types').PluginContext
type Rule = import('./types').PluginAutomationRule

const CFG: TanguDesktopConfig = { backendUrl: 'http://t', token: 'tok', modelId: '' }
const probe = (waitBackend?: (ms: number) => Promise<TanguDesktopConfig | null>, subscribeReady?: (cb: () => void) => () => void) => ({
  activeModel: () => null, models: () => [], activeSpace: () => null, subscribe: () => () => {},
  ...(waitBackend ? { waitBackend } : {}),
  ...(subscribeReady ? { subscribeReady } : {}),
})

function ctxOf(id: string): Ctx {
  let ref: Ctx | null = null
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id, name: id, version: '0', setup: (c) => { ref = c } }])
  return ref!
}
const rule = (over: Partial<Rule> = {}): Rule => ({
  key: 'out-added', desc: '出库', cond_type: 'db_changed', path: 'erp/出库.db', event: 'row_added',
  actions: [{ type: 'notify', title: 't' }], ...over,
})

function writablePreferences() {
  const prefs = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => prefs.get(k) ?? null, setItem: (k: string, v: string) => prefs.set(k, v) })
}

beforeEach(() => {
  calls.order = []
  calls.failSwitch = false
  calls.staleSwitch = false
  calls.seqs = []
  calls.triggers = []
  calls.failDrop = false
  calls.save = []
  calls.list = []
  calls.failIds = new Set()
  calls.listOf = null
  calls.hold = null
  usePageStore.setState({ vaultRoot: '/v' })
  useCalendarConfig.setState({ byVault: {} })
  setTanguProbe(probe(async () => CFG))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setTanguProbe(null)
})

describe('ctx.automation 的闸', () => {
  it('探针没有 waitBackend(台架 / 旧宿主)→ ctx.automation 不存在;探针为 null 同样;calendar 不受探针闸', () => {
    setTanguProbe(probe())
    const a = ctxOf('p-old')
    expect(a.automation).toBeUndefined()
    expect(typeof a.calendar?.ensureMember).toBe('function')
    setTanguProbe(null)
    expect(ctxOf('p-none').automation).toBeUndefined()
  })
  it('探针带 waitBackend → 注入', () => {
    expect(typeof ctxOf('p-new').automation?.ensure).toBe('function')
  })
  it('宿主声明没有本机引擎(手机:executionCapabilities.host === false)→ 不注入,禁用时也不去拉规则', async () => {
    vi.stubGlobal('window', { tangu: { executionCapabilities: { host: false } } })
    try {
      calls.list = [tr('plugin:p-mobile:a', true)]
      expect(ctxOf('p-mobile').automation).toBeUndefined()
      usePluginStore.getState().disable('p-mobile')
      await new Promise((r) => setTimeout(r, 10))
      expect(calls.save).toHaveLength(0)
      expect(getPluginDisableState('p-mobile')).toBeNull()
    } finally { vi.unstubAllGlobals() }
    // 防空过:同一个探针,宿主没有这条声明(桌面)→ 照旧注入
    expect(typeof ctxOf('p-desk').automation?.ensure).toBe('function')
  })
})

describe('ctx.automation.ensure', () => {
  it('id 加 plugin:<id>: 前缀、vault 绑当前库、enabled true;坏规则只进 errors,其余照发', async () => {
    const ctx = ctxOf('pc-erp')
    const r = await ctx.automation!.ensure([rule(), rule({ key: 'Bad Key' })])
    expect(r.ok).toBe(false)
    expect(r.errors).toHaveLength(1)
    expect(calls.save.map((u) => [u.id, u.vault, u.enabled])).toEqual([['plugin:pc-erp:out-added', '/v', true]])
    const ok = await ctx.automation!.ensure([rule()])
    expect(ok).toEqual({ ok: true, errors: [] })
  })

  it('库没恢复:等到超时 → 整批拒 "No vault is open",零下发', async () => {
    vi.useFakeTimers()
    usePageStore.setState({ vaultRoot: null })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule()])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await p).toEqual({ ok: false, errors: ['No vault is open'] })
    expect(calls.save).toHaveLength(0)
  })

  it('库晚到(插件 setup 早于 restoreVault)→ 等到再发', async () => {
    vi.useFakeTimers()
    usePageStore.setState({ vaultRoot: null })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule()])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.save).toHaveLength(0)
    usePageStore.setState({ vaultRoot: '/late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(await p).toEqual({ ok: true, errors: [] })
    expect(calls.save[0].vault).toBe('/late')
  })

  it('等待窗口里用户禁用了插件 → 让位,零下发(否则 ensure 醒来把 disable 刚关的规则开回去)', async () => {
    vi.useFakeTimers()
    usePageStore.setState({ vaultRoot: null })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule()])
    await vi.advanceTimersByTimeAsync(1_000)
    usePluginStore.getState().disable('pc-erp')
    usePageStore.setState({ vaultRoot: '/late' })
    await vi.advanceTimersByTimeAsync(0)
    const r = await p
    expect(r.ok).toBe(false)
    expect(r.errors[0]).toMatch(/disabled/)
    expect(calls.save.filter((u) => u.enabled)).toHaveLength(0)
  })

  it('后端等不到(waitBackend → null)→ 整批拒,零下发;单条 HTTP 失败只记那一条', async () => {
    setTanguProbe(probe(async () => null))
    const r = await ctxOf('pc-erp').automation!.ensure([rule()])
    expect(r.ok).toBe(false)
    expect(r.errors[0]).toMatch(/未就绪/)
    expect(calls.save).toHaveLength(0)

    setTanguProbe(probe(async () => CFG))
    calls.failIds.add('plugin:pc-erp:b')
    const r2 = await ctxOf('pc-erp').automation!.ensure([rule({ key: 'a' }), rule({ key: 'b' }), rule({ key: 'c' })])
    expect(r2.ok).toBe(false)
    expect(r2.errors).toEqual(['plugin:pc-erp:b: HTTP 400'])
    expect(calls.save.map((u) => u.id)).toEqual(['plugin:pc-erp:a', 'plugin:pc-erp:c'])
  })

  it('cfg 是调用时经探针拿的,不是建 context 时捕获的', async () => {
    let cur: TanguDesktopConfig | null = null
    setTanguProbe(probe(async () => cur))
    const ctx = ctxOf('pc-erp')
    cur = { ...CFG, token: 'later' }
    const { saveMuseTrigger } = await import('../../services/backendService')
    await ctx.automation!.ensure([rule()])
    // P1-K6 S3:服务函数收的是目标(connectionTarget(探针现取的那份配置)):按它的基址与现读的鉴权头认
    const t = vi.mocked(saveMuseTrigger).mock.calls.at(-1)![0]
    expect(t.base).toBe(cur.backendUrl)
    expect((await t.headers()).Authorization).toBe('Bearer later')
  })
})

const tr = (id: string, enabled: boolean): MuseTriggerInfo => ({
  id, desc: id, enabled, cooldownHours: 0, lastFiredAt: null, createdAt: '',
  cond: { type: 'db_changed', path: 'a.db', vault: '/v', event: 'row_added', where: [{ column: 'c', op: 'notempty' }] },
  actions: [{ type: 'notify', title: 't' }],
})

/** 可控探针:waitBackend 按 backendOk 给 CFG 或 null;fireReady() 模拟 !ok→ok 边沿。 */
const readyProbe = () => {
  const cbs = new Set<() => void>()
  const st = { backendOk: false, subs: 0, offs: 0 }
  setTanguProbe(probe(async () => (st.backendOk ? CFG : null), (cb) => { cbs.add(cb); st.subs++; return () => { cbs.delete(cb); st.offs++ } }))
  return { st, fireReady: () => { for (const cb of cbs) cb() } }
}

describe('禁用插件 → 它的规则 enabled=false', () => {
  it('只动 plugin:<id>: 前缀且 enabled 的;别家 / 已停的不动;where 与 cooldown 0 原样带回', async () => {
    calls.list = [tr('plugin:pc-erp:a', true), tr('plugin:pc-erp:b', false), tr('plugin:pc-erp2:a', true), tr('w-user1', true)]
    ctxOf('pc-erp')
    expect(usePluginStore.getState().isActive('pc-erp')).toBe(true)
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.save).toHaveLength(1))
    expect(calls.save[0]).toMatchObject({ id: 'plugin:pc-erp:a', enabled: false, cooldown_hours: 0, where: [{ column: 'c', op: 'notempty' }] })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.save).toHaveLength(1)
  })
  it('非 Tangu 宿主(无 waitBackend)禁用时不拉列表', async () => {
    setTanguProbe(probe())
    calls.list = [tr('plugin:pc-erp:a', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.save).toHaveLength(0)
  })
})

describe('ctx.calendar.ensureMember', () => {
  it('登记为成员(路径归一);已是成员 no-op(不覆盖用户改过的列映射)', () => {
    const ctx = ctxOf('pc-erp')
    ctx.calendar!.ensureMember('/erp\\任务表.db', 'c-date', 'c-done')
    expect(memberOf('/v', useCalendarConfig.getState().byVault, 'erp/任务表.db')).toEqual({ dateCol: 'c-date', checkboxCol: 'c-done' })
    useCalendarConfig.getState().addMember('/v', 'erp/任务表.db', 'c-user') // 用户改过
    ctx.calendar!.ensureMember('erp/任务表.db', 'c-date')
    expect(memberOf('/v', useCalendarConfig.getState().byVault, 'erp/任务表.db')).toEqual({ dateCol: 'c-user' })
    ctx.calendar!.ensureMember('', 'c') // 空路径 / 空列:无事发生
    ctx.calendar!.ensureMember('x.db', ' ')
    expect(Object.keys(useCalendarConfig.getState().byVault['/v'].members)).toEqual(['erp/任务表.db'])
  })
  it('库晚到 → 延后登记', async () => {
    vi.useFakeTimers()
    usePageStore.setState({ vaultRoot: null })
    const ctx = ctxOf('pc-erp')
    ctx.calendar!.ensureMember('erp/任务表.db', 'c-date')
    expect(useCalendarConfig.getState().byVault['/late']).toBeUndefined()
    usePageStore.setState({ vaultRoot: '/late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(memberOf('/late', useCalendarConfig.getState().byVault, 'erp/任务表.db')).toEqual({ dateCol: 'c-date' })
  })
})

// ── 宿主重放 ensure(2026-09-02):后端 !ok→ok 边沿 → 对上次失败且仍启用的插件重放一次;节流 ≥30s/插件、上限 3 次。
// 负对照(已实跑红):teardown 去掉 lastEnsure.delete → 「禁用后再启用、setup 不再 ensure → 旧规则集不重放」红;
// 去掉节流 → 「30s 内第二个边沿不重放」红;去掉上限 → 「最多 3 次」红;去掉 pending 闸 → 「在飞不叠加」红。
// (replayFailedEnsures 里再判 activeIds 是测不出来的死代码 —— 去掉它全绿,所以没写。)
describe('宿主重放 ensure', () => {
  const T0 = new Date(2026, 8, 2, 9, 0, 0)

  it('上次失败(后端未就绪)→ 就绪边沿重放一次,规则原样、cfg 取重放时的;成功后再来边沿不重发', async () => {
    const { st, fireReady } = readyProbe()
    const ctx = ctxOf('pc-erp')
    // waitBackend 直接给 null(相当于 60s 超时)
    const r = await ctx.automation!.ensure([rule()])
    expect(r.ok).toBe(false)
    expect(calls.save).toHaveLength(0)
    expect(st.subs).toBe(1)
    st.backendOk = true
    fireReady()
    await vi.waitFor(() => expect(calls.save).toHaveLength(1))
    expect(calls.save[0]).toMatchObject({ id: 'plugin:pc-erp:out-added', vault: '/v', enabled: true })
    await new Promise((r) => setTimeout(r, 5))
    fireReady()
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.save).toHaveLength(1) // 已成功的不重发
  })

  it('上次成功 → 边沿不重放;探针没有 subscribeReady(旧宿主 / 台架)→ 没有重放也不崩', async () => {
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    const ctx = ctxOf('pc-erp')
    expect(await ctx.automation!.ensure([rule()])).toEqual({ ok: true, errors: [] })
    fireReady()
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.save).toHaveLength(1)
    setTanguProbe(probe(async () => null))
    const c2 = ctxOf('pc-erp2')
    expect((await c2.automation!.ensure([rule()])).ok).toBe(false)
    expect(calls.save).toHaveLength(1)
  })

  it('禁用即删记录:禁用后再启用、setup 这次不再 ensure(如插件升级去掉了规则)→ 边沿不把旧规则集发出去', async () => {
    writablePreferences()
    const { st, fireReady } = readyProbe()
    let first = true
    usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
    usePluginStore.getState().init([{ id: 'pc-erp', name: 'pc-erp', version: '0', setup: (c) => {
      if (first) { first = false; void c.automation!.ensure([rule()]) }
    } }])
    await new Promise((r) => setTimeout(r, 5)) // 首次 ensure 失败(后端未就绪)已记录
    usePluginStore.getState().disable('pc-erp')
    usePluginStore.getState().enable('pc-erp') // 这次 setup 不 ensure
    st.backendOk = true
    fireReady()
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.save.filter((u) => u.enabled)).toHaveLength(0)
  })

  it('节流:同插件两次重放至少隔 30s;上限 3 次;单条 HTTP 失败也算失败会重放', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    calls.failIds.add('plugin:pc-erp:out-added')
    const { saveMuseTrigger } = await import('../../services/backendService')
    vi.mocked(saveMuseTrigger).mockClear() // 失败的 upsert 不进 calls.save,按 mock 调用次数数(跨用例累计,先清)
    const attempts = (): number => vi.mocked(saveMuseTrigger).mock.calls.length
    const ctx = ctxOf('pc-erp')
    const r = await ctx.automation!.ensure([rule()])
    expect(r.ok).toBe(false)
    expect(attempts()).toBe(1)
    fireReady() // 第 1 次重放:离上次重放(从未)不受节流
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(2)
    await vi.advanceTimersByTimeAsync(10_000)
    fireReady() // 10s 内第二个边沿 → 节流,不重放
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(2)
    await vi.advanceTimersByTimeAsync(30_000)
    fireReady() // 第 2 次
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(3)
    await vi.advanceTimersByTimeAsync(30_000)
    fireReady() // 第 3 次(满)
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(4)
    await vi.advanceTimersByTimeAsync(30_000)
    fireReady() // 第 4 次:上限,不重放
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(4)
    // 插件自己再调 ensure → 计数归零,之后又能重放
    await ctx.automation!.ensure([rule()])
    expect(attempts()).toBe(5)
    await vi.advanceTimersByTimeAsync(30_000)
    fireReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts()).toBe(6)
  })

  it('原始 ensure 还在等库(在飞)时来了边沿 → 不叠加一次;探针换了会退掉旧订阅重挂', async () => {
    vi.useFakeTimers()
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    usePageStore.setState({ vaultRoot: null })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule()])
    await vi.advanceTimersByTimeAsync(1_000)
    fireReady()
    await vi.advanceTimersByTimeAsync(0)
    usePageStore.setState({ vaultRoot: '/late' })
    await vi.advanceTimersByTimeAsync(0)
    expect(await p).toEqual({ ok: true, errors: [] })
    expect(calls.save).toHaveLength(1)
    // 探针换了(重装配):旧订阅退掉、新探针挂上
    const second = readyProbe()
    second.st.backendOk = false
    const c2 = ctxOf('pc-erp')
    expect((await c2.automation!.ensure([rule()])).ok).toBe(false)
    expect(st.offs).toBe(1)
    expect(second.st.subs).toBe(1)
  })
})

// ── 禁用的欠账与串行(2026-09-02,codex 二轮 high):后端不在时 disablePluginRules 原来直接 return,
//    规则在引擎里仍是 enabled —— 后端一恢复照跑数据库动作,而 UI 上插件早已禁用。
// 负对照(已实跑红):
//  · onBackendReadyEdge 去掉 replayPendingDisables → 「就绪边沿发出 enabled:false」红(save 恒 0);
//  · enable() 去掉 pendingDisable.delete → 「重新启用作废」红(边沿把刚开的插件的规则关了);
//  · disablePluginRules 去掉 serialByPlugin(直接跑函数体)→ 「ensure 发到一半禁用」红(名册里还没有那两条,零停用);
//  · 串行段里去掉 activeIds 复查 → 「排队期间又启用」红(把用户刚开的插件的规则关了)。
describe('禁用规则的墓碑 / 就绪边沿重放 / 与 ensure 串行', () => {
  const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))
  /** 引擎名册按「已发生的 save」派生 —— 静态 list 量不出「下发」与「停用」的先后。 */
  const derivedList = (): MuseTriggerInfo[] => {
    const last = new Map<string, MuseTriggerUpsert>()
    for (const u of calls.save) last.set(String(u.id), u)
    return [...last.values()].map((u) => tr(String(u.id), u.enabled !== false))
  }
  const lastSaveOf = (id: string): MuseTriggerUpsert | undefined => calls.save.filter((u) => u.id === id).at(-1)

  it('后端不在 → 落墓碑、零下发;就绪边沿真的发出 enabled:false,成功后墓碑消失', async () => {
    const { st, fireReady } = readyProbe()
    calls.list = [tr('plugin:pc-erp:a', true), tr('w-user1', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')?.pending).toBe(false))
    expect(calls.save).toHaveLength(0)
    expect(getPluginDisableState('pc-erp')!.errors.join('|')).toMatch(/未就绪/)
    st.backendOk = true
    fireReady()
    await vi.waitFor(() => expect(calls.save).toHaveLength(1))
    expect(calls.save[0]).toMatchObject({ id: 'plugin:pc-erp:a', enabled: false })
    expect(getPluginDisableState('pc-erp')).toBeNull() // 关成了 = 没有欠账
  })

  describe('跨重启的欠账(amadeus.plugins.rulesOwed)', () => {
    const KEY = 'amadeus.plugins.rulesOwed'
    let ls: Map<string, string>
    beforeEach(() => {
      ls = new Map()
      vi.stubGlobal('localStorage', { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v) }, removeItem: (k: string) => { ls.delete(k) } })
      vi.stubGlobal('window', {})
    })
    afterEach(() => { vi.unstubAllGlobals() })

    it('后端不在 → 落盘;关成了 → 销账', async () => {
      const { st, fireReady } = readyProbe()
      calls.list = [tr('plugin:pc-erp:a', true)]
      ctxOf('pc-erp')
      usePluginStore.getState().disable('pc-erp')
      await vi.waitFor(() => expect(getPluginDisableState('pc-erp')?.pending).toBe(false))
      expect(JSON.parse(ls.get(KEY)!)).toEqual(['pc-erp'])
      st.backendOk = true
      fireReady()
      await vi.waitFor(() => expect(getPluginDisableState('pc-erp')).toBeNull())
      expect(JSON.parse(ls.get(KEY)!)).toEqual([])
    })

    it('上次运行没关成、插件已经不在了 → 这次 loadExternal 后补关(负对照:去掉重放这条红)', async () => {
      calls.list = [tr('plugin:pc-gone:a', true), tr('plugin:pc-other:a', true)]
      ls.set(KEY, JSON.stringify(['pc-gone']))
      usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
      await usePluginStore.getState().loadExternal()
      await vi.waitFor(() => expect(calls.save).toHaveLength(1))
      expect(calls.save[0]).toMatchObject({ id: 'plugin:pc-gone:a', enabled: false })
      await vi.waitFor(() => expect(JSON.parse(ls.get(KEY)!)).toEqual([]))
    })

    it('记着欠账但插件又跑起来了 → start 销账', () => {
      ls.set(KEY, JSON.stringify(['pc-erp']))
      ctxOf('pc-erp')
      expect(JSON.parse(ls.get(KEY)!)).toEqual([])
    })
  })

  it('墓碑挂着时用户又把插件启用了 → 墓碑作废,后续边沿不再去关它的规则', async () => {
    writablePreferences()
    const { st, fireReady } = readyProbe()
    calls.list = [tr('plugin:pc-erp:a', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')?.pending).toBe(false))
    usePluginStore.getState().enable('pc-erp')
    expect(getPluginDisableState('pc-erp')).toBeNull()
    st.backendOk = true
    fireReady()
    await tick(10)
    expect(calls.save).toHaveLength(0)
  })

  it('ensure 正发到一半时用户禁用 → disable 排在下发之后,两条规则最终都是停用的', async () => {
    setTanguProbe(probe(async () => CFG))
    calls.listOf = derivedList
    let release = (): void => {}
    calls.hold = new Promise<void>((r) => { release = r })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule({ key: 'a' }), rule({ key: 'b' })])
    await tick()
    expect(calls.save).toHaveLength(0) // 第一笔 upsert 挂住了 = ensure 正发到一半
    usePluginStore.getState().disable('pc-erp')
    await tick()
    release()
    expect((await p).ok).toBe(true)
    await vi.waitFor(() => expect(calls.save.filter((u) => u.enabled === false)).toHaveLength(2))
    expect(lastSaveOf('plugin:pc-erp:a')!.enabled).toBe(false)
    expect(lastSaveOf('plugin:pc-erp:b')!.enabled).toBe(false)
    expect(getPluginDisableState('pc-erp')).toBeNull()
  })

  it('禁用排队期间用户又启用了 → 串行段里复查活性,不关用户刚开的插件的规则', async () => {
    writablePreferences()
    setTanguProbe(probe(async () => CFG))
    calls.listOf = derivedList
    let release = (): void => {}
    calls.hold = new Promise<void>((r) => { release = r })
    const ctx = ctxOf('pc-erp')
    const p = ctx.automation!.ensure([rule({ key: 'a' })])
    await tick()
    usePluginStore.getState().disable('pc-erp')
    await tick()
    usePluginStore.getState().enable('pc-erp')
    release()
    await p
    await tick(10)
    expect(calls.save.filter((u) => u.enabled === false)).toHaveLength(0)
    expect(lastSaveOf('plugin:pc-erp:a')!.enabled).toBe(true)
  })

  // 停用与 ensure 的不对称:ensure 重放放弃了最坏是「规则没登上」,停用放弃了是「用户以为停了、引擎里照跑」。
  // 负对照:把 replayPendingDisables 的条件改回 `st.replays >= ENSURE_REPLAY_MAX || …` → 本条红(第 4 次边沿不再重试)。
  it('停用重放不封顶:连失败 4 次后,后端好了那次边沿仍然把规则关掉', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 8, 2, 9, 0, 0))
    const { st, fireReady } = readyProbe() // backendOk = false
    calls.list = [tr('plugin:pc-erp:a', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.advanceTimersByTimeAsync(60_000) // waitBackend 等满 → 落墓碑
    expect(getPluginDisableState('pc-erp')?.pending).toBe(false)
    for (let i = 0; i < 4; i++) { // 四次边沿,后端始终不在 → 四次都失败(ensure 的上限是 3)
      fireReady()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(calls.save).toHaveLength(0)
    }
    expect(getPluginDisableState('pc-erp')!.replays).toBeGreaterThanOrEqual(4)
    st.backendOk = true
    await vi.advanceTimersByTimeAsync(30_000) // 过节流
    fireReady()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.save).toHaveLength(1)
    expect(calls.save[0]).toMatchObject({ id: 'plugin:pc-erp:a', enabled: false })
    expect(getPluginDisableState('pc-erp')).toBeNull()
  })
})

describe('ctx.databases / ctx.noteTasks 的能力闸(default-deny)', () => {
  it('manifest 没声明 → 整个不存在;声明了哪个就只有哪个', () => {
    const plain = ctxOf('plain')
    expect(plain.databases).toBeUndefined()
    expect(plain.noteTasks).toBeUndefined()
    let ref: Ctx | null = null
    usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
    usePluginStore.getState().init([{ id: 'cap', name: 'cap', version: '0', capabilities: ['databases'], setup: (c) => { ref = c } }])
    expect(typeof ref!.databases?.subscribe).toBe('function')
    expect(ref!.noteTasks).toBeUndefined()
  })

  // 负对照(10-17 实跑红):pluginStore 里 calendar 档改成恒注入 → 第一段红。
  it("ctx.calendar:ensureMember 人人有;subscribe / 写口只有声明了 'calendar' 才有(不是空壳)", () => {
    const plain = ctxOf('plain-cal')
    expect(typeof plain.calendar?.ensureMember).toBe('function')
    for (const k of ['subscribe', 'setColor', 'setHidden', 'setDefault', 'setMember', 'removeMember'] as const) expect(plain.calendar?.[k], k).toBeUndefined()
    let ref: Ctx | null = null
    usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
    usePluginStore.getState().init([{ id: 'cal', name: 'cal', version: '0', capabilities: ['calendar'], setup: (c) => { ref = c } }])
    expect(typeof ref!.calendar?.subscribe).toBe('function')
    expect(typeof ref!.calendar?.ensureMember).toBe('function')
    expect(ref!.databases).toBeUndefined()
  })
})

describe('ctx.notify 的 action / key(10-17)', () => {
  it('通知展示名跟随发送时语言，缺英文时回退；插件身份和去重键不变', async () => {
    const { useNotifications } = await import('../../stores/notificationStore')
    const { currentLocale, setLocaleGlobal } = await import('../../i18n')
    const previousLocale = currentLocale()
    const ctx = ctxOf('calendar-label')
    usePluginStore.setState((s) => ({ plugins: s.plugins.map((p) => ({ ...p, name: '日历与待办', nameEn: 'Calendar and tasks' })) }))
    try {
      for (const [locale, expected] of [['en', 'Calendar and tasks'], ['zh', '日历与待办']] as const) {
        setLocaleGlobal(locale)
        useNotifications.setState({ items: [], queue: [] })
        ctx.notify?.('Added', { key: 'task-added' })
        expect(useNotifications.getState().items.at(-1)).toMatchObject({
          sourceLabel: expected, event: 'plugin:calendar-label', dedupeKey: 'plugin:calendar-label:task-added',
        })
      }
      setLocaleGlobal('en')
      usePluginStore.setState((s) => ({ plugins: s.plugins.map((p) => ({ ...p, nameEn: undefined })) }))
      useNotifications.setState({ items: [], queue: [] })
      ctx.notify?.('Added')
      expect(useNotifications.getState().items.at(-1)?.sourceLabel).toBe('日历与待办')
    } finally {
      setLocaleGlobal(previousLocale)
      useNotifications.setState({ items: [], queue: [] })
    }
  })

  // 负对照(10-17 实跑红):动作不看 ctxAlive → 「停用后」红;key 不加插件前缀 → dedupeKey 那条红;
  // 带 key 时不显式给 action / store 合并仍用 ?? 沿用 → 「旧按钮要清掉」红。
  it('带动作的卡停 8 秒、key 按插件加前缀;动作在插件停用后不调;坏动作不挂按钮', async () => {
    const { useNotifications } = await import('../../stores/notificationStore')
    useNotifications.setState({ items: [], queue: [] })
    const run = vi.fn()
    const ctx = ctxOf('ntf')
    ctx.notify?.('已删除', { action: { label: ' 撤销 ', run }, key: 'undo' })
    const item = useNotifications.getState().items.at(-1)!
    expect(item).toMatchObject({ dedupeKey: 'plugin:ntf:undo', durationMs: 8000 })
    expect(item.action?.label).toBe('撤销')
    item.action!.run()
    expect(run).toHaveBeenCalledTimes(1)
    ctx.notify?.('坏的', { action: { label: '', run } })
    ctx.notify?.('也坏', { action: { label: 'x' } as unknown as { label: string; run(): void } })
    expect(useNotifications.getState().items.slice(-2).every((i) => !i.action)).toBe(true)
    // 同 key 的下一条没带动作:合并后旧按钮要清掉(Codex P2:不然「已删除 B」上点撤销撤的是 A)
    ctx.notify?.('已删除 B', { key: 'undo' })
    const merged = useNotifications.getState().items.find((i) => i.dedupeKey === 'plugin:ntf:undo')!
    expect(merged.text).toBe('已删除 B')
    expect(merged.action).toBeUndefined()
    usePluginStore.getState().disable('ntf')
    item.action!.run()
    expect(run).toHaveBeenCalledTimes(1)
  })

  // 负对照:pluginStore 不给 replace → 「×2」那条红(count 是 2、标题还是乙组)
  it('同 key 的后一张顶掉前一张:不累计 ×N,标题 / 文案 / 按钮换成新的;宿主自己的去重照旧计数', async () => {
    const { notifyApp, useNotifications } = await import('../../stores/notificationStore')
    useNotifications.setState({ items: [], queue: [] })
    const ctx = ctxOf('ntf-replace')
    const toB = vi.fn()
    ctx.notify?.('Bob：乙组消息', { title: '乙组', key: 'phone', sticky: false, action: { label: '打开', run: vi.fn() } })
    ctx.notify?.('Bob：丙组消息', { title: '丙组', key: 'phone', sticky: false, action: { label: '打开', run: toB } })
    const mine = useNotifications.getState().items.filter((i) => i.dedupeKey === 'plugin:ntf-replace:phone')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ text: 'Bob：丙组消息', title: '丙组', count: 1, durationMs: 8000 })
    mine[0].action!.run()
    expect(toB).toHaveBeenCalledTimes(1) // 按钮是丙组的
    // 插件自己数件数的那种卡:宿主不再叠 ×3
    for (const n of [1, 2, 3]) ctx.notify?.(`(${n}) 张三：第 ${n} 条`, { title: '张三', key: 'conv-1' })
    expect(useNotifications.getState().items.find((i) => i.dedupeKey === 'plugin:ntf-replace:conv-1')).toMatchObject({ text: '(3) 张三：第 3 条', count: 1 })
    // 不带 key 的各是各的;宿主自己的去重键照旧累计
    notifyApp({ text: 'host', dedupeKey: 'host-k' })
    notifyApp({ text: 'host again', dedupeKey: 'host-k' })
    expect(useNotifications.getState().items.find((i) => i.dedupeKey === 'host-k')?.count).toBe(2)
    useNotifications.setState({ items: [], queue: [] })
  })
})

describe('ctx.notify 的 undo / urgent(手机横幅,11-15)', () => {
  // 负对照:pluginStore 不把 undo / urgent 交给 store → 撤销那张在手机上只停 5 秒、被节流;等你批准那张被节流
  it('undo:手机上停 8 秒、不受节流;urgent:不受节流;只认布尔 true;桌面停留不变', async () => {
    const { useNotifications, resetNotificationThrottle } = await import('../../stores/notificationStore')
    vi.useFakeTimers()
    try {
      useNotifications.getState().setBanner(true)
      useNotifications.getState().dismissAll()
      resetNotificationThrottle()
      const ctx = ctxOf('ntf-phone')
      ctx.notify?.('张三：在吗', { key: 'phone' })
      useNotifications.getState().dismiss(useNotifications.getState().items[0].id, 'user') // 用户划走:这个插件冷却 2 分钟
      vi.advanceTimersByTime(300)
      ctx.notify?.('又一条', { key: 'phone' })
      expect(useNotifications.getState().items, '冷却中的普通卡不该出').toHaveLength(0)
      ctx.notify?.('Agent 等你批准', { key: 'approval:1', urgent: true })
      expect(useNotifications.getState().items.map((n) => n.text)).toEqual(['Agent 等你批准'])
      expect(useNotifications.getState().items[0]).toMatchObject({ urgent: true, dedupeKey: 'plugin:ntf-phone:approval:1' })
      useNotifications.getState().dismissAll()
      ctx.notify?.('已删除「周会」', { key: 'undo', undo: true, action: { label: '撤销', run: vi.fn() } })
      expect(useNotifications.getState().items[0]).toMatchObject({ undo: true, text: '已删除「周会」' })
      vi.advanceTimersByTime(7999)
      expect(useNotifications.getState().items).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(useNotifications.getState().items).toHaveLength(0)
      // 只认 true:字符串、1 都不算
      vi.advanceTimersByTime(120_000)
      useNotifications.getState().dismissAll()
      ctx.notify?.('x', { undo: 'yes' as unknown as boolean, urgent: 1 as unknown as boolean })
      expect(useNotifications.getState().items[0]).toMatchObject({ undo: undefined, urgent: undefined })
      // 桌面:带按钮照旧 8 秒,不看 undo
      useNotifications.getState().setBanner(false)
      useNotifications.getState().dismissAll()
      ctx.notify?.('desk', { action: { label: 'Open', run: vi.fn() } })
      vi.advanceTimersByTime(7999)
      expect(useNotifications.getState().items).toHaveLength(1)
    } finally {
      useNotifications.getState().setBanner(false)
      useNotifications.getState().dismissAll()
      resetNotificationThrottle()
      vi.useRealTimers()
    }
  })
})

describe('ctx.automation.registerTrigger / emit', () => {
  const trigger = { id: 'ping', name: { zh: '收到', en: 'Ping' } }

  it('登记后事件跟在登记后面发;停用插件按 key 注销,之后 emit 不再发', async () => {
    setTanguProbe(probe(async () => CFG))
    const ctx = ctxOf('demo-trig')
    const auto = ctx.automation!
    const res = auto.registerTrigger(trigger)
    auto.emit('ping', { room: 'a' })
    expect(await res).toEqual({ ok: true })
    await vi.waitFor(() => expect(calls.triggers).toEqual(['+demo-trig:ping', '!demo-trig:ping:{"room":"a"}']))
    usePluginStore.getState().disable('demo-trig')
    await vi.waitFor(() => expect(calls.triggers.at(-1)).toBe('-demo-trig:ping'))
    const before = calls.triggers.length
    auto.emit('ping')
    expect(await auto.registerTrigger(trigger)).toEqual({ ok: false, error: 'plugin disabled' })
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.triggers).toHaveLength(before)
  })

  it('后端重启(就绪边沿)补登还活着的;停用过的不补', async () => {
    let fire = (): void => {}
    setTanguProbe(probe(async () => CFG, (cb) => { fire = cb; return () => {} }))
    const ctx = ctxOf('demo-trig2')
    await ctx.automation!.registerTrigger(trigger)
    calls.triggers = []
    fire()
    await vi.waitFor(() => expect(calls.triggers).toEqual(['+demo-trig2:ping']))
    usePluginStore.getState().disable('demo-trig2')
    await vi.waitFor(() => expect(calls.triggers.at(-1)).toBe('-demo-trig2:ping'))
    calls.triggers = []
    fire()
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.triggers).toEqual([])
  })

  it('注销没成:下次就绪边沿补;再登记回来就不欠了', async () => {
    let fire = (): void => {}
    setTanguProbe(probe(async () => CFG, (cb) => { fire = cb; return () => {} }))
    const ctx = ctxOf('demo-trig4')
    await ctx.automation!.registerTrigger(trigger)
    calls.failDrop = true
    usePluginStore.getState().disable('demo-trig4')
    await new Promise((r) => setTimeout(r, 5))
    calls.failDrop = false
    calls.triggers = []
    fire()
    await vi.waitFor(() => expect(calls.triggers).toEqual(['-demo-trig4:ping']))
    calls.triggers = []
    fire()
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.triggers).toEqual([])

    const again = ctxOf('demo-trig5')
    await again.automation!.registerTrigger(trigger)
    calls.failDrop = true
    usePluginStore.getState().disable('demo-trig5')
    await new Promise((r) => setTimeout(r, 5))
    calls.failDrop = false
    const back = ctxOf('demo-trig5')
    await back.automation!.registerTrigger(trigger)
    calls.triggers = []
    fire()
    await new Promise((r) => setTimeout(r, 5))
    expect(calls.triggers).toEqual(['+demo-trig5:ping'])
  })

  it('后端没起来 → 返回失败不抛,不阻塞', async () => {
    setTanguProbe(probe(async () => null))
    expect(await ctxOf('demo-trig3').automation!.registerTrigger(trigger)).toEqual({ ok: false, error: 'engine not ready' })
    expect(calls.triggers).toEqual([])
  })
})

describe('插件停用 / 启用 → 随包模板实例 pause / resume(第 2 步)', () => {
  // 「欠一次 resume」记在 localStorage(跨重启);resume 只主窗发
  beforeEach(() => {
    const ls = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v) }, removeItem: (k: string) => { ls.delete(k) } })
    vi.stubGlobal('window', {})
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('停用:先 pause 再拉名单关前缀规则;启用:resume 一次;之后再启动不再 resume', async () => {
    calls.list = [tr('plugin:pc-erp:a', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.save).toHaveLength(1))
    expect(calls.order).toEqual(['pause:pc-erp', 'list'])
    expect(getPluginDisableState('pc-erp')).toBeNull()
    usePluginStore.getState().enable('pc-erp')
    await vi.waitFor(() => expect(calls.order).toContain('resume:pc-erp'))
    expect(getPluginResumeState('pc-erp')).toBeNull()
    // 欠账已销:插件重载 / 下次启动(重新 init)不再翻开关
    calls.order = []
    ctxOf('pc-erp')
    expect(usePluginStore.getState().isActive('pc-erp')).toBe(true)
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.order).toEqual([])
  })

  it('pause 失败不吞:留墓碑;就绪边沿重放成功后墓碑消失', async () => {
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    calls.failSwitch = true
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')?.pending).toBe(false))
    expect(getPluginDisableState('pc-erp')!.errors[0]).toMatch(/^templates: HTTP 500/)
    calls.failSwitch = false
    fireReady()
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')).toBeNull())
    expect(calls.order).toContain('pause:pc-erp')
  })

  it('resume 失败不吞:留墓碑;边沿重放开回;排队时插件又停了 → 作废不发', async () => {
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.order).toContain('pause:pc-erp'))
    calls.failSwitch = true
    usePluginStore.getState().enable('pc-erp')
    await vi.waitFor(() => expect(getPluginResumeState('pc-erp')?.pending).toBe(false))
    expect(getPluginResumeState('pc-erp')!.errors[0]).toMatch(/HTTP 500/)
    calls.failSwitch = false
    fireReady()
    await vi.waitFor(() => expect(getPluginResumeState('pc-erp')).toBeNull())
    expect(calls.order.filter((x) => x === 'resume:pc-erp')).toHaveLength(1)
  })

  it('★ 返修 2:pause / resume 带点下去那一刻的 seq;重放沿用同一个;resume 的比 pause 的新', async () => {
    const { st, fireReady } = readyProbe()
    st.backendOk = true
    calls.failSwitch = true
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')?.pending).toBe(false))
    calls.failSwitch = false
    fireReady()
    await vi.waitFor(() => expect(getPluginDisableState('pc-erp')).toBeNull())
    expect(calls.seqs).toHaveLength(2)
    expect(calls.seqs[1]).toBe(calls.seqs[0])
    await new Promise((r) => setTimeout(r, 2))
    usePluginStore.getState().enable('pc-erp')
    await vi.waitFor(() => expect(calls.order).toContain('resume:pc-erp'))
    expect(calls.seqs[2]).toBeGreaterThan(calls.seqs[0])
  })

  it('★ 返修 4:引擎回 409(这次已经旧了、没执行)→ 销账,不留墓碑、不再欠 resume', async () => {
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.order).toContain('pause:pc-erp'))
    calls.staleSwitch = true
    usePluginStore.getState().enable('pc-erp')
    await vi.waitFor(() => expect(calls.seqs).toHaveLength(2))
    await vi.waitFor(() => expect(getPluginResumeState('pc-erp')).toBeNull())
    expect(localStorage.getItem('amadeus.plugins.templatesPaused') ?? '[]').not.toContain('pc-erp')
  })

  it('★ 返修 27:resume 排队时插件又被停用 → 这次 resume 作废不发,欠账留着;第二次停用照发 pause', async () => {
    calls.list = [tr('plugin:pc-erp:a', true)]
    ctxOf('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.save).toHaveLength(1))
    calls.order = []
    // 打开(resume 还在等引擎 / 排队)紧接着又停用:resume 轮到时插件已不在跑
    calls.list = [tr('plugin:pc-erp:a', false), tr('plugin:pc-erp:b', true)]
    usePluginStore.getState().enable('pc-erp')
    usePluginStore.getState().disable('pc-erp')
    await vi.waitFor(() => expect(calls.order).toContain('pause:pc-erp'))
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.order).not.toContain('resume:pc-erp')
    expect(getPluginResumeState('pc-erp')).toBeNull()
    expect(localStorage.getItem('amadeus.plugins.templatesPaused')).toContain('pc-erp')
  })

  it('id 不合引擎模板口径(大写 / 点)→ 不发 pause / resume', async () => {
    ctxOf('Pc.Erp')
    usePluginStore.getState().disable('Pc.Erp')
    await vi.waitFor(() => expect(calls.order).toContain('list'))
    expect(calls.order.some((x) => x.startsWith('pause'))).toBe(false)
  })
})
