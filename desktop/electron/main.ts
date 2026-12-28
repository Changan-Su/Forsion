import './socketTos' // 排在最前,见该文件
import { confirmModes, requestModeReview } from './confirmModes'
import { openChatDirectory } from './chatDirectory'
import { inspectHostEntry, transferHostEntry, type HostTransfer } from './hostClipboard'
import { isDeepStrictEqual } from 'node:util'
import { skillsShHits, skillsShRef } from '../../tangu-agent/src/contracts/skillsSh'
import type { WindowDropPoint, WindowView } from '../shared/windowDrop'
import { applyMcpSnapshot, mergeMcpImport, parseMcpInput } from '../shared/mcpConfig'
import { assertMarketplaceRequirements } from '../shared/marketplace'
import { withMarketReview } from '../shared/marketReview'
import { pickRecoveryDestination } from './recoveryDestination'
import { createContentSyncHost } from './createContentSyncHost'
import { createLegacyHumanGate } from './legacyHumanGate'
/** 卡三 §7:旧的账号级内容同步跟不上 Human 库时的最低 Extend 版本闸(记录在 forsionHome;装载 Extend 时记下实际版本)。 */
const legacyHumanGate = createLegacyHumanGate(() => forsionHomeDir())
import { asrBackendFor } from './asrSelection'
import { qwenVoiceInputUrl, registerVoiceInputStream } from './voiceInputStream'
import { readVoiceCallMode, patchVoiceCallMode, type VoiceCallMode } from '../shared/voiceCallMode'
import { batchAsrChoice, voiceInputCloudUrl } from '../shared/voiceInputStream'
import { registerDictation } from './dictation'
import { installAmbientPalette } from './ambientPalette'
import { installPluginCapture } from './pluginCapture'
import { unitConfigFace } from './unitConfigFace'
import { registerStartupAppearance } from './startupAppearance'
import { createStartupTiming } from './startupTiming'
import { MCP_NAME_RESERVED, newReservedMcpNames } from '../shared/mcpNames'
import { createConnectorCatalog } from './connectorCatalog'
import { buildUnitScopeGuard, openUnitHostRegularFile, withVerifiedUnitPath } from './unitHostScope'
import { composeUnitRoots, createFileProjectRegistry, createUnitSessionRoots, registerPickedDirectory, seedGatedEngine, type LocalProjectRegistry, type UnitSessionRootsSource } from './unitLocalRoots'
import { normalizeHostSandboxConfig, type HostSandboxConfig } from '../shared/hostSandboxConfig'
import { startMiniPassThrough, readComputerUseForeground, topRightPosition } from './miniForeground'
import { createMiniResizeQueue } from './miniResizeQueue'
import { miniResizeShape } from './miniResizeShape'
import { createMiniResizeBacking, miniFrameCoversEdges } from './miniResizeBacking'
import { createMiniFreeResize, miniFreeResizeEnvelope, miniInitialResizeBacking } from './miniFreeResize'
import { showMiniResizeCover } from './miniResizeCover'
import { protectWindowsAudioClock } from './windowsAudioClock'
import { startMiniAutoPanel } from './miniAutoPanel'
import { WindowsCuLink } from './windowsCuLink'
import { createDesktopFloat } from './desktopFloat'
import { createPluginDesktopWindows, type PluginDesktopWindows } from './pluginDesktopWindows'
import { confirmDesktopWindow } from './pluginDesktopDialog'
import { createMacDriver } from './dictation/macDriver'
import { DESKTOP_WINDOW_CHANNELS } from '../shared/desktopWindow'
import { createComputerUsePip, createPipAgentRelay, PIP_AGENT_CHANNELS, PIP_MARGIN, PIP_WIDTH, type PipAgentHost } from './computerUsePip'
import { installLocalPluginZip, matchesLocalZip } from './localPluginZip'
import { createPluginSandbox, readSandboxManifest, sandboxSeedPlugins, type PluginSandboxUiSeed, type SandboxInstallResult } from './pluginSandbox'
import { copyPluginPackage, createPluginStage, StageError, STAGE_MESSAGES } from './pluginStage'
import { applyDeepChange, deepHostWindows, deepPages, installedDeepEvidence, type DeepWindow } from './addonDeepHost'
import { deepFailure, DeepReason, sameDeepPair, type DeepChange, type DeepCheckEvidence, type DeepPair } from '../shared/addonDeep'
import { createAddonSampleRunner } from './addonSamples'
import { requiredHookBaseline } from '../../tangu-agent/src/contracts/addonRebase'
import { createAddonRebase, createFolderLock, sanitizeRebaseRecords, type RebaseJob } from './addonRebase'
import { pluginHostIdentity } from './pluginHostIdentity'
import { HOST_IPC } from '../shared/pluginHostChannels'
import { notePress, takePress } from './shootPermit'
import { createAddonDataAccess, type AddonDataPatch } from './addonDataAccess'
import type { GrantOperations, AddonDataExpect } from '../shared/addonDataAccess'
import { getProduct } from './productsRegistry'
import { externalCreations } from './productTrust'
import { assertDevLoadsReadable, isDevLoaded, readDevLoads, revokeDevLoadsOf } from './devLoadStore'
import { checkSandboxAddonSource, checkSandboxAddonTarget } from './sandboxAddonInstall'
import { addonSampleAdapterFields } from './addonSamples'
import { checkAddonAbsorbedShared } from './addonAbsorbs'
import { parseStageCalendar, parseStageScript, startStageEngine } from './stageEngine'
import { sandboxSelf, startSandboxChild, sandboxForward, SANDBOX_SWITCHES } from './sandboxChild'
import { normalizeChatHandoff, type ChatHandoff } from '../shared/chatHandoff'
import { registerPluginClipboard } from './clipboard'
import { registerPluginFiles } from './pluginFiles'
import { findInstalledPlugin } from './pluginStage'
import { MINI_WINDOW_LIMIT, VOICE_CALL_VIEW, miniEntityKey, normalizeMiniOpenOptions, normalizeMiniSessionContext, type MiniSessionContext, type MiniOpenOptions, type MiniOpenResult, type MainPanelTarget } from '../shared/miniPanel'
import { miniSessionState, type MiniSessionEntry } from './miniSessionState'
import { normalizeFloatingPanelOpenOptions, normalizeMainAction, pointSuggestionRecipient, type FloatingPanelOpenOptions } from '../shared/floatingPanel'
import { normalizeUiAppearance, normalizeUiSync, UI_APPEARANCE_CHANNEL, UI_LOCALE_CHANNEL } from '../shared/uiSync'
/**
 * Tangu 桌面 GUI — Electron 主进程。
 * 负责:建窗 + 配置持久化(IPC)+ 托管内置 tangu-server(managed 模式,backendManager)。
 * agent 调用由 renderer 直连 HTTP/SSE(localhost),不经主进程代理。
 */
import { app, BaseWindow, BrowserWindow, MessageChannelMain, desktopCapturer, dialog, ipcMain, Menu, net, powerMonitor, powerSaveBlocker, screen, globalShortcut, session, shell, nativeImage, nativeTheme, Notification, systemPreferences, webContents } from 'electron'
import { basename, dirname, isAbsolute, join, relative, toNamespacedPath } from 'path'
import { pathToFileURL } from 'url'
import { readFile, writeFile, mkdir, readdir, stat, lstat, rename, cp, rm } from 'fs/promises'
import { writeHostTextFile } from './hostTextWrite'
import { createEditorQuitSave, OPEN_EDITORS, unloadWrite } from './editorQuitSave'
import { clearRecoveryNotice, createSerialQueue, lockedUpdateJson, readJsonRecovering, readRecoveryNotice, writePrivateJson } from './configWrite'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync, rmSync, watch as fsWatch } from 'fs'
import { ensureCliInstalled } from './cliInstall'
import { PRODUCT } from './product'
import { readSpaceIconDataUrl } from './spaceIcon'
import { bindDevTanguHome, bindFolderUnitWorkspace, forsionHomeDir, tanguDataDir, migrateForsionHome, migrateEngineData, migratePair, setDevMode, defaultWorkspaceDir as forsionWorkspaceDir } from './forsionHome'
import { moveToDesktopTrash } from './trashWriter'
import { privateHostReason } from './netGuard'
import { execFile, execFileSync, spawn } from 'child_process'
import { homedir, hostname, networkInterfaces, release as osRelease, tmpdir } from 'os'
import { randomUUID } from 'crypto'
import { createMuseControlHost } from './museControlHost'
import { BackendManager, bundledPythonBin, resolveBundledGit, resolveBundledNode, type BackendStatus, type EngineStopReason } from './backendManager'
import { applyProviderChange, createDeferredRestart } from './engineRestart'
import { registerBrowserPickIpc } from './browserPick'
import { createBrowserControl } from './browserControl'
import { registerPageThumbIpc } from './pageThumb'
import { CLIP_ORIGIN, browserControlCode, registerClipExtensionIpc, startClipVersionSync } from './clipExtension'
import { registerPlatformAccountsIpc } from './platformAccounts'
import { envWithFullPath, pathKeyOf, withBundledGit } from './envPath'
import { findGit } from './gitHistory'
import { downloadUrlFor, installCommandFor, requiredProgram } from './envInstall'
import { createKeepAwake } from './keepAwake'
import { createMcpLifecycle, startForsionMcp } from './mcpServer'
import { createHash, randomBytes } from 'node:crypto'
import { loadTanguCreds, readTanguCredsStrict, saveTanguCreds, assertTanguCredsWritable, forsionAccountId, loadAccountCloudSettings, saveAccountCloudSettings } from './forsionAuth'
import { createAccountCore } from './accountCore'
import { resolveEngineMode } from './engineMode'
import { importMcp, scanAll } from './discovery'
import { localProvidersFor, scanLocalProviders, type LocalProviderCandidate } from './discovery/providers'
import { checkForUpdates, downloadUpdate, getNewerUpdate, exitLockChanged, installUpdate, prepareInstall, canInstallUpdate, betaChannelOn, getUpdaterStatus, updateSourcePref, switchUpdateSource, sourcePrefChanged, openUpdateInstaller, onUpdaterPhase, channelChanged, pinDownloaded, unpinDownloaded, pinStillValid, installPinned, holdDownloadedWhile, downloadedUpdate, holdsUpdate } from './updater'
import { waitForNetwork } from './updaterUtil'
import type { CorePluginUpdate } from '../shared/corePlugins'
import { parseSourcePref } from '../shared/updateSource'
import { fetchWebsiteReleases } from './websiteReleases'
import { createIdleInstall, createRestartGuard, createShutdownLock, readRestartActivity, requestEngineHold } from './restartGuard'
import { createTray, MINI_ACCELERATOR, mergeTrayReports, refreshTrayMenu, sanitizeTraySessions, setTrayIndicator, setTraySessions, traySessions, trayLang } from './tray'
import { initMainLocale, mainLocale, mt, mtFor } from './mainI18n'
import { pickPluginFolder } from './pluginFolderPicker'
import { createQuitGuards } from './quitGuard'
import { closeDialogOptions, closeDialogPick, storedCloseAction, type CloseAction } from './closeAction'
import { createContentFlush } from './contentSyncFlush'
import { createRendererQuitGateUi, createSyncQuitGate } from './syncQuitGate'
import { createUiLocaleSync, UI_LOCALE_FILE } from './uiLocaleSync' // P1-KF:主进程文案跟渲染层的生效语言
import { createApprovalDelivery, engineFromBackend } from './approvalDelivery' // P1-K3
import { createAwayReminder, noticeClient } from './awayReminder'
import { createOsNotices } from './osNotices'
import { foreground } from './foregroundWin'
import { IN_FOREGROUND_CHANNEL, NOTICE_CLICK_CHANNEL, NOTICE_CLOSE_CHANNEL, SESSION_IN_FOCUS_CHANNEL, WAITING_PROMPT_CHANNEL, WAITING_PROMPT_LIST_CHANNEL } from '../shared/waitingPrompt'
import { APPROVAL_OPEN_CHANNEL } from '../shared/approvalOpen' // P1-K3
import './mainMessages' // P1-K5:登记 main.* 原生界面文案(配对框 / 崩溃框 / 下载通知 / 选择框标题)
import * as deviceSecrets from './deviceSecrets' // P1-K5:设备凭据(配对 / external token)进 safeStorage
import { createUnitRelay } from './unitRelay' // 桌面作为调用方:把会话建到账号下另一台电脑上
import './editContextMenu' // 编辑区系统右键菜单(评审 G4-08):导入即给每个应用窗口挂 context-menu,逻辑全在模块里
import { readThemesDir } from './themes'
import { migrateDiskSoft } from './themeMigrations'
import { registerXuanProtocol } from './xuanProtocol'
import { registerPluginAssetProtocol } from './pluginAssetProtocol'
import { registerPluginSites } from './pluginSites'
import { sourceBundles, builtinBundleSources, builtinPluginIds, bundleOff, bundleRestartPending, initBundleSwitches, lockedPluginIds, seedBuiltinBundles, seedOneBundle, setBundleOff } from './builtinPlugins'
import { createCorePluginUpdater, prefetchOnFirstBoot } from './corePluginUpdates'
import { createMarketPluginUpdater, type MarketUpdateItem } from './marketPluginUpdates'
import { createStoreSources, packageManifest, packageManifestId, type StoreSources } from './storeSources'
import { assertStoreInstallIdentity, removePluginInstallRecord, writePluginInstallRecord } from './pluginInstallRecord'
import { ADAPT_FILE, auditWarns, BUILTIN_SKILLS_SH, isSourceCardId } from '../shared/storeSources'
import { prepareSkillPackage, skillTreeHash } from './skillPackage'
import { createSourceSkillUpdater, isSkillStageOf } from './sourceSkillUpdates'
import { assertInternalsRawApproved } from './marketInternals'
import { compareMarketVersions } from '../shared/marketPluginUpdates'
import { BUILTIN_BUNDLES } from './builtinPlugins'
import { checkBuiltinUpdates, NPM_OFFICIAL, registryOrder } from './builtinUpdates'
import { checkEngineUpdate, setupEngineOverlay, ENGINE_PACKAGE, ENGINE_UPDATE_ID, type EngineOverlayHandle } from './engineUpdates'
import { createCoreTangu } from './coreTangu'
import { CloudServiceRoutes } from './cloudServiceRoutes'
import { canonicalCloud, fetchCloudRoute } from '../../tangu-agent/src/contracts/cloudServiceRoutes'
import { loadBuiltinDesktopEntries, type CloudHost } from './cloudHost'
import { appUpdateProps, coreUpdateProps, createStartupTracker, createTelemetryHost, crashFromError, engineExitProps, processGoneProps, storeUpdateTelemetry, telemetryPackaged, updateProps } from './telemetryHost'
import { npmDownloadCandidates, npmTarballToZip, type NpmInstallSnapshot } from './npmMarketInstall'
import { assertNewPluginFolder, assertStagedAddon, installMarketZip, writeStorePlugin, storeKeepBefore, assertKeptBefore, removeStaleCrossTypeCopy, checkMarketPackage, assertAddonInstallTarget, detectMarketType, MARKET_SUBDIR, MARKET_MANIFEST, isSafeSlug, readInstalledVersion, readInstalledPluginId, readUserPluginDirs, marketItemDir, downloadCandidates, downloadZip, packageIntegrityOf, GZIP_MAGIC, ZIP_MAGIC, type DownloadProgress } from './marketInstall'
import { servePathRoot, serveInlineHtml, stopCodePreview, setForsionPreviewHooks, transpileForServe, MIME } from './codePreview'
import { createCodeStudioProjectWatcher, createCodeStudioSnapshot, listCodeStudioSnapshots, restoreCodeStudioSnapshot } from './codeStudioProjects'
import { installPreviewPersistence, previewOriginFor, registerProductsIpc } from './productsIpc'
import { externalCreationFor } from './productTrust'
import { transcribeViaOpenAI, transcribeViaForsion, AUDIO_MIME_BY_EXT } from './asr'
import { transcribeWavInChunks } from './asrCloudChunks'
import { localModelReady, localModelSize, downloadLocalModel, removeLocalModel, transcribeLocal, localStreamDecoder } from './asrLocal'
import { computerUseLiveView, helperSocketPath, askHelper, ensureHelperRunning, HelperLink } from './computerUse'
import { createAppRefs } from './appRefs'
import { createAppRefHotkey, frontToAppRef, hotkeyToAccelerator, HOTKEY_GESTURES } from './appRefHotkey'
import { normalizeAppRef, type AppRef } from '../shared/appRefs'
import { focusWinWindowFromOwner, winAppIdOf, type WinRunOpts } from './appRefsWin'
import { createWinHotkeyActivation } from './appRefsWinHotkey'
import { appIconDataUrls } from './appIcons'
import { chooseSide, makeRoom, panelRectFor, startDockFollow, DOCK_PANEL_WIDTH, DOCK_PANEL_MIN_WIDTH, DOCK_PANEL_MIN_HEIGHT, normalizeProbe } from './appDock'
import { normalizeDockCandidates, normalizeDockSelection, normalizeDockWindow, type DockState, type DockWindow } from '../shared/appDock'
import { permissionHelperAppPath, registerDesktopPermissions } from './desktopPermissions'
import { ComputerHistory, readSelfBundleId, registerComputerHistoryIpc, stopComputerHistoryForWipe, type ChKeyVault, type ComputerHistoryConfig } from './computerHistory'
import { createWindowsRecorderResolver, launchWindowsRecorder, recorderBinDir, windowsRecorderSource } from './computerHistoryWin'
import { COMPUTER_HISTORY_DESKTOP_CONFIG_FILE } from '../shared/computerHistory'
// Amadeus Space:vendored 笔记后端(vault IPC + 资产协议)。renderImport 别名后保持 verbatim。
import { registerDeepTrialData } from './addonDeepData'
import { registerIpc as registerAmadeusIpc } from './amadeus/ipc'
import type { AmadeusSyncFactory } from './amadeus/cloudSeam'
import { adoptFromOpenGrant, cloudUnitsFromDirectory, createUnitFrameScope, createUnitOpenGrants, handleUnitFrameBind, normalizeCloudBase, replaceAuthorization, shouldInjectUnitAuth, unitPageHeaders, type UnitFrameRosterRead } from './unitAuthScope' // 设备页补登录头的范围
import { parseSharedUnits } from '../shared/sharedUnits'
import { engineCapsState, pairingWriters, selfUnitIdMemo, type UnitHubFactory, type UnitHubInstance } from './unitHubSeam' // 设备互联云端通道的接缝(Forsion Extend 0.6 起)
import { probeUnitLan } from './unitLanProbe'
import { makeCallerHeaders } from './unitCaller'
import { finishDoorbellApproval, newPairStore, startUnitWeb, type UnitWebHandle, type PairedDevice, startClipEntrance, CLIP_ENTRANCE_PORTS, type ClipEntranceHandle } from './unitWeb'
import { createRemoteSessions, lookupRosterUnit, registerRemoteSessionsIpc, REMOTE_SESSIONS_FILE, withRemoteCap } from './remoteSessions' // P1-K4
import { normalizeCap } from '../shared/remoteSessions' // P1-K4
import { createRemoteSafety } from './remoteSafety' // P1-K2
import { registerRemoteSafetyIpc } from './remoteSafetyIpc' // P1-K2
import { createGlobalHotkeyPause } from './globalHotkeyPause'
import { registerDocumentTaskIpc } from './documentTaskIpc'
import { createSystemAuth } from './remoteSafetyAuth' // P1-K2
import { REMOTE_LOCK_FILE } from '../shared/remoteSafety' // P1-K2
import { attachHostChannel, startP2pProxy, type P2pProxyHandle } from './unitP2p'
import { P2pManager, DEFAULT_STUN } from './p2pWindow'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import { gatePluginManifest, gateDesktopPlugin, IPC as AMADEUS_IPC } from '@amadeus-shared/ipc'
import { assertNotContentAddon, registerMarketContentIpc, storeItemAddonKind } from './marketContentIpc'
import { currentOnlineOpened } from './amadeus/activeVault'
import { currentCloudAccountId as currentAmadeusAccountId, readConfig as readAmadeusConfig } from './amadeus/settings'
import { createOnlineLandingHost } from './amadeus/onlineLanding'
import { createOnlineLandingEngine } from './amadeus/onlineLandingEngine'
import { cloudAccountNamespace } from './amadeus/settings'
import { createActiveVaultHost } from './amadeus/activeVault'
import { syncVaultRoot } from './amadeus/vaultList'
import { legacyRemoteSync, registerRemoteSync, syncConfigPaths } from './remotesyncIpc'
import { createSyncTargets, registerSyncTargetsIpc } from './syncTargets'
import { flushPendingSyncRecords, flushSyncRecords, registerSyncRecordsIpc, syncRecordSink } from './syncRecordsIpc'
import { registerRemoteSyncBackend } from './remotesync/backends'
import { logActivity, setActivityLogEnabled, pruneActivity, exportActivity, flushAllNoteEdits } from './activityLog'
import { createSampler, nativeProbe } from './activeWindow'
import {
  ADDON_FEATURE_KEYS, initPluginAddonEngine, initPluginAddonFeatures, initPluginAddons, pluginAddonEngineEnabled,
  pluginAddonsEnabled, pluginAddonPointsEnabled, pluginAddonPointSuggestionsEnabled, pluginAddonReplaceEnabled,
  pluginAddonDeepEnabled, preferenceOr, readAddonFeatures, sandboxAddonFeatures,
} from './pluginAddonsFlag'
import { KNOWN_APPS } from '../shared/knownApps'
import { bindRecipeToPlugin, effectivePluginId } from '../shared/products'
import { supersededPluginDirs } from './supersededPlugins'
import { MARKET_INSTALL_DIR } from '../shared/pluginAliases'
import { BROWSER_PARTITION, GUEST_ALLOWED_PERMISSIONS } from '../shared/browser'
import { acceptPluginSurface, PLUGIN_SURFACE_PERMISSIONS, surfaceNavigationAllowed } from '../shared/pluginSurface'
import { closeTerminals, registerPtyIpc } from './pty'
import { registerAssetSchemes as registerAmadeusAssetSchemes, registerAssetProtocol as registerAmadeusAssetProtocol } from './amadeus/assetProtocol'
import { registerIuiLibProtocol } from './iuiLibProtocol'
import { nearestEdge, collapsedBounds, expandedBounds, visibleRect, pointInRect, growRect, resizeFromEdge, stackPosition, mostlyOnScreen, rectsOverlap, type Rect, type Edge } from './windowGeometry'
import { applyWindowMaterial, nativeGlassSupported, parseWindowMaterialRequest } from './windowMaterial'
import { tabTitleBarOptions, floatingTitleBarOptions, parseTabTitleBar, watchTabTitleBar, parseTrafficLightCenter, macTrafficLightPosition } from './tabTitleBar'
import { createMiniDockMotion, miniDockFrame } from './miniDockMotion'
import { isForsionUrl, pushDeepLink, drainDeepLinks, filesFromArgv, pushOpenFile, drainOpenFiles } from './deepLink'
import { macSpaceSocket, startMacSpaceLaunchers } from './macSpaceLauncher'
import { SPACE_SHORTCUT, createSpaceShortcut, createWindowShortcut, iconPngFromDataUrl, isSpaceId, spaceShortcutReceipt, spaceIconFile, spaceShortcutMetaFile, spaceWindowIdFromUrl, windowShortcutAppUserModelId, windowShortcutLink, type WindowShortcutKind } from './spaceShortcut'
import { UNIT_SHORTCUT, handleUnitAddToDesktop, isUnitId, parseRosterResponse, parseUnitWindowState, unitWindowIdFromUrl, type RosterRead, type UnitShortcutResult, type UnitWindowEntry } from './unitShortcut'
import { accountSyncAllowed, isMachineOwner, setHostRole } from './hostRole'
import { createOrgUnitWatch, ensureOrgUnit, fetchOrgs, fetchUsableOrgs, orgUnitLogin, rebuildOrgUnit, refreshOrgUnitLogin, withOrgUnitCheck } from './orgUnits'
import { createOrgLockGuard, recordOrgMembership } from './orgLock'
import { createOrgLockExit, unitSecondInstance, type OrgLockExit } from './orgLockExit'
import { orgLockLogin } from './orgLockLogin'
import { openOrgLockWindow } from './orgLockWindow'
import { createUnitSwitch, type UnitSwitch } from './unitSwitch'
import { createOwnerCompanion, createUnitSideCompanion, type AppNotice, type NoticeHandle, type UnitCompanion } from './unitCompanion'
import { orgUnitIsMine, type CurrentAccount } from './orgBackground'
import { unitLinkAddress } from './unitLink'
import { createBusinessPlace } from './businessPlace'
import { hideWindows, showAt, windowPlace } from './unitSwitchWindows'
import { createArrivalContent, type ArrivalContent } from './arrivalContent'
import { markOwnerExited, markOwnerRunning } from './ownerRun'
import { parseUnitLook, type UnitLook } from '../shared/unitSwitch'
import { withoutAccountSync } from './accountSyncGate'
import { LOCAL_UNIT_BACKGROUND_ARG, LOCAL_UNIT_QUIT_ARG, LOCAL_UNIT_SWITCH_ARG, parseUnitUnread, type BusinessPlace } from '../shared/localUnits'
import { relaunchApp } from './relaunch'
import { LOCAL_UNIT_SHORTCUT, clearLocalUnitRunRecord, defaultUserDataDir, dropStaleLocalUnitRunRecord, localUnitAppUserModelId, localUnitChannel, localUnitDisplayPath, localUnitEnvOutside, localUnitGuard, localUnitRegistryFile, localUnitSpawnArgs, localUnitSpawnEnv, localUnitsDefaultParent, localUnitsMayBeRunning, localUnitsRunning, macAppBundleOf, parseLocalUnitArgs, readLocalUnitRegistry, registerLocalUnitRun, reserveLocalUnitInstall, resolveLocalUnitLaunch, type LocalUnitLaunchRefusal } from './localUnits'
import { createLocalUnitsHost, showInstallBlocked, type LocalUnitsHost } from './localUnitsHost'
import { clearDataPaths, clearRefusedTextKey, verifyClearTarget, type ClearDataInput } from './clearDataPaths'
import { dirIdentity } from './dirIdentity'
import { clearDesktopWidgetSnapshot, clearLeftovers, configureDesktopWidget, publishDesktopWidgets, readPlacedWidgets, writeDesktopWidgetSnapshot } from './desktopWidget'

/** ~/.tangu(与包内 core/tanguHome.ts 同约定;TANGU_HOME 可整体重定向)。 */
setDevMode(!app.isPackaged) // dev 数据目录 ~/.forsion-dev,与正式版隔离(模块装载即定,先于一切路径解析)
/** 本进程是插件沙箱(用户那份 Forsion 按需另起的,见 pluginSandbox.ts)。沙箱不碰整机共享的东西:协议注册、托盘、全局快捷键、
 *  CLI、MCP 固定端口、更新检查、自动 Mini;关窗即退出。数据目录由父进程经 --user-data-dir / TANGU_HOME / FORSION_WORKSPACE_DIR 指进去。 */
const SANDBOX = sandboxSelf()
// Windows 的 Chromium 可能忽略过长的 --user-data-dir。显式使用已准备的沙箱目录，扩展路径也让单实例锁能创建锁文件。
if (process.platform === 'win32' && SANDBOX?.root) app.setPath('userData', toNamespacedPath(join(SANDBOX.root, 'userdata')))

// ── 本机多 Unit(localUnits.ts):`--forsion-unit=<id>` 必须在决定 userData / home 之前读 ─────────────────────────
// 名册在**默认那台**的 userData 下:先记下它(此刻还没改 userData;开发版同下面那行挂 -dev),再按名册 + 标记文件核对 id 与通道。
// 对不上 → 一句错误、不建任何目录、退出(不回落成默认那台:那样会把参数交给正在跑的默认那台、主窗被叫出来)。
// 插件沙箱带着父进程给的身份,不认这个参数。
const DEFAULT_USER_DATA = defaultUserDataDir(app.getPath('userData'), app.isPackaged)
const LOCAL_UNIT_REGISTRY_FILE = localUnitRegistryFile(DEFAULT_USER_DATA)
const LOCAL_UNIT_CHANNEL = localUnitChannel(app.isPackaged)
const LOCAL_UNIT_ARGS = parseLocalUnitArgs(process.argv.slice(1))
/** 这个 --user-data-dir(若启动时带着)定的是「哪一台是默认那台」:拉起同一家的别的实例时原样转交(台架靠它隔离;安装版平时没有)。 */
const USER_DATA_DIR_SWITCH = app.commandLine.getSwitchValue('user-data-dir') || null
if (!SANDBOX && LOCAL_UNIT_ARGS.quit && !LOCAL_UNIT_ARGS.present) process.exit(0) // 只有退出请求、没说哪一台:什么也不做
/** 文件夹 Unit 的文件夹不许和默认那台的数据沾边(加入 / 新建 / 打开 / 启动 / 清数据都核):按启动时的环境算,先于下面改 userData / home。 */
const LOCAL_UNIT_GUARD = localUnitGuard({ home: homedir(), startupUserData: app.getPath('userData'), envTanguHome: process.env.TANGU_HOME, envWorkspace: process.env.FORSION_WORKSPACE_DIR })
/** 文件夹 Unit 起不来:一句中英文说明后退出(这时还没定界面语言 —— 主进程的语言源只在 whenReady 里注入一次)。 */
function refuseLocalUnitLaunch(reason: LocalUnitLaunchRefusal, vars?: Record<string, string>): never {
  const both = (key: string): string => `${mtFor('zh', key, vars)}\n\n${mtFor('en', key, vars)}`
  const title = `${mtFor('zh', 'main.localUnits.refuseTitle')} / ${mtFor('en', 'main.localUnits.refuseTitle')}`
  const msg = both(`main.localUnits.refuse.${reason}`)
  // 台架(TANGU_HARNESS_QUIET=1)里没人点模态框:写 stderr,退出码 3
  if (process.env.TANGU_HARNESS_QUIET === '1') { console.error(`[local-units] refused (${reason}): ${msg}`); process.exit(3) }
  dialog.showErrorBox(title, msg)
  process.exit(1)
}
const LOCAL_UNIT = (() => {
  if (SANDBOX || !LOCAL_UNIT_ARGS.present) return null
  const r = resolveLocalUnitLaunch({ id: LOCAL_UNIT_ARGS.id, registryFile: LOCAL_UNIT_REGISTRY_FILE, channel: LOCAL_UNIT_CHANNEL, guard: LOCAL_UNIT_GUARD })
  if (r.ok) {
    // 它自己的 .env 里有路径指出了文件夹:引擎启动后会自己读 .env、把宿主删掉的变量补回来 —— 不打开(退出请求照常放行)
    const env = LOCAL_UNIT_ARGS.quit ? null : localUnitEnvOutside(r.paths)
    if (env) refuseLocalUnitLaunch('env_outside', { key: env.key, file: env.file })
    return r
  }
  if (!LOCAL_UNIT_ARGS.quit) refuseLocalUnitLaunch(r.reason) // 退出请求对不上就安静退出(装更新前的那一轮不弹框)
  process.exit(0)
})()
/** 启动时这个文件夹的身份:清数据时核它没被换掉。 */
const LOCAL_UNIT_DIR_ID = LOCAL_UNIT ? dirIdentity(LOCAL_UNIT.paths.dir) : null
setHostRole({ pluginSandbox: !!SANDBOX, folderUnitId: LOCAL_UNIT?.id ?? null, orgUnit: !!LOCAL_UNIT?.marker.org })
/** 这台电脑的主人(默认那台):只有它碰整机共享的东西(hostRole.ts)。插件沙箱与文件夹 Unit 都不是。 */
const MACHINE_OWNER = isMachineOwner()
if (LOCAL_UNIT) {
  // 文件夹 Unit 住在自己的文件夹里:userData = app-data(不挂 -dev)、引擎 home = home/、工作区 = Forsion/(同进同退)。
  app.setPath('userData', LOCAL_UNIT.paths.appData)
  process.env.TANGU_HOME = LOCAL_UNIT.paths.home
  delete process.env.FORSION_WORKSPACE_DIR
  bindFolderUnitWorkspace(LOCAL_UNIT.paths.workspace)
  // 电脑操作助手是整机的:socket 指到不存在的地方(主进程与引擎都读这个变量),这一份绝不连上默认那台的助手
  process.env.PI_CU_SOCKET_PATH = join(LOCAL_UNIT.paths.appData, 'no-computer-use.sock')
}
// Chromium 开关:只给插件沙箱(它平时压在别的窗口底下还要截图)。文件夹 Unit 是用户正常在用的窗口,不加 —— 加了只会让它在后台照样耗电。
if (SANDBOX) for (const sw of SANDBOX_SWITCHES) app.commandLine.appendSwitch(sw) // 压在底下的沙箱窗口照样出新帧(截图不截到旧画面)
// 演示舞台:像素密度按参数定,和本机屏幕无关(1440×900 @2 截出来就是 2880×1800,11-20 探针实测)
if (SANDBOX?.stage) app.commandLine.appendSwitch('force-device-scale-factor', String(SANDBOX.stage.window.scale))
// dev 与安装版的 Electron userData 默认共用同一目录 appData/forsion-desktop(app.getName() 取 package.json
// name="forsion-desktop";electron-builder 的 productName 只改 .app 包名/CFBundleName「Forsion」,不动 userData)。
// → 二者抢同一把 userData/SingletonLock,后启者 requestSingleInstanceLock() 返 false 被下方 app.exit(0)(即
// 「安装版在跑时 npm run dev 静默退出」)。dev 重定向 userData 到独立目录,彻底隔离(锁 + 壳层配置 + 窗口状态)→ 可同开。
if (!app.isPackaged && !LOCAL_UNIT) app.setPath('userData', app.getPath('userData') + '-dev')
// productName 改名(Tangu Agent 2.0 → Forsion)→ userData 目录随名走:一次性迁移壳层配置(打包态才有产品名目录)。
if (app.isPackaged && !LOCAL_UNIT) migratePair(join(app.getPath('appData'), 'Tangu Agent 2.0'), join(app.getPath('appData'), 'Forsion'))
const tanguHomeDir = forsionHomeDir // 品牌迁移后真身在 ~/.forsion(名字保留,少动 20+ 调用点)
/** ~/.tangu/themes:拖入式主题目录(每主题一子目录:theme.json + theme.css)。 */
const themesDir = (): string => join(tanguHomeDir(), 'themes')

/** 另起一份 Forsion(默认那台 / 别的文件夹 Unit / 叫某台退出 / 把链接和文件交给默认那台):同一个可执行文件 + 开发版的 appPath,
 *  先清掉这一份的身份与重定向环境变量(localUnitSpawnEnv),detached + unref。拉不起来 = false。 */
function spawnForsionInstance({ onExit, ...o }: { unitId?: string; quit?: boolean; background?: boolean; forSwitch?: boolean; forward?: string[]; onExit?: (code: number | null) => void } = {}): boolean {
  try {
    const args = localUnitSpawnArgs({ appArgs: app.isPackaged ? [] : [app.getAppPath()], userDataDirSwitch: USER_DATA_DIR_SWITCH, ...o })
    const child = spawn(process.execPath, args, { env: localUnitSpawnEnv(process.env), detached: true, stdio: 'ignore' })
    child.on('error', (e) => console.error('[local-units] spawn failed:', e.message))
    if (onExit) child.once('exit', onExit)
    child.unref()
    return typeof child.pid === 'number'
  } catch (e) {
    console.error('[local-units] spawn failed:', e)
    return false
  }
}
/** 现在的登录;没登录 = null;auth.json 读不出 = 抛(不能当没登录)。 */
const currentOrgUnitLogin = (): ReturnType<typeof orgUnitLogin> => orgUnitLogin(readTanguCredsStrict())
const currentAccount = (): CurrentAccount => { try { return currentOrgUnitLogin()?.accountId ?? null } catch { return undefined } }
/** 上一次问到的:这个账号在哪些组织里。 */
let orgMembership: { accountId: string; ids: ReadonlySet<string> } | null = null
const currentMembership = (): ReadonlySet<string> | null => (orgMembership && orgMembership.accountId === currentAccount() ? orgMembership.ids : null)
/** 加入了组织就给它单独建一份 Unit(orgUnits.ts)。只有默认那台做。 */
const orgUnitWatch = PRODUCT.agentBackend && MACHINE_OWNER ? createOrgUnitWatch({
  login: currentOrgUnitLogin,
  orgs: (login) => fetchOrgs(login, desktopServiceFetch),
  onOrgs: (accountId, orgs, askedAt) => {
    const ids = new Set(orgs.map((o) => o.id))
    orgMembership = { accountId, ids }
    return Promise.all((localUnitsHost?.orgUnits() ?? []).filter((u) => u.org.accountId === accountId).map((u) =>
      recordOrgMembership({ registryFile: LOCAL_UNIT_REGISTRY_FILE, unitId: u.id, org: u.org }, ids.has(u.org.id), askedAt)
        .catch((e) => console.error(`[org-lock] ${u.id}: could not save the result:`, (e as Error)?.message || e))))
      .then(() => { localUnitsHost?.recheck(); ownerCompanion?.sync(); businessPlace?.check() })
  },
  ensure: (org, accountId) => ensureOrgUnit({
    registryFile: LOCAL_UNIT_REGISTRY_FILE, channel: LOCAL_UNIT_CHANNEL, self: null, guard: LOCAL_UNIT_GUARD, home: homedir(),
    defaultParent: localUnitsDefaultParent(app.isPackaged, homedir()), org, accountId, login: currentOrgUnitLogin, fallbackName: mt('main.localUnits.orgFallbackName'),
  }),
  log: (m) => console.log(m),
}) : null
if (orgUnitWatch) app.on('browser-window-focus', () => { void orgUnitWatch.check(10 * 60_000) })
// ── 组织的 Unit:被移出组织就锁(orgLock.ts)。锁是这个进程自己的事,从哪里启动都过 orgLockGate ──
const orgLock = LOCAL_UNIT?.marker.org ? createOrgLockGuard({
  target: { registryFile: LOCAL_UNIT_REGISTRY_FILE, unitId: LOCAL_UNIT.id, org: LOCAL_UNIT.marker.org },
  login: currentOrgUnitLogin,
  orgs: (login, timeoutMs) => fetchOrgs(login, desktopServiceFetch, timeoutMs),
  onLocked: (reason) => { if (!isQuitting) orgLockExit?.lock(reason) },
  log: (m) => console.log(m),
}) : null
/** 开着的时候发现该锁:停下来、换成锁定窗口(orgLockExit.ts)。远程访问不用另停:文件夹 Unit 本来就不开(refreshUnitHost)。 */
const orgLockExit: OrgLockExit | null = orgLock && LOCAL_UNIT ? createOrgLockExit({
  look: orgLock.look,
  visible: () => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible()),
  close: [
    // 那两道「还有事没做完」的问询跳过:点了取消就等于没锁。isQuitting 也让引擎不再被拉起
    () => { isQuitting = true; syncGatePassed = true; quitGuards.pass() },
    () => contentFlush.seal(), () => deferredEngineRestart.cancel(), closeTerminals, () => mcpLifecycle.close(), () => unitSwitch?.refuseAtLaunch(),
  ],
  // 在跑的任务照引擎自己的中止流程收尾;不写 app_quit:重新加入后不自动接着跑,退出时也不往云端推
  stopEngine: () => backend.stop(),
  hide: () => hideWindows(mainWindow),
  // 退出链用 app.exit 收尾,页面收不到离开事件:在还活着的页面上先发一遍,各处照「要离开了」把没存的写盘,再留半秒写完
  save: async () => {
    await Promise.allSettled(BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) =>
      w.webContents.executeJavaScript("void ['beforeunload', 'pagehide'].forEach((e) => window.dispatchEvent(new Event(e, { cancelable: true })))")))
    await new Promise((r) => setTimeout(r, 500))
  },
  quit: () => app.quit(),
  onExit: (fn) => { process.once('exit', fn) },
  openLockWindow: () => { app.releaseSingleInstanceLock(); spawnForsionInstance({ unitId: LOCAL_UNIT.id }) },
  kill: () => { process.kill(process.pid, 'SIGKILL') },
  log: (m) => console.log(m),
}) : null
if (orgLock) app.on('browser-window-focus', () => { if (orgLockExit?.live()) void orgLock.check(10 * 60_000) })
function seedMainLocale(): void {
  initMainLocale({ systemLanguages: () => app.getPreferredSystemLanguages() })
  uiLocale.seed()
}
/** true = 锁着,锁定窗口已经打开(或收着启动的已经退出),正常的启动不要往下走。 */
async function orgLockGate(): Promise<boolean> {
  if (!orgLock || !LOCAL_UNIT?.marker.org) return false
  const first = await orgLock.check(0, 4_000)
  const { reason } = first
  if (!reason) { orgLockExit?.start(); return false }
  console.log(`[org-lock] locked: ${reason}`)
  const awaited = unitSwitch?.refuseAtLaunch() ?? false
  if (LOCAL_UNIT_ARGS.background || LOCAL_UNIT_ARGS.forSwitch && !awaited) { app.exit(0); return true }
  // 正常那套退出收尾不能跑:窗口清单等状态还没读进来,存一遍就把上次的盖成空的
  app.removeAllListeners('before-quit')
  app.removeAllListeners('second-instance')
  seedMainLocale()
  const { marker, paths, id } = LOCAL_UNIT
  const lockWindow = openOrgLockWindow({
    dirname: __dirname, rendererUrl: process.env.ELECTRON_RENDERER_URL, title: marker.name,
    view: { locale: mainLocale(), name: marker.name, path: localUnitDisplayPath(paths.dir, homedir()) },
    first: { ...first, reason }, guard: orgLock, present,
    login: async (onCode, signal) => {
      const cloudUrl = loadTanguCreds().cloudUrl || (await loadConfig()).cloudUrl || DEFAULT_CLOUD_URL
      const r = await orgLockLogin({
        cloudUrl, accountId: marker.org!.accountId, request: desktopServiceFetch, signal,
        onCode: (url, code) => { onCode(code); void shell.openExternal(url) },
      })
      if (r.state === 'ok') saveTanguCreds({ ...loadTanguCreds(), cloudUrl: r.login.cloudUrl, token: r.login.token }, { signIn: true })
      return r.state
    },
    reopen: () => { process.once('exit', () => { app.releaseSingleInstanceLock(); spawnForsionInstance({ unitId: id }) }); app.exit(0) },
    personal: () => { if (spawnForsionInstance()) app.exit(0) },
  })
  app.on('second-instance', (_e, argv) => {
    if (argv.includes(LOCAL_UNIT_QUIT_ARG)) app.exit(0)
    else if (!argv.includes(LOCAL_UNIT_BACKGROUND_ARG)) lockWindow.focus()
  })
  return true
}
/** 一直开着不动窗口的也要核对:半小时一次,睡眠醒来等网络恢复后补一次。 */
function watchOrgMembership(): void {
  if (!orgUnitWatch && !orgLock) return
  const check = (): void => { void orgUnitWatch?.check(); if (orgLockExit?.live()) void orgLock?.check() }
  setInterval(check, 30 * 60_000)
  powerMonitor.on('resume', () => { setTimeout(check, 8_000) })
}
/** 主窗的渲染层挂好了(deeplink:drain 那一刻)。 */
let mainRendererUp: () => void = () => {}
const mainRendererReady = new Promise<void>((resolve) => { mainRendererUp = resolve })
/** 切过来时主窗从没露过面:等它的内容好了再露,不放开屏图。每个主窗一份。 */
let arrivalContent: ArrivalContent | null = null
/** 切走时收起的别的窗口(独立窗、设置、Mini),回来时放回去。 */
let hiddenForSwitch: BrowserWindow[] = []
/** 用户自己打开了这一份,但窗口让给了正要切过来的那次:那次撤了,窗口照样要出来。 */
let openedPlainly = false
/** 为切换拉起来的,上次的独立窗和 Mini 等主窗露面以后再放:对方可能反悔。null = 不用等,或已经放了。 */
let restoreLater: (() => void) | null = null
function bringBackHidden(): void {
  for (const w of hiddenForSwitch.splice(0)) if (!w.isDestroyed()) w.showInactive()
}
/** 冷启动时对方带过来的外观:preload 在页面脚本之前取走写好,只给主窗、只给一次。 */
let launchLook: UnitLook | null = null
/** 「个人」和组织的 Unit 之间原地切换(unitSwitch.ts)。普通文件夹 Unit 不参加。 */
const unitSwitch: UnitSwitch | null = PRODUCT.agentBackend && !SANDBOX && (MACHINE_OWNER || LOCAL_UNIT?.marker.org) ? createUnitSwitch({
  registryFile: LOCAL_UNIT_REGISTRY_FILE,
  self: LOCAL_UNIT?.id ?? 'default',
  spawn: (to, onExit) => spawnForsionInstance({ ...(to === 'default' ? {} : { unitId: to }), forSwitch: true, onExit }),
  stopped: (to) => localUnitsHost?.stopped(to) ?? false,
  place: () => (mainWindow && !mainWindow.isDestroyed() ? windowPlace(mainWindow) : null),
  hide: async () => { hiddenForSwitch = await hideWindows(mainWindow); unitCompanion?.windowChanged() },
  show: async (place, claim) => {
    if (orgLockExit?.blocked()) throw new Error('locked') // 回「没显示」
    const limit = new Promise((r) => setTimeout(r, 15_000)) // 到这时候还没好也显示
    await Promise.race([mainRendererReady, limit])
    if (!mainWindow || mainWindow.isDestroyed()) {
      hideMainOnLaunch = true // 接手之前不自己露面
      createWindow()
      const web = mainWindow!.webContents
      await Promise.race([new Promise<void>((r) => web.once('did-finish-load', () => r())), new Promise((r) => setTimeout(r, 15_000))])
    }
    await arrivalContent?.wait(limit)
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('the main window is gone')
    const win = mainWindow
    const wasVisible = win.isVisible()
    const take = (): boolean => {
      if (!claim()) return false
      hideMainOnLaunch = false
      if (process.platform === 'darwin' && app.isHidden()) app.show() // 用户「隐藏其他」过:不先放出来,窗口显示了也看不见
      bringBackHidden()
      arrivalContent?.seen()
      return true
    }
    // 从后台冒出来的 app,macOS 不一定给它键盘焦点,也不一定排到前面:一显示就要,不然淡入会在对方窗口后面走完
    const front = (w: BrowserWindow): void => { present(w); if (process.platform === 'darwin' && !QUIET_WINDOWS) app.focus({ steal: true }) }
    try { if (!await showAt(win, place, take, front)) return } catch (e) {
      if (!wasVisible && !win.isDestroyed()) win.hide() // 对方留在原地,别拿一扇坏窗盖着它
      throw e
    }
    openedPlainly = false
    unitCompanion?.windowChanged()
    restoreLater?.()
  },
  reappear: () => showMainWindow(),
  keptHidden: () => { if (openedPlainly) showMainWindow(); else unitCompanion?.keptHidden() },
  watchPeer: () => !LOCAL_UNIT || !unitCompanion?.staysInBackground(),
  applyLook: (look) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('unitSwitch:look', look) },
  log: (m) => console.log(m),
}) : null

// ── 个人和组织的 Unit 平时的配合(unitCompanion.ts):后台跑着、提醒、关窗、一起退出 ──
/** 直接发一条系统通知。 */
function postOsNotice(o: AppNotice): NoticeHandle | null {
  if (!Notification.isSupported()) return null
  const n = new Notification({ title: o.title.slice(0, 200), body: o.body.slice(0, 300), ...(o.sticky ? { timeoutType: 'never' as const } : {}) })
  if (o.onClick) n.on('click', o.onClick)
  n.show()
  return { close: () => { try { n.close() } catch { /* 已收走 */ } } }
}
/** 发系统通知一律走这里:有组织的 Unit 时,点了要把窗口交给发通知的那份。 */
const notifySystem = (o: AppNotice): NoticeHandle | null =>
  (unitCompanion ? unitCompanion.notify(o) : postOsNotice({ ...o, onClick: () => { showMainWindow(); o.onClick?.() } }))
/** 上一次渲染层来切换的时刻:handOver 靠它判断渲染层接没接。 */
let switchAskedAt = 0
const companionCommon = {
  registryFile: LOCAL_UNIT_REGISTRY_FILE,
  post: postOsNotice,
  mainVisible: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible(),
  showMain: () => showMainWindow(),
  handOver: (to: string) => {
    const asked = Date.now()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('unitSwitch:handOver', to)
    // 渲染层卡住或还没起来:不带外观,直接切
    setTimeout(() => { if (switchAskedAt < asked) void unitSwitch?.switchTo(to, null).then((r) => { if (!r.ok && r.reason !== 'busy' && r.reason !== 'cancelled' && LOCAL_UNIT) showMainWindow() }) }, 1_500)
  },
  log: (m: string) => console.log(m),
}
const ownerCompanion = unitSwitch && MACHINE_OWNER ? createOwnerCompanion({
  ...companionCommon,
  unitSwitch,
  address: unitLinkAddress(LOCAL_UNIT_REGISTRY_FILE, tmpdir()),
  checkOrgs: (gap) => orgUnitWatch?.check(gap) ?? Promise.resolve(),
  nameOf: (id) => localUnitsHost?.orgUnits()?.find((u) => u.id === id)?.name ?? '',
  background: {
    units: () => localUnitsHost?.orgUnits() ?? null,
    account: currentAccount,
    memberOf: currentMembership,
    stopped: (id) => localUnitsHost?.stopped(id) ?? false,
    spawn: (u, onExit) => localUnitsHost?.startInBackground(u.id, onExit) ?? false,
    onChange: () => { localUnitsHost?.recheck(); businessPlace?.check() },
  },
}) : null
/** 组织那边接手了商业版,个人这边就收起入口(businessPlace.ts)。 */
const businessPlace = ownerCompanion ? createBusinessPlace({
  account: currentAccount,
  memberOf: currentMembership,
  units: () => localUnitsHost?.orgUnits() ?? null,
  ready: () => ownerCompanion.businessReady(),
  failed: (id) => ownerCompanion.failed(id),
  file: join(dirname(LOCAL_UNIT_REGISTRY_FILE), 'business-place.json'),
  onChange: (place) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('localUnits:businessPlace', place) },
}) : null
ipcMain.handle('localUnits:businessPlace', (e): BusinessPlace => {
  if (!isTrustedAppSender(e)) throw new Error('forbidden')
  businessPlace?.check()
  return businessPlace?.get() ?? { state: 'here', unitIds: [] }
})
const unitCompanion: UnitCompanion | null = ownerCompanion ?? (unitSwitch && LOCAL_UNIT ? createUnitSideCompanion({
  ...companionCommon,
  unitSwitch,
  unitId: LOCAL_UNIT.id,
  background: LOCAL_UNIT_ARGS.background,
  hideMain: () => { void hideWindows(mainWindow).then((others) => { hiddenForSwitch = others; unitCompanion?.windowChanged() }) },
  dock: (shown) => {
    if (process.platform !== 'darwin' || !app.dock || shown === app.dock.isVisible()) return
    if (shown) void app.dock.show()
    else app.dock.hide()
  },
  applyLook: (look) => { void mainRendererReady.then(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('unitSwitch:look', look) }) },
  idle: async () => {
    const st = backend.getStatus()
    if (quitGuards.peek() || st.state !== 'ready' || !st.url) return false
    const a = await readRestartActivity(st.url, backend.getToken())
    return !a.unknown && !a.tasks && !a.processes
  },
  recheckOrg: () => { if (orgLockExit?.live() && !orgLock?.look()) void orgLock?.check() },
  quit: () => { isQuitting = true; app.quit() },
}) : null)
ipcMain.on('localUnits:myLook', (e, raw: unknown) => {
  const look = mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents ? parseUnitLook(raw) : null
  if (look) unitCompanion?.setLook(look)
})
ipcMain.on('localUnits:business', (e, ready: unknown) => { if (mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents) unitCompanion?.setBusinessReady(ready === true) })
ipcMain.on('localUnits:unread', (e, unread: unknown) => { if (mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents) unitCompanion?.setUnread(parseUnitUnread(unread)) })
ipcMain.on('unitSwitch:launchLook', (e) => {
  const mine = mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents
  e.returnValue = mine ? launchLook : null
  if (mine) launchLook = null
})
const isMainContents = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean => !!mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents
// 别的窗口问了不会有回音:它们不参加切换
ipcMain.handle('unitSwitch:handedOver', (e) => (isMainContents(e) && arrivalContent ? arrivalContent.handedOver() : new Promise<void>(() => {})))
ipcMain.on('unitSwitch:contentReady', (e) => { if (isMainContents(e)) arrivalContent?.ready() })
/** 文件夹 Unit 收到的链接 / 文件(mac 上系统可能投给它):原样交给默认那台,自己不处理。 */
function forwardToDefaultUnit(items: string[]): void {
  if (items.length) spawnForsionInstance({ forward: items })
}

// 单实例锁:托盘常驻语义下,再次启动只唤起已开的窗口后立即退出(app.exit 同步,不再往下建二号窗)。
// 文件夹 Unit 的锁按它自己的 userData(app-data/):同一个文件夹开两次 = 第二个把参数交给第一个就退出。
if (!app.requestSingleInstanceLock()) app.exit(0)
else if (LOCAL_UNIT) {
  // `--forsion-unit-quit` 而那台没在跑(锁拿到了)→ 什么也不做立刻退出
  // 锁在手里 = 它没在跑:顺手删掉崩溃留下的运行记录(pid 被复用时判活会误判成在跑,挡住装更新);先删再放锁
  if (LOCAL_UNIT_ARGS.quit) { dropStaleLocalUnitRunRecord(LOCAL_UNIT.paths.appData); app.releaseSingleInstanceLock(); process.exit(0) }
  const appData = LOCAL_UNIT.paths.appData
  // 写不进运行记录就不往下跑:别的实例(装更新、从列表移除)靠它判「这台开着」,没有记录会被当成没开
  let reason: LocalUnitLaunchRefusal | null
  try {
    reason = registerLocalUnitRun({ id: LOCAL_UNIT.id, registryFile: LOCAL_UNIT_REGISTRY_FILE, channel: LOCAL_UNIT_CHANNEL, guard: LOCAL_UNIT_GUARD, paths: LOCAL_UNIT.paths })
  } catch (e) {
    console.error('[local-units] run record not written:', e)
    reason = 'unwritable'
  }
  if (reason) { app.releaseSingleInstanceLock(); refuseLocalUnitLaunch(reason) }
  process.on('exit', () => clearLocalUnitRunRecord(appData, process.pid))
} else if (MACHINE_OWNER) {
  const dir = dirname(LOCAL_UNIT_REGISTRY_FILE)
  markOwnerRunning(dir)
  process.on('exit', () => markOwnerExited(dir))
}
// Windows uses this to match the running process and notifications to the installer shortcuts.
// 文件夹 Unit 各自一组(与它的桌面快捷方式同一个 id),任务栏上按 Unit 分开
if (process.platform === 'win32') app.setAppUserModelId(LOCAL_UNIT ? localUnitAppUserModelId(LOCAL_UNIT.id) : app.isPackaged ? PRODUCT.appId : `${PRODUCT.appId}.dev`)
app.on('second-instance', (_e, argv, cwd) => {
  if (LOCAL_UNIT) {
    unitSecondInstance(argv, {
      quitArg: LOCAL_UNIT_QUIT_ARG, backgroundArg: LOCAL_UNIT_BACKGROUND_ARG, switchArg: LOCAL_UNIT_SWITCH_ARG,
      quit: () => { isQuitting = true; app.quit() },
      blocked: () => !!orgLockExit?.blocked(),
      forward: () => forwardToDefaultUnit([...argv.filter(isForsionUrl), ...filesFromArgv(argv.slice(1), cwd)]),
      receive: () => receiveSwitch(argv),
      showMain: () => showMainWindow(),
    })
    return
  }
  // Space 桌面快捷方式(win/linux 带着 forsion://space/<id>?window=standalone 二启):只开那个 Space 的窗,主窗不出来。
  if (!argv.some((a) => spaceWindowIdFromUrl(a) || unitWindowIdFromUrl(a)) && !receiveSwitch(argv) && !argv.includes(LOCAL_UNIT_SWITCH_ARG)) showMainWindow()
  for (const a of argv) if (isForsionUrl(a) && !routeSpaceWindowLink(a)) deliverDeepLink(a) // win/linux:二启的 forsion:// 在 argv 里
  for (const f of filesFromArgv(argv.slice(1), cwd)) deliverOpenFile(f) // win/linux:已开着时双击文件
})

// ── forsion:// deep link(入站;与出站外链回投的 app:open-url 无关)────────────────────────
// 正典:docs/ToBeImproved/View基座统一化方案_2026-08-25.md §4。只导航不执行;白名单在渲染层 resolver。
// 系统 handler 仅打包版注册:dev 注册会把裸 electron 二进制写进 LaunchServices/注册表,污染整机。
if (app.isPackaged && MACHINE_OWNER) app.setAsDefaultProtocolClient('forsion') // 整机只有一个处理者:默认那台(文件夹 Unit / 插件沙箱都不注册)
/** 渲染层已 drain 过 → 之后直推;窗口 reload/重建把它翻回 false(Cmd+R 会换掉监听者,推进虚空)。 */
let deepLinkReady = false
// ── Space 桌面快捷方式:forsion://space/<id>?window=standalone 在主进程就截下,直接开那个 Space 的独立窗(spaceShortcut.ts)。
// 不进 deep link 队列:那条路会 showMainWindow 并让主窗渲染层切 Space,用户要的恰恰是「不露出 Forsion 本体」。
// 启动还没走到恢复独立窗那一步(IPC 没注册全、主窗还没建)之前先排着;冷启动因它而起时,主窗建好也不显示(hideMainOnLaunch)。
const pendingSpaceWindows: string[] = []
const cancelledStartupSpaces = new Set<string>()
/** 同上,设备快捷方式 forsion://unit/<id>?window=standalone(unitShortcut.ts):直接开那台设备的 Unit 窗。 */
const pendingUnitWindows: string[] = []
let spaceWindowsLive = false
let hideMainOnLaunch = false
/** 启动以来有没有人明确要过主窗(showMainWindow 置位)。 */
let mainRequested = false
/** 又启动了一次时取切换请求;不是为切换启动的就记下来。 */
function receiveSwitch(argv: string[]): boolean {
  const got = !!unitSwitch?.receive()
  if (got && !argv.includes(LOCAL_UNIT_SWITCH_ARG)) openedPlainly = true
  return got
}
function routeSpaceWindowLink(url: string): boolean {
  const unit = unitWindowIdFromUrl(url)
  if (unit) {
    if (!spaceWindowsLive) { if (!pendingUnitWindows.includes(unit)) pendingUnitWindows.push(unit); restoreLater?.() }
    else createDetachedWindow({ unit })
    return true
  }
  const id = spaceWindowIdFromUrl(url)
  if (!id) return false
  cancelledStartupSpaces.delete(id)
  if (!spaceWindowsLive) { if (!pendingSpaceWindows.includes(id)) pendingSpaceWindows.push(id); restoreLater?.() }
  else createDetachedWindow({ space: id })
  return true
}
function deliverDeepLink(url: string): void {
  pushDeepLink(url)
  if (!app.isReady()) return // 冷启动:窗口未建;whenReady 建窗后渲染层自会来 drain
  showMainWindow()
  if (deepLinkReady && mainWindow && !mainWindow.isDestroyed()) {
    for (const u of drainDeepLinks()) mainWindow.webContents.send('app:deep-link', u)
  }
}
// mac:open-url 必须在 whenReady 之前挂上,冷启动经 Dock/浏览器唤起的 URL 才接得到。
// 沙箱与用户那份同一个 bundle:系统可能把链接 / 文件投给沙箱,转回给用户那份;投给文件夹 Unit 的原样交给默认那台(拉起它、链接放进 argv)
app.on('open-url', (e, url) => { e.preventDefault(); if (isForsionUrl(url)) { if (SANDBOX) sandboxForward('url', url); else if (LOCAL_UNIT) forwardToDefaultUnit([url]); else if (!routeSpaceWindowLink(url)) deliverDeepLink(url) } })
// win/linux 首启:URL 直接躺在 process.argv(mac 走 open-url,不经 argv)。
if (LOCAL_UNIT) forwardToDefaultUnit([...process.argv.slice(1).filter(isForsionUrl), ...filesFromArgv(process.argv.slice(1), process.cwd())])
else for (const a of process.argv.slice(1)) if (isForsionUrl(a) && !routeSpaceWindowLink(a)) pushDeepLink(a)

// ── 外部文件打开(文件关联见 electron-builder.config.cjs 的 fileAssociations)──────────────────
// 渲染层落点:库外 → wsfile 临时标签页(预览 / .md 就地编辑写回,不导入笔记库);本地库内 → Amadeus 原生视图。
// 只推一声「有文件」,文件本身一律留在队列里等渲染层来拉:不像 deep link 那样记「渲染层已就绪」——
// did-start-loading 对页内 iframe 的加载也会触发(Codex 评审),靠它翻回未就绪会让之后的打开全卡在队列里;
// 推给还没装监听 / 正在重载的页,丢的只是这一声,新页装载时自己 drain。
function deliverOpenFile(p: string): void {
  pushOpenFile(p)
  if (!app.isReady()) return // 冷启动:渲染层起来后自会 drain
  showMainWindow()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:open-file')
}
// mac:Finder 双击 / 打开方式 / 拖到 Dock 图标。同 open-url,必须在 whenReady 之前挂上,冷启动才接得到。
app.on('open-file', (e, p) => { e.preventDefault(); if (SANDBOX) sandboxForward('file', p); else if (LOCAL_UNIT) forwardToDefaultUnit([p]); else deliverOpenFile(p) })
// win/linux 首启:文件路径在 argv 里(argv[0] 是可执行文件本身,切掉)。文件夹 Unit 的已在上面整批交给默认那台。
if (!LOCAL_UNIT) for (const f of filesFromArgv(process.argv.slice(1), process.cwd())) pushOpenFile(f)

/**
 * 加载 ~/.tangu/.env 进 process.env(不覆盖真实环境;与包内 tanguHome.loadTanguEnv 同语义)。
 * 打包 Electron 不继承 shell 环境,.env 文件是 TANGU_CLOUD_URL 等预配置的标准载体(模板:包根 example.env)。
 */
async function loadTanguEnvFile(): Promise<void> {
  let raw: string
  try {
    raw = await readFile(join(tanguDataDir(), '.env'), 'utf8') // .env 属引擎域(loadTanguEnv 同位)
  } catch {
    return
  }
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i <= 0) continue
    const k = t.slice(0, i).trim()
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (k && process.env[k] === undefined) process.env[k] = v
  }
}

// ── ~/.tangu/config.json:与包内 core/config.ts 同格式的「唯一真源」。桌面读写各段(providers/mcp/
//    cloud/browser/wechat/sandbox/workspace)落此文件;后端(standalone)同读。段存在即权威,缺失回落 legacy。
const homeConfigPath = (): string => join(tanguHomeDir(), 'config.json')
/** 坏文件(零字节 / 半截)先从 config-backup/config.json.bak 恢复;恢复不了抛 —— Never overwrite an unreadable security configuration with defaults. */
const readHomeConfig = (): Promise<Record<string, any>> => readJsonRecovering(homeConfigPath())
/** 会写恢复标记的两份(config.json、引擎写的 provider-auth.json;后者可能是软链,标记在真身旁边)。 */
const recoverableConfigFiles = (): string[] => {
  const auth = join(forsionHomeDir(), 'provider-auth.json')
  let real = auth
  try { real = realpathSync(auth) } catch { /* 还没登录过 */ }
  return [homeConfigPath(), real]
}
/** config.json 的读改写:引擎 / CLI 同写这份,持跨进程写锁在写入那一刻的内容上改(configWrite.ts 的 lockedUpdateJson;
 *  mutate 必须同步,返回 undefined = 不写)。原子落位(唯一临时名 + rename,0600 含 token/apiKey):截断直写或共用 .tmp 名
 *  在中断/并发时会写出半截 JSON —— 之后 readHomeConfig 每次都抛,设置整片存不进去。 */
function updateHomeConfig(mutate: (c: Record<string, any>) => Record<string, any> | undefined): Promise<void> {
  return lockedUpdateJson(homeConfigPath(), mutate)
}
/** 两份配置文件(userData 的 shell json、config.json)的读改写在本进程内排同一条队:saveConfig / saveHomeSection 都是
 *  「读整份 → 改 → 写整份」,并发交错 = 后写者拿旧读数盖掉前者(跨进程那一半由 updateHomeConfig 的写锁管)。
 *  ⚠️ 队里的任务别再调 saveConfig / saveHomeSection:会排到自己后面,自等死锁。 */
const configQueue = createSerialQueue()
/** value 可以是 (当前段) => 新段:基于当前值算新值(列表增删、段内改一个键)必须用函数形态,锁内拿当前段算;
 *  在外面先读再整段写回,会盖掉引擎 / 并发 IPC 在这之间写进同一段的改动。 */
function saveHomeSection(name: string, value: unknown): Promise<void> {
  return configQueue(() => updateHomeConfig((c) => {
    c[name] = typeof value === 'function' ? value(c[name]) : value
    return c
  }))
}

/** 直连 provider 配置。读 config.json 的 providers 段优先,缺失回落 legacy ~/.tangu/providers.json。 */
interface DirectProviderConfig {
  providerId: string
  baseUrl: string
  apiKey?: string
  modelIds?: string[]
  imageModelIds?: string[]
  videoModelIds?: string[]
  ttsModelIds?: string[]
  asrModelIds?: string[]
  /** 该 provider 里**没有**多模态的模型(黑名单;默认认为都能看图)。命中的模型遇图会转交辅助视觉模型。 */
  noVisionModelIds?: string[]
}

async function readProvidersFile(): Promise<DirectProviderConfig[]> {
  const sec = (await readHomeConfig()).providers
  if (sec === undefined) return readLegacyProviders()
  if (!Array.isArray(sec)) throw new Error('invalid-providers')
  return sec
}
/** Only an absent legacy file means no providers. Never shadow an unreadable list. */
function readLegacyProviders(): DirectProviderConfig[] {
  let raw: string
  try {
    raw = readFileSync(join(tanguDataDir(), 'providers.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('unreadable-providers')
  }
  let parsed
  try { parsed = JSON.parse(raw) } catch { throw new Error('invalid-providers') }
  const list = Array.isArray(parsed) ? parsed : parsed?.providers
  if (!Array.isArray(list)) throw new Error('invalid-providers')
  return list
}
/** Resolve the fallback only when the locked configuration has no provider section. */
async function updateProvidersFile(fn: (list: DirectProviderConfig[]) => DirectProviderConfig[]) {
  return configQueue(async () => {
    // Resolve the mode in the same queue slot, before committing. Never reject a completed save over a later read.
    const shell = await readShellConfig().catch(() => { throw new Error(mt('main.providers.modeUnreadable')) })
    const mode = engineMode(shell)
    let list: DirectProviderConfig[] = []
    await updateHomeConfig((home) => {
      const sec = home.providers
      if (sec !== undefined && !Array.isArray(sec)) throw new Error('invalid-providers')
      list = fn(sec === undefined ? readLegacyProviders() : sec)
      home.providers = list
      return home
    })
    return { list, mode }
  })
}

// ── 环境检测 + 引导安装(首启向导;检测+用户确认后执行,绝不静默自动装)──────────────
interface EnvProbe {
  tool: string
  found: boolean
  version: string | null
  /** 缺失时的安装命令(按平台);经 env:check 登记,env:run 只认 opaque id——renderer 不能传任意命令。 */
  installId: string | null
  installCommand: string | null
  /** 缺失时的手动下载页(包管理器不在 / 一键装得慢时的退路)。 */
  downloadUrl: string | null
}

/** env:check 登记的可执行安装命令(id → command);env:run 仅从此表取,防 renderer 注入任意命令。 */
const pendingInstallCommands = new Map<string, string>()

/** 「中国大陆」网络下给引导安装子进程注入的镜像 env(brew/pip/npm;不写用户 dotfile,可逆)。 */
function chinaInstallEnv(): Record<string, string> {
  return {
    HOMEBREW_BOTTLE_DOMAIN: 'https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles',
    HOMEBREW_API_DOMAIN: 'https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles/api',
    HOMEBREW_BREW_GIT_REMOTE: 'https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/brew.git',
    HOMEBREW_CORE_GIT_REMOTE: 'https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/homebrew-core.git',
    PIP_INDEX_URL: 'https://pypi.tuna.tsinghua.edu.cn/simple',
    npm_config_registry: 'https://registry.npmmirror.com',
  }
}

/** 命令依赖的程序(winget/brew/apt-get/curl)在不在。只认「确实找不到」;超时、非零退出这类含糊情况一律当在 ——
 *  宁可让「安装」跑出一条错误日志,也别因为机器一时卡顿把能用的按钮藏掉(评审指出 probeVersion 是失败即判无)。
 *  Windows 用 where.exe:exit 1 = PATH 上没有;cmd /c 对缺失程序也只回 1,和程序自身报错分不开,所以不走 shell。 */
function programExists(prog: string): Promise<boolean> {
  const win = process.platform === 'win32'
  return new Promise((resolve) => {
    execFile(win ? 'where.exe' : prog, win ? [prog] : ['--version'], { timeout: 8000, env: envWithFullPath(), windowsHide: true },
      (err) => resolve(!err || (win ? (err as { code?: unknown }).code !== 1 : (err as { code?: unknown }).code !== 'ENOENT')))
  })
}

function probeVersion(cmd: string, args: string[], shell = process.platform === 'win32'): Promise<string | null> {
  return new Promise((resolve) => {
    // Windows:npm/docker/python 等多为 .cmd/.bat shim,execFile 不带 shell 无法执行(npm 根本没有 npm.exe)→ 一律
    // 误判「未装」。shell:true 交 cmd.exe 解析。args 全为硬编码常量(--version 等),无注入面。windowsHide 免弹窗。
    // 已知是 .exe 的绝对路径传 shell=false:cmd.exe 拼串会拆开带空格的安装路径、展开路径里的 %VAR%。
    const p = execFile(cmd, args, { timeout: 8000, env: envWithFullPath(), shell, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve(null)
      resolve(String(stdout || stderr).trim().split('\n')[0].slice(0, 80) || '(ok)')
    })
    p.on('error', () => resolve(null))
  })
}

async function runEnvCheck(): Promise<EnvProbe[]> {
  pendingInstallCommands.clear()
  const mirror = (await loadConfig()).mirror
  const probes: Array<{ tool: string; cmd: string; args: string[] }> = [
    { tool: 'node', cmd: 'node', args: ['--version'] },
    { tool: 'npm', cmd: 'npm', args: ['--version'] },
    { tool: 'python3', cmd: process.platform === 'win32' ? 'python' : 'python3', args: ['--version'] },
    // mac 不探 PATH 上的 git:那是 Apple 的 /usr/bin/git shim,没装 CLT 时一跑就弹「安装开发者工具」系统框。
    // 按 findGit 的口径找真 git(homebrew/CLT/Xcode),找不到就当没装(内置那份在下面顶上)。
    { tool: 'git', cmd: process.platform === 'darwin' ? findGit(envWithFullPath()) ?? '' : 'git', args: ['--version'] },
    // `--version` 只问客户端(docker.exe),不连 daemon:原来的 `version --format {{.Server.Version}}` 要查
    // daemon,Docker Desktop 没开/慢启动时会卡满 8s 超时并误报「未装」。检测存在性用客户端版本即可。
    { tool: 'docker', cmd: 'docker', args: ['--version'] },
  ]
  const out: EnvProbe[] = []
  // 命令依赖的程序(winget/brew/apt-get/curl)本身不在,就不给「安装」—— 只给下载页。每次检测只探一次。
  const programOk = new Map<string, Promise<boolean>>()
  const programAvailable = (command: string): Promise<boolean> => {
    const prog = requiredProgram(command)
    if (!programOk.has(prog)) programOk.set(prog, programExists(prog))
    return programOk.get(prog)!
  }
  const versions = await Promise.all(probes.map((p) => p.cmd ? probeVersion(p.cmd, p.args) : null))
  for (const [i, p] of probes.entries()) {
    const version = versions[i]
    // npm 跟随 node 装,无独立安装命令
    let installCommand = version === null && p.tool !== 'npm' ? installCommandFor(p.tool, process.platform, mirror) : null
    if (installCommand && !(await programAvailable(installCommand))) installCommand = null
    let installId: string | null = null
    if (installCommand) {
      installId = `env_${p.tool}_${Date.now().toString(36)}`
      pendingInstallCommands.set(installId, installCommand)
    }
    const downloadUrl = version === null ? downloadUrlFor(p.tool, process.platform, mirror) : null
    out.push({ tool: p.tool, found: version !== null, version, installId, installCommand, downloadUrl })
  }
  // 内置 Python:默认 pythonMode=bundled 时 agent 用内置解释器,故 python 视为已满足(展示内置版本、无需系统安装)。
  const pyBin = bundledPythonBin()
  if (pyBin) {
    const v = await probeVersion(pyBin, ['--version'])
    const idx = out.findIndex((o) => o.tool === 'python3')
    const entry: EnvProbe = { tool: 'python3', found: true, version: `${v || 'Python'} · bundled`, installId: null, installCommand: null, downloadUrl: null }
    if (idx >= 0) out[idx] = entry; else out.push(entry)
  }
  /** 系统那份没探到才用内置顶上(系统已有 → 保留它的版本号,内置只是兜底)。 */
  const useBundled = async (tool: string, bin: string): Promise<void> => {
    const idx = out.findIndex((o) => o.tool === tool)
    if (idx < 0 || out[idx].found || !existsSync(bin)) return
    const v = await probeVersion(bin, ['--version'])
    out[idx] = { tool, found: true, version: `${v || tool} · bundled`, installId: null, installCommand: null, downloadUrl: null }
  }
  // 内置 Node:系统没装时 agent 的 PATH 里仍有这份内置 node/npm(backendManager 追加在 PATH 末尾),
  // 所以「未检测到」是谎报。系统装了就照旧显示系统那份 —— 内置只是兜底,不抢版本。
  const nodeRt = resolveBundledNode()
  if (nodeRt) {
    await useBundled('node', nodeRt.nodeBin)
    await useBundled('npm', nodeRt.npmBin)
  }
  // 内置 git:同上只兜底(Windows 追加在 PATH 末尾;mac 只在 PATH 查到的 git 不能用时前置,见 withBundledGit)。
  // 比 Node 严一格:得真跑通 --version 才算有 —— 文件在、起不来(权限丢了 / 被拦)时照旧报未装、留着安装建议。
  const gitRt = resolveBundledGit()
  const gitIdx = out.findIndex((o) => o.tool === 'git')
  if (gitRt && gitIdx >= 0 && !out[gitIdx].found) {
    // 不走 shell:Windows 上它是确定的 git.exe,mac 上是带 shebang 的包装脚本,都能直接 execFile
    const v = await probeVersion(gitRt.gitBin, ['--version'], false)
    if (v) out[gitIdx] = { tool: 'git', found: true, version: `${v} · bundled`, installId: null, installCommand: null, downloadUrl: null }
  }
  // tangu CLI:App 启动时自装的终端命令(report-only,无安装按钮——ensureCliInstalled 每次启动自愈)。
  const shim = join(tanguHomeDir(), 'bin', process.platform === 'win32' ? 'tangu.cmd' : 'tangu')
  out.push({
    tool: 'tangu',
    found: existsSync(shim),
    version: existsSync(shim) ? `CLI · v${app.getVersion()}` : null,
    installId: null,
    installCommand: null,
    downloadUrl: null,
  })
  return out
}

/** 持久化配置(userData/tangu-desktop-config.json)。 */
interface TanguStoredConfig {
  /** managed=自动托管内置后端;external=连接外部 tangu-server。
   *  (历史:v1 曾有 mode='unit' attach 远端;v2 换成 B 端渲染后废除,loadConfig 把遗留值迁回 managed。) */
  mode: 'managed' | 'external'
  backendUrl: string // external 模式
  /** external 模式的 bearer。P1-K5 起落盘在 device-secrets.json(safeStorage),不在 shell 文件里;loadConfig 解密回填。 */
  token: string
  /** 「允许其他设备连接本机」:开=起 unitWeb(局域网面)+ 云端设备通道(需登录;住在 Forsion Extend)。
   *  本机在名册里的设备配对凭据(unitHostId + unitHostSecret)P1-K5 起只在 device-secrets.json 的 unitPairing 槽里,
   *  不进这份配置 —— 渲染层读不到、写不进。 */
  unitHostEnabled: boolean
  /** unitWeb 服务端口(0=未定;首次启动选定后回写,保持稳定便于手输 IP 直连)。 */
  unitWebPort: number
  /** 本机安装实例 id(/unit/meta 自证身份,防 DHCP 换主后把别人的 Forsion 当成这台)。 */
  unitInstanceId: string
  /** 已配对设备(T1 局域网直连;令牌只存 hash,可在切换器里回收)。 */
  unitPairedDevices: PairedDevice[]
  /** P2P 直连的 STUN 服务器(空=内置国内可达缺省)。纯连接基建,刻意不进 UNIT_CONFIG_RW(unitConfigFace.ts)。 */
  unitP2pStun: string[]
  modelId: string
  /** 辅助模型 · LLM(后台/特殊 agent 用;落 config.json models.background;缺省=跟随 app 级槽)。 */
  backgroundModelId: string
  imageModelId: string
  /** 默认视频模型(generate_video 出单时用;落 config.json models.video;缺省 = 云端默认)。 */
  videoModelId: string
  /** 辅助模型 · 图像识别(主模型无原生视觉时的看图兜底 + 非聊天识图;落 config.json models.vision)。 */
  visionModelId: string
  /** 图像识别何时介入:auto(仅主模型无视觉)/ always(所有图先转文字)/ off。落 config.json models.visionMode。 */
  visionMode: 'auto' | 'always' | 'off'
  /** 辅助模型 · 翻译(笔记里的「翻译」与插件 ctx.tangu.translate 用;落 config.json models.translate;缺省=跟聊天当前模型)。 */
  translateModelId: string
  /** 辅助模型 · 补全(插件 ctx.tangu.fim 的行内补全用;落 config.json models.fim;缺省 = 目录里第一个补全模型)。 */
  fimModelId: string
  /** 派出去的子代理默认用的模型(落 config.json models.subagent;空 = 跟当前会话)。引擎 services/subAgentModels.ts 读。 */
  subagentModelId: string
  /** 额度用完时改用的模型(落 config.json models.quotaFallback;空 = 停下报错)。引擎 llm/quotaRelay.ts 读。 */
  quotaFallbackModelId: string
  /** 换之前先问我(models.quotaFallbackAsk):开着时停在失败卡上让人选。 */
  quotaFallbackAsk: boolean
  /** 同一通道同时在飞的模型请求上限(models.channelConcurrency;0 = 没设,引擎按 3)。 */
  channelConcurrency: number
  /** 默认语音识别模型 id(语音输入转写用;持久化到 config.json asr.modelId;缺省=跟随 app 级 asr 默认)。 */
  asrModelId: string
  /** 语音输入偏好后端:local=本地 SenseVoice(需下载);cloud=自带-key/Forsion 云端。缺省 cloud。 */
  asrBackend: 'local' | 'cloud'
  /** 上次用的审批档 / 思考档:渲染层新建会话时据此起步(纯 UI 记忆,不进 config.json 段)。 */
  lastApprovalMode: 'readonly' | 'auto-edit' | 'full-auto' | 'custom'
  lastThinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | ''
  /** 按 Agent 记的思考档(work;slug → 档位,纯渲染层 UI 记忆)。 */
  lastThinkingByAgent: Record<string, string>
  /** chat 模式的思考档记忆(按 preset 分槽,与 lastThinkingLevel 互不污染)。 */
  lastChatThinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | ''
  /** 上次在 work 会话里停在 Ultra 档(与 lastThinkingLevel='max' 同写;纯渲染层 UI 记忆)。 */
  lastUltra: boolean
  /** 上次的 Fast 开关(新会话照它起步;纯渲染层 UI 记忆)。 */
  lastFast: boolean | 'ultra'
  cloudUrl: string // managed:传给 tangu-server 的 Forsion 云端
  sandbox: 'auto' | 'docker' | 'none'
  hostSandbox?: HostSandboxConfig
  /** Python 来源:bundled=内置解释器(默认,免装/隔离);system=用系统已装 python。 */
  pythonMode: 'bundled' | 'system'
  /** 网络镜像:china=中国大陆镜像源(pip/npm/git + 市场 github 下载);default=直连。 */
  mirror: 'default' | 'china'
  /** 「Tangu 默认工作区」本地目录(空=按 ~/Tangu 兜底);新建本机会话默认 cwd。 */
  defaultWorkspaceDir: string
  browserEnabled: boolean
  browserEngine: 'auto' | 'chrome' | 'lightpanda'
  browserSearchEngine: 'duckduckgo' | 'bing' | 'google' | 'baidu'
  browserAllowPrivateUrls: boolean
  browserCommandTimeoutMs: number
  /** 本地记忆/日志是否自动同步 Forsion Brain(默认 false=仅手动)。 */
  forsionSyncEnabled: boolean
  /** 上次成功同步时刻(epoch ms)。 */
  forsionLastSyncedAt: number
  forsionSyncAccountId?: string | null
  /** 笔记(Amadeus)拖入附件存放方式:attachments=同目录 attachments/;same=与笔记同目录;vault=固定文件夹。 */
  notesAttachmentMode: 'attachments' | 'same' | 'vault'
  /** notesAttachmentMode==='vault' 时的 vault 相对文件夹(如 "assets")。 */
  notesAttachmentFolder: string
  /** 导入文件是否默认开启预览(![[file]] 形式);false=插入 [名](路径) 链接。 */
  notesImportPreview: boolean
  /** 日记(每日笔记)所在 vault 相对文件夹;'' = vault 根。 */
  notesDailyFolder: string
  /** 打开 v3 笔记时是否升级为 v4 纯 md 格式(默认关:手机端装机闸未确认前不写出 v4)。 */
  notesUpgradeV4: boolean
  /** `[[ ]]` 补全是否收录附件与数据库;关=只补全笔记。默认开。 */
  notesWikiIncludeFiles: boolean
  /** 朗读(TTS)模型 id(<providerId>/<model> 或某 provider ttsModelIds 命中);'' = 未启用,聊天不显示朗读按钮。 */
  ttsModelId: string
  /** 朗读音色 id(provider 特定,如 'alloy');'' = 不传该参数(OpenAI 等部分服务必填音色)。 */
  ttsVoice: string
  /** 朗读语速 0.5–2。 */
  ttsSpeed: number
  /** 新回复完成后自动朗读(仅当前活跃会话)。 */
  ttsAutoSpeak: boolean
  /** 实时语音通话模型:<providerId>/<model>(自带百炼 key)或 Forsion 云端的实时模型 id;'' = 未启用。存 config.json tts.realtimeModel。 */
  realtimeModelId: string
  /** 只读、不落盘:用户从没动过「语音通话」(config.json 里没有 tts.realtimeModel 这个键)。这时界面替他定缺省 ——
   *  装了 Forsion Extend 且已登录就默认开、用云端模型;一旦开关 / 选过模型(含关掉 → 写 ''),就按他选的来。 */
  realtimeModelUnset: boolean
  ttsModelUnset: boolean
  /** 实时通话音色;'' = 引擎按模型家族给缺省(Omni=Tina,Qwen-Audio=longanqian)。存 tts.realtimeVoice。 */
  realtimeVoice: string
  voiceCallMode: VoiceCallMode | null
  /** 记录应用内活动日志(~/.forsion/activity;Muse 数据源+bug 排查导出);关=停止新记录。 */
  activityLogEnabled: boolean
  /** 电脑历史(electron/computerHistory.ts):订阅 CU helper 记录全机 App / 标题 / URL / 输入差分,落 <forsionHome>/computer-history。
   *  默认关(显式同意才开);不在开发者选项里。 */
  computerHistoryEnabled: boolean
  /** 暂停到的时刻(epoch ms);null = 没暂停。到点自动恢复。 */
  computerHistoryPausedUntil: number | null
  /** 用户排除表:bundle id + 域名(含子域)。随订阅下发给 helper。 */
  computerHistoryExclude: { apps: string[]; domains: string[] }
  /** 对外 MCP 端点:开=主进程起本地 HTTP MCP server,外部 agent(Claude Code)可调桌面能力。默认关(信任边界,显式开启)。 */
  mcpEnabled: boolean
  /** 前台窗口采样接缝(electron/activeWindow.ts):开=插件可读「现在焦点在哪个 app」。
   *  默认关,且入口只在开发者选项 —— 同 mcpEnabled 的信任边界纪律,必须用户显式开启。 */
  activeWindowEnabled: boolean
  /** 「插件拓展」:开 = 收带 `extends` 的拓展包(apiVersion 2)。桌面缺省开,关着时拓展包按接口不兼容处理、代码不读。
   *  主进程启动时读一次(pluginAddonsFlag.ts),拨了要重启才生效 —— 插件门禁与每个窗口的命令登记处必须看同一个值。 */
  pluginAddonsEnabled: boolean
  /** 「拓展带自己的工具和技能」:开 = 拓展包可以带 tangu-plugins/、skills/,主窗口按拓展状态把在跑的点名给引擎。**缺省关**,
   *  设置页没有这个开关;只在「插件拓展」也开着时算开。启动时读一次(pluginAddonsFlag.ts),拨了要重启才生效。 */
  pluginAddonEngineEnabled: boolean
  /** 「稳定位置」:原插件用 `ctx.ext` 登记位置、拓展用 `ctx.base.point()` 接上。桌面缺省开,设置页没有这个开关;
   *  下面三项缺省关。都只在「插件拓展」也开着时算开,启动时读一次。 */
  pluginAddonPointsEnabled: boolean
  pluginAddonPointSuggestionsEnabled: boolean
  pluginAddonReplaceEnabled: boolean
  pluginAddonDeepEnabled: boolean
  /** 有会话运行时阻止电脑闲置休眠(electron/keepAwake.ts)。默认关。 */
  keepAwakeWhileRunning: boolean
  /** 应用退出 / 更新 / 引擎重启时没做完的任务,下次引擎启动时自动接着做(中断任务续跑方案 B;经 TANGU_AUTO_RESUME 交给引擎)。默认开。 */
  autoResumeInterrupted: boolean
  /** 点主窗 X 时:'ask' 先问(缺省)/ 'tray' 隐藏到托盘 / 'quit' 真退出(electron/closeAction.ts)。 */
  closeAction: CloseAction
  /** Agent Desk 演出面板:聊天右侧 agent 展示区(编辑自动上台 + desk_present/desk_screenshot 工具)。
   *  2026-07-26 转正,默认**开**——只有显式关过的人才有 false 落盘(saveConfig 只写 patch 里出现的键,
   *  没碰过开关的装机读的是这里的默认值,改默认即生效,不需要迁移)。 */
  agentDeskEnabled: boolean
  /** 任务概览里点来源/产物文件时开在哪:新标签页(默认)或 Agent Desk 演出格。 */
  summaryOpenIn: 'tab' | 'desk'
  /** 在插件页停用的内置包主进程半身(Forsion Extend):开机装载前读,改了要重启才生效(builtinPlugins.ts 的开关名单)。 */
  disabledBundles: string[]
}

/**
 * 内置默认 Forsion 云端(大脑 brain API)。全新安装(无保存配置/无登录凭证/无 env)即指向生产环境,
 * 无需任何 .env 或环境变量。覆盖优先级见 loadConfig:
 *   已存配置 cloudUrl > 环境变量 TANGU_CLOUD_URL(含 ~/.tangu/.env)> 上次登录记忆 > 此默认。
 * 自建/私有部署改 ~/.tangu/.env 的 TANGU_CLOUD_URL 即可覆盖(打包二进制不读仓库里的 .env)。
 */
const DEFAULT_CLOUD_URL = 'https://api.forsion.net'

const DEFAULT_CONFIG: TanguStoredConfig = {
  mode: 'external', // 占位:生效的值由 loadConfig 里的 engineMode() 定(盘上没写 mode 时多半是 managed)
  backendUrl: 'http://localhost:8787',
  token: '',
  unitHostEnabled: false,
  unitWebPort: 0,
  unitInstanceId: '',
  unitPairedDevices: [],
  unitP2pStun: [],
  modelId: '',
  backgroundModelId: '',
  imageModelId: '',
  videoModelId: '',
  visionModelId: '',
  visionMode: 'auto',
  translateModelId: '',
  fimModelId: '',
  subagentModelId: '',
  quotaFallbackModelId: '',
  quotaFallbackAsk: false,
  channelConcurrency: 0,
  asrModelId: '',
  asrBackend: 'cloud',
  lastApprovalMode: 'auto-edit',
  lastThinkingLevel: '',
  lastThinkingByAgent: {},
  lastChatThinkingLevel: '',
  lastUltra: false,
  lastFast: false,
  cloudUrl: '',
  sandbox: 'auto',
  hostSandbox: { mode: 'off', network: 'deny' },
  pythonMode: 'bundled',
  mirror: 'default',
  defaultWorkspaceDir: '',
  browserEnabled: true,
  browserEngine: 'auto',
  browserSearchEngine: 'duckduckgo',
  browserAllowPrivateUrls: false,
  browserCommandTimeoutMs: 30000,
  forsionSyncEnabled: false,
  forsionLastSyncedAt: 0,
  notesAttachmentMode: 'attachments',
  notesAttachmentFolder: 'assets',
  notesImportPreview: true,
  notesDailyFolder: '',
  notesUpgradeV4: true, // 2026-08-14 默认开(用户拍板);显式 false 才关
  notesWikiIncludeFiles: true,
  ttsModelId: '',
  ttsVoice: '',
  ttsSpeed: 1,
  ttsAutoSpeak: false,
  realtimeModelId: '',
  realtimeModelUnset: true,
  ttsModelUnset: true,
  realtimeVoice: '',
  voiceCallMode: 'realtime',
  activityLogEnabled: true,
  computerHistoryEnabled: false,
  computerHistoryPausedUntil: null,
  computerHistoryExclude: { apps: [], domains: [] },
  mcpEnabled: false,
  activeWindowEnabled: false,
  pluginAddonsEnabled: true,
  pluginAddonEngineEnabled: false,
  ...readAddonFeatures(),
  pluginAddonPointsEnabled: true,
  keepAwakeWhileRunning: false,
  autoResumeInterrupted: true,
  closeAction: 'ask',
  agentDeskEnabled: true,
  summaryOpenIn: 'tab',
  disabledBundles: [],
}

/** 默认工作区目录(配置未填时兜底)。10-29 起会话目录和智库分开:新用户落 `~/Forsion/Sessions`
 *  (dev→~/Forsion-Dev/Sessions)。老用户不动:08-03 起旧版把会话放在本地库的 Sessions/ 并每次建好它,
 *  库里已有这个文件夹就照旧用(看第一个库,不跟切库走);再老的、存在**真实** ~/Tangu 目录(迁移软链不算)
 *  的沿用 ~/Tangu。best-effort 创建。 */
async function ensureDefaultWorkspaceDir(stored: TanguStoredConfig): Promise<string> {
  let dir = stored.defaultWorkspaceDir?.trim()
  if (!dir) {
    // 取本地同步库而非 lastVault:活动侧可能是云镜像。
    // ponytail: 新用户自己在库里建了个叫 Sessions 的文件夹会被当成老用户,真撞上再记标记位
    const vault = syncVaultRoot(await readAmadeusConfig())
    const old = vault && join(vault, 'Sessions')
    if (old && (await stat(old).then((s) => s.isDirectory()).catch(() => false))) dir = old
  }
  if (!dir && LOCAL_UNIT) dir = join(forsionWorkspaceDir(), 'Sessions') // 文件夹 Unit 不认家目录里的老 ~/Tangu(那是默认那台的)
  if (!dir) {
    const legacy = join(app.getPath('home'), 'Tangu')
    const isRealLegacyDir = await lstat(legacy).then((s) => s.isDirectory() && !s.isSymbolicLink()).catch(() => false)
    dir = isRealLegacyDir ? legacy : join(forsionWorkspaceDir(), 'Sessions')
  }
  await mkdir(dir, { recursive: true }).catch(() => {})
  return dir
}

// desktop-shell 专属键(留 userData/tangu-desktop-config.json):连哪个后端 + 同步开关。CLI 无此概念。
// 其余键(cloud/sandbox/workspace/browser/wechat)以 ~/.tangu/config.json 各段为权威,落盘亦写那里。
const SHELL_KEYS: Array<keyof TanguStoredConfig> = [
  'mode', 'backendUrl', // token 不在这里(P1-K5):进 device-secrets.json,见 writeConfigPatch
  'unitHostEnabled', 'unitWebPort', 'unitInstanceId', 'unitPairedDevices', 'unitP2pStun', // 设备互联(本机 Unit 侧状态;配对密钥在 device-secrets.json)

  'pythonMode', 'mirror', // 桌面专属(内置 python 是桌面才有的能力;镜像经后端 env 注入,不落 config.json 段)
  'activityLogEnabled', // 桌面专属(活动日志由 main 落盘)
  'computerHistoryEnabled', 'computerHistoryPausedUntil', 'computerHistoryExclude', // 桌面专属(电脑历史由 main 订阅 helper 并落盘)
  'mcpEnabled', // 桌面专属(对外 MCP 端点由 main 起停)
  'activeWindowEnabled', // 桌面专属(前台窗口采样由 main 探)
  'pluginAddonsEnabled', // 桌面专属(插件拓展的门禁在 main 的插件装载器,启动时读一次)
  ...ADDON_FEATURE_KEYS,
  'pluginAddonEngineEnabled', // 桌面专属(拓展的工具和技能,缺省关,启动时读一次)
  'keepAwakeWhileRunning', // 桌面专属(powerSaveBlocker 由 main 持有)
  'autoResumeInterrupted', // 桌面专属(拉起托管引擎时经 TANGU_AUTO_RESUME 注入;CLI / TUI 自己的引擎不读这里)
  'closeAction', // 桌面专属(主窗关闭钮由 main 拦)
  'agentDeskEnabled', // 桌面专属(Agent Desk 演出面板开关,纯渲染层 UI)
  'summaryOpenIn', // 桌面专属(任务概览的文件打开去处,纯渲染层 UI)
  'disabledBundles', // 桌面专属(内置包主进程半身由 main 开机装载)
  'lastApprovalMode', 'lastThinkingLevel', 'lastThinkingByAgent', 'lastChatThinkingLevel', 'lastUltra', 'lastFast', // 桌面专属(新会话起步档位的记忆,纯渲染层 UI;chat 单独一槽)
]
// 文件名是与引擎的契约(电脑历史第二道闸经 FORSION_DESKTOP_CONFIG 读它,见 shared/computerHistory.ts),改名三处同步
const configPath = (): string => join(app.getPath('userData'), COMPUTER_HISTORY_DESKTOP_CONFIG_FILE)

/** 前台窗口采样开关的**内存镜像**(真源 = config.activeWindowEnabled;启动时读一次,config:set 里跟着刷)。
 *  默认 false:配置读失败、或这行还没跑到,都必须是「关」。 */
let activeWindowOn = false
/** 采样门面:开关 + 缓存下限 + idle 都在 activeWindow.ts 里,这里只把宿主能力喂进去。 */
const sampleActiveWindow = createSampler({
  isEnabled: () => activeWindowOn,
  probe: nativeProbe,
  // getSystemIdleTime 在某些 linux 会话下会抛;拿不到就当「没挂机」(0),不让它拖垮采样。
  idleSeconds: () => { try { return powerMonitor.getSystemIdleTime() } catch { return 0 } },
  now: () => Date.now(),
  platform: process.platform,
})

/** 「有会话运行时不休眠」开关的内存镜像(真源 = config.keepAwakeWhileRunning),同 activeWindowOn 默认关。 */
let keepAwakeOn = false
const keepAwake = createKeepAwake({
  isEnabled: () => keepAwakeOn,
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: (id) => powerSaveBlocker.stop(id),
})

// P1-K4 ── 「允许远程会话」开关 / 调用方首次本机确认 / 远程会话最高审批档(electron/remoteSessions.ts)。
// 只管 unitWeb 的 /engine(G9);开关与信任落 userData/remote-sessions.json,审批档只写 config.json 的 remote.maxApprovalMode。
// init 在 deviceSecrets.init 之后(K5 门控要有状态);isLocked 接 K2 的 remoteSafety(R-26:锁定时不弹首次确认)。
const remoteSessions = createRemoteSessions({
  file: () => join(app.getPath('userData'), REMOTE_SESSIONS_FILE),
  unitHostEnabled: async () => readShellConfig().then((shell) => shell.unitHostEnabled === true, () => false),
  readCap: async () => normalizeCap((await readHomeConfig()).remote?.maxApprovalMode),
  writeCap: (m) => configQueue(() => updateHomeConfig((home) => withRemoteCap(home, m))),
  accountId: () => { const c = loadTanguCreds(); return forsionAccountId(c.cloudUrl || '', c.token || '') },
  lookupUnit: async (unitId) => lookupRosterUnit({ base: (await loadConfig()).cloudUrl, token: loadTanguCreds().token || '' }, unitId),
  confirm: async (opts, signal) => {
    showMainWindow()
    // ⚠️ 必须挂父窗(同 confirmPair):无父的 showMessageBox 在 mac 上冻住主循环 → unitWeb / 引擎代理全挂;拿不到窗就不弹
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (!win) return null
    const r = await dialog.showMessageBox(win, { ...opts, signal })
    return signal.aborted ? null : r.response === 0
  },
  permitted: () => deviceSecrets.remoteSessionsPermitted(),
  // P1-K2(R-26):remoteSafety 在下方定义,经 thunk 互引(不成环);K4 自己 try/catch → 读不出按锁定
  isLocked: () => (PRODUCT.agentBackend ? remoteSafety.isLocked() : false),
  onChanged: (view) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('remoteSessions:changed', view)
  },
  log: (m) => console.log(m),
})

// P1-K2 ── 急停 + 远程锁定 + 远程活动指示(electron/remoteSafety.ts)。锁状态独占 userData/remote-lock.json(引擎经
// FORSION_REMOTE_LOCK_FILE 每次现读);unitWeb 读内存镜像。backend / mainWindow 在下方定义 → 这里一律惰性 thunk。
// 设置 → 快捷键录制 / 按键查找期间挂起全局快捷键(主人:Mini、急停;见 globalHotkeyPause.ts)
const globalHotkeyPause = createGlobalHotkeyPause({ log: (m) => console.log(m) })
const remoteSafety = createRemoteSafety({
  file: () => join(app.getPath('userData'), REMOTE_LOCK_FILE),
  engine: () => { const st = backend.getStatus(); return { url: st.state === 'ready' ? st.url : null, token: backend.getToken() } },
  // 急停控制器各份都有(文件夹 Unit 的引擎有自己的远程会话);全局热键是整机的,只有默认那台注册 —— 别的份注册函数恒回 false(设置页显示热键不可用)
  shortcuts: { register: (acc, cb) => (MACHINE_OWNER ? globalShortcut.register(acc, cb) : false), unregister: (acc) => globalShortcut.unregister(acc) },
  notify: (title, body) => { notifySystem({ title, body }) },
  refreshTray: (ind) => { refreshTrayMenu(); setTrayIndicator(ind.title, ind.tooltip) },
  keepAwake,
  systemAuth: createSystemAuth({
    platform: process.platform,
    touchId: { can: () => systemPreferences.canPromptTouchID(), prompt: (reason) => systemPreferences.promptTouchID(reason) },
    isAdmin: () => new Promise((res) => execFile('id', ['-Gn'], (err, out) => res(!err && /(^|\s)admin(\s|$)/.test(String(out))))),
    osascript: (script) => new Promise((res) => execFile('osascript', ['-e', script], (err, _out, stderr) => res(err
      ? { ok: false, spawnError: (err as NodeJS.ErrnoException).code === 'ENOENT', stderr: String(stderr || err.message) }
      : { ok: true }))),
    confirm: async () => {
      showMainWindow()
      // ⚠️ 必须挂父窗(同 confirmPair / K4 confirm):无父的 showMessageBox 在 mac 上冻住主循环;拿不到窗就不弹(= 取消)
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      if (!win) return null
      const r = await dialog.showMessageBox(win, {
        type: 'warning', title: mt('main.remoteSafety.auth.dialogTitle'), message: mt('main.remoteSafety.auth.dialogMessage'),
        detail: mt('main.remoteSafety.auth.dialogDetail'), buttons: [mt('main.remoteSafety.auth.unlock'), mt('main.remoteSafety.auth.cancel')],
        defaultId: 1, cancelId: 1, noLink: true,
      })
      return r.response === 0
    },
    passwordPrompt: () => mt('main.remoteSafety.auth.dialogMessage'),
    log: (m) => console.log(m),
  }),
  lang: () => trayLang(),
  remoteCapable: () => remoteSessions.isEnabled(), // R-11
  trustedCallerLabel: (id) => remoteSessions.trustedCaller(id)?.name ?? null, // R-11
  mac: process.platform === 'darwin',
  log: (m) => console.log(m),
})
remoteSafety.onChange((st) => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('remoteSafety:changed', st)
})
/** 托盘「更改快捷键…」:主窗前置 + 打开设置浮窗的「远程会话」页(K2 面板经 K4 的扩展槽挂在那页末尾)。 */
function openRemoteSafetySettings(): void {
  showMainWindow()
  openFloatingPanel({ id: 'settings', title: mt('main.remoteSafety.settingsTitle'), builtin: 'settings', params: { tab: 'remote-sessions', skillKey: null, nonce: Date.now() } }) // nonce:设置窗口开着、停在别的页时也落得回来(同渲染层 openSettings)
}

const engineMode = (shell: Parameters<typeof resolveEngineMode>[0]) =>
  resolveEngineMode(shell, { engineAvailable: !!PRODUCT.agentBackend && !SANDBOX, envBackendUrl: process.env.TANGU_BACKEND_URL })

/** Same rule as loadConfig, read synchronously; a missing or unreadable config or an unknown mode fences legacy cutover. */
function cutoverEngine() {
  if (!PRODUCT.agentBackend || SANDBOX) return 'external'
  try {
    const shell: unknown = JSON.parse(readFileSync(configPath(), 'utf8'))
    return shell && typeof shell === 'object' && !Array.isArray(shell) && engineMode(shell) === 'managed' ? 'local' : 'external'
  } catch { return 'external' }
}

async function readShellConfig(): Promise<Partial<TanguStoredConfig>> {
  let cur: Partial<TanguStoredConfig> = {}
  try {
    const parsed: unknown = JSON.parse(await readFile(configPath(), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid desktop configuration')
    cur = parsed as Partial<TanguStoredConfig>
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    const entryExists = await lstat(configPath()).then(() => true, (err: NodeJS.ErrnoException) => err.code !== 'ENOENT')
    if (entryExists) throw e // A broken link is unreadable rather than a new profile.
  }
  // 首启从旧 desktop 迁移:本端 shell 配置无 mode(从未初始化)→ 依次尝试旧目录继承连接设置
  // (mode=managed + 云 token + 同步/工作区等)。tangu-agent-desktop2 = 2.4.0 包名 Forsion 化前的
  // dev userData 目录(打包版 userData 走 productName「Forsion」,不受包名影响);tangu-agent-desktop = 1.0。
  if (!cur.mode) {
    for (const legacyDir of ['tangu-agent-desktop2', 'tangu-agent-desktop']) {
      try {
        const legacyPath = join(app.getPath('userData'), '..', legacyDir, 'tangu-desktop-config.json')
        const legacy = JSON.parse(await readFile(legacyPath, 'utf8')) as Partial<TanguStoredConfig>
        if (legacy.mode) {
          const seeded = { ...legacy, ...cur } // 本端已显式设的键优先
          // 落盘一次,此后与旧目录解耦。这条经 loadConfig 走、排不进 configQueue(唯一临时名只保证不写坏文件,不防内容回退);
          // 正常启动时首次播种在 migrateCloudTokenToAuthJson 里就 await 完了,早于 IPC 注册,碰不上并发写
          await writePrivateJson(configPath(), seeded)
          return seeded
        }
      } catch { /* 该旧目录无配置 → 试下一个 */ }
    }
  }
  return cur
}

/**
 * 渲染端契约的完整 StoredDesktopConfig:`...shell` 提供所有旧键的回落(老用户零回退),
 * config.json 各段(存在即权威)覆盖其上 → 唯一真源在 config.json,desktop 文件仅兜底 + 存 shell 键。
 */
async function loadConfig(): Promise<TanguStoredConfig> {
  const shell = await readShellConfig().catch(() => undefined)
  const home = await readHomeConfig()
  const cloud = home.cloud || {}, browser = home.browser || {}, notes = home.notes || {}, tts = home.tts || {}, asr = home.asr || {}
  const auxModels = home.models || {} // 辅助模型段(引擎侧 specialAgentsConfig / visionService 读同一段)
  const merged: TanguStoredConfig = {
    ...DEFAULT_CONFIG,
    ...shell, // 旧 desktop 文件:既给 shell 键,也作未迁移段的回落
    // Only a known, unset preference gets the desktop default. Sandbox launchers opt in explicitly.
    pluginAddonsEnabled: preferenceOr(shell, 'pluginAddonsEnabled', !SANDBOX && DEFAULT_CONFIG.pluginAddonsEnabled),
    // 只认字面量 true:缺省关,没写 / 读不到 = 关
    pluginAddonEngineEnabled: !!shell && shell.pluginAddonEngineEnabled === true,
    ...readAddonFeatures(shell),
    pluginAddonPointsEnabled: preferenceOr(shell, 'pluginAddonPointsEnabled', !SANDBOX && DEFAULT_CONFIG.pluginAddonPointsEnabled),
    ...(home.cloud !== undefined ? { cloudUrl: cloud.url || '', modelId: cloud.defaultModel || '' } : {}),
    ...(home.sandbox !== undefined ? { sandbox: home.sandbox } : {}),
    hostSandbox: normalizeHostSandboxConfig(home.hostSandbox),
    ...(home.workspace !== undefined ? { defaultWorkspaceDir: home.workspace } : {}),
    ...(home.browser !== undefined ? {
      browserEnabled: browser.enabled !== false, browserEngine: browser.engine || 'auto',
      browserSearchEngine: browser.searchEngine || 'duckduckgo', browserAllowPrivateUrls: !!browser.allowPrivateUrls,
      browserCommandTimeoutMs: browser.commandTimeoutMs || 30000,
    } : {}),
    ...(home.notes !== undefined ? {
      notesAttachmentMode: notes.mode || 'attachments',
      notesAttachmentFolder: notes.folder || 'assets',
      notesImportPreview: notes.preview !== false,
      notesDailyFolder: notes.dailyFolder || '',
      notesUpgradeV4: notes.upgradeV4 !== false, // 未配置=开(Codex P1:=== true 会把默认物化成关)
      notesWikiIncludeFiles: notes.wikiIncludeFiles !== false,
    } : {}),
    ...(home.tts !== undefined ? {
      ttsModelId: tts.modelId || '',
      ttsVoice: tts.voice || '',
      ttsSpeed: typeof tts.speed === 'number' ? tts.speed : 1,
      ttsAutoSpeak: !!tts.autoSpeak,
      realtimeModelId: tts.realtimeModel || '',
      realtimeVoice: tts.realtimeVoice || '',
    } : {}),
    voiceCallMode: readVoiceCallMode(home.tts),
    realtimeModelUnset: tts.realtimeModel === undefined,
    ttsModelUnset: tts.modelId === undefined,
    ...(home.asr !== undefined ? { asrModelId: asr.modelId || '', asrBackend: asr.backend === 'local' ? 'local' : 'cloud' } : {}),
    ...(home.models !== undefined ? {
      backgroundModelId: auxModels.background || '',
      imageModelId: auxModels.image || '',
      videoModelId: auxModels.video || '',
      visionModelId: auxModels.vision || '',
      translateModelId: auxModels.translate || '',
      fimModelId: auxModels.fim || '',
      subagentModelId: typeof auxModels.subagent === 'string' ? auxModels.subagent : '',
      quotaFallbackModelId: typeof auxModels.quotaFallback === 'string' ? auxModels.quotaFallback : '',
      quotaFallbackAsk: auxModels.quotaFallbackAsk === true,
      channelConcurrency: Number.isInteger(auxModels.channelConcurrency) && auxModels.channelConcurrency > 0 ? auxModels.channelConcurrency : 0,
      visionMode: auxModels.visionMode === 'always' || auxModels.visionMode === 'off' ? auxModels.visionMode : 'auto',
    } : {}),
  }
  merged.mode = engineMode(shell)
  // P1-K5:设备密钥不在 shell 配置里了。降级旧版本写回来的残留也别让它经 `...shell` 进 config:get(渲染层)/ 设备页;
  // external token 从加密存储解密回填(槽空不碰加密后端;锁定 = '')。
  delete (merged as unknown as Record<string, unknown>).unitHostId
  delete (merged as unknown as Record<string, unknown>).unitHostSecret
  merged.token = await deviceSecrets.externalToken()
  // Account credentials and their server form one identity. A remembered endpoint
  // from settings must never send an active account's token to another server.
  const accountCreds = loadTanguCreds()
  if (accountCreds.token && accountCreds.cloudUrl) merged.cloudUrl = accountCreds.cloudUrl
  Object.assign(merged, loadAccountCloudSettings(accountCreds))
  merged.forsionSyncAccountId = forsionAccountId(accountCreds.cloudUrl || '', accountCreds.token || '')
  // 环境变量兜底:TANGU_CLOUD_URL(managed/登录默认)、TANGU_BACKEND_URL(external 外部地址)。
  if (!merged.cloudUrl) {
    merged.cloudUrl = process.env.TANGU_CLOUD_URL || loadTanguCreds().cloudUrl || DEFAULT_CLOUD_URL
  }
  if (process.env.TANGU_BACKEND_URL && merged.backendUrl === DEFAULT_CONFIG.backendUrl) {
    merged.backendUrl = process.env.TANGU_BACKEND_URL
  }
  return merged
}

/** patch 按键分流:shell 键 → desktop 文件;config-backed 键 → config.json 对应段(唯一真源)。
 *  排 configQueue;返回**写入前**的配置 —— 与写入同一队位读出,调用方拿它判「变没变」才不会读到别人写了一半的盘面。
 *  patch 也可以是 (写入前配置) => patch:基于当前值算新值(配对设备列表增删)必须用函数形态,在队外读会丢并发更新。 */
function saveConfig(
  patch: Partial<TanguStoredConfig> | ((before: TanguStoredConfig) => Partial<TanguStoredConfig>),
  accountCreds = loadTanguCreds(),
): Promise<TanguStoredConfig> {
  return configQueue(async () => {
    const before = await loadConfig()
    await writeConfigPatch(typeof patch === 'function' ? patch(before) : patch, accountCreds)
    return before
  })
}
async function writeConfigPatch(patch: Partial<TanguStoredConfig>, accountCreds: ReturnType<typeof loadTanguCreds>): Promise<void> {
  if ('pluginAddonsEnabled' in patch && typeof patch.pluginAddonsEnabled !== 'boolean') throw new Error('Invalid plugin add-ons preference')
  if ('pluginAddonEngineEnabled' in patch && typeof patch.pluginAddonEngineEnabled !== 'boolean') throw new Error('Invalid plugin add-on engine preference')
  for (const key of ADDON_FEATURE_KEYS) {
    if (key in patch && typeof patch[key] !== 'boolean') throw new Error(`Invalid add-on preference ${key}`)
  }
  const shellKeys = SHELL_KEYS.filter((key) => key in patch)
  const tokenTouched = 'token' in patch
  const shell = shellKeys.length || tokenTouched ? await readShellConfig() : undefined
  const accountPatch: Partial<ReturnType<typeof loadAccountCloudSettings>> = {}
  if ('forsionSyncEnabled' in patch) accountPatch.forsionSyncEnabled = patch.forsionSyncEnabled === true
  if ('forsionLastSyncedAt' in patch) accountPatch.forsionLastSyncedAt = patch.forsionLastSyncedAt || 0
  const accountId = forsionAccountId(accountCreds.cloudUrl || '', accountCreds.token || '')
  if (Object.keys(accountPatch).length && (patch.forsionSyncAccountId === undefined || patch.forsionSyncAccountId === accountId)) {
    saveAccountCloudSettings(accountPatch, accountCreds)
  }
  // P1-K5:external token 进加密存储(setExternalToken 顺带删掉 shell 里残留的旧原件)。下面读 shell 必须排在它之后,
  // 否则写回的是删之前那份 → 下次启动迁移按「shell 为准」把旧 token 盖回来。
  if (tokenTouched) await deviceSecrets.setExternalToken(String(patch.token ?? ''))
  if (shell && shellKeys.length) {
    const next = tokenTouched ? await readShellConfig() : shell
    for (const key of shellKeys) (next as Record<string, unknown>)[key] = patch[key]
    await writePrivateJson(configPath(), next)
  }
  // config-backed 键 → config.json 段:持跨进程写锁、在写入那一刻的内容上合并(引擎 / CLI 同写这份);
  // patch 里没有这类键(最常见的 lastApprovalMode 之类)就不碰锁
  if (applyHomePatch({}, patch)) await updateHomeConfig((home) => applyHomePatch(home, patch))
}
/** 把 patch 里 config-backed 的键合进 config.json 各段;一个都没有 → undefined(不写)。 */
function applyHomePatch(home: Record<string, any>, patch: Partial<TanguStoredConfig>): Record<string, any> | undefined {
  const cloud = { ...(home.cloud || {}) }, browser = { ...(home.browser || {}) }, notes = { ...(home.notes || {}) }, tts = { ...(home.tts || {}) }, asr = { ...(home.asr || {}) }
  const auxModels = { ...(home.models || {}) }
  let cT = false, bT = false, oT = false, nT = false, tT = false, aT = false, mT = false
  if ('cloudUrl' in patch) { cloud.url = patch.cloudUrl; cT = true }
  if ('modelId' in patch) { cloud.defaultModel = patch.modelId; cT = true }
  if ('asrModelId' in patch) { asr.modelId = patch.asrModelId; aT = true }
  if ('asrBackend' in patch) { asr.backend = patch.asrBackend; aT = true }
  if ('backgroundModelId' in patch) { auxModels.background = patch.backgroundModelId; mT = true }
  if ('imageModelId' in patch) { auxModels.image = patch.imageModelId; mT = true }
  if ('videoModelId' in patch) { auxModels.video = patch.videoModelId; mT = true }
  if ('visionModelId' in patch) { auxModels.vision = patch.visionModelId; mT = true }
  if ('visionMode' in patch) { auxModels.visionMode = patch.visionMode; mT = true }
  if ('translateModelId' in patch) { auxModels.translate = patch.translateModelId; mT = true }
  if ('fimModelId' in patch) { auxModels.fim = patch.fimModelId; mT = true }
  if ('subagentModelId' in patch) { auxModels.subagent = patch.subagentModelId; mT = true }
  if ('quotaFallbackModelId' in patch) { auxModels.quotaFallback = patch.quotaFallbackModelId; mT = true }
  if ('quotaFallbackAsk' in patch) { auxModels.quotaFallbackAsk = patch.quotaFallbackAsk === true; mT = true }
  if ('channelConcurrency' in patch) {
    const n = Number(patch.channelConcurrency)
    if (Number.isInteger(n) && n >= 1 && n <= 16) auxModels.channelConcurrency = n; else delete auxModels.channelConcurrency
    mT = true
  }
  if ('sandbox' in patch) { home.sandbox = patch.sandbox; oT = true }
  if ('hostSandbox' in patch) { home.hostSandbox = normalizeHostSandboxConfig(patch.hostSandbox); oT = true }
  if ('defaultWorkspaceDir' in patch) { home.workspace = patch.defaultWorkspaceDir; oT = true }
  if ('browserEnabled' in patch) { browser.enabled = patch.browserEnabled; bT = true }
  if ('browserEngine' in patch) { browser.engine = patch.browserEngine; bT = true }
  if ('browserSearchEngine' in patch) { browser.searchEngine = patch.browserSearchEngine; bT = true }
  if ('browserAllowPrivateUrls' in patch) { browser.allowPrivateUrls = patch.browserAllowPrivateUrls; bT = true }
  if ('browserCommandTimeoutMs' in patch) { browser.commandTimeoutMs = patch.browserCommandTimeoutMs; bT = true }
  if ('notesAttachmentMode' in patch) { notes.mode = patch.notesAttachmentMode; nT = true }
  if ('notesAttachmentFolder' in patch) { notes.folder = patch.notesAttachmentFolder; nT = true }
  if ('notesImportPreview' in patch) { notes.preview = patch.notesImportPreview; nT = true }
  if ('notesDailyFolder' in patch) { notes.dailyFolder = patch.notesDailyFolder; nT = true }
  if ('notesUpgradeV4' in patch) { notes.upgradeV4 = patch.notesUpgradeV4; nT = true }
  if ('notesWikiIncludeFiles' in patch) { notes.wikiIncludeFiles = patch.notesWikiIncludeFiles; nT = true }
  if ('ttsModelId' in patch) { tts.modelId = patch.ttsModelId; tT = true }
  if ('ttsVoice' in patch) { tts.voice = patch.ttsVoice; tT = true }
  if ('ttsSpeed' in patch) { tts.speed = patch.ttsSpeed; tT = true }
  if ('ttsAutoSpeak' in patch) { tts.autoSpeak = patch.ttsAutoSpeak; tT = true }
  if ('realtimeModelId' in patch) { tts.realtimeModel = patch.realtimeModelId; tT = true }
  if ('realtimeVoice' in patch) { tts.realtimeVoice = patch.realtimeVoice; tT = true }
  const mode = patchVoiceCallMode(home.tts, patch.voiceCallMode)
  if (mode) { tts.callMode = mode; tT = true }
  if (cT) home.cloud = cloud
  if (bT) home.browser = browser
  if (nT) home.notes = notes
  if (tT) home.tts = tts
  if (aT) home.asr = asr
  if (mT) home.models = auxModels
  return cT || bT || oT || nT || tT || aT || mT ? home : undefined
}

/** 一次性迁移:历史第二真源的 cloud token(config.json cloud.token,以及更老版本残留在桌面 shell 配置
 *  tangu-desktop-config.json 里的 cloudToken——readShellConfig 会整包继承旧目录,`...shell` 展开曾让它生效)
 *  → 并入 auth.json 后从各处删除。此后登录凭证唯一真源 = auth.json。 */
async function migrateCloudTokenToAuthJson(): Promise<void> {
  try {
    const home = await readHomeConfig()
    const shell = await readShellConfig().catch(() => undefined) as Record<string, any> | undefined
    const legacy = home.cloud?.token || shell?.cloudToken
    if (!legacy) return
    const creds = loadTanguCreds()
    if (!creds.token) saveTanguCreds({ ...creds, token: String(legacy) })
    if (home.cloud?.token) {
      await updateHomeConfig((c) => {
        if (!c.cloud?.token) return undefined
        delete c.cloud.token
        return c
      })
    }
    if (shell?.cloudToken) {
      delete shell.cloudToken
      await writePrivateJson(configPath(), shell)
    }
  } catch (e) {
    console.error('[auth] cloud.token 迁移失败(忽略,登录态以 auth.json 为准):', e)
  }
}

const backend = new BackendManager()
const museControlHost = createMuseControlHost(() => {
  const st = PRODUCT.agentBackend ? backend.getStatus() : null
  return st?.state === 'ready' && st.url ? { url: st.url, token: backend.getToken(), mark: backend.remoteMarkSecret() } : null
})
let mainWindow: BrowserWindow | null = null
const draftSessionStart = Date.now()
const startupTiming = createStartupTiming(samples => writePrivateJson(join(app.getPath('userData'), 'startup-timing.json'), samples))
startupTiming.watchEngine(PRODUCT.agentBackend && !SANDBOX ? backend : null)
// 插件桌面小窗(2026-11-26,electron/pluginDesktopWindows.ts):第一次用时才建(userData 路径要等启动时改完)
let pluginDesktop: PluginDesktopWindows | null = null
function desktopWindows(): PluginDesktopWindows {
  return pluginDesktop ??= createPluginDesktopWindows({
    userDataDir: app.getPath('userData'),
    platform: process.platform,
    mainContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
    screens: () => screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor })),
    cursorWorkArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    windowsCursor: process.platform === 'win32' ? {
      screenPoint: () => screen.dipToScreenPoint(screen.getCursorScreenPoint()),
      clientPoint: (win, point) => {
        const dip = win.getContentBounds()
        const pixels = screen.dipToScreenRect(win, dip)
        const x = point.x - pixels.x, y = point.y - pixels.y
        if (x < 0 || y < 0 || x >= pixels.width || y >= pixels.height) return null
        const zoom = win.webContents.getZoomFactor()
        return { x: x * dip.width / pixels.width / zoom, y: y * dip.height / pixels.height / zoom }
      },
    } : undefined,
    confirm: (plugin) => confirmDesktopWindow(mainWindow, plugin),
    onChanged: () => refreshTrayMenu(),
    mac: process.platform === 'darwin' ? createMacDriver() : null,
    log: (m) => console.log(m),
  })
}
/** 本机多 Unit 的 IPC 与变化广播(localUnitsHost.ts);whenReady 里建,有本机引擎、不是插件沙箱时才有。 */
let localUnitsHost: LocalUnitsHost | null = null
// 托盘常驻:关窗默认只隐藏;仅托盘「退出」/before-quit 置 true 后才放行真正关闭。
let isQuitting = false
// 新同步的冲刷时机(electron/contentSyncFlush.ts):切走窗口 1 秒后 / 合盖前 / 退出前,让还在静默期里的改动立刻推
const contentFlush = createContentFlush({ focused: () => !!BrowserWindow.getFocusedWindow(), log: (m) => console.warn(m) })
// Windows with workspace .md tabs or unsaved drawing or database changes save before quit.
const editorQuitSave = createEditorQuitSave({ events: ipcMain, log: (m) => console.warn(m) })
// 退出门禁(electron/syncQuitGate.ts;智库同步第 2 步):新 Extend 经 CloudHost.addQuitCheck 登记了检查才生效,没登记 = 下面的退出链一字不变。
// 放在任何不可逆清理之前:先存编辑器、冲刷,再问引擎还有没有没同步的;有就把结果推给订阅了门禁卡的窗口,等「直接退出 / 取消退出」
const syncQuitGate = createSyncQuitGate({
  ui: createRendererQuitGateUi({ events: ipcMain as never, isTrusted: (e) => isTrustedSender(e as never), reveal: () => showMainWindow() }),
  log: (m) => console.warn(m),
})
/** 这一次退出已经过了门禁(重启 / 装更新那条路自己先过,紧跟着的 before-quit 不再拦)。退出没成时清掉。 */
let syncGatePassed = false
let syncGateChain: Promise<void> | null = null
// 退出前问一次(electron/quitGuard.ts):内置包的主进程半身经 CloudHost.addQuitGuard 登记「还有事没做完」
const quitGuards = createQuitGuards({
  locale: mainLocale,
  ask: async (b) => {
    showMainWindow()
    // ⚠️ 必须挂父窗(同 K4 confirm):无父的 showMessageBox 在 mac 上冻住主循环;拿不到窗就不拦(照常退)
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (!win) return true
    const r = await dialog.showMessageBox(win, {
      type: 'warning', message: b.message, detail: b.detail,
      buttons: [mt('main.quitGuard.quit'), mt('main.quitGuard.cancel')], defaultId: 1, cancelId: 1, noLink: true,
    })
    return r.response === 0
  },
  quit: () => app.quit(),
  log: (m) => console.warn(m),
})


// MCP 端点(electron/mcpServer.ts):**常驻**(08-24 引擎原生路 P1)——App 启动即起,给引擎当
// ASR 桥(transcribe_audio,凭每次启动随机的 bridgeSecret)。设置「高级」开关只管**外部 agent 面**:
// 开=接受 localSecret + 发布 forsion-mcp.json;关=拒外部密钥 + 删发现文件(知情启用的同意语义)。
const mcpBridgeSecret = randomBytes(24).toString('hex')
const browserControl = createBrowserControl(() => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null)
/** 主进程 ASR 的路径面(在 ipc 注册段与 runTranscribe 一起定义后赋值;桥调用时兜空)。 */
let mcpTranscribeFile:
  | ((p: string, req: { timestamps?: boolean; language?: string }) => Promise<string | { text: string; segments?: Array<{ start: number; end: number; text: string }> }>)
  | null = null
// 启动那次 apply 与 config:set 的 apply 可能并发:lifecycle 串行化,只起一个服务、发布/撤销按调用顺序(见 mcpServer.ts)。
const mcpLifecycle = createMcpLifecycle({
  start: (externalEnabled) => startForsionMcp({
    getEngine: () => ({ url: backend.getStatus().url, token: backend.getToken() }),
    localSecret: backend.localSecret(),
    bridgeSecret: mcpBridgeSecret,
    browserControl: browserControl.call,
    externalEnabled,
    transcribeFile: (p, req) => {
      if (!mcpTranscribeFile) return Promise.reject(new Error('ASR 未初始化'))
      return mcpTranscribeFile(p, req)
    },
    homeDir: forsionHomeDir(),
    log: (m) => console.log(m),
  // 文件夹 Unit 不占 3591 起的固定口(那是默认那台的,外部 agent 按它找):引擎的桌面桥照样要,系统随机分一个口,
  // 发现文件(desktop-bridge.json / forsion-mcp.json)只写进它自己的 home,引擎从那里读
  }, LOCAL_UNIT ? { port: 0, tries: 1 } : undefined),
  homeDir: () => forsionHomeDir(),
  localSecret: () => backend.localSecret(),
  log: (m) => console.log(m),
})
async function applyForsionMcp(enabled: boolean | (() => Promise<boolean>)): Promise<void> {
  if (SANDBOX) return // 沙箱不开对外 MCP:固定端口是整机共享的(设置页里打开也不起)
  try {
    await mcpLifecycle.apply(enabled)
  } catch (e) {
    console.error('[mcp] apply enabled failed:', e)
  }
}
/** 渲染端「高级」页展示用:开关语义不变——running/url 只反映**外部 agent 面**是否开启(桥面常驻不展示)。 */
function forsionMcpStatus(): { running: boolean; url: string | null; token: string } {
  const url = mcpLifecycle.externalUrl()
  return { running: !!url, url, token: backend.localSecret() }
}

// ── 设备互联(方案 §11,B 端渲染):「允许其他设备连接本机」开关起停两件东西 ──────────────
//   unitWeb(unitWeb.ts):局域网 web 面(0.0.0.0,无需登录;配对令牌鉴权)——把本机曝成网页。
//   unitHub(Forsion Extend 0.6 起,见 unitHubSeam.ts):server 反向通道(需登录),把隧道请求整包转发给本机 unitWeb;
//     带着 P1-K7a 的 caps 上报器(通道 ready 之后报本机引擎态,手机据此分「在线但引擎没起」)。没有 Extend = 只起局域网面。
let unitHub: UnitHubInstance | null = null
let unitHubFactory: UnitHubFactory | null = null // Extend 装载时登记(setUnitHubFactory),doRefreshUnitHost 每次重建时调
let unitWeb: UnitWebHandle | null = null
/** 互联关着时的本机门铃(只听回环、只收 Forsion Clip 的配对请求,见 startUnitWeb 的 opts.doorbell);和 unitWeb 不会同时在。 */
let unitDoorbell: UnitWebHandle | null = null
/** 互联开着、互联口又不在 Clip 的固定口上时,回环固定口上的转发入口(startClipEntrance);门铃 / 互联口本身就在固定口上时不开。 */
let unitEntrance: ClipEntranceHandle | null = null
/** Forsion Clip 的本机固定口(安装版 8791 / 8793,开发版 8792 / 8794;Clip 四个都探)。FORSION_CLIP_ENTRANCE=0 关掉(台架缺省关)。 */
const clipEntrancePorts = (): readonly number[] => {
  // Keep automatic approval fixtures invisible to real browser profiles.
  const testPort = Number(process.env.FORSION_CLIP_TEST_PORT)
  if (!app.isPackaged && process.env.FORSION_UNIT_BIND_LOOPBACK === '1' && process.env.TANGU_HARNESS_QUIET === '1'
    && Number.isInteger(testPort) && testPort >= 1024 && testPort <= 65535) return [testPort]
  return app.isPackaged ? CLIP_ENTRANCE_PORTS.packaged : CLIP_ENTRANCE_PORTS.dev
}
const clipEntranceOn = (): boolean => process.env.FORSION_CLIP_ENTRANCE !== '0'
/** 配对在途表:门铃收下的请求,打开互联后由正式服务交出令牌(两者共用这一份)。 */
const unitPairStore = newPairStore()
let amadeusReadPlugins: (ReturnType<typeof registerAmadeusIpc>['readExternalPlugins']) | null = null // registerAmadeusIpc 返回时赋上
let amadeusDevPluginRoots: (() => Promise<Array<{ id: string; dir: string }>>) | null = null
let amadeusVaultFace: import('./amadeus/ipc').VaultFace | null = null // 同上;unitWeb /vault/* 的本地库面
// 登录成功后踢一次 Amadeus 云同步引擎(值由 registerAmadeusIpc 返回时赋上)。否则引擎状态卡在
// auth-required:云端登录提示不消失 + 双向同步不启动(引擎凭据只有 restart 会重读,登录路径原本不触发)。
let restartAmadeusSync: (() => Promise<void>) | null = null
let stopAmadeusSync: (() => Promise<void>) | null = null
// Amadeus 云同步引擎住在 Forsion Extend(0.4 起):Extend 装载时登记工厂,registerAmadeusIpc 里 vault 建好后再调(amadeus/cloudSeam.ts)
let amadeusSyncFactory: AmadeusSyncFactory | null = null
// 在线库(智库同步第 3 步 H3):active-vault IPC + CloudHost.openLibrary / canOpenOnline 共用这一份状态(amadeus/activeVault.ts)
const activeVaultHost = createActiveVaultHost({
  isTrusted: isTrustedSender,
  mainContents: () => (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() ? mainWindow.webContents : null),
  focusMain: () => showMainWindow(),
  accountId: () => currentAmadeusAccountId(),
  broadcast: (channel, payload) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload) },
})
let drainLocalLandingWrites: (() => Promise<void>) | undefined
let closeAmadeusWatcher: (() => Promise<void>) | undefined
const onlineLandingHost = createOnlineLandingHost({
  trusted: isTrustedSender,
  main: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
  opened: () => activeVaultHost.onlineOpened(),
  account: () => {
    const account = currentAmadeusAccountId()
    return account ? cloudAccountNamespace(account) : null
  },
  sealEngine: PRODUCT.agentBackend ? createOnlineLandingEngine(() => {
    const st = backend.getStatus()
    const instance = backend.readyProcess()
    return instance && st.url ? { url: st.url, token: backend.getToken(), pid: st.pid, instance } : null
  }) : undefined,
  engineIdentity: PRODUCT.agentBackend ? () => backend.readyProcess() : undefined,
  drainLocalWrites: async () => {
    if (!drainLocalLandingWrites) throw new Error('vault-scope-changed')
    await drainLocalLandingWrites()
  },
})
let unitHostCloudUrl = DEFAULT_CLOUD_URL
let unitHostPairing: { unitId: string; secret: string } | null = null
/** 本机名册 id 的记忆(units:hostStatus.selfUnitId;互联关着时 unitHub.status().unitId 是 null)。 */
const selfUnitId = selfUnitIdMemo()
/** 本机在名册里的 id:units:hostStatus.selfUnitId 与 /unit/meta 的 unitId 同用这一个(渲染层拿前者认本机、拿后者核对直连应答)。 */
const selfRosterUnitId = (): string | null => unitHub?.status().unitId ?? selfUnitId.get()
/** 本机安装实例 id(/unit/meta 的 instanceId);LAN 探针据此认出「应答的就是本机自己」。互联与门铃都没开过 = 存的值或 null。 */
let unitSelfInstanceId: string | null = null
// P1-KF:主进程文案(mt)的界面语言 = 渲染层报来的生效语言(ui:locale),上次的值落 userData/ui-locale.json 供窗口载入前用。
const uiLocale = createUiLocaleSync({ file: () => join(app.getPath('userData'), UI_LOCALE_FILE), log: (m) => console.log(m) })
/** 渲染层报来的本机外观(主题色 / 背景色 / 明暗),给已配对的 Forsion Clip 跟随;语言另取 mainLocale()。 */
let uiAppearance: { skin: string; bg: string; mode: 'light' | 'dark' } | null = null
// P1-K3:远程来源 run 的待批 → 系统通知(点击打开会话,通知上不放「批准」);60s 没人答 → 经 unit-hub 投收件箱给手机。逻辑全在 approvalDelivery.ts。
// e2e 钩子双闸(非打包 + 显式 FORSION_E2E_APPROVAL_DELIVERY=1,同 FORSION_UNIT_AUTO_PAIR 口径;打包版 isPackaged 恒 true → 天然失效):
// chat-events 台架是外部模式(桩引擎),这条订阅本该 idle —— 钩子让它改订 TANGU_BACKEND_URL,并把真 Notification 挂到
// globalThis.__forsionE2E,台架据此读 pending()、在真通知上 emit('click') 走完「点击 → approval:open → 打开会话」整链。
const approvalE2E = !app.isPackaged && process.env.FORSION_E2E_APPROVAL_DELIVERY === '1' && process.env.TANGU_BACKEND_URL
  ? { engineUrl: process.env.TANGU_BACKEND_URL, notifications: [] as Array<{ n: Notification; closed: boolean }>, notices: [] as Array<{ title: string; body: string; closed: boolean; click: () => void }> } : null
const awayReminder = createAwayReminder({
  ...noticeClient(engineFromBackend(backend).getEngine),
  idleSeconds: () => powerMonitor.getSystemIdleTime(),
  isLocked: () => remoteSafety.isLocked(),
  force: (key, on) => keepAwake.force(key, on),
  // 「设备」里改过的名字在云端名册上;查不到就用系统主机名。
  deviceName: async () => {
    const id = selfRosterUnitId()
    const self = id && await lookupRosterUnit({ base: (await loadConfig()).cloudUrl, token: loadTanguCreds().token || '', timeoutMs: 5000 }, id)
    return (self && self !== 'unreachable' && (self.name || self.registeredName)) || hostname().replace(/\.local$/i, '')
  },
  locale: mainLocale,
  hasPhone: async () => (await remoteSessions.view()).trusted.some(row => row.principal === 'unit' && row.kind === 'phone'),
})
const approvalDelivery = createApprovalDelivery({
  ...(!approvalE2E && {
    onPending: awayReminder.pending,
    onEngineStopped: awayReminder.stop,
    onNoticeSettings: awayReminder.settingsChanged,
  }),
  ...(approvalE2E ? { getEngine: () => ({ url: approvalE2E.engineUrl, token: '' }), onEngineStatus: () => () => {} } : engineFromBackend(backend)),
  unitCreds: () => (unitHub?.status().connected && unitHostPairing
    ? { cloudUrl: unitHostCloudUrl, token: loadTanguCreds().token || '', unitId: unitHostPairing.unitId, secret: unitHostPairing.secret } : null),
  t: mt,
  isAway: awayReminder.isAway,
  notify: (o) => {
    if (!approvalE2E) {
      let click = (): void => {}
      const h = notifySystem({ title: o.title, body: o.body, sticky: true, onClick: () => click() })
      return h && { ...h, onClick: (cb) => { click = cb } }
    }
    if (!Notification.isSupported()) return null
    const n = new Notification({ title: o.title.slice(0, 200), body: o.body.slice(0, 300), timeoutType: 'never' })
    const rec = { n, closed: false }
    approvalE2E.notifications.push(rec)
    n.show()
    return { close: () => { rec.closed = true; try { n.close() } catch { /* 已收走 */ } }, onClick: (cb) => { n.on('click', cb) } }
  },
  openSession: (sessionId) => {
    if (!unitCompanion || approvalE2E) showMainWindow() // 有组织的 Unit 时,点通知那一下已经把窗口交给这一份了
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(APPROVAL_OPEN_CHANNEL, { sessionId })
  },
  onLocal: (c) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(WAITING_PROMPT_CHANNEL, c) },
  log: (m) => console.log(m),
})
/** 窗口发的系统通知。台架里只记下来、不真弹(notices[i].click() 顶替点击)。 */
const osNotices = createOsNotices((o) => {
  if (!approvalE2E) return notifySystem(o)
  const rec = { title: o.title, body: o.body, closed: false, click: () => { showMainWindow(); o.onClick?.() } }
  approvalE2E.notices.push(rec)
  return { close: () => { rec.closed = true } }
})
if (approvalE2E) (globalThis as Record<string, unknown>).__forsionE2E = { approvalDelivery, notifications: approvalE2E.notifications, notices: approvalE2E.notices }
/** 内置浏览器给设备页补 Authorization 的云端地址(effectiveConfig 刷新;normalizeCloudBase 之后,不知道 = null)。
 *  补不补、补给谁由 unitAuthScope.ts 判:只给主进程绑定过的那张 webview、只给那台设备自己的路径。 */
let unitCloudBase: string | null = null
/** 设备页 webview 的绑定(units:bindFrame 建,webview 销毁 / 换账号清)。 */
const unitFrames = createUnitFrameScope()
/** 设备页自己 window.open 自己中转地址时的一次性许可(unitAuthScope.ts;换号时随绑定一起清)。 */
const unitOpenGrants = createUnitOpenGrants()
/** 发过主框架请求的 webview(只有「第一次主框架请求」能消费开窗许可)。 */
const unitGuestNavigated = new WeakSet<Electron.WebContents>()
/** 当前账号标识(同「添加到桌面」那份:forsionAccountId,解不出用户时退回令牌哈希;没登录 = null)。 */
function unitAccountKey(c: { cloudUrl?: string; token?: string } = loadTanguCreds()): string | null {
  const token = c.token || ''
  return forsionAccountId(c.cloudUrl || '', token) ?? (token ? `token:${createHash('sha256').update(token).digest('hex')}` : null)
}
/** P2P 直连(方案 §12):隐藏窗 WebRTC 宿主,懒建;身份变化点 closeAll(站着的已鉴权信道,
 *  不像 T2 逐请求重验 owner)。 */
let p2pMgr: P2pManager | null = null
/** A 侧出向连接:unitId → 本机代理。dead 由信道 onClose 打标,下次打开重建。 */
const p2pOutgoing = new Map<string, { proxy: P2pProxyHandle; peerId: string; dead: boolean }>()
/** 本机 P2P 代理的分区注入表:url 前缀 → Bearer 秘密(同隧道 Authorization 的机制)。 */
const p2pProxySecrets = new Map<string, string>()
let p2pStunCache: string[] = DEFAULT_STUN
function getP2p(): P2pManager {
  if (!p2pMgr) {
    p2pMgr = new P2pManager({
      preloadPath: join(__dirname, '../preload/p2pPreload.mjs'),
      stunServers: () => p2pStunCache,
      log: (m) => console.log(m),
    })
  }
  return p2pMgr
}
/** 关掉全部 P2P(两个方向)+ 回收本机代理与注入秘密。 */
async function closeAllP2p(): Promise<void> {
  p2pMgr?.closeAll()
  const closes = [...p2pOutgoing.values()].map((o) => o.proxy.close().catch(() => {}))
  p2pOutgoing.clear()
  p2pProxySecrets.clear()
  await Promise.all(closes)
}

/** 本机第一个非回环 IPv4 → 局域网直连地址;拿不到给 null(名册照常,只是没有直连提示)。 */
function unitLanUrl(): string | null {
  if (!unitWeb) return null
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (!ni.internal && ni.family === 'IPv4') return `http://${ni.address}:${unitWeb.port}`
    }
  }
  return null
}

/** 用户/插件 Space 配方清单(spaces:list IPC 与 unitWeb /unit/spaces 共用的唯一真源):
 *  ~/.tangu/spaces/<slug>/space.json + 插件捆绑包内嵌 plugins/<id>/spaces/<slug>/space.json。
 *  设备页(B 端渲染)没有这份数据就装不出插件 Space → Ribbon 上一个插件图标都没有(2026-08-24 实测),
 *  而方案 §拍板口径是「A 看到 B 的完整 Forsion(含 Ribbon/Space)」。 */
async function readSpacesList(opts: { dev?: boolean } = {}): Promise<Array<{ slug: string; json: string; plugin?: string; iconUrl?: string }>> {
  const out: Array<{ slug: string; json: string; plugin?: string; iconUrl?: string }> = []
  // 自绘图标(space.json 的 iconFile)在这里读成 data URL 随清单带回去:设备页同源拿到,渲染层不必再开一条 IPC。
  // ponytail: 每枚 ≤256KB 的 base64 直接进清单;插件多到拖慢 loadUserSpaces 再改走 amadeus-asset: 协议按需取。
  const entry = async (slug: string, dir: string, plugin?: { id: string; dir: string; manifestId?: unknown }): Promise<void> => {
    const raw = await readFile(join(dir, 'space.json'), 'utf8')
    const json = plugin ? bindRecipeToPlugin(raw, plugin.manifestId, plugin.id) : raw
    const iconUrl = await readSpaceIconDataUrl(json, plugin ? [dir, plugin.dir] : [dir])
    out.push({ slug, json, ...(plugin ? { plugin: plugin.id } : {}), ...(iconUrl ? { iconUrl } : {}) })
  }
  const bundled = async (id: string, pdir: string, manifestId?: unknown): Promise<void> => {
    try {
      const sroot = join(pdir, 'spaces')
      for (const e of (await readdir(sroot, { withFileTypes: true })).filter((x) => x.isDirectory())) {
        try { await entry(e.name, join(sroot, e.name), { id, dir: pdir, manifestId }) } catch { /* 无 space.json 跳过 */ }
      }
    } catch { /* 无 spaces/ 子目录 */ }
  }
  try {
    const base = join(tanguHomeDir(), 'spaces')
    for (const e of (await readdir(base, { withFileTypes: true })).filter((x) => x.isDirectory())) {
      try { await entry(e.name, join(base, e.name)) } catch { /* 无 manifest 跳过 */ }
    }
  } catch { /* 目录不存在 = 空 */ }
  // 开发副本(插件沙箱 / 开发态加载)排在安装版前面、遮住同 id 的安装版:与 readExternalPlugins 同一口径。
  // 以前这里只扫安装目录,沙箱里插件带的 Space 永远列不出来(11-03 反馈)。设备页(unitWeb)不带开发来源。
  const shadowed = new Set<string>()
  if (opts.dev && amadeusDevPluginRoots) {
    for (const p of await amadeusDevPluginRoots().catch(() => [])) { shadowed.add(p.id); await bundled(p.id, p.dir) }
  }
  try {
    const proot = join(tanguHomeDir(), 'plugins')
    const dirs = (await readdir(proot, { withFileTypes: true })).filter((x) => x.isDirectory() && !x.name.startsWith('.'))
    // 同一个包的普通目录 + 商店安装:旧副本的 Space 不列(插件列表同一条规则)。以前两份都列、同 Space id 先到先得,
    // 普通目录排在前 —— 装了商店版,看到的还是旧副本的 Space。
    const replaced = await supersededPluginDirs(proot, dirs.map((x) => x.name))
    for (const p of dirs.filter((x) => !replaced.has(x.name))) {
      let pid: string
      let manifestId: unknown
      try {
        const m = JSON.parse(await readFile(join(proot, p.name, 'manifest.json'), 'utf8')) as { id?: unknown; apiVersion?: unknown; minAppVersion?: unknown }
        manifestId = m.id
        // 归属 id 与插件装载器(amadeus/ipc.ts pluginIdOf)同一条规则:商店目录 market-<uuid> 就是运行身份
        const cand = effectivePluginId(p.name, manifestId)
        if (!cand) continue // manifest id 与目录名皆非法 → 与拒载口径一致
        // 版本门禁挡住的插件(接口版本不符 / 应用太旧)不跑,它的 Space 也不列:只摆内置视图的配方照样过得了渲染层的校验,
        // 插件没在跑、Space 却冒出来(手机 listSpaces 同口径)。
        if (gatePluginManifest(m, app.getVersion())) continue
        pid = cand
      } catch { continue } // 无 manifest.json = 非插件目录,跳过
      // 开发副本遮住同 id 的安装版;商店安装按包 id 认(插件列表同口径,见 amadeus/ipc.ts readExternalPlugins)
      if (shadowed.has(pid) || (MARKET_INSTALL_DIR.test(p.name) && typeof manifestId === 'string' && shadowed.has(manifestId))) continue
      await bundled(pid, join(proot, p.name), manifestId)
    }
  } catch { /* plugins 目录不存在 = 无捆绑包 */ }
  return out
}

/** 设备页可见的配置白名单(RW/RO 与远端只读的审批档)真身在 unitConfigFace.ts。 */

/** listDir 唯一真源(fs:listDir IPC 与 /unit/hostdir 共用):2000 条 cap,目录在前按名排序。 */
async function listDirImpl(dirPath: string): Promise<Array<{ name: string; isDir: boolean; size: number; path: string }>> {
  if (!dirPath || typeof dirPath !== 'string') return []
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
  const out: Array<{ name: string; isDir: boolean; size: number; path: string }> = []
  for (const e of entries.slice(0, 2000)) {
    let size = 0
    if (e.isFile()) {
      try { size = (await stat(join(dirPath, e.name))).size } catch { /* ignore */ }
    }
    // path 必须随条目返回:渲染层(HostFilesTab)按 en.path 做预览/进目录/重命名/删除,缺失则全部操作拿到 undefined 而报错。
    out.push({ name: e.name, isDir: e.isDirectory(), size, path: join(dirPath, e.name) })
  }
  // 目录在前,各自按名排序
  out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1))
  return out
}
/** statPath 唯一真源(fs:stat IPC 与 /unit/hoststat 共用)。 */
async function statPathImpl(p: string): Promise<{ isDir: boolean; mtimeMs: number; birthtimeMs: number | null; files?: number; folders?: number } | null> {
  if (!p || typeof p !== 'string') return null
  try {
    const st = await stat(p)
    const birthtimeMs = st.birthtimeMs > 0 ? st.birthtimeMs : null
    if (!st.isDirectory()) return { isDir: false, mtimeMs: st.mtimeMs, birthtimeMs }
    const es = await readdir(p, { withFileTypes: true }).catch(() => [])
    let files = 0
    let folders = 0
    for (const e of es) e.isDirectory() ? folders++ : files++
    return { isDir: true, mtimeMs: st.mtimeMs, birthtimeMs, files, folders }
  } catch { return null }
}

/** 本机确认过的项目根(/unit/host* 会话根的准入,Codex 终审 out1 #2):原生目录选择框的结果 + 一次性种子。
 *  存 userData 下独立文件 —— 不在 config:set / /unit/config 能写的配置里。规则见 unitLocalRoots.ts 文件头。 */
let unitLocalRegistry: LocalProjectRegistry | null = null
function localProjectRegistry(): LocalProjectRegistry {
  return (unitLocalRegistry ??= createFileProjectRegistry(join(app.getPath('userData'), 'unit-local-project-roots.json')))
}
/** host 会话行的来源(引擎在 loopback,15s 缓存防抖;引擎没起 / 拉取失败 = 空集,只剩工作区 + vault 两根,不放大)。 */
let unitRootsSource: UnitSessionRootsSource | null = null
function unitSessionRootsSource(): UnitSessionRootsSource {
  return (unitRootsSource ??= createUnitSessionRoots({
    engine: () => {
      const st = backend.getStatus()
      return { url: st.state === 'ready' ? (st.url ?? null) : null, token: backend.getToken() }
    },
    registry: localProjectRegistry(),
    log: (m) => console.log(m),
  }))
}

/** /unit/host{file,dir,stat} 三端点共用的钳制上下文:roots = 工作区 ∪ vault ∪ **本机确认过的**会话根,default-deny。
 *  会话根:无远程标记、且 realpath 落在本机根(工作区 / vault / Coding Studio 项目根 / 本机登记表)里的 project_path
 *  (unitLocalRoots.ts);再过 `/`、家目录、受保护目录祖先的过滤;受保护路径(Forsion 家目录 / 引擎 home / userData /
 *  通用凭据库)无条件拒(契约 C4,评审 A-desktop#1)。「校验和读取绑同一对象」的竞态防线在 unitHostScope.ts(vitest 直测):
 *  文件读走 openUnitHostRegularFile(经下面的 openUnitScopedFile),目录 / stat 走 withVerifiedUnitPath。 */
async function unitScopeCtx(): Promise<{ roots: { base: string[]; session: string[] }; env: { home: string }; guard: ReturnType<typeof buildUnitScopeGuard> }> {
  const stored = await loadConfig()
  const base: string[] = []
  try { base.push(realpathSync(await ensureDefaultWorkspaceDir(stored))) } catch { /* 无工作区 */ }
  try { const vr = amadeusVaultFace?.root(); if (vr) base.push(realpathSync(vr)) } catch { /* 无库 */ }
  const localExtra: string[] = []
  try { localExtra.push(realpathSync(join(forsionWorkspaceDir(), 'Project'))) } catch { /* Coding Studio 没建过项目 */ }
  const guard = buildUnitScopeGuard({
    home: homedir(),
    forsionHome: forsionHomeDir(),
    tanguHome: process.env.TANGU_HOME || tanguDataDir(),
    userData: app.getPath('userData'),
    appData: app.getPath('appData'),
  })
  const env = { home: homedir() }
  const roots = await composeUnitRoots({ base, localExtra, registry: localProjectRegistry(), source: unitSessionRootsSource(), env, guard })
  return { roots, env, guard }
}

/** /unit/hostfile(readHostFile)与 /unit/hostfile/download(openHostFile)的唯一文件解析(P1-DL):同一份根 / 凭据闸 / fd 绑定,
 *  两条路永远同判。只认普通文件;句柄归调用方关闭。 */
async function openUnitScopedFile(p: string): ReturnType<typeof openUnitHostRegularFile> {
  const ctx = await unitScopeCtx()
  return openUnitHostRegularFile(p, ctx.roots, ctx.env, ctx.guard)
}

/** 按当前配置起停/重建 unitWeb + 云端设备通道(开关/cloudUrl/账号变化后调;幂等)。
 *  串行化(同 ensureChain 的病):四个身份变化点 + config:set 可能连发,并发重建会让第二次
 *  startUnitWeb 撞 EADDRINUSE → 落 port 0 → 悄悄换掉用户刚抄走的直连端口。 */
let unitRefreshChain: Promise<void> = Promise.resolve()
function refreshUnitHost(): Promise<void> {
  if (!MACHINE_OWNER) return Promise.resolve() // 插件沙箱与文件夹 Unit 都不做设备互联(局域网端口、门铃 / Clip 固定口、云端通道都是整机的)
  unitRefreshChain = unitRefreshChain
    .then(() => doRefreshUnitHost())
    .catch((e) => { console.error('[unit] refresh failed:', e) })
  return unitRefreshChain
}
/** 本机 managed 引擎(Clip 一次配对 / 版本同步用;外部引擎模式下互联开着时引擎同样常驻本机)。 */
const localEngineRef = (): { url: string | null; token: string } => {
  const st = backend.getStatus()
  return { url: st.state === 'ready' ? (st.url ?? null) : null, token: backend.getToken() }
}
/** 设备配对的确认框。doorbell = 互联关着、请求来自本机的 Forsion Clip:按钮是「允许并打开」,同意即顺带打开互联。 */
async function askPair(info: { name: string; code: string; ip: string }, doorbell: boolean): Promise<boolean> {
  // 开发测试后门:**双闸**——非打包(app.isPackaged=false)且显式 FORSION_UNIT_AUTO_PAIR=1,
  // 才自动批准免手点。任一缺失都走下面的真弹框。⚠️ 这道闸绝不能变成无条件/进发布包:
  // 少了它同网段任何设备都能无验证接管本机(引擎执行 + 读写库)。打包版 isPackaged 恒 true,
  // 后门天然失效;env 需人显式设,不会误触。
  if (!app.isPackaged && process.env.FORSION_UNIT_AUTO_PAIR === '1') {
    console.log(`[unit-web] AUTO-PAIR(dev 后门):自动批准「${info.name}」(${info.ip})`)
    return true
  }
  showMainWindow()
  // ⚠️ 弹框必须挂父窗:mac 上无父的 showMessageBox 是 app-modal,会**冻住主进程事件循环**——
  // unitWeb/引擎代理/本机 IPC 全部悬死,对端的配对轮询整片超时(活体探针 2026-08-24 实测)。
  // 挂父 = window-modal sheet,主循环照转;拿不到窗口的极端情形维持旧行为(短暂冻结好过弹不出)。
  const local = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(info.ip)
  const opts = {
    type: 'question' as const,
    title: mt(doorbell ? 'main.pair.doorbellTitle' : 'main.pair.title'),
    message: doorbell ? mt('main.pair.doorbellMessage') : mt('main.pair.message', { name: info.name, ip: info.ip }),
    detail: mt(local ? 'main.pair.detailLocal' : 'main.pair.detail', { code: info.code }),
    buttons: [mt(doorbell ? 'main.pair.doorbellAllow' : 'main.pair.allow'), mt('main.pair.deny')],
    defaultId: 1,
    cancelId: 1,
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return r.response === 0
}
/** 门铃上点了「允许并打开」:打开互联(落盘 + 引擎常驻 + 重建 Unit 口),等正式服务起来才返回。返回 false = 不批准这次配对:
 *  请求快过期了(先不开互联,Clip 会重新请求)/ 正式服务没在 Clip 找的那个口上起来(被挤到别的端口、期间又被关掉)。
 *  和设置里拨开关不同:引擎已就绪就不重启(backend.start 恒先停再起 —— 会断掉在跑的会话,Clip 紧接着领连接码也会扑空)。 */
async function enableUnitHostFromDoorbell(port: number): Promise<boolean> {
  await saveConfig({ unitHostEnabled: true })
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('config:changed') // 开着的设置页跟着翻成「开」
  if (backend.getStatus().state !== 'ready') await ensureBackend('engine_restart') // 没起 / 崩了才拉起(外部引擎模式下本机引擎也要常驻)
  await refreshUnitHost()
  // Clip 在门铃那个固定口上等:互联口就落在它上面,或固定口上已换成转发入口,都算接上了
  return unitWeb?.port === port || unitEntrance?.port === port
}
async function doRefreshUnitHost(): Promise<void> {
  const stored = await loadConfig()
  unitHostCloudUrl = stored.cloudUrl
  p2pStunCache = stored.unitP2pStun?.length ? stored.unitP2pStun : DEFAULT_STUN
  // P2P 全收(advisor P0):站着的信道不逐请求重验身份,登录/登出/换号/开关变化一律推倒重连。
  await closeAllP2p()
  // P1-K5:配对从 device-secrets.json 读,只在互联开着时读(读 = 可能解密 = macOS 可能弹钥匙串)。
  const pairing: deviceSecrets.PairingRead = stored.unitHostEnabled ? await deviceSecrets.unitPairing() : { state: 'ok', value: null }
  unitHostPairing = pairing.state === 'ok' ? pairing.value : null
  selfUnitId.note(unitHostPairing)
  if (unitHub) { unitHub.stop(); unitHub = null } // stop() 也让 caps 上报器停报(onChannelDown)
  if (unitWeb) { const w = unitWeb; unitWeb = null; await w.close() } // 必须等旧服务真放掉端口,否则新起撞自己
  if (unitDoorbell) { const d = unitDoorbell; unitDoorbell = null; await d.close() }
  if (unitEntrance) { const en = unitEntrance; unitEntrance = null; await en.close() }
  remoteSessions.notifyChanged() // P1-K4:父开关 / 账号可能变了(换号收掉旧账号的确认框)
  // 互联关着 → 开门铃:Clip 发来配对请求时弹「允许并打开」,一键打开互联并配好(Clip 安装引导第二步)。
  // 门铃开在 Clip 的固定口上:安装版 8791 / 8793、开发版 8792 / 8794,两份同开互不挤占(以前 dev 门铃占 8791 把安装版挤到了随机口)。
  // 台架起的隔离实例缺省关(launch-electron 设 FORSION_CLIP_ENTRANCE=0),别让用户真浏览器里的 Clip 找到它们。
  const doorbell = !stored.unitHostEnabled && clipEntranceOn()
  unitSelfInstanceId = stored.unitInstanceId || null
  if (!stored.unitHostEnabled && !doorbell) return
  // 实例 id:首次开启生成并回写(/unit/meta 自证身份,防 DHCP 换主誊错设备)。
  let instanceId = stored.unitInstanceId
  if (!instanceId) {
    instanceId = randomUUID()
    await saveConfig({ unitInstanceId: instanceId })
  }
  unitSelfInstanceId = instanceId
  // 端口保持稳定(便于手输 IP 直连;Clip 也只找这个口):首选已存端口/8791
  const want = stored.unitWebPort || clipEntrancePorts()[0]
  // 本机项目根种子没做完之前,远端的 /engine 一律 503(seedGatedEngine):远端没有窗口抢在种子之前改 project_path。
  if (!doorbell) void localProjectRegistry().ready().then(() => unitSessionRootsSource().ensureSeeded()).then(() => unitHub?.engineChanged()) // P1-K7a:种子做完 = starting → ready
  const webDeps = {
    getEngine: seedGatedEngine(() => {
      const st = backend.getStatus()
      return { url: st.state === 'ready' ? (st.url ?? null) : null, token: backend.getToken(), remoteMark: backend.remoteMarkSecret(), signShoot: (id: string) => backend.signShoot({ kind: 'relay', id }) }
    }, unitSessionRootsSource()),
    confirmPair: async (info: { name: string; code: string; ip: string; expires: number }): Promise<boolean | 'expired' | 'unavailable'> => {
      // 门铃实际开在的固定口(第一个被占会落到第二个):Clip 在这个口上等令牌。先记下 —— 打开互联会关掉门铃
      const bellPort = unitDoorbell?.port ?? want
      if (!(await askPair(info, doorbell))) return false
      // 门铃上点了「允许并打开」:先打开互联、等正式服务(或转发入口)在门铃那个口上起来,再放行批准 ——
      // 令牌经共用的 unitPairStore 由正式服务交出,Clip 拿到令牌后紧接着的 /unit/meta、/unit/browser-control 不会撞上换服务的空档
      if (!doorbell) return true
      return finishDoorbellApproval(info.expires, () => enableUnitHostFromDoorbell(bellPort))
    },
    browserControlCode: () => browserControlCode(localEngineRef),
    pairedDevices: {
      list: (): PairedDevice[] => unitPairedCache,
      add: async (d: PairedDevice): Promise<void> => {
        let next: PairedDevice[] = []
        await saveConfig((c) => ({ unitPairedDevices: (next = [...(c.unitPairedDevices || []), d]) })) // 以队内读到的列表为底,与并发的撤销互不抹掉
        unitPairedCache = next // 落盘成功才放行:写失败不留一台只在内存里的已配对设备
      },
    },
    readPlugins: () => (amadeusReadPlugins ? amadeusReadPlugins() : Promise.resolve([])),
    readSpaces: () => readSpacesList(),
    ...unitConfigFace({
      effective: async () => (await effectiveConfig()) as unknown as Record<string, unknown>,
      save: async (p) => { await saveConfig(p as Partial<TanguStoredConfig>) },
    }),
    // 直连 provider 元数据(模型选择器认直连模型用):**剥 apiKey/baseUrl** —— 密钥绝不出机,
    // 设备页只需要清单字段;代价=设备页朗读/生图直连不可用(它们要 key,本就该在对方机器上跑)。
    readProviders: async () => (await readProvidersFile()).map((p) => ({
      providerId: p.providerId,
      modelIds: p.modelIds || [],
      imageModelIds: p.imageModelIds || [],
      videoModelIds: p.videoModelIds || [],
      ttsModelIds: p.ttsModelIds || [],
      asrModelIds: p.asrModelIds || [],
      noVisionModelIds: p.noVisionModelIds || [],
    })),
    // 主机文件只读面(Desk/文件卡/Pin Summary 产物的数据源):realpath 钳制在
    // 工作区根 ∪ vault 根 ∪ **host 会话的 project_path 集合**(Codex P2:会话可开在任意目录,
    // 只钳默认工作区会让那些会话的 Desk/文件卡全 404;这些目录本就是 agent 的可达范围,只读不扩权)。
    // default-deny —— 越界/不存在一律 null(unitWeb 统一 404,不泄露存在性)。写/删一概不给(审计 C1)。
    readHostFile: async (p: string, maxBytes?: number) => {
      // 文件读:根本身是目录,不含。校验与读取绑在同一个 FileHandle 上(换软链的竞态读不到凭据,Codex 三轮 P1)。
      // 与下面的 openHostFile(/unit/hostfile/download)同一个解析,两条路判据不分叉。
      const opened = await openUnitScopedFile(p)
      if (!opened) return null
      const { fh, real, st } = opened
      try {
        // 上限:直连 50MB(同 fs:readFile);隧道路径由 unitWeb 按信封余量传入更小值(Codex P2:
        // base64 双重膨胀,10MB 信封实际只装得下 ~4MB 原文,超了会超时而不是优雅 tooLarge)。
        const UNIT_MAX_READ = Math.min(maxBytes || 50 * 1024 * 1024, 50 * 1024 * 1024)
        const ext = (real.split('.').pop() || '').toLowerCase()
        const UNIT_MIME: Record<string, string> = {
          md: 'text/markdown', txt: 'text/plain', html: 'text/html', htm: 'text/html', css: 'text/css',
          js: 'text/javascript', ts: 'text/plain', json: 'application/json', csv: 'text/csv',
          png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
          pdf: 'application/pdf', mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav',
        } // ponytail: fs:readFile 的 MIME_BY_EXT 是函数局部,先复制常用子集;要合并时把那张表提到模块级
        const mimeType = UNIT_MIME[ext] || 'application/octet-stream'
        if (st.size > UNIT_MAX_READ) return { mimeType, content: '', size: st.size, mtimeMs: st.mtimeMs, tooLarge: true }
        const buf = await fh.readFile()
        return { mimeType, content: buf.toString('base64'), size: st.size, mtimeMs: st.mtimeMs }
      } finally {
        await fh.close().catch(() => {})
      }
    },
    // 主机文件下载(P1-DL,/unit/hostfile/download):与 readHostFile 同一个解析,拿到的句柄交 unitWeb 流式写出(它负责关)。
    openHostFile: async (p: string) => {
      const opened = await openUnitScopedFile(p)
      return opened ? { fh: opened.fh, real: opened.real, size: opened.st.size } : null
    },
    // 主机目录/条目只读面(工作台文件面板/悬停提示的数据源):钳制同 hostfile,目录类可指根本身。
    // 与 fs:listDir / fs:stat 共用唯一真源实现(listDirImpl/statPathImpl)。写/删仍一概不给。
    readHostDir: async (p: string) => {
      const ctx = await unitScopeCtx()
      // 枚举必须钉在**已验证的 real**上(拿 p 再列会在钳制后重新解引用软链 —— 竞态改指向即可
      // 越界枚举,Codex 四轮 P2/TOCTOU),且列完再核一次对象身份(withVerifiedUnitPath);条目路径再改写回
      // **请求方命名空间**(根是软链时,realpath 命名空间会让面板认不出自己的根,三轮 P2)。逐条读取仍各自钳制。
      return withVerifiedUnitPath(p, ctx.roots, ctx.env, ctx.guard, true, async (real) => {
        const st = await stat(real).catch(() => null)
        if (!st?.isDirectory()) return null
        return (await listDirImpl(real)).map((e) => ({ ...e, path: join(p, e.name) }))
      })
    },
    readHostStat: async (p: string) => {
      const ctx = await unitScopeCtx()
      return withVerifiedUnitPath(p, ctx.roots, ctx.env, ctx.guard, true, (real) => statPathImpl(real))
    },
    vault: () => amadeusVaultFace,
    // P2P 应答(B 侧,方案 §12):acceptOffer 出 answer;DataChannel 开门后把信道接到本机 unitWeb
    // (attachHostChannel 与 Forsion Extend 里 UnitHost.handle 同构,但盖的是 P2P 专用密钥 x-unit-p2p,响应全流式)。
    // 打洞不成(waitOpen 超时)只收对端,不影响别的通路。
    p2pAnswer: async (offerSdp: string) => {
      const mgr = getP2p()
      const { peerId, sdp } = await mgr.acceptOffer(offerSdp)
      void mgr.waitOpen(peerId, 25_000).then(() => {
        attachHostChannel(mgr.channel(peerId), {
          getUnitWeb: () => ({ url: unitWeb ? `http://127.0.0.1:${unitWeb.port}` : null, p2pSecret: unitWeb?.p2pSecret ?? '' }),
          log: (m) => console.log(m),
        })
      }).catch(() => mgr.closePeer(peerId))
      return sdp
    },
    meta: { instanceId, name: hostname(), version: app.getVersion(), build: (app.isPackaged ? 'packaged' : 'dev') as 'packaged' | 'dev' },
    rosterUnitId: selfRosterUnitId,
    appearance: () => (uiAppearance ? { ...uiAppearance, locale: mainLocale() } : null),
    webDistDir: (): string | null => {
      const env = process.env.TANGU_UNIT_WEB_DIST
      if (env && existsSync(env)) return env
      const bundled = join(process.resourcesPath || '', 'unit-web') // 捆包落点(electron-builder extraResources)
      if (existsSync(bundled)) return bundled
      const dev = join(app.getAppPath(), 'unit-web-dist') // dev:build-unit-web.mjs 的产物,免设环境变量
      return existsSync(dev) ? dev : null
    },
    log: (m: string) => console.log(m),
    onSessionsChanged: () => {
      for (const win of [mainWindow, ...detachedWindows.values()]) {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send('window:mainAction', 'sessions-changed')
        }
      }
    },
    remoteAccess: remoteSessions.gate, // P1-K4:会话档闸(同步;K2 的 remoteLock 放在相邻一行)
    ...(PRODUCT.agentBackend ? { remoteLock: () => remoteSafety.isLocked() } : {}), // P1-K2:急停后远端只剩读 + 中止(同步内存镜像)
  }
  // 配对名单在队列里现读,别用开头那份快照:上面几处 await 期间用户可能刚撤销了设备,旧快照会把它重新放行
  unitPairedCache = await configQueue(async () => (await loadConfig()).unitPairedDevices || [])
  await remoteSessions.ready // P1-K4:迁移读完再开门(之前闸本就 fail closed,这里只为首个请求拿到真状态)
  if (doorbell) {
    // 门铃不退到随机端口:Clip 只探固定口;两个都被占就不开,Clip 那边照旧提示没找到
    for (const port of clipEntrancePorts()) {
      try { unitDoorbell = await startUnitWeb(webDeps, { port, pairs: unitPairStore, doorbell: { origins: [CLIP_ORIGIN] } }); break } catch (e: any) { console.log(`[unit-web] 门铃没开在 ${port}(端口被占?):${e?.message || e}`) }
    }
    return
  }
  try {
    // 被占则退化系统分配并回写。
    // 台架开关(同 FORSION_UNIT_AUTO_PAIR 的双闸:非打包 + 显式 env):只听回环。自动批准配对时绝不能把这台的引擎露到局域网
    const bindHost = !app.isPackaged && process.env.FORSION_UNIT_BIND_LOOPBACK === '1' ? '127.0.0.1' : undefined
    try {
      unitWeb = await startUnitWeb(webDeps, { port: want, bindHost, pairs: unitPairStore })
    } catch {
      unitWeb = await startUnitWeb(webDeps, { port: 0, bindHost, pairs: unitPairStore })
    }
    if (unitWeb.port !== stored.unitWebPort) await saveConfig({ unitWebPort: unitWeb.port })
    console.log(`[unit-web] 已启动:${unitLanUrl() ?? `http://127.0.0.1:${unitWeb.port}`}`)
    // 互联口不在 Clip 的固定口上(撞过口、退到随机口后一直记着):回环固定口上另开转发入口,Clip 照样找得到
    if (clipEntranceOn() && !clipEntrancePorts().includes(unitWeb.port)) {
      unitEntrance = await startClipEntrance({ ports: clipEntrancePorts(), origins: [CLIP_ORIGIN], target: () => unitWeb, log: (m) => console.log(m) }).catch(() => null)
    }
  } catch (e: any) {
    console.error('[unit-web] 启动失败:', e?.message || e)
    return
  }
  // P1-K5:配对读不出来(钥匙串拒绝 / 被重置 / 迁移校验没过)= 只起局域网面,不建设备通道,**绝不自动重新登记**
  // (新 unit id 会让别的设备对本机的信任全部作废);等本机「重试」或「重新登记本机」(secrets:* IPC)。
  if (deviceSecrets.unitHostStartPlan({ enabled: stored.unitHostEnabled, pairing: pairing.state }) === 'web-only-locked') {
    console.warn('[unit] 设备凭据读不出来:只起局域网面,不建设备通道')
    return
  }
  // 云端设备通道(隧道 + P1-K7a caps 上报器)住在 Forsion Extend(0.6 起,unitHubSeam.ts):没装载 = 只起局域网面。
  if (!unitHubFactory) {
    console.log('[unit] 没有 Forsion Extend 的设备通道:只起局域网面,不经云端中转')
    return
  }
  const hub: UnitHubInstance = unitHubFactory({
    getCreds: () => ({ cloudUrl: unitHostCloudUrl, token: loadTanguCreds().token || '' }),
    getUnitWeb: () => ({ url: unitWeb ? `http://127.0.0.1:${unitWeb.port}` : null, internalSecret: unitWeb?.internalSecret ?? '' }),
    // 调用方断言(P1 · K1)宿主签:钥是这个 unitWeb 实例的 per-boot proxyCallerKey,签哪些路径与验签都在 unitCaller.ts
    callerHeaders: makeCallerHeaders(() => unitWeb?.proxyCallerKey ?? '', (m) => console.log(m)),
    getLanUrl: () => unitLanUrl(),
    getPairing: () => unitHostPairing,
    // 入册回包到达时这个通道已被 refreshUnitHost 换掉(停用 / 换账号):旧那一轮的配对不许落盘(Codex 评审 P1)。
    // 残余窗口(检查通过后才换号)由通道 403/404 → clearPairing → 重新入册自愈。
    ...pairingWriters(() => unitHub === hub, async (p) => { unitHostPairing = p; selfUnitId.note(p); await deviceSecrets.setUnitPairing(p) }),
    // caps 上报器每次现算(通道 ready 之后报一次,backend.onStatus / 种子做完再报变化)
    engineCaps: () => engineCapsState({ agentBackend: PRODUCT.agentBackend, backend: backend.getStatus().state, seeded: unitSessionRootsSource().seeded() }),
    log: (m) => console.log(m),
  })
  unitHub = hub
  hub.start()
}
let unitPairedCache: PairedDevice[] = []

/** renderer 视角的有效配置:managed 就绪时 backendUrl/token 来自托管子进程。
 *  externalConnection = **落盘的**外部连接地址 / 令牌(不被托管折算覆盖):设置页从托管切到外部时用它填表,
 *  不能拿托管后端的临时地址 / 令牌当外部配置写回去(Codex 第一轮 A-1)。 */
async function effectiveConfig(): Promise<
  TanguStoredConfig & {
    backendState: BackendStatus
    homeDir: string
    forsionMcp: { running: boolean; url: string | null; token: string }
    externalConnection: { backendUrl: string; token: string }
  }
> {
  const stored = await loadConfig()
  const st = backend.getStatus()
  const homeDir = app.getPath('home')
  const forsionMcp = forsionMcpStatus()
  // 默认工作区目录折算为有效绝对路径(并确保存在),renderer 用它建「Tangu 默认工作区」会话。
  const defaultWorkspaceDir = await ensureDefaultWorkspaceDir(stored)
  // 内置浏览器给隧道设备页注入 Authorization 的前缀(effectiveConfig 被 boot/配置变更高频调用,借道刷新)。
  unitCloudBase = normalizeCloudBase(stored.cloudUrl)
  const externalConnection = { backendUrl: stored.backendUrl, token: stored.token }
  if (stored.mode === 'managed' && st.state === 'ready' && st.url) {
    return { ...stored, backendUrl: st.url, token: backend.getToken(), backendState: st, homeDir, defaultWorkspaceDir, forsionMcp, externalConnection }
  }
  return { ...stored, backendState: st, homeDir, defaultWorkspaceDir, forsionMcp, externalConnection }
}

// 引擎的 npm 热更新(engineUpdates.ts):第一次拉起引擎之前收拾一遍 engine 目录,并把「下次会跑哪一版 / 停用哪一版」
// 交给 backend。只在打包版做 —— dev 跑的是包根现编的 dist,不经启动器。
let engineOverlay: EngineOverlayHandle | null = null
let engineOverlayInit: Promise<void> | null = null
function initEngineOverlay(): Promise<void> {
  return (engineOverlayInit ??= (async () => {
    if (!app.isPackaged || !PRODUCT.agentBackend) return
    engineOverlay = await setupEngineOverlay({ bundledRoot: join(process.resourcesPath, 'tangu-server'), forsionHome: forsionHomeDir(), desktopVersion: app.getVersion(), log: (m) => console.log(m) })
    if (engineOverlay) backend.setEngineOverlay(engineOverlay.control)
  })().catch((e) => console.warn('[engine-updates] 初始化失败(忽略,引擎照常跑自带的):', (e as Error)?.message)))
}

// Tangu 界面半身的运行时加载(界面热更新 4b;electron/coreTangu.ts):界面跟着引擎走,从引擎选中的那份目录读 ui/main.js。
// 打包版走它;dev 要 TANGU_UI=bundle(读仓里 tangu-agent/ui/main.js,先跑 desktop 的 node scripts/build-tangu-ui.mjs)。
const coreTanguOn = PRODUCT.agentBackend && (app.isPackaged || process.env.TANGU_UI === 'bundle')
const coreTangu = createCoreTangu({
  bundledRoot: BackendManager.engineRoot() ?? join(process.resourcesPath, 'tangu-server'),
  desktopVersion: app.getVersion(),
  overlay: async (version) => {
    await initEngineOverlay()
    const h = engineOverlay
    const v = version ?? h?.control.active()
    if (!h || !v) return null
    const dir = join(h.root, v)
    // 不带版本 = active() 已经按 checkOverlay 挑过;点名某一版(正在跑的那版)要再核一遍,磁盘上的它可能已经变了
    return version === undefined || h.api.checkOverlay(dir, h.bundledRoot).ok ? { version: v, dir } : null
  },
  runningOverlay: () => (backend.getStatus().state === 'ready' ? backend.engineOverlayVersion() : undefined),
  // 验过返回 null:别写成 `fn?.() ?? '…'` —— null 会被 ?? 当成「没这个函数」,热更新版界面就永远不收(4d 演练抓到的)
  verify: (signature, files) => {
    const fn = engineOverlay?.api.verifySignedBytes
    return fn ? fn(signature, files) : 'the engine overlay API cannot verify bytes'
  },
  demote: (version, reason) => engineOverlay?.control.demote(version, reason),
  log: (m) => console.log(m),
})

// 串行化:连续 config:set(如先改 cloudUrl 再改 sandbox)触发的多次 ensureBackend
// 排队执行,避免并发 start() 双 spawn/端口竞争。
// reason(必填,中断任务续跑方案 B):这次若要停掉正在跑的引擎,写进 shutdown-intent.json 的原因 —— 引擎据此把在途任务
// 记成 interrupted(<原因>),下次启动按门控接着做。defer = 改设置这类重启:有任务在跑就等任务结束再重启(engineRestart.ts),
// 调用方不等;登录登出、手点重启、要立刻用新引擎的调用方不带。
let ensureChain: Promise<void> = Promise.resolve()
function ensureBackend(reason: EngineStopReason, opts?: { defer?: boolean }): Promise<void> {
  if (!PRODUCT.agentBackend) return Promise.resolve() // 产品档案:本变体不捆 agent 托管后端
  if (SANDBOX) return Promise.resolve() // 沙箱不起引擎(设置页里切到托管也不起;契约 plugin-sandbox.md §6)
  if (opts?.defer) return deferredEngineRestart.request()
  deferredEngineRestart.cancel() // 排在后面的这次立即重启现读配置,等着的那次一并生效
  ensureChain = ensureChain.then(async () => {
    // 退出 / 清数据已开始:那边自己带着原因停引擎(清数据只清桌面设置时是 engine_stop),排在队里的这次别抢先用自己的原因停
    if (isQuitting) return
    // 先停旧引擎、再读配置(评审 #4):旧进程退出最多要等 5s,这期间存下的设置 / 提供方也要算进这一次 ——
    // 读在停之前的话,它们得再重启一回。两条分支本来都要停(下面 start 里的 stop 此时手里已没有进程,不再写意图)。
    await backend.stop(reason)
    const requireSavedProviders = deferredEngineRestart.markCovered()
    const stored = await loadConfig()
    backend.setAutoResume(stored.autoResumeInterrupted !== false)
    // 商店里内置的 skills.sh 来源开着,Tangu 才搜得到收录技能;读不到来源状态按关算
    backend.setMarketCollected(storeSources ? await storeSources.collectedOn().catch(() => false) : false)
    // 「允许其他设备连接本机」开着时引擎必须常驻:本机 UI 切去别的 Unit(mode≠managed)
    // 也不能停 —— 停了 = 别的设备那头断服(设备通道与局域网面的转发目标就是这个引擎)。
    if (stored.mode !== 'managed' && !stored.unitHostEnabled) {
      startupTiming.noEngine()
      telemetryStartup.noEngine()
      return
    }
    const defaultWorkspaceDir = await ensureDefaultWorkspaceDir(stored)
    await initEngineOverlay() // 必须排在下面的 isQuitting 检查之前:它之后到 backend.start 之间不能再有 await
    // 退出 / 清数据已开始(那边刚 stop 过):排在队里的这次若照常拉起,App 一退引擎就成了孤儿。
    // backend.stop() 的代号只作废已进 start() 的链,拦不住还在上面两个 await 里的这一次。
    if (isQuitting) return
    await backend.start({
      cloudUrl: stored.cloudUrl,
      requireSavedProviders,
      modelId: stored.modelId || undefined,
      sandbox: stored.sandbox,
      pythonMode: stored.pythonMode,
      mirror: stored.mirror,
      browserEnabled: stored.browserEnabled,
      browserEngine: stored.browserEngine,
      browserSearchEngine: stored.browserSearchEngine,
      browserAllowPrivateUrls: stored.browserAllowPrivateUrls,
      browserCommandTimeoutMs: stored.browserCommandTimeoutMs,
      defaultWorkspaceDir,
    }, reason)
  }).catch((e) => {
    startupTiming.noEngine()
    console.error('[tangu-desktop] ensureBackend failed:', e)
  })
  deferredEngineRestart.track(ensureChain) // 这次进行中:期间来的「改设置重启」先等它,已被带上的不再排第二次
  return ensureChain
}
/** 改设置引起的重启:有任务在跑就等它们都结束(每 5s 问一次 restart-status),引擎没在跑 / 问不到就立即重启。
 *  等待放在 ensureChain 之外:排在链里会把账号切换、退出都堵在一个忙着的引擎后面。 */
const deferredEngineRestart = createDeferredRestart({
  probe: async () => {
    if (isQuitting) return 'down'
    const st = backend.getStatus()
    if (st.state !== 'ready' || !st.url) return 'down'
    const activity = await readRestartActivity(st.url, backend.getToken())
    return activity.tasks > 0 ? 'busy' : 'idle'
  },
  restart: () => (isQuitting ? Promise.resolve() : ensureBackend('engine_restart')),
  onDeferred: () => {
    console.log('[tangu-desktop] engine restart deferred until running tasks finish')
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('backend:restartDeferred')
  },
})

/** 所有窗口(主窗 + 独立窗 + mini + floating)共用的 webPreferences:同一份 preload → 同一 window.tangu 暴露面。 */
/** 台架静默:Playwright 起的实例(或 TANGU_HARNESS_QUIET=1)窗口一律 showInactive —— 不激活 App、不抢用户前台焦点。
 *  TANGU_HARNESS_QUIET=0 强制关(测聚焦语义的台架 / 负对照用);人起的 dev / 安装版不受影响。
 *  主窗 / 独立窗 / 浮动面板另外压到普通窗口之下(见 sinkForHarness),不盖住用户正在用的 App。
 *  ponytail: 不做全隐藏 —— 隐藏窗的截图 / 点击实测不挂,但几十个台架断言 isVisible(),藏起来就得伪造可见性。 */
const QUIET_WINDOWS = process.env.TANGU_HARNESS_QUIET
  ? process.env.TANGU_HARNESS_QUIET === '1'
  : typeof (globalThis as { __playwright_run?: unknown }).__playwright_run === 'function'

// 台架跳过 macOS「重新打开窗口」询问:台架与 dev 共用 com.github.Electron,它崩过后 AppKit 在 -[NSApplication run] →
// _handleAEOpenEvent 里弹 NSAlert 模态框,ready 永不来 → 台架零输出挂死(09-27 多会话同时中招)。注册域只在内存、不落盘;
// AppKit 在主脚本同步段之后才读这个键(09-28 注入探针实证,仪器 npm run check:persistignore)。
if (QUIET_WINDOWS && process.platform === 'darwin') systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true })

// ── 帮助改进 Forsion(匿名遥测)的宿主那一半:只采集、转发给 Extend(CloudHost.telemetry),自己不存不发(telemetryHost.ts)──
// 模块装载即建:Extend 在 whenReady 里订阅,之前的启动期崩溃先攒着(≤50 条)等它来回放。
// 台架 = QUIET_WINDOWS(TANGU_HARNESS_QUIET 或 Playwright 起的实例);插件沙箱是另起的一份 Forsion,也不算。
let telemetryBeta: boolean | null = null
const refreshTelemetryChannel = (): void => { void betaChannelOn().then((b) => { telemetryBeta = b }, () => {}) }
const telemetry = createTelemetryHost({
  packaged: telemetryPackaged({
    isPackaged: app.isPackaged, harness: QUIET_WINDOWS || !!process.env.TANGU_HARNESS_QUIET, sandbox: !!SANDBOX, env: process.env.FORSION_TELEMETRY,
  }),
  sessionId: randomUUID(),
  // 更新通道现读 config(每次读完更新缓存、先回上一次的值);还没读到时按版本号:预发布号 = beta
  channel: () => { refreshTelemetryChannel(); return (telemetryBeta ?? app.getVersion().includes('-')) ? 'beta' : 'stable' },
  coreVersion: () => (PRODUCT.agentBackend ? backend.engineVersion() ?? backend.engineOverlayVersion() : null),
  log: (m) => console.warn(m),
  // 台架旁路:FORSION_TELEMETRY_TRACE=<文件> 时把交给 Extend 的每条事件(已过白名单整形)追加成一行 JSON(e2e:telemetry 用)
  ...(process.env.FORSION_TELEMETRY_TRACE ? { tap: (ev) => appendFileSync(process.env.FORSION_TELEMETRY_TRACE!, `${JSON.stringify(ev)}\n`) } : {}),
})
refreshTelemetryChannel()
const uptimeS = (): number => Math.round(process.uptime())
// 主进程异常:用 uncaughtExceptionMonitor 只旁听,不改 Electron 原本的处理(挂 uncaughtException 会把它吞掉)。
process.on('uncaughtExceptionMonitor', (err, origin) => {
  telemetry.emit('crash', crashFromError('main', origin === 'unhandledRejection' ? 'rejection' : 'exception', err, { uptimeS: uptimeS() }))
})
// 没人接的 rejection 不另挂 unhandledRejection 监听:挂了 Node 就不再把它转成 uncaughtException,Electron 原本的错误框也没了。
// 默认 throw 模式下它照样走到上面的 monitor(origin = 'unhandledRejection')。
/** startup 那条:主窗首帧 + 引擎就绪(进程起来之后的毫秒)。无托管引擎 / 一分钟内没就绪就只带首帧。 */
const telemetryStartup = createStartupTracker({
  expectEngine: PRODUCT.agentBackend && !SANDBOX, waitMs: 60_000,
  emit: (props) => telemetry.emit('perf', props),
})

function present(win: BrowserWindow): void {
  if (QUIET_WINDOWS) win.showInactive()
  else { win.show(); win.focus() }
}

function restoreAndPresent(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore()
  present(win)
}

/** 台架的主窗 / 独立窗 / 浮动面板压到所有普通窗口之下(macOS 窗口层级 -1)。showInactive 只是不抢键盘焦点,
 *  窗口照样盖在用户正在用的 App 上面;压下去之后它仍然可见,isVisible / 截图 / 点击 / 动画帧照常
 *  (仪器 npm run check:quietfocus 读系统窗口列表里的层级)。压下去的窗 isAlwaysOnTop() 恒为 true(层级不是 0),别拿它判是否置顶。Mini / App Dock /
 *  权限引导这些本来就要浮在别的 App 上的小窗不压。层级名只在 macOS 有意义,Windows 上传 true 就是置顶,所以只管 darwin。 */
function sinkForHarness(win: BrowserWindow): void {
  if (QUIET_WINDOWS && process.platform === 'darwin') win.setAlwaysOnTop(true, 'normal', -1)
}

function satelliteWebPreferences(): Electron.WebPreferences {
  return {
    preload: join(__dirname, '../preload/preload.mjs'),
    contextIsolation: true,
    nodeIntegration: false,
    // sandbox:true 不支持 ESM preload(electron-vite 产出 .mjs);renderer 无 Node 能力,暴露面仅 contextBridge 最小 API。
    sandbox: false,
    plugins: true, // Chromium 内置 PDFium(blob pdf 预览)
    webviewTag: true, // 内置浏览器(builtin:browser)用 <webview>;guest 的 preload/nodeIntegration 在 will-attach-webview 里强制剥掉
  }
}

/** 子窗口打开处理:http(s) 回投渲染层(它决定进内置浏览器还是系统浏览器),其余一律拒绝(不产生游离子窗口)。
 *  回投而非主进程直接判:内置浏览器的开关/设置都住渲染层 localStorage,主进程不复制一份真源。
 *  渲染层的 openUrlRouter 在**每种窗口**(主/独立/mini)都装,没有内置浏览器的窗口自己转 openExternal。
 *  fromGuest = 这次是内置浏览器里的页面(<webview> guest)自己开的新窗口:带给渲染层,它据此把新窗口留在
 *  内置浏览器里、不看「应用内链接」开关 —— 远程设备页的附件、网页应用的登录跳转都靠这个分区里的凭据 /
 *  会话,交给系统浏览器就是 401(该开关 2026-10-05 起缺省关,不带这个标记等于缺省全坏)。 */
function openUrlHandler(wc: Electron.WebContents, fromGuest = false) {
  return ({ url }: { url: string }): { action: 'deny' } => {
    if (isHttpUrl(url)) {
      if (!wc.isDestroyed()) wc.send('app:open-url', url, fromGuest)
      else shell.openExternal(url)
    } else if (!fromGuest && isForsionUrl(url)) deliverDeepLink(url) // 应用自己页里 window.open 的 forsion://(链接卡的「打开」);网页里的不认
    return { action: 'deny' }
  }
}

/** http(s) 判定:交给 URL 解析,不用正则(畸形串按正则可能误判)。 */
export function isHttpUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false
  try {
    const p = new URL(url).protocol
    return p === 'http:' || p === 'https:'
  } catch { return false }
}

/** IPC 可信来源:必须是我们自己开的窗口的**顶层** WebContents。
 *  webview guest / 子 frame / 已销毁的 sender 一律拒 —— 否则一旦 renderer 逃逸,
 *  `pty:spawn` 就是白送一个登录 shell(Electron 安全须知 #17:校验每条 IPC 的 sender)。 */
/** 屏幕共享的**预选源**:webContents.id → { 源 id, 存入时刻 }。渲染层选完先存这儿,
 *  setDisplayMediaRequestHandler 取用即删(见 app.whenReady 里那段)。按 wc 分桶,
 *  免得 mini 窗与主窗互相顶掉对方的选择。
 *  ⚠️ 两条清理都必要:①「选了源但没调 getDisplayMedia 就关窗」会永久留条目,而 webContents.id
 *  是**会被复用**的 —— 新窗口可能捡到上一个窗口的预选(共享出用户没选的屏幕);② 超时作废,
 *  预选只在「选完立刻调用」这一瞬有意义,留久了同样是给复用留口子。 */
const SHARE_PRESELECT_TTL_MS = 60_000
const pendingShareSource = new Map<number, { id: string; at: number }>()

export function isTrustedSender(e: { sender: Electron.WebContents; senderFrame?: Electron.WebFrameMain | null }): boolean {
  const wc = e.sender
  if (!wc || wc.isDestroyed()) return false
  if (wc.getType() === 'webview') return false
  if (!BrowserWindow.fromWebContents(wc)) return false // 只认真实窗口的顶层 contents
  const frame = e.senderFrame
  if (frame && frame !== wc.mainFrame) return false // 子 frame 不算
  return true
}

// Login and thumbnail windows also own WebContents. Only the app renderer gets the general preload.
const appRenderers = new WeakSet<Electron.WebContents>()
function isTrustedAppSender({ sender, senderFrame }: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>, capsule?: BrowserWindow | null): boolean {
  if (!senderFrame || !isTrustedSender({ sender, senderFrame })) return false
  return appRenderers.has(sender) || (!!capsule && !capsule.isDestroyed() && capsule.webContents === sender)
}

/** 拖入 OS 文件的默认导航会把 SPA 冲掉;SPA 自身从不整页导航到 file:,一律拦下
 *  (渲染层 fileDropGuard 已兜底,这里主进程各窗再加一道)。 */
function hardenNav(wc: Electron.WebContents): void {
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) e.preventDefault()
    // 外站 http(s) 也一律拦下并改走外链路由。SPA 自己从不整页导航到别的源,能走到这儿的
    // 只有「渲染出来的 <a href> 被点了」——markdown 里随便一条链接(聊天回复、远端拉来的
    // 更新说明)就能把整个应用页面替换成第三方网页,而那个 BrowserWindow 上挂着 preload。
    else if (/^https?:/i.test(url) && new URL(url).origin !== new URL(wc.getURL() || 'about:blank').origin) {
      e.preventDefault()
      if (!wc.isDestroyed()) wc.send('app:open-url', url)
    }
  })
}

function attachViewNavigation(win: BrowserWindow): void {
  const host = win.webContents
  const go = (direction: 'back' | 'forward'): void => {
    if (!host.isDestroyed()) host.send('window:view-navigation', direction)
  }
  const attachMouse = (contents: Electron.WebContents): void => {
    contents.on('before-mouse-event', (event, input) => {
      // Electron also reports 'back' and 'forward' at runtime, although its MouseInputEvent type omits them.
      const button = input.button as string | undefined
      if (button !== 'back' && button !== 'forward') return
      if (input.type !== 'mouseDown' && input.type !== 'mouseUp') return
      event.preventDefault()
      // Linux's window already emits app-command for the same physical button press.
      if (input.type === 'mouseUp' && process.platform !== 'linux') go(button)
    })
  }
  attachMouse(host)
  // The embedded browser receives mouse input in a separate WebContents.
  host.on('did-attach-webview', (_event, guest) => {
    if (guest.session === session.fromPartition(BROWSER_PARTITION)) attachMouse(guest)
  })
  win.on('app-command', (event, command) => {
    if (command !== 'browser-backward' && command !== 'browser-forward') return
    event.preventDefault()
    go(command === 'browser-backward' ? 'back' : 'forward')
  })
}

// 内置浏览器 <webview> 的安全边界:guest 装的是**任意第三方网页**,不是我们的代码。
//  - will-attach-webview:强制剥掉 preload / nodeIntegration / 套娃 webviewTag —— 渲染层就算写错
//    属性也拿不到 window.tangu(否则等于把 PTY/文件读写送给任意站点);
//  - did-attach-webview:站点里的 target=_blank 回投**宿主**渲染层(带 fromGuest)→ 开成新的内置浏览器标签,不产生游离窗。
// guest 不套 hardenNav:本地 .html 预览要允许 file: 内的相对跳转。
//  - 插件网页表面(ctx.ui.mountWebSurface,shared/pluginSurface.ts):分区名对、首个地址是本机时给它自己的分区(不和内置浏览器
//    混 cookie),权限只给写剪贴板;页面自己只能在同源里跳,别的地址回投渲染层照普通链接开。其余加固和内置浏览器完全一样。
const pluginSurfaceSessions = new WeakSet<Electron.Session>()
function pluginSurfaceSession(partition: string): void {
  const ses = session.fromPartition(partition)
  if (pluginSurfaceSessions.has(ses)) return
  pluginSurfaceSessions.add(ses)
  const allow = (p: string): boolean => PLUGIN_SURFACE_PERMISSIONS.includes(p)
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(allow(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => allow(permission))
  ses.setDevicePermissionHandler(() => false)
}
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (_ev, webPreferences, params) => {
    const surface = acceptPluginSurface(params.partition, params.src)
    if (surface) pluginSurfaceSession(surface)
    const browserTask = browserControl.acceptPartition(contents, params.partition, params.src)
    // 全部写死,不是「删掉危险的」——渲染层能塞进来的键太多(sandbox/webSecurity/…),
    // 白名单式覆写才封得住;partition 也钉死,否则空 partition 会落回权限全放行的 defaultSession。
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.nodeIntegrationInWorker = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webSecurity = true
    webPreferences.allowRunningInsecureContent = false
    webPreferences.experimentalFeatures = false
    webPreferences.webviewTag = false
    ;(webPreferences as Record<string, unknown>).allowFileAccessFromFiles = false // 本地 .html 不许读同盘其它文件
    webPreferences.partition = surface ?? browserTask ?? BROWSER_PARTITION
    params.partition = surface ?? browserTask ?? BROWSER_PARTITION
    // 内置浏览器与本地 HTML 预览要像浏览器标签一样自己画画布底色。guest 缺省 transparent: true:
    // 页面根元素声明 color-scheme: dark 时文字随之变白,画布却保持透明,露出宿主写死的白底 → 白字压白底
    // (11-26 白屏,台架 check:previewscheme)。插件网页表面不动:它们可能有意透出宿主的主题底色。
    if (!surface) webPreferences.transparent = false
    delete params.nodeintegration
    delete params.nodeintegrationinsubframes
    delete params.disablewebsecurity
    delete params.webpreferences
  })
  contents.on('did-attach-webview', (_ev, guest) => {
    const open = openUrlHandler(contents, true)
    if (pluginSurfaceSessions.has(guest.session)) {
      const keep = (e: Electron.Event, url: string, outside: boolean): void => {
        if (surfaceNavigationAllowed(guest.getURL(), url)) return
        e.preventDefault()
        if (outside) open({ url })
      }
      guest.on('will-navigate', (e, url) => keep(e, url, true))
      guest.on('will-redirect', (e, url) => keep(e, url, false))
    }
    guest.setWindowOpenHandler((d) => {
      // 已绑定的设备页开**它自己**中转下的地址(撕出视图 / 同源 window.open):给回投后新开的那张页发一次性许可
      if (browserControl.interceptPopup(guest, d.url)) return { action: 'deny' }
      const b = unitFrames.get(guest.id)
      if (b && !guest.isDestroyed()) unitOpenGrants.issue(b, d.url, unitAccountKey(), unitCloudBase, { pageUrl: guest.getURL(), referrerUrl: d.referrer?.url })
      return open(d)
    })
  })
})

const MAIN_WINDOW_MIN_WIDTH = 880
const WHOLE_UNIT_MIN_WIDTH = 480

function fitMainWindowToMinimumWidth(win: BrowserWindow): void {
  if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) return
  const [width] = win.getMinimumSize()
  const bounds = win.getBounds()
  if (bounds.width >= width) return
  const work = screen.getDisplayMatching(bounds).workArea
  const x = Math.max(work.x, Math.min(bounds.x, work.x + work.width - width))
  win.setBounds({ ...bounds, x, width })
}

function setWholeUnitMinimumWidth(win: BrowserWindow, wholeUnit: boolean): void {
  const width = wholeUnit ? WHOLE_UNIT_MIN_WIDTH : MAIN_WINDOW_MIN_WIDTH
  const [previousWidth, minHeight] = win.getMinimumSize()
  if (width !== previousWidth) win.setMinimumSize(width, minHeight)
  if (!wholeUnit) fitMainWindowToMinimumWidth(win)
}

function createWindow(presentEarly?: (win: BrowserWindow) => void): void {
  // Windows/Linux 默认会渲染 File/Edit/View/Window 菜单条;macOS 菜单在系统栏(不在窗口内)。
  // 置空菜单让 Windows/Linux 与 macOS 观感一致(无窗口内菜单条);文本框的复制/粘贴等由 Chromium 原生处理,不依赖菜单。
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)

  // 演示舞台:内容区正好是参数给的尺寸(可以比屏幕大,macOS 不然会把高压到屏幕高);不透明(玻璃在舞台里关掉,截图不透出桌面)
  const stage = SANDBOX?.stage
  const stageDark = (SANDBOX?.ui as { storage?: Record<string, string> } | undefined)?.storage?.forsion_theme === 'dark'
  mainWindow = new BrowserWindow({
    // mac 原生玻璃(设计语言的 windowMaterial: system-glass)缺省「窗口不激活就变实心灰」;用户边看别的窗口边用(或在 Claude 里
    // 说话时看它)整片侧栏都是死灰,壁纸颜色透不上来(12-11 实拍)。照 Claude 桌面端常亮。没开原生材质时这项不起作用。
    visualEffectState: 'active',
    width: stage ? stage.window.width : 1200,
    height: stage ? stage.window.height : 820,
    minWidth: stage ? 640 : MAIN_WINDOW_MIN_WIDTH,
    minHeight: stage ? 480 : 600,
    // 尺寸定死:用户拖了 / 最大化了,截出来的就不是参数给的尺寸(Codex 11-20)
    ...(stage ? { useContentSize: true, enableLargerThanScreen: true, resizable: false, maximizable: false, fullScreenable: false } : {}),
    ...tabTitleBarOptions(),
    autoHideMenuBar: true, // 即便保留了菜单也不在窗口内显示(Alt 不唤出);与置空菜单双保险
    // macOS 系统玻璃必须在建窗时具备透明能力;是否真的启用 vibrancy 由当前主题经 IPC 动态决定。
    // Windows 不开 transparent:DWM 背景材质(Acrylic)只要窗口底色全透即可,由同一条 IPC 动态切换。
    transparent: process.platform === 'darwin' && !stage,
    backgroundColor: stage ? (stageDark ? '#1b1b1a' : '#fbf8f5') : process.platform === 'darwin' ? '#00000000' : '#fbf8f5',
    // Let the early HTML paint the saved light/dark splash before showing the native window.
    show: false,
    webPreferences: satelliteWebPreferences(),
  })
  startupTiming.watchWindow(mainWindow, () => mainWindow, isTrustedSender)
  watchTabTitleBar(mainWindow)
  attachViewNavigation(mainWindow)
  sinkForHarness(mainWindow)
  const created = mainWindow
  arrivalContent = createArrivalContent()
  // An explicit shortcut has a short-lived Windows foreground source. Hand it off once the HWND exists.
  presentEarly?.(created)
  created.once('ready-to-show', () => {
    telemetryStartup.firstFrame(process.uptime() * 1000) // 只认第一次(主窗被销毁重建时这里会再来)
    // 由 Space 桌面快捷方式冷启动:主窗照建(托盘 / 引擎 / Dock 点开都靠它),只是先不显示;之后任何 showMainWindow 照常叫出来。
    if (hideMainOnLaunch) { hideMainOnLaunch = false; return }
    if (created === mainWindow) arrivalContent?.seen()
    if (!presentEarly && created === mainWindow && !created.isDestroyed()) present(created)
    unitCompanion?.windowChanged()
  })

  {
    // 插件桌面小窗:只放行 pluginDesktopWindows 刚发出去的一次性窗口名,其余照旧(http 回投渲染层、别的一律拒)
    const wc = mainWindow.webContents
    const openUrl = openUrlHandler(wc)
    wc.setWindowOpenHandler((d) => desktopWindows().handleWindowOpen(d) ?? openUrl(d))
    wc.on('did-create-window', (child, details) => desktopWindows().onDidCreateWindow(child, details))
    desktopWindows().attachMain(wc)
  }
  hardenNav(mainWindow.webContents)
  // The audio graph runs in this renderer. Protecting only the browser process
  // leaves the renderer's Windows timer policy at its system-managed default.
  const audioContents = mainWindow.webContents
  audioContents.on('did-finish-load', () => {
    if (audioContents.isDestroyed()) return
    void protectWindowsAudioClock(audioContents.getOSProcessId()).then(result => {
      if (result.detail) console.warn('[audio-clock] Windows timer protection unavailable:', result.detail)
    })
  })
  // deep link 推送门:reload(Cmd+R)换掉渲染层监听者但 webContents 不变 → 每次开载都翻回「未就绪」,
  // 等新一代渲染层来 drain(否则 push 进虚空,URL 丢失)。
  mainWindow.webContents.on('did-start-loading', () => {
    deepLinkReady = false; mainPanelReady = false
    miniSession = { sessionId: null, runId: null }; miniAutoPanel?.refresh()
  })
  if (process.platform === 'win32' && !stage) {
    const win = mainWindow
    // Reset the local constraint if the renderer is replaced before it can report that it left Unit view.
    win.webContents.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) setWholeUnitMinimumWidth(win, false)
    })
    win.on('leave-full-screen', () => fitMainWindowToMinimumWidth(win))
  }
  // 主进程文案(托盘 / 对话框 / 通知,mainI18n)跟随界面语言:由渲染层挂载时与每次切换经 ui:locale 报上来的**生效**语言喂入
  // (P1-KF,见 uiLocaleSync.ts)。这里刻意不再读 localStorage `tangu_locale`:那是「手选」键,② 系统 / ③ IP 判出的语言不写它,
  // 读到 null 还会把渲染层已报上来的语言重置回系统。

  // 崩溃自愈:渲染进程被 OOM / GPU 崩溃杀死时,窗口只剩一张白页且不会自己恢复(React ErrorBoundary
  // 只接 JS 渲染异常,接不到进程级死亡)。这里监听进程死亡 + 无响应 + 加载失败,自动 reload 兜底。
  mainWindow.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') recoverRenderer(`render-process-gone:${d.reason}`)
  })
  mainWindow.webContents.on('unresponsive', () => recoverRenderer('unresponsive'))
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) recoverRenderer(`did-fail-load:${code} ${desc}`) // -3=ERR_ABORTED(外链 deny),忽略
  })

  // 关闭窗口按 config.closeAction(electron/closeAction.ts):缺省先问「退出 / 在后台运行 / 取消」;
  // 隐藏 = 常驻托盘(后端/Muse 不中断);退出走和托盘「退出」同一条路(before-quit 的退出前确认、停后端照旧)。
  mainWindow.on('close', (e) => {
    if (isQuitting) return
    if (unitCompanion?.closing()) { e.preventDefault(); return } // 组织的 Unit,个人那份还开着:收起,留在后台
    if (!MACHINE_OWNER) { isQuitting = true; app.quit(); return } // 沙箱与文件夹 Unit 不进托盘(没有托盘):关窗就停
    e.preventDefault()
    void onMainWindowClose()
  })

  // macOS 上这两个事件要等窗口真的露出来 / 被挡住才发:显示和收起的地方都另外直接报一次
  // 平常关窗走上面的 close,只是收起;到这里是窗口意外没了。对方已经收起,这一份自己重建
  mainWindow.on('closed', () => { if (!isQuitting && unitSwitch?.handed()) setImmediate(() => showMainWindow()) })
  if (unitCompanion) for (const ev of ['show', 'hide'] as const) mainWindow.on(ev as 'show', () => unitCompanion.windowChanged())
  loadRenderer(mainWindow)
}

let closeAsking = false
async function onMainWindowClose(): Promise<void> {
  if (closeAsking) return // 框开着时又点了一次 X:不叠第二个框
  closeAsking = true
  try {
    let stored: TanguStoredConfig | null = null
    try { stored = await loadConfig() } catch { /* 读不到 = 不知道 → 问 */ }
    let action = storedCloseAction(stored?.closeAction)
    if (action === 'ask') {
      // 同 quitGuards:必须挂父窗(无父的 showMessageBox 在 mac 上冻主循环);任务栏「关闭窗口」时主窗可能最小化着,先拉出来
      showMainWindow()
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      if (!win) return
      const r = await dialog.showMessageBox(win, closeDialogOptions())
      const pick = closeDialogPick(r.response, r.checkboxChecked)
      if (!pick.action) return
      if (pick.remember) await saveConfig({ closeAction: pick.action }).catch((err) => console.warn('[close] 记住选择失败:', err))
      action = pick.action
    }
    if (isQuitting) return // 框开着时已经从别处(⌘Q / 托盘)退出了
    if (action === 'quit') { isQuitting = true; app.quit() } else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
  } finally {
    closeAsking = false
  }
}

function loadRenderer(win: BrowserWindow): void {
  appRenderers.add(win.webContents)
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** 载入同一渲染包但带 URL 参数(?window=…&id=…&ui=…):卫星窗口据此分流(见 frontend/windowKind)。 */
function loadRendererWith(win: BrowserWindow, params: Record<string, string>): void {
  appRenderers.add(win.webContents)
  if (process.env.ELECTRON_RENDERER_URL) {
    const u = new URL(process.env.ELECTRON_RENDERER_URL)
    u.search = new URLSearchParams(params).toString()
    void win.loadURL(u.toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: params })
  }
}

// 启动流程建主窗之前不建窗:那时 IPC 还没登记完、内置包可能还没播种(首次启动的 npm 预取最多等 10 秒,
// 用户这时多半会再点一次图标 → second-instance)。主窗由启动流程自己建,唤起请求那时自然满足。
let startupWindowGate = true
let startupMainPresentation: ((win: BrowserWindow) => void) | undefined
/** 召回主窗:隐藏则显示、最小化则还原、销毁则重建。托盘/通知/单实例/activate 共用。 */
/** before-quit fired since the unattended install's commit point (beginQuit resets it): its hand-off watchdog reads it.
 *  A flag, not a listener added afterwards: quitAndInstall may call app.quit() synchronously, before anyone could subscribe. */
let appQuitStarted = false
app.on('before-quit', () => { appQuitStarted = true })

/**
 * Windows: can this user write into the install folder? An all-users install (Program Files) cannot, and its installer would stop
 * at a UAC prompt; the unattended install refuses then. Probed by creating and removing a file; any error = not writable.
 */
function installDirWritable(): boolean {
  const probe = join(dirname(app.getPath('exe')), `.forsion-update-probe-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(probe, '', { flag: 'wx' })
    rmSync(probe, { force: true })
    return true
  } catch { return false }
}

/**
 * Voice-call presence for the unattended install. Genesis services/realtimeCall.ts keeps the call's session id in localStorage
 * (`forsion_voice_call_active`, shared by every same-origin app window) while a call is up; read it through the main window.
 * true / false; null = cannot be read (no live main window, a script error, no answer within 2 s), which the caller treats as busy.
 */
async function readVoiceCallActive(): Promise<boolean | null> {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  if (!win || win.webContents.isDestroyed() || win.webContents.isCrashed()) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const v = await Promise.race([
      win.webContents.executeJavaScript(
        "(() => { try { const v = localStorage.getItem('forsion_voice_call_active'); return v === null ? '' : String(v) } catch { return null } })()",
      ),
      new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 2000) }),
    ])
    if (typeof v !== 'string') return null
    return !(v === '' || v === 'false')
  } catch { return null } finally { if (timer) clearTimeout(timer) }
}

function showMainWindow(presentEarly?: (win: BrowserWindow) => void): void {
  if (orgLockExit?.blocked()) return // 程序坞、托盘、点通知都走到这里
  unitSwitch?.stay()
  bringBackHidden()
  // 有人明确要主窗(正常二启 / 托盘 / 通知……):Space 快捷方式冷启动的「先不显示主窗」作废,启动途中来的也算(Codex 评审)。
  mainRequested = true
  openedPlainly = false
  hideMainOnLaunch = false
  restoreLater?.()
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (startupWindowGate) startupMainPresentation = presentEarly
    else createWindow(presentEarly)
    return
  }
  arrivalContent?.seen()
  ;(presentEarly ?? restoreAndPresent)(mainWindow)
  unitCompanion?.windowChanged()
}

// ══ 卫星窗口:独立窗(拖出的 dockview,无 ribbon)+ mini 悬浮卡片 + floating 面板 ════════
type ViewDesc = WindowView

const detachedWindows = new Map<string, BrowserWindow>()
const nativeSpaceLauncher = process.platform === 'darwin' && app.isPackaged && !SANDBOX
  ? {
      binary: join(process.resourcesPath, 'space-launcher'),
      socket: macSpaceSocket(tmpdir(), app.getPath('userData')),
      hostId: readSelfBundleId(process.execPath) ?? '',
      hostPath: dirname(dirname(dirname(process.execPath))),
      profile: app.getPath('userData'),
    }
  : undefined
let macSpaceLaunchers: ReturnType<typeof startMacSpaceLaunchers> | undefined

function showSpaceDockIcon(space: string): void {
  if (!macSpaceLaunchers) return
  let bundle: string
  try { bundle = readFileSync(spaceShortcutReceipt(spaceShortcutDir(), space), 'utf8') } catch { return }
  macSpaceLaunchers.show(space, bundle)
}
const readyDetachedWindows = new WeakSet<BrowserWindow>()
const pendingDetachedViews = new Map<string, ViewDesc[]>() // 拖出登记的初始视图,渲染端 detachedReady 时 pull
let persistedDetached: Array<{ id: string; bounds: Electron.Rectangle; space?: string }> = [] // 内存副本 + 落盘(重启恢复);space = 这扇是哪个 Space 的窗口
let detachedStateLoaded = false
let detachedSeq = 0

const detachedStatePath = (): string => join(app.getPath('userData'), 'detached-windows.json')

async function loadDetachedState(): Promise<void> {
  try {
    const arr = JSON.parse(await readFile(detachedStatePath(), 'utf8'))
    if (!Array.isArray(arr)) return
    persistedDetached = arr.filter((x) => x && typeof x.id === 'string' && x.bounds)
    if (persistedDetached.length !== arr.length) return
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  detachedStateLoaded = true
}
let saveDetachedTimer: NodeJS.Timeout | null = null
function saveDetachedState(): void {
  if (saveDetachedTimer) clearTimeout(saveDetachedTimer)
  saveDetachedTimer = null
  if (!detachedStateLoaded) return // Quitting before startup reads the file must not erase the previous windows.
  // This small window-state file must finish before app.exit, including a quit inside the debounce interval.
  const file = detachedStatePath(), tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(persistedDetached), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* best effort */ }
    console.error('[win] could not save detached window state:', error)
  }
}
function scheduleSaveDetachedState(): void {
  if (saveDetachedTimer) clearTimeout(saveDetachedTimer)
  saveDetachedTimer = setTimeout(saveDetachedState, 400)
}
function upsertDetachedBounds(id: string, bounds: Electron.Rectangle, space?: string): void {
  const i = persistedDetached.findIndex((x) => x.id === id)
  if (i >= 0) persistedDetached[i].bounds = bounds
  else persistedDetached.push({ id, bounds, ...(space ? { space } : {}) })
  scheduleSaveDetachedState()
}
function removeDetachedState(id: string): void {
  persistedDetached = persistedDetached.filter((x) => x.id !== id)
  scheduleSaveDetachedState()
}

// Unit 窗(一台设备一扇,id = un_<设备 id>)的重启恢复单独存一份:只有设备 id + 位置大小(unitShortcut.parseUnitWindowState)。
// 读坏了 = 不知道:这次运行不写回,免得把上次的清单覆盖成空的。
let persistedUnitWindows: UnitWindowEntry[] = []
let unitWindowStateWritable = false
const unitWindowStatePath = (): string => join(app.getPath('userData'), 'unit-windows.json')
async function loadUnitWindowState(): Promise<void> {
  let raw: string
  try { raw = await readFile(unitWindowStatePath(), 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') unitWindowStateWritable = true
    return
  }
  const parsed = parseUnitWindowState(raw)
  if (!parsed) { console.warn('[win] unit-windows.json unreadable; not restoring and not overwriting it this run'); return }
  persistedUnitWindows = parsed.entries
  // 有不认识的条目:合法的照样恢复,但这次运行不写回(否则就把那份文件覆盖了)
  unitWindowStateWritable = parsed.clean
  if (!parsed.clean) console.warn('[win] unit-windows.json has entries this version does not recognise; restoring the valid ones, not overwriting it this run')
}
let saveUnitWindowsTimer: NodeJS.Timeout | null = null
function saveUnitWindowState(): void {
  if (saveUnitWindowsTimer) clearTimeout(saveUnitWindowsTimer)
  saveUnitWindowsTimer = null
  if (!unitWindowStateWritable) return
  const file = unitWindowStatePath(), tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(persistedUnitWindows), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* best effort */ }
    console.error('[win] could not save unit window state:', error)
  }
}
function upsertUnitWindow(unit: string, bounds: Electron.Rectangle): void {
  const i = persistedUnitWindows.findIndex((x) => x.unit === unit)
  if (i >= 0) persistedUnitWindows[i].bounds = bounds
  else persistedUnitWindows.push({ unit, bounds })
  if (saveUnitWindowsTimer) clearTimeout(saveUnitWindowsTimer)
  saveUnitWindowsTimer = setTimeout(saveUnitWindowState, 400)
}
function removeUnitWindow(unit: string): void {
  persistedUnitWindows = persistedUnitWindows.filter((x) => x.unit !== unit)
  if (saveUnitWindowsTimer) clearTimeout(saveUnitWindowsTimer)
  saveUnitWindowsTimer = setTimeout(saveUnitWindowState, 400)
}

function nextDetachedId(): string { detachedSeq += 1; return `d${Date.now().toString(36)}_${detachedSeq}` }

/** Space id 的形状(同 shared/spaceAppearance 的 ID):进 URL 参数与布局键之前先过一遍。 */
const SPACE_ID = /^[A-Za-z0-9._-]{1,128}$/

/** space = 把整个 Space 开在这扇窗里(渲染层据 ?space= 进入该 Space 并锁在里面)。一个 Space 一扇:id 由 Space id 定,
 *  已开着就叫到前面;布局键跟着 id 走,所以关了再开还是这扇窗上次的样子。 */
function createDetachedWindow(opts: { id?: string; views?: ViewDesc[]; bounds?: Partial<Electron.Rectangle>; space?: string; unit?: string }): string {
  // unit = 设备的 Unit 窗(渲染层据 ?unit= 只画设备页的框,UnitWindowRoot):一台设备一扇,id = un_<设备 id>,不进独立窗清单。
  const unit = !opts.space && isUnitId(opts.unit) ? opts.unit : undefined
  const space = unit ? undefined : opts.space
  const id = unit ? `un_${unit}` : opts.id || (space ? `sp_${space}` : nextDetachedId())
  const open = detachedWindows.get(id)
  if (open && !open.isDestroyed()) {
    // 先开着窗、后加的快捷方式:从快捷方式再叫它时补上任务栏身份(Codex 评审)。
    if (space && process.platform === 'win32') applySpaceTaskbarIdentity(open, space)
    if (space) showSpaceDockIcon(space)
    if (unit && process.platform === 'win32') applyShortcutTaskbarIdentity(open, UNIT_SHORTCUT, unit)
    if (open.isMinimized()) open.restore()
    if (readyDetachedWindows.has(open)) {
      // 这些旧 Space 的窗口落在 Tangu 里(渲染层 spaceLanding),再叫到前面时把对应的页开到前台。
      if (space === 'agents' || space === 'automation' || space === 'artificial' || space === 'coding' || space === 'image-studio') open.webContents.send('window:mainAction', `open-${space}`)
      present(open)
    }
    return id
  }
  if (opts.views?.length) pendingDetachedViews.set(id, opts.views)
  const win = new BrowserWindow({
    visualEffectState: 'active', // 同主窗:原生玻璃不随窗口失焦变灰
    width: opts.bounds?.width ?? (space || unit ? 1100 : 900),
    height: opts.bounds?.height ?? (space || unit ? 760 : 680),
    x: opts.bounds?.x,
    y: opts.bounds?.y,
    minWidth: 480,
    minHeight: 360,
    ...tabTitleBarOptions(),
    autoHideMenuBar: true,
    transparent: process.platform === 'darwin',
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#fbf8f5',
    show: false,
    webPreferences: satelliteWebPreferences(),
  })
  watchTabTitleBar(win)
  sinkForHarness(win)
  if (space && process.platform === 'win32') applySpaceTaskbarIdentity(win, space)
  if (unit && process.platform === 'win32') applyShortcutTaskbarIdentity(win, UNIT_SHORTCUT, unit)
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    if (process.platform === 'win32' && opts.bounds) {
      // Windows can add fractional-DPI frame rounding during construction. Reapply the saved outer bounds
      // after the native frame exists, correcting the measured residual so repeated restores cannot grow it.
      const target = { ...win.getBounds(), ...opts.bounds }
      target.width = Math.max(480, target.width)
      target.height = Math.max(360, target.height)
      const requested = { ...target }
      for (let attempt = 0; attempt < 3; attempt++) {
        win.setBounds(requested)
        const actual = win.getBounds()
        if (actual.width === target.width && actual.height === target.height) break
        requested.width = Math.max(480, requested.width + target.width - actual.width)
        requested.height = Math.max(360, requested.height + target.height - actual.height)
      }
    }
    readyDetachedWindows.add(win)
    present(win)
  })
  detachedWindows.set(id, win)
  if (!unit) attachViewNavigation(win)
  if (space) showSpaceDockIcon(space)
  win.webContents.setWindowOpenHandler(openUrlHandler(win.webContents))
  hardenNav(win.webContents)
  let closing = false
  const persist = (): void => {
    if (closing || win.isDestroyed()) return
    if (unit) upsertUnitWindow(unit, win.getBounds())
    else upsertDetachedBounds(id, win.getBounds())
  }
  // move/resize cover programmatic bounds changes too; Windows resized fires only for a manual resize.
  win.on('move', persist)
  win.on('resize', persist)
  const forget = (): void => { if (unit) removeUnitWindow(unit); else removeDetachedState(id) }
  win.on('close', () => {
    closing = true
    if (!isQuitting) forget() // Record the close intent before a subsequent app quit.
  })
  win.on('closed', () => {
    console.log('[win] detached closed', id)
    detachedWindows.delete(id)
    if (space) macSpaceLaunchers?.hide(space)
    pendingDetachedViews.delete(id)
    if (!isQuitting) forget() // Also handles webContents being closed directly by a harness.
  })
  if (unit) upsertUnitWindow(unit, win.getBounds())
  else upsertDetachedBounds(id, win.getBounds(), space) // 立即登记(拖出后崩溃也能恢复)
  console.log('[win] detached open', id, unit ? `unit=${unit}` : space ? `space=${space}` : `views=${opts.views?.map((v) => v.type).join(',')}`)
  loadRendererWith(win, { window: 'detached', id, ui: 'desktop', ...(space ? { space } : {}), ...(unit ? { unit } : {}) })
  return id
}

/** Space 快捷方式的图标 / 名字存放处(userData,随安装走;dev 是 -dev 那份)。 */
const spaceShortcutDir = (): string => join(app.getPath('userData'), 'space-shortcuts')
/** 设备快捷方式的那份:和 Space 分开放 —— 文件名只按 id 算,Space id 和设备 id 可能长得一样。 */
const unitShortcutDir = (): string => join(app.getPath('userData'), 'unit-shortcuts')

/** Extend 登记的 units:list 处理器(名册住在 Extend)。主进程校验「添加到桌面」要现读一次名册;没装 Extend = null。 */
let unitsListHandler: ((e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) | null = null
/** Extend 登记的 units:directory 处理器(绑定自己的云端 Unit 时现读);没装 / 老 Extend = null。 */
let unitsDirectoryHandler: ((e: Electron.IpcMainInvokeEvent) => unknown) | null = null
/** 以这次 IPC 的发送方身份现读名册(Extend 自己验发送方)。读不到 = 不知道,不是空名册。 */
async function readUnitRoster(e: Electron.IpcMainInvokeEvent): Promise<RosterRead> {
  if (!unitsListHandler) return { ok: false, code: 'roster_unavailable', detail: 'no roster bridge' }
  return parseRosterResponse(await unitsListHandler(e))
}
/** 同上,连同别人共享给当前账号的 Unit 一起读(Extend 把 `{ shared: true }` 转成 ?shared=1;旧版忽略 → 没有 shared,当没有这一组)。
 *  自己名下的 units 照 parseRosterResponse 那份读;共享行另放 shared,绝不混进 units。 */
async function readUnitRosterWithShared(e: Electron.IpcMainInvokeEvent): Promise<UnitFrameRosterRead> {
  if (!unitsListHandler) return { ok: false, code: 'roster_unavailable', detail: 'no roster bridge' }
  const res = await unitsListHandler(e, { shared: true })
  const own = parseRosterResponse(res)
  if (!own.ok) return own
  const shared = parseSharedUnits((res as { json?: unknown } | null)?.json)
  return { ok: true, units: own.units, ...(shared ? { shared } : {}) }
}

/** 渲染层画好的 PNG 图标 → 按尺寸缩放的取图函数(nativeImage);没有 / 不合格就 undefined(快捷方式照建,只是没自定义图标)。 */
function shortcutIconSource(raw: unknown): ((size: number) => Buffer | undefined) | undefined {
  const buf = iconPngFromDataUrl(raw)
  const src = buf ? nativeImage.createFromBuffer(buf) : null
  return src && !src.isEmpty() ? (size: number): Buffer | undefined => src.resize({ width: size, height: size, quality: 'best' }).toPNG() : undefined
}

/** Windows:给加过桌面快捷方式的 Space 窗换上它自己的任务栏身份 —— 与 .lnk 同一个 AppUserModelID,任务栏上单独一格、
 *  显示 Space 图标、固定到任务栏后点开还是这个 Space 窗。没加过快捷方式的 Space 窗照旧归在 Forsion 那一格里。
 *  Unit 窗同一套(UNIT_SHORTCUT,图标 / 名字记录在 unit-shortcuts)。 */
function applySpaceTaskbarIdentity(win: BrowserWindow, space: string): void {
  applyShortcutTaskbarIdentity(win, SPACE_SHORTCUT, space)
}
function applyShortcutTaskbarIdentity(win: BrowserWindow, kind: WindowShortcutKind, id: string): void {
  const dir = kind === UNIT_SHORTCUT ? unitShortcutDir() : spaceShortcutDir()
  let name: unknown
  try { name = JSON.parse(readFileSync(spaceShortcutMetaFile(dir, id), 'utf8'))?.name } catch { return }
  if (typeof name !== 'string' || !name) return
  const ico = spaceIconFile(dir, id, 'win32', kind)
  const hasIcon = !!ico && existsSync(ico)
  try {
    win.setAppDetails({
      appId: windowShortcutAppUserModelId(kind, id),
      relaunchCommand: `"${process.execPath}" "${windowShortcutLink(kind, id)}"`,
      relaunchDisplayName: name,
      ...(hasIcon && ico ? { appIconPath: ico, appIconIndex: 0 } : {}),
    })
    if (hasIcon && ico) win.setIcon(ico)
  } catch (e) { console.warn('[win] shortcut taskbar identity failed:', e) }
}

async function restoreDetachedWindows(): Promise<void> {
  await loadUnitWindowState()
  for (const { unit, bounds } of [...persistedUnitWindows]) createDetachedWindow({ unit, bounds })
  await loadDetachedState()
  for (const { id, bounds, space } of [...persistedDetached]) {
    if (space && cancelledStartupSpaces.has(space)) { removeDetachedState(id); continue }
    createDetachedWindow({ id, bounds, space: typeof space === 'string' && SPACE_ID.test(space) ? space : undefined })
  }
}

const floatingWindows = new Map<string, BrowserWindow>()
const floatingTargets = new Map<string, FloatingPanelOpenOptions>()
const readyFloating = new WeakSet<BrowserWindow>()
const pinnedFloating = new WeakSet<BrowserWindow>()

/** 浮动面板的置顶与撤置顶都走这里。台架静默时两种都留在 -1:撤置顶会把层级设回 0,面板就又盖在用户正在用的 App 前面。 */
function setPanelOnTop(win: BrowserWindow, onTop: boolean): void {
  if (QUIET_WINDOWS && process.platform === 'darwin') sinkForHarness(win)
  else win.setAlwaysOnTop(onTop, 'floating')
}

/** 会话级面板(旁聊 btw,target.sessionId)只在主窗当前会话 = 它的归属会话时露面;普通面板恒为 true。 */
function inSessionScope(id: string): boolean {
  const owner = floatingTargets.get(id)?.sessionId
  return !owner || owner === miniSession.sessionId
}

/** 主窗换会话 → 会话级面板跟着显隐。隐藏不销毁:切回来原样还在(旁聊线程住在面板自己的渲染进程里)。
 *  showInactive:焦点留在刚点了会话的主窗。没到 ready-to-show 的窗不碰(提前 show 会闪一块白)。
 *  会话级面板不给最小化(见 openFloatingPanel):进了 Dock 的窗在别的会话里也点得出来(Codex 评审 P2),
 *  而 macOS 上被 hide() 的最小化窗 isMinimized 仍为真、Dock 状态又读不到 —— 与其补一条观测不到的路径,不如不让它进 Dock。 */
function syncSessionPanels(): void {
  for (const [id, win] of floatingWindows) {
    if (win.isDestroyed() || !floatingTargets.get(id)?.sessionId || !readyFloating.has(win)) continue
    if (inSessionScope(id)) { if (!win.isVisible()) win.showInactive() }
    else if (win.isVisible()) win.hide()
  }
}

/** 普通 Floating Panel(设置 / 商店…)是独立顶层窗口:主窗最小化 / 关到托盘时它照样留在桌面上,点它也不会把主窗一起拽到前面 ——
 *  设置里「拖扩展文件夹进 Chrome 扩展页」这类跨应用拖放靠的就是这一点。别改回 parent: mainWindow(macOS 子窗随父窗隐藏 / 最小化)。
 *  只有会话级面板(旁聊)仍挂主窗当子窗:它本来就跟着主窗的当前会话走。 */
function openFloatingPanel(raw: unknown): { id: string } | undefined {
  const target = normalizeFloatingPanelOpenOptions(raw)
  if (!target) return undefined
  // 已绑会话的面板被卫星窗(独立窗 / Mini,不带归属)再次打开:保留原归属,否则它从此不再跟着主窗会话显隐
  const prev = floatingTargets.get(target.id)
  if (prev?.sessionId && !target.sessionId) target.sessionId = prev.sessionId
  floatingTargets.set(target.id, target)
  const existing = floatingWindows.get(target.id)
  if (existing && !existing.isDestroyed()) {
    existing.setTitle(target.title)
    existing.setMinimizable(!target.sessionId) // 先以普通面板开过、后被主窗绑上会话的,也收回最小化
    if (target.sessionId && !existing.getParentWindow() && mainWindow && !mainWindow.isDestroyed()) existing.setParentWindow(mainWindow)
    // 置顶跟最近这次打开说的走(workspace.open 的 pin;桌面 ≠ 置顶,缺省不置顶)。只撤我们自己置的顶
    if (!!target.pin !== pinnedFloating.has(existing)) {
      setPanelOnTop(existing, !!target.pin)
      if (target.pin) pinnedFloating.add(existing); else pinnedFloating.delete(existing)
    }
    if (existing.isMinimized()) existing.restore()
    present(existing)
    // 还在载入:渲染层可能已经 floatingReady 拿走了上一份 target,这份得等载入完补发(发最新的;同一份重复到达不会重挂 —— 面板按 params 做 key,设置的带落点请求靠 params.nonce 区分先后)
    const deliver = (): void => { if (!existing.isDestroyed()) existing.webContents.send('window:floatingTarget', floatingTargets.get(target.id) ?? target) }
    if (existing.webContents.isLoadingMainFrame()) existing.webContents.once('did-finish-load', deliver)
    else deliver()
    return { id: target.id }
  }
  const win = new BrowserWindow({
    parent: target.sessionId && mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    show: false,
    width: target.width,
    height: target.height,
    minWidth: target.minWidth,
    minHeight: target.minHeight,
    title: target.title,
    ...floatingTitleBarOptions(),
    autoHideMenuBar: true,
    // 会话级面板(旁聊)不给最小化:收起 = 切走会话,关掉 = 清空;进了 Dock 就能在别的会话里被点出来
    minimizable: !target.sessionId,
    closable: true,
    resizable: true,
    transparent: process.platform === 'darwin',
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#fbf8f5',
    webPreferences: satelliteWebPreferences(),
  })
  floatingWindows.set(target.id, win)
  sinkForHarness(win)
  if (target.pin) { setPanelOnTop(win, true); pinnedFloating.add(win) }
  win.webContents.setWindowOpenHandler(openUrlHandler(win.webContents))
  hardenNav(win.webContents)
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    readyFloating.add(win)
    // 载入期间主窗已换会话:会话级面板先不露面,等主窗切回它的会话再由 syncSessionPanels 显示
    if (inSessionScope(target.id)) present(win)
  })
  win.on('closed', () => {
    if (floatingWindows.get(target.id) === win) floatingWindows.delete(target.id)
    floatingTargets.delete(target.id)
  })
  loadRendererWith(win, { window: 'floating', id: target.id, ui: 'desktop' })
  return { id: target.id }
}

let pendingMainPanelTarget: MainPanelTarget | null = null
let mainPanelReady = false
const pendingChatHandoffs: ChatHandoff[] = []

let miniSession: MiniSessionContext = { sessionId: null, runId: null }
type ComputerChat = { window: BrowserWindow; sessionId: string; runId: string | null }
const computerChats = new Map<string, ComputerChat>()
let computerChat: ComputerChat | null = null
async function readChatForeground() {
  const lease = await readComputerUseForeground()
  const source = lease?.runId ? computerChats.get(lease.runId) : undefined
  if (source && !source.window.isDestroyed()) computerChat = source
  return lease
}
function computerSession(): MiniSessionContext { return computerChat ?? miniSession }

let miniAutoPanel: ReturnType<typeof startMiniAutoPanel> | null = null
/** 电脑历史控制器(只在带 agent 后端的形态建;见 electron/computerHistory.ts)。 */
let computerHistory: ComputerHistory | null = null

/**
 * 电脑历史数据钥匙的保管处 = 设备凭据 device-secrets.json 的 computerHistoryKey 槽(safeStorage:macOS 钥匙串 / Windows DPAPI)。
 * 读不出(锁定 / 系统加密这次用不了 / 文件读不懂)报 unavailable,控制器据此不录 —— 绝不当「没有」去铸新的盖掉旧钥匙。
 * dev 台架:TANGU_CH_TEST_KEY(64 位 hex)直接当钥匙用、不碰钥匙串(台架零改动、不弹框;e2e 拿同一把解日文件)。**打包版无视它。**
 */
function computerHistoryKeyVault(): ChKeyVault {
  const testKey = app.isPackaged ? '' : (process.env.TANGU_CH_TEST_KEY || '').trim()
  if (testKey) return { read: async () => ({ state: 'ok', hex: testKey }), store: async () => false }
  return {
    read: async () => {
      const r = await deviceSecrets.computerHistoryKey() // 内部先等 init(配置队列的第一个使用者)
      if (r.state === 'ok') return { state: 'ok', hex: r.value }
      return { state: 'unavailable', reason: deviceSecrets.status().lastError || (r.state === 'insecure' ? 'secret-store-insecure' : 'secret-locked') }
    },
    store: (hex) => deviceSecrets.storeComputerHistoryKey(hex),
  }
}

/** 电脑历史落盘后踢一下引擎巡检:「打开 Steam 时」不用等 5 分钟。不带任何内容,引擎自己重读磁盘判定;窗口关着也要到,所以不经渲染层。
 *  ≥5s 节流(切 App 很频繁),最后一次不丢;失败无所谓,下一个巡检周期照样看到。 */
const COMPUTER_KICK_MS = 5_000
let computerKickAt = 0
let computerKickTimer: ReturnType<typeof setTimeout> | null = null
function kickAutomationForComputer(): void {
  if (computerKickTimer) return
  computerKickTimer = setTimeout(() => {
    computerKickTimer = null
    computerKickAt = Date.now()
    const st = backend.getStatus()
    if (st.state !== 'ready' || !st.url) return
    void fetch(`${st.url.replace(/\/+$/, '')}/agent/special/automation/kick`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${backend.getToken()}`, 'Content-Type': 'application/json' },
      body: '{"scope":"computer"}',
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {})
  }, Math.max(0, computerKickAt + COMPUTER_KICK_MS - Date.now()))
  computerKickTimer.unref?.()
}
let autoMiniWindow: BrowserWindow | null = null
let autoMiniSessionId: string | null = null
/** 最后获焦的普通 Forsion 窗口。 */
let lastFocusedWindow: BrowserWindow | null = null
/** 「引用刚才在用的窗口」的全局快捷键(electron/appRefHotkey.ts):成对修饰键时订阅的手势(要助手);普通组合键时注册的
 *  Electron 全局快捷键;这次运行问没问过更新助手;主窗关着时按下的那一条。 */
let appRefGesture: (typeof HOTKEY_GESTURES)[string] | null = null
let appRefAccelerator: string | null = null
let appRefWantedAccel: string | null = null
let appRefHelperAsked = false
let appRefHelperOutdated = false
let pendingAppRefHotkey: { ref: AppRef; at: number } | null = null
/** 贴边吸附态:edge=贴哪条边,expanded=当前是否展开。null=未贴边(自由浮动)。 */
type MiniDockState = { edge: Edge; expanded: boolean; displayId: number; workArea: Rect }

/** 一扇手开的 Mini(LCL 表面规范第二期 · Mini 多开)。原来这些全是模块级单例(只有一扇);现在每扇各一份,互不干扰。
 *  自动 Mini(Computer Use 观察窗)和 App Dock 面板不在这里,各自仍是一扇。 */
interface MiniEntry {
  id: string
  draftId: string
  win: BrowserWindow
  /** 实体键(shared/miniPanel 的 miniEntityKey):同一个再开 = 叫出这扇。窗里换了 Space / 会话,渲染层报上来改写(window:miniEntity)。 */
  key: string
  /** 尚在载入时也保留最后一次定向,`did-finish-load` 后补发,避免快速连续打开丢第二个目标。 */
  target: MiniOpenOptions | undefined
  /** 目标的代号:每发一次新目标 +1,随目标发给渲染层;渲染层报实体时带回它应用过的代号,旧代号的报告不认(防它覆盖刚发出的目标)。 */
  gen: number
  dock: MiniDockState | null
  /** 置顶(缺省是;workspace.open 的 { float: 'desktop', pin: false } 不置顶)。不置顶的不贴边折叠:折起来压在别的窗口下面就够不着了。
   *  每次带目标打开 / 叫回都按那次的请求重设(同 Floating Panel);不进实体键。 */
  pinned: boolean
  dockMotion: ReturnType<typeof createMiniDockMotion> | null
  suppressMoved: boolean // 抑制程序化 setBounds 触发的 moved(否则折叠/展开自激)
  dragging: boolean // 用户正在拖窗(moved 连发中);其间不吸附/不轮询,避免和拖拽对打(修「拖不出来」)
  settleTimer: NodeJS.Timeout | null
  movedTimer: NodeJS.Timeout | null
  pollTimer: NodeJS.Timeout | null
  /** 正在拖缩放边:起手时的窗口与光标;null = 没在拖。 */
  resizeFrom: { bounds: Rect; cursor: Electron.Point; radius: number; edge: string; envelope?: Rect } | null
  resizeDock: MiniDockState | null
  resizeMaskActive: boolean
  retainedResizeScale?: number
  retainedResizeDisplay?: number
  initialVisibility?: 'focus' | 'inactive' | 'hidden'
  initialShowTimer?: ReturnType<typeof setTimeout>
  resizeUpdates: ReturnType<typeof createMiniResizeQueue>
  resizeBacking: ReturnType<typeof createMiniResizeBacking> | null
  freeResize: ReturnType<typeof createMiniFreeResize> | null
  stopPassThrough: (() => void) | null
}
const minis = new Map<string, MiniEntry>()
/** 最近用过的在前(获焦 / 叫到前面都算):⌘⇧M 开合的是第一扇。 */
let miniOrder: string[] = []
let miniSeq = 0
/** 位置和大小按实体键各记各的(Map 的顺序 = 最近记的在后,超出 MINI_LAYOUT_KEEP 先丢最早的)。
 *  跨重启记在 userData/mini-windows.json(§7「桌面作用域的记在主进程,按实体键记」,照 detached-windows.json 落盘)。 */
const miniLayouts = new Map<string, Rect>()
const MINI_LAYOUT_KEEP = 64
const miniLayoutsPath = (): string => join(app.getPath('userData'), 'mini-windows.json')
/** 读成功(或文件本来就没有)才往回写:读不出 / 解析不了 = 不知道里面有什么,这次运行只记在内存里,不拿这几条盖掉它(读失败 ≠ 空)。 */
let miniLayoutsWritable = false
let saveMiniLayoutsTimer: NodeJS.Timeout | null = null
let miniSessionFile: ReturnType<typeof miniSessionState> | undefined
let savedMiniSession: MiniSessionEntry[] = []
let miniSessionRestored = false
const isMiniRect = (r: unknown): r is Rect => !!r && typeof r === 'object'
  && (['x', 'y', 'width', 'height'] as const).every((k) => Number.isFinite((r as Record<string, unknown>)[k]))
  && (r as Rect).width > 0 && (r as Rect).height > 0
/** 同步读:启动时在任何 Mini 能开之前读完(文件很小)。异步读的话,早开的 Mini 拿不到记住的位置,关掉时又把缺省位置写回去盖掉它。 */
function loadMiniLayouts(): void {
  let raw: string
  try { raw = readFileSync(miniLayoutsPath(), 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') miniLayoutsWritable = true
    else console.error('[win] could not read mini-windows.json; leaving it untouched this run:', e)
    return
  }
  try {
    const obj = JSON.parse(raw) as unknown
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not an object')
    // 读盘前这次运行已经记下的更新:排在后面(更近),同键以它为准
    const merged = new Map<string, Rect>()
    for (const [k, r] of Object.entries(obj)) if (k && isMiniRect(r)) merged.set(k, { x: r.x, y: r.y, width: r.width, height: r.height })
    for (const [k, r] of miniLayouts) { merged.delete(k); merged.set(k, r) }
    miniLayouts.clear()
    for (const [k, r] of merged) miniLayouts.set(k, r)
    while (miniLayouts.size > MINI_LAYOUT_KEEP) miniLayouts.delete(miniLayouts.keys().next().value!)
    miniLayoutsWritable = true
  } catch (e) { console.error('[win] mini-windows.json unreadable; leaving it untouched this run:', e) }
}
function saveMiniLayouts(): void {
  if (saveMiniLayoutsTimer) clearTimeout(saveMiniLayoutsTimer)
  saveMiniLayoutsTimer = null
  if (!miniLayoutsWritable) return
  const file = miniLayoutsPath(), tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(miniLayouts)), { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  } catch (error) {
    try { rmSync(tmp, { force: true }) } catch { /* best effort */ }
    console.error('[win] could not save mini window layouts:', error)
  }
}
function scheduleSaveMiniLayouts(): void {
  if (saveMiniLayoutsTimer) clearTimeout(saveMiniLayoutsTimer)
  saveMiniLayoutsTimer = setTimeout(saveMiniLayouts, 400)
}

const MINI_CARD_WIDTH = 320
const MINI_CARD_HEIGHT = 420
const MINI_MIN = { width: 260, height: 160 }
const MINI_MAX = { width: 640, height: 900 }
const MINI_PEEK = 14 // 折叠后露出可辨识的把手宽度,避免 8px 细线难发现
const MINI_TRIGGER_PAD = 6 // 悬停触发容差(薄条外扩,好点中)
const MINI_HYSTERESIS = 28 // 展开后离开迟滞(出界超此才折叠,修「一动就弹回」)

function liveMinis(): MiniEntry[] { return [...minis.values()].filter((m) => !m.win.isDestroyed()) }
function miniWindows(): BrowserWindow[] { return liveMinis().map((m) => m.win) }
function isMiniWindow(w: BrowserWindow | null | undefined): boolean { return !!w && liveMinis().some((m) => m.win === w) }
function miniBySender(sender: Electron.WebContents): MiniEntry | undefined {
  return liveMinis().find((m) => !m.win.webContents.isDestroyed() && m.win.webContents === sender)
}
function touchMini(m: MiniEntry): void { miniOrder = [m.id, ...miniOrder.filter((id) => id !== m.id && minis.has(id))] }
function recentMini(): MiniEntry | undefined {
  for (const id of miniOrder) { const m = minis.get(id); if (m && !m.win.isDestroyed()) return m }
  return liveMinis().pop()
}
/** 同一实体可能有几扇(「复制一扇」开出来的):取最近用过的那扇。 */
function findMini(key: string): MiniEntry | undefined {
  const all = liveMinis().filter((m) => m.key === key)
  return all.sort((a, b) => rank(a) - rank(b))[0]
  function rank(m: MiniEntry): number { const i = miniOrder.indexOf(m.id); return i < 0 ? Number.MAX_SAFE_INTEGER : i }
}
function presentMini(m: MiniEntry): void {
  touchMini(m)
  if (m.initialVisibility) m.initialVisibility = QUIET_WINDOWS ? 'inactive' : 'focus'
  else present(m.win)
}
function finishMiniInitialVisibility(m: MiniEntry): void {
  const visibility = m.initialVisibility
  m.initialVisibility = undefined
  clearTimeout(m.initialShowTimer)
  m.initialShowTimer = undefined
  if (m.win.isDestroyed() || !visibility || visibility === 'hidden') return
  // Win32 can report delayed movement on the first real show. That
  // notification must not dock a card just reopened at a saved edge.
  m.suppressMoved = true
  if (m.movedTimer) clearTimeout(m.movedTimer)
  if (visibility === 'focus') present(m.win)
  if (visibility === 'inactive') m.win.showInactive()
  m.movedTimer = setTimeout(() => { m.suppressMoved = false }, 60)
}
/** 改置顶(带目标再开时按那次的请求)。撤置顶时若正贴边:先展开、解除吸附,再撤 —— 折着的卡压到别的窗口下面就够不着了。 */
function setMiniPinned(m: MiniEntry, pinned: boolean): void {
  if (m.pinned === pinned || m.win.isDestroyed()) return
  m.pinned = pinned
  if (!pinned && m.dock) {
    if (!m.dockMotion) setMiniBounds(m, expandedBounds(miniBounds(m), m.dock.edge, m.dock.workArea), false)
    m.dockMotion?.reset() // Windows:折叠是渲染层把卡片挪出去的,要通知它挪回来(只撤原生裁剪会留下一条折着的卡)
    m.dock = null
    stopMiniPoll(m)
  }
  m.win.setAlwaysOnTop(pinned, 'floating')
}
/** 记下这扇的位置和大小(按实体键)。正拉缩放边时不记;贴边时框被挪出了屏,只记大小(位置留用户放下时那次)。
 *  sizeOnly:缩放刚结束,即使贴着边也要记下新大小。 */
function rememberMiniLayout(m: MiniEntry, sizeOnly = false): void {
  if (m.win.isDestroyed() || m.resizeFrom) return
  const b = miniBounds(m), prev = miniLayouts.get(m.key)
  if (m.dock && !sizeOnly && !prev) return
  const next = m.dock ? { ...(prev ?? b), width: b.width, height: b.height } : b
  miniLayouts.delete(m.key)
  miniLayouts.set(m.key, next)
  while (miniLayouts.size > MINI_LAYOUT_KEEP) miniLayouts.delete(miniLayouts.keys().next().value!)
  scheduleSaveMiniLayouts()
}
function clearIdleMiniResizeMask(m: MiniEntry): void {
  if (!m.resizeMaskActive || m.resizeFrom || m.dock || m.freeResize?.active() || m.freeResize?.hasRetained() || m.win.isDestroyed()) return
  m.resizeBacking?.clear()
  m.resizeMaskActive = false
  m.win.setShape([])
}

function closeAutoMini(): void {
  const win = autoMiniWindow
  autoMiniWindow = null; autoMiniSessionId = null
  if (win && !win.isDestroyed()) win.destroy()
}

async function returnToConversation(sessionId: string, targetPid: number): Promise<void> {
  // Prefer the renderer that submitted this run. Older renderers report the main conversation.
  const origin = computerChat
  const owner = origin?.window ?? mainWindow
  if (!owner || owner.isDestroyed()) return
  const ready = () => origin === computerChat && !owner.isDestroyed() && owner.isVisible()
    && computerSession().sessionId === sessionId && !computerSession().runId
  if (process.platform === 'win32') {
    if (!ready() || BrowserWindow.getFocusedWindow()) return
    const handle = owner.getNativeWindowHandle()
    const windowId = handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE()
    const link = new WindowsCuLink(800)
    const reply = await link.request({ cmd: 'focusDesktopWindow', pid: process.pid, windowId, expectedForegroundPid: targetPid })
      .catch(() => null).finally(() => link.close()) as { focused?: boolean } | null
    if (reply?.focused && ready()) owner.webContents.send('window:computerUseReturn', sessionId)
    return
  }
  const front = await askHelper(helperSocketPath(), { cmd: 'getFrontmost', pidOnly: true }, 800).catch(() => null) as { pid?: number } | null
  if (front?.pid !== targetPid || !ready() || BrowserWindow.getFocusedWindow()) return
  owner.webContents.send('window:computerUseReturn', sessionId)
  if (!QUIET_WINDOWS) app.focus({ steal: true })
  present(owner)
}

/** A temporary observer: parked top-right, owns no saved Mini layout, and opens without activating the app.
 * Focusable + acceptFirstMouse so the header drags on the first press; that click does activate Forsion,
 * but the card itself takes focus (not the main window), and hasForsionFocus ignores it. */
function openAutoMini(sessionId: string): void {
  closeAutoMini()
  autoMiniSessionId = sessionId
  const size = { width: MINI_CARD_WIDTH, height: MINI_CARD_HEIGHT }
  const position = topRightPosition(size, screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea)
  const win = new BrowserWindow({
    ...size, ...position, show: false, acceptFirstMouse: true,
    frame: false, transparent: true, resizable: false, alwaysOnTop: true,
    skipTaskbar: true, hasShadow: true, backgroundColor: '#00000000',
    webPreferences: satelliteWebPreferences(),
  })
  autoMiniWindow = win
  win.setAlwaysOnTop(true, 'floating')
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  win.webContents.setWindowOpenHandler(openUrlHandler(win.webContents))
  hardenNav(win.webContents)
  const stop = startMiniPassThrough(win, { active: () => true, cursor: () => screen.getCursorScreenPoint() })
  win.on('closed', () => {
    stop()
    if (autoMiniWindow === win) { autoMiniWindow = null; autoMiniSessionId = null; miniAutoPanel?.dismiss() }
  })
  loadRendererWith(win, { window: 'mini', transient: '1', sessionId })
}

// ══ Computer Use 悬浮小画面(宿主私有桥 window.tangu.computerUsePip;纯逻辑与契约见 electron/computerUsePip.ts)══
// 不进 minis 名册:不随启动恢复(saveOpenMiniWindows 只看 minis)、不占 MINI_WINDOW_LIMIT、不算 manualMiniVisible
// (自动 Mini 照旧出没)、托盘「全部 Mini」里也没有它。无父窗:子窗跨屏会让 Electron 40 在第一下按键 SIGSEGV。
/** 已报过「我能回答停止 / 状态」的渲染窗口(main.tsx 里非 pip 的窗口都装了应答方)。 */
const pipAgentHostIds = new Set<number>()
function pipAgentHosts(): PipAgentHost[] {
  const out: PipAgentHost[] = []
  const mainId = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : -1
  for (const id of pipAgentHostIds) {
    const wc = webContents.fromId(id)
    if (!wc || wc.isDestroyed() || computerUsePip.owns(id)) { pipAgentHostIds.delete(id); continue }
    out.push({ id, main: id === mainId, send: (channel, payload) => { if (!wc.isDestroyed()) wc.send(channel, payload) } })
  }
  return out.sort((a, b) => Number(b.main) - Number(a.main))
}
let pipWindow: BrowserWindow | null = null
const pipAgentRelay = createPipAgentRelay({
  hosts: pipAgentHosts,
  toPip: (key, status) => { if (pipWindow && !pipWindow.isDestroyed()) pipWindow.webContents.send(PIP_AGENT_CHANNELS.status, { key, status }) },
})
const computerUsePip = createComputerUsePip({
  primaryWorkArea: () => screen.getPrimaryDisplay().workArea,
  create: (bounds, onClosed, runId) => {
    // focus 'keep':出现、更新都不抢焦点(mac = panel 型窗 + focusable:false + showInactive;点它照样会激活 Forsion,见 desktopFloat.ts)
    const win = createDesktopFloat({
      anchor: 'top-end', role: 'panel', focus: 'keep', pin: true, movable: true,
      width: PIP_WIDTH, height: bounds.height, margin: PIP_MARGIN, workArea: screen.getPrimaryDisplay().workArea,
      title: 'Computer Use', webPreferences: satelliteWebPreferences(),
    })
    win.setBounds(bounds)
    // 系统阴影照 Mini:卡片整块铺满透明窗(没有给页面阴影留边),浮在别的 App 上要有一圈轮廓
    if (process.platform === 'darwin') win.setHasShadow(true)
    // 台架里压到普通窗口之下(Mini 那条「台架自己压」的坑:置顶小窗会浮在用户所有 App 上面)
    if (QUIET_WINDOWS && process.platform === 'darwin') win.setAlwaysOnTop(true, 'normal', -1)
    pipWindow = win
    win.on('closed', () => {
      if (pipWindow === win) pipWindow = null
      onClosed()
    })
    // 整窗重载 / 渲染进程崩了重起:新一代 client 缓存是空的,撤掉旧一代的转发订阅与挂起的停止,让它重订、重新拿首份快照
    win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace && pipWindow === win) pipAgentRelay.clear()
    })
    win.webContents.on('render-process-gone', () => { if (pipWindow === win) pipAgentRelay.clear() })
    loadRendererWith(win, { window: 'pip', ...(runId ? { operationRun: runId } : {}) })
    return win
  },
  onGone: () => pipAgentRelay.clear(),
})

function createMiniWindow(opts: MiniOpenOptions | undefined, key: string, restored?: MiniSessionEntry): MiniEntry {
  const wa = screen.getPrimaryDisplay().workArea
  // 位置和大小按实体键各记各的;新实体用缺省大小。记住的大小也要放得进这块屏(四周留 24px):伸出工作区的卡片一挪就会被判成贴边、折起来
  const remembered = restored?.bounds ?? miniLayouts.get(key)
  const width = Math.min(remembered?.width ?? MINI_CARD_WIDTH, wa.width - 48), height = Math.min(remembered?.height ?? opts?.height ?? MINI_CARD_HEIGHT, wa.height - 48)
  // 藏起来的也占位:再叫出来时不能和新开的叠在一处
  const occupied = liveMinis().map(miniBounds)
  const back = remembered && { x: remembered.x, y: remembered.y, width, height }
  const pos = back && mostlyOnScreen(back, screen.getAllDisplays().map((d) => d.workArea)) && (restored || !occupied.some((o) => rectsOverlap(o, back)))
    ? back : stackPosition({ width, height }, wa, occupied)
  const id = `m${++miniSeq}`
  const pinned = restored?.pinned ?? (opts?.pin !== false)
  const card = { x: pos.x, y: pos.y, width, height }
  const display = process.platform === 'win32' ? screen.getDisplayMatching(card) : undefined
  const initialBacking = display && miniInitialResizeBacking(card, display.workArea, display.scaleFactor, screen.getAllDisplays().length)
  const win = new BrowserWindow({
    width, height,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    // 系统缩放边不开:透明窗在 Windows 上没有(Electron 去掉了 WS_THICKFRAME)。大小由卡片自绘的缩放边改,见 window:miniResize。
    resizable: false,
    acceptFirstMouse: true, // 卡片不在前台时,第一下按住缩放边 / 顶栏就能拖(同 openAutoMini)
    alwaysOnTop: pinned,
    skipTaskbar: true,
    hasShadow: true,
    backgroundColor: '#00000000',
    show: !initialBacking && !QUIET_WINDOWS && restored?.visible !== false,
    webPreferences: satelliteWebPreferences(),
  })
  const contents = win.webContents
  const resizeBacking = process.platform === 'win32' ? createMiniResizeBacking({
    // BrowserWindow.setBackgroundColor also changes Chromium's page background.
    // Set only the native backing so the transparent renderer can still dock.
    setNativeBackground: (color) => {
      if (!win.isDestroyed()) BaseWindow.prototype.setBackgroundColor.call(win, color)
    },
    watchPresentedFrames: (callback, radius) => {
      if (contents.isDestroyed()) return () => {}
      contents.beginFrameSubscription(false, (image) => {
        const scaleFactor = image.getScaleFactors()[0] ?? 1
        const size = image.getSize()
        const pixels = { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) }
        if (miniFrameCoversEdges(image.toBitmap({ scaleFactor }), pixels, radius)) setImmediate(() => callback(pixels))
      })
      contents.invalidate()
      return () => { if (!contents.isDestroyed()) contents.endFrameSubscription() }
    },
    canClearWithoutFrame: () => win.isDestroyed() || !win.isVisible() || win.isMinimized(),
  }) : null
  const m: MiniEntry = {
    id, draftId: restored?.draftId ?? randomUUID(), win, key, target: opts, gen: 0, dock: null, pinned, dockMotion: null, suppressMoved: false, dragging: false,
    settleTimer: null, movedTimer: null, pollTimer: null, resizeFrom: null, resizeDock: null, resizeMaskActive: false,
    resizeUpdates: createMiniResizeQueue((bounds) => {
      if (m.freeResize?.request(bounds)) return
      const from = m.resizeFrom, envelope = from?.envelope
      if (from && envelope && (bounds.width !== from.bounds.width || bounds.height !== from.bounds.height)) {
        from.envelope = undefined
        m.freeResize?.start(from.bounds, envelope, from.radius, from.edge)
        m.resizeBacking?.begin()
        if (m.freeResize?.request(bounds)) return
      }
      setMiniBounds(m, bounds, false)
    }),
    resizeBacking, freeResize: null, stopPassThrough: null,
  }
  if (process.platform === 'win32') m.freeResize = createMiniFreeResize({
    readBacking: initialBacking ? () => win.isDestroyed() ? undefined : win.getContentBounds() : undefined,
    capture: rect => contents.capturePage(rect, { stayHidden: true, stayAwake: true }),
    cover: (rect, backing, radius, signal) => showMiniResizeCover(win, rect, backing, radius, signal),
    setBounds: (rect) => {
      if (win.isDestroyed()) return
      m.suppressMoved = true
      win.setContentBounds(rect)
      if (m.movedTimer) clearTimeout(m.movedTimer)
      m.movedTimer = setTimeout(() => { m.suppressMoved = false }, 60)
      return win.getContentBounds()
    },
    setShape: (rects) => {
      win.setShape(rects)
      m.resizeMaskActive = rects.length > 0
    },
    send: (layout) => {
      if (!contents.isDestroyed() && !contents.isCrashed()) contents.send('window:miniFreeResizeLayout', layout)
    },
    finished: (bounds, radius, retained) => {
      m.resizeMaskActive = true
      if (!m.resizeFrom) rememberMiniLayout(m, true)
      const scale = screen.getDisplayMatching(retained ? win.getContentBounds() : bounds).scaleFactor
      m.retainedResizeScale = retained ? scale : undefined
      m.retainedResizeDisplay = retained ? screen.getDisplayMatching(bounds).id : undefined
      if (retained) m.resizeBacking?.clear()
      else m.resizeBacking?.settle(screen.dipToScreenRect(win, bounds), radius * scale)
    },
  })
  minis.set(id, m)
  touchMini(m)
  // The transparent Windows HWND can start a few DIP larger than constructor
  // width/height at fractional DPI. Restore the remembered CONTENT rect after
  // native creation, just as the resize path does, before the renderer paints.
  if (initialBacking && m.freeResize?.reserveBeforeShow(card, initialBacking, 16)) {
    m.retainedResizeScale = display?.scaleFactor
    m.retainedResizeDisplay = display?.id
    m.initialVisibility = restored?.visible === false ? 'hidden' : QUIET_WINDOWS ? 'inactive' : 'focus'
    // Renderer startup may fail without delivering miniReady or crashing its
    // process. Preserve the ability to see, reload, or close that Mini.
    m.initialShowTimer = setTimeout(() => {
      m.freeResize?.cancelInitialPaint()
      m.freeResize?.compactRetained()
      finishMiniInitialVisibility(m)
    }, 4000)
    m.initialShowTimer.unref()
  } else {
    if (process.platform === 'win32') win.setContentBounds(card)
    if (restored?.visible !== false) {
      if (QUIET_WINDOWS) win.showInactive()
      else if (initialBacking) win.show()
    }
  }
  if (pinned) win.setAlwaysOnTop(true, 'floating')
  win.webContents.setWindowOpenHandler(openUrlHandler(win.webContents))
  hardenNav(win.webContents)
  win.webContents.on('did-finish-load', () => {
    m.resizeUpdates.cancel()
    m.freeResize?.finish()
    m.resizeBacking?.clear()
    m.resizeFrom = null // 拖到一半页面重载:收不到松手,这里收场
    m.resizeDock = null
    if (m.target && !win.isDestroyed()) win.webContents.send('window:miniTarget', { ...m.target, gen: m.gen })
  })
  m.stopPassThrough = startMiniPassThrough(win, {
    active: () => miniAutoPanel?.following() ?? false,
    cursor: () => screen.getCursorScreenPoint(),
    bounds: () => miniBounds(m),
  })
  if (process.platform === 'win32') m.dockMotion = createMiniDockMotion(win)
  win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return // SketchCard/media iframe loads are not Mini reloads
    m.freeResize?.cancelInitialPaint()
    m.freeResize?.finish()
    if (!m.initialVisibility) m.freeResize?.compactRetained()
    m.resizeBacking?.clear()
    m.resizeUpdates.cancel(); m.resizeFrom = null; m.resizeDock = null
    if (m.dock && !m.dockMotion) setMiniBounds(m, expandedBounds(miniBounds(m), m.dock.edge, m.dock.workArea), false)
    if (m.dock || m.dockMotion?.pending()) m.dockMotion?.reset(false)
    m.dock = null; stopMiniPoll(m)
  })
  win.webContents.on('render-process-gone', () => {
    m.freeResize?.finish()
    m.freeResize?.compactRetained()
    m.resizeUpdates.cancel()
    m.resizeFrom = null
    m.resizeDock = null
    m.resizeBacking?.clear()
    finishMiniInitialVisibility(m)
  })
  // Restoring a card at an edge can emit a delayed move even for a hidden window.
  // Do not fold it until a real move away from the restored coordinates occurs.
  let restoringPosition = !!restored
  win.on('move', () => {
    if (restoringPosition && !win.isDestroyed()) {
      const b = miniBounds(m)
      if (b.x === card.x && b.y === card.y) return
      restoringPosition = false
    }
    onMiniMoved(m)
  })
  if (process.platform === 'win32') {
    // Electron emits moved from WM_EXITSIZEMOVE, before closing the native
    // move loop. Wait until programmatic bounds can be applied immediately.
    win.on('moved', () => setImmediate(() => rebaseMiniBackingAfterMove(m)))
  }
  // Chromium stores this region in physical pixels. Drop it BEFORE ordinary
  // native dragging can cross to a monitor with another scale.
  win.on('will-move', (event) => {
    restoringPosition = false
    if (!m.resizeFrom && m.freeResize?.prepareTitleMove() === false) { event.preventDefault(); return }
    if (!m.resizeFrom && !m.suppressMoved) m.freeResize?.finish()
    if (!m.resizeFrom) m.resizeBacking?.clear()
    clearIdleMiniResizeMask(m)
  })
  win.on('resize', () => { if (!m.suppressMoved) clearIdleMiniResizeMask(m) })
  win.on('hide', () => {
    if (m.initialVisibility) m.initialVisibility = 'hidden'
    m.freeResize?.finish()
    m.freeResize?.compactRetained()
    m.resizeUpdates.cancel()
    m.resizeFrom = null
    m.resizeDock = null
    m.resizeBacking?.clear()
  })
  win.on('focus', () => touchMini(m))
  // 托盘「全部 Mini」按窗口标题列出(渲染层把胶囊上的名字写进 document.title)
  win.on('page-title-updated', () => refreshTrayMenu())
  win.on('close', () => rememberMiniLayout(m))
  win.on('closed', () => {
    clearTimeout(m.initialShowTimer)
    m.freeResize?.dispose()
    m.resizeUpdates.cancel()
    m.resizeBacking?.clear()
    m.resizeMaskActive = false
    console.log('[win] mini closed', id, key); m.stopPassThrough?.(); m.stopPassThrough = null
    m.dockMotion?.stop(); m.dockMotion = null
    if (m.settleTimer) clearTimeout(m.settleTimer)
    if (m.movedTimer) clearTimeout(m.movedTimer)
    m.suppressMoved = false; m.dragging = false
    m.target = undefined; m.dock = null; m.resizeFrom = null; m.resizeDock = null; stopMiniPoll(m)
    minis.delete(id)
    miniOrder = miniOrder.filter((x) => x !== id)
    refreshTrayMenu()
  })
  console.log('[win] mini open', id, key)
  loadRendererWith(win, { window: 'mini', id: m.draftId, ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}) })
  refreshTrayMenu()
  return m
}

function restoreMiniWindows(): void {
  for (const entry of savedMiniSession) {
    createMiniWindow(entry.target, miniEntityKey(entry.target), entry)
  }
  miniSessionRestored = true
}

function saveOpenMiniWindows(): void {
  if (!miniSessionRestored) return // Early quit must not erase windows awaiting startup restoration.
  miniSessionFile?.write(liveMinis().filter((m) => m.key !== VOICE_CALL_VIEW).map((m) => ({
    draftId: m.draftId,
    target: normalizeMiniOpenOptions(m.target),
    bounds: m.dock ? expandedBounds(miniBounds(m), m.dock.edge, m.dock.workArea) : miniBounds(m),
    pinned: m.pinned, visible: m.initialVisibility ? m.initialVisibility !== 'hidden' : m.win.isVisible(),
  })))
}

// ══ 侧边拼接(App Dock):对话面板贴在别的 App 窗口旁边,像一个窗口那样一起动(跟随见 electron/appDock.ts)══
// 面板本身是一扇 Mini 形态的窗口(?window=mini&dock=1):先列出屏上的窗口让用户挑,挑中后贴过去、里面开一段新对话,
// 默认引用这个 App。全程经 CU helper 看位置、挪窗口、读划线。Windows 单独启动仅供宿主窗口操作的 stdio 模式。
let dockWindow: BrowserWindow | null = null
let dockTarget: DockWindow | null = null
let stopDockFollow: (() => void) | null = null
let dockLink: HelperLink | WindowsCuLink | null = null
/** 每次贴 / 撤都 +1。attach 每个 await 之后核一次:连点两行、或贴到一半关了面板,旧的那次就地作废,不会留下第二个跟随器。 */
let dockGen = 0

function getDockLink(): HelperLink | WindowsCuLink {
  return dockLink ??= process.platform === 'win32' ? new WindowsCuLink() : new HelperLink(helperSocketPath())
}

function dockProbeInDip(raw: unknown): unknown {
  if (process.platform !== 'win32') return raw
  const probe = normalizeProbe(raw)
  if (!probe.exists) return raw
  const rect = screen.screenToDipRect(null, probe.rect)
  return { ...raw as Record<string, unknown>, x: rect.x, y: rect.y, w: rect.width, h: rect.height }
}

async function requestDock(link: HelperLink | WindowsCuLink, input: Record<string, unknown>): Promise<unknown> {
  if (process.platform !== 'win32') return link.request(input)
  if (input.cmd === 'dockProbe') return dockProbeInDip(await link.request(input))
  if (input.cmd === 'focusWindow') return link.request({ ...input, cmd: 'focusDesktopWindow' })
  if (input.cmd !== 'setWindowFrame' || typeof input.x !== 'number' || typeof input.y !== 'number') return link.request(input)
  if (typeof input.width !== 'number' || typeof input.height !== 'number') {
    return link.request({ ...input, ...screen.dipToScreenPoint({ x: input.x, y: input.y }) })
  }
  const rect = screen.dipToScreenRect(null, { x: input.x, y: input.y, width: input.width, height: input.height })
  return link.request({ ...input, ...rect })
}
/** 最近一次列给用户挑的窗口(pid:windowId)。attach 只认这里面的 —— dock 窗里也跑插件代码,不能让它绕过挑选,
 *  随手报一个 pid 就贴过去、再读那个 App 的选区。 */
let dockOffered = new Set<string>()

function dockState(): DockState { return { target: dockTarget } }
function sendDockState(): void {
  if (dockWindow && !dockWindow.isDestroyed()) dockWindow.webContents.send('appDock:state', dockState())
}
function detachDock(): void {
  dockGen++
  stopDockFollow?.(); stopDockFollow = null
  dockTarget = null
}

function openDockWindow(): void {
  if (dockWindow && !dockWindow.isDestroyed()) { present(dockWindow); return }
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const width = DOCK_PANEL_WIDTH, height = Math.min(640, wa.height - 48)
  const win = new BrowserWindow({
    width, height, x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2),
    minWidth: DOCK_PANEL_MIN_WIDTH, minHeight: DOCK_PANEL_MIN_HEIGHT,
    frame: false, transparent: process.platform !== 'win32', resizable: true, hasShadow: true, skipTaskbar: true,
    minimizable: false, maximizable: false, fullscreenable: false,
    // 目标 App 在前台时第一下点面板就要能拖 / 能点进输入框(见 miniForeground 那轮实测)
    acceptFirstMouse: true,
    backgroundColor: process.platform === 'win32' ? '#fbf8f5' : '#00000000',
    show: !QUIET_WINDOWS,
    webPreferences: satelliteWebPreferences(),
  })
  dockWindow = win
  dockOffered.clear()
  if (QUIET_WINDOWS) win.showInactive()
  win.webContents.setWindowOpenHandler(openUrlHandler(win.webContents))
  hardenNav(win.webContents)
  win.on('closed', () => {
    if (dockWindow !== win) return
    detachDock(); dockWindow = null; dockOffered.clear()
    dockLink?.close(); dockLink = null
  })
  console.log('[win] dock open')
  loadRendererWith(win, { window: 'mini', dock: '1' })
}

async function attachDock(target: DockWindow): Promise<{ ok: boolean; error?: string }> {
  const win = dockWindow
  if (!win || win.isDestroyed()) return { ok: false, error: 'closed' }
  detachDock()
  const gen = dockGen
  const superseded = (): boolean => gen !== dockGen || win.isDestroyed()
  const link = getDockLink()
  const request = (payload: Record<string, unknown>) => requestDock(link, payload)
  const readTarget = async () => normalizeProbe(await request({ cmd: 'dockProbe', pid: target.pid, windowId: target.windowId }))
  let probe = await readTarget()
  if (superseded()) return { ok: false, error: 'superseded' }
  if (!probe.exists) return { ok: false, error: 'window_gone' }
  const panelWidth = Math.max(DOCK_PANEL_MIN_WIDTH, win.getBounds().width)
  const wa = screen.getDisplayMatching(probe.rect).workArea
  const side = chooseSide(probe.rect, panelWidth, wa)
  const room = makeRoom(probe.rect, panelWidth, wa)
  if (room && side === 'right') {
    await request({ cmd: 'setWindowFrame', pid: target.pid, windowId: target.windowId, x: room.x, y: room.y, width: room.width, height: room.height }).catch(() => {})
    probe = await readTarget()
    if (superseded()) return { ok: false, error: 'superseded' }
    if (!probe.exists) return { ok: false, error: 'window_gone' }
  }
  win.setBounds(panelRectFor(probe.rect, side, panelWidth))
  dockTarget = target
  // 把这一对一起带到前面:目标拿前台(用户接着就要在里面干活),面板随后由跟随循环提上来。
  await request({ cmd: 'focusWindow', pid: target.pid, windowId: target.windowId,
    ...(process.platform === 'win32' && { expectedForegroundPid: process.pid }) }).catch(() => {})
  if (superseded()) return { ok: false, error: 'superseded' }
  stopDockFollow = startDockFollow({
    win, target, side,
    request,
    raiseInactive: process.platform === 'win32' ? () => win.moveTop() : undefined,
    // Electron rounds HWND bounds back to DIP at fractional display scales.
    boundsTolerance: process.platform === 'win32' ? 2 : undefined,
    displayBoundsOf: (rect) => screen.getDisplayMatching(rect).bounds,
    onGone: () => { if (!win.isDestroyed()) win.close() }, // 目标关了:对话已在会话列表里,面板一并收起
    intervalMs: Number(process.env.DOCK_FOLLOW_MS) || undefined, // 只给台架负对照用(e2e:appdock --nc=nofollow)
  })
  sendDockState()
  return { ok: true }
}

function dockSender(e: Electron.IpcMainInvokeEvent): boolean {
  return isTrustedSender(e) && !!dockWindow && !dockWindow.isDestroyed() && e.sender === dockWindow.webContents
}

/** 打开 / 叫出一扇 Mini(LCL 表面规范第二期 · Mini 多开)。
 *  - 不带目标(⌘⇧M / 托盘):开合最近用过的那扇;一扇都没有才新开。
 *  - 带目标:同一实体(miniEntityKey)已开着 → 叫到前面、只更新目标、轻跳一下;没开 → 新开一扇。
 *  - duplicate(「复制一扇」):不找已开的,直接再开一扇。
 *  - 普通 Mini 满 MINI_WINDOW_LIMIT 扇就不开,结果交回调用方去提示(不静默失败);语音通话那扇不占名额。 */
function openMiniWindow(opts?: MiniOpenOptions): MiniOpenResult {
  if (!opts && autoMiniSessionId) opts = { sessionId: autoMiniSessionId }
  miniAutoPanel?.dismiss()
  if (!opts) {
    const m = recentMini()
    if (!m) return createMini(undefined, miniEntityKey(undefined))
    if (m.initialVisibility && m.initialVisibility !== 'hidden') m.initialVisibility = 'hidden'
    else if (m.win.isVisible()) m.win.hide()
    else presentMini(m)
    return { ok: true, reused: true }
  }
  const { duplicate, ...target } = opts
  const key = miniEntityKey(target)
  // 通话一次只有一通:duplicate 也叫出那一扇(否则绕过「一扇」和名额豁免)
  const open = duplicate && key !== VOICE_CALL_VIEW ? undefined : findMini(key)
  if (!open) return createMini(target, key)
  // 带目标是「把这个拿到 Mini 继续」:已显示也只更新 + 聚焦,不能反而把窗口藏掉。
  open.target = target
  open.gen++
  setMiniPinned(open, target.pin !== false)
  if (!open.win.webContents.isLoadingMainFrame()) {
    open.win.webContents.send('window:miniTarget', { ...target, gen: open.gen })
    open.win.webContents.send('window:miniNudge')
  }
  presentMini(open)
  return { ok: true, reused: true }
}

/** ⌘⇧M / 托盘这类主进程自己发起的打开:没有渲染层替它提示,满了用系统通知说一声(不静默失败)。 */
function openMiniFromShell(): void {
  const r = openMiniWindow()
  if (!r.ok) notifyMiniLimit(r.limit)
}
function notifyMiniLimit(limit: number): void {
  if (!Notification.isSupported()) return
  try { new Notification({ title: 'Forsion', body: mt('main.mini.limit', { n: limit }) }).show() } catch { /* 通知不可用 */ }
}

function createMini(target: MiniOpenOptions | undefined, key: string): MiniOpenResult {
  if (key !== VOICE_CALL_VIEW && liveMinis().filter((m) => m.key !== VOICE_CALL_VIEW).length >= MINI_WINDOW_LIMIT) {
    console.log('[win] mini limit reached', MINI_WINDOW_LIMIT, key)
    return { ok: false, reason: 'limit', limit: MINI_WINDOW_LIMIT }
  }
  createMiniWindow(target, key)
  return { ok: true, reused: false }
}

/** Windows getBounds encloses fractional-DPI rounding; content bounds match the painted card. */
function miniBounds(m: MiniEntry): Rect {
  return m.freeResize?.bounds() ?? (process.platform === 'win32' ? m.win.getContentBounds() : m.win.getBounds())
}

/** Native geometry changes only for snap/drag/resize. Windows docking animation stays in the renderer. */
function setMiniBounds(m: MiniEntry, r: Rect, animate = true): void {
  if (m.win.isDestroyed()) return
  const win = m.win
  const previous = miniBounds(m)
  const changed: Partial<Rect> = {}
  for (const key of ['x', 'y', 'width', 'height'] as const) if (r[key] !== previous[key]) changed[key] = r[key]
  if (Object.keys(changed).length === 0) return
  m.freeResize?.compactRetained()
  m.suppressMoved = true
  // Partial setBounds reuses the rounded OUTER size on Windows, growing it on each move
  // at 125% DPI. Write the complete CONTENT rect instead; its size remains stable.
  if (process.platform === 'win32') {
    // Keep BOTH the old and new HWND extents rounded between the native calls.
    // Growing a rounded region before its HWND would clip halfway down the old
    // height and briefly expose square corners, just like shrinking stale paint.
    if (m.resizeFrom) {
      win.setShape(miniResizeShape(Math.min(previous.width, r.width), Math.min(previous.height, r.height), m.resizeFrom.radius))
      if (win.isVisible()) m.resizeBacking?.begin()
    }
    win.setContentBounds(r)
    if (m.resizeFrom) {
      win.setShape(miniResizeShape(r.width, r.height, m.resizeFrom.radius))
      m.resizeMaskActive = true
    }
  }
  else win.setBounds(changed, animate && process.platform === 'darwin')
  // 单个定时器:连发(拖缩放边)时后一次顺延,前一次的定时器不会提前放开抑制
  if (m.movedTimer) clearTimeout(m.movedTimer)
  m.movedTimer = setTimeout(() => { m.suppressMoved = false }, animate && process.platform === 'darwin' ? 320 : 60)
}

// moved 连发 = 用户在拖窗;只在**停稳 200ms 后**才判贴边(拖拽过程中绝不折叠 → 能自由拖出)。
function onMiniMoved(m: MiniEntry): void {
  if (m.win.isDestroyed() || m.suppressMoved || m.resizeFrom || m.freeResize?.active()) return // 程序化移动 / 拖缩放边不算用户拖窗
  if (m.freeResize?.hasRetained()) {
    const scale = screen.getDisplayMatching(m.win.getContentBounds()).scaleFactor
    if (m.retainedResizeScale !== scale) {
      m.retainedResizeScale = scale
      m.retainedResizeDisplay = undefined
      m.freeResize.refreshRetainedShape()
    }
  }
  m.resizeBacking?.clear()
  clearIdleMiniResizeMask(m)
  if (m.dock) { m.dockMotion?.reset(); m.dock = null; stopMiniPoll(m) }
  m.dragging = true
  if (m.settleTimer) clearTimeout(m.settleTimer)
  m.settleTimer = setTimeout(() => onMiniSettled(m), 200)
}

function rebaseMiniBackingAfterMove(m: MiniEntry): void {
  if (m.win.isDestroyed() || !m.win.isVisible() || m.suppressMoved || m.dock || m.resizeFrom || !m.freeResize?.hasRetained()) return
  const card = miniBounds(m)
  const display = screen.getDisplayMatching(card)
  if (m.retainedResizeDisplay !== display.id || m.retainedResizeScale !== display.scaleFactor) return
  if (m.pinned && nearestEdge(card, display.workArea)) return
  m.freeResize.rebaseRetained(display.workArea)
}

function onMiniSettled(m: MiniEntry): void {
  m.dragging = false
  if (m.win.isDestroyed()) return
  const b = miniBounds(m)
  const display = screen.getDisplayMatching(b), wa = display.workArea
  const edge = m.pinned ? nearestEdge(b, wa) : null // 不置顶的不贴边折叠(见 MiniEntry.pinned)
  if (edge) {
    rememberMiniLayout(m) // 折起来之前记下用户放下的位置
    m.freeResize?.compactRetained()
    m.dock = { edge, expanded: false, displayId: display.id, workArea: wa }
    if (m.dockMotion) {
      setMiniBounds(m, expandedBounds(b, edge, wa), false)
      m.dockMotion.set(edge, true, MINI_PEEK)
    } else setMiniBounds(m, collapsedBounds(b, edge, wa, MINI_PEEK))
    ensureMiniPoll(m)
  } else {
    m.dock = null // 拖离边 → 解除吸附
    stopMiniPoll(m)
    rememberMiniLayout(m)
  }
}

// 贴边时轮询光标(替掉 frameless 透明窗上不可靠的 DOM mouseenter/leave):折叠态触到薄条→展开,展开态离开(超迟滞)→折叠。
function ensureMiniPoll(m: MiniEntry): void {
  if (m.pollTimer) return
  m.pollTimer = setInterval(() => pollMiniCursor(m), 90)
}
function stopMiniPoll(m: MiniEntry): void {
  if (m.pollTimer) { clearInterval(m.pollTimer); m.pollTimer = null }
}
function pollMiniCursor(m: MiniEntry): void {
  const dock = m.dock
  if (m.win.isDestroyed() || !m.win.isVisible() || !dock || m.dragging || m.suppressMoved || m.resizeFrom || m.dockMotion?.pending()) return
  const pt = screen.getCursorScreenPoint()
  const b = miniBounds(m)
  // Never infer ownership from a tucked window: most of it can overlap the next monitor.
  const display = screen.getAllDisplays().find((d) => d.id === dock.displayId)
  if (!display || JSON.stringify(display.workArea) !== JSON.stringify(dock.workArea)) {
    m.dockMotion?.reset(); m.dock = null; stopMiniPoll(m)
    const area = screen.getDisplayNearestPoint(pt).workArea
    setMiniBounds(m, { ...b, x: Math.max(area.x, Math.min(b.x, area.x + area.width - b.width)), y: Math.max(area.y, Math.min(b.y, area.y + area.height - b.height)) }, false)
    return
  }
  const wa = dock.workArea
  if (!dock.expanded) {
    // 折叠:光标触到薄条(可见交集 + 容差)→ 展开
    const clip = m.dockMotion ? miniDockFrame(b, dock.edge, MINI_PEEK).clip : null
    const visible = clip ? { ...clip, x: b.x + clip.x, y: b.y + clip.y } : visibleRect(b, wa)
    if (pointInRect(pt.x, pt.y, growRect(visible, MINI_TRIGGER_PAD))) {
      dock.expanded = true
      if (m.dockMotion) m.dockMotion.set(dock.edge, false, MINI_PEEK)
      else setMiniBounds(m, expandedBounds(b, dock.edge, wa))
    }
  } else {
    // 展开:光标离开窗口 + 迟滞边距 → 折叠(小幅移动不触发,修「一动就弹回」)
    if (!pointInRect(pt.x, pt.y, growRect(b, MINI_HYSTERESIS))) {
      dock.expanded = false
      m.resizeBacking?.clear()
      if (m.dockMotion) m.dockMotion.set(dock.edge, true, MINI_PEEK)
      else setMiniBounds(m, collapsedBounds(b, dock.edge, wa, MINI_PEEK))
    }
  }
}

/** 可作跨窗拖拽落点的 dockview 窗口(主窗 + 独立窗;mini 卡片不是 dockview,排除)。 */
function dockviewWindows(): BrowserWindow[] {
  return [mainWindow, ...detachedWindows.values()].filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
}
const dockviewFocusOrder = new WeakMap<BrowserWindow, number>()
let dockviewFocusSeq = 0

function windowAtPoint(point: Electron.Point): BrowserWindow | undefined {
  return dockviewWindows()
    .filter((win) => {
      if (!win.isVisible() || win.isMinimized()) return false
      const { x, y, width, height } = win.getBounds()
      return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height
    })
    .sort((a, b) => Number(b.isAlwaysOnTop()) - Number(a.isAlwaysOnTop())
      || (dockviewFocusOrder.get(b) ?? 0) - (dockviewFocusOrder.get(a) ?? 0))[0]
}

function localDropPoint(win: BrowserWindow, point: Electron.Point, viewType: string): WindowDropPoint {
  const bounds = win.getContentBounds()
  const zoom = win.webContents.getZoomFactor()
  return { localX: (point.x - bounds.x) / zoom, localY: (point.y - bounds.y) / zoom, viewType }
}

let viewDrag: {
  source: BrowserWindow
  viewType: string
  timer: NodeJS.Timeout
  target?: BrowserWindow
  at?: WindowDropPoint
} | undefined

function clearViewDrag(): void {
  if (!viewDrag) return
  const { timer, target } = viewDrag
  viewDrag = undefined
  clearInterval(timer)
  if (target && !target.isDestroyed()) target.webContents.send('window:dragPreview', null)
}

function updateViewDragPreview(): void {
  if (!viewDrag) return
  if (viewDrag.source.isDestroyed() || viewDrag.source.webContents.isCrashed()) { clearViewDrag(); return }
  // The HTML drag event can stop reporting coordinates once the cursor leaves the source renderer.
  const point = screen.getCursorScreenPoint()
  const hit = windowAtPoint(point)
  const target = hit === viewDrag.source ? undefined : hit
  const previous = viewDrag.target
  if (previous !== target && previous && !previous.isDestroyed()) previous.webContents.send('window:dragPreview', null)
  const at = target && localDropPoint(target, point, viewDrag.viewType)
  if (target && at && (target !== previous || at.localX !== viewDrag.at?.localX || at.localY !== viewDrag.at?.localY)) {
    target.webContents.send('window:dragPreview', at)
  }
  viewDrag.target = target
  viewDrag.at = at
}

let acceptViewSeq = 0

function transferView(target: BrowserWindow, view: ViewDesc, at: WindowDropPoint): Promise<boolean> {
  const contents = target.webContents
  const requestId = ++acceptViewSeq
  return new Promise((resolve) => {
    const finish = (accepted: boolean): void => {
      clearTimeout(timer)
      contents.ipc.off('window:viewAccepted', receive)
      contents.off('destroyed', destroyed)
      resolve(accepted)
    }
    const receive = (_e: Electron.IpcMainEvent, id: number, accepted: boolean): void => {
      if (id === requestId && _e.sender === contents && isTrustedAppSender(_e)) finish(accepted === true)
    }
    const destroyed = (): void => finish(false)
    const timer = setTimeout(destroyed, 1500)
    contents.ipc.on('window:viewAccepted', receive)
    contents.once('destroyed', destroyed)
    contents.send('window:acceptView', requestId, view, at)
  })
}

// 60s 内崩溃≥3 次则熔断(避免崩溃-重载风暴),弹框让用户决定重载或退出。
let reloadTimestamps: number[] = []
function recoverRenderer(reason: string): void {
  console.error('[tangu-desktop] renderer recover, reason=', reason)
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return }
  const now = Date.now()
  reloadTimestamps = reloadTimestamps.filter((t) => now - t < 60_000)
  if (reloadTimestamps.length >= 3) {
    dialog
      .showMessageBox(mainWindow, {
        type: 'error',
        buttons: [mt('main.crash.reload'), mt('main.crash.quit')],
        defaultId: 0,
        message: mt('main.crash.message'),
        detail: mt('main.crash.detail', { reason }),
      })
      .then((r) => {
        if (r.response === 0 && mainWindow && !mainWindow.isDestroyed()) { reloadTimestamps = []; loadRenderer(mainWindow) }
        else app.quit()
      })
    return
  }
  reloadTimestamps.push(now)
  loadRenderer(mainWindow)
}

// GPU 硬化(必须在 app ready 前设):Windows 上 GPU 进程崩溃不要触发整体白屏;
// TANGU_DISABLE_GPU=1 是逃生阀,驱动有问题的机器可彻底关硬件加速(默认不关,避免牺牲所有人性能)。
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-gpu-process-crash-limit')
if (process.env.TANGU_DISABLE_GPU === '1') app.disableHardwareAcceleration()

// 滚动条悬浮不占位 + 静止后自动隐去。
// Win/Linux 的 Aura 滚动条默认经典、恒占 15px,只能靠 feature 开成 overlay。
// 两个名字都传:Chromium 换过一轮命名(OverlayScrollbar → FluentOverlayScrollbar),不认识的会被忽略。
if (process.platform !== 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'FluentOverlayScrollbar,OverlayScrollbar')
} else {
  // ⚠️ 2026-08-14 更正:原先写「mac 不用管,默认就是 overlay」是错的 —— 系统「显示滚动条」缺省值是
  // **自动**,而自动的语义是「触控板→overlay,接了鼠标→经典」。插着鼠标时 AppKit 给的是
  // NSScrollerStyleLegacy,Chromium 照单全收:恒占 15px 且**永不隐去**(用户实报「静止后不渐隐」,
  // check:scrollbar 实测 gutter=15px)。页面 CSS 覆盖不了,自绘滚动条又必然占位(那是上一轮被否的方案)。
  // 出路:AppleShowScrollBars 是**逐 app 生效**的 —— 只往本 app 自己的域里写,不动全局,别的 app 不受影响。
  try {
    // 用户在全局显式选了「总是显示」的,多半是无障碍需要,不许替他改回去 → 撤掉本 app 的覆盖。
    // ⚠️ 必须走子进程读全局:本 app 域一旦写过,systemPreferences.getUserDefault 读到的就是自己写的那份。
    const g = execFileSync('defaults', ['read', '-g', 'AppleShowScrollBars'], { encoding: 'utf8' }).trim()
    if (g === 'Always') systemPreferences.removeUserDefault('AppleShowScrollBars')
    else systemPreferences.setUserDefault('AppleShowScrollBars', 'string', 'WhenScrolling')
  } catch {
    // 全局没设过(缺省=自动)时 `defaults read` 直接非零退出 —— 这恰恰是要修的那种情况。
    systemPreferences.setUserDefault('AppleShowScrollBars', 'string', 'WhenScrolling')
  }
}

// Amadeus Space:amadeus-asset:// 自定义协议须在 app ready 前登记为 privileged。
registerAmadeusAssetSchemes()

const marketBase = async (): Promise<string> => {
  const stored = await loadConfig()
  const creds = loadTanguCreds()
  const base = (stored.cloudUrl || creds.cloudUrl || '').replace(/\/+$/, '')
  if (!base) throw new Error('未配置 Forsion 云端地址')
  return base
}
let extendServiceRoutesReady = false
let deviceRoutes: CloudServiceRoutes
const desktopServiceFetch = (url: string, init: RequestInit) =>
  fetchCloudRoute(url, init, () => deviceRoutes.get())
/** Store reads carry the review mark (`review=v1`). */
const marketServiceFetch = (url: string, init: RequestInit) => desktopServiceFetch(withMarketReview(url), init)
const MARKET_UA = 'Forsion-Tangu'
const marketPlatform = () => process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'

/** Store sources (third-party catalogs in the store's left column): created at startup, before the plugin updater. */
let storeSources: StoreSources | undefined
/**
 * Download an item from a store source and run the same package checks as a Forsion store item. A collected skill that
 * Forsion adapted also gets its adaptation note, read from the Forsion server for exactly this commit: if that read
 * fails the install fails (try again later) rather than installing a Claude Code skill that reads wrong in Tangu.
 */
async function downloadSourcePackage(id: string, opts: { version?: string; expectedCommit?: string; auto?: boolean; report?: (phase: 'resolve' | 'download' | 'install', progress?: DownloadProgress) => void } = {}) {
  if (!storeSources) throw new Error('resolve: source-removed')
  const report = opts.report ?? (() => {})
  const r = await storeSources.download(id, { version: opts.version, expectedCommit: opts.expectedCommit, auto: opts.auto, onProgress: (p) => report('download', p) })
  assertMarketplaceRequirements(r.info, app.getVersion(), marketPlatform())
  await checkMarketPackage(r.buf, await detectMarketType(r.buf, r.info.type), app.getVersion(), marketPlatform(), builtinPluginIds(), { addonEngine: pluginAddonEngineEnabled() })
  const adaptNote = r.collected?.adapted && r.info.type === 'skill' ? await storeSources.adaptNote(id, r.commit) : null
  return { ...r, adaptNote, auditWarn: auditWarns(r.collected) }
}

/** Loader ids of the plugins installed in one plugin root (folder names can differ from ids). */
async function installedPluginIds(type: 'plugin' | 'amadeus-plugin'): Promise<Array<{ slug: string; id: string }>> {
  const base = join(tanguHomeDir(), MARKET_SUBDIR[type])
  const ents = await readdir(base, { withFileTypes: true }).catch(() => [])
  const out: Array<{ slug: string; id: string }> = []
  for (const e of ents) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue
    const id = await readInstalledPluginId(type, join(base, e.name))
    if (id) out.push({ slug: e.name, id })
  }
  return out
}

/** 服务端对一个商店条目的拓展种类(按现在那一版问;内容拓展 C7:内容拓展的哪一版都不走插件安装)。读不出 = null。 */
async function marketItemKind(id: string): Promise<{ kind: string | null } | null> {
  const r = await marketServiceFetch(`${await marketBase()}/api/market/items/${encodeURIComponent(id)}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (!r?.ok) return null
  const j = await r.json().catch(() => null) as { addon?: { kind?: unknown } | null } | null
  return j && typeof j === 'object' ? { kind: typeof j.addon?.kind === 'string' ? j.addon.kind : null } : null
}

async function downloadMarketPackage(id: string, report: (phase: 'resolve' | 'download' | 'install', progress?: DownloadProgress) => void = () => {}, version?: string, expectedCommit?: string): Promise<{ info: { type: string; installSlug: string; downloadUrl: string; source: string; version?: string; minAppVersion?: string; maxAppVersion?: string; platforms?: string[]; tags?: string[] } & Partial<NpmInstallSnapshot>; buf: Buffer; origin?: string; commit?: string | null; path?: string; adaptNote?: string | null; auditWarn?: boolean }> {
  if (isSourceCardId(id)) return downloadSourcePackage(id, { version, report, expectedCommit })
  const base = await marketBase()
  // 服务端解析 github 源时要问 api.github.com(服务端在大陆,也会慢);没有超时 = 按钮一直转。
  // 错误消息只放语言中立的原因码(`resolve: …`),界面层自己套中英文案(frontend/src/services/marketService.ts 的 unwrapIpcError)。
  const infoRes = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}/install?identity=uuid-v1&appVersion=${encodeURIComponent(app.getVersion())}&platform=${marketPlatform()}${version ? `&version=${encodeURIComponent(version)}` : ''}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(30_000) })
    .catch((err: any) => { throw new Error(`resolve: ${err?.name === 'TimeoutError' ? 'timeout' : err?.cause?.code || err?.message || err}`) })
  if (!infoRes.ok) throw new Error(`resolve: HTTP ${infoRes.status}`)
  const info = (await infoRes.json()) as { type: string; installSlug: string; downloadUrl: string; source: string; minAppVersion?: string; maxAppVersion?: string; platforms?: string[]; tags?: string[] } & NpmInstallSnapshot
  if (!MARKET_SUBDIR[info.type] || !isSafeSlug(info.installSlug)) throw new Error('resolve: invalid target')
  // github 源走 net.fetch(认系统代理);开了「中国大陆镜像」才加第三方代理站(见 downloadCandidates 的 ⚠️)。
  // zip 源(Forsion 对象存储)一直能通,照旧 Node fetch 单发 —— 不让一个失效的系统代理设置拖累它。
  const stored = await loadConfig()
  const github = info.source === 'github'
  const npm = info.source === 'npm'
  const candidates = npm ? npmDownloadCandidates(info, stored.mirror) : github ? downloadCandidates(info.downloadUrl, stored.mirror, process.env.TANGU_GITHUB_PROXY || '') : [info.downloadUrl]
  // 锁版 GitHub 条目:服务端下发过审那份包的哈希(直连和大陆镜像都带)。逐个候选核对,作者过审后在同一个 tag 下换了资产 → 拒装。
  const reviewedIntegrity = packageIntegrityOf(info)
  const archive = await downloadZip(candidates, (u, init) => github || u.startsWith(NPM_OFFICIAL) ? net.fetch(u, init) : fetch(u, init), (p) => report('download', p), npm ? GZIP_MAGIC : ZIP_MAGIC, reviewedIntegrity)
  const buf = npm ? await npmTarballToZip(archive, info, info.type) : archive
  assertMarketplaceRequirements(info, app.getVersion(), marketPlatform())
  const effType = await detectMarketType(buf, info.type)
  await checkMarketPackage(buf, effType, app.getVersion(), marketPlatform(), builtinPluginIds(), { addonEngine: pluginAddonEngineEnabled() })
  // 第二级内部接口(internals-raw)要这一版过了商店审核才装:手动装和自动更新都经这里(marketInternals.ts)。
  // 装指定的旧版本时问那一版的详情(服务端按版本快照回 rawApprovedVersion),不拿最新版的放行比。
  if (effType === 'amadeus-plugin') {
    await assertInternalsRawApproved(await packageManifest(buf, effType), async () => {
      const r = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}${version ? `?version=${encodeURIComponent(version)}` : ''}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(30_000) })
      return r.ok ? ((await r.json()) as { rawApprovedVersion?: string | null }).rawApprovedVersion : null
    })
  }
  return { info, buf }
}

app.whenReady().then(async () => {
  deviceRoutes = new CloudServiceRoutes(join(app.getPath('userData'), 'cloud-service-routes.json'),
    async () => ((await loadConfig()).cloudUrl || loadTanguCreds().cloudUrl || DEFAULT_CLOUD_URL).replace(/\/+$/, '') === canonicalCloud)
  if (await orgLockGate()) return
  watchOrgMembership()
  ipcMain.handle('cloudRoutes:get', (event, refresh) => {
    if (!isTrustedSender(event)) throw new Error('forbidden')
    return (refresh === true ? deviceRoutes.refresh() : deviceRoutes.get()).then(state => ({ ...state, extendReady: extendServiceRoutesReady }))
  })
  ipcMain.handle('cloudRoutes:set', (event, service, preference) => {
    if (!isTrustedSender(event)) throw new Error('forbidden')
    return deviceRoutes.set(service, preference).then(state => ({ ...state, extendReady: extendServiceRoutesReady }))
  })
  if (nativeSpaceLauncher) {
    macSpaceLaunchers = startMacSpaceLaunchers(nativeSpaceLauncher.socket, nativeSpaceLauncher.binary, {
      exists: (space) => detachedWindows.has(`sp_${space}`),
      open: (space) => {
        routeSpaceWindowLink(windowShortcutLink(SPACE_SHORTCUT, space))
        if (spaceWindowsLive && !QUIET_WINDOWS) app.focus({ steal: true })
      },
      close: (space) => {
        const win = detachedWindows.get(`sp_${space}`)
        if (win && !win.isDestroyed()) win.close()
        else {
          const pending = pendingSpaceWindows.indexOf(space)
          if (pending >= 0) {
            pendingSpaceWindows.splice(pending, 1)
            cancelledStartupSpaces.add(space)
          }
          macSpaceLaunchers?.hide(space)
        }
      },
    })
    app.once('quit', () => macSpaceLaunchers?.dispose())
  }
  loadMiniLayouts() // Mini 按实体键记的位置和大小:放在最前、同步读,任何窗口 / 快捷键能开 Mini 之前就读完
  miniSessionFile = miniSessionState(join(app.getPath('userData'), 'mini-session.json'))
  savedMiniSession = miniSessionFile.read()
  const setWindowIcon = await registerStartupAppearance(isTrustedSender)
  const desktopPermissions = registerDesktopPermissions({
    isTrustedSender, computerUseAvailable: PRODUCT.agentBackend, returnToApp: showMainWindow,
    // 电脑历史开着时,运行中的 helper 协议太老也判「需要更新」→ 权限卡的「更新并重启助手」把老进程换掉。
    // 全局快捷键(应用 / 窗口引用)是成对修饰键时同理,要认那个手势的协议(⌘⌘ 15,⇧⇧ / ⌥⌥ 16)。
    requiredHelperProtocol: () => Math.max(computerHistory?.requiredHelperProtocol() ?? 0, process.platform === 'darwin' ? appRefGesture?.protocol ?? 0 : 0) || undefined,
  })
  // Windows 的本机助手 = CU 包里的 windows-bridge.exe 拷成 %LOCALAPPDATA% 下的私有副本再以常驻服务跑(绝不原地跑,见 computerHistoryWin.ts)。
  // 电脑历史和全局快捷键(应用 / 窗口引用)共用这一份解析:它带缓存,各建一份会各拷一遍。
  const windowsRecorder = process.platform === 'win32' ? createWindowsRecorderResolver({
    binDir: recorderBinDir(),
    source: () => windowsRecorderSource({
      isPackaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath, pluginsRoot: join(forsionHomeDir(), 'plugins'),
    }),
  }) : undefined
  // 电脑历史:IPC 先登记(设置页随时会问,handler 里等 ready),配置读完再 start(见下方活动日志那段)。
  // 读者是 agent 工具 / Muse,没有 agent 后端的产品形态不建(preload 同步收掉 window.tangu.computerHistory)。
  // 文件夹 Unit 不录电脑历史(整机只录一份,归默认那台;preload 同步收掉 window.tangu.computerHistory)
  if (PRODUCT.agentBackend && !LOCAL_UNIT) {
    const socketPath = helperSocketPath()
    const chRoot = join(forsionHomeDir(), 'computer-history')
    computerHistory = new ComputerHistory({
      root: chRoot,
      platform: process.platform,
      socketPath,
      externalSocket: socketPath !== helperSocketPath({}),
      helperAppPath: () => permissionHelperAppPath(),
      windowsRecorder,
      // 权限页关停 / 重装 helper 期间不拉起(会拉起旧包);忙完立刻重连
      helperBusy: () => desktopPermissions.helperBusy(),
      onHelperIdle: (cb) => desktopPermissions.onHelperIdle(cb),
      selfBundleId: readSelfBundleId(process.execPath),
      persist: (patch) => saveConfig(patch),
      openFolder: (dir) => shell.openPath(dir),
      onChanged: (view) => {
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('computerHistory:changed', view)
        refreshTrayMenu()
      },
      onSignal: kickAutomationForComputer,
      keyVault: computerHistoryKeyVault(),
      // 钥匙到手就交给引擎(stdin 私有通道;之后每次拉起引擎也会重发)
      onKey: (hex) => backend.setComputerHistoryKey(hex),
    })
    registerComputerHistoryIpc(computerHistory, isTrustedSender, (on) => telemetry.setting('computerHistory.enabled', on))
  }
  // 媒体权限(麦克风,语音输入):Electron 层放行——部分平台/版本默认拒 getUserMedia。callback(true) 沿用
  // 「未设 handler=全放行」的既有默认,不回归其他权限(通知等)。macOS 仍受系统隐私设置门控(拒了要去设置改)。
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(true))
  session.defaultSession.setPermissionCheckHandler(() => true)
  // 屏幕共享:上面那条 permission handler **管不着** getDisplayMedia —— 它走的是另一条闸,
  // 没装 setDisplayMediaRequestHandler 时逐字报 `NotSupportedError: Not supported`(实测,check:rtc C6),
  // 界面上长得就是「点了共享没反应」。这里补上这条闸。
  //
  // 选源 UI **不焊进壳**:渲染层先 screenShareSources() 拿到带缩略图的源列表、自己画选择器,
  // 选定后 screenShareSelect(id) 存下预选,再调 getDisplayMedia —— 本 handler 只负责兑现那个预选。
  // 好处是不必主进程反向驱动渲染层弹窗(那样没人应答就永远挂着),也不必把选择器做进宿主 UI。
  // macOS 15+ 存在系统原生选择器:useSystemPicker 让系统接管,此时本 handler 根本不会被调用。
  //
  // ⚠️「拒绝」这条路 Electron **没有**干净出口:请求要了 video 而回调没给,它就同步抛
  // `TypeError: Video was requested, but no video stream was provided`。渲染层拿到的结果是对的
  // (AbortError),但这个异常会从 handler 冒出去变成主进程的 UnhandledPromiseRejection 噪音。
  // 所以拒绝必须包 try/catch —— 不是防御性编程,是这条 API 唯一的拒绝姿势。
  const denyShare = (callback: (s: Electron.Streams) => void): void => {
    try { callback({} as Electron.Streams) } catch { /* 见上:拒绝必抛,吞掉 */ }
  }
  session.defaultSession.setDisplayMediaRequestHandler(
    (request, callback) => {
      void (async () => {
        const wc = request.frame ? webContents.fromFrame(request.frame) : undefined
        // ⚠️ 必须确认请求来自该 WebContents 的**顶层** frame:预选是顶层(插件所在的主世界)存下的,
        // 不校验的话同一 WebContents 里的子 frame 能抢先消费掉它 —— 拿到用户为别处选的屏幕,
        // 而合法的那次请求反被拒。与 screenShare:select 的 isTrustedSender 同一口径。
        const fromTop = !!wc && !!request.frame && request.frame === wc.mainFrame
        const entry = wc && fromTop ? pendingShareSource.get(wc.id) : undefined
        // 预选是**一次性**的:用掉即弃,否则下一次共享会静默沿用上一次选的窗口。
        if (wc && fromTop) pendingShareSource.delete(wc.id)
        const wanted = entry && Date.now() - entry.at < SHARE_PRESELECT_TTL_MS ? entry.id : undefined
        if (!wanted) return denyShare(callback) // 没预选/已过期 → 渲染层拿到 AbortError,提示「请先选择共享内容」
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] })
          const src = sources.find((x) => x.id === wanted)
          if (!src) return denyShare(callback) // 源已消失(窗口被关) → 同样按取消处理
          // loopback(带系统声音)只有 Windows 支持,别的平台传了会被拒。
          callback(process.platform === 'win32' ? { video: src, audio: 'loopback' } : { video: src })
        } catch {
          denyShare(callback)
        }
      })()
    },
    { useSystemPicker: true },
  )
  // 内置浏览器的 guest 走独立分区:上面那条「全放行」是为 App 自己的麦克风语音输入开的,
  // 任意第三方站点不该白拿麦克风/摄像头/定位/通知 —— 该分区**默认全拒**(且 cookie 与 App 隔离),
  // 只放行 GUEST_ALLOWED_PERMISSIONS(指针锁/全屏:必须有手势、Esc 可退、不泄露数据)。
  // ⚠️别改回无差别 callback(false):那样任何 3D/FPS/地图网页都会 `requestPointerLock` 报权限拒绝。
  try {
    const bs = session.fromPartition(BROWSER_PARTITION)
    const allow = (p: string): boolean => GUEST_ALLOWED_PERMISSIONS.includes(p)
    bs.setPermissionRequestHandler((_wc, permission, callback) => callback(allow(permission)))
    bs.setPermissionCheckHandler((_wc, permission) => allow(permission))
    bs.setDevicePermissionHandler(() => false) // HID/USB/串口不走上面那套权限检查,单独关
    // 下载:**必须放行**——网页的「导出/下载文件」就是这条路,`blob:` 更是根本交不给系统浏览器
    // (曾一律 preventDefault 转外部,等于把导出功能整个做废)。默认行为就是弹系统保存对话框:
    // 用户自己选落点 = 不会有静默落盘,也不用自造下载管理 UI。取消对话框 = 取消下载,无副作用。
    bs.on('will-download', (_e, item) => {
      item.setSaveDialogOptions({ defaultPath: join(app.getPath('downloads'), item.getFilename()) })
      item.once('done', (_ev, state) => {
        if (state !== 'completed') return
        try { new Notification({ title: item.getFilename(), body: mt('main.download.done') }).show() } catch { /* 通知不可用 */ }
      })
    })
    // 设备互联 T2(方案 §11.2):内置浏览器打开「经 server 隧道的设备页」时,webview 的文档与子资源
    // 请求无法自带 Bearer —— 在分区层给**主进程绑定过的那张 webview、那台设备自己的路径**注入 Authorization
    // (unitAuthScope.ts)。绝不走 URL query(隐私铁律);其余站点 / 没绑定的标签页 / 名册接口原样放行。
    bs.webRequest.onBeforeSendHeaders((details, cb) => {
      const h = details.requestHeaders
      // ⚠️ BROWSER_PARTITION 同时承载内置浏览器的任意第三方页面——按 URL 前缀盲注 = 把凭据发给
      // 分区里所有人(第三方页 fetch/表单打这些前缀就白拿授权,CORS 拦不住请求本身;Codex H1)。
      // Fetch Metadata 收口:设备页自身的子资源/接口 = same-origin;app 发起的首层导航 = none;
      // 第三方页发起的一律 cross-site/same-site → 不注入。P2P 代理侧还有同规的 403 兜底。
      const sfs = String(h['Sec-Fetch-Site'] || h['sec-fetch-site'] || '')
      const trustedInitiator = !sfs || sfs === 'none' || sfs === 'same-origin'
      // 设备页:只给主进程绑定过的那张 webview、只给那台设备自己的路径(unitAuthScope.ts;名册接口一概不补)。
      // 凭据文件每条请求最多读一次,且只在要判的时候读。
      let creds: ReturnType<typeof loadTanguCreds> | null = null
      const cr = (): ReturnType<typeof loadTanguCreds> => (creds ??= loadTanguCreds())
      const wc = details.webContents
      const isMainFrame = details.resourceType === 'mainFrame'
      const isGuest = !!wc && !wc.isDestroyed() && wc.getType() === 'webview'
      const firstMainFrame = isMainFrame && isGuest && !unitGuestNavigated.has(wc!)
      if (firstMainFrame) unitGuestNavigated.add(wc!)
      let binding = unitFrames.get(details.webContentsId)
      // 设备页自己开的窗口:还没绑定的新 webview 第一次主框架请求恰好是许可里的地址 → 绑到同一台
      if (!binding && firstMainFrame && unitOpenGrants.size()) {
        const adopted = adoptFromOpenGrant(unitOpenGrants, { url: details.url, isMainFrame, isGuest, alreadyBound: false, firstMainFrame, accountKey: unitAccountKey(cr()), cloudBase: unitCloudBase })
        if (adopted) {
          const g = wc!
          unitFrames.bind(g.id, adopted)
          g.once('destroyed', () => unitFrames.unbind(g.id))
          binding = adopted
        }
      }
      if (binding && shouldInjectUnitAuth({ url: details.url, binding, accountKey: unitAccountKey(cr()), cloudBase: unitCloudBase, secFetchSite: sfs })) {
        const token = cr().token
        // **替换**页面自己带的(设备网页壳没有主人口令时会自带一枚占位的 `Bearer tunnel`;大小写不同的同名键先删干净)——
        // 只加不删会让服务端认了占位值回 401,壳收到 401 整页重载,死循环。
        if (token) replaceAuthorization(h, `Bearer ${token}`)
        Object.assign(h, unitPageHeaders(binding))
      } else if (trustedInitiator) {
        // P2P 本机代理(方案 §12):同机制注入 per-proxy 秘密 —— loopback 上别的进程没有它,
        // 打不动对端;表极小(同时开着的 P2P 设备数),线性查无所谓。
        for (const [prefix, secret] of p2pProxySecrets) {
          if (details.url.startsWith(prefix)) { h.Authorization = `Bearer ${secret}`; break }
        }
      }
      cb({ requestHeaders: h })
    })
  } catch (e) {
    console.error('[main] 内置浏览器分区权限策略注册失败:', e)
  }
  // 本机服务(ActivityWatch 等)通常不回 CORS 头——CSP connect-src 虽放行 localhost,浏览器 CORS 仍会
  // 挡死 renderer 直连(插件轮询/依赖应用 probe 全靠这条)。只补缺失的 ACAO,已有的不动(vite/引擎后端不受扰)。
  try {
    session.defaultSession.webRequest.onHeadersReceived(
      { urls: ['http://localhost:*/*', 'http://127.0.0.1:*/*'] },
      (details, cb) => {
        const h = details.responseHeaders || {}
        if (!Object.keys(h).some((k) => k.toLowerCase() === 'access-control-allow-origin')) {
          h['Access-Control-Allow-Origin'] = ['*']
        }
        cb({ responseHeaders: h })
      },
    )
  } catch (e) {
    console.error('[main] localhost CORS 补头注册失败(外置插件直连本机服务会被 CORS 挡):', e)
  }
  migrateForsionHome() // 品牌迁移 ~/.tangu→~/.forsion + ~/Tangu→~/Forsion(改名+兼容软链;最早期,先于一切读盘)
  migrateEngineData() // 两层布局:顶层引擎条目 → ~/.forsion/tangu/ + ~/.tangu 软链改指(dev 家同法;须在 backend spawn/读盘之前)
  await loadTanguEnvFile() // 先于一切 loadConfig(其 env 兜底读 TANGU_CLOUD_URL/TANGU_BACKEND_URL)
  await migrateCloudTokenToAuthJson() // config.json cloud.token(历史第二真源)并入 auth.json;须在首次 ensureBackend 前
  // P1-K5:主进程文案(mt)的系统语言来源(界面语言之后由渲染层经 ui:locale 报上来,P1-KF)。托盘、对话框都在这之后才建。
  seedMainLocale() // P1-KF:窗口载入前(托盘、启动期的通知 / 对话框)先用上次渲染层报来的界面语言;首次运行才回落系统语言
  // P1-K5:设备凭据(配对 / external token)迁出明文 shell 配置、进 safeStorage。必须是 configQueue 的第一个使用者:
  // loadConfig 要等它(external token 从这里解密),排在它前面的队列任务若调 loadConfig 就会互等。
  await deviceSecrets.init({ readShell: readShellConfig as () => Promise<Record<string, any>>, writeShell: (s) => writePrivateJson(configPath(), s), queue: configQueue })
  void remoteSessions.init() // P1-K4:迁移 / 读盘(isEnabled 依赖 K5 状态,须在它之后);K5 状态一变就重播视图
  deviceSecrets.onStatusChange(() => remoteSessions.notifyChanged())
  const storeUpdateTele = storeUpdateTelemetry({ update: (p) => telemetry.emit('update', p), setting: (k, v) => telemetry.setting(k, v) }) // 匿名遥测
  // 商店来源(第三方目录):来源表落盘,插件声明的那份也在里面 —— 更新器启动就要按它认来源装的插件,等不到窗口同步。
  storeSources = createStoreSources({
    home: forsionHomeDir(),
    mirror: async () => (await loadConfig()).mirror || '',
    githubProxy: () => process.env.TANGU_GITHUB_PROXY || '',
    fetchFor: (url) => (/^https:\/\/([^/]*\.)?(github\.com|githubusercontent\.com)\//.test(url) || url.startsWith(NPM_OFFICIAL) ? (u, init) => net.fetch(u, init) : (u, init) => fetch(u, init)),
    defaultLocale: () => mainLocale(),
    // Forsion Git 私有仓:由 Forsion 服务端按登录的人去读(代读),这里只带上登录令牌;令牌发回签发它的那台服务器。
    forsionGit: async () => {
      const creds = loadTanguCreds()
      if (!creds.token) return null
      const base = (creds.cloudUrl || '').replace(/\/+$/, '') || await marketBase().catch(() => '')
      return base ? { base, token: creds.token } : null
    },
    forsionSignedIn: () => !!loadTanguCreds().token,
    // The built-in skills.sh source: its catalog lives on the same Forsion server as the store (a dev server works too).
    marketBase: () => marketBase(),
  })
  const sources = storeSources
  const marketPluginUpdater = createMarketPluginUpdater({
    home: forsionHomeDir(), appVersion: app.getVersion(),
    protectedIds: () => new Set([...builtinPluginIds(), ...BUILTIN_BUNDLES.map((x) => x.id)]),
    // 来源被移除 / 停用:它装的插件不再更新(不报错,安静地停)。
    paused: (id) => sources.updatesPaused(id),
    // The updater, plugin loader and renderers all use the same snapshot for this launch.
    addonsOn: pluginAddonsEnabled,
    // 「拓展的工具和技能」:开着时带工具 / 技能的拓展也能自动更新(启动时整目录换上,引擎起来时扫到的就是新版)
    addonEngineOn: pluginAddonEngineEnabled,
    // 自动更新暂存拓展包时过手动安装那同一道「服务端标成内容的条目不当代码装」(读不出种类也不装;来源条目不问,同手动安装)。
    // 更新器只在开关开着时调(R1 P0-4)
    assertAddonKind: (id, buf) => (isSourceCardId(id) ? Promise.resolve() : assertNotContentAddon(buf, id, marketItemKind)),
    // 每次检查 lookup 到的条目种类不是带代码的 → 已暂存那版的过闸记号作废(后续小包 G ⑨;来源条目不问,同上)
    addonKindOf: (item) => storeItemAddonKind(item, isSourceCardId),
    lookup: async (id) => {
      if (isSourceCardId(id)) return sources.lookup(id)
      const base = await marketBase()
      const r = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(30_000) })
      if (!r.ok) throw new Error(`resolve: HTTP ${r.status}`)
      return await r.json() as MarketUpdateItem
    },
    // 默认自动更新(11-06):旧版装上、还没记进 state.json 的商店插件按安装目录名认领(撞名的不认)。
    catalog: async () => {
      const base = await marketBase()
      const r = await marketServiceFetch(`${base}/api/market/items`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(30_000) })
      if (!r.ok) throw new Error(`resolve: HTTP ${r.status}`)
      const data = await r.json() as { items?: MarketUpdateItem[] }
      return Array.isArray(data.items) ? data.items : []
    },
    download: async (item) => {
      const { info, buf, commit } = isSourceCardId(item.id) ? await downloadSourcePackage(item.id, { auto: true }) : await downloadMarketPackage(item.id)
      if (info.installSlug !== item.installSlug || info.type !== item.type) throw new Error('resolve: market identity changed')
      // Keep which commit this version came from, so the same version from another commit later stops (storeSources.download).
      if (isSourceCardId(item.id) && info.version) await sources.noteCommit(item.id, info.version, commit).catch((e) => console.warn('[store-sources] note commit:', e))
      return buf
    },
    broadcast: (status) => {
      storeUpdateTele(status)
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('market:updateStatus', status)
    },
  })
  // 来源装的技能也自动更新(插件更新器只认 JSON manifest):按出处下载、同一套技能检查、整目录替换;
  // 用户改过的、换了仓库 / 目录的、多出脚本或审计警告的不动,留在「可更新」里手动更新。跟着商店的「自动更新」总开关。
  const sourceSkillUpdater = createSourceSkillUpdater({
    sources,
    download: (cardId) => downloadSourcePackage(cardId, { auto: true }),
    skillDir: (slug) => marketItemDir(tanguHomeDir(), 'skill', slug),
    enabled: () => marketPluginUpdater.snapshot().autoUpdateAll,
    exclusive: (fn) => marketPluginUpdater.exclusive(fn),
    changed: () => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) {
        w.webContents.send('window:mainAction', 'skills-changed', undefined)
        w.webContents.send('market:updateStatus', marketPluginUpdater.snapshot()) // 商店据此重读已装版本
      }
    },
  })
  const checkSourceSkills = (): Promise<void> => sourceSkillUpdater.check()
    .then((r) => { for (const x of r) if (x.outcome === 'error') console.warn('[store-sources] skill update:', x.cardId, x.error) })
    .catch((e) => console.warn('[store-sources] skill updates:', e))
  // The updater asks the source table whether an item's source is gone before swapping in a staged update.
  if (PRODUCT.market) await sources.load()
  // 换上 / 换回 / 商店重装做到一半进程没了:先收拾(插件拓展关着时渲染层不会来载入作业)。
  // 在商店启动换版之前:原位正挪在留底里时,换版会把它当「没装」跳过,收拾完再换才接得上。
  // Recover interrupted moves before setting the session flag. Full add-on verification still runs below, before opening a window.
  await addonRebase?.ready().catch(() => {})
  const startupCfg = await loadConfig().catch(() => null)
  initPluginAddons(startupCfg?.pluginAddonsEnabled ?? false)
  initPluginAddonEngine(startupCfg?.pluginAddonEngineEnabled ?? false)
  initPluginAddonFeatures(startupCfg)
  if (PRODUCT.market) await marketPluginUpdater.init().catch((e) => console.warn('[market-updates] initialization failed:', e))
  // 手动拷进插件目录的插件:每出现一个新版本就留一份,换版后能在 设置 → 插件 里回退。后台跑,排在安装 / 卸载同一条队列里。
  if (PRODUCT.market) void marketPluginUpdater.exclusive(() => marketPluginUpdater.keepLocalVersions()).catch((e) => console.warn('[market-updates] keep local versions:', e))
  // Soft 已随包内置:旧版种进 themes/soft 的副本,没改过的原地让位,改过的另存成 soft-custom(见 themeMigrations.ts)。
  // 须在开窗前 await 完 —— 渲染层第一次列主题就要看到迁移结果;内部不抛,出错按「不知道」什么都不动。
  await migrateDiskSoft(themesDir()).catch((e) => console.warn('[themes] Soft migration:', e))
  // 内置插件捆绑包(电脑操作 / Forsion Extend)播种进 <home>/plugins/:须在 ensureBackend 之前 await 完 —— 引擎只在启动时扫一次
  // bundle 根;随包版本更新才替换,不降级;逐包吞错不阻塞启动(见 builtinPlugins.ts)。单品变体不捆内置包 → 不播。
  const bundleOptions = { isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath(), agentBackend: PRODUCT.agentBackend, spaces: PRODUCT.spaces }
  const npmBundles = builtinBundleSources(bundleOptions)
  const allBundleSources = [...npmBundles, ...sourceBundles(bundleOptions)]
  // 插件沙箱只装被测插件 requiresPlugins 点名的内置包:别的(Extend / 日历 / 电脑操作)会把自己的 Space、Ribbon 图标带进来,
  // 沙箱里看到的就不是「只有这一个插件」(11-03 反馈)。旧版沙箱播种过的也撤掉 —— 删的是沙箱自己的 home。
  // 演示舞台:点名的插件就是要的那几个(父进程已把用户装的那份包拷进来;随包的更新才替换、不降级)
  // 被测的是拓展:拷进沙箱的那份原插件自己点名的内置包也播种(12-06;读的是沙箱 home 里那份,见 sandboxSeedPlugins)。
  // 原插件本身是随包内置包:先用同一个播种器只播它(随包更新才替换、不降级、验签,规则不变),读胜出那份点名的(Codex 12-06 第 6 条,
  // seedOneBundle);下面整批播种再碰到它就是「已是这一版」不动
  const seedSandboxBase = (id: string): Promise<string | null> => seedOneBundle(join(forsionHomeDir(), 'plugins'), allBundleSources, id, { appVersion: app.getVersion() })
  const sandboxNeeds = !SANDBOX ? null
    : SANDBOX.deepTrial ? new Set<string>()
    : SANDBOX.stage ? new Set(SANDBOX.stage.plugins)
    : await sandboxSeedPlugins(SANDBOX.dir, forsionHomeDir(), { seedBase: seedSandboxBase })
  if (sandboxNeeds && /[\\/](sandbox|stages)[\\/][a-z0-9-]+[\\/]home$/.test(forsionHomeDir())) for (const s of allBundleSources) if (!sandboxNeeds.has(s.id)) await rm(join(forsionHomeDir(), 'plugins', s.id), { recursive: true, force: true }).catch(() => {})
  const bundleSources = sandboxNeeds ? allBundleSources.filter((s) => sandboxNeeds.has(s.id)) : allBundleSources
  // 源码内置包(小洛书)也走同一个 npm 更新器:随包那份从本仓出,新版从 npm 暂存、下次启动换上(见 sourceBundles)
  const updatableBundles = bundleSources
  // 云端账号面(个人中心 / 会员 / 额度 / 反馈 / cloud:fetch)住在 Forsion Extend 的主进程半身里(cloudHost.ts):播种后、开窗前
  // 验签装载;缺席 / 验签失败就没有这一面,preload 按 `cloud:present` 删键,渲染层门控自动隐藏。
  // 记下 Extend 实际注册的通道:preload 只保留有人接的桥键(账号面 / Connect 各自独立,Extend 版本与宿主接缝不同步时不会留下悬空键)。
  const cloudChannels = new Set<string>()
  // 账号编排(accountCore.ts):auth.json + 渲染层握手 + 停/起同步 + 引擎重启 + 设备互联。Forsion 云端那半(device flow / whoami /
  // 续期 / 多账号 / auth:* 通道)在 Extend 里,经下面 host 的 account* 接缝调进来;Extend 缺席 = 只剩 auth.json watcher 这一条。
  const accountCore = createAccountCore({
    loadCreds: loadTanguCreds,
    saveCreds: saveTanguCreds,
    assertCredsWritable: assertTanguCredsWritable,
    saveConfig: (patch) => saveConfig(patch),
    loadConfig,
    // 登录 / 登出 / 401 登出 / auth.json 被改写:换了账号,旧引擎不能再拿旧身份接着跑 —— 立即重启,记 account_change(不自动续)
    ensureBackend: () => ensureBackend('account_change'),
    refreshUnitHost,
    renderers: () => [mainWindow, ...miniWindows(), ...detachedWindows.values()]
      .filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
      .map((w) => w.webContents)
      .filter((wc) => !wc.isDestroyed() && !!wc.getURL() && !wc.isLoadingMainFrame()),
    events: ipcMain,
    broadcast: (channel, payload) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload)
      if (channel === 'auth:changed') { ownerCompanion?.sync(true); businessPlace?.check(); void orgUnitWatch?.check(); if (orgLockExit?.live()) void orgLock?.check() }
    },
    stopSync: () => stopAmadeusSync?.(),
    restartSync: () => restartAmadeusSync?.(),
    onWillChange: () => { unitFrames.clear(); unitOpenGrants.clear() }, // 换号 / 登出的握手一开始:设备页的绑定与开窗许可全清(之后要看得重新绑)
    log: (m) => console.error(m),
  })
  // Manual checks and background checks share state and a single in-flight run.
  const corePluginUpdater = createCorePluginUpdater({
    items: [
      ...(PRODUCT.agentBackend ? [{ id: ENGINE_UPDATE_ID, packageName: ENGINE_PACKAGE, phase: 'idle' as const }] : []),
      ...updatableBundles.map((s) => ({ id: s.id, packageName: s.pkg, phase: 'idle' as const })),
    ],
    enabled: app.isPackaged,
    broadcast: (status) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('updater:core-status', status)
    },
    run: async (report) => {
      // 匿名遥测 update:引擎 npm 热更新 / 内置插件 npm 更新查完的结论(current / staged / incompatible / error;报错原文只拿来归类)
      const onStatus = (st: CorePluginUpdate): void => {
        report(st)
        const props = coreUpdateProps(st, ENGINE_UPDATE_ID)
        if (props) telemetry.emit('update', props)
      }
      const stored = await loadConfig()
      const registries = registryOrder(stored.mirror)
      const registryFetch = (url: string, init: { signal: AbortSignal; headers?: Record<string, string> }): Promise<Response> =>
        url.startsWith(NPM_OFFICIAL) ? net.fetch(url, init) : fetch(url, init)
      await initEngineOverlay()
      const engine = engineOverlay
      // 两条通道各查各的、各报各的状态,谁也不等谁;两边内部都吞错。
      await Promise.all([
        checkBuiltinUpdates({
          pluginsRoot: join(forsionHomeDir(), 'plugins'), sources: updatableBundles,
          appVersion: app.getVersion(), registries, onStatus, fetch: registryFetch,
        }),
        !PRODUCT.agentBackend ? undefined
          : engine
            ? checkEngineUpdate({
                engineRoot: engine.root, bundledRoot: engine.bundledRoot, api: engine.api, desktopVersion: app.getVersion(), registries, fetch: registryFetch,
                runningVersion: backend.engineOverlayVersion(), onStatus,
              })
            : onStatus({ id: ENGINE_UPDATE_ID, packageName: ENGINE_PACKAGE, phase: 'current' }),
      ])
    },
  })
  // 装好 / 升级后第一次启动:先限时查一次 npm,查到的新版这一次就播种 / 拉起;超时照常用安装包那份(见 prefetchOnFirstBoot)。
  const firstBootPrefetch = app.isPackaged && !SANDBOX
    ? await prefetchOnFirstBoot({ markerFile: join(app.getPath('userData'), 'core-prefetch-version'), version: app.getVersion(), timeoutMs: 10_000, check: corePluginUpdater.check })
    : 'skipped'
  // 匿名遥测 update(首启预取):超时 / 查到新版这一次就用上(applied)/ 都是最新 / 出错;不是装好后第一次启动(skipped)不报
  if (firstBootPrefetch !== 'skipped') {
    const items = corePluginUpdater.snapshot().items
    const failed = items.find((x) => x.phase === 'error')
    telemetry.emit('update', updateProps('first-boot-prefetch', firstBootPrefetch === 'timeout' ? 'timeout'
      : items.some((x) => x.phase === 'staged') ? 'applied' : failed ? 'error' : 'current', { error: failed?.error }))
  }
  // 全档案都播种 / 装载(2026-09-28 起):Amadeus / basic 单品也跑云同步、penzor、登录态续期,这些都住在 Extend 里;
  // 只在 agent 后端才有意义的包(电脑操作)由清单 requires 挡在 bundleSources 之外。
  {
    await seedBuiltinBundles(join(forsionHomeDir(), 'plugins'), bundleSources, { appVersion: app.getVersion() })
      .catch((e) => console.warn('[builtin-plugins] 播种失败(忽略):', (e as Error)?.message))
    if (firstBootPrefetch !== 'skipped') corePluginUpdater.reset()
    activeVaultHost.register(ipcMain)
    onlineLandingHost.register(ipcMain)
    const contentAccountId = (): string | null => { const c = loadTanguCreds(); return forsionAccountId(c.cloudUrl || '', c.token || '') }
    const host: CloudHost = {
      serviceRoutesReady: () => { extendServiceRoutesReady = true },
      vaultRoutePreference: async () => (await deviceRoutes.get()).preferences.vault || 'auto',
      getCloud: async () => {
        const stored = await loadConfig()
        const creds = loadTanguCreds()
        return { routeFetch: desktopServiceFetch, base: (stored.cloudUrl || creds.cloudUrl || DEFAULT_CLOUD_URL).replace(/\/+$/, ''), token: creds.token || '' }
      },
      handle: (channel, rawFn) => {
        const fn = unitCompanion ? withOrgUnitCheck(channel, rawFn, (gap) => { if (orgLockExit?.live()) void orgLock?.check(gap); return unitCompanion.orgsChanged(gap) }) : rawFn
        ipcMain.handle(channel, onlineLandingHost.wrap(channel, fn)); cloudChannels.add(channel); if (channel === 'units:list') unitsListHandler = fn; if (channel === 'units:directory') unitsDirectoryHandler = fn },
      openExternal: (url) => shell.openExternal(url),
      isTrustedSender,
      log: (m) => console.log(m),
      // ── Forsion Connect(0.2 起):项目根、与预览同一份转译器 / MIME 表、codePreview 的 Forsion 挂钩 ──
      projectsRoot: () => join(forsionWorkspaceDir(), 'Project'),
      // 「原地加入造物」的外部文件夹也能发布(和预览、造物列表同一份登记,按目录身份认);读不了登记表就当不是
      isAdoptedCreation: (realDir) => { try { return !!externalCreationFor(forsionHomeDir(), realDir) } catch { return false } },
      transpileForServe,
      mimeOf: (ext) => MIME[ext],
      setPreviewHooks: setForsionPreviewHooks,
      // ── 0.3 起:原样凭据 / 账号身份(不回落 DEFAULT_CLOUD_URL,与 amadeus/settings.ts 的 currentCloudAccountId 同口径)、远程同步外置后端注册点 ──
      readCreds: () => { const c = loadTanguCreds(); return { cloudUrl: c.cloudUrl || '', token: c.token || '' } },
      accountId: () => { const c = loadTanguCreds(); return forsionAccountId(c.cloudUrl || '', c.token || '') },
      registerRemoteSyncBackend,
      // ── 0.3 起:账号核心(auth:* 通道住在 Extend,编排在 accountCore)──
      homeDir: forsionHomeDir,
      appVersion: () => app.getVersion(),
      broadcast: (channel, payload) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload) },
      // managed 变体的「引擎在不在」轴:引擎没 ready 时账号卡必须显示引擎态,绝不能只看 token 文件亮绿灯
      // (「显示已登录但后端根本没启动」的根)。external/无 agent 后端形态 = null,前端不渲染引擎态。
      accountBackendState: async () => (PRODUCT.agentBackend && (await loadConfig()).mode === 'managed' ? backend.getStatus().state : null),
      accountTransition: (fn) => accountCore.transition(fn),
      accountCommit: (creds, assertCurrent, onCommitPoint) => accountCore.commit(creds, assertCurrent, onCommitPoint),
      accountClear: (assertCurrent, onCommitPoint) => accountCore.clear(assertCurrent, onCommitPoint),
      writeCreds: (patch) => accountCore.writeCreds(patch),
      onExternalCredsChange: (cb) => accountCore.onExternalChange(cb),
      setTokenRefresher: (fn) => accountCore.setRefresher(fn),
      // ── 0.4 起:Amadeus 云同步工厂(引擎与 11 个通道住在 Extend;宿主 registerAmadeusIpc 里 vault 建好后调)──
      setAmadeusSyncFactory: (factory) => { amadeusSyncFactory = factory },
      // ── 0.6 起:设备互联的云端通道工厂(隧道 + caps 上报器;units:* 名册四通道也由 Extend 注册)。doRefreshUnitHost 每次重建时调 ──
      setUnitHubFactory: (factory) => { unitHubFactory = factory },
      // ── 0.8.2 之后:诊断数据的运行日志(引擎状态 + 日志环形缓冲)。Extend 只在用户打开了上传、要传一份的时候来读 ──
      diagnosticLogs: () => {
        const st = PRODUCT.agentBackend ? backend.getStatus() : null
        return { engine: { state: st?.state ?? null, lastError: st?.lastError ?? null, lines: st ? backend.getLogs() : [] } }
      },
      // ── 2.15.3 起:本机 Agent 健康检测。只转交引擎算好的那份(只有状态码 / 计数 / 内置 slug),宿主不解析、不存 ──
      agentHealth: async () => {
        if (!PRODUCT.agentBackend) return null
        const st = backend.getStatus()
        if (st.state !== 'ready' || !st.url) return null
        try {
          const r = await fetch(`${st.url}/agent/agent-health`, { headers: { Authorization: `Bearer ${backend.getToken()}` }, signal: AbortSignal.timeout(10_000) })
          if (!r.ok) return null
          const body = await r.json() as { report?: unknown }
          return body?.report ?? null
        } catch { return null }
      },
      ...(PRODUCT.agentBackend ? {
        engineDiagnostics: (await import('./engineDiagnostics')).createEngineDiagnostics(backend),
      } : {}),
      // ── 后台下发的卜算子设置:只转交给引擎 ──
      museControl: () => museControlHost,
      // ── 0.10 起:退出前问一次(蓬洲云还有文件在传)──
      addQuitGuard: (fn) => quitGuards.add(fn),
      // ── 2.13.8 起(新同步频率 F2):失焦 / 合盖 / 退出时叫一次 ──
      addFlushHook: (fn) => contentFlush.add(fn),
      // ── 智库同步第 2 步:退出门禁的检查(syncQuitGate.ts)。没人登记 = 退出链照旧 ──
      addQuitCheck: (fn) => syncQuitGate.add(fn),
      // ── 2.13.8 起:帮助改进 Forsion 的宿主事件(崩溃 / 性能 / 功能使用),见 telemetryHost.ts ──
      telemetry: telemetry.seam,
      // ── 智库同步第 1 步起:两套引擎每轮交一行同步记录(存取在 syncRecords.ts,按账号一份)──
      syncRecords: syncRecordSink,
      contentSync: createContentSyncHost({
        gate: legacyHumanGate, accountId: contentAccountId, workspaceDir: forsionWorkspaceDir, dataDir: tanguDataDir,
        ensureBackend: () => ensureBackend('engine_restart'), loadConfig, backendStatus: () => backend.getStatus(), engineToken: () => backend.getToken(),
        stopSync: () => stopAmadeusSync?.(), restartSync: () => restartAmadeusSync?.(),
        cutoverEngine, cutoverConfigPaths: syncConfigPaths,
        trash: (p) => shell.trashItem(p),
      }),
      // ── 智库同步第 2 步:「同步到哪」(凭据留在宿主,Extend 只拿句柄;接手旧 remotesync 的封口 / 归档也在这里)──
      syncTargets: createSyncTargets(),
      // ── 智库同步第 3 步:在主窗里打开在线库(amadeus/activeVault.ts)──
      openLibrary: (ref) => activeVaultHost.openLibrary(ref),
      canOpenOnline: () => activeVaultHost.canOpenOnline(),
    }
    // 插件页停用了的:不装主进程半身 —— 与没装 Extend 同一个形态(cloud:present 空,云端界面整套隐藏)。
    const off = (await loadConfig()).disabledBundles
    initBundleSwitches(Array.isArray(off) ? off.filter((x): x is string => typeof x === 'string') : [])
    for (const s of bundleSources) if (s.desktop && bundleOff(s.id)) console.log(`[cloud-host] ${s.id} 已在插件页停用,不装载主进程半身`)
    const loaded = await loadBuiltinDesktopEntries({ pluginsRoot: join(forsionHomeDir(), 'plugins'), sources: bundleSources.filter((s) => !bundleOff(s.id)), appVersion: app.getVersion(), host: accountSyncAllowed() ? host : withoutAccountSync(host, (m) => console.log(m)), tempRoot: app.getPath('userData'),
      beforeRegister: (id, version) => { if (id === 'forsion-extend') legacyHumanGate.setLoadedExtend(version) } }) // 卡三 §7:按验签通过、实际装载的版本放闸
    if (!loaded.includes('forsion-extend')) { cloudChannels.clear(); unitsListHandler = null; unitsDirectoryHandler = null }
    // 旧 remotesync 的握手(remotesync/legacySeal.ts):Extend 不在 = 这次启动没有新同步,交还给 remotesync;在 = 等它在 60 秒内握手
    legacyRemoteSync.extendLoaded(loaded.includes('forsion-extend'))
  }
  ipcMain.on('cloud:present', (e) => { e.returnValue = [...cloudChannels] })
  // 插件页拨带主进程半身的内置包(Forsion Extend):只改下次开机装不装,回「是否待重启」。别的 id 一律拒(开关名单不收杂项)。
  ipcMain.handle('plugins:setBundleEnabled', async (e, id: unknown, on: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (typeof id !== 'string' || !lockedPluginIds().has(id) || typeof on !== 'boolean') throw new Error('invalid arguments') // 内部串:只有受信渲染层传错参才会到这
    await saveConfig((before) => {
      const next = new Set((Array.isArray(before.disabledBundles) ? before.disabledBundles : []).filter((x) => typeof x === 'string'))
      if (on) next.delete(id)
      else next.add(id)
      return { disabledBundles: [...next] }
    })
    setBundleOff(id, !on)
    return { restartPending: bundleRestartPending(id) }
  })
  // 「重启以生效」:走正常退出链(引擎 / 同步收尾),退完再拉起。dev(electron-vite)下拉不起来就手动重跑 npm run dev。
  // One shutdown at a time: the interactive restart guard and the unattended install (installIfIdle) share this lock.
  // 取得 / 放开时告诉 updater:锁着期间卡片上「有更新的版本」那一格收起,放开再放回
  const shutdownLock = createShutdownLock(() => exitLockChanged())
  // 重启 / 无人值守安装进行中,已下载的那份不许被更新的一版换掉(换过去会清掉正要装的安装包)
  holdDownloadedWhile(() => isQuitting || shutdownLock.owner !== null)
  const guardedRestart = createRestartGuard({
    lock: shutdownLock,
    inspect: async () => {
      const st = backend.getStatus()
      // External/cloud engines survive this desktop restarting; only inspect the engine we stop.
      if (!PRODUCT.agentBackend || st.state === 'stopped' || st.state === 'crashed') return { tasks: 0, processes: 0 }
      if (st.state !== 'ready' || !st.url) return { tasks: 0, processes: 0, unknown: true }
      return readRestartActivity(st.url, backend.getToken())
    },
    // 开着「重启后自动接着做」:有任务在跑时弹窗改说「更新完会接着做」,主按钮是「立即更新」(续跑方案 B 第 7 节)
    autoResume: async () => (await loadConfig()).autoResumeInterrupted !== false,
    confirm: async (options) => {
      showMainWindow()
      if (!mainWindow || mainWindow.isDestroyed()) return false
      return (await dialog.showMessageBox(mainWindow, options)).response === 1
    },
    restart: async (install, bound) => {
      // 只装点下去那一刻已下载的那一版(bound):问询框开着时它没了 / 换了(关测试版后又下了一版等)就只重启不装
      if (install && !holdsUpdate(bound)) install = false
      // 没人登记退出检查(老 Extend / 兼容模式)= 原来的顺序一字不变:先关 Unit 再问。登记了才挪到两道问询之后(Codex 评审)
      const gated = syncQuitGate.has()
      if (install) void ownerCompanion?.makeWayForUpdate(false)
      // 装更新前先关掉这台电脑上在跑的文件夹 Unit(同一份安装,文件被它们占着):最多等 15 秒,还有没关的就不装、提示一声。
      // 放在 isQuitting 之前:挡下来时这一份照常能用。
      if (!gated && install && localUnitsHost) {
        const left = await localUnitsHost.quitRunningForInstall(15_000)
        if (left !== 0) { await showInstallBlocked(mainWindow, left); return { ok: false } }
      }
      // 还有文件在传(蓬洲云):重启 / 装更新前先问一次;点了退出,后面的 before-quit 就不再问
      if (!(await quitGuards.confirmFirst())) return
      // 同步门禁(新 Extend 登记了才有):先存编辑器、冲刷,再问还有没有没同步的;取消 = 什么都没清理,应用照常用
      if (!syncGatePassed && syncQuitGate.has()) {
        await Promise.all([contentFlush.quit(), editorQuitSave.quit()])
        if (!(await syncQuitGate.run())) { quitGuards.reset(); contentFlush.reset(); editorQuitSave.reset(); return }
        syncGatePassed = true
      }
      // 登记了退出检查:关 Unit 放在上面两道问询之后(用户在那儿取消时 Unit 还开着)、isQuitting 之前;挡下来时问过的都退回去
      if (gated && install && localUnitsHost) {
        const left = await localUnitsHost.quitRunningForInstall(15_000)
        if (left !== 0) {
          quitGuards.reset(); syncGatePassed = false; contentFlush.reset(); editorQuitSave.reset()
          await showInstallBlocked(mainWindow, left)
          return { ok: false }
        }
      }
      // mac:先让 Squirrel.Mac 取包验签,成了才停后端;不成已退回「下载安装包」,应用照常用(见 updater.prepareInstall)
      if (install && !holdsUpdate(bound)) install = false // 上面几道问询 / 关 Unit 期间也可能变:mac 别去取一个不是点的那一版的包
      if (install && !(await prepareInstall())) { quitGuards.reset(); syncGatePassed = false; contentFlush.reset(); editorQuitSave.reset(); return }
      isQuitting = true
      // Stop before relaunch/quitAndInstall so before-quit cannot bypass either with app.exit.
      try {
        // 推送静默期里的改动(最多等 5 秒),并保存工作区 .md 标签、白板和多维表。一次退出只做一次,
        // 紧跟着的 before-quit 拿到 null,不会把退出改走 app.exit。停引擎期间 .md 标签再打的字由 pagehide 存。
        await Promise.all([contentFlush.quit(), editorQuitSave.quit()])
        await flushSyncRecords().catch(() => {}) // 冲刷那一轮刚交上来的同步记录也落盘
        deferredEngineRestart.cancel()
        // 装不装在停引擎之前定:装更新 = app_update;只重启不装 = 和退出一样(app_quit)。都在发信号前写进 shutdown-intent.json
        const installNow = install && holdsUpdate(bound)
        await backend.stop(installNow ? 'app_update' : 'app_quit')
        // 兜底:走到这儿点的那一版必须还在(退出锁期间 updater 不换、不下);不在了就只重启不装,绝不装别的版本
        if (installNow && holdsUpdate(bound)) installUpdate()
        else { relaunchApp(); app.quit() }
      } catch (error) {
        isQuitting = false
        quitGuards.reset()
        syncGatePassed = false
        contentFlush.reset()
        editorQuitSave.reset()
        throw error
      }
    },
  })
  // macOS 系统桌面小组件快照({widgetId?, title?, lines, updatedAt?});非 mac / 包里没有扩展时返回 ok:false,不抛错。
  // 桌面只有一份(按包的 App Group / 扩展容器):只有这台电脑的主人写,文件夹 Unit / 插件沙箱跑同一个包也不许覆盖它。
  ipcMain.handle('desktopWidget:write', (e, snap: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!MACHINE_OWNER) return { ok: false, reason: 'not-owner' }
    return writeDesktopWidgetSnapshot(snap)
  })
  // v2:各组件快照 + 选单清单 + 旧快照(今日待办)一次发;镜像放 userData(读不到 ≠ 空,见 desktopWidget.ts)
  configureDesktopWidget(app.getPath('userData'))
  ipcMain.handle('desktopWidget:publish', (e, pub: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!MACHINE_OWNER) return { ok: false, reason: 'not-owner' }
    return publishDesktopWidgets(pub)
  })
  // 桌面上放着哪几张;读不到 = known:false + 上一次已知的那份
  ipcMain.handle('desktopWidget:placed', (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!MACHINE_OWNER) return { known: false, placed: [] }
    return readPlacedWidgets()
  })
  ipcMain.handle('app:relaunch', (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return guardedRestart()
  })
  ipcMain.handle('updater:restart', (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    // 记下点的这一刻已下载的那一版:装之前它得还在
    const held = MACHINE_OWNER && canInstallUpdate() ? downloadedUpdate() : null
    return guardedRestart(!!held, held ?? undefined)
  })
  // 定时 / 唤醒触发的检查:下载中别插一脚。下载完(等重启)照样查:有更新的一版、能在后台从 GitHub 下的,
  // 到真开始下那一刻才换掉旧包;查不到 / 下不了 / 已锁定安装都留着旧包(见 updater.runCheck)。
  const checkAppUpdateQuietly = (): void => { if (getUpdaterStatus().phase !== 'downloading') void checkForUpdates() }
  // 唤醒 / 定时到点那一刻网络多半还没通(见 updaterUtil.waitForNetwork):先等网络再查;同一入口连着触发(DarkWake 一夜好多次)只留最后一次。
  // 唤醒后 20 秒内一律当还没网:另一路已经在等网的检查(比如合盖前到点、正在轮询的定时检查)也不在刚唤醒时插队
  const NET_SETTLE_MS = 20_000
  let lastResumeAt = 0
  const waitingFor = new Map<string, number>()
  const whenNetworkSettles = (key: string, run: () => void): void => {
    const gen = (waitingFor.get(key) ?? 0) + 1
    waitingFor.set(key, gen)
    const online = (): boolean => Date.now() - lastResumeAt >= NET_SETTLE_MS && net.isOnline()
    void waitForNetwork({ isOnline: online, settleMs: NET_SETTLE_MS }).then((ok) => { if (ok && waitingFor.get(key) === gen) run() })
  }
  const checkAllUpdates = () => {
    void corePluginUpdater.check()
    if (PRODUCT.market) void marketPluginUpdater.check().catch((e) => console.warn('[market-updates]', e))
    return checkForUpdates()
  }
  ipcMain.handle('updater:core-status', () => corePluginUpdater.snapshot())
  if (app.isPackaged && MACHINE_OWNER) {
    setTimeout(() => {
      void corePluginUpdater.check()
      // 应用本体也跟着每 6 小时查一次:原来只在渲染层启动时查,一直开着不退的人永远收不到新版本(What's new 弹窗靠这个广播)
      setInterval(() => whenNetworkSettles('timer', () => { void corePluginUpdater.check(); checkAppUpdateQuietly() }), 6 * 3600_000).unref()
    }, 60_000).unref()
  }
  // tangu CLI 自动安装/自愈:shim 指向 App 内部资源(App 自动更新 → CLI 同步),幂等注入 PATH;吞错不阻塞。
  if (PRODUCT.agentBackend && MACHINE_OWNER) void ensureCliInstalled({
    isPackaged: app.isPackaged,
    platform: process.platform,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
    appImagePath: process.env.APPIMAGE || null,
    homeDir: app.getPath('home'),
    tanguHome: tanguHomeDir(),
    log: (m) => console.log(m),
  }).catch(() => {})

  // 用户活动日志:开关初值 + 30 天轮转 + app.start 事件(埋点面见 frontend/src/activity/log.ts)。
  try {
    const startCfg = await loadConfig()
    setActivityLogEnabled(startCfg.activityLogEnabled !== false)
    activeWindowOn = startCfg.activeWindowEnabled === true
    keepAwakeOn = startCfg.keepAwakeWhileRunning === true
    void pruneActivity()
    logActivity('app.start', { v: app.getVersion() })
  } catch { /* 装饰性,不阻塞启动 */ }
  // 插件拓展开着的，开窗前补上「核过了」降回重核和清扫（addonRebase.ts load 第二段）。
  if (pluginAddonsEnabled()) await addonRebase?.ready().catch(() => {})
  // 电脑历史:按配置开录 / 保持关闭;7 天保留期启动时与每小时各清一次。配置读挂了也要 start(IPC 在等 ready),按全关起步。
  if (computerHistory) {
    const ch = computerHistory
    void loadConfig().then((cfg) => ch.start(cfg), () => ch.start({})).catch((e) => console.warn('[computer-history] start failed', e))
  }
  // renderer 埋点入口:结构化 {event, detail},拼行/消毒只在 activityLog.ts(用户内容进不了行结构)。
  ipcMain.on('activity:append', (_e, payload: { event?: unknown; detail?: unknown }) => {
    if (!isTrustedAppSender(_e)) return
    if (!payload || typeof payload.event !== 'string') return
    const detail = payload.detail && typeof payload.detail === 'object' ? (payload.detail as Record<string, unknown>) : undefined
    logActivity(payload.event, detail)
  })
  ipcMain.handle('activity:export', (_e, days?: number) => exportActivity(Number(days) || 7))

  // 前台窗口采样接缝:默认拒(activeWindowEnabled,开发者选项里开)。开关态缓存在这里,
  // 与 activityLogEnabled 同款——config:set 里同步刷新,免得每次采样都读一遍盘。
  ipcMain.handle('system:activeWindow', () => sampleActiveWindow())

  // 「有会话运行时不休眠」:各窗口报自己订阅着的在飞 run 数,判定与 powerSaveBlocker 都在 keepAwake.ts。
  // 窗口销毁 / 渲染进程崩溃 / 主框架换了新文档(重载,含新页面没跑到上报那步)/ 主框架加载失败(卫星窗口没有
  // recoverRenderer 兜重载)都来不及报 0 → 这里替它清;新页面重新订阅到 run 会再报上来。宁可短暂放行休眠,也不让旧计数把电脑一直顶着。
  const keepAwakeWatched = new Set<number>()
  ipcMain.on('power:running', (e, count: unknown) => {
    if (!isTrustedSender(e) || !e.senderFrame) return // senderFrame 为空 = 旧文档导航后才到的迟到上报,丢弃
    const wc = e.sender
    const id = wc.id
    if (!keepAwakeWatched.has(id)) {
      keepAwakeWatched.add(id)
      wc.once('destroyed', () => { keepAwakeWatched.delete(id); keepAwake.forget(id) })
      wc.on('render-process-gone', () => keepAwake.forget(id))
      wc.on('did-navigate', () => keepAwake.forget(id))
      wc.on('did-fail-load', (_ev, code, _desc, _url, isMainFrame) => { if (isMainFrame && code !== -3) keepAwake.forget(id) }) // -3=导航被取消,旧页面还在
    }
    keepAwake.report(id, Number.isSafeInteger(count) && (count as number) > 0)
  })
  // 托盘 / 菜单栏的在跑 / 等你会话(借鉴 Comma 2.6):会话名册在渲染层。主窗 / Mini / 独立窗各有自己的名册,在哪个窗口里起的 run
  // 只有那个窗口先知道 —— 所以各窗口各报一份、按窗口记,并起来再给托盘(mergeTrayReports)。窗口销毁 / 渲染进程崩溃 / 重载时
  // 丢掉它那份(同 power:running 的清法),新页面装好会话列表后会重新报。
  const trayReports = new Map<number, ReturnType<typeof sanitizeTraySessions>>()
  const pushTrayReports = (): void => setTraySessions(mergeTrayReports(trayReports.values()))
  ipcMain.on('tray:sessions', (e, raw: unknown) => {
    if (!isTrustedSender(e) || !e.senderFrame) return // senderFrame 为空 = 旧文档导航后才到的迟到上报,丢弃
    const wc = e.sender
    const id = wc.id
    if (!trayReports.has(id)) {
      const forget = (): void => { if (trayReports.delete(id)) pushTrayReports() }
      wc.once('destroyed', forget)
      wc.on('render-process-gone', forget)
      wc.on('did-navigate', forget)
    }
    trayReports.set(id, sanitizeTraySessions(raw))
    pushTrayReports()
  })
  // Windows 在用户主动睡眠时终止电源请求,唤醒后手里的 id 已失效 → 重新申请(macOS 断言跨睡眠保留,重申无害)。
  // 设备互联通道:合盖期间的出站长连多半已是半开连接(不报错也收不到东西)→ 唤醒即重拨,别等 45s 读看门狗。
  // 睡眠会让「暂停到点」的计时器迟到 → keepAwake 重排;电脑历史采集器重新核一次状态。
  powerMonitor.on('suspend', () => contentFlush.suspend()) // 合盖前把还在静默期里的改动推上去(来不及等,能推多少推多少)
  powerMonitor.on('resume', () => {
    keepAwake.rearm()
    computerHistory?.recheck()
    unitHub?.reconnect('resume')
    lastResumeAt = Date.now()
    if (app.isPackaged && MACHINE_OWNER) whenNetworkSettles('resume', checkAppUpdateQuietly) // 合盖一夜回来,新版本在这时候提示(等网络通了再查)
  })

  ipcMain.handle('config:get', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return effectiveConfig()
  })
  // 每个窗口拿到的是哪一份记在 coreTangu 里(按 webContents id);失败 / 崩溃上报只认那份记录,不信渲染层传来的版本号
  const coreTanguTracked = new Set<number>()
  ipcMain.handle('coreTangu:load', async (e) => {
    if (!coreTanguOn || !isTrustedSender(e)) return null
    const id = e.sender.id
    if (!coreTanguTracked.has(id)) {
      coreTanguTracked.add(id)
      e.sender.once('destroyed', () => { coreTanguTracked.delete(id); coreTangu.forget(id) })
    }
    return coreTangu.load(id)
  })
  // 渲染层自己 location.reload() 是 file: 导航,会被 hardenNav 拦下:重载一律从这里发
  // 界面热更新被退回(那一版加载失败 / 崩了 → 退回安装包那份并重载):匿名遥测 update { target: ui, outcome: rolled-back }
  ipcMain.handle('coreTangu:failed', (e, reason: unknown) => {
    if (coreTanguOn && isTrustedSender(e) && coreTangu.failed(e.sender.id, reason)) { telemetry.emit('update', updateProps('ui', 'rolled-back')); e.sender.reload() }
  })
  ipcMain.handle('coreTangu:crashed', (e, reason: unknown) => {
    if (coreTanguOn && isTrustedSender(e) && coreTangu.crashed(e.sender.id, reason)) { telemetry.emit('update', updateProps('ui', 'rolled-back')); e.sender.reload() }
  })
  // 引擎退回了(或换了版)而界面还是热更新的那一版:拿着它的窗口重载一次,重载后界面跟着引擎走
  backend.onStatus((st) => {
    if (st.state !== 'ready' || !coreTanguOn) return
    for (const id of coreTangu.engineReady()) webContents.fromId(id)?.reload()
  })
  // 渲染层要整窗重载(错误页「重新加载」、Space 窗口定义变了、切移动端 UI 预览)走这里:
  // 打包版页面是 file:,渲染层自己 location.reload() 会被 hardenNav 当导航拦下、静默无效(reloadWindow.ts)
  ipcMain.handle('app:reloadWindow', (e) => { if (isTrustedSender(e)) e.sender.reload() })
  ipcMain.handle('config:recoveryNotice', (e) => (isTrustedSender(e) ? readRecoveryNotice(recoverableConfigFiles()) : null))
  ipcMain.handle('config:clearRecoveryNotice', (e) => (isTrustedSender(e) ? clearRecoveryNotice(recoverableConfigFiles()) : undefined))
  registerDocumentTaskIpc(ipcMain, join(app.getPath('userData'), 'document-task-receipts.json'), isTrustedSender)
  deviceSecrets.registerSecretsIpc(ipcMain, { isTrustedSender, refreshUnitHost }) // P1-K5:secrets:status / retry / resetUnitPairing / relaunch
  registerRemoteSessionsIpc(ipcMain, remoteSessions, isTrustedSender) // P1-K4:remoteSessions:get / setEnabled / setMaxApprovalMode / revoke
  registerRemoteSafetyIpc(ipcMain, remoteSafety, isTrustedSender) // P1-K2:remoteSafety:get / estop / unlock / setHotkey / setHotkeyRecording
  // 急停自带 60s 兜底且重复 true 不续期:续期时收一下再挂起,把它的计时器也续上
  globalHotkeyPause.add({
    pause: () => remoteSafety.setHotkeyRecording(true),
    resume: () => remoteSafety.setHotkeyRecording(false),
    renew: () => { remoteSafety.setHotkeyRecording(false); remoteSafety.setHotkeyRecording(true) },
  })
  // 按窗口记租约;那扇窗口关了 / 崩了 = 释放它那一份(不等兜底计时器,也不动别的窗口的挂起)
  const hotkeyPauseSenders = new WeakSet<Electron.WebContents>()
  ipcMain.handle('shortcuts:pauseGlobal', (e, on: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    const id = e.sender.id
    globalHotkeyPause.set(id, on === true)
    if (on === true && !hotkeyPauseSenders.has(e.sender)) {
      hotkeyPauseSenders.add(e.sender)
      e.sender.once('destroyed', () => globalHotkeyPause.set(id, false))
    }
  })
  ipcMain.handle('config:set', async (_e, patch: Partial<TanguStoredConfig>) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const accountCreds = loadTanguCreds() // Capture before saveConfig's first await.
    // 渲染层直接改电脑历史的键(正路是 window.tangu.computerHistory.*,那条自己落盘):这次落盘与控制器的意愿操作 / 后台补落
    // 排同一条队、发出即作废在途的「开 / 恢复」,落成后只同步仍是最新意愿的字段(见 ComputerHistory.configSet)
    const chPatch: ComputerHistoryConfig = {}
    for (const k of ['computerHistoryEnabled', 'computerHistoryPausedUntil', 'computerHistoryExclude'] as const) if (k in patch) (chPatch as Record<string, unknown>)[k] = patch[k]
    const save = (): Promise<TanguStoredConfig> => saveConfig(patch, accountCreds)
    // before 与写入同一队位读出(见 saveConfig);下面的内存镜像紧跟本次落盘赋值,先于下一个排队的写 → 顺序与盘面一致。
    const before = computerHistory && Object.keys(chPatch).length ? await computerHistory.configSet(chPatch, save) : await save()
    if (mainWindow && !mainWindow.isDestroyed() && [
      'modelId', 'imageModelId', 'videoModelId', 'backgroundModelId', 'visionModelId', 'asrModelId', 'asrBackend',
      'realtimeModelId', 'ttsModelId', 'translateModelId', 'fimModelId', 'quotaFallbackModelId', 'subagentModelId',
    ].some(key => key in patch)) mainWindow.webContents.send('config:changed')
    if (patch.activityLogEnabled !== undefined) setActivityLogEnabled(patch.activityLogEnabled !== false)
    if (patch.activeWindowEnabled !== undefined) {
      activeWindowOn = patch.activeWindowEnabled === true
      // 它的 ⌘K 入口注册在**主窗**的命令表里,而开关多半是从设置浮窗拨的(命令表每个渲染进程各一份)。
      // 落盘之后才推,主窗回读 config 时拿到的才是新值。
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:mainAction', 'dev-commands')
    }
    // 只改内存镜像、不重启引擎:引擎只在启动时读 TANGU_AUTO_RESUME,下次拉起(含意外退出后的自动重启)就按新值
    if (patch.autoResumeInterrupted !== undefined) backend.setAutoResume(patch.autoResumeInterrupted !== false)
    if (patch.keepAwakeWhileRunning !== undefined) {
      keepAwakeOn = patch.keepAwakeWhileRunning === true
      keepAwake.refresh() // 运行中切开关:关要立刻放、开要立刻拦,不等下一次上报
    }
    // 模式/托管参数变化 → 重启托管后端(切到 external 则停掉)。
    const managedKeys: Array<keyof TanguStoredConfig> = [
      'mode', 'cloudUrl', 'sandbox', 'hostSandbox', 'pythonMode', 'mirror',
      'browserEnabled', 'browserEngine', 'browserSearchEngine', 'browserAllowPrivateUrls', 'browserCommandTimeoutMs',
      'unitHostEnabled', // 开着 = 引擎常驻(即使 mode≠managed),见 ensureBackend
    ]
    if (managedKeys.some((k) => patch[k] !== undefined && patch[k] !== before[k])) {
      void ensureBackend('engine_restart', { defer: true }) // 有任务在跑:设置照存,等任务结束再重启(6.6)
    }
    // 设备互联:开关或云端地址变化 → 重建 unit host 连接。
    if ((patch.unitHostEnabled !== undefined && patch.unitHostEnabled !== before.unitHostEnabled)
      || (patch.cloudUrl !== undefined && patch.cloudUrl !== before.cloudUrl)) {
      void refreshUnitHost()
    }
    // 对外 MCP 端点开关变化 → 起停(await 完再返回,让 effectiveConfig 带上最新运行状态供 UI 展示连接信息)。
    if (patch.mcpEnabled !== undefined && patch.mcpEnabled !== before.mcpEnabled) {
      await applyForsionMcp(patch.mcpEnabled)
    }
    return effectiveConfig()
  })

  // ── 设备互联(Forsion Unit):名册 CRUD(units:list / update / remove)与「在浏览器中打开」(units:openInBrowser,代拼 #token=)
  // 自 2026-09-28 起住在内置包 Forsion Extend 的主进程半身里(0.6,unit/index.ts);没有 Extend = preload 删掉这四个桥键,渲染层不列名册。
  // 下面留在宿主的是不经云端名册也成立的那几条:P2P 直连、本机通道状态、局域网探针与已配对设备。

  // `cloud:fetch`(插件以当前用户身份调 Forsion 云端 API 的通用接缝)、个人中心 / 会员页、额度与重置卡、反馈提交
  // 这一组云端账号 IPC 自 2026-09-27 起住在内置包 Forsion Extend 的主进程半身里(cloudHost.ts 装载,registerCloud(host) 注册)。

  /** P2P 直连打开设备(A 侧,方案 §12):offer 经**现有隧道**送达对端(零 server 改动——信令即
   *  一次普通 proxy 请求,owner 校验白得),answer 回来打洞;成了起本机代理(127.0.0.1)供
   *  webview 当 lanUrl 用,流量一个字节不过 server。失败 throw 可读错误,UI 负责回落中转。 */
  ipcMain.handle('units:p2pOpen', async (_e, unitId: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (typeof unitId !== 'string' || !unitId) throw new Error('参数不完整')
    const live = p2pOutgoing.get(unitId)
    if (live && !live.dead) return { url: live.proxy.url }
    if (live) { p2pProxySecrets.delete(live.proxy.url); p2pOutgoing.delete(unitId); void live.proxy.close().catch(() => {}) }
    const token = loadTanguCreds().token
    if (!token) throw new Error('not-logged-in') // 原因码:UnitSwitcher 回落中转时经 ipcErrorText 上屏
    const stored = await loadConfig()
    const mgr = getP2p()
    const { peerId, sdp } = await mgr.makeOffer()
    let answer = ''
    try {
      const r = await fetch(`${stored.cloudUrl.replace(/\/+$/, '')}/api/units/${unitId}/proxy/unit/p2p/offer`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp }),
        signal: AbortSignal.timeout(25_000),
      })
      if (r.status === 404 || r.status === 501) throw new Error('对方版本不支持 P2P 直连')
      if (!r.ok) {
        const j = await r.json().catch(() => null) as { detail?: string } | null
        throw new Error(j?.detail || `信令失败 HTTP ${r.status}`)
      }
      answer = String((await r.json() as { sdp?: string }).sdp || '')
      if (!answer) throw new Error('对端未返回 answer')
    } catch (e) {
      mgr.closePeer(peerId)
      throw e
    }
    mgr.finish(peerId, answer)
    try {
      await mgr.waitOpen(peerId, 15_000)
    } catch (e) {
      mgr.closePeer(peerId)
      throw e
    }
    const ch = mgr.channel(peerId)
    const proxy = await startP2pProxy(ch, { log: (m) => console.log(m) })
    p2pProxySecrets.set(proxy.url, proxy.secret)
    const entry = { proxy, peerId, dead: false }
    p2pOutgoing.set(unitId, entry)
    ch.onClose(() => { entry.dead = true; p2pProxySecrets.delete(proxy.url) })
    if (entry.dead) {
      // waitOpen 与此处之间信道已断(channel().onClose 对已关信道同步回调):别把死代理地址
      // 当成功返回——渲染层拿到就是黑页,还压不出回落(Codex M7 的竞态半边)。
      p2pOutgoing.delete(unitId)
      void proxy.close().catch(() => {})
      throw new Error('P2P 信道在建立后立即断开')
    }
    return { url: proxy.url }
  })
  // 桌面主窗口作为调用方(把新会话建到账号下另一台电脑上,2026-10-14):渲染层没有 forsion_token,经主进程的本机中转口发往 hub 隧道
  // (见 unitRelay.ts)。口令只交给受信的应用窗口顶层 frame;没登录 = null(这一端此刻连不了别的电脑,渲染层据此把选择器收成只读)。
  const unitRelay = createUnitRelay({
    apiBase: async () => { const c = (await loadConfig()).cloudUrl; return c ? `${c.replace(/\/+$/, '')}/api` : '' },
    token: () => loadTanguCreds().token || '',
    // 令牌解不出账号(不是 JWT)时拿令牌本身当身份:宁可续期后口令作废重取,也不让口令跨账号
    account: () => { const c = loadTanguCreds(); return c.token ? forsionAccountId(c.cloudUrl || '', c.token) ?? `token:${c.token}` : null },
    pairing: async () => { const p = await deviceSecrets.unitPairing(); return p.state === 'locked' ? 'locked' : p.value },
    pressed: takePress,
  })
  ipcMain.handle('units:relay', async (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    const creds = loadTanguCreds()
    if (!creds.token || !(await loadConfig()).cloudUrl) return null
    const opened = await unitRelay.open()
    return opened && { ...opened, accountId: forsionAccountId(creds.cloudUrl || '', creds.token) }
  })
  ipcMain.handle('units:hostStatus', () => ({
    ...(unitHub ? unitHub.status() : { running: false, connected: false, unitId: null, lastError: null }),
    // 新增字段,不改 unitId 的语义:互联关着也尽量认得出本机(这次运行里读到过配对才有;没有 = 不知道)
    selfUnitId: selfRosterUnitId(),
    webPort: unitWeb?.port ?? null,
    lanUrl: unitLanUrl(),
  }))
  // LAN 直连探针(v2.1 自动择路;本体在 unitLanProbe.ts):回包带对方报的名册 id 与「是不是本机自己」,
  // 渲染层据此判「应答的是不是名册里那一行」(unitPanelModel.lanProbeMatches)—— 同一台电脑的旧登记直连地址都一样。
  ipcMain.handle('units:probeLan', (_e, lanUrl: string) => probeUnitLan(lanUrl, { selfInstanceId: unitSelfInstanceId }))
  // T1 配对设备的回收面(B 侧自己的 UI;无回收的配对不许上线——方案 §11.3)。
  ipcMain.handle('units:pairedList', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return (await loadConfig()).unitPairedDevices || []
  })
  ipcMain.handle('units:pairedRemove', async (_e, id: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    try {
      await saveConfig((c) => {
        // 队内读当前列表:队外读会抹掉并发配上的设备。撤销先于落盘生效(fail-closed):写盘失败也不再放行它,直到重启重读磁盘
        unitPairedCache = (c.unitPairedDevices || []).filter((d) => d.id !== String(id))
        return { unitPairedDevices: unitPairedCache }
      })
    } finally {
      // P2P 是站着的信道,建立后逐请求走 x-unit-p2p(unitWeb 的 per-boot p2pSecret,与隧道分钥)——不收的话被撤销的设备继续全权访问,
      // 直到信道偶然断开(Codex H2)。粗粒度全收(含账号态会话):撤销是低频动作,重连便宜。落盘失败也照收。
      // ponytail: 按主体(pairHash)定向收要把身份穿进 PeerEntry,撤销频率撑不起那台机器
      await closeAllP2p()
    }
    return { ok: true }
  })

  // 收件箱:系统通知(点击 → 聚焦窗口 + 回跳 Inbox Space)与 dock 角标。
  ipcMain.handle('inbox:notify', (_e, title: string, body: string) => {
    notifySystem({ title: String(title || ''), body: String(body || '').slice(0, 200), onClick: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inbox:open')
    } })
  })
  // 通用系统通知(应用内通知统一同步发,不止收件箱)。点击聚焦窗口;带编号的再把编号送给主窗,由它打开对应的会话。
  ipcMain.handle('ui:notify', (_e, title: string, body: string, meta?: { id?: unknown }) => {
    const id = typeof meta?.id === 'string' && meta.id.length <= 200 ? meta.id : undefined
    osNotices.notify({ title: String(title || ''), body: String(body || '').slice(0, 200), id }, (clicked) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(NOTICE_CLICK_CHANNEL, clicked)
    })
  })
  ipcMain.on(NOTICE_CLOSE_CHANNEL, (_e, id: unknown) => { if (typeof id === 'string') osNotices.close(id) })
  ipcMain.handle(WAITING_PROMPT_LIST_CHANNEL, (e) => {
    if (e.sender !== mainWindow?.webContents) return []
    // 主窗刚装好或重载:重载期间撤下的没人收,在这里补收
    const list = approvalDelivery.localPending()
    osNotices.retain((id) => !id.startsWith('wait:') || list.some((it) => id === `wait:${it.sessionId}`))
    return list
  })
  ipcMain.on(IN_FOREGROUND_CHANNEL, (e) => { e.returnValue = foreground.owned() })
  ipcMain.handle(SESSION_IN_FOCUS_CHANNEL, async (_e, sessionId: unknown) => {
    const w = BrowserWindow.getFocusedWindow()
    if (!w || w === mainWindow || typeof sessionId !== 'string' || !foreground.owned()) return false
    return !!(await w.webContents.executeJavaScript(
      `[...document.querySelectorAll('.t2-chat-view')].some((el) => el.dataset.sessionId === ${JSON.stringify(sessionId)} && el.getClientRects().length > 0)`,
    ).catch(() => false))
  })
  // Agent Desk 截屏(引擎 desk_screenshot 工具):渲染层给视口矩形,这里抓真实像素。
  // 用 webContents.capturePage 而不是 html2canvas 那类 DOM 复刻——webview / canvas / 原生视图
  // 都能抓到,复刻方案对这些一律是空白。矩形按 DIP,与 getBoundingClientRect 的视口坐标同系。
  installAmbientPalette(isTrustedSender)
  // 插件出图 / 录屏(ctx.ui.capture / record):原生像素、不压尺寸、只认可信顶层窗口;下面 Desk 那条原样不动
  installPluginCapture(isTrustedSender)
  ipcMain.handle('ui:captureRect', async (e, rect: { x: number; y: number; width: number; height: number }) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win || win.isDestroyed()) return null
    const int = (v: unknown): number => Math.max(0, Math.round(Number(v) || 0))
    const r = { x: int(rect?.x), y: int(rect?.y), width: int(rect?.width), height: int(rect?.height) }
    if (r.width < 16 || r.height < 16) return null
    try {
      const img = await win.webContents.capturePage(r)
      if (img.isEmpty()) return null
      // 控 token:最长边压到 1024(HiDPI 下原图是 2x,不压一张图能顶几千 token)
      const { width, height } = img.getSize()
      const max = Math.max(width, height)
      const out = max > 1024 ? img.resize({ width: Math.round((width * 1024) / max), quality: 'good' }) : img
      return out.toDataURL()
    } catch {
      return null
    }
  })
  ipcMain.handle('inbox:badge', (_e, count: number) => {
    // setBadgeCount:mac dock 原生;Linux 仅 Unity;Windows 无角标概念(需 setOverlayIcon 自绘,v1 no-op)。
    if (process.platform === 'darwin') app.setBadgeCount(Math.max(0, Math.floor(Number(count) || 0)))
  })
  // 本机模式的工作目录选择(host-exec 的 cwd)。
  ipcMain.handle('dialog:pickDirectory', async (_e, opts?: unknown) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    const r = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: mt('main.dialog.pickWorkdir') })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: mt('main.dialog.pickWorkdir') })
    if (r.canceled || !r.filePaths.length) return null
    // 「添加 / 导入项目」里本机原生选择框选的目录 = 本机确认过的项目根(设备页没有这个桥):/unit/host* 才认开在这里的会话
    // (unitLocalRoots.ts)。技能导入 / 同步目录 / 额外可写根等别的用途不登记 —— 选了个目录不等于同意设备页浏览它(Codex r3 #2)。
    await registerPickedDirectory(localProjectRegistry(), r.filePaths[0], opts).catch((e) => console.error('[unit] 登记本机项目根失败:', e))
    return r.filePaths[0]
  })
  // 插件的 ctx.app.pickFolder(2026-11-27+,pluginFolderPicker.ts):只弹框回路径,不登记项目根、不授予任何权限。
  // ⚠️ 别并进 dialog:pickDirectory —— 那条带登记副作用,插件的选项也只认 title / defaultPath。
  ipcMain.handle('dialog:pickFolder', async (e, opts?: unknown) => {
    if (!isTrustedSender(e)) throw new Error('untrusted sender') // webview 访客页 / 子 frame 不能弹系统框
    const win = BrowserWindow.fromWebContents(e.sender) ?? BrowserWindow.getFocusedWindow() ?? mainWindow
    return pickPluginFolder((o) => (win && !win.isDestroyed() ? dialog.showOpenDialog(win, o) : dialog.showOpenDialog(o)), opts, mt('main.dialog.pickFolder'))
  })

  // Chat Box「添加文件或文件夹」：一个系统面板允许多选文件 / 目录，并把类型一并回给 renderer。
  ipcMain.handle('dialog:pickPaths', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    const opts = { properties: ['openFile' as const, 'openDirectory' as const, 'multiSelections' as const], title: mt('main.dialog.pickPaths') }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths.length) return []
    return Promise.all(r.filePaths.map(async (path) => ({
      path,
      isDirectory: await stat(path).then((s) => s.isDirectory()).catch(() => false),
    })))
  })

  // Pick only. Recovery verifies sync roots and creates the file exclusively.
  ipcMain.handle('dialog:pickNewFile', async (e, name: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    const win = BrowserWindow.fromWebContents(e.sender) ?? mainWindow
    return pickRecoveryDestination(name, defaultPath => {
      const opts = { title: mt('main.dialog.export'), defaultPath }
      return win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts)
    })
  })

  // 另存为文本文件(导出日志等):弹系统保存框,用户选位置后写盘。canceled → { ok:false }。
  ipcMain.handle('dialog:saveTextFile', async (_e, defaultName: string, content: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (typeof content !== 'string') return { ok: false, path: null }
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    const opts = {
      title: mt('main.dialog.export'),
      defaultPath: typeof defaultName === 'string' && defaultName ? defaultName : 'export.json',
      filters: [{ name: 'JSON', extensions: ['json'] }, { name: 'All Files', extensions: ['*'] }],
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { ok: false, path: null }
    await writeFile(r.filePath, content, 'utf8')
    return { ok: true, path: r.filePath }
  })

  // 「发布到商店」:把打好的 .automation.zip 存到用户选的位置,回真实结果。取消 / 写失败调用方留在弹窗里,只有存成了才去投稿页。
  ipcMain.handle('dialog:saveAutomationZip', async (e, defaultName: unknown, bytes: unknown) => {
    if (!isTrustedSender(e)) return { ok: false, error: 'forbidden' }
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 512 * 1024) return { ok: false, error: 'bad-file' }
    const name = typeof defaultName === 'string' && /^[^\\/:*?"<>|]{1,80}\.automation\.zip$/.test(defaultName) ? defaultName : 'automation.automation.zip'
    const win = BrowserWindow.fromWebContents(e.sender) ?? mainWindow
    const opts = { title: mt('main.dialog.export'), defaultPath: name, filters: [{ name: 'Zip', extensions: ['zip'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return { ok: false, canceled: true }
    try {
      await writeFile(r.filePath, bytes)
      return { ok: true, path: r.filePath }
    } catch (err) {
      console.warn('[automation] save export zip failed', err)
      return { ok: false, error: 'write-failed' }
    }
  })

  // ── 本机工作区文件浏览(host 模式右栏:直接读 cwd 真实目录)──
  ipcMain.handle('fs:listDir', (_e, dirPath: string) => listDirImpl(dirPath))
  /** 单条目 stat(侧栏悬停提示用;悬停 1s 才调 = 天然节流,不进 listDir 热路径)。
   *  文件 → 修改/创建时间;目录 → 另带直接子项计数。⚠️birthtime 只有 mac/Windows 可靠,
   *  Linux 部分文件系统拿不到 → Node 给 0(或悄悄回退 ctime);0 一律当「无」,由渲染层省略该行。 */
  ipcMain.handle('fs:inspectClipboard', (event, path: string, destination: boolean) => {
    if (!isTrustedSender(event)) throw Error('forbidden')
    return inspectHostEntry(path, amadeusVaultFace?.root() ?? null, destination)
  })
  ipcMain.handle('fs:pasteClipboard', (event, request: HostTransfer) => {
    if (!isTrustedSender(event)) throw Error('forbidden')
    return transferHostEntry(request, () => amadeusVaultFace?.root() ?? null)
  })
  ipcMain.handle('fs:stat', (_e, p: string) => statPathImpl(p))
  const MIME_BY_EXT: Record<string, string> = {
    txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json',
    js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', ts: 'text/typescript',
    tsx: 'text/typescript', jsx: 'text/javascript', css: 'text/css', html: 'text/html', xml: 'text/xml',
    yml: 'text/yaml', yaml: 'text/yaml', toml: 'text/plain', csv: 'text/csv', py: 'text/x-python',
    sh: 'text/x-sh', go: 'text/x-go', rs: 'text/x-rust', java: 'text/x-java', c: 'text/x-c', h: 'text/x-c',
    cpp: 'text/x-c++', sql: 'text/plain', log: 'text/plain', env: 'text/plain', gitignore: 'text/plain',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
  }
  // ponytail: 预览读盘上限 50MB —— PDF/Office/图片基本够;超大视频会判 tooLarge 走「在文件管理器显示」兜底。
  // 整文件 base64 经 IPC 传输,再大就该换 file:// 流式/分块,目前用不上。
  const MAX_PREVIEW_BYTES = 50 * 1024 * 1024
  ipcMain.handle('fs:readFile', async (_e, filePath: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const st = await stat(filePath)
    const ext = (filePath.split('.').pop() || '').toLowerCase()
    const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream'
    if (st.size > MAX_PREVIEW_BYTES) return { mimeType, content: '', size: st.size, mtimeMs: st.mtimeMs, tooLarge: true }
    const buf = await readFile(filePath)
    return { mimeType, content: buf.toString('base64'), size: st.size, mtimeMs: st.mtimeMs }
  })
  // ── Coding Space:本地静态预览服务器(整 cwd 挂 127.0.0.1 随机端口;渲染端 iframe 加载多文件 web app)──
  ipcMain.handle('codePreview:serve', async (e, rootDir: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!rootDir || typeof rootDir !== 'string') throw new Error('非法的预览根目录')
    if (!(await stat(rootDir)).isDirectory()) throw new Error('Preview root is not a directory')
    // Each project gets its own origin: localStorage and simultaneous preview windows stay isolated.
    // 托管根下的项目 = 产物 → 稳定源(跨重启同源,本地数据不丢);其余走一次性令牌根。
    return previewOriginFor(join(forsionWorkspaceDir(), 'Project'), rootDir, forsionHomeDir())
  })
  const studioWatchers = new Map<number, ReturnType<typeof createCodeStudioProjectWatcher>>()
  ipcMain.handle('codeStudio:watch', async (e, rootDir: string | null) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (rootDir !== null && (typeof rootDir !== 'string' || !rootDir)) throw new Error('Invalid project root')
    let watcher = studioWatchers.get(e.sender.id)
    if (!watcher) {
      watcher = createCodeStudioProjectWatcher(
        change => { if (!e.sender.isDestroyed()) e.sender.send('codeStudio:changed', change) },
        (error, root) => {
          if (root && !e.sender.isDestroyed()) e.sender.send('codeStudio:changed', { root, path: null, error: error.message })
        },
      )
      studioWatchers.set(e.sender.id, watcher)
      const id = e.sender.id
      e.sender.once('destroyed', () => { studioWatchers.get(id)?.close(); studioWatchers.delete(id) })
    }
    return { root: await watcher.setRoot(rootDir) }
  })
  ipcMain.handle('codeStudio:versions', async (e, rootDir: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return listCodeStudioSnapshots(rootDir, join(forsionHomeDir(), 'coding-history'))
  })
  ipcMain.handle('codeStudio:snapshot', async (e, rootDir: string, name: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return createCodeStudioSnapshot(rootDir, join(forsionHomeDir(), 'coding-history'), name)
  })
  ipcMain.handle('codeStudio:restore', async (e, rootDir: string, id: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return restoreCodeStudioSnapshot(rootDir, join(forsionHomeDir(), 'coding-history'), id)
  })
  ipcMain.handle('codePreview:stop', () => { stopCodePreview(); return { ok: true } })
  // 单文件 HTML 预览(wsfile / Agent Desk / 笔记内嵌):把该文件**所在目录**挂到一个不可猜的令牌根下。
  // 为什么必须走真 http 源:srcdoc 的 iframe 会继承宿主 CSP(script-src 无外部源)且 sandbox 无
  // allow-same-origin → CDN 脚本被拦、fetch('./model.glb') 被拦,three.js 这类页面必然空白。
  ipcMain.handle('codePreview:servePath', async (e, filePath: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!filePath || typeof filePath !== 'string') throw new Error('非法的预览路径')
    const st = await stat(filePath).catch(() => null)
    if (!st?.isFile()) throw new Error('预览目标不是文件')
    const real = realpathSync(filePath) // 软链指到别处时按真实落点挂根,不给「链出去」的越权
    const { base } = await servePathRoot(dirname(real))
    return { url: `${base}/${encodeURIComponent(basename(real))}` }
  })

  // 没有本机路径的 HTML(云沙箱文件 / 对话内联)——同样给真实源,不许退回 srcdoc。
  ipcMain.handle('codePreview:serveHtml', async (e, html: string) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (typeof html !== 'string') throw new Error('非法的预览内容')
    // 内联内容常驻主进程内存(没有落盘可回收),按字节数封顶——64 条 × 无上限单条 = 无上限内存。
    if (Buffer.byteLength(html, 'utf8') > 8 * 1024 * 1024) throw new Error('预览内容过大(>8MB)')
    return serveInlineHtml(html)
  })

  // Forsion Connect(Coding Space 发布 + 预览态 AI 代理)自 0.2 起住在内置包 Forsion Extend 的主进程半身里:
  // connect:* 通道与 codePreview 的 /forsion-connect.js、/__forsion/* 挂钩都由它经 CloudHost 注册(cloudHost.ts)。
  // 造物 Space + Coding Studio git 版本:逻辑在 productsIpc / 各纯模块里,这里只注入 Electron 依赖。
  installPreviewPersistence(forsionHomeDir)
  registerProductsIpc({
    ipcMain, isTrustedSender,
    projectsRoot: () => join(forsionWorkspaceDir(), 'Project'),
    homeDir: forsionHomeDir,
    // 版本历史找 git 用这份 env:内置 git 按同一规则挂上,没装 git 的机器也有版本管理。
    env: () => {
      const e = envWithFullPath()
      const key = pathKeyOf(e)
      e[key] = withBundledGit(e[key] || '', resolveBundledGit()?.pathDirs || [])
      return e
    },
    isPackaged: app.isPackaged,
    desktopDir: () => app.getPath('desktop'),
    execPath: process.execPath,
    trashItem: (p) => shell.trashItem(p),
    broadcast: (channel, payload) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload) },
    writeShortcutLink: process.platform === 'win32' ? (p, o) => shell.writeShortcutLink(p, 'create', o) : undefined,
  })

  // Coding Space 的项目根目录 = ~/Forsion/Project(与 Amadeus 的 ~/Forsion/Amadeus 同级;dev=~/Forsion-Dev/Project),
  // 每个项目一个子文件夹。返回时确保存在(子文件夹经 fs:mkdir 的 safeName 校验创建)。
  ipcMain.handle('codeProjects:root', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const root = join(forsionWorkspaceDir(), 'Project')
    await mkdir(root, { recursive: true }).catch(() => { /* ignore */ })
    return root
  })
  ipcMain.handle('fs:openChatDirectory', async (e, path: string) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return openChatDirectory(path, dir => shell.openPath(dir))
  })
  // 用系统默认应用打开(预览不支持的类型走这里);openPath 失败返回错误串而非抛异常。
  ipcMain.handle('fs:openPath', async (_e, p: string) => {
    if (!p || typeof p !== 'string') return { ok: false, error: 'invalid path' }
    const err = await shell.openPath(p)
    return err ? { ok: false, error: err } : { ok: true }
  })
  // 按路径串行,精确 mtime CAS 在 tmp fsync 后、rename 前再检查;新建仍走 wx。
  ipcMain.handle('fs:writeFile', (_e, filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    return writeHostTextFile(filePath, content, expectedMtimeMs, createNew)
  })
  // Same write for a page that is going away (pagehide on a window reload / close): the renderer blocks until it is on
  // disk, refused (conflict) or failed, so it can still put the text in a sidecar, and a reloaded page never reads the
  // file before the write landed. unloadWrite always answers, capped: an unanswered sendSync hangs the renderer.
  ipcMain.on('fs:writeFileSync', (e, filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean) => {
    if (!isTrustedSender(e)) { e.returnValue = { error: 'forbidden' }; return }
    void unloadWrite({ write: writeHostTextFile, read: (p) => readFile(p, 'utf8') }, filePath, content, expectedMtimeMs, createNew)
      .then((r) => { e.returnValue = r })
  })
  // Quit only waits for windows reporting open workspace .md tabs or pending store changes.
  // A reload or a closed window retires the whole count.
  const editorWindows = new WeakSet<Electron.WebContents>()
  ipcMain.on(OPEN_EDITORS, (e, count: unknown) => {
    if (!isTrustedSender(e)) return
    const wc = e.sender
    editorQuitSave.report(wc, count)
    if (editorWindows.has(wc)) return
    editorWindows.add(wc)
    // Committed, not started: a navigation that hardenNav cancels leaves the page (and its editors) in place.
    wc.on('did-navigate', () => editorQuitSave.forget(wc.id))
    wc.on('render-process-gone', () => editorQuitSave.forget(wc.id))
    wc.once('destroyed', () => editorQuitSave.forget(wc.id))
  })

  // ── 本机工作区文件操作:重命名 / 新建文件夹 / 删除到回收站 / 在文件管理器显示 / 原生拖出 ──
  // 安全:重命名/新建只接受**单段名字**(无路径分隔符、非 . / ..),结果始终落在原目录内,杜绝越权写。
  const safeName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && s.length < 256 && !/[\\/]/.test(s) && !s.includes('\0') && s !== '.' && s !== '..'
  const exists = async (p: string): Promise<boolean> => stat(p).then(() => true).catch(() => false)
  // 目标重名则在扩展名前加 (1)/(2)…,绝不覆盖已有文件。
  const uniqueDest = async (dir: string, name: string): Promise<string> => {
    const dot = name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    let candidate = join(dir, name)
    for (let i = 1; await exists(candidate); i++) candidate = join(dir, `${base} (${i})${ext}`)
    return candidate
  }

  ipcMain.handle('fs:rename', async (_e, oldPath: string, newName: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!oldPath || typeof oldPath !== 'string' || !safeName(newName)) throw new Error('非法的重命名参数')
    const dest = join(dirname(oldPath), newName)
    if (dest !== oldPath && (await exists(dest))) throw new Error('同名文件/文件夹已存在')
    await rename(oldPath, dest)
    return { path: dest }
  })
  ipcMain.handle('fs:mkdir', async (_e, parentDir: string, name: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!parentDir || typeof parentDir !== 'string' || !safeName(name)) throw new Error('非法的文件夹名')
    const dest = join(parentDir, name)
    if (await exists(dest)) throw new Error('同名文件/文件夹已存在')
    await mkdir(dest, { recursive: false })
    return { path: dest }
  })
  ipcMain.handle('fs:trash', async (_e, p: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!p || typeof p !== 'string') throw new Error('非法路径')
    // 已经不在了 = 目的已达成(幂等):移除项目时它可能从没建过 .tangu/。lstat 不跟软链,悬空软链也照常移走
    const gone = await lstat(p).then(() => false, (e: NodeJS.ErrnoException) => { if (e?.code === 'ENOENT') return true; throw e }) // 只有「不存在」算成功,权限 / IO 错误照常抛
    if (gone) return { ok: true, missing: true }
    // 台架接缝:真 Electron 仪器验「移到废纸篓」时挪进这个临时目录,不往用户的真废纸篓里塞东西
    const e2eTrash = process.env.FORSION_E2E_TRASH_DIR
    if (e2eTrash) { await mkdir(e2eTrash, { recursive: true }); await rename(p, join(e2eTrash, `${Date.now()}-${basename(p)}`)); return { ok: true } }
    await shell.trashItem(p) // 移入系统回收站(可恢复),不做不可逆删除
    return { ok: true }
  })
  ipcMain.handle('fs:reveal', async (_e, p: string) => {
    if (!p || typeof p !== 'string') return { ok: false }
    shell.showItemInFolder(p) // 在系统文件管理器中定位并高亮
    return { ok: true }
  })
  // 拖拽 OS 文件/文件夹 → 复制进本机工作区目录(host 右栏)。重名自动加序号,不覆盖。
  ipcMain.handle('fs:copy', async (_e, srcPaths: unknown, destDir: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!Array.isArray(srcPaths) || typeof destDir !== 'string' || !destDir) throw new Error('非法的复制参数')
    let copied = 0
    for (const src of srcPaths) {
      if (typeof src !== 'string' || !src) continue
      await cp(src, await uniqueDest(destDir, basename(src)), { recursive: true })
      copied++
    }
    return { copied }
  })
  /** 复合笔记(X.md + 同名 X.fd)从库里拖出来时必须**成对同名**落地。
   *  逐件走 fs:copy 会让两半各自 uniqueDest:目标目录已有 `X.md` 而没有 `X.fd` 时,复制出来的是
   *  `X (1).md` + `X.fd` —— 新笔记找不到自己的子树,而那份 .fd 挂到了目标**已存在的那篇 X.md** 下
   *  (= 把别人的子笔记混进去)。故这里先给整套预留同一个可用 stem,再逐件复制;.fd 失败回滚 .md,
   *  不留半套结构。(codex 评审 2026-08-25) */
  ipcMain.handle('fs:copyBundle', async (_e, items: unknown, destDir: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!Array.isArray(items) || typeof destDir !== 'string' || !destDir) throw new Error('非法的复制参数')
    let copied = 0
    for (const it of items) {
      const md = (it as { md?: unknown } | null)?.md
      const fd = (it as { fd?: unknown } | null)?.fd
      if (typeof md !== 'string' || !md) continue
      const name = basename(md)
      if (!/\.md$/i.test(name)) { await cp(md, await uniqueDest(destDir, name), { recursive: true }); copied++; continue }
      const stem = name.replace(/\.md$/i, '')
      let s = stem
      for (let i = 1; (await exists(join(destDir, `${s}.md`))) || (await exists(join(destDir, `${s}.fd`))); i++) s = `${stem} (${i})`
      const mdDest = join(destDir, `${s}.md`)
      await cp(md, mdDest, { recursive: true })
      if (typeof fd === 'string' && fd) {
        try { await cp(fd, join(destDir, `${s}.fd`), { recursive: true }) }
        catch (err) { await rm(mdDest, { recursive: true, force: true }); throw err }
      }
      copied++
    }
    return { copied }
  })
  // 拖一行到文件夹 → 移动(同卷 rename;跨卷回退 copy+回收站)。同目录拖放视为 no-op。
  ipcMain.handle('fs:move', async (_e, srcPath: string, destDir: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (typeof srcPath !== 'string' || !srcPath || typeof destDir !== 'string' || !destDir) throw new Error('非法的移动参数')
    if (dirname(srcPath) === destDir) return { path: srcPath }
    const dest = await uniqueDest(destDir, basename(srcPath))
    try {
      await rename(srcPath, dest)
    } catch (err: any) {
      if (err?.code === 'EXDEV') { await cp(srcPath, dest, { recursive: true }); await shell.trashItem(srcPath) }
      else throw err
    }
    return { path: dest }
  })
  registerPlatformAccountsIpc(isTrustedAppSender) // 插件的平台账号(B 站登录信息等):只读内置浏览器分区、按插件授权
  // 本机多 Unit(localUnitsHost.ts):不依赖登录或 Extend —— 新建的文件夹 Unit 没登录,也要能从面板回到这台电脑的别的 Unit
  if (PRODUCT.agentBackend && !SANDBOX) localUnitsHost = createLocalUnitsHost({
    registryFile: LOCAL_UNIT_REGISTRY_FILE,
    channel: LOCAL_UNIT_CHANNEL,
    self: LOCAL_UNIT ? { id: LOCAL_UNIT.id, dir: LOCAL_UNIT.paths.dir } : null,
    guard: LOCAL_UNIT_GUARD,
    defaultParent: localUnitsDefaultParent(app.isPackaged, homedir()),
    home: homedir(),
    isMainSender: (e) => isTrustedSender(e) && !!mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents,
    mainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    setTaskbarIcon: LOCAL_UNIT && process.platform === 'win32' ? setWindowIcon : undefined,
    showMainWindow,
    spawnInstance: (o) => spawnForsionInstance(o),
    unitSwitch,
    orgIsMine: (org) => orgUnitIsMine(org, LOCAL_UNIT ? LOCAL_UNIT.marker.org?.accountId : currentAccount()),
    backgroundFailed: (id) => ownerCompanion?.failed(id) ?? false,
    unread: (id) => ownerCompanion?.unread(id) ?? 0,
    onSwitchAsked: () => { switchAskedAt = Date.now() },
    recheckOrgs: orgUnitWatch ? () => orgUnitWatch.check() : undefined,
    rebuildOrg: orgUnitWatch ? (unitId) => rebuildOrgUnit({
      registryFile: LOCAL_UNIT_REGISTRY_FILE, channel: LOCAL_UNIT_CHANNEL, self: null, guard: LOCAL_UNIT_GUARD, home: homedir(),
      defaultParent: localUnitsDefaultParent(app.isPackaged, homedir()), login: currentOrgUnitLogin, fallbackName: mt('main.localUnits.orgFallbackName'),
    }, unitId, (login) => fetchUsableOrgs(login, desktopServiceFetch)) : undefined,
    refreshOrgLogin: orgUnitWatch ? (dir, org) => { refreshOrgUnitLogin(dir, org, currentOrgUnitLogin()) } : undefined,
    addToDesktop: (unit, o) => createWindowShortcut(LOCAL_UNIT_SHORTCUT, unit, {
      isPackaged: app.isPackaged, desktopDir: app.getPath('desktop'), execPath: process.execPath, appImage: process.env.APPIMAGE,
      fallbackName: typeof o.fallbackName === 'string' && o.fallbackName.trim() ? o.fallbackName.slice(0, 200) : 'Forsion Unit',
      iconDir: join(app.getPath('userData'), 'local-unit-shortcuts'), iconPng: shortcutIconSource(o.iconPng),
      writeShortcutLink: process.platform === 'win32' ? (p, opt) => shell.writeShortcutLink(p, 'create', opt) : undefined,
      appBundle: process.platform === 'darwin' ? macAppBundleOf(process.execPath) : undefined,
    }),
    log: (m) => console.log(m),
  })
  // Clip 连的是默认那台的引擎与固定口:只有它装 / 同步 Clip(别的份 preload 同步收掉 window.tangu.clipExtension)
  if (MACHINE_OWNER) registerClipExtensionIpc(isTrustedAppSender) // Forsion Clip 手动安装:复制出包的扩展文件夹、打开 Chrome / Edge 扩展页(拖拽走 preload 的 startHostDrag)
  if (MACHINE_OWNER) startClipVersionSync(localEngineRef) // Forsion 更新后连着的 Clip 换成随包版本并重载

  ipcMain.handle('backend:getStatus', () => backend.getStatus())
  ipcMain.handle('backend:getLogs', () => backend.getLogs())
  ipcMain.handle('backend:restart', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    await ensureBackend('engine_restart') // 用户点的「重启引擎」:立即重启,不延后
    return backend.getStatus()
  })

  // ── 环境检测 + 引导安装(首启向导)──
  ipcMain.handle('env:check', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return runEnvCheck()
  })
  // env:run 只接受 env:check 登记的 opaque id(renderer 无法注入任意命令);输出流式发 env:output。
  ipcMain.handle('env:run', async (e, installId: string) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const command = pendingInstallCommands.get(String(installId))
    if (!command) throw new Error('未知安装命令 id(请先重新检测)')
    const wc = e.sender
    // 补全 PATH(GUI 子进程找得到 brew/winget)+ 中国大陆时注入 brew/pip/npm 镜像 env,
    // 否则「切了镜像」对引导安装完全不生效(brew bottles/GitHub 直连在国内基本走不通)。
    const mirrorEnv = (await loadConfig()).mirror === 'china' ? chinaInstallEnv() : {}
    return await new Promise<{ exitCode: number }>((resolve) => {
      // stdin 一律关掉:安装器/包管理器一旦停下来要输入(winget 源协议、sudo 密码),关着的 stdin 让它立刻失败
      // 并把原因打进日志;开着的管道没人写,它就永远等下去、界面永远转圈(2026-09-25 Windows 实测)。
      // 不加 windowsHide:runner 是管理员、测不到 UAC,藏起控制台后提权弹窗会不会退到任务栏闪烁没验证过,保持原样。
      const child = spawn(command, { shell: true, env: envWithFullPath(mirrorEnv), stdio: ['ignore', 'pipe', 'pipe'] })
      const emit = (line: string): void => {
        if (!wc.isDestroyed()) wc.send('env:output', { installId, line })
      }
      emit(`$ ${command}`)
      child.stdout?.on('data', (d) => emit(String(d)))
      child.stderr?.on('data', (d) => emit(String(d)))
      child.on('error', (err) => {
        emit(`[error] ${err?.message || err}`)
        resolve({ exitCode: -1 })
      })
      child.on('close', (code) => {
        emit(`[exit ${code ?? -1}]`)
        resolve({ exitCode: code ?? -1 })
      })
    })
  })
  // ── Forsion 插件依赖应用一键安装:白名单表(shared/knownApps)查命令 → 登记 opaque id,
  // 执行/流式输出复用 env:run 通道。插件只能声明 id,命令文本永远在宿主,无注入面。──
  ipcMain.handle('plugin:request-install', async (_e, appId: string) => {
    const cmd = KNOWN_APPS[String(appId)]?.install[process.platform as 'darwin' | 'win32' | 'linux']
    // 表外 id / 本平台无一键命令 / 命令依赖的 winget、brew 不在 → 前端降级「打开官网」
    if (!cmd || !(await programExists(requiredProgram(cmd)))) return null
    const installId = `app_${String(appId)}_${Date.now().toString(36)}`
    pendingInstallCommands.set(installId, cmd)
    return { installId, command: cmd }
  })
  // 镜像连通性测试:让用户在切「中国大陆镜像」前后确认 registry 是否真的可达/更快。URL 走固定枚举表
  // (不接受 renderer 传 URL → 无 SSRF);每个目标各自 catch,整体绝不抛(任一挂了不影响另一个)。
  ipcMain.handle('env:test-mirror', async (_e, mirrorArg?: 'default' | 'china') => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const mirror: 'default' | 'china' =
      mirrorArg === 'china' || mirrorArg === 'default' ? mirrorArg : (await loadConfig()).mirror
    const TARGETS: Record<'default' | 'china', Array<{ name: string; url: string }>> = {
      china: [
        { name: 'npm', url: 'https://registry.npmmirror.com/' },
        { name: 'pip', url: 'https://pypi.tuna.tsinghua.edu.cn/simple/' },
      ],
      default: [
        { name: 'npm', url: 'https://registry.npmjs.org/' },
        { name: 'pip', url: 'https://pypi.org/simple/' },
      ],
    }
    const targets = await Promise.all(
      TARGETS[mirror].map(async (t) => {
        const started = Date.now()
        try {
          // 任何 HTTP 响应(含 4xx/405,某些 registry 不吃 HEAD)= 网络可达;只有网络层错误/超时才算不可达。
          const r = await fetch(t.url, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
          return { name: t.name, url: t.url, ok: true, status: r.status, latencyMs: Date.now() - started }
        } catch (e: any) {
          return {
            name: t.name, url: t.url, ok: false, status: 0, latencyMs: Date.now() - started,
            error: e?.name === 'TimeoutError' ? 'timeout' : e?.message || 'unreachable',
          }
        }
      }),
    )
    return { mirror, targets }
  })

  // ── MCP server 管理(写 config.json 的 mcp 段;managed 模式保存后重启后端重连)──
  const mcpFile = (): string => join(tanguDataDir(), 'mcp.json') // legacy 文件在引擎域
  /** 当前生效的 MCP server 表(mcp:read 与 mcp:write 的保留名比对共用:界面看到的就是比对的底)。 */
  const readMcpServers = async (): Promise<Record<string, any>> => {
    const sec = (await readHomeConfig()).mcp
    if (sec !== undefined) return sec?.mcpServers && typeof sec.mcpServers === 'object' ? sec.mcpServers : {}
    try { // 回落 legacy mcp.json(后端 migrate 前的过渡)
      const parsed = JSON.parse(await readFile(mcpFile(), 'utf8'))
      return parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {}
    } catch {
      return {}
    }
  }
  ipcMain.handle('mcp:read', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return { mcpServers: await readMcpServers() }
  })
  ipcMain.handle('mcp:write', async (_e, cfg: { mcpServers: Record<string, any>; base?: Record<string, any> }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const fallback = await readMcpServers()
    let servers: Record<string, any> = {}
    await saveHomeSection('mcp', (sec: any) => {
      const current = sec === undefined ? fallback : sec?.mcpServers ?? {}
      const reserved = cfg?.mcpServers && typeof cfg.mcpServers === 'object' ? newReservedMcpNames(cfg.mcpServers, current) : []
      if (reserved.length) throw new Error(`${MCP_NAME_RESERVED}: ${reserved.join(', ')}`)
      servers = applyMcpSnapshot(current, cfg?.mcpServers, cfg?.base ?? current)
      return { ...sec, mcpServers: servers }
    })
    // The engine reconciles MCP settings at idle via /agent/tools or run settlement; never restart an active reply.
    return { mcpServers: servers }
  })
  // ── 连接器目录(connectorCatalog.ts):公开端点、不要登录;拉到就对账 mcp 段里带标记的条目 ──
  const connectorCatalog = createConnectorCatalog({
    base: marketBase,
    cacheFile: () => join(tanguDataDir(), 'connector-catalog.json'),
    updateMcpServers: async (fn) => {
      const fallback = await readMcpServers()
      let servers: Record<string, any> = {}
      await configQueue(() => updateHomeConfig((c) => {
        const sec = c.mcp
        const current = sec === undefined ? fallback : sec?.mcpServers ?? {}
        const next = fn(current)
        servers = next ?? current
        if (!next) return undefined
        c.mcp = { ...sec, mcpServers: next }
        return c
      }))
      return servers
    },
  })
  ipcMain.handle('connectors:list', (e, refresh?: boolean) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return refresh ? connectorCatalog.refresh() : connectorCatalog.readCache()
  })
  ipcMain.handle('connectors:connect', (e, id: string, taken?: string[]) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return connectorCatalog.connect(id, taken)
  })
  ipcMain.handle('connectors:remove', (e, name: string) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return connectorCatalog.remove(name)
  })
  void connectorCatalog.refresh().catch(() => {}) // 启动时拉一次:离线 / 没配云端地址就留着缓存(refresh 自己不抛)
  ipcMain.handle('mcp:import', async (_e, cfg: { config: unknown; name?: string; replaceNames?: string[]; expected?: Record<string, any> }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const incoming = parseMcpInput(cfg?.config, cfg?.name)
    if (cfg.replaceNames !== undefined && (!Array.isArray(cfg.replaceNames) || cfg.replaceNames.some(n => typeof n !== 'string'))) throw new Error('Invalid MCP replacement names')
    const fallback = await readMcpServers()
    let result!: ReturnType<typeof mergeMcpImport>
    await saveHomeSection('mcp', (sec: any) => {
      result = mergeMcpImport(sec === undefined ? fallback : sec?.mcpServers ?? {}, incoming, cfg.replaceNames, cfg.expected)
      return { ...sec, mcpServers: result.servers }
    })
    return { mcpServers: result.servers, added: result.added, replaced: result.replaced, skipped: result.skipped }
  })

  // ── 拖入式主题(~/.tangu/themes/<id>/{theme.json,theme.css}):主进程读盘 → 渲染端 <style> 注入 ──
  ipcMain.handle('themes:list', () => readThemesDir(themesDir()))
  ipcMain.handle('themes:openDir', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    await mkdir(themesDir(), { recursive: true })
    await shell.openPath(themesDir())
    return { ok: true }
  })
  // 主题提交白名单语义(system-glass/opaque)+ 已解析的 #rrggbb 舞台色；具体 vibrancy 与平台能力由主进程掌控。
  ipcMain.handle('window:setMaterial', (e, input: unknown) => {
    const request = parseWindowMaterialRequest(input)
    if (!request) return { ok: false }
    const win = BrowserWindow.fromWebContents(e.sender)
    const backing = miniBySender(e.sender)?.resizeBacking
    if (backing) {
      backing.setColor(request.backgroundColor ?? (request.mode === 'dark' ? '#252327' : '#fbf8f5'))
      return { ok: true, native: false, supported: nativeGlassSupported(process.platform, osRelease()) }
    }
    const result = applyWindowMaterial(win, request, process.platform,
      !!win && (isMiniWindow(win) || win === autoMiniWindow || win === dockWindow || win === pipWindow), osRelease())
    return { ok: true, ...result }
  })
  ipcMain.handle('window:setTabTitleBar', (e, input: unknown) => {
    const request = parseTabTitleBar(input)
    const win = BrowserWindow.fromWebContents(e.sender)
    if (process.platform !== 'win32' || !request || !win || win.isDestroyed()
      || e.senderFrame !== e.sender.mainFrame
      || (win !== mainWindow && ![...detachedWindows.values()].includes(win))) return { ok: false }
    const { wholeUnit, ...overlay } = request
    win.setTitleBarOverlay(overlay)
    if (win === mainWindow && !SANDBOX?.stage && wholeUnit !== undefined) setWholeUnitMinimumWidth(win, wholeUnit)
    return { ok: true, fullscreen: win.isFullScreen() }
  })

  // macOS 红绿灯跟着本窗顶条的中线走(界面缩放会改行高,原生按钮不会跟着缩):渲染层量顶条、报中线,这里摆灯。
  ipcMain.handle('window:setTrafficLights', (e, input: unknown) => {
    const centerY = parseTrafficLightCenter(input)
    const win = BrowserWindow.fromWebContents(e.sender)
    if (process.platform !== 'darwin' || centerY === null || !win || win.isDestroyed()
      || e.senderFrame !== e.sender.mainFrame
      || (win !== mainWindow && ![...detachedWindows.values()].includes(win) && ![...floatingWindows.values()].includes(win))) return { ok: false }
    const { x, y, end } = macTrafficLightPosition(centerY)
    win.setWindowButtonPosition({ x, y })
    return { ok: true, end }
  })

  // ── 设置界面「打开文件夹」:在系统文件管理器打开 agent / skills 目录(~/.tangu/{agents,skills})──
  ipcMain.handle('agents:openDir', async (_e, slug?: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const base = join(tanguDataDir(), 'agents')
    // slug 安全化(只允许文件名字符,防路径穿越);无效/缺省则打开 agents 根目录。
    const safe = typeof slug === 'string' && /^[A-Za-z0-9_-]+$/.test(slug) ? slug : ''
    const dir = safe ? join(base, safe) : base
    await mkdir(dir, { recursive: true })
    await shell.openPath(dir)
    return { ok: true }
  })
  ipcMain.handle('skills:openDir', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const dir = join(tanguDataDir(), 'skills')
    await mkdir(dir, { recursive: true })
    await shell.openPath(dir)
    return { ok: true }
  })
  ipcMain.handle('plugins:openDir', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const dir = join(tanguDataDir(), 'plugins')
    await mkdir(dir, { recursive: true })
    await shell.openPath(dir)
    return { ok: true }
  })

  // ── 跨生态 MCP 发现/导入(electron/discovery → config.json 的 mcp 段;记忆 / 偏好 / 技能走引擎 /agent/import)──
  // 导入的 MCP 一律 enabled:false(绝不自动运行外来命令),故**不**触发后端重启。
  ipcMain.handle('discovery:scan', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return scanAll()
  })
  ipcMain.handle('discovery:importMcp', (_e, names: string[]) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    return configQueue(() =>
      importMcp(Array.isArray(names) ? names.filter((x) => typeof x === 'string') : [], { configFile: homeConfigPath(), legacyFile: mcpFile() }))
  })

  // ── 直连 provider 管理 ──
  // Replies can arrive out of order. Keep the latest committed list only while saves are awaiting replies.
  let pendingProviders: { count: number; list: DirectProviderConfig[] } | undefined
  const providersChanged = async ({ list, mode }: Awaited<ReturnType<typeof updateProvidersFile>>) => {
    const pending = pendingProviders ??= { count: 0, list }
    pending.list = list
    pending.count++
    try {
      if (PRODUCT.agentBackend && !SANDBOX && !isQuitting && await applyProviderChange(mode, backend, () => {
        if (!isQuitting) void deferredEngineRestart.request('providers')
      })) {
        deferredEngineRestart.providersApplied()
        for (const w of BrowserWindow.getAllWindows()) {
          try {
            if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('providers:reloaded')
          } catch { /* A closing window cannot undo a completed save. */ }
        }
      }
      return pending.list
    } finally {
      if (--pending.count === 0) pendingProviders = undefined
    }
  }
  ipcMain.handle('providers:list', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return readProvidersFile()
  })
  ipcMain.handle('providers:save', async (e, provider: DirectProviderConfig, expected?: DirectProviderConfig | null) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    if (!provider?.providerId || !provider?.baseUrl) throw new Error('providerId 与 baseUrl 必填')
    const saved = await updateProvidersFile((cur) => {
      const i = cur.findIndex((p) => p.providerId === provider.providerId)
      // A snapshot guards edits, null is create-only. Legacy callers omit the precondition.
      if (expected !== undefined && (
        !isDeepStrictEqual(i < 0 ? null : cur[i], expected) ||
        cur.some((p, index) => index !== i && p.providerId === provider.providerId)
      )) {
        throw new Error(expected === null ? 'provider-exists' : 'provider-stale')
      }
      if (i >= 0) cur[i] = provider
      else cur.push(provider)
      return cur
    })
    telemetry.count('byokSave') // 匿名遥测只数次数:渠道 id、地址、key 一概不报
    return providersChanged(saved)
  })
  // 导入本机配置(electron/discovery/providers.ts):打开提供方页时查,最多一分钟一次;导入按 id 在主进程重读,key 不经渲染端
  let localScan: { at: number; list: LocalProviderCandidate[] } | null = null
  const localScanOpts = async () => { const u = (await loadConfig()).cloudUrl; try { return { skipHosts: u ? [new URL(u).hostname] : [] } } catch { return {} } }
  ipcMain.handle('providers:scanLocal', async (e, force?: boolean) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    if (!force && localScan && Date.now() - localScan.at < 60_000) return localScan.list
    localScan = { at: Date.now(), list: await scanLocalProviders(await readProvidersFile(), await localScanOpts()) }
    return localScan.list
  })
  ipcMain.handle('providers:importLocal', async (e, ids: string[]) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const opts = await localScanOpts()
    const add = await localProvidersFor(Array.isArray(ids) ? ids : [], await readProvidersFile(), opts)
    localScan = null
    // 选的那几条在原来的应用里刚改过(指纹变了)或已经加过:一条都没取到就如实报,界面重扫一遍让人重选
    if (!add.length) { telemetry.count('byokImportStale'); throw new Error('import_stale') }
    const saved = await updateProvidersFile((cur) => [...cur, ...add.filter((a) => !cur.some((p) => p.providerId === a.providerId))])
    telemetry.count('byokImport', add.length)
    localScan = null
    return providersChanged(saved)
  })
  ipcMain.handle('providers:delete', async (e, providerId: string) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const saved = await updateProvidersFile((cur) => cur.filter((p) => p.providerId !== providerId))
    telemetry.count('byokDelete')
    return providersChanged(saved)
  })

  // ── 桌面级共享语音转写(任意功能复用:聊天框、Amadeus…;本地/自带-key,不经引擎/服务端)──
  /** 转写一段音频。`timestamps` 不传 = 老行为(回字符串,语音输入用);传 true 回 { text, segments }。 */
  const runTranscribe = async (audio: Buffer, req: { mime?: string; dictation?: boolean; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }) => {
    const cfg = await loadConfig()
    if (!audio.length) throw new Error('空音频')
    // 本地优先:选了本地且模型就绪 → 离线转写(不联网)。
    if (asrBackendFor(cfg.asrBackend, req.backend, localModelReady()) === 'local') {
      return transcribeLocal(audio, { timestamps: req?.timestamps, language: req?.language })
    }
    // 云端:自带 provider(<provider>/<model> 命中 providers.json)→ 主进程直连上游;否则走 Forsion 托管(计费)。
    const modelId = (req?.modelId || cfg.asrModelId || '').trim()
    const i = modelId.indexOf('/')
    const provider = i > 0 ? (await readProvidersFile()).find((p) => p.providerId === modelId.slice(0, i)) : undefined
    if (provider) {
      if (qwenVoiceInputUrl(provider.baseUrl, modelId.slice(i + 1))) throw new Error('asr_streaming_required')
      const viaProvider = (a: Buffer, mime: string) => transcribeViaOpenAI({ baseUrl: provider.baseUrl, apiKey: provider.apiKey, model: modelId.slice(i + 1), audio: a, mime, language: req?.language, timestamps: req?.timestamps })
      // 长 WAV 切段送(asrCloudChunks.ts):整段一次送,几分钟的视频音轨会撞上游 / 网关超时
      return (await transcribeWavInChunks(audio, { timestamps: req?.timestamps }, (w) => viaProvider(w, 'audio/wav'))) ?? viaProvider(audio, req?.mime || 'audio/wav')
    }
    // Only a fallback recording from the microphone inherits a hosted dictation pin.
    // Unspecified file uploads defer to the server's file transcription slot.
    const hostedModel = batchAsrChoice(req.modelId, cfg.asrModelId, req.dictation)
    const creds = loadTanguCreds()
    const cloudUrl = cfg.cloudUrl || creds.cloudUrl || ''
    const token = creds.token || ''
    if (!cloudUrl || !token) throw new Error('未设置语音识别:选一个自带 provider 的语音识别模型 + key,或登录 Forsion 用云端,或下载本地语音模型。')
    const viaForsion = (a: Buffer, mime: string) => transcribeViaForsion({ cloudUrl, token, modelId: hostedModel, audioB64: a.toString('base64'), mime, language: req?.language, timestamps: req?.timestamps })
    // 生产网关对 /api/brain/transcribe 读超时约 60s:170s 人声整段送实测 504。长 WAV 切成 ≤30s 的段逐段送。
    return (await transcribeWavInChunks(audio, { timestamps: req?.timestamps }, (w) => viaForsion(w, 'audio/wav'))) ?? viaForsion(audio, req?.mime || 'audio/wav')
  }

  registerVoiceInputStream(isTrustedSender, async (requestedModel) => {
    const cfg = await loadConfig()
    // 本地离线模型也走流:主进程边收边解,和云端实时转写同一套事件(asrLocalStream.ts),说着就出字。
    if (asrBackendFor(cfg.asrBackend, undefined, localModelReady()) === 'local') return { local: true, decoder: () => localStreamDecoder() }
    const modelId = (requestedModel || cfg.asrModelId || '').trim()
    const i = modelId.indexOf('/')
    const provider = i > 0 ? (await readProvidersFile()).find((p) => p.providerId === modelId.slice(0, i)) : undefined
    if (provider) {
      const url = qwenVoiceInputUrl(provider.baseUrl, modelId.slice(i + 1))
      return url && provider.apiKey ? { url, token: provider.apiKey, direct: true } : null
    }
    const creds = loadTanguCreds()
    const cloudUrl = cfg.cloudUrl || creds.cloudUrl
    if (!cloudUrl || !creds.token) return null
    return { url: voiceInputCloudUrl(cloudUrl.replace(/\/+$/, '') + '/api', modelId, `desktop/${app.getVersion()}`), token: creds.token }
  })
  // 全局语音输入(LCL 表面规范第四期):快捷键、语音胶囊(桌面作用域浮层)、往别的应用写字都在 electron/dictation/,这里只接线。
  // 插件的剪贴板(ctx.clipboard)与真实文件(ctx.files):规矩分别在 electron/clipboard/service.ts、electron/pluginFiles.ts
  const pluginClipboard = registerPluginClipboard({
    isTrustedSender, userData: app.getPath('userData'), enabled: !SANDBOX,
    isMainWindow: (id) => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === id,
    installed: (id) => findInstalledPlugin(forsionHomeDir(), id),
  })
  registerPluginFiles({ isTrustedSender })
  let dictationWindow: () => BrowserWindow | null = () => null
  registerDictation({
    isTrustedSender, globalHotkeyPause, borrowClipboard: pluginClipboard.borrow, machineOwner: MACHINE_OWNER,
    dirname: __dirname, rendererUrl: process.env.ELECTRON_RENDERER_URL, userData: app.getPath('userData'),
    bindCapsule: getWindow => { dictationWindow = getWindow },
  })

  ipcMain.handle('asr:transcribe', async (_e, req: { audioBase64: string; dictation?: boolean; mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }) => {
    if (!isTrustedAppSender(_e, dictationWindow())) throw new Error('forbidden')
    return runTranscribe(Buffer.from(req?.audioBase64 || '', 'base64'), req || {})
  })

  // 按路径转写:视频转录动辄几十 MB WAV,走 base64 过 IPC 既撑爆消息又白涨 33%(且 fs:readFile 有 50MB 闸)。
  // 主进程直接读盘。路径由调用方给(与 fs:readFile 同口径,不额外设沙箱)。
  const transcribeFileByPath = async (filePath: string, req?: { mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }) => {
    if (!filePath || typeof filePath !== 'string') throw new Error('非法的音频路径')
    const audio = await readFile(filePath)
    const ext = (filePath.split('.').pop() || '').toLowerCase()
    return runTranscribe(audio, { ...(req || {}), mime: req?.mime || AUDIO_MIME_BY_EXT[ext] || 'application/octet-stream' })
  }
  ipcMain.handle('asr:transcribeFile', async (_e, filePath: string, req?: { mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps?: boolean }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    return transcribeFileByPath(filePath, req)
  })
  // MCP 桥(transcribe_audio)复用同一条路径面:引擎侧 needs_asr 接力不再必须经渲染端插件。
  mcpTranscribeFile = (p, req) => transcribeFileByPath(p, req)

  // ── 本地语音模型(SenseVoice)下载 / 状态 / 删除。下载进度经 'asr:localProgress' 推回发起窗口。──
  // ── 侧边拼接(App Dock):open 谁都能调(命令面板入口);候选 / 贴靠 / 读划线只认面板窗口自己 ──
  ipcMain.handle('appDock:open', (e) => {
    if (!isTrustedSender(e)) return { ok: false }
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { ok: false, error: 'unsupported_platform' }
    openDockWindow()
    return { ok: true }
  })
  ipcMain.handle('appDock:ready', (e) => (dockSender(e) ? dockState() : { target: null }))
  ipcMain.handle('appDock:candidates', async (e) => {
    if (!dockSender(e)) return { windows: [] }
    try {
      const request = { cmd: 'dockCandidates', excludePids: [process.pid] }
      if (process.platform === 'darwin') await ensureHelperRunning()
      const raw = process.platform === 'win32' ? await getDockLink().request(request) : await askHelper(helperSocketPath(), request, 5_000)
      if (!dockSender(e)) return { windows: [] }
      const windows = normalizeDockCandidates(raw).map((candidate) => process.platform === 'win32'
        ? { ...candidate, ...screen.screenToDipRect(null, candidate) } : candidate)
      dockOffered = new Set(windows.map((w) => `${w.pid}:${w.windowId}`))
      return { windows }
    } catch (err) {
      const code = (err as { code?: string }).code
      if (code === 'ENOENT') return { windows: [], error: 'helper_not_installed' }
      return { windows: [], error: code === 'unknown_command' || code === 'unsupported_command' ? 'unsupported_helper' : code || 'unavailable' }
    }
  })
  ipcMain.handle('appDock:attach', async (e, raw: unknown) => {
    const target = normalizeDockWindow(raw)
    if (!dockSender(e) || !target) return { ok: false }
    if (!dockOffered.has(`${target.pid}:${target.windowId}`)) return { ok: false, error: 'not_offered' }
    try { return await attachDock(target) } catch (err) { return { ok: false, error: (err as { code?: string }).code || 'unavailable' } }
  })
  ipcMain.handle('appDock:detach', (e) => {
    if (!dockSender(e)) return
    detachDock(); sendDockState()
  })
  ipcMain.handle('appDock:selection', async (e) => {
    if (!dockSender(e) || !dockTarget) return {}
    try {
      // 单独一条连接:读 AX 最慢要 1s,走跟随那条长连接会把这 1s 的位置更新全堵在后面。
      const target = dockTarget
      const request = { cmd: 'selection', pid: target.pid, windowId: target.windowId }
      const link = process.platform === 'win32' ? new WindowsCuLink() : null
      const raw = await (link ? link.request(request) : askHelper(helperSocketPath(), request, 3_000)).finally(() => link?.close())
      return dockTarget === target && dockSender(e) ? normalizeDockSelection(raw) : {}
    } catch (err) {
      return { error: (err as { code?: string }).code || 'unavailable' }
    }
  })

  // ── 应用 / 窗口引用(文字里的 [[app://…]] / [[window://…]];见 electron/appRefs.ts)。只认真实窗口的顶层页面 ──
  const appRefs = createAppRefs({
    platform: process.platform, ownPid: process.pid, home: homedir(),
    ask: (payload) => askHelper(helperSocketPath(), payload, 5_000),
    // 助手被这里拉起来之后,顺手让全局快捷键那条订阅现在就连(它自己从不拉起助手)
    ensureHelper: () => ensureHelperRunning().then((v) => { appRefHotkey.poke(); return v }),
    run: runAppRefCommand,
    // Windows 的图标:exe 自带的那枚(macOS 上 getFileIcon 只给通用图标,走下面的 appIconDataUrls)
    fileIcon: (exePath) => app.getFileIcon(exePath, { size: 'normal' }).then((img) => (img.isEmpty() ? null : img.toDataURL())),
  })
  ipcMain.handle('appRefs:list', (e) => (isTrustedSender(e) ? appRefs.list() : { windows: [], apps: [] }))
  ipcMain.handle('appRefs:status', (e, refs: unknown) => (isTrustedSender(e) ? appRefs.status(refs) : []))
  ipcMain.handle('appRefs:open', (e, ref: unknown) => (isTrustedSender(e) ? appRefs.open(ref) : { ok: false }))
  ipcMain.handle('appRefs:frontmost', (e) => (isTrustedSender(e) ? appRefs.frontmost() : null))
  ipcMain.handle('appRefs:icons', (e, ids: unknown) => (isTrustedSender(e) ? ('icons' in appRefs ? appRefs.icons(ids) : appIconDataUrls(ids)) : {}))
  // 全局快捷键:别的应用在前台时按下 → 那一刻最前面的窗口 → 记下它、把 Forsion 叫到前面、交给界面挂进输入框
  // (光标在笔记里就写进笔记)。成对修饰键(双 ⌘ 等)由助手监听、推来那扇窗口,Forsion 自己在前台时助手不推,归窗口内的命令;
  // 普通组合键注册成 Electron 全局快捷键(只在 Forsion 不在前台时,见 syncAppRefAccelerator)。见 electron/appRefHotkey.ts。
  // 在跑的助手是旧版(不认订阅命令):macOS 上请用户把它更新掉,一次运行只问一次 —— 真弹出来才算问过,碰上别的权限操作在忙就等它做完再问。
  // ponytail: 「稍后」只记到这次运行结束,每次启动还会问;嫌烦了再记进配置、隔几天再问。
  const askAppRefHelperUpdate = (): void => {
    if (process.platform !== 'darwin' || !appRefHelperOutdated || appRefHelperAsked) return
    appRefHelperAsked = true
    const g = appRefGesture
    if (!g) { appRefHelperAsked = false; return }
    // 问到一半用户换了键:那次作废(新手势要的版本可能更高,换键时已重置,会按新的再问)
    void desktopPermissions.updateHelperForHotkey(mainLocale(), g.version, () => appRefGesture === g).then((r) => { if (r === 'busy' && appRefGesture === g) appRefHelperAsked = false })
  }
  const winHotkeyActivation = process.platform === 'win32' && MACHINE_OWNER && !QUIET_WINDOWS
    ? createWinHotkeyActivation({ ownPid: process.pid })
    : null
  app.once('will-quit', () => winHotkeyActivation?.setEnabled(false))
  const appRefHotkey = createAppRefHotkey({
    target: async () => {
      if (process.platform === 'darwin') return { path: helperSocketPath() } // 只连已经在听的,绝不为这个拉起助手(会带出权限框)
      const rec = await windowsRecorder?.()
      // Windows 没有要授的系统权限:连不上就把助手拉起来(没有订阅者 60 秒后它自己退)。protocol 为空 = 老助手,没有常驻服务
      return rec && rec.protocol != null ? { path: rec.pipe, launch: () => launchWindowsRecorder(rec.exe, rec.pipe) } : null
    },
    ownPid: process.pid,
    onOutdated: () => { appRefHelperOutdated = true; askAppRefHelperUpdate() },
    onFire: fireAppRef,
  })
  /** front = 助手报的最前面的窗口;null = 没有(普通组合键那条路,或助手判断不出来)→ 自己问一次「Forsion 后面最前的是谁」。 */
  function fireAppRef(front: Record<string, unknown> | null, firedAt?: number | null): void {
    void (async () => {
      const win = process.platform === 'win32'
      const windowsGesture = win && firedAt !== undefined
      // Windows 助手的标识由 exe 路径算。商店应用等无法直接解析时，仍按事件中的原句柄查找。
      const hit = front ? frontToAppRef(front, win ? (f) => winAppIdOf(String(f.path || f.exe || '')) : undefined) : null
      const ref = hit?.ref ?? (windowsGesture && 'observedWindow' in appRefs
        ? await appRefs.observedWindow(front)
        : await appRefs.frontmost(false).catch(() => null))
      if (!ref) return
      if (hit && ref.kind === 'window') appRefs.remember(ref.id, ref.name, hit.pid, hit.windowId)
      // Registered accelerators receive a Windows hotkey message. The helper's modifier gesture does not,
      // so Windows only gets the guarded native request to activate Forsion while the same source is foreground.
      let presentWindow: ((window: BrowserWindow) => void) | undefined
      if (windowsGesture && !QUIET_WINDOWS) {
        presentWindow = (window) => {
          const handle = window.getNativeWindowHandle()
          const hwnd = handle.length === 8 ? Number(handle.readBigUInt64LE()) : handle.readUInt32LE()
          void winHotkeyActivation?.focus(hwnd, front, firedAt)
        }
      } else if (!QUIET_WINDOWS) app.focus({ steal: true })
      // 送到用户最后在用的那个 Forsion 窗口,只认放得下输入框的(独立窗 / Mini / App Dock);设置浮窗之类回主窗
      const w = lastFocusedWindow
      const last = w && !w.isDestroyed() && (isMiniWindow(w) || w === dockWindow || [...detachedWindows.values()].includes(w)) ? w : null
      if (last) {
        (presentWindow ?? restoreAndPresent)(last)
        last.webContents.send('appRefs:hotkey', ref)
        return
      }
      const fresh = !mainWindow || mainWindow.isDestroyed()
      showMainWindow(presentWindow)
      // 主窗关着:页面还没起来,先存着,渲染层装好快捷键时来取(取的时候没有输入框就开新会话)
      if (fresh) pendingAppRefHotkey = { ref, at: Date.now() }
      else mainWindow?.webContents.send('appRefs:hotkey', ref)
    })()
  }
  // 助手刚被换掉(权限页 / 上面那次更新做完):不等 5 分钟,当场重连;之前因为在忙没问成的,这时再问
  desktopPermissions.onHelperIdle(() => { appRefHotkey.poke(); askAppRefHelperUpdate() })
  ipcMain.handle('appRefs:takePendingHotkey', (e) => {
    if (!isTrustedSender(e)) return null
    const p = pendingAppRefHotkey
    pendingAppRefHotkey = null
    return p && Date.now() - p.at < 30_000 ? p.ref : null
  })
  // 界面说了算:送来的是这条命令此刻生效的热键('' = 解绑)。成对修饰键 → 订阅对应手势;普通组合键 → 注册全局快捷键。
  // 换了键:之前的「助手太旧 / 问过了」作废(新手势要的版本可能更高,该再问一次)。
  ipcMain.on('appRefs:globalHotkey', (e, raw: unknown) => {
    // 全局手势 / 快捷键是整机的:只有默认那台订阅(文件夹 Unit 与插件沙箱一律不订)
    if (!isTrustedSender(e) || !MACHINE_OWNER || (process.platform !== 'darwin' && process.platform !== 'win32')) return
    const hk = raw === true ? 'mod+mod' : typeof raw === 'string' ? raw.slice(0, 64) : ''
    const next = Object.hasOwn(HOTKEY_GESTURES, hk) ? HOTKEY_GESTURES[hk] : null
    if (next !== appRefGesture) { appRefHelperAsked = false; appRefHelperOutdated = false }
    appRefGesture = next
    winHotkeyActivation?.setEnabled(next !== null)
    appRefHotkey.setGesture(next?.gesture ?? null)
    appRefWantedAccel = next ? null : hotkeyToAccelerator(hk)
    syncAppRefAccelerator()
  })
  // 普通组合键只在 Forsion 不在前台时注册成全局快捷键(同手势那边的 excludePids):在前台时交给窗口里的命令分发 ——
  // 不然全局注册会把键吞掉,设置里录这个组合也录不到。注册不上(被别的应用占了)就只在 Forsion 里管用,下次失焦再试。
  function syncAppRefAccelerator(): void {
    const want = BrowserWindow.getFocusedWindow() || !MACHINE_OWNER ? null : appRefWantedAccel
    if (want === appRefAccelerator) return
    if (appRefAccelerator) globalShortcut.unregister(appRefAccelerator)
    appRefAccelerator = null
    try { if (want && globalShortcut.register(want, () => fireAppRef(null))) appRefAccelerator = want } catch { /* 写法不被接受 */ }
  }
  app.on('browser-window-focus', syncAppRefAccelerator)
  app.on('browser-window-focus', (_event, win) => dockviewFocusOrder.set(win, ++dockviewFocusSeq))
  app.on('browser-window-blur', () => setImmediate(syncAppRefAccelerator)) // 失焦那一刻 getFocusedWindow 可能还是它
  // 新同步:切走 1 秒后才冲刷(1 秒内回到本应用任一窗口就不算)
  app.on('browser-window-blur', () => contentFlush.blur())
  app.on('browser-window-focus', () => contentFlush.focus())
  // 窗口重新拿到焦点转告它的渲染层(设备页的 webview 占着焦点时,宿主页自己的 focus 事件等不来;共享 Unit 的名册复核用)
  app.on('browser-window-focus', (_e, w) => { if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('window:focused') })
  app.on('browser-window-blur', (_e, w) => { if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('window:blurred') })
  ipcMain.handle('window:isActive', (e) => isTrustedSender(e) && !!BrowserWindow.fromWebContents(e.sender)?.isFocused())
  // 按下快捷键时那扇窗口的截图(附进输入框,同 ChatGPT)。只截这次运行里经手过的窗口(按快捷键 / 列候选时记下的);
  // macOS 由助手截(屏幕录制权限在它身上;没授权就没有图,绝不为此弹框),Windows 用系统自带的窗口截图。截不到 → null,只挂引用。
  ipcMain.handle('appRefs:snapshot', async (e, raw: unknown) => {
    if (!isTrustedSender(e)) return null
    const ref = normalizeAppRef(raw)
    try {
      const w = ref?.kind === 'window' ? await appRefs.known(ref) : null
      if (!w) return null
      if (process.platform === 'darwin') {
        const r = await askHelper(helperSocketPath(), { cmd: 'windowImage', windowId: w.windowId, maxDimension: 1600 }, 10_000) as { jpegBase64?: unknown }
        return typeof r?.jpegBase64 === 'string' && r.jpegBase64 ? { mimeType: 'image/jpeg', data: r.jpegBase64 } : null
      }
      const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1600 }, fetchWindowIcons: false }))
        .find((x) => x.id.startsWith(`window:${w.windowId}:`))
      const jpeg = src && !src.thumbnail.isEmpty() ? src.thumbnail.toJPEG(80) : null
      return jpeg ? { mimeType: 'image/jpeg', data: jpeg.toString('base64') } : null
    } catch { return null }
  })

  // 内置浏览器「点选元素发进对话」:点选脚本由主进程注入 guest 的独立 JS 世界,guest 无 preload / 无 IPC(electron/browserPick.ts)
  registerBrowserPickIpc(isTrustedSender)
  browserControl.register(isTrustedSender)
  registerPageThumbIpc(isTrustedSender)

  // ── Computer Use:最近被操控窗口的一帧画面(只读,不启动 helper;详见 electron/computerUse.ts)──
  ipcMain.handle('computerUse:liveView', (_e, opts?: { maxDimension?: number; quality?: number; activeWithinMs?: number; image?: boolean }) =>
    computerUseLiveView(opts || {}),
  )

  ipcMain.handle('asr:localStatus', () => ({ ready: localModelReady(), sizeBytes: localModelSize() }))
  ipcMain.handle('asr:localDownload', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const cfg = await loadConfig()
    await downloadLocalModel(cfg.mirror === 'china' ? 'china' : 'default', (received, total) => {
      if (!e.sender.isDestroyed()) e.sender.send('asr:localProgress', { received, total })
    })
    return { ok: true, ready: localModelReady() }
  })
  ipcMain.handle('asr:localRemove', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    await removeLocalModel()
    return { ok: true }
  })

  ipcMain.handle('app:version', () => app.getVersion())
  // forsion:// 待处理队列:仅主窗顶层可拉(卫星窗不是 deep link 目标);拉过=就绪,后续直推。
  ipcMain.handle('deeplink:drain', (e) => {
    if (!isTrustedSender(e) || e.sender !== mainWindow?.webContents) return []
    deepLinkReady = true
    mainRendererUp()
    return drainDeepLinks()
  })
  ipcMain.handle('openfile:drain', (e) => {
    if (!isTrustedSender(e) || e.sender !== mainWindow?.webContents) return []
    return drainOpenFiles()
  })

  // ── 应用内自动更新(electron-updater;检查 → 下载 → 重启安装。mac 仅检测,UI 引导手动下载)──
  // 更新是整机的(一份安装):只有默认那台查 / 下 / 装;插件沙箱与文件夹 Unit 一律 unsupported
  ipcMain.handle('updater:check', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return !MACHINE_OWNER ? { phase: 'unsupported' } : checkAllUpdates()
  })
  ipcMain.handle('updater:status', () => getUpdaterStatus())
  // 测试版通道开关。落 config.json 的 updater 段;updater.ts 每次检查现读,改完无需重启。
  ipcMain.handle('updater:getBeta', () => betaChannelOn())
  ipcMain.handle('updater:setBeta', async (_e, on: boolean) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    let was: boolean | null = null // 改之前的值:在同一次锁内读改写里取(缺省 = 正式版,同 updater.readUpdaterConfig)
    await saveHomeSection('updater', (sec: any) => { was = sec?.beta === true; return { ...sec, beta: !!on } })
    channelChanged(!!on)
    if (was !== null && was !== !!on) telemetry.setting('update.channel', on ? 'beta' : 'stable') // 匿名遥测:更新通道真改了
    refreshTelemetryChannel()
    return { ok: true }
  })
  // 更新来源:auto(官网和 GitHub 都看)/ website / github,规则见 shared/updateSource.ts。同样落 updater 段、每次现读;改完马上重查一次。
  ipcMain.handle('updater:getSource', () => updateSourcePref())
  ipcMain.handle('updater:setSource', async (_e, v: unknown) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    await saveHomeSection('updater', (sec: any) => ({ ...sec, source: parseSourcePref(v) }))
    if (MACHINE_OWNER) sourcePrefChanged() // 更新是整机的,只有默认那台查(同 updater:check)
    return { ok: true }
  })
  ipcMain.handle('updater:switchSource', (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    return switchUpdateSource()
  })
  ipcMain.handle('updater:openInstaller', () => openUpdateInstaller())
  // What's new 弹窗:官网更新动态的已发布快照(拿不到回 null,渲染层退回打包的 CHANGELOG)
  ipcMain.handle('updater:websiteReleases', () => fetchWebsiteReleases())
  // 设置是独立浮窗:里面点「What's new」要在主窗弹,不在设置窗里弹
  ipcMain.on('whatsNew:open', (e) => {
    if (!isTrustedSender(e)) return
    showMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('whatsNew:open')
  })
  ipcMain.handle('updater:download', (_e, opts?: { auto?: boolean; version?: string }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    return !MACHINE_OWNER ? { ok: false } : downloadUpdate({ auto: opts?.auto === true, version: typeof opts?.version === 'string' ? opts.version : undefined })
  })
  // 已下好、等重启时卡片上提示的更新的一版(状态上的 newerManual):用户点「改下最新版」才换(可以走官网),见 updater.getNewerUpdate
  ipcMain.handle('updater:getNewer', async (e, version: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    if (!MACHINE_OWNER || typeof version !== 'string' || !version) return { ok: false, state: 'failed' }
    // state:busy(别处在换 / 锁着)、stale(卡片上那一版已不是最新)不算失败,卡片不报错
    const state = await getNewerUpdate(version)
    return { ok: state === 'ok', state }
  })
  ipcMain.handle('updater:install', async (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    const held = MACHINE_OWNER && canInstallUpdate() ? downloadedUpdate() : null
    if (!held) return { ok: false }
    return guardedRestart(true, held)
  })
  // Unattended, version-bound install (Extend forced update on hosts that have it): installs the downloaded package only if it is
  // exactly `version` and nobody is using the machine, never shows the restart dialog, and answers a reason code otherwise.
  // Contract and order of checks: restartGuard.createIdleInstall.
  const managedEngine = (): { url: string; token: string } | null => {
    const st = backend.getStatus()
    return PRODUCT.agentBackend && st.state === 'ready' && st.url ? { url: st.url, token: backend.getToken() } : null
  }
  const idleInstall = createIdleInstall({
    lock: shutdownLock,
    // Folder Units and plugin sandboxes never update (hostRole): only the machine owner installs
    supported: () => app.isPackaged && MACHINE_OWNER && canInstallUpdate(),
    quitting: () => isQuitting,
    pin: (v) => pinDownloaded(v),
    unpin: (v) => unpinDownloaded(v),
    pinValid: (v) => pinStillValid(v),
    osIdleSeconds: () => { try { return powerMonitor.getSystemIdleTime() } catch { return null } },
    voiceCall: () => readVoiceCallActive(),
    extendBusy: () => quitGuards.peek(),
    // A running folder Unit shares this installation. The interactive install asks it to quit (with its own quit dialog);
    // unattended, nobody is there to answer that, so refuse instead. Unreadable registry / run state = running.
    otherInstancesRunning: async () => { await ownerCompanion?.makeWayForUpdate(true); return localUnitsRunning(LOCAL_UNIT_REGISTRY_FILE) },
    otherInstancesMayBeRunning: () => localUnitsMayBeRunning(LOCAL_UNIT_REGISTRY_FILE),
    reserveInstall: process.platform === 'win32' ? () => reserveLocalUnitInstall(LOCAL_UNIT_REGISTRY_FILE) : undefined,
    engine: async () => {
      const eng = managedEngine()
      return eng ? { state: 'ready', activity: await readRestartActivity(eng.url, eng.token) } : { state: 'not_ready' }
    },
    holdEngine: async (ttlMs) => {
      const eng = managedEngine()
      if (!eng) return { ok: false, reason: 'engine_not_ready' }
      const hold = await requestEngineHold(eng.url, eng.token, ttlMs)
      // Bound to the engine that granted it: an engine restarted meanwhile (account switch, settings) holds nothing
      return hold.ok ? { ...hold, valid: () => (hold.valid?.() ?? false) && managedEngine()?.url === eng.url } : hold
    },
    needsElevation: () => process.platform === 'win32' && !installDirWritable(),
    prepare: process.platform === 'darwin' ? prepareInstall : undefined,
    // 无人值守:冲刷没超时、新同步也不是「还在同步」才装(同步门禁不弹卡,syncQuitGate.unattended)
    flush: async () => (await contentFlush.quit()) !== 'timeout' && await syncQuitGate.unattended(),
    resetFlush: () => contentFlush.reset(),
    beginQuit: () => { appQuitStarted = false; isQuitting = true; quitGuards.pass(); syncGatePassed = true; deferredEngineRestart.cancel() },
    stopEngine: () => backend.stop('app_update'),
    install: (v) => installPinned(v),
    quitStarted: (ms) => new Promise<boolean>((resolve) => {
      if (appQuitStarted) { resolve(true); return }
      const t = setTimeout(() => { app.removeListener('before-quit', on); resolve(false) }, ms)
      const on = (): void => { clearTimeout(t); resolve(true) }
      app.once('before-quit', on)
    }),
    abortQuit: () => {
      isQuitting = false
      quitGuards.reset()
      syncGatePassed = false
      contentFlush.reset()
      void ensureBackend('engine_restart').catch((err) => console.error('[idle-install] engine restart failed:', err))
    },
    log: (m) => console.log(m),
  })
  ipcMain.handle('updater:installIfIdle', async (e, args: unknown) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return idleInstall(args)
  })

  // 应用内「卸载 / 清空数据」(mac/linux 无 NSIS 卸载器,靠此;Windows 也可用)。清完 relaunch 为全新状态。
  //   tangu:  ~/.forsion(账号/设置/Agent 数据/会话/state.db)+ ~/Forsion 工作区 + ~/.tangu、~/Tangu 兼容软链
  //   desktop:userData 里的壳层配置(窗口/Amadeus)
  ipcMain.handle('app:clearData', async (_e, opts: { desktop?: boolean; tangu?: boolean }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    // 删哪些路径由 clearDataPaths 按身份算(单测钉住,按真实路径核):显式 TANGU_HOME=…/tangu 时只删它本身、不删推导出的父目录;
    // 插件沙箱不碰整机的 ~/.tangu、~/Tangu 兼容软链;文件夹 Unit 只删本文件夹下的 home/ 与 Forsion/,绝不碰默认那台的数据目录;
    // 默认那台:名册里有 Unit 落在要删的路径里(或名册读不出)、要删的就是家目录这类用户目录 → 整个不删。有一条不行就一条都不删、什么都不停,告诉用户。
    // 「文稿」「桌面」这类目录:TANGU_HOME 误指到它们时不删(取不到的跳过)
    const userFolders = (['documents', 'desktop', 'downloads', 'music', 'pictures', 'videos', 'appData'] as const)
      .flatMap((name) => { try { return [app.getPath(name)] } catch { return [] } })
    const clearInput = (): ClearDataInput => {
      const reg = SANDBOX ? null : readLocalUnitRegistry(LOCAL_UNIT_REGISTRY_FILE)
      const units = SANDBOX ? [] : reg?.state === 'ok' ? reg.registry.units.filter((u) => u.id !== LOCAL_UNIT?.id) : null
      return {
        role: LOCAL_UNIT ? 'folder' : SANDBOX ? 'sandbox' : 'owner', tangu: !!opts?.tangu, desktop: !!opts?.desktop,
        envTanguHome: process.env.TANGU_HOME, forsionHome: forsionHomeDir(), workspace: forsionWorkspaceDir(),
        userData: app.getPath('userData'), home: homedir(), userFolders, folderDir: LOCAL_UNIT?.paths.dir, folderIdentity: LOCAL_UNIT_DIR_ID,
        units, protectedRoots: LOCAL_UNIT_GUARD.strict,
        desktopFiles: ['tangu-desktop-config.json', 'amadeus-config.json', REMOTE_SESSIONS_FILE], // P1-K4:remote-sessions.json(重置远程会话开关与信任)
      }
    }
    const refuse = async (plan: ReturnType<typeof clearDataPaths>): Promise<void> => {
      console.warn('[clear-data] refused:', JSON.stringify(plan.refused))
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      const detail = plan.refused.map((r) => `${r.path}${r.with ? ` ↔ ${r.with}` : ''}`).join('\n')
      const box = { type: 'warning' as const, title: mt('main.localUnits.clearRefusedTitle'), message: mt(clearRefusedTextKey(plan.refused)), detail, buttons: [mt('main.localUnits.ok')], defaultId: 0, noLink: true }
      if (process.env.TANGU_HARNESS_QUIET !== '1') await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
    }
    const pre = clearDataPaths(clearInput())
    if (pre.refused.length) { await refuse(pre); return { ok: false } }
    isQuitting = true // 先封住排队中的拉起(ensureBackend 核对它):删库期间不能又被拉起来占住 state.db
    // 电脑历史先停:断订阅、丢缓冲、store 关门、等在途那笔写落定(封顶 10s)(app.exit 不发 before-quit;不停的话 1s 批量落盘
    // 会在删目录途中把 computer-history/events 建回来)。超时没落定的,删完目录后由 afterWipe 等它落定再删一次(见下)。
    const chWipe = computerHistory ? await stopComputerHistoryForWipe(computerHistory) : null
    deferredEngineRestart.cancel()
    // 释放 state.db 句柄,否则占用删不掉。引擎数据要删 = 不写原因(没有下次续跑);只清桌面设置、保留引擎数据 = engine_stop:
    // 续跑开关随桌面设置一起删了、下次按缺省「开」,不写的话 Windows 强杀后在途任务会按 crash 自动续(评审 #3)。
    await backend.stop(opts?.tangu ? undefined : 'engine_stop')
    await ensureChain // 在途那次收尾(它可能正要重建默认工作区目录)再删
    await closeAmadeusWatcher?.().catch(() => {}) // 笔记库在要删的目录里:监听占着文件夹,Windows 的 exFAT / 网络盘上会删不掉
    // 与配置写入同排一队:在途的写先落完再删;删完同一拍就退出,排在后面的写来不及把 config.json(含 apiKey)写回来
    const skipped: string[] = []
    await configQueue(async () => {
      // ⚠️ P1-K2 / G11:remote-lock.json **不在**桌面那半的清理列表 —— 清数据 = 不经系统认证解锁(远端锁定只能本机认证后解)
      // ponytail: 显式 TANGU_HOME 形态下父目录里的共享域文件(auth/config.json 等)会留下;要连带清就得逐项列共享域条目。
      // 计划只算一次(上面 pre);每条真删前只核它自己:已经没了照常往下、软链只删链接、目录要还是原来那一个且不沾边(名册现读)
      const input = clearInput()
      for (const t of pre.targets) {
        const v = verifyClearTarget(t, input)
        if (v === 'gone') continue
        if (v === 'changed') { console.warn('[clear-data] skipped, changed since checked:', t.path); skipped.push(t.path); continue }
        await rm(t.path, { recursive: v === 'rmdir', force: true }).catch((e) => { console.warn('[clear-data] could not delete:', t.path, e); skipped.push(t.path) })
      }
      // 电脑历史根目录单独再删(显式 TANGU_HOME 时它不在上面删的目录里);在途写超时没落定的,等它落定后再删一次。
      // 就在配置队列里做:删完同一拍退出的约束不破。
      if (opts?.tangu) await chWipe?.afterWipe()
      if (opts?.desktop) await deviceSecrets.wipe().catch(() => {}) // P1-K5:device-secrets.json(配对 / external token)
      // 系统桌面小组件上的几行(待办标题)在应用数据之外:换成空快照,桌面回到「打开 Forsion 后更新」
      // 写成才算清完:没写成照实列进「没清干净」(待清空标记留着,下次启动先清再写)
      if (MACHINE_OWNER) {
        const w = await clearDesktopWidgetSnapshot().catch(() => null)
        if (!w?.ok) console.warn('[clear-data] desktop widget not cleared:', w?.reason ?? (w?.current && !w.current.ok ? w.current.reason : undefined))
        if (clearLeftovers(w)) skipped.push('macOS desktop widget')
      }
    })
    if (skipped.length) { // 清理不完整:照实告诉用户(引擎已停,之后照常重启)
      console.warn('[clear-data] incomplete:', skipped.join(', '))
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      const box = { type: 'warning' as const, title: mt('main.localUnits.clearIncompleteTitle'), message: mt('main.localUnits.clearIncomplete'), detail: skipped.join('\n'), buttons: [mt('main.localUnits.ok')], defaultId: 0, noLink: true }
      if (process.env.TANGU_HARNESS_QUIET !== '1') await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
    }
    relaunchApp()
    app.exit(0)
    return { ok: skipped.length === 0 }
  })

  // ── Forsion Market ──
  // 浏览/详情/安装全在主进程:有 cloudUrl + 文件系统 + 免 CORS。浏览端点公开(无需 token)。

  /** 服务端给的 iconUrl 是相对路径(它不知道自己的公网地址);渲染层的 <img> 直连,所以在这里拼成绝对地址。
   *  base 无尾斜杠、iconUrl 以 /api 开头,直接相接即可。图标是公开端点,不带 token。 */
  const absIcon = <T extends { iconUrl?: string | null }>(base: string, it: T): T => {
    if (it?.iconUrl && it.iconUrl.startsWith('/')) it.iconUrl = `${base}${it.iconUrl}`
    return it
  }

  ipcMain.handle('market:list', async (_e, type?: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const base = await marketBase()
    // kinds = 这个客户端认识的、默认不列的种类(服务端不带 type 时不返回 automation,老客户端兼容;第 3 步)
    const q = type ? `?type=${encodeURIComponent(type)}&include=storefront&kinds=automation` : '?include=storefront&kinds=automation'
    const r = await marketServiceFetch(`${base}/api/market/items${q}`, { headers: { 'User-Agent': MARKET_UA } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const data = (await r.json()) as { items?: Array<{ iconUrl?: string | null }> }
    for (const it of data.items || []) absIcon(base, it)
    return data // { items }
  })

  ipcMain.handle('market:read', async (e, id: string, resource: string, offset = 0) => {
    if (!isTrustedSender(e) || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || (!['comments', 'versions'].includes(resource) && !/^comments\/[a-zA-Z0-9_-]{1,128}\/replies$/.test(resource))) throw new Error('Invalid market request')
    // 来源条目没有评论,也只列一个版本:别把它的 id 拿去问 Forsion 服务器。
    if (isSourceCardId(id)) return { comments: [], versions: [], items: [], total: 0 }
    const base = await marketBase()
    const r = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}/${resource}?offset=${Math.max(0, Math.min(100000, Number(offset) || 0))}`, { signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return r.json()
  })

  ipcMain.handle('market:detail', async (_e, id: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (isSourceCardId(id)) return storeSources!.detail(id, mainLocale())
    const base = await marketBase()
    // kinds = 这个客户端认识自动化(服务端对没声明的老客户端不给自动化条目的模板事实)
    const r = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}?kinds=automation`, { headers: { 'User-Agent': MARKET_UA } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return absIcon(base, (await r.json()) as { iconUrl?: string | null })
  })

  // 商店的「自动化」条目:添加 = 本机引擎开只读草稿,不下包、不落盘;这里只让服务端记一次下载(/install 对自动化只计数、回 {ok:true})。
  ipcMain.handle('market:countAutomation', async (e, id: string) => {
    if (!isTrustedSender(e) || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || isSourceCardId(id)) throw new Error('Invalid market request')
    // 只有 { ok: true } 才算记上;服务端明确拒绝(含 market_client_outdated)带错误码回去,调用方停下不开草稿;
    // 只有连不上 / 超时才是 network(调用方照开草稿,提示「下载数未记上」)
    const base = await marketBase()
    let r: Response
    try {
      r = await marketServiceFetch(`${base}/api/market/items/${encodeURIComponent(id)}/install?identity=uuid-v1&kinds=automation&appVersion=${encodeURIComponent(app.getVersion())}&platform=${marketPlatform()}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(15_000) })
    } catch (err) {
      console.warn(`[market] count automation ${id}: network`, err)
      return { ok: false, network: true }
    }
    const body = await r.json().catch(() => null) as { ok?: unknown; error?: unknown } | null
    if (r.ok && body?.ok === true) return { ok: true }
    const code = typeof body?.error === 'string' && /^[a-z0-9_-]{1,64}$/i.test(body.error) ? body.error : `http-${r.status}`
    return { ok: false, code }
  })

  // A real installation requires a native decision even when command approval is automatic.
  let pendingZip: { sender: Electron.WebContents; runId: string; controller: AbortController } | undefined
  ipcMain.on('pluginSandbox:cancelZip', (e, runId: string) => {
    if (pendingZip?.sender === e.sender && pendingZip.runId === runId) pendingZip.controller.abort()
  })
  ipcMain.handle('pluginSandbox:matchesZip', (e, id: string, digest: string) =>
    MACHINE_OWNER && isTrustedSender(e) && e.senderFrame === e.sender.mainFrame && matchesLocalZip(forsionHomeDir(), id, digest))
  ipcMain.handle('pluginSandbox:installZip', async (e, file: string, runId: string, deadline: number) => {
    const parent = BrowserWindow.fromWebContents(e.sender)
    if (!parent || !MACHINE_OWNER || !isTrustedSender(e) || e.senderFrame !== e.sender.mainFrame
      || !runId || typeof runId !== 'string' || !Number.isFinite(deadline)) return { ok: false, code: 'unsupported' }
    if (pendingZip) return { ok: false, code: 'busy' }
    const controller = new AbortController()
    pendingZip = { sender: e.sender, runId, controller }
    const until = Math.min(deadline, Date.now() + 110_000)
    const abort = () => controller.abort()
    const timer = setTimeout(abort, Math.max(0, until - Date.now()))
    e.sender.once('did-start-loading', abort)
    parent.once('closed', abort)
    try {
      return await installLocalPluginZip(file, until, {
        signal: controller.signal,
        builtinRoot: app.isPackaged ? join(process.resourcesPath, 'tangu-server', 'plugins') : join(app.getAppPath(), '..', 'tangu-agent', 'plugins'),
        home: forsionHomeDir(), appVersion: app.getVersion(), platform: marketPlatform(),
        protectedIds: new Set([...builtinPluginIds(), ...BUILTIN_BUNDLES.map(x => x.id)]),
        exclusive: fn => marketPluginUpdater.exclusive(fn), lock: pluginFolderLock,
        available: async () => (await loadConfig()).mode === 'managed' && !controller.signal.aborted && !parent.isDestroyed(),
        confirm: async ({ id, version, file, engines, network, reused, modes }) => {
          if (controller.signal.aborted) return false
          const answer = await dialog.showMessageBox(parent, {
            type: 'warning', title: mt('main.pluginSandbox.installTitle'),
            message: reused ? mt('main.pluginSandbox.zipReload', { id, version }) : mt('main.pluginSandbox.installMessage', { name: id, version }),
            detail: [
              mt('main.pluginSandbox.zipWarning'), mt('main.pluginSandbox.zipFile', { file }),
              engines.length && mt('main.pluginSandbox.zipEngines', { ids: engines.join(', ') }),
              network.length && mt('main.pluginSandbox.installNetwork', { domains: network.join(', ') }),
            ].filter(Boolean).join('\n\n'),
            buttons: [mt('main.pluginSandbox.cancel'), mt(reused ? 'main.pluginSandbox.reload' : 'main.pluginSandbox.install')],
            defaultId: 0, cancelId: 0, noLink: true, signal: controller.signal,
          })
          return answer.response === 1 && !controller.signal.aborted && await requestModeReview(e.sender, id, modes ?? [], controller.signal)
        },
      })
    } catch { return { ok: false, code: 'io_error' } }
    finally {
      clearTimeout(timer)
      parent.removeListener('closed', abort)
      e.sender.removeListener('did-start-loading', abort)
      pendingZip = undefined
    }
  })

  // 安装进度推回发起窗口('market:installProgress',同 asr:localProgress 口径):市场住在独立浮窗里,
  // 全局通知在那里不渲染,按钮上的阶段/字节 + 市场自己的提示条是用户唯一看得见的反馈。
  // expect.ack = the scripts / audit warning the user confirmed for a source skill (counted again here from the package).
  ipcMain.handle('market:install', async (e, id: string, version?: string, expect?: { type?: unknown; commit?: unknown; ack?: unknown }, extra?: { reviewSlot?: string; codeNotice?: boolean; createOnlySlug?: string; addonRecords?: unknown }) => marketPluginUpdater.exclusive(async () => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    let lastSent = 0
    const report = (phase: 'resolve' | 'download' | 'install', p?: DownloadProgress): void => {
      const now = Date.now()
      if (phase === 'download' && p && p.received > 0 && now - lastSent < 120) return // 字节进度限流,换阶段/换候选必发
      lastSent = now
      if (!e.sender.isDestroyed()) e.sender.send('market:installProgress', { id, phase, ...p })
    }
    report('resolve')
    const { info, buf: downloaded, origin, commit, path: packagePath, adaptNote, auditWarn } = await downloadMarketPackage(id, report, version, typeof expect?.commit === 'string' ? expect.commit : undefined)
    report('install')
    // 后端 category 对插件家族可能误标(Forsion 插件标成引擎 'plugin')→ 按包内 manifest 实测重定,
    // 否则装进错误目录后两边加载器都不认。返回 effType 让渲染层走对应的装后流程(引擎重扫 / amadeus 重载)。
    const effType = await detectMarketType(downloaded, info.type)
    if (extra?.codeNotice && effType !== 'plugin' && effType !== 'amadeus-plugin') throw new Error('install: listing changed')
    const createOnly = extra?.createOnlySlug !== undefined
    if (createOnly && (effType !== 'amadeus-plugin' || info.type !== effType || info.installSlug !== extra?.createOnlySlug)) {
      throw new Error('install: listing changed')
    }
    let buf = downloaded
    const dest = join(tanguHomeDir(), MARKET_SUBDIR[effType], info.installSlug)
    // 内置包(播种进 plugins/<id>)不许从市场再装:解压是原地覆盖,所以要在写入**之前**拒 —— 目标目录就是已播种的那份
    // (slug = 内置 id,或目录里的 manifest 是内置 id)时,覆盖再回滚会把它连同用户数据一起删掉。
    const occupant = await readFile(join(dest, 'manifest.json'), 'utf8').then((s) => JSON.parse(s)?.id, () => undefined)
    if (builtinPluginIds().has(info.installSlug) || (typeof occupant === 'string' && builtinPluginIds().has(occupant))) throw new Error('install: builtin')
    // 来源装的:用户确认时看到的类型 = 目录里的类型 = 包实测的类型,否则拒(目录可以在确认和安装之间改,
    // 把「文字说明」换成会跑代码的插件就绕过了首装确认)。
    if (isSourceCardId(id) && (effType !== info.type || typeof expect?.type !== 'string' || expect.type !== info.type)) throw new Error('resolve: source-item-changed')
    // 技能(任何来源):SKILL.md 读得出 name + description 才落盘(否则引擎悄悄跳过);包里带的适配说明一律丢掉,
    // 只写 Forsion 服务器按这个提交核过的那份。来源技能带脚本 / 审计有警告:用户在这一项上确认过(ack 覆盖得到)才装 ——
    // 脚本数按包实数,不信目录或对话卡片的说法(用户加的来源本来就不给)。
    let ack: { scripts: number; audit: boolean } | undefined
    let packageTree: string | null = null
    if (effType === 'skill') {
      const skill = await prepareSkillPackage(downloaded, { note: adaptNote ?? null })
      buf = skill.buf
      packageTree = skill.tree
      if (isSourceCardId(id)) {
        const a = expect?.ack as { scripts?: unknown; audit?: unknown } | undefined
        ack = a && typeof a === 'object' && typeof a.scripts === 'number' && Number.isInteger(a.scripts) && a.scripts >= 0 ? { scripts: a.scripts, audit: a.audit === true } : undefined
        // 更新 / 重装:装的时候确认过的照样算(新版多出来的脚本、新出现的审计警告仍要再问)。
        // 只认同一个包(同一仓库 + 同一文件夹)上的确认:来源把这个编号改指到别的包,旧确认不算数。
        const rec = ack ? null : await storeSources!.installRecord(id).catch(() => null)
        const before = rec && rec.origin === (origin ?? '') && (rec.path ?? '') === (packagePath ?? '') ? rec.ack : undefined
        if (!ack && before) ack = before
        if ((skill.scripts > 0 && (!ack || ack.scripts < skill.scripts)) || (auditWarn && !ack?.audit)) throw new Error(`install: confirm-needed scripts=${skill.scripts} audit=${auditWarn ? 1 : 0}`)
      }
    }
    // 来源装的插件:包里的 id 和已装的另一个插件撞了就拒(两份同 id 谁先被扫到谁生效),在写盘之前判。
    if (isSourceCardId(id) && (effType === 'plugin' || effType === 'amadeus-plugin')) {
      const incoming = effectivePluginId(info.installSlug, await packageManifestId(buf, effType))
      if (incoming && (await installedPluginIds(effType)).some((x) => x.id === incoming && x.slug !== info.installSlug)) throw new Error('install: plugin id taken')
    }
    // 服务端标成内容的条目绝不当代码装(内容拓展 C7,不管包里的清单怎么写);种类读不出也不装
    // 只在本机「插件拓展」开着时问(关着 = 与没有拓展时同一组请求);服务端认内容拓展的前提是清单写了 extends + content,所以按清单的 extends 判要不要问
    if (effType === 'amadeus-plugin' && !isSourceCardId(id) && pluginAddonsEnabled()) await assertNotContentAddon(buf, id, marketItemKind)
    const engineOn = effType === 'amadeus-plugin' && pluginAddonEngineEnabled()
    if (effType === 'amadeus-plugin') await assertAddonInstallTarget(buf, dest, { addonEngine: engineOn }) // 插件拓展:不把装着的普通插件原地改成拓展(marketInstall.ts)
    // 安装记录(pluginInstallRecord.ts):包 id 取下载包里的 manifest(不取解压后重读的磁盘);这个目录记着别的包 → 不覆盖
    const incomingPackageId = effType === 'amadeus-plugin' ? await packageManifestId(buf, effType) : null
    if (effType === 'amadeus-plugin') await assertStoreInstallIdentity(tanguHomeDir(), info.installSlug, incomingPackageId, dest)
    // 解压是原地覆盖:先删掉上一版留下的适配说明(这一版没有就不该再被读到;是符号链接也只删链接,不写穿到别处)。
    if (effType === 'skill') {
      // 技能文件夹本身是链接 / 联接点:删说明、解包都会落到别处,先拒(用户自己的文件夹不该被商店安装改写)
      if ((await lstat(dest).catch(() => null))?.isSymbolicLink()) throw new Error('install: destination is a link')
      await rm(join(dest, ADAPT_FILE), { force: true })
    }
    // 写目录这一段按文件夹排队:和「让 Tangu 适配」的换上 / 换回不同时动同一个文件夹(addonRebase.ts folderLock)。
    // 解压是原地覆盖:先把装着的那一版留进版本库(.plugin-versions),之后能一键回退;
    // 本机适配过的商店拓展同版本重装:先留底、整目录换成商店的包(marketInstall.ts writeStorePlugin)
    const rebase = effType === 'amadeus-plugin' && pluginAddonsEnabled() && addonRebase ? addonRebase : null
    if (rebase) await rebase.ready() // 头一次载入会收拾中断的换上 / 换回(拿同一把锁):先载完再排队
    const { files, kept: addonKept } = await pluginFolderLock(`${MARKET_SUBDIR[effType]}/${info.installSlug}`, async () => {
      await confirmModes(e.sender, buf, dest, effType, info.installSlug, {
        slot: extra?.reviewSlot, codeNotice: extra?.codeNotice, version: info.version,
      })
      if (effType === 'amadeus-plugin') {
        // A second window may have installed the selected package while it was downloading.
        if (createOnly) await assertNewPluginFolder(tanguHomeDir(), info.installSlug)
        return writeStorePlugin({
          buf, dest, slug: info.installSlug, rebase, isBuiltin: (x) => builtinPluginIds().has(x),
          records: rebase ? sanitizeRebaseRecords(extra?.addonRecords, effectivePluginId(info.installSlug, occupant) ?? '') : null,
          // 留不留同版本按包内清单的版本判(和 writeStorePlugin 比的是同一个),不用商店目录里的 info.version
          keepBefore: storeKeepBefore(marketPluginUpdater.keepBeforeInstall, effType, info.installSlug, info.version),
          // 装着的拓展带工具 / 技能:解到旁边、过装载器那道门禁再整目录换上(和沙箱「安装到我的 Forsion」同一套),装好由渲染层让引擎重扫、重新点名
          engineSwap: engineOn ? (staging) => assertStagedAddon(staging, { appVersion: app.getVersion(), selfId: effectivePluginId(info.installSlug, incomingPackageId), addons: pluginAddonsEnabled() }) : null,
        })
      }
      // 没留成底(读不出 / 留不成)就不原地解压:PLUGIN_KEEP_FAILED(后续小包 G)
      if (effType === 'plugin') assertKeptBefore(await marketPluginUpdater.keepBeforeInstall(effType, info.installSlug, info.version))
      return { files: await installMarketZip(buf, dest, MARKET_MANIFEST[effType] || []), kept: undefined }
    })
    // 插件家族:清掉同 slug 在「另一插件目录」里那份**误装的旧副本**(修复前 Forsion 插件被装进引擎位等),
    // 消除 split-brain 双份。⚠ 身份守卫:若那份带对方类型的合法 manifest(是恰好同 slug 的**另一个合法插件**),
    // 绝不删 —— 宁可留一份陈旧也不误删他人插件(install_slug 无全局唯一约束,跨类型可能撞名)。
    // 仅当「对方类型 manifest 确实不存在(ENOENT)」才删;其它读错 = 不确定,保留(codex R3)。
    // 判定和删除在对方文件夹那把锁里(本目录的锁上面已经放了,不嵌套):对方正被「让 Tangu 适配」换上 / 换回时不会把刚落进来的删掉(R1 P1-1)
    if (!createOnly && (effType === 'plugin' || effType === 'amadeus-plugin')) await removeStaleCrossTypeCopy(tanguHomeDir(), effType, info.installSlug, pluginFolderLock)
    // Forsion 插件带回装载器认的那个 id(manifest id 不合法时回落目录名,与 listPlugins 同一条规则):
    // 渲染层要按 id 通知别的窗口重载 —— 同版本重装比不出版本差,只能点名。
    const pluginId = effType === 'amadeus-plugin'
      ? effectivePluginId(info.installSlug, await readFile(join(dest, 'manifest.json'), 'utf8').then((s) => JSON.parse(s)?.id, () => undefined))
      : null
    // 包内 manifest 的 id 是内置 id(slug 不同的第二份同 id 副本,两边加载器谁先扫到谁赢)→ 也拒;上面已保证 dest 不是内置那份,删它安全。
    if (pluginId && builtinPluginIds().has(pluginId)) {
      await pluginFolderLock(`${MARKET_SUBDIR[effType]}/${info.installSlug}`, () => rm(dest, { recursive: true, force: true })).catch(() => {})
      throw new Error('install: builtin')
    }
    // 记下这个目录装的是哪个包(列插件时按它核身份,商店目录没有记录就拒载)。写不成就报错:文件已落盘,用户重装即可补上记录
    if (effType === 'amadeus-plugin') await writePluginInstallRecord(tanguHomeDir(), { dir: info.installSlug, id: incomingPackageId, source: 'store' })
    // 来源装的(所有类型):先记下出处,再交给更新器 —— 没有出处记录的条目不会被自动更新(换出处保护靠它)。
    if (isSourceCardId(id) && origin) {
      const named = await storeSources!.lookup(id).catch(() => null)
      // 技能另记包所在目录(换目录 = 换了东西,自动更新停)、确认过的脚本 / 审计、装好后的目录指纹(用户改过就不自动更新)。
      // 指纹只在目录恰好等于这个包时记(原地覆盖会留下用户自己加的文件:那就不记,自动更新整目录替换时不会把它们删掉)。
      const tree = effType === 'skill' && packageTree && await skillTreeHash(dest) === packageTree ? packageTree : null
      await storeSources!.recordInstall({ cardId: id, type: effType, slug: info.installSlug, name: named?.name || info.installSlug, version: info.version ?? null, origin, commit, summary: named?.summary, author: named?.author, ...(packagePath !== undefined ? { path: packagePath } : {}), ...(ack ? { ack } : {}), tree })
        .catch((err) => console.warn('[store-sources] record install:', err))
    }
    if (effType === 'plugin' || effType === 'amadeus-plugin') {
      // 从版本页装了比最新版旧的 = 固定在这一版(自动更新对它关掉,「恢复自动更新」解除)。查不到最新版时按用户点名的版本算固定。
      // 解析失败(网络 / JSON)也不能跳过登记:文件已经覆盖了,登记才会清掉旧的待换版本、按需固定。
      const latest = isSourceCardId(id) ? await storeSources!.lookup(id).catch(() => null) : await marketServiceFetch(`${await marketBase()}/api/market/items/${encodeURIComponent(id)}`, { headers: { 'User-Agent': MARKET_UA }, signal: AbortSignal.timeout(15_000) })
        .then(async (r) => r.ok ? await r.json() as MarketUpdateItem : null).catch(() => null)
      const pinned = !!version && (compareMarketVersions(version, latest?.latestVersion) ?? -1) < 0
      await marketPluginUpdater.recordInstall({ id, name: latest?.name, type: effType, slug: info.installSlug, pinned })
    } else await marketPluginUpdater.forget(effType, info.installSlug, false)
    return { ok: true, path: dest, files, type: effType, slug: info.installSlug, ...(pluginId ? { id: pluginId } : {}), ...(addonKept ? { addonKept } : {}) }
  }))

  // 内容拓展(C7):放进当前打开的本机智库、按记录退掉;安装记录在本机(不跟智库同步)
  registerMarketContentIpc(ipcMain, {
    isTrusted: isTrustedSender,
    vaultRoot: () => amadeusVaultFace?.root() ?? null,
    onlineVault: () => !!currentOnlineOpened(),
    trash: async (items, root) => {
      const face = amadeusVaultFace
      const now = face?.root()
      if (!face || !now || realpathSync(now) !== root) throw new Error('The active vault changed')
      const moved = await face.call(AMADEUS_IPC.trashIfSame, [items], 'host:market-content')
      return Array.isArray(moved) ? items.map((_, i) => moved[i] === true) : items.map(() => false)
    },
    kind: marketItemKind,
    download: (itemId, report, version) => downloadMarketPackage(itemId, report, version),
    ledgerFile: join(forsionHomeDir(), '.market-content', 'installs.json'),
    addonsOn: pluginAddonsEnabled,
    failAt: () => (app.isPackaged ? 0 : Number(process.env.FORSION_TEST_CONTENT_FAIL_AT) || 0),
    log: (line) => { if (!app.isPackaged) console.log(line) },
  })

  ipcMain.handle('market:updateStatus', (e) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return marketPluginUpdater.snapshot()
  })
  ipcMain.handle('market:setAutoUpdate', async (e, id: string, on: boolean) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    const state = await marketPluginUpdater.setAutoUpdate(id, on)
    if (on) void marketPluginUpdater.check().catch((err) => console.warn('[market-updates]', err))
    return state
  })
  // 插件拓展第 2 期第 3 步(换版前先查):暂存包的清单 / 更新说明只读交给渲染层(只认这个商店条目暂存的那一个包,不收路径);
  // 「有拓展对不上时先别更新」的开关、主窗算好的「这个暂存版本先别换」、用户点的「仍然更新」都落在 state.json 的那一项上。
  ipcMain.handle('market:stagedPlugin', async (e, id: unknown) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return typeof id === 'string' ? marketPluginUpdater.stagedPlugin(id) : null
  })
  ipcMain.handle('market:setHoldOnAddonMismatch', async (e, id: string, on: boolean) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return marketPluginUpdater.setHoldOnAddonMismatch(id, on)
  })
  ipcMain.handle('market:setAddonHold', async (e, id: string, hold: unknown) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return marketPluginUpdater.setAddonHold(id, hold)
  })
  ipcMain.handle('market:updateAnyway', async (e, id: string, version: string) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    return marketPluginUpdater.updateAnyway(id, version)
  })
  ipcMain.handle('market:setAutoUpdateAll', async (e, on: boolean) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    const state = await marketPluginUpdater.setAutoUpdateAll(on)
    if (on) void marketPluginUpdater.check().catch((err) => console.warn('[market-updates]', err))
    return state
  })
  // 回退到本机留着的旧版本(.plugin-versions):换目录,不联网。商店插件随之固定在这一版。
  // 返回值与 market:install 同形(type / slug / Forsion 插件的装载 id),渲染层走同一条装后重载。
  ipcMain.handle('market:rollback', async (e, type: string, slug: string, version: string, market?: { id?: unknown; name?: unknown }) => marketPluginUpdater.exclusive(async () => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    // 商店页知道这一项的商店 ID:还没被目录认领的也先登记上,回退后的固定才落得了盘。
    const identity = market && typeof market.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(market.id) ? { id: market.id, name: typeof market.name === 'string' ? market.name.slice(0, 200) : undefined } : undefined
    const r = await pluginFolderLock(`${MARKET_SUBDIR[type]}/${slug}`, () => marketPluginUpdater.rollback(type, slug, version, identity))
    const dest = marketItemDir(tanguHomeDir(), r.type, r.slug)!
    const pluginId = r.type === 'amadeus-plugin'
      ? effectivePluginId(r.slug, await readFile(join(dest, 'manifest.json'), 'utf8').then((s) => JSON.parse(s)?.id, () => undefined))
      : null
    return { ...r, path: dest, ...(pluginId ? { id: pluginId } : {}) }
  }))
  ipcMain.handle('market:checkUpdates', async (e) => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    await marketPluginUpdater.check()
    await checkSourceSkills()
  })
  if (PRODUCT.market) setTimeout(() => {
    void marketPluginUpdater.check().catch((e) => console.warn('[market-updates]', e)).then(checkSourceSkills)
    setInterval(() => void marketPluginUpdater.check().catch((e) => console.warn('[market-updates]', e)).then(checkSourceSkills), 6 * 3600_000).unref()
  }, 60_000).unref()

  ipcMain.handle('market:installed', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    // 每个已装项带版本号(读其 manifest),供市场「可更新」检查;插件另带装载 id(目录名可 ≠ id),供「打开设置」直达。
    const out: Record<string, Array<{ slug: string; version: string | null; id?: string }>> = { skill: [], agent: [], plugin: [], space: [], theme: [], 'amadeus-plugin': [] }
    // 来源装的技能:版本以出处记录为准(收录的技能 SKILL.md 里多半没有版本,或写的是上游自己的号),「可更新」才比得对。
    const sourceSkills = new Map((await storeSources?.installs().catch(() => []) ?? []).filter((r) => r.type === 'skill').map((r) => [r.slug, r.version]))
    for (const [type, sub] of Object.entries(MARKET_SUBDIR)) {
      try {
        const base = join(tanguHomeDir(), sub)
        const ents = await readdir(base, { withFileTypes: true })
        out[type] = await Promise.all(
          ents.filter((e) => e.isDirectory()).map(async (e) => {
            const id = await readInstalledPluginId(type, join(base, e.name))
            const recorded = type === 'skill' ? sourceSkills.get(e.name) : undefined
            return { slug: e.name, version: recorded ?? await readInstalledVersion(type, join(base, e.name)), ...(id ? { id } : {}) }
          }),
        )
      } catch {
        /* 目录不存在 = 空 */
      }
    }
    return out
  })

  // 卸载市场项:删掉安装目录。**只删 MARKET_SUBDIR 白名单里的目录**(marketItemDir 校验 type+slug,
  // 拒绝即 null) —— 目录不存在直接报错而不是静默成功,否则用户会以为卸载了、其实装在别处。
  // ⚠️ 插件家族:同 slug 可能因历史误标同时躺在引擎位与 Forsion 位。这里**只删调用方指明的那一个**,
  //    渲染层按 installedInfo 算出的 realType 传值;不做跨目录清扫(那是 market:install 的职责,它有身份守卫)。
  ipcMain.handle('market:uninstall', async (e, type: string, slug: string) => marketPluginUpdater.exclusive(async () => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    const dir = marketItemDir(tanguHomeDir(), type, slug)
    if (!dir) throw new Error('非法的卸载目标')
    if (!existsSync(dir)) throw new Error('该项不在已安装目录中')
    // Space 带回配方 id(目录名可 ≠ id):各窗 ribbon 按它撤 —— loadUserSpaces 只增不撤用户 Space,删除一律走 space-removed。
    const spaceId = type === 'space' && /^market-[0-9a-f-]{36}$/.test(slug) ? slug : type === 'space' ? await readFile(join(dir, 'space.json'), 'utf8').then((s) => JSON.parse(s)?.id, () => undefined) : undefined
    await pluginFolderLock(`${MARKET_SUBDIR[type]}/${slug}`, () => rm(dir, { recursive: true, force: true }))
    // 来源技能自动更新留在旁边的上一版 / 中断残留(.skill-stage-<slug>.*)一起删
    if (type === 'skill') for (const n of await readdir(dirname(dir)).catch(() => [] as string[])) if (isSkillStageOf(n, slug)) await rm(join(dirname(dir), n), { recursive: true, force: true }).catch(() => {})
    await marketPluginUpdater.forget(type, slug)
    await storeSources?.forget(type, slug).catch(() => {})
    // 安装记录随目录一起清(之后重装可能是另一个包);清不掉也无妨:重装时记录对不上会报「换了包」,再卸一次即可
    if (type === 'amadeus-plugin') await removePluginInstallRecord(tanguHomeDir(), slug).catch(() => {})
    return { ok: true, path: dir, type, ...(typeof spaceId === 'string' && spaceId ? { id: spaceId } : {}) }
  }))

  // ── 用户自定义 Space:~/.tangu/spaces/<slug>/space.json(纯数据布局配方;market type='space' 装到同目录)──
  // 另汇入 Forsion 插件捆绑包内嵌的 Space(plugins/<id>/spaces/<slug>/space.json,带 plugin=manifest id):
  // 用户目录条目在前(同 spec id 先到先得,用户版本胜);渲染层按插件启停显隐、不提供单独删除。
  let automaticSpaceRecipes = new Map<string, Set<string>>()
  ipcMain.handle('spaces:list', async (e, disabledPluginIds?: unknown) => {
    const recipes = await readSpacesList({ dev: true })
    if (e.sender === mainWindow?.webContents && isTrustedSender(e)) {
      const disabled = new Set(Array.isArray(disabledPluginIds) ? disabledPluginIds : [])
      const optedIn = new Map<string, Set<string>>()
      for (const { plugin, json } of recipes) {
        if (!plugin || disabled.has(plugin)) continue
        try {
          const recipe = JSON.parse(json)
          if (recipe?.autoDesktopShortcut !== true || !isSpaceId(recipe.id)) continue
          const owners = optedIn.get(recipe.id) ?? new Set()
          owners.add(plugin)
          optedIn.set(recipe.id, owners)
        } catch { /* invalid recipe */ }
      }
      automaticSpaceRecipes = optedIn
    }
    return recipes
  })
  ipcMain.handle('spaces:save', async (_e, slug: string, json: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!isSafeSlug(slug)) throw new Error('invalid-space-id') // 原因码,渲染层 ipcErrorText 译
    JSON.parse(json) // 落盘前校验合法 JSON,防写入损坏配方
    const dir = join(tanguHomeDir(), 'spaces', slug)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'space.json'), json, 'utf8')
    return { ok: true }
  })
  // Ribbon 删除恢复只查用户目录。读取失败不能按删除成功处理。
  ipcMain.handle('spaces:user-exists', async (_e, slug: string) => {
    if (!isSafeSlug(slug)) throw new Error('invalid-space-id')
    try {
      await lstat(join(tanguHomeDir(), 'spaces', slug))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  })
  ipcMain.handle('spaces:delete', async (_e, slug: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    if (!isSafeSlug(slug)) throw new Error('invalid-space-id') // 原因码,渲染层 ipcErrorText 译
    await rm(join(tanguHomeDir(), 'spaces', slug), { recursive: true, force: true })
    return { ok: true }
  })

  // ── 后端插件卸载:只动 ~/.tangu/plugins(用户目录);<pkg>/plugins 首方插件结构性安全(不在这里,删不到)。
  // manifest id 可能 ≠ 目录名,须读 manifest 映射。设置清理走后端 DELETE /agent/plugins/:id,重启由前端触发。
  ipcMain.handle('plugins:userInstalled', () => readUserPluginDirs(join(tanguDataDir(), 'plugins')))
  // movedSlug:新版引擎(DELETE ?trash=1)已经把文件夹挪进回收站,这里只撤商店的安装记录。文件夹还在(引擎不在 / 旧引擎)
  // 也不硬删 —— 确认框说的是进回收站,由主进程挪(restorer=desktop,恢复后需重扫引擎插件)。
  ipcMain.handle('plugins:uninstall', async (_e, id: string, movedSlug?: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    return marketPluginUpdater.exclusive(async () => {
      if (!isSafeSlug(id)) throw new Error('invalid-plugin-id') // 原因码,渲染层 ipcErrorText 译
      const hit = (await readUserPluginDirs(join(tanguDataDir(), 'plugins'))).find((p) => p.id === id)
      if (!hit) {
        if (typeof movedSlug === 'string' && isSafeSlug(movedSlug)) { await marketPluginUpdater.forget('plugin', movedSlug); await storeSources?.forget('plugin', movedSlug).catch(() => {}); return { ok: true } }
        throw new Error('not-user-plugin') // 内置/首方插件不可卸载
      }
      await marketPluginUpdater.forget('plugin', hit.slug)
      await storeSources?.forget('plugin', hit.slug).catch(() => {})
      await moveToDesktopTrash({ ref: id, name: id, paths: [{ path: join(tanguDataDir(), 'plugins', hit.slug), role: 'files' }], extra: { engine: true } })
      return { ok: true }
    })
  })
  // 卸载走确认框(Agent / 技能 / Forsion 插件进回收站)之后,撤掉商店的安装记录,别让更新器去更新一个已经不在的目录。
  ipcMain.handle('market:forget', async (e, type: string, slug: string) => marketPluginUpdater.exclusive(async () => {
    if (!isTrustedSender(e)) throw new Error('Untrusted sender')
    if (!marketItemDir(tanguHomeDir(), type, slug)) throw new Error('invalid-plugin-id') // 原因码,渲染层 ipcErrorText 译
    await marketPluginUpdater.forget(type, slug)
    await storeSources?.forget(type, slug).catch(() => {})
    return { ok: true }
  }))

  // ── 商店来源(第三方目录;规则见 shared/storeSources.ts、electron/storeSources.ts)──
  // 读目录会出站到第三方地址,读和写一律只认本应用的窗口。
  const trusted = (e: Electron.IpcMainInvokeEvent) => { if (!isTrustedSender(e)) throw new Error('Untrusted sender') }
  const sourceLocale = (l: unknown) => (l === 'zh' || l === 'en' ? l : mainLocale())
  // 来源表变了就告诉每个窗口(商店住在独立浮窗,插件开关在主窗)。
  const sourcesChanged = <T>(v: T): T => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('marketSources:changed'); return v }
  ipcMain.handle('marketSources:list', (e, locale?: string) => { trusted(e); return storeSources!.list(sourceLocale(locale)) })
  ipcMain.handle('marketSources:probe', (e, input: string, locale?: string) => { trusted(e); return storeSources!.probe(input, sourceLocale(locale)) })
  ipcMain.handle('marketSources:add', async (e, input: string, locale?: string) => { trusted(e); return sourcesChanged(await storeSources!.add(input, sourceLocale(locale))) })
  ipcMain.handle('marketSources:remove', async (e, id: string) => { trusted(e); return sourcesChanged(await storeSources!.remove(id)) })
  ipcMain.handle('marketSources:setDisabled', async (e, id: string, on: boolean) => {
    trusted(e)
    const r = sourcesChanged(await storeSources!.setDisabled(id, on === true))
    // 内置来源开关决定 Tangu 搜不搜得到收录技能(引擎启动时读):空闲时重启引擎生效,有任务在跑就等它跑完
    if (id === BUILTIN_SKILLS_SH.id) {
      const cfg = await loadConfig()
      if (cfg.mode === 'managed' || cfg.unitHostEnabled) void ensureBackend('engine_restart', { defer: true }) // 「允许其他设备连接」开着时本机引擎也常驻
    }
    return r
  })
  ipcMain.handle('marketSources:trust', async (e, id: string) => { trusted(e); return sourcesChanged(await storeSources!.trust(id)) })
  // Only the main window has the full plugin inventory; any other window would report a partial (or empty) list.
  ipcMain.handle('marketSources:setDeclared', async (e, list: unknown) => {
    trusted(e)
    if (!mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) throw new Error('Untrusted sender')
    if (await storeSources!.setDeclared(list)) sourcesChanged(undefined)
  })
  ipcMain.handle('marketSources:searchSkillsSh', async (e, query: string) => {
    trusted(e)
    if (!await storeSources!.collectedOn() || typeof query !== 'string' || query.length > 200) return []
    const r = await fetch(`${await marketBase()}/api/market/skills-sh?q=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(15000) })
    if (!r.ok) throw new Error(`skills.sh: HTTP ${r.status}`)
    return skillsShHits((await r.json()).items)
  })
  ipcMain.handle('marketSources:skillsShSummaries', async (e, hits: unknown) => {
    trusted(e)
    if (!await storeSources!.collectedOn()) return []
    const items = skillsShHits(hits).slice(0, 6).map(({ repo, skill }) => ({ repo, skill }))
    if (!items.length) return []
    const params = new URLSearchParams()
    for (const { repo, skill } of items) params.append('item', `${repo}/${skill}`)
    const response = await fetch(`${await marketBase()}/api/market/skills-sh/summaries?${params}`, { signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw new Error('skills.sh summaries unavailable')
    const result: unknown = (await response.json()).items
    return Array.isArray(result) ? result.flatMap(row => typeof row?.summary === 'string' && typeof row.repo === 'string' && typeof row.skill === 'string'
      ? [{ repo: row.repo, skill: row.skill, summary: row.summary.slice(0, 600) }] : []) : []
  })
  ipcMain.handle('marketSources:previewSkillsSh', async (e, repo: string, skill: string) => {
    trusted(e)
    const ref = skillsShRef('skills.sh/' + repo + '/' + skill)
    if (!ref || !await storeSources!.collectedOn()) throw new Error('resolve: source-removed')
    const params = new URLSearchParams(ref)
    const response = await fetch(`${await marketBase()}/api/market/skills-sh/preview?${params}`, { signal: AbortSignal.timeout(10000) })
    if (response.status === 404) return null
    if (!response.ok) throw new Error('skills.sh preview unavailable')
    const { summary, readme, excerpt } = await response.json()
    return { excerpt: excerpt === true, summary: typeof summary === 'string' ? summary.slice(0, 600) : '', readme: typeof readme === 'string' ? readme.slice(0, 60000) : '' }
  })
  ipcMain.handle('marketSources:resolveSkillsSh', async (e, repo: string, skill: string) => {
    trusted(e)
    if (!await storeSources!.collectedOn() || !skillsShRef('skills.sh/' + repo + '/' + skill)) throw new Error('resolve: source-removed')
    const r = await fetch(`${await marketBase()}/api/market/skills-sh/resolve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repo, skill }), signal: AbortSignal.timeout(65000),
    })
    if (!r.ok) throw new Error(`skills.sh: ${(await r.json().catch(() => null))?.detail || r.status}`)
    const { id } = await r.json()
    if (typeof id !== 'string' || !/^src_25aae625_[a-z0-9-]{1,48}$/.test(id)) throw new Error('resolve: source-item-removed')
    return storeSources!.detail(id, mainLocale())
  })
  ipcMain.handle('marketSources:catalog', (e, id: string, opts?: { refresh?: boolean; locale?: string }) => { trusted(e); return storeSources!.catalog(id, { refresh: opts?.refresh === true, locale: sourceLocale(opts?.locale) }) })
  ipcMain.handle('marketSources:installs', (e, locale?: string) => { trusted(e); return storeSources!.installs(sourceLocale(locale)) })
  // 一张来源卡片(读缓存的目录,不问服务器详情):对话卡片据此知道前置、脚本数与审计。
  ipcMain.handle('marketSources:item', (e, cardId: string, locale?: string) => { trusted(e); if (!isSourceCardId(cardId)) throw new Error('resolve: source-item-removed'); return storeSources!.item(cardId, sourceLocale(locale)) })

  // 桌面与 tangu login <provider> 共用登录实现。~/.tangu 可能是独立的 CLI 目录，
  // 因此桌面登录和状态查询都显式使用托管引擎的共享目录。
  const providerCredentialFile = () => join(forsionHomeDir(), 'provider-auth.json')
  const providerOAuthModule = async (): Promise<any> => {
    // dev 后端从 ~/.forsion-dev/tangu 起，但 Electron 主进程本身不经 BackendManager.spawn，
    // 因此须在动态导入前补同一 TANGU_HOME；否则 OAuth 会静默写到正式 ~/.forsion，dev 引擎永远读不到。
    // 此处在启动迁移之后才绑定，避免把 dev 迁移路径误判成用户手动重定向。
    bindDevTanguHome()
    const entry = BackendManager.resolveEntry()
    if (!entry) throw new Error('找不到 tangu-server dist(dev 下请先在包根 npm run build)')
    const distRoot = dirname(dirname(entry)) // …/dist/standalone/main.js → …/dist
    return import(pathToFileURL(join(distRoot, 'llm', 'providerOAuth.js')).href)
  }

  ipcMain.handle('auth:providers', async (e) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    try {
      const m = await providerOAuthModule()
      const ids: string[] = Object.keys(m.OAUTH_PROVIDERS || {})
      const logged = new Set<string>()
      try {
        const raw = JSON.parse(await readFile(providerCredentialFile(), 'utf8'))
        for (const k of Object.keys(raw || {})) logged.add(k)
      } catch { /* 未登录过 */ }
      return ids.map((id) => ({ id, loggedIn: logged.has(id) }))
    } catch {
      return []
    }
  })

  ipcMain.handle('auth:providerLogin', async (_e, id: string) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const m = await providerOAuthModule()
    const p = m.OAUTH_PROVIDERS?.[id]
    if (!p) throw new Error(`未知 provider: ${id}`)
    // 匿名遥测:订阅登录成没成(只数次数,哪个渠道、报错原文都不报)
    await m.providerOAuthLogin(p, {
      credentialFile: providerCredentialFile(),
      locale: mainLocale(),
      // 浏览器能通过系统代理完成授权时，Codex 换令牌也要走同一网络配置。
      request: id === 'codex' ? (url: string, init: RequestInit) => net.fetch(url, { ...init, credentials: 'omit' }) : undefined,
    }).catch((err: unknown) => { telemetry.count('providerLoginFail'); throw err })
    telemetry.count('providerLoginOk')
    const stored = await loadConfig()
    // await(不是 void):provider 只在引擎启动时装载一次,IPC 必须等重启完成才返回,
    // 否则渲染层拿到 ok 就去拉模型目录 —— 打的还是正在被杀的旧端口。
    // 不延后:渲染层等这次重启做完就去拉模型目录(延后 = 拉到的还是旧引擎、没有这个 provider)
    if (stored.mode === 'managed') await ensureBackend('engine_restart') // 重启让后端加载该 provider
    return { ok: true, id }
  })

  backend.onStatus((st) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('backend:status', st)
    }
    remoteSafety.engineStatusChanged() // P1-K2:重连活动流;有没送到的急停 / 解锁就补
    unitHub?.engineChanged() // P1-K7a:引擎起停 / 崩溃 → 名册的 caps.engine
    // 引擎刚就绪:补一次本机项目根种子。开机时设备互联常比引擎先起,那一次 ensureSeeded 拿不到引擎就返回了;
    // 不补的话 caps 一直报「在启动」,要等第一条远端请求经 seedGatedEngine 才顺手种(0.6 Codex 评审 P2 的 e2e 钉出来的)。
    if (st.state === 'ready' && unitWeb) void unitSessionRootsSource().ensureSeeded().then(() => unitHub?.engineChanged())
  })

  // ~/.forsion/auth.json 是登录态唯一真源(桌面与 CLI `tangu login` 共写)。watch 它:任何来源的凭证
  // 变化(终端 tangu login / logout、手工改文件)也走与桌面登录同一条传播链——广播渲染层 + managed
  // 后端带新 token 重启(token 经 env 快照注入,重启是唯一传播手段)+ 踢 Amadeus 云同步(accountCore.ts)。
  // 桌面自己的登录/登出(Extend 的 auth:* 通道经 accountCommit / accountClear)已先行处理并更新去重快照,watcher 比对相同即跳过,不会二次重启。
  try {
    mkdirSync(forsionHomeDir(), { recursive: true })
    fsWatch(forsionHomeDir(), (_ev, fname) => { if (!fname || fname === "auth.json") accountCore.onAuthFileMaybeChanged() })
  } catch (e) {
    console.error("[auth] auth.json watcher 注册失败(外部登录变化需重启 App 才生效):", e)
  }

  // ── 多窗口 IPC:独立窗 + mini 卡片 + floating 面板 ──
  // Absolute displacement from mouse-down avoids cumulative drift as the frame moves.
  const dragOrigins = new WeakMap<BrowserWindow, number[]>()
  const ozone = app.commandLine.getSwitchValue('ozone-platform')
  const wayland = process.platform === 'linux' && ozone !== 'x11' &&
    (ozone === 'wayland' || process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)
  ipcMain.on('window:beginBlankDrag', e => {
    const win = !wayland && isTrustedSender(e) && e.senderFrame === e.sender.mainFrame
      ? dockviewWindows().find(w => w.webContents === e.sender) : undefined
    const allowed = !!win && win.isFocused() && !win.isFullScreen() && !win.isMaximized()
    if (allowed) dragOrigins.set(win, win.getPosition())
    e.returnValue = allowed
  })
  ipcMain.on('window:blankDrag', (e, phase: unknown, dx: unknown, dy: unknown) => {
    if (!isTrustedSender(e) || e.senderFrame !== e.sender.mainFrame) return
    const win = dockviewWindows().find(w => w.webContents === e.sender)
    if (!win) return
    if (phase === 'end' || !win.isFocused() || win.isFullScreen() || win.isMaximized()) {
      dragOrigins.delete(win)
      return
    }
    const origin = dragOrigins.get(win)
    if (phase !== 'move' || !origin || typeof dx !== 'number' || typeof dy !== 'number' ||
        !Number.isFinite(dx) || !Number.isFinite(dy)) return
    win.setPosition(origin[0] + Math.round(dx), origin[1] + Math.round(dy), false)
  })
  ipcMain.on('window:cursorScreenPoint', (e) => {
    const point = isTrustedSender(e) ? screen.getCursorScreenPoint() : { x: 0, y: 0 }
    e.returnValue = { screenX: point.x, screenY: point.y }
  })
  // Only the main editor can recover another window's draft. A window awaiting restore still owns its edits.
  ipcMain.on('window:canClaimDraft', (e, owner: { kind?: unknown; id?: unknown; at?: unknown } | null) => {
    if (!isTrustedAppSender(e) || !owner) { e.returnValue = false; return }
    const { kind, id, at } = owner
    if (kind === 'legacy') {
      // Before the window split a detached editor shared its leaf key with the main window.
      // Never offer another window's draft from this run as an upgrade recovery.
      e.returnValue = typeof at === 'number' && at > 0 && at < draftSessionStart &&
        ([...detachedWindows.values(), ...miniWindows()].some(w => !w.isDestroyed() && w.webContents === e.sender) ||
          [...floatingWindows].some(([key, w]) => !!floatingTargets.get(key)?.view && !w.isDestroyed() && w.webContents === e.sender))
      return
    }
    if (mainWindow?.webContents !== e.sender || typeof id !== 'string' || !id || id.length > 256 || id.includes('\0')) {
      e.returnValue = false
      return
    }
    e.returnValue = (kind === 'detached' && detachedStateLoaded && !detachedWindows.has(id) && !persistedDetached.some(w => w.id === id)) ||
      (kind === 'mini' && miniSessionRestored && miniSessionFile?.readable() === true && !liveMinis().some(m => m.draftId === id)) ||
      (kind === 'floating' && !floatingWindows.has(id))
  })
  ipcMain.handle('window:detachedReady', (_e, id: string) => {
    if (!isTrustedAppSender(_e) || detachedWindows.get(String(id))?.webContents !== _e.sender) return []
    const v = pendingDetachedViews.get(String(id)) || []
    pendingDetachedViews.delete(String(id))
    return v
  })
  ipcMain.handle('window:openDetached', (_e, views: ViewDesc[], at?: { screenX: number; screenY: number }, opts?: { space?: unknown }) => {
    if (!isTrustedAppSender(_e)) throw new Error('forbidden')
    const list = Array.isArray(views) ? views.filter((v) => v && typeof v.type === 'string') : []
    // 整个 Space 开窗(Ribbon 的右键 / ⌘·Ctrl 点击 / 拖出):不带初始视图,窗口自己进那个 Space
    const space = typeof opts?.space === 'string' && SPACE_ID.test(opts.space) ? opts.space : undefined
    const at2 = at && Number.isFinite(at.screenX) && Number.isFinite(at.screenY) ? at : undefined
    const bounds = at2 ? { x: Math.round(at2.screenX), y: Math.round(at2.screenY), width: space ? 1100 : 900, height: space ? 760 : 680 } : undefined
    return { id: createDetachedWindow(space ? { space, bounds } : { views: list, bounds }) }
  })
  // Space「添加到桌面」(Ribbon 右键)。渲染层给:Space id、显示名、名字洗空时的本地化兜底名、画好的 1024px PNG 图标(可无)。
  ipcMain.handle('spaces:addToDesktop', async (e, raw: unknown) => {
    if (!isTrustedSender(e)) return { ok: false, code: 'error', detail: 'untrusted sender' }
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (!isSpaceId(input.id)) return { ok: false, code: 'not_found' }
    const { id, plugin } = input
    const stillCurrent = typeof plugin === 'string' ? () =>
      !SANDBOX && isTrustedSender(e) && e.sender === mainWindow?.webContents &&
      automaticSpaceRecipes.get(id)?.has(plugin) === true : undefined
    if (stillCurrent && !stillCurrent()) return { ok: false, code: 'not_found' }
    const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
    const iconPng = shortcutIconSource(input.iconPng)
    const result = await createSpaceShortcut({ id: input.id, name: text(input.name, 200) }, {
      isPackaged: app.isPackaged, desktopDir: app.getPath('desktop'), execPath: process.execPath,
      appImage: process.env.APPIMAGE, fallbackName: text(input.fallbackName, 200),
      iconDir: spaceShortcutDir(), iconPng, automatic: !!stillCurrent, stillCurrent, macLauncher: nativeSpaceLauncher,
      readShortcutArgs: process.platform === 'win32' ? (p) => shell.readShortcutLink(p).args : undefined,
      writeShortcutLink: process.platform === 'win32' ? (p, o) => shell.writeShortcutLink(p, 'create', o) : undefined,
    })
    // 这个 Space 的窗此刻开着的话,当场换上任务栏身份(Windows)。
    const live = detachedWindows.get(`sp_${input.id}`)
    if (result.ok && live && !live.isDestroyed()) {
      if (process.platform === 'win32') applySpaceTaskbarIdentity(live, input.id)
      showSpaceDockIcon(input.id)
    }
    return result
  })
  // 设备「添加到桌面」(账号面板 Unit 段的右键)。渲染层只给:设备 id、名字洗空时的本地化兜底名、画好的图标;
  // id 过正则且必须在此刻读到的名册里,**名字取名册的**(unitShortcut.resolveUnitShortcutTarget)。快捷方式里只有 id。
  // 设备的 Unit 窗:账号面板 Unit 段的「在新窗口打开」(只主窗)。一台设备一扇,再开 = 叫到前面;离线 / 不在名册由窗里自己画。
  // 共享过来的 Unit 在面板里没有开窗入口;万一拿它的 id 开了,窗里只按自己名下的名册核 → 画「不在当前账号名下」、不挂页面(e2e:unitwindow SH9 钉着)。
  ipcMain.handle('units:openWindow', (e, raw: unknown): { ok: boolean } => {
    if (!isTrustedSender(e) || e.sender !== mainWindow?.webContents || !isUnitId(raw)) return { ok: false }
    createDetachedWindow({ unit: raw })
    return { ok: true }
  })
  // Unit 窗里的「打开 Forsion」(没登录 / 设备不在名下):把主窗叫出来,不带参数。
  ipcMain.on('units:showMain', (e) => { if (isTrustedSender(e)) showMainWindow() })
  // 设备页 webview 的绑定(unitAuthScope.ts):渲染层先挂一张空白 webview,报上它的 webContentsId 和要看的设备 id;
  // 主进程核发起方(主窗,或这台设备自己的 Unit 窗)、核 webview 确实挂在发起方下面且在设备页分区里、
  // id 过正则且在此刻读到的名册里 —— 都过了才绑,之后这张 webview 只有这台设备自己的路径会被补登录头。
  ipcMain.handle('units:bindFrame', async (e, raw: unknown) => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const unitId = input.unitId
    const wcId = typeof input.webContentsId === 'number' && Number.isSafeInteger(input.webContentsId) ? input.webContentsId : -1
    const guest = wcId >= 0 ? webContents.fromId(wcId) : undefined
    const owner = typeof unitId === 'string' ? detachedWindows.get(`un_${unitId}`) : undefined
    const fromMain = !!mainWindow && e.sender === mainWindow.webContents
    const fromOwner = fromMain || (!!owner && !owner.isDestroyed() && e.sender === owner.webContents)
    const guestOk = (): boolean => !!guest && !guest.isDestroyed() && guest.getType() === 'webview'
      && guest.hostWebContents === e.sender && guest.session === session.fromPartition(BROWSER_PARTITION)
    return handleUnitFrameBind(unitId, {
      generation: () => unitFrames.generation(),
      trusted: isTrustedSender(e) && fromOwner && guestOk(),
      fromMain,
      guestAlive: guestOk,
      accountKey: unitAccountKey,
      cloudBase: () => unitCloudBase,
      readRoster: () => readUnitRosterWithShared(e),
      ...(unitsDirectoryHandler ? { readCloudUnits: async () => cloudUnitsFromDirectory(await unitsDirectoryHandler!(e)) } : {}),
      bind: (b) => {
        const g = guest!
        if (!unitFrames.get(g.id)) g.once('destroyed', () => unitFrames.unbind(g.id))
        unitFrames.bind(g.id, b)
      },
    })
  })
  // 自己的云端 Unit 的网页留在后台:渲染层确认那边没任务在跑才来标,回来就取消。只认发起方自己挂着的那张 webview。
  ipcMain.handle('units:pageBackground', (e, raw: unknown): boolean => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const wcId = typeof input.webContentsId === 'number' && Number.isSafeInteger(input.webContentsId) ? input.webContentsId : -1
    const guest = wcId >= 0 ? webContents.fromId(wcId) : undefined
    if (!isTrustedSender(e) || !guest || guest.isDestroyed() || guest.hostWebContents !== e.sender) return false
    return unitFrames.setBackground(wcId, input.background === true)
  })
  ipcMain.handle('units:addToDesktop', async (e, raw: unknown): Promise<UnitShortcutResult> => {
    const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const result = await handleUnitAddToDesktop(raw, {
      trusted: isTrustedSender(e) && e.sender === mainWindow?.webContents,
      // 账号身份(同 forsionAccountId);令牌不是 JWT 形状解不出用户时,退回按令牌本身认(登出 = 没令牌 = null)
      accountKey: () => {
        const c = loadTanguCreds()
        const token = c.token || ''
        return forsionAccountId(c.cloudUrl || '', token) ?? (token ? `token:${createHash('sha256').update(token).digest('hex')}` : null)
      },
      readRoster: () => readUnitRoster(e),
      create: (unit, stillCurrent) => createWindowShortcut(UNIT_SHORTCUT, { id: unit.id, name: unit.name }, {
        isPackaged: app.isPackaged, desktopDir: app.getPath('desktop'), execPath: process.execPath,
        appImage: process.env.APPIMAGE, fallbackName: typeof input.fallbackName === 'string' ? input.fallbackName.slice(0, 200) : '',
        iconDir: unitShortcutDir(), iconPng: shortcutIconSource(input.iconPng), stillCurrent,
        writeShortcutLink: process.platform === 'win32' ? (p, o) => shell.writeShortcutLink(p, 'create', o) : undefined,
      }),
    })
    const id = typeof input.id === 'string' ? input.id : ''
    const live = result.ok ? detachedWindows.get(`un_${id}`) : undefined
    if (live && !live.isDestroyed() && process.platform === 'win32') applyShortcutTaskbarIdentity(live, UNIT_SHORTCUT, id)
    return result
  })
  // invoke:结果交回调用方(满了由它提示用户,不静默失败)。
  ipcMain.handle('window:openMini', (e, raw: unknown): MiniOpenResult | undefined => {
    if (!isTrustedSender(e)) return undefined
    const r = openMiniWindow(normalizeMiniOpenOptions(raw))
    // 主窗和 Mini 自己会提示(通知 / 卡片里);独立窗、浮动面板里没有通知宿主,由这里用系统通知说
    if (!r.ok && e.sender !== mainWindow?.webContents && !miniBySender(e.sender)) notifyMiniLimit(r.limit)
    return r
  })
  // 渲染层报这扇 Mini 现在显示的是哪个实体(窗里换了 Space / 会话):改写实体键,之后再开同一个就叫出这扇。
  // Space 目标更新实体键；直开视图只更新同类型视图的当前参数，不能改换身份。语音通话不参与恢复。
  ipcMain.on('window:miniEntity', (e, raw: unknown) => {
    const m = isTrustedSender(e) ? miniBySender(e.sender) : undefined
    const target = normalizeMiniOpenOptions(raw)
    if (!m || !target || m.key === VOICE_CALL_VIEW) return
    // 报的是哪一代目标之后的样子:不是当前这一代(新目标刚发出、渲染层还没应用)就不认
    const gen = (raw as { gen?: unknown }).gen
    if (m.target && gen !== m.gen) return
    if (m.target?.view) {
      if (target.view?.type !== m.target.view.type) return
      m.target = { ...m.target, params: target.params, view: { ...m.target.view, params: target.view.params } }
      return
    }
    if (target.view || m.key.startsWith('view:')) return
    // 还在同一个 Space 里:打开时带的显式 key 留着(渲染层不知道它)
    const keep = m.target && !m.target.view && m.target.spaceId === target.spaceId ? m.target.key : undefined
    const entity: MiniOpenOptions = { spaceId: target.spaceId, sessionId: target.sessionId, params: target.params, ...(keep ? { key: keep } : {}) }
    const key = miniEntityKey(entity)
    if (key === m.key) { m.target = { ...m.target, ...entity }; return }
    m.key = key
    m.target = entity // 页面重载(崩溃自愈)回到现在显示的,而不是最初打开的那个
    // 换到一个从没单独开过的 Space,它又说了要多高:照它的高度来(和直接打开它一样)。记过大小的不动。
    if (target.height && !miniLayouts.has(key) && !m.dock && !m.resizeFrom) {
      const b = miniBounds(m), wa = screen.getDisplayMatching(b).workArea, height = Math.min(target.height, wa.height - 48)
      setMiniBounds(m, { ...b, height, y: Math.max(wa.y, Math.min(b.y, wa.y + wa.height - height - 24)) })
    }
  })
  // 插件桌面小窗(只认主窗那份插件实例;pluginDesktopWindows 里逐条核 sender 是主窗)
  ipcMain.handle(DESKTOP_WINDOW_CHANNELS.prepare, (e, raw: unknown) => (isTrustedSender(e) ? desktopWindows().prepare(e.sender, raw) : { ok: false, reason: 'unavailable' }))
  ipcMain.on(DESKTOP_WINDOW_CHANNELS.setBounds, (e, id: unknown, rect: unknown) => { if (isTrustedSender(e)) desktopWindows().setBounds(e.sender, id, rect) })
  ipcMain.on(DESKTOP_WINDOW_CHANNELS.passThrough, (e, id: unknown, ignore: unknown) => { if (isTrustedSender(e)) desktopWindows().passThrough(e.sender, id, ignore) })
  ipcMain.handle(DESKTOP_WINDOW_CHANNELS.captureCursor, (e, id: unknown, point: unknown) =>
    isTrustedSender(e) && desktopWindows().captureCursor(e.sender, id, point))
  ipcMain.on(DESKTOP_WINDOW_CHANNELS.released, (e, id: unknown) => { if (isTrustedSender(e)) desktopWindows().released(e.sender, id) })
  ipcMain.on(DESKTOP_WINDOW_CHANNELS.close, (e, id: unknown) => {
    if (isTrustedSender(e) && e.sender === mainWindow?.webContents && typeof id === 'string') desktopWindows().close(id)
  })
  ipcMain.on(DESKTOP_WINDOW_CHANNELS.closePlugin, (e, pluginId: unknown) => {
    if (isTrustedSender(e) && e.sender === mainWindow?.webContents && typeof pluginId === 'string') desktopWindows().closePlugin(pluginId)
  })
  ipcMain.handle(DESKTOP_WINDOW_CHANNELS.screens, (e) => (isTrustedSender(e) ? screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor })) : []))
  // 设置 → 插件详情:读 / 收回授权(哪扇窗口都能读;收回 = 关掉它所有的小窗、下次再问)
  ipcMain.handle(DESKTOP_WINDOW_CHANNELS.grant, (e, pluginId: unknown) => (isTrustedSender(e) && typeof pluginId === 'string' ? desktopWindows().grantOf(pluginId) : null))
  ipcMain.handle(DESKTOP_WINDOW_CHANNELS.revoke, (e, pluginId: unknown) => {
    if (!isTrustedSender(e) || typeof pluginId !== 'string') return false
    return desktopWindows().revoke(pluginId) // 没写成 = 盘上还是原样:设置页照旧显示
  })
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'] as const) screen.on(ev as 'display-added', () => {
    for (const m of liveMinis()) {
      if (!m.freeResize?.displayChanged(screen.getDisplayMatching(miniBounds(m)).workArea)) continue
      m.resizeUpdates.cancel()
      m.resizeFrom = null
      m.resizeDock = null
    }
    pluginDesktop?.screensChanged()
  })
  ipcMain.handle('window:openFloating', (e, raw: unknown) => {
    if (!isTrustedSender(e)) return undefined
    return openFloatingPanel(raw)
  })
  ipcMain.handle('window:floatingReady', (e, rawId: unknown) => {
    if (!isTrustedSender(e) || typeof rawId !== 'string') return undefined
    const id = rawId.slice(0, 256)
    const win = floatingWindows.get(id)
    return win?.webContents === e.sender ? floatingTargets.get(id) : undefined
  })
  ipcMain.on('window:miniReady', (e) => {
    const m = isTrustedSender(e) ? miniBySender(e.sender) : undefined
    if (m?.target) e.sender.send('window:miniTarget', { ...m.target, gen: m.gen })
    if (m?.initialVisibility && m.freeResize) {
      m.freeResize.waitForInitialPaint(() => finishMiniInitialVisibility(m))
    }
    if (isTrustedSender(e) && e.sender === autoMiniWindow?.webContents && autoMiniSessionId) e.sender.send('window:miniTarget', { sessionId: autoMiniSessionId })
  })
  ipcMain.on('window:miniDockMotionDone', (e, id: unknown) => {
    const m = isTrustedSender(e) ? miniBySender(e.sender) : undefined
    if (m && typeof id === 'number' && Number.isSafeInteger(id)) m.dockMotion?.finish(id)
  })
  ipcMain.on('window:miniFreeResizePainted', (e, id: unknown) => {
    const m = isTrustedSender(e) ? miniBySender(e.sender) : undefined
    if (m && typeof id === 'number' && Number.isSafeInteger(id)) m.freeResize?.painted(id)
  })
  // 屏幕坐标不受界面缩放影响;保留读光标的兼容路径。edge 不合法 = 松手。
  ipcMain.on('window:miniResize', (e, edge: unknown, start: unknown, point: unknown) => {
    const m = isTrustedSender(e) ? miniBySender(e.sender) : undefined
    if (!m) return
    if (typeof edge !== 'string' || !/^(?=.)[ns]?[ew]?$/.test(edge)) {
      m.resizeUpdates.flush()
      const dock = m.resizeDock
      const radius = m.resizeFrom?.radius ?? 16
      m.resizeFrom = null
      m.resizeDock = null
      if (m.freeResize?.release()) return
      if (dock) {
        const display = screen.getAllDisplays().find(d => d.id === dock.displayId)
        // Resizing an expanded docked card pauses docking only for the gesture.
        // Keep it docked if its original edge and monitor still match afterwards.
        if (display && JSON.stringify(display.workArea) === JSON.stringify(dock.workArea) && nearestEdge(miniBounds(m), dock.workArea) === dock.edge) {
          m.dock = { ...dock, expanded: true }
          setMiniBounds(m, expandedBounds(miniBounds(m), dock.edge, dock.workArea), false)
          ensureMiniPoll(m)
        }
      }
      rememberMiniLayout(m, true)
      if (m.resizeBacking) {
        const bounds = miniBounds(m)
        const scale = screen.getDisplayMatching(bounds).scaleFactor
        m.resizeBacking.settle(screen.dipToScreenRect(m.win, bounds), radius * scale)
      }
      if (process.platform === 'darwin') m.win.invalidateShadow() // 透明窗的投影按新轮廓重算(长大时新露出的那块在重绘前是透明的)
      return
    }
    if (m.dock && !m.dock.expanded) return // 折叠在屏幕边上时不改大小:缩窄会把露在屏内的那条把手也带出去
    const p = point as (Partial<Electron.Point> & { radius?: number }) | null
    const cursor = p && Number.isFinite(p.x) && Number.isFinite(p.y)
      ? { x: Math.round(p.x!), y: Math.round(p.y!) } : screen.getCursorScreenPoint()
    if (start === true || !m.resizeFrom) {
      m.resizeUpdates.flush()
      const paintedAnchor = m.freeResize?.prepareResize()
      // 刚拖到边上、还没判贴边就开始拉:那次判定作废,免得拉到一半被折叠
      if (m.settleTimer) { clearTimeout(m.settleTimer); m.settleTimer = null }
      m.dragging = false
      m.resizeDock = m.dock ? { ...m.dock } : null
      if (m.dock || m.dockMotion?.pending()) m.dockMotion?.reset()
      m.dock = null; stopMiniPoll(m)
      const bounds = paintedAnchor ?? miniBounds(m)
      const radius = p && Number.isFinite(p.radius) ? Math.max(0, Math.min(64, p.radius!)) : 16
      const envelope = m.freeResize && !m.resizeDock
        ? miniFreeResizeEnvelope(bounds, edge, MINI_MIN, MINI_MAX, screen.getDisplayMatching(bounds).workArea)
        : undefined
      m.resizeFrom = { bounds, cursor, radius, edge, envelope }
    }
    const from = m.resizeFrom
    const next = resizeFromEdge(from.bounds, edge, cursor.x - from.cursor.x, cursor.y - from.cursor.y, MINI_MIN, MINI_MAX,
      screen.getDisplayMatching(from.bounds).workArea)
    m.resizeUpdates.push(next)
  })
  ipcMain.on('window:computerUseChat', (e, phase: unknown, raw: unknown) => {
    if (!isTrustedSender(e)) return
    const window = BrowserWindow.fromWebContents(e.sender)
    const { sessionId, runId } = normalizeMiniSessionContext(raw)
    if (!window || !sessionId || !runId) return
    if (phase === 'start') {
      const origin = { window, sessionId, runId }
      computerChats.set(runId, origin)
      if (!computerChat?.runId || !miniAutoPanel?.following()) computerChat = origin
    } else if (phase === 'end') {
      const origin = computerChats.get(runId)
      if (!origin || origin.window !== window || origin.sessionId !== sessionId) return
      computerChats.delete(runId)
      origin.runId = null
    } else return
    miniAutoPanel?.refresh()
  })
  ipcMain.on('window:miniSession', (e, raw: unknown) => {
    if (!isTrustedSender(e) || e.sender !== mainWindow?.webContents) return
    const prevSession = miniSession.sessionId
    miniSession = normalizeMiniSessionContext(raw)
    if (computerChat && (computerChat.window.isDestroyed() || (computerChat.window === mainWindow
      && prevSession === computerChat.sessionId && miniSession.sessionId !== prevSession)
      || (!computerChat.runId && miniSession.runId && prevSession !== miniSession.sessionId))) {
      if (computerChat.runId) computerChats.delete(computerChat.runId)
      computerChat = null
    }
    miniAutoPanel?.refresh()
    if (miniSession.sessionId !== prevSession) syncSessionPanels()
  })
  ipcMain.on('window:miniSessionReady', (e, sessionId: unknown) => {
    if (!isTrustedSender(e) || e.sender !== autoMiniWindow?.webContents || typeof sessionId !== 'string') return
    miniAutoPanel?.refresh()
    if (sessionId === autoMiniSessionId && miniAutoPanel?.wants(sessionId)) autoMiniWindow?.showInactive()
  })
  ipcMain.on('window:showMainPanel', (e, raw: unknown) => {
    if (!isTrustedSender(e) || !raw || typeof raw !== 'object') return
    const target = raw as MainPanelTarget
    if (typeof target.type !== 'string' || !target.type || target.type.length > 256) return
    pendingMainPanelTarget = { type: target.type, spaceId: typeof target.spaceId === 'string' ? target.spaceId : undefined,
      params: target.params && typeof target.params === 'object' && !Array.isArray(target.params) ? target.params : {} }
    showMainWindow()
    if (mainPanelReady && mainWindow) {
      mainWindow.webContents.send('window:mainPanelTarget', pendingMainPanelTarget)
      pendingMainPanelTarget = null
    }
  })
  // 从小窗发起的「带着内容去对话」:小窗没有完整的对话界面,草稿(可带图片)交给主窗打开。
  ipcMain.on('window:chatHandoff', (e, raw: unknown) => {
    const draft = isTrustedSender(e) ? normalizeChatHandoff(raw) : null
    if (!draft) return
    showMainWindow()
    if (mainPanelReady && mainWindow) mainWindow.webContents.send('window:chatHandoff', draft)
    else pendingChatHandoffs.push(draft)
  })
  ipcMain.on('window:mainPanelReady', (e) => {
    if (!isTrustedSender(e) || e.sender !== mainWindow?.webContents) return
    mainPanelReady = true
    for (const draft of pendingChatHandoffs.splice(0)) e.sender.send('window:chatHandoff', draft)
    if (pendingMainPanelTarget) { e.sender.send('window:mainPanelTarget', pendingMainPanelTarget); pendingMainPanelTarget = null }
  })
  ipcMain.on('window:mainAction', (e, rawAction: unknown, rawPayload: unknown) => {
    const req = isTrustedSender(e) ? normalizeMainAction(rawAction, rawPayload) : undefined
    if (!req) return
    if (req.action === 'addon-point-suggestion') {
      if (!pluginAddonPointSuggestionsEnabled()) return
      const settings = floatingTargets.get('settings')?.builtin === 'settings' ? floatingWindows.get('settings') : undefined
      if (!mainWindow || mainWindow.isDestroyed() || !settings || settings.isDestroyed()) return
      const recipient = pointSuggestionRecipient(e.sender, mainWindow.webContents, settings.webContents)
      if (recipient && !recipient.isDestroyed()) recipient.send('window:mainAction', req.action, req.payload)
      return
    }
    // 用户那份的插件变了(商店装 / 卸、设置里卸):沙箱的「已安装」跟着重算,别拿卸载之前的结论挡按钮
    if (req.action === 'extensions-changed') pluginSandbox?.hostPluginsChanged()
    // 只有要用户回主窗看结果的才把主窗抢到前面:重开引导、带着草稿 / 引用去聊天、打开 Agent、设置 › 设备里选了去处、设置里点「在蓬洲云中查看」(open-space)。其余(⌘K 重算、测试通知卡、恢复布局、
    // 成就弹窗、撤 Space)用户还在设置浮窗里,别打断。
    if (req.action === 'onboarding' || req.action === 'chat-draft' || req.action === 'chat-quote' || req.action === 'open-agents' || req.action === 'open-agent' || req.action === 'open-agent-solo' || req.action === 'unit-route' || req.action === 'open-space' || req.action === 'open-studio-item' || req.action === 'open-link' || req.action === 'open-me' || req.action === 'open-agent-memory' || req.action === 'open-project-memory' || req.action === 'reveal-in-tree') showMainWindow()
    // 设置里点「让 Tangu 适配」/ 卡外的「去会话」:作业在主窗编排;只有要看会话(op = open)才把主窗抢到前面
    if (req.action === 'addon-rebase' && /"op":"open"/.test(req.payload ?? '')) showMainWindow()
    const deliver = (): void => {
      // extensions-changed 也要到两扇 mini(手开的 / 自动弹的):它们和分离窗一样各握一份插件实例(见 amadeusPlugins.ts)。
      const recipients = req.action === 'skills-changed' || req.action === 'agents-changed' || req.action === 'extensions-changed'
        ? [mainWindow, ...miniWindows(), autoMiniWindow, ...detachedWindows.values(), ...floatingWindows.values()]
        : [mainWindow]
      for (const win of recipients) if (win && !win.isDestroyed() && !win.webContents.isDestroyed() && win.webContents !== e.sender) {
        win.webContents.send('window:mainAction', req.action, req.payload)
      }
    }
    if (mainWindow?.webContents.isLoadingMainFrame()) mainWindow.webContents.once('did-finish-load', deliver)
    else deliver()
  })
  // 界面跨窗同步:设置是独立浮窗(各窗一份 store 与 DOM),在那儿改主题/字体/缩放/光标/语言只改得动
  // 它自己。发方带值,本进程**重建**成已知字段后转给其余窗口(这条缝插件也够得着,原样转发等于让它
  // 把任意对象放大到所有窗口);不回发发方 —— 它已经是最新的,回放只会跟自己在飞的操作抢。
  ipcMain.on('ui:sync', (e, raw: unknown) => {
    if (!isTrustedSender(e)) return
    const state = normalizeUiSync(raw)
    if (!state) return
    // An idle resize mask belongs to the old CSS radius/zoom. No HWND resize is
    // pending now, so let the card paint the new theme's corners itself.
    for (const m of liveMinis()) clearIdleMiniResizeMask(m)
    // ⚠️ 不从 prefs['tangu_locale'] 取主进程语言(P1-KF):那是手选键,任何字体 / 缩放广播都带着它的 null → 曾把中文界面的主进程文案重置成系统英文。
    // 语言走下面的 ui:locale(发方窗口自己切语言时 i18n.tsx 会报;收方重放后也会再报一次同值,主进程同值不动)。
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.webContents !== e.sender && !w.webContents.isDestroyed()) w.webContents.send('ui:sync', state)
    }
  })
  // P1-KF:渲染层的生效界面语言(四级链的结论)→ 主进程文案(托盘 / 系统通知 / 对话框 / 远程会话确认框,全走 mt())。
  ipcMain.on(UI_LOCALE_CHANNEL, (e, v: unknown) => {
    if (!isTrustedSender(e)) return
    uiLocale.report(v)
  })
  // 本机外观 → 已配对的 Forsion Clip(/unit/appearance)。只在内存里记最后一次;没报过 = 404,Clip 跟系统。
  ipcMain.on(UI_APPEARANCE_CHANNEL, (e, v: unknown) => {
    if (!isTrustedSender(e)) return
    const a = normalizeUiAppearance(v)
    if (a) uiAppearance = a
  })
  ipcMain.on('window:closeSelf', (e) => {
    if (!isTrustedAppSender(e)) return
    return BrowserWindow.fromWebContents(e.sender)?.close()
  })
  // Computer Use 悬浮小画面(宿主私有桥;插件作者手册里没有它):只响应 open(),插件不在 → false、不上屏
  ipcMain.handle('computerUsePip:open', (e, run?: unknown) => {
    if (!isTrustedSender(e) || computerUsePip.owns(e.sender.id)) return false
    if (run !== undefined && (typeof run !== 'string' || !run || run.length > 128)) return false
    return computerUsePip.open(run)
  })
  ipcMain.handle('computerUsePip:close', (e) => { if (isTrustedSender(e)) computerUsePip.close() })
  ipcMain.handle('computerUsePip:isOpen', (e) => isTrustedSender(e) && computerUsePip.isOpen())
  ipcMain.on('computerUsePip:ready', (e, ok: unknown, height: unknown) => { if (isTrustedSender(e)) computerUsePip.ready(e.sender.id, ok === true, height) })
  ipcMain.on('computerUsePip:resize', (e, height: unknown) => { if (isTrustedSender(e)) computerUsePip.resize(e.sender.id, height) })
  // pip 窗里的 ctx.tangu.stop / agentStatus:转给真正跑着这一轮的窗口(runningBySession 每个渲染进程一份)
  ipcMain.handle('pipAgent:stop', (e, target: unknown) => (isTrustedSender(e) && computerUsePip.owns(e.sender.id) ? pipAgentRelay.stop(target) : false))
  ipcMain.on('pipAgent:watch', (e, key: unknown, target: unknown) => { if (isTrustedSender(e) && computerUsePip.owns(e.sender.id)) pipAgentRelay.watch(key, target) })
  ipcMain.on('pipAgent:unwatch', (e, key: unknown) => { if (isTrustedSender(e) && computerUsePip.owns(e.sender.id)) pipAgentRelay.unwatch(key) })
  ipcMain.on('pipAgent:hostReady', (e) => {
    if (!isTrustedSender(e) || computerUsePip.owns(e.sender.id)) return
    const id = e.sender.id
    if (!pipAgentHostIds.has(id)) {
      pipAgentHostIds.add(id)
      e.sender.once('destroyed', () => { pipAgentHostIds.delete(id); pipAgentRelay.hostGone(id) })
    }
    pipAgentRelay.hostReady(id)
  })
  ipcMain.on('pipAgent:reply', (e, id: unknown, value: unknown) => { if (pipAgentHostIds.has(e.sender.id)) pipAgentRelay.reply(e.sender.id, id, value) })
  ipcMain.on('pipAgent:hostStatus', (e, key: unknown, status: unknown) => { if (pipAgentHostIds.has(e.sender.id)) pipAgentRelay.status(e.sender.id, key, status) })
  // 系统浏览器兜底(内置浏览器关掉 / mini 窗 / 用户点「用系统浏览器打开」);只放 http(s),
  // 别的 scheme 经 openExternal 等于让页面唤起任意本机协议处理器。scheme 用 URL 解析比对,
  // 不靠正则(`https:/\evil` 之类畸形串别指望正则拿捏)。
  ipcMain.handle('shell:openExternal', (e, url: string) => {
    if (!isTrustedSender(e)) return
    if (isHttpUrl(url)) void shell.openExternal(url)
  })
  // 屏幕共享选源:把可共享的屏幕/窗口连缩略图交给渲染层,由它画选择器(见上面的 handler)。
  ipcMain.handle('screenShare:sources', async (e) => {
    if (!isTrustedSender(e)) return []
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
    })
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      // 缩略图转 dataURL:渲染层 CSP 的 img-src 放行 data:,直接 <img src> 即可。
      thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
      isScreen: s.id.startsWith('screen:'),
    }))
  })
  ipcMain.on('screenShare:select', (e, id: unknown) => {
    if (!isTrustedSender(e)) return
    const wcId = e.sender.id
    if (typeof id === 'string' && id) {
      pendingShareSource.set(wcId, { id, at: Date.now() })
      // 窗口没走完共享流程就关掉时把条目带走 —— webContents.id 会被复用,留着等于把
      // 上一个窗口选的屏幕交给下一个窗口。once:同一 wc 多次 select 不会堆监听。
      if (!e.sender.isDestroyed()) e.sender.once('destroyed', () => pendingShareSource.delete(wcId))
    } else pendingShareSource.delete(wcId)
  })
  // 外部日历订阅(.ics)必须在主进程拉:Google / Outlook / Apple 的订阅地址都不发 CORS 头,
  // 渲染层直接 fetch 一律被浏览器拦下。`webcal://` 是历史别名,等价 https。
  //
  // ⚠️ 这是一条「渲染层给什么地址,主进程就去请求什么地址」的通道 —— 不设防就是现成的 SSRF:
  // 订阅 `http://127.0.0.1:<端口>/…` 能探测本机服务,`169.254.169.254` 是云元数据端点。所以
  //  · 逐跳自己跟重定向(redirect:'manual'),**每一跳都重新校验**(只校验首个地址等于没校验);
  //  · 每跳都把主机名解析成 IP 再比对,挡住回环/私网/链路本地/保留段(以及解析到私网的公网域名);
  //  · 流式累计字节,超限当场断开 —— 先 arrayBuffer() 再判大小的话,内存早就吃完了。
  ipcMain.handle('calendar:fetchIcs', async (e, url: string) => {
    if (!isTrustedSender(e)) return { ok: false, error: 'untrusted sender' }
    let target = typeof url === 'string' ? url.trim().replace(/^webcal:\/\//i, 'https://') : ''
    if (!isHttpUrl(target)) return { ok: false, error: '只支持 http(s):// 或 webcal:// 地址' }
    const MAX = 8 * 1024 * 1024
    try {
      let res: Response | null = null
      for (let hop = 0; hop < 5; hop++) {
        const bad = await privateHostReason(new URL(target).hostname)
        if (bad) return { ok: false, error: bad }
        res = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(20_000) })
        if (res.status < 300 || res.status >= 400) break
        const loc = res.headers.get('location')
        if (!loc) break
        void res.body?.cancel()
        target = new URL(loc, target).toString()
        if (!isHttpUrl(target)) return { ok: false, error: '重定向到了不支持的地址' }
        res = null
      }
      if (!res) return { ok: false, error: '重定向次数过多' }
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const chunks: Buffer[] = []
      let n = 0
      const reader = res.body?.getReader()
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          n += value.byteLength
          if (n > MAX) { void reader.cancel(); return { ok: false, error: '日历文件过大(> 8MB)' } }
          chunks.push(Buffer.from(value))
        }
      }
      return { ok: true, text: Buffer.concat(chunks).toString('utf8') }
    } catch (err: unknown) {
      return { ok: false, error: (err as Error)?.message || String(err) }
    }
  })
  // 主页 Bing 壁纸:与可输入 URL 的日历通道分开 —— 目标域名、路径、市场都在主进程收口,
  // renderer 只能选语言和数量,没有 SSRF 面。图片本身由 Chromium 直接加载 Bing https URL。
  ipcMain.handle('wallpaper:listBing', async (e, market?: string, count?: number) => {
    if (!isTrustedSender(e)) return { ok: false, items: [], error: 'untrusted sender' }
    const mkt = market === 'en-US' ? 'en-US' : 'zh-CN'
    const n = Math.max(1, Math.min(8, Math.floor(Number(count) || 8)))
    try {
      const response = await fetch(`https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=${n}&mkt=${mkt}`, {
        signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) return { ok: false, items: [], error: `HTTP ${response.status}` }
      const body = await response.json() as { images?: Array<Record<string, unknown>> }
      const items = (Array.isArray(body.images) ? body.images : []).flatMap((raw) => {
        const base = typeof raw.urlbase === 'string' && raw.urlbase.startsWith('/') ? raw.urlbase : ''
        const relative = typeof raw.url === 'string' && raw.url.startsWith('/') ? raw.url : ''
        const url = base ? `https://www.bing.com${base}_UHD.jpg` : relative ? `https://www.bing.com${relative}` : ''
        if (!url) return []
        return [{
          id: typeof raw.startdate === 'string' ? raw.startdate : (base || url),
          url,
          thumbnailUrl: base ? `https://www.bing.com${base}_400x240.jpg` : url,
          title: typeof raw.title === 'string' ? raw.title : '',
          copyright: typeof raw.copyright === 'string' ? raw.copyright : '',
          startDate: typeof raw.startdate === 'string' ? raw.startdate : '',
        }]
      })
      return { ok: true, items }
    } catch (error) {
      return { ok: false, items: [], error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.on('window:trackViewDrag', (e, viewType: string | null) => {
    const source = BrowserWindow.fromWebContents(e.sender)
    if (!source || !dockviewWindows().includes(source)) return
    if (viewType === null) {
      if (viewDrag?.source === source) clearViewDrag()
      return
    }
    if (typeof viewType !== 'string') return
    clearViewDrag()
    viewDrag = { source, viewType, timer: setInterval(updateViewDragPreview, 32) }
    updateViewDragPreview()
  })
  ipcMain.handle('window:dropView', async (e, view: ViewDesc) => {
    if (!isTrustedAppSender(e)) throw new Error('forbidden')
    const source = BrowserWindow.fromWebContents(e.sender)
    if (!source || viewDrag?.source !== source || view?.type !== viewDrag.viewType) return { routed: false }
    clearViewDrag()
    const point = screen.getCursorScreenPoint()
    const target = windowAtPoint(point)
    if (target === source) return { routed: false }
    if (target) {
      const routed = await transferView(target, view, localDropPoint(target, point, view.type))
      if (routed && !target.isDestroyed()) target.focus()
      return { routed }
    }
    createDetachedWindow({ views: [view], bounds: { ...point, width: 900, height: 680 } })
    return { routed: true }
  })
  // mini 全局快捷键(默认 ⌘/Ctrl+⇧+M;register 返回 false=被占用,吞掉不阻塞启动)。
  const MINI_ACCEL = MINI_ACCELERATOR // 托盘菜单「新建 Mini 对话」显示的是同一个
  const registerMiniShortcut = (): void => { try { globalShortcut.register(MINI_ACCEL, openMiniFromShell) } catch { /* 快捷键冲突 */ } }
  if (MACHINE_OWNER) registerMiniShortcut()
  if (MACHINE_OWNER) globalHotkeyPause.add({ pause: () => globalShortcut.unregister(MINI_ACCEL), resume: registerMiniShortcut })
  if (PRODUCT.agentBackend && !SANDBOX) {
    powerMonitor.on('lock-screen', () => awayReminder.screen(true))
    powerMonitor.on('unlock-screen', () => awayReminder.screen(false))
    remoteSafety.onChange(awayReminder.refresh)
    approvalDelivery.start()
  }
  if (PRODUCT.agentBackend && !SANDBOX) void remoteSafety.start() // P1-K2:读锁文件(跨重启)→ 注册急停热键 ⌃⌥⇧.(失败托盘 / 设置页可见)→ 订引擎活动流

  // 启动即续期(2 周滑动窗口),且**必须先于 ensureBackend**:后端 token 走 env 快照,而本地端点鉴权
  // 是**逐字比对**那枚快照 —— 续期把 auth.json 换成新的、引擎手上还是旧串,渲染层(getConfig 实时读
  // auth.json)一连就整片 401,表现为「本地会话列表加载失败 + 假的『登录已过期』」。开窗不等这条
  // (4s 封顶,离线不拖启动);无需续期时(1h 内换过)立即落到 finally,后端照常即刻起。
  void accountCore.refresh(4000).catch(() => {}).finally(() => { void ensureBackend('engine_restart'); void orgUnitWatch?.check() }) // 首次拉起:手里没有引擎,原因用不上
  setInterval(() => { void accountCore.refresh().catch(() => {}) }, 24 * 3600_000) // 一直开着不关的也算「在用软件」;auth.json 坏了写回被拒,旧 token 照用
  // MCP 服务常驻、随 App 启动(引擎的 ASR 桥要用);外部面按设置「高级」开关(默认关)。开关值在 lifecycle 队列里现读:
  // 若先读到旧值、用户又在读完前切了开关,旧值作废(见 createMcpLifecycle)。不依赖后端就绪,工具调用时现取引擎地址。
  if (!SANDBOX) void applyForsionMcp(async () => (await loadConfig()).mcpEnabled)
  // ⚠️必须**先于** createWindow / restoreDetachedWindows:恢复的终端 tab 一挂载就 pty:spawn,
  // 那时 handler 还没注册的话 IPC 直接「No handler registered」,视图落进已退出态且不会重试。
  registerPtyIpc(isTrustedSender)
  if (PRODUCT.agentBackend && (process.platform === 'darwin' || process.platform === 'win32') && MACHINE_OWNER) {
    miniAutoPanel = startMiniAutoPanel({
      readForeground: readChatForeground,
      // 用户按住自动 Mini 拖走时焦点落在它自己身上 —— 不算「回到 Forsion」,否则一拖就收起。
      hasForsionFocus: () => { const w = BrowserWindow.getFocusedWindow(); return !!w && w !== autoMiniWindow },
      manualMiniVisible: () => liveMinis().some((m) => m.win.isVisible()),
      session: computerSession,
      active: () => computerChats.size > 0 || !!computerSession().runId,
      open: openAutoMini, close: closeAutoMini, restore: returnToConversation,
    })
    app.on('web-contents-created', (_event, contents) => {
      contents.once('destroyed', () => {
        for (const [id, source] of computerChats) if (source.window.isDestroyed() || source.window.webContents === contents) computerChats.delete(id)
        if (computerChat && (computerChat.window.isDestroyed() || computerChat.window.webContents === contents)) {
          computerChat = null
        }
        miniAutoPanel?.refresh()
      })
    })
    app.on('browser-window-focus', (_e, w) => { if (w !== autoMiniWindow) lastFocusedWindow = w; miniAutoPanel?.refresh() })
  }
  startupWindowGate = false
  // 有人正等着切过来:主窗先不自己显示,由 unitSwitch 摆到对方的位置再显示
  const deserted = unitSwitch?.deserted() ?? false // 先看:下一句会把过期的请求拿走
  const arriving = unitSwitch?.takeAtLaunch() ?? null
  launchLook = arriving?.look ?? null
  // 为切换拉起来的,请求却已经撤了:留在后台,不露面。请求没撤、对方自己没了的不算:没有别的窗口了
  const unwanted = LOCAL_UNIT_ARGS.forSwitch && !arriving?.place && !mainRequested && !deserted
  hideMainOnLaunch = !!arriving?.place || unwanted || !!LOCAL_UNIT && LOCAL_UNIT_ARGS.background && !mainRequested || !!SANDBOX?.deepTrial || (pendingSpaceWindows.length > 0 || pendingUnitWindows.length > 0) && !mainRequested
  createWindow(arriving?.place ? undefined : startupMainPresentation)
  startupMainPresentation = undefined
  openedPlainly = !!arriving?.place && !LOCAL_UNIT_ARGS.forSwitch && !LOCAL_UNIT_ARGS.background
  if (arriving) void unitSwitch?.arrive(arriving).catch((e) => {
    console.error('[unit-switch] could not take over:', e)
    // 对方留在原地并说明原因;为切换拉起来的就不露面。对方已经没了的照样露面
    if (openedPlainly || unitSwitch?.deserted()) showMainWindow(); else unitCompanion?.keptHidden()
  })
  unitSwitch?.listen()
  unitCompanion?.start()
  if (unwanted) unitCompanion?.keptHidden()
  const holdOthers = (!!arriving?.place && !openedPlainly || unwanted) && !pendingSpaceWindows.length && !pendingUnitWindows.length
  if (MACHINE_OWNER && !holdOthers) restoreMiniWindows()
  if (SANDBOX) {
    startSandboxChild(SANDBOX, {
      isTrustedSender: isTrustedAppSender,
      getWindow: () => mainWindow,
      // 设置是独立的浮动面板(不是主窗的子窗):agent 的 settings 动作开它、按 window 选它动手
      getSettingsWindow: () => floatingWindows.get('settings') ?? null,
      yieldPinned: yieldPinnedWindows,
      quit: () => { isQuitting = true; app.quit() },
      log: (m) => console.log(m),
    })
    if (SANDBOX.deepTrial) {
      registerDeepTrialData(ipcMain, SANDBOX.root, SANDBOX.pluginId, isTrustedAppSender)
      return // No vault, sync, external plug-in discovery or restored windows in a disposable trial.
    }
  }
  // 恢复上次退出时的独立窗(位置/尺寸 + 各窗自恢复布局);之后再开排着的 Space 快捷方式窗 —— 上次没关的同一扇
  // 已经按原位置恢复了,createDetachedWindow 按 sp_<id> 去重,只是叫到前面。
  const restoreDetached = (): void => void restoreDetachedWindows().catch((e) => console.error('[win] restore detached failed:', e)).finally(() => {
    spaceWindowsLive = true
    cancelledStartupSpaces.clear()
    for (const id of pendingSpaceWindows.splice(0)) createDetachedWindow({ space: id })
    for (const unit of pendingUnitWindows.splice(0)) createDetachedWindow({ unit })
  })
  if (!holdOthers) restoreDetached()
  else restoreLater = () => { restoreLater = null; if (MACHINE_OWNER) restoreMiniWindows(); restoreDetached() }
  // 系统托盘 / mac 菜单栏图标:显示窗口 / 检查更新 / 退出。
  const ch = computerHistory
  if (MACHINE_OWNER) createTray({
    show: showMainWindow,
    checkUpdates: () => { void checkAllUpdates() },
    quit: () => { isQuitting = true; app.quit() },
    computerHistory: ch ? {
      state: () => ch.view().state,
      pauseHour: () => { void ch.pause(3_600_000).catch(() => {}) },
      resume: () => { void ch.resume().catch(() => {}) },
    } : undefined,
    remote: PRODUCT.agentBackend ? remoteSafety.trayHandlers(openRemoteSafetySettings) : undefined, // P1-K2:远程会话运行中 · 设备名 / 停止全部 / 解锁
    // 借鉴 Comma 2.6:在跑 / 等你的会话(清单由各窗口经 tray:sessions 报上来、并成一份);点一条 = 显示主窗并打开它(同审批通知点击那条 approval:open)
    sessions: PRODUCT.agentBackend ? {
      list: traySessions,
      open: (sessionId) => { showMainWindow(); if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(APPROVAL_OPEN_CHANNEL, { sessionId }) },
    } : undefined,
    // 「随处说一句」= Mini 窗:已经开着就提到前面(热键是开合切换,菜单项不该把开着的 Mini 藏掉)
    newMini: {
      open: () => { const m = recentMini(); if (m?.win.isVisible()) presentMini(m); else openMiniFromShell() },
      accelerator: () => (globalShortcut.isRegistered(MINI_ACCEL) ? MINI_ACCEL : null),
    },
    // 「全部 Mini」:开着的每一扇(藏起来的也在),点一行叫到前面。名字是窗口标题(渲染层写胶囊上的名字)。
    minis: {
      list: () => liveMinis().map((m) => ({ id: m.id, title: m.win.getTitle(), visible: m.win.isVisible() })),
      open: (id) => { const m = minis.get(id); if (m && !m.win.isDestroyed()) presentMini(m) },
    },
    // 「桌面小窗」:插件开的桌面小窗,点一行关掉那扇;末尾暂时全部藏起来 / 全部显示
    desktopWindows: {
      list: () => pluginDesktop?.list() ?? [],
      close: (id) => pluginDesktop?.close(id),
      hidden: () => pluginDesktop?.hidden() ?? false,
      setHidden: (hidden) => pluginDesktop?.setHidden(hidden),
    },
  })
  // Amadeus Space:装载 vault IPC(暴露给 window.amadeus)+ 资产协议(指向当前 vault 根)。
  // 同步门禁拦着这次退出时(syncGateChain 在跑),旧引擎的 before-quit 钩子不停同步(取消退出后照常在跑)
  const engineAccess = async (): Promise<{ url: string; token: string } | null> => { const c = await effectiveConfig(); return c.backendUrl ? { url: c.backendUrl.replace(/\/+$/, ''), token: c.token } : null }
  const { getVaultRoot, bareAttachments, resolveSharedAsset, restartSync, stopSync, readExternalPlugins, devPluginRoots, pluginManifest, vaultFace, drainLocalWrites, closeWatcher } = registerAmadeusIpc(isTrustedAppSender, () => mainWindow, amadeusSyncFactory, () => syncGateChain !== null, () =>
    (floatingTargets.get('settings')?.builtin === 'settings' ? floatingWindows.get('settings') ?? null : null), onlineLandingHost,
    () => engineAccess())
  drainLocalLandingWrites = drainLocalWrites
  closeAmadeusWatcher = closeWatcher
  amadeusReadPlugins = readExternalPlugins
  amadeusDevPluginRoots = devPluginRoots
  amadeusVaultFace = vaultFace
  void refreshUnitHost() // 「允许其他设备连接本机」开着就恢复出站通道
  restartAmadeusSync = restartSync
  stopAmadeusSync = stopSync
  registerXuanProtocol(join(forsionHomeDir(), 'plugins'))
  registerPluginAssetProtocol() // 插件包内资产(只给官方签名的包;目录由 listPlugins 登记)
  registerPluginSites({ manifest: pluginManifest, quiet: QUIET_WINDOWS, dark: () => (uiAppearance ? uiAppearance.mode === 'dark' : nativeTheme.shouldUseDarkColors) }) // ctx.sites:用户逐个允许的网站,和从那里播放视频。调用方按启用印章认
  registerAmadeusAssetProtocol(getVaultRoot, resolveSharedAsset, () => join(tanguDataDir(), 'plugin-data'), bareAttachments, engineAccess)
  registerIuiLibProtocol()
  registerRemoteSync(isTrustedAppSender) // 本地库远程同步(remotely-save 式;隔离层见 electron/remotesync/)
  registerSyncTargetsIpc(isTrustedAppSender) // 「同步到哪」的网盘列表(设置 › 同步;凭据只进主进程,见 syncTargets.ts)
  if (cloudChannels.has('cloud:fetch')) {
    const stop = deviceRoutes.startAutomatic({
      isPackaged: app.isPackaged, harness: QUIET_WINDOWS || !!process.env.TANGU_HARNESS_QUIET,
      sandbox: !!SANDBOX, customProfile: !!USER_DATA_DIR_SWITCH,
    })
    if (stop) app.once('will-quit', stop)
  }
  registerSyncRecordsIpc(isTrustedAppSender) // 同步记录(同步面板 / 全部记录读;Extend 经 cloudHost.syncRecords 写)
  app.on('activate', () => showMainWindow()) // dock/tray 唤起:隐藏则显示,销毁则重建
  // GPU 进程崩溃(Windows 驱动 TDR / 睡眠恢复常见)会级联拖垮渲染器 → 白屏。监听并自愈。
  app.on('child-process-gone', (_e, d) => {
    console.error('[tangu-desktop] child-process-gone', d.type, d.reason)
    if (d.type === 'GPU' && d.reason !== 'clean-exit') recoverRenderer(`gpu-gone:${d.reason}`)
    const crash = isQuitting ? null : processGoneProps('other', d, uptimeS()) // 已经在退出:子进程跟着没了不算崩溃
    if (crash) telemetry.emit('crash', crash)
  })
  installHostTelemetry()
})

// ── 插件沙箱(契约 tangu-agent/docs/plugin-sandbox.md)────────────────────────────────────────
// 两种身份都答 pluginSandbox:self(preload 同步问一次分身份):沙箱答自己的信息,用户那份答 null。
ipcMain.on('pluginSandbox:self', (e) => { e.returnValue = SANDBOX ? { ...SANDBOX, appVersion: app.getVersion() } : null })
// 角色(hostRole.ts):preload 同步问一次,收掉不归这一份管的桥键(Clip 安装只归默认那台;文件夹 Unit 不录电脑历史)。
ipcMain.on('host:role', (e) => { e.returnValue = { machineOwner: MACHINE_OWNER, folderUnit: !!LOCAL_UNIT, orgUnit: !!LOCAL_UNIT?.marker.org, accountSync: accountSyncAllowed() } })
// 「插件拓展」本次启动的值(同步:渲染层登记第一条插件命令之前就要知道包不包一层)。拨开关不改它,重启才生效。
pluginHostIdentity.register(ipcMain, isTrustedSender, builtinPluginIds, app)
// 开拍凭证:只签给宿主自己的界面(amadeus/plugins/hostRuntime.ts 的 claimShootPress)。单子在别的电脑上时,登记的这一下由中转口核。
ipcMain.handle(HOST_IPC.signShoot, pluginHostIdentity.hostOnly((_e, id: unknown, rev: unknown, quoteId: unknown) => {
  if (typeof id !== 'string' || !Number.isInteger(rev) || !(quoteId === null || typeof quoteId === 'string')) return null
  notePress(id)
  return backend.signShoot({ kind: 'press', id, rev: rev as number, quoteId })
}))
ipcMain.on('plugins:addonsEnabled', (e) => { e.returnValue = pluginAddonsEnabled() })
// 「拓展的工具和技能」本次启动的值(同上,同步;只在插件拓展也开着时为 true)。
ipcMain.on('plugins:addonEngineEnabled', (e) => { e.returnValue = pluginAddonEngineEnabled() })
ipcMain.on('plugins:addonPointsEnabled', (e) => { e.returnValue = pluginAddonPointsEnabled() })
ipcMain.on('plugins:addonPointSuggestionsEnabled', (e) => { e.returnValue = pluginAddonPointSuggestionsEnabled() })
ipcMain.on('plugins:addonReplaceEnabled', (e) => { e.returnValue = pluginAddonReplaceEnabled() })
ipcMain.on('plugins:addonDeepEnabled', (e) => { e.returnValue = pluginAddonDeepEnabled() })
/** 父进程渲染层最近一次带来的主题键(起沙箱时随 exec 报上来)。 */
let sandboxStorage: Record<string, string> = {}
/** 开发夹具可替换系统命令。Windows PowerShell 走环境变量传参，隐藏控制台。 */
function runAppRefCommand(file: string, args: string[], opts?: WinRunOpts): Promise<string> {
  return new Promise((resolve, reject) => {
    const fixtures = app.isPackaged ? '' : process.env.FORSION_APPREF_BIN_DIR?.trim()
    execFile(fixtures ? join(fixtures, basename(file)) : file, args,
      { timeout: opts?.timeoutMs ?? 8_000, maxBuffer: 4 << 20, windowsHide: true, ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {}) },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout)))).stdin?.end()
  })
}
const pluginSandbox = SANDBOX ? null : createPluginSandbox({
  forsionHome: forsionHomeDir,
  // dev:同一个 electron 二进制 + app 路径(ELECTRON_RENDERER_URL 随环境带过去,沙箱也吃 vite 热更新);打包态:应用本体
  spawn: (args, env) => spawn(process.execPath, args, { env, stdio: 'ignore' }),
  appArgs: app.isPackaged ? [] : [app.getAppPath()],
  platform: process.platform,
  pid: process.pid,
  ...(process.platform === 'win32' ? {
    focusWindow: (hwnd, pid) => focusWinWindowFromOwner({ ownPid: process.pid, run: runAppRefCommand }, hwnd, pid),
  } : {}),
  ui: (): PluginSandboxUiSeed => ({ locale: mainLocale(), storage: sandboxStorage }),
  // 被测的是插件拓展时报给 agent:用户这份的「插件拓展」开关(沙箱里自己总是开着)
  addonsEnabled: pluginAddonsEnabled,
  addonFeatures: sandboxAddonFeatures,
  // 「拓展的工具和技能」(缺省关):开着时带工具 / 技能的拓展在沙箱里跑得起来、可以「安装到我的 Forsion」(插件拓展第 5 期第 5 步)
  addonEngineEnabled: pluginAddonEngineEnabled,
  addonInstallGate: {
    source: (dir, selfId) => checkSandboxAddonSource(dir, { engineOn: pluginAddonEngineEnabled(), appVersion: app.getVersion(), ...(selfId ? { selfId } : {}) }),
    target: (dest) => checkSandboxAddonTarget(dest),
  },
  onChange: (st) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('pluginSandbox:changed', st) },
  onChildEvent: (ev) => {
    if (ev.event === 'report') { showMainWindow(); mainWindow?.webContents.send('pluginSandbox:report', ev) }
    else if (ev.event === 'install') void installFromSandbox('sandbox', { force: ev.force }).catch((e) => console.error('[plugin-sandbox] install failed:', e))
    else if (ev.event === 'reset') void pluginSandbox?.reset(ev.gen).catch((e) => console.error('[plugin-sandbox] reset failed:', e))
    else if (ev.event === 'openHost') openInstalledPlugin(ev.pluginId, ev.settings)
    else if (ev.event === 'close') void pluginSandbox?.stop(ev.gen).catch((e) => console.error('[plugin-sandbox] stop failed:', e))
    else if (ev.kind === 'url') { if (isForsionUrl(ev.value) && !routeSpaceWindowLink(ev.value)) deliverDeepLink(ev.value) }
    else deliverOpenFile(ev.value)
  },
  log: (m) => console.log(m),
})
/**
 * 安装确认框弹着时,把置顶的东西放回普通层:钉住的浮动面板、插件的桌面小窗(它们在 floating 层,比任何普通窗口都高,
 * 会盖住挂在窗口上的确认框 —— 11-28 用户报)。回一个放回去的函数。父进程和沙箱进程跑的是同一份 main.ts,两边都用它。
 */
function yieldPinnedWindows(): () => void {
  const lowered: BrowserWindow[] = []
  for (const w of floatingWindows.values()) if (!w.isDestroyed() && pinnedFloating.has(w)) { setPanelOnTop(w, false); lowered.push(w) }
  const desk = pluginDesktop && !pluginDesktop.hidden() ? pluginDesktop : null
  desk?.setHidden(true)
  return () => {
    for (const w of lowered) if (!w.isDestroyed() && pinnedFloating.has(w)) setPanelOnTop(w, true)
    desk?.setHidden(false)
  }
}
/** 主窗抬到最前:沙箱是另一个进程、用户刚在它的窗口里,光 show + focus 在 mac 上常常抢不回来(沙箱自己的「打开」用的就是 steal)。 */
function presentMainForce(): void {
  showMainWindow()
  if (process.platform === 'darwin' && !QUIET_WINDOWS) app.focus({ steal: true })
}
/** 「在我的 Forsion 打开」(沙箱窗口回执卡 / 对话卡):主窗切到插件的 Space,没有 Space 就开它的设置页(渲染层 Root 的 open-plugin)。 */
function openInstalledPlugin(pluginId: string, settings = false): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId)) return
  presentMainForce()
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:mainAction', 'open-plugin', JSON.stringify({ id: pluginId, settings }))
}
let sandboxInstalling: Promise<unknown> | null = null
/**
 * 「安装到我的 Forsion」:卡片、右栏、Coding Studio(origin host)与沙箱窗口(origin sandbox)的按钮都到这里。
 * 确认框挂在用户点按钮的那扇窗上(11-28 方案 A):沙箱窗口里点的 → 沙箱进程在沙箱窗口上弹系统框;其余 → 用户那份的主窗。
 * 同意仍绑在框里那个插件(id + 目录)上,装之前核对;装的就是这一份时不再悄悄覆盖(沙箱窗口回执卡上的「重新安装」才带 force)。
 */
async function installFromSandbox(origin: 'sandbox' | 'host', opts: { force?: boolean } = {}): Promise<SandboxInstallResult> {
  if (sandboxInstalling) return { ok: false, cancelled: true } // 已经有一个确认框开着:不叠第二个
  const run = installOnce(origin, opts)
  sandboxInstalling = run
  try { return await run } finally { sandboxInstalling = null }
}
async function installOnce(origin: 'sandbox' | 'host', opts: { force?: boolean }): Promise<SandboxInstallResult> {
  const st = pluginSandbox?.state()
  const gen = pluginSandbox?.gen() ?? null
  if (!pluginSandbox || !st?.running || gen === null) return { ok: false, code: 'no_sandbox', error: 'no sandbox is running' }
  // 用户点「安装」同意的就是框里这一个(这一个沙箱进程;重置换了就不算);addon = 框是按拓展还是按普通插件问的(拷出来的那份对不上就不装)
  const expect: { pluginId?: string; dir?: string; gen: number; addon?: boolean } = { pluginId: st.pluginId, dir: st.dir, gen }
  const tell = (r: SandboxInstallResult): SandboxInstallResult => { pluginSandbox?.tellInstallResult(gen, { ...r, origin }); return r }
  // 不用弹框就知道装不了 / 不用装的:直接回(沙箱窗口那边垂一张说明)。先重算一次:缓存的那份可能是用户在设置里卸载之前的
  const inst = await pluginSandbox.installedNow()
  if (pluginSandbox.gen() !== gen) return { ok: false, code: 'changed', error: 'the sandbox changed; try installing again' }
  if (inst?.state === 'store') return tell({ ok: false, code: 'store', error: `the same plugin is already installed in plugins/${inst.folder}; uninstall it first`, installed: inst })
  // 拓展(12-18 起):不用弹框就知道装不了的(开关关着、不带工具 / 技能、门禁不过、装着一份普通插件、开发副本名单读不出)直接回原因,
  // 排在「装的就是这一份」前面(开关关着时原因不随文件同不同而变)。真正的判定在安装那一步对拷出来的那一份再做一次(pluginSandbox.install),
  // 这里只为不白弹一个框
  const addon = st.dir ? await checkSandboxAddonSource(st.dir, { engineOn: pluginAddonEngineEnabled(), appVersion: app.getVersion(), ...(st.pluginId ? { selfId: st.pluginId } : {}) }) : null
  if (addon && !addon.ok) return tell({ ok: false, code: 'addon', error: addon.error, installed: inst })
  if (addon?.addon && st.pluginId) {
    const target = await checkSandboxAddonTarget(join(forsionHomeDir(), 'plugins', st.pluginId))
    if (!target.ok) return tell({ ok: false, code: 'addon', error: target.error, installed: inst })
    // 装上了却撤不下开发副本 = 一直被它遮住:名单读不出就不装(读失败 ≠ 空)
    try { assertDevLoadsReadable(forsionHomeDir()) } catch (e) { return tell({ ok: false, code: 'addon', error: `${e instanceof Error ? e.message : String(e)}; nothing was installed`, installed: inst }) }
  }
  if (addon?.ok) expect.addon = addon.addon
  if (inst?.state === 'same' && !opts.force) return tell({ ok: false, code: 'same', error: 'this exact copy is already installed', installed: inst })
  if (pluginSandbox.gen() !== gen) return { ok: false, code: 'changed', error: 'the sandbox changed; try installing again' }
  // 装好后 ctx.net 能连哪些域名:确认框里如实列出(读的是将要拷走的那份 manifest)
  const network = st.dir ? (await readSandboxManifest(st.dir).catch(() => null))?.network : undefined
  const update = inst?.state === 'older'
  const again = inst?.state === 'same' // 只会是带 force 的(回执卡上的「重新安装」):照实说是覆盖同一份
  const box = {
    type: 'question' as const, title: mt('main.pluginSandbox.installTitle'),
    message: again
      ? mt('main.pluginSandbox.reinstallMessage', { name: st.name ?? '', version: st.version ?? '' })
      : update
      ? mt('main.pluginSandbox.updateMessage', { name: st.name ?? '', version: st.version ?? '', installed: inst?.version ?? '' })
      : mt('main.pluginSandbox.installMessage', { name: st.name ?? '', version: st.version ?? '' }),
    detail: mt('main.pluginSandbox.installDetail', { dir: st.dir ?? '' })
      + (network?.length ? `\n\n${mt('main.pluginSandbox.installNetwork', { domains: network.join(', ') })}` : '')
      + (addon?.ok && addon.addon ? `\n\n${mt('main.pluginSandbox.installAddon')}` : ''),
    buttons: [mt(again ? 'main.pluginSandbox.reinstall' : update ? 'main.pluginSandbox.update' : 'main.pluginSandbox.install'), mt('main.pluginSandbox.cancel')], defaultId: 0, cancelId: 1, noLink: true,
  }
  let response: number | null = null
  if (origin === 'sandbox') {
    response = await pluginSandbox.confirmInChild(gen, box)
    // 沙箱那边没回答(关了窗口 / 停了 / 重置换了一个 / 等太久):一律当取消。不回落到主窗再问 —— 那边的框可能还开着,两个框同意的不是同一回事
    if (response === null) return { ok: false, cancelled: true }
  } else {
    // 主窗上弹(卡片 / 右栏 / Coding Studio 点的)。沙箱里和本进程里钉住的浮窗先让开,主窗抢到前面
    pluginSandbox.yieldChild(true)
    const restore = yieldPinnedWindows()
    try {
      presentMainForce()
      // ⚠️ 必须挂父窗(同 confirmPair):无父的 showMessageBox 在 mac 上冻住主循环;拿不到窗就不装
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      if (!win) return { ok: false, cancelled: true }
      response = (await dialog.showMessageBox(win, box)).response
    } finally { restore(); pluginSandbox.yieldChild(false) }
  }
  if (response !== 0) return { ok: false, cancelled: true }
  const r = await pluginSandbox.install(expect, { force: opts.force || update })
  // 装进去的是拓展:撤下它的开发副本(开发副本先扫先赢,不撤就一直遮住刚装的这份,工具和技能点不了名)。普通插件不撤,和以前一样。
  // 授权名单读不出 = 不撤、不改写,照实回 devCopyKept(读失败 ≠ 空)
  if (r.ok && r.addon && r.pluginId) {
    try {
      const gone = revokeDevLoadsOf(forsionHomeDir(), { pluginId: r.pluginId, ...(expect.dir ? { sourceDir: expect.dir } : {}) })
      if (gone.productIds.length) {
        const pluginIds = [...new Set([r.pluginId, ...gone.pluginIds])]
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('plugins:devChanged', { pluginIds })
      }
    } catch (e) {
      console.warn('[plugin-sandbox] installed the add-on but could not take down its development copy:', e)
      r.devCopyKept = true
    }
  }
  // 各窗自己重载插件(与商店安装同一条广播);拓展另带 addonEngine:主窗口让引擎重扫一遍再点名(同目录同版本重装,引擎才换上新代码)
  if (r.ok) for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('window:mainAction', 'extensions-changed', JSON.stringify({ type: 'amadeus-plugin', ids: [r.pluginId], ...(r.addon ? { addonEngine: true } : {}) }))
  return tell(r)
}
if (pluginSandbox) {
  ipcMain.handle('pluginSandbox:exec', (e, op: unknown, args: unknown, origin: unknown) => {
    if (!isTrustedSender(e)) return { ok: false, code: 'error', error: 'untrusted sender' }
    const o = (origin && typeof origin === 'object' ? origin : {}) as { sessionId?: unknown; deadline?: unknown; reveal?: unknown; ui?: { storage?: unknown } }
    const storage = o.ui?.storage
    if (storage && typeof storage === 'object') {
      sandboxStorage = Object.fromEntries(Object.entries(storage as Record<string, unknown>)
        .filter(([k, v]) => /^forsion_(theme|glass)/.test(k) && typeof v === 'string' && v.length <= 4096).slice(0, 40)) as Record<string, string>
    }
    return pluginSandbox.exec(String(op), args && typeof args === 'object' ? args as Record<string, unknown> : {}, {
      sessionId: typeof o.sessionId === 'string' ? o.sessionId : undefined,
      deadline: typeof o.deadline === 'number' && Number.isFinite(o.deadline) ? o.deadline : undefined,
      reveal: o.reveal === true,
    })
  })
  ipcMain.handle('pluginSandbox:state', (e) => (isTrustedSender(e) ? pluginSandbox.state() : { running: false }))
  ipcMain.handle('pluginSandbox:lastShot', (e, sessionId: unknown) => (isTrustedSender(e) && typeof sessionId === 'string' ? pluginSandbox.lastShot(sessionId) : null))
  ipcMain.handle('pluginSandbox:show', (e) => (isTrustedSender(e) ? pluginSandbox.show() : false))
  ipcMain.handle('pluginSandbox:stop', (e) => (isTrustedSender(e) ? pluginSandbox.stop() : undefined))
  ipcMain.handle('pluginSandbox:reset', (e) => (isTrustedSender(e) ? pluginSandbox.reset() : { ok: false }))
  ipcMain.handle('pluginSandbox:install', (e) => (isTrustedSender(e) ? installFromSandbox('host') : { ok: false }))
  ipcMain.handle('pluginSandbox:installedOf', (e, dir: unknown) => (isTrustedSender(e) && typeof dir === 'string' && dir.length <= 1024 ? pluginSandbox.installedOf(dir) : null))
  ipcMain.handle('pluginSandbox:openInstalled', (e, pluginId: unknown, settings: unknown) => { if (isTrustedSender(e) && typeof pluginId === 'string') openInstalledPlugin(pluginId, settings === true) })
}

// ── 演示舞台(插件的 ctx.stage,pluginStage.ts):插件沙箱那套进程 / 目录隔离的第二个实例,父目录 stages/,闲置 5 分钟自停。
// 和开发沙箱互不挤占;不广播给沙箱卡(pluginSandbox:changed)、不进 lastShot / 安装 / 重置
const stageSandbox = SANDBOX ? null : createPluginSandbox({
  forsionHome: forsionHomeDir,
  spawn: (args, env) => spawn(process.execPath, args, { env, stdio: 'ignore' }),
  appArgs: app.isPackaged ? [] : [app.getAppPath()],
  platform: process.platform,
  pid: process.pid,
  ui: (): PluginSandboxUiSeed => ({ locale: mainLocale(), storage: {} }), // 不用:舞台的首屏由 open 的参数定
  onChange: (st) => pluginStage?.onState(st.running),
  onChildEvent: (ev) => {
    // 舞台窗口里没有沙箱条:只剩系统投错给它的链接 / 文件要转回来
    if (ev.event !== 'forward') return
    if (ev.kind === 'url') { if (isForsionUrl(ev.value) && !routeSpaceWindowLink(ev.value)) deliverDeepLink(ev.value) }
    else deliverOpenFile(ev.value)
  },
  log: (m) => console.log(m.replace('[plugin-sandbox]', '[plugin-stage]')),
  idleMs: 5 * 60_000,
  base: 'stages',
})
// ── 拓展样例(插件拓展第 2 期第 4 步,addonSamples.ts):第三个实例,父目录 samples/,排队一个个跑、不截图、跑完就停并清空槽位。
// 不顶掉开发沙箱 / 舞台,也不被它们顶掉;不广播给沙箱卡、不收沙箱窗口里的按钮(那扇窗压在下面,用户不用它)
const sampleSandbox = SANDBOX ? null : createPluginSandbox({
  forsionHome: forsionHomeDir,
  spawn: (args, env) => spawn(process.execPath, args, { env, stdio: 'ignore' }),
  appArgs: app.isPackaged ? [] : [app.getAppPath()],
  platform: process.platform,
  pid: process.pid,
  ui: (): PluginSandboxUiSeed => ({ locale: mainLocale(), storage: {} }),
  addonsEnabled: pluginAddonsEnabled,
  addonFeatures: sandboxAddonFeatures,
  // 「拓展的工具和技能」开着时,带 tangu-plugins/、skills/ 的拓展(装着的那份、Tangu 适配的副本)在样例沙箱里照样起得来(第 5 期第 6 步):
  // 沙箱没有引擎,只验界面那一半;不给的话核对卡在「装不上」,副本永远到不了「换上」
  addonEngineEnabled: pluginAddonEngineEnabled,
  onChange: () => {},
  onChildEvent: (ev) => {
    // 同舞台:系统投错给样例窗口的链接 / 文件转回来(Codex 12-09)
    if (ev.event !== 'forward') return
    if (ev.kind === 'url') { if (isForsionUrl(ev.value) && !routeSpaceWindowLink(ev.value)) deliverDeepLink(ev.value) }
    else deliverOpenFile(ev.value)
  },
  log: (m) => console.log(m.replace('[plugin-sandbox]', '[addon-samples]')),
  idleMs: 5 * 60_000,
  base: 'samples',
})
// 「读取原插件另存的数据」的用户选择(插件拓展 C3,addonDataAccess.ts):主进程这一份;改了广播给所有窗口(渲染层的闸读缓存)
const addonDataAccess = createAddonDataAccess({
  home: forsionHomeDir,
  broadcast: (r) => {
    for (const w of BrowserWindow.getAllWindows()) {
      try {
        if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('addons:dataAccess:changed', r)
      } catch { /* a window closed while notifying it */ }
    }
  },
})
ipcMain.handle('addons:dataAccess:get', (e) => (isTrustedSender(e) && pluginAddonsEnabled() ? addonDataAccess.read() : { ok: false }))
// 只收主窗、商店窗(确认卡;桌面上商店是 id 为 market 的浮窗)和设置窗(原插件页「拓展」一节),插件拓展开着时
function requireGrantWindow(e: Electron.IpcMainInvokeEvent) {
  const builtinWin = (id: 'settings' | 'market'): BrowserWindow | null => {
    const w = floatingTargets.get(id)?.builtin === id ? floatingWindows.get(id) : undefined
    return w && !w.isDestroyed() ? w : null
  }
  const fromUi = [mainWindow, builtinWin('settings'), builtinWin('market')].some((w) => !!w && !w.isDestroyed() && e.sender === w.webContents)
  if (!isTrustedSender(e) || !fromUi || !pluginAddonsEnabled()) throw new Error('not available here')
}
// A rejected write must not reach the usage log, even when the grant itself never changes.
function guardGrant<R>(observed: (e: Electron.IpcMainInvokeEvent, ...wire: unknown[]) => R) {
  return (e: Electron.IpcMainInvokeEvent, ...wire: unknown[]) => {
    requireGrantWindow(e)
    if (!e.senderFrame) throw new Error('not available here')
    return observed(e, ...wire)
  }
}
ipcMain.handle('addons:dataAccess:confirm', guardGrant(pluginHostIdentity.observeGrant('confirm', (_e, ...args: Parameters<GrantOperations['confirm']>) => addonDataAccess.confirm(...args))))
ipcMain.handle('addons:dataAccess:queueSetting', guardGrant(pluginHostIdentity.observeGrant('queueSetting', (_e, ...args: Parameters<GrantOperations['queueSetting']>) => addonDataAccess.queueSetting(...args))))
ipcMain.handle('addons:dataAccess:annotate', guardGrant(pluginHostIdentity.observeGrant('annotate', (_e, ...args: Parameters<GrantOperations['annotate']>) => addonDataAccess.annotate(...args))))
ipcMain.handle('addons:dataAccess:settle', guardGrant(pluginHostIdentity.observeGrant('settle', (_e, ...args: Parameters<GrantOperations['settle']>) => addonDataAccess.settle(...args))))
ipcMain.handle('addons:dataAccess:retire', guardGrant(pluginHostIdentity.observeGrant('retire', (_e, ...args: Parameters<GrantOperations['retire']>) => addonDataAccess.retire(...args))))
ipcMain.handle('addons:dataAccess:fill', guardGrant(pluginHostIdentity.observeGrant('fill', (_e, ...args: Parameters<GrantOperations['fill']>) => addonDataAccess.fill(...args))))
ipcMain.handle('addons:dataAccess:unsubscribed', guardGrant(pluginHostIdentity.observeGrant('unsubscribed', (_e, ...args: Parameters<GrantOperations['unsubscribed']>) => addonDataAccess.unsubscribed(...args))))
ipcMain.handle('addons:dataAccess:importLegacy', guardGrant(pluginHostIdentity.observeGrant('importLegacy', (_e, ...args: Parameters<GrantOperations['importLegacy']>) => addonDataAccess.importLegacy(...args))))
ipcMain.handle('addons:dataAccess:digest', (e, ...args: Parameters<GrantOperations['digest']>) => { requireGrantWindow(e); return addonDataAccess.digest(...args) })
ipcMain.handle('addons:dataAccess:set', guardGrant(pluginHostIdentity.observeGrant('set', (_e, addonId: unknown, patch: unknown, expect?: unknown) => {
  if (typeof addonId !== 'string' || (patch !== null && (!patch || typeof patch !== 'object' || Array.isArray(patch)))) throw new Error('bad request')
  if (expect === undefined) return addonDataAccess.update(addonId, patch as AddonDataPatch)
  // 比较后写(后续小包 G ⑯):expect = 原插件包名 → 此刻应是的值(null = 没设过),同一次写盘里比对,不等不写
  if (!expect || typeof expect !== 'object' || Array.isArray(expect)) throw new Error('bad request')
  return addonDataAccess.update(addonId, patch as AddonDataPatch, expect as AddonDataExpect)
})))
const addonSampleRunner = sampleSandbox ? createAddonSampleRunner({
  dataGrant: (addonId, basePackage) => addonDataAccess.grant(addonId, basePackage),
  sandbox: sampleSandbox,
  forsionHome: forsionHomeDir,
  addonsEnabled: pluginAddonsEnabled,
  copyPackage: (src, toDir) => copyPluginPackage({ ref: src.folder, id: src.folder, dir: src.dir, folder: src.folder, name: src.folder, version: '', capabilities: [] }, toDir),
  log: (m) => console.log(m),
}) : null
function deepWindow(win: BrowserWindow): DeepWindow {
  return {
    id: win.id,
    ask: request => new Promise(resolve => {
      const { port1, port2 } = new MessageChannelMain()
      const finish = (value: unknown) => { clearTimeout(timeout); port1.close(); resolve(value) }
      // Page enumeration is synchronous. A commit also waits for both asynchronous setups.
      const timeout = setTimeout(() => finish(null), typeof request === 'string' ? 5000 : 60000)
      port1.once('message', e => finish(e.data))
      port1.start()
      try { win.webContents.postMessage('addons:deep:request', request, [port2]) } catch { finish(null) }
    }),
  }
}
const deepWindows = () => deepHostWindows<BrowserWindow>({
  main: mainWindow, detached: detachedWindows.values(), mini: miniWindows(), autoMini: autoMiniWindow,
  floating: floatingWindows.values(), pip: pipWindow,
})
const deepUi = (e: Electron.IpcMainInvokeEvent) => isTrustedSender(e) && !SANDBOX && pluginAddonDeepEnabled() &&
  !!mainWindow && !mainWindow.isDestroyed() && (e.sender === mainWindow.webContents ||
    (floatingTargets.get('settings')?.builtin === 'settings' && e.sender === floatingWindows.get('settings')?.webContents))
const pendingDeep = new Map<string, Promise<DeepCheckEvidence>>()
ipcMain.handle('addons:deep:check', (e, addon: unknown, base: unknown) => {
  if (!isTrustedSender(e) || !pluginAddonDeepEnabled() || !sampleSandbox || !addonSampleRunner || !amadeusReadPlugins ||
      typeof addon !== 'string' || typeof base !== 'string' || !deepWindows().some(w => w.webContents === e.sender)) {
    return deepFailure(DeepReason.Disabled)
  }
  return verifyInstalledDeep(addon, base)
})
function verifyInstalledDeep(addon: string, base: string): Promise<DeepCheckEvidence> {
  if (!sampleSandbox || !addonSampleRunner || !amadeusReadPlugins) return Promise.resolve(deepFailure(DeepReason.Disabled))
  const key = JSON.stringify([addon, base])
  const pending = pendingDeep.get(key)
  if (pending) return pending
  const run = addonSampleRunner.enqueue(() => installedDeepEvidence(forsionHomeDir(),
    () => amadeusReadPlugins!({ dev: true, addons: true, inspect: true }), sampleSandbox, addon, base))
    .finally(() => pendingDeep.delete(key))
  pendingDeep.set(key, run)
  return run
}
ipcMain.handle('addons:deep:failed', async (e, pair: DeepPair) => {
  if (!isTrustedSender(e) || !pluginAddonDeepEnabled() || !mainWindow || mainWindow.isDestroyed() ||
      !deepWindows().some(w => w.webContents === e.sender)) return false
  return await deepWindow(mainWindow).ask({ op: 'failed', pair }) === true
})
ipcMain.handle('addons:deep:pages', (e, base: unknown) => deepUi(e) && typeof base === 'string'
  ? deepPages(deepWindows().map(deepWindow), base) : null)
ipcMain.handle('addons:deep:change', async (e, change: DeepChange) => {
  if (!deepUi(e) || typeof change?.addonId !== 'string' || typeof change.baseId !== 'string') return false
  // The package may have changed while the dialog was open. Recount pages after the trial.
  if (change.op === 'enable' || change.op === 'resume') {
    if (!change.pair) return false
    const fresh = await verifyInstalledDeep(change.addonId, change.baseId)
    if (!fresh.ok || fresh.source !== 'local' || !sameDeepPair(fresh.pair, change.pair) || !deepUi(e)) return false
  }
  const caller = deepWindows().find(w => w.webContents === e.sender)
  return !!caller && applyDeepChange(() => deepWindows().map(deepWindow), deepWindow(mainWindow!), change, deepWindow(caller))
})

// 主窗请跑一轮:只收目录名 + 运行身份 + 两个版本号(运行器再按磁盘核一遍;同一个请求在排 / 在跑就并进去);
// 插件拓展关着 / 不是主窗(只有主窗发起,别的窗口、Space 窗都不收,Codex 12-09)不跑
ipcMain.handle('addons:runSamples', (e, req: unknown) => {
  if (!isTrustedSender(e) || !addonSampleRunner || !mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return { result: 'unrunnable', reason: 'off', detail: 'not available here' }
  const r = (req && typeof req === 'object' ? req : {}) as Record<string, unknown>
  const str = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '')
  return addonSampleRunner.run({ folder: str(r.folder), id: str(r.id), version: str(r.version), baseVersion: str(r.baseVersion), baseData: r.baseData === true, ...addonSampleAdapterFields(r) })
})
// 「已并入原版」(插件拓展第 3 期 C5,addonAbsorbs.ts):主窗体检时问「plugins/<base> 这一版并入了 plugins/<addon> 没有」。
// 只收两个安装目录名(主进程现读两份 manifest、现算文件夹摘要);插件拓展关着 / 不是主窗 = 不知道
ipcMain.handle('addons:absorbs', async (e, req: unknown) => {
  const off = { baseVersion: '', addonVersion: '', addonPackage: '', verdict: { kind: 'unknown', reason: 'not available here' } }
  if (!isTrustedSender(e) || !pluginAddonsEnabled() || !mainWindow || mainWindow.isDestroyed() || e.sender !== mainWindow.webContents) return off
  const r = (req && typeof req === 'object' ? req : {}) as Record<string, unknown>
  // 读清单、算摘要和换上 / 换回 / 商店重装排同一把文件夹锁(读不到换到一半的目录;等不到锁 = 不知道)
  return checkAddonAbsorbedShared(join(forsionHomeDir(), 'plugins'), String(r.base ?? ''), String(r.addon ?? ''), { lock: pluginFolderLock })
})
// ── 让 Tangu 适配(插件拓展第 2 期第 6 步,addonRebase.ts):作业的事实在主进程;核对和样例共用样例实例、排同一个队。
// 动作只收主窗(卡上的按钮 / 主窗发起);列表和商店来源谁都能读(设置窗那一行的按钮状态、「本机适配过」标记)。
// 插件文件夹的写排一个队(按文件夹):商店安装 / 回退 / 卸载和「让 Tangu 适配」的换上 / 换回 / 收拾不同时动同一个文件夹
const pluginFolderLock = createFolderLock()
const addonRebase = sampleSandbox && addonSampleRunner ? createAddonRebase({
  folderLock: pluginFolderLock,
  forsionHome: forsionHomeDir,
  addonsEnabled: pluginAddonsEnabled,
  addonEngineEnabled: pluginAddonEngineEnabled,
  sandbox: sampleSandbox,
  enqueue: (fn) => addonSampleRunner.enqueue(fn),
  devRootOf: async (pluginId) => {
    const loads = readDevLoads(forsionHomeDir())
    for (const [pid, grant] of Object.entries(loads)) {
      if (grant.pluginId !== pluginId) continue
      const product = await getProduct(join(forsionWorkspaceDir(), 'Project'), pid, externalCreations(forsionHomeDir())).catch(() => null)
      if (product && isDevLoaded(loads, product)) { try { return realpathSync(product.root) } catch { return null } }
    }
    return null
  },
  gate: (m, folderId) => {
    const g = gateDesktopPlugin({ id: m.id, apiVersion: m.apiVersion, minAppVersion: m.minAppVersion, extends: m.extends, overlay: m.overlay }, app.getVersion(), { addons: true, selfId: folderId })
    return g.blocked ? `${g.blocked}${g.reason ? `: ${g.reason}` : ''}` : null
  },
  broadcast: (list: RebaseJob[]) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('addons:rebase:changed', list) },
  log: (m) => console.log(m),
}) : null
const rebaseMain = (e: Electron.IpcMainInvokeEvent): boolean => isTrustedSender(e) && !!addonRebase && !!mainWindow && !mainWindow.isDestroyed() && e.sender === mainWindow.webContents
const rebaseId = (v: unknown): string => (typeof v === 'string' && /^[a-f0-9]{16}$/.test(v) ? v : '')
ipcMain.handle('addons:rebase:list', (e) => (isTrustedSender(e) && addonRebase ? addonRebase.list() : []))
ipcMain.handle('addons:rebase:swapped', (e) => (isTrustedSender(e) && addonRebase ? addonRebase.swapped() : {}))
ipcMain.handle('addons:rebase:start', (e, req: unknown) => {
  if (!rebaseMain(e)) return { ok: false, code: 'off', error: 'not available here' }
  const r = (req && typeof req === 'object' ? req : {}) as Record<string, unknown>
  const str = (v: unknown, n = 200): string => (typeof v === 'string' ? v.slice(0, n) : '')
  const bases = Array.isArray(r.bases) ? r.bases.slice(0, 3).map((b) => ({ id: str((b as Record<string, unknown>)?.id, 64), version: str((b as Record<string, unknown>)?.version, 40) })) : []
  const reason = (['mismatch', 'data-changed', 'sample-failed', 'partial', 'confirm'] as const).find((x) => x === r.reason) ?? 'mismatch'
  return addonRebase!.start({ addonId: str(r.addonId), packageId: str(r.packageId, 64), name: str(r.name, 120), version: str(r.version, 40), source: r.source === 'dev' ? 'dev' : 'installed', folder: str(r.folder), bases, reason })
})
ipcMain.handle('addons:rebase:verify', (e, id: unknown, hooks: unknown) => {
  if (!rebaseMain(e) || !rebaseId(id)) return { error: 'not available here' }
  const list = Array.isArray(hooks) ? hooks.slice(0, 400).flatMap((x) => {
    const h = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
    return h && typeof h.kind === 'string' && typeof h.base === 'string' && typeof h.target === 'string'
      ? [{ kind: h.kind.slice(0, 40), base: h.base.slice(0, 64), target: h.target.slice(0, 300), ...(typeof h.stableId === 'string' && { stableId: h.stableId.slice(0, 300) }), ...(typeof h.selector === 'string' ? { selector: h.selector.slice(0, 300) } : {}), optional: h.optional === true }] : []
  }) : null
  return addonRebase!.verify(rebaseId(id), list ?? requiredHookBaseline(hooks))
})
ipcMain.handle('addons:rebase:swap', async (e, id: unknown, records: unknown) => {
  if (!rebaseMain(e) || !rebaseId(id)) return { ok: false, code: 'off', error: 'not available here' }
  const job = (await addonRebase!.list()).find((j) => j.id === rebaseId(id))
  const snapshot = job ? sanitizeRebaseRecords(records, job.addon.id) : null
  if (!snapshot && records != null) return { ok: false, code: 'io', error: 'The previous add-on records could not be kept.' }
  return addonRebase!.swap(rebaseId(id), snapshot)
})
ipcMain.handle('addons:rebase:restore', (e, id: unknown, why: unknown, detail: unknown) => (rebaseMain(e) && rebaseId(id)
  ? addonRebase!.restore(rebaseId(id), why === 'post-check' ? 'post-check' : 'user', typeof detail === 'string' ? detail.slice(0, 400) : undefined) : { ok: false, code: 'off' }))
ipcMain.handle('addons:rebase:report', (e, id: unknown, patch: unknown) => {
  if (!rebaseMain(e) || !rebaseId(id)) return null
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>
  const f = p.failure && typeof p.failure === 'object' ? (p.failure as Record<string, unknown>) : null
  return addonRebase!.report(rebaseId(id), {
    ...(typeof p.phase === 'string' ? { phase: p.phase as RebaseJob['phase'] } : {}),
    ...(typeof p.sessionId === 'string' ? { sessionId: p.sessionId } : {}),
    ...(typeof p.inbox === 'string' ? { inbox: p.inbox } : {}),
    ...(typeof p.noticed === 'string' ? { noticed: p.noticed } : {}),
    ...(f && typeof f.code === 'string' ? { failure: { code: f.code, ...(typeof f.detail === 'string' ? { detail: f.detail } : {}), ...(typeof f.tangu === 'string' ? { tangu: f.tangu } : {}) } } : {}),
  })
})
ipcMain.handle('addons:rebase:dismiss', (e, id: unknown) => (rebaseMain(e) && rebaseId(id) ? addonRebase!.dismiss(rebaseId(id)) : { ok: false }))
ipcMain.handle('addons:rebase:diff', (e, id: unknown) => (rebaseMain(e) && rebaseId(id) ? addonRebase!.diff(rebaseId(id)) : { error: 'not available here' }))
// 后续小包 G:记号因摘要算不出而留着的「就用现在这份」(⑥,只收主窗);商店重装时要写回的记录(⑩):谁都能读,写回后的 ack 收主窗和商店窗
// (重装在商店窗里点,MarketModal 在那里写回)
ipcMain.handle('addons:rebase:releaseStuck', (e, id: unknown) => (rebaseMain(e) && rebaseId(id) ? addonRebase!.releaseStuck(rebaseId(id)) : { ok: false, reason: 'unknown' }))
ipcMain.handle('addons:rebase:pendingRecords', (e) => (isTrustedSender(e) && addonRebase ? addonRebase.pendingRecords() : []))
ipcMain.handle('addons:rebase:ackPendingRecords', (e, id: unknown) => {
  const market = floatingTargets.get('market')?.builtin === 'market' ? floatingWindows.get('market') : undefined
  const fromUi = [mainWindow, market].some((w) => !!w && !w.isDestroyed() && e.sender === w.webContents)
  return isTrustedSender(e) && addonRebase && fromUi && rebaseId(id) ? addonRebase.ackPendingRecords(rebaseId(id)) : { ok: false, reason: 'unknown' }
})
const pluginStage = stageSandbox ? createPluginStage({
  forsionHome: forsionHomeDir,
  sandbox: stageSandbox,
  confirm: async (owner, plugins) => {
    showMainWindow()
    // ⚠️ 必须挂父窗(同 installFromSandbox):无父的 showMessageBox 在 mac 上冻住主循环;拿不到窗就当没同意
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
    if (!win) return false
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', title: mt('main.pluginStage.title'),
      message: mt('main.pluginStage.message', { name: owner.name }),
      detail: mt('main.pluginStage.detail', { plugins: plugins.length ? plugins.join(', ') : mt('main.pluginStage.none') }),
      buttons: [mt('main.pluginStage.allow'), mt('main.pluginStage.deny')], defaultId: 0, cancelId: 1, noLink: true,
    })
    return response === 0
  },
  startEngine: async (script, human) => {
    const parsed = parseStageScript(script)
    if ('error' in parsed) throw new StageError('fixture-invalid', `engine.json: ${parsed.error}`)
    let calendar: Record<string, unknown> | undefined
    if (human?.calendar !== undefined) {
      const cal = parseStageCalendar(human.calendar)
      if ('error' in cal) throw new StageError('fixture-invalid', cal.error)
      calendar = cal.data
    }
    const token = randomBytes(24).toString('base64url') // 舞台独有:回放服务只认它
    const e = await startStageEngine(parsed.script, { log: (m) => console.log(`[plugin-stage] ${m}`), token, ...(calendar ? { calendar } : {}) })
    return { ...e, token }
  },
  log: (m) => console.log(m),
}) : null
void STAGE_MESSAGES // 文案片段在 pluginStage.ts 注册
if (pluginStage) {
  // 插件 id 由宿主的插件入口(ctx.stage)填;插件代码和宿主同一个渲染层,这里只能按 id 认,所以主进程只收 id + 相对路径(见 pluginStage.ts)
  ipcMain.handle('pluginStage:exec', (e, pluginId: unknown, op: unknown, args: unknown) => {
    if (!isTrustedSender(e)) return { ok: false, code: 'error', error: 'untrusted sender' }
    return pluginStage.exec(String(pluginId), String(op), args && typeof args === 'object' ? args as Record<string, unknown> : {}, mainLocale())
  })
}

/** 遥测的其余接线(whenReady 里调一次):各窗渲染进程崩溃、引擎意外退出 / 首次就绪、每小时的内存与卡顿、渲染层的上报通道。 */
function installHostTelemetry(): void {
  // app 级:主窗、独立窗、Mini、浮窗一处都接到(各窗自己的 render-process-gone 只管自愈)
  // 已经在退出(托盘退出 / ⌘Q / 装更新重启)时进程跟着没了不算崩溃;Windows 结束会话被系统强杀的由 processGoneProps 认出来
  app.on('render-process-gone', (_e, _wc, d) => {
    const crash = isQuitting ? null : processGoneProps('renderer', d, uptimeS())
    if (crash) telemetry.emit('crash', crash)
  })
  if (PRODUCT.agentBackend && !SANDBOX) {
    const offReady = backend.onStatus((st) => {
      if (st.state !== 'ready') return
      telemetryStartup.engineReady(process.uptime() * 1000)
      offReady()
    })
    backend.onUnexpectedExit(({ code, signal, uptimeMs }) => {
      const crash = isQuitting ? null : engineExitProps(code, signal, Math.round(uptimeMs / 1000))
      if (crash) telemetry.emit('crash', crash)
    })
  }
  // 安装包更新器的阶段 → update(只报有结论的几步;见 telemetryHost.appUpdateProps)
  onUpdaterPhase((st) => {
    const props = appUpdateProps(st)
    if (props) telemetry.emit('update', props)
  })
  setInterval(() => {
    telemetry.flushCounts() // 本小时的 app_counts / command_use(先于 takeHour 清上限;这两类本身不受上限)
    const { longTasks } = telemetry.takeHour()
    let rssKb = 0
    try { for (const m of app.getAppMetrics()) rssKb += m.memory?.workingSetSize ?? 0 } catch { /* 拿不到就记 0 */ }
    telemetry.emit('perf', {
      kind: 'hourly',
      rssMb: Math.round(rssKb / 1024),
      heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
      longTasks,
    })
  }, 3_600_000).unref()
  // preload telemetryReport:渲染层报的种类见 shared/telemetryKeys 的 RENDERER_REPORT_KINDS,整形与封顶在 telemetryHost.shapeRendererReport。只进不出,没有读接口。
  ipcMain.on('host-telemetry:report', (e, kind: unknown, props: unknown) => {
    if (!isTrustedSender(e)) return
    telemetry.report(kind, props)
  })
}

// 退出收尾链(冲刷新同步 → 停后端 → app.exit)正在走:再按退出只等它,不重复收尾、不提前退(提前退会掐断还在推的改动)
let exitChain: Promise<void> | null = null
app.on('before-quit', (e) => {
  telemetry.flushCounts() // 本小时还没发的计数先交给 Extend(退出被拦下也无妨:之后的照常再攒)
  if (exitChain) { e.preventDefault(); return }
  // 第一件事:有插件说还没做完就拦下问(别先做下面那些收尾 —— 取消的话应用还要接着用)。
  // 托盘「退出」在 app.quit() 之前就把 isQuitting 置了 true:拦下时还原,否则取消后关窗就真关了
  if (quitGuards.intercept()) { e.preventDefault(); isQuitting = false; return }
  // 同步门禁(新 Extend 登记了退出检查才有;没有 = 下面照旧):在任何不可逆清理之前。先存编辑器、冲刷,再问引擎;
  // 「取消退出」= 宿主原样留着、什么都没清理;门禁自己出错不困住用户,照常退
  if (!syncGatePassed && syncQuitGate.has()) {
    e.preventDefault()
    if (syncGateChain) return
    syncGateChain = (async () => {
      await Promise.all([editorQuitSave.quit(), contentFlush.quit()])
      return syncQuitGate.run()
    })().then((go) => {
      syncGateChain = null
      if (go) { syncGatePassed = true; app.quit(); return }
      isQuitting = false
      quitGuards.reset()
      contentFlush.reset()
      editorQuitSave.reset()
    }, (err) => {
      syncGateChain = null
      console.warn('[quit-gate] failed, quitting as before:', (err as Error)?.message || err)
      syncGatePassed = true
      app.quit()
    })
    return
  }
  const savingSyncRecords = flushPendingSyncRecords()
  if (savingSyncRecords) {
    e.preventDefault()
    // Wait before teardown, then resume the normal native quit. An idle external
    // engine can otherwise let Electron exit while the recorder is still saving.
    exitChain = savingSyncRecords.catch(() => {}).then(() => {
      exitChain = null
      app.quit()
    })
    return
  }
  const engineState = backend.getStatus().state
  if (engineState !== 'ready' && engineState !== 'starting') {
    const savingEditors = editorQuitSave.quit()
    if (savingEditors) {
      e.preventDefault()
      exitChain = savingEditors.then(() => {
        exitChain = null
        app.quit()
      })
      return
    }
    // app.quit() re-enters before-quit synchronously. New sync records can defer it again.
    // Reset only after the call that reaches teardown returns, in case beforeunload cancels quit.
    queueMicrotask(() => editorQuitSave.reset())
  }
  isQuitting = true // 放行 window close 拦截(否则 hide 会吞掉退出)
  unitCompanion?.quitting() // 组织的 Unit 跟着个人一起退
  pluginDesktop?.persistNow() // 插件桌面小窗的位置(去抖里还没写的)
  for (const state of persistedDetached) {
    const win = detachedWindows.get(state.id)
    if (win && !win.isDestroyed()) state.bounds = win.getBounds()
  }
  saveDetachedState()
  // Unit 窗清单同理:同步记下此刻的位置大小再存一次(定时保存可能还没赶上;不可写就不写,见 saveUnitWindowState)
  for (const state of persistedUnitWindows) {
    const win = detachedWindows.get(`un_${state.unit}`)
    if (win && !win.isDestroyed()) state.bounds = win.getBounds()
  }
  saveUnitWindowState()
  for (const m of minis.values()) rememberMiniLayout(m) // 开着的 Mini 也记下(关窗事件在退出时不一定赶得上落盘)
  saveMiniLayouts()
  saveOpenMiniWindows()
  void pluginSandbox?.dispose() // 沙箱跟着退(它那头也会因控制通道断开自己退)
  void pluginStage?.dispose() // 舞台同理;回放服务一起关
  addonSampleRunner?.dispose(); void sampleSandbox?.dispose() // 拓展样例的沙箱同理
  globalShortcut.unregisterAll() // 释放 mini 全局快捷键
  miniAutoPanel?.stop(); miniAutoPanel = null
  computerUsePip.dispose() // 悬浮小画面跟着退,下次启动也不会回来(它从不落盘)
  approvalDelivery.stop() // P1-K3
  remoteSafety.dispose() // P1-K2:断活动流、注销急停热键、放掉强制防休眠(锁文件原样留着 = 锁跨重启)
  flushAllNoteEdits() // 活动日志:5 分钟合并窗口内未落盘的 note.edit 冲出去
  void computerHistory?.dispose() // 电脑历史:断订阅、缓冲同步落盘、state 改成非录制态(同步部分当场做完,不等返回的 promise)
  // 新同步还在静默期里的改动先推上去(最多等 5 秒;没有要推的 = null,不等)。要在停后端之前:合并、通知引擎都要它在
  const flushing = contentFlush.quit()
  // Save workspace .md tabs and pending drawing or database changes. app.exit skips unload events,
  // and even a plain quit skips React cleanup.
  const saving = editorQuitSave.quit()
  deferredEngineRestart.cancel() // 等着空闲再重启的那次作废:引擎这就停了
  // 优雅停后端(SIGTERM→5s→SIGKILL);停完再真正退出。发信号前写下 app_quit:在途任务记成 interrupted,下次打开接着做。
  const st = backend.getStatus().state
  if (flushing || saving || st === 'ready' || st === 'starting') {
    e.preventDefault()
    exitChain = Promise.all([flushing, saving])
      .then(() => { const now = backend.getStatus().state; return now === 'ready' || now === 'starting' ? backend.stop('app_quit') : undefined })
      .finally(async () => {
        await flushSyncRecords().catch(() => {}) // 关引擎期间交来的同步记录也落盘
        app.exit(0)
      })
    void exitChain
  }
})

app.on('window-all-closed', () => {
  // 关窗只是隐藏到托盘(见 createWindow 的 close 拦截),App 常驻后台。
  // 故此处不再 app.quit();退出统一走托盘「退出」或 mac Cmd+Q → before-quit。
})
