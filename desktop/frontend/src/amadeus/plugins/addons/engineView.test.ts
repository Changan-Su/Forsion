/**
 * 拓展带自己的工具和技能第 4 步「看得见」:记录 → 设置页拓展那一行(engineView.ts)。方案图 engine-half-ui.html 的 B + 7a,8 种情形逐个钉:
 *  ① 都装上 ② 工具很多(多于 8 个收成前 6 个)③ 一部分撞名没装 ④ 技能装上但工具没跑起来 ⑤ 整个没装上(各种原因,含 not-found / unknown)
 *  ⑥ 要重启 ⑦ 拓展没在跑(7a:什么都不画,哪怕还有上一轮的记录)⑧ 不带工具和技能(不画)。
 * 另钉:conflictsWith 解码(认不出的当不知道)、撞名对方的显示名、两组引擎插件只坏一组、浮窗读到的怪记录不当成装上。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
import { describe, expect, it } from 'vitest'
import { translate } from '../../../i18n'
import { addonConflictOf, addonPackageOf, type PluginAddonPackageReport } from '../../../services/backendService'
import type { AddonEngineRecord } from './engineHalf'
import { addonEngineRowView, addonEngineShown, type AddonEngineNames } from './engineView'
import { ADDON_STATES } from './state'

const K = 'settings.amadeusPlugins.addons.engine'
const names: AddonEngineNames = {
  plugin: (id) => (id === 'cardbox-engine' ? '卡片盒' : undefined),
  addon: (folder) => (folder === 'Other-addon' ? '别人的拓展' : undefined),
}
const pkg = (extra: Partial<PluginAddonPackageReport> = {}): PluginAddonPackageReport => ({
  folder: 'Kit', nominated: true, has: { tanguPlugins: true, skills: true, agents: false },
  enginePlugins: [{ id: 'kit', state: 'active' }], tools: ['review_due_cards', 'schedule_review'], skills: ['flashcard-coach'], mcpServers: [], skipped: [], ...extra,
})
const installed = (extra: Partial<PluginAddonPackageReport> = {}): AddonEngineRecord => ({ folder: 'Kit', outcome: 'installed', report: pkg(extra) })
const view = (r: AddonEngineRecord | undefined, state: Parameters<typeof addonEngineRowView>[1] = 'running') => addonEngineRowView(r, state, names)
const plain = (s: string, name: string): string => s.replace('\u0000', name)

describe('8 种情形', () => {
  it('① 都装上:工具、技能各一组,名字原样按回报顺序;没有标记、没有小字', () => {
    const v = view(installed())!
    expect(v.groups.map((g) => [g.kind, g.label, g.names, g.skipped])).toEqual([
      ['tools', translate(`${K}.tools`), ['review_due_cards', 'schedule_review'], []],
      ['skills', translate(`${K}.skills`), ['flashcard-coach'], []],
    ])
    expect(v.notes).toEqual([])
    expect(v.badges).toEqual([])
    expect(v.restart).toBe(false)
  })
  it('② 工具很多:多于 8 个时前 6 个 +「还有 N 个」,展开给全;8 个及以下全给;MCP 服务单独一组', () => {
    const many = Array.from({ length: 14 }, (_, i) => `anki_${i}`)
    const v = view(installed({ tools: many, skills: [], mcpServers: ['anki-connect'] }))!
    expect(v.groups.map((g) => g.kind)).toEqual(['tools', 'mcp'])
    expect(addonEngineShown(v.groups[0].names, false)).toEqual({ shown: many.slice(0, 6), rest: 8 })
    expect(addonEngineShown(v.groups[0].names, true)).toEqual({ shown: many, rest: 0 })
    expect(addonEngineShown(many.slice(0, 8), false)).toEqual({ shown: many.slice(0, 8), rest: 0 })
    expect(translate(`${K}.more`, { n: 8 })).not.toContain(K)
  })
  it('③ 一部分撞名没装:名字排在本组末尾,下面一句写撞上了谁,右侧「N 个没装上」', () => {
    const v = view(installed({
      tools: ['search_cards'], skills: ['local:study-planner'],
      skipped: [
        { kind: 'tool', name: 'open_card', conflictsWith: { kind: 'plugin', plugin: 'cardbox-engine' } },
        { kind: 'skill', name: 'local:coach', conflictsWith: { kind: 'skill', source: 'user' } },
      ],
    }))!
    expect(v.groups.map((g) => [g.kind, g.names, g.skipped])).toEqual([['tools', ['search_cards'], ['open_card']], ['skills', ['study-planner'], ['coach']]])
    expect(v.notes.map((n) => [n.warn, n.name, plain(n.text, n.name!)])).toEqual([
      [true, 'open_card', translate(`${K}.skip.tool.owner`, { name: 'open_card', owner: '卡片盒' })],
      [true, 'coach', translate(`${K}.skip.skill.user`, { name: 'coach' })],
    ])
    expect(v.badges).toEqual([translate(`${K}.badge.skipped`, { n: 2 })])
  })
  it('④ 技能装上但带的工具没跑起来:照样列技能;「工具没装上」+ 右侧标记;入口缺了(没有引擎插件)换一句原因', () => {
    const failed = view(installed({ tools: [], enginePlugins: [{ id: 'kit', state: 'failed' }] }))!
    expect(failed.groups.map((g) => g.kind)).toEqual(['skills'])
    expect(failed.notes).toEqual([{ key: 'tools-missing', warn: true, title: 'kit: failed',
      text: translate(`${K}.toolsMissing`, { reason: translate(`${K}.why.engine-failed`) }) }])
    expect(failed.badges).toEqual([translate(`${K}.badge.tools`)])
    const noEntry = view(installed({ tools: [], enginePlugins: [] }))!
    expect(noEntry.notes[0].text).toBe(translate(`${K}.toolsMissing`, { reason: translate(`${K}.why.not-recognized`) }))
    // 包里本来就没有引擎插件(只带技能):不提工具
    expect(view(installed({ tools: [], enginePlugins: [], has: { tanguPlugins: false, skills: true } }))!.notes).toEqual([])
  })
  it('⑤ 整个没装上:「工具和技能没装上:原因」;只有四种原因挂右侧标记;细节进悬停', () => {
    const badgeOf: Record<string, string | undefined> = {
      'old-engine': translate(`${K}.badge.oldEngine`), 'not-recognized': translate(`${K}.badge.tools`), 'engine-failed': translate(`${K}.badge.tools`), 'not-found': translate(`${K}.badge.tools`),
    }
    for (const miss of ['old-engine', 'unsupported', 'unreachable', 'not-local', 'dev-copy', 'shadowed', 'not-recognized', 'engine-failed', 'not-found', 'unknown'] as const) {
      const v = view({ folder: 'Kit', outcome: 'missing', miss, detail: 'why' })!
      expect(v.groups).toEqual([])
      expect(v.notes).toEqual([{ key: 'missing', title: 'why', text: translate(`${K}.missing`, { reason: translate(`${K}.why.${miss}`) }) }])
      expect(v.notes[0].text).not.toContain('settings.amadeusPlugins')
      expect(v.badges).toEqual(badgeOf[miss] ? [badgeOf[miss]] : [])
    }
    // 原因不带「引擎插件」这个内部词
    for (const miss of ['not-recognized', 'engine-failed']) {
      expect(translate(`${K}.why.${miss}`)).not.toMatch(/引擎插件|engine plugin/)
    }
    // 状态算不出来(state = null)时记录是 missing:unknown,照样说
    expect(view({ outcome: 'missing', miss: 'unknown' }, null)!.notes[0].text).toContain(translate(`${K}.why.unknown`))
  })
  it('⑥ 要重启:小字照旧 + 「立即重启」', () => {
    const v = view(installed({ tools: ['speak_card'], skills: [], needsRestart: true, enginePlugins: [{ id: 'kit', state: 'pending' }] }))!
    expect(v.notes).toEqual([{ key: 'restart', text: translate(`${K}.restart`) }])
    expect(v.restart).toBe(true)
    expect(v.groups.map((g) => g.names)).toEqual([['speak_card']])
  })
  it('⑦ 拓展没在跑(7a):不点名的状态一律什么都不画,哪怕手上还有上一轮的记录', () => {
    for (const s of ADDON_STATES) {
      const v = view(installed(), s)
      if (['partial', 'waiting', 'not-shown', 'unchecked', 'running', 'data-changed'].includes(s)) expect(v).toBeDefined()
      else expect(v, s).toBeUndefined()
    }
    expect(view(undefined)).toBeUndefined()
  })
  it('⑧ 不带工具和技能(或回报里还没有东西):不画,那一行和今天一样', () => {
    expect(view(installed({ tools: [], skills: [], mcpServers: [], has: { tanguPlugins: false, skills: false }, enginePlugins: [] }))).toBeUndefined()
  })
})

describe('数据缺口', () => {
  it('conflictsWith 按白名单解:认得的各种形状留下,别的当不知道', () => {
    expect(addonConflictOf({ kind: 'core' })).toEqual({ kind: 'core' })
    expect(addonConflictOf({ kind: 'plugin', plugin: 'cardbox-engine' })).toEqual({ kind: 'plugin', plugin: 'cardbox-engine' })
    expect(addonConflictOf({ kind: 'plugin', name: 'other-engine' })).toEqual({ kind: 'plugin', plugin: 'other-engine' })
    expect(addonConflictOf({ kind: 'plugin' })).toEqual({ kind: 'plugin' })
    expect(addonConflictOf({ kind: 'addon', package: 'Other-addon' })).toEqual({ kind: 'addon', package: 'Other-addon' })
    expect(addonConflictOf({ kind: 'addon' })).toBeUndefined()
    expect(addonConflictOf({ kind: 'skill', source: 'builtin' })).toEqual({ kind: 'skill', source: 'builtin' })
    expect(addonConflictOf({ kind: 'user', extra: 1 })).toEqual({ kind: 'user' })
    expect(addonConflictOf({ kind: 'what' })).toBeUndefined()
    expect(addonConflictOf('core')).toBeUndefined()
    expect(addonConflictOf({ kind: 'addon', package: 'a\u0007b' })).toBeUndefined()
    const p = addonPackageOf({ folder: 'K', nominated: true, skipped: [{ kind: 'tool', name: 'x', conflictsWith: { kind: 'core' } }, { kind: 'tool', name: 'y', conflictsWith: { kind: '??' } }] })
    expect(p?.skipped).toEqual([{ kind: 'tool', name: 'x', conflictsWith: { kind: 'core' } }, { kind: 'tool', name: 'y' }])
  })
  it('撞名的每一种对方都有一句,找不到显示名时用原样的 id / 目录名,对方不知道时不点名', () => {
    const one = (kind: 'tool' | 'skill' | 'mcp', c: unknown) => {
      const v = view(installed({ skipped: [{ kind, name: 'n', ...(c ? { conflictsWith: addonConflictOf(c) } : {}) }] }))!
      return plain(v.notes.find((x) => x.name === 'n')!.text, 'n')
    }
    expect(one('tool', { kind: 'core' })).toBe(translate(`${K}.skip.tool.core`, { name: 'n' }))
    expect(one('tool', { kind: 'reserved' })).toBe(translate(`${K}.skip.tool.reserved`, { name: 'n' }))
    expect(one('tool', { kind: 'plugin', plugin: 'raw-engine' })).toBe(translate(`${K}.skip.tool.owner`, { name: 'n', owner: 'raw-engine' }))
    expect(one('tool', { kind: 'plugin' })).toBe(translate(`${K}.skip.tool.other`, { name: 'n' }))
    expect(one('tool', { kind: 'addon', package: 'Other-addon' })).toBe(translate(`${K}.skip.tool.owner`, { name: 'n', owner: '别人的拓展' }))
    expect(one('tool', null)).toBe(translate(`${K}.skip.tool.other`, { name: 'n' }))
    expect(one('skill', { kind: 'skill', source: 'builtin' })).toBe(translate(`${K}.skip.skill.builtin`, { name: 'n' }))
    expect(one('skill', { kind: 'skill', source: 'bundle' })).toBe(translate(`${K}.skip.skill.bundle`, { name: 'n' }))
    expect(one('skill', { kind: 'skill', source: 'project' })).toBe(translate(`${K}.skip.skill.other`, { name: 'n' }))
    expect(one('skill', { kind: 'disabled' })).toBe(translate(`${K}.skip.skill.disabled`, { name: 'n' }))
    expect(one('skill', { kind: 'unknown' })).toBe(translate(`${K}.skip.skill.unknown`, { name: 'n' }))
    expect(one('mcp', { kind: 'user' })).toBe(translate(`${K}.skip.mcp.user`, { name: 'n' }))
    expect(one('mcp', { kind: 'unknown' })).toBe(translate(`${K}.skip.mcp.unknown`, { name: 'n' }))
    expect(one('mcp', { kind: 'plugin', plugin: 'cardbox-engine' })).toBe(translate(`${K}.skip.mcp.owner`, { name: 'n', owner: '卡片盒' }))
  })
  it('一个包两组工具、只坏一组:引擎说不出少了哪些名字 → 「部分工具没装上」不列名字,细节进悬停', () => {
    const v = view(installed({ enginePlugins: [{ id: 'kit', state: 'active' }, { id: 'kit-extra', state: 'failed' }] }))!
    expect(v.notes).toEqual([{ key: 'tools-partial', warn: true, title: 'kit-extra: failed', text: translate(`${K}.toolsPartial`) }])
    expect(v.badges).toEqual([translate(`${K}.badge.toolsPartial`)])
    // 一组的 provider 被占着没登记(kind:provider)也算一部分没装上
    expect(view(installed({ skipped: [{ kind: 'provider', name: 'addon:Kit:kit:x' }] }))!.notes.map((n) => n.key)).toEqual(['tools-partial'])
  })
  it('浮窗读到的怪记录:report 形状不对 → 装上了也不画;字段类型不对的丢掉', () => {
    expect(view({ outcome: 'installed', report: 'x' as unknown as PluginAddonPackageReport })).toBeUndefined()
    expect(view({ outcome: 'installed' })).toBeUndefined()
    const v = view({ outcome: 'installed', report: { folder: 'K', nominated: true, tools: ['ok', 3, ''], skills: 'bad' } as unknown as PluginAddonPackageReport })!
    expect(v.groups).toEqual([{ kind: 'tools', label: translate(`${K}.tools`), names: ['ok'], skipped: [] }])
    expect(view({ outcome: 'weird' } as unknown as AddonEngineRecord)).toBeUndefined()
    // 引擎没点上的、别的包的回报、状态算不出来时的「装上了」:都不列名字
    expect(view({ outcome: 'installed', report: pkg({ nominated: false }) })).toBeUndefined()
    expect(view({ folder: 'Kit', outcome: 'installed', report: pkg({ folder: 'Other' }) })).toBeUndefined()
    expect(view(installed(), null)).toBeUndefined()
    // 认不出的原因(怪字符串 / 对象)→ 「状态读不出来」,不漏 key、不炸
    for (const miss of ['bogus', { toString: 1 }]) {
      expect(view({ outcome: 'missing', miss } as unknown as AddonEngineRecord)!.notes[0].text)
        .toBe(translate(`${K}.missing`, { reason: translate(`${K}.why.unknown`) }))
    }
  })
  it('整个没装上、但要重启才装得上(升级后热换不了):也给「立即重启」', () => {
    const v = view({ folder: 'Kit', outcome: 'missing', miss: 'engine-failed', report: pkg({ tools: [], skills: [], enginePlugins: [{ id: 'kit', state: 'failed', needsRestart: true } as never] }) })!
    expect(v.restart).toBe(true)
    expect(v.notes.map((n) => n.key)).toEqual(['missing', 'restart'])
  })
  it('元信息撞了、挂在它上面的工具一件都没登记:说「工具没装上」', () => {
    const v = view(installed({ tools: [], skipped: [{ kind: 'meta', name: 'kit-meta' }] }))!
    expect(v.notes.map((n) => n.key)).toEqual(['tools-missing'])
    expect(v.badges).toEqual([translate(`${K}.badge.tools`)])
  })
})
