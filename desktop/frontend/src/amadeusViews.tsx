import { MobileSheet } from './components/MobileSheet'
import { LibraryLinks } from './views/Library'
import { vaultKindOf, vaultScopeKey } from '@amadeus/store/vaultKind'
import { Image as CoverImageIcon, Smile as PageSmileIcon } from 'lucide-react'
import { Lock as LockIcon } from 'lucide-react'
import { History as HistoryIcon } from 'lucide-react'
import { Check, Type, CircleAlert, RotateCw, X as XIcon } from 'lucide-react'
import { UploadRing } from '@lcl/components'
import { forgetUpload, retryUpload, uploadFraction, useUploads } from './services/uploads'
/** Amadeus Space 的引擎视图 —— 外壳用 Tangu 原生 UI 重建(复刻侧栏 t2s- 视觉 + base.css 的 .ctx-menu),
 *  只复用 Amadeus 的数据层(pageStore)与块编辑器内核(PageView/Milkdown)。
 *  左 笔记库 / 主 编辑器 / 右 大纲·反链。除编辑器(块组件用 Amadeus 契约 token,需 .am-app+bridge)外,
 *  外壳直接用 Tangu token/类 → 与 Tangu Desktop 一致,并随其换肤/明暗同步。 */
import { Fragment, type ReactNode, type CSSProperties, type RefObject, type DragEvent as RDragEvent, type MouseEvent as RMouseEvent, type ClipboardEvent as RClipboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { handledLocate, useTreeLocate } from './amadeusLocate' // 跨视图定位信号(面包屑 / 双链右键「在左栏中定位」)
import {
  SquarePen, FolderOpen, Folder, FolderPlus, Plus, MoreHorizontal, Pencil, Trash2, BookOpen, BookMarked,
  ChevronRight, Search, Code2, Eye, Star, StarOff, Paperclip, FileDown, FileImage,
  Database, FileText, Share2, Cloud, CloudOff, Pin, PenTool, Upload, LayoutDashboard,
  RefreshCw, FolderInput, Scissors, ClipboardPaste, CopyPlus, FileInput, ListChecks, Undo2, Redo2, ChevronsDown, Frame, ListIndentDecrease, ListIndentIncrease, Copy, Monitor, FolderSync, FolderMinus,
  ArrowLeft, Globe2, Link2, LogOut, Notebook, Users,
} from 'lucide-react'
import { useApp } from './stores/appStore'
import { useVisualTheme as useTheme } from './stores/themeStore'
import { requestLink } from '@amadeus/lib/linkRequest'
import { flushNoteForReplace, isMountedLegacyMirror, activePageScope, birthNavGuard, claimTitleFocus, disposePageScope, MAIN_SCOPE, onNotePathGone, pageStoreFor, PageScopeCtx, setActivePageScope, useActivePageScope, usePageScope, usePageStore, useScopedPageStore } from '@amadeus/store/pageStore'
import { closingSavesFor, retireUnifiedPath, insertFilesForPath, pathHit, unifiedInsertMarkdown } from '@amadeus/unified/lifecycle'
import { treeRefBlocks } from '@amadeus/unified/treeRefDrop'
import { appendPageRow } from '@amadeus/unified/turnPageLinks'
import { ReadingModeButton, type ReadingModeControl } from '@amadeus/unified/ReadingSurface'
import { canExportPdf, canRevealInFileManager } from '@amadeus/lib/hostCaps'
import { noteOwnership } from '@amadeus/lib/noteOwnership'
import { canPageHistory } from '@amadeus/lib/hostCaps'
import { PageHistoryHost } from '@amadeus/unified/pageHistory'
import { useMobileBackClose } from '@amadeus/lib/mobileBack'
import { onNoteLockChange, readNoteLocked } from '@amadeus/unified/viewMemory'
import { readForRemount, switchNoteLock, toastLockFailed } from '@amadeus/unified/noteLock'
import { noteMarkdownBody } from '@amadeus/unified/copyMarkdown'
import { PAGE_TOGGLE_ICON, PageStyleMenuItems, pageStyleAttrs, pageStyleEntries, setNotePageStyle, useNotePageStyle, type PageStyleEntry } from '@amadeus/unified/pageStyle'
import { editorModeOf, useUiOverlay } from './amadeusOverlayStore'
import { useUiStore } from '@amadeus/store/uiStore'
import { amadeus } from '@amadeus/api'
import { CloudFileOpenProgress, downloadPercent, type FileOpenProgress } from '@amadeus/components/CloudFileOpenProgress'
import { currentPlatform } from './services/platform'
import { OnlineVaultNotice } from './components/OnlineVaultNotice'
import { LocalVaultButton } from './amadeusVaultMenu'
import { UnifiedPage, type UnifiedHistory } from '@amadeus/unified/UnifiedPage'
import { SEG_SLOT } from '@amadeus/unified/CanvasModeSeg'
import { NoteFloatingToc } from '@amadeus/unified/NoteFloatingToc'
import { NoteCover, CoverPicker, IconPicker, randomEmoji, useActiveCover, UNTITLED_RE } from '@amadeus/chrome/pageChrome'
import { readVerdict, routeNote, type RouteDecision } from '@amadeus/unified/router'
import { beginNoteSwitchTiming, markNoteSwitchTiming, type NoteSwitchTiming } from '@amadeus/unified/noteSwitchTiming'
import { upgradeV4Enabled } from '@amadeus/lib/upgradeV4'
import { cursorFromSource, setModeCursor, sourceOffsetFor, takeModeCursor } from '@amadeus/lib/modeCursor'
import { importToPage, importToFolder, pasteImagesToPage, filesFromHostPaths, folderUploadKey, useFolderUploads } from './amadeusImport'
import { usePluginStore, findFileType, matchFileType, fileTypeBaseName } from '@amadeus/plugins/pluginStore'
import { resolveIcon } from '@amadeus/components/icons'
import { ensureAmadeusReady } from './amadeusPlugins'
import { AmadeusPropertiesPanel } from './amadeusProperties'
import { useAmadeusPrefs } from './amadeusPrefs'
import type { TrashEntry } from '@amadeus-shared/ipc'
import { TRASH_DAY_CHOICES, trashExpiry, type TrashPolicy } from '@amadeus-shared/trashPolicy'
import { SelectField } from './components/SelectField'
import type { AmadeusSyncStatus } from './types'
import { revealNoteSubpath, openNote, openDb, createDrawing, createDashboard, createNotebook, openSearch, trackWebNoteRead } from './amadeusNav'
import { openTutorial } from './amadeusTutorial'
import { canUploadToNote } from './amadeusNoteBar'
import { printClone } from '@amadeus/lib/printClone'
import { openManual } from './amadeusManual'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { isDashboardPath } from '@amadeus-shared/dashboard'
import { isNotebookPath, notebookName, notebookOfPage } from '@amadeus-shared/notebook'
import { REF_MIME, PATHS_MIME, setChatRefDrag } from './components/chatDragRef'
import { newTabOf, useItemSelect, useSelectionFollowsActive } from './views/itemSelect'
import { AmadeusSearchView, AmadeusTagsView, useSearchSeed } from './amadeusPanels'
import { loadNotesPhoneTab, saveNotesPhoneTab, type NotesPhoneTab } from './notesPhoneTab'
import { askString } from '@amadeus/components/askString'
import { retargetEditorLeaves } from '@amadeus/lib/noteRename'
import { renameDraft, renameVaultEntry } from '@amadeus/lib/entryRename'
import { emptyDb, serializeDb } from '@amadeus-shared/db/schema'
import { useRecentViews } from './recentViews'
import { buildTree, mergeFdNotes, type TreeNode } from '@amadeus/lib/pageTree'
import { fdDirOf, isNoteMd } from '@amadeus/lib/fd'
import { useSectionOpen } from '@amadeus/lib/sectionOpen'
import { folderPadLeft, rowPadLeft } from '@amadeus/lib/treeIndent'
import { compile, parsePageSource } from '@amadeus-shared/compiler'
import { recordNav, getView, useWorkspace, useSpaceStore, activeMainPanel, Skeleton, zoomOf, UI_MODE, startOpenDrag, inSingleColumnShell } from '@lcl/engine'
import { useNoteOutline } from '@amadeus/lib/activeNote'
import { isCoarsePointer } from './touch'
import type { ViewProps } from '@lcl/engine'
import { ShareTables } from '@amadeus/blocks/database/EmbeddedDatabase'
import { PageView, focusBody } from '@amadeus/components/PageView'
// 移动端块面板的清单与落点(与桌面 slash 菜单同一份真源,见 MarkdownBlock)。
import { useAllSlashItems, getFocusedBlockApply, type SlashItem } from '@amadeus/blocks/markdown/MarkdownBlock'
import { withSuggestedGroup } from '@amadeus/blocks/markdown/slashSuggested'
import { hrefKind } from '@amadeus/blocks/markdown/linkHref'
import { CloudVaultPanel, OnlineVaultSwitcher, useOnlineVaultLibraries } from './components/CloudVaultPanel'
import { PresenceDots } from './components/PresenceDots'
import { NotesLinkCard, NotesLinkRow } from './components/NotesLink'
import { ShareCard } from './components/ShareCard'
import { ShareStatus } from './components/ShareStatus'
import { useCanShare } from './stores/shareTarget'
import { tipProps, tipT, fsTipLines, type TipLines } from './hoverTip'
import { useEntrySync, ensureEntrySyncSubscribed, isSyncedEntry, cloudPathFor, localPathFor } from './stores/entrySyncStore'
import { receivedShareOnlineTarget } from './amadeus/openReceivedShare'
import { useWatchMirrorRetirement } from './sync/v2/mirrorRetirement'
import { foreignVaultOwner, refreshAfterLeave, useSharedVault } from './stores/sharedVaultStore'
import { byExpiry, daysUntil } from './amadeus/lib/shareState'
import type { AmadeusPageShare, AmadeusSharedItem } from './types'
import { openCloudSyncDialog, HeldSyncNotice } from './components/CloudSyncDialog'
import { VaultSyncChip } from './sync/VaultSyncChip'
import { entryLabel, entrySyncState, runEntry, useV2EntrySync } from './sync/v2/entries'
import { useLegacySync, useSyncMode } from './sync/v2/mode'
import { openSyncSettings } from './sync/v2/openSyncSettings'
import { useVaultSyncRaw } from './sync/vaultSyncStore'
import './components/syncSettingsMessages'
import { track } from './achievements/store'
import { act } from './activity/log'
import '@amadeus/blocks' // 注册内置块类型(markdown→Milkdown);缺此 side-effect 导入则块显示「未知块类型」
import './styles/sidebar2.css' // t2s- 侧栏样式(通常已随 SessionsView 全局加载;显式引入以防独立挂载)
import { useMenuSession, moveMenuFocus, MenuSurface, MenuRows, OverlayAt, buildObjectMenu, openMenu, useListFirst, useNativeChromeExtras, useNativeSheetMenu, usePhoneForm, useRibbonStore, type SheetMenu, type SheetMenuItem } from '@lcl/engine'
import { fileKind, installNoteObject, noteRef, noteSheetRows, openVaultEntry } from './objects/note'
import { confirmedDelete, deleteNoteFlow } from './noteDelete'
import { revealInTree } from './services/marketContent'
import { FolderPickerDialog } from '@amadeus/components/Dialogs'
import { vaultClipboardPath } from './lib/vaultClipboardPath'
import { canTransfer, clearNoteClip, markNotes, pasteNotes, useNoteClipboard } from './noteClipboard'
import { SidebarRow } from './components/SidebarRow'
import { ListChips, ListFab, ListHint, ListSection, PullHint, SwipeRow, closeOtherSwipes, dayBucket, usePullToSearch, withSections, type SwipeAction } from './components/phoneList'
import { useQuickFind } from './quickFind'
import { formatRowTime } from './format/time'
import { parentOf, rowDropTarget, dropKeyOf, takesHostPaths } from './views/treeDrop'
import { FILE_VIEW_PARAM } from './viewFileMatch'
import { windowKind } from './windowKind'
import { registerMessages, translate, useI18n } from './i18n'
import { ipcErrorText } from './ipcError'
import { useVaultRelParam } from './views/vaultRelParam'
import { AnimatedCollapse } from './components/AnimatedUI'

registerMessages({
  'treeMenu.new': { zh: '新建', en: 'New' },
  'treeMenu.expand': { zh: '展开文件夹', en: 'Expand folder' },
  'treeMenu.collapse': { zh: '折叠文件夹', en: 'Collapse folder' },
  'treeMenu.organize': { zh: '移动与整理', en: 'Move and organize' },
  'treeMenu.more': { zh: '更多操作', en: 'More actions' },
  'treeMenu.move': { zh: '移动到…', en: 'Move to…' },
  'treeMenu.refresh': { zh: '刷新', en: 'Refresh' },
  'amxv.upload.retry': { zh: '重试', en: 'Retry' },
  'amxv.upload.remove': { zh: '移除', en: 'Remove' },
  'amxv.notebookPages': { zh: '{n} 页', en: '{n} pages' },
  'amxv.newBaseFailed': { zh: '新建多维表失败：{e}', en: 'Could not create the database: {e}' },
  'amxv.copyFailed': { zh: '复制失败：{e}', en: 'Copy failed: {e}' },
  'amxv.fileCreatorFailed': { zh: '「{label}」失败：{e}', en: '“{label}” failed: {e}' },

  'amxv.trash.title': { zh: '回收站', en: 'Trash' },
  'amxv.trash.entryTip': { zh: '查看回收站（删除的笔记/文件可恢复）', en: 'Open the trash (deleted notes and files can be restored)' },
  'amxv.trash.confirmEmpty': { zh: '清空回收站？其中内容将永久删除。', en: 'Empty the trash? Everything in it is deleted permanently.' },
  'amxv.trash.emptyAction': { zh: '清空', en: 'Empty' },
  'amxv.trash.origin': { zh: '原位置：{path}', en: 'Original location: {path}' },
  'amxv.trash.restore': { zh: '恢复', en: 'Restore' },
  'amxv.trash.confirmDelete': { zh: '彻底删除「{name}」？不可恢复。', en: 'Permanently delete “{name}”? This cannot be undone.' },
  'amxv.trash.autoClean': { zh: '自动清理', en: 'Automatic cleanup' },
  'amxv.trash.autoHint': { zh: '到期后彻底删除，不能恢复。这台设备上的所有本机智库都按这个设置。', en: 'Expired items are deleted permanently. This applies to every local vault on this device.' },
  'amxv.trash.afterDays': { zh: '删除 {n} 天后', en: '{n} days after deletion' },
  'amxv.trash.never': { zh: '从不', en: 'Never' },
  'amxv.trash.daysLeft': { zh: '还剩 {n} 天', en: '{n} days left' },
  'amxv.trash.dayLeft': { zh: '还剩 1 天', en: '1 day left' },
  'amxv.trash.expiring': { zh: '即将清理', en: 'Clearing soon' },
  'amxv.trash.saveFailed': { zh: '没能保存自动清理的设置', en: 'Could not save the cleanup setting' },
  'amxv.trash.emptyHint': { zh: '回收站是空的。', en: 'The trash is empty.' },

  'amxv.missing.title': { zh: '当前库里没有这篇笔记', en: 'This note is not in the current vault' },
  'amxv.missing.sub': { zh: '「{path}」不在当前库里 —— 它可能属于另一个智库或另一侧（本地/云端）、已改名或已删除。这里不会替你新建同名空文件。', en: '“{path}” is not in the current vault. It may belong to another vault or the other side (local/cloud), or it was renamed or deleted. No empty file is created in its place.' },
  'amxv.missing.close': { zh: '关闭标签页', en: 'Close tab' },
  'amxv.pluginFile.title': { zh: '这个文件归插件管理', en: 'This file belongs to a plugin' },
  'amxv.pluginFile.sub': { zh: '「{path}」是某个插件的专属格式，而那个插件没有安装或没有启用。当成笔记来编辑会改坏它的格式，所以这里不打开；启用对应的插件后再打开它。', en: '“{path}” is in a plugin’s own format, and that plugin is not installed or not enabled. Editing it as a note would break the format, so it is not opened here. Enable the plugin, then open the file again.' },

  'amxv.sec.starred': { zh: '收藏', en: 'Starred' },
  'amxv.sec.collections': { zh: '集合', en: 'Collections' },
  'amxv.sec.searchTip': { zh: '搜索：{q}', en: 'Search: {q}' },
  'amxv.sec.removeCollection': { zh: '移除集合', en: 'Remove collection' },
  'amxv.sec.sharedByMe': { zh: '我共享的', en: 'Shared by me' },
  'amxv.shared.people': { zh: '{n} 人', en: '{n} joined' },
  'amxv.shared.waiting': { zh: '等人加入', en: 'Waiting to join' },
  'amxv.shared.published': { zh: '已发布', en: 'Published' },
  'amxv.shared.dueToday': { zh: '今天到期', en: 'Ends today' },
  'amxv.shared.dueTomorrow': { zh: '明天到期', en: 'Ends tomorrow' },
  'amxv.shared.dueInTwo': { zh: '后天到期', en: 'Ends in 2 days' },
  'amxv.shared.otherVault': { zh: '这一页在另一个智库里，切过去再打开', en: 'This page is in another vault. Switch to it first.' },
  'amxv.shared.open': { zh: '打开', en: 'Open' },
  'amxv.shared.copyLink': { zh: '复制页面链接', en: 'Copy page link' },
  'amxv.shared.linkCopied': { zh: '已复制页面链接', en: 'Page link copied' },
  'amxv.shared.leave': { zh: '退出共享', en: 'Leave share' },
  'amxv.shared.leaveConfirm': { zh: '退出「{title}」的共享？之后要对方重新邀请才能回来。', en: 'Leave "{title}"? You\'ll need a new invitation to come back.' },
  'amxv.shared.left': { zh: '已退出共享', en: 'You left the share' },
  'amxv.shared.leaveFailed': { zh: '退出失败，请重试', en: 'Could not leave. Try again.' },
  'amxv.shared.backToMine': { zh: '回到我的智库', en: 'Back to my vault' },
  'amxv.shared.vaultOf': { zh: '{name}的智库', en: "{name}'s vault" },
  'amxv.sec.sharedWithMe': { zh: '与我共享', en: 'Shared with me' },
  'amxv.sec.pinned': { zh: '置顶', en: 'Pinned' },
  'amxv.sec.cloudSync': { zh: '云同步', en: 'Cloud sync' },
  'amxv.sec.cloudWorkspace': { zh: 'Cloud工作区', en: 'Cloud vault' },
  'amxv.role.viewer': { zh: '只读', en: 'Read-only' },
  'amxv.role.editor': { zh: '可编辑', en: 'Can edit' },
  'amxv.cloudsync.hint': { zh: '拖入笔记/文件，或右键条目「开启云同步」', en: 'Drag notes or files here, or right-click an item and choose “Turn on cloud sync”' },

  'amxv.skip.tooLarge': { zh: '超过云端单文件上限，云端不收', en: 'Over the cloud file size limit — the cloud will not accept it' },
  'amxv.skip.assetMissing': { zh: '云端缺失', en: 'Missing in the cloud' },
  'amxv.skip.summary': { zh: '⚠ {n} 项未同步{extra}，悬停看明细', en: '⚠ {n} item(s) not synced{extra} — hover for details' },
  'amxv.skip.tooLargeNote': { zh: '（有文件超过云端单文件上限：笔记 5MB，附件随会员档位）', en: ' (some files are over the per-file cloud limit: 5 MB for notes, plan-based for attachments)' },
  'amxv.cloud.dotTitle': { zh: '云端「{name}」', en: 'Cloud “{name}”' },
  'amxv.cloud.skippedCount': { zh: '{n} 项跳过', en: '{n} skipped' },
  'amxv.cloud.heldCount': { zh: '{n} 篇等你定', en: '{n} to review' },
  'amxv.cloud.notEnabled': { zh: '尚未开启云同步', en: 'Cloud sync is not on yet' },
  'amxv.cloud.missing': { zh: '{path}（已不存在）', en: '{path} (no longer exists)' },
  'amxv.cloud.disableTip': { zh: '关闭云同步（云端副本保留）', en: 'Turn off cloud sync (the cloud copy is kept)' },

  'amxv.empty': { zh: '空', en: 'Empty' },
  'amxv.syncNotArrived': { zh: '同步内容尚未到达', en: 'Synced content has not arrived yet' },
  'amxv.vault.thisDevice': { zh: '本机', en: 'This device' },
  'amxv.vault.devicesTitle': { zh: '在同步这个库的设备：{list}', en: 'Devices syncing this vault: {list}' },
  'amxv.vault.deviceSince': { zh: '{name}（{since} 起）', en: '{name} (since {since})' },
  'amxv.menu.vaultSectionOn': { zh: '设为同步库分区', en: 'Show as synced vault' },
  'amxv.menu.vaultSectionOff': { zh: '不再作为同步库分区', en: 'Stop showing as synced vault' },
  'amxv.vaultSection.failed': { zh: '没能更新同步库分区：{e}', en: 'Could not update the synced vault section: {e}' },
  'amxv.searchNotes': { zh: '搜索笔记', en: 'Search notes' },
  // 手机的整屏列表(布局「二」)
  'amxv.phone.tabs': { zh: '笔记分类', en: 'Note lists' },
  'amxv.phone.tab.recent': { zh: '最近', en: 'Recent' },
  'amxv.phone.tab.tree': { zh: '文件夹', en: 'Folders' },
  'amxv.phone.tab.boards': { zh: '白板', en: 'Whiteboards' },
  'amxv.phone.tab.tags': { zh: '标签', en: 'Tags' },
  'amxv.phone.noRecent': { zh: '还没有最近打开的笔记', en: 'No recently opened notes yet' },
  'amxv.phone.noBoards': { zh: '还没有白板', en: 'No whiteboards yet' },
  'amxv.phone.new': { zh: '新建', en: 'New' },
  'amxv.phone.hint': { zh: '向左滑动一行：收藏、重命名、删除。长按右下角的按钮：新建白板、文件夹等。', en: 'Swipe a row left to star, rename or delete it. Press and hold the button at the bottom right for a new whiteboard, folder and more.' },
  'amxv.noMatches': { zh: '没有匹配的笔记', en: 'No matching notes' },
  'amxv.openVaultHint': { zh: '打开一个智库文件夹开始。', en: 'Open a vault folder to get started.' },
  'amxv.cloudVault': { zh: '云端智库', en: 'Cloud vault' },
  'amxv.cloudVaultTip': { zh: '云端智库（切换 / 成员 / 分享）', en: 'Cloud vault (switch / members / sharing)' },
  'amxv.vaultNamed': { zh: '智库 · {name}', en: 'Vault · {name}' },
  'amxv.openVault': { zh: '打开智库', en: 'Open vault' },
  'amxv.folder.actions': { zh: '文件夹操作', en: 'Folder actions' },
  'amxv.folder.newNoteHere': { zh: '在此文件夹新建笔记', en: 'New note in this folder' },
  'amxv.renameFolder': { zh: '重命名文件夹', en: 'Rename folder' },

  'amxv.menu.rename': { zh: '重命名', en: 'Rename' },
  'amxv.menu.newSubfolder': { zh: '新建子文件夹', en: 'New subfolder' },
  'amxv.menu.publishFolder': { zh: '发布此文件夹（公开链接）', en: 'Publish this folder (public link)' },
  'amxv.menu.exportPdf': { zh: '导出为 PDF', en: 'Export as PDF' },
  'amxv.menu.exportCanvas': { zh: '导出为 JSON Canvas', en: 'Export as JSON Canvas' },

  'amxv.publish.done': { zh: '文件夹已发布，公开链接已复制（任何人可只读浏览）', en: 'Folder published — the public link is copied (anyone can read it)' },
  'amxv.publish.quota': { zh: '发布页数已达套餐上限', en: 'You have reached your plan limit for published pages' },
  'amxv.publish.ownerOnly': { zh: '只有库所有者能发布', en: 'Only the vault owner can publish' },
  'amxv.publish.notUploaded': { zh: '云端尚未找到此文件夹，请等待同步完成后重试', en: 'This folder is not in the cloud yet. Wait for sync to finish and try again.' },
  'amxv.publish.failed': { zh: '发布失败', en: 'Publishing failed' },

  'amxv.mbar.insertBlock': { zh: '插入块', en: 'Insert block' },
  'amxv.uploadToPage': { zh: '上传文件到本页', en: 'Upload files to this note' },
  'amxv.mbar.toDocument': { zh: '切换到文档', en: 'Switch to document' },
  'amxv.mbar.toCanvas': { zh: '切换到画布', en: 'Switch to canvas' },
  'amxv.mbar.undo': { zh: '撤销', en: 'Undo' },
  'amxv.mbar.redo': { zh: '重做', en: 'Redo' },
  'amxv.mbar.outdent': { zh: '减少缩进', en: 'Outdent' },
  'amxv.mbar.indent': { zh: '增加缩进', en: 'Indent' },
  'amxv.moreActions': { zh: '更多操作', en: 'More actions' },
  'amxv.mbar.hideKeyboard': { zh: '收起键盘', en: 'Hide keyboard' },

  'amxv.title.changeIcon': { zh: '更换/移除页面图标', en: 'Change or remove the page icon' },
  'amxv.title.addIcon': { zh: '添加图标', en: 'Add icon' },
  'amxv.title.placeholder': { zh: '无标题', en: 'New page' },
  'amxv.title.addCover': { zh: '添加封面', en: 'Add cover' },

  'amxv.pdf.exported': { zh: '已导出 PDF:{path}', en: 'PDF exported: {path}' },
  'amxv.pdf.exportFailed': { zh: '导出 PDF 失败：{e}', en: 'PDF export failed: {e}' },
  'amxv.pin': { zh: '置顶', en: 'Pin' },
  'amxv.unpin': { zh: '取消置顶', en: 'Unpin' },
  'amxv.shareOrPublish': { zh: '共享 / 发布', en: 'Share / publish' },
  'amxv.toVisualLong': { zh: '切换到可视编辑（所见即所得）', en: 'Switch to visual editing (WYSIWYG)' },
  'amxv.toVisual': { zh: '切换到可视编辑', en: 'Switch to visual editing' },
  'amxv.toSource': { zh: '切换到源码 Markdown', en: 'Switch to Markdown source' },
  'amxv.retry': { zh: '重试', en: 'Retry' },
  'amxv.welcome.loadFailed': { zh: '📓 笔记加载失败', en: '📓 Could not load the note' },
  'amxv.welcome.title': { zh: '📓 笔记', en: '📓 Notes' },
  'amxv.welcome.pickNote': { zh: '从左栏选一篇笔记开始，或新建一篇。', en: 'Pick a note in the sidebar to get started, or create a new one.' },
  'amxv.welcome.noVault': { zh: '把任意文件夹选作你的智库就能开写 —— 所见即所得，像 Obsidian 一样用双链把想法连起来。', en: 'Choose any folder as your vault and start writing — WYSIWYG editing, with Obsidian-style wikilinks to connect your ideas.' },
  'amxv.welcome.tutorial': { zh: '使用教程', en: 'Tutorial' },
  'amxv.welcome.manual': { zh: '使用手册', en: 'User manual' },
  'amxv.welcome.openVaultFolder': { zh: '打开智库文件夹', en: 'Open a vault folder' },
  'amxv.welcome.tip1': { zh: '引用其它笔记，自动生成反向链接', en: 'links to another note, and backlinks are generated automatically' },
  'amxv.welcome.tip2': { zh: '拖入图片 / 文件直接插入；支持多维表块、LaTeX、代码高亮', en: 'Drop in images or files to insert them; database blocks, LaTeX and syntax highlighting are all supported' },
  'amxv.welcome.tip3': { zh: '顶栏切「可视 / 源码」，右上角 ⋮ 可导出 PDF', en: 'Toggle visual / source mode in the top bar; export to PDF from the ⋮ menu' },

  'amxv.floatingToc': { zh: '笔记目录', en: 'Note table of contents' },

  'amxv.outline.empty': { zh: '没有标题', en: 'No headings' },
  'amxv.outline.noNote': { zh: '未指定笔记', en: 'No note specified' },
  'amxv.backlinks.noNote': { zh: '未打开笔记', en: 'No note open' },
  'amxv.backlinks.empty': { zh: '还没有其它笔记链接到这里', en: 'No other notes link here yet' },
})

const ps = () => usePageStore.getState()
// 库内文件这类对象(LCL 对象层):笔记的菜单都在本模块里,跟着它装(见 objects/note.tsx 顶注)
installNoteObject()
const baseName = (p: string): string => p.split(/[\\/]/).pop()!.replace(/\.md$/, '')
const folderName = (p: string): string => p.split('/').pop() || p
/** 归一化并返回全部祖先前缀(含自身):'a/b/c' → ['a','a/b','a/b/c']。喂给 expanded 集合逐级展开。 */
const prefixesOf = (p: string): string[] => {
  const out: string[] = []
  let acc = ''
  for (const seg of p.split(/[\\/]/).filter(Boolean)) { acc = acc ? `${acc}/${seg}` : seg; out.push(acc) }
  return out
}


/** Mini 窗里笔记那一格的视图类型(mini/miniViews 注册;编辑器嵌在它里面、拿到的是换了 type 的 leaf 副本)。
 *  历史复原碰到它只换 notePath:navigateLeaf 成 amadeus-editor 的话,Mini 只认自己那种视图,会落空白页并重建布局。 */
const MINI_NOTE_VIEW = 'mini-amadeus'

// ── 笔记切换喂 per-tab 导航历史(箭头由引擎在主区左上角渲染,见 WorkspaceHost)。
//    记入当前活动 editor leaf 的栈;推迟一拍(microtask)等 openView/navigateLeaf 就位(同 chat 订阅,
//    back/forward 复原期间 navigating 闸仍闭合,不会重记)。restore 作用于该 leaf 自身:若它已被
//    就地切成别的视图,先 navigateLeaf 切回编辑器再 loadPage。 ──
usePageStore.subscribe((state, prev) => {
  if (vaultScopeKey(state) !== vaultScopeKey(prev)) clearNoteClip()
  const p = state.activePage
  if (!p || p === prev.activePage) return
  // 仪表盘也往本 leaf 的 scope 里 loadPage,但它的历史/最近使用归 bootstrapEngine 的 mainTabs 订阅
  // (file:dashboard:*,复原走 navigateLeaf('dashboard'))。这里再记一条 amadeus:* = 同一页两条:
  // 后退空按一下、复原后前进段被截、最近使用重复,复原这条还会把仪表盘塞进笔记编辑器(真 Electron 实测)。
  // 桌面与移动单列壳都跳:mainTabs 那条在手机上也记账了(mobile e2e:fileback 锁住)。迷你面板例外 ——
  // mainTabs 那条在迷你面板里不记(见 bootstrapEngine),MiniAmadeus 里点开的仪表盘只剩这里记。
  if (isDashboardPath(p) && windowKind() !== 'mini') return
  // ⚠️ 归属面板必须**在这里**定下来:门面订阅来自「当前活动面板」,也就是刚刚导航的那个。
  // 放进 microtask 里再问 activeMainPanel(),用户手快切到另一半屏时这条历史就记到隔壁去了,
  // 后退时也会把笔记退进隔壁(Codex 复审)。
  const originScope = activePageScope()
  const originSpace = useSpaceStore.getState().activeSpaceId
  queueMicrotask(() => {
    if (useSpaceStore.getState().activeSpaceId !== originSpace) return
    const api = useWorkspace.getState().api
    const am = api ? activeMainPanel(api) : null
    const leafId = am && ((am.params ?? {}) as { __type?: string }).__type === 'amadeus-editor' && am.id === originScope ? am.id : originScope
    recordNav(leafId, `amadeus:${p}`, (context) => {
      const w = useWorkspace.getState()
      // ⚠️ 用跨端的 leafById,别用 w.api?.getPanel —— 移动单列壳 api 恒 null,那样写恒 return,
      //    安卓返回键消耗一条历史却什么都不发生(2026-08-05 修)。
      const cur = leafId ? w.leafById(leafId) : null
      if (!cur) throw new Error('The note view is no longer available')
      // Mini 里那一格是 mini-amadeus(编辑器嵌在它里面):只换它的 notePath,别切成 amadeus-editor(见 MINI_NOTE_VIEW)。
      if (cur.type === MINI_NOTE_VIEW) cur.setParams({ ...cur.params, notePath: p })
      else if (cur.type !== 'amadeus-editor') w.navigateLeaf(leafId!, 'amadeus-editor', { notePath: p })
      // 对着**这条历史所属的那个面板**装,不能用 usePageStore.getState()(那是「当前活动面板」)——
      // 用户点后退时焦点完全可能已经在另外半屏,笔记就会退到隔壁去。
      return pageStoreFor(leafId!).getState().loadPage(p, context?.signal)
    })
  })
  useRecentViews.getState().record({ key: `note:${p}`, kind: 'note', id: p, title: baseName(p) })
})

/** 编辑器顶部面包屑:默认只显示当前标题(可用区内居中);悬停标题栏时父级路径从标题左侧
 *  逐级展开淡入(宽度 0fr→1fr + 段级 stagger,见 amadeus-host.css),移出反向收拢。
 *  当前标题自始至终是同一个元素,由父级展开的布局变化推它右移(无双文字交叉闪烁)。
 *  父级超过 3 段压缩为「首2 + … + 末1」,当前标题永远完整。点任意段在左栏定位高亮。 */
export function Breadcrumb({ path, hideLoneLeaf }: { path?: string; hideLoneLeaf?: boolean } = {}) {
  const storePage = usePageStore((s) => s.activePage)
  const requestLocate = useTreeLocate((s) => s.requestLocate)
  const activePage = path ?? storePage // unified 笔记不设 activePage,显式传路径
  if (!activePage) return null
  // 标题只说一次(10-02 用户拍板 v6):页面自己有大标题、又在智库根(没有父级可展开)时,中间这枚与标签、正文标题三重复。
  if (hideLoneLeaf && !activePage.includes('/')) return null
  const segs = activePage.replace(/(\.dashboard)?\.md$/i, '').split('/')
  // 插件复合后缀文件与标题栏同口径:剥全后缀('Foo.canvas.md' → 'Foo'),别露 '.canvas' 残段。
  const ft = matchFileType(activePage)
  const leaf = ft ? fileTypeBaseName(activePage, ft.extensions) : segs[segs.length - 1]
  const parents = segs.slice(0, -1).map((seg, i) => ({ seg, target: segs.slice(0, i + 1).join('/') as string | null }))
  const shown = parents.length > 3
    ? [...parents.slice(0, 2), { seg: '…', target: null }, parents[parents.length - 1]]
    : parents
  const n = shown.length
  return (
    <div className="amx-crumbs">
      {n > 0 && (
        <span className="amx-crumbs-parents">
          <span className="amx-crumbs-parents-in">
            {shown.map((p, i) => (
              // 靠近标题的段先淡入(delay 递减);收起态无 delay,同步淡出(见 CSS)。
              <span className="amx-crumb-seg" key={`${p.target ?? 'gap'}-${i}`} style={{ '--d': `${(n - 1 - i) * 25}ms` } as CSSProperties}>
                {p.target ? (
                  <button className="amx-crumb" title={p.target} onClick={() => requestLocate(p.target!)}>{p.seg.replace(/\.fd$/i, '')}</button>
                ) : (
                  <span className="amx-crumb amx-crumb-ellipsis" title={activePage}>…</span>
                )}
                <span className="amx-crumb-sep">/</span>
              </span>
            ))}
          </span>
        </span>
      )}
      <button className="amx-crumb amx-crumb-leaf" title={activePage} onClick={() => requestLocate(activePage)}>{leaf}</button>
    </div>
  )
}

// ─────────────────────────────── 左:笔记库(原生 t2s 外壳) ───────────────────────────────

/** 最近一次右键落在哪个元素上:右键不一定把焦点给到那一行(文件夹行是 div),菜单关掉时靠它把焦点还回去。 */
let lastContextTarget: { el: Element | null; at: number } = { el: null, at: 0 }
if (typeof window !== 'undefined') window.addEventListener('contextmenu', (e) => { lastContextTarget = { el: e.target instanceof Element ? e.target : null, at: Date.now() } }, true)

/** 右键菜单目标;kind='multi' = 作用于整批选中(paths)。 */
interface Ctx { creationOnly?: boolean; kind: 'folder' | 'root' | 'vaultsec'; path: string; x: number; y: number }

const isNotePath = (p: string): boolean => /\.md$/i.test(p)
const isDbPath = (p: string): boolean => /\.db$/i.test(p)
const isImagePath = (p: string): boolean => /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(p)

/** 拖进某个文件夹、正在传的文件:树里先有这一行,行尾一颗小环;传完由真行接上;失败的给重试 / 移除(amadeusImport.importToFolder)。 */
function FolderUploadRows({ folder, depth }: { folder: string; depth: number }) {
  const key = folderUploadKey(usePageStore(vaultScopeKey), folder)
  const ids = useFolderUploads((all) => all[key])
  return ids?.length ? <>{ids.map((id) => <FolderUploadRow key={id} id={id} depth={depth} />)}</> : null
}
function FolderUploadRow({ id, depth }: { id: string; depth: number }) {
  const { t } = useI18n()
  const e = useUploads((all) => all[id])
  if (!e || e.phase === 'done') return null
  const failed = e.phase === 'failed'
  return (
    <SidebarRow
      className={`amx-uprow${failed ? ' is-failed' : ''}`}
      depth={depth}
      title={failed ? e.error : e.name}
      lead={failed ? <CircleAlert className="t2s-lead-icon" /> : isImagePath(e.name) ? <FileImage className="t2s-lead-icon t2s-dim" /> : <Paperclip className="t2s-lead-icon t2s-dim" />}
      trailing={failed ? (
        <>
          <span className="t2s-srow-menu" role="button" title={t('amxv.upload.retry')} onClick={() => retryUpload(id)}><RotateCw size={13} /></span>
          <span className="t2s-srow-menu" role="button" title={t('amxv.upload.remove')} onClick={() => forgetUpload(id)}><XIcon size={13} /></span>
        </>
      ) : <UploadRing value={uploadFraction(e)} size={14} className="amx-uprow-ring" />}
    >
      <span className="t2s-srow-title">{e.name}</span>
    </SidebarRow>
  )
}
const dbBaseName = (p: string): string => (p.split(/[\\/]/).pop() || p).replace(/\.db$/i, '')

/** 回收站(桌面端 .trash):树底入口 + 浮层(恢复/彻底删/清空)。缺 API 的端(web/mobile)不渲染。 */
function TrashSection() {
  const { t } = useI18n()
  const [items, setItems] = useState<TrashEntry[] | null>(null)
  const [policy, setPolicy] = useState<TrashPolicy | null>(null)
  const [open, setOpen] = useState(false)
  const has = !!amadeus.listTrash
  const refresh = (): void => {
    void amadeus.listTrash?.().then(setItems).catch(() => {})
  }
  useEffect(() => {
    if (has) refresh()
  }, [has])
  useEffect(() => {
    if (!has) return
    return amadeus.onStructureChange(() => refresh()) // 删除入站/恢复出站 → 计数保鲜
  }, [has])
  if (!has) return null
  // 设置读不出、或这个库不自动清(在线库、云镜像):不画这一项
  const refreshPolicy = (): void => {
    if (!amadeus.getTrashPolicy) return setPolicy(null)
    void amadeus.getTrashPolicy().then(setPolicy, () => setPolicy(null))
  }
  const changeDays = (days: number): void => {
    void amadeus.setTrashDays?.(days).then(setPolicy, () => useApp.getState().toast(t('amxv.trash.saveFailed'), true))
  }
  const left = (it: TrashEntry): string | null => {
    const at = policy && trashExpiry(it.deletedAt, policy)
    if (!at) return null
    const days = Math.ceil((at - Date.now()) / 864e5)
    return days > 1 ? t('amxv.trash.daysLeft', { n: days }) : days === 1 ? t('amxv.trash.dayLeft') : t('amxv.trash.expiring')
  }
  const n = items?.length ?? 0
  const dirOfOrig = (o: string): string => {
    const i = o.replace(/\\/g, '/').lastIndexOf('/')
    return i === -1 ? '/' : o.slice(0, i)
  }
  return (
    <>
      <button className="t2s-special amx-trash-entry" onClick={() => { refresh(); refreshPolicy(); setOpen(true) }} title={t('amxv.trash.entryTip')}>
        <span className="t2s-special-ic"><Trash2 /></span>
        <span className="t2s-special-title">{t('amxv.trash.title')}{n > 0 ? ` (${n})` : ''}</span>
      </button>
      {open && (
        <div className="amx-trash-wrap" onMouseDown={() => setOpen(false)}>
          <div className="amx-trash-pop" onMouseDown={(e) => e.stopPropagation()}>
            <div className="amx-trash-head">
              <span>{t('amxv.trash.title')}</span>
              {n > 0 && (
                <button
                  className="amx-trash-clear"
                  onClick={() => {
                    if (window.confirm(t('amxv.trash.confirmEmpty'))) void amadeus.emptyTrash?.().then(refresh)
                  }}
                >
                  {t('amxv.trash.emptyAction')}
                </button>
              )}
            </div>
            {policy && (
              <div className="amx-trash-auto">
                <span className="amx-trash-auto-copy">{t('amxv.trash.autoClean')}<small>{t('amxv.trash.autoHint')}</small></span>
                <SelectField size="sm" field="trash-days" ariaLabel={t('amxv.trash.autoClean')} value={String(policy.days)}
                  options={TRASH_DAY_CHOICES.map((d) => ({ value: String(d), label: d ? t('amxv.trash.afterDays', { n: d }) : t('amxv.trash.never') }))}
                  onChange={(v) => changeDays(Number(v))} />
              </div>
            )}
            <div className="amx-trash-list">
              {(items ?? []).map((it) => (
                <div key={it.name} className="amx-trash-row">
                  <span className="amx-trash-ic">{it.dir ? <Folder /> : <FileText />}</span>
                  <span className="amx-trash-name" title={t('amxv.trash.origin', { path: it.original })}>
                    {it.original.split('/').pop() ?? it.name}
                    <span className="amx-trash-orig">{dirOfOrig(it.original)}</span>
                  </span>
                  {left(it) && <span className="amx-trash-left">{left(it)}</span>}
                  <button
                    className="amx-trash-act"
                    onClick={() => {
                      void amadeus.restoreTrash?.(it.name).then(() => {
                        refresh()
                        void ps().refreshStructure()
                      })
                    }}
                  >
                    {t('amxv.trash.restore')}
                  </button>
                  <button
                    className="amx-trash-act amx-trash-danger"
                    onClick={() => {
                      if (window.confirm(t('amxv.trash.confirmDelete', { name: it.name }))) void amadeus.deleteTrashEntry?.(it.name).then(refresh)
                    }}
                    aria-label="delete forever"
                  >
                    {t('amxv.menu.delete')}
                  </button>
                </div>
              ))}
              {n === 0 && <div className="t2s-hint">{t('amxv.trash.emptyHint')}</div>}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/** 收藏⭐ / 最近🕘 分区(顶部,可折叠):渲染对 pages 过滤 → 已删除的自然消失。 */
function PrefsSections({ row, pages }: { row: (path: string) => ReactNode; pages: string[] }) {
  const { t } = useI18n()
  const starredAll = useAmadeusPrefs((s) => s.starred)
  const collections = useAmadeusPrefs((s) => s.collections)
  // 默认折叠 + 记住手动开合(用户拍板);只有 Vault(树所在的分区)默认展开。
  const [openStar, toggleStar] = useSectionOpen('starred')
  const [openColl, toggleColl] = useSectionOpen('collections')
  const exists = new Set(pages)
  const starred = starredAll.filter((p) => exists.has(p))
  if (!starred.length && !collections.length) return null
  const section = (label: string, items: string[], open: boolean, toggle: () => void): ReactNode => (
    items.length > 0 && (
      <div className="amx-prefs-group">
        <button className="t2s-group-toggle amx-sec-grab" onClick={toggle}>
          <span className="t2s-group-name amx-sec-head">
            <span className="t2s-group-label">{label}</span>
            <span className={`t2s-chev${open ? ' open' : ''}`}><ChevronRight size={12} /></span>
            <span className="t2s-count">{items.length}</span>
          </span>
        </button>
        <AnimatedCollapse open={open}>{open && <div className="t2s-group-sessions">{items.map((p) => row(p))}</div>}</AnimatedCollapse>
      </div>
    )
  )
  return (
    <>
      {section(t('amxv.sec.starred'), starred, openStar, toggleStar)}
      {/* 「最近」分区已按用户要求移除(收藏/集合保留)。 */}
      {collections.length > 0 && (
        <div className="amx-prefs-group">
          <button className="t2s-group-toggle amx-sec-grab" onClick={toggleColl}>
            <span className="t2s-group-name amx-sec-head">
              <span className="t2s-group-label">{t('amxv.sec.collections')}</span>
              <span className={`t2s-chev${openColl ? ' open' : ''}`}><ChevronRight size={12} /></span>
              <span className="t2s-count">{collections.length}</span>
            </span>
          </button>
          <AnimatedCollapse open={openColl}>{openColl && (
            <div className="t2s-group-sessions">
              {collections.map((c) => (
                <div
                  key={c.name}
                  className="t2s-srow amx-coll-row"
                  role="button"
                  tabIndex={0}
                  title={t('amxv.sec.searchTip', { q: c.query })}
                  onClick={() => { openSearch(); useSearchSeed.getState().request(c.query) }}
                >
                  <span className="amx-coll-ic"><Search /></span>
                  <span className="amx-coll-name">{c.name}</span>
                  <button
                    className="amx-coll-del"
                    title={t('amxv.sec.removeCollection')}
                    aria-label="remove collection"
                    onClick={(e) => { e.stopPropagation(); useAmadeusPrefs.getState().removeCollection(c.name) }}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}</AnimatedCollapse>
        </div>
      )}
    </>
  )
}

/** 到期提示的文案:只有两天内才露出,离得远的不打扰。 */
function dueSoon(expiresAt: string | null | undefined): string | null {
  const days = daysUntil(expiresAt)
  if (days === null || days < 0 || days > 2) return null
  return translate(days === 0 ? 'amxv.shared.dueToday' : days === 1 ? 'amxv.shared.dueTomorrow' : 'amxv.shared.dueInTwo')
}

/** 「我共享的」分区:行尾写人数、到期或等人加入,点击回到这一页。 */
function SharedByMeSection() {
  const { t } = useI18n()
  const collab = window.amadeusCollab
  const activeVault = useSharedVault((s) => s.activeVault)
  useWatchMirrorRetirement(!!collab)
  const [shares, setShares] = useState<Array<AmadeusPageShare & { vaultId: string }>>([])
  const [pubs, setPubs] = useState<Array<{ token: string; path: string; vaultId: string }>>([])
  useEffect(() => {
    if (!collab?.listAllShares) return
    const load = (): void => {
      void collab.listAllShares().then((r) => { setShares(r.pageShares.filter((s) => !s.expired).sort(byExpiry)); setPubs(r.publishes.filter((p, i, all) => all.findIndex((x) => x.vaultId === p.vaultId && x.path === p.path) === i)) }).catch(() => {})
    }
    load()
    window.addEventListener('amadeus:shares-changed', load)
    window.addEventListener('focus', load) // 对方加入不推送:发完链接切回来时补一次人数
    return () => { window.removeEventListener('amadeus:shares-changed', load); window.removeEventListener('focus', load) }
  }, [collab])
  if (!collab || shares.length + pubs.length === 0) return null
  const open = (vaultId: string, path: string, ev: RMouseEvent): void => {
    if (activeVault && vaultId !== activeVault) {
      if (window.amadeusSync) useApp.getState().toast(t('amxv.shared.otherVault'))
      else collab.switchVault(vaultId, path)
      return
    }
    const state = usePageStore.getState()
    const local = localPathFor(useEntrySync.getState().vaults, state.vaultRoot, vaultKindOf(state), path)
    if (local) void openNote(local, newTabOf(ev))
    else useApp.getState().toast(t('amxv.shared.otherVault'))
  }
  const row = (key: string, icon: ReactNode, path: string, vaultId: string, meta: string, warn = false): ReactNode => (
    <button key={key} className="t2s-special" onClick={(ev) => open(vaultId, path, ev)}>
      <span className="t2s-special-ic">{icon}</span>
      <span className="t2s-special-title">{isDbPath(path) ? dbBaseName(path) : baseName(path)}</span>
      <span className={`amx-share-meta${warn ? ' is-warn' : ''}`}>{meta}</span>
    </button>
  )
  return (
    <SideSection id="sharedby" defaultOpen label={t('amxv.sec.sharedByMe')} count={shares.length + pubs.length}>
      {shares.map((s) => {
        const due = dueSoon(s.expiresAt)
        return row(s.id, <Users />, s.path, s.vaultId, due ?? (s.participants.length ? t('amxv.shared.people', { n: s.participants.length }) : t('amxv.shared.waiting')), !!due)
      })}
      {pubs.map((p) => row(p.token, <Globe2 />, p.path, p.vaultId, t('amxv.shared.published')))}
    </SideSection>
  )
}

/** 「与我共享」分区(window.amadeusCollab 解闸):别人共享给我的页面;点击进入(必要时切库直达)。 */
function SharedWithMeSection() {
  const { t } = useI18n()
  const collab = window.amadeusCollab
  const items = useSharedVault((s) => s.items)
  const activeVault = useSharedVault((s) => s.activeVault)
  const [ctx, setCtx] = useState<{ x: number; y: number; item: AmadeusSharedItem } | null>(null)
  useEffect(() => { void useSharedVault.getState().refresh() }, [collab])
  useEffect(() => {
    if (!ctx) return
    const close = (): void => setCtx(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [ctx])
  if (!collab || items.length === 0) return null
  const open = async (s: AmadeusSharedItem, newTab?: { newTab?: boolean }): Promise<void> => {
    const online = await receivedShareOnlineTarget(s)
    if (online !== null) {
      if (online && online.isCurrent()) await openNote(online.path, newTab)
      else useApp.getState().toast(t('amxv.shared.otherVault'))
      return
    }
    // Keep the compatibility request pinned to the actual legacy mirror.
    if (s.localPath) {
      const root = await usePageStore.getState().switchVaultSide('cloud', { legacyMirror: true })
      if (isMountedLegacyMirror(root)) await openNote(s.localPath, newTab)
      else useApp.getState().toast(t('amxv.shared.otherVault'))
    } else {
      const target = collab.fileViewPath ? collab.fileViewPath(s.vaultId, s.path) : s.vaultId === activeVault ? s.path : null
      if (target) await openNote(target, newTab)
      else collab.switchVault(s.vaultId, s.path)
    }
  }
  const leave = (s: AmadeusSharedItem): void => {
    if (!s.shareId || !window.confirm(t('amxv.shared.leaveConfirm', { title: s.title }))) return
    void collab.leaveShare(s.shareId, s.vaultId).then(async () => {
      useApp.getState().toast(t('amxv.shared.left'))
      await refreshAfterLeave(s.vaultId)
    }).catch(() => useApp.getState().toast(t('amxv.shared.leaveFailed'), true))
  }
  return (
    <SideSection id="sharedwith" defaultOpen label={t('amxv.sec.sharedWithMe')} count={items.length}>
      {items.map((s) => {
        const due = dueSoon(s.expiresAt)
        const owner = s.ownerName ?? ''
        const meta = s.role === 'viewer' ? [owner, t('amxv.role.viewer')].filter(Boolean).join(' · ') : owner
        return (
          <button
            key={`${s.vaultId}:${s.path}`}
            className="t2s-special"
            title={`${owner} · ${s.role === 'viewer' ? t('amxv.role.viewer') : t('amxv.role.editor')}`}
            onClick={(ev) => void open(s, newTabOf(ev))}
            onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); setCtx({ x: ev.clientX, y: ev.clientY, item: s }) }}
          >
            <span className="t2s-special-ic"><Share2 /></span>
            <span className="t2s-special-title">{s.title}</span>
            <span className={`amx-share-meta${due ? ' is-warn' : ''}`}>{due ?? meta}</span>
          </button>
        )
      })}
      {ctx && (
        <OverlayAt className="ctx-menu" x={ctx.x} y={ctx.y} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => { setCtx(null); void open(ctx.item) }}><FileText size={13} /> {t('amxv.shared.open')}</button>
          <button onClick={() => {
            setCtx(null)
            void navigator.clipboard.writeText(collab.fileUrl(ctx.item.vaultId, ctx.item.path)).then(() => useApp.getState().toast(t('amxv.shared.linkCopied')))
          }}><Link2 size={13} /> {t('amxv.shared.copyLink')}</button>
          {ctx.item.shareId && <button className="danger" onClick={() => { setCtx(null); leave(ctx.item) }}><LogOut size={13} /> {t('amxv.shared.leave')}</button>}
        </OverlayAt>
      )}
    </SideSection>
  )
}

/** 可折叠分区头(置顶/云同步/Vault名/Cloud工作区共用;PrefsSections 的 section 同款视觉)。
 *  纯文字标题(无图标),折叠箭头紧跟文字之后(amx-sec-head 布局),计数/状态点靠行尾。
 *  dropProps 挂在分区根上(头+体都是落点),dropActive 时整区描边(amx-drop-into 同款)。 */
type VaultDevice = { id: string; name: string; since?: string }

/** 同步库分区头的来源设备标签:第一台的名字(本机写「本机」)+ 其余台数;悬停列出全部。没有设备信息(旧标记 / 手动设的)不画。 */
function vaultDeviceChip(devices: VaultDevice[], myDeviceId: string | null): ReactNode {
  if (!devices.length) return undefined
  const label = (d: VaultDevice): string => (d.id === myDeviceId ? translate('amxv.vault.thisDevice') : d.name)
  const list = devices.map((d) => (d.since ? translate('amxv.vault.deviceSince', { name: label(d), since: d.since }) : label(d))).join(', ')
  return (
    <span className="amx-sec-device" title={translate('amxv.vault.devicesTitle', { list })}>
      <Monitor size={11} />
      <span className="amx-sec-device-name">{label(devices[0])}</span>
      {devices.length > 1 && <span>+{devices.length - 1}</span>}
    </span>
  )
}

function SideSection({ id, defaultOpen, label, count, extra, dropProps, dropActive, onContextMenu, children }: {
  /** 折叠态的记忆键(要稳定;vault 分区用库名 → 每库各记各的)。 */
  id: string
  /** 缺省 false = 默认折叠(用户拍板);只有「树所在的那个分区」才给 true。 */
  defaultOpen?: boolean
  label: string
  count?: number
  extra?: ReactNode
  dropProps?: { onDragOver: (e: RDragEvent<HTMLDivElement>) => void; onDragLeave: () => void; onDrop: (e: RDragEvent<HTMLDivElement>) => void }
  dropActive?: boolean
  onContextMenu?: (e: RMouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}) {
  const [open, toggle] = useSectionOpen(id, defaultOpen)
  return (
    <div className={`amx-prefs-group${dropActive ? ' amx-drop-into' : ''}`} {...dropProps}>
      <button className="t2s-group-toggle amx-sec-grab" onClick={toggle} onContextMenu={onContextMenu}>
        <span className="t2s-group-name amx-sec-head">
          <span className="t2s-group-label">{label}</span>
          <span className={`t2s-chev${open ? ' open' : ''}`}><ChevronRight size={12} /></span>
          {count !== undefined && <span className="t2s-count">{count}</span>}
          {extra}
        </span>
      </button>
      <AnimatedCollapse open={open}><div className="t2s-group-sessions">{children}</div></AnimatedCollapse>
    </div>
  )
}

/** 「置顶」分区(amadeusPrefs,每 vault 一份 localStorage;编辑器图钉按钮写入):
 *  故意不进 frontmatter——fm 随云同步跟文件走,会让本地/云端两侧共享置顶。
 *  有条目才显示(10-02 起;空时不再恒显引导文案);笔记可拖入=置顶(标记不挪位置)。 */
function PinnedSection({ row, dragPath }: { row: (path: string) => ReactNode; dragPath: string | null }) {
  const { t } = useI18n()
  const pins = useAmadeusPrefs((s) => s.pins)
  const pages = usePageStore((s) => s.pages)
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const [over, setOver] = useState(false)
  const items = useMemo(() => pages.filter((p) => pins.includes(p)), [pages, pins])
  // 空了就不占地方(10-02 用户拍板 v7):钉上第一篇才出现。拖动中也不临时冒出来 —— 那会把树整体往下推,拖到一半落点跳走。
  if (!vaultRoot || !items.length) return null
  const accepts = !!dragPath && isNotePath(dragPath) && !pins.includes(dragPath)
  return (
    <SideSection
      id="pinned"
      label={t('amxv.sec.pinned')}
      count={items.length}
      dropActive={over}
      dropProps={{
        onDragOver: (e) => {
          if (!accepts) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          if (!over) setOver(true)
        },
        onDragLeave: () => setOver(false),
        onDrop: (e) => {
          if (!accepts) return
          e.preventDefault()
          e.stopPropagation()
          setOver(false)
          useAmadeusPrefs.getState().togglePin(dragPath!)
        },
      }}
    >
      {items.map((p) => row(p))}
    </SideSection>
  )
}

/** 桌面云端侧(账号的云端笔记库镜像)那一行:名字开云端库面板,状态小字开同步面板(镜像引擎那一路)。 */
function CloudVaultRow({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n()
  const rowRef = useRef<HTMLDivElement>(null)
  return (
    <div className="t2s-special amx-vault-row" ref={rowRef}>
      <button type="button" className="amx-vault-name" onClick={onOpen} title={t('amxv.cloudVaultTip')}>
        <span className="t2s-special-ic"><FolderOpen /></span>
        <span className="t2s-special-title">{t('amxv.cloudVault')}</span>
      </button>
      <VaultSyncChip vault={{ root: null, side: 'cloud' }} name={t('amxv.cloudVault')} rowRef={rowRef} />
    </div>
  )
}

/** 先放着的文件引擎也以 reason 'HELD' 列进 skipped(给不认 held 的旧界面看);新界面单独画 HeldSyncNotice,跳过行里滤掉。 */
const notHeld = (skipped: Array<{ path: string; reason: string }>): Array<{ path: string; reason: string }> => skipped.filter((s) => s.reason !== 'HELD')

/** 引擎跳过原因 → 人话(engine.ts 的 skipped reason;文本上限 5MB,二进制上限随会员档位由服务端下发)。 */
const skipLabel = (r: string): string => (r === 'TOO_LARGE' ? translate('amxv.skip.tooLarge') : r === 'ASSET_404' ? translate('amxv.skip.assetMissing') : r)

const skipWarnRow = (skipped: Array<{ path: string; reason: string }>): ReactNode => (
  <div
    className="t2s-hint amx-sec-hint amx-cs-warn"
    title={skipped.map((s) => `${s.path} — ${skipLabel(s.reason)}`).join('\n')}
  >
    {translate('amxv.skip.summary', {
      n: skipped.length,
      extra: skipped.some((s) => s.reason === 'TOO_LARGE') ? translate('amxv.skip.tooLargeNote') : '',
    })}
  </div>
)

/** 云端侧镜像引擎的跳过警示(如超单文件上限拒收):amadeusSync.onStatus 推送。此前这些跳过只藏在
 *  设置页与状态点 tooltip 里,用户放个大文件进云端文件夹毫无反馈 —— 在云端树顶明示。 */
function CloudSkipWarn() {
  useI18n() // 订阅语言变更:下面的 skipWarnRow 走模块级 translate()
  const [st, setSt] = useState<AmadeusSyncStatus | null>(null)
  useEffect(() => {
    const sync = window.amadeusSync
    if (!sync) return
    void sync.get().then(setSt).catch(() => {})
    // status 通道两家共用:带 binding 的是按条目绑定引擎(CloudSyncSection 的地盘),这里只收镜像引擎。
    return sync.onStatus((s) => { if (!s.binding) setSt(s) })
  }, [])
  if (!st?.enabled) return null
  const skipped = notHeld(st.skipped)
  const held = st.held ?? []
  if (!skipped.length && !held.length) return null
  return (
    <>
      {held.length > 0 && <HeldSyncNotice binding={null} shareKey={st.shareKey ?? null} held={held} compact />}
      {skipped.length > 0 && skipWarnRow(skipped)}
    </>
  )
}

/** 「云同步」分区(仅本地侧):当前 vault 已开启同步的条目汇总(原树位置不动),
 *  分区头带该 vault 条目绑定引擎的状态点;行尾 ✕ 关闭同步;路径已不存在显 ghost。
 *  有条目或跳过警示才显示(10-02 起);笔记/文件可拖入=走「开启云同步」关联勾选弹窗(与右键同流程)。 */
function CloudSyncSection({ dragPath }: { dragPath: string | null }) {
  const { t } = useI18n()
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const pages = usePageStore((s) => s.pages)
  const files = usePageStore((s) => s.files)
  const folders = usePageStore((s) => s.folders)
  const vaults = useEntrySync((s) => s.vaults)
  const status = useEntrySync((s) => (vaultRoot ? s.status[vaultRoot] : undefined))
  const [over, setOver] = useState(false)
  const rec = vaults.find((v) => v.vaultRoot === vaultRoot)
  if (!window.amadeusSync?.entrySyncEnable || !vaultRoot) return null
  const entries = rec?.entries ?? []
  const skipped = notHeld(status?.skipped ?? [])
  const held = status?.held ?? []
  // 同「置顶」:没有条目、也没有跳过警示 / 待定文件时不占地方(10-02 用户拍板 v7)。
  if (!entries.length && !skipped.length && !held.length) return null
  const norm = (p: string): string => p.replace(/\\/g, '/').normalize('NFC')
  const pageSet = new Set(pages.map(norm))
  const fileSet = new Set(files.map(norm))
  const folderSet = new Set(folders.map(norm))
  const exists = (e: { path: string; kind: string }): boolean =>
    e.kind === 'folder' ? folderSet.has(e.path) : e.kind === 'page' ? pageSet.has(e.path) : fileSet.has(e.path)
  const dot = status?.state === 'error' || status?.state === 'auth-required' ? 'err' : status?.state === 'offline' ? 'off' : 'ok'
  const dotTitle = rec ? `${t('amxv.cloud.dotTitle', { name: rec.cloudName })}${status ? ` · ${status.state}${skipped.length ? ` · ${t('amxv.cloud.skippedCount', { n: skipped.length })}` : ''}${held.length ? ` · ${t('amxv.cloud.heldCount', { n: held.length })}` : ''}` : ''}` : t('amxv.cloud.notEnabled')
  const accepts = !!dragPath && !isSyncedEntry(vaultRoot, dragPath)
  return (
    <SideSection
      id="cloudsync"
      label={t('amxv.sec.cloudSync')}
      count={entries.length}
      extra={rec ? <span className={`amx-sync-dot ${dot}`} title={dotTitle} /> : undefined}
      dropActive={over}
      dropProps={{
        onDragOver: (e) => {
          if (!accepts) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          if (!over) setOver(true)
        },
        onDragLeave: () => setOver(false),
        onDrop: (e) => {
          if (!accepts) return
          e.preventDefault()
          e.stopPropagation()
          setOver(false)
          openCloudSyncDialog(dragPath!, isNotePath(dragPath!) ? 'page' : 'asset')
        },
      }}
    >
      {!entries.length && <div className="t2s-hint amx-sec-hint">{t('amxv.cloudsync.hint')}</div>}
      {held.length > 0 && <HeldSyncNotice binding={vaultRoot} held={held} compact />}
      {skipped.length > 0 && skipWarnRow(skipped)}
      {entries.map((e) => {
        const ok = exists(e)
        return (
          <div
            key={e.path}
            className={`t2s-srow amx-cs-row${ok ? '' : ' amx-cs-ghost'}`}
            role="button"
            tabIndex={0}
            title={ok ? e.path : t('amxv.cloud.missing', { path: e.path })}
            onClick={(ev) => {
              if (!ok) return
              if (e.kind === 'page') void openNote(e.path, newTabOf(ev))
              else if (e.kind === 'asset' && isDbPath(e.path)) openDb(e.path, newTabOf(ev))
            }}
          >
            <span className="amx-cs-ic">{e.kind === 'folder' ? <Folder /> : e.kind === 'page' ? <FileText /> : <Paperclip />}</span>
            <span className="t2s-srow-title">{e.kind === 'page' ? baseName(e.path) : e.path.split(/[\\/]/).pop()}</span>
            <button className="amx-coll-del" title={t('amxv.cloud.disableTip')} onClick={(ev) => { ev.stopPropagation(); void window.amadeusSync?.entrySyncDisable?.(e.path) }}>✕</button>
          </div>
        )
      })}
    </SideSection>
  )
}

const NO_RECENT_VIEWS: ReturnType<typeof useRecentViews.getState>['items'] = []
/** 手机笔记列表已经接住(显示过)的那一次检索请求的序号,见 AmadeusPagesView 的 inListSearch。 */
let phoneSeedSeen = 0
const NO_PATHS: string[] = []

export function AmadeusPagesView() {
  const { t } = useI18n()
  const pages = usePageStore((s) => s.pages)
  const folders = usePageStore((s) => s.folders)
  const files = usePageStore((s) => s.files)
  const icons = usePageStore((s) => s.icons)
  // pendingPage 先行:点击瞬间高亮就位,不等云端 GET 回来(activePage 那时才更新)。
  // 末位 activeNotePath 兜 v4(它不设 activePage,否则树上高亮不到当前这篇)。
  const activePage = usePageStore((s) => s.pendingPage ?? s.activePage ?? s.activeNotePath)
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const vaultKind = usePageStore(vaultKindOf)
  const onlineVault = usePageStore((s) => s.onlineVault)
  const canShare = useCanShare()
  const vaultLoading = usePageStore((s) => s.vaultLoading)
  const vaultRestoreError = usePageStore((s) => s.vaultRestoreError) // 设置文件读不了:空态提示换成那句话(仓库级,哪个面板都一样)
  // 智库同步第 2 步完整模式:右键入口改去设置 › 同步、旧的「云同步」分区不画(契约 §3.10);v2 状态变了菜单文案跟着变
  const fullSync = useSyncMode((s) => s.mode === 'full')
  const legacySync = useLegacySync() // 旧写入口:读不出 / 还没问出来时不给(Codex P1-7)
  const v2Status = useVaultSyncRaw((s) => s.v2)
  // 云端笔记库入口:web / 移动端(库本身在云端,cloudBridge 挂 amadeusCloudVaults)恒显示;桌面仅云端模式显示,本地模式给本地 Vault 选择器。
  // ⚠️ 不能用「没有 amadeusSync」当 web 的判据:桌面没装 Forsion Extend 时 amadeusSync 也不在,那是本地机器,不是云端库。
  const cloudBridge = !!(window as { amadeusCloudVaults?: unknown }).amadeusCloudVaults
  const cloudLib = vaultKind === 'online' || vaultKind === 'legacy-mirror'
  const protectCloudSections = cloudBridge && !window.amadeusSync && vaultKind === 'online'
  const onlineCollab = cloudBridge && vaultKind === 'online' && window.tangu?.cloudWeb ? window.amadeusCollab : undefined
  const sharedOwner = useSharedVault(foreignVaultOwner)
  const foreignOwner = onlineVault ? null : sharedOwner
  const foreignLabel = foreignOwner ? t('amxv.shared.vaultOf', { name: foreignOwner.ownerName ?? '' }) : null

  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set()) // 文件夹默认全折叠
  const [cloudPanel, setCloudPanel] = useState(false)
  const [onlineVaultOpen, setOnlineVaultOpen] = useState(false)
  const onlineLibraries = useOnlineVaultLibraries(onlineCollab, vaultRoot, onlineVaultOpen)
  const onlineVaultName = onlineVault
    ? (onlineVault.name === 'My Vault' && onlineVault.libraryId === onlineVault.vaultId ? t('amadeus.default.cloudNotes') : onlineVault.name)
    : onlineLibraries.currentName
  const [dragPath, setDragPath] = useState<string | null>(null) // 正在拖动的笔记
  const [dragOver, setDragOver] = useState<string | null>(null) // 悬停的目标文件夹('' = 根)
  const scrollRef = useRef<HTMLDivElement>(null)
  // 行多选:判据与会话列表/文件树同源(views/itemSelect);范围选按 DOM 顺序 → 要容器 ref。
  const sel = useItemSelect(scrollRef)

  // ── 手机的整屏列表(两级导航的列表层,布局「二」):四档胶囊 最近 / 文件夹 / 白板 / 标签、一颗悬浮主按钮,
  //    搜索与切换智库在原生顶栏上。「文件夹」就是原来那棵树,「标签」是标签树;另两档是两行的平铺列表。 ──
  const phone = useListFirst()
  const notesHome = useSpaceStore(s => s.activeSpaceId === 'amadeus')
  const sharingPage = notesHome && !phone && !foreignOwner && !!window.amadeusCollab?.listAllShares && !!getView('library-shared')
  // 这一行在每个平台上都跑:读法见 notesPhoneTab(存储读不了时不把整块笔记面板带崩)
  const [savedTab, setSavedTab] = useState<NotesPhoneTab | null>(loadNotesPhoneTab)
  // 只有手机这种摆法用得到:桌面上别为它多订阅两份状态(每开一个视图就重画一遍整棵树)
  const recentViews = useRecentViews((s) => (phone ? s.items : NO_RECENT_VIEWS))
  const prefsRecents = useAmadeusPrefs((s) => (phone ? s.recents : NO_PATHS))
  const starredPaths = useAmadeusPrefs((s) => (phone ? s.starred : NO_PATHS)) // 左滑里「收藏 / 取消收藏」那个字样要跟着变
  /** 「最近」= 本机最近打开过的。时刻取「最近使用」登记(recentViews:带时刻,与会话等共用 24 条),
   *  后面接上这个库自己的最近打开(amadeusPrefs.recents:只有先后,没有时刻)里还没出现的。 */
  const recentList = useMemo(() => {
    const exists = new Set([...pages, ...files])
    const seen = new Set<string>()
    const out: Array<{ path: string; at: number }> = []
    for (const v of recentViews) if ((v.kind === 'note' || v.kind === 'file') && exists.has(v.id) && !seen.has(v.id)) { seen.add(v.id); out.push({ path: v.id, at: v.ts }) }
    for (const path of prefsRecents) if (exists.has(path) && !seen.has(path)) { seen.add(path); out.push({ path, at: 0 }) }
    return out
  }, [recentViews, prefsRecents, pages, files])
  // 画板在 files 里,不在 pages 里:两个库管理器都把它挡在页面之外(当页面解析会被改写)。pages 一并看只为不依赖这条分法。
  // 笔记本和白板列在一起;它的页不单列(目录文件没了的那些页照常列,不然就再也找不到了)。
  const boards = useMemo(() => [...new Set([...files, ...pages])].filter((p) => {
    if (isNotebookPath(p)) return true
    const home = isDrawingPath(p) && notebookOfPage(p)
    return isDrawingPath(p) && !(home && pages.includes(home.notebook))
  }).sort((a, b) => baseName(a).localeCompare(baseName(b))), [pages, files])
  // 没选过档位时:有最近打开的就从「最近」起,否则直接给树(新装的手机上「最近」是空的)
  const phoneTab: NotesPhoneTab = savedTab ?? (recentList.length ? 'recent' : 'tree')
  // 没开库时这几档都无从谈起:只剩「打开智库」的提示与末尾两行(胶囊也不画)
  const flatList = phone && !!vaultRoot && (phoneTab === 'recent' || phoneTab === 'boards')
  const tagsTab = phone && !!vaultRoot && phoneTab === 'tags'
  // 全文检索画在这张列表里:列表层只画笔记列表这一个左栏视图(Space 的 soleList),点标签、点收藏的检索集合去激活的
  // 那个左栏检索视图不在屏上。来了一次新的检索请求(useSearchSeed 的序号变了:点标签 / 检索集合带着查询,末尾「全文搜索」那一行
  // 和搜索命令是空查询)就在胶囊下面就地打开;标题那行或任一档胶囊回到列表。
  // 「看过第几次」记在模块里:列表还没挂上时来的请求(冷启动直接在笔记里点了正文的标签),挂上后照样接住。
  const searchSeed = useSearchSeed((s) => (phone ? s.seed : null))
  const [listSearch, setListSearch] = useState(false)
  const innerSearchBack = useRef<(() => void) | null>(null)
  // 换了智库:上一个库的检索不带过来。只在真换了的时候收(挂上那一次不算),并且排在下面那条前面 —— 挂上时正等着的请求照样接住。
  // 旧请求不会在新库上再触发一次:它的序号已经记在 phoneSeedSeen 里了。
  const searchVault = useRef(vaultRoot)
  useEffect(() => {
    if (searchVault.current === vaultRoot) return
    searchVault.current = vaultRoot
    setListSearch(false)
  }, [vaultRoot])
  useEffect(() => {
    if (!searchSeed || searchSeed.n === phoneSeedSeen) return
    phoneSeedSeen = searchSeed.n
    setListSearch(true)
  }, [searchSeed])
  const inListSearch = phone && !!vaultRoot && listSearch
  // 系统返回先收掉这层检索、回到列表,再按才是离开这一层。外壳在浮层(半屏、菜单)都问过之后才来问列表层
  // (forsion:mobile-list-back:先发一个只问不动手的 probe);只在列表层在屏上时接 —— 进了某篇笔记之后这张列表还挂着(滑到屏外),
  // 那时的返回是「回列表」,不该被一层看不见的检索吃掉。接上 / 放下各报一声:浏览器里的返回要据此决定留不留那条历史记录。
  const listShown = useWorkspace((s) => s.leftVisible)
  const holdsBack = inListSearch && listShown
  useEffect(() => {
    if (!holdsBack) return
    const onBack = (e: Event): void => {
      e.preventDefault()
      if ((e as CustomEvent<{ probe?: boolean } | null>).detail?.probe) return
      if (innerSearchBack.current) innerSearchBack.current()
      else setListSearch(false)
    }
    const report = (): void => { window.dispatchEvent(new Event('forsion:mobile-list-back-change')) }
    window.addEventListener('forsion:mobile-list-back', onBack)
    report()
    return () => { window.removeEventListener('forsion:mobile-list-back', onBack); report() }
  }, [holdsBack])
  const pickPhoneTab = (tab: NotesPhoneTab): void => { setListSearch(false); setSavedTab(tab); saveNotesPhoneTab(tab) }
  const openSearch = (): void => useQuickFind.getState().openPalette()
  usePullToSearch(scrollRef, phone ? openSearch : undefined)
  // 在线侧的列表标题也能开智库抽屉；本机侧与检索中的顶栏沿用互联设备入口。
  const unitsEntry = useRibbonStore((s) => s.items.find((item) => item.id === 'rb-units-mobile'))
  useNativeChromeExtras(phone ? {
    where: 'list',
    search: { label: t('amxv.searchNotes'), run: openSearch },
    ...(vaultRoot ? { title: { sub: cloudLib ? onlineVaultName ?? t('cloudvault.switchTitle') : baseName(vaultRoot),
      run: onlineCollab && !inListSearch ? () => setOnlineVaultOpen(true) : unitsEntry?.onClick } } : {}),
  } : null)

  // 侧栏分区(置顶/云同步/与我共享/收藏集合/笔记树)拖拽排序:抓分区头拖整块,顺序持久化。
  // ponytail: 云端侧的多个 vault 分区随「tree」整体挪,不支持分区内再排 —— 需要时再细分。
  const [secOrder, setSecOrder] = useState<string[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('amx.sec.order') || '[]')
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch { return [] }
  })
  const [secArm, setSecArm] = useState<string | null>(null) // 分区头被按住 → 该分区可拖
  const [secDrag, setSecDrag] = useState<string | null>(null)
  const [secOver, setSecOver] = useState<string | null>(null)
  useEffect(() => {
    // 松手(未成拖)即撤销 draggable:分区体内还有笔记行拖拽/重命名输入框,常驻 draggable 会吞它们。
    if (!secArm) return
    const clear = (): void => setSecArm(null)
    window.addEventListener('pointerup', clear)
    window.addEventListener('pointercancel', clear)
    return () => { window.removeEventListener('pointerup', clear); window.removeEventListener('pointercancel', clear) }
  }, [secArm])
  const BASE_SEC_IDS = ['pinned', 'cloudsync', 'sharedby', 'shared', 'prefs', 'tree']
  const secPos = new Map(secOrder.map((sid, i) => [sid, i]))
  // 已存顺序里没有的分区(未来新增)排到末尾,相对次序保持默认(稳定排序)。
  const orderedSecIds = secOrder.length ? [...BASE_SEC_IDS].sort((a, b) => (secPos.get(a) ?? secOrder.length) - (secPos.get(b) ?? secOrder.length)) : BASE_SEC_IDS
  const moveSec = (from: string, to: string, after: boolean): void => {
    const ids = orderedSecIds.filter((x) => x !== from)
    const i = ids.indexOf(to)
    ids.splice(i < 0 ? ids.length : after ? i + 1 : i, 0, from)
    setSecOrder(ids)
    try { localStorage.setItem('amx.sec.order', JSON.stringify(ids)) } catch { /* 私有模式:仅本会话生效 */ }
  }
  /** 分区包装:头(.t2s-group-toggle / .amx-sec-grab)按住才可拖;笔记行拖拽走 secDrag 门禁互不干扰。 */
  const secWrap = (id: string, node: ReactNode): ReactNode => (
    <div
      key={id}
      className={`amx-sec-wrap${secOver === id && secDrag && secDrag !== id ? ' amx-sec-over' : ''}`}
      draggable={secArm === id}
      onPointerDown={(e) => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return
        // 只认专有抓手类 .amx-sec-grab:.t2s-group-toggle 被笔记树的文件夹展开按钮复用,
        // 按它会沿祖先链把整个分区 wrap 当拖拽源,触控板轻微位移即误拖整棵树(评审 P1)。
        if ((e.target as HTMLElement).closest('.amx-sec-grab')) setSecArm(id)
      }}
      onDragStart={(e) => {
        if (secArm !== id) return // 分区体内的笔记行自己的拖拽冒泡上来:放行
        e.stopPropagation()
        e.dataTransfer.effectAllowed = 'move'
        try { e.dataTransfer.setData('application/x-amx-section', id) } catch { /* 标识而已,真源是 secDrag */ }
        setSecDrag(id)
      }}
      onDragEnd={() => { setSecDrag(null); setSecOver(null); setSecArm(null) }}
      onDragOver={(e) => {
        if (!secDrag || secDrag === id) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        if (secOver !== id) setSecOver(id)
      }}
      onDragLeave={(e) => {
        if (secOver === id && !e.currentTarget.contains(e.relatedTarget as Node)) setSecOver(null)
      }}
      onDrop={(e) => {
        if (!secDrag || secDrag === id) return
        e.preventDefault()
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        moveSec(secDrag, id, e.clientY > r.top + r.height / 2)
        setSecDrag(null)
        setSecOver(null)
      }}
    >
      {node}
    </div>
  )
  const [menu, setMenu] = useState<Ctx | null>(null)
  const [shareFile, setShareFile] = useState<{ path: string; x: number; y: number } | null>(null)
  const [move, setMove] = useState<ReturnType<typeof useNoteClipboard.getState>['clip']>(null)
  // 本地侧 <Vault名> 分区:树就在里面 → **唯一默认展开**的分区(用户点名);手动折叠仍会被记住。
  const [vaultOpen, toggleVault] = useSectionOpen('vault', true)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const renameRef = useRef<HTMLInputElement>(null)
  const nav = useTreeLocate((s) => s.locate)
  const [flash, setFlash] = useState<string | null>(null)
  const flashRef = useRef<HTMLElement | null>(null)

  // 首次挂载装插件(builtins 子集 + 外部插件)+ 恢复上次 Vault。
  // ⚠️外部变更订阅**不在这里**:本组件只在左栏「笔记」档挂载,挂在这儿等于左栏一切走就停止回灌。
  // externalChange → pageStore 模块级;structureChange → dbAggregateStore 模块级。
  useEffect(() => {
    ensureAmadeusReady()
  }, [])
  // 按条目云同步注册表:订阅一次 + 切库/树刷新时重取(activeRoot 跟随主进程活动 vault;
  // mirrorVaults 随镜像逐步物化,所以要跟着树一起重推,不能只在切库时取一次)。
  useEffect(() => {
    ensureEntrySyncSubscribed()
    void useEntrySync.getState().refresh()
  }, [vaultRoot, pages, folders])
  const entryVaults = useEntrySync((s) => s.vaults)
  const mirrorVaults = useEntrySync((s) => s.mirrorVaults)
  const mirrorVaultDevices = useEntrySync((s) => s.mirrorVaultDevices)
  const myDeviceId = useEntrySync((s) => s.deviceId)
  // 手动设 / 取消同步库分区要 Forsion Extend 0.9+ 的 entry-sync:mark 通道;preload 总是带着这个键,旧 Extend 上点了只会报
  // 「No handler registered」—— 以 entryGet 带回新字段为准。
  const markSupported = useEntrySync((s) => s.markSupported) && !!window.amadeusSync?.entrySyncMark
  const markVaultSection = (name: string, on: boolean): void => {
    void window.amadeusSync!.entrySyncMark!(name, on)
      .then((r) => { if (r?.error) throw new Error(r.error) })
      .catch((e: unknown) => useApp.getState().toast(t('amxv.vaultSection.failed', { e: e instanceof Error ? e.message : String(e) }), true))
  }
  useEffect(() => { if (renaming) renameRef.current?.select() }, [renaming])
  useEffect(() => { setMenu(null); setMove(null) }, [vaultRoot])
  // 面包屑定位:逐级展开目标 folder(或 page 的父 folder)的所有祖先 → 滚动到目标行 → 短暂高亮。
  useEffect(() => {
    if (!nav || nav.n <= handledLocate.n) return
    handledLocate.n = nav.n
    // 双链右键「在左栏中定位」(12-04)要真落到那一行:「库」分区收着先打开;筛选框里有字、目标又不在筛出来的结果里 → 清掉筛选
    if (!vaultOpen) toggleVault()
    if (query.trim() && !baseName(nav.path).toLowerCase().includes(query.trim().toLowerCase())) setQuery('')
    const open = folders.includes(nav.path) ? nav.path : parentOf(nav.path)
    if (open) setExpanded((prev) => new Set([...prev, ...prefixesOf(open)]))
    setFlash(nav.path)
    const timer = setTimeout(() => setFlash(null), 1200)
    return () => clearTimeout(timer)
  }, [nav?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (flash) flashRef.current?.scrollIntoView({ block: 'nearest' }) }, [flash])

  const q = query.trim().toLowerCase()
  // 嵌套树:文件夹在前、字母序,空文件夹可见;笔记之外的所有文件(附件/.db/…)也进树,Obsidian 语义。
  /** 每本笔记本几页(按页文件夹里的文件数,不逐本去读目录)。 */
  const bookPages = useMemo(() => {
    const out = new Map<string, number>()
    for (const f of files) { const home = notebookOfPage(f); if (home) out.set(home.notebook, (out.get(home.notebook) ?? 0) + 1) }
    return out
  }, [files])
  // mergeFdNotes:X.fd 文件夹隐藏、孩子挂上 X.md 节点(Notion「笔记即文件夹」);孤儿 .fd 保持普通文件夹。
  const tree = useMemo(() => mergeFdNotes(buildTree([...pages, ...files], folders)), [pages, files, folders])
  const matches = useMemo(
    () => (q ? [...pages, ...files].filter((p) => baseName(p).toLowerCase().includes(q)) : []),
    [q, pages, files],
  )
  // web(无 amadeusSync,库本身就在云端):同步 Vault 分区按 .forsion-vault 标记文件推导
  // (桌面 entryEnable 时写入云端 vault 根;详见 cloudBridge 的 amadeusCloudVaults)。
  const [webVaultNames, setWebVaultNames] = useState<string[]>([])
  const [webVaultDevices, setWebVaultDevices] = useState<Record<string, VaultDevice[]>>({})
  useEffect(() => {
    const w = window as { amadeusCloudVaults?: () => Promise<string[]>; amadeusCloudVaultDevices?: (names: string[]) => Promise<Record<string, VaultDevice[]>> }
    if (!w.amadeusCloudVaults || window.amadeusSync) return
    let alive = true
    void w.amadeusCloudVaults().then((names) => {
      if (!alive) return
      setWebVaultNames(names)
      void w.amadeusCloudVaultDevices?.(names).then((d) => { if (alive) setWebVaultDevices(d) }).catch(() => {})
    }).catch(() => {})
    return () => { alive = false }
  }, [pages, folders]) // 树刷新时重推导(标记文件出现/消失)
  // 云端侧:根节点按「同步 Vault 文件夹」切分——桌面=注册表云名(恒显,镜像未拉到时 node=null
  // 显示等待文案)**并上镜像里的标记推导**;web=标记推导。其余节点归「Cloud工作区」。
  // ⚠️并集不是冗余:注册表只认本机开过的(换台设备恒空),标记只认已拉到镜像的(刚开启时还没有)。
  const cloudSections = useMemo(() => {
    const isDesktopCloud = !!window.amadeusSync && vaultKind === 'legacy-mirror'
    // web(库本身在云端)恒走云端样式——落进下面的本地分支会把 vault UUID 当 <Vault名> 显示。
    const isWebCloud = !window.amadeusSync && !!(window as { amadeusCloudVaults?: unknown }).amadeusCloudVaults
    if (!isDesktopCloud && !isWebCloud) return null
    // 本机注册表里条目全关掉的记录不算在同步(关闭时标记也删了),不再占一个分区。
    const mine = new Set(isDesktopCloud ? entryVaults.filter((v) => v.entries.length).map((v) => v.cloudName) : [])
    const names = isDesktopCloud ? [...new Set([...mine, ...mirrorVaults])].sort() : webVaultNames
    const devicesOf = isDesktopCloud ? mirrorVaultDevices : webVaultDevices
    const nodeOf = new Map(tree.children.filter((n) => n.kind === 'folder').map((n) => [n.path, n]))
    const vaultSecs = names.map((name) => {
      // 只认自有属性:库名可以叫 constructor / toString,普通对象上会取到继承来的函数。
      const own = Object.prototype.hasOwnProperty.call(devicesOf, name) ? devicesOf[name] : undefined
      const devs = Array.isArray(own) ? own : []
      // 本机刚开的同步,标记还没拉回镜像:先把「本机」算上。
      const self = mine.has(name) && myDeviceId && !devs.some((d) => d.id === myDeviceId) ? [{ id: myDeviceId, name: '' }] : []
      return { name, node: nodeOf.get(name) ?? null, devices: [...self, ...devs], mine: mine.has(name) }
    })
    const nameSet = new Set(names)
    const rest = tree.children.filter((n) => !(n.kind === 'folder' && nameSet.has(n.path)))
    return { vaultSecs, rest, mine }
  }, [tree, entryVaults, mirrorVaults, mirrorVaultDevices, myDeviceId, onlineVault, vaultKind, webVaultNames, webVaultDevices])

  // 白板/PDF/.db/仪表盘/图片 开在各自的独立视图、activePage 不归树管 → 聚焦主 tab 是这类视图时
  // 按其文件参数点亮对应行(编辑器/其他视图聚焦时回落 activePage,原行为)。mainTabs 随激活变化刷新。
  // 表与导航历史共用(FILE_VIEW_PARAM)。漏在表外的视图会回落 activePage = 亮错行(仪表盘曾如此)。
  const mainTabs = useWorkspace((s) => s.mainTabs)
  const activeViewFile = useMemo(() => {
    // ⚠️ 桌面按 activeMainPanel 定主区前台 leaf:点左侧栏**自己的标签头**会把 dockview activePanel 挪进侧栏,
    //    mainTabs[].active 全变 false → 回落 activePage 亮错行(09-16 active-tab.e2e T2)。单列壳 api 恒 null,照旧看 mainTabs。
    const api = useWorkspace.getState().api
    const am = api ? activeMainPanel(api) : null
    const tab = am ? { id: am.id, type: String(((am.params ?? {}) as { __type?: unknown }).__type ?? '') } : mainTabs.find((x) => x.active)
    const key = tab && FILE_VIEW_PARAM[tab.type]
    // leafById 两壳皆有;移动单列壳 api 恒 null(getPanel 读法在手机上恒 null→白板/PDF 树行不亮)。
    const v = key ? (useWorkspace.getState().leafById(tab!.id)?.params as Record<string, unknown> | undefined)?.[key] : null
    return typeof v === 'string' ? v : null
  }, [mainTabs])
  // 笔记里点双链 / 后退 / 点标签换了当前这篇:点开上一篇时留下的单选跟过去,不然上一行的选中底色还亮着(12-04 实报)。
  const currentRow = activeViewFile ?? activePage
  useSelectionFollowsActive(sel, currentRow)
  // 同一件事的另一半:新的这篇在树上得看得见才谈得上「高亮跟过去」—— 展开它所在的文件夹、滚到看得见(不闪,闪是面包屑「定位」的)。
  // 只在当前这篇换了的时候做一次:用户之后自己收起那个文件夹,不会被拽开。
  const revealedRow = useRef<string | null>(null)
  useEffect(() => {
    if (!currentRow || revealedRow.current === currentRow) return
    revealedRow.current = currentRow
    const dir = parentOf(currentRow)
    if (dir) setExpanded((prev) => {
      const add = prefixesOf(dir).filter((f) => !prev.has(f))
      return add.length ? new Set([...prev, ...add]) : prev
    })
    requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLElement>(`[data-sel-id="${CSS.escape(currentRow)}"]`)?.scrollIntoView({ block: 'nearest' }))
  }, [currentRow]) // eslint-disable-line react-hooks/exhaustive-deps

  // 插件声明的文件类型(如 .mindmap.md):订阅后插件加载即重渲,树行随之显示专属图标 + 点击改道文件类型视图。
  const pluginFileTypes = usePluginStore((s) => s.fileTypes)
  // 插件贡献的「新建 X」项:进 root/folder 右键菜单,和内置 新建笔记/Base/白板 并列。
  const pluginFileCreators = usePluginStore((s) => s.fileCreators)
  /** 点插件「新建 X」:先展开父文件夹,再交给插件 run(parentFolder)(内部 writeFile+openFile,openFile 会 refreshStructure)。
   *  run 多为异步 → 必须 await 其 promise,否则创建失败只会静默(菜单已关,用户以为建好了)。 */
  const runFileCreator = (parent: string, label: string, run: (p: string) => void | Promise<void>): void => {
    setMenu(null)
    if (parent) setExpanded((prev) => new Set([...prev, ...prefixesOf(parent)]))
    void Promise.resolve()
      .then(() => run(parent))
      .catch((e: unknown) => {
        console.error('[plugin] file creator failed', e)
        useApp.getState().toast(translate('amxv.fileCreatorFailed', { label, e: e instanceof Error ? e.message : String(e) }), true)
      })
  }

  const toggle = (f: string): void => setExpanded((prev) => {
    const n = new Set(prev); n.has(f) ? n.delete(f) : n.add(f); return n
  })
  /** 拖笔记进文件夹 / 拖回根目录(复用会话列表的 HTML5 drag 模式)。 */
  const dropTo = (folder: string): void => {
    // 拖的是已选中的行 → 整批搬。守卫逐项复核:单拖时 mergedDragOver 已挡过,但整批里
    // 可能只有其中一项非法(如把笔记拖进它自己的 .fd 子树),不能一票放行也不能一票否决。
    const paths = (dragPath ? sel.batch(dragPath) : []).filter((p) => {
      if (parentOf(p) === folder) return false
      if (isNoteMd(p)) {
        const dfd = fdDirOf(p)
        if (folder === dfd || folder.startsWith(`${dfd}/`)) return false
      }
      return true
    })
    setDragPath(null)
    setDragOver(null)
    const store = pageStoreFor(activePageScope())
    // 每项都带全局 flush、路径广播、.fd 级联与目录刷新。等上一项完整收尾后再搬下一项,
    // 否则一批拖放会同时重写同步注册表,也会让较早的目录刷新盖掉后一个移动的结果。
    void (async () => {
      for (const p of paths) await store.getState().movePage(p, folder)
    })().catch((e: unknown) => store.setState({ error: String(e) }))
  }
  // ── OS 文件拖入文件树 → 存入库为文件(不嵌入),类似文件管理器导入 ──
  const hasFilesType = (e: RDragEvent<HTMLElement>): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')
  /** 应用内的路径拖拽(文件面板 / 工作区文件视图的行,载荷是主机绝对路径)。
   *  ⚠️ 只认 PATHS_MIME:树内搬笔记走的是 REF_MIME(setChatRefDrag 只写这一种)+ 本地态 dragPath,
   *  两者不重叠 —— 否则这条分支会抢在 dropTo 之前吃掉事件,把「拖笔记进文件夹」搞坏,
   *  且拿到的是 vault 相对路径喂给 copyHostFiles(主机绝对路径)= 乱复制。
   *  只在**本地库**接:copyHostFiles 是主进程 fs,云侧库根本没有可写的本地目录。
   *  落点与 OS 文件同一套:进文件夹走 copyHostFiles;进笔记正文先经 filesFromHostPaths
   *  (fs:readFile → File)再汇入同一条插入链。 */
  const hasHostPaths = (e: RDragEvent<HTMLElement>): boolean =>
    takesHostPaths(
      Array.from(e.dataTransfer?.types ?? []),
      !!vaultRoot && !!window.tangu?.copyHostFiles && vaultKind === 'local',
      { paths: PATHS_MIME, ref: REF_MIME },
    )
  const readHostPaths = (e: RDragEvent<HTMLElement>): string[] => {
    if (!hasHostPaths(e)) return []
    try {
      const v: unknown = JSON.parse(e.dataTransfer?.getData(PATHS_MIME) || 'null')
      return Array.isArray(v) ? (v as string[]) : []
    } catch { return [] /* 不是本家载荷 */ }
  }
  const hostPathsDrop = (e: RDragEvent<HTMLElement>, folder: string): boolean => {
    const paths = readHostPaths(e)
    if (!paths.length) return false
    e.preventDefault(); e.stopPropagation()
    setDragOver(null)
    void window.tangu!.copyHostFiles!(paths, folder ? `${vaultRoot}/${folder}` : vaultRoot!)
      .catch((err: unknown) => useUiStore.getState().notify(translate('amxv.copyFailed', { e: err instanceof Error ? err.message : String(err) })))
      // ⚠️ 刷树放 finally:主进程是逐件复制,中途失败时**前面几件已经落盘了**,只在成功时刷 = 树停在旧
      // 状态,用户照提示重试 → 已复制的那些又被复制一遍(重名副本)。(codex 评审 2026-08-25)
      .finally(() => { void ps().refreshStructure() })
    return true
  }
  /** 路径拖拽落到**笔记行**:先把主机文件读成 File,再走与 OS 文件完全同一条 importToPage。 */
  const hostPathsToPage = (e: RDragEvent<HTMLElement>, page: string): boolean => {
    const paths = readHostPaths(e)
    if (!paths.length) return false
    e.preventDefault(); e.stopPropagation()
    setDragOver(null)
    void openNote(page)
      .then(() => filesFromHostPaths(paths))
      .then((files) => { if (files.length) insertIntoPage(files, page) })
    return true
  }
  /** 悬停:OS 文件(无内部 dragPath)也点亮目标落区并允许 copy。返回 true=已按 Files 处理。 */
  const filesDragOver = (e: RDragEvent<HTMLElement>, target: string): boolean => {
    if (!hasFilesType(e) && !hasHostPaths(e)) return false
    e.preventDefault(); e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    if (dragOver !== target) setDragOver(target)
    return true
  }
  /** 落下:OS 文件 / 应用内路径 → 导入到 target 文件夹(空串=库根);都不是则返回 false 交内部搬动。 */
  const filesDrop = (e: RDragEvent<HTMLElement>, target: string): boolean => {
    if (hostPathsDrop(e, target)) return true
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return false
    e.preventDefault(); e.stopPropagation()
    setDragOver(null)
    void importToFolder(files, target)
    return true
  }
  /** 一行的落点(用户口径「拖到准确的文件夹或文件里面」):普通笔记 = **进这篇笔记**(打开它 + 走
   *  编辑器同一条导入链:存附件并插入嵌入/链接);白板 / 仪表盘 / 插件文件类型收不了正文,与附件行
   *  一样归**它所在的文件夹**。合并笔记(.fd)保持既有语义:落进它的 .fd(Notion「笔记即文件夹」)。
   *  此前普通行根本不是落区(被 rootFilesOver 的 skip 选择器当取消),拖上去毫无反应。
   *  ponytail: 不按文件类型再细分,要「附件挂到某个 PDF 上」这种再说。 */
  const rowTarget = (path: string, mergedFd?: string) =>
    rowDropTarget(path, { mergedFd, pluginFile: !!findFileType(pluginFileTypes, path) })
  /** 插进某篇笔记的正文:v4(unified 实例已挂载)经 lifecycle 递入,v3 才走 importToPage ——
   *  ⚠️ v4 面板的 `activePage` 恒 null(真源是 activeNotePath),而 importToPage 的正文占位正是按
   *  `activePage === page` 判活,直接调它会「附件存进去了、正文一个字没变」(e2e 2b 实证)。 */
  const insertIntoPage = (files: File[], page: string): void => {
    if (!insertFilesForPath(page, files)) void importToPage(files, page)
  }
  const rowFilesOver = (e: RDragEvent<HTMLElement>, path: string, mergedFd?: string): boolean =>
    filesDragOver(e, dropKeyOf(rowTarget(path, mergedFd)))
  const rowFilesDrop = (e: RDragEvent<HTMLElement>, path: string, mergedFd?: string): boolean => {
    const tgt = rowTarget(path, mergedFd)
    // 应用内路径拖拽:落点与 OS 文件同一套(笔记进正文,其余进文件夹)。
    if ('page' in tgt ? hostPathsToPage(e, tgt.page) : hostPathsDrop(e, tgt.folder)) return true
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return false
    e.preventDefault(); e.stopPropagation()
    setDragOver(null)
    const dest = rowTarget(path, mergedFd)
    // 笔记:先打开(openNote 内含白板/仪表盘/插件类型的毁档防线,且 await 到该页真正装载),再插进正文。
    if ('page' in dest) void openNote(dest.page).then(() => insertIntoPage(files, dest.page))
    else void importToFolder(files, dest.folder)
    return true
  }
  // 根/分区空白落区:仅真空白才导入到库根;落在行/组(skip 选择器)上=取消(与内部拖拽语义一致)。
  // skip 因区而异:外层 t2s-scroll 要排掉分区体 .t2s-group-sessions,而 Vault 段体本身就是
  // .t2s-group-sessions(它是落区容器,排自己会使自身空白无法接收),故各传各的选择器。
  const rootFilesOver = (e: RDragEvent<HTMLElement>, skipSel: string): boolean => {
    if (!hasFilesType(e) && !hasHostPaths(e)) return false
    if (!(e.target as HTMLElement).closest(skipSel)) filesDragOver(e, '')
    return true
  }
  const rootFilesDrop = (e: RDragEvent<HTMLElement>, skipSel: string): boolean => {
    if (!hasFilesType(e) && !hasHostPaths(e)) return false
    if (!(e.target as HTMLElement).closest(skipSel)) filesDrop(e, '')
    return true
  }
  const commitRename = (): void => {
    const path = renaming
    setRenaming(null)
    // 按类型分派(插件复合后缀补回、笔记连带全库反链、多维表 renameDb)在 lib/entryRename,双链右键「重命名」共用这一份。
    if (path && draft.trim()) void renameVaultEntry(path, draft)
  }
  const startRename = (path: string): void => {
    const initial = renameDraft(path)
    if (initial == null) return
    setDraft(initial)
    setRenaming(path); setMenu(null)
  }
  const newFolder = async (parent: string): Promise<void> => {
    const name = (await askString(
      parent ? translate('amadeus.new.folderIn', { folder: folderName(parent) }) : translate('amadeus.new.folder'),
      translate('amadeus.default.folder'),
    ))?.trim()
    if (name) {
      void ps().createFolder(parent, name)
      // 展开父链,否则折叠父级下新建的子文件夹看不见(用户会误以为没建成)。
      setExpanded((prev) => new Set([...prev, ...prefixesOf(parent ? `${parent}/${name}` : name)]))
    }
    setMenu(null)
  }
  /** 新建 base(.db 多维表):出生即 文件名=title。saveAttachment 撞名会静默加 -1 后缀破坏一致性,先挡重名。 */
  const newBase = async (parent: string): Promise<void> => {
    setMenu(null)
    const name = (await askString(
      parent ? translate('amadeus.new.databaseIn', { folder: folderName(parent) }) : translate('amadeus.new.database'),
      translate('amadeus.default.database'),
    ))?.trim().replace(/[\\/]/g, '')
    if (!name) return
    const rel = parent ? `${parent}/${name}.db` : `${name}.db`
    if (ps().files.some((f) => f.replace(/\\/g, '/') === rel)) {
      window.alert(translate('amadeus.exists', { name: `${name}.db` }))
      return
    }
    void (async () => {
      const bytes = new TextEncoder().encode(serializeDb(emptyDb(name)))
      await amadeus.saveAttachment('', `${name}.db`, bytes, { mode: 'vault', folder: parent })
      track('base.create'); act('base.create', { f: rel })
      await ps().refreshStructure()
      if (parent) setExpanded((prev) => new Set([...prev, ...prefixesOf(parent)]))
      openDb(rel)
    })().catch((e: unknown) => window.alert(translate('amxv.newBaseFailed', { e: e instanceof Error ? e.message : String(e) })))
  }
  /** 新建白板(.excalidraw.md):创建流程在 amadeusNav.createDrawing(命令面板共用),这里只补树的展开。 */
  const newDrawing = (parent: string): void => {
    setMenu(null)
    void createDrawing(parent).then((rel) => {
      if (rel && parent) setExpanded((prev) => new Set([...prev, ...prefixesOf(parent)]))
    })
  }
  const newNotebook = (parent: string): void => {
    setMenu(null)
    void createNotebook(parent).then((rel) => {
      if (rel && parent) setExpanded((prev) => new Set([...prev, ...prefixesOf(parent)]))
    })
  }
  /** 新建仪表盘(.dashboard.md):同上,创建流程在 amadeusNav.createDashboard。 */
  const newDashboard = (parent: string): void => {
    setMenu(null)
    void createDashboard(parent).then((rel) => {
      if (rel && parent) setExpanded((prev) => new Set([...prev, ...prefixesOf(parent)]))
    })
  }
  const clip = useNoteClipboard(s => s.clip)
  const cutting = (p: string) => clip?.mode === 'cut' && clip.root === vaultRoot && clip.items.some(i => i.source === p)
  const ambiguous = !!q || flatList || tagsTab || inListSearch
  const selected = () => sel.ids.filter(p => scrollRef.current?.querySelector('[data-sel-id="' + CSS.escape(p) + '"]'))
  const pickFiles = (dest: string) => {
    const scope = vaultScopeKey(ps())
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.onchange = () => {
      if (input.files && scope === vaultScopeKey(ps()) && !foreignVaultOwner(useSharedVault.getState())) void importToFolder(Array.from(input.files), dest)
    }
    input.click()
  }
  const clipItems = (folder?: string): SheetMenuItem[] => {
    const paths = folder ? [folder] : selected()
    const local = canTransfer(vaultRoot)
    const target = !folder && ambiguous ? t('treeClip.target') : undefined
    const reason = !local ? t('treeClip.local') : !paths.length ? t('treeClip.select') : undefined
    const pasteReason = target ?? (!local || (clip && clip.root !== vaultRoot) ? t('treeClip.local') : !clip ? t('treeClip.empty') : undefined)
    const run = (fn: () => unknown) => () => { setMenu(null); if (ps().vaultRoot === vaultRoot) void fn() }
    const count = paths.length ? ' (' + paths.length + ')' : ''
    return [
      { id: 'paste', label: t('treeClip.paste', { n: clip?.items.length ?? 0 }), icon: <ClipboardPaste size={13} />, disabled: !!pasteReason, detail: pasteReason, run: run(() => pasteNotes(folder ?? '', clip)) },
      { id: 'cut', label: t('treeClip.cut') + count, icon: <Scissors size={13} />, disabled: !!reason, detail: reason, run: run(() => markNotes(paths, 'cut')) },
      { id: 'copy', label: t('treeClip.copy') + count, icon: <Copy size={13} />, disabled: !!reason, detail: reason, run: run(() => markNotes(paths, 'copy')) },
      ...(folder ? [{ id: 'duplicate', label: t('treeClip.duplicate'), icon: <CopyPlus size={13} />, disabled: !!reason, detail: reason, run: run(() => markNotes(paths, 'copy', true)) }]
        : [{ id: 'all', label: t('treeClip.all'), icon: <ListChecks size={13} />, run: run(sel.selectVisible) }]),
      ...(clip?.mode === 'cut' ? [{ id: 'cancel-cut', label: t('treeClip.cancel'), icon: <Undo2 size={13} />, run: run(clearNoteClip) }] : []),
      ...(!foreignOwner && vaultKind !== 'shared' ? [{ id: 'import', label: t('treeClip.import'), icon: <FileInput size={13} />, disabled: !!target, detail: target, run: run(() => pickFiles(folder ?? '')) }] : []),
    ]
  }
  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement
    if (e.defaultPrevented || e.nativeEvent.isComposing || el.closest('input,textarea,[contenteditable],select,[role=textbox]')) return
    const row = el.closest<HTMLElement>('[data-sel-id]')?.dataset.selId
    const folder = el.closest<HTMLElement>('[data-folder-target]')?.dataset.folderTarget
    if (!row && !folder && el !== e.currentTarget) return
    const paths = folder ? [folder] : row && !sel.has(row) ? [row] : selected()
    const key = e.key.toLowerCase()
    if (key === 'escape' && clip?.mode === 'cut') clearNoteClip()
    else if (key === 'f2' && paths.length === 1) folder ? renameFolder(folder) : startRename(paths[0])
    else if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
    else if (key === 'a') sel.selectVisible()
    else if (!canTransfer(vaultRoot)) return
    else if ((key === 'c' || key === 'x') && paths.length) void markNotes(paths, key === 'x' ? 'cut' : 'copy')
    else if (key === 'v' && clip && (folder || !ambiguous)) {
      // External clipboard changes are not observable on all hosts. A shortcut
      // must not silently move an older cut when the user meant to paste text.
      if (window.confirm(t(clip.mode === 'cut' ? 'treeClip.keyMove' : 'treeClip.keyPaste', { n: clip.items.length, dest: folder || '/' }))) {
        void pasteNotes(folder ?? '', clip)
      }
    }
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  /** 根目录「新建」菜单的唯一一份条目:空白处右键的 Web 菜单与手机主按钮长按的原生半屏(useNativeSheetMenu)都从这里渲染。 */
  const creationItems = (folder: string): SheetMenuItem[] => [
    { id: 'new-note', label: t('amadeus.new.note'), icon: <SquarePen size={13} />, run: () => {
      if (folder) {
        setExpanded(prev => new Set([...prev, ...prefixesOf(folder)]))
        void ps().createPageInFolder(folder)
      } else void ps().createPage()
      setMenu(null)
    } },
    { id: 'new-folder', label: t(folder ? 'amxv.menu.newSubfolder' : 'amadeus.new.folder'), icon: <FolderPlus size={13} />, run: () => { void newFolder(folder) } },
    { id: 'new-database', label: t('amadeus.new.database'), icon: <Database size={13} />, run: () => { void newBase(folder) } },
    { id: 'new-drawing', label: t('amadeus.new.drawing'), icon: <PenTool size={13} />, run: () => newDrawing(folder) },
    { id: 'new-notebook', label: t('amadeus.new.notebook'), icon: <Notebook size={13} />, run: () => newNotebook(folder) },
    { id: 'new-dashboard', label: t('amadeus.new.dashboard'), icon: <LayoutDashboard size={13} />, run: () => newDashboard(folder) },
    ...pluginFileCreators.map((o): SheetMenuItem => ({
      id: `creator:${o.item.id}`, label: o.item.label,
      icon: <span style={{ display: 'inline-flex', width: 13, justifyContent: 'center', fontSize: 13 }}>{resolveIcon(o.item.icon, '📄')}</span>,
      run: () => runFileCreator(folder, o.item.label, o.item.run),
    })),
  ]
  const rootMenu = menu?.kind === 'root' ? menu : null
  const protectedFolder = (f: string) => !!(cloudLib && !f.includes('/') && cloudSections?.vaultSecs.some(v => v.name === f))
  const renameFolder = (f: string) => {
    if (protectedFolder(f)) return
    const scope = vaultScopeKey(ps())
    void askString(t('amxv.renameFolder'), folderName(f)).then(name => {
      if (name?.trim() && scope === vaultScopeKey(ps()) && ps().folders.includes(f)) void ps().renameFolder(f, name.trim())
    })
  }
  const moveItem = (paths: string[]): SheetMenuItem => ({
    id: 'move-to', icon: <FolderInput size={13} />, label: t('treeMenu.move'), run: async () => {
      if (!vaultRoot || !canTransfer(vaultRoot)) return
      const snapshot = await markNotes(paths, 'cut', false, vaultRoot, true)
      if (snapshot && canTransfer(vaultRoot)) setMove(snapshot)
    },
  })
  const treeMenu = ({ path: f, kind, creationOnly }: Ctx): SheetMenu => {
    if (creationOnly) return { title: t('amxv.phone.new'), sections: [{ items: creationItems(f) }] }
    const protectedReason = t('ssync.web.rootProtected')
    const del: SheetMenuItem = { id: 'delete', danger: true, label: t('amxv.menu.delete'), icon: <Trash2 size={13} />, disabled: true, detail: protectedReason }
    if (kind === 'vaultsec') return { sections: [{ items: [
      { id: 'unmark', disabled: true, detail: protectedReason, label: t('amxv.menu.vaultSectionOff'), icon: <FolderMinus size={13} /> },
      ...(protectCloudSections ? [del] : []),
    ] }] }
    const create = { id: 'new', label: t('treeMenu.new'), icon: <Plus size={13} />, children: [{ items: creationItems(f) }] }
    const clipRows = clipItems(f)
    const importRows = clipRows.filter(it => it.id === 'import')
    const edits = clipRows.filter(it => !['duplicate', 'import'].includes(it.id))
    const paste = edits.shift()
    if (paste) edits.splice(2, 0, paste)
    if (kind === 'root') {
      const tools: SheetMenuItem[] = []
      if (canRevealInFileManager() && !onlineVault && vaultRoot && window.tangu?.revealHostPath) tools.push({
        id: 'reveal', label: t('objects.file.reveal'), icon: <FolderOpen size={13} />, run: () => window.tangu?.revealHostPath?.(vaultRoot),
      })
      tools.push({ id: 'refresh', label: t('treeMenu.refresh'), icon: <RefreshCw size={13} />, run: () => ps().refreshStructure() })
      // The phone's long-press is a creation shortcut. Keep all creators
      // one tap away and omit desktop-only file transfer actions.
      if (phone) return { title: t('amxv.phone.new'), sections: [{ items: creationItems(f) }, { items: [...importRows, ...tools] }] }
      return { title: t('amxv.phone.new'), sections: [{ items: [create, ...importRows] }, { items: edits }, { items: tools }] }
    }
    const blocked = protectedFolder(f)
    const actions: SheetMenuItem[] = [
      { id: 'rename', label: t('amxv.menu.rename'), icon: <Pencil size={13} />, disabled: blocked, detail: blocked ? protectedReason : undefined, run: () => renameFolder(f) },
    ]
    if (canRevealInFileManager() || onlineVault) actions.push({ id: 'reveal', disabled: !!onlineVault, label: t('objects.file.reveal'), icon: <FolderOpen size={13} />, run: () => void amadeus.revealInFileManager(f) })
    if (fullSync && vaultKind === 'local') {
      const st = entrySyncState(vaultRoot, f, v2Status)
      actions.push({ id: 'sync', label: entryLabel(st, 'folder'), icon: <span data-sync-entry={st || 'off'}>{st === 'explicit' ? <CloudOff size={13} /> : <Cloud size={13} />}</span>, run: () => runEntry(f, 'folder') })
    }
    if (legacySync && window.amadeusSync?.entrySyncEnable && vaultKind === 'local') {
      actions.push(isSyncedEntry(vaultRoot, f)
        ? { id: 'sync-off', label: t('amxv.menu.cloudSyncOff'), icon: <CloudOff size={13} />, run: () => void window.amadeusSync!.entrySyncDisable!(f) }
        : { id: 'sync-on', label: t('amxv.menu.cloudSyncOn'), icon: <Cloud size={13} />, run: () => openCloudSyncDialog(f, 'folder') })
    }
    if (!onlineVault && markSupported && cloudLib && !f.includes('/') && !blocked) actions.push({
      id: 'mark', label: t('amxv.menu.vaultSectionOn'), icon: <FolderSync size={13} />, run: () => markVaultSection(f, true),
    })
    if (!onlineVault && window.amadeusCollab) actions.push({
      id: 'publish', label: t('amxv.menu.publishFolder'), icon: <Share2 size={13} />, run: () => {
        // 云端那个文件夹里可能有这台电脑没有同步的文件,整个发布会一起公开;旧注册前缀在完整模式下也不可信
        if (fullSync && vaultKind === 'local') { useApp.getState().toast(t('ssync.share.folder')); return }
        const cloudPath = cloudPathFor(entryVaults, vaultRoot, vaultKind, f)
        if (!cloudPath) { openCloudSyncDialog(f, 'folder'); return }
        void window.amadeusCollab!.createPublish('subtree', cloudPath)
          .then((s) => navigator.clipboard.writeText(s.url).then(() => useApp.getState().toast(t('amxv.publish.done'))))
          .catch((e) => useApp.getState().toast((e as any)?.code === 'QUOTA' ? ((e as Error).message || t('amxv.publish.quota')) : (e as any)?.status === 404 ? t('amxv.publish.notUploaded') : t('amxv.publish.failed'), true))
      },
    })
    if (!blocked) {
      del.disabled = false
      del.detail = undefined
      del.run = () => { if (ps().vaultRoot === vaultRoot && confirmedDelete('folder', f)) void ps().deleteFolder(f) }
    }
    const more = actions.filter(it => !['reveal', 'rename'].includes(it.id))
    const organize = blocked ? [] : [...(canTransfer() ? [moveItem([f])] : []), ...clipRows.filter(it => it.id === 'duplicate')]
    const paths: SheetMenuItem[] = [{ id: 'copy-path', label: t('objects.file.copyPath'), icon: <Copy size={13} />, run: () => navigator.clipboard.writeText(f).then(clearNoteClip) }]
    const absolute = vaultClipboardPath(vaultRoot, f)
    if (absolute) paths.push({ id: 'copy-absolute', label: t('objects.file.copyAbsolutePath'), icon: <Copy size={13} />, run: () => navigator.clipboard.writeText(absolute).then(clearNoteClip) })
    return { title: folderName(f), sections: [
      { items: [{ id: 'toggle', label: t(expanded.has(f) ? 'treeMenu.collapse' : 'treeMenu.expand'), icon: <Folder size={13} />, run: () => toggle(f) }, create, ...importRows] },
      { items: [...edits, ...actions.filter(it => it.id === 'rename'),
        ...(organize.length ? [{ id: 'organize', label: t('treeMenu.organize'), icon: <FolderInput size={13} />, children: [{ items: organize }] }] : [])] },
      { items: [...actions.filter(it => it.id === 'reveal'), { id: 'paths', label: t('objects.file.copyGroup'), icon: <Copy size={13} />, children: [{ items: paths }] },
        ...(more.length ? [{ id: 'more', label: t('treeMenu.more'), icon: <MoreHorizontal size={13} />, children: [{ items: more }] }] : [])] },
      { items: [del] },
    ] }
  }
  const webTreeMenu = useNativeSheetMenu(menu, () => menu && treeMenu(menu), () => setMenu(null))


  /** 落区高亮一律只看 `dragOver`(它只在「这儿可落」时才被置上)。**别再加 `dragPath &&` 的闸** ——
   *  dragPath 只有树内搬动才有,OS 文件 / 文件面板拖来的东西一律为空,加了闸 = 拖着文件在树上走
   *  完全没有落点反馈(e2e sidebar-drop 1b 实证)。 */
  /** 拖拽悬停在「合并笔记节点」上 = 拖进它的 .fd(Notion 语义);守卫拖自己/拖回原处/拖进自己子树。 */
  const mergedDragOver = (e: RDragEvent<HTMLElement>, notePath: string, fd: string): void => {
    if (filesDragOver(e, fd)) return
    if (!dragPath) return
    e.stopPropagation()
    if (dragPath === notePath || parentOf(dragPath) === fd) return
    if (isNoteMd(dragPath)) {
      const dfd = fdDirOf(dragPath)
      if (fd === dfd || fd.startsWith(`${dfd}/`)) return // 不能把笔记拖进它自己的子树
    }
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dragOver !== fd) setDragOver(fd)
  }

  /** 行的悬停提示:笔记/附件 → 文件名 + 修改/创建时间(走主进程 stat)。vault 未就绪则不弹。 */
  const rowTip = (path: string) => (): Promise<TipLines | null> | null =>
    vaultRoot ? fsTipLines(`${vaultRoot}/${path}`, isNotePath(path) ? baseName(path) : path.split(/[\\/]/).pop() ?? path) : null

  /** 在笔记的 .fd 里建子笔记并打开 —— 行内「+」与右键菜单「新建子笔记」的同一落点。 */
  const newChild = (p: string): void => {
    const stay = birthNavGuard() // 出生可能先问插件、等很久:等完用户已去了别处就不跳
    void ps().createChildNote(p, translate('amadeus.default.note')).then((np) => {
      setExpanded((prev) => new Set([...prev, ...prefixesOf(fdDirOf(p))]))
      // 父页里也出现一行页面行(Notion 子页面;块转页面方案 more.html 第 3 条)。先于导航:父页开着时走它的编辑器插进去。
      void appendPageRow(p, np, [...ps().pages].sort()).catch(() => {})
      if (stay()) void openNote(np) // 勿直调 loadPage:那装的是活动 scope,站在主页/聊天上建子笔记同样不跳(见 createPageInFolder 注)
    }, () => { /* 没建成:birthNoteFile 已提示 */ })
  }

  /** 按路径类型打开对的视图。**判定顺序是毁档防线**:白板(.excalidraw.md)/仪表盘(.dashboard.md)/
   *  插件文件类型(如 .mindmap.md)磁盘上也是 .md,进了 openNote 会被 compiler 当页面改写 = 毁档,
   *  所以必须先于「.md = 笔记」判。行点击与多选菜单共用这一份,别再各写一条链。 */
  // 点一下 = 对象层的「打开」同一份分派(objects/note.tsx 的 openVaultEntry)
  const openEntry = openVaultEntry
  /** 文件行的右键(单选 / 多选 / 手机长按):LCL 对象菜单(objects/note.tsx)+ 本处那一节(新建子笔记、重命名)。 */
  const openFileMenu = (e: RMouseEvent<HTMLElement>, path: string, paths?: string[]): void => {
    e.preventDefault(); e.stopPropagation()
    setMenu(null)
    const many = !!paths && paths.length > 1
    const refs = (many ? paths : [path]).map(noteRef)
    const k = fileKind(path)
    const at = { x: e.clientX, y: e.clientY }
    const here: SheetMenuItem[] = many ? [] : [
      ...(k === 'page' && !isNotebookPath(path) ? [{ id: 'new-child', label: t('amadeus.new.childNote'), icon: <SquarePen size={13} />, run: () => newChild(path) }] : []),
      ...(k === 'page' || k === 'db' ? [{ id: 'rename', label: t('amxv.menu.rename'), icon: <Pencil size={13} />, run: () => startRename(path) }] : []),
      ...(k === 'db' && canShare ? [{ id: 'share', label: t('amxv.shareOrPublish'), icon: <Share2 size={13} />, run: () => setShareFile({ path, x: at.x, y: at.y }) }] : []),
    ]
    const objectMenu = buildObjectMenu({
      refs,
      place: { kind: 'tree' },
      placeSections: here.length ? [{ items: here }] : [],
      // 真删掉了才清选区;取消确认、全部没删成时选区留着(同以前取消就不动)
      onDone: (id, rs) => { if (many && id === 'note.delete' && rs.some((x) => x.ok)) sel.clear() },
    })
    const rows = objectMenu.sections.flatMap(s => s.items)
    const take = (...ids: string[]) => rows.filter(it => ids.includes(it.id))
    const common = take('note.open', 'note.openInNewTab')
    const modes = take('note.openWithSystem', 'note.openBuiltinReader')
    const links = take('note.copyWiki', 'note.copyAbsolutePath', 'note.copyPath')
    const edits = take('note.cutFile', 'note.copyFile', 'rename')
    const organize = take('note.duplicate', 'note.star', 'new-child')
    if (canTransfer(vaultRoot)) organize.unshift(moveItem(refs.map(r => r.id)))
    const reveal = take('note.reveal')
    const share = take('share')
    const primary = [...share, ...common, ...modes, ...edits, ...organize, ...links, ...reveal]
    const more = rows.filter(it => !primary.includes(it) && !it.danger)
    const group = (id: string, label: string, icon: ReactNode, items: SheetMenuItem[]): SheetMenuItem[] =>
      items.length < 2 ? items : [{ id, label, icon, children: [{ items }] }]
    objectMenu.sections = [
      { items: [...common, ...group('open-with', t('objects.file.openGroup'), <FolderOpen size={13} />, modes)] },
      { items: [...edits, ...group('organize', t('treeMenu.organize'), <FolderInput size={13} />, organize)] },
      { items: [...share, ...reveal, ...group('links', t('objects.file.copyGroup'), <Copy size={13} />, links),
        ...group('more', t('treeMenu.more'), <MoreHorizontal size={13} />, more)] },
      { items: rows.filter(it => it.danger) },
    ]
    openMenu({ menu: objectMenu, x: e.clientX, y: e.clientY, returnFocus: e.currentTarget })
  }


  /** 手机「最近 / 白板」两档的行:名字 + 所在文件夹,行尾是最近一次打开的时刻;左滑出 收藏 / 重命名 / 删除。
   *  点、长按(菜单)、改名、删除都走树里那一行的同一套流程 —— 这里只是另一种摆法。 */
  const flatRow = (path: string, at: number): ReactNode => {
    const isDraw = isDrawingPath(path)
    const isDash = !isDraw && isDashboardPath(path)
    const ft = !isDraw && !isDash ? findFileType(pluginFileTypes, path) : undefined
    const isNote = !isDraw && !isDash && !ft && isNotePath(path)
    const isPage = isNote || isDash
    const isBook = isNote && isNotebookPath(path)
    const LeadIcon = isDbPath(path) ? Database : isDraw ? PenTool : isDash ? LayoutDashboard : isBook ? Notebook : isNote ? FileText : isImagePath(path) ? FileImage : Paperclip
    const starred = starredPaths.includes(path)
    const actions: SwipeAction[] = [
      ...(isPage ? [
        { id: 'star', label: t(starred ? 'amxv.menu.unstar' : 'amxv.menu.star'), icon: starred ? <StarOff /> : <Star />, run: () => useAmadeusPrefs.getState().toggleStar(path) },
        { id: 'rename', label: t('amxv.menu.rename'), icon: <Pencil />, run: () => startRename(path) },
      ] : []),
      // 删除照旧:笔记走 deleteNoteFlow(确认 + 独占附件),其余文件确认后直接删
      { id: 'delete', label: t('amxv.menu.delete'), icon: <Trash2 />, tone: 'danger', run: () => { if (isPage) void deleteNoteFlow(path); else if (confirmedDelete('file', path)) void ps().deletePage(path) } },
    ]
    return (
      <SwipeRow key={path} actions={actions}>
        <SidebarRow
          as="button"
          className={path === (activeViewFile ?? activePage) ? 'active' : undefined}
          style={{ paddingLeft: undefined }}
          lead={icons[path] ? <span className="amx-page-emoji">{icons[path]}</span> : <LeadIcon className="t2s-lead-icon t2s-dim" />}
          trailing={at ? <span className="t2s-srow-time">{formatRowTime(at)}</span> : undefined}
          onClick={() => openEntry(path)}
          onContextMenu={(e) => openFileMenu(e, path)}
        >
          {renaming === path ? (
            <input
              ref={renameRef}
              className="t2s-rename"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(null) }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="t2s-srow-text">
              <span className="t2s-srow-title">{ft ? fileTypeBaseName(path, ft.extensions) : isDraw ? baseName(path).replace(/\.excalidraw$/i, '') : isBook ? notebookName(path) : isNote ? baseName(path) : isDbPath(path) ? dbBaseName(path) : path.split(/[\\/]/).pop()}</span>
              {isBook
                ? <span className="t2s-srow-sub">{[t('amxv.notebookPages', { n: String(bookPages.get(path) ?? 0) }), parentOf(path)].filter(Boolean).join(' · ')}</span>
                : parentOf(path) && <span className="t2s-srow-sub">{parentOf(path)}</span>}
            </span>
          )}
        </SidebarRow>
      </SwipeRow>
    )
  }

  const row = (path: string, depth = 0, merged?: { fd: string; open: boolean; count: number }): ReactNode => {
    // 白板(.excalidraw.md)磁盘上也是 .md,必须先于「笔记」判定:进了 openNote 会被 compiler 当页面改写=毁档。
    const isDraw = isDrawingPath(path)
    // 仪表盘(.dashboard.md):**是**一份合法笔记,进编辑器也不会坏文件;先判只是为了打开对的那个视图。
    const isDash = !isDraw && isDashboardPath(path)
    // 插件文件类型(如 .mindmap.md):磁盘是 .md 但归插件管,先于「笔记」判定,免进 openNote 被 compiler 改写=毁档。
    const ft = !isDraw && !isDash ? findFileType(pluginFileTypes, path) : undefined
    const isNote = !isDraw && !isDash && !ft && isNotePath(path)
    const isBook = isNote && isNotebookPath(path)
    // 无 emoji 时的类型兜底图标(md 笔记也有 —— 用户要求)。尺寸由 CSS .t2s-lead-icon 定,勿传 size。
    const LeadIcon = isDbPath(path) ? Database : isDraw ? PenTool : isDash ? LayoutDashboard : isBook ? Notebook : isNote ? FileText : isImagePath(path) ? FileImage : Paperclip
    return (
    <SidebarRow
      key={path}
      as="button"
      elRef={(el) => { if (path === flash) flashRef.current = el as HTMLButtonElement | null }}
      className={`${path === (activeViewFile ?? activePage) ? 'active' : ''}${sel.has(path) ? ' sel' : ''}${path === flash ? ' amx-flash' : ''}${path === dragPath || cutting(path) ? ' dragging' : ''}${dragOver === dropKeyOf(rowTarget(path, merged?.fd)) ? ' amx-drop-into' : ''}`.trim() || undefined}
      selId={path}
      depth={depth}
      // 前导槽:**每行都有**(含文件夹行),故所有图标左边缘对齐、尺寸也一致(见 .t2s-lead)。
      // 槽内恒显图标(emoji 优先,否则类型兜底图标);**可展开的行 hover 才把图标换成箭头**(用户拍板)。
      lead={<>
        {icons[path]
          ? <span className="amx-page-emoji">{icons[path]}</span>
          : ft?.icon
          // 兜底必须给:`resolveIcon` 对**没命中词表的键名**返回兜底(见 components/icons 的三分流)
          // —— 不给的话,插件写了个本宿主还不认识的新键,这个槽会**整个空掉**。
          ? <span className="amx-page-emoji">{resolveIcon(ft.icon, <LeadIcon className="t2s-lead-icon t2s-dim" />)}</span>
          : <LeadIcon className="t2s-lead-icon t2s-dim" />}
        {merged && (
          <span
            className={`t2s-chev t2s-lead-chev${merged.open ? ' open' : ''}`}
            onClick={(e) => { e.stopPropagation(); toggle(merged.fd) }}
          >
            <ChevronRight size={12} />
          </span>
        )}
      </>}
      // 统一点击语义(见 views/itemSelect):裸击开、⌘ 开新标签、shift/option 只动选中态。
      onClick={(e) => {
        const act = sel.click(path, e)
        if (act.open === 'none') return
        openEntry(path, act.open === 'new' ? { newTab: true } : undefined)
      }}
      onContextMenu={(e) => {
        // 右键落在已选中的行上 → 菜单对整批生效;否则改成只选它。
        const ids = sel.batch(path)
        if (ids.length === 1) sel.only(path)
        openFileMenu(e, path, ids)
      }}
      draggable={renaming !== path}
      onDragStart={(e) => {
        // 用元素自身作拖影并按抓取点对齐光标(同会话列表:默认拖影/setState 重渲会让内容与光标错位)。
        const r = e.currentTarget.getBoundingClientRect()
        e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
        // ⚠️ copyMove:树内是移动,拖去文件面板是**复制** —— 源只声明 move 而目标声明 copy,
        // 浏览器按交集协商会把整个投放判成不允许(codex 评审 2026-08-25)。
        e.dataTransfer.effectAllowed = 'copyMove'
        // 拖到聊天区 = 插入 [[笔记]] 引用(树内移动仍靠 dragPath 本地态,多带一个 MIME 不影响)。
        // 拖已选中的行 = 整批(引用与树内移动都按整批走,见 dropTo)。
        const batch = sel.batch(path)
        setChatRefDrag(e.dataTransfer, batch.map((p) => ({ kind: 'note' as const, path: p })))
        // 反向拖(库 → 文件面板):那边按**主机绝对路径**认,故本地库再带一份 PATHS_MIME;
        // 合并笔记连它的 .fd 一起带走,否则子笔记会被落下。云侧库没有本机路径,不带。
        if (vaultRoot && vaultKind === 'local') {
          const abs = batch.flatMap((p) => {
            const fd = isNoteMd(p) ? fdDirOf(p) : ''
            return [`${vaultRoot}/${p}`, ...(fd && folders.includes(fd) ? [`${vaultRoot}/${fd}`] : [])]
          })
          try { e.dataTransfer.setData(PATHS_MIME, JSON.stringify(abs)) } catch { /* 降级:这次拖不出去 */ }
        }
        // 拖进标签栏 / 主区正文 = 在落点开这一个(开法同点击,见 openEntry);树里移动、拖进聊天 / 编辑器照旧优先。
        startOpenDrag(e.dataTransfer, { open: () => openEntry(path) })
        setDragPath(path)
      }}
      onDragEnd={() => { setDragPath(null); setDragOver(null) }}
      // OS 文件对**每一行**都成立(落点见 rowFilesTarget);内部搬动仍只认合并笔记行(.fd)。
      onDragOver={(e) => { if (rowFilesOver(e, path, merged?.fd)) return; if (merged) mergedDragOver(e, path, merged.fd) }}
      onDragLeave={() => { if (dragOver === dropKeyOf(rowTarget(path, merged?.fd))) setDragOver(null) }}
      onDrop={(e) => { if (rowFilesDrop(e, path, merged?.fd)) return; if (!merged) return; e.preventDefault(); e.stopPropagation(); dropTo(merged.fd) }}
      {...tipProps(rowTip(path))}
    >
      {renaming === path ? (
        <input
          ref={renameRef}
          className="t2s-rename"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(null) }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className="t2s-srow-title">
          {ft ? fileTypeBaseName(path, ft.extensions) : isBook ? notebookName(path) : isNote || isDraw ? baseName(path) : isDbPath(path) ? dbBaseName(path) : path.split(/[\\/]/).pop()}
        </span>
      )}
      {/* 行尾顺序:… 在左、+ 在右(同文件夹头);+ 仅笔记有(附件/.db 没有 .fd)。 */}
      <span className="t2s-srow-menu" onClick={(e) => openFileMenu(e, path)}>
        <MoreHorizontal size={14} />
      </span>
      {isBook && <span className="t2s-count" title={t('amxv.notebookPages', { n: String(bookPages.get(path) ?? 0) })}>{bookPages.get(path) ?? 0}</span>}
      {isNote && !isBook && (
        <span className="t2s-srow-menu" title={t('amadeus.new.childNote')} onClick={(e) => { e.stopPropagation(); newChild(path) }}>
          <Plus size={14} />
        </span>
      )}
    </SidebarRow>
    )
  }

  /** 递归渲染树节点(Obsidian 式嵌套):文件夹头 + 展开的子树,均按 depth 缩进。
   *  拖拽时无论是否可落都 stopPropagation,防止事件冒泡让祖先文件夹误抢落点。 */
  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    if (node.kind === 'file') {
      if (!node.children.length) return row(node.path, depth)
      // 合并笔记节点(X.md 吸收了 X.fd):笔记行带 chevron+计数,展开渲染 .fd 子树;expand key = .fd 路径
      // (面包屑定位的 parentOf/prefixesOf 天然产出同一键,免改)。
      const fd = fdDirOf(node.path)
      const open = expanded.has(fd)
      return (
        <div key={node.path}>
          {row(node.path, depth, { fd, open, count: node.children.filter((c) => c.kind === 'file').length })}
          <AnimatedCollapse open={open}>{open && (
            <div
              className={`t2s-group-sessions${dragOver === fd ? ' amx-drop-into' : ''}`}
              onDragOver={(e) => mergedDragOver(e, node.path, fd)}
              onDragLeave={() => { if (dragOver === fd) setDragOver(null) }}
              onDrop={(e) => { if (filesDrop(e, fd)) return; e.preventDefault(); e.stopPropagation(); dropTo(fd) }}
            >
              {node.children.map((c) => renderNode(c, depth + 1))}
            </div>
          )}</AnimatedCollapse>
        </div>
      )
    }
    const folder = node.path
    const isCol = !expanded.has(folder)
    const fileCount = node.children.filter((c) => c.kind === 'file').length
    const dirCount = node.children.length - fileCount
    const folderDragOver = (e: RDragEvent<HTMLDivElement>): void => {
      if (filesDragOver(e, folder)) return
      if (!dragPath) return
      e.stopPropagation()
      if (parentOf(dragPath) === folder) return // 拖回原文件夹 = 不可落(且不让祖先接手)
      if (isNoteMd(dragPath)) {
        const dfd = fdDirOf(dragPath)
        if (folder === dfd || folder.startsWith(`${dfd}/`)) return // 不能把笔记拖进它自己的 .fd 子树
      }
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (dragOver !== folder) setDragOver(folder)
    }
    return (
      <div key={folder}>
        <div
          ref={(el) => { if (folder === flash) flashRef.current = el }}
          className={`t2s-group${folder === flash ? ' amx-flash' : ''}${dragOver === folder ? ' amx-drop-into' : ''}`}
          data-folder-target={folder}
          style={{ paddingLeft: folderPadLeft(depth), opacity: cutting(folder) ? 0.55 : undefined }}
          {...tipProps(() => [tipT('tip.folder', { files: fileCount, folders: dirCount })])}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ kind: 'folder', path: folder, x: e.clientX, y: e.clientY }) }}
          onDragOver={folderDragOver}
          onDragLeave={() => { if (dragOver === folder) setDragOver(null) }}
          onDrop={(e) => { if (filesDrop(e, folder)) return; e.preventDefault(); e.stopPropagation(); dropTo(folder) }}
        >
          {/* 与笔记行同构:前导槽(图标 ↔ hover 换箭头)+ 名字。展开态靠 FolderOpen/Folder 表达
              —— 箭头默认不显了(用户拍板),没有它就得由图标担起「展开了没」这个信息。 */}
          <button className="t2s-group-toggle t2s-folder-row" onClick={() => toggle(folder)}>
            <span className="t2s-lead">
              {isCol ? <Folder className="t2s-lead-icon" /> : <FolderOpen className="t2s-lead-icon" />}
              <span className={`t2s-chev t2s-lead-chev${isCol ? '' : ' open'}`}><ChevronRight size={12} /></span>
            </span>
            <span className="t2s-group-label">{folderName(folder)}</span>
          </button>
          <button className="t2s-group-add" title={t('amxv.folder.actions')} onClick={(e) => { e.stopPropagation(); setMenu({ kind: 'folder', path: folder, x: e.clientX, y: e.clientY }) }}><MoreHorizontal size={14} /></button>
          <button className="t2s-group-add" title={t('amxv.folder.newNoteHere')} onClick={() => { setExpanded((prev) => new Set([...prev, ...prefixesOf(folder)])); void ps().createPageInFolder(folder) }}><Plus size={14} /></button>
        </div>
        {/* 展开的文件夹内部(含其中的笔记行)也是该文件夹的落点——与文件管理器语义一致。 */}
        <AnimatedCollapse open={!isCol}>{!isCol && (
          <div
            className={`t2s-group-sessions${dragOver === folder ? ' amx-drop-into' : ''}`}
            onDragOver={folderDragOver}
            onDragLeave={() => { if (dragOver === folder) setDragOver(null) }}
            onDrop={(e) => { if (filesDrop(e, folder)) return; e.preventDefault(); e.stopPropagation(); dropTo(folder) }}
          >
            {node.children.map((c) => renderNode(c, depth + 1))}
            <FolderUploadRows folder={folder} depth={depth + 1} />
          </div>
        )}</AnimatedCollapse>
      </div>
    )
  }

  // 尾部「笔记树」分区(云端多分区 / 本地 Vault 分区 / 无 Vault 裸树):整体作为一个可排序单元(见 secWrap)。
  const secTreeNode: ReactNode = cloudSections ? (
    <>
      {/* 云端侧:Cloud工作区(非同步Vault部分)+ 每个同步 Vault 一个分区(镜像内容,双向可编辑;
          注册表有名字但镜像还没拉到时也占位显示)。 */}
      <CloudSkipWarn />
      {cloudSections.vaultSecs.map(({ name, node, devices, mine }) => (
        <SideSection
          key={name}
          id={`vault:${name}`}
          defaultOpen
          label={name}
          extra={vaultDeviceChip(devices, myDeviceId)}
          // Web/mobile show why a marked cloud section is protected even without desktop's marking IPC.
          onContextMenu={protectCloudSections || (markSupported && !mine && !devices.length) ? (e) => { e.preventDefault(); e.stopPropagation(); setMenu({ kind: 'vaultsec', path: name, x: e.clientX, y: e.clientY }) } : undefined}
        >
          {node && node.children.length
            ? node.children.map((c) => renderNode(c, 0))
            : <div className="t2s-hint amx-sec-hint">{node ? t('amxv.empty') : t('amxv.syncNotArrived')}</div>}
        </SideSection>
      ))}
      {/* 同步库在前、Cloud工作区 在最后:它只放不属于任何同步库的东西(10-17 用户选 B)。 */}
      <SideSection id="cloud-ws" defaultOpen label={foreignLabel ?? t('amxv.sec.cloudWorkspace')}>
        {cloudSections.rest.length ? cloudSections.rest.map((n) => renderNode(n, 0)) : <div className="t2s-hint amx-sec-hint">{t('amxv.empty')}</div>}
      </SideSection>
    </>
  ) : vaultRoot ? (
    // 本地侧:<Vault名> 分区,现有树整体挂其下;分区内空白区保留「拖回根目录」落点。
    <div className="amx-prefs-group">
      <button className="t2s-group-toggle amx-sec-grab" onClick={toggleVault}>
        <span className="t2s-group-name amx-sec-head">
          {onlineVault && <Cloud size={13} aria-hidden="true" />}
          <span className="t2s-group-label">{onlineVault ? onlineVaultName : baseName(vaultRoot)}</span>
          <span className={`t2s-chev${vaultOpen ? ' open' : ''}`}><ChevronRight size={12} /></span>
        </span>
      </button>
      {vaultOpen && (
        <div
          className={`t2s-group-sessions${dragOver === '' ? ' amx-drop-root' : ''}`}
          onDragOver={(e) => {
            if (rootFilesOver(e, '.t2s-srow, .t2s-group')) return
            // 根目录落点:分区内真空白(行/文件夹自己的 handler 已 stopPropagation)。
            if (!dragPath || parentOf(dragPath) === '' || q) return
            if ((e.target as HTMLElement).closest('.t2s-srow, .t2s-group')) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dragOver !== '') setDragOver('')
          }}
          onDragLeave={() => { if (dragOver === '') setDragOver(null) }}
          onDrop={(e) => {
            if (rootFilesDrop(e, '.t2s-srow, .t2s-group')) return
            if ((e.target as HTMLElement).closest('.t2s-srow, .t2s-group')) return
            e.preventDefault()
            dropTo('')
          }}
        >
          {tree.children.map((n) => renderNode(n, 0))}
          <FolderUploadRows folder="" depth={0} />
        </div>
      )}
    </div>
  ) : (
    <>{tree.children.map((n) => renderNode(n, 0))}<FolderUploadRows folder="" depth={0} /></>
  )

  const foot = (
    <div className="t2s-foot">
      {/* 手机:全库的全文检索从这一行进(顶栏的搜索只按名字找);点了在列表里就地打开,光标进输入框 */}
      {phone && !!vaultRoot && (
        <button className="t2s-special amx-fulltext-entry" onClick={() => useSearchSeed.getState().request('')}>
          <span className="t2s-special-ic"><Search /></span>
          <span className="t2s-special-title">{t('amxpanel.searchHead')}</span>
        </button>
      )}
      <NotesLinkRow />
      <TrashSection />
      {onlineCollab ? <OnlineVaultSwitcher collab={onlineCollab} vaultRoot={vaultRoot} libraries={onlineLibraries} fallbackName={foreignLabel}
        mobile={window.tangu?.mobile === true} open={onlineVaultOpen} onOpenChange={setOnlineVaultOpen} />
        : (!cloudLib || onlineVault) && amadeus?.listVaults ? <LocalVaultButton vaultRoot={vaultRoot} online={onlineVault} />
        : vaultKind === 'legacy-mirror' && window.amadeusSync && !foreignLabel ? <CloudVaultRow onOpen={() => setCloudPanel(true)} />
          : <button
        className="t2s-special"
        onClick={() => (cloudLib ? setCloudPanel(true) : void ps().openVault())}
        title={cloudLib ? t('amxv.cloudVaultTip') : vaultRoot || undefined}
      >
        <span className="t2s-special-ic"><FolderOpen /></span>
        <span className="t2s-special-title">{cloudLib ? (foreignLabel ? t('amxv.vaultNamed', { name: foreignLabel }) : t('amxv.cloudVault')) : vaultRoot ? t('amxv.vaultNamed', { name: baseName(vaultRoot) }) : t('amxv.openVault')}</span>
      </button>}
    </div>
  )

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0, minWidth: 0 }}>
      <aside className="t2s-side amx-tree" data-timeline={flatList && !inListSearch ? '' : undefined}>
        {/* 手机:搜索在顶栏(和下拉),这里换成四档胶囊 */}
        {phone ? !!vaultRoot && (
          <ListChips
            label={t('amxv.phone.tabs')}
            items={[{ id: 'recent', label: t('amxv.phone.tab.recent') }, { id: 'tree', label: t('amxv.phone.tab.tree') }, { id: 'boards', label: t('amxv.phone.tab.boards') }, { id: 'tags', label: t('amxv.phone.tab.tags') }]}
            value={phoneTab} onChange={pickPhoneTab}
          />
        ) : (
          <div className="t2s-search">
            <Search size={13} className="t2s-dim" />
            <input value={query} placeholder={t('amxv.searchNotes')} onChange={(e) => setQuery(e.target.value)} />
          </div>
        )}

        <div
          ref={scrollRef}
          tabIndex={0}
          onKeyDown={onTreeKey}
          onScroll={rootMenu ? () => setMenu(null) : undefined}
          className={`t2s-scroll${dragOver === '' ? ' amx-drop-root' : ''}`}
          // 手机:列表从 Dock 底下穿过去(回收站与智库两行改排在列表末尾,见下),与会话列表同一种让位
          data-under-dock={phone ? '' : undefined}
          onTouchStart={flatList ? closeOtherSwipes : undefined}
          onClick={(e) => { if (e.target === e.currentTarget) sel.clear() }} // 点空白 = 清选中
          onContextMenu={(e) => {
            // 空白处右键 = 根目录新建。行/文件夹头/顶部特殊按钮各有自己的右键菜单(已 stopPropagation),这里只兜真空白。
            if ((e.target as HTMLElement).closest('.t2s-srow, .t2s-group, .t2s-special-group')) return
            if (!vaultRoot) return
            e.preventDefault()
            e.stopPropagation()
            setMenu({ kind: 'root', path: '', x: e.clientX, y: e.clientY })
          }}
          onDragOver={(e) => {
            if (rootFilesOver(e, '.t2s-srow, .t2s-group, .t2s-group-sessions, .t2s-special-group')) return
            // 根目录落点 = 真空白区。行/组/分区上不 preventDefault → 松手即取消,绝不静默搬到根。
            if (!dragPath || parentOf(dragPath) === '' || q) return
            if ((e.target as HTMLElement).closest('.t2s-srow, .t2s-group, .t2s-group-sessions, .t2s-special-group')) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dragOver !== '') setDragOver('')
          }}
          onDragLeave={() => { if (dragOver === '') setDragOver(null) }}
          onDrop={(e) => {
            if (rootFilesDrop(e, '.t2s-srow, .t2s-group, .t2s-group-sessions, .t2s-special-group')) return
            if ((e.target as HTMLElement).closest('.t2s-srow, .t2s-group, .t2s-group-sessions, .t2s-special-group')) return
            e.preventDefault()
            dropTo('')
          }}
        >
          {phone && <PullHint />}
          {inListSearch ? <AmadeusSearchView onBack={() => setListSearch(false)} innerBack={innerSearchBack} /> : tagsTab ? <AmadeusTagsView inList /> : null}
          {flatList && !inListSearch && <ListHint id="notes">{t('amxv.phone.hint')}</ListHint>}
          {flatList && !inListSearch && phoneTab === 'recent' && (recentList.length
            ? withSections(recentList, (x) => dayBucket(x.at)).map((x) => ('section' in x ? <ListSection key={`sec:${x.section}`} bucket={x.section} /> : flatRow(x.item.path, x.item.at)))
            : <div className="t2s-hint">{t('amxv.phone.noRecent')}</div>)}
          {flatList && !inListSearch && phoneTab === 'boards' && (boards.length ? boards.map((path) => flatRow(path, 0)) : <div className="t2s-hint">{t('amxv.phone.noBoards')}</div>)}
          {flatList || tagsTab || inListSearch ? null : q ? (
            matches.length ? matches.map((p) => row(p)) : <div className="t2s-hint">{t('amxv.noMatches')}</div>
          ) : (
            <>
              {foreignOwner && <div className="t2s-special-group">
                <button className="t2s-special amx-back-vault" onClick={() => { const own = useSharedVault.getState().ownVaults[0]; if (own) window.amadeusCollab?.switchVault(own) }}>
                  <span className="t2s-special-ic"><ArrowLeft /></span>
                  <span className="t2s-special-title">{t('amxv.shared.backToMine')}</span>
                </button>
              </div>}
              {!phone && !foreignOwner && <div className="t2o-head">
                <div className="t2s-special-group">
                  <div className="t2s-special-row">
                    <button className="t2s-special" data-guide-anchor="note-new" onClick={() => void ps().createPage()}>
                      <span className="t2s-special-ic"><SquarePen /></span>
                      <span className="t2s-special-title">{t('amadeus.new.note')}</span>
                    </button>
                    <button className="t2o-plus" title={t('amxv.phone.new')} aria-label={t('amxv.phone.new')} onClick={e => {
                      e.stopPropagation()
                      const box = e.currentTarget.getBoundingClientRect()
                      setMenu(rootMenu ? null : { kind: 'root', creationOnly: true, path: '', x: box.left, y: box.bottom })
                    }}><Plus size={14}/></button>
                  </div>
                  <LibraryLinks />
                </div>
              </div>}

              {/* 恢复 Vault 在途(云端首开 GET /vaults+/tree)→ 列表骨架;真没库才提示「打开 Vault」。 */}
              {!vaultRoot && (vaultLoading ? <Skeleton variant="list" /> : <div className="t2s-hint">{vaultRestoreError ? ipcErrorText(vaultRestoreError) : t('amxv.openVaultHint')}</div>)}
              {(() => {
                // 分区节点表:顺序由 orderedSecIds(持久化)决定,包装层提供拖拽排序。
                const secNodes: Record<string, ReactNode> = {
                  pinned: <PinnedSection row={row} dragPath={dragPath} />,
                  cloudsync: vaultKind === 'local' && legacySync ? <CloudSyncSection dragPath={dragPath} /> : null,
                  sharedby: sharingPage || foreignOwner || onlineVault ? null : <SharedByMeSection />,
                  shared: sharingPage || onlineVault ? null : <SharedWithMeSection />,
                  prefs: <PrefsSections row={row} pages={pages} />,
                  tree: secTreeNode,
                }
                return orderedSecIds.map((sid) => (secNodes[sid] == null ? null : secWrap(sid, secNodes[sid])))
              })()}
            </>
          )}
          {phone && !inListSearch && foot}
        </div>
        {/* 回收站 + Vault 常驻侧栏底部(sticky footer),不随笔记树滚走;Vault 在回收站下方最底。
            手机上这一块排进列表末尾(见上面的 phoneFoot):钉在底部的话它会挡在 Dock 与列表之间。 */}
        {!phone && foot}
        {phone && vaultRoot && !foreignOwner && <ListFab label={t('amadeus.new.note')} icon={<SquarePen />} onClick={() => void ps().createPage()} onMenu={(at) => setMenu({ kind: 'root', path: '', x: at.x, y: at.y })} />}
      </aside>

      {move && move.root === vaultRoot && <FolderPickerDialog title={t('treeMenu.move')}
        folders={folders.filter(dir => !move.items.some(i => dir === i.source || dir.startsWith(i.source + '/')))}
        currentFolder={move.items.length === 1 ? parentOf(move.items[0].source) : '/'}
        onClose={() => setMove(null)} onPick={dest => void pasteNotes(dest, move, true)} />}
      {menu && webTreeMenu && <MenuSurface x={menu.x} y={menu.y} menu={treeMenu(menu)}
        returnFocus={Date.now() - lastContextTarget.at < 1000 ? lastContextTarget.el : document.activeElement}
        onClose={() => setMenu(null)} />}
      {shareFile && <ShareCard path={shareFile.path} anchor={shareFile} onClose={() => setShareFile(null)} />}

      {cloudPanel && <CloudVaultPanel onClose={() => setCloudPanel(false)} />}
    </div>
  )
}

// ─────────────────────────────── 主:编辑器(Amadeus 内核 + Tangu 排版) ───────────────────────────────

/** 编辑器需 Amadeus 契约 token → 包 .am-app.tangu-lovable + 镜像 Tangu mode/flat,经 bridge 取色。 */
/** 底部 sheet 里的一条动作(移动端把原顶栏那排 + 「更多操作」菜单全并到这里)。 */
interface AmxAction {
  id: string; icon: ReactNode; label: string; on?: boolean; danger?: boolean; run: () => void
  /** 开关项(页面排版 C-21):末列打勾;点了 sheet 不关,边点边看正文。`on` 只是高亮,sheet 行没有它的样式。 */
  checked?: boolean
  /** 多选一(页面字体):整行画成一排选项,点选项不关 sheet;此时 run 不用。 */
  choices?: Array<{ id: string; label: string; on: boolean; run: () => void }>
}

/** 页面排版入口(pageStyleEntries,桌面 ⋯ 菜单同一份)→ 移动端 sheet 的行。台架 `&umbar` 也用它(导出只为台架)。 */
export function pageStyleSheetActions(entries: PageStyleEntry[]): AmxAction[] {
  return entries.map((e) => {
    if (e.kind === 'choice') return { id: `page-${e.id}`, icon: <Type size={16} />, label: e.label, run: () => {}, choices: e.options }
    const Icon = PAGE_TOGGLE_ICON[e.id]
    return { id: `page-${e.id}`, icon: <Icon size={16} />, label: e.label, checked: e.on, run: e.run }
  })
}

/** 软键盘度量:`lift` = 浏览器里被键盘压掉的 visual viewport 高度;`kbHeight()` = 最近一次量到的
 *  键盘高度(键盘收起后仍记着,块面板按它开高,才能「占住键盘的位置」)。
 *  两种环境的键盘表现不同,必须都认:
 *   · 手机浏览器:布局视口不变,只有 visualViewport 变矮 → 差值就是键盘高;
 *   · 安卓 APK(adjustResize):WebView 布局自己变矮,visualViewport 差值≈0 → 只能拿 innerHeight 的
 *     回落量。基线按**屏宽**记,旋转换向时重置,免得横屏被当成「键盘弹起」。 */
function useKeyboardMetrics(): { lift: number; kbHeight: () => number; kbUp: () => boolean } {
  const [lift, setLift] = useState(0)
  const kbRef = useRef(0)
  const baseRef = useRef({ w: 0, h: 0 })
  useEffect(() => {
    const on = (): void => {
      const b = baseRef.current
      if (b.w !== window.innerWidth) baseRef.current = { w: window.innerWidth, h: window.innerHeight }
      else if (window.innerHeight > b.h) b.h = window.innerHeight
      const vv = window.visualViewport
      const vvLift = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0
      const kb = Math.max(vvLift, Math.max(0, baseRef.current.h - window.innerHeight))
      if (kb > 120) kbRef.current = kb // 120 以下是地址栏/手势条之类的抖动,不是键盘
      setLift(vvLift)
    }
    on()
    window.visualViewport?.addEventListener('resize', on)
    window.visualViewport?.addEventListener('scroll', on)
    window.addEventListener('resize', on)
    return () => {
      window.visualViewport?.removeEventListener('resize', on)
      window.visualViewport?.removeEventListener('scroll', on)
      window.removeEventListener('resize', on)
    }
  }, [])
  // 从没弹过键盘(一进来就点「+」)→ 按屏高估一个,夹在常见键盘高度区间内。
  const kbHeight = (): number => kbRef.current || Math.min(380, Math.max(240, Math.round(window.innerHeight * 0.42)))
  /** 此刻键盘占着位置(同上面两种环境的量法;kbHeight 是记下来的,收起后也不归零,不能拿来判这个)。 */
  const kbUp = (): boolean => {
    const vv = window.visualViewport
    const vvLift = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0
    const b = baseRef.current
    return Math.max(vvLift, b.w === window.innerWidth ? b.h - window.innerHeight : 0) > 120
  }
  return { lift, kbHeight, kbUp }
}

/** 双列块面板:占掉软键盘的位置(Notion 式)。清单 = useAllSlashItems(),与桌面 slash 菜单同一份真源,
 *  插件注册的项自动出现在这里。选中不走「往正文打 /」,直接调最后聚焦那个块的 applySlash —— 因此
 *  模板/图片/数据库/画板那些 sentinel 分支、插件 run() 的返回值校验全都照旧生效。 */
function AmxBlockPicker({ height, onClose }: { height: number; onClose: () => void }) {
  const { t } = useI18n()
  const items = useAllSlashItems()
  // 「常用」一组在最前(A2,同桌面斜杠菜单);单列清单,常用里有的不在原分组里重复
  const groups = useMemo(() => {
    const m = new Map<string, SlashItem[]>()
    for (const it of withSuggestedGroup(items, t('mdblock.group.suggested'), false)) (m.get(it.group) ?? m.set(it.group, []).get(it.group)!).push(it)
    return [...m]
  }, [items, t])
  return (
    <div className="amx-bpick" style={{ height }}>
      <div className="amx-bpick-scroll">
        {groups.map(([g, list]) => (
          <Fragment key={g}>
            <div className="amx-bpick-label">{g}</div>
            <div className="amx-bpick-grid">
              {list.map((it) => (
                <button
                  key={it.key}
                  className="amx-bpick-item"
                  onClick={() => { getFocusedBlockApply()?.(it); onClose() }}
                >
                  <span className="amx-bpick-icon">{it.icon}</span>
                  <span className="amx-bpick-name">{it.label}</span>
                </button>
              ))}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  )
}

/** 移动端编辑工具栏(触屏才渲染)—— 悬浮胶囊(2026-08-13 用户拍板,Obsidian 式),不再是贴底整条。
 *  - 贴键盘:APK 的 WebView 会自己变矮,胶囊 bottom 天然落在键盘上方;浏览器只压 visual viewport,
 *    故用差值 translateY 顶上去。差值是视口 px,元素在 body zoom 里 → 除以 zoomOf 反补偿(老坑)。
 *  - 按钮一律 onPointerDown preventDefault:不抢编辑器焦点,点工具栏软键盘不塌。
 *  - 「+」:先记下键盘高度再收键盘,块面板正好补上键盘让出的那块地。 */
/** 导出只为台架(`?upage&upane&umbar`,页面排版 C-21 的移动端 sheet 截图 / 点验)。 */
export function AmxMobileBar({ actions, objectRows, onUpload, undo, redo, indent, sourceMode, onNeedFocus, canvas }: {
  actions: AmxAction[]
  /** 关于这篇文件本身的那几行(对象层,objects/note.tsx):**打开 sheet 那一刻**才取 —— 目标与「还是那个文件」的快照
   *  在那时冻结,sheet 开着时父组件重画也不换(否则外面换了个同名文件,删的就是新的那个)。 */
  objectRows?: () => AmxAction[]
  onUpload: () => void
  undo: () => void
  redo: () => void
  /** 缩进 / 提升(= Tab / Shift-Tab;软键盘没有 Tab,G2-06)。只有 v4 统一页交得出来;v3 笔记为 null 不出键。 */
  indent: ((dir: 1 | -1) => void) | null
  sourceMode: boolean
  onNeedFocus: () => void
  /** v4 统一页交出来的画布模式(用户 2026-08-20 拍板:常驻在胶囊里、排上传后面,不进「⋯」)。 */
  canvas: { on: boolean; toggle: () => void } | null
}) {
  const { t } = useI18n()
  const { lift, kbHeight, kbUp } = useKeyboardMetrics()
  const phone = usePhoneForm()
  const [sheet, setSheetOpen] = useState(false)
  const [frozenRows, setFrozenRows] = useState<AmxAction[]>([])
  const setSheet = (open: boolean): void => { setFrozenRows(open ? objectRows?.() ?? [] : []); setSheetOpen(open) }
  const [pick, setPick] = useState(0) // 0 = 关;>0 = 面板高度(= 收键盘前量到的键盘高度)
  // Android 返回先关「⋯」弹层 / 「+」块面板,不直接关掉整篇笔记(G2-12)。
  useMobileBackClose(sheet, () => setSheet(false))
  useMobileBackClose(pick > 0, () => setPick(0))
  const barRef = useRef<HTMLDivElement>(null)
  const keep = (e: React.PointerEvent): void => e.preventDefault()
  // lift / pick 都是**视口 px**,而元素活在 body zoom(触屏 1.15)里,写回样式前一律除以 zoom 反补偿。
  const z = barRef.current ? zoomOf(barRef.current) : 1
  const pickLocal = pick ? Math.round(pick / z) : 0
  // 面板开着时键盘已收(lift=0),胶囊改为坐在面板上沿。
  const shift = pickLocal || Math.round(lift / z)
  const openPick = (): void => {
    if (!getFocusedBlockApply()) onNeedFocus() // 还没点进正文过 → 先给个落点,否则选中无处可插
    const h = kbHeight()
    ;(document.activeElement as HTMLElement | null)?.blur?.() // 收键盘,把位置让给面板
    setPick(h)
  }
  // 「⋯」:手机上键盘开着就先收(同「+」)。半屏贴着页面底边,键盘还在时只剩键盘上面那一截 —— 13 行只露出 7 行,
  // 还被胶囊压着一截(手机走查 2026-11-19)。收键盘不丢正文落点:半屏里的上传照旧插回原处。平板横屏、桌面照旧。
  const openSheet = (): void => {
    if (phone && kbUp()) (document.activeElement as HTMLElement | null)?.blur?.()
    setSheet(true)
  }
  return (
    <>
      <div ref={barRef} className="amx-mbar" data-kb-rise style={shift ? { transform: `translateY(-${shift}px)` } : undefined}>
        {!sourceMode && (
          <button onPointerDown={keep} onClick={() => (pick ? setPick(0) : openPick())} className={pick ? 'on' : undefined} title={t('amxv.mbar.insertBlock')}><Plus size={19} /></button>
        )}
        {!sourceMode && <button onPointerDown={keep} onClick={onUpload} title={t('amxv.uploadToPage')}><Upload size={19} /></button>}
        {/* 画布模式。源码模式下跟其他键一起隐:fullCanvas 本来就要求 mode !== 'source',留着是颗死键。
            v3 笔记(canvas === null)也不出 —— 那边压根没有画布这回事。
            单列壳(手机 Web / Android App)不出(2026-10-19 视图模式标准):那里是顶栏两颗胶囊中间的看法胶囊,原生顶栏下进「⋯」的「看法」一节。
            留给的是触屏桌面:那里笔记顶栏不渲染,这颗是除了 ⌥⌘V 之外唯一的入口。 */}
        {!sourceMode && canvas && !inSingleColumnShell() && (
          <button onPointerDown={keep} onClick={canvas.toggle} className={canvas.on ? 'on' : undefined}
            title={canvas.on ? t('amxv.mbar.toDocument') : t('amxv.mbar.toCanvas')}><Frame size={19} /></button>
        )}
        {/* 缩进一对排在画布键之后(画布键紧跟上传是 08-20 拍板的顺序,editor-capsule e2e 的 4a 钉着)。 */}
        {!sourceMode && indent && (
          <button onPointerDown={keep} onClick={() => indent(-1)} title={t('amxv.mbar.outdent')}><ListIndentDecrease size={19} /></button>
        )}
        {!sourceMode && indent && (
          <button onPointerDown={keep} onClick={() => indent(1)} title={t('amxv.mbar.indent')}><ListIndentIncrease size={19} /></button>
        )}
        {!sourceMode && <button onPointerDown={keep} onClick={undo} title={t('amxv.mbar.undo')}><Undo2 size={19} /></button>}
        {!sourceMode && <button onPointerDown={keep} onClick={redo} title={t('amxv.mbar.redo')}><Redo2 size={19} /></button>}
        <button onPointerDown={keep} onClick={openSheet} title={t('amxv.moreActions')}><MoreHorizontal size={19} /></button>
        <button onClick={() => { setPick(0); (document.activeElement as HTMLElement | null)?.blur?.() }} title={t('amxv.mbar.hideKeyboard')}><ChevronsDown size={19} /></button>
      </div>
      {pickLocal > 0 && <AmxBlockPicker height={pickLocal} onClose={() => setPick(0)} />}
      {sheet && (
        <MobileSheet title={t('amxv.moreActions')} onClose={() => setSheet(false)}>
            {[...actions, ...frozenRows].map((a) => a.choices ? (
              <div key={a.id} className="mb-sheet-row amx-sheet-choice" role="group" aria-label={a.label} data-action={a.id}>
                {a.icon}
                <span>{a.label}</span>
                <span className="amx-sheet-seg">
                  {a.choices.map((c) => (
                    <button key={c.id} type="button" role="radio" aria-checked={c.on} data-font={c.id} className={c.on ? 'on' : undefined} onClick={c.run}>{c.label}</button>
                  ))}
                </span>
              </div>
            ) : (
              <button
                key={a.id}
                className={`mb-sheet-row${a.danger ? ' danger' : ''}${a.on ? ' on' : ''}`}
                role={a.checked !== undefined ? 'switch' : undefined}
                aria-checked={a.checked}
                data-action={a.id}
                onClick={() => { if (a.checked === undefined) setSheet(false); a.run() }}
              >
                {a.icon}
                <span>{a.label}</span>
                {a.checked && <Check size={16} className="amx-sheet-check" />}
              </button>
            ))}
        </MobileSheet>
      )}
    </>
  )
}

// ── 锁定页面(评审 C-07,拍板 #15)的宿主一半:状态存本机(viewMemory),锁定态进 UnifiedPage 的 key 触发重挂。 ──
registerMessages({
  'amxv.menu.lockPage': { zh: '锁定页面', en: 'Lock page' },
  'amxv.menu.unlockPage': { zh: '解锁页面', en: 'Unlock page' },
})
// 「复制为 Markdown」(评审 C-24):落盘正文,不含 frontmatter(口径见 unified/copyMarkdown)。失败复用 amxv.copyFailed。
registerMessages({
  'amxv.menu.copyMd': { zh: '复制为 Markdown', en: 'Copy as Markdown' },
  'amxv.copyMd.done': { zh: '已复制 Markdown', en: 'Markdown copied' },
})

/** path 这篇在本机是否锁定(随任一标签 / 窗口的锁定切换刷新)。 */
function useNoteLocked(vaultRoot: string | null, path: string | null): boolean {
  const [, bump] = useState(0)
  useEffect(() => onNoteLockChange(() => bump((n) => n + 1)), [])
  return !!path && readNoteLocked(vaultRoot, path)
}

function EditorScope({
  children, dragging, rootRef, onDrop, onDragOver, onDragLeave, onClick, onPaste, pageAttrs,
}: {
  children: ReactNode
  dragging?: boolean
  /** 这一篇的页面排版选项(C-21):`data-page-*` 挂在壳上,PDF 克隆随壳带走。 */
  pageAttrs?: ReturnType<typeof pageStyleAttrs>
  /** 导出 PDF 要克隆的宿主。**必须是真 ref**:此前靠「更多」按钮 onClick 里 `closest('.amx-editor')`
   *  现取,一旦按钮搬出编辑器(移动端底栏胶囊就是),closest 返回 null → exportPdf 静默不干活。 */
  rootRef?: RefObject<HTMLElement | null>
  onDrop?: (e: RDragEvent<HTMLDivElement>) => void
  onDragOver?: (e: RDragEvent<HTMLDivElement>) => void
  onDragLeave?: (e: RDragEvent<HTMLDivElement>) => void
  onClick?: (e: RMouseEvent<HTMLDivElement>) => void
  onPaste?: (e: RClipboardEvent<HTMLDivElement>) => void
}) {
  const mode = useTheme((s) => s.mode)
  return (
    <div
      ref={(el) => { if (rootRef) rootRef.current = el }}
      className={`am-app tangu-lovable amx-pane amx-editor${dragging ? ' amx-dragover' : ''}`}
      data-mode={mode}
      {...pageAttrs}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onClick={onClick}
      onPaste={onPaste}
    >
      {children}
    </div>
  )
}

/** 未命名笔记的文件名 sentinel(createPageInFolder / createChildNote 都按界面语言起名:未命名[-N] / Untitled[-N];旧库里还有 untitled[-N]):
 *  标题栏对这些显示为空 + 占位(「无标题」/ New page,Notion 式),不显示字面「未命名」。 */
/** 可编辑笔记标题 = 文件名(manifest.title 恒取 basename),提交即 renamePage。在编辑器内联改标题。
 *  (封面/图标 chrome 组件 2026-08-13 搬去 @amadeus/chrome/pageChrome:UnifiedPage 也要用,留此即模块环。) */
/** 笔记 tab 上的图标:用户给这篇设过 emoji 就显示 emoji,否则回退成通用文件图标。
 *  ⚠️ 必须是**组件**(不是取值函数):emoji 的真源是 pageStore 的 icons 表,只有订阅了它,
 *     改完图标 tab 才会自己跟上(引擎那边只负责把 params 交过来,见 ViewDefinition.TabIcon)。
 *  icons 表本身的新鲜度由两处保证:主进程写盘即更索引(fs/pageWrite.ts)、setFm 后 refreshIcons。 */
export function NoteTabIcon({ params, size }: { params: Record<string, unknown>; size: number }): React.ReactElement {
  const notePath = typeof params.notePath === 'string' ? params.notePath : ''
  const emoji = usePageStore((s) => (notePath ? s.icons[notePath] ?? null : null))
  if (!emoji) return <FileText size={size} className="wb-tab-ic" />
  // 字号跟着 size 走:tab 高度是固定的,emoji 用 SVG 那套尺寸才不会把行撑高。
  return <span className="wb-tab-ic amx-tab-emoji" style={{ fontSize: size }} aria-hidden>{emoji}</span>
}

export function NoteTitle() {
  const { t } = useI18n()
  const store = useScopedPageStore() // 改名/设图标要作用在本面板这篇
  const sps = (): ReturnType<typeof store.getState> => store.getState()
  const activePage = usePageStore((s) => s.activePage)
  const manifest = usePageStore((s) => s.manifest)
  const icon = usePageStore((s) => (activePage ? s.icons[activePage] ?? null : null))
  // 插件复合后缀文件(.canvas.md):标题**无条件**取剥全后缀的文件基名,不看 manifest.title ——
  // 这类文件的 title 多为导入时的 'Foo.canvas' 形态,manifest?.title 短路在前会把口径修正整个
  // 架空(评审 P1:显示仍带 .canvas,且与 commit 比较口径打架=失焦假改名)。renamePage 入口补回后缀。
  const pageFt = activePage ? matchFileType(activePage) : undefined
  const current = pageFt && activePage
    ? fileTypeBaseName(activePage, pageFt.extensions)
    : manifest?.title || (activePage ? baseName(activePage) : '')
  const shown = UNTITLED_RE.test(current) ? '' : current // 未命名 → 空,露出 New Page 占位
  const [val, setVal] = useState(shown)
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  // 切换笔记 / 改名后(activePage=newPath)把输入重置为最新标题。
  useEffect(() => { setVal(shown) }, [activePage]) // eslint-disable-line react-hooks/exhaustive-deps
  // 新建笔记:光标落标题栏(Notion 式先命名)。一次性,消费即清。
  // 不再全选文本:整行蓝色选区看着像标题被框了一圈(实报),改为光标落行尾。
  useEffect(() => {
    if (!claimTitleFocus(activePage)) return
    const el = ref.current
    if (!el) return
    el.focus()
    const n = el.value.length
    el.setSelectionRange(n, n)
  }, [activePage])
  const commit = (): void => {
    const next = val.trim()
    if (next && next !== current) void sps().renamePage(next)
    else setVal(shown)
  }
  const cover = useActiveCover()
  const [coverPick, setCoverPick] = useState<{ x: number; y: number } | null>(null)
  return (
    <div className="amx-title-wrap">
      {icon && (
        <button
          className="amx-title-bigicon"
          title={t('amxv.title.changeIcon')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setPick({ x: r.left, y: r.bottom + 6 })
          }}
        >
          {icon}
        </button>
      )}
      {activePage && (!icon || !cover) && (
        <div className="amx-title-actions">
          {!icon && (
            <button onClick={() => void sps().setPageIcon(activePage, randomEmoji())}><PageSmileIcon size={14} strokeWidth={1.7} aria-hidden="true" />{t('amxv.title.addIcon')}</button>
          )}
          {!cover && (
            <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCoverPick({ x: r.right, y: r.bottom + 6 }) }}><CoverImageIcon size={14} strokeWidth={1.7} aria-hidden="true" />{t('amxv.title.addCover')}</button>
          )}
        </div>
      )}
      <div className="amx-title-row">
        <input
          ref={ref}
          className="amx-title-input"
          value={val}
          placeholder={t('amxv.title.placeholder')}
          onChange={(e) => setVal(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            // 标题 → 正文:回车 / 光标已在末尾再按 →↓ 都进正文(blur 触发 commit 改名;空正文则建首块)。
            const el = e.currentTarget
            const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length
            if (e.key === 'Enter' || ((e.key === 'ArrowRight' || e.key === 'ArrowDown') && atEnd)) {
              // 必须先 focusBody 再 blur:blur→commit→renamePage 会同步快照 manifest 并在返回时回填,
              // 顺序反了则空正文刚建的首块会被这次回填冲掉(光标也就无处可落)。
              e.preventDefault(); focusBody(store); el.blur()
            }
            if (e.key === 'Escape') { setVal(shown); el.blur() }
          }}
        />
      </div>
      {pick && activePage && (
        <IconPicker
          x={pick.x}
          y={pick.y}
          current={icon}
          onPick={(em) => {
            void sps().setPageIcon(activePage, em)
            setPick(null)
          }}
          onClose={() => setPick(null)}
        />
      )}
      {coverPick && activePage && <CoverPicker page={activePage} x={coverPick.x} y={coverPick.y} onClose={() => setCoverPick(null)} />}
    </div>
  )
}

/** 最近的可滚动祖先(源码模式的 textarea 自己撑全高,滚的是外层容器)。 */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

/** 源码模式 = 真实 .md 文件:frontmatter(amadeus_page/schema/layout)+ `<!-- a id -->` 块标记 + 内容,
 *  经 compile() 呈现、parsePageSource() 往返(保留块与 2D 布局;标记只由 <!-- a id --> 切分)。
 *  失焦提交(仅在真正改动时);破坏 frontmatter 则退化为外部单块(优雅降级,不丢内容)。 */
function SourceEditor() {
  // 本面板那份 store。⚠️ commit() 挂在失焦上,而失焦最常见的原因就是**用户点了另一半屏** ——
  // 用 usePageStore.getState()(=活动面板)会把源码模式的内容 _commit 进隔壁那篇笔记。
  const store = useScopedPageStore()
  const scope = usePageScope()
  const sps = (): ReturnType<typeof store.getState> => store.getState()
  const readSrc = (): string => {
    const m = sps().manifest
    if (!m) return ''
    const contents: Record<string, string> = {}
    for (const [id, b] of Object.entries(sps().blocks)) contents[id] = b.content
    return compile(m, contents)
  }
  const [src, setSrc] = useState(readSrc)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const grow = (): void => { const el = taRef.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` } }
  useEffect(grow, [src])

  // 光标接力(见 amadeus/lib/modeCursor):
  //  · 进来:把可视端交接的「块 + 锚点」翻译成本文本域的字符下标,落焦并滚到视野内;
  //  · 出去:反向登记一份,PageView 挂载时把光标送回对应的块。
  //  ⚠️ 登记写在卸载清理里,读的是 ref 里的最新值 —— 不能依赖 state 闭包(切换时那份已经过期)。
  const srcRef = useRef(src)
  srcRef.current = src
  // 卸载时 taRef 可能已被 React 置空,拿不到选区 → 随手记一份最新的,清理函数只读这个 ref。
  const caretRef = useRef(0)
  useEffect(() => {
    const el = taRef.current
    const cur = takeModeCursor(scope)
    if (el && cur) {
      const at = sourceOffsetFor(srcRef.current, cur)
      if (at >= 0) {
        el.focus()
        el.setSelectionRange(at, at)
        caretRef.current = at
        // textarea 被 grow() 撑成全高,真正滚动的是外层容器 → 按行号估 y,把那行带到视野中间。
        const line = srcRef.current.slice(0, at).split('\n').length - 1
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 20
        const sc = scrollParent(el)
        if (sc) sc.scrollTop = Math.max(0, el.offsetTop + line * lh - sc.clientHeight / 2)
      }
    }
    return () => setModeCursor(cursorFromSource(srcRef.current, caretRef.current), scope)
  }, [])
  const commit = (): void => {
    const page = sps().activePage
    if (!page || src === readSrc()) return
    const parsed = parsePageSource(page, src, new Date().toISOString())
    sps()._commit(parsed.manifest, parsed.blocks)
  }
  return (
    <textarea
      ref={taRef}
      className="amx-source"
      value={src}
      spellCheck={false}
      onChange={(e) => { caretRef.current = e.target.selectionStart; setSrc(e.target.value) }}
      onSelect={(e) => { caretRef.current = e.currentTarget.selectionStart }}
      onBlur={commit}
    />
  )
}

// 插件状态条项:2026-07-23 起渲染进全局状态栏(pluginStatusBridge)——engine 有全局状态栏了,
// 原「就近呈现在编辑器工具条」的 PluginStatusItems shim 退役。

// (原 lastActiveEditorLeafId 已随「单活文档」一起退役:现在「哪个面板认领这次导航」
//  由 pageStore 的活动作用域决定,见 setActivePageScope。)

/**
 * 分屏的地基:每个编辑器面板挂自己的文档作用域(scope = leaf id),里面所有 usePageStore(...)
 * 都解析到**本面板**那份 store。此前是全局单例,两个面板并排必然显示同一篇,非活动的那个只能
 * 渲染占位("stale") —— 那就是用户报的「不能分屏」。
 * 拆成外壳 + Inner 是必须的:Provider 只影响**后代**,组件自己的 hook 调用在 Provider 之外。
 */
export function AmadeusEditorView(props: ViewProps) {
  return (
    <PageScopeCtx.Provider value={props.leaf.id}>
      <AmadeusEditorViewInner {...props} />
    </PageScopeCtx.Provider>
  )
}

function AmadeusEditorViewInner({ leaf }: ViewProps) {
  const { t } = useI18n()
  // 本面板自己的 store(静态取值用;hook 取值经 Provider 自动解析)。
  const myStore = useScopedPageStore()
  const myPs = (): ReturnType<typeof myStore.getState> => myStore.getState()
  const activePage = usePageStore((s) => s.activePage)
  const vaultRoot = usePageStore((s) => s.vaultRoot) // 无笔记时的空态引导据此二态(未开 Vault / 已开待新建)
  const pendingPage = usePageStore((s) => s.pendingPage)
  const loadError = usePageStore((s) => s.error)
  const vaultRestoreError = usePageStore((s) => s.vaultRestoreError) // 没装上库的原因是设置文件读不了:欢迎页说明那句话
  // 插件文件类型也占用全局 activePage(单活页模型)→ 认领时须能认出「这不是笔记」,见下面的 useEffect。
  const pluginFileTypes = usePluginStore((s) => s.fileTypes)
  // 模式在 uiOverlayStore(供命令面板「切换 源码/可视」),不再是组件内 state;按本 leaf 记(评审 C-08)。
  const mode = useUiOverlay((s) => editorModeOf(s, leaf.id))
  const [dragging, setDragging] = useState(false)
  // 兜底收虚线框:拖拽在别处松手 / Esc 取消 / 拖出窗口,本容器的 dragleave 未必来得及。
  useEffect(() => {
    if (!dragging) return
    const clear = (): void => setDragging(false)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => { window.removeEventListener('dragend', clear); window.removeEventListener('drop', clear) }
  }, [dragging])
  // 笔记多功能菜单(Obsidian 式右上角 ⋮):导出/收藏/定位/删除。
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number; path: string | null; scope: string; objects: SheetMenu } | null>(null)
  // 「⋯」里关于这篇文件本身的那几项走 LCL 对象层(objects/note.tsx);删除用本面板这份 store(place.container = 本面板的 scope)
  const pageScope = usePageScope()
  const [historyFor, setHistoryFor] = useState<string | null>(null) // 「⋯ → 版本历史」面板开着的那篇(C-20)
  /** v4 统一页交出来的画布模式(移动端专用:顶栏不渲染 = 那颗「文档 | 画布」胶囊没插槽可投)。
   *  v3 笔记不挂 UnifiedPage → 恒 null → 底栏「⋯」里自然没有这一项。 */
  const [canvasSeg, setCanvasSeg] = useState<{ on: boolean; toggle: () => void; exportCanvas?: () => void } | null>(null)
  const [readingMode, setReadingMode] = useState<ReadingModeControl | null>(null)
  /** v4 统一页交出来的撤销 / 重做(G2-05:移动端胶囊的两颗键;v4 不设 activePage,pageStore 的 undo 够不着它)。 */
  const unifiedHistRef = useRef<UnifiedHistory | null>(null)
  /** 本 leaf 的 v4 实例的文件写口(G1-02):拖入 / 上传直接交给它,不按路径全局找 —— 同篇双开时那会找到另一个标签。 */
  const unifiedFilesRef = useRef<((files: File[]) => boolean) | null>(null)
  const unifiedMdRef = useRef<((md: string) => boolean) | null>(null) // 树行拖入的 markdown 写口(G4-05)
  const [shareCard, setShareCard] = useState<{ x: number; y: number } | null>(null) // 共享/发布卡片(web/桌面 collab)
  const [shareVer, setShareVer] = useState(0) // ShareCard 关闭后 bump → 状态指示重新拉取
  const printHostRef = useRef<HTMLElement | null>(null) // 本编辑器实例的 EditorScope 根(分屏下导出各自的)
  const uploadInputRef = useRef<HTMLInputElement>(null) // 「上传文件」按钮的隐藏 <input type=file>
  // 订阅整个数组:star/pin 的判定路径要等 barPath(unified 笔记不设 activePage)在下面算出来。
  // 收藏只订阅不取值:「⋯」与手机 sheet 里的收藏行来自对象层(objects/note.tsx),收藏一变这里重画,行的标题 / 高亮跟着翻
  useAmadeusPrefs((s) => s.starred)
  const pinsArr = useAmadeusPrefs((s) => s.pins)
  // 云同步按钮(图钉右侧,仅桌面本地侧):点亮=本笔记已是显式同步条目;点击开启走关联勾选弹窗,再点关闭。
  const vaultKind = usePageStore(vaultKindOf)
  const onlineVault = usePageStore((s) => s.onlineVault)
  const canShare = useCanShare()
  useEntrySync((s) => s.vaults) // 订阅注册表变更驱动重渲(isSyncedEntry 读 getState)
  useEffect(() => { ensureEntrySyncSubscribed() }, [])
  const canEntrySync = !!window.amadeusSync?.entrySyncEnable && vaultKind === 'local'
  useMenuSession(!!noteMenu, () => setNoteMenu(null))
  useEffect(() => {
    if (!noteMenu) return
    const close = (): void => setNoteMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    return () => { window.removeEventListener('click', close); window.removeEventListener('contextmenu', close) }
  }, [noteMenu])

  /** 导出 PDF:把本编辑器 DOM 克隆进 #amx-print-root(同文档 → amadeus-asset/KaTeX 字体照常可用),
   *  @media print 只呈现克隆并隐藏应用壳(见 amadeus-host.css),主进程 printToPDF 收尾。导出恒浅色。 */
  const exportPdf = async (): Promise<void> => {
    const page = myPs().activePage ?? barPath // unified 笔记 activePage 恒空,文件名取 barPath
    const host = printHostRef.current
    if (!page || !host) return
    const wrap = document.createElement('div')
    wrap.id = 'amx-print-root'
    const clone = printClone(host) // 标题框换成静态 h1(长标题折行、取此刻的值;C-12)
    clone.setAttribute('data-mode', 'light')
    wrap.appendChild(clone)
    document.body.appendChild(wrap)
    try {
      const saved = await amadeus.exportPdf(baseName(page))
      if (saved) useApp.getState().toast(t('amxv.pdf.exported', { path: saved }))
    } catch (err) {
      useApp.getState().toast(t('amxv.pdf.exportFailed', { e: String(err) }), true)
    } finally {
      wrap.remove()
    }
  }
  /** 复制为 Markdown(C-24):先冲洗再取正文,剪贴板里的就是这一刻落盘的那份。 */
  const copyMarkdown = async (): Promise<void> => {
    if (!barPath) return
    try {
      const md = await noteMarkdownBody(barPath)
      if (md == null) throw new Error(barPath)
      await navigator.clipboard.writeText(md)
      useApp.getState().toast(t('amxv.copyMd.done'))
    } catch (err) {
      useApp.getState().toast(t('amxv.copyFailed', { e: err instanceof Error ? err.message : String(err) }), true)
    }
  }
  const isActiveLeaf = useWorkspace((s) => s.mainTabs.find((t) => t.id === leaf.id)?.active ?? false)
  // 门面无主时该谁收养(各编辑器按同一份 mainTabs 算,恒只有一个 true):主区当前面板(焦点在侧栏时 =
  // 最后活动主区组的前台 tab,openNote 的落点也按它)是编辑器就是它;否则(新标签页 / 聊天)取主区第一个
  // 前台编辑器 —— 分屏另一半看得见的那篇;再没有就取第一个编辑器(藏在后台的标签)。单列壳 api 恒 null,不参与。
  const isFacadeHeir = useWorkspace((s) => {
    if (!s.api) return false
    const am = activeMainPanel(s.api)
    const eds = s.mainTabs.filter((t) => t.type === 'amadeus-editor')
    return (eds.find((t) => t.id === am?.id) ?? eds.find((t) => t.front) ?? eds[0])?.id === leaf.id
  })
  const facadeScope = useActivePageScope()
  const notePath = useVaultRelParam(leaf, 'notePath') || null
  useEffect(() => {
    const preview = leaf.preview
    if (!preview || !notePath) return
    preview.beforeLeave = () => flushNoteForReplace(notePath)
    return () => { delete preview.beforeLeave }
  }, [leaf, notePath])
  const prevActiveRef = useRef(false)
  // ── v4 绞杀者路由(spec §9 step 3 Phase A):先读原文按 fm 分类,素文件/外来 md/v4 →
  // UnifiedPage(统一实例),v3 标记文件 → 下面的 PageView 老路。分类必须**先于** effect ①:
  // 外来 md 一旦进了 pageStore,首次防抖保存就会把它改写成 v3(注 amadeus_page+标记)= 毁档类。
  // route 以 forPath 配对防陈旧:快速切换笔记时,旧文件的分类绝不套在新路径上。
  const [route, setRoute] = useState<{ forPath: string; decision: RouteDecision; root: string | null; unreadable?: boolean; switchTiming?: NoteSwitchTiming } | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const cloudPreview = vaultKind === 'online' && currentPlatform() !== 'desktop'
  const [openProgress, setOpenProgress] = useState<FileOpenProgress>(null)
  /** 已按真实内容(读到了字节)定过案的路径 + 定案时的库根。库根**回填**(null→同一根)靠它挡住二次读,
   *  免得重挂编辑器;库根**换了**(Local↔Cloud、换 vault)则必须重验 —— 同一相对路径在另一棵树里多半
   *  不存在(`X.md` vs `<云名>/X.md`),继续挂着旧库的编辑器 = 它的下一次写盘落进新库。 */
  const routedFor = useRef<{ path: string; root: string | null } | null>(null)
  // 文件在当前库出现/消失(pages 随结构事件刷新)也要重判:missing 占位不能永远停在那里。
  const noteKnown = usePageStore((s) => (notePath ? s.pages.includes(notePath) : false))
  // 这条 .md 是笔记,还是归插件管的文件(对应插件没在跑)?后者绝不进笔记读写管线 —— 编辑器一存就把插件的格式改坏。
  // 树上点它、[[链接]]、搜索命中、恢复的旧标签都落到这个面板,所以闸放在这里而不是各个入口。
  // 三种结果与判据见 amadeus/lib/noteOwnership.ts;仪器:mobile 的 npm run e2e:pluginfiles。
  const ownership = usePageStore((s) => noteOwnership(notePath, s))
  const pluginOwned = ownership === 'plugin'
  // 待确认 = 文件列表还没到。正常它自己会到;装载时那一发要是失败了(云端库断网启动)就没人再要 ——
  // 由还等着的这个面板隔几秒重列一次,列到即清标记、照常打开;面板关了 / 归属定了就停。
  useEffect(() => {
    if (ownership !== 'pending') return
    const timer = setInterval(() => { void usePageStore.getState().refreshStructure().catch(() => {}) }, 3000)
    return () => clearInterval(timer)
  }, [ownership])
  useEffect(() => {
    if (!notePath) {
      setRoute(null)
      return
    }
    if (pluginOwned) {
      retireUnifiedPath(notePath) // 名单晚到(刚装上声明这个后缀的插件)时,已经挂着的编辑器实例一并退休
      routedFor.current = null
      setRoute(null)
      return
    }
    // 已经按**真实内容**给这篇定过案且库根未变 → 不再重读:库根回填不该把活着的编辑器重挂。
    const done = routedFor.current
    if (ownership === 'pending') {
      // 归属没确认:不读、不路由。手上已有的定案一并作废、实例退休(换根那条本来也要退休)—— 等文件列表到了
      // 重读盘上现文再挂;留着旧定案 = 拿打开那一刻读到的正文当基线重挂。
      if (done && done.path === notePath) retireUnifiedPath(notePath)
      routedFor.current = null
      setRoute(null)
      return
    }
    // 同根 / 库根回填(定案时 store 里还是 null,主进程根已就绪读到了真内容)→ 不重读、不换实例:
    // 冷启动的回填不是换根,退休会清掉用户刚敲的字(Codex 终审 P0)。
    if (done && done.path === notePath && (done.root === vaultRoot || done.root === null)) return
    // 库根换了(Local↔Cloud / 换 vault):先退休旧根上这篇的实例 —— 同一相对路径两侧都有时判定仍是 unified,
    // 不退休的话旧实例继续活着,它下一次写盘就把旧库正文落进新库的同名文件(Codex 终审 P0)。
    if (done && done.path === notePath) retireUnifiedPath(notePath)
    const switchTiming = leaf.preview ? undefined : beginNoteSwitchTiming(notePath)
    const request = new AbortController()
    setOpenProgress(null)
    const webNote = cloudPreview && currentPlatform() === 'web' && !leaf.preview
    const finishRead = webNote ? trackWebNoteRead(leaf.id, notePath) : undefined
    if (webNote) {
      // If the user returns before the next read finishes, reopen the saved text.
      // The previous route still holds the version from before the last edit.
      routedFor.current = null
      setRoute(null)
    } else if (cloudPreview) setRoute((previous) => previous?.unreadable ? null : previous)
    let alive = true
    void (async () => {
      const saving = webNote && closingSavesFor(vaultRoot, notePath)
      if (saving) {
        setOpenProgress('saving')
        await saving
        if (!alive) return
      }
      // 读出错(网络 / 限流 / 超时)与「读回 null = 没有这个文件」分开记:出错一律不判 missing(见 readVerdict)。
      let failed = false
      const read = (): Promise<string | null> => amadeus.readTextFile(notePath, cloudPreview ? {
        signal: request.signal,
        rememberOpened: webNote ? () => {
          const ws = useWorkspace.getState()
          const active = ws.api ? activeMainPanel(ws.api) : ws.getActiveLeaf()
          const current = ws.leafById(leaf.id)
          return alive && active?.id === leaf.id && current?.type === 'amadeus-editor' && current.params.notePath === notePath
        } : undefined,
        onProgress: (received, total) => { if (alive) setOpenProgress(downloadPercent(received, total)) },
      } : undefined).then(
        (r) => { failed = false; return r },
        () => { failed = true; return null },
      )
      let raw = await read()
      // ⚠️ 冷启动竞态:主进程库根还没就位时 readTextFile **一律返回 null**
      //    (electron/amadeus/ipc.ts 的 `if (!vault.getRoot()) return null`),而 routeNote 把
      //    raw==null 读成「文件不存在 → 新建流 → v3 块编辑器」—— 于是「刚打开 Forsion 恰好停在
      //    Amadeus 笔记上,整篇按 v3 渲染,重开这篇才正常」(用户 2026-08-20 实报)。
      //    两道保险,缺一不可:
      //    ① 本 effect 依赖 vaultRoot —— 库根一落地就**重跑重判**。这条才是根治:光靠等待,
      //       库根初始化超过等待窗就又变回永久误判(Codex 2026-08-20 high)。
      //    ② 库根未就位时先原地等一会儿 —— 纯兜底,免得先闪一下 v3 再跳回 v4;
      //       库根本来就在(常态)则一次都不等,真·新建笔记零额外延迟。
      for (let i = 0; raw == null && !myPs().vaultRoot && i < 30; i++) {
        await new Promise((r) => setTimeout(r, 100))
        if (!alive) return
        raw = await read()
      }
      if (!alive) return
      markNoteSwitchTiming(switchTiming, 'routeRead')
      const decision = routeNote(notePath, raw, upgradeV4Enabled(), new Date().toISOString())
      if (cloudPreview && decision.editor === 'block') setOpenProgress('preparing')
      if (readVerdict({ raw, failed }, myPs().pages.includes(notePath)) === 'unreadable') {
        // 读出错,或名册里有却读不到 = 瞬时读失败(IPC 未就位 / 网络 / 限流 / 权限),不是「不存在」:不退休任何实例
        // (别的标签可能正编辑着这篇)、不占位成 missing,给一个重试按钮(网络恢复时也自动重试一次)。
        routedFor.current = null
        setRoute({ forPath: notePath, decision, root: myPs().vaultRoot, unreadable: true })
        return
      }
      if (decision.editor === 'missing') {
        // 当前库里没有这个文件:退休它名下所有 unified 实例(切侧后仍活着的旧库编辑器会把旧库内容
        // /空文档写进新库),并且**不装载** —— 装载 = 主进程 loadPage 缺文件即 newPage 落盘,本地库里
        // 凭空出现的 `<云名>/X.md`、改名后反复复活的旧名空白页都是这么来的(2026-09-06 实翻)。
        retireUnifiedPath(notePath)
        routedFor.current = null
      } else {
        routedFor.current = { path: notePath, root: myPs().vaultRoot }
      }
      setRoute({ forPath: notePath, decision, root: myPs().vaultRoot, switchTiming })
    })().finally(finishRead)
    return () => { alive = false; request.abort(); finishRead?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notePath, vaultRoot, noteKnown, retryTick, ownership, cloudPreview])
  const routed = ownership === 'note' && route && route.forPath === notePath ? route.decision : null
  const unifiedRoute = routed?.editor === 'unified' ? routed : null
  const subpath = leaf.params.wikiSubpath
  useEffect(() => {
    if (!unifiedRoute || !notePath || typeof subpath !== 'string') return
    void revealNoteSubpath(notePath, subpath, leaf.id)
    if (!leaf.preview) leaf.setParams({ wikiSubpath: undefined })
  }, [notePath, subpath, unifiedRoute])
  const unreadableNote = !!notePath && !!route?.unreadable && route.forPath === notePath
  const missingNote = routed?.editor === 'missing' && !!notePath && !unreadableNote
  // 读不出时网络恢复(online)自动重试一次,不用等用户点「重试」。
  useEffect(() => {
    if (!unreadableNote) return
    const retry = (): void => setRetryTick((n) => n + 1)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [unreadableNote])
  // 编辑器实例身份 = 库根 + 路径:切侧后同路径的判定即使仍是 unified 也必须换实例(旧实例持有旧库正文)。
  const routeRoot = route && route.forPath === notePath ? route.root ?? '' : ''

  // 锁定页面(C-07):锁定态进 UnifiedPage 的 key(pipe.readOnly 只在首次渲染写入)。**换实例前先严格落盘、再读到盘上现文**
  // (noteLock.readForRemount)—— 路由里的 initial 是打开那一刻读的,直接换 key 等于把几分钟前的正文当基线交给新实例;
  // 落盘或重读失败(Codex 复核 P1)就保留当前实例、不切锁定态,提示重试。切到别的笔记时不走这一套(新路径本来就重读、
  // 重挂),直接取它自己的锁定态。发起切换的一方(⋯ 菜单 / 解锁键)在 switchNoteLock 里先验过同样两步才写锁定态;
  // 这里接的是它写下之后(或别的窗口切了之后)本标签自己的换实例。
  const lockWanted = useNoteLocked(vaultRoot, notePath)
  const [lockApplied, setLockApplied] = useState<{ path: string | null; on: boolean }>({ path: notePath, on: lockWanted })
  const [lockTick, setLockTick] = useState(0)
  const lockOn = lockApplied.path === notePath ? lockApplied.on : lockWanted
  useEffect(() => {
    if (lockApplied.path !== notePath) {
      setLockApplied({ path: notePath, on: lockWanted })
      return
    }
    if (lockApplied.on === lockWanted || !notePath) return
    let alive = true
    void (async () => {
      const r = await readForRemount(notePath)
      if (!alive) return
      if (!r.ok) {
        toastLockFailed(notePath, lockWanted, r.reason, () => setLockTick((n) => n + 1))
        return
      }
      const decision = routeNote(notePath, r.raw, upgradeV4Enabled(), new Date().toISOString())
      if (decision.editor === 'unified') setRoute((cur) => (cur && cur.forPath === notePath ? { ...cur, decision, switchTiming: undefined } : cur))
      setLockApplied({ path: notePath, on: lockWanted })
    })()
    return () => { alive = false }
  }, [lockWanted, lockApplied, notePath, lockTick])
  // 以本标签**实际显示的**锁定态为准切换(另一个标签刚切了、本标签还没换过来时,点的就是眼前看到的那个状态)。
  const toggleLock = (): void => { if (notePath) void switchNoteLock(vaultRoot, notePath, !lockOn) }
  // 页面排版选项(C-21,拍板 #14):只给 v4 笔记,锁定态照样生效、照样能改(视图偏好,不写 md)。
  const pageStyle = useNotePageStyle(vaultRoot, unifiedRoute ? notePath : null)
  const pageEntries: PageStyleEntry[] = unifiedRoute && notePath
    ? pageStyleEntries(pageStyle, (patch) => setNotePageStyle(vaultRoot, notePath, patch), t, !lockOn && !readingMode?.on && !canvasSeg?.on && mode !== 'source')
    : []

  // 先跳转后加载:面板已认领笔记但内容未就绪(pendingPage 在途,或挂载首帧 effect① 还没发起加载)
  // → 文档骨架屏。此前这个窗口期亮的是「欢迎页」(fresh 面板)或旧笔记,云端慢网下就是「点了没反应」。
  // ⚠️ 必须先排掉 unified:v4 走 UnifiedPage,**根本不设 activePage**(见下面 barPath 的注释),
  //    于是 `notePath !== activePage` 对每一篇 v4 笔记恒真 = loadingNote 永远卡在 true。
  //    骨架屏那支排在 unified 之后看不出来,而**移动端底栏胶囊的门里带着 `!loadingNote`** ——
  //    v4 自 2026-08-14 起是缺省路由,等于手机上从那天起就没有底栏了(没有「+」/撤销/上传/「⋯」,
  //    自然也没有画布入口)。2026-08-20 用户实报「移动端没有画布」时查出。
  //    (声明也随之从 route 之前挪到了这里 —— 它只被下面的 JSX 用,没有前移的必要。)
  const loadingNote = !unifiedRoute && !missingNote && !unreadableNote && !pluginOwned
    && ((!!pendingPage && pendingPage !== activePage) || (!!notePath && !loadError && notePath !== activePage))

  // 顶栏/菜单/移动端胶囊的「当前笔记」:v3 = activePage;unified 不设 activePage,用 leaf 认领的路径。
  const barPath = activePage ?? (unifiedRoute && notePath ? notePath : null)
  useEffect(() => { setNoteMenu(null) }, [barPath, vaultRoot])
  const pinned = !!barPath && pinsArr.includes(barPath)
  // 第 2 步完整模式:顶栏云按钮看 v2 的范围(null = 不是完整模式,照旧看条目同步)
  const barEntry = useV2EntrySync(myPs().vaultRoot, vaultKind === 'local' ? barPath : null)
  const barLegacy = useLegacySync() // 旧的开 / 关按钮:读不出 / 还没问出来时不给
  const synced = barEntry !== null ? !!barEntry : canEntrySync && !!barPath && isSyncedEntry(myPs().vaultRoot, barPath)

  // unified 接管 → 让 pageStore 交出本文件的快照(新建流/装载残留):陈旧快照×reconcile 回写
  // =延时毁档链,见 pageStore.releasePage 注释。
  useEffect(() => {
    if (!unifiedRoute || !notePath) return
    // 交出的是**本面板此刻还占着的那一篇**,不是「这一篇」—— releasePage(notePath) 在 activePage
    // 停在上一篇 v3 时会 `activePage !== path` 早退,activePage 就一直留着上一篇,于是
    // `activePage ?? activeNotePath` 全线取到上一篇(A=v3 → B=v4 直接切、或后退再前进都能复现;
    // Codex 评审 high)。占着谁交谁,releasePage 内部照旧先 flush 再清。
    const held = myPs().activePage
    void myPs().releasePage(held ?? notePath, notePath)
  }, [unifiedRoute, notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // 恢复的 tab 一挂载就有笔记名(不必等激活)。
  useEffect(() => { if (notePath) leaf.setTitle(baseName(notePath)) }, [notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // ⓪ 移动端「Space 记住上次打开的页面」:单列壳切 Space 走 resetLayout 重建(无布局持久化),
  //    notePath 随布局一起被清 → 用下面 useEffect 落的「每库最后一次打开的笔记」回填。
  //    桌面端 dockview 布局自带 notePath 还原,不掺和(空参编辑器 = 刻意的欢迎页)。
  useEffect(() => {
    if (UI_MODE !== 'mobile' || notePath) return
    const tryRestore = (): boolean => {
      const st = myPs()
      if (!st.vaultRoot) return false // vault 未就绪(启动预热在途)→ 订阅等它
      let last: string | null = null
      try { last = localStorage.getItem(`amx.lastNote:${st.vaultRoot}`) } catch { /* ignore */ }
      if (last && st.pages.includes(last)) leaf.setParams({ ...leaf.params, notePath: last })
      return true // vault 就绪即完结(没有可还原目标也算完,停在欢迎页)
    }
    if (tryRestore()) return
    const unsub = myStore.subscribe((s) => { if (s.vaultRoot && tryRestore()) unsub() })
    return unsub
  }, [notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // 本面板在看哪篇 —— 反链/图谱等只读面板的路径真源(v4 不设 activePage,见 pageStore.activeNotePath)。
  useEffect(() => { myPs().setActiveNotePath(notePath) }, [notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // v4 的导航历史(前进/后退箭头)与「最近访问」:上面那条 pageStore 订阅按 activePage 喂,
  // unified 永不设它 → v4 笔记整个不进历史。这里按 **本 leaf** 直记,归属比订阅那条的
  // activeMainPanel 推断还准(那条要防「手快切到另一半屏,历史记到隔壁」)。
  // 只在判为 unified 后记:分类在途(routed=null)时不记,免得记成一条打不开的空历史。
  useEffect(() => {
    if (!unifiedRoute || !notePath || leaf.preview) return
    recordNav(leaf.id, `amadeus:${notePath}`, () => {
      // 恢复 = 把本 leaf 切回编辑器并指到这篇;v4 不经 loadPage(那是 v3 的装载管线)。
      // params 在**恢复那一刻**现取(同 v3 那条用 leafById):闭包里捕获的是记这条历史时的快照,
      // 拿它回写会把此后改过的其它参数一并退回去;leaf 已关掉则直接放弃。
      const w = useWorkspace.getState()
      const cur = w.leafById(leaf.id)
      if (!cur) return
      // Mini:同上面 v3 那条,只换 notePath(编辑器拿到的 leaf 是 Mini 那一格换了 type 的副本,真格子仍是 mini-amadeus)。
      if (cur.type === MINI_NOTE_VIEW) cur.setParams({ ...cur.params, notePath })
      else w.navigateLeaf(leaf.id, 'amadeus-editor', { ...cur.params, notePath })
    })
    useRecentViews.getState().record({ key: `note:${notePath}`, kind: 'note', id: notePath, title: baseName(notePath) })
  }, [unifiedRoute, notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // 本 leaf 攥着的笔记被删掉 / 挪走了 → 改指,别停在一个不存在的路径上。
  // v3 靠效果③(store 导航 → activePage 变 → 认领)自愈;**v4 的 activePage 恒 null,效果③ 永不触发**
  // —— 不接这条广播,v4 标签会一直显示一个已退休(打字静默不落盘)的编辑器(Codex #1 的另一半)。
  useEffect(() => {
    if (!notePath) return
    return onNotePathGone((from, kind, to) => {
      const dead = (x: string): boolean => pathHit(x, from, kind)
      if (!dead(notePath)) return
      if (to) { // 挪走/改名:同 remap 规则算出本篇的新路径
        leaf.setParams({ ...leaf.params, notePath: kind === 'file' ? to : to + notePath.slice(from.length) })
        return
      }
      // 删除:优先跟随本面板 store 的活动页(v3 已被导航到下一篇),否则库里第一篇还活着的,再否则回欢迎页
      const st = myPs()
      const a = st.activePage
      leaf.setParams({ ...leaf.params, notePath: (a && !dead(a) ? a : st.pages.find((x) => !dead(x))) ?? undefined })
    })
  }, [notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // 记住每库最后打开的笔记(移动端 Space 重建后回填的数据源;桌面端只写不读)。
  useEffect(() => {
    if (!notePath || leaf.preview) return
    const vr = myPs().vaultRoot
    if (vr) { try { localStorage.setItem(`amx.lastNote:${vr}`, notePath) } catch { /* ignore */ } }
  }, [notePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // ① 本面板认领的笔记 ≠ 本面板 store 里的笔记 → 装载它。**与是否活动无关** —— 这正是分屏的关键:
  //    并排的两个面板各装各的,不再互相覆盖。
  //    ⚠️ 严格等分类落定且判为 'block' 才装(routed 为 null=分类在途也不装):unified 文件
  //    绝不进 v3 编译管线,分类不明时宁可多等一帧骨架屏(数据安全>首帧)。
  useEffect(() => {
    if (notePath && routed?.editor === 'block' && notePath !== myPs().activePage) void myPs().loadPage(notePath)
  }, [notePath, routed]) // eslint-disable-line react-hooks/exhaustive-deps

  // ② 活动面板跟随激活:侧栏/命令面板/快切这些编辑器**之外**的入口读的是「活动面板」那份 store,
  //    所以点开一篇笔记会落进当前聚焦的这个面板,而不是隔壁。
  useEffect(() => {
    if (isActiveLeaf) setActivePageScope(leaf.id)
    prevActiveRef.current = isActiveLeaf
  }, [isActiveLeaf, leaf.id])
  // ②b 门面还挂在无主的 'main' 上(没有哪个编辑器被激活过 —— Note Space 配方最后把焦点给了左栏树;
  //    或认领过的面板全关了)→ 由上面算出的那个编辑器收养。否则树高亮 / 状态栏读的是 restoreVault 装进
  //    'main' 的启动页,和主区显示的(欢迎页或另一篇)对不上(09-23)。只收养无主的,不跟已认领的面板抢。
  //    等 vaultRoot 就位再收:restoreVault 经门面调用,抢在它前面收养 = 启动页装进本面板、欢迎页被顶掉(实测)。
  useEffect(() => {
    if (isFacadeHeir && facadeScope === MAIN_SCOPE && vaultRoot) setActivePageScope(leaf.id)
  }, [isFacadeHeir, facadeScope, vaultRoot, leaf.id])

  // ③ 本面板内发生导航(在活动状态下被 openNote 装了新笔记)→ 认领它(写回 params + 标题)。
  //    插件文件类型(如 .mindmap.md)也会占用 activePage,但它绝不是笔记 → 不认领,
  //    否则本 leaf 的 notePath 被改写成它,再激活就把导图当笔记用 PageView 渲染/编辑(Codex)。
  useEffect(() => {
    if (!activePage || activePage === notePath) return
    if (findFileType(pluginFileTypes, activePage) || isDashboardPath(activePage)) return
    leaf.setParams({ ...leaf.params, notePath: activePage })
    leaf.setTitle(baseName(activePage))
  }, [activePage]) // eslint-disable-line react-hooks/exhaustive-deps

  // ④ 面板关掉 → 回收它那份 store(内部先 flush 落盘,不带走没写完的改动)。
  useEffect(() => () => disposePageScope(leaf.id), [leaf.id])

  // 侧栏笔记行拖进编辑器 → [[链接]] 块(映射与链接形态见 unified/treeRefDrop 顶注,v3 / v4 共用)。
  // 拖入文件 → 按 Tangu 笔记设置存放(attachments/同目录/固定夹)→ 预览开则插 ![[base]],否则插 [名](相对路径)。
  const onDrop = async (e: RDragEvent<HTMLDivElement>): Promise<void> => {
    setDragging(false) // ⚠️必须在任何 early return 之前:落个不认识的东西也得把虚线框收掉
    if (readingMode?.on || readingMode?.busy) { e.preventDefault(); return }
    // 树行拖源对一切叶子(含图片/PDF/.db 附件)都打 kind:'note' —— 按真实类型分流:
    // .md → [[链接]];非笔记 → ![[嵌入]](与 OS 文件拖入 importToPage 的语义一致,评审 P1)。
    const treeRefs = treeRefBlocks(e.dataTransfer)
    if (treeRefs.length) {
      e.preventDefault()
      // v4:交给**本 leaf** 的实例插在光标处(blockLayer 已把光标送到落点横线;G1-02 同理不按路径找实例)。
      // 此前只走下面 v3 那条 —— v4 的 activePage 恒空,虚线框亮着、松手什么都没发生(评审 G4-05)。
      if (unifiedRoute && notePath) {
        const md = treeRefs.join('\n\n')
        if (unifiedMdRef.current ? unifiedMdRef.current(md) : unifiedInsertMarkdown(notePath, md, 'cursor')) return
      }
      const ps = myPs()
      if (!ps.activePage) return
      ps.insertBlocksAfter(null, treeRefs)
      return
    }
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (!files.length) return
    e.preventDefault()
    // unified 笔记不走 pageStore:文件递给**本 leaf** 的 UnifiedPage(存附件+光标处插 ![[base]];
    // 此前事件被 preventDefault 后静默吞掉,Codex 终审 P1)。按路径找实例只作兜底(实例还没交出写口):
    // 同篇双开时按路径找到的是另一个标签,指示线画在这边、文件插进那边(评审 G1-02)。
    if (unifiedRoute && notePath && (unifiedFilesRef.current ? unifiedFilesRef.current(files) : insertFilesForPath(notePath, files))) return
    const page = myPs().activePage
    if (!page) return
    await importToPage(files, page) // 存到配置的附件位置 + 插入嵌入/链接(本地/云端/web 统一;失败与超限走 toast)
  }
  const onDragOver = (e: RDragEvent<HTMLDivElement>): void => {
    if (readingMode?.on || readingMode?.busy) return
    const types = Array.from(e.dataTransfer?.types ?? [])
    // 只认 REF_MIME(笔记/会话引用),不吃 PATHS_MIME:工作区文件的绝对路径写进笔记没有意义。
    const refDrag = types.includes(REF_MIME)
    if (!types.includes('Files') && !refDrag) return
    e.preventDefault()
    if (refDrag && e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    if (!dragging) setDragging(true)
  }
  /** ⚠️ 判据必须是「指针去了本容器之外」而不是「事件打在容器本身」:后者在指针从子元素
   *  (块、图片、表格)离开时压根不触发 → 虚线框留在屏幕上不走,就是用户报的「莫名其妙的一圈虚线」。 */
  const onDragLeave = (e: RDragEvent<HTMLDivElement>): void => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
  }
  // 关预览的附件是 [名](相对路径);点击其渲染的 <a>(href=原始相对路径)在系统默认程序打开。
  const onClick = (e: RMouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a || a.classList.contains('wikilink')) return
    const href = a.getAttribute('href') || ''
    // 只接附件:外链(含裸域名)与库内笔记 `[t](笔记.md)` 由编辑器自己开 —— 同一份判据(hrefKind),否则一次点击开两回(L-07)。
    if (!href || hrefKind(href) !== 'file') return
    e.preventDefault()
    const page = myPs().activePage ?? barPath // unified 笔记 activePage 恒空(审计:附件点击死路)
    if (page && !requestLink({ inner: href, src: page, attachment: true, newTab: e.metaKey || e.ctrlKey })) void amadeus.openAttachment(page, href)
  }
  // 粘贴图片(Cmd/Ctrl+V 截图)→ 存 .amadeus/ 并按页相对路径嵌入。标题/重命名输入框放行,
  // 某块已自行处理(defaultPrevented)也放行;正文块粘贴图片才拦。
  const onPaste = (e: RClipboardEvent<HTMLDivElement>): void => {
    if (readingMode?.on || readingMode?.busy) return
    if (e.defaultPrevented) return
    if ((e.target as HTMLElement).closest('input, textarea, .t2s-rename')) return
    const imgs = Array.from(e.clipboardData?.items ?? [])
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f)
    if (!imgs.length) return
    e.preventDefault()
    const page = myPs().activePage
    if (page) void pasteImagesToPage(imgs, page)
  }

  // 原来这里有个 `stale` 分支:非活动的分屏面板渲染一个「点击加载」占位,因为全局只有一份文档。
  // 每个面板自持一份之后没有这个概念了 —— 两边都是真的、都能编辑。

  return (
    <>
    <EditorScope rootRef={printHostRef} pageAttrs={unifiedRoute ? pageStyleAttrs(pageStyle) : undefined} dragging={dragging} onDrop={(e) => void onDrop(e)} onDragOver={onDragOver} onDragLeave={onDragLeave} onClick={onClick} onPaste={onPaste}>
      {/* 与 Chat View 同一份 LCL FloatingToc。只给文档模式:源码没有可导航标题,画布有自己的空间导航;
          mini / coarse pointer 则把稀缺横向空间留给正文。根就是本 leaf 的滚动 EditorScope,分屏互不串页。 */}
      {barPath && mode !== 'source' && !canvasSeg?.on && !leaf.params.miniSurface && !isCoarsePointer() && (
        <NoteFloatingToc host={printHostRef} label={t('amxv.floatingToc')} scanTrigger={`${barPath}:${readingMode?.on ?? false}`} />
      )}
      {/* ⚠️ 上传用的隐藏 input **必须住在顶栏外面**:移动端整条顶栏不渲染,而底栏胶囊的「上传」
          仍旧 uploadInputRef.current?.click() —— 留在顶栏里 = 手机上 ref 恒 null,上传静默失效。 */}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? [])
          e.currentTarget.value = ''
          if (!files.length) return
          if (unifiedRoute && notePath && (unifiedFilesRef.current ? unifiedFilesRef.current(files) : insertFilesForPath(notePath, files))) return // unified:本 leaf 的实例(G1-02)
          const page = myPs().activePage
          if (page) void importToPage(files, page)
        }}
      />
      {/* 顶栏(路径 + 右侧动作)只在桌面渲染。移动端整行隐去,动作全并进底栏胶囊的「⋯」
          (用户拍板 2026-08-13)。这里用 JSX 门而不是 CSS media:`.amx-toolbar` 还被
          AmadeusDashboardView 用着,CSS 一刀切会连仪表盘的顶栏(含「解锁编辑」)一起藏掉。 */}
      {barPath && !isCoarsePointer() && !leaf.params.miniSurface && (
        // 顶栏与编辑器融为一体:实色纸面底(var(--bg)),滚动时正文从其后穿过被遮住(见 CSS)。
        // amx-vhead:这一行就是笔记的视图头行(lcl viewModes),窄时胶囊按它的宽度退化。
        <div className="amx-toolbar amx-vhead">
          <Breadcrumb path={barPath} hideLoneLeaf={!!unifiedRoute} />
          {/* 「文档 | 画布」胶囊(用户 2026-08-17 拍板:跟路径/分享/置顶同一行)。状态在 UnifiedPage,
              经 uiOverlay 交出来 —— 与旁边那颗可视/源码的路子一致。标记在 CanvasModeSeg(harness 共用)。 */}
          <span className={SEG_SLOT} />
          {readingMode && <ReadingModeButton control={readingMode} />}
          {canShare && <ShareStatus path={barPath} refreshKey={shareVer} onOpen={(x, y) => setShareCard({ x, y })} />}
          {/* 置顶图钉:写 amadeusPrefs(每 vault localStorage),侧边栏「置顶」分区同步点亮。 */}
          <button
            className={`amx-mode-btn amx-pin-btn${pinned ? ' amx-pin-on' : ''}`}
            title={pinned ? t('amxv.unpin') : t('amxv.pin')}
            onClick={() => useAmadeusPrefs.getState().togglePin(barPath)}
          >
            <Pin size={14} />
          </button>
          {barEntry !== null && vaultKind === 'local' && !!barPath && (
            <button
              className={`amx-mode-btn amx-pin-btn${synced ? ' amx-pin-on' : ''}`}
              data-sync-entry={barEntry || 'off'}
              title={synced ? t('ssync.entry.settings') : t('ssync.entry.note')}
              onClick={() => {
                const root = myPs().vaultRoot
                openSyncSettings({ ...(root ? { root } : {}), ...(synced ? {} : { path: barPath, kind: 'page' as const }) })
              }}
            >
              <Cloud size={14} />
            </button>
          )}
          {barEntry === null && canEntrySync && barLegacy && (
            <button
              className={`amx-mode-btn amx-pin-btn${synced ? ' amx-pin-on' : ''}`}
              title={synced ? t('amxv.cloud.disableTip') : t('amxv.menu.cloudSyncOn')}
              onClick={() => {
                if (synced) void window.amadeusSync?.entrySyncDisable?.(barPath)
                else openCloudSyncDialog(barPath, 'page')
              }}
            >
              <Cloud size={14} />
            </button>
          )}
          {!onlineVault && window.amadeusCollab && <PresenceDots />}
          {canShare && (
            <button
              className="amx-mode-btn"
              title={t('amxv.shareOrPublish')}
              onClick={(e) => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                setShareCard({ x: r.right, y: r.bottom })
              }}
            >
              <Share2 size={14} />
            </button>
          )}
          {/* 「源码」「上传」平时收进「…」(10-02 用户拍板 v7);源码态常驻「回可视」钮 —— 它在表达状态,也是唯一显眼的出口。 */}
          {mode === 'source' && (
            <button
              className="amx-mode-btn"
              onClick={() => useUiOverlay.getState().toggleEditorMode(leaf.id)}
              title={t('amxv.toVisualLong')}
            >
              <Eye size={14} />
            </button>
          )}
          <button
            className="amx-mode-btn amx-more-btn"
            title={t('amxv.moreActions')}
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              // 关于文件本身的那几项在点开这一刻冻结(目标 + 「还是那个文件」的快照),菜单开着时重画不换
              const objects = barPath ? buildObjectMenu({ refs: [noteRef(barPath)], place: { kind: 'note-more', container: pageScope } }) : { sections: [] }
              setNoteMenu({ x: r.right, y: r.bottom + 4, path: barPath, scope: pageScope, objects })
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      )}
      {noteMenu && barPath && noteMenu.path === barPath && noteMenu.scope === pageScope && (
        <OverlayAt className="ctx-menu" role="menu" alignEnd onKeyDown={e => {
          if (e.key === 'Escape' || e.key === 'Tab') { e.stopPropagation(); setNoteMenu(null); return }
          moveMenuFocus(e)
        }} x={noteMenu.x} y={noteMenu.y} onClick={(e) => e.stopPropagation()}>
          {readingMode && <button disabled={readingMode.busy} onClick={() => { setNoteMenu(null); readingMode.toggle() }}>
            {readingMode.on ? <Pencil size={13} /> : <BookOpen size={13} />} {t(readingMode.on ? 'reading.edit' : 'reading.mode')}
          </button>}
          {pageEntries.length > 0 && <><PageStyleMenuItems entries={pageEntries} /><div className="ctx-separator" /></>}
          <button data-note-mode onClick={() => { setNoteMenu(null); useUiOverlay.getState().toggleEditorMode(leaf.id) }}>
            {mode === 'source' ? <Eye size={13} /> : <Code2 size={13} />} {mode === 'source' ? t('amxv.toVisual') : t('amxv.toSource')}
          </button>
          {canUploadToNote(barPath, lockOn, !!unifiedRoute && mode === 'source') && (
            <button data-note-upload onClick={() => { setNoteMenu(null); uploadInputRef.current?.click() }}><Upload size={13} /> {t('amxv.uploadToPage')}</button>
          )}
          {unifiedRoute && <button onClick={() => { setNoteMenu(null); void copyMarkdown() }}><Copy size={13} /> {t('amxv.menu.copyMd')}</button>}
          {canExportPdf() && <button onClick={() => { setNoteMenu(null); void exportPdf() }}><FileDown size={13} /> {t('amxv.menu.exportPdf')}</button>}
          {/* V-19:画布态才有(导出要量画布里的卡盒);写同目录 `<笔记名>.canvas`,不覆盖。 */}
          {canvasSeg?.on && canvasSeg.exportCanvas && <button onClick={() => { const run = canvasSeg.exportCanvas; setNoteMenu(null); run?.() }}><FileDown size={13} /> {t('amxv.menu.exportCanvas')}</button>}
          {unifiedRoute && (
            <button onClick={() => { setNoteMenu(null); toggleLock() }}><LockIcon size={13} /> {lockOn ? t('amxv.menu.unlockPage') : t('amxv.menu.lockPage')}</button>
          )}
          {unifiedRoute && canPageHistory() && <button data-page-history onClick={() => { setNoteMenu(null); setHistoryFor(barPath) }}><HistoryIcon size={13} /> {t('pghist.menu')}</button>}
          {/* 关于文件本身的(收藏 / 云同步 / 在文件管理器中显示 / 复制路径 / 删除):对象层同一份,树上右键也是它们 */}
          <button data-act="locate" onClick={() => { setNoteMenu(null); revealInTree(barPath) }}><FolderOpen size={13} /> {t('fileTab.locate')}</button>
          <MenuRows menu={noteMenu.objects} onPick={() => setNoteMenu(null)} leadingSeparator />
        </OverlayAt>
      )}
      {historyFor && <PageHistoryHost path={historyFor} locked={historyFor === notePath && lockOn} onClose={() => setHistoryFor(null)} />}
      {canShare && shareCard && barPath && (
        <ShareCard path={barPath} anchor={shareCard} onClose={() => { setShareCard(null); setShareVer((v) => v + 1) }} />
      )}
      {isCoarsePointer() && readingMode?.on && <div className="amx-toolbar amx-vhead amx-reading-mobile-head">
        <span>{t('reading.mode')}</span>
        <ReadingModeButton control={readingMode} />
      </div>}
      {onlineVault && !leaf.params.miniSurface && <OnlineVaultNotice />}
      {pluginOwned && notePath ? (
        /* 归插件管的文件、此刻没有插件接着它:只占位,不挂任何编辑器(见 pluginOwned)。 */
        <div className="amx-welcome" data-plugin-owned-file={notePath}>
          <div className="amx-welcome-title">{t('amxv.pluginFile.title')}</div>
          <p className="amx-welcome-sub">{t('amxv.pluginFile.sub', { path: notePath })}</p>
          <div className="amx-welcome-actions">
            <button className="amx-welcome-btn" onClick={() => useWorkspace.getState().closeLeaf(leaf.id)}>{t('amxv.missing.close')}</button>
          </div>
        </div>
      ) : unifiedRoute && notePath ? (
        /* v4 统一实例编辑器:不碰 pageStore(activePage 不设),故必须排在骨架屏判定之前。
           页面 chrome(封面/图标/标题/属性)在 UnifiedPage 内部;顶栏/菜单走上面的 barPath 门。 */
        <UnifiedPage
          compact={!!leaf.params.miniSurface}
          key={`${routeRoot}\u0000${notePath}${lockOn ? '\u0000locked' : ''}`}
          readOnly={lockOn}
          onExitCenterLine={pageStyle.centerLine ? () => setNotePageStyle(vaultRoot, notePath, { centerLine: false }) : undefined}
          initialReading={leaf.params.noteReading === true}
          onReadingMode={setReadingMode}
          onReadingChange={(noteReading) => leaf.setParams({ ...leaf.params, noteReading })}
          onUnlock={lockOn ? toggleLock : undefined}
          path={notePath}
          initial={unifiedRoute.initial}
          diskRaw={unifiedRoute.diskRaw}
          switchTiming={route?.switchTiming}
          onCanvasMode={setCanvasSeg}
          historyRef={unifiedHistRef}
          filesRef={unifiedFilesRef}
          mdRef={unifiedMdRef}
          onRenamed={(np) => {
            leaf.setParams({ ...leaf.params, notePath: np })
            leaf.setTitle(baseName(np))
            retargetEditorLeaves(notePath, np) // 其他标签开着同一篇:一并换参(它们的实例已被退休)
          }}
        />
      ) : unreadableNote && notePath ? (
        /* 名册里有但读不到:瞬时故障,给重试(不能判 missing —— 那会退休别的标签里正在编辑的实例)。 */
        <div className="amx-welcome">
          <div className="amx-welcome-title">{t('amxv.welcome.loadFailed')}</div>
          <p className="amx-welcome-sub">{notePath}</p>
          <div className="amx-welcome-actions">
            <button className="amx-welcome-btn" onClick={() => setRetryTick((n) => n + 1)}>{t('amxv.retry')}</button>
          </div>
        </div>
      ) : missingNote && notePath ? (
        /* 当前库没有这篇(另一侧的路径 / 已改名 / 已删):只占位,绝不装载、绝不造文件。
           没装上库是因为设置文件读不了(重启后恢复出来的标签页):不说「不在当前库里」,说那句话;库装上后本支自己重判。 */
        <div className="amx-welcome">
          <div className="amx-welcome-title">{!vaultRoot && vaultRestoreError ? t('amxv.welcome.loadFailed') : t('amxv.missing.title')}</div>
          <p className="amx-welcome-sub">{!vaultRoot && vaultRestoreError ? ipcErrorText(vaultRestoreError) : t('amxv.missing.sub', { path: notePath })}</p>
          <div className="amx-welcome-actions">
            <button className="amx-welcome-btn" onClick={() => useWorkspace.getState().closeLeaf(leaf.id)}>{t('amxv.missing.close')}</button>
          </div>
        </div>
      ) : loadingNote ? (
        cloudPreview ? <div className="amx-welcome"><CloudFileOpenProgress progress={openProgress} /></div> : <Skeleton variant="document" />
      ) : !activePage ? (
        notePath && loadError ? (
          <div className="amx-welcome">
            <div className="amx-welcome-title">{t('amxv.welcome.loadFailed')}</div>
            <p className="amx-welcome-sub">{loadError}</p>
            <div className="amx-welcome-actions">
              <button className="amx-welcome-btn" onClick={() => { if (notePath) void myPs().loadPage(notePath) }}>{t('amxv.retry')}</button>
            </div>
          </div>
        ) : (
        <div className="amx-welcome">
          <div className="amx-welcome-title">{t('amxv.welcome.title')}</div>
          <p className="amx-welcome-sub">
            {vaultRoot
              ? t('amxv.welcome.pickNote')
              : vaultRestoreError ? ipcErrorText(vaultRestoreError) : t('amxv.welcome.noVault')}
          </p>
          <div className="amx-welcome-actions">
            {vaultRoot ? (
              <>
                <button className="amx-welcome-btn" onClick={() => void myPs().createPage()}><SquarePen size={16} /> {t('amadeus.new.note')}</button>
                {/* 新手的第一站:教程本身是一篇可改的笔记(生成到 vault),文档/画布两种模式都讲。 */}
                <button className="amx-welcome-btn ghost" onClick={() => void openTutorial()}><BookOpen size={16} /> {t('amxv.welcome.tutorial')}</button>
                {/* 教程之后的第二站:全量参考(中英各一份落进 vault),想查什么翻什么。 */}
                <button className="amx-welcome-btn ghost" onClick={() => void openManual()}><BookMarked size={16} /> {t('amxv.welcome.manual')}</button>
              </>
            ) : (
              <button className="amx-welcome-btn" onClick={() => void myPs().openVault()}><FolderOpen size={16} /> {t('amxv.welcome.openVaultFolder')}</button>
            )}
          </div>
          <NotesLinkCard />
          <ul className="amx-welcome-tips">
            <li><span className="amx-kbd">[[</span> {t('amxv.welcome.tip1')}</li>
            <li><Paperclip size={14} /> {t('amxv.welcome.tip2')}</li>
            <li><Code2 size={14} /> {t('amxv.welcome.tip3')}</li>
          </ul>
        </div>
        )
      ) : mode === 'source' ? (
        <SourceEditor key={activePage} />
      ) : (
        <>
          <NoteCover />
          <div className="amx-doc"><NoteTitle /><AmadeusPropertiesPanel /></div>
          <ShareTables.Provider value><PageView bare /></ShareTables.Provider>
        </>
      )}
    </EditorScope>
    {/* 移动端底部编辑胶囊 + 块面板 + 动作 sheet:EditorScope(.amx-pane)自身是滚动容器,
        这些必须做它的**兄弟**(mb-view 是 flex 列)才不会跟着正文滚。
        ⚠️ 门里**没有** `mode !== 'source'`:顶栏在移动端整行隐掉后,「切回可视编辑」只剩这条胶囊
        的「⋯」一个出口,源码模式下再把胶囊也撤了 = 用户永远回不去(只能靠命令面板)。 */}
    {isCoarsePointer() && barPath && !loadingNote && !readingMode?.on && (
      <AmxMobileBar
        sourceMode={mode === 'source'}
        canvas={canvasSeg}
        onUpload={() => uploadInputRef.current?.click()}
        // 先问本 leaf 的 v4 实例(挂着才有);v3 笔记退回 pageStore 的块级历史。
        undo={() => { if (unifiedHistRef.current) unifiedHistRef.current.undo(); else if (activePage) myPs().undo() }}
        redo={() => { if (unifiedHistRef.current) unifiedHistRef.current.redo(); else if (activePage) myPs().redo() }}
        // canvasSeg 非空 = 本 leaf 挂着 v4 统一页(它经 onCanvasMode 交上来),缩进句柄同在 unifiedHistRef 上。
        indent={canvasSeg ? (dir) => { unifiedHistRef.current?.indent?.(dir) } : null}
        onNeedFocus={() => { if (activePage) focusBody(myStore) }}
        actions={[
          ...(readingMode ? [{ id: 'reading', icon: <BookOpen size={16} />, label: t('reading.mode'), run: readingMode.toggle }] : []),
          { id: 'mode', icon: mode === 'source' ? <Eye size={16} /> : <Code2 size={16} />, label: mode === 'source' ? t('amxv.toVisual') : t('amxv.toSource'), run: () => useUiOverlay.getState().toggleEditorMode(leaf.id) },
          // ⚠️ 门是 barPath 不是 activePage:v4 不设 activePage(见 barPath 注释),按 activePage 判
          // 这一条在每篇 v4 笔记上都会整条消失 —— 而隐藏 input 与它的 onChange 都认 unified 路。
          ...(canUploadToNote(barPath, lockOn, !!unifiedRoute && mode === 'source') ? [{ id: 'upload', icon: <Upload size={16} />, label: t('amxv.uploadToPage'), run: () => uploadInputRef.current?.click() }] : []),
          ...(unifiedRoute ? [{ id: 'lock', icon: <LockIcon size={16} />, label: lockOn ? t('amxv.menu.unlockPage') : t('amxv.menu.lockPage'), on: lockOn, run: toggleLock }] : []),
          ...(unifiedRoute && canPageHistory() ? [{ id: 'history', icon: <HistoryIcon size={16} />, label: t('pghist.menu'), run: () => setHistoryFor(barPath!) }] : []),
          ...pageStyleSheetActions(pageEntries),
          { id: 'pin', icon: <Pin size={16} />, label: pinned ? t('amxv.unpin') : t('amxv.pin'), on: pinned, run: () => useAmadeusPrefs.getState().togglePin(barPath!) },
          ...(canShare ? [{ id: 'share', icon: <Share2 size={16} />, label: t('amxv.shareOrPublish'), run: () => setShareCard({ x: window.innerWidth / 2, y: window.innerHeight / 2 }) }] : []),
          // 宿主做不了的两件不出键(G2-13:移动本地库上都是 no-op 死键),判据单源 amadeus/lib/hostCaps。
          ...(unifiedRoute ? [{ id: 'copymd', icon: <Copy size={16} />, label: t('amxv.menu.copyMd'), run: () => void copyMarkdown() }] : []),
          ...(canExportPdf() ? [{ id: 'pdf', icon: <FileDown size={16} />, label: t('amxv.menu.exportPdf'), run: () => void exportPdf() }] : []),
          ...(canvasSeg?.on && canvasSeg.exportCanvas ? [{ id: 'canvas-export', icon: <FileDown size={16} />, label: t('amxv.menu.exportCanvas'), run: () => canvasSeg.exportCanvas?.() }] : []),
        ]}
        // 关于文件本身的(收藏 / 云同步 / 在文件管理器中显示 / 复制路径 / 删除笔记):对象层同一份(objects/note.tsx),开 sheet 时冻结
        objectRows={() => (barPath ? noteSheetRows(barPath, { kind: 'note-more', container: pageScope }) : [])}
      />
    )}
    </>
  )
}

// ─────────────────────────────── 右:大纲 / 反链(原生 Tangu 列表) ───────────────────────────────

export function AmadeusOutlineView() {
  const { t } = useI18n()
  // v3/v4 两条路由的取标题与跳转都封在 useNoteOutline(此前这里只认 v3 的 manifest+blocks,
  // v4 笔记恒显示「没有标题」)。插件版大纲面板与本视图现在共用同一份实现。
  const heads = useNoteOutline()

  return (
    <div className="amx-panel">
      <div className="amx-panel-head">{t('amadeus.outline')}</div>
      {heads.length === 0 ? (
        <div className="amx-panel-empty">{t('amxv.outline.empty')}</div>
      ) : (
        <div className="amx-list">
          {heads.map((h) => (
            <button key={h.key} className="amx-list-item" style={{ paddingLeft: 10 + (h.level - 1) * 12 }} onClick={h.go} title={h.text}>{h.text}</button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * 指定笔记的大纲(仪表盘「大纲卡」用)。
 *
 * ⚠️ **必须自建 PageScope**:嵌卡渲染在仪表盘的 `PageScopeCtx`(value = 仪表盘 leaf id)之下,
 * 直接 `loadPage(path)` 会把**仪表盘那份 store 的 activePage 换掉** —— 屏幕上的表现是「加了一张
 * 大纲卡,整个仪表盘变成了那篇笔记」。同理适用于任何将来进嵌卡白名单、又会 loadPage 的视图。
 */
export function ScopedPageOutline({ path, scope }: { path: string; scope: string }) {
  return (
    <PageScopeCtx.Provider value={scope}>
      <ScopedPageOutlineInner path={path} scope={scope} />
    </PageScopeCtx.Provider>
  )
}

function ScopedPageOutlineInner({ path, scope }: { path: string; scope: string }) {
  const { t } = useI18n()
  const store = useScopedPageStore()
  useEffect(() => {
    if (path && store.getState().activePage !== path) void store.getState().loadPage(path)
  }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => disposePageScope(scope), [scope])
  if (!path) return <div className="amx-panel"><div className="amx-panel-empty">{t('amxv.outline.noNote')}</div></div>
  return <AmadeusOutlineView />
}

// 反链面板(逐处上下文 + 未链接提及,L-16)在 ./amadeusBacklinks;此处保留导出名,注册处不动。
export { AmadeusBacklinksView } from './amadeusBacklinks'
