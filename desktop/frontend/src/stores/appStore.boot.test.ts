/**
 * P0-a:boot 的 ready 事件缺口 + managed 自动重连(2026-09-02)。
 *   ① 引擎 ready 广播落在 boot 的 `await getConfig()` 期间 → 监听器必须已注册,connState 仍到 ok
 *      (旧代码在 await 之后才注册,广播丢失,快照 starting 永远停在「后端启动中」);
 *   ② 引导判定的 authStatus/listProviders 不阻塞 boot 的 resolve;
 *   ③ managed 且引擎 ready 但 connState≠ok → 15s 一次只 connect,上限 8 次;非 managed 不重试。
 * window.tangu 用假桥:广播像真 IPC 一样「没人订阅就丢」,这样负对照(把注册挪回 await 之后)真会红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRODUCT } from '../product'

const testConnection = vi.fn<(c: { backendUrl: string; token: string }) => Promise<{ ok: boolean; message: string; authRejected?: boolean }>>()
vi.mock('../services/agentRunService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/agentRunService')>()),
  testConnection: (c: any) => testConnection(c),
}))

const { useApp, BOOT_RETRY_MAX, BOOT_RETRY_MS } = await import('./appStore')
await import('../tangu/store/standalone') // 测试不走 activateTangu:自己装 Tangu 的 store 半身(界面热更新 3c)
const initial = useApp.getState()
const api = await import('../services/backendService')

type St = { state: 'stopped' | 'starting' | 'ready' | 'crashed'; url: string | null; pid: number | null; lastError: string | null }
const ready: St = { state: 'ready', url: 'http://127.0.0.1:1', pid: 1, lastError: null }

/** 假 window.tangu:getConfig 延迟 resolve;broadcast() 只送给当下已注册的监听器(没人订阅就丢,与真 IPC 同)。 */
function arm(opts: { mode?: 'managed' | 'external'; snapshot?: St['state']; getConfigDelayMs?: number; status?: St; listProvidersNever?: boolean; host?: boolean }, app = useApp) {
  const listeners = new Set<(st: St) => void>()
  const cfg = { mode: opts.mode ?? 'managed', backendUrl: 'http://127.0.0.1:1', token: 'tok', modelId: '', backendState: { state: opts.snapshot ?? 'starting' } }
  const tangu = {
    getConfig: () => new Promise((r) => setTimeout(() => r(cfg), opts.getConfigDelayMs ?? 0)),
    onBackendStatus: (cb: (st: St) => void) => { listeners.add(cb); return () => listeners.delete(cb) },
    backendStatus: () => Promise.resolve(opts.status ?? ready),
    authStatus: () => Promise.resolve(null),
    listProviders: () => (opts.listProvidersNever ? new Promise(() => {}) : Promise.resolve([])),
    envCheck: () => Promise.resolve({}),
  }
  // host=false 摹 web/mobile 的 shim:没有 envCheck(preload 只在 !PRODUCT.agentBackend 时删它)。
  if (opts.host === false) delete (tangu as Record<string, unknown>).envCheck
  ;(globalThis as any).window = { tangu }
  app.setState({ ...(app === useApp ? initial : app.getState()), tr: (k: string) => k, toast: () => {} }, true)
  return { broadcast: (st: St) => listeners.forEach((cb) => cb(st)), listeners, cfg }
}

/** 假桥的 getConfig 走 setTimeout(0):fake timers 下必须推一下时钟 boot 才会 resolve。 */
async function bootNow(): Promise<void> {
  const p = useApp.getState().boot()
  await vi.advanceTimersByTimeAsync(10)
  await p
}

describe('appStore.boot:ready 广播缺口 + managed 重连', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    testConnection.mockReset()
    testConnection.mockResolvedValue({ ok: true, message: 'ok' })
    // connect 后面的 listSessions/listModels… 全走 fetch:离线即拒,各自有 catch
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    // 引导判定分支读 localStorage:node 里没有它会 ReferenceError 被外层 try 吞掉 → ② 假绿(负对照不翻红),所以必须打桩
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete (globalThis as any).window
  })

  it.each(['', 'Work'])('首次加载有历史会话，只有新草稿为空时才选首条 [%s]', async text => {
    vi.resetModules()
    const { useApp: cold } = await import('./appStore')
    await import('../tangu/store/standalone')
    const { setTanguDrafts } = await import('../amadeus/plugins/tanguSeam')
    const { broadcast } = arm({ snapshot: 'starting' }, cold)
    const switchSession = vi.fn()
    cold.setState({ setActiveId: switchSession, refreshSessions: async () => [{ id: 'other' } as (typeof initial.sessions)[number]] })
    setTanguDrafts({
      read: () => ({ new: { text, pastes: [] } }),
      fill() {}, replace() {}, subscribe: () => () => {},
    })
    try {
      const boot = cold.getState().boot()
      await vi.advanceTimersByTimeAsync(10)
      await boot
      broadcast(ready)
      await vi.advanceTimersByTimeAsync(10)
      expect(cold.getState().connState).toBe('ok')
      if (text) expect(switchSession).not.toHaveBeenCalled()
      else expect(switchSession).toHaveBeenCalledWith('other')
    } finally { setTanguDrafts(null) }
  })

  it.each(['starting', 'crashed', 'stopped'] as const)('%s 作废上一轮探测，即使地址没变也要等下一轮', async state => {
    const { broadcast } = arm({ snapshot: 'ready' })
    let finish!: (value: { ok: boolean; message: string }) => void
    testConnection.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await bootNow()
    broadcast({ ...ready, state })
    finish({ ok: true, message: 'old' })
    await vi.advanceTimersByTimeAsync(5)
    expect(useApp.getState().connState).not.toBe('ok')
    expect(useApp.getState().canDraftWhileStarting).toBe(state === 'starting')
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(5)
    expect(useApp.getState().connState).toBe('ok')
    expect(testConnection).toHaveBeenCalledTimes(2)
  })

  it('重启时不复用同一地址的旧探测，迟到的失败不会取消新探测', async () => {
    const { broadcast } = arm({ snapshot: 'ready' })
    let fail!: () => void
    testConnection.mockImplementationOnce(() => new Promise(resolve => { fail = () => resolve({ ok: false, message: 'old' }) }))
    await bootNow()
    broadcast({ ...ready, state: 'starting' })
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(5)
    fail()
    await vi.advanceTimersByTimeAsync(5)
    expect(useApp.getState().connState).toBe('ok')
    expect(testConnection).toHaveBeenCalledTimes(2)
  })

  it.each(['resolve', 'reject'])('只采纳最后一次就绪读到的配置，忽略晚到的 %s', async result => {
    const { broadcast, cfg } = arm({})
    await bootNow()
    let settle!: () => void
    vi.spyOn(window.tangu!, 'getConfig').mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = () => result === 'resolve'
        ? resolve({ ...cfg, modelId: 'old', backendUrl: 'http://localhost:2' } as Awaited<ReturnType<NonNullable<typeof window.tangu>['getConfig']>>)
        : reject(new Error('offline'))
    }))
    broadcast(ready)
    if (result === 'reject') broadcast({ ...ready, state: 'starting' })
    else broadcast(ready)
    await vi.advanceTimersByTimeAsync(5)
    settle()
    await vi.advanceTimersByTimeAsync(5)
    expect(useApp.getState().cfg.modelId).toBe('')
    expect(useApp.getState().canDraftWhileStarting).toBe(result === 'reject')
    expect(testConnection).toHaveBeenCalledTimes(result === 'reject' ? 0 : 1)
  })

  it('初始快照晚于就绪配置时，保留新配置，只探测一次，首启判断仍执行', async () => {
    const { broadcast, cfg } = arm({ snapshot: 'ready' })
    const providers = vi.spyOn(window.tangu!, 'listProviders')
    const read = vi.spyOn(window.tangu!, 'getConfig').mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve({ ...cfg, modelId: 'old', cloudUrl: '', sandbox: 'auto', backendState: ready }), 50)
    }))
    const boot = useApp.getState().boot()
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(100)
    await boot
    expect(read).toHaveBeenCalledTimes(2)
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(useApp.getState().cfg.modelId).toBe('')
    if (PRODUCT.onboarding !== false) expect(providers).toHaveBeenCalledTimes(1)
  })

  it('慢列表不删除请求期间新建的本机会话，也不改选历史会话', async () => {
    type Row = (typeof initial.sessions)[number]
    const { broadcast } = arm({})
    let reply!: (rows: Row[]) => void
    vi.spyOn(api, 'listSessions').mockImplementation((_target, archived) => archived ? Promise.resolve([]) : new Promise(resolve => { reply = resolve }))
    await bootNow()
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(5)
    useApp.setState({ sessions: [{ id: 'fresh' } as Row], activeId: 'fresh' })
    reply([{ id: 'history' } as Row])
    await vi.advanceTimersByTimeAsync(5)
    expect(useApp.getState().sessions.map(s => s.id)).toEqual(['fresh', 'history'])
    expect(useApp.getState().activeId).toBe('fresh')
  })

  it('启动时可以写草稿，收到 ready 后仍等连接探测，重启失败后停止等待', async () => {
    const { broadcast } = arm({ snapshot: 'starting' })
    await bootNow()
    expect(useApp.getState().canDraftWhileStarting).toBe(true)
    let finish!: (value: { ok: boolean; message: string }) => void
    testConnection.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(10)
    expect(useApp.getState()).toMatchObject({ connState: 'idle', canDraftWhileStarting: true })
    finish({ ok: true, message: 'ok' })
    await vi.advanceTimersByTimeAsync(10)
    expect(useApp.getState()).toMatchObject({ connState: 'ok', canDraftWhileStarting: false })
    broadcast({ ...ready, state: 'starting' })
    expect(useApp.getState().canDraftWhileStarting).toBe(true)
    broadcast({ ...ready, state: 'crashed' })
    expect(useApp.getState()).toMatchObject({ connState: 'err', canDraftWhileStarting: false })
    expect(testConnection).toHaveBeenCalledTimes(1)
  })

  it('启动失败的广播优先于晚到的启动中快照', async () => {
    const { broadcast } = arm({ snapshot: 'starting', getConfigDelayMs: 50 })
    const boot = useApp.getState().boot()
    broadcast({ ...ready, state: 'crashed' })
    await vi.advanceTimersByTimeAsync(100)
    await boot
    expect(useApp.getState()).toMatchObject({ connState: 'err', canDraftWhileStarting: false })
    expect(testConnection).not.toHaveBeenCalled()
  })

  it('先回放启动中，快照已就绪，直接探测一次', async () => {
    const { broadcast } = arm({ snapshot: 'ready' })
    const boot = useApp.getState().boot()
    broadcast({ ...ready, state: 'starting' })
    await vi.advanceTimersByTimeAsync(10)
    await boot
    expect(useApp.getState()).toMatchObject({ connState: 'ok', canDraftWhileStarting: false })
    expect(testConnection).toHaveBeenCalledTimes(1)
  })

  it('启动期间重读配置失败时结束等待，保留连接失败提示', async () => {
    const { broadcast } = arm({ snapshot: 'starting' })
    await bootNow()
    vi.spyOn(window.tangu!, 'getConfig').mockRejectedValueOnce(new Error('unavailable'))
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(10)
    expect(useApp.getState()).toMatchObject({ connState: 'err', canDraftWhileStarting: false, connMessage: 'agentrun.connectFailed' })
    expect(testConnection).not.toHaveBeenCalled()
  })

  it('开关关闭时快照和广播都不解锁草稿，连接照常进行', async () => {
    const { broadcast } = arm({ snapshot: 'starting' })
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'forsion_composer_while_starting' ? '0' : null })
    await bootNow()
    expect(useApp.getState().canDraftWhileStarting).toBe(false)
    broadcast({ ...ready, state: 'starting' })
    expect(useApp.getState().canDraftWhileStarting).toBe(false)
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(10)
    expect(useApp.getState().connState).toBe('ok')
    expect(testConnection).toHaveBeenCalledTimes(1)
  })

  it('开关读不到时保持锁定，不写回默认值', async () => {
    arm({ snapshot: 'starting' })
    const setItem = vi.fn()
    const key = 'forsion_composer_while_starting'
    vi.stubGlobal('localStorage', {
      getItem: (name: string) => { if (name === key) throw new Error('unavailable'); return null },
      setItem,
    })
    await bootNow()
    expect(useApp.getState().canDraftWhileStarting).toBe(false)
    expect(setItem).not.toHaveBeenCalledWith(key, expect.anything())
  })

  it('凭据被拒后，重启信号不能单独解锁输入框', async () => {
    testConnection.mockResolvedValueOnce({ ok: false, message: 'denied', authRejected: true })
    const { broadcast } = arm({ snapshot: 'starting' })
    await bootNow()
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(10)
    expect(useApp.getState()).toMatchObject({ connState: 'err', canDraftWhileStarting: false })
    broadcast({ ...ready, state: 'starting' })
    expect(useApp.getState().canDraftWhileStarting).toBe(false)
  })

  it('① ready 广播落在 getConfig 的 await 期间 → 仍到 ok(监听器在 await 之前就注册)', async () => {
    const { broadcast, listeners } = arm({ snapshot: 'starting', getConfigDelayMs: 50 })
    const p = useApp.getState().boot()
    expect(listeners.size).toBe(1) // 同步注册:还没等到 getConfig 就已经在听
    await vi.advanceTimersByTimeAsync(10)
    broadcast(ready) // 落在 await 缝里
    await vi.advanceTimersByTimeAsync(100)
    await p
    await vi.waitFor(() => expect(useApp.getState().connState).toBe('ok'))
    expect(testConnection).toHaveBeenCalledTimes(1)
  })

  it('①b 广播在没人订阅时发出 → 确实丢(假桥忠实于 IPC,负对照有效性的前提)', () => {
    const { broadcast, listeners } = arm({})
    expect(listeners.size).toBe(0)
    broadcast(ready)
    expect(useApp.getState().connState).toBe('idle')
  })

  it('①c 快照 ready + 回放 ready 同时到 → 同一 (url,token) 只 connect 一次', async () => {
    const { broadcast } = arm({ snapshot: 'ready' })
    const p = useApp.getState().boot()
    broadcast(ready) // 模拟 preload 的注册即回放
    await vi.advanceTimersByTimeAsync(20)
    await p
    await vi.waitFor(() => expect(useApp.getState().connState).toBe('ok'))
    expect(testConnection).toHaveBeenCalledTimes(1)
  })

  it('①d 引擎已经崩溃时重载窗口:回放的 crashed 不会被 boot 改回「启动中」', async () => {
    const { broadcast } = arm({ snapshot: 'crashed', status: { ...ready, state: 'crashed' }, getConfigDelayMs: 50 })
    const p = useApp.getState().boot()
    broadcast({ ...ready, state: 'crashed', lastError: 'boom' }) // 注册即回放,先于 getConfig 返回
    await vi.advanceTimersByTimeAsync(100)
    await p
    expect(useApp.getState().connState).toBe('err')
  })

  it('② listProviders 永不 resolve,boot 照样 resolve(引导判定不阻塞)', async () => {
    arm({ snapshot: 'ready', listProvidersNever: true })
    let done = false
    void useApp.getState().boot().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(50)
    expect(done).toBe(true)
  })

  it('③ managed:引擎 ready 但首连失败 → 15s 后重连,连上即停', async () => {
    testConnection.mockResolvedValueOnce({ ok: false, message: 'ECONNREFUSED' }).mockResolvedValueOnce({ ok: false, message: 'ECONNREFUSED' })
    arm({ snapshot: 'ready' })
    await bootNow()
    expect(useApp.getState().connState).toBe('err')
    expect(testConnection).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS + 10)
    expect(testConnection).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS + 10)
    expect(testConnection).toHaveBeenCalledTimes(3)
    expect(useApp.getState().connState).toBe('ok')
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS * 3)
    expect(testConnection).toHaveBeenCalledTimes(3) // 连上就不再打
  })

  it('③b 一直失败 → 最多重试 8 次后停;starting 期不打', async () => {
    testConnection.mockResolvedValue({ ok: false, message: 'ECONNREFUSED' })
    arm({ snapshot: 'ready' })
    await bootNow()
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS * (BOOT_RETRY_MAX + 5))
    expect(testConnection).toHaveBeenCalledTimes(1 + BOOT_RETRY_MAX)
    // 引擎自报 starting:重试轮到了也不 connect(打过去必拒,会把「启动中」顶成「错误」)
    testConnection.mockClear()
    const { broadcast } = arm({ snapshot: 'starting', status: { ...ready, state: 'starting' } })
    await bootNow()
    broadcast({ ...ready, state: 'starting' })
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS * 3)
    expect(testConnection).not.toHaveBeenCalled()
    expect(useApp.getState().connState).toBe('idle')
  })

  it('③d 探针 401(authRejected)→ 重试环停:15s×3 内 testConnection 只叫 1 次;ready 广播后重新给机会', async () => {
    testConnection.mockResolvedValue({ ok: false, message: '401', authRejected: true })
    const { broadcast } = arm({ snapshot: 'ready' })
    await bootNow()
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS * 3 + 30)
    expect(testConnection).toHaveBeenCalledTimes(1)
    expect(useApp.getState().connState).toBe('err')
    // 引擎带新 token 重启:starting → ready 广播 → 再连一次(不是永久禁连)
    testConnection.mockResolvedValue({ ok: true, message: 'ok' })
    broadcast({ ...ready, state: 'starting' })
    broadcast(ready)
    await vi.advanceTimersByTimeAsync(20)
    await vi.waitFor(() => expect(useApp.getState().connState).toBe('ok'))
    expect(testConnection).toHaveBeenCalledTimes(2)
  })

  it('③c 非 managed 不重试', async () => {
    testConnection.mockResolvedValue({ ok: false, message: 'ECONNREFUSED' })
    arm({ mode: 'external', snapshot: 'ready' })
    await bootNow()
    await vi.advanceTimersByTimeAsync(BOOT_RETRY_MS * 3)
    expect(testConnection).toHaveBeenCalledTimes(1)
  })
})

describe('appStore.boot:非 host(web/移动端)的首启引导', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    testConnection.mockReset()
    testConnection.mockResolvedValue({ ok: true, message: 'ok' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete (globalThis as any).window
  })

  it('无 envCheck 且没跳过过 → 弹引导(不查 authStatus/provider:登录在挂载前已完成)', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    arm({ mode: 'external', host: false })
    await bootNow()
    expect(useApp.getState().onboarding).toBe(true)
  })

  it('负对照:同样无 envCheck,但已记过 dismiss → 不弹', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '1', setItem: () => {} })
    arm({ mode: 'external', host: false })
    await bootNow()
    expect(useApp.getState().onboarding).toBe(false)
  })

  it('部署产品禁用引导:首次访问和未读版本都直接进入插件', async () => {
    const previous = PRODUCT.onboarding
    PRODUCT.onboarding = false
    try {
      vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
      arm({ mode: 'external', host: false })
      ;(globalThis as any).window.tangu.appVersion = async () => 'new-unit-version'
      await bootNow()
      expect(useApp.getState().onboarding).toBe(false)
    } finally { PRODUCT.onboarding = previous }
  })
})
