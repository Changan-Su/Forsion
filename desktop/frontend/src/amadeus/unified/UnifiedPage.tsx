import { requestLink } from '@amadeus/lib/linkRequest'
import { claimDraft, draftSlotLive, priorWindowDraft, windowDraftSlot } from './draftStorage'
import { Image as CoverImageIcon, Smile as PageSmileIcon } from 'lucide-react'
// ── v4 统一实例编辑器(生产路径,spec §9 step 3 绞杀者)────────────────────────────
// 服务对象:v4 素文件(含一切外来 md)与 v4 结构化文件;v3 标记文件不进这里(router.ts 分流)。
//
// 数据链(P0 契约,见 fm.ts):源文拆成「fm 块原文 + 正文」,**编辑器只吃正文** ——
// fm 若喂进 Milkdown,首次落盘会被序列化成水平线+setext 标题(毁档)。保存 = fm + 正文原样拼回,
// 编辑器与 chrome(图标/封面/属性)共用这一条防抖整文件写盘管线(单写者,绝无 IPC 外科写竞态)。
//
// 外部回灌:等打字静默 → 重读 → fm 侧直接换状态,正文侧走**同实例最小差异事务**;回灌期间冻结保存。
// 本编辑器刻意不写 pageStore(陈旧快照经 reconcilePage 回写会复活旧内容,数据安全优先);
// 只读它的标题聚焦请求(新建流)与 pages(wiki 补全),写侧仅 refreshPages(纯刷新)。
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { MilkdownProvider, useInstance } from '@milkdown/react'
import { editorViewCtx, parserCtx, serializerCtx } from '@milkdown/kit/core'
import { NodeSelection, TextSelection, type Selection, type Transaction } from '@milkdown/kit/prose/state'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { Fragment } from '@milkdown/kit/prose/model'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import { undo as pmUndo, redo as pmRedo, closeHistory } from '@milkdown/kit/prose/history'
import { Pilcrow, Heading1, Heading2, Heading3, List, ListOrdered, ListTodo, TextQuote, ChevronsDown, Copy, Columns2, Rows2, Trash2, Undo2, StickyNote, MessageCircle, Code2, Info, Link2, FileInput, Check, ChevronRight, LayoutPanelTop, FileText } from 'lucide-react'
import { isCoarsePointer } from '../../touch'
import { joinRel, toAssetUrl, toDisplayMarkdown, toStoredMarkdown } from '@amadeus-shared/assets'
import { amadeus } from '../api'
import { getAttachmentPrefs } from '../lib/attachments'
import { useMobileBackClose } from '../lib/mobileBack'
import { touchScrollMarginPlugin } from './touchScroll'
import { useMdMarkStore } from '../store/mdMarkStore'
import { awaitTypingQuiet, installTypingGuard, isComposing } from '../store/typingGuard'
import { COMPOSE_SAVE_POLL_MS, createTypingDraftPacer, saveTickAction, typingDraftPlugin, type TypingDraftPacer } from './typingDraft'
import {
  DbLinkPicker, MilkdownInner, normalizeSerializedMd, serializeUnified, stampedFileName,
  PREFIX_TRIGGERS, SLASH_SENTINELS, blockColorFromScaffold, slashTurnFailed, getFocusedBlockApply, setFocusedBlockApply, type SlashItem, type SlashOps,
  copySelectedImage, selectedImage, SLASH_ITEMS,
} from '../blocks/markdown/MarkdownBlock'
import { BLOCK_BG_COLORS, BLOCK_TEXT_COLORS } from '../blocks/markdown/colorPaletteValues'
import { BlockMenuSearch, type MenuSearchItem } from './BlockMenuSearch'
import { emptyDb, emptyNoteView, serializeDb } from '@amadeus-shared/db/schema'
import { BLANK_SCENE_JSON, blankDrawing } from '@amadeus-shared/excalidraw/format'
import { fdDirOf, isFdDir, noteOfFd } from '../lib/fd'
import { askString } from '../components/askString'
import { resolveRenderPage } from '../lib/renderPageLink'
import { resolveFileLink, slashRel } from '../lib/vaultFiles'
import { wikiFilesEnabled } from '../lib/wikiFiles'
import { InDashboardCard } from '../plugins/databaseCore'
import { usePageStore, useScopedPageStore, flushAllScopes, remapScopePaths, cascadeFdAfterRename, claimTitleFocus, PageScopeCtx, useActivePageScope, hasPageScope, activePageScope, birthNavGuard, birthNoteFile } from '../store/pageStore'
// 模式胶囊复用 `.t2s-vaultseg`(见渲染处):样式真源是侧栏那张表。App 里 amadeusViews 已显式引过,
// 这里再引是给**独立挂载**兜底(harness / 只挂 UnifiedPage 的场景,不引就是一排裸按钮)。
import '../../styles/sidebar2.css'
import { announceUnifiedWrite, flushUnifiedPath, hasDirtyUnifiedPath, pathHit, registerUnifiedPipe, retireUnifiedPath, trackClosingSave, unifiedScopeLive } from './lifecycle'
import { AlertCircle, History } from 'lucide-react'
import { Lock as LockIcon } from 'lucide-react'
import { useNotesSpellcheck } from '../blocks/markdown/spellcheck'
import { unfoldCalloutsForInsert } from '../blocks/markdown/callout'
import type { TextWriteResult } from '@amadeus-shared/ipc'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { formatDateTime } from '../../format/time'
import { SAVE_RETRY_MS, SaveFailureText, clearDraft, createCanonicalMemo, isElectronHost, mergeMovedText, mergeUnsavedEdits, readDraft, stashDraft, toastConflictCopy, toastGoneUnsaved, toastMergedRemote, toastRenameCopy, toastRescued, toastSaveFailed, writeConflictCopy, emitAmadeusToast, type UnsavedDraft } from './writeSafety'
import { docHeadings } from './outline'
import { revealBlockAtTop } from './revealScroll'
import { createStatsReader, createStatsTicker } from './noteStats'
import { titleNavPlugins } from './titleNav'
import { createCaretMemory } from './caretMemory'
import { findTextHit, unfoldToReveal } from './revealText'
import { isLoneBlockId, trailingBlockId } from '@amadeus-shared/pdfLink'
import { editorModeOf, useUiOverlay } from '../../amadeusOverlayStore'
import { NoteCanvasBackground } from '../../views/DashboardBackground'
import { CanvasSegPortal, canvasModesSpec } from './CanvasModeSeg'
import { nestedPanelPlacement, rectAnchor, useViewModes } from '@lcl/engine'
import { claimCanvasToggle, releaseCanvasToggle } from './canvasToggleCommand'
import { track } from '../../achievements/store'
import { AmadeusPropertiesPanel, PropsDraftFlushContext } from '../../amadeusProperties'
import { NoteCover, CoverPicker, IconPicker, randomEmoji, UNTITLED_RE } from '../chrome/pageChrome'
import { OverlayPortal } from '../lib/overlayPortal'
import { OverlayAt } from '../lib/clampMenu'
import { applyTrigger, codeBlockTurnInto, liftOutOfWrappers, slashRange, type Trigger } from '../blocks/markdown/blockTriggers'
import { blockKindOf, turnBlocksInto, turnCalloutInto, turnIntoCallout, turnRangeIntoCode, type BlockKind } from './blockTurn'
import { columnRowOf, columnSplitApplies } from '../blocks/markdown/menuContext'
import { NotePicker, blockLinkOf, canMove, copyLink, moveBlocksTo } from './blockLinks'
import { planTurnIntoPage, runTurnIntoPage, turnPageUndoPlugin } from './turnIntoPage'
import { restoreBacklinks, retargetBacklinks } from './turnPageLinks'
import { withFoldedSections } from './foldCarry'
import { caretMarkUsable, inlineAtCaret, landOnCaretMark, markCaret, sameShape, withoutCaretMark } from './insertAt'
import { hardBreakRemark } from '../blocks/markdown/softBreak'
import { adoptOrigins } from '../blocks/markdown/verbatim'
import { createBlockLayer } from './blockLayer'
import { askDeleteRemovedAssets, refTextOf } from './assetDelete'
import { columnPlugins, createColumnsFold, parseLayoutJson, deriveLayoutJson, removeEmptyColumnTr, splitToColumn, unsplitRow, isSectionRow } from './columns'
import { createSectionToolbar, insertSection, wrapInSection, rowToSection, removeSection, canWrapInSection } from './sections'
import { SectionToolbar } from './SectionToolbar'
import { canvasPlugins, createCanvasFold, createSelectionClamp, createHistoryTimeline, createCardActiveDeco, createCardDepthDeco, parseCanvasJson, deriveCanvasJson, withElements, withTree, withMain, CARD_W, MAIN_W, type CanvasMain, type UndoTimeline } from './canvas'
import { CanvasStage, unwrapCard, blockToCard } from './canvasStage'
import { rawTree, setParent, childrenOf } from './canvasEdit'
import { caretBelowEmbed, createEmbedLayer } from './embedLayer'
import { documentAgentFence, newDocAgentSpec, serializeDocAgentSpec } from '../blocks/documentAgent/format'
import { instructionsOf, pageInstructionContext } from './pageInstructions'
import { reconcileTr, type ReconcileChange } from './reconcileDiff'
import { createAgentChanges, keepAgentChanges, markAgentChanges, nextAgentChange, revertAgentChanges, type AgentChangesState } from './agentChanges'
import { AgentChangeCapsule, AgentLiveCapsule } from './AgentChangeCapsule'
import { InlineAiPanel, type InlineAiRun } from './InlineAiPanel'
import { alignByAnchor, hostTop, registerModeCapture, scrollHostOf, textareaCaretY } from './modeRelay'
import { startBodyUploads } from './bodyUploads'
import { oneSaveAtATime } from '../../services/uploads'
import { beginPending, createPendingInsert, endPending, insertAtPending, insertInlineAtPending, type PendingWidget, toastPendingLost, toastPendingSourceMode, type PendingAnchor } from './pendingInsert'
import { aiContextOf, aiTargetOf, applyAiResult, clearAiTarget, createInlineAi, setAiTarget, translateTargetOf, type AiApply } from './inlineAi'
import { aiSpaceTriggerEnabled } from '../lib/aiSpaceTrigger'
import type { TanguInlineAction } from '../plugins/tanguSeam'
import type { ToolbarAiItem, ToolbarBarModel } from '../blocks/markdown/InlineToolbar'
import { agentEditing, claimAgentWrite, subscribeAgentWrites } from '../../stores/agentWriteLedger'
import { askTanguQuote } from './askTangu'
import { replyAnchorPos } from './replyInsert'
import type { ReplyAnchor } from './lifecycle'
import { readTangu } from '../plugins/tanguSeam'
import { usePluginStore } from '../plugins/pluginStore'
import { listSelectionActions, rememberSelectionLanguage, runSelectionAction, selectionActionKey, selectionActionPrefs, selectionActionTitle } from '../../selectionActions'
import { bindSelectionRun, unbindSelectionRun } from '../plugins/selectionRun'
import type { SelectionBarTrigger } from '@lcl/components'
import { buildSelectionBarModel, cardOptionsOf, cardServiceOf, speakKeyOf, useSelectionBarLive } from '../../components/selectionBar/barModel'
import { TtsSetupCard } from '../../components/selectionBar/TtsSetupCard'
import { resolveIcon } from '../components/icons'
import { headingFoldPlugins } from './headingFold'
import { anchorMarksPlugin } from './anchorMarks'
import { listFoldPlugins } from './listFold'
import { LinkHoverCard } from './linkCard'
import { TableAxisMenu, TableMenuSection, isTableSelected, tableCellAtPoint } from './tableMenu'
import { ColumnWidthMenu } from './ColumnWidthMenu'
import { BlockColorMenu } from './BlockColorMenu'
import { blockColorTr, calloutTokenEditable, colorTargetAtCursor, colorTargetsOf, dispatchBlockColor, onlyCallouts, setCalloutMeta } from './blockColorCommands'
import { isCalloutQuote } from '../blocks/markdown/blockColor'
import { isCalloutIcon } from '../../../../shared/amadeus/calloutToken'
import { ListNumberingMenu } from './ListNumberingMenu'
import { hrefKind, normalizeHref, noteLinkTarget } from '../blocks/markdown/linkHref'
import { ReadingSurface, type ReadingModeControl } from './ReadingSurface'
import { captureReadingPosition, prepareReadingSnapshot, readingCounterpart, readingSnapshot, restoreReadingPosition, type ReadingPosition } from './readingSnapshot'
import type { NoteReadingSnapshot } from '../plugins/noteRenderers'
import { registerReadingToggle } from './readingCommands'
import { createCenterLine } from './centerLine'
import { fromDisk, toDisk, type Eol } from './eol'
import { splitFm, composeFm, patchFm, setForeignFm, foreignFmObject, foreignFmText, setAmadeusStructure, layoutLineOf, canvasLineOf, fixStructKeys } from './fm'
import { readDocumentScroll, readNoteSurfaceMode, remapNoteViewMemory, writeDocumentScroll, writeNoteSurfaceMode } from './viewMemory'
import { createFoldMemory, foldAllToggleTr, remapFoldMemory } from './foldActions'
import { createNotionKeys, turnKeyHint, type NotionKeyHooks, type TurnKey } from './notionKeys'
import { registerMessages, translate, useI18n } from '../../i18n'
import { registerFindProvider, textareaFindProvider } from '../../findInPage'
import { pmFindProvider } from './findReplace'
import { claimMoveHandoff, hasMoveHandoff, registerMoveHandoff, type MoveHandoff, type MoveSnapshot } from './moveHandoff'
import { markNoteSwitchTiming, type NoteSwitchTiming } from './noteSwitchTiming'

registerMessages({
  'selbar.speakFailedNote': { zh: '朗读没有完成：{e}', en: 'Read aloud did not finish: {e}' },
  'unipage.toast.insertPointLost': { zh: '文件已创建，但原插入位置已失效（笔记已切换）', en: 'The file was created, but the original insertion point is gone (the note was switched).' },
  'unipage.plugin.notString': { zh: 'run() 必须返回字符串，实际是 {type}', en: 'run() must return a string, but returned {type}' },
  'unipage.plugin.tooLong': { zh: 'run() 返回内容过长', en: 'run() returned too much content' },
  'unipage.plugin.controlChars': { zh: 'run() 返回内容含控制字符', en: 'run() returned content containing control characters' },
  'unipage.plugin.failed': { zh: '「{label}」失败：{err}', en: '"{label}" failed: {err}' },
  'unipage.toast.columnTopLevelOnly': { zh: '分栏只能对顶层块使用，请先把这一块拖出当前列/列表', en: 'Columns only work on top-level blocks — move this block out of its current column or list first.' },
  'unipage.file.drawing': { zh: '白板', en: 'Whiteboard' },
  'unipage.file.noteView': { zh: '笔记视图', en: 'Note view' },
  'unipage.file.noteViewN': { zh: '笔记视图 {n}', en: 'Note view {n}' },
  'unipage.file.untitledView': { zh: '未命名视图', en: 'Untitled view' },
  'unipage.bookmark.title': { zh: '插入书签', en: 'Insert bookmark' },
  'unipage.bookmark.label': { zh: '粘贴链接地址（https:// 开头）；YouTube 链接会直接内嵌播放器。', en: 'Paste a link starting with https:// — YouTube links turn into an embedded player.' },
  'unipage.embed.title': { zh: '嵌入块引用', en: 'Embed a block reference' },
  // B-15:v4 块菜单没有「复制嵌入引用」(那是 v3 BlockHost 的项),说明改指 v4 真有的「复制标题链接 / 复制块链接」。
  'unipage.embed.label': { zh: '形如 笔记名#标题 或 笔记名#^块ID（块菜单「复制标题链接」「复制块链接」可得）；也可只填笔记名嵌整篇首块。', en: 'Looks like NoteName#Heading or NoteName#^blockId — the block menu items "Copy heading link" and "Copy block link" give you one. A note name on its own embeds the first block of that note.' },
  'unipage.embed.confirm': { zh: '嵌入', en: 'Embed' },
  'unipage.title.iconAction': { zh: '更换/移除页面图标', en: 'Change or remove the page icon' },
  'unipage.title.addIcon': { zh: '添加图标', en: 'Add icon' },
  'unipage.title.addCover': { zh: '添加封面', en: 'Add cover' },
  // 空标题的占位(未命名笔记的标题栏显示为空、露出它):中文界面曾露英文 New Page(手机走查 2026-11-19)
  'unipage.title.placeholder': { zh: '无标题', en: 'New page' },
  'unipage.toast.canvasElementsFailed': { zh: '画布改动没能保存：这篇笔记的 amadeus_canvas 行无法解析，请在源码模式检查', en: 'Canvas changes were not saved: the amadeus_canvas line in this note cannot be parsed — check it in source mode.' },
  'unipage.toast.canvasTreeFailed': { zh: '层级改动没能保存：这篇笔记的 amadeus_canvas 行无法解析，请在源码模式检查', en: 'Hierarchy changes were not saved: the amadeus_canvas line in this note cannot be parsed — check it in source mode.' },
  'unipage.toast.canvasMainFailed': { zh: '主卡改动没能保存：这篇笔记的 amadeus_canvas 行无法解析，请在源码模式检查', en: 'Main card changes were not saved: the amadeus_canvas line in this note cannot be parsed — check it in source mode.' },
  'unipage.toast.cardUnavailable': { zh: '当前块不能转换为卡片；请先移出列表或分栏', en: 'This block cannot be turned into a card — move it out of the list or columns first.' },
  'unipage.toast.cardMade': { zh: '已转换为卡片 —— 右上角切到画布模式查看', en: 'Turned into a card — switch to canvas mode at the top right to see it.' },
  'unipage.menu.turnInto': { zh: '转换为', en: 'Turn into' },
  'unipage.toast.renameDetachedFailed': { zh: '没能把笔记改名为「{name}」（可能已有同名笔记），保留了原名', en: 'Couldn’t rename the note to “{name}” (the name may be taken). The old name was kept.' },
  'unipage.menu.text': { zh: '正文', en: 'Text' },
  'unipage.menu.h1': { zh: '标题 1', en: 'Heading 1' },
  'unipage.menu.h2': { zh: '标题 2', en: 'Heading 2' },
  'unipage.menu.h3': { zh: '标题 3', en: 'Heading 3' },
  'unipage.menu.bullet': { zh: '无序列表', en: 'Bulleted list' },
  'unipage.menu.ordered': { zh: '有序列表', en: 'Numbered list' },
  'unipage.menu.task': { zh: '待办', en: 'To-do list' },
  'unipage.menu.quote': { zh: '引用', en: 'Quote' },
  'unipage.menu.fold': { zh: '折叠', en: 'Toggle' },
  'unipage.menu.callout': { zh: '标注', en: 'Callout' },
  'unipage.menu.code': { zh: '代码块', en: 'Code block' },
  'unipage.menu.card': { zh: '卡片', en: 'Card' },
  'unipage.menu.section': { zh: '版块', en: 'Section' },
  'unipage.toast.sectionTopLevelOnly': { zh: '版块只能建在正文顶层，栏里、列表里和卡片里都不行', en: 'Sections can only be added at the top level — not inside a column, list or card.' },
  'unipage.menu.toNewColumn': { zh: '移到新列', en: 'Move to new column' },
  'unipage.menu.unsplit': { zh: '取消分栏', en: 'Unsplit columns' },
  'unipage.menu.aria': { zh: '块操作', en: 'Block actions' },
  'unipage.menu.stale': { zh: '笔记在菜单打开期间变了，请重新打开块菜单', en: 'The note changed while the menu was open — open the block menu again' },
  'unipage.menu.toNewColumnMulti': { zh: '选中多块时不能移到新列，请只选一块', en: 'Select a single block to move it to a new column' },
  'unipage.menu.backToDoc': { zh: '收回文档', en: 'Return to document' },
  'unipage.menu.duplicate': { zh: '复制块', en: 'Duplicate block' },
  'unipage.menu.copyImage': { zh: '复制图片', en: 'Copy image' },
  'unipage.menu.imageCopied': { zh: '已复制图片', en: 'Image copied' },
  'unipage.menu.imageCopyFailed': { zh: '复制失败', en: 'Could not copy the image' },
  'unipage.menu.delete': { zh: '删除', en: 'Delete' },
  'unipage.lock.bar': { zh: '页面已锁定，防止误改。', en: 'This page is locked to prevent accidental edits.' },
  'unipage.lock.unlock': { zh: '解锁', en: 'Unlock' },
})

const SAVE_DEBOUNCE_MS = 800 // WsFileView 同款节奏(外部文件不抢 400ms 的 pageStore 节拍)

/** 改名重建时的「接着写」(评审 D-17):旧实例的 doc 与选区原样交给新实例,**不重做**一遍「进入正文」。
 *  标题回车的 body-enter 在旧实例里已经执行过(顶插了空段、光标落进去、可能已经打了字);新实例若再执行一次,
 *  首块非空就又顶插一个空段 —— 落盘成 `SECOND\n\nfirst`、跨重建打的字劈成两段并颠倒。 */
interface BodyCarry {
  place: 'restore'
  /** 旧实例写进新路径的正文(= 新实例读盘应得的那份)。对不上 = 期间盘上被别处改过:只按位置落光标,不接 doc。 */
  body: string
  /** 旧实例的 doc(JSON)。含没进盘的东西(回车顶插的空段序列化后读回来就没了)与重建窗口里刚打的字。 */
  doc: unknown
  anchor: number
  head: number
}
type BodyFocusReq = 'start' | 'end' | 'body-enter' | BodyCarry

/** 标题回车的聚焦请求要跨「改名 → 实例随 key 重建」存活(重建清零一切组件态,只能挂模块级)。
 *  没有它:新建笔记打完名按回车,焦点刚进正文就被改名后的重建拆掉(P12b 实测)。
 *  at:没人认领的请求 10s 后作废 —— 否则下次打开同一篇时凭空执行一次(顶插空段、抢焦点)。
 *  scope:发起改名的实例所属的 leaf(评审 G1-02 返修)。同一篇开在几个标签里时改名会让它们**全部**在新路径重挂,
 *  只按路径认领的话谁先挂上谁拿走 —— 别的标签抢走发起标签的正文与选区(后台标签甚至凭空顶插一个空段)。 */
let pendingBodyFocus: { path: string; scope: string | null; req: BodyFocusReq; at: number } | null = null
// 标题改名可能由卸载中的标签发起，也可能在文件改名后继续补写。按请求保留旧路径，直到同篇实例退休或改名失败。
const titleRenames = new Set<{ vaultRoot: string | null; path: string }>()
/** 焦点交接(C-23):实例被拆时焦点还在它里面(正文 / 标题)= 这是**键盘导航换篇**(Cmd+Alt+← / 关标签后顶上来的那篇),
 *  同一 leaf 接着挂上的实例认领它才给焦点。焦点不在它里面(点了别处 / 点走 blur 改名后按 key 重建 / 刚启动 / 重载)不交接 ——
 *  「焦点掉在 body 上」不等于「该给正文」:点走改名时焦点同样在 body(C49d:回放把焦点抢进了正文)。 */
let focusHandoff: { scope: string | null; at: number } | null = null

const NOOP_KEYS = {
  insertAfter: () => {},
  deleteEmpty: () => {},
  mergePrev: () => {},
  arrow: () => {},
  moveDir: () => {},
  selfFocus: () => {},
}

/** 存一个 OS 文件为附件 → 磁盘形态的引用 md(`![[base]]`);失败 null。
 *  正文粘贴/拖入(saveFiles)与画布落卡(CanvasStage.saveFile)共用这一份。 */
async function saveOneFile(page: string, f: File): Promise<string | null> {
  try {
    const bytes = new Uint8Array(await f.arrayBuffer())
    const { opts } = await getAttachmentPrefs()
    const { base } = await amadeus.saveAttachment(page, f.name || 'file', bytes, opts)
    return `![[${base}]]`
  } catch {
    return null
  }
}

/** 引用条落点([[笔记#标题]])的一次性提醒覆盖片。
 *
 *  ⚠️ **不能给 PM 渲染出来的节点直接加 class**:ProseMirror 的 DOMObserver 把 contenteditable 里的
 *  外来 DOM 改动当脏数据,同一拍就把节点重绘回去 —— 实测类是挂上了(MutationObserver 抓得到),
 *  但同一个元素在下一个 setTimeout(0) 里已经 isConnected:false,屏幕上一帧都没闪。
 *  所以画一片贴在预览容器或 body 上的 fixed 覆盖片(和 PDF 引语高亮同思路):不碰文档、不碰编辑器 DOM。
 *
 *  三条纪律(Codex 评审):①全局单例,连点两条只留最后一片;②端级 zoom 下 rect 是视口 px 而写进
 *  style 的长度会再乘一次 zoom,必须反补偿(老坑);③fixed 跟不了滚动 —— 用户一滚就撤,比错位地
 *  飘在无关正文上强。滚动监听要晚 300ms 再挂:reveal 自己那次 scrollIntoView 的 scroll 事件下一帧
 *  才到,立刻挂等于自己把自己撤了。
 */
let citeTip: { el: HTMLElement; timer: number; arm: number; off: () => void } | null = null
function dropCiteTip(): void {
  if (!citeTip) return
  clearTimeout(citeTip.timer)
  clearTimeout(citeTip.arm)
  citeTip.off()
  citeTip.el.remove()
  citeTip = null
}
function flashCiteTip(r: DOMRect, target: Element | null): void {
  dropCiteTip()
  if (r.width < 1 || r.height < 1) return
  const el = document.createElement('div')
  el.className = 'am-citeflash'
  el.style.cssText = 'position:fixed;pointer-events:none;z-index:60;left:0;top:0'
  // Keep the flash above its own editor and remove it when the preview changes entry.
  const layer = target?.closest('.lcl-preview-body') ?? document.body
  layer.appendChild(el)
  const z = (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
  el.style.left = `${(r.left - 4) / z}px`
  el.style.top = `${(r.top - 2) / z}px`
  el.style.width = `${(r.width + 8) / z}px`
  el.style.height = `${(r.height + 4) / z}px`
  const off = (): void => {
    window.removeEventListener('scroll', dropCiteTip, true)
    window.removeEventListener('wheel', dropCiteTip, true)
  }
  const arm = window.setTimeout(() => {
    window.addEventListener('scroll', dropCiteTip, true)
    window.addEventListener('wheel', dropCiteTip, true)
  }, 300)
  citeTip = { el, timer: window.setTimeout(dropCiteTip, 1400), arm, off }
}

/** 外部回灌 → 同实例最小差异事务:顶层块级对齐 + 块内字符级多段替换,选区 / 折叠随 mapping 保住;
 *  不进撤销栈(K-05)。算法与理由见 reconcileDiff.ts(评审 D-08)。
 *  恢复草稿(restoreDraft)也走 applyBody:同样不可撤销 —— 它是「装载一份内容」,被盖掉的那版已另存冲突副本。 */
function applyMinimalDiff(view: EditorView, next: ProseNode, agent = false, history = false): void {
  // agent = 这次外部改动是 Tangu 写的(G3-03):顺带交出每一处改动(新区间 + 旧片段),打标给 agentChanges 画出来。
  const changes: ReconcileChange[] = []
  const tr = reconcileTr(view.state, next, agent ? changes : undefined)
  if (!tr) return
  // history = 这是**用户自己**在源码模式里的改动(C-06 回可视时交给隐藏着的编辑器):一步可撤,不按外部回灌处理。
  if (history) tr.setMeta('addToHistory', true)
  view.dispatch(agent ? markAgentChanges(tr, view.state.doc, changes) : tr)
}

/** 保存/回灌管线的可变心脏(ref 持有,渲染无关)。 */
interface Pipe {
  fm: string
  body: string
  lastSaved: string
  /** 该文件在磁盘上的行尾(D-19,见 ./eol):内存一律 LF,只在 readTextFile / writeTextFile 边界换。 */
  eol: Eol
  pending: boolean
  timer: ReturnType<typeof setTimeout> | null
  /** 进行中的回灌**层数**(不是布尔):押后回灌期间冻结防抖保存。两次回灌重叠时(外部改动 + 同窗实例写盘通知),
   *  布尔量会被先结束的那次清掉,后一次还在等静默时保存就解冻了 —— 正是「押后回灌必须冻结 save」要挡的那条。 */
  reconcileBusy: number
  /** 待保全的盘上版本(D-03 / G1-01):即将被本地版本覆盖的外部内容。写盘前必须先落成冲突副本,副本没保住就不写。
   *  单槽:只有「此刻盘上、我要盖掉的那一版」归本实例保全(更早的版本是被外部写者自己盖掉的)。 */
  unpreserved: string | null
  /** 已保全过的内容指纹:同一版本不出第二份冲突副本。 */
  preserved: Set<string>
  /** 写盘失败中(D-04):页面挂「未保存」条、按 SAVE_RETRY_MS 退避重试、恢复信号(online/可见/聚焦)补写。成功一次即清。 */
  failed: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
  retryN: number
  /** 本实例最近一次存进本机的草稿内容(D-04)。写成功时凭它删草稿:成功写下的是此刻的全文,是那份草稿的超集;
   *  按「此刻写的内容」比对会漏删 —— 失败后又打了字,存着的那份旧草稿就成了下次打开时的假提示。
   *  例外:写的**不是**此刻的全文(在途那发 ack 前本地又变了,例如撤回后卸载冲洗存的草稿)→ 草稿比盘上新,留着。 */
  stashed: UnsavedDraft | null
  /** Physical rename committed in another window, full path remap still pending. */
  draftPath?: string
  /** 正在跑的写盘轮数(writeNow 的 run 从 compose 到收尾;计数不是布尔,与 reconcileBusy 同理)。
   *  非零 = lastSaved 马上会被这一轮改掉(ack 后 = 它写的那份 / CAS 拒写后 = 盘上现文):此刻拿本地和 lastSaved
   *  比出的「没有待写」不作数 —— 用户在 ack 前撤回到旧基线再切走,同步判定就会把撤回丢掉(返修 R1)。 */
  writing: number
  dead: boolean
  /** 改名/删除/移动后本实例退休:任何后续写盘都会把旧路径的文件写回来(复活幽灵文件),一律禁止。 */
  retired: boolean
  /** 挪动 IPC 在途(lifecycle.holdUnifiedPath)的**层数**:非零就不写盘,改动留在手里,放手时交接(见 handOver)。
   *  计数不是布尔(Codex 复核 P1):同一篇在慢挪动途中又被拖一次,后一次失败放手不许把前一次的按住清掉。 */
  held?: number
  /** Own the final live source until the destination editor claims it. */
  moveHandoff?: MoveHandoff
  /** 写的时候发现文件已经没了(CAS 回 current:null,Codex 复核 inst P0-2)而退休时,已另存进副本的那份全文;null = 没发生过。
   *  删除通知到之前用户还可能接着打字 —— 退休 / 卸载时比对它,多出来的再另存一份,不许静默丢。 */
  gone?: string | null
  /** 本实例是否**真渲染过**分栏行:layout 剥除(解散语义)只许在此后发生 —— layout 形状合法
   *  但因缺锚/错位没折叠成功时,首次编辑绝不能顺手把结构键抹掉(Codex 终审 P0)。 */
  sawRows: boolean
  /** 画布卡片的**归属集合**:本实例负责得起的卡锚 = 本次 parse 折出来的 ∪ 本实例建出来的。
   *  磁盘上的 cards 只要有一枚不在这里面,派生就整行逐字保留。四条毁数据理由见
   *  `canvas.ts` 的 `deriveCanvasJson` 顶注。**每次 parse 前必须清零**(不是终身锁存)。 */
  ownedCards: Set<string>
  /** 写盘串行链(Codex P0):并发 writeNow 一律排队,且**执行时**才 compose——
   *  旧内容的大写入绝不可能后完成盖掉新状态。 */
  chain: Promise<void>
  /** 本次打开期间写成功过:离开时据此刷新一次 `@` 标记投影。 */
  wrote?: boolean
  /** 只读实例(公开分享页):writeNow / 生命周期 flush 在此短路。挂在 pipe 上而不是闭包读 prop ——
   *  writeFailures.test 把 writeNow 与 flush 两段源码切出来单独求值,闭包里的自由标识符会让它炸。 */
  readOnly: boolean
  /** 本实例的草稿槽位(= 所属 leaf,见 writeSafety 的 draftKey;评审 G1-02 返修)。同样挂在 pipe 上(理由同 readOnly)。 */
  slot: string | null
  /** 同篇另一个实例替两边写的 fm 补丁(unifiedPatchFm 的 follow,G1-02 返修),多次 follow 累积。isPristine 只豁免
   *  **这部分**:基线 fm 打上它恰好等于 pipe.fm → fm 这一半不算本实例的改动(否则本实例卸载冲洗 / CAS 让位时会拿
   *  「旧正文 + 新 fm」抢着写,盖掉写者的字)。本实例自己的 fm 改动不在里面,照旧算改动(Codex 复核 P0:早先记成
   *  「补丁后的整份 fm」,把本实例没落盘的 fm 修改一并豁免了,回灌随即用盘上版本整份换掉,既不保存也不留副本)。
   *  回灌采纳盘上版本、本实例写成功后清掉。 */
  peerPatch: Record<string, unknown> | null
  /** lastSaved **已不是**编辑器内容的祖先(2026-11-14,Codex 复核 P1):本地胜把它挪到了编辑器从没含过的盘上版本,
   *  或恢复的草稿基于别的版本。这时拿它当三方合并的基线 = 把那版的改动当成本地删掉的、悄悄撤销,所以一律不合
   *  (见 mergeIntoEditor)。跨写失败 / 重试一直记着,只在写成功、采纳盘上版本、合并成功时清掉。 */
  foreignBase?: boolean
  /** 合并刚把别处的改动装进编辑器(不进撤销栈的事务,Milkdown 的监听器不认它):排在 200ms 防抖里的那个回调手里
   *  还是合并**之前**最后一击时的 doc。下一次 onChange 改取编辑器此刻的 doc(见 onEditorChange,Codex 复核 P0)。 */
  listenerStale?: boolean
}

/** insertMd 的附加项。quiet = 助手回答插回(评审 G3-08,经 lifecycle.unifiedInsertReply):**不抢焦点**(用户此刻在聊天框里)、
 *  单独一步撤销(closeHistory:连点两次是两步)、落点亮到阅读位置并闪一下(PM 的 scrollIntoView 要求 DOM 选区已在编辑器里,
 *  见 revealScroll 顶注)。after = 「问 Tangu」带回来的出处(replyInsert.ts 找被引用块);caretless = 正文从没被聚焦过 ——
 *  那时的选区只是文首缺省值,'cursor' 退成文末。 */
interface InsertMdOpts {
  caretBack?: number
  quiet?: boolean
  after?: ReplyAnchor | null
  caretless?: boolean
  /** 插件 insertMarkdownAt 的 cursorMarker:光标落在标记处、标记不落盘(见 insertAt.ts)。 */
  marker?: string
  /** 单独一步撤销(closeHistory):插件 insertMarkdownAt 的插入不和此前的打字并成一步。 */
  ownStep?: boolean
}
type InsertMdWhere = 'caret' | 'cursor' | 'start' | 'end'

interface HostApi {
  /** 外部回灌正文(stored md)→ 同实例最小差异事务;编辑器未挂载返回 false。
   *  agent = 改动出自 Tangu(G3-03):只有回灌路径会传,恢复草稿那条绝不传(那不是「Tangu 修改」)。 */
  applyBody: (stored: string, agent?: boolean, history?: boolean) => boolean
  /** 当前 doc 立即序列化为 stored md(编辑器未挂载 = null)。flush 路径必用:listener 的
   *  markdownUpdated 有 200ms 防抖,pipe.body 可能落后最后几击(Codex A4:快打字后立刻
   *  改名/关页,不强制序列化就丢字)。 */
  serializeNow: () => string | null
  /** stored md 经本编辑器 parse → 序列化一遍的结果(= 打开它、什么都不改时编辑器会写出的样子)。
   *  判「本实例有没有用户自己的改动」用(G1-01 的 isPristine);编辑器未挂载 = null。 */
  canonical: (stored: string) => string | null
  /** OS 拖入/上传按钮的文件:存附件 + 光标处插 `![[base]]`(经 lifecycle.insertFilesForPath 递入)。 */
  insertFiles: (files: File[]) => void
  /** 插一段 markdown(插件块表面的 v4 写口;经 lifecycle.unifiedInsertMarkdown 递入)。编辑器未挂载 = false。 */
  insertMarkdown: (md: string, where: 'cursor' | 'start' | 'end', opts?: InsertMdOpts) => boolean
  /** 同一条插入,外加 'caret' 档与 cursorMarker,并说出没插进去的原因(插件 insertMarkdownAt;经 lifecycle.unifiedInsertMarkdownAt 递入)。 */
  insertMarkdownAt: (md: string, where: InsertMdWhere, marker?: string) => 'ok' | 'empty' | 'no-editor'
  /** markdown → 块内容(画布粘贴/拖入用)。解析不出东西 = null。 */
  parseMd: (md: string) => Fragment | null
  /** 块内容 → markdown(parseMd 的反向;画布跨实例复制卡用)。编辑器未挂载 = null。
   *  给的是**显示形**(asset 协议 URL 原样),对面 parseMd 的 toDisplayMarkdown 会原样放行 ——
   *  换成 stored 形的话页相对路径会按目标笔记重解析,跨文件夹粘贴的图片当场断链。 */
  serializeMd: (content: Fragment) => string | null
  /** 块内容 → **落盘形** markdown(与 serializeNow 同一条落盘链:serializeUnified + toStoredMarkdown,附件引用是页相对路径
   *  而不是 asset 协议 URL)。给要离开本编辑器、按文件读的产物用(画布导出 JSON Canvas,V-19)。序列化抛 = null。 */
  serializeStored: (content: Fragment) => string | null
  focusStart: () => void
  focusEnd: () => void
  /** 尾部空白区点击(AFFiNE 语义):末行有内容 → 追加一个普通空段并落光标;已是空段 → 直接落。
   *  末块是卡片时空段追加在**卡尾**(v4 卡片区必须收尾,顶层追加会被 normalizer 吸回同一位置)。 */
  focusTail: () => void
  /** 移动端「+」块面板选中的条目 → 本实例的 applySlash(v3 的对位是 MarkdownBlock 逐块登记)。 */
  applySlashItem: (it: SlashItem) => void
  /** 模式胶囊按下时保留 PM 焦点；切面只在用户当时真的正在编辑时才做光标接力。 */
  hasFocus: () => boolean
  /** 画布 → 文档：DOM 恢复为流式排版后，把原 PM 选区滚回视野并继续编辑。 */
  revealSelection: () => void
  /** 源码 ↔ 可视接力(C-06):文档开头到 pos 这一段序列化成 stored md(= 源码里光标之前的正文;行内标记可能多出几个字符)。 */
  serializePrefix: (pos: number) => string | null
  /** 源码 ↔ 可视接力(C-06):一段正文前缀按本编辑器解析后末尾落在哪(结构与全文一致时就是源码光标的对应点)。 */
  posAfterPrefix: (md: string) => number | null
}

function UnifiedEditorHost({ path, pageDir, body, onChange, onFinalFlush, skipFinalFlush, hidden, deferSlashRestore, apiRef, probe, extraPlugins, focusPlace, onFocused, onCard, readOnly = false, onAskTangu, aiMenu, onAiPrompt, switchTiming }: {
  path: string
  pageDir: string
  body: string
  onChange: (storedMd: string) => void
  /** 卸载(切源码/换 key 重建/关页)时的终末快照:markdownUpdated 有 200ms 防抖且销毁即 cancel,
   *  不在拆编辑器前拉平,最近击键就消失(Codex 终审 P0)。 */
  onFinalFlush: (storedMd: string) => void
  /** 回灌触发的重建要跳过终末快照(旧 doc 会盖掉刚回灌进 pipe 的新内容)。 */
  skipFinalFlush: () => boolean
  /** 编辑器此刻被藏着(源码模式,C-06):textarea 才是真源,异步回来的结果不许写进隐藏的 doc(Codex 复核 inst P1-3)。 */
  hidden?: () => boolean
  /** hidden 时失败 / 取消的 slash 项:先记下,回到可编辑状态再放回原文字。 */
  deferSlashRestore: (restore: () => boolean) => void
  apiRef: { current: HostApi | null }
  probe?: Record<string, unknown>
  extraPlugins?: MilkdownPlugin[]
  /** 走 MilkdownInner 的 v3 聚焦通道(等 loading 完才消费):hostApi.focusStart 在编辑器
   *  初始化窗口/重建期间是静默 no-op,聚焦请求一律走这条。'body-enter' = 标题回车档(见 registry)。 */
  focusPlace: 'start' | 'end' | 'body-enter' | null
  onFocused: () => void
  /** `/card`：消费 slash 查询后，把当前顶层块交给 Canvas 卡片事务。 */
  onCard: (view: EditorView) => void
  /** 只读:PM `editable=false`、不挂键盘/粘贴/slash/工具栏(MilkdownInner 同一道门)。 */
  readOnly?: boolean
  /** 选区工具栏「问 Tangu」(G3-04);缺 = 宿主没有侧栏对话,不出按钮。 */
  onAskTangu?: (view: EditorView) => void
  /** 选区工具栏「AI ▾」(G3-07);缺 = 宿主做不了正文 AI。 */
  aiMenu?: { items: ToolbarAiItem[]; translate?: boolean; more?: (from: number, to: number) => ToolbarAiItem[]; onPick: (id: string, view: EditorView) => void
    bar?: (from: number, to: number, close: () => void) => ToolbarBarModel }
  /** `/ai`(G3-07):消费掉 '/ai' 之后在光标处开 AI 面板。 */
  onAiPrompt?: (view: EditorView) => void
  /** UnifiedPage 的本地切换计时，不参与编辑器行为。 */
  switchTiming?: NoteSwitchTiming
}): ReactElement {
  const [, getInstance] = useInstance()
  const store = useScopedPageStore()
  // 传了它,MilkdownInner 的选中文字浮动工具栏与 slash 菜单才开(v3 同一道门)。
  const slashOps = useRef<SlashOps | null>(null)
  const [dbPick, setDbPick] = useState(false) // slash「链接数据库」唤起的已有 .db 选择器
  const finalFlushRef = useRef({ onFinalFlush, skipFinalFlush })
  finalFlushRef.current = { onFinalFlush, skipFinalFlush }
  const onCardRef = useRef(onCard)
  onCardRef.current = onCard
  const onAiPromptRef = useRef(onAiPrompt)
  onAiPromptRef.current = onAiPrompt
  useEffect(() => {
    apiRef.current = {
      applySlashItem: (it) => applySlashRef.current(it),
      applyBody: (stored, agent, history) => {
        let ok = false
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const doc = ctx.get(parserCtx)(toDisplayMarkdown(stored, pageDir))
          if (!doc) return
          applyMinimalDiff(view, doc as ProseNode, agent, history)
          adoptOrigins(view.state.doc, doc as ProseNode) // D-18:保留下来的块改记到新盘上文本的来源
          ok = true
          if (probe) probe.reconciled = ((probe.reconciled as number) ?? 0) + 1
        })
        return ok
      },
      serializeNow: () => {
        let out: string | null = null
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          // 必须与监听器同一条落盘链(Codex 终审 P0:绕过=把 \[\[ 持久化成死链;D-18:逐字回填也在这条链上)。
          out = toStoredMarkdown(serializeUnified(ctx, view.state.doc), pageDir)
        })
        return out
      },
      canonical: (stored) => {
        let out: string | null = null
        getInstance()?.action((ctx) => {
          const doc = ctx.get(parserCtx)(toDisplayMarkdown(stored, pageDir))
          if (!doc) return
          out = toStoredMarkdown(serializeUnified(ctx, doc as ProseNode), pageDir) // 与落盘同口径(见 serializeUnified 注)
        })
        return out
      },
      insertFiles: (files) => {
        void saveFiles(files)
      },
      insertMarkdown: (md, where, opts) => insertMd(md, where, opts),
      insertMarkdownAt: (md, where, marker) => insertMdAt(md, where, { marker, ownStep: true }),
      parseMd: (md) => {
        let out: Fragment | null = null
        getInstance()?.action((ctx) => {
          const parsed = ctx.get(parserCtx)(toDisplayMarkdown(md, pageDir)) as ProseNode | undefined
          out = parsed?.childCount ? parsed.content : null
        })
        return out
      },
      serializeMd: (content) => {
        let out: string | null = null
        // ⚠️ 必须吞异常:序列化器碰上没有 toMarkdown handler 的节点会**抛**(columns.ts 顶注:
        //    amadeusColumnRow 折进序列化树必炸)。本方法的调用方之一是画布的 cut —— 让它抛出去
        //    的话 preventDefault 与「删掉被剪的卡」两步一起没执行,剪切当场变成什么都没发生。
        //    交回 null,调用方自己兜底(舞台退回 textBetween)。
        try {
          getInstance()?.action((ctx) => {
            const view = ctx.get(editorViewCtx)
            const doc = view.state.schema.topNodeType.createAndFill(undefined, content)
            if (doc) out = normalizeSerializedMd(ctx.get(serializerCtx)(doc))
          })
        } catch {
          return null
        }
        return out
      },
      serializeStored: (content) => {
        let out: string | null = null
        try { // 吞异常的理由同 serializeMd(分栏行等节点进序列化树会抛)
          getInstance()?.action((ctx) => {
            const doc = ctx.get(editorViewCtx).state.schema.topNodeType.createAndFill(undefined, content)
            if (doc) out = toStoredMarkdown(serializeUnified(ctx, doc), pageDir)
          })
        } catch {
          return null
        }
        return out
      },
      focusStart: () => {
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)))
          view.focus()
        })
      },
      focusEnd: () => {
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
          view.focus()
        })
      },
      focusTail: () => {
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const { doc, schema } = view.state
          const para = schema.nodes.paragraph
          const emptyPara = (n: ProseNode | null): boolean => !!n && n.type === para && n.content.size === 0
          const last = doc.lastChild
          let tr = view.state.tr
          // 末块有内容(含「末块是卡」—— 闭合锚 2026-08-19 之后卡后顶层正文完全合法,AFFiNE 同款
          // 卡外新行)→ 顶层追加普通空段;已是空段 → 不重复加,直接落光标。
          if (!emptyPara(last)) tr = tr.insert(doc.content.size, para.create())
          view.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView())
          view.focus()
        })
      },
      hasFocus: () => {
        let focused = false
        getInstance()?.action((ctx) => { focused = ctx.get(editorViewCtx).hasFocus() })
        return focused
      },
      revealSelection: () => {
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          view.dispatch(view.state.tr.scrollIntoView())
          view.focus()
        })
      },
      serializePrefix: (pos) => {
        let out: string | null = null
        try {
          getInstance()?.action((ctx) => {
            const view = ctx.get(editorViewCtx)
            out = toStoredMarkdown(serializeUnified(ctx, view.state.doc.cut(0, Math.min(pos, view.state.doc.content.size))), pageDir)
          })
        } catch {
          return null // 截在分栏 / 卡片中间时序列化器可能抛(见 serializeMd 注):交回 null,调用方退回锚文本
        }
        return out
      },
      posAfterPrefix: (md) => {
        let out: number | null = null
        try {
          getInstance()?.action((ctx) => {
            const doc = ctx.get(parserCtx)(toDisplayMarkdown(md, pageDir)) as ProseNode | undefined
            if (doc) out = TextSelection.atEnd(doc).head
          })
        } catch {
          return null
        }
        return out
      },
    }
    return () => {
      // 终末快照(见 onFinalFlush 注):子效应清理先于 MilkdownProvider 销毁,实例此刻还活着。
      if (!finalFlushRef.current.skipFinalFlush()) {
        const md = apiRef.current?.serializeNow() ?? null
        if (md != null) finalFlushRef.current.onFinalFlush(md)
      }
      apiRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getInstance, pageDir])

  const saveImage = async (file: File): Promise<string | null> => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const { opts } = await getAttachmentPrefs()
      const { pageRel } = await amadeus.saveAttachment(path, file.name || 'pasted.png', bytes, opts)
      return toAssetUrl(joinRel(pageDir, pageRel), true)
    } catch {
      return null
    }
  }

  /** 正文里的上传(粘贴 / 拖入的文件、粘贴的图片、斜杠「图片」):一批一个**不落盘**的占位钉在光标处,传完按原顺序插到那里
   *  (bodyUploads.ts;此前是一行真正文「上传中 xxx」,会被自动保存进 .md)。
   *  asImage:粘贴图片那一路 —— 插图片节点,与此前 saveImage 同一落盘形;其余 `![[base]]` 嵌入(嵌入层渲染成文件卡 / PDF / 图)。 */
  const uploadIntoBody = (files: File[], asImage = false): void => {
    if (!files.length) return
    startBodyUploads({
      files,
      pin: (w) => pinPending(files[0].name, true, w),
      save: async (f, onProgress) => {
        const bytes = new Uint8Array(await f.arrayBuffer())
        const { opts } = await getAttachmentPrefs()
        const r = await oneSaveAtATime(() => amadeus.saveAttachment(path, f.name || (asImage ? 'pasted.png' : 'file'), bytes, opts, onProgress))
        return asImage ? `![](${toAssetUrl(joinRel(pageDir, r.pageRel), true)})` : `![[${r.base}]]`
      },
      finish: (md, a) => {
        if (!md) { dropPending(a); return }
        // 粘贴图片:插在锚那一行的那个位置(行内,与此前 replaceSelectionWith 同形);那里放不下行内节点才按块插
        let placed = false
        if (asImage && a && !a.cancelled() && !hidden?.()) {
          getInstance()?.action((ctx) => {
            const doc = ctx.get(parserCtx)(toDisplayMarkdown(md, pageDir)) as ProseNode | undefined
            const img = doc?.firstChild?.firstChild
            if (img?.type.name === 'image') placed = insertInlineAtPending(ctx.get(editorViewCtx), a.id, img)
          })
        }
        if (!placed) insertAsync(md, a)
      },
    })
  }
  const saveFiles = async (files: File[]): Promise<void> => uploadIntoBody(files)

  /** 把一段 markdown 插进当前文档。返回是否真落地(编辑器没挂载 / 解析成空 = false)。
   *  - `'cursor'`(缺省,用户动作走这档):光标所在容器中的块为空 → 原地替换;否则插到它之后。
   *    容器 = doc、分栏 cell 或引用/callout；插入留在最近的容器里。列表项里插 = 插在整份列表之后。
   *  - `'start'`/`'end'`(插件写口走这两档):doc 的最前/最后。**不动选区、不抢焦点** —— 调用方是
   *    插件按钮/浮层,用户此刻的光标可能正在别处,PM 会把选区随事务映射过去。
   *  卡片文档也安全:插的是普通顶层节点,`canvasIntegrityGuard` 那道 filterTransaction 只拒
   *  「卡不在 doc 顶层」,不拒卡前后的正文(闭合锚 2026-08-19 之后卡外顶层正文完全合法)。
   *  v3 走的是 store 的 onChange/onInsertAfter(块世界);统一实例没有块 id,一切都是本 doc 的事务。
   *  插件 insertMarkdownAt 另加两样(insertAt.ts):`'caret'` = 解析成单个段落时把行内内容插在光标处(否则同 'cursor');
   *  opts.marker = 光标落在标记处,标记与占位字在同一事务里删掉(一步撤销、不落盘)。返回 'ok' / 'empty'(解析成空)/ 'no-editor'。 */
  const insertMdAt = (md: string, where: InsertMdWhere = 'cursor', opts?: InsertMdOpts): 'ok' | 'empty' | 'no-editor' => {
    let done = false
    let empty = false as boolean
    let retry = null as string | null
    const asked = where
    const mk = markCaret(md, opts?.marker)
    if (mk.marked && !mk.plain.trim()) return 'empty' // 只有一个标记:没东西可插
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const parse = (text: string): ProseNode | undefined => ctx.get(parserCtx)(toDisplayMarkdown(text, pageDir)) as ProseNode | undefined
      let marked = mk.marked
      let parsed = parse(mk.md)
      // 占位字没落进正文文字(进了链接地址之类),或它改了结构(顶在行首把 `# 标题` 挤成段落 —— 与去掉标记的原文序列化对不上)
      // → 落不了光标:改用去掉标记的原文,光标照旧落在插入内容末尾。
      if (marked) {
        const plain = parse(mk.plain)
        let same = false
        try {
          same = !!parsed && !!plain && caretMarkUsable(parsed) && sameShape(serializeUnified(ctx, withoutCaretMark(parsed)), serializeUnified(ctx, plain))
        } catch { /* 序列化不了 = 判不了,按不一样处理 */ }
        if (!same) {
          parsed = plain
          marked = false
        }
      }
      if (!parsed?.childCount) {
        empty = true
        return
      }
      const content = parsed.content
      const quiet = !!opts?.quiet
      const own = (tr: Transaction): Transaction => (opts?.ownStep ? closeHistory(tr) : tr)
      /** 派发前收尾(cursorMarker):删占位字、光标落那里。落不了 → 整笔不派发,改插去掉标记的原文(占位字绝不写盘)。 */
      const settle = (tr: Transaction): boolean => {
        if (!marked || landOnCaretMark(tr)) return true
        retry = mk.plain
        return false
      }
      if (where === 'caret') {
        const inl = quiet ? null : inlineAtCaret(view.state, content)
        if (inl) {
          if (!settle(inl.tr)) return
          view.dispatch(own(inl.tr).scrollIntoView())
          view.focus()
          done = true
          return
        }
        where = 'cursor' // 不是单个段落 / 光标处放不下:同 'cursor'
      }
      const anchorAt = quiet ? replyAnchorPos(view.state.doc, opts?.after) : null
      if (quiet && anchorAt == null && opts?.caretless) where = 'end'
      if (where !== 'cursor' || anchorAt != null) {
        const at = anchorAt ?? (where === 'start' ? 0 : view.state.doc.content.size)
        const tr = view.state.tr.insert(at, content)
        if (!settle(tr)) return
        if (quiet) dispatchQuiet(view, tr, at)
        else if (marked) {
          // 插件点名了光标位:落过去并聚焦(不带标记的 start / end 照旧不动选区、不抢焦点)
          view.dispatch(own(tr).scrollIntoView())
          view.focus()
        } else view.dispatch(own(tr))
        done = true
        return
      }
      const { $from } = view.state.selection
      let d = $from.depth
      while (d >= 1 && !['doc', 'amadeusColumnCell', 'blockquote'].includes($from.node(d - 1).type.name)) d--
      if (d < 1) return
      /** 落点 = 插入内容的末尾(v3 的 requestSelfFocus('end') 同位),**向前**找文字位(R-17:向后找会在
       *  「后面还有块」时落进下一块 —— /code 插完光标跑到下面那段里)。caretBack = 再往回退几格(/math 落在 `$$ | $$`)。 */
      const land = (tr: Transaction, end: number): void => {
        const at = TextSelection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size)), -1)
        const back = opts?.caretBack ?? 0
        tr.setSelection(back && at.$from.parentOffset >= back ? TextSelection.create(tr.doc, at.from - back) : at)
      }
      // 列表项 / 引用(callout)里的**空行**(B-07):就在这一行原地换成要插的块。此前一律按「整个顶层块空不空」判,
      // 容器永远非空 → 插到整只列表 / 引用之后,原处留下 `-`、`- [ ] <br />`、`>` 空项残渣,callout 里的代码块跑到外面。
      // 引用 / callout 收任何块:原地替换,留在容器里;列表项的首子只能是段落 → 容不下时只脱出**列表**(不脱引用),再替换。
      // 非空行插到所在容器内的块之后(列表中间插代码块不劈列表)。
      if ($from.depth > d && $from.parent.isTextblock && $from.parent.content.size === 0) {
        const tr = view.state.tr
        const fits = (at: number): boolean => {
          const $p = tr.doc.resolve(at)
          const i = $p.index(-1)
          return $p.parent.isTextblock && $p.parent.content.size === 0 && $p.node(-1).canReplace(i, i + 1, content)
        }
        let at = $from.pos
        if (!fits(at)) {
          for (let k = tr.doc.resolve(at).depth; k > 0; k--) {
            if (tr.doc.resolve(at).node(k).type.name !== 'list_item') continue
            at = liftOutOfWrappers(tr, at, ['list_item'])
            break
          }
        }
        if (fits(at)) {
          const $p = tr.doc.resolve(at)
          const from = $p.before()
          tr.replaceWith(from, $p.after(), content)
          unfoldCalloutsForInsert(tr, from, from + content.size)
          land(tr, from + content.size)
          if (!settle(tr)) return
          if (quiet) dispatchQuiet(view, tr, from)
          else {
            view.dispatch(own(tr).scrollIntoView())
            view.focus()
          }
          done = true
          return
        }
      }
      const from = $from.before(d)
      const to = $from.after(d)
      const blank = $from.node(d).textContent.trim() === ''
      const tr = blank ? view.state.tr.replaceWith(from, to, content) : view.state.tr.insert(to, content)
      unfoldCalloutsForInsert(tr, blank ? from : to, (blank ? from : to) + content.size)
      // quiet 也挪选区(不聚焦):连着插几条回答时一条接一条往下排,而不是每条都插回同一块之后、倒着排。
      land(tr, (blank ? from : to) + content.size)
      if (!settle(tr)) return
      if (quiet) dispatchQuiet(view, tr, blank ? from : to)
      else {
        view.dispatch(own(tr).scrollIntoView())
        view.focus()
      }
      done = true
    })
    if (retry != null) return insertMdAt(retry, asked, { ...opts, marker: undefined })
    return done ? 'ok' : empty ? 'empty' : 'no-editor'
  }
  const insertMd = (md: string, where: 'cursor' | 'start' | 'end' = 'cursor', opts?: InsertMdOpts): boolean => insertMdAt(md, where, opts) === 'ok'
  /** quiet 插入(G3-08)的落定:独立一步撤销、不聚焦;落点藏在会话折叠里先展开,不在视野里才滚,闪一下。 */
  const dispatchQuiet = (view: EditorView, tr: Transaction, at: number): void => {
    view.dispatch(closeHistory(tr))
    unfoldToReveal(view, Math.min(at + 1, view.state.doc.content.size))
    const el = view.nodeDOM(at)
    if (!(el instanceof HTMLElement)) return
    const r = el.getBoundingClientRect()
    if (r.top < 0 || r.top > window.innerHeight - 40) revealBlockAtTop(el)
    flashCiteTip(el.getBoundingClientRect(), el)
  }

  /** 异步 slash 项的锚(见 pendingInsert.ts):'/query' 消费掉之后**当场**在光标处钉住,结果回来插到那里 ——
   *  不插在完成那一刻的光标处、不抢别的输入框的焦点、不在唤起处留空段。编辑器已拆 = null。
   *  visible=false:只记位置不画占位(弹对话框问地址的那几项,对话框开着时画「进行中」是噪音)。 */
  const pinPending = (label: string, visible = true, widget?: PendingWidget, afterCancel?: () => void): PendingAnchor | null => {
    let a: PendingAnchor | null = null
    getInstance()?.action((ctx) => { a = beginPending(ctx.get(editorViewCtx), label, visible, widget, afterCancel) })
    return a
  }
  const dropPending = (a: PendingAnchor | null): void => {
    if (a) getInstance()?.action((ctx) => endPending(ctx.get(editorViewCtx), a.id))
  }
  /** 异步 slash 项的落点。await 期间用户可能已切走(实例退休/换页):v3 靠 blockId 三道闸,统一实例先看编辑器还在不在
   *  (实例与路径同生共死,pipe.retired 会拆掉它),再看锚还在不在(那一行被删了 / 点了取消)。
   *  fileMade:文件已经建好了(多维表 / 画板 / 子页面 / 图片)—— 落点没了要说清「文件在,只是没插进来」。 */
  const insertAsync = (md: string, a: PendingAnchor | null, fileMade = true): void => {
    if (a?.cancelled()) return
    if (hidden?.()) {
      // 结果回来时用户在源码模式(Codex 复核 inst P1-3):编辑器藏着,textarea 才是真源 —— 写进隐藏的 doc 要么随回可视被
      // 源码那份盖掉(静默丢),要么回可视时凭空多一段。不插,撤锚,说一声(文件类的文件已建好,只是没插引用)。
      dropPending(a)
      toastPendingSourceMode(a?.label ?? '')
      return
    }
    const lost = (): void => {
      if (fileMade || !a) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.insertPointLost') } }))
      else toastPendingLost(a.label)
    }
    if (!apiRef.current || !a) {
      lost()
      return
    }
    let placed = false
    getInstance()?.action((ctx) => {
      const parsed = ctx.get(parserCtx)(toDisplayMarkdown(md, pageDir)) as ProseNode | undefined
      placed = insertAtPending(ctx.get(editorViewCtx), a.id, parsed?.childCount ? parsed.content : null)
    })
    if (!placed) lost()
  }

  /** 新建 .fd 子文件(数据库/画板/笔记视图)→ 插 `![[base]]` 嵌入块。三处只差文件名与内容;锚由调用方在消费 '/query' 时钉好。 */
  /** 返回是否真建成了(调用方据此记成就之类;失败已静默撤锚)。 */
  const createFdFile = async (name: string, bytes: Uint8Array, a: PendingAnchor | null, stripMd = false): Promise<boolean> => {
    try {
      const { base } = await amadeus.saveAttachment(path, name, bytes, { mode: 'vault', folder: fdDirOf(path) })
      insertAsync(`![[${stripMd ? base.replace(/\.md$/i, '') : base}]]`, a) // Obsidian 惯例:嵌入链接省掉 .md
      void store.getState().syncFdChildren(path)
      return true
    } catch {
      dropPending(a) // 保存失败静默跳过(v3 同款),锚撤掉
      return false
    }
  }

  /** 移动端双列块面板的落点(真身)。登记/撤销由**宿主 UnifiedPage** 管(见那边的 stableApply):
   *  登记必须跟着焦点走,而焦点信号在宿主的 `.unified-body` 上。这里只负责把 applySlash
   *  经 HostApi 交出去,并保持 ref 型身份 —— apiRef 是挂载期一次性组装的,直接放 applySlash
   *  会把闭包钉死在首帧。 */
  const restoreConsumedSlash = (restore: () => boolean): void => {
    if (hidden?.()) {
      deferSlashRestore(restore)
      return
    }
    restore()
  }
  const applySlashRef = useRef<(it: SlashItem) => void>(() => {})

  /** slash 选中项 → 统一实例的落地(v3 MarkdownBlock.applySlash 的对位实现)。
   *  前缀型(文本/标题/列表/待办/引用/折叠)走编辑器内单事务转换,不新建块;其余先消费 '/query',
   *  再按类型插入。「模板」把本篇 path 交给宿主的选择器,由它插回来。 */
  const applySlash = (item: SlashItem): void => {
    const ops = slashOps.current
    if (!ops) return // fail closed:实例刚重挂/已销毁时不执行,免得删不掉的 '/query' 留成残渣
    const prefix = item.run ? undefined : PREFIX_TRIGGERS[item.scaffold]
    if (prefix) {
      if (!ops.transform(prefix)) slashTurnFailed(item.label)
      return
    }
    const S = SLASH_SENTINELS
    // 方案 2026-11-15 ⑤:写一个 `@`,让编辑器自己的 @ 面板接着弹(日期 / 「不设日期」= @todo)。前面紧贴着字就先补个空格,
    // 否则 `字@` 不满足 @ 的触发条件(AT_BLOCKED_BEFORE),面板不出、标记也不认。
    const typeAt = (): void => {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const { $from } = view.state.selection
        const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
        view.dispatch(view.state.tr.insertText(before && !/\s$/.test(before) ? ' @' : '@').scrollIntoView())
        view.focus()
      })
    }
    if (item.scaffold === S.taskList) {
      // 先转成方框行(单事务,和「待办」同一条路),再写 @
      if (!ops.transform(PREFIX_TRIGGERS['- [ ] '])) { slashTurnFailed(item.label); return }
      typeAt()
      return
    }
    // 整块颜色(Notion 对齐 A1):光标所在的块上色;标注 / 表格 / 代码里没有目标 → 一句提示。
    // 删 `/查询` 与上色同一个事务、一个撤销步;只删查询本身,不连带前面原有的空格(行中上色,Codex 评审 #1)。
    const color = blockColorFromScaffold(item.scaffold)
    if (color) {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const target = colorTargetAtCursor(view.state)
        const { $from, empty } = view.state.selection
        // 行尾的 `字 /红色`:连空格一起删(同别的命令);后面还有字:留着空格,不让前后两个词粘在一起
        const r = empty ? slashRange($from, { keepSpace: $from.parentOffset < $from.parent.content.size }) : null
        const base = closeHistory(view.state.tr)
        if (r) base.delete(r.from, r.to)
        // 标注只有底色(元数据位,A5):在标注标题行打 /红色(字色)= 做不成,同样给一句提示
        const calloutFg = !!target && isCalloutQuote(target.node) && !('bg' in color)
        if (!target || calloutFg) slashTurnFailed(item.label)
        dispatchBlockColor(view, (target && !calloutFg && blockColorTr(view.state, [target], color, base)) || base)
        view.focus()
      })
      return
    }
    const consumed = ops.consume() // 还带受保护的恢复操作,异步插件失败或取消时恢复原 slash
    if (item.scaffold === S.event) {
      typeAt()
      return
    }
    if (item.scaffold === S.template) {
      // 模板库住在宿主壳里(vault 的 templates/),编辑器不认识它 —— 照 v3 的老规矩发事件,
      // 由 amadeusOverlays 的 TemplatePicker 接。**必须带上本篇 path**:v4 没有块 id,选择器
      // 回插时要的是「往哪篇写」,而选择器开着的这段时间面板还可能被切走。
      window.dispatchEvent(new CustomEvent('amadeus:template-picker', { detail: { v4Path: path } }))
      return
    }
    if (item.scaffold === S.card) {
      getInstance()?.action((ctx) => onCardRef.current(ctx.get(editorViewCtx)))
      return
    }
    if (item.scaffold === S.instructions || item.scaffold === S.agentTask || item.scaffold === S.prompt) {
      const kind = item.scaffold === S.instructions ? 'instructions' : item.scaffold === S.agentTask ? 'task' : 'prompt'
      insertMd(documentAgentFence(kind, kind === 'instructions' ? '' : serializeDocAgentSpec(newDocAgentSpec())))
      return
    }
    if (item.scaffold === S.ai) {
      // `/ai`(G3-07):'/ai' 已被 consume 掉,光标留在原处 → 宿主在这里开 AI 面板(先问一句指令,留空 = 续写)。
      getInstance()?.action((ctx) => onAiPromptRef.current?.(ctx.get(editorViewCtx)))
      return
    }
    if (item.run) {
      // 插件注册的「先干活再插入」项。插件是 new Function 装载的第三方 JS,返回值一律当外部输入校验
      // (与 v3 同一套闸:非字符串会毒化文档,NUL/控制字符会污染笔记文件)。
      const a = pinPending(item.label, true, undefined, () => restoreConsumedSlash(consumed.restore)) // 「进行中…」占位
      void (async () => {
        try {
          const md = await item.run!({ pagePath: path, folder: fdDirOf(path) })
          if (md === '' || md == null) {
            dropPending(a)
            restoreConsumedSlash(consumed.restore)
            return
          }
          if (typeof md !== 'string') throw new Error(translate('unipage.plugin.notString', { type: typeof md }))
          if (md.length > 8192) throw new Error(translate('unipage.plugin.tooLong'))
          // 控制字符逐码点判(放行 \t \n):正则字面量写法会把真控制字节带进源文件。
          if (Array.from(md).some((c) => c.charCodeAt(0) < 32 && c !== String.fromCharCode(9) && c !== String.fromCharCode(10))) {
            throw new Error(translate('unipage.plugin.controlChars'))
          }
          insertAsync(md, a, false)
          void store.getState().syncFdChildren(path)
        } catch (e) {
          dropPending(a)
          restoreConsumedSlash(consumed.restore)
          if (a?.cancelled()) return // 用户已取消:结果与失败一并不提
          console.error('[plugin] slash item failed', e)
          window.dispatchEvent(new CustomEvent('amadeus:toast', {
            detail: { text: translate('unipage.plugin.failed', { label: item.label, err: e instanceof Error ? e.message : String(e) }), error: true },
          }))
        }
      })()
      return
    }
    if (item.scaffold === S.image) {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.onchange = () => {
        const f = input.files?.[0]
        if (!f) return
        // 对话框是模态的,选好文件这一刻光标还在唤起处:此刻钉锚(选文件对话框取消时不留占位)。
        // 与拖入同形态 `![[base]]`(嵌入层渲染成图片块);上传中是本地预览 + 环,失败给重试 / 移除。
        uploadIntoBody([f])
      }
      input.click()
      return
    }
    if (item.scaffold === S.column) {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const { $from } = view.state.selection
        if ($from.depth !== 1) {
          // 已在列内/列表里:分栏只做顶级(与 ⠿ 菜单同规)。'/query' 此刻已被 consume 删掉 ——
          // 什么都不说等于「打了字、字没了、也没分栏」,必须给一句。
          window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.columnTopLevelOnly') } }))
          return
        }
        splitToColumn(view, $from.before(1), $from.after(1), $from.node(1))
        view.focus()
      })
      return
    }
    if (item.scaffold === S.section) {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        // 版块只在顶层(与「分栏」同规);'/query' 已被 consume 删掉,不说一句就是「字没了、也没建」
        if (!insertSection(view)) {
          window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.sectionTopLevelOnly') } }))
          return
        }
        view.focus()
      })
      return
    }
    if (item.scaffold === S.page) {
      // 新建子页面(Notion /page):落本笔记的 .fd 子文件夹,插入 [[链接]] 随后打开。
      const a = pinPending(item.label)
      void (async () => {
        try {
          const st = store.getState()
          const stay = birthNavGuard() // 出生可能先问插件、等很久:等完用户已去了别处就不跳(链接照插)
          const newPath = await st.createChildNote(path, translate('amadeus.default.note'))
          insertAsync(`[[${newPath.split('/').pop()!.replace(/\.md$/i, '')}]]`, a)
          if (stay()) void st.loadPage(newPath) // 本实例随之退休,onFinalFlush 把刚插的链接一并落盘
        } catch {
          dropPending(a) // 创建失败静默跳过
        }
      })()
      return
    }
    if (item.scaffold === S.database) {
      const dbName = translate('amadeus.default.database')
      // 斜杠菜单「多维表」也算建了一个数据库(笔记树右键那条在 amadeusViews);写盘失败不算
      void createFdFile(`${dbName}.db`, new TextEncoder().encode(serializeDb(emptyDb(dbName))), pinPending(item.label)).then((ok) => { if (ok) track('base.create') })
      return
    }
    if (item.scaffold === S.drawing) {
      // Obsidian Excalidraw 插件同款 .excalidraw.md(同一个库两边可互开);时间戳命名照抄它。
      void createFdFile(`${stampedFileName(translate('unipage.file.drawing'))}.excalidraw.md`, new TextEncoder().encode(blankDrawing(BLANK_SCENE_JSON)), pinPending(item.label), true)
      return
    }
    if (item.scaffold === S.noteview) {
      // 「笔记视图」(Bases 式,行即笔记):行文件夹与 .db 视图定义都落 .fd 子文件夹。
      const a = pinPending(item.label)
      void (async () => {
        const fdDir = fdDirOf(path)
        let folderRel: string | null = null
        for (let i = 1; i <= 20 && folderRel === null; i++) {
          try {
            folderRel = await amadeus.createFolder(fdDir, i === 1 ? translate('unipage.file.noteView') : translate('unipage.file.noteViewN', { n: i }))
          } catch { /* 撞名,试下一个 */ }
        }
        if (folderRel === null) {
          dropPending(a)
          return
        }
        const viewName = translate('unipage.file.untitledView')
        await createFdFile(`${viewName}.db`, new TextEncoder().encode(serializeDb(emptyNoteView(viewName, folderRel))), a)
      })()
      return
    }
    if (item.scaffold === S.linkdb) {
      setDbPick(true)
      return
    }
    if (item.scaffold === S.bookmark) {
      // 整块 = 一行裸 URL → 嵌入层渲染为书签卡(og 元数据/YouTube 播放器);md 零私有语法。
      const a = pinPending(item.label, false)
      void askString(translate('unipage.bookmark.title'), '', { label: translate('unipage.bookmark.label') }).then((raw) => {
        const url = raw?.trim()
        if (url && /^https?:\/\/\S+$/i.test(url)) insertAsync(url, a, false)
        else dropPending(a)
      })
      return
    }
    if (item.scaffold === S.embed) {
      // 跨笔记块嵌入:剪贴板里有块菜单复制的 `![[笔记#块]]` 就预填。
      const a = pinPending(item.label, false)
      void (async () => {
        let prefill = ''
        try {
          const m = /!?\[\[([^\]\n]+)\]\]/.exec(await navigator.clipboard.readText()) // 块菜单复制的是 `[[笔记#…]]`
          if (m) prefill = m[1].trim()
        } catch { /* clipboard unavailable */ }
        const raw = await askString(translate('unipage.embed.title'), prefill, {
          label: translate('unipage.embed.label'),
          confirmLabel: translate('unipage.embed.confirm'),
        })
        const target = raw?.trim().replace(/^!?\[\[/, '').replace(/\]\]$/, '').trim()
        if (target) insertAsync(`![[${target}]]`, a, false)
        else dropPending(a)
      })()
      return
    }
    // 整块型(代码/表格/分隔线/公式/[[/按钮):scaffold 本身就是要插的 markdown。
    // 公式骨架 `$$  $$`:光标落在两对 `$$` 之间(R-17),而不是行尾 —— 否则插完还得往回挪三格才能开写。
    const ok = insertMd(item.scaffold, 'cursor', item.key === 'math' ? { caretBack: 3 } : undefined)
    // 目录块的源码是藏着的:光标别留在里面(接着打字会写进源码 / 并进下一个标题),落到它下面的空行。
    if (ok && item.key === 'toc') getInstance()?.action((ctx) => caretBelowEmbed(ctx.get(editorViewCtx)))
  }
  applySlashRef.current = applySlash // 交出去的是恒等身份 stableApply,真身逐渲染刷新

  return (
    <>
      <MilkdownInner
        initial={toDisplayMarkdown(body, pageDir)}
        onChange={(displayMd) => onChange(toStoredMarkdown(displayMd, pageDir))}
        keys={NOOP_KEYS}
        saveImage={saveImage}
        saveFiles={saveFiles}
        uploadImage={(f: File) => uploadIntoBody([f], true)}
        // 没带修饰键的点击 / 「打开光标处链接」:文件类目标开在旁边那半屏(openWikiLink 的 split;笔记目标不认它,照旧就地)。
        onOpenWiki={(name, o) => void store.getState().openWikiLink(name, path, o ?? { legacySplit: true })}
        getPageNames={() => store.getState().pages}
        slashOpsRef={slashOps}
        onSlashPick={applySlash}
        getFiles={() => (wikiFilesEnabled() ? store.getState().files : [])}
        isWikiResolved={(n) =>
          !!resolveRenderPage(n, store.getState().pages, path) || !!resolveFileLink(n, store.getState().files, path)}
        wikiIcon={(n) => {
          const p = resolveRenderPage(n, store.getState().pages, path)
          return p ? store.getState().icons[p] : undefined
        }}
        focusPlace={focusPlace}
        onFocused={onFocused}
        unified
        attachmentPagePath={path}
        extraPlugins={extraPlugins}
        readOnly={readOnly}
        switchTiming={switchTiming}
        onAskTangu={onAskTangu}
        aiMenu={aiMenu}
      />
      {dbPick && (
        <OverlayPortal><DbLinkPicker
          onClose={() => setDbPick(false)}
          onPick={(inner) => {
            setDbPick(false)
            if (hidden?.()) toastPendingSourceMode(translate('mdblock.slash.linkdb'))
            else insertMd(`![[${inner}]]`)
          }}
        /></OverlayPortal>
      )}
    </>
  )
}

/** 标题框按内容撑高(rows=1 起步)。 */
function growTitle(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/** 光标是否在 textarea 的**最后一个视觉行**(折行后按行算)。等宽镜像里量「光标后那个字」与文末标记的行顶 ——
 *  量光标后的字而不是在光标处插标记:软折行边界上的光标(↓ 落到第二行行首)画在下一行,插在边界的标记却会留在上一行尾。 */
function caretOnLastLine(ta: HTMLTextAreaElement): boolean {
  const pos = ta.selectionEnd
  if (pos >= ta.value.length) return true
  const cs = getComputedStyle(ta)
  const m = document.createElement('div')
  for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform', 'textIndent', 'tabSize', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'boxSizing', 'wordBreak', 'overflowWrap'] as const) m.style[k] = cs[k]
  Object.assign(m.style, { position: 'absolute', visibility: 'hidden', left: '-99999px', top: '0', width: `${ta.offsetWidth}px`, whiteSpace: 'pre-wrap', borderStyle: 'solid', borderColor: 'transparent' })
  const at = document.createElement('span')
  const end = document.createElement('span')
  const next = String.fromCodePoint(ta.value.codePointAt(pos) ?? 32)
  at.textContent = next
  end.textContent = '\u200b'
  m.append(ta.value.slice(0, pos), at, ta.value.slice(pos + next.length), end)
  document.body.appendChild(m)
  const last = at.offsetTop >= end.offsetTop
  m.remove()
  return last
}

/** 行内标题 + emoji 图标 + 添加图标/封面动作(与 v3 NoteTitle 同 DOM/同 CSS,数据走 fm 管线)。 */
function UnifiedTitle({ path, icon, cover, onSetIcon, onSetCover, onRename, onDetachedRename, onEnterBody, focusSignal, compact = false, readOnly = false }: {
  compact?: boolean
  path: string
  icon: string | null
  cover: string | null
  /** 只读(公开分享页):标题是静态文本,没有图标/封面动作,也不改名。 */
  readOnly?: boolean
  onSetIcon: (em: string | null) => void
  onSetCover: (cover: string) => void
  /** 返回改名是否成功:失败(撞名/非法名)时输入框还原旧名,不留「显示新名实为旧名」的假象。 */
  /** focusKind = 触发本次 commit 的按键档(回车/方向键),点走 blur 恒 null —— 逐次绑定逐次消费,
   *  不用时间窗推断(Codex 深夜 F2:5 秒窗会把「回车后 5 秒内点走改名」误判成回车改名,凭空插首行抢焦点)。 */
  onRename: (next: string, focusKind: 'enter' | 'move' | null) => Promise<boolean>
  /** 框还聚焦着就被卸载(键盘导航换篇 / 关标签,C-02):React 不给已脱离的节点派 onBlur,没提交的标题交给父级
   *  按「脱离」语义改名(不改指标签、不交接正文焦点)。只在确有未提交的改动时调。 */
  onDetachedRename: (next: string) => void
  /** 'enter' = 回车确定标题(首块非空段则顶插空白首行);'move' = 方向键滑入正文(只落光标不插行)。 */
  onEnterBody: (kind: 'enter' | 'move') => void
  /** 聚焦标题(光标落到末尾)的请求计数:新建流挂载即聚焦(认领 pageStore 的一次性请求)、正文首行按 ↑ / ← 回标题(K-24)
   *  各加一;0 = 没有请求。计数而不是布尔:同一实例里可以反复触发。 */
  focusSignal: number
}): ReactElement {
  const { t } = useI18n()
  const spell = useNotesSpellcheck() // 标题与正文同一个拼写检查开关(G4-07)
  const current = (path.split('/').pop() ?? path).replace(/\.md$/i, '')
  const shown = UNTITLED_RE.test(current) ? '' : current
  const [val, setVal] = useState(shown)
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null)
  const [coverPick, setCoverPick] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  /** 未提交的标题草稿(同步镜像,C-02):打字即记,失焦提交 / Esc 放弃 / 换路径时清。卸载时还在 = 没来得及提交。 */
  const draft = useRef<string | null>(null)
  const detachedRef = useRef(onDetachedRename)
  detachedRef.current = onDetachedRename
  useEffect(() => { setVal(shown); draft.current = null }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  // 卸载冲洗放在 layout cleanup:节点脱离之前、父级的卸载落盘(passive cleanup)之前执行(属性草稿 C-02 同一时机)。
  useLayoutEffect(() => () => {
    const d = draft.current
    draft.current = null
    if (d != null) detachedRef.current(d)
  }, [])
  // 长标题折行(评审 C-12):单行 input 把十几个字以上的标题直接截掉(手机上更甚)。textarea rows=1 按内容撑高;
  // 宽度变了(窗口 / 分屏 / 侧栏)重排后行数会变,跟着再撑一次。
  useLayoutEffect(() => { growTitle(ref.current) }, [val])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let w = el.clientWidth
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; growTitle(el) } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    if (!focusSignal) return
    const el = ref.current
    if (el) {
      el.focus()
      const n = el.value.length
      el.setSelectionRange(n, n)
    }
  }, [focusSignal])
  // 本次 blur 由哪个键触发(commit 时一次性消费):回车/方向键在 keydown 里设,点走 blur 恒 null。
  const blurKind = useRef<'enter' | 'move' | null>(null)
  /** Esc 放弃:keydown 里同步 blur,失焦提交拿到的还是这一轮渲染的 val(setVal(shown) 还没生效)—— 旧版因此 Esc 反倒
   *  把打的字改名了。用同步标记告诉 commit「这次是放弃」。 */
  const escaping = useRef(false)
  const commit = (): void => {
    const kind = blurKind.current
    blurKind.current = null
    draft.current = null
    if (escaping.current) {
      escaping.current = false
      setVal(shown)
      return
    }
    const next = val.trim()
    if (next && next !== current) void onRename(next, kind).then((ok) => { if (!ok) setVal(shown) })
    else setVal(shown)
  }
  if (readOnly) {
    // 同一套 DOM 类名(.amx-title-wrap / .amx-title-bigicon / .amx-title-input)保证观感与编辑态逐字同源;
    // 只是把 input 换成静态标题、按钮换成 span。未命名笔记直接显示文件名,不显示「New Page」占位。
    return (
      <div className="amx-title-wrap amx-title-ro">
        {icon && <span className="amx-title-bigicon" aria-hidden>{icon}</span>}
        <div className="amx-title-row">
          <h1 className="amx-title-input amx-title-static">{shown || current}</h1>
        </div>
      </div>
    )
  }
  return (
    <div className="amx-title-wrap">
      {!compact && icon && (
        <button
          className="amx-title-bigicon"
          title={t('unipage.title.iconAction')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setPick({ x: r.left, y: r.bottom + 6 })
          }}
        >
          {icon}
        </button>
      )}
      {!compact && (!icon || !cover) && (
        <div className="amx-title-actions">
          {!icon && <button onClick={() => onSetIcon(randomEmoji())}><PageSmileIcon size={14} strokeWidth={1.7} aria-hidden="true" />{t('unipage.title.addIcon')}</button>}
          {!cover && (
            <button onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setCoverPick({ x: r.right, y: r.bottom + 6 }) }}><CoverImageIcon size={14} strokeWidth={1.7} aria-hidden="true" />{t('unipage.title.addCover')}</button>
          )}
        </div>
      )}
      <div className="amx-title-row">
        <textarea
          ref={ref}
          className="amx-title-input"
          rows={1}
          spellCheck={spell}
          value={val}
          placeholder={t('unipage.title.placeholder')}
          // 标题是文件名:没有换行这回事。粘贴进来的换行折成空格(回车本身在下面拦掉,不会走到这里)。
          onChange={(e) => { const v = e.target.value.replace(/[\r\n]+/g, ' '); draft.current = v; setVal(v) }}
          onBlur={commit}
          onKeyDown={(e) => {
            // 输入法组合中一律放行(AFFiNE doc-title 同款守卫):中文用拼音打标题、按 Enter 选词,
            // 没有这道闸就会当场跳进正文、候选词也丢了。正文侧由 PM 自己挡(inOrNearComposition),
            // 标题是原生输入框,得自己挡。keyCode 229 兜「compositionend 先于 keydown」的时序。
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            const el = e.currentTarget
            // Tab 吞掉:与 blockLayer tabKeymap 的「编辑器内按 Tab 绝不把焦点放走」同口径 ——
            // 标题栏此前漏了这条,一按 Tab 焦点就跑到侧栏/工具条上去了。
            if (e.key === 'Tab') { e.preventDefault(); return }
            const collapsed = el.selectionStart === el.selectionEnd
            const atEnd = collapsed && el.selectionEnd === el.value.length
            const bare = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey
            // 回车(任何修饰)= 确定标题进正文,textarea 里绝不换行;→ 在末尾、↓ 在**最后一个视觉行**(折行后按行判,
            // 不是按「在不在末尾」)= 滑进正文。
            const down = e.key === 'ArrowDown' && bare && collapsed && caretOnLastLine(el)
            if (e.key === 'Enter' || (e.key === 'ArrowRight' && bare && atEnd) || down) {
              e.preventDefault()
              blurKind.current = e.key === 'Enter' ? 'enter' : 'move'
              el.blur() // blur → commit(改名);统一实例正文恒存在,先后顺序无 v3 的首块竞态
              onEnterBody(e.key === 'Enter' ? 'enter' : 'move')
            }
            if (e.key === 'Escape') { draft.current = null; escaping.current = true; setVal(shown); el.blur() }
          }}
        />
      </div>
      {pick && (
        <IconPicker
          x={pick.x}
          y={pick.y}
          current={icon}
          onPick={(em) => { onSetIcon(em); setPick(null) }}
          onClose={() => setPick(null)}
        />
      )}
      {coverPick && (
        <CoverPicker page={path} x={coverPick.x} y={coverPick.y} onApply={(c) => onSetCover(c)} onClose={() => setCoverPick(null)} />
      )}
    </div>
  )
}

/** 本实例的撤销 / 重做入口(宿主的非键盘按钮用,如移动端胶囊;返回是否真退/进了一步)。 */
export interface UnifiedHistory {
  undo: () => boolean
  redo: () => boolean
  /** 缩进 / 提升一档(= Tab / Shift-Tab)。挂在同一只句柄上,是因为宿主的移动端胶囊只握这一只(G2-06)。 */
  indent?: (dir: 1 | -1) => boolean
}

/** Let the old editor finish its cleanup before reading the live move handoff.
 * This also covers input during the destination file read / React replacement.
 */
/** 画布满铺时主卡顶上的主标题(整页标题那层不渲染,主卡于是无题)。只是 CSS ::before 的文字,不进正文、不写盘。
 *  ponytail: 只显示不可点改名;要在画布里改名再换成 widget decoration。 */
function mainCardTitle(path: string): string | null {
  const name = (path.split('/').pop() ?? path).replace(/\.md$/i, '')
  return UNTITLED_RE.test(name) ? null : name // 未命名不显示(顶栏已有「New Page」那套占位)
}

export function UnifiedPage(props: Parameters<typeof UnifiedPageInner>[0]): ReactElement | null {
  const root = useScopedPageStore().getState().vaultRoot
  const scope = useContext(PageScopeCtx)
  const [needsHandoff] = useState(() => !props.readOnly && hasMoveHandoff(root, scope, props.path))
  const [prepared, setPrepared] = useState<{ initial: string; diskRaw: string; inheritedMove: boolean; moveCaret?: MoveSnapshot['caret'] } | null>(null)
  const preparedRef = useRef<typeof prepared>(null)
  useLayoutEffect(() => {
    if (!needsHandoff || prepared) return
    if (preparedRef.current) { setPrepared(preparedRef.current); return }
    const diskRaw = props.diskRaw ?? props.initial
    const claimed = claimMoveHandoff(root, scope, props.path, fromDisk(diskRaw).text)
    const next = { initial: claimed?.text ?? props.initial, diskRaw,
      inheritedMove: claimed?.text != null && claimed.text !== fromDisk(diskRaw).text,
      moveCaret: claimed?.snapshot.caret }
    preparedRef.current = next
    setPrepared(next)
  }, [needsHandoff, prepared, props, root, scope])
  if (needsHandoff && !prepared) return null
  return <UnifiedPageInner {...props} {...prepared} />
}

function UnifiedPageInner({ path, initial, diskRaw, probe, onRenamed, onCanvasMode, historyRef, filesRef, mdRef, onUnlock, onExitCenterLine, initialReading = false, onReadingMode, onReadingChange, compact = false, readOnly = false, hardBreaks = false, inheritedMove = false, moveCaret, switchTiming }: {
  /** Present only while this note has opted into centering the typing line. */
  onExitCenterLine?: () => void
  initialReading?: boolean
  onReadingMode?: (control: ReadingModeControl | null) => void
  onReadingChange?: (reading: boolean) => void
  inheritedMove?: boolean
  moveCaret?: MoveSnapshot['caret']
  switchTiming?: NoteSwitchTiming
  /** Mini Panel keeps a small editable title and body, without page decoration or metadata. */
  compact?: boolean
  path: string
  /** router 已读到的源文(打开即升场景是升级后的 v4 源)。 */
  initial: string
  /** 磁盘上的原始字节(打开即升场景 ≠ initial):回灌基线必须用它 —— 否则挂载补读会把
   *  盘上旧 v3 原文当外部更新灌回编辑器,升级当场被冲掉(Codex 终审)。缺省 = initial。 */
  diskRaw?: string
  probe?: Record<string, unknown>
  /** 行内改名成功 → 通知宿主换 leaf 参数(路径变了,本实例随 key 重建)。 */
  onRenamed?: (newPath: string) => void
  /** 画布模式的状态出口。桌面走 CanvasSegPortal 投进顶栏插槽,移动端整条顶栏不渲染 → 没插槽,
   *  改由宿主(NoteView)把它放进底栏胶囊的「⋯」。交给**父组件**而不是全局槽:结构上就是同一篇
   *  笔记,旧写法「uiOverlay 单槽 + 路径比对」栽过的那三条歧路(见 CanvasModeSeg 顶注)一条都不沾。 */
  onCanvasMode?: (s: { on: boolean; toggle: () => void; exportCanvas?: () => void } | null) => void
  /** 撤销 / 重做的出口(G2-05)。v4 不进 pageStore,宿主按 activePage 门控的 `myPs().undo()` 在这里是死键;
   *  宿主(NoteView)给本 leaf 自己的 ref,不按路径全局查找。卸载时清空。 */
  historyRef?: { current: UnifiedHistory | null }
  /** 本 leaf 自己的文件写口(评审 G1-02):宿主的 OS 拖入 / 上传按钮直接递给**这个**实例(存附件 + 光标处插 `![[base]]`),
   *  不按路径全局查找 —— 同篇双开时按路径找到的是另一个标签:指示线画在这边,文件却插进那边、随即被这边的写入盖掉。
   *  返回 false = 本实例不接(只读 / 已退休)。卸载时清空。 */
  filesRef?: { current: ((files: File[]) => boolean) | null }
  /** 本 leaf 自己的 markdown 写口(评审 G4-05:侧栏树行拖入 `[[链接]]`),口径同 filesRef:插在光标所在顶层块之后
   *  (空块原地替换;拖入时 blockLayer 已把光标送到落点横线处)。返回 false = 本实例不接。卸载时清空。 */
  mdRef?: { current: ((md: string) => boolean) | null }
  /** 锁定页面(评审 C-07,拍板 #15):宿主按本机记忆把自己的笔记锁成只读时给;只读下显示「已锁定」条与解锁键。
   *  分享页 / 收件箱这类天生只读的宿主不给 —— 那里没有「解锁」可言。锁定态由宿主放进本组件的 key(pipe.readOnly
   *  只在首次渲染写入,换锁定态必须重挂)。 */
  onUnlock?: () => void
  /** 只读实例(公开分享页 /share/<token>,2026-09-07):同一套渲染(块/分栏/卡片/画布/嵌入/chrome),
   *  但**一个字节都不写**:PM editable=false,writeNow/schedule/setFm/改名/生命周期 flush 全部短路,
   *  舞台只能平移缩放,标题/封面/属性只展示。桥那头(shareBridge)的写方法本就拒绝 —— 这里是第一道闸,
   *  桥是第二道;两道缺一不可(桥拒了会 toast「保存失败」,用户以为自己在编辑)。 */
  readOnly?: boolean
  /** 单个 `\n` 当换行渲染(收件箱的信按聊天口径)。2026-10-29 起笔记本身也按 Obsidian 把软换行显示成换行
   *  (inlineBr.ts),这个开关已冗余;**别**拿它去给笔记用 —— 它把 isInline 拍成 false,可写页保存会落成 `\` 换行。 */
  hardBreaks?: boolean
}): ReactElement {
  const pageDir = path.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
  const scoped = useScopedPageStore()
  const vaultRoot = scoped.getState().vaultRoot
  /** 所属 leaf(不在面板里 = null):同篇多开时的实例身份 —— 草稿槽位、改名聚焦的认领、openNote 落点都认它(G1-02)。 */
  const scope = useContext(PageScopeCtx)
  const inDashboard = useContext(InDashboardCard) !== null
  const activeScope = useActivePageScope()
  // 源码模式按 leaf 记(`</>`,评审 C-08:分屏另一侧不再被动切走、重建);不在面板里的实例跟随活动面板。
  // 只读实例(分享页 / 收件箱消息 / 库外预览)一律钉在所见即所得 —— 源码 textarea 可编辑但
  // 什么也不会落盘,切走即丢,等于假编辑(Codex 09-11 P1)。
  const modeKey = scope ?? activeScope
  const leafMode = useUiOverlay((s) => editorModeOf(s, modeKey))
  const mode = readOnly ? 'wysiwyg' : leafMode
  const { t } = useI18n()
  const [reading, setReading] = useState(false)
  const [readingBusy, setReadingBusy] = useState(false)
  const [readingDoc, setReadingDoc] = useState<NoteReadingSnapshot | null>(null)
  const readingRef = useRef(false)
  const readingRoot = useRef<HTMLDivElement | null>(null)
  const readingPosition = useRef<ReadingPosition | null>(null)
  const readingRequest = useRef(0)
  const readingVersion = useRef(0)
  const readingChange = useRef(onReadingChange)
  readingChange.current = onReadingChange
  const readingToggle = useRef<() => void>(() => {})
  // 源码模式与可视模式同一个拼写检查开关(G4-07:此前源码恒关、可视恒开,两种模式口径相反)。
  const spellcheck = useNotesSpellcheck()

  const [retirement] = useState(() => new AbortController())
  const pipeRef = useRef<Pipe | null>(null)
  if (!pipeRef.current) {
    // D-19:纯 CRLF 的笔记进门归一成 LF、记下行尾,写盘时还原(见 ./eol;打开即升场景行尾以 diskRaw 为准)。
    const disk = fromDisk(diskRaw ?? initial)
    const { fmText, body } = splitFm(diskRaw == null ? disk.text : fromDisk(initial).text)
    pipeRef.current = { fm: fmText, body, lastSaved: disk.text, eol: disk.eol, pending: inheritedMove, timer: null, reconcileBusy: 0, unpreserved: null, preserved: new Set(), failed: false, retryTimer: null, retryN: 0, stashed: null, writing: 0, dead: false,
      // 退休不可逆，移动、删除和写入时发现文件消失都要同步撤销退出登记。
      get retired() { return retirement.signal.aborted },
      set retired(value: boolean) { if (value) retirement.abort() },
      sawRows: false, ownedCards: new Set(), chain: Promise.resolve(), readOnly, slot: windowDraftSlot(scope), peerPatch: null }
  }
  const pipe = pipeRef.current
  /** 最近一次被用户用到的时刻(评审 G1-02):焦点 / 指针进入本实例、或所属 leaf 成为活动面板时记一笔。
   *  lifecycle 按它给同路径实例排序 —— 按路径的操作(插模板 / 大纲 / 跳转 / 树行拖入 / fm 补丁)落到最近用过的那个。 */
  const lastActive = useRef(0)
  /** 「切换文档 / 画布」命令(V-20)的落点:与 lastActive 同一个时机认领(最近用过的那一篇)。恒等身份,真身在下面随渲染刷新。 */
  const canvasToggleImpl = useRef<(() => void) | null>(null)
  const canvasToggleCmd = useRef((): void => { canvasToggleImpl.current?.() }).current
  const touchActive = (): void => { lastActive.current = performance.now(); claimCanvasToggle(canvasToggleCmd) }
  /** 正文拿过焦点没有(G3-08):没拿过时编辑器的选区只是文首缺省值 —— 回答插回按文末算,不插到第一段后面。 */
  const bodyUsed = useRef(false)
  useEffect(() => {
    // 切标签只激活 leaf、未必把焦点给编辑器(命令面板插模板就是这个形态):活动面板本身也算「正在用」。
    if (scope != null && scope === activeScope) touchActive()
  }, [scope, activeScope])
  // 属性面板里还没失焦的草稿(C-02):落盘冲洗(卸载 / beforeunload / 换库 / 退出握手)先把它们提交进 pipe.fm。
  const [propDrafts] = useState(() => new Set<() => void>())
  const flushPropDrafts = (): void => { for (const f of [...propDrafts]) f() }
  const [fmVer, setFmVer] = useState(0) // fm 变更驱动 chrome 重渲(pipe 本身是 ref)
  const [editorKey, setEditorKey] = useState(0) // 源码 → 可视切回时重建编辑器(正文可能被改)

  // 插件启停 / 重载(评审 G1-06):编辑器**原地重配**(见 editorExtensions.pluginEditorExtensions),不重挂、不重 parse ——
  // 焦点、撤销栈、选区、防抖窗里的字、画布卡的归属集合全都原样留着。此前注册表代次进了 MilkdownProvider 的 key:
  // 整棵子树按渲染期的 pipe.body 重挂,旧实例的防抖窗(~200ms)里的字随之丢失,组字中的拼音被当正文写盘;
  // 那条重建路径还要求在渲染期给 ownedCards 换世代(否则陈旧 body 缺锚 → 派生写回 `cards: []`)。原地重配没有新 parse,
  // 归属集合不许清 —— 清了 = 归属 ⊂ 盘上 cards,派生 fail-closed 冻结到重开。
  // 源码模式下编辑器**不卸载**(评审 C-06):隐藏着留在原地,撤销栈 / 折叠 / 选区跟着活着,回可视时把源码里的改动
  // 当成一步用户编辑交给它。对外它在源码模式里仍然「不在」:hostApi 与 liveView() 此时一律 null —— 与此前
  // 卸载时同一套语义(同步 / 插入 / 大纲 / 跳转 / 移动端撤销都认 textarea 为唯一真源,隐藏的旧 doc 不许写回 pipe)。
  // 只有回灌与恢复草稿、以及回可视那一下会直接用 hostRaw 去喂隐藏的编辑器。
  const hostRaw = useRef<HostApi | null>(null)
  const deferredSlashRestores = useRef<Array<() => boolean>>([])
  const srcRef = useRef(mode === 'source')
  const hostApi = useMemo<{ readonly current: HostApi | null }>(() => ({ get current() { return srcRef.current ? null : hostRaw.current } }), [])
  if (srcRef.current !== (mode === 'source')) {
    // 兜底:没经 store 咽喉的切换抓取就切进源码(正常路径下 modeRelay 的抓取已经拉平过了),至少把
    // listener 防抖窗里的最后几击收进 pipe.body,textarea 从最新正文开始。只读编辑器、不 setState。
    if (mode === 'source') {
      const md = hostRaw.current?.serializeNow()
      if (md != null) pipe.body = md
    }
    srcRef.current = mode === 'source'
  }
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const segAnchorRef = useRef<HTMLSpanElement | null>(null)
  const [segAnchor, setSegAnchor] = useState<HTMLElement | null>(null)

  // ── 画布模式(canvas.ts / canvasStage.tsx)。────────────────────────────────────
  // **默认恒为文档模式**(用户 2026-08-16 原话:「它首先是个文档」)。只有磁盘上已经物化过画布、
  // 且上次退出时停在画布模式,打开才直接进画布 —— 没有 amadeus_canvas 键的笔记永远从文档进。
  // 移动端**忽略持久化的 mode:"canvas"**,恒从文档进(方案 §6.1,Codex P1):mode 是跨设备
  // 持久化的 —— 不挡的话「在桌面切到画布」会让同一篇笔记在手机上打开就直接是画布,用户完全
  // 不知道发生了什么。手机要看画布,自己点底栏胶囊「⋯」里的模式项(见下面的 onCanvasMode)。
  // ⚠️ 判据 2026-08-20 从 `UI_MODE !== 'mobile'` 改成 `!isCoarsePointer()`:UI_MODE 读的是
  //    localStorage `lcl.uiMode`,而写它的那段自动脚本只在 desktop/frontend/index.html 与
  //    web/index.html 里 —— **mobile/index.html 没有**,MobileRoot 也绕过 uiMode.ts 直接渲
  //    SingleColumnHost。于是安卓 APK 里 UI_MODE 恒 'desktop',这道门从来没生效过(用户实报
  //    「移动端没有画布」时顺带查出)。改用顶栏渲染与否用的**同一个信号**,两者不再各说各话。
  const [canvasOn, setCanvasOn] = useState(() => {
    if (isCoarsePointer()) return false
    const remembered = readNoteSurfaceMode(vaultRoot, path)
    return remembered ? remembered === 'canvas' : parseCanvasJson(canvasLineOf(pipe.fm))?.mode === 'canvas'
  })
  /** 正在编辑时切面才发定位信号；普通浏览/点选切面保持各自记忆的位置，不凭陈旧选区乱跳。 */
  const [canvasReveal, setCanvasReveal] = useState(0)
  const revealDocAfterSwitch = useRef(false)
  const canvasModeRef = useRef(canvasOn) // deriveFmFromDoc 在事件里同步读,不能等 state 落定
  canvasModeRef.current = canvasOn
  // ⚠️ 只有用户**亲手点过模式钮**,本实例才有资格改盘上的 mode。不设这道闸的话:桌面存了
  // `mode:"canvas"`,手机按约定以文档模式打开,随后只改正文 → 派生无条件把 mode 覆写成 "doc",
  // 「移动端忽略 mode」就变成了「移动端改写 mode」,桌面下次也进不去画布了(Codex P1-7)。
  const modeTouched = useRef(false)
  // 单次解析(canvasLine 是字符串,不变时 memo 命中 → main/elements 的引用也稳,不会每渲染
  // 把舞台的白板层依赖抖一遍)。
  const canvasLine = canvasLineOf(pipe.fm)
  const canvasDoc = useMemo(() => parseCanvasJson(canvasLine), [canvasLine])
  const canvasMain = canvasDoc?.main ?? { x: 0, y: 0, w: MAIN_W }
  const toggleCanvas = (): void => {
    if (readingRef.current) void switchReading(false)
    const next = !canvasOn
    const editing = hostApi.current?.hasFocus() ?? false
    if (editing) {
      if (next) setCanvasReveal((v) => v + 1)
      else revealDocAfterSwitch.current = true
    }
    // 满铺 class 提交时浏览器可能先把 pane.scrollTop 归零、随后才跑 effect cleanup；切面按钮的
    // click 里先同步留档，避免 cleanup 读到归零后的假位置。
    if (next) {
      const pane = segAnchorRef.current?.closest<HTMLElement>('.amx-pane')
      if (pane) writeDocumentScroll(vaultRoot, path, pane.scrollTop)
    }
    canvasModeRef.current = next
    modeTouched.current = true
    writeNoteSurfaceMode(vaultRoot, path, next ? 'canvas' : 'doc')
    setCanvasOn(next)
    if (next) track('note.canvas') // 只计切进画布(命令与胶囊都走这里)
    // 切模式本身**不算用过画布**(方案 §4):没物化过就只是换个视角,一个字节都不写。
    // 已物化的才把 mode 跟着落盘 —— 走的仍是同一条防抖单写者,不另开写路径。
    if (canvasLineOf(pipe.fm) != null) {
      syncFromEditor()
      schedule()
    }
  }
  const toggleCanvasRef = useRef(toggleCanvas)
  toggleCanvasRef.current = toggleCanvas
  // 源码模式没有胶囊(见下方 CanvasSegPortal 的门),命令同口径空操作。
  canvasToggleImpl.current = mode === 'source' ? null : () => toggleCanvasRef.current()
  // 视图模式标准(lcl viewModes):同一份「文档 / 画布」登记给 ⌥⌘V、命令面板「看法：X」与手机顶栏;源码模式没有胶囊,同口径不登记。
  useViewModes(scope, mode === 'source' ? null : canvasModesSpec(canvasOn, () => toggleCanvasRef.current()))
  useEffect(() => {
    claimCanvasToggle(canvasToggleCmd) // 新开一篇不点正文也能用(同 setFocusedBlockApply 的挂载登记)
    return () => releaseCanvasToggle(canvasToggleCmd)
  }, [canvasToggleCmd])

  /** 移动端「+」双列块面板的落点登记。v3 由每个 MarkdownBlock 在 onFocusCapture 里登记自己,
   *  v4 整页只有一个编辑器 —— 但**不能只在挂载时登记**:dockview 会把非活动面板一起挂着,
   *  触屏笔记本上分屏两篇 v4,最后挂载的那篇会抢走落点,点「+」插进背景那篇里去。
   *  所以照抄 v3 的口径:挂载先登记一次(新开一篇不点正文也能用「+」),焦点进本页再登记一次。
   *  卸载只撤自己那份;applySlash 经 hostApi 走,实例没了就是 null → fail-closed。 */
  const stableApply = useRef((it: SlashItem) => { if (!pipeRef.current?.readOnly && !readingRef.current) hostApi.current?.applySlashItem(it) }).current
  useEffect(() => {
    setFocusedBlockApply(stableApply)
    return () => { if (getFocusedBlockApply() === stableApply) setFocusedBlockApply(null) }
  }, [stableApply])
  // 交出去时 toggle 恒经 ref 取最新那份(宿主把它存进 state,不然会捏着某一帧的闭包)。
  useEffect(() => {
    // exportCanvas(V-19):只在舞台真在画布态时交出去(导出要量画布 DOM;源码模式 / 只读下舞台不登记导出,
    // 交出去就是一个点了没反应的菜单项)。经 ref 现取舞台那份。
    const canExport = canvasOn && mode !== 'source' && !readOnly
    onCanvasMode?.({ on: canvasOn, toggle: () => toggleCanvasRef.current(), ...(canExport ? { exportCanvas: () => stageExport.current?.() } : {}) })
    return () => onCanvasMode?.(null)
  }, [canvasOn, onCanvasMode, mode, readOnly])
  /** 画布舞台的统一撤销仲裁(CanvasStage 经 histStepRef 交上来,与它的 Cmd+Z 捕获同一个 histStep)。 */
  const stageHist = useRef<((dir: 'undo' | 'redo') => boolean) | null>(null)
  /** 画布舞台的「导出 JSON Canvas」(V-19,经 exportRef 交上来;笔记 ⋯ 菜单经 onCanvasMode 调它)。 */
  const stageExport = useRef<(() => void) | null>(null)
  // 撤销 / 重做交给宿主:与键盘**同路** —— 画布态走舞台仲裁(canvasStage 的 onKeyDownCapture),
  // 文档态走 PM history(milkdown history keymap 的同一对命令)。只读实例没有可退的东西。
  useEffect(() => {
    if (!historyRef) return
    const step = (dir: 'undo' | 'redo'): boolean => {
      if (pipe.readOnly || readingRef.current) return false
      if (canvasModeRef.current && stageHist.current) return stageHist.current(dir)
      const v = liveView()
      return !!v && (dir === 'undo' ? pmUndo : pmRedo)(v.state, v.dispatch)
    }
    const indent = (dir: 1 | -1): boolean => {
      const v = liveView()
      return !pipe.readOnly && !readingRef.current && !!v && layer.indent(v, dir)
    }
    const h: UnifiedHistory = { undo: () => step('undo'), redo: () => step('redo'), indent }
    historyRef.current = h
    return () => { if (historyRef.current === h) historyRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyRef])
  /** 白板元素落盘。cards 的真源是 doc(deriveCanvasJson 派生),**elements 的真源是磁盘那行** ——
   *  所以这一支不经 deriveFmFromDoc,直接换掉 canvas 行里的 elements 键、其余字段逐字保留。
   *  ⚠️ 那行读不懂时(手改坏的 JSON)当面说、什么都不写:withElements 会逐字返回原行,
   *  静默丢改动比报错更糟 —— 用户会以为画了、下次打开发现没了。 */
  const setCanvasElements = (next: unknown[]): void => {
    const stored = canvasLineOf(pipe.fm)
    if (stored != null && parseCanvasJson(stored) == null) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', {
        detail: { text: translate('unipage.toast.canvasElementsFailed'), error: true },
      }))
      return
    }
    pipe.fm = setAmadeusStructure(pipe.fm, layoutLineOf(pipe.fm), withElements(stored, next))
    setFmVer((v) => v + 1) // canvasDoc 是 canvasLine 的 memo:不推这一下,舞台看不到新元素
    syncSrcDraft()
    schedule()
  }
  /** 节点层级落盘。与 setCanvasElements 同一套(真源在磁盘那行、不经 deriveFmFromDoc、坏行当面说)。 */
  const setCanvasTree = (next: Record<string, unknown>): void => {
    const stored = canvasLineOf(pipe.fm)
    if (stored != null && parseCanvasJson(stored) == null) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', {
        detail: { text: translate('unipage.toast.canvasTreeFailed'), error: true },
      }))
      return
    }
    pipe.fm = setAmadeusStructure(pipe.fm, layoutLineOf(pipe.fm), withTree(stored, next))
    setFmVer((v) => v + 1)
    syncSrcDraft()
    schedule()
  }
  /** 主卡几何落盘(2026-08-18 一等公民)。同一套三口径;withMain 自带「盘上无键 + 默认位形 =
   *  一个字节不写」的懒物化闸(撤销回默认位不该物化一行 JSON)。 */
  const setCanvasMain = (next: CanvasMain): void => {
    const stored = canvasLineOf(pipe.fm)
    if (stored != null && parseCanvasJson(stored) == null) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', {
        detail: { text: translate('unipage.toast.canvasMainFailed'), error: true },
      }))
      return
    }
    pipe.fm = setAmadeusStructure(pipe.fm, layoutLineOf(pipe.fm), withMain(stored, next))
    setFmVer((v) => v + 1)
    syncSrcDraft()
    schedule()
  }
  /** 统一撤销时间线:编辑器插件(createHistoryTimeline)与舞台(histStep 仲裁)共享的一个对象。
   *  与 fm 快照栈同寿命 —— 换页换新;编辑器整实例重建(editorKey)**不**换,陈旧 'pm' 由自愈丢弃。 */
  const undoTimeline = useMemo<UndoTimeline>(() => ({ log: [], future: [] }), [path])
  /** 满铺态。源码模式下恒否:那条分支渲染的是 textarea,把 chrome 抽掉只会让人无处改标题。 */
  const fullCanvas = canvasOn && mode !== 'source' && !reading
  // 模式胶囊画在**笔记顶栏** `.amx-toolbar`(用户 2026-08-17 拍板:跟路径/分享/置顶同一行)。
  // 顶栏住在宿主壳 amadeusViews 里、是本组件的**祖先**,所以胶囊由这里渲染、portal 进那一行的插槽。
  // ⚠️ 2026-08-18 从「状态进店 + 顶栏按 path 比对」改成 portal:用户实报「开机还原到一篇 md 笔记时
  //    胶囊必不显示,点过别的笔记才出来」。理由与被排除的假设都写在 CanvasModeSeg 顶注。
  useEffect(() => { setSegAnchor(segAnchorRef.current) }, [])
  // 满铺靠**给滚动容器加个类**,而不是给 `.amx-pane` 全局加 `position: relative` ——
  // 那会把面板里所有「本来解析到更外层」的绝对定位后代一起改锚点(浮层整体偏一个容器位是本仓的老账)。
  // 只在本笔记进画布期间挂,退出/卸载即摘。顶栏 sticky 且 z-index:3,满铺层压不住它,照旧可点。
  useEffect(() => {
    const pane = bodyRef.current?.closest('.amx-pane')
    if (!pane) return
    pane.classList.toggle('amx-canvas-pane', fullCanvas)
    return () => pane.classList.remove('amx-canvas-pane')
  }, [fullCanvas])

  /** 文档位置补齐与 Canvas viewport 对称的会话记忆。滚动容器是 `.amx-pane` —— **它是宿主壳的
   * 元素,换笔记时不重建**,本记忆的两个坑都长在这上头(2026-09-05 用户实报「同一个 tab 里切换
   * 之后没有上次位置的记忆」,check:notescroll 实测):
   *  ① 换笔记的次序是「新正文提交进同一个 pane(scrollTop 被内容顶成 0)→ 旧 effect 的 cleanup」。
   *     cleanup 里那句 remember() 于是把 0 写进**旧笔记**的槽位,记忆当场抹掉;两者之间浏览器
   *     补发的 scroll 事件同样落到旧路径上。⇒ cleanup 不再写(实时监听已经逐笔记着),且恢复
   *     落位之前一律不记账(armed)。
   *  ② 只等 2 帧不够:正文是异步装载的,那两帧里 pane 还没高度,`scrollTop = 700` 被夹回 0,
   *     之后再没人补一刀。⇒ 重试到真落位或 1.5s 到点为止;用户中途自己滚了就立刻交还。 */
  useEffect(() => {
    if (canvasOn) return
    const pane = segAnchorRef.current?.closest<HTMLElement>('.amx-pane')
    if (!pane) return
    const want = readDocumentScroll(vaultRoot, path)
    let armed = false
    let raf = 0
    const deadline = performance.now() + 1500
    const settle = (): void => {
      pane.scrollTop = want
      if (pane.scrollTop !== want && performance.now() < deadline) { raf = requestAnimationFrame(settle); return }
      armed = true
    }
    raf = requestAnimationFrame(settle)
    /** 用户自己动手 = 恢复期结束(别跟他抢),之后照常记账。
     *  keydown 也算:PageDown/空格/方向键翻页同样是「用户在滚」,漏了它重试循环会在这 1.5s 里
     *  把他翻的页抢回去(Codex 评审)。打字触发的 keydown 提前 armed 无害 —— 记账只在 scroll 上发生。 */
    const yieldToUser = (): void => { cancelAnimationFrame(raf); armed = true }
    const remember = (): void => { if (armed) writeDocumentScroll(vaultRoot, path, pane.scrollTop) }
    pane.addEventListener('scroll', remember, { passive: true })
    pane.addEventListener('wheel', yieldToUser, { passive: true })
    pane.addEventListener('pointerdown', yieldToUser)
    pane.addEventListener('keydown', yieldToUser)
    return () => {
      cancelAnimationFrame(raf)
      pane.removeEventListener('scroll', remember)
      pane.removeEventListener('wheel', yieldToUser)
      pane.removeEventListener('pointerdown', yieldToUser)
      pane.removeEventListener('keydown', yieldToUser)
    }
  }, [canvasOn, path, vaultRoot])

  /** 同一个 PM 实例在两种排版间复用：选区本身不会丢，只需在文档重新回流后滚回并续焦。 */
  useEffect(() => {
    if (canvasOn || !revealDocAfterSwitch.current) return
    revealDocAfterSwitch.current = false
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => hostApi.current?.revealSelection())
    })
    return () => { cancelAnimationFrame(raf1); cancelAnimationFrame(raf2) }
  }, [canvasOn])

  // 标题 → 正文的聚焦请求(consume-when-ready):挂载时吃掉跨重建的 pending(改名回车场景)。
  const [bodyFocus, setBodyFocus] = useState<BodyFocusReq | null>(() => {
    const active = document.activeElement
    if (moveCaret?.focused && (!active || active === document.body) && (scope == null || scope === activePageScope())) {
      return { place: 'restore', body: '', doc: null, anchor: moveCaret.anchor, head: moveCaret.head }
    }
    const p = pendingBodyFocus
    if (p?.path === path && p.scope === scope) {
      pendingBodyFocus = null
      return Date.now() - p.at < 10_000 ? p.req : null
    }
    return null
  })
  /** 事件里同步读「进入正文」是否已被执行(doRename 在 await 之后才看它)。 */
  const bodyFocusRef = useRef(bodyFocus)
  bodyFocusRef.current = bodyFocus
  /** 本实例交给改名后新实例的「接着写」(卸载那一刻再刷一次 doc / 选区,重建窗口里打的字一并带过去)。 */
  const outgoingCarry = useRef<BodyCarry | null>(null)

  // ── 块交互层(⠿/＋/拖拽/块选中):插件稳定引用,菜单由这里渲染。────────────────────
  // cell:右键单元格打开时指针下的那一格(K-10 表格区的锚格;打开那一刻记下,浮层一出来就盖住那个点)。
  const [blockMenu, setBlockMenu] = useState<{ x: number; y: number; cell?: number | null; keyboard?: boolean; focus?: 'turnInto' } | null>(null)
  /** 「转换为 ›」子菜单:x / y / anchorTop 是视口 px(交给 OverlayAt 夹取);focus = 键盘打开,焦点进子菜单首项。 */
  // 块菜单顶上的搜索格(BlockMenuSearch.tsx);菜单每次打开都从空开始。手机抽屉里不放(项少、软键盘挡)。
  const [menuQuery, setMenuQuery] = useState('')
  useEffect(() => { setMenuQuery('') }, [blockMenu])
  const menuSearchOn = !isCoarsePointer()
  const [turnSub, setTurnSub] = useState<{ x: number; y: number; anchorTop: number; focus: boolean } | null>(null)
  const subCloseTimer = useRef(0)
  useEffect(() => { if (!blockMenu) { setTurnSub(null); clearTimeout(subCloseTimer.current) } }, [blockMenu])
  const openTurnSub = (row: HTMLElement, focus: boolean): void => {
    clearTimeout(subCloseTimer.current)
    if (turnSub && !focus) return // 悬停回到同一行不重算位置,免得子菜单抖
    const menu = row.closest<HTMLElement>('.unified-block-menu')
    if (!menu) return
    const m = menu.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    // 右侧放不下就翻到左侧;子菜单与本菜单同一套 ctx-menu 宽度,按本菜单宽估。-5 / +5 = 外壳内边距 + 描边,让首项与该行齐平。
    // 左右都放不下(窄窗口,12-08):往空得多的那侧放,OverlayAt 夹进视口后只压住本菜单靠边的一条。原来一律翻左,
    // 左边常只剩几 px,被夹到 x=8 整张盖在本菜单上。不叠到上下:子菜单 13 项 500+ px 高,720 高的窗口上下都放不下。
    const side = nestedPanelPlacement(m.left, m.right, m.width, 0, window.innerWidth, 1, 4, 8)
    const right = side === 'right' || (side === 'stacked' && window.innerWidth - m.right >= m.left)
    setTurnSub({ x: right ? m.right + 4 : m.left - 4 - m.width, y: r.top - 5, anchorTop: r.bottom + 5, focus })
  }
  /** 指针移到别的行:稍等再收,斜着划向子菜单时路过下一行不至于把它关掉。 */
  const closeTurnSubSoon = (): void => {
    clearTimeout(subCloseTimer.current)
    subCloseTimer.current = window.setTimeout(() => {
      // 键盘焦点还在子菜单里就先交回「转换为」行,别让它随子菜单一起落到 body
      if (document.querySelector('.unified-block-submenu')?.contains(document.activeElement)) {
        document.querySelector<HTMLElement>('.unified-block-menu [data-sub="turnInto"]')?.focus()
      }
      setTurnSub(null)
    }, 180)
  }
  // 同一次提交里同步聚焦(layout effect):rAF 晚一帧,快速 →↓ 时 ↓ 会先落到主菜单、随后焦点又被抢回子菜单首项
  useLayoutEffect(() => {
    if (!turnSub?.focus) return
    let tries = 0
    let raf = 0
    const focusIn = (): void => {
      const first = document.querySelector<HTMLElement>('.unified-block-submenu button')
      first?.focus()
      if (document.activeElement !== first && ++tries < 10) raf = requestAnimationFrame(focusIn)
    }
    focusIn()
    return () => cancelAnimationFrame(raf)
  }, [turnSub])
  /** 菜单打开那一刻的目标(B-10):动作一律作用在它上面,不在点下去那一刻现读选区 ——
   *  此前菜单开着时按 ↓ 选区就挪到下一块,「删除」删掉的是别人。文档期间变了 → 不动手(fail closed)。 */
  const menuTarget = useRef<{ doc: ProseNode; sel: Selection } | null>(null)
  /** 「移动到…」选择器开着时要搬的那段(B-15)。 */
  const [movePick, setMovePick] = useState<{ doc: ProseNode; from: number; to: number } | null>(null)
  const onBlocksDeletedRef = useRef<(content: Fragment) => void>(() => {})
  // 文档模式卡片拖拽的层级上下文(2026-08-31)。layer 是 useMemo([]) 的终身单例,而 pipe 随
  // path 换新 —— 闭包必须经 ref 现读(与 onBlocksDeletedRef 同一条纪律),否则捏着首篇的 fm。
  const cardDragCtxRef = useRef<{ tree: () => Record<string, unknown>; detach: (anchors: string[]) => void; minted: (anchors: string[]) => void }>({ tree: () => ({}), detach: () => {}, minted: () => {} })
  const layer = useMemo(() => createBlockLayer({
    onMenu: (at) => {
      const v = layer.getView()
      menuTarget.current = v ? { doc: v.state.doc, sel: v.state.selection } : null
      setBlockMenu({ ...at, cell: tableCellAtPoint(v, at.x, at.y) })
    },
    onBlocksDeleted: (content) => onBlocksDeletedRef.current(content),
    canvasTree: () => cardDragCtxRef.current.tree(),
    onCardDetach: (anchors) => cardDragCtxRef.current.detach(anchors),
    onCardsMinted: (anchors) => cardDragCtxRef.current.minted(anchors),
  }), [])
  /** 对外可用的编辑器视图:源码模式下编辑器隐藏着,一律当它不在(见 hostApi 注,C-06)。 */
  const liveView = (): EditorView | null => (srcRef.current ? null : layer.getView())
  /** 状态栏计数(C-22):全文按 doc 身份缓存,只动选区不重数全文。源码模式下编辑器隐藏着(内容会过期)→ 不给数。 */
  const [statsReader] = useState(() => createStatsReader(liveView))
  /** 整块删掉的内容里若牵着只有本篇引用的磁盘文件,删完问一句(见 assetDelete 顶注)。
   *  ⚠️ 只能在删除事务**之后**调:这里读的 doc 已是删完的,「同一篇里还有没有别处引用」才算得准。 */
  const onBlocksDeleted = (content: Fragment): void => {
    const view = layer.getView()
    if (view) void askDeleteRemovedAssets(path, refTextOf(content), refTextOf(view.state.doc.content))
  }
  onBlocksDeletedRef.current = onBlocksDeleted
  cardDragCtxRef.current = {
    tree: () => rawTree(parseCanvasJson(canvasLineOf(pipe.fm))?.tree),
    // 摘爹(文档模式把带爹的卡拖离父段)。基底**现读**磁盘那行(setCanvasTree 是整表替换,
    // 拿陈的当基底会抹掉别处刚写的关系);坏行由 setCanvasTree 自己的 fail-closed 挡。
    detach: (anchors) => {
      const tree = rawTree(parseCanvasJson(canvasLineOf(pipe.fm))?.tree)
      let changed = false
      for (const a of anchors) {
        if (a in tree) {
          delete tree[a]
          changed = true
        }
      }
      if (changed) setCanvasTree(tree)
    },
    // Alt 拖复制卡的新锚 → 归属集合(Codex 08-31 high:漏了它,首次派生把新锚写进盘后,
    // 「stored ⊆ owned」判据 fail-closed,画布派生冻结到重开)。与 makeCard 的 ownedCards.add 同源。
    minted: (anchors) => { for (const a of anchors) pipe.ownedCards.add(a) },
  }
  /** 折叠本机记忆的键(B-13):插件是稳定引用,智库 / 路径经 ref 现读。 */
  const foldWhere = useRef({ vaultRoot, path })
  foldWhere.current = { vaultRoot, path }
  // 正文 AI(G3-07):入口可用性与空格唤起的回调经 ref 现读(editorPlugins 只建一次)。
  const canAiRef = useRef(false)
  const aiSpaceRef = useRef<(view: EditorView) => void>(() => {})
  // Agent 改动呈现(G3-03):插件状态 → 胶囊的 N / 当前第几处。回调经 ref 现读(editorPlugins 只建一次)。
  const [agentView, setAgentView] = useState<{ count: number; index: number }>({ count: 0, index: 0 })
  const agentStateRef = useRef<(st: AgentChangesState) => void>(() => {})
  /** 归属账本比对用的绝对路径(与回灌认领同一口径)。 */
  const agentAbsPath = vaultRoot ? `${vaultRoot.replace(/[\\/]+$/, '')}/${path}` : path
  /** Tangu 此刻正在改这篇(评审 G3-05:参数流式生成中 / 工具已发出未回结果)→ 挂「正在修改」胶囊。只读实例不挂。 */
  const agentLive = useSyncExternalStore(subscribeAgentWrites, () => !readOnly && agentEditing(agentAbsPath))
  agentStateRef.current = (st) => {
    const index = st.current == null ? 0 : st.changes.findIndex((c) => c.id === st.current) + 1
    setAgentView((v) => (v.count === st.changes.length && v.index === index ? v : { count: st.changes.length, index }))
  }
  // 分栏列节点 schema + per-page fold(闭包现读 pipe.fm,多页并发不串,Codex 终审 P1)+ 嵌入层。
  // ⚠️ 稳定引用:MilkdownInner 只建一次编辑器。
  const typingDraft = useRef<TypingDraftPacer | null>(null) // 连打期间的草稿节拍(见 typingDraft.ts),装在下面 G2-08 那条 effect 里
  const recoveryOpen = useRef(false) // 「恢复草稿」条还在等用户决定:那份草稿和本实例同一格,连打节拍不许盖掉它
  // 版块工具条(sections.ts):插件 + 小 store,工具条组件只订阅它。每个实例一份,稳定引用。
  const sectionTb = useMemo(() => createSectionToolbar(), [])
  const exitCenterLine = useRef(onExitCenterLine)
  exitCenterLine.current = onExitCenterLine
  const centerLine = useMemo(() => createCenterLine(() => exitCenterLine.current?.(), () => segAnchorRef.current), [])
  const following = !!onExitCenterLine && !readOnly && !reading && !canvasOn && mode === 'wysiwyg'
  useLayoutEffect(() => { centerLine.setEnabled(following) }, [centerLine, following])
  // ⌘⌥ 数字 / ⌘⌥T / ⌘⇧U(notionKeys.ts):回调经 ref 现读(editorPlugins 只建一次),赋值在 keyTurn 定义处。
  const notionKeyHooks = useRef<NotionKeyHooks | null>(null)
  const editorPlugins = useMemo(
    () => [
      centerLine.plugin,
      createNotionKeys(() => notionKeyHooks.current),
      ...layer.plugins,
      ...columnPlugins,
      sectionTb.plugin,
      ...createColumnsFold(
        () => parseLayoutJson(layoutLineOf(pipe.fm)),
        () => { pipe.sawRows = true }, // parse 折叠成功=真渲染过行(打开即拖散也要能剥 layout)
      ),
      // 画布卡片(canvas.ts)。两种模式共用同一次折叠 —— 不折的话文档模式的正文里会冒出
      // `<!-- a c1 -->` 字面注释行。layout 一并传进去做互斥判定(同一枚锚不许两个折叠器抢)。
      ...canvasPlugins,
      ...createCanvasFold(
        () => parseCanvasJson(canvasLineOf(pipe.fm)),
        () => parseLayoutJson(layoutLineOf(pipe.fm)),
        // 折出来的锚进归属集合。⚠️ 这里**只增不清**,清零由 parse 的发起方负责(见 resetOwned)——
        // 折叠失败时这个回调根本不会被调,清零动作放在它里面就永远等不到。
        (refs) => { for (const r of refs) pipe.ownedCards.add(r) },
      ),
      ...createEmbedLayer({ path, readOnly, shareTables: !inDashboard, flash: rect => flashCiteTip(rect, bodyRef.current),
        // 「打开」键 = 点双链同一口径:没带修饰键时文件类开在旁边那半屏,笔记就地开(见 MarkdownBlock 的 onOpenWiki)。
        open: (target, o) => void scoped.getState().openWikiLink(target, path, o ?? { legacySplit: true }),
        alive: () => !pipe.dead && !pipe.retired && !pipe.readOnly && !srcRef.current,
        flush: async () => {
          if (pipe.dead || pipe.retired || pipe.readOnly || srcRef.current) throw new Error(translate('documentTask.sourceGone'))
          syncFromEditor()
          flushPropDrafts()
          if (pipe.timer) { clearTimeout(pipe.timer); pipe.timer = null }
          await writeNow(true)
          if (pipe.dead || pipe.retired || pipe.failed) throw new Error(translate('documentTask.sourceGone'))
        },
      }),
      touchScrollMarginPlugin(), // 触屏:光标行不滚到悬浮胶囊底下(G2-11)
      turnPageUndoPlugin, // 转成页面后 ⌘Z / ⌘⇧Z:子页面跟着进回收站 / 建回来(turnIntoPage.ts)
      typingDraftPlugin(() => typingDraft.current?.edit()), // 每个改文档的事务都给草稿节拍报一声
      ...createPendingInsert(), // 异步 slash 项的锚与「进行中」占位(G3-06)
      // 画布模式的两个编辑器侧插件(2026-08-18):跨卡选区夹断 + 统一撤销时间线的 PM 记账。
      // 都经闭包/共享对象现读状态,文档模式下零行为(夹断有 inCanvas 闸,记账在文档模式照记 ——
      // 时间线只在画布模式被查询,顺序跨模式仍然成立)。
      ...createSelectionClamp(() => canvasModeRef.current),
      ...createHistoryTimeline(undoTimeline),
      // 文档模式的「光标在哪张卡」标注(约束框 CSS 只在文档模式消费,画布下类挂着无害)。
      ...createCardActiveDeco(),
      // 文档模式的层级缩进档位(同一份 pipe.fm 闭包;tree 变了要补一笔空事务推醒,见下面的 effect)。
      ...createCardDepthDeco(() => parseCanvasJson(canvasLineOf(pipe.fm))),
      // Tangu 改了这篇 → 装饰 + 胶囊(G3-03)。装饰与旧片段只在插件状态里,不进序列化。
      ...createAgentChanges(agentStateRef),
      // 正文 AI(G3-07):目标区间随编辑映射 + 空行按空格唤起(缺省关、IME 守卫,见 inlineAi.ts)。
      ...createInlineAi({ spaceTrigger: () => aiSpaceTriggerEnabled() && canAiRef.current, onSpace: aiSpaceRef }),
      ...headingFoldPlugins,
      anchorMarksPlugin, // 独占一段的锚注释 `<!-- a id -->` 不露原文(落盘照旧;键盘那半在 keyboard.ts)
      ...listFoldPlugins,
      ...createFoldMemory(() => foldWhere.current), // 折叠的本机记忆 + 折叠命令的目标登记(B-13)
      ...createStatsTicker(), // 状态栏字 / 词 / 选区计数的刷新节拍(C-22)
      ...titleNavPlugins(() => titleUpRef.current()), // 正文首行 ↑ / 首段段首 ← 回标题(K-24)
      // 光标的本机记忆(C-23):换篇回来 / 重载后回到上次的光标;有别的落点请求时让位,只在焦点无主时给焦点。
      ...createCaretMemory({
        where: () => foldWhere.current,
        restore: () => caretRestoreRef.current(),
        focus: () => caretFocusRef.current(),
      }),
      // 收件箱:单个 `\n` = 一次换行(标准 markdown 里它是空格)。extraPlugins 在 MarkdownBlock 里
      // 排在最后 .use,故必定跑在 commonmark 的 remark-line-break 之后。
      ...(hardBreaks ? hardBreakRemark : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layer, path, readOnly, hardBreaks, inDashboard],
  )
  useEffect(() => {
    if (!blockMenu) return
    // 捕获期收(v3 BlockHost 同款):打开路径的 stopPropagation 到不了 window 冒泡,得在捕获期看目标。
    const close = (e: Event): void => {
      if ((e.target as HTMLElement | null)?.closest?.('.ctx-menu, .amx-color-popover, .amx-column-width')) return
      setBlockMenu(null)
    }
    // Esc 关菜单并把焦点还给编辑器(此前 Esc 对块菜单完全无效,探针实测)。块还选着,
    // 接着按 Cmd+C / Cmd+X / Delete 就能直接操作 —— 不必非得从菜单里挑。
    // 菜单开着时的键盘(B-10,捕获期接管):↑↓ / Home / End 在菜单项间移动(焦点移进菜单),Enter / 空格由
    // 聚焦项的原生 click 执行;其余键先关菜单再照常落到编辑器 —— 绝不让方向键去挪编辑器选区(此前 ↓ 把块选区
    // 挪到下一块,「删除」删掉的是别人;菜单开着打字替换了当前块)。
    const onKey = (e: KeyboardEvent): void => {
      if (e.target instanceof Element && e.target.closest('[data-list-numbering-form], .amx-color-popover, .amx-column-width')) return
      const menu = document.querySelector<HTMLElement>('.unified-block-menu')
      const sub = document.querySelector<HTMLElement>('.unified-block-submenu')
      const inSub = !!sub && sub.contains(document.activeElement)
      const inside = (!!menu && menu.contains(document.activeElement)) || inSub
      const subRow = menu?.querySelector<HTMLElement>('[data-sub="turnInto"]')
      const search = menu?.querySelector<HTMLInputElement>('.ubm-search input') ?? null
      const inSearch = !!search && document.activeElement === search
      // 输入法组字时的 Esc 是取消组字,不是关菜单 / 清空搜索
      if (e.key === 'Escape' && (e.isComposing || e.keyCode === 229)) return
      if (e.key === 'Escape') {
        e.stopPropagation()
        // 搜索格里有字:Esc 先清空(焦点留在搜索格),再按一次才关菜单。
        if (search?.value) { e.preventDefault(); setMenuQuery(''); search.focus(); return }
        // 子菜单里按 Esc 只退一级,焦点回到「转换为」那一行。
        if (inSub) { setTurnSub(null); subRow?.focus(); return }
        setBlockMenu(null)
        layer.getView()?.focus()
        return
      }
      if (!menu || e.isComposing) return
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      if (search && !inSub) {
        const results = (): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>('.ubm-results button')]
        if (inSearch) {
          // 搜索格里:↓ / ↑ 进结果(没在搜就进菜单项),↵ 执行第一条结果;其余键归输入框(左右移光标、退格……)。
          if (bare && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            e.stopPropagation()
            const items = search.value.trim() ? results() : [...menu.querySelectorAll<HTMLElement>('button[role="menuitem"]:not([aria-disabled="true"])')]
            items[e.key === 'ArrowDown' ? 0 : items.length - 1]?.focus()
            return
          }
          if (bare && e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            results()[0]?.click()
            return
          }
          e.stopPropagation()
          return
        }
        // 焦点不在搜索格(点 ⠿ 打开的 / 已在结果里):打字直接进搜索格(Notion ⌘/),不再「关菜单、字落进正文」。
        // 只挪焦点不拦默认:这一下的字符随之落进搜索格。输入法起手(Process)同样先挪焦点。
        // 只接焦点在菜单里、或还在打开它的那个编辑器里的打字(焦点去了别处的输入框就不抢)
        const fromHere = inside || !!layer.getView()?.dom.contains(document.activeElement)
        if (fromHere && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key.length === 1 && e.key !== ' ' || e.key === 'Process' || (e.key === 'Backspace' && !!search.value && inside))) {
          e.stopPropagation()
          search.focus()
          return
        }
      }
      if (bare && inSub && e.key === 'ArrowLeft') {
        e.preventDefault()
        e.stopPropagation()
        setTurnSub(null)
        subRow?.focus()
        return
      }
      if (bare && !inSub && e.key === 'ArrowRight' && subRow && document.activeElement === subRow) {
        e.preventDefault()
        e.stopPropagation()
        openTurnSub(subRow, true)
        return
      }
      if (bare && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        const searching = !!search?.value.trim() && !inSub
        const items = searching ? [...menu.querySelectorAll<HTMLElement>('.ubm-results button')]
          : [...(inSub ? sub! : menu).querySelectorAll<HTMLElement>('button:not([aria-disabled="true"])')]
        const i = items.indexOf(document.activeElement as HTMLElement)
        const n = items.length
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : i < 0 ? (e.key === 'ArrowUp' ? n - 1 : 0) : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
        items[next]?.focus()
        return
      }
      if (inside && (e.key === 'Enter' || e.key === ' ')) return // 聚焦项的原生 click
      if (['Shift', 'Meta', 'Control', 'Alt', 'CapsLock'].includes(e.key)) return
      setBlockMenu(null)
      if (inside) {
        e.preventDefault()
        layer.getView()?.focus()
      }
    }
    // 键盘打开的(聚焦 ⠿ 按 Enter)→ 焦点进首项;鼠标打开的不抢焦点(Cmd+C / Delete 仍直接作用于选中的块)。
    // Mod-Alt-/(K-17)= 直奔「转换为」:焦点落在该区第一项(表格上没有文字类转换 → 退回首项)。
    // 浮层可能晚一两帧才挂上(OverlayPortal / 定位测量):等到菜单在场再送焦点,最多 10 帧 —— 只等一帧时
    // 编程放光标后按 Mod-Alt-/ 会扑空,焦点留在正文(合并后 K17c 实测)。
    let focusRaf = 0
    if (blockMenu.keyboard) {
      let tries = 0
      const focusIn = (): void => {
        const menu = document.querySelector<HTMLElement>('.unified-block-menu')
        if (!menu) { if (++tries < 10) focusRaf = requestAnimationFrame(focusIn); return }
        // 有搜索格(桌面):键盘打开一律把焦点放进搜索格(Notion ⌘/),打字即筛;↓ 进菜单项。
        const search = menu.querySelector<HTMLInputElement>('.ubm-search input')
        if (search) { search.focus(); return }
        const row = blockMenu.focus === 'turnInto' ? menu.querySelector<HTMLElement>('[data-sub="turnInto"]') : null
        if (row) { openTurnSub(row, true); return } // 直奔「转换为」= 打开子菜单,焦点落在首项
        menu.querySelector<HTMLElement>('button')?.focus()
      }
      focusRaf = requestAnimationFrame(focusIn)
    }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('contextmenu', close, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      cancelAnimationFrame(focusRaf)
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('contextmenu', close, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [blockMenu])
  /** 把选区恢复成菜单打开时的目标;期间文档变了 → false(调用方不动手,给一句提示)。 */
  const restoreMenuTarget = (view: EditorView): boolean => {
    const snap = menuTarget.current
    menuTarget.current = null
    if (!snap) return true
    if (view.state.doc !== snap.doc) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.menu.stale') } }))
      return false
    }
    if (!view.state.selection.eq(snap.sel)) view.dispatch(view.state.tr.setSelection(snap.sel))
    return true
  }
  /** 菜单动作作用在当前 NodeSelection 上(点 ⠿ 的 mousedown 已由交互层设好)。 */
  const withSelectedNode = (fn: (view: EditorView, sel: NodeSelection) => void): void => {
    setBlockMenu(null)
    const view = layer.getView()
    if (!view || !restoreMenuTarget(view)) return
    const sel = view.state.selection
    if (!(sel instanceof NodeSelection)) return
    fn(view, sel)
    view.focus()
  }
  // 跨块选区范围的判定**只有一份**,在 blockLayer(它同时供拖拽用;两端同父的校验也在那儿 ——
  // 一端在分栏 cell 内、一端在顶层时会切坏行并复制出重复锚,评审实测)。这里直接复用,别再抄。
  /** 菜单动作:跨块选区优先(整批),否则作用在单个 NodeSelection 上。 */
  const withBlocks = (multi: (view: EditorView, r: { from: number; to: number }) => void,
    single: (view: EditorView, sel: NodeSelection) => void): void => {
    setBlockMenu(null)
    const view = layer.getView()
    if (!view || !restoreMenuTarget(view)) return
    const r = layer.topRangeOf(view)
    if (r) multi(view, r)
    else if (view.state.selection instanceof NodeSelection) single(view, view.state.selection)
    view.focus()
  }
  /** 「移动到…」搬走的范围:跨块选区或块选中;折起的标题连同藏着的小节一起走(B-04)。 */
  const moveRangeOf = (view: EditorView): { from: number; to: number } | null => {
    const sel = view.state.selection
    const r = layer.topRangeOf(view) ?? (sel instanceof NodeSelection ? { from: sel.from, to: sel.to } : null)
    return r && { from: r.from, to: withFoldedSections(view.state, r.from, r.to) }
  }
  /** 「问 Tangu」(评审 G3-04):选区 / 块的文字 + 最近标题的锚点交给侧栏对话(挂成引用,不发送)。
   *  笔记一个字不动 —— 不铸 `^id`,锚点只到标题(askTangu.ts)。入口只在宿主给了 askInChat(= 注册了侧栏
   *  对话)时出现:纯 Amadeus 壳、automation-only 档案、台架都不给,不画一个点了没反应的按钮。 */
  const canAskTangu = !readOnly && !!readTangu()?.askInChat
  const askTangu = (view: EditorView, from: number, to: number): void => {
    const quote = askTanguQuote(view.state.doc, from, to, path)
    if (quote) readTangu()?.askInChat?.([pageInstructionContext(instructionsOf(view.state.doc), path), quote].filter(Boolean).join('\n\n').slice(0, 20_000))
  }
  // ── 正文 AI(评审 G3-07,拍板 #13)───────────────────────────────────────────────
  // 入口:选区工具栏(「AI ▾」里的改写动作、动作区的「翻译」、⋯ 里插件 registerSelectionAction 的动作)、`/ai`、
  // 空行按空格(缺省关)。不进右键菜单。
  // 宿主能做才出现(探针给了 complete);结果先进 InlineAiPanel 预览,确认后才写(applyAiResult:一个事务、纯 md)。
  const canAi = !readOnly && !!readTangu()?.complete
  canAiRef.current = canAi
  const pluginSelActions = usePluginStore((s) => s.selectionActions)
  const [aiPanel, setAiPanel] = useState<null | { key: number; x: number; y: number; top: number; title: string; hasSelection: boolean; askFirst: boolean; action: TanguInlineAction | 'prompt'; plugin?: string; language?: string }>(null)
  // 「翻译」不在这张表里:它是划线条动作区的一枚(聊天、插件视图里也有),不是只属于笔记的改写工具。
  const AI_ACTIONS: TanguInlineAction[] = ['improve', 'fix', 'shorter', 'longer', 'summarize', 'continue', 'custom']
  const aiMenuItems: ToolbarAiItem[] = AI_ACTIONS.map((a) => ({ id: a, label: t(`inlineai.action.${a}`) }))
  /** ⋯ 里的插件动作:scope 认笔记、when 说要的才列(when 要看选了多少字,所以按选区现算)。 */
  const aiMoreItems = (from: number, to: number): ToolbarAiItem[] => {
    const doc = layer.getView()?.state.doc
    const length = doc ? doc.textBetween(Math.min(from, doc.content.size), Math.min(to, doc.content.size), '\n', '').length : to - from
    return listSelectionActions(pluginSelActions, { view: 'note', editable: true, length }).map((o) => {
      const icon = resolveIcon(o.item.icon)
      return { id: selectionActionKey(o), label: selectionActionTitle(o), icon: icon ? <span className="selbar-ico">{icon}</span> : undefined }
    })
  }
  // 格式栏的动作区整份(2026-11-21 划线插件常驻 / 朗读 / 翻译改插件):和聊天那一条同一份排法(barModel)。
  // 笔记不做划选后自动(这一张卡能写回笔记,回车 = 替换;自动开的卡会让一下误按变成改稿)。
  const installedPlugins = usePluginStore((s) => s.plugins)
  useSelectionBarLive() // 结果卡里小喇叭的三态跟着播放器走
  const [ttsSetup, setTtsSetup] = useState<{ x: number; y: number; top: number } | null>(null)
  const selectionBarFor = (from: number, to: number, close: () => void): ToolbarBarModel => {
    const doc = layer.getView()?.state.doc
    const text = doc ? doc.textBetween(Math.min(from, doc.content.size), Math.min(to, doc.content.size), '\n', '') : ''
    const tts = readTangu()?.tts
    const live = tts?.state()
    const key = speakKeyOf(text)
    const withView = (fn: (view: EditorView) => void): void => { const v = layer.getView(); if (v) fn(v) }
    return buildSelectionBarModel({
      view: 'note', editable: true, length: text.length, registered: canAi ? pluginSelActions : pluginSelActions.filter((o) => o.item.output === 'none'), installed: installedPlugins,
      host: {
        ask: canAskTangu ? [{ id: 'ask', label: t('itb.askTangu'), title: t('itb.askTanguTitle'), icon: <MessageCircle size={14} />, lead: true,
          onRun: () => { close(); withView((v) => askTangu(v, v.state.selection.from, v.state.selection.to)) } }] : [],
        translate: canAi ? () => { close(); withView((v) => openAi(v, 'translate')) } : undefined,
        speak: tts ? {
          phase: live?.key === key ? live.phase : null,
          onRun: () => {
            if (live?.key === key) { tts.stop(key); return }
            tts.speak(key, text).catch((e: unknown) => {
              const m = String((e as Error)?.message || e)
              if (m === 'tts_no_model') {
                withView((v) => { const a = v.coordsAtPos(from); const b = v.coordsAtPos(to); setTtsSetup({ x: a.left, y: b.bottom + 6, top: a.top - 6 }) })
              } else if (m !== 'EMPTY') window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('selbar.speakFailedNote', { e: m }) } }))
            })
          },
        } : undefined,
      },
      selection: `${path}:${from}:${to}:${text}`,
      onPlugin: (o, trigger) => { if (!trigger) close(); withView((v) => openAi(v, selectionActionKey(o), trigger)) },
    })
  }
  const noteTitle = path.split('/').pop()!.replace(/\.md$/i, '')
  /** 开面板:记目标区间(选区 / 光标一点),面板贴在目标下方。kind = 内置动作 / `plugin:<插件>:<项>` / 'prompt'(光标处先问一句)。 */
  const openAi = (view: EditorView, kind: string, trigger?: SelectionBarTrigger): void => {
    if (readOnly) return
    const sel = view.state.selection
    const cursor = kind === 'prompt'
    const from = cursor ? sel.head : sel.from
    const to = cursor ? sel.head : sel.to
    if (!cursor && to <= from) return
    const plugin = kind.startsWith('plugin:') ? kind.slice('plugin:'.length) : undefined
    const owned = plugin ? pluginSelActions.find((o) => `${o.pluginId}:${o.item.id}` === plugin) : undefined
    const text = view.state.doc.textBetween(from, to, '\n', '')
    // output: 'none' = 插件自己办完(开一个视图、存一张卡):不出预览卡,笔记不动,选区留着。
    if (owned?.item.output === 'none') {
      const markdown = hostApi.current?.serializeMd(view.state.doc.slice(from, to).content) ?? text
      void runSelectionAction(owned, { text, markdown, ...(trigger && { trigger }), pagePath: path, view: 'note', editable: true, source: { path, title: noteTitle } })
        .catch((e: unknown) => window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('selbar.failed', { title: selectionActionTitle(owned), e: String((e as Error)?.message || e) }) } })))
      return
    }
    if (!canAi) return
    setAiTarget(view, from, to)
    const a = view.coordsAtPos(from)
    const b = view.coordsAtPos(to)
    const action = (plugin || cursor ? (cursor ? 'prompt' : 'custom') : kind) as TanguInlineAction | 'prompt'
    const title = plugin
      ? (owned ? selectionActionTitle(owned) : t('inlineai.label'))
      : cursor ? t('inlineai.label') : t(`inlineai.action.${kind}`)
    // 插件要卡头的目标语言(card.language):初值 = 这个动作上次选的,没选过按选区猜(同宿主翻译)
    const pluginLang = owned && cardOptionsOf(owned).language ? (selectionActionPrefs().language[selectionActionKey(owned)] ?? translateTargetOf(text)) : undefined
    setAiPanel({ key: Date.now(), x: a.left, y: b.bottom + 6, top: a.top - 6, title, hasSelection: !cursor, askFirst: cursor || kind === 'custom', action, plugin,
      ...(kind === 'translate' ? { language: translateTargetOf(text) } : pluginLang ? { language: pluginLang } : {}) })
  }
  aiSpaceRef.current = (view) => openAi(view, 'prompt')
  /** 可写结果卡跟着目标那段字走(划线菜单方案 B,2026-11-08):目标区间随编辑映射(aiTargetOf),每帧按它现量;
   *  滚出可见区 / 标签被换走时只藏不收。x / y / top 只当挂上那一刻的初值。 */
  const aiPanelKey = aiPanel?.key
  const aiAnchor = useMemo(() => {
    const view = aiPanelKey === undefined ? null : layer.getView()
    if (!view) return null
    return rectAnchor(view.dom, () => {
      if (view.isDestroyed) return null
      const target = aiTargetOf(view)
      if (!target) return null
      const size = view.state.doc.content.size
      try {
        const a = view.coordsAtPos(Math.min(target.from, size))
        const b = view.coordsAtPos(Math.min(target.to, size))
        return { left: a.left, right: Math.max(a.left + 1, a.right), top: a.top, bottom: Math.max(a.bottom, b.bottom) }
      } catch {
        return null
      }
    })
  }, [aiPanelKey, layer])
  useEffect(() => () => aiAnchor?.dispose(), [aiAnchor])
  // 插件停用 / 重载:卡上那个插件动作没了就收卡 —— 卸下时中止在飞的请求(插件的 cx.signal 跟着 abort),迟到的结果没人收
  const aiPluginGone = !!aiPanel?.plugin && !pluginSelActions.some((o) => `${o.pluginId}:${o.item.id}` === aiPanel.plugin)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (aiPluginGone) closeAi() }, [aiPluginGone])
  // 卡收起 / 换一张:它小喇叭念着的那段停掉
  const aiSpeakPrefix = aiPanel ? `card:${aiPanel.key}:` : null
  useEffect(() => () => {
    const probe = readTangu()?.tts
    const cur = probe?.state()?.key
    if (aiSpeakPrefix && cur?.startsWith(aiSpeakPrefix)) probe!.stop(cur)
  }, [aiSpeakPrefix])
  /** 面板的请求:内置动作走引擎 /agent/inline;插件项走它自己的 run(结果同样只进预览)。目标区间现读(随编辑映射)。 */
  const runAi = (panel: NonNullable<typeof aiPanel>): InlineAiRun => async (instruction, onDelta, signal, runOpts) => {
    const view = layer.getView()
    const target = view ? aiTargetOf(view) : null
    if (!view || !target) throw new Error(translate('unipage.toast.insertPointLost'))
    const selMd = target.to > target.from
      ? (hostApi.current?.serializeMd(view.state.doc.slice(target.from, target.to).content) ?? target.text)
      : ''
    if (panel.plugin) {
      const owned = usePluginStore.getState().selectionActions.find((o) => `${o.pluginId}:${o.item.id}` === panel.plugin)
      if (!owned) throw new Error(translate('selbar.err.gone'))
      // 返回值的校验(字符串、无控制字符)在 runSelectionAction 里:聊天、插件视图里跑同一个动作走的也是它。
      // 宿主侧上下文(selectionRun.ts):插件把 cx.signal 交给 ctx.tangu.translate / complete 时,请求照宿主翻译那样带上
      // 前后文与页面说明(插件看不到),出结果的模型回来给卡头署名 —— 翻译改由核心插件接管后两样都不丢。
      const ctxAround = aiContextOf(view.state.doc, target.from, target.to)
      const ran = bindSelectionRun(signal, {
        pluginId: owned.pluginId, title: noteTitle, pagePath: path, pageInstructions: instructionsOf(view.state.doc), ...(runOpts?.noEngine ? { noEngine: true } : {}),
        ...(ctxAround.before ? { before: ctxAround.before } : {}), ...(ctxAround.after ? { after: ctxAround.after } : {}),
      })
      let text: string
      try {
        text = await runSelectionAction(owned, { text: target.text, markdown: selMd, pagePath: path, view: 'note', editable: true, source: { path, title: noteTitle }, signal, onDelta: (d) => { if (typeof d === 'string') onDelta(d) }, ...(panel.language ? { language: panel.language } : {}), ...(runOpts?.noEngine ? { noEngine: true } : {}) })
      } finally { unbindSelectionRun(signal) }
      return { text, ...(text && ran.model ? { model: { name: ran.model.name, mt: !!ran.model.mt } } : {}) }
    }
    const probe = readTangu()
    if (!probe?.complete) throw new Error(translate('inlineai.unavailable'))
    const { before, after } = aiContextOf(view.state.doc, target.from, target.to)
    const action: TanguInlineAction = panel.action === 'prompt' ? (instruction ? 'custom' : 'continue') : panel.action
    return probe.complete({
      action,
      ...(instruction ? { instruction } : {}),
      ...(selMd ? { selection: selMd } : {}),
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      title: noteTitle,
      pagePath: path,
      pageInstructions: instructionsOf(view.state.doc),
      ...(action === 'translate' ? { language: panel.language ?? translateTargetOf(target.text) } : {}),
      ...(runOpts?.noEngine ? { noEngine: true } : {}),
    }, { signal, onDelta })
  }
  /** 插件结果卡宿主替它画的几样(card.source / card.speak):原文、原文 / 结果旁的小喇叭。笔记不给「划选后自动」。 */
  const aiPanelPluginCard = (panel: NonNullable<typeof aiPanel>): { icon?: ReactNode; source?: string; speak?: ComponentProps<typeof InlineAiPanel>['speak']; service?: ComponentProps<typeof InlineAiPanel>['service'] } => {
    const owned = panel.plugin ? pluginSelActions.find((o) => `${o.pluginId}:${o.item.id}` === panel.plugin) : undefined
    if (!owned) return {}
    const opts = cardOptionsOf(owned)
    const view = layer.getView()
    const target = view ? aiTargetOf(view) : null
    const tts = readTangu()?.tts
    const icon = resolveIcon(owned.item.icon)
    const service = cardServiceOf(owned, new Set(usePluginStore.getState().settingsPages.map((o) => o.pluginId)))
    return {
      ...(icon ? { icon: <span className="selbar-ico">{icon}</span> } : {}),
      ...(service ? { service } : {}),
      ...(opts.source && target ? { source: target.text } : {}),
      ...(opts.speak && tts ? {
        speak: {
          phase: (which, body) => { const st = tts.state(); return st?.key === `card:${panel.key}:${which}:${body}` ? st.phase : null },
          onToggle: (which, body) => {
            const k = `card:${panel.key}:${which}:${body}`
            if (tts.state()?.key === k) { tts.stop(k); return }
            tts.speak(k, body).catch((e: unknown) => {
              const m = String((e as Error)?.message || e)
              if (m === 'tts_no_model') setTtsSetup({ x: panel.x, y: panel.y, top: panel.top })
              else if (m !== 'EMPTY') window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('selbar.speakFailedNote', { e: m }) } }))
            })
          },
        },
      } : {}),
    }
  }
  const closeAi = (): void => {
    setAiPanel(null)
    const view = layer.getView()
    if (!view) return
    clearAiTarget(view)
    view.focus()
  }
  /** 确认写入:结果按 markdown 经本编辑器的 parser 解析,一个事务落进文档(普通用户编辑:进撤销栈、走防抖 + CAS 保存)。 */
  const applyAi = (how: AiApply, text: string): void => {
    const view = layer.getView()
    const target = view ? aiTargetOf(view) : null
    const content = hostApi.current?.parseMd(text)
    setAiPanel(null)
    if (!view || !target || !content) {
      if (view) clearAiTarget(view)
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.insertPointLost') } }))
      return
    }
    const used = applyAiResult(view, target, content, how)
    view.focus()
    syncFromEditor()
    schedule()
    if (how === 'replace' && used === 'below') {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('inlineai.targetChanged') } }))
    }
  }
  /** 胶囊「逐处查看」:停到下一处(循环),把那一处滚到阅读位置(装饰带 data-agent-change,定位与大纲跳转同一套)。 */
  const onAgentReview = (): void => {
    const view = layer.getView()
    if (!view) return
    const c = nextAgentChange(view)
    const el = c ? bodyRef.current?.querySelector(`[data-agent-change="${c.id}"]`) : null
    if (el instanceof HTMLElement) revealBlockAtTop(el, 48)
  }
  /** 胶囊「全部撤回」:一次普通的用户编辑(进撤销栈),照常走防抖 + CAS 保存链。用户已改过的那几处不撤。 */
  const onAgentRevert = (): void => {
    const view = layer.getView()
    if (!view) return
    const { skipped } = revertAgentChanges(view)
    syncFromEditor()
    schedule()
    if (skipped) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('agentchg.skipped', { n: String(skipped) }) } }))
    }
  }
  /** 「转换为」:跨块选区逐块转换(B-05:此前只认 NodeSelection,多选时静默无效),单块走 applyTrigger。
   *  做不成(结构不允许)给一句提示,不再静默。 */
  const turnInto = (trig: Trigger, label: string): void => {
    let ok = true
    withBlocks(
      (view, r) => { ok = turnBlocksInto(view, r.from, r.to, trig) },
      (view, sel) => {
        // callout 单独处理(B-11):先摘 `[!type]` 令牌再整只转,否则令牌以字面漏进正文。
        const callout = turnCalloutInto(view, sel.from, sel.to, trig)
        if (callout != null) { ok = callout; return }
        // 代码块按行拆 / 包进容器(R-23):applyTrigger 按文本块走,会把代码换行压成空格、列表类静默无效、折叠令牌插进代码首行。
        if (sel.node.type.spec.code && codeBlockTurnInto(view, sel.from, trig)) return
        // applyTrigger 作用在光标所在文本块:先把光标落进节点首个文本块,再走 v3 同一套转换引擎。
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(sel.from + 1))))
        ok = applyTrigger(view, trig, null)
      },
    )
    if (!ok) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.turn.failed', { kind: label }) } }))
  }
  /** 「转换为 → 代码块 / 标注」(B-14):不是前缀型转换,各走 blockTurn 里的整块重写。 */
  const turnIntoSpecial = (kind: 'code' | 'callout', label: string): void => {
    let ok = true
    withBlocks(
      (view, r) => { ok = kind === 'code' ? turnRangeIntoCode(view, r.from, r.to) : turnIntoCallout(view, r.from, r.to, true) },
      (view, sel) => { ok = kind === 'code' ? turnCalloutInto(view, sel.from, sel.to, 'code') ?? turnRangeIntoCode(view, sel.from, sel.to) : turnIntoCallout(view, sel.from, sel.to, false) },
    )
    if (!ok) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.turn.failed', { kind: label }) } }))
  }

  /** 当前块 → Canvas 卡片。slash 落点是 TextSelection，块菜单落点是 NodeSelection；两条入口先
   *  在这里归一，再共用 blockToCard 的单事务搬迁与同一套几何/保存链。
   *  **卡里建卡 = 子卡**(2026-08-31 用户拍板:此前 slash 一律 unavailable、块菜单则默默建成顶层卡,
   *  两条入口自相矛盾)。层级写进 fm 的 tree,文档模式立刻呈现为缩进+框,画布模式是父卡右侧一支。 */
  type TurnItem = { k: BlockKind | 'section' | 'page'; icon: typeof Pilcrow; label: string; run: () => void }
  /** 「转换为 ›」子菜单的项。文字类转换对整张表静默无效(K-10):表格上不列出;「卡片」对不支持的节点不露入口。 */
  const turnIntoItems = (): TurnItem[] => {
    const view = layer.getView()
    if (!view) return []
    const out: TurnItem[] = []
    if (!isTableSelected(view)) {
      const item = (k: BlockKind, icon: typeof Pilcrow, key: string, run: (label: string) => void): void => { const label = t(key); out.push({ k, icon, label, run: () => run(label) }) }
      item('text', Pilcrow, 'unipage.menu.text', (l) => turnInto({ kind: 'text' }, l))
      item('h1', Heading1, 'unipage.menu.h1', (l) => turnInto({ kind: 'heading', level: 1 }, l))
      item('h2', Heading2, 'unipage.menu.h2', (l) => turnInto({ kind: 'heading', level: 2 }, l))
      item('h3', Heading3, 'unipage.menu.h3', (l) => turnInto({ kind: 'heading', level: 3 }, l))
      item('bullet', List, 'unipage.menu.bullet', (l) => turnInto({ kind: 'bullet' }, l))
      item('ordered', ListOrdered, 'unipage.menu.ordered', (l) => turnInto({ kind: 'ordered' }, l))
      item('task', ListTodo, 'unipage.menu.task', (l) => turnInto({ kind: 'task' }, l))
      item('quote', TextQuote, 'unipage.menu.quote', (l) => turnInto({ kind: 'quote' }, l))
      item('callout', Info, 'unipage.menu.callout', (l) => turnIntoSpecial('callout', l))
      item('fold', ChevronsDown, 'unipage.menu.fold', (l) => turnInto({ kind: 'fold' }, l))
      item('code', Code2, 'unipage.menu.code', (l) => turnIntoSpecial('code', l))
    }
    // 卡片也是块类型,放在「转换为」内与 /card 保持同一信息架构。
    const selection = view.state.selection
    if (selection instanceof NodeSelection && !['amadeusCanvasCard', 'amadeusColumnRow', 'amadeusColumnCell', 'list_item'].includes(selection.node.type.name)) {
      const $at = view.state.doc.resolve(selection.from)
      let inCell = false
      for (let depth = $at.depth; depth >= 1; depth--) if ($at.node(depth).type.name === 'amadeusColumnCell') inCell = true
      if (!inCell) out.push({ k: 'card', icon: StickyNote, label: t('unipage.menu.card'), run: () => withSelectedNode((current) => { makeCard(current) }) })
    }
    // 版块(方向 B):顶层块 / 跨块选区 → 装进 1 栏版块;块在普通分栏里 → 整行转成版块;已在版块里不列
    const sectionTarget = sectionTurnTarget(view)
    if (sectionTarget) out.push({ k: 'section', icon: LayoutPanelTop, label: t('unipage.menu.section'), run: () => turnIntoSection() })
    // 页面(Notion Turn into › Page):放最后;表格格子里、分栏行 / 卡片容器本身不列。
    if (!readOnly && planTurnIntoPage(view.state, pageRangeOf(view))) out.push({ k: 'page', icon: FileText, label: t('turnpage.menu'), run: () => turnIntoPage(true) })
    return out
  }
  /** 搜索格里的「转换为」组:同子菜单那几项,别名借斜杠菜单的(拼音 / 英文),行尾同样标键位。 */
  const SLASH_KEY_OF: Record<string, string> = { bullet: 'ul', ordered: 'ol', task: 'todo' }
  const menuSearchTurnItems = (): MenuSearchItem[] => {
    if (!menuQuery.trim()) return []
    const group = t('unipage.menu.turnInto')
    return turnIntoItems().map(({ k, icon: Icon, label, run }) => ({
      key: `turn:${k}`, label, icon: <Icon size={13} />, hint: turnKeyHint(k), run,
      aliases: [`${group} ${label}`, ...(SLASH_ITEMS.find((it) => it.key === (SLASH_KEY_OF[k] ?? k))?.kw ?? '').split(' ').filter(Boolean)],
    }))
  }
  /** 搜索格里的「颜色」组:整块文字色 / 背景色(同「颜色 ›」调色板的预设,标注只有背景);画布卡片不在这里。 */
  const menuSearchColorItems = (): MenuSearchItem[] => {
    const view = layer.getView()
    if (!view || !menuQuery.trim()) return []
    const targets = colorTargetsOf(view.state, layer.topRangeOf(view))
    if (!targets.length) return []
    const apply = (patch: { fg?: string; bg?: string }): void => {
      setBlockMenu(null)
      const v = layer.getView()
      if (!v || !v.editable || !restoreMenuTarget(v)) return
      const tr = blockColorTr(v.state, colorTargetsOf(v.state, layer.topRangeOf(v)), patch)
      if (tr) dispatchBlockColor(v, tr)
      v.focus()
    }
    const chip = (swatch: string): ReactNode => <i className="ubm-color-chip" style={{ background: swatch }} />
    const out: MenuSearchItem[] = []
    if (!onlyCallouts(targets)) {
      for (const c of BLOCK_TEXT_COLORS) {
        const name = t(c.nameKey)
        out.push({ key: `fg:${c.v}`, label: t('ubm.search.fg', { name }), icon: chip(c.swatch), aliases: [name, 'text color 文字颜色 字色'], run: () => apply({ fg: c.v }) })
      }
    }
    for (const c of BLOCK_BG_COLORS) {
      const name = t(c.nameKey)
      out.push({ key: `bg:${c.v}`, label: t('ubm.search.bg', { name }), icon: chip(c.swatch), aliases: [name, 'background color 背景颜色 底色'], run: () => apply({ bg: c.v }) })
    }
    return out
  }
  /** 转成页面的跨块范围:折起的标题连同藏着的小节一起走(同「移动到…」)。 */
  const pageRangeOf = (view: EditorView): { from: number; to: number } | null => {
    const r = layer.topRangeOf(view)
    return r && { from: r.from, to: withFoldedSections(view.state, r.from, r.to) }
  }
  /** 「转换为 › 页面」/ ⌘⌥9:选中的块搬进本笔记 .fd 里的一篇新子页面,原处留一行页面行(turnIntoPage.ts)。
   *  先建子页面(带内容、仅新建)落盘成功,再换原处;期间原处被改过就只建不删。 */
  const turnIntoPage = (fromMenu: boolean): void => {
    if (fromMenu) setBlockMenu(null)
    const view = layer.getView()
    if (!view) return
    if (readOnly || pipe.readOnly || readingRef.current) return
    if (fromMenu && !restoreMenuTarget(view)) return
    const plan = planTurnIntoPage(view.state, pageRangeOf(view))
    if (!plan) {
      emitAmadeusToast({ text: translate('turnpage.unavailable') })
      view.focus()
      return
    }
    const store = scoped
    const root0 = store.getState().vaultRoot
    void runTurnIntoPage({
      view,
      plan,
      parent: path,
      childDir: fdDirOf(path),
      serialize: (c) => hostApi.current?.serializeMd(c) ?? null,
      pages: [...store.getState().pages].sort(),
      createChild: (name, body) => store.getState().createChildNote(path, name, { body }),
      readText: async (p) => (await amadeus.readTextFile?.(p)) ?? null,
      flush: (p) => flushUnifiedPath(p, true),
      dirty: (p) => hasDirtyUnifiedPath(p),
      trash: (p) => store.getState().deletePage(p),
      rebirth: async (p, text) => {
        if ((await birthNoteFile(p, { initial: text })) !== 'created') return false
        await store.getState().syncFdChildren(path)
        return true
      },
      notify: (text, action) => emitAmadeusToast({ text, action }),
      open: (p) => { void store.getState().loadPage(p) },
      changed: () => { syncFromEditor(); schedule() },
      alive: () => store.getState().vaultRoot === root0,
      retarget: (child, moved) => retargetBacklinks(path, child, moved, [...store.getState().pages].sort(), root0),
      restore: (notes) => restoreBacklinks(notes, root0),
    })
    view.focus()
  }
  /** ⌘⌥ 数字(Notion 键位,notionKeys.ts):跨块选区 / 块选中走「转换为」菜单同一条;文字光标转光标所在的块 ——
   *  文字类同斜杠菜单的转换(applyTrigger,光标留在原处),代码块先选中所在块再走菜单那条。 */
  const keyTurn = (kind: TurnKey): void => {
    const view = layer.getView()
    if (!view || readOnly || pipe.readOnly || readingRef.current) return
    if (kind === 'page') { turnIntoPage(false); return }
    const label = translate(`unipage.menu.${kind}`)
    const sel = view.state.selection
    const trig: Trigger | null = kind === 'text' ? { kind: 'text' } : kind === 'h1' ? { kind: 'heading', level: 1 } : kind === 'h2' ? { kind: 'heading', level: 2 }
      : kind === 'h3' ? { kind: 'heading', level: 3 } : kind === 'task' ? { kind: 'task' } : kind === 'bullet' ? { kind: 'bullet' }
        : kind === 'ordered' ? { kind: 'ordered' } : kind === 'fold' ? { kind: 'fold' } : null
    if (!layer.topRangeOf(view) && !(sel instanceof NodeSelection)) {
      if (trig && sel.$from.parent.isTextblock && !sel.$from.parent.type.spec.code) {
        if (!applyTrigger(view, trig, null)) emitAmadeusToast({ text: translate('mdblock.turn.failed', { kind: label }) })
        else { syncFromEditor(); schedule() }
        view.focus()
        return
      }
      const at = layer.caretBlock(view)
      if (at == null) return
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)))
    }
    if (trig) turnInto(trig, label)
    else turnIntoSpecial('code', label)
  }
  /** ⌘⇧U:在 `.fd` 子页面里回父页(`甲.fd/乙.md` → `甲.md`)。父页不在了 → 放行。 */
  const goParentPage = (): boolean => {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    if (!isFdDir(dir)) return false
    const parent = noteOfFd(dir)
    if (!scoped.getState().pages.includes(parent)) return false
    void scoped.getState().loadPage(parent)
    return true
  }
  notionKeyHooks.current = {
    turn: keyTurn,
    foldAllToggle: () => {
      const view = layer.getView()
      if (!view) return
      const tr = foldAllToggleTr(view.state)
      if (tr) view.dispatch(tr.scrollIntoView())
    },
    goParent: goParentPage,
  }
  /** 「转换为 → 版块」作用在哪:wrap = 一段顶层块;row = 块所在的普通分栏行。 */
  const sectionTurnTarget = (view: EditorView): { wrap: { from: number; to: number } } | { row: number } | null => {
    const r = layer.topRangeOf(view)
    const sel = view.state.selection
    const range = r ?? (sel instanceof NodeSelection ? { from: sel.from, to: sel.to } : null)
    if (!range) return null
    const rowPos = columnRowOf(sel)
    if (rowPos != null) {
      const row = view.state.doc.nodeAt(rowPos)
      return row && !isSectionRow(row) && row.childCount <= 4 ? { row: rowPos } : null
    }
    return canWrapInSection(view.state, range.from, range.to) ? { wrap: range } : null
  }
  const turnIntoSection = (): void => {
    setBlockMenu(null)
    const view = layer.getView()
    if (!view || !restoreMenuTarget(view)) return
    const target = sectionTurnTarget(view)
    const ok = !!target && ('row' in target ? rowToSection(view, target.row) : wrapInSection(view, target.wrap.from, target.wrap.to))
    if (!ok) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.turn.failed', { kind: translate('unipage.menu.section') }) } }))
    view.focus()
  }
  /** 当前块的类型(行尾灰字 + 子菜单打勾);跨块选区不止一种类型 → null。 */
  const turnIntoCurrent = (): BlockKind | null => {
    const view = layer.getView()
    if (!view || layer.topRangeOf(view)) return null
    const sel = view.state.selection
    if (!(sel instanceof NodeSelection)) return null
    // 把手选中的是列表项(list_item)本身:待办看它自己的 checked,有序 / 无序看父列表
    if (sel.node.type.name === 'list_item') return sel.node.attrs.checked != null ? 'task' : sel.$from.parent.type.name === 'ordered_list' ? 'ordered' : 'bullet'
    return blockKindOf(sel.node)
  }
  const makeCard = (view: EditorView): boolean => {
    const unavailable = (): false => {
      window.dispatchEvent(new CustomEvent('amadeus:toast', {
        detail: { text: translate('unipage.toast.cardUnavailable') },
      }))
      return false
    }
    if (!(view.state.selection instanceof NodeSelection)) {
      const { $from } = view.state.selection
      // 块菜单对 list_item 本就隐藏 Card；slash 也必须同规，不能悄悄把整份父列表搬成一张卡。
      for (let depth = $from.depth; depth >= 1; depth--) {
        if ($from.node(depth).type.name === 'list_item') return unavailable()
      }
      // 容器一律在这一行认:doc / 分栏 cell / **卡片**。少了卡片那一项时,光标在卡内的 slash 会
      // 一路走到卡节点自己身上,blockToCard 对卡片返回 null → 用户看到的就是「forbidden」。
      let depth = $from.depth
      while (depth >= 1 && !['doc', 'amadeusColumnCell', 'amadeusCanvasCard'].includes($from.node(depth - 1).type.name)) depth--
      if (depth < 1) return false
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, $from.before(depth))))
    }
    // 父卡 = 选中块的直接容器(两条入口归一之后,块菜单那条也自动吃到子卡语义)。
    const sel = view.state.selection as NodeSelection
    const $at = view.state.doc.resolve(sel.from)
    const host = $at.depth >= 1 ? $at.node($at.depth) : null
    const parent = host?.type.name === 'amadeusCanvasCard' ? String(host.attrs.anchor) : ''
    // 层级的真源是磁盘那行,**现读**(canvasDoc 是渲染期的 memo,慢一拍;setCanvasTree 又是整表替换,
    // 拿陈的当基底会把这期间别处写进去的父子关系抹掉)。
    const tree = rawTree(parseCanvasJson(canvasLineOf(pipe.fm))?.tree)
    let count = 0
    view.state.doc.forEach((node) => { if (node.type.name === 'amadeusCanvasCard') count++ })
    // 子卡摆在父卡右侧、按已有兄弟错开;自由卡照旧排在主卡右侧的队列里。
    const px = parent ? (Number(host!.attrs.x) || 0) + (Number(host!.attrs.w) || CARD_W) + 80 : canvasMain.x + canvasMain.w + 80
    const py = parent ? (Number(host!.attrs.y) || 0) + childrenOf(tree, parent).length * 72 : canvasMain.y + count * 72
    const made = blockToCard(view, Math.round(px), Math.round(py), parent ? { parent, tree } : undefined)
    if (!made) return unavailable()
    pipe.ownedCards.add(made)
    syncFromEditor()
    schedule()
    // ⚠️ 顺序:层级必须写在 syncFromEditor **之后** —— 它会按 doc 重写整行 canvas,先写就被盖掉。
    // ponytail: 这一笔走宿主的 setCanvasTree 而不是舞台的 writeFm,所以撤销时是「卡片先回退、
    //   tree 里那条悬空一瞬、下一次派生剪掉」(悬空父到处都按「没有爹」处理,不会画错)。
    //   要做到卡与层级一次 Cmd+Z 齐退,得给舞台开一条命令式接缝,不值。
    // ⚠️ 写基底**再读一次**(不是上面那份 tree):syncFromEditor 刚跑过一次派生,那一步会剪掉
    //    悬空的层级条目 —— 拿派生前的快照当基底,等于把刚被剪掉的垃圾原样写回去。
    if (parent) setCanvasTree(setParent(rawTree(parseCanvasJson(canvasLineOf(pipe.fm))?.tree), made, parent))
    if (!canvasModeRef.current && !parent) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.cardMade') } }))
    }
    return true
  }

  // ── 写盘安全(评审 2026-09-27 波次 0a:D-03 / D-04 / G1-01)。这几件被 writeNow 调用,但**刻意放在它前面**
  //    (writeFailures.test 把 writeNow 那段源码切出来单独求值,这几件在测试里是注入的桩)。

  /** 本实例相对基线(lastSaved)**有没有用户自己的改动**:fm 逐字相同,且正文 = 编辑器对基线的规范化结果 → 没有。
   *  用途:CAS 拒写时「让位回灌」还是「本地胜 + 保全」、卸载冲洗要不要写、押后回灌时 pending 是不是只因规范化。
   *  判不出来(编辑器不在 / 有分栏画布结构键 —— 那两类的 parse 带折叠副作用,不拿来空跑)一律按「有改动」:
   *  宁可多出一份冲突副本,也不把用户的字当规范化噪音让掉。
   *  基线的规范化结果按「编辑器实例 + 基线原文」缓存一格:连打期间每一跳草稿都会问到这里,大笔记整篇重解析一次要几百毫秒起。 */
  const [canonMemo] = useState(createCanonicalMemo)
  const isPristine = (): boolean => {
    const base = splitFm(pipe.lastSaved)
    // 同篇另一个实例正替两边写的 fm 补丁不算本实例的改动(G1-02 返修,见 Pipe.peerPatch)—— 只豁免那一份补丁。
    if (base.fmText !== pipe.fm && (pipe.peerPatch == null || patchFm(base.fmText, pipe.peerPatch) !== pipe.fm)) return false
    if (base.body === pipe.body) return true
    if (layoutLineOf(pipe.fm) != null || canvasLineOf(pipe.fm) != null) return false
    const canon = canonMemo.get(hostApi.current, base.body)
    return canon != null && canon === pipe.body
  }
  /** 回灌入口(住在下面的回灌 effect 里,按路径重装);CAS 让位与同窗通知从这里进。 */
  const reconcileRef = useRef<(() => void) | null>(null)
  const reconcileNow = (): void => { reconcileRef.current?.() }
  const [saveFailed, setSaveFailed] = useState(false)

  /** 盘上那版要被本地版本盖掉 → 先落冲突副本(与云同步同名)+ error 级提示。写不进去就抛,writeNow 据此不写。 */
  const preserveExternal = async (content: string): Promise<void> => {
    const fp = textFingerprint(content)
    if (pipe.preserved.has(fp)) return
    const copy = await writeConflictCopy(path, toDisk(content, pipe.eol))
    pipe.preserved.add(fp)
    // 被盖掉的那一版是 Tangu 写的(归属账本核得上内容,评审 G3-05)→ 提示点名 Tangu。CAS 拒写与打字中回灌两条路都在这里汇合。
    toastConflictCopy(path, copy, !pipe.readOnly && claimAgentWrite(agentAbsPath, content))
    void scoped.getState().refreshPages() // 副本是新文件:树 / 补全要看得见它
  }

  /** 这篇在盘上没了(别处删除 / 挪走,或在途的 CAS 写撞上删除),手里还有没落盘的字(评审 G1-08 返修 P0):按冲突副本的命名
   *  另存一份 —— 持久、树里看得见,不是 8 秒就消失的提示里的一个按钮;提示「已另存为 X」。按实例各存各的(同篇双开两边的字
   *  各落各的副本)。绝不写回旧路径(复活幽灵文件),也不存旧路径草稿(孤儿,同名新笔记会误弹恢复)。
   *  副本写不进去就抛:调用方按写失败处理 / 退回剪贴板提示。 */
  const rescueUnsaved = async (text: string): Promise<void> => {
    const copy = await writeConflictCopy(path, toDisk(text, pipe.eol))
    toastRescued(path, copy)
    void scoped.getState().refreshPages() // 副本是新文件:树 / 补全要看得见它
  }
  /** 文件没了之后(pipe.gone)用户又打的字:退休 / 卸载时再另存一份(内容不同 = 新副本,前一份是它的子集)。 */
  const rescueMore = (): void => {
    if (pipe.gone == null || pipe.readOnly) return
    syncFromEditor()
    const text = composeFm(pipe.fm, pipe.body)
    if (text === pipe.gone) return
    pipe.gone = text
    void rescueGone(text)
  }
  /** 同上,带兜底:副本也写不进去 → 本机草稿(旧路径上,持久;宁可多一份可能用不上的草稿也不丢字)+ 剪贴板提示。 */
  const rescueGone = async (text: string): Promise<void> => {
    try {
      await rescueUnsaved(text)
    } catch {
      stashDraft(vaultRoot, pipe.draftPath ?? path, text, pipe.lastSaved, pipe.slot, pipe.stashed)
      toastGoneUnsaved(path, text)
    }
  }

  /** 盘上那版(theirs,内存形;theirsRaw = 盘上原字节,认 Tangu 用)离开了本实例的基线、本实例手里又有没落盘的字 ——
   *  CAS 拒写(writeNow)与打字中回灌(回灌 effect)两条路在这里先试三方合并,合不拢才走「本地胜 + 冲突副本」
   *  (2026-11-14:两台设备改同一篇的不同段落,不该出冲突副本)。
   *  'merged' = 已装进编辑器(pipe.fm / body 已是合并结果),调用方把基线换成 theirs、带着它的 CAS 写下去;
   *  'later'  = 合得拢,但此刻正在输入法组字 —— 不往编辑器里派事务(typingGuard 顶注那条 bug),交给回灌等静默后再合
   *             (只有 canDefer 才给:严格冲洗等不了);
   *  null     = 合不拢 / 装不进,调用方照旧本地胜 + 冲突副本。
   *  ⚠️ 基线必须是编辑器内容的祖先:待保全的外部版本(unpreserved)还在 / foreignBase = 本地胜(或恢复了基于别的版本的
   *     草稿)把 lastSaved 挪到了编辑器从没含过的那版,拿它当基线「合」= 悄悄撤销那版的改动,一律不合。
   *  ⚠️ 合并的事务不进撤销栈,Milkdown 监听器排着的回调还是合并前的 doc:置 listenerStale,onEditorChange 改取此刻的 doc。
   *  ⚠️ 从拉平编辑器到 applyBody 之间不许有 await:中间落下的击键会被合并结果盖掉。
   *  ⚠️ 装不进就原样退回,绝不 setEditorKey 重建:写盘不在回灌冻结期里,旧 doc 的终末快照会盖回 pipe.body。 */
  const mergeIntoEditor = (theirs: string, theirsRaw: string, canDefer: boolean): 'merged' | 'later' | null => {
    if (pipe.readOnly || pipe.dead || pipe.unpreserved != null || pipe.foreignBase) return null
    const host = hostApi.current // 源码模式(textarea 才是真源)/ 编辑器不在 = null:不合
    if (!host) return null
    syncFromEditor() // 合的是编辑器**此刻**的内容(在途写盘期间落下的击键也算)
    const merged = mergeUnsavedEdits(pipe.lastSaved, composeFm(pipe.fm, pipe.body), theirs)
    if (merged == null) return null
    if (isComposing()) return canDefer && reconcileRef.current ? 'later' : null
    const { fmText, body } = splitFm(merged)
    const prevFm = pipe.fm
    const bodyChanged = body !== pipe.body
    let agent = false
    pipe.fm = fmText // fold 闭包现读 pipe.fm:必须先于 applyBody 的重 parse(同回灌)
    if (bodyChanged) {
      // 归属(G3-03):别处那版是 Tangu 写的 → 并进来的那几处按 Tangu 的改动标出来(编辑器里的差异正是 theirs 带来的)。
      agent = claimAgentWrite(agentAbsPath, theirsRaw)
      const owned = new Set(pipe.ownedCards)
      pipe.ownedCards.clear() // 归属集合按 parse 世代重建(同回灌)
      if (!host.applyBody(body, agent)) {
        pipe.fm = prevFm
        pipe.ownedCards = owned
        return null
      }
      pipe.body = body
      pipe.listenerStale = true
    }
    pipe.peerPatch = null // 基线换成了盘上那版:同篇写者替我们写的 fm 补丁已在里面
    setFmVer((v) => v + 1)
    if (bodyChanged || fmText !== prevFm) toastMergedRemote(path, agent)
    return 'merged'
  }

  /** 挪动 IPC 落定后放手(lifecycle.holdUnifiedPath;按住期间 writeNow 一个字都不写)。没挪成 → 有待写就照旧写原路径。
   *  挪成了 → 本实例退休,按住期间打的字交接到新路径:主进程已按新位置改写过这篇的图片 / 附件引用与 [[链接]],拿手里的
   *  正文直接写 = 把改写盖回去(图又裂),所以与盘上那版按行三方合并(基线 = 挪之前落盘的那版)再比对交换写。
   *  交接排在 pipe.chain 上、动 I/O 之前先同步存一份新路径草稿(Codex 复核 P0:严格冲洗 / 卸载 / 重载都得等得到它、
   *  丢不了字)。按住期间回灌登记的待保全外部版本(unpreserved)照 writeNow 的规矩先另存。合不拢 / 一直被抢写 → 全文
   *  另存冲突副本:它的引用按原文件夹写,单篇挪动落在原路径旁(那里图打得开,Codex 复核 P1),文件夹改名(原夹已没了)
   *  落在新路径旁。调用方 await 完才改指(新路径的实例一挂载就读盘)。卸载了的实例也走这里(句柄在按住时取好)。 */
  const handOver = (movedTo?: string, wholeFolder = false): Promise<void> => {
    pipe.held = Math.max(0, (pipe.held ?? 0) - 1)
    if (pipe.readOnly || pipe.retired) return Promise.resolve()
    if (!movedTo) {
      if (!pipe.held && pipe.pending) void writeNow() // 别的挪动还按着(同一篇连拖两次)就接着等它
      return Promise.resolve()
    }
    pipe.retired = true // 旧路径已经没了:此后一个字都不写它;随后 remapScopePaths 的 retire(movedTo) 见已退休,不再存草稿
    syncFromEditor()
    const text = composeFm(pipe.fm, pipe.body)
    let draft: UnsavedDraft | null = null
    let caret: MoveSnapshot['caret']
    pipe.moveHandoff = registerMoveHandoff(vaultRoot, scope, movedTo, pipe.lastSaved, () => {
      syncFromEditor()
      const v = layer.getView()
      if (v && !v.isDestroyed) {
        const active = document.activeElement
        const focused = v.hasFocus() || (!!caret?.focused && (!active || active === document.body))
        caret = { anchor: v.state.selection.anchor, head: v.state.selection.head, focused }
      }
      return { text: composeFm(pipe.fm, pipe.body), caret }
    }, (latest, base) => {
      if (latest == null && draft != null) clearDraft(vaultRoot, movedTo, draft, pipe.slot)
      if (latest != null) draft = stashDraft(vaultRoot, movedTo, latest, base, pipe.slot, draft) ?? draft
    })
    const settle = (): void => { // 按住期间卸载冲洗存在旧路径上的那份草稿:交接落定就是孤儿
      if (pipe.stashed != null) clearDraft(vaultRoot, pipe.draftPath ?? path, pipe.stashed, pipe.slot)
      pipe.stashed = null
    }
    if (text === pipe.lastSaved) {
      settle()
      return Promise.resolve()
    }
    const initialDraft = stashDraft(vaultRoot, movedTo, text, pipe.lastSaved, pipe.slot, draft)
    draft = initialDraft
    // ponytail: 文件夹改名时合不拢的副本落在新路径旁,指向夹外再绕回原夹的写法(`../A/x.png`)在副本里会断(字不丢);要堵得给副本也跑一遍引用改写。
    const copyBeside = wholeFolder ? movedTo : path
    // 每次落笔前核库根(Codex 复核 P0):标签在交接途中关掉,实例就出了登记处,换库屏障等不到它 —— 库根换了就不写,
    // 草稿记在旧库的新路径上(同 retire 的换库分支)。
    const sameVault = (): boolean => (scoped.getState().vaultRoot ?? null) === (vaultRoot ?? null)
    const io = async (): Promise<void> => {
      try {
        if (!sameVault()) return
        if (pipe.unpreserved != null && pipe.unpreserved !== text) {
          toastConflictCopy(movedTo, await writeConflictCopy(copyBeside, toDisk(pipe.unpreserved, pipe.eol)))
        }
        pipe.unpreserved = null
        const ours = toDisk(text, pipe.eol)
        const base = toDisk(pipe.lastSaved, pipe.eol)
        for (let i = 0; i < 3; i++) {
          const theirs = await amadeus.readTextFile(movedTo)
          const merged = theirs == null ? null : mergeMovedText(base, ours, theirs)
          if (merged == null) break
          if (!sameVault()) return
          const r = await amadeus.writeTextFile(movedTo, merged, { base: textFingerprint(theirs!) })
          if (!r || r.ok !== false) {
            pipe.moveHandoff?.acknowledge(text, fromDisk(merged).text)
            if (initialDraft) clearDraft(vaultRoot, movedTo, initialDraft, pipe.slot)
            settle()
            return
          }
          if (r.current == null) break // 新路径也没了
        }
        if (!sameVault()) return
        toastRenameCopy(movedTo, await writeConflictCopy(copyBeside, ours), true)
        if (initialDraft) clearDraft(vaultRoot, movedTo, initialDraft, pipe.slot)
        settle()
        void scoped.getState().refreshPages() // 副本是新文件:树 / 补全要看得见它
      } catch (e) {
        toastSaveFailed(movedTo, e) // 新路径草稿已在(上面先存的):打开它时提示恢复
      }
    }
    const task = pipe.chain.then(io, io)
    pipe.chain = task.catch(() => {})
    return task
  }

  const stashBeforeWrite = (text: string): void => {
    const saved = stashDraft(vaultRoot, pipe.draftPath ?? path, text, pipe.lastSaved, pipe.slot, pipe.stashed,
      recoveryOpen.current ? undefined : 'keep-both')
    if (!saved) return
    if (saved.slot) pipe.slot = saved.slot
    pipe.stashed = saved
  }
  /** 写失败(D-04):首次即提示 + 「未保存」条;按退避补写;草稿同步存进本机(渲染层随时可能被关)。 */
  const noteWriteFailed = (error: unknown): void => {
    // 已退休(在途那发写在删除 / 移动之后才失败):路径已不归本实例,存草稿 = 旧路径上的孤儿(收口 N-5,同卸载冲洗)。
    if (!pipe.retired) {
      stashBeforeWrite(composeFm(pipe.fm, pipe.body))
    }
    if (!pipe.failed) {
      pipe.failed = true
      setSaveFailed(true)
      toastSaveFailed(path, error)
    }
    if (pipe.retryTimer || pipe.dead || pipe.retired) return // 已卸载:草稿在本机,下次打开提示恢复
    const delay = SAVE_RETRY_MS[Math.min(pipe.retryN, SAVE_RETRY_MS.length - 1)]
    pipe.retryN++
    pipe.retryTimer = setTimeout(() => {
      pipe.retryTimer = null
      if (pipe.dead || pipe.retired || !pipe.pending) return
      if (pipe.reconcileBusy) return // 回灌收尾会补发(押后回灌 × 冻结保存的互斥契约)
      void writeNow()
    }, delay)
  }

  /** 本地与盘上重新一致:清失败态、退避计时与本实例存下的草稿。不只写成功才会一致 —— 写失败期间用户把改动
   *  撤回到盘上那版,也就没有「未保存」可言了;不收的话条一直挂着,切走再回来还提示恢复用户亲手删掉的字。
   *  `written` = 写成功时这次落盘的内容:草稿只在盘上已覆盖它时删(草稿就是这份,或这份就是此刻的全文)。
   *  在途那发 ack 时本地已走到后面(返修 R1:撤回后卸载冲洗存的草稿)→ 草稿比盘上新,留给排在后面的那发写。 */
  const settleUnsaved = (written?: string): void => {
    if (pipe.retryTimer) {
      clearTimeout(pipe.retryTimer)
      pipe.retryTimer = null
    }
    pipe.retryN = 0
    if (pipe.failed) {
      pipe.failed = false
      setSaveFailed(false)
    }
    // 只删**本实例存的**那份(别的会话留下、恢复条还在等用户决定的草稿不碰)。
    if (pipe.stashed && (written == null || pipe.stashed.text === written || composeFm(pipe.fm, pipe.body) === written)) {
      if (clearDraft(vaultRoot, pipe.draftPath ?? path, pipe.stashed, pipe.slot)) pipe.stashed = null
    }
  }

  /** 写成功:收掉「未保存」;通知同窗同路径的其它实例回灌(G1-01,跨窗那半在主进程)。 */
  const noteWriteOk = (written: string): void => {
    pipe.peerPatch = null // 自己写成功:盘上 fm 已是本实例的,别人的补丁记录作废
    pipe.wrote = true
    settleUnsaved(written)
    announceUnifiedWrite(path, pipe)
  }

  const writeNow = (strict = false): Promise<void> => {
    if (pipe.readOnly) return Promise.resolve() // 只读实例:唯一的写盘出口在此封死(见 readOnly prop 注)
    const step = async (): Promise<void> => {
      let conflicts = 0
      while (!pipe.retired) {
        // 挪动 IPC 在途:旧路径随时会没,写上去 = ENOENT → 原文件夹里生出冲突副本。不写,字留到放手时交接。
        // 严格冲洗(切号屏障)要的是「全落盘」,按住时做不到就拒绝。
        if (pipe.held) {
          if (strict && composeFm(pipe.fm, pipe.body) !== pipe.lastSaved) throw new Error('The note is being moved')
          return
        }
        const text = composeFm(pipe.fm, pipe.body) // 执行时 compose:链上永远写「此刻」的状态
        if (text === pipe.lastSaved) {
          pipe.pending = false
          settleUnsaved() // 撤回到了盘上那版 / 别人写的正是这份:没有待写的了
          return
        }
        let res: void | TextWriteResult
        const sentBase = pipe.lastSaved // 这发写的 CAS 基线;await 期间被回灌挪动过就不拿它当合并基线
        try {
          // 要盖掉的盘上版本还没保全(打字中外部改动 / CAS 拒写后本地胜)→ 先落冲突副本;落不下就当写失败,不许覆盖。
          if (pipe.unpreserved != null && pipe.unpreserved !== text) await preserveExternal(pipe.unpreserved)
          pipe.unpreserved = null
          // 比对交换写(G1-01):带上「我以为盘上是什么」的指纹。支持的宿主盘上不符就拒写、回现文;
          // 不支持的宿主忽略它照旧写、回 void(= 写成了)。
          // D-19:正文与 CAS 基线都按磁盘行尾(基线必须是盘上字节的指纹,否则 CRLF 笔记每次写都被拒)。
          res = await amadeus.writeTextFile(path, toDisk(text, pipe.eol), { base: textFingerprint(toDisk(pipe.lastSaved, pipe.eol)) })
        } catch (error) {
          pipe.pending = true // 写失败保留草稿;严格切号屏障必须拒绝,不能随后 retire 丢掉待写内容。
          noteWriteFailed(error)
          if (strict) throw error
          return // 普通自动保存:退避重试 / 恢复信号 / 下一次编辑 / 卸载再试。
        }
        if (res && res.ok === false && res.current == null) {
          // 文件已经不在了(Codex 复核 inst P0-2:这发写发出之后被别处删除 / 挪走,删除通知还在路上)。宿主没写,本实例也
          // 再不许写这个路径(会重建幽灵文件):退休,没落盘的全文另存为冲突副本并提示。删除通知随后到 retire 时见已退休就不重复。
          if (!pipe.retired) {
            pipe.retired = true
            pipe.pending = false
            syncFromEditor()
            pipe.gone = composeFm(pipe.fm, pipe.body)
            await rescueGone(pipe.gone)
          }
          return
        }
        if (res && res.ok === false && res.current != null) {
          // CAS 拒写:盘上已不是本实例的基线 —— 同篇的另一个实例 / 窗口,或外部写者刚写过。
          const cur = fromDisk(res.current)
          pipe.eol = cur.eol
          const current = cur.text
          if (current === text) {
            pipe.lastSaved = text // 殊途同归:别人写的正是这份
            pipe.foreignBase = false
            continue
          }
          if (++conflicts > 3) {
            // 每轮都被拒 = 有人在持续写,或宿主写入时改写了内容;别无限循环地出副本,按写失败退避。
            const error = new Error('The note kept changing on disk while saving')
            pipe.pending = true
            noteWriteFailed(error)
            if (strict) throw error
            return
          }
          if (isPristine()) {
            // 本实例没有用户自己的改动(正文只是编辑器对旧基线的规范化):让位,走回灌吃盘上版本,不写不出副本。
            pipe.pending = false
            reconcileNow()
            return
          }
          // 两边改的不是同一处:三方合并装进编辑器,基线换成盘上那版,下一圈带着它的 CAS 把合并结果写下去。
          if (pipe.lastSaved === sentBase) {
            const merged = mergeIntoEditor(current, res.current, !strict)
            if (merged === 'later') {
              // 正在输入法组字:交给回灌(等组字结束 → 重读 → 同一个合并),写盘随回灌收尾补发。
              pipe.pending = true
              reconcileNow()
              return
            }
            if (merged === 'merged') {
              pipe.lastSaved = current
              continue
            }
          }
          // 本地胜(拍板 #6):盘上那版登记为待保全,换基线再写一轮 —— 循环开头先落副本。
          // 基线从此不是编辑器内容的祖先(foreignBase):这一版写成功之前,哪条路都不许再拿它合并。
          pipe.foreignBase = true
          pipe.unpreserved = current
          pipe.lastSaved = current
          continue
        }
        pipe.lastSaved = text
        pipe.foreignBase = false
        scoped.getState().bumpLinkGraph() // v4 自写账本不经 store 的 save → 反链/图谱/![[嵌入]] 只能靠这一声
        // 只有「写的就是此刻的状态」才算清账(Codex A9):await 期间落进来的新编辑不能被
        // 旧写入顺手抹掉 dirty 标志,否则回灌会把脏编辑器当干净实例覆盖。
        if (composeFm(pipe.fm, pipe.body) === text) pipe.pending = false
        noteWriteOk(text)
        // 严格落盘同时排尽在途 I/O 期间新增的编辑;否则 pending=true 也会被成功 ack 后退休。
        if (!strict) return
      }
    }
    // 这一轮在跑的全程(含 compose 之后、写之前的保全副本那一段)计入 pipe.writing,卸载冲洗据此不做同步的「没有待写」判定。
    const run = async (): Promise<void> => {
      pipe.writing++
      try {
        await step()
      } finally {
        pipe.writing--
      }
    }
    const task = pipe.chain.then(run, run)
    pipe.chain = task.catch(() => {}) // 失败对本次调用可见,但不能毒死后续重试的串行链。
    return task
  }

  /** 从编辑器 doc 派生 layout + canvas 进 fm(两者的真源都是 doc,Codex A13);仅可视模式有 view。
   *  ⚠️ 两个结构键各自独立判定后**合并成一次** setAmadeusStructure。早先写成 if/else-if 阶梯
   *  (先 layout、else 才轮到 canvas)时有个必现雷:一篇曾经有分栏、后来被解散的笔记 sawRows 恒 true,
   *  阶梯永远停在 layout 分支,画布的任何改动从此再也写不进 fm。结构键之间没有优先级,别再串成阶梯。 */
  const deriveFmFromDoc = (): void => {
    const v = liveView() // 源码模式:结构键的真源是 textarea 里的 fm,隐藏的旧 doc 不许派生回去(C-06)
    if (!v) return
    const storedLayout = layoutLineOf(pipe.fm)
    const json = deriveLayoutJson(v.state.doc)
    // layout 三分支:派生出行 → 用派生值;没派生出来但本实例**确实渲染过行** → 用户解散了,剥掉;
    // 折叠从未成功(缺锚/错位)或行本身非法 → 逐字保留(fail-closed,Codex 终审 P0/共1)。
    let layoutVal = storedLayout
    if (json != null) {
      layoutVal = json
      pipe.sawRows = true
    } else if (pipe.sawRows && storedLayout != null && parseLayoutJson(storedLayout) != null) {
      layoutVal = null
    }
    // 画布:cards 段的真源 = doc 里的卡片节点,mode/main/elements/未知键从磁盘那行原样搬(canvas.ts
    // 顶注的「组装点唯一」)。**懒物化**与「折叠没成功就逐字保留」两条都在 deriveCanvasJson 里。
    const canvasVal = deriveCanvasJson(
      v.state.doc,
      canvasLineOf(pipe.fm),
      modeTouched.current ? (canvasModeRef.current ? 'canvas' : 'doc') : null, // 见 modeTouched 的告警
      pipe.ownedCards,
    )
    const before = canvasLineOf(pipe.fm)
    pipe.fm = setAmadeusStructure(pipe.fm, layoutVal, canvasVal)
    // ⚠️ canvas 行**真变了**才推版本。舞台的 elements/tree 两个 prop 都来自 `canvasDoc`(canvasLine
    //    的 memo),而这个函数只改 pipe.fm、本身不触发任何重渲染 —— 少这一句的实测表现是:
    //    删掉/收回中间那张卡后,层级线仍按旧 tree 去找那张卡的盒子、两端双双解析失败,线全没了
    //    且再也不回来(4 秒后、手动扰动 DOM 之后仍是 0 条)。
    //    判据必须是「行变了」而不是无条件推:这个函数每次击键都跑,无条件推 = 每敲一个字重渲染一次。
    if (canvasLineOf(pipe.fm) !== before) setFmVer((x) => x + 1)
  }

  /** flush 前强制取编辑器**此刻**的 doc(Codex A4):listener 的 markdownUpdated 有 200ms 防抖,
   *  pipe.body 可能落后最后几击;改名/关页/换库前不拉平就丢字。编辑器未挂载(源码模式)= no-op。 */
  const syncFromEditor = (): void => {
    const md = hostApi.current?.serializeNow()
    if (md == null) return
    pipe.body = md
    deriveFmFromDoc()
  }

  // Reading never remounts the editor. Its document, pending writes, undo stack and selection stay owned here.
  const switchReading = async (next: boolean): Promise<void> => {
    const request = ++readingRequest.current
    const active = (): boolean => readingRequest.current === request && !pipe.dead && !pipe.retired
    const scroll = scrollHostOf(segAnchorRef.current)
    if (!next) {
      readingPosition.current = captureReadingPosition(readingRoot.current, scroll)
      readingRef.current = false
      setReading(false)
      setReadingBusy(false)
      readingChange.current?.(false)
      if (bodyRef.current) bodyRef.current.inert = false
      requestAnimationFrame(() => {
        if (active() && readingPosition.current) restoreReadingPosition(layer.getView()?.dom ?? null, scroll, readingPosition.current)
        if (active()) scroll.classList.remove('amx-reading-scroll')
      })
      return
    }
    setReadingBusy(true)
    try {
      // Source mode commits through its existing relay before a snapshot is requested.
      if (srcRef.current) {
        useUiOverlay.getState().setEditorMode(modeKey, 'wysiwyg')
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      }
      const snapshot = await prepareReadingSnapshot({
        active,
        waitForComposition: async () => {
          const deadline = performance.now() + 10000
          while (active() && !layer.getView() && performance.now() < deadline) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
          const view = layer.getView()
          if (!view) throw new Error('The note editor is not ready')
          while (active() && view.composing) await new Promise<void>((resolve) => setTimeout(resolve, 16))
          // PM commits the composition transaction after compositionend.
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        },
        capture: () => {
          const view = layer.getView()
          if (!view) throw new Error('The note editor is not ready')
          readingPosition.current = captureReadingPosition(view.dom, scroll)
          scroll.classList.add('amx-reading-scroll')
          // Explicit blur commits focus-dependent math/wiki decorations before the static clone.
          // Inert alone does not reliably deliver blur before an awaited save finishes.
          if (document.activeElement instanceof HTMLElement && view.dom.contains(document.activeElement)) document.activeElement.blur()
          const selection = document.getSelection()
          if (selection?.anchorNode && view.dom.contains(selection.anchorNode)) selection.removeAllRanges()
          // Freeze this local input surface during I/O; external reconciliation keeps the same document instance.
          if (bodyRef.current) bodyRef.current.inert = true
          readingRef.current = true
          syncFromEditor()
          flushPropDrafts()
        },
        flush: () => writeNow(true),
        snapshot: () => {
          const view = layer.getView()
          if (!view) throw new Error('The note editor is no longer available')
          syncFromEditor()
          return readingSnapshot(view.dom, path, pipe.body, ++readingVersion.current)
        },
      })
      if (!snapshot || !active()) return
      readingRef.current = true
      canvasModeRef.current = false
      setCanvasOn(false)
      setReadingDoc(snapshot)
      setReading(true)
      readingChange.current?.(true)
    } catch (error) {
      if (active()) readingRef.current = false
      if (active()) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('reading.failed'), error: true } }))
      console.error('[amadeus] reading transition failed', error)
    } finally {
      if (active()) {
        setReadingBusy(false)
        if (!readingRef.current) {
          if (bodyRef.current) bodyRef.current.inert = false
          if (readingPosition.current) restoreReadingPosition(layer.getView()?.dom ?? null, scroll, readingPosition.current)
          scroll.classList.remove('amx-reading-scroll')
        }
      }
    }
  }
  readingToggle.current = () => { void switchReading(!readingRef.current) }
  useEffect(() => { if (mode === 'source' && readingRef.current) void switchReading(false) }, [mode]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    onReadingMode?.({ on: reading, busy: readingBusy, toggle: () => readingToggle.current() })
    return () => onReadingMode?.(null)
  }, [reading, readingBusy, onReadingMode])
  useEffect(() => {
    // Only the note View that requests controls owns the command; Inbox/Muse previews do not.
    const off = registerReadingToggle(modeKey, () => readingToggle.current(), !!onReadingMode)
    if (initialReading) readingToggle.current()
    const scroll = scrollHostOf(segAnchorRef.current)
    return () => { readingRequest.current++; scroll.classList.remove('amx-reading-scroll'); off() }
    // initialReading is a View preference sampled only when this note mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeKey, onReadingMode])
  useEffect(() => {
    if (!reading) return
    const view = layer.getView()
    if (!view) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!readingRef.current || pipe.dead || pipe.retired) return
        syncFromEditor()
        setReadingDoc(readingSnapshot(view.dom, path, pipe.body, ++readingVersion.current))
      }, 40)
    })
    observer.observe(view.dom, { subtree: true, childList: true, characterData: true })
    return () => { observer.disconnect(); clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, editorKey])

  const schedule = (): void => {
    if (pipe.moveHandoff) { pipe.moveHandoff.capture(); return }
    if (pipe.dead || pipe.retired || readOnly) return
    // 有写盘在跑时 lastSaved 马上会变(见 Pipe.writing):撤回到旧基线的这一击照样排上,ack 后链上再判。
    if (!pipe.writing && composeFm(pipe.fm, pipe.body) === pipe.lastSaved) return
    pipe.pending = true
    armSave()
  }

  /** 此刻在输入法组字中(正文编辑器或源码 textarea;后者靠 document 上的组字闸)。 */
  const composingNow = (): boolean => isComposing() || !!layer.getView()?.composing
  /** 防抖写因组字被推后的起点(null = 没在推后)。跨 schedule 保留:组字中每报一次正文都会重起计时,
   *  起点不能跟着重置 —— 否则组字状态卡住时 30 秒上限永远到不了。 */
  const composeHold = useRef<number | null>(null)
  /** (重新)起防抖写的计时。组字中起的计时算「已推后」:组字若在到点前结束,编辑器监听器可能还没把提交后的正文
   *  报上来(pipe.body 仍是拼音),到点时要再等一整个防抖窗,不能照写。组字结束后再起的计时(提交后的正文已报上来)
   *  就不再推后 —— 写的正是提交后的内容,照原来的防抖节奏。 */
  const armSave = (): void => {
    if (pipe.timer) clearTimeout(pipe.timer)
    composeHold.current = composingNow() ? (composeHold.current ?? Date.now()) : null
    pipe.timer = setTimeout(saveTick, SAVE_DEBOUNCE_MS)
  }
  /** 防抖写到点。组字中不写(否则盘上 / 云同步 / 历史快照拿到半截拼音),推后到组字结束再等一整个防抖窗
   *  (见 saveTickAction);计时器始终挂在 pipe.timer 上,卸载 / 立即冲洗照旧能清掉它。 */
  const saveTick = (): void => {
    pipe.timer = null
    const now = Date.now()
    const step = saveTickAction(composingNow(), composeHold.current, now)
    if (step === 'poll') {
      composeHold.current ??= now
      pipe.timer = setTimeout(saveTick, COMPOSE_SAVE_POLL_MS)
      return
    }
    composeHold.current = null
    if (step === 'rearm') { armSave(); return }
    // 回灌进行中冻结保存(押后回灌×冻结 save 的互斥契约):回灌完成后统一补一发。
    if (pipe.reconcileBusy) return
    void writeNow()
  }

  /** 编辑器监听器(Milkdown,防抖 200ms)报来的正文(stored md)。 */
  const onEditorChange = (stored: string): void => {
    if (srcRef.current) return // 源码模式:textarea 是唯一真源,隐藏编辑器的事务(回灌喂进去的)不回写(C-06)
    // 合并刚把别处的改动装进编辑器(mergeIntoEditor,不进撤销栈):Milkdown 的监听器跳过那种事务,排着的这个回调拿的是
    // 合并**之前**最后一击时的 doc —— 照收 = 把别处的字从 pipe 里抹掉,下一发写带着刚换好的 CAS 基线把它静默盖掉
    // (Codex 复核 P0)。改取编辑器此刻的 doc(与冲洗前的 syncFromEditor 同一条序列化链)。
    if (pipe.listenerStale) {
      pipe.listenerStale = false
      stored = hostApi.current?.serializeNow() ?? stored
    }
    pipe.body = stored
    deriveFmFromDoc() // 分栏 layout 单一真源 = 当前 doc(Codex A13)
    schedule()
  }

  // 源码模式草稿:声明在 setFm 之前 —— chrome 写 fm 时若正处源码模式,textarea 草稿必须跟着
  // 重组(Codex P1:否则下一次击键会从旧草稿整文重拆,把刚落盘的 chrome 变更又抹掉)。
  const [srcDraft, setSrcDraft] = useState<string | null>(null)
  const syncSrcDraft = (): void => {
    setSrcDraft((d) => (d == null ? d : composeFm(pipe.fm, pipe.body)))
  }

  /** chrome 写 fm(值 undefined = 删键)。图标/封面是单击动作(非打字流)→ 立即落盘。 */
  const setFm = (patch: Record<string, unknown>, immediate = true): void => {
    if (readOnly) return
    pipe.fm = patchFm(pipe.fm, patch)
    setFmVer((v) => v + 1)
    syncSrcDraft()
    if (immediate) {
      pipe.pending = true
      void writeNow().then(() => {
        const ps = usePageStore.getState()
        void ps.refreshPages()
        // ⚠️ 侧栏/树/双链补全的 emoji 走的是**另一张表**(icons,真源=主进程索引),refreshPages
        //    只刷页面清单、一个字都不碰它 —— 老注释「侧栏 emoji 跟上」写在 refreshPages 上是错的,
        //    图标改完在工作区一直不显示的另一半就是这里(2026-08-31 用户实报)。
        //    主进程那半(writeTextFile 不更索引)已在 fs/pageWrite.ts 修掉,这一句才拿得到新值。
        ps.refreshIcons()
      })
    } else schedule()
  }

  // 押后回灌依赖打字静默闸(本编辑器不碰 pageStore 的装载链,自装,幂等)。
  useEffect(() => {
    installTypingGuard(document)
  }, [])

  // 双击图片开大图(AFFiNE 的 peek view 对位):浮层里原尺寸显示,点任意处或 Esc 关。
  // 只认编辑区内的 <img>,不碰嵌入卡自己的双击(那条是「露源码」,见 embedLayer)。
  const [lightbox, setLightbox] = useState<string | null>(null)
  useEffect(() => {
    const onDbl = (e: MouseEvent): void => {
      // ⚠️ 判据必须按**坐标**取元素,不能只信 `e.target`:图片若是装饰 widget(`![[pic.png]]` 那条),
      // 第一次点击会把它的 DOM 整个重建 —— 两次点击的 target 不是同一个节点,浏览器就把 dblclick
      // 派到公共祖先 <p> 上,`tagName === 'IMG'` 当场扑空、双击看大图时灵时不灵(2026-08-28 实测)。
      const hit = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null) ?? (e.target as HTMLElement | null)
      const img = hit?.tagName === 'IMG' ? (hit as HTMLImageElement) : null
      if (!img || !img.closest('.unified-body') || img.closest('.app-ref')) return // 应用引用芯片里的图标不是正文图片
      const src = img.currentSrc || img.src
      if (!src) return
      e.preventDefault()
      e.stopPropagation()
      setLightbox(src)
    }
    document.addEventListener('dblclick', onDbl, true)
    return () => document.removeEventListener('dblclick', onDbl, true)
  }, [])
  useMobileBackClose(!!lightbox, () => setLightbox(null)) // Android 返回先关大图(G2-12)
  useMobileBackClose(!!blockMenu && !readOnly, () => setBlockMenu(null)) // …与块菜单,不直接关掉整篇笔记
  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setLightbox(null) }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [lightbox])

  // 外部回灌:等静默 → 重读 → fm 换状态 + 正文同实例最小差异。回灌期间冻结保存。
  useEffect(() => {
    switchTiming?.commit()
    const reconcile = async (mountTiming?: NoteSwitchTiming): Promise<void> => {
      pipe.reconcileBusy++
      try {
        await awaitTypingQuiet()
        // 在途的自写先落定再读(评审 D-03 返修):宿主可能先落盘、后回 ack(web PUT / 网络盘),此间读到的是
        // **自己**刚写出去的那版,而 lastSaved 还停在上一版 → 下面会把它当外部改动保全成冲突副本。
        // chain 恒不 reject;写链从不等回灌(CAS 让位那条是 fire-and-forget),这里等不出死锁。
        await pipe.chain
        let rawDisk: string | null
        try {
          rawDisk = await amadeus.readTextFile(path)
        } finally {
          if (mountTiming) markNoteSwitchTiming(mountTiming, 'secondRead')
        }
        if (rawDisk == null || pipe.dead || pipe.retired) return // 读失败/已卸载:保持现状,绝不清空
        const read = fromDisk(rawDisk) // D-19:内存一律 LF,行尾跟盘上走
        const raw = read.text
        // 补读可能早于正文监听。保留仍在编辑的内容和原写盘基线，让正常保存核对外部改动。
        if (!pipe.pending && pipe.stashed && raw !== pipe.lastSaved) {
          syncFromEditor()
          if (raw !== composeFm(pipe.fm, pipe.body) && !isPristine()) return
        }
        pipe.eol = read.eol
        if (raw === pipe.lastSaved && !pipe.pending) return // 自写回声兜底
        if (pipe.pending) syncFromEditor() // 判「是不是真有用户改动」前先拉平防抖窗里的最后几击
        if (pipe.pending && !isPristine()) {
          // 冲突策略(Codex P0「冻结期本地输入被吞」):本地有未落盘编辑 → **活动编辑器赢**,不动编辑器、
          // 不打断输入。但被盖掉的盘上版本**必须**留底(拍板 #6,评审 D-03:此前这里只换基线,外部那版静默
          // 蒸发、零提示):登记为待保全,finally 的补发在写之前先落冲突副本 + error 级提示,副本没保住就不写。
          // (pending 却 isPristine = 只是编辑器把上一版规范化了一下,不算用户改动 → 照常回灌,不出副本。)
          // ⚠️ 只有盘上**真的离开了本实例的基线**才算外部改动(评审 D-03 返修 B1):raw === lastSaved = 盘上还是
          //    自己上次写的那版(挂载补读、自写回声、改名重挂后接着打字、切篇后立刻打字),没有任何东西要保全;
          //    漏了这一项,每次「读回自己 + 手上有未落盘的字」都会凭空生出一份冲突副本 + error 提示。
          const ours = composeFm(pipe.fm, pipe.body)
          if (raw !== pipe.lastSaved && raw !== ours) {
            // 先试三方合并(2026-11-14):两边改的不是同一处 → 别处那版并进编辑器,基线换成它,pending 留着,
            // finally 的补发带着它的 CAS 把合并结果写下去 —— 不出副本。合不拢才照旧登记待保全。
            if (mergeIntoEditor(raw, rawDisk, false) === 'merged') {
              pipe.lastSaved = raw
              return
            }
            pipe.unpreserved = raw
            pipe.foreignBase = true // 基线挪到了编辑器没含过的这版(见 Pipe.foreignBase)
          } else if (raw === ours) pipe.foreignBase = false
          pipe.lastSaved = raw
          return
        }
        const { fmText, body } = splitFm(raw)
        // 结构键行变没变要在换 pipe.fm **之前**判(Codex P0-4)。
        const structChanged = layoutLineOf(fmText) !== layoutLineOf(pipe.fm) || canvasLineOf(fmText) !== canvasLineOf(pipe.fm)
        pipe.fm = fmText // fold 闭包现读 pipe.fm:此行必须先于 applyBody 的重 parse(advisor)
        pipe.peerPatch = null // 采纳了盘上版本:同篇写者替我们写的那笔已经在里面了
        setFmVer((v) => v + 1)
        if (body !== pipe.body) {
          pipe.ownedCards.clear() // 归属集合按 parse 世代重建,绝不跨 parse 锁存(Codex P0-5)
          // 归属(G3-03):写类工具在途或刚结束、目标就是这篇、且盘上正文核得上这次写入 → 按 Tangu 的改动画出来。
          // 每次写入只认领一次(Codex 复核 P0):之后同路径的别的改动不再算 Tangu 的。
          // 查不到 = 别人改的 / 云同步 / 外部编辑器 —— 照旧静默回灌。
          const agent = !pipe.readOnly && claimAgentWrite(agentAbsPath, rawDisk)
          // 源码模式下编辑器隐藏着:照样喂给它(撤销栈随回灌映射,不进栈),textarea 由下面的 syncSrcDraft 跟上(C-06)。
          if ((hostApi.current ?? (srcRef.current ? hostRaw.current : null))?.applyBody(body, agent)) {
            pipe.body = body
          } else {
            pipe.body = body
            setEditorKey((k) => k + 1) // 编辑器不在(源码模式等):换 key 重建吃新正文
          }
        } else if (structChanged) {
          // 正文一字未变、只有结构键变了(外部工具只挪了卡片坐标)。卡片几何活在 PM attrs 里,
          // 而 applyBody 的最小差异事务对「正文相同」会算出零差异**根本不重 parse** —— doc 停在旧
          // 坐标,用户随后敲一个字,派生就把外部那次修改静默写回旧值(Codex P0-4)。只能整实例重建
          // 让 fold 拿新的 canvas 行重跑一遍。回灌本就少见,这点成本换正确性。
          pipe.ownedCards.clear()
          setEditorKey((k) => k + 1)
        }
        pipe.lastSaved = raw
        pipe.foreignBase = false
        pipe.pending = false
        // 采纳了盘上版本 = 本地与盘上重新一致(收口 N-4):写失败后撤回、外部改动随后被采纳时,退避重试 / 恢复信号
        // 都因 !pending 直接返回,不在这里收,「未保存」条就一直挂着,失败时存的旧草稿留到下次提示恢复。
        settleUnsaved()
        syncSrcDraft() // 源码模式下回灌:textarea 草稿必须跟上,否则下一击键用旧草稿盖掉刚回灌的内容(Codex 终审 P0)
      } finally {
        pipe.reconcileBusy--
        // 冻结期被压下的保存补发 —— 只在**最后一层**回灌收尾时发(还有一层在等静默 = 仍在冻结期)。
        if (pipe.reconcileBusy === 0 && pipe.pending) void writeNow()
      }
    }
    reconcileRef.current = () => { void reconcile() }
    const off = amadeus.onExternalChange?.((p: string) => {
      if (p !== path) return
      void reconcile()
    })
    // 路由读文件 → 本效应装订阅之间有一扇空窗(Codex P1):装完补读一次,
    // 空窗里若有外部写入,走同一条回灌路径;无变化则 raw===lastSaved 直接返回。
    void reconcile(switchTiming)
    return () => {
      reconcileRef.current = null
      off?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // 卸载/刷新:立刻冲洗待写(同步启动写,不等防抖;先拉平编辑器最后几击)。
  useEffect(() => {
    const flush = (): void => {
      syncFromEditor()
      flushPropDrafts()
      if (pipe.timer) clearTimeout(pipe.timer)
      pipe.timer = null
      if (pipe.readOnly) return
      // 退休实例(改名 / 删除 / 移动之后,收口 N-5):这条路径已不归本实例 —— writeNow 对它一个字都不写,在这里存草稿
      // 就是一份永不删除的孤儿,之后同名位置出现新笔记会误弹「恢复草稿」。改名 IPC 窗口里打的字由 doRename 按新路径
      // 补写;本实例此前写失败存下的那份也一并清掉(只删自己存的,别的会话留的不碰)。
      if (pipe.retired) {
        if (pipe.moveHandoff) pipe.moveHandoff.capture()
        if (pipe.gone != null) rescueMore() // 写时发现文件已没了(P0-2)之后又打的字:另存,不许随卸载丢掉
        if (pipe.stashed != null) clearDraft(vaultRoot, pipe.draftPath ?? path, pipe.stashed, pipe.slot)
        pipe.stashed = null
        return
      }
      const text = composeFm(pipe.fm, pipe.body)
      // ⚠️ 下面两个同步出口都拿 lastSaved 比,只在**本实例没有写盘在跑**时作数(返修 R1):在途那发 ack 回来会把
      //    lastSaved 改成它写的那份。ack 前用户撤回到旧基线再切走 → 此刻「本地 = lastSaved / 没改动」,直接 return
      //    就再没人把撤回写下去,盘上留着用户亲手删掉的字。有写在跑就照常存草稿 + 排一发 writeNow:链上那轮在 ack
      //    之后按新的 lastSaved 判「还有没有待写」(isPristine 不能挪进链里:卸载后编辑器已不在,canonical 恒为 null)。
      if (!pipe.writing && text === pipe.lastSaved) {
        settleUnsaved() // 写失败后又撤回到盘上那版就关:失败时存下的旧草稿不许留到下次提示恢复
        return
      }
      // G1-01:没有用户改动的实例(正文只是编辑器对基线的规范化)卸载时不写 —— 它若是同篇多开里的陈旧那个,
      // 写下去就是拿旧全文盖掉别的实例 / 窗口刚写的新版。
      if (!pipe.writing && isPristine()) {
        pipe.pending = false
        // 连打期间存过草稿、随后又撤回成「没有用户改动」:那份草稿已过时,留着会在下次打开时误弹恢复。
        if (pipe.stashed != null) clearDraft(vaultRoot, pipe.draftPath ?? path, pipe.stashed, pipe.slot)
        pipe.stashed = null
        return
      }
      // D-04:写是异步的,切走 / 关窗后未必来得及完成,也可能失败 —— 先同步把草稿存进本机,写成功再删
      // (noteWriteOk);下次打开同一篇若草稿 ≠ 盘上内容,提示恢复,绝不自动覆盖。
      stashBeforeWrite(text)
      void writeNow()
    }
    const onUnload = (e: BeforeUnloadEvent): void => {
      flush()
      // 离开确认只在 web / 移动宿主、且**真有写不进去的内容**时拦。Electron 里绝不拦:渲染层 beforeunload 的
      // 返回值会无提示地阻止窗口关闭(用户退不出去),桌面走切号 / 退出的冲洗握手;正常防抖期的内容上一行已存成草稿。
      if (pipe.failed && pipe.pending && !isElectronHost()) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onUnload)
    return () => {
      pipe.dead = true
      window.removeEventListener('beforeunload', onUnload)
      const before = pipe.chain
      flush()
      if (pipe.chain !== before || pipe.writing) trackClosingSave(vaultRoot, path, pipe.chain)
      // 写过的笔记离开时刷新 `@` 标记投影(与 v3 换页同一个 load)。等写链落定:flush 刚排的那发还在路上。
      void pipe.chain.then(() => { if (pipe.wrote) void useMdMarkStore.getState().load() })
      // D-17:改名后交给新实例的「接着写」按**卸载这一刻**的 doc / 选区刷新(新实例在渲染期已拿到同一个对象,
      // 它的编辑器异步建好后才读)—— 改名 IPC 到重建之间打进旧实例的字不随旧实例一起消失。
      // 放在 flush 外面:writeFailures.test 把 flush 的源码单独切出来求值,不往里加自由标识符。
      const carry = outgoingCarry.current
      const v = layer.getView()
      if (carry && v) {
        carry.doc = v.state.doc.toJSON()
        carry.anchor = v.state.selection.anchor
        carry.head = v.state.selection.head
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // The relay is local editing on top of the freshly read destination, so it
  // uses the ordinary CAS writer with the destination's actual disk baseline.
  useEffect(() => {
    if (inheritedMove && !pipe.readOnly) void writeNow()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // D-04 补写:写失败后网络恢复 / 窗口回到前台 / 重新聚焦时立刻再试一次(不等退避到点,也不等下一次击键)。
  useEffect(() => {
    const kick = (): void => {
      if (!pipe.failed || !pipe.pending || pipe.dead || pipe.retired) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (pipe.retryTimer) {
        clearTimeout(pipe.retryTimer)
        pipe.retryTimer = null
      }
      if (pipe.reconcileBusy) return // 回灌收尾会补发
      void writeNow()
    }
    window.addEventListener('online', kick)
    window.addEventListener('focus', kick)
    document.addEventListener('visibilitychange', kick)
    return () => {
      window.removeEventListener('online', kick)
      window.removeEventListener('focus', kick)
      document.removeEventListener('visibilitychange', kick)
      if (pipe.retryTimer) {
        clearTimeout(pipe.retryTimer)
        pipe.retryTimer = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // G2-08:切到后台 / 页面隐藏 / 休眠 / 窗口失焦时立即落盘(不等 800ms 防抖)。移动端进后台后进程随时被杀,
  // 桌面切走也可能就此关机 —— 原先只挂了 beforeunload,这几种离场都要等防抖计时器自己到点。
  // 走的是同一条带 CAS 基线的保存链(writeNow),绝不裸写;先同步存本机草稿(进程可能在异步写回来之前就没了)。
  // 押后回灌期间照旧冻结保存:回灌收尾(reconcile 的 finally)会补发这一笔,这里只留草稿。
  // 与上面 D-04 的 kick 分开:那条只管「写失败后的补写」,这条管「还没到点的防抖写」。
  useEffect(() => {
    /** 此刻的全文同步存进本机草稿(进程可能在异步写回来之前就没了);返回是否真有待写。 */
    const stashNow = (props: boolean): boolean => {
      if (pipe.readOnly || pipe.retired || pipe.dead) return false
      syncFromEditor()
      if (props) flushPropDrafts()
      const text = composeFm(pipe.fm, pipe.body)
      if (!pipe.writing && (text === pipe.lastSaved || isPristine())) return false
      pipe.pending = true
      stashBeforeWrite(text)
      return true
    }
    const flushNow = (props: boolean, holdWhileComposing = false): void => {
      if (!stashNow(props)) return
      // 组字中窗口失焦:此刻的全文(含已上屏的字)上一行已同步存进本机草稿,盘上先不写半截拼音;留一发防抖写,
      // 组字结束后照常落盘。只给失焦用 —— 页面还活着,计时器一定会到点。隐藏 / pagehide / freeze / pause 之后进程
      // 随时可能没了、计时器未必再跑,那几条照旧马上写(宁可盘上暂时带着拼音,也不让已上屏的字只剩一份草稿)。
      if (holdWhileComposing && composingNow()) {
        if (!pipe.timer) armSave()
        return
      }
      if (pipe.timer) {
        clearTimeout(pipe.timer)
        pipe.timer = null
      }
      if (pipe.reconcileBusy) return
      void writeNow()
    }
    // 连续打字期间的本机草稿(max-wait,见 typingDraft.ts):两级防抖在连打时一直被重置,崩溃会丢整段。只存草稿、不写盘,
    // 写盘节奏照旧等停手。和上面 stashNow 的差别:后面没有一发 writeNow 来收尾,所以不碰 pending,且「没有待写」时要
    // 主动收掉本实例存过的草稿 —— 不然打了字又撤回到盘上那版,这份过时草稿会在下次打开时误弹「恢复」。
    const typingStash = (reason?: 'quit'): void => {
      if (pipe.readOnly || pipe.retired || pipe.dead) return
      // 从别处发起退出时，失焦窗口也可能还握着最后几击。
      if (reason !== 'quit' && !document.hasFocus()) return
      syncFromEditor()
      const text = composeFm(pipe.fm, pipe.body)
      if (!pipe.writing && (text === pipe.lastSaved || isPristine())) {
        // 同步确认仍可取消退出，失败提示和重试计时留给正常保存处理。
        if (reason !== 'quit' && text === pipe.lastSaved) { settleUnsaved(); return }
        if (pipe.stashed && clearDraft(vaultRoot, pipe.draftPath ?? path, pipe.stashed, pipe.slot)) pipe.stashed = null
        return
      }
      // 这一格里是别人存的(另一个窗口槽位号相同、或同篇别处刚失焦存下的更新的字;读不出也算):不盖,跳过这一跳。
      // 只有空格、或里面正是本实例上次存的那份,才轮得到节拍写。
      pipe.stashed = stashDraft(vaultRoot, pipe.draftPath ?? path, text, pipe.lastSaved, pipe.slot, pipe.stashed) ?? pipe.stashed
    }
    const pacer = createTypingDraftPacer({
      stash: typingStash,
      composing: () => isComposing() || !!layer.getView()?.composing,
      // 挪动在途:旧路径随时会没,这时存草稿就是孤儿(N-5)。恢复条还开着:同一格里是用户还没决定的旧草稿,不能被盖掉。
      blocked: () => !!pipe.held || !!pipe.moveHandoff || recoveryOpen.current,
    })
    typingDraft.current = pacer
    const onHidden = (): void => { if (document.visibilityState === 'hidden') flushNow(true) }
    const onLeave = (): void => flushNow(true)
    // 窗口失焦要节流:在几个窗口间来回切是常态,每切一次都整篇写一遍没必要。属性框的草稿不在这里提交 ——
    // 窗口失焦时输入框自己会收到 blur 并提交。
    // 节流窗内的失焦(Codex 复核 inst P2-4):不许被整个吞掉 —— 此刻的字照样同步存草稿,窗口一过补一次冲洗(末次补写)。
    let lastBlur = 0
    let trail: ReturnType<typeof setTimeout> | null = null
    const onBlur = (): void => {
      const wait = lastBlur + 1000 - Date.now()
      if (wait > 0) {
        stashNow(false)
        if (!trail) trail = setTimeout(() => { trail = null; lastBlur = Date.now(); flushNow(false, true) }, wait)
        return
      }
      lastBlur = Date.now()
      flushNow(false, true)
    }
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', onLeave)
    document.addEventListener('freeze', onLeave)
    document.addEventListener('pause', onLeave) // Cordova / Capacitor 进后台
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', onLeave)
      document.removeEventListener('freeze', onLeave)
      document.removeEventListener('pause', onLeave)
      window.removeEventListener('blur', onBlur)
      if (trail) clearTimeout(trail)
      pacer.dispose()
      if (typingDraft.current === pacer) typingDraft.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  /** OS 文件进本实例(存附件 + 光标处插 `![[base]]`)。只读 / 已退休 / 编辑器不在 = 不接(false),宿主据此不另找实例。 */
  const insertFilesHere = (files: File[]): boolean => {
    if (readingRef.current || pipe.readOnly || pipe.retired || pipe.dead || !hostApi.current) return false
    hostApi.current.insertFiles(files)
    return true
  }
  // 本 leaf 自己的文件写口交给宿主(G1-02:拖入 / 上传不按路径全局找实例)。
  useEffect(() => {
    if (!filesRef) return
    const f = (files: File[]): boolean => insertFilesHere(files)
    filesRef.current = f
    return () => { if (filesRef.current === f) filesRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesRef])
  useEffect(() => {
    if (!mdRef) return
    const f = (md: string): boolean => (readingRef.current || pipe.readOnly || pipe.retired || pipe.dead ? false : (hostApi.current?.insertMarkdown(md, 'cursor') ?? false))
    mdRef.current = f
    return () => { if (mdRef.current === f) mdRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mdRef])

  // 生命周期登记(Codex P0):换库前 flushAllScopes 要等我们落盘;删除/改名/移动要能叫停本实例
  // (防抖写复活刚删/刚移走的文件)。
  useLayoutEffect(() => {
    return registerUnifiedPipe({
      path,
      retirement: retirement.signal,
      draftMoved: ({ root, from, to }) => {
        if (root !== vaultRoot || pipe.dead || pipe.retired || pipe.readOnly) return
        const source = pipe.draftPath ?? path
        if (slashRel(source, root) !== from || from === to) return
        if (pipe.stashed) pipe.stashed = claimDraft(root, to, { ...pipe.stashed, slot: pipe.slot }, pipe.slot, source)
        pipe.draftPath = to
      },
      stashOnQuit: pipe.readOnly ? undefined : () => {
        for (const r of titleRenames) if (r.vaultRoot === vaultRoot && pathHit(path, r.path)) return
        typingDraft.current?.stashOnQuit(pipe.pending || !!pipe.writing || pipe.stashed != null)
      },
      owner: pipe, // 同窗同篇通知时排除自己(announceUnifiedWrite)
      peerWrote: () => reconcileNow(), // 同窗另一实例刚写盘:与外部改动同一条回灌路径
      // ── 同篇多开的路由依据(G1-02):按路径的操作落到最近用过的实例;fm 补丁交给手里有待写的那个写。 ──
      scope,
      get draftSlot() { return pipe.slot },
      lastActive: () => lastActive.current,
      dirty: () => {
        if (pipe.readOnly || pipe.retired || pipe.dead) return false
        syncFromEditor() // 防抖窗里的最后几击也算
        return composeFm(pipe.fm, pipe.body) !== pipe.lastSaved && !isPristine()
      },
      flush: (strict = false) => {
        if (pipe.readOnly) return Promise.resolve() // 只读实例没有待写内容,换库/切号屏障不必等它
        syncFromEditor()
        flushPropDrafts()
        if (pipe.timer) {
          clearTimeout(pipe.timer)
          pipe.timer = null
        }
        return writeNow(strict)
      },
      insertFiles: (files) => insertFilesHere(files),
      hold: () => {
        pipe.held = (pipe.held ?? 0) + 1
        return pipe.chain // 已经发出的那发写先落定(在主进程动文件之前);链恒不 reject
      },
      release: (movedTo, wholeFolder) => handOver(movedTo, wholeFolder),
      // G1-05:外科写 fm 的实例写口 —— 与 chrome 改图标同一条路(setFm:patchFm → 立即写盘,CAS 带基线)。
      patchFm: (patch, follow = false) => {
        if (pipe.readOnly || pipe.retired || pipe.dead) return null
        if (follow) {
          // G1-02 返修:同篇另一个实例在写这一笔 —— 只并进本实例的 fm(chrome / 源码草稿跟上),不写;
          // 记进 peerPatch(只记外来这一份,本实例自己的 fm 差异不混进去):写者落盘后本实例经 peerWrote 回灌对齐,
          // 期间卸载 / CAS 让位都不拿旧正文抢着写;本实例若另有自己的改动,照旧按冲突策略处理。
          pipe.fm = patchFm(pipe.fm, patch)
          pipe.peerPatch = { ...(pipe.peerPatch ?? {}), ...patch }
          setFmVer((v) => v + 1)
          syncSrcDraft()
          return Promise.resolve()
        }
        setFm(patch)
        return pipe.chain // setFm 刚把这发写排上链:链尾 = 它落定(恒不 reject)
      },
      // ── 插件块表面的接缝(读 fm / 插 markdown):v4 没有块模型,插件对「当前这篇」的读写走这里。 ──
      fmNow: () => foreignFmText(pipe.fm),
      insertMarkdown: (md, where) => (readingRef.current || pipe.retired || pipe.readOnly ? false : (hostApi.current?.insertMarkdown(md, where) ?? false)),
      // 插件 insertMarkdownAt:同一道闸,但说出原因。阅读模式(含切过去的途中)与只读 / 锁定实例 = read-only,绝不往里插;
      // 已退休 / 源码模式(编辑器不在,hostApi 为 null)= no-editor。
      insertMarkdownAt: (md, where, marker) => {
        if (pipe.retired || pipe.dead) return { ok: false, reason: 'no-editor' }
        if (readingRef.current || pipe.readOnly) return { ok: false, reason: 'read-only' }
        const r = hostApi.current?.insertMarkdownAt(md, where, marker) ?? 'no-editor'
        return r === 'ok' ? { ok: true } : { ok: false, reason: r }
      },
      // 助手回答插回(评审 G3-08):只读 / 锁定实例不登记(聊天那边据此判「没有可插的笔记」);源码模式下 hostApi 为 null → 不接。
      // 撤销只在「插入这一笔仍是撤销栈顶」时做:文档仍是插入后那一版,**且**统一撤销时间线(画布舞台的形状 / 连线 / Frame
      // 颜色这类只在 frontmatter 的操作也记在这里)自插入起没动过 —— 否则撤的会是别人的改动(Codex 复核 P1:插入后改了形状
      // 颜色,舞台仲裁先退 fm 那一格,颜色没了、回答还在)。任一条不满足就拒撤,交给用户在笔记里撤。仲裁与键盘 Cmd+Z 同路。
      insertReply: readOnly ? undefined : (md, anchor) => {
        if (readingRef.current || pipe.retired || pipe.dead || pipe.readOnly) return null
        if (!hostApi.current?.insertMarkdown(md, 'cursor', { quiet: true, after: anchor, caretless: !bodyUsed.current })) return null
        const after = liveView()?.state.doc
        const tl = undoTimeline
        const mark = { n: tl.log.length, top: tl.log[tl.log.length - 1], future: tl.future.length }
        return {
          undo: () => {
            const v = liveView()
            if (!v || !after || v.state.doc !== after || pipe.retired || pipe.dead) return false
            if (mark.top !== 'pm' || tl.log.length !== mark.n || tl.log[tl.log.length - 1] !== 'pm' || tl.future.length !== mark.future) return false
            return canvasModeRef.current && stageHist.current ? stageHist.current('undo') : pmUndo(v.state, v.dispatch)
          },
        }
      },
      // ── 只读面板的接缝(大纲 / 字数):v4 正文不进 pageStore,它们读 blocks 只会得空。 ──
      bodyNow: () => pipe.body,
      statsNow: () => statsReader(),
      headings: () => {
        const v = liveView()
        return v ? docHeadings(v.state.doc) : []
      },
      revealHeading: (index, text, flash) => {
        if (readingRef.current) {
          const heads = [...(readingRoot.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? [])]
          const heading = heads[index]?.textContent === text ? heads[index] : heads.find((h) => h.textContent === text)
          if (heading) revealBlockAtTop(heading)
          return
        }
        const v = liveView()
        if (!v) return
        // 现遍历一次:大纲那份是渲染时算的,点击之间文档可能已增删标题 → 同序号未必是同一条。
        // 先按序号取,文本对不上就退回按文本找第一条;都不成就不动(绝不静默跳到别的标题)。
        const hs = docHeadings(v.state.doc)
        const h = hs[index]?.text === text ? hs[index] : hs.find((x) => x.text === text)
        if (!h) return
        // C-03:**先 focus 再放选区**,滚动显式做(revealBlockAtTop:贴顶、让开顶栏)。原来先 dispatch
        // scrollIntoView 再 focus —— PM 只在 DOM 选区已在编辑器里时才滚,刚打开 / 焦点在标题框时首击不动;
        // 而且那是最小滚动,往下跳贴视口底、往上跳被 sticky 顶栏盖住。
        v.focus()
        v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.tr.doc.resolve(h.pos + 1))))
        const el = v.nodeDOM(h.pos)
        if (!(el instanceof HTMLElement)) return
        revealBlockAtTop(el)
        // 引用条落点闪一下 —— 覆盖片走 flashCiteTip(为什么不能直接给标题节点加类,见那边的注释)。
        // 位置同步读:上面的滚动是同步写 scrollTop,此刻的 rect 就是最终位置。
        if (flash) flashCiteTip(el.getBoundingClientRect(), el)
      },
      revealBlock: (id, flash) => {
        const v = liveView()
        if (!v) return false
        // Obsidian 的块锚在 v4 素文件里**没有任何结构** —— 就是块最后一行尾部的一段字面文本,
        // 所以「按原文找」就是唯一正确的找法(现取一遍 doc,与 revealHeading 同理:点击发生在
        // 渲染之后,期间文档可能已增删)。
        const blocks: Array<{ pos: number; text: string; parent: unknown }> = []
        v.state.doc.descendants((node, pos, parent) => {
          if (!node.isTextblock) return true
          blocks.push({ pos, text: node.textContent, parent })
          return false // 文本块内部不必再下钻
        })
        let idx = blocks.findIndex((b) => trailingBlockId(b.text) === id)
        if (idx < 0) return false // 找不到就不动(调用方据此重试/放弃),绝不静默跳到别的块
        // 整行只有 `^id` 时,Obsidian 语义里它标注的是**上一个块** —— 往回退一格。
        // ⚠️ 只在**同一个父节点**里退:光杆锚是引用块/列表项里的第一段时,文档序的上一块属于
        //    另一个容器,退过去就跳到了无关内容(Codex 评审)。跨容器就停在锚自己这一段 ——
        //    它紧贴目标内容,总比跳到别人家里强。文档首行就是光杆锚时同理。
        if (isLoneBlockId(blocks[idx].text) && idx > 0 && blocks[idx - 1].parent === blocks[idx].parent) idx -= 1
        const pos = blocks[idx].pos
        if (readingRef.current) {
          const el = readingCounterpart(v.dom, readingRoot.current, v.nodeDOM(pos))
          if (!el) return false
          revealBlockAtTop(el)
          if (flash) flashCiteTip(el.getBoundingClientRect(), el)
          return true
        }
        // 先 focus、再放选区、显式贴顶滚动 —— 理由同 revealHeading(C-03)。
        v.focus()
        v.dispatch(v.state.tr.setSelection(TextSelection.near(v.state.tr.doc.resolve(pos + 1))))
        const el = v.nodeDOM(pos)
        if (el instanceof HTMLElement) {
          revealBlockAtTop(el)
          // 位置同步读:滚动是同步写 scrollTop,此刻的 rect 就是最终位置(同标题锚)。
          if (flash) flashCiteTip(el.getBoundingClientRect(), el)
        }
        return true
      },
      focusTitle: () => {
        if (readingRef.current || pipe.readOnly || pipe.retired || pipe.dead || compact || canvasModeRef.current) return false
        setTitleFocus((n) => n + 1)
        return true
      },
      focusBody: () => {
        if (readingRef.current || pipe.readOnly || pipe.retired || pipe.dead) return true
        const v = layer.getView()
        if (!v) return false
        // 不动选区(光标留在上次 / 文首),只把焦点给正文 —— PM 的 focus 自带 preventScroll,阅读位置不跳。
        if (!v.hasFocus()) v.focus()
        return true
      },
      revealText: (needles, opts) => {
        const v = liveView()
        if (!v) return false
        const hit = findTextHit(v.state.doc, needles, !!opts?.tag, opts?.nth)
        if (!hit) return false // 命中只在标题 / 属性里,或这篇还没装上正文:不动(调用方据此重试 / 放弃)
        if (readingRef.current) {
          const el = readingCounterpart(v.dom, readingRoot.current, v.nodeDOM(hit.block))
          if (!el) return false
          revealBlockAtTop(el)
          if (opts?.flash) flashCiteTip(el.getBoundingClientRect(), el)
          return true
        }
        // 顺序是死的(G4-01 / C-03):① 先展开藏着命中的会话折叠 —— 两个折叠插件的光标守卫会把放进隐藏区的
        // 选区弹回标题;② focus;③ 选中命中文字;④ 显式贴顶滚动。
        unfoldToReveal(v, hit.from)
        v.focus()
        v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, hit.from, hit.to)))
        // 命中在折起的 callout 里(那是 md 标记,展开 = 写盘,点搜索结果不许动文件)时文本块没有盒子:
        // 退到最近一个看得见的祖先(callout 本身)去亮,至少把用户带到那一块。
        let el: Node | null = v.nodeDOM(hit.block)
        while (el instanceof HTMLElement && el !== v.dom) {
          const r = el.getBoundingClientRect()
          if (r.width || r.height) break
          el = el.parentElement
        }
        if (!(el instanceof HTMLElement) || el === v.dom) return true
        revealBlockAtTop(el)
        if (opts?.flash) flashCiteTip(el.getBoundingClientRect(), el)
        return true
      },
      retire: (movedTo) => {
        dropCiteTip() // 视图退休时把还挂着的落点覆盖片撤掉(它住在 body 上,不随组件卸载)
        // 被挪走 / 改名(评审 G2-03:别处改名经 onPathGone → remapScopePaths 到这里;本端树上移动同理):退休之后
        // 本实例一个字都不再写,还没落盘的字先**同步**存成新路径的草稿 —— 标签随后改指新路径,新实例挂载即出
        // 「恢复草稿」条,恢复时 0a 的流程负责保全盘上那版(基线对不上先落冲突副本)。不做异步交接写:新实例挂载就
        // 读盘,两边会赛跑。本实例自己发起的改名(doRename)先置 retired 并自己补写新路径,这里不重复。
        // 被删除 / 挪走而没有新路径可交接(评审 G1-08:别的窗口删了它、路由判 missing)→ 没落盘的字另存为冲突副本并提示
        // (返修 P0:原先只在提示的「复制内容」回调里,提示一消失就再没入口)。库根已换(切库 / 切侧)时不往新库写副本:
        // 草稿记在旧库的这条路径上,回到那个库打开它时出「恢复草稿」条。
        // 只在**真有**用户改动时出声:切号 / 本端删除前都先冲洗过,那几条路走到这里手里是干净的。
        if (!pipe.retired && !pipe.readOnly && !pipe.dead) {
          syncFromEditor()
          const text = composeFm(pipe.fm, pipe.body)
          if (text !== pipe.lastSaved && !isPristine()) {
            if (movedTo) stashDraft(vaultRoot, movedTo, text, pipe.lastSaved, pipe.slot, pipe.draftPath === movedTo ? pipe.stashed : null)
            else if ((scoped.getState().vaultRoot ?? null) !== (vaultRoot ?? null)) stashDraft(vaultRoot, pipe.draftPath ?? path, text, pipe.lastSaved, pipe.slot, pipe.stashed)
            else void rescueGone(text)
          }
        } else if (pipe.retired && pipe.gone != null) rescueMore() // 写时已发现文件没了、之后又打了字
        pipe.retired = true
        if (pipe.timer) {
          clearTimeout(pipe.timer)
          pipe.timer = null
        }
        if (pipe.retryTimer) {
          clearTimeout(pipe.retryTimer)
          pipe.retryTimer = null
        }
      },
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  // D-04 草稿恢复:上次卸载冲洗没写成(磁盘满 / 无权限 / 离线 / 窗口先关了)时存在本机的那份。
  // 只提示,**绝不自动覆盖**盘上内容;草稿 = 盘上内容(其实写成了)时静默删掉。
  // 同篇多开时草稿按实例分槽(G1-02 返修):先认本 leaf 的那份,见 writeSafety.readDraft。别的槽位只认领主人已不在的
  // (leaf 已关 / 没有活实例)—— 活槽归它自己的标签,这里绝不拿来丢弃或恢复(Codex 复核 P1)。
  const slotLive = (owner: string | null): boolean => draftSlotLive(owner,
    s => s == null ? unifiedScopeLive(path, null) : hasPageScope(s) || unifiedScopeLive(path, s))
  const [draft, setDraft] = useState<UnsavedDraft | null>(() => {
    if (readOnly) return null
    const d = readDraft(vaultRoot, path, pipe.slot, slotLive) ?? priorWindowDraft(vaultRoot, path, pipe.slot)
    if (!d) return null
    // Already in this editor; retain the recovery copy until CAS succeeds.
    if (inheritedMove && d.text === fromDisk(initial).text) {
      if ((d.slot ?? null) === pipe.slot) pipe.stashed = d
      return null
    }
    if (d.text === pipe.lastSaved || d.text === (diskRaw ?? initial)) {
      if (!d.priorWindow) clearDraft(vaultRoot, path, d, d.slot)
      return null
    }
    return d
  })
  const discardDraft = (): void => {
    if (draft && (draft.priorWindow || (draft.slot ?? null) === pipe.slot || !slotLive(draft.slot ?? null))) {
      if (!clearDraft(vaultRoot, path, draft, draft.slot)) return
    }
    setDraft(null)
  }
  recoveryOpen.current = draft != null
  const restoreDraft = (): void => {
    const d = draft
    if (!d || readOnly || pipe.retired) return
    if (!d.priorWindow && (d.slot ?? null) !== pipe.slot && slotLive(d.slot ?? null)) return
    const claimed = claimDraft(vaultRoot, path, d, pipe.slot)
    if (!claimed) return
    pipe.stashed = claimed
    setDraft(null)
    syncFromEditor()
    const disk = pipe.lastSaved
    const local = composeFm(pipe.fm, pipe.body)
    // 恢复会盖掉的那一版先登记保全(writeNow 开头落冲突副本):打开后已经打过字 → 保全本地这版(它就是盘上版 +
    // 新打的字);没打过字但草稿之后盘上又被别处写过(基线指纹对不上)→ 保全盘上那版。都不是 = 纯恢复,无可保全。
    const keep = local !== disk ? local : textFingerprint(disk) !== d.base ? disk : null
    if (keep != null && keep !== d.text) pipe.unpreserved = keep
    // 草稿不是在 lastSaved 上改出来的(之后盘上又被写过):写成功之前不拿 lastSaved 当合并基线(见 Pipe.foreignBase)。
    if (textFingerprint(disk) !== d.base) pipe.foreignBase = true
    const { fmText, body } = splitFm(d.text)
    pipe.fm = fmText
    setFmVer((v) => v + 1)
    if (body !== pipe.body) {
      pipe.ownedCards.clear() // 与回灌同一条纪律:重 parse 前归属集合换世代
      pipe.body = body
      if (!(hostApi.current ?? (srcRef.current ? hostRaw.current : null))?.applyBody(body)) setEditorKey((k) => k + 1)
    }
    syncSrcDraft()
    pipe.pending = true
    void writeNow()
  }

  useEffect(() => {
    if (!probe) return
    probe.scheduleState = () => ({ pending: pipe.pending, lastSaved: pipe.lastSaved })
    probe.flush = () => {
      syncFromEditor()
      if (pipe.timer) clearTimeout(pipe.timer)
      pipe.timer = null
      return writeNow()
    }
    probe.fmState = () => ({ fm: pipe.fm, body: pipe.body })
    probe.setFm = (patch: Record<string, unknown>) => setFm(patch, false) // 仪器造「本实例有未落盘的 fm 改动」(防抖写)
    probe.view = () => layer.getView() // 仪器直驱 PM 事务(分栏 spike/检查用)
    probe.serializeNow = () => hostApi.current?.serializeNow() ?? null // 与 200ms 监听同一条落盘序列化链(check:editorperf 计时)
    probe.canonicalCalls = () => canonMemo.calls // isPristine 实际重算基线规范化的次数(check:unifiedcas T1)
    probe.setReading = (next: boolean) => switchReading(next)
    probe.isReading = () => readingRef.current
    probe.readingPosition = () => readingPosition.current
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probe])

  // 新建流:createPageInFolder 落聚焦请求 → 挂载即聚焦标题(Notion 式先命名)。
  // 信号住模块级而非本 scope:新建的落点面板由 openNote 现算,创建时那份 store 未必是这一份。
  const [titleFocus, setTitleFocus] = useState(0)
  useEffect(() => {
    // 还没命名的笔记(未命名 / untitled[-N])不管从哪跳来都先落标题:新建后切走再回来、双链 / 快速查找进来同理。
    // 只给活动面板(启动恢复的后台分屏 / 同篇多开的另一扇不抢);粗指针不做(一打开就弹软键盘);画布满铺没标题。
    const untitled = !!path && !readOnly && !compact && !canvasModeRef.current && !isCoarsePointer()
      && (scope == null || scope === activePageScope())
      && UNTITLED_RE.test((path.split('/').pop() ?? '').replace(/\.md$/i, ''))
    if (claimTitleFocus(path) || untitled) setTitleFocus((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])
  /** 光标记忆的回放闸(C-23,caretMemory 插件经它现读):只读 / Mini / 画布模式不放;有别的落点请求(新建流聚焦标题、
   *  标题回车进正文、改名后「接着写」)时让位。 */
  const caretRestoreRef = useRef<() => boolean>(() => false)
  caretRestoreRef.current = () => !readOnly && !compact && !canvasModeRef.current && bodyFocusRef.current == null && titleFocus === 0
  /** 给不给焦点:只认同一 leaf 上一个实例被拆时留下的焦点交接(见 focusHandoff),且焦点此刻无主、本实例属于活动面板;
   *  别处握着焦点不抢。一次性认领。 */
  const caretFocusRef = useRef<() => boolean>(() => false)
  caretFocusRef.current = () => {
    const h = focusHandoff
    if (!h || h.scope !== scope || Date.now() - h.at > 5000) return false
    focusHandoff = null
    const a = document.activeElement
    return (!a || a === document.body) && (scope == null || scope === activePageScope())
  }
  // 被拆那一刻焦点还在本实例里 → 留一张交接单给同一 leaf 接着挂上的实例(layout cleanup:节点还没脱离,activeElement 仍可信)。
  const docRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => () => {
    const a = document.activeElement
    if (a && a !== document.body && (bodyRef.current?.contains(a) || docRef.current?.contains(a))) focusHandoff = { scope, at: Date.now() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** 正文首行 ↑ / 首段段首 ← 回标题(K-24,titleNav 插件经它现读):画布满铺没有标题、只读标题不可编辑 → 不接。 */
  const titleUpRef = useRef<() => boolean>(() => false)
  titleUpRef.current = () => {
    if (fullCanvas || readOnly) return false
    setTitleFocus((n) => n + 1)
    return true
  }

  /** D-17「接着写」:新实例的编辑器建好、已聚焦到文首时调用。盘上正文就是旧实例写下的那份 → 旧 doc 原样接过来
   *  (含没进盘的顶插空段与重建窗口里打的字;多出的字随后走正常防抖保存落盘),再把选区放回原处。
   *  不进撤销栈:这不是一次编辑,是同一次编辑会话跨重建的延续。 */
  const continueFrom = (c: BodyCarry): void => {
    const view = layer.getView()
    if (!view) return
    let tr = view.state.tr
    if (pipe.body === c.body) {
      try {
        const prev = view.state.schema.nodeFromJSON(c.doc)
        if (!prev.eq(tr.doc)) tr = tr.replaceWith(0, tr.doc.content.size, prev.content)
      } catch { /* schema 对不上(插件启停换了 schema)→ 只按位置落光标 */ }
    }
    const max = tr.doc.content.size
    const at = (n: number) => tr.doc.resolve(Math.max(0, Math.min(n, max)))
    try {
      tr = tr.setSelection(TextSelection.between(at(c.anchor), at(c.head)))
    } catch { /* 落不进合法文字位就留在文首 */ }
    view.dispatch(tr.setMeta('addToHistory', false).scrollIntoView())
  }

  /** detached(C-02):标题框聚焦中被卸载(键盘导航换篇 / 关标签)时由 UnifiedTitle 的卸载冲洗调 —— 标签已经换篇或关了:
   *  · 不调 onRenamed(那会把标签拽回这篇)、不交接正文焦点 / 「接着写」;
   *  · 换库闸:开头认 pipe.retired(切号先 retireAll、别处删 / 挪走也会退休),改名前再比一次库根 —— 换了库就放弃,
   *    绝不按相对路径去新库里改名;
   *  · 写序:父级的卸载落盘(passive cleanup)会在本调用之后再往 pipe.chain 排一发写 —— 改名前把链排干,
   *    否则旧路径的写落在改名之后 = 幽灵文件。 */
  const doRename = async (next: string, focusKind: 'enter' | 'move' | null = null, detached = false): Promise<boolean> => {
    if (readOnly) return false
    if (detached && pipe.retired) return false
    const root = vaultRoot
    const rename = { vaultRoot, path }
    titleRenames.add(rename)
    try {
      syncFromEditor() // 快打字后立刻回车改名:先拉平防抖窗里的最后几击(Codex A4)
      await writeNow() // 待写先落旧路径(chain 串行:在途写全部排完)
      await flushAllScopes() // 全库 [[链接]] 重写前,其它面板待存文本先落盘
      if (detached) {
        await pipe.chain
        if (pipe.retired || usePageStore.getState().vaultRoot !== root) return false
      }
      const newPath = await amadeus.renamePageFile(path, next)
      if (newPath !== path) {
        remapNoteViewMemory(vaultRoot, path, newPath)
        remapFoldMemory(vaultRoot, path, newPath)
        pipe.retired = true // 本实例退休:再写旧路径 = 复活幽灵文件
        // 改名 IPC 窗口里刚打的字不该丢(Codex P0):按新路径补一发,随 key 重建被读回。
        // IPC await 期间可能又打了字(200ms 监听窗)→ 补写前再拉平一次(Codex 终审 P0)。
        syncFromEditor()
        const text = composeFm(pipe.fm, pipe.body)
        const writtenBody = pipe.body // 同步取:await 期间监听器还会改 pipe.body
        if (text !== pipe.lastSaved) {
          // 补写带 CAS(Codex 复核返修 P0-4):基线 = 搬过去的那份原文(= 本实例最后落盘的 lastSaved,按磁盘行尾)。对不上 =
          // 改名 IPC 期间别的窗口 / 改名传播改过新路径,或它又没了 → 不覆盖,把本实例的全文另存为冲突副本并提示;
          // 补写抛错不能吞(Codex 0b):存成新路径草稿 + 提示,新实例打开时会提示恢复。交接落定之后才改指标签、退休别的实例。
          try {
            const r = await amadeus.writeTextFile(newPath, toDisk(text, pipe.eol), { base: textFingerprint(toDisk(pipe.lastSaved, pipe.eol)) })
            if (r && r.ok === false && r.current !== toDisk(text, pipe.eol)) {
              try {
                toastRenameCopy(newPath, await writeConflictCopy(newPath, toDisk(text, pipe.eol)))
                void usePageStore.getState().refreshPages()
              } catch (e) {
                stashDraft(vaultRoot, newPath, text, pipe.lastSaved, pipe.slot, null)
                toastSaveFailed(newPath, e)
              }
            }
          } catch (e) {
            stashDraft(vaultRoot, newPath, text, pipe.lastSaved, pipe.slot, null)
            toastSaveFailed(newPath, e)
          }
        }
        // D-17:聚焦请求跨重建带给新实例 —— 必须在 remapScopePaths 之前落下(生产里它同步广播,标签当场改指、
        // 新实例可能在下面的 await 期间就挂上)。「进入正文」还没执行(源码模式等编辑器不在)→ 交给新实例执行这一次;
        // 已经执行过、光标在正文里 →「接着写」(旧 doc + 选区),绝不再执行一遍。
        // 档位由**本次 commit** 逐次携带(Codex 深夜 F2:原 5 秒时间窗会把「回车后 5 秒内点走改名」
        // 误判成回车改名 —— 凭空顶插空段还把焦点从用户点的控件抢回正文);点走 blur 的改名只在光标确在正文里时续上。
        // detached(C-02):标签已经不在这篇上,没有正文焦点可交接,也没有「接着写」。
        const pending = bodyFocusRef.current
        const view = layer.getView()
        if (!detached && focusKind && pending != null && typeof pending !== 'object') {
          pendingBodyFocus = { path: newPath, scope, req: pending, at: Date.now() }
        } else if (!detached && view?.hasFocus()) {
          const carry: BodyCarry = { place: 'restore', body: writtenBody, doc: view.state.doc.toJSON(), anchor: view.state.selection.anchor, head: view.state.selection.head }
          outgoingCarry.current = carry
          pendingBodyFocus = { path: newPath, scope, req: carry, at: Date.now() }
        }
        retireUnifiedPath(path, 'file', newPath) // 别的标签开着同一篇:一并停写旧路径(它们未落盘的字存成新路径的草稿,G2-03)
        remapScopePaths(path, newPath, 'file')
        await cascadeFdAfterRename(path, newPath)
        void usePageStore.getState().refreshPages()
        if (!detached) onRenamed?.(newPath)
      }
      return true
    } catch {
      // 撞名/非法名:调用方(UnifiedTitle)把输入框还原成旧名。脱离的改名没有输入框可还原,人也已经不在这篇上 —— 说一声。
      if (detached) window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.toast.renameDetachedFailed', { name: next }) } }))
      return false
    } finally {
      titleRenames.delete(rename)
    }
  }

  // 层级缩进的重算触发。tree 住在 fm 里、不在 doc 里 → 改层级不产生 PM 事务 → createCardDepthDeco
  // 的 decorations 不会自己重算(现象:认了爹但缩进要等下一次击键才出现;删掉中间那层后孙卡
  // 一直缩着不动)。canvas 行**真变过**才推 fmVer(见 deriveFmFromDoc 那句),挂在它上面正好。
  // ⚠️ 两条都是刻意的**收窄**,别图省事改回去:
  //  1. `updateState(state)` 而不是 dispatch 一笔空事务 —— 想要的只是「照现有 state 重画一次
  //     decoration」。空事务看着无害,实际要穿过 filterTransaction / appendTransaction / history /
  //     listener 一整排钩子,而这条 effect 恰好在撤销/重做收尾的那一刻触发,白给的风险面。
  //  2. 只在 **tree 真变了**时推:fmVer 每拖一次卡、挪一次元素都会涨,那些与缩进档位无关。
  const treeSeen = useRef<string>('')
  useEffect(() => {
    const now = JSON.stringify(parseCanvasJson(canvasLineOf(pipe.fm))?.tree ?? null)
    if (now === treeSeen.current) return
    treeSeen.current = now
    const view = layer.getView()
    if (view) view.updateState(view.state)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fmVer, layer])
  void fmVer // chrome 数据全部经 pipe.fm 派生,fmVer 只负责触发重渲
  const fmObj = foreignFmObject(pipe.fm)
  const icon = typeof fmObj.icon === 'string' && fmObj.icon.trim() ? fmObj.icon.trim() : null
  const cover = typeof fmObj.cover === 'string' && fmObj.cover.trim() ? fmObj.cover.trim() : null
  const coverYRaw = fmObj.cover_y
  const coverYNum = typeof coverYRaw === 'number' ? coverYRaw : typeof coverYRaw === 'string' ? parseFloat(coverYRaw) : NaN
  const coverY = Number.isFinite(coverYNum) ? Math.max(0, Math.min(100, coverYNum)) : 50

  const srcText = useMemo(() => (mode === 'source' ? composeFm(pipe.fm, pipe.body) : ''), [mode, fmVer]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 源码 ↔ 可视接力(评审 C-06):切换前(store 咽喉 → modeRelay)抓光标 / 视口高度 / 最后几击,切换后摆回去。 ──
  // 抓取必须在翻模式之前:之后 textarea 已经没了(见 modeRelay 顶注)。
  const relay = useRef<null | { to: 'source' | 'wysiwyg'; offset: number; bodyOff?: number; y: number; focused: boolean; bodyAtEnter?: string; struct?: string }>(null)
  const structKey = (): string => `${layoutLineOf(pipe.fm) ?? ''}\u0000${canvasLineOf(pipe.fm) ?? ''}`
  useEffect(() => {
    if (readOnly) return
    return registerModeCapture(modeKey, (to) => {
      const host = scrollHostOf(segAnchorRef.current)
      const top = hostTop(host)
      if (to === 'source') {
        syncFromEditor() // 此刻还在可视模式:拉平 listener 防抖窗里的最后几击 + 派生结构键(原来靠卸载时的 onFinalFlush)
        const view = layer.getView()
        const text = composeFm(pipe.fm, pipe.body)
        let offset = pipe.fm.length
        let y = 0
        let focused = false
        if (view) {
          const { head, $head } = view.state.selection
          focused = view.hasFocus()
          try { y = view.coordsAtPos(head).top - top } catch { /* 位置量不出:不校准滚动 */ }
          const anchor = $head.parent.isTextblock ? $head.parent.textBetween(Math.max(0, $head.parentOffset - 16), $head.parentOffset, undefined, '\ufffc') : ''
          const prefix = hostRaw.current?.serializePrefix(head)
          offset = alignByAnchor(text, pipe.fm.length + (prefix?.trimEnd().length ?? 0), anchor)
        }
        relay.current = { to, offset, y, focused, bodyAtEnter: pipe.body, struct: structKey() }
        return
      }
      const ta = srcTaRef.current
      if (!ta) return
      const offset = ta.selectionStart ?? 0
      let y = 0
      try { y = textareaCaretY(ta, offset) - top } catch { /* 同上 */ }
      relay.current = { ...(relay.current ?? {}), to, offset, bodyOff: offset - splitFm(ta.value).fmText.length, y, focused: document.activeElement === ta }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeKey, readOnly])
  const prevMode = useRef(mode)
  useLayoutEffect(() => {
    const prev = prevMode.current
    prevMode.current = mode
    if (prev === mode) return
    const r = relay.current
    const host = scrollHostOf(segAnchorRef.current)
    if (mode === 'source') {
      // 切过来前拉平进 pipe 的最后几击(防抖窗里的,隐藏编辑器的 listener 之后不再回写)照常排一发保存 —— 原来由卸载时的
      // onFinalFlush 排,编辑器不卸载了就得在这里补上,否则那几个字只在屏上、不进盘。
      schedule()
      const ta = srcTaRef.current
      if (!ta || r?.to !== 'source') return
      const keep = host.scrollTop
      ta.style.height = 'auto' // 先撑高(撑高 effect 排在后面),滚动容器才有高度可滚
      ta.style.height = `${ta.scrollHeight}px`
      host.scrollTop = keep
      const o = Math.min(r.offset, ta.value.length)
      ta.setSelectionRange(o, o)
      if (r.focused) ta.focus({ preventScroll: true })
      host.scrollTop += textareaCaretY(ta, o) - hostTop(host) - r.y
      return
    }
    // 源码 → 可视
    relay.current = null
    setSrcDraft(null)
    const raw = hostRaw.current
    const view = layer.getView()
    if (!raw || !view || !r || r.struct !== structKey()) {
      // 编辑器不在 / 没抓到进源码时的底 / 源码里改了分栏、画布结构键:按新正文整实例重建(折叠要拿新结构键重跑)。
      // ⚠️ 重建 = 一次新 parse,归属集合必须跟着换世代(与 reconcile 那两处同一条纪律,Codex P0-5)。
      // 漏在这里是潜伏的毁数据:在源码模式把某张卡的锚改坏 → 回可视时折叠失败、doc 零卡片,而
      // 上一代的集合仍然满足 deriveCanvasJson 的归属判据 → 派生出 `cards: []` → 整个 amadeus_canvas
      // 键被剥,全部卡片几何一次没。(sawRows 是分栏那边的同族布尔量,毛病更老,不在本轮动。)
      pipe.ownedCards.clear()
      setEditorKey((k) => k + 1)
      return
    }
    // 源码里的改动 = 用户自己的一次编辑:一步交给隐藏着的编辑器(进撤销栈,之前可视模式里的步骤随它映射、照样可撤)。
    // 没改过就一笔都不发 —— 否则规范化差异会凭空多出一个撤销步。
    if (pipe.body !== r.bodyAtEnter) raw.applyBody(pipe.body, false, true)
    if (r.to !== 'wysiwyg' || r.bodyOff == null) return
    const v = layer.getView()
    if (!v) return
    const size = v.state.doc.content.size
    const guess = r.bodyOff <= 0 ? 0 : raw.posAfterPrefix(pipe.body.slice(0, r.bodyOff)) ?? 0
    const sel = TextSelection.near(v.state.doc.resolve(Math.max(0, Math.min(guess, size))), -1)
    v.dispatch(v.state.tr.setSelection(sel).setMeta('addToHistory', false))
    if (r.focused) v.focus()
    try { host.scrollTop += v.coordsAtPos(sel.head).top - hostTop(host) - r.y } catch { /* 量不出就不校准 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])
  // 源码 / 阅读模式里失败或取消的 slash 项,回到可编辑状态再放回原文字。
  // readingBusy 也要跟:切进阅读要先存盘,这段时间里登记的,切换失败时 reading 从头到尾没变过。
  useLayoutEffect(() => {
    const held = (): boolean => srcRef.current || readingRef.current
    if (held() || !deferredSlashRestores.current.length) return
    requestAnimationFrame(() => {
      if (held()) return
      for (const restore of deferredSlashRestores.current.splice(0)) restore()
    })
  }, [mode, reading, readingBusy])
  // 源码 textarea 自动撑高(v3 SourceEditor 的 grow 同款):.amx-source 是 overflow:hidden,
  // 滚动交给外层容器 —— unified 首版漏带这一手,超过 min-height(60vh) 的尾部被整段裁掉且
  // 滚不到(真机第5振「粘贴图片后源码后面的内容不显示」,文件本身完好)。
  // 依赖限定到模式/内容(Codex 第5振评审 P2:无依赖数组=每次重渲染都强制同步布局测量)。
  const srcTaRef = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => {
    const el = srcTaRef.current
    if (mode === 'source' && el) {
      // 先 auto 再量:这一瞬内容变矮,滚动容器会把 scrollTop 夹小,撑回来后不会自己回去 —— 量之前记下、撑完还原
      // (否则切进源码时的视口接力、在长文下方打字都会被弹回上面去,C-06)。
      const host = scrollHostOf(el)
      const keep = host.scrollTop
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
      host.scrollTop = keep
    }
  }, [mode, srcDraft, srcText])
  // 页内查找替换(C-18):可编辑实例把本篇注册成 replace provider —— 所见即所得映射成 PM 事务(findReplace.ts),
  // 源码模式走 textarea(textareaFindProvider,保原生撤销栈)。只读实例不注册 = 查找条不给替换行。
  useEffect(() => {
    if (readOnly || reading) return
    if (mode === 'source') {
      const ta = srcTaRef.current
      return ta ? registerFindProvider(textareaFindProvider(ta)) : undefined
    }
    const el = bodyRef.current
    return el ? registerFindProvider(pmFindProvider(el, () => layer.getView())) : undefined
  }, [readOnly, reading, mode, layer])

  // 标注换图标(Notion 对齐 A5):点标注左上角的图标 → 页面图标那个选择器(.amx-iconpick)→ 写进令牌元数据位 `[!tip|🚀 …]`。
  // 图标挂件(blocks/markdown/callout.ts)只发事件;这里记下当时的节点,选完时文档变过(节点不是同一个)就不改。
  const [calloutIconPick, setCalloutIconPick] = useState<{ bqPos: number; node: ProseNode; x: number; y: number; current: string | null } | null>(null)
  useEffect(() => {
    const el = bodyRef.current
    if (!el || readOnly || reading || mode === 'source') return
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ bqPos: number; rect: DOMRect; current: string | null }>).detail
      // 只认本页主编辑器发的:画布卡片 / 嵌入的编辑器也在 bodyRef 里,它们的 bqPos 是另一份文档的位置
      const view = layer.getView()
      if (!view || e.target !== view.dom) return
      const node = view.state.doc.nodeAt(d.bqPos)
      // 令牌前有 HTML 原子的标注改不了令牌(见 calloutTokenEditable),不开选择器
      if (node && isCalloutQuote(node) && calloutTokenEditable(node)) setCalloutIconPick({ bqPos: d.bqPos, node, x: d.rect.left, y: d.rect.bottom + 4, current: d.current })
    }
    el.addEventListener('amadeus:callout-icon', on)
    return () => el.removeEventListener('amadeus:callout-icon', on)
  }, [readOnly, reading, mode, layer])
  const pickCalloutIcon = (icon: string | null): void => {
    const pick = calloutIconPick
    setCalloutIconPick(null)
    const view = layer.getView()
    if (!pick || !view?.editable || view.state.doc.nodeAt(pick.bqPos) !== pick.node) return
    // 只收 emoji(ASCII 词在元数据位里是 Obsidian 的 CSS 片段名);null = 去掉图标、回到按类型的缺省图标
    if (icon && !isCalloutIcon(icon)) { view.focus(); return }
    const tr = closeHistory(view.state.tr)
    if (setCalloutMeta(tr, pick.bqPos, { icon: icon ?? '' })) dispatchBlockColor(view, tr)
    view.focus()
  }

  return (
    <>
      {/* 顶栏胶囊的锚:恒在场(源码模式也在),只用来 `closest('.amx-pane')` 找本 pane 的插槽。
          日常零尺寸;输入行居中时也借它在标题上方留出首行需要的滚动余量。 */}
      <span ref={segAnchorRef} className="amx-seg-anchor" aria-hidden />
      {mode === 'source' ? null : (
        <CanvasSegPortal anchor={segAnchor} on={canvasOn} toggle={() => toggleCanvasRef.current()} leafId={scope} />
      )}
      {/* 画布模式满铺(用户 2026-08-17 拍板「像 AFFiNE 一样整个 view 显示」):封面/标题/属性整层
          不渲染,笔记体脱出 920px 纸面铺满面板。⚠️ 这几个槽位用 `x ? <A/> : null` 而不是把它们
          挪走 —— 静态 JSX 的子节点按位置对位,槽位在场就不会把后面的编辑器挤到别的 index 上重挂。 */}
      {fullCanvas || compact ? null : (
        <NoteCover
          page={path}
          cover={cover}
          coverY={coverY}
          readOnly={readOnly || reading}
          onSetCover={(c) => setFm({ cover: c ?? undefined, ...(c ? {} : { cover_y: undefined }) })}
          onSetCoverY={(y) => setFm({ cover_y: y })}
        />
      )}
      {fullCanvas ? null : (
      <div ref={docRef} className="amx-doc unified-page" data-unified-path={path} onFocusCapture={touchActive} onPointerDownCapture={touchActive}>
        <UnifiedTitle
          compact={compact}
          path={path}
          icon={icon}
          cover={cover}
          readOnly={readOnly || reading}
          onSetIcon={(em) => setFm({ icon: em ?? undefined })}
          onSetCover={(c) => setFm({ cover: c })}
          onRename={doRename}
          onDetachedRename={(next) => {
            const t = next.trim()
            if (t && t !== (path.split('/').pop() ?? path).replace(/\.md$/i, '')) void doRename(t, null, true)
          }}
          onEnterBody={(kind) => setBodyFocus(kind === 'enter' ? 'body-enter' : 'start')}
          focusSignal={titleFocus}
        />
        {!compact && <PropsDraftFlushContext.Provider value={propDrafts}><AmadeusPropertiesPanel
          fmExtra={foreignFmText(pipe.fm)}
          readOnly={readOnly || reading}
          notePath={path}
          onCommit={(yaml) => {
            pipe.fm = setForeignFm(pipe.fm, yaml)
            setFmVer((v) => v + 1)
            syncSrcDraft()
            pipe.pending = true
            void writeNow()
          }}
        /></PropsDraftFlushContext.Provider>}
        {/* 锁定条(C-07):锁着的笔记一眼看得出为什么打不了字,解锁就在手边。样式复用写盘状态条。 */}
        {readOnly && onUnlock && (
          <div className="mk-notice unified-savebar" data-lock="on" role="status">
            <LockIcon size={15} />
            <div className="mk-notice-body"><span>{t('unipage.lock.bar')}</span></div>
            <button type="button" className="btn sm" onClick={onUnlock}>{t('unipage.lock.unlock')}</button>
          </div>
        )}
        {/* 写盘状态条(D-04):写失败 → 常驻「未保存」+ 立即重试;上次没写成的草稿 → 恢复 / 丢弃。
            样式复用全局 `.mk-notice` 提示条(base.css),本处只在 amadeus-host.css 里改宽度与外距。 */}
        {!readOnly && saveFailed && (
          <div className="mk-notice is-error unified-savebar" data-save="failed" role="alert">
            <AlertCircle size={15} />
            <div className="mk-notice-body"><span><SaveFailureText /></span></div>
            <button type="button" className="btn sm" onClick={() => {
              if (pipe.retryTimer) {
                clearTimeout(pipe.retryTimer)
                pipe.retryTimer = null
              }
              void writeNow()
            }}>{t('unisave.failed.retry')}</button>
          </div>
        )}
        {!readOnly && draft && (
          <div className="mk-notice unified-savebar" data-save="draft" role="status">
            <History size={15} />
            <div className="mk-notice-body">
              <span>{t('unisave.draft.bar', { time: formatDateTime(draft.at) })}</span>
              <small>{t('unisave.draft.hint')}</small>
            </div>
            <button type="button" className="btn sm primary" onClick={restoreDraft}>{t('unisave.draft.restore')}</button>
            <button type="button" className="btn sm" onClick={discardDraft}>{t('unisave.draft.discard')}</button>
          </div>
        )}
      </div>
      )}
      {mode === 'source' ? (
        <textarea
          ref={srcTaRef}
          className="amx-source"
          value={srcDraft ?? srcText}
          spellCheck={spellcheck}
          onFocus={touchActive}
          onChange={(e) => {
            const v = e.target.value
            setSrcDraft(v)
            const { fmText, body } = splitFm(v)
            // 源码模式是**唯一**绕过 setAmadeusStructure 的写点(Codex P0):手删掉 amadeus_schema
            // 却留着 layout/canvas,文件下次打开就被 classifyPageSource 判 v3 → 升级链把 canvas
            // 从 fmExtra 里剥掉 = 几何永久丢失。这里只做「缺 schema 就补回」这一个方向的修复:
            // 用户想整个解散结构就把 layout/canvas 也删掉(那时 structureKeysFor 一行都不发)。
            pipe.fm = fixStructKeys(fmText)
            pipe.body = body
            schedule()
            typingDraft.current?.edit()
          }}
        />
      ) : null}
      {reading && readingDoc && <ReadingSurface
        snapshot={readingDoc}
        rootRef={readingRoot}
        scroll={() => scrollHostOf(segAnchorRef.current)}
        position={readingPosition.current}
        openLink={(href, kind) => {
          if (kind === 'wiki') { void scoped.getState().openWikiLink(href, path); return }
          if (href.startsWith('#')) {
            let title = href.slice(1)
            try { title = decodeURIComponent(title) } catch { /* malformed escapes remain literal */ }
            const heads = [...(readingRoot.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? [])]
            // 原文先比(目录块的 `#标题` 是原样编码的,标题里本来就带 `-` 的也要找得到),再按 slug 习惯把 `-` 当空格。
            const same = (t: string): HTMLElement | undefined => heads.find((h) => h.textContent?.toLowerCase() === t.toLowerCase())
            const heading = same(title) ?? same(title.replace(/-/g, ' '))
            if (heading) revealBlockAtTop(heading)
          } else if (hrefKind(href) === 'external') window.open(normalizeHref(href)!, '_blank', 'noopener,noreferrer')
          else if (hrefKind(href) === 'note') void scoped.getState().openWikiLink(noteLinkTarget(href, path, scoped.getState().pages), path)
          else if (hrefKind(href) === 'file' && !requestLink({ inner: href, src: path, attachment: true })) void amadeus.openAttachment(path, href)
        }}
      />}
      {/* Source and reading surfaces leave the owning editor mounted, preserving undo and pending transactions. */}
        <div
          ref={bodyRef}
          className={`page-view unified-body${canvasOn ? ' amx-canvas' : ''}${fullCanvas ? ' amx-canvas-full' : ''}`}
          data-guide-anchor={canvasOn || readOnly ? undefined : 'note-body'}
          style={mode === 'source' || reading ? { display: 'none' } : fullCanvas && mainCardTitle(path) ? { '--amx-main-title': JSON.stringify(mainCardTitle(path)) } as CSSProperties : undefined}
          aria-hidden={mode === 'source' || reading || undefined}
          data-bare
          onFocusCapture={() => { touchActive(); bodyUsed.current = true; setFocusedBlockApply(stableApply) }}
          onPointerDownCapture={touchActive}
        >
          {/* 模式钮(AFFiNE 同位:页面右上)。整篇零画布数据时也照常显示 —— 画布是任意笔记随时
              可用的能力,不是某种文件类型的特权;点进去只是换视角,不写盘(见 toggleCanvas)。 */}
          {fullCanvas && !readOnly && !compact && <NoteCanvasBackground page={path} binding={{
            read: () => foreignFmText(pipe.fm),
            write: async (yaml) => {
              if (pipe.readOnly || pipe.retired || pipe.dead || pipe.held) throw Error('Inactive document')
              const next = setForeignFm(pipe.fm, yaml)
              if (foreignFmText(next).trim() !== yaml.trim()) throw Error('Invalid metadata')
              pipe.fm = next
              setFmVer((v) => v + 1)
              syncSrcDraft()
              pipe.pending = true
              await writeNow(true)
              if (pipe.retired || pipe.dead || pipe.gone != null) throw Error('Document unavailable')
            },
          }} />}
          <CanvasStage
            path={path}
            vaultRoot={vaultRoot}
            active={canvasOn && mode !== 'source'}
            readOnly={readOnly}
            revealSelection={canvasReveal}
            getView={() => layer.getView()}
            main={canvasMain}
            mainStored={canvasDoc?.main != null}
            elements={canvasDoc?.elements}
            tree={canvasDoc?.tree}
            onElements={setCanvasElements}
            onTree={setCanvasTree}
            onMain={setCanvasMain}
            timeline={undoTimeline}
            histStepRef={stageHist}
            exportRef={stageExport}
            saveFile={(f) => saveOneFile(path, f)}
            // 粘贴/拖入画布的文字走宿主的同一条解析链(与 insertMd 逐字同源:显示形 → parserCtx)。
            parseMd={(md) => hostApi.current?.parseMd(md) ?? null}
            serializeMd={(frag) => hostApi.current?.serializeMd(frag) ?? null}
            storedMd={(frag) => hostApi.current?.serializeStored(frag) ?? null}
            onBlocksDeleted={onBlocksDeleted}
            notePages={() => scoped.getState().pages}
            onCommit={(newRef) => {
              if (newRef) pipe.ownedCards.add(newRef) // 本实例建的卡也算「负责得起」,见 deriveCanvasJson
              syncFromEditor() // 版本推送在 deriveFmFromDoc 里(canvas 行真变了才推)
              schedule()
            }}
          >
            <MilkdownProvider key={`${path}:${editorKey}${readOnly ? ':ro' : ''}`}>
              <UnifiedEditorHost
                path={path}
                pageDir={pageDir}
                body={pipe.body}
                onChange={onEditorChange}
                onFinalFlush={(stored) => {
                  pipe.body = stored
                  deriveFmFromDoc()
                  schedule()
                  setFmVer((v) => v + 1) // 切源码场景:srcText 用拉平后的 pipe 重算,别显示旧草稿
                }}
                skipFinalFlush={() => pipe.reconcileBusy > 0 || srcRef.current}
                hidden={() => srcRef.current || readingRef.current}
                deferSlashRestore={(restore) => deferredSlashRestores.current.push(restore)}
                apiRef={hostRaw}
                probe={probe}
                switchTiming={switchTiming}
                extraPlugins={editorPlugins}
                focusPlace={bodyFocus != null && typeof bodyFocus === 'object' ? 'start' : bodyFocus}
                onFocused={() => {
                  if (bodyFocus != null && typeof bodyFocus === 'object') continueFrom(bodyFocus)
                  setBodyFocus(null)
                }}
                onCard={makeCard}
                readOnly={readOnly}
                onAskTangu={canAskTangu ? (view) => askTangu(view, view.state.selection.from, view.state.selection.to) : undefined}
                aiMenu={canAi || (!readOnly && pluginSelActions.some((o) => o.item.output === 'none')) ? { items: canAi ? aiMenuItems : [], translate: canAi, more: canAi ? aiMoreItems : undefined, onPick: (id, view) => openAi(view, id), bar: selectionBarFor } : undefined}
                onAiPrompt={canAi ? (view) => openAi(view, 'prompt') : undefined}
              />
            </MilkdownProvider>
          </CanvasStage>
          {!canvasOn && !readOnly && <div className="page-tail" onClick={() => hostApi.current?.focusTail()} />}
          {agentLive && <AgentLiveCapsule />}
          {!readOnly && agentView.count > 0 && (
            <AgentChangeCapsule
              count={agentView.count}
              index={agentView.index}
              onReview={onAgentReview}
              onRevert={onAgentRevert}
              onKeep={() => { const v = layer.getView(); if (v) keepAgentChanges(v) }}
            />
          )}
        </div>
      <LinkHoverCard
        getView={() => layer.getView()}
        onOpenNote={(href, o) => void scoped.getState().openWikiLink(noteLinkTarget(href, path, scoped.getState().pages), path, o)}
      />
      {lightbox && (
        <OverlayPortal>
          <div className="amx-lightbox" onClick={() => setLightbox(null)} role="presentation">
            <img src={lightbox} alt="" />
          </div>
        </OverlayPortal>
      )}
      {aiPanel && canAi && (
        <OverlayPortal>
          <InlineAiPanel
            key={aiPanel.key}
            x={aiPanel.x}
            y={aiPanel.y}
            anchorTop={aiPanel.top}
            anchor={aiAnchor}
            title={aiPanel.title}
            hasSelection={aiPanel.hasSelection}
            askFirst={aiPanel.askFirst}
            run={runAi(aiPanel)}
            onApply={applyAi}
            onClose={closeAi}
            editorEl={bodyRef.current}
            // 翻译:卡头能临时换目标语言。换 key = 重开这张卡(在飞的请求随卸载中止),目标区间不动。插件的(card.language)按动作记住。
            language={aiPanel.language ? { value: aiPanel.language, onChange: (id) => { if (aiPanel.plugin) rememberSelectionLanguage(`plugin:${aiPanel.plugin}`, id); setAiPanel({ ...aiPanel, key: Date.now(), language: id }) } } : undefined}
            {...aiPanelPluginCard(aiPanel)}
          />
        </OverlayPortal>
      )}
      {ttsSetup && (
        <OverlayPortal>
          <TtsSetupCard x={ttsSetup.x} y={ttsSetup.y} anchorTop={ttsSetup.top} onOpenSettings={() => readTangu()?.tts?.openSettings()} onClose={() => setTtsSetup(null)} />
        </OverlayPortal>
      )}
      {movePick && !readOnly && (
          <NotePicker
            pages={scoped.getState().pages}
            exclude={path}
            onClose={() => { setMovePick(null); layer.getView()?.focus() }}
            onPick={(target) => {
              const pick = movePick
              setMovePick(null)
              const view = layer.getView()
              if (!view) return
              // 选择器开着的这段时间文档变了 → 旧区间不再指向那几块(同块菜单的 fail closed)。
              if (view.state.doc !== pick.doc) {
                window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.menu.stale') } }))
                return
              }
              void moveBlocksTo({ view, from: pick.from, to: pick.to, source: path, target, pages: [...scoped.getState().pages].sort(), serialize: (c) => hostApi.current?.serializeMd(c) ?? null })
                .then((moved) => { if (moved) { syncFromEditor(); schedule() } })
              view.focus()
            }}
          />
      )}
      {calloutIconPick && !readOnly && (
        <IconPicker x={calloutIconPick.x} y={calloutIconPick.y} current={calloutIconPick.current}
          onPick={pickCalloutIcon} onClose={() => { setCalloutIconPick(null); layer.getView()?.focus() }} />
      )}
      {/* 表格行首 / 列首把手的菜单(tableHover.ts 打开;只装表格区,不带整表的删除 / 复制)。 */}
      <TableAxisMenu getView={() => layer.getView()} readOnly={readOnly} />
      {/* 版块工具条:portal 进选中版块行尾的 widget(sections.ts);只读时插件不挂 widget。 */}
      {!readOnly && <SectionToolbar store={sectionTb.store} />}
      {/* 只读兜底(B-02):交互层已不在只读下开菜单,这里再挡一层 —— 菜单项全是改文档的动作。 */}
      {blockMenu && !readOnly && (
        <OverlayPortal>
          <OverlayAt className={`ctx-menu unified-block-menu${menuQuery.trim() ? ' is-searching' : ''}`} role="menu" aria-label={t('unipage.menu.aria')} x={blockMenu.x} y={blockMenu.y} onClick={(e) => e.stopPropagation()}
            onMouseOver={(e) => { if (turnSub && !(e.target as HTMLElement).closest('[data-sub]')) closeTurnSubSoon() }}>
            {menuSearchOn && (
              <BlockMenuSearch query={menuQuery} onQuery={(q) => { setMenuQuery(q); if (q.trim()) setTurnSub(null) }}
                turnItems={menuSearchTurnItems()} colorItems={menuSearchColorItems()} />
            )}
            {canAskTangu && (
              <>
                {/* 块级 AI 入口排首位(Notion ⋮⋮ 的 Ask AI 同位)。不走 withBlocks:那条收尾会把焦点拽回编辑器,
                    而这里焦点该留给侧栏输入框(引用落地后它自己 focus)。 */}
                <button role="menuitem" tabIndex={-1} data-act="ask" onClick={() => {
                  setBlockMenu(null)
                  const view = layer.getView()
                  if (!view || !restoreMenuTarget(view)) return
                  const r = layer.topRangeOf(view)
                  const sel = view.state.selection
                  if (r) askTangu(view, r.from, r.to)
                  else if (sel instanceof NodeSelection) askTangu(view, sel.from, sel.to)
                }}>
                  <MessageCircle size={13} /> {t('unipage.menu.askTangu')}
                </button>
                <div className="ubm-sep" role="separator" />
              </>
            )}
            {/* 「转换为 ›」(10-02 用户拍板 c2):12 个转换项不再平铺,收成一行 + 侧拉子菜单(与 Chat「添加会话 ›」同一种二级菜单);
                行尾灰字 = 当前类型,子菜单里同一项打勾。子菜单是 portal 里的兄弟浮层(不嵌在本菜单里:毛玻璃会让本菜单成为
                fixed 后代的包含块,见 DESIGN.md §4)。 */}
            {(() => {
              const items = turnIntoItems()
              if (!items.length) return null
              const kind = turnIntoCurrent()
              // 整张卡片选中时「卡片」不在可转换项里(卡不能再转卡),行尾灰字单独补
              const cur = items.find((it) => it.k === kind) ?? (kind === 'card' ? { icon: StickyNote, label: t('unipage.menu.card') } : undefined)
              const Icon = cur?.icon ?? Pilcrow
              return (
                <button role="menuitem" tabIndex={-1} data-sub="turnInto" aria-haspopup="menu" aria-expanded={!!turnSub}
                  className={turnSub ? 'is-open' : undefined}
                  onMouseEnter={(e) => openTurnSub(e.currentTarget, false)}
                  onClick={(e) => openTurnSub(e.currentTarget, true)}>
                  <Icon size={13} /> {t('unipage.menu.turnInto')}
                  <span className="ubm-sub-tail">{cur?.label}<ChevronRight size={13} /></span>
                </button>
              )
            })()}
            {isTableSelected(layer.getView()) && (
              <TableMenuSection view={layer.getView()!} cell={blockMenu.cell ?? null} onDone={() => setBlockMenu(null)} />
            )}
            {layer.getView() && <BlockColorMenu view={layer.getView()!} restore={() => restoreMenuTarget(layer.getView()!)} onDone={() => setBlockMenu(null)} rangeOf={(v) => layer.topRangeOf(v)} />}
            {layer.getView() && <ListNumberingMenu view={layer.getView()!} restore={() => restoreMenuTarget(layer.getView()!)} onDone={() => setBlockMenu(null)} />}
            <div className="ubm-sep" role="separator" />
            {/* 多块选中:置灰 + 说明(B-05:此前点了静默无效)。aria-disabled 而不是 disabled —— 禁用的按钮不出 title 提示。 */}
            {layer.getView() && layer.topRangeOf(layer.getView()!) ? (
              <button role="menuitem" tabIndex={-1} aria-disabled="true" title={t('unipage.menu.toNewColumnMulti')} data-act="toNewColumn" onClick={() => {
                window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('unipage.menu.toNewColumnMulti') } }))
              }}>
                <Columns2 size={13} /> {t('unipage.menu.toNewColumn')}
              </button>
            ) : layer.getView() && columnSplitApplies(layer.getView()!.state.selection) && (
              // 只对顶层单块列出(B-18):列表项 / 分栏里 / 卡片里点了 splitToColumn 静默拒绝。
              <button role="menuitem" tabIndex={-1} data-act="toNewColumn" onClick={() => withSelectedNode((view, sel) => {
                splitToColumn(view, sel.from, sel.to, sel.node) // 与 slash「分栏」共用(columns.ts)
              })}>
                <Columns2 size={13} /> {t('unipage.menu.toNewColumn')}
              </button>
            )}
            {layer.getView() && <ColumnWidthMenu view={layer.getView()!} restore={() => restoreMenuTarget(layer.getView()!)} onDone={() => setBlockMenu(null)} />}
            {/* 块在分栏的某一列里(B-08):整行解散回自然流,各列内容按列序排开。 */}
            {layer.getView() && columnRowOf(layer.getView()!.state.selection) != null && (
              <button role="menuitem" tabIndex={-1} data-act="unsplit" onClick={() => {
                setBlockMenu(null)
                const view = layer.getView()
                if (!view || !restoreMenuTarget(view)) return
                const rowPos = columnRowOf(view.state.selection)
                if (rowPos != null) {
                  if (isSectionRow(view.state.doc.nodeAt(rowPos))) removeSection(view, rowPos)
                  else unsplitRow(view, rowPos)
                }
                view.focus()
              }}>
                <Rows2 size={13} /> {t(isSectionRow(layer.getView()!.state.doc.nodeAt(columnRowOf(layer.getView()!.state.selection)!)) ? 'amxsec.remove' : 'unipage.menu.unsplit')}
              </button>
            )}
            {/* 卡片才有:把卡收回自然流(拖回主卡的键鼠等价物 —— 文档模式下没有舞台可拖)。
                条件渲染而不是「点了才 return」:对普通段落也显示一个点了没反应的菜单项是纯噪音。 */}
            {layer.getView()?.state.selection instanceof NodeSelection
              && (layer.getView()!.state.selection as NodeSelection).node.type.name === 'amadeusCanvasCard' && (
              <button role="menuitem" tabIndex={-1} onClick={() => withSelectedNode((view, sel) => {
                if (sel.node.type.name !== 'amadeusCanvasCard') return
                unwrapCard(view, String(sel.node.attrs.anchor))
                syncFromEditor()
                schedule()
              })}>
                <Undo2 size={13} /> {t('unipage.menu.backToDoc')}
              </button>
            )}
            {/* 与 Mod-D 同一份(blockLayer.duplicate,B-12):跨块选区整批(AFFiNE 的 Duplicate 也是「只选半行
                也复制整块」)、块选中复制该节点。画布卡(含跨块选区盖到的整卡)一律当场铸新锚并经 onCardsMinted
                进归属集合 —— 原样插入 = 两个同锚卡、整个 canvas 键作废(Codex P0-6);漏登记 = 派生冻结(C89b)。
                菜单这条再立刻拉平一次派生 + 排保存(原单卡支的做法),键盘那条走编辑器 onChange 的常规链。 */}
            <button role="menuitem" tabIndex={-1} onClick={() => {
              setBlockMenu(null)
              const view = layer.getView()
              if (!view || !restoreMenuTarget(view)) return
              if (layer.duplicate(view)) {
                syncFromEditor()
                schedule()
              }
              view.focus()
            }}>
              <Copy size={13} /> {t('unipage.menu.duplicate')}
            </button>
            {/* 选中的是一张图(右键图片即选中它):复制成真图片,能直接贴进聊天 / 别的应用。键盘 Mod+C 走同一份。 */}
            {(() => {
              const view = layer.getView()
              return view && selectedImage(view) && (
                <button role="menuitem" tabIndex={-1} data-act="copyImage" onClick={() => {
                  setBlockMenu(null)
                  const v = layer.getView()
                  if (!v || !restoreMenuTarget(v)) return
                  void copySelectedImage(v, path).then((ok) => {
                    window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate(ok ? 'unipage.menu.imageCopied' : 'unipage.menu.imageCopyFailed') } }))
                  })
                  v.focus()
                }}>
                  <CoverImageIcon size={13} /> {t('unipage.menu.copyImage')}
                </button>
              )
            })()}
            {/* 复制标题链接 / 复制块链接 / 移动到(B-15):只在真能用的时候露出 —— 块链接只给已有 `^id` 的块(不铸 ID)。 */}
            {(() => {
              const view = layer.getView()
              if (!view) return null
              const sel = view.state.selection
              const range = moveRangeOf(view)
              const link = sel instanceof NodeSelection ? blockLinkOf(sel.node, path, scoped.getState().pages) : null
              const movable = !!range && canMove(view.state.doc.slice(range.from, range.to).content)
              return (
                <>
                  {link && (
                    <button role="menuitem" tabIndex={-1} data-act="copyLink" onClick={() => { setBlockMenu(null); copyLink(link.link); layer.getView()?.focus() }}>
                      <Link2 size={13} /> {t(link.kind === 'heading' ? 'blocklinks.copyHeading' : 'blocklinks.copyBlock')}
                    </button>
                  )}
                  {movable && (
                    <button role="menuitem" tabIndex={-1} data-act="moveTo" onClick={() => {
                      setBlockMenu(null)
                      const v = layer.getView()
                      if (!v || !restoreMenuTarget(v)) return
                      const r = moveRangeOf(v)
                      if (r) setMovePick({ doc: v.state.doc, ...r })
                    }}>
                      <FileInput size={13} /> {t('blocklinks.moveTo')}
                    </button>
                  )}
                </>
              )
            })()}
            <button role="menuitem" tabIndex={-1} className="danger" onClick={() => withBlocks(
              (view, r) => {
                const removed = view.state.doc.slice(r.from, r.to).content
                view.dispatch(view.state.tr.delete(r.from, r.to).scrollIntoView())
                onBlocksDeleted(removed) // 与键盘删块同一条询问路径(assetDelete)
              },
              (view, sel) => {
                const removed = Fragment.from(sel.node)
                // 列里唯一的块:连这一列一起删(B-08)—— 只删块的话列里当场补回一个空段,空列永远删不掉。
                const cell = sel.$from.parent
                const col = cell.type.name === 'amadeusColumnCell' && cell.childCount === 1
                  ? removeEmptyColumnTr(view.state, sel.$from.before(), -1, true) : null
                view.dispatch(col ?? view.state.tr.deleteSelection().scrollIntoView())
                onBlocksDeleted(removed)
              },
            )}>
              <Trash2 size={13} /> {t('unipage.menu.delete')}
            </button>
          </OverlayAt>
          {turnSub && (() => {
            const current = turnIntoCurrent()
            return (
              <OverlayAt className="ctx-menu unified-block-submenu" role="menu" aria-label={t('unipage.menu.turnInto')}
                x={turnSub.x} y={turnSub.y} anchorTop={turnSub.anchorTop}
                onClick={(e) => e.stopPropagation()} onMouseEnter={() => clearTimeout(subCloseTimer.current)}>
                {turnIntoItems().map(({ k, icon: Icon, label, run }) => (
                  // 键位画在 ::after(data-key)里:不进按钮的文字,读菜单文字的地方(台架、读屏的名字)照旧只有「正文」「标题 1」
                  <button key={k} role="menuitemradio" aria-checked={k === current} tabIndex={-1} data-kind={k} onClick={run}
                    data-key={!isCoarsePointer() ? turnKeyHint(k) ?? undefined : undefined}>
                    <Icon size={13} /> {label}
                    {k === current && <Check size={13} className="ubm-check" />}
                  </button>
                ))}
              </OverlayAt>
            )
          })()}
        </OverlayPortal>
      )}
    </>
  )
}
