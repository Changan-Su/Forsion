// @vitest-environment happy-dom
/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 3 步):宿主按拓展状态点名(addons/engineHalf.ts)。钉:
 *  ① 状态 → 点不点名的全表(状态全集逐个定,和 ADDON_RUNNING_STATES 一致);
 *  ② 名单 = 目录名原样、完整、去重、排序;不发 manifest id、不发路径;开发副本 / 没有目录名的照实记「没装上」;
 *  ③ 404 / supported:false / 别的非 200 / 没连上 / PUT 没成功 → 不显示成已装上;has.tanguPlugins 却没有引擎插件也算没装上;
 *  ④ 引擎启动 / 重连后一定重发;状态没变不重发;装包换版后重发;连着的变化合并成一次;
 *  ⑤ 开关关着:引擎名单里还有上次的才发一次空名单,之后不再发;不是主窗口什么都不发;
 *  ⑥ 设置浮窗(另一个渲染进程)读主窗口发布的记录;开关关着一个 key 不读不写;
 *  ⑦ 飞行中引擎重启 / 清单变得不完整:那份回报作废;
 *  ⑧ 清单不完整:在引擎名单上增减 —— 看得见且该跑的加上、看得见且不该跑的去掉(含被开发副本遮住的安装版)、看不见的留着;
 *     引擎重启后照样重新点名;记录不停在旧的「装上了」;恢复完整后整份替换。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { translate } from '../../../i18n'
import { addonPackageOf, type PluginAddonPackageReport, type PluginAddonsOutcome, type PluginAddonsReport } from '../../../services/backendService'
import type { EngineTarget } from '../../../services/engine/targets'
import { ADDON_STATES, ADDON_RUNNING_STATES } from './state'
import type { AddonState } from './types'
import {
  ADDON_ENGINE_NOMINATE, ADDON_ENGINE_RECORDS_KEY, addonEngineFolders, addonEngineIdleForTest, addonEngineNote, addonEngineRecords, addonEngineReinstalled, attachAddonEngineHost, mergeAddonEngineList, planAddonEngines,
  resetAddonEngineForTest, scheduleAddonEngineSync, useAddonEngine, type AddonEngineCandidate, type AddonEngineHost,
} from './engineHalf'

const pkg = (folder: string, extra: Partial<PluginAddonPackageReport> = {}): PluginAddonPackageReport => ({
  folder, id: `${folder}-id`, extends: ['flashcards'], nominated: true, has: { tanguPlugins: true, skills: true, agents: false },
  enginePlugins: [{ id: 'kit', state: 'active', needsRestart: false }], tools: ['kit_lookup'], skills: ['kit-skill'], mcpServers: [], skipped: [], needsRestart: false, ...extra,
})
const report = (folders: readonly string[], extra: Partial<PluginAddonsReport> = {}): PluginAddonsReport => ({ nominated: [...folders], packages: folders.map((f) => pkg(f)), ignored: [], ...extra })
const ok = (r: PluginAddonsReport): PluginAddonsOutcome => ({ kind: 'ok', report: r })
const cand = (id: string, state: AddonState | null = 'running', extra: Partial<AddonEngineCandidate> = {}): AddonEngineCandidate => ({ id, dir: `Market-${id}`, version: '1.0.0', state, ...extra })

describe('① 状态 → 点不点名', () => {
  it('状态全集逐个定了,没有漏的也没有多的', () => {
    expect(Object.keys(ADDON_ENGINE_NOMINATE).sort()).toEqual([...ADDON_STATES].sort())
  })
  it('点名的正好是「在跑」的那几个(含部分在跑);留位的确认 / 合并、mismatch 等其余全部不点名', () => {
    for (const s of ADDON_STATES) expect([s, ADDON_ENGINE_NOMINATE[s]]).toEqual([s, ADDON_RUNNING_STATES.has(s)])
    // PR 里那张表(逐个写出来,表一改这里必须跟着改)
    expect(Object.entries(ADDON_ENGINE_NOMINATE).filter(([, v]) => v).map(([k]) => k).sort())
      .toEqual(['data-changed', 'not-shown', 'partial', 'running', 'unchecked', 'waiting'])
  })
  it('每个状态单独跑一遍计划:点名的进名单,不点名的既不进名单也不记录', () => {
    for (const s of ADDON_STATES) {
      const p = planAddonEngines([cand('kit', s)])
      expect([s, p.addons]).toEqual([s, ADDON_ENGINE_NOMINATE[s] ? ['Market-kit'] : []])
      expect([s, p.missing.size]).toEqual([s, 0])
    }
  })
})

describe('② 名单内容', () => {
  it('目录名原样(不改大小写)、去重、排序;不发 manifest id、不发路径', () => {
    const p = planAddonEngines([
      cand('b', 'running', { dir: 'market-BBB' }),
      cand('a', 'partial', { dir: 'Market-aaa' }),
      cand('a2', 'waiting', { dir: 'Market-aaa' }),
      cand('c', 'off', { dir: 'market-ccc' }),
    ])
    expect(p.addons).toEqual(['Market-aaa', 'market-BBB'])
    expect(p.addons).not.toContain('a')
    expect(p.missing.size).toBe(0)
  })
  it('开发副本 → 没装上(dev-copy);目录名带路径 / 空 / 点开头 → 没装上(not-found);状态算不出来 → 没装上(unknown);都不进名单', () => {
    const p = planAddonEngines([
      cand('dev', 'running', { dev: true, dir: 'my-addon' }),
      cand('path', 'running', { dir: 'plugins/x' }),
      cand('win', 'running', { dir: 'a\\b' }),
      cand('none', 'running', { dir: undefined }),
      cand('dot', 'running', { dir: '.hidden' }),
      cand('lost', null),
      cand('fine', 'running'),
    ])
    expect(p.addons).toEqual(['Market-fine'])
    expect(Object.fromEntries(p.missing)).toEqual({ dev: 'dev-copy', path: 'not-found', win: 'not-found', none: 'not-found', dot: 'not-found', lost: 'unknown' })
  })
  it('内容键:名单一样但版本变了(装包 / 换版)→ 键变了', () => {
    expect(planAddonEngines([cand('a')]).key).toBe(planAddonEngines([cand('a')]).key)
    expect(planAddonEngines([cand('a', 'running', { version: '1.0.1' })]).key).not.toBe(planAddonEngines([cand('a')]).key)
  })
})

describe('③ 回报落到每个拓展上:没成功不显示成已装上', () => {
  const plan = planAddonEngines([cand('kit')])
  it('404 / supported:false / 别的非 200 / 没连上 / 外接引擎 → missing,带原因', () => {
    expect(addonEngineRecords(plan, { kind: 'old-engine' }).kit).toEqual({ folder: 'Market-kit', outcome: 'missing', miss: 'old-engine' })
    expect(addonEngineRecords(plan, { kind: 'unsupported', reason: 'multi-account' }).kit).toEqual({ folder: 'Market-kit', outcome: 'missing', miss: 'unsupported', detail: 'multi-account' })
    expect(addonEngineRecords(plan, { kind: 'refused', status: 500 }).kit).toEqual({ folder: 'Market-kit', outcome: 'missing', miss: 'unsupported', detail: 'HTTP 500' })
    expect(addonEngineRecords(plan, { kind: 'unreachable', error: 'x' }).kit.outcome).toBe('missing')
    expect(addonEngineRecords(plan, { kind: 'not-local' }).kit.miss).toBe('not-local')
  })
  it('引擎收了 → installed;回报里没有 / nominated:false → not-found(带 ignored 的原因,如 superseded)', () => {
    expect(addonEngineRecords(plan, ok(report(['Market-kit']))).kit.outcome).toBe('installed')
    const gone = addonEngineRecords(plan, ok({ nominated: [], packages: [], ignored: [{ entry: 'Market-kit', reason: 'superseded' }] })).kit
    expect(gone).toEqual({ folder: 'Market-kit', outcome: 'missing', miss: 'not-found', detail: 'superseded' })
    expect(addonEngineRecords(plan, ok({ nominated: [], packages: [pkg('Market-kit', { nominated: false })], ignored: [] })).kit.miss).toBe('not-found')
  })
  it('has.tanguPlugins:true 但 enginePlugins 为空(且没技能)→ not-recognized;引擎插件都没跑起来且没有技能 → engine-failed', () => {
    const one = (extra: Partial<PluginAddonPackageReport>) => addonEngineRecords(plan, ok({ nominated: ['Market-kit'], packages: [pkg('Market-kit', extra)], ignored: [] })).kit
    expect(one({ enginePlugins: [], skills: [] }).miss).toBe('not-recognized')
    expect(one({ enginePlugins: [{ id: 'kit', state: 'failed' }], skills: [] })).toMatchObject({ outcome: 'missing', miss: 'engine-failed', detail: 'kit: failed' })
  })
  it('装上了 = 有引擎插件在跑(或等重启)、或带进了技能 / MCP;什么都没装上(全撞名)→ engine-failed,细节写跳过的', () => {
    const one = (extra: Partial<PluginAddonPackageReport>) => addonEngineRecords(plan, ok({ nominated: ['Market-kit'], packages: [pkg('Market-kit', extra)], ignored: [] })).kit
    expect(one({ enginePlugins: [{ id: 'kit', state: 'pending' }], skills: [] }).outcome).toBe('installed')
    expect(one({ enginePlugins: [{ id: 'kit', state: 'failed' }], skills: ['local:kit-skill'] }).outcome).toBe('installed')
    expect(one({ enginePlugins: [], has: { skills: false }, skills: [], mcpServers: ['kit-mcp'] }).outcome).toBe('installed')
    const none = one({ enginePlugins: [], has: { tanguPlugins: false, skills: true }, skills: [], skipped: [{ kind: 'skill', name: 'kit-skill' }] })
    expect(none).toMatchObject({ outcome: 'missing', miss: 'engine-failed', detail: 'skill kit-skill: skipped' })
  })
  it('回报解码:形状不对的字段丢掉,nominated 不是 true 就当没点上', () => {
    expect(addonPackageOf({ folder: 'K', nominated: 'yes', tools: ['a', 1], enginePlugins: [{ id: 'k', state: 'active' }, { id: 2 }], skills: 'x' }))
      .toEqual({ folder: 'K', nominated: false, tools: ['a'], enginePlugins: [{ id: 'k', state: 'active' }] })
    expect(addonPackageOf({ nominated: true })).toBeNull()
    expect(addonPackageOf(null)).toBeNull()
  })
  it('界面那句小字:没装上 = 「工具和技能没装上:原因」(原因的细节进 title);装上了没有字;要重启才生效另一句', () => {
    const note = addonEngineNote('kit', addonEngineRecords(plan, { kind: 'unsupported', reason: 'plugins-dir' }))
    expect(note?.text).toBe(translate('settings.amadeusPlugins.addons.engine.missing', { reason: translate('settings.amadeusPlugins.addons.engine.why.unsupported') }))
    expect(note?.title).toBe('plugins-dir')
    expect(note?.text).not.toContain('settings.amadeusPlugins')
    expect(addonEngineNote('kit', addonEngineRecords(plan, ok(report(['Market-kit']))))).toBeUndefined()
    const restart = addonEngineNote('kit', addonEngineRecords(plan, ok({ nominated: ['Market-kit'], packages: [pkg('Market-kit', { needsRestart: true })], ignored: [] })))
    expect(restart?.text).toBe(translate('settings.amadeusPlugins.addons.engine.restart'))
    expect(addonEngineNote('other', {})).toBeUndefined()
    expect(addonEngineNote('constructor', {})).toBeUndefined()
  })
})

// ── 主窗口里的点名循环 ─────────────────────────────────────────────────

const TARGET = { base: 'http://127.0.0.1:0' } as unknown as EngineTarget

interface Fake {
  host: AddonEngineHost
  calls: Array<string[] | 'GET' | 'RESCAN'>
  changed: number
  subs: number
  set(o: Partial<FakeState>): void
}
interface FakeState {
  enabled: boolean
  main: boolean
  ready: boolean
  complete: boolean
  folders: string[]
  shadowed: string[]
  local: boolean
  target: EngineTarget | null
  cands: AddonEngineCandidate[]
  get: () => PluginAddonsOutcome
  put: (addons: string[]) => PluginAddonsOutcome
}

function fake(init: Partial<FakeState> = {}): Fake {
  const st: FakeState = {
    enabled: true, main: true, ready: true, complete: true, folders: [], shadowed: [], local: true, target: TARGET, cands: [cand('kit')],
    get: () => ok(report([])), put: (addons) => ok(report(addons)), ...init,
  }
  const f: Fake = {
    calls: [], changed: 0, subs: 0,
    set: (o) => Object.assign(st, o),
    host: {
      enabled: () => st.enabled,
      isMain: () => st.main,
      ready: () => st.ready,
      complete: () => st.complete,
      folders: () => ({ known: [...st.folders, ...st.shadowed], shadowed: st.shadowed }),
      local: () => st.local,
      target: async () => st.target,
      candidates: () => st.cands,
      call: async (_t, addons) => {
        f.calls.push(addons ? [...addons] : 'GET')
        return addons ? st.put([...addons]) : st.get()
      },
      changed: () => { f.changed++ },
      subscribe: () => { f.subs++; return () => {} },
    },
  }
  attachAddonEngineHost(f.host)
  return f
}

/** 等计时器(去抖 / 重试都设成 0)和串行链都走完。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 1))
    await addonEngineIdleForTest()
  }
}

describe('④ 什么时候发', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())

  it('开着:先探测再整份点名;状态没变不重发;引擎重启 / 重连(ready)一定重发', async () => {
    const f = fake()
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit']])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ folder: 'Market-kit', outcome: 'installed' })
    expect(f.changed).toBe(1)
    expect(f.subs).toBe(1)
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toHaveLength(2) // 没变不重发
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit'], 'GET', ['Market-kit']]) // 名单只在引擎内存里:重连后照发
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toHaveLength(6)
    expect(f.subs).toBe(1) // 订阅只挂一次
  })
  it('状态变了 → 整份重发(关掉的拓展从名单里拿掉);装包换版 → 重发', async () => {
    const f = fake({ cands: [cand('kit'), cand('two')] })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-kit', 'Market-two'])
    f.set({ cands: [cand('kit', 'off'), cand('two')] })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-two'])
    expect(useAddonEngine.getState().byId.kit).toBeUndefined() // 不点名的不记录(那一行本来就说了为什么没在跑)
    const n = f.calls.length
    f.set({ cands: [cand('kit', 'off'), cand('two', 'running', { version: '1.1.0' })] })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.length).toBe(n + 2)
    expect(f.calls.at(-1)).toEqual(['Market-two'])
  })
  it('连着的变化合并成一次', async () => {
    resetAddonEngineForTest({ debounceMs: 20, retryMs: 0, retryMax: 2 })
    const f = fake()
    for (let i = 0; i < 5; i++) scheduleAddonEngineSync('change')
    await new Promise((r) => setTimeout(r, 60))
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit']])
  })
  it('插件清单没读到过 → 什么都不发', async () => {
    const f = fake({ ready: false })
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toEqual([])
    expect(useAddonEngine.getState().byId).toEqual({})
  })
  it('不是主窗口 → 什么都不发', async () => {
    const f = fake({ main: false })
    scheduleAddonEngineSync('ready')
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual([])
    expect(f.subs).toBe(0)
  })
  it('外接引擎 → 不发,在跑的记「没装上」(not-local)', async () => {
    const f = fake({ local: false })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual([])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'not-local' })
  })
})

describe('③ 循环里:没成功不显示成已装上', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())

  it('旧引擎(404)→ 不点名、记 old-engine、不重试', async () => {
    const f = fake({ get: () => ({ kind: 'old-engine' }) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET'])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'old-engine' })
    expect(addonEngineNote('kit')?.text).toContain(translate('settings.amadeusPlugins.addons.engine.why.old-engine'))
  })
  it('supported:false → 不点名、记原因', async () => {
    const f = fake({ get: () => ({ kind: 'unsupported', reason: 'plugins-off' }) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET'])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'unsupported', detail: 'plugins-off' })
  })
  it('探测没连上 → 记 unreachable,按重试节奏补,连上后装上', async () => {
    let n = 0
    const f = fake({ get: () => (n++ === 0 ? { kind: 'unreachable', error: 'ECONNREFUSED' } : ok(report([]))) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', 'GET', ['Market-kit']])
    expect(useAddonEngine.getState().byId.kit.outcome).toBe('installed')
  })
  it('PUT 没成功 → 记「没装上」并重试(次数有上限),不当成已装上', async () => {
    const f = fake({ put: () => ({ kind: 'refused', status: 500 }) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit'], 'GET', ['Market-kit'], 'GET', ['Market-kit']]) // 1 次 + 重试 2 次
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'unsupported', detail: 'HTTP 500' })
    expect(f.changed).toBe(0)
    // 失败后状态没变也照发(上次没成功,不算已经对齐)
    f.set({ put: (addons) => ok(report(addons)) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(useAddonEngine.getState().byId.kit.outcome).toBe('installed')
  })
  it('回报里 has.tanguPlugins 却没有引擎插件 → not-recognized', async () => {
    fake({ put: (addons) => ok({ nominated: addons, packages: addons.map((a) => pkg(a, { enginePlugins: [], skills: [] })), ignored: [] }) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'not-recognized' })
  })
})

describe('⑤ 开关关着', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())

  it('引擎名单里还有上次的 → 发一次空名单,之后不再发;不订阅、不记录', async () => {
    let nominated = ['Market-kit']
    const f = fake({ enabled: false, get: () => ok(report(nominated)), put: (addons) => { nominated = addons; return ok(report(addons)) } })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', []])
    scheduleAddonEngineSync('change')
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', []])
    expect(f.subs).toBe(0)
    expect(useAddonEngine.getState().byId).toEqual({})
  })
  it('引擎名单本来就是空的 / 旧引擎 → 只探测一次,不发 PUT', async () => {
    const f = fake({ enabled: false })
    scheduleAddonEngineSync('change')
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET'])
    resetAddonEngineForTest({ debounceMs: 0 })
    const g = fake({ enabled: false, get: () => ({ kind: 'old-engine' }) })
    scheduleAddonEngineSync('change')
    await settle()
    scheduleAddonEngineSync('change')
    await settle()
    expect(g.calls).toEqual(['GET'])
  })
  it('外接引擎 → 什么都不发', async () => {
    const f = fake({ enabled: false, local: false })
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toEqual([])
  })
})

describe('⑥ 设置浮窗读主窗口的记录', () => {
  beforeEach(() => { localStorage.clear(); resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }) })
  afterEach(() => { resetAddonEngineForTest(); localStorage.clear() })

  it('主窗口接上时清掉上次留下的,点名后发布;浮窗接上读到、storage 事件跟上', async () => {
    localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, JSON.stringify({ stale: { outcome: 'installed' } }))
    const f = fake({ get: () => ({ kind: 'old-engine' }) })
    expect(JSON.parse(localStorage.getItem(ADDON_ENGINE_RECORDS_KEY)!)).toEqual({})
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET'])
    const shared = JSON.parse(localStorage.getItem(ADDON_ENGINE_RECORDS_KEY)!)
    expect(shared.kit).toMatchObject({ outcome: 'missing', miss: 'old-engine' })
    // 换成浮窗:同一份 localStorage,store 是自己的
    resetAddonEngineForTest({ debounceMs: 0 })
    expect(useAddonEngine.getState().byId).toEqual({})
    const g = fake({ main: false })
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ miss: 'old-engine' })
    expect(addonEngineNote('kit')?.text).toContain(translate('settings.amadeusPlugins.addons.engine.why.old-engine'))
    localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, JSON.stringify({}))
    window.dispatchEvent(new StorageEvent('storage', { key: ADDON_ENGINE_RECORDS_KEY }))
    expect(useAddonEngine.getState().byId).toEqual({})
    // 读不出来 = 不知道:手上的不清空
    localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, JSON.stringify(shared))
    window.dispatchEvent(new StorageEvent('storage', { key: ADDON_ENGINE_RECORDS_KEY }))
    localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, '{not json')
    window.dispatchEvent(new StorageEvent('storage', { key: ADDON_ENGINE_RECORDS_KEY }))
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ miss: 'old-engine' })
    expect(g.calls).toEqual([])
  })
  it('开关关着:主窗口、浮窗都不读不写这个 key', async () => {
    localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, JSON.stringify({ kit: { outcome: 'missing', miss: 'old-engine' } }))
    const before = localStorage.getItem(ADDON_ENGINE_RECORDS_KEY)
    fake({ enabled: false })
    scheduleAddonEngineSync('change')
    await settle()
    expect(localStorage.getItem(ADDON_ENGINE_RECORDS_KEY)).toBe(before)
    resetAddonEngineForTest({ debounceMs: 0 })
    fake({ enabled: false, main: false })
    expect(useAddonEngine.getState().byId).toEqual({})
  })
})

describe('⑦ 飞行中变了', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())

  it('探测时引擎重启了 → 这一轮不发,强制那一轮重发', async () => {
    let n = 0
    const f = fake({ get: () => { if (n++ === 0) scheduleAddonEngineSync('ready'); return ok(report([])) } })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', 'GET', ['Market-kit']])
    expect(useAddonEngine.getState().byId.kit.outcome).toBe('installed')
  })
  it('PUT 时引擎重启了 → 那份回报作废,重发后才记装上', async () => {
    let n = 0
    const f = fake({ put: (addons) => { if (n++ === 0) { scheduleAddonEngineSync('ready'); return ok(report([])) } return ok(report(addons)) } })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit'], 'GET', ['Market-kit']])
    expect(useAddonEngine.getState().byId.kit.outcome).toBe('installed')
    expect(f.changed).toBe(1)
  })
  it('等引擎时插件清单变得不完整 → 按此刻的清单在引擎名单上增减,看不见的留着', async () => {
    const f = fake({ get: () => { f.set({ complete: false, folders: ['Market-kit'] }); return ok(report(['Market-hidden'])) } })
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-hidden', 'Market-kit']])
  })
  it('等不到引擎 → 记 unreachable 并按重试节奏补', async () => {
    const f = fake({ target: null })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual([])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'unreachable' })
    f.set({ target: TARGET })
    scheduleAddonEngineSync('change')
    await settle()
    expect(useAddonEngine.getState().byId.kit.outcome).toBe('installed')
  })
})

describe('⑨ 沙箱「安装到我的 Forsion」装了拓展之后(第 5 期第 5 步)', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())
  /** fake 的宿主再接上 rescan:记进同一条调用记录('RESCAN')。 */
  function withRescan(f: Fake, ok: () => boolean = () => true): void {
    attachAddonEngineHost({ ...f.host, rescan: async () => { f.calls.push('RESCAN'); return ok() } })
  }
  it('同目录同版本重装(名单和内容键都没变):先让引擎重扫,再强制点名一次;之后状态不变照旧不重发', async () => {
    const f = fake()
    withRescan(f)
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-kit']])
    addonEngineReinstalled()
    await settle()
    // 重扫后再 GET 一次(重扫前那份说的是旧代码),再按它定名单
    expect(f.calls).toEqual(['GET', ['Market-kit'], 'GET', 'RESCAN', 'GET', ['Market-kit']])
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toHaveLength(6)
  })
  it('重扫后引擎报要重启 → 记录照实带着 needsRestart,设置页那一行说「重启后生效」', async () => {
    const f = fake({ put: (addons) => ok(report(addons, { packages: addons.map((x) => pkg(x, { needsRestart: true, enginePlugins: [{ id: 'kit', state: 'active', needsRestart: true }] })) })) })
    withRescan(f)
    addonEngineReinstalled()
    await settle()
    expect(f.calls).toEqual(['GET', 'RESCAN', 'GET', ['Market-kit']])
    expect(addonEngineNote('kit')?.text).toBe(translate('settings.amadeusPlugins.addons.engine.restart'))
  })
  it('重扫没成功:这次不点名(不当成换上了新代码),按重试节奏再扫再发', async () => {
    const f = fake()
    let first = true
    withRescan(f, () => { const r = !first; first = false; return r })
    addonEngineReinstalled()
    await settle()
    expect(f.calls).toEqual(['GET', 'RESCAN', 'GET', 'RESCAN', 'GET', ['Market-kit']])
  })
  it('重扫一直不成:不留旧的「装好了」记录,设置页那一行照实写引擎没答上', async () => {
    const f = fake()
    withRescan(f)
    scheduleAddonEngineSync('change')
    await settle()
    expect(addonEngineNote('kit')).toBeUndefined()
    resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 1 })
    withRescan(f, () => false)
    addonEngineReinstalled()
    await settle()
    expect(addonEngineNote('kit')).toBeDefined()
  })
  it('清单不完整、重扫后名单和引擎的一样 → 不发 PUT(#1461),记录按重扫后再 GET 的那份(要重启就照实说)', async () => {
    const restart = report(['Market-kit'], { packages: [pkg('Market-kit', { needsRestart: true, enginePlugins: [{ id: 'kit', state: 'active', needsRestart: true }] })] })
    let scanned = false
    const f = fake({ complete: false, folders: ['Market-kit'], get: () => ok(scanned ? restart : report(['Market-kit'])) })
    attachAddonEngineHost({ ...f.host, rescan: async () => { f.calls.push('RESCAN'); scanned = true; return true } })
    addonEngineReinstalled()
    await settle()
    expect(f.calls).toEqual(['GET', 'RESCAN', 'GET'])
    expect(addonEngineNote('kit')?.text).toBe(translate('settings.amadeusPlugins.addons.engine.restart'))
  })
  it('第一次重扫还没回来又装了一次:那一轮不算扫到后一次,点名前再扫一遍', async () => {
    const f = fake()
    let release: (() => void) | null = null
    let n = 0
    attachAddonEngineHost({ ...f.host, rescan: async () => {
      f.calls.push('RESCAN')
      if (++n === 1) { await new Promise<void>((r) => { release = r }); addonEngineReinstalled() }
      return true
    } })
    addonEngineReinstalled()
    // 第一次重扫挂着(settle 会等它,这里只等它开扫)
    for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 1))
    expect(f.calls).toEqual(['GET', 'RESCAN'])
    release!()
    await settle()
    expect(f.calls.filter((c) => c === 'RESCAN')).toHaveLength(2)
    expect(f.calls.at(-1)).toEqual(['Market-kit'])
  })
  it('开关关着 / 不是主窗口:什么都不做', async () => {
    const f = fake({ enabled: false })
    withRescan(f)
    addonEngineReinstalled()
    await settle()
    expect(f.calls.filter((c) => c === 'RESCAN')).toEqual([])
    resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 })
    const g = fake({ main: false })
    withRescan(g)
    addonEngineReinstalled()
    await settle()
    expect(g.calls).toEqual([])
  })
})

describe('⑧ 清单不完整:在引擎名单上增减,看不见的原样留着', () => {
  beforeEach(() => resetAddonEngineForTest({ debounceMs: 0, retryMs: 0, retryMax: 2 }))
  afterEach(() => resetAddonEngineForTest())

  it('计划:判得了的目录按状态增减,判不了的原样留着;完整时整份替换;键分得出完整 / 不完整', () => {
    const cands = [cand('kit'), cand('two', 'off')]
    const full = planAddonEngines(cands)
    expect(full.known).toBeUndefined()
    expect(mergeAddonEngineList(full, ['Market-hidden', 'Market-two'])).toEqual(['Market-kit'])
    const part = planAddonEngines(cands, { complete: false, known: ['Market-kit', 'Market-two', 'a/b', '.x'] })
    expect([...part.known!].sort()).toEqual(['Market-kit', 'Market-two']) // 带路径 / 点开头的不算判得了
    expect(mergeAddonEngineList(part, ['Market-hidden', 'Market-two'])).toEqual(['Market-hidden', 'Market-kit'])
    expect(part.key).not.toBe(full.key)
    expect(planAddonEngines(cands, { complete: true, known: ['Market-two'] }).key).toBe(full.key)
    expect(planAddonEngines(cands, { complete: false, known: ['Market-kit'] }).key).not.toBe(part.key)
    // 被开发副本遮住的:完整 / 不完整都不点名,记 shadowed;不完整时算判得了(之前点过的撤掉)
    const sh = planAddonEngines(cands, { complete: false, known: [], shadowed: ['Market-kit'] })
    expect(sh.addons).toEqual([])
    expect(sh.missing.get('kit')).toBe('shadowed')
    expect(mergeAddonEngineList(sh, ['Market-kit', 'Market-hidden'])).toEqual(['Market-hidden'])
    expect(planAddonEngines(cands, { complete: true, shadowed: ['Market-kit'] }).addons).toEqual([])
  })
  it('判得了的目录:列着的安装版、它取代的旧目录、开发副本遮住的安装版;顶层目录读不出来的、开发副本自己、内置不算', () => {
    expect(addonEngineFolders([
      { dir: 'Market-kit' },
      { dir: 'market-new', supersedes: { id: 'old', dir: 'old-plain', version: '1.0.0', name: 'old' } },
      { dir: 'Market-unread', addonEngineHalfUnknown: true },
      { dev: true, dir: 'dev-own', shadowedDirs: ['market-0001'] },
      { builtin: true, dir: 'builtin-x' },
      {},
    ])).toEqual({ known: ['Market-kit', 'market-new', 'old-plain', 'market-0001'], shadowed: ['market-0001'] })
  })
  it('关掉拓展 → 发出的名单里没有它、看不见的还在;记录不再停在「装上了」', async () => {
    let engine = ['Market-hidden', 'Market-kit']
    const f = fake({
      complete: false, folders: ['Market-kit'],
      get: () => ok(report(engine)), put: (addons) => { engine = addons; return ok(report(addons)) },
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET']) // 名单已经对了:不发 PUT
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'installed' })
    f.set({ cands: [cand('kit', 'off')] })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-hidden'])
    expect(useAddonEngine.getState().byId.kit).toBeUndefined()
    // 只跑原版 / 原插件关着 / 停住:同样撤
    for (const state of ['original-only', 'base-off', 'faulted'] as const) {
      engine = ['Market-hidden', 'Market-kit']
      f.set({ cands: [cand('kit', 'running')] })
      scheduleAddonEngineSync('ready')
      await settle()
      f.set({ cands: [cand('kit', state)] })
      scheduleAddonEngineSync('change')
      await settle()
      expect(f.calls.at(-1)).toEqual(['Market-hidden'])
    }
  })
  it('引擎重启(就绪边沿)→ 名单是空的,重新点名看得见且在跑的', async () => {
    let engine: string[] = []
    const f = fake({
      complete: false, folders: ['Market-kit'],
      get: () => ok(report(engine)), put: (addons) => { engine = addons; return ok(report(addons)) },
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(engine).toEqual(['Market-kit'])
    engine = [] // 引擎重启:名单只在内存里
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-kit'])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'installed' })
  })
  it('开发副本遮住商店版(整份重读之后):撤掉被遮住的那份,不替它点名;开发副本那一行记开发副本那一句', async () => {
    let engine = ['market-0001', 'Market-hidden']
    const f = fake({
      complete: false, shadowed: ['market-0001'], cands: [cand('kit', 'running', { dev: true, dir: undefined })],
      get: () => ok(report(engine)), put: (addons) => { engine = addons; return ok(report(addons)) },
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET', ['Market-hidden']])
    expect(useAddonEngine.getState().byId.kit).toEqual({ outcome: 'missing', miss: 'dev-copy' })
  })
  it('开发副本刚加载(单插件重载,商店版那一行还是上一轮的「在跑」):照样撤掉被遮住的那份,那一行记 shadowed,不显示成装上了', async () => {
    let engine = ['market-0001']
    const f = fake({
      complete: true, cands: [cand('mkt', 'running', { dir: 'market-0001' })],
      get: () => ok(report(engine)), put: (addons) => { engine = addons; return ok(report(addons)) },
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(useAddonEngine.getState().byId.mkt.outcome).toBe('installed')
    f.set({
      complete: false, folders: ['market-0001'], shadowed: ['market-0001'],
      cands: [cand('mkt', 'running', { dir: 'market-0001' }), cand('kit', 'running', { dev: true, dir: undefined })],
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual([])
    expect(useAddonEngine.getState().byId).toEqual({ mkt: { outcome: 'missing', miss: 'shadowed' }, kit: { outcome: 'missing', miss: 'dev-copy' } })
    expect(addonEngineNote('mkt')?.text).toContain(translate('settings.amadeusPlugins.addons.engine.why.shadowed'))
  })
  it('状态算不出来 → 和完整时一样:不点名、记 unknown、判得了的目录撤掉', async () => {
    const f = fake({ complete: false, folders: ['Market-kit'], cands: [cand('kit', null)], get: () => ok(report(['Market-kit', 'Market-hidden'])) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-hidden'])
    expect(useAddonEngine.getState().byId.kit).toEqual({ outcome: 'missing', miss: 'unknown' })
  })
  it('顶层目录读不出来的拓展:不点名、不记录;明确不该跑(stopped)才撤,不然原样留着', async () => {
    const unk = (stopped: boolean) => cand('unk', null, { dir: 'Market-unk', halfUnknown: true, stopped })
    const keep = planAddonEngines([cand('kit'), unk(false)], { complete: false, known: ['Market-kit'] })
    expect(mergeAddonEngineList(keep, ['Market-unk'])).toEqual(['Market-kit', 'Market-unk'])
    expect(keep.missing.has('unk')).toBe(false)
    const drop = planAddonEngines([cand('kit'), unk(true)], { complete: false, known: ['Market-kit'] })
    expect(mergeAddonEngineList(drop, ['Market-unk'])).toEqual(['Market-kit'])
    expect(drop.key).not.toBe(keep.key)
  })
  it('清单不完整、算出来的名单和引擎此刻的一样 → 不发 PUT,记录按 GET 的回报', async () => {
    const f = fake({ complete: false, folders: ['Market-kit'], get: () => ok(report(['Market-hidden', 'Market-kit'])) })
    scheduleAddonEngineSync('ready')
    await settle()
    expect(f.calls).toEqual(['GET'])
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'installed' })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls).toEqual(['GET']) // 键没变:不再探测
  })
  it('恢复完整 → 键变了,整份替换(看不见的那份这时才清掉)', async () => {
    let engine = ['Market-hidden']
    const f = fake({
      complete: false, folders: ['Market-kit'],
      get: () => ok(report(engine)), put: (addons) => { engine = addons; return ok(report(addons)) },
    })
    scheduleAddonEngineSync('change')
    await settle()
    expect(engine).toEqual(['Market-hidden', 'Market-kit'])
    f.set({ complete: true })
    scheduleAddonEngineSync('change')
    await settle()
    expect(f.calls.at(-1)).toEqual(['Market-kit'])
  })
  it('PUT 没成功 → 记「没装上」并重试,不当成已装上', async () => {
    const f = fake({ complete: false, folders: ['Market-kit'], put: () => ({ kind: 'unreachable', error: 'x' }) })
    scheduleAddonEngineSync('change')
    await settle()
    expect(useAddonEngine.getState().byId.kit).toMatchObject({ outcome: 'missing', miss: 'unreachable' })
    expect(f.calls.filter((c) => c !== 'GET').length).toBeGreaterThan(1)
  })
})
