import { describe, expect, it } from 'vitest'
import type { MarketCard } from '../types'
import { ackOf, chatItemExtras, compactCount, confirmNeededOf, confirmOf, fetchPlanCards, installPlan, pluginRunsCode, publisherOf, storeUnreviewed } from './marketCollected'

const SH = '25aae625'
const card = (id: string, over: Partial<MarketCard> = {}): MarketCard => ({
  id: `src_${SH}_${id}`, type: 'skill', source: 'github', name: id, summary: '', author: 'a', installSlug: `src-${SH}-${id}`, downloads: 1, latestVersion: '1', ...over,
} as MarketCard)
const pre = (id: string, over: Record<string, unknown> = {}) => ({ id: `src_${SH}_${id}`, itemId: id, name: id, installSlug: `src-${SH}-${id}`, scripts: 0, auditWarn: false, ...over })

describe('publisherOf', () => {
  const sources = [{ id: '0a1b2c3d', title: '图片 Skills 大全' }] as never
  it('labels Forsion items official / developer, collected skills skills.sh, other sources unreviewed or removed', () => {
    expect(publisherOf({ id: 'latex-suite', publisher: 'official' })).toEqual({ kind: 'official' })
    expect(publisherOf({ id: 'latex-suite', origin: { kind: 'forsion', publisher: 'official' } })).toEqual({ kind: 'official' })
    expect(publisherOf({ id: 'x' })).toEqual({ kind: 'developer' })
    expect(publisherOf({ id: `src_${SH}_trailmap` }, sources)).toEqual({ kind: 'builtin' })
    expect(publisherOf({ id: 'src_0a1b2c3d_poster' }, sources)).toEqual({ kind: 'source', title: '图片 Skills 大全' })
    expect(publisherOf({ id: 'src_9c9c9c9c_meme' }, sources)).toEqual({ kind: 'removed' })
    // Without the desktop's source table (web), the item's own title stands in.
    expect(publisherOf({ id: 'src_9c9c9c9c_meme', origin: { sourceTitle: 'Meme' } })).toEqual({ kind: 'source', title: 'Meme' })
    // A chat row claiming to be Forsion's doesn't hide that its id is a source's.
    expect(publisherOf({ id: 'src_0a1b2c3d_poster', origin: { kind: 'forsion', publisher: 'official' } }, sources)).toEqual({ kind: 'source', title: '图片 Skills 大全' })
  })
})

describe('installPlan', () => {
  const a = card('a', { prereqs: [pre('b'), pre('gone', { missing: true })] as never })
  const b = card('b', { prereqs: [pre('c'), pre('a')] as never, collected: { scripts: 3, audit: { gen: 'safe', socket: 'safe', snyk: 'safe' } } as never })
  const c = card('c', { collected: { scripts: 0, audit: { gen: 'high', socket: 'safe', snyk: 'safe' } } as never })
  const lookup = (id: string) => [a, b, c].find((x) => x.id === id)
  it('installs prerequisites first, transitively and once each, and reports the ones not collected', () => {
    const plan = installPlan(a, { installed: () => false, lookup })
    expect(plan.steps.map((s) => s.name)).toEqual(['c', 'b', 'a'])
    expect(plan.missing).toEqual(['gone'])
    expect(plan.steps.map((s) => [s.scripts, s.audit])).toEqual([[0, true], [3, false], [0, false]])
  })
  it('skips prerequisites already installed, and Forsion items have no plan beyond themselves', () => {
    expect(installPlan(a, { installed: (slug) => slug.endsWith('-b'), lookup }).steps.map((s) => s.name)).toEqual(['c', 'a'])
    expect(installPlan(card('x', { id: 'plain' }), { installed: () => false, lookup }).steps.map((s) => s.id)).toEqual(['plain'])
  })
  it('fetches the prerequisite cards it needs, level by level', async () => {
    const asked: string[] = []
    const got = await fetchPlanCards(a, async (id) => { asked.push(id); return lookup(id) ?? null })
    expect([...got.keys()].sort()).toEqual([b.id, c.id])
    expect(asked).not.toContain(a.id)
  })
})

describe('confirmations', () => {
  it('asks for items with scripts or an audit warning, taking the higher of the catalog and what main counted', () => {
    const steps = [{ id: `src_${SH}_b`, type: 'skill', name: 'b', installSlug: 'x', scripts: 0, audit: false }, { id: `src_${SH}_a`, type: 'skill', name: 'a', installSlug: 'y', scripts: 2, audit: false }] as never
    expect(confirmOf(steps)).toMatchObject({ scripts: 2, audit: false })
    const found = { [`src_${SH}_b`]: { scripts: 1, audit: true } }
    expect(confirmOf(steps, found)).toMatchObject({ scripts: 3, audit: true })
    expect(confirmOf([{ id: 'forsion-item', type: 'skill', name: 'f', installSlug: 'f', scripts: 4, audit: false }] as never)).toBeNull()
    expect(ackOf((steps as never[])[1], { scripts: 1, audit: true })).toEqual({ scripts: 2, audit: true })
  })
  it('reads the counts main refused with, through the IPC wrapper', () => {
    expect(confirmNeededOf(new Error("Error invoking remote method 'market:install': Error: install: confirm-needed scripts=9 audit=1"))).toEqual({ scripts: 9, audit: true })
    expect(confirmNeededOf({ raw: 'install: confirm-needed scripts=0 audit=1', message: 'x' })).toEqual({ scripts: 0, audit: true })
    expect(confirmNeededOf(new Error('install: skill-invalid'))).toBeNull()
  })
})

describe('chatItemExtras', () => {
  it('keeps well-formed optional fields and drops the rest', () => {
    expect(chatItemExtras({
      publisher: 'official', downloads: 12.7, origin: { kind: 'collected', sourceId: SH, sourceTitle: ' skills.sh ' },
      requirements: { cli: true, apiKeys: ['OPENAI_API_KEY', 'bad key'], desktopOnly: false, scripts: 9, auditWarn: true },
    })).toEqual({
      publisher: 'official', downloads: 12, origin: { kind: 'collected', sourceId: SH, sourceTitle: 'skills.sh' },
      requirements: { cli: true, apiKeys: ['OPENAI_API_KEY'], desktopOnly: false, scripts: 9, auditWarn: true },
    })
    expect(chatItemExtras({ publisher: 'admin', downloads: -1, origin: { kind: 'evil' }, requirements: null })).toEqual({})
    expect(chatItemExtras({ origin: { kind: 'source', sourceId: 'NOT-HEX!' } })).toEqual({ origin: { kind: 'source' } })
    expect(chatItemExtras(null)).toEqual({})
  })
})

describe('compactCount', () => {
  it('writes counts the way the store does', () => {
    expect(compactCount(1650274, 'zh')).toBe('165 万')
    expect(compactCount(841892, 'zh')).toBe('84.2 万')
    expect(compactCount(408, 'zh')).toBe('408')
    expect(compactCount(1650274, 'en')).toBe('1.7M')
  })
})

describe('安装卡说明插件权限:pluginRunsCode', () => {
  const store = (over: Record<string, unknown> = {}) => ({ id: '7f3c9a10-0000-4000-8000-000000000001', type: 'amadeus-plugin', ...over })
  it('商店插件:没说 / 说有代码 → 带代码;说没代码 → 不带', () => {
    expect(pluginRunsCode(store())).toBe(true)
    expect(pluginRunsCode(store({ type: 'plugin' }))).toBe(true)
    expect(pluginRunsCode(store({ hasCode: true }))).toBe(true)
    expect(pluginRunsCode(store({ hasCode: false }))).toBe(false)
  })
  it('首方插件照样带代码', () => {
    expect(pluginRunsCode(store({ publisher: 'official' }))).toBe(true)
  })
  it('非插件类型不出这一行(说有代码也不出)', () => {
    for (const type of ['skill', 'agent', 'space', 'theme']) expect(pluginRunsCode(store({ type, hasCode: true }))).toBe(false)
  })
  it('只放文件的拓展:没说有代码就不带;说有就带', () => {
    expect(pluginRunsCode(store({ addon: { kind: 'content' } }))).toBe(false)
    expect(pluginRunsCode(store({ addon: { kind: 'content' }, hasCode: true }))).toBe(true)
    expect(pluginRunsCode(store({ addon: { kind: 'feature' } }))).toBe(true)
  })
  it('第三方来源的插件一律带代码,不看 hasCode', () => {
    expect(pluginRunsCode(card('p', { type: 'amadeus-plugin' }))).toBe(true)
    expect(pluginRunsCode({ ...card('p', { type: 'plugin' }), hasCode: false })).toBe(true)
    expect(pluginRunsCode(card('s'))).toBe(false)
  })
})

describe('商店审核标:storeUnreviewed', () => {
  const id = '7f3c9a10-0000-4000-8000-000000000001'
  it('只有明说 reviewed:false 才是未审核;缺省(旧服务端)照旧', () => {
    expect(storeUnreviewed({ id, reviewed: false })).toBe(true)
    expect(storeUnreviewed({ id, reviewed: true })).toBe(false)
    expect(storeUnreviewed({ id })).toBe(false)
  })
  it('来源条目不走这个标(有自己的未审核标)', () => {
    expect(storeUnreviewed({ ...card('x'), reviewed: false })).toBe(false)
  })
  it('对话卡片读出 reviewed / hasCode', () => {
    expect(chatItemExtras({ reviewed: false, hasCode: true })).toMatchObject({ reviewed: false, hasCode: true })
    expect(chatItemExtras({ reviewed: 'no' })).not.toHaveProperty('reviewed')
  })
})
