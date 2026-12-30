/**
 * 设置 › 插件 › 详情页「拓展」一节(插件拓展第 1 期第 5 步,2026-12-05;界面方案图
 * docs/ToBeImproved/插件二次拓展方案_2026-11-27/ui.html 的「建议的做法 B」)。只在「插件拓展」开着时出现。
 *
 *  · 第一行总览「原版 x · N 个拓展」+「只跑原版」开关;下面每个拓展一行:名字 + 来源标签、它碰了什么(直接读挂接表)、
 *    状态小标签(只在不正常时出)、开关;拖动排序(或 Alt + ↑ / ↓);没有拓展时一行空状态。
 *    标签、提示、卡上的「已暂停」都读拓展的整体状态(control.ts `addonStatus`,第 2 期第 1 步;以前这里自己从挂接表拼)。
 *  · 详情页顶部的提示(`PluginAddonsNotice`):熔断停住的拓展(看报错 / 重新启用)、体检没对上的拓展。
 *  · 拓展自己的详情页只说一句「这是谁的拓展」;原插件卡上一行「N 个拓展」(`PluginAddonsCount`)。
 *
 * 停住(熔断 / 只跑原版)不拨开关:开关表示用户想不想开,停住写在标签里。停住的拓展没在跑,挂接表里没有它的条目,
 * 所以那一行写停住的原因,不另记一份「它碰了什么」。没做的(留给后面的步):⋯ 菜单、「让 Tangu 加一个拓展」、
 * 「看看别人做的」「这个插件能拓展什么」、「让 Tangu 修 / 适配」「退回旧版」(第 6 步与工坊)。
 * 第 2 期第 2 步:「数据格式变了 · 等你确认」一枚警示色标签 + 「仍然启用」(只停读原插件 JSON 的那几条,那行写哪几处变了);
 * 「少一处」而它只挂了这一处时那行说明「眼下等于停着」;「读不到」(原插件的清单解析不了)沿用第 1 步那一格。
 * 第 2 期第 3 步(换版前先查,addons/preswap.ts):商店暂存了原插件的新版、换上后会有拓展停 → 这一节顶上一行提示(同详情页顶部
 * 那种提示条);被「有拓展对不上时先别更新」挡着时写「先没换上」并给「仍然更新」。这个开关(按插件,缺省关)是这一节最后一行,
 * 只给商店装的、自动更新管得到的原插件。
 * 第 2 期第 4 步(拓展自带的样例,addons/samples.ts):「正在核对样例」一枚中性标签(那行说原插件换到哪一版、跑完就启用);
 * 「已暂停 · 样例没过」一枚警示色标签 + 「仍然启用」(那行写哪条用例、期望什么、得到什么);跑不起来时整体状态不变,
 * 那一行在「它碰了什么」下面另起一行小字「样例没法自动检查:原因」(详细原因在悬停提示和开发日志里)。
 * 第 2 期第 5 步(适配拓展,叠在两个插件上):两个插件的详情页都列出它,名字下面小字「和〈另一个〉一起用」;开关是同一颗(插件自己的开关,
 * 一边关了两边都关);「它碰了什么」只写挂在这一边的;少装一个原插件 → 一枚中性标签「等〈它〉装上」;另一边开着「只跑原版」→ 那行说是哪一边;
 * 没对上 / 少一处的那几处前面标上是哪一边。拓展自己的详情页说它叠在哪两个上面。
 */
import React, { useEffect, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { AlertCircle, GripVertical, Layers } from 'lucide-react'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '@amadeus/plugins/types'
import { AddonPointSuggestionNotice } from './AddonPointSuggestionNotice'
import { pluginText } from '@amadeus/plugins/pluginText'
import { actualAddonHits } from '../amadeus/plugins/addons/points'
import { commandStopped, clearCommandOwner, getCommandOwner, listCommandOwners, ownerRevision, selectCommandOwner, subscribeOwners } from '../amadeus/plugins/addons/commandOwners'
import { DeepControls, DeepDialog, DeepOriginalSwitch, deepPaused } from './PluginAddonDeep'
import { addonDeepEnabled, addonPointSuggestionsEnabled, addonsEnabled } from '../amadeus/plugins/addons/flag'
import { FORSION_ADDON_PROBLEMS, FORSION_BASE_ID, isForsionAddon } from '../../../shared/builtinAddon'
import { builtinUiAttached, builtinUiIssues } from '../amadeus/plugins/addons/builtinUiStatus'
import { ADDON_RUNNING_STATES } from '../amadeus/plugins/addons/state'
import { addonHooks } from '../amadeus/plugins/addons/hookTable'
import {
  ADDON_FAULT_LIMIT, addonControlRevision, addonStatus, addonsOf, baseOfAddon, confirmAddonDataChange, editAddonRecords, originalOnly,
  reenableAddon, sampleBaseOf, setAddonOrder, subscribeAddonControl, waiveAddonMerged, waiveAddonSampleFailure, type AddonStatus,
} from '../amadeus/plugins/addons/control'
import { useAddonEngine } from '../amadeus/plugins/addons/engineHalf'
import { addonEngineRowView, addonEngineShown, cleanDisplayName, type AddonEngineGroup, type AddonEngineNames, type AddonEngineRowView } from '../amadeus/plugins/addons/engineView'
import { useApp } from '../stores/appStore'
import { isAdapterAddon, resolveAddonBases } from '../amadeus/plugins/addons/adapter'
import type { AddonDataChange } from '../amadeus/plugins/addons/dataCheck'
import type { AddonHookRecord } from '../amadeus/plugins/addons/types'
import '../amadeus/plugins/addons/messages'
import { addonRebaseActive, addonRebaseJob, addonRebaseReason, addonRebaseSwapped, requestAddonRebase, startAddonRebaseSync, useAddonRebase, type RebaseJobView } from '../amadeus/plugins/addons/rebaseState'
import { setActiveSpace, ViewModeSwitch } from '@lcl/engine'
import { floatingId, windowKind } from '../windowKind'
import { useInbox } from '../stores/inboxStore'
import '../amadeus/plugins/addons/rebaseMessages'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { registerMessages, useI18n } from '../i18n'
import { useAddonDataChoices } from '../amadeus/plugins/addons/dataAccess'
import { addonExtendsEntryFor } from '../amadeus/plugins/addons/adapter'
import { SEALED_BASES, UNBOUND_LEGACY_REFUSAL, grantGeneration } from '../../../shared/addonDataAccess'
import { MARKET_ITEM_ID } from '../../../shared/products'
import { getMarketDetail } from '../services/marketService'
import { marketAddonsSupported } from '../services/marketAddons'
import { accountKeyOf, confirmGrant, currentAccount, pushDataAccess, queueSetting, whileBindingGrant, SubscriptionError, type AddonParentRef } from '../services/marketSubscriptions'
import { addonFailureText, ipcLocalized } from '../amadeus/plugins/addons/failureText'
import { addonPreswapNotice, addonPreswapRevision, composeAddonPreswapText, marketItemOfBase, subscribeAddonPreswap } from '../amadeus/plugins/addons/preswap'
import { useMarketPluginUpdates } from './MarketPluginAutoUpdate'
import { SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import './pluginManagement.css'

type Recover = (addon: AmadeusPlugin, recovery: 'merged' | 'sample-failed') => void
type T = (k: string, vars?: Record<string, string | number>) => string

const isMarketInstall = (p: AmadeusPlugin): boolean => MARKET_ITEM_ID.test(p.id)

/** 挂接表变了 / 停住、排序变了 → 重画。 */
function useAddonRevisions(): void {
  useSyncExternalStore((fn) => addonHooks.subscribe(fn), () => addonHooks.revision())
  useSyncExternalStore(subscribeAddonControl, addonControlRevision)
  useAddonEngine((s) => s.byId) // 拓展的引擎那一半装没装上(第 5 期第 3 步)
}

const titleOf = (x: unknown): string => pluginText(x)

/** 一条信号挂接怎么说:按 `ctx.base.on` 的四路(`activity` / `achievement` / `data` / `file`)各一句;活动名有原插件
 *  manifest `events` 里的说明就用说明。认不出的路照旧原样写名字。 */
function signalLine(t: T, base: AmadeusPlugin, h: AddonHookRecord): string {
  const [route, name = ''] = h.target.name.split(/:(.*)/s)
  switch (route) {
    case 'activity': return name
      ? t('settings.amadeusPlugins.addons.touch.signalActivity', { name: base.events?.find((e) => e.name === name)?.label || name })
      : t('settings.amadeusPlugins.addons.touch.signalActivityAny')
    case 'achievement': return name ? t('settings.amadeusPlugins.addons.touch.signalAchievement', { name }) : t('settings.amadeusPlugins.addons.touch.signalAchievementAny')
    case 'data': return t('settings.amadeusPlugins.addons.touch.signalData')
    case 'file': return name ? t('settings.amadeusPlugins.addons.touch.signalFile', { name }) : t('settings.amadeusPlugins.addons.touch.signalFileAny')
    default: return t('settings.amadeusPlugins.addons.touch.signal', { name: h.label || h.target.name })
  }
}

/** 「它碰了什么」:按挂接表里登记的,一类一句;界面那几类末尾注明「跟着界面走」。 */
function touchedLine(t: T, base: AmadeusPlugin, hooks: readonly AddonHookRecord[], baseName: string): string {
  const st = usePluginStore.getState()
  const command = (id: string): string => titleOf(st.commands.find((o) => o.pluginId === base.id && o.item.id === id)?.item.title) || id
  const view = (id: string): string => titleOf(st.views.find((o) => o.pluginId === base.id && o.item.id === id)?.item.title) || id
  const plain: string[] = []
  const ui: string[] = []
  const add = (list: string[], s: string): void => { if (!list.includes(s)) list.push(s) }
  for (const h of hooks) {
    const name = h.target.name
    switch (h.kind) {
      case 'replace':
        add(plain, t(h.agent ? 'addon.owner.agent' : 'addon.owner.manual', { name: command(name) }))
        break
      case 'point': {
        const ids = new Set(actualAddonHits(h.addonId).filter(hit => hit.hookId === h.id && hit.viewId).map(hit => hit.viewId!))
        const id = ids.size === 1 ? [...ids][0] : /^view\.(.+)\.actions$/.exec(name)?.[1]
        add(plain, id ? t('addon.point.view', { name, view: view(id) }) : t('addon.point.name', { name }))
        break
      }
      case 'command-before': add(plain, t('settings.amadeusPlugins.addons.touch.before', { name: command(name) })); break
      case 'command-after': add(plain, t('settings.amadeusPlugins.addons.touch.after', { name: command(name) })); break
      case 'command-overlay': add(plain, t('settings.amadeusPlugins.addons.touch.overlay', { name: command(name) })); break
      case 'signal': add(plain, signalLine(t, base, h)); break
      case 'data-read': add(plain, t('settings.amadeusPlugins.addons.touch.data', { base: baseName })); break
      case 'style': add(plain, t('settings.amadeusPlugins.addons.touch.style')); break
      case 'view-insert': add(ui, t('settings.amadeusPlugins.addons.touch.viewInsert', { name: view(name) })); break
      case 'view-on': add(ui, t('settings.amadeusPlugins.addons.touch.viewOn', { name: view(name) })); break
      case 'view-text': add(ui, t('settings.amadeusPlugins.addons.touch.viewText', { name: view(name) })); break
      case 'menu-add': add(ui, t('settings.amadeusPlugins.addons.touch.menu', { name })); break
    }
  }
  if (ui.length) ui[ui.length - 1] += t('settings.amadeusPlugins.addons.touch.followsUi')
  const all = [...plain, ...ui]
  return all.length ? all.join(' · ') : t('settings.amadeusPlugins.addons.touch.nothing', { base: baseName })
}

/** 没对上的那几条怎么说(命令单说「它接着的命令」;点名听的活动单说「它听的活动」,不把 `activity:<名字>` 原样露出来)。
 *  `sideName`:适配拓展的挂接按它挂的那个原插件说版本,前面标上是哪一边(第 2 期第 5 步);单原插件不给。 */
function missingLine(t: T, base: AmadeusPlugin, hooks: readonly AddonHookRecord[], sideOf?: (h: AddonHookRecord) => { plugin: AmadeusPlugin; name: string } | undefined): string {
  return hooks.map((h) => {
    const side = sideOf?.(h)
    const version = side?.plugin.version ?? base.version
    let text: string
    const [route, name = ''] = h.kind === 'signal' ? h.target.name.split(/:(.*)/s) : ['', '']
    if (h.kind === 'signal' && route === 'activity' && name) text = t('settings.amadeusPlugins.addons.touch.missingActivity', { name, version })
    else text = t(h.kind.startsWith('command-') ? 'settings.amadeusPlugins.addons.touch.missingCommand' : 'settings.amadeusPlugins.addons.touch.missing', { name: h.label || h.target.name, version })
    return side ? t('settings.amadeusPlugins.addons.touch.onSide', { base: side.name, text }) : text
  }).join(' · ')
}

/** 数据格式变了的那几处怎么说:「「settings.limit」没了」「「cards[].due」换成了文字」(路径去掉开头的 `$.`,最多三处)。 */
function dataChangeLine(t: T, changes: readonly AddonDataChange[]): string {
  const items = changes.slice(0, 3).map((c) => {
    const path = c.path.replace(/^\$\.?/, '') || '$'
    if (c.now === 'missing') return t('settings.amadeusPlugins.addons.field.gone', { path })
    const type = c.now.split('|').map((x) => t(`settings.amadeusPlugins.addons.type.${x}`)).join(t('common.listSep'))
    return t('settings.amadeusPlugins.addons.field.retyped', { path, type })
  })
  return items.join(t('common.listSep'))
}

type Tone = 'warn' | 'danger'
interface RowView {
  badge?: { text: string; tone?: Tone; state: string }
  line: string
  faded?: boolean
  /** 标签左边一颗按钮(数据格式变了 / 样例没过的「仍然启用」)。 */
  action?: ReactNode
  /** 那行下面另起一行的小字(样例没法自动检查;第 2 期第 4 步)+ 悬停看的详细原因。 */
  note?: { text: string; title?: string }
  /** 已并入原版那件事的小字(第 3 期 C5):原版这一版有类似的功能 / 用户选了仍然启用。 */
  absorbed?: string
}

/** 样例跑不起来的原因 → 那一行小字里的说法。 */
const SAMPLE_REASON: Record<string, string> = {
  unreadable: 'unreadable', 'base-missing': 'baseMissing', 'base-dev': 'baseDev', 'base-version': 'baseVersion', sandbox: 'sandbox', timeout: 'timeout',
}
function sampleNote(t: T, s: AddonStatus): RowView['note'] {
  if (s.sample?.kind !== 'unrunnable') return undefined
  const reason = t(`settings.amadeusPlugins.addons.sampleReason.${SAMPLE_REASON[s.sample.reason] ?? 'error'}`)
  return { text: t('settings.amadeusPlugins.addons.touch.sampleUnrunnable', { reason }), title: s.sample.detail }
}

/** 一行怎么画:读拓展的整体状态(control.ts `addonStatus`,优先级表在 addons/state.ts),这里只管每种状态的标签和那行字。
 *  正常(照常 / 等它登记 / 还没出现 / 没法自动检查)不出标签,写它碰了什么。`data-addon-state` 的取值同第 1 期(冒烟按它判)。 */
/** 「数据格式变了 · 等你确认」那一行:哪几个字段、「仍然启用」。 */
function dataChangedView(t: T, a: AmadeusPlugin, changes: readonly AddonDataChange[], base: AmadeusPlugin, baseName: string, shown?: { id: string; version: string }): RowView {
  return {
    badge: { text: t('settings.amadeusPlugins.addons.badge.dataChanged'), tone: 'warn', state: 'data-changed' },
    line: t('settings.amadeusPlugins.addons.touch.dataChanged', { fields: dataChangeLine(t, changes), version: base.version, base: baseName }),
    action: (
      <button type="button" className="btn ghost sm" data-addon-confirm-data={a.id} title={t('settings.amadeusPlugins.addons.confirmDataHint')}
        onClick={() => editAddonRecords(a.id, () => { confirmAddonDataChange(a, shown) })}>
        {t('settings.amadeusPlugins.addons.confirmData')}
      </button>
    ),
  }
}

/** 已并入原版(第 3 期 C5)那行小字:停着的那种写在那一行正文里,这里只管在跑的三种(类似 / 放行过 / 放行记录读不出来)。 */
export function absorbedNote(t: T, s: Pick<AddonStatus, 'absorbed'>, locale: 'zh' | 'en'): string | undefined {
  const v = s.absorbed
  if (!v || v.kind === 'merged') return undefined
  const key = v.kind === 'similar' ? 'similar' : v.kind === 'unsure' ? 'unsure' : 'waived'
  return t(`settings.amadeusPlugins.addons.note.${key}`, { base: pluginDisplayName(v.base, locale), version: v.base.version })
}

function rowView(t: T, a: AmadeusPlugin, base: AmadeusPlugin, baseName: string, blockedLabel: (p: AmadeusPlugin) => string, locale: 'zh' | 'en', recover: Recover): RowView {
  const view = rowViewOf(t, a, base, baseName, blockedLabel, locale, recover)
  const s = addonStatus(a)
  const absorbed = absorbedNote(t, s, locale)
  if (!absorbed) return view
  // 放行记录读不出来(Codex 12-12):照常跑,给「仍然启用」重新确认(写之前照旧先另存读不出来的原文)。
  // 同一行已经有样例没过 / 数据确认的那颗「仍然启用」时两颗都出(C5 复核 P2-8:原来这一颗被藏掉),各管各的;
  // 两颗并排时这一颗写明管的是「原版已有」那件事(否则两颗一模一样,分不清点哪颗)
  if (s.absorbed?.kind === 'unsure') {
    const keep = (
      <button type="button" className="btn ghost sm" data-addon-keep-merged={a.id} title={t('settings.amadeusPlugins.addons.keepMergedHint')}
        onClick={() => { waiveAddonMerged(a) }}>
        {t(view.action ? 'settings.amadeusPlugins.addons.keepMergedBeside' : 'settings.amadeusPlugins.addons.confirmData')}
      </button>
    )
    return { ...view, absorbed, action: view.action ? <>{view.action}{keep}</> : keep }
  }
  return { ...view, absorbed }
}

/** The settings window may have no matching elements even while a rule is active in the workspace. */
function builtinRow(t: T, addon: AmadeusPlugin, state: AddonStatus['state']): RowView | undefined {
  if (state !== 'mismatch' && !ADDON_RUNNING_STATES.has(state)) return
  const issues = builtinUiIssues(addon.id)
  if (issues.length) {
    const reason = issues[0].reason
    return {
      badge: { text: t(`addon.builtin.badge.${reason}`), tone: 'warn', state: reason },
      line: issues.map(issue => t(`addon.builtin.issue.${issue.reason}`, { id: issue.id })).join(' '),
    }
  }
  if (builtinUiAttached(addon.id)) return { line: t('addon.builtin.attached') }
  if (state === 'not-shown') return { line: t('addon.builtin.waiting') }
}

function rowViewOf(t: T, a: AmadeusPlugin, base: AmadeusPlugin, baseName: string, blockedLabel: (p: AmadeusPlugin) => string, locale: 'zh' | 'en', recover: Recover): RowView {
  const s = addonStatus(a)
  if (base.id === FORSION_BASE_ID) {
    const row = builtinRow(t, a, s.state)
    if (row) return row
    if (s.state === 'blocked') {
      const outdated = a.blockedReason === FORSION_ADDON_PROBLEMS.outdated
      return {
        badge: { text: t(outdated ? 'addon.builtin.badge.incompatible' : 'addon.builtin.blocked'), tone: 'warn', state: outdated ? 'incompatible' : 'blocked' },
        line: blockedLabel(a),
      }
    }
    if (s.state === 'base-too-old') return {
      badge: { text: t('addon.builtin.badge.incompatible'), tone: 'warn', state: 'too-old' },
      line: t('addon.builtin.tooOld'),
    }
  }
  const plugins = usePluginStore.getState().plugins
  const adapter = isAdapterAddon(a)
  // 适配拓展(第 2 期第 5 步):挂接按它挂的那个原插件说;样例 / 数据那几行说两个原插件合起来的那份
  const sideOf = adapter ? (h: AddonHookRecord) => {
    const plugin = plugins.find((p) => p.id === h.baseId)
    return plugin ? { plugin, name: pluginDisplayName(plugin, locale) } : undefined
  } : undefined
  const sample = adapter ? sampleBaseOf(a, plugins) : base
  const pair = adapter
    ? { name: resolveAddonBases(a, plugins).map((x) => (x.base ? pluginDisplayName(x.base, locale) : x.ext.name || x.ext.id)).join(' + '), version: sample?.version || base.version }
    : { name: baseName, version: base.version }
  // 数据格式变了那一行(data-changed,和 setup 里读被停住的 failed):适配拓展只说列出来的那一边(addonStatus 的 dataBase),
  // 「仍然启用」带上这一行显示的那一边和版本,点的时候它已经不在等确认(别的窗口先点了)就什么都不放行
  const dataView = (): RowView => {
    const db = adapter && s.dataBase ? plugins.find((p) => p.id === s.dataBase!.id) : undefined
    return db
      ? dataChangedView(t, a, s.dataChanges ?? [], { ...db, version: s.dataBase!.version }, pluginDisplayName(db, locale), s.dataBase)
      : dataChangedView(t, a, s.dataChanges ?? [], { ...base, version: pair.version }, pair.name)
  }
  switch (s.state) {
    case 'unreadable': return { badge: { text: t('settings.amadeusPlugins.addons.badge.unreadable'), tone: 'warn', state: 'unreadable' }, line: t('settings.amadeusPlugins.addons.touch.unreadable'), faded: true }
    case 'blocked': return { badge: { text: blockedLabel(a), tone: 'warn', state: 'blocked' }, line: a.blockedReason || '', faded: true }
    case 'off': return { line: t('settings.amadeusPlugins.addons.touch.off'), faded: true }
    case 'original-only':
      // 适配拓展:另一边开着「只跑原版」时说是哪一边(它两边一起停)
      if (s.originalOnlyBy && s.originalOnlyBy.id !== base.id) return { line: t('settings.amadeusPlugins.addons.touch.originalOnlyOther', { base: pluginDisplayName(s.originalOnlyBy, locale) }), faded: true }
      return { line: t('settings.amadeusPlugins.addons.touch.originalOnly'), faded: true }
    case 'faulted': {
      const last = s.hold?.errors[s.hold.errors.length - 1]
      return { badge: { text: t('settings.amadeusPlugins.addons.badge.faulted'), tone: 'danger', state: 'faulted' }, line: last ? t('settings.amadeusPlugins.addons.touch.faulted', { message: last }) : '' }
    }
    case 'failed':
      // setup 里读原插件的数据被「数据格式变了」停住、整个加载失败:照样给「仍然启用」(点了之后宿主重跑它的 setup)
      if (s.dataChanges?.length) return { ...dataView(), badge: { text: t('settings.amadeusPlugins.loadFailed'), tone: 'danger', state: 'failed' } }
      return { badge: { text: t('settings.amadeusPlugins.loadFailed'), tone: 'danger', state: 'failed' }, line: s.setupError ?? '' }
    case 'base-too-old': return { badge: { text: t('settings.amadeusPlugins.addons.badge.tooOld'), tone: 'warn', state: 'too-old' }, line: '', faded: true }
    case 'merged': {
      // 已并入原版(第 3 期 C5):宿主停着它(没卸、没拨开关)。「移除…」去它自己的详情页走现成的卸载(进回收站);「仍然启用」= 放行这一版
      const into = s.absorbed?.kind === 'merged' ? s.absorbed.base : base
      return {
        badge: { text: t('settings.amadeusPlugins.addons.badge.merged'), state: 'merged' },
        line: t('settings.amadeusPlugins.addons.touch.merged', { name: pluginDisplayName(a, locale), base: pluginDisplayName(into, locale), version: into.version }),
        faded: true,
        action: (
          <>
            <button type="button" className="btn ghost sm" data-addon-remove-merged={a.id} title={t('settings.amadeusPlugins.addons.removeHint')}
              onClick={() => useApp.getState().openSettings(`fplugin:${a.id}`)}>
              {t('settings.amadeusPlugins.addons.remove')}
            </button>
            <button type="button" className="btn ghost sm" data-addon-keep-merged={a.id} title={t('settings.amadeusPlugins.addons.keepMergedHint')}
              onClick={() => a.deep ? recover(a, 'merged') : waiveAddonMerged(a)}>
              {t('settings.amadeusPlugins.addons.confirmData')}
            </button>
          </>
        ),
      }
    }
    case 'sample-checking': return s.sample?.kind === 'checking' && s.sample.stalled ? {
      // 核对不了(选择读不出来,F2 返修第二轮):照旧停着,不写「正在核对」
      badge: { text: t('settings.amadeusPlugins.addons.badge.sampleStalled'), tone: 'warn', state: 'sample-stalled' },
      line: t('settings.amadeusPlugins.addons.touch.sampleStalled', { base: pair.name, version: pair.version }), faded: true,
    } : {
      badge: { text: t('settings.amadeusPlugins.addons.badge.sampleChecking'), state: 'sample-checking' },
      line: t('settings.amadeusPlugins.addons.touch.sampleChecking', { base: pair.name, version: pair.version }), faded: true,
    }
    case 'sample-failed': {
      const f = s.sample?.kind === 'failed' ? s.sample.run : null
      return {
        badge: { text: t('settings.amadeusPlugins.addons.badge.sampleFailed'), tone: 'warn', state: 'sample-failed' },
        line: f ? t('settings.amadeusPlugins.addons.touch.sampleFailed', { base: pair.name, version: pair.version, case: f.case, expected: f.expected, got: f.got }) : '',
        action: (
          <button type="button" className="btn ghost sm" data-addon-confirm-samples={a.id} title={t('settings.amadeusPlugins.addons.confirmSamplesHint')}
            onClick={() => a.deep ? recover(a, 'sample-failed') : editAddonRecords(a.id, () => { waiveAddonSampleFailure(a) })}>
            {t('settings.amadeusPlugins.addons.confirmData')}
          </button>
        ),
      }
    }
    case 'base-waiting': {
      // 适配拓展少装了一个原插件(第 2 期第 5 步):中性标签,不算出错
      const w = s.waitingFor?.[0]
      const name = w ? w.name || w.id : ''
      return { badge: { text: t('settings.amadeusPlugins.addons.badge.waiting', { base: name }), state: 'base-waiting' }, line: t('settings.amadeusPlugins.addons.touch.waiting', { base: name }), faded: true }
    }
    case 'author-closed': return { line: t('settings.amadeusPlugins.addons.touch.authorClosed'), faded: true }
    case 'base-missing':
    case 'base-off': return { line: t('settings.amadeusPlugins.addons.touch.baseOff', { base: baseName }), faded: true }
    case 'mismatch': return { badge: { text: t('settings.amadeusPlugins.addons.badge.mismatch'), tone: 'warn', state: 'mismatch' }, line: missingLine(t, base, s.mismatched.required, sideOf) }
    case 'data-changed': return dataView()
    case 'partial': {
      // 少一处,而它挂的每一处都没对上(只挂了这一处):说清「眼下等于停着」。适配拓展一边必需的没对上、另一边照跑也在这里,
      // 那几处(必需的 + 可有可无的)都列出来并标上是哪一边
      const missed = [...s.mismatched.required, ...s.mismatched.optional]
      const only = addonHooks.byAddon(a.id).every((h) => h.status === 'mismatch' && h.optional)
      const line = missingLine(t, base, missed, sideOf)
      return { badge: { text: t('settings.amadeusPlugins.addons.badge.partial', { n: missed.length }), tone: 'warn', state: 'partial' }, line: only ? `${line}${t('settings.amadeusPlugins.addons.touch.sentenceSep')}${t('settings.amadeusPlugins.addons.touch.partialOnly')}` : line }
    }
    // 「它碰了什么」:适配拓展只写挂在这一边的(另一边的在另一个插件的详情页里)
    default: return { line: touchedLine(t, base, addonHooks.byAddon(a.id).filter((h) => !adapter || h.baseId === base.id), baseName), note: sampleNote(t, s) }
  }
}

/** 适配拓展在一个原插件详情页上的那句小字「和〈另一个〉一起用」(单原插件的拓展 = undefined)。 */
function withOther(t: T, a: AmadeusPlugin, base: AmadeusPlugin, locale: 'zh' | 'en'): string | undefined {
  if (!isAdapterAddon(a)) return undefined
  const other = resolveAddonBases(a, usePluginStore.getState().plugins).find((x) => x.base?.id !== base.id)
  if (!other) return undefined
  return t('settings.amadeusPlugins.addons.with', { other: other.base ? pluginDisplayName(other.base, locale) : other.ext.name || other.ext.id })
}

/** 「让 Tangu 适配」(第 2 期第 6 步):和「仍然启用」同一行同一层级。没对上 / 数据格式变了 / 样例没过 → 按钮;
 *  正在适配 → 「适配中…」(点了去会话)+ 取消;换上过、还能退 → 「退回适配前」。作业在主窗编排,这里只发请求。 */
function rebaseAction(t: T, a: AmadeusPlugin): ReactNode {
  const active = addonRebaseActive(a.id)
  if (active) {
    return (
      <>
        <button type="button" className="btn ghost sm" data-addon-rebase-running={a.id} title={t('addonRebase.runningHint')}
          onClick={() => requestAddonRebase({ op: 'open', jobId: active.id })}>{t('addonRebase.running')}</button>
        <button type="button" className="btn ghost sm" data-addon-rebase-cancel={a.id}
          onClick={() => requestAddonRebase({ op: 'cancel', jobId: active.id })}>{t('addonRebase.cancel')}</button>
      </>
    )
  }
  const swapped = addonRebaseSwapped(a.id)
  // 商店重装时留了底(本机适配过的那份):「退回重装前」= 那条留底作业的换回
  const reinstalled = useAddonRebase.getState().swapped[a.id]
  const restore = swapped?.canRestore ? (
    <button type="button" className="btn ghost sm" data-addon-rebase-restore={a.id}
      onClick={() => requestAddonRebase({ op: 'restore', jobId: swapped.jobId })}>{t('addonRebase.restore')}</button>
  ) : reinstalled?.reinstalled && reinstalled.canRestore ? (
    <button type="button" className="btn ghost sm" data-addon-rebase-undo-reinstall={a.id} title={t('addonRebase.undoReinstallHint')}
      onClick={() => requestAddonRebase({ op: 'restore', jobId: reinstalled.jobId })}>{t('addonRebase.undoReinstall')}</button>
  ) : null
  const status = addonStatus(a)
  if (a.deep && addonDeepEnabled() && status.state === 'confirm') return restore
  const reason = addonRebaseReason(a, status)
  if (!reason) return restore
  // 适配好了、那封「适配好了」已经进了收件箱:换上 / 不要都在卡上,这一行先指过去(#1203 走查);
  // 「重新适配」照样留着(信被删了、卡找不到时还有路,独立评审 12-11)
  const latest = addonRebaseReadyInInbox(a, usePluginStore.getState().plugins)
  if (latest) {
    return (
      <>
        {restore}
        <button type="button" className="btn ghost sm" data-addon-rebase-ready={a.id} title={t('settings.amadeusPlugins.addons.rebaseReadyHint')}
          onClick={() => openInboxAt(latest.inbox[latest.inbox.length - 1])}>{t('settings.amadeusPlugins.addons.rebaseReady')}</button>
        <button type="button" className="btn ghost sm" data-addon-rebase={a.id} data-addon-rebase-reason={reason} title={t('addonRebase.buttonHint')}
          onClick={() => requestAddonRebase({ op: 'start', addonId: a.id })}>{t('addonRebase.card.retry')}</button>
      </>
    )
  }
  return (
    <>
      {restore}
      <button type="button" className="btn ghost sm" data-addon-rebase={a.id} data-addon-rebase-reason={reason} title={t('addonRebase.buttonHint')}
        onClick={() => requestAddonRebase({ op: 'start', addonId: a.id })}>{t('addonRebase.button')}</button>
    </>
  )
}

/** 这个拓展最近一次适配作业是「适配好了」、那封信已经进了收件箱(记下了信的 id)、作业核对的还是此刻装着的版本
 *  (拓展和每个原插件;之后又换了版的,卡上换上只会变「已过期」,这一行就不往那儿指)→ 那个作业;否则 undefined。 */
export function addonRebaseReadyInInbox(a: Pick<AmadeusPlugin, 'id' | 'version'>, plugins: readonly Pick<AmadeusPlugin, 'id' | 'version'>[], jobs = useAddonRebase.getState().jobs): RebaseJobView | undefined {
  const latest = addonRebaseJob(a.id, jobs)
  if (latest?.phase !== 'ready' || latest.noticed !== 'ready' || !latest.inbox.length) return undefined
  if (latest.addon.version !== a.version) return undefined
  return latest.bases.every((b) => plugins.find((p) => p.id === b.id)?.version === b.version) ? latest : undefined
}

/** 打开收件箱(设置在单独的窗口里 → 请主窗切过去;在主窗里 → 切过去、选中那封、收起设置)。 */
function openInboxAt(messageId?: string): void {
  if (windowKind() !== 'main' && window.tangu?.requestMainAction) { window.tangu.requestMainAction('open-space', 'inbox'); return }
  setActiveSpace('inbox')
  if (messageId) useInbox.getState().select(messageId)
  useApp.getState().closeSettings()
}

/** 状态小标签:和页头「外部」那枚同一种(细描边、小圆角),只换颜色。 */
const Badge: React.FC<{ tone?: Tone; state?: string; children: React.ReactNode }> = ({ tone, state, children }) => (
  <span className={`plugin-addon-badge${tone ? ` plugin-addon-badge--${tone}` : ''}`} data-addon-state={state}>{children}</span>
)

/** 拓展带自己的工具和技能(第 5 期第 4 步):那一行要画的。只读引擎这一轮的记录;拓展此刻没在跑(7a)、没有记录、算不出来的都不画。 */
function engineViewOf(a: AmadeusPlugin, plugins: readonly AmadeusPlugin[], locale: 'zh' | 'en'): AddonEngineRowView | undefined {
  const byId = useAddonEngine.getState().byId
  const record = Object.hasOwn(byId, a.id) ? byId[a.id] : undefined
  if (!record) return undefined
  let state: AddonStatus['state'] | null
  try { state = addonStatus(a).state } catch { state = null }
  const names: AddonEngineNames = {
    plugin: (id) => { const p = plugins.find((x) => x.id === id || x.packageId === id); return p ? cleanDisplayName(pluginDisplayName(p, locale)) || undefined : undefined },
    addon: (folder) => { const p = plugins.find((x) => !!x.extends?.length && x.dir === folder); return p ? cleanDisplayName(pluginDisplayName(p, locale)) || undefined : undefined },
  }
  return addonEngineRowView(record, state, names)
}

/** 名字小标签那几组 + 下面的小字(方案图 B)。展开状态不记。 */
const AddonEngineDetails: React.FC<{ id: string; view: AddonEngineRowView }> = ({ id, view }) => (
  <>
    {view.groups.length > 0 && (
      <span className="plugin-addon-engine" data-addon-engine={id}>
        {view.groups.map((g) => <AddonEngineGroupRow key={g.kind} group={g} />)}
      </span>
    )}
    {view.notes.map((n) => (
      <span key={n.key} className={`plugin-addon-note${n.warn ? ' plugin-addon-note--warn' : ''}`} data-addon-engine-note={id} data-addon-engine-note-key={n.key} title={n.title}>
        {n.name !== undefined ? withName(n.text, n.name) : n.text}
      </span>
    ))}
  </>
)

/** 文案里 `\u0000` 的位置换成等宽的名字(名字原样,只进文本节点)。 */
function withName(text: string, name: string): ReactNode {
  const parts = text.split('\u0000')
  return parts.map((p, i) => (
    <React.Fragment key={i}>{p}{i < parts.length - 1 && <code className="plugin-addon-engine-inline">{name}</code>}</React.Fragment>
  ))
}

const AddonEngineGroupRow: React.FC<{ group: AddonEngineGroup }> = ({ group }) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const { shown, rest } = addonEngineShown(group.names, open)
  return (
    <span className="plugin-addon-engine-group" data-addon-engine-group={group.kind}>
      <span className="plugin-addon-engine-label">{group.label}</span>
      {shown.map((n, i) => <code key={`${i}:${n}`} className="plugin-addon-engine-name">{n}</code>)}
      {group.skipped.map((n, i) => <code key={`skip:${i}:${n}`} className="plugin-addon-engine-name plugin-addon-engine-name--warn" data-addon-engine-skipped={n}>{n}</code>)}
      {rest > 0 && (
        <button type="button" className="plugin-addon-engine-more" data-addon-engine-more={group.kind} onClick={() => setOpen(true)}>
          {t('settings.amadeusPlugins.addons.engine.more', { n: rest })}
        </button>
      )}
    </span>
  )
}

registerMessages({
  // 「仍然启用」和样例没过 / 数据确认的那颗并排时,「原版已有」这一颗的字(C5 复核 P2-8)
  'settings.amadeusPlugins.addons.keepMergedBeside': { zh: '仍然启用（原版已有）', en: 'Turn on anyway (built in)' },
  'settings.amadeusPlugins.addons.data.label': { zh: '读取数据', en: 'Read data' },
  'settings.amadeusPlugins.addons.data.hint': { zh: '读取「{name}」另存的数据（只读）', en: 'Read the data "{name}" saves (read-only)' },
  'settings.amadeusPlugins.addons.data.allow': { zh: '允许读取', en: 'Allow reading' },
  'settings.amadeusPlugins.addons.data.deny': { zh: '拒绝读取', en: 'Deny reading' },
  'settings.amadeusPlugins.addons.data.decide': { zh: '要你决定', en: 'Your call' },
  'settings.amadeusPlugins.addons.data.decideHint': { zh: '这台设备还没定它能不能读「{name}」另存的数据；定之前读不到。', en: 'This device has not decided whether it may read the data "{name}" saves; until then it can\'t.' },
  'settings.amadeusPlugins.addons.data.unknown': { zh: '读不出这台设备上的选择，暂时都读不到。', en: 'The choices on this device can\'t be read, so nothing can read it for now.' },
  'settings.amadeusPlugins.addons.data.accountChanged': { zh: '这次的选择还没推给账号时账号换了，只存在这台设备上。要推给现在登录的账号，关掉再打开一次。', en: 'The account changed before this choice reached it, so it was kept on this device only. Turn it off and on again to send it to the account you\'re signed in to now.' },
})

/** C3:商店来的拓展在这个原插件页上的「读取数据」开关(适配拓展两边各一个,在各自原插件的页上)。没表态 = 关 + 「要你决定」;
 *  这台设备的选择读不出 = 开关灰着(不往回写)。改了立刻生效于闸(主进程那份 + 广播),再推给账号(只在还订阅着时,带全两边)。 */
export function AddonDataSwitch({ addon, pkg, baseName, grantAccount }: {
  addon: AmadeusPlugin; pkg: string; baseName: string; grantAccount?: string | null
}) {
  const { t } = useI18n()
  const st = useAddonDataChoices()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [errKind, setErrKind] = useState('')
  if (SEALED_BASES.has(pkg)) return null
  const known = st.status === 'ok'
  const value = known ? st.choices[addon.id]?.[pkg] : undefined
  const review = known && Object.values(st.records ?? {}).some((rows) => {
    const row = rows[addon.id]
    const gen = grantGeneration(st.gens, addon.id, pkg)
    return (row?.[pkg]?.state === 'review' && row[pkg].gen === gen) ||
      (gen === 0 && !!row?.[UNBOUND_LEGACY_REFUSAL])
  })
  const set = async (on: boolean): Promise<void> => {
    setBusy(true); setErr(''); setErrKind('')
    const cachedAccount = grantAccount === undefined ? accountKeyOf(useApp.getState().authInfo) : grantAccount
    const itemId = addon.id.slice('market-'.length)
    const changed = () => {
      const msg = t('settings.amadeusPlugins.addons.data.accountChanged')
      setErr(msg); setErrKind('account-changed')
      try { useApp.getState().toast(msg, true) } catch { /* no app store */ }
    }
    try {
      // Send the IPC in click order, before auth or the replay coordination lock.
      const local = confirmGrant({
        account: cachedAccount, itemId, slug: addon.id, mode: 'settings',
        epoch: known ? st.epochs?.[addon.id] ?? 0 : 0,
        parents: [{ id: '@' + pkg, packageId: pkg }], data: { [pkg]: on },
      })
      const checkedAccount = currentAccount()
      await whileBindingGrant(itemId, async () => {
        const saved = await local
        const account = await checkedAccount
        if (cachedAccount && account !== cachedAccount) return changed()
        if (!account) return
        if (!on && !cachedAccount) await queueSetting(account, addon.id, pkg, saved, '@' + pkg, false)
        if (!(await marketAddonsSupported())) return
        const parents = ((await getMarketDetail(itemId).catch(() => null)) as { addon?: { parents?: AddonParentRef[] } } | null)?.addon?.parents ?? []
        const parent = parents.find((p) => p.packageId === pkg)
        if (!parent?.id) return
        if (await currentAccount() !== account) return changed()
        // only this side; the other keeps the account's answer. Didn't land (offline, the Store busy): noted for this account and
        // sent again later (replayDataChoices, G-ui ⑯)
        const queued = await queueSetting(account, addon.id, pkg, saved, parent.id, on)
        if (!queued) return
        await pushDataAccess(account, addon.id, pkg, queued, parents).catch((e) => {
          if (e instanceof SubscriptionError && e.code === 'account_changed') changed()
          else if (!(e instanceof SubscriptionError)) throw e
        })
      })
    } catch (e) { setErr(addonFailureText(e, 'data access', ipcLocalized)) } finally { setBusy(false) }
  }
  const state = !known ? 'unknown' : review ? 'review' : value === undefined ? 'undecided' : value ? 'on' : 'off'
  const title = !known ? t('settings.amadeusPlugins.addons.data.unknown') : value === undefined ? t('settings.amadeusPlugins.addons.data.decideHint', { name: baseName }) : t('settings.amadeusPlugins.addons.data.hint', { name: baseName })
  return (
    <span className="plugin-addons-only" data-addon-data={addon.id} data-addon-data-base={pkg} data-addon-data-state={state} data-addon-data-error={errKind || undefined} title={err || title}>
      {err && <span role="alert">{err}</span>}
      {(state === 'undecided' || review) && <Badge tone="warn" state="data-undecided">{t('settings.amadeusPlugins.addons.data.decide')}</Badge>}
      <span>{t('settings.amadeusPlugins.addons.data.label')}</span>
      {review ? <>
        <button type="button" className="btn sm" data-grant-deny disabled={busy} onClick={() => void set(false)}>{t('settings.amadeusPlugins.addons.data.deny')}</button>
        <button type="button" className="btn sm" data-grant-allow disabled={busy} onClick={() => void set(true)}>{t('settings.amadeusPlugins.addons.data.allow')}</button>
      </> : <SettingsSwitch data-addon-data-switch={addon.id} checked={value === true} disabled={!known || busy} label={t('settings.amadeusPlugins.addons.data.hint', { name: baseName })} onChange={(on) => void set(on)} />}
    </span>
  )
}

function commandRows(base: AmadeusPlugin, plugins: AmadeusPlugin[], locale: 'zh' | 'en', t: T) {
  const stopped = new Set<string>()
  const rows = usePluginStore.getState().commands.flatMap(({ pluginId, item }) => {
    if (pluginId !== base.id) return []
    const owners = listCommandOwners(base.id, item.id)
    const selected = getCommandOwner(base.id, item.id)
    if (!owners.length && !selected) return []
    const name = titleOf(item.title) || item.id
    const label = t('addon.owner.label', { name })
    const choices = owners.map(o => {
      const a = plugins.find(p => p.id === o.addonId)
      return { ...o, value: o.addonId, label: a ? pluginDisplayName(a, locale) : o.addonId }
    })
    const owner = choices.find(o => o.value === selected)
    const failed = owner && commandStopped(base.id, item.id, owner.value)
    if (failed) stopped.add(owner.value)
    const choose = (id: string) => {
      if (selected === undefined) return
      if (id) selectCommandOwner(base.id, item.id, id)
      else clearCommandOwner(base.id, item.id)
    }
    return [<SettingsRow key={item.id} anchor={`command:${item.id}`} fit="inline" label={label}
      className={failed ? 'choose-row choose-error' : 'choose-row'}
      description={selected === undefined ? t('addon.owner.unknown') : owner
        ? t(owner.agent ? 'addon.owner.chosenAgent' : 'addon.owner.chosen', { addon: owner.label }) : selected ? t('addon.owner.unavailable') : t('addon.owner.hint')}
      control={<span className="settings-seg"><ViewModeSwitch onReselect={id => { if (!id) choose(id) }} spec={{
        ariaLabel: label, radio: true, value: selected ?? '', onChange: choose,
        modes: [{ value: '', label: t('addon.original') }, ...choices].map(o => ({ ...o, disabled: selected === undefined })),
      }} /></span>}>
      {failed && <span className="stop-note"><AlertCircle size={14} aria-hidden />{t('addon.owner.failed', { addon: owner.label, name })}</span>}
    </SettingsRow>]
  })
  return { rows, stopped }
}

type SectionProps = {
  base: AmadeusPlugin
  grantAccount?: string | null
  /** 拓展的开关:和插件卡同一颗(按意图翻、亲手打开时解开熔断)。 */
  renderSwitch: (addon: AmadeusPlugin) => React.ReactNode
  blockedLabel: (p: AmadeusPlugin) => string
}

/** 开关是启动快照(flag.ts),本次运行内不变:关着时外层直接不挂里层,里层的订阅一个不挂,钩子顺序也不会变。 */
const whenOn = <P extends object>(Inner: React.FC<P>): React.FC<P> => {
  const Outer: React.FC<P> = (props) => (addonsEnabled() ? <Inner {...props} /> : null)
  return Outer
}

/** 详情页「拓展」一节。不是给拓展自己的详情页用的(那边见 `PluginAddonOf`)。 */
export const PluginAddonsSection = whenOn<SectionProps>(({ base, grantAccount, renderSwitch, blockedLabel }) => {
  const { t, locale } = useI18n()
  useAddonRevisions()
  useSyncExternalStore(subscribeOwners, ownerRevision)
  usePluginStore((s) => s.views)
  usePluginStore((s) => s.plugins)
  usePluginStore((s) => s.activeIds)
  usePluginStore((s) => s.disabledIds)
  usePluginStore((s) => s.lastSetupError)
  usePluginStore((s) => s.commands)
  const [pending, setPending] = useState<{ addon: AmadeusPlugin; recovery: 'merged' | 'sample-failed' }>()
  const [drag, setDrag] = useState<{ id: string; over?: string; after?: boolean } | null>(null)
  const market = useMarketPluginUpdates()
  useSyncExternalStore(subscribeAddonPreswap, addonPreswapRevision)
  const [holdError, setHoldError] = useState<string | null>(null)
  const jobs = useAddonRebase((s) => s.jobs)
  useAddonRebase((s) => s.swapped)
  useEffect(() => { startAddonRebaseSync() }, [])
  if (base.extends?.length) return null
  const plugins = usePluginStore.getState().plugins
  const addons = addonsOf(base.id, plugins)
  const baseName = pluginDisplayName(base, locale)
  const builtin = base.id === FORSION_BASE_ID
  const only = originalOnly(base.id)
  const owners = commandRows(base, plugins, locale, t)
  // 商店更新器里的那一项(商店装的才有):换版前的提示和「先别更新」开关都挂在它上面
  const item = !builtin && addons.length ? marketItemOfBase(base, market) : undefined
  const preswap = addonPreswapNotice(base, item)
  const setHold = (on: boolean): void => {
    if (!item) return
    setHoldError(null)
    void window.tangu?.marketSetHoldOnAddonMismatch?.(item.id, on).catch((e) => setHoldError(t('settings.amadeusPlugins.addons.holdFailed', { error: addonFailureText(e, 'hold', ipcLocalized) })))
  }
  const updateAnyway = (version: string): void => {
    if (!item) return
    setHoldError(null)
    // 主进程的英文原文(留不了底、读不出装着的那份……)不上界面:说人话,认不出的原文进开发日志(G-ui ⑦)
    void window.tangu?.marketUpdateAnyway?.(item.id, version).catch((e) => setHoldError(t('settings.amadeusPlugins.addons.holdFailed', { error: addonFailureText(e, 'update anyway', ipcLocalized) })))
  }

  const move = (id: string, target: string, after: boolean): void => {
    const ids = addons.map((a) => a.id).filter((x) => x !== id)
    const at = ids.indexOf(target)
    if (at < 0) return
    ids.splice(after ? at + 1 : at, 0, id)
    setAddonOrder(base.id, ids)
  }
  const onKey = (id: string) => (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    const i = addons.findIndex((a) => a.id === id)
    const j = e.key === 'ArrowUp' ? i - 1 : i + 1
    if (j < 0 || j >= addons.length) return
    move(id, addons[j].id, e.key === 'ArrowDown')
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-addon-grip="${CSS.escape(id)}"]`)?.focus())
  }
  // 行就是 SettingsRow 那个元素(它带 data-setting-anchor="plugin-addon:<id>"),拖到行里任何地方都算
  const rowOf = (el: EventTarget | null): HTMLElement | null => (el instanceof Element ? el.closest<HTMLElement>('[data-setting-anchor^="plugin-addon:"]') : null)
  /** 指针此刻在哪一行的上半 / 下半(拖到自己身上、行外 = null)。悬停和松手都按事件当场算,不信上一次悬停记下的。 */
  const targetOf = (e: DragEvent<HTMLDivElement>): { over: string; after: boolean } | null => {
    const row = rowOf(e.target)
    const over = row?.dataset.settingAnchor?.slice('plugin-addon:'.length)
    if (!drag || !row || !over || over === drag.id || !addons.some((a) => a.id === over)) return null
    const r = row.getBoundingClientRect()
    return { over, after: e.clientY > r.top + r.height / 2 }
  }
  const onDragOver = (e: DragEvent<HTMLDivElement>): void => {
    const target = targetOf(e)
    if (!drag || !target) return
    e.preventDefault()
    if (drag.over !== target.over || drag.after !== target.after) setDrag({ ...drag, ...target })
  }
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    const target = targetOf(e)
    if (target && drag) { e.preventDefault(); move(drag.id, target.over, target.after) }
    setDrag(null)
  }

  return (
    <>
      {pending && <DeepDialog {...pending} base={base} op="enable" close={() => setPending(undefined)} />}
      {!builtin && <div className="hint">{t('settings.amadeusPlugins.addons.head')}</div>}
      {item && addonPointSuggestionsEnabled() && (windowKind() === 'main' || (windowKind() === 'floating' && floatingId() === 'settings')) &&
        <AddonPointSuggestionNotice base={base} item={item} />}
      {preswap && (
        <div className="plugin-card plugin-addons-notice" data-addon-preswap={base.id} data-addon-preswap-held={preswap.held ? '' : undefined}>
          <div className="plugin-addons-notice-item">
            <div className="plugin-addons-notice-text"><AlertCircle size={14} aria-hidden className="plugin-addons-notice-icon--warn" />
              <span>{composeAddonPreswapText(preswap.record, baseName, preswap.held, (a) => {
                const p = plugins.find((x) => x.id === a.id)
                return p ? pluginDisplayName(p, locale) : a.name
              }, false).body}</span>
            </div>
            {preswap.held && (
              <div className="plugin-addons-notice-actions">
                <button type="button" className="btn primary sm" data-addon-update-anyway={base.id} title={t('settings.amadeusPlugins.addons.updateAnywayHint')}
                  onClick={() => updateAnyway(preswap.record.version)}>
                  {t('settings.amadeusPlugins.addons.updateAnyway')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="plugin-card plugin-addons" data-plugin-addons={base.id} onDragOver={onDragOver} onDrop={onDrop}>
        {addons.length === 0 ? (
          <SettingsRow anchor="plugin-addons-empty" label={t('settings.amadeusPlugins.addons.empty')} description={t('settings.amadeusPlugins.addons.emptyHint')} />
        ) : (
          <>
            <SettingsRow anchor="plugin-addons-original-only" fit="inline"
              label={t(addons.length === 1 ? 'settings.amadeusPlugins.addons.overviewOne' : 'settings.amadeusPlugins.addons.overview', { version: base.version, n: addons.length })}
              description={t(builtin ? 'addon.builtin.originalOnly' : 'settings.amadeusPlugins.addons.originalOnlyHint')}
              control={(
                <span className="plugin-addons-only">
                  <span>{t('settings.amadeusPlugins.addons.originalOnly')}</span>
                  <DeepOriginalSwitch base={base} addons={builtin ? [] : addons} only={only} />
                </span>
              )} />
            {owners.rows}
            {addons.map((a) => {
              const stuck = !builtin && jobs.find((j) => j.addon.id === a.id && j.stuck === 'digest-unreadable')
              const view = rowView(t, a, base, baseName, blockedLabel, locale, (addon, recovery) => setPending({ addon, recovery }))
              const deep = !builtin && !!a.deep && addonDeepEnabled()
              const status = deep ? addonStatus(a) : undefined
              const paused = status && deepPaused(a)
              if (status && ['confirm', 'off', 'running'].includes(status.state)) {
                const target = a.deep!.target
                view.line = t(paused ? 'addon.deep.pausedLine' : status.state === 'running' ? 'addon.deep.active' : 'addon.deep.line',
                  { base: baseName, version: paused ? base.version : target.version, name: target.selector.name })
                if (paused) view.note = { text: t(status.deep?.reason === 'unreviewed' ? 'addon.deep.store' :
                  status.deep?.pair ? 'addon.deep.recheck' : 'addon.deep.unchecked') }
              }
              const engine = engineViewOf(a, plugins, locale)
              const name = pluginDisplayName(a, locale)
              const withText = withOther(t, a, base, locale)
              const mark = drag?.over === a.id ? (drag.after ? ' plugin-addon-row--drop-after' : ' plugin-addon-row--drop-before') : ''
              return (
                <SettingsRow key={a.id} anchor={`plugin-addon:${a.id}`} fit="inline"
                  className={`plugin-addon-row${view.faded || only ? ' plugin-addon-row--faded' : ''}${drag?.id === a.id ? ' plugin-addon-row--dragging' : ''}${mark}`}
                  label={(
                    <span className="plugin-addon-name" data-addon-name={a.id}>
                      {!builtin && addons.length > 1 && (
                        <button type="button" className="plugin-addon-grip" draggable data-addon-grip={a.id} title={t('settings.amadeusPlugins.addons.grip')}
                          aria-label={`${t('settings.amadeusPlugins.addons.grip')}: ${name}`}
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.id); setDrag({ id: a.id }) }}
                          onDragEnd={() => setDrag(null)} onKeyDown={onKey(a.id)}>
                          <GripVertical size={12} aria-hidden />
                        </button>
                      )}
                      <span>{name}</span>
                      <Badge>{t(isMarketInstall(a) ? 'settings.amadeusPlugins.addons.source.subscribed' : builtin ? 'addon.builtin.local' : 'settings.amadeusPlugins.addons.source.mine')}</Badge>
                      {paused && <Badge tone="warn" state="confirm">{t('addon.deep.paused')}</Badge>}
                      {!builtin && addonRebaseSwapped(a.id) && <span title={t('addonRebase.adaptedHint')} data-addon-rebase-adapted={a.id}><Badge>{t('addonRebase.adapted')}</Badge></span>}
                    </span>
                  )}
                  description={stuck || view.line || view.note || view.absorbed || withText || engine ? (
                    <>
                      {stuck && <span className="plugin-addon-note" data-addon-rebase-stuck={a.id}>{t('addonRebase.stuck')}</span>}
                      {view.line && <span data-addon-touched={a.id}>{view.line}</span>}
                      {view.note && <span className="plugin-addon-note" data-addon-samples-note={a.id} title={view.note.title}>{view.note.text}</span>}
                      {view.absorbed && <span className="plugin-addon-note" data-addon-absorbed-note={a.id}>{view.absorbed}</span>}
                      {withText && <span className="plugin-addon-note" data-addon-with={a.id}>{withText}</span>}
                      {engine && <AddonEngineDetails id={a.id} view={engine} />}
                    </>
                  ) : undefined}
                  control={(
                    <span className="plugin-addon-controls" data-addon-controls={a.id}>
                      {view.action}
                      {stuck ? <button type="button" className="btn ghost sm" data-addon-rebase-release={a.id}
                        onClick={() => requestAddonRebase({ op: 'release', jobId: stuck.id })}>{t('addonRebase.release')}</button> : !builtin && rebaseAction(t, a)}
                      {engine?.restart && window.tangu?.relaunchApp && (
                        <button type="button" className="btn sm" data-addon-engine-restart={a.id} onClick={() => void window.tangu!.relaunchApp!()}>{t('settings.amadeusPlugins.restartNow')}</button>
                      )}
                      {engine?.badges.map((b) => <Badge key={b} tone="warn" state="engine">{b}</Badge>)}
                      {owners.stopped.has(a.id) && <Badge tone="danger" state="stopped">{t('addon.owner.stopped')}</Badge>}
                      {view.badge && <Badge tone={view.badge.tone} state={view.badge.state}>{view.badge.text}</Badge>}
                      {!builtin && isMarketInstall(a) && <AddonDataSwitch addon={a} pkg={addonExtendsEntryFor(a, base.id, usePluginStore.getState().plugins)?.id ?? base.packageId ?? base.id} baseName={baseName} grantAccount={grantAccount} />}
                      {deep ? <DeepControls addon={a} base={base} details stuck={!!stuck} /> : renderSwitch(a)}
                    </span>
                  )} />
              )
            })}
            {item && (
              <SettingsRow anchor="plugin-addons-hold-updates" fit="inline"
                label={t('settings.amadeusPlugins.addons.holdUpdates')}
                description={holdError ? <span className="plugin-addons-hold-error">{holdError}</span> : t('settings.amadeusPlugins.addons.holdUpdatesHint')}
                control={<SettingsSwitch data-addon-hold-updates="" checked={item.holdOnAddonMismatch === true} label={t('settings.amadeusPlugins.addons.holdUpdates')} onChange={setHold} />} />
            )}
          </>
        )}
      </div>
    </>
  )
})

/** 详情页顶部的提示:熔断停住的拓展(看报错 / 重新启用),体检没对上的拓展(说一句,原插件照常)。 */
export const PluginAddonsNotice = whenOn<{ base: AmadeusPlugin }>(({ base }) => {
  const { t, locale } = useI18n()
  useAddonRevisions()
  usePluginStore((s) => s.plugins)
  usePluginStore((s) => s.activeIds)
  const [open, setOpen] = useState<string | null>(null)
  const [recover, setRecover] = useState<AmadeusPlugin>()
  if (base.extends?.length) return null
  const plugins = usePluginStore.getState().plugins
  const activeIds = usePluginStore.getState().activeIds
  const addons = addonsOf(base.id, plugins)
  const baseName = pluginDisplayName(base, locale)
  // 适配拓展只说它挂在这个原插件上的那一边(另一边的在另一个插件的详情页里);熔断看整体
  const status = new Map(addons.map((a) => {
    const whole = addonStatus(a)
    if (!isAdapterAddon(a)) return [a.id, whole] as const
    const side = addonStatus(a, base.id)
    return [a.id, { ...side, holdReason: whole.holdReason, ...(whole.hold ? { hold: whole.hold } : {}) }] as const
  }))
  // 熔断停住的:看宿主停住它的原因(同第 1 期:不看用户的开关,关着的也列出来好「重新启用」)
  const faulted = addons.filter((a) => !a.blocked && status.get(a.id)!.holdReason === 'faulted')
  const items: string[] = []
  for (const a of addons) {
    const { mismatched, state } = status.get(a.id)! // 在跑的拓展这一次核对的结论(同第 1 期:不让「已停住」盖过去)
    const name = pluginDisplayName(a, locale)
    // 样例没过被扣着的(第 2 期第 4 步):没在跑,单说一句
    if (state === 'sample-failed') { items.push(t('settings.amadeusPlugins.addons.notice.itemSampleFailed', { name })); continue }
    if (!activeIds.includes(a.id) || base.id === FORSION_BASE_ID) continue
    if (mismatched.required.length) items.push(t('settings.amadeusPlugins.addons.notice.itemMismatch', { name }))
    else if (state === 'data-changed') items.push(t('settings.amadeusPlugins.addons.notice.itemDataChanged', { name }))
    else if (mismatched.optional.length) items.push(t('settings.amadeusPlugins.addons.notice.itemPartial', { name }))
  }
  if (!faulted.length && !items.length && !recover) return null
  return (
    <div className="plugin-card plugin-addons-notice" data-plugin-addons-notice={base.id}>
      {recover && <DeepDialog addon={recover} base={base} op="enable" close={() => setRecover(undefined)} />}
      {faulted.map((a) => {
        const hold = status.get(a.id)!.hold
        return (
          <div key={a.id} className="plugin-addons-notice-item" data-addon-faulted={a.id}>
            <div className="plugin-addons-notice-text"><AlertCircle size={14} aria-hidden className="plugin-addons-notice-icon--danger" />
              <span>{t('settings.amadeusPlugins.addons.notice.faulted', { name: pluginDisplayName(a, locale), count: ADDON_FAULT_LIMIT, base: baseName })}</span>
            </div>
            {open === a.id && !!hold?.errors.length && (
              <pre className="plugin-addons-errors" data-addon-errors={a.id}>{hold.errors.join('\n')}</pre>
            )}
            <div className="plugin-addons-notice-actions">
              {!!hold?.errors.length && (
                <button type="button" className="btn ghost sm" data-addon-show-errors={a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>
                  {t(open === a.id ? 'settings.amadeusPlugins.addons.notice.hideErrors' : 'settings.amadeusPlugins.addons.notice.showErrors')}
                </button>
              )}
              <button type="button" className="btn primary sm" data-addon-reenable={a.id} onClick={() => a.deep ? setRecover(a) : reenableAddon(a.id)}>{t('settings.amadeusPlugins.addons.notice.reenable')}</button>
            </div>
          </div>
        )
      })}
      {items.length > 0 && (
        <div className="plugin-addons-notice-item" data-addon-checkup={base.id}>
          <div className="plugin-addons-notice-text"><AlertCircle size={14} aria-hidden className="plugin-addons-notice-icon--warn" />
            <span>{t('settings.amadeusPlugins.addons.notice.checkup', { base: baseName, version: base.version, list: items.join(t('common.listSep')) })}</span>
          </div>
        </div>
      )}
    </div>
  )
})

/** 拓展自己的详情页:说一句它叠在谁上面(排序、只跑原版在原插件那页)。 */
export const PluginAddonOf = whenOn<{ addon: AmadeusPlugin }>(({ addon }) => {
  const { t, locale } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  if (!addon.extends?.length) return null
  if (isForsionAddon(addon)) return <div className="hint" data-plugin-addon-of={FORSION_BASE_ID}>{t('addon.builtin.of')}</div>
  if (isAdapterAddon(addon)) {
    // 适配拓展:说它叠在哪两个上面(没装的那个写作者给的名字 / 包名)
    const [x, y] = resolveAddonBases(addon, plugins).map((r) => ({ id: r.base?.id ?? r.ext.id, name: r.base ? pluginDisplayName(r.base, locale) : r.ext.name || r.ext.id }))
    return <div className="hint" data-plugin-addon-of={`${x.id} ${y.id}`}>{t('settings.amadeusPlugins.addons.ofBases', { a: x.name, b: y.name })}</div>
  }
  const base = baseOfAddon(addon, plugins)
  return <div className="hint" data-plugin-addon-of={base?.id ?? addon.extends[0].id}>{t('settings.amadeusPlugins.addons.ofBase', { base: base ? pluginDisplayName(base, locale) : addon.extends[0].id })}</div>
})

/** 原插件卡上那一行「N 个拓展」(同「旧副本」注记那种灰字)。 */
export const PluginAddonsCount = whenOn<{ p: AmadeusPlugin }>(({ p }) => {
  const { t } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  if (p.extends?.length) return null
  const n = addonsOf(p.id, plugins).length
  if (!n) return null
  return (
    <div className="plugin-card-note" data-plugin-addons-count={n}>
      <Layers size={12} strokeWidth={2} aria-hidden />
      <span>{n === 1 ? t('settings.amadeusPlugins.addons.countOne') : t('settings.amadeusPlugins.addons.count', { n })}</span>
    </div>
  )
})

/** 拓展自己的卡上:宿主停住它时一枚小标签(读整体状态:挡下 / 关着时不出,不在等前置、也不是加载失败)。 */
export const PluginAddonHeldBadge = whenOn<{ p: AmadeusPlugin }>(({ p }) => {
  const { t } = useI18n()
  useAddonRevisions()
  usePluginStore((s) => s.plugins)
  usePluginStore((s) => s.disabledIds)
  if (!p.extends?.length) return null
  const { state, sample } = addonStatus(p)
  if (isForsionAddon(p)) {
    const badge = builtinRow(t, p, state)?.badge
    if (badge) return <Badge tone={badge.tone} state={badge.state}>{badge.text}</Badge>
  }
  if (state === 'faulted') return <Badge tone="danger" state="faulted">{t('settings.amadeusPlugins.addons.badge.faulted')}</Badge>
  if (state === 'original-only') return <Badge state="original-only">{t('settings.amadeusPlugins.addons.badge.originalOnly')}</Badge>
  if (state === 'merged') return <Badge state="merged">{t('settings.amadeusPlugins.addons.badge.merged')}</Badge>
  if (state === 'sample-failed') return <Badge tone="warn" state="sample-failed">{t('settings.amadeusPlugins.addons.badge.sampleFailed')}</Badge>
  if (state === 'sample-checking' && sample?.kind === 'checking' && sample.stalled) return <Badge tone="warn" state="sample-stalled">{t('settings.amadeusPlugins.addons.badge.sampleStalled')}</Badge>
  if (state === 'sample-checking') return <Badge state="sample-checking">{t('settings.amadeusPlugins.addons.badge.sampleChecking')}</Badge>
  if (state === 'base-waiting') {
    const w = addonStatus(p).waitingFor?.[0]
    return <Badge state="base-waiting">{t('settings.amadeusPlugins.addons.badge.waiting', { base: w ? w.name || w.id : '' })}</Badge>
  }
  return null
})
