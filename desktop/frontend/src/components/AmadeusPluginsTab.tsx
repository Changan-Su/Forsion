import { motionSurface } from '@amadeus/plugins/pluginMotion'
import { LocalPluginCheck } from './LocalPluginCheck'
import { forsionPluginSource } from './PluginSettingsHost'
import { dataFor, hostSites, legacyNotice, useHostUsage, watchSites } from '../amadeus/plugins/hostRuntime'
import type { SiteRecord } from '../../../shared/pluginSites'
import { FORSION_ADDON_MIN_APP_VERSION, FORSION_ADDON_PROBLEMS, FORSION_BASE_ID, isForsionAddon } from '../../../shared/builtinAddon'
import { isCorePlugin } from '../../../shared/corePlugins'
import { CorePluginUpdates, EngineVersionHint } from './CorePluginUpdates'
import { APP_VERSION } from '../changelog'
import { hasNativeFeature } from '../features/runtime'
import { NativeFeaturesSection } from '../features/NativeFeaturesSection'
/**
 * 设置 → Forsion 插件:列表(卡片可点击)+ 详情页(manifest 信息/启停/依赖应用一键安装/插件命令/README)。
 * 依赖应用安全模型:manifest 只声明 requiresApp id,安装命令文本在宿主 KNOWN_APPS 白名单表,
 * 执行复用 env:run 通道(opaque installId+流式输出);连接探测由 renderer 直连(CSP 放行 localhost)。
 * 数据源是 vendored 的 usePluginStore(与 Amadeus Space 同一单例);样式照 PluginsTab 的 hint/btn 约定。
 */
import React, { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bot, CalendarDays, Cloud, Info, Languages, NotebookText, type LucideIcon } from 'lucide-react'
import { useSpaceStore } from '@lcl/engine'
import { automationHost, pluginFootprint, pluginVaultFolder, pluginWanted, runningDependents, unmetPluginDeps, usePluginStore, writePluginSetting } from '@amadeus/plugins/pluginStore'
import { PluginUninstallDialog, SupersededCleanupDialog } from './UninstallDialog'
import { cleanupSupersededCopy, supersededVaultFolder, uninstallForsionPlugin } from './pluginUninstall'
import { amadeus } from '@amadeus/api'
import { installAmadeusPlugins, reloadPluginsAndAnnounce } from '../amadeusPlugins'
import { usePluginOnboarding, needsOnboarding, promptIfPending, isGate } from '../stores/pluginOnboardingStore'
import { pluginDataSyncOn, pluginDataSyncUserOff, setPluginDataSyncUserOff } from '../amadeus/plugins/pluginDataSync'
import { PLUGIN_DATA_SYNC_SEALED } from '../services/syncSeal'
import { registerMessages, useI18n } from '../i18n'
import { PRODUCT } from '../product'
import { pluginDisplayName, pluginDisplayDescription, resolvePluginDetail, localizedOnboarding, pluginsWithSettingsPanel } from '../amadeus/plugins/display'
import { forsionPluginHasSettings, readKnownPluginSettings } from './pluginSettingsNav'
import { Markdown } from './Markdown'
import { SettingsSwitch } from './SettingsPrimitives'
import { sendTelemetry } from '../telemetrySend'
import { telemetryPluginRef } from '../telemetryPluginId'
import { KNOWN_APPS } from '../../../shared/knownApps'
import { rescanPlugins, setPluginEnabled, type PluginInfo } from '../services/backendService'
import { loadUserSpaces, pluginOfSpace } from '../userSpaces'
import { hiddenSpaceName, hiddenSpaceReason, useHiddenSpacesOf } from '../pluginSpaceHealth'
import { liveHostDenials, useHostDenials } from '../amadeus/plugins/hostDenials'
import { readTangu } from '../amadeus/plugins/tanguSeam'
import { formatTime } from '../format/time'
import { BuiltinPluginsSection } from '../builtins'
import { useApp } from '../stores/appStore'
import { track } from '../achievements/store'
import { panelToast } from './PanelNotice'
import { LocalPluginVersions } from './MarketPluginAutoUpdate'
import { afterMarketInstall } from '../marketPostInstall'
import { ipcErrorText } from '../ipcError'
import { windowKind } from '../windowKind'
import type { TanguDesktopConfig } from '../types'
import type { AmadeusPlugin, SettingContribution, SettingsViewContribution } from '@amadeus/plugins/types'
import type { PluginDependency } from '@amadeus-shared/ipc'
import type { UnmetDependency } from '../amadeus/plugins/pluginDeps'
import { PluginLogo } from './PluginLogo'
import { canOpenPluginsFolder, canRevealInFileManager } from '../amadeus/lib/hostCaps'
import { fmtBytes } from './SyncSetupCard'
import type { PluginStorageUsage } from '@amadeus-shared/pluginStorage'
import { FileOpenersPanel } from './FileOpenersPanel'
import { homeTarget } from '../services/engine/targets'
import { internalsAvailable } from '../amadeus/plugins/pluginInternals'
import { capabilityLabels, internalsUnverified } from './pluginCapabilityLabels'
import { PluginAddonHeldBadge, PluginAddonOf, PluginAddonsCount, PluginAddonsNotice, PluginAddonsSection } from './PluginAddonsSection'
import { addonCommandRows } from '../amadeus/plugins/addons/host'
import { DeepControls, DeepDialog } from './PluginAddonDeep'
import { addonDeepEnabled, addonsEnabled } from '../amadeus/plugins/addons/flag'
import { adapterUninstallPlan, addonUserEnabled, baseOfAddon } from '../amadeus/plugins/addons/control'

registerMessages({
  // 插件请求被宿主拒掉(11-23,hostDenials.ts):设置卡上的注明与记录
  'settings.amadeusPlugins.engineNeedsManaged': {
    zh: '这个插件的引擎半身要本机托管引擎。现在连的是外部引擎，插件里靠引擎的部分用不了。',
    en: 'This plugin’s engine half needs the local engine that Forsion manages. Forsion is connected to an external engine, so the parts that rely on it won’t work.',
  },
  'settings.amadeusPlugins.hostRefusedTitle': { zh: '被拒绝的请求', en: 'Refused requests' },
  'settings.amadeusPlugins.hostRefused.external-engine': { zh: '{api} 被拒绝：现在连的是外部引擎，这个接口只在本机托管引擎下可用。（{time}）', en: '{api} was refused: Forsion is connected to an external engine, and this call only works with the local managed engine. ({time})' },
  'settings.amadeusPlugins.hostRefused.no-local-engine': { zh: '{api} 被拒绝：这台设备上没有本机引擎。（{time}）', en: '{api} was refused: there is no local engine on this device. ({time})' },
  'settings.amadeusPlugins.hostRefused.engine-unavailable': { zh: '{api} 被拒绝：本机引擎没有及时就绪。（{time}）', en: '{api} was refused: the local engine was not ready in time. ({time})' },
  // 带主进程半身的内置包(Forsion Extend):开关改的是下次开机装不装那一半
  'settings.amadeusPlugins.lockedHint': {
    zh: '关闭后，从下次启动起不再加载 Forsion 云端功能（账号、智库同步、Connect 等），本机数据不受影响。',
    en: 'When turned off, Forsion cloud features (account, vault sync, Connect, and more) stop loading from the next launch. Local data is not affected.',
  },
  'settings.amadeusPlugins.restartPending': { zh: '重启 Forsion 后生效。', en: 'Takes effect after Forsion restarts.' },
  'settings.amadeusPlugins.restartNow': { zh: '立即重启', en: 'Restart now' },
  // manifest syncData:插件数据随账号同步,每台设备各自的开关
  'settings.amadeusPlugins.syncData': { zh: '跨设备同步插件数据', en: 'Sync plugin data across devices' },
  'settings.amadeusPlugins.syncDataHint': {
    zh: '登录 Forsion 账号后，这个插件保存的数据会同步到你的其他设备。关掉后只存在这台设备上。',
    en: 'When you are signed in to Forsion, the data this plugin saves syncs to your other devices. Turn it off to keep it on this device only.',
  },
  // 2026-11-27 智库同步统一方案第 0 步:插件数据先封住,开关锁住(不是用户关的,以后会回来)
  'settings.amadeusPlugins.syncDataSealedHint': {
    zh: '暂不同步：这个插件的数据先只存在这台设备上，云端已有的那份不会删除。',
    en: "Not syncing for now. This plugin's data stays on this device, and any copy already in the cloud is kept.",
  },
  'settings.amadeusPlugins.unitIntro': { zh: '查看已安装的功能和编辑器扩展。', en: 'View installed features and editor extensions.' },
  'settings.amadeusPlugins.unitBuiltinTitle': { zh: '编辑器扩展', en: 'Editor extensions' },
  'settings.amadeusPlugins.unitBuiltinHint': { zh: '此处开关仅控制编辑器扩展。Unit 已安装功能由部署配置管理。', en: 'These toggles control editor extensions. Installed Unit features are managed through deployment configuration.' },
  'settings.amadeusPlugins.unitExternalTitle': { zh: '额外插件', en: 'Additional plugins' },
  'settings.amadeusPlugins.unitHint': { zh: '由当前 Unit 发布的额外插件，点击可查看详情。', en: 'Additional plugins published by this Unit. Click a plugin for details.' },
  'settings.amadeusPlugins.unitEmpty': { zh: '此 Unit 暂未发布额外插件。', en: 'No additional plugins published.' },
  // Forsion Sandbox(开发态加载)。**不是隔离沙箱** —— 文案必须把这件事说明白,别让用户以为开发副本被关在笼子里。
  'settings.amadeusPlugins.devBadge': { zh: 'DEV', en: 'DEV' },
  'settings.amadeusPlugins.devHint': {
    zh: '开发态加载：直接运行在当前应用与真实智库中，权限与已安装插件完全相同。',
    en: 'Development load: runs in this app on your real vault, with the same privileges as an installed plugin.',
  },
  'settings.amadeusPlugins.devProject': { zh: '项目：{path}', en: 'Project: {path}' },
  // manifest capabilities:插件声明了要用的用户数据 / 敏感能力,详情页如实告诉用户(没声明的宿主不注入)
  'settings.amadeusPlugins.caps': { zh: '这个插件可以：{list}', en: 'This plugin can: {list}' },
  // manifest network(2026-11-16+):ctx.net 只代请求这些域名;用户在启用前有权知道它会连到哪
  'settings.amadeusPlugins.network': { zh: '会访问：{domains}', en: 'Accesses: {domains}' },
  'settings.amadeusPlugins.sites': { zh: '会访问你添加的网站，每个都会先问你。', en: 'It accesses websites you add, and asks you about each one first.' },
  'settings.amadeusPlugins.sites.refused': { zh: '不允许', en: 'Not allowed' },
  'settings.amadeusPlugins.sites.videos': { zh: '它的视频换了地址也允许', en: 'Its videos may come from any address' },
  'settings.amadeusPlugins.sites.unreadable': { zh: '网站许可的记录读不出来。在能读出来之前，你添加的网站都不能访问。', en: 'The saved website permissions can’t be read. Until they can, websites you added can’t be accessed.' },
  'settings.amadeusPlugins.sites.failed': { zh: '没改成，请再试一次。', en: 'That didn’t work. Try again.' },
  'settings.amadeusPlugins.internalsBadge': { zh: '使用内部接口', en: 'Uses internal APIs' },
  'settings.amadeusPlugins.internalsRawBadge': { zh: '直接操作内部', en: 'Works on internals directly' },
  'settings.amadeusPlugins.internalsHint': {
    zh: '这个插件会读取 Forsion 的内部状态，Forsion 更新后它可能失效。',
    en: 'This plugin reads Forsion internals and may stop working after an update.',
  },
  'settings.amadeusPlugins.internalsRawHint': {
    zh: '这个插件直接操作 Forsion 的内部对象。Forsion 更新后它可能失效，出错时可能影响你的数据；停用后需要重载窗口。',
    en: 'This plugin works directly on Forsion internals. It may break after an update and can affect your data if it fails. Reload the window after turning it off.',
  },
  'settings.amadeusPlugins.internalsDesktopOnly': { zh: '内部接口只在桌面端提供，这里不会给它。', en: 'Internal APIs are only provided on desktop, so it does not get them here.' },
  // 插件桌面小窗(2026-11-26):第一次开时问过的答案,在这里看 / 收回
  'settings.amadeusPlugins.clipboard.allowed': { zh: '你已允许它记录你复制的内容。', en: 'You allowed it to record what you copy.' },
  'settings.amadeusPlugins.clipboard.unasked': { zh: '它第一次要记录你复制的内容时会先问你。', en: 'It will ask you before it first records what you copy.' },
  'settings.amadeusPlugins.desktopWindow.allowed': { zh: '你已允许它在桌面上显示小窗。', en: 'You allowed it to show windows on your desktop.' },
  'settings.amadeusPlugins.desktopWindow.denied': { zh: '你没有允许它在桌面上显示小窗，它的小窗会留在 Forsion 窗口里。', en: 'You did not allow it to show windows on your desktop; they stay inside the Forsion window.' },
  'settings.amadeusPlugins.desktopWindow.unasked': { zh: '它第一次要在桌面上显示小窗时会先问你。', en: 'It will ask you the first time it wants to show a window on your desktop.' },
  'settings.amadeusPlugins.desktopWindow.revoke': { zh: '收回', en: 'Take back' },
  'settings.amadeusPlugins.desktopWindow.reset': { zh: '下次再问', en: 'Ask again next time' },
  'settings.amadeusPlugins.internalsUnverified': {
    zh: '作者没有在 Forsion {version} 上验过它用到的内部接口。',
    en: 'The author has not checked its use of internal APIs on Forsion {version}.',
  },
  'settings.amadeusPlugins.devShadows': {
    zh: '正遮蔽同名的已安装插件；撤下开发副本后，安装版会回来。',
    en: 'Shadowing the installed plugin with the same id; unload this dev copy and the installed one comes back.',
  },
  'settings.amadeusPlugins.devUnload': { zh: '卸载开发副本', en: 'Unload dev copy' },
  'settings.amadeusPlugins.devUnloaded': { zh: '已撤下「{name}」的开发副本', en: 'Unloaded the dev copy of "{name}"' },
  'settings.amadeusPlugins.devUnloadFailed': { zh: '撤下开发副本失败：{error}', en: 'Could not unload the dev copy: {error}' },
  'settings.amadeusPlugins.devShadowedUninstall': {
    zh: '请先撤下开发副本，再卸载已安装的版本。',
    en: 'Unload the dev copy first, then uninstall the installed version.',
  },
  'settings.amadeusPlugins.blockedDevFileExt': {
    zh: '开发副本不能声明自定义文件类型（fileExtensions）',
    en: 'A dev copy cannot claim custom file types (fileExtensions)',
  },
  // manifest isDesktopOnly:true 的插件在 Android App 上列出但不装载
  'settings.amadeusPlugins.blockedDesktopOnly': { zh: '仅支持桌面端', en: 'Desktop only' },
  // 没有可见插件目录的宿主(Android App):插件只经商店装
  'settings.amadeusPlugins.marketHint': {
    zh: '启用/禁用即时生效，点击插件可查看详情。插件从商店安装；标为「仅支持桌面端」的插件只能在 Forsion 桌面端使用。',
    en: 'Turning a plugin on or off takes effect immediately; tap a plugin for details. Plugins are installed from the store; plugins marked "Desktop only" work only in Forsion for desktop.',
  },
  'settings.amadeusPlugins.openMarket': { zh: '浏览商店', en: 'Browse the store' },
  // 前置插件(manifest requiresPlugins):装着但开不了 / 前置停了自动暂停、回来自动恢复
  'settings.amadeusPlugins.waitingDeps': { zh: '等待前置插件', en: 'Waiting for required plugins' },
  'settings.amadeusPlugins.loadFailed': { zh: '加载失败', en: 'Failed to load' },
  'settings.amadeusPlugins.needsDepsToEnable': { zh: '需要先安装并启用：{list}', en: 'Install and turn on these first: {list}' },
  'settings.amadeusPlugins.disableDependents': {
    zh: '停用「{name}」后，依赖它的插件也会暂停：{list}。重新启用后它们会自动恢复。继续吗？',
    en: 'Turning off "{name}" also pauses the plugins that require it: {list}. They resume when you turn it back on. Continue?',
  },
  'settings.amadeusPlugins.uninstallDependents': {
    zh: '以下插件依赖「{name}」，卸载后将无法运行：{list}。',
    en: 'These plugins require "{name}" and stop working once it is uninstalled: {list}.',
  },
  'settings.amadeusPlugins.requires': { zh: '前置插件', en: 'Required plugins' },
  'settings.amadeusPlugins.requiresHint': {
    zh: '这些插件运行时它才会运行；它们停下时它自动暂停，回来后自动恢复。',
    en: 'This plugin runs only while these are running. It pauses when they stop and resumes when they come back.',
  },
  'settings.amadeusPlugins.dep.ok': { zh: '运行中', en: 'Running' },
  'settings.amadeusPlugins.dep.missing': { zh: '未安装', en: 'Not installed' },
  'settings.amadeusPlugins.dep.blocked': { zh: '与当前版本不兼容', en: 'Not compatible with this version' },
  'settings.amadeusPlugins.dep.version': { zh: '需要 {min} 或更高，已安装 {have}', en: 'Needs {min} or later; {have} is installed' },
  'settings.amadeusPlugins.dep.cycle': { zh: '与它互相依赖，无法启用', en: 'Requires this plugin in turn, so neither can run' },
  'settings.amadeusPlugins.dep.off': { zh: '已关闭', en: 'Turned off' },
  'settings.amadeusPlugins.dep.waiting': { zh: '已开启，但尚未运行', en: 'Turned on but not running' },
  'settings.amadeusPlugins.dep.findInMarket': { zh: '在商店中查找', en: 'Find in store' },
  'settings.amadeusPlugins.dep.enable': { zh: '启用', en: 'Turn on' },
  // 运行占用(副作用账 + 注册项)
  'settings.amadeusPlugins.effects': { zh: '运行占用 · {n}', en: 'Active effects · {n}' },
  'settings.amadeusPlugins.effectsHint': {
    zh: '插件此刻挂在应用里的东西。停用或重载时按相反顺序全部撤掉；插件已写进智库的文件不受影响。',
    en: 'What this plugin currently holds in the app. Turning it off or reloading undoes all of it in reverse order. Files it already wrote to your vault are not affected.',
  },
  'settings.amadeusPlugins.effect.registrations': { zh: '注册项', en: 'Registrations' },
  'settings.amadeusPlugins.effect.subscription': { zh: '订阅', en: 'Subscriptions' },
  'settings.amadeusPlugins.effect.mount': { zh: '界面挂载', en: 'Embedded UI' },
  'settings.amadeusPlugins.effect.theme': { zh: '主题样式', en: 'Theme styles' },
  'settings.amadeusPlugins.effect.font': { zh: '字体', en: 'Fonts' },
  'settings.amadeusPlugins.effect.editorExtension': { zh: '编辑器扩展', en: 'Editor extensions' },
  'settings.amadeusPlugins.effect.propertyType': { zh: '属性类型', en: 'Property types' },
  'settings.amadeusPlugins.effect.achievements': { zh: '成就', en: 'Achievements' },
  'settings.amadeusPlugins.effect.request': { zh: '进行中的请求', en: 'Requests in flight' },
  'settings.amadeusPlugins.effect.deskCompanion': { zh: 'Agent Desk 伴随面', en: 'Agent Desk companions' },
  'settings.amadeusPlugins.effect.viewSurface': { zh: '视图文件通道', en: 'View file access' },
  // 商店安装取代了同一个包的旧普通目录(方案 B,2026-11-17):列表卡一行注记 + 详情「旧的本地安装」一节
  'settings.amadeusPlugins.superseded.note': { zh: '本机另有一份旧的本地安装 v{version}，已停用', en: 'An older local install (v{version}) is also on this device, turned off' },
  'settings.amadeusPlugins.superseded.noteMobile': { zh: '这台手机上另有一份旧的安装 v{version}，已停用', en: 'An older install (v{version}) is also on this phone, turned off' },
  'settings.amadeusPlugins.superseded.head': { zh: '旧的本地安装', en: 'Older local install' },
  'settings.amadeusPlugins.superseded.headMobile': { zh: '旧的安装', en: 'Older install' },
  'settings.amadeusPlugins.superseded.title': { zh: 'v{version} · 已停用', en: 'v{version} · Turned off' },
  'settings.amadeusPlugins.superseded.sub': {
    zh: '和商店安装的是同一个插件，现在只运行商店那份。它的设置和智库里 {folder} 的资料没有带过来，仍留在原处。',
    en: "It's the same plugin as the store install, and only the store install runs now. Its settings and the files in {folder} in your vault were not carried over. They're still where they were.",
  },
  'settings.amadeusPlugins.superseded.subNoFolder': {
    zh: '和商店安装的是同一个插件，现在只运行商店那份。它的设置没有带过来，仍留在原处。',
    en: "It's the same plugin as the store install, and only the store install runs now. Its settings were not carried over. They're still where they were.",
  },
  'settings.amadeusPlugins.superseded.subMobile': {
    zh: '和商店安装的是同一个插件，现在只运行商店那份。它的设置没有带过来，仍留在这台手机上。',
    en: "It's the same plugin as the store install, and only the store install runs now. Its settings were not carried over. They're still on this phone.",
  },
  'settings.amadeusPlugins.superseded.reveal': { zh: '在访达中显示', en: 'Show in Finder' },
  'settings.amadeusPlugins.data.head': { zh: '数据', en: 'Data' },
  'settings.amadeusPlugins.data.title': { zh: '插件自己的数据 · {size}', en: 'Plugin data · {size}' },
  'settings.amadeusPlugins.data.sub': {
    zh: '草稿、缓存、导出时的中间文件。只在这台电脑上，不在智库里，也不同步。',
    en: 'Drafts, caches and intermediate files. Only on this computer, not in your vault, not synced.',
  },
  'settings.amadeusPlugins.data.subMobile': {
    zh: '草稿、缓存、导出时的中间文件。只在这台手机上，不在智库里，也不同步。',
    en: 'Drafts, caches and intermediate files. Only on this phone, not in your vault, not synced.',
  },
  'settings.amadeusPlugins.data.clearCache': { zh: '清空缓存（{size}）', en: 'Clear cache ({size})' },
  'settings.amadeusPlugins.data.cleared': { zh: '已清空「{name}」的缓存', en: 'Cleared the cache of "{name}"' },
  'settings.amadeusPlugins.data.vaultTitle': { zh: '智库里的 {folder}/ · {n} 个文件', en: '{folder}/ in your vault · Files: {n}' },
  'settings.amadeusPlugins.data.vaultSub': {
    zh: '插件替你存成笔记、要在文件树里打开的东西。跟着笔记同步。',
    en: 'Notes this plugin saved for you, opened from the file tree. They sync with your notes.',
  },
  'settings.amadeusPlugins.superseded.revealWin': { zh: '在文件资源管理器中显示', en: 'Show in File Explorer' },
  'settings.amadeusPlugins.superseded.trash': { zh: '移到回收站', en: 'Move to Trash' },
  'settings.amadeusPlugins.superseded.delete': { zh: '删除旧副本', en: 'Delete old copy' },
  'settings.amadeusPlugins.superseded.deleteConfirm': { zh: '删除后不能恢复，它的设置仍留在这台手机上。', en: "This can't be undone. Its settings stay on this phone." },
  'settings.amadeusPlugins.superseded.done': { zh: '已把旧的本地安装「{name} v{version}」移到回收站', en: 'Moved the older local install of “{name}” (v{version}) to the Trash' },
  'settings.amadeusPlugins.superseded.doneMobile': { zh: '已删除旧副本「{name} v{version}」', en: 'Deleted the old copy of “{name}” (v{version})' },
})

/** 启停后的捆绑包级联:内嵌 Space 显隐同步 + 刷新引擎插件列表。内嵌引擎插件的开关**不在这里写** —— 这里多半是设置浮窗,
 *  它的运行态未必等于主窗的;由主窗收到偏好 / 开启戳后在 syncBundleEngines 里统一串行写(Codex 10-02)。 */
/** 核心插件卡:说明各自一条(别再落到电脑操作那条上),没有 logo 时的图标 = Ribbon / Space 里那个。 */
const CORE_DESCRIPTIONS: Record<string, string> = {
  'forsion-extend': 'plugins.core.extend',
  'tangu-computer-use': 'plugins.core.computerUse',
  'forsion-calendar': 'plugins.core.calendar',
  translation: 'plugins.core.translation',
}
const CORE_ICONS: Record<string, LucideIcon> = { 'forsion-extend': Cloud, 'forsion-calendar': CalendarDays, translation: Languages }

function cascadeAfterToggle(p: AmadeusPlugin, onEngineReload?: () => void): void {
  void loadUserSpaces() // 无 bundle 时幂等无害
  if (p.bundle?.enginePlugins?.length) onEngineReload?.()
}

type T = (k: string, v?: Record<string, string>) => string
type Loc = Parameters<typeof pluginDisplayName>[1]
/** 前置的显示名:装了用它自己的名字,没装用声明里的 name,再不行用 id。 */
const depName = (d: PluginDependency, plugins: AmadeusPlugin[], locale: Loc): string => {
  const installed = plugins.find((x) => x.id === d.id)
  return installed ? pluginDisplayName(installed, locale) : d.name || d.id
}

/** 卡片与详情页共用的开关动作。开关跟意图(偏好)走:在等前置 / 加载失败的插件开关是「开」的,再点一下是关掉它。
 *  关之前把会跟着暂停的依赖方说清楚;开了却没跑起来(setup 抛错)就地报 —— 宿主只发 Amadeus 吐司,只有主窗渲染,
 *  设置浮窗里拨开关就像没反应。 */
function flipPlugin(p: AmadeusPlugin, t: T, locale: Loc, cascade: () => void): void {
  const wasOn = pluginWanted(p)
  const name = pluginDisplayName(p, locale)
  if (wasOn) {
    const deps = runningDependents(p.id).map((x) => pluginDisplayName(x, locale))
    if (deps.length && !window.confirm(t('settings.amadeusPlugins.disableDependents', { name, list: deps.join(t('common.listSep')) }))) return
  }
  // 同 toggle(按意图翻)
  if (wasOn) {
    if (!usePluginStore.getState().disable(p.id)) return
  } else {
    if (!usePluginStore.getState().enable(p.id)) return
    addonUserEnabled(p) // 被熔断停住的拓展:用户亲手打开 = 想让它跑,一并解开(插件拓展;开关关着 / 不是拓展什么都不做)
  }
  const st = usePluginStore.getState()
  if (!wasOn && !st.isActive(p.id) && st.lastSetupError[p.id]) panelToast(t('pluginhost.setupFailed', { name }), true)
  if (!wasOn) void promptIfPending(p.id) // 手动启用 = 注意力在场:实测(连 check),确有未满足才弹检查卡
  cascade()
}

/** 普通插件的开关:勾选 = 想开。用户关着、前置又没齐 → 开不了(灰掉,悬停说缺什么)。 */
const PluginSwitch: React.FC<{ p: AmadeusPlugin; onFlip: () => void }> = ({ p, onFlip }) => {
  const { t, locale } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const disabledIds = usePluginStore((s) => s.disabledIds)
  const wanted = pluginWanted(p, disabledIds)
  const unmet = wanted ? [] : unmetPluginDeps(p, { plugins, activeIds, disabledIds })
  const stuck = !!p.blocked || unmet.length > 0
  if (p.deep && !isForsionAddon(p) && addonDeepEnabled()) {
    const base = baseOfAddon(p, plugins)
    if (base) return <span onClick={e => e.stopPropagation()}><DeepControls addon={p} base={base} stuck={stuck} /></span>
  }
  return (
    <span title={unmet.length ? t('settings.amadeusPlugins.needsDepsToEnable', { list: unmet.map((u) => depName(u.dep, plugins, locale)).join(t('common.listSep')) }) : undefined} onClick={(e) => e.stopPropagation()}>
      <SettingsSwitch data-plugin-switch="" checked={wanted && !p.blocked} disabled={stuck} label={pluginDisplayName(p, locale)} onChange={onFlip} />
    </span>
  )
}

/** 运行态徽标:想开却没在跑 —— 在等前置,或加载失败(错因放悬停);在跑、但它带的 Space 没出现也算(原因放悬停,详情页逐条列)。 */
const RunBadge: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t, locale } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const disabledIds = usePluginStore((s) => s.disabledIds)
  const error = usePluginStore((s) => s.lastSetupError[p.id])
  const hidden = useHiddenSpacesOf(p.id)
  const warn = { ...badge, color: 'var(--warning)', borderColor: 'var(--warning)' }
  if (hidden.length) return <span data-plugin-space-hidden style={warn} title={hidden.map((h) => `${hiddenSpaceName(h, locale)}: ${hiddenSpaceReason(t, p.id, h)}`).join('\n')}>{t('plugins.spaceHidden.badge')}</span>
  if (p.blocked || activeIds.includes(p.id) || !pluginWanted(p, disabledIds)) return null
  const unmet = unmetPluginDeps(p, { plugins, activeIds, disabledIds })
  if (unmet.length) return <span data-plugin-waiting style={warn} title={unmet.map((u) => depName(u.dep, plugins, locale)).join(t('common.listSep'))}>{t('settings.amadeusPlugins.waitingDeps')}</span>
  if (error) return <span data-plugin-failed style={{ ...badge, color: 'var(--danger, #c0392b)', borderColor: 'var(--danger, #c0392b)' }} title={error}>{t('settings.amadeusPlugins.loadFailed')}</span>
  return null
}

/** 只有本机托管引擎才放行的接口:外部引擎模式下给带引擎半身的插件注明一句,另列这个插件被宿主拒掉的请求(hostDenials.ts)。
 *  拒绝的记录各窗口共用(设置是独立浮窗,插件多半跑在主窗)。请求后来成功了记录自己会撤掉。 */
export const HostAccess: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t } = useI18n()
  useApp((s) => s.desktopConfig?.mode) // 切引擎模式时重算下面的判定
  const refused = liveHostDenials(useHostDenials((s) => s.byPlugin[p.id]))
  const external = !!p.bundle?.enginePlugins?.length && readTangu()?.hostExecutionBlock?.() === 'external-engine'
  const legacy = useHostUsage(s => s.rows.get(p.id))
  let visible = !!p.dev
  try { visible ||= localStorage.getItem('forsion_tangu_dev_mode') === '1' } catch { /* unavailable */ }
  const notices = visible ? legacy : undefined
  if (!external && !refused.length && !notices?.length) return null
  const card = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--ui-font-meta, 12px)' } as const
  return (
    <div data-plugin-host-access style={{ display: 'contents' }}>
      {external && <div className="plugin-card" data-plugin-engine-needs-managed style={{ ...card, color: 'var(--warning)' }}>{t('settings.amadeusPlugins.engineNeedsManaged')}</div>}
      {!!notices?.length && (
        <div className="plugin-card" style={card} data-plugin-host-legacy>
          {notices.map(row => <div key={row.operation} data-host-operation={row.operation}>{legacyNotice(row)}</div>)}
        </div>
      )}
      {refused.length > 0 && (
        <>
          <div className="hint">{t('settings.amadeusPlugins.hostRefusedTitle')}</div>
          <div className="plugin-card" style={card}>
            {refused.map((d) => (
              <div key={`${d.api}:${d.code}`} data-plugin-host-refused>
                {t(`settings.amadeusPlugins.hostRefused.${d.code}`, { api: d.api, time: formatTime(d.at) })}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

/** 开着、却没出现在功能条上的随包 Space:逐个说清原因。配方的原始校验信息是开发日志串,只放悬停。 */
const HiddenSpaces: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t, locale } = useI18n()
  const hidden = useHiddenSpacesOf(p.id)
  if (!hidden.length) return null
  return (
    <>
      <div className="hint">{t('plugins.spaceHidden.title')}</div>
      <div className="plugin-card" data-plugin-space-hidden-list style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--ui-font-meta, 12px)' }}>
        {hidden.map((h) => (
          <div key={h.slug} title={h.detail}>
            <b>{hiddenSpaceName(h, locale)}</b>
            <div style={{ color: 'var(--text-faint)', marginTop: 2 }}>{hiddenSpaceReason(t, p.id, h)}</div>
          </div>
        ))}
      </div>
    </>
  )
}

/** 商店详情页复用前置行时给的东西(MarketModal):整条未满足的链、每行商店里的情况、一键按钮。 */
export interface RequiredPluginsStore {
  unmet: UnmetDependency[]
  row(dep: PluginDependency): { note?: string; find?: boolean }
  find(query: string): void
  foot: React.ReactNode
}

/** 前置插件:逐条说清楚状态,给能做的那一步(去市场找 / 打开它)。设置页与商店详情页共用这些行,商店那边多一句商店里的情况和一键按钮。 */
export const RequiredPlugins: React.FC<{ p: AmadeusPlugin; store?: RequiredPluginsStore }> = ({ p, store }) => {
  const { t, locale } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const disabledIds = usePluginStore((s) => s.disabledIds)
  const [deep, setDeep] = useState<{ addon: AmadeusPlugin; base: AmadeusPlugin }>()
  const direct = p.requiresPlugins ?? []
  // 商店那边要补全整条链:前置自己缺的也列出来,否则按钮的数字和行对不上
  const deps = store ? [...direct, ...store.unmet.map((u) => u.dep).filter((d) => !direct.some((x) => x.id === d.id))] : direct
  if (!deps.length) return null
  const unmet = store?.unmet ?? unmetPluginDeps(p, { plugins, activeIds, disabledIds })
  const market = !!window.tangu?.marketList && !window.tangu?.unitPage
  const hint = <div style={{ color: 'var(--text-faint)', fontSize: 'var(--ui-font-caption, 11px)' }}>{t('settings.amadeusPlugins.requiresHint')}</div>
  const rows = deps.map((d) => {
    const u = unmet.find((x) => x.dep.id === d.id)
    const installed = plugins.find((x) => x.id === d.id)
    // 前置自己也缺前置时「启用」点了没反应 —— 那就不给按钮,状态行已经说了它关着
    const canEnable = d.id !== FORSION_BASE_ID && u?.reason === 'off' && !!installed && !unmetPluginDeps(installed, { plugins, activeIds, disabledIds }).length
    const deepBase = installed?.deep && addonDeepEnabled() ? baseOfAddon(installed, plugins) : undefined
    const row = store?.row(d)
    const canFind = d.id !== FORSION_BASE_ID && (store ? !!row?.find : market && (u?.reason === 'missing' || u?.reason === 'version'))
    return (
      <div key={d.id} data-dep-id={d.id} data-dep-state={u?.reason ?? 'ok'} style={store ? { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 5 } : { display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={store ? undefined : { flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>
            {depName(d, plugins, locale)}
            {d.minVersion && <span style={{ color: 'var(--text-faint)' }}> ≥ {d.minVersion}</span>}
          </div>
          <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: u ? 'var(--warning)' : 'var(--text-faint)' }}>
            {!u ? t('settings.amadeusPlugins.dep.ok')
              : u.reason === 'version' ? t('settings.amadeusPlugins.dep.version', { min: d.minVersion ?? '', have: u.have ?? '' })
              : t(`settings.amadeusPlugins.dep.${u.reason}`)}
            {row?.note && <span data-dep-note> · {row.note}</span>}
          </div>
        </div>
        {canFind && (
          <button className="btn ghost sm" onClick={() => (store ? store.find(d.name || d.id) : useApp.getState().openMarket(d.market || d.name || d.id))}>{t('settings.amadeusPlugins.dep.findInMarket')}</button>
        )}
        {canEnable && <button className="btn ghost sm" onClick={() => {
          if (installed?.deep && deepBase) setDeep({ addon: installed, base: deepBase })
          else usePluginStore.getState().enable(d.id)
        }}>{t('settings.amadeusPlugins.dep.enable')}</button>}
        {deep?.addon.id === d.id && <DeepDialog {...deep} op="enable" close={() => setDeep(undefined)} />}
      </div>
    )
  })
  if (store) return <div className="mk-deps" data-market-deps={p.id}><div className="mk-deps-head">{t('settings.amadeusPlugins.requires')}</div>{rows}{store.foot}{hint}</div>
  return (
    <>
      <div className="hint">{t('settings.amadeusPlugins.requires')}</div>
      <div className="plugin-card" data-plugin-requires style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {rows}
        {hint}
      </div>
    </>
  )
}

/** 运行占用:插件此刻挂在应用里的东西。账不是响应式的 —— 展开那一刻现读。 */
const PluginFootprint: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t } = useI18n()
  const [, bump] = useState(0)
  const { registrations, effects } = pluginFootprint(p.id)
  const groups = new Map<string, { n: number; labels: Set<string> }>()
  for (const e of effects) {
    const g = groups.get(e.kind) ?? { n: 0, labels: new Set<string>() }
    g.n++
    if (e.label) g.labels.add(e.label)
    groups.set(e.kind, g)
  }
  return (
    <details data-plugin-footprint onToggle={() => bump((n) => n + 1)} style={{ borderTop: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))', paddingTop: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 'var(--ui-font-meta, 12px)', userSelect: 'none' }}>{t('settings.amadeusPlugins.effects', { n: String(registrations + effects.length) })}</summary>
      <div style={{ paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--ui-font-meta, 12px)' }}>
        <div>{t('settings.amadeusPlugins.effect.registrations')} × {registrations}</div>
        {[...groups].map(([kind, g]) => (
          <div key={kind}>{t(`settings.amadeusPlugins.effect.${kind}`)} × {g.n}{g.labels.size ? <span style={{ color: 'var(--text-faint)' }}> · {[...g.labels].join(', ')}</span> : null}</div>
        ))}
        <div style={{ color: 'var(--text-faint)', fontSize: 'var(--ui-font-caption, 11px)' }}>{t('settings.amadeusPlugins.effectsHint')}</div>
      </div>
    </details>
  )
}

/** 捆绑内容徽章(计数;空捆绑不渲染)。 */
const BundleChips: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t } = useI18n()
  if (!p.bundle) return null
  const parts: Array<[string, number]> = [
    ['settings.amadeusPlugins.bundleEngine', p.bundle.enginePlugins.length],
    ['settings.amadeusPlugins.bundleAgents', p.bundle.agents.length],
    ['settings.amadeusPlugins.bundleSkills', p.bundle.skills.length],
    ['settings.amadeusPlugins.bundleSpaces', p.bundle.spaces.length],
  ]
  return (
    <>
      {parts.filter(([, n]) => n > 0).map(([k, n]) => (
        <span key={k} style={{ ...badge, color: 'var(--accent-ink, var(--accent, var(--text-faint)))', borderColor: 'var(--accent-ink, var(--accent, var(--border)))' }}>
          {t(k, { n: String(n) })}
        </span>
      ))}
    </>
  )
}

const badge: React.CSSProperties = {
  fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', border: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))',
  borderRadius: 'var(--radius-xs)', padding: '0 4px', whiteSpace: 'nowrap',
}
/** 加载失败徽章:原因和恢复办法是长句,要能折行(不折会溢出卡片,恢复办法看不到;12-19 真窗口截图)。 */
const blockedBadge: React.CSSProperties = { ...badge, color: 'var(--warning)', borderColor: 'var(--warning)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0 }

/** 插件声明的设置项(registerSetting)表单行:值存 localStorage `plugin.<id>.<key>`(全存字符串,
 *  number=String(n)/boolean='true'|'false'),插件在使用处自行读取——轮询型插件下一轮生效。
 *  导出给首启引导就绪卡复用(PluginOnboardingModal)。 */
export const SettingRow: React.FC<{ pluginId: string; def: SettingContribution }> = ({ pluginId, def }) => {
  const lsKey = `plugin.${pluginId}.${def.key}`
  const [val, setVal] = useState<string>(() => {
    const raw = localStorage.getItem(lsKey)
    return raw === null ? String(def.default) : raw
  })
  const write = (next: string): void => {
    if (!writePluginSetting(pluginId, def, next)) return
    setVal(next)
    // 前置条件里可能有这一项(setting 类):徽标 / 检查卡的对勾要跟着这一笔走。非闸插件 evaluate 直接返回。
    void usePluginOnboarding.getState().evaluate(pluginId)
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>{def.label}</div>
        {def.description && <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>{def.description}</div>}
      </div>
      {def.type === 'boolean' ? (
        <SettingsSwitch checked={val === 'true'} label={def.label} onChange={(on) => write(on ? 'true' : 'false')} />
      ) : def.type === 'number' ? (
        <input
          type="number" value={val} min={def.min} max={def.max}
          style={{ width: 90 }}
          onChange={(e) => write(e.target.value)}
        />
      ) : (
        <input type="text" value={val} style={{ width: 180 }} onChange={(e) => write(e.target.value)} />
      )}
    </div>
  )
}

/** 插件设置页(SettingsModal 的 `fplugin:<id>`)身份卡上的开关:和卡片 / 详情页同一个动作(普通插件 PluginSwitch,
 *  带主进程半身的内置包 BundleSwitch;没有那座桥就不给)。 */
export const PluginEnableSwitch: React.FC<{ p: AmadeusPlugin; onEngineReload?: () => void }> = ({ p, onEngineReload }) => {
  const { t, locale } = useI18n()
  if (p.id === FORSION_BASE_ID) return null
  if (p.locked) return window.tangu?.setBundleEnabled ? <BundleSwitch p={p} /> : null
  return <PluginSwitch p={p} onFlip={() => flipPlugin(p, t, locale, () => cascadeAfterToggle(p, onEngineReload))} />
}

/** 插件设置页「已停用 · 启用」那颗按钮:朝「开」拨(已经想开的不动)。locked 包没有桥就做不了 → false。 */
export function canTurnOnPlugin(p: AmadeusPlugin): boolean {
  return p.id !== FORSION_BASE_ID && !p.blocked && (p.locked ? !!window.tangu?.setBundleEnabled : true)
}
export function turnOnPlugin(p: AmadeusPlugin, t: T, locale: Loc, onEngineReload?: () => void): void {
  if (!canTurnOnPlugin(p) || pluginWanted(p)) return
  if (p.locked) { void setBundleOn(p, true); return }
  flipPlugin(p, t, locale, () => cascadeAfterToggle(p, onEngineReload))
}

/** manifest `syncData: true` 的插件:这台设备上同不同步它的数据(pluginDataSync.ts;没有 cloudFetch 的宿主不画)。 */
const PluginSyncRow: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t } = useI18n()
  const [on, setOn] = useState(() => !pluginDataSyncUserOff(p.id))
  if (!p.syncData || !window.tangu?.cloudFetch) return null
  return (
    <div className="plugin-card" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>{t('settings.amadeusPlugins.syncData')}</div>
        <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>{t(PLUGIN_DATA_SYNC_SEALED ? 'settings.amadeusPlugins.syncDataSealedHint' : 'settings.amadeusPlugins.syncDataHint')}</div>
      </div>
      {/* 封着:不出开关、不写 forsion.pluginSync.off.<id>,用户原来的开关值留到放开 */}
      {PLUGIN_DATA_SYNC_SEALED
        ? <span data-plugin-sync-sealed="" style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-faint)', whiteSpace: 'nowrap' }}>{t('sync.sealed')}</span>
        : <SettingsSwitch data-plugin-sync="" checked={on} label={t('settings.amadeusPlugins.syncData')} onChange={(next) => { setPluginDataSyncUserOff(p.id, !next); setOn(next) }} />}
    </div>
  )
}

/** 插件自绘设置面板(registerSettingsView)的挂载点。宿主只负责给一个干净的容器、
 *  在正确的时机 mount/dispose,里面画什么完全归插件。
 *
 *  ⚠️两条纪律,踩过同类坑:
 *  ①**一容器一次挂载**:mount 只跑在 el+def 变化时。把 def 放进 deps 而不是整个 owner 对象 ——
 *    zustand 每次 set 都产出新的 { pluginId, item } 包装对象,拿它当 deps 会每次 store 变动就
 *    重挂一次面板(用户正在输入的内容当场清零)。
 *  ②**dispose 必须接异常**:第三方 dispose 抛错不能把 React 的 cleanup 链带崩,否则下一个面板
 *    挂不上去。 */
export const PluginSettingsView: React.FC<{ pluginId: string; def: SettingsViewContribution; bare?: boolean; anchor?: string }> = ({ pluginId, def, bare, anchor }) => {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let dispose: (() => void) | void
    try {
      motionSurface(el)
      dispose = def.mount(el, { anchor })
    } catch (e) {
      console.error(`[amadeus] 插件 ${pluginId} 的设置面板 mount 抛错`, e)
      el.textContent = ''
      return
    }
    return () => {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (e) {
        console.error(`[amadeus] 插件 ${pluginId} 的设置面板 dispose 抛错`, e)
      }
      el.textContent = '' // 插件没清干净也不给下一次挂载留残渣
    }
  }, [pluginId, def, anchor])
  // bare:挂进宿主一级页当整页(「Forsion 云端」的子页),版式归插件 —— 不套卡片、不画小标题(左栏子项就是标题)
  if (bare) return <div className="plugin-settings-page" data-plugin-settings={`${pluginId}:${def.id}`} ref={ref} />
  const title = typeof def.title === 'function' ? def.title() : def.title
  return (
    <>
      {title && <div className="hint">{title}</div>}
      <div className="plugin-card" ref={ref} />
    </>
  )
}

const blockedLabel = (t: T, p: AmadeusPlugin): string => {
  const problem = p.blockedReason && Object.entries(FORSION_ADDON_PROBLEMS).find(([, reason]) => p.blockedReason === reason)
  if (problem) return t(`addon.builtin.problem.${problem[0]}`, { version: FORSION_ADDON_MIN_APP_VERSION })
  return p.blocked === 'api'
    ? t('settings.amadeusPlugins.blockedApi', { v: String(p.apiVersion ?? '?') })
    : p.blocked === 'invalid'
      ? t('settings.amadeusPlugins.blockedInvalid', { reason: p.blockedReason || '' })
      : p.blocked === 'dev-fileext'
        ? t('settings.amadeusPlugins.blockedDevFileExt')
        : p.blocked === 'desktopOnly'
          ? t('settings.amadeusPlugins.blockedDesktopOnly')
          : p.blocked === 'signature'
            ? t('settings.amadeusPlugins.blockedSignature', { reason: p.blockedReason || '' })
            : p.blocked === 'identity'
              // 商店装的(market-<UUID>):卸载后从商店重装;其余(随包目录):删掉这个插件文件夹后重启,随包那份会种回来
              ? t(p.id.startsWith('market-') ? 'settings.amadeusPlugins.blockedIdentityStore' : 'settings.amadeusPlugins.blockedIdentity', { reason: p.blockedReason || '' })
              : t('settings.amadeusPlugins.blockedMinApp', { v: p.minAppVersion || '?' })
}

/** 内部接口徽章(2026-11-16+):声明了 internals 才有;要了第二级的颜色更重。卡片与详情页同款。
 *  第二级要和第一级一起声明才生效,只声明了 internals-raw 的照「没声明」处理(宿主不注入)。 */
export const InternalsBadge: React.FC<{ t: (k: string) => string; p: AmadeusPlugin }> = ({ t, p }) => {
  if (!p.capabilities?.includes('internals')) return null
  const raw = p.capabilities.includes('internals-raw')
  return (
    <span data-plugin-internals={raw ? 'raw' : 'read'} style={raw ? { ...badge, color: 'var(--warning)', borderColor: 'var(--warning)' } : badge}>
      {t(raw ? 'settings.amadeusPlugins.internalsRawBadge' : 'settings.amadeusPlugins.internalsBadge')}
    </span>
  )
}

/** DEV 徽章:开发态加载的来源。卡片与详情页同款。 */
const DevBadge: React.FC<{ t: (k: string) => string }> = ({ t }) => (
  <span style={{ ...badge, color: 'var(--accent-ink, var(--accent, var(--text-faint)))', borderColor: 'var(--accent-ink, var(--accent, var(--border)))' }}>
    {t('settings.amadeusPlugins.devBadge')}
  </span>
)

/** 依赖应用区:探测 → 已连接/未检测到;一键安装(宿主白名单命令,envRun 执行) → 装完自动复测。 */
const CompanionApp: React.FC<{ appId: string }> = ({ appId }) => {
  const { t } = useI18n()
  const app = KNOWN_APPS[appId]
  const [state, setState] = useState<'probing' | 'ok' | 'missing' | 'installing' | 'failed'>('probing')
  const [info, setInfo] = useState('') // ok=版本;installing=输出尾行

  const rawProbe = async (): Promise<boolean> => {
    try {
      const r = await fetch(app.probeUrl, { signal: AbortSignal.timeout(3000) })
      const j = (await r.json().catch(() => null)) as { version?: string } | null
      setInfo(String(j?.version || ''))
      return true
    } catch {
      return false
    }
  }
  const probe = async (): Promise<void> => {
    setState('probing')
    setState((await rawProbe()) ? 'ok' : 'missing')
  }
  useEffect(() => { void probe() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const install = async (): Promise<void> => {
    const tangu = window.tangu
    const req = await tangu?.requestKnownAppInstall?.(appId).catch(() => null)
    if (!req || !tangu?.envRun) { window.open(app.homepage); return } // 无一键命令/无桥形态 → 官网
    setState('installing'); setInfo('')
    const off = tangu.onEnvOutput?.((ev) => {
      if (ev.installId === req.installId) setInfo(ev.line.trim().slice(-160))
    })
    try {
      const r = await tangu.envRun(req.installId)
      if (r.exitCode === 0) {
        // 装完应用刚拉起,轮询几次给它启动时间
        for (let i = 0; i < 4; i++) {
          if (await rawProbe()) { setState('ok'); return }
          await new Promise((res) => setTimeout(res, 2000))
        }
      }
      setState('failed')
    } finally {
      off?.()
    }
  }

  const dot =
    state === 'ok' ? 'var(--green)' : state === 'failed' ? 'var(--danger)' : state === 'missing' ? 'var(--warning)' : 'var(--text-faint)'
  const statusText =
    state === 'ok' ? t('settings.amadeusPlugins.depConnected', { v: info || '—' })
    : state === 'installing' ? t('settings.amadeusPlugins.depInstalling')
    : state === 'failed' ? t('settings.amadeusPlugins.depFail')
    : state === 'probing' ? '…'
    : t('settings.amadeusPlugins.depMissing')

  return (
    <div className="plugin-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: dot, flexShrink: 0 }} />
        <b style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>{app.name}</b>
        <span style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>{statusText}</span>
      </div>
      {state === 'installing' && info && (
        <div style={{ fontSize: 'var(--ui-font-caption, 11px)', fontFamily: 'var(--font-mono, monospace)', color: 'var(--text-faint)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{info}</div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn ghost sm" disabled={state === 'probing' || state === 'installing'} onClick={() => void probe()}>
          {t('settings.amadeusPlugins.depCheck')}
        </button>
        {state !== 'ok' && (
          <button className="btn sm" disabled={state === 'installing' || state === 'probing'} onClick={() => void install()}>
            {t('settings.amadeusPlugins.depInstall')}
          </button>
        )}
        <button className="btn ghost sm" onClick={() => window.open(app.homepage)}>{t('settings.amadeusPlugins.depHomepage')}</button>
      </div>
    </div>
  )
}

/**
 * 使用说明:manifest onboarding 的 intro + steps,在详情页里**安静地**展示(折叠,不弹、不挂徽标)。
 * 2026-09-21 起弹窗 / 徽标 / Inbox 只留给带 requires 的「闸」;没有前置条件的那些卡里写的多是用法说明,
 * 它们不该伏击用户,但也不该丢 —— 有的只写在卡里(README 没有),有的是插件唯一的英文分步说明。
 */
const PluginGuide: React.FC<{ plugin: AmadeusPlugin }> = ({ plugin: p }) => {
  const { t, locale } = useI18n()
  const spec = localizedOnboarding(p.onboarding, locale)
  if (!spec?.intro && !spec?.steps?.length) return null
  return (
    <details className="plugin-guide" style={{ borderTop: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))', paddingTop: 12 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 'var(--ui-font-meta, 12px)', userSelect: 'none' }}>{t('plugin.onboarding.guideTitle')}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8 }}>
        {spec.intro && <div style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-faint)' }}>{spec.intro}</div>}
        {!!spec.steps?.length && (
          <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {spec.steps.map((st, i) => (
              <li key={i} style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>
                {st.title}
                {st.description && <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>{st.description}</div>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  )
}

/** 带主进程半身的内置包(Forsion Extend)的开关:那一半开窗前就装好、没法热卸,开关改的是**下次开机**装不装。
 *  读主进程的状态,不看渲染半身的 activeIds —— 本机 localStorage 里可能留着旧开关拨下的「关」,主进程半身其实在跑。 */
async function setBundleOn(p: AmadeusPlugin, on: boolean): Promise<void> {
  try {
    const was = !p.bundleOff
    const { restartPending } = await window.tangu!.setBundleEnabled!(p.id, on)
    usePluginStore.setState((s) => ({ plugins: s.plugins.map((x) => (x.id === p.id ? { ...x, bundleOff: !on, restartPending } : x)) }))
    // 匿名遥测 plugin_lifecycle(v3 补漏):locked 包的开 / 关只在这里报一次 —— 重启后它不在停用名单里,store 那边认不出「从关到开」
    if (was !== on) sendTelemetry('plugin_lifecycle', { ...telemetryPluginRef(p), action: on ? 'enable' : 'disable' })
    // 渲染半身跟着走:朝目标拨,别用 toggle(localStorage 里旧的「关」会让它反着来);上面报过了,这里不再报
    if (on) usePluginStore.getState().enable(p.id, { quiet: true })
    else usePluginStore.getState().disable(p.id, { quiet: true })
  } catch (e) {
    panelToast(ipcErrorText(e), true)
  }
}

const BundleSwitch: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { locale } = useI18n()
  const [busy, setBusy] = useState(false)
  const flip = async (on: boolean): Promise<void> => {
    setBusy(true)
    try { await setBundleOn(p, on) } finally { setBusy(false) }
  }
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <SettingsSwitch data-bundle-switch="" checked={!p.bundleOff} disabled={busy || !!p.blocked} label={pluginDisplayName(p, locale)} onChange={(on) => void flip(on)} />
    </span>
  )
}

/** 拨过 locked 包的开关、还没重启:就地给「立即重启」。 */
const RestartPending: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t } = useI18n()
  if (!p.restartPending) return null
  return (
    <div className="hint" data-restart-pending style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
      <span>{t('settings.amadeusPlugins.restartPending')}</span>
      {window.tangu?.relaunchApp && (
        <button type="button" className="btn sm" onClick={() => void window.tangu!.relaunchApp!()}>{t('settings.amadeusPlugins.restartNow')}</button>
      )}
    </div>
  )
}

/** 从卡片列表点进去的详情页开着时 = 它的「返回列表」,否则 null。移动设置(SettingsModal)在 Android 原生顶栏的返回 /
 *  系统返回上先退这一层,与 Web「返回列表」钮是同一个动作(此前直接回到设置首页,详情页还开在底下)。
 *  受控详情(左栏 `fplugin:<id>` 直达)不登记:它不是从列表进来的,返回照旧回设置首页。 */
export const pluginListDetailBack: { current: (() => void) | null } = { current: null }


/** 详情页「使用内部接口」那一段(2026-11-16+):两级的说明、桌面以外不给、作者没在这一版上验过。
 *  不列运行时取用了哪些模块:设置是独立窗口,这里的插件实例和主窗那份不是同一份,列出来会误导;静态清单看 check-plugin。 */
const InternalsDetail: React.FC<{ t: (k: string, vars?: Record<string, string | number>) => string; p: AmadeusPlugin }> = ({ t, p }) => {
  const raw = !!p.capabilities?.includes('internals-raw')
  return (
    <div data-plugin-internals-detail style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-light)' }}>
      {t(raw ? 'settings.amadeusPlugins.internalsRawHint' : 'settings.amadeusPlugins.internalsHint')}
      {!internalsAvailable() && <> {t('settings.amadeusPlugins.internalsDesktopOnly')}</>}
      {internalsAvailable() && internalsUnverified(p, APP_VERSION) && <> {t('settings.amadeusPlugins.internalsUnverified', { version: APP_VERSION.replace(/^(\d+\.\d+).*$/, '$1') })}</>}
    </div>
  )
}

/** 剪贴板的授权(electron/clipboard/service.ts):收回 = 当场停止记录,下次再问。 */
const ClipboardGrant: React.FC<{ t: (k: string) => string; p: AmadeusPlugin }> = ({ t, p }) => {
  const bridge = window.tangu?.pluginClipboard
  const [granted, setGranted] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void bridge?.status(p.id).then((s) => { if (live) setGranted(s?.supported ? s.granted : null) }).catch(() => {})
    return () => { live = false }
  }, [bridge, p.id])
  if (!bridge || granted === null) return null
  return (
    <div data-plugin-clipboard={granted ? 'allow' : 'unasked'} style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-light)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span>{t(granted ? 'settings.amadeusPlugins.clipboard.allowed' : 'settings.amadeusPlugins.clipboard.unasked')}</span>
      {granted && <button className="btn ghost sm" onClick={() => { void bridge.revoke(p.id).then((ok) => { if (ok) setGranted(false) }).catch(() => {}) }}>{t('settings.amadeusPlugins.desktopWindow.revoke')}</button>}
    </div>
  )
}

/** 用户逐个答过的网站(electron/pluginSites/)。收回当场生效;这里只能收回或清掉旧答案,不能替用户允许。 */
const SiteGrants: React.FC<{ t: T; p: AmadeusPlugin }> = ({ t, p }) => {
  const bridge = hostSites()
  const [sites, setSites] = useState<SiteRecord[] | 'unreadable' | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!bridge) return
    let live = true
    const read = (): void => { void bridge.list(p.id).then((r) => { if (live) setSites(r.ok ? r.value : 'unreadable') }).catch(() => { if (live) setSites('unreadable') }) }
    read()
    const off = watchSites((id) => { if (id === p.id) read() })
    return () => { live = false; off() }
  }, [bridge, p.id])
  if (!bridge || sites === null) return null
  const change = (s: SiteRecord): void => {
    void bridge[s.state === 'allowed' ? 'revoke' : 'forget'](p.id, s.host).then((r) => setFailed(!r.ok)).catch(() => setFailed(true))
  }
  return (
    <div data-plugin-sites className="plugin-sites">
      <span>{t(sites === 'unreadable' ? 'settings.amadeusPlugins.sites.unreadable' : 'settings.amadeusPlugins.sites')}</span>
      {Array.isArray(sites) && sites.map((s) => (
        <div key={s.host} className="plugin-site" data-plugin-site={s.host} data-state={s.state}>
          <span className="plugin-site-host">{s.host}</span>
          {(s.state === 'refused' || s.videos) && <span className="plugin-site-note">{t(s.state === 'refused' ? 'settings.amadeusPlugins.sites.refused' : 'settings.amadeusPlugins.sites.videos')}</span>}
          <button className="btn ghost sm" aria-label={`${t(s.state === 'allowed' ? 'settings.amadeusPlugins.desktopWindow.revoke' : 'settings.amadeusPlugins.desktopWindow.reset')} ${s.host}`} onClick={() => change(s)}>{t(s.state === 'allowed' ? 'settings.amadeusPlugins.desktopWindow.revoke' : 'settings.amadeusPlugins.desktopWindow.reset')}</button>
        </div>
      ))}
      {failed && <span role="alert">{t('settings.amadeusPlugins.sites.failed')}</span>}
    </div>
  )
}

/** 桌面小窗的授权(2026-11-26):问过的答案 + 收回 / 下次再问。只在有主进程那座桥的桌面端出;收回 = 关掉它所有的小窗、下次再问。 */
const DesktopWindowGrant: React.FC<{ t: (k: string) => string; p: AmadeusPlugin }> = ({ t, p }) => {
  const bridge = window.tangu?.desktopWindow
  const [grant, setGrant] = useState<'allow' | 'deny' | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    void bridge?.grant(p.id).then((g) => { if (live) setGrant(g) }).catch(() => { if (live) setGrant(undefined) })
    return () => { live = false }
  }, [bridge, p.id])
  if (!bridge || grant === undefined) return null
  const reset = async (): Promise<void> => { if (await bridge.revoke(p.id).catch(() => false)) setGrant(null) }
  return (
    <div data-plugin-desktop-window={grant ?? 'unasked'} style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-light)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span>{t(grant === 'allow' ? 'settings.amadeusPlugins.desktopWindow.allowed' : grant === 'deny' ? 'settings.amadeusPlugins.desktopWindow.denied' : 'settings.amadeusPlugins.desktopWindow.unasked')}</span>
      {grant && <button className="btn ghost sm" onClick={() => void reset()}>{t(grant === 'allow' ? 'settings.amadeusPlugins.desktopWindow.revoke' : 'settings.amadeusPlugins.desktopWindow.reset')}</button>}
    </div>
  )
}

/** 列表卡上那行注记:这份商店安装取代了同一个包的旧普通目录(已停用)。灰字 + 信息图标,不是警告 —— 旧副本已经不跑了。 */
const SupersededNote: React.FC<{ p: AmadeusPlugin; t: T }> = ({ p, t }) => {
  if (!p.supersedes) return null
  return (
    <div className="plugin-card-note" data-plugin-superseded-note={p.supersedes.dir}>
      <Info size={12} strokeWidth={2} aria-hidden />
      <span>{t(window.tangu?.mobile ? 'settings.amadeusPlugins.superseded.noteMobile' : 'settings.amadeusPlugins.superseded.note', { version: p.supersedes.version })}</span>
    </div>
  )
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/** 详情页「旧的本地安装」一节(方案 B):是哪一份、为什么停用、哪些数据没带过来,给「在访达中显示」和「移到回收站」。
 *  样式同详情页其他「左说明、右按钮」的卡;设备页(Unit)只说明不给按钮,手机没有回收站 → 「删除旧副本」+ 系统确认。 */
const SupersededSection: React.FC<{ p: AmadeusPlugin }> = ({ p }) => {
  const { t, locale } = useI18n()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const old = p.supersedes
  if (!old) return null
  const mobile = !!window.tangu?.mobile
  const remote = !!window.tangu?.unitPage
  const hasTrash = typeof amadeus?.trashRestore === 'function'
  const folder = supersededVaultFolder(p) // 和商店那份同一个文件夹时不算它的(那是正在用的数据)
  const name = pluginDisplayName(p, locale)
  const canReveal = !remote && !mobile && canOpenPluginsFolder() && canRevealInFileManager()
  const canRemove = !remote && !!amadeus?.uninstallPlugin
  const run = (opts: { keepSettings: boolean; moveVault: boolean }): void => {
    setBusy(true)
    void cleanupSupersededCopy(p, name, opts).finally(() => setBusy(false))
  }
  const remove = (): void => {
    if (hasTrash) { setAsking(true); return }
    // 没有回收站(手机):删了就回不来,先问一句;它的设置(plugins-data)本来就不随卸载删
    if (window.confirm(t('settings.amadeusPlugins.superseded.deleteConfirm'))) run({ keepSettings: true, moveVault: false })
  }
  return (
    <>
      <div className="hint">{t(mobile ? 'settings.amadeusPlugins.superseded.headMobile' : 'settings.amadeusPlugins.superseded.head')}</div>
      <div className="plugin-card" data-plugin-superseded={old.dir} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <div style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>{t('settings.amadeusPlugins.superseded.title', { version: old.version })}</div>
            <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', marginTop: 2, lineHeight: 1.5 }}>
              {mobile ? t('settings.amadeusPlugins.superseded.subMobile')
                : folder ? t('settings.amadeusPlugins.superseded.sub', { folder })
                  : t('settings.amadeusPlugins.superseded.subNoFolder')}
            </div>
          </div>
          {canReveal && (
            <button className="btn ghost sm" data-plugin-superseded-reveal onClick={() => void amadeus.openPluginsFolder(old.dir)}>
              {t(IS_MAC ? 'settings.amadeusPlugins.superseded.reveal' : 'settings.amadeusPlugins.superseded.revealWin')}
            </button>
          )}
          {canRemove && (
            <button className="btn ghost sm" data-plugin-superseded-remove disabled={busy} onClick={remove}>
              {t(hasTrash ? 'settings.amadeusPlugins.superseded.trash' : 'settings.amadeusPlugins.superseded.delete')}
            </button>
          )}
        </div>
      </div>
      {asking && <SupersededCleanupDialog name={name} version={old.version} storeVersion={p.version} vaultFolder={folder}
        onConfirm={run} onClose={() => setAsking(false)} />}
    </>
  )
}

/** 插件数据文件夹的占用(ctx.storage,2026-11-26)。桥缺位(网页 / 分享页 / 旧壳)→ null;读不出来也当 null(只是展示)。 */
function useStorageUsage(pluginId: string): [PluginStorageUsage | null, (u: PluginStorageUsage | null) => void] {
  const [usage, setUsage] = useState<PluginStorageUsage | null>(null)
  useEffect(() => {
    let live = true
    if (pluginId === FORSION_BASE_ID || !amadeus?.pluginStorage || window.tangu?.unitPage) return
    void dataFor(amadeus).pluginStorage!({ id: pluginId, op: 'usage' })
      .then((u) => { if (live) setUsage(u as PluginStorageUsage) })
      .catch(() => { if (live) setUsage(null) })
    return () => { live = false }
  }, [pluginId])
  return [usage, setUsage]
}

/** 详情页「数据」一节(插件数据目录方案 A):插件自己的数据(占用、在访达中显示、清空缓存)+ 智库里的工作文件夹(文件数、
 *  在访达中显示)。两行都只看和打开,不删用户东西;清空缓存只清各层 cache/。手机只显示占用;网页 / 设备页不显示。 */
const PluginDataSection: React.FC<{ p: AmadeusPlugin; usage: PluginStorageUsage | null; setUsage: (u: PluginStorageUsage | null) => void }> = ({ p, usage, setUsage }) => {
  const { t, locale } = useI18n()
  const [files, setFiles] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const mobile = !!window.tangu?.mobile
  const remote = !!window.tangu?.unitPage
  const folder = remote ? null : pluginVaultFolder(p.id, p.name)
  useEffect(() => {
    let live = true
    if (!folder) { setFiles(null); return }
    const inFolder = (x: string): boolean => x.replace(/\\/g, '/').startsWith(`${folder}/`)
    void Promise.all([amadeus.listPages().catch(() => [] as string[]), amadeus.listFiles().catch(() => [] as string[])])
      .then(([pages, other]) => { if (live) setFiles(pages.filter(inFolder).length + other.filter(inFolder).length) })
    return () => { live = false }
  }, [folder])
  if (remote || !amadeus?.pluginStorage) return null
  const hasData = !!usage && usage.bytes > 0
  if (!hasData && !folder) return null
  const canReveal = !mobile && canRevealInFileManager()
  const revealLabel = t(IS_MAC ? 'settings.amadeusPlugins.superseded.reveal' : 'settings.amadeusPlugins.superseded.revealWin')
  const clearCache = (): void => {
    setBusy(true)
    void dataFor(amadeus).pluginStorage!({ id: p.id, op: 'clearCache' })
      .then((u) => { setUsage(u as PluginStorageUsage); panelToast(t('settings.amadeusPlugins.data.cleared', { name: pluginDisplayName(p, locale) })) })
      .catch((e) => panelToast(ipcErrorText(e), true))
      .finally(() => setBusy(false))
  }
  const row = (title: string, sub: string, buttons: React.ReactNode, attr: Record<string, string>) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }} {...attr}>
      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
        <div style={{ fontSize: 'var(--ui-font-meta, 12px)' }}>{title}</div>
        <div style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)', marginTop: 2, lineHeight: 1.5 }}>{sub}</div>
      </div>
      {buttons}
    </div>
  )
  return (
    <>
      <div className="hint">{t('settings.amadeusPlugins.data.head')}</div>
      <div className="plugin-card" data-plugin-data={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {hasData && row(
          t('settings.amadeusPlugins.data.title', { size: fmtBytes(usage!.bytes) }),
          t(mobile ? 'settings.amadeusPlugins.data.subMobile' : 'settings.amadeusPlugins.data.sub'),
          <>
            {canReveal && <button className="btn ghost sm" data-plugin-data-reveal onClick={() => void dataFor(amadeus).pluginStorage!({ id: p.id, op: 'reveal' }).catch(() => {})}>{revealLabel}</button>}
            {!mobile && usage!.cacheBytes > 0 && <button className="btn ghost sm" data-plugin-data-clear disabled={busy} onClick={clearCache}>{t('settings.amadeusPlugins.data.clearCache', { size: fmtBytes(usage!.cacheBytes) })}</button>}
          </>,
          { 'data-plugin-data-row': 'storage' },
        )}
        {hasData && folder && <div style={{ borderTop: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))' }} />}
        {folder && row(
          t('settings.amadeusPlugins.data.vaultTitle', { folder, n: files === null ? '…' : String(files) }),
          t('settings.amadeusPlugins.data.vaultSub'),
          canReveal ? <button className="btn ghost sm" data-plugin-data-vault-reveal onClick={() => void amadeus.revealInFileManager(folder).catch(() => {})}>{revealLabel}</button> : null,
          { 'data-plugin-data-row': 'vault' },
        )}
      </div>
    </>
  )
}

const PluginDetail: React.FC<{
  plugin: AmadeusPlugin
  grantAccount?: string | null
  onBack: () => void
  /** 从卡片列表点进来的(非受控):原生顶栏在场时 Web「返回列表」钮让位给顶栏的返回(base.css 按这个标记藏)。 */
  fromList?: boolean
  cfg?: TanguDesktopConfig | null
  onEngineReload?: () => void
  enginePlugins?: PluginInfo[] | null
  onOpenSettings?: (id: string) => void
}> = ({ plugin: p, grantAccount, onBack, fromList, cfg, onEngineReload, enginePlugins, onOpenSettings }) => {
  const { t, locale } = useI18n()
  const activeIds = usePluginStore((s) => s.activeIds)
  const commands = addonCommandRows(usePluginStore((s) => s.commands).filter((o) => o.pluginId === p.id)) // 拓展改了标题 / 隐藏的命令这里也跟着(插件拓展;关着原样)
  // 设置只住一处(方案 P4,2026-11-18):插件的设置页在「设置 › 插件设置」,详情页只给一颗「设置」直达,不再画第二份。
  // 判据与左栏同一条(在跑看它注册了什么,关着看以前见过没有),挂进「Forsion 云端」的面板不算。
  const hasSettings = usePluginStore((s) => forsionPluginHasSettings(p.id, s.activeIds.includes(p.id),
    new Set(pluginsWithSettingsPanel([p], s.activeIds, s.settings, s.settingsViews, s.settingsPages).map((x) => x.id)), readKnownPluginSettings()))
    || (!!p.automations && automationHost()) // 只带随包自动化模板的插件:设置页里有「自动化」组
  usePluginOnboarding((s) => s.version) // 实测结果一变,徽标即时跟上
  const on = activeIds.includes(p.id)
  // 进详情页实测一次本地两类(设置 / 授权):徽标以「此刻」为准,不以上次打开设置页时为准。
  useEffect(() => { if (on && isGate(p)) void usePluginOnboarding.getState().evaluate(p.id) }, [p, on])
  const dep = p.requiresApp && KNOWN_APPS[p.requiresApp] ? p.requiresApp : null
  const toggleHere = (): void => flipPlugin(p, t, locale, () => cascadeAfterToggle(p, onEngineReload))
  // 卸载走统一确认框(components/UninstallDialog,10-28 手动卸载规范):插件文件与设置进回收站(可勾「保留设置」),
  // 库里的工作文件夹缺省留着(可勾「一并移到回收站」);删完 6 秒内可撤销。
  const [askUninstall, setAskUninstall] = useState(false)
  const [storageUsage, setStorageUsage] = useStorageUsage(p.id)
  // 叠在它上面的适配拓展(第 2 期第 5 步):确认框里列出各自去留,跟着进回收站的那几个交给卸载那一半
  const adapterPlan = askUninstall ? adapterUninstallPlan(p, usePluginStore.getState().plugins) : []
  const uninstall = (opts: { keepSettings: boolean; moveVault: boolean; keepOld: boolean; reason?: string }): Promise<boolean> =>
    uninstallForsionPlugin(p, pluginDisplayName(p, locale), { ...opts, adapters: adapterPlan.filter((x) => x.goes).map((x) => x.addon.id) }, { engine: !!cfg, onGone: onBack, onEngineReload })

  /** 撤下开发副本:关掉产物的 devLoad 开关,再只重载这一个 id —— 有安装版的话它会在同一拍回来。
   *  刻意不走 amadeus.uninstallPlugin:开发副本在用户自己的项目目录里,宿主绝不去删它。 */
  const unloadDev = async (): Promise<void> => {
    if (!p.devProductId) return
    try {
      await window.tangu?.productsUpdate?.(p.devProductId, { devLoad: false })
    } catch (e: any) {
      panelToast(t('settings.amadeusPlugins.devUnloadFailed', { error: ipcErrorText(e) }), true) // 设置是独立浮窗:全局 toast 在这里蒸发,走面板提示条
      return
    }
    onBack()
    await usePluginStore.getState().reloadOne(p.id)
    void loadUserSpaces()
    panelToast(t('settings.amadeusPlugins.devUnloaded', { name: pluginDisplayName(p, locale) }))
  }

  const backRow = (
    <div data-plugin-back-row={fromList ? 'list' : undefined}>
      <button className="btn ghost sm" data-plugin-back onClick={onBack} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
        <ArrowLeft size={13} /> {t('settings.amadeusPlugins.back')}
      </button>
    </div>
  )
  const addonSection = (
    <PluginAddonsSection base={p} grantAccount={grantAccount} blockedLabel={(a) => blockedLabel(t, a)}
      renderSwitch={(a) => <PluginEnableSwitch p={a} onEngineReload={onEngineReload} />} />
  )
  if (p.id === FORSION_BASE_ID) return (
    <div data-plugin-detail={p.id} data-forsion-protected="" className="plugin-management">
      {backRow}
      <strong className="plugin-display-name">{t('addon.builtin.title')}</strong>
      <PluginAddonsNotice base={p} />
      {addonSection}
    </div>
  )
  return (
    <div data-plugin-detail={p.id} data-forsion-protected={isForsionAddon(p) ? '' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {backRow}
      <PluginAddonsNotice base={p} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <PluginLogo url={p.iconUrl} size={52} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <b className="plugin-display-name" style={{ fontSize: 'var(--ui-font-heading, 14px)' }}>{isCorePlugin(p) && p.id === 'forsion-extend' ? 'Forsion Extend' : pluginDisplayName(p, locale)}</b>
            <span style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>v{p.version}</span>
            <span style={badge}>{isCorePlugin(p) ? t('plugins.core.title') : p.builtin || p.preinstalled ? t('settings.amadeusPlugins.builtin') : p.agent ? t('settings.amadeusPlugins.agentOwned', { agent: p.agent }) : forsionPluginSource(p) === 'store' ? t('plugsettings.source.store') : t('settings.amadeusPlugins.external')}</span>
            {p.dev && <DevBadge t={t} />}
            <InternalsBadge t={t} p={p} />
            {p.blocked && (
              <span style={blockedBadge}>{blockedLabel(t, p)}</span>
            )}
            {needsOnboarding(p) && (
              <span data-onboarding-badge style={{ ...badge, color: 'var(--warning)', borderColor: 'var(--warning)' }}>{t('plugin.onboarding.badge')}</span>
            )}
            <RunBadge p={p} />
            <PluginAddonHeldBadge p={p} />
            <BundleChips p={p} />
          </div>
          {pluginDisplayDescription(p, locale) && <div style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-faint)', marginTop: 3 }}>{pluginDisplayDescription(p, locale)}</div>}
        </div>
        {/* 只有带 requires 的才是「闸」;没有前置条件的 onboarding 只是使用说明,在下面安静地展示,不给这个按钮。 */}
        {isGate(p) && on && (
          <button className="btn ghost sm" data-onboarding-run onClick={() => usePluginOnboarding.getState().open(p.id)}>{t('plugin.onboarding.run')}</button>
        )}
        {onOpenSettings && hasSettings && (
          <button className="btn ghost sm" data-plugin-open-settings onClick={() => onOpenSettings(p.id)}>{t('settings.amadeusPlugins.settings')}</button>
        )}
        {/* 设备页 uninstallPlugin 是 notSupported 桩(truthy)——按标志再挡一道,免得按钮点了才报不支持 */}
        {/* 随 App 播种的(preinstalled)同样不给卸载:删了下次启动会种回来,想不用就关开关 */}
        {/* agent 自建 Space 同样不给卸载:那是 agent 目录里的活文件,想不用就关开关 */}
        {/* 开发副本走「撤下」而不是「卸载」:文件是用户自己项目里的源码,宿主一个字节都不删 */}
        {p.dev ? (
          // 没有 productsUpdate 桥(旧壳 / 设备页)就别给按钮:await undefined 会一路走到「已撤下」的提示,
          // 而其实什么都没做 —— 谎报成功比没有按钮糟得多。
          !!p.devProductId && !!window.tangu?.productsUpdate && !window.tangu?.unitPage && (
            <button className="btn ghost sm" onClick={() => void unloadDev()}>{t('settings.amadeusPlugins.devUnload')}</button>
          )
        ) : !p.builtin && !p.preinstalled && !p.agent && !!amadeus?.uninstallPlugin && !window.tangu?.unitPage && (
          <button className="btn ghost sm" data-plugin-uninstall style={{ color: 'var(--danger, #c0392b)' }} onClick={() => setAskUninstall(true)}>
            {t('settings.amadeusPlugins.uninstall')}
          </button>
        )}
        {askUninstall && <PluginUninstallDialog
          name={pluginDisplayName(p, locale)}
          adapters={adapterPlan.map((x) => ({ name: pluginDisplayName(x.addon, locale), goes: x.goes, ...(x.other ? { other: pluginDisplayName(x.other, locale) } : {}) }))}
          warning={runningDependents(p.id).length ? t('settings.amadeusPlugins.uninstallDependents', { name: pluginDisplayName(p, locale), list: runningDependents(p.id).map((x) => pluginDisplayName(x, locale)).join(t('common.listSep')) }) : undefined}
          vaultFolder={pluginVaultFolder(p.id, p.name)}
          cloudData={pluginDataSyncOn(p)}
          // 手机卸载不动插件数据文件夹,别说它进回收站;桌面在量出大小之前(或量失败)也照样说「与数据」
          dataBytes={window.tangu?.mobile || !amadeus?.pluginStorage || window.tangu?.unitPage ? undefined : storageUsage ? storageUsage.bytes : null}
          skills={p.bundle?.skills.length ?? 0}
          tools={p.addonEngineHalf ? p.bundle?.enginePlugins ?? [] : []}
          agents={p.bundle?.agents ?? []}
          superseded={p.supersedes}
          onConfirm={(opts) => void uninstall(opts)}
          onClose={() => setAskUninstall(false)} />}
        {/* 带主进程半身的内置包(Forsion Extend):开关管下次开机装不装那一半;没有这座桥(设备页 / 旧壳)就不给开关 */}
        {p.locked
          ? window.tangu?.setBundleEnabled && <BundleSwitch p={p} />
          : <PluginSwitch p={p} onFlip={toggleHere} />}
      </div>
      {!p.builtin && !p.agent && !p.dev && !window.tangu?.unitPage && window.amadeus?.inspectLocalPlugins &&
        <LocalPluginCheck key={p.id} slug={p.dir ?? p.id} store={forsionPluginSource(p) === 'store'} />}
      {!p.dev && !p.builtin && !p.preinstalled && !p.locked && !p.agent && (
        <LocalPluginVersions type="amadeus-plugin" pluginId={p.id} name={pluginDisplayName(p, locale)} say={panelToast}
          onRolledBack={async (res) => ({ restart: (await afterMarketInstall('amadeus-plugin', res, true, panelToast)).restart })} />
      )}
      {p.locked && !!window.tangu?.setBundleEnabled && (
        <div className="hint">
          {t('settings.amadeusPlugins.lockedHint')}
          <RestartPending p={p} />
        </div>
      )}
      {!!p.capabilities?.length && (
        <div data-plugin-caps style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-light)' }}>
          {t('settings.amadeusPlugins.caps', { list: capabilityLabels(p.capabilities, t).join(t('common.listSep')) })}
        </div>
      )}
      {p.capabilities?.includes('internals') && <InternalsDetail t={t} p={p} />}
      {p.capabilities?.includes('desktopWindow') && <DesktopWindowGrant t={t} p={p} />}
      {p.capabilities?.includes('clipboard') && <ClipboardGrant t={t} p={p} />}
      {!!p.network?.length && (
        <div data-plugin-network style={{ fontSize: 'var(--ui-font-meta, 12px)', color: 'var(--text-light)', overflowWrap: 'anywhere' }}>
          {t('settings.amadeusPlugins.network', { domains: p.network.join(t('common.listSep')) })}
        </div>
      )}
      {p.userSites && <SiteGrants t={t} p={p} />}
      {/* 开发态说明:它**不是**隔离沙箱,用户有权在启用它之前知道这件事 */}
      {p.dev && (
        <div className="plugin-card" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--ui-font-meta, 12px)' }}>
          <div>{t('settings.amadeusPlugins.devHint')}</div>
          {p.devRoot && <div style={{ color: 'var(--text-faint)', fontSize: 'var(--ui-font-caption, 11px)' }}>{t('settings.amadeusPlugins.devProject', { path: p.devRoot })}</div>}
          {p.shadowsInstalled && <div style={{ color: 'var(--warning)', fontSize: 'var(--ui-font-caption, 11px)' }}>{t('settings.amadeusPlugins.devShadows')}</div>}
        </div>
      )}
      {/* 原插件页列出其拓展，拓展详情页显示其原插件。 */}
      <PluginAddonOf addon={p} />
      {addonSection}
      <SupersededSection p={p} />
      {p.bundle && (
        <>
          <div className="hint">{t('settings.amadeusPlugins.bundleTitle')}</div>
          <div className="plugin-card" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--ui-font-meta, 12px)' }}>
            {p.bundle.enginePlugins.length > 0 && <div>{t('settings.amadeusPlugins.bundleEngineList', { list: p.bundle.enginePlugins.join(', ') })}</div>}
            {p.bundle.agents.length > 0 && <div>{t('settings.amadeusPlugins.bundleAgentsList', { list: p.bundle.agents.join(', ') })}</div>}
            {p.bundle.skills.length > 0 && <div>{t('settings.amadeusPlugins.bundleSkillsList', { list: p.bundle.skills.join(', ') })}</div>}
            {p.bundle.spaces.length > 0 && <div>{t('settings.amadeusPlugins.bundleSpacesList', { list: p.bundle.spaces.join(', ') })}</div>}
            <div style={{ color: 'var(--text-faint)', fontSize: 'var(--ui-font-caption, 11px)' }}>{t('settings.amadeusPlugins.bundleHint')}</div>
          </div>
        </>
      )}
      <HostAccess p={p} />
      <HiddenSpaces p={p} />
      <RequiredPlugins p={p} />
      {dep && (
        <>
          <div className="hint">{t('settings.amadeusPlugins.dep')}</div>
          <CompanionApp appId={dep} />
        </>
      )}
      {/* 命令跑在调用它的渲染进程里:设置在 Electron 下是独立浮窗,在这里点「统计字数」数的是浮窗的(空)当前页,
          结果吐司也只有主窗渲染 → 点了什么都看不见。卫星窗里不给这排按钮,命令照旧在主窗 ⌘K 里;web 仍同窗,保留。 */}
      {commands.length > 0 && windowKind() === 'main' && (
        <>
          <div className="hint">{t('settings.amadeusPlugins.commands')}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {commands.map((o) => (
              <button key={o.item.id} className="btn ghost sm" onClick={() => { try { o.item.run() } catch (e) { console.error(`[plugin] command "${o.item.id}" failed`, e) } }}>
                {typeof o.item.title === 'function' ? o.item.title() : o.item.title}
              </button>
            ))}
          </div>
        </>
      )}
      <PluginDataSection p={p} usage={storageUsage} setUsage={setStorageUsage} />
      <PluginSyncRow p={p} />
      <PluginGuide plugin={p} />
      {on && <PluginFootprint p={p} />}
      {/* README / 更新日志:必须套 .md-body —— 裸 <Markdown> 吃的是浏览器默认样式(h1 2em、1em 段距),
          和设置页其余部分的行距对不上,观感就是「排版很乱」。同一个类也管着关于页的更新日志。 */}
      {p.readme && (
        <div className="md-body" style={{ borderTop: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))', paddingTop: 12 }}>
          <Markdown content={p.readme} />
        </div>
      )}
      {p.changelog && (
        <details style={{ borderTop: 'var(--border-width) solid var(--overlay-medium, rgba(127,127,127,.12))', paddingTop: 12 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 'var(--ui-font-meta, 12px)', userSelect: 'none' }}>{t('settings.amadeusPlugins.changelog')}</summary>
          <div className="md-body" style={{ paddingTop: 8 }}><Markdown content={p.changelog} /></div>
        </details>
      )}
    </div>
  )
}

export const AmadeusPluginsTab: React.FC<{
  /** 引擎连接配置:捆绑包启停级联内嵌引擎插件用(缺省 = 不级联,仅本地启停)。 */
  cfg?: TanguDesktopConfig | null
  grantAccount?: string | null
  section?: 'core' | 'installed'
  /** 级联改动引擎插件启用态后刷新引擎插件清单(SettingsModal 的 reloadPlugins)。 */
  onEngineReload?: () => void
  /** 引擎插件清单(SettingsModal 下传):级联时识别首方内置同 id,绝不去动它们。 */
  enginePlugins?: PluginInfo[] | null
  /** 受控详情面:左栏 `fplugin:<id>` 一级项直接落到该插件的设置页,不经卡片列表。
   *  id 与返回去处**必须成对**给 —— 拆成两个可选 prop 会出现「给了 id 没给 onBack、返回点不动」
   *  的半瘫状态(codex 评审 2026-08-21)。 */
  controlledDetail?: { id: string; onBack: () => void }
  /** 详情页的「设置」直达(插件有设置时才出):落到它在「设置 › 插件设置」里的那一页。不给 = 不出这颗按钮。 */
  onOpenSettings?: (id: string) => void
}> = ({ cfg, grantAccount, onEngineReload, enginePlugins, controlledDetail, onOpenSettings, section = 'installed' }) => {
  const { t, locale } = useI18n()
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const openFolder = usePluginStore((s) => s.openPluginsFolder)
  const scaffold = usePluginStore((s) => s.scaffoldSample)
  usePluginOnboarding((s) => s.version) // 「待引导」徽标随实测结果即时变化
  const spaces = useSpaceStore((s) => s.spaces)
  const [detail, setDetail] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => { setDetail(null); setQuery('') }, [section])
  // 列表里的「待引导」徽标以此刻实测为准:只测本地两类,不跑插件的 check(可能打远端)。
  useEffect(() => {
    for (const p of plugins) if (activeIds.includes(p.id) && isGate(p)) void usePluginOnboarding.getState().evaluate(p.id)
  }, [plugins, activeIds])

  // 设置页可能先于 Amadeus Space 打开 → 兜底装载(幂等,installed 闸在 amadeusPlugins 内)。
  useEffect(() => { installAmadeusPlugins() }, [])

  // 受控 id 解析得到才赢;插件被卸载/禁用后落回卡片列表,且**列表点得动**(见 resolvePluginDetail)。
  const { plugin: detailPlugin, controlled } = resolvePluginDetail(plugins, controlledDetail?.id, detail)
  const listDetailOpen = !!detailPlugin && !controlled
  useEffect(() => {
    if (!listDetailOpen) return
    const back = (): void => setDetail(null)
    pluginListDetailBack.current = back
    return () => { if (pluginListDetailBack.current === back) pluginListDetailBack.current = null }
  }, [listDetailOpen])
  if (detailPlugin) {
    const back = controlled && controlledDetail ? controlledDetail.onBack : () => setDetail(null)
    return <PluginDetail plugin={detailPlugin} grantAccount={grantAccount} onBack={back} fromList={!controlled} cfg={cfg} onEngineReload={onEngineReload} enginePlugins={enginePlugins} onOpenSettings={onOpenSettings} />
  }

  // 核心独立一页；已安装页把编辑器扩展、宿主内置能力与开发操作折叠收纳。
  const managedFeatures = PRODUCT.nativeFeatures !== undefined
  const matches = (p: AmadeusPlugin): boolean => !query.trim() || `${pluginDisplayName(p, locale)} ${pluginDisplayDescription(p, locale)} ${p.id}`.toLowerCase().includes(query.trim().toLowerCase())
  const core = plugins.filter(isCorePlugin)
  const app = addonsEnabled() && plugins.some(isForsionAddon) ? plugins.find(p => p.builtin && p.id === FORSION_BASE_ID) : undefined
  const showApp = app && (matches(app) || t('addon.builtin.title').toLowerCase().includes(query.trim().toLowerCase()) || plugins.some(p => isForsionAddon(p) && matches(p)))
  const builtins = plugins.filter((p) => p.builtin && p.id !== FORSION_BASE_ID && !isCorePlugin(p) && matches(p))
  const externals = plugins.filter((p) => !p.builtin && !isCorePlugin(p) && matches(p))

  /** 没有 logo 的插件卡:核心插件用它在 Ribbon 里的图标,其余用它注册的第一个 Space 的图标,再没有才是拼图(走查续五 5.8)。 */
  const fallbackIcon = (p: AmadeusPlugin) => CORE_ICONS[p.id] ?? spaces.find((s) => pluginOfSpace(s.id) === p.id)?.icon

  /** 一张插件卡:内置区与外置区同款(区标题已说明归属,卡上不再重复挂「内置/外置」小标签)。 */
  const renderCard = (p: AmadeusPlugin): React.ReactNode => {
    const name = p === app ? t('addon.builtin.title') : isCorePlugin(p) && p.id === 'forsion-extend' ? 'Forsion Extend' : pluginDisplayName(p, locale)
    const description = p === app ? t('addon.builtin.card') : pluginDisplayDescription(p, locale)
    return (
      <div
        key={p.id}
        className={`plugin-card plugin-card--link${p.blocked ? ' plugin-card--blocked' : ''}`}
        data-plugin-id={p.id}
        data-forsion-protected={p === app || isForsionAddon(p) ? '' : undefined}
        role="button"
        tabIndex={0}
        aria-label={name}
        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setDetail(p.id) } }}
        onClick={() => setDetail(p.id)}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <PluginLogo url={p.iconUrl} icon={fallbackIcon(p)} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <b className="plugin-display-name" style={{ fontSize: 'var(--ui-font-body, 13px)' }}>{name}</b>
              <span style={{ fontSize: 'var(--ui-font-caption, 11px)', color: 'var(--text-faint)' }}>v{p.version}</span>
              {p.dev && <DevBadge t={t} />}
              <InternalsBadge t={t} p={p} />
              {p.blocked && (
                <span style={blockedBadge}>{blockedLabel(t, p)}</span>
              )}
              {needsOnboarding(p) && (
                <span data-onboarding-badge style={{ ...badge, color: 'var(--warning)', borderColor: 'var(--warning)' }}>{t('plugin.onboarding.badge')}</span>
              )}
              <RunBadge p={p} />
              <PluginAddonHeldBadge p={p} />
              <BundleChips p={p} />
            </div>
            {description && <div className="plugin-card-description">{isCorePlugin(p) ? t(CORE_DESCRIPTIONS[p.id] ?? 'plugins.core.computerUse') : description}</div>}
            <SupersededNote p={p} t={t} />
            <PluginAddonsCount p={p} />
            {p.locked && <RestartPending p={p} />}
          </div>
          <PluginEnableSwitch p={p} onEngineReload={onEngineReload} />
        </div>
      </div>
    )
  }

  if (section === 'core') return (
    <div className="plugin-management" data-plugin-section="core">
      <div className="hint">{t('plugins.core.hint')}</div>
      {!managedFeatures && hasNativeFeature('amadeus') && <div className="plugin-card plugin-core-native" data-plugin-id="amadeus-core">
        <PluginLogo icon={NotebookText} />
        <div className="plugin-core-native-copy"><strong>Amadeus</strong><div className="hint">{t('plugins.core.amadeus')}</div></div>
        <span className="hint">v{APP_VERSION} · {t('plugins.core.withApp')}</span>
      </div>}
      {!managedFeatures && PRODUCT.agentBackend && <div className="plugin-card plugin-core-native" data-plugin-id="tangu-core">
        <PluginLogo icon={Bot} />
        <div className="plugin-core-native-copy"><strong>Tangu</strong><div className="hint">{t('plugins.core.tangu')}</div></div>
        <EngineVersionHint />
      </div>}
      {core.map(renderCard)}
      <CorePluginUpdates controls />
      <NativeFeaturesSection />
    </div>
  )

  return (
    <div className="plugin-management" data-plugin-section="installed">
      <div className="hint">{t('plugins.installed.hint')}</div>
      <div className="plugin-management-toolbar">
        <input type="search" aria-label={t('plugins.search')} placeholder={t('plugins.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        {/* 没有插件文件夹的宿主(Android App)唯一的安装入口是市场:就地给一个,别让用户回去翻「⋯」菜单。 */}
        {!canOpenPluginsFolder() && !!window.tangu?.marketList && (
          <button className="btn ghost sm" data-plugins-open-market onClick={() => { useApp.getState().closeSettings(); useApp.getState().openMarket() }}>{t('settings.amadeusPlugins.openMarket')}</button>
        )}
      </div>
      {showApp && renderCard(app)}
      {externals.map(renderCard)}
      {!showApp && !externals.length && !builtins.length && <div className="hint">{t(query ? 'plugins.noResults' : managedFeatures ? 'settings.amadeusPlugins.unitEmpty' : 'settings.amadeusPlugins.empty')}</div>}
      {!!builtins.length && <details className="plugin-management-group" open={query ? true : undefined}>
        <summary>{t('plugins.editorExtensions')} · {builtins.length}</summary>
        {builtins.map(renderCard)}
      </details>}
      {!query && <FileOpenersPanel />}
      {!query && <details className="plugin-management-group">
        <summary>{t('plugins.bundledFeatures')}</summary>
        <BuiltinPluginsSection />
      </details>}
      <details className="plugin-management-group">
        <summary>{t('plugins.developer')}</summary>
        <div className="hint">{t(managedFeatures ? 'settings.amadeusPlugins.unitHint' : canOpenPluginsFolder() ? 'settings.amadeusPlugins.hint' : 'settings.amadeusPlugins.marketHint')}</div>
        <div className="plugin-management-toolbar" style={{ flexWrap: 'wrap' }}>
          {/* 设备页(unitPage):插件目录/脚手架都是对方机器上的 shell 行为 —— 藏。Android App(hostCaps.pluginsFolder=false):
              插件住在应用私有目录、只经市场装 —— 文件夹与脚手架两个按钮同样不给。 */}
          {!window.tangu?.unitPage && canOpenPluginsFolder() && <button className="btn ghost sm" onClick={() => openFolder()}>{t('settings.amadeusPlugins.openFolder')}</button>}
          <button className="btn ghost sm" onClick={() => void reloadPluginsAndAnnounce({ all: true }).then(({ fresh }) => { if (fresh.length) track('plugin.local'); return loadUserSpaces() })}>{t('settings.amadeusPlugins.reload')}</button>
          {!window.tangu?.unitPage && canOpenPluginsFolder() && <button className="btn ghost sm" onClick={() => void scaffold()}>{t('settings.amadeusPlugins.scaffold')}</button>}
        </div>
      </details>
    </div>
  )
}
