// @vitest-environment happy-dom
/**
 * 换上适配副本时旧包一次都不起(C5 复核 → F2 返修第二轮,Codex 12-12 复现的几种都关住):
 * 真 pluginStore + 真 control + 真 rebase.ts swapAddonRebase,主进程那头(换文件夹 / 换回 / 已并入的判定)换成可控的假桥。
 * 旧包起没起过看 `globalThis.__ups.anki`(旧代码起来记在 anki 名下,换上的副本记在 anki-new 名下)。钉:
 *  ① 别的窗口:先收到「这个拓展在换上」,之后不管记录怎么变(并入结论失效 / 熔断解开),手上那份旧代的照样停着,等重载换成新的;
 *  ② 发起的窗口:重载还没完时插件表只刷元数据(换了包装对象、setup 还是旧的那一个)→ 照样停着;
 *  ③ 重载还没完时用户点「重新启用」→ 旧的不起,重载完起来的是换上的副本;
 *  ④ 重载失败、换回去:已并入停着的旧包一次不起(换回不让并入结论失效,重载回来的旧代码按换上前的结论判);
 *  ⑤ 换上后没过、换回去:同上(换上之后才改的并入结论按换上前那份写回);
 *  ⑥ 换完以后不留着旧代的记账。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  /** 列插件那一下先挂着(重载还没完);放行时调 release。 */
  listGate: null as null | { wait: Promise<void>; release: () => void; hit: boolean },
  /** 列插件那一下抛错一次(重载失败)。 */
  listFailOnce: false,
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => {
      if (env.listFailOnce) { env.listFailOnce = false; throw new Error('list failed') }
      if (env.listGate) { const g = env.listGate; g.hit = true; await g.wait; env.listGate = null }
      return env.sources
    },
    listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async () => null, peekPluginData: async () => null, writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async () => ({ id: 'm' })),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))
vi.mock('../../../amadeusPlugins', () => ({ announceExtensionsChanged: vi.fn() }))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { recordAddonFault, resetAddonFaultsForTest } = await import('./attribution')
const { resetAddonDataForTest } = await import('./data')
const { ADDON_ABSORBED_PREFIX } = await import('./absorbs')
const { useAddonRebase } = await import('./rebaseState')
const { swapAddonRebase, restoreAddonRebase, resetAddonRebaseForTest } = await import('./rebase')
const control = await import('./control')

type G = { __ups: Record<string, number> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const up = (id: string): string => `globalThis.__ups[${JSON.stringify(id)}] = (globalThis.__ups[${JSON.stringify(id)}] || 0) + 1`
const BASE = (): ExternalPluginSource => src('flashcards', `${up('flashcards')}
  ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`, { version: '2.0.0', name: '闪卡', dir: 'flashcards' })
const OLD = (): ExternalPluginSource => src('anki', `${up('anki')}
  ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
/** 换上的适配副本:同一个拓展、同一版,代码不同(起来时记在 anki-new 名下)。 */
const ADAPTED = (): ExternalPluginSource => src('anki', `${up('anki-new')}
  ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
/** 换上后 setup 抛错的副本(再体检没过 → 换回)。 */
const BROKEN = (): ExternalPluginSource => src('anki', `${up('anki-broken')}
  throw new Error('adapted copy broke')`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await tick() }
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, timeout = 3000): Promise<void> => { const end = Date.now() + timeout; while (!fn() && Date.now() < end) await wait(10) }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!
const status = (id: string) => control.addonStatus(plugin(id))
const active = (id: string) => st().activeIds.includes(id)
const gate = (): NonNullable<typeof env.listGate> => { let release = (): void => {}; const wait = new Promise<void>((r) => { release = r }); return { wait, release, hit: false } }

const SAME = `ft1:${'a'.repeat(64)}`
const OTHER = `ft1:${'b'.repeat(64)}`
/** 已并入的判定:anki 那个文件夹此刻是不是换上前那份(主进程按文件夹现算摘要)。 */
let verdictOf: () => Record<string, unknown> = () => ({ kind: 'none' })
let kept: Record<string, string | null> | null = null
let newCode: () => ExternalPluginSource = ADAPTED
const JOB = { id: 'j1', addon: { id: 'anki', packageId: 'anki', name: 'Anki 同步', version: '0.1.0' }, source: { kind: 'plain', dir: 'anki' }, copyDir: 'copy', bases: [], reason: 'mismatch', createdAt: 0, updatedAt: 0, phase: 'ready', inbox: [],
  verify: { at: 0, pass: true, problems: [], samples: { source: 'copy', result: 'none' }, changes: { baseline: 'known', lost: [], demoted: [], added: [], retargeted: [], declarations: [], samplesChanged: 0 }, check: null } }

function installBridge(): void {
  ;(window as unknown as { tangu: Record<string, unknown> }).tangu = {
    addonsAbsorbs: async (req: { base: string; addon: string }) => {
      const version = (dir: string) => env.sources.find((s) => s.dir === dir)?.version ?? ''
      return { baseVersion: version(req.base), addonVersion: version(req.addon), addonPackage: req.addon, verdict: verdictOf() }
    },
    addonsRebase: {
      list: async () => [JOB], onChanged: () => () => {}, swapped: async () => [],
      // 主进程:留底、整目录换成副本(记录原文随底留着)
      swap: vi.fn(async (_id: string, records: Record<string, string | null> | null) => { kept = records; env.sources = env.sources.map((x) => (x.id === 'anki' ? newCode() : x)); return { ok: true } }),
      // 换回留的底,交回换上前的记录原文
      restore: vi.fn(async () => { env.sources = env.sources.map((x) => (x.id === 'anki' ? OLD() : x)); return { ok: true, records: kept } }),
      report: vi.fn(async () => ({ ok: true })),
    },
  }
}

/** 闪卡 2.0.0 + anki 照常跑过一次,再按 `hold` 停住重启(内存清空,只留本机记录)。 */
async function startHeld(hold: 'merged' | 'faulted'): Promise<void> {
  env.sources = [BASE(), OLD()]
  await st().loadExternal(); await settle()
  expect(active('anki')).toBe(true)
  if (hold === 'faulted') localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['boom'] }))
  // 主进程按文件夹现算摘要:装着的是换上前那份 = 相同(已并入),换成副本 = 不同
  else verdictOf = () => (env.sources.find((x) => x.id === 'anki')?.code === OLD().code ? { kind: 'same', declared: SAME, local: SAME } : { kind: 'different', declared: SAME, local: OTHER })
  await relaunch()
  if (hold === 'merged') { await until(() => status('anki').state === 'merged'); await relaunch() } // 判出「已并入」那次会先起一下;再启动一开始就停着
  expect(status('anki').holdReason).toBe(hold)
  expect(active('anki')).toBe(false)
  expect(g.__ups.anki).toBeUndefined() // 这次运行里旧包一次没起
}
async function relaunch(): Promise<void> {
  await settle(2)
  const keep = Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.'))
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  for (const [k, v] of keep) localStorage.setItem(k, v)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  resetAddonDataForTest()
  resetAddonFaultsForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0 })
  g.__ups = {}
  await st().loadExternal(); await settle()
}
/** 别的窗口写了一条记录(这个窗口收到 storage 事件)。 */
function fromOtherWindow(key: string, value: string | null): void {
  const oldValue = localStorage.getItem(key)
  if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
  window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: value, storageArea: localStorage }))
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.listGate = null; env.listFailOnce = false
  g.__ups = {}
  verdictOf = () => ({ kind: 'none' }); kept = null; newCode = ADAPTED
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  installBridge()
  useAddonRebase.setState({ jobs: [JOB as never], swapped: {} })
  resetAddonRebaseForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0 })
})
afterEach(() => {
  env.listGate?.release()
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  control.resetAddonControlForTest()
  delete (window as unknown as { tangu?: unknown }).tangu
})

describe('换上适配副本:旧包一次都不起(F2 返修第二轮)', () => {
  it('① 别的窗口:先收到「在换上」,之后并入结论失效 → 手上那份旧代照样停着;重载换成新的才起来', async () => {
    await startHeld('merged')
    const before = plugin('anki')
    // 发起的那个窗口:「这个拓展在换上」→ 换文件夹 → 重载、广播 → 改记录(并入结论失效)。这个窗口先收到记录变化,广播还没到
    fromOtherWindow(`${control.ADDON_SWAP_PREFIX}anki`, JSON.stringify({ v: 1, at: Date.now() }))
    const rec = JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!) as Record<string, unknown>
    const { declared: _d, local: _l, ...rest } = rec
    fromOtherWindow(`${ADDON_ABSORBED_PREFIX}anki`, JSON.stringify({ ...rest, verdict: 'unknown', sameBefore: true, at: Number(rec.at) + 1 }))
    await settle(10)
    expect(plugin('anki')).toBe(before)
    expect(g.__ups.anki).toBeUndefined() // 负对照:不认「盘上换了代」→ 记录一变,内存里的旧包先起一次
    expect(active('anki')).toBe(false)
    // 广播到了:这个窗口重载,起来的是换上的副本
    env.sources = [BASE(), ADAPTED()]
    await st().reloadOne('anki', { force: true }); await settle(10)
    await until(() => active('anki'))
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  })

  it('② 发起的窗口:重载还没完时插件表只刷了元数据(包装对象换了、setup 还是旧的)→ 照样停着', async () => {
    await startHeld('faulted')
    env.listGate = gate()
    const done = swapAddonRebase('j1')
    await until(() => !!env.listGate?.hit)
    // 只刷元数据:同一个 setup 套一层新对象(pluginStore 的「代码没变只刷元数据」那条路)
    usePluginStore.setState((s) => ({ plugins: s.plugins.map((p) => (p.id === 'anki' ? { ...p, description: 'refreshed' } : p)) }))
    fromOtherWindow(`${control.ADDON_HOLD_PREFIX}anki`, localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)) // 任意一次对齐
    await settle(10)
    expect(g.__ups.anki).toBeUndefined() // 负对照:按对象钉 → 换了包装就认不出,旧 setup 先跑一次
    expect(active('anki')).toBe(false)
    env.listGate!.release()
    expect(await done).toEqual({ ok: true })
    expect(active('anki')).toBe(true)
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  }, 15_000)

  it('③ 重载还没完时用户点「重新启用」→ 旧包不起;重载完起来的是换上的副本', async () => {
    await startHeld('faulted')
    env.listGate = gate()
    const done = swapAddonRebase('j1')
    await until(() => !!env.listGate?.hit)
    control.reenableAddon('anki')
    await settle(10)
    expect(g.__ups.anki).toBeUndefined() // 负对照:用户操作撤掉钉子 → 旧包先起
    expect(active('anki')).toBe(false)
    env.listGate!.release()
    expect(await done).toEqual({ ok: true })
    expect(active('anki')).toBe(true)
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  }, 15_000)

  it('④ 重载失败、换回去:已并入停着的旧包一次不起,换回后照旧「已并入」', async () => {
    await startHeld('merged')
    env.listFailOnce = true
    const r = await swapAddonRebase('j1')
    expect(r).toMatchObject({ ok: false, code: 'post-check' })
    await settle(20)
    expect(g.__ups.anki).toBeUndefined() // 负对照:换回时让并入结论失效 → 旧包起一次
    expect(active('anki')).toBe(false)
    await until(() => status('anki').state === 'merged')
    expect(status('anki').state).toBe('merged')
    expect(g.__ups.anki).toBeUndefined()
  })

  it('⑤ 换上后没过、换回去:已并入停着的旧包一次不起,换回后照旧「已并入」', async () => {
    await startHeld('merged')
    newCode = BROKEN
    const r = await swapAddonRebase('j1')
    expect(r).toMatchObject({ ok: false, code: 'post-check' })
    await settle(20)
    expect(g.__ups.anki).toBeUndefined() // 负对照:换回时让并入结论失效 / 写回的不含并入结论 → 旧包起一次
    expect(active('anki')).toBe(false)
    expect(status('anki').state).toBe('merged')
  }, 15_000)

  it.each(['same', 'different', 'unknown', 'upgraded'])('checks the manually restored bytes before starting a previously merged add-on (%s)', async (verdict) => {
    await startHeld('merged')
    expect(await swapAddonRebase('j1')).toEqual({ ok: true })
    await until(() => active('anki'))
    expect(g.__ups['anki-new']).toBe(1)
    await settle(10)
    if (verdict === 'upgraded') {
      env.sources[0] = { ...BASE(), version: '2.1.0' }
      await st().reloadOne('flashcards')
      await settle(10)
    }
    if (verdict === 'different') verdictOf = () => ({ kind: 'different', declared: SAME, local: OTHER })
    if (verdict === 'unknown') verdictOf = () => ({ kind: 'unknown' })
    expect(await restoreAddonRebase('j1')).toBe(true)
    await settle(20)
    if (verdict === 'same' || verdict === 'upgraded') {
      expect(status('anki').state).toBe('merged')
      expect(g.__ups.anki).toBeUndefined()
      expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    }
    await until(() => active('anki'))
    expect(g.__ups.anki).toBe(1)
    expect(g.__ups['anki-new']).toBe(1)
  }, 15_000)

  it('sends a temporary hold on restore if the digest record cannot be saved', async () => {
    await startHeld('merged')
    expect(await swapAddonRebase('j1')).toEqual({ ok: true })
    await until(() => active('anki'))
    const key = ADDON_ABSORBED_PREFIX + 'anki'
    const write = localStorage.setItem.bind(localStorage)
    const io = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === key && JSON.parse(v).verdict === 'same') throw new Error('disk full')
      write(k, v)
    })
    try {
      expect(await restoreAddonRebase('j1')).toBe(true)
      await settle(10)
      expect(g.__ups.anki).toBeUndefined()
      const { announceExtensionsChanged } = await import('../../../amadeusPlugins')
      const payload = vi.mocked(announceExtensionsChanged).mock.calls.at(-1)
      expect(payload).toMatchObject(['amadeus-plugin', ['anki'], [{ verdict: 'same', restored: true }]])
      const { receiveRestoreHolds, resetAddonAbsorbsForTest } = await import('./absorbs')
      resetAddonAbsorbsForTest()
      const stored = localStorage.getItem(key)
      expect(status('anki').state).not.toBe('merged')
      receiveRestoreHolds(plugin('anki'), payload?.[2])
      expect(status('anki').state).toBe('merged')
      expect(localStorage.getItem(key)).toBe(stored)
      fromOtherWindow(key, JSON.stringify({ v: 1, base: 'flashcards', baseVersion: '2.0.0', addonVersion: '0.1.0', verdict: 'different', declared: SAME, local: OTHER, at: Date.now() + 5000 }))
      receiveRestoreHolds(plugin('anki'), payload?.[2])
      expect(status('anki').state).not.toBe('merged')
    } finally { io.mockRestore() }
  }, 15_000)

  it('keeps another window’s re-enable during Undo reinstall while restoring untouched records', async () => {
    await startHeld('faulted')
    const holdKey = control.ADDON_HOLD_PREFIX + 'anki'
    const waiverKey = 'forsion.pluginAddons.samplesOk.v1.anki'
    const previousHold = localStorage.getItem(holdKey)
    expect(previousHold).not.toBeNull()
    const initial = useAddonRebase.getState().jobs[0]!
    const storeJob = { ...initial, origin: 'store-reinstall' as const }
    useAddonRebase.setState({ jobs: [storeJob] })
    const response = gate()
    vi.mocked(window.tangu!.addonsRebase!.restore).mockImplementationOnce(async () => {
      env.sources = [BASE(), ADAPTED()]
      response.hit = true
      await response.wait
      return { ok: true, records: { [holdKey]: previousHold, [waiverKey]: 'older waiver' } }
    })
    const restoring = restoreAddonRebase(storeJob.id)
    try {
      await until(() => response.hit)
      expect(response.hit).toBe(true)
      fromOtherWindow(holdKey, null)
    } finally { response.release() }
    expect(await restoring).toBe(true)
    expect(localStorage.getItem(holdKey)).toBeNull()
    expect(localStorage.getItem(waiverKey)).toBe('older waiver')
    await until(() => active('anki'))
    expect(active('anki')).toBe(true)
    expect(g.__ups['anki-new']).toBe(1)
  })

  it('keeps an explicit enable that leaves the pause absent while Undo reinstall is in flight', async () => {
    env.sources = [BASE(), OLD()]
    await st().loadExternal()
    const key = control.ADDON_HOLD_PREFIX + 'anki'
    expect(localStorage.getItem(key)).toBeNull()
    const job = { ...useAddonRebase.getState().jobs[0]!, origin: 'store-reinstall' as const }
    useAddonRebase.setState({ jobs: [job] })
    const response = gate()
    vi.mocked(window.tangu!.addonsRebase!.restore).mockImplementationOnce(async () => {
      env.sources = [BASE(), ADAPTED()]
      response.hit = true
      await response.wait
      return { ok: true, records: { [key]: JSON.stringify({ reason: 'faulted', version: '0.1.0' }) } }
    })
    const restoring = restoreAddonRebase(job.id)
    try {
      await until(() => response.hit)
      expect(response.hit).toBe(true)
      control.addonUserEnabled(plugin('anki'))
      expect(control.addonEnableIntent('anki')).toEqual(expect.any(String))
      expect(localStorage.getItem(key)).toBeNull()
    } finally { response.release() }
    expect(await restoring).toBe(true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(active('anki')).toBe(true)
    expect(g.__ups['anki-new']).toBe(1)
  })

  it('serializes a re-enable queued during the Undo compare and write', async () => {
    await startHeld('faulted')
    const key = control.ADDON_HOLD_PREFIX + 'anki'
    const paused = localStorage.getItem(key)
    expect(paused).not.toBeNull()
    const initial = useAddonRebase.getState().jobs[0]!
    const storeJob = { ...initial, origin: 'store-reinstall' as const }
    useAddonRebase.setState({ jobs: [storeJob] })
    vi.mocked(window.tangu!.addonsRebase!.restore).mockImplementationOnce(async () => {
      env.sources = [BASE(), ADAPTED()]
      return { ok: true, records: { [key]: paused } }
    })
    let lockOrdinal = 0, held = 0
    let tail = Promise.resolve()
    const request = vi.fn((_name: string, task: () => unknown) => {
      const ordinal = ++lockOrdinal
      const run = tail.then(() => {
        held = ordinal
        try { return task() } finally { held = 0 }
      })
      tail = run.then(() => {})
      return run
    })
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
    const read = localStorage.getItem.bind(localStorage)
    let interleaved = false
    const io = vi.spyOn(localStorage, 'getItem').mockImplementation((k) => {
      const value = read(k)
      if (held === 2 && k === key && !interleaved) {
        interleaved = true
        control.reenableAddon('anki')
        expect(read(key)).toBe(paused)
      }
      return value
    })
    try {
      expect(await restoreAddonRebase(storeJob.id)).toBe(true)
      await tail
      expect(interleaved).toBe(true)
      expect(request.mock.calls.map(([name]) => name)).toEqual(Array(3).fill('addon-record:anki'))
      expect(read(key)).toBeNull()
      await until(() => active('anki'))
      expect(active('anki')).toBe(true)
    } finally {
      io.mockRestore()
      if (locks) Object.defineProperty(navigator, 'locks', locks)
      else Reflect.deleteProperty(navigator, 'locks')
    }
  })

  it('rechecks the feature switch before a queued re-enable writes', async () => {
    await startHeld('faulted')
    const key = control.ADDON_HOLD_PREFIX + 'anki'
    const paused = localStorage.getItem(key)
    const lock = gate()
    const request = vi.fn((_name: string, task: () => void) => lock.wait.then(task))
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
    try {
      control.reenableAddon('anki')
      expect(request).toHaveBeenCalledOnce()
      setAddonsEnabledForTest(false)
      lock.release()
      await request.mock.results[0]?.value
      expect(localStorage.getItem(key)).toBe(paused)
      expect(control.addonEnableIntent('anki')).toBeNull()
    } finally {
      lock.release()
      if (locks) Object.defineProperty(navigator, 'locks', locks)
      else Reflect.deleteProperty(navigator, 'locks')
    }
  })

  it('⑦ 换上的副本带了工具 / 技能(第 5 期第 6 步):广播带 addonEngine,主窗口让引擎重扫再点名;不带的照旧不带', async () => {
    const { announceExtensionsChanged } = await import('../../../amadeusPlugins')
    env.sources = [BASE(), OLD()]
    await st().loadExternal(); await settle()
    newCode = () => ({ ...ADAPTED(), addonEngineHalf: true })
    expect(await swapAddonRebase('j1')).toEqual({ ok: true })
    expect(vi.mocked(announceExtensionsChanged).mock.calls.at(-1)).toEqual(['amadeus-plugin', ['anki'], undefined, { addonEngine: true }])
    vi.mocked(announceExtensionsChanged).mockClear()
    newCode = ADAPTED
    env.sources = [BASE(), OLD()]
    await relaunch()
    expect(await swapAddonRebase('j1')).toEqual({ ok: true })
    expect(vi.mocked(announceExtensionsChanged).mock.calls.at(-1)).toEqual(['amadeus-plugin', ['anki']])
  }, 15_000)

  it('⑥ 换完以后不留着旧代的记账', async () => {
    await startHeld('faulted')
    expect(await swapAddonRebase('j1')).toEqual({ ok: true })
    expect(control.addonSwapStaleForTest()).toEqual([])
  }, 15_000)
})

describe('换上适配副本:别的窗口(G-ui ⑪)', () => {
  /** 别的窗口先后写了几条记录,这个窗口的 storage 事件晚到:几条都已经落进存储,再按写的先后一条条收到。 */
  function lateEvents(writes: Array<[string, string | null]>): void {
    const olds = writes.map(([k, v]) => { const old = localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); return old })
    writes.forEach(([key, value], i) => window.dispatchEvent(new StorageEvent('storage', { key, oldValue: olds[i], newValue: value, storageArea: localStorage })))
  }
  const swapKey = `${control.ADDON_SWAP_PREFIX}anki`

  it('⑪a 收到「在换上」时共享的并入结论已经被清了:照样按本窗这一代停着,不先跑一次旧包;重载换成新的才起来', async () => {
    await startHeld('merged')
    const before = plugin('anki')
    const rec = JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!) as Record<string, unknown>
    const { declared: _d, local: _l, ...rest } = rec
    // 发起的窗口:写「在换上」→ 换文件夹 → 重载、广播 → 让并入结论失效。这个窗口收到「在换上」那一刻,结论已经是失效后的那份
    lateEvents([
      [swapKey, JSON.stringify({ v: 1, at: Date.now() })],
      [`${ADDON_ABSORBED_PREFIX}anki`, JSON.stringify({ ...rest, verdict: 'unknown', sameBefore: true, at: Number(rec.at) + 1 })],
    ])
    await settle(10)
    expect(plugin('anki')).toBe(before)
    expect(g.__ups.anki).toBeUndefined() // 负对照:按收到那一刻重读共享结论判 → 没记下停着,并入结论一变旧包先起一次
    expect(active('anki')).toBe(false)
    env.sources = [BASE(), ADAPTED()]
    await st().reloadOne('anki'); await settle(10)
    await until(() => active('anki'))
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  })

  it('⑪b 换上后没过、换回去,这个窗口两条重载广播都晚到(都复用旧 setup):换回收尾后按写回的记录判;「仍然启用」真的起来', async () => {
    await startHeld('merged')
    const absorbed = localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!
    const rec = JSON.parse(absorbed) as Record<string, unknown>
    const { declared: _d, local: _l, ...rest } = rec
    fromOtherWindow(swapKey, JSON.stringify({ v: 1, at: Date.now() }))
    // 发起的窗口:换上 → 并入结论失效 → 体检没过 → 换回(结论按换上前那份写回)→ 收尾(说明换回去了)
    fromOtherWindow(`${ADDON_ABSORBED_PREFIX}anki`, JSON.stringify({ ...rest, verdict: 'unknown', sameBefore: true, at: Number(rec.at) + 1 }))
    fromOtherWindow(`${ADDON_ABSORBED_PREFIX}anki`, absorbed)
    // 这个窗口两条重载广播到的时候盘上已经是换回来的原包:代码一样,两次都复用手上那一代
    env.sources = [BASE(), OLD()]
    const kept = plugin('anki').setup
    await st().reloadOne('anki'); await st().reloadOne('anki'); await settle(10)
    expect(plugin('anki').setup).toBe(kept)
    fromOtherWindow(swapKey, JSON.stringify({ v: 1, at: Date.now(), restored: true }))
    fromOtherWindow(swapKey, null)
    await settle(10)
    expect(active('anki')).toBe(false)
    expect(status('anki').state).toBe('merged')
    expect(g.__ups.anki).toBeUndefined()
    // 用户在这个窗口点「仍然启用」:放行这一版,旧包(就是盘上那份)起来
    expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    await until(() => active('anki'))
    expect(active('anki')).toBe(true) // 负对照:停用不跟代次走 → 一直按换上前记下的那一代钉着,「仍然启用」放不开
    expect(g.__ups.anki).toBe(1)
  })

  it('⑪b 换上后没过、换回去,收尾时没说结局(旧版本的窗口 / 写不进去):「重新启用」不靠记录,真的重读盘上那份跑一次 setup', async () => {
    await startHeld('faulted')
    const hold = localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)
    fromOtherWindow(swapKey, JSON.stringify({ v: 1, at: Date.now() }))
    fromOtherWindow(`${control.ADDON_HOLD_PREFIX}anki`, null) // 换上之后解开熔断
    fromOtherWindow(`${control.ADDON_HOLD_PREFIX}anki`, hold) // 换回:熔断记录写回
    env.sources = [BASE(), OLD()]
    await st().reloadOne('anki'); await st().reloadOne('anki'); await settle(10)
    fromOtherWindow(swapKey, null)
    await settle(10)
    expect(active('anki')).toBe(false)
    expect(status('anki').holdReason).toBe('faulted')
    control.reenableAddon('anki')
    await until(() => active('anki'))
    expect(active('anki')).toBe(true) // 负对照:「重新启用」只清了熔断记录,旧那一代还钉着 → 不起
    expect(g.__ups.anki).toBe(1)
  })

  it('G2 A5/A9 换上还在进行(这个窗口没有发起):「重新启用」照旧不放开换上前那一代', async () => {
    await startHeld('faulted')
    // IPC 先触发对齐,换上广播还没到。共享屏障已经在了。
    localStorage.setItem(swapKey, JSON.stringify({ v: 1, at: Date.now() }))
    control.reenableAddon('anki')
    await settle(10)
    expect(active('anki')).toBe(false)
    expect(g.__ups.anki).toBeUndefined()
  })

  it.each(['before IPC', 'during reload', 'from sibling'])('manual restore: re-enable %s never starts the removed copy', async (order) => {
    env.sources = [BASE(), ADAPTED()]
    await st().loadExternal()
    await settle()
    expect(g.__ups['anki-new']).toBe(1)

    // The other window has restored the original directory and its fault record.
    env.sources = [BASE(), OLD()]
    const key = control.ADDON_HOLD_PREFIX + 'anki'
    fromOtherWindow(key, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['paused'] }))
    await settle()
    expect(active('anki')).toBe(false)
    const pause = env.listGate = gate()
    const reload = order === 'during reload' ? st().reloadOne('anki') : undefined
    if (reload) await until(() => pause.hit)
    if (order === 'from sibling') fromOtherWindow(key, null)
    else control.reenableAddon('anki')
    await settle()
    const beforeRead = g.__ups['anki-new']
    pause.release()
    await reload
    await st().reloadOne('anki') // queued or late IPC must not run the original twice
    await settle()
    expect(beforeRead).toBe(1)
    expect(g.__ups['anki-new']).toBe(1)
    expect(g.__ups.anki).toBe(1)
    expect(active('anki')).toBe(true)
  })

  const restoredHold = JSON.stringify({ reason: 'faulted', version: '0.1.0', at: 1, errors: ['paused'] })
  const holdKey = control.ADDON_HOLD_PREFIX + 'anki'
  async function loadedCopy() {
    env.sources = [BASE(), ADAPTED()]
    await st().loadExternal()
    await settle()
    expect(g.__ups['anki-new']).toBe(1)
    env.sources = [BASE(), OLD()]
  }

  it.each(['local', 'sibling', 'reordered'])('manual restore: a %s waiver before the reload never restarts the adapted copy', async (where) => {
    await loadedCopy()
    const rec = { v: 1, base: 'flashcards', baseVersion: '2.0.0', addonVersion: '0.1.0', verdict: 'same', restored: true, declared: SAME, local: SAME, at: Date.now() }
    if (where === 'reordered') {
      localStorage.setItem(ADDON_ABSORBED_PREFIX + 'anki', JSON.stringify(rec))
      fromOtherWindow(control.ADDON_CONTROL_KEY, '{}')
      await settle()
    }
    fromOtherWindow(ADDON_ABSORBED_PREFIX + 'anki', JSON.stringify(rec))
    await settle()
    expect(active('anki')).toBe(false)
    if (where === 'local') expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    else fromOtherWindow('forsion.pluginAddons.absorbedOk.v1.anki', JSON.stringify({
      v: 1, base: 'flashcards', waived: { [`2.0.0#${SAME}`]: { at: Date.now() } },
    }))
    await settle()
    await st().reloadOne('anki')
    await until(() => active('anki'))
    expect(g.__ups['anki-new']).toBe(1)
    expect(g.__ups.anki).toBe(1)
  })

  it('a normal absorption waiver uses the loaded code even when inventory cannot be read', async () => {
    await loadedCopy()
    env.sources = [BASE(), ADAPTED()]
    fromOtherWindow(ADDON_ABSORBED_PREFIX + 'anki', JSON.stringify({
      v: 1, base: 'flashcards', baseVersion: '2.0.0', addonVersion: '0.1.0', verdict: 'same', declared: SAME, local: SAME, at: Date.now(),
    }))
    await settle()
    expect(active('anki')).toBe(false)
    env.listFailOnce = true
    expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    await settle()
    expect(active('anki')).toBe(true)
    expect(g.__ups['anki-new']).toBe(2)
    expect(env.listFailOnce).toBe(true)
  })

  it('pins a restored pause first observed through a different storage event', async () => {
    await loadedCopy()
    localStorage.setItem(holdKey, restoredHold)
    fromOtherWindow(control.ADDON_CONTROL_KEY, '{}')
    await settle()
    expect(active('anki')).toBe(false)
    localStorage.removeItem(holdKey)
    window.dispatchEvent(new StorageEvent('storage', { key: holdKey, newValue: restoredHold }))
    await until(() => active('anki'))
    expect(g.__ups['anki-new']).toBe(1)
    expect(g.__ups.anki).toBe(1)
  })

  it('does not force a second setup when a full reload overtakes the pending inventory read', async () => {
    await loadedCopy()
    fromOtherWindow(holdKey, restoredHold)
    const pause = env.listGate = gate()
    control.reenableAddon('anki')
    await until(() => pause.hit)
    expect(pause.hit).toBe(true)
    env.listGate = null
    try {
      await st().reloadExternal()
      expect(g.__ups.anki).toBe(1)
    } finally { pause.release() }
    await st().reloadOne('anki')
    expect(g.__ups.anki).toBe(1)
  })

  it('an ordinary pause recovers on a later same-code reload after inventory failed', async () => {
    await loadedCopy()
    env.sources = [BASE(), ADAPTED()]
    fromOtherWindow(holdKey, restoredHold)
    env.listFailOnce = true
    fromOtherWindow(holdKey, null)
    await settle()
    expect(active('anki')).toBe(false)
    await st().reloadOne('anki')
    expect(active('anki')).toBe(true)
    expect(g.__ups['anki-new']).toBe(2)
  })

  it('a failed sibling record does not discard the protection for a restored pause', async () => {
    await loadedCopy()
    const sample = 'forsion.pluginAddons.samples.v1.anki'
    const write = localStorage.setItem.bind(localStorage)
    const io = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === sample) throw new Error('disk full')
      write(k, v)
    })
    try {
      expect(control.restoreAddonRebaseRecords(plugin('anki'), { [holdKey]: restoredHold, [sample]: '{}' })).toBe(false)
    } finally { io.mockRestore() }
    expect(localStorage.getItem(holdKey)).toBe(restoredHold)
    fromOtherWindow(holdKey, null)
    await st().reloadOne('anki')
    expect(g.__ups['anki-new']).toBe(1)
    expect(g.__ups.anki).toBe(1)
  })

  it('does not pin an old pause when Undo cannot save it', async () => {
    await loadedCopy()
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('disk full') })
    try {
      expect(control.restoreAddonRebaseRecords(plugin('anki'), { [holdKey]: restoredHold }, { since: { [holdKey]: null } })).toBe(false)
    } finally { write.mockRestore() }
    expect(localStorage.getItem(holdKey)).toBeNull()
    expect(control.addonSwapStaleForTest()).not.toContain('anki')
    expect(active('anki')).toBe(true)
  })

  it('preserves a live in-memory pause when an Undo hold write fails', async () => {
    await loadedCopy()
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('disk full') })
    try {
      for (let i = 0; i < 3; i++) recordAddonFault({ addonId: 'anki', hookId: 'test' }, new Error('live fault'))
      await settle()
      expect(localStorage.getItem(holdKey)).toBeNull()
      expect(status('anki').holdReason).toBe('faulted')
      expect(control.restoreAddonRebaseRecords(plugin('anki'), { [holdKey]: restoredHold }, {
        since: { [holdKey]: null },
      })).toBe(false)
    } finally { write.mockRestore() }
    expect(status('anki').holdReason).toBe('faulted')
    expect(active('anki')).toBe(false)
  })

  it('leaves a fault pin in place when Undo has no hold record to restore', async () => {
    await loadedCopy()
    fromOtherWindow(holdKey, restoredHold)
    expect(control.addonSwapStaleForTest()).toContain('anki')
    const sample = 'forsion.pluginAddons.samples.v1.anki'
    expect(control.restoreAddonRebaseRecords(plugin('anki'), { [sample]: '{}' }, { since: { [sample]: null } })).toBe(true)
    expect(control.addonSwapStaleForTest()).toContain('anki')
    expect(active('anki')).toBe(false)
  })

  it('clears an obsolete pause pin after an Undo skips it even when another record fails', async () => {
    await loadedCopy()
    fromOtherWindow(holdKey, restoredHold)
    expect(control.addonSwapStaleForTest()).toContain('anki')
    localStorage.removeItem(holdKey) // Another window's clear is visible before its storage event is handled.
    const sample = 'forsion.pluginAddons.samples.v1.anki'
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('disk full') })
    try {
      expect(control.restoreAddonRebaseRecords(plugin('anki'), { [holdKey]: restoredHold, [sample]: '{}' }, {
        since: { [holdKey]: restoredHold, [sample]: null },
      })).toBe(false)
    } finally { write.mockRestore() }
    expect(localStorage.getItem(holdKey)).toBeNull()
    expect(control.addonSwapStaleForTest()).not.toContain('anki')
    expect(active('anki')).toBe(true)
  })

  it.each(['slow', 'failed'])('G2 A5 keep the old setup pinned across a %s retry', async (mode) => {
    await startHeld('faulted')
    fromOtherWindow(swapKey, JSON.stringify({ v: 1, at: Date.now() }))
    fromOtherWindow(swapKey, null)
    env.sources = [BASE(), ADAPTED()]
    const pause = gate()
    if (mode === 'slow') env.listGate = pause
    else env.listFailOnce = true
    control.reenableAddon('anki')
    await settle()
    control.setOriginalOnly('flashcards', false) // reconcile from another event
    await settle()
    const old = g.__ups.anki
    pause.release()
    if (mode === 'failed') control.reenableAddon('anki')
    await until(() => !!g.__ups['anki-new'], 500)
    expect(old).toBeUndefined()
    expect(g.__ups.anki).toBeUndefined()
    expect(g.__ups['anki-new']).toBe(1)
  })
})

describe('deep consent is specific to the installed pair', () => {
  const rule: NonNullable<ExternalPluginSource['deep']> = {
    requires: ['internals', 'internals-raw'],
    target: { id: 'flashcards', version: '2.0.0', main: 'main.js', sha256: 'a'.repeat(64),
      selector: { kind: 'topLevelFunction', name: 'days', parameter: 'x', bodySha256: 'b'.repeat(64) } },
    replace: ['add', 'originalDays', 1], samples: [{ input: 3, before: 3, after: 4 }],
  }
  const addon = (over: Partial<ExternalPluginSource> = {}) => ({ ...OLD(), deep: rule, addonDigest: SAME, addonEngineHalf: true, ...over })
  const load = async (b = BASE(), a = addon()) => {
    env.sources = [{ ...b, entryHash: b.code === BASE().code ? rule.target.sha256 : 'c'.repeat(64) }, a]
    await st().loadExternal()
    await settle()
  }
  const check = async (change: Partial<import('../../../../../shared/addonDeep').DeepPair> = {}) => {
    const { createHash } = await import('node:crypto')
    const { deepDeclarationJson } = await import('../../../../../shared/addonDeep')
    const pair = { baseId: 'flashcards', baseVersion: '2.0.0', addonId: 'anki', addonVersion: '0.1.0',
      entryHash: rule.target.sha256, addonDigest: SAME,
      declarationHash: createHash('sha256').update(deepDeclarationJson(rule)).digest('hex'), ...change }
    await control.recheckAddonDeep(plugin('anki'), async () => ({ ok: true, pair, source: 'local', rows: rule.samples,
      entry: { original: BASE().code, patched: BASE().code + '\n// checked' } }))
    return pair
  }
  const approve = async () => {
    await load()
    expect(status('anki').state).toBe('confirm')
    expect(active('anki')).toBe(false)
    const shown = await check()
    expect(control.confirmAddonDeep(plugin('anki'), shown)).toBe(true)
    await settle()
    expect(active('anki')).toBe(true)
    return shown
  }
  beforeEach(() => { Object.assign(window.tangu!, { pluginAddonDeepEnabled: () => true }) })

  it('keeps a verified trial across metadata refresh and drops it on a package digest change', async () => {
    await approve()
    const old = plugin('anki')
    await load({ ...BASE(), name: 'New name' }, addon({ name: 'Updated name' }))
    expect(plugin('anki')).not.toBe(old)
    expect(status('anki').state).toBe('running')
    expect(g.__ups.anki).toBe(1)
    await load(BASE(), addon({ addonDigest: OTHER }))
    expect(status('anki').state).toBe('confirm')
    expect(active('anki')).toBe(false)
  })
  it('invalidates cached evidence if only the entry digest changes', async () => {
    await approve()
    env.sources = [{ ...BASE(), entryHash: 'd'.repeat(64) }, addon()]
    await st().loadExternal(); await settle()
    expect(status('anki').state).toBe('confirm')
    expect(active('anki')).toBe(false)
  })
  it.each(['original-only', 'faulted', 'off'] as const)('honors current %s over a pinned confirm during a swap', async reason => {
    await load()
    expect(status('anki').state).toBe('confirm')
    control.beginAddonRebaseSwap(plugin('anki'))
    try {
      if (reason === 'original-only') control.setOriginalOnly('flashcards', true)
      else if (reason === 'off') st().disable('anki')
      else fromOtherWindow(control.ADDON_HOLD_PREFIX + 'anki', JSON.stringify({ reason, version: '0.1.0', at: Date.now(), errors: ['failed'] }))
      expect(status('anki').state).toBe(reason)
      expect(active('anki')).toBe(false)
    } finally { control.endAddonRebaseSwap('anki', true) }
  })
  it('keeps required hooks from the last confirmed setup while paused after upgrade', async () => {
    await approve()
    await load({ ...BASE(), version: '2.1.0' })
    expect(control.addonHookStates('anki')).toHaveLength(0)
    const { installedHooks } = await import('./rebase')
    expect(installedHooks(plugin('anki'))).toMatchObject({
      digest: SAME, hooks: [{ kind: 'command-after', base: 'flashcards', target: 'export', optional: false }],
    })
  })
  it('pauses deep changes on upgrade and removes the engine nomination until a verified rollback', async () => {
    const { addonEngineCandidates } = await import('./host')
    const { planAddonEngines, mergeAddonEngineList } = await import('./engineHalf')
    const named = () => mergeAddonEngineList(planAddonEngines(addonEngineCandidates(st().plugins, () => true)), ['anki'])
    const shown = await approve()
    expect(named()).toEqual(['anki'])
    await load({ ...BASE(), version: '2.1.0' })
    expect(status('anki').state).toBe('confirm')
    expect(active('anki')).toBe(false)
    expect(named()).toEqual([])
    expect(control.confirmAddonDeep(plugin('anki'), shown)).toBe(false)
    await load()
    expect(stateOfDeep()).toBe('confirm')
    await check()
    expect(active('anki')).toBe(true)
    st().disable('anki')
    await load()
    await check()
    expect(status('anki').state).toBe('off')
    expect(active('anki')).toBe(false)
  })
  const stateOfDeep = () => status('anki').state
  it('pauses deep changes after a same-version overwrite and rejects stale evidence', async () => {
    const shown = await approve()
    await load({ ...BASE(), code: BASE().code + '\n// changed entry' })
    expect(stateOfDeep()).toBe('confirm')
    await check({ entryHash: 'c'.repeat(64) })
    expect(status('anki').deep?.reason).toBe('entry-hash-mismatch')
    expect(control.confirmAddonDeep(plugin('anki'), shown)).toBe(false)
    expect(active('anki')).toBe(false)
  })
  it('does not inherit consent on an adapted copy or accept a stale dialog', async () => {
    const shown = await approve()
    await load(BASE(), addon({ ...ADAPTED(), addonDigest: OTHER }))
    const next = await check({ addonDigest: OTHER })
    expect(stateOfDeep()).toBe('confirm')
    expect(control.confirmAddonDeep(plugin('anki'), shown)).toBe(false)
    expect(control.confirmAddonDeep(plugin('anki'), next)).toBe(true)
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: true })
    expect(stateOfDeep()).toBe('confirm')
    expect(control.confirmAddonDeep(plugin('anki'), next)).toBe(false)
  })
  it('fails closed on a damaged record without overwriting it or using a data waiver', async () => {
    const { ADDON_DEEP_OK_PREFIX } = await import('./deepCheck')
    const { ADDON_DATA_OK_PREFIX } = await import('./dataCheck')
    const shown = await approve()
    const key = ADDON_DEEP_OK_PREFIX + 'anki'
    localStorage.setItem(ADDON_DATA_OK_PREFIX + 'anki', localStorage.getItem(key)!)
    const damaged = JSON.stringify({ v: 1, pairs: [shown, {}] })
    fromOtherWindow(key, damaged)
    expect(stateOfDeep()).toBe('confirm')
    expect(active('anki')).toBe(false)
    expect(control.confirmAddonDeep(plugin('anki'), shown)).toBe(false)
    expect(control.revokeAddonDeep(plugin('anki'), shown)).toBe(false)
    expect(localStorage.getItem(key)).toBe(damaged)
  })
  it('ignores a late successful trial after a newer check failed', async () => {
    const pair = await approve()
    const { DeepReason } = await import('../../../../../shared/addonDeep')
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    const late = control.recheckAddonDeep(plugin('anki'), async () => {
      await ready
      return { ok: true, pair, source: 'local', rows: rule.samples }
    })
    expect(active('anki')).toBe(false)
    await control.recheckAddonDeep(plugin('anki'), async () => ({ ok: false, reason: DeepReason.Ambiguous }))
    finish()
    expect(await late).toBeUndefined()
    expect(status('anki').deep?.reason).toBe(DeepReason.Ambiguous)
    expect(active('anki')).toBe(false)
  })
  it('revokes only the displayed pair and stays paused across restart', async () => {
    const shown = await approve()
    expect(control.revokeAddonDeep(plugin('anki'), shown)).toBe(true)
    expect(active('anki')).toBe(false)
    await relaunch()
    await check()
    expect(stateOfDeep()).toBe('confirm')
  })
  it.each(['author', 'store', 'samples', 'target', 'declaration', 'identity'] as const)('does not waive %s checks', async why => {
    const { DeepReason } = await import('../../../../../shared/addonDeep')
    await load(why === 'author' ? { ...BASE(), extensible: { deep: false } } : BASE(),
      addon(why === 'store' ? { installedFrom: 'store' } : {}))
    const pair = await check(why === 'declaration' ? { declarationHash: 'e'.repeat(64) } : why === 'identity' ? { baseId: 'other' } : {})
    if (why === 'samples' || why === 'target') await control.recheckAddonDeep(plugin('anki'), async () =>
      ({ ok: false, reason: why === 'samples' ? DeepReason.After : DeepReason.Ambiguous }))
    expect(control.confirmAddonDeep(plugin('anki'), pair)).toBe(false)
    expect(active('anki')).toBe(false)
  })
  it('keeps store-origin deep copies paused after a real swap through the renderer bridge', async () => {
    await load(BASE(), addon({ installedFrom: 'store' }))
    newCode = () => addon({ ...ADAPTED(), installedFrom: 'store' })
    expect(await swapAddonRebase(JOB.id)).toMatchObject({ ok: true })
    const pair = await check({ addonDigest: OTHER })
    expect(status('anki').deep?.reason).toBe('unreviewed')
    expect(control.confirmAddonDeep(plugin('anki'), pair)).toBe(false)
    expect(g.__ups['anki-new']).toBeUndefined()
  })
})

it('adopts the verified point version before setup and restores the original baseline on undo', async () => {
  Object.assign(window.tangu!, { pluginAddonPointsEnabled: () => true })
  const { ADDON_CHECKED_PREFIX } = await import('./surface')
  const key = ADDON_CHECKED_PREFIX + 'anki'
  const base = (version: number) => src('flashcards', `ctx.ext.data('items', () => ${version})`, {
    version: String(version), dir: 'flashcards', extensionPoints: [{ kind: 'data', name: 'items', version }],
  })
  const reader = (digest: string) => ({ ...OLD(), dev: true, addonDigest: digest, code: `
    const record = JSON.parse(localStorage.getItem('${key}') || '{}')
    globalThis.__ups.beforeSetup = record.points?.[0]?.version || 0
    ctx.base.point('items').read().then(r => { globalThis.__ups.read = r.version }, () => {})
  ` })
  env.sources = [base(1), reader(SAME)]
  await st().loadExternal(); await settle()
  expect(g.__ups.read).toBe(1)
  env.sources = [base(2), reader(SAME)]
  await st().loadExternal(); await settle()
  expect(status('anki').state).toBe('mismatch')
  const verified = { ...JOB, installedDigest: SAME, verify: { ...JOB.verify, copyDigest: OTHER,
    check: { hooks: [{ kind: 'point', base: 'flashcards', target: 'items', status: 'ok', optional: false }] } } }
  const bridge = window.tangu!.addonsRebase!
  bridge.swap = async (_, records) => {
    kept = records as typeof kept
    env.sources = [base(2), reader(OTHER)]
    return { ok: true, job: verified }
  }
  bridge.restore = async () => {
    env.sources = [base(2), reader(SAME)]
    return { ok: true, records: kept }
  }
  useAddonRebase.setState({ jobs: [verified as never] })
  expect(await swapAddonRebase(JOB.id)).toMatchObject({ ok: true })
  expect(g.__ups.beforeSetup).toBe(2)
  expect(g.__ups.read).toBe(2)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ pointDigest: OTHER, points: [{ version: 2 }] })
  expect(await restoreAddonRebase(JOB.id)).toBe(true)
  await settle()
  expect(g.__ups.beforeSetup).toBe(1)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ pointDigest: SAME, points: [{ version: 1 }] })
  expect(status('anki').state).toBe('mismatch')
})
