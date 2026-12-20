/**
 * 插件拓展第 2 期第 1 步「地基」:一个拓展的整体状态算成一处(addons/state.ts)。钉:
 *  ① 优先级表(表驱动):每一格单独成立时就是它;任意两格同时成立时,表里靠前的那格赢 —— 逐对都试一遍;
 *  ② 和第 1 期设置页(PluginAddonsSection 原来的 rowView、详情页提示、拓展卡上的「已暂停」)逐项相同:输入叉乘下,
 *     原来的判法(照抄在下面的 legacy*)和新状态映射出来的行、提示、卡上标签一样 —— 界面观感不变;
 *  ③ 推出来的事实:让它成立的那几条挂接、必需 / 可有可无的没对上、各状态的条数;没在跑时不报没对上;
 *     单条挂接被硬闸标 faulted 不改整体状态(同第 1 期);留位的两种状态(确认 / 合并)不计算;
 *     数据格式变了只看拓展整体的输入(dataCheck.ts 的判定),不看挂接表。
 * 负对照(实跑,见 PR):把表里 mismatch 和 partial 两格对调 → ① 顺序那条和「mismatch 赢 partial」那一对红、② 叉乘红、③ 第一条红。
 */
import { describe, expect, it } from 'vitest'
import { ADDON_STATE_RULES, ADDON_STATES, deriveAddonState, type AddonStateHook, type AddonStateInput } from './state'
import type { AddonHookStatus, AddonState } from './types'

const base = (): AddonStateInput => ({ enabled: true, active: true, hooks: [] })
const hook = (status: AddonHookStatus, optional?: boolean): AddonStateHook => ({ status, ...(optional ? { optional } : {}) })

/** 让每一格单独成立的最小输入(和 base() 合并;hooks 拼接)。 */
const TRIGGER: Record<string, Partial<AddonStateInput>> = {
  unreadable: { unreadable: true },
  blocked: { blocked: true },
  off: { enabled: false },
  'author-closed': { authorClosed: true },
  'original-only': { originalOnly: true },
  // 第 3 期 C5:已并入原版(宿主停着它)
  merged: { active: false, merged: true },
  faulted: { faulted: true },
  failed: { setupFailed: true },
  'base-too-old': { active: false, deps: 'too-old' },
  'base-missing': { active: false, deps: 'missing' },
  'base-waiting': { active: false, deps: 'waiting' },
  'base-off': { active: false, deps: 'off' },
  'sample-failed': { active: false, samples: 'failed' },
  'sample-checking': { active: false, samples: 'checking' },
  mismatch: { hooks: [hook('mismatch')] },
  'data-changed': { dataChanged: true },
  partial: { hooks: [hook('mismatch', true)] },
  waiting: { hooks: [hook('waiting')] },
  'not-shown': { hooks: [hook('not-shown')] },
  unchecked: { hooks: [hook('unchecked')] },
  running: {},
}

/** 两格合起来:布尔取或、active 取与、hooks 拼接;两边都给了 deps 时这一对不试(一个拓展只有一种前置结论)。 */
function merge(a: Partial<AddonStateInput>, b: Partial<AddonStateInput>): AddonStateInput | null {
  if (a.deps && b.deps) return null
  if (a.samples && b.samples) return null // 样例只有一种结论(正在核对 / 没过)
  const out = { ...base(), ...a, ...b, hooks: [...(a.hooks ?? []), ...(b.hooks ?? [])] } as AddonStateInput
  out.active = (a.active ?? true) && (b.active ?? true)
  out.enabled = (a.enabled ?? true) && (b.enabled ?? true)
  return out
}

describe('① 优先级表', () => {
  /** 定下来的先后(不从表里读:表被改了,下面逐对的那些也要红)。 */
  const order: AddonState[] = [
    'unreadable', 'blocked', 'off', 'author-closed', 'original-only', 'merged', 'faulted', 'failed', 'base-too-old', 'base-missing', 'base-waiting', 'base-off',
    'sample-failed', 'sample-checking', 'mismatch', 'data-changed', 'partial', 'waiting', 'not-shown', 'unchecked', 'running',
  ]

  it('表的顺序就是方案定的这一串(改顺序 = 改产品口径)', () => {
    expect(ADDON_STATE_RULES.map((r) => r.state)).toEqual(order)
    // 留位的那种在类型里、读记录时认得,但没有规则(还不计算);数据格式变了第 2 期第 2 步起有规则,排在没对上之后、少一处之前;
    // 已并入原版第 3 期 C5 起有规则,排在「只跑原版」之后、熔断之前(也必须在「原插件没在跑」之前,不然被它吞掉)
    expect(ADDON_STATES).toEqual(expect.arrayContaining(['data-changed', 'confirm', 'merged']))
    expect(new Set(ADDON_STATES).size).toBe(ADDON_STATES.length)
    for (const s of ['confirm'] as AddonState[]) expect(order).not.toContain(s)
  })

  it.each(order)('单独成立:%s', (state) => {
    expect(deriveAddonState({ ...base(), ...TRIGGER[state], hooks: TRIGGER[state].hooks ?? [] }).state).toBe(state)
  })

  const pairs: [AddonState, AddonState][] = []
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) pairs.push([order[i], order[j]])
  it.each(pairs)('两格同时成立:%s 赢 %s', (hi, lo) => {
    const input = merge(TRIGGER[hi], TRIGGER[lo])
    if (!input) return // 两边都是前置结论(too-old / missing / off):同一个拓展不会同时是两种
    expect(deriveAddonState(input).state).toBe(hi)
  })
})

// ── ② 第 1 期的判法(照抄 PluginAddonsSection.tsx 改之前的 rowView / PluginAddonsNotice / PluginAddonHeldBadge) ──

interface Facts {
  blocked: boolean; wanted: boolean; originalOnly: boolean; faulted: boolean; setupFailed: boolean; active: boolean
  /** unmetPluginDeps 的原因(没在跑时):version / missing / off / 齐了。 */
  unmet: 'version' | 'missing' | 'off' | null
  hooks: AddonStateHook[]
}
/** 原来的 rowView:回那一行的样子(标签的 data-addon-state,或没有标签时那行字是哪一种)。 */
function legacyRow(f: Facts): string {
  if (f.blocked) return 'badge:blocked'
  if (!f.wanted) return 'line:off'
  const held = f.originalOnly ? 'original-only' : f.faulted ? 'faulted' : null
  if (held === 'original-only') return 'line:original-only'
  if (held === 'faulted') return 'badge:faulted'
  if (f.setupFailed) return 'badge:failed'
  if (!f.active) return f.unmet === 'version' ? 'badge:too-old' : 'line:base-off'
  const required = f.hooks.filter((h) => h.status === 'mismatch' && !h.optional)
  const optional = f.hooks.filter((h) => h.status === 'mismatch' && h.optional)
  if (required.length) return 'badge:mismatch'
  if (optional.length) return `badge:partial:${optional.length}`
  return 'line:touched'
}
/** 原来的提示里那一项(只看在跑的拓展)。 */
function legacyNotice(f: Facts): string | null {
  if (!f.active) return null
  if (f.hooks.some((h) => h.status === 'mismatch' && !h.optional)) return 'mismatch'
  if (f.hooks.some((h) => h.status === 'mismatch')) return 'partial'
  return null
}
/** 原来拓展卡上那枚「已暂停」。 */
function legacyHeldBadge(f: Facts): string | null {
  if (f.blocked || !f.wanted) return null
  return f.originalOnly ? 'original-only' : f.faulted ? 'faulted' : null
}

/** 新的:状态 → 同样的三样(PluginAddonsSection.tsx 现在的映射)。 */
function newRow(f: Facts): { row: string; notice: string | null; held: string | null } {
  const r = deriveAddonState({
    blocked: f.blocked, enabled: f.wanted, originalOnly: f.originalOnly, faulted: f.faulted && !f.originalOnly, setupFailed: f.setupFailed,
    active: f.active, deps: f.unmet === 'version' ? 'too-old' : f.unmet ?? undefined, hooks: f.hooks,
  })
  const row = ({
    blocked: 'badge:blocked', off: 'line:off', 'original-only': 'line:original-only', faulted: 'badge:faulted', failed: 'badge:failed',
    'base-too-old': 'badge:too-old', 'base-missing': 'line:base-off', 'base-off': 'line:base-off', mismatch: 'badge:mismatch',
    partial: `badge:partial:${r.mismatched.optional.length}`,
  } as Partial<Record<AddonState, string>>)[r.state] ?? 'line:touched'
  const notice = !f.active ? null : r.mismatched.required.length ? 'mismatch' : r.mismatched.optional.length ? 'partial' : null
  const held = r.state === 'faulted' || r.state === 'original-only' ? r.state : null
  return { row, notice, held }
}

describe('② 和第 1 期的设置页逐项相同(观感不变)', () => {
  const B = [false, true]
  const HOOKS: AddonStateHook[][] = [
    [], [hook('ok')], [hook('mismatch')], [hook('mismatch', true)], [hook('mismatch', true), hook('mismatch', true)],
    [hook('mismatch'), hook('mismatch', true), hook('paused')], [hook('waiting')], [hook('not-shown')], [hook('unchecked')],
    [hook('faulted')], [hook('paused')], [hook('mismatch', true), hook('not-shown'), hook('unchecked')],
  ]
  const UNMET: Facts['unmet'][] = [null, 'version', 'missing', 'off']
  const cases: Facts[] = []
  for (const blocked of B) for (const wanted of B) for (const originalOnly of B) for (const faulted of B) for (const setupFailed of B)
    for (const active of B) for (const unmet of UNMET) for (const hooks of HOOKS) {
      // 不会同时出现的组合不试:在跑的拓展前置一定齐了、挂接表里只有在跑的拓展的条目、加载失败的不在跑。
      // 「在跑却被挡下 / 关着 / 停住」(对齐前的那一瞬)照样试:提示按挂接的结论,和原来一样
      if (active && (unmet || setupFailed)) continue
      if (!active && hooks.length) continue
      cases.push({ blocked, wanted, originalOnly, faulted, setupFailed, active, unmet, hooks })
    }

  it(`叉乘 ${cases.length} 种输入:那一行、提示、卡上的标签都和原来一样`, () => {
    expect(cases.length).toBeGreaterThan(100)
    const diff = cases.filter((f) => {
      const n = newRow(f)
      return n.row !== legacyRow(f) || n.notice !== legacyNotice(f) || n.held !== legacyHeldBadge(f)
    })
    expect(diff.map((f) => ({ f, legacy: [legacyRow(f), legacyNotice(f), legacyHeldBadge(f)], now: newRow(f) }))).toEqual([])
  })
})

describe('③ 推出来的事实', () => {
  it('让它成立的那几条、必需 / 可有可无的没对上、各状态的条数', () => {
    const req = hook('mismatch'), opt = hook('mismatch', true), paused = hook('paused'), ns = hook('not-shown')
    const r = deriveAddonState({ ...base(), hooks: [req, opt, paused, ns] })
    expect(r.state).toBe('mismatch')
    expect(r.hooks).toEqual([req])
    expect(r.mismatched.required).toEqual([req])
    expect(r.mismatched.optional).toEqual([opt])
    expect(r.counts).toEqual({ mismatch: 2, paused: 1, 'not-shown': 1 })
    const p = deriveAddonState({ ...base(), hooks: [opt, ns] })
    expect(p.state).toBe('partial')
    expect(p.hooks).toEqual([opt])
    const w = deriveAddonState({ ...base(), hooks: [hook('ok'), hook('waiting'), hook('waiting'), hook('unchecked')] })
    expect(w).toMatchObject({ state: 'waiting', counts: { ok: 1, waiting: 2, unchecked: 1 } })
    expect(w.hooks).toHaveLength(2)
  })

  it('样例(第 2 期第 4 步):前置齐了、宿主为样例扣着 → 样例那两格;前置没在跑 → 照旧「原插件没在跑」;没在跑又说不出原因 → 也是它', () => {
    expect(deriveAddonState({ ...base(), active: false, samples: 'checking' }).state).toBe('sample-checking')
    expect(deriveAddonState({ ...base(), active: false, samples: 'failed' }).state).toBe('sample-failed')
    expect(deriveAddonState({ ...base(), active: false, deps: 'off', samples: 'checking' }).state).toBe('base-off')
    expect(deriveAddonState({ ...base(), active: false, deps: 'missing', samples: 'failed' }).state).toBe('base-missing')
    expect(deriveAddonState({ ...base(), active: false }).state).toBe('base-off')
    // 扣着不算在跑:挂接表里残留的不报没对上;样例不改在跑的拓展(在跑时 samples 不会有值,有也不算)
    expect(deriveAddonState({ ...base(), active: false, samples: 'failed', hooks: [hook('mismatch')] })).toMatchObject({ state: 'sample-failed', mismatched: { required: [], optional: [] } })
    expect(deriveAddonState({ ...base(), samples: 'failed' }).state).toBe('running')
  })

  it('没在跑时不报没对上(挂接表里残留的也不算);停住的原因先于挂接', () => {
    const r = deriveAddonState({ ...base(), active: false, deps: 'off', hooks: [hook('mismatch')] })
    expect(r.state).toBe('base-off')
    expect(r.mismatched).toEqual({ required: [], optional: [] })
    expect(deriveAddonState({ ...base(), faulted: true, hooks: [hook('mismatch')] }).state).toBe('faulted')
  })

  it('单条挂接被硬闸标 faulted:整体照常(同第 1 期,只算进 counts);全是可有可无且都没对上:仍是「少一处」', () => {
    expect(deriveAddonState({ ...base(), hooks: [hook('faulted'), hook('ok')] })).toMatchObject({ state: 'running', counts: { faulted: 1, ok: 1 } })
    expect(deriveAddonState({ ...base(), hooks: [hook('mismatch', true)] }).state).toBe('partial')
  })

  it('数据格式变了只看拓展整体的输入:挂接表里出现 data-changed 也不推出 data-changed', () => {
    expect(deriveAddonState({ ...base(), hooks: [hook('data-changed')] }).state).toBe('running')
  })
})

// ── 第 2 期第 5 步:适配拓展(叠在两个插件上) ─────────────────────────────────────────

describe('④ 适配拓展:等〈另一个〉装上、两边各算各的', () => {
  const side = (status: AddonHookStatus, s: string, optional?: boolean): AddonStateHook => ({ status, side: s, ...(optional ? { optional } : {}) })

  it('少装一个原插件 → 「等它装上」;排在「没装」之后、「没在跑」之前(样例原因也让给它)', () => {
    expect(deriveAddonState({ ...base(), active: false, deps: 'waiting' }).state).toBe('base-waiting')
    expect(deriveAddonState({ ...base(), active: false, deps: 'waiting', samples: 'checking' }).state).toBe('base-waiting')
    // 用户关着、只跑原版照旧先说
    expect(deriveAddonState({ ...base(), enabled: false, active: false, deps: 'waiting' }).state).toBe('off')
    expect(deriveAddonState({ ...base(), originalOnly: true, active: false, deps: 'waiting' }).state).toBe('original-only')
  })

  it('一边必需的没对上、另一边还有在跑的 → 少一处(那几条必需的也挑出来);两边都没剩 → 没对上', () => {
    const r = deriveAddonState({ ...base(), hooks: [side('mismatch', 'cal'), side('paused', 'cal'), side('ok', 'flash')] })
    expect(r.state).toBe('partial')
    expect(r.hooks.map((h) => h.side)).toEqual(['cal'])
    expect(r.mismatched.required).toHaveLength(1)
    // 另一边的挂接也都停了 / 没对上:一条都不剩
    expect(deriveAddonState({ ...base(), hooks: [side('mismatch', 'cal'), side('mismatch', 'flash')] }).state).toBe('mismatch')
    expect(deriveAddonState({ ...base(), hooks: [side('mismatch', 'cal'), side('faulted', 'flash')] }).state).toBe('mismatch')
    // 只有一边有挂接:那一边停了就是整个停
    expect(deriveAddonState({ ...base(), hooks: [side('mismatch', 'cal'), side('paused', 'cal')] }).state).toBe('mismatch')
    // 另一边是「等它登记」/「还没出现」也算还在(不算错的那几种挂接照样挂着)
    expect(deriveAddonState({ ...base(), hooks: [side('mismatch', 'cal'), side('waiting', 'flash')] }).state).toBe('partial')
  })

  it('不带 side 的(单原插件)和以前完全一样:必需的没对上就是没对上', () => {
    expect(deriveAddonState({ ...base(), hooks: [hook('mismatch'), hook('ok')] }).state).toBe('mismatch')
    expect(deriveAddonState({ ...base(), hooks: [hook('mismatch', true), hook('ok')] }).state).toBe('partial')
  })
})
