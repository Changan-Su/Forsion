// @vitest-environment happy-dom
/**
 * 插件拓展第 2 期第 3 步「换版前先查一遍」(2026-12-09):preswap.ts。
 *  ① 核对规则(纯函数,每一支):听的活动在新版清单里没了(必需 → 会停 / 可有可无 → 少一处)、新版过不了门禁(全停)、
 *     退回低于 extends.minVersion(会停)、暂存包清单读不到 / 旧版清单拿不到 / 拓展没在跑(不知道)、没有任何肯定对不上。
 *  ② 主窗:同一轮暂存的同一结论只发一封(没有会停就不发)、落盘读失败先另存;「先别更新」开着才请主进程挡,挡住了信写「先没换上」;
 *     不再有会停就放;「不知道」不放(上次记下会停、这次没在跑的拓展照旧算);点过「仍然更新」不再挡;退回不挡;换上了删结论;
 *     这一轮没落定先不判。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketAddonHold, MarketPluginUpdate, MarketPluginUpdates, StagedPluginInfo } from '../../../../../shared/marketPluginUpdates'
import type { AmadeusPlugin } from '../types'
import {
  ADDON_PRESWAP_PREFIX, addonPreswapNotice, changelogSection, composeAddonPreswapText, judgeAddonPreswap, parseAddonPreswapRecord, readAddonPreswap,
  resetAddonPreswapForTest, retryAddonPreswapLetters, runAddonPreswap, setAddonPreswapMarketForTest, type AddonPreswapEnv, type AddonPreswapInput,
} from './preswap'
import { setAddonsEnabledForTest } from './flag'
import { setLocaleGlobal } from '../../../i18n'

const sig = (event: string, optional = false) => ({ kind: 'signal' as const, target: { name: `activity:${event}` }, optional })
const cmd = (name: string) => ({ kind: 'command-after' as const, target: { name } })
const input = (over: Partial<AddonPreswapInput> = {}): AddonPreswapInput => ({
  version: '1.3.4', rollback: false,
  staged: { gate: null, events: ['done'] },
  oldEvents: ['review', 'done'],
  addons: [],
  ...over,
})

describe('① 核对规则', () => {
  it('听的活动旧版声明过、新版没了:必需的会停,可有可无的少一处;别的挂接只数条数', () => {
    const r = judgeAddonPreswap(input({ addons: [
      { id: 'req', name: 'Req', running: true, hooks: [sig('review'), cmd('open')] },
      { id: 'opt', name: 'Opt', running: true, hooks: [sig('review', true), cmd('open'), cmd('close')] },
    ] }))
    expect(r.stop).toEqual([{ id: 'req', name: 'Req', reasons: [{ kind: 'event-gone', event: 'review' }] }])
    expect(r.partial).toEqual([{ id: 'opt', name: 'Opt', reasons: [{ kind: 'event-gone', event: 'review' }] }])
    expect(r.later).toBe(2) // 会停的那个不算它的其余挂接;少一处的那个两条命令挂接
  })
  it('新版清单里还在的活动对得上;旧版也没声明过(只是记过)的要换上后才知道', () => {
    const r = judgeAddonPreswap(input({ addons: [{ id: 'a', name: 'A', running: true, hooks: [sig('done'), sig('undeclared'), { kind: 'signal', target: { name: 'achievement:x' } }] }] }))
    expect(r.stop).toEqual([]); expect(r.partial).toEqual([]); expect(r.later).toBe(2)
  })
  it('新版过不了这台应用的门禁:原插件自己起不来,上面每个开着的拓展都会停(没在跑的也算)', () => {
    const r = judgeAddonPreswap(input({ staged: { gate: 'minApp', events: ['review', 'done'] }, addons: [
      { id: 'a', name: 'A', running: true, hooks: [cmd('open')] }, { id: 'b', name: 'B', running: false, hooks: [] },
    ] }))
    expect(r.stop.map((x) => [x.id, x.reasons])).toEqual([['a', [{ kind: 'base-gate', gate: 'minApp' }]], ['b', [{ kind: 'base-gate', gate: 'minApp' }]]])
    expect(r.unknown).toEqual([])
  })
  it('退回、目标版本低于拓展的 minVersion:会停;不是退回、或不低于,不算', () => {
    const addons = [{ id: 'a', name: 'A', minVersion: '1.3.2', running: true, hooks: [cmd('open')] }]
    expect(judgeAddonPreswap(input({ version: '1.3.1', rollback: true, addons })).stop).toEqual([{ id: 'a', name: 'A', reasons: [{ kind: 'too-old', minVersion: '1.3.2' }] }])
    expect(judgeAddonPreswap(input({ version: '1.3.2', rollback: true, addons })).stop).toEqual([])
    expect(judgeAddonPreswap(input({ version: '1.3.1', rollback: false, addons })).stop).toEqual([])
  })
  it('暂存包的清单读不到 / 旧版清单拿不到:在跑的拓展也判不了 → 不知道(不算会停,也不算「不会停」);退回低于 minVersion 照判', () => {
    const addons = [{ id: 'a', name: 'A', running: true, hooks: [sig('review'), cmd('open')] }]
    for (const r of [judgeAddonPreswap(input({ staged: null, addons })), judgeAddonPreswap(input({ oldEvents: null, addons }))]) {
      expect(r).toMatchObject({ stop: [], partial: [], later: 0, unknown: ['a'] })
    }
    const old = [{ id: 'a', name: 'A', minVersion: '1.3.2', running: true, hooks: [sig('review')] }]
    expect(judgeAddonPreswap(input({ version: '1.3.1', rollback: true, staged: null, addons: old })).stop).toEqual([{ id: 'a', name: 'A', reasons: [{ kind: 'too-old', minVersion: '1.3.2' }] }])
  })
  it('拓展这次没在跑(拿不到它点名的事件):不知道,不算会停', () => {
    const r = judgeAddonPreswap(input({ addons: [{ id: 'a', name: 'A', running: false, hooks: [] }] }))
    expect(r).toMatchObject({ stop: [], partial: [], later: 0, unknown: ['a'] })
  })
  it('没有任何肯定对不上:stop 为空', () => {
    const r = judgeAddonPreswap(input({ addons: [{ id: 'a', name: 'A', running: true, hooks: [cmd('generate'), sig('done')] }] }))
    expect(r.stop).toEqual([]); expect(r.partial).toEqual([]); expect(r.later).toBe(1)
  })
})

describe('更新说明这一段', () => {
  const log = '# Changelog\n\n## [1.3.4] - 2026-12-09\n\n- Review events now come from the scheduler.\n- Faster deck loading\n\n### Fixes\n- One\n\n## 1.3.3\n- Older\n'
  it('取标题里有这个版本号的那一节(含下级小节),压成一行', () => {
    expect(changelogSection(log, '1.3.4')).toBe('Review events now come from the scheduler. Faster deck loading Fixes One')
    expect(changelogSection(log, '1.3.3')).toBe('Older')
  })
  it('没有这一版 / 没有更新说明 → 不带;1.3.4 不认成 1.3.40;太长截短', () => {
    expect(changelogSection(log, '1.3.5')).toBeUndefined()
    expect(changelogSection(undefined, '1.3.4')).toBeUndefined()
    expect(changelogSection('## 1.3.40\n- x\n', '1.3.4')).toBeUndefined()
    const long = changelogSection(`## 2.0.0\n${'a'.repeat(1000)}`, '2.0.0', 50)!
    expect(long.length).toBe(50); expect(long.endsWith('…')).toBe(true)
  })
})

// ── ② 主窗 ──────────────────────────────────────────────────────────────────

const plugin = (p: Partial<AmadeusPlugin> & { id: string }): AmadeusPlugin => ({ name: p.id, version: '1.0.0', ...p } as AmadeusPlugin)
const BASE = plugin({ id: 'flashcards', name: '记忆闪卡', version: '1.3.1', dir: 'flashcards', events: [{ name: 'review' }, { name: 'done' }] })
const REQ = plugin({ id: 'sig-req', name: 'Review listener', extends: [{ id: 'flashcards' }] })
const OPT = plugin({ id: 'sig-opt', name: 'Optional listener', extends: [{ id: 'flashcards' }] })

const t = vi.hoisted(() => ({
  staged: null as StagedPluginInfo | null,
  holds: [] as [string, MarketAddonHold | null][],
  market: null as MarketPluginUpdates | null,
  stagedCalls: 0,
}))

function item(over: Partial<MarketPluginUpdate> = {}): MarketPluginUpdate {
  return { id: 'store-fc', name: '记忆闪卡', type: 'amadeus-plugin', slug: 'flashcards', autoUpdate: true, phase: 'staged', installedVersion: '1.3.1', pendingVersion: '1.3.4', ...over }
}
function setMarket(over: Partial<MarketPluginUpdate> = {}): void {
  t.market = { checking: false, autoUpdateAll: true, items: [item(over)], local: [] }
  setAddonPreswapMarketForTest(t.market)
}
function stagedInfo(events: string[], over: Partial<StagedPluginInfo> = {}): StagedPluginInfo {
  return { id: 'store-fc', slug: 'flashcards', version: '1.3.4', rollback: false, gate: null, manifest: { apiVersion: 1, events: events.map((name) => ({ name })) }, changelog: '## 1.3.4\n- Removed the review event.\n', ...over }
}

let letters: { sender: string | null; title: string; body: string }[] = []
let failInbox = false
let addons: AmadeusPlugin[] = [REQ, OPT]
let active: string[] = []
let wanted = new Set<string>()
let settled = new Set<string>()
let hooks: Record<string, ReturnType<typeof sig>[]> = {}
const env = (): AddonPreswapEnv => ({
  plugins: [BASE, ...addons], activeIds: active,
  addonsOf: (id) => (id === BASE.id ? addons : []),
  wanted: (p) => wanted.has(p.id), settled: (id) => settled.has(id),
  hooksOf: (id) => hooks[id] ?? [],
  inbox: async (sender, title, body) => { if (failInbox) return false; letters.push({ sender, title, body }); return true },
})
/** 跑一遍,等 IPC(读暂存包 / 挡 / 放)回来再跑,直到不再变。 */
async function settle(over: Partial<AddonPreswapEnv> = {}): Promise<void> {
  for (let i = 0; i < 6; i++) { runAddonPreswap({ ...env(), ...over }); await new Promise((r) => setTimeout(r, 0)) }
}

beforeEach(() => {
  setLocaleGlobal('zh')
  localStorage.clear()
  letters = []; failInbox = false
  addons = [REQ, OPT]
  active = [BASE.id, REQ.id, OPT.id]
  wanted = new Set([REQ.id, OPT.id])
  settled = new Set([BASE.id, REQ.id, OPT.id])
  hooks = { [REQ.id]: [sig('review')], [OPT.id]: [sig('review', true)] }
  t.staged = stagedInfo(['done']); t.holds = []; t.stagedCalls = 0
  resetAddonPreswapForTest()
  setMarket()
  ;(window as unknown as { tangu: unknown }).tangu = {
    marketStagedPlugin: async () => { t.stagedCalls++; return t.staged },
    marketSetAddonHold: async (id: string, hold: MarketAddonHold | null) => {
      t.holds.push([id, hold])
      // 主进程的规矩(marketPluginUpdates.ts setAddonHold):开关开着、版本对得上、不是退回、没点过「仍然更新」才记
      const x = t.market!.items[0]
      const ok = !hold || (x.holdOnAddonMismatch === true && x.pendingVersion === hold.version && !x.pendingRollback && x.addonHoldWaived !== hold.version)
      if (ok) setMarket({ ...x, addonHold: hold ?? undefined })
      return t.market
    },
  }
})
afterEach(() => { resetAddonPreswapForTest(); delete (window as unknown as { tangu?: unknown }).tangu })

describe('② 主窗', () => {
  it('有会停的:发一封预告信(带名字、原因、换上后才知道的处数、这一版的更新说明),同一个暂存版本的同一结论只发一次', async () => {
    hooks[REQ.id] = [sig('review'), cmd('open') as never]
    await settle()
    expect(letters).toHaveLength(1)
    expect(letters[0].sender).toBe('flashcards')
    expect(letters[0].title).toBe('记忆闪卡 的新版 1.3.4 换上后，有拓展会停')
    expect(letters[0].body).toContain('换上后 1 个拓展会停：「Review listener」（它听的活动「review」在新版里没了）。')
    expect(letters[0].body).toContain('1 个会少一处：「Optional listener」')
    expect(letters[0].body).toContain('这一版的更新说明：Removed the review event.')
    const rec = readAddonPreswap(BASE.id)
    expect(rec).toMatchObject({ kind: 'ok', value: { item: 'store-fc', version: '1.3.4', notified: true, stop: [{ id: REQ.id }], partial: [{ id: OPT.id }] } })
    // 再跑几轮(挂接表变了、别的窗口改了什么):不再发
    await settle(); resetAddonPreswapForTest(); setMarket(); await settle()
    expect(letters).toHaveLength(1)
    expect(t.holds).toEqual([]) // 开关缺省关:不请主进程挡
  })
  it('没有任何会停的(只有少一处 / 换上后才知道):不发信、不落盘', async () => {
    addons = [OPT]; wanted = new Set([OPT.id])
    await settle()
    expect(letters).toEqual([]); expect(localStorage.getItem(`${ADDON_PRESWAP_PREFIX}${BASE.id}`)).toBeNull()
  })
  it('暂存包的清单读不到:不知道,不发信', async () => {
    t.staged = null
    await settle()
    expect(letters).toEqual([])
  })
  it('这一轮没落定(原插件 / 在跑的拓展 setup 没回来):先不判,落定了再判', async () => {
    settled.delete(REQ.id)
    await settle()
    expect(letters).toEqual([]); expect(t.stagedCalls).toBe(0)
    settled.add(REQ.id)
    await settle()
    expect(letters).toHaveLength(1)
  })
  it('「先别更新」开着:请主进程挡下这个暂存版本(哪个版本、哪几个拓展、为什么),信写「先没换上」并说去哪点「仍然更新」', async () => {
    setMarket({ holdOnAddonMismatch: true })
    await settle()
    expect(t.holds).toHaveLength(1)
    expect(t.holds[0][1]).toMatchObject({ version: '1.3.4', addons: [{ id: REQ.id, name: 'Review listener', reason: 'event-gone', detail: 'review' }] })
    expect(letters).toHaveLength(1)
    expect(letters[0].title).toBe('记忆闪卡 的新版 1.3.4 先没换上')
    expect(letters[0].body).toContain('先没换上：换上后 1 个拓展会停')
    expect(letters[0].body).toContain('在 设置 › 插件 › 记忆闪卡 里点「仍然更新」')
    // 设置页那行提示读同一份;「仍然更新」按钮就在旁边,不再说去哪点
    const notice = addonPreswapNotice(BASE, t.market!.items[0])
    expect(notice).toMatchObject({ held: true, record: { version: '1.3.4' } })
    const inPage = composeAddonPreswapText(notice!.record, '记忆闪卡', true, undefined, false).body
    expect(inPage).toContain('先没换上：换上后 1 个拓展会停'); expect(inPage).not.toContain('点「仍然更新」')
  })
  it.each([true, false])('V21: toggling hold alone never duplicates an acknowledged warning (starts %s)', async (held) => {
    for (const holdOnAddonMismatch of [held, !held, held]) {
      setMarket({ holdOnAddonMismatch })
      await settle()
      expect(!!t.market!.items[0].addonHold).toBe(holdOnAddonMismatch)
    }
    expect(letters).toHaveLength(1)
  })

  it('不再有会停的(拓展被关 / 卸了)→ 放行;「不知道」不放:上次记下会停、这次没在跑的拓展照旧算', async () => {
    setMarket({ holdOnAddonMismatch: true })
    await settle()
    expect(t.market!.items[0].addonHold?.version).toBe('1.3.4')
    // 下次启动:拓展还没起来(没在跑)→ 照旧挡着,不请主进程放
    resetAddonPreswapForTest(); setAddonPreswapMarketForTest(t.market); t.holds = []
    active = [BASE.id]
    await settle()
    expect(t.holds).toEqual([]); expect(t.market!.items[0].addonHold?.version).toBe('1.3.4')
    expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { stop: [{ id: REQ.id }] } })
    // 用户把它关了:不再有会停的 → 放
    wanted.delete(REQ.id)
    await settle()
    expect(t.holds.at(-1)).toEqual(['store-fc', null]); expect(t.market!.items[0].addonHold).toBeUndefined()
    expect(addonPreswapNotice(BASE, t.market!.items[0])).toBeNull()
  })
  it('点过「仍然更新」的版本不再挡;退回从不挡;信照「下次启动换上」写', async () => {
    setMarket({ holdOnAddonMismatch: true, addonHoldWaived: '1.3.4' })
    await settle()
    expect(t.holds).toEqual([]); expect(letters[0].title).toBe('记忆闪卡 的新版 1.3.4 换上后，有拓展会停')
    resetAddonPreswapForTest(); localStorage.clear(); letters = []
    setMarket({ holdOnAddonMismatch: true, pendingRollback: true, pendingVersion: '1.3.0' }); t.staged = stagedInfo(['done'], { version: '1.3.0', rollback: true })
    await settle()
    expect(t.holds).toEqual([])
  })
  it('暂存了更新的版本:旧结论作废、重新核对,新版本照样能发一封', async () => {
    await settle()
    expect(letters).toHaveLength(1)
    setMarket({ pendingVersion: '1.3.5' }); t.staged = stagedInfo(['done'], { version: '1.3.5' })
    await settle()
    expect(letters).toHaveLength(2); expect(letters[1].title).toContain('1.3.5')
    expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { version: '1.3.5' } })
  })
  it('换上了(更新器里没有暂存的版本了):结论删掉,不再发', async () => {
    await settle()
    setMarket({ pendingVersion: undefined, installedVersion: '1.3.4', phase: 'current' })
    await settle()
    expect(localStorage.getItem(`${ADDON_PRESWAP_PREFIX}${BASE.id}`)).toBeNull(); expect(letters).toHaveLength(1)
  })
  it('发不出去:这次运行不再试、不记「发过」;下次启动再发', async () => {
    failInbox = true
    await settle()
    const rec = readAddonPreswap(BASE.id)
    expect(letters).toEqual([]); expect(rec.kind).toBe('ok'); expect(rec.kind === 'ok' && rec.value.notified).toBeFalsy()
    failInbox = false
    await settle()
    expect(letters).toEqual([])
    resetAddonPreswapForTest(); setMarket(); await settle()
    expect(letters).toHaveLength(1)
  })
  it('idempotency: pre-swap retries keep their key across restart and change it for another staged version', async () => {
    const inbox = vi.fn<AddonPreswapEnv['inbox']>().mockResolvedValue(false)
    const run = async () => {
      for (let i = 0; i < 6; i++) { runAddonPreswap({ ...env(), inbox }); await new Promise((r) => setTimeout(r, 0)) }
    }
    await run()
    const saved = localStorage.getItem(ADDON_PRESWAP_PREFIX + BASE.id)
    retryAddonPreswapLetters()
    await run()
    resetAddonPreswapForTest(); setMarket()
    await run()
    const keys = inbox.mock.calls.map((call) => call[3])
    expect(keys[0]).toMatch(/^[a-zA-Z0-9_.:-]{1,128}$/)
    expect(saved).toContain(keys[0])
    expect(keys).toEqual([keys[0], keys[0], keys[0]])
    setMarket({ pendingVersion: '1.3.5' }); t.staged = stagedInfo(['done'], { version: '1.3.5' })
    await run()
    expect(inbox.mock.calls[3][3]).not.toBe(keys[0])
  })
  it('idempotency: staged verdicts A/B/A retry with their own keys across restarts', async () => {
    const inbox = vi.fn<AddonPreswapEnv['inbox']>().mockResolvedValue(false)
    await settle({ inbox })
    hooks = { [OPT.id]: [sig('review')] }
    retryAddonPreswapLetters()
    await settle({ inbox })
    const [a, b] = inbox.mock.calls
    expect(a[2]).toContain('Review listener')
    expect(b[2]).toContain('Optional listener')
    expect(b[3]).not.toBe(a[3])
    resetAddonPreswapForTest(t.market)
    hooks = { [REQ.id]: [sig('review')], [OPT.id]: [sig('review', true)] }
    await settle({ inbox })
    expect(inbox.mock.calls.map((call) => call[3])).toEqual([a[3], b[3], a[3]])
  })
  it('idempotency: a late receipt for staged verdict A never confirms B', async () => {
    let confirmA!: (ok: boolean) => void
    const inbox = vi.fn<AddonPreswapEnv['inbox']>().mockImplementationOnce(() => new Promise((resolve) => { confirmA = resolve })).mockResolvedValue(false)
    await settle({ inbox })
    hooks = { [OPT.id]: [sig('review')] }
    await settle({ inbox })
    confirmA(true)
    await Promise.resolve()
    const cur = readAddonPreswap(BASE.id)
    expect(cur).toMatchObject({ kind: 'ok', value: { stop: [{ id: OPT.id }] } })
    expect(cur.kind === 'ok' && cur.value.notified).toBeFalsy()
    expect(inbox).toHaveBeenCalledTimes(2)
    resetAddonPreswapForTest(t.market)
    await settle({ inbox })
    expect(inbox.mock.calls[2][3]).toBe(inbox.mock.calls[1][3])
    hooks = { [REQ.id]: [sig('review')], [OPT.id]: [sig('review', true)] }
    await settle({ inbox })
    expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { notified: true } })
    expect(inbox).toHaveBeenCalledTimes(3)
  })
  it('idempotency: a confirmed warning does not suppress a different reason in the same stage', async () => {
    t.staged = stagedInfo([])
    await settle()
    hooks[REQ.id] = [sig('done')]
    await settle()
    expect(letters).toHaveLength(2)
    expect(letters[1].body).toContain('「done」')
  })
  it('idempotency: a temporarily unreadable rollback does not split a confirmed verdict', async () => {
    addons = [{ ...REQ, extends: [{ id: BASE.id, minVersion: '1.3.1' }] }, OPT]
    setMarket({ pendingRollback: true, pendingVersion: '1.3.0' })
    t.staged = stagedInfo(['done'], { version: '1.3.0', rollback: true })
    await settle()
    expect(letters[0].body).toContain('Optional listener')
    resetAddonPreswapForTest(t.market)
    t.staged = null
    await settle()
    expect(letters).toHaveLength(1)
  })
  it('idempotency: an unscoped legacy receipt cannot confirm the latest staged verdict', async () => {
    // 旧版写回的 stop 可以已经是 B，而键和回执仍是 A 的。
    const oldKey = 'addon.preswap.' + 'a'.repeat(21)
    localStorage.setItem(ADDON_PRESWAP_PREFIX + BASE.id, JSON.stringify({
      v: 1, item: 'store-fc', version: '1.3.4', rollback: false, at: 1, later: 0, partial: [],
      stop: [{ id: OPT.id, name: OPT.name, reasons: [{ kind: 'event-gone', event: 'review' }] }],
      idempotencyKey: oldKey, notified: true,
    }))
    hooks = { [OPT.id]: [sig('review')] }
    const inbox = vi.fn<AddonPreswapEnv['inbox']>().mockResolvedValue(true)
    await settle({ inbox })
    resetAddonPreswapForTest(t.market)
    await settle({ inbox })
    expect(inbox).toHaveBeenCalledTimes(1)
    expect(inbox.mock.calls[0][3]).not.toBe(oldKey)
  })
  it('idempotency: toggling a warning off and on keeps the staged letter in flight', async () => {
    const inbox = vi.fn<AddonPreswapEnv['inbox']>(() => new Promise(() => {}))
    const run = async () => {
      for (let i = 0; i < 6; i++) { runAddonPreswap({ ...env(), inbox }); await new Promise((r) => setTimeout(r, 0)) }
    }
    await run()
    wanted.delete(REQ.id)
    await run()
    expect(addonPreswapNotice(BASE, item())).toBeNull()
    wanted.add(REQ.id)
    await run()
    expect(inbox).toHaveBeenCalledTimes(1)
    resetAddonPreswapForTest(); setMarket()
    await run()
    const key = inbox.mock.calls[0][3]
    expect(key).toMatch(/^[a-zA-Z0-9_.:-]{1,128}$/)
    expect(inbox.mock.calls[1][3]).toBe(key)
  })
  it('G-ui 12 发不出去:告诉宿主排补发(同第 1 期那封、汇总信,#1242);宿主到点补发时重发这一封,发成了记「发过」、之后不再发', async () => {
    const failed = vi.fn()
    const run = async (): Promise<void> => { for (let i = 0; i < 6; i++) { runAddonPreswap({ ...env(), failed }); await new Promise((r) => setTimeout(r, 0)) } }
    failInbox = true
    await run()
    expect(letters).toEqual([])
    expect(failed).toHaveBeenCalledTimes(1) // 负对照(旧):发不出去就不管了,这次运行不再试
    failInbox = false
    await run()
    expect(letters).toEqual([]) // 没到补发:不自己再发(宿主按退避排)
    retryAddonPreswapLetters()
    await run()
    expect(letters).toHaveLength(1)
    const rec = readAddonPreswap(BASE.id)
    expect(rec.kind === 'ok' && rec.value.notified).toBe(true)
    retryAddonPreswapLetters()
    await run()
    expect(letters).toHaveLength(1)
    expect(failed).toHaveBeenCalledTimes(1)
  })
  it('G-ui 12 挂住不回:不补发(引擎可能已经写进去了);最后失败了才排补发', async () => {
    const failed = vi.fn()
    let fail: (() => void) | null = null
    let calls = 0
    const hang = (): AddonPreswapEnv => ({ ...env(), failed, inbox: () => { calls++; return new Promise<boolean>((res) => { fail = () => res(false) }) } })
    for (let i = 0; i < 6; i++) { runAddonPreswap(hang()); await new Promise((r) => setTimeout(r, 0)) }
    retryAddonPreswapLetters()
    for (let i = 0; i < 6; i++) { runAddonPreswap(hang()); await new Promise((r) => setTimeout(r, 0)) }
    expect(calls).toBe(1)
    expect(failed).not.toHaveBeenCalled()
    fail!()
    await new Promise((r) => setTimeout(r, 0))
    expect(failed).toHaveBeenCalledTimes(1)
    retryAddonPreswapLetters()
    for (let i = 0; i < 6; i++) { runAddonPreswap(hang()); await new Promise((r) => setTimeout(r, 0)) }
    expect(calls).toBe(2)
  })
  it('暂存包这次读不到:上次记下会停的照旧算(不放行);隔一会儿再读,读到了照常判', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      setMarket({ holdOnAddonMismatch: true })
      const run = async (): Promise<void> => { for (let i = 0; i < 6; i++) { runAddonPreswap(env()); await vi.advanceTimersByTimeAsync(0) } }
      await run()
      expect(t.market!.items[0].addonHold?.version).toBe('1.3.4')
      // 下次启动:暂存包一时读不到 → 不放
      resetAddonPreswapForTest(); setAddonPreswapMarketForTest(t.market); t.holds = []; t.staged = null; t.stagedCalls = 0
      await run()
      expect(t.holds).toEqual([]); expect(t.market!.items[0].addonHold?.version).toBe('1.3.4')
      expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { stop: [{ id: REQ.id }] } })
      expect(letters).toHaveLength(1) // 只沿用上次的「会停」，没有新的核对结论
      expect(t.stagedCalls).toBe(1)
      // 30 秒后再读一次;读到了、拓展也被关了 → 照常判(放行)
      t.staged = stagedInfo(['done']); wanted.delete(REQ.id)
      await vi.advanceTimersByTimeAsync(30_000); await run()
      expect(t.stagedCalls).toBe(2)
      expect(t.holds.at(-1)).toEqual(['store-fc', null])
      // 一直读不到:这次运行最多再读 3 次
      resetAddonPreswapForTest(); setAddonPreswapMarketForTest(t.market); t.staged = null; t.stagedCalls = 0
      for (let i = 0; i < 6; i++) { await run(); await vi.advanceTimersByTimeAsync(30_000) }
      expect(t.stagedCalls).toBe(4)
    } finally { vi.useRealTimers() }
  })
  it('设置页那行提示:这个窗口读不到结论、主进程记着挡下 → 照 state.json 那条说,「仍然更新」不消失;没挡着就不说', () => {
    const hold: MarketAddonHold = { version: '1.3.4', at: 1, addons: [{ id: REQ.id, name: 'Review listener', reason: 'event-gone', detail: 'review' }] }
    const held = item({ holdOnAddonMismatch: true, addonHold: hold })
    expect(addonPreswapNotice(BASE, held)).toMatchObject({ held: true, record: { version: '1.3.4', stop: [{ id: REQ.id, reasons: [{ kind: 'event-gone', event: 'review' }] }] } })
    localStorage.setItem(`${ADDON_PRESWAP_PREFIX}${BASE.id}`, '{"broken":')
    expect(addonPreswapNotice(BASE, held)?.held).toBe(true)
    expect(addonPreswapNotice(BASE, { ...held, addonHoldWaived: '1.3.4' })).toBeNull()
    expect(addonPreswapNotice(BASE, { ...held, holdOnAddonMismatch: false })).toBeNull()
    expect(addonPreswapNotice(BASE, { ...held, pendingVersion: '1.3.5' })).toBeNull()
  })
  it('落盘的那份哪一条不对就整份当读不出来(含没有原因的那一条)', () => {
    const ok = { v: 1, item: 'store-fc', version: '1.3.4', rollback: false, at: 1, later: 0, partial: [], stop: [{ id: 'a', name: 'A', reasons: [{ kind: 'event-gone', event: 'review' }] }] }
    expect(parseAddonPreswapRecord(ok)).not.toBeNull()
    expect(parseAddonPreswapRecord({ ...ok, stop: [{ id: 'a', name: 'A', reasons: [] }] })).toBeNull()
    expect(parseAddonPreswapRecord({ ...ok, stop: [{ id: 'a', name: 'A', reasons: [{ kind: 'nope' }] }] })).toBeNull()
  })
  it('落盘的那份读不出来:当不知道,先原样另存再写', async () => {
    localStorage.setItem(`${ADDON_PRESWAP_PREFIX}${BASE.id}`, '{"v":1,"broken":')
    await settle()
    const backups = Object.keys(localStorage).filter((k) => k.startsWith(`${ADDON_PRESWAP_PREFIX}${BASE.id}.unreadable.`))
    expect(backups).toHaveLength(1); expect(localStorage.getItem(backups[0])).toBe('{"v":1,"broken":')
    expect(readAddonPreswap(BASE.id).kind).toBe('ok')
  })
  it('提示 / 信的英文', () => {
    setLocaleGlobal('en')
    const { title, body } = composeAddonPreswapText({ version: '1.3.4', stop: [{ id: 'a', name: 'A', reasons: [{ kind: 'event-gone', event: 'review' }] }], partial: [], later: 2 }, 'Flashcards', false)
    expect(title).toBe('Some add-ons will stop when Flashcards 1.3.4 is applied')
    expect(body).toBe('Flashcards 1.3.4 will be applied the next time Forsion starts. Then 1 add-on will stop: “A” (the activity “review” it listens to is gone in the new version). 2 other hooks can only be checked after the update is applied.')
    setLocaleGlobal('zh')
  })
})

describe('② 主窗:开关拨来拨去', () => {
  it('关掉(主进程同时放掉)再打开:照样再请挡;被拒过的同样情形不来回请', async () => {
    setMarket({ holdOnAddonMismatch: true })
    await settle()
    expect(t.holds).toHaveLength(1)
    setMarket({ holdOnAddonMismatch: false, addonHold: undefined }) // 设置页拨掉:主进程把挡着的一并放掉、广播新快照
    await settle()
    expect(t.holds).toHaveLength(1) // 关着:不请
    setMarket({ holdOnAddonMismatch: true })
    await settle()
    expect(t.holds).toHaveLength(2); expect(t.market!.items[0].addonHold?.version).toBe('1.3.4')
    // 主进程拒了(比如这一刻暂存的版本刚换掉,快照还没到):同样的情形不再请
    const refuse = (window as unknown as { tangu: { marketSetAddonHold: unknown } }).tangu
    refuse.marketSetAddonHold = async (id: string, hold: MarketAddonHold | null) => { t.holds.push([id, hold]); return t.market }
    setMarket({ holdOnAddonMismatch: true, addonHold: undefined })
    await settle(); await settle()
    expect(t.holds).toHaveLength(3)
  })
})

describe('declared extension points', () => {
  beforeEach(() => {
    setAddonsEnabledForTest(true)
    Object.assign(window.tangu!, { pluginAddonPointsEnabled: () => true })
  })
  afterEach(() => setAddonsEnabledForTest(undefined))
  const data = { name: 'records', kind: 'data' as const, version: 1 }
  const point = { kind: 'point' as const, target: { name: data.name, pointKind: data.kind } }
  const check = (points?: typeof data[], oldPoints: typeof data[] = [data]) => judgeAddonPreswap(input({
    staged: { gate: null, events: [], points }, oldPoints,
    addons: [
      { id: 'a', name: 'A', running: true, hooks: [point] },
      { id: 'b', name: 'B', running: true, hooks: [{ ...point, optional: true }] },
      { id: 'c', name: 'C', running: true, hooks: [point], otherSideRunning: true },
    ],
  }))
  it('distinguishes missing declarations and runtime-only hooks from an explicit removal', () => {
    expect(check()).toMatchObject({ stop: [], partial: [], later: 3 })
    expect(check([], [])).toMatchObject({ stop: [], partial: [], later: 3 })
    expect(check([data])).toMatchObject({ stop: [], partial: [], later: 0 })
    expect(check([])).toMatchObject({ stop: [{ id: 'a', reasons: [{ kind: 'point-gone' }] }], partial: [{ id: 'b' }, { id: 'c' }] })
  })
  it('reads the declaration again when a different package is staged at the same version', async () => {
    const e = { plugins: [{ ...BASE, extensionPoints: [data] }, ...addons], hooksOf: () => [point] }
    t.staged!.manifest.extensionPoints = [data]
    await settle(e)
    expect(letters).toHaveLength(0)
    setMarket({ pendingVersion: undefined })
    t.staged = stagedInfo([], { manifest: { apiVersion: 1, extensionPoints: [] } })
    setMarket()
    await settle(e)
    expect(t.stagedCalls).toBe(2)
    expect(letters).toHaveLength(1)
    expect(letters[0].body).toContain(data.name)
  })
  it.each(['point-gone', 'point-kind', 'point-version'] as const)('round-trips a %s hold and preserves it on failed reads', async reason => {
    const { parseMarketAddonHold } = await import('../../../../../shared/marketPluginUpdates')
    const base = { ...BASE, extensionPoints: [data] }
    const e = { plugins: [base, ...addons], hooksOf: () => [point] }
    setMarket({ holdOnAddonMismatch: true })
    t.staged!.manifest.extensionPoints = reason === 'point-gone' ? [] : reason === 'point-kind'
      ? [{ name: data.name, kind: 'collection' }] : [{ ...data, version: 2 }]
    await settle(e)
    const hold = t.market!.items[0].addonHold!
    expect(parseMarketAddonHold(hold)?.addons[0]).toMatchObject({ reason, detail: data.name })
    expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { notified: true } })
    expect(letters).toHaveLength(1)
    expect(letters[0].body).toContain(data.name)
    const saved = localStorage.getItem(ADDON_PRESWAP_PREFIX + BASE.id)
    resetAddonPreswapForTest(t.market)
    t.staged!.manifest.extensionPointProblems = ['unreadable']
    await settle(e)
    expect(localStorage.getItem(ADDON_PRESWAP_PREFIX + BASE.id)).toBe(saved)
    expect(t.holds).toHaveLength(1)
  })
})

it('keeps activity prechecks with points off and a malformed declaration', async () => {
  t.staged!.manifest.extensionPointProblems = ['invalid']
  await settle({ plugins: [{ ...BASE, extensionPointProblems: ['invalid'] }, ...addons] })
  expect(readAddonPreswap(BASE.id)).toMatchObject({ kind: 'ok', value: { stop: [{ id: REQ.id, reasons: [{ kind: 'event-gone' }] }] } })
  expect(letters).toHaveLength(1)
})
