// @vitest-environment happy-dom
/**
 * 升级体检补上引擎那一半(第 5 期第 6 步)的纯函数:原插件工具表什么时候算全的、声明的工具在不在、商店别名、
 * 快照里的工具 / 技能名(老记录照读、只增不减、两版比)、清单 extends[].uses 的消毒。
 */
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginInfo } from '../../../services/backendService'
import { sanitizeExtends } from '@amadeus-shared/ipc'
import {
  addonBaseToolsFor, addonBaseToolsIdleForTest, addonBaseToolsOf, addonBaseToolsPending, addonToolCandidates, addonToolUses,
  attachAddonBaseToolsDeps, marketToolAlias, probeAddonBaseTools, resetAddonBaseToolsForTest,
} from './engineTools'
import { ADDON_SURFACE_PREFIX, addonSurface, compareAddonSurface, noteAddonSurface, resetAddonSurfaceForTest } from './surface'

const row = (id: string, over: Partial<PluginInfo> = {}): PluginInfo => ({
  id, name: id, description: '', scopes: ['global'], settings: null, source: 'folder', enabled: true, active: true, ...over,
})

describe('原插件这一版的工具表', () => {
  it('引擎答了、包里每个引擎插件都在跑 → 全的(并集)', () => {
    expect(addonBaseToolsOf([row('a', { tools: ['x', 'y'] }), row('b', { tools: ['z'] })], ['a', 'b'])).toEqual({ kind: 'ok', tools: ['x', 'y', 'z'] })
    // 包里没有引擎插件:工具表就是空的(声明的工具都对不上)
    expect(addonBaseToolsOf([], [])).toEqual({ kind: 'ok', tools: [] })
  })

  it('读不到 / 不全 = 不知道,不当成「工具没了」', () => {
    expect(addonBaseToolsOf(null, ['a']).kind).toBe('unknown') // 引擎没答
    expect(addonBaseToolsOf([row('a')], undefined).kind).toBe('unknown') // 包清单读不出来
    expect(addonBaseToolsOf([], ['a']).kind).toBe('unknown') // 不在列表里
    expect(addonBaseToolsOf([row('a', { enabled: false })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { active: false })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { active: undefined })], ['a']).kind).toBe('unknown') // 老引擎不给 active
    expect(addonBaseToolsOf([row('a', { needsRestart: true, tools: ['old'] })], ['a']).kind).toBe('unknown') // 老实例还在跑,报的是旧名字
    expect(addonBaseToolsOf([row('a', { waitingFor: [{ id: 'q', reason: 'missing' }] })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { lastError: 'boom' })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { settling: true })], ['a']).kind).toBe('unknown')
    // 畸形回包不当「没有工具」:开关不是 true、工具名单里有非字符串、同一个 id 两行;全部工具读不到
    expect(addonBaseToolsOf([row('a', { enabled: 'false' as never })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { tools: [13] as never })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { tools: ['x'] }), row('a', { tools: [] })], ['a']).kind).toBe('unknown')
    expect(addonBaseToolsOf([row('a', { tools: ['x'] })], ['a'], null).kind).toBe('unknown')
  })
})

describe('声明用到的工具在不在', () => {
  const ok = { kind: 'ok' as const, tools: ['fc_export', 'fc_review'] }
  it('改了名 → missing,点名缺哪个;都在 → ok', () => {
    expect(addonToolUses(['fc_review', 'fc_stats'], ok)).toEqual({ kind: 'missing', tools: ['fc_stats'] })
    expect(addonToolUses(['fc_review'], ok)).toEqual({ kind: 'ok' })
  })
  it('撞名被引擎剔出原插件名下、但引擎里还有这个名字 → 不算没了', () => {
    expect(addonToolUses(['fc_review'], { kind: 'ok', tools: [], all: ['fc_review', 'other'] })).toEqual({ kind: 'ok' })
    expect(addonToolUses(['fc_review'], { kind: 'ok', tools: [], all: ['other'] })).toEqual({ kind: 'missing', tools: ['fc_review'] })
  })
  it('没声明 = 不推断;工具表不知道 = 不说', () => {
    expect(addonToolUses(undefined, ok)).toEqual({ kind: 'undeclared' })
    expect(addonToolUses([], ok)).toEqual({ kind: 'undeclared' })
    expect(addonToolUses(['fc_review'], { kind: 'unknown', why: 'engine-unread' })).toEqual({ kind: 'unknown' })
    expect(addonToolUses(['fc_review'], undefined)).toEqual({ kind: 'unknown' })
  })
  it('商店装的原插件:引擎起了别名,按原名算出别名再比(和引擎同一个算法)', async () => {
    const engineAlias = (id: string, name: string) => `market_${name.slice(0, 16)}_${createHash('sha256').update(id + ':' + name).digest('hex').slice(0, 32)}`
    expect(await marketToolAlias('fc-engine', 'flashcards_review_today')).toBe(engineAlias('fc-engine', 'flashcards_review_today'))
    const cands = await addonToolCandidates(['flashcards_review_today', 'gone'], ['fc-engine'])
    const tools = { kind: 'ok' as const, tools: [engineAlias('fc-engine', 'flashcards_review_today')] }
    expect(addonToolUses(['flashcards_review_today', 'gone'], tools, cands)).toEqual({ kind: 'missing', tools: ['gone'] })
  })
})

describe('探测', () => {
  beforeEach(() => { resetAddonBaseToolsForTest({ retryMs: 0 }); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
  afterEach(() => resetAddonBaseToolsForTest())
  const want = { baseId: 'flashcards', sig: 's1', enginePlugins: ['fc-engine'], declared: ['fc_review'] }

  it('开关关着(没接 / on=false):不问、不等', async () => {
    const list = vi.fn(async () => [row('fc-engine', { tools: ['fc_review'] })])
    probeAddonBaseTools([want], () => {})
    expect(addonBaseToolsPending([want])).toBe(false)
    attachAddonBaseToolsDeps({ on: () => false, target: async () => ({}) as never, list, tools: async () => [] })
    probeAddonBaseTools([want], () => {})
    await addonBaseToolsIdleForTest()
    expect(list).not.toHaveBeenCalled()
    expect(addonBaseToolsPending([want])).toBe(false)
  })

  it('问到了记下;不知道的再问,问满次数就不再等;签名变了重问', async () => {
    let answer: PluginInfo[] | null = null
    const list = vi.fn(async () => answer)
    attachAddonBaseToolsDeps({ on: () => true, target: async () => ({}) as never, list, tools: async () => [] })
    expect(addonBaseToolsPending([want])).toBe(true)
    let after = 0
    // 引擎没答:不算问过(6 次之后照样等)
    for (let i = 0; i < 6; i++) { probeAddonBaseTools([want], () => { after++ }); await addonBaseToolsIdleForTest() }
    expect(addonBaseToolsPending([want])).toBe(true)
    // 引擎答了、原插件的引擎插件没在跑:问满 6 次就不再等
    answer = [row('fc-engine', { active: false })]
    for (let i = 0; i < 6; i++) { probeAddonBaseTools([want], () => { after++ }); await addonBaseToolsIdleForTest() }
    expect(list).toHaveBeenCalledTimes(12)
    expect(addonBaseToolsFor('flashcards', 's1')?.read.kind).toBe('unknown')
    expect(addonBaseToolsPending([want])).toBe(false) // 问满了:汇总信不再等它(照「不知道」写)
    expect(after).toBeGreaterThan(0)
    answer = [row('fc-engine', { tools: ['fc_review'] })]
    probeAddonBaseTools([{ ...want, sig: 's2' }], () => {})
    await addonBaseToolsIdleForTest()
    expect(addonBaseToolsFor('flashcards', 's2')?.read).toMatchObject({ kind: 'ok', tools: ['fc_review'] })
    expect(addonBaseToolsFor('flashcards', 's1')).toBeUndefined()
  })
})

describe('快照里的工具 / 技能名', () => {
  beforeEach(() => { localStorage.clear(); resetAddonSurfaceForTest() })
  const obs = (version: string, over: object = {}) => ({ baseId: 'flashcards', packageId: 'flashcards', version, commands: ['export'], views: [], events: [], logged: [], ...over })

  it('老记录(没有 tools / skills)照读,不判成读不出来;之后补记', () => {
    localStorage.setItem(`${ADDON_SURFACE_PREFIX}flashcards`, JSON.stringify({ v: 1, packageId: 'flashcards', versions: [{ version: '1.0.0', commands: ['export'], views: [], events: [], logged: [], late: { commands: [], views: [] }, incomplete: [], first: 1, seen: 1 }] }))
    expect(addonSurface('flashcards', '1.0.0').kind).toBe('ok')
    expect(noteAddonSurface(obs('1.0.0', { tools: ['fc_review'], skills: ['fc-skill'] }), { transition: true })).toBe('wrote')
    expect(addonSurface('flashcards', '1.0.0')).toMatchObject({ kind: 'ok', value: { tools: ['fc_review'], skills: ['fc-skill'] } })
  })

  it('不知道(null / 不给)不记、不动已记的;同一版只增不减', () => {
    noteAddonSurface(obs('1.0.0', { tools: ['a'] }), { transition: true })
    noteAddonSurface(obs('1.0.0', { tools: null }), { transition: false })
    noteAddonSurface(obs('1.0.0', { tools: ['b'] }), { transition: false })
    expect(addonSurface('flashcards', '1.0.0')).toMatchObject({ kind: 'ok', value: { tools: ['a', 'b'] } })
    noteAddonSurface(obs('1.1.0'), { transition: true })
    expect(addonSurface('flashcards', '1.1.0').kind === 'ok' && (addonSurface('flashcards', '1.1.0') as { value: { tools?: string[] } }).value.tools).toBeUndefined()
  })

  it('两版都记过才比;改名 = 一个少了一个多了', () => {
    noteAddonSurface(obs('1.0.0', { tools: ['fc_review'] }), { transition: true })
    noteAddonSurface(obs('1.1.0'), { transition: true })
    const c1 = compareAddonSurface('flashcards', '1.0.0', '1.1.0')
    expect(c1.known && c1.tools).toBeUndefined()
    noteAddonSurface(obs('1.1.0', { tools: ['fc_review_today'] }), { transition: false })
    const c2 = compareAddonSurface('flashcards', '1.0.0', '1.1.0')
    expect(c2.known && c2.tools).toEqual({ added: ['fc_review_today'], removed: ['fc_review'], unknown: [] })
  })

  it('坏形状的 tools 整份不认(不悄悄丢)', () => {
    localStorage.setItem(`${ADDON_SURFACE_PREFIX}flashcards`, JSON.stringify({ v: 1, packageId: 'flashcards', versions: [{ version: '1.0.0', commands: [], views: [], events: [], logged: [], late: { commands: [], views: [] }, incomplete: [], tools: 'x', first: 1, seen: 1 }] }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(addonSurface('flashcards', '1.0.0').kind).toBe('unknown')
  })
})

describe('清单 extends[].uses.tools', () => {
  it('消毒:去重、丢坏名字、没有可用的 = 没声明', () => {
    expect(sanitizeExtends({ id: 'flashcards', uses: { tools: ['fc_review', 'fc_review', 'bad name', 3, 'a:b.c-d'] } }).bases[0].uses).toEqual({ tools: ['fc_review', 'a:b.c-d'] })
    expect(sanitizeExtends({ id: 'flashcards', uses: { tools: ['bad name'] } }).bases[0].uses).toBeUndefined()
    expect(sanitizeExtends({ id: 'flashcards', uses: 'x' }).bases[0].uses).toBeUndefined()
    expect(sanitizeExtends({ id: 'flashcards' }).bases[0].uses).toBeUndefined()
  })
})
