import { useAgentVisibility } from '../../tangu/agentVisibility'
import { useModelPickerPreferences } from '../../modelPickerPreferences'
import { chatModeIcon, isPluginModeId } from '../chatModes'
import { openSpecial } from '../SpecialViews'
import { useModeContinue } from './ModeContinue'
import { useModeRender } from './useModeRender'
import { MakeRow, MakeTiles, useComposerMake } from './MakeRow'
import { say as sayVideo } from './VideoCards'
import type { ComposerMake } from '../../../../../tangu-agent/src/contracts/composerMake'
import { replyText } from './replyText'
/**
 * Composer2 —— 输入区「完全重写」为编辑式新视觉(悬浮圆角卡 + 圆形发送 + 下方药丸 chips),
 * 逻辑与旧 MessageInput 等价、零功能损失:slash 命令 / @ 提及 / 附件(选/粘/拖)/ 云沙箱工作区文件 /
 * /skill chip / 引用 / 模型·Agent·引擎·思考·loop·计划·群聊 / 上下文占比·压缩 / 发送·停止。
 * props 与旧 MessageInput 完全一致 → ChatView 直接换组件即可。
 */
import React, { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowUp, Square, Mic, X, ClipboardList, Check, ChevronDown, ChevronRight, Users, Sparkles,
  Hand, ShieldCheck, ShieldAlert, Settings2, SlidersHorizontal, Lightbulb, CircleHelp, MessageCircle, Bot, Loader2, Clock, Zap, AudioLines, CircleAlert, CornerDownRight, Split, BookOpen, type LucideIcon } from 'lucide-react'
import { abortRun } from '../../services/agentRunService'
import { bindVoiceStart } from '../../services/voiceStart'
import { useChildChat } from '../../stores/childChatStore'
import { joinVoiceText, useVoiceInput } from '../../hooks/useVoiceInput'
import { useResettableState } from './useResettableState'
import { CALL_TEXT_MAX, sessionCallMode, onCallEvent, openCallLayer, postCallEvent, sendTextToCall, subscribeCallPresence, useRealtimeConfig } from '../../services/realtimeCall'
import { effectiveTtsConfig } from '../../services/ttsService'
import { dictationStreamable, resolveRealtimeCall, type ChatCallParams } from '../../services/realtimeModel'
import { claimComposerPrefill, subscribeComposerPrefill } from '../../amadeus/plugins/tanguSeam'
import { VoiceRecordingBar } from './VoiceRecordingBar'

// context 视图已知注入段 key(与引擎 agentLoop ctxMark 调用一一对应);未知 key 显示原样
import type { AgentConfig, Attachment, CtxInfo, DefaultModelSlot, MessageRecord, ModelInfo, ModelsResponse, NormalAgentDef, SkillInfo } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { isMacPlatform, nativeHaptic, nativeSheetPresenter, openNativeSheetMenu, useEdgeNudge, useNativeChromeInstalled, useWorkspace, type SheetMenuItem, type SheetMenuSection } from '@lcl/engine'
import { ContextMenu, type CtxMenu } from '../../components/RightPanel'
import { ModelPill, contextRingWindow, modelSlashRows, useModelLockText, type ModelPillGroup } from '../../components/ModelPill'
import { UltraConfirmDialog, ultraConfirmSkipped } from './UltraConfirmDialog'
import { registerMessages, useI18n } from '../../i18n'
import { displaySessionTitle } from '../../sessionTitle'
import { groupModelsByProvider } from '../../components/ModelGroupList'
import { GroupChatSetup } from '../../components/GroupChatSetup'
import { track } from '../../achievements/store'
import { usePageStore } from '../../amadeus/store/pageStore'
import { ensureAmadeusReady } from '../../amadeusPlugins'
import { noteRefInsert } from '../../components/wikiChat'
import { refToText, type ChatRef } from '../../components/chatDragRef'
import { useApp } from '../../stores/appStore'
import { sessionRow } from './sessionTree'
import { ApprovalRulesModal } from '../../components/ApprovalRulesModal'
import { THINKING_LEVELS } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { thinkingChoices, thinkingFromTyped, thinkingLabel, useExtraLevels } from '../../components/thinkingLabel'
import { AttachmentTile, isLeaving, tileKey } from '../../components/AttachmentTile'
import { useUploads } from '../../services/uploads'
import { imageMimeForFile } from '../../services/fileKinds'
import { addDraftFile, isInWorkspace, previewOf, release, removeDraftFile, uploadIdOf } from './composerUploads'
import { commandsFor } from '../../commandCatalog'
import { getCustomCommands, expandCustomCommand, getModelQuota, listAllMessages, type CustomCommandInfo } from '../../services/backendService'
import { ComposerMenuSurface, ComposerMenuHeader, useComposerLayout } from '../../components/ComposerMenuSurface'
import { useCapsuleDroplet, useVoiceBarFlow } from './useCapsuleDroplet'
import { AddContentMenu, type AddContentReference } from './AddContentMenu'
import { NormalModeItem, normalModeItems } from './NormalModeItem'
import { ApprovalModeItem } from './ApprovalModeItem'
import { APPROVALS, approvalItemsOf, effectiveApproval, type ApprovalMode } from './approvalModes'
import { mainReferenceKey } from './mainReference'
import { ChatBoxSurface, ChatBoxInput, ChatBoxToolbar, ChatBoxSubmit } from '@lcl/components'
import { disarmTip, tipProps } from '../../hoverTip'
import { RefChipView } from './RefChipView'
import { catOf, moveRefCat, pickerMatches, refCats, type RefCand, type RefCat } from './refPicker'
import { expandRuns, findRuns, freeRunName, inlineRun, plainRuns, runTouching, trimDraftEnd } from './inlineRefs'
import { InlineRefMirror } from './InlineRefMirror'
import { isCaretOnEdgeLine } from './textareaLayout'
import { findTokens, tokenTouching } from './composerTokens'
import { APPREF_EVENT, APPREF_TARGET_ATTR, ensureAppRefCommand, type AppRefDelivery } from './appRefCommand'
import { MENTION_AGENT_EVENT, MENTION_TARGET_ATTR } from './mentionAgent'
import { appRefToken, type AppRef, type AppRefList } from '../../../../shared/appRefs'
import { AppRefIcon } from '../../components/appRefs'
import { useCapsuleSlide } from '../../components/capsuleTabs'
import { PASTE_TILE_MIN, composePastes, composeQuotes, noteOf } from './quotes'
import { creationTools } from '../../components/InlineFiles'
import { ElementTile, PasteTile, QuotePreview, QuoteTile } from './QuoteTile'
import { ELEMENT_EVENT, ELEMENT_TARGET_ATTR, composeElements, elementImages, formatElementBlock, markComposerUsed, type ElementPick } from './elementPick'
import { NEW_CHAT_DRAFT, awaitSession, bindDraftRecall, clearDraft, moveDraft, moveDraftSend, panelDraftKey, sendReplyOnce, setDraftField, useComposerDrafts, useDraftField, useDraftSending } from './composerDrafts'
import { pinWithScope, prunePinsForScope } from './useScopedSkills'
import { dropSend, fadeOutDraft, noteSend } from './sendFlight'
import { announceSend } from './freshLayout'
import { ContextUsagePop } from './ContextUsagePop'
import { isDirectModelId } from '../chatModelCatalog'
import { usePromptSuggest } from './promptSuggest'
import './composer2.css'
import { focusTarget, homeTarget, targetForSession, targetKeyOf, useComposerRef } from '../../services/engine/targets'
import { agentName, agentNames } from '../../agentName'
import '../../tangu/messages' // Tangu 自己的文案片段(核心插件化 2c)

registerMessages({
  'input.fileref.noteApps': { zh: '引用窗口 / 应用 / 笔记 / 文件 / 会话', en: 'Reference a window / app / note / file / session' },
  'input.refcat.label': { zh: '引用分类', en: 'Reference categories' },
  'input.refcat.all': { zh: '全部', en: 'All' },
  'input.refcat.window': { zh: '窗口', en: 'Windows' },
  'input.refcat.app': { zh: '应用', en: 'Apps' },
  'input.refcat.note': { zh: '笔记', en: 'Notes' },
  'input.refcat.file': { zh: '文件', en: 'Files' },
  'input.refcat.session': { zh: '会话', en: 'Sessions' },
  'input.ref.windowOf': { zh: '{app} 的窗口', en: '{app} window' },
  'input.ref.appRunning': { zh: '应用 · 正在运行', en: 'App · Running' },
  'input.ref.appIdle': { zh: '应用 · 没在运行', en: 'App · Not running' },
  'input.ref.shiftInline': { zh: '按住 Shift 点击：插到光标处', en: 'Shift-click to insert at the cursor' },
  'livecall.start': { zh: '语音通话', en: 'Voice call' },
  'livecall.return': { zh: '回到通话', en: 'Back to the call' },
  'livecall.localOnly': { zh: '语音通话只能在本机的会话里用', en: 'Voice calls only work in sessions on this computer' },
  'livecall.cloudOnly': { zh: '这个会话在你的电脑上，语音通话暂时只能在云端的会话里用', en: 'This session lives on your computer. For now, voice calls only work in cloud sessions' },
  'livecall.typeHint': { zh: '通话中：打的字会直接送进电话', en: 'In a call: typed messages go straight into the call' },
  'livecall.textFallback': { zh: '通话没接上，这条改发给 Tangu 了', en: 'The call did not pick this up, so it was sent to Tangu instead' },
  // 运行中发送键的右键 / 长按菜单(方案「会话互通升级」11-08 P2-C):插话 = 并进这一轮;另起话题 = 手头的挪进子会话,这里答这句
  'input.sendMenu.steer': { zh: '插话', en: 'Steer' },
  'input.sendMenu.steerDesc': { zh: '并进手头的活，它会先答你再接着做', en: 'Folded into the current task; it answers you, then carries on' },
  'input.sendMenu.newTopic': { zh: '另起话题', en: 'New topic' },
  'input.sendMenu.newTopicDesc': { zh: '手头的挪到子会话接着做，这里答这句', en: 'The current task moves to a new session; this message is answered here' },
})
registerMessages({
  'input.modeSheetTitle': { zh: '模式', en: 'Mode' },
  'input.hubSheetTitle': { zh: '模型与模式', en: 'Model and mode' },
  'input.agentSwitch.section': { zh: '切换 Agent', en: 'Switch agent' },
  'input.mention.projectNote': { zh: '派往项目 · 在该项目新建会话开工', en: 'Dispatch to project · starts a new session there' },
  // Chat / Work 是会话事实;可见切换统一放在侧栏胶囊。
  'input.normalWork': { zh: '任务', en: 'Task' },
  'input.teamMode': { zh: '团队', en: 'Team' },
  'input.mode.newChat': { zh: '另开', en: 'New chat' },
  'input.quick.label': { zh: '快捷动作', en: 'Quick actions' },
  'input.quick.more': { zh: '更多快捷动作', en: 'More quick actions' },
  'input.mode.unavailable': { zh: '插件模式（不可用）', en: 'Plugin mode (unavailable)' },
  'input.mode.updated': { zh: '模式已更新 · 另开', en: 'Mode updated · New chat' },
  'input.mode.locked': { zh: '这里只用「{name}」模式', en: 'Only {name} mode is used here' },
  'input.pillPlan': { zh: '计划', en: 'Plan' },
  'input.presetChat': { zh: 'Chat', en: 'Chat' }, // 产品词,中英同形(与侧栏胶囊 sidebar.mode.* 同一套)
  'input.presetWork': { zh: 'Work', en: 'Work' },
  'input.presetLocked': { zh: '模式在创建会话时确定；换模式请新建会话', en: 'Mode is fixed when the session is created; start a new session to change it' },
  'input.backgroundAgentsUnavailable': {
    zh: '查看后台 Agent 需要连接本地引擎，并至少开启记忆补记、会话摘要、自动起标题或 Muse 中的一项。',
    en: 'To view background agents, connect to a local engine with memory fill-in, session summaries, automatic titles or Muse enabled.',
  },
  // 团队成员子聊天:审批档读写的都是团队会话,选了对全队生效。
  'input.approvalSection.team': { zh: '团队审批档 · 改动对全队生效', en: 'Approval mode for the whole team' },
  // 团队模式下没有计划模式(成员不吃它,10-05 用户定):那一项置灰,原因直接写在项上 —— 触屏没有悬停说明。
  'input.planModeTeamOff': { zh: '团队模式下不可用', en: 'Not available in team mode' },
  'input.noChildSessions': { zh: '不开子会话', en: 'No child sessions' },
  'input.noChildSessionsHint': { zh: '开着时这个对话里的 Agent 不能开子会话或派子代理，只在这里串行做', en: 'When on, the Agent in this chat can’t start child sessions or sub-agents; it works here, one step at a time' },
  // /export 导出的 markdown 里,用户那一侧消息的小标题(助手侧固定是品牌名 Tangu,不翻译)。
  'composer2.exportRoleUser': { zh: '我', en: 'Me' },
  // 「跳过了哪些文件」提示里的列表分隔符 —— 中文用顿号,英文用逗号+空格。
  'composer2.listSep': { zh: '、', en: ', ' },
})

// 等待期间输入框占位轮播的 Forsion 使用小贴士。每条都对过源码(09-16 核验 workflow);只收桌面与 Web 都成立的,
// 仅桌面有的(设置里导入技能 / 另存 Space / 智能体页)不进。新增一条 = 这里加 key + 下面补 zh/en。
const WAIT_TIP_MS = 8000
const NO_QUOTES: string[] = []
const STEER_TIP = 'input.tip.steer' // 外部引擎(ACP)不接 steer,那种会话里不显示
const WAIT_TIP_KEYS = [
  STEER_TIP, 'input.tip.switchChat', 'input.tip.quote', 'input.tip.dropFiles', 'input.tip.wikiRef', 'input.tip.dragSession',
  'input.tip.branch', 'input.tip.newTab', 'input.tip.palette', 'input.tip.quickFind', 'input.tip.findInChat', 'input.tip.toc',
]
// 触屏端(Android 壳复用本组件)只留与键盘 / 悬停 / 拖拽 / 侧栏无关的
const TOUCH_TIP_KEYS = [STEER_TIP, 'input.tip.wikiRef']
registerMessages({
  'input.quote.group': { zh: '引用', en: 'Quotes' },
  'input.tip': { zh: '小贴士：{tip}', en: 'Tip: {tip}' },
  'input.placeholderCompact': { zh: '输入消息…', en: 'Message…' },
  'input.runningPlaceholder': { zh: '运行中，可继续输入…', en: 'Working… You can keep typing' },
  'input.creationLimit': { zh: '图片过多或过大，请移除部分图片再发送', en: 'Remove some images to stay within the attachment limit' },
  'input.steer.queuedHint': { zh: '排队项在本轮结束后依次执行 · ↑ 取回编辑', en: 'Queued items run in order after this turn · ↑ to recall' },
  'input.tip.steer': { zh: '运行中也能继续发消息，会在下一步交给 Agent', en: 'You can send while it runs: the agent reads it at the next step' },
  'input.tip.switchChat': { zh: '可以先切去别的会话，运行不会中断，侧栏圆点标出运行中', en: 'Switch chats meanwhile; this run keeps going, marked by a sidebar dot' },
  'input.tip.quote': { zh: '划选回复里的文字，点「引用」即可带进下一条消息，可以连着引用好几段', en: 'Select text in a reply and click Quote to cite it in your next message. You can quote several passages' },
  'input.tip.dropFiles': { zh: '文件可拖到聊天区任意位置，截图可直接粘贴进输入框', en: 'Drop files anywhere in the chat, or paste a screenshot into the box' },
  'input.tip.wikiRef': { zh: '输入 [[ 可引用历史会话，本机项目里还能引用笔记和文件', en: 'Type [[ to reference past chats, or notes and files in local projects' },
  'input.tip.dragSession': { zh: '把侧栏的会话拖进对话区，即可挂为引用随消息发送', en: 'Drag a chat from the sidebar into the conversation to cite it' },
  'input.tip.branch': { zh: '悬停已完成的回复，点分支图标即可从此处开出新会话', en: 'Hover a finished reply and click the branch icon to fork a new chat' },
  'input.tip.newTab': { zh: '⌘/Ctrl 点击侧栏里的会话，会在新标签页打开', en: '⌘/Ctrl-click a session in the sidebar to open it in a new tab' },
  'input.tip.palette': { zh: '按 ⌘/Ctrl+K 打开命令面板，搜索并执行命令', en: 'Press ⌘/Ctrl+K to open the command palette and run commands' },
  'input.tip.quickFind': { zh: '⌘/Ctrl+P 快速查找，按名称跳到会话', en: '⌘/Ctrl+P opens quick find: jump to a session by name' },
  'input.tip.findInChat': { zh: '⌘/Ctrl+F 在当前对话里查找文字', en: 'Press ⌘/Ctrl+F to find text in the current conversation' },
  'input.tip.toc': { zh: '悬停对话左侧的短横线展开目录，点击即可跳回任意一轮提问', en: "Hover the bars on the chat's left edge, then click to jump to a turn" },
})

interface SlashItem { cmd: string; desc: string; run: () => void; badge?: string }
type OpenMenu = 'add' | 'mode' | 'model' | 'ctx' | null

const MAX_ATTACH_BYTES = 5 * 1024 * 1024
const MAX_INPUT_CHARS = 150_000
const MAX_WS_BYTES = 25 * 1024 * 1024

/**
 * 输入框上方「已选择」引用条的一条。
 *
 * token = 发送时原样拼回正文的那段文本 —— 与 [[ 选择器 / 拖拽引用**完全同一套契约**
 * (`[[绝对路径|名字]]` / `[[session:id|标题]]` / 本机路径),所以引擎、消息气泡、read_session
 * 这些下游一个字都不用改:变的只是「引用长什么样」,不是「引用是什么」。
 */
export interface RefChip {
  /** 去重键 + 发送时拼回的文本(不带尾空格)。 */
  token: string
  /** 芯片上显示的名字。 */
  name: string
  kind: 'note' | 'file' | 'folder' | 'session' | 'view' | 'app' | 'window'
  /** 应用 / 窗口引用(`[[app://…]]` / `[[window://…]]`)带上它,芯片据此画真图标;侧边拼接那条 `<forsion-app>` 没有。 */
  appRef?: AppRef
  /** 从 `[[` 菜单选进来的:它同时以一段行内引用出现在句子里,句子里那段被删光了这条也就不算了(见 inlineRefs.ts)。 */
  inline?: true
  /** 这条引用在句子里的段名(第一次写进句子时定下,之后不变;见 inlineRefs.ts)。没写进过句子的没有。 */
  run?: string
}

const chipBaseName = (p: string): string => p.split(/[\\/]/).pop() || p
/** OS 文件的落区选择器 —— 必须与 ChatView 根节点的类名一致(改一处即断,故有 filesdrop 测试盯着)。 */
export const DROP_ZONE_SEL = '.t2-chat-view'

/**
 * 把 OS 文件的拖放落区从输入框卡片提到**整个聊天区**(用户实报:满屏都在提示可落,只有输入框接得住)。
 * 落区不是本组件渲染的节点 → 只能上原生监听;ChatPreview / 移动端没有 .t2-chat-view 祖先则退回卡片本身。
 * 只吃 'Files';应用内引用拖拽(REF_MIME/PATHS_MIME)仍归 ChatView 的 refdrop,两条路不打架。
 */
export function bindFilesDropZone(
  card: HTMLElement,
  onFiles: (files: FileList) => void,
  setCardDragOver: (on: boolean) => void,
): () => void {
  const zone = (card.closest(DROP_ZONE_SEL) as HTMLElement | null) ?? card
  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  // 卡片自己当落区时沿用 .dragover 亮边;整片聊天区改用属性驱动的淡染(class 归 ChatView 管,别抢)。
  const mark = (on: boolean): void => {
    if (zone === card) setCardDragOver(on)
    else zone.toggleAttribute('data-filedrop', on)
  }
  const over = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault() // 认领这次拖放:fileDropGuard 看 defaultPrevented 才不去兜底吞掉
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    mark(true)
  }
  const leave = (e: DragEvent): void => { if (!zone.contains(e.relatedTarget as Node)) mark(false) }
  const drop = (e: DragEvent): void => {
    if (!hasFiles(e)) return
    e.preventDefault()
    mark(false)
    if (e.dataTransfer?.files?.length) onFiles(e.dataTransfer.files)
  }
  // 窗口级收尾:拖拽在别处结束时 dragleave / drop 到不了落区(内层先 stopPropagation 了 drop、
  // 松在窗口外、切走了窗口),提示会一直亮着。drop 走捕获,先于任何内层处理。
  const win = zone.ownerDocument?.defaultView
  const clear = (): void => mark(false)
  zone.addEventListener('dragover', over)
  zone.addEventListener('dragleave', leave)
  zone.addEventListener('drop', drop)
  win?.addEventListener('dragend', clear)
  win?.addEventListener('drop', clear, true)
  win?.addEventListener('blur', clear)
  return () => {
    zone.removeEventListener('dragover', over)
    zone.removeEventListener('dragleave', leave)
    zone.removeEventListener('drop', drop)
    win?.removeEventListener('dragend', clear)
    win?.removeEventListener('drop', clear, true)
    win?.removeEventListener('blur', clear)
    mark(false)
  }
}

/** 本机/工作区路径 → 芯片(含空格的路径发送时要加引号,与 refToText 的 file 分支一致)。 */
export const fileChip = (path: string): RefChip => ({
  token: /\s/.test(path) ? `"${path}"` : path,
  name: chipBaseName(path),
  kind: 'file',
})

/** 拖进来的 OS 文件分两路:放得进附件的图片(与粘贴一致)+ 其余。图片若只给路径芯片,模型只拿到一串路径,
 *  edit_image 只认附件 → 改图 / 合成必失败(2026-10-19 反馈:把脸合成到裙子上连失败 5 次)。 */
export const splitDroppedFiles = <F extends { type: string; size: number; name?: string }>(files: F[]): { images: F[]; rest: F[] } => {
  const images = files.filter((f) => imageMimeForFile(f) && f.size <= MAX_ATTACH_BYTES)
  return { images, rest: files.filter((f) => !images.includes(f)) }
}

export const folderChip = (path: string): RefChip => ({
  token: /\s/.test(path) ? `"${path}"` : path,
  name: chipBaseName(path),
  kind: 'folder',
})

/** 没有文件身份的功能 View 仍把稳定 type + 人类标题显式交给模型；不用 [[...]]，避免被气泡当笔记链接。 */
export const viewChip = (type: string, title: string): RefChip => {
  const attr = (value: string): string => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return { token: `<forsion-view type="${attr(type)}" title="${attr(title)}" />`, name: title, kind: 'view' }
}

/** 侧边拼接面板贴着的那扇 App 窗口。电脑操作插件教模型:消息以它开头 = 用户在这个 App 里,默认就操作它
 *  (find_roots({pid}) 起步)。属性顺序与名字是那段提示词的契约,改了要同步 tangu-computer-use 的 promptSection。 */
export const appChip = (w: { app: string; bundleId?: string; pid: number; windowId: number; title: string }): RefChip => {
  const attr = (value: string): string => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, ' ')
  return {
    token: `<forsion-app app="${attr(w.app)}" bundleId="${attr(w.bundleId || '')}" pid="${w.pid}" windowId="${w.windowId}" title="${attr(w.title)}" />`,
    name: w.app,
    kind: 'app',
  }
}

/** 电脑上的应用 / 打开的窗口 → 芯片(token 是一条双链,契约见 shared/appRefs.ts)。 */
export const appRefChipOf = (ref: AppRef): RefChip => ({ token: appRefToken(ref), name: ref.name, kind: ref.kind, appRef: ref })

/** 这条引用能不能写进句子里:View 和侧边拼接那条是给模型看的标签,放进句子里气泡只能显示成原文,不让。 */
export const canInline = (chip: RefChip): boolean => chip.kind !== 'view' && (chip.kind !== 'app' || !!chip.appRef)

/** 句子里的段归谁:段名 → 那条引用。段名是引用第一次写进句子时定下的(同名的引用段名不同),
 *  所以主区换页、别的引用增删都不会把句子里已有的一段改指到别的东西。没写进过句子的引用不在这张表里。 */
export function runChipOwners(refChips: RefChip[]): Map<string, RefChip> {
  const byRun = new Map<string, RefChip>()
  for (const c of refChips) if (c.run && !byRun.has(c.run)) byRun.set(c.run, c)
  return byRun
}

/** 句子里的那一段发出去写成什么。文件写成 `[[绝对路径|名字]]`,气泡里才画得成一枚可点的引用
 *  (消息开头那一行仍是裸路径,契约不变);cwd 只在本机会话里给,云端会话的相对路径保持原样。 */
export function inlineTokenOf(chip: RefChip, cwd?: string): string {
  if (chip.kind !== 'file') return chip.token
  const path = chip.token.replace(/^"(.*)"$/, '$1')
  const abs = /^(~?\/|[A-Za-z]:[\\/])/.test(path) ? path : cwd ? `${cwd.replace(/[\\/]+$/, '')}/${path}` : ''
  return abs && !/[[\]|#\n]/.test(abs) ? `[[${abs}|${chip.name.replace(/[[\]|]+/g, ' ')}]]` : chip.token
}

/** 一条结构化引用 → 芯片。token 由 refToText 生成 = **与行内插入完全同一段文本**,
 *  发送时原样拼回,故引擎/气泡/read_session 收到的东西一个字节都没变。 */
export function refChipOf(ref: ChatRef, vaultRoot: string): RefChip {
  if (ref.kind === 'app' || ref.kind === 'window') return appRefChipOf(ref)
  const token = refToText(ref, vaultRoot).trim()
  if (ref.kind === 'session') return { token, name: ref.title || 'Chat', kind: 'session' }
  if (ref.kind === 'note') return { token, name: chipBaseName(ref.path), kind: 'note' }
  return fileChip(ref.path)
}

/** 历史召回的纯索引算术:hist=旧→新,pos 0=草稿、1..N=第 N 条最近发送。
 *  older=true(↑)由新到旧、false(↓)回到草稿。越界返回 null(不动)。 */
export function pickRecall(hist: string[], pos: number, older: boolean, stash: string): { pos: number; val: string } | null {
  if (older) {
    if (pos >= hist.length) return null
    const next = pos + 1
    return { pos: next, val: hist[hist.length - next] }
  }
  if (pos === 0) return null
  const next = pos - 1
  return { pos: next, val: next === 0 ? stash : hist[hist.length - next] }
}

export { fmtTokens } from './ContextUsagePop'


/** 发出的正文:引用 token 行 + 引文 + 正文(上下文在前)。例外:/refine 必须留在最前 —— 引擎只认开头的 /refine
 *  (isRefineInvocation);开着「自动引用当前笔记」时几乎每条都带引用行,前置会让 /refine 静默失效。 */
export function composeOutgoing(refs: string, quoted: string, text: string): string {
  // 前缀归一成小写:引擎检测大小写敏感,/Refine 会静默不触发(TUI 同口径)
  if (/^\/refine(\s|$)/i.test(text)) text = '/refine' + text.slice('/refine'.length)
  if (/^\/refine(\s|$)/.test(text) && (refs || quoted)) return `${text}\n\n${refs}${quoted}`.trimEnd()
  return refs + quoted + text
}

/**
 * 输入框 autosize 的目标 style.height。**scrollHeight ≤ 0 = 元素当前没被布局**
 * (挂载时机处于 dockview 用 display:none 藏起的非激活面板 / 首启引导期隐藏的外壳里)——
 * 此时**绝不能写成 `0px`**(会把输入区压没、且 autoGrow 只在 draft 变化才重算 → 不自愈,
 * 直到 reload/切走再回来重挂才好)。量不到就留 `auto`(配合 `rows=1` + CSS `min-height` 保底一行)。
 */
export function composerAutoHeight(scrollHeight: number, maxPx = 200): string {
  return scrollHeight > 0 ? `${Math.min(scrollHeight, maxPx)}px` : 'auto'
}

/**
 * 光标处的 slash 命令词:**行首或空白之后**的那个 `/…`(到光标为止),否则 null。
 * 菜单不再只认「草稿以 / 开头」,正文中途也能唤出 —— 但边界规则得跟 @ 提及一致,
 * 否则 `http://`、`src/foo`、除法算式里的斜杠全都会弹菜单。
 */
export function slashTokenAt(text: string, cursor: number): { start: number; token: string } | null {
  const m = /(?:^|\s)(\/\S*)$/.exec(text.slice(0, cursor))
  return m ? { start: cursor - m[1].length, token: m[1] } : null
}

export const Composer2: React.FC<{
  /** 缺省 = 跟随 appStore.activeId;`null` = 明确按新对话语义跑(主页复用时用)。 */
  activityReply?: boolean
  draftScope?: string
  panel?: { key: string; file: string; created: (id: string) => void; openMode: (mode: string) => void }
  sessionId?: string | null
  /** Chatbox 自身向上延伸的内联 header（如额度提醒）；必须留在卡内共享同一主题材质。 */
  advisory?: React.ReactNode
  /** 站在输入卡上沿的装饰：绝对定位、不占高度，自己管尺寸和层级（卡是它的定位与 @container 基准）。 */
  perch?: React.ReactNode
  /** 审批托盘(ChatView 按本会话的待批审批组装):卡外、紧贴输入卡上沿,与 steer 等待区同列。 */
  approvalTray?: React.ReactNode
  /** Agent 私聊(私聊聊天化方案 A,12-18):没有模式药丸(审批在头像资料卡里),完全放行时模型药丸左边一颗红盾牌(点了开资料卡);
   *  运行中直接发 = 插话(缺省),不出「插话 / 另起话题」;手机上输入卡收成一行,右端话筒和发送合成一颗。 */
  /** approval:这条私聊实际生效的档(ChatView 按 soloAgentSlug 那份定义算,和资料卡同一个值) */
  dm?: { name: string; approval: ApprovalMode; onShield: (anchor: HTMLElement) => void }
  /** 只给桌面首页等高意图入口开;触屏不应自动弹软键盘。 */
  autoFocus?: boolean
  disabled: boolean
  /** disabled 期间仍可打字(本机引擎启动中):只放开编辑区,草稿照存;发送、附件和各个菜单仍按 disabled 锁着。 */
  editableWhileDisabled?: boolean
  /** 不能发、只能打字期间,用户往编辑区输入了内容(每次输入都会叫)。 */
  onTypeWhileDisabled?: () => void
  disabledPlaceholder?: string
  running: boolean
  execConfig: Pick<AgentConfig, 'execMode' | 'approvalMode' | 'cwd'>
  /** 审批档是团队会话的(团队成员会话):显示值与写入由宿主换成团队会话,这里只把菜单标题改成「对全队生效」。 */
  teamApproval?: boolean
  models?: ModelInfo[] | null
  /** 全量模型目录（含生图模型）+ app 级默认槽；主模型列表仍走上面的会话可见过滤。 */
  modelsResponse?: ModelsResponse | null
  modelId?: string
  onModelChange?: (modelId: string) => void
  engines?: Array<{ id: string; name: string }>
  engineId?: string
  engineModels?: Array<{ id: string; name: string; description?: string }>
  engineModelId?: string
  onEngineModelChange?: (id: string) => void
  engineCommands?: Array<{ name: string; description: string; hint?: string }>
  thinkingLevel?: AgentConfig['thinkingLevel']
  /** 第二参 = Ultra 开关(只在本机 work 会话的入口会给;true 时档位恒为 max)。 */
  onThinkingChange?: (level: NonNullable<AgentConfig['thinkingLevel']>, ultra?: boolean) => void
  /** 会话的 Ultra 开关(对标 Codex Ultra:max + 主动并行派子代理)。 */
  ultra?: boolean
  /** 会话的 Fast 开关(对标 Codex /fast);药丸只在当前模型目录有 Fast 档时露出。 */
  fast?: boolean | 'ultra'
  onFastChange?: (fast: boolean | 'ultra') => void
  defaultModelIds?: Partial<Record<DefaultModelSlot, string>>
  onDefaultModelChange?: (slot: DefaultModelSlot, modelId: string) => void
  /** 模型菜单「上下文上限」:写本机该模型的窗口覆盖(null = 交还默认 272k)。只在本机引擎下传。 */
  onContextWindowChange?: (modelId: string, tokens: number | null) => void
  maxIterations?: number | null
  /** null = 清掉会话上限,回到 Agent 定义 / 默认(不限)。 */
  onMaxIterationsChange?: (n: number | null) => void
  /** 验证回路(/verify,host-only):收尾前引擎自动跑的命令;空=未配置。 */
  verifyCommand?: string
  onVerifyCommandChange?: (cmd: string) => void
  planMode?: boolean
  onPlanModeChange?: (on: boolean) => void
  /** 不开子会话(会话设置,缺省允许):开着时引擎从工具表里拿掉 start_session 和 delegate。会话进行中也能改。 */
  noChildSessions?: boolean
  onNoChildSessionsChange?: (on: boolean) => void
  /** 工作预设(会话事实):'chat' 轻聊天 / 缺省 work。onPresetChange 仅供空态 /chat、/work 命令;可见切换在侧栏胶囊。 */
  preset?: AgentConfig['preset']
  onPresetChange?: (p: 'chat' | 'work') => void
  voiceMode?: boolean
  onVoiceModeChange?: (on: boolean) => void
  /** 实时语音通话的接收方(画按钮与通话条;同一时刻只有一个)。缺省 = sessionId===null(主页)。ChatView 传「跟随侧栏的主区聊天」。 */
  liveOwner?: boolean
  /** 实时通话落进的会话(pinned leaf 是它自己的会话);缺省回落 activeSessionId。空 = 先建一个新会话。 */
  liveSessionKey?: string | null
  /** 没有会话时开通话:由宿主建会话并切过去(主页 = 与发第一句同一条路),返回会话 id;缺省就地 newSession。 */
  prepareLiveSession?: () => Promise<string | null>
  groupChat?: boolean
  groupAgents?: string[]
  groupTempAgents?: NormalAgentDef[]
  onAddAgent?: () => void
  onNormalWork?: () => void
  /** 对话挂在插件的视图里、模式由插件定死(mountChat 的 mode):不给换模式的入口;`renew` = 在原地另开一条同模式的。 */
  modeLock?: { renew(): void }
  onGroupChange?: (patch: Pick<AgentConfig, 'groupChat' | 'groupAgents' | 'groupTempAgents'>) => void
  skills?: SkillInfo[] | null
  /** 敲出 `/` 时调一下:调用方借机重拉技能清单(项目技能是磁盘上的,刚新建的要能出现)。 */
  onSkillsWanted?: () => void
  /** 当前项目作用域(useScopedSkills.skillPinScope):项目技能的芯片钉在它上面,变了就清掉。undefined = 还不知道,不动芯片。 */
  skillScope?: string | null
  agents?: NormalAgentDef[]
  /** 对话中切换 Agent(拍板 ⑪:入口 = 模式菜单「普通模式 ›」的二级面板,见 NormalModeItem)。给了才渲染;团队模式 / 引擎会话 / chat 预设不渲染。 */
  onAgentSwitch?: (slug: string) => void
  currentAgentSlug?: string
  /** 收件人芯片(AgentSelectStrip):工具行里模式芯片右边。宿主按「新对话 / 空会话」门控好再传,不传不画。 */
  recipientChip?: React.ReactNode
  onNewSession?: () => void
  onBranch?: () => void
  onOpenSettings?: () => void
  onExecConfigChange: (patch: Pick<AgentConfig, 'execMode' | 'approvalMode' | 'cwd'>) => void
  /** opts.newTopic:运行中按「另起话题」发(⌘/Ctrl+Enter 或发送键右键 / 长按菜单),宿主把它带进 steer 请求;没在跑时不会带。 */
  onSend: (text: string, attachments: Attachment[], workspaceFiles?: Attachment[], skillIds?: string[], mentions?: { priorityAgent?: string; mentionAgents?: string[]; mentionProjects?: Array<{ name: string; path: string }> }, opts?: { newTopic?: boolean; make?: ComposerMake; panelDraftKey?: string; onPanelCreated?: (id: string) => void }) => Promise<boolean>
  /** 私聊会话(Agent 轨道):@ 候选池换成本机项目(派遣,方案 §5.4);给了非空数组即视为私聊。 */
  mentionProjects?: Array<{ name: string; path: string }>
  onStop: () => void
  /** 输入框上方的引用卡(可多段);发送时拼成正文前的引用块,见 quotes.ts。 */
  quotes?: string[]
  /** 各段引用的回应(就地回复框写的,全文窗里可改);发送时紧跟在各自的引用块后面 */
  quoteNotes?: Record<string, string>
  onQuoteNote?: (quote: string, note: string) => void
  onRemoveQuote?: (index: number) => void
  onClearQuote?: () => void
  /** /btw [问题]:旁聊(会话级浮窗,主对话里什么都不发);quote = 输入框此刻挂着的引用。无会话时不给 = 命令不露出。 */
  onBtw?: (question?: string, quote?: string) => void
  contextWindow?: number
  ctxTokens?: number
  sessionTokens?: number
  /** 本 run 累计成本(点)与上限(TANGU_MAX_RUN_COST;0=关闭):引擎 usage 事件下发,无 run 时 undefined。 */
  runCost?: number
  costLimit?: number
  /** 引擎 context_info(窗口来源/注入段分解/指令文件/历史规模);未跑过 run 时 null。 */
  ctxInfo?: CtxInfo | null
  /** `/compact` 或 `/compact <focus>`:focus 是本次摘要的一次性关注点(引擎 Additional focus)。 */
  onCompact?: (instructions?: string) => void
  /** 外部预填草稿(反馈诊断/对话建 agent 等 via-chat 入口);非空时 mount/变更即写入输入框并回调清空。 */
  seedText?: string | null
  onSeedConsumed?: () => void
  /** 外部交来的一份内容(手机「分享到 Forsion」):非空 = 有东西在等;真正的内容由 takeSeedShare 取走(取走即清,只给第一个来取的)。
   *  文字**接在**已有草稿后面(不像 seedText 那样覆盖:别的 App 分享进来,不该顶掉打了一半的字);文件进的是与「添加文件」
   *  同一个入口:图片成图片附件,其余成工作区文件,上限照旧。 */
  seedShare?: { text: string; files: File[] } | null
  takeSeedShare?: () => { text: string; files: File[] } | null
  /** 拖引用进聊天(工作区侧栏 / 笔记树 / 会话列表):直接挂到输入框上方的「已选择」芯片条。
   *  seq 让连拖同一条也能触发;消费后由宿主清空。 */
  appendRefs?: { refs: ChatRef[]; seq: number } | null
  onAppendRefsConsumed?: () => void
  /** 聊天开在侧栏(left/right)时为 true:自动把**主区当前打开的那篇笔记**作为默认引用挂上
   *  「已选择」条(用户可 ×,换一篇即复活)。聊天自己就是主区时无「另一个主区文件」可言,恒 false。 */
  autoRefFromMain?: boolean
  /** Human Desk 在看的那样东西(11-23 第三轮):挂成「已选择」里的第一枚引用,× 它 = onLiveRefRemove(停止在看)。
   *  与 autoRefFromMain 同一套芯片和 token,只是来源换成右边那块 Human Desk。 */
  liveRef?: RefChip | null
  onLiveRefRemove?: () => void
  /** 侧边拼接面板里:贴着的那扇 App 窗口。挂成默认引用(用户可 ×),优先于主区笔记。 */
  appRef?: { app: string; bundleId?: string; pid: number; windowId: number; title: string } | null
  /** 本会话已发送的用户消息(旧→新);输入框空/首行按 ↑↓ 召回,类 shell / codex / claude code。 */
  sentHistory?: string[]
  /** steer 等待区:run 跑动中已发出、还没被引擎注入的消息(注入即从这里消失并上屏)。
   *  localOnly = 排队项(/compact、/refine 及排在其后的消息),本轮结束后才执行。 */
  pendingSteer?: Array<{ id: string; text: string; localOnly?: boolean }>
  /** 删除一条等待中的插话(文本仍留在 ↑ 历史)。 */
  onCancelSteer?: (msgId: string) => void
  /** ↑ 撤回:取回最新一条等待中的插话放回输入框。返回文字和附件;来不及则 null。 */
  onWithdrawSteer?: (msgId: string) => Promise<{ text: string; attachments?: Attachment[] } | null>
  /** 「立即插话」:打断当前 run,把等待区消息强发。 */
  onSteerNow?: () => void
  /** 等待中的插话已经画在对话里(ChatView 流尾的待读气泡):输入框上方不再摆等待区。画布模式没有那条流,传 false。 */
  steerInline?: boolean
  /** 对话里那条待读气泡点了「撤回」:把这条取回草稿(同 ↑ 撤回),做完回调清掉请求。 */
  withdrawSteerRequest?: string | null
  onWithdrawSteerRequestDone?: () => void
}> = ({
  sessionId, draftScope, panel, activityReply, advisory, perch, approvalTray, dm, autoFocus, disabled, editableWhileDisabled = false, onTypeWhileDisabled, disabledPlaceholder, running, execConfig, teamApproval,
  models, modelsResponse, modelId, onModelChange, engines, engineId,
  engineModels, engineModelId, onEngineModelChange, engineCommands,
  thinkingLevel: sessionThinkingLevel, onThinkingChange, ultra, fast, onFastChange,
  defaultModelIds, onDefaultModelChange, onContextWindowChange,
  maxIterations, onMaxIterationsChange,
  verifyCommand, onVerifyCommandChange,
  preset, onPresetChange, planMode, onPlanModeChange, noChildSessions, onNoChildSessionsChange, voiceMode, onVoiceModeChange, liveOwner, liveSessionKey, prepareLiveSession, skills, onSkillsWanted, skillScope,
  groupChat, groupAgents, groupTempAgents, onGroupChange, onAddAgent, onNormalWork, modeLock,
  agents, onAgentSwitch, currentAgentSlug, recipientChip, mentionProjects, onNewSession, onBranch, onOpenSettings,
  onExecConfigChange, onSend, onStop,
  quotes = NO_QUOTES, quoteNotes, onRemoveQuote, onClearQuote, onBtw, onQuoteNote,
  contextWindow, ctxTokens, sessionTokens, runCost, costLimit, ctxInfo, onCompact,
  seedText, onSeedConsumed, seedShare, takeSeedShare, appendRefs, onAppendRefsConsumed, autoRefFromMain, liveRef, onLiveRefRemove, appRef, sentHistory,
  pendingSteer, onCancelSteer, onWithdrawSteer, onSteerNow, steerInline = false, withdrawSteerRequest, onWithdrawSteerRequestDone,
}) => {
  const { t, locale } = useI18n()
  const pluginModes = useApp((s) => s.pluginModes)
  const activeSessionId = useApp((s) => sessionId === undefined ? s.activeId : sessionId)
  // 模式认这个输入框自己的会话,不认主区那条:挂在插件视图里的对话(mountChat)和主区那条可以是两条
  const activeSessionMode = useApp((s) => sessionRow(s.sessions, activeSessionId)?.mode)
  // 会话建时记下的模式声明指纹(引擎落库;undefined = 配置还没载到,不判)
  const modeNoMenu = !!modeLock && pluginModes.find((m) => m.id === activeSessionMode)?.approvalCeiling !== 'auto-edit'
  const activeModeCfg = useApp((s) => (activeSessionId ? s.configBySession[activeSessionId] : undefined) as Record<string, unknown> | undefined)
  // 没发出去的输入按会话存(composerDrafts),切会话 = 换一份,不把上一个会话打了一半的字带过来。
  // 没给 sessionId 的(设置里的预览)用自己的私有一份,不碰真会话的草稿。
  const previewKey = useId()
  const draftKey = sessionId === undefined ? `preview:${previewKey}` : panel ? panelDraftKey(panel.key, sessionId) : sessionId ?? draftScope ?? NEW_CHAT_DRAFT
  const draftSending = useDraftSending(draftKey)
  const runControl = useApp(s => sessionId ? s.runControlBySession[sessionId] : undefined)
  const stopping = useApp(s => !!(sessionId && s.stoppingBySession[sessionId]))
  const busy = useApp(s => !!sessionId && !!sessionRow(s.sessions, sessionId)?.busy)
  const canStop = running || stopping || (runControl?.detached ?? busy) ||
    (!runControl?.starting?.stoppedId && (!!runControl?.starting || !!(sessionId && draftSending)))
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const [draft, setDraft] = useDraftField(draftKey, 'text')
  // 等待期间宽卡轮播小贴士；窄卡固定短提示，避免文案闪烁与输入区高度跳动。
  const [tipIdx, setTipIdx] = useState(0)
  const [previewQuote, setPreviewQuote] = useState<string | null>(null)
  // 长粘贴磁贴(借 Comma):跟着这个会话的草稿走;previewPaste = 正在看全文的那张的下标(按下标删:同一段贴两次是两张,删一张只删一张)
  const [pastes, setPastes] = useDraftField(draftKey, 'pastes')
  const [previewPaste, setPreviewPaste] = useState<number | null>(null)
  // 内置浏览器点选的网页元素(elementPick.ts):同样跟着草稿走;previewElement = 正在看「发给模型的那段」的那张的 id
  const [elements] = useDraftField(draftKey, 'elements')
  const [previewElement, setPreviewElement] = useState<string | null>(null)
  const quotedNote = quotes.some((q) => !!noteOf(quoteNotes, q)?.trim())
  // 触屏(Android 壳 / 手机浏览器)没有 ⌘、悬停和拖拽,只留与指针无关的几条。
  const [touchUi] = useState(() => !!window.tangu?.mobile || !!window.matchMedia?.('(hover: none)').matches)
  const waitTips = (touchUi ? TOUCH_TIP_KEYS : WAIT_TIP_KEYS).filter((k) => !engineId || k !== STEER_TIP)
  const [tipFade, setTipFade] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const layout = useComposerLayout(cardRef, true)
  const compactCard = layout.shortTips
  // 窄输入框里小贴士折成两行会被一行高裁掉后半句 → 这个 run 里一旦折行就撑到两行并保持到 run 结束(不随每条贴士跳高度)。
  const [tipTall, setTipTall] = useState(false)
  useEffect(() => {
    if (!running || compactCard) return
    setTipIdx(Math.floor(Math.random() * WAIT_TIP_KEYS.length))
    let swap = 0
    const id = window.setInterval(() => {
      setTipFade(true)
      swap = window.setTimeout(() => { setTipIdx((i) => i + 1); setTipFade(false) }, 300)
    }, WAIT_TIP_MS)
    return () => { window.clearInterval(id); window.clearTimeout(swap); setTipFade(false); setTipTall(false) }
  }, [running, compactCard])
  /** 自定义命令(~/.tangu/commands/*.md);拉不到就是空表,输入框照常可用。 */
  const [customCommands, setCustomCommands] = useState<CustomCommandInfo[]>([])
  const [attachments, setAttachments] = useDraftField(draftKey, 'attachments')
  const [wsFiles, setWsFiles] = useDraftField(draftKey, 'wsFiles')
  /** 附件立刻传进去的那个会话(新对话 / 预览没有会话、或正在跑:只读不传,发送时再传)。 */
  // 正在跑时不先传:引擎把会话里新上传的文件记给下一条输入,跑着的时候那是排队中的追加消息(appStore.send 先传再 steer),不是这一条。
  const uploadSessionId = typeof sessionId === 'string' && !running ? sessionId : null
  /** 新对话里按了发送:会话建出来、文件传完之前,那几个「→工作区」磁贴画成上传中。会话一建出来输入框就换到它的
   *  (空)草稿上了,所以这几个磁贴单独记在这里、照样画,传完再收。 */
  const [sendingFiles, setSendingFiles] = useState<Attachment[] | null>(null)
  const shownWs = sendingFiles ? [...wsFiles, ...sendingFiles.filter((a) => !wsFiles.includes(a))] : wsFiles
  const draftUploadIds = [...attachments, ...wsFiles].map(uploadIdOf).filter((x): x is string => !!x)
  const uploadGate = useUploads((all) => {
    let busy = false
    for (const id of draftUploadIds) {
      const e = all[id]
      if (e?.phase === 'failed') return 'failed' as const
      if (e && e.phase !== 'done') busy = true
    }
    return busy ? 'busy' as const : null
  }) ?? (sendingFiles?.length ? 'busy' as const : null)
  /** 「已选择」引用条(显式加的:[[ 选择器 / 拖进来 / 粘贴本机文件)。自动那条不进这里,见 autoChip。 */
  const [refChips, setRefChips] = useDraftField(draftKey, 'refChips')
  /** 被 × 掉的自动引用(值 = 那条引用的 token):主区换一个文件即复活,不是永久关闭。 */
  const [autoRefOff, setAutoRefOff] = useState<string | null>(null)
  /** 加引用:按 token 去重 —— 既比已有的,也比**这一批内部**的(多选拖拽可能带重复行:
   *  只比 prev 的话两条同 token 会一起进来,React key 撞车且发送时正文里重复一遍)。 */
  const addRefChips = (next: RefChip[]): void =>
    setRefChips((prev) => {
      const out = [...prev]
      let changed = false
      for (const c of next) {
        const i = out.findIndex((x) => x.token === c.token)
        if (i === -1) { out.push(c); changed = true }
        // 已经在「已选择」里的这次被写进句子:只补记它的段名,别的照旧(它原来是怎么加的就还是怎么算)
        else if (c.run && !out[i].run) { out[i] = { ...out[i], run: c.run }; changed = true }
      }
      return changed ? out : prev
    })
  const [pinnedSkills, setPinnedSkills] = useDraftField(draftKey, 'pinnedSkills')
  const [hint, setHint] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  /** /model 子菜单(模型清单)。存锚点是因为它的「词」里有空格,slashTokenAt 那条正则跟不到。 */
  const [slashSubMenu, setSlashSubMenu, clearSlashSubMenu] = useResettableState<{ start: number } | null>(null)
  const [slashDismissed, setSlashDismissed] = useState(false)
  /** 当前命令词在草稿里的区间。slashItems 是带缓存的 memo,里面的 run() 捕获的是旧渲染的闭包,
   *  替换范围只能从 ref 读实时值(直接闭包会用上一次的 start,插到错位置)。 */
  const slashSpan = useRef<{ start: number; end: number } | null>(null)
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [groupSetupOpen, setGroupSetupOpen] = useState(false)
  const [cursorPos, setCursorPos, clearCursor] = useResettableState(0)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionDismissed, setMentionDismissed] = useState(false)
  const [mentionedSlug, setMentionedSlug] = useDraftField(draftKey, 'mentionedSlug')
  const [mentionAgents, setMentionAgents] = useDraftField(draftKey, 'mentionAgents')
  const [refIndex, setRefIndex] = useState(0)
  const [refDismissed, setRefDismissed] = useState(false)
  const [refFiles, setRefFiles] = useState<string[] | null>(null) // [[ 文件引用候选(工作区相对路径);null=未构建
  const [refCat, setRefCat] = useState<RefCat>('all')
  /** 电脑上可引用的窗口和应用(每次打开 [[ 菜单现问一次主进程;宿主没有这项能力时恒 null)。 */
  const [appList, setAppList] = useState<AppRefList | null>(null)
  const refFilesFor = useRef('')
  const [dragOver, setDragOver] = useState(false)
  const [histPos, setHistPos, clearRecall] = useResettableState(0) // 历史召回位置:0=当前草稿;1..N=第 N 条最近发送
  const histStash = useRef('') // 进入召回时暂存的草稿(↓ 回到 0 时原样取回)
  const histPosRef = useRef(histPos)
  histPosRef.current = histPos
  // 换了会话 = 换了一份草稿:召回位置和光标是上一份的,归零(光标不归零,新草稿在旧位置上恰好是个 / @ [[ 词就会凭空弹菜单)。
  // 召回到一半就离开(换会话 / 输入框卸载):框里是一条历史消息,进入召回前的那份草稿只在 histStash 里 —— 放回原会话,否则就丢了。
  useLayoutEffect(() => {
    clearRecall(); clearCursor(); clearSlashSubMenu()
    return () => { if (histPosRef.current > 0) setDraftField(draftKey, 'text', histStash.current) }
  }, [draftKey, clearRecall, clearCursor, clearSlashSubMenu])
  // The draft changed from outside while a sent message was recalled (a card's compose action): that is a real edit too, the
  // same as typing — leave recall so ↓ does not swap the edited text back for the stash.
  const recalledRef = useRef<string | null>(null)
  useLayoutEffect(() => bindDraftRecall(draftKey, () => {
    if (!histPosRef.current) return
    if (useComposerDrafts.getState()[draftKey]?.text === recalledRef.current) setDraftField(draftKey, 'text', histStash.current)
    histPosRef.current = 0
    setHistPos(0)
  }), [draftKey])
  useEffect(() => { if (histPos > 0 && recalledRef.current !== null && draft !== recalledRef.current) setHistPos(0) }, [draft]) // eslint-disable-line react-hooks/exhaustive-deps
  const taRef = useRef<HTMLTextAreaElement>(null)
  // 插件模式点名的输入框提示语和快捷动作(内置模式没有;只填字不发送)
  const { composer: modeComposer, modeId: renderedModeId } = useModeRender(activeSessionId)
  const mk = useComposerMake(sessionId ?? null, modeComposer?.make, renderedModeId, attachments)
  const [carding, setCarding] = useState(false)
  const cardingRef = useRef(false)
  const modePlaceholder = modeComposer?.placeholder ? (locale === 'zh' ? modeComposer.placeholder.zh : modeComposer.placeholder.en) : ''
  const modeQuick = modeComposer?.quick ?? []
  const [quickMore, setQuickMore] = useState(false)
  const [narrowQuick, setNarrowQuick] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 480px)').matches)
  useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 480px)')
    if (!mq) return
    const on = (): void => setNarrowQuick(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  // 草稿原样保留(尾部空白也不动),非空时换一行接上。键盘只在松开那一下生效:按住 Enter 的连发停在按钮上,进不了输入框的发送。
  const quickArmed = useRef<string | null>(null)
  const fillQuick = (text: string): void => {
    setDraft((d) => (d ? `${d}\n${text}` : text))
    setQuickMore(false)
    requestAnimationFrame(() => { const ta = taRef.current; if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length) } })
  }
  const addAnchorRef = useRef<HTMLSpanElement>(null)
  const modeAnchorRef = useRef<HTMLSpanElement>(null)
  const ctxAnchorRef = useRef<HTMLSpanElement>(null)

  /** 命令描述直接取 catalog 的 zh/en —— 不再另建一套 input.slash.* key(那正是两端文案漂移的来源)。 */
  const describe = useMemo(() => {
    const byName = new Map(commandsFor('desktop').map((c) => [c.name, c]))
    return (name: string): string => {
      const c = byName.get(name)
      return c ? (locale === 'en' ? c.en : c.zh) : name
    }
  }, [locale])

  useEffect(() => {
    let alive = true
    void getCustomCommands(homeTarget()).then((list) => { if (alive) setCustomCommands(list) })
    return () => { alive = false }
  }, [])

  const copyLastReply = async (): Promise<void> => {
    const st = useApp.getState()
    const sid = activeSessionId
    const msgs = sid ? st.messagesBySession[sid] || [] : []
    const last = [...msgs].reverse().find((m) => m.role === 'assistant')
    const text = last ? replyText(last, window.tangu?.productsRegister ? ['suggest', 'task', 'creation'] : undefined).trim() : ''
    if (!text) { st.toast(t('input.slash.nothingToCopy'), true); return }
    try {
      await navigator.clipboard.writeText(text)
      st.toast(t('input.slash.copied'))
    } catch { st.toast(t('input.slash.nothingToCopy'), true) }
  }

  const retryLastMessage = async (): Promise<void> => {
    const st = useApp.getState()
    const sid = activeSessionId
    const msgs = sid ? st.messagesBySession[sid] || [] : []
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user')
    if (!lastUser) { st.toast(t('input.slash.nothingToRetry'), true); return }
    await st.retry(sid) // 运行中排到本轮结束后,保留点击时的原消息
  }

  // /export 高保真:经 REST 拉全量消息(含 tool_calls;内存 messagesBySession 只是渲染态切片),
  // frontmatter 元数据(标题/摘要/模型)+ 逐消息正文 + 工具调用一行摘要。接口失败回落内存切片。
  const exportSession = async (): Promise<void> => {
    const st = useApp.getState()
    const sid = activeSessionId
    if (!sid) { st.toast(t('input.slash.nothingToExport'), true); return }
    const sess = st.sessions.find((x) => x.id === sid)
    let msgs: Array<Pick<MessageRecord, 'role' | 'content' | 'tool_calls' | 'attachments'> & { timestamp?: number }> = []
    try {
      msgs = (await listAllMessages(targetForSession(sid), sid)).messages // 翻页拉全:单页只回最近 500 条
    } catch { /* 离线/云端不可达 → 退回内存切片 */ }
    if (!msgs.length) msgs = (st.messagesBySession[sid] || []) as any
    if (!msgs.length) { st.toast(t('input.slash.nothingToExport'), true); return }
    const title = sess?.title || 'Tangu Session'
    const md = [
      '---',
      `id: ${sid}`,
      `title: ${JSON.stringify(title)}`,
      ...(sess?.summary ? [`summary: ${JSON.stringify(sess.summary)}`] : []),
      ...(sess?.model_id ? [`model: ${sess.model_id}`] : []),
      `exported_at: ${new Date().toISOString()}`,
      '---',
      '',
      `# ${title}`,
      '',
    ]
    for (const m of msgs) {
      const role = m.role === 'model' ? 'assistant' : m.role
      if (role !== 'user' && role !== 'assistant') continue
      const body = (m.content || '').trim()
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : []
      if (!body && !calls.length) continue
      md.push(role === 'user' ? `## ${t('composer2.exportRoleUser')}` : '## Tangu', '')
      if (body) md.push(body, '')
      for (const c of calls) {
        const name = c?.function?.name || (c as any)?.name || 'tool'
        let args = ''
        try { args = String(typeof c?.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c?.function?.arguments ?? '')) } catch { args = '' }
        args = args.replace(/\s+/g, ' ').trim()
        md.push(`> 🔧 \`${name}\`${args && args !== '{}' ? ` ${args.length > 200 ? args.slice(0, 200) + '…' : args}` : ''}`)
      }
      if (calls.length) md.push('')
      const atts = Array.isArray((m as any).attachments) ? (m as any).attachments : []
      if (atts.length) md.push(`> 📎 ${atts.length} attachment(s)`, '')
    }
    const blob = new Blob([md.join('\n')], { type: 'text/markdown' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `tangu-${String(sid).slice(0, 8)}.md`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const voice = useVoiceInput((text) => {
    setDraftField(draftKey, 'text', previous => joinVoiceText(previous, text))
    if (draftKeyRef.current !== draftKey) return
    setHistPos(0)
    if (!touchUi) requestAnimationFrame(() => {
      const input = taRef.current
      if (!input || draftKeyRef.current !== draftKey) return
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }, draftKey)
  const voiceActive = voice.recording || voice.busy
  useEffect(() => {
    if (!disabled && !voiceActive && window.tangu?.mainPanelReady && document.documentElement.dataset.window === 'main') {
      taRef.current?.dispatchEvent(new Event('forsion:composer-ready', { bubbles: true }))
    }
  }, [disabled, voiceActive])
  // 麦克风 → 录音条:从麦克风那颗圆钮拉开,录完倒放缩回(11-16 Chat Box 水滴方案 3.3)
  const voiceFlow = useVoiceBarFlow(voiceActive, cardRef)
  const pendingVoice = voice.preview?.pending || ''
  const shownDraft = joinVoiceText(draft, (voice.preview?.text || '') + pendingVoice)

  const composerRef = useComposerRef(activeSessionId)
  // 语音通话(对标 GPT Live):电话键只把会话与委派参数算好,通话本体跑在 Mini 卡片里(mini/VoiceCallView)。
  // 双方的话与代跑的 Tangu run 由引擎写进会话,聊天区照常显示。设置 → 语音 → 语音通话 开着才出按钮。
  const liveOwnerResolved = liveOwner ?? sessionId === null // 缺省只有主页输入框是接收方;ChatView 显式传
  // 存了模型就用它;从没动过这个开关、装了 Forsion Extend 且已登录时默认用云端的通话模型(见 services/realtimeModel.ts)。
  const realtimeStored = useRealtimeConfig()
  const cloudCallModel = useApp((s) => s.modelsResp?.realtimeModel ?? null)
  const directProviders = useApp((s) => s.modelsResp?.directProviders)
  const forsionSignedIn = useApp((s) => !!s.authInfo?.loggedIn && s.authInfo.tokenValid !== false) && !!window.tangu?.forsionLogin
  const { model: realtimeModel, voice: realtimeVoice } = useMemo(
    () => resolveRealtimeCall(realtimeStored, { model: cloudCallModel, signedIn: forsionSignedIn, providers: directProviders }),
    [realtimeStored, cloudCallModel, forsionSignedIn, directProviders])
  const [callStarting, setCallStarting] = useState(false)
  const [callError, setCallError] = useState('')
  const phoneCall = !!window.tangu?.mobile // 手机:通话走云网关,通话卡是页面顶上的一条(mini/VoiceCallView 的 VoiceCallBar)
  const callPresenceMode = useSyncExternalStore(subscribeCallPresence, () => sessionCallMode(activeSessionId))
  const hasCall = callPresenceMode !== null
  const inCall = callPresenceMode === 'realtime'
  const chatCallId = liveOwnerResolved && !phoneCall && callPresenceMode === 'chat' ? activeSessionId : null
  // 输入建议(promptSuggest.ts,默认开):一轮结束后猜的下一句,空输入框里显示,Tab 填入。
  // 只认明确给了 sessionId 的输入框(聊天视图)。和占位文字一样常驻:只有新一轮起跑才作废(appStore subscribeRun),
  // 打字 / Tab 采用都只是因为输入框不空而藏起来,删空了还在。
  const suggestion = usePromptSuggest((st) => (sessionId ? st.bySession[sessionId] : undefined) || '')
  const showSuggestion = !voiceActive && !!suggestion && !draft && !running && !disabled && !inCall && !touchUi
  // Mini 那边:有新话 / 代跑 run → 拉一次本会话;改了 Effort → 同步本窗缓存(否则下一条打字消息还按旧档跑)。
  useEffect(() => {
    if (!liveOwnerResolved) return
    return onCallEvent((e) => {
      if (e.kind === 'activity') { void useApp.getState().pollSession(e.sessionId); return }
      if (e.kind === 'transcript') {
        // 这行还没拉到时不能丢:在途那次轮询可能拿的是改正前的旧行,而轮询合并「本地已有的优先」,落地后就再也不换了。
        // 盯着 store 等这行出现再改,最多 30s。
        const fix = (): boolean => {
          const hit = useApp.getState().messagesBySession[e.sessionId]?.find((m) => m.id === e.messageId)
          if (!hit) return false
          if (hit.content !== e.text) useApp.setState((st) => ({ messagesBySession: { ...st.messagesBySession,
            [e.sessionId]: (st.messagesBySession[e.sessionId] || []).map((m) => m.id === e.messageId ? { ...m, content: e.text } : m) } }))
          return true
        }
        if (fix()) return
        const off = useApp.subscribe(() => { if (fix()) { off(); clearTimeout(timer) } })
        const timer = setTimeout(off, 30_000)
        return
      }
      if (e.kind !== 'effort') return
      useApp.setState((st) => st.configBySession[e.sessionId] ? { configBySession: { ...st.configBySession,
        [e.sessionId]: { ...st.configBySession[e.sessionId], thinkingLevel: e.level as AgentConfig['thinkingLevel'], ...(e.level !== 'max' ? { ultra: undefined } : {}) } } } : {})
    })
  }, [liveOwnerResolved])
  // Mini has a separate store. Only publish updates for the connected chat call.
  const callSessionModel = useApp((s) => sessionRow(s.sessions, chatCallId)?.model_id)
  const callChildModel = useChildChat(s => chatCallId ? s.sessions[chatCallId]?.model_id : undefined)
  const callDefaults = useApp(s => chatCallId ? s.cfg : undefined)
  const callCatalog = useApp(s => chatCallId ? s.modelsResp : undefined)
  const callVideo = useApp(s => chatCallId ? s.desktopConfig?.videoModelId : undefined)
  const callAgent = useApp(s => chatCallId ? s.defaultAgentSlug : undefined)
  const callSessionCfg = useApp((s) => chatCallId ? s.configBySession[chatCallId] : undefined)
  const activeRunId = useApp((s) => chatCallId ? s.runningBySession[chatCallId] : undefined)
  useEffect(() => {
    if (!chatCallId) return
    const st = useApp.getState()
    const { modelId, agentConfig } = st.voiceRunParams(chatCallId, true)
    const modelName = st.modelsResp?.models?.find((m) => m.id === modelId)?.name || modelId.split('/').pop()
    postCallEvent({ kind: 'run', sessionId: chatCallId, run: { model_id: modelId, agent_config: agentConfig }, modelName })
  }, [chatCallId, callSessionModel, callChildModel, callSessionCfg, callDefaults, callCatalog, callVideo, callAgent])
  useEffect(() => {
    if (chatCallId && activeRunId) postCallEvent({ kind: 'run-started', sessionId: chatCallId, runId: activeRunId })
  }, [chatCallId, activeRunId])
  const startVoiceCall = async () => {
    if (callStarting) return
    track('chat.voiceCall') // 打过一通 = 通话键首次提示「会了」(宿主 amadeus/plugins/hostTips.ts)
    setCallStarting(true)
    setCallError('')
    try {
      let sid = liveSessionKey !== undefined ? liveSessionKey : activeSessionId
      if (!sid) {
        // newSession 自己吞掉建会话失败 → 只认「activeId 真换了」,否则会在旧会话里开通话(Codex 10-01)
        const before = useApp.getState().activeId
        sid = prepareLiveSession ? await prepareLiveSession() : await useApp.getState().newSession().then(() => useApp.getState().activeId)
        if (sid === before) sid = null
      }
      if (!sid) return
      const target = targetForSession(sid)
      // 通话只走本端的引擎(桌面 = 本机引擎,只收回环;手机 = 云网关);绑在别的电脑上的会话没有 WebSocket 转发,别带着令牌白连一趟
      if (target.key !== 'home') { setCallError(t(phoneCall ? 'livecall.cloudOnly' : 'livecall.localOnly')); return }
      const cfg = phoneCall ? null : await window.tangu?.getConfig?.().catch(() => null)
      if (!phoneCall && (!cfg || cfg.voiceCallMode === null)) { setCallError(t('livecall.configFailed')); return }
      const { modelId, agentConfig } = useApp.getState().voiceRunParams(sid, cfg?.voiceCallMode === 'chat')
      const localAsrReady = cfg?.asrBackend === 'local' ? !!(await window.tangu?.asrLocalStatus?.().catch(() => null))?.ready : false
      const st = useApp.getState()
      const ttsCfg = cfg ? effectiveTtsConfig(cfg, st.modelsResp, forsionSignedIn) : null
      const chat: ChatCallParams | undefined = cfg ? {
        tts: ttsCfg?.ttsModelId?.trim() ? { model: ttsCfg.ttsModelId.trim(), ...(ttsCfg.ttsVoice ? { voice: ttsCfg.ttsVoice } : {}), ...(ttsCfg.ttsSpeed && ttsCfg.ttsSpeed !== 1 ? { speed: ttsCfg.ttsSpeed } : {}) } : null,
        asr: dictationStreamable(cfg, { bridge: !!window.tangu?.openVoiceInput, localReady: localAsrReady, signedIn: forsionSignedIn, directProviderIds: (st.modelsResp?.directProviders || []).map((p) => p.providerId) }),
        modelName: st.modelsResp?.models?.find((m) => m.id === modelId)?.name || modelId.split('/').pop() || '',
      } : undefined
      const sessionId = sid
      const voiceOwner = chat?.asr && chat.tts && window.tangu?.openMini && typeof BroadcastChannel !== 'undefined'
        ? bindVoiceStart(sessionId, async (text, requestId) => {
          if (targetForSession(sessionId).key !== 'home') throw new Error('Voice target changed')
          let receipt = ''
          await useApp.getState().send(text, [], undefined, undefined, undefined, sessionId, false, false,
            { requestId, voiceStarted: id => { receipt = id } })
          return receipt
        }, runId => { void abortRun(target, runId, true).catch(() => {}) }) : undefined
      const view = { type: 'voice-call', params: { sessionId: sid, voiceOwner, model: realtimeModel, voice: realtimeVoice, title: t('livecall.title'),
        agentSlug: agentConfig.agentSlug, run: { model_id: modelId, agent_config: agentConfig },
        ...(chat ? { chat, mode: cfg?.voiceCallMode === 'chat' ? 'chat' : 'realtime' } : {}) } }
      // 同一会话再按一次 = 把(可能被 ⌘⇧M 藏起来的)通话卡叫回来:Mini 只更新同一 leaf 的参数,不重挂、不重拨(e2e R14)。
      // 手机没有 Mini 窗:同一组参数交给页面顶上的通话条(正在打时再按同样不重拨;上一通已经收线则拨新的,见 openCallLayer)。
      if (window.tangu?.openMini) window.tangu.openMini({ view, mainView: { type: 'chat', params: { sessionId: sid } }, title: t('livecall.title') })
      else openCallLayer(view.params)
    } finally { setCallStarting(false) }
  }

  const isHost = execConfig.execMode === 'host'
  // 会话在**这台电脑**上跑且有本机文件系统。桌面把会话建到别的电脑上时 isHost 仍是 true(那台的 host FS),但这台电脑的
  // 路径 / 笔记库 / 拖进来的文件那台读不到 —— 凡是往输入框里放本机绝对路径的入口都看它,不看 isHost(手机上这些桥本来就没有)。
  const localFs = isHost && composerRef.kind === 'home'
  const isChat = preset === 'chat'
  // 会话没存档时引擎按当前 Agent 定义的档跑(applyAgentActivation 补会话缺省的键),药丸照同一条链显示:
  // 私聊 / 团队会话由引擎建、不带审批档与思考档,兜底成「替我批准」「中」就是谎报(09-22 反馈:药丸替我批准,实际按 Agent 的只读逐次弹)。
  // 团队模式:审批档随团队 run 下发给成员(照样套);思考档成员各用自己的(teamRuns.memberRunConfig),不套。
  // 引擎侧口径钉在 tangu-agent test/agentDefaultApproval.test.ts,改一边必须改另一边。
  const agentDef = engineId ? undefined : agents?.find((a) => a.slug === currentAgentSlug)
  const approval = effectiveApproval(execConfig.approvalMode, agentDef?.approvalMode)
  const thinkingLevel = sessionThinkingLevel || (groupChat ? undefined : agentDef?.thinkingLevel) || undefined
  // 下一 run 的循环上限与来源:会话值 → 引擎上次报的生效值(会话来源的那份可能已被 /loop off 清掉,不认)→ Agent 定义(≥10 才生效,
  // 同引擎 AGENT_MAX_ITERATIONS_MIN)→ 默认不限。session 传 null 用于「刚清掉、状态还没回来」的那一刻。
  const loopCap = (session: number | null | undefined = maxIterations): [number | string, string] => {
    if (session) return [session, 'session']
    if (ctxInfo?.maxIterations && ctxInfo.maxIterationsSource && ctxInfo.maxIterationsSource !== 'session') return [ctxInfo.maxIterations, ctxInfo.maxIterationsSource]
    if ((agentDef?.maxIterations ?? 0) >= 10) return [agentDef!.maxIterations!, 'agent']
    return [t('input.slash.loopUnlimited'), 'default']
  }
  // Ultra 入口只给真拿得到 delegate 的会话:本机(host)、非 chat、非外部引擎、非团队模式(团队成员各跑各的档)。
  const allowUltra = isHost && !isChat && !engineId && !groupChat
  // 与发送侧 settleUltra 同口径:只跟 max 同在(陈旧的「ultra + 别的档」不显示 Ultra,发送时也不带)
  const ultraOn = allowUltra && !!ultra && thinkingLevel === 'max'
  const [showExtra] = useExtraLevels(modelId)
  const thinkingModel = engineId ? undefined : models?.find(m => m.id === modelId)
  const effortChoices = useMemo(() => thinkingChoices(thinkingModel, thinkingLevel || 'medium', showExtra),
    [thinkingModel, thinkingLevel, showExtra])
  const slashLevels = effortChoices.fixed ? [] : effortChoices.visible
  // 进度环分母(09-27 Ultra 拉满上下文,口径见 contextRingWindow):切了 Ultra 还没发下一条时按下一轮会用的窗口现算;
  // 过时的那份 context_info 只丢窗口相关的(压缩线、封顶提示),注入段分解 / 指令文件照旧。
  const { window: ringWindow, stale: ctxStale } = contextRingWindow({
    ctxInfo, contextWindow, running, ultra: ultraOn,
    model: modelsResponse?.models.find((m) => m.id === modelId), engineUncapped: modelsResponse?.ultraUncapped,
  })
  const ringCtxInfo = ctxStale && ctxInfo ? { ...ctxInfo, ctxWindow: ringWindow || ctxInfo.ctxWindow, compactAt: undefined } : ctxInfo
  // 开 Ultra 的所有入口(滑杆最后一格 / `/think ultra` / 斜杠菜单)都过这里:没勾过「以后不再显示」就先弹确认(09-27 用户要求)。
  // 返回是否已当场生效(弹了确认就是 false,由确认框收尾)。
  const [ultraAsk, setUltraAsk] = useState(false)
  const applyThinking = (lv: NonNullable<AgentConfig['thinkingLevel']>, u?: boolean): boolean => {
    if (!onThinkingChange) return false
    if (u === true && !ultraOn && !ultraConfirmSkipped()) { setUltraAsk(true); return false }
    onThinkingChange(lv, u)
    return true
  }
  // 视口兜底:这些菜单是 absolute-in-relative + 固定宽度,窄屏时仍可能被边缘夹住。
  // mode 的外层会先占住 224px 最终宽度,避免胶囊展开时 right:0 锚点横移。见 menuAnchor.useEdgeNudge。
  const modeFix = useEdgeNudge(openMenu === 'mode' && !layout.compact, { boundary: '.t2-chat-view', subPanels: true })
  // 打开模式菜单时向引擎要一次插件模式清单(装 / 卸插件后不用重启就能看到)
  useEffect(() => { if (openMenu === 'mode') void useApp.getState().refreshPluginModes?.() }, [openMenu])
  // 冷开一条插件模式会话时清单还没拉过,药丸会误写「不可用」:清单里没有当前模式就拉一次(每条会话只拉一次,真没装的不反复拉)
  const pluginModeFetchedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!activeSessionMode || !isPluginModeId(activeSessionMode) || !activeSessionId) return
    if (pluginModes.some((m) => m.id === activeSessionMode) || pluginModeFetchedFor.current === activeSessionId) return
    pluginModeFetchedFor.current = activeSessionId
    void useApp.getState().refreshPluginModes?.()
  }, [activeSessionMode, activeSessionId, pluginModes])
  // 上下文占比的详情浮层:同款 absolute + 固定宽,窄屏也会捅出边缘。
  // 右边缘贴输入卡右边缘,不越出输入卡(走查 5.13):边界 = 输入卡、边距 0。
  const ctxPopFix = useEdgeNudge(openMenu === 'ctx' && !layout.compact, { boundary: '.t2c-card', margin: 0, overlapUntil: ctxAnchorRef })
  // 底排按钮的菜单从按钮里流出来(11-16 Chat Box 水滴方案 A):再点 / 点空白 / Esc = 倒放,点了一行照旧直接收
  const modelPanelRef = useRef<HTMLDivElement | null>(null)
  const addPanelRef = useRef<HTMLDivElement | null>(null)
  const capsule = useCapsuleDroplet<NonNullable<OpenMenu>>(openMenu, setOpenMenu, (k) => {
    if (k === 'ctx') {
      const wrap = (layout.tight ? addAnchorRef : ctxAnchorRef).current
      return { wrap, pill: wrap?.querySelector<HTMLElement>('button') ?? null, panel: ctxPopFix.ref.current }
    }
    const wrap = k === 'mode' ? modeAnchorRef.current : k === 'add' ? addAnchorRef.current : cardRef.current?.querySelector<HTMLElement>('.t2c-row .model-pill-wrap') ?? null
    const panel = k === 'mode' ? modeFix.ref.current : k === 'add' ? addPanelRef.current : modelPanelRef.current
    return { wrap, pill: wrap?.querySelector<HTMLElement>(':scope > button') ?? null, panel, grow: k === 'model' ? 'right' : 'left' }
  })

  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      // data-keep-menus:从菜单里弹出的确认框(如开 Ultra)—— 点它、在它里面按 Esc 都不算离开菜单
      if ((e.target as HTMLElement)?.closest?.('[data-cmenu], [data-keep-menus]')) return
      capsule.dismiss()
    }
    // 确认框开着时 Esc 只关确认框(焦点被 Tab 到背景也一样),不连带关菜单
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[data-keep-menus]')) return
      const surface = openMenu === 'mode' ? modeFix.ref.current : openMenu === 'ctx' ? ctxPopFix.ref.current : null
      if (!cardRef.current?.closest('.t2c-inner')?.contains(document.activeElement) && !surface?.contains(document.activeElement)) return
      const trigger = openMenu === 'ctx' && layout.tight ? addAnchorRef.current?.querySelector('button') : cardRef.current?.querySelector<HTMLElement>('.t2c-row button[aria-expanded="true"]')
      capsule.dismiss(); trigger?.focus({ preventScroll: true })
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenu, layout.tight])

  const autoGrow = () => {
    const ta = taRef.current
    if (!ta) return
    // 空草稿一律交还给 CSS(rows=1 + min-height:1.6em)。不管上一次量高是在什么怪状态下发生的
    // ——面板隐藏、宽度为 0、折叠动画中途——只要内容空了就一定收得回一行:用户报的正是
    // 「明明 chat box 是空的却撑到最高档」。内联 height 是这个 bug 唯一的落脚点,清掉即根治症状。
    if (!ta.value) { ta.style.height = ''; return }
    ta.style.height = 'auto'
    ta.style.height = composerAutoHeight(ta.scrollHeight)
  }

  // 宽度变了要重量:autoGrow 只挂在 draft 上,而换行行数是宽度的函数 —— 拖侧栏、开关右栏、
  // 缩窗口都会让旧高度失真(在错误宽度下量到的高也是这么留下的)。只认**宽度**变化:
  // autoGrow 自己就在改高度,听高度会自激成循环。
  useEffect(() => {
    const ta = taRef.current
    if (!ta || typeof ResizeObserver === 'undefined') return
    let width = ta.clientWidth
    const ro = new ResizeObserver(() => {
      const nextWidth = ta.clientWidth
      // 草稿在隐藏时可能没量到高度。回来时即使还是原来的宽，也要补量。
      const needsHeight = nextWidth > 0 && ta.style.height === 'auto'
      if (nextWidth === width && !needsHeight) return
      width = nextWidth
      autoGrow()
    })
    ro.observe(ta)
    return () => ro.disconnect()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // 草稿变化后同步高度(含发送清空后回缩):useLayoutEffect 在 React 把新值提交到 DOM 之后、绘制之前跑,
  // 量到的是当前文本;此前散落的 rAF(autoGrow) 会早于提交跑而量到旧文本 → 发送长文后输入框不回缩(本次修的 bug)。
  useLayoutEffect(() => {
    autoGrow()
    if (voice.preview && taRef.current) taRef.current.scrollTop = taRef.current.scrollHeight
  }, [shownDraft, voice.preview]) // eslint-disable-line react-hooks/exhaustive-deps
  // 空输入框里占位折行时 Chromium 的 scrollHeight 会算上它(实测 46 vs 一行 25)—— 据此判小贴士是否被裁。
  // 换条 / 换语言后重量;宽度中途变了等下一条换上时再量。
  useLayoutEffect(() => {
    const ta = taRef.current
    if (running && !compactCard && !tipTall && ta && !ta.value && ta.scrollHeight > ta.clientHeight + 2) setTipTall(true)
  }, [running, tipIdx, locale, tipTall, draft, compactCard])
  // 历史召回:older=true→↑ 取更旧、false→↓ 取更新;越过最新回到暂存草稿。光标置末尾。
  const recallHistory = (older: boolean) => {
    if (older && histPos === 0) histStash.current = draft // 首次进入:暂存当前草稿
    const r = pickRecall(sentHistory || [], histPos, older, histStash.current)
    if (!r) return
    setHistPos(r.pos)
    recalledRef.current = r.val
    setDraft(r.val)
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = r.val.length; setCursorPos(r.val.length) }
    })
  }

  // 取回一条等待中的插话:prepend 进草稿(不顶掉打了一半的字),光标停在取回那段末尾。↑ 和对话里待读气泡的「撤回」共用。
  const withdrawIntoDraft = (id: string): Promise<void> => {
    if (!onWithdrawSteer) return Promise.resolve()
    return onWithdrawSteer(id).then((item) => {
      if (!item) return // 来不及(已注入/run 已收尾):等待区由事件流收拾,这里不动草稿
      const { text } = item
      setDraft((d) => (d.trim() ? `${text}\n\n${d}` : text))
      // 附件跟着回来(撤回 = 整条取回,只还文字会把截图悄悄丢掉)
      if (item.attachments?.length) setAttachments((prev) => [...item.attachments!, ...prev])
      requestAnimationFrame(() => {
        const ta = taRef.current
        if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = text.length; setCursorPos(text.length) }
      })
    })
  }
  useEffect(() => {
    if (!withdrawSteerRequest) return
    void withdrawIntoDraft(withdrawSteerRequest).finally(() => onWithdrawSteerRequestDone?.())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [withdrawSteerRequest])

  // 外部 via-chat 入口预填草稿:seedText 非空 → 写入输入框(覆盖当前)+ 聚焦 + 回调清空,只消费一次。
  useEffect(() => {
    if (!seedText) return
    setDraft(seedText)
    onSeedConsumed?.()
    requestAnimationFrame(() => taRef.current?.focus())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedText])

  // 划线引用落入当前承载后，光标直接交给输入框：侧栏展开即可继续输入问题。
  useEffect(() => {
    if (!quotes.length) return
    requestAnimationFrame(() => taRef.current?.focus())
  }, [quotes.length])

  // 从工作区/笔记树/会话列表拖进来的引用 → 上方「已选择」芯片(2026-08-14 起;此前是往草稿里塞
  // 一长串 [[路径]] 文本)。消费后回调清空。
  useEffect(() => {
    if (!appendRefs?.refs.length) return
    addRefChips(appendRefs.refs.map((r) => refChipOf(r, vaultRoot || '')))
    onAppendRefsConsumed?.()
    requestAnimationFrame(() => { taRef.current?.focus(); autoGrow() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appendRefs?.seq])

  /** 把光标处那个命令词换成 text(空串=删掉),返回它的起点。
   *  命令项一律走它 —— 斜杠不再必然在开头,直接 setDraft('') 会连带抹掉用户已写好的正文。 */
  const replaceSlash = (text: string): number => {
    const span = slashSpan.current
    const start = span?.start ?? 0
    const end = span?.end ?? Infinity // 无 span(理论上不会有):退回旧行为,整份换掉
    setDraft((d) => d.slice(0, start) + text + d.slice(end))
    const caret = start + text.length
    requestAnimationFrame(() => {
      const ta = taRef.current
      // 斜杠菜单里点的项弹了确认框(开 Ultra):别在下一帧把焦点从确认框抢回输入框(creview 09-27 P1)
      if (ta) { if (!useApp.getState().feedbackOpen && !document.querySelector('[data-keep-menus]')) ta.focus(); ta.selectionStart = ta.selectionEnd = caret; setCursorPos(caret) }
    })
    return start
  }

  // 反馈通道在网页 / 手机上是 Forsion Extend 装好后才交给宿主的(宿主 feedbackChannel.ts),比输入框晚到:
  // 宿主在 window 上派 forsion:feedback-channel,斜杠表跟着重算。老宿主不派这个事件,键在启动时就定了,照旧。
  const [feedbackChannel, setFeedbackChannel] = useState(() => !!window.tangu?.submitFeedback)
  useEffect(() => {
    const sync = (): void => setFeedbackChannel(!!window.tangu?.submitFeedback)
    sync()
    window.addEventListener('forsion:feedback-channel', sync)
    return () => window.removeEventListener('forsion:feedback-channel', sync)
  }, [])

  // 光标离开命令后，草稿里的命令仍要高亮并支持整枚删除。
  const hasSlash = draft.includes('/')
  const slashItems = useMemo<SlashItem[]>(() => {
    if (!hasSlash) return []
    const close = () => { replaceSlash(''); setSlashSubMenu(null) }
    const app = useApp.getState
    const openBackgroundAgents = () => {
      const { specialEnabled } = app()
      if (window.tangu?.backendStatus && (specialEnabled.historian || specialEnabled.muse)) {
        setHint(null)
        openSpecial('agents')
      } else setHint(t('input.backgroundAgentsUnavailable'))
      close()
    }
    /** 命令名 → 本端实现。**没有条目 = 本端不露出该命令**(catalog 里声明了也不显示)。
     *  加命令:先进 tangu-agent 的 core/commandCatalog(TUI 一起吃到),再在这里补 handler。 */
    const handlers: Record<string, (() => void) | undefined> = {
      '/stop': canStop ? () => { onStop(); close() } : undefined,
      '/new': onNewSession ? () => { onNewSession(); close() } : undefined,
      '/branch': onBranch ? () => { onBranch(); close() } : undefined,
      '/compact': onCompact ? () => { onCompact(); close() } : undefined,
      '/plan': onPlanModeChange && !isChat ? () => { onPlanModeChange(!planMode); close() } : undefined,
      // 下一个新会话的模式(只在空态可选;创建后锁定)
      '/chat': onPresetChange ? () => { onPresetChange('chat'); close() } : () => { app().toast(t('input.presetLocked')); close() },
      '/work': onPresetChange ? () => { onPresetChange('work'); close() } : () => { app().toast(t('input.presetLocked')); close() },
      '/voice': onVoiceModeChange ? () => { onVoiceModeChange(!voiceMode); close() } : undefined,
      '/model': onModelChange && models?.length
        ? () => { setSlashSubMenu({ start: replaceSlash('/model ') }); setSlashIndex(0) }
        : undefined,
      '/loop': onMaxIterationsChange
        ? () => { replaceSlash('/loop '); setSlashIndex(0) }
        : undefined,
      // 验证回路仅 host 会话(引擎在本机 cwd 跑命令;沙箱会话没有本机工作区)。
      '/verify': isHost && onVerifyCommandChange
        ? () => { replaceSlash('/verify '); setSlashIndex(0) }
        : undefined,
      // 补成不带空格的「/think」:斜杠词还在,菜单保持打开并列出七档(带空格的话斜杠词就断了,菜单直接关掉 —— Codex r3a-4)
      '/think': onThinkingChange ? () => { replaceSlash('/think'); setSlashIndex(0) } : undefined,
      // /refine:插入原文让用户可补充说明,回车走普通发送——引擎检测 /refine 前缀注入复盘指令(agentLoop)。
      // 仅 host 会话(工作笔记写在本机 agent 目录,manage_harness 也是 host-only)。引擎的 refine 检测只在
      // run 开头跑,所以运行中发出的 /refine 不走 steer,由 store.send 排到本轮结束后(见 queueAfterRun)。
      '/refine': isHost ? () => { replaceSlash('/refine '); setSlashIndex(0) } : undefined,
      // 模式定死、又没有审批可调的对话没有这个菜单可开
      '/approval': modeNoMenu ? undefined : () => { setOpenMenu('mode'); close() },
      // 下面这些在桌面端等价于「打开对应面板」——TUI 里是打印一段文本,GUI 里就该跳过去。
      '/help': () => { app().openSettings('about'); close() },
      '/feedback': feedbackChannel && window.tangu?.submitFeedback ? () => { if (app().openFeedback()) close() } : undefined,
      // /btw:点选 = 补成「/btw 」等用户打问题;回车由 sendMessage 派给旁聊(裸 /btw 回车 = 只开面板)。
      '/btw': onBtw ? () => { replaceSlash('/btw '); setSlashIndex(0) } : undefined,
      '/skills': () => { app().openSettings('skills'); close() },
      '/tools': () => { app().openSettings('agents'); close() },
      '/agents': () => { app().openSettings('agents'); close() },
      '/agent': () => { app().openSettings('agents'); close() },
      '/mcp': () => { app().openSettings('mcp'); close() },
      '/plugins': () => { app().openSettings('plugins'); close() },
      // 记忆 / 技能的云端同步 2026-09-28 起在「Forsion 云端 → 云端同步」;「同步」一级页只剩远程存储(没有 Forsion 云端时落回第一页)
      '/memory': () => { app().openSettings('forsion/f-sync'); close() },
      '/config': () => { app().openSettings('general'); close() },
      '/login': window.tangu?.forsionLogin ? () => { app().openSettings('forsion'); close() } : undefined, // Forsion 账号面随 Extend 出现
      '/historian': openBackgroundAgents,
      '/muse': openBackgroundAgents,
      '/groupchat': onGroupChange && !isChat ? () => { setGroupSetupOpen(true); close() } : undefined,
      '/sessions': () => { if (panel) onNewSession?.(); else app().setActiveId(null); close() },
      '/cost': () => {
        const st = app()
        st.pushNotice(
          `${(sessionTokens ?? 0).toLocaleString()} tokens · ${t('input.ctxLabel')} ${(ctxTokens ?? 0).toLocaleString()}/${(ringWindow ?? 0).toLocaleString()}` +
            (runCost != null && costLimit != null && costLimit > 0
              ? ` · ${t('input.runCost', { used: Math.round(runCost).toLocaleString(), limit: costLimit.toLocaleString() })}`
              : ''),
        )
        close()
      },
      '/status': () => {
        const st = app()
        st.pushNotice(
          [
            `${t('input.slash.status')}`,
            `model=${modelId || '-'}`,
            `think=${thinkingLevel || 'medium'}${ctxInfo?.thinkingRequested === (thinkingLevel || 'medium') && ctxInfo.thinkingEffective && ctxInfo.thinkingEffective !== ctxInfo.thinkingRequested ? `→${ctxInfo.thinkingEffective}` : ''}`,
            // 与引擎同一公式(agentLoop:会话 → Agent 定义 → host 替我批准 / 沙箱完全放行);药丸的 approval 只画 host,沙箱缺省不在它里面
            `approval=${execConfig.approvalMode || agentDef?.approvalMode || (execConfig.execMode === 'host' ? 'auto-edit' : 'full-auto')} (${execConfig.approvalMode ? 'session' : agentDef?.approvalMode ? 'agent' : 'default'})`,
            `cwd=${execConfig.cwd || '-'}`,
            `loop=${loopCap().join(' (')})`,
            `verify=${verifyCommand || '-'}`,
            `tokens=${(sessionTokens ?? 0).toLocaleString()}`,
            `cost=${runCost != null ? Math.round(runCost).toLocaleString() : '-'}${costLimit != null && costLimit > 0 ? `/${costLimit.toLocaleString()}` : ''}`,
          ].join('\n  '),
        )
        close()
      },
      '/copy': () => { void copyLastReply(); close() },
      '/retry': () => { void retryLastMessage(); close() },
      '/export': () => { void exportSession(); close() },
    }

    const items: SlashItem[] = []
    if (canStop) {
      const stop = handlers['/stop']
      if (stop) items.push({ cmd: '/stop', desc: describe('/stop'), run: stop })
    }
    // 外部引擎接管时保留宿主入口 /new 与 /feedback；反馈始终由桌面处理。
    if (engineId) {
      if (onNewSession) items.push({ cmd: '/new', desc: describe('/new'), run: () => { onNewSession(); close() } })
      if (handlers['/feedback']) items.push({ cmd: '/feedback', desc: describe('/feedback'), run: handlers['/feedback'] })
      for (const c of engineCommands || []) {
        if (c.name.replace(/^\//, '').toLowerCase() === 'feedback' && handlers['/feedback']) continue
        items.push({
          cmd: `/${c.name}`,
          desc: c.hint ? `${c.description} · ${c.hint}` : c.description,
          run: () => { replaceSlash(`/${c.name} `); setSlashIndex(0) },
        })
      }
      return items
    }
    // 思考档位:每档一条,直接点选(比先 /think 再敲档位快)。
    if (onThinkingChange) {
      for (const lv of slashLevels) {
        items.push({
          cmd: `/think ${lv === 'low' ? 'light' : lv}`, // 低档显示名 Light(12-18);敲 /think low 回车照旧生效
          desc: `${t('input.slash.thinkDesc', { level: thinkingLabel(lv, t) })}${!ultraOn && effortChoices.level === lv ? t('input.slash.current') : ''}`,
          // 显式点一档 = 关掉 Ultra(Ultra 开着时引擎只认 max,不关的话这一下静默无效)。
          run: () => { applyThinking(lv, allowUltra ? false : undefined); close() },
        })
      }
      if (allowUltra) {
        items.push({
          cmd: '/think ultra',
          desc: `${t('pill.ultraTitle')}${ultraOn ? t('input.slash.current') : ''}`,
          run: () => { applyThinking('max', true); close() },
        })
      }
    }
    for (const c of commandsFor('desktop')) {
      // /stop 上面已单独处理。/think 留一条总入口:裸「/」只列它,选中后补成「/think 」再列七档(W-04)
      if (c.name === '/stop') continue
      const run = handlers[c.name]
      if (!run) continue
      items.push({ cmd: c.arg ? `${c.name} ${c.arg}` : c.name, desc: describe(c.name), run })
    }
    // 用户自定义命令(~/.tangu/commands/*.md):展开成普通消息发出去。
    for (const c of customCommands) {
      items.push({
        cmd: c.argHint ? `/${c.name} ${c.argHint}` : `/${c.name}`,
        desc: c.description,
        run: () => { replaceSlash(`/${c.name} `); setSlashIndex(0) },
      })
    }
    if (skills?.length) {
      for (const s of skills) {
        items.push({
          cmd: `/skill:${s.id}`,
          desc: t('input.slash.skillUse', { name: s.name }),
          run: () => { setPinnedSkills((prev) => (prev.some((p) => p.id === s.id) ? prev : [...prev, pinWithScope(s, skillScope)])); close() },
        })
      }
    }
    return items
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSlash, modeNoMenu, effortChoices, feedbackChannel, canStop, running, onStop, planMode, voiceMode, onVoiceModeChange, thinkingLevel, maxIterations, onMaxIterationsChange, verifyCommand, onVerifyCommandChange, models, modelId, skills, onPlanModeChange, onThinkingChange, onModelChange, onNewSession, onBranch, onCompact, onGroupChange, isChat, onPresetChange, engineId, engineCommands, customCommands, describe, execConfig, agentDef, sessionTokens, ctxTokens, ringWindow, runCost, costLimit, ctxInfo, !!onBtw, allowUltra, ultraOn])

  const slash = useMemo(() => {
    if (disabled || slashDismissed) return null
    const before = draft.slice(0, cursorPos)
    // 子菜单开着 → 词从锚点算起(带得动空格和参数);锚点上的字没了就自动落回普通命令词。
    if (slashSubMenu && before.startsWith('/model ', slashSubMenu.start)) {
      return { start: slashSubMenu.start, token: before.slice(slashSubMenu.start), sub: 'model' as const }
    }
    const m = slashTokenAt(draft, cursorPos)
    return m ? { ...m, sub: null } : null
  }, [draft, cursorPos, disabled, slashDismissed, slashSubMenu])
  slashSpan.current = slash ? { start: slash.start, end: cursorPos } : null

  // /model 和药丸同一套规则(12-18 模型选择器统一):不露 ID、按偏好隐藏、锁住的不能选(行上写「X 起可用」,回车 / 点击不换)
  const slashPrefs = useModelPickerPreferences()
  const slashLock = useModelLockText()
  const slashMatches = useMemo<SlashItem[]>(() => {
    if (!slash) return []
    if (slash.sub === 'model') {
      const filter = slash.token.slice('/model '.length).toLowerCase()
      return modelSlashRows(models || [], filter, modelId, t, { hidden: slashPrefs.hidden })
        .map((row) => {
          const model = models?.find((m) => m.id === row.id)
          if (slashLock.isLocked(model)) return { ...row, desc: `${row.desc} · ${slashLock.lockedNote(model)}`, run: () => {} }
          return { ...row, run: () => { onModelChange?.(row.id); replaceSlash(''); setSlashSubMenu(null) } }
        })
    }
    const q = slash.token.toLowerCase()
    // 七档 /think <档位> 只在已敲出「/th」之后才展开;裸「/」或别的前缀下只露 /think 那一条总入口,
    // 否则首屏 8 行里 7 行都是它,/new、/compact、/model 全被挤出去(W-04)。
    const levels = q.startsWith('/th')
    return slashItems.filter((it) => (levels || !it.cmd.startsWith('/think '))
      && (it.cmd.toLowerCase().startsWith(q) || (q.length > 1 && it.desc.toLowerCase().includes(q.slice(1))))).slice(0, 10)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slash, slashItems, models, modelId, slashPrefs, slashLock.cap, slashLock.trials, slashLock.now])
  // 只有真弹出来的菜单才压住 @ / [[ ——「有个斜杠词」还不够:敲 `/Users/me/[[` 时命令词一直在,
  // 但一条都匹配不上,此时该让文件引用菜单出来。
  const slashOpen = !voiceActive && !!slash && slashMatches.length > 0
  // 换了项目(含切到不选项目):旧项目独有的技能芯片清掉;全局技能的芯片不动(只看芯片记的作用域,不看清单)
  useEffect(() => { setPinnedSkills((prev) => prunePinsForScope(prev, skillScope)) }, [skillScope]) // eslint-disable-line react-hooks/exhaustive-deps
  const slashTyped = !!slash
  useEffect(() => { if (slashTyped) onSkillsWanted?.() }, [slashTyped]) // eslint-disable-line react-hooks/exhaustive-deps
  // 换了个命令词(或改了过滤词)→ 高亮回第一条,与 @ 提及同规矩;光标挪到别处的 `/` 上也不会带着旧下标。
  useEffect(() => { setSlashIndex(0) }, [slash?.start, slash?.token])

  const groupActive = !!groupChat && (groupAgents?.length || 0) >= 2
  const [mentionedProjects, setMentionedProjects] = useDraftField(draftKey, 'mentionedProjects')
  const projectMode = !!mentionProjects?.length
  const { hidden } = useAgentVisibility(agents, activeSessionId)
  const mentionPool = useMemo<NormalAgentDef[]>(() => {
    // 私聊:候选 = 项目(借 NormalAgentDef 的 slug/name/description 三个字段承载,slug = 路径;不进 delegate 池)。
    if (projectMode) return (mentionProjects || []).map((p) => ({ slug: p.path, name: p.name, description: p.path } as NormalAgentDef))
    if (!groupActive) return (agents || []).filter((a) => !a.disabled && !hidden.has(a.slug)) // 停用的不进 @ 候选
    const saved = (agents || []).filter((a) => groupAgents!.includes(a.slug))
    const seen = new Set(saved.map((a) => a.slug))
    return [...saved, ...(groupTempAgents || []).filter((a) => !seen.has(a.slug))]
  }, [hidden, groupActive, agents, groupAgents, groupTempAgents, projectMode, mentionProjects])
  const mention = useMemo(() => {
    if (disabled || slashOpen || mentionDismissed) return null
    const m = /(?:^|\s)@([^\s@]*)$/.exec(draft.slice(0, cursorPos))
    return m ? { query: m[1], start: cursorPos - m[1].length - 1 } : null
  }, [draft, cursorPos, disabled, slashOpen, mentionDismissed])
  const mentionMatches = useMemo<NormalAgentDef[]>(() => {
    if (!mention) return []
    const q = mention.query.toLowerCase()
    return mentionPool.filter((a) => !q || a.slug.toLowerCase().includes(q) || agentNames(a).some((n) => n.toLowerCase().includes(q))).slice(0, 10)
  }, [mention, mentionPool])
  const mentionActive = !voiceActive && !!mention && mentionMatches.length > 0
  useEffect(() => { setMentionIndex(0) }, [mention?.start, mention?.query])

  /** 把 [start, end) 换成 `@名字 `,并记下这次 @ 的语义(项目 / 群聊定向 / 派遣)。输入框自己的 @ 选人和资料卡的「@ 它」共用。 */
  const applyMention = (a: NormalAgentDef, start: number, end: number) => {
    const head = draft.slice(0, start)
    const before = head && !/\s$/.test(head) ? `${head} ` : head // 从外面插:前面贴着字就先空一格
    const insert = `@${agentName(a)} `
    const next = before + insert + draft.slice(end)
    setDraft(next)
    if (projectMode) setMentionedProjects((prev) => (prev.some((p) => p.path === a.slug) ? prev : [...prev, { name: agentName(a), path: a.slug }]))
    else if (groupActive) setMentionedSlug(a.slug)
    else setMentionAgents((prev) => (prev.includes(a.slug) ? prev : [...prev, a.slug]))
    const caret = before.length + insert.length
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = caret; setCursorPos(caret) }
    })
  }
  const pickMention = (a: NormalAgentDef) => {
    if (!mention) return
    applyMention(a, mention.start, cursorPos)
  }
  // 资料卡的「@ 它」(mentionAgent.ts):只认这张卡的 @ 候选里有的 Agent;私聊里 @ 的是项目,不接
  const mentionFromCard = useRef<(slug: string) => boolean>(() => false)
  mentionFromCard.current = (slug) => {
    if (projectMode || disabled || voiceActive) return false
    const a = mentionPool.find((x) => x.slug === slug)
    if (!a) return false
    if (histPos) setHistPos(0) // 算一次真编辑:退出历史召回,免得 ↓ 回原草稿后 @ 的路由状态还挂着
    // 正在打 @xx(补全开着)就替换那一段,别留下「@Al @Bob」;否则插在光标处
    const at = Math.min(cursorPos, draft.length)
    if (mention) applyMention(a, mention.start, at)
    else applyMention(a, at, at)
    return true
  }

  // ── [[ 引用:工作区文件(插入相对路径,与拖放/粘贴同契约)+ Amadeus 笔记(插入 [[绝对路径|名字]],
  //    气泡显示名字、agent 读到路径)+ 历史会话([[session:id|标题]],read_session 读)。
  //    门控拆分:菜单本身全模式可用(会话引用 host/cloud 通吃);笔记/文件候选仅 host 会话
  //    (云端/沙箱读不到本机路径)。文件候选 = listDir 惰性 BFS。
  const fileRefCtx = useMemo(() => {
    if (disabled || slashOpen || refDismissed) return null
    const m = /\[\[([^\]\n]*)$/.exec(draft.slice(0, cursorPos))
    return m ? { query: m[1], start: cursorPos - m[1].length - 2 } : null
  }, [draft, cursorPos, disabled, slashOpen, refDismissed])
  const refPickerOn = !!fileRefCtx
  useEffect(() => {
    if (!refPickerOn) { setRefCat('all'); return } // 下次打开从「全部」开始
    let live = true
    void window.tangu?.appRefs?.list().then((list) => { if (live) setAppList(list) }, () => {})
    return () => { live = false }
  }, [refPickerOn])
  useEffect(() => {
    if (!fileRefCtx || !localFs) return // 本地文件/笔记候选仅本机 host;云端 / 别的电脑上的会话只出会话候选
    if (window.amadeus) ensureAmadeusReady() // 懒引导 vault(幂等):聊天先于 Amadeus 打开时,笔记候选也在
    const root = execConfig.cwd
    // 只认 refFilesFor(已发射标记):打字使 fileRefCtx 每键变化,若依赖 refFiles 是否就绪,
    // 首次 BFS 完成前每个字符都会重复发射一整轮 BFS(listDir 风暴)。
    if (!root || refFilesFor.current === root) return
    refFilesFor.current = root
    setRefFiles(null) // 换工作区先清旧候选,避免过渡期显示上一工作区的文件
    const IGNORE = new Set(['node_modules', 'dist', 'build', 'out', 'target', '.git', '.venv', 'venv', '__pycache__'])
    const run = async (): Promise<string[]> => {
      const found: string[] = []
      const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: '', depth: 0 }]
      while (queue.length && found.length < 2000) {
        const { dir, rel, depth } = queue.shift()!
        let entries: Array<{ name: string; isDir: boolean; path: string }> = []
        try { entries = (await window.tangu?.listDir?.(dir)) || [] } catch { continue }
        for (const e of entries) {
          if (e.name.startsWith('.')) continue
          if (e.isDir) { if (depth < 8 && !IGNORE.has(e.name)) queue.push({ dir: e.path, rel: rel ? `${rel}/${e.name}` : e.name, depth: depth + 1 }) }
          else { found.push(rel ? `${rel}/${e.name}` : e.name); if (found.length >= 2000) break }
        }
      }
      return found
    }
    void run().then((list) => { if (refFilesFor.current === root) setRefFiles(list) }).catch(() => {})
  }, [fileRefCtx, execConfig.cwd, localFs])
  const vaultPages = usePageStore((s) => refPickerOn && localFs ? s.pages : null)
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const pageIcons = usePageStore((s) => refPickerOn && localFs ? s.icons : null)
  const chatSessions = useApp((s) => refPickerOn ? s.sessions : null)
  // 预填:造物 / 图像工作室 / 插件聊天往 tanguSeam 登记的来源(核心插件化 2e-8;原来这里反读那三个 store)。
  // 哪张卡该接、接几条由来源自己判(所在面板、是否可见、工程对不对)。来源一变先让本卡重渲染一拍,认领放在提交之后的
  // effect 里 —— 和原来按 store 订阅的 effect 同一时机(刚开出来的面板这时已在 DOM 里、量得到可见性)。
  const [prefillTick, bumpPrefill] = useReducer((n: number) => n + 1, 0)
  useEffect(() => subscribeComposerPrefill(bumpPrefill), [])
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const got = claimComposerPrefill({ card, sessionId: activeSessionId ?? null })
    if (!got.length) return
    const texts = got.flatMap((g) => g.texts)
    const files = got.flatMap((g) => g.attachments ?? [])
    setDraft(previous => [...(previous.trim() ? [previous] : []), ...texts].join('\n\n'))
    if (files.length) setAttachments(previous => [...previous, ...files])
    requestAnimationFrame(() => taRef.current?.focus())
  }, [prefillTick, activeSessionId]) // eslint-disable-line react-hooks/exhaustive-deps
  const refCands = useMemo<RefCand[]>(() => {
    if (!fileRefCtx || !chatSessions) return []
    // 窗口、应用在前(只在有这项能力的宿主上有);笔记、工作区文件次之,历史会话最后(与拖拽引用同契约,
    // agent 经 read_session 读)。笔记/文件仅 host(云端读不到本机路径);会话候选全模式可用。
    // 当前会话不列(引用自己无意义)。
    return [
      ...(appList?.windows ?? []).map((w): RefCand => ({ p: w.title, app: { kind: 'window', id: w.id, name: w.title }, desc: t('input.ref.windowOf', { app: w.app }) })),
      ...(appList?.apps ?? []).map((a): RefCand => ({ p: a.name, app: { kind: 'app', id: a.id, name: a.name }, desc: t(a.running ? 'input.ref.appRunning' : 'input.ref.appIdle') })),
      ...(vaultPages ? vaultPages.map((p) => ({ p, note: true as const })) : []),
      ...(localFs ? (refFiles ?? []).map((p) => ({ p })) : []),
      ...chatSessions
        .filter((s) => s.id !== activeSessionId)
        .slice(0, 300)
        .map((s) => ({ p: displaySessionTitle(s.title, t), session: { id: s.id, title: displaySessionTitle(s.title, t), summary: s.summary } })),
    ]
  }, [fileRefCtx, appList, refFiles, vaultPages, chatSessions, activeSessionId, localFs, t])
  const refCatList = useMemo(() => refCats(refCands), [refCands])
  const refCatNow: RefCat = refCatList.includes(refCat) ? refCat : 'all'
  // 文件名前缀命中 > 文件名包含 > 仅路径包含;不够 10 条再拿模糊命中补位(见 ./refRank)。
  const refMatches = useMemo<RefCand[]>(() => (fileRefCtx ? pickerMatches(refCands, fileRefCtx.query, refCatNow) : []), [fileRefCtx, refCands, refCatNow])
  // 菜单开不开看「全部」里有没有;当前分类空着时菜单留着(显示没有匹配项),不然切到空分类菜单就没了
  const refActive = useMemo(() => !voiceActive && !!fileRefCtx && (refMatches.length > 0 || pickerMatches(refCands, fileRefCtx.query, 'all').length > 0), [fileRefCtx, refCands, refMatches, voiceActive])
  const refCapRef = useCapsuleSlide<HTMLDivElement>(refActive ? refCatNow : '', refActive ? refCatList.join() : '')
  useEffect(() => { setRefIndex(0) }, [fileRefCtx?.start, fileRefCtx?.query, refCatNow])

  /** 选中一条候选 → 上方「已选择」里多一枚芯片,同时在光标处(原来打 `[[查询` 的地方)写进一段行内引用。
   *  发送时句子里那段换成 token;没写进句子的引用仍拼在正文最前面一行(见 sendMessage)。 */
  const pickRef = (c: RefCand) => {
    if (!fileRefCtx) return
    if (c.app) { insertInline({ ...appRefChipOf(c.app), inline: true }, fileRefCtx.start, cursorPos); return }
    const token = (c.session
      ? refToText({ kind: 'session', id: c.session.id, title: c.session.title }, vaultRoot || '') // [[session:id|标题]]:与拖拽同契约(session 分支不用 vaultRoot)
      : c.note && vaultRoot
      ? noteRefInsert(vaultRoot, c.p) // [[绝对路径|名字]]:气泡渲染名字,agent 读到路径
      : /\s/.test(c.p) ? `"${c.p}"` : c.p // 含空格加引号,与粘贴本机路径一致
    ).trim()
    insertInline({ token, name: c.session ? c.session.title : chipBaseName(c.p), kind: c.session ? 'session' : c.note ? 'note' : 'file', inline: true }, fileRefCtx.start, cursorPos)
  }

  // 只有本机 host 模式的会话能读取主区文件的本机路径。
  // 焦点在侧栏时主区可能没有活动标签，mainReferenceKey 会优先选前台可引用的文件。
  const followMain = localFs && autoRefFromMain && !appRef
  const mainRefKey = useWorkspace((w) => followMain ? panel?.file ?? mainReferenceKey(w.mainTabs) : null)
  const autoChip = useMemo<RefChip | null>(() => {
    if (appRef) {
      const chip = appChip(appRef)
      return autoRefOff === chip.token || refChips.some((c) => c.token === chip.token) ? null : chip
    }
    if (!mainRefKey) return null
    const notePath = mainRefKey.startsWith('note:') ? mainRefKey.slice('note:'.length) : ''
    const chip = notePath
      ? (vaultRoot ? refChipOf({ kind: 'note', path: notePath }, vaultRoot) : null)
      : fileChip(mainRefKey.slice('file:'.length))
    if (!chip || autoRefOff === chip.token) return null
    if (refChips.some((c) => c.token === chip.token)) return null // 用户已显式引过同一个 → 不重复挂
    return chip
  }, [appRef, mainRefKey, vaultRoot, autoRefOff, refChips])
  // Human Desk 的那枚排最前;与主区自动那枚 / 显式加的是同一个(token 相同)就只留一枚
  // 同主区自动那枚:只在本机 host 会话挂(别的电脑 / 云端的会话读不到本机路径)
  const liveChip = useMemo<RefChip | null>(() => (liveRef && localFs ? liveRef : null), [liveRef, localFs])
  const rawRefChips = useMemo(() => {
    const auto = autoChip && autoChip.token !== liveChip?.token ? autoChip : null
    return [...(liveChip ? [liveChip] : []), ...(auto ? [auto] : []), ...refChips]
  }, [autoChip, liveChip, refChips])
  const runChips = useMemo(() => runChipOwners(refChips), [refChips])
  const inlineRuns = useMemo(() => findRuns(draft, (run) => runChips.has(run)), [draft, runChips])
  // 认得出的斜杠命令 / 选过的 @ 提及:输入框里画成一枚(InlineRefMirror),退格整枚删(见 ./composerTokens)
  const slashNames = useMemo(() => new Set(slashItems.map((it) => it.cmd.split(' ')[0])), [slashItems])
  const pickedMentions = useMemo(() => {
    const slugs = new Set([...mentionAgents, mentionedSlug].filter(Boolean))
    return [...mentionPool.filter((a) => slugs.has(a.slug)).map((a) => agentName(a)), ...mentionedProjects.map((p) => p.name)]
  }, [mentionAgents, mentionedSlug, mentionedProjects, mentionPool])
  const tokenMarks = useMemo(() => findTokens(draft, slashNames, pickedMentions, inlineRuns), [draft, slashNames, pickedMentions, inlineRuns])
  /** 「已选择」里显示、发送时算数的引用:从 `[[` 选进来的那些,句子里的那段删光了就不算(撤销 / 粘贴回来又算上)。 */
  const allRefChips = useMemo(() => {
    const inText = new Set(inlineRuns.map((r) => runChips.get(r.name)!.token))
    const eff = rawRefChips.filter((c) => !c.inline || inText.has(c.token))
    // 你自己也引了同一篇(且还算数)→ 只留你那枚;句子里那段删掉了就不算,Human Desk 那枚照旧挂
    return liveChip && eff.some((c) => c !== liveChip && c.token === liveChip.token) ? eff.filter((c) => c !== liveChip) : eff
  }, [rawRefChips, inlineRuns, runChips, liveChip])
  /** 把草稿的 [start, end) 换成 piece,光标落在它后面。直接改文本框再把值交给 React(值相同它就不再动 DOM),
   *  光标当场就位;等下一帧再摆光标的话,这一帧里敲的字会落到错的位置(台架连打时把 `[[` 拆散过)。 */
  const spliceDraft = (start: number, end: number, piece: string): void => {
    const ta = taRef.current
    if (!ta) { setDraft(draft.slice(0, start) + piece + draft.slice(end)); return }
    ta.focus()
    ta.setRangeText(piece, start, end, 'end')
    setDraft(ta.value)
    setCursorPos(start + piece.length)
  }
  /** 把一条引用写进草稿的 [start, end) 处(顺手挂进「已选择」),光标落在它后面。 */
  const insertInline = (chip: RefChip, start: number, end: number, keepText = false): void => {
    // 段名:这条引用以前写进过句子就沿用,否则挑一个没人占的(同名的另一条已经占了名字 → 接不可见字符区分)
    const run = refChips.find((c) => c.token === chip.token)?.run || freeRunName(chip.name, (r) => runChips.has(r))
    // 挑不出段名(名字是空的 / 同名的太多)→ 只进「已选择」,句子里不留东西:`[[` 那段触发词照删;
    // keepText(Shift+点击)时 [start, end) 是用户自己选中的字,不能白白删掉
    addRefChips([run ? { ...chip, run } : { token: chip.token, name: chip.name, kind: chip.kind, appRef: chip.appRef }])
    if (run || !keepText) spliceDraft(start, end, run ? inlineRun(run) + ' ' : '')
  }
  /** 把一段行内引用整段删掉(退格 / Delete 挨着它时)。 */
  const removeRun = (start: number, end: number): void => spliceDraft(start, end, '')

  /** override = 实时对话直接发的转写文本(不读也不清草稿)。返回这次发送的 promise(accepted);没发出去返回 undefined。
   *  opts.newTopic = 运行中「另起话题」(只在 running 时往下带;没在跑就是普通发送)。 */
  const sendMessage = (override?: string, opts?: { newTopic?: boolean }): Promise<boolean> | undefined => {
    if (voiceActive && override === undefined) return
    // 行内引用段先换成 token 再 trim:段两头的边界空格属于空白字符,先 trim 会把开头 / 结尾那一段拆坏。
    // override(实时转写)不读草稿,草稿里的段不算。
    const inlined = override == null
      ? expandRuns(draft, (run) => { const chip = runChips.get(run); return chip && inlineTokenOf(chip, isHost ? execConfig.cwd : undefined) })
      : null
    const text = (override ?? inlined!.text).trim()
    // 斜杠命令只认键盘草稿:实时转写(override)一律当普通消息发,不执行本地命令(Codex 评审 09-17)
    const cmd = override == null ? text : ''
    const feedbackMatch = /^\/feedback(?:\s+([\s\S]*))?$/i.exec(cmd)
    if (feedbackMatch && window.tangu?.submitFeedback) {
      if (useApp.getState().openFeedback(feedbackMatch[1]?.trim())) {
        setDraft('')
      }
      return
    }
    // /btw [问题](别名 /side):旁聊。运行中也走这里,不会变成 steer;输入框挂着的引用一并交给旁聊并摘掉。
    const btwMatch = /^\/(?:btw|side)(?:\s+([\s\S]*))?$/i.exec(cmd)
    if (btwMatch && onBtw) {
      onBtw(btwMatch[1]?.trim() || undefined, composeQuotes(quotes, quoteNotes).trim() || undefined) // 回应一起带过去,别丢
      if (quotes.length) onClearQuote?.()
      setDraft('')
      return
    }
    // 只挂引用不写字也算一条消息:芯片化之前拖引用会往草稿塞文本,所以「拖完直接回车」是能发的;
    // 不放行的话按回车毫无反应 = 哑火(评审 M2)。斜杠命令那几段都要求 text,故只在这之后判空。
    if (!text && !allRefChips.length && !quotedNote && !pastes.length && !elements.length) return // 引用卡带了回应也算写了话;只挂了网页元素也能发
    // /compact [focus]:带关注点时不能走弹层菜单(那条只认裸命令),在这里直接派发
    const compactMatch = /^\/compact(?:\s+([\s\S]+))?$/i.exec(cmd)
    if (compactMatch && onCompact) {
      onCompact((compactMatch[1] || '').trim() || undefined)
      setDraft('')
      return
    }
    const loopMatch = /^\/loop(?:\s+(\d+|off|default|reset))?$/i.exec(cmd)
    if (loopMatch && onMaxIterationsChange) {
      if (loopMatch[1] && /^\d+$/.test(loopMatch[1])) {
        const n = Math.max(1, parseInt(loopMatch[1], 10))
        onMaxIterationsChange(n)
        setHint(t('input.slash.loopSet', { n }))
      } else if (loopMatch[1]) {
        onMaxIterationsChange(null)
        setHint(t('input.slash.loopCleared', { current: loopCap(null)[0] }))
      } else {
        setHint(t('input.slash.loop', { current: loopCap()[0] }))
      }
      setDraft('')
      return
    }
    // /verify <命令|off>:设/清本会话验证命令(收尾闸门;引擎收尾前自动跑,不绿不许收)。
    const verifyMatch = /^\/verify(?:\s+([\s\S]+))?$/i.exec(cmd)
    if (verifyMatch && isHost && onVerifyCommandChange) {
      const arg = (verifyMatch[1] || '').trim()
      if (!arg) {
        setHint(t('input.slash.verifyUsage', { current: verifyCommand || t('input.slash.verifyNone') }))
      } else if (/^(off|clear|关闭)$/i.test(arg)) {
        onVerifyCommandChange('')
        setHint(t('input.slash.verifyCleared'))
      } else {
        onVerifyCommandChange(arg)
        setHint(t('input.slash.verifySet', { cmd: arg }))
      }
      setDraft('')
      return
    }
    if (onVoiceModeChange && /^\/(voice|text)$/i.test(cmd)) {
      const on = /^\/voice$/i.test(text)
      onVoiceModeChange(on)
      setHint(on ? t('input.slash.voiceOnHint') : t('input.slash.voiceOffHint'))
      setDraft('')
      return
    }
    // /think|/effort <档位>:敲完回车直接生效(菜单点选之外的键盘路径)。
    const thinkMatch = /^\/(?:think|effort)(?:\s+(\S+))?$/i.exec(cmd)
    if (thinkMatch && onThinkingChange) {
      // 低档显示名是 Light(12-18),存值仍是 low:`/think light` 认成 low,`/think low` 照旧
      const lv = thinkingFromTyped(thinkMatch[1] || '') as NonNullable<AgentConfig['thinkingLevel']>
      if (allowUltra && (lv as string) === 'ultra') {
        // 弹了确认框就不报「已设为」:还没生效,确认框本身就是反馈
        if (applyThinking('max', true)) setHint(t('input.slash.thinkSet', { level: t('pill.ultra') }))
      } else if (THINKING_LEVELS.includes(lv)) {
        // Explicit typed preferences can outlive this model. Suggestions only show effective stops.
        applyThinking(lv, allowUltra ? false : undefined)
        const next = thinkingChoices(thinkingModel, lv)
        setHint(next.adjusted ? t('pill.adjustedEffort', { level: thinkingLabel(lv, t), actual: thinkingLabel(next.level, t) })
          : t('input.slash.thinkSet', { level: thinkingLabel(lv, t) }))
      } else if (effortChoices.fixed && !allowUltra) {
        setHint(t('pill.fixedEffort'))
      } else {
        setHint(t('input.slash.thinkUsage', { levels: [...slashLevels.map((l) => (l === 'low' ? 'light' : l)), ...(allowUltra ? ['ultra'] : [])].join('|') }))
      }
      setDraft('')
      return
    }
    const newTopic = running && opts?.newTopic ? { newTopic: true } : undefined
    const sentKey = draftKey
    let heldKey = sentKey
    const promote = (id: string) => {
      heldKey = panel ? panelDraftKey(panel.key, id) : id
      moveDraftSend(sentKey, heldKey, panel ? id : undefined)
    }
    const options = mk ? { ...newTopic, make: mk.make } : newTopic
    // A panel can send exactly the same text as another document or the main view.
    // Match its first send by request, even if the original composer is gone.
    const sendOpts = panel ? {
      ...options, panelDraftKey: draftKey,
      onPanelCreated: sessionId ? undefined : (id: string) => {
        promote(id)
        panel.created(id)
      },
    } : options
    const sendTyped: typeof onSend = (...args) => {
      if (!chatCallId) return onSend(...args)
      postCallEvent({ kind: 'typed', sessionId: chatCallId })
      const failed = () => postCallEvent({ kind: 'typed', sessionId: chatCallId, failed: true })
      return onSend(...args).then(accepted => {
        if (!accepted) failed()
        return accepted
      }, error => { failed(); throw error })
    }
    // 用户自定义命令:服务端展开($ARGUMENTS/$1..$9)后当普通消息发出去。
    const customMatch = /^\/([a-z0-9][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(cmd)
    if (customMatch && customCommands.some((c) => c.name === customMatch[1].toLowerCase())) {
      const name = customMatch[1].toLowerCase()
      const args = customMatch[2] || ''
      if ((activityReply || panel) && (disabled || uploadGate)) return
      if (!activityReply && !panel) setDraft('')
      return expandCustomCommand(homeTarget(), name, args)
        .then((expanded) => sendTyped(expanded, [], [], undefined, undefined, sendOpts))
        .then(accepted => {
          if (accepted && (activityReply || panel)) setDraftField(heldKey, 'text', current => current === draft ? '' : current)
          return accepted
        })
        .catch((e: any) => { setHint(String(e?.message || e)); return false })
    }
    if (disabled || uploadGate || cardingRef.current) return // 附件还在读 / 传,或传失败:底排那句话说了为什么,发送键也灰着
    // 描述照原文:不发消息,直接出一张没拍的视频单。没建成时字和图都还在输入框里。
    if (mk?.verbatim && override === undefined) {
      if (refChips.length || quotes.length || elements.length || wsFiles.length || pinnedSkills.length) { setHint(t('make.verbatimExtras')); return }
      const key = draftKey, shown = attachments.filter((a) => !isLeaving(a))
      cardingRef.current = true
      setCarding(true); setHint(null)
      return mk.createCard(composePastes(text, pastes), shown.slice(0, mk.room)).then(() => {
        release(shown)
        const later = (useComposerDrafts.getState()[key]?.attachments ?? []).filter((a) => !shown.includes(a) && !isLeaving(a))
        clearDraft(key, false, draft)
        if (later.length) setDraftField(key, 'attachments', later)
        requestAnimationFrame(autoGrow)
        return true
      }, (e) => { setHint(sayVideo(e)); return false }).finally(() => { cardingRef.current = false; setCarding(false) })
    }
    // 通话中:纯文字送进电话(实时模型听到、用语音回);带附件 / 引用 / 技能的照常交给 Tangu。
    // Mini 没确认(崩了 / 刚挂)就改走普通发送并提示 —— 打的字不能丢。override(兜底重发、听写)不再进这条。
    if (inCall && !override && text && text.length <= CALL_TEXT_MAX && !attachments.length && !wsFiles.length && !allRefChips.length && !quotes.length && !pastes.length && !elements.length && !pinnedSkills.length) {
      setDraft(''); setHistPos(0); setHint(null)
      return sendTextToCall(activeSessionId!, text).then(async (ok) => {
        if (ok) return true
        const sent = (await Promise.resolve(sendMessage(text)).catch(() => false)) ?? false // 普通路径会先清提示,所以发完再提示
        if (sent) setHint(t('livecall.textFallback'))
        else setDraft((d) => d || text) // 两条路都没送出去:字还给输入框(期间又打了新字就不覆盖)
        return sent
      })
    }
    const quoted = composeQuotes(quotes, quoteNotes)
    // 「已选择」芯片 → 正文最前面的一行引用 token。行内位置在芯片化之后不再存在,统一前置(= 上下文在前)。
    // 句子里已经写了的引用不再进这一行(否则模型看到两遍、气泡也画两遍)。
    const leadChips = allRefChips.filter((c) => !(c.run && inlined?.used.has(c.run)))
    const refs = leadChips.length ? leadChips.map((c) => c.token).join(' ') + '\n' : ''
    const shownAtts = attachments.filter((a) => !isLeaving(a))
    const sentAtts = mk ? shownAtts.slice(0, mk.room) : shownAtts // 放不下的那几张,参数行里已经说了会拿掉
    const allAttachments = [...sentAtts, ...elementImages(elements)]
    if (elements.some(el => el.canvas) && (allAttachments.length > creationTools.MAX_ATTACHMENTS || allAttachments.reduce((n, a) => n + a.data.length, 0) > creationTools.TOTAL_B64_BUDGET)) {
      setHint(t('input.creationLimit'))
      return
    }
    const outgoing = composeOutgoing(refs, quoted, composeElements(composePastes(text, pastes), elements, sentAtts.length))
    if (outgoing.length > MAX_INPUT_CHARS) {
      setHint(t('input.tooLong', { len: outgoing.length.toLocaleString(), max: MAX_INPUT_CHARS.toLocaleString() }))
      return
    }
    setHint(null)
    const mentions = projectMode
      ? { mentionProjects: (() => { const live = mentionedProjects.filter((p) => outgoing.includes(`@${p.name}`)); return live.length ? live : undefined })() } // 用户删掉了 @项目 文本就不再派遣
      : groupActive
        ? { priorityAgent: mentionedSlug || undefined }
        : { mentionAgents: mentionAgents.length ? mentionAgents : undefined }
    // 返回这次发送的 promise:实时对话据此判断「上一句还在途中」(键盘/按钮调用方忽略返回值)。
    // 清的是**发出时**那个会话的草稿:新对话的第一句发到一半会话才建出来,输入框那时已经换到新会话上了,
    // 所以会话一建好,这份草稿就连同「发送中」一起挪过去(heldKey),引擎确认之前字还在眼前。
    const known = !panel && (sentKey === NEW_CHAT_DRAFT || sentKey === draftScope) ? new Set(useApp.getState().sessions.map((x) => x.id)) : null
    noteSend(outgoing, taRef.current) // 发送动效:气泡从这一行升上去(sendFlight.ts)
    announceSend('press', sentKey, taRef.current) // 空对话居中的那一块此刻落底(freshLayout.ts / EmptyState2)
    const sentWs = wsFiles.filter((a) => !isLeaving(a))
    const toUpload = sentWs.filter((a) => !isInWorkspace(a)) // 已经传进工作区的不再传
    if (toUpload.length) setSendingFiles(toUpload)
    // 实时转写(override)发的不是输入框里的字,那份草稿留在原处。
    const unwatch = known && override == null ? awaitSession(outgoing, promote) : undefined
    return sendTyped(outgoing, allAttachments, toUpload, pinnedSkills.map((s) => s.id), mentions, sendOpts).finally(() => { unwatch?.(); setSendingFiles(null) }).then((accepted) => {
      if (accepted) release([...shownAtts, ...sentWs])
      if (!accepted) {
        dropSend(outgoing)
        announceSend('drop', sentKey, taRef.current)
        // 新对话的第一句没发出去,而输入框已经换到刚建的会话上:那份输入跟过去,留在眼前可以重发(那边有草稿就不动)。
        // 只认发送前还不存在的会话 —— 用户途中自己切去了别的会话,就不往那里塞,那份留在新对话里。
        const shown = draftKeyRef.current
        if (known && heldKey === sentKey && shown !== sentKey && !known.has(shown)) moveDraft(sentKey, shown)
        return false
      }
      announceSend('sent', sentKey, taRef.current)
      if (!override && draftKeyRef.current === heldKey) fadeOutDraft(taRef.current) // 输入框里的字上移淡出,再清空
      // 发送途中又加进来的附件不跟着这条清掉(它们不在这次发出去的里面)
      const sent = new Set([...shownAtts, ...sentWs])
      const cur = useComposerDrafts.getState()[heldKey]
      const keep = (list: Attachment[] = []) => list.filter((a) => !sent.has(a) && !isLeaving(a))
      const lateAtts = keep(cur?.attachments), lateWs = keep(cur?.wsFiles)
      clearDraft(heldKey, !!override, draft, elements, panel ? { quotes, notes: quoteNotes, chips: refChips } : undefined) // 引用里自动那条不在草稿里 —— 它是 activePage 的派生量,下一条消息照旧自动挂上
      if (lateAtts.length) setDraftField(heldKey, 'attachments', lateAtts)
      if (lateWs.length) setDraftField(heldKey, 'wsFiles', lateWs)
      if (!override) { setHistPos(0); nativeHaptic('tick') } // 手机:自己发出去的那一下给个轻震(桌面 / 网页无宿主,空操作)
      // clearDraft removed only the panel references that were sent.
      if (!panel) onClearQuote?.()
      requestAnimationFrame(autoGrow)
      return true
    })
  }
  const submitDraft = (opts?: { newTopic: boolean }) => {
    if (disabled) return // 能打字但不能发时按回车:本地斜杠命令也不执行,草稿原样留着
    void sendReplyOnce(draftKey, () => sendMessage(undefined, opts))
  }
  const send = () => submitDraft()
  const sendNewTopic = () => submitDraft({ newTopic: true })
  // 菜单项点下去时要用那一刻的 sendMessage(附件读完了、草稿改过了),不是开菜单那一刻闭包里的(Codex 11-08)
  const sendLatest = useRef({ send, sendNewTopic })
  sendLatest.current = { send, sendNewTopic }

  // ── 运行中发送键:右键 / 长按(≥500ms)出「插话 / 另起话题」两项(11-08 P2-C)。菜单走共用的 ContextMenu(portal 到 body,
  // 安卓有原生半屏宿主时自动换成原生菜单)。长按出了菜单,松手后跟来的那一下 click 不再发(否则菜单出来的同时已经插话了)。
  const [sendMenu, setSendMenu] = useState<CtxMenu>(null)
  const longPress = useRef<{ timer: number; fired: boolean }>({ timer: 0, fired: false })
  const clearLongPress = (): void => { if (longPress.current.timer) { window.clearTimeout(longPress.current.timer); longPress.current.timer = 0 } }
  useEffect(() => () => clearLongPress(), [])
  useEffect(() => { if (!running) { clearLongPress(); setSendMenu(null) } }, [running])
  const inDm = !!dm
  useEffect(() => { if (inDm) { clearLongPress(); setSendMenu(null) } }, [inDm]) // 换进私聊:开着的「另起话题」菜单不能带进来
  const openSendMenu = (el: HTMLElement): void => {
    if (disabled || uploadGate || draftSending) return // 发送键灰着时不出菜单
    const r = el.getBoundingClientRect()
    setSendMenu({
      x: r.right, y: r.bottom + 6, anchorTop: r.top - 6, prefer: 'above', alignEnd: true, className: 't2c-send-menu', source: el,
      items: [
        { label: t('input.sendMenu.steer'), detail: t('input.sendMenu.steerDesc'), icon: <CornerDownRight size={14} />, shortcut: '↵', run: () => sendLatest.current.send() },
        { label: t('input.sendMenu.newTopic'), detail: t('input.sendMenu.newTopicDesc'), icon: <Split size={14} />, shortcut: isMacPlatform() ? '⌘↵' : 'Ctrl+↵', run: () => sendLatest.current.sendNewTopic() },
      ],
    })
  }
  const runningSendProps = dm ? { onClick: (): void => send() } : {
    // 只吞「长按出菜单后松手」跟来的那一下指针 click;键盘激活(detail === 0)照常发(Codex 11-08)
    onClick: (e: React.MouseEvent<HTMLButtonElement>): void => {
      const swallow = longPress.current.fired && e.detail !== 0
      longPress.current.fired = false
      if (!swallow) send()
    },
    // stopPropagation:触屏长按时计时器先开了菜单,随后的原生 contextmenu 冒到 window 会被菜单当「点外面」关掉(同一批更新里 null 胜出)
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>): void => { e.preventDefault(); e.stopPropagation(); clearLongPress(); openSendMenu(e.currentTarget) },
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>): void => {
      longPress.current.fired = false
      clearLongPress()
      if (e.button !== 0) return
      const el = e.currentTarget
      longPress.current.timer = window.setTimeout(() => { longPress.current.timer = 0; longPress.current.fired = true; openSendMenu(el) }, 500)
    },
    onPointerUp: clearLongPress, onPointerLeave: clearLongPress, onPointerCancel: clearLongPress,
  }

  const pickFiles = async (files: ArrayLike<File> | null) => {
    if (!files) return
    const key = draftKey // 读盘是异步的:途中切了会话,图仍归发起时那份草稿
    const next: File[] = []
    const skipped: string[] = []
    for (const f of Array.from(files)) {
      if (!imageMimeForFile(f)) { skipped.push(t('input.skip.notImage', { name: f.name })); continue }
      if (f.size > MAX_ATTACH_BYTES) { skipped.push(t('input.skip.tooBig', { name: f.name, mb: String(Math.round(MAX_ATTACH_BYTES / 1024 / 1024)) })); continue }
      next.push(f)
    }
    setHint(skipped.length ? t('input.skip.imageHint', { items: skipped.join(t('composer2.listSep')) }) : null)
    for (const f of next) addDraftFile(key, 'attachments', f, null) // 先出磁贴(本地预览),后台读;读完前发送键灰着
  }

  const pickWsFiles = async (files: ArrayLike<File> | null) => {
    if (!files) return
    const next: File[] = []
    const skipped: string[] = []
    for (const f of Array.from(files)) {
      if (f.size > MAX_WS_BYTES) { skipped.push(t('input.skip.tooBig', { name: f.name, mb: String(Math.round(MAX_WS_BYTES / 1024 / 1024)) })); continue }
      next.push(f)
    }
    for (const f of next) if (!addDraftFile(draftKey, 'wsFiles', f, uploadSessionId)) skipped.push(t('input.skip.sameName', { name: f.name })) // 会话已在:立刻传进工作区,传完才能发
    setHint(skipped.length ? t('input.skip.simple', { items: skipped.join(t('composer2.listSep')) }) : null)
  }

  /** OS 文件落下:图片另进图片附件(edit_image 只认附件)。host 照旧给每个文件出路径芯片 —— 只拖不打字也能发,
   *  附件超过 8 张时多出来的图也还有路径;非 host 其余文件上传成工作区附件。 */
  const onFilesDrop = (fileList: FileList): void => {
    const files = Array.from(fileList)
    const { images, rest } = splitDroppedFiles(files)
    if (images.length) void pickFiles(images)
    if (localFs && window.tangu?.getPathForFile) {
      const paths = files
        .map((f) => { try { return window.tangu!.getPathForFile!(f) } catch { return '' } })
        .filter(Boolean)
      if (paths.length) {
        addRefChips(paths.map(fileChip)) // 上方「已选择」芯片,不再往输入框里塞一串裸路径
        requestAnimationFrame(() => { taRef.current?.focus(); autoGrow() })
        return
      }
    }
    if (rest.length) void pickWsFiles(rest)
  }
  const filesDropRef = useRef(onFilesDrop)
  filesDropRef.current = onFilesDrop

  // 落区 = **整个聊天区**(与侧栏拖引用同一片,见 ChatView 的 refdrop),不用瞄准输入框。
  useEffect(() => {
    const card = cardRef.current
    return card ? bindFilesDropZone(card, (f) => filesDropRef.current(f), setDragOver) : undefined
  }, [])

  /** Web / 云端回退：一个系统文件选择动作里，图片仍进 vision 附件，其余文件仍进工作区附件。 */
  const pickMixedFiles = async (files: FileList | null): Promise<void> => {
    if (!files?.length) return
    const images = Array.from(files).filter((f) => imageMimeForFile(f))
    const others = Array.from(files).filter((f) => !imageMimeForFile(f))
    if (images.length) {
      const dt = new DataTransfer()
      images.forEach((f) => dt.items.add(f))
      await pickFiles(dt.files)
    }
    if (others.length) {
      const dt = new DataTransfer()
      others.forEach((f) => dt.items.add(f))
      await pickWsFiles(dt.files)
    }
  }
  // 外部交来的一份内容(seedShare):取走即清。桌面上没有人交,这段是空转。
  useEffect(() => {
    if (!seedShare) return
    const share = takeSeedShare?.()
    if (!share) return
    if (share.text) setDraft((d) => (d.trim() ? `${trimDraftEnd(d)}\n\n${share.text}` : share.text))
    if (share.files.length) {
      const dt = new DataTransfer()
      share.files.forEach((f) => dt.items.add(f))
      void pickMixedFiles(dt.files)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedShare])

  /** Electron 原生「文件或文件夹」：文件读成原有附件格式；文件夹与超大文件保留为路径引用。 */
  const pickHostPaths = async (items: Array<{ path: string; isDirectory: boolean }>): Promise<void> => {
    const nextImages: Attachment[] = []
    const nextFiles: Attachment[] = []
    const nextRefs: RefChip[] = []
    for (const item of items) {
      if (item.isDirectory) { nextRefs.push(folderChip(item.path)); continue }
      try {
        const file = await window.tangu?.readHostFile?.(item.path)
        if (!file || file.tooLarge) { nextRefs.push(fileChip(item.path)); continue }
        const mimeType = imageMimeForFile({ name: item.path, type: file.mimeType }) || file.mimeType
        const attachment = { name: chipBaseName(item.path), mimeType, data: file.content, size: file.size }
        if (mimeType.startsWith('image/') && file.size <= MAX_ATTACH_BYTES) nextImages.push(attachment)
        else if (file.size <= MAX_WS_BYTES) nextFiles.push(attachment)
        else nextRefs.push(fileChip(item.path))
      } catch {
        // 路径仍是有效上下文；读盘失败不该让用户刚选的文件无声消失。
        nextRefs.push(fileChip(item.path))
      }
    }
    if (nextImages.length) setAttachments((prev) => [...prev, ...nextImages])
    const dup = nextFiles.filter((a) => !addDraftFile(draftKey, 'wsFiles', a, uploadSessionId)).map((a) => t('input.skip.sameName', { name: a.name }))
    if (dup.length) setHint(t('input.skip.simple', { items: dup.join(t('composer2.listSep')) }))
    if (nextRefs.length) addRefChips(nextRefs)
  }

  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    card.setAttribute(MENTION_TARGET_ATTR, '')
    const onMention = (e: Event): void => { if (mentionFromCard.current((e as CustomEvent<{ slug: string }>).detail?.slug || '')) e.preventDefault() }
    card.addEventListener(MENTION_AGENT_EVENT, onMention)
    return () => { card.removeEventListener(MENTION_AGENT_EVENT, onMention); card.removeAttribute(MENTION_TARGET_ATTR) }
  }, [])

  // 「引用刚才在用的窗口」(默认左右 ⌘ / Ctrl 同按,可改,见 appRefCommand.ts):命令找到可见的那张输入卡,把引用送到这里挂进「已选择」,截图随后当图片附件。
  useEffect(() => {
    const card = cardRef.current
    if (!card || !window.tangu?.appRefs) return
    ensureAppRefCommand()
    card.setAttribute(APPREF_TARGET_ATTR, '')
    const onRef = (e: Event): void => {
      const { ref, image } = (e as CustomEvent<AppRefDelivery>).detail
      const chip = appRefChipOf(ref)
      const key = draftKeyRef.current
      addRefChips([chip])
      requestAnimationFrame(() => taRef.current?.focus())
      // 那扇窗口的截图后到:当图片附件挂上(同 ChatGPT);截不到 / 太大就只留引用。
      // 只挂回按下时那份草稿,且那条引用还在 —— 期间切了会话、已经发出去、或把引用删了,迟到的图就丢掉,不串到别处
      void image?.then((shot) => {
        const size = shot ? Math.floor(shot.data.length * 3 / 4) : 0
        if (!shot || size > MAX_ATTACH_BYTES || !useComposerDrafts.getState()[key]?.refChips.some((c) => c.token === chip.token)) return
        setDraftField(key, 'attachments', (prev) => [...prev, { name: `${ref.name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'window'}.jpg`, mimeType: shot.mimeType, data: shot.data, size }])
      })
    }
    card.addEventListener(APPREF_EVENT, onRef)
    return () => { card.removeEventListener(APPREF_EVENT, onRef); card.removeAttribute(APPREF_TARGET_ATTR) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- addRefChips 的写入口是稳定的(useDraftField 按当前草稿键写)

  // 内置浏览器点选的元素(elementPick.ts):浏览器视图找到落点输入卡,把元素送到这里挂成磁贴。截图超过附件上限就只留文字。
  // focusin 记「最近用过」:屏上同时有几张输入卡时,元素进最近用过的那张。听整个输入区:卡上方的图片 / 视频参数也算在用这张。
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    card.setAttribute(ELEMENT_TARGET_ATTR, '')
    const onUse = (): void => markComposerUsed(card)
    const onPick = (e: Event): void => {
      const pick = (e as CustomEvent<ElementPick>).detail
      if (!pick?.id) return
      const image = pick.image && pick.image.size <= MAX_ATTACH_BYTES ? pick.image : null
      setDraftField(draftKeyRef.current, 'elements', (prev) => (prev.some((x) => x.id === pick.id) ? prev : [...prev, { ...pick, image }]))
      markComposerUsed(card)
      requestAnimationFrame(() => taRef.current?.focus())
    }
    const area = card.closest<HTMLElement>('.t2c-inner') ?? card
    area.addEventListener('focusin', onUse)
    card.addEventListener(ELEMENT_EVENT, onPick)
    return () => { area.removeEventListener('focusin', onUse); card.removeEventListener(ELEMENT_EVENT, onPick); card.removeAttribute(ELEMENT_TARGET_ATTR) }
  }, [])

  const addContentReference = (ref: AddContentReference): void => {
    addRefChips([ref.kind === 'view' ? viewChip(ref.type, ref.title) : refChipOf(ref, vaultRoot || '')])
    requestAnimationFrame(() => taRef.current?.focus())
  }

  const [rulesOpen, setRulesOpen] = useState(false)
  // 订阅而非 getState() 快照:cfg(token/backendUrl)刷新时弹层要跟着拿到新的
  const liveCfg = useApp((s) => s.cfg)
  const setApproval = (m: NonNullable<AgentConfig['approvalMode']>) => {
    onExecConfigChange({ execMode: 'host', approvalMode: m, cwd: execConfig.cwd })
    setOpenMenu(null)
  }

  // 能打电话:选了实时模型、有地方放通话卡(桌面 = Mini 窗;手机 = 页面顶上那一条),且暂时只在普通模式
  // (10-02 用户定:计划 / 团队 / Chat 预设 / 外部引擎会话都不给,与 modeLabel 同源判定)
  const callable = !!realtimeModel && liveOwnerResolved && (!!window.tangu?.openMini || phoneCall) && !(planMode && !isChat) && !groupActive && !isChat && !engineId
  const curApproval = APPROVALS.find((a) => a.id === approval) || APPROVALS[1]
  // 药丸写模式名(B2,12-18):「任务」,计划开着「任务 · 计划」,团队「团队 · N 人」(团队算模式);审批档不再写字,改成文字后面一颗小图标(只 host)。
  // isChat 不出药丸(showModeChip),这里的 Chat 分支只给原生半屏 hub 的 detail 兜底。
  // 插件加的模式(闸开着、装着才有):当前会话是插件模式时药丸写它的名字;装不上了写「不可用」
  const activePluginMode = activeSessionMode && isPluginModeId(activeSessionMode) ? pluginModes.find((m) => m.id === activeSessionMode) ?? null : undefined
  // 插件升级后声明变了:引擎不再接着跑这条(指纹对不上),药丸改成「模式已更新 · 另开」,点了另开一条同模式的会话
  const pluginModeStale = !!activePluginMode && !!activeModeCfg && activeModeCfg.modeFingerprint !== activePluginMode.fingerprint
  // 官方插件的不用另开:在这条对话里换到新版本(ModeContinue)
  const modeContinue = useModeContinue(activeSessionId, pluginModeStale && activePluginMode?.official ? activePluginMode : null, activeModeCfg?.modeGrant, !!running)
  const modeLabel = pluginModeStale ? t(activePluginMode?.official ? 'modeContinue.pill' : 'input.mode.updated')
    : activePluginMode !== undefined ? (activePluginMode ? (locale === 'zh' ? activePluginMode.name.zh : activePluginMode.name.en) : t('input.mode.unavailable'))
    : isChat ? t('input.presetChat')
    : groupActive ? `${t('input.teamMode')} · ${t('group.modeLabel', { n: groupAgents!.length })}`
    : planMode ? `${t('input.normalWork')} · ${t('input.pillPlan')}`
    : t('input.normalWork')
  // 没有菜单、也没有「已更新」要处理:药丸只是个名字
  const modeFixed = modeNoMenu && !pluginModeStale
  const modeTitle = modeFixed ? t('input.mode.locked', { name: modeLabel }) : isHost ? `${modeLabel} · ${t(curApproval.key)}` : modeLabel
  const ModeIcon = (activePluginMode && chatModeIcon(activePluginMode.id)) || Bot
  // 「完全放行」药丸整颗染风险色(U-07):药丸上总带着审批小图标,计划 / 团队下生效的也是这一档,一样染。
  const dangerPill = !isChat && isHost && curApproval.id === 'full-auto'
  // Chat 是轻量对话，不露出 Work 才需要的计划/群聊/审批模式入口。
  // 私聊没有模式药丸(B2 + 私聊聊天化方案 A):计划走 /plan,团队在「＋」里,审批在头像资料卡
  const showModeChip = !isChat && !dm && (!!onPlanModeChange || isHost || !!onGroupChange || !!onAgentSwitch)

  const currentEngine = (engines || []).find((e) => e.id === engineId)
  const engineLabel = currentEngine?.name || t('input.engineDefault')
  const isEngine = !!engineId
  const pickerPrefs = useModelPickerPreferences()
  const modelPillGroups = useMemo<ModelPillGroup[]>(() => isEngine
    ? [{ label: engineLabel, options: engineModels || [] }]
    : groupModelsByProvider(models || [], pickerPrefs).map((g) => ({
        key: g.key, label: g.provider, source: g.source,
        options: g.models.map((m) => ({ ...m, description: `${m.provider} · ${m.id}` })),
      })), [isEngine, engineLabel, engineModels, models, pickerPrefs])
  const showModelPill = isEngine || !!onModelChange || !!onThinkingChange
  // ── 手机(原生外壳)的输入卡(2026-10-10 用户定):发送键在输入框右边,底排只剩 + / 模型 / 麦克风;模型药丸不带图标。
  // 模式不再单独占一颗药丸:点模型药丸出一张原生菜单,模型 / 思考档位 / 模式各一行,点进去是各自的选项页(ModelPill 的 hub)。
  // ⚠️ 不能有「模式点不到」的状态:原生菜单出不来(没有宿主、宿主拒了、目录太大放不下)、或模型药丸点不开
  // (输入区停用、外部引擎没有可选模型)时,模式药丸照旧在,两颗药丸各走各的老路。
  // ponytail: 原生菜单失败过一次,这张输入卡就一直留着模式药丸(不自动再试,重新挂载才恢复)—— 目录太大那种会一直失败,
  // 自动再试只会让药丸每换一次会话闪一回;真有「偶发失败后想恢复」的报告,再按会话重置 hubFailed。
  const phoneCard = useNativeChromeInstalled()
  // 快捷动作窄排:按输入卡自己的宽度(分屏里的窄列也算);手机的卡不量宽,退到窗口宽
  const quickNarrow = layout.compact || (phoneCard && narrowQuick)
  const [hubFailed, setHubFailed] = useState(false)
  const hubOn = phoneCard && !!nativeSheetPresenter() && !hubFailed
  const modeMerged = hubOn && showModeChip && showModelPill && !disabled && !(isEngine && !engineModels?.length)
  // ── 模式菜单条目的唯一一份:Web 菜单(下方 JSX)与 Android 原生半屏(lcl nativeSheet 可选宿主)都从这里渲染。
  // ⚠️ 审批档是安全相关设置:两种呈现走同一个 setApproval、同一份 APPROVALS(原生答回的只是条目 id,
  // 由 runNativeSheetMenu 在这份快照里找回条目再调它自己的 run;从不把原生字符串当档位值用)。
  const closeModeMenu = (): void => setOpenMenu(null)
  const normalProps = {
    // 「任务」只看计划 / 团队:换审批档不影响它打勾(B2,点「任务」也不再改审批档)
    active: !planMode && !groupActive && activePluginMode === undefined,
    // 插件模式的会话换不了模式:「任务」和插件模式那几行一样是另开一条,这条在跑也能点
    disabled: running && activePluginMode === undefined,
    detail: activePluginMode === undefined ? undefined : t('input.mode.newChat'),
    agents: (agents || []).filter((a) => (!a.disabled && !hidden.has(a.slug)) || a.slug === currentAgentSlug),
    currentAgentSlug,
    onNormalWork: onNormalWork || (() => {}),
    onAgentSwitch: !isEngine && !groupActive ? onAgentSwitch : undefined,
    onClose: closeModeMenu,
  }
  // 计划 / 不开子会话:Web 菜单里是开关行,拨了不关菜单;原生半屏没有不关菜单的开关,仍是 checked 条目(行为照旧)。
  // 团队模式下没有计划模式(2026-10-05 用户定)、成员本来就开不了子会话:两项置灰,原因写在项上。
  const planItem: SheetMenuItem | null = onPlanModeChange && !isChat ? {
    id: 'plan-mode', icon: <ClipboardList size={14} />,
    label: groupChat ? `${t('input.planMode')} · ${t('input.planModeTeamOff')}` : t('input.planMode'),
    checked: !!planMode && !groupChat, disabled: !!groupChat,
    run: () => onPlanModeChange(!planMode),
  } : null
  // 「不开子会话」和计划模式放在一起(插件开发优化方案 11-23 第四节 A):开着时引擎从工具表拿掉 start_session / delegate。
  const childItem: SheetMenuItem | null = onNoChildSessionsChange && !isChat && !isEngine ? {
    id: 'no-child-sessions', icon: <Split size={14} />,
    label: groupChat ? `${t('input.noChildSessions')} · ${t('input.planModeTeamOff')}` : t('input.noChildSessions'),
    detail: t('input.noChildSessionsHint'),
    checked: !!noChildSessions && !groupChat, disabled: !!groupChat,
    run: () => onNoChildSessionsChange(!noChildSessions),
  } : null
  // 插件模式的行:排在任务、团队之后,同组。选了 = 在本机另开一条这个模式的会话(换模式只给另开,模式建会话时定死)
  const openMode = panel?.openMode ?? ((id: string) => useApp.getState().newModeSession(id))
  const pluginModeItems: SheetMenuItem[] = isHost && !isChat && !isEngine && onNormalWork ? pluginModes.map((m) => {
    const Icon = chatModeIcon(m.id) ?? BookOpen
    return {
    id: `mode:${m.id}`, label: locale === 'zh' ? m.name.zh : m.name.en, detail: t('input.mode.newChat'), icon: <Icon size={14} />,
    checked: activeSessionMode === m.id, run: () => { void openMode(m.id); closeModeMenu() },
    }
  }) : []
  const groupItem: SheetMenuItem | null = onGroupChange && !isEngine && !isChat
    ? { id: 'group-chat', label: t('group.menu.enable'), icon: <Users size={14} />, checked: groupActive, run: () => { setGroupSetupOpen(true); closeModeMenu() } }
    : null
  const toggleItems = [planItem, childItem].filter((x): x is SheetMenuItem => !!x)
  const approvalItems = isHost ? approvalItemsOf(approval, t, setApproval) : []
  /** 选了自定义才给编辑入口:没选这一档时打开它没有意义(规则不参与判定) */
  const editRulesItem: SheetMenuItem | null = isHost && approval === 'custom' ? {
    id: 'approval-rules', label: t('input.approval.editRules'), detail: t('input.approval.editRulesDesc'), icon: <SlidersHorizontal size={14} className="approval-ic" />,
    run: () => { setRulesOpen(true); closeModeMenu() },
  } : null
  // 团队会话:显示和改的都是团队档(现状),二级面板顶上 / 行提示写明改动对全队生效
  const approvalTeamNote = teamApproval ? t('input.approvalSection.team') : undefined
  /** 「审批 ›」:原生半屏里和「模式」并排的一项(B2,两层封顶);独立模式药丸的半屏放在末尾一节里推入下一页 */
  const approvalSheetItem: SheetMenuItem | null = isHost ? {
    id: 'approval', label: t('input.approvalSection'), detail: t(curApproval.key), danger: curApproval.id === 'full-auto',
    icon: <ShieldCheck size={14} />,
    children: [{ ...(approvalTeamNote ? { title: approvalTeamNote } : {}), items: [...approvalItems, ...(editRulesItem ? [editRulesItem] : [])] }],
  } : null
  /** 「模式」那一页(不含审批):模式组(任务 + 切 Agent、团队),开关组(计划、不开子会话)。
   *  团队算模式,和任务同组;临时拉人照旧能在对话中途开关。有「任务」行的会话点它 = 关掉团队;
   *  首页草稿没有「任务」行,模式组只剩「团队…」,退出团队靠收件人选择器减人。 */
  const modeSections = (): SheetMenuSection[] => {
    const normal = onNormalWork && !isChat ? normalModeItems(normalProps, t) : null
    // 成员会话一行都没有时返回空数组:调用方据此不发「模式」项,也不带空节
    return [
      ...(normal || groupItem || pluginModeItems.length ? [{ items: [...(normal ? [normal.normal, ...(normal.agentSwitch ? [normal.agentSwitch] : [])] : []), ...(groupItem ? [groupItem] : []), ...pluginModeItems] }] : []),
      ...(toggleItems.length ? [{ items: toggleItems }] : []),
    ]
  }
  const modeSheet = (): { title: string; back: string; sections: SheetMenuSection[] } => ({
    title: t('input.modeSheetTitle'),
    back: t('common.back'),
    sections: [...modeSections(), ...(approvalSheetItem ? [{ items: [approvalSheetItem] }] : [])],
  })

  // Run cancellation remains independent of upload and recording controls.
  const inputEmpty = !draft.trim() && !allRefChips.length && !attachments.length && !wsFiles.length && !quotes.length && !pastes.length && !elements.length && !pinnedSkills.length
  const sendingLabel = t('inbox.feedback.sending')
  const sendingButton = draftSending ? (
    <ChatBoxSubmit disabled aria-busy="true" title={sendingLabel} aria-label={sendingLabel}>
      <Loader2 size={16} className="spin" />
    </ChatBoxSubmit>
  ) : null
  const stoppingLabel = stopping || runControl?.unconfirmed
  const stopLabel = t(stoppingLabel ? 'input.stopping' : 'input.stop')
  const stopButton = canStop && (
    <button type="button" className="t2c-stop" onClick={onStop} aria-busy={stopping} disabled={stopping}
      title={runControl?.unconfirmed && !stopping ? t('input.retryStop') : stopLabel} aria-label={stopLabel}>
      {stoppingLabel ? <Loader2 size={12} className="spin" /> : <Square size={10} />}
      <span className="t2c-stop-label">{stopLabel}</span>
    </button>
  )
  const submitKeys = canStop ? (
    <>
      {sendingButton ?? ((!!draft.trim() || allRefChips.length > 0 || quotedNote || pastes.length > 0 || elements.length > 0) && (
        <ChatBoxSubmit {...runningSendProps} disabled={disabled || !!uploadGate} title={t('input.send')} aria-label={t('input.send')} aria-haspopup={dm ? undefined : 'menu'} />
      ))}
      {stopButton}
    </>
  ) : sendingButton ? sendingButton : dm && phoneCard && inputEmpty ? (
    // 私聊 · 手机:右端只有一颗 —— 空着是话筒,打了字变发送(私聊聊天化方案 A)
    <ChatBoxSubmit
      className={`t2c-mic-control t2c-dm-mic${voice.recording ? ' recording' : ''}`}
      data-dm-mic=""
      onClick={(e) => { voiceFlow.fromMic(e.currentTarget); voice.toggle() }}
      disabled={!!disabled || voice.busy || !voice.supported}
      title={voice.busy ? t('input.micBusy') : voice.recording ? t('input.micStop') : voice.error || t('input.micStart')}
      aria-label={t('input.micStart')}
    >
      {voice.busy ? <Loader2 size={16} className="spin" /> : <Mic size={16} />}
    </ChatBoxSubmit>
  ) : callable && inputEmpty ? (
    // 照 ChatGPT:输入框空着时发送键就是通话键,打了字变回发送。通话中再按 = 叫回 Mini 卡片(不重拨)。
    <ChatBoxSubmit
      className="t2c-live-control"
      // 通话键首次提示的锚点(宿主 amadeus/plugins/hostTips.ts 登记;billing 决定文案说扣额度还是服务商收费):只在它真是「开始通话」时挂,通话中按它是叫回 Mini,不提示
      data-guide-anchor={hasCall ? undefined : 'chat-call'}
      data-call-billing={realtimeModel && realtimeModel === cloudCallModel?.id ? 'cloud' : 'direct'}
      onClick={() => { void startVoiceCall() }}
      disabled={!!disabled || callStarting}
      title={t(hasCall ? 'livecall.return' : 'livecall.start')}
      aria-label={t(hasCall ? 'livecall.return' : 'livecall.start')}
    >
      {callStarting ? <Loader2 size={16} className="spin" /> : <AudioLines size={16} />}
    </ChatBoxSubmit>
  ) : (
    // 只挂了引用、一个字没写也可发(与 send() 的放行条件同源;不同步的话按钮灰着 = 哑火)
    <ChatBoxSubmit onClick={send} disabled={disabled || carding || !!uploadGate || (!draft.trim() && !allRefChips.length && !quotedNote && !pastes.length && !elements.length)} title={t('input.send')} aria-label={t('input.send')} />
  )

  const showContext = !isChat && !!ringWindow && ringWindow > 0
  const contextUsage = (
    <ContextUsagePop
      open={openMenu === 'ctx'}
      contextWindow={ringWindow ?? 0}
      ctxTokens={ctxTokens}
      sessionTokens={sessionTokens}
      runCost={runCost}
      costLimit={costLimit}
      ctxInfo={ringCtxInfo}
      onCompact={onCompact ? () => { onCompact(); setOpenMenu(null) } : undefined}
      directModel={!isEngine && modelId && isDirectModelId(modelId, models, modelsResponse)
        // 新对话还没会话:按焦点设备查(新对话就跑在那里,模型目录也来自那里),别固定问本机
        ? { id: modelId, load: () => getModelQuota(sessionId ? targetForSession(sessionId) : focusTarget(), modelId).then((r) => r.quota) } : undefined}
                    />
  )

  return (
    <div className="t2c">
      {groupSetupOpen && (
        <GroupChatSetup
          agents={(agents || []).filter((a) => (!a.disabled && !hidden.has(a.slug)) || !!groupAgents?.includes(a.slug))}
          models={models}
          initialAgents={groupAgents || []}
          initialTempAgents={groupTempAgents}
          active={groupActive}
          hideDisable
          onConfirm={(r) => { onGroupChange?.({ groupChat: true, ...r }); setGroupSetupOpen(false); track('chat.group') }}
          onDisable={() => onGroupChange?.({ groupChat: false })}
          onClose={() => setGroupSetupOpen(false)}
        />
      )}
      <div className="t2c-inner">
        {/* steer 等待区:run 跑动中发出的消息在这里排队,引擎注入(turn_boundary)即上屏。
          * 每条可删(文本仍留在 ↑ 历史);「立即插话」=打断当前 run 强发;↑ 撤回最新一条回输入框。 */}
        {!steerInline && !!pendingSteer?.length && (
          <div className="t2c-steer" role="status" aria-label={t('input.steer.waiting')}>
            {pendingSteer.map((p) => (
              <div className="t2c-steer-item" key={p.id}>
                <Clock size={12} className="t2c-steer-ic" />
                <span className="t2c-steer-text" title={p.text}>{p.text}</span>
                <button className="t2c-steer-x" title={t('input.steer.remove')} onClick={() => onCancelSteer?.(p.id)}><X size={12} /></button>
              </div>
            ))}
            <div className="t2c-steer-foot">
              <span className="t2c-steer-hint">{t(runControl?.paused ? 'chat.pending.paused' : pendingSteer.some((p) => p.localOnly) ? 'input.steer.queuedHint' : 'input.steer.hint')}</span>
              {onSteerNow && pendingSteer.some((p) => !p.localOnly) && (
                <button className="t2c-steer-now" onClick={onSteerNow}><Zap size={11} /> {t('input.steer.now')}</button>
              )}
            </div>
          </div>
        )}
        {approvalTray}
        {modeQuick.length > 0 && !running && !disabled && (
          <div className="t2c-quick" role="group" aria-label={t('input.quick.label')}>
            {(quickNarrow && !quickMore ? modeQuick.slice(0, 2) : modeQuick).map((q) => (
              <button type="button" key={q.id} className="t2c-quick-btn" disabled={histPos > 0}
                onClick={(e) => { if (e.detail > 0) fillQuick(locale === 'zh' ? q.insert.zh : q.insert.en) }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) quickArmed.current = q.id } }}
                onKeyUp={(e) => { if ((e.key === 'Enter' || e.key === ' ') && quickArmed.current === q.id) { quickArmed.current = null; fillQuick(locale === 'zh' ? q.insert.zh : q.insert.en) } }}>
                {q.id === 'hint' ? <Lightbulb size={13} /> : q.id === 'quiz' ? <CircleHelp size={13} /> : q.id === 'retell' ? <MessageCircle size={13} /> : <BookOpen size={13} />}
                {locale === 'zh' ? q.label.zh : q.label.en}
              </button>
            ))}
            {quickNarrow && !quickMore && modeQuick.length > 2 && (
              <button type="button" className="t2c-quick-btn t2c-quick-more" aria-label={t('input.quick.more')} title={t('input.quick.more')} onClick={() => setQuickMore(true)}>＋</button>
            )}
          </div>
        )}
        {/* 图片 / 视频参数在输入卡上方、卡的外面;参考图和首尾帧是附件,在卡里 */}
        {mk && <MakeRow {...mk.row} off={!!disabled || carding} perched={!!perch} />}
        <ChatBoxSurface ref={cardRef} data-guide-anchor="chat-composer" data-dm={dm ? '' : undefined} className={`${phoneCard ? 't2c-card--phone' : ''}${dragOver ? ' dragover' : ''}`}>
          {perch}
          {advisory}
          {hint && <div className="t2c-hint">{hint}</div>}
          {allRefChips.length > 0 && (
            <div className="t2c-chiprow t2c-refrow" role="group" aria-label={t('input.ref.selected')}>
              <span className="t2c-reflabel">{t('input.ref.selected')}</span>
              {allRefChips.map((c) => (
                <RefChipView
                  key={c.token}
                  chip={c}
                  live={c === liveChip}
                  removeTitle={t('input.remove')}
                  inlineTitle={t('input.ref.shiftInline')}
                  onInline={canInline(c) ? () => { const ta = taRef.current; insertInline(c, ta?.selectionStart ?? draft.length, ta?.selectionEnd ?? draft.length, true) } : undefined}
                  onRemove={() => {
                    // 句子里那几段还原成普通文字:话还在,只是不再是引用
                    if (c.run) { const run = c.run; setDraft((d) => plainRuns(d, run)) }
                    // Human Desk 那枚:× = 停止在看(小眼睛跟着灭,不另记「这一篇先别挂」)
                    if (c === liveChip) onLiveRefRemove?.()
                    // 自动那条不在 refChips 里,× 它 = 记下「这一篇先别挂」(换篇即复活)。
                    else if (autoChip && c.token === autoChip.token) setAutoRefOff(c.token)
                    else setRefChips((prev) => prev.filter((x) => x.token !== c.token))
                  }}
                />
              ))}
            </div>
          )}
          {(quotes.length > 0 || pastes.length > 0 || elements.length > 0 || attachments.length > 0 || shownWs.length > 0 || (mk?.kind === 'video' && mk.room > 0)) && (
            // 附件磁贴(B2):随消息发的与「到工作区」的排在同一行。删按对象认、写回点删那一刻的草稿(draftKey 闭包),
            // 淡出那 130ms 里删了别的、切了会话都不会删错;发送时跳过正在淡出的(isLeaving)。
            // 引用磁贴(10-23)排在最前:点一下看全文,发出去照旧是正文前的引用块(quotes.ts)。
            <div className="t2c-chiprow t2c-tilerow" role="group" aria-label={quotes.length ? t('input.quote.group') : undefined}>
              {quotes.map((quote, index) => (
                <QuoteTile key={quote} text={quote} note={noteOf(quoteNotes, quote)} title={t('quote.tile.preview')} onOpen={() => setPreviewQuote(quote)} removeTitle={t('input.remove')} onRemove={() => (onRemoveQuote ? onRemoveQuote(index) : onClearQuote?.())} />
              ))}
              {pastes.map((p, i) => (
                <PasteTile key={i} text={p} title={t('quote.tile.preview')} onOpen={() => setPreviewPaste(i)} removeTitle={t('input.remove')} onRemove={() => setDraftField(draftKey, 'pastes', (prev) => prev.filter((_, j) => j !== i))} />
              ))}
              {elements.map((el) => (
                <ElementTile key={el.id} pick={el} onOpen={() => setPreviewElement(el.id)} removeTitle={t('input.remove')} onRemove={() => setDraftField(draftKey, 'elements', (prev) => prev.filter((x) => x.id !== el.id))} />
              ))}
              {mk ? <MakeTiles kind={mk.kind} room={mk.room} draftKey={draftKey} attachments={attachments} off={!!disabled || carding} onFiles={(files) => void pickFiles(files)} /> : attachments.map((a) => (
                <AttachmentTile key={tileKey(a)} file={a} uploadId={uploadIdOf(a)} preview={previewOf(a)} removeTitle={t('input.remove')} onRemove={() => removeDraftFile(draftKey, 'attachments', a)} />
              ))}
              {shownWs.map((a) => {
                const sending = !!sendingFiles?.includes(a)
                return <AttachmentTile key={tileKey(a)} file={a} uploadId={uploadIdOf(a)} sending={sending} note={t('input.toWorkspace')} removeTitle={t('input.remove')} onRemove={sending ? undefined : () => removeDraftFile(draftKey, 'wsFiles', a)} />
              })}
            </div>
          )}
          {pinnedSkills.length > 0 && (
            <div className="t2c-chiprow">
              {pinnedSkills.map((s) => (
                <span className="attach-chip" key={`skill-${s.id}`} title={t('input.skillChipTitle')}>
                  <Sparkles size={13} style={{ color: 'var(--accent-ink)', flexShrink: 0 }} />
                  <span>{s.name}</span>
                  <button title={t('input.remove')} onClick={() => setPinnedSkills(pinnedSkills.filter((x) => x.id !== s.id))}><X size={12} /></button>
                </span>
              ))}
            </div>
          )}
          {((field: React.ReactNode) => phoneCard ? <div className="t2c-field">{field}{voiceActive ? stopButton : submitKeys}</div> : field)(
          <><div className="t2c-input-wrap" data-suggestion={showSuggestion || undefined}><ChatBoxInput
            autoSize={false}
            ref={taRef}
            className="t2c-ta"
            rows={1}
            autoFocus={autoFocus}
            value={shownDraft}
            readOnly={voiceActive}
            data-voice-pending={pendingVoice ? true : undefined}
            title={layout.compact ? modePlaceholder || t('input.placeholder') : undefined}
            placeholder={showSuggestion ? t('input.suggestionTab', { text: suggestion }) : disabled ? disabledPlaceholder || t('input.placeholderDisabled') : inCall ? t('livecall.typeHint') : running ? compactCard ? t('input.runningPlaceholder') : t('input.tip', { tip: t(waitTips[tipIdx % waitTips.length]) }) : dm && !layout.compact ? t('dm.placeholder', { name: dm.name }) : modePlaceholder ? modePlaceholder : t(layout.compact ? 'input.placeholderCompact' : touchUi ? 'input.placeholderTouch' : 'input.placeholder')}
            data-suggestion={showSuggestion || undefined}
            data-tip-fade={(running && !compactCard && tipFade) || undefined}
            data-tip-tall={(running && !compactCard && tipTall) || undefined}
            disabled={disabled && !editableWhileDisabled}
            onChange={(e) => {
              if (disabled) onTypeWhileDisabled?.()
              setDraft(e.target.value)
              setCursorPos(e.target.selectionStart || 0)
              setSlashDismissed(false)
              setMentionDismissed(false)
              setRefDismissed(false)
              if (histPos) setHistPos(0) // 用户实际打字 → 退出历史召回态
              if (!e.target.value.includes('@')) { setMentionedSlug(''); setMentionAgents([]) }
            }}
            onSelect={(e) => setCursorPos((e.target as HTMLTextAreaElement).selectionStart || 0)}
            onPaste={(e) => {
              const files = e.clipboardData?.files
              if (!files?.length) {
                // 纯文本照常进输入框;太长的(借 Comma,≥5000 字)成一张磁贴,输入框留给你要说的话
                const pasted = e.clipboardData?.getData('text/plain') ?? ''
                if (pasted.length >= PASTE_TILE_MIN) { e.preventDefault(); if (disabled) onTypeWhileDisabled?.(); setPastes((prev) => [...prev, pasted]) }
                return
              }
              e.preventDefault()
              if (disabled) return
              const all = Array.from(files)
              const images = all.filter((f) => f.type.startsWith('image/'))
              const others = all.filter((f) => !f.type.startsWith('image/'))
              // 非图片文件 → 本质上粘贴其绝对路径(本机文件);桌面端 webUtils.getPathForFile 提供路径。
              const leftover: File[] = []
              if (others.length) {
                const paths: string[] = []
                for (const f of others) {
                  // 仅 host 会话才引用本机绝对路径(与 onDrop 一致);云端/沙箱会话模型读不到本机路径,
                  // 一律回退上传到会话工作区,避免「显示了路径但模型读不到、文件也没进工作区」。
                  let p = ''
                  if (localFs) { try { p = window.tangu?.getPathForFile?.(f) || '' } catch { p = '' } }
                  if (p) paths.push(p)
                  else leftover.push(f) // 无路径(云端/网页/剪贴板非磁盘文件)→ 上传工作区
                }
                if (paths.length) {
                  addRefChips(paths.map(fileChip)) // 粘贴的本机文件同样走「已选择」芯片
                  requestAnimationFrame(() => { taRef.current?.focus(); autoGrow() })
                }
              }
              if (images.length) { const dt = new DataTransfer(); images.forEach((f) => dt.items.add(f)); void pickFiles(dt.files) }
              if (leftover.length) { const dt = new DataTransfer(); leftover.forEach((f) => dt.items.add(f)); void pickWsFiles(dt.files) }
            }}
            onKeyDown={(e) => {
              if (voiceActive) return
              // 退格 / Delete 挨着一段行内引用:整段一起删(不然会剩下半截边界空格)
              if ((e.key === 'Backspace' || e.key === 'Delete') && inlineRuns.length && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey) {
                const ta = e.currentTarget
                const run = ta.selectionStart === ta.selectionEnd ? runTouching(inlineRuns, ta.selectionStart, e.key === 'Backspace' ? 'back' : 'fwd') : undefined
                if (run) { e.preventDefault(); removeRun(run.start, run.end); return }
              }
              if ((e.key === 'Backspace' || e.key === 'Delete') && tokenMarks.length && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey) {
                const ta = e.currentTarget
                const tok = ta.selectionStart === ta.selectionEnd ? tokenTouching(tokenMarks, ta.value, ta.selectionStart, e.key === 'Backspace' ? 'back' : 'fwd') : undefined
                if (tok) {
                  e.preventDefault()
                  const word = ta.value.slice(tok.start, tok.end).trim()
                  removeRun(tok.start, tok.end)
                  // 整枚删走不经 onChange:删掉的是提及、草稿里也没有别的同名 @ 了,就把它从派遣对象里摘掉(否则照样发给它)
                  if (word.startsWith('@')) {
                    const name = word.slice(1)
                    if (!findTokens(taRef.current?.value ?? '', new Set(), [name]).length) {
                      const slugs = mentionPool.filter((a) => agentName(a) === name).map((a) => a.slug)
                      setMentionAgents((prev) => prev.filter((x) => !slugs.includes(x)))
                      if (slugs.includes(mentionedSlug)) setMentionedSlug('')
                      setMentionedProjects((prev) => prev.filter((x) => x.name !== name))
                    }
                  }
                  return
                }
              }
              if (refActive) {
                const count = refMatches.length
                if (e.key === 'ArrowDown') { e.preventDefault(); if (count) setRefIndex((i) => (i + 1) % count); return }
                if (e.key === 'ArrowUp') { e.preventDefault(); if (count) setRefIndex((i) => (i - 1 + count) % count); return }
                // 左右键换分类:分类像是接在查询词后面的几个字(规则见 moveRefCat)。还在「全部」上、光标后面又有字
                // (回到词中间改错字)时两个键都只移光标;没有分类条时照常移动光标。
                const ta = e.currentTarget
                const midWord = ta.selectionStart !== ta.selectionEnd || /\S/.test(ta.value[ta.selectionEnd] ?? '')
                const nextCat = refCatNow === 'all' && midWord ? null : moveRefCat(refCatList, refCatNow, e.key)
                if (nextCat && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); setRefCat(nextCat); return }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) { e.preventDefault(); if (count) pickRef(refMatches[Math.min(refIndex, count - 1)]); return }
                if (e.key === 'Escape') { e.preventDefault(); setRefDismissed(true); return }
              }
              if (mentionActive) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionMatches.length); return }
                if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length); return }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) { e.preventDefault(); pickMention(mentionMatches[Math.min(mentionIndex, mentionMatches.length - 1)]); return }
                if (e.key === 'Escape') { e.preventDefault(); setMentionDismissed(true); return }
              }
              if (slashOpen) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((i) => (i + 1) % slashMatches.length); return }
                if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length); return }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) { e.preventDefault(); slashMatches[Math.min(slashIndex, slashMatches.length - 1)]?.run(); return }
                if (e.key === 'Escape') { e.preventDefault(); setSlashDismissed(true); setSlashSubMenu(null); return }
              }
              // 输入建议:空输入框里显示着灰字时,Tab 把它填进来(不发送)。别的时候(含模式 / 模型等菜单开着时)Tab 照常移焦点。
              if (e.key === 'Tab' && !e.shiftKey && showSuggestion && !openMenu && !e.nativeEvent.isComposing) {
                e.preventDefault()
                const text = suggestion
                setDraft(text)
                requestAnimationFrame(() => {
                  const ta = taRef.current
                  if (ta) { ta.selectionStart = ta.selectionEnd = text.length; setCursorPos(text.length) }
                })
                return
              }
              // 补全菜单已先处理方向键。光标到视觉首 / 末行才允许撤回插话或切换历史。
              if (!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                if (e.key === 'ArrowUp') {
                  // 等待中的插话优先取回，再往前才是已发送消息。
                  const queued = histPos === 0 && onWithdrawSteer ? pendingSteer?.at(-1) : undefined
                  const hasOlder = histPos < (sentHistory?.length ?? 0)
                  if ((queued || hasOlder) && isCaretOnEdgeLine(e.currentTarget, 'first')) {
                    e.preventDefault()
                    if (queued) void withdrawIntoDraft(queued.id)
                    else recallHistory(true)
                    return
                  }
                }
                if (e.key === 'ArrowDown' && histPos > 0 && isCaretOnEdgeLine(e.currentTarget, 'last')) {
                  e.preventDefault()
                  recallHistory(false)
                  return
                }
              }
              // 运行中 ⌘/Ctrl+Enter = 另起话题(11-08);没在跑时 ⌘Enter 照旧就是发送
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (running && !dm && (isMacPlatform() ? e.metaKey : e.ctrlKey)) sendNewTopic(); else send() }
            }}
          />
          <InlineRefMirror text={shownDraft} pending={pendingVoice} runs={inlineRuns} marks={tokenMarks} chipOf={(run) => runChips.get(run)} />
          {showSuggestion && <div className="t2c-suggestion" aria-hidden="true"><span>{suggestion}</span>{' '}<span className="t2c-suggestion-key">{t('input.suggestionHint')}</span></div>}</div></>)}
          {slashOpen && (
            <div className="t2c-menu">
              {slashMatches.map((it, i) => (
                <button
                  key={`${it.cmd}-${i}`}
                  className="t2c-menu-item"
                  data-active={i === Math.min(slashIndex, slashMatches.length - 1) || undefined}
                  onMouseEnter={() => setSlashIndex(i)}
                  onClick={() => it.run()}
                >
                  <span className="t2c-menu-cmd">{it.cmd}</span>
                  <span className="t2c-menu-desc">{it.desc}</span>
                  {it.badge && <span className="model-multiplier t2c-menu-badge">{it.badge}</span>}
                </button>
              ))}
            </div>
          )}
          {mentionActive && !refActive && ( /* [[ 内打 @ 时两菜单可同时命中,文件引用优先(与 onKeyDown 一致) */
            <div className="t2c-menu">
              <div className="t2c-menu-sec">{projectMode ? t('input.mention.projectNote') : groupActive ? t('input.mention.groupNote') : t('input.mention.delegateNote')}</div>
              {mentionMatches.map((a, i) => (
                <button
                  key={a.slug}
                  className="t2c-menu-item"
                  data-active={i === Math.min(mentionIndex, mentionMatches.length - 1) || undefined}
                  onMouseEnter={() => setMentionIndex(i)}
                  onClick={() => pickMention(a)}
                >
                  <span className="t2c-menu-cmd">@{agentNames(a).join(' · ')}</span>
                  <span className="t2c-menu-desc">{a.description || a.slug}</span>
                </button>
              ))}
            </div>
          )}
          {refActive && (
            <div className="t2c-menu t2c-menu--refs">
              {refCatList.length > 0 && (
                <div className="t2c-cats cap-tabs" ref={refCapRef} role="tablist" aria-label={t('input.refcat.label')}>
                  {refCatList.map((cat) => (
                    <button key={cat} type="button" className="t2c-cat" role="tab" aria-selected={refCatNow === cat} data-cat={cat}
                      tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => setRefCat(cat)}>
                      {t(`input.refcat.${cat}`)}
                    </button>
                  ))}
                </div>
              )}
              {!refCatList.length && <div className="t2c-menu-sec">{t(appList ? 'input.fileref.noteApps' : 'input.fileref.note')}</div>}
              {/* key = 分类:换分类时列表重新挂载,走一次淡入 */}
              <div className="t2c-menu-list" key={refCatNow}>
                {refMatches.map((c, i) => (
                  <button
                    key={c.app ? `a:${c.app.kind}:${c.app.id}:${c.p}` : c.session ? `s:${c.session.id}` : (c.note ? 'n:' : 'f:') + c.p}
                    className="t2c-menu-item"
                    data-cat={catOf(c)}
                    data-active={i === Math.min(refIndex, refMatches.length - 1) || undefined}
                    onMouseEnter={() => setRefIndex(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickRef(c)}
                  >
                    <span className="t2c-menu-cmd">
                      {c.app
                        ? <><AppRefIcon id={c.app.id} className="t2c-menu-ico" />{c.p}</>
                        : c.session
                        ? `💬 ${c.session.title}`
                        : c.note
                        ? `${pageIcons?.[c.p] ? `${pageIcons[c.p]} ` : ''}${c.p.split('/').pop()!.replace(/\.md$/i, '')}`
                        : c.p.split('/').pop()}
                    </span>
                    <span className="t2c-menu-desc">{c.app ? c.desc : c.session ? (c.session.summary || t('input.fileref.session')) : c.p}</span>
                  </button>
                ))}
                {!refMatches.length && <div className="t2c-menu-empty">{t('addMenu.noMatches')}</div>}
              </div>
            </div>
          )}

          <ChatBoxToolbar data-compact={layout.compact || undefined} data-tight={layout.tight || undefined}>
            <AddContentMenu
              triggerRef={addAnchorRef}
              overflowControls={layout.tight ? <>
                {showContext && <button type="button" className="menu-item" data-composer-overflow="context" onClick={() => setOpenMenu('ctx')}>
                  <span className="t2c-overflow-ring" aria-hidden="true" /><span className="grow">{t('input.ctxLabel')}</span>
                  <span>{Math.min(100, Math.round(((ctxTokens || 0) / ringWindow!) * 100))}%</span><ChevronRight size={13} />
                </button>}
                <button type="button" className="menu-item" data-composer-overflow="voice" disabled={disabled || voice.busy || !voice.supported}
                  onClick={() => { setOpenMenu(null); void voice.toggle() }}><Mic size={14} /><span className="grow">{t('input.micStart')}</span></button>
              </> : undefined}
              open={openMenu === 'add'}
              capsule={{ expanded: capsule.expanded('add'), retracting: capsule.closing === 'add', toggle: () => capsule.toggle('add'), dismiss: capsule.dismiss, panelRef: addPanelRef }}
              disabled={disabled}
              activeSessionId={activeSessionId}
              canUsePathPicker={localFs}
              onOpenChange={(next) => setOpenMenu(next ? 'add' : null)}
              onNewSession={onNewSession}
              onAddAgent={!running && !isChat && !isEngine ? onAddAgent || (onGroupChange ? () => setGroupSetupOpen(true) : undefined) : undefined}
              onPickPaths={pickHostPaths}
              onPickFiles={pickMixedFiles}
              onAddReference={addContentReference}
            />
            {voiceFlow.shown ? (<>
              <VoiceRecordingBar analyser={voice.analyser} recording={voice.recording} busy={voice.busy} onStop={() => { if (voiceActive) voice.toggle() }} stopTitle={voice.preview ? t('input.micStopRecording') : undefined} t={t} />
              {!phoneCard && stopButton}
            </>) : (<>
            {showModeChip && !modeMerged && modeFixed && (
              <span className="t2c-pill mode-pill-btn" data-mode-fixed title={modeTitle}>
                <ModeIcon size={13} />
                <span className="t2c-pill-mid"><span className="t2c-pill-label">{modeLabel}</span></span>
              </span>
            )}
            {showModeChip && !modeMerged && !modeFixed && (
              <span ref={modeAnchorRef} className={`mode-pill-wrap t2c-capsule-peer${capsule.expanded('mode') ? ' is-open' : ''}${openMenu === 'mode' ? ' t2c-capsule-held' : ''}`} data-cmenu>
                <button
                  className={`t2c-pill mode-pill-btn capsule-pill${capsule.pillClass('mode')}${planMode && !isChat ? ' active' : ''}`}
                  data-danger={dangerPill || undefined}
                  data-stale={pluginModeStale || undefined}
                  title={modeTitle}
                  aria-expanded={capsule.expanded('mode')}
                  onClick={(e) => {
                    if (pluginModeStale && activePluginMode?.official) { modeContinue.press(e.nativeEvent); return }
                    if (pluginModeStale && activePluginMode) { if (modeLock) modeLock.renew(); else void openMode(activePluginMode.id); return }
                    // Android:原生半屏;没有原生宿主(桌面 / 网页)照旧展开 Web 菜单,宿主呈现失败也回落 Web。
                    if (openMenu !== 'mode' && openNativeSheetMenu(modeSheet, { onFallback: () => setOpenMenu('mode') })) { setOpenMenu(null); return }
                    capsule.toggle('mode')
                  }}
                >
                  <ModeIcon size={13} />
                  {/* 中格 = 字 + 审批小图标:窄了先收字,小图标留着(药丸是三格网格,小图标不能单独占一格) */}
                  <span className="t2c-pill-mid">
                    <span className="t2c-pill-label">{modeLabel}</span>
                    {isHost && <curApproval.Icon size={12} className="t2c-pill-mini" data-approval-mini={curApproval.id} aria-hidden="true" />}
                  </span>
                  <ChevronDown size={10} />
                </button>
                {openMenu === 'mode' && (
                  <ComposerMenuSurface portal={layout.compact} anchorRef={modeAnchorRef} innerRef={el => { modeFix.ref.current = el }} className="composer-menu composer-menu--mode t2c-pour" style={modeFix.style}>
                    {layout.compact && <ComposerMenuHeader title={t('input.modeSheetTitle')} onClose={() => { capsule.dismiss(); modeAnchorRef.current?.querySelector('button')?.focus() }} />}
                    {onNormalWork && !isChat && <NormalModeItem {...normalProps} inline={layout.compact} />}
                    {groupItem && (
                      <button className={`menu-item${groupItem.checked ? ' active' : ''}`} onClick={groupItem.run} data-menu-item={groupItem.id}>
                        {groupItem.icon}
                        <span className="grow">{groupItem.label}</span>
                        {groupItem.checked && <Check size={13} />}
                      </button>
                    )}
                    {pluginModeItems.map((it) => (
                      <button key={it.id} className={`menu-item${it.checked ? ' active' : ''}`} onClick={it.run} data-menu-item={it.id}>
                        {it.icon}
                        <span className="grow">{it.label}</span>
                        {it.checked ? <Check size={13} /> : <span className="menu-meta">{it.detail}</span>}
                      </button>
                    ))}
                    {/* B2(12-18):一级没有小标题,三组之间各空一格 —— 模式(任务、团队)/ 开关两行 / 审批 › */}
                    {(onNormalWork || groupItem) && toggleItems.length > 0 && <div className="mode-menu-gap" aria-hidden="true" />}
                    {toggleItems.map((it) => (
                      <button key={it.id} className="menu-item mode-switch-row" role="switch" aria-checked={!!it.checked}
                        disabled={it.disabled} onClick={it.run} title={it.detail} data-menu-item={it.id}>
                        {it.icon}
                        <span className="grow">{it.label}</span>
                        <span className={`switch${it.checked ? ' on' : ''}`} aria-hidden="true" />
                      </button>
                    ))}
                    {isHost && (<>
                      {(onNormalWork || toggleItems.length > 0 || groupItem) && <div className="mode-menu-gap" aria-hidden="true" />}
                      <ApprovalModeItem inline={layout.compact} items={approvalItems} editRules={editRulesItem} teamNote={approvalTeamNote} />
                    </>)}
                  </ComposerMenuSurface>
                )}
              </span>
            )}
            {recipientChip}
            <span className="t2c-grow" />
            {uploadGate && (
              <span className="t2c-upstatus" data-failed={uploadGate === 'failed' || undefined} role="status">
                {uploadGate === 'failed' && <CircleAlert size={12} aria-hidden />}
                {t(uploadGate === 'failed' ? 'input.upload.failedGate' : 'input.upload.busyGate')}
              </span>
            )}
            {showContext && !layout.tight && (() => {
              const pct = Math.min(100, Math.round(((ctxTokens || 0) / ringWindow) * 100))
              // 预警跟着压缩线走:设置里把自动压缩调到 30% 时,环永远到不了 80%,按窗口判就再也不亮了
              const warn = ringCtxInfo?.compactAt ? (ctxTokens || 0) >= ringCtxInfo.compactAt * 0.8 : pct >= 80
              const R = 9
              const CIRC = 2 * Math.PI * R
              return (
                <span ref={ctxAnchorRef} className={`t2c-ctxring t2c-collapse-on-capsule-open${openMenu === 'ctx' ? ' is-open' : ''}`} data-warn={warn || undefined} data-cmenu>
                  <button
                    type="button"
                    className="t2c-ctxring-btn"
                    aria-expanded={capsule.expanded('ctx')}
                    aria-label={`${t('input.ctxLabel')} ${pct}%`}
                    // 空心环保持原样(09-25 用户拍板),只补悬停说明免得被当成加载转圈(U-24);
                    // 详情浮层仍是点击触发(ctxring.check 钉着),浮层开着时不再叠一层提示。
                    {...tipProps(() => (openMenu === 'ctx' ? null : [`${t('input.ctxLabel')} ${pct}%`]))}
                    onClick={() => { disarmTip(); capsule.toggle('ctx') }}
                  >
                    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                      <circle className="t2c-ctxring-track" cx="12" cy="12" r={R} />
                      <circle className="t2c-ctxring-fill" cx="12" cy="12" r={R} style={{ strokeDasharray: CIRC, strokeDashoffset: CIRC * (1 - pct / 100) }} />
                    </svg>
                  </button>
                </span>
              )
            })()}
            {dm && isHost && dm.approval === 'full-auto' && (
              <button type="button" className="t2c-iconbtn t2c-dm-shield" data-dm-shield="" title={t('input.approval.fullAuto')} aria-label={t('input.approval.fullAuto')}
                onClick={(e) => dm.onShield(e.currentTarget)}><ShieldAlert size={15} /></button>
            )}
            {showModelPill && (
              <ModelPill
                scopeKey={`${activeSessionId ?? 'draft'}:${targetKeyOf(composerRef)}:${isEngine ? 'engine' : 'tangu'}`}
                // 模式药丸并进来之后,它原来用颜色报的两种状态(计划模式 / 完全放行)改由这颗药丸报
                className={`t2c-capsule-peer${modeMerged && dangerPill ? ' is-danger' : ''}${modeMerged && planMode ? ' is-plan' : ''}`}
                icon={phoneCard ? (modeMerged && planMode && !dangerPill ? <span className="t2c-plan-dot" aria-hidden="true" /> : null) : undefined}
                hub={hubOn ? {
                  title: t(modeMerged ? 'input.hubSheetTitle' : 'input.selectModel'), back: t('common.back'),
                  // 原生半屏第一层:模型、模式、审批三项并排(B2:旁边展开的二级在原生里会变成第三层,所以审批单独一项)
                  extra: () => {
                    if (!modeMerged) return []
                    const sections = modeSections()
                    return [
                      ...(sections.length ? [{ id: 'mode', label: t('input.modeSheetTitle'), detail: modeLabel, children: sections }] : []),
                      ...(approvalSheetItem ? [approvalSheetItem] : []),
                    ]
                  },
                  onUnavailable: () => setHubFailed(true),
                } : undefined}
                open={openMenu === 'model'}
                capsule={{
                  expanded: capsule.expanded('model'), retracting: capsule.closing === 'model', dismiss: capsule.dismiss, panelRef: modelPanelRef,
                  // 同 onOpenChange:打开时重取外部引擎的模型清单
                  toggle: () => { if (openMenu !== 'model' && isEngine) useApp.getState().ensureEngineCaps(engineId); capsule.toggle('model') },
                }}
                onOpenChange={(next) => {
                  setOpenMenu(next ? 'model' : null)
                  // 外部引擎的清单可能过时了(当前模型缺 API key 失败过):打开菜单时重新取,用户照提示登录后的新模型才看得到
                  if (next && isEngine) useApp.getState().ensureEngineCaps(engineId)
                }}
                disabled={disabled}
                modelId={isEngine ? engineModelId : modelId}
                groups={modelPillGroups}
                onSelect={isEngine ? (id) => onEngineModelChange?.(id) : (id) => onModelChange?.(id)}
                thinkingLevel={isEngine ? undefined : thinkingLevel}
                onThinkingChange={isEngine || !onThinkingChange ? undefined : (lv, u) => { applyThinking(lv, u) }}
                allowUltra={allowUltra}
                ultra={ultraOn}
                running={running}
                supportedThinking={isEngine ? undefined : models?.find((m) => m.id === modelId)?.thinkingLevels}
                fast={fast}
                fastTier={isEngine ? undefined : models?.find((m) => m.id === modelId)?.fastTier}
                ultrafastTier={isEngine ? undefined : models?.find((m) => m.id === modelId)?.ultrafastTier}
                onFastChange={isEngine ? undefined : onFastChange}
                effectiveThinking={
                  // 只在 requested 与当前选档一致时才显示生效档——刚改档还没跑新 run 时,旧 effective 不对应当前选择
                  isEngine || (ctxInfo?.modelId && ctxInfo.modelId !== modelId) ? undefined : (ctxInfo?.thinkingRequested === (thinkingLevel || 'medium') ? ctxInfo?.thinkingEffective : undefined)
                }
                modelsResponse={isEngine ? undefined : modelsResponse}
                defaultModelIds={isEngine ? undefined : defaultModelIds}
                onDefaultModelChange={isEngine ? undefined : onDefaultModelChange}
                onContextWindowChange={isEngine ? undefined : onContextWindowChange}
                emptyLabel={isEngine ? t('input.engineModelDefault') : undefined}
                footnote={!isEngine && !isHost && !models?.some((m) => m.source === 'direct') ? t('input.cloudModelHint') : undefined}
              />
            )}
            {!layout.tight && !(dm && phoneCard) && <button
              className={`t2c-iconbtn t2c-mic-control t2c-collapse-on-capsule-open${voice.recording ? ' recording' : ''}`}
              title={voice.busy ? t('input.micBusy') : voice.recording ? t('input.micStop') : voice.error || t('input.micStart')}
              disabled={disabled || voice.busy || !voice.supported}
              onClick={(e) => { voiceFlow.fromMic(e.currentTarget); voice.toggle() }}
            >
              {voice.busy ? <Loader2 size={14} className="spin" /> : <Mic size={14} />}
            </button>}
            {!phoneCard && submitKeys}
            </>)}
          </ChatBoxToolbar>
          {showContext && !layout.compact && openMenu === 'ctx' && (
            <span ref={ctxPopFix.ref} className="t2c-ctxring-pop t2c-ctxring-above" data-cmenu style={ctxPopFix.style}>
              {contextUsage}
            </span>
          )}
          {layout.compact && openMenu === 'ctx' && showContext && <ComposerMenuSurface portal
            anchorRef={layout.tight ? addAnchorRef : ctxAnchorRef} innerRef={el => { ctxPopFix.ref.current = el }} className="t2c-ctxring-pop t2c-pour">
            <ComposerMenuHeader title={t('input.ctxLabel')} onClose={() => { capsule.dismiss(); (layout.tight ? addAnchorRef : ctxAnchorRef).current?.querySelector('button')?.focus() }} />
            {contextUsage}
          </ComposerMenuSurface>}
          {voice.error && !voice.recording && !voice.busy && (
            <div className="t2c-hint" style={{ marginTop: 6, marginBottom: 0 }}>{voice.error}</div>
          )}
          {callError && liveOwnerResolved && !voice.error && (
            <div className="t2c-hint" style={{ marginTop: 6, marginBottom: 0 }}>{callError}</div>
          )}
        </ChatBoxSurface>
        {previewPaste !== null && pastes[previewPaste] !== undefined && (
          <QuotePreview
            text={pastes[previewPaste]}
            paste
            onClose={() => setPreviewPaste(null)}
            onRestore={() => {
              const i = previewPaste, p = pastes[i]
              setDraftField(draftKey, 'pastes', (prev) => prev.filter((_, j) => j !== i))
              setDraft((d) => (d.trim() ? `${d.replace(/\s+$/, '')}\n${p}` : p))
              setPreviewPaste(null)
              requestAnimationFrame(autoGrow)
            }}
          />
        )}
        {(() => {
          const el = previewElement !== null ? elements.find((x) => x.id === previewElement) : undefined
          if (el?.canvas && el.image) return <React.Suspense fallback={null}>
            <creationTools.PickEditor key={el.id} pick={el} close={() => setPreviewElement(null)}
              replace={next => setDraftField(draftKey, 'elements', prev => prev.flatMap(x => x !== el ? [x] : next ? [{ ...next, id: el.id }] : []))} />
          </React.Suspense>
          return el ? <QuotePreview text={formatElementBlock({ ...el, note: undefined })} paste
            note={el.note} onNote={el.note === undefined ? undefined : note => setDraftField(draftKey, 'elements', prev => prev.map(x => x.id === el.id ? { ...x, note } : x))}
            title={t('element.preview.title')} onClose={() => setPreviewElement(null)} /> : null
        })()}
        {previewQuote !== null && <QuotePreview text={previewQuote} note={noteOf(quoteNotes, previewQuote)} onNote={onQuoteNote ? (note) => onQuoteNote(previewQuote, note) : undefined} onClose={() => setPreviewQuote(null)} />}
      </div>
      {sendMenu && <ContextMenu menu={sendMenu} onClose={() => setSendMenu(null)} autoFocus />}
      {modeContinue.dialog}
      {rulesOpen && <ApprovalRulesModal cfg={liveCfg} onClose={() => setRulesOpen(false)} />}
      {ultraAsk && (
        <UltraConfirmDialog
          offerFullAccess={isHost && !teamApproval && approval !== 'full-auto'}
          onConfirm={({ fullAccess }) => {
            // 不走 setApproval:它会顺手关掉模型菜单,确认后就看不到滑杆原地切进 Ultra
            if (fullAccess) onExecConfigChange({ execMode: 'host', approvalMode: 'full-auto', cwd: execConfig.cwd })
            onThinkingChange?.('max', true)
          }}
          onClose={() => setUltraAsk(false)}
        />
      )}
    </div>
  )
}
