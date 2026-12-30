/** 引擎公共 API。app/视图/插件只从这里 import,不深入引擎内部文件。 */
export type {
  ViewDefinition,
  ViewProps,
  ViewLocation,
  DashboardCardSize,
  DashboardCardSurface,
  DashboardCardContext,
  DashboardCardDefinition,
  Leaf,
  Command,
  RibbonItem,
  RibbonMenuEntry,
  StatusItem,
  PluginContext,
  SpaceDefinition,
  SpaceIcon,
  SidebarDefaults,
  ViewForm,
  ViewForms,
} from './types'
export { label } from './types'

export { Shell } from './Shell'
export { startOpenDrag, viewCopyable, openViewSplit, copyOfView, endOpenDrag, hideDropCue, registerTabMenuItems, registerTabDropZone } from './WorkspaceHost'
export type { TabMenuItem, TabMenuProvider, TabDropZone } from './WorkspaceHost'
export { useViewModes, useViewModesOf, viewModesOf, viewModeTarget, nextViewMode, installViewModeCommands, inSingleColumnShell, ViewModeSwitch, ViewHead, VIEW_MODE_NEXT, useSegDir } from './viewModes'
export type { ViewModeOption, ViewModesSpec } from './viewModes'
export { openMainBesideThisTask, mainOpensBeside } from './openBeside'
export { SingleColumnHost, accountMenuRows, drawerPreview, useWideLayout, returnFromTrip, phonePageShown } from './SingleColumnHost'
export { listFirstNow, useListFirst, usePhoneForm } from './listFirst'
export { installPageSlideHost, pageSlideBack, useShownLeft } from './pageSlide'
export type { PageSlideHost, PageSlideDirection } from './pageSlide'
export { beginReturnTrip, returnTripOrigin, subscribeReturnTrip } from './listTrips'
export {
  installPhonePages, phonePagesInstalled, usePhonePage, phonePageNow, openPhonePage, closePhonePage, phoneAppsSpaceIds,
  frequentSpaceIds, storedFrequent, saveFrequent, subscribeFrequent, FREQUENT_MAX, PHONE_APPS, PHONE_ME, PHONE_GLYPHS,
  PHONE_CHATS_SPACE, PHONE_NOTES_SPACE,
} from './phoneDock'
export type { PhonePage } from './phoneDock'
export { phonePageItems, moreRowLabel } from './moreSheet'
export type { PhonePageItems } from './moreSheet'
export { dockPicks } from './spaceDock'
export { MiniColumnHost } from './MiniColumnHost'
export { useMiniChrome } from './miniChrome'
export type { MiniChromePicker } from './miniChrome'
export { supportsMiniPanel, setMiniMainHandler, showInMainPanel, setMiniViewRouter } from './miniPanel'
export type { MiniPanelDefinition, MiniViewTarget, MainPanelTarget } from './miniPanel'
export { UI_MODE, setUiMode, WINDOW_SPACE_ID, IS_VIEW_WINDOW } from './uiMode'
export type { UiMode } from './uiMode'
export { registerView, unregisterView, getView, allViews, subscribeViews } from './viewRegistry'
export { setLayoutViewAlias } from './viewAlias'
export { useWorkspace, activeMainPanel, scheduleWorkspaceSave, bootLayoutFellThrough, namedLayoutRestorable, liveLayoutOwner, savedLayoutRestorable, onLeafClose } from './workspaceStore'
export type { MainTab, SideTab } from './workspaceStore'
export { useCommandStore, addCommand, removeCommand, openCommandPalette, openCommandPicker, installHotkeys, commandHotkeyText, setCommandObserver, noteCommandUse, type CommandSource } from './commandRegistry'
export { useShortcuts, effectiveHotkey, eventToHotkey, formatHotkey, isMacPlatform, isPairHotkey, pairHotkeyOf, trackPair, MOD_PAIR } from './shortcutStore'
export { useRibbonStore, addRibbonIcon, removeRibbonIcon, setRibbonActions, RIBBON_RECENT_MAX, useDotted } from './ribbonRegistry'
/** 拖拽重排的公共语义(悬停谁就顶掉谁);侧栏等 app 层的可排序列表复用同一个,别再各写一份 splice。 */
export { moveTo, rankIds, pinFirst, ensurePinnedTopSeed, isRibbonEditable, PIN_TOP_DEFAULTS } from './ribbonRegistry'
export type { RibbonFolder, RibbonZone } from './ribbonRegistry'
export { useSpaceStore, registerSpace, unregisterSpace, setActiveSpace, setActiveSpaceCold, adoptSpaceLayoutCold, seedSpaceWindowLayout, resetSpaceLayouts, spaceLayoutsWereReset, BOOT_ACTIVE_SPACE_ID, getActiveSpace, spaceLayoutName, setSpacePinHandler, pinSpaceToHome, canPinSpaceToHome, openRedirectType, landOnMainPage } from './spaceRegistry'
export { isPinned } from './pinnedViews'
export type { PinnedViews } from './pinnedViews'
export { useNav, recordNav, remapNav, type NavRestoreContext } from './navStore'
export type { NavEntry } from './navStore'
export { useStatusStore, addStatusItem, removeStatusItem } from './statusRegistry'
export { setEdgeAccessory } from './edgeAccessory'
export { StatusBar, arrangeStatusItems } from './StatusBar'
export {
  loadLayout,
  saveLayout,
  saveNamedLayout,
  loadNamedLayout,
  listNamedLayouts,
  deleteNamedLayout,
  clearLayout,
} from './layoutPersist'
export type { PersistedPanel, LayoutBlob } from './layoutPersist'
/** 视口锚定的 fixed 浮层(右键菜单/补全/弹出层):自带 CSS zoom 反补偿 + 越界翻面。别再手写 left/top。 */
export { OverlayAt, useExitGhost, removeOverlayWithExit, useClampedMenu, clampMenu, keptPlacement, fitAnchored, followAnchor, useEdgeNudge, edgeNudge, edgeVertical, verticalClip, nestedPanelPlacement, nestedPanelTop, zoomOf, UI_ZOOM_EVENT } from './menuAnchor'
export type { NestedPanelPlacement } from './menuAnchor'
export type { AnchorOpts, FitAnchoredOpts, FollowOpts } from './menuAnchor'
// 液滴展开(DESIGN §3):小按钮长出贴着的面板。宿主组件(账号卡)用;插件暂不开放。
export { emergeDroplet } from './droplet'
export { openFloat, nearestAnchor, savedAnchor, registerSpaceFloatLayer, FLOAT_ANCHORS, FLOAT_SCOPES, FLOAT_ROLES } from './floatLayer'
export type { FloatScope, FloatAnchor, FloatRole, FloatOptions, FloatHandle } from './floatLayer'
export { SpaceFloatLayer } from './SpaceFloatLayer'
/** 统一打开入口(第三期):位置(layer)和样子(form)分开写;回落规则在 workspaceOpen.ts 头注。 */
export { linkPreviewEnabled, setLinkPreviewEnabled, previewSnapshot, subscribePreview, remapPreview, closePreview, type LinkMode } from './linkPreview'
export { canPreview, workspace, workspaceOpen, planOpen, dockFallback, setDesktopOpener, WORKSPACE_FORMS } from './workspaceOpen'
export type { OpenTarget, OpenOptions, OpenLayer, OpenResult, OpenPlan, OpenEnv, OpenFailure, ResolvedLayer, FloatOpenScope, DesktopOpener, BareDesktopResult } from './workspaceOpen'
export type { Droplet, DropletOptions } from './droplet'
/** 落点提示(拖动时的落点线 / 放进去的描边):换落点原地淡出淡入。见 dropIndicator.ts 顶注。 */
export { createDropIndicator, createsFixedContainingBlock, dropRetarget, dropHide,DROP_IN_MS, DROP_OUT_MS, land, landCancel, landWhenMoved, landOffset, dragGrab, releasePoint, LAND_MS } from './dropIndicator'
export type { DropIndicator, DropRect, DropShape, DropRetargetOptions, LandPoint, LandOptions } from './dropIndicator'
export { setEngineI18n, useEngineI18n, engineTr } from './i18nSeam'
/** 输入法组字守卫:面板输入框的 onKeyDown 第一行问它,组字中的 Enter/↑↓/Esc 归输入法(评审 G4-02)。 */
export { isImeKeyEvent } from './ime'
export { LCL_MESSAGES } from './engineMessages'
/** 骨架屏(list/document/chat 三变体)+ 面板级错误边界:加载分支/懒视图兜底统一用它,别再各写空白或转圈。 */
export { Skeleton, ViewErrorBoundary, skeletonVariantOf } from './Skeleton'
export type { SkeletonVariant } from './Skeleton'
/** Shared collapsed-rail / expanded-list table of contents for scrollable feature surfaces. */
export { FloatingToc, defaultFloatingTocItem, scrollToElement, cancelScrollToElement, SCROLL_TO_ELEMENT_EVENT } from './FloatingToc'
export type {
  FloatingTocElementSource,
  FloatingTocItemDescriptor,
  FloatingTocItemReader,
  FloatingTocOptions,
  FloatingTocProps,
} from './FloatingToc'
/** 对象层:对象类型 + 按类型登记的动作 + 执行层 + 共用菜单(仓根 docs/ToBeImproved/LCL对象动作统一方案_2026-11-07)。 */
export {
  registerObjectType, registerObjectAction, getObjectType, getObjectAction, objectInfo, objectActions, objectKey,
  executeAction, openObject, freezeRefs, buildObjectMenu, menuHasItems, setObjectHost, objectCaps, subscribeObjects,
  OBJECT_REASON, ACTION_GROUPS,
} from './objects'
export type {
  ObjectRef, ObjectInfo, ObjectIcon, OpenMode, Place, ObjectCaps, ObjectContext, ActionResult, ObjectTypeDefinition,
  ActionGroup, ConfirmRequest, ObjectAction, ObjectHost, FrozenRef, ObjectMenuRequest,
} from './objects'
export { claimObjectFocus, focusedObjects, subscribeObjectFocus } from './objectFocus'
export type { FocusedObjects, ObjectFocusClaim } from './objectFocus'
export { MenuSurface, MenuRows, openMenu, closeMenu, menuIsOpen, openObjectMenu, objectContextMenuHandler, useObjectMenu, bindObject } from './objectMenu'
export type { MenuAt, OpenMenuRequest, ObjectMenuBinding } from './objectMenu'
export { setDetachApi, getDetachApi, spaceOpensElsewhere } from './detachSeam'
export type { DetachApi, ViewRef } from './detachSeam'

export type { ExtendViewController, ExtendViewOptions, ExtendViewHandle, ExtendViewSide, ExtendViewCloseReason } from './extendView'
export { ExtendViewHost } from './ExtendViewHost'

export { contentStorageKey } from './contentStorageScope'
export { mountLineSelection } from './lineSelection'
export { createTextAnchor, rangeAnchor, rectAnchor } from './textAnchor'
export type { TextAnchor, TextAnchorOptions, AnchorRect, AnchorMeasure } from './textAnchor'
export type { LineSelectionOptions, LineSelectionHandle } from './lineSelection'

export { switchSpace, setSpaceBarOrder, spaceSwitchDirection, type SpaceSwitchMotion } from './spaceTransition'
export { SPRING_PAGE, SPRING_ROW, reducedMotion, springAt, springEasing, springMotion, type Spring } from './spring'
export { openPanel, stretchOpen, fadeScaleOpen, motionTheme, MOTION_THEME_IDS, type MotionThemeId } from './panelMotion'
export { useSubPanelFlow } from './subPanelFlow'
export { flowThumb, useSegFlow, useKnobFlow } from './segFlow'

/** Optional native presentation hosts (Android Compose). Absent host ⇒ callers keep their web UI. */
export {
  installNativeSheetPresenter, nativeSheetPresenter, presentNativeMenu, presentNativeChecklist, presentNativePrompt, presentNativeConfirm,
  pickNativeCtxItem, runNativeCtxMenu, readNativeTheme, menuResult, checklistResult, promptResult, confirmResult, clipNativeText, NATIVE_MENU_MAX_ITEMS,
  nativeSheetUp, holdNativeSheetUp, whileNativeSheetUp, bindNativeSheetMark, watchNativeSheet,
} from './nativeSheet'
export type {
  NativeSheetTheme, NativeSheetRequest, NativeSheetPayload, NativeSheetPresenter, NativeSheetOutcome,
  NativeMenuRequest, NativeMenuSection, NativeMenuItem, NativeMenuTrailing, NativeMenuResult, NativeMenuSearch,
  NativeChecklistRequest, NativeChecklistResult, NativePromptRequest, NativePromptResult, NativeConfirmRequest, NativeConfirmResult, NativeCtxItem,
} from './nativeSheet'
export { runNativeSheetMenu, openNativeSheetMenu, useNativeSheetMenu } from './nativeSheetMenu'
export type { SheetMenu, SheetMenuSection, SheetMenuItem } from './nativeSheetMenu'
export { installNativeSelect } from './nativeSelect'
export type { NativeSelectOptions } from './nativeSelect'
export { renderNativeIcons } from './nativeIcon'
export type { NativeIcon, NativeIconSource, NativeVectorPath } from './nativeIcon'
export {
  installNativeChromeHost, nativeChromeInstalled, useNativeChromeInstalled, setNativeChromeShell,
  claimNativeChrome, useNativeChromeClaim, dispatchNativeChromeAction, nativeChromeState,
  nativeChromeDrawsSpaces, useNativeChromeSpaces, dispatchNativeChromeSpace, nativeHaptic, nativeHapticAvailable,
  useNativeChromeExtras, nativeChromeExtras, subscribeNativeChromeExtras, nativeRailCells, NATIVE_RAIL_WIDTH,
} from './nativeChrome'
export type {
  NativeChromeAction, NativeChromeState, NativeChromeShellState, NativeChromePageState, NativeChromeHiddenState,
  NativeChromeHost, NativeChromeClaim, NativeChromeClaimHandle, NativeChromeShellLabels, NativeChromeShellHandlers,
  NativeChromeSpace, NativeHaptic, NativeChromeExtras, NativeChromePageAction, PhoneGlyph,
} from './nativeChrome'

export type { ViewLayoutHints } from './layoutCoordinator'
export { layoutCoordinator } from './layoutCoordinator'
export type { ViewLayoutHandle, ViewLayoutState } from './viewLayout'
export { createViewLayout } from './viewLayout'
export { moveMenuFocus, claimMenuSession, useMenuSession, MenuBranch, inMenu } from './menuController'
export { setMediaHost, mediaCapabilities, mediaForOwner } from './media'
export type { MediaRef, MediaRequest, MediaSelection, MediaTracks, MediaFeature, MediaFailure, MediaState, MediaCommand, MediaSession, MediaHost } from './media'
