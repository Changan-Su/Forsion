// The plugin host. Holds the plugin registry, the persisted "disabled" preference, the
// runtime active set, and the live contribution registries (slash items / commands /
// themes) that the UI subscribes to. Built-in plugins are registered on init(); external
// (Forsion) plugins are discovered from ~/.forsion/plugins/ and evaluated here.
//
import { holdModeCards, installChatModeRenders, isPluginModeId, parseChatModeRender, releaseModeCards } from '../../views/chatModes'
import { pluginAssetUrl } from '../../../../shared/pluginAssetPath'
import { refreshAccountQuota } from '../../services/accountQuota'
import { hostWorkspaceOpen } from '../../workspaceOpenHost'
import { WORKSPACE_FORMS, type OpenLayer, type OpenOptions, type OpenResult } from '@lcl/engine/workspaceOpen'
import { leaseAccountResponse } from './accountResponse'
import { pushMobileBack } from '../lib/mobileBack'
import { desktopAccount } from './desktopAccount'
import { readEntitlement } from './entitlement'
import { setPluginViewHead, setPluginViewModes } from './pluginViewModes'
import { slideFrom } from './pluginMotion'
import { markPluginSurface, partsInside } from './pluginSurfaces'
import { createChatPartsUi } from './chatPartsUi'
import { captureBridge, captureError, capturePluginElement, checkCaptureArgs, recordPluginElement } from './pluginCapture'
import { registerFont as registerHostFont } from '../../fontPresets'
import { memberAccent } from './memberAccent'
import { registerAppearance, clearPluginAppearance, useAppearance } from '../../appearance/store'

// Trust model: external plugins run with the curated `ctx.app` API (and, like Obsidian,
// full renderer scope). Only install plugins you trust.

import { create } from 'zustand'
import { normalizeWidget } from './widgetFaces'
import { onOpenTarget, openSpaceWithTarget } from './openTargets'
import { toAssetUrl } from '@amadeus-shared/assets'
import { pluginHostPath } from './hostPaths'
import { ownedChannelPatch, pluginRequestPath, type ChannelOwnership, type PluginRequestOptions } from './engineRequest'
import { request as engineJsonRequest, pluginModesGateOpen } from '../../services/backendService'

/** Mini / 浮层的身份:去空白、限长;空 = 没有。 */
const cleanKey = (key: unknown): string | undefined => (typeof key === 'string' ? key.trim().slice(0, 128) || undefined : undefined)
/** 插件给的 layer → 引擎的 layer。只认 dock 四位、desktop(只是 Mini / Floating Panel 换个写法)和 view / space / window
 *  三档浮层;Space 作用域只给当前 Space(不让插件点名别的 Space)。形状不对同步抛,和 ctx.ui.float 一个口径。 */
function pluginLayer(raw: unknown): OpenLayer | undefined {
  if (raw == null) return undefined
  if (typeof raw !== 'object') throw new TypeError('workspace.open layer must be { dock } or { float }')
  const l = raw as Record<string, unknown>
  if ('dock' in l) return { dock: l.dock as 'main' } // 值由引擎的 checkOpenOptions 核
  // pin 只认布尔、没给就不带:缺省各归各(Mini 置顶、Floating Panel 不置顶),不能在这里替插件填成 false
  if (l.float === 'desktop') return typeof l.pin === 'boolean' ? { float: 'desktop', pin: l.pin } : { float: 'desktop' }
  if (l.float === 'view' || l.float === 'space' || l.float === 'window') {
    const anchor = l.anchor as FloatAnchor | undefined // 值由引擎的 checkOpenOptions 核
    return l.float === 'view' ? { float: 'view', host: l.host as HTMLElement, anchor } : { float: l.float, anchor }
  }
  throw new TypeError("workspace.open layer must be { dock }, { float: 'desktop' }, or { float: 'view' | 'space' | 'window' }")
}
/** window.tangu,在没有 window 的环境(vitest node 环境、云端 worker)返回 undefined 而不是抛 ReferenceError。 */
const hostTangu = (): typeof window.tangu => (typeof window !== 'undefined' ? window.tangu : undefined)
/** 这个宿主有没有「自动化规则」这回事:探针给得出后端配置,且宿主没有声明「这里没有本机引擎」。
 *  规则存在引擎的本机档案里(/agent/special/* 只在 hostExec 的引擎上有),手机接的是云端引擎 —— 那边一律答 404。
 *  闸看宿主的**静态声明**(executionCapabilities.host === false),不看 hostExecution():后者在桌面要等配置
 *  读回来才准,插件 setup 时往往还没到。桌面主进程不声明这一项 = 照旧注入。 */
export const automationHost = (): boolean => !!readTangu()?.waitBackend && hostTangu()?.executionCapabilities?.host !== false
/** 本机引擎(经 tanguSeam 的 waitBackend 现取主进程配置;设备页投射时 homeTarget() 是别的机器)。等不到 = null。插件随包模板的界面用。 */
export async function localEngineTarget(timeoutMs: number): Promise<EngineTarget | null> {
  const cfg = (await readTangu()?.waitBackend?.(timeoutMs)) ?? null
  return cfg ? connectionTarget(cfg) : null
}
/** 本机引擎的插件模式闸开没开。改设置、登录模型账号都会重启引擎,正好在那一下问就问不到:隔一会儿再问,不当成关着。
 *  最多等 1 小时(引擎可能起得慢);alive 说插件停了就不问了。 */
async function modesGate(alive: () => boolean): Promise<boolean> {
  const until = Date.now() + 60 * 60_000
  for (let wait = 500; alive(); wait = Math.min(wait * 2, 30_000)) {
    const t = await localEngineTarget(Math.max(0, until - Date.now()))
    if (!t || !alive()) return false
    const open = await pluginModesGateOpen(t)
    if (open !== null) return open
    if (Date.now() + wait > until) return false
    await new Promise((done) => setTimeout(done, wait))
  }
  return false
}
import { noteOf, usePageStore } from '../store/pageStore'
import { subscribeVaultEvents } from './vaultEvents'
import { createPluginFileOps, insideWorkFolder, probeAbsent } from './pluginFileOps'
import { isPluginCreated, markPluginCreated } from './pluginCreated'
import { useUiStore } from '../store/uiStore'
import { setTheme as applyAccent, toggleMode } from '../theme/ThemeManager'
import { amadeus } from '../api'
import { activateXuan, packagedXuan, XUAN_ID } from '../blocks/excalidraw/xuanSource'
import { registerFeed } from './databaseCore'
import { BUILTIN_PLUGINS } from './builtins'
import { getPropertyType, registerPropertyType as registerPropType, unregisterPropertyType as unregisterPropType } from '../blocks/database/propertyTypes'
import { isBuiltinFileType, isOverridableBuiltinType, OVERRIDABLE_BUILTIN_SUFFIXES, pluginTakeoverSuffix } from '@amadeus-shared/builtinTypes'
import { isExternalPluginPath } from './fileOpenWithSystem'
import { claimHostMount, createBlockSurface, mountHostReact } from './blockSurface'
import { addEditorExtension, clearEditorExtensions } from './editorExtensions'
import { registerNoteRenderer, beginNoteRendererReload, settleNoteRendererReload, clearNoteRendererReload } from './noteRenderers'
import { registerNoteBirth, registerTemplateProcessor } from './templateHooks'
import { uiAgentSettings } from './agentSettings'
import { registerPluginSeries, track, unregisterPluginAchievements, useAchievements } from '../../achievements/store'
import { setInboxCard, type PluginInboxCard } from './inboxCards'
import { act } from '../../activity/log'
import { notifyApp } from '../../stores/notificationStore'
import { panelToast } from '../../components/PanelNotice'
import { currentLocale, registerMessages, subscribeLocale, translate } from '../../i18n'
import { isStaleBuildError } from '../../staleBuild'
import { idleAgentStatus, readTangu, type TanguAgentStatus, type TanguSessionTarget, type TanguCompleteRequest, type TanguStartChatResult } from './tanguSeam'
import { registerDeskCompanion, revokeDeskCompanions, type DeskCompanionContribution, type DeskCompanionHandle } from './deskCompanion'
import { registerSummaryCard, revokeSummaryCards, type SummaryCardContribution, type SummaryCardHandle } from './summaryCards'
// ctx.desk 的宿主闸:端判定单源(currentPlatform)+ UI 模式(叶子模块,不经 @lcl/engine barrel)。
import { currentPlatform } from '../../services/agentRunService'
import { UI_MODE } from '@lcl/engine/uiMode'
import { attachTooltip } from '@lcl/engine/hoverSurface'
import { openFloat, FLOAT_ANCHORS, type FloatAnchor, type FloatOptions } from '@lcl/engine/floatLayer'
import { defineMessages, hostListSource, isPluginText, pluginText } from './pluginText'
import { checkPluginIcon, pluginIconElement } from './pluginIcon'
import { pluginListEmpty, setHostListEmpty } from '../../views/hostListEmpty'
import { createDropIndicator, land as landDrop, landCancel, landWhenMoved } from '@lcl/engine/dropIndicator'
import { openPanel, useCommandStore, useSpaceStore, nativeHaptic, nativeHapticAvailable, claimNativeChrome, listFirstNow, nativeChromeInstalled, useWorkspace } from '@lcl/engine'
import { AUTO_WORK_FOLDER_KEY, pluginDisplayName } from './display'
// 自动化播种 / 禁用即关规则:backendService 依赖图干净(http / agentRunService / localInbox,均不引 appStore),
// 可静态 import;cfg 必须经 tanguSeam 探针的 waitBackend 拿(appStore 与本模块有 import 环)。
import { emitAutomationTrigger, getMuseTriggers, listPlugins, patchInboxMessage, pluginAddonsCall, postInboxMessage, registerAutomationTrigger, rescanPlugins, saveMuseTrigger, setPluginEnabled, switchPluginTemplates, unregisterAutomationTrigger } from '../../services/backendService'
import { buildPluginTriggerUpserts, isPluginOwnedRule, normalizeVaultRel } from './pluginAutomation'
import { MUTATE_DB_RETRIES, mutateDbCas, mutateHumanCalendar } from './pluginDb'
import { useDbStore } from '../store/dbStore'
import { HUMAN_CAL } from '../store/humanCalendarIo'
import { createDatabasesApi, createNoteTasksApi, pluginDatabasePath } from './pluginData'
import { loadSyncedPluginData, notePluginDataEdit, notePluginDataUnverifiedWrite, pluginDataSyncOn, pluginSyncSnapshot, pushPluginData, type LocalData } from './pluginDataSync'
import { isJsonText, isPluginDataUnreadable, PluginDataUnreadableError, readLocalPluginData } from './pluginLocalData'
import { attachHost, withHost } from './hostContext'
import type { DeepTrialRequest, DeepTrialRunner } from '../../../../shared/addonDeepSource'
import { runTrialEntry } from '../../sandbox/deepTrial'
import { closeHost, dataFor, hostHandoff, openHost, sitesFor, sourceFor, watchSites, watchVideo } from './hostRuntime'
import { createPluginStorage } from './pluginStorageCtx'
import { createCalendarApi } from './pluginCalendar'
import { registerCalendarSourceOpener } from './calendarSourceOpener'
import { createCalendarEventsApi } from './pluginCalendarEvents'
import { createSpacesApi } from './pluginSpaces'
import { createHomeApi } from './pluginHome'
import { HOST_VIEW_CLAIMS, canClaimHostView } from '../../../../shared/corePlugins'
import { isFadeOnlyChosen, subscribeMotionTheme, systemReducesMotion } from '../../theme/motionTheme'
import { desktopActivityAvailable } from '../../features/runtime'
import { connectFeed, refreshFeed, resetFeed, useFeed, type FeedSource } from '../../stores/activitySource'
import { clearSpaceProgressOf, setSpaceDot, setSpaceProgress } from '../../stores/spaceProgress'
import { getSync, markSyncDecided, refreshSync, resolveNotes, runSyncNow, setSync, startSyncSetup, subscribeSync, syncKindSealed } from '../../services/syncSetup'
import { POPUP_PRIORITY, queuePopup, releasePopupsOf } from '../../stores/popupQueue'
import { closeSpotlight, showSpotlight } from './guideSpotlight'
import { registerGuideTips, requestTip, tipState, unregisterGuideTips } from './guideTips'
import './hostTips' // 宿主自己的上手提示(通话键首次提示等),三端都经 pluginStore 登记
import { invalidatePluginWidget, providePluginWidget, provideWidgetDataFn, revokePluginWidgets } from './pluginWidgets'
import { installWidgetScope } from './widgetScope'
import { watchAccountName } from '../../services/accountName'
import { fetchBingWallpapers } from '../../views/homepageWallpaper'
import { getAggDb } from '../store/dbAggregateStore'
import { kickAutomation } from '../store/automationKick'
import { triggerToUpsert } from '../../views/automation/lib'
import { memberOf, useCalendarConfig } from '../store/calendarConfigStore'
import { pluginDefaultHotkey } from '../../shortcutUsage'
import type {
  AmadeusPlugin,
  CommandContribution,
  EmbedRendererContribution,
  FileCreatorContribution,
  FileTypeContribution,
  PanelContribution,
  PluginAppApi,
  PlatformAccountStatus,
  PluginVaultInfo,
  PluginContext,
  PluginCalendarSourceOpener,
  PluginNetApi,
  PluginSecretsApi,
  PluginTranslationApi,
  PropertyTypeContribution,
  SettingContribution,
  SettingsViewContribution,
  SettingsPageContribution,
  StoreViewContribution,
  ReadinessContribution,
  SlashContribution,
  SelectionActionContribution,
  StatusItemContribution,
  ThemeContribution,
  ToolResultRendererContribution,
  WidgetContribution,
  ToolLabelContribution,
  ViewContribution,
  ListSourceContribution,
  PluginAutomationRule,
  PluginAutomationTrigger,
  TableSpec,
  PluginViewLocation,
} from './types'
import { validateTableSpec } from './tableSpec'
import { clearDevRecords, devConsoleFor, dropDevRecords } from './devRecords'
import { clearHostDenials, noteHostDenial, resetHostDenials, type HostDenialApi, type HostDenialCode } from './hostDenials'
import { pluginExtensionFields } from '@amadeus-shared/pluginSource'
import { addonOverlayKey, EMPTY_INCOMPLETE_PLUGIN_INVENTORY, gatePluginManifest, type ExternalPluginSource } from '@amadeus-shared/ipc'
import { addonAppWrite, addonCommandEntry, addonContextBuilt, addonEngineSync, addonHeld, attachAddonEngine, attachAddonHost } from './addons/host'
import { editDisabled, readDisabledPreference } from './pluginDisabled'
import { commitDeepChange, dropDeepEvidence, planDeepLoads, prepareDeepLoads, type DeepLoad } from './addons/deepRuntime'
import type { DeepChange, DeepCommitResult, DeepSurface } from '../../../../shared/addonDeep'
import { pauseFailedDeep } from './addons/deepCheck'
import { mountedPluginViews } from './addons/view'
import { addonDeepEnabled, addonEngineEnabled, addonPointsEnabled, addonReplaceEnabled } from './addons/flag'
import { capturePointMenu } from './addons/points'
import { createEffectScope, type EffectHandle, type EffectRecord, type EffectScope } from './effectScope'
import { pluginDependencyIndex } from '../../../../shared/pluginAliases'
import { FORSION_BASE_ID, isForsionAddon } from '../../../../shared/builtinAddon'
import { guardBuiltinAddons, hasReservedIdentity } from './addons/builtinBase'
import { dependentsOf, markAddonChains, topoOrder, unmetDependencies, withExtendsDeps, type UnmetDependency } from './pluginDeps'
import { LIST_CAPABILITIES } from './listTree'
import { CHAT_BOX_CAPABILITIES } from '../../../../shared/chatBox'
import { parseInlineMarkdown } from '../../components/chatbox/chatBoxMarkdown'
import { isLoopbackHttpUrl, pluginSurfacePartitionFor } from '../../../../shared/pluginSurface'
import { registerEngineHarness } from './engineHarness'
import { isElectronHost } from '../unified/writeSafety'
import { windowKind } from '../../windowKind'
import { reloadWindow } from '../../reloadWindow'
import {
  FAULT_LIMIT, createInternalsApi, dropInternalsLive, internalsAvailable, markInternalsLive, nextInternalsSourceUrl, setInternalsTrip, takeRawUsage,
} from './pluginInternals'
import { createStageApi } from './stageCtx'
import { createHandoffApi } from './handoff'
import { createMediaApi, mediaError } from './mediaApi'
import { createClipboardApi } from './clipboardCtx'
import { createSitesApi } from './sitesCtx'
import { createFilesApi } from './filesCtx'
import { CHAT_IMAGE_MAX_COUNT, normalizeChatImages } from '../../../../shared/chatHandoff'
import { addRibbonAction } from './ribbonAction'
import { provideFeedbackChannel } from '../../feedbackChannel'
import { provideInboxChannel } from '../../services/inboxChannel'
import { compileDashboardRecipe } from '@amadeus-shared/dashboardRecipe'
import { openWebFloatingPanel } from '../../pluginPanelSeam'
import { announcePluginRuntimeChanged } from '../../pluginRuntimeCheck'
import { connectionTarget, homeTarget, type EngineTarget } from '../../services/engine/targets'
import { sendTelemetry } from '../../telemetrySend'
import { telemetryPluginRef } from '../../telemetryPluginId'
import { unitAuthHeader } from '../../services/unitToken'
import { selectionRunOf } from './selectionRun'
import { chosenEngineKey, ENGINE_ID_RE, engineKey, findTranslationEngine, registerTranslationEngine as hostRegisterEngine, setChosenEngine, subscribeTranslationChoice } from './translationEngines'
import { TRANSLATION_PLUGIN_ID } from '../../selectionActions'

// 宿主自己产出的用户可见文案(插件贡献的文案由插件自己带双语,见 display.ts 的语言解析单点)。
// 命名空间 `pluginhost.*` 是本文件专属,别处不要复用。
registerMessages({
  'pluginhost.workRecovered': {
    zh: '已恢复上次中断的文件写入。请核对其余文件，再决定是否继续。',
    en: 'An interrupted file write was recovered. Check the other files before continuing.',
  },
  'pluginhost.workBlocked': {
    zh: '无法确认上次保存结果。请先另存草稿，再核对工作文件。',
    en: 'Could not confirm the last save. Back up your draft before checking the work files.',
  },
  'pluginhost.previewAccent': { zh: '本页试用主题色 · {name}', en: 'Preview accent in this tab · {name}' },
  'pluginhost.restoreAccent': { zh: '恢复本页原配色 · {name}', en: 'Restore tab colors · {name}' },
  'pluginhost.workFolder.label': { zh: '工作文件夹', en: 'Working folder' },
  'pluginhost.ttsNoModel': { zh: '还没选朗读模型：在「设置 → 模型 → 语音」里选一个', en: 'No read-aloud model yet: pick one in Settings → Models → Voice' },
  'pluginhost.ttsNoModel.action': { zh: '去设置', en: 'Open settings' },
  'pluginhost.workFolder.desc': {
    zh: '本插件替你存笔记的文件夹（相对库根；留空恢复默认 = Plugins/<英文插件 ID>）。插件自己的缓存和草稿不放这里',
    en: 'Folder in your vault where this plugin saves notes for you (relative to the vault root; leave empty to fall back to Plugins/<plugin ID>). The plugin’s own caches and drafts don’t go here',
  },
  'pluginhost.stopNotSaved': {
    zh: '本窗口已停用。这次没保存，重启后会恢复。',
    en: 'Turned off in this window. This change couldn’t be saved and will be undone on restart.',
  },
  'pluginhost.preferenceFailed': { zh: '无法保存插件开关，已保留原来的状态。', en: 'Could not save the plug-in setting. Its previous state is unchanged.' },
  'pluginhost.setupFailed': { zh: '插件「{name}」加载失败', en: 'Plugin "{name}" failed to load' },
  'pluginhost.internalsFaulted.title': { zh: '已停用插件「{name}」', en: 'Turned off "{name}"' },
  'pluginhost.internalsFaulted': {
    zh: '它使用 Forsion 的内部接口，一分钟内连续出错 {count} 次，多半是和这一版 Forsion 不兼容。可以在设置 → 插件里重新启用。',
    en: 'It uses Forsion internals and failed {count} times within a minute, likely because it does not work with this version of Forsion. You can turn it back on in Settings → Plugins.',
  },
  'pluginhost.internalsRawReload': {
    zh: '插件「{name}」直接操作过 Forsion 的内部对象，停用后要重载窗口才完全生效。先保存手上的内容。',
    en: '"{name}" worked on Forsion internals directly. Reload the window for turning it off to fully take effect. Save your work first.',
  },
  'pluginhost.internalsRawReload.action': { zh: '重载窗口', en: 'Reload window' },
  'pluginhost.sampleCreated':{ zh: '已创建示例插件 hello-amadeus', en: 'Created the sample plugin hello-amadeus' },
})

const runningDeep = new Map<string, DeepLoad>()
export const runningDeepPair = (baseId: string) => runningDeep.get(baseId)?.pair
export const runningDeepAddon = (baseId: string) => runningDeep.get(baseId)?.addonId
/** 「用户在某个窗口明确打开了 X」的一次性戳,偏好保存成功后写。别的窗口收到 → 清本窗记着的加载失败(重开 = 重试;
 *  偏好没变、或关了马上又开被合并成没变时也照样到达);主窗再记下欠它内嵌引擎插件的 true。 */
export const PLUGIN_ENABLE_STAMP_KEY = 'amadeus.plugins.enableStamp'
/** 主窗欠这些捆绑包内嵌引擎插件一个 true:宿主自己关掉的(父插件被关 / 在等前置),或用户明确开了捆绑包。
 *  父插件跑起来时**只**补开这些 —— 用户在别处(TUI / CLI)关掉的不在里面,不会被翻回来(Codex 10-02)。只主窗读写。 */
const OWED_KEY = 'amadeus.plugins.bundleEngineOwed'
/** 规则还没停用成功的插件(pendingDisable 的落盘那份):引擎不在时卸载,关掉 App 再开,没这份就没人记得要关,规则一直跑。 */
const RULES_OWED_KEY = 'amadeus.plugins.rulesOwed'
/** 停用时暂停过随包模板实例的插件(下次跑起来要 resume);resume 成了才删。 */
const TEMPLATES_PAUSED_KEY = 'amadeus.plugins.templatesPaused'

/** 外置插件来源:**unit 设备页**(B 端渲染,方案 §11.4 —— 本页就是某台设备曝出来的网页)从该设备的
 *  `unit/plugins` 面拉(相对 base:局域网直连与 server 隧道子路径同一写法);其余环境走
 *  window.amadeus.listPlugins(desktop IPC / web 云桥)。设备页的壳构建与设备端 App 可能不同版本,
 *  按**壳自己的**版本再过一遍门禁 —— 被闸的照常列出(blocked 徽章),绝不静默消失。 */
export async function resolveExternalSources(): Promise<ExternalPluginSource[]> {
  const unitPage = (window as unknown as { __FORSION_UNIT_PAGE__?: unknown }).__FORSION_UNIT_PAGE__
  if (unitPage) {
    const token = (window as unknown as { __FORSION_UNIT_TOKEN__?: string }).__FORSION_UNIT_TOKEN__
    const inventory = (unitPage as { inventory?: { plugins: ExternalPluginSource[] } }).inventory
    const r = inventory ? null : await fetch(new URL('unit/plugins', document.baseURI), { headers: unitAuthHeader(token) })
    if (r && !r.ok) throw new Error(`unit plugins HTTP ${r.status}`)
    const j = (r ? await r.json() : inventory) as { plugins?: ExternalPluginSource[] }
    const { APP_VERSION } = await import('../../changelog')
    // CHANGELOG 顶部允许是 `Unreleased`，兼容门禁只能消费已解析的正式版本。
    // Unit meta 与实际运行包同源，优先采用；桥缺位时才回退 CHANGELOG 真源。
    const myVersion = await window.tangu?.appVersion?.().catch(() => null) || APP_VERSION || '0.0.0'
    return (j.plugins || []).map((src) => {
      const blocked = gatePluginManifest({ apiVersion: src.apiVersion, minAppVersion: src.minAppVersion, extends: src.extends }, myVersion) ?? src.blocked
      return blocked ? { ...src, blocked, code: '' } : src
    })
  }
  return amadeus.listPlugins()
}

interface ExternalInventory { sources: ExternalPluginSource[]; complete: boolean; base?: AmadeusPlugin }

async function readExternalInventory(): Promise<ExternalInventory> {
  try {
    const sources = await resolveExternalSources()
    const inventory = await guardBuiltinAddons(sources, usePluginStore.getState().plugins)
    return { ...inventory, complete: !sources.some((src) => src.inventoryIncomplete) }
  } catch (e) {
    // A completed scan with no usable rows still needs to unload removed plugins. Other IPC errors keep the old list.
    if (e instanceof Error && e.message.endsWith(EMPTY_INCOMPLETE_PLUGIN_INVENTORY)) return { sources: [], complete: false }
    throw e
  }
}

/** registerToolLabel 收进来的样子:工具名统一成去重后的名单。 */
export interface NormalizedToolLabel { tools: string[]; describe: ToolLabelContribution['describe']; revision?: ToolLabelContribution['revision'] }

interface Owned<T> {
  pluginId: string
  item: T
  /** 状态条项专用:本次注册的实例牌(handle 只认牌不认 id)。disable→enable 后旧 handle
   *  持的是旧牌,更新/摘除都打不中新实例(插件在飞的异步任务不会污染重启后的注册)。 */
  token?: object
}

/** 登记进宿主的插件设置页:id 补齐了,alive = 注册它的那一代插件上下文还活着。 */
export interface HostSettingsPage extends Omit<SettingsPageContribution, 'id'> {
  id: string
  alive(): boolean
}

interface PluginState {
  plugins: AmadeusPlugin[]
  /** Persisted preference: ids the user has explicitly turned off (default = enabled). */
  disabledIds: string[]
  /** Runtime: plugins whose setup() has run. */
  activeIds: string[]
  slashItems: Owned<SlashContribution>[]
  /** 选区工具栏「AI ▾」里的插件项(G3-07);结果一律走宿主预览确认。 */
  selectionActions: Owned<SelectionActionContribution>[]
  commands: Owned<CommandContribution>[]
  themes: Owned<ThemeContribution>[]
  panels: Owned<PanelContribution>[]
  statusItems: Owned<StatusItemContribution>[]
  propertyTypes: Owned<PropertyTypeContribution>[]
  settings: Owned<SettingContribution>[]
  settingsViews: Owned<SettingsViewContribution>[]
  /** ctx.registerSettingsPage(2026-11-18):插件设置页的数据描述;宿主在「设置 › 插件设置」里挂、关页 / 停用 / 重载时收。 */
  settingsPages: Owned<HostSettingsPage>[]
  /** 商店左栏里由插件提供的页(ctx.registerStoreView)。 */
  storeViews: Owned<StoreViewContribution>[]
  /** 插件自报的就绪检查(manifest onboarding.requires 的 check 那类)。 */
  readiness: Owned<ReadinessContribution>[]
  views: Owned<ViewContribution>[]
  listSources: Owned<import('./pluginText').HostListSource>[]
  fileTypes: Owned<FileTypeContribution>[]
  embedRenderers: Owned<EmbedRendererContribution>[]
  /** 插件给自己引擎半身的工具挂的原生结果卡片(ctx.registerToolResultRenderer);认领校验在 toolResultCards.ts。 */
  toolResultRenderers: Owned<ToolResultRendererContribution>[]
  /** 插件自绘的组件(ctx.registerWidget,2026-12-19+,小组件进聊天方案 C 第一步):进组件目录、按 tools 声明挂进聊天、可固定。
   *  形状在注册时收紧(normalizeWidget);认领同 toolResultRenderers(toolResultCards.ts)。 */
  widgetFaces: Owned<WidgetContribution>[]
  /** 插件给自己引擎半身的工具写的过程行句子(ctx.registerToolLabel,2026-11-13+);认领同 toolResultRenderers。 */
  toolLabels: Owned<NormalizedToolLabel>[]
  fileCreators: Owned<FileCreatorContribution>[]
  /** 宿主注入的视图打开器(桌面壳=workspace.openView);无工作台的宿主保持 null,ctx.openView 即 no-op。 */
  viewOpener: ((type: string, loc?: PluginViewLocation, params?: Record<string, unknown>) => void) | null
  /** 打开器真能停靠的位置(经 ctx.viewLocations 给插件做 feature-detect);没有打开器 = null。 */
  viewLocations: readonly PluginViewLocation[] | null
  setViewOpener(fn: ((type: string, loc?: PluginViewLocation, params?: Record<string, unknown>) => void) | null, locations?: readonly PluginViewLocation[]): void
  /** 宿主注入的关 / 换视图(桌面壳 = 引擎的 closeViewsOfType / replaceViewsOfType);没有工作台的宿主保持 null。 */
  viewControls: { close(type: string, opts?: { collapse?: boolean }): void; replace(from: string, to: string, params?: Record<string, unknown>): number } | null
  setViewControls(controls: PluginState['viewControls']): void
  disposers: Record<string, (() => void) | undefined>
  initialized: boolean
  /** 注册并按偏好启用一组插件;缺省 = 全部 builtins(独立版);桌面壳传自己的选择性子集。 */
  init(plugins?: AmadeusPlugin[]): void
  /** opts.quiet:调用方自己报了 plugin_lifecycle(带主进程半身的内置包开关),这里不再报。 */
  enable(id: string, opts?: { quiet?: boolean }): boolean
  /** opts.quiet 同上。 */
  disable(id: string, opts?: { quiet?: boolean }): boolean
  toggle(id: string): void
  /** Reconcile another window's persisted preference without replaying user-side automation effects. */
  syncDisabledPreferences(): void
  isActive(id: string): boolean
  loadExternal(): Promise<void>
  reloadExternal(): Promise<void>
  /** 只重载一个外置插件(拆它一个、重读来源、装回它一个);别的插件与它们开着的标签页不动。
   *  Agent 自建 Space 每个周期都可能变,走 reloadExternal 会把所有插件拆装一遍(codex 09-11 勘察)。 */
  /** force = 跳过「源码没变就不拆装」的快路(开发态显式重载用:setup 因瞬时原因抛过错时要能重试,只改了 manifest 的
   *  name / capabilities / events 时旧实例也得换掉)。strict = 来源列表读不出来时**不许装作成功**:当前若是开发副本就先拆掉
   *  (撤权优先于一切 —— 授权已经撤了而实例还握着笔记库权限,界面却报「已卸载」,这是最坏的组合),再把错误抛给调用方。 */
  reloadOne(id: string, opts?: { force?: boolean; strict?: boolean; ifSetup?: AmadeusPlugin['setup'] }): Promise<void>
  /** 最近一次 setup 抛错的信息(按插件 id;成功激活即清)。Agent 自建 Space 的加载失败靠它回写给 agent。 */
  lastSetupError: Record<string, string>
  openPluginsFolder(): void
  scaffoldSample(): Promise<void>
}

/** Recover the historical display-name folder only. New folders always use stable IDs. */
function sanitizeFolderName(name: string, fallback: string): string {
  const clean = (v: string): string => { const s = String(v ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim(); return /^\.+$/.test(s) ? '' : s }
  return clean(name) || clean(fallback) || 'plugin'
}

/** 所有插件产物的总文件夹(2026-10-14 用户定:插件不再各自在库根建一个文件夹,库根只多这一项)。
 *  ⚠️名字固定、不跟界面语言:按语言取名的话切一次语言,数据就裂成「插件/」和「Plugins/」两处。
 *  只管缺省值;旧版数据由插件通过 migrateWorkFolder 校验 schema 后执行一次升级迁移(2026-10-21 用户定)。 */
const PLUGINS_ROOT = 'Plugins'
// Identity is already validated by the external loader. Encode invalid internal/test IDs
// rather than stripping characters and making two plugins share a directory.
const defaultWorkFolder = (pluginId: string): string => {
  const id = /^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId) ? pluginId
    : `_plugin-${Array.from(pluginId).map(c => c.codePointAt(0)!.toString(16)).join('-') || 'unknown'}`
  return `${PLUGINS_ROOT}/${id}`
}

function configuredWorkFolder(pluginId: string): string | null {
  // The member mount is fixed by the grant. Leave the desktop preference untouched.
  if (amadeus?.memberPluginFiles?.(pluginId)) return defaultWorkFolder(pluginId)
  let path = ''
  try { path = (localStorage.getItem(`plugin.${pluginId}.workFolder`) || '').trim().replace(/^\/+|\/+$/g, '') } catch { /* no custom setting */ }
  return path && !path.split('/').some(part => !part.trim() || part === '.' || part === '..') ? path : null
}

/** 一个生效 id 的工作文件夹(相对库根),与 ctx.app.workFolder({ preferId: true }) 同口径:用户自定义的优先,否则 `Plugins/<id>`。
 *  内容拓展(商店的 `market-<条目 id>`,C7)放文件就按它取 —— 不按显示名、不手拼路径。 */
export function pluginWorkFolder(pluginId: string): string {
  return configuredWorkFolder(pluginId) ?? defaultWorkFolder(pluginId)
}

/** Use the actual plugin catalog and ownership ledger. Users may keep ordinary notes alongside plugin folders. */
export function pluginNoteOwnership(root: string): (path: string) => boolean {
  const plugins = usePluginStore.getState().plugins
  const folders = new Set<string>()
  for (const { id, name } of plugins) {
    const custom = configuredWorkFolder(id)
    if (custom) folders.add(custom)
    else {
      folders.add(defaultWorkFolder(id))
      folders.add(`${PLUGINS_ROOT}/${sanitizeFolderName(name, id)}`)
    }
  }
  return raw => {
    const path = raw.replace(/\\/g, '/')
    for (const folder of folders) if (insideWorkFolder(path, folder)) return true
    return !!matchFileType(path) || plugins.some(plugin => isPluginCreated(plugin.id, path, root))
  }
}

/** 卸载确认框用(10-28 手动卸载规范):这个插件在库里的工作文件夹(相对库根),与 ctx.app.workFolder() 同口径 ——
 *  用户自定义的优先,否则旧的显示名文件夹或按 id 的缺省;库里没有这个文件夹 → null(确认框就不列那一行)。 */
export function pluginVaultFolder(pluginId: string, name: string): string | null {
  const custom = configuredWorkFolder(pluginId)
  const { folders } = usePageStore.getState()
  return (custom ? [custom] : [`${PLUGINS_ROOT}/${sanitizeFolderName(name, pluginId)}`, defaultWorkFolder(pluginId)]).find((f) => folders.includes(f)) ?? null
}

/** 卸载时插件存在 localStorage 里的偏好(`plugin.<id>.*` + 同步状态与开关)的快照,交给回收站、恢复时原样写回;卸载成功后再 dropPluginPrefs 摘掉。 */
export function pluginPrefs(pluginId: string): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(`plugin.${pluginId}.`)) out[k] = localStorage.getItem(k) ?? ''
    }
  } catch { /* 存储不可用:没有可摘的 */ }
  return { ...out, ...pluginSyncSnapshot(pluginId) }
}
export function dropPluginPrefs(prefs: Record<string, string>): void {
  for (const k of Object.keys(prefs)) try { localStorage.removeItem(k) } catch { /* ignore */ }
}

/** 宿主自动塞进每个启用插件的「工作文件夹」设置行(见 enable())。文案在 enable() 那一刻求值,
 *  切语言后由文件末尾的订阅就地重刷 —— 认的是**对象身份**(下面这个 WeakSet)而不是 key:
 *  插件可以用同 key registerSetting 顶掉这一行(见 registerSetting 的去重),按 key 重刷会把
 *  插件自己写的文案抹成宿主的。 */
const autoWorkFolderRows = new WeakSet<SettingContribution>()
function workFolderSetting(pluginId: string): SettingContribution {
  return relabelWorkFolder({
    key: AUTO_WORK_FOLDER_KEY,
    type: 'text',
    default: defaultWorkFolder(pluginId),
    label: '',
  })
}
/** 换一份当前语言的文案(key/default 原样带过);新对象照样登记进 WeakSet,下次切语言还认得。 */
function relabelWorkFolder(prev: SettingContribution): SettingContribution {
  const item: SettingContribution = {
    ...prev,
    label: translate('pluginhost.workFolder.label'),
    description: translate('pluginhost.workFolder.desc'),
  }
  autoWorkFolderRows.add(item)
  return item
}

/** 路径归一:主进程在 Windows 上用 `path.relative()` 返回 `\` 分隔 —— 平台差异不许传给第三方插件
 *  (仓库自己为此打过补丁,见 amadeus/lib/fd.ts)。 */
const toSlash = (p: string): string => String(p ?? '').replace(/\\/g, '/')

/** 枚举是**整库递归扫盘 + 排序 + 跨进程传输**,「插件自己分页」减不掉这份成本(codex 评审指出)。
 *  多个插件在同一屏内反复要清单是常态,这里做 single-flight + 1.5s 短缓存:并发合成一次调用,
 *  刚拿到的结果短时间内复用。缓存**不跨库**:pageStore 的 vaultRoot 变了立刻作废。 */
const listCache: Record<'pages' | 'files', { at: number; root: string; p: Promise<string[]> } | undefined> = {
  pages: undefined,
  files: undefined,
}
function listCached(kind: 'pages' | 'files'): Promise<string[]> {
  const fn = kind === 'pages' ? amadeus?.listPages : amadeus?.listFiles
  if (!fn) return Promise.resolve([])
  const root = usePageStore.getState().vaultRoot || ''
  const hit = listCache[kind]
  if (hit && hit.root === root && Date.now() - hit.at < 1500) return hit.p
  const p = Promise.resolve(fn.call(amadeus))
    .then((xs) => (xs || []).map(toSlash))
    .catch(() => []) // 没有活动库时主进程 requireRoot() 会抛 —— 统一成空数组
  listCache[kind] = { at: Date.now(), root, p }
  return p
}
/** ctx.ui.mountBoard 的视口:三个有限数,zoom 为正。 */
const isBoardViewport = (v: unknown): v is import('./types').PluginBoardViewport => {
  const o = v as { scrollX?: unknown; scrollY?: unknown; zoom?: unknown } | null
  return !!o && Number.isFinite(o.scrollX) && Number.isFinite(o.scrollY) && Number.isFinite(o.zoom) && (o.zoom as number) > 0
}

/** ctx.ui.mountSettingsPage 的描述:groups 是数组,或者 state 是对象(整页状态)。单个条目只认对象,出错的画不出来不崩。 */
const checkSettingsSchema = (s: unknown): void => {
  const o = s as { groups?: unknown; state?: unknown } | null
  if (!o || typeof o !== 'object' || (o.groups != null && !Array.isArray(o.groups)) || (o.state != null && typeof o.state !== 'object') || (o.groups == null && o.state == null)) {
    throw new TypeError('mountSettingsPage needs { groups: [...] } or { state }')
  }
}
const checkSettingsItem = (it: unknown): void => {
  if (!it || typeof it !== 'object' || typeof (it as { type?: unknown }).type !== 'string') throw new TypeError('mountSettingsItem needs an item with a type')
}

/** 插件经 ctx.app 写盘**落定之后**作废清单缓存(两种都清:writeFile / writeBytes 也能写 .md)。
 *  必须在写完之后清:写之前清的话,写的途中进来的 listFiles 会把写前清单再缓存 1.5s ——
 *  Live3D 导入完立刻重扫,拿到的正是拷贝前的清单,新模型不显示(2026-09-19 评审)。 */
const dropListCache = (): void => {
  listCache.files = undefined
  listCache.pages = undefined
}

// ── ctx.app.watchFile 的分发器(2026-08-15)。主进程一条广播(非 .md/.db 文件的外部内容改动),
//    渲染端按路径分给订阅者。**接线是懒的**:第一个订阅者出现才挂 IPC 监听,最后一个走了就摘掉 ——
//    没人用这条能力时不留常驻监听。
const fileWatchers = new Map<string, Set<() => void>>()
let fileWatchOff: (() => void) | null = null
/** 路径归一到与 readFile 同一形态(vault 相对、`/` 分隔、无前导斜杠);大小写按平台原样不动。 */
const normRel = (p: unknown): string => toSlash(String(p ?? '')).replace(/^\/+/, '')

function watchVaultFile(rel: string, cb: () => void): () => void {
  const key = normRel(rel)
  if (!key || typeof cb !== 'function') return () => {}
  if (!fileWatchOff) {
    fileWatchOff = amadeus?.onFileExternalChange?.((changed) => {
      for (const fn of Array.from(fileWatchers.get(normRel(changed)) ?? [])) {
        try { fn() } catch (e) { console.error('[amadeus] watchFile 回调抛错', e) }
      }
    }) ?? null
  }
  let bucket = fileWatchers.get(key)
  if (!bucket) fileWatchers.set(key, (bucket = new Set()))
  bucket.add(cb)
  return () => {
    const b = fileWatchers.get(key)
    if (!b) return
    b.delete(cb)
    if (!b.size) fileWatchers.delete(key)
    if (!fileWatchers.size && fileWatchOff) {
      fileWatchOff()
      fileWatchOff = null
    }
  }
}

/** 每个插件一份 app API。块表面是**可吊销**的(见 blockSurface.tsx 的信任边界说明):
 *  teardown 时调 revoke,插件开的订阅/挂的 React root 一并收掉,之后它在飞的异步任务也改不动用户文件。 */
/** ctx.app.showResetCardCeremony 的落点:应用层(bootstrapEngine)登记。不走窗口事件 —— 插件与宿主同一个渲染进程,
 *  公开事件谁都能派发,首方判断就被绕过了(Codex 评审 P1)。 */
type ResetCardCeremonyArg = Parameters<NonNullable<PluginAppApi['showResetCardCeremony']>>[0]
let resetCardCeremonyHandler: ((r: ResetCardCeremonyArg) => void) | null = null
let popupSeq = 0 // ctx.app.queuePopup 的号:插件 id + 自增,停用时按前缀收
export function setResetCardCeremonyHandler(fn: ((r: ResetCardCeremonyArg) => void) | null): void { resetCardCeremonyHandler = fn }

function syncSeam(pluginId: string, ok: () => boolean): NonNullable<PluginAppApi['sync']> {
  // 能开同步、挪文件:只给随包的 Forsion Extend(蓬洲云「同步」页),别的首方包也不给
  const firstParty = (): boolean => pluginId === 'forsion-extend' && !!usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked
  const deny = { ok: false, error: 'first-party only' }
  return {
    get: () => { if (!firstParty()) return null; startSyncSetup(); return getSync() },
    subscribe: (cb) => { if (!firstParty()) return () => {}; startSyncSetup(); return subscribeSync(cb) },
    refresh: async () => { if (firstParty()) await refreshSync() },
    // 在同步页里动过开关 / 回答过合并问题 = 点过头了,首登卡片不再弹。
    // 封着的那类(暂不同步,snapshot.sealed)set 是空操作:回 ok、什么都不写,「点过了」也不记
    set: async (kind, on) => (ok() && firstParty() && (kind === 'notes' || kind === 'agents' || kind === 'plugins')
      ? (syncKindSealed(kind) ? setSync(kind, !!on) : setSync(kind, !!on).finally(markSyncDecided)) : deny),
    resolveNotes: async (choice) => (ok() && firstParty() && (choice === 'merge' || choice === 'cloud' || choice === 'skip')
      ? resolveNotes(choice, translate('sync.backupFolder')).finally(markSyncDecided) : deny),
    runNow: async () => { if (ok() && firstParty()) await runSyncNow() },
  }
}

function makeAppApi(pluginId: string, getName: () => string): { api: PluginAppApi; revokeSurface: () => void } {
  const compatibleFolders = new Map<string, string>()
  const surface = createBlockSurface(pluginId)
  // 块表面有 alive 闸,ctx.app 的**直通副作用面**(写盘/换页/开文件)此前没有 —— 插件禁用后残留的
  // setTimeout / 在飞 promise 照样能 writeFile 落盘,与 teardown 注释「收完 API 整体变哑」直接矛盾
  // (评审 P1,2026-08-14)。同款纪律补齐:吊销后副作用方法变 no-op 并说一声。
  let alive = true
  const ok = (): boolean => {
    if (!alive) console.warn(`[amadeus] 插件 ${pluginId} 已停用,ctx.app 副作用调用被忽略`)
    return alive
  }
  // 文件订阅与语言订阅同一条纪律:插件自己能退订,但最终责任人是宿主 —— 停用时统一收掉,
  // 否则被禁用的插件还在被外部改动唤醒(它的回调里往往就是一次 readFile + 重建内部状态)。
  const fileUnsubs = new Set<() => void>()
  const ribbonActions = new Set<() => void>()
  // 等主进程的调用(pickFolder 的对话框、vaults 的清单):插件一停用就立刻 reject plugin-disposed,之后到的结果 / 报错一律丢掉
  // (对话框关不掉,用户再选也不交给已停用的插件)。
  const disposeWaiters = new Set<() => void>()
  const untilDisposed = <T,>(work: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const gone = (): void => reject(new Error('plugin-disposed'))
    if (!alive) { gone(); return }
    disposeWaiters.add(gone)
    work.then(
      (v) => { disposeWaiters.delete(gone); if (alive) resolve(v); else gone() },
      (e) => { disposeWaiters.delete(gone); if (alive) reject(e); else gone() },
    )
  })
  // createFolder / stat / renamePath / movePath(2026-11-16,pluginFileOps.ts):改名挪动走文件树的链,源不归这个插件时先问用户。
  const fileOps = createPluginFileOps({
    pluginId, getName, alive: () => alive, workFolder: () => api.workFolder(), dropListCache,
    fileTypeExt: (p) => { const n = p.toLowerCase(); return matchFileType(p)?.extensions.find((e) => n.endsWith(e.toLowerCase())) ?? null },
  })
  // 写落到原本不存在的路径 = 这个插件这一程建的(pluginCreated 账本,renamePath / movePath 的边界)。
  // 探测先于写同步发出,写完才记账;探测本身从不 reject,也不挡写。
  const onlineVault = (): boolean => !!usePageStore.getState().vaultRoot?.startsWith('cloud://')
  /** 文档条件提交那一组(2026-12-19)的统一入口:停用后 / 在线智库上一律 reject(不像 writeBytes 静默 resolve —— 调用方会把
   *  「没写」当「写好了」);桥在切库途中同步抛的 vault-scope-changed 也变成 reject。 */
  const docCall = <T>(fn: () => Promise<T>): Promise<T> => {
    if (!ok()) return Promise.reject(new Error('plugin disabled'))
    if (onlineVault()) return Promise.reject(new Error('Not available on an online vault'))
    try { return Promise.resolve(fn()) } catch (e) { return Promise.reject(e) }
  }
  const noteCreated = async (p: string, fresh: Promise<boolean>, root: string | null): Promise<void> => {
    if ((await fresh) && root && usePageStore.getState().vaultRoot === root) markPluginCreated(pluginId, p, root)
  }
  // 开发副本往库里写「像插件数据」的东西时提示一次(2026-11-26 插件数据目录方案):点开头的路径(索引 / 缓存的老藏法),
  // 或单个超过 5 MB、又不是笔记的文件。只在开发副本、只打控制台,不拦;正式安装的插件不提示。
  let warnedVaultData = false
  const devVaultDataHint = (p: string, size: number): void => {
    if (warnedVaultData || !usePluginStore.getState().plugins.find((x) => x.id === pluginId)?.dev) return
    const path = String(p ?? '').replace(/\\/g, '/')
    const dotted = path.split('/').some((seg) => seg.startsWith('.') && seg !== '.' && seg !== '..')
    const bigNonNote = size > 5 * 1024 * 1024 && !/\.(md|db)$/i.test(path)
    if (!dotted && !bigNonNote) return
    warnedVaultData = true
    console.warn(`[amadeus] 插件 ${pluginId} 往智库里写了 ${path}:这像插件自己的数据(${dotted ? '点开头的隐藏文件' : '超过 5 MB 的非笔记文件'})。`
      + 'Plugin data (caches, drafts, indexes, renders) belongs in ctx.storage, outside the vault; keep only notes for the user in ctx.app.workFolder().')
  }
  const files = amadeus?.memberPluginFiles?.(pluginId, completed => {
    if (ok()) useUiStore.getState().notify(translate(completed ? 'pluginhost.workRecovered' : 'pluginhost.workBlocked'))
  })
  const api: PluginAppApi = {
    get vaultKind() { return usePageStore.getState().vaultRoot?.startsWith('cloud://') ? 'online' : 'local' },
    // 两条路由通用(v4 不设 activePage;正文也不进 store —— 一律取块表面那份统一派生,别再各写各的)。
    getActivePage: () => noteOf(usePageStore.getState()),
    getActivePageText: () => surface.api.getPage().text,
    loadPage: (p) => {
      if (!ok()) return
      if (!isPagePipelinePath(String(p ?? ''))) {
        console.warn(`[plugin:${pluginId}] ctx.app.loadPage(${String(p)}) 被拒:只有 .md 笔记能进笔记管线(二进制文件用 readBytes / writeBytes)`)
        return
      }
      void usePageStore.getState().loadPage(p)
    },
    createPage: () => { if (ok()) void usePageStore.getState().createPage() },
    toggleMode: () => void toggleMode(),
    setTheme: (t) => applyAccent(t),
    openSearch: () => useUiStore.getState().setPalette('search'),
    // 插件层不依赖应用层 store:发窗口事件,应用层(bootstrapEngine)接住转给 openSettings
    openPluginSettings: () => api.openSettings?.(`fplugin:${pluginId}`),
    openSettings: (target) => { if (ok() && typeof target === 'string' && target) window.dispatchEvent(new CustomEvent('forsion:open-settings', { detail: target })) },
    ...(pluginId === 'forsion-extend' && usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked ? {
      usageChats: async (keys: readonly string[]) => {
        if (!ok() || !Array.isArray(keys) || keys.length > 100 || keys.some((key) => !/^[0-9a-f]{64}$/.test(key))) return []
        const matches = await readTangu()?.usageChats?.(keys) ?? []
        return ok() ? matches : []
      },
    } : {}),
    // 应用层登记的处理函数弹用卡动画。只认首方内置包,别的插件不能拿假数字弹「额度已恢复」
    showResetCardCeremony: (result) => {
      if (!ok() || !result || typeof result !== 'object') return
      if (!usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return
      resetCardCeremonyHandler?.(result)
    },
    // 插件用完卡后让宿主重读额度(不收参数:插件写不了额度状态,只能触发重读,防覆盖的修订号照常生效)。同样只认首方内置包
    accountQuotaChanged: () => {
      if (!ok()) return
      if (!usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return
      void refreshAccountQuota()
    },
    openSwitcher: () => useUiStore.getState().setPalette('switch'),
    ...surface.api, // 真块表面(mountBlocks/getPage/…):内置与外置插件同一份能力,见 blockSurface.tsx
    notify: (m) => useUiStore.getState().notify(m),
    readFile: (p) => files ? files.read(p) : amadeus.readTextFile(p),
    assetUrl: (p) => toAssetUrl(p),
    hostPath: (p) => api.vaultKind === 'online' ? null : pluginHostPath(usePageStore.getState().vaultRoot, p, { executionCapabilities: { host: readTangu()?.hostExecution?.() ?? hostTangu()?.executionCapabilities?.host ?? false } }),
    // 插件契约是 Promise<void>:不带 base 的写宿主本就只回 void,这里显式抹平(CAS 结果类型不外泄给插件)。
    writeFile: addonAppWrite(pluginId, (p: string, text: string): Promise<void> => { // 插件拓展「写文件」那一路(addons/,关着原样返回)
      if (!ok()) return Promise.resolve()
      devVaultDataHint(p, String(text ?? '').length)
      const fresh = probeAbsent(p), root = usePageStore.getState().vaultRoot
      const save = files ? files.write(p, text, false) : amadeus.writeTextFile(p, text)
      return save.then(() => noteCreated(p, fresh, root)).finally(dropListCache)
    }),
    ...(files || amadeus?.scopedTextWrites ? {
      writeFileScoped: addonAppWrite(pluginId, async (p: string, text: string, expectedRoot: string, options?: { create?: boolean }): Promise<boolean> => {
        if (!ok() || usePageStore.getState().vaultRoot !== expectedRoot) throw new Error('Vault changed before plugin save')
        const fresh = options?.create === true ? Promise.resolve(true) : probeAbsent(p) // 同主进程:只认 create === true 为仅新建
        if (files) {
          const saved = await files.write(p, text, options?.create === true).finally(dropListCache)
          if (saved) await noteCreated(p, fresh, expectedRoot)
          return saved
        }
        const result = await amadeus.writeTextFile(p, text, { ...options, expectedRoot }).finally(dropListCache)
        if (result?.ok !== false) await noteCreated(p, fresh, expectedRoot)
        return result?.ok !== false
      }),
    } : {}),
    ...(amadeus?.migrateWorkFolder ? {
      migrateWorkFolder: async (request: import('@amadeus-shared/ipc').WorkFolderMigration) => {
        if (!ok() || usePageStore.getState().vaultRoot !== request.expectedRoot) throw new Error('Vault changed before migration')
        let custom = ''
        try { custom = localStorage.getItem(`plugin.${pluginId}.workFolder`) || '' } catch { /* unavailable settings must not authorize migration */ throw new Error('Working folder settings unavailable') }
        const previousDefault = `${PLUGINS_ROOT}/${sanitizeFolderName(getName(), pluginId)}`
        const predecessorQuery = !request.plan && request.target === previousDefault
        if (custom || (request.target !== defaultWorkFolder(pluginId) && !predecessorQuery)) throw new Error('Automatic migration requires the default working folder')
        return amadeus.migrateWorkFolder!({ ...request, id: `${pluginId}-${request.id}` }).finally(dropListCache)
      },
    } : {}),
    // 二进制读写(2026-09-19):路径口径与 writeFile 相同 —— 原样透传,越界由主进程 resolveInVault 钳死。
    // 桥缺席时整条方法不挂(同 watchFile 纪律)。⚠️saveVaultBytes 不记自写账本:同路径 watchFile 会收到回声。
    ...(amadeus?.saveVaultBytes
      ? {
          writeBytes: (p: string, b: Uint8Array | ArrayBuffer): Promise<void> => {
            if (!ok()) return Promise.resolve()
            // 任何 TypedArray / DataView 按字节视图取(new Uint8Array(float32Arr) 会逐元素截断成 0-255,静默写坏);
            // 既不是视图也不是 ArrayBuffer(传了字符串之类)→ 拒,别写出一个 0 字节文件。
            const view = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
              : b instanceof ArrayBuffer ? new Uint8Array(b) : null
            if (!view) return Promise.reject(new TypeError('writeBytes expects a Uint8Array or ArrayBuffer'))
            devVaultDataHint(p, view.byteLength)
            // 子视图(subarray)过 IPC 会把**整块**底层 buffer 结构化克隆过去 → 只拷自己那一段。
            const fresh = probeAbsent(p), root = usePageStore.getState().vaultRoot
            return amadeus.saveVaultBytes(p, view.byteLength === view.buffer.byteLength ? view : view.slice())
              .then(() => noteCreated(p, fresh, root)).finally(dropListCache)
          },
        }
      : {}),
    ...(amadeus?.readVaultBytes
      ? {
          readBytes: async (p: string): Promise<Uint8Array | null> => {
            // 与 readFile 同口径:不存在 / 越界 / 没有活动库一律 null,不抛。
            try { return (await amadeus.readVaultBytes(p)) ?? null } catch { return null }
          },
        }
      : {}),
    // 写原文件的条件提交(2026-12-19,文档插件第 2 期前置;主进程 fs/docCommit)。只在桌面桥有 docCommit 时挂 ——
    // 旧宿主 / 网页 / 手机没有路径锁,**绝不**拿 writeBytes 盲写顶替(那样「版本不符就不写」的承诺就是假的)。
    // 停用后调用一律 reject,不像 writeBytes 那样静默 resolve:调用方会把「没写」当成「写好了」。
    ...(amadeus?.docCommit
      ? {
          commitBytes: (p: string, b: Uint8Array | ArrayBuffer, options: { expected: string | null; docId?: string }) => docCall(() => {
            const view = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
              : b instanceof ArrayBuffer ? new Uint8Array(b) : null
            if (!view) throw new TypeError('commitBytes expects a Uint8Array or ArrayBuffer')
            const expected = options?.expected
            if (expected !== null && typeof expected !== 'string') throw new TypeError('commitBytes needs { expected }: the version you read, or null for a new file')
            const root = usePageStore.getState().vaultRoot
            const docId = typeof options?.docId === 'string' ? options.docId : undefined
            return amadeus.docCommit!(p, view.byteLength === view.buffer.byteLength ? view : view.slice(), { expected, ...(root ? { root } : {}), ...(docId ? { docId } : {}) })
              .then((r) => {
                // 只认主进程这次独占新建的结果记「本插件建的」,不用写前的不在场探测(那会把别人放进来的同字节文件也记成自己的)。
                if (r.ok && r.created && root && usePageStore.getState().vaultRoot === root) markPluginCreated(pluginId, p, root)
                return r
              })
              .finally(dropListCache)
          }),
        }
      : {}),
    // 在线智库(cloud://)也挂着同一个桌面桥,但主进程的库不是它:读写都不许落到本机那个库上。
    ...(amadeus?.docRead ? { readVersioned: (p: string) => (onlineVault() ? Promise.resolve({ ok: false as const, reason: 'unsupported' as const }) : docCall(() => amadeus.docRead!(p))) } : {}),
    ...(amadeus?.docId ? { documentId: (p: string) => docCall(() => amadeus.docId!(p)) } : {}),
    ...(amadeus?.docVersions ? { listVersions: (p: string) => docCall(() => amadeus.docVersions!(p)) } : {}),
    ...(amadeus?.docReadVersion ? { readVersion: (p: string, id: string) => docCall(() => amadeus.docReadVersion!(p, id)) } : {}),
    mutateDb: async (p, fn) => {
      if (!ok()) return { ok: false, error: 'plugin disabled' }
      const personal = p === HUMAN_CAL
      const caps = usePluginStore.getState().plugins.find((plugin) => plugin.id === pluginId)?.capabilities
      if (personal && !(caps?.includes('calendar') && caps.includes('databases'))) return { ok: false, error: 'personal calendar requires calendar and databases capabilities' }
      // 手机切库时代理对象不变。首次挂载前库根为空，挂载后按库根和在线账号核对。
      const initial = usePageStore.getState()
      let root = initial.vaultRoot
      let account = initial.onlineVault?.account
      const sameVault = () => {
        const current = usePageStore.getState()
        if (root === null) {
          root = current.vaultRoot
          account = current.onlineVault?.account
        }
        return root === current.vaultRoot && account === current.onlineVault?.account
      }
      const r = personal
        ? await mutateHumanCalendar(fn, () => alive)
        : await mutateDbCas(amadeus, p, fn, MUTATE_DB_RETRIES, () => alive, sameVault)
      if (r.ok) {
        void useDbStore.getState().reloadByPath(personal ? HUMAN_CAL : normalizeVaultRel(p)).catch(() => {})
        kickAutomation()
      }
      return r
    },
    // 桥缺席(web/移动端/台架)时**整条方法不挂** —— 挂一个永不触发的空壳会让插件的
    // `if (ctx.app.watchFile) …else 轮询` 走错分支,配置改了永远热重载不了。
    ...(amadeus?.onFileExternalChange
      ? {
          watchFile: (p: string, cb: () => void): (() => void) => {
            if (!alive) return () => {}
            const off = watchVaultFile(p, cb)
            const wrapped = (): void => { off(); fileUnsubs.delete(wrapped) }
            fileUnsubs.add(wrapped)
            return wrapped
          },
        }
      : {}),
    // 库级文件事件:三端都挂(底座是 pageStore 清单 + 改名广播 + 外部改动广播,哪路缺位就少那一类),停用时同 watchFile 收掉。
    // 登录名(10-18,主页插件化 S5):和内置主页的问候同一份读法;退订跟着插件的文件事件那一组一起收
    watchAccountName: (cb) => {
      if (!alive || typeof cb !== 'function') return () => {}
      const off = watchAccountName((name) => { if (alive) cb(name) })
      const wrapped = (): void => { off(); fileUnsubs.delete(wrapped) }
      fileUnsubs.add(wrapped)
      return wrapped
    },
    // 动效偏好(11-09,主页插件化 H9):和宿主界面同一个判据(motionTheme 的 reducedMotion 口径);退订同上一组收
    motion: () => ({ reduce: isFadeOnlyChosen() || systemReducesMotion(), fadeOnly: isFadeOnlyChosen() }),
    subscribeMotion: (cb) => {
      if (!alive || typeof cb !== 'function') return () => {}
      const off = subscribeMotionTheme(() => { if (alive) cb() })
      const wrapped = (): void => { off(); fileUnsubs.delete(wrapped) }
      fileUnsubs.add(wrapped)
      return wrapped
    },
    onVaultEvent: (cb) => {
      if (!alive) return () => {}
      const off = subscribeVaultEvents(cb)
      const wrapped = (): void => { off(); fileUnsubs.delete(wrapped) }
      fileUnsubs.add(wrapped)
      return wrapped
    },
    // 平台账号(electron/platformAccounts.ts):桥缺席(web / 手机 / 台架)= undefined,插件据此隐藏入口。
    // 插件 ID 由宿主填,插件传不了别人的;读登录信息的授权框在主进程弹。
    platformAccounts: (() => {
      const bridge = hostTangu()?.platformAccounts
      if (!bridge) return undefined
      const st = (v: unknown): PlatformAccountStatus => {
        const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
        const state = o.state === 'connected' || o.state === 'expired' || o.state === 'invalid' ? o.state : 'none'
        return { platform: String(o.platform ?? ''), state, ...(typeof o.name === 'string' ? { name: o.name } : {}), ...(typeof o.expiresAt === 'number' ? { expiresAt: o.expiresAt } : {}) }
      }
      const gone = (): Error => new Error('plugin-disposed')
      return {
        platforms: () => ['bilibili'],
        status: async (platform) => { if (!ok()) throw gone(); return st(await bridge.status(platform)) },
        connect: async (platform) => { if (!ok()) throw gone(); return st(await bridge.connect(platform, pluginId, getName())) },
        pasteCookie: async (platform, text) => { if (!ok()) throw gone(); return st(await bridge.paste(platform, pluginId, String(text ?? ''))) },
        disconnect: async (platform) => { if (!ok()) throw gone(); return st(await bridge.disconnect(platform)) },
        cookie: async (platform) => { if (!ok()) return null; return (await bridge.cookie(platform, pluginId, getName())) ?? null },
      }
    })(),
    // New defaults use stable ASCII identity; existing display-name folders stay readable
    // until the plugin opts into schema-aware migration. Never persist this as a user override.
    workFolder: (options) => {
      const custom = configuredWorkFolder(pluginId)
      if (custom) return custom
      const legacy = `${PLUGINS_ROOT}/${sanitizeFolderName(getName(), pluginId)}`
      const canonical = defaultWorkFolder(pluginId)
      const { vaultRoot, folders } = usePageStore.getState()
      if (options?.preferId || !vaultRoot) return canonical
      if (!compatibleFolders.has(vaultRoot)) compatibleFolders.set(vaultRoot, folders.includes(legacy) ? legacy : canonical)
      return compatibleFolders.get(vaultRoot)!
    },
    // 打开文件类型视图在 amadeusNav(它引 pluginStore 的 matchFileType)→ 动态 import 破静态环。
    openFile: (p) => {
      if (!ok()) return
      const personal = p === HUMAN_CAL
      const caps = usePluginStore.getState().plugins.find((plugin) => plugin.id === pluginId)?.capabilities
      if (personal && !(caps?.includes('calendar') && caps.includes('databases'))) return
      void import('../../amadeusNav').then((m) => { if (ok()) personal ? m.openDb(HUMAN_CAL) : m.openFile(p) })
    },
    // 裸 Markdown 必须显式走 Amadeus editor,不能借 openFile(后者对未认领后缀会交给系统默认程序)。
    // reuseKey 让插件 Space 能稳定更新自己声明的文档伴随栏,activate:false 不抢回源视图焦点。
    // 非笔记路径(PDF / 图片 / 白板…)不进笔记编辑器:交给 openFile 按类型开对的视图(同 isPagePipelinePath)。
    // heading(10-17):开完再滚到那个标题(与 [[笔记#标题]] / 聊天引用条同一套 revealHeadingWhenReady,找不到就只开笔记)。
    // preview(12-19):先进链接预览栈(同正文 [[笔记#标题]]),跟随用户的「链接预览」开关;开不了(开关关着 / Mini 小窗;手机单栏也挂了预览层,同正文链接)、
    // 或同时要 reuseKey / newTab / activate:false(这些都是整页落点)→ 照旧整页开。⌘ 点由插件改传 newTab。
    openNote: (p, options) => {
      if (!ok()) return
      const heading = typeof options?.heading === 'string' ? options.heading.trim() : ''
      void import('../../amadeusNav').then(async (m) => {
        if (!isPagePipelinePath(String(p ?? ''))) { m.openFile(p); return }
        if (options?.preview === true && !options.reuseKey && !options.newTab && options.activate !== false) {
          const nav = await import('../../linkNavigation')
          if (!ok()) return
          if (await nav.previewNote(p, heading || undefined)) return
          if (!ok()) return
        }
        await m.openNote(p, options)
        // activate:false = 不抢焦点,而跳标题会聚焦那篇笔记 → 这时只开不跳(Codex 评审)
        if (heading && options?.activate !== false && ok()) await m.revealHeadingWhenReady(p, heading)
      })
    },
    // 只读 vault 查询面(2026-08-14,codex 评审后的口径):纯透传主进程既有 IPC,没有写口。
    // 三条统一语义 —— **桥缺席(web/台架未垫)或没有活动库都给空数组,绝不 reject**:
    // 插件侧的可选链只挡得住「宿主没这个方法」,挡不住「方法在但 window.amadeus 是 undefined」,
    // 也挡不住主进程 requireRoot() 抛。一半空值一半异常是最难写对的 API。
    listPages: () => listCached('pages'),
    listTags: async () => {
      if (!amadeus?.listTags) return []
      try { return (await amadeus.listTags() || []).filter((t) => t.count > 0).map((t) => ({ tag: t.tag, count: t.count })).sort((a, b) => b.count - a.count) } catch { return [] }
    },
    listFiles: () => listCached('files'),
    searchVault: async (q) => {
      if (!amadeus?.search) return []
      try {
        const hits = await amadeus.search(String(q ?? ''))
        return (hits || []).map((h) => ({ ...h, path: toSlash(h.path) }))
      } catch { return [] }
    },
    // 库绝对路径:读渲染进程已有的 pageStore 状态,**不调 restoreVault**(那会重开库,有副作用)。
    vaultRoot: () => usePageStore.getState().vaultRoot || null,
    // 切 Space / 跑命令 / 开 forsion:// 链接(2026-10-17,使用指南的「带我去」)。deepLinkInstall 动态 import:它经 amadeusNav
    // 反向引本模块,静态引会绕出模块环。切 Space 同步换整个布局,推一帧再 resolve(同 resolveDeepLink 的 view 分支)。
    // 走对象层的打开(objects/space.tsx):认 Space 窗口锁 —— 锁着的窗口里开到那个 Space 自己的窗口,不把这扇窗切走。
    // 带目标(2026-12-19+,openTargets.ts):开到别的窗口的先把目标留好再开;就地打开的在新布局建好后交给本窗口的 onOpenTarget。
    openSpace: async (id, opts) => {
      if (!ok() || typeof id !== 'string') return false
      if (!useSpaceStore.getState().spaces.some((x) => x.id === id)) return openAside?.(id) ?? false
      const target = opts && typeof opts === 'object' && 'target' in opts ? { value: opts.target } : null
      return openSpaceWithTarget(pluginId, id, target, { kind: 'plugin', container: pluginId }, () => alive)
    },
    onOpenTarget: (cb) => {
      if (!alive || typeof cb !== 'function') return () => {}
      const off = onOpenTarget(pluginId, (e) => { if (alive) cb(e) })
      const wrapped = (): void => { off(); fileUnsubs.delete(wrapped) }
      fileUnsubs.add(wrapped)
      return wrapped
    },
    // 命令里有删除 / 改设置这类动作:只放行首方内置包(同 showResetCardCeremony 的判法)。
    runCommand: (id) => {
      if (!ok() || typeof id !== 'string' || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return false
      const cmds = useCommandStore.getState()
      if (!cmds.commands.some((c) => c.id === id)) return false
      cmds.run(id)
      return true
    },
    // 现场圈注(2026-10-19,使用指南「带我去」方案 B):同 runCommand 只给首方包;null = 收起自己的那一处。
    // 手机上不挂(单列外壳里没有这些锚点,挂了只会让「带我去」白等 2 秒才回退)
    ...(!hostTangu()?.mobile ? { spotlight: async (opts: Parameters<NonNullable<PluginAppApi['spotlight']>>[0]) => {
      if (opts === null) { closeSpotlight(pluginId); return 'closed' as const }
      if (!ok() || !opts || typeof opts.anchor !== 'string' || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return 'missing' as const
      return showSpotlight(pluginId, { anchor: opts.anchor, title: String(opts.title ?? ''), body: opts.body == null ? undefined : String(opts.body), step: opts.step == null ? undefined : String(opts.step) })
    } } : {}),
    // Ribbon 上自己那个 Space 图标的进度环(2026-10-18,蓬洲云传文件):只认这个插件自己带的 Space;拆插件时 teardown 收掉
    setSpaceProgress: (spaceId, progress) => (ok() && typeof spaceId === 'string' ? setSpaceProgress(pluginId, spaceId, progress) : false),
    setSpaceDot: (spaceId, on) => (ok() && typeof spaceId === 'string' ? setSpaceDot(pluginId, spaceId, on) : false),
    // Ribbon 下区一格(2026-10-31,活动中心):同 runCommand 只给首方包;插件停用时 revokeSurface 收掉
    registerRibbonAction: (opts) => {
      if (!ok() || !opts || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return () => {}
      const off = addRibbonAction(opts)
      ribbonActions.add(off)
      return () => { ribbonActions.delete(off); off() }
    },
    // 页内反馈通道(2026-11-09):网页主入口 / 手机没有主进程,Forsion Extend 把「随账号提交反馈」交给宿主,宿主才有反馈入口
    // (Ribbon 图标、命令面板、/feedback)。同 runCommand 只给首方包;桌面自己有通道,不接;插件停用时 revokeSurface 收掉。
    provideFeedbackChannel: (submit) => {
      if (submit === null) return provideFeedbackChannel(pluginId, null)
      if (!ok() || typeof submit !== 'function' || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return false
      return provideFeedbackChannel(pluginId, submit)
    },
    // Agent 起草反馈的附件(2026-11-15,Forsion Extend 的 feedback_draft 结果卡):同 provideFeedbackChannel 只给首方包。
    // 按调用 id 找会话,复用反馈窗那份附件 + 「这次运行的报错」(services/agentFeedbackReport;动态 import 避开 appStore 的 import 环)。
    buildFeedbackReport: async (opts) => {
      if (!ok() || !opts || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return null
      const { buildAgentFeedbackReport } = await import('../../services/agentFeedbackReport')
      return buildAgentFeedbackReport(opts)
    },
    provideInboxChannel: (channel) => {
      if (channel === null) return provideInboxChannel(pluginId, null)
      if (!ok() || pluginId !== 'forsion-extend' || !usePluginStore.getState().plugins.find((p) => p.id === pluginId)?.locked) return false
      return provideInboxChannel(pluginId, channel)
    },
    // 同步总开关(2026-10-20,蓬洲云「同步」页):只给首方包(同 spotlight 认 locked)、只在有本地库远程同步的桌面
    ...(typeof window !== 'undefined' && window.remoteSync && !hostTangu()?.mobile ? { sync: syncSeam(pluginId, ok) } : {}),
    // 自己弹出来的弹窗排队(2026-10-19,Extend 公告):同一时间只露一个,插件排在宿主的协议更新 / What's new 后面;停用时 teardown 收掉
    queuePopup: () => (ok() ? queuePopup(`plugin:${pluginId}:${++popupSeq}`, POPUP_PRIORITY.plugin) : { ready: new Promise<void>(() => {}), done: () => {} }),
    openLink: async (url) => {
      if (!ok()) return false
      const [{ parseDeepLink }, { resolveDeepLink }] = await Promise.all([import('../../deepLinkPlan'), import('../../deepLinkInstall')])
      const intent = parseDeepLink(String(url ?? ''))
      if (!intent) return false
      // 浮窗里 resolveDeepLink 不落地(deep link 只在主窗):转给主窗,这里只知道发出去了
      if (windowKind() !== 'main' && hostTangu()?.requestMainAction) { hostTangu()?.requestMainAction?.('open-link', String(url)); return true }
      return resolveDeepLink(intent).catch(() => false)
    },
    // 在系统文件管理器里定位库内路径(2026-08-29+)。桥缺席时**整条方法不挂**,同 watchFile 的
    // 纪律 —— 挂个空壳会让插件的「有这个方法就画按钮」分支画出一颗点了没反应的按钮。
    // 桥上有这个方法、但宿主声明做不了(hostCaps.revealInFileManager === false:手机本地库是空操作,
    // 云端库只弹一句「仅桌面」)同样不挂 —— 与宿主自己的菜单同一把尺子(amadeus/lib/hostCaps.ts)。
    ...(typeof amadeus?.revealInFileManager === 'function' && amadeus.hostCaps?.revealInFileManager !== false
      ? { reveal: (p: string): void => { if (ok()) void amadeus.revealInFileManager(p).catch(() => {}) } }
      : {}),
    // 选文件夹(2026-11-27+):走 dialog:pickFolder,不是 pickDirectory —— 后者带「登记本机项目根」的副作用,插件选的目录什么都不授予。
    // 只透传 title / defaultPath(主进程再清洗一遍)。桥缺席(web / 手机 / 旧宿主)整条不挂。对话框开着时被停用也 reject。
    ...(typeof hostTangu()?.pickFolder === 'function'
      ? {
          pickFolder: async (opts?: { title?: string; defaultPath?: string }): Promise<string | null> => {
            if (!ok()) throw new Error('plugin-disposed')
            const o = opts && typeof opts === 'object' ? opts : {}
            const picked = await untilDisposed(hostTangu()!.pickFolder!({
              ...(typeof o.title === 'string' ? { title: o.title } : {}),
              ...(typeof o.defaultPath === 'string' ? { defaultPath: o.defaultPath } : {}),
            }))
            return typeof picked === 'string' && picked ? picked : null
          },
        }
      : {}),
    // 本机智库清单(2026-11-27+):主进程那份清单 + 当前挂着的根(vaultList.ts pluginVaultRows)。读失败 ≠ 空:桥 reject 原样 reject,
    // 回的不是数组也 reject,绝不兜成 []。只映射四个字段。桥缺席整条不挂。
    ...(typeof amadeus?.pluginVaults === 'function'
      ? {
          vaults: async (): Promise<PluginVaultInfo[]> => {
            if (!ok()) throw new Error('plugin-disposed')
            const rows: unknown = await untilDisposed(amadeus.pluginVaults!())
            if (!Array.isArray(rows)) throw new Error('vault-list-unavailable')
            return rows.flatMap((r) => {
              const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
              return typeof o.root === 'string' && o.root
                ? [{ root: o.root, name: typeof o.name === 'string' ? o.name : '', current: o.current === true, cloud: o.cloud === true }]
                : []
            })
          },
        }
      : {}),
    // 把库内的文件 / 文件夹移进回收站(2026-10-05+)。走用户在文件树里删它的同一条路(pageStore.deletePage /
    // deleteFolder):冲洗在途写、移进回收站、收掉开着它的编辑器与标签、提示「已移入回收站」。那两条为了给界面
    // 兜底都把失败吞进 store.error;插件要的是结果,所以删完按刷新后的清单再判一次,还在就 reject。
    // 没有回收站的宿主**整条方法不挂**(同 reveal 的纪律):那里删除不可恢复,不替插件做。
    ...(amadeus?.trashEntry
      ? {
          trash: async (p: string): Promise<void> => {
            if (!ok()) throw new Error('plugin disabled')
            // 只归一分隔符与首尾斜杠,**不修空白**:文件名首尾的空格是名字的一部分(`Foo` 与 `Foo ` 在 macOS / Linux 上
            // 可以并存),normalizeVaultRel 的 trim 会让 `trash('Foo ')` 落到 `Foo` 头上(Codex 评审 P1)。
            const rel = toSlash(String(p ?? '')).replace(/^\/+|\/+$/g, '')
            const root = usePageStore.getState().vaultRoot
            // 清单里的原样字符串才是仓库动作认的键(Windows 上主进程给的是 `\`)
            const entry = (): { folder: boolean; raw: string } | null => {
              const s = usePageStore.getState()
              const hit = (list: string[]): string | undefined => list.find((x) => toSlash(x) === rel)
              const folder = hit(s.folders)
              if (folder !== undefined) return { folder: true, raw: folder }
              const file = hit(s.pages) ?? hit(s.files)
              return file !== undefined ? { folder: false, raw: file } : null
            }
            await usePageStore.getState().refreshStructure()
            if (!alive) throw new Error('plugin disabled') // 上面那次 await 期间被停用
            // 等清单的那一下换了库(Local ⇄ Cloud):同一个相对路径在另一个库里是别人的文件(Codex 评审 P1)
            if (usePageStore.getState().vaultRoot !== root) throw new Error('The active vault changed')
            const found = rel ? entry() : null
            if (!found) throw new Error(`No such file or folder in the vault: ${p}`)
            try {
              if (found.folder) await usePageStore.getState().deleteFolder(found.raw)
              else await usePageStore.getState().deletePage(found.raw)
            } finally {
              dropListCache() // 同 writeFile:落定之后清 —— 删之前拿到的清单里还有这一项,插件删完立刻重列会把它列回来
            }
            if (entry()) throw new Error(usePageStore.getState().error || `Could not move to the recycle bin: ${p}`)
          },
        }
      : {}),
    ...fileOps.api,
  }
  return {
    api,
    revokeSurface: () => {
      ribbonActions.forEach((off) => off())
      ribbonActions.clear()
      provideFeedbackChannel(pluginId, null)
      provideInboxChannel(pluginId, null)
      alive = false
      for (const gone of Array.from(disposeWaiters)) gone()
      disposeWaiters.clear()
      fileOps.revoke()
      surface.revoke()
      for (const u of Array.from(fileUnsubs)) {
        try { u() } catch (e) { console.error(`[amadeus] plugin "${pluginId}" watchFile unsubscribe failed`, e) }
      }
      fileUnsubs.clear()
    },
  }
}

function injectThemeStyle(id: string, css: string): void {
  const elId = `amadeus-plugin-theme-${id}`
  let el = document.getElementById(elId) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = elId
    document.head.appendChild(el)
  }
  el.textContent = css
}
function removeThemeStyle(id: string): void {
  document.getElementById(`amadeus-plugin-theme-${id}`)?.remove()
}
function readDisabled(): string[] {
  return readDisabledPreference() ?? []
}

/** 代码内注册的内置插件里 defaultOff 的那几个(全局语音输入这类会占系统级快捷键的):这台设备**第一次见到**时记成关,之后用户怎么拨就怎么算。
 *  记「见过」而不是每次都关 —— 用户打开以后不能被下一次启动关回去。「见过」的清单读不出来 = 不知道:这次按关算,但什么都不写回。 */
const DEFAULT_OFF_SEEN_KEY = 'amadeus.plugins.defaultOffSeen'
export function seedDefaultOff(plugins: readonly AmadeusPlugin[], disabled: string[]): string[] {
  const candidates = plugins.filter((p) => p.builtin && p.defaultOff).map((p) => p.id)
  if (!candidates.length) return disabled
  let seen: string[]
  try {
    const raw = localStorage.getItem(DEFAULT_OFF_SEEN_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) throw new Error('bad')
    seen = parsed.filter((x): x is string => typeof x === 'string')
  } catch {
    return [...disabled, ...candidates.filter((id) => !disabled.includes(id))]
  }
  const fresh = candidates.filter((id) => !seen.includes(id))
  if (!fresh.length) return disabled
  const next = [...disabled, ...fresh.filter((id) => !disabled.includes(id))]
  const saved = editDisabled(fresh, true)?.ids
  if (!saved) return next
  try { localStorage.setItem(DEFAULT_OFF_SEEN_KEY, JSON.stringify([...seen, ...fresh])) } catch { /* ignore */ }
  return saved
}

/** 读持久化的禁用插件 id(直读 localStorage,不依赖 store 是否已 init)。
 *  供 userSpaces 在启动装载时过滤「被禁用插件的内嵌 Space」——那一刻插件宿主可能还没装配。 */
function readOwed(key = OWED_KEY): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || '[]') as string[])
  } catch {
    return new Set()
  }
}
// ponytail: 同步读改写,绝不跨 await 攥着旧副本;没变化不写,start 销账才不会拿旧副本盖掉别的窗口刚记的。
//   两窗同一拍都改了才会丢一条;要根治就让主进程当唯一写者。
function editOwed(fn: (owed: Set<string>) => void, key = OWED_KEY): void {
  const owed = readOwed(key)
  const before = owed.size
  fn(owed)
  if (owed.size === before) return
  try {
    localStorage.setItem(key, JSON.stringify([...owed]))
  } catch {
    /* ignore */
  }
}

export function readDisabledPluginIds(): string[] {
  return readDisabled()
}

/** 已吊销的 ctx 上 register* 的返回值:既能当 disposer 调,也能当 `{ update, dispose }` handle 用,全是空操作 ——
 *  过期的续体拿着它继续跑不会再抛一个与真因无关的 TypeError。 */
const DEAD_HANDLE: (() => void) & { update(): void; dispose(): void } = Object.assign(() => {}, { update: () => {}, dispose: () => {} })

/** ctx.agent.subscribe 的轮询间隔:agent 周期是小时级的,20 秒足够跟上「周期结束 / 睡醒 / 有新待办」。 */
const AGENT_POLL_MS = 20_000

/** 插件自己视图里最近一次**可信**用户交互(PluginViewHost 在视图容器上捕获 isTrusted 的 pointerdown/click/keydown 记这里)。
 *  ctx.agent.updateTodo 只认这个:窗口级的 navigator.userActivation 会被别处的点击点亮(Codex 09-27),插件派发的合成事件
 *  isTrusted=false 记不进来。 */
const lastGesture = new Map<string, number>()
const GESTURE_WINDOW_MS = 1500
export function notePluginGesture(pluginId: string): void { lastGesture.set(pluginId, Date.now()) }
/** agent 自建 Space 代码的 sourceURL:栈帧里写的就是它(行号比 main.js 多 2 —— new Function 在函数体前包了两行头)。
 *  builtins/agentSpaceSync 据此把挂载之后的运行时错误归到这个 Space 身上、回写给 agent。
 *  带加载序号,且只返回**正在运行的那一版**(没在跑 → null):旧版漏清的定时器在重载后还会抛,新版没跑起来(来源没了 /
 *  被门禁挡)时也一样 —— 都不许算成「当前的 Space」(Codex 09-27 两轮)。setup 时登记,teardown 时摘掉。 */
const agentLoads = new Map<string, number>()
const agentLive = new Map<string, string>()
export const agentSpaceSourceUrl = (pluginId: string): string | null => agentLive.get(pluginId) ?? null

/** reloadOne 的按 id 串行链。 */
const reloadChains = new Map<string, Promise<void>>()
// A failed retry leaves its paused setup pinned. The next successful read
// must replace that setup even when the entry code itself did not change.
const failedResumes = new WeakSet<AmadeusPlugin['setup']>()

/** 外置插件最近装入的源码(按 id):reloadOne 用来跳过「磁盘内容没变」的重载(应用刚起第一次看到戳就不用拆装一遍)。 */
const loadedCode = new Map<string, string>()

/** 来源 → 插件的元数据部分(不含 setup,无副作用):重载时代码没变的插件只刷这一份,不拆不装。 */
function pluginMeta(src: ExternalPluginSource): Omit<AmadeusPlugin, 'setup'> {
  return {
    id: src.id,
    dir: src.dir,
    packageId: src.packageId,
    name: src.name,
    nameEn: src.nameEn,
    version: src.version,
    description: src.description,
    descriptionEn: src.descriptionEn,
    iconUrl: src.iconUrl,
    builtin: false,
    preinstalled: !!src.preinstalled,
    assetBase: src.assetBase,
    assetFiles: src.assetFiles,
    locked: !!src.locked,
    bundleOff: !!src.bundleOff,
    restartPending: !!src.restartPending,
    apiVersion: src.apiVersion,
    minAppVersion: src.minAppVersion,
    requiresApp: src.requiresApp,
    // 拓展的原插件算一条前置(pluginDeps.ts)。被门禁挡下的拓展不算:它不会跑,不该改动别的插件的起停顺序(开关关着时零影响)。
    requiresPlugins: withExtendsDeps(src.requiresPlugins, src.blocked ? undefined : src.extends),
    extends: src.extends,
    overlay: src.overlay, // 拓展不写代码的改动(addons/commands.ts 在它起来时登记)
    samples: src.samples, // 拓展自带的样例(addons/samples.ts:原插件换版后先跑样例再启用)
    entitlement: src.entitlement,
    capabilities: src.capabilities,
    internalsVerified: src.internalsVerified,
    network: src.network,
    userSites: src.userSites,
    readme: src.readme,
    changelog: src.changelog,
    onboarding: src.onboarding,
    guide: src.guide,
    storeSources: src.storeSources,
    widgets: src.widgets,
    blocked: src.blocked,
    blockedReason: src.blockedReason,
    ...(src.manifestUnreadable ? { manifestUnreadable: true } : {}),
    isDesktopOnly: src.isDesktopOnly,
    syncData: src.syncData,
    agent: src.agent,
    bundle: src.bundle,
    ...(src.automations ? { automations: true as const } : {}),
    events: src.events,
    ...pluginExtensionFields(src),
    addonDigest: src.addonDigest,
    entryHash: src.entryHash,
    dev: src.dev,
    devRoot: src.devRoot,
    devProductId: src.devProductId,
    shadowsInstalled: src.shadowsInstalled,
    supersedes: src.supersedes,
    ...(src.addonEngineHalf ? { addonEngineHalf: true } : {}),
    ...(src.installedFrom === 'store' ? { installedFrom: 'store' as const } : {}),
    // 「拓展的工具和技能」开着时装载器才报(清单不完整时点名据此判哪些目录判得了,addons/host.ts addonEngineFolders)
    ...(src.addonEngineHalfUnknown ? { addonEngineHalfUnknown: true } : {}),
    ...(src.shadowedDirs?.length ? { shadowedDirs: [...src.shadowedDirs] } : {}),
  }
}

/** 运行身份:这几样变了,正在跑的那一份就是旧的,得拆了重装;别的(名字 / 图标 / README / 前置声明)只刷元数据。
 *  capabilities 决定注不注 ctx.system,agent 决定注不注 ctx.agent —— 都是 setup 那一刻定下的。 */
function sameRuntime(p: AmadeusPlugin, src: ExternalPluginSource): boolean {
  const caps = (x?: readonly string[]): string => [...(x ?? [])].sort().join(',')
  return loadedCode.get(src.id) === src.code
    && p.dir === src.dir && p.packageId === src.packageId
    && (!isForsionAddon(p) || p.version === src.version)
    && (p.blocked ?? null) === (src.blocked ?? null)
    && !!p.dev === !!src.dev
    && (p.devRoot ?? null) === (src.devRoot ?? null)
    && !!p.shadowsInstalled === !!src.shadowsInstalled
    && (p.agent ?? null) === (src.agent ?? null)
    && caps(p.capabilities) === caps(src.capabilities)
    && !!p.userSites === !!src.userSites // ctx.sites is decided at setup
    // ctx.base 及其可接管的命令在 setup 时确定。
    && JSON.stringify(extendsKey(p.extends)) === JSON.stringify(extendsKey(src.extends))
    // Providers belong to the generation that registered their data version. A grant change alone never restarts the base.
    && (!addonPointsEnabled() || JSON.stringify(p.extensionPoints) === JSON.stringify(src.extensionPoints))
    && p.addonDigest === src.addonDigest
    && JSON.stringify(p.deep) === JSON.stringify(src.deep) && p.deepProblem === src.deepProblem
    && addonOverlayKey(p.overlay) === addonOverlayKey(src.overlay) // manifest 的 overlay 在 setup 那一刻登记进挂接表(键的顺序不算)
}

/** 只比较影响登记的声明。命令顺序变化不重启拓展。 */
function extendsKey(x: AmadeusPlugin['extends'] | null | undefined): unknown {
  return x ? x.map(({ uses, ...rest }) => uses?.replace?.length && addonReplaceEnabled()
    ? { ...rest, replace: [...uses.replace].sort() } : rest) : null
}

function affectedPlugins(ids: string[], plugins: AmadeusPlugin[]) {
  return new Set(ids.flatMap(id => [id, ...dependentsOf(id, plugins).map(p => p.id)]))
}

export function deepPageTitles(baseId: string, state: Pick<PluginState, 'views' | 'plugins' | 'activeIds'>): DeepSurface | null {
  const ws = useWorkspace.getState()
  const panels = ws.api ? ws.api.panels.map(p => ({ id: p.id, type: p.params?.__type, title: p.title }))
    : [...ws.mainTabs, ...ws.leftTabs, ...ws.rightTabs]
  const pages: DeepSurface['pages'] = []
  for (const id of affectedPlugins([baseId], state.plugins)) {
    if (!state.activeIds.includes(id)) continue
    const prefix = `plugin:${id}:`
    const mounted = mountedPluginViews(id)
    const viewTitle = (key: string) => pluginText(state.views.find(v => v.pluginId === id && v.item.id === key)?.item.title)
    for (const panel of panels) {
      if (typeof panel.type !== 'string' || !panel.type.startsWith(prefix)) continue
      const key = panel.type.slice(prefix.length)
      const index = mounted.findIndex(m => m.viewId === key)
      const seq = index === -1 ? undefined : mounted.splice(index, 1)[0].seq
      const leaf = 'id' in panel ? panel.id : undefined
      const title = panel.title || viewTitle(key)
      if ((!leaf && !seq) || !title) return null
      pages.push({ id: JSON.stringify([id, key, leaf, seq]), title })
    }
    for (const { viewId, seq } of mounted) {
      const title = viewTitle(viewId)
      if (!title) return null
      pages.push({ id: JSON.stringify([id, viewId, null, seq]), title })
    }
  }
  return { running: runningDeep.get(baseId)?.addonId ?? null, pages: pages.sort((a, b) => a.id.localeCompare(b.id)) }
}

/** Wrap an external source as a plugin whose setup() evaluates its code with `ctx`. */
function toPlugin(src: ExternalPluginSource): AmadeusPlugin {
  loadedCode.set(src.id, src.code)
  // 每一次重新包装都是一次「重载」(loadExternal / reloadExternal / reloadOne 都经这里)——
  // 开发态记账在这一刻归零,免得 Studio 把上一份代码的日志算到新代码头上。
  if (src.dev) clearDevRecords(src.id)
  return {
    ...pluginMeta(src),
    // 返回值原样交回宿主:disposer、undefined,或 async setup 的 promise —— 落定 / 失败 / 过期的处理在 start() 里,
    // 开发副本与已安装插件同一套(过期判定看这一次激活的那本账还活不活)。
    setup: (ctx) => {
      if (src === packagedXuan) return activateXuan(src, 1)
      // Member pages supply compiled modules in memory. JSON inventories cannot carry a function.
      const packaged = (src as ExternalPluginSource & { packagedSetup?: AmadeusPlugin['setup'] }).packagedSetup
      if (typeof packaged === 'function') return packaged(ctx)
      // Retain the original arity and dev console. Reuse the existing fault-attribution URLs.
      const code = runningDeep.get(src.id)?.code ?? src.code
      const scope = liveScopes.get(src.id)
      if (!src.dev) {
        let url: string | undefined
        const internals = !src.agent && !!src.capabilities?.includes('internals') && internalsAvailable()
        if (src.agent) {
          const n = (agentLoads.get(src.id) ?? 0) + 1
          url = `forsion-agent-space/${src.id}/${n}/main.js`
          agentLoads.set(src.id, n)
        } else if (internals) {
          url = nextInternalsSourceUrl(src.id)
        }
        const fn = new Function('ctx', sourceFor(scope, code, url)) as (c: PluginContext) => ReturnType<AmadeusPlugin['setup']>
        const d = fn(src.id === XUAN_ID && src.preinstalled
          ? withHost(Object.assign({}, ctx, { xuan: { activate: (api: number) => activateXuan(src, api) } }), ctx.host)
          : ctx)
        // 跑成功了才算「正在运行的那一版」:同步 setup 抛错 → 由加载失败那条回写负责,它残留的定时器不再另报(Codex 09-27 三轮)
        if (url) {
          if (internals) markInternalsLive(src.id, url)
          else agentLive.set(src.id, url)
        }
        return d
      }
      const fn = new Function('ctx', 'console', sourceFor(scope, code)) as (c: PluginContext, console: Console) => ReturnType<AmadeusPlugin['setup']>
      return fn(ctx, devConsoleFor(src.id))
    },
  }
}

export function builtInXuanPlugin(): AmadeusPlugin {
  return toPlugin(packagedXuan)
}

/** 插件文件后缀的形态判定(registerFileType 与 viewSurface 的 loadPage 闸共用)。 */
export function isValidPluginExt(e: string): boolean {
  if (!e.startsWith('.') || e.length < 2) return false
  if (/\.md$/i.test(e)) return /^\.[^.].*\.md$/i.test(e) // md 类必须复合后缀 '.X.md'
  return true
}

/** 这条路径能不能进笔记读写管线(loadPage → 编辑 → savePage)。只有 `.md`、且不是内置文件类型(白板)才行:
 *  二进制(被插件覆盖的 `.pdf`)或白板进来,第一次保存就被写成 markdown = 毁档(主进程的 loadPage / savePage 不验后缀)。
 *  插件够得着的三个入口共用这一条:ctx.app.loadPage、ctx.app.openNote、文件视图的页表面(viewSurface)。 */
export function isPagePipelinePath(p: string): boolean {
  return /\.md$/i.test(p) && !isBuiltinFileType(p)
}

/** 每个正在运行的插件一本副作用账(effectScope.ts);teardown 关账。模块级:视图宿主组件也要往里记。 */
const liveScopes = new Map<string, EffectScope>()
/** 匿名遥测 plugin_load:这个窗口里已经报过激活结果的插件(同一插件同一次启动只报一次;主进程按公开 id 再去重一遍)。 */
const loadReported = new Set<string>()
/** Plugins whose current setup generation settled successfully (sync return, or async resolve while still alive).
 *  Host clean-ups that act on "this plugin no longer declares X" wait for it, so a half-registered plugin (async
 *  setup still awaiting, sibling views not yet registered) is never read as its final declaration. */
// Keep the activation snapshot. Metadata-only refreshes replace the catalog object.
const settledSetups = new Map<string, AmadeusPlugin>()
// A receipt belongs to this renderer and this exact activation, never to the
// shared preference. Reading another window's localStorage is not evidence.
const verifiedSwitches = new WeakMap<EffectScope, string>()
export function verifiedPluginSwitch(id: string): string | undefined {
  const scope = liveScopes.get(id)
  return scope?.alive() && settledSetups.has(id) ? verifiedSwitches.get(scope) : undefined
}

export function writePluginSetting(id: string, def: SettingContribution, next: string): boolean {
  const key = `plugin.${id}.${def.key}`
  const scope = liveScopes.get(id)
  if (!usePluginStore.getState().settings.some(o => o.pluginId === id && o.item === def)) return false
  const check = scope && def.type === 'boolean' && settledSetups.has(id)
  if (check) verifiedSwitches.delete(scope)
  try {
    const expected = next === String(def.default) ? null : next
    const before = check ? localStorage.getItem(key) : undefined
    if (expected === null) localStorage.removeItem(key)
    else localStorage.setItem(key, expected)
    if (check && localStorage.getItem(key) !== expected) return false
    if (check && (before ?? String(def.default)) !== next && scope.alive() && scope === liveScopes.get(id))
      verifiedSwitches.set(scope, String(def.label || def.key))
    return true
  } catch { return false }
}

const settleListeners = new Set<(id: string) => void>()
export const pluginSetupSettled = (id: string): boolean => settledSetups.has(id)
export function onPluginSetupSettled(fn: (id: string) => void): () => void {
  settleListeners.add(fn)
  return () => { settleListeners.delete(fn) }
}
function markSetupSettled(plugin: AmadeusPlugin, scope: EffectScope): void {
  const { id } = plugin
  if (!scope.alive() || liveScopes.get(id) !== scope) return
  publishSettled(plugin)
}
function publishSettled(plugin: AmadeusPlugin): void {
  const { id } = plugin
  settledSetups.set(id, plugin)
  for (const fn of [...settleListeners]) {
    try { fn(id) } catch (e) { console.error(`[amadeus] setup-settled listener failed`, e) }
  }
}
/** 匿名遥测 plugin_lifecycle 的 blocked:门禁挡下(接口版本 / 最低版本 / 清单坏 / 开发源声明文件扩展名)或用户想开但前置没齐的插件,
 *  同一插件同一原因这个窗口只报一次(主进程再去重)。 */
const blockedReported = new Set<string>()
const BLOCKED_REASON: Record<NonNullable<AmadeusPlugin['blocked']>, string> = { api: 'api', minApp: 'min-app', invalid: 'invalid', 'dev-fileext': 'dev-fileext', desktopOnly: 'other', signature: 'other', identity: 'other' }
function reportBlocked(s: Pick<PluginState, 'plugins' | 'activeIds' | 'disabledIds'>): void {
  try {
    for (const p of s.plugins) {
      const reason = p.blocked ? BLOCKED_REASON[p.blocked] ?? 'other'
        : !s.activeIds.includes(p.id) && pluginWanted(p, s.disabledIds) && unmetPluginDeps(p, s).length ? 'deps' : null
      if (!reason || blockedReported.has(`${p.id}:${reason}`)) continue
      blockedReported.add(`${p.id}:${reason}`)
      sendTelemetry('plugin_lifecycle', { ...telemetryPluginRef(p), action: 'blocked', blockedReason: reason })
    }
  } catch { /* 遥测不拖累装载 */ }
}

/** 视图级页表面(viewSurface)的吊销登记:插件禁用时 fileTypes 切片一变,React 重渲 → effect
 *  cleanup 会把视图表面收掉,但那是**异步**的 —— 记在插件当前那本账上,teardown 关账时同步吊销,才封死
 *  「禁用后在飞的插件代码还能写文件」的空窗。视图正常卸载时自己收尾,返回的函数只把这条从账上划掉。
 *  插件此刻不在跑(正停 / 已停)→ 当场吊销:不给已经停掉的插件留一个活的写口。 */
export function addPluginViewTeardown(pluginId: string, fn: () => void): () => void {
  const scope = liveScopes.get(pluginId)
  if (scope) return scope.own('viewSurface', fn).forget
  try { fn() } catch (e) { console.error(`[amadeus] plugin "${pluginId}" view-surface revoke failed`, e) }
  return () => {}
}

/** 插件此刻挂在宿主里的东西:各切片里的注册项条数 + 副作用账(订阅 / 挂载 / 字体 / 编辑器扩展……)。
 *  插件详情页「运行占用」用;不在跑 → 0 与空。 */
export function pluginFootprint(pluginId: string): { registrations: number; effects: EffectRecord[] } {
  const s = usePluginStore.getState()
  let registrations = 0
  for (const k of SLICE_KEYS) for (const o of s[k] as Owned<unknown>[]) if (o.pluginId === pluginId) registrations++
  return { registrations, effects: liveScopes.get(pluginId)?.records() ?? [] }
}

/** ctx.automation / ctx.calendar 共用的「等库恢复」。vault 是懒恢复的(bootstrapEngine:「vault 恢复仍然懒」),
 *  外置插件 setup 那一刻 pageStore.vaultRoot 多半还是 null —— 同步判 null 就拒,等于 ERP 那类插件永远种不下规则。
 *  已恢复即刻 resolve;否则订阅 pageStore 直到有 root 或超时(null)。 */
function waitVaultRoot(timeoutMs: number): Promise<string | null> {
  const now = usePageStore.getState().vaultRoot
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    let done = false
    const finish = (v: string | null): void => {
      if (done) return
      done = true
      off()
      clearTimeout(timer)
      resolve(v)
    }
    const off = usePageStore.subscribe((st) => { if (st.vaultRoot) finish(st.vaultRoot) })
    const timer = setTimeout(() => finish(null), Math.max(0, timeoutMs))
  })
}
/** 后端 + 库两件事共用一个 60s 窗口(托管模式后端启动可能要十几秒;库恢复要等左栏/日历挂载)。 */
const ENSURE_WAIT_MS = 60_000
const errMsg = (e: unknown): string => String((e as { message?: unknown })?.message || e)

/** 每插件最近一次 ensure 的记录(重放的输入):rules 原样留着,后端下次就绪时对 ok=false 的重放一次。 */
export interface PluginEnsureState {
  rules: PluginAutomationRule[]
  /** 这次 ensure 结束的时刻(ms)。 */
  at: number
  ok: boolean
  errors: string[]
  /** 已自动重放的次数(插件自己再调 ensure 归零)。 */
  replays: number
  /** 上一次自动重放起跑的时刻;节流按它算(不按 at:waitBackend 超时 60s 后引擎几秒内就绪是最常见的路,
   *  按 at 节流会把它永远挡住 —— 没有第二个边沿来救)。 */
  lastReplayAt: number
  /** 正在飞(原始 ensure 或重放尚未结束)→ 边沿来了也不叠一次。 */
  pending: boolean
}
const lastEnsure = new Map<string, PluginEnsureState>()
/** 同一插件两次自动重放至少隔 30s;最多重放 3 次(之后只能靠插件重载 / 命令面板「重新登记」)。 */
const ENSURE_REPLAY_MIN_GAP_MS = 30_000
const ENSURE_REPLAY_MAX = 3
export function getPluginEnsureState(pluginId: string): PluginEnsureState | null {
  return lastEnsure.get(pluginId) ?? null
}

/** 「待停用」墓碑(2026-09-02,codex 二轮 high):用户禁用插件那一刻后端不在(或拉/发失败)——
 *  引擎里那份 `plugin:<id>:` 规则仍是 enabled,后端恢复后照跑数据库动作,而 UI 上插件早已是禁用态。
 *  与 ensure 的失败态同一套思路:记一条,后端 !ok→ok 边沿重试(节流 ≥30s、上限 3 次)。
 *  **不存在成功态** —— 关成了就删记录;记录还在 = 「规则尚未停用」,这就是对外的可见量。
 *  ⚠️墓碑作废条件是插件被**重新启用**:用户刚打开的插件,绝不能让上一轮的欠账把它的规则关掉。 */
export interface PluginDisableState {
  /** 这次尝试结束的时刻(ms)。 */
  at: number
  errors: string[]
  replays: number
  lastReplayAt: number
  /** 正在飞(原始 disable 或重放尚未结束)→ 边沿来了也不叠一次。 */
  pending: boolean
  /** 模板实例 pause / resume 的操作代次(这次停用 / 启用发起那一刻的毫秒时间戳;重放沿用同一个,引擎只认不比见过的旧的)。 */
  seq?: number
}
// 只看本次运行;跨重启那份在 RULES_OWED_KEY,主窗 loadExternal 后重放。
const pendingDisable = new Map<string, PluginDisableState>()
/** 非 null = 这个插件的自动化规则**还没停用**(供设置页/排障露出;与 getPluginEnsureState 同一条路)。 */
export function getPluginDisableState(pluginId: string): PluginDisableState | null {
  return pendingDisable.get(pluginId) ?? null
}

function serialIn<T>(chains: Map<string, Promise<unknown>>, pluginId: string, task: () => Promise<T>): Promise<T> {
  const next = (chains.get(pluginId) ?? Promise.resolve()).then(task, task)
  chains.set(pluginId, next.catch(() => {})) // 链本身不许因为某一环失败就断掉
  return next
}

/** 每插件一条规则串行链:ensure 的「逐条 upsert」与 disable 的「拉全量 → 逐条关」不许交错。
 *  交错的后果是静默的:disable 先拉到名单(那时 ensure 还没发),ensure 随后把规则全 upsert 成 enabled:true,
 *  最终用户看到插件是禁用的、引擎里规则却是开的 —— 正是 codex 抓的那条。链只按 id 分,不引依赖。 */
const ruleChains = new Map<string, Promise<unknown>>()
const serialByPlugin = <T>(pluginId: string, task: () => Promise<T>): Promise<T> => serialIn(ruleChains, pluginId, task)

/** 捆绑包内嵌引擎插件启停的串行链(按父插件):拨开关的级联(AmadeusPluginsTab)与对齐(syncBundleEngines)
 *  各自在链内现读期望态,两边的 PUT 不会乱序落成「卡片开、引擎关」。与规则链分开:引擎 PUT 卡住不许连带挡住规则停用。 */
const bundleEngineChains = new Map<string, Promise<unknown>>()
export const serialBundleEngines = <T>(pluginId: string, task: () => Promise<T>): Promise<T> => serialIn(bundleEngineChains, pluginId, task)

/** 就绪边沿订阅只挂一份,且跟着探针对象走:探针换了(测试 / 重装配)就退掉旧的重挂 —— 挂在旧探针上的订阅永远收不到新边沿。 */
let readySub: { probe: object; off: () => void } | null = null
function ensureReadySubscription(): void {
  const probe = readTangu()
  if (readySub && readySub.probe === probe) return
  readySub?.off()
  readySub = null
  if (!probe?.subscribeReady) return
  readySub = { probe, off: probe.subscribeReady(onBackendReadyEdge) }
}

/** 渲染层插件登记的触发源(引擎只放内存,后端重启后在就绪边沿补登)。只主窗登记:别的窗口拆插件不该注销主窗的。 */
const liveTriggers = new Map<string, Map<string, PluginAutomationTrigger>>()
// 插件重载 = 注销 + 登记,乱序就成了登记完又被注销:同一条链上发。
let triggerOps: Promise<unknown> = Promise.resolve()
function triggerOp<T>(send: (target: ReturnType<typeof connectionTarget>) => Promise<T>): Promise<T | null> {
  const op = async (): Promise<T | null> => {
    const cfg = (await readTangu()?.waitBackend?.(ENSURE_WAIT_MS)) ?? null
    return cfg ? send(connectionTarget(cfg)) : null
  }
  const next = triggerOps.then(op, op)
  triggerOps = next.catch(() => {})
  return next
}

// 没注销成的(后端没起来 / 请求失败):源还在引擎里,规则就不会暂停。下次就绪边沿补;再登记回来就不欠了。
const owedTriggerDrops = new Set<string>()
const dropKey = (pluginId: string, key: string): string => JSON.stringify([pluginId, key])

function sendTriggerDrop(pluginId: string, key: string): void {
  const owed = dropKey(pluginId, key)
  owedTriggerDrops.add(owed)
  void triggerOp((target) => unregisterAutomationTrigger(target, pluginId, key))
    .then((r) => { if (r) owedTriggerDrops.delete(owed) })
    .catch((e) => console.warn(`[amadeus] plugin "${pluginId}" 注销触发源失败`, e))
}

async function registerPluginTrigger(pluginId: string, trigger: PluginAutomationTrigger): Promise<{ ok: boolean; error?: string }> {
  if (windowKind() !== 'main') return { ok: true }
  ensureReadySubscription()
  owedTriggerDrops.delete(dropKey(pluginId, trigger.id))
  const mine = liveTriggers.get(pluginId) ?? new Map<string, PluginAutomationTrigger>()
  mine.set(trigger.id, trigger)
  liveTriggers.set(pluginId, mine)
  try {
    return (await triggerOp((target) => registerAutomationTrigger(target, pluginId, trigger))) ? { ok: true } : { ok: false, error: 'engine not ready' }
  } catch (e) {
    return { ok: false, error: errMsg(e) }
  }
}

function dropPluginTriggers(pluginId: string): void {
  const mine = liveTriggers.get(pluginId)
  liveTriggers.delete(pluginId)
  for (const key of mine?.keys() ?? []) sendTriggerDrop(pluginId, key)
}

function emitPluginTrigger(pluginId: string, key: string, payload?: Record<string, unknown>): void {
  void triggerOp((target) => emitAutomationTrigger(target, pluginId, key, payload)).catch((e) => console.warn(`[amadeus] plugin "${pluginId}" 触发事件失败`, e))
}

function replayPluginTriggers(): void {
  for (const owed of [...owedTriggerDrops]) {
    const [pluginId, key] = JSON.parse(owed) as [string, string]
    sendTriggerDrop(pluginId, key)
  }
  for (const [pluginId, mine] of liveTriggers) {
    for (const trigger of mine.values()) void registerPluginTrigger(pluginId, trigger).then((r) => { if (!r.ok) console.warn(`[amadeus] plugin "${pluginId}" 补登触发源失败`, r.error) })
  }
}

/** 后端 !ok→ok 边沿的唯一入口:欠账都在这里补 —— 没种下的规则(ensure)、没停用的规则(disable)、
 *  没关掉的捆绑包内嵌引擎插件、引擎重启丢掉的插件触发源。 */
function onBackendReadyEdge(): void {
  replayFailedEnsures()
  replayPluginTriggers()
  replayPendingDisables()
  replayPendingResumes()
  void syncBundleEngines().catch((e) => console.warn('[amadeus] 捆绑包内嵌引擎插件对齐失败', e))
  addonEngineSync('ready') // 拓展的引擎那一半:名单只在引擎内存里,引擎重启 / 重连后一定重发
}

/** 用户想不想让它跑(偏好)。locked 包(Forsion Extend)看主进程那一半的开关(bundleOff),不看 localStorage ——
 *  旧开关拨下的「关」会一直留在那儿,而主进程半身其实在跑,按 localStorage 判它挂进「Forsion 云端」的设置页就永远出不来。 */
export function pluginWanted(p: AmadeusPlugin, disabledIds: readonly string[] = usePluginStore.getState().disabledIds): boolean {
  if (p.id === FORSION_BASE_ID && p.builtin) return true
  return p.locked ? !p.bundleOff : !disabledIds.includes(p.id)
}

/** p 还差哪些前置(空 = 齐了;口径见 pluginDeps.ts:装了、没被挡、版本够、**正在跑**)。 */
export function unmetPluginDeps(
  p: AmadeusPlugin,
  s: Pick<PluginState, 'plugins' | 'activeIds' | 'disabledIds'> = usePluginStore.getState(),
): UnmetDependency[] {
  if (!p.requiresPlugins?.length) return []
  const byId = new Map(s.plugins.map((x) => [x.id, x]))
  return unmetDependencies(p, s.plugins, (id) => s.activeIds.includes(id), (id) => { const q = byId.get(id); return !!q && pluginWanted(q, s.disabledIds) })
}

/** 正在跑、且直接或间接声明了要 id 的插件(停用 / 卸载 id 之前给用户看:它们会跟着暂停)。 */
export function runningDependents(id: string): AmadeusPlugin[] {
  const s = usePluginStore.getState()
  return dependentsOf(id, s.plugins).filter((p) => s.activeIds.includes(p.id))
}

/** 捆绑包内嵌引擎插件该开(true)/ 该关(false)/ 别动(null),只看父插件:在跑 → 开;用户关了它、或它在等前置 → 关;
 *  门禁挡着、加载失败、还没装载完(启动时还在异步激活,会误关)→ 不动 —— 显式 false 是粘性的,解禁后没人翻回来。 */
export function bundleEngineDesired(id: string): boolean | null {
  const s = usePluginStore.getState()
  const p = s.plugins.find((x) => x.id === id)
  if (!p) return null
  if (p.addonEngineHalf) return null // 拓展的引擎那一半归点名管(addons/engineHalf.ts),不在这里拨引擎插件的开关
  if (!pluginWanted(p, s.disabledIds)) return false // 用户关了优先于「还在跑」(locked 包关了要到重启才拆)
  if (s.activeIds.includes(id)) return true
  if (p.blocked || s.lastSetupError[id]) return null
  return unmetPluginDeps(p, s).length ? false : null
}

/** 捆绑包内嵌引擎插件跟父插件走(bundleEngineDesired),**只主窗**写引擎:各窗口运行态可能不同,拨开关的那个窗口(设置浮窗)
 *  不直接 PUT,主窗收到偏好 / 开启戳后在这里统一串行写(Codex 10-02)。每次对齐之后、每次就绪边沿跑。
 *  关:父插件被关 / 在等前置 → 关掉仍开着的,并记进欠账(OWED_KEY);开:父插件在跑 → **只**补开欠账里的 ——
 *  用户在 TUI / CLI 关掉的不翻回来。门禁挡着 / 失败 / 还没装载完 → 不动(启动时还在异步激活,会误关)。
 *  跳过:用户目录同 id 覆盖与首方内置同 id 不归捆绑包管;设备页不动对端引擎。
 *  失败不能只等下一个边沿:后端一直就绪就不会再有边沿 → 按 ensure 重放的节奏补(≥30s,每次触发各自至多 3 次)。 */
export async function syncBundleEngines(attempt = 0): Promise<void> {
  if (typeof window === 'undefined' || window.tangu?.unitPage || (window as unknown as { __FORSION_UNIT_PAGE__?: unknown }).__FORSION_UNIT_PAGE__) return
  // 只主窗:各窗口的运行态可能不一样(某窗里加载失败),N 个窗口各按各的写会来回翻。
  if (windowKind() !== 'main') return
  ensureReadySubscription() // 这次等不到后端,就绪边沿再来一次
  const cfg = (await readTangu()?.waitBackend?.(ENSURE_WAIT_MS)) ?? null
  if (!cfg) return
  const parents = usePluginStore.getState().plugins.filter((p) => p.bundle?.enginePlugins?.length && bundleEngineDesired(p.id) !== null)
  if (!parents.length) return
  let userOwned = new Set<string>()
  try {
    userOwned = new Set(((await window.tangu?.pluginsUserInstalled?.()) ?? []).map((x) => x.id))
  } catch { /* 桥缺位按空集 */ }
  let changed = false
  let failed = false
  for (const p of parents) {
    // 与级联同链,链内现读期望**与引擎名单**:排队期间用户又拨了开关、或前一个任务的 PUT 刚落定(暂停→恢复连着来),
    // 按此刻的来 —— 链外先拉的名单快照会过期,拿它比会漏掉「父插件已恢复、引擎插件还关着」(Codex 10-02)。
    await serialBundleEngines(p.id, async () => {
      if (bundleEngineDesired(p.id) === null) return
      const engine = await listPlugins(connectionTarget(cfg)) // 拉失败也回 [],与「一个都没有」分不开 → 按失败补
      if (!engine.length) { failed = true; return }
      const want = bundleEngineDesired(p.id) // 等名单那一下也可能拨了开关:名单到手后再读
      if (want === null) return
      const enabled = new Map(engine.filter((e) => e.source !== 'builtin' && !userOwned.has(e.id)).map((e) => [e.id, e.enabled]))
      for (const id of p.bundle?.enginePlugins ?? []) {
        if (!enabled.has(id)) continue
        if (!want) {
          if (enabled.get(id)) await setPluginEnabled(connectionTarget(cfg), id, false).then(() => { changed = true; editOwed((o) => o.add(id)) }, () => { failed = true })
        } else if (readOwed().has(id)) {
          if (enabled.get(id)) editOwed((o) => o.delete(id))
          else await setPluginEnabled(connectionTarget(cfg), id, true).then(() => { changed = true; editOwed((o) => o.delete(id)) }, () => { failed = true })
        }
      }
    })
  }
  if (changed) announcePluginRuntimeChanged()
  if (failed && attempt < ENSURE_REPLAY_MAX) {
    setTimeout(() => void syncBundleEngines(attempt + 1).catch((e) => console.warn('[amadeus] 捆绑包内嵌引擎插件对齐失败', e)), ENSURE_REPLAY_MIN_GAP_MS)
  }
}

/** 用户明确打开了 id(本窗 enable,或别的窗口的戳):清本窗记着的失败;主窗记下欠它内嵌引擎插件的 true。 */
function noteExplicitEnable(id: string): void {
  usePluginStore.setState((s) => {
    if (!s.lastSetupError[id]) return {}
    const lastSetupError = { ...s.lastSetupError }
    delete lastSetupError[id]
    return { lastSetupError }
  })
  const engines = usePluginStore.getState().plugins.find((p) => p.id === id)?.bundle?.enginePlugins ?? []
  if (engines.length && windowKind() === 'main') editOwed((o) => engines.forEach((e) => o.add(e)))
}

/** storage 事件:别的窗口明确打开了某插件(PLUGIN_ENABLE_STAMP_KEY)。 */
export function applyPluginEnableStamp(raw: string | null): void {
  let id: unknown
  try {
    id = raw ? (JSON.parse(raw) as { id?: unknown }).id : undefined
  } catch {
    return
  }
  if (typeof id !== 'string') return
  noteExplicitEnable(id)
  usePluginStore.getState().syncDisabledPreferences()
}

/** 因前置没齐而停着的插件,它种在引擎里的规则已经发过停用的(每次进入这个状态发一次;重新跑起来即清 —— setup 会再 ensure)。 */
const pendingRulesOff = new Set<string>()

/** 对齐之后的引擎侧收尾,只主窗做(各窗都会对齐,发 N 遍没意义):想开却因前置没齐停着的插件,规则先停 ——
 *  用户看到的是「没在运行」,引擎里不许照跑;再让捆绑包内嵌引擎插件跟上父插件的运行态。 */
function afterReconcile(): void {
  if (windowKind() !== 'main' || !automationHost()) return
  const s = usePluginStore.getState()
  for (const p of s.plugins) {
    // 想开却没在跑:前置没齐,或是被宿主停住的拓展(熔断 / 只跑原版;开关关着 addonHeld 恒 false)—— 它种在引擎里的规则一并停
    if (s.activeIds.includes(p.id) || p.blocked || pendingRulesOff.has(p.id) || !pluginWanted(p, s.disabledIds) || (!unmetPluginDeps(p, s).length && !addonHeld(p, s.plugins))) continue
    pendingRulesOff.add(p.id)
    void disablePluginRules(p.id).catch((e) => console.warn(`[amadeus] plugin "${p.id}" 停用自动化规则失败`, e))
  }
  if (s.plugins.some((p) => p.bundle?.enginePlugins?.length)) void syncBundleEngines().catch((e) => console.warn('[amadeus] 捆绑包内嵌引擎插件对齐失败', e))
  // 拓展的引擎那一半(第 5 期第 3 步):开着时按拓展状态点名;关着时最多发一次空名单清掉上次留下的
  if (addonEngineEnabled()) ensureReadySubscription()
  addonEngineSync('change')
}

/** 按插件归属的切片。键必须恰好是 PluginState 里全部 Owned<…>[] 字段(satisfies 管着:新增切片忘了登记就编译不过)——
 *  旧代码在 teardown 与 setup 失败两处各手抄一遍。 */
type OwnedKey = { [K in keyof PluginState]: PluginState[K] extends Owned<unknown>[] ? K : never }[keyof PluginState]
const SLICE_KEYS = Object.keys({
  slashItems: 1, selectionActions: 1, commands: 1, themes: 1, panels: 1, statusItems: 1, propertyTypes: 1, settings: 1,
  settingsViews: 1, settingsPages: 1, storeViews: 1, readiness: 1, views: 1, listSources: 1, fileTypes: 1, embedRenderers: 1, toolResultRenderers: 1, widgetFaces: 1, toolLabels: 1, fileCreators: 1,
} satisfies Record<OwnedKey, 1>) as OwnedKey[]

/** 摘掉 id 的全部切片贡献;没有它的切片保持原数组身份(订阅者不白白重渲)。 */
function dropSlices(s: PluginState, id: string): Partial<PluginState> {
  const out: Partial<Record<OwnedKey, Owned<unknown>[]>> = {}
  for (const k of SLICE_KEYS) {
    const arr = s[k] as Owned<unknown>[]
    if (arr.some((o) => o.pluginId === id)) out[k] = arr.filter((o) => o.pluginId !== id)
  }
  return out as Partial<PluginState>
}

/** 对「上次 ensure 失败、没在飞、离上次重放 ≥30s、重放未满 3 次」的插件各重放一次。
 *  重放条件是「上次失败」而不是「后端就绪」:引擎重启不丢规则,成功过的不用再发。
 *  「仍启用」不在这里判:禁用 = teardown 同步删记录(再启用而 setup 不再 ensure 也不会把旧规则集发出去),
 *  等待窗口里被禁用由 ensurePluginAutomationOnce 的 activeIds 闸让位 —— 这里再判一遍是测不出来的死代码。 */
function replayFailedEnsures(): void {
  const now = Date.now()
  for (const [pluginId, st] of lastEnsure) {
    if (st.ok || st.pending) continue
    if (st.replays >= ENSURE_REPLAY_MAX || now - st.lastReplayAt < ENSURE_REPLAY_MIN_GAP_MS) continue
    st.replays += 1
    st.lastReplayAt = now
    void ensurePluginAutomation(pluginId, st.rules, true).then((r) => {
      if (!r.ok) console.warn(`[amadeus] plugin "${pluginId}" 自动化规则重放仍失败(${st.replays}/${ENSURE_REPLAY_MAX})`, r.errors)
    })
  }
}

/** `ctx.automation.ensure` 的宿主侧:等库 → 构造/校验(纯函数)→ 等后端 → 逐条 upsert,收 errors,**不抛**。
 *  vault 为 null(超时仍没开库)→ 整批不发:引擎会把空 vault 静默回落成它自己认的库,规则被钉到错的库上极难归因。
 *  结果记进 lastEnsure;失败的在后端下次就绪边沿由 replayFailedEnsures 重放(replay=true 时不清零计数)。 */
async function ensurePluginAutomation(pluginId: string, rules: PluginAutomationRule[], replay = false): Promise<{ ok: boolean; errors: string[] }> {
  ensureReadySubscription()
  const prev = replay ? lastEnsure.get(pluginId) : null
  const st: PluginEnsureState = { rules, at: Date.now(), ok: false, errors: [], replays: prev?.replays ?? 0, lastReplayAt: prev?.lastReplayAt ?? 0, pending: true }
  lastEnsure.set(pluginId, st)
  const r = await ensurePluginAutomationOnce(pluginId, rules)
  // 等待期间插件被禁用又启用、或自己又调了 ensure → 记录已换人,这份结果不覆盖它
  if (lastEnsure.get(pluginId) === st) Object.assign(st, { at: Date.now(), ok: r.ok, errors: r.errors, pending: false })
  return r
}

async function ensurePluginAutomationOnce(pluginId: string, rules: PluginAutomationRule[]): Promise<{ ok: boolean; errors: string[] }> {
  const started = Date.now()
  const vault = await waitVaultRoot(ENSURE_WAIT_MS)
  if (!vault) return { ok: false, errors: ['No vault is open'] }
  const { upserts, errors } = buildPluginTriggerUpserts(pluginId, vault, rules)
  if (!upserts.length) return { ok: !errors.length, errors }
  const cfg = (await readTangu()?.waitBackend?.(Math.max(0, ENSURE_WAIT_MS - (Date.now() - started)))) ?? null
  if (!cfg) return { ok: false, errors: [...errors, '引擎后端未就绪(等待超时)'] }
  // 下发段进串行链:同插件的 disable 不会插在这些 upsert 中间(它拉名单时 ensure 已经发完,能看见并关掉)。
  return serialByPlugin(pluginId, async () => {
    // 等待/排队窗口里用户把插件关了:disable 已发 enabled:false,这里再发 enabled:true 会把它开回去 —— 让位。
    // 判定放在链**内**:锁外判过再进锁,中途插进来的 disable 就白关了。
    if (!usePluginStore.getState().activeIds.includes(pluginId)) return { ok: false, errors: [...errors, 'plugin disabled before rules were ensured'] }
    for (const u of upserts) {
      try {
        await saveMuseTrigger(connectionTarget(cfg), u)
      } catch (e) {
        errors.push(`${u.id}: ${errMsg(e)}`)
      }
    }
    return { ok: !errors.length, errors }
  })
}

/** 插件**确定不跑了** → 它的 `plugin:<id>:` 规则全部 enabled=false(不删;再启用时插件自己的 ensure 会置回 true,
 *  引擎那边 false→true 会 dropCursors 重新播种)。全量拉 + 前缀过滤,没有就自然 no-op;fire-and-forget。
 *  调用点只有三处:用户明确禁用(disable)、因前置没齐停着(afterReconcile,主窗)、来源没了(applySources,主窗)。
 *  ⚠️不进 teardown —— 它被重载与 setup 失败复用,在那里关规则会与紧随其后的 ensure(enabled:true)赛跑。
 *  ⚠️关不掉不许静默返回(codex 二轮 high):后端不在 / 拉不到 / 发失败一律留墓碑(pendingDisable),
 *  后端 !ok→ok 边沿重试;墓碑还在 = 「规则尚未停用」,由 getPluginDisableState 露出来。 */
async function disablePluginRules(pluginId: string, replay = false): Promise<void> {
  // 从没调过 ensure、但引擎里留着上一次运行种下的规则 → 这里也得把就绪边沿挂上,否则墓碑永远等不到人来重放。
  ensureReadySubscription()
  const prev = replay ? pendingDisable.get(pluginId) : null
  const st: PluginDisableState = { at: Date.now(), errors: [], replays: prev?.replays ?? 0, lastReplayAt: prev?.lastReplayAt ?? 0, pending: true, seq: prev?.seq ?? Date.now() }
  pendingDisable.set(pluginId, st)
  editOwed((o) => o.add(pluginId), RULES_OWED_KEY)
  const errors: string[] = []
  const cfg = (await readTangu()?.waitBackend?.(ENSURE_WAIT_MS)) ?? null
  if (!cfg) errors.push('引擎后端未就绪(等待超时),规则尚未停用')
  else {
    await serialByPlugin(pluginId, async () => {
      // 排队期间用户又把插件打开了(它的 setup 多半已经 ensure 过一轮)→ 这次禁用整个作废。
      if (usePluginStore.getState().activeIds.includes(pluginId)) return
      // 随包模板实例(含存成 w- 的)按 origin 认,前缀那一圈够不着 → 先 pause(不记 disabledBy,启用时 resume 开回)。
      // 先记「欠一次 resume」再发:发到一半失败,实例可能已关了几条,回来时照样要开回。失败进墓碑,边沿重放。
      if (isTemplatePluginId(pluginId)) {
        pendingResume.delete(pluginId)
        editOwed((o) => o.add(pluginId), TEMPLATES_PAUSED_KEY)
        try {
          await switchPluginTemplates(connectionTarget(cfg), pluginId, false, st.seq!)
        } catch (e) {
          // 409 = 引擎已见过更新的一次停用 / 启用(这次是旧的,没执行):销账。超时 / 别的失败留墓碑重放(同一 seq)。
          if ((e as { status?: number })?.status !== 409) errors.push(`templates: ${errMsg(e)}`)
        }
      }
      let list: Awaited<ReturnType<typeof getMuseTriggers>>
      try {
        list = await getMuseTriggers(connectionTarget(cfg))
      } catch (e) {
        errors.push(errMsg(e))
        return
      }
      for (const t of list) {
        if (!isPluginOwnedRule(pluginId, t.id) || !t.enabled) continue
        try {
          await saveMuseTrigger(connectionTarget(cfg), { ...triggerToUpsert(t), enabled: false })
        } catch (e) {
          errors.push(`${t.id}: ${errMsg(e)}`)
        }
      }
    })
  }
  // 身份守卫(同 ensure):等待期间墓碑被换人(第二次 disable)或作废(enable)→ 这份结果不许覆盖它。
  if (pendingDisable.get(pluginId) !== st) return
  if (errors.length) Object.assign(st, { at: Date.now(), errors, pending: false })
  else { // 关成了 = 没有欠账
    pendingDisable.delete(pluginId)
    editOwed((o) => o.delete(pluginId), RULES_OWED_KEY)
  }
}

/** 待停用墓碑的重放:节流同 ensure(≥30s/插件),但**刻意不封顶** —— 与 ensure 语义不对称:
 *  ensure 放弃了插件下次自己还会登记,最坏是「规则没登上」;disable 放弃了则是「用户以为停了、引擎里照跑」,
 *  是数据安全问题,不能靠次数熄火。收敛靠的是:关成了删记录 / 插件被重新启用即作废 / 每插件 30s 节流,
 *  且只在后端 !ok→ok 边沿触发(边沿本身就稀疏)。 */
function replayPendingDisables(): void {
  const now = Date.now()
  for (const [pluginId, st] of Array.from(pendingDisable)) {
    if (st.pending) continue
    if (now - st.lastReplayAt < ENSURE_REPLAY_MIN_GAP_MS) continue // 不看 replays:见上,停用不许因次数熄火
    st.replays += 1
    st.lastReplayAt = now
    void disablePluginRules(pluginId, true).catch((e) => console.warn(`[amadeus] plugin "${pluginId}" 停用规则重放失败`, e))
  }
}

/** 引擎认的模板插件 id(`automationTemplates.isTemplatePluginId`);别的 id 不会有模板实例,不发 pause / resume(发了只会 400 进墓碑)。 */
const isTemplatePluginId = (id: string): boolean => /^[a-z0-9-]+$/.test(id)
/** 「待开回」墓碑:插件停用时暂停过的模板实例,重新跑起来要 resume;后端不在 / 发失败留着,就绪边沿重放(同停用,不封顶)。
 *  新的一次停用作废它(pendingResume.delete + 重新记欠账)。 */
const pendingResume = new Map<string, PluginDisableState>()
export function getPluginResumeState(pluginId: string): PluginDisableState | null {
  return pendingResume.get(pluginId) ?? null
}

/** 插件又跑起来了 → 开回它停用时暂停的模板实例(只开没人认领的:用户自己关的、引擎停的不动)。
 *  只在欠着一次 resume 时调(TEMPLATES_PAUSED_KEY):别每次启动都去翻开关。只主窗发。 */
async function resumePluginTemplates(pluginId: string, replay = false): Promise<void> {
  ensureReadySubscription()
  const prev = replay ? pendingResume.get(pluginId) : null
  const st: PluginDisableState = { at: Date.now(), errors: [], replays: prev?.replays ?? 0, lastReplayAt: prev?.lastReplayAt ?? 0, pending: true, seq: prev?.seq ?? Date.now() }
  pendingResume.set(pluginId, st)
  const errors: string[] = []
  let cancelled = false
  const cfg = (await readTangu()?.waitBackend?.(ENSURE_WAIT_MS)) ?? null
  if (!cfg) errors.push('引擎后端未就绪(等待超时),模板自动化尚未开回')
  else {
    await serialByPlugin(pluginId, async () => {
      // 排队期间插件又被停了:这次开回作废(欠账留着,下次跑起来再开)
      if (!usePluginStore.getState().activeIds.includes(pluginId)) { cancelled = true; return }
      try {
        await switchPluginTemplates(connectionTarget(cfg), pluginId, true, st.seq!)
      } catch (e) {
        // 409 = 这次 resume 已经旧了(之后又有过停用 / 启用,由那一次负责):销账,不留墓碑
        if ((e as { status?: number })?.status !== 409) errors.push(errMsg(e))
      }
    })
  }
  if (pendingResume.get(pluginId) !== st) return
  if (cancelled) { pendingResume.delete(pluginId); return }
  if (errors.length) Object.assign(st, { at: Date.now(), errors, pending: false })
  else {
    pendingResume.delete(pluginId)
    editOwed((o) => o.delete(pluginId), TEMPLATES_PAUSED_KEY)
  }
}

function replayPendingResumes(): void {
  const now = Date.now()
  for (const [pluginId, st] of Array.from(pendingResume)) {
    if (st.pending || now - st.lastReplayAt < ENSURE_REPLAY_MIN_GAP_MS) continue
    st.replays += 1
    st.lastReplayAt = now
    void resumePluginTemplates(pluginId, true).catch((e) => console.warn(`[amadeus] plugin "${pluginId}" 开回模板自动化重放失败`, e))
  }
}

let externalInventoryLoaded = false
/** 外置插件至少装载过一次，部分可读的来源照常可用。 */
export const externalPluginsLoaded = (): boolean => externalInventoryLoaded
let inventoryComplete = false
/** Only a successful full scan can confirm an absent plugin was removed. */
export const externalInventoryComplete = (): boolean => inventoryComplete

// Kept out of the store API and the public sandbox hook. Only the sample window subscribes.
export let runSandboxDeepTrial: (request: DeepTrialRequest, deadline: number) => ReturnType<DeepTrialRunner>

/** 宿主可以拦下某个插件的提醒:返回 false = 它收下了 send,之后补弹还是丢掉由它定(frontend/src/businessPlace.ts)。 */
let noticeGate: ((pluginId: string, send: () => void) => boolean) | null = null
/** 插件要打开的 Space 被宿主收起来了:交给宿主去别处打开,true = 接了。 */
let openAside: ((spaceId: string) => boolean) | null = null
export const setPluginNoticeGate = (gate: typeof noticeGate, open: typeof openAside): void => { noticeGate = gate; openAside = open }

/** 插件写的模式短名 → 全名候选:只拼本包引擎插件名下的(引擎按安装目录名 / 包内引擎插件 id 认插件),指不到别家的模式。
 *  写错的名字、没有引擎插件 = 空数组。 */
function ownModeIds(get: () => { plugins: readonly AmadeusPlugin[] }, pluginId: string, mode: unknown): string[] {
  if (typeof mode !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(mode)) return []
  return ((get().plugins.find((p) => p.id === pluginId)?.bundle?.enginePlugins ?? []) as unknown[])
    .filter((x): x is string => typeof x === 'string' && !!x)
    .map((e) => `plugin:${e}/${mode}`).filter((id) => isPluginModeId(id))
}

export const usePluginStore = create<PluginState>((set, get) => {
  const makeContext = (pluginId: string): PluginContext => {
    liveScopes.get(pluginId)?.close() // 防守:没经 teardown 就重建 context 也不留旧账
    // 每个插件一份 app API(块表面可吊销)。关账时先杀它(ctx.app 变哑、块表面吊销、文件订阅收掉),
    // 旧代码持有的引用从此是哑的 —— 然后才逐条撤别的副作用。
    const { api: appApi, revokeSurface } = makeAppApi(pluginId, () => get().plugins.find((p) => p.id === pluginId)?.name || pluginId)
    const scope = createEffectScope(pluginId, () => {
      closeHost(scope)
      lastGesture.delete(pluginId) // 旧实例上的点击不许授权重载后的新实例(Codex 09-27)
      revokeSurface()
    })
    liveScopes.set(pluginId, scope)
    const owner = get().plugins.find(p => p.id === pluginId)!
    openHost(scope, owner.version, !!owner.dev)
    const local = dataFor(amadeus, scope)
    // ctx 级活性闸(ctx.app 的 alive 管不到 ctx.tangu / ctx.desk):吊销后 startChat 不再开对话、
    // registerCompanion 不再挂新伴随面、旧 handle 变哑。语言 / 模型 / 账号订阅、仪表盘 / 原生表 / 宿主 UI 挂载、
    // 字体、伴随面……插件自己能撤,但**最终责任人是宿主**:全记在 scope 上,关账统一撤(codex 评审 2026-08-14 起的纪律)。
    const ctxAlive = (): boolean => scope.alive()
    resetHostDenials(pluginId) // 这一次激活重新开始记「被宿主拒掉」(hostDenials.ts)
    /** 只有本机托管引擎才放行的接口被拒:报错原样抛给插件(插件可能按这串字判断),宿主另外留一条开发者看得到的记录
     *  (控制台 + 插件诊断,同一原因只记一次,见 hostDenials.ts)。原因按 tanguProbe 的同一套判定说;等引擎超时另算。 */
    const hostRefusal = (api: HostDenialApi, message: string, timedOut = false): Error => {
      const block = readTangu()?.hostExecutionBlock?.()
      // 'pending' = 启动早期配置还没读到就被拒:一会儿就有答案,不记(记成「引擎没及时就绪」会在托管模式就绪后还挂着,Codex 11-23)
      const code: HostDenialCode | null = timedOut || !block ? 'engine-unavailable' : block === 'pending' ? null : block
      if (code && ctxAlive()) noteHostDenial(pluginId, api, code)
      return new Error(message)
    }
    /** 模板钩子提示里点名用的插件显示名(当前语言)。 */
    const hookPluginName = (): string => { const p = get().plugins.find((x) => x.id === pluginId); return p ? pluginDisplayName(p, currentLocale()) : pluginId }
    // workspace.open 的插件这一半(第三期):只开自己的视图(类型名宿主拼命名空间)、层级白名单在 pluginLayer。
    const ownView = (viewId: string): ViewContribution | undefined => get().views.find((item) => item.pluginId === pluginId && item.item.id === viewId)?.item
    const openOwn = (viewId: string, params: Record<string, unknown> | undefined, opts: OpenOptions): Promise<OpenResult> =>
      hostWorkspaceOpen({ type: `plugin:${pluginId}:${viewId}`, params }, opts)
    // 浮在窗口里的卡一张记一笔账(同一张卡再开复用同一个 close,不重复记);卡收掉(谁收的都算)就划掉
    const ownedFloats = new Map<() => void, EffectHandle>()
    const ownFloat = (close: () => void, closed: Promise<void> | undefined): EffectHandle => {
      const had = ownedFloats.get(close)
      if (had) return had
      const h = scope.own('mount', close, 'workspace.open')
      ownedFloats.set(close, h)
      void closed?.then(() => { if (ownedFloats.get(close) === h) ownedFloats.delete(close); h.forget() })
      return h
    }
    // 设置零件两个挂载(整页 / 单件)同一条路:认领 el → 动态 import → 落地时 el 还归这次才挂;关账统一卸。
    type SettingsSurface = typeof import('./settingsPageSurface')
    const mountSettingsParts = <T, H extends { update(next: T): void; dispose(): void }>(
      kind: string, el: HTMLElement, value: T, check: (v: unknown) => void, mount: (m: SettingsSurface, value: T) => H,
    ): { update(next: T): void; dispose(): void } => {
      if (!ctxAlive()) return { update() {}, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError(`${kind === 'settingsPage' ? 'mountSettingsPage' : 'mountSettingsItem'} needs an HTMLElement`)
      check(value)
      let pending = value
      let mounted: H | null = null
      let cancelled = false
      const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, kind)
      const mine = cancelled ? () => false : claimHostMount(el) // 已吊销的上下文不许认领(同 mountChatBox)
      void import('./settingsPageSurface').then((m) => {
        if (cancelled) return
        if (!mine()) { dispose(); return }
        mounted = mount(m, pending)
      }).catch((e) => console.error(`[amadeus] plugin "${pluginId}" ${kind} mount failed`, e))
      return {
        update(next) { if (cancelled) return; check(next); pending = next; mounted?.update(next) },
        dispose,
      }
    }
    // ── 走查续八 8.14–8.19 / 8.22(2026-10-26):宿主替插件画的零件(对话框、工具栏控件、菜单、弹出层、空态、图标、视图头)。
    // 插件回调一律经 guard:停用之后不再调,抛错只记一行(不连坐宿主那棵树)。挂载都记在 scope 上,停用 / 重载统一收。
    const guard = <T,>(fn: () => T): T | undefined => {
      if (!ctxAlive()) return undefined
      try { return fn() } catch (e) { console.error(`[amadeus] plugin "${pluginId}" callback threw`, e); return undefined }
    }
    type PartsSurface = typeof import('./partsSurface')
    // 认领 el → 动态 import → 落地时 el 还归这次才挂(同 mountSettingsParts);句柄同步可用,落地前的 update 攒着。
    const mountPart = <T, H extends { update(patch: Partial<T>): void; dispose(): void }>(kind: string, el: HTMLElement, value: T, mount: (m: PartsSurface, value: T) => H): { update(patch: Partial<T>): void; dispose(): void } => {
      let pending = value
      let mounted: H | null = null
      let cancelled = false
      const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, kind)
      const mine = cancelled ? () => false : claimHostMount(el)
      void import('./partsSurface').then((m) => {
        if (cancelled) return
        if (!mine()) { dispose(); return }
        mounted = mount(m, pending)
      }).catch((e) => console.error(`[amadeus] plugin "${pluginId}" ${kind} mount failed`, e))
      return {
        update(patch) { if (cancelled || !patch || typeof patch !== 'object') return; pending = { ...pending, ...patch }; mounted?.update(patch) },
        dispose,
      }
    }
    const iconName = (v: unknown, where: string): string | undefined => {
      if (typeof v !== 'string' || !v) return undefined
      checkPluginIcon(pluginId, v, where)
      return v
    }
    const tidyMenu = (list: unknown): import('./contextMenuSurface').PluginMenuEntry[] => {
      const out: import('./contextMenuSurface').PluginMenuEntry[] = []
      for (const raw of (Array.isArray(list) ? list : []).slice(0, 200)) {
        if (!raw || typeof raw !== 'object') continue
        const it = raw as Record<string, unknown>
        if (it.separator === true) { if (out.length && out[out.length - 1].kind !== 'sep') out.push({ kind: 'sep' }); continue }
        if ('section' in it) { if (isPluginText(it.section)) out.push({ kind: 'head', label: it.section }); continue }
        if (typeof it.run !== 'function' || !isPluginText(it.label) || (typeof it.label === 'string' && !it.label.trim())) continue
        out.push({
          kind: 'item', label: typeof it.label === 'string' ? it.label.trim().slice(0, 80) : it.label, run: it.run as () => void,
          icon: iconName(it.icon, 'contextMenu'), ...(typeof it.shortcut === 'string' && it.shortcut ? { shortcut: it.shortcut.slice(0, 16) } : {}),
          ...(typeof it.checked === 'boolean' ? { checked: it.checked } : {}), disabled: !!it.disabled, danger: !!it.danger,
        })
      }
      // 小节标题后面没有行的、首尾和相邻的分隔线都去掉
      const kept = out.filter((e, i) => e.kind !== 'head' || out.slice(i + 1).find((n) => n.kind !== 'sep')?.kind === 'item')
      while (kept.length && kept[kept.length - 1].kind !== 'item') kept.pop()
      while (kept.length && kept[0].kind === 'sep') kept.shift()
      return kept
    }
    // 宿主样式的右键菜单(10-18,主页插件化 S7;8.16 起带图标 / 分隔 / 小节 / 快捷键、锚在按钮上、安卓原生抽屉)。
    // 动态 import 破环;形态错同步抛。插件停用后点菜单项不再调它的 run。keepOpen:点了不关(勾选清单连勾),插件用 update 换行。
    const uiContextMenu = (...args: unknown[]): import('./types').PluginMenuHandle => {
      let at: import('./contextMenuSurface').PluginMenuAt, items: unknown, opts: import('./types').PluginContextMenuOptions | undefined
      if (typeof args[0] === 'number') {
        const [x, y] = args as [number, number]
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(args[2])) throw new TypeError('contextMenu needs x, y and an item list')
        at = { x, y }; items = args[2]; opts = args[3] as typeof opts
      } else {
        const a = args[0] as { anchor?: unknown; align?: unknown; side?: unknown } | null
        if (!a || !(a.anchor instanceof HTMLElement) || !Array.isArray(args[1])) throw new TypeError('contextMenu needs x, y (or { anchor: element }) and an item list')
        at = { anchor: a.anchor, align: a.align === 'end' ? 'end' : 'start', side: a.side === 'top' ? 'top' : 'bottom' }; items = args[1]; opts = args[2] as typeof opts
      }
      const clean = tidyMenu(items)
      if (!ctxAlive() || !clean.some((e) => e.kind === 'item')) return Object.assign(() => {}, { update() {} })
      const point = capturePointMenu(scope, at, opts)
      let menu: import('./contextMenuSurface').PluginMenuHandle | null = null, cancelled = false, latest = clean
      const onClose = typeof opts?.onClose === 'function' ? opts.onClose : undefined
      const dispose = scope.own('mount', () => {
        cancelled = true
        if (menu) menu()
        else point?.close()
      }, 'contextMenu')
      void import('./contextMenuSurface').then((m) => {
        if (cancelled) return
        menu = m.openPluginContextMenu(at, latest, (run) => { guard(run) },
          () => { dispose.forget(); if (onClose) guard(onClose) }, // 自己关掉的(Esc / 点外面 / 点了某项)从账上划掉,别攒到停用(Codex 评审)
          { keepOpen: opts?.keepOpen === true, owner: pluginId, ...(point && { point }) })
      }).catch((e) => {
        point?.close()
        console.error(`[amadeus] plugin "${pluginId}" context menu failed`, e)
      })
      return Object.assign(() => dispose(), {
        update: (next: unknown) => {
          if (cancelled || !ctxAlive()) return
          const c = tidyMenu(next)
          if (!c.some((e) => e.kind === 'item')) { dispose(); return }
          latest = c // 菜单还在路上(动态 import 没回来)时也算数
          menu?.update(c)
        },
      })
    }
    const uiOpenDialog = (o: import('./types').PluginDialogOptions): import('./types').PluginDialogHandle => {
      if (!o || typeof o !== 'object' || !isPluginText(o.title)) throw new TypeError('openDialog needs { title }')
      if (o.mount != null && typeof o.mount !== 'function') throw new TypeError('openDialog mount must be a function')
      if (!ctxAlive()) return { update() {}, close() {}, dispose() {} }
      let surf: import('./partsSurface').DialogSurface | null = null, cancelled = false
      const pending = { ...o, width: o.width === 'md' ? 'md' as const : 'sm' as const }
      const dispose = scope.own('mount', () => { cancelled = true; surf?.close() }, 'dialog')
      void import('./partsSurface').then((m) => {
        if (cancelled) return
        // 最后一个参数:整个对话框记作本插件的表面(ctx.ui.capture / record 的归属,宿主登记、不靠 DOM 属性)
        surf = m.openPluginDialog(pending, guard, () => { dispose.forget(); if (typeof pending.onClose === 'function') guard(pending.onClose) }, 'primary', pluginId)
        if (cancelled) surf.close() // mount 里同步停用了插件 / 关了:那时 surf 还没赋值
      }).catch((e) => console.error(`[amadeus] plugin "${pluginId}" dialog failed`, e))
      return {
        update(patch) { if (cancelled || !patch || typeof patch !== 'object') return; Object.assign(pending, patch); surf?.update(patch) },
        close: () => dispose(),
        dispose: () => dispose(),
      }
    }
    const uiConfirm = (o: import('./types').PluginConfirmOptions): Promise<boolean> => {
      if (!o || typeof o !== 'object' || !isPluginText(o.title)) throw new TypeError('confirm needs { title }')
      if (!ctxAlive()) return Promise.resolve(false)
      const ctl = new AbortController()
      const dispose = scope.own('mount', () => ctl.abort(), 'confirm')
      return import('./partsSurface').then((m) => m.confirmPlugin(o, guard, ctl.signal, undefined, pluginId)) // 确认框也记作本插件的表面
        .then((v) => v && ctxAlive(), () => false)
        .finally(() => dispose.forget())
    }
    const checkControl = (c: unknown): import('./types').PluginToolbarControl => {
      const o = c as import('./types').PluginToolbarControl
      if (!o || typeof o !== 'object' || (o.type !== 'segmented' && o.type !== 'select')) throw new TypeError("mountControl needs { type: 'segmented' | 'select', … }")
      if (o.size != null && o.size !== 'toolbar') throw new TypeError("mountControl size is 'toolbar'")
      if (!Array.isArray(o.options) || o.options.some((x) => !x || typeof x.value !== 'string' || !isPluginText(x.label))) throw new TypeError('mountControl options need { value, label }')
      if (o.type === 'segmented' && (o.options.length < 2 || o.options.length > 5)) throw new RangeError('a segmented control takes 2–5 options (use a select for more)')
      if (!o.options.length) throw new RangeError('mountControl needs at least one option')
      if (typeof o.onChange !== 'function') throw new TypeError('mountControl needs onChange')
      for (const x of o.options) iconName(x.icon, 'mountControl')
      return { ...o, value: typeof o.value === 'string' ? o.value : o.options[0].value }
    }
    const checkEmpty = (o: unknown): import('./types').PluginEmptyState => {
      const e = o as import('./types').PluginEmptyState
      if (!e || typeof e !== 'object' || !isPluginText(e.title)) throw new TypeError('mountEmptyState needs { title }')
      iconName(e.icon, 'mountEmptyState'); iconName(e.action?.icon, 'mountEmptyState')
      if (e.examples !== undefined && !Array.isArray(e.examples)) throw new TypeError('mountEmptyState examples must be an array')
      return e
    }
    // 网页卡片卡身(10-28,网页卡片 A + D):形状错同步抛;按钮行 / 菜单行整理成宿主形状,update 的补丁同样整理。
    const tidyCardActs = (list: unknown, where: string): import('./types').PluginWebCardAction[] | undefined => {
      if (list === undefined || list === null) return undefined // null = 清掉
      if (!Array.isArray(list)) throw new TypeError(`mountWebCard ${where} must be an array`)
      return list.filter((a) => a && typeof a === 'object' && isPluginText(a.label) && typeof a.run === 'function').slice(0, 6).map((a) => {
        iconName(a.icon, 'mountWebCard')
        return { label: a.label, run: a.run, ...(typeof a.icon === 'string' ? { icon: a.icon } : {}), ...(a.variant === 'primary' || a.variant === 'danger' ? { variant: a.variant } : {}), disabled: !!a.disabled }
      })
    }
    const tidyWebCard = (o: Record<string, unknown>, whole: boolean): Partial<import('./partsSurface').HostWebCard> => {
      const out: Record<string, unknown> = {}
      if (whole || 'name' in o) { if (!isPluginText(o.name)) throw new TypeError('mountWebCard needs { name }'); out.name = o.name }
      if ('layout' in o) out.layout = o.layout === 'row' ? 'row' : 'card'
      if ('status' in o) {
        const st = o.status as Record<string, unknown> | null | undefined
        out.status = st && typeof st === 'object' && isPluginText(st.label)
          ? { label: st.label, ...(['ok', 'muted', 'danger'].includes(st.tone as string) ? { tone: st.tone } : {}), ...(['running', 'stopped', 'failed'].includes(st.dot as string) ? { dot: st.dot } : {}) }
          : undefined
      }
      if ('address' in o) {
        const a = o.address as Record<string, unknown> | null | undefined
        out.address = a && typeof a === 'object' && typeof a.text === 'string' && a.text
          ? { text: a.text.slice(0, 500), icon: a.icon === 'file' ? 'file' : 'globe', struck: !!a.struck, muted: !!a.muted }
          : undefined
      }
      if ('note' in o) out.note = isPluginText(o.note) ? o.note : undefined
      if ('thumbnail' in o) {
        const th = o.thumbnail as Record<string, unknown> | null | undefined
        out.thumbnail = th && typeof th === 'object' && typeof th.url === 'string' && /^https?:\/\//i.test(th.url)
          ? { url: th.url.slice(0, 2048), ...(typeof th.version === 'string' || typeof th.version === 'number' ? { version: String(th.version).slice(0, 200) } : {}) }
          : null
      }
      if ('placeholderIcon' in o) out.placeholderIcon = iconName(o.placeholderIcon, 'mountWebCard')
      if ('actions' in o) out.actions = tidyCardActs(o.actions, 'actions')
      if ('trailing' in o) out.trailing = tidyCardActs(o.trailing, 'trailing')
      if ('menu' in o) out.menu = o.menu === undefined ? undefined : tidyMenu(o.menu)
      return out
    }
    const chatParts = readTangu()?.chatParts
    const splitChatText = readTangu()?.splitChatText
    const uiMountWebCard = (el: HTMLElement, o: import('./types').PluginWebCard): { update(patch: Partial<import('./types').PluginWebCard>): void; dispose(): void } => {
      if (!ctxAlive()) return { update() {}, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError('mountWebCard needs an HTMLElement')
      if (!o || typeof o !== 'object') throw new TypeError('mountWebCard needs { name }')
      const h = mountPart('webCard', el, tidyWebCard(o as never, true) as import('./partsSurface').HostWebCard, (m, v) => m.mountPluginWebCard(el, v, guard))
      return { update: (patch) => { if (patch && typeof patch === 'object') h.update(tidyWebCard(patch as never, false)) }, dispose: h.dispose }
    }
    // 插件网页表面(2026-11-15,shared/pluginSurface.ts):一个 <webview>,分区由宿主按插件 id 起;主进程见分区名对、地址是本机
    // 才给这个分区,否则钉回内置浏览器那个。同步挂(不用认领 el:没有动态 import 要等)。
    const uiMountWebSurface = (el: HTMLElement, o: import('./types').PluginWebSurfaceOptions): import('./types').PluginWebSurfaceHandle => {
      const dead = { navigate() {}, reload() {}, focus() {}, dispose() {} }
      if (!ctxAlive()) return dead
      if (!(el instanceof HTMLElement)) throw new TypeError('mountWebSurface needs an HTMLElement')
      if (!o || !isLoopbackHttpUrl(o.url)) throw new TypeError('mountWebSurface needs a loopback http(s) url (127.0.0.1, localhost or [::1])')
      type Guest = HTMLElement & { reload(): void; getURL(): string }
      const view = document.createElement('webview') as Guest
      view.setAttribute('partition', pluginSurfacePartitionFor(pluginId, o.partition))
      view.setAttribute('src', o.url)
      view.className = 'plugin-web-surface'
      view.style.cssText = 'display:flex;flex:1 1 auto;width:100%;height:100%;min-height:0;border:0'
      let ready = false
      view.addEventListener('dom-ready', () => { ready = true }, { once: true })
      const onFail = (ev: Event): void => {
        const e = ev as Event & { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean }
        if (!e.isMainFrame || e.errorCode === -3) return // -3 = 被下一次跳转顶掉
        if (typeof o.onLoadFail === 'function') guard(() => o.onLoadFail!({ url: e.validatedURL, code: e.errorCode, description: e.errorDescription }))
      }
      view.addEventListener('did-fail-load', onFail)
      el.append(view)
      const dispose = scope.own('mount', () => { view.removeEventListener('did-fail-load', onFail); view.remove() }, 'webSurface')
      return {
        navigate(url) {
          if (!ctxAlive()) return
          // '#…' 只换页面当前地址的 # 那段:同一个页面里跳、不重载。照页面此刻的地址算(登录后页面自己去掉了查询串也对得上)
          if (typeof url === 'string' && url.startsWith('#')) {
            const cur = (ready ? view.getURL() : '') || view.getAttribute('src') || o.url
            url = cur.split('#')[0] + url
          }
          if (!isLoopbackHttpUrl(url)) throw new TypeError('mountWebSurface only loads loopback http(s) addresses')
          if (view.getAttribute('src') === url && ready) view.reload()
          else view.setAttribute('src', url)
        },
        reload() { if (ctxAlive() && ready) view.reload() },
        focus() { if (ctxAlive()) view.focus() },
        dispose,
      }
    }
    /** 宿主的播放器,放用户允许过的网站上的视频。和 ctx.sites 同在:两样都靠同一枚印章。 */
    const watchAnswers = (cb: () => void): (() => void) => watchSites((id) => { if (id === pluginId) cb() })
    const uiMountVideoPlayer = (el: HTMLElement, o: import('./types').PluginVideoPlayerOptions): import('./types').PluginVideoPlayerHandle => {
      const idle: import('./types').PluginVideoState = { phase: 'opening', position: 0, duration: null }
      const noFrame = (): Promise<never> => Promise.reject(Object.assign(new Error('player_no_frame'), { code: 'player_no_frame' }))
      if (!ctxAlive()) return { update() {}, play() {}, pause() {}, seek() {}, state: () => idle, capture: noFrame, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError('mountVideoPlayer needs an HTMLElement')
      let mounted: import('./types').PluginVideoPlayerHandle | null = null, cancelled = false, pending = o
      const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'videoPlayer')
      const mine = claimHostMount(el)
      void import('./videoPlayerSurface').then((m) => {
        if (cancelled) return
        if (!mine()) { dispose(); return }
        mounted = m.mountPluginVideoPlayer(el, pending, {
          call: sitesCall!, alive: ctxAlive, watch: watchVideo,
          onDispose() { cancelled = true; mounted = null; dispose.forget() },
        })
      }).catch((e) => { dispose(); console.error(`[amadeus] plugin "${pluginId}" videoPlayer mount failed`, e) })
      return {
        update(patch) { if (cancelled || !patch || typeof patch !== 'object') return; if (mounted) mounted.update(patch); else pending = { ...pending, ...patch } },
        play: () => mounted?.play(), pause: () => mounted?.pause(), seek: (at) => mounted?.seek(at), state: () => mounted?.state() ?? idle,
        capture: (opts) => mounted?.capture?.(opts) ?? noFrame(),
        dispose,
      }
    }
    const uiMountSurface = (el: HTMLElement, options: import('./types').PluginSurfaceOptions): import('./types').PluginSurfaceHandle => {
      if (!ctxAlive()) return { update() {}, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError('mountSurface needs an HTMLElement')
      const validate = (o: typeof options, previous?: HTMLElement): typeof options => {
        if (!o || !['card', 'group', 'list'].includes(o.type) ||
          (o.elevation !== undefined && !['flat', 'low', 'raised'].includes(o.elevation))) {
          throw new TypeError('mountSurface needs a valid type and elevation')
        }
        if (!(o.content instanceof HTMLElement) || o.content.contains(el) || (o.content !== previous && o.content.parentNode)) {
          throw new TypeError('mountSurface needs a detached content element')
        }
        return { type: o.type, elevation: o.elevation, content: o.content }
      }
      let current = validate(options)
      let disposed = false
      const h = mountPart('surface', el, current, (m, v) => m.mountPluginSurface(el, v))
      return {
        update(patch) {
          if (disposed || !ctxAlive() || !patch) return
          current = validate({ ...current, ...patch }, current.content)
          h.update(current)
        },
        dispose() { disposed = true; h.dispose() },
      }
    }
    const uiMountControl = (el: HTMLElement, c: import('./types').PluginToolbarControl): import('./types').PluginControlHandle => {
      if (!ctxAlive()) return { update() {}, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError('mountControl needs an HTMLElement')
      const clean = checkControl(c)
      const h = mountPart('control', el, clean, (m, v) => m.mountPluginControl(el, v, guard))
      return { update: (patch) => { if (patch && typeof patch === 'object') { checkControl({ ...clean, ...patch, type: clean.type }); h.update(patch as Partial<typeof clean>) } }, dispose: h.dispose }
    }
    const uiMountEmptyState = (el: HTMLElement, o: import('./types').PluginEmptyState): { update(patch: Partial<import('./types').PluginEmptyState>): void; dispose(): void } => {
      if (!ctxAlive()) return { update() {}, dispose() {} }
      if (!(el instanceof HTMLElement)) throw new TypeError('mountEmptyState needs an HTMLElement')
      return mountPart('emptyState', el, checkEmpty(o), (m, v) => m.mountPluginEmptyState(el, v, guard))
    }
    const uiPopover = (anchor: HTMLElement, o: import('./types').PluginPopoverOptions): { update(): void; dispose(): void } => {
      if (!(anchor instanceof HTMLElement) || !o || typeof o.mount !== 'function') throw new TypeError('popover needs an anchor element and { mount(el) }')
      if (!ctxAlive()) return { update() {}, dispose() {} }
      let pop: { update(): void; close(): void } | null = null, cancelled = false
      const dispose = scope.own('mount', () => { cancelled = true; pop?.close() }, 'popover')
      void import('./partsSurface').then((m) => {
        if (cancelled) return
        pop = m.openPluginPopover(anchor, o, guard, () => { dispose.forget(); if (typeof o.onClose === 'function') guard(o.onClose) }, pluginId) // 最后一个参数:popover 记作本插件的表面
        if (cancelled) pop.close()
      }).catch((e) => console.error(`[amadeus] plugin "${pluginId}" popover failed`, e))
      return { update: () => pop?.update(), dispose: () => dispose() }
    }
    const uiIcon = (name: string, opts?: { size?: number }): SVGSVGElement | null => {
      if (!checkPluginIcon(pluginId, name, 'ctx.ui.icon')) return null
      return pluginIconElement(name, typeof opts?.size === 'number' ? opts.size : 16)
    }
    const uiSetViewHead = (el: HTMLElement, opts?: import('./types').PluginViewHeadOptions): import('./types').PluginViewHeadHandle => {
      if (!ctxAlive()) return { update() {}, actions: document.createElement('div'), dispose() {} }
      if (opts?.title != null && !isPluginText(opts.title)) throw new TypeError('setViewHead title must be a string, a function or { zh, en }')
      return setPluginViewHead(el, opts, (d) => scope.own('mount', d, 'viewHead'))
    }
    // 8.22 A:一个带类型的入口,给 React / Vue 插件在 ref 上挂宿主零件(只传数据,拿不到宿主组件本身)。
    const uiMount = (name: string, el: HTMLElement, props: Record<string, unknown>): { update(patch: Record<string, unknown>): void; dispose(): void } => {
      if (!(el instanceof HTMLElement)) throw new TypeError('mount needs an HTMLElement')
      const p = (props && typeof props === 'object' ? props : {}) as Record<string, unknown>
      switch (name) {
        case 'menu': {
          const h = uiContextMenu({ anchor: p.anchor instanceof HTMLElement ? p.anchor : el, align: p.align, side: p.side }, p.items, { keepOpen: p.keepOpen === true, onClose: p.onClose as (() => void) | undefined })
          return { update: (patch) => { if (Array.isArray(patch?.items)) h.update?.(patch.items as never) }, dispose: () => h() }
        }
        case 'popover': {
          const h = uiPopover(p.anchor instanceof HTMLElement ? p.anchor : el, p as never)
          return { update: () => h.update(), dispose: h.dispose }
        }
        case 'dialog': {
          const h = uiOpenDialog(p as never)
          return { update: (patch) => h.update(patch as never), dispose: h.dispose }
        }
        case 'segmented': case 'select':
          return uiMountControl(el, { ...p, type: name } as never) as never
        case 'emptyState':
          return uiMountEmptyState(el, p as never) as never
        case 'webCard':
          return uiMountWebCard(el, p as never) as never
        case 'icon': {
          let svg: SVGSVGElement | null = null
          const draw = (q: Record<string, unknown>): void => { svg?.remove(); svg = uiIcon(String(q.name ?? ''), { size: q.size as number }); if (svg) el.append(svg) }
          let cur = p
          draw(cur)
          let gone = false
          const dispose = scope.own('mount', () => { gone = true; svg?.remove(); svg = null }, 'icon')
          return { update: (patch) => { if (!gone && ctxAlive()) { cur = { ...cur, ...patch }; draw(cur) } }, dispose: () => dispose() }
        }
        default: throw new TypeError(`ctx.ui.mount: unknown part "${String(name)}" (menu, popover, dialog, segmented, select, emptyState, webCard, icon)`)
      }
    }
    // agent 自建 Space 读写自家数据(2026-09-27):**只注入给 agent-<slug> 插件**(来源 <tangu>/agents/<slug>/Space/,
    // plugin.agent = slug),只能碰它自己这个 agent;探针缺这条(纯 Amadeus 壳 / 台架)或该 agent 没有数据源 → 整个不注入。
    // 写只在用户刚在**它自己的视图里**点过之后放行:插件代码是 agent 自己写的,不许它不经点击替用户处理 TODO ——
    // 完成 / 忽略会以「用户处理了」的 [feedback] 回到 agent 日志,自己点自己 = 伪造反馈,它下个周期就按假信号校准。
    // ⚠️这防的是「顺手写个定时器 / 挂载时就标掉」这类失误,**不是安全边界**:插件与宿主同一个渲染进程,
    // 存心作恶的代码能拦 fetch 拿令牌直调引擎、能包 Function 截别的插件的 ctx(Codex 09-27)—— 要隔离得上 iframe / 独立进程。
    const agentSurface = (): { agent?: PluginContext['agent'] } => {
      const slug = get().plugins.find((p) => p.id === pluginId)?.agent
      const self = slug ? readTangu()?.agentSelf?.(slug) : null
      if (!slug || !self) return {}
      const alive = <T,>(f: () => Promise<T>): Promise<T> => (ctxAlive() ? f() : Promise.reject(new Error('plugin disabled')))
      // 订阅:有人订才轮询,状态键(在跑 / 上次周期 / 休眠 / 待批数 / 待办数)变了才回调;updateTodo 之后立刻补一次。
      const listeners = new Set<() => void>()
      let timer: ReturnType<typeof setInterval> | null = null
      let lastKey: string | null = null
      const fire = (): void => {
        for (const cb of Array.from(listeners)) {
          // reportError = 当成未捕获错误派给窗口(同时打控制台):订阅回调是 agent Space 的代码,吞成一行日志它就永远不知道
          try { cb() } catch (e) { if (typeof globalThis.reportError === 'function') globalThis.reportError(e); else console.error(`[amadeus] plugin "${pluginId}" ctx.agent subscriber failed`, e) }
        }
      }
      const check = async (): Promise<void> => {
        if (!ctxAlive() || !listeners.size) return
        const [st, pending] = await Promise.all([self.status().catch(() => null), self.todos('pending').catch(() => null)])
        if (!st || !pending || !ctxAlive()) return
        // 待办按 id 比而不是按条数:别处忽略一条、同时新长出一条,条数不变也得回调
        const key = `${st.running}|${st.lastCycleAt}|${st.sleepUntil}|${st.pendingApprovals}|${pending.map((t) => t.id).sort().join(',')}`
        if (lastKey !== null && key !== lastKey) fire()
        lastKey = key
      }
      const gesture = (): boolean => Date.now() - (lastGesture.get(pluginId) ?? 0) <= GESTURE_WINDOW_MS
      return {
        agent: {
          slug,
          status: () => alive(() => self.status()),
          todos: (status) => alive(() => self.todos(status)),
          updateTodo: (id, status) => {
            if (status !== 'done' && status !== 'dismissed') return Promise.reject(new Error("status must be 'done' or 'dismissed'"))
            // 调用那一刻判:本插件视图里 1.5 秒内有过真实点击 / 按键;定时器 / 挂载时 / 别处的点击一律拒
            if (!gesture()) return Promise.reject(new Error('ctx.agent.updateTodo only works right after the user clicks inside your own view (call it from a click handler)'))
            // alive 传进去:等后端就绪那一拍里插件被停用,就别再把写发出去
            return alive(() => self.updateTodo(String(id), status, ctxAlive)).then(() => { if (ctxAlive()) fire() })
          },
          schedule: () => alive(() => self.schedule()),
          library: {
            list: () => alive(() => self.libraryList()),
            read: (path: string) => alive(() => self.libraryRead(String(path))),
          },
          subscribe: (cb: () => void) => {
            if (!ctxAlive()) return () => {}
            listeners.add(cb)
            if (!timer) { void check(); timer = setInterval(() => void check(), AGENT_POLL_MS) }
            return scope.own('subscription', () => {
              listeners.delete(cb)
              if (!listeners.size && timer) { clearInterval(timer); timer = null; lastKey = null }
            }, 'agent')
          },
        },
      }
    }
    // 本机那份插件数据(主进程 / 手机宿主各自落盘);两样都有才谈得上同步
    /** 这个插件实例的 ctx.loadData 读不出来过(之后读成功了也不清,到插件重新加载为止):读失败的那个视图手里
     *  可能仍是默认值,它之后的保存不能当「本机更新」同步。见 saveData。 */
    let lastLoadUnreadable = false
    const localData: LocalData | null = amadeus?.readPluginData && amadeus?.writePluginData
      ? {
          read: () => readLocalPluginData(pluginId, () => local.readPluginData!(pluginId)),
          // Only the upload queue gets this read, bound to this plugin's local file.
          readForPush: () => readLocalPluginData(pluginId, () => dataFor(amadeus).readPluginData!(pluginId)),
          // 同步拉下来的云端那份不是合法 JSON(老版本可能把读坏的本机文件推上去过)→ 不写,本机这份不被它盖掉
          write: (text, opts) => !isJsonText(text)
            ? Promise.reject(new Error(`Refusing to store non-JSON data for plugin "${pluginId}"`))
            : opts?.backup ? local.writePluginData!(pluginId, text, { backup: true }) : local.writePluginData!(pluginId, text),
        }
      : null
    const hostAccount = hostTangu()?.account ?? desktopAccount(hostTangu())
    const scopedAccount: PluginContext['account'] = hostAccount ? {
      status: async () => { const value = ctxAlive() ? await hostAccount.status() : { loggedIn: false }; return ctxAlive() ? value : { loggedIn: false } },
      login: () => ctxAlive() ? hostAccount.login() : Promise.reject(new Error('plugin disabled')),
      logout: () => ctxAlive() ? hostAccount.logout() : Promise.reject(new Error('plugin disabled')),
      async request(path, init = {}) {
        if (!ctxAlive()) throw new Error('plugin disabled')
        const ctl = new AbortController(), outer = init.signal
        const abort = () => ctl.abort()
        if (outer?.aborted) abort(); else outer?.addEventListener('abort', abort, { once: true })
        const stop = scope.own('request', abort, 'account')
        const cleanup = () => { stop.forget(); outer?.removeEventListener('abort', abort) }
        try {
          const response = await hostAccount.request(path, { ...init, signal: ctl.signal })
          return leaseAccountResponse(response, () => {
            if (!ctxAlive() || ctl.signal.aborted) throw new Error('plugin disabled or request aborted')
          }, cleanup, ctl.signal)
        } catch (e) { cleanup(); throw e }
      },
      ...(hostAccount.saveDownload ? { saveDownload: (blob: Blob, name: string) => ctxAlive()
        ? hostAccount.saveDownload!(blob, name) : Promise.resolve({ ok: false, error: 'plugin disabled' }) } : {}),
      // Built here, over the scoped request, so all three hosts answer alike and teardown revokes it with the rest.
      entitlements: () => readEntitlement((path) => scopedAccount!.request(path), get().plugins.find((p) => p.id === pluginId)?.entitlement),
      subscribe: (listener) => ctxAlive() ? scope.own('subscription', hostAccount.subscribe((status) => {
        if (ctxAlive()) listener(status)
      }), 'account') : () => {},
    } : undefined
    // ctx.net(2026-11-16+):只有本机桌面的主进程能代请求(web / 手机 / Unit 设备页的 amadeus 桥没有这一项 → 不注入)。
    // 白名单不在这里判:主进程按 pluginId 读磁盘上的 manifest(这一侧递什么都不算数)。停用后在途的请求一律作废。
    const netBridge = amadeus?.pluginNetRequest
    const download: PluginNetApi['download'] = amadeus?.pluginNetDownload && amadeus.pluginNetDownloadCancel ? async (url, path, opts = {}) => {
      const { signal, onProgress, maxBytes } = opts
      const stopped = (): Error => signal?.aborted ? new DOMException('The download was cancelled', 'AbortError')
        : Object.assign(new Error('plugin disabled'), { name: 'PluginNetError', code: 'net_failed' as const })
      if (signal?.aborted || !ctxAlive()) throw stopped()
      const id = crypto.randomUUID(), root = usePageStore.getState().vaultRoot
      // 换库途中桥会同步抛;那时桥自己会停掉所有下载
      const cancel = (): void => { try { void amadeus.pluginNetDownloadCancel!(id).catch(() => {}) } catch { /* 桥在停 */ } }
      const release = scope.own('request', cancel, 'net.download')
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        const r = await amadeus.pluginNetDownload!(id, pluginId, String(url), path, maxBytes == null ? {} : { maxBytes }, onProgress && ((p) => {
          if (ctxAlive() && !signal?.aborted) { try { onProgress(p) } catch (e) { console.error(`[amadeus] plugin "${pluginId}" onProgress failed`, e) } }
        }))
        if (r.ok && root) markPluginCreated(pluginId, r.path, root)
        // 文件已经进库就按成功返回,哪怕插件刚好停用:reject 的意思是「什么都没留下」
        if (!r.ok && (r.aborted || !ctxAlive())) throw stopped()
        if (!r.ok) throw Object.assign(new Error(r.message || r.code), { name: 'PluginNetError', code: r.code }, r.status != null ? { status: r.status } : {})
        return { path: r.path, bytes: r.bytes, contentType: r.contentType }
      } finally {
        release.forget()
        signal?.removeEventListener('abort', cancel)
        dropListCache()
      }
    } : undefined
    // ctx.sites:清单写了 userSites、又领到了启用印章的才有。印章认人,所以允许过的网站只有它自己用得上。
    const sitesCall = get().plugins.find((p) => p.id === pluginId)?.userSites === true ? sitesFor(scope) : null
    const sites = sitesCall ? createSitesApi({
      call: sitesCall, alive: ctxAlive,
      own: (kind, off) => scope.own(kind, off, 'sites'),
      watch: watchAnswers,
    }) : undefined
    const net: PluginNetApi | undefined = netBridge ? {
      request: async (url, init) => {
        const dead = (): Error => Object.assign(new Error('plugin disabled'), { code: 'net_failed' as const })
        if (!ctxAlive()) throw dead()
        const send: typeof netBridge = sitesCall ? (_id, u, i) => sitesCall('net', u, i) as ReturnType<typeof netBridge> : netBridge
        const r = await send(pluginId, String(url), init == null ? undefined : {
          ...(init.method != null ? { method: init.method } : {}),
          ...(init.headers != null ? { headers: init.headers } : {}),
          ...(init.body != null ? { body: init.body } : {}),
          ...(init.timeoutMs != null ? { timeoutMs: init.timeoutMs } : {}),
        })
        if (!ctxAlive()) throw dead()
        if (!r.ok) throw Object.assign(new Error(r.message || r.code), { name: 'PluginNetError', code: r.code }, r.host ? { host: r.host } : {})
        const bytes = r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes as ArrayLike<number>)
        let text: string | null = null
        const readText = (): string => (text ??= new TextDecoder().decode(bytes))
        return { status: r.status, headers: { ...r.headers }, bytes, url: r.url, text: readText, json: <T,>() => JSON.parse(readText()) as T }
      },
      // 存进当前本机智库:在线智库上整个方法不存在,切库之后跟着变,所以是 getter
      get download() { return usePageStore.getState().vaultRoot && !usePageStore.getState().vaultRoot!.startsWith('cloud://') ? download : undefined },
    } : undefined
    // ctx.secrets(2026-11-24+,electron/pluginSecrets.ts):只有本机桌面(主进程有 safeStorage)。码原样还原(读失败 ≠ 空)。
    const secretsBridge = amadeus?.pluginSecrets
    const secrets: PluginSecretsApi | undefined = secretsBridge ? (() => {
      const call = async <T,>(op: 'get' | 'set' | 'delete' | 'has' | 'keys', key?: unknown, value?: unknown): Promise<T> => {
        const dead = (): Error => Object.assign(new Error('plugin disabled'), { code: 'secrets_failed' as const })
        if (!ctxAlive()) throw dead()
        const r = await secretsBridge(op, pluginId, key as string | undefined, value as string | undefined)
        if (!ctxAlive()) throw dead()
        if (!r.ok) throw Object.assign(new Error(r.message || r.code), { name: 'PluginSecretsError', code: r.code })
        return r.value as T
      }
      return {
        get: (key) => call<string | null>('get', key),
        set: (key, value) => call<null>('set', key, value).then(() => undefined),
        delete: (key) => call<null>('delete', key).then(() => undefined),
        has: (key) => call<boolean>('has', key),
        keys: () => call<string[]>('keys'),
      }
    })() : undefined
    // 翻译引擎与本机翻译选择(2026-11-24+,translationEngines.ts):和 ctx.tangu.translate 同一道门。停用 / 重载 → 撤销登记、退订。
    const translationHost = !!readTangu()?.complete
    // id → 这次登记的令牌:同 id 重登记后,旧的撤销函数不许把新登记的归属也抹掉(Codex 评审 #6)
    const ownEngines = new Map<string, object>()
    const translationApi: PluginTranslationApi | undefined = translationHost ? {
      current: async () => {
        const key = chosenEngineKey()
        const e = findTranslationEngine(key)
        const model = (await readTangu()?.translateModelInfo?.().catch(() => null)) ?? { name: '' }
        return { engine: e ? { pluginId: e.pluginId, id: e.id, name: e.name() } : null, model }
      },
      use: async (id) => {
        if (!ctxAlive()) throw new Error('plugin disabled')
        if (id == null) { setChosenEngine(null); return }
        if (typeof id !== 'string' || !ownEngines.has(id) || !findTranslationEngine(engineKey(pluginId, id))) throw new Error(`ctx.translation.use: "${String(id)}" is not an engine this plugin registered`)
        setChosenEngine(engineKey(pluginId, id))
      },
      subscribe: (cb) => {
        if (!ctxAlive() || typeof cb !== 'function') return () => {}
        return scope.own('subscription', subscribeTranslationChoice(() => { if (ctxAlive()) { try { cb() } catch { /* 插件回调抛错不打断别人 */ } } }), 'translation')
      },
    } : undefined
    const registerEngine: PluginContext['registerTranslationEngine'] = translationHost ? (def) => {
      if (!ctxAlive()) return () => {}
      if (!def || typeof def !== 'object' || typeof def.id !== 'string' || !ENGINE_ID_RE.test(def.id) || !isPluginText(def.name) || typeof def.translate !== 'function' || (def.ready != null && typeof def.ready !== 'function')) {
        console.warn(`[amadeus] 插件 ${pluginId} 的 registerTranslationEngine 缺 id(小写字母数字和 -,≤32)/ name / translate,已忽略`)
        return () => {}
      }
      const id = def.id
      const token = {}
      ownEngines.set(id, token)
      const off = hostRegisterEngine(pluginId, {
        id, name: def.name,
        ready: def.ready ? () => !!ctxAlive() && def.ready!() !== false : () => !!ctxAlive(),
        translate: (req) => {
          if (!ctxAlive()) return Promise.reject(new Error('plugin disabled'))
          return Promise.resolve(def.translate({ text: req.text, to: req.to, ...(req.before ? { before: req.before } : {}), signal: req.signal }))
        },
      })
      const release = scope.own('subscription', () => { if (ownEngines.get(id) === token) ownEngines.delete(id); off() }, 'translationEngine')
      return release
    } : undefined
    // 剪贴板与真实文件(2026-12-24):只有本机 Electron 桌面有桥;剪贴板还要清单声明,主进程再核一遍盘上的清单
    const caps = get().plugins.find((p) => p.id === pluginId)?.capabilities ?? []
    const clipboardApi = isElectronHost() && caps.includes('clipboard')
      ? createClipboardApi({ pluginId, capabilities: caps, alive: ctxAlive, own: (off) => scope.own('subscription', off, 'clipboard') }) : undefined
    const filesApi = isElectronHost() ? createFilesApi(ctxAlive) : undefined
    const ctx: PluginContext = {
    app: appApi,
    account: scopedAccount,
    ...(net ? { net } : {}),
    ...(sites ? { sites } : {}),
    ...(secrets ? { secrets } : {}),
    ...(clipboardApi ? { clipboard: clipboardApi } : {}),
    ...(filesApi ? { files: filesApi } : {}),
    // 包内资产(2026-12-18):每次调用现查插件表,升级后拿到的是新版本的根;停用后一律 null。
    // 只有本机 Electron 桌面有 forsion-plugin: 协议:别的端显式返回 null,不靠「恰好没下发字段」
    assets: { url: (rel) => (ctxAlive() && isElectronHost() ? pluginAssetUrl(get().plugins.find((p) => p.id === pluginId), rel) : null) },
    ...(translationApi ? { translation: translationApi } : {}),
    ...(registerEngine ? { registerTranslationEngine: registerEngine } : {}),
    registerSlashItem: (item) => set((s) => ({ slashItems: [...s.slashItems, { pluginId, item }] })),
    registerSelectionAction: (action) => {
      if (!ctxAlive()) return
      // title:字符串 / 函数 / { zh, en }(2026-11-21+,PluginText,画的那一刻求值)
      if (!action || typeof action.id !== 'string' || !isPluginText(action.title) || typeof action.run !== 'function') {
        console.warn(`[amadeus] 插件 ${pluginId} 的 registerSelectionAction 缺 id / title / run,已忽略`)
        return
      }
      // 可选字段写错了不拒收(动作表会把认不出的 scope 当成哪儿都不列、认不出的 output 当成缺省),只在这里说一声。
      const { scope: sc, when, output } = action
      if (sc != null && sc !== 'note' && sc !== 'all' && sc !== 'own' && !(Array.isArray(sc) && sc.every((v) => typeof v === 'string'))) {
        console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」scope 无效(要 'note' | 'all' | 'own' | 视图 id 数组),它不会出现在任何视图里`)
      }
      if (when != null && typeof when !== 'function') console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」when 不是函数,已当作没写`)
      if (output != null && output !== 'preview' && output !== 'none') console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」output 只认 'preview' | 'none',已当作 'preview'`)
      const { placement, auto, card } = action
      if (placement != null && placement !== 'bar' && placement !== 'more') console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」placement 只认 'bar' | 'more',已当作 'more'`)
      if (auto != null && typeof auto !== 'boolean') console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」auto 不是布尔,已当作没写`)
      if (auto === true && output === 'none') console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」auto 要 output 'preview',output: 'none' 的动作不会自动跑`)
      if (card != null && (typeof card !== 'object' || Array.isArray(card))) console.warn(`[amadeus] 插件 ${pluginId} 的划线动作「${action.id}」card 不是对象,已当作没写`)
      set((s) => ({ selectionActions: [...s.selectionActions.filter((o) => !(o.pluginId === pluginId && o.item.id === action.id)), { pluginId, item: action }] }))
    },
    // 2026-11-16+:回一个只撤这一次登记的 disposer;同插件同 id 再登记 = 原位替换(命令面板一行,不是两行)。
    // 撤按条目身份认:被替换掉的那次登记的 disposer、停用后旧实例的 disposer 都是空操作,碰不到新的那条。
    registerCommand: (command) => {
      if (!ctxAlive()) return () => {}
      if (!command || typeof command.id !== 'string' || !command.id || typeof command.run !== 'function') {
        console.warn(`[amadeus] 插件 ${pluginId} 的 registerCommand 缺 id / run,已忽略`)
        return () => {}
      }
      if (command.hotkey != null && !pluginDefaultHotkey(command.hotkey)) {
        console.warn(`[amadeus] 插件 ${pluginId} 的命令「${command.id}」hotkey 无效(要带 Mod、按得出来,形如 'Mod+Shift+Y'),已当作没写`)
      }
      const entry: Owned<CommandContribution> = { pluginId, item: addonCommandEntry(pluginId, command) } // 插件拓展派发时合成(addons/,关着原样)
      set((s) => {
        const i = s.commands.findIndex((o) => o.pluginId === pluginId && o.item.id === command.id)
        if (i < 0) return { commands: [...s.commands, entry] }
        const commands = s.commands.slice()
        commands[i] = entry
        return { commands }
      })
      return () => set((s) => (s.commands.includes(entry) ? { commands: s.commands.filter((o) => o !== entry) } : s))
    },
    registerTheme: (theme) => {
      if (!ctxAlive()) return
      if (contributions?.has(pluginId)) {
        const accent = memberAccent(theme)
        if (!accent) return
        scope.own('theme', accent.clear, theme.id)
        ctx.registerCommand({
          id: 'member-accent-' + theme.id,
          title: () => translate(accent.active() ? 'pluginhost.restoreAccent' : 'pluginhost.previewAccent', { name: theme.label }),
          keywords: 'theme accent ' + theme.id,
          run: () => { if (ctxAlive()) accent.toggle() },
        })
      } else {
        injectThemeStyle(theme.id, theme.css)
        scope.own('theme', () => removeThemeStyle(theme.id), theme.id)
      }
      set((s) => ({ themes: [...s.themes, { pluginId, item: theme }] }))
    },
    registerAppearance: (preset) => {
      if (!ctxAlive()) return () => {}
      // 插件不调 disposer 也得收干净(同 registerFont):停用后外观下拉里不留死项
      return scope.own('appearance', registerAppearance(pluginId, preset), preset.id)
    },
    // 插件字体(2026-08-28):与内置预设同形,只是 source 不同 → 设置里分到「插件提供」组。
    // id 由宿主加命名空间前缀,插件之间不会撞;远程 URL 直接丢掉(CSP default-src 'self',且要离线可用)。
    registerFont: (font) => {
      const files = (font.files ?? []).filter((f) => {
        const url = String(f?.url ?? '')
        if (/^https?:/i.test(url)) {
          console.warn(`[amadeus] 插件 ${pluginId} 的字体 ${font.id} 用了远程 URL,已忽略:${url}`)
          return false
        }
        return !!url
      })
      const dispose = registerHostFont({
        id: `plugin:${pluginId}:${font.id}`,
        label: font.label,
        slots: font.slots?.length ? font.slots : ['ui', 'body'],
        stack: font.stack,
        source: `plugin:${pluginId}`,
        files,
      })
      // 插件不调 disposer 也得收干净,否则停用后下拉里还留着选不出效果的死项。
      return scope.own('font', dispose, font.id)
    },
    registerPanel: (panel) => set((s) => ({ panels: [...s.panels, { pluginId, item: panel }] })),
    // 全局状态栏项(2026-07-23 复活):同 id 重复注册即覆盖;返回 handle 供原位更新(外置插件轮询改 text)。
    // 渲染在 pluginStatusBridge(id 命名空间 plugin:<pluginId>:<id>);teardown 随其余切片整体清理。
    registerStatusItem: (item) => {
      const token = {}
      set((s) => ({
        statusItems: [
          ...s.statusItems.filter((o) => !(o.pluginId === pluginId && o.item.id === item.id)),
          { pluginId, item, token },
        ],
      }))
      return {
        update: (patch: { text?: string; title?: string }) =>
          set((s) => ({
            statusItems: s.statusItems.map((o) => (o.token === token ? { ...o, item: { ...o.item, ...patch } } : o)),
          })),
        dispose: () => set((s) => ({ statusItems: s.statusItems.filter((o) => o.token !== token) })),
      }
    },
    // 右上角通知(2026-07-23 起):来源自动标插件名;事件 plugin:<id>,用户可在设置里按插件静音。
    // 停用后残留的定时器不许再弹(10-02 补的活性闸,与 ctx.app 的副作用口同一条纪律)。
    // action(10-17,日历的「撤销」):一个按钮,停留 8 秒(同宿主日历的 U-06);插件停用后点了也不调。
    // key:同 key 的后一张顶掉前一张(replace:计数不累加、标题 / 文案 / 按钮 / 停留都换成新的),前缀由宿主拼,碰不到别家的 / 宿主的去重键。
    // undo / urgent(手机横幅):undo = 撤销回执,手机上停 8 秒(不带是 5 秒);urgent = 有人 / Agent 停着在等用户,手机上不受节流。
    // 只认布尔 true;旧宿主不挑这两个字段,等于没带。
    notify: (message, opts) => {
      if (!ctxAlive()) return
      const a = opts?.action
      const label = a && typeof a.label === 'string' ? a.label.trim().slice(0, 40) : ''
      const run = a && typeof a.run === 'function' ? a.run : null
      const action = label && run
        ? { label, run: () => { if (!ctxAlive()) return; try { run() } catch (e) { console.error(`[amadeus] 插件 ${pluginId} 的通知动作抛错`, e) } } }
        : undefined
      const plugin = get().plugins.find((p) => p.id === pluginId)
      const send = (): void => { notifyApp({
        text: String(message ?? ''),
        level: opts?.level,
        title: opts?.title ? String(opts.title) : undefined,
        sticky: typeof opts?.sticky === 'boolean' ? opts.sticky : undefined,
        event: `plugin:${pluginId}`,
        sourceLabel: plugin ? pluginDisplayName(plugin, currentLocale()) : pluginId,
        ...(action ? { action, durationMs: 8000 } : {}),
        ...(opts?.undo === true ? { undo: true } : {}),
        ...(opts?.urgent === true ? { urgent: true } : {}),
        // 带 key 时 action 一律显式给(可能是 undefined):同 key 合并时 store 才会清掉上一条的按钮,否则「已删除 B」上挂着撤 A 的按钮
        ...(typeof opts?.key === 'string' && opts.key ? { dedupeKey: `plugin:${pluginId}:${opts.key.slice(0, 100)}`, action, replace: true } : {}),
      }) }
      if (!noticeGate || noticeGate(pluginId, send)) send()
    },
    registerView: (view) => set((s) => ({ views: [...s.views, { pluginId, item: view }] })),
    // 文本字段包成 getter(8.20):切语言时工作区重画就拿到新语言;empty(8.18)登记成宿主空态,侧栏 / 手机列表照内置源处理
    registerDatabaseSource: (feed) => {
      if (ctxAlive()) scope.own('subscription', registerFeed(pluginId, feed), 'databaseSource')
    },
    registerListSource: (src) => {
      const item = hostListSource(src)
      const empty = src?.empty
      if (empty && typeof empty === 'object' && isPluginText(empty.title)) setHostListEmpty(item, pluginListEmpty(pluginId, empty, ctxAlive))
      set((s) => ({ listSources: [...s.listSources, { pluginId, item }] }))
    },
    // 内置后缀不给注册(内置优先是硬规则,见 isBuiltinFileType);唯一的口子是「可覆盖」的那几个后缀
    // 配上显式的 override: true(见 isOverridableBuiltinType)。返回 false 让插件知道自己被内置取代了,
    // 可以整体退让 —— 光靠 find* 那道闸拦不住插件继续贡献重复的「新建 X」右键项和斜杠项。
    // 旧宿主返回 undefined(≠ false),插件的 `if (ok === false) return` 判定天然兼容。
    registerFileType: (def) => {
      const exts = Array.isArray(def?.extensions) ? def.extensions : []
      // ⚠️开发副本不给注册文件类型:主进程的毁档防线(collectPluginExts → listPages 排除)只扫已安装目录,
      // dev 根不在其中。清单里声明 fileExtensions 会被判 'dev-fileext' 拒载 —— 但只拦清单等于只拦了无害的那半:
      // 删掉那一行就能载入,setup 里照样调到这里,用户在真库里建出的 `.foo.md` 会被笔记管线改写(评审 MED)。
      // 这道防线只为 `.md` 类后缀而设:非 md 后缀(如覆盖内置的 `.pdf`)本来就不进笔记管线,
      // 开发副本可以注册 —— 否则写一个 PDF 插件只能反复安装着测。
      if (get().plugins.find((p) => p.id === pluginId)?.dev && exts.some((e) => /\.md$/i.test(String(e ?? '')))) {
        console.warn(`[plugin:${pluginId}] registerFileType(${exts.join(',')}) 被拒:开发副本的自定义文件类型不受宿主扩展名保护,请先安装再测`)
        return false
      }
      // 形态闸:后缀必须 '.x' 起步;以 '.md' 收尾的必须是复合后缀('.X.md')。裸 '.md'、漏点 'md'、
      // 空串这类声明会让 viewSurface 的 loadPage 后缀闸(endsWith 判定)对**所有笔记**敞开 ——
      // 那道闸防的是「普通 v4/素 md 被拽进 v3 存储管线改写 = 毁档」(评审 P2,2026-08-14)。
      if (!exts.length || !exts.every((e) => isValidPluginExt(String(e ?? '')))) {
        console.warn(`[plugin:${pluginId}] registerFileType(${exts.join(',')}) 被拒:后缀声明不合形态(须 '.x',md 类须复合后缀 '.X.md')`)
        return false
      }
      const taken = (e: string): boolean => isBuiltinFileType(e) && !(def.override === true && isOverridableBuiltinType(e))
      if (exts.every((e) => taken(String(e)))) {
        const hint = exts.some((e) => isOverridableBuiltinType(String(e))) ? '(这个后缀可以覆盖,但要显式写 override: true)' : ''
        console.warn(`[plugin:${pluginId}] registerFileType(${exts.join(',')}) 被拒:该后缀已由 Forsion 内置文件类型认领${hint}`)
        return false
      }
      // fmKeys(属性面板隐藏用)只收非空字符串;amadeus_* 是编译器地盘,插件不许认领。
      const fmKeys = Array.isArray(def?.fmKeys)
        ? def.fmKeys.map((k) => String(k ?? '').trim()).filter((k) => k && !/^amadeus_/.test(k))
        : undefined
      // 认领不了的内置后缀从贡献里剔掉(混着声明 ['.pdf', '.excalidraw.md'] 时只留 '.pdf'):留着的话,
      // 页表面按「本类型的后缀」放行 loadPage,白板就能被这个插件拽进笔记管线(Codex 评审 P0)。
      const extensions = exts.map((e) => String(e)).filter((e) => !taken(e))
      set((s) => ({ fileTypes: [...s.fileTypes, { pluginId, item: { ...def, extensions, ...(fmKeys ? { fmKeys } : {}) } }] }))
      return true
    },
    registerEmbedRenderer: (def) =>
      set((s) => ({ embedRenderers: [...s.embedRenderers, { pluginId, item: def }] })),
    registerNoteRenderer: (def) => {
      if (!ctxAlive()) return DEAD_HANDLE
      const off = registerNoteRenderer(pluginId, def)
      const dispose = scope.own('noteRenderer', off, def.id)
      return { dispose }
    },
    registerFileCreator: (def) =>
      set((s) => ({ fileCreators: [...s.fileCreators, { pluginId, item: def }] })),
    // 接进宿主模板流程(2026-11-16+,见 templateHooks.ts):登记进模块级表,停用 / 重载经 scope 摘掉。
    registerTemplateProcessor: (def) => {
      if (!ctxAlive()) return () => {}
      return scope.own('templateProcessor', registerTemplateProcessor(pluginId, hookPluginName, def), def.id)
    },
    registerNoteBirth: (def) => {
      if (!ctxAlive()) return () => {}
      return scope.own('noteBirth', registerNoteBirth(pluginId, hookPluginName, def), def.id)
    },
    // 只收形状对的;认不认领(工具是不是本插件引擎半身注册的)在画的时候按引擎报的名下工具现判(toolResultCards.claimToolCard)。
    registerToolResultRenderer: (def) => {
      if (!ctxAlive()) return
      const tool = typeof def?.tool === 'string' ? def.tool.trim() : ''
      if (!tool || typeof def.mount !== 'function') {
        console.warn(`[plugin:${pluginId}] registerToolResultRenderer 被拒:要有 tool(引擎工具名)和 mount`)
        return
      }
      const item: ToolResultRendererContribution = { ...def, tool, surface: def.surface === 'desk' ? 'desk' : 'inline' }
      set((s) => ({ toolResultRenderers: [...s.toolResultRenderers, { pluginId, item }] }))
    },
    // 自绘组件(2026-12-19+):只收形状(normalizeWidget);同一插件同一 id 只认第一次。认领在画的时候现判(toolResultCards.ts)。
    registerWidget: (def) => {
      if (!ctxAlive()) return
      const item = normalizeWidget(def)
      if (!item) { console.warn(`[plugin:${pluginId}] registerWidget 被拒:要有合规的 id、title,和 mount / data 至少一个`); return }
      if (get().widgetFaces.some((w) => w.pluginId === pluginId && w.item.id === item.id)) {
        console.warn(`[plugin:${pluginId}] registerWidget 被拒:组件 id ${item.id} 已经注册过`)
        return
      }
      set((s) => ({ widgetFaces: [...s.widgetFaces, { pluginId, item }] }))
      // 数据脸(2026-12-19+)登记进列表卡那套取数(同一份缓存 / 超时 / invalidate);停用 / 重载随 'widgets' 账一起撤
      if (item.data) {
        const dataFn = item.data.bind(item)
        installWidgetScope()
        provideWidgetDataFn(pluginId, item.id, (p, opts) => dataFn(p, opts))
        scope.ownOnce('widgets', () => revokePluginWidgets(pluginId))
      }
    },
    // 过程行句子(2026-11-13+):同上,只收形状;认领在画的时候按引擎名下工具现判(toolResultCards.claimToolLabel)。
    registerToolLabel: (def) => {
      if (!ctxAlive()) return
      const raw = Array.isArray(def?.tool) ? def.tool : [def?.tool]
      const tools = [...new Set(raw.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean))]
      if (!tools.length || typeof def?.describe !== 'function') {
        console.warn(`[plugin:${pluginId}] registerToolLabel 被拒:要有 tool(引擎工具名或名单)和 describe`)
        return
      }
      const item: NormalizedToolLabel = { tools, describe: def.describe, ...(typeof def.revision === 'function' ? { revision: def.revision } : {}) }
      set((s) => ({ toolLabels: [...s.toolLabels, { pluginId, item }] }))
    },
    // 打开自己的视图:类型名由宿主统一命名空间(plugin:<id>:<viewId>),防跨插件顶替。
    // 2.13.8 起(LCL 表面规范第三期)一律经 workspace.open(lcl/engine/workspaceOpen.ts):openMiniPanel / openFloatingPanel
    // 在这里拼好 layer / form 转过去,openView 经壳层打开器转;没声明 forms 的视图行为不变,声明了按同一套回落规则走。
    // openView 照旧经宿主注入的打开器(viewOpener,没有工作台的宿主 = no-op);壳层的打开器转到 workspace.open(workspaceOpenHost.openDockedView)
    openView: (viewId, opts) => { if (ctxAlive()) get().viewOpener?.(`plugin:${pluginId}:${viewId}`, opts?.location, opts?.params) },
    get viewLocations() { return get().viewLocations ?? undefined },
    listCapabilities: LIST_CAPABILITIES,
    // 关 / 换同样按这一代判活:视图类型名按插件 id 命名空间、新旧两代共用,旧一代迟到的回调会关掉 / 换掉新一代开着的视图。
    closeView: (viewId, opts) => { if (ctxAlive()) get().viewControls?.close(`plugin:${pluginId}:${viewId}`, opts) },
    replaceView: (fromViewId, toViewId, opts) =>
      (ctxAlive() ? get().viewControls?.replace(`plugin:${pluginId}:${fromViewId}`, `plugin:${pluginId}:${toViewId}`, opts?.params) ?? 0 : 0),
    ...(!hostTangu()?.mobile ? { openFloatingPanel: (viewId: string, opts?: import('./types').PluginFloatingPanelOptions) => {
      const def = ownView(viewId)
      if (!def || !ctxAlive()) return
      void openOwn(viewId, opts?.params, { layer: { float: 'desktop' }, form: 'main', title: opts?.title || pluginText(def.title),
        size: { width: opts?.width, height: opts?.height, minWidth: opts?.minWidth, minHeight: opts?.minHeight } })
    } } : {}),
    ...(hostTangu()?.openMini ? {
      openMiniPanel: (viewId: string, opts?: import('./types').PluginMiniPanelOptions) => {
        const def = ownView(viewId)
        if (!def || !ctxAlive()) return
        // 2.13.8 起多开:同一 viewId(+ key)再开 = 叫出已开的那扇;满了由 openMiniWindow 提示用户。
        // 给了 mainViewId / mainViewParams,或这个视图没声明 forms = 插件点名 viewId 就是紧凑视图(2.13.7 的写法,
        // 实体键仍是 view:<类型>,不被某个 Space 的 Mini 映射改道);声明了 forms 又没点名主视图 = 按 forms.mini 挑
        const explicitMain = opts?.mainViewId || opts?.mainViewParams || !def.forms
          ? { type: `plugin:${pluginId}:${opts?.mainViewId || viewId}`, params: opts?.mainViewParams } : undefined
        void openOwn(viewId, opts?.params, { layer: { float: 'desktop' }, form: 'mini', key: cleanKey(opts?.key),
          title: opts?.title || pluginText(def.title), mainView: explicitMain })
      },
    } : {}),
    // 统一入口(2.13.8+):位置(layer)和样子(form)分开写。插件只能开自己的视图;浮在窗口里的卡随插件停用 / 重载收掉。
    workspace: {
      open: (target, opts) => {
        const t = typeof target === 'string' ? { view: target } : target
        if (!t || typeof t !== 'object' || typeof t.view !== 'string' || !t.view.trim()) {
          throw new TypeError("workspace.open needs one of your view ids: open('my-view') or open({ view: 'my-view', params })")
        }
        if (opts != null && typeof opts !== 'object') throw new TypeError('workspace.open options must be an object')
        const layer = pluginLayer(opts?.layer)
        if (!ctxAlive()) return Promise.resolve({ ok: false as const, reason: 'disabled' as const })
        if (!get().viewOpener) return Promise.resolve({ ok: false as const, reason: 'unavailable' as const })
        const params = t.params && typeof t.params === 'object' && !Array.isArray(t.params) ? t.params : undefined
        // size 给 bare(无卡片 / 桌面小窗)和窗口内浮层的 main 卡;只收有限数,别的丢
        const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
        const rawSize = opts?.size && typeof opts.size === 'object' ? opts.size as { width?: unknown; height?: unknown } : undefined
        const size = rawSize ? { width: num(rawSize.width), height: num(rawSize.height) } : undefined
        return openOwn(t.view.trim(), params, { layer, mode: opts?.mode, event: opts?.event, form: opts?.form, key: cleanKey(opts?.key),
          title: typeof opts?.title === 'string' ? opts.title.trim().slice(0, 128) || undefined : undefined, ...(size ? { size } : {}) }).then((r) => {
          if (!r.ok) return { ok: false as const, reason: r.reason, ...(r.limit != null ? { limit: r.limit } : {}) }
          // 浮在窗口里的卡、桌面小窗(bare)归插件管:停用 / 重载一并收掉(视图类型反注册时引擎 / 小窗自己也会收,这里是两道保险)
          const owned = !!r.close && 'float' in r.layer && (r.layer.float !== 'desktop' || r.form === 'bare')
          const close = owned ? ownFloat(r.close!, r.closed) : r.close
          return { ok: true as const, layer: r.layer, form: r.form, ...(close ? { close: () => { if (ctxAlive()) close() } } : {}) }
        })
      },
      // 这个宿主认识的样子(2026-11-26+):插件据此判断能不能用 bare(旧宿主没有这一项)
      forms: WORKSPACE_FORMS,
    },
    // 宿主 UI 当前语言(2026-08-14 起):插件自带双语词表,用它挑。只报变化,初值走 getLocale()。
    getLocale: () => currentLocale(),
    // 8.20:插件自己的双语词表 → t(key, vars),回退链同宿主;8.19:样式表随插件停用 / 重载摘掉
    i18n: { define: (messages) => defineMessages(pluginId, messages) },
    addStyle: (css) => {
      if (typeof css !== 'string') throw new TypeError('addStyle needs a CSS string')
      if (!ctxAlive() || typeof document === 'undefined') return { update() {}, dispose() {} }
      const st = document.createElement('style')
      st.dataset.plugin = pluginId
      st.textContent = css
      document.head.append(st)
      const dispose = scope.own('style', () => st.remove(), 'addStyle')
      return { update: (next) => { if (ctxAlive() && typeof next === 'string') st.textContent = next }, dispose: () => dispose() }
    },
    subscribeLocale: (cb) => scope.own('subscription', subscribeLocale(cb), 'locale'),
    registerAgentSettings: (def) => {
      if (!ctxAlive()) return
      const p = get().plugins.find((p) => p.id === pluginId)
      scope.own('subscription', uiAgentSettings.register({ id: pluginId, name: p?.name || pluginId, version: p?.version || '' }, def), 'agentSettings')
    },
    // 同 key 重注册即覆盖:宿主自动注册的标准行(如 workFolder)插件可用自己的定义顶掉。
    registerSetting: (def) =>
      set((s) => ({ settings: [...s.settings.filter((o) => !(o.pluginId === pluginId && o.item.key === def.key)), { pluginId, item: def }] })),
    // 自绘设置面板(Obsidian PluginSettingTab 的对位):同 id 重注册即覆盖,画在插件设置页「通用」组之后(自定义块)。
    registerSettingsView: (def) => {
      if (!def?.id || typeof def.mount !== 'function') {
        console.warn(`[plugin:${pluginId}] registerSettingsView 需要 { id, mount }`)
        return
      }
      set((s) => ({
        settingsViews: [
          ...s.settingsViews.filter((o) => !(o.pluginId === pluginId && o.item.id === def.id)),
          { pluginId, item: def },
        ],
      }))
    },
    // 插件设置页(2026-11-18):数据描述、宿主画。同 id 重注册即覆盖;拆插件时随切片一起摘(dropSlices),页面组件跟着卸、调收尾。
    // alive 绑这一代上下文:停用 / 重载之后页面里残留的回调一律不再调(SettingsPage 的 Live 闸)。
    registerSettingsPage: (def) => {
      if (!ctxAlive()) return
      const title = def?.title
      if (!def || typeof def.mount !== 'function' || !(typeof title === 'string' || typeof title === 'function')) {
        console.warn(`[plugin:${pluginId}] registerSettingsPage 需要 { title, mount }`)
        return
      }
      const id = typeof def.id === 'string' && def.id.trim() ? def.id.trim() : 'main'
      const item: HostSettingsPage = {
        id,
        title,
        ...(typeof def.keywords === 'string' ? { keywords: def.keywords } : {}),
        mount: (page) => def.mount(page),
        alive: ctxAlive,
      }
      set((s) => ({ settingsPages: [...s.settingsPages.filter((o) => !(o.pluginId === pluginId && o.item.id === id)), { pluginId, item }] }))
    },
    // 商店左栏的插件页:同 id 重注册即覆盖。显示与否(首方内置包、非设备页)由 MarketModal 把关。
    registerStoreView: (def) => {
      if (!def?.id || !def.title || typeof def.mount !== 'function') {
        console.warn(`[plugin:${pluginId}] registerStoreView 需要 { id, title, mount }`)
        return
      }
      set((s) => ({ storeViews: [...s.storeViews.filter((o) => !(o.pluginId === pluginId && o.item.id === def.id)), { pluginId, item: def }] }))
    },
    // 就绪检查:同 id 重注册即覆盖。宿主只在注意力在场时调(引导卡 / 重新检查 / 手动启用),见 pluginOnboardingStore。
    registerReadiness: (def) => {
      if (!def?.id || typeof def.check !== 'function') {
        console.warn(`[plugin:${pluginId}] registerReadiness 需要 { id, label, check }`)
        return
      }
      set((s) => ({
        readiness: [...s.readiness.filter((o) => !(o.pluginId === pluginId && o.item.id === def.id)), { pluginId, item: def }],
      }))
    },
    // Harness 卡的行 + 对话右键菜单(2026-11-15,engineHarness.ts):停用 / 重载经 scope 撤
    registerEngineHarness: (def) => {
      if (!ctxAlive()) return { refresh() {}, dispose() {} }
      const h = registerEngineHarness(pluginId, def, ctxAlive)
      const dispose = scope.own('mount', h.dispose, 'engineHarness')
      return { refresh: h.refresh, dispose }
    },
    // 编辑器扩展:注册表在 editorExtensions.ts(叶子模块,破 store↔MarkdownBlock 的 import 环)。
    // 名字给扩展隔离的提示用(评审 G1-07:哪个插件的扩展坏了要点名)。
    // 撤是按插件整体撤(clearEditorExtensions 让全部编辑器原地重配一次),所以 N 份扩展只记一条。
    registerEditorExtension: (factory, opts) => {
      addEditorExtension(pluginId, factory, opts, () => get().plugins.find((p) => p.id === pluginId)?.name || pluginId)
      scope.ownOnce('editorExtension', () => clearEditorExtensions(pluginId))
    },
    // 插件私有 JSON blob(~/.forsion/plugins-data/<id>.json)。宿主缺位 → 读 null / 写 no-op。
    // 没写过 → null(插件 `?? 默认值`);读不出来(读错误、零字节、写到一半、被手改坏)→ reject PluginDataUnreadableError,
    // err.code === 'plugin-data-unreadable'(2026-11-17 起。以前当没写过回 null:插件按默认值起来,下一次 saveData
    // 把用户原来那份整个盖掉。读失败 ≠ 空)。原件不动;插件接住错误仍要写时,桌面 / 手机宿主先把原件另存一份。
    // manifest `syncData: true` 的插件:本地优先,云端在旁边对账(pluginDataSync.ts),本机读不出来时不拉云端盖它。
    loadData: async () => {
      if (!amadeus?.readPluginData) return null
      const readLocal = () => readLocalPluginData(pluginId, () => local.readPluginData!(pluginId))
      let raw: string | null
      try {
        raw = pluginDataSyncOn(get().plugins.find((p) => p.id === pluginId)) && localData
          // 同步那边出别的错(云端、状态)→ 退回只读本机;本机读不出来 → 照实抛,不再读一遍
          ? await loadSyncedPluginData(pluginId, localData).catch((e) => (isPluginDataUnreadable(e) ? Promise.reject(e) : readLocal()))
          : await readLocal()
        if (raw != null) JSON.parse(raw)
      } catch (e) {
        lastLoadUnreadable = true
        throw isPluginDataUnreadable(e) ? e : new PluginDataUnreadableError(pluginId, 'invalid-json', e)
      }
      return raw == null ? null : JSON.parse(raw)
    },
    saveData: async (value) => {
      if (!amadeus?.writePluginData) return
      // 先序列化:存不成 JSON 的值(函数、toJSON 回 undefined)以前会写进空内容,下次读就成了「读不出来」
      const text = JSON.stringify(value ?? null)
      if (typeof text !== 'string') throw new TypeError(`Plugin "${pluginId}" saveData: the value can't be stored as JSON`)
      const p = get().plugins.find((o) => o.id === pluginId)
      // 这个实例的 loadData 读不出来过(插件接住错误照样存):这次写不算本机的编辑,不推、不在冲突里赢过云端(见 notePluginDataUnverifiedWrite);
      // 这个记号落进同步状态,之后的保存(哪怕之后读成功了、重启了)在和云端对上之前都不推
      const unverified = lastLoadUnreadable
      // 先记这次编辑、再写本机(拉取落盘前核对代号);声明了 syncData 就记,同步关着也记 —— 重新打开时认得出本机更新
      const undoEdit = p?.syncData ? (unverified ? notePluginDataUnverifiedWrite(pluginId) : notePluginDataEdit(pluginId)) : undefined
      try {
        await local.writePluginData!(pluginId, text)
      } catch (e) {
        undoEdit?.() // 没写成:撤掉这次记下的记号,放回原来的
        throw e
      }
      if (localData && pluginDataSyncOn(p)) void pushPluginData(pluginId, localData) // 本机还没和云端对过时推送自己不推
    },
    // 插件数据文件夹(2026-11-26):<tanguDataDir>/plugin-data/<id>/,库外、不同步;桥缺位(网页 / 分享页 / 旧壳)→ 不挂。
    // 「复制进来」的来源只认本插件在库里的文件夹:手设的工作文件夹、Plugins/<id>、Plugins/<旧显示名>。
    ...(amadeus?.pluginStorage ? { storage: createPluginStorage({
      pluginId,
      alive: ctxAlive,
      call: (req) => local.pluginStorage!(req),
      url: amadeus.pluginStorageUrl ? (id, rel) => amadeus.pluginStorageUrl!(id, rel) : undefined,
      vaultRoot: () => usePageStore.getState().vaultRoot,
      hostExec: () => readTangu()?.hostExecution?.() ?? hostTangu()?.executionCapabilities?.host ?? false, // 同 ctx.app.hostPath
      importRoots: () => {
        const name = get().plugins.find((o) => o.id === pluginId)?.name || pluginId
        return [...new Set([configuredWorkFolder(pluginId), defaultWorkFolder(pluginId), `${PLUGINS_ROOT}/${sanitizeFolderName(name, pluginId)}`].filter((f): f is string => !!f))]
      },
    }) } : {}),
    // 通用宿主 UI 原语。Floating TOC 是非接管式挂载:插件继续拥有正文 DOM,宿主只在 shell 上叠一层。
    // 与 table/dashboard 一样动态 import 破环;形态错误同步抛,让插件能当场走自己的降级 UI。
    ...(typeof document !== 'undefined' ? { ui: {
      ...(nativeHapticAvailable() ? { haptic: (kind: 'tick') => { if (ctxAlive() && kind === 'tick') nativeHaptic(kind) } } : {}),
      ...(nativeChromeInstalled() ? { claimHeader: (opts: { title: string; back: string; onBack(): void; toList?: boolean }) => {
        if (!ctxAlive()) return { dispose() {} }
        const toList = !!opts.toList && listFirstNow()
        const onBack = (): void => {
          if (!ctxAlive()) return
          if (toList && listFirstNow()) useWorkspace.getState().toggleSidebar('left')
          else guard(() => opts.onBack())
        }
        const handle = claimNativeChrome({ mode: 'page', title: String(opts.title), back: String(opts.back), onBack })
        // 两级导航:这一页不占返回栈,返回链照常滑出列表层,边缘手势才跟手(占了栈系统返回就只能等松手);
        // 列表一出来(手势、返回键、页内横滑、顶栏箭头都走到这)插件才收尾。放弃手势不改 leftVisible,什么都不发生
        // 插件的 onBack 跑在 workspace 的订阅里 —— 也就是宿主的开合(返回预览收尾的 flushSync)当中:经 guard,
        // 它抛的错只记一行,不打断宿主那一下(2026-11-15 安卓真壳:插件视图已卸、声明没收,onBack 里 setParams 抛错,
        // 返回预览的收尾被跳过、整屏卡住)
        const off = toList
          ? useWorkspace.subscribe((s, prev) => { if (s.leftVisible && !prev.leftVisible && listFirstNow() && ctxAlive()) { off(); handle.release(); guard(() => opts.onBack()) } }) // 旋转成宽屏自动并排左栏不算返回
          : pushMobileBack(onBack) // 系统返回和顶栏箭头同一件事
        return { dispose: scope.own('mount', () => { off(); handle.release() }, 'nativeHeader') }
      } } : {}),
      // 行编辑字段(10-17):写的是用户的表 → 和 ctx.databases 同一道闸,没声明 'databases' 就没有这个成员。
      ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('databases')
        ? {
            mountRecord: (el: HTMLElement, opts: import('./types').PluginRecordOptions) => {
              if (!ctxAlive()) return { update() {}, dispose() {} }
              const calendar = !!get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('calendar')
              const path = pluginDatabasePath(opts?.path, calendar)
              if (!(el instanceof HTMLElement) || !path || !getAggDb(path) || typeof opts?.rowId !== 'string') {
                throw new TypeError('mountRecord needs an HTMLElement, a database path in the vault and a rowId')
              }
              const clean = (o: Partial<import('./types').PluginRecordOptions>): Partial<import('./types').PluginRecordOptions> => ({
                ...(typeof o.path === 'string' && getAggDb(pluginDatabasePath(o.path, calendar)) ? { path: pluginDatabasePath(o.path, calendar) } : {}),
                ...(typeof o.rowId === 'string' ? { rowId: o.rowId } : {}),
                ...('dateCol' in o ? { dateCol: typeof o.dateCol === 'string' ? o.dateCol : undefined } : {}),
                ...(typeof o.readOnly === 'boolean' ? { readOnly: o.readOnly } : {}),
                ...(typeof o.body === 'boolean' ? { body: o.body } : {}),
                ...(Array.isArray(o.hideColumns) ? { hideColumns: o.hideColumns.filter((c): c is string => typeof c === 'string') } : {}),
              })
              const pending = { ...clean(opts), path, rowId: opts.rowId } as import('./types').PluginRecordOptions
              let mounted: { update(p: Partial<import('./types').PluginRecordOptions>): void; dispose(): void } | null = null
              let cancelled = false
              const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'record')
              const mine = cancelled ? () => false : claimHostMount(el)
              void import('./recordSurface').then((m) => {
                if (cancelled) return
                if (!mine()) { dispose(); return }
                mounted = m.mountPluginRecord(el, pending)
              }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" record mount failed`, e) })
              return {
                update(patch: Partial<import('./types').PluginRecordOptions>) {
                  if (cancelled || !patch || typeof patch !== 'object') return
                  const c = clean(patch)
                  Object.assign(pending, c)
                  mounted?.update(c)
                },
                dispose,
              }
            },
          }
        : {}),
      mountMarkdownEditor: (el, opts) => {
        const pending = { ...opts }
        let mounted: import('../../../../shared/markdownEditor').PluginMarkdownEditorHandle | null = null
        let cancelled = false, focusPending = false
        let failure: { dispose(): void } | null = null // 挂载失败的提示:也是一份宿主挂载(el 是插件的,不整个清空它),dispose 时收走
        if (!(el instanceof HTMLElement) || typeof opts?.value !== 'string') throw new TypeError('mountMarkdownEditor needs an HTMLElement and Markdown value')
        // 插件没接 disposer 时由关账统一卸;已停用时登记即撤(cancelled 当场为真,不挂)。
        const dispose = scope.own('mount', () => { cancelled = true; if (mounted) pending.value = mounted.getValue(); mounted?.dispose(); mounted = null; failure?.dispose(); failure = null }, 'markdownEditor')
        if (!cancelled) {
          // 调用这一刻就认领 el:动态 import 落地时 el 已经交给了后来的挂载 → 这次作废(见 claimHostMount)
          const mine = claimHostMount(el)
          const fail = (e: unknown): void => {
            console.error('[amadeus] Markdown editor mount failed', e)
            if (cancelled || !mine()) return
            // 换版后旧页面取不到编辑器文件:给一句能照做的话,不把 TypeError 原样画给用户
            failure = mountHostReact(el, isStaleBuildError(e) ? translate('app.staleBuild.inline') : String(e))
          }
          void import('./markdownEditorSurface').then(m => {
            // 插件常在自己的浮层 / 卡片进页面之前就挂(宿主 popover 的内容也是异步放进去的):Milkdown 在脱离文档的元素上建起来,
            // 第一阵输入只改了 DOM、进不了编辑器状态(onChange 一次不来,下一笔事务还会把字抹掉)。等 el 进了文档再建。
            // ponytail: 每帧看一眼,dispose / 被接走即停;永远不进文档的 el 就一直等着
            const start = (): void => {
              if (cancelled) return
              if (!mine()) { dispose(); return }
              if (!el.isConnected) { requestAnimationFrame(start); return }
              try {
                mounted = m.mountPluginMarkdownEditor(el, pending)
                if (focusPending) mounted.focus()
              } catch (e) { fail(e) }
            }
            start()
          }).catch(fail)
        }
        return {
          getValue() { return mounted?.getValue() ?? pending.value },
          update(patch) { if (!cancelled) { Object.assign(pending, patch); mounted?.update(patch) } },
          insertMarkdown(markdown) { if (!cancelled && !pending.readOnly) { if (mounted) mounted.insertMarkdown(markdown); else { pending.value += '\n\n' + markdown; pending.onChange?.(pending.value) } } },
          focus() { if (!cancelled) { focusPending = true; mounted?.focus() } },
          dispose,
        }
      },
      mountMarkdown: (el, opts) => {
        if (!(el instanceof HTMLElement) || typeof opts?.markdown !== 'string') throw new TypeError('mountMarkdown needs an HTMLElement and Markdown')
        if (!ctxAlive()) return { update() {}, dispose() {} }
        const pending = { ...opts }
        let mounted: import('../../../../shared/markdownEditor').PluginMarkdownHandle | null = null
        let cancelled = false
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'markdown')
        const mine = claimHostMount(el)
        void import('./markdownSurface').then(m => {
          if (cancelled) return
          if (!mine()) { dispose(); return }
          mounted = m.mountPluginMarkdown(el, pending)
        }).catch(e => console.error(`[amadeus] plugin "${pluginId}" Markdown mount failed`, e))
        return { update(patch) { if (!cancelled) { Object.assign(pending, patch); mounted?.update(patch) } }, dispose }
      },
      mountModelPicker: (el, opts) => {
        if (!ctxAlive()) return { update() {}, dispose() {} }
        if (!(el instanceof HTMLElement) || !['asr', 'translation'].includes(opts?.kind) || typeof opts?.onChange !== 'function') throw new TypeError('mountModelPicker needs an element, kind and onChange')
        let mounted: import('../../../../shared/pluginModelPicker').PluginModelPickerHandle | null = null
        let cancelled = false
        const pending = { ...opts, onChange: (value: string) => { if (ctxAlive()) opts.onChange(value) } }
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'modelPicker')
        const mine = claimHostMount(el)
        void import('./modelPickerSurface').then(m => {
          if (cancelled) return
          if (!mine()) { dispose(); return }
          mounted = m.mountPluginModelPicker(el, pending)
        }).catch(e => console.error(`[amadeus] plugin "${pluginId}" model picker mount failed`, e))
        return { update(patch) { if (!cancelled) { Object.assign(pending, patch); if (patch.onChange) pending.onChange = value => { if (ctxAlive()) patch.onChange!(value) }; mounted?.update(pending) } }, dispose }
      },
      contextMenu: uiContextMenu as NonNullable<PluginContext['ui']>['contextMenu'],
      confirm: uiConfirm,
      openDialog: uiOpenDialog,
      mountSurface: uiMountSurface,
      mountControl: uiMountControl,
      popover: uiPopover,
      icon: uiIcon,
      mountEmptyState: uiMountEmptyState,
      mountWebCard: uiMountWebCard,
      // 聊天零件画在对话界面里:没有对话界面的宿主不给这五个方法,插件按「没有」处理
      ...(chatParts ? createChatPartsUi({ pluginId, load: chatParts, alive: ctxAlive, guard, own: (d, kind) => scope.own('mount', d, kind) }) : {}),
      ...(splitChatText ? { splitChatText: (text: string) => { if (typeof text !== 'string') throw new TypeError('splitChatText needs a string'); return splitChatText(text) } } : {}),
      // 只有桌面壳有 <webview>(web / 移动端没有):那两端不给这个口,插件按「没有」处理
      ...(isElectronHost() ? { mountWebSurface: uiMountWebSurface } : {}),
      ...(sites ? { mountVideoPlayer: uiMountVideoPlayer } : {}),
      // 出图 / 录屏(2026-11-19):只有桌面壳的出图桥在时才给(网页 / 手机 / 旧壳 = undefined);只认本插件登记过的表面
      // (pluginSurfaces:视图、浮层、对话框、popover)。参数形状错同步抛,归属 / 可见这些运行期条件走 reject(带 code)。
      ...(captureBridge() ? {
        capture: (el: Element, opts?: import('./types').PluginCaptureOptions) => {
          checkCaptureArgs(el, opts, 'capture')
          if (!ctxAlive()) return Promise.reject(captureError('disposed'))
          return capturePluginElement(pluginId, el, opts ?? {}, ctxAlive)
        },
        record: (el: Element, opts?: import('./types').PluginVideoOptions) => {
          checkCaptureArgs(el, opts, 'record')
          if (!ctxAlive()) return Promise.reject(captureError('disposed'))
          return recordPluginElement(pluginId, el, opts ?? {}, { alive: ctxAlive, own: (cancel) => scope.own('mount', cancel, 'record') })
        },
      } : {}),
      setViewHead: uiSetViewHead,
      mount: uiMount as NonNullable<PluginContext['ui']>['mount'],
      // The formatting editor isn't verified on the phone yet (soft keyboard Enter, Gboard composition): the phone keeps the
      // textarea and doesn't report 'format'. The reader stays, so stored titles still show formatted there (11-21).
      chatBoxCapabilities: hostTangu()?.mobile ? CHAT_BOX_CAPABILITIES.filter((c) => c !== 'format') : CHAT_BOX_CAPABILITIES,
      parseInlineMarkdown: (md) => parseInlineMarkdown(String(md ?? '')),
      mountChatBox: (el, opts) => {
        if (!ctxAlive()) return { update() {}, focus() {}, insertText() {}, dispose() {} }
        if (!(el instanceof HTMLElement)) throw new TypeError('mountChatBox needs an HTMLElement')
        if (typeof opts?.onSubmit !== 'function') throw new TypeError('mountChatBox needs onSubmit')
        let mounted: import('../../../../shared/chatBox').PluginChatBoxHandle | null = null
        let cancelled = false, focusPending = false
        const noFormat = !!hostTangu()?.mobile // see chatBoxCapabilities: the phone ignores `format`, as an older host would
        const strip = <T extends { format?: unknown }>(o: T): T => { if (!noFormat || !('format' in o)) return o; const { format: _drop, ...rest } = o; return rest as T }
        const pending = strip({ ...opts })
        const early: string[] = [] // format boxes: the value is Markdown, so text typed in before the mount goes in as text
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'chatBox')
        const mine = cancelled ? () => false : claimHostMount(el) // 已吊销的上下文不许认领:会把新上下文那次请求挤掉
        void import('./chatBoxSurface').then(m => {
          if (cancelled) return
          if (!mine()) { dispose(); return }
          mounted = m.mountPluginChatBox(el, pending)
          for (const t of early.splice(0)) mounted.insertText(t)
          if (focusPending) requestAnimationFrame(() => mounted?.focus())
        }).catch(e => { console.error(`[amadeus] plugin "${pluginId}" Chat Box mount failed`, e) })
        return {
          update(patch) { if (!cancelled) { const p = strip({ ...patch }); Object.assign(pending, p); mounted?.update(p) } },
          focus() { if (!cancelled) { focusPending = true; mounted?.focus() } },
          insertText(text) {
            if (cancelled) return
            if (mounted) mounted.insertText(text)
            else if (pending.format === 'inline' || pending.format === 'basic') { early.push(String(text)); focusPending = true }
            else { pending.value = (pending.value ?? '') + String(text); focusPending = true }
          },
          dispose,
        }
      },
      mountFloatingToc: (shell, opts) => {
        if (!(shell instanceof HTMLElement)) throw new TypeError('mountFloatingToc shell must be an HTMLElement')
        if (!opts || !(opts.scrollContainer instanceof HTMLElement)) throw new TypeError('mountFloatingToc scrollContainer must be an HTMLElement')
        if (opts.contentRoot != null && !(opts.contentRoot instanceof HTMLElement)) throw new TypeError('mountFloatingToc contentRoot must be an HTMLElement')
        if (opts.selector != null) opts.scrollContainer.querySelector(String(opts.selector)) // 同步校验 selector 语法
        let mounted: import('./types').PluginFloatingTocHandle | null = null
        let cancelled = false
        let pendingRefresh = false
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'floatingToc')
        void import('./floatingTocSurface').then((m) => {
          if (cancelled) return
          mounted = m.mountPluginFloatingToc(shell, opts)
          if (pendingRefresh) mounted.refresh()
        }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" Floating TOC mount failed`, e) })
        return {
          refresh: () => {
            if (cancelled) return
            if (mounted) mounted.refresh()
            else pendingRefresh = true
          },
          dispose,
        }
      },
      // 设置零件(2026-10-17,见 settingsPageSurface.tsx):整页描述(方案 B)与单件(方案 A)。和 mountChatBox 一样认领 el、
      // 动态 import 破环;形态错误同步抛。回调的 alive 带上 ctxAlive:插件停用 / 重载后,还开着的半屏选了也不再调插件。
      mountSettingsPage: (el, schema) => mountSettingsParts('settingsPage', el, schema, checkSettingsSchema, (m, pending) => m.mountPluginSettingsPage(el, pending, ctxAlive)),
      mountSettingsItem: (el, item) => mountSettingsParts('settingsItem', el, item, checkSettingsItem, (m, pending) => m.mountPluginSettingsItem(el, pending, ctxAlive)),
      // 划线条:插件自己的视图用上宿主那一条(见 selectionBarSurface.tsx)。和 FloatingToc 一样不接管 root(只看它里面的
      // 选区,条浮在 body 上),所以不走 claimHostMount。句柄同步可用:装好之前的 show / update 攒着。
      // 视图看法(视图模式标准):宿主画胶囊、管 ⌥⌘V / 命令面板 / 手机顶栏,插件只报几种、现在哪种(见 pluginViewModes)
      setViewModes: (el, spec) => {
        if (!ctxAlive()) return { set() {}, update() {}, actions: document.createElement('div'), dispose() {} }
        return setPluginViewModes(el, spec, (d) => scope.own('mount', d, 'viewModes'), (e) => console.error(`[amadeus] plugin "${pluginId}" view mode onChange failed`, e))
      },
      // 浮层(LCL 表面规范 2026-11-07,lcl/engine/floatLayer.ts):View / Space / 窗口三档作用域 × 锚点 × 用途。同步可用(模块很小);
      // id 按插件 id 加前缀(两个插件同名的 id 不串);插件停用 / 重载时统一 close。参数不对同步抛。
      float: (opts) => {
        if (!opts || typeof opts !== 'object') throw new TypeError('float needs options')
        if (!ctxAlive()) {
          const el = document.createElement('div')
          return { el, anchor: (FLOAT_ANCHORS as readonly string[]).includes(String(opts.anchor)) ? opts.anchor! : 'bottom-end', closed: true, move() {}, close() {} }
        }
        if (opts.scope === 'view' && !(opts.host instanceof HTMLElement && opts.host.isConnected)) throw new TypeError("float scope 'view' needs a connected host element")
        const onAnchorChange = typeof opts.onAnchorChange === 'function' ? opts.onAnchorChange : undefined
        const h = openFloat({
          scope: opts.scope, host: opts.host, anchor: opts.anchor, role: opts.role, bare: !!opts.bare,
          space: opts.space != null ? String(opts.space) : undefined,
          id: opts.id != null ? `plugin:${pluginId}:${String(opts.id)}` : undefined,
          label: opts.label != null ? String(opts.label) : undefined,
          onAnchorChange: onAnchorChange && ((a) => { if (ctxAlive()) onAnchorChange(a) }),
        } as FloatOptions)
        h.el.dataset.floatOwner = pluginId
        const unmark = markPluginSurface(h.el, pluginId) // 浮层是本插件的表面:窗口级浮层是摆比面板大的演示图的唯一地方
        const dispose = scope.own('mount', () => { unmark(); partsInside(h.el)(); h.close() }, 'float')
        return { el: h.el, get anchor() { return h.anchor }, get closed() { return h.closed }, move: (a) => h.move(a), close: dispose }
      },
      slideFrom: (el, from) => { if (ctxAlive()) slideFrom(el, from) },
      // 提示框:LCL 那一份(hoverSurface.ts),同宿主按钮 / 侧栏行;插件停用 / 重载时统一收掉。同步可用,不走动态 import(很小)。
      attachTooltip: (el, content, opts = {}) => {
        if (!ctxAlive()) return { update() {}, dispose() {} }
        if (!(el instanceof HTMLElement)) throw new TypeError('attachTooltip needs an HTMLElement')
        const lines = (c: unknown): string[] => (Array.isArray(c) ? c : [c]).map((l) => String(l ?? '')).filter(Boolean)
        const side = opts?.side && ['top', 'bottom', 'left', 'right'].includes(opts.side) ? opts.side : 'top'
        const tip = attachTooltip(el, lines(content), { side })
        const dispose = scope.own('mount', () => tip.dispose(), 'tooltip')
        return { update: (next) => { if (ctxAlive()) tip.update(lines(next), { side }) }, dispose }
      },
      // 落点提示:LCL 那一份(dropIndicator.ts),换落点原地淡出淡入、颜色跟主题;插件停用 / 重载时统一收掉。同步可用。
      dropIndicator: (opts = {}) => {
        if (!ctxAlive()) return { line() {}, zone() {}, hide() {}, land() {}, dispose() {} }
        const host = opts && typeof opts === 'object' && opts.host instanceof HTMLElement ? opts.host : undefined
        const ind = createDropIndicator({ host })
        let alive = true
        // 落位:还在等重渲的、正在飞的,停用 / 重载那一刻一起收(内联样式还回去)
        const waits = new Set<() => void>()
        const flying = new Map<HTMLElement, number>() // 元素 → 收尾计时(同一行再落一次就换成新的那个)
        const dispose = scope.own('mount', () => {
          alive = false; ind.destroy()
          for (const w of waits) w()
          for (const [el, t] of flying) { window.clearTimeout(t); landCancel(el) }
          waits.clear(); flying.clear()
        }, 'dropIndicator')
        const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
        const rect = (r: unknown) => { const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>; return { x: num(o.x), y: num(o.y), w: num(o.w), h: num(o.h) } }
        const key = (o: unknown): string | undefined => { const k = (o as { key?: unknown } | undefined)?.key; return typeof k === 'string' || typeof k === 'number' ? String(k) : undefined }
        return {
          line: (r, o) => { if (alive) ind.line(rect(r), { key: key(o), axis: (o as { axis?: unknown } | undefined)?.axis === 'v' ? 'v' : 'h' }) },
          zone: (r, o) => { if (alive) ind.zone(rect(r), { key: key(o) }) },
          hide: () => { if (alive) ind.hide() },
          land: (target, from) => {
            if (!alive) return
            const o = (from && typeof from === 'object' ? from : {}) as Record<string, unknown>
            if (!Number.isFinite(o.x) || !Number.isFinite(o.y)) return
            const at = { x: o.x as number, y: o.y as number }
            const fly = (el: HTMLElement): void => {
              if (!alive || !landDrop(el, at)) return
              window.clearTimeout(flying.get(el))
              flying.set(el, window.setTimeout(() => flying.delete(el), 400))
            }
            if (target instanceof HTMLElement) { fly(target); return }
            if (typeof target !== 'function') return
            const find = (): HTMLElement | null => { try { const el = target(); return el instanceof HTMLElement ? el : null } catch { return null } }
            let stop = (): void => {}
            stop = landWhenMoved(find, at, { onMoved: (el) => { waits.delete(stop); fly(el) } })
            waits.add(stop)
            window.setTimeout(() => { stop(); waits.delete(stop) }, 1500)
          },
          dispose,
        }
      },
      mountSelectionBar: (root, opts = {}) => {
        if (!ctxAlive()) return { show() {}, hide() {}, update() {}, dispose() {} }
        if (!(root instanceof HTMLElement)) throw new TypeError('mountSelectionBar needs an HTMLElement')
        if (opts === null || typeof opts !== 'object') throw new TypeError('mountSelectionBar options must be an object')
        let mounted: import('./types').PluginSelectionBarHandle | null = null
        let cancelled = false
        const pending = { ...opts }
        let shown: Parameters<import('./types').PluginSelectionBarHandle['show']>[0] | null = null
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'selectionBar')
        void import('./selectionBarSurface').then((m) => {
          if (cancelled) return
          mounted = m.mountPluginSelectionBar(root, pluginId, pending)
          if (shown) mounted.show(shown)
        }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" selection bar mount failed`, e) })
        return {
          show(sel) { if (cancelled) return; if (mounted) mounted.show(sel); else shown = sel },
          hide() { shown = null; mounted?.hide() },
          update(patch) { if (!cancelled && patch && typeof patch === 'object') { Object.assign(pending, patch); mounted?.update(patch) } },
          dispose,
        }
      },
      // 工具岛(见 toolIslandSurface.tsx):和 FloatingToc 一样叠一层、不接管 root,不走 claimHostMount。row 在这里同步建好
      // (句柄一返回插件就往里画),装好之前的 showRow / setActive / update 攒着。
      mountToolIsland: (root, opts) => {
        const row = document.createElement('div')
        if (!ctxAlive()) return { row, showRow() {}, setActive() {}, update() {}, dispose() {} }
        if (!(root instanceof HTMLElement)) throw new TypeError('mountToolIsland needs an HTMLElement')
        if (!opts || typeof opts !== 'object' || !Array.isArray(opts.tools) || typeof opts.onPick !== 'function') throw new TypeError('mountToolIsland needs { tools: [...], onPick(id) }')
        const checkSlots = (s: unknown): void => {
          if (s == null) return
          if (typeof s !== 'object') throw new TypeError('mountToolIsland slots must be an object')
          for (const v of Object.values(s)) if (v != null && !(v instanceof HTMLElement)) throw new TypeError('mountToolIsland slots must be HTMLElements')
        }
        checkSlots(opts.slots)
        const pending = { ...opts }
        let open = false
        let mounted: import('./types').PluginToolIslandHandle | null = null
        let cancelled = false
        const dispose = scope.own('mount', () => { cancelled = true; mounted?.dispose(); mounted = null }, 'toolIsland')
        void import('./toolIslandSurface').then((m) => {
          if (cancelled) return
          mounted = m.mountPluginToolIsland(root, pluginId, row, pending)
          if (open) mounted.showRow(true)
        }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" tool island mount failed`, e) })
        return {
          row,
          showRow(o) { if (cancelled) return; open = !!o; mounted?.showRow(open) },
          setActive(id) { if (cancelled) return; pending.active = id; mounted?.setActive(id) },
          update(patch) {
            if (cancelled || !patch || typeof patch !== 'object') return
            checkSlots(patch.slots)
            Object.assign(pending, patch)
            mounted?.update(patch)
          },
          dispose,
        }
      },
      // 白板层:宿主的白板引擎当成一张透明、无界面的层挂进插件的元素(见 boardSurface.tsx)。视口归调用方,所以这里
      // 只校验它的形状;引擎(6 MB)在第一次用到时才装。句柄同步可用:装载期间的 update 攒着,装好一起生效。
      mountBoard: (el, opts) => {
        if (!(el instanceof HTMLElement)) throw new TypeError('mountBoard needs an HTMLElement')
        if (!opts || !Array.isArray(opts.scene?.elements)) throw new TypeError('mountBoard needs scene.elements (an array)')
        if (!isBoardViewport(opts.viewport)) throw new TypeError('mountBoard needs viewport { scrollX, scrollY, zoom } (finite numbers, zoom > 0)')
        const pending = { ...opts }
        let mounted: import('./types').PluginBoardHandle | null = null
        let cancelled = false
        const dispose = scope.own('mount', () => { cancelled = true; if (mounted) pending.scene = mounted.getScene(); mounted?.dispose(); mounted = null }, 'board')
        if (!cancelled) {
          const mine = claimHostMount(el)
          void import('./boardSurface').then((m) => {
            if (cancelled) return
            if (!mine()) { dispose(); return }
            mounted = m.mountPluginBoard(el, pending)
          }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" board mount failed`, e) })
        }
        return {
          update(patch) {
            if (cancelled) return
            if (patch.scene && !Array.isArray(patch.scene.elements)) throw new TypeError('mountBoard update: scene.elements must be an array')
            if (patch.viewport && !isBoardViewport(patch.viewport)) throw new TypeError('mountBoard update: viewport needs finite scrollX / scrollY and zoom > 0')
            Object.assign(pending, patch)
            mounted?.update(patch)
          },
          getScene: () => mounted?.getScene() ?? pending.scene,
          undo() { mounted?.undo() },
          redo() { mounted?.redo() },
          dispose,
        }
      },
      boardToSvg: async (scene, o) => {
        if (!scene || !Array.isArray(scene.elements)) throw new TypeError('boardToSvg needs scene.elements (an array)')
        if (!ctxAlive() || !scene.elements.length) return null
        const m = await import('./boardSurface')
        return ctxAlive() ? m.pluginBoardToSvg(scene, o) : null
      },
    } } : {}),
    // Dashboard 配方编译:纯函数,格式(围栏/frontmatter 词表)留在宿主 —— 插件手抄格式
    // 就是没版本契约的公开 API(接缝评审 P8)。写盘/打开由插件走既有 ctx.app 面。
    dashboard: {
      source: (recipe, sourceOpts) => compileDashboardRecipe(recipe, { existingFileText: sourceOpts?.existingFileText }),
      // 不依赖笔记库的原生仪表盘挂载。动态 import:dashboardSurface → views/DashboardGridView → …→
      // amadeusNav → 本文件,静态引就是环(openFile 同款破法)。返回的卸载函数同步可用,
      // 挂载还在飞时调用 = 取消。
      mount: (el, o) => {
        let disposeMounted: (() => void) | null = null
        let cancelled = false
        // 内存作用域的 pageStore 与 React 树不许在插件死后还活着:插件不卸,关账卸。
        const dispose = scope.own('mount', () => { cancelled = true; disposeMounted?.(); disposeMounted = null }, 'dashboard')
        const mine = cancelled ? () => false : claimHostMount(el) // 已吊销的上下文不许认领:会把新上下文那次请求挤掉
        void import('./dashboardSurface').then((m) => {
          if (cancelled || !el.isConnected || !mine()) { dispose(); return }
          disposeMounted = m.mountPluginDashboard(pluginId, el, o).dispose
        }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" dashboard mount failed`, e) })
        return dispose
      },
    },
    // 面板里的原生多维表(只读、内存行)。与 dashboard.mount 同款三件套:动态 import 破环、
    // cancelled 标志 + el.isConnected 复检;挂载记在本次激活的账上,关账排空。
    // ⚠️校验**同步**先做:tableSurface 还在飞的时候抛出去,插件才来得及降级(抛进 then 里 = 插件
    // 永远收不到,容器空着还没有报错)。import 落地前来的 update 只换 pending 规格。
    // 宿主没有 DOM(SSR / 台架式 node 环境)时整条省略 —— 哑桩会让插件走进原生分支然后什么都不画。
    ...(typeof document !== 'undefined' ? { table: {
      caps: { fold: true },
      mount: (el: HTMLElement, spec: TableSpec) => {
        validateTableSpec(spec)
        let handle: { update(s: TableSpec): void; dispose(): void } | null = null
        let pending = spec
        let cancelled = false
        // body 级弹层宿主也在这一卸里收,漏了就是页面上一堆空 div。
        const dispose = scope.own('mount', () => { cancelled = true; handle?.dispose(); handle = null }, 'table')
        const mine = cancelled ? () => false : claimHostMount(el) // 已吊销的上下文不许认领:会把新上下文那次请求挤掉
        void import('./tableSurface').then((m) => {
          // 只认 cancelled,**不看 el.isConnected**:面板每次重渲都会把容器掀掉再由 panel-lib 认领回来,
          // import 落地那一刻容器多半正游离着 —— 此时放弃 = 句柄永远为空、容器永远空白且不回落。
          // React 往游离节点上挂根是合法的,认领回 DOM 就显示。
          if (cancelled) return
          if (!mine()) { dispose(); return }
          handle = m.mountPluginTable(pluginId, el, pending)
        }).catch((e) => { console.error(`[amadeus] plugin "${pluginId}" table mount failed`, e) })
        return {
          update: (s: TableSpec) => {
            validateTableSpec(s)
            pending = s
            handle?.update(s)
          },
          dispose,
        }
      },
    } } : {}),
    registerPropertyType: (def) => {
      registerPropType(def)
      // 按身份撤:同 type 后来被别家顶掉了,就别把别家活着的那份摘了。
      scope.own('propertyType', () => { if (getPropertyType(def.type) === def) unregisterPropType(def.type) }, def.type)
      set((s) => ({ propertyTypes: [...s.propertyTypes, { pluginId, item: def }] }))
    },
    // 成就:注册/计数都在 achievements/store 内强制 plugin:<id>: 前缀(防撞官方 id/伪造官方计数)。
    achievements: {
      // 嵌在 ctx.achievements 里(末尾那个按成员名的闸够不着):已停用就不登记;登记了就记账,关账整插件撤。
      registerSeries: (def) => {
        if (!ctxAlive()) return
        registerPluginSeries(pluginId, def)
        scope.ownOnce('achievements', () => unregisterPluginAchievements(pluginId))
      },
      track: (event, n) => { if (ctxAlive()) track(`plugin:${pluginId}:${event}`, n) },
      // 只读:官方事件读裸名(带 `plugin:` 的一律当 0 —— 读别家插件的计数没有正当用途);own 读自己 track 过的那个名字。
      count: (event, opts) => {
        const key = opts?.own ? `plugin:${pluginId}:${event}` : String(event ?? '')
        if (!opts?.own && key.startsWith('plugin:')) return 0
        return useAchievements.getState().counters[key] || 0
      },
      subscribe: (cb) => {
        if (!ctxAlive()) return () => {}
        const off = useAchievements.subscribe((s, prev) => { if (s.counters !== prev.counters || s.claimed !== prev.claimed) cb() })
        const h = scope.own('achievements.subscribe', off)
        return () => h()
      },
      isClaimed: (id) => !!useAchievements.getState().claimed[`plugin:${pluginId}:${id}`],
      claim: (id) => { if (ctxAlive()) useAchievements.getState().claim(`plugin:${pluginId}:${id}`) },
    },
    // 上手提示(2026-11-02):提示声明在 manifest guide.tips,出不出由宿主 guideTips 定;这里只给「请出一条」和读状态。
    guide: {
      show: (id) => { if (ctxAlive()) requestTip(pluginId, String(id ?? '')) },
      state: (id) => tipState(pluginId, String(id ?? '')),
    },
    // 主页小组件(2026-11-07):卡声明在 manifest `widgets`,这里只喂数据(只读,宿主画);登记即记账,关账整插件撤。
    widgets: {
      provide: (id, fn) => {
        const wid = String(id ?? '')
        if (!ctxAlive() || typeof fn !== 'function') return { dispose: () => {} }
        if (!get().plugins.find((p) => p.id === pluginId)?.widgets?.some((w) => w.id === wid)) {
          console.warn(`[amadeus] 插件 ${pluginId} 的 manifest widgets 里没有 "${wid}",ctx.widgets.provide 被忽略`)
          return { dispose: () => {} }
        }
        installWidgetScope()
        const off = providePluginWidget(pluginId, wid, fn)
        scope.ownOnce('widgets', () => revokePluginWidgets(pluginId))
        return { dispose: () => { if (ctxAlive()) off() } }
      },
      invalidate: (id) => { if (ctxAlive()) invalidatePluginWidget(pluginId, id === undefined ? undefined : String(id)) },
    },
    // 收件箱(2026-10-17):只给首方内置包 —— 一封「系统消息」长得和宿主自己发的一样,不能让任意插件往用户面前塞。
    ...(get().plugins.find((p) => p.id === pluginId)?.locked
      ? {
          inbox: {
            agentRecipients: async () => {
              if (!ctxAlive() || !desktopActivityAvailable()) return []
              const { mailRequest } = await import('../../stores/agentMail')
              const boxes = await mailRequest<{ slug:string; key:string }[]>({ op:'directory' })
              return ctxAlive() ? boxes.map(({ slug, key }) => ({ slug, key })) : []
            },
            post: async (msg: { title: string; body?: string; agentRecipient?: string; idempotencyKey?: string }): Promise<string | null> => {
              if (!ctxAlive() || !msg?.title) return null
              try {
                if (msg.agentRecipient !== undefined) {
                  if (!desktopActivityAvailable() || !msg.agentRecipient) return null
                  const { postAgentLetter } = await import('../../stores/agentMail')
                  if (!ctxAlive() || !/^[a-f0-9]{64}$/.test(msg.agentRecipient)) return null
                  return await postAgentLetter(msg.agentRecipient, String(msg.title), String(msg.body ?? ''),
                    msg.idempotencyKey ?? crypto.randomUUID(), pluginId)
                }
                const r = await postInboxMessage(homeTarget(), { title: String(msg.title), body: String(msg.body ?? ''), sender_id: `plugin:${pluginId}` })
                void import('../../stores/inboxStore').then((m) => { void m.useInbox.getState().refreshList(); void m.useInbox.getState().refreshUnread() })
                return r?.id ?? null
              } catch { return null }
            },
            archive: async (id: string): Promise<void> => {
              if (!ctxAlive() || !id) return
              await patchInboxMessage(homeTarget(), id, { archived: true }).catch(() => {})
              void import('../../stores/inboxStore').then((m) => { void m.useInbox.getState().refreshList(); void m.useInbox.getState().refreshUnread() })
            },
            registerCard: (card: PluginInboxCard) => {
              if (!ctxAlive() || !card) return
              setInboxCard(pluginId, { sender: card.sender, mount: card.mount })
              scope.ownOnce('inbox.card', () => setInboxCard(pluginId, null))
            },
          },
        }
      : {}),
    // 必应每日壁纸(10-18,主页插件化 S6):桌面经主进程拉(只认 https + *.bing.com,渲染层直连会被 CSP 拦),网页版走同源
    // /api/wallpaper/daily —— 和内置主页同一个 fetchBingWallpapers。公开图片,不设能力闸。
    wallpaper: {
      bing: async (locale) => {
        if (!ctxAlive()) return []
        return fetchBingWallpapers(locale === 'en' ? 'en' : 'zh')
      },
    },
    // 活动日志:同款前缀纪律(插件伪造不了官方事件);拼行/消毒在 main 侧 activityLog.ts。停用后不许再记。
    activity: {
      log: (event, detail) => { if (ctxAlive()) act(`plugin:${pluginId}:${event}`, detail) },
    },
    // 自动化播种:**探针给得出后端配置的宿主才注入**(闸看 waitBackend 在不在,不看 readTangu() 本身:
    // 台架假探针 / 旧宿主没有这条 = 与非 Tangu 宿主同口径,ctx.automation 整个不存在)。
    // 没有本机引擎的宿主(手机)同样不注入 —— 判据见 automationHost。
    // 前缀纪律同 achievements/activity:id 在宿主拼,插件只给 key(见 pluginAutomation.ts)。
    ...(automationHost()
      ? {
          automation: {
            ensure: (rules: PluginAutomationRule[]) => ensurePluginAutomation(pluginId, rules),
            registerTrigger: async (trigger: PluginAutomationTrigger) => (ctxAlive() ? registerPluginTrigger(pluginId, trigger) : { ok: false, error: 'plugin disabled' }),
            emit: (id: string, payload?: Record<string, unknown>) => { if (ctxAlive()) emitPluginTrigger(pluginId, id, payload) },
          },
        }
      : {}),
    // 日历成员登记:只依赖 pageStore 的 vault,不需要探针闸。已是成员 no-op(不覆盖用户改过的列映射);
    // 库还没恢复就等它恢复(与 ensure 同一个 60s 窗口),同步返回 void。
    // 'calendar' 能力档(叠加源 + 日历设置):**manifest 声明过才有**,ensureMember 这一档人人有(见 types 的两档说明)。
    calendar: {
      ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('calendar')
        ? { ...createCalendarApi({ alive: ctxAlive, own: (off) => scope.own('subscription', off, 'calendar') }),
            events: createCalendarEventsApi({ alive: ctxAlive, own: (off) => scope.own('subscription', off, 'calendarEvents') }),
            // Muse 来源的「先弹卡」(2026-12-19,随用随走第 4 项):停用时撤;处理器只在插件还活着时被调
            registerSourceOpener: (open: PluginCalendarSourceOpener) => {
              if (!ctxAlive() || typeof open !== 'function') return () => {}
              // 停用发生在插件处理的半路:它回的 true 不算(弹出的东西已随停用收掉),让宿主退回整页
              const guarded = async (req: Parameters<PluginCalendarSourceOpener>[0]): Promise<boolean> => ctxAlive() && (await open(req)) === true && ctxAlive()
              return scope.own('subscription', registerCalendarSourceOpener(pluginId, guarded), 'calendarSourceOpener')
            } }
        : {}),
      ensureMember: (dbPath: string, dateColId: string, checkboxColId?: string) => {
        const p = normalizeVaultRel(dbPath)
        const dateCol = String(dateColId || '').trim()
        if (!p || !dateCol) return
        const apply = (vault: string): void => {
          const cal = useCalendarConfig.getState()
          if (memberOf(vault, cal.byVault, p)) return
          // auto:随账号走的库上只补不覆盖(另一台已经把这张表配成别的列,不拿插件的缺省盖掉)
          cal.addMember(vault, p, dateCol, String(checkboxColId || '').trim() || undefined, { auto: true })
        }
        const now = usePageStore.getState().vaultRoot
        if (now) apply(now)
        else void waitVaultRoot(ENSURE_WAIT_MS).then((v) => { if (v) apply(v) })
      },
    },
    // Tangu 只读探针:**探针装了才注入**(纯 Amadeus 壳 / unit 设备页上 ctx.tangu 整个不存在,
    // 插件据此判断宿主形态)。不是权限闸 —— 模型名不敏感,不进 manifest capabilities 白名单。
    ...(readTangu()
      ? {
          tangu: {
            ...(readTangu()?.waitBackend ? {
              request: async (engineId: string, path: string, opts: PluginRequestOptions = {}): Promise<unknown> => {
                if (!ctxAlive()) throw new Error('plugin disabled')
                // 引擎按**安装目录名**挂路由,目录名可以和插件 id 不同(商店按 install_slug 落目录)。拿插件 id 去拼,
                // 两者不一样时就是 404、运行那一半整个不通。旧主进程不报目录名时退回 id(= 从前的行为)。
                const bundle = get().plugins.find((p) => p.id === pluginId)?.bundle
                const route = pluginRequestPath(bundle?.dir ?? pluginId, engineId, path, bundle?.enginePlugins ?? [])
                const method = opts.method ?? 'GET'
                if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('Invalid request method')
                if (!readTangu()?.hostExecution?.()) throw hostRefusal('ctx.tangu.request', 'A local engine is required')
                const ac = new AbortController()
                const stop = scope.own('request', () => ac.abort(), 'plugin route')
                const onAbort = (): void => ac.abort()
                opts.signal?.addEventListener('abort', onAbort)
                if (opts.signal?.aborted) ac.abort()
                try {
                  const cfg = await readTangu()?.waitBackend?.(15_000)
                  if (!ctxAlive() || ac.signal.aborted) throw new Error('plugin disabled or request cancelled')
                  if (!cfg || !readTangu()?.hostExecution?.()) throw hostRefusal('ctx.tangu.request', 'Local engine is unavailable', !cfg)
                  const result = await engineJsonRequest(connectionTarget(cfg), route, {
                    method, signal: ac.signal,
                    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
                  })
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  if (ctxAlive()) clearHostDenials(pluginId, 'ctx.tangu.request') // 旧一次激活在途的请求成功了,别撤新一次激活的记录
                  return result
                } finally { opts.signal?.removeEventListener('abort', onAbort); stop.forget() }
              },
            } : {}),
            ...(automationHost() && !hostTangu()?.mobile ? {
              connectChannel: async (kind: string, fields: Partial<Record<'appId' | 'appSecret' | 'botToken', string>>, options?: { modelId?: string }) => {
                try {
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  if (typeof kind !== 'string' || !/^[a-z][a-z0-9-]{1,15}$/.test(kind)) throw new Error('Invalid channel kind')
                  if (!readTangu()?.hostExecution?.()) throw hostRefusal('ctx.tangu.connectChannel', 'A local engine is required')
                  const cfg = await readTangu()?.waitBackend?.(15_000)
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  if (!cfg || !readTangu()?.hostExecution?.()) throw hostRefusal('ctx.tangu.connectChannel', 'Local engine is unavailable', !cfg)
                  const target = connectionTarget(cfg)
                  const { channels } = await engineJsonRequest<{ channels: ChannelOwnership[] }>(target, '/agent/channels')
                  const bundle = get().plugins.find((p) => p.id === pluginId)?.bundle
                  const channel = channels.find((c) => c.kind === kind)
                  const patch = ownedChannelPatch(channel, fields, bundle?.dir ?? pluginId, bundle?.enginePlugins ?? [])
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  // Only fills an empty slot: a model the user picked in the channel's settings stays.
                  const modelId = typeof options?.modelId === 'string' && !channel?.modelId ? options.modelId : ''
                  await engineJsonRequest(target, `/agent/channels/${kind}/config`, { method: 'PUT', body: JSON.stringify(modelId ? { ...patch, modelId } : patch) })
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  const r = await engineJsonRequest<{ accountId: string; label: string; sessionId: string; pairing?: { code: string; expiresAt: number } }>(
                    target, `/agent/channels/${kind}/connect`, { method: 'POST', body: JSON.stringify({ showsPairingCode: true }) })
                  if (!ctxAlive()) throw new Error('plugin disabled')
                  clearHostDenials(pluginId, 'ctx.tangu.connectChannel')
                  return { ok: true as const, accountId: r.accountId, label: r.label, sessionId: r.sessionId, ...(r.pairing && { pairing: r.pairing }) }
                } catch (e) { return { ok: false as const, error: String((e as Error)?.message || e) } }
              },
            } : {}),
            // 建 Agent / 导入会话(2026-11-16+):声明 "agentImport" 且探针给得出才注入。写进本端引擎(桌面本机、手机 / 网页云端),
            // 会话追加不覆盖;活性由探针在每一批之间复查,停用后不再往下写。
            ...(readTangu()?.importSessions && get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('agentImport') ? {
              createAgent: async (input: import('./tanguSeam').TanguCreateAgentInput): Promise<import('./tanguSeam').TanguCreateAgentResult> => {
                if (!ctxAlive()) return { ok: false, error: 'plugin disabled' }
                const probe = readTangu()
                if (!probe?.createAgent) return { ok: false, error: 'createAgent is not available on this host' }
                return probe.createAgent(input, ctxAlive)
              },
              importSessions: async (input: import('./tanguSeam').TanguImportSessionsInput): Promise<import('./tanguSeam').TanguImportSessionsResult> => {
                if (!ctxAlive()) return { ok: false, error: 'plugin disabled', results: [] }
                const probe = readTangu()
                if (!probe?.importSessions) return { ok: false, error: 'importSessions is not available on this host', results: [] }
                return probe.importSessions(input, ctxAlive)
              },
            } : {}),
            ...(readTangu()?.openSession ? {
              openSession: async (sessionId: string): Promise<void> => {
                if (!ctxAlive()) return
                if (!/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Invalid session ID')
                // 浮窗(设置 / 商店里插件的详情页)没有对话区:交给主窗开,与 ctx.app.openLink 同一条通道(2026-11-16)。
                if (windowKind() !== 'main' && hostTangu()?.requestMainAction) {
                  hostTangu()?.requestMainAction?.('open-link', `forsion://session/${sessionId}`)
                  return
                }
                await readTangu()?.openSession?.(sessionId, ctxAlive)
              },
            } : {}),
            // 把一段引用交给原生侧栏对话(同笔记「问 Tangu」):只在主窗口送达 —— 独立窗 / Mini / 浮窗没有侧栏对话,
            // 回 false 让插件走自己的退路。调用时才读探针(没有 Tangu 对话能力的宿主同样回 false)。
            askInChat: (text: string): boolean => {
              if (!ctxAlive() || typeof text !== 'string' || !text.trim() || windowKind() !== 'main') return false
              const ask = readTangu()?.askInChat
              if (!ask) return false
              ask(text.slice(0, 20_000))
              return true
            },
            activeModel: () => readTangu()?.activeModel() ?? null,
            models: () => readTangu()?.models() ?? [],
            ...(readTangu()?.modelCatalog ? { modelCatalog: async (kind: import('../../../../shared/pluginModelPicker').PluginModelKind) => { if (!ctxAlive()) throw new Error('plugin disabled'); const catalog = await readTangu()!.modelCatalog!(kind); if (!ctxAlive()) throw new Error('plugin disabled'); return catalog } } : {}),
            // Agent 名册(2026-09-20):同 agentStatus 的姿势 —— 调用时才读探针,探针缺这条(旧宿主 /
            // 台架假探针)给空数组,插件据此退回「只认当前会话的 Agent」。
            agents: () => readTangu()?.agents?.() ?? [],
            // Only the bundled local feed can display the same portraits as Chat.
            ...(pluginId === 'forsion-luoshu' && owner.preinstalled ? {
              // Private adapter for the bundled desktop feed only. Dispose the
              // projection with this exact activation, including in-flight reads.
              connectActivity: (source: FeedSource) => {
                if (ctxAlive() && windowKind() === 'main' && desktopActivityAvailable()) {
                  scope.own('subscription', connectFeed(source), 'local feed')
                  return () => {
                    if (!ctxAlive() || useFeed.getState().source !== source) return
                    resetFeed()
                    void refreshFeed()
                  }
                }
              },
              // Full-page Luoshu transitions use the same host liquid surface as the ribbon.
              openFeedSurface: (source: HTMLElement, panel: HTMLElement) =>
                ctxAlive() && source.isConnected && panel.isConnected ? openPanel(source, panel) : undefined,
              localPortrait: (slug: string | null) => ctxAlive() ? readTangu()?.localPortrait?.(slug) : undefined,
            } : {}),
            activeSpace: () => readTangu()?.activeSpace() ?? null,
            session: () => readTangu()?.session?.() ?? null,
            subscribe: (cb: () => void) => scope.own('subscription', readTangu()?.subscribe(cb) ?? (() => {}), 'tangu'),
            // Agent 状态(2026-09-19):调用时才读探针(台架可以事后换探针)。探针缺这条(旧台架)→ 恒 idle,
            // 与契约「缺席按 idle 处理」同口径;省略 sessionId 时此处拿不到 activeId(appStore 有 import 环),报 null。
            // 2026-11-13 起会话参数也收 { sessionId?, runId? }(按 runId 找正在跑它的会话,见 stores/agentStatus.ts)
            agentStatus: (sid?: TanguSessionTarget): TanguAgentStatus => readTangu()?.agentStatus?.(sid) ?? idleAgentStatus(typeof sid === 'string' ? sid : null),
            // 插件加的 Chat 模式的界面半(只收数据,views/chatModes.ts 校验)。引擎那半在 tangu-plugin.json 的 modes,两半按模式名对上;
            // 引擎按安装目录名 / 包内引擎插件 id 认插件,和插件 id 不同时几个名字都登记。停用 / 卸载时随 scope 撤掉。
            // 声明当场校验、拷成冻结的纯数据(之后插件再改来件也不影响);引擎闸关着(GET /agent/plugin-modes 的 enabled 不是 true)不登记。
            registerChatMode: (def: unknown): void => {
              if (!ctxAlive()) return
              const bundle = get().plugins.find((p) => p.id === pluginId)?.bundle
              const owners = [pluginId, bundle?.dir, ...((bundle?.enginePlugins ?? []) as unknown[])].filter((x): x is string => typeof x === 'string' && !!x)
              // 卡片按生效 id 登记(ctx.summary.registerCard),声明里写包名的卡改写成 plugin:<pluginId>:<卡>
              const items = parseChatModeRender(owners, def, pluginId)
              if (!items.length) return
              // 声明点名的卡先扣下(闸关着就一直扣着),闸开了登记上模式再放开这个插件的全部扣留
              scope.own('registration', holdModeCards(pluginId, items), 'chatMode')
              // 只等十几秒、或没问到就算了的话,这扇窗口里模式一直没有界面,只能重开
              void modesGate(ctxAlive).catch(() => false).then((open) => {
                if (!open || !ctxAlive()) return
                scope.own('registration', installChatModeRenders(items), 'chatMode')
                releaseModeCards(pluginId)
              })
            },
            // 另开一条本包模式的会话(草稿不发送):modeId 是短名,只拼本包引擎插件名下的完整 id,开不了别家的模式。
            ...(readTangu()?.startChatMode
              ? {
                  startChatMode: async (modeId: string, opts?: { draft?: string }): Promise<{ ok: boolean; error?: string; sessionId?: string }> => {
                    try {
                      if (!ctxAlive()) return { ok: false, error: 'plugin disabled' }
                      if (typeof modeId !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(modeId)) return { ok: false, error: 'invalid mode id' }
                      const probe = readTangu()
                      if (!probe?.startChatMode) return { ok: false, error: 'startChatMode is not available on this host' }
                      const modes = ownModeIds(get, pluginId, modeId)
                      if (!modes.length) return { ok: false, error: 'this plugin has no engine plugin' }
                      const draft = typeof opts?.draft === 'string' ? opts.draft : undefined
                      return await probe.startChatMode({ modes, ...(draft ? { draft } : {}), alive: ctxAlive })
                    } catch (e) {
                      return { ok: false, error: String((e as { message?: unknown } | null)?.message ?? e) }
                    }
                  },
                }
              : {}),
            subscribeAgentStatus: (cb: (s: TanguAgentStatus) => void, sid?: TanguSessionTarget): (() => void) => {
              if (!ctxAlive()) return () => {}
              return scope.own('subscription', readTangu()?.subscribeAgentStatus?.(cb, sid) ?? (() => {}), 'agentStatus')
            },
            // 停止(2026-11-13+):探针给得出才注入。停用后的插件停不了任何 run。
            ...(readTangu()?.stop ? {
              stop: async (target?: TanguSessionTarget): Promise<boolean> => {
                if (!ctxAlive()) return false
                return (await readTangu()?.stop?.(target)) === true
              },
            } : {}),
            // 开一个可见的新对话:探针给得出才注入(同 automation 的闸)。放行规则都在这一层:
            //  ① send:true 只对**本插件捆绑包播种的** Agent 生效(清单有 + 播种标记是本插件),别家 Agent /
            //     撞名没播成的 slug 降级为预填、由用户按回车 —— 插件不能替用户花别人的 token、开别家 Agent 的 host 工具;
            //  ② folder(库相对)→ 本机绝对路径走**与 ctx.app.hostPath 同一个函数**:无库 / 非本机执行 /
            //     `..` / 绝对路径 / 盘符 → null → 不带 cwd(用默认工作区),契约是「忽略」而不是报错;
            //  ③ 活性:入口判一次;问归属的 IPC 之后再判一次;探针里等 Agent 名册那一拍由 alive 回调复查(之后才动界面)。
            //     探针返回之后不再有副作用,不需要再判。
            ...(readTangu()?.startChat
              ? {
                  chatSelection: true as const,
                  chatImages: true as const,
                  startChat: async (o: { agent?: string; prompt: string; send?: boolean; folder?: string; modelId?: string; thinkingLevel?: import('../../../../shared/chatBox').ChatBoxSelection['thinkingLevel']; images?: ReadonlyArray<{ bytes: Uint8Array; name?: string; mime?: string }> }): Promise<TanguStartChatResult> => {
                    if (!ctxAlive()) return { ok: false, error: 'plugin disabled' }
                    const probe = readTangu()
                    if (!probe?.startChat) return { ok: false, error: 'startChat is not available on this host' }
                    const images = normalizeChatImages(o?.images)
                    if (!images) return { ok: false, error: `images must be up to ${CHAT_IMAGE_MAX_COUNT} PNG / JPEG / WebP / GIF pictures of at most 20 MB` }
                    const agent = typeof o?.agent === 'string' ? o.agent.trim() : ''
                    // 「本插件的 Agent」= 清单里有 **且** 引擎当初是从本插件播种的它(主进程比 .bundle-origin 标记)。
                    // 只看清单会放行撞名:同 slug 已存在(用户自建 / xyra / 别家插件先播)时引擎永不覆盖,
                    // 插件却能对别人的 Agent 直发。桥缺这条(web / 移动 / Unit / 台架)或缺标记 → 降级为预填。
                    const listed = !!agent && (get().plugins.find((p) => p.id === pluginId)?.bundle?.agents ?? []).includes(agent)
                    let own = false
                    if (listed && o?.send) {
                      try { own = (await amadeus?.bundleAgentOwned?.(pluginId, agent)) === true } catch { own = false }
                      if (!ctxAlive()) return { ok: false, error: 'plugin disabled' } // 等 IPC 那一拍里被禁用
                    }
                    const folder = typeof o?.folder === 'string' ? o.folder.trim().replace(/[\\/]+$/, '') : ''
                    const cwd = (folder && appApi.hostPath?.(folder)) || undefined
                    // 小窗没有完整的对话界面:草稿交给主窗,在那边走同一个函数(multiWindow.ts 的 onChatHandoff)
                    if (windowKind() === 'mini' && window.tangu?.chatHandoff && (images.length || !(o?.send && own))) {
                      const prompt = String(o?.prompt ?? '')
                      if (!prompt.trim() && !images.length) return { ok: false, error: 'prompt is required' }
                      window.tangu.chatHandoff({ prompt, files: images, ...(agent ? { agent } : {}), ...(o?.modelId ? { modelId: o.modelId } : {}), ...(o?.thinkingLevel ? { thinkingLevel: o.thinkingLevel } : {}), ...(cwd ? { cwd } : {}) })
                      return { ok: true }
                    }
                    return probe.startChat({
                      ...(agent ? { agent } : {}),
                      prompt: String(o?.prompt ?? ''),
                      send: !!o?.send && own,
                      ...(images.length ? { images } : {}),
                      ...(o?.modelId ? { modelId: o.modelId } : {}),
                      ...(o?.thinkingLevel ? { thinkingLevel: o.thinkingLevel } : {}),
                      ...(cwd ? { cwd } : {}),
                      alive: ctxAlive,
                    })
                  },
                }
              : {}),
            // 把原生对话挂进插件自己的视图(2026-10-04):探针给得出才注入。与 startChat 的**预填档**同一条放行口径 ——
            //  ① 永不替用户送出(句柄只有 quote / prefill:引用条与输入框草稿,回车由用户按),所以 Agent 不设「必须是自家捆绑」那道闸,
            //     名册里有就行(不存在 → ready 给 ok:false);
            //  ② folder(库相对)→ 本机绝对路径走 ctx.app.hostPath(同 startChat),但**等后端就绪后才解析**(探针调 resolveCwd):
            //     给了 folder 却解析不出来 → ready 给 ok:false,不悄悄落成沙箱对话(常驻对话接错目录比开不了更糟);
            //  ③ 禁用 / 重载时宿主把挂载收掉(scope),此后 quote / prefill 不再生效。
            ...(readTangu()?.mountChat
              ? {
                  chatModeLock: true as const,
                  mountChat: (el: HTMLElement, o?: { agent?: string; folder?: string; title?: string; mode?: string; onSession?: (sessionId: string) => void }): import('./tanguSeam').TanguChatMount => {
                    if (!(el instanceof HTMLElement)) throw new TypeError('mountChat needs an HTMLElement')
                    const probe = readTangu()
                    if (!ctxAlive() || !probe?.mountChat) return { ready: Promise.resolve({ ok: false, error: 'plugin disabled' }), quote() {}, prefill() {}, renew: async () => ({ ok: false, error: 'plugin disabled' }), dispose() {} }
                    const agent = typeof o?.agent === 'string' ? o.agent.trim() : ''
                    // 去掉尾巴上的分隔符;整个就是分隔符的(`/`)原样留着,交给 hostPath 判不合法 → 接不上,而不是当成「没给文件夹」
                    const given = typeof o?.folder === 'string' ? o.folder.trim() : ''
                    const folder = given.replace(/[\\/]+$/, '') || given
                    const title = typeof o?.title === 'string' ? o.title.trim().slice(0, 120) : ''
                    // 模式:只拼本包引擎插件名下的完整 id。写了 mode 却拼不出来(写错、本包没有引擎插件)→ 空名单 → ready 给 ok:false,不退成普通对话
                    const locked = o?.mode != null, onSession = o?.onSession
                    const mounted = probe.mountChat(el, {
                      owner: pluginId, ...(agent ? { agent } : {}), ...(title ? { title } : {}),
                      ...(locked ? { modes: ownModeIds(get, pluginId, o.mode) } : {}),
                      ...(typeof onSession === 'function' ? { onSession: (id: string) => { if (ctxAlive()) try { onSession(id) } catch (e) { console.error(`[plugin ${pluginId}] mountChat onSession`, e) } } } : {}),
                      ...(folder ? { folder, resolveCwd: () => appApi.hostPath?.(folder) ?? null } : {}),
                    })
                    const dispose = scope.own('mount', () => mounted.dispose(), 'chat')
                    return { ready: mounted.ready, quote: (text) => { if (ctxAlive()) mounted.quote(text) }, prefill: (text) => { if (ctxAlive()) mounted.prefill(text) },
                      renew: () => (ctxAlive() ? mounted.renew() : Promise.resolve({ ok: false, error: 'plugin disabled' })), dispose }
                  },
                }
              : {}),
            // 新对话输入区(2026-10-18,主页插件化 S2):探针给得出才注入。发送归宿主 —— 插件改不了要发的内容(draft 只读),
            // 所以和 mountChat 一样不设能力闸;回调在插件停用后不再调(beforeSend 不调 = 宿主照样发,用户那一下不丢)。
            ...(readTangu()?.mountComposer
              ? {
                  mountComposer: (el: HTMLElement, o?: import('./tanguSeam').TanguComposerOptions): import('./tanguSeam').TanguComposerMount => {
                    if (!(el instanceof HTMLElement)) throw new TypeError('mountComposer needs an HTMLElement')
                    const probe = readTangu()
                    if (!ctxAlive() || !probe?.mountComposer) return { focus() {}, startVoice() {}, draft: () => '', dispose() {} }
                    const onFocusChange = o?.onFocusChange, beforeSend = o?.beforeSend
                    const mounted = probe.mountComposer(el, {
                      call: o?.call === true,
                      ...(typeof onFocusChange === 'function' ? { onFocusChange: (f: boolean) => { if (ctxAlive()) onFocusChange(f) } } : {}),
                      ...(typeof beforeSend === 'function' ? { beforeSend: () => (ctxAlive() ? beforeSend() : undefined) } : {}),
                    })
                    const dispose = scope.own('mount', () => mounted.dispose(), 'composer')
                    return {
                      focus: () => { if (ctxAlive()) mounted.focus() },
                      startVoice: () => { if (ctxAlive()) mounted.startVoice() },
                      draft: () => (ctxAlive() ? mounted.draft() : ''),
                      // 宿主的输入框有 prefill 才转(2026-11-09+;插件按 typeof 判)
                      ...(typeof mounted.prefill === 'function' ? { prefill: (text: string) => { if (ctxAlive()) mounted.prefill?.(text) } } : {}),
                      dispose,
                    }
                  },
                }
              : {}),
            // 一次性补全(G3-07)与翻译:探针给得出才注入。插件停用 → 关账中止在飞请求并 reject。
            // translate 走引擎现成的 translate 动作,模型取「翻译」模型槽(tanguProbe.complete 里解析),不跟主对话模型。
            ...(readTangu()?.complete
              ? (() => {
                  type OneShot = { signal?: AbortSignal; modelId?: string; onDelta?: (delta: string) => void }
                  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
                  /** 在飞请求记进插件的账:停用 / 重载即中止;插件自己的 signal 也能中止。回调只在插件还活着时转发。 */
                  const scoped = async <T,>(what: string, req: OneShot, run: (o: { signal: AbortSignal; onDelta: (d: string) => void }) => Promise<T>): Promise<T> => {
                    const ac = new AbortController()
                    const stop = scope.own('request', () => ac.abort(), what)
                    const outer = req.signal
                    const onOuter = (): void => ac.abort()
                    outer?.addEventListener('abort', onOuter)
                    if (outer?.aborted) ac.abort()
                    try {
                      const r = await run({
                        signal: ac.signal,
                        onDelta: (d) => { if (ctxAlive()) { try { req.onDelta?.(d) } catch { /* 插件回调抛错不打断流 */ } } },
                      })
                      if (!ctxAlive()) throw new Error('plugin disabled')
                      return r
                    } finally {
                      outer?.removeEventListener('abort', onOuter)
                      stop.forget()
                    }
                  }
                  const oneShot = async (what: 'complete' | 'translate', body: TanguCompleteRequest, req: OneShot): Promise<{ text: string; model?: { id: string; name: string; mt?: boolean } }> => {
                    const probe = readTangu()
                    if (!probe?.complete) throw new Error(`${what} is not available on this host`)
                    // 划线动作 run 里原样交回 cx.signal:宿主补上这段的周边(笔记前后文 / 页面说明 / 标题),插件自己给的优先;
                    // 出结果的模型记回去给结果卡署名(selectionRun.ts)。插件看不到这些字段。
                    const run = selectionRunOf(req?.signal, pluginId)
                    // 周边内容只补给核心翻译插件的 translate(宿主的翻译提示词、输出就是选区的译文);第三方插件自写提示词的
                    // complete 不补 —— 模型可能把没选中的笔记原文回给插件(11-22 Codex 复核)。署名谁都给。
                    const withContext = !!run && what === 'translate' && pluginId === TRANSLATION_PLUGIN_ID
                    const full: TanguCompleteRequest = run && withContext
                      ? {
                          ...body,
                          ...(body.before == null && run.before ? { before: run.before } : {}),
                          ...(body.after == null && run.after ? { after: run.after } : {}),
                          ...(run.title ? { title: run.title } : {}),
                          ...(run.pagePath ? { pagePath: run.pagePath } : {}),
                          ...(run.pageInstructions ? { pageInstructions: run.pageInstructions } : {}),
                        }
                      : body
                    const routed: TanguCompleteRequest = run?.noEngine && what === 'translate' ? { ...full, noEngine: true } : full
                    const r = await scoped(what, req, (o) => probe.complete!(routed, o))
                    const model = r.model ?? (body.modelId ? { id: body.modelId, name: body.modelId } : undefined)
                    if (run && model && !run.model) run.model = model // 一次 run 里先出的那个算(插件再调别的模型做校对不改署名)
                    return { text: r.text, ...(model ? { model } : {}) }
                  }
                  return {
                    // 行内补全(FIM,2026-10-26+):与 complete 同一道门、同一套关账;模型解析与 fim_unavailable 在探针里。
                    ...(readTangu()?.fim
                      ? {
                          fim: async (req: OneShot & { before: string; after?: string; maxTokens?: number; stop?: string[] }): Promise<{ text: string; model?: { id: string; name: string } }> => {
                            if (!ctxAlive()) throw new Error('plugin disabled')
                            const probe = readTangu()
                            if (!probe?.fim) throw new Error('fim_unavailable')
                            const before = typeof req?.before === 'string' ? req.before : ''
                            const after = typeof req?.after === 'string' ? req.after : ''
                            if (!before && !after) throw new Error('ctx.tangu.fim: before or after is required')
                            const stop = Array.isArray(req?.stop) ? req.stop.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
                            const maxTokens = typeof req?.maxTokens === 'number' && Number.isFinite(req.maxTokens) ? req.maxTokens : undefined
                            const r = await scoped('fim', req, (o) => probe.fim!({
                              before, ...(after ? { after } : {}), ...(maxTokens != null ? { maxTokens } : {}), ...(stop.length ? { stop } : {}),
                              ...(str(req.modelId) ? { modelId: str(req.modelId) } : {}),
                            }, o))
                            return { text: r.text, ...(r.model ? { model: r.model } : {}) }
                          },
                        }
                      : {}),
                    // 按文字搜图(2026-12-25+):与 complete 同一套关账。
                    ...(readTangu()?.searchImages
                      ? {
                          searchImages: async (req: { query: string; count?: number; signal?: AbortSignal }): Promise<import('./tanguSeam').TanguFoundImage[]> => {
                            if (!ctxAlive()) throw new Error('plugin disabled')
                            const probe = readTangu()
                            if (!probe?.searchImages) throw new Error('image_search_unavailable')
                            const query = typeof req?.query === 'string' ? req.query.trim() : ''
                            if (!query) throw new Error('ctx.tangu.searchImages: query is required')
                            const count = typeof req.count === 'number' && Number.isFinite(req.count) ? req.count : undefined
                            return scoped('searchImages', { signal: req.signal }, (o) => probe.searchImages!({ query, ...(count != null ? { count } : {}) }, { signal: o.signal }))
                          },
                        }
                      : {}),
                    complete: async (req: OneShot & { prompt: string; selection?: string; before?: string; after?: string }): Promise<{ text: string; model?: { id: string; name: string; mt?: boolean } }> => {
                      if (!ctxAlive()) throw new Error('plugin disabled')
                      const prompt = typeof req?.prompt === 'string' ? req.prompt.trim() : ''
                      if (!prompt) throw new Error('ctx.tangu.complete: prompt is required')
                      return oneShot('complete', { action: 'custom', instruction: prompt, selection: str(req.selection), before: str(req.before), after: str(req.after), ...(str(req.modelId) ? { modelId: str(req.modelId) } : {}) }, req)
                    },
                    translate: async (req: OneShot & { text: string; language: string; before?: string }): Promise<{ text: string; model?: { id: string; name: string; mt?: boolean } }> => {
                      if (!ctxAlive()) throw new Error('plugin disabled')
                      const text = typeof req?.text === 'string' ? req.text : ''
                      const language = typeof req?.language === 'string' ? req.language.trim() : ''
                      if (!text.trim() || !language) throw new Error('ctx.tangu.translate: text and language are required')
                      return oneShot('translate', { action: 'translate', selection: text, language, before: str(req.before), ...(str(req.modelId) ? { modelId: str(req.modelId) } : {}) }, req)
                    },
                  }
                })()
              : {}),
          },
        }
      : {}),
    // 朗读(2026-11-21,ctx.tts):和 ctx.tangu 同一道门(Tangu 宿主)。这个宿主配不了朗读(网页端)→ 探针没有 tts,speak 回
    // tts_unavailable。插件只停得了自己起的那段;停用 / 重载时中止它在飞的合成、停掉它在放的那段。
    ...(readTangu()
      ? (() => {
          let n = 0
          // 这一次激活的代际:同一个插件重载后旧 ctx 还被谁拿着,它的 stop 也只认自己这一代起的那段
          const gen = Math.random().toString(36).slice(2, 10)
          const prefix = `plugin:${pluginId}:${gen}:`
          const mine = (k: string | undefined): boolean => !!k && k.startsWith(prefix)
          return {
            tts: {
              speak: async (text: string, o?: { signal?: AbortSignal }): Promise<void> => {
                if (!ctxAlive()) throw new Error('plugin disabled')
                const probe = readTangu()?.tts
                if (!probe) throw new Error('tts_unavailable')
                if (typeof text !== 'string' || !text.trim()) throw new Error('ctx.tts.speak: text is required')
                // 先验参数再登记资源:传错了不留一笔清理记录
                const outer = o?.signal
                if (outer != null && !(outer instanceof AbortSignal)) throw new Error('ctx.tts.speak: signal must be an AbortSignal')
                const key = `${prefix}${++n}`
                const ac = new AbortController()
                const own = scope.own('request', () => { ac.abort(); probe.stop(key) }, 'tts')
                const onOuter = (): void => ac.abort()
                try {
                  outer?.addEventListener('abort', onOuter)
                  if (outer?.aborted) ac.abort()
                  await probe.speak(key, text, { signal: ac.signal })
                } catch (e) {
                  // 没配模型:宿主自己出「去设置」的提示(契约),插件照样拿到 tts_no_model 自己决定要不要再说什么
                  if ((e as Error)?.message === 'tts_no_model' && ctxAlive()) {
                    notifyApp({ text: translate('pluginhost.ttsNoModel'), level: 'info', inAppOnly: true, dedupeKey: 'tts.noModel',
                      action: { label: translate('pluginhost.ttsNoModel.action'), run: () => readTangu()?.tts?.openSettings() } })
                  }
                  throw e
                } finally {
                  try { outer?.removeEventListener('abort', onOuter) } finally { own.forget() }
                }
              },
              stop: (): void => {
                if (!ctxAlive()) return // 停用 / 重载后的旧 ctx:停不了任何人的
                const probe = readTangu()?.tts
                const cur = probe?.state()?.key
                if (mine(cur)) probe!.stop(cur)
              },
              available: (): boolean => !!readTangu()?.tts?.available(),
            },
          }
        })()
      : {}),
    ...agentSurface(),
    // Agent Desk 伴随面(2026-09-19):**只在有 Agent Desk 的宿主上注入** —— 桌面 Tangu。判据与 ChatView 的
    // deskEnabled 同源:探针在(Tangu 宿主)+ 端判定单源 currentPlatform() === 'desktop'(web 的 getConfig 没有
    // agentDeskEnabled,Desk 永不出现)+ 不是单列移动壳。用户在设置里关了 Desk 不影响注入(注册照常成功,只是不显示)。
    // 生效者与模式由 deskCompanion 注册表管;登记即记账,关账(禁用/重载/setup 抛错)统一 revokeDeskCompanions。
    ...(readTangu() && currentPlatform() === 'desktop' && UI_MODE !== 'mobile'
      ? {
          desk: {
            registerCompanion: (def: DeskCompanionContribution): DeskCompanionHandle => {
              if (!ctxAlive()) {
                console.warn(`[amadeus] 插件 ${pluginId} 已停用,ctx.desk.registerCompanion 被忽略`)
                return { update: () => {}, dispose: () => {} }
              }
              const h = registerDeskCompanion(pluginId, def)
              scope.ownOnce('deskCompanion', () => revokeDeskCompanions(pluginId))
              // 旧一代 handle 变哑:同 key 重新启用后注册的是新条目,残留的异步回调不许改它的模式或把它撤掉。
              return {
                update: (patch) => { if (ctxAlive()) h.update(patch) },
                dispose: () => { if (ctxAlive()) h.dispose() },
              }
            },
          },
          // 摘要栏插件卡(2026-10-25):同一道门(只有桌面 Tangu 有摘要栏)。登记即记账,关账统一 revokeSummaryCards。
          summary: {
            registerCard: (def: SummaryCardContribution): SummaryCardHandle => {
              if (!ctxAlive()) {
                console.warn(`[amadeus] 插件 ${pluginId} 已停用,ctx.summary.registerCard 被忽略`)
                return { dispose: () => {} }
              }
              const h = registerSummaryCard(pluginId, def)
              scope.ownOnce('summaryCards', () => revokeSummaryCards(pluginId))
              return { dispose: () => { if (ctxAlive()) h.dispose() } }
            },
          },
        }
      : {}),
    // 全库多维表 / 笔记 @ 任务:同样 **manifest 声明过才注入**(写的是用户的表和笔记,default-deny)。
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('databases')
      ? { databases: createDatabasesApi({ alive: ctxAlive, own: (off) => scope.own('subscription', off, 'databases') }, !!get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('calendar')) }
      : {}),
    // Space 与 Ribbon 收纳架(2026-10-18,主页插件化):改的是用户的 Ribbon → 和 databases 同一道闸,声明了 'spaces' 才有
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('spaces')
      ? { spaces: createSpacesApi({ alive: ctxAlive, own: (off) => scope.own('subscription', off, 'spaces') }) }
      : {}),
    // 主页宿主件(11-09,主页插件化 B):只给 HOST_VIEW_CLAIMS 指名接管主页、且能接管(核心插件 / 开发档 coreTrial)的那个插件;
    // 不经 manifest —— 普通插件申请不到(10-18 S1 的口径)
    ...(pluginId === HOST_VIEW_CLAIMS.homepage?.pluginId && canClaimHostView(get().plugins.find((p) => p.id === pluginId))
      ? { home: createHomeApi({
          alive: ctxAlive, own: (off) => scope.own('subscription', off, 'home'),
          plugins: () => get().plugins,
          widgets: () => get().widgetFaces,
          subscribePlugins: (cb) => usePluginStore.subscribe((s, prev) => { if (s.plugins !== prev.plugins || s.widgetFaces !== prev.widgetFaces) cb() }),
        }) }
      : {}),
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('noteTasks')
      ? { noteTasks: createNoteTasksApi({ alive: ctxAlive, own: (off) => scope.own('subscription', off, 'noteTasks') }) }
      : {}),
    // 内部口子(2026-11-16+,pluginInternals.ts):声明了 'internals' 才有,而且只在本机桌面;'internals-raw' 要和它一起声明。
    // 不在下面的 register* 换皮范围里:它自己的每个成员都先问 alive()。
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('internals') && internalsAvailable()
      ? { internals: createInternalsApi({
          pluginId,
          raw: !!get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('internals-raw'),
          alive: ctxAlive,
          own: (kind, off, label) => scope.own(kind, off, label),
        }) }
      : {}),
    // 视频单子(mediaApi.ts):插件模式只在本机引擎上跑,所以只在有本机引擎的桌面给
    ...(automationHost() && readTangu()?.videoCards && !hostTangu()?.mobile
      ? { media: createMediaApi({
          cards: () => readTangu()?.videoCards?.() ?? Promise.reject(mediaError('unavailable', 'the chat is not running')),
          alive: ctxAlive,
          engines: () => ((get().plugins.find((p) => p.id === pluginId)?.bundle?.enginePlugins ?? []) as unknown[]).filter((x): x is string => typeof x === 'string' && !!x),
          target: () => localEngineTarget(10_000),
          own: (kind, off) => scope.own(kind, off, 'media'),
          claim: claimHostMount,
        }) }
      : {}),
    // 插件之间交文件(handoff.ts):拷贝在主进程,只有本机桌面有
    ...(hostHandoff()
      ? { handoff: createHandoffApi({
          pluginId, alive: ctxAlive,
          name: () => { const p = get().plugins.find((x) => x.id === pluginId); return p ? pluginDisplayName(p, currentLocale()) : pluginId },
          engines: () => ((get().plugins.find((p) => p.id === pluginId)?.bundle?.enginePlugins ?? []) as unknown[]).filter((x): x is string => typeof x === 'string' && !!x),
          own: (kind, off) => scope.own(kind, off, 'handoff'),
          claim: claimHostMount,
          call: hostHandoff()!,
          root: () => usePageStore.getState().vaultRoot || null,
          titleOf: (sessionId) => readTangu()?.sessionTitle?.(sessionId) ?? '',
          unmet: (to) => unmetPluginDeps({ id: '', version: '', requiresPlugins: [to] } as unknown as AmadeusPlugin, get())[0]?.reason,
          idOf: (id) => pluginDependencyIndex(get().plugins).get(id)?.id ?? id,
          watchPlugins: (cb) => usePluginStore.subscribe(cb),
          // 插件层不依赖应用层 store:发窗口事件,应用层(bootstrapEngine)接住
          solve: (to, id, state) => { window.dispatchEvent(state === 'missing' || state === 'old'
            ? new CustomEvent('forsion:open-market', { detail: to.market || to.name })
            : new CustomEvent('forsion:open-settings', { detail: `fplugin:${id}` })) },
        }) }
      : {}),
    // 演示舞台(2026-11-20+,stageCtx.ts):声明了 'stage' 才有,而且只在桌面版(window.tangu.pluginStage 在);停用 / 重载时替它关
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('stage') && window.tangu?.pluginStage
      ? { stage: createStageApi({ pluginId, alive: ctxAlive, own: (off) => scope.own('subscription', off, 'stage') }) }
      : {}),
    // 前台窗口采样:**manifest 声明过才注入**(没声明的插件连 ctx.system 都看不到)。
    // 第二道闸在主进程:config.activeWindowEnabled 默认关,关着时下面这个调用恒回 null。
    ...(get().plugins.find((p) => p.id === pluginId)?.capabilities?.includes('activeWindow')
      ? {
          system: {
            activeWindow: async () => {
              try {
                return (await window.tangu?.activeWindow?.()) ?? null
              } catch {
                return null
              }
            },
          },
        }
      : {}),
    }
    addonContextBuilt(pluginId, ctx, scope, get().plugins) // 插件拓展:每个 ctx 都过(原插件那侧的信号、拓展的 ctx.base);关着什么都不做
    // 吊销之后的 register* 一律作废。`async setup` 在 await 之后才登记命令 / 视图是常见写法,而 Sandbox 让
    // 「setup 还没跑完就被重载 / 卸载」成了家常便饭(每次保存一次):上一代的续体醒来照样往 store 里塞贡献 ——
    // 重载时同一条命令出现两份(旧的那份跑的还是旧代码),卸载后则成了没人收的幽灵,直到重启窗口。
    // 就地换掉成员而不是套 Proxy:插件在 setup 开头解构 ctx,拿到的也是这一层。
    const members = ctx as unknown as Record<string, unknown>
    for (const key of Object.keys(members)) {
      const fn = members[key]
      if (!key.startsWith('register') || typeof fn !== 'function') continue
      members[key] = (...args: unknown[]): unknown => {
        if (ctxAlive()) return (fn as (...a: unknown[]) => unknown)(...args)
        console.warn(`[amadeus] 插件 ${pluginId} 已停用 / 已重载,ctx.${key} 被忽略`)
        return DEAD_HANDLE
      }
    }
    return attachHost(ctx)
  }

  const waits = new Map<string, Set<(ok: boolean) => void>>()
  function finishSetup(id: string, ok: boolean) {
    const waiting = waits.get(id)
    waits.delete(id)
    waiting?.forEach(resolve => resolve(ok))
  }
  function waitForSetup(id: string): Promise<boolean> {
    if (!get().activeIds.includes(id)) return Promise.resolve(false)
    if (settledSetups.has(id)) return Promise.resolve(true)
    return new Promise(resolve => {
      const waiting = waits.get(id) ?? new Set()
      waiting.add(resolve)
      waits.set(id, waiting)
    })
  }

  /** 拆一个插件(不碰偏好):先跑它自己的 disposer(此时 ctx 还活着,收尾要用),再关账 —— 判死、杀 facade、
   *  后进先出逐条撤宿主环境里的副作用、每条各自 try/catch —— 最后一次 set 摘掉它在各切片里的贡献。 */
  const teardown = (id: string): void => {
    finishSetup(id, false)
    runningDeep.delete(id)
    settledSetups.delete(id)
    agentLive.delete(id) // 拆掉了就不再是「正在运行的那一版」(agentSpaceSourceUrl)
    dropInternalsLive(id) // 同理:旧版残留的错不再算到它头上
    // 第二级交出去的真对象收不回:这扇窗口里它取用过模块,就提示保存后重载(每扇窗口各提示自己的)
    const rawUsed = takeRawUsage(id)
    if (rawUsed.length) {
      const p = get().plugins.find((x) => x.id === id)
      notifyApp({
        text: translate('pluginhost.internalsRawReload', { name: p ? pluginDisplayName(p, currentLocale()) : id }),
        level: 'warning',
        sticky: true,
        event: `plugin:${id}`,
        dedupeKey: `internals-raw-reload:${id}`,
        action: { label: translate('pluginhost.internalsRawReload.action'), run: () => reloadWindow() },
      })
    }
    try {
      get().disposers[id]?.()
    } catch (e) {
      console.error(`[amadeus] plugin "${id}" dispose failed`, e)
    }
    liveScopes.get(id)?.close()
    liveScopes.delete(id)
    clearSpaceProgressOf(id) // 停用 / 换代时 Ribbon 上别留着一个不再更新的进度环 / 红点
    releasePopupsOf(`plugin:${id}:`) // 排着的 / 正在显示的弹窗号一并让出,别堵住队列
    closeSpotlight(id) // 圈注同理
    unregisterGuideTips(id) // 上手提示同理
    lastEnsure.delete(id) // 旧规则集不随重新启用被重放;再启用时插件自己 setup 里会重新 ensure
    dropPluginTriggers(id) // 注销触发源;相关规则暂停并写明原因,再启用时 setup 登记回来就恢复
    set((s) => ({
      ...dropSlices(s, id),
      activeIds: s.activeIds.filter((x) => x !== id),
      disposers: { ...s.disposers, [id]: undefined },
    }))
  }

  /** 拆这几个连同它们正在跑的依赖方,按依赖倒序:依赖方先停,它收尾时前置还活着(收尾要经前置落盘的不丢)。
   *  前置离场的每条路(停用 / 消失 / 换代 / 异步失败 / 来源读不到)都走这里,别再单拆前置。 */
  const stopWithDependents = (ids: string[]): void => {
    const s = get()
    const drop = affectedPlugins(ids, s.plugins)
    for (const p of topoOrder(s.plugins).reverse()) if (drop.has(p.id) && get().activeIds.includes(p.id)) teardown(p.id)
  }

  // A storage event or a write to another ID must not undo a stop that only this window knows about.
  const localStops = new Set<string>()
  const withLocalStops = (ids: string[]) => localStops.size ? [...new Set([...ids, ...localStops])] : ids
  function clearInactiveAppearance(id: string) {
    const { activeIds, plugins } = get()
    if (activeIds.includes(id)) return
    // A later inventory refresh must not convert a temporary stop into a persistent cleanup.
    if (localStops.size && plugins.some(p => p.id === id) && affectedPlugins([...localStops], plugins).has(id)) return
    clearPluginAppearance(id)
  }
  const awaitingOriginal = new Set<string>()

  /** 激活(调用方已判过门禁 / 偏好 / 前置),返回是否成功。setup 同步抛错 → 当场回滚成没装过的样子并记错因。
   *  async setup:同步那段返回即算激活;交回的 disposer 落定时这一代还活着就装上、已过期就当场调用;
   *  reject 且这一代还活着 → 与同步抛错同一条回滚,再对齐一轮(依赖它的跟着停)。过期那一代的结果一律不认。 */
  const start = (plugin: AmadeusPlugin): boolean => {
    const id = plugin.id
    // The host has no plugin entry point, work folder or load telemetry.
    if (id === FORSION_BASE_ID && plugin.builtin) {
      set(s => ({ activeIds: [...s.activeIds, id] }))
      publishSettled(plugin)
      return true
    }
    settledSetups.delete(id)
    // 匿名遥测 plugin_load(契约 §9):给 setup 计时(async setup 到落定),同步 / 异步失败都算 error;只在主窗报,同一插件这个窗口只报一次。
    const t0 = performance.now()
    const loaded = (outcome: 'ok' | 'error', e?: unknown): void => {
      if (awaitingOriginal.delete(id) && outcome === 'ok' && !runningDeep.has(id)) {
        notifyApp({ level: 'warning', text: translate('pluginhost.deep.restored', { name: plugin.name }) })
      }
      if (windowKind() !== 'main' || loadReported.has(id)) return
      loadReported.add(id)
      const ref = telemetryPluginRef(plugin)
      sendTelemetry('plugin_load', { ...ref, outcome, activateMs: Math.round(performance.now() - t0) })
      // 激活失败也补进崩溃事件(带 pluginId):只给公开插件(内置 / 商店)补 —— 侧载 / 开发副本的栈帧可能带它的路径与名字。
      // 报错原文不发,只给错误名与调用栈帧(主进程只留「at」帧,Extend 再剥一遍)
      if (outcome === 'error' && ref.pluginOfficial) {
        const err = e && typeof e === 'object' ? e as { name?: unknown; stack?: unknown } : null
        sendTelemetry('crash', { reason: 'exception', errorName: err?.name ?? typeof e, stack: err?.stack, ...ref })
      }
    }
    // 标准设置行:每个插件自动获得「工作文件夹」(ctx.app.workFolder() 的数据源;
    // 插件在 setup 里自注册同 key 会覆盖本行,见 registerSetting 的去重)。拆 / 失败按 pluginId 一并收走。
    if (!amadeus?.memberPluginFiles?.(id)) set((s) => ({ settings: [...s.settings, { pluginId: id, item: workFolderSetting(id) }] }))
    const ctx = makeContext(id)
    // Bundled Extend through 0.10.23 uses this optional editor only in Guide.
    // Its own capability gate skips the entire obsolete feature, including timers and inbox cards.
    if (id === 'forsion-extend' && /^0\.(?:[0-9]|10)\.\d+$/.test(plugin.version) &&
        (Number(plugin.version.split('.')[1]) < 10 || Number(plugin.version.split('.')[2]) <= 23)) {
      delete ctx.ui?.mountMarkdownEditor
    }
    const scope = liveScopes.get(id)!
    registerGuideTips(id, plugin.guide?.tips, plugin) // 上手提示(manifest guide):teardown 里撤
    const patched = runningDeep.get(id)
    const deepBase = !!patched || awaitingOriginal.has(id)
    const deepLoad = patched ?? (plugin.deep ? [...runningDeep.values()].find(load => load.addonId === id) : undefined)
    const fail = (e: unknown): void => {
      // Never replay a failed setup. If only the add-on failed, report recovery once the original settles.
      if (deepLoad) {
        if (!patched) awaitingOriginal.add(deepLoad.pair.baseId)
        const report = () => panelToast(translate('pluginhost.deep.pauseFailed'), true)
        if (windowKind() === 'main') {
          if (!pauseFailedDeep(deepLoad.pair)) report()
        } else {
          void window.tangu?.addonDeep?.failed(deepLoad.pair).then(ok => { if (!ok) report() }, report)
        }
      }
      if (deepBase) notifyApp({ level: 'warning', text: translate(patched ? 'pluginhost.deep.startFailed' : 'pluginhost.deep.originalFailed', { name: plugin.name }) })
      settleNoteRendererReload(id, false)
      loaded('error', e)
      console.error(`[amadeus] plugin "${id}" setup failed`, e)
      useUiStore.getState().notify(translate('pluginhost.setupFailed', { name: plugin.name }))
      teardown(id)
      // 只有主窗的失败才收走全局外观:插件在 Mini / 独立窗里起不来,不等于它在主窗也没了。
      if (windowKind() === 'main') clearPluginAppearance(id)
      set((s) => ({ lastSetupError: { ...s.lastSetupError, [id]: String((e as { message?: unknown } | null)?.message ?? e).slice(0, 600) } }))
    }
    let r: ReturnType<AmadeusPlugin['setup']>
    try {
      r = plugin.setup(ctx)
    } catch (e) {
      fail(e)
      return false
    }
    if (r && typeof (r as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(r).then((d) => {
        if (scope.alive()) {
          loaded('ok'); markSetupSettled(plugin, scope); settleNoteRendererReload(id, true)
        }
        if (typeof d === 'function') {
          if (scope.alive()) set((s) => ({ disposers: { ...s.disposers, [id]: d } }))
          else try { d() } catch (e) { console.error(`[amadeus] plugin "${id}" stale disposer failed`, e) }
        }
        if (deepBase && scope.alive()) reconcile()
        if (scope.alive()) finishSetup(id, true)
      }, (e: unknown) => {
        if (!scope.alive()) return // 上一代迟到的失败,不许把已经装好的下一代标成失败
        stopWithDependents([id]) // 同步那段一返回就算激活,依赖方可能已经起来了
        fail(e)
        reconcile()
      })
    }
    else { loaded('ok'); settleNoteRendererReload(id, true) }
    set((s) => ({
      activeIds: [...s.activeIds, id],
      disposers: { ...s.disposers, [id]: typeof r === 'function' ? r : undefined },
      lastSetupError: { ...s.lastSetupError, [id]: undefined as unknown as string },
    }))
    if (!(r && typeof (r as PromiseLike<unknown>).then === 'function')) markSetupSettled(plugin, scope)
    // locked 包:旧开关拨下的「关」留在 localStorage 里没意义(它跟主进程开关走),跑起来就顺手擦掉。
    if (plugin.locked && get().disabledIds.includes(id)) {
      const disabledIds = editDisabled(id, false)?.ids
      if (disabledIds) set({ disabledIds: withLocalStops(disabledIds) })
    }
    // 上一轮停用留下的「待停用」欠账作废:插件又跑起来了,再让边沿去关它的规则就是倒着走。
    pendingDisable.delete(id)
    editOwed((o) => o.delete(id), RULES_OWED_KEY)
    pendingRulesOff.delete(id)
    // 停用时暂停过它的模板实例(用户停用 / 前置没齐 / 卸载)→ 开回来。只主窗发,欠着才发。
    if (windowKind() === 'main' && automationHost() && readOwed(TEMPLATES_PAUSED_KEY).has(id)) {
      void resumePluginTemplates(id).catch((e) => console.warn(`[amadeus] plugin "${id}" 开回模板自动化失败`, e))
    }
    return true
  }

  const canRun = (p: AmadeusPlugin, s: PluginState): boolean =>
    !p.blocked && pluginWanted(p, s.disabledIds) && !s.lastSetupError[p.id] && !addonHeld(p, s.plugins)
      && (!isForsionAddon(p) || readDisabledPreference()?.includes(p.id) === false)

  /** 这一刻该跑的集合:按依赖顺序走一遍,前置也在集合里才算齐。 */
  const desiredIds = (order: AmadeusPlugin[]): Set<string> => {
    const s = get()
    const want = new Set<string>()
    for (const p of order) {
      if (!canRun(p, s)) continue
      if (!unmetDependencies(p, s.plugins, (x) => want.has(x), () => true).length) want.add(p.id)
    }
    return want
  }

  /** 对齐(对标 Cordis 的「空间维」):让「正在跑的」=「没被挡 ∧ 用户想开 ∧ 没挂着失败 ∧ 前置都在跑」。
   *  先按依赖倒序停(依赖方先停,它收尾时前置还在),再按依赖顺序起(前置先起)。起失败了重算一轮(它的依赖方不能起)。
   *  失败过的不自动重试(等用户重开 / 重载清掉错因),否则一个坏插件每次对齐都报一遍错。 */
  const reconcile = (): void => {
    for (let round = 0; round <= get().plugins.length; round++) {
      const order = topoOrder(get().plugins)
      const want = desiredIds(order)
      const planned = planDeepLoads(order, want, loadedCode)

      // A change to an entry invalidates all dependents, even when their own switches did not change.
      for (const p of order) {
        if (get().activeIds.includes(p.id) && planned.get(p.id)?.key !== runningDeep.get(p.id)?.key) {
          stopWithDependents([p.id])
        }
      }
      let changed = false
      for (const p of [...order].reverse()) {
        if (get().activeIds.includes(p.id) && !want.has(p.id)) { teardown(p.id); changed = true }
      }
      for (const p of order) {
        if (!want.has(p.id) || get().activeIds.includes(p.id)) continue
        if (runningDeep.size && unmetDependencies(p, order, id =>
          get().activeIds.includes(id) && (!runningDeep.has(id) || settledSetups.has(id)), () => true).length) continue
        // A previous setup or disposer may have restored the original UI during this pass.
        if (isForsionAddon(p) && !canRun(p, get())) continue
        const entry = planned.get(p.id)
        if (entry) {
          // A disposer or an earlier setup may have revoked consent since the initial plan.
          const final = planDeepLoads(order, desiredIds(order), loadedCode).get(p.id)
          if (final?.key === entry.key) runningDeep.set(p.id, final)
          else want.delete(entry.addonId)
        }
        changed = true
        if (!start(p)) break
      }
      if (!changed) break
    }
    afterReconcile()
  }

  function saveSwitch(id: string, off: boolean, saveDecision?: (() => boolean) | null): string[] | null {
    // null means the approval record is unreadable or this window was asked to stop locally only.
    if (saveDecision === null) return null
    const edit = editDisabled(id, off, !off)
    if (edit && (!saveDecision || saveDecision())) {
      localStops.delete(id)
      return withLocalStops(edit.ids)
    }
    // Roll back only a change made here, preserving a concurrent choice that was already on disk.
    const restored = !edit?.changed || editDisabled(id, !off)
    if (!off) panelToast(translate(restored ? 'pluginhost.preferenceFailed' : 'addon.deep.failed'), true)
    return null
  }

  function disablePlugin(id: string, opts?: { quiet?: boolean }, saveDecision?: (() => boolean) | null): boolean {
    if (id === FORSION_BASE_ID) return false
    const saved = saveSwitch(id, true, saveDecision)
    if (!saved) localStops.add(id)
    const disabledIds = saved ?? withLocalStops(get().disabledIds)
    clearNoteRendererReload(id)
    const plugin = get().plugins.find((p) => p.id === id)
    const wasOn = !!plugin && (get().activeIds.includes(id) || pluginWanted(plugin))
    if (plugin && !opts?.quiet && !get().disabledIds.includes(id)) sendTelemetry('plugin_lifecycle', { ...telemetryPluginRef(plugin), action: 'disable' })
    set({ disabledIds })
    const before = get().activeIds
    reconcile() // 依赖它的先停,再停它
    // A local stop revokes runtime contributions only. Clearing the artwork persists across restarts.
    for (const stopped of new Set([id, ...before])) {
      if (get().activeIds.includes(stopped)) continue
      if (saved) clearPluginAppearance(stopped)
      clearNoteRendererReload(stopped)
    }
    // 用户明确禁用 → 它种下的自动化规则一并停(卸载走 applySources 那条;非 Tangu 宿主没有探针就没有规则可关)。
    if (wasOn && automationHost()) {
      void disablePluginRules(id).catch((e) => console.warn(`[amadeus] plugin "${id}" 停用自动化规则失败`, e))
    }
    if (!saved) panelToast(translate('pluginhost.stopNotSaved'), true)
    return true
  }

  function enablePlugin(id: string, opts?: { quiet?: boolean }, saveDecision?: () => boolean): boolean {
    const plugin = get().plugins.find((p) => p.id === id)
    if (!plugin || plugin.blocked || id === FORSION_BASE_ID) return false // 门禁挡下的插件(apiVersion/minAppVersion 不符)任何路径都不得激活
    if (plugin.deep && addonDeepEnabled() && !saveDecision) return false
    if (unmetPluginDeps(plugin).length) return false // 前置没齐:装着但开不了(设置页给原因与「安装 / 启用前置」入口)
    // 注:禁用偏好是按 id 的单一全局列表;listPlugins 已按 vault 优先去重,每 id 只有一实例,一位开关即正确。
    const disabledIds = saveSwitch(id, false, saveDecision)
    if (!disabledIds) return false
    noteExplicitEnable(id) // 用户重开 = 重试
    if (!opts?.quiet && get().disabledIds.includes(id)) sendTelemetry('plugin_lifecycle', { ...telemetryPluginRef(plugin), action: 'enable' })
    try {
      localStorage.setItem(PLUGIN_ENABLE_STAMP_KEY, JSON.stringify({ id, t: Date.now() }))
    } catch {
      /* ignore */
    }
    set({ disabledIds })
    reconcile()
    return true
  }

  async function changeDeep(request: DeepChange, localOnly = false): Promise<DeepCommitResult> {
    const { baseId, addonId, op } = request
    const direct = request.pages === null
    if (direct && (op !== 'disable' || runningDeep.get(baseId)?.addonId === addonId)) return false
    const state = get()
    const result = commitDeepChange(request, {
      running: runningDeep.get(baseId), localStops, localOnly,
      plugins: state.plugins, activeIds: state.activeIds, disabledIds: state.disabledIds,
      enable: (id, save) => enablePlugin(id, undefined, save),
      disable: (id, save) => {
        if (!localOnly) return disablePlugin(id, undefined, save)
        // The main window already handled automation and telemetry for this action.
        localStops.add(id)
        set({ disabledIds: withLocalStops(get().disabledIds) })
        reconcile()
        panelToast(translate('pluginhost.stopNotSaved'), true)
        return true
      },
    }, noteExplicitEnable, reconcile)
    if (!result) return false
    if (result === 'local') panelToast(translate('pluginhost.stopNotSaved'), true)
    const stopped = result === 'local' || (op === 'disable' && localStops.has(addonId)) ? 'local' : true
    if (direct) return runningDeep.get(baseId)?.addonId !== addonId && stopped
    const scope = liveScopes.get(baseId)
    if (!scope || !await waitForSetup(baseId) || !scope.alive()) return false
    if (op === 'disable' || op === 'original-only') return !runningDeep.has(baseId) && stopped
    const addonScope = liveScopes.get(addonId)
    return !!addonScope && await waitForSetup(addonId) && scope.alive() && addonScope.alive()
      && runningDeep.get(baseId)?.addonId === addonId
  }

  // A dedicated renderer starts with an empty store. Never stop or reconcile a resident activation.
  runSandboxDeepTrial = async (request, deadline) => {
    const { runtimeId: id, code, probe, target, inputs, declarationHash, side } = request
    const self = window.tangu?.sandbox?.self
    if (!self?.deepTrial || !self.samples || self.stage || windowKind() !== 'main' ||
        id !== self.pluginId || target.version !== self.version || get().plugins.length || get().activeIds.length ||
        liveScopes.has(id) || gatePluginManifest({ minAppVersion: request.minAppVersion }, self.appVersion) ||
        gatePluginManifest({ minAppVersion: request.addonMinAppVersion }, self.appVersion)) return null
    const owner: AmadeusPlugin = {
      id, name: self.name, packageId: target.id, version: target.version, builtin: false, setup: () => {},
    }
    set({ plugins: [owner] })
    try {
      const ctx = makeContext(id)
      const scope = liveScopes.get(id)!
      const values = await runTrialEntry(sourceFor(scope, code), probe, target.selector.name, inputs, ctx, deadline)
      return scope.alive() && values ? { declarationHash, side, values } : null
    } catch { return null }
    finally {
      teardown(id)
      set({ plugins: [] })
    }
  }

  /** 按来源列表对齐插件表(only = 只动这一个 id):没了的拆掉丢弃;代码与运行身份没变的只刷元数据 —— 不拆不装,
   *  开着的标签页不动(装一个插件不再关掉别的插件的标签页);变了的、或上次加载失败的拆旧换新。最后对齐一轮。 */
  /** 上一次对齐时被判「拓展的拓展」拒载的 id。这个判断看整张来源表(原插件变成了拓展、或变回来),所以只重载一个 id 时,
   *  判断跟着变了的那些拓展也要一起对齐 —— 否则旧记录还在,对齐那轮又把它起起来(12-05 评审)。 */
  let addonChainBlocked = new Set<string>()
  // A retiring contribution must not write a local disable preference or reload an unsaved page.
  const unit = typeof window === 'undefined' ? undefined : (window as unknown as {
    __FORSION_UNIT_PAGE__?: { member?: { contributionSignals?: Map<string, AbortSignal> } }
  }).__FORSION_UNIT_PAGE__
  const contributions = unit?.member?.contributionSignals
  contributions?.forEach((signal, id) => {
    signal.addEventListener('abort', () => {
      if (!get().plugins.some(p => !p.builtin && p.id === id)) return
      stopWithDependents([id])
      loadedCode.delete(id)
      set(s => ({ plugins: s.plugins.filter(p => p.id !== id || p.builtin) }))
      reconcile()
    }, { once: true })
  })

  const applySources = ({ sources, base }: ExternalInventory, bind: Awaited<ReturnType<typeof prepareDeepLoads>>, only?: string, force = false): void => {
    // An inventory read can finish after revocation.
    if (contributions) sources = sources.filter(src => !contributions.get(src.id)?.aborted)
    if (get().plugins.some(p => p.id === XUAN_ID && p.preinstalled) && !sources.some(p => p.id === XUAN_ID && p.preinstalled)) {
      sources = [...sources.filter(p => p.id !== XUAN_ID), packagedXuan]
    }
    const s0 = get()
    const keep = (cur: AmadeusPlugin, src: ExternalPluginSource | undefined): src is ExternalPluginSource =>
      !!src && !force && !failedResumes.has(cur.setup) && sameRuntime(cur, src) && !s0.lastSetupError[cur.id]
    const unmarked = sources
    sources = markAddonChains(sources) // 拓展的拓展不做:extends 指到另一个拓展的拒载(pluginDeps.ts)
    const chain = new Set(sources.filter((src, i) => src !== unmarked[i]).map((src) => src.id))
    const prevChain = addonChainBlocked
    addonChainBlocked = chain
    const touches = (id: string): boolean => only === undefined || id === only || chain.has(id) !== prevChain.has(id)
    const replacing = s0.plugins.filter((p) => !p.builtin && touches(p.id) && !keep(p, sources.find((x) => x.id === p.id)))
    for (const p of replacing) {
      if (sources.some((src) => src.id === p.id)) beginNoteRendererReload(p.id)
      else clearNoteRendererReload(p.id)
    }
    // 没了的、换代的先连同正在跑的依赖方拆:依赖方手里攥着的是前置旧那一代,得跟着重起(对齐那轮再按依赖顺序起回来)。
    stopWithDependents(s0.plugins.filter((p) => !p.builtin && touches(p.id)
      && !keep(p, sources.find((x) => x.id === p.id))).map((p) => p.id))
    const seen = new Set<string>()
    const next: AmadeusPlugin[] = []
    const reset: string[] = []
    for (const cur of s0.plugins) {
      seen.add(cur.id)
      if (cur.builtin || !touches(cur.id)) { next.push(cur); continue }
      const src = sources.find((x) => x.id === cur.id)
      if (keep(cur, src)) {
        next.push({ ...pluginMeta(src), setup: cur.setup })
        if (s0.activeIds.includes(cur.id)) registerGuideTips(cur.id, src.guide?.tips, cur) // 只改了 manifest 的更新:新加的提示不等重启
        continue
      }
      reset.push(cur.id)
      if (src) { next.push(toPlugin(src)); continue }
      loadedCode.delete(cur.id)
      dropDevRecords(cur.id) // 来源整个没了 → 连开发态记账一起丢
      // 卸掉了:它种在引擎里的规则不许成为没人管的孤儿(只主窗发;同 id 很快又装回来,它的 setup 会 ensure 回去)。
      if (windowKind() === 'main' && automationHost()) {
        void disablePluginRules(cur.id).catch((e) => console.warn(`[amadeus] plugin "${cur.id}" 停用自动化规则失败`, e))
      }
    }
    for (const src of sources) {
      if (seen.has(src.id) || !touches(src.id)) continue
      reset.push(src.id)
      next.push(toPlugin(src))
    }
    if (base && !seen.has(base.id)) next.unshift(base)
    bind?.(next)
    set((s) => {
      const lastSetupError = { ...s.lastSetupError }
      for (const id of reset) delete lastSetupError[id]
      return { plugins: next, lastSetupError }
    })
    reconcile()
    for (const p of replacing) if (!get().activeIds.includes(p.id)) settleNoteRendererReload(p.id, false)
  }

  // 内部口子的熔断(方案第 4 件 b):声明了 internals 的插件,当前这一版 60 秒内明确算到它头上的错满 3 次 → 停用并通知。
  // 停用走用户那条 disable(写进停用名单,别的窗口经 storage 事件跟上);用户可以在插件页重新启用。locked(核心)包只报不停。
  setInternalsTrip((id) => {
    const p = get().plugins.find((x) => x.id === id)
    if (!p || !get().activeIds.includes(id)) return
    const name = pluginDisplayName(p, currentLocale())
    console.error(`[amadeus] 插件 ${id} 使用内部接口时一分钟内出错 ${FAULT_LIMIT} 次${p.locked ? '(核心包,不停用)' : ',已停用'}`)
    if (p.locked) return
    get().disable(id)
    notifyApp({
      title: translate('pluginhost.internalsFaulted.title', { name }),
      text: translate('pluginhost.internalsFaulted', { count: FAULT_LIMIT }),
      level: 'error',
      event: `plugin:${id}`,
      dedupeKey: `internals-fault:${id}`,
    })
  })

  // 插件拓展第 5 步(addons/control.ts):熔断、只跑原版、体检要读 store、要对齐。只交引用;开关关着时那边一样都不挂。
  attachAddonHost({
    snapshot: () => { const s = get(); return { plugins: s.plugins, activeIds: s.activeIds, commands: s.commands, views: s.views, lastSetupError: s.lastSetupError } },
    wanted: (p) => pluginWanted(p, get().disabledIds),
    unmet: (p) => unmetPluginDeps(p, get()),
    reconcile: () => reconcile(),
    // 开关(disabledIds)也算:扣着核对样例的拓展从关着打开,activeIds 不变,也要体检一次才发起样例(Codex 12-09)
    subscribe: (fn) => usePluginStore.subscribe((s, prev) => {
      if (s.plugins !== prev.plugins || s.activeIds !== prev.activeIds || s.commands !== prev.commands || s.views !== prev.views || s.disabledIds !== prev.disabledIds) fn()
    }),
    clearDeepFailure: noteExplicitEnable,
    onSettled: onPluginSetupSettled,
    settled: pluginSetupSettled,
    isMain: () => windowKind() === 'main',
    toast: (n) => { notifyApp({ ...n, level: 'error' }) },
    // pluginId = null:跨原插件的那封拓展汇总信(不是哪一个插件发的),发件人留给引擎缺省
    inbox: (pluginId, title, body, idempotencyKey) => postInboxMessage(homeTarget(), { title, body, idempotencyKey, ...(pluginId ? { sender_id: `plugin:${pluginId}` } : {}) })
      .then(() => {
        void import('../../stores/inboxStore').then((m) => { void m.useInbox.getState().refreshList(); void m.useInbox.getState().refreshUnread() })
        return true
      }, () => false), // 后端不在(纯网页)就安静放弃:设置页的标签照样在
    // 第 2 期第 2 步:setup 里读原插件数据被「数据格式变了」停住而加载失败的拓展,用户点了「仍然启用」→ 重跑它的 setup
    retry: (id, ifSetup) => { void get().reloadOne(id, { force: true, ifSetup }).catch((e) => console.warn(`[amadeus] add-on "${id}" retry failed`, e)) },
  })

  // 拓展带自己的工具和技能(第 5 期第 3 步,addons/engineHalf.ts):只主窗口按拓展状态点名;只交引用,开关关着时只做那一次清理
  attachAddonEngine({
    enabled: () => addonEngineEnabled(),
    isMain: () => windowKind() === 'main' && typeof window !== 'undefined' && !window.tangu?.unitPage && !(window as unknown as { __FORSION_UNIT_PAGE__?: unknown }).__FORSION_UNIT_PAGE__,
    ready: () => externalInventoryLoaded,
    // 不完整时不整份替换,只增减宿主判得了的目录(engineHalf.ts);标记的升降不在这里改(reloadOne 只降不升,见那里)
    complete: () => inventoryComplete,
    local: () => !!readTangu()?.hostExecution?.(),
    target: async () => { const cfg = (await readTangu()?.waitBackend?.(ENSURE_WAIT_MS)) ?? null; return cfg ? connectionTarget(cfg) : null },
    // 用到时才取(开关关着从不调;不在建 store 时就碰这个导出)
    call: (t, addons) => pluginAddonsCall(t, addons),
    rescan: (t) => rescanPlugins(t).then(() => true, () => false),
    changed: () => announcePluginRuntimeChanged(),
    plugins: () => get().plugins,
    wanted: (p) => pluginWanted(p, get().disabledIds),
    subscribe: (fn) => usePluginStore.subscribe((s, prev) => {
      if (s.plugins !== prev.plugins || s.activeIds !== prev.activeIds || s.disabledIds !== prev.disabledIds || s.lastSetupError !== prev.lastSetupError) fn()
    }),
  })

  return {
    plugins: [],
    disabledIds: [],
    activeIds: [],
    slashItems: [],
    selectionActions: [],
    commands: [],
    themes: [],
    panels: [],
    statusItems: [],
    propertyTypes: [],
    settings: [],
    settingsViews: [],
    settingsPages: [],
    storeViews: [],
    readiness: [],
    views: [],
    listSources: [],
    fileTypes: [],
    embedRenderers: [],
    toolResultRenderers: [],
    widgetFaces: [],
    toolLabels: [],
    fileCreators: [],
    viewOpener: null,
    viewLocations: null,
    setViewOpener: (fn, locations) => set({ viewOpener: fn, viewLocations: fn ? locations ?? ['main', 'left', 'right'] : null }),
    viewControls: null,
    setViewControls: (controls) => set({ viewControls: controls }),
    disposers: {},
    lastSetupError: {},
    initialized: false,

    isActive: (id) => get().activeIds.includes(id),

    init(plugins = BUILTIN_PLUGINS) {
      if (get().initialized) return
      localStops.clear()
      if (addonDeepEnabled() && !window.tangu?.sandbox) {
        window.tangu?.addonDeep?.listen(request => {
          if (typeof request === 'string') return deepPageTitles(request, get())
          if (request.op === 'stop-local') return changeDeep(request.change, true)
          if (windowKind() !== 'main') return false
          if (request.op === 'failed') {
            if (!pauseFailedDeep(request.pair)) return false
            reconcile()
            return true
          }
          return changeDeep(request)
        })
      }
      // Only a verified desktop inventory may supply a UI add-on.
      plugins = plugins.filter(p => !hasReservedIdentity(p) && !isForsionAddon(p))
      const saved = readDisabledPreference()
      const disabledIds = saved ? seedDefaultOff(plugins, saved) : plugins.filter(p => p.builtin && p.defaultOff).map(p => p.id)
      set({ plugins: [...plugins], disabledIds, initialized: true })
      reconcile()
    },

    enable(id, opts) { return enablePlugin(id, opts) },

    disable(id, opts) { return disablePlugin(id, opts) },

    syncDisabledPreferences() {
      // 别的窗口拨了开关:只对齐本窗的实例,不重放用户侧的自动化动作(那边已经做过)。
      // locked 包不跟 localStorage(pluginWanted),别的窗口拨了它本窗也不拆装 —— 它的开关到重启才生效。
      const disabledIds = readDisabledPreference()
      if (disabledIds) set({ disabledIds: withLocalStops(disabledIds) })
      for (const id of get().disabledIds) clearNoteRendererReload(id)
      reconcile()
    },

    toggle(id) {
      const plugin = get().plugins.find((p) => p.id === id)
      if (!plugin) return
      // 按意图翻:在等前置 / 加载失败的插件开关是「开」的,再点一下是关掉它
      if (pluginWanted(plugin)) get().disable(id)
      else get().enable(id)
    },

    // ponytail: 与 reloadOne 不串行。窗口启动这一拍恰逢别的窗口撤掉开发态授权时,这里晚到的旧名单会把刚撤的开发副本
    //   再装回本窗口(到它下一次重载为止;主进程那边授权已撤,重启 / 重载后不会再回来)。要治就给来源变更加 epoch、过期名单重读。
    async loadExternal() {
      let inventory: ExternalInventory
      try {
        inventory = await readExternalInventory()
        inventoryComplete = inventory.complete
      } catch {
        inventoryComplete = false
        if (addonDeepEnabled() && dropDeepEvidence(get().plugins)) reconcile()
        return // 读不到来源 ≠ 来源都没了:保持现状
      }
      const bind = await prepareDeepLoads(inventory.sources)
      applySources(inventory, bind)
      externalInventoryLoaded = true
      if (windowKind() === 'main') reportBlocked(get())
      // 上次运行没关成的规则(走到这里在跑的都已被 start 销账)
      if (windowKind() === 'main' && automationHost()) {
        for (const id of readOwed(RULES_OWED_KEY)) {
          if (!pendingDisable.has(id)) void disablePluginRules(id).catch((e) => console.warn(`[amadeus] plugin "${id}" 停用规则重放失败`, e))
        }
      }
      const appearance = useAppearance.getState().value
      for (const asset of [appearance.icon, appearance.splash]) {
        if (asset?.pluginId) clearInactiveAppearance(asset.pluginId)
      }
    },

    reloadExternal() {
      return get().loadExternal()
    },

    reloadOne(id, opts) {
      // 同一个 id 的重载**串行**:发起加载的窗口会同时收到「自己那次显式重载」与「主进程的全窗广播」,两个并发的
      // reloadOne 各自 teardown + 装载,谁后落定谁赢,setup 还会白跑两遍(check:sandbox 五跑一红就是它)。
      const run = async (): Promise<void> => {
        // A queued retry belongs to the paused setup. An earlier reload may have
        // already replaced it and started the restored add-on.
        const superseded = () => opts?.ifSetup && get().plugins.find((p) => p.id === id)?.setup !== opts.ifSetup
        if (superseded()) return
        let inventory: ExternalInventory
        try {
          inventory = await readExternalInventory()
          if (!inventory.complete) inventoryComplete = false
        } catch (e) {
          if (addonDeepEnabled() && dropDeepEvidence(get().plugins.filter(p => p.id === id || p.deep?.target.id === id))) reconcile()
          if (opts?.ifSetup && !superseded()) failedResumes.add(opts.ifSetup)
          if (!opts?.strict) return
          const stale = get().plugins.find((p) => p.id === id)
          if (stale?.dev) { // fail closed:读不到来源 ≠ 来源还在
            stopWithDependents([id])
            loadedCode.delete(id)
            set((s) => ({ plugins: s.plugins.filter((p) => p.id !== id) }))
            reconcile() // 依赖它的跟着停
          }
          throw e
        }
        if (superseded()) return
        if (get().plugins.find((p) => p.id === id)?.builtin) return // 内置插件不是磁盘来源,没有「重读」可言
        // 来源身份也算运行身份(sameRuntime):刚从安装版复制出来的开发副本,代码可以与安装版一字不差 ——
        // 只比代码的话「在 Forsion 中加载」开了等于没开,撤下开发副本后它也永远拆不掉。
        const bind = await prepareDeepLoads(inventory.sources, id)
        if (!superseded()) applySources(inventory, bind, id, !!opts?.force)
        clearInactiveAppearance(id)
      }
      const next = (reloadChains.get(id) ?? Promise.resolve()).then(run, run)
      const guard = next.catch(() => {}).then(() => { if (reloadChains.get(id) === guard) reloadChains.delete(id) })
      reloadChains.set(id, guard)
      return next
    },

    openPluginsFolder() {
      void amadeus.openPluginsFolder()
    },

    // 只有设置页「新建示例插件」按钮调它:结果走设置页提示条(Amadeus 吐司只有主窗渲染,设置住在独立浮窗)。
    async scaffoldSample() {
      try {
        await amadeus.scaffoldSamplePlugin()
      } catch (e) {
        panelToast(String(e), true)
        return
      }
      await get().reloadExternal()
      panelToast(translate('pluginhost.sampleCreated'))
    },
  }
})

// 切语言时重刷宿主自动塞的「工作文件夹」设置行:它的文案是 enable() 那一刻求值的,不重刷就会
// 停在启用时的语言(插件多半在冷启动就全部启用了,用户之后再切语言这一行永远追不上)。
// 只动**宿主自己造的**那些行(WeakSet 认对象身份),插件用同 key 顶掉的行原样不碰;
// 一行都没有就不 setState,免得白白弹一次订阅者。
subscribeLocale(() => {
  const rows = usePluginStore.getState().settings
  if (!rows.some((o) => autoWorkFolderRows.has(o.item))) return
  usePluginStore.setState({
    settings: rows.map((o) => (autoWorkFolderRows.has(o.item) ? { ...o, item: relabelWorkFolder(o.item) } : o)),
  })
})

// ── 文件类型 / 嵌入渲染的匹配助手（供 amadeusNav、文件树、BlockHost、通用文件视图共用）。
// 组件要响应「插件加载后才注册」须自行订阅 usePluginStore((s) => s.fileTypes / s.embedRenderers) 再调 find*;
// 非响应式调用(nav 路由、视图挂载那一刻)用下面读快照的 match*。

// ── 默认打开方式(设置 → 插件 → 已安装):可覆盖的内置后缀(.pdf)与插件可接管的非内置后缀(.docx/.xlsx/.pptx,
//    PLUGIN_TAKEOVER_SUFFIXES)→ 'builtin' | 插件 id。非内置后缀的 'builtin' = 不用插件:库里交系统程序,库外进内置预览。
//    没记、或记的插件此刻不在候选里(停用 / 卸载了)= 自动:有插件接管就归它(先注册的那个),否则内置。
//    偏好读进模块级缓存:findFileType 到处被同步调用,不能每次去读 localStorage。
export const FILE_OPENERS_KEY = 'amadeus.fileOpeners'
export const BUILTIN_OPENER = 'builtin'
/** 偏好存储的三态(读失败 ≠ 空):none = 从没存过;valid = 读到一份对象;failed = 存储读不了或内容解析不了。
 *  failed 时不把它当空表:缓存保留最后一份已知有效值,写之前也不拿空表去覆盖。 */
type FileOpenersRead = { kind: 'none' } | { kind: 'valid'; value: Record<string, string> } | { kind: 'failed'; raw?: string }
function readFileOpeners(): FileOpenersRead {
  let raw: string | null
  try { raw = localStorage.getItem(FILE_OPENERS_KEY) } catch { return { kind: 'failed' } }
  if (raw === null) return { kind: 'none' }
  try {
    const v: unknown = JSON.parse(raw)
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return { kind: 'valid', value: Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string> }
    }
  } catch { /* 下面按读失败报 */ }
  return { kind: 'failed', raw }
}
/** 最后一份已知有效的偏好(没读到过有效值时是 {},等同自动)。 */
let fileOpeners: Record<string, string> = {}
{
  const r = readFileOpeners()
  if (r.kind === 'valid') fileOpeners = r.value
  else if (r.kind === 'failed') console.warn('[amadeus] 默认打开方式偏好读不了,本次按自动;改选项时先备份原内容再写')
}
/** 换一个 fileTypes 数组引用:订阅它的组件(文件树、右键菜单、文件视图、设置页)据此重算 findFileType。 */
const bumpFileTypes = (): void => usePluginStore.setState((st) => ({ fileTypes: [...st.fileTypes] }))
/** 设置某个后缀的默认打开方式;`''` = 自动。写之前重读存储并合并(别的窗口改过的项不丢);内容解析不了时以最后一份
 *  已知有效值为底稿、不当空表,原内容先另存一份再覆盖;存储根本读不了时只改本次运行的缓存,不写。 */
export function setFileOpener(ext: string, pick: string): void {
  const r = readFileOpeners()
  const next = { ...(r.kind === 'valid' ? r.value : r.kind === 'none' ? {} : fileOpeners) }
  if (pick) next[ext] = pick
  else delete next[ext]
  fileOpeners = next
  // 存储本身读不了(getItem 抛错):不知道里面有什么,不拿缓存去覆盖,本次运行内生效。
  if (r.kind === 'failed' && r.raw === undefined) { bumpFileTypes(); return }
  try {
    if (r.kind === 'failed') localStorage.setItem(`${FILE_OPENERS_KEY}.unreadable`, r.raw!)
    localStorage.setItem(FILE_OPENERS_KEY, JSON.stringify(next))
  } catch { /* 存不下就只在本次运行生效 */ }
  bumpFileTypes()
}
/** 别的窗口改了偏好(storage 事件):重读并让本窗跟上。读失败时保留现有缓存,不清空。 */
export function syncFileOpeners(): void {
  const r = readFileOpeners()
  if (r.kind === 'failed') return
  fileOpeners = r.kind === 'valid' ? r.value : {}
  bumpFileTypes()
}
type OwnedFileType = { item: FileTypeContribution; pluginId?: string }
/** 显式写了 override、且后缀对得上这个(小写)路径的贡献,按注册先后。 */
const overriders = (list: OwnedFileType[], lowerPath: string): OwnedFileType[] =>
  list.filter((o) => o.item.override === true && o.item.extensions.some((e) => lowerPath.endsWith(e.toLowerCase())))
/** 认领了这个(小写)路径的贡献,按注册先后;不要求 override(非内置后缀没有可遮蔽的内置视图)。 */
const claimers = (list: OwnedFileType[], lowerPath: string): OwnedFileType[] =>
  list.filter((o) => o.item.extensions.some((e) => lowerPath.endsWith(e.toLowerCase())))
/** 设置页用:接管了 ext 的插件(启用中的)与当前选择。存着的选择对不上候选时按自动报,下拉框不会吃到匹配不上的值。
 *  内置后缀(.pdf)只算写了 override 的;插件可接管的非内置后缀(Office 三种)算所有认领了它的。 */
export function fileOpenerChoice(list: OwnedFileType[], ext: string): { pick: string; pluginIds: string[] } {
  const owners = isBuiltinFileType(ext) ? overriders(list, `x${ext}`) : claimers(list, `x${ext}`)
  const pluginIds = [...new Set(owners.map((o) => o.pluginId).filter((id): id is string => !!id))]
  const stored = fileOpeners[ext] ?? ''
  return { pick: stored === BUILTIN_OPENER || pluginIds.includes(stored) ? stored : '', pluginIds }
}

/** 在给定 fileTypes 列表里按路径后缀找命中的文件类型贡献(便于组件订阅列表后调用)。
 *  内置文件类型的后缀不放行(生态硬规则,见 isBuiltinFileType):遮蔽内置 = 用户打不开内置视图。
 *  例外只有「可覆盖」的那几个后缀(isOverridableBuiltinType),而且只认显式写了 override: true 的贡献 ——
 *  命中即视为插件接管了「打开这个文件」,内置视图退为兜底。由谁打开听「默认打开方式」(见上)。
 *  插件可接管的非内置后缀(Office 三种)同样听「默认打开方式」,但不要求 override。
 *  **库外闸门对所有类型生效**(本机绝对路径):只认声明了 `external: true` 的贡献,而且只认宿主只读桥服务得了的
 *  后缀(.pdf 与 Office 三种,对应的桥不在就不认)—— 别的后缀插件视图读不到库外文件,放进去只会读失败。 */
export function findFileType(
  list: OwnedFileType[],
  path: string,
): FileTypeContribution | undefined {
  const n = path.toLowerCase()
  const external = isExternalPluginPath(path)
  const reachable = (o: OwnedFileType): boolean => !external || o.item.external === true
  if (isBuiltinFileType(path)) {
    if (!isOverridableBuiltinType(path)) return undefined
    // External file views must opt in and have the desktop scoped file bridge.
    if (external && !amadeus?.readExternalPdf) return undefined
    const ext = OVERRIDABLE_BUILTIN_SUFFIXES.find((e) => n.endsWith(e))!
    const pick = fileOpeners[ext]
    if (pick === BUILTIN_OPENER) return undefined
    const cands = overriders(list, n).filter(reachable)
    return (cands.find((o) => o.pluginId === pick) ?? cands[0])?.item
  }
  const takeover = pluginTakeoverSuffix(n)
  if (takeover) {
    if (external && !amadeus?.readExternalOffice) return undefined
    const pick = fileOpeners[takeover]
    if (pick === BUILTIN_OPENER) return undefined
    const cands = claimers(list, n).filter(reachable)
    return (cands.find((o) => o.pluginId === pick) ?? cands[0])?.item
  }
  if (external) return undefined // 宿主没有这个后缀的库外桥
  return claimers(list, n)[0]?.item
}

/** 有没有启用的插件**声明**了这个后缀,不看库外闸门与默认打开方式。只给「这是不是插件的数据格式」这类判断用
 *  (WsFileView 对库外 `.x.md` 插件文件不开 Markdown 编辑器,免得 normalize 改坏插件数据);「由谁打开」一律问 findFileType。 */
export function claimsFileType(list: OwnedFileType[], path: string): boolean {
  return !isBuiltinFileType(path) && claimers(list, path.toLowerCase()).length > 0
}

/** 当前已注册文件类型里匹配 path 的那个(读快照,非响应式)。 */
export function matchFileType(path: string): FileTypeContribution | undefined {
  return findFileType(usePluginStore.getState().fileTypes, path)
}

/** 文件名去掉命中的文件类型后缀(如 `思维导图.mindmap.md` + ['.mindmap.md'] → `思维导图`);兜底剥最后一段扩展名。 */
export function fileTypeBaseName(path: string, extensions: string[]): string {
  const name = path.split(/[\\/]/).pop() || path
  // 被插件覆盖的内置类型(.pdf)照内置的叫法带着后缀:树上的行、标签页、最近使用里它一直是「书.pdf」,
  // 不能因为换了谁来打开就改名(插件一停一启,名字跟着来回变)。
  // 插件可接管的非内置后缀(报告.docx)同理:没插件时树上叫「报告.docx」,认领了也不能变成「报告」。
  if (isBuiltinFileType(path) || pluginTakeoverSuffix(path)) return name
  const lower = name.toLowerCase()
  const ext = extensions.find((e) => lower.endsWith(e.toLowerCase()))
  return ext ? name.slice(0, name.length - ext.length) : name.replace(/\.[^.]+$/, '')
}

/** 在给定 embedRenderers 列表里找声称能渲染该 `![[target]]` 的渲染器(match 抛错视为不匹配)。 */
export function findEmbedRenderer(
  list: { item: EmbedRendererContribution }[],
  target: string,
): EmbedRendererContribution | undefined {
  // 内置类型的嵌入由内置渲染,插件 match() 说了不算(同 findFileType)。**别名/宽度也要剥**:
  // BlockHost 会先拿完整 target 问一次 matcher(`|`/`#` 可能是真文件名的一部分),
  // `![[图.mindmap.md|300]]` 原样比后缀是不命中的 —— 不剥这一下插件就从别名语法绕过了这道闸(Codex)。
  if (isBuiltinFileType(target) || isBuiltinFileType(target.split('|')[0].trim())) return undefined
  return list.find((o) => {
    try {
      return o.item.match(target)
    } catch {
      return false
    }
  })?.item
}

/** 当前已注册嵌入渲染器里匹配 target 的那个(读快照,非响应式)。 */
export function matchEmbedRenderer(target: string): EmbedRendererContribution | undefined {
  return findEmbedRenderer(usePluginStore.getState().embedRenderers, target)
}

/** 已启用插件声明的自动化事件(manifest `events`),完整名带 `plugin:<id>:` 前缀——自动化构建器事件目录用(读快照)。 */
export function listPluginAutomationEvents(): { name: string; label?: string }[] {
  const s = usePluginStore.getState()
  const disabled = new Set(s.disabledIds)
  const out: { name: string; label?: string }[] = []
  for (const p of s.plugins) {
    if (disabled.has(p.id) || p.blocked || !p.events?.length) continue
    for (const ev of p.events) out.push({ name: `plugin:${p.id}:${ev.name}`, label: ev.label })
  }
  return out
}

/** Compare the local entry point only. This says nothing about engine plugins or feature health. */
export function windowPluginStatus(id: string, source?: ExternalPluginSource) {
  const state = usePluginStore.getState()
  if (state.lastSetupError[id] !== undefined) return { status: 'failed' } as const
  if (!state.activeIds.includes(id)) return { status: state.initialized ? 'inactive' : 'unknown' } as const
  const plugin = settledSetups.get(id)
  if (!plugin) return { status: 'starting' } as const
  const loaded = plugin.version
  if (plugin.dev) return { status: 'development', loaded } as const
  if (!source || source.id !== id || source.inventoryIncomplete || source.blocked || source.dev)
    return { status: 'unknown', loaded } as const
  if (!sameRuntime(plugin, source))
    return { status: 'different', loaded } as const
  return { status: loaded === source.version ? 'same' : 'manifest', loaded } as const
}

/** Host-only lookup for active engine contributions. Uses the same ownership
 * check as the plugin transport, including custom install directory names. */
export function activePluginRoute(pluginId: string, engine: string, path: string): string | undefined {
  const { plugins, activeIds } = usePluginStore.getState()
  const bundle = plugins.find(p => p.id === pluginId)?.bundle
  if (!bundle || !activeIds.includes(pluginId)) return
  return pluginRequestPath(bundle.dir ?? pluginId, engine, path, bundle.enginePlugins ?? [])
}
