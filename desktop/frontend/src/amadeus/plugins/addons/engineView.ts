/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 4 步「看得见」):引擎的回报 → 设置页拓展那一行要画的东西。
 * 方案图 docs/ToBeImproved/插件二次拓展方案_2026-11-27/engine-half-ui.html 的 B(名字小标签 + 出问题时右侧标记)与 7a(没在跑什么都不加)。
 *
 *  · 只画引擎这一轮回报里有的:拓展没在跑(关着 / 只跑原版 / 原插件停着 / 出错停住…)、或这一轮没有它的记录 → 什么都不画(7a)。
 *  · 记录是从别的窗口经本地存储转来的,形状不对的字段当没有(不当成装上了)。
 *  · 装上了:工具 → 技能 → MCP 服务各一组,名字原样、按回报的顺序;撞名没装上的排在本组末尾、警告色,下面一句原因,右侧「N 个没装上」。
 *  · 技能装上但带的工具一个都没起来:照样列技能,下面「工具没装上:…」,右侧「工具没装上」(判定口径同第 3 步:记录仍是 installed)。
 *    只起来一部分(一个包带几组工具、有一组没起来):引擎说不出少了哪些名字(没起来的那组从没登记过),如实写「部分工具没装上」,不列名字。
 *  · 整个没装上:第 3 步那句「工具和技能没装上:原因」;右侧标记只给能处理或说明包有毛病的四种(见 MISS_BADGE)。
 *  · 要重启:小字照旧,右侧给「立即重启」(组件按有没有 relaunchApp 决定画不画)。
 *
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
import { translate } from '../../../i18n'
import type { PluginAddonConflict, PluginAddonPackageReport } from '../../../services/backendService'
import { addonConflictOf } from '../../../services/backendService'
import { ADDON_ENGINE_NOMINATE, type AddonEngineMiss, type AddonEngineRecord } from './engineHalf'
import type { AddonState } from './types'
import './messages'

const K = 'settings.amadeusPlugins.addons.engine'

export type AddonEngineGroupKind = 'tools' | 'skills' | 'mcp'
export interface AddonEngineGroup {
  kind: AddonEngineGroupKind
  label: string
  /** 装上了的名字(原样、回报的顺序)。 */
  names: string[]
  /** 撞名没装上的名字(排在本组末尾、警告色)。 */
  skipped: string[]
}
/** 一句小字。name 有值时 text 里的 `\u0000` 是名字的位置(组件把名字画成等宽字)。 */
export interface AddonEngineNoteLine { key: string; text: string; warn?: boolean; title?: string; name?: string }
export interface AddonEngineRowView {
  groups: AddonEngineGroup[]
  notes: AddonEngineNoteLine[]
  /** 右侧警告标记的字。 */
  badges: string[]
  restart: boolean
}

/** 撞名时对方的显示名:插件按 id、拓展按目录名去插件表里找;找不到 = undefined(文案换成不点名的那句)。 */
export interface AddonEngineNames {
  plugin(id: string): string | undefined
  addon(folder: string): string | undefined
}

/** 整个没装上时哪几种原因在右侧挂标记(方案图 5 节的表):其余(会自己重试的、这种运行方式不装、不在这台电脑上、开发副本、读不出来)只留小字。 */
const MISS_BADGE: Partial<Record<AddonEngineMiss, 'tools' | 'oldEngine'>> = {
  'old-engine': 'oldEngine', 'not-recognized': 'tools', 'engine-failed': 'tools', 'not-found': 'tools',
}
const MORE_THAN = 8
export const ADDON_ENGINE_SHOWN = 6

/** 一组显示哪几个:多于 8 个时前 6 个 + 「还有 N 个」;展开了就全给。 */
export function addonEngineShown(names: readonly string[], open: boolean): { shown: string[]; rest: number } {
  if (open || names.length <= MORE_THAN) return { shown: [...names], rest: 0 }
  return { shown: names.slice(0, ADDON_ENGINE_SHOWN), rest: names.length - ADDON_ENGINE_SHOWN }
}

/** 上屏的显示名(插件清单里的名字同样不可信):去掉控制 / 隐形 / 改方向字符、截长。 */
export const cleanDisplayName = (v: string): string =>
  v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, 120)
/** 技能 id 在引擎里带 `local:` 前缀(内部的,和云端 id 分开);界面写技能自己的名字。 */
const skillName = (id: string): string => (id.startsWith('local:') ? id.slice('local:'.length) : id)
const strs = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
const RUNNING = new Set(['active', 'pending'])
const DOWN = new Set(['failed', 'inactive', 'conflict'])

/** 记录里的回报:形状不对的字段丢掉(浮窗读的是另一个窗口写进本地存储的那份)。 */
function reportOf(raw: unknown): PluginAddonPackageReport | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, any>
  const engines = Array.isArray(r.enginePlugins)
    ? r.enginePlugins.filter((e: any) => e && typeof e.id === 'string' && typeof e.state === 'string')
      .map((e: any) => ({ id: e.id as string, state: e.state as string, ...(e.needsRestart === true ? { needsRestart: true } : {}) }))
    : []
  const skipped = Array.isArray(r.skipped)
    ? r.skipped.filter((x: any) => x && typeof x.kind === 'string' && typeof x.name === 'string' && x.name)
      .map((x: any) => {
        const c = addonConflictOf(x.conflictsWith)
        return { kind: x.kind as string, name: x.name as string, ...(c ? { conflictsWith: c } : {}) }
      })
    : []
  return {
    folder: typeof r.folder === 'string' ? r.folder : '',
    nominated: r.nominated === true,
    has: { tanguPlugins: r.has?.tanguPlugins === true, skills: r.has?.skills === true, agents: false },
    enginePlugins: engines,
    tools: strs(r.tools), skills: strs(r.skills), mcpServers: strs(r.mcpServers),
    skipped,
    needsRestart: r.needsRestart === true,
  }
}

/** 撞名那一句。 */
function skipNote(kind: 'tool' | 'skill' | 'mcp', name: string, c: PluginAddonConflict | undefined, names: AddonEngineNames): string {
  const t = (k: string, owner?: string): string => translate(`${K}.skip.${kind}.${k}`, { name: '\u0000', ...(owner !== undefined ? { owner } : {}) })
  if (!c) return t('other')
  if (c.kind === 'plugin' || c.kind === 'addon') {
    const owner = c.kind === 'plugin' ? (c.plugin ? names.plugin(c.plugin) ?? c.plugin : undefined) : names.addon(c.package) ?? c.package
    return owner ? t('owner', owner) : t('other')
  }
  if (kind === 'tool') return c.kind === 'core' ? t('core') : c.kind === 'reserved' ? t('reserved') : t('other')
  if (kind === 'skill') {
    if (c.kind === 'disabled' || c.kind === 'unknown') return t(c.kind)
    if (c.kind === 'skill') return c.source === 'builtin' ? t('builtin') : c.source === 'bundle' ? t('bundle') : c.source === 'user' ? t('user') : t('other')
    return t('other')
  }
  return c.kind === 'user' ? t('user') : c.kind === 'unknown' ? t('unknown') : t('other')
}

/**
 * 那一行要画的(没有要画的 = undefined,那一行和今天一样)。
 * state = 这个拓展此刻的整体状态;不是「在跑」(点名的那几种)就什么都不画,哪怕手上还有上一轮的记录。
 */
export function addonEngineRowView(record: AddonEngineRecord | undefined, state: AddonState | null | undefined, names: AddonEngineNames): AddonEngineRowView | undefined {
  if (!record || typeof record !== 'object') return undefined
  // 状态算不出来(state = null)时只说「没装上」(记录是 missing:unknown);名字只在点名的状态下列
  const running = !!state && Object.hasOwn(ADDON_ENGINE_NOMINATE, state) && ADDON_ENGINE_NOMINATE[state]
  if (!running && !(state === null && record.outcome === 'missing')) return undefined
  const raw = reportOf(record.report)
  // 回报得是这个拓展自己的、引擎点上了的那一份(浮窗读的是别的窗口写的,对不上就当没有)
  const report = raw && raw.nominated && (!record.folder || raw.folder === record.folder) ? raw : undefined
  const notes: AddonEngineNoteLine[] = []
  const badges: string[] = []
  const skippedOf = (kind: 'tool' | 'skill' | 'mcp') => (report?.skipped ?? []).filter((x) => x.kind === kind)
    .map((x) => (kind === 'skill' ? { ...x, name: skillName(x.name) } : x))
  const skipNotes = (): void => {
    for (const kind of ['tool', 'skill', 'mcp'] as const) {
      for (const x of skippedOf(kind)) notes.push({ key: `skip:${kind}:${x.name}`, text: skipNote(kind, x.name, x.conflictsWith, names), warn: true, name: x.name })
    }
  }
  if (record.outcome === 'missing') {
    const named = typeof record.miss === 'string' && /^[a-z][a-z-]{0,40}$/.test(record.miss) ? record.miss : 'unknown'
    const known = translate(`${K}.why.${named}`) !== `${K}.why.${named}`
    const miss = (known ? named : 'unknown') as AddonEngineMiss
    notes.push({
      key: 'missing', text: translate(`${K}.missing`, { reason: translate(`${K}.why.${miss}`) }),
      ...(typeof record.detail === 'string' && record.detail ? { title: record.detail } : {}),
    })
    skipNotes()
    const b = MISS_BADGE[miss]
    if (b) badges.push(translate(`${K}.badge.${b}`))
    // 升级后热换不了、要重启才装得上的(引擎插件 failed + needsRestart):照样给「立即重启」
    const restart = report?.needsRestart === true || !!report?.enginePlugins?.some((e) => (e as { needsRestart?: boolean }).needsRestart === true)
    if (restart) notes.push({ key: 'restart', text: translate(`${K}.restart`) })
    return { groups: [], notes, badges, restart }
  }
  if (record.outcome !== 'installed' || !report) return undefined

  const groups: AddonEngineGroup[] = []
  const group = (kind: AddonEngineGroupKind, list: string[], skip: string[]): void => {
    if (list.length || skip.length) groups.push({ kind, label: translate(`${K}.${kind}`), names: list, skipped: skip })
  }
  const skipped = { tool: skippedOf('tool'), skill: skippedOf('skill'), mcp: skippedOf('mcp') }
  group('tools', report.tools ?? [], skipped.tool.map((x) => x.name))
  group('skills', (report.skills ?? []).map(skillName), skipped.skill.map((x) => x.name))
  group('mcp', report.mcpServers ?? [], skipped.mcp.map((x) => x.name))
  skipNotes()
  const nSkipped = skipped.tool.length + skipped.skill.length + skipped.mcp.length
  if (nSkipped) badges.push(translate(`${K}.badge.skipped`, { n: nSkipped }))

  // 带的工具:一个都没起来 / 只起来一部分。引擎插件的 id 只进悬停提示(内部词,不上正文)。
  const engines = report.enginePlugins ?? []
  const up = engines.filter((e) => RUNNING.has(e.state))
  const down = engines.filter((e) => DOWN.has(e.state))
  // 被占着没登记上的引擎插件 / 工具 provider / 元信息(元信息撞了,挂在它上面的工具一起没登记)
  const blocked = (report.skipped ?? []).filter((x) => x.kind === 'plugin' || x.kind === 'provider' || x.kind === 'meta')
  const detail = [...down.map((e) => `${e.id}: ${e.state}`), ...blocked.map((x) => `${x.kind} ${x.name}: skipped`)].join(', ')
  if (report.has?.tanguPlugins && (!up.length || (blocked.length && !(report.tools ?? []).length))) {
    notes.push({ key: 'tools-missing', text: translate(`${K}.toolsMissing`, { reason: translate(`${K}.why.${engines.length ? 'engine-failed' : 'not-recognized'}`) }), warn: true, ...(detail ? { title: detail } : {}) })
    badges.push(translate(`${K}.badge.tools`))
  } else if (up.length && (down.length || blocked.length)) {
    notes.push({ key: 'tools-partial', text: translate(`${K}.toolsPartial`), warn: true, ...(detail ? { title: detail } : {}) })
    badges.push(translate(`${K}.badge.toolsPartial`))
  }
  const restart = report.needsRestart === true
  if (restart) notes.push({ key: 'restart', text: translate(`${K}.restart`) })
  if (!groups.length && !notes.length && !badges.length) return undefined
  return { groups, notes, badges, restart }
}
