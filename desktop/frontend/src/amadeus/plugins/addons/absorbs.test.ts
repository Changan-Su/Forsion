// @vitest-environment happy-dom
/**
 * 插件拓展第 3 期 C5「已并入原版」(2026-12-11):原插件这一版的 manifest 写了 absorbs,本机那份拓展没改过 → 宿主停用它。
 * 真 pluginStore + 真 control,主进程那头(addons:absorbs:现读两份 manifest、现算拓展的文件夹摘要)换成一张可控的结论表。
 * 原插件换版用「重启」(内存清空、只留本机记录、再 loadExternal)。钉:
 *  ① 三档:相同 → 停用(不卸、不拨开关;设置页 merged、汇总信「已做进这一版，已停用，可以移除」);不同 → 不动(照常,
 *     只提示「原版这一版已经有类似的功能」);不知道(主进程认不准 / 桥抛错 / 回来的版本对不上)→ 什么都不做。
 *  ② 退回不带 absorbs 的旧版 → 自动恢复;用户自己关的不被恢复;本机改过一个字节(再判 = different)→ 放开;
 *     「仍然启用」按「原插件这一版 + 声明的摘要」放行,重启照样放开。
 *  ③ 汇总信:等判完才写(在问的时候不写成「照常」);重启后不再发第二封、拓展也不先起来再被停;发失败按 #1203 的补发重新合成,
 *     说的还是「已做进这一版」;非主窗不问、只照主窗的结论停。
 *  ④ 适配拓展(叠两个原插件):任一个原插件声明并入、摘要相同 → 停用,写明是哪一个。
 * 负对照(实跑,见 PR):把 hold 里的 merged 那一行撤掉 → ①③④ 红;把「不知道」当成「不同」→ ① 不知道那条红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  inbox: [] as { sender: string; title: string; body: string }[],
  failInbox: false,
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
  postInboxMessage: vi.fn(async (_t: unknown, m: { title: string; body?: string; sender_id?: string }) => {
    if (env.failInbox) throw new Error('offline')
    env.inbox.push({ sender: m.sender_id ?? '', title: m.title, body: m.body ?? '' })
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
const { ADDON_ABSORBED_PREFIX, ADDON_ABSORBED_OK_PREFIX, ADDON_ABSORBS_REASK_LIMIT } = await import('./absorbs')
const control = await import('./control')

type G = { __ups: Record<string, number> }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const up = (id: string): string => `globalThis.__ups[${JSON.stringify(id)}] = (globalThis.__ups[${JSON.stringify(id)}] || 0) + 1`
const BASE = (id: string, version: string, name = id): ExternalPluginSource => src(id, `// ${version}
  ${up(id)}
  ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`, { version, name, dir: id })
/** 商店装的那种拓展:不是开发副本,有安装目录。 */
const ADDON = (id: string, bases: string[], over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => src(id, `${up(id)}
  ${bases.length > 1 ? bases.map((b) => `ctx.bases[${JSON.stringify(b)}].commands.after('export', () => {})`).join('\n') : "ctx.base.commands.after('export', () => {})"}`,
{ apiVersion: 2, version: '0.1.0', extends: bases.map((id) => ({ id })), dir: id, ...over })
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await tick() }
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, timeout = 3000): Promise<void> => { const end = Date.now() + timeout; while (!fn() && Date.now() < end) await wait(10) }
const plugin = (id: string) => st().plugins.find((p) => p.id === id)!
const status = (id: string) => control.addonStatus(plugin(id))
const active = (id: string) => st().activeIds.includes(id)

const SAME = `ft1:${'a'.repeat(64)}`
const OTHER = `ft1:${'b'.repeat(64)}`
/** 主进程那头的结论表:`<原插件目录>|<拓展目录>` → 结论;没写 = none。`hold` 挂起的那几对等手动放行。 */
const verdicts = new Map<string, Record<string, unknown> | 'throw'>()
const calls: string[] = []
let held: { key: string; release: () => void }[] = []
let holdNext = false
function installBridge(): void {
  ;(window as unknown as { tangu: Record<string, unknown> }).tangu = {
    addonsAbsorbs: async (req: { base: string; addon: string }) => {
      const key = `${req.base}|${req.addon}`
      calls.push(key)
      // 主进程是在问的那一刻读文件、算摘要的:结论按问的那一刻定,挂起只是晚回
      const v = verdicts.get(key)
      if (holdNext) await new Promise<void>((r) => { held.push({ key, release: r }) })
      if (v === 'throw') throw new Error('bridge down')
      const version = (dir: string) => env.sources.find((s) => s.dir === dir)?.version ?? ''
      return { baseVersion: version(req.base), addonVersion: version(req.addon), addonPackage: req.addon, verdict: v ?? { kind: 'none' } }
    },
  }
}

async function relaunch(sources: ExternalPluginSource[], opts: { disabled?: string[]; inboxRetryMs?: number; absorbsTimeoutMs?: number; absorbsRetryMs?: number; absorbsReaskMs?: number } = {}): Promise<void> {
  await settle(2)
  const kept = Object.entries({ ...localStorage }).filter(([k]) => k.startsWith('forsion.pluginAddons.'))
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  for (const [k, v] of kept) localStorage.setItem(k, v)
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: opts.disabled ?? [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  resetAddonDataForTest()
  resetAddonFaultsForTest()
  control.resetAddonControlForTest({ summarySettleMs: 0, ...(opts.inboxRetryMs ? { inboxRetryMs: opts.inboxRetryMs } : {}), ...(opts.absorbsTimeoutMs ? { absorbsTimeoutMs: opts.absorbsTimeoutMs } : {}), ...(opts.absorbsRetryMs ? { absorbsRetryMs: opts.absorbsRetryMs } as object : {}), ...(opts.absorbsReaskMs ? { absorbsReaskMs: opts.absorbsReaskMs } as object : {}) })
  g.__ups = {}
  calls.length = 0
  env.sources = sources
  await st().loadExternal()
  await settle()
}

/** 闪卡 1.0.0 + 拓展照常跑过一次(体检记下 1.0.0)。 */
async function startOnV1(extra: ExternalPluginSource[] = []): Promise<void> {
  env.sources = [BASE('flashcards', '1.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' }), ...extra]
  await st().loadExternal()
  await settle()
  expect(active('anki')).toBe(true)
  expect(env.inbox).toEqual([])
}
const V2 = (extra: ExternalPluginSource[] = []) => [BASE('flashcards', '2.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' }), ...extra]
/** setup 要 300ms 才回的拓展(异步 setup:「已并入」可能在它落定之前就判出来)。 */
const SLOW = (): ExternalPluginSource => src('anki', `${up('anki')}
  ctx.base.commands.after('export', () => {})
  return new Promise((r) => setTimeout(r, 300))`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
const checkedVersion = (): string | null => { const r = localStorage.getItem('forsion.pluginAddons.checked.v1.anki'); return r ? JSON.parse(r).baseVersion : null }

/** 全新的一台(测试里一条换几种情况时用)。 */
function fresh(): void {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  control.resetAddonControlForTest({ summarySettleMs: 0 })
  env.inbox = []
  installBridge()
}

beforeEach(() => {
  localStorage.clear()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  env.sources = []; env.inbox = []; env.failInbox = false
  verdicts.clear(); calls.length = 0; held = []; holdNext = false
  g.__ups = {}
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
})

describe('① 三档', () => {
  it('相同 → 停用(不卸、不拨开关):设置页 merged、汇总信说「已做进这一版，已停用，可以移除」;重启照样停着、不先起来、不再发信', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => env.inbox.length > 0)
    expect(calls).toEqual(['flashcards|anki'])
    expect(active('anki')).toBe(false)
    expect(plugin('anki')).toBeTruthy() // 没卸
    expect(st().disabledIds).not.toContain('anki') // 没拨用户的开关
    expect(status('anki')).toMatchObject({ state: 'merged', holdReason: 'merged', absorbed: { kind: 'merged', base: { id: 'flashcards' } } })
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('闪卡 从 1.0.0 换到 2.0.0：1 个已做进这一版，已停用，可以移除（「Anki 同步」）。')
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ base: 'flashcards', baseVersion: '2.0.0', addonVersion: '0.1.0', verdict: 'same' })
    // 重启:一开始就停着(setup 一次没跑),不再发第二封
    await relaunch(V2())
    await settle(10)
    expect(g.__ups.anki).toBeUndefined()
    expect(status('anki').state).toBe('merged')
    expect(env.inbox).toHaveLength(1)
  })

  it('不同(本机改过)→ 不动:照常跑,只提示「原版这一版已经有类似的功能」(设置页的 absorbed、汇总信一句)', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    await relaunch(V2())
    await until(() => env.inbox.length > 0)
    expect(active('anki')).toBe(true)
    expect(status('anki')).toMatchObject({ state: 'running', holdReason: null, absorbed: { kind: 'similar', base: { id: 'flashcards' } } })
    expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）。这一版已经有类似的功能（「Anki 同步」），你那份改过，照常在用。')
  })

  it('不知道(主进程认不准 / 桥抛错 / 回来的版本对不上)→ 什么都不做:照常跑,不停也不说「类似」', async () => {
    for (const v of [{ kind: 'unknown', reason: 'unknown digest prefix' }, 'throw' as const]) {
      fresh()
      await startOnV1()
      verdicts.set('flashcards|anki', v)
      await relaunch(V2())
      await until(() => env.inbox.length > 0)
      expect(active('anki')).toBe(true)
      expect(status('anki').state).toBe('running')
      expect(status('anki').absorbed).toBeUndefined()
      expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）。')
      expect(env.inbox[0].body).not.toContain('类似')
    }
    // 主进程读到的原插件版本和此刻装载的不是一版(读的当中又换了):不记(留着 1.0.0 那一份)
    fresh()
    verdicts.clear()
    await startOnV1()
    ;(window as unknown as { tangu: Record<string, unknown> }).tangu = {
      addonsAbsorbs: async () => ({ baseVersion: '9.9.9', addonVersion: '0.1.0', addonPackage: 'anki', verdict: { kind: 'same', declared: SAME, local: SAME } }),
    }
    await relaunch(V2())
    await settle(10)
    expect(active('anki')).toBe(true)
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ baseVersion: '1.0.0', verdict: 'none' })
  })

  it('上次判过「相同」、这次再判是「不知道」(比如目录里多了链接)→ 放开,不按旧结论接着停', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    verdicts.set('flashcards|anki', { kind: 'unknown', reason: 'local digest unavailable' })
    await relaunch(V2())
    await until(() => active('anki'))
    expect(status('anki').state).toBe('running')
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ verdict: 'unknown', sameBefore: true })
  })

  it('上次判过「相同」、这次问不到(桥抛错 / 回的形状不对 / 主进程读不到清单回了空版本 / 超时)→ 按此刻的版本记「不知道」、放开', async () => {
    const cases: { name: string; bridge?: () => Promise<unknown>; verdict?: 'throw'; hold?: boolean }[] = [
      { name: 'throw', verdict: 'throw' },
      { name: 'malformed', bridge: async () => ({ verdict: 'same' }) },
      { name: 'empty versions', bridge: async () => ({ baseVersion: '', addonVersion: '', addonPackage: '', verdict: { kind: 'unknown', reason: 'base manifest unreadable' } }) },
      { name: 'timeout', hold: true },
    ]
    for (const c of cases) {
      fresh()
      verdicts.clear()
      await startOnV1()
      verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
      await relaunch(V2())
      await until(() => status('anki').state === 'merged')
      expect(env.inbox).toHaveLength(1)
      verdicts.set('flashcards|anki', c.verdict ?? { kind: 'same', declared: SAME, local: SAME })
      holdNext = !!c.hold
      if (c.bridge) (window as unknown as { tangu: Record<string, unknown> }).tangu = { addonsAbsorbs: c.bridge }
      await relaunch(V2(), { absorbsTimeoutMs: 80 })
      await until(() => active('anki'))
      expect(active('anki'), c.name).toBe(true)
      expect(status('anki').state, c.name).toBe('running')
      expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!), c.name).toMatchObject({ baseVersion: '2.0.0', addonVersion: '0.1.0', verdict: 'unknown', sameBefore: true })
      await wait(60)
      expect(env.inbox, c.name).toHaveLength(1) // 同一次换版不再发一封
      for (const h of held) h.release()
      held = []; holdNext = false
      installBridge()
    }
  })

  it('放行记录读不出来 = 不知道(Codex 12-12 P2-8):不当成用户放行过,也不自动停用;可以重新确认,写之前先另存原文', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    localStorage.setItem(`${ADDON_ABSORBED_OK_PREFIX}anki`, '{ broken')
    await relaunch(V2())
    await settle(10)
    expect(active('anki')).toBe(true) // 不自动停用
    expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'unsure', base: { id: 'flashcards' } } }) // 不是「你选了仍然启用」
    expect(localStorage.getItem(`${ADDON_ABSORBED_OK_PREFIX}anki`)).toBe('{ broken') // 读不出来的原文不动
    // 重新确认(「仍然启用」):先把读不出来的原文另存,再写一份好的
    expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    await settle(5)
    expect(Object.entries({ ...localStorage }).find(([k]) => k.startsWith(`${ADDON_ABSORBED_OK_PREFIX}anki.unreadable.`))?.[1]).toBe('{ broken')
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_OK_PREFIX}anki`)!)).toMatchObject({ base: 'flashcards', waived: { [`2.0.0#${SAME}`]: {} } })
    expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'waived' } })
  })

  it('记录读不出来 = 不停(不知道不停用)', async () => {
    await startOnV1()
    localStorage.setItem(`${ADDON_ABSORBED_PREFIX}anki`, '{ broken')
    verdicts.set('flashcards|anki', 'throw')
    await relaunch(V2())
    await settle(10)
    expect(active('anki')).toBe(true)
    expect(status('anki').state).toBe('running')
  })
})

describe('② 恢复 / 用户的开关 / 改过一个字节 / 仍然启用', () => {
  it('退回不带 absorbs 的旧版 → 自动恢复;用户自己关的那个照旧关着', async () => {
    await startOnV1([ADDON('kanji', ['flashcards'], { name: '汉字' })])
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    verdicts.set('flashcards|kanji', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2([ADDON('kanji', ['flashcards'], { name: '汉字' })]))
    await until(() => status('anki').state === 'merged' && status('kanji').state === 'merged')
    // 用户在停着的时候自己把 kanji 关了
    st().disable('kanji')
    expect(status('kanji').state).toBe('off')
    // 退回 1.0.0(没写 absorbs)
    verdicts.clear()
    await relaunch([BASE('flashcards', '1.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' }), ADDON('kanji', ['flashcards'], { name: '汉字' })], { disabled: ['kanji'] })
    await settle(10)
    expect(active('anki')).toBe(true)
    expect(status('anki').state).toBe('running')
    expect(active('kanji')).toBe(false)
    expect(status('kanji').state).toBe('off')
  })

  it('本机改了一个字节(再判 = 不同)→ 放开,照常跑', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    await relaunch(V2())
    await until(() => active('anki'))
    expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'similar' } })
  })

  it('「仍然启用」→ 放开;重启照样放开;原插件再出一版又声明并入 → 又停', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    expect(control.waiveAddonMerged(plugin('anki'))).toBe(true)
    await settle(10)
    expect(active('anki')).toBe(true)
    expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'waived' } })
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_OK_PREFIX}anki`)!)).toMatchObject({ base: 'flashcards', waived: { [`2.0.0#${SAME}`]: {} } })
    await relaunch(V2())
    await settle(10)
    expect(active('anki')).toBe(true)
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch([BASE('flashcards', '3.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    await until(() => status('anki').state === 'merged')
    expect(active('anki')).toBe(false)
  })

  it('开发副本(拓展或原插件)、开关关着:不问、不停', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch([BASE('flashcards', '2.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步', dev: true })])
    await settle(10)
    expect(calls).toEqual([])
    expect(active('anki')).toBe(true)
  })
})

describe('③ 汇总信与时序', () => {
  it('在问主进程的时候不写信(不先写成「照常」);判出来之后写「已做进这一版」', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    holdNext = true
    await relaunch(V2())
    await wait(150)
    expect(held).toHaveLength(1)
    expect(env.inbox).toEqual([])
    held[0].release()
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个已做进这一版，已停用，可以移除（「Anki 同步」）')
    expect(env.inbox[0].body).not.toContain('个照常')
  })

  it('信发失败 → 按 #1203 的补发重新合成:补上的那封说的还是「已做进这一版」;待发发成功才清', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    env.failInbox = true
    await relaunch(V2(), { inboxRetryMs: 20 })
    await until(() => status('anki').state === 'merged')
    await wait(60)
    expect(env.inbox).toEqual([])
    expect(Object.keys(JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!).items)).toEqual(['anki'])
    env.failInbox = false
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个已做进这一版，已停用，可以移除（「Anki 同步」）')
    expect(JSON.parse(localStorage.getItem(control.ADDON_UPGRADES_KEY)!).items).toEqual({})
    await relaunch(V2())
    await wait(100)
    expect(env.inbox).toHaveLength(1)
  })

  it('判出「已并入」在拓展落定之前(异步 setup),后来那次启动「仍然启用」/ 本机改过:同一次换版不再发一封,上次体检跟上此刻的版本', async () => {
    for (const slow of [false, true]) {
      for (const later of ['waive', 'different'] as const) {
        const name = `slow=${slow} later=${later}`
        fresh()
        const addon = () => (slow ? SLOW() : ADDON('anki', ['flashcards'], { name: 'Anki 同步' }))
        env.sources = [BASE('flashcards', '1.0.0', '闪卡'), addon()]
        await st().loadExternal(); await settle(); await wait(slow ? 400 : 0); await settle()
        expect(active('anki'), name).toBe(true)
        expect(checkedVersion(), name).toBe('1.0.0')
        verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
        await relaunch([BASE('flashcards', '2.0.0', '闪卡'), addon()])
        await until(() => env.inbox.length > 0)
        await wait(slow ? 400 : 50)
        expect(env.inbox, name).toHaveLength(1)
        expect(env.inbox[0].body, name).toContain('已做进这一版，已停用，可以移除')
        if (later === 'waive') {
          await relaunch([BASE('flashcards', '2.0.0', '闪卡'), addon()])
          await until(() => status('anki').state === 'merged')
          expect(control.waiveAddonMerged(plugin('anki')), name).toBe(true)
        } else {
          verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
          await relaunch([BASE('flashcards', '2.0.0', '闪卡'), addon()])
        }
        await until(() => active('anki') && checkedVersion() === '2.0.0', 3000)
        await wait(slow ? 500 : 80); await settle()
        expect(env.inbox, name).toHaveLength(1)
        expect(checkedVersion(), name).toBe('2.0.0')
        // 之后真换版(3.0 不再写 absorbs)照常说
        verdicts.clear()
        await relaunch([BASE('flashcards', '3.0.0', '闪卡'), addon()])
        await until(() => env.inbox.length > 1, 3000)
        expect(env.inbox[1].body, name).toContain('闪卡 从 2.0.0 换到 3.0.0')
      }
    }
  })

  it('判出「已并入」后、信发出去之前就退出了(原插件的 setup 还没落定):下次启动照样说这一次换版(只凭发成功记下的 told,不按时间推断)', async () => {
    const SLOWBASE = (version: string): ExternalPluginSource => src('flashcards', `// ${version}
  ${up('flashcards')}
  ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })
  return new Promise((r) => setTimeout(r, 400))`, { version, name: '闪卡', dir: 'flashcards' })
    env.sources = [SLOWBASE('1.0.0'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })]
    await st().loadExternal(); await settle(); await wait(600); await settle()
    expect(active('anki')).toBe(true)
    expect(checkedVersion()).toBe('1.0.0')
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch([SLOWBASE('2.0.0'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    await wait(30) // 判出来了,原插件还没落定 —— 这时退出
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ verdict: 'same' })
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!).told).toBeUndefined()
    expect(env.inbox).toEqual([])
    await relaunch([SLOWBASE('2.0.0'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    await until(() => env.inbox.length > 0)
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('闪卡 从 1.0.0 换到 2.0.0：1 个已做进这一版，已停用，可以移除（「Anki 同步」）。')
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ verdict: 'same', told: true })
    await relaunch([SLOWBASE('2.0.0'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    await wait(800); await settle()
    expect(env.inbox).toHaveLength(1)
  })

  it('问主进程挂住不回:到上限也接着等它,超时按「不知道」记,再写信(照常)', async () => {
    await startOnV1()
    holdNext = true
    await relaunch(V2(), { absorbsTimeoutMs: 120 })
    await wait(60)
    expect(env.inbox).toEqual([])
    await until(() => env.inbox.length > 0)
    expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）。')
    expect(JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}anki`)!)).toMatchObject({ verdict: 'unknown' })
    for (const h of held) h.release()
  })

  it('非主窗:不问主进程,只照主窗写下的结论停', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    history.replaceState(null, '', '?window=floating')
    await relaunch(V2())
    await settle(10)
    expect(calls).toEqual([])
    expect(active('anki')).toBe(false)
    expect(status('anki').state).toBe('merged')
  })
})

describe('换上适配副本:先重载再对齐,中间不让旧对象起来(C5 复核)', () => {
  /** 换上的适配副本:同一个拓展、同一版,代码不同(起来时记在 anki-new 名下)。 */
  const ADAPTED = (): ExternalPluginSource => src('anki', `${up('anki-new')}
  ctx.base.commands.after('export', () => {})`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }], dir: 'anki', name: 'Anki 同步' })
  /** rebase.ts swapAddonRebase 的那一段:改记录 → 重载(主进程已把文件夹换成副本)。 */
  async function swapIn(): Promise<void> {
    const oldRuns = g.__ups.anki ?? 0
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    await settle(10)
    expect(g.__ups.anki ?? 0).toBe(oldRuns) // 负对照:先对齐 → 内存里旧包的 setup 先跑一次
    expect(active('anki')).toBe(false)
    env.sources = env.sources.map((x) => (x.id === 'anki' ? ADAPTED() : x))
    await st().reloadOne('anki', { force: true, strict: true })
    await settle(10)
  }

  it('已并入停着:换上后旧包一次没起,起来的是换上的副本', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    await relaunch(V2()) // 重启:一开始就按记录停着,旧包这次运行里一次没起
    expect(status('anki').state).toBe('merged')
    expect(g.__ups.anki).toBeUndefined()
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    await swapIn()
    await until(() => active('anki'))
    expect(active('anki')).toBe(true)
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  })

  it('熔断停着:换上解开熔断,旧包一次没起,起来的是换上的副本', async () => {
    await startOnV1()
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['boom'] }))
    await relaunch([BASE('flashcards', '1.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    expect(status('anki')).toMatchObject({ state: 'faulted', holdReason: 'faulted' })
    expect(g.__ups.anki).toBeUndefined()
    await swapIn()
    expect(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)).toBeNull() // 熔断解开了
    expect(active('anki')).toBe(true)
    expect(g.__ups).toMatchObject({ 'anki-new': 1 })
    expect(g.__ups.anki).toBeUndefined()
  })

  it('换回(换上后没过 / 退回适配前):撤掉钉子,按写回的记录判', async () => {
    await startOnV1()
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['boom'] }))
    await relaunch([BASE('flashcards', '1.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    const snap = control.snapshotAddonRebaseRecords(plugin('anki'))!
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    await settle(10)
    expect(active('anki')).toBe(false)
    // 重载失败(旧对象还在),换回:写回换上前的记录(熔断那条回来了)→ 照旧停着;撤掉那条 → 起来
    control.restoreAddonRebaseRecords(plugin('anki'), snap)
    await settle(10)
    expect(status('anki').holdReason).toBe('faulted')
    control.reenableAddon('anki')
    await settle(10)
    expect(active('anki')).toBe(true)
  })

  it('重载一直没换成、旧对象还钉着:用户亲手点「重新启用」/ 打开 → 钉子撤掉,不再按换上前的原因停着', async () => {
    await startOnV1()
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['boom'] }))
    await relaunch([BASE('flashcards', '1.0.0', '闪卡'), ADDON('anki', ['flashcards'], { name: 'Anki 同步' })])
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    await settle(10)
    expect(active('anki')).toBe(false)
    expect(status('anki').holdReason).toBe('faulted') // 钉着:熔断记录已经解开,旧对象照旧按换上前的原因停着
    expect(localStorage.getItem(`${control.ADDON_HOLD_PREFIX}anki`)).toBeNull()
    control.reenableAddon('anki') // 负对照:不撤钉子 → 这一下什么都不变,用户点了也起不来
    await settle(10)
    expect(active('anki')).toBe(true)
    expect(status('anki').holdReason).toBeNull()
    // 用户从插件开关亲手打开(flipPlugin → addonUserEnabled)也撤钉子
    st().disable('anki')
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    expect(status('anki').holdReason).toBeNull() // 换上前没停着 → 不钉
    localStorage.setItem(`${control.ADDON_HOLD_PREFIX}anki`, JSON.stringify({ reason: 'faulted', version: '0.1.0', at: Date.now(), errors: ['boom'] }))
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    expect(status('anki').holdReason).toBe('faulted')
    control.addonUserEnabled(plugin('anki'))
    expect(status('anki').holdReason).toBeNull()
  })
})

describe('④ 适配拓展', () => {
  it('两个原插件里任一个声明并入、摘要相同 → 停用,写明是哪一个;另一个没写不影响', async () => {
    const SRC = (fc: string) => [BASE('flashcards', fc, '闪卡'), BASE('calendar', '1.0.0', '日历'), ADDON('bridge', ['flashcards', 'calendar'], { name: '桥' })]
    env.sources = SRC('1.0.0')
    await st().loadExternal(); await settle()
    expect(active('bridge')).toBe(true)
    verdicts.set('flashcards|bridge', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(SRC('2.0.0'))
    await until(() => env.inbox.length > 0)
    expect(active('bridge')).toBe(false)
    expect(status('bridge')).toMatchObject({ state: 'merged', absorbed: { kind: 'merged', base: { id: 'flashcards' } } })
    expect(control.addonStatus(plugin('bridge'), 'calendar')).toMatchObject({ state: 'merged', absorbed: { kind: 'merged', base: { id: 'flashcards' } } })
    expect(calls.sort()).toEqual(['calendar|bridge', 'flashcards|bridge'])
    expect(env.inbox[0].body).toContain('闪卡 从 1.0.0 换到 2.0.0：1 个已做进这一版，已停用，可以移除（「桥」）。')
    expect(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}bridge~flashcards`)).toContain('"verdict":"same"')
  })
})

describe('暂时性的「不知道」隔一阵再问(F2 追加:主进程拿不到文件夹锁回 unknown / folder busy)', () => {
  const asked = () => calls.filter((k) => k === 'flashcards|anki').length

  it('第一次回「folder busy」→ 不记成这次运行判过:隔一阵再问,拿到「相同」→ 停用', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'unknown', reason: 'folder busy' })
    await relaunch(V2(), { absorbsReaskMs: 150 })
    await until(() => asked() >= 1)
    await settle(10)
    expect(asked()).toBe(1)
    expect(active('anki')).toBe(true) // 不知道 = 不停
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    // 负对照:unknown 也记进这次运行判过的 → 整场不再问,一直照跑
    await until(() => status('anki').state === 'merged')
    expect(status('anki').state).toBe('merged')
    expect(active('anki')).toBe(false)
    expect(asked()).toBe(2)
    await wait(80)
    // 汇总信在第一次「不知道」之后就发了(说它照常);再问判出「相同」、停用以后不补第二封 —— 和改前下次启动才判出来时一样
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('1 个照常（「Anki 同步」）')
  })

  it('一直「folder busy」:有上限地再问(不一直问);确定的「不知道」(前缀不认识)这次运行不再问', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'unknown', reason: 'folder busy' })
    await relaunch(V2(), { absorbsReaskMs: 10 })
    await until(() => asked() >= 1 + ADDON_ABSORBS_REASK_LIMIT)
    await wait(300)
    expect(asked()).toBe(1 + ADDON_ABSORBS_REASK_LIMIT)
    expect(active('anki')).toBe(true)
    fresh()
    verdicts.clear()
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'unknown', reason: 'unknown digest prefix' })
    await relaunch(V2(), { absorbsReaskMs: 10 })
    await until(() => asked() >= 1)
    await wait(200)
    expect(asked()).toBe(1)
    expect(active('anki')).toBe(true)
  })
})

describe('⑤ 返修(Codex 12-12)', () => {
  const rec = (k = 'anki') => JSON.parse(localStorage.getItem(`${ADDON_ABSORBED_PREFIX}${k}`) ?? 'null') as Record<string, unknown> | null

  it('P1-3 同版本换上适配副本:在问的那一次回来的「相同」不作数(不写、不停),换下来的这份重新判', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    holdNext = true
    await relaunch(V2())
    await until(() => held.length === 1)
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false }) // 回包前换上了同版本的适配副本
    held[0].release()
    await until(() => held.length === 2) // 换下来的这份重新问(挂着,看中间态)
    expect(rec()?.verdict).not.toBe('same')
    expect(status('anki').state).not.toBe('merged')
    expect(active('anki')).toBe(true)
    holdNext = false
    held[1].release()
    await until(() => rec()?.verdict === 'different')
    expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'similar' } })
  })

  it('P1-3 同版本重装(插件表换了新对象):在问的那一次回来的「相同」不作数,按新装的这份重新判', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    holdNext = true
    await relaunch(V2())
    await until(() => held.length === 1)
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    usePluginStore.setState({ plugins: st().plugins.map((p) => (p.id === 'anki' ? { ...p } : p)) }) // 同版本重装:新对象
    held[0].release()
    await until(() => held.length === 2)
    expect(rec()?.verdict).not.toBe('same')
    expect(active('anki')).toBe(true)
    holdNext = false
    held[1].release()
    await until(() => rec()?.verdict === 'different')
    expect(active('anki')).toBe(true)
  })

  it('P1-3 已经停着(相同)时换上适配副本:旧结论立刻失效、放开,不等重新判完;说过的记号带着走', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged' && rec()?.told === true)
    holdNext = true
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    control.applyAddonRebaseSwap(plugin('anki'), { confirmData: false })
    await settle(10)
    expect(active('anki')).toBe(false) // 重载之前旧对象照旧停着(C5 复核:换上顺序)
    await st().reloadOne('anki', { force: true }) // 换上之后 rebase.ts 接着重载(新对象)
    await settle(10)
    expect(status('anki').state).not.toBe('merged')
    expect(rec()).toMatchObject({ verdict: 'unknown', sameBefore: true, told: true })
    await until(() => active('anki'))
    for (const h of held) h.release()
    holdNext = false
    await until(() => rec()?.verdict === 'different')
    expect(env.inbox).toHaveLength(1)
  })

  it('P1-3 余下(C5 复核):普通同版本重装(代码换了,不经适配副本换上)→ 旧的「相同」立刻失效、放开,不等新的探测回来;说过的记号带着走', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged' && rec()?.told === true)
    holdNext = true
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    // 商店同版本重装:文件夹换成另一份包(代码不同、版本相同),宿主热重载这一个
    env.sources = V2().map((x) => (x.id === 'anki' ? { ...x, code: `${x.code}\n// reinstalled` } : x))
    await st().reloadOne('anki')
    await settle(10)
    expect(held.length).toBeGreaterThan(0) // 新的探测还挂着没回来
    expect(rec()).toMatchObject({ verdict: 'unknown', sameBefore: true, told: true }) // 负对照:沿用旧的 same、一直停着
    expect(status('anki').state).not.toBe('merged')
    await until(() => active('anki'))
    expect(active('anki')).toBe(true)
    for (const h of held) h.release()
    holdNext = false
    await until(() => rec()?.verdict === 'different')
    expect(env.inbox).toHaveLength(1)
  })

  it('P1-3 余下:插件表只刷元数据(代码没换,比如装了别的插件)→ 不失效,停着的照旧停着(不先起来再被停)', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    const runs = g.__ups.anki ?? 0
    await st().reloadOne('anki') // 来源没变:只刷元数据(新对象、同一份 setup)
    await settle(10)
    control.runAddonCheckup(); await settle(10)
    expect(rec()?.verdict).toBe('same')
    expect(status('anki').state).toBe('merged')
    expect(g.__ups.anki ?? 0).toBe(runs)
  })

  it('P1-4 重新判出「不同」但写不进去(存储满):这一轮的结论立刻作数、放开;写入另行重试', async () => {
    await startOnV1()
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2())
    await until(() => status('anki').state === 'merged')
    verdicts.set('flashcards|anki', { kind: 'different', declared: SAME, local: OTHER })
    const realSet = localStorage.setItem.bind(localStorage)
    let full = true
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (full && k.startsWith(ADDON_ABSORBED_PREFIX) && v.includes('"verdict":"different"')) throw new DOMException('full', 'QuotaExceededError')
      return realSet(k, v)
    })
    expect(() => localStorage.setItem(`${ADDON_ABSORBED_PREFIX}probe`, '{"verdict":"different"}')).toThrow() // 注入真生效了
    try {
      await relaunch(V2(), { absorbsRetryMs: 40 })
      await until(() => active('anki'))
      expect(active('anki')).toBe(true)
      expect(status('anki')).toMatchObject({ state: 'running', absorbed: { kind: 'similar' } })
      expect(rec()?.verdict).toBe('same') // 还没写进去
      full = false
      await until(() => rec()?.verdict === 'different')
      expect(rec()).toMatchObject({ verdict: 'different', sameBefore: true, told: true })
      expect(active('anki')).toBe(true)
    } finally { spy.mockRestore() }
  })

  it('P1-5 用户自己关着的拓展被原插件新版并入:不进这一轮,不会每次启动都为同一次换版再发一封', async () => {
    const KANJI = () => ADDON('kanji', ['flashcards'], { name: '汉字' })
    await startOnV1([KANJI()])
    verdicts.set('flashcards|anki', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(V2([KANJI()]), { disabled: ['anki'] })
    await until(() => env.inbox.length > 0)
    await wait(80); await settle()
    expect(env.inbox).toHaveLength(1)
    expect(env.inbox[0].body).toContain('闪卡 从 1.0.0 换到 2.0.0：1 个照常（「汉字」）。')
    await relaunch(V2([KANJI()]), { disabled: ['anki'] })
    await wait(150); await settle()
    await relaunch(V2([KANJI()]), { disabled: ['anki'] })
    await wait(150); await settle()
    expect(env.inbox).toHaveLength(1)
  })

  it('P2-7 适配拓展的「已并入」只算在并入它的那个原插件下:只有另一个原插件换版时,那一段不说「已做进这一版」,也不替前一个记「说过了」', async () => {
    const SRC = (fc: string, cal: string) => [BASE('flashcards', fc, '闪卡'), BASE('calendar', cal, '日历'), ADDON('bridge', ['flashcards', 'calendar'], { name: '桥' }), ADDON('cal', ['calendar'], { name: '日程' })]
    env.sources = SRC('1.0.0', '1.0.0')
    await st().loadExternal(); await settle()
    expect(active('bridge')).toBe(true)
    verdicts.set('flashcards|bridge', { kind: 'same', declared: SAME, local: SAME })
    await relaunch(SRC('2.0.0', '1.0.0'))
    await until(() => env.inbox.length > 0)
    expect(env.inbox[0].body).toContain('闪卡 从 1.0.0 换到 2.0.0：1 个已做进这一版，已停用，可以移除（「桥」）。')
    // 记号没落下(信发出去以后、记 told 之前退出了),闪卡那一边的上次体检已经在 2.0.0:这一轮不再为闪卡说
    const rk = 'bridge~flashcards'
    const r = rec(rk)!; delete r.told; localStorage.setItem(`${ADDON_ABSORBED_PREFIX}${rk}`, JSON.stringify(r))
    const ck = 'forsion.pluginAddons.checked.v1.bridge~flashcards'
    localStorage.setItem(ck, JSON.stringify({ ...JSON.parse(localStorage.getItem(ck)!), baseVersion: '2.0.0' }))
    await relaunch(SRC('2.0.0', '2.0.0'))
    await until(() => env.inbox.length > 1)
    await wait(50)
    expect(env.inbox[1].body).toContain('日历 从 1.0.0 换到 2.0.0')
    expect(env.inbox[1].body).not.toContain('已做进这一版')
    expect(env.inbox[1].body).toContain('没在跑（「桥」）')
    expect(rec(rk)?.told).toBeUndefined()
  })
})
