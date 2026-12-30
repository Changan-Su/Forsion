/**
 * 插件拓展(manifest `extends`,2026-12-05+)的门禁,三端共用的那一份(检查第 9 条的桌面 / 手机两半;引擎那半在
 * tangu-agent bundles.test.ts)。钉:
 *  ① 不传 opts 的调用方(手机、设备页、商店更新、内置播种、旧调用方)一律 'api' —— 默认拒,只有桌面装载器显式放行;
 *  ② apiVersion 不是 2 的 extends 在任何宿主上都拒(旧宿主会把它当普通插件跑,新宿主不给这个写法第二种意思);
 *  ③ 开关开着也只收「一个原插件、不带引擎那一半、extends 写得对」的;被拒的都带一句原因;
 *  ④ 不带 extends 的插件不论开关开不开,结论逐字不变。
 * 负对照(实跑过):gatePluginManifest 里去掉 `opts?.addons !== true` → ① 红;去掉 api !== 2 那半 → ② 红。
 */
import { describe, expect, it } from 'vitest'
import { ADDON_ACCEPTED_BASES, ADDON_ADAPTER_OVERLAY_REASON, ADDON_AGENTS_REASON, ADDON_ENGINE_HALF_REASON, ADDON_ENGINE_MIN_APP_REASON, ADDON_ENGINE_MIN_APP_VERSION, ADDON_MAX_BASES, addonEngineHalfProblem, engineHalfDirs, gateDesktopPlugin, gatePluginManifest, hasEngineHalf, sanitizeExtends } from './ipc'
import { installedPluginFields } from './pluginSource'

const ADDON = { id: 'flashcards-anki', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards', minVersion: '1.3.0' } }

describe('gatePluginManifest:拓展包', () => {
  it('① 默认拒:不传 opts / addons 关 → api;只有 addons: true 才放行', () => {
    expect(gatePluginManifest(ADDON, '2.15.0')).toBe('api')
    expect(gatePluginManifest(ADDON, '2.15.0', {})).toBe('api')
    expect(gatePluginManifest(ADDON, '2.15.0', { addons: false })).toBe('api')
    expect(gatePluginManifest(ADDON, '2.15.0', { addons: true })).toBeNull()
    expect(gatePluginManifest({ ...ADDON, minAppVersion: '99.0.0' }, '2.15.0', { addons: true })).toBe('minApp')
  })
  it('② extends 配 apiVersion 1(或缺省)→ 任何宿主都 api', () => {
    expect(gatePluginManifest({ ...ADDON, apiVersion: 1 }, '2.15.0', { addons: true })).toBe('api')
    expect(gatePluginManifest({ extends: { id: 'flashcards' } }, '2.15.0', { addons: true })).toBe('api')
  })
  it('④ 不带 extends:开关开不开结论一样;apiVersion 2 没有 extends 照旧 api;extends: null 当没写', () => {
    for (const opts of [undefined, { addons: false }, { addons: true }]) {
      expect(gatePluginManifest({}, '2.15.0', opts)).toBeNull()
      expect(gatePluginManifest({ apiVersion: 1 }, '2.15.0', opts)).toBeNull()
      expect(gatePluginManifest({ apiVersion: 2 }, '2.15.0', opts)).toBe('api')
      expect(gatePluginManifest({ apiVersion: 1, extends: null }, '2.15.0', opts)).toBeNull()
    }
  })
})

describe('sanitizeExtends', () => {
  it('一个对象 → 一个原插件;market / minVersion 按规矩收,坏的丢', () => {
    expect(sanitizeExtends({ id: 'flashcards', market: 'market-7c1e', minVersion: '1.4.0' })).toEqual({ bases: [{ id: 'flashcards', market: 'market-7c1e', minVersion: '1.4.0' }] })
    expect(sanitizeExtends({ id: 'flashcards', market: 'Bad Slug', minVersion: '1.x' })).toEqual({ bases: [{ id: 'flashcards' }] })
  })
  it('两项的数组(适配拓展,12-09 起收)能解析、不报问题;第三项照旧拒', () => {
    const r = sanitizeExtends([{ id: 'flashcards' }, { id: 'calendar', minVersion: '0.2.0' }])
    expect(r).toEqual({ bases: [{ id: 'flashcards' }, { id: 'calendar', minVersion: '0.2.0' }] })
    expect(ADDON_ACCEPTED_BASES).toBe(ADDON_MAX_BASES)
    expect(sanitizeExtends([{ id: 'a' }, { id: 'b' }, { id: 'c' }]).problem).toMatch(/more than 2/)
  })
  it('写坏的一律有原因:不是对象、空、超过两个、id 非法、叠在自己上、重复', () => {
    expect(sanitizeExtends('flashcards').problem).toMatch(/must be/)
    expect(sanitizeExtends([]).problem).toMatch(/no plugin/)
    expect(sanitizeExtends([{ id: 'a' }, { id: 'b' }, { id: 'c' }]).problem).toMatch(/more than 2/)
    expect(sanitizeExtends({ id: 'Bad_Id' }).problem).toMatch(/plugin id/)
    expect(sanitizeExtends({ id: 'me' }, 'me').problem).toMatch(/itself/)
    expect(sanitizeExtends([{ id: 'a' }, { id: 'a' }]).problem).toMatch(/twice/)
  })
})

describe('gateDesktopPlugin(桌面装载器的结论)', () => {
  const on = { addons: true, selfId: 'flashcards-anki' }
  it('开关关 → api,并说是开关关着;apiVersion 不对 → api,并说要写 2', () => {
    expect(gateDesktopPlugin(ADDON, '2.15.0', { ...on, addons: false })).toEqual({ blocked: 'api', reason: 'plugin add-ons are turned off on this computer' })
    expect(gateDesktopPlugin({ ...ADDON, apiVersion: 1 }, '2.15.0', on)).toEqual({ blocked: 'api', reason: 'add-ons must declare "apiVersion": 2' })
  })
  it('③ 开着:合规 → 放行(两个原插件也放行);三个原插件 / 带引擎那一半 / extends 写坏 / 适配拓展写 manifest overlay → invalid + 原因', () => {
    expect(gateDesktopPlugin(ADDON, '2.15.0', on)).toEqual({ blocked: null })
    expect(gateDesktopPlugin({ ...ADDON, extends: [{ id: 'flashcards' }, { id: 'calendar' }] }, '2.15.0', on)).toEqual({ blocked: null })
    expect(gateDesktopPlugin({ ...ADDON, extends: [{ id: 'flashcards' }, { id: 'calendar' }, { id: 'notes' }] }, '2.15.0', on).blocked).toBe('invalid')
    // 适配拓展的不写代码那扇门:命令 id 不带原插件,两边都可能有,拒收并指到 ctx.bases;单原插件照旧收
    const overlay = { commands: { export: { title: 'Export' } } }
    expect(gateDesktopPlugin({ ...ADDON, extends: [{ id: 'flashcards' }, { id: 'calendar' }], overlay }, '2.15.0', on)).toEqual({ blocked: 'invalid', reason: ADDON_ADAPTER_OVERLAY_REASON })
    expect(gateDesktopPlugin({ ...ADDON, overlay }, '2.15.0', on)).toEqual({ blocked: null })
    expect(gateDesktopPlugin({ ...ADDON, extends: [{ id: 'flashcards' }, { id: 'calendar' }], overlay: { commands: {} } }, '2.15.0', on)).toEqual({ blocked: null })
    expect(gateDesktopPlugin(ADDON, '2.15.0', { ...on, engineHalf: true })).toEqual({ blocked: 'invalid', reason: ADDON_ENGINE_HALF_REASON })
    expect(gateDesktopPlugin({ ...ADDON, extends: { id: 'flashcards-anki' } }, '2.15.0', on).reason).toMatch(/itself/)
  })
  it('④ 普通插件:和 gatePluginManifest 同一个结论,没有原因', () => {
    expect(gateDesktopPlugin({ apiVersion: 1 }, '2.15.0', on)).toEqual({ blocked: null })
    expect(gateDesktopPlugin({ apiVersion: 3 }, '2.15.0', on)).toEqual({ blocked: 'api' })
    expect(gateDesktopPlugin({ minAppVersion: '99.0.0' }, '2.15.0', on)).toEqual({ blocked: 'minApp' })
  })
})

describe('拓展带自己的工具和技能(第 5 期第 3 步):宿主开关开着时的门禁', () => {
  const on = { addons: true, selfId: 'flashcards-anki' }
  const MIN = { ...ADDON, minAppVersion: ADDON_ENGINE_MIN_APP_VERSION }
  it('不变量·开关关着 = 和以前逐字相同:不传 engine 时带引擎那一半照旧拒,原因一字不差', () => {
    expect(gateDesktopPlugin(MIN, '2.15.3', { ...on, engineHalf: true })).toEqual({ blocked: 'invalid', reason: ADDON_ENGINE_HALF_REASON })
    expect(ADDON_ENGINE_HALF_REASON).toBe('add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet')
    expect(addonEngineHalfProblem(MIN, ['skills'], false)).toBe(ADDON_ENGINE_HALF_REASON)
  })
  it('开着:tangu-plugins/、skills/ 放行;agents/ 任何时候都拒(原因只说 agents/);读不出目录 = 不知道 → 照旧拒', () => {
    expect(gateDesktopPlugin(MIN, '2.15.3', { ...on, engine: { dirs: ['tangu-plugins', 'skills'] } })).toEqual({ blocked: null })
    expect(gateDesktopPlugin(MIN, '2.15.3', { ...on, engine: { dirs: ['skills'] } })).toEqual({ blocked: null })
    expect(gateDesktopPlugin(MIN, '2.15.3', { ...on, engine: { dirs: ['skills', 'agents'] } })).toEqual({ blocked: 'invalid', reason: ADDON_AGENTS_REASON })
    expect(ADDON_AGENTS_REASON).not.toMatch(/tangu-plugins|skills/)
    expect(gateDesktopPlugin(MIN, '2.15.3', { ...on, engine: { dirs: null } })).toEqual({ blocked: 'invalid', reason: ADDON_ENGINE_HALF_REASON })
    // 不带引擎那一半的拓展不受影响(不要求 minAppVersion)
    expect(gateDesktopPlugin(ADDON, '2.15.3', { ...on, engine: { dirs: [] } })).toEqual({ blocked: null })
  })
  it('最低版本门槛:带引擎那一半必须写 minAppVersion 且不低于门槛;没写 / 写低了 / 写坏了 → invalid + 英文原因', () => {
    expect(ADDON_ENGINE_MIN_APP_VERSION).toBe('2.15.3')
    for (const minAppVersion of [undefined, '', '2.15.2', '2.14.9', '2.15.3-beta.1', 'latest', '  ', '2.15.3junk', '2.15.3.1', '9.0.0 or later']) {
      expect(gateDesktopPlugin({ ...ADDON, minAppVersion }, '2.15.3', { ...on, engine: { dirs: ['skills'] } })).toEqual({ blocked: 'invalid', reason: ADDON_ENGINE_MIN_APP_REASON })
    }
    expect(addonEngineHalfProblem({ minAppVersion: '2.16.0' }, ['tangu-plugins'], true)).toBeNull()
    expect(ADDON_ENGINE_MIN_APP_REASON).toContain('2.15.3')
    // 写得够高,但这台桌面更旧 → 照旧按应用版本挡('minApp')
    expect(gateDesktopPlugin({ ...ADDON, minAppVersion: '2.16.0' }, '2.15.3', { ...on, engine: { dirs: ['skills'] } })).toEqual({ blocked: 'minApp' })
  })
  it('engineHalfDirs:顶层引擎目录(小写、去重),口径同 hasEngineHalf', () => {
    expect(engineHalfDirs(['manifest.json', 'Skills/s/SKILL.md', 'skills/t/SKILL.md', 'tangu-plugins/x/tangu-plugin.json', 'spaces/s/space.json']).sort()).toEqual(['skills', 'tangu-plugins'])
    expect(engineHalfDirs(['agents\\a\\config.toml'])).toEqual(['agents'])
    expect(engineHalfDirs(['skills', 'assets/skills/s/SKILL.md'])).toEqual([])
  })
})

describe('hasEngineHalf / installedPluginFields', () => {
  it('引擎那一半 = 顶层 tangu-plugins/、skills/、agents/ 下的任何文件(不分大小写);spaces 不算', () => {
    expect(hasEngineHalf(['manifest.json', 'main.js', 'spaces/s/space.json'])).toBe(false)
    expect(hasEngineHalf(['manifest.json', 'tangu-plugins/x/tangu-plugin.json'])).toBe(true)
    expect(hasEngineHalf(['skills/s/SKILL.md'])).toBe(true)
    expect(hasEngineHalf(['agents\\a\\config.toml'])).toBe(true)
    // 从严:顶层这三个文件夹下有任何文件都算,不分大小写,不看摆法(点开头的技能目录、深一层的也算)
    expect(hasEngineHalf(['skills/SKILL.md', 'skills/s/x/SKILL.md'])).toBe(true)
    expect(hasEngineHalf(['Skills/s/skill.md'])).toBe(true)
    expect(hasEngineHalf(['TANGU-PLUGINS/x/index.mjs'])).toBe(true)
    expect(hasEngineHalf(['skills/.hidden/SKILL.md'])).toBe(true)
    // 顶层同名文件(不是文件夹)、更深处同名文件夹不算
    expect(hasEngineHalf(['skills', 'assets/skills/s/SKILL.md', 'notes/agents/a/config.toml'])).toBe(false)
  })
  it('extends 只在 apiVersion 2 时带出来(被拒的也带,设置页归组用);普通插件没有这个字段', () => {
    expect(installedPluginFields(ADDON, 'flashcards-anki', 'flashcards-anki').extends).toEqual([{ id: 'flashcards', minVersion: '1.3.0' }])
    expect(installedPluginFields({ ...ADDON, extends: [{ id: 'a' }, { id: 'b' }] }, 'x', 'x').extends).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(installedPluginFields({ ...ADDON, apiVersion: 1 }, 'x', 'x').extends).toBeUndefined()
    expect('extends' in installedPluginFields({ id: 'plain', apiVersion: 1 }, 'plain', 'plain') && installedPluginFields({ id: 'plain', apiVersion: 1 }, 'plain', 'plain').extends).toBeFalsy()
  })
})

describe('base manifest declarations', () => {
  it('keeps all four kinds and defaults the data version only', () => {
    const fields = installedPluginFields({
      extensionPoints: [
        { name: 'card.menu', kind: 'menu', version: 99 }, { name: 'toolbar', kind: 'mount' },
        { name: 'export_formats', kind: 'collection' }, { name: 'cards', kind: 'data' },
        { name: 'a'.repeat(64), kind: 'data', version: 2 },
      ], extensible: { data: false, deep: false },
    }, 'sample-base')
    expect(fields.extensionPoints).toEqual([
      { name: 'card.menu', kind: 'menu' }, { name: 'toolbar', kind: 'mount' },
      { name: 'export_formats', kind: 'collection' }, { name: 'cards', kind: 'data', version: 1 },
      { name: 'a'.repeat(64), kind: 'data', version: 2 },
    ])
    expect(fields.extensible).toEqual({ data: false, deep: false })
    expect(fields.extensionPointProblems).toBeUndefined()
    const old = installedPluginFields({}, 'sample-base')
    for (const key of ['extensible', 'extensionPoints', 'extensionPointProblems']) expect(old).not.toHaveProperty(key)
  })

  it('reports malformed declarations without losing the valid entries', () => {
    const fields = installedPluginFields({ extensionPoints: [
      { name: 'one', kind: 'menu' }, { name: 'one', kind: 'data' }, null, { name: 'two', kind: 'other' },
      ...['', 'Upper', '.abc', '0'.repeat(65)].map((name) => ({ name, kind: 'data' })),
      ...[0, -1, 1.5, '2', null].map((version) => ({ name: 'data', kind: 'data', version })),
      { name: 'two', kind: 'mount' },
    ] }, 'sample-base')
    expect(fields.extensionPoints).toEqual([{ name: 'one', kind: 'menu' }, { name: 'two', kind: 'mount' }])
    const errors = fields.extensionPointProblems
    expect(errors).toHaveLength(12)
    expect(errors?.[0]).toContain('extensionPoints[1].name duplicates "one"')
    expect(errors?.[1]).toContain('object')
    expect(errors?.[2]).toContain('kind')
    for (const problem of errors!.slice(3, 7)) expect(problem).toContain('.name')
    for (const problem of errors!.slice(7)) expect(problem).toContain('.version')
  })

  it('distinguishes a malformed list from an empty or omitted declaration', () => {
    for (const extensionPoints of [{}, null, 'cards']) {
      expect(installedPluginFields({ extensionPoints }, 'sample-base')).toMatchObject({
        extensionPoints: [], extensionPointProblems: ['extensionPoints must be an array'],
      })
    }
    expect(installedPluginFields({ extensionPoints: [] }, 'sample-base').extensionPointProblems).toBeUndefined()
  })
})

describe('add-on dependency declarations', () => {
  it('deduplicates and caps each list separately without inserting tools', () => {
    const names = Array.from({ length: 40 }, (_, i) => `key-${i}`)
    const list = ['bad name', null, names[0], ...names]
    const { bases } = sanitizeExtends([
      { id: 'sample-base', uses: { tools: list, points: list, replace: list } },
      { id: 'another', uses: { points: ['card.menu', 'Upper'], replace: ['Export:csv', 'Export:csv'] } },
    ])
    const first = names.slice(0, 32)
    expect(bases[0].uses).toEqual({ tools: first, points: first, replace: first })
    expect(bases[1].uses).toEqual({ points: ['card.menu'], replace: ['Export:csv'] })
  })

  it.each(['points', 'replace'])('requires minAppVersion on either base for uses.%s', (key) => {
    const m = { apiVersion: 2, extends: [{ id: 'sample-base' }, { id: 'other', uses: { [key]: ['export'] } }] }
    const gate = (minAppVersion?: unknown) => gateDesktopPlugin({ ...m, minAppVersion }, '2.15.3', { addons: true })
    for (const v of [undefined, '', 'broken', 3]) expect(gate(v)).toMatchObject({ blocked: 'invalid', reason: expect.stringContaining('minAppVersion') })
    expect(gate('2.15.3')).toEqual({ blocked: null })
    expect(gate('9.0.0')).toEqual({ blocked: 'minApp' })
    expect(gateDesktopPlugin(m, '2.15.3', { addons: false }).blocked).toBe('api')
    expect(gateDesktopPlugin({ apiVersion: 2, extends: { id: 'sample-base', uses: { tools: ['find'], points: [], replace: [] } } }, '2.15.3', { addons: true })).toEqual({ blocked: null })
  })
})

describe('Forsion UI add-on compatibility', () => {
  const addon = { id: 'notes-badge', apiVersion: 2, minAppVersion: '2.15.19', extends: { id: 'forsion' } }
  const local = { addons: true, local: true }

  it('rechecks both version limits after an upgrade or rollback without changing the manifest', () => {
    const m = { ...addon, maxAppVersion: '2.16.0' }
    const check = (app: string | null) => gateDesktopPlugin(m, app, local).blocked
    expect([null, 'unknown', '2.15.18', '2.15.19', '2.16.0-beta.1', '2.16.0', '2.16.1', '2.15.19'].map(check))
      .toEqual(['invalid', 'invalid', 'minApp', null, null, 'invalid', 'invalid', null])
    for (const minAppVersion of [undefined, '2.15', '2.15.19-beta.1', '2.15.18']) {
      expect(gateDesktopPlugin({ ...m, minAppVersion }, '2.15.19', local).blocked).toBe('invalid')
    }
    for (const maxAppVersion of ['broken', '2.15.19', '2.15.18']) {
      expect(gateDesktopPlugin({ ...m, maxAppVersion }, '2.15.19', local).blocked).toBe('invalid')
    }
  })

  it('orders build revisions at both ends of a same-release support window', () => {
    const range = { ...addon, minAppVersion: '2.15.21+build.2', maxAppVersion: '2.15.21+build.4' }
    expect([1, 2, 3, 4].map(n => gateDesktopPlugin(range, '2.15.21+build.' + n, local).blocked))
      .toEqual(['minApp', null, null, 'invalid'])
  })

  it('requires a local loader, a single app base and no extra add-on features', () => {
    const base = addon.extends
    expect(gatePluginManifest(addon, '2.15.19')).toBe('api')
    expect(gateDesktopPlugin(addon, '2.15.19', { addons: true }).blocked).toBe('invalid')
    expect(gateDesktopPlugin(addon, '2.15.19', { addons: false, local: true }).blocked).toBe('api')
    expect(gateDesktopPlugin({ ...addon, extends: [base] }, '2.15.19', local)).toEqual({ blocked: null })
    for (const fields of [
      { extends: [base, { id: 'notes' }] }, { extends: [{ id: 'notes' }, { id: ' forsion ' }] },
      { extends: { ...base, market: 'store' } }, { extends: { ...base, minVersion: 'bad' } }, { extends: { ...base, minVersion: 'V9.0.0' } },
      { extends: { ...base, uses: { tools: ['read'] } } }, { deep: {} }, { overlay: {} }, { samples: 'samples.json' },
    ]) expect(gateDesktopPlugin({ ...addon, ...fields }, '2.15.19', local).blocked).toBe('invalid')
    expect(gateDesktopPlugin(addon, '2.15.19', { ...local, engine: { dirs: null } }).blocked).toBe('invalid')
    expect(gateDesktopPlugin({ id: 'forsion' }, '2.15.19', local).blocked).toBe('invalid')
    expect(gateDesktopPlugin({ packageId: 'forsion' }, '2.15.19', local).blocked).toBe('invalid')
  })
})
