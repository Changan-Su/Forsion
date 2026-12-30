// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 2 步「升级后体检全套 + 一条汇总通知」(2026-12-08)。真 pluginStore + 真 control / data / dataCheck,
 * 原插件换版用 reloadOne(同一次运行里换)或「重启」(内存清空、只留本机记录、再 loadExternal)。钉:
 *  ① 数据格式变了:原插件换版、拓展读过的字段没了 → 只停这个拓展的 data.read(reason data-changed,不当空),它别的挂接照跑;
 *     设置页整体状态 data-changed;没确认就「重启」照样停;点「仍然启用」→ 放开,基线推到这一版;退回放行过的那一版自动放开;
 *     熔断停住的退回旧版照样停着,要「重新启用」;非本机做的拓展、版本没变 → 不判。
 *  ② 汇总信:换版的这一轮(上次体检记下的原插件版本和此刻不同)落定之后合成一封、只主窗、每次启动最多一封、跨原插件合在一封;
 *     等 async setup、数据核对的探测回来才写;汇总里说过的,第 1 期那封按原插件的信不再单发;发不出去这次运行不再试,下次启动再发;
 *     同一个换版下次启动不再发;换版没写进 upgrades 之前不覆盖上次体检(写不进去 → 下次体检再试);upgrades 读不出来先另存原文。
 *  ③ 别的状态输入:可有可无的挂接(代码那扇门 `{ optional: true }`、清单那扇门 `optional: true`)没了 → 少一处,不停整个拓展;
 *     原插件清单读不出来(开发副本那一路 manifestUnreadable)→ 读不到。
 * 负对照(12-08 实跑):noteCheckups 写 upgrades 失败也照样覆盖上次体检 → ②「写不进 upgrades」那条红;
 *  sendSummary 不等探测回来 → ②「等探测」那条红(字段比对的负对照见 dataCheck.test.ts)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'
import type { PluginAddonBase } from './types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  data: new Map<string, string>(),
  inbox: [] as { sender: string; title: string; body: string }[],
  failInbox: false,
  /** 发信的请求连上了、回包一直不来(R3 P1-6):挂着的那几下记在 pending 里,测试让它晚到成功(这时才进收件箱)/ 失败。 */
  hangInbox: false,
  /** 引擎已经写进去、回包晚到(F2 返修第二轮):信当场进收件箱,回包挂在 pending 里。 */
  lateInbox: false,
  /** 只挂一下:挂过一下就把 hangInbox / lateInbox 关掉,后面的照常。 */
  holdOnce: false,
  pending: [] as { ok: () => void; fail: () => void }[],
  /** 发信试了几次(成功、失败都算)。 */
  posts: 0,
  keys: [] as (string | undefined)[],
  peeks: 0,
  /** peekPluginData 挂起(测「等探测回来」):放行时调 release。 */
  holdPeek: null as null | { release: () => void; wait: Promise<void> },
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null, writeTextFile: async () => {},
    readPluginData: async (id: string) => env.data.get(id) ?? null,
    peekPluginData: async (id: string, addonId?: string) => { if (!addonId) throw new Error('addon-data-denied: no-addon'); env.peeks++; if (env.holdPeek) await env.holdPeek.wait; return env.data.get(id) ?? null },
    writePluginData: async () => {},
  },
}))
vi.mock('../../../services/backendService', async (importOriginal) => ({
  ...await importOriginal<object>(),
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string; idempotencyKey?: string }) => {
    env.posts++
    env.keys.push(m.idempotencyKey)
    const letter = { sender: m.sender_id ?? '', title: m.title, body: m.body ?? '' }
    if (env.hangInbox || env.lateInbox) {
      const late = env.lateInbox
      if (late) env.inbox.push(letter)
      if (env.holdOnce) { env.hangInbox = false; env.lateInbox = false }
      return new Promise((res, rej) => { env.pending.push({ ok: () => { if (!late) env.inbox.push(letter); res({ id: 'm' }) }, fail: () => rej(new Error('offline')) }) })
    }
    if (env.failInbox) throw new Error('offline')
    env.inbox.push(letter)
    return { id: 'm' }
  }),
}))
vi.mock('../../../stores/notificationStore', async (importOriginal) => ({
  ...await importOriginal<object>(),
  notifyApp: vi.fn(() => 'n'),
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { runAddonStep, resetAddonFaultsForTest } = await import('./attribution')
const { resetAddonDataForTest } = await import('./data')
const { ADDON_DATA_PREFIX, addonDataBaseline } = await import('./dataCheck')
const { addonLastCheckup } = await import('./surface')
const control = await import('./control')
const { setTanguProbe } = await import('../tanguSeam')

type G = { __ctx: Record<string, PluginContext & { base: PluginAddonBase }>; __after: string[]; __gate: Promise<void> | null }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const keep = (id: string): string => `globalThis.__ctx[${JSON.stringify(id)}] = ctx`
/** 原插件:代码带上版本号(代码一样的换版宿主不重起它);`cmds` = 这一版登记的命令。 */
const BASE = (id: string, version: string, cmds: string[] = ['export', 'start-review'], over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, `// ${version}
  ${keep(id)}
  ${cmds.map((c) => `ctx.registerCommand({ id: ${JSON.stringify(c)}, title: ${JSON.stringify(c)}, run: () => 'ok' })`).join('\n')}`,
  { version, syncData: true, ...over })
/** 拓展(本机做的开发副本 = 第 1 期唯一读得到原插件 JSON 的那类):在 export 后面接一步;`extra` 是额外的代码。 */
const ADDON = (id: string, base: string, extra = '', over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(id, `${keep(id)}
  ctx.base.commands.after('export', () => { globalThis.__after.push(${JSON.stringify(id)}) })
  ${extra}`, { apiVersion: 2, version: '0.1.0', extends: [{ id: base }], dev: true, ...over })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick() }
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** 等到条件成立(最多 timeout 毫秒);到点还不成立就照样往下走,由后面的 expect 报红。 */
const until = async (fn: () => boolean, timeout = 3000): Promise<void> => { const end = Date.now() + timeout; while (!fn() && Date.now() < end) await wait(10) }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!
const state = (id: string) => control.addonStatus(plugin(id)).state
const read = () => (g.__ctx.anki.base!.data.read() as Promise<{ settings: { limit?: number } } | null>)
const reason = async (p: Promise<unknown>): Promise<string> => p.then(() => 'resolved', (e: { code?: string; reason?: string }) => (e.code === 'addon-data-denied' ? `denied:${e.reason}` : e.code ?? String(e)))
const runExport = async () => { await st().commands.find((o) => o.pluginId === 'flashcards' && o.item.id === 'export')!.item.run(); await settle(2) }
const OLD = JSON.stringify({ settings: { limit: 20 }, deck: { name: 'S' } })
const NEW = JSON.stringify({ settings: { dailyLimit: 20 }, deck: { name: 'S' } })

/** 「重启」:拆掉所有插件,只留本机记录(拓展的几份、读过的字段),内存里的全清掉,再起一次。 */
async function relaunch(sources: ExternalPluginSource[], opts: { summary?: 'open' | 'done'; inboxRetryMs?: number; inboxTimeoutMs?: number } = {}): Promise<void> {
  await settle(2) // 读过的字段落盘(setTimeout 0)
  const kept = Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.') || k.startsWith('amadeus.addon.dataFields.'))
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  for (const [k, v] of kept) localStorage.setItem(k, v)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  resetAddonDataForTest()
  resetAddonFaultsForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0, ...opts })
  g.__ctx = {}
  env.sources = sources
  await st().loadExternal()
  await settle()
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.keys = []; env.data.clear(); env.inbox = []; env.failInbox = false; env.hangInbox = false; env.lateInbox = false; env.holdOnce = false; env.pending = []; env.posts = 0; env.holdPeek = null; env.peeks = 0
  g.__ctx = {}; g.__after = []; g.__gate = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  control.resetAddonControlForTest({ summarySettleMs: 0 })
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonDataForTest()
  control.resetAddonControlForTest()
  history.replaceState(null, '', '/')
})

/** 1.4.2 起来、拓展读一次(记下 settings.limit)、体检记下上次体检。 */
async function startOn142(): Promise<void> {
  env.data.set('flashcards', OLD)
  env.sources = [BASE('flashcards', '1.4.2'), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
  await st().loadExternal()
  await settle()
  expect((await read())?.settings.limit).toBe(20)
  await settle()
  expect(addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.4.2', state: 'running' } })
  expect(addonDataBaseline('anki')).toMatchObject({ kind: 'ok', value: { allowed: '1.4.2' } })
}

describe('① 数据格式变了 · 等你确认', () => {
  it('换版后读过的字段没了 → 只停 data.read(data-changed),别的挂接照跑;汇总信写着;点「仍然启用」放开', async () => {
    await startOn142()
    env.data.set('flashcards', NEW)
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(10)
    expect(state('anki')).toBe('data-changed')
    expect(control.addonStatus(plugin('anki')).dataChanges).toEqual([{ path: '$.settings.limit', was: 'number', now: 'missing' }])
    expect(await reason(read())).toBe('denied:data-changed')
    await runExport()
    expect(g.__after).toEqual(['anki']) // 别的挂接照跑
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0]).toMatchObject({ sender: 'plugin:flashcards', title: 'flashcards 换到 1.5.0 后，核对了上面的拓展' })
    expect(env.inbox[0].body).toContain('flashcards 从 1.4.2 换到 1.5.0：1 个读的数据格式变了，等你确认（「Anki 同步」）。')
    // 汇总说过了:第 1 期那封按原插件的信不再单发同一个结果
    control.runAddonCheckup(); await settle()
    expect(env.inbox).toHaveLength(1)
    // 没确认就「重启」:照样停
    await relaunch([BASE('flashcards', '1.5.0'), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })])
    expect(state('anki')).toBe('data-changed')
    expect(await reason(read())).toBe('denied:data-changed')
    expect(env.inbox).toHaveLength(1) // 同一个换版下次启动不再发
    // 仍然启用
    expect(control.confirmAddonDataChange(plugin('anki'))).toBe(true)
    await settle()
    expect(state('anki')).toBe('running')
    expect(await read()).toEqual({ settings: { dailyLimit: 20 }, deck: { name: 'S' } })
    expect(addonDataBaseline('anki')).toMatchObject({ kind: 'ok', value: { allowed: '1.5.0' } })
    expect(addonDataBaseline('anki').kind === 'ok' && addonDataBaseline('anki')).not.toHaveProperty('value.pending')
  })

  it('停着的这一版文件暂时没了:照样拒(data-changed),不交出「没存过」', async () => {
    await startOn142()
    env.data.set('flashcards', NEW)
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(10)
    expect(state('anki')).toBe('data-changed')
    env.data.delete('flashcards')
    expect(await reason(read())).toBe('denied:data-changed')
  })

  it('汇总说过「没对上 + 数据格式变了」,用户对其中一个点了「仍然启用」:剩下那条不是新结论,不再单发第 1 期那封', async () => {
    env.data.set('flashcards', OLD)
    env.sources = [BASE('flashcards', '1.4.2'), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' }),
      ADDON('backup', 'flashcards', `ctx.base.commands.after('start-review', () => {})`, { name: '备份' })]
    await st().loadExternal(); await settle()
    expect((await read())?.settings.limit).toBe(20)
    await settle()
    env.data.set('flashcards', NEW)
    env.sources = [BASE('flashcards', '1.5.0', ['export']), ...env.sources.slice(1)]
    await st().reloadOne('flashcards'); await settle(12)
    expect([state('anki'), state('backup')]).toEqual(['data-changed', 'mismatch'])
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个没对上，已暂停（「备份」）')
    expect(control.confirmAddonDataChange(plugin('anki'))).toBe(true)
    await settle(10)
    expect(state('anki')).toBe('running')
    expect(env.inbox).toHaveLength(1)
  })

  it('退回放行过的那一版 → 自动放开;再换回新版照样停(没确认过)', async () => {
    await startOn142()
    env.data.set('flashcards', NEW)
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(10)
    expect(state('anki')).toBe('data-changed')
    env.data.set('flashcards', OLD)
    env.sources = [BASE('flashcards', '1.4.2'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(10)
    expect(state('anki')).toBe('running')
    expect((await read())?.settings.limit).toBe(20)
    env.data.set('flashcards', NEW)
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(10)
    expect(state('anki')).toBe('data-changed')
  })

  it('熔断停住的退回旧版照样停着,要「重新启用」', async () => {
    await startOn142()
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle()
    const ref = { addonId: 'anki', alive: () => st().activeIds.includes('anki') }
    // 开发副本不熔断:换成安装版(不是本机做的)再数错
    env.sources = [env.sources[0], ADDON('anki', 'flashcards', '', { dev: false })]
    await st().loadExternal(); await settle()
    for (let i = 0; i < 3; i++) await runAddonStep(ref, async () => { throw new Error('boom') }).catch(() => {})
    await settle()
    expect(state('anki')).toBe('faulted')
    env.sources = [BASE('flashcards', '1.4.2'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle()
    expect(state('anki')).toBe('faulted')
    control.reenableAddon('anki')
    await settle()
    expect(state('anki')).toBe('running')
  })

  it('setup 里就读数据、被停住 → 加载失败;那一行照样给「仍然启用」,点了重跑 setup、跑起来', async () => {
    const READS_IN_SETUP = ADDON('anki', 'flashcards', `return ctx.base.data.read().then((d) => { globalThis.__after.push('read:' + d.settings.limit) })`, { name: 'Anki 同步' })
    env.data.set('flashcards', OLD)
    env.sources = [BASE('flashcards', '1.4.2'), READS_IN_SETUP]
    await st().loadExternal(); await settle()
    expect(g.__after).toContain('read:20')
    env.data.set('flashcards', NEW)
    await relaunch([BASE('flashcards', '1.5.0'), READS_IN_SETUP])
    await settle(10)
    expect(state('anki')).toBe('failed')
    expect(control.addonStatus(plugin('anki')).dataChanges).toEqual([{ path: '$.settings.limit', was: 'number', now: 'missing' }])
    g.__after = []
    expect(control.confirmAddonDataChange(plugin('anki'))).toBe(true)
    await settle(10)
    expect(state('anki')).toBe('running')
    expect(g.__after).toEqual(['read:undefined'])
  })

  it('探出「不知道」(文件没了)只探一次:不反复读盘,汇总照常发出', async () => {
    await startOn142()
    env.data.delete('flashcards')
    env.peeks = 0
    env.sources = [BASE('flashcards', '1.5.0'), env.sources[1]]
    await st().reloadOne('flashcards')
    await settle(20)
    expect(env.peeks).toBe(1)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）')
    expect(state('anki')).toBe('running')
  })

  it('版本没变不判(形状变了也照读);不是本机做的拓展读不到 JSON,也就不判', async () => {
    await startOn142()
    env.data.set('flashcards', NEW)
    expect(await read()).toEqual({ settings: { dailyLimit: 20 }, deck: { name: 'S' } })
    expect(state('anki')).toBe('running')
    env.sources = [BASE('flashcards', '1.5.0'), ADDON('anki', 'flashcards', '', { dev: false })]
    await st().loadExternal()
    await settle(10)
    expect(await reason(read())).toBe('denied:not-local')
    expect(state('anki')).toBe('running')
  })
})

describe('② 汇总信', () => {
  const TWO = (fc: string, cal: string) => [
    BASE('flashcards', fc), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' }),
    BASE('calendar', cal, ['export']), ADDON('lunar', 'calendar', '', { name: '农历' }),
  ]

  it('两个原插件在同一次启动里都换了版 → 合成一封(不挂哪个插件的名),每次启动最多一封;同一个换版下次启动不再发', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    expect(env.inbox).toHaveLength(0) // 第一次见:没有上次体检,不算换版
    await relaunch(TWO('1.1.0', '0.4.0'))
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].sender).toBe('')
    expect(env.inbox[0].title).toBe('2 个插件换了版本，核对了上面的拓展')
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0：1 个照常（「Anki 同步」）。')
    expect(env.inbox[0].body).toContain('calendar 从 0.3.0 换到 0.4.0：1 个照常（「农历」）。')
    expect(JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!)).toEqual({ v: 1, items: {} })
    // 同一次运行里又换一版:汇总这次启动发过了,不再发第二封(照常的不发第 1 期那封)
    env.sources = [BASE('flashcards', '1.2.0'), ...env.sources.slice(1)]
    await st().reloadOne('flashcards'); await settle(10)
    expect(env.inbox).toHaveLength(1)
    // 下次启动(版本没再变)不再发
    await relaunch(TWO('1.2.0', '0.4.0'))
    expect(env.inbox).toHaveLength(1)
  })

  it('等 async setup 落定才写;非主窗不记、不发', async () => {
    const GATED = (v: string) => [BASE('flashcards', v), ADDON('anki', 'flashcards', 'if (globalThis.__gate) return globalThis.__gate', { name: 'Anki 同步' })]
    env.sources = GATED('1.0.0')
    await st().loadExternal(); await settle()
    let release!: () => void
    g.__gate = new Promise<void>((r) => { release = r })
    await relaunch(GATED('1.1.0'))
    expect(env.inbox).toHaveLength(0)
    release(); g.__gate = null
    await settle(10)
    expect(env.inbox).toHaveLength(1)
    // 非主窗:换版也不记 upgrades、不发
    history.replaceState(null, '', '?window=floating')
    await relaunch(GATED('1.2.0'))
    await settle(10)
    expect(env.inbox).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!)).toEqual({ v: 1, items: {} })
  })

  it('等数据核对的探测回来才写:信里是判过之后的状态', async () => {
    await startOn142()
    env.data.set('flashcards', NEW)
    let release!: () => void
    env.holdPeek = { release: () => release(), wait: new Promise<void>((r) => { release = r }) }
    await relaunch([BASE('flashcards', '1.5.0'), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })])
    await settle(10)
    expect(env.inbox).toHaveLength(0)
    env.holdPeek.release(); env.holdPeek = null
    await settle(10)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个读的数据格式变了，等你确认（「Anki 同步」）')
  })

  // 12-11 走查:启动后汇总信那一下引擎还没起来,发失败后这次运行不再试、下次启动又一样 —— 信永远不来(见 control.ts 文件头「补发」)
  const pendingItems = (): string[] => Object.keys(JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!).items)

  it.each(['summary', 'checkup'] as const)('idempotency: %s reuses the persisted key after a timeout and a restart', async (kind) => {
    const summary = kind === 'summary' ? 'open' : 'done'
    const plugins = (version: string) => [BASE('flashcards', version, ['start-review']), ADDON('anki', 'flashcards')]
    await relaunch([BASE('flashcards', '1.0.0'), ADDON('anki', 'flashcards')])
    env.lateInbox = true // 引擎已写入，首发超时后补发，补发回包也丢失
    await relaunch(plugins('1.1.0'), { summary, inboxRetryMs: 10, inboxTimeoutMs: 10 })
    await until(() => env.pending.length === 1)
    await wait(35)
    expect(env.posts).toBe(1)
    env.pending[0].fail()
    await until(() => env.pending.length === 2)
    const saved = Object.values({ ...localStorage }).join(' ')
    env.lateInbox = false
    await relaunch(plugins('1.1.0'), { summary })
    await until(() => env.posts >= 3)
    const key = env.keys[0]
    expect(key).toMatch(/^[a-zA-Z0-9_.:-]{1,128}$/)
    expect(saved).toContain(key)
    expect(env.keys).toEqual([key, key, key])
    await relaunch(plugins('1.2.0'), { summary })
    expect(env.keys).toHaveLength(4)
    expect(env.keys[3]).not.toBe(key)
  })

  it('idempotency: a new mismatch must not be acknowledged by replaying the earlier all-clear', async () => {
    await relaunch(TWO('1.0.0', '0.3.0'))
    env.lateInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'))
    expect(env.inbox[0].body).toContain('1 个照常')
    env.lateInbox = false
    await relaunch([BASE('flashcards', '1.1.0', []), ADDON('anki', 'flashcards')])
    expect(env.inbox[1].body).toContain('1 个没对上')
    expect(env.keys[1]).not.toBe(env.keys[0])
  })

  it('idempotency: a failed setup is a new summary even without a hook mismatch', async () => {
    await relaunch(TWO('1.0.0', '0.3.0'))
    env.lateInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'))
    env.lateInbox = false
    await relaunch([BASE('flashcards', '1.1.0'), ADDON('anki', 'flashcards', 'throw new Error("setup failed")')])
    expect(env.inbox[0].body).toContain('1 个照常')
    expect(env.inbox[1].body).toContain('1 个没在跑')
    expect(env.keys[1]).not.toBe(env.keys[0])
  })

  it('idempotency: returning to an unacknowledged summary reuses its key after an intervening result', async () => {
    await relaunch(TWO('1.0.0', '0.3.0'))
    env.lateInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'))
    await relaunch([BASE('flashcards', '1.1.0', []), ADDON('anki', 'flashcards')])
    env.lateInbox = false
    await relaunch(TWO('1.1.0', '0.3.0'))
    expect(env.keys).toHaveLength(3)
    expect(env.keys[1]).not.toBe(env.keys[0])
    expect(env.keys[2]).toBe(env.keys[0])
  })

  it('idempotency: a later upgrade back to the same versions starts a new round', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.0.0', '1.1.0']) await relaunch(TWO(version, '0.3.0'))
    expect(env.keys).toHaveLength(3)
    expect(new Set(env.keys).size).toBe(3)
  })

  it('发不出去(引擎还没起来):同一次运行里按退避补发,只发一封;发成功才清待发,再核、再启动都不重发', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    env.failInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
    expect(env.inbox).toHaveLength(0)
    expect(pendingItems()).toEqual(['anki'])
    // 退避着再试:还发不出去 → 待发照旧留着
    const first = env.posts
    await until(() => env.posts >= first + 2)
    expect(env.posts).toBeGreaterThanOrEqual(first + 2)
    expect(env.inbox).toHaveLength(0)
    expect(pendingItems()).toEqual(['anki'])
    // 引擎起来了:下一次补发成功,只一封,待发清掉
    env.failInbox = false
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
    expect(pendingItems()).toEqual([])
    const after = env.posts
    await wait(200)
    control.runAddonCheckup(); await settle(10)
    expect(env.posts).toBe(after) // 发成功之后不再敲
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
    await wait(100)
    expect(env.inbox).toHaveLength(1)
  })

  it('整次运行都发不出去:待发留着,没到点的对齐不去敲;下次启动第一下又失败也在那次运行里补上,只一封', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    env.failInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 60_000 })
    const tried = env.posts
    expect(tried).toBeGreaterThanOrEqual(1)
    for (let i = 0; i < 3; i++) { control.runAddonCheckup(); await settle(4) }
    expect(env.posts).toBe(tried)
    expect(pendingItems()).toEqual(['anki'])
    // 下次启动:引擎照样晚起(第一下又失败),这次运行里补上
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
    expect(env.inbox).toHaveLength(0)
    expect(pendingItems()).toEqual(['anki'])
    env.failInbox = false
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
    expect(pendingItems()).toEqual([])
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
    await wait(100)
    expect(env.inbox).toHaveLength(1)
  })

  it('补发等过了 20 秒的让位上限,第 1 期那封也不抢先:总共恰好一封,是汇总;之后同一结果不再单发', async () => {
    const ONE = (v: string, cmds?: string[]) => [BASE('flashcards', v, cmds), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    env.sources = ONE('1.0.0')
    await st().loadExternal(); await settle()
    env.failInbox = true
    await relaunch(ONE('1.1.0', ['start-review']), { inboxRetryMs: 1500 }) // 必需的 export 没了 → 没对上(补发留足余量:先核完「还没发」再到点)
    expect(state('anki')).toBe('mismatch')
    expect(env.inbox).toHaveLength(0)
    // 引擎起来了,而且已经过了让位上限;补发还没到点时又核了一遍
    const real = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + 25_000)
    try {
      env.failInbox = false
      control.runAddonCheckup(); await settle(10)
      expect(env.inbox).toHaveLength(0)
      await until(() => env.inbox.length > 0)
      await wait(100)
      control.runAddonCheckup(); await settle(10)
      expect(env.inbox).toHaveLength(1)
      expect(env.inbox[0].title).toBe('flashcards 换到 1.1.0 后，核对了上面的拓展')
    } finally { clock.mockRestore() }
  })

  it('收件箱 POST 连上了、回包一直不来(R3 P1-6 → F2 返修第二轮):过了期限也不补发同一封;挂着的那一下最后失败了才补发,补发那一刻重新合成,发成功才清待发,只一封', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    env.hangInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20, inboxTimeoutMs: 60 })
    await until(() => env.posts >= 1)
    await wait(300) // 过了好几轮期限、补发间隔
    expect(env.posts).toBe(1) // 原请求还没落定:不重发
    expect(env.inbox).toHaveLength(0)
    expect(pendingItems()).toEqual(['anki'])
    env.hangInbox = false
    env.pending[0].fail() // 挂着的那一下最后失败了 → 这才进补发
    await until(() => env.inbox.length > 0)
    await wait(100)
    expect(env.posts).toBe(2)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
    expect(pendingItems()).toEqual([])
  })

  it('第 1 期那封(按原插件)也一样:挂住不回过了期限也不补发;最后失败了才补发,补发送到,只一封', async () => {
    const ONE = (v: string, cmds?: string[]) => [BASE('flashcards', v, cmds), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    env.sources = ONE('1.0.0')
    await st().loadExternal(); await settle()
    env.hangInbox = true
    await relaunch(ONE('1.1.0', ['start-review']), { summary: 'done', inboxRetryMs: 20, inboxTimeoutMs: 60 }) // 必需的 export 没了 → 没对上
    expect(state('anki')).toBe('mismatch')
    await until(() => env.posts >= 1)
    await wait(300)
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(0)
    env.hangInbox = false
    env.pending[0].fail()
    await until(() => env.inbox.length > 0)
    await wait(100)
    expect(env.posts).toBe(2)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].title).toBe('flashcards：有拓展对不上')
  })

  it('汇总信:引擎已经写进去、回包晚到(过了期限)→ 不补发,收件箱只有 1 封;回包到了才算发过、清待发(F2 返修第二轮,Codex 复现出 3 封)', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    env.lateInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20, inboxTimeoutMs: 60 })
    await until(() => env.posts >= 1)
    await wait(300)
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(1)
    expect(pendingItems()).toEqual(['anki']) // 回包还没到:不清
    env.pending[0].ok()
    await until(() => pendingItems().length === 0)
    await wait(100)
    expect(pendingItems()).toEqual([])
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(1)
  })

  it('第 1 期那封:引擎已经写进去、回包晚到 → 不补发,只有 1 封;回包到了记下发过,之后不再发', async () => {
    const ONE = (v: string, cmds?: string[]) => [BASE('flashcards', v, cmds), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    env.sources = ONE('1.0.0')
    await st().loadExternal(); await settle()
    env.lateInbox = true
    await relaunch(ONE('1.1.0', ['start-review']), { summary: 'done', inboxRetryMs: 20, inboxTimeoutMs: 60 })
    expect(state('anki')).toBe('mismatch')
    await until(() => env.posts >= 1)
    await wait(300)
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(1)
    env.pending[0].ok()
    await wait(50)
    control.runAddonCheckup(); await settle(10)
    await wait(100)
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].title).toBe('flashcards：有拓展对不上')
  })

  it('汇总信挂住过了期限(G-ui ⑭a):不补发它;它说到的原插件,第 1 期那封接着让位 —— 回包到了算说过,收件箱只有 1 封', async () => {
    const ONE = (v: string, cmds?: string[]) => [BASE('flashcards', v, cmds), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    env.sources = ONE('1.0.0')
    await st().loadExternal(); await settle()
    env.hangInbox = true; env.holdOnce = true // 只挂汇总信那一下
    await relaunch(ONE('1.1.0', ['start-review']), { inboxRetryMs: 20, inboxTimeoutMs: 60 })
    expect(state('anki')).toBe('mismatch')
    await until(() => env.posts >= 1)
    await wait(300) // 期限(60 ms)早过了
    control.runAddonCheckup(); await settle(10)
    expect(env.posts).toBe(1) // 负对照(F2 返修第二轮的做法):过了期限放开第 1 期那封 → 2 封(汇总回包到了收件箱里就是两封说同一件事)
    expect(env.inbox).toHaveLength(0)
    env.pending[0].ok()
    await until(() => env.inbox.length > 0)
    await wait(100)
    control.runAddonCheckup(); await settle(10)
    expect(env.posts).toBe(1)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
  })

  it('汇总信挂住过了期限、最后失败了(G-ui ⑭a):按退避补发汇总(重新合成),第 1 期那封仍不单发', async () => {
    const ONE = (v: string, cmds?: string[]) => [BASE('flashcards', v, cmds), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    env.sources = ONE('1.0.0')
    await st().loadExternal(); await settle()
    env.hangInbox = true; env.holdOnce = true
    await relaunch(ONE('1.1.0', ['start-review']), { inboxRetryMs: 20, inboxTimeoutMs: 60 })
    await until(() => env.posts >= 1)
    await wait(200)
    expect(env.posts).toBe(1)
    env.pending[0].fail()
    await until(() => env.inbox.length > 0)
    await wait(150)
    control.runAddonCheckup(); await settle(10)
    expect(env.posts).toBe(2)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
  })

  it('补发时待发读不出来 = 不知道:不当成没有、不清、不发,接着等;读得出来后照发', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    env.failInbox = true
    await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
    const raw = localStorage.getItem(control.ADDON_UPGRADES_KEY)
    const get = localStorage.getItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'getItem').mockImplementation((k: string) => {
      if (k === control.ADDON_UPGRADES_KEY) throw new Error('storage unavailable')
      return get(k)
    })
    env.failInbox = false
    await wait(300)
    expect(env.inbox).toHaveLength(0)
    spy.mockRestore()
    expect(localStorage.getItem(control.ADDON_UPGRADES_KEY)).toBe(raw)
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
    expect(pendingItems()).toEqual([])
  })

  it('引擎连上的那一刻(就绪边沿)立刻补发,不等退避;开关关着不订阅、不发', async () => {
    const ready: (() => void)[] = []
    const subscribeReady = vi.fn((cb: () => void) => { ready.push(cb); return () => { const i = ready.indexOf(cb); if (i >= 0) ready.splice(i, 1) } })
    setTanguProbe({ activeModel: () => null, models: () => [], activeSpace: () => null, subscribe: () => () => {}, subscribeReady })
    try {
      env.sources = TWO('1.0.0', '0.3.0')
      await st().loadExternal(); await settle()
      env.failInbox = true
      await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 60_000 })
      expect(env.inbox).toHaveLength(0)
      env.failInbox = false
      for (const cb of [...ready]) cb()
      await settle(10)
      expect(env.inbox).toHaveLength(1)
      expect(pendingItems()).toEqual([])
      // 开关关着:同样的换版、发信失败 —— 一个订阅不挂、一封不发、一个 key 不写
      setAddonsEnabledForTest(false)
      subscribeReady.mockClear()
      localStorage.clear()
      env.posts = 0; env.inbox = []; env.failInbox = true
      await relaunch(TWO('1.0.0', '0.3.0'), { inboxRetryMs: 20 })
      await relaunch(TWO('1.1.0', '0.3.0'), { inboxRetryMs: 20 })
      await wait(100)
      expect(subscribeReady).not.toHaveBeenCalled()
      expect(env.posts).toBe(0)
      expect(Object.keys({ ...localStorage }).filter((k) => k.startsWith('forsion.pluginAddons.'))).toEqual([])
    } finally { setTanguProbe(null) }
  })

  it('换版写不进 upgrades → 不覆盖上次体检(下次体检再试);upgrades 读不出来先另存原文再写', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    const set = localStorage.setItem.bind(localStorage)
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k === control.ADDON_UPGRADES_KEY) throw new Error('quota')
      return set(k, v)
    })
    await relaunch(TWO('1.1.0', '0.3.0'))
    expect(addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.0.0' } })
    expect(env.inbox).toHaveLength(0)
    spy.mockRestore()
    localStorage.setItem(control.ADDON_UPGRADES_KEY, '{broken')
    control.runAddonCheckup(); await settle(10)
    expect(addonLastCheckup('anki')).toMatchObject({ kind: 'ok', value: { baseVersion: '1.1.0' } })
    expect(Object.entries({ ...localStorage }).filter(([k]) => k.startsWith(`${control.ADDON_UPGRADES_KEY}.unreadable.`)).map(([, v]) => v)).toEqual(['{broken'])
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('flashcards 从 1.0.0 换到 1.1.0')
  })

  it('发信记号有一条坏的:不悄悄丢掉,写之前整份另存原文', async () => {
    env.sources = TWO('1.0.0', '0.3.0')
    await st().loadExternal(); await settle()
    const bad = JSON.stringify({ calendar: { version: '0.3.0', sent: ['x', 7] } })
    localStorage.setItem('forsion.pluginAddons.notified', bad)
    // 换版 + 没对上(必需的命令没了)→ 汇总发出、记「发过」时整份另存
    await relaunch([BASE('flashcards', '1.1.0', ['start-review']), ...TWO('1.1.0', '0.3.0').slice(1)])
    expect(env.inbox).toHaveLength(1)
    expect(Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.notified.unreadable.')).map(([, v]) => v)).toEqual([bad])
  })

  it('这次启动的汇总已经发过(或没换版)时,换版走第 1 期按原插件的那封:没对上照发', async () => {
    env.sources = [BASE('flashcards', '1.0.0'), ADDON('anki', 'flashcards', '', { name: 'Anki 同步' })]
    await st().loadExternal(); await settle()
    control.resetAddonControlForTest({ summary: 'done', summarySettleMs: 0 })
    st().disable('anki'); st().enable('anki'); await settle()
    env.sources = [BASE('flashcards', '1.1.0', ['start-review']), env.sources[1]]
    await st().reloadOne('flashcards'); await settle(10)
    expect(state('anki')).toBe('mismatch')
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].title).toBe('flashcards：有拓展对不上')
  })
})

describe('③ 别的状态输入', () => {
  it('可有可无的挂接没了 → 少一处(代码那扇门 / 清单那扇门),不停整个拓展;必需的没了 → 没对上', async () => {
    env.sources = [
      BASE('flashcards', '1.0.0'),
      ADDON('code-door', 'flashcards', `ctx.base.commands.overlay('start-review', { title: 'Begin' }, { optional: true })`),
      ADDON('manifest-door', 'flashcards', '', { overlay: { commands: { 'start-review': { title: 'Begin', optional: true } } } }),
      ADDON('required', 'flashcards', `ctx.base.commands.overlay('start-review', { title: 'Begin' })`),
    ]
    await st().loadExternal(); await settle()
    expect(['code-door', 'manifest-door', 'required'].map(state)).toEqual(['running', 'running', 'running'])
    env.sources = [BASE('flashcards', '1.1.0', ['export']), ...env.sources.slice(1)]
    await st().reloadOne('flashcards'); await settle(10)
    expect(['code-door', 'manifest-door', 'required'].map(state)).toEqual(['partial', 'partial', 'mismatch'])
    await runExport()
    expect(g.__after.sort()).toEqual(['code-door', 'manifest-door']) // 少一处的照跑,没对上的其余挂接停着
  })

  it('原插件清单读不出来(manifestUnreadable)→ 读不到,不当成没在跑', async () => {
    env.sources = [BASE('flashcards', '1.0.0', ['export'], { manifestUnreadable: true }), ADDON('anki', 'flashcards')]
    await st().loadExternal(); await settle()
    expect(state('anki')).toBe('unreadable')
  })
})

// 只为让 ADDON_DATA_PREFIX 的引用不被当成没用的导入:基线那把 key 的拼法在这里也钉一下
it('基线记在 forsion.pluginAddons.data.v1.<拓展>', async () => {
  await startOn142()
  expect(localStorage.getItem(`${ADDON_DATA_PREFIX}anki`)).toContain('"allowed":"1.4.2"')
})

describe('declared points and command replacements after installation', () => {
  const menu = { name: 'tools', kind: 'menu' as const }
  const base = (version: string, extensionPoints?: ExternalPluginSource['extensionPoints']) =>
    BASE('notes', version, ['export'], { extensionPoints })
  const add = (optional = false) => ADDON('extra', 'notes',
    `ctx.base.point('tools').add({ id: 'copy', label: 'Copy', run() {} }, { optional: ${optional} })`)
  beforeEach(() => {
    window.tangu = { pluginAddonPointsEnabled: () => true, pluginAddonReplaceEnabled: () => true } as typeof window.tangu
  })
  afterEach(() => { delete window.tangu })

  it('reports an unopened menu, detects a manual overwrite, and only resumes on a matching declaration', async () => {
    await relaunch([base('1', [menu]), add()])
    expect(state('extra')).toBe('not-shown')
    await relaunch([base('2', []), add()])
    expect(state('extra')).toBe('mismatch')
    expect(control.addonHookStates('extra').map(h => h.status)).toEqual(['paused', 'mismatch'])
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('稳定位置「tools」被新版撤了，影响 1 个拓展')
    await relaunch([base('2', []), add()])
    expect(state('extra')).toBe('mismatch')
    expect(env.inbox).toHaveLength(1)
    await relaunch([base('1', [menu]), add()])
    expect(state('extra')).toBe('not-shown')
  })
  it('keeps the other side of an adapter running on a kind change', async () => {
    const adapter = src('bridge', `
      ctx.bases.notes.point('tools').add({ id: 'copy', label: 'Copy', run() {} })
      ctx.bases.work.commands.after('export', () => {})
    `, { apiVersion: 2, extends: [{ id: 'notes' }, { id: 'work' }] })
    const work = BASE('work', '1')
    await relaunch([base('1', [menu]), work, adapter])
    await relaunch([base('2', [{ name: menu.name, kind: 'collection' }]), work, adapter])
    expect(state('bridge')).toBe('partial')
    expect(control.addonStatus(plugin('bridge'), 'notes').state).toBe('mismatch')
    expect(control.addonStatus(plugin('bridge'), 'work').state).toBe('running')
  })
  it('reports removed points on both upgraded bases but counts the adapter only once', async () => {
    const adapter = src('bridge', `
      ctx.bases.notes.point('tools').add({ id: 'copy', label: 'Copy', run() {} })
      ctx.bases.work.point('edit').add({ id: 'paste', label: 'Paste', run() {} })
    `, { apiVersion: 2, extends: [{ id: 'notes' }, { id: 'work' }] })
    const work = (v: string) => BASE('work', v, [], { extensionPoints: v === '1' ? [{ ...menu, name: 'edit' }] : [] })
    await relaunch([base('1', [menu]), work('1'), adapter])
    await relaunch([base('2', []), work('2'), adapter])
    expect(env.inbox).toHaveLength(1)
    const body = env.inbox[0].body
    expect(body).toContain('稳定位置「tools」被新版撤了，影响 1 个拓展')
    expect(body).toContain('稳定位置「edit」被新版撤了，影响 1 个拓展')
    expect(body.match(/bridge/gi)).toHaveLength(1)
  })
  it('does not infer removal from an omitted declaration, or update records on a broken one', async () => {
    const { ADDON_SURFACE_PREFIX, ADDON_CHECKED_PREFIX } = await import('./surface')
    await relaunch([base('1', [menu]), add()])
    await relaunch([base('2'), add()])
    expect(state('extra')).not.toBe('mismatch')
    const saved = () => [localStorage.getItem(ADDON_SURFACE_PREFIX + 'notes'), localStorage.getItem(ADDON_CHECKED_PREFIX + 'extra')]
    const before = saved()
    await relaunch([{ ...base('3', []), extensionPointProblems: ['invalid'] }, add()])
    expect(state('extra')).toBe('unreadable')
    expect(st().activeIds).not.toContain('extra')
    expect(saved()).toEqual(before)
  })
  it('replaces declarations on a same-version reinstall, pausing only an optional hook', async () => {
    await relaunch([base('1', [menu]), add(true)])
    env.sources = [base('1', []), add(true)]
    await st().loadExternal()
    await settle()
    expect(state('extra')).toBe('partial')
    expect(control.addonHookStates('extra').map(h => h.status)).toEqual(['ok', 'mismatch'])
  })
  it('rejects a changed data version before the provider can return content', async () => {
    const provider = (version: number) => src('notes', `
      ctx.registerCommand({ id: 'export', title: 'Export', run() {} })
      ctx.ext.data('items', () => { globalThis.__after.push('provider'); return [] })
    `, { version: String(version), extensionPoints: [{ name: 'items', kind: 'data', version }] })
    const reader = ADDON('reader', 'notes', "ctx.base.point('items').read().catch(() => {})")
    await relaunch([provider(1), reader])
    expect(g.__after).toEqual(['provider'])
    await relaunch([provider(2), reader])
    expect(state('reader')).toBe('mismatch')
    expect(g.__after).toEqual(['provider'])
  })
  it('checks a replacement after base setup settles, like command hooks', async () => {
    const replace = ADDON('owner', 'notes', "ctx.base.commands.replace('save', () => {})",
      { extends: [{ id: 'notes', uses: { replace: ['save'] } }] })
    await relaunch([BASE('notes', '1', ['export', 'save']), replace])
    expect(state('owner')).toBe('running')
    await relaunch([base('2'), replace])
    expect(control.addonStatus(plugin('owner')).mismatched.required.map(h => h.kind)).toEqual(['replace'])
  })
})

it('keeps command checkups and snapshots with points off and a malformed declaration', async () => {
  const { addonSurface, addonLastCheckup } = await import('./surface')
  const invalid = { extensionPointProblems: ['bad declaration'], extensionPoints: [] }
  const extra = ADDON('extra', 'notes')
  await relaunch([BASE('notes', '1', ['export'], invalid), extra])
  expect(state('extra')).toBe('running')
  expect(addonSurface('notes', '1')).toMatchObject({ kind: 'ok', value: { commands: ['export'] } })
  await relaunch([BASE('notes', '2', [], invalid), extra])
  expect(state('extra')).toBe('mismatch')
  expect(addonLastCheckup('extra')).toMatchObject({ kind: 'ok', value: { baseVersion: '2', state: 'mismatch' } })
  expect(env.inbox).toHaveLength(1)
})
