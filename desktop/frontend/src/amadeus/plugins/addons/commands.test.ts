// @vitest-environment happy-dom
/**
 * 插件拓展第 1 期第 2 步「命令」(2026-12-05)。钉方案第五节第 2、3、4 条检查和这一步的规矩:
 *  A 检查第 2 条:同一条命令从六个入口各触发一次(命令面板 / Ribbon / 手机「⋯」/ 首方 runCommand 共用的 LCL 命令表 run、
 *    快捷键分发、设置详情页的命令按钮、Agent 调用、编码工作室发布、沙箱、开发台架),「前面问一句」取消 / 出错 / 一直不返回,
 *    原动作分别跑 0 / 1 / 1 次;「后面接一步」只在原动作跑了之后跑、拿到原动作的回执;出错和超时记到这个拓展头上。
 *  B 检查第 3 条:原动作写完文件再报错 → 只写一次、宿主不补跑、错原样给调用方、后面那一步不跑;后面那一步出错 → 调用方拿到的
 *    仍是原动作的结果;调用方不等后面那一步。
 *  C 检查第 4 条:拓展停用后命令表里那一行(标题、默认键、关键词、函数引用)和装拓展之前逐项相同,派发又是同步原样;
 *    拓展还在等「前面问一句」时被停掉 → 原动作马上跑、迟到的回答作废、不记错。
 *  D Agent 授权:缺省只在人点时跑,`{ agent: true }` 才在 Agent 调用(invoke.run 和回落到 run 两条)时跑;Agent 调用被取消回执写明。
 *  E 改样子:manifest `overlay`(没有 main.js 的拓展)和 `ctx.base.commands.overlay` 改标题 / 默认键 / 隐藏;用户设过的键优先;
 *    命令表只在改法变了时才重写;开关关着时 manifest 的改法不生效。
 *  F 等宿主确认框时 5 秒钟停表。 G 「命令还在不在」与 manifest 消毒。
 *  H Codex 评审后补的:等问一句时原插件停了不再调它的旧处理函数;Agent 标记跟到嵌套命令;深层 / 成环参数也冻结;
 *    确认框真停表(4.9 秒关框后答 false 仍算取消);后面那一步不被确认框卡住;复制失败 / 抛怪值不连累;不收按不出来的默认键;
 *    manifest 里只换键的顺序不重起拓展。
 * 负对照(实跑过,见 PR):composeCommandRun 不看 agent 标记 → D 红;askBefore 不设 5 秒 → A「一直不返回」与 F 红;
 *  runThenAfter 改成等后面那一步再回 → B「调用方不等」红;commandRows 每次新造 item → E「命令表只在改法变了时才重写」红;
 *  不跟踪确认框 → F 红;不查原插件那次装载 / 不带 Agent 标记 / 复制限 8 层 / 确认框不停表 / 后面那一步跟着确认框停表 /
 *  不核默认键 / overlay 按书写顺序比 → H 对应那条红。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AddonManifestOverlay, ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../types'

const env = vi.hoisted(() => ({
  sources: [] as ExternalPluginSource[],
  writes: [] as string[],
  confirm: null as null | (() => Promise<boolean>),
}))
vi.mock('../../api', () => ({
  amadeus: {
    listPlugins: async () => env.sources, listPages: async () => [], listFiles: async () => [],
    writeTextFile: async (p: string) => { env.writes.push(p) }, readTextFile: async () => '',
  },
}))
// 宿主确认框:真的 ctx.ui.confirm 那条路(pluginStore 的 uiConfirm → partsSurface.confirmPlugin),只把弹框换成可控的 promise
vi.mock('../partsSurface', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../partsSurface')>()),
  confirmPlugin: () => (env.confirm ? env.confirm() : Promise.resolve(true)),
}))

const { usePluginStore } = await import('../pluginStore')
const { setAddonsEnabledForTest } = await import('./flag')
const { installPluginCommandBridge } = await import('../../../pluginCommandBridge')
const { useCommandStore, useShortcuts, installHotkeys } = await import('@lcl/engine')
const { runAgentCommand } = await import('../../../agentCommands')
const { runPublish } = await import('../../../views/coding/publishEntry')
const { installSandboxHook } = await import('../../../sandbox/sandboxWindow')
const { addonFaults, resetAddonFaultsForTest } = await import('./attribution')
const { addonHooks, createAddonHookTable } = await import('./hookTable')
const { checkHookTarget } = await import('./presence')
const { ADDON_STEP_TIMEOUT_MS, AddonCommandCancelledError, resetAddonCommandsForTest } = await import('./commands')
const { sanitizeAddonOverlay } = await import('@amadeus-shared/ipc')
const { addonOverlayOf } = await import('@amadeus-shared/pluginSource')
const { createEffectScope } = await import('../effectScope')
await import('../partsSurface') // 先载好:确认框那条路是动态 import,假定时器下等不到真 I/O

const EXT = 'forsion-extend' // 编码工作室「发布」只认首方的 forsion-extend 登记的 connect.publish,所以原插件就用它
const ADDON = 'publish-backup'
const CMD = 'connect.publish'
const EID = `amadeus:${EXT}:${CMD}`
const OPEN = `amadeus:${EXT}:open`

type Ran = { via: string; a?: unknown }
type G = { __ran: Ran[]; __ctx: Record<string, PluginContext>; __onAddon?: (ctx: PluginContext) => void }
const g = globalThis as unknown as G
const st = () => usePluginStore.getState()
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const row = (id = EID) => useCommandStore.getState().commands.find((c) => c.id === id)
const title = (t: unknown): string => (typeof t === 'function' ? (t as () => string)() : String(t))

const BASE_BODY = `
  globalThis.__ctx[${JSON.stringify(EXT)}] = ctx
  ctx.registerCommand({ id: 'connect.publish', title: 'Publish', keywords: 'publish site', hotkey: 'Mod+Shift+Y',
    run: (a) => { globalThis.__ran.push({ via: 'run', a }); return 'ran' },
    invoke: { description: 'Publish the project', params: { type: 'object', properties: { target: { type: 'string' } } },
      run: (a) => { globalThis.__ran.push({ via: 'invoke', a }); return { state: 'published' } } } })
  ctx.registerCommand({ id: 'open', title: 'Open', run: (a) => { globalThis.__ran.push({ via: 'open', a }); return 'opened' },
    invoke: { description: 'Open the desk' } })
  ctx.registerCommand({ id: 'write', title: 'Write', run: async () => {
    await ctx.app.writeFile('Plugins/forsion-extend/out.md', 'x'); globalThis.__ran.push({ via: 'write' }); throw new Error('failed after writing') } })
  ctx.registerCommand({ id: 'later', title: 'Later', run: async () => { await null; globalThis.__ran.push({ via: 'later' }); return 'later' } })
  ctx.registerCommand({ id: 'outer', title: 'Outer', run: () => { globalThis.__ran.push({ via: 'outer' }); ctx.app.runCommand('amadeus:forsion-extend:inner') },
    invoke: { description: 'Run inner' } })
  ctx.registerCommand({ id: 'inner', title: 'Inner', run: () => { globalThis.__ran.push({ via: 'inner' }) } })`
const ADDON_BODY = `globalThis.__ctx[${JSON.stringify(ADDON)}] = ctx; globalThis.__onAddon && globalThis.__onAddon(ctx)`
const src = (id: string, code: string, over: Partial<ExternalPluginSource> = {}): ExternalPluginSource => ({ name: id, version: '1.0.0', apiVersion: 1, code, ...over, id })
const addonSrc = (over: Partial<ExternalPluginSource> = {}): ExternalPluginSource =>
  src(ADDON, ADDON_BODY, { apiVersion: 2, version: '0.1.0', extends: [{ id: EXT }], ...over })

async function load(opts: { overlay?: AddonManifestOverlay; code?: string; addon?: boolean; locked?: boolean } = {}) {
  env.sources = [src(EXT, BASE_BODY, { locked: opts.locked ?? true }), ...(opts.addon === false ? [] : [addonSrc({ overlay: opts.overlay, code: opts.code ?? ADDON_BODY })])]
  await st().loadExternal()
  await flush()
  return g.__ctx[ADDON]?.base
}

let uninstall: Array<() => void> = []
beforeEach(() => {
  localStorage.clear()
  useShortcuts.getState().resetAll()
  usePluginStore.setState({ plugins: [], activeIds: [], disabledIds: [], disposers: {}, lastSetupError: {}, initialized: false, commands: [], views: [], settings: [] })
  useCommandStore.setState({ commands: [] })
  env.sources = []; env.writes = []; env.confirm = null
  g.__ran = []; g.__ctx = {}; delete g.__onAddon
  window.tangu = { sandbox: { self: { pluginId: EXT } } } as unknown as typeof window.tangu
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  setAddonsEnabledForTest(true)
  uninstall = [installPluginCommandBridge(), installHotkeys()]
})
afterEach(() => {
  vi.useRealTimers()
  for (const off of uninstall) off()
  for (const id of [...st().activeIds].reverse()) st().disable(id)
  setAddonsEnabledForTest(undefined)
  resetAddonFaultsForTest()
  resetAddonCommandsForTest()
  delete window.tangu
})

// ───────────────────────────── A 检查第 2 条 ─────────────────────────────

const TARGET = { root: '/projects/quiz', projectName: 'quiz', entry: 'index.html', htmlFiles: ['index.html'] }
const sandbox = (): { command(id: string, args: unknown): Promise<{ ok: boolean }> } => (window as unknown as { __forsionSandbox: never }).__forsionSandbox
interface Entry { name: string; agent?: boolean; receipt: unknown; fire(): Promise<unknown> }
const ENTRIES: Entry[] = [
  // 命令面板、Ribbon、手机「⋯」、首方的 ctx.app.runCommand 都是 useCommandStore.run(id)(CommandPalette / Ribbon / SingleColumnHost / pluginStore runCommand)
  { name: '命令面板 · Ribbon · 手机「⋯」· 首方 runCommand(LCL 命令表 run)', receipt: 'ran', fire: async () => { useCommandStore.getState().run(EID) } },
  { name: '快捷键(installHotkeys 分发插件默认键)', receipt: 'ran',
    fire: async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', code: 'KeyY', metaKey: true, shiftKey: true })) } },
  // AmadeusPluginsTab.tsx 详情页的命令按钮:onClick={() => o.item.run()}(组件太重不在这里画,调用形状照抄)
  { name: '设置 › 插件详情页的命令按钮(store 里那一条的 item.run())', receipt: 'ran',
    fire: async () => { await st().commands.find((o) => o.pluginId === EXT && o.item.id === CMD)!.item.run() } },
  { name: 'Agent 调用(runAgentCommand → invoke.run)', agent: true, receipt: { state: 'published' }, fire: () => runAgentCommand(EID, { target: 'site' }) },
  { name: '编码工作室「发布」(runPublish)', receipt: 'ran', fire: () => runPublish(TARGET, { openHostDialog: vi.fn(), setExtendOpen: vi.fn() }) },
  { name: '沙箱(__forsionSandbox.command)', receipt: 'ran', fire: () => sandbox().command(CMD, { a: 1 }) },
  // harness.tsx 开发台架的 run(commandId):usePluginStore.commands.find(...).item.run()(只在台架页里装)
  { name: '开发台架(store 里那一条的 item.run())', receipt: 'ran', fire: async () => { await st().commands.find((o) => o.item.id === CMD)!.item.run() } },
]

describe('A 检查第 2 条:六个入口各触发一次同一条命令,前面问一句取消 / 出错 / 一直不返回 → 原动作 0 / 1 / 1 次', () => {
  it.each(ENTRIES)('$name', async (e) => {
    const base = (await load())!
    installSandboxHook()
    const opts = e.agent ? { agent: true } : undefined
    const seen: unknown[] = []
    base.commands.after(CMD, (_a, receipt) => { seen.push(receipt) }, opts)
    const originals = () => g.__ran.filter((r) => r.via === (e.agent ? 'invoke' : 'run')).length

    // ① 取消:原动作和后面那一步都不跑
    let off = base.commands.before(CMD, () => false, opts)
    const cancelled = await e.fire()
    await flush()
    expect(originals()).toBe(0)
    expect(seen).toEqual([])
    if (e.agent) expect(cancelled).toMatchObject({ ok: false, error: expect.stringContaining(`cancelled by add-on "${ADDON}"`) })
    off()

    // ② 出错:当它没装,原动作照跑一次,记一次错;后面那一步拿到原动作的回执(冻结的副本)
    off = base.commands.before(CMD, () => { throw new Error('boom') }, opts)
    await e.fire()
    await flush()
    expect(originals()).toBe(1)
    expect(seen).toEqual([e.receipt])
    if (seen[0] && typeof seen[0] === 'object') expect(Object.isFrozen(seen[0])).toBe(true)
    expect(addonFaults(ADDON).map((f) => f.message)).toEqual(['boom'])
    off()

    // ③ 一直不返回:5 秒之前原动作不跑,到点照跑一次,记一次错
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    off = base.commands.before(CMD, () => new Promise<boolean>(() => {}), opts)
    const pending = e.fire()
    await vi.advanceTimersByTimeAsync(ADDON_STEP_TIMEOUT_MS - 1)
    expect(originals()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await pending
    await flush()
    expect(originals()).toBe(2)
    expect(seen).toEqual([e.receipt, e.receipt])
    expect(addonFaults(ADDON).map((f) => f.message)).toEqual(['boom', expect.stringContaining('did not answer within 5s')])
    off()
    // 原动作每次最多一次,从没跑过两遍
    expect(g.__ran.filter((r) => r.via === 'run' || r.via === 'invoke')).toHaveLength(2)
  })
})

// ───────────────────────────── B 检查第 3 条 ─────────────────────────────

describe('B 检查第 3 条:原动作出错不补跑;后面那一步出错不改回执;调用方不等后面那一步', () => {
  it('原动作写完文件再报错:文件只写一次、错原样给调用方、后面那一步不跑、前面那一步只问一次', async () => {
    const base = (await load())!
    const asked = vi.fn(() => true), after = vi.fn()
    base.commands.before('write', asked)
    base.commands.after('write', after)
    const item = st().commands.find((o) => o.item.id === 'write')!.item
    await expect(item.run()).rejects.toThrow('failed after writing')
    await flush()
    expect(env.writes).toEqual(['Plugins/forsion-extend/out.md'])
    expect(g.__ran.filter((r) => r.via === 'write')).toHaveLength(1)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(after).not.toHaveBeenCalled()
    expect(addonFaults(ADDON)).toEqual([]) // 原插件自己的错不算到拓展头上
  })

  it('后面那一步出错:调用方拿到的仍是原动作的结果(同步命令照旧同步回),错记到拓展头上', async () => {
    const base = (await load())!
    base.commands.after(CMD, () => { throw new Error('backup failed') })
    base.commands.after(CMD, async () => { throw new Error('backup failed later') })
    const item = st().commands.find((o) => o.item.id === CMD)!.item
    expect(item.run({ x: 1 })).toBe('ran') // 只有后面那一步时不变成 promise
    expect(await runAgentCommand(EID, { target: 'site' })).toEqual({ ok: true, state: 'published' }) // 没标 agent:Agent 调用不跑它
    await flush()
    expect(addonFaults(ADDON).map((f) => f.message)).toEqual(['backup failed', 'backup failed later'])
  })

  it('调用方不等后面那一步:原动作(同步 / 异步)做完回执就交回;后面那一步卡住 5 秒后接着跑下一个拓展的那一步(不算错)', async () => {
    const base = (await load())!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    /** 原动作做完、后面那一步还卡着的时候,调用方拿没拿到结果(拿不到就是 'still waiting',不会挂到用例超时)。 */
    const settled = (p: unknown): Promise<unknown> => Promise.race([Promise.resolve(p), flush().then(() => 'still waiting')])
    const order: string[] = []
    for (const id of [CMD, 'later']) {
      base.commands.after(id, () => { order.push(`${id}:slow`); return new Promise<void>(() => {}) })
      base.commands.after(id, () => { order.push(`${id}:next`) })
    }
    base.commands.before(CMD, () => { order.push('before') })
    const item = (id: string) => st().commands.find((o) => o.item.id === id)!.item
    expect(await settled(item(CMD).run())).toBe('ran')
    expect(await settled(item('later').run())).toBe('later')
    await flush()
    expect(order).toEqual(['before', `${CMD}:slow`, 'later:slow'])
    await vi.advanceTimersByTimeAsync(ADDON_STEP_TIMEOUT_MS)
    await flush()
    expect(order).toEqual(['before', `${CMD}:slow`, 'later:slow', `${CMD}:next`, 'later:next'])
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('拓展拿到的参数是冻结的副本:问一句改不了原动作收到的参数', async () => {
    const base = (await load())!
    base.commands.before(CMD, (a) => { try { (a as { x: number }).x = 2 } catch { /* 冻结的 */ } })
    const item = st().commands.find((o) => o.item.id === CMD)!.item
    const args = { x: 1, nested: { y: 1 } }
    await item.run(args)
    expect(g.__ran[0].a).toBe(args)
    expect(args).toEqual({ x: 1, nested: { y: 1 } })
  })
})

// ───────────────────────────── C 检查第 4 条 ─────────────────────────────

describe('C 检查第 4 条:拓展停用后那条命令和装拓展之前逐项相同;等某一步时被停掉,迟到的回答作废', () => {
  const snapshot = (id = EID) => {
    const c = row(id)
    return c && { title: title(c.title), hotkey: c.hotkey, keywords: c.keywords, run: c.run, invoke: c.invoke, checked: c.checked, more: c.moreGroup?.id }
  }

  it('标题、默认键、关键词、函数引用、隐藏的那条、派发结果都回到装拓展之前', async () => {
    g.__onAddon = (ctx) => {
      ctx.base!.commands.before(CMD, () => true)
      ctx.base!.commands.after(CMD, () => { g.__ran.push({ via: 'after' }) })
      ctx.base!.commands.overlay(CMD, { title: 'Publish + backup', hotkey: 'Mod+Shift+J' })
      ctx.base!.commands.overlay('open', { hidden: true })
    }
    usePluginStore.setState({ disabledIds: [ADDON] })
    await load()
    const before = { cmd: snapshot(), open: snapshot(OPEN), table: useCommandStore.getState().commands.map((c) => c.id) }
    expect(before.cmd).toMatchObject({ title: 'Publish', hotkey: 'mod+shift+y' })

    st().enable(ADDON)
    await flush()
    expect(snapshot()).toMatchObject({ title: 'Publish + backup', hotkey: 'mod+shift+j' })
    expect(row(OPEN)).toBeUndefined()

    st().disable(ADDON)
    await flush()
    expect(snapshot()).toEqual(before.cmd) // 同一个 run / invoke 函数、同样的标题和键
    expect(snapshot(OPEN)).toEqual(before.open)
    expect(useCommandStore.getState().commands.map((c) => c.id)).toEqual(before.table)
    // 派发:同步原样回、拓展那几步不跑
    expect(row()!.run()).toBe('ran')
    await flush()
    expect(g.__ran.map((r) => r.via)).toEqual(['run'])
    expect(addonHooks.byBase(EXT)).toEqual([])
  })

  it('拓展还在等前面那一步时被停掉:原动作马上照跑(不等 5 秒),迟到的「取消」作废,不记错', async () => {
    const base = (await load())!
    let answer!: (v: boolean) => void
    base.commands.before(CMD, () => new Promise<boolean>((r) => { answer = r }))
    const item = st().commands.find((o) => o.item.id === CMD)!.item
    const p = item.run()
    await flush()
    expect(g.__ran).toEqual([])
    st().disable(ADDON)
    expect(await p).toBe('ran')
    answer(false)
    await flush()
    expect(g.__ran.map((r) => r.via)).toEqual(['run'])
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('撤销函数:撤了之后下一次派发就不再经过它;原插件 setup 只跑过一次', async () => {
    const base = (await load())!
    const step = vi.fn()
    const off = base.commands.after(CMD, step)
    row()!.run(); await flush()
    off(); off()
    row()!.run(); await flush()
    expect(step).toHaveBeenCalledTimes(1)
    expect(g.__ran.filter((r) => r.via === 'run')).toHaveLength(2)
  })
})

// ───────────────────────────── D Agent 授权 ─────────────────────────────

describe('D Agent 授权:拓展那一步不继承原命令的 Agent 授权', () => {
  it('缺省只在人点时跑;{ agent: true } 才在 Agent 调用时跑(invoke.run 与回落到 run 两条)', async () => {
    const base = (await load())!
    const human = { before: vi.fn(), after: vi.fn() }, agent = { before: vi.fn(), after: vi.fn() }
    for (const id of [CMD, 'open']) {
      base.commands.before(id, human.before)
      base.commands.after(id, human.after)
      base.commands.before(id, agent.before, { agent: true })
      base.commands.after(id, agent.after, { agent: true })
    }
    expect(await runAgentCommand(EID, { target: 'site' })).toEqual({ ok: true, state: 'published' })
    expect(await runAgentCommand(OPEN)).toEqual({ ok: true }) // 回落到 run:参数照旧是 undefined,返回值照旧不进回执
    await flush()
    expect(g.__ran).toEqual([{ via: 'invoke', a: { target: 'site' } }, { via: 'open', a: undefined }])
    expect(human.before).not.toHaveBeenCalled()
    expect(human.after).not.toHaveBeenCalled()
    expect(agent.before).toHaveBeenCalledTimes(2)
    expect(agent.after.mock.calls.map((c) => c[1])).toEqual([{ state: 'published' }, 'opened'])
    // 人点:两种都跑
    useCommandStore.getState().run(OPEN)
    await flush()
    expect(human.before).toHaveBeenCalledTimes(1)
    expect(human.after).toHaveBeenCalledTimes(1)
    expect(agent.before).toHaveBeenCalledTimes(3)
  })

  it('Agent 调用被取消:回执写明被哪个拓展取消(不能报成做成了);人点的取消安静地回 undefined', async () => {
    const base = (await load())!
    base.commands.before('open', () => false, { agent: true })
    const r = await runAgentCommand(OPEN)
    expect(r.ok).toBe(false)
    expect(r.error).toContain(new AddonCommandCancelledError('open', ADDON).message)
    expect(await st().commands.find((o) => o.item.id === 'open')!.item.run()).toBeUndefined()
    expect(g.__ran).toEqual([])
  })
})

// ───────────────────────────── E 改样子 ─────────────────────────────

describe('E 改标题 / 默认键 / 隐藏', () => {
  const OVERLAY: AddonManifestOverlay = { commands: { [CMD]: { title: { zh: '发布并备份', en: 'Publish and back up' }, hotkey: 'Mod+Shift+J' }, open: { hidden: true } } }

  it('manifest overlay(没有 main.js 的拓展照样装上):标题跟语言、默认键换了、隐藏的那条不进命令表 / Agent 目录', async () => {
    await load({ overlay: OVERLAY, code: '' })
    expect(st().activeIds).toContain(ADDON)
    expect(title(row()!.title)).toBe('发布并备份')
    expect(row()!.hotkey).toBe('mod+shift+j')
    expect(row(OPEN)).toBeUndefined()
    expect(await runAgentCommand(OPEN)).toMatchObject({ ok: false, error: expect.stringContaining('no such command') })
    // 新默认键能按出这条命令(派发照样经过包装);旧默认键不再是它的
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', code: 'KeyY', metaKey: true, shiftKey: true }))
    await flush()
    expect(g.__ran.map((r) => r.via)).toEqual(['run'])
    // 隐藏只是不进命令表:store 里还在(原插件自己的按钮、沙箱照常能调)
    expect(st().commands.some((o) => o.item.id === 'open')).toBe(true)
  })

  it('用户自己给这条命令设过的键永远优先(这里改的只是默认键)', async () => {
    useShortcuts.getState().setOverride(EID, 'mod+alt+k')
    await load({ overlay: OVERLAY, code: '' })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', metaKey: true, shiftKey: true }))
    await flush()
    expect(g.__ran).toEqual([])
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, altKey: true }))
    await flush()
    expect(g.__ran.map((r) => r.via)).toEqual(['run'])
  })

  it('代码那扇门 ctx.base.commands.overlay:登记后下一拍命令表跟上,撤了回到原样;同一字段后登记的覆盖先登记的', async () => {
    const base = (await load())!
    const offA = base.commands.overlay(CMD, { title: 'A', hotkey: null })
    const offB = base.commands.overlay(CMD, { title: () => 'B' })
    await flush()
    expect(title(row()!.title)).toBe('B')
    expect(row()!.hotkey).toBeUndefined()
    offB(); await flush()
    expect(title(row()!.title)).toBe('A')
    offA(); await flush()
    expect(title(row()!.title)).toBe('Publish')
    expect(row()!.hotkey).toBe('mod+shift+y')
    expect(() => base.commands.overlay(CMD, { title: 3 } as never)).toThrow(TypeError)
    expect(() => base.commands.before('', () => {})).toThrow(TypeError)
  })

  it('命令表只在改法变了时才重写:登记一个不改样子的挂接、或重同步一次,命令表那一行还是同一个对象', async () => {
    const base = (await load({ overlay: OVERLAY, code: '' }))
    void base
    const first = row()
    expect(first).toBeDefined()
    // 别的挂接(前后步)登记 / 撤销不碰命令表
    const scope = createEffectScope('someone')
    const { revoke } = addonHooks.register({ addonId: 'someone', baseId: EXT, kind: 'command-after', target: { name: CMD } }, scope)
    revoke()
    // 插件表变了(别的插件进出)也会重同步一次:改法没变,行还是同一个
    usePluginStore.setState({ plugins: [...st().plugins] })
    await flush()
    expect(row()).toBe(first)
  })

  it('开关关着:manifest 的改法不生效、命令不包一层(store 里就是插件交来的那个对象)', async () => {
    setAddonsEnabledForTest(false)
    await load({ overlay: OVERLAY, code: '' })
    expect(title(row()!.title)).toBe('Publish')
    expect(row()!.hotkey).toBe('mod+shift+y')
    expect(row(OPEN)).toBeDefined()
    expect(addonHooks.byBase(EXT)).toEqual([])
  })
})

// ───────────────────────────── F 等确认框时停表 ─────────────────────────────

describe('F 前面问一句开着宿主确认框:等多久都行;框关了还不回才开始算 5 秒', () => {
  it('确认框开着 60 秒:原动作没跑、没记错;用户点「取消」→ 这一次取消', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const base = (await load())!
    let answer!: (v: boolean) => void
    env.confirm = () => new Promise<boolean>((r) => { answer = r })
    const ui = g.__ctx[ADDON].ui!
    base.commands.before(CMD, async () => ui.confirm!({ title: 'Back up first?' }))
    const p = row()!.run()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(g.__ran).toEqual([])
    expect(addonFaults(ADDON)).toEqual([])
    answer(false)
    await p
    await flush()
    expect(g.__ran).toEqual([])
  })

  it('确认框关了、这一步还卡着 → 再等 5 秒照跑原动作并记一次错', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const base = (await load())!
    let answer!: (v: boolean) => void
    env.confirm = () => new Promise<boolean>((r) => { answer = r })
    const ui = g.__ctx[ADDON].ui!
    base.commands.before(CMD, async () => { await ui.confirm!({ title: 'Back up first?' }); await new Promise(() => {}) })
    const p = row()!.run()
    await vi.advanceTimersByTimeAsync(20_000)
    answer(true)
    await flush()
    await vi.advanceTimersByTimeAsync(ADDON_STEP_TIMEOUT_MS - 1)
    expect(g.__ran).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await p
    expect(g.__ran.map((r) => r.via)).toEqual(['run'])
    expect(addonFaults(ADDON)).toHaveLength(1)
  })

  it('原插件自己的 ctx.ui.confirm 没被换(只换拓展那一份)', async () => {
    await load()
    expect(g.__ctx[ADDON].ui).not.toBe(g.__ctx[EXT].ui)
    expect(g.__ctx[ADDON].ui!.confirm).not.toBe(g.__ctx[EXT].ui!.confirm)
  })
})

// ───────────────────────────── G 还在不在 / 消毒 ─────────────────────────────

describe('G 「命令还在不在」与 manifest 消毒', () => {
  it('此刻登记着 → present;没登记:原插件还没落定 = 还没出现,落定了 = 没了;optional 记在挂接上(第 5 步只跳过这一条)', () => {
    const t = createAddonHookTable()
    const scope = createEffectScope('a')
    const mk = (name: string, optional?: boolean) => t.register({ addonId: 'a', baseId: 'fc', kind: 'command-after', target: { name }, ...(optional ? { optional } : {}) }, scope).hook
    const commands = [{ pluginId: 'fc', item: { id: 'export' } }]
    expect(checkHookTarget(mk('export'), { commands })).toBe('present')
    expect(checkHookTarget(mk('renamed'), { commands })).toBe('not-yet')
    expect(checkHookTarget(mk('renamed'), { commands, settledBases: ['other'] })).toBe('not-yet')
    expect(checkHookTarget(mk('renamed'), { commands, settledBases: ['fc'] })).toBe('absent')
    expect(mk('maybe', true).optional).toBe(true)
  })

  it('ctx.base.commands 的 optional / agent 照实记进挂接表', async () => {
    const base = (await load())!
    base.commands.after(CMD, () => {}, { optional: true, agent: true })
    expect(addonHooks.byAddon(ADDON, 'command-after')[0]).toMatchObject({ baseId: EXT, target: { name: CMD }, optional: true, agent: true })
  })

  it('sanitizeAddonOverlay:逐条丢坏的、不整个拒;hidden 只认 true;{ zh, en } 缺一边用另一边;只有拓展包才读', () => {
    expect(sanitizeAddonOverlay(undefined)).toBeUndefined()
    expect(sanitizeAddonOverlay({ commands: [] })).toBeUndefined()
    expect(sanitizeAddonOverlay({ commands: {
      export: { title: { zh: '导出卡组' }, hotkey: 'mod+shift+e' },
      'start-review': { hidden: true },
      gone: { hotkey: null },
      bad1: 'x', bad2: { hidden: 'yes' }, '__proto__': { hidden: true }, 'has space': { hidden: true },
    } })).toEqual({ commands: {
      export: { title: { zh: '导出卡组', en: '导出卡组' }, hotkey: 'mod+shift+e' },
      'start-review': { hidden: true },
      gone: { hotkey: null },
    } })
    // 第 2 期第 2 步:optional 只认字面 true,只跟着有改法的那条走(光有 optional 的那条照旧丢掉)
    expect(sanitizeAddonOverlay({ commands: {
      a: { hidden: true, optional: true }, b: { hidden: true, optional: 'yes' }, c: { optional: true },
    } })).toEqual({ commands: { a: { hidden: true, optional: true }, b: { hidden: true } } })
    const overlay = { commands: { a: { hidden: true } } }
    expect(addonOverlayOf({ apiVersion: 2, extends: { id: 'fc' }, overlay })).toEqual(overlay)
    expect(addonOverlayOf({ apiVersion: 1, overlay })).toBeUndefined()
    expect(addonOverlayOf({ apiVersion: 1, extends: { id: 'fc' }, overlay })).toBeUndefined()
  })
})

// ───────────────────────────── H Codex 评审后补的 ─────────────────────────────

describe('H 评审后补的边界', () => {
  it('等前面那一步时原插件停了:不再调它已经撤掉的处理函数(人点回 undefined);只停拓展时原插件照跑', async () => {
    const base = (await load({ locked: false }))! // 锁着的首方包停不掉
    let answer!: (v: boolean) => void
    base.commands.before(CMD, () => new Promise<boolean>((r) => { answer = r }))
    const p = row()!.run()
    await flush()
    st().disable(EXT) // 连带先停拓展(它那一条撤了 → 不再等),再停原插件
    expect(await p).toBeUndefined()
    answer(true)
    await flush()
    expect(g.__ran).toEqual([])
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('Agent 发起、隔了一拍才跑的原动作里再经 runCommand 跑的命令,也按 Agent 算(只在人点时跑的那一步不跑)', async () => {
    const base = (await load())!
    base.commands.before('outer', async () => { await null; return true }, { agent: true })
    const humanOnly = vi.fn()
    base.commands.before('inner', humanOnly)
    expect(await runAgentCommand(`amadeus:${EXT}:outer`)).toEqual({ ok: true })
    await flush()
    expect(g.__ran.map((r) => r.via)).toEqual(['outer', 'inner'])
    expect(humanOnly).not.toHaveBeenCalled()
  })

  it('参数再深、成环也是冻结的副本:改不到原动作收到的那一份', async () => {
    const base = (await load())!
    const deep: Record<string, unknown> = {}
    let node = deep
    for (let i = 0; i < 12; i++) { const next: Record<string, unknown> = {}; node.next = next; node = next }
    node.leaf = 'original'
    const cyclic: Record<string, unknown> = { deep }
    cyclic.self = cyclic
    base.commands.before(CMD, (a) => {
      let n = (a as { deep: Record<string, unknown> }).deep
      while (n.next) n = n.next as Record<string, unknown>
      try { n.leaf = 'changed' } catch { /* 冻结的 */ }
      expect((a as { self: unknown }).self).toBe(a)
    })
    await row()!.run(cyclic)
    expect(node.leaf).toBe('original')
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('确认框在 4.9 秒关上、0.2 秒后答 false:仍算取消(框关了重新给满 5 秒),不记错', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const base = (await load())!
    let answer!: (v: boolean) => void
    env.confirm = () => new Promise<boolean>((r) => { answer = r })
    const ui = g.__ctx[ADDON].ui!
    base.commands.before(CMD, async () => {
      await ui.confirm!({ title: 'Sure?' })
      await new Promise((r) => setTimeout(r, 200))
      return false
    })
    const p = row()!.run()
    await vi.advanceTimersByTimeAsync(4900)
    answer(true)
    await vi.advanceTimersByTimeAsync(200)
    await p
    await flush()
    expect(g.__ran).toEqual([])
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('后面那一步开着确认框不关:不卡住下一个拓展的那一步(5 秒后接着跑)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const base = (await load())!
    env.confirm = () => new Promise<boolean>(() => {})
    const ui = g.__ctx[ADDON].ui!
    const next = vi.fn()
    base.commands.after(CMD, () => ui.confirm!({ title: 'Back up?' }).then(() => {}))
    base.commands.after(CMD, next)
    expect(row()!.run()).toBe('ran')
    await vi.advanceTimersByTimeAsync(ADDON_STEP_TIMEOUT_MS)
    await flush()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('参数 / 回执复制不了(Proxy)或带抛错的 getter:不调 getter;复制不了就跳过拓展那几步,不记到拓展头上', async () => {
    const base = (await load())!
    const step = vi.fn()
    base.commands.before(CMD, step)
    const nasty = new Proxy({}, { ownKeys() { throw new Error('no keys') } })
    expect(await row()!.run(nasty as Record<string, unknown>)).toBe('ran')
    expect(step).not.toHaveBeenCalled()
    const getter = Object.defineProperty({ ok: 1 }, 'boom', { enumerable: true, get() { throw new Error('getter') } })
    await row()!.run(getter)
    expect(step).toHaveBeenCalledWith({ ok: 1 })
    expect(addonFaults(ADDON)).toEqual([])
  })

  it('拓展抛出的东西变不成文字(Object.create(null)):照样当出错记一笔,不等到超时', async () => {
    const base = (await load())!
    base.commands.before(CMD, () => { throw Object.create(null) })
    expect(await row()!.run()).toBe('ran')
    await flush()
    expect(addonFaults(ADDON).map((f) => f.message)).toEqual(['(an error that cannot be shown as text)'])
  })

  it('按不出来的默认键不收:代码那扇门报 TypeError;manifest 里的只丢这一项、原插件的键照旧、只警告不记错(不进熔断)', async () => {
    const base = (await load({ overlay: { commands: { [CMD]: { title: 'Renamed', hotkey: 'Shift+E' } } } }))!
    expect(title(row()!.title)).toBe('Renamed')
    expect(row()!.hotkey).toBe('mod+shift+y')
    expect(addonFaults(ADDON)).toEqual([])
    expect(vi.mocked(console.warn).mock.calls.some((c) => String(c[0]).includes('needs Mod'))).toBe(true)
    expect(() => base.commands.overlay(CMD, { hotkey: 'Shift+E' })).toThrow(TypeError)
  })

  it('manifest 里只换了键的顺序:不重起拓展(setup 只跑一次)', async () => {
    let setups = 0
    g.__onAddon = () => { setups++ }
    const a: AddonManifestOverlay = { commands: { [CMD]: { title: 'T', hotkey: 'Mod+Shift+J' }, open: { hidden: true } } }
    const b: AddonManifestOverlay = { commands: { open: { hidden: true }, [CMD]: { hotkey: 'Mod+Shift+J', title: 'T' } } }
    await load({ overlay: a })
    env.sources = [env.sources[0], addonSrc({ overlay: b })]
    await st().reloadExternal()
    await flush()
    expect(setups).toBe(1)
  })
})
