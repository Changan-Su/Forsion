/**
 * connect 代数(2026-09-02 Codex 评审 #3):老 token 的 connectOnce 晚到的 401 不许盖掉新 token 已成功的 connState,
 * 也不许把 lastConnectAuthRejected 置真停掉 boot 的重试环。两条乱序场景都用 boot 真流程跑(managed、快照 ready、
 * 引擎带新 token 重启 = starting → ready 广播),testConnection 按 token 各给一个 deferred,手动控制完成顺序。
 * 负对照:去掉 connectOnce 里的 `if (!latest()) return` → ① connState 变 err、② 15s 后不再 connect。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthStatusInfo, ModelsResponse } from '../types'

type ConnResult = { ok: boolean; message: string; authRejected?: boolean }
const deferreds = new Map<string, { resolve: (r: ConnResult) => void }>()
/** 每次探测实际带出去的令牌(P1-K6 S3:connect 传的是活目标,令牌在 headers() 里现读 —— 与发请求那一刻同源)。 */
const seenTokens: string[] = []
const testConnection = vi.fn((t: { headers: () => Promise<Record<string, string>> }) => new Promise<ConnResult>((resolve) => {
  // headers() 的函数体在第一个 await 之前就同步读完令牌(targets.ts 的约定):登记推迟一个微任务,读到的仍是调用那一刻的令牌
  void t.headers().then((h) => {
    const token = (h.Authorization || '').replace(/^Bearer /, '')
    seenTokens.push(token)
    deferreds.set(token, { resolve })
  })
}))
vi.mock('../services/agentRunService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/agentRunService')>()),
  testConnection: (c: any) => testConnection(c),
}))

const { useApp, BOOT_RETRY_MS, defaultModelOf } = await import('./appStore')
await import('../tangu/store/standalone')
const backendApi = await import('../services/backendService')
const { catalogFor, ensureCatalog, ensureCatalogModels, forgetCatalog, rememberCatalog } = await import('../services/engine/catalog')
const { useEngineFocus, resetFocusForTests } = await import('../services/engine/targets')
const initial = useApp.getState()

type St = { state: 'stopped' | 'starting' | 'ready' | 'crashed'; url: string | null; pid: number | null; lastError: string | null }
const ready: St = { state: 'ready', url: 'http://127.0.0.1:1', pid: 1, lastError: null }

/** 假 window.tangu(照 appStore.boot.test):cfg 可改 token 模拟引擎换 token 重启;广播只送给已注册监听器。 */
function arm(authInfo: AuthStatusInfo | null = null) {
  const listeners = new Set<(st: St) => void>()
  const authListeners = new Set<() => void>()
  const providerListeners = new Set<() => void>()
  let status = ready
  const cfg = { mode: 'managed', backendUrl: 'http://127.0.0.1:1', token: 'old', modelId: '', backendState: { state: 'ready' } }
  const tangu = {
    getConfig: () => new Promise((r) => setTimeout(() => r({ ...cfg }), 0)),
    onBackendStatus: (cb: (st: St) => void) => { listeners.add(cb); return () => listeners.delete(cb) },
    onAuthChanged: (cb: () => void) => { authListeners.add(cb); return () => authListeners.delete(cb) },
    onProvidersReloaded: (cb: () => void) => { providerListeners.add(cb); return () => providerListeners.delete(cb) },
    backendStatus: () => Promise.resolve(status),
    authStatus: () => Promise.resolve(authInfo),
    listProviders: () => Promise.resolve([]),
    envCheck: () => Promise.resolve({}),
  }
  // resetAccountQuotaScope / publishAccountQuota 在切号时发窗口事件:桩得是个真 EventTarget
  const events = new EventTarget()
  ;(globalThis as any).window = { tangu, addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events) }
  useApp.setState({ ...initial, tr: (k: string) => k, toast: () => {} }, true)
  return { cfg, broadcast: (st: St) => { status = st; listeners.forEach((cb) => cb(st)) }, broadcastAuth: () => authListeners.forEach((cb) => cb()),
    reloadProviders: () => providerListeners.forEach(cb => cb()) }
}
const tick = (ms = 5) => vi.advanceTimersByTimeAsync(ms)

/** boot(老 token 起一次 connect,挂起)→ 引擎带新 token 重启(starting → ready)→ 新 token 再起一次 connect(挂起)。 */
async function twoInFlight() {
  const { cfg, broadcast } = arm()
  const p = useApp.getState().boot()
  await tick(10)
  await p
  expect(testConnection).toHaveBeenCalledTimes(1)
  expect(deferreds.has('old')).toBe(true)
  cfg.token = 'new'
  broadcast({ ...ready, state: 'starting' })
  broadcast(ready)
  await tick(10)
  expect(testConnection).toHaveBeenCalledTimes(2)
  expect(deferreds.has('new')).toBe(true)
  return { broadcast }
}

describe('appStore.connect:代数只认最新', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    deferreds.clear()
    seenTokens.length = 0
    testConnection.mockClear()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  })
  afterEach(() => {
    forgetCatalog()
    resetFocusForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete (globalThis as any).window
  })

  const models = (id: string): ModelsResponse => ({
    models: [{ id, name: id, source: 'direct', provider: id.split('/')[0] }], defaultModelId: id,
    directProviders: [{ providerId: id.split('/')[0], modelIds: [id.split('/').at(-1)!] }],
  })

  it('refreshes only models after a save and drops late connection and catalog responses', async () => {
    const h = arm()
    h.cfg.modelId = 'one/chat'
    const pending: Array<(m: ModelsResponse) => void> = []
    const list = vi.spyOn(backendApi, 'listModels').mockImplementation(() => new Promise(resolve => pending.push(resolve)))
    vi.spyOn(backendApi, 'listSessions').mockResolvedValue([])
    const boot = useApp.getState().boot()
    await tick()
    await boot
    deferreds.get('old')!.resolve({ ok: true, message: 'ok' })
    await tick()
    expect(list).toHaveBeenCalledOnce()
    const full = ensureCatalog('home', { force: true })
    const partial = ensureCatalogModels('home', 0)
    h.reloadProviders()
    expect(list).toHaveBeenCalledTimes(4)
    pending[3](models('two/chat'))
    await tick()
    for (const resolve of pending.slice(0, 3)) resolve(models('one/chat'))
    await Promise.all([full, partial])
    await tick()
    expect(useApp.getState().modelsResp?.defaultModelId).toBe('two/chat')
    expect(catalogFor('home')?.models?.defaultModelId).toBe('two/chat')
    expect(defaultModelOf(useApp.getState())).toBe('two/chat')
    expect(useApp.getState().cfg.modelId).toBe('one/chat')
    expect(testConnection).toHaveBeenCalledOnce()
  })

  it('updates the home cache off focus and ignores an earlier save, another account and external mode', async () => {
    const h = arm()
    h.cfg.backendState.state = 'starting'
    const boot = useApp.getState().boot()
    await tick()
    await boot
    const pending: Array<(m: ModelsResponse) => void> = []
    const list = vi.spyOn(backendApi, 'listModels').mockImplementation(() => new Promise(resolve => pending.push(resolve)))
    const key = 'unit:work'
    useEngineFocus.setState({ ref: { kind: 'unit', unitId: 'work' } })
    useApp.setState({ modelsResp: models('remote') })
    rememberCatalog(key, { models: models('remote') })
    h.reloadProviders()
    h.reloadProviders()
    expect(list.mock.calls.map(([target]) => target.key)).toEqual(['home', 'home'])
    pending[1](models('latest'))
    pending[0](models('stale'))
    await tick()
    expect(catalogFor('home')?.models?.defaultModelId).toBe('latest')
    expect(catalogFor(key)?.models?.defaultModelId).toBe('remote')
    expect(useApp.getState().modelsResp?.defaultModelId).toBe('remote')
    h.reloadProviders()
    const stale = ensureCatalogModels('home', 0)
    const full = ensureCatalog('home', { force: true })
    h.broadcastAuth()
    pending[2](models('other-account'))
    pending[3](models('other-account'))
    pending[4](models('other-account'))
    await Promise.all([stale, full])
    await tick()
    expect(catalogFor('home')?.models?.defaultModelId).not.toBe('other-account')
    expect(useApp.getState().modelsResp).toBeNull()
    useApp.setState({ desktopMode: 'external' })
    h.reloadProviders()
    expect(list).toHaveBeenCalledTimes(5)
  })

  it('retains the last known catalog when refreshing the new models fails', async () => {
    const h = arm()
    h.cfg.backendState.state = 'starting'
    const boot = useApp.getState().boot()
    await tick()
    await boot
    rememberCatalog('home', { models: models('known') })
    useApp.setState({ modelsResp: models('known') })
    const list = vi.spyOn(backendApi, 'listModels').mockRejectedValue(new Error('offline'))
    h.reloadProviders()
    await tick()
    expect(list).toHaveBeenCalledOnce()
    expect(useApp.getState().modelsResp?.defaultModelId).toBe('known')
    expect(catalogFor('home')?.models?.defaultModelId).toBe('known')
  })

  it('① 新 token 先成功、老 token 的 401 后到 → connState 仍是 ok(老结果作废)', async () => {
    await twoInFlight()
    deferreds.get('new')!.resolve({ ok: true, message: 'ok' })
    await tick()
    expect(useApp.getState().connState).toBe('ok')
    deferreds.get('old')!.resolve({ ok: false, message: '401', authRejected: true })
    await tick()
    expect(useApp.getState().connState).toBe('ok')
    expect(useApp.getState().connMessage).toBe('ok')
  })

  it('② 新 token 先 ECONNREFUSED、老 token 的 401 后到 → 重试环不被停:15s 后照样再 connect,连上即 ok', async () => {
    await twoInFlight()
    deferreds.get('new')!.resolve({ ok: false, message: 'ECONNREFUSED' })
    await tick()
    expect(useApp.getState().connState).toBe('err')
    deferreds.get('old')!.resolve({ ok: false, message: '401', authRejected: true })
    await tick()
    expect(useApp.getState().connMessage).toBe('ECONNREFUSED') // 老 401 没盖上来
    await tick(BOOT_RETRY_MS + 20)
    expect(testConnection).toHaveBeenCalledTimes(3) // 重试环活着(旧代码:老 401 把 lastConnectAuthRejected 置真 → 停)
    await tick()
    expect(seenTokens[2]).toBe('new')
    deferreds.get('new')!.resolve({ ok: true, message: 'ok' })
    await tick()
    expect(useApp.getState().connState).toBe('ok')
  })

  it('③ 正常顺序(老先回、新后回)不受影响:两次都按序落 state', async () => {
    await twoInFlight()
    deferreds.get('old')!.resolve({ ok: false, message: '401', authRejected: true })
    await tick()
    expect(useApp.getState().connState).toBe('idle') // 老代作废:starting 广播压下去的 idle 保持,不被老 401 顶成 err
    deferreds.get('new')!.resolve({ ok: true, message: 'ok' })
    await tick()
    expect(useApp.getState().connState).toBe('ok')
  })

  it('invalidates the old connection and pending catalog results as soon as auth changes', async () => {
    const { broadcastAuth, broadcast } = arm()
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    const localSession = { id: 'local-session', title: 'Local work' } as any
    useApp.setState({ sessions: [localSession], authInfo: { loggedIn: true, username: 'old' } as any })
    // Use a separate deferred for each call to complete both list branches after the boundary.
    const pending: Array<(value: any[]) => void> = []
    vi.spyOn(backendApi, 'listSessions').mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    const refresh = useApp.getState().refreshSessions(useApp.getState().cfg)
    broadcast({ ...ready, state: 'starting' })
    broadcastAuth()
    expect(useApp.getState().authInfo).toBeNull()
    expect(useApp.getState().cfg.token).toBe('')
    expect(useApp.getState().sessions).toEqual([localSession])
    pending.forEach((resolve) => resolve([{ id: 'old-cloud-response' }] as any))
    await refresh
    deferreds.get('old')!.resolve({ ok: true, message: 'stale connected' })
    await tick()
    expect(useApp.getState().sessions).toEqual([localSession])
    expect(useApp.getState().connState).toBe('idle')
  })

  it('loads the fixture account on auth:changed even when the engine is unavailable', async () => {
    const auth = { loggedIn: true, accountId: 'fixture', cloudUrl: 'http://127.0.0.1:1', username: 'fixture', tokenSource: null }
    const { broadcast, broadcastAuth } = arm(auth)
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    deferreds.get('old')!.resolve({ ok: false, message: 'ECONNREFUSED' })
    await tick()
    expect(useApp.getState().authInfo).toBeNull()

    broadcast({ ...ready, state: 'stopped' })
    broadcastAuth()
    await tick()
    expect(useApp.getState().authInfo).toEqual(auth)
  })

  it('换连接目标(托管切外部):新目标的结果回来前 connState 不沿用旧目标的 ok;同一目标重连保持 ok(R2-g-1)', async () => {
    arm()
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    deferreds.get('old')!.resolve({ ok: true, message: 'managed ok' })
    await tick()
    expect(useApp.getState().connState, '前置:旧目标已连通').toBe('ok')
    // 同一目标再连一次(如手动重连):结果回来前仍是 ok。
    // P1-K6 S3:connect 的请求走 homeTarget()(活目标,现读 store.cfg)—— 与真调用方一样先把 cfg 落进 store 再 connect
    // (patchConfig → onReconnect、boot / 引导回调都是这个顺序)。
    useApp.setState({ cfg: { backendUrl: 'http://127.0.0.1:1', token: 'old', modelId: '' } })
    void useApp.getState().connect(useApp.getState().cfg)
    expect(useApp.getState().connState).toBe('ok')
    deferreds.get('old')!.resolve({ ok: true, message: 'managed ok' })
    await tick()
    // 切到外部地址:请求挂着 → 不许仍报 ok
    useApp.setState({ cfg: { backendUrl: 'https://ext.example', token: 'ext', modelId: '' } })
    void useApp.getState().connect(useApp.getState().cfg)
    await Promise.resolve() // 探测的令牌登记推迟一个微任务(见 testConnection 替身)
    expect(useApp.getState().connState).not.toBe('ok')
    deferreds.get('ext')!.resolve({ ok: false, message: 'ECONNREFUSED' })
    await tick()
    expect(useApp.getState().connState).toBe('err')
  })

  it('external 模式切号:被 abort 的 run 订阅不走 endRun,runningBySession 必须一并清空(否则防休眠永远不放)', async () => {
    const { broadcastAuth } = arm()
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    useApp.setState({ desktopMode: 'external', runningBySession: { 'old-session': 'old-run' } })
    broadcastAuth()
    expect(useApp.getState().runningBySession).toEqual({})
  })

  it.each([true, false])('reconnects when backend ready arrives before auth:changed = %s', async (readyFirst) => {
    const { cfg, broadcastAuth, broadcast } = arm()
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    cfg.token = 'new'
    broadcast({ ...ready, state: 'starting' })
    if (readyFirst) broadcast(ready)
    broadcastAuth()
    await tick(10)
    if (!readyFirst) {
      expect(useApp.getState().connState).toBe('idle')
      broadcast(ready)
      await tick(10)
    }
    expect(useApp.getState().cfg.token).toBe('new')
    deferreds.get('new')!.resolve({ ok: true, message: 'new connected' })
    deferreds.get('old')!.resolve({ ok: false, message: 'old 401', authRejected: true })
    await tick()
    expect(useApp.getState().connState).toBe('ok')
    expect(useApp.getState().connMessage).toBe('new connected')
  })

  // 主页靠 authAsked 区分「还在问」和「问不到」:问不到按未登录照常读写,还在问则不读不写
  it('marks the identity as asked when authStatus rejects or the account bridge is missing; an auth change resets it', async () => {
    for (const bridge of ['rejects', 'missing'] as const) {
      arm()
      const tangu = (globalThis as any).window.tangu
      if (bridge === 'missing') delete tangu.authStatus
      else tangu.authStatus = () => Promise.reject(new Error('no channel'))
      const boot = useApp.getState().boot()
      await tick(10)
      await boot
      expect(useApp.getState().authAsked).toBe(false)
      deferreds.get('old')!.resolve({ ok: true, message: 'ok' })
      await tick()
      expect(useApp.getState().authInfo).toBeNull()
      expect(useApp.getState().authAsked).toBe(true)
      deferreds.clear()
    }
    const { broadcastAuth } = arm()
    const tangu = (globalThis as any).window.tangu
    tangu.authStatus = () => new Promise(() => {})
    const boot = useApp.getState().boot()
    await tick(10)
    await boot
    useApp.setState({ authAsked: true })
    broadcastAuth()
    await tick()
    expect(useApp.getState().authInfo).toBeNull()
    expect(useApp.getState().authAsked).toBe(false)
    for (const d of deferreds.values()) d.resolve({ ok: false, message: 'done' })
    await tick()
  })
})
