import { requestLink } from '@amadeus/lib/linkRequest'
// The markdown BlockType: a per-block Milkdown (WYSIWYG) editor.
// Milkdown is built on ProseMirror + remark, so a block's content serializes back to
// markdown through the SAME AST the compiler speaks — no lossy export into main.md.
//
// Editing model (per user spec):
//  - Enter           → native in-block newline (NEVER creates a block)
//  - Shift+Enter     → create a new block below and focus it
//  - Backspace at start of an empty block → delete it, focus the previous
//  - ArrowUp/Down past the top/bottom line → move the caret to the neighbour
//  - Mod+Shift+Up/Down → reorder the block within its column
//  - "/" at line start or after a space → slash menu (filterable)
//  - paste/drop an image → save under the page's .amadeus/ and embed it
// Keys/paste go through editorViewOptionsCtx, which ProseMirror checks before plugin
// keymaps, so these overrides win over the commonmark defaults.
//
// Images are stored as PORTABLE page-relative links (![](.amadeus/x.png)); for display
// they are rewritten to the amadeus-asset:// protocol and back on save (see @amadeus-shared/assets).

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Editor,
  EditorStateReady,
  ParserReady,
  commandsCtx,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  rootCtx,
  serializerCtx,
  type CmdKey,
} from '@milkdown/kit/core'
import {
  toggleStrongCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  linkSchema,
} from '@milkdown/kit/preset/commonmark'
import { toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm'
import { attentionSerializer, withoutBoundaryRefs } from './attentionFlanking'
import { cjkFriendlyRemark } from './cjkFriendly'
import {
  applyBgCommand,
  applyColorCommand,
  bgSchema,
  colorSchema,
  inlineHtmlMarksRemark,
  kbdSchema,
  subSchema,
  supSchema,
  toggleUnderlineCommand,
  underlineSchema,
} from './marks'
import { obsidianInlinePlugin, toggleObsHighlight } from './obsidianInline'
import { literalBoldPlugin, toggleLiteralBold } from './literalBold'
import { literalBoldEnabled } from './literalBoldFlag'
import { blankLineRemark, softBreakRemark, stripEmptyLineBr } from './softBreak'
import { tabIndent, tabOutdent } from './tabIndent'
import { commonmarkWithIndent, setTextAlignment, type TextAlignment } from './paragraphIndent'
import { gfmWithAnchoredRules } from './anchoredMarkRules'
import { structuralIndentRemark } from './structuralIndent'
import { serializeForSave } from './verbatim'
import { restoreEscapeSentinels } from './literalEscape'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { history } from '@milkdown/kit/plugin/history'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import { $prose } from '@milkdown/kit/utils'
import type { Ctx, MilkdownPlugin } from '@milkdown/kit/ctx'
import { DOMParser as PmDOMParser, DOMSerializer, Fragment, Slice, type MarkType, type Node as ProseNode } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { splitBlock } from '@milkdown/kit/prose/commands'
import { keymap } from '@milkdown/kit/prose/keymap'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { Milkdown, MilkdownProvider, useEditor, useInstance } from '@milkdown/react'
import { joinRel, toAssetUrl, toDisplayMarkdown, toStoredMarkdown, fromAssetUrl } from '@amadeus-shared/assets'
import { ATTACHMENT_CLIP_MIME, recentAttachmentCopy, rememberAttachmentCopy } from '../../lib/attachmentClipboard'
import { writeImageToClipboard } from '../../../lib/imageClipboard'
import { tabsToEntities, entitiesToTabs } from '@amadeus-shared/indentIo'
import { resolveRenderPage } from '../../lib/renderPageLink'
import { linkTarget, unescapeWikiOutsideFences, normalizeUrlLiterals } from '@amadeus-shared/links'
import { resolveFileLink } from '../../lib/vaultFiles'
import { wikiFilesEnabled } from '../../lib/wikiFiles'
import { emptyDb, emptyNoteView, serializeDb } from '@amadeus-shared/db/schema'
import { BLANK_SCENE_JSON, blankDrawing } from '@amadeus-shared/excalidraw/format'
import { amadeus } from '../../api'
import { getAttachmentPrefs } from '../../lib/attachments'
import { birthNavGuard, usePageStore, useScopedPageStore } from '../../store/pageStore'
import { registerBlockType, type BlockEditorProps, type FocusPlace } from '../registry'
import { markNoteSwitchTiming, type NoteSwitchTiming } from '../../unified/noteSwitchTiming'
import { usePluginStore } from '../../plugins/pluginStore'
import {
  BookmarkIcon, BulletedListIcon, CheckBoxCheckLinearIcon, CodeBlockIcon, DatabaseListViewIcon, DatabaseTableViewIcon,
  DividerIcon, EmbedIcon, FoldIcon, Heading1Icon, Heading2Icon, Heading3Icon, Heading4Icon, Heading5Icon, Heading6Icon,
  ImageIcon, LayoutIcon, LinkedPageIcon, PageIcon,
  NewPageIcon, NumberedListIcon, PenIcon, QuoteIcon, SelectIcon, TableIcon, TemplateIcon, TeXIcon, TextIcon,
  resolveIcon,
} from '../../components/icons'
import { IS_MAC_PLATFORM, wikilinkPlugin } from './wikilink'
import { codeExitPlugin } from './codeExit'
import { linkAtCursor, linkFollowPlugin, linkKindOfEvent, type LinkAtCursor } from './linkFollow'
import { captionOf, mdImagePlugin, withImageCaptionSchema } from './mdImage'
import { EMBED_UNSAFE_RE } from './wikiImageToolbar'
import { focusStructuralPrefix, structuralSourcePlugin } from './structuralSource'
import { editContextOf, slashItemApplies, type EditContext } from './menuContext'
import { blockPickerPlugin, closeBlockPicker } from './blockPicker'
import { takeMachineSlash } from './machineSlash'
import { applyTrigger, applyTypedTrigger, canAutoTriggerFromBlock, matchTrigger, posAtTextAnchor, slashRange, splitTail, textBeforeCursor, triggerAtCursor, unwrapAtStart, type Trigger } from './blockTriggers'
import { consumeSlash, type SlashConsumption } from './slashConsumption'
import { fullWidthWikiRule, mentionSuggestPlugin, selectionToolbarPlugin, setSpacedSlashLabels, slashSuggestPlugin, toolbarDismissKey, wikiSuggestPlugin, type SelRect, type WikiQuery } from './wikiAutocomplete'
import { InlineToolbar, TURN_LABEL_KEYS, type ToolbarAction, type ToolbarAiItem, type ToolbarBarModel } from './InlineToolbar'
import { Sparkles, Bot, BookOpen, MessageSquare, ListTodo, CalendarDays } from 'lucide-react'
import { moveSlash, moveSlashCategory, slashCategory, SLASH_TABS, type SlashCategory, type SlashTab } from './slashNavigation'
import './slashCategories.css'
import { rankSlashItems } from './slashSearch'
import { useNameConfirmation, useNameDictionary } from '../../lib/useNameSearch'
import { browseSlashItems, hasSlashPreview, SlashPreviewBody, slashRowKey } from './slashSuggested'
import { zoomOf } from '@lcl/engine'
import { useCapsuleSlide } from '../../../components/capsuleTabs'
import { openAppRef } from '../../../components/appRefs'
import { readTangu } from '../../plugins/tanguSeam'
import { OverlayPortal } from '../../lib/overlayPortal'
import { OverlayAt, UI_ZOOM_EVENT } from '../../lib/clampMenu'
import { fdDirOf } from '../../lib/fd'
import { fuzzyScore } from '../../lib/fuzzy'
import { WikiSuggest } from './WikiSuggest'
import { TagSuggest, tagSuggestPlugin } from './TagSuggest'
import { EmojiSuggest, emojiSuggestPlugin } from './EmojiSuggest'
import { footnoteInputRules, footnotePlugin } from './footnote'
import { tagPillPlugin } from './tagPill'
import { editorFocusPlugin, editorFocused } from './editorFocus'
import { retargetWikiInner } from './wikiRetarget'
import { BLANK_BUTTON_BLOCK } from '../button/format'
import { TOC_FENCE } from '@amadeus-shared/tocBlock'
import { TableOfContents, LayoutPanelTop } from 'lucide-react'
import { newDocAgentSpec, serializeDocAgentSpec } from '../documentAgent/format'
import { emptyTaskRemark, taskCheckboxPlugin } from './taskList'
import { calloutPlugin, calloutTitleRemark, handleFoldKeyDown, unescapeCalloutToken } from './callout'
import { bodyPairEarlyPlugin } from './bodyAutoPair'
import { hasRefDefinition, withLiteralBrackets } from './bracketEscape'
import { codeBlockPlugin } from './codeBlock'
import { spellcheckPlugin } from './spellcheck'
import { ASK_ALT, askString, askStringOrAlt } from '../../components/askString'
import { hrefKind, linkInputRule, normalizeHref, noteLinkTarget } from './linkHref'
import { droppedTextMarkdown, isPlainMultiline, plainLinesToParagraphs, singleLinePasteMode } from './plainPaste'
import { autolinkInputRule, autolinkSerializer } from './autolink'
import { parseBlockSubpath, splitLinkInner, wikiSafeUrl } from '@amadeus-shared/pdfLink'
import { useBlockSelection } from '../../store/blockSelection'
import { unescapeTagAtLineStart } from './tagEscape' // R-25:行首 #标签落盘不带反斜杠(I-17 行首 ==高亮== 在 text handler 里,见 textSafe.ts)
import { mathLivePreviewPlugin, unescapeMathSource } from './mathLivePreview' // LaTeX 实况预览:公式常驻纯文本,离行才渲染(见该文件）
import { pluginEditorExtensions } from '../../plugins/editorExtensions'
import { DatabaseDirectory } from '../database/DatabaseDirectory'
import { useDatabaseCore } from '../../plugins/databaseCore'
import { registerMessages, subscribeLocale, translate, useI18n } from '../../../i18n'
import { track } from '../../../achievements/store'

// 本文件的文案命名空间恒为 `mdblock.*`(别的组件在同一本全局字典里注册,撞键=静默覆盖)。
// ⚠️ 模块作用域的表(SLASH_ITEMS)只存**键**,取文案一律在渲染期 t()/translate() ——
//    在这里直接写中文会把文案冻在模块加载那一刻,切英文界面纹丝不动。
registerMessages({
  // ── 落盘产物默认名 ──────────────────────────────────────────────────────
  // ⚠️ 这些会变成**真实文件名 / 文档标题**。跟随语言,不是标识符 —— 全库无一处比较它们
  //    (对照真 hazard:同文件的列 id 是 frontmatter 键、状态选项是被 `v === opt` 比较的落盘值)。
  'mdblock.default.childNote': { zh: '未命名', en: 'Untitled' },
  'mdblock.default.database': { zh: '未命名多维表', en: 'Untitled database' },
  'mdblock.default.drawing': { zh: '白板', en: 'Whiteboard' },
  'mdblock.default.noteViewFolder': { zh: '笔记视图', en: 'Note view' },
  'mdblock.default.noteView': { zh: '未命名视图', en: 'Untitled view' },
  // `/表格` 骨架的表头(R-16):写进磁盘的「列 1 | 列 2」跟当前界面语言走,英文界面不再落中文表头。
  'amadeus.default.tableColumn': { zh: '列 {n}', en: 'Column {n}' },
  'mdblock.placeholder': { zh: '输入文字，或按 “/” 选择类型…', en: 'Type something, or press “/” to pick a block…' },
  // slash 菜单 / 移动端块面板的分组名
  'mdblock.group.ai': { zh: 'AI', en: 'AI' },
  'mdblock.category.all': { zh: '全部', en: 'All' },
  'mdblock.category.basic': { zh: '基础', en: 'Basic' },
  'mdblock.category.ai': { zh: 'AI', en: 'AI' },
  'mdblock.category.plugin': { zh: '插件', en: 'Plugins' },
  'mdblock.category.label': { zh: '命令分类', en: 'Command categories' },
  'mdblock.category.empty': { zh: '此分类暂无可用命令', en: 'No commands available in this category' },
  'mdblock.foot.category': { zh: '← → 分类', en: '← → Category' },
  'mdblock.slash.instructions': { zh: '页指令', en: 'Instructions' },
  'mdblock.slash.agentTask': { zh: 'Agent 任务', en: 'Agent task' },
  'mdblock.slash.prompt': { zh: '提示模板', en: 'Prompt' },
  'mdblock.group.basic': { zh: '基础', en: 'Basic' },
  'mdblock.group.list': { zh: '列表', en: 'Lists' },
  'mdblock.group.advanced': { zh: '高级', en: 'Advanced' },
  'mdblock.group.plugin': { zh: '插件', en: 'Plugins' },
  // 整块颜色(Notion 对齐 A1):只在搜索时出现(searchOnly),浏览时不占菜单
  'mdblock.group.color': { zh: '颜色', en: 'Color' },
  'mdblock.slash.colorDefault': { zh: '默认颜色', en: 'Default color' },
  'mdblock.slash.color.red': { zh: '红色', en: 'Red' },
  'mdblock.slash.bg.red': { zh: '红色背景', en: 'Red background' },
  'mdblock.slash.color.orange': { zh: '橙色', en: 'Orange' },
  'mdblock.slash.bg.orange': { zh: '橙色背景', en: 'Orange background' },
  'mdblock.slash.color.yellow': { zh: '黄色', en: 'Yellow' },
  'mdblock.slash.bg.yellow': { zh: '黄色背景', en: 'Yellow background' },
  'mdblock.slash.color.green': { zh: '绿色', en: 'Green' },
  'mdblock.slash.bg.green': { zh: '绿色背景', en: 'Green background' },
  'mdblock.slash.color.teal': { zh: '青色', en: 'Teal' },
  'mdblock.slash.bg.teal': { zh: '青色背景', en: 'Teal background' },
  'mdblock.slash.color.blue': { zh: '蓝色', en: 'Blue' },
  'mdblock.slash.bg.blue': { zh: '蓝色背景', en: 'Blue background' },
  'mdblock.slash.color.purple': { zh: '紫色', en: 'Purple' },
  'mdblock.slash.bg.purple': { zh: '紫色背景', en: 'Purple background' },
  'mdblock.slash.color.magenta': { zh: '品红', en: 'Magenta' },
  'mdblock.slash.bg.magenta': { zh: '粉色背景', en: 'Pink background' },
  'mdblock.slash.color.grey': { zh: '灰色', en: 'Gray' },
  'mdblock.slash.bg.grey': { zh: '灰色背景', en: 'Gray background' },
  // slash 菜单条目名(**唯一真源**,桌面菜单与移动端块面板共用)
  'mdblock.picker.query': { zh: '搜索内容类型', en: 'Search block types' },
  'mdblock.slash.text': { zh: '文本', en: 'Text' },
  'mdblock.slash.h1': { zh: '标题 1', en: 'Heading 1' },
  'mdblock.slash.h2': { zh: '标题 2', en: 'Heading 2' },
  'mdblock.slash.h3': { zh: '标题 3', en: 'Heading 3' },
  'mdblock.slash.h4': { zh: '标题 4', en: 'Heading 4' },
  'mdblock.slash.h5': { zh: '标题 5', en: 'Heading 5' },
  'mdblock.slash.h6': { zh: '标题 6', en: 'Heading 6' },
  'mdblock.slash.ul': { zh: '无序列表', en: 'Bulleted list' },
  'mdblock.slash.ol': { zh: '有序列表', en: 'Numbered list' },
  'mdblock.slash.todo': { zh: '待办', en: 'To-do list' },
  'mdblock.slash.taskList': { zh: '加入待办清单', en: 'Add to task list' },
  'mdblock.slash.event': { zh: '日程', en: 'Event' },
  'mdblock.slash.card': { zh: '卡片', en: 'Card' },
  'mdblock.slash.quote': { zh: '引用', en: 'Quote' },
  'mdblock.slash.fold': { zh: '折叠', en: 'Toggle' },
  'mdblock.slash.code': { zh: '代码块', en: 'Code block' },
  'mdblock.slash.table': { zh: '表格', en: 'Table' },
  'mdblock.slash.divider': { zh: '分割线', en: 'Divider' },
  'mdblock.slash.toc': { zh: '目录', en: 'Table of contents' },
  'mdblock.slash.math': { zh: '数学公式', en: 'Equation' },
  'mdblock.slash.wikilink': { zh: '链接笔记', en: 'Link to note' },
  'mdblock.slash.image': { zh: '图片', en: 'Image' },
  'mdblock.slash.columns': { zh: '分栏', en: 'Columns' },
  'mdblock.slash.section': { zh: '版块', en: 'Section' },
  'mdblock.slash.page': { zh: '页面', en: 'Page' },
  'mdblock.slash.database': { zh: '多维表', en: 'Database' },
  'mdblock.slash.drawing': { zh: '白板', en: 'Whiteboard' },
  'mdblock.linkView': { zh: '选择命名视图…', en: 'Choose a named view…' },
  'mdblock.slash.linkdb': { zh: '链接多维表', en: 'Link database' },
  'mdblock.slash.noteview': { zh: '笔记视图', en: 'Note view' },
  'mdblock.slash.template': { zh: '模板', en: 'Template' },
  'mdblock.slash.embed': { zh: '嵌入块引用', en: 'Embed block' },
  'mdblock.slash.bookmark': { zh: '书签', en: 'Bookmark' },
  'mdblock.slash.button': { zh: '按钮', en: 'Button' },
  'mdblock.slash.ai': { zh: 'AI 写作', en: 'AI writing' },
  // 弹框(askString)
  'mdblock.link.title': { zh: '插入链接', en: 'Insert link' },
  'mdblock.link.editTitle': { zh: '编辑链接', en: 'Edit link' },
  'mdblock.link.remove': { zh: '移除链接', en: 'Remove link' },
  // 选区工具栏「转换为」做不成时的提示(I-19:此前点了静默无效,或在单元格里把表劈成两张)
  'mdblock.turn.failed': { zh: '这里不能转换为「{kind}」', en: "Can't turn this into {kind} here" },
  'mdblock.link.label': { zh: '输入或粘贴地址（裸域名会自动补 https://)', en: 'Type or paste an address (a bare domain gets https:// added)' },
  'mdblock.bookmark.title': { zh: '插入书签', en: 'Insert bookmark' },
  'mdblock.bookmark.label': { zh: '粘贴链接地址（https:// 开头）；YouTube 链接会直接内嵌播放器。', en: 'Paste a link (starting with https://); a YouTube link embeds the player directly.' },
  'mdblock.embed.title': { zh: '嵌入块引用', en: 'Embed a block reference' },
  'mdblock.embed.label': { zh: '形如 笔记名#块ID（块菜单「复制嵌入引用」可得）；也可只填笔记名嵌整篇首块。', en: 'Shaped like note-name#block-id (the block menu’s “Copy embed reference” gives you one); a note name alone embeds that note’s first block.' },
  'mdblock.embed.confirm': { zh: '嵌入', en: 'Embed' },
  // 提示条
  'mdblock.toast.staleTarget': { zh: '文件已创建，但原插入位置已失效（笔记已切换或块已删除）', en: 'The file was created, but the original insert position is gone (the note changed or the block was deleted)' },
  'mdblock.toast.slashFailed': { zh: '「{label}」失败：{message}', en: '“{label}” failed: {message}' },
  'mdblock.plugin.runNotString': { zh: 'run() 必须返回字符串，实际是 {type}', en: 'run() must return a string, but it returned {type}' },
  'mdblock.plugin.runTooLong': { zh: 'run() 返回内容过长', en: 'run() returned too much content' },
  'mdblock.plugin.runControlChars': { zh: 'run() 返回内容含控制字符', en: 'run() returned content containing control characters' },
  // 「粘贴为」菜单
  'mdblock.pasteAs.title': { zh: '粘贴为', en: 'Paste as' },
  'mdblock.pasteAs.link': { zh: '链接', en: 'Link' },
  'mdblock.pasteAs.bookmark': { zh: '书签卡', en: 'Bookmark card' },
  'mdblock.pasteAs.bookmarkHint': { zh: '默认', en: 'Default' },
  'mdblock.pasteAs.embed': { zh: '内嵌', en: 'Embed' },
  'mdblock.pasteAs.embedHint': { zh: '播放器 / 网页', en: 'Player / web page' },
  // 菜单空态与脚注
  'mdblock.menu.noMatch': { zh: '无匹配项', en: 'No matches' },
  // 编辑器根的可达名(P-10):读屏进到正文时念出这是什么,而不是一个无名的文本框。
  'mdblock.editorLabel': { zh: '笔记正文', en: 'Note body' },
  'mdblock.menu.noDatabase': { zh: '库里还没有多维表（用 /多维表 新建一个）', en: 'No databases in this vault yet (create one with /database)' },
  'mdblock.foot.select': { zh: '↑↓ 选择', en: '↑↓ Select' },
  'mdblock.foot.confirm': { zh: '↵ 确认', en: '↵ Confirm' },
  'mdblock.foot.insert': { zh: '↵ 插入', en: '↵ Insert' },
  'mdblock.foot.embed': { zh: '↵ 嵌入', en: '↵ Embed' },
  'mdblock.foot.close': { zh: 'esc 关闭', en: 'esc Close' },
})

/** 白板/导图文件名:`白板 2026-07-16 15.04.05`,时间戳格式照 Obsidian Excalidraw 插件。
 *  时间戳同时兜住 saveAttachment 的撞名 -N —— 它把后缀插在**最后**一个扩展名前
 *  (`x.excalidraw.md` → `x.excalidraw-1.md`),而这两种文件全靠复合后缀被挡在笔记之外。 */
export function stampedFileName(kind: string): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${kind} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
}

/** 序列化输出 → 落盘 md 的统一规范化(**唯一入口,勿分叉**):
 *  新打的 [[链接]] 在重解析成 wikilink 节点前仍是纯文本,remark 会转义成 \[\[(索引抽不到,双链失联);
 *  math 纯文本的 _ * { } 被转义(x_i→x\_i);`> [!note]-` 的 `[` 被转义 Obsidian 不认;空段落落成 <br />。
 *  行首 `#tag` 被转义成 `\#tag`(标签索引与 Obsidian 都不认,R-25;须在 unescapeMathSource 之前,见 tagEscape.ts)。
 *  (行首 `==高亮==` 的 `\==`(I-17)与成对字面 `[词]` 的 `\[`(K13b)不在这里:在序列化器的 text handler 里去,
 *   只碰正文文字 —— 整串上分不清 HTML / 图片说明里用户写的反斜杠,见 textSafe.ts。)
 *  markdownUpdated 监听器与 UnifiedPage.serializeNow(flush 前同步快照)都必须走这里 ——
 *  Codex 终审 P0:serializeNow 曾绕过本链,快打字后立刻改名会把 \[\[ 持久化成死链。 */
export function normalizeSerializedMd(markdown: string): string {
  // restoreEscapeSentinels 必须在最后:用户写的转义(D-11)以占位穿过上面这串反转义,再换回 `\`(见 ./literalEscape)。
  const urls = normalizeUrlLiterals(unescapeWikiOutsideFences(markdown))
  return restoreEscapeSentinels(stripEmptyLineBr(unescapeCalloutToken(unescapeMathSource(unescapeTagAtLineStart(urls)))))
}
/** v4 整篇落盘(D-18):没被编辑的顶层块逐字写回原文,其余走序列化 + normalizeSerializedMd(见 ./verbatim)。
 *  监听器、UnifiedPage.serializeNow 与 canonical(isPristine 的规范形)**必须同用这一个** —— 口径一分叉,
 *  「只是规范化了一下」就会被判成用户改动,回灌时凭空出冲突副本。 */
export function serializeUnified(ctx: Ctx, doc: ProseNode): string {
  // 成对字面 `[词]` 不带反斜杠(K13b / K12h,见 ./bracketEscape):要看得见整篇有没有链接定义才安全,所以只在这里打开,
  // 包住整个 serializeForSave(它的回退路径会再序列化);单块(v3)、剪贴板、片段只是文件的一部分,照旧保留 `\[`。
  // 逐字回填的块在序列化时只是占位,看不到那里的链接定义 —— 按文档查,有就整篇保留。
  return withLiteralBrackets(!hasRefDefinition(doc), () => serializeForSave(ctx, doc, normalizeSerializedMd))
}
/** 块内片段(切块切出的后半段 / 剪贴板结构化复制)的序列化结果 → markdown。
 *  stripEmptyLineBr:空段落别落成 `<br />`(切块切出的那半段常以空段落打头,否则新块开头凭空多一个);
 *  unescapeCalloutToken:切出来的那半段也可能带 callout 令牌;
 *  unescapeTagAtLineStart:片段行首的 `#tag` 同样别带反斜杠(R-25;行首 `==` 在 text handler 里,两条路径共用);
 *  unescapeMathSource:与落盘同一套公式反转义 —— 公式里读时补回的反斜杠(R-01)在 PM 里是字面,
 *  不反转义就成了 `\\{`,切块后的新块再解析一次又翻一倍、剪贴板给外部应用的也是错的。 */
export function normalizeFragmentMd(markdown: string): string {
  return restoreEscapeSentinels(stripEmptyLineBr(unescapeCalloutToken(unescapeMathSource(unescapeTagAtLineStart(markdown)))))
}
// Sentinel slash scaffold: insert a cross-note embed cell from a copied `![[ ]]` ref.
const EMBED_SENTINEL = '\u0000__amadeus_embed__'
const LINKDB_SENTINEL = '\u0000__amadeus_linkdb__'
const BOOKMARK_SENTINEL = '\u0000__amadeus_bookmark__'
// 同族 sentinel：模板选择 / 图片选取 / 分栏（触发动作，不插入文本，\u0000 开头保证不与真实文本撞车）。
const TEMPLATE_SENTINEL = '\u0000__amadeus_template__'
const IMAGE_SENTINEL = '\u0000__amadeus_image__'
const COLUMN_SENTINEL = '\u0000__amadeus_column__'
const DATABASE_SENTINEL = '\u0000__amadeus_database__'
const DRAWING_SENTINEL = '\u0000__amadeus_drawing__'
const CARD_SENTINEL = '\u0000__amadeus_card__'
/** 版块(方向 B,page/5):只有 v4 统一编辑器认(UnifiedPage.applySlash → sections.insertSection)。 */
const SECTION_SENTINEL = '\u0000__amadeus_section__'
/** `/ai`(评审 G3-07):v4 统一实例开正文 AI 面板(UnifiedPage.applySlash 接)。 */
const AI_SENTINEL = '\u0000__amadeus_ai__'
const INSTRUCTIONS_SENTINEL = '\u0000__amadeus_instructions__'
const AGENT_TASK_SENTINEL = '\u0000__amadeus_agent_task__'
const PROMPT_SENTINEL = '\u0000__amadeus_prompt__'
// 2026-11-15 方案 ⑤:「加入待办清单」= 转成方框行再弹 @ 面板(选日期写 @日期,选「不设日期」写 @todo);
// 「日程」= 只插 @ 弹日期面板(这一行只进日历)。只在 v4 统一实例里落地(UnifiedPage.applySlash)。
const TASK_LIST_SENTINEL = '\u0000__amadeus_task_list__'
const EVENT_SENTINEL = '\u0000__amadeus_event__'
/** 整块颜色(Notion 对齐 A1):`<sentinel>bg:blue` / `fg:red` / `clear`。只在 v4 统一实例里落地(UnifiedPage.applySlash)。 */
const BLOCK_COLOR_SENTINEL = '\u0000__amadeus_block_color__:'
/** 颜色 slash 项的 scaffold → 要上的颜色;不是颜色项返回 null。clear = 字色与底色一起清。 */
export function blockColorFromScaffold(scaffold: string): { bg?: string; fg?: string } | null {
  if (!scaffold.startsWith(BLOCK_COLOR_SENTINEL)) return null
  const rest = scaffold.slice(BLOCK_COLOR_SENTINEL.length)
  if (rest === 'clear') return { bg: '', fg: '' }
  const [ch, v] = rest.split(':')
  return ch === 'bg' ? { bg: v } : ch === 'fg' ? { fg: v } : null
}

const NOTEVIEW_SENTINEL = '\u0000__amadeus_noteview__'

// Notion /page:在当前笔记的 .fd 子文件夹里新建子页面(触发动作,同族 sentinel)。
const PAGE_SENTINEL = '\u0000__amadeus_page__'

interface BlockKeys {
  insertAfter(content?: string): void
  deleteEmpty(): void
  mergePrev(): void
  arrow(dir: 'prev' | 'next', goalX?: number): void
  moveDir(dir: 'up' | 'down'): void
  /** 请求把焦点送回**本块**(改动导致整块重挂后用它把光标要回来)。 */
  selfFocus(place: FocusPlace): void
}

/** slash 选中后由外部(applySlash)驱动编辑器的两个操作(单事务、直接改文档,不经 store)。 */
export interface SlashOps {
  /**
   * 删掉光标前触发用的 '/';返回删后块是否为空以及一个受保护的恢复操作。
   * 只有文档还是删除后的样子才恢复,不覆盖用户后来的输入;光标挪走了就不动光标。
   */
  consume(): SlashConsumption
  /** 删 '/' 并把当前块原地转换为前缀类型(光标原位、无重挂载)。false = 结构不允许,文档没动(调用方提示,B-18)。 */
  transform(trig: Trigger): boolean
}

/** 占位提示只在「聚焦中的空块」显示(Notion 同款;此前所有空块齐刷刷提示,实报扰视)。
 *  焦点态读 editorFocus(经 focus/blur 事务写进 state)—— decorations(state) 拿不到 view,不能直接问 hasFocus。 */
// text 取**函数**而非字符串:编辑器只建一次,字面量会把占位文案冻在建实例那一刻,
// 切语言后空块仍显示旧语言(装饰是每次 state 变化现算的,现取即可跟上)。
function placeholderPlugin(text: () => string) {
  return $prose(
    () =>
      new Plugin({
        key: new PluginKey('amx-placeholder'),
        props: {
          decorations(state) {
            if (!editorFocused(state)) return null // 未聚焦:空块保持全空白
            const { doc } = state
            const empty =
              doc.childCount === 1 && !!doc.firstChild?.isTextblock && doc.firstChild.content.size === 0
            if (!empty || !doc.firstChild) return null
            return DecorationSet.create(doc, [
              Decoration.node(0, doc.firstChild.nodeSize, { class: 'is-empty', 'data-placeholder': text() }),
            ])
          },
        },
      }),
  )
}

function imageFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null
  for (const f of Array.from(dt.files)) if (f.type.startsWith('image/')) return f
  return null
}

/** 当前 PM 选区若正好是一份附件,返回「库内 markdown 引用 + 主进程解析用 ref」。 */
export function selectedAttachment(view: EditorView): { reference: string; ref: string } | null {
  const sel = view.state.selection
  let reference = ''
  let image: ProseNode | null = null
  if (sel instanceof NodeSelection) {
    if (sel.node.type.name === 'image') image = sel.node
    else if (sel.node.type.name === 'paragraph' && sel.node.childCount === 1 && sel.node.firstChild?.type.name === 'image') {
      image = sel.node.firstChild
    } else reference = sel.node.textContent.trim()
  } else if (!sel.empty) {
    reference = view.state.doc.textBetween(sel.from, sel.to).trim()
  }
  if (image) {
    const src = String(image.attrs.src ?? '')
    const ref = fromAssetUrl(src) ?? src
    if (!ref || /^(?:https?:|data:|blob:)/i.test(ref)) return null
    // 图下说明(title)跟着引用走:库内粘回来说明还在。转义同序列化器:`\` `"` 加反斜杠;
    // 能拼成字符引用的 `&`(`&quot;` `&copy;` `&#169;` …)写成 `\&`,否则粘回来被解码成 `"` `©`。alt 同理。
    const amp = (t: string): string => t.replace(/&(?=[#A-Za-z])/g, '\\&')
    const cap = captionOf(image)
    const title = cap ? ` "${amp(cap.replace(/[\\"]/g, (c) => `\\${c}`))}"` : ''
    const alt = amp(String(image.attrs.alt ?? '').replace(/\\/g, '\\\\'))
    return { reference: `![${alt}](${ref}${title})`, ref }
  }
  const wiki = /^!\[\[([^\]\n]+)\]\]$/.exec(reference)
  if (!wiki) return null
  let ref = wiki[1].replace(/\|\d+\s*$/, '').trim()
  // 媒体/PDF 定位片段不是文件名的一部分;真实含 # 文件名仍由 resolveAttachment 的精确路径兜底。
  const hash = ref.indexOf('#')
  if (hash > 0 && /\.[a-z0-9]{1,10}$/i.test(ref.slice(0, hash))) ref = ref.slice(0, hash)
  return ref ? { reference, ref } : null
}

/** 选中的是一张图片附件时,给出引用 + 它在页面上画出来的 <img>(`![](…)` 图片节点,或 `![[x.png]]` 嵌入图)。
 *  网页 / 手机复制图片从这张 <img> 取字节:显示得出来就取得到,不用另走一遍附件解析。
 *  只认一个文本块之内、范围里恰好一张图;笔记 / PDF 嵌入块的预览里带图也不算。 */
export function selectedImage(view: EditorView): { reference: string; ref: string; img: HTMLImageElement } | null {
  const hit = selectedAttachment(view)
  const sel = view.state.selection
  if (!hit) return null
  const imageNode = sel instanceof NodeSelection && (sel.node.type.name === 'image' || sel.node.firstChild?.type.name === 'image')
  if (!imageNode && !/\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(hit.ref)) return null
  if (!(sel instanceof NodeSelection) && !sel.$from.sameParent(sel.$to)) return null
  const pos = sel instanceof NodeSelection ? sel.from : sel.$from.before()
  const el = view.nodeDOM(pos)
  if (!(el instanceof HTMLElement)) return null
  const imgs = (el instanceof HTMLImageElement ? [el] : [...el.querySelectorAll('img')]).filter((img) => {
    if (!(img.currentSrc || img.src)) return false
    try {
      const at = view.posAtDOM(img, 0)
      return at >= sel.from && at <= sel.to
    } catch { return false }
  })
  return imgs.length === 1 ? { ...hit, img: imgs[0] } : null
}

/** 把选中的图片复制成真图片(块菜单「复制图片」)。桌面走主进程(原生图片 + 文件);网页 / 手机写 PNG + 引用文字。 */
export async function copySelectedImage(view: EditorView, pagePath: string): Promise<boolean> {
  const hit = selectedImage(view)
  if (!hit) return false
  const ok = amadeus.copyAttachment
    ? await amadeus.copyAttachment(pagePath, hit.ref, hit.reference).catch(() => false)
    : await writeImageToClipboard(hit.img.currentSrc || hit.img.src, hit.reference).then(() => true, () => false)
  if (ok) rememberAttachmentCopy(hit.reference, hit.ref)
  return ok
}

/** Forsion 自己写入的 attachment flavor 优先于同一剪贴板里的 native image/file。 */
function internalAttachmentReference(dt: DataTransfer | null, raw: string): string | null {
  if (!dt) return null
  try {
    const explicit = dt.getData(ATTACHMENT_CLIP_MIME).trim()
    if (explicit && (!raw || explicit === raw)) return explicit
  } catch { /* Chromium/平台未暴露自定义 flavor */ }
  const recent = recentAttachmentCopy()
  // macOS AppKit 会把同一 pasteboard item 暴露成 text/plain + Files/public.file-url,但 Chromium
  // 不转发自定义 UTI;短时引用因此同时保存在同源 localStorage,跨窗口也能恢复。只要文本本身是
  // 一整份附件引用且同时有原生文件 flavor,仍应优先贴引用,不能把库内文件再导入一份。
  const types = Array.from(dt.types ?? [])
  const nativeFile = dt.files.length > 0 || types.some((t) => /^(?:files|public\.file-url|text\/uri-list)$/i.test(t))
  const recentFileMatches = !!recent && Array.from(dt.files).some((file) =>
    file.name === recent.fileName || (/\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(recent.fileName) && file.type.startsWith('image/')))
  if (recent && (recent.reference === raw || (!raw && nativeFile && recentFileMatches))) return recent.reference
  if (!raw) return null
  return nativeFile && isAttachmentReferenceText(raw) ? raw : null
}

/** 一整份库内附件引用的文字形态:`![[x.png|200]]`,或 `![alt](库内路径)` / `![alt](库内路径 "说明")`。
 *  没说明时路径照旧可以带 `"`(`attachments/a"b.png`);带说明时说明里可以有 `)` 与转义引号。 */
export function isAttachmentReferenceText(raw: string): boolean {
  return /^!\[\[[^\]\n]+\]\]$/.test(raw)
    || /^!\[[^\]\n]*\]\((?!https?:|data:|blob:)(?:[^)\n]+|[^)\n"]+\s+"(?:[^"\\\n]|\\.)*")\)$/i.test(raw)
}

// 光标是否在本块「首/末视觉行」——决定 ↑↓ 该在块内移行还是跳去邻块。
// 不用 view.endOfTextblock('up'/'down'):Chromium ≥150 起它在多行文本块中段就返回 true(实测:
// Electron 40=Chromium140 正常,网页端 Chrome 150 失灵),导致 ↑↓ 无法在块内上下行、只会跳块。
// 改测光标 rect 对块自身逐行 rect——与浏览器版本/缩放无关;测不到时退回 endOfTextblock(旧行为)。
// 判据:光标行带 vs **块内首/末位置的光标行带**(coordsAtPos(1) / coordsAtPos(size-1))。
//
// ⚠️ 别再改回「量 DOM 元素矩形」那一路(selectNodeContents(view.dom).getClientRects())。
//   栽过三次,原因是同一件事:**行内元素的盒子不等于行**。一条含 KaTeX 公式的单行,
//   getClientRects() 会炸出十几个子盒(strut 1px×0、各层 vlist 13~17px 高),它们的 bottom
//   都落在光标上沿之上 —— 无论按 min-top 比、还是按「有没有盒子在我上面」问、还是按高度滤碎片,
//   都会把单行块判成「上面还有一行」,于是 ↑ 既不出块、块内又无处可去,光标困死在这一行
//   (用户实报「特殊行上不去」;探针 scripts/arrow-trap.check.cjs 逐格实测)。
//   coordsAtPos 返回的是**光标位置的行带**,天生只描述行、不受行内元素高度影响。
//   也不用 view.endOfTextblock:Chromium ≥150 起它在多行文本块中段就返回 true(取不到坐标时才回退它)。
function atBlockEdge(view: EditorView, dir: 'up' | 'down'): boolean {
  const caret = caretBand(view)
  if (!caret) return view.endOfTextblock(dir)
  // 参照点用 Selection.atStart/atEnd 解出来的**文本位置**,不是裸的 1 / size-1。
  // ⚠️ 表格(以及任何「顶层节点不是 textblock」的结构)上,裸位置落在表格结构边界而不是单元格文本里,
  //   coordsAtPos 会返回结构矩形 —— 光标在中间行时上下都判成「还有别的行」,↑↓ 双向困死在表格里
  //   (Codex 评审提出怀疑,scripts/arrow-trap.check.cjs 的「表格块」用例实测坐实)。
  let edge: { top: number; bottom: number }
  try {
    const ref = dir === 'up' ? Selection.atStart(view.state.doc).from : Selection.atEnd(view.state.doc).to
    edge = view.coordsAtPos(ref)
  } catch {
    return view.endOfTextblock(dir)
  }
  const tol = Math.max(4, (caret.bottom - caret.top) * 0.5)
  return dir === 'up' ? caret.top <= edge.top + tol : caret.bottom >= edge.bottom - tol
}

/** 当前光标的**行带**(视口 top/bottom)。取不到回 null。 */
function caretBand(view: EditorView): { top: number; bottom: number } | null {
  const domSel = (view.dom.ownerDocument.defaultView ?? window).getSelection()
  if (!domSel || domSel.rangeCount === 0) return null
  const range = domSel.getRangeAt(0)
  let r: DOMRect | undefined = range.getBoundingClientRect()
  if (!r.height) r = range.getClientRects()[0]
  if (!r?.height) {
    try {
      const c = view.coordsAtPos(view.state.selection.head)
      return { top: c.top, bottom: c.bottom }
    } catch {
      return null
    }
  }
  return { top: r.top, bottom: r.bottom }
}

/** 当前光标的视口 X(goal column)——跨块 ↑↓ 时带给邻块,落点保持同一水平列(标准编辑器行为)。 */
function caretClientX(view: EditorView): number | undefined {
  const sel = (view.dom.ownerDocument.defaultView ?? window).getSelection()
  if (!sel || sel.rangeCount === 0) return undefined
  const range = sel.getRangeAt(0)
  let r = range.getBoundingClientRect()
  if (!r.height) { const rs = range.getClientRects(); if (rs.length) r = rs[0] }
  return r.left
}

/** 视口点 → DOM 命中点。caretRangeFromPoint(Blink,Chrome 150 实测可靠)优先,caretPositionFromPoint 作标准回退。
 *  刻意本地声明这两个方法(而非用 lib.dom 的 deprecated 签名),避开弃用告警且明确 Chromium-only 用法。 */
function caretNodeAtPoint(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const d = doc as Document & {
    caretRangeFromPoint?(x: number, y: number): Range | null
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null
  }
  const range = d.caretRangeFromPoint?.(x, y)
  if (range) return { node: range.startContainer, offset: range.startOffset }
  const pos = d.caretPositionFromPoint?.(x, y)
  return pos ? { node: pos.offsetNode, offset: pos.offset } : null
}

/** 把光标落在本块「首/末视觉行」上最接近 goalX 的位置(跨块进入时用)。
 *  目标点 = 内容盒的顶/底边内一点(首/末行)× 夹进盒内的 goalX;命中点 posAtDOM 转 PM 位置
 *  (不依赖失灵的 endOfTextblock);测不到退回行首/尾。 */
function posAtGoalX(view: EditorView, place: FocusPlace, goalX: number): number | null {
  const box = view.dom.getBoundingClientRect()
  const x = Math.min(Math.max(goalX, box.left + 2), box.right - 2)
  const y = place === 'end' ? box.bottom - 4 : box.top + 4
  const hit = caretNodeAtPoint(view.dom.ownerDocument, x, y)
  if (!hit || !view.dom.contains(hit.node)) return null
  try {
    return view.posAtDOM(hit.node, hit.offset)
  } catch {
    return null
  }
}

// export:UnifiedPage(v4 统一实例)复用整套插件栈;此前仅 MarkdownBlock/PlainMarkdownEditor 两个同文件宿主。
export function MilkdownInner({
  initial,
  onChange,
  keys,
  saveImage,
  saveFiles,
  uploadImage,
  onOpenWiki,
  wikiOpenable = true,
  getPageNames,
  getFiles,
  isWikiResolved,
  wikiIcon,
  focusPlace,
  focusGoalX,
  focusAnchor,
  onFocused,
  blockId,
  slashOpsRef,
  onSlashPick,
  readOnly = false,
  unified = false,
  standalone = false,
  attachmentPagePath,
  linkSource,
  extraPlugins,
  onAskTangu,
  aiMenu,
  switchTiming,
}: {
  initial: string
  onChange: (md: string) => void
  keys: BlockKeys
  saveImage: (file: File) => Promise<string | null>
  saveFiles: (files: File[]) => Promise<void>
  /** 粘贴图片交给宿主(统一编辑器:带上传占位,见 unified/bodyUploads.ts);缺 = 存完在光标处插图片(v3)。 */
  uploadImage?: (file: File) => void
  /** opts.newTab:⌘/Ctrl+点击、中键(L-11)或「在新标签页打开光标处链接」;宿主转给 openWikiLink 的第三参。 */
  onOpenWiki: (name: string, opts?: { newTab?: boolean }) => void
  /** onOpenWiki 真能打开东西吗(无 vault 的记录正文等传 noop 的宿主给 false):false = 图片不挂右上角「打开」键,不出点了没反应的键。 */
  wikiOpenable?: boolean
  getPageNames: () => string[]
  /** vault 非笔记文件([[补全的文件候选);缺 = 只补全页面。 */
  getFiles?: () => string[]
  /** [[链接]] 是否解析得到(未解析 → 黯淡渲染);缺省恒 true(整篇宿主等无 vault 场景照旧)。 */
  isWikiResolved?: (name: string) => boolean
  /** [[链接]] 目标笔记的 emoji 图标(渲染在链接文字前);缺省无图标。 */
  wikiIcon?: (name: string) => string | undefined
  focusPlace: FocusPlace | null
  /** 跨块 ↑↓ 进入时的目标水平列(视口 X);有则落在首/末行的该列,无则落行首/尾。 */
  focusGoalX?: number
  /** 源码模式切回时带来的「光标前文本」:块内按它找回落点(见 lib/modeCursor)。 */
  focusAnchor?: string
  onFocused: () => void
  /** 块身份;缺 = 整篇宿主 PlainMarkdownEditor(走自带 history、不接块选中)。 */
  blockId?: string
  /** slash 选中时由外部(MarkdownBlock)驱动编辑器:消费触发 '/' / 原地转换(单事务,见 blockTriggers)。 */
  slashOpsRef?: { current: SlashOps | null }
  /** slash 菜单选中项的处理(= MarkdownBlock.applySlash);缺 = 不启用 slash(整篇宿主)。 */
  onSlashPick?: (it: SlashItem) => void
  readOnly?: boolean
  /** v4 统一实例模式(UnifiedPage):不挂 softBreakRemark(标准 md 分段落盘),Enter/Shift+Enter/
   *  方向键出块/块重排全部放行 PM 原生 —— 整篇一个实例,没有「邻块」可跳。 */
  unified?: boolean
  /** 独立编辑器(PlainMarkdownEditor:插件卡片、记录页):没有邻块可切 —— Shift+Enter 就地分段,别把光标后的内容切走交给 no-op 的 insertAfter(丢字)。 */
  standalone?: boolean
  /** 有值时,整份附件选区会同时写入 OS 原生图片/文件剪贴板。 */
  attachmentPagePath?: string
  /** 正文里的链接按哪个库内文件解析同名与相对路径;缺 = attachmentPagePath。记录正文用:它属于一张表,不是笔记,附件那一套不适用。 */
  linkSource?: string
  /** 宿主追加的 Milkdown 插件(UnifiedPage 的块交互层等)。⚠️ 须传稳定引用:编辑器只建一次。 */
  extraPlugins?: MilkdownPlugin[]
  /** 选区工具栏的「问 Tangu」(评审 G3-04):宿主有侧栏对话才传,拿到的是当前 view(选区现读)。缺 = 不出按钮。 */
  onAskTangu?: (view: EditorView) => void
  /** 选区工具栏的正文 AI(评审 G3-07):宿主能做才传;选中一项交回宿主(带当前 view)开预览面板。
   *  items = 「AI ▾」里的改写动作;translate = 动作区的「翻译」(id 'translate');more = ⋯ 里的插件动作,按选区现算
   *  (插件的 when 要看选了多少)。 */
  aiMenu?: { items: ToolbarAiItem[]; translate?: boolean; more?: (from: number, to: number) => ToolbarAiItem[]; onPick: (id: string, view: EditorView) => void
    /** 动作区整份(2026-11-21):给了就由它画动作区与 ⋯。close = 收起格式栏(动作带走了选区时调)。 */
    bar?: (from: number, to: number, close: () => void) => ToolbarBarModel }
  /** UnifiedPage 的本地切换计时，不参与编辑器行为。 */
  switchTiming?: NoteSwitchTiming
}) {
  const ready = useRef(false)
  const pagePathRef = useRef(attachmentPagePath)
  pagePathRef.current = attachmentPagePath
  const linkSourceRef = useRef(linkSource)
  linkSourceRef.current = linkSource ?? attachmentPagePath
  const keysRef = useRef(keys)
  keysRef.current = keys
  const saveImageRef = useRef(saveImage)
  saveImageRef.current = saveImage
  const saveFilesRef = useRef(saveFiles)
  saveFilesRef.current = saveFiles
  const uploadImageRef = useRef(uploadImage)
  uploadImageRef.current = uploadImage
  const wikiRef = useRef(onOpenWiki)
  wikiRef.current = onOpenWiki
  const wikiOpenableRef = useRef(wikiOpenable)
  wikiOpenableRef.current = wikiOpenable
  const pageNamesRef = useRef(getPageNames)
  pageNamesRef.current = getPageNames
  const resolvedRef = useRef<(n: string) => boolean>(() => true)
  resolvedRef.current = isWikiResolved ?? (() => true)
  const iconRef = useRef<(n: string) => string | undefined>(() => undefined)
  iconRef.current = wikiIcon ?? (() => undefined)
  const [wiki, setWiki] = useState<WikiQuery | null>(null)
  const [mention, setMention] = useState<WikiQuery | null>(null) // "@" 提及页面
  const [tagQ, setTagQ] = useState<WikiQuery | null>(null) // "#" 标签补全(L-14)
  const tagDismissedFrom = useRef<number | null>(null) // Esc 闩锁(同 @)
  const [emojiQ, setEmojiQ] = useState<WikiQuery | null>(null) // ":" emoji 短代码补全(I-21)
  const emojiDismissedFrom = useRef<number | null>(null) // Esc 闩锁(同 #)
  const [slash, setSlash] = useState<WikiQuery | null>(null) // "/" 命令菜单(query 驻留文档,同 @/[[)
  const [picker, setPicker] = useState<WikiQuery | null>(null)
  const [pickerQuery, setPickerQuery] = useState('')
  const pickerOpenRef = useRef(false)
  const [toolbar, setToolbar] = useState<SelRect | null>(null) // 选中文字上浮的格式工具栏
  const [pasteAs, setPasteAs] = useState<PasteAs | null>(null) // 粘贴链接后的「粘贴为」菜单
  // Esc 闩锁:记住被关掉的那个 '@' / '/' 锚点,同锚点不再弹(否则下一击键 plugin 又 report → 关不掉)。
  const mentionDismissedFrom = useRef<number | null>(null)
  const slashDismissedFrom = useRef<number | null>(null)
  // `[[` 同款(L-21):此前唯独它没闩 —— Esc 关掉后下一击键 / 光标一动面板又弹,紧跟的回车把正文改写成 `[[候选]]`。
  const wikiDismissedFrom = useRef<number | null>(null)
  // handleKeyDown 闭包只建一次读不到 state → 用 ref 镜像弹窗开启态,供 '/' 分支避让。
  const wikiOpenRef = useRef(false)
  const mentionOpenRef = useRef(false)
  const [loading, getInstance] = useInstance()
  const parsedAt = useRef<number | undefined>(undefined)
  const ps = useScopedPageStore() // 本面板那份文档 store(撤销/重做、库存订阅都必须对着自己那篇)

  /** 用 Milkdown 自己的序列化器把任意节点转成 markdown(自定义 mark / 待办 attrs 一并认)。 */
  const serialize = (node: ProseNode): string => {
    let out = ''
    getInstance()?.action((ctx) => { out = ctx.get(serializerCtx)(node) })
    return normalizeFragmentMd(out)
  }

  // 插件编辑器扩展(ctx.registerEditorExtension)启停 / 重载:**不再重建编辑器**(评审 G1-06)。
  // 此前注册表代次挂在 useEditor 的 deps 上 → milkdown destroy + create,焦点、撤销栈、listener 防抖窗里
  // 最近 ~200ms 的字全丢,组字中重建还把拼音写盘。现在由 pluginEditorExtensions 自己订阅注册表、原地重配。

  useEditor((root) => {
    const handleKeyDown = (view: EditorView, event: KeyboardEvent): boolean => {
      const { state } = view
      const sel = state.selection

      // 文档级撤销/重做:页内块(有 blockId)一律交给 pageStore 统一历史 —— 覆盖跨块的增删/合并/
      // 移动/斜杠转换,不再是各块各自的 ProseMirror 历史(碎片化 + 顺序错乱)。stopPropagation 防
      // PageView 兜底监听重复触发。整篇宿主 PlainMarkdownEditor 无 blockId → 走自带 history。
      const undoKey = event.key.toLowerCase() // Cmd+Shift+Z 时 event.key='Z',须大小写不敏感
      if (blockId && (event.metaKey || event.ctrlKey) && (undoKey === 'z' || undoKey === 'y')) {
        event.preventDefault()
        event.stopPropagation()
        const st = ps.getState()
        if (undoKey === 'y' || event.shiftKey) st.redo()
        else st.undo()
        return true
      }

      // 块级 markdown 触发:行首触发符(#{1,6} / - * + / 1. / > / [])+ 空格 → 单事务
      // 「删触发符 + 原地转换」(blockTriggers.ts)。preventDefault 抢在 Milkdown 内置 input rules
      // 前 —— 内置标题规则是「叠加」(h1 打 ## 变 h3),列表/引用规则在标题节点里根本不触发。
      // 统一 Notion 语义:# 设级别(同级幂等)、标题上 -/> 先降段落再转、[] 直接成待办。
      // 唯一例外:标题正文允许以 `1. ` 开头；这里保留字面文字，不自动降成有序列表。
      if (event.key === ' ' && sel.empty && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const trig = triggerAtCursor(sel.$from)
        if (trig && canAutoTriggerFromBlock(sel.$from.parent.type.name, trig) && applyTypedTrigger(view, trig, ' ')) {
          event.preventDefault()
          return true
        }
      }

      if (handleFoldKeyDown(view, event)) {
        event.preventDefault()
        return true
      }
      // 打开光标处链接(L-20):Alt+Enter / Alt+Shift+Enter(与引擎命令同一份生效热键,可改键)。
      // 光标不在链接上就不接 —— 照旧交给后面(v3 的 Shift+Enter 切块等)。
      const linkKind = linkKindOfEvent(event)
      if (linkKind) {
        const target = linkAtCursor(state)
        if (target) {
          event.preventDefault()
          openLinkTarget(target, linkKind === 'followNewTab')
          return true
        }
      }
      if (event.key === 'Enter') {
        if (event.shiftKey) {
          // unified:放行 PM 原生 = 段内硬换行(Notion 语义);块世界才是「切块」。
          if (unified) return false
          if (standalone) return splitBlock(view.state, view.dispatch)
          // 切块,不是「新建空块」:光标后还有内容就把它切到新块去,只有在块尾才是新建空块。
          // splitTail 返回 null = 已在块尾(或结构切不动)→ 退回旧行为。
          keysRef.current.insertAfter(splitTail(view, serialize) ?? undefined)
          return true
        }
        return false
      }
      // 标题/列表/待办/引用的 Markdown 标记在 PM 中是节点属性，不是真字符。光标位于正文行首时，
      // ← 进入可编辑源码；Backspace 进入后只删一个字符（通常先删渲染所需的尾随空格）。
      // 这条必须排在 unified/keyboard 的整块降级/列表脱壳之前，才不会再把 `### ` / `- [ ] `
      // 当成一个不可进入的原子。
      const bareHorizontal = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      // 裸方向键/退格都先交给结构源码入口自己判定 DOM 行首。原生 Home/← 刚移动完时，
      // 浏览器选区可能已经在行首、EditorState 还落后一拍；在这里先看旧 sel 会把第一键吞掉。
      if (bareHorizontal) {
        if (event.key === 'ArrowLeft' && focusStructuralPrefix(view)) {
          event.preventDefault()
          return true
        }
        if (event.key === 'Backspace' && focusStructuralPrefix(view, true)) {
          event.preventDefault()
          return true
        }
      }
      if (event.key === 'Backspace') {
        // v4 统一实例的退格全部归 unified/keyboard.ts 的 backspaceKeymap(三段阶梯 + callout + 列表脱壳
        // + 前块整块型只选中)。这里的块世界实现只在 v3 生效,两套并存会互相打架。
        if (unified) return false
        if (!sel.empty) return false
        if (sel.$head.pos !== Selection.atStart(state.doc).$head.pos) return false
        // 行首退格:非空标题先降级为段落(Notion 式)。这也解开「在标题开头堆了字面 '#' 号后,
        // 段落级 markdown 输入规则(列表/引用/标题)在标题节点里不触发」的卡死 —— 回到段落即恢复。
        const parent = sel.$head.parent
        const paraType = state.schema.nodes.paragraph
        if (parent.type.name === 'heading' && parent.content.size > 0 && paraType) {
          // ⚠️ 用 applyTrigger 而不是自己 dispatch setBlockType:后者改完编辑器会被整个重建,
          //   焦点掉回 body —— 于是「行首退格」在标题块上只生效一次(标题降成正文),之后再怎么按
          //   都毫无反应,永远并不进上一块(用户实报「在一个块的开头无法删除进入上一个块」;
          //   探针 scripts/backspace-merge.check.cjs 逐次实测 activeElement=BODY)。
          //   applyTrigger 是本文件既定的「原地转换、光标原位、无重挂载」通道(与空格触发符/斜杠菜单同源)。
          // 这一步只改节点类型,焦点本该原地不动。曾经「降完级焦点掉回 body、第二次退格再无反应」
          // 并不在这里 —— 病在 PageView 的折叠外壳会随「这一行还是不是标题」变换元素类型,导致
          // React 卸载重建整棵子树(连编辑器一起)。见 PageView 里 .amx-hfold-wrap 的告警。
          // 仪器:npm run check:bsfocus
          view.dispatch(state.tr.setBlockType(sel.$head.start(), sel.$head.end(), paraType))
          return true
        }
        // 行首退格:先脱掉列表/引用外壳(Notion 语义),脱完才轮到「与上一块合并」。
        // 不这么做,首块的 `- [ ] x` 会走 mergePrev —— 而首块没有上一块,于是那个 checkbox
        // **永远删不掉**(用户实报);非首块则是「还没去掉待办就整块并进上面」,同样不对。
        if (unwrapAtStart(view)) return true
        if (state.doc.textContent.trim() === '') keysRef.current.deleteEmpty()
        else keysRef.current.mergePrev()
        return true
      }
      if (event.key === 'ArrowUp') {
        if (unified) return false // 整篇一实例:无邻块可跳/可重排,全放行原生
        if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
          keysRef.current.moveDir('up')
          return true
        }
        // sel.empty 守卫:有选区时裸 ↑ 让 ProseMirror 原生把选区折叠到块内(否则多行选区的 bbox 顶=首行→误判出块跳走)。
        if (sel.empty && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && atBlockEdge(view, 'up')) {
          keysRef.current.arrow('prev', caretClientX(view))
          return true
        }
        return false
      }
      if (event.key === 'ArrowDown') {
        if (unified) return false
        if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
          keysRef.current.moveDir('down')
          return true
        }
        if (sel.empty && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && atBlockEdge(view, 'down')) {
          keysRef.current.arrow('next', caretClientX(view))
          return true
        }
        return false
      }
      if (event.key === 'Escape') {
        // [[ / @ / 斜杠等浮层开着时它们的捕获监听先吃掉 Esc,到得了这里 = 无浮层 → 选中本块(Notion 式)
        if (!blockId) return false
        ;(view.dom as HTMLElement).blur()
        useBlockSelection.getState().select(blockId)
        return true
      }
      // '/' 命令菜单不再由 keydown 接管 —— 改由 slashSuggestPlugin 从文档读 query 触发
      // (query 驻留文档、字符不被吞、空格自动关成字面文本;见 wikiAutocomplete.slashSuggestPlugin)。
      return false
    }

    /**
     * 复制:选区**恰好盖住整个文本块**且该块不是普通段落 → 连行结构一起序列化成 markdown
     * (`- [ ] x` / `## x` / `> x`);只选了半行几个字 → 照旧纯文本。
     *
     * 为什么必须自己写:待办的 checkbox 是 CSS ::before,**根本不在文档里**,默认的纯文本复制
     * 只拿得到文字(用户实报「check box 无法被复制」);而 plugin-clipboard 自带的那个把
     * 「ul>li>p>text」这种单链也判成 isPureText,同样退化成纯文本 —— 单行待办正好落进它的盲区。
     */
    const clipboardTextSerializer = (slice: Slice, view: EditorView): string => {
      // 块与块之间空一行(D-14):单个 `\n` 贴到 markdown 编辑器里是软换行,两段就并成了一段。
      const plain = (): string => slice.content.textBetween(0, slice.content.size, '\n\n')
      // 整张图片被选中(NodeSelection)→ 纯文本 flavor 给字面 markdown。默认的 textBetween 对
      // image 这种无文本叶子返回**空串**:编辑器内粘贴靠 text/html 没事,复制到聊天框/别的编辑器
      // 却是一片空白。`![[…]]` 那条形态本来就是文本、一直给字面源码,两边口径得一致。
      // 路径取 vault 相对(fromAssetUrl 的原样),与 `![[base]]` 一样是「库里找得到」的口径;
      // ⚠️ 天花板:贴回子目录笔记时页相对解析可能不同,库内粘贴走的是 text/html 不受影响。
      const only = slice.content.childCount === 1 ? slice.content.firstChild : null
      // 块把手/右键可选中外层 paragraph;切片会多这一层,同样解出其中唯一的图片。
      const onlyImage = only?.type.name === 'image'
        ? only
        : only?.type.name === 'paragraph' && only.childCount === 1 && only.firstChild?.type.name === 'image'
          ? only.firstChild
          : null
      if (onlyImage) {
        const src = String(onlyImage.attrs.src ?? '')
        return `![${String(onlyImage.attrs.alt ?? '')}](${fromAssetUrl(src) ?? src})`
      }
      const sel = view.state.selection
      const { $from, $to } = sel
      // 结构化(带 markdown)的三种:整块选中(NodeSelection —— `$from.parentOffset` 是相对外层的,旧判据对它恒假,
      // 块选中复制退化成纯文字,D-14 / B-06)、跨块选区(从段落中间选到待办,`- [ ]` 不许丢)、恰好盖住整个文本块。
      const whole = sel instanceof NodeSelection || !$from.sameParent($to) ||
        ($from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size)
      if (!whole) return plain()
      // 只看 firstChild 不够:「从一个段落一直选到下面的待办」时首块是段落,会退回纯文本、
      // 把后面那条的 `- [ ]` 丢掉(Codex 复审)。只要**任意一个**顶层块不是普通段落就走 markdown。
      let structured = false
      slice.content.forEach((n) => { if (n.type.name !== 'paragraph') structured = true })
      if (!structured) return plain()
      // 块选中的列表项(Esc 选中 / ⠿):切片里是光秃秃的 list_item,doc 收不下 —— 套回它所在的那只列表。
      const content = sel instanceof NodeSelection && sel.node.type.name === 'list_item' && /_list$/.test($from.parent.type.name)
        ? Fragment.from($from.parent.type.create($from.parent.attrs, slice.content))
        : slice.content
      const doc = view.state.schema.topNodeType.createAndFill(undefined, content)
      if (!doc) return plain()
      // 复制分栏内容(v4 unified)时剥锚注释行:锚脱离本文件的 amadeus_layout 就是散标记,
      // 贴到别处只会污染目标(规范:锚随文件,不随剪贴板)。v3 编辑器内永远不出现标记,零影响。
      // ⚠️ `\/?` 不能省:2026-08-19 画布卡改成 `<!-- a k -->…<!-- /a k -->` 双标记包裹之后,
      //    这里只剥开标记 → 复制一张卡,末尾必跟一行 `<!-- /a xxxx -->` 贴到微信/浏览器里
      //    (用户 2026-08-20 实报)。两种形态见 shared/amadeus/compiler/markers.ts。
      // ⚠️ 只在切片里**真的有**卡/分栏节点时才剥(Codex 2026-08-20):锚是那两种节点的序列化器
      //    现生成的,别的切片里一行都不会有;而「收回卡片」留下的惰性锚是**合法正文字面**
      //    (compiler 明说不回收),无差别正则会把用户自己的那一行连同标题/列表一起悄悄吞掉。
      let structural = false
      doc.descendants((n) => {
        if (/^amadeusCanvasCard$|^amadeusColumn/.test(n.type.name)) structural = true
        return !structural
      })
      // 纯文本给人看:关掉 attention 边界编码(`**注意：**&#x540E;面` 贴进微信就是乱码,见 withoutBoundaryRefs)。
      // 与落盘同一条规范化(D-14):片段那条(normalizeFragmentMd)不还原 `\[\[`,多块复制时双链被转义成 `\[\[x]]`。
      // 从裸序列化出发只过一次 —— 叠在 serialize() 的片段规范化上,公式反转义会跑两遍。
      let out = withoutBoundaryRefs(() => {
        let raw = ''
        getInstance()?.action((c) => { raw = c.get(serializerCtx)(doc) })
        return normalizeSerializedMd(raw)
      })
      if (structural) out = out.replace(/^<!--\s*\/?a\s+[A-Za-z0-9_-]+\s*-->[ \t]*\n?/gm, '')
      // entitiesToTabs:缩进段落序列化出的 &#9; 归一成字面制表符,外部应用不见实体垃圾(评审 P2)。
      const md = entitiesToTabs(out)
      return md.trim() || plain()
    }

    const insertImage = async (view: EditorView, file: File): Promise<void> => {
      const url = await saveImageRef.current(file)
      if (!url) return
      const imageType = view.state.schema.nodes.image
      if (!imageType) return
      view.dispatch(view.state.tr.replaceSelectionWith(imageType.create({ src: url })).scrollIntoView())
    }
    const handlePaste = (view: EditorView, event: ClipboardEvent): boolean => {
      // 选中文字上粘一个 URL → 给这段文字**加链接**,而不是拿地址覆盖掉它(AFFiNE/Notion 同款,
      // 也是最常用的一条粘贴手感)。判据从严:单块内的非空选区 + 剪贴板正好是一条不含空白的地址。
      const sel = view.state.selection
      const raw = (event.clipboardData?.getData('text/plain') ?? '').trim()
      // Forsion 自己复制的附件同时带「引用 + 原生文件」。库内只认引用并让 markdown clipboard
      // 正常解析;否则下面先看到 image File 会误当成一次新上传,平白复制出第二份附件。
      const internalAttachment = internalAttachmentReference(event.clipboardData, raw)
      if (internalAttachment) {
        if (raw) return false
        // macOS 有时只给 paste 事件 Files,不给同 item 的 text/plain;用短时共享记忆补回引用并
        // 重新走 PM 自己的 markdown paste parser,而不是 insertText(标准 ![] 图片也要成为 image node)。
        event.preventDefault()
        return view.pasteText(internalAttachment)
      }
      const linkMark = view.state.schema.marks.link
      // ⚠️ 父节点必须收得下 link mark:代码块的 `marks: ""` 会让 addMark 静默 no-op ——
      //    而 preventDefault 已经把默认粘贴吃掉了,结果是「链接没加上、原文也没粘进去」。
      if (
        linkMark && !sel.empty && sel.$from.sameParent(sel.$to) &&
        sel.$from.parent.type.allowsMarkType(linkMark) &&
        raw && !/\s/.test(raw) && /^https?:\/\//i.test(raw)
      ) {
        const href = normalizeHref(raw)
        if (href) {
          event.preventDefault()
          view.dispatch(view.state.tr.addMark(sel.from, sel.to, linkMark.create({ href })))
          return true
        }
      }
      const file = imageFromTransfer(event.clipboardData)
      if (file) {
        event.preventDefault()
        if (uploadImageRef.current) uploadImageRef.current(file)
        else void insertImage(view, file)
        return true
      }
      // 非图片文件(PDF/压缩包/音视频…):存为附件 → 独立 ![[base]] 嵌入块(与拖入同形态)。
      const files = Array.from(event.clipboardData?.files ?? [])
      if (files.length) {
        event.preventDefault()
        void saveFilesRef.current(files)
        return true
      }
      // 空段落里粘一条 URL → **不替用户猜**,原样落成裸 URL 并弹「粘贴为」菜单(AFFiNE 同款)。
      // 忽略菜单 = 维持裸 URL = 书签卡,与 2026-08-29 之前的落地形态逐字一致(零 churn)。
      // ⚠️ 这一支必须排在**图片/附件之后**:浏览器「复制图片」的剪贴板常常同时带一个 image File
      // 和一条来源 URL,先看 text/plain 会把图片粘贴整个吞掉,用户拿到的是链接卡(Codex 2026-08-29)。
      // ⚠️ 自己 insertText 而不是放行默认粘贴:plugin-clipboard 会把这行当 markdown 解析
      // (gfm 的 autolink 会包成链接节点),落点长度就不再是 raw.length,回写坐标当场失准。
      if (
        unified && sel.empty && raw && !/\s/.test(raw) && /^https?:\/\//i.test(raw) &&
        sel.$from.parent.type.name === 'paragraph' && sel.$from.parent.content.size === 0
      ) {
        event.preventDefault()
        const from = sel.from
        const to = from + raw.length
        let coords: { left: number; top: number; bottom: number } | null = null
        try {
          // ⚠️ 坐标必须在 dispatch **之前**量。粘完这一段当场被 embedLayer 认成书签卡,
          // 源码整段 `display: none`(wikilink-src-hidden)—— 而自「难源码编辑块」契约起
          // 光标在里面也不再让位，于是 coordsAtPos(to) 量到全零,菜单被夹到视口左上角
          // (用户 2026-09-20 实报)。空段落里的光标 = 段首 = 卡片左上角,正是要的锚点;
          // 原先「锚 URL 末尾」的理由(长地址时段首离手远)随「源码不再露出」一起失效。
          coords = view.coordsAtPos(from)
        } catch {
          // 量不到就只是没菜单。⚠️ 不许在这里 return：preventDefault 已经调过,
          // 提前返回 = 默认粘贴被拦下、URL 也没插进去,用户那一下粘贴直接蒸发了。
        }
        // uiEvent=paste:embedLayer 据此当场成卡(键入中的裸 URL 段才等光标离开,I-13)。
        view.dispatch(view.state.tr.insertText(raw, from, sel.to).setMeta('uiEvent', 'paste'))
        if (coords) setPasteAs({ url: raw, from, to, left: coords.left, top: coords.bottom, anchorTop: coords.top })
        return true
      }
      // 纯文本逐字(D-13):⌘⇧V / Ctrl+Shift+V(「粘贴并匹配样式」)—— PM 自己记着按键时的 Shift(input.shiftKey,
      // 它的 plain 粘贴同一个判据),Milkdown 的剪贴板插件不看它、照样当 markdown 解析。这里接住:原文逐字,多行一行一段。
      const plain = event.clipboardData?.getData('text/plain') ?? ''
      const html = event.clipboardData?.getData('text/html') ?? ''
      const inCode = !!sel.$from.parent.type.spec.code
      if (unified && plain && !inCode && (view as unknown as { input?: { shiftKey?: boolean } }).input?.shiftKey) {
        event.preventDefault()
        const lines = plain.replace(/\r\n?/g, '\n').split('\n')
        const paragraph = view.state.schema.nodes.paragraph
        if (lines.length === 1 || !paragraph) {
          view.dispatch(view.state.tr.insertText(lines.join(' ')).scrollIntoView().setMeta('uiEvent', 'paste'))
        } else {
          const frag = Fragment.from(lines.map((l) => paragraph.create(null, l ? view.state.schema.text(l) : null)))
          view.dispatch(view.state.tr.replaceSelection(new Slice(frag, 1, 1)).scrollIntoView().setMeta('uiEvent', 'paste'))
        }
        return true
      }
      // 单行纯文本粘进一段已有文字的中间(D-13,见 ./plainPaste singleLinePasteMode):解析出块结构(`2024. `、`- `、`# `…)
      // 在句中不成立 → 原文逐字;只是行内标记 → 照常解析,首尾空白原样补回(解析会吃掉 ` world ` 的空格)。
      // 空段落里粘贴照旧转结构(与 Obsidian 同),不进这一支。
      const $f = sel.$from
      const $t = sel.$to
      if (
        unified && plain && !html && !inCode && !/[\r\n]/.test(plain) && $f.sameParent($t) && $f.parent.isTextblock &&
        ($f.parentOffset > 0 || $t.parentOffset < $t.parent.content.size)
      ) {
        let parsed: ProseNode | null = null
        getInstance()?.action((c) => { parsed = (c.get(parserCtx)(plain) as ProseNode | undefined) ?? null })
        const doc = parsed as ProseNode | null
        if (doc) {
          const top: string[] = []
          doc.forEach((n) => { top.push(n.type.name) })
          const mode = singleLinePasteMode(plain, top)
          if (mode === 'literal') {
            event.preventDefault()
            view.dispatch(view.state.tr.insertText(plain).scrollIntoView().setMeta('uiEvent', 'paste'))
            return true
          }
          if (mode === 'inline-ws') {
            event.preventDefault()
            const { schema } = view.state
            const lead = /^\s*/.exec(plain)![0]
            const trail = /\s*$/.exec(plain)![0]
            const nodes: ProseNode[] = []
            if (lead) nodes.push(schema.text(lead))
            doc.firstChild!.forEach((n) => { nodes.push(n) })
            if (trail) nodes.push(schema.text(trail))
            view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.from(nodes), 0, 0)).scrollIntoView().setMeta('uiEvent', 'paste'))
            return true
          }
        }
      }
      // 纯文本多行(D-10,拍板 #12):只有 text/plain、不像 markdown → 一行一段,再交回同一条 markdown 粘贴管线
      // (Milkdown clipboard 从 clipboardData 取 text/plain → parserCtx)。转换后已无单个 `\n`,重入本函数不会再进这一支。
      // 代码块内不动(那里 `\n` 就是代码的换行)。见 ./plainPaste。
      if (unified && plain && !html && !inCode && isPlainMultiline(plain)) {
        const dt = new DataTransfer()
        dt.setData('text/plain', plainLinesToParagraphs(plain))
        event.preventDefault()
        return view.pasteText(dt.getData('text/plain'), new ClipboardEvent('paste', { clipboardData: dt }))
      }
      return false
    }
    const handleAttachmentCopy = (view: EditorView, event: Event): boolean => {
      if (!attachmentPagePath) return false
      // 网页 / 手机没有主进程:只接图片,随后由 Clipboard API 补成 PNG(引用文字同一项带上);别的附件照旧走默认复制。
      const image = amadeus.copyAttachment ? null : selectedImage(view)
      const hit = amadeus.copyAttachment ? selectedAttachment(view) : image
      const e = event as ClipboardEvent
      if (!hit || !e.clipboardData) return false
      e.preventDefault()
      e.clipboardData.clearData()
      e.clipboardData.setData('text/plain', hit.reference)
      try { e.clipboardData.setData(ATTACHMENT_CLIP_MIME, hit.reference) } catch { /* browser flavor limit */ }
      // copy 事件必须同步返回;主进程随后把同一份剪贴板升级为原生 image/file flavor。
      if (amadeus.copyAttachment) {
        void amadeus.copyAttachment(attachmentPagePath, hit.ref, hit.reference)
          .then((ok) => { if (ok) rememberAttachmentCopy(hit.reference, hit.ref) })
      } else if (image) {
        void writeImageToClipboard(image.img.currentSrc || image.img.src, image.reference)
          .then(() => rememberAttachmentCopy(image.reference, image.ref), () => { /* 取图失败 / 被后来的复制顶掉:剪贴板里照旧是引用文字 */ })
      }
      return true
    }
    // 文件拖入(含图片)统一交给编辑器级附件处理(AmadeusEditorView.onDrop),按笔记设置存放 → 不在块内内联,
    // 故此处不设 handleDrop(ProseMirror 默认对文件拖放不作插入,事件冒泡到编辑器容器被 preventDefault)。
    //
    // 外部拖入的**文字**(评审 G4-04):PM 的 drop 走 parseFromClipboard,text/plain 默认按字面插入 —— markdown 被
    // 转义成 `\-` `\*\*` 落盘;同一段文字粘贴却被 Milkdown clipboard 解析成结构。补 clipboardTextParser,解析口径与
    // Milkdown 的粘贴逐字一致(parser → DOM → parseSlice)。只在 drop 这一拍生效(handleDOMEvents.drop 先于 PM
    // 自己的 drop 同步置位):粘贴那条已由 clipboard 插件处理,别让每次粘贴白白多解析一遍。
    let textDropping = false
    const onDropMark = (): boolean => {
      textDropping = true
      queueMicrotask(() => { textDropping = false })
      return false
    }

    // 点链接就打开(同 Obsidian 实时预览)。contenteditable 里 Chromium **不会**自己导航,
    // 不接这一手 `[文字](url)` 就只是个蓝字。window.open 会被主进程 setWindowOpenHandler 截住、
    // 回投给渲染层的外链路由(内置浏览器 / 系统浏览器);web 端就是开新页 —— 三端一个写法。
    // ⚠️ 按 hrefKind 分流(L-07):库内笔记 `[t](笔记.md)` 走与 `[[ ]]` 同一条打开路径,不许补成 `https://笔记.md`;
    //    附件路径不在这儿开 —— 容器(amadeusViews 的 onClick)用 openAttachment 开。handleClick 是 PM 在 mouseup 里调的,
    //    这里 preventDefault 标不到随后的 click 事件,两边只能靠同一份判据各开各的,否则一次点击开两回。
    /** 打开「光标处链接」(L-20,键盘 / 命令面板):双链走 onOpenWiki(与点击同一条路);md 链接按 hrefKind 分流 ——
     *  库内笔记同 handleLinkClick,附件交 openAttachment(同容器的点击),外链开新窗。 */
    const openLinkTarget = (t: LinkAtCursor, newTab: boolean): void => {
      const o = newTab ? { newTab: true } : undefined
      if (t.kind === 'app') return openAppRef(t.ref) // 应用 / 窗口引用:切过去,不找笔记
      if (t.kind === 'wiki') return wikiRef.current(t.arg, o)
      const kind = hrefKind(t.href)
      if (kind === 'note') return wikiRef.current(noteLinkTarget(t.href, linkSourceRef.current, pageNamesRef.current()), o)
      if (kind === 'file') {
        if (pagePathRef.current && !requestLink({ inner: t.href, src: pagePathRef.current, attachment: true, newTab })) void amadeus.openAttachment(pagePathRef.current, t.href)
        return
      }
      const href = normalizeHref(t.href)
      if (href) window.open(href, '_blank', 'noopener')
    }

    // ⚠️ PM 的 handleClick 不分鼠标键(右键的 mouseup 也会进来):右键 / mac Ctrl+点击 = 系统菜单,不开(L-11);
    //    中键或 ⌘/Ctrl+点击库内笔记链接 → 新标签页(外链本来就开新窗)。
    const handleLinkClick = (_view: EditorView, _pos: number, event: MouseEvent): boolean => {
      if (event.button === 2 || (IS_MAC_PLATFORM && event.ctrlKey)) return false
      const a = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || !a.getAttribute('href')) return false
      const kind = hrefKind(a.getAttribute('href') as string)
      if (kind === 'file') return false
      if (kind === 'note') {
        event.preventDefault()
        const newTab = event.button === 1 || (IS_MAC_PLATFORM ? event.metaKey : event.ctrlKey)
        wikiRef.current(noteLinkTarget(a.getAttribute('href') as string, linkSourceRef.current, pageNamesRef.current()), newTab ? { newTab: true } : undefined)
        return true
      }
      const href = normalizeHref(a.getAttribute('href') as string)
      if (!href) return false
      event.preventDefault()
      window.open(href, '_blank', 'noopener')
      return true
    }

    return Editor.make()
      .config((ctx) => {
        if (unified && switchTiming) {
          // Observe Milkdown's existing signals without making creation wait for the probe.
          void (async () => {
            try {
              await ctx.wait(ParserReady)
              markNoteSwitchTiming(switchTiming, 'editorConstructed')
              await ctx.wait(EditorStateReady)
              parsedAt.current = switchTiming.now()
            } catch { /* Leave unavailable timestamps unset. */ }
          })()
        }
        ctx.set(rootCtx, root)
        ctx.set(defaultValueCtx, initial)
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          // 统一页面的主编辑器接管「点标注图标换图标」(Notion 对齐 A5,UnifiedPage 监听 amadeus:callout-icon)。
          // 只给它打这个标记:画布卡片、嵌入、行预览、v3 宿主没人接,图标在那里照旧是不可点的装饰(callout.ts)。
          ...(unified ? {
            attributes: (state: EditorState) => ({
              ...(typeof prev.attributes === 'function' ? prev.attributes(state) : prev.attributes ?? {}),
              'data-callout-icon-pick': '',
            }),
          } : {}),
          editable: () => !readOnly,
          handleKeyDown: readOnly ? undefined : handleKeyDown,
          handlePaste: readOnly ? undefined : handlePaste,
          handleDOMEvents: readOnly ? prev.handleDOMEvents : {
            ...prev.handleDOMEvents,
            copy: handleAttachmentCopy,
            drop: onDropMark,
          },
          clipboardTextParser: readOnly ? undefined : (text, _ctx, plain, view) => {
            if (!textDropping) return null as unknown as Slice // 粘贴 / pasteText:PM 默认(见 onDropMark 注释)
            textDropping = false
            const md = droppedTextMarkdown(text, plain)
            if (md == null) return null as unknown as Slice
            const parsed = ctx.get(parserCtx)(md) as ProseNode | string | undefined
            if (!parsed || typeof parsed === 'string') return null as unknown as Slice
            const dom = DOMSerializer.fromSchema(view.state.schema).serializeFragment(parsed.content)
            return PmDOMParser.fromSchema(view.state.schema).parseSlice(dom)
          },
          handleClick: handleLinkClick,
          clipboardTextSerializer,
        }))
        // v4 统一实例吃 doc 自己序列化(serializeUnified 要在序列化期间挂逐字计划,markdownUpdated 给的是裸序列化结果)。
        if (unified) {
          ctx.get(listenerCtx).updated((lctx, doc) => {
            if (!ready.current || readOnly) return
            onChange(serializeUnified(lctx, doc))
          })
        } else if (blockId == null) {
          ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
            if (!ready.current || readOnly) return
            onChange(normalizeSerializedMd(markdown))
          })
        }
      })
      // A v3 block's store must contain the current document before a move can
      // hydrate its replacement. Milkdown's listener waits 200ms and cancels
      // that callback on destroy; a fast move otherwise silently drops input.
      .use($prose((ctx) => new Plugin({
        view: () => ({
          update: (view, previous) => {
            if (unified || blockId == null || readOnly || !ready.current || view.state.doc.eq(previous.doc)) return
            onChange(normalizeSerializedMd(ctx.get(serializerCtx)(view.state.doc)))
          },
        }),
      })))
      // 段落缩进档(Tab):preset 的**原位替换**版(paragraph schema 换扩展、位置不动)。
      // 追加 .use 会把 paragraph 挪到节点序尾部 → heading 成缺省块类型,新块全变 H1(栽过)。
      // 插件编辑器扩展的**高优先级**桶:排在宿主全部插件之前 —— 插件要接管 Tab 这类宿主已占用的键
      // 只能在这儿(ProseMirror 按插件顺序问 handleKeyDown,排在后面永远够不着)。
      // 契约:high 桶的插件不该自己处理的必须返回 false,否则内置行为在它手里静默消失。
      .use(pluginEditorExtensions('high', { pagePath: () => pagePathRef.current }))
      // 加粗字面化(隐藏开关,./literalBold):开关开着才装;⌘B 要排在 preset 的键位之前。
      // Literal bold (hidden switch): installed only when on; Mod-b must come before the presets' keymaps.
      .use(literalBoldEnabled() ? literalBoldPlugin() : [])
      .use(withImageCaptionSchema(commonmarkWithIndent)) // 图片读 DOM 不再拿 alt 顶 title(title = 图下说明,见 mdImage.ts)
      .use(gfmWithAnchoredRules) // gfm 原位替换版:删除线输入规则带锚(I-01,见 ./anchoredMarkRules)
      .use(structuralIndentRemark)
      .use(emptyTaskRemark) // Obsidian 的空待办 `- [ ]`:GFM 读成字面 `[ ]`,这里补认成空待办(R-10b,见 ./taskList)
      // `**注意：**后面` 这类 CJK 标点贴定界符的串按 CJK 友好规则解析(否则字面 + 保存转义)。须紧跟 gfm,见 ./cjkFriendly。
      .use(cjkFriendlyRemark)
      // 自定义行内标记:下划线/文字色/背景色(schema mark + remark HTML 桥,见 ./marks)。
      // remark 桥须与 commonmark/gfm 同在,故紧随其后注册。
      .use(inlineHtmlMarksRemark)
      // `~~`/`**`/`*` 落盘边界编码(尾随 NBSP 等 → `&#xA0;`),否则重开退成字面、再存转义成 `\~\~`。
      // ⚠️ 这是**唯一**的生产编辑器,漏这行 = 09-18 复发(08-25 只挂到了 UnifiedSpike 台架)。
      // 仪器:npm run check:attention;attentionWiring.test.ts 钉住这一行在不在。
      .use(attentionSerializer)
      // 句中「文字 === 地址」的链接:裸写后重解析等价就落裸 URL,不再写 `<url>`(I-13,见 ./autolink)。
      .use(autolinkSerializer)
      // 块内换行 = 单个 '\n'(Obsidian 语义),不再「空行分段」。必须晚于 inlineHtmlMarksRemark:
      // 折叠先跑完,跨行的 <u>…</u> 才不会被拆段撕成开合分家的两半(见 softBreak.ts 注释)。
      // unified(v4)不挂 softBreakRemark:标准 md 分段落盘,软换行由 Milkdown 原生 break 节点原样往返。
      // 换 blankLineRemark —— 只补读侧的「空行 → 空段落」还原(写侧本来就落成空行,见 softBreak.ts 顶注)。
      .use(unified ? blankLineRemark : softBreakRemark)
      .use(calloutTitleRemark)
      .use(underlineSchema)
      .use(colorSchema)
      .use(bgSchema)
      .use(kbdSchema) // <kbd> / <sub> / <sup>:可编辑 mark,不再是开合两个不可编辑原子(I-17,见 ./marks)
      .use(subSchema)
      .use(supSchema)
      .use(toggleUnderlineCommand)
      .use(applyColorCommand)
      .use(applyBgCommand)
      .use(editorFocusPlugin()) // 焦点态进 state:下面几个「光标行露源码」的实况预览和占位提示共用这一份
      .use(mathLivePreviewPlugin()) // 公式=纯文本+装饰渲染(不再用 plugin-math 原子节点),离行才渲染、在行可编辑
      .use(obsidianInlinePlugin()) // `==高亮==` / `%%注释%%`:同上口径的零 schema 实况预览(I-17,拍板 #11)
      .use(history)
      .use(listener)
      .use(placeholderPlugin(() => translate('mdblock.placeholder')))
      .use(structuralSourcePlugin()) // 当前标题行显示可编辑井号；列表/待办/引用从行首按需进入源码
      // `![[x.png|200]]` 图片的工具条(2026-11-18):替换走与 `/图片` 同一条 saveAttachment(回库内名,写回 `![[…]]`),
      // 复制图片同 `![](…)`。整篇宿主存不了图、没有笔记路径 → 这两项不出。
      .use(wikilinkPlugin((name, o) => wikiRef.current(name, o), (name) => resolvedRef.current(name), (name) => iconRef.current(name), () => wikiOpenableRef.current, standalone ? {} : {
        saveEmbed: async (f) => {
          const page = pagePathRef.current
          if (!page) return null
          const { opts } = await getAttachmentPrefs()
          // 文件名里的 wiki 定界符(`[` `]` `|` `#` `^`)换成 `-`:否则写回 `![[…]]` 会把引用写坏
          const name = (f.name || '').trim().replace(EMBED_UNSAFE_RE, '-') || 'image.png'
          const { base } = await amadeus.saveAttachment(page, name, new Uint8Array(await f.arrayBuffer()), opts)
          return base || null
        },
        copyImage: (v) => (pagePathRef.current ? copySelectedImage(v, pagePathRef.current) : Promise.resolve(false)),
      }))
      .use(linkFollowPlugin(openLinkTarget)) // 「打开光标处链接」的记账(命令面板 / 焦点不在正文时用,L-20)
      // 链接的「源笔记」钉在编辑器根上(L-10):全局挂的 WikiHoverPreview 只看得到 DOM,按它就近解析同名笔记 ——
      // 与点击(onOpenWiki 带的 path / embed.owner,即 attachmentPagePath)同一个源,预览 A 打开 B 的错位就没了。
      .use($prose(() => new Plugin({ props: { attributes: (): Record<string, string> => (pagePathRef.current ? { 'data-amx-src': pagePathRef.current } : {}) } })))
      // 编辑器根的 aria-label(P-10):直接写 DOM + 订语言变更 —— PM 只回收自己经 attributes 管过的属性,不会抹掉它;
      // 走 attributes prop 的话切语言要等下一个事务才刷新。
      // 同一处补 aria-readonly(根上有 role=textbox):只读 / 阅读模式下读屏与插件沙箱里的 agent 都看得出来这里打不进字
      .use($prose(() => new Plugin({
        view: (v) => {
          const label = (): void => { v.dom.setAttribute('aria-label', translate('mdblock.editorLabel')) }
          const readonly = (): void => {
            if (v.editable) v.dom.removeAttribute('aria-readonly')
            else if (v.dom.getAttribute('aria-readonly') !== 'true') v.dom.setAttribute('aria-readonly', 'true')
          }
          label()
          readonly()
          return { update: readonly, destroy: subscribeLocale(label) }
        },
      })))
      .use(tagPillPlugin()) // 正文 #标签 → 可点胶囊(光标行露源码;零 schema,L-14)
      // `![](path)` 图片(粘贴/上传形态)= 可选中 + 两侧缩放把手 + 悬停工具条(对齐 / 说明 / 替换 / 全屏 / 下载 / `</>` / ⋯)。
      // 替换走与粘贴同一条 saveImage;复制图片 = 块菜单那份 copySelectedImage。都读 ref:换笔记不重建编辑器。
      // 整篇宿主(PlainMarkdownEditor:工作区文件 / 记录正文 / 插件编辑面)存不了图、没有笔记路径 → 这两项不出。
      .use(mdImagePlugin(standalone ? {} : {
        saveImage: (f) => saveImageRef.current(f),
        copyImage: (v) => (pagePathRef.current ? copySelectedImage(v, pagePathRef.current) : Promise.resolve(false)),
      }))
      .use(wikiSuggestPlugin((q, blurred) => {
        if (!q) {
          if (!blurred) wikiDismissedFrom.current = null // 失焦只藏面板,Esc 闩锁留着(同 @,L-04)
          wikiOpenRef.current = false
          setWiki(null)
          return
        }
        if (wikiDismissedFrom.current === q.from) { wikiOpenRef.current = false; setWiki(null); return } // Esc 关掉的同一个 `[[` 不再弹
        wikiOpenRef.current = true
        setWiki(q)
      }))
      .use(mentionSuggestPlugin((q, blurred) => {
        if (!q) {
          if (!blurred) mentionDismissedFrom.current = null // 失焦只藏面板,Esc 闩锁留着(L-04)
          mentionOpenRef.current = false
          setMention(null)
          return
        }
        if (mentionDismissedFrom.current === q.from) { mentionOpenRef.current = false; return }
        mentionOpenRef.current = true
        setMention(q)
      }))
      .use(tagSuggestPlugin((q, blurred) => {
        if (!q) { if (!blurred) tagDismissedFrom.current = null; setTagQ(null); return }
        if (tagDismissedFrom.current === q.from) { setTagQ(null); return } // Esc 关掉的同一个 '#' 不再弹
        setTagQ(q)
      }))
      .use(emojiSuggestPlugin((q, blurred) => {
        if (!q) { if (!blurred) emojiDismissedFrom.current = null; setEmojiQ(null); return }
        if (emojiDismissedFrom.current === q.from) { setEmojiQ(null); return } // Esc 关掉的同一个 ':' 不再弹
        setEmojiQ(q)
      }))
      // '/' 命令菜单:query 驻留文档(同 @/[[),字符不被吞、空格自动关成字面文本。注册在
      // wiki/mention 之后 —— 好让它们的 *OpenRef 已就绪,slash 在它们开着时让位(避免叠开两个菜单)。
      .use(blockPickerPlugin((q) => { if (q && !pickerOpenRef.current) setPickerQuery(''); pickerOpenRef.current = !!q; setPicker(q) }))
      .use(slashSuggestPlugin((q, blurred) => {
        if (!slashOpsRef) return // 整篇宿主(PlainMarkdownEditor)不启用 slash,'/' 恒字面
        // 触发真的没了(无 '/' 或 query 非法)→ 清 Esc 闩锁 + 关菜单;失焦(blurred)只关菜单、闩锁留着(L-04)。
        if (!q) { if (!blurred) slashDismissedFrom.current = null; setSlash(null); return }
        // 让位([[ / @ 弹窗开着):只藏菜单,**绝不动闩锁** —— slash 触发其实还在,若在此清闩,
        // 用户「'/' → Esc → 打 [[ → 退格」会让被 Esc 掉的同一个 '/' 重新弹出(Codex 实现审查)。
        if (wikiOpenRef.current || mentionOpenRef.current) { setSlash(null); return }
        if (slashDismissedFrom.current === q.from) { setSlash(null); return } // Esc 关掉的同一个 '/' 不再弹
        setSlash(q)
      }))
      // 非空选区 → 上浮格式工具栏(整篇宿主 PlainMarkdownEditor 无 slashOpsRef,不启用)。
      .use(selectionToolbarPlugin((r) => setToolbar(slashOpsRef ? r : null)))
      // 复制/粘贴走 markdown:选中一行待办复制出来才是 `- [ ] x`(checkbox 是 CSS ::before,
      // 不在文档里,默认的纯文本复制只拿得到文字 —— 用户实报「check box 无法被复制」)。
      // 顺带粘贴 markdown 文本会被解析成真结构(同 Obsidian)。本块自己的 handlePaste(图片/附件)
      // 在 editorViewOptionsCtx 上,ProseMirror 先问直接 props 再问插件,故仍然优先。
      .use(clipboard)
      .use(taskCheckboxPlugin())
      // 正文括号成对的「跨过闭合符 / 成对退格」半边(v4):必须排在 callout 的 handleTextInput 之前,
      // 先删掉自动补的闭合符,`> [!note]` / 链接 / 脚注照常看到打出来的那个闭合符(见 ./bodyAutoPair)。
      .use(unified ? bodyPairEarlyPlugin : [])
      .use(calloutPlugin())
      .use(codeBlockPlugin()) // 语法高亮 + 语言/复制/折行工具条(lowlight,base.css .hljs-* 配色)
      .use(spellcheckPlugin) // 拼写检查开关 + 行内代码 / 公式不查(G4-07,见 ./spellcheck)
      .use(codeExitPlugin) // 行内代码右边界按 → 跳出(I-11,见 ./codeExit)
      // 行内格式键位补齐(AFFiNE 六件套):预设只给了 Mod-B / Mod-I / Mod-E(行内代码)与 Mod-Alt-X,
      // 下划线(自有 mark)、Mod-Shift-S 删除线、Mod-K 链接三个一直没有键位。
      // Mod-K 走与工具栏 🔗 完全同一条 editLink(碰到链接 = 预填编辑 / 移除;空选区 = 插一条新链接,I-10)。
      .use($prose((c) =>
        keymap({
          'Mod-u': () => { c.get(commandsCtx).call(toggleUnderlineCommand.key); return true },
          'Mod-Shift-s': () => { c.get(commandsCtx).call(toggleStrikethroughCommand.key); return true },
          'Mod-k': () => editLink(),
          // 粘贴为纯文本(评审 G4-08,Obsidian / Notion 同键):只取剪贴板的 text/plain,不带格式、不解析 HTML;
          // 走 PM 自己的纯文本粘贴(每行一段,代码块里原样)。mac 上 Cmd+Shift+V 原本什么都不发生;
          // Windows / Linux 的 Ctrl+Shift+V 原生粘贴又会被 markdown 剪贴板插件按 HTML 解析 —— 三端统一在这里接管。
          'Mod-Shift-v': (_state, _dispatch, view) => {
            if (!view?.editable || !navigator.clipboard?.readText) return false
            void navigator.clipboard.readText()
              .then((text) => { if (text && !view.isDestroyed) view.pasteText(text) })
              .catch(() => { /* 读不到剪贴板(权限 / 非安全上下文):这一下就当没按 */ })
            return true
          },
          'Mod-Shift-h': toggleObsHighlight, // `==` 高亮切换(I-17;仓内与 darwin 默认菜单均无占用)
          // 选区工具栏的键盘入口(I-20,Google Docs / WAI 工具栏惯例 Alt+F10):焦点送进首钮,Esc 回编辑器。
          'Alt-F10': () => {
            const btn = document.querySelector<HTMLElement>('[data-testid="inline-toolbar"] .itb-row button')
            if (!btn) return false
            btn.focus()
            return true
          },
          // 对齐 = ⌘⇧L / ⌘⇧E / ⌘⇧R(拍板 #2,I-09):⌘E 还给行内代码(预设 inlineCodeKeymap 的 Mod-e,
          // Notion / AFFiNE 同键)。⚠️ 别再在这里绑 Mod-e —— 本表的键盖得过预设(当年居中就是这么把行内代码唯一的键吃掉的)。
          'Mod-Shift-l': (state, dispatch) => setTextAlignment(state, dispatch, 'left'),
          'Mod-Shift-e': (state, dispatch) => setTextAlignment(state, dispatch, 'center'),
          'Mod-Shift-r': (state, dispatch) => setTextAlignment(state, dispatch, 'right'),
        }),
      ))
      // Tab 缩进(与 v4 blockLayer 共用 tabIndent.ts 的同一份阶梯):列表嵌套/首项视觉档、代码块两空格、
      // 段落与结构块视觉档、表格跳格、其余吞键防焦点逃逸 —— v3 此前段落里按 Tab
      // 会直接把焦点抛出编辑器(用户实报「没做缩进」)。unified 让位:v4 由 blockLayer 带折叠钩子接管。
      .use($prose(() =>
        keymap({
          Tab: (s, d, v) => (unified ? false : tabIndent(s, d, v)),
          'Shift-Tab': (s, d) => (unified ? false : tabOutdent(s, d)),
        }),
      ))
      .use(linkInputRule) // 打完 `[文字](地址)` 当场成链接(commonmark 预设没这条行内规则)
      .use(autolinkInputRule) // 手打裸 URL 在空格 / 全角标点收尾时成链接(I-13,见 ./autolink)
      .use(fullWidthWikiRule) // 全角【【→ 半角 [[(中文输入法不必切键盘)
      .use(footnoteInputRules) // 手打 `[^a]` / `[^a]: ` 成脚注(R-18,往返陷阱见 ./footnote)
      .use(footnotePlugin) // 脚注显示编号 + 点上标跳定义 / 点编号回引用
      // 插件贡献的编辑器扩展(ctx.registerEditorExtension)。**放在宿主全部插件之后**:
      // ProseMirror 按注册序问 handleKeyDown/handleTextInput,内置行为先说了算,插件只捡没人处理的。
      .use(pluginEditorExtensions('normal', { pagePath: () => pagePathRef.current }))
      .use(extraPlugins ?? [])
  }, [])

  // slash 选中 → 由外部(applySlash)驱动编辑器:consume 消费触发 '/',transform 原地转换。
  // 一律单事务直接改编辑器文档,绝不经 store 回写:markdownUpdated 有 200ms debounce、序列化
  // 恒带尾部 '\n',靠「改 store → content 差异 → remount」已实测出「残留 '/' + 丢焦点」两个真 bug。
  useEffect(() => {
    if (!slashOpsRef) return
    slashOpsRef.current = {
      consume: () => {
        let consumed: SlashConsumption = { empty: false, restore: () => false }
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const { $from, empty } = view.state.selection
          consumed = consumeSlash(view, empty ? slashRange($from) : null)
        })
        return consumed
      },
      transform: (trig) => {
        let ok = false
        getInstance()?.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const { $from, empty } = view.state.selection
          ok = applyTrigger(view, trig, empty ? slashRange($from) : null)
          view.focus()
        })
        return ok
      },
    }
    return () => { if (slashOpsRef) slashOpsRef.current = null }
  }, [slashOpsRef, getInstance])

  useLayoutEffect(() => {
    // State is ready before view creation. Publish its time only on success, since rejection also clears loading.
    if (!unified || !switchTiming || loading || !getInstance()) return
    if (parsedAt.current != null) markNoteSwitchTiming(switchTiming, 'bodyParsed', parsedAt.current)
    try {
      const frame = requestAnimationFrame(() => markNoteSwitchTiming(switchTiming, 'firstPaint'))
      return () => { try { cancelAnimationFrame(frame) } catch { /* best effort */ } }
    } catch { /* The frame timestamp stays unknown. */ }
  }, [getInstance, loading, switchTiming, unified])

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      ready.current = true
    })
    return () => cancelAnimationFrame(id)
  }, [])

  // slash 菜单 position:fixed 用的是 coordsAtPos 当刻的 viewport 坐标,只在 view.update 时重算,不跟滚动;
  // 菜单开着时滚动内层容器(.main)编辑器会移走、菜单却停在旧坐标 → 脱离光标。滚动/缩放即关(不设闩锁,
  // 下次击键 view.update 会以新坐标重开,同 Notion)。捕获相位才收得到内层滚动容器的 scroll。
  // ⚠️浮层**自己**的滚动条(.slash-scroll / 工具栏的面板)也会派 scroll,捕获相位一样收得到 →
  // 不排除的话「鼠标在菜单里滚一下菜单就没了」(用户实报)。只认来自浮层之外的滚动。
  const outsideScroll = (sel: string) => (e: Event): boolean =>
    !(e.target instanceof Element && e.target.closest(sel))
  const slashActive = !!slash
  useEffect(() => {
    if (!slashActive) return
    const outside = outsideScroll('.slash-menu')
    const onScroll = (e: Event): void => { if (outside(e)) setSlash(null) }
    const close = (): void => setSlash(null)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashActive])

  // 格式栏不再「滚动 / 缩放即关」(划线菜单方案 B,2026-11-08):它带着 follow 现量,滚动、窗口尺寸、分栏拖动都跟着那段字走,
  // 滚出可见区只藏不收(InlineToolbar → lcl/engine/textAnchor)。⚠️别加回那份监听:滚一下就丢掉选区上的工具是方案要修的毛病。

  // 「粘贴为」菜单滚动/缩放即关(fixed 坐标不跟内层滚动容器)。键盘交给菜单自己(↑↓/↵/esc),
  // 见 PasteAsMenu —— 它只吞自己认的那几个键,别的一律放行并关掉菜单。点空白由 backdrop 关。
  const pasteAsActive = !!pasteAs
  useEffect(() => {
    if (!pasteAsActive) return
    const close = (): void => setPasteAs(null)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pasteAsActive])

  /** 把刚粘进去的那段 URL 改写成所选形态。书签 = 文本不动(裸 URL 已在位),只把光标挪出本段。 */
  const applyPasteAs = (pick: PasteAsPick): void => {
    const p = pasteAs
    setPasteAs(null)
    if (!p) return
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      // 菜单浮着的这段时间文档可能已经变了(别的窗口回灌、撤销…)。回写前逐字核对那段还是不是
      // 原来那条 URL,对不上就什么都不做 —— 按陈旧坐标乱改比不改坏得多。
      if (p.to > view.state.doc.content.size || view.state.doc.textBetween(p.from, p.to) !== p.url) return
      if (pick === 'bookmark') {
        // 文本不用动(裸 URL 已在位),但光标得挪出本段 —— 否则「选了书签卡,还是一行 URL」。
        const $u = view.state.doc.resolve(p.to)
        const after = $u.after($u.depth)
        const tr = view.state.tr
        const next = tr.doc.nodeAt(after)
        const para = view.state.schema.nodes.paragraph
        if (para && !(next?.type.name === 'paragraph' && next.content.size === 0)) tr.insert(after, para.create())
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))))
        view.dispatch(tr)
        view.focus()
        return
      }
      if (pick === 'embed') {
        // ⚠️ `|` / `]` 是 `![[…]]` 的分隔符,原样写进去就再也读不回来(URL 后半段永久丢失)。
        const inner = `![[${wikiSafeUrl(p.url)}]]`
        const tr = view.state.tr.insertText(inner, p.from, p.to)
        // ⚠️ 光标留在本段 = 装饰整体让位,用户只看见 `![[…]]` 源码,以为「没生效」。
        // 送到下一段(没有就补一个空段)—— 嵌入当场成形,也正好接着往下写。
        const $end = tr.doc.resolve(Math.min(p.from + inner.length, tr.doc.content.size))
        const after = $end.after($end.depth)
        const next = tr.doc.nodeAt(after)
        const para = view.state.schema.nodes.paragraph
        if (para && !(next?.type.name === 'paragraph' && next.content.size === 0)) tr.insert(after, para.create())
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))))
        view.dispatch(tr)
      } else {
        // 行内链接:文字取主机名。**不能拿 URL 原文当链接文字** —— 那样整段文本仍是一条裸 URL,
        // classifyEmbed 照样升级成书签卡(它按 textContent 判,看不见 link mark),
        // 「链接」与「书签」就成了同一个东西。ponytail: 不去异步抓 og:title 当文字,想要就自己改。
        const link = view.state.schema.marks.link
        const label = hostLabel(p.url)
        const tr = view.state.tr.insertText(label, p.from, p.to)
        if (link) tr.addMark(p.from, p.from + label.length, link.create({ href: normalizeHref(p.url) || p.url }))
        view.dispatch(tr)
      }
      view.focus()
    })
  }

  useEffect(() => {
    if (focusPlace == null || loading) return
    const editor = getInstance()
    if (!editor) return
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      view.focus()
      // 标题回车(仅统一实例发 'body-enter',AFFiNE doc-title 语义):首块是空段 → 光标落进;
      // 否则(有字的段/标题/卡片)在文档最顶插一个空段再落 —— 「回车=确定标题并给我第一行」。
      if (focusPlace === 'body-enter') {
        const para = view.state.schema.nodes.paragraph
        const first = view.state.doc.firstChild
        let tr = view.state.tr
        if (para && !(first && first.type === para && first.content.size === 0)) tr = tr.insert(0, para.create())
        view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(1))).scrollIntoView())
        return
      }
      // 先落到首/末行边缘 + scrollIntoView:view.focus() 不滚动,目标块可能仍在视口外,而 goalX 命中测试
      // (caretRangeFromPoint)要求可视区内——故先滚入,再在可视状态下按 goalX 精修(Codex 复审坐实)。
      const edge = focusPlace === 'end' ? Selection.atEnd(view.state.doc) : Selection.atStart(view.state.doc)
      view.dispatch(view.state.tr.setSelection(edge).scrollIntoView())
      // 跨块 ↑↓ 带来 goalX → 落在首/末行的同一水平列;测不到(极端边角)则保留上面的行首/尾。
      const goalPos = focusGoalX != null ? posAtGoalX(view, focusPlace, focusGoalX) : null
      if (goalPos != null) {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(goalPos))).scrollIntoView())
      }
      // 源码模式切回来:按「光标前那段文本」在块内找回落点(见 lib/modeCursor)。找不到就留在块首 ——
      // 锚点里含 markdown 语法时必然找不回(源码 `**粗**` 在这边只有「粗」),这是设计内的降级。
      const anchorPos = focusAnchor ? posAtTextAnchor(view, focusAnchor) : null
      if (anchorPos != null) {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(anchorPos))).scrollIntoView())
      }
    })
    onFocused()
  }, [focusPlace, focusGoalX, focusAnchor, loading, getInstance, onFocused])

  // pages 变化(建/删/改名)→ 空事务重算装饰:未解析红链即时随库存变色。
  // pages 引用只在结构刷新时更新(refreshPages/refreshStructure),不逐键触发,代价可忽略。
  useEffect(() => {
    return ps.subscribe((s, prev) => {
      if (s.pages === prev.pages || loading) return
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dispatch(view.state.tr)
      })
    })
  }, [loading, getInstance])

  const pickWiki = (name: string): void => {
    const w = wiki
    if (w) {
      const editor = getInstance()
      editor?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const { doc } = view.state
        if (w.closeAt !== undefined && doc.textBetween(w.closeAt, Math.min(w.closeAt + 2, doc.content.size)) === ']]') {
          // 在已闭合链接里改目标名(L-02):只替换 [from, closeAt),保留原 `#锚点`/`|别名` 与 `]]`,光标落到 `]]` 之后。
          const rest = doc.textBetween(w.to, w.closeAt, undefined, '￼')
          const inner = retargetWikiInner(rest, name)
          const tr = view.state.tr.insertText(inner, w.from, w.closeAt)
          view.dispatch(tr.setSelection(TextSelection.create(tr.doc, w.from + inner.length + 2)))
          // 光标正挨着 `]]`(多半是正文括号成对刚补上的那对)= 新写的双链,照旧计数
          if (!rest) track('note.wikilink')
        } else {
          view.dispatch(view.state.tr.insertText(`${name}]]`, w.from, w.to))
          track('note.wikilink') // 新写一条双链(改已有链接的目标名不算)
        }
        view.focus()
      })
    }
    setWiki(null)
  }

  /** 补全面板(WikiSuggest / SlashMenu)的按键只在本编辑器持焦时拦(L-04):失焦后别处输入框的
   *  ↑↓/Enter/Tab 一个都不许吞。插件侧失焦即关是第一道,这是提交窗口里的第二道。 */
  const editorFocused = (): boolean => {
    let focused = false
    getInstance()?.action((ctx) => {
      focused = ctx.get(editorViewCtx).hasFocus()
    })
    return focused
  }
  /** A deferred pick belongs to this editor, document and caret. The plus picker holds focus in its own input. */
  const captureCaret = (to: number, pickerInput = false): (() => boolean) => {
    const input = pickerInput ? document.activeElement : null
    let current = () => false
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const { doc, selection } = view.state
      current = () => !view.isDestroyed && !view.composing && selection.head === to
        && (input ? document.activeElement === input : view.hasFocus())
        && view.state.doc === doc && view.state.selection.eq(selection)
    })
    return current
  }
  /** 光标后面紧跟着的是不是字(不是空白、`]`、段尾):`[[` 面板据此把 ←/→ 让给移光标(回到查询词中间改错字)。 */
  const caretMidWord = (): boolean => {
    let mid = false
    getInstance()?.action((ctx) => {
      const { $head, empty } = ctx.get(editorViewCtx).state.selection
      const next = $head.parent.textBetween($head.parentOffset, Math.min($head.parentOffset + 1, $head.parent.content.size))
      mid = !empty || /[^\s\]]/.test(next)
    })
    return mid
  }
  const editorDom = (): HTMLElement | null => {
    let dom: HTMLElement | null = null
    getInstance()?.action((ctx) => { dom = ctx.get(editorViewCtx).dom })
    return dom
  }

  // @ 提及:把 "@query"(含 @ 本身)整体替换成 [[name]] 双链。
  const pickMention = (name: string): void => {
    const m = mention
    if (m) {
      const editor = getInstance()
      editor?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dispatch(view.state.tr.insertText(`[[${name}]]`, m.from - 1, m.to))
        view.focus()
      })
    }
    setMention(null)
  }

  const pickMentionAgent = (agent: string): void => {
    if (!mention || !unified || !readTangu()?.submitDocumentTask || readTangu()?.hostExecution?.() === false) return
    const m = mention
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const node = view.state.schema.nodes.code_block.create({ language: 'forsion-task' }, view.state.schema.text(serializeDocAgentSpec(newDocAgentSpec(agent))))
      // A block insertion uses ProseMirror's fitting rules; nearby text survives as paragraphs.
      view.dispatch(view.state.tr.replaceRangeWith(m.from - 1, m.to, node).scrollIntoView())
      view.focus()
    })
    setMention(null)
  }

  /** 光标在不在任务行(`- [ ]` 的 list_item)里:是的话 @ 面板多一条「不设日期」(写 `@todo`)。 */
  const mentionInTask = (): boolean => {
    let inTask = false
    getInstance()?.action((ctx) => {
      const { $from } = ctx.get(editorViewCtx).state.selection
      for (let d = $from.depth; d > 0; d--) {
        const n = $from.node(d)
        // 只认任务那一行(列表项的第一段);续段里的 `@todo` 解析器按普通行算,不进清单(Codex 评审 P2)
        if (n.type.name === 'list_item') { inTask = n.attrs.checked != null && $from.index(d) === 0; break }
      }
    })
    return inTask
  }

  /** 日期候选:插入的是字面 `@2026-09-01T14:30`(见 dateQuery / mdMarks),不包 `[[ ]]`。
   *  ⚠️ 必须补一个尾随空格 —— 不然新插进去的 `@…` 立刻又满足 mention 的触发条件,面板当场再弹一次。 */
  const pickMentionRaw = (text: string): void => {
    const m = mention
    if (m) {
      const editor = getInstance()
      editor?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dispatch(view.state.tr.insertText(`${text} `, m.from - 1, m.to))
        view.focus()
      })
    }
    setMention(null)
  }

  /** `#` 补全选中:查询串换成完整标签 + 空格(光标后已是空白就不再补)。 */
  const pickTag = (tag: string): void => {
    const q = tagQ
    if (q) {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const next = view.state.doc.textBetween(q.to, Math.min(q.to + 1, view.state.doc.content.size), undefined, '￼')
        view.dispatch(view.state.tr.insertText(/^\s/.test(next) ? tag : `${tag} `, q.from, q.to))
        view.focus()
      })
    }
    setTagQ(null)
  }

  /** `:` emoji 补全选中:`:查询`(含冒号)整段换成 emoji 字符本身(I-21)。 */
  const pickEmoji = (emoji: string): void => {
    const q = emojiQ
    if (q) {
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        view.dispatch(view.state.tr.insertText(emoji, q.from - 1, q.to))
        view.focus()
      })
    }
    setEmojiQ(null)
  }

  // 工具栏动作 → Milkdown 命令(单事务,执行后 view.focus 留在编辑器,选区仍在)。
  const runCmd = <T,>(key: CmdKey<T>, payload?: T): void => {
    getInstance()?.action((ctx) => {
      ctx.get(commandsCtx).call(key, payload)
      ctx.get(editorViewCtx).focus()
    })
  }
  // 行内链接(⌘K / 工具栏 🔗,I-10):
  //  · 选区或光标碰到已有链接 → 先扩到整条链接,弹框**预填**原地址;改了就换地址,「移除链接」= 去掉链接(对标 Notion)。
  //  · 普通选区 → 问地址,套到选区上。
  //  · 空选区、不在链接里 → 问地址,在光标处插一条链接(文字取主机名,同「粘贴为链接」—— 拿 URL 原文当文字
  //    会被嵌入层当成裸 URL 升级成书签卡)。
  // ⚠️别改回 `runCmd(toggleLinkCommand.key)` —— 那个命令不带 payload 时 href 为 undefined,
  // 而 link schema 的 href 是必填 string,mark.create 直接抛 → 按钮点了「完全没反应」(用户实报)。
  // javascript: 之类由 normalizeHref 挡下(笔记会被分享页独立渲染)。
  const editLink = (): boolean => {
    const inst = getInstance()
    if (!inst) return false
    let handled = false
    inst.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const type = linkSchema.type(ctx)
      const { from, to, empty, $from } = view.state.selection
      if (!$from.parent.isTextblock || $from.parent.type.spec.code) return // 代码块里没有链接:键放行
      handled = true
      const hit = linkExtent(view.state.doc, from, to, type)
      const docAtAsk = view.state.doc // 弹框期间文档可能被换掉(外部改文件回灌 / agent 写盘 / 云同步)
      const range = hit ?? { from, to, href: '' }
      const ask = hit
        ? askStringOrAlt(translate('mdblock.link.editTitle'), hit.href, { label: translate('mdblock.link.label'), altLabel: translate('mdblock.link.remove') })
        : askString(translate('mdblock.link.title'), '', { label: translate('mdblock.link.label') })
      void ask.then((raw) => {
        const href = raw === null || raw === ASK_ALT ? null : normalizeHref(raw)
        if (raw !== ASK_ALT && !href) return
        // ⚠️ 重新取实例:弹框期间这个块可能已重挂,闭包里的 inst 是个死实例。
        getInstance()?.action((c2) => {
          const v = c2.get(editorViewCtx)
          // 文档变了 → 旧的 from/to 不再指向用户当初选中的那段文字。宁可什么都不做,
          // 也不能给错的文字加链接(更别说越界抛)。
          if (v.state.doc !== docAtAsk) return
          const t = linkSchema.type(c2)
          if (raw === ASK_ALT) {
            v.dispatch(v.state.tr.removeMark(range.from, range.to, t))
          } else if (range.to > range.from) {
            v.dispatch(v.state.tr.removeMark(range.from, range.to, t).addMark(range.from, range.to, t.create({ href })))
          } else if (href) {
            const label = hostLabel(href)
            const tr = v.state.tr.insertText(label, range.from)
            tr.addMark(range.from, range.from + label.length, t.create({ href }))
            v.dispatch(tr.setSelection(TextSelection.create(tr.doc, range.from + label.length)).scrollIntoView())
          }
          v.focus()
        })
      })
    })
    return handled
  }
  const clearFormatting = (): void => {
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const { from, to, empty } = view.state.selection
      if (!empty) view.dispatch(view.state.tr.removeMark(from, to, null))
      view.focus()
    })
  }
  const alignText = (align: TextAlignment): void => {
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      setTextAlignment(view.state, (tr) => view.dispatch(tr), align)
      view.focus()
    })
  }
  // 「转换为」一律走 applyTrigger,不再用 Milkdown 的 wrapIn*/turnInto* 命令。原因:那几个命令
  // 直接对当前 textblock 动手,在 list_item 里必然失败(content 是 `paragraph block*`,首子只能是段落)
  // 或退化成空操作(段落→段落),于是「待办上切别的行样式」点了没反应(用户实报)。applyTrigger 会
  // 先把块提出列表/引用再转,且与「空格触发符」「斜杠菜单」共用同一套 Notion 语义 —— 三条入口一个实现。
  const TURN: Partial<Record<ToolbarAction, Trigger>> = {
    text: { kind: 'text' },
    h1: { kind: 'heading', level: 1 },
    h2: { kind: 'heading', level: 2 },
    h3: { kind: 'heading', level: 3 },
    h4: { kind: 'heading', level: 4 },
    h5: { kind: 'heading', level: 5 },
    h6: { kind: 'heading', level: 6 },
    bullet: { kind: 'bullet' },
    ordered: { kind: 'ordered', order: 1 },
    todo: { kind: 'task', checked: false },
    quote: { kind: 'quote' },
    fold: { kind: 'fold' },
  }
  /** 「转成代码块 / 公式」不是前缀型转换,走各自的整块重写。
   *  代码块在**跨块选区**下是 AFFiNE 的「合并成一个代码块」(逐块转会得到 N 个代码块)。 */
  const turnIntoWrapped = (a: 'codeblock' | 'math'): boolean => {
    let ok = false
    getInstance()?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const { state } = view
      // 单元格里整块重写 = 把表格从这一格劈成两张(I-19);菜单已不列,这里再挡一道。
      if (editContextOf(state.selection).tableCell) return
      const { $from, $to } = state.selection
      const from = $from.before($from.depth)
      const to = $to.after($to.depth)
      const text = state.doc.textBetween(from, to, '\n', '\n').trim()
      const node =
        a === 'codeblock'
          ? state.schema.nodes.code_block?.create(null, text ? state.schema.text(text) : undefined)
          : state.schema.nodes.paragraph?.create(null, state.schema.text(`$$ ${text} $$`))
      if (!node) return
      const tr = state.tr.replaceWith(from, to, node)
      tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)))
      view.dispatch(tr.scrollIntoView())
      view.focus()
      ok = true
    })
    return ok
  }
  /** 转换没做成 → 说一句(I-19:此前 applyTrigger 的 false 被吞掉,点了没反应)。 */
  const turnFailed = (a: ToolbarAction): void => {
    const key = TURN_LABEL_KEYS[a]
    window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.turn.failed', { kind: key ? translate(key) : a }) } }))
  }
  const onToolbarAct = (a: ToolbarAction): void => {
    if (a === 'codeblock' || a === 'math') {
      if (!turnIntoWrapped(a)) turnFailed(a)
      return
    }
    const trig = TURN[a]
    if (trig) {
      let ok = false
      getInstance()?.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        ok = applyTrigger(view, trig, null) // consume=null:工具栏没有要删的触发符
        view.focus()
      })
      if (!ok) turnFailed(a)
      return
    }
    const map: Partial<Record<ToolbarAction, () => void>> = {
      // 加粗字面化开关开着时,工具条 B 与 ⌘B 同一条(两边加 / 去 `**`);the toolbar's B follows Mod-b when the switch is on
      bold: () => {
        if (!literalBoldEnabled()) return runCmd(toggleStrongCommand.key)
        getInstance()?.action((ctx) => {
          const v = ctx.get(editorViewCtx)
          toggleLiteralBold(v.state, v.dispatch)
          v.focus()
        })
      },
      italic: () => runCmd(toggleEmphasisCommand.key),
      underline: () => runCmd(toggleUnderlineCommand.key),
      strike: () => runCmd(toggleStrikethroughCommand.key),
      code: () => runCmd(toggleInlineCodeCommand.key),
      link: editLink,
      clear: clearFormatting,
      alignLeft: () => alignText('left'),
      alignCenter: () => alignText('center'),
      alignRight: () => alignText('right'),
    }
    map[a]?.()
  }

  return (
    <>
      <Milkdown />
      {/* 四个浮层一律传送到最近的 .am-app:祖先有 transform 时(思维导图画布的 pan/zoom)
          position:fixed 会以那个祖先为包含块 → 菜单跑偏+被缩放。见 overlayPortal 注释。 */}
      <OverlayPortal>
      {wiki && !readOnly && (
        <WikiSuggest
          query={wiki.query}
          triggerFrom={wiki.from}
          captureCaret={() => captureCaret(wiki.to)}
          left={wiki.left}
          top={wiki.top}
          anchorTop={wiki.anchorTop}
          getPageNames={getPageNames}
          getFiles={getFiles}
          onPick={pickWiki}
          onClose={() => {
            wikiDismissedFrom.current = wiki.from // Esc:同一个 `[[` 不再弹(L-21);wikiOpenRef 一并复位,slash 不再被它压着
            wikiOpenRef.current = false
            setWiki(null)
          }}
          editorFocused={editorFocused}
          caretMidWord={caretMidWord}
          sourcePath={linkSource ?? attachmentPagePath}
        />
      )}
      {!wiki && mention && !readOnly && (
        <WikiSuggest
          query={mention.query}
          triggerFrom={mention.from}
          captureCaret={() => captureCaret(mention.to)}
          sourcePath={linkSource ?? attachmentPagePath}
          left={mention.left}
          top={mention.top}
          anchorTop={mention.anchorTop}
          getPageNames={getPageNames}
          getFiles={getFiles}
          onPick={pickMention}
          onPickRaw={pickMentionRaw}
          undatedTask={mentionInTask()}
          agents={unified && readTangu()?.submitDocumentTask && readTangu()?.hostExecution?.() !== false ? readTangu()?.agents?.() : undefined}
          onPickAgent={unified && readTangu()?.submitDocumentTask && readTangu()?.hostExecution?.() !== false ? pickMentionAgent : undefined}
          editorFocused={editorFocused}
          caretMidWord={caretMidWord}
          dates
          allowCreate={false}
          onClose={() => {
            mentionDismissedFrom.current = mention.from // Esc:同一 '@' 不再弹
            mentionOpenRef.current = false
            setMention(null)
          }}
        />
      )}
      {tagQ && !wiki && !mention && !readOnly && (
        <TagSuggest
          query={tagQ.query}
          left={tagQ.left}
          top={tagQ.top}
          anchorTop={tagQ.anchorTop}
          onPick={pickTag}
          editorFocused={editorFocused}
          onClose={() => {
            tagDismissedFrom.current = tagQ.from // Esc:同一个 '#' 不再弹
            setTagQ(null)
          }}
        />
      )}
      {emojiQ && !wiki && !mention && !tagQ && !slash && !readOnly && (
        <EmojiSuggest
          query={emojiQ.query}
          left={emojiQ.left}
          top={emojiQ.top}
          anchorTop={emojiQ.anchorTop}
          onPick={pickEmoji}
          editorFocused={editorFocused}
          onClose={() => {
            emojiDismissedFrom.current = emojiQ.from // Esc:同一个 ':' 不再弹
            setEmojiQ(null)
          }}
        />
      )}
      {(picker || slash) && onSlashPick && !wiki && !mention && !readOnly && (() => {
        const active = picker || slash!
        return <SlashMenu captureCaret={() => captureCaret(active.to, !!picker)} query={picker ? pickerQuery : active.query} onQuery={picker ? setPickerQuery : undefined}
          left={active.left} top={active.top} anchorTop={active.anchorTop}
          hideKeys={unified ? UNIFIED_HIDDEN_SLASH : undefined} ctx={active.ctx} unified={unified}
          editorFocused={editorFocused} editorDom={editorDom}
          onPick={(it) => {
            if (picker) getInstance()?.action((ctx) => closeBlockPicker(ctx.get(editorViewCtx)))
            else getInstance()?.action((ctx) => { takeMachineSlash(ctx.get(editorViewCtx), active.from) })
            setSlash(null); setPicker(null); onSlashPick(it)
          }}
          onClose={(deferredKey) => {
            if (picker) getInstance()?.action((ctx) => closeBlockPicker(ctx.get(editorViewCtx)))
            else slashDismissedFrom.current = active.from
            setSlash(null); setPicker(null)
            // A cold lookup can still end in no match. Let the editor handle the original Enter or Tab.
            if (deferredKey && !picker) getInstance()?.action((ctx) => {
              const view = ctx.get(editorViewCtx)
              view.someProp('handleKeyDown', (handle) => handle(view, deferredKey))
            })
          }} />
      })()}
      {pasteAs && !readOnly && (
        <PasteAsMenu
          left={pasteAs.left}
          top={pasteAs.top}
          anchorTop={pasteAs.anchorTop}
          url={pasteAs.url}
          onPick={applyPasteAs}
          onClose={() => setPasteAs(null)}
        />
      )}
      {toolbar && !wiki && !mention && !slash && !picker && !pasteAs && !readOnly && (
        <InlineToolbar
          left={toolbar.left}
          top={toolbar.top}
          bottom={toolbar.bottom}
          paneLeft={toolbar.paneLeft}
          paneRight={toolbar.paneRight}
          kind={toolbar.kind}
          active={toolbar.active}
          align={toolbar.align}
          shape={toolbar.shape}
          fg={toolbar.fg}
          bg={toolbar.bg}
          dir={toolbar.dir}
          follow={toolbar.follow}
          onAct={onToolbarAct}
          onColor={(v) => runCmd(applyColorCommand.key, v || undefined)}
          onBg={(v) => runCmd(applyBgCommand.key, v || undefined)}
          onClose={() => {
            setToolbar(null)
            // Esc 关掉 = 这个选区不再弹,直到选区变了(否则焦点一回编辑器它就又冒出来)。
            getInstance()?.action((ctx) => {
              const v = ctx.get(editorViewCtx)
              v.dispatch(v.state.tr.setMeta(toolbarDismissKey, true))
            })
          }}
          onReturnFocus={() => getInstance()?.action((ctx) => ctx.get(editorViewCtx).focus())}
          onAsk={onAskTangu ? () => {
            setToolbar(null)
            getInstance()?.action((ctx) => onAskTangu(ctx.get(editorViewCtx)))
          } : undefined}
          ai={aiMenu ? {
            items: aiMenu.items,
            translate: aiMenu.translate,
            more: aiMenu.more?.(toolbar.from, toolbar.to),
            onPick: (id) => {
              setToolbar(null)
              getInstance()?.action((ctx) => aiMenu.onPick(id, ctx.get(editorViewCtx)))
            },
          } : undefined}
          bar={aiMenu?.bar ? () => aiMenu.bar!(toolbar.from, toolbar.to, () => setToolbar(null)) : undefined}
        />
      )}
      </OverlayPortal>
    </>
  )
}

export function MarkdownBlock({
  blockId,
  content,
  pagePath,
  onChange,
  onInsertAfter,
  onDeleteEmpty,
  onMergePrev,
  onArrowOut,
  onMoveDir,
  focusPlace,
  focusGoalX,
  focusAnchor,
  onFocused,
  requestSelfFocus,
  onOpenWiki,
  onInsertEmbed,
  getPageNames,
  readOnly = false,
}: BlockEditorProps) {
  // 本编辑器面板自己那份文档 store。分屏后 usePageStore.getState() 解析到「活动面板」——
  // 而这里大量调用发生在 await 之后(斜杠新建文件、附件保存),那时活动面板完全可能已经是隔壁,
  // 写过去就是把内容插进另一篇笔记。
  const ps = useScopedPageStore()
  const pageDir = pagePath.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
  const emitted = useRef(content)
  const [rev, setRev] = useState(0)
  const [dbPick, setDbPick] = useState(false) // 「链接数据库」选择器(slash 唤起)
  const slashOpsRef = useRef<SlashOps | null>(null) // MilkdownInner 注入:消费触发 '/' / 原地转换(单事务)

  // ⚠️ 外部改了内容 → 换 key 重挂编辑器。这个决定必须在**渲染期**下,不能放 useEffect:
  // 子组件(MilkdownInner)的 effect 先于父组件跑,于是「同一次提交里内容变了 + 来了焦点请求」
  // 时(块合并就是这个形状:前块内容被并长 + requestFocus 落到前块),焦点会被**即将被卸载的
  // 旧编辑器**消费掉 —— 新实例永远拿不到,表现为合并后焦点掉回 body、光标不知去向。
  // 渲染期置 state 会让 React 立刻重跑本组件、用新 key 去协调子树,旧实例根本不会带着焦点请求提交。
  // 仪器:npm run check:caretmerge(C2 跨块合并)。
  if (content !== emitted.current) {
    emitted.current = content
    setRev((r) => r + 1)
  }

  // The editor speaks DISPLAY markdown (protocol image urls); we store the PORTABLE form.
  const handleChange = (displayMd: string): void => {
    const stored = toStoredMarkdown(displayMd, pageDir)
    emitted.current = stored
    onChange(stored)
  }

  const saveImage = async (file: File): Promise<string | null> => {
    if (!pagePath) return null
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      // 粘贴图片同样遵循 设置→笔记 的附件存放位置(旧 saveAsset 恒写 .amadeus/)。
      const { opts } = await getAttachmentPrefs()
      const { pageRel } = await amadeus.saveAttachment(pagePath, file.name || 'pasted.png', bytes, opts)
      return toAssetUrl(joinRel(pageDir, pageRel), true)
    } catch {
      return null
    }
  }

  /** 粘贴的非图片文件:逐个存附件,成一串 ![[base]] 嵌入块(保持粘贴顺序)。 */
  const saveFiles = async (files: File[]): Promise<void> => {
    if (!pagePath) return
    const mds: string[] = []
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer())
        const { opts } = await getAttachmentPrefs()
        const { base } = await amadeus.saveAttachment(pagePath, f.name || 'file', bytes, opts)
        mds.push(`![[${base}]]`)
      } catch { /* 保存失败静默跳过 */ }
    }
    if (!mds.length) return
    if (content.trim() === '') {
      onChange(mds[0])
      if (mds.length > 1) ps.getState().insertBlocksAfter(blockId, mds.slice(1))
    } else {
      ps.getState().insertBlocksAfter(blockId, mds)
    }
  }

  const keys: BlockKeys = {
    insertAfter: onInsertAfter,
    deleteEmpty: onDeleteEmpty,
    mergePrev: onMergePrev,
    arrow: onArrowOut,
    moveDir: onMoveDir,
    selfFocus: requestSelfFocus,
  }

  /**
   * 异步斜杠分支(先建文件再插入:数据库/画板/子页面/图片/插件项)回写前的守卫。
   *
   * ⚠️ 这些分支都是「consume() 同步删 '/' → await 建文件 → onChange/onInsertAfter」。await 期间用户完全可能
   * 已经继续打字、删掉这个块、或**切到了另一篇笔记**;而 `blockId` 是**笔记内局部 ID**(通常从 "1" 起),
   * 换页后极易撞上另一篇笔记的同名块 —— 于是 onChange 会覆盖那边的内容(Codex 实测确认,且内置分支早就有此缺陷)。
   * 三道闸:换页 / 原块已删 / 原块已被用户写入(此时改插入到其后,绝不覆盖用户输入)。
   */
  const insertAsyncResult = (md: string, emptyBlock: boolean): void => {
    const st = ps.getState()
    if (st.activePage !== pagePath || !st.blocks[blockId]) {
      window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.toast.staleTarget') } }))
      return
    }
    const stillEmpty = (st.blocks[blockId].content ?? '').trim() === ''
    if (emptyBlock && stillEmpty) onChange(md)
    else onInsertAfter(md)
  }

  const applySlash = async (item: SlashItem): Promise<void> => {
    const scaffold = item.scaffold
    // ref 缺失(编辑器刚重挂 / 已销毁):fail closed —— 不执行,否则删不掉文档里的 '/query' 会留残渣(Codex)。
    // 菜单开着即编辑器活着、slashOpsRef 已注入,正常永不为空;这道闸只兜异常时序。
    if (!slashOpsRef.current) return
    // 菜单关闭由 MilkdownInner 的 setSlash(null) 负责(选中即关);此处只管应用选中项。
    // 前缀型(文本/标题/列表/待办/引用):编辑器内单事务「删 '/query' + 原地转换」,不经 store 回写。
    // (store 的 content 有 200ms debounce 且序列化恒带尾部 '\n',靠它转换实测出残留 '/'/丢焦点。)
    // ⚠️ 插件项即使 scaffold 为空串也不能走这条:'' 在 PREFIX_TRIGGERS 里是「转成普通文本」。
    const prefix = item.run ? undefined : PREFIX_TRIGGERS[scaffold]
    if (prefix) {
      if (!slashOpsRef.current.transform(prefix)) slashTurnFailed(item.label)
      return
    }
    // 其余类型:先在编辑器里消费掉触发 '/query'(返回删后是否空块),再各自处理。
    const consumed = slashOpsRef.current.consume()
    const emptyBlock = consumed.empty
    // 插件注册的「先干活再插入」项(如思维导图:新建 .mindmap.md 再插 ![[…]] 嵌入块)。
    // 与内置 数据库/画板 同款落点:文件进本笔记的 .fd 子文件夹,插入的是嵌入引用。
    if (item.run) {
      try {
        const md = await item.run({ pagePath, folder: fdDirOf(pagePath) })
        // 插件是 new Function 装载的第三方 JS,TS 类型对它没有运行时约束 —— 返回值必须当外部输入校验,
        // 否则非字符串会毒化 store(BlockHost 对 content.trim() 直接抛)、NUL/控制字符会污染笔记文件。
        if (md === '' || md == null) {
          consumed.restore()
        } else {
          if (typeof md !== 'string') throw new Error(translate('mdblock.plugin.runNotString', { type: typeof md }))
          if (md.length > 8192) throw new Error(translate('mdblock.plugin.runTooLong'))
          if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(md)) throw new Error(translate('mdblock.plugin.runControlChars')) // 放行 \\n / \\t
          insertAsyncResult(md, emptyBlock)
          void ps.getState().syncFdChildren(pagePath)
        }
      } catch (e) {
        consumed.restore()
        // 内置项失败是静默跳过,但插件是第三方代码 —— 静默会让用户以为「点了没反应」。
        // amadeus/ 子树不直接依赖宿主 store(要能被 web/mobile 复用),照既有约定发 `amadeus:*` 事件由宿主壳弹提示。
        console.error('[plugin] slash item failed', e)
        window.dispatchEvent(new CustomEvent('amadeus:toast', {
          detail: {
            text: translate('mdblock.toast.slashFailed', {
              label: item.label,
              message: e instanceof Error ? e.message : String(e),
            }),
            error: true,
          },
        }))
      }
      return
    }
    if (scaffold === TEMPLATE_SENTINEL) {
      // 宿主壳(amadeusOverlays)监听该事件弹模板选择器;独立版未挂监听则静默无事。
      window.dispatchEvent(new CustomEvent('amadeus:template-picker', {
        detail: { afterId: blockId, emptyBlock: emptyBlock },
      }))
      return
    }
    if (scaffold === IMAGE_SENTINEL) {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.onchange = () => {
        const f = input.files?.[0]
        if (!f) return
        void (async () => {
          try {
            const bytes = new Uint8Array(await f.arrayBuffer())
            const { opts } = await getAttachmentPrefs()
            const { base } = await amadeus.saveAttachment(pagePath, f.name || 'image.png', bytes, opts)
            const md = `![[${base}]]` // 与拖入(开预览)同形态:embed-image 块
            insertAsyncResult(md, emptyBlock) // 见其注释:await 期间可能已换页/删块/用户已输入
          } catch { /* 保存失败静默跳过 */ }
        })()
      }
      input.click()
      return
    }
    if (scaffold === PAGE_SENTINEL) {
      // 新建子页面(Notion /page):落当前笔记的 .fd 子文件夹,插入 [[链接]],随后打开。
      void (async () => {
        try {
          const st = ps.getState()
          const stay = birthNavGuard() // 出生可能先问插件、等很久:等完用户已去了别处就不跳(链接照插)
          const newPath = await st.createChildNote(pagePath, translate('mdblock.default.childNote'))
          const base = newPath.split('/').pop()!.replace(/\.md$/i, '')
          const md = `[[${base}]]`
          insertAsyncResult(md, emptyBlock) // 见其注释:await 期间可能已换页/删块/用户已输入
          if (stay()) void st.loadPage(newPath) // loadPage 先 flushSave → 父笔记的 [[链接]]+children 一并落盘
        } catch { /* 创建失败静默跳过 */ }
      })()
      return
    }
    if (scaffold === DATABASE_SENTINEL) {
      // 新建独立 .db 文件(落本笔记 .fd 子文件夹,uniqueName 撞名 -1/-2)→ 插入 ![[base]] 嵌入块。
      void (async () => {
        try {
          const dbName = translate('mdblock.default.database') // 文件名与 db.name 必须同一个值(出生即 文件名=title)
          const bytes = new TextEncoder().encode(serializeDb(emptyDb(dbName)))
          const { base } = await amadeus.saveAttachment(pagePath, `${dbName}.db`, bytes, { mode: 'vault', folder: fdDirOf(pagePath) })
          const md = `![[${base}]]`
          insertAsyncResult(md, emptyBlock) // 见其注释:await 期间可能已换页/删块/用户已输入
          void ps.getState().syncFdChildren(pagePath)
        } catch { /* 创建失败静默跳过 */ }
      })()
      return
    }
    if (scaffold === DRAWING_SENTINEL) {
      // 新建 Excalidraw 画板:Obsidian Excalidraw 插件同款的 .excalidraw.md,同一个库两边可互开。
      void (async () => {
        try {
          const bytes = new TextEncoder().encode(blankDrawing(BLANK_SCENE_JSON))
          // 时间戳命名照 Obsidian 插件(白板 2026-07-16 15.04.05.excalidraw.md)。
          // ponytail: 时间戳同时兜住 saveAttachment 的撞名 -N —— 它在**最后**一个扩展名前插后缀,
          // 会把 `x.excalidraw.md` 变成 `x.excalidraw-1.md`,而画板全靠 `.excalidraw.md` 这个后缀
          // 被挡在 listPages 之外(见 shared/amadeus/excalidraw/format 的 isDrawingPath)。
          // 要撞得同一秒内往同一篇笔记里插两块画板,人手办不到;真撞了也只是多出一篇怪笔记,画不丢。
          const bs = await amadeus.saveAttachment(pagePath, `${stampedFileName(translate('mdblock.default.drawing'))}.excalidraw.md`, bytes, { mode: 'vault', folder: fdDirOf(pagePath) })
          const md = `![[${bs.base.replace(/\.md$/i, '')}]]` // Obsidian 惯例:嵌入链接省掉 .md
          insertAsyncResult(md, emptyBlock) // 见其注释:await 期间可能已换页/删块/用户已输入
          void ps.getState().syncFdChildren(pagePath)
        } catch { /* 创建失败静默跳过 */ }
      })()
      return
    }
    if (scaffold === NOTEVIEW_SENTINEL) {
      // 「笔记视图」(Bases 式,行即笔记):行文件夹与 .db 视图定义都落本笔记的 .fd 子文件夹。
      void (async () => {
        try {
          const fdDir = fdDirOf(pagePath)
          let folderRel: string | null = null
          for (let i = 1; i <= 20 && folderRel === null; i++) {
            try {
              const vf = translate('mdblock.default.noteViewFolder')
              folderRel = await amadeus.createFolder(fdDir, i === 1 ? vf : `${vf} ${i}`)
            } catch { /* 撞名,试下一个 */ }
          }
          if (folderRel === null) return
          const vName = translate('mdblock.default.noteView') // 同上:视图标题与 .db 文件名同源
          const bytes = new TextEncoder().encode(serializeDb(emptyNoteView(vName, folderRel)))
          const { base } = await amadeus.saveAttachment(pagePath, `${vName}.db`, bytes, { mode: 'vault', folder: fdDir })
          const md = `![[${base}]]`
          insertAsyncResult(md, emptyBlock) // 见其注释:await 期间可能已换页/删块/用户已输入
          void ps.getState().syncFdChildren(pagePath)
        } catch { /* 创建失败静默跳过 */ }
      })()
      return
    }
    if (scaffold === COLUMN_SENTINEL) {
      // 新语义(Notion 式):本块独占一行 + 右侧新空栏,不再与前面所有块劈开。'/' 已 consume。
      ps.getState().splitToColumn(blockId, 'right')
      return
    }
    if (scaffold === LINKDB_SENTINEL) {
      setDbPick(true) // '/' 已 consume;DbLinkPicker onPick 时 store 早已同步净内容
      return
    }
    if (scaffold === BOOKMARK_SENTINEL) {
      // 整块 = 一行裸 URL → BlockHost 渲染为书签卡(og 元数据/YouTube 嵌入);md 零私有语法。
      void askString(translate('mdblock.bookmark.title'), '', { label: translate('mdblock.bookmark.label') }).then((raw) => {
        const url = raw?.trim()
        if (url && /^https?:\/\/\S+$/i.test(url)) {
          if (emptyBlock) onChange(url)
          else onInsertAfter(url)
        }
      })
      return
    }
    if (scaffold === EMBED_SENTINEL) {
      // 跨笔记块嵌入:剪贴板里有块菜单复制的 `![[笔记#块]]` 就预填;没有也弹输入(原先静默无反应=「用不了」)。
      if (!onInsertEmbed) return
      let prefill = ''
      try {
        const clip = await navigator.clipboard.readText() // 别叫 t:那是 i18n 的取词函数
        const m = /!\[\[([^\]\n]+)\]\]/.exec(clip)
        if (m) prefill = m[1].trim()
      } catch {
        /* clipboard unavailable */
      }
      void askString(translate('mdblock.embed.title'), prefill, {
        label: translate('mdblock.embed.label'),
        confirmLabel: translate('mdblock.embed.confirm'),
      }).then((raw) => {
        const target = raw?.trim().replace(/^!?\[\[/, '').replace(/\]\]$/, '').trim()
        if (target) onInsertEmbed(target)
      })
      return
    }
    // 整块型(代码/表格/分隔线/公式/[[):空块就地替换;非空块无法并入文字行 → 下方新建
    // (= 用户说的「database 这种没办法」)。'/' 已在上面 consume,不会残留。
    if (emptyBlock) {
      onChange(scaffold)
      // 迟一拍聚焦:焦点请求若在 remount 前发出会被旧编辑器消费掉,新编辑器永远拿不到(实测)。
      setTimeout(() => requestSelfFocus('end'), 0)
    } else {
      onInsertAfter(scaffold)
    }
  }

  // 移动端块面板的落点登记:焦点进本块就把「往这里插」这件事记下来(见 getFocusedBlockApply)。
  // 恒等身份 stableApply + 卸载时撤销自己那份 → 面板永远不会往已销毁的块里写。
  const applyRef = useRef<(it: SlashItem) => void>(() => {})
  applyRef.current = (it) => { void applySlash(it) }
  const stableApply = useRef((it: SlashItem) => applyRef.current(it)).current
  useEffect(() => () => { if (focusedApply === stableApply) focusedApply = null }, [stableApply])

  return (
    <div className="md-block" onFocusCapture={() => { if (!readOnly) focusedApply = stableApply }}>
      {/* readOnly 进 key:`editable: () => !readOnly` 是**建编辑器时**捕获的闭包,光改 prop
          原地翻不过来(Dashboard 的编辑锁定一按,块看着解锁了其实还打不了字)。同 rev,换 key 重挂。 */}
      <MilkdownProvider key={`${rev}:${readOnly ? 1 : 0}`}>
        <MilkdownInner
          initial={toDisplayMarkdown(content, pageDir)}
          onChange={handleChange}
          keys={keys}
          saveImage={saveImage}
          saveFiles={saveFiles}
          onOpenWiki={onOpenWiki}
          getPageNames={getPageNames}
          blockId={blockId}
          slashOpsRef={slashOpsRef}
          onSlashPick={applySlash}
          getFiles={() => (wikiFilesEnabled() ? ps.getState().files : [])}
          isWikiResolved={(n) =>
            !!resolveRenderPage(n, getPageNames(), pagePath) || !!resolveFileLink(n, ps.getState().files, pagePath)}
          wikiIcon={(n) => {
            const p = resolveRenderPage(n, getPageNames(), pagePath)
            return p ? ps.getState().icons[p] : undefined
          }}
          focusPlace={focusPlace}
          focusGoalX={focusGoalX}
          focusAnchor={focusAnchor}
          onFocused={onFocused}
          attachmentPagePath={pagePath}
          readOnly={readOnly}
        />
      </MilkdownProvider>
      {dbPick && !readOnly && (
        <OverlayPortal><DbLinkPicker
          onClose={() => setDbPick(false)}
          onPick={(inner) => {
            setDbPick(false)
            const md = `![[${inner}]]`
            if (content.trim() === '') onChange(md)
            else onInsertAfter(md)
          }}
        /></OverlayPortal>
      )}
    </div>
  )
}

/** 整篇 markdown 的独立 Milkdown 宿主(工作区外部 .md 编辑用):字符串进出,零 vault/pageStore 依赖。
 *  块级机关全部降级:无 slash 菜单('/' 正常落字,markdown 输入规则仍生效)、粘贴图片/文件忽略、
 *  双链建议无候选(输入 [[ 仅作纯文本)。资源不做 display/stored 变换 —— 外部文件原文往返无损。
 *  缩进编解码(indentIo)**要**做:它绕过 toDisplay/toStoredMarkdown,不包一层的话行首制表符
 *  段落在悬浮预览/工作区编辑里仍会被 remark 读成缩进代码块。 */
/** 插件视图、多维表记录的正文里点双链:笔记开在旁边那半屏(⌘/Ctrl → 新标签页),不换掉当前这个标签;文件 / PDF / 未解析交 openWikiLink(同样开在旁边)。 */
function openVaultWiki(name: string, o?: { newTab?: boolean }, source?: string): void {
  const ps = usePageStore.getState()
  const note = resolveRenderPage(linkTarget(name), ps.pages, source)
  if (note) {
    const where = o?.newTab ? { newTab: true } : { split: true }
    const { subpath } = splitLinkInner(name)
    const block = subpath ? parseBlockSubpath(subpath) : null
    const heading = subpath && !block && !subpath.startsWith('^') ? subpath : null // 同 ChatWikiLink:块锚 → 标题 → 只开笔记
    void import('../../../amadeusNav').then((m) => block ? m.openNoteAtBlock(note, block, where) : heading ? m.openNoteAtHeading(note, heading, where) : m.openNote(note, where))
  }
  else ps.openWikiLink(name, source, { newTab: o?.newTab, legacySplit: !o?.newTab })
}

/** Immediate editors hold emits during IME composition at most this long (a lost compositionend). */
const COMPOSE_HOLD_MAX_MS = 30_000
/** After compositionend, wait for ProseMirror to read the committed text (it force-flushes at 20ms). */
const COMPOSE_SETTLE_MS = 40

export function PlainMarkdownEditor({ initial, onChange, readOnly = false, immediate = false, vault = false, flushRef }: {
  initial: string
  onChange: (md: string) => void
  readOnly?: boolean
  /** 接上当前库的双链:补全页面 / 文件名、点开、未解析黯淡(插件 mountMarkdownEditor 的 vault 选项)。缺省不碰库。
   *  source = 这段正文属于哪个库内文件(同名笔记先找它旁边的,`[文字](相对路径.md)` 也从它算起);
   *  onOpen = 点开一条链接时先叫一声(盖在页面上的宿主据此收起自己)。 */
  vault?: boolean | { source?: string; onOpen?: () => void }
  /** Record peeks may unmount immediately after typing. Persist transactions before listener's 200ms debounce. */
  immediate?: boolean
  /** Set to a function that synchronously hands any held edit to onChange (immediate mode: an IME composition;
   *  debounced mode: whatever the listener's 200ms window still holds). Hosts call it before reading their cached
   *  value or disposing. Unmount already does it. */
  flushRef?: { current: (() => void) | null }
}) {
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const incoming = useRef(initial)
  incoming.current = initial
  const applyIncoming = useRef<(() => void) | null>(null)
  const receiving = useRef(false)
  const emitted = useRef<string | null>(null)
  const emit = (md: string): void => {
    const stored = entitiesToTabs(normalizeSerializedMd(md))
    if (emitted.current === stored) return
    emitted.current = stored
    // An external reconciliation is already stored. Remember its canonical form so
    // both this synchronous plugin and the delayed listener avoid echoing it back.
    if (!receiving.current) onChangeRef.current(stored)
  }
  const emitRef = useRef(emit)
  emitRef.current = emit
  /** Sends an emit held back by IME composition, as the document stands now; the plugin view sets it. */
  const flushHeld = useRef<(() => void) | null>(null)
  const immediatePlugins = useMemo(() => immediate ? [$prose((ctx) => new Plugin({
    view: (view) => {
      // IME composition: the document holds the uncommitted romanization while composing. Hold the
      // emit until the composition ends, so a pause mid-composition never stores or saves it.
      let pending = false
      let composeAt = 0
      let capTimer: ReturnType<typeof setTimeout> | undefined
      let endTimer: ReturnType<typeof setTimeout> | undefined
      const send = (): void => { emitRef.current(ctx.get(serializerCtx)(view.state.doc)) }
      const sync = (): void => {
        if (view.isDestroyed || incoming.current === emitted.current) return
        const next = ctx.get(parserCtx)(tabsToEntities(incoming.current))
        // Local edits echoed through the parent must not dispatch a replacement:
        // keeping the same document also keeps its selection and input composition.
        if (!next || next.eq(view.state.doc)) {
          // The store already holds the held document: record it, so the post-composition flush is no echo.
          if (next && pending) {
            pending = false
            receiving.current = true
            try { send() } finally { receiving.current = false }
          }
          return
        }
        receiving.current = true
        try {
          view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.content).setMeta('addToHistory', false))
        } finally {
          receiving.current = false
        }
      }
      applyIncoming.current = sync
      // Milkdown initializes asynchronously; props may change before its view exists.
      queueMicrotask(() => { if (applyIncoming.current === sync) sync() })
      const flush = (force: boolean): void => {
        clearTimeout(endTimer); endTimer = undefined
        if (!force && view.composing && Date.now() - composeAt < COMPOSE_HOLD_MAX_MS) return
        clearTimeout(capTimer); capTimer = undefined
        if (!pending) return
        pending = false
        send()
      }
      const onStart = (): void => {
        composeAt = Date.now()
        clearTimeout(capTimer)
        // A lost compositionend must not hold the text back forever.
        capTimer = setTimeout(() => flush(true), COMPOSE_HOLD_MAX_MS)
      }
      // ProseMirror reads the committed text after compositionend (microtask, then a 20ms forced flush),
      // and the commit may leave the document unchanged. Re-send once that has settled.
      const onEnd = (): void => { clearTimeout(endTimer); endTimer = setTimeout(() => flush(false), COMPOSE_SETTLE_MS) }
      view.dom.addEventListener('compositionstart', onStart)
      view.dom.addEventListener('compositionend', onEnd)
      // Synchronous read by the host (getValue / dispose / unmount): hand over what is on screen, even
      // mid-composition. Timers stay armed, so the post-composition send still happens if the editor lives on.
      const flushNow = (): void => {
        if (view.isDestroyed) return
        // Commit text still in pending DOM mutations (just after compositionend) reaches the state first.
        ;(view as unknown as { domObserver?: { flush?: () => void } }).domObserver?.flush?.()
        if (!pending) return
        pending = false
        send()
      }
      flushHeld.current = flushNow
      return {
        update: (current, previous) => {
          if (current.state.doc.eq(previous.doc)) return
          // External replacements only record their canonical form; keep them synchronous.
          if (receiving.current || !current.composing || Date.now() - composeAt >= COMPOSE_HOLD_MAX_MS) {
            pending = false
            send()
            return
          }
          pending = true
        },
        destroy: () => {
          view.dom.removeEventListener('compositionstart', onStart)
          view.dom.removeEventListener('compositionend', onEnd)
          if (flushHeld.current === flushNow) flushHeld.current = null
          // Normally already flushed by the unmount cleanup below; Milkdown tears down asynchronously.
          try { flush(true) } catch { /* editor context already gone */ }
          if (applyIncoming.current === sync) applyIncoming.current = null
        },
      }
    },
  }))] : undefined, [immediate])
  /** Debounced mode: the listener's emit (`settled`) tells the plugin below that nothing is held any more. */
  const settled = useRef<(() => void) | null>(null)
  /** Debounced mode: what a flush handed over, until the next edit; the listener's pending emit of the same text is dropped. */
  const flushed = useRef<string | null>(null)
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const debouncedPlugins = useMemo(() => immediate ? undefined : [$prose((ctx) => {
    // Milkdown's listener emits 200ms after the last edit and *cancels* that call when the editor is destroyed, so
    // closing the host inside the window dropped the last keystrokes (check:wsfileflush). Mirror the listener instead —
    // same trigger (a doc change not marked addToHistory:false, seen in the same state.apply hook), same document
    // (the last such transaction's, not the live one) — and hand that over on unmount. Nothing held → nothing handed
    // over: an untouched document is never re-serialized, so a host that saves on change never rewrites it normalized.
    let held: ProseNode | null = null // doc of the last edit the listener has not emitted yet
    // The document as of the last emit, plus changes the listener never emits (addToHistory:false while nothing is
    // held, e.g. ids filled in after mount), so typing and undoing inside the window counts as no edit.
    let base: ProseNode | null = null
    return new Plugin({
      state: {
        init: (_config, state) => { base ??= state.doc; return null },
        apply: (tr, value) => {
          if (!tr.docChanged) return value
          if (tr.getMeta('addToHistory') !== false) { held = tr.doc; flushed.current = null }
          else if (!held) base = tr.doc
          return value
        },
      },
      view: (view) => {
        const settle = (): void => { if (held) base = held; held = null }
        const flushNow = (): void => {
          if (view.isDestroyed) return
          // Text still in pending DOM mutations reaches the state (and marks itself held) first.
          ;(view as unknown as { domObserver?: { flush?: () => void } }).domObserver?.flush?.()
          const doc = held
          held = null
          if (!doc || readOnlyRef.current) return
          if (base && doc.eq(base)) return // e.g. typed and undone inside the window: the listener would not emit either
          base = doc
          // The listener path's chain (MilkdownInner normalizes, the onChange wrapper below converts tabs): same bytes.
          const stored = entitiesToTabs(normalizeSerializedMd(ctx.get(serializerCtx)(doc)))
          flushed.current = stored
          onChangeRef.current(stored)
        }
        settled.current = settle
        flushHeld.current = flushNow
        return {
          destroy: () => {
            if (settled.current === settle) settled.current = null
            if (flushHeld.current === flushNow) flushHeld.current = null
          },
        }
      },
    })
  })], [immediate])
  useLayoutEffect(() => { if (immediate) applyIncoming.current?.() }, [initial, immediate])
  // Unmount hands over what is held (immediate: a composition; debounced: the listener's window) rather than
  // dropping it. Layout cleanup: runs before Milkdown's asynchronous destroy, while the view and serializer are
  // intact, and before any host's passive unmount cleanup reads the value it saves.
  useLayoutEffect(() => () => flushHeld.current?.(), [])
  useLayoutEffect(() => {
    if (!flushRef) return
    const flushNow = (): void => flushHeld.current?.()
    flushRef.current = flushNow
    return () => { if (flushRef.current === flushNow) flushRef.current = null }
  }, [flushRef])
  const noop = (): void => {}
  const link = typeof vault === 'object' ? vault : undefined
  const keys: BlockKeys = {
    insertAfter: noop, deleteEmpty: noop, mergePrev: noop, arrow: noop, moveDir: noop, selfFocus: noop,
  }
  return (
    <div className="md-block md-plain">
      <MilkdownProvider>
        <MilkdownInner
          initial={tabsToEntities(initial)}
          // Immediate mode has one writer. The listener can retain an older local
          // transaction when an external addToHistory=false update supersedes it.
          onChange={immediate ? noop : (md) => {
            settled.current?.()
            const stored = entitiesToTabs(md)
            if (stored === flushed.current) { flushed.current = null; return } // a mid-life flushRef call already handed it over
            onChange(stored)
          }}
          extraPlugins={immediatePlugins ?? debouncedPlugins}
          standalone
          keys={keys}
          saveImage={async () => null}
          saveFiles={async () => {}}
          onOpenWiki={vault ? (name, o) => { link?.onOpen?.(); openVaultWiki(name, o, link?.source) } : noop}
          linkSource={link?.source}
          wikiOpenable={!!vault}
          getPageNames={vault ? () => usePageStore.getState().pages : () => []}
          getFiles={vault ? () => (wikiFilesEnabled() ? usePageStore.getState().files : []) : undefined}
          isWikiResolved={vault ? (n) => {
            const { pages, files } = usePageStore.getState()
            return !!resolveRenderPage(n, pages, link?.source) || !!resolveFileLink(n, files, link?.source)
          } : undefined}
          wikiIcon={vault ? (n) => {
            const { pages, icons } = usePageStore.getState()
            const p = resolveRenderPage(n, pages, link?.source)
            return p ? icons[p] : undefined
          } : undefined}
          focusPlace={null}
          onFocused={noop}
          readOnly={readOnly}
        />
      </MilkdownProvider>
    </div>
  )
}

export interface SlashItem {
  key: string
  pluginId?: string
  label: string
  hint: string
  /** AFFiNE 图标组件(内置项)或字符/emoji(插件注册项),渲染层一律当 ReactNode。 */
  icon: ReactNode
  group: string
  scaffold: string
  /** 插件注册的「先干活再插入」项:返回要插入的 markdown(见 SlashContribution.run)。 */
  run?: (cx: { pagePath: string; folder: string }) => string | Promise<string>
  kw: string
  /** 只有 v4 统一实例具备的结构动作（例如 Canvas 卡片）；v3 编辑器与移动端块面板不露出。 */
  unifiedOnly?: boolean
  /** 要宿主能做正文 AI(探针给了 complete)才露出(G3-07 的 `/ai`);纯 Amadeus 壳 / 台架缺省不给。 */
  needsAi?: boolean
  category?: SlashCategory
  needsDocumentTask?: boolean
  /** 单个分类里只在搜索时显示。「全部」浏览时也列出这些命令。 */
  searchOnly?: boolean
}

/** SLASH_ITEMS 的**表内**形态:名字与分组存 i18n 键,useAllSlashItems 在渲染期取词。
 *  ⚠️ 模块作用域调不了 hook —— 表里直接写文案 = 冻在模块加载那一刻,切语言纹丝不动。
 *  对外(菜单 / 移动端块面板)露出的仍是 SlashItem,label/group 已是当前语言的成品文案。 */
type SlashSeed = Omit<SlashItem, 'label' | 'group' | 'scaffold'> & {
  labelKey: string; groupKey: string
  /** 函数形态 = 落盘内容里带界面语言的文案(如表格表头),同样在渲染期取词。 */
  scaffold: string | ((tr: (key: string, vars?: Record<string, unknown>) => string) => string)
}

/** `/表格` 的骨架(R-16)。表头是**落盘产物命名**,跟当前界面语言 —— 以前表里写死 `| 列 1 | 列 2 |`,
 *  英文界面插出来的表头也是中文并照样写进磁盘。它不是 sentinel / 前缀触发符,现算的串不会撞 applySlash 的分流。 */
function tableScaffold(tr: (key: string, vars?: Record<string, unknown>) => string): string {
  const h = (n: number): string => tr('amadeus.default.tableColumn', { n })
  return `| ${h(1)} | ${h(2)} |\n| --- | --- |\n|  |  |`
}

/** 触发型 scaffold 的对外名册:v4 统一实例(unified/UnifiedPage 的 applySlash)按同一套判定分流。
 *  ⚠️ 这些常量的字面量含 NUL 字符 —— 一律从这里引用,**绝不在别的文件里重打一遍**。 */
export const SLASH_SENTINELS = {
  embed: EMBED_SENTINEL,
  linkdb: LINKDB_SENTINEL,
  bookmark: BOOKMARK_SENTINEL,
  template: TEMPLATE_SENTINEL,
  image: IMAGE_SENTINEL,
  column: COLUMN_SENTINEL,
  section: SECTION_SENTINEL,
  database: DATABASE_SENTINEL,
  drawing: DRAWING_SENTINEL,
  noteview: NOTEVIEW_SENTINEL,
  page: PAGE_SENTINEL,
  card: CARD_SENTINEL,
  ai: AI_SENTINEL,
  instructions: INSTRUCTIONS_SENTINEL,
  agentTask: AGENT_TASK_SENTINEL,
  prompt: PROMPT_SENTINEL,
  taskList: TASK_LIST_SENTINEL,
  event: EVENT_SENTINEL,
  blockColor: BLOCK_COLOR_SENTINEL,
} as const

// 前缀型 scaffold → 块转换(slash 选中时经 SlashOps.transform 在编辑器内单事务完成,绝不新建块)。
// 其余为整块型(代码/表格/公式/[[ 等)或触发型 sentinel,各自单独处理。
export const PREFIX_TRIGGERS: Record<string, Trigger> = {
  '': { kind: 'text' },
  '# ': { kind: 'heading', level: 1 },
  '## ': { kind: 'heading', level: 2 },
  '### ': { kind: 'heading', level: 3 },
  '#### ': { kind: 'heading', level: 4 },
  '##### ': { kind: 'heading', level: 5 },
  '###### ': { kind: 'heading', level: 6 },
  '- ': { kind: 'bullet' },
  '1. ': { kind: 'ordered', order: 1 },
  '- [ ] ': { kind: 'task', checked: false },
  '| ': { kind: 'quote' },
  '> ': { kind: 'fold' },
}

/** 可插入块的**唯一真源**。移动端的双列块面板(amadeusViews.AmxBlockPicker)与桌面 slash 菜单
 *  共吃这一份 —— 别在别处再手写一张清单,否则新块类型只在其中一处露出。 */
export const SLASH_ITEMS: SlashSeed[] = [
  // AI 排首位(Notion 的 /ai 同位);kw 里的 `ai` 精确命中 +10 分,`/ai` 不再被拼音模糊匹配到代码块(G3-09)。
  { key: 'ai', labelKey: 'mdblock.slash.ai', hint: 'AI', icon: <Sparkles width="1em" height="1em" strokeWidth={1.6} />, groupKey: 'mdblock.group.ai', category: 'ai', scaffold: AI_SENTINEL, kw: 'ai 人工智能 写作 xiezuo 续写 xuxie 生成 tangu ask 问', unifiedOnly: true, needsAi: true },
  { key: 'instructions', labelKey: 'mdblock.slash.instructions', hint: '', icon: <BookOpen size="1em" />, groupKey: 'mdblock.group.ai', category: 'ai', scaffold: INSTRUCTIONS_SENTINEL, kw: 'ai instructions instruction 指令 zhiling 页指令 维护规则', unifiedOnly: true },
  { key: 'agent-task', labelKey: 'mdblock.slash.agentTask', hint: '', icon: <Bot size="1em" />, groupKey: 'mdblock.group.ai', category: 'ai', scaffold: AGENT_TASK_SENTINEL, kw: 'ai agent task mention 任务 renwu 交办 提及', unifiedOnly: true, needsDocumentTask: true },
  { key: 'prompt', labelKey: 'mdblock.slash.prompt', hint: '', icon: <MessageSquare size="1em" />, groupKey: 'mdblock.group.ai', category: 'ai', scaffold: PROMPT_SENTINEL, kw: 'ai prompt 提示词 tishici 模板', unifiedOnly: true, needsDocumentTask: true },
  { key: 'text', labelKey: 'mdblock.slash.text', hint: '', icon: <TextIcon />, groupKey: 'mdblock.group.basic', scaffold: '', kw: 'text 文本 paragraph zhengwen 正文' },
  { key: 'h1', labelKey: 'mdblock.slash.h1', hint: '#', icon: <Heading1Icon />, groupKey: 'mdblock.group.basic', scaffold: '# ', kw: 'h1 heading 标题 biaoti title 大标题' },
  { key: 'h2', labelKey: 'mdblock.slash.h2', hint: '##', icon: <Heading2Icon />, groupKey: 'mdblock.group.basic', scaffold: '## ', kw: 'h2 heading 标题 biaoti 中标题' },
  { key: 'h3', labelKey: 'mdblock.slash.h3', hint: '###', icon: <Heading3Icon />, groupKey: 'mdblock.group.basic', scaffold: '### ', kw: 'h3 heading 标题 biaoti 小标题' },
  { key: 'h4', labelKey: 'mdblock.slash.h4', hint: '####', icon: <Heading4Icon />, groupKey: 'mdblock.group.basic', scaffold: '#### ', kw: 'h4 heading 标题 biaoti 四级' },
  { key: 'h5', labelKey: 'mdblock.slash.h5', hint: '#####', icon: <Heading5Icon />, groupKey: 'mdblock.group.basic', scaffold: '##### ', kw: 'h5 heading 标题 biaoti 五级' },
  { key: 'h6', labelKey: 'mdblock.slash.h6', hint: '######', icon: <Heading6Icon />, groupKey: 'mdblock.group.basic', scaffold: '###### ', kw: 'h6 heading 标题 biaoti 六级' },
  { key: 'ul', labelKey: 'mdblock.slash.ul', hint: '-', icon: <BulletedListIcon />, groupKey: 'mdblock.group.list', scaffold: '- ', kw: 'ul bullet list 无序 列表 liebiao' },
  { key: 'ol', labelKey: 'mdblock.slash.ol', hint: '1.', icon: <NumberedListIcon />, groupKey: 'mdblock.group.list', scaffold: '1. ', kw: 'ol number list 有序 列表 编号' },
  { key: 'task-list', labelKey: 'mdblock.slash.taskList', hint: '[ ] @', icon: <ListTodo size="1em" strokeWidth={1.6} />, groupKey: 'mdblock.group.list', scaffold: TASK_LIST_SENTINEL, kw: 'todo task list 加入待办清单 待办清单 进清单 daiban qingdan 任务 renwu', unifiedOnly: true },
  { key: 'todo', labelKey: 'mdblock.slash.todo', hint: '[ ]', icon: <CheckBoxCheckLinearIcon />, groupKey: 'mdblock.group.list', scaffold: '- [ ] ', kw: 'todo task check 待办 任务 复选框 daiban renwu' },
  { key: 'event', labelKey: 'mdblock.slash.event', hint: '@', icon: <CalendarDays size="1em" strokeWidth={1.6} />, groupKey: 'mdblock.group.list', scaffold: EVENT_SENTINEL, kw: 'event schedule calendar date 日程 richeng 日历 rili 日期 安排', unifiedOnly: true },
  { key: 'card', labelKey: 'mdblock.slash.card', hint: 'Canvas', icon: <PageIcon />, groupKey: 'mdblock.group.basic', scaffold: CARD_SENTINEL, kw: 'card 卡片 node 节点 canvas 画布', unifiedOnly: true },
  { key: 'quote', labelKey: 'mdblock.slash.quote', hint: '|', icon: <QuoteIcon />, groupKey: 'mdblock.group.advanced', scaffold: '| ', kw: 'quote 引用 yinyong blockquote' },
  { key: 'fold', labelKey: 'mdblock.slash.fold', hint: '>', icon: <FoldIcon />, groupKey: 'mdblock.group.advanced', scaffold: '> ', kw: 'fold toggle 折叠 zhedie collapse 展开 详情 details' },
  { key: 'code', labelKey: 'mdblock.slash.code', hint: '```', icon: <CodeBlockIcon />, groupKey: 'mdblock.group.advanced', scaffold: '```\n\n```', kw: 'code 代码 daima codeblock' },
  { key: 'table', labelKey: 'mdblock.slash.table', hint: '⊞', icon: <TableIcon />, groupKey: 'mdblock.group.advanced', scaffold: tableScaffold, kw: 'table 表格 biaoge grid 网格' },
  { key: 'divider', labelKey: 'mdblock.slash.divider', hint: '---', icon: <DividerIcon />, groupKey: 'mdblock.group.advanced', scaffold: '---\n\n', kw: 'divider hr 分割线 分隔 fenge' },
  // 页内目录块:整块型,插入的就是 ```toc + 两行范围(Obsidian Dynamic Table of Contents 认的写法),嵌入层渲染成本页标题列表。
  // v3 宿主没有嵌入层(插进去只是一段代码)→ 只给 v4。kw 的 `tableofcontents` 让中文界面打 /table of contents 也能搜到(查询里的空格会被去掉)。
  { key: 'toc', labelKey: 'mdblock.slash.toc', hint: '```toc', icon: <TableOfContents size="1em" strokeWidth={1.6} />, groupKey: 'mdblock.group.advanced', scaffold: TOC_FENCE, kw: 'toc tableofcontents table-of-contents contents 目录 mulu ml', unifiedOnly: true },
  // 单行 $$  $$(两 delimiter 同处一个 textblock,填内容即渲染为居中块公式)。旧的 '$$\n\n$$' 会被 commonmark
  // 拆成两个段落、每段只剩一个 $$ → 实况预览永远扫不到成对公式(见 mathLivePreview.scanMath)。
  { key: 'math', labelKey: 'mdblock.slash.math', hint: '$$', icon: <TeXIcon />, groupKey: 'mdblock.group.advanced', scaffold: '$$  $$', kw: 'math latex katex formula 数学 公式 gongshi' },
  { key: 'wikilink', labelKey: 'mdblock.slash.wikilink', hint: '[[', icon: <LinkedPageIcon />, groupKey: 'mdblock.group.advanced', scaffold: '[[', kw: 'link wiki note 链接 笔记 双链 lianjie shuanglian' },
  { key: 'image', labelKey: 'mdblock.slash.image', hint: '', icon: <ImageIcon />, groupKey: 'mdblock.group.advanced', scaffold: IMAGE_SENTINEL, kw: 'image picture photo 图片 tupian 插图' },
  { key: 'columns', labelKey: 'mdblock.slash.columns', hint: '⫿', icon: <LayoutIcon />, groupKey: 'mdblock.group.advanced', scaffold: COLUMN_SENTINEL, kw: 'column split 分栏 分列 fenlan 并排' },
  // 版块:带底色和留白的区域,里面 1–4 栏卡片(v3 宿主没有版块 → 只给 v4)
  { key: 'section', labelKey: 'mdblock.slash.section', hint: '', icon: <LayoutPanelTop size="1em" strokeWidth={1.6} />, groupKey: 'mdblock.group.advanced', scaffold: SECTION_SENTINEL, kw: 'section 版块 bankuai bk 区块 区域 分区 卡片组 cards banner hero', unifiedOnly: true },
  { key: 'page', labelKey: 'mdblock.slash.page', hint: '.fd', icon: <NewPageIcon />, groupKey: 'mdblock.group.advanced', scaffold: PAGE_SENTINEL, kw: 'page 页面 子页面 subpage child yemian xinjian 新建页面 notion' },
  { key: 'database', labelKey: 'mdblock.slash.database', hint: '.db', icon: <DatabaseTableViewIcon />, groupKey: 'mdblock.group.advanced', scaffold: DATABASE_SENTINEL, kw: 'database db 多维表 duoweibiao 数据库 shujuku 表格 base notion' },
  // 「并排」也能匹配 bb，显式把这个缩写留给「白板」。
  { key: 'drawing', labelKey: 'mdblock.slash.drawing', hint: 'Excalidraw', icon: <PenIcon />, groupKey: 'mdblock.group.advanced', scaffold: DRAWING_SENTINEL, kw: 'drawing draw excalidraw 画板 huaban hb 手绘 白板 bb whiteboard 草图 sketch 流程图' },
  { key: 'linkdb', labelKey: 'mdblock.slash.linkdb', hint: '![[.db]]', icon: <DatabaseTableViewIcon />, groupKey: 'mdblock.group.advanced', scaffold: LINKDB_SENTINEL, kw: 'link database db 链接多维表 链接数据库 引用数据库 嵌入数据库 已有 lianjie duoweibiao shujuku' },
  { key: 'noteview', labelKey: 'mdblock.slash.noteview', hint: 'Bases', icon: <DatabaseListViewIcon />, groupKey: 'mdblock.group.advanced', scaffold: NOTEVIEW_SENTINEL, kw: 'noteview bases 笔记视图 bijishitu 行即笔记 folder page 多维表 notion' },
  { key: 'template', labelKey: 'mdblock.slash.template', hint: 'templates/', icon: <TemplateIcon />, groupKey: 'mdblock.group.advanced', scaffold: TEMPLATE_SENTINEL, kw: 'template 模板 muban 套用' },
  { key: 'embed', labelKey: 'mdblock.slash.embed', hint: '![[ ]]', icon: <EmbedIcon />, groupKey: 'mdblock.group.advanced', scaffold: EMBED_SENTINEL, kw: 'embed 嵌入 引用 transclude block 块 qianru yinyong 复用' },
  { key: 'bookmark', labelKey: 'mdblock.slash.bookmark', hint: 'https://', icon: <BookmarkIcon />, groupKey: 'mdblock.group.advanced', scaffold: BOOKMARK_SENTINEL, kw: 'bookmark link url 书签 链接 网页 网址 shuqian youtube 视频' },
  // 整块型:插入的就是空按钮块本身(未配置态),点它才开构建器 —— 不用 sentinel。
  // hint 是**触发语法**那一列(`.db` / `![[ ]]` / `#`),按钮没有语法就留空(同「图片」)。
  // 原本放的 ⚡ 在 mac 上渲染成彩色 emoji,是整张菜单里唯一一处。
  { key: 'button', labelKey: 'mdblock.slash.button', hint: '', icon: <SelectIcon />, groupKey: 'mdblock.group.advanced', scaffold: BLANK_BUTTON_BLOCK, kw: 'button 按钮 anniu 自动化 automation 一键 yijian 快捷 notion' },
  // 整块颜色(Notion 对齐 A1):/红色、/蓝色背景、/默认颜色;/red、/blue background;拼音全拼与首字母
  { key: 'color-default', labelKey: 'mdblock.slash.colorDefault', hint: '', icon: <span className="slash-color-glyph">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'clear', kw: 'default color 默认颜色 默认 moren yanse mrys 清除颜色 qingchu 无颜色 none', unifiedOnly: true, searchOnly: true },
  { key: 'color-red', labelKey: 'mdblock.slash.color.red', hint: '', icon: <span className="slash-color-glyph" data-fg="red">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:red', kw: 'red red 红色 红 hongse hs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-red', labelKey: 'mdblock.slash.bg.red', hint: '', icon: <span className="slash-color-glyph" data-bg="red">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:red', kw: 'redbackground red-background redbackground 红色背景 红底 hongsebeijing hsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-orange', labelKey: 'mdblock.slash.color.orange', hint: '', icon: <span className="slash-color-glyph" data-fg="orange">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:orange', kw: 'orange orange 橙色 橙 chengse cs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-orange', labelKey: 'mdblock.slash.bg.orange', hint: '', icon: <span className="slash-color-glyph" data-bg="orange">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:orange', kw: 'orangebackground orange-background orangebackground 橙色背景 橙底 chengsebeijing csbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-yellow', labelKey: 'mdblock.slash.color.yellow', hint: '', icon: <span className="slash-color-glyph" data-fg="yellow">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:yellow', kw: 'yellow yellow 黄色 黄 huangse hs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-yellow', labelKey: 'mdblock.slash.bg.yellow', hint: '', icon: <span className="slash-color-glyph" data-bg="yellow">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:yellow', kw: 'yellowbackground yellow-background yellowbackground 黄色背景 黄底 huangsebeijing hsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-green', labelKey: 'mdblock.slash.color.green', hint: '', icon: <span className="slash-color-glyph" data-fg="green">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:green', kw: 'green green 绿色 绿 lvse lyuse lüse ls 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-green', labelKey: 'mdblock.slash.bg.green', hint: '', icon: <span className="slash-color-glyph" data-bg="green">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:green', kw: 'greenbackground green-background greenbackground 绿色背景 绿底 lvsebeijing lyusebeijing lüsebeijing lsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-teal', labelKey: 'mdblock.slash.color.teal', hint: '', icon: <span className="slash-color-glyph" data-fg="teal">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:teal', kw: 'teal teal 青色 青 qingse qs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-teal', labelKey: 'mdblock.slash.bg.teal', hint: '', icon: <span className="slash-color-glyph" data-bg="teal">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:teal', kw: 'tealbackground teal-background tealbackground 青色背景 青底 qingsebeijing qsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-blue', labelKey: 'mdblock.slash.color.blue', hint: '', icon: <span className="slash-color-glyph" data-fg="blue">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:blue', kw: 'blue blue 蓝色 蓝 lanse ls 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-blue', labelKey: 'mdblock.slash.bg.blue', hint: '', icon: <span className="slash-color-glyph" data-bg="blue">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:blue', kw: 'bluebackground blue-background bluebackground 蓝色背景 蓝底 lansebeijing lsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-purple', labelKey: 'mdblock.slash.color.purple', hint: '', icon: <span className="slash-color-glyph" data-fg="purple">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:purple', kw: 'purple purple 紫色 紫 zise zs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-purple', labelKey: 'mdblock.slash.bg.purple', hint: '', icon: <span className="slash-color-glyph" data-bg="purple">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:purple', kw: 'purplebackground purple-background purplebackground 紫色背景 紫底 zisebeijing zsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-magenta', labelKey: 'mdblock.slash.color.magenta', hint: '', icon: <span className="slash-color-glyph" data-fg="magenta">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:magenta', kw: 'magenta magenta 品红 品红 粉 粉色 pink pinhong fense ph fs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-magenta', labelKey: 'mdblock.slash.bg.magenta', hint: '', icon: <span className="slash-color-glyph" data-bg="magenta">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:magenta', kw: 'pinkbackground pink-background magentabackground 粉色背景 品红底 pinhongbeijing fensebeijing phbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
  { key: 'color-grey', labelKey: 'mdblock.slash.color.grey', hint: '', icon: <span className="slash-color-glyph" data-fg="grey">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'fg:grey', kw: 'grey gray 灰色 灰 gray grey huise hs 字色 文字颜色 text color', unifiedOnly: true, searchOnly: true },
  { key: 'bg-grey', labelKey: 'mdblock.slash.bg.grey', hint: '', icon: <span className="slash-color-glyph" data-bg="grey">A</span>, groupKey: 'mdblock.group.color', scaffold: BLOCK_COLOR_SENTINEL + 'bg:grey', kw: 'graybackground gray-background greybackground 灰色背景 灰底 huisebeijing hsbj 背景 底色 background highlight', unifiedOnly: true, searchOnly: true },
]

/** v4 统一实例里暂不支持的 slash 项(按 key 屏蔽)。**空集不是死代码** —— MarkdownBlock 是
 *  v3/v4 共用的菜单源,两边能力再次分叉时往这里加一个 key 就行,比在菜单组件里长条件便宜。
 *  (「模板」曾在这里:2026-08-21 接上 unified 路由后移出 —— UnifiedPage.applySlash 现在带着
 *   自己的 path 发 `amadeus:template-picker`,宿主 TemplatePicker 按 v4Path 走 insertMarkdown。) */
const UNIFIED_HIDDEN_SLASH: ReadonlySet<string> = new Set<string>()

/** 插件贡献点的文案:函数形态在**这一刻**求值(切语言即时跟上,B-20),字符串原样。 */
export function textOf<T extends string | undefined>(v: T | (() => string)): T | string {
  return typeof v === 'function' ? v() : v
}

/** 内置项 + 插件注册项的合并清单(桌面 slash 菜单与移动端块面板共用,插件新增项两处自动都有)。 */
export function useAllSlashItems({ unified = false }: { unified?: boolean } = {}): SlashItem[] {
  const { t } = useI18n()
  const pluginSlash = usePluginStore((s) => s.slashItems)
  const all: SlashItem[] = [
    // 内置项在**这里**取词(表里只有键):切语言时 useI18n 让消费方重渲染,菜单当场跟上。
    ...SLASH_ITEMS.map(({ labelKey, groupKey, scaffold, ...rest }) => ({
      ...rest, label: t(labelKey), group: t(groupKey), scaffold: typeof scaffold === 'function' ? scaffold(t) : scaffold,
    })),
    ...pluginSlash.map(({ item, pluginId }) => ({
      key: item.id,
      pluginId,
      category: 'plugin' as const,
      label: textOf(item.label), // 函数形态每次渲染求值(B-20)
      hint: item.hint ?? '',
      // 插件项走图标词表(见 components/icons 的 resolveIcon):写图标名 → 和内置项同一套 SVG;
      // 写 emoji/字形 → 原样画(老插件零改动)。兜底 '·' 只在插件压根没给 icon 时出现。
      icon: resolveIcon(item.icon, '·'),
      group: textOf(item.group) ?? t('mdblock.group.plugin'),
      scaffold: item.scaffold ?? '',
      run: item.run,
      kw: `${item.keywords ?? ''} ${textOf(item.label)}`,
    })),
  ]
  const ai = !!readTangu()?.complete
  const tasks = !!readTangu()?.submitDocumentTask && readTangu()?.hostExecution?.() !== false
  return all.filter((it) => (unified || !it.unifiedOnly) && (ai || !it.needsAi) && (tasks || !it.needsDocumentTask))
}

/** 「最后一个获得过焦点的块」的 applySlash —— 移动端双列块面板的落点。
 *  面板要占住软键盘那块地就必须先收键盘,而收键盘 = 编辑器失焦,所以**不能**等到选中时再用
 *  view.hasFocus() 现场找目标块。applySlash 自带 fail-closed(slashOpsRef 为空即 return),
 *  块卸载时也会撤销自己这份,故这里不会往已销毁的块里写。 */
let focusedApply: ((it: SlashItem) => void) | null = null
export function getFocusedBlockApply(): ((it: SlashItem) => void) | null {
  return focusedApply
}

/** v4 统一实例(整页一个编辑器,压根没有逐块的 MarkdownBlock)自己登记落点用。
 *  没有这个 setter 的话,移动端的双列块面板在**每一篇 v4 笔记**上都是空转:面板开得出来、
 *  条目点得到,applySlash 却永远是 null(2026-08-20 查出,与「移动端没有底栏」同一批)。 */
export function setFocusedBlockApply(fn: ((it: SlashItem) => void) | null): void {
  focusedApply = fn
}

// query / left / top 由 slashSuggestPlugin 从文档实时喂入(query 驻留正文,不再由本组件吸键累积)。
// 键盘只拦导航键(↑↓/Enter/Tab/Esc),字母/空格/退格全放行落进编辑器 → 插件重算 query(同 WikiSuggest)。
export type PasteAsPick = 'link' | 'bookmark' | 'embed'
export interface PasteAs {
  url: string
  /** 刚落地那段 URL 在文档里的范围;回写前会逐字核对文本没变。 */
  from: number
  to: number
  left: number
  top: number
  anchorTop: number
}

/** 选区 / 光标碰到的链接的**完整**区间(I-10):同一文本块里相连且同地址的 link 片段算一条;
 *  碰到几条就从第一条的头扩到最后一条的尾(并上选区本身)。空选区时光标在链接首尾也算碰到。
 *  跨块选区 / 没碰到 → null。 */
export function linkExtent(doc: ProseNode, from: number, to: number, type: MarkType): { from: number; to: number; href: string } | null {
  const $from = doc.resolve(from)
  if (!$from.sameParent(doc.resolve(to)) || !$from.parent.isTextblock) return null
  const segs: Array<{ from: number; to: number; href: string }> = []
  let pos = $from.start()
  $from.parent.forEach((child) => {
    const end = pos + child.nodeSize
    const m = type.isInSet(child.marks)
    if (m) {
      const href = String(m.attrs.href ?? '')
      const last = segs[segs.length - 1]
      if (last && last.to === pos && last.href === href) last.to = end
      else segs.push({ from: pos, to: end, href })
    }
    pos = end
  })
  const hits = segs.filter((s) => (from === to ? s.from <= from && from <= s.to : s.from < to && from < s.to))
  if (!hits.length) return null
  return { from: Math.min(from, hits[0].from), to: Math.max(to, hits[hits.length - 1].to), href: hits[0].href }
}

/** slash 的前缀型转换做不成(结构不允许)→ 说一句,'/query' 留着(B-18:此前静默无效)。 */
export function slashTurnFailed(label: string): void {
  window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text: translate('mdblock.turn.failed', { kind: label }) } }))
}

/** 链接 → 短标签(主机名,去 www.)。解析不了就原样。 */
export function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

/** 粘贴链接后的「粘贴为」菜单(AFFiNE `Paste as` 对位):三种**磁盘形态真不一样**的落法。
 *  没有第四项「URL 原样」—— 裸 URL 就是「书签」那一项的字面,再列一遍是同一份字节。
 *
 *  键盘契约(与 SlashMenu 的差别是**故意**的,这个菜单是粘贴后**不请自来**的):
 *  - 初始 `active = -1` = 谁都不高亮。**没按过方向键时,回车/Tab 一概不拦**,原样落进编辑器
 *    换行/缩进 —— 「粘贴完直接敲回车」是肌肉记忆,菜单不请自来就抢走它是纯添乱。
 *  - ↑/↓ 才进选择态(首次按下落到第一项),此后 ↵/Tab 确认、Esc 关闭。
 *  - 其余任何键(打字/退格/←→)一律**放行并关菜单** —— 用户已经在做别的事了。
 *  - IME 组字中全部放行(拼音选词就是 Enter / 空格,绝不能被吞;`Process`/229 覆盖 isComposing
 *    还没置位的首帧)。
 *  监听用 `useLayoutEffect`:`useEffect` 要等绘制后才挂,中间那一击会漏进编辑器
 *  (见 project_amadeus_suggest_popup_keytrap)。 */
function PasteAsMenu({ left, top, anchorTop, url, onPick, onClose }: {
  left: number
  top: number
  anchorTop: number
  url: string
  onPick: (p: PasteAsPick) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const items: Array<{ k: PasteAsPick; label: string; hint: string }> = [
    { k: 'link', label: t('mdblock.pasteAs.link'), hint: hostLabel(url) },
    { k: 'bookmark', label: t('mdblock.pasteAs.bookmark'), hint: t('mdblock.pasteAs.bookmarkHint') },
    { k: 'embed', label: t('mdblock.pasteAs.embed'), hint: t('mdblock.pasteAs.embedHint') },
  ]
  const [active, setActive] = useState(-1) // -1 = 还没进选择态
  // 事件里读 ref 而不是 state:副作用(onPick/onClose)绝不能写进 setState 的 updater —— React
  // 会重复调用 updater(StrictMode 必然,并发渲染也可能),那就是「回车确认了两次」。
  const activeRef = useRef(-1)
  activeRef.current = active
  useLayoutEffect(() => {
    const stop = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.key === 'Process' || e.keyCode === 229) return
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey // Mod+Shift+↑↓ = 块重排,别吞
      if (e.key === 'Escape') {
        stop(e)
        onClose()
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && bare) {
        stop(e)
        setActive((a) => (a < 0 ? 0 : Math.max(0, Math.min(a + (e.key === 'ArrowDown' ? 1 : -1), items.length - 1))))
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        const a = activeRef.current
        if (a < 0) { onClose(); return } // 没选过 → 一个键都不拦,回车照常换行
        stop(e)
        onPick(items[a].k)
      } else if (e.key !== 'Shift' && e.key !== 'Meta' && e.key !== 'Control' && e.key !== 'Alt') {
        onClose() // 用户在做别的事了,菜单让开(键本身放行)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onPick, onClose, items.length])
  return (
    <>
      <div className="slash-backdrop" onMouseDown={onClose} />
      {/* prefer="above":粘完这一段当场就渲成书签卡,菜单向下开会把封面与标题盖住 ——
          而那正是「书签卡 vs 内嵌」要看的东西。上方放不下时 clampMenu 会自己翻回下方。 */}
      <OverlayAt className="paste-as-menu" role="menu" x={left} y={top} anchorTop={anchorTop} prefer="above">
        <div className="paste-as-label">{t('mdblock.pasteAs.title')}</div>
        {items.map((it, i) => (
          <button
            key={it.k}
            className="paste-as-item"
            data-active={i === active || undefined}
            role="menuitem"
            onMouseEnter={() => setActive(i)}
            // 同 SlashMenu:按下不夺走编辑器选区/焦点。
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onPick(it.k)
            }}
          >
            <span className="paste-as-name">{it.label}</span>
            <span className="paste-as-hint">{it.hint}</span>
          </button>
        ))}
        <div className="paste-as-foot">
          <span>{t('mdblock.foot.select')}</span>
          <span>{t('mdblock.foot.confirm')}</span>
          <span>{t('mdblock.foot.close')}</span>
        </div>
      </OverlayAt>
    </>
  )
}

function SlashMenu({ captureCaret, query, onQuery, left, top, anchorTop, hideKeys, ctx, unified, editorFocused, editorDom, onPick, onClose }: {
  query: string; left: number; top: number; anchorTop?: number
  onQuery?: (query: string) => void
  captureCaret: () => () => boolean
  /** 本宿主暂不支持的项(见 UNIFIED_HIDDEN_SLASH):点了没反应比少一条更糟,直接不露。 */
  hideKeys?: ReadonlySet<string>
  /** 触发点的编辑上下文:这里做不成的项不列(B-18,menuContext.slashItemApplies 单源)。 */
  ctx?: EditContext
  unified?: boolean
  /** 宿主编辑器是否持焦:不持焦时一个键都不拦(L-04,同 WikiSuggest)。 */
  editorFocused?: () => boolean
  /** 宿主编辑器的根 DOM:焦点一直留在编辑器里,读屏靠它上面的 aria-activedescendant 知道高亮的是哪一项(P-10)。 */
  editorDom?: () => HTMLElement | null
  onPick: (it: SlashItem) => void; onClose: (deferredKey?: KeyboardEvent) => void
}) {
  const { t, locale } = useI18n()
  const { lookup, pending } = useNameDictionary(locale === 'zh')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [categoryChoice, setCategoryChoice] = useState<{ query: string; category: SlashTab } | null>(null)
  const menuId = `amx-slash-${useId().replace(/[^\w-]/g, '')}`
  const editorDomRef = useRef(editorDom)
  editorDomRef.current = editorDom
  const all = useAllSlashItems({ unified })
  // 多词条目名交给 slashSuggestPlugin:`/blue background` 打空格时菜单不关(见 setSpacedSlashLabels)
  // 多词名 = 带空格的条目名 + 关键词里带连字符的(`blue-background` → `blue background`:中文界面下英文也能带空格搜)
  useEffect(() => {
    setSpacedSlashLabels(all.flatMap((it) => [
      ...(/\s/.test(it.label) ? [it.label.toLowerCase()] : []),
      ...it.kw.split(/\s+/).filter((k) => /\w-\w/.test(k)).map((k) => k.toLowerCase().replace(/-/g, ' ')),
    ]))
  }, [all])
  const allItems = useMemo(
    () => all.filter((it) => it.category === 'plugin' || (!hideKeys?.has(it.key) && (!ctx || slashItemApplies(it.key, ctx)))),
    [all, hideKeys, ctx],
  )

  const q = query.trim().toLowerCase()
  const category = categoryChoice?.query === q ? categoryChoice.category : 'all'
  const categoryItems = q
    ? rankSlashItems(category === 'all' ? allItems : allItems.filter((it) => slashCategory(it) === category), q, lookup)
    : browseSlashItems(allItems, category, t('mdblock.group.suggested'))
  // A plugin can reuse a built-in group name. Keep its rows together under Plugins.
  const groups = new Map<string, SlashItem[]>()
  if (!q) {
    for (const it of categoryItems) {
      const id = `${slashCategory(it)}:${it.group}`
      const rows = groups.get(id)
      if (rows) rows.push(it)
      else groups.set(id, [it])
    }
  }
  // Keyboard indices must follow the same grouped order as the rendered list.
  const items = q ? categoryItems : [...groups.values()].flat()
  const chooseCategory = (next: SlashTab): void => {
    setCategoryChoice({ query: q, category: next })
    setActiveKey(null)
  }
  const tabsRef = useCapsuleSlide<HTMLDivElement>(category) // 切类别时选中底色滑过去,不是一格亮一格灭

  useLayoutEffect(() => {
    setActiveKey(null)
    setCategoryChoice(null)
  }, [query])

  // 悬停预览卡(A2):只认真鼠标悬停;键盘上下、换页、滚动、打字都收起。手机块面板 / 带搜索框的选择器不出。
  const [preview, setPreview] = useState<{ key: string; top: number; menu: DOMRect; w: number } | null>(null)
  useEffect(() => { setPreview(null) }, [query, category])
  // 卡的横向位置按悬停那一刻的菜单矩形和窗口宽算(previewX):开着卡缩窗口 / 改界面缩放后那份就旧了,窄到放不下时会压回菜单 → 收起,
  // 鼠标再移过一项按新尺寸重算(Codex 评审 12-08)。
  const previewOpen = preview !== null
  useEffect(() => {
    if (!previewOpen) return
    const close = (): void => setPreview(null)
    window.addEventListener('resize', close)
    window.addEventListener(UI_ZOOM_EVENT, close)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener(UI_ZOOM_EVENT, close)
    }
  }, [previewOpen])
  const colorTip = all.some((it) => it.key === 'bg-blue') // 整块颜色的斜杠命令在才提(A1)

  // 切类别不许挪菜单:同一个 query 内只长不缩。菜单开在光标上方时底边贴着光标,一缩顶上的类别胶囊
  // 就从鼠标底下滑走(基本 → AI 实测下移 206px)。按 query 记账(同 categoryChoice),换 query 当帧解锁。
  // 仪器:check:documentagents 的 slash-stable 组。
  const menuEl = useRef<HTMLDivElement | null>(null)
  const [heightFloor, setHeightFloor] = useState<{ query: string; height: number } | null>(null)
  const minHeight = heightFloor?.query === q ? heightFloor.height : undefined
  useLayoutEffect(() => {
    const height = menuEl.current?.offsetHeight ?? 0
    if (height > (minHeight ?? 0)) setHeightFloor({ query: q, height })
  })

  const activeIdx = items.length ? Math.max(0, items.findIndex((it) => slashRowKey(it) === activeKey)) : -1
  const setActive = (index: number): void => {
    setActiveKey(slashRowKey(items[index]))
  }
  // A pinyin hit can replace a fuzzy default or be the first result of a cold query.
  const first = items[0]
  const waitForNames = pending && activeKey === null && /[a-zü]/.test(q)
    && (!first || ![first.label, ...first.kw.split(/\s+/)].some((text) => text.toLowerCase().startsWith(q)))
  const confirmDefault = useNameConfirmation<KeyboardEvent>(
    JSON.stringify([locale, query, categoryChoice?.category, activeKey]), waitForNames,
    (event) => { if (first) onPick(first); else onClose(event) }, captureCaret,
  )

  // 读屏(P-10):焦点留在编辑器,高亮项靠编辑器根的 aria-activedescendant 指过去(菜单是 role=menu / menuitem,
  // menuitem 不支持 aria-selected,「当前项」就用 activedescendant 表达);关菜单时摘掉,别让读屏指向已卸载的节点。
  useEffect(() => {
    const dom = editorDomRef.current?.()
    if (!dom) return
    dom.setAttribute('aria-controls', `${menuId}-commands`)
    if (activeIdx >= 0) dom.setAttribute('aria-activedescendant', `${menuId}-${activeIdx}`)
    else dom.removeAttribute('aria-activedescendant')
    return () => {
      dom.removeAttribute('aria-activedescendant')
      dom.removeAttribute('aria-controls')
    }
  }, [menuId, activeIdx])

  // Keep Enter and Tab in sync with the rows committed for the latest query.
  useLayoutEffect(() => {
    const stop = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    const onKey = (e: KeyboardEvent): void => {
      // IME 组字中:一律放行给输入法(拼音选词是 Enter、候选是空格,绝不能被菜单抢走)。
      // key==='Process'/keyCode===229 覆盖 isComposing 尚未置位的首帧(AFFiNE 同款守卫)。
      if (e.isComposing || e.key === 'Process' || e.keyCode === 229) return
      if (onQuery ? !menuEl.current?.contains(document.activeElement) : editorFocused && !editorFocused()) return // 焦点在别处(标题框/聊天框):不劫持(L-04)
      const bareArrow = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey // Mod+Shift+↑↓=块重排,别吞
      if (e.key === 'Escape') {
        stop(e)
        onClose()
      } else if (bareArrow && e.key.startsWith('Arrow')) {
        setPreview(null)
        const nextCategory = moveSlashCategory(category, e.key)
        if (nextCategory !== null) { stop(e); chooseCategory(nextCategory) }
        else {
          const next = moveSlash(items.length, activeIdx, e.key)
          if (next !== null) { stop(e); setActive(next) }
        }
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        const it = items[activeIdx]
        if (it || waitForNames) {
          stop(e)
          if (activeKey === null) confirmDefault(e)
          else if (it) onPick(it)
        } else onClose() // 无匹配:不拦截,让 Enter/Tab 正常落进编辑器(换行/缩进)
      }
      // 其余(字母/空格/退格/Home…)一律放行 → 落进编辑器,slashSuggestPlugin 重算 query。
      // 空格/换行让 query 含空白 → 插件 report(null) → 菜单自动关、'/…' 留成字面文本(AFFiNE 式);
      // 例外:还有多词条目名以它开头(`/blue background`、`/标题 1`)时菜单不关(spacedSlashQueryOk)。
      // 退格删到 '/' 之前 → 无 '/' → 插件 report(null) → 关菜单(Notion 式撤销)。
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const renderItem = (it: SlashItem, i: number) => (
    <button
      key={slashRowKey(it)}
      id={`${menuId}-${i}`}
      className="slash-item"
      data-key={it.key}
      aria-label={it.label}
      data-active={i === activeIdx || undefined}
      // ↑↓ 走到可视区外的选项要跟着滚(block:'nearest' 已可见时是空操作,鼠标 hover 不会乱跳)。
      ref={i === activeIdx ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
      onMouseEnter={() => setActive(i)}
      onPointerEnter={(e) => {
        const menu = menuEl.current?.getBoundingClientRect()
        const key = slashRowKey(it)
        setPreview(!onQuery && e.pointerType === 'mouse' && menu && hasSlashPreview(key)
          ? { key, top: e.currentTarget.getBoundingClientRect().top, menu, w: PREVIEW_W * zoomOf(e.currentTarget) } : null)
      }}
      // onMouseDown+preventDefault:选项按下时不夺走编辑器焦点(否则 consume/transform 前编辑器已 blur),同 WikiSuggest。
      onMouseDown={(e) => { e.preventDefault(); onPick(it) }}
      role="menuitem"
    >
      <span className="slash-icon" aria-hidden>
        {it.icon}
      </span>
      <span className="slash-label">{it.label}</span>
      <span className="slash-hint">{it.hint}</span>
    </button>
  )

  const previewItem = preview ? items.find((x) => slashRowKey(x) === preview.key) : undefined
  // 卡片宽 264(CSS px,乘上 body zoom 才是视口宽):右边放得下放右边,放不下翻到菜单左边;两边都放不下就不出(Notion 同此)——
  // 原来夹到 x=8,窄窗口里整张盖在菜单上(12-08 Windows 小窗录屏)。
  const previewX = !preview ? null
    : preview.menu.right + 8 + preview.w <= window.innerWidth - 8 ? preview.menu.right + 8
      : preview.menu.left - 8 - preview.w >= 8 ? preview.menu.left - 8 - preview.w
        : null
  let rowIndex = 0

  return (
    <>
      <div className="slash-backdrop" onMouseDown={() => onClose()} />
      {/* 按下菜单空白/分组标签/滚动条不夺编辑器焦点:失焦即关(L-04)后,不拦这一下菜单会自己关掉。 */}
      <OverlayAt id={menuId} className={`slash-menu${onQuery ? ' slash-menu--picker' : ''}`} x={left} y={top} anchorTop={anchorTop} style={{ minHeight }}
        onPointerLeave={() => setPreview(null)}
        innerRef={(el) => { menuEl.current = el }} onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault() }}>
        {onQuery && <input className="slash-query" autoFocus value={query} onChange={(e) => onQuery(e.target.value)} aria-label={t('mdblock.picker.query')} placeholder={t('mdblock.picker.query')} />}
        <div className="slash-category-tabs cap-tabs" role="tablist" aria-label={t('mdblock.category.label')} ref={tabsRef}>
          {SLASH_TABS.map((tab) => (
            <button key={tab} type="button" id={`${menuId}-tab-${tab}`} className="slash-category-tab"
              role="tab" data-category={tab} aria-selected={category === tab} aria-controls={`${menuId}-panel`}
              tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => chooseCategory(tab)}>
              {t(`mdblock.category.${tab}`)}
            </button>
          ))}
        </div>
        <div className="slash-list" data-query={q} id={`${menuId}-panel`} role="tabpanel" data-category={category} aria-labelledby={`${menuId}-tab-${category}`}>
        {items.length === 0 && <div className="slash-empty">{t(q ? 'mdblock.menu.noMatch' : 'mdblock.category.empty')}</div>}
        <div className="slash-scroll" id={`${menuId}-commands`} role="menu" aria-labelledby={`${menuId}-tab-${category}`} onScroll={() => setPreview(null)}>
          {groups.size <= 1
            ? items.map(renderItem)
            : [...groups].map(([id, rows]) => (
                <div key={id} className="slash-group">
                  <div className="slash-group-label">{rows[0].group}</div>
                  {rows.map((it) => renderItem(it, rowIndex++))}
                </div>
              ))}
        </div>
        </div>
        <div className="slash-foot">
            <span>{t('mdblock.foot.category')}</span>
            {items.length > 0 && <span>{t('mdblock.foot.select')}</span>}
            {items.length > 0 && <span>{t('mdblock.foot.insert')}</span>}
            <span>{t('mdblock.foot.close')}</span>
        </div>
      </OverlayAt>
      {previewItem && preview && previewX !== null && (
        // 横向位置见上面的 previewX;纵向由 OverlayAt 夹进视口。不吃指针,不挡菜单。
        <OverlayAt className="slash-preview" aria-hidden y={preview.top - 6} x={previewX}>
          <SlashPreviewBody item={previewItem} t={t} colorTip={colorTip} />
        </OverlayAt>
      )}
    </>
  )
}

const PREVIEW_W = 264

/** 「链接数据库」选择器(slash 唤起):列出 vault 全部 .db,可打字过滤;
 *  选中插入 ![[..]] 嵌入 —— 唯一裸名即最短,重名给全 vault 相对路径(resolveAttachment 根回退可解析)。 */
export function DbLinkPicker({ onPick, onClose }: { onPick: (inner: string) => void; onClose: () => void }) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [directory, setDirectory] = useState(false)
  const databaseCore = useDatabaseCore(s => s.context)
  // 响应式订阅(getState 快照在 files 异步补齐前打开会一直空列表)+ 挂载强制刷一次结构兜底。
  const files = usePageStore((s) => s.files)
  useEffect(() => {
    void usePageStore.getState().refreshStructure()
  }, [])
  const all = files.filter((f) => /\.db$/i.test(f))
  const baseOf = (p: string): string => p.replace(/\\/g, '/').split('/').pop() ?? p
  const dupes = new Map<string, number>()
  for (const f of all) {
    const k = baseOf(f).toLowerCase()
    dupes.set(k, (dupes.get(k) ?? 0) + 1)
  }
  const q = query.trim().toLowerCase()
  const items = q
    ? all
        .map((f) => {
          const s = fuzzyScore(q, baseOf(f))
          return { f, s: s !== null ? s + 1000 : fuzzyScore(q, f) }
        })
        .filter((x): x is { f: string; s: number } => x.s !== null)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.f)
    : all
  const inner = (f: string): string =>
    (dupes.get(baseOf(f).toLowerCase()) ?? 0) > 1 ? f.replace(/\\/g, '/') : baseOf(f)

  useEffect(() => {
    setActive(0)
  }, [query])

  useEffect(() => {
    if (directory) return
    const stop = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        stop(e)
        onClose()
      } else if (e.key === 'ArrowDown') {
        stop(e)
        setActive((a) => Math.min(a + 1, items.length - 1))
      } else if (e.key === 'ArrowUp') {
        stop(e)
        setActive((a) => Math.max(a - 1, 0))
      } else if (e.key === 'Enter') {
        stop(e)
        const f = items[active]
        if (f) onPick(inner(f))
        else onClose()
      } else if (e.key === 'Backspace') {
        stop(e)
        setQuery((s) => s.slice(0, -1))
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        stop(e)
        setQuery((s) => s + e.key)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [items, active, onPick, onClose, directory])

  if (directory) return <DatabaseDirectory note close={onClose}
    choose={(path, _, selector) => onPick(inner(path) + '|' + selector)}/>

  return (
    <>
      <div className="slash-backdrop" onMouseDown={onClose} />
      <div className="slash-menu" role="menu">
        {query && <div className="slash-query">{query}</div>}
        {databaseCore && <button className="slash-item" role="menuitem" onClick={() => setDirectory(true)}>
          <span className="slash-icon"><DatabaseTableViewIcon /></span>{t('mdblock.linkView')}
        </button>}
        {all.length === 0 && <div className="slash-empty">{t('mdblock.menu.noDatabase')}</div>}
        {all.length > 0 && items.length === 0 && <div className="slash-empty">{t('mdblock.menu.noMatch')}</div>}
        <div className="slash-scroll">
          {items.map((f, i) => (
            <button
              key={f}
              className="slash-item"
              data-active={i === active || undefined}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(inner(f))}
              role="menuitem"
            >
              <span className="slash-icon" aria-hidden><DatabaseTableViewIcon /></span>
              <span className="slash-label">{baseOf(f).replace(/\.db$/i, '')}</span>
              <span className="slash-hint">{f.replace(/\\/g, '/').split('/').slice(0, -1).join('/') || '/'}</span>
            </button>
          ))}
        </div>
        {items.length > 0 && (
          <div className="slash-foot">
            <span>{t('mdblock.foot.select')}</span>
            <span>{t('mdblock.foot.embed')}</span>
            <span>{t('mdblock.foot.close')}</span>
          </div>
        )}
      </div>
    </>
  )
}

registerBlockType({ id: 'markdown', fileExtensions: ['.md'], Editor: MarkdownBlock })
