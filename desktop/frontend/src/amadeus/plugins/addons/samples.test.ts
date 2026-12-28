// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 4 步「拓展自带的样例」(2026-12-09):什么时候跑、结果怎么用(samples.ts + control.ts)。真 pluginStore + 真 control,
 * 主进程那头(addons:runSamples)换成一个手动放行的桩。原插件换版用「重启」(内存清空、只留本机记录、再 loadExternal)。钉:
 *  ① 什么时候跑:原插件版本和上次体检记下的不同 → 跑;过了的那一对记住,重启不再跑;拓展自己换版也重跑;新装的(没体检记录)不跑;
 *     没带样例 / 开发副本 / 没有桥 → 不跑也不扣;只主窗发起(别的窗口照样扣着,等主窗的结果经 storage 事件放开)。
 *  ② 先扣着再启用:跑完之前「正在核对样例」、不起;过了 → 起来、照常;没过 → 「已暂停 · 样例没过」(哪条、期望、得到),原插件照常;
 *     「仍然启用」按这一对记,重启照样放开;没放行就退回上次体检那一版 → 不触发、自动恢复;跑不起来 → 照常启用、标「没法自动检查」、
 *     写开发日志;重启不重跑。
 *  ③ 汇总信:等样例跑完才写(超过第 1 期 20 秒的上限照样等);「样例没过，已暂停」一类;重启后不再发第二封;
 *     第 1 期那封按原插件的信也说过了不再单发;只有拓展换版(原插件没换)时没过 → 按原插件发一封。
 *  ④ 读失败 = 不知道:结果读不出来 → 当没跑过(再跑一遍,写之前另存原文);放行记录读不出来 → 当没放行;上次体检读不出来 → 不跑不扣。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  inbox: [] as { sender: string; title: string; body: string; idempotencyKey?: string }[],
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async () => null, peekPluginData: async () => null, writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string; idempotencyKey?: string }) => {
    env.inbox.push({ sender: m.sender_id ?? '', title: m.title, body: m.body ?? '', idempotencyKey: m.idempotencyKey })
    return { id: 'm' }
  }),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { resetAddonFaultsForTest } = await import('./attribution')
const { resetAddonDataForTest } = await import('./data')
const { addonLastCheckup } = await import('./surface')
const { ADDON_SAMPLES_OK_PREFIX, ADDON_SAMPLES_PREFIX } = await import('./samples')
const control = await import('./control')
const { resetAddonDataChoicesForTest } = await import('./dataAccess')

type G = { __ctx: Record<string, PluginContext> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const keep = (id: string): string => `globalThis.__ctx[${JSON.stringify(id)}] = ctx`
const BASE = (version: string): ExternalPluginSource => src('flashcards', `// ${version}
  ${keep('flashcards')}
  ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`, { version, name: '闪卡' })
/** 带样例的拓展(商店装的那种:不是开发副本,有安装目录)。 */
const ADDON = (version = '0.1.0', over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => src('next', `// ${version}
  ${keep('next')}
  ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version, name: '下次复习', extends: [{ id: 'flashcards' }], dir: 'flashcards-next', samples: 'samples.json', ...over })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await tick() }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!
const status = (id: string) => control.addonStatus(plugin(id))
const active = (id: string) => st().activeIds.includes(id)

/** 主进程那头:每一轮记下请求,手动放行。 */
const runs: { req: Record<string, string>; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = []
function installBridge(): void {
  ;(window as unknown as { tangu: Record<string, unknown> }).tangu = {
    addonsRunSamples: (req: Record<string, string>) => new Promise((resolve, reject) => runs.push({ req, resolve, reject })),
  }
}
const FAILED = { result: 'failed', case: '复习一轮后下次在一天后', index: 0, step: 2, expected: '$.days = 1', got: '$.days = 86400000' }

async function relaunch(sources: ExternalPluginSource[], opts: { keepRuns?: boolean; disabled?: string[]; choicesRetryMs?: number } = {}): Promise<void> {
  await settle(2)
  const kept = Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.'))
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  for (const [k, v] of kept) localStorage.setItem(k, v)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: opts.disabled ?? [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  resetAddonDataForTest()
  resetAddonFaultsForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0, ...(opts.choicesRetryMs ? { choicesRetryMs: opts.choicesRetryMs } : {}) })
  if (!opts.keepRuns) runs.length = 0
  g.__ctx = {}
  env.sources = sources
  await st().loadExternal()
  await settle()
}

/** 原插件 1.0.0 + 拓展照常跑过一次(体检记下 1.0.0)。 */
async function startOnV1(addon = ADDON()): Promise<void> {
  env.sources = [BASE('1.0.0'), addon]
  await st().loadExternal()
  await settle()
  expect(active('next')).toBe(true)
  expect(runs).toHaveLength(0) // 新装的:没有「上次」可比,不跑
  expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0', addonVersion: '0.1.0', state: 'running' } })
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.inbox = []; runs.length = 0
  g.__ctx = {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  installBridge()
  control.resetAddonControlForTest({ summarySettleMs: 0 })
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  control.resetAddonControlForTest()
  delete (window as unknown as { tangu?: unknown }).tangu
  history.replaceState(null, '', '/')
  vi.useRealTimers()
})

describe('① 什么时候跑 / ② 先扣着再启用', () => {
  it('原插件换版 → 先扣着(正在核对样例)、发起一轮;过了 → 起来照常、汇总信「照常」;重启不再跑', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(active('flashcards')).toBe(true)
    expect(active('next')).toBe(false)
    expect(status('next')).toMatchObject({ state: 'sample-checking', holdReason: 'sample-checking', sample: { kind: 'checking' } })
    // baseData = 这个拓展在这一份里读原插件数据的真实结论(商店 / 手放的拓展:不给)
    expect(runs.map((r) => r.req)).toEqual([{ folder: 'flashcards-next', id: 'next', version: '0.1.0', baseVersion: '2.0.0', baseData: false }])
    expect(env.inbox).toEqual([]) // 汇总信等样例
    runs[0].resolve({ result: 'passed', cases: 2 })
    await settle(12)
    expect(active('next')).toBe(true)
    expect(status('next')).toMatchObject({ state: 'running', sample: { kind: 'passed', cases: 2 } })
    expect(JSON.parse(localStorage.getItem(`${ADDON_SAMPLES_PREFIX}next`)!)).toMatchObject({ v: 1, base: 'flashcards', results: { '0.1.0@2.0.0': { result: 'passed', cases: 2 } } })
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个照常（「下次复习」）')
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(true)
    expect(env.inbox).toHaveLength(1)
  })

  it('没过 → 「已暂停 · 样例没过」(哪条、期望、得到),原插件照常;汇总信「样例没过，已暂停」;重启照样停、不重跑、不发第二封', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve(FAILED)
    await settle(12)
    expect(active('flashcards')).toBe(true)
    expect(active('next')).toBe(false)
    expect(status('next')).toMatchObject({ state: 'sample-failed', holdReason: 'sample-failed', sample: { kind: 'failed', waived: false, run: { case: FAILED.case, expected: FAILED.expected, got: FAILED.got } } })
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个样例没过，已暂停（「下次复习」）')
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/sample "复习一轮后下次在一天后" failed on flashcards 2\.0\.0/))
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } }) // 扣着不写上次体检
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(status('next').state).toBe('sample-failed')
    await settle(12)
    expect(env.inbox).toHaveLength(1) // 汇总信和第 1 期那封都不再发
  })

  it('「仍然启用」按「拓展版本 @ 原插件版本」记:放开、重启照样放开、不再发信;拓展换版后重跑', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve(FAILED)
    await settle(12)
    const letters = env.inbox.length
    expect(control.waiveAddonSampleFailure(plugin('next'))).toBe(true)
    await settle(12)
    expect(active('next')).toBe(true)
    expect(status('next')).toMatchObject({ state: 'running', sample: { kind: 'failed', waived: true } })
    expect(JSON.parse(localStorage.getItem(`${ADDON_SAMPLES_OK_PREFIX}next`)!)).toMatchObject({ v: 1, base: 'flashcards', versions: { '0.1.0@2.0.0': { at: expect.any(Number) } } })
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(active('next')).toBe(true)
    expect(runs).toHaveLength(0)
    expect(env.inbox).toHaveLength(letters)
    // 拓展自己换了版:重跑(原插件没换)
    await relaunch([BASE('2.0.0'), ADDON('0.2.0')])
    expect(active('next')).toBe(false)
    expect(runs.map((r) => r.req.version)).toEqual(['0.2.0'])
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active('next')).toBe(true)
  })

  it('重启后才点「仍然启用」:换版那一轮上次启动已经说过,不再发汇总信', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve(FAILED)
    await settle(12)
    const letters = env.inbox.length
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(control.waiveAddonSampleFailure(plugin('next'))).toBe(true)
    await settle(12)
    expect(active('next')).toBe(true)
    expect(env.inbox).toHaveLength(letters)
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
  })

  it('2.0 过了、升到 3.0 也过了、再退回 2.0:不重跑(那一对过过),但 3.0 → 2.0 这次换版照常进汇总信', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    await relaunch([BASE('3.0.0'), ADDON()])
    expect(runs).toHaveLength(1)
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '3.0.0' } })
    const before = env.inbox.length
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(true)
    await settle(12)
    expect(env.inbox.length).toBe(before + 1)
    expect(env.inbox.at(-1)!.body).toContain('从 3.0.0 换到 2.0.0')
    expect(addonLastCheckup('next')).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
  })

  it('没放行就退回上次体检那一版 → 不触发、自动恢复', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve(FAILED)
    await settle(12)
    await relaunch([BASE('1.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(true)
    expect(status('next').state).toBe('running')
  })

  it('跑不起来 → 照常启用、标「没法自动检查」(原因)、写开发日志;重启不重跑;IPC 报错也一样', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve({ result: 'unrunnable', reason: 'sandbox', detail: 'the sandbox window did not start in time' })
    await settle(12)
    expect(active('next')).toBe(true)
    expect(status('next')).toMatchObject({ state: 'running', sample: { kind: 'unrunnable', reason: 'sandbox', detail: 'the sandbox window did not start in time' } })
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/samples can't run automatically on flashcards 2\.0\.0 \(sandbox: the sandbox window did not start in time\); it is turned on as usual/))
    expect(env.inbox[0].body).toContain('1 个照常（「下次复习」）')
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(true)
    // 再换一版,桥直接报错(旧主进程没有这个处理)
    await relaunch([BASE('3.0.0'), ADDON()])
    runs[0].reject(new Error("No handler registered for 'addons:runSamples'"))
    await settle(12)
    expect(active('next')).toBe(true)
    expect(status('next').sample).toMatchObject({ kind: 'unrunnable', reason: 'error' })
  })

  it('不管的:没带样例 / 开发副本 / 没有桥 / 开关关着 → 换版不扣、不跑', async () => {
    for (const [name, addon, prep] of [
      ['no samples', ADDON('0.1.0', { samples: undefined }), () => {}],
      ['dev copy', ADDON('0.1.0', { dev: true }), () => {}],
      ['no bridge', ADDON(), () => { delete (window as unknown as { tangu?: unknown }).tangu }],
    ] as const) {
      localStorage.clear(); runs.length = 0
      installBridge()
      await relaunch([BASE('1.0.0'), addon])
      expect(active('next')).toBe(true)
      prep()
      await relaunch([BASE('2.0.0'), addon])
      expect([name, active('next'), runs.length, status('next').sample]).toEqual([name, true, 0, undefined])
    }
  })

  it('用户关着的拓展:换版后不发起、汇总信不为它等也不说它;打开那一刻发起(开关变了也体检),过了才起', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()], { disabled: ['next'] })
    await settle(12)
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(false)
    expect(env.inbox).toEqual([])
    await st().enable('next')
    await settle(12)
    expect(runs).toHaveLength(1)
    expect(active('next')).toBe(false)
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active('next')).toBe(true)
  })

  it('主窗一个个发:上一个跑完才发下一个(排队的时间不算进渲染层的等待上限)', async () => {
    const OTHER = src('next2', `${keep('next2')}
      ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', name: '另一个', extends: [{ id: 'flashcards' }], dir: 'flashcards-next2', samples: 'samples.json' })
    env.sources = [BASE('1.0.0'), ADDON(), OTHER]
    await st().loadExternal()
    await settle()
    expect(active('next') && active('next2')).toBe(true)
    await relaunch([BASE('2.0.0'), ADDON(), OTHER])
    expect(runs).toHaveLength(1)
    expect(status('next2').state).toBe('sample-checking')
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(runs).toHaveLength(2)
    runs[1].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active('next') && active('next2')).toBe(true)
  })

  it('别的窗口:照样扣着、不发起;主窗的结果经 storage 事件放开', async () => {
    await startOnV1()
    history.replaceState(null, '', '/?window=detached')
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(active('next')).toBe(false)
    expect(status('next').state).toBe('sample-checking')
    expect(runs).toHaveLength(0)
    const key = `${ADDON_SAMPLES_PREFIX}next`
    const value = JSON.stringify({ v: 1, base: 'flashcards', results: { '0.1.0@2.0.0': { result: 'passed', cases: 1, at: 1 } } })
    localStorage.setItem(key, value)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    await settle(12)
    expect(active('next')).toBe(true)
  })
})

describe('③ 汇总信等样例', () => {
  const expireWait = async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + control.ADDON_SUMMARY_SAMPLE_WAIT_MS + 1)
    control.runAddonCheckup()
    await settle(12)
    vi.useRealTimers()
  }

  it.each([false, true])('idempotency: settling a silent base keeps the checking summary sender and key (earlier failure: %s)', async (failedFirst) => {
    await startOnV1()
    if (failedFirst) {
      const { postInboxMessage } = await import('../../../services/backendService')
      vi.mocked(postInboxMessage).mockRejectedValueOnce(new Error('offline'))
      await relaunch([BASE('2.0.0'), ADDON()])
      await expireWait()
      expect(env.inbox).toHaveLength(0)
    }
    const pending = JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY) ?? '{"v":1,"items":{}}')
    if (failedFirst) expect(pending.letters).toHaveLength(1)
    pending.items.muted = { base: 'calendar', from: '0.9.0', to: '1.0.0', at: 1 }
    localStorage.setItem(control.ADDON_UPGRADES_KEY, JSON.stringify(pending))
    for (let i = 0; i < 2; i++) {
      await relaunch([BASE('2.0.0'), ADDON(), src('calendar', ''), src('muted', '', { apiVersion: 2, extends: [{ id: 'calendar' }] })], { disabled: ['muted'] })
      await expireWait()
    }
    expect(env.inbox).toHaveLength(2)
    expect(env.inbox[0].body).not.toContain('calendar')
    expect(env.inbox[1]).toEqual(env.inbox[0])
  })

  it('idempotency: replaying a legacy summary binds its displayed starting version before pruning', async () => {
    await startOnV1()
    const oldKey = 'addon.summary.' + 'a'.repeat(21)
    const items = {
      other: { base: 'flashcards', from: '0.9.0', to: '2.0.0', at: 1 },
      next: { base: 'flashcards', from: '1.0.0', to: '2.0.0', at: 2 },
    }
    const scope = [
      ['other', '1.0.0', 'flashcards', '0.9.0', '2.0.0', 1, false, false],
      ['next', '0.1.0', 'flashcards', '1.0.0', '2.0.0', 2, true, false],
      ['flashcards', 'other', '1.0.0', 'ok', 0, false],
      ['flashcards', 'next', '0.1.0', 'sampleChecking', 0, false], ['flashcards', ''],
    ].map((p) => JSON.stringify(p)).sort().join('\n')
    localStorage.setItem(control.ADDON_UPGRADES_KEY, JSON.stringify({ v: 1, items, letters: [{ scope, idempotencyKey: oldKey }] }))
    for (let i = 0; i < 2; i++) {
      await relaunch([BASE('2.0.0'), ADDON(), src('other', "ctx.base.commands.after('export', () => {})", { apiVersion: 2, extends: [{ id: 'flashcards' }] })])
      await expireWait()
    }
    expect(env.inbox[0].body).toContain('从 0.9.0 换到 2.0.0')
    expect(env.inbox[0].idempotencyKey).toBe(oldKey)
    expect(env.inbox[1].body).toContain('从 1.0.0 换到 2.0.0')
    expect(env.inbox[1].idempotencyKey).not.toBe(oldKey)
  })

  it.each([false, true])('idempotency: a successful checking summary keeps its key until settlement (with sibling: %s)', async (sibling) => {
    const sources = (version: string) => [BASE(version), ADDON(), ...(sibling ? [
      src('other', "ctx.base.commands.after('export', () => {})", { apiVersion: 2, extends: [{ id: 'flashcards' }] }),
    ] : [])]
    const pending = () => JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!)
    await relaunch(sources('1.0.0'))
    for (let i = 0; i < 2; i++) {
      await relaunch(sources('2.0.0'))
      expect(runs).toHaveLength(1)
      if (sibling && !i) expect(Object.keys(pending().items).sort()).toEqual(['next', 'other'])
      await expireWait()
      expect(Object.keys(pending().items)).toEqual(['next'])
    }
    expect(env.inbox).toHaveLength(2)
    expect(env.inbox[0].body).toContain('还在核对')
    if (sibling) expect(env.inbox[0].body).toContain('other')
    expect(env.inbox[0].idempotencyKey).toMatch(/^addon\.summary\./)
    expect(env.inbox[1]).toEqual(env.inbox[0])
    await relaunch(sources('2.0.0'))
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(env.inbox).toHaveLength(3)
    expect(env.inbox[2].body).toContain('照常')
    expect(env.inbox[2].idempotencyKey).not.toBe(env.inbox[0].idempotencyKey)
    expect(pending()).toEqual({ v: 1, items: {} })
  })

  it('等到第 1 期的 20 秒上限之后、样例还没跑完 → 照样等;跑完才写', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(1)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + control.ADDON_SUMMARY_MAX_WAIT_MS + 5_000)
    control.runAddonCheckup()
    await settle(12)
    expect(env.inbox).toEqual([])
    vi.useRealTimers()
    runs[0].resolve(FAILED)
    await settle(12)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('样例没过，已暂停')
  })

  it('只有拓展换了版(原插件没换):没过 → 按原插件发一封「有拓展对不上」,说过一次不再发', async () => {
    await startOnV1()
    await relaunch([BASE('1.0.0'), ADDON('0.2.0')])
    runs[0].resolve(FAILED)
    await settle(12)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0]).toMatchObject({ sender: 'plugin:flashcards', title: '闪卡：有拓展对不上' })
    expect(env.inbox[0].body).toContain('「下次复习」的样例没过，已暂停')
    await relaunch([BASE('1.0.0'), ADDON('0.2.0')])
    await settle(12)
    expect(env.inbox).toHaveLength(1)
  })
})

describe('④ 读失败 = 不知道', () => {
  it('结果读不出来 → 当没跑过:再跑一遍,写之前另存原文', async () => {
    await startOnV1()
    localStorage.setItem(`${ADDON_SAMPLES_PREFIX}next`, '{ broken')
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(runs).toHaveLength(1)
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active('next')).toBe(true)
    const backups = Object.keys({ ...localStorage }).filter((k) => k.startsWith(`${ADDON_SAMPLES_PREFIX}next.unreadable.`))
    expect(backups.map((k) => localStorage.getItem(k))).toEqual(['{ broken'])
  })

  it('存着的结果形状不对(「过了」的用例数是字符串)→ 当读不出来:不当过了,再跑一遍', async () => {
    await startOnV1()
    localStorage.setItem(`${ADDON_SAMPLES_PREFIX}next`, JSON.stringify({ v: 1, base: 'flashcards', results: { '0.1.0@2.0.0': { result: 'passed', cases: '2', at: 1 } } }))
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(status('next').state).toBe('sample-checking')
    expect(runs).toHaveLength(1)
  })

  it('放行记录读不出来 → 当没放行(没过的照样停);上次体检读不出来 → 不跑不扣', async () => {
    await startOnV1()
    await relaunch([BASE('2.0.0'), ADDON()])
    runs[0].resolve(FAILED)
    await settle(12)
    localStorage.setItem(`${ADDON_SAMPLES_OK_PREFIX}next`, '[1,2]')
    await relaunch([BASE('2.0.0'), ADDON()])
    expect(status('next').state).toBe('sample-failed')
    // 「仍然启用」:坏的原文先另存再写
    expect(control.waiveAddonSampleFailure(plugin('next'))).toBe(true)
    await settle(12)
    expect(active('next')).toBe(true)
    expect(Object.keys({ ...localStorage }).some((k) => k.startsWith(`${ADDON_SAMPLES_OK_PREFIX}next.unreadable.`))).toBe(true)
    // 上次体检读不出来
    localStorage.setItem('forsion.pluginAddons.checked.v1.next', 'nope')
    await relaunch([BASE('3.0.0'), ADDON()])
    expect(runs).toHaveLength(0)
    expect(active('next')).toBe(true)
  })
})

describe('C3:商店拓展读原插件数据要看用户的选择', () => {
  it('这台设备的选择还没读到:样例先不发(不拿「没表态」去跑);读到「给」→ 体检接上,带 baseData: true 发出', async () => {
    const MID = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
    const MADDON = () => src(MID, `${keep(MID)}
      ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', name: '下次复习', extends: [{ id: 'flashcards' }], dir: MID, samples: 'samples.json' })
    let release: (() => void) | null = null
    const get = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, choices: { [MID]: { flashcards: true } } }) }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: () => () => {} }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal()
    await settle()
    release!(); await settle()
    expect(runs).toHaveLength(0) // 新装的:不跑
    // 原插件换版后重启;这一次读选择慢了一拍(IPC 还没回来)
    resetAddonDataChoicesForTest(); release = null
    await relaunch([BASE('2.0.0'), MADDON()])
    expect(get).toHaveBeenCalledTimes(2)
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking' })
    expect(runs).toHaveLength(0) // 选择还没读到:不发
    release!(); await settle()
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    resetAddonDataChoicesForTest()
  })

  const MID = 'market-0f0e0d0c-0b0a-4908-8706-050403020100'
  const MADDON = () => src(MID, `${keep(MID)}
    ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', name: '下次复习', extends: [{ id: 'flashcards' }], dir: MID, samples: 'samples.json' })
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const until = async (fn: () => boolean, timeout = 3000): Promise<void> => { const end = Date.now() + timeout; while (!fn() && Date.now() < end) await wait(10) }

  it('选择读不出来(R2 P1-5):不按「不给」跑、不记结果,接着扣着;隔一阵再读,读到「给」→ 体检接上,带 baseData: true 发出', async () => {
    let readable = true
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: () => () => {} }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    expect(runs).toHaveLength(0) // 新装的:不跑
    // 原插件换版后重启;这一次主进程读不出那份选择(文件一时读不了)
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 30 })
    await settle(10)
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking' })
    expect(runs).toHaveLength(0) // 不知道 = 不跑(负对照:按「不给」当场发出 baseData: false)
    expect(localStorage.getItem(`${ADDON_SAMPLES_PREFIX}${MID}`)).toBeNull() // 什么结果都没记
    const tries = get.mock.calls.length
    await until(() => get.mock.calls.length > tries) // 隔一阵再读
    expect(runs).toHaveLength(0)
    readable = true
    await until(() => runs.length > 0)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    resetAddonDataChoicesForTest()
  })

  it('选择一直读不出来(F2 返修第二轮):读满几次后不跑、照旧扣着,设置页写「核对不了」,汇总信不等它、算「没在跑」,上次体检不推进;读得出来后按「给」跑', async () => {
    let readable = true
    let changed: ((r: unknown) => void) | null = null
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: (cb: (r: unknown) => void) => { changed = cb; return () => {} } }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    const before = addonLastCheckup(MID)
    expect(before).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } })
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5 })
    // 负对照(旧做法):读满上限后照「不给」跑一次 '?',跑过了就放行、推进上次体检,读到选择后也不再重跑
    await until(() => get.mock.calls.length >= 2 + control.ADDON_CHOICES_RETRY_LIMIT && env.inbox.length > 0)
    await settle(12)
    expect(runs).toHaveLength(0) // 不知道 = 不跑,也不拿「不给」凑一次
    expect(localStorage.getItem(`${ADDON_SAMPLES_PREFIX}${MID}`)).toBeNull() // 什么结果都没记
    expect(status(MID)).toMatchObject({ state: 'sample-checking', holdReason: 'sample-checking', sample: { kind: 'checking', stalled: 'choices' } })
    expect(active(MID)).toBe(false)
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } }) // 上次体检没推进
    // 汇总信不等满上限(10 分钟):读满上限就写,这一个算「没在跑」,不写「还在核对」
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个没在跑（「下次复习」）')
    expect(env.inbox[0].body).not.toContain('还在核对')
    // 后来读到了(主进程广播):按「给」跑,过了才起来、上次体检跟上
    readable = true
    changed!({ ok: true, choices: { [MID]: { flashcards: true } } })
    await until(() => runs.length > 0)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active(MID)).toBe(true)
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    resetAddonDataChoicesForTest()
  })

  it('选择一直读不出来:读满上限后放慢接着读(不靠重启 / 别处写入);读得出来就接着核对', async () => {
    let readable = false
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: () => () => {} }
    readable = true
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5 })
    await until(() => status(MID).sample?.kind === 'checking' && (status(MID).sample as { stalled?: string }).stalled === 'choices')
    expect(runs).toHaveLength(0)
    readable = true // 没有广播:只靠放慢后的那几次读
    await until(() => runs.length > 0, 5000)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    resetAddonDataChoicesForTest()
  })

  it('开关关着(关态逐字不变):选择读不出来也一次不读、不重试、不发样例、一个 key 不写', async () => {
    setAddonsEnabledForTest(false)
    const get = vi.fn(async () => ({ ok: false }))
    const onChanged = vi.fn(() => () => {})
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 20 })
    await wait(120)
    expect(get).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
    expect(runs).toHaveLength(0)
    expect(Object.keys({ ...localStorage }).filter((k) => k.startsWith('forsion.pluginAddons.'))).toEqual([])
    resetAddonDataChoicesForTest()
  })

  it('读数据的选择变了(R2 P1-5):照另一档跑出来的「没过」不再作数,按此刻这一档重跑', async () => {
    let choice = false
    let changed: ((r: unknown) => void) | null = null
    const get = vi.fn(async () => ({ ok: true, choices: { [MID]: { flashcards: choice } } }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: (cb: (r: unknown) => void) => { changed = cb; return () => {} } }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()])
    await until(() => runs.length > 0)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, false]])
    runs[0].resolve(FAILED) // 不给读数据:样例没过
    await settle(12)
    expect(status(MID)).toMatchObject({ state: 'sample-failed', holdReason: 'sample-failed' })
    // 用户在设置里打开「读取数据」(主进程广播)
    choice = true
    changed!({ ok: true, choices: { [MID]: { flashcards: true } } })
    await settle(10)
    control.runAddonCheckup(); await settle(10)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, false], [MID, true]]) // 负对照:旧结果照样套着,不重跑
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking' })
    runs[1].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active(MID)).toBe(true)
    expect(status(MID)).toMatchObject({ state: 'running', sample: { kind: 'passed', cases: 1 } })
    resetAddonDataChoicesForTest()
  })

  // G-ui ⑫:第一轮构建照「不知道」跑样例、把结果记成 grant:'?'。这种记录当没核过:不放行、不推进上次体检,读到选择后按那一档重跑。
  const QPASS = (pair: string) => JSON.stringify({ v: 1, base: 'flashcards', results: { [pair]: { result: 'passed', cases: 1, at: Date.now(), grant: '?' } } })

  it('G-ui ⑫ 存着 grant:"?" 的「过了」、选择读不出来:照旧扣着、不起、上次体检不推进;读到选择后按「给」重跑,过了才起来', async () => {
    let readable = true
    let changed: ((r: unknown) => void) | null = null
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: (cb: (r: unknown) => void) => { changed = cb; return () => {} } }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } })
    localStorage.setItem(`${ADDON_SAMPLES_PREFIX}${MID}`, QPASS('0.1.0@2.0.0'))
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5000 })
    await settle(10)
    // 负对照(旧):此刻不知道 → 照存着的「过了」认 → 起来、上次体检推进到 2.0.0
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking' })
    expect(active(MID)).toBe(false)
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } })
    expect(runs).toHaveLength(0)
    readable = true
    changed!({ ok: true, choices: { [MID]: { flashcards: true } } })
    await until(() => runs.length > 0)
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active(MID)).toBe(true)
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    expect(JSON.parse(localStorage.getItem(`${ADDON_SAMPLES_PREFIX}${MID}`)!).results['0.1.0@2.0.0']).toMatchObject({ result: 'passed', grant: '1' })
    resetAddonDataChoicesForTest()
  })

  it('G-ui ⑫ grant:"?" 的「过了」已经把上次体检推进过:读得到选择也照样重跑(不当已核过)', async () => {
    const get = vi.fn(async () => ({ ok: true, choices: { [MID]: { flashcards: true } } }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: () => () => {} }
    resetAddonDataChoicesForTest()
    // 旧构建那一轮:照 '?' 跑过、放行了,上次体检记成 2.0.0
    env.sources = [BASE('2.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    localStorage.setItem(`${ADDON_SAMPLES_PREFIX}${MID}`, QPASS('0.1.0@2.0.0'))
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()])
    await until(() => runs.length > 0)
    // 负对照(旧):'?' ≠ 此刻的 '1' → 不作数,可上次体检已是 2.0.0 → 不触发 → 一直不重跑
    expect(runs.map((r) => [r.req.id, r.req.baseData])).toEqual([[MID, true]])
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking' })
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active(MID)).toBe(true)
    resetAddonDataChoicesForTest()
  })

  it('G-ui ⑭b 选择一直读不出来:说过「没在跑」的那封汇总,下次启动还是读不出来时不再发同一封;读得出来、过了以后照常', async () => {
    let readable = true
    let changed: ((r: unknown) => void) | null = null
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: (cb: (r: unknown) => void) => { changed = cb; return () => {} } }
    resetAddonDataChoicesForTest()
    env.sources = [BASE('1.0.0'), MADDON()]
    await st().loadExternal(); await settle()
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5 })
    await until(() => env.inbox.length > 0)
    await settle(12)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个没在跑（「下次复习」）')
    // 下次启动:选择照样读不出来、上次体检照样停在 1.0.0
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5 })
    await until(() => (status(MID).sample as { stalled?: string } | undefined)?.stalled === 'choices')
    await wait(150); await settle(12)
    expect(status(MID)).toMatchObject({ holdReason: 'sample-checking', sample: { kind: 'checking', stalled: 'choices' } })
    expect(env.inbox).toHaveLength(1) // 负对照(旧):又一封一模一样的
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } })
    // 读得出来了(主进程广播):按「给」跑、过了 → 起来,上次体检跟上
    readable = true
    changed!({ ok: true, choices: { [MID]: { flashcards: true } } })
    await until(() => runs.length > 0)
    runs[0].resolve({ result: 'passed', cases: 1 })
    await settle(12)
    expect(active(MID)).toBe(true)
    expect(addonLastCheckup(MID)).toMatchObject({ kind: 'ok', value: { baseVersion: '2.0.0' } })
    resetAddonDataChoicesForTest()
  })

  it('G2 A8 a second summary on the same base omits the stalled add-on already mentioned', async () => {
    let readable = true
    const get = vi.fn(async () => (readable ? { ok: true, choices: { [MID]: { flashcards: true } } } : { ok: false }))
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu.addonDataAccess = { get, set: vi.fn(), onChanged: () => () => {} }
    resetAddonDataChoicesForTest()
    const other = ADDON('1.0.0', { samples: undefined, name: 'Other' })
    env.sources = [BASE('1.0.0'), MADDON(), other]
    await st().loadExternal(); await settle()
    readable = false
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON()], { choicesRetryMs: 5 })
    await until(() => env.inbox.length > 0)
    await settle(12)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个没在跑（「下次复习」）')
    resetAddonDataChoicesForTest()
    await relaunch([BASE('2.0.0'), MADDON(), other], { choicesRetryMs: 5 })
    await until(() => env.inbox.length === 2)
    expect(env.inbox[1].body).not.toContain('下次复习')
    resetAddonDataChoicesForTest()
  })
})
