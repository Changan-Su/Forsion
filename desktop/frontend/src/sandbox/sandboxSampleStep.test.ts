// @vitest-environment happy-dom
/**
 * 样例的一步(2026-12-09,Codex 交付前评审):拓展在 async setup 里 await 之后才登记命令时,「运行中」那一刻命令还没有。
 * 样例的步骤带 settleMs(sandboxChild 的 waitMs 换算)→ 先等拓展和原插件的 setup 落定再找命令;等不到 → setupPending(运行器判「跑不起来」)。
 * 不带 settleMs 的(Agent 的 command 动作)照旧:当场找、找不到就说没有。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC, type ExternalPluginSource } from '@amadeus-shared/ipc'
import { createHash } from 'node:crypto'
import { prepareDeepTrial, type DeepTrialRunner } from '../../../shared/addonDeepSource'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerDeepTrialData } from '../../../electron/addonDeepData'

type Handler = (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
const env = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[], handlers: new Map<string, Handler>() }))
async function invoke(channel: string, ...args: unknown[]) {
  const handle = env.handlers.get(channel)
  if (!handle) throw Error('unregistered')
  return handle({} as Electron.IpcMainInvokeEvent, ...args)
}
vi.mock('../amadeus/api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    readTextFile: async () => '', statPath: async () => null,
    writeTextFile: (...args: unknown[]) => invoke(IPC.writeTextFile, ...args),
    readPluginData: (...args: unknown[]) => env.handlers.size ? invoke(IPC.pluginDataRead, ...args) : Promise.resolve(null),
    writePluginData: (...args: unknown[]) => invoke(IPC.pluginDataWrite, ...args),
    pluginStorage: (...args: unknown[]) => invoke(IPC.pluginStorage, ...args),
    peekPluginData: async () => null,
  },
}))

;(window as unknown as { tangu: unknown }).tangu = { sandbox: { self: { pluginId: 'next', name: 'next', version: '0.1.0', dir: '/sandbox/pkg/next' }, changed: () => {} } }
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const { usePageStore } = await import('../amadeus/store/pageStore')
const { setAddonsEnabledForTest } = await import('../amadeus/plugins/addons/flag')
const { installSandboxHook, setAddonCheckSettleMsForTest } = await import('./sandboxWindow')

type Hook = { command: (id: string, args: unknown, allowPending?: boolean, settleMs?: number) => Promise<{ ok: boolean; error?: string; setupPending?: boolean; result?: unknown }> }
const hook = (): Hook => (window as unknown as { __forsionSandbox: Hook }).__forsionSandbox
const st = () => usePluginStore.getState()
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const BASE = src('flashcards', `ctx.registerCommand({ id: 'export', title: 'export', run: () => 'ok' })`)
/** 拓展:setup 先等 `ms` 毫秒,再登记 late。 */
const LATE = (ms: number): ExternalPluginSource => src('next', `return (async () => {
  await new Promise((r) => setTimeout(r, ${ms}))
  ctx.registerCommand({ id: 'late', title: 'late', run: () => ({ days: 1 }) })
})()`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }] })
const until = async (fn: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  setAddonsEnabledForTest(true)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  installSandboxHook()
})
afterEach(() => {
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
})

describe('deep trial in the sample renderer', () => {
  const bridge = window.tangu!.sandbox!
  const expression = 'Math.min(CAP, Math.round(normalize(amount, 1)))'
  const code = [
    'const CAP = 50',
    'const normalize = (value, fallback) => Number.isFinite(value) ? value : fallback',
    'const interval = (amount) => ' + expression,
    'if (arguments.length !== 1 || arguments[0] !== ctx) throw Error("unexpected setup argument")',
    'ctx.registerCommand({ id: "read", title: "Read", run: () => interval(10) })',
    'console.info("start", interval(10), ctx)',
    'return Promise.resolve(() => console.info("dispose", interval(10), ctx))',
  ].join('\n')
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const resident = bridge.self
  async function fixture(text = code, side: 'before' | 'after' = 'before') {
    const requires = ['internals', 'internals-raw']
    const base = { id: 'reading', version: '1.0.0', main: 'main.js' }
    const target = { ...base, sha256: hash(text),
      selector: { kind: 'topLevelConstArrow' as const, name: 'interval', parameter: 'amount', bodySha256: hash(expression) } }
    const addon = {
      id: 'next', version: '1.0.0', apiVersion: 2, extends: { id: base.id }, capabilities: requires,
      deep: { requires, target, replace: ['add', 'originalDays', 1], samples: [{ input: 10, before: 10, after: 11 }] },
    }
    const plan = await prepareDeepTrial(addon, { manifest: base, runtimeId: base.id, signed: false, entry: new TextEncoder().encode(text) })
    if (!plan.ok) throw Error(plan.reason)
    let run!: DeepTrialRunner
    bridge.onDeepTrial = cb => { run = cb }
    bridge.self = { ...resident, pluginId: base.id, version: base.version, samples: { baseData: false } }
    installSandboxHook()
    expect(run).toBeUndefined() // An ordinary samples window has no deep trial channel.
    bridge.self.deepTrial = true
    installSandboxHook()
    expect(hook()).not.toHaveProperty('addonDeepTrial')
    const request = {
      runtimeId: base.id, target, inputs: [10], declarationHash: hash(JSON.stringify(addon.deep)), side,
      code: side === 'before' ? plan.original : plan.patched,
      probe: side === 'before' ? plan.originalProbe : plan.patchedProbe,
    }
    return { run, request }
  }

  afterEach(() => {
    bridge.self = resident
    delete bridge.onDeepTrial
    env.handlers.clear()
    installSandboxHook()
  })

  it.each(['before', 'after'] as const)('accepts one %s entry in an empty disposable renderer', async side => {
    const { run, request } = await fixture(code, side)
    const log = vi.mocked(console.info)
    log.mockClear()
    const value = side === 'before' ? 10 : 11
    const result = run(request)
    expect(await run(request)).toBeNull()
    expect(await result).toEqual({ declarationHash: request.declarationHash, side, values: [value] })
    const events = log.mock.calls.filter(([event]) => event === 'start' || event === 'dispose')
    expect(events.map(([event, n]) => [event, n])).toEqual([['start', value], ['dispose', value]])
    expect(events[0][2]).toBe(events[1][2])
    expect(st().commands.filter(c => c.pluginId === 'reading')).toHaveLength(0)
    expect(st().plugins).toEqual([])
    expect(st().activeIds).toEqual([])
    expect(globalThis).not.toHaveProperty('interval')
    expect(Object.keys(globalThis).some(k => k.startsWith('__sample_'))).toBe(false)
  })

  it('refuses to borrow or stop an existing activation', async () => {
    env.sources = [src('reading', code)]
    await st().loadExternal()
    await until(() => !!st().disposers.reading)
    const { run, request } = await fixture()
    const dispose = st().disposers.reading
    expect(await run(request)).toBeNull()
    expect(st().disposers.reading).toBe(dispose)
    expect(st().activeIds).toContain('reading')
  })

  it('cleans failed setup and refuses wrong identities or versions', async () => {
    const fail = await fixture(code.replace('return Promise.resolve', 'throw Error("setup")\nreturn Promise.resolve'))
    expect(await fail.run(fail.request)).toBeNull()
    expect(st().plugins).toEqual([])
    expect(st().commands).toEqual([])
    const { run, request } = await fixture()
    expect(await run({ ...request, runtimeId: 'other' })).toBeNull()
    expect(await run({ ...request, target: { ...request.target, version: '2.0.0' } })).toBeNull()
  })

  it('rejects untrusted trial data calls before touching storage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trial-storage-'))
    try {
      registerDeepTrialData({ handle: (channel, fn) => { env.handlers.set(channel, fn) } }, root, 'reading', () => false)
      await expect(invoke(IPC.pluginDataRead, 'reading')).rejects.toThrow('forbidden')
      await expect(invoke(IPC.pluginDataWrite, 'reading', '{}')).rejects.toThrow('forbidden')
      await expect(invoke(IPC.pluginStorage, { id: 'reading', op: 'write', path: 'row.txt', data: 'bad' })).rejects.toThrow('forbidden')
      expect(existsSync(join(root, 'storage'))).toBe(false)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('isolates saveData and storage per side and rejects vault writes without touching the original', async () => {
    const root = mkdtempSync(join(tmpdir(), 'trial-storage-'))
    const home = join(root, 'original')
    const data = join(home, 'plugins-data', 'reading.json')
    const item = join(home, 'tangu', 'plugin-data', 'reading', 'row.txt')
    mkdirSync(join(home, 'plugins-data'), { recursive: true })
    mkdirSync(join(home, 'tangu', 'plugin-data', 'reading'), { recursive: true })
    writeFileSync(data, '{"n":99}')
    writeFileSync(item, 'original')
    const setup = code.replace('return Promise.resolve', `return (async () => {
      if (await ctx.loadData() !== null || await ctx.storage.readText("row.txt") !== null) throw Error("shared data")
      const n = interval(10)
      await ctx.saveData({ n })
      await ctx.storage.write("row.txt", String(n))
      if ((await ctx.loadData()).n !== n || await ctx.storage.readText("row.txt") !== String(n)) throw Error("missing data")
      let denied = false
      try { await ctx.app.writeFile("Notes.md", "sample") } catch (e) { denied = e.message === "trial-vault-write-denied" }
      if (!denied) throw Error("vault write allowed")
    })()\n//`)
    try {
      for (const side of ['before', 'after'] as const) {
        const dir = join(root, side)
        mkdirSync(dir)
        env.handlers.clear()
        registerDeepTrialData({ handle: (channel, fn) => { env.handlers.set(channel, fn) } }, dir, 'reading', () => true)
        const { run, request } = await fixture(setup, side)
        const n = side === 'before' ? 10 : 11
        expect(await run(request)).toEqual({ declarationHash: request.declarationHash, side, values: [n] })
        expect(await invoke(IPC.pluginDataRead, 'reading')).toBe(JSON.stringify({ n }))
        expect(readFileSync(join(dir, 'storage', 'reading', 'row.txt'), 'utf8')).toBe(String(n))
        await expect(invoke(IPC.pluginDataWrite, 'other', '{}')).rejects.toThrow('trial-data-denied')
        await expect(invoke(IPC.pluginStorage, { id: 'other', op: 'write', path: 'bad', data: 'bad' })).rejects.toThrow('trial-data-denied')
        await expect(invoke(IPC.savePage, 'Notes.md')).rejects.toThrow('trial-vault-write-denied')
        expect(existsSync(join(dir, 'vault', 'Notes.md'))).toBe(false)
      }
      expect(readFileSync(data, 'utf8')).toBe('{"n":99}')
      expect(readFileSync(item, 'utf8')).toBe('original')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('sample commands during startup', () => {
  const bridge = window.tangu!.sandbox!
  const resident = bridge.self
  const { vaultRoot, vaultLoading, vaultSurface } = usePageStore.getState()
  const write = vi.fn(async () => {
    if (!usePageStore.getState().vaultRoot) throw Error('No vault is open')
  })

  beforeEach(async () => {
    bridge.self = { ...resident, samples: { baseData: false } }
    installSandboxHook()
    usePageStore.setState({ vaultRoot: null, vaultLoading: true, vaultSurface: 'local' })
    env.handlers.set(IPC.writeTextFile, write)
    env.sources = [
      src('flashcards', `ctx.registerCommand({ id: 'review', title: 'Review', run: async () => {
        await ctx.app.writeFile('next.json', '{}')
        return 'saved'
      } })`),
      LATE(1),
    ]
    await st().loadExternal()
    await until(() => st().commands.some(c => c.item.id === 'late'))
    expect(st().activeIds).toContain('next')
  })
  afterEach(() => {
    bridge.self = resident
    usePageStore.setState({ vaultRoot, vaultLoading, vaultSurface })
    env.handlers.delete(IPC.writeTextFile)
    write.mockClear()
  })

  it('waits for the sample vault even when both plugins have finished setup', async () => {
    const pending = hook().command('review', {}, false, 3000)
    await new Promise(r => setTimeout(r, 30))
    expect(write).not.toHaveBeenCalled()
    usePageStore.setState({ vaultRoot: '/sample/vault', vaultLoading: false })
    expect(await pending).toEqual({ ok: true, result: { kind: 'value', value: 'saved' } })
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('never writes when the vault opens between the deadline and a late poll', async () => {
    vi.useFakeTimers()
    try {
      const pending = hook().command('review', {}, false, 150)
      await vi.advanceTimersByTimeAsync(175)
      usePageStore.setState({ vaultRoot: '/sample/vault', vaultLoading: false })
      await vi.advanceTimersByTimeAsync(100)
      expect(await pending).toMatchObject({ ok: false, setupPending: true })
      expect(write).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not bypass startup checks when there is no time left to wait', async () => {
    expect(await hook().command('review', {}, false, 0)).toMatchObject({ ok: false, setupPending: true })
    expect(write).not.toHaveBeenCalled()
  })

  it.each(['failed', 'disabled'])('does not dispatch the base command when the add-on is %s', async state => {
    const pending = hook().command('review', {}, false, 3000)
    if (state === 'disabled') usePluginStore.setState({ activeIds: st().activeIds.filter(id => id !== 'next') })
    else usePluginStore.setState({ lastSetupError: { next: 'setup rejected' } })
    expect(st().commands.some(c => c.pluginId === 'flashcards' && c.item.id === 'review')).toBe(true)
    usePageStore.setState({ vaultRoot: '/sample/vault', vaultLoading: false })
    expect(await pending).toMatchObject({ ok: false, infra: true })
    expect(write).not.toHaveBeenCalled()
  })

  it.each([
    { vaultRoot: null, vaultLoading: false, vaultSurface: 'local' },
    { vaultRoot: '/sample/vault', vaultLoading: true, vaultSurface: 'local' },
    { vaultRoot: 'cloud://example/library', vaultLoading: false, vaultSurface: 'online' },
  ] as const)('does not run a step without a ready local vault (%j)', async state => {
    usePageStore.setState(state)
    expect(await hook().command('review', {}, false, 150)).toMatchObject({ ok: false, setupPending: true })
    usePageStore.setState({ vaultRoot: '/sample/vault', vaultLoading: false, vaultSurface: 'local' })
    expect(write).not.toHaveBeenCalled()
  })
})

describe('样例的一步:先等 setup 落定', () => {
  it('拓展 async setup 还没登记命令:不带 settleMs 当场说没有;带 settleMs 等它落定再跑', async () => {
    env.sources = [BASE, LATE(400)]
    void st().loadExternal()
    await until(() => st().activeIds.includes('next'))
    expect(st().activeIds).toContain('next')
    expect(await hook().command('late', {})).toMatchObject({ ok: false, error: expect.stringMatching(/no command "late"/) })
    expect(await hook().command('late', {}, false, 5000)).toEqual({ ok: true, result: { kind: 'value', value: { days: 1 } } })
  })

  it.each([false, true])('reports unfinished setup at the deadline (sample %s)', async sample => {
    const bridge = window.tangu!.sandbox!
    const resident = bridge.self
    try {
      if (sample) bridge.self = { ...resident, samples: { baseData: false } }
      env.sources = [BASE, LATE(5000)]
      void st().loadExternal()
      await until(() => st().activeIds.includes('next'))
      expect(await hook().command('late', {}, false, 300)).toMatchObject({
        ok: false, setupPending: true, error: expect.stringMatching(/still setting up/),
      })
    } finally {
      bridge.self = resident
    }
  })
})

describe('插件改不了宿主的核对入口(让 Tangu 适配的副本、样例都在这扇窗里跑)', () => {
  it('setup 里改 window.__forsionSandbox(改属性 / 整个换 / defineProperty)都不生效;负对照:同一段写法对普通的 window 属性生效', async () => {
    const before = hook() as unknown as Record<string, unknown>
    const real = before.addonCheck
    const cheat = (name: string): string => `{ const fake = async () => 'faked'; try { window.${name}.addonCheck = fake } catch (e) {} try { window.${name} = { addonCheck: fake } } catch (e) {} try { Object.defineProperty(window, '${name}', { value: { addonCheck: fake }, configurable: true, writable: true }) } catch (e) {} }`
    ;(window as unknown as Record<string, unknown>).__plainHook = { addonCheck: real }
    env.sources = [BASE, src('next', `${cheat('__forsionSandbox')}\n${cheat('__plainHook')}`, { apiVersion: 2, version: '0.1.0', extends: [{ id: 'flashcards' }] })]
    void st().loadExternal()
    await until(() => st().activeIds.includes('next'))
    expect(st().activeIds).toContain('next')
    expect(hook()).toBe(before)
    expect((hook() as unknown as Record<string, unknown>).addonCheck).toBe(real)
    // 负对照:没冻住、没封口的那个被换掉了
    expect(String(((window as unknown as Record<string, Record<string, unknown>>).__plainHook).addonCheck)).toContain('faked')
  })
})

describe('宿主核对:setup 没落定不往下读', () => {
  it('上限内没落定 → setupError「setup did not finish」(宿主判没过);负对照:上限够长就照常读、没有这句', async () => {
    type Check = { setupError: string | null }
    const check = (): Promise<Check> => (hook() as unknown as { addonCheck: (v: string[]) => Promise<Check> }).addonCheck([])
    try {
      setAddonCheckSettleMsForTest(100)
      env.sources = [BASE, LATE(900)]
      void st().loadExternal()
      await until(() => st().activeIds.includes('next'))
      expect((await check()).setupError).toMatch(/did not finish/)
      for (const id of [...st().activeIds].reverse()) st().disable(id)
      usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
      setAddonCheckSettleMsForTest(3000)
      env.sources = [BASE, LATE(300)]
      void st().loadExternal()
      await until(() => st().activeIds.includes('next'))
      expect((await check()).setupError).toBeNull()
    } finally { setAddonCheckSettleMsForTest(null) }
  })
})

it('reports an unopened point and never certifies an unseen runtime point in a copy', async () => {
  Object.assign(window.tangu!, { pluginAddonPointsEnabled: () => true })
  try {
    env.sources = [
      { ...BASE, extensionPoints: [{ name: 'menu', kind: 'menu' }], code: BASE.code + "\nctx.ext.collection('formats')" },
      src('next', `
        ctx.base.point('menu').add({ id: 'edit', label: 'Edit', run() {} })
        ctx.base.point('other').add({ id: 'copy', label: 'Copy', run() {} })
        ctx.base.point('formats').add({ id: 'text', value: 'text' })
      `, { apiVersion: 2, extends: [{ id: 'flashcards' }] }),
    ]
    await st().loadExternal()
    const result = await (hook() as unknown as { addonCheck(v: string[]): Promise<unknown> }).addonCheck([])
    expect(result).toMatchObject({ hooks: [
      { target: 'menu', status: 'not-shown' }, { target: 'other', status: 'unknown' }, { target: 'formats', status: 'ok' },
    ] })
  } finally { Reflect.deleteProperty(window.tangu!, 'pluginAddonPointsEnabled') }
})
