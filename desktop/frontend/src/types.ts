import type { FormClaim, FormKeep } from '@amadeus-shared/db/formView'
import type { WindowDropPoint, WindowView } from '../../shared/windowDrop'
import type { CorePluginUpdates } from '../../shared/corePlugins'
import type { WebsiteRelease } from '../../shared/websiteReleases'
import type { SourceVersions } from '../../shared/updateSource'
import type { GitPanelStatus, GitRestoreSummary, GitVersion, ProductKind, ProductSummary, ShortcutResult } from '../../shared/products'
/** standalone /agent 契约的前端类型(与包内 routes/eventBus 一致)。 */
import type { ActiveWindowSample } from '../../shared/activeWindow'
import type { DesktopPermissionId, DesktopPermissionRequestOptions, DesktopPermissionsSnapshot } from '../../shared/desktopPermissions'
import type { ComputerHistoryApi } from '../../shared/computerHistory'
import type { LocalUnitsApi } from '../../shared/localUnits'
import type { GrantOperations, AddonDataExpect, AddonDataSetResult } from '../../shared/addonDataAccess'
import type { AddonRebaseAckResult, AddonRebasePendingRecords, AddonRebaseReleaseResult } from '../../shared/addonRebaseIpc'
export type { DesktopPermissionId, DesktopPermissionRequestOptions, DesktopPermissionsSnapshot, DesktopPermissionState } from '../../shared/desktopPermissions'
import type { MuseTodoEvidence } from '../../../tangu-agent/src/contracts/clientTypes'
import type { UIStateSeen } from '../../../tangu-agent/src/contracts/intelligentUiSnapshot'
// 核心插件化第 2b 步:与 Tangu 共用的数据形状搬进了契约(tangu-agent/src/contracts/clientTypes.ts),这里原样转出,宿主的 import 方不动。
export type { ThinkingLevel, DefaultModelSlot, VisionMode, TanguDesktopConfig, AgentRunEvent, SubChatSeg, SubChat, SessionRecord, PendingApprovalInfo, HistorianActivityItem, AutomationActionSpec, AutomationWhere, MuseTriggerInfo, MuseTriggerOrigin, AgentScheduleEntry, TeamDef, NormalAgentDef, StandInInfo, BuiltinUpdate, BuiltinUpdateField, AgentConfig, ChannelKind, WorkspaceDescriptor, MessageRecord, FailedRunRecord, UIStateSeenRecord, MessageMakeRecord, ModelInfo, ModelsResponse, ResolvedModelName, ProviderQuota, ProjectSettings, ProjectDocInfo, ProjectSkillInfo, ProjectPlanInfo, GitRemoteInfo, GitCommitInfo, GitChangeInfo, GitSummary, GitIdentity, ProjectContext, ProjectRepoInfo, ProjectMemoryView, ProjectMemoryOrganizeOutcome, SkillInfo, SkillCatalogEntry, ToolsResponse, WorkspaceFileMeta, Attachment, DisplayFile, CtxInfo, ToolEvent, MsgSeg, ApprovalRequest, AnswerBy, ApprovalAddon, ApprovalBrowser, ApprovalRemote, ApprovalReason, ApprovalPreviewI18n, InquiryRequest, MuseTodoEvidence, MuseTodoEvidenceKind, SketchItem, TodoItem, TeamWork, LiveWait, UiMessage, BackendStatusInfo, StoredDesktopConfig, UnitInfo } from '../../../tangu-agent/src/contracts/clientTypes'
export { THINKING_LEVELS, isHomeSession, SHOW_SYSTEM_PROMPT_KEY, isTeamImageAvatar, isIndependentOrbitConfig, CLOUD_WORKSPACE_KEY, ROOTLESS_WORKSPACE_KEY, DEFAULT_LOCAL_WORKSPACE_KEY, DEFAULT_CLOUD_PROJECT, cloudProjectKey, sessionWorkspaceKey, isProjectIconFile } from '../../../tangu-agent/src/contracts/clientTypes'
import type { AgentScheduleEntry, AutomationActionSpec, AutomationWhere, BackendStatusInfo, MuseTriggerInfo, MuseTriggerOrigin, StoredDesktopConfig, UnitInfo } from '../../../tangu-agent/src/contracts/clientTypes'

/** Answer of a Unit's /unit/notes-link (unit/notesLink.ts). */
export interface UnitNotesLink {
  state: 'connected' | 'disconnected' | 'unknown'
  localFiles?: number
  cloud?: { files: number; bytes: number } | null
  merging?: true
  progress?: { done: number; total: number | null } | null
  error?: 'offline' | 'sign-in' | 'failed' | null
}

/** 带时间戳的转写结果(仅在调用方显式要 timestamps 时返回;segments 缺席 = 上游给不了)。 */
export interface AsrTimedResult { text: string; segments?: Array<{ start: number; end: number; text: string }> }

/** Computer Use 正在操控的窗口的一帧。active:false = 现在没人在操控(或本平台/本 helper 不支持)。 */
export interface CuLiveFrame {
  active: boolean
  windowId?: number
  pid?: number
  app?: string
  bundleId?: string
  title?: string
  width?: number
  height?: number
  /** JPEG base64(不含 data: 前缀)。缺失 = 本次没取到画面,看 error。 */
  jpegBase64?: string
  /** 这一帧的序号。带回给下次请求,画面没变时 helper 只回 unchanged、不重编 JPEG。 */
  frameSeq?: string
  /** true = 与你上次见到的那一帧相同,本次不含图。 */
  unchanged?: boolean
  ageMs?: number
  error?: string
  // ── helper 协议 20 起(旧 helper / 整屏旧路径不给)──
  /** Agent 光标位置,相对这一帧的比例 0..1,原点左上。 */
  cursor?: { x: number; y: number }
  /** 最近一次动作;kind 如 click / doubleClick / scroll / type …,seq 单调递增,label 最长 80 字。 */
  lastAction?: { kind: string; seq: number; ageMs: number; x?: number; y?: number; label?: string }
  /** helper 启动以来的动作总数,单调递增。 */
  actionCount?: number
  /** 最近一次 act 带来的 runId。 */
  runId?: string
  /** 这一轮是否还在进行中。 */
  turnActive?: boolean
}

export interface StartRunResult {
  runId: string
  assistantMessageId: string
  userMessageId: string
  /** 引擎真写进本轮上下文的卡片状态(#1086 03a);老引擎不回这个字段。 */
  uiStateSeen?: UIStateSeen[]
}

// ── Special Agents（Historian / Muse;本地）──────────────────────────────────
export interface HistorianConfig {
  /** 总结时为尚未设置图标的会话选择 Emoji；旧引擎缺省视为开启。 */
  autoEmoji?: boolean
  enabled: boolean
  modelId: string
  /** 每 x 轮触发一次维护(标题 + 日志/记忆同一节奏)。 */
  everyRounds: number
  firstRoundTrigger: boolean
  /** independent=自己判断并写日志/记忆(默认);assist=分支出后台讨论,由主 Agent 自己定夺并写入(首轮始终 independent);
   *  fork=尾部分叉判官:用会话模型在全量上下文快照上一次补全出判断(缓存对齐),失败自动回落 independent。 */
  mode: 'independent' | 'assist' | 'fork'
  prompt: string
  /** 自进化自动档:判官额外提名「工作笔记候选」进各 Agent 收件箱,/refine 时供其审阅采纳(09-18 起默认开,引擎启动期一次性迁移翻开老配置)。 */
  harnessCandidates: boolean
  /** 决策闸(beta,开发者选项):「像不像在纠正」改问 Forsion 云端的决策模型,词面兜底。旧引擎没有这个键 = 关。 */
  decisionGate?: boolean
}
export interface MuseConfig {
  enabled: boolean
  modelId: string
  restartWindowHours: number
  maxRestartsPerWindow: number
  maxIterationsPerCycle: number
  maxTodosPerWindow: number
  supervisorPollMinutes: number
  activeHours: { start: number; end: number } | null
  allowedFolders: string[]
  /** 以下四个是 2026-09-10 加的:旧引擎的 GET /agent/special/config 没有它们,读端按可选处理、UI 显示缺省。
   *  权限档(与普通 agent 审批档对齐):ask=越界排队待批 / agent=默认 agent 代批一次 / auto=全开。 */
  mode?: 'ask' | 'agent' | 'auto'
  /** 心跳间隔(分钟;0=只按日程/规则醒来)。2026-09-11 由小时改分钟;旧引擎仍回 heartbeatHours,读端 ×60 兜底。 */
  heartbeatMode?: 'cloud'|'fixed'|'off'
  heartbeatFirstRun?: boolean
  cacheMode?: 'cloud'|'manual'|'off'
  heartbeatMinutes?: number
  cacheKeepalive?: boolean
  cacheKeepaliveMinutes?: number
  /** @deprecated 旧引擎字段(小时),只读不写。 */
  heartbeatHours?: number
  /** 通知策略:immediate=逐条进收件箱 / digest=只发日报。 */
  notify?: 'immediate' | 'digest'
  /** 难活升级给哪个 agent(slug;空=不指定)。 */
  escalateTo?: string
  /** 新对话页的 Muse 开场建议(10-25);旧引擎没有这个键,读端按开处理。 */
  chatStarters?: boolean
  automationSuggestions?: boolean
  /** 用户点过「好」、Muse 可以自动标已读的收件箱类别。 */
  inboxAutoRead?: string[]
  /** 用户点过「这类以后都别管」的类别。 */
  inboxIgnored?: string[]
  /** 一天最多主动找用户几次(0 = 不限)。 */
  maxDmPerDay?: number
}

/** GET /agent/special/muse/library 的一项(Library 相对路径;dir=目录)。 */
export interface MuseLibraryEntry { path: string; size: number; mtime: number; dir: boolean }
/** 记忆补记与会话整理(12-04 方案 B,引擎 specialAgentsConfig.ts 的 MemoryUpkeepConfig;设置 › AI › 记忆 写它)。旧引擎没有这一段。 */
export interface MemoryUpkeepConfig {
  /** 让 Agent 记住你:关 = 不注入记忆、不给 remember、补记和自动整理都停,已有内容不动。 */
  remember: boolean
  /** 搜索和引用过去的对话:关 = 不给 search_sessions / read_session,召回不带过去对话的片段。 */
  pastSessions: boolean
  /** 自动整理(补记候选核对来源后写进记忆);各 Agent 的「立即整理」不受它管。 */
  dailyTidy: boolean
  /** Agent 没记时帮它补(卜算子关着也照跑)。 */
  fillIn: boolean
  /** 每几轮看一次(1–20):补记数没记的轮数,摘要数总轮数。 */
  everyRounds: number
  summary: boolean
  /** 第一轮起标题(只看用户的话)。 */
  autoTitle: boolean
  /** 随对话更新标题(写摘要时顺带改,缺省关)。 */
  titleFollows: boolean
  autoEmoji: boolean
  /** 补记时一并提名工作方法。 */
  harnessCandidates: boolean
  /** 后台模型的额度用完时,补记 / 摘要 / 起标题改用对话的模型(只有本机引擎有,缺省开)。 */
  chatModelFallback: boolean
}
export interface SpecialAgentsConfig { historian: HistorianConfig; muse: MuseConfig; memory?: MemoryUpkeepConfig }
// P1-K10b
/** 引擎给**远程来源**(手机经隧道 / 设备页 / 局域网 / P2P)的 GET /agent/special/config 投影(`remote: true`):只有开关与两个节奏值,
 *  提示词、授权文件夹、模型、活跃时段、预算、通知 / 升级对象这条路由都不回(Muse 的权限档 / 心跳另经 muse/status 可读)。
 *  整份 SpecialAgentsConfig 结构上也满足它 —— 只读这几个字段的调用点用它。 */
export interface SpecialAgentsSummary {
  historian: Pick<HistorianConfig, 'enabled' | 'everyRounds'>
  muse: Pick<MuseConfig, 'enabled' | 'supervisorPollMinutes'>
}
/** Muse settings the Forsion admin manages for this account. `config` still holds the user's own values. */
export interface MuseControlView {
  unreadable: boolean
  fields: Array<'heartbeat' | 'cache' | 'activeHours' | 'model'>
  settings: {
    heartbeat?: { mode: 'cloud' | 'off' } | { mode: 'fixed'; minutes: number }
    cache?: { mode: 'cloud' | 'off' } | { mode: 'manual'; minutes: number }
    activeHours?: 'all' | { start: number; end: number }
    model?: 'cloud-background'
  }
}
/** GET /agent/special/config 的回包:本机整份(+ 默认提示词);云端整份形状 + cloud:true;远程来源只有摘要 + remote:true。 */
export type SpecialConfigResponse =
  | { config: SpecialAgentsConfig; museControl?: MuseControlView; defaults?: { historianPrompt: string }; cloud?: boolean; remote?: undefined; /** 补记和摘要的模型此刻用完了额度。 */ memoryModelOut?: boolean }
  | { config: SpecialAgentsSummary; remote: true; museControl?: undefined; defaults?: undefined; cloud?: undefined }

/** GET /agent/special/muse/starters 的一条:用户照原样就能发的一句话;source.label 原样出现在 text 里,桌面把它画成链接。 */
export interface MuseStarter {
  id: string
  text: string
  source: { kind: 'calendar' | 'note' | 'todo' | 'session' | 'web' | 'muse'; label: string; ref?: string }
}
/** GET /agent/special/muse/automation-suggestions 的一条(11-22 方案 A):Muse 觉得可以交给自动化的事 + 一份规则草稿。
 *  rule 是引擎按 manage_automation 同一套校验过的触发与动作;桌面点开 = 拿它当草稿填画布,保存才建规则。 */
export interface MuseAutomationSuggestion {
  id: string
  title: string
  why: string
  source: { kind: 'calendar' | 'note' | 'todo' | 'database' | 'computer' | 'muse'; label: string; ref?: string }
  rule: Pick<MuseTriggerInfo, 'desc' | 'cond' | 'prompt' | 'cooldownHours' | 'actions' | 'only' | 'maxPerDay'>
}
export interface MuseTodo {
  id: string
  title: string
  detail: string | null
  status: 'pending' | 'injected' | 'done' | 'dismissed'
  source_session_id: string | null
  created_at: string
  /** 依据(11-20 起 add_muse_todo 必填);老待办 / 老引擎没有 → 空数组或缺省。 */
  evidence?: MuseTodoEvidence[]
}
export interface MuseStatusInfo {
  heartbeatAdvice?: {active:boolean; minutes:number; cacheMinutes:number; tier?:string; reason:string; reserve?:number; used?:number;
    limit?:number; history?:number[]; forecast?:number|null; candidatePct?:number|null; checkedAt:number}
  enabled: boolean
  /** 这四个远程来源拿不到(引擎 routes/special.ts remoteMuseStatusView:设备页 / 手机整端切过去时缺席),读端自己兜底。 */
  hasModel?: boolean
  running: boolean
  restartsThisWindow?: number
  maxRestartsPerWindow?: number
  lastCycleAt: number | null
  lastError?: string | null
  sessionId: string | null
  /** 主动消息下面的反馈按钮开到这个时刻(磨合期 14 天,epoch ms)。旧引擎 / 还没跑过周期 = 没有。 */
  feedbackUntil?: number | null
  /** 旧引擎没有下面四个字段(可选,读端兜底)。 */
  mode?: 'ask' | 'agent' | 'auto'
  heartbeatMinutes?: number
  pendingApprovals?: number
  libraryDir?: string
  /** 自建 Space(2026-09-11):插件目录 + 内容戳(变了 → 只重载 agent-muse 插件)。旧引擎无 → undefined = 不同步。 */
  spaceDir?: string
  spaceStamp?: number
  /** Muse 自己定的休眠(set_next_wake,2026-09-24):心跳暂停到这个时刻;null = 醒着。旧引擎无此字段。 */
  sleepUntil?: number | null
  sleepReason?: string | null
  /** 面板点了「叫醒」、那一轮还没起(2026-11-08)。旧引擎 / 远程来源没有这个字段 → 面板不出「叫醒」。 */
  wakePending?: boolean
  /** 上一次叫醒在等什么(userActive / locked,请求还留着)或为什么作废(budget / restartCap / noModel / disabled)。 */
  wakeBlocked?: 'locked' | 'userActive' | 'budget' | 'restartCap' | 'disabled' | 'noModel' | null
  /** 后台额度用完、停着;null = 没停。旧引擎、读不出、远程来源 = 没有这个字段。 */
  quotaPause?: import('../../../tangu-agent/src/contracts/quotaPause').QuotaPauseView | null
}

/** Muse Space「今日简报」的布局协议(引擎与宿主共用一份契约,见 tangu-agent/src/contracts/museSpace.ts)。 */
export type { MuseSpaceView, MusePlacementOp, MuseSpaceCard, MuseCardRef, MuseBuiltinCard, MuseSpaceProposal } from '../../../tangu-agent/src/contracts/museSpace'
export interface MuseUsageStats {
  calls: number
  input: number
  output: number
  reportedInput: number
  cached: number
}
export interface MuseRuntimeRound {
  startedAt: number
  endedAt: number | null
  status: string
  model: string | null
  trigger: 'heartbeat' | 'rule' | 'schedule' | 'manual' | 'unknown'
  settings: Pick<MuseConfig, 'mode' | 'heartbeatMinutes' | 'cacheKeepalive' | 'cacheKeepaliveMinutes'> | null
  run: MuseUsageStats
  keepalive: MuseUsageStats
  lastRefreshAt: number | null
}
/** GET /agent/special/muse/rounds 的一行(面板「最近几轮」,2026-11-08)。trigger = 引擎 cycleTrigger 的原串:
 *  manual / heartbeat / catchup(额度恢复后补跑)/ rule:<id>+<id> / schedule:<名字>+<名字>;升级前跑的轮次没记 → null。 */
export interface MuseRoundInfo extends Partial<import('../../../tangu-agent/src/contracts/quotaPause').RoundQuota> {
  runId: string
  sessionId: string
  status: string
  trigger: string | null
  startedAt: number
  endedAt: number | null
  files: number
  todos: number
  error: string | null
}

/** POST /agent/special/muse/triggers 的 upsert 入参(snake_case 对齐引擎校验)。
 *  actions:数组=设置;null=显式清空(回到 Muse/agentSlug 旧语义);缺席=保留旧值。 */
export interface MuseTriggerUpsert {
  id?: string
  /** 打开编辑器时那份规则的 rev:引擎比对,对不上回 409(编辑期间被 Muse / 引擎改过)。不带 = 不比对。 */
  expectedRev?: string
  /** 谁发起的这次 upsert(引擎按它决定「能不能把停用的规则开回来」):
   *  'plugin-ensure' = 插件每次 setup 的**幂等重放**(不是用户意图)—— 引擎自动停用(排空封顶断环 / 配置错误)
   *  与用户显式停用都不许被它开回来,否则安全闸每次启动自动松开、停用原因还被抹掉;
   *  'user' = 面板启停 / 构建器保存这种**显式**操作,可以开回来,且停用会记成 disabledBy='user';
   *  缺席 = 「没人认领」的停用(如宿主禁用插件时逐条关的),照旧能被后续 ensure 开回来 ——
   *  那正是「用户重新启用插件 → setup 再 ensure 一次 → 规则复活」这条既有生命周期,别给它加 actor。 */
  actor?: 'plugin-ensure' | 'user'
  desc: string
  cond_type: MuseTriggerInfo['cond']['type']
  /** 新触发源的参数(按 GET /agent/special/automation/sources 的表)。 */
  params?: Record<string, string | number>
  /** 缺席 = 保留:启停开关和编辑保存都不动观察。false = 转成启用,只有用户点的才发。 */
  observe?: boolean
  /** 「只在」:undefined=保留,null=清空。 */
  only?: MuseTriggerInfo['only'] | null
  max_per_day?: number | null
  path?: string
  n?: number
  match?: string
  time?: string
  time_zone?: string
  datetime?: string
  interval?: string
  event?: 'row_added' | 'cell_changed'
  vault?: string
  column_id?: string
  /** cell_changed 多列监听(与 column_id 取并集;引擎去重排序,单列归回 columnId)。⚠️与 column_id 同为整量 upsert 的一部分,漏发即抹列。 */
  column_ids?: string[]
  equals?: string
  /** db_changed 附加条件(与 equals AND;row_added / cell_changed 都可用)。⚠️空数组一律发 undefined,
   *  否则引擎按 JSON 比对认为 cond 变了 → 每次保存都重置游标/冷却。 */
  where?: AutomationWhere[]
  prompt?: string
  cooldown_hours?: number
  agent_slug?: string
  enabled?: boolean
  actions?: AutomationActionSpec[] | null
  /** 插件随包模板的出处:要过目的模板草稿存下时原样带回(引擎核模板在、版本对得上;只是记录,不放行任何动作)。 */
  origin?: MuseTriggerOrigin
}
/** GET /agent/special/automation/plugin-templates 的一项(插件随包自动化模板;只认这台电脑的桌面引擎)。 */
export interface PluginTemplateInfo {
  key: string
  name?: { zh: string; en: string }
  description?: { zh: string; en: string }
  params: Array<{ key: string; type: 'db' | 'file' | 'folder' | 'number' | 'text' | 'agent'; name: { zh: string; en: string }; default?: string | number }>
  rev?: string
  /** 有值 = 模板无效(原因,英文);name 等可能缺。 */
  invalid?: string
  /** 代入后含 agent_run / send_message:不给开关,只能开成草稿让人看过再存。 */
  needsReview: boolean
  instance?: {
    id: string
    enabled: boolean
    edited: boolean
    updateAvailable: boolean
    /** 新版加了参数 / 换了参数类型:不自动跟,原因。 */
    updateBlocked?: string
    /** 被「插件停用」关掉的:插件启用后自动开回。老引擎没有。 */
    pausedByPlugin?: boolean
  }
}
/** 只读列表(`?sync=0`)的整份回包:模板项 + 规则条数与上限 + 插件此刻是否停用中。 */
export interface PluginTemplateList {
  templates: PluginTemplateInfo[]
  ruleCount: number
  maxRules: number
  pluginPaused: boolean
}
/** 只读草稿(`/plugin-templates/draft`)的回包:什么都没建;draft 带解析出的库。 */
export interface PluginTemplateDraftResult { ok: true; draft: PluginTemplateDraft; needsReview: boolean }
/** 商店条目的只读草稿(`/automation/template-draft`):missing = 还没填的参数键(草稿里留着 {{param.x}},构建器挡保存)。 */
export interface MarketAutomationDraftResult extends PluginTemplateDraftResult { missing?: string[] }
/** 规则导出(`/automation/export`,只读):模板格式的 automation.json;replaced = 被换成参数位的本机值(只给作者看)。 */
export interface AutomationExportResult {
  ok: true
  template: {
    formatVersion: 1
    name: { zh: string; en: string }
    description?: { zh: string; en: string }
    params?: Array<{ key: string; type: string; name: { zh: string; en: string }; default?: string | number }>
    requiresPlugins?: Array<{ id: string; name: { zh: string; en: string } }>
    rule: Record<string, unknown>
  }
  replaced: Array<{ path: string; key: string; value: string; type?: string }>
  /** 参数位超过商店上限时带上:弹窗里把多出来的改回固定值才能保存 */
  maxParams?: number
}
/** enable / reset 的回包:needs-review 也是 200(ok:false + draft,upsert 形状);别的失败走 HTTP 错误。 */
export type PluginTemplateOpResult =
  | { ok: true; trigger: MuseTriggerInfo }
  | { ok: false; error: string; detail?: string; draft?: PluginTemplateDraft }
/** 要过目的模板交回的草稿:upsert 入参形状 + origin;reset 交回的还带实例 id 与 expectedRev(提交走版本化更新)。 */
export type PluginTemplateDraft = MuseTriggerUpsert & { origin: MuseTriggerOrigin }
/** GET /agent/special/automation/sources 的一行:触发源注册表投影(类型菜单直接从这里出)。 */
export interface TriggerSourceInfo {
  id: string
  group: 'time' | 'computer' | 'forsion' | 'external' | 'plugin'
  name: { zh: string; en: string }
  params: Array<{ key: string; type: 'app' | 'number' | 'text'; name: { zh: string; en: string }; required?: boolean; hidden?: boolean; min?: number; max?: number; default?: string | number }>
  requires: string[]
  eventSource: string
  defaultCooldownHours?: number
  timed?: boolean
  available: boolean
  /** available=false 时的 notice code。 */
  reason?: string
}
/** GET /agent/special/automation/actions 的目录项(tool_call 步骤选择器+参数表单生成)。 */
export interface AutomationActionCatalogItem {
  name: string
  description: string
  parameters: { type?: string; properties?: Record<string, { type?: string; description?: string; enum?: string[] }>; required?: string[] }
  dangerous?: boolean
}
/** 动作链执行账本行(GET /agent/special/automation/executions)。 */
export interface AutomationExecutionInfo {
  id: string
  trigger_id: string
  origin: 'auto' | 'manual' | string
  status: string
  steps: { executionRunId?: string; executionStatus?: string; type: string; tool?: string; ok: boolean; summary: string; observed?: boolean; target?: string; row?: string }[]
  error: string | null
  created_at: string
}
/** agent 自动化的常驻会话(每规则一条;运行历史=该会话的 runs)。 */
export interface AutomationSessionInfo {
  id: string
  title: string
  triggerId: string | null
  agentSlug: string | null
  created_at: string
  updated_at: string
}
export interface AutomationRunInfo {
  id: string
  status: string
  tokens_total: number | null
  error: string | null
  created_at: string
  updated_at: string
}

/** GET /agent/special/schedule 的单个 agent 日程(db=DbFile 原样,Calendar 合成只读源用)。 */
export interface AgentScheduleInfo {
  slug: string
  name: string
  db: {
    version: number
    name: string
    columns: { id: string; name: string; type: string }[]
    rows: { id: string; cells: Record<string, unknown> }[]
  }
  entries: AgentScheduleEntry[]
}
/** POST /agent/special/schedule/:slug/entries 的 upsert 入参。 */
export interface AgentScheduleEntryUpsert {
  id?: string
  name: string
  date?: string
  repeat?: string
  auto?: boolean
  prompt?: string
  description?: string
  todo?: boolean
}

/** 默认 Agent slug(无 agentSlug 时后端落此;新会话选择器默认高亮)。 */
export const DEFAULT_AGENT_SLUG = 'xyra'

/** 丝滑光标开关(localStorage,**缺席=关**;smoothCaret.ts 全局模块 + 设置→外观)。 */
export const SMOOTH_CARET_KEY = 'forsion_tangu_smooth_caret'
/** 划线条的排法(localStorage,**缺席 = 'tools'**:本视图的工具在前;'actions' = 动作在前。selectionActions.ts + 设置→外观)。 */
export const SELECTION_BAR_ORDER_KEY = 'forsion_selection_bar_order'
/** 划线条上每个动作放哪 / 排序 / 划选后自动 / 结果卡上次选的语言(JSON;2026-11-21,selectionActions.ts + 设置→外观「划线菜单」管理表)。
 *  只存用户动过的;读不出来 ≠ 空(按缺省显示、不写回,用户再改时先把原件留到 `<键>.unreadable`)。 */
export const SELECTION_ACTION_PREFS_KEY = 'forsion_selection_actions'
/** UI 缩放(uiZoom.ts 真源;放这儿是为了让跨窗同步的白名单不必反向依赖 uiZoom)。 */
export const UI_ZOOM_KEY = 'forsion_ui_zoom'
/** 界面语言(i18n.tsx 真源;同上)。 */
export const LOCALE_KEY = 'tangu_locale'

/** 界面字体三档(localStorage,**缺席=跟随主题**;uiFont.ts + 设置→外观)。 */
export const FONT_UI_KEY = 'forsion_tangu_font_ui'
export const FONT_BODY_KEY = 'forsion_tangu_font_body'
export const FONT_MONO_KEY = 'forsion_tangu_font_mono'

/** Agent 列表的全局 meta:展示顺序 + 用户选定的默认 agent。 */
export interface AgentsMeta { order: string[]; defaultSlug: string }

/** ~/.tangu/providers.json 一项(desktop Providers 页编辑;apiKey 只在本机文件,不进 renderer 之外)。 */
export interface DirectProviderConfig {
  providerId: string
  baseUrl: string
  apiKey?: string
  modelIds?: string[]
  /** 该 provider 的生图模型 id(OpenAI 兼容 /images/generations;generate_image 用)。 */
  imageModelIds?: string[]
  /** 该 provider 的视频模型 id(generate_video 用;厂商按模型名认,认不出的不能拍)。 */
  videoModelIds?: string[]
  /** 该 provider 的语音合成模型 id(OpenAI 兼容 /audio/speech;朗读用)。 */
  ttsModelIds?: string[]
  /** 该 provider 的语音识别模型 id(OpenAI 兼容 /audio/transcriptions;语音输入用)。 */
  asrModelIds?: string[]
  /** 该 provider 里**没有**多模态的模型(黑名单;默认都算能看图)。命中的模型遇图转交辅助视觉模型。 */
  noVisionModelIds?: string[]
  /** 推理协议;缺省 OpenAI 兼容 /chat/completions。从 Claude Code / Codex 导入的连接带 anthropic-messages / openai-responses。 */
  protocol?: 'openai' | 'anthropic-messages' | 'openai-responses'
}

/** 导入本机配置的一行(主进程给的,不含 key)。 */
export interface LocalProviderCandidate {
  id: string
  source: 'cc-switch' | 'claude-code' | 'codex'
  name: string
  host: string
  keyTail: string
  models: string[]
  exists: boolean
}

/** 「设置 → Git」(引擎 config.json 的 git 段):PROJECT 详情的 git 动作与 agent 自己建分支 / 写提交时都照它。 */
export interface GitSettings {
  branchPrefix: string
  commitInstructions: string
  forceWithLease: boolean
  /** 提交身份:只在这台电脑的 git 没配名字 / 邮箱时用;空 = 由 Forsion 账号推出来。 */
  identityName: string
  identityEmail: string
}

// ── 跨生态 MCP 发现(desktop discovery:scan;electron/discovery/types.ts)──

export type DiscoveryEcosystem = 'claude-code' | 'codex' | 'hermes' | 'kimi-code' | 'zcode' | 'antigravity'

export interface DiscoveredMcp {
  ecosystem: DiscoveryEcosystem
  name: string
  config: McpServerConfigEntry
}

export interface DiscoveryResult {
  mcpServers: DiscoveredMcp[]
}

/** 环境检测一项(首启向导;installId 为 env:run 的 opaque 凭据)。 */
export interface EnvProbeResult {
  tool: string
  found: boolean
  version: string | null
  installId: string | null
  installCommand: string | null
  /** 缺失时的手动下载页(老宿主没有这个字段)。 */
  downloadUrl?: string | null
}

/** 镜像连通性测试结果(每个 registry 目标一行)。 */
export interface MirrorTestResult {
  mirror: 'default' | 'china'
  targets: Array<{ name: string; url: string; ok: boolean; status: number; latencyMs: number; error?: string }>
}

/** ~/.tangu/mcp.json 一项。 */
export interface McpServerConfigEntry {
  cwd?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  transport?: 'stdio' | 'http' | 'sse'
  headers?: Record<string, string>
  timeoutMs?: number
  enabled?: boolean
  oauth?: { clientId?: string; scopes?: string[] }
  /** 从商店连上的连接器:目录 id(宿主同步地址、引擎读 alwaysAsk)。编辑时原样带着,别丢。 */
  connector?: string
  /** 按远端工具名收紧:off 不下发、ask 每次都问(连接器设置页写)。编辑时原样带着。 */
  tools?: Record<string, 'ask' | 'off'>
}

/** 连接器目录的一条(electron/connectorCatalog.ts 校验过的形状)。 */
export interface ConnectorEntry {
  id: string
  kind: 'remote-mcp' | 'builtin'
  status: 'published' | 'retired'
  order: number
  name: { zh: string; en: string }
  description: { zh: string; en: string }
  url?: string
  oauth?: { clientId?: string; scopes?: string[] }
  auth?: { type: 'user-key'; applyUrl: string }
  alwaysAsk?: string[]
  iconUrl?: string
}
export interface ConnectorCatalog { connectors: ConnectorEntry[]; fetchedAt: number | null; offline: boolean }

/** 官网更新动态的一篇(forsion.net/releases;主进程校验过形状)。 */
export type { WebsiteRelease }

/** 应用内自动更新状态(electron-updater 经 'updater:status' 广播;mac 仅检测)。 */
export interface UpdaterStatusInfo {
  /** APK version without enabling desktop-only appVersion capabilities. */
  installedVersion?: string
  phase: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'unsupported'
  version?: string
  releaseNotes?: string
  /** 同一节的英文版(CHANGELOG.en.md);没有就只有 releaseNotes */
  releaseNotesEn?: string
  percent?: number
  /** 'unreachable' = 官网和 GitHub 都没答上;'github-only' = GitHub 下不动,官网还没有这一版 */
  error?: string
  /** 这次从哪儿下(官网 / GitHub) */
  source?: 'website' | 'github'
  /** 安装包字节数(知道才有) */
  size?: number
  /** 差量下载估计要下的字节数(主进程估出来、且比整包小才有);老主进程不带 */
  downloadSize?: number
  transferred?: number
  total?: number
  /** 自动换过源:原来那边 */
  fallbackFrom?: 'website' | 'github'
  /** 能手动换到另一边:下载中,或下载前的「有新版」(新主进程才在 available 时带) */
  canSwitch?: boolean
  /** mac:已在浏览器里开了 .dmg 的下载链接 */
  opened?: boolean
  /** mac:只能在浏览器里下 .dmg 手动装;false = 应用内下载安装。缺省(老主进程)= mac 手动 */
  manualInstall?: boolean
  /** mac:应用内自装没成,已退回下载安装包 */
  selfInstallFailed?: boolean
  /** mac:点了重启并安装,正在准备 */
  preparing?: boolean
  /** 这一版从 GitHub 下、能应用内装:主窗在后台自动开始下载,下好再提示;官网源仍等用户点 */
  autoDownload?: boolean
  /** 只在 downloaded 时:等重启期间又出了更新的一版、能在后台从 GitHub 下。主窗(没跳过它的话)调 downloadUpdate({ auto, version: 它 }),主进程那时才换掉手上这份 */
  newerVersion?: string
  /** 只在 downloaded 时:等重启期间又出了更新的一版,但不在后台自动换(首选官网 / mac 手动装 / 卡片上换过源 / GitHub 上没这台的包)。
   *  卡片上提示「有更新的版本」,用户点了才调 getNewerUpdate(它)。和 newerVersion 互斥 */
  newerManual?: string
  /** 最近一次检查时两边各自的版本:没答上的那边没有这一格,null = 答了但没有能用的;老主进程不带 */
  sourceVersions?: SourceVersions
}

/** 已配对的来访设备(本机 unitWeb 的 T1 局域网配对;令牌只存 hash)。 */
export interface UnitPairedDevice {
  id: string
  name: string
  createdAt: number
}

export interface AuthAccountInfo {
  id: string
  cloudUrl: string
  username?: string
  nickname?: string
  active: boolean
}

export interface AuthStatusInfo {
  accountId?: string | null
  loggedIn: boolean
  /** token 是否仍有效:true=有效,false=已失效(401/403),null=未校验/离线(不确定)。用于检测登录过期。 */
  tokenValid?: boolean | null
  cloudUrl: string
  username: string | null
  nickname?: string | null
  avatar?: string | null
  membershipTier?: string | null
  tokenSource: 'tangu-login' | null
  /** managed 模式下的引擎进程态;null=external/无 agent 后端形态(前端不渲染引擎态)。 */
  backendState?: 'stopped' | 'starting' | 'ready' | 'crashed' | null
}

/** 插件沙箱(electron/pluginSandbox.ts;契约 tangu-agent/docs/plugin-sandbox.md)。 */
export interface PluginSandboxResult { ok: boolean; code?: string; error?: string; text?: string; image?: string }
/** 带给沙箱首屏的界面状态:语言(zh / en)+ 主题那几把 localStorage 键。 */
export interface PluginSandboxUi { locale: string; storage: Record<string, string> }
export interface PluginSandboxState {
  running: boolean
  pluginId?: string
  name?: string
  version?: string
  dir?: string
  sessionId?: string
  status?: import('../../../tangu-agent/src/contracts/pluginSandbox').SandboxStatus | null
  /** 用户那份 Forsion 里装没装这一份(11-28;status 里也有,status 还没回来时看这里)。 */
  installed?: SandboxInstalled | null
  /** 最近一步(start / screenshot / click …)与最近一张截图的时刻(图另向 lastShot 要)。 */
  lastOp?: { op: string; at: number; target?: string }
  shotAt?: number
  /** 没在跑时:上一个沙箱与停下的原因。 */
  last?: { pluginId: string; name: string; version: string; dir: string; sessionId?: string; reason: 'stopped' | 'idle' | 'exited'; at: number }
}
export interface PluginSandboxReport { note: string; sessionId?: string; pluginId: string; name: string }
type SandboxInstalled = import('../../../tangu-agent/src/contracts/pluginSandbox').SandboxInstalled
/** 安装的结果(electron/pluginSandbox.ts SandboxInstallResult)。code:no_sandbox / changed 确认期间沙箱换了插件 / store 同一个插件另装着 / same 装的就是这一份 / error。 */
/** 闲置自停前的提示:stopAt = 父进程打算停的时刻(毫秒),idleMinutes = 多久没人用算闲置。 */
export interface PluginSandboxIdleWarn { stopAt: number; idleMinutes: number }
export interface PluginSandboxInstallResult {
  ok: boolean; pluginId?: string; code?: 'no_sandbox' | 'changed' | 'store' | 'same' | 'addon' | 'error'; error?: string; installed?: SandboxInstalled | null; cancelled?: boolean
  /** 装进去的是带工具 / 技能的拓展(12-18 起)。 */
  addon?: boolean
  /** 拓展装上了,但开发副本没撤下来(加载名单读不出)。 */
  devCopyKept?: boolean
}
export interface PluginSandboxApi {
  /** ui.storage = 本窗的主题键(沙箱首屏照着画);语言由主进程按自己的界面语言给。deadline = 引擎给这次动作的期限(Date.now() 毫秒),排队排过了主进程就不做了。reveal = 用户在界面上点的,起好后把沙箱窗口叫到前面。 */
  exec(op: string, args: Record<string, unknown>, origin: { sessionId?: string; deadline?: number; reveal?: boolean; ui?: { storage: Record<string, string> } }): Promise<PluginSandboxResult>
  state(): Promise<PluginSandboxState>
  /** 最近一张截图;只给发起这个沙箱的对话(别的对话 = null)。 */
  lastShot(sessionId: string): Promise<{ image: string; at: number } | null>
  show(): Promise<boolean>
  stop(): Promise<void>
  reset(): Promise<PluginSandboxResult>
  /** 「安装到我的 Forsion」:主进程先弹确认框;用户取消 = cancelled。code 见 PluginSandboxInstallResult。 */
  install(): Promise<PluginSandboxInstallResult>
  matchesZip?(id: string, digest: string): Promise<boolean>
  installZip?(file: string, runId: string, deadline: number): Promise<import('../../shared/localPluginZip').LocalZipInstall>
  cancelZip?(runId: string): void
  /** 这份插件目录装没装进用户那份(沙箱停了的卡片用;不是插件目录 = null)。 */
  installedOf(dir: string): Promise<SandboxInstalled | null>
  /** 主窗切到插件的 Space,没有就开它的设置页(settings = 直接开设置页)。 */
  openInstalled(pluginId: string, settings?: boolean): Promise<void>
  onChanged(cb: (s: PluginSandboxState) => void): () => void
  onReport(cb: (r: PluginSandboxReport) => void): () => void
}
export interface PluginSandboxSelf {
  deepTrial?: true
  pluginId: string
  name: string
  version: string
  dir: string
  appVersion: string
  ui?: PluginSandboxUi
  /** 演示舞台(插件的 ctx.stage 起的那份):不装开发副本、没有沙箱条;普通沙箱没有这一段。 */
  stage?: import('../../shared/pluginStage').StageChildInfo
  /** 宿主自动跑拓展样例的那个实例才有(12-09):baseData = 被测拓展在用户那份里能不能读原插件另存的数据;对话框一律取消。 */
  samples?: { baseData: boolean; baseDataBy?: Record<string, boolean> }
}

/** preload 注入的 window.tangu(浏览器内调试时缺省,backend/auth 能力按需探测)。 */
declare global {
  interface Window {
    tangu?: {
      /** 宿主平台('darwin' | 'win32' | 'linux');静态值,渲染层据此调标题栏留白。 */
      platform?: string
      /** 整窗重载,由主进程发(打包版里渲染层自己 location.reload() 会被拦下);渲染层统一用 reloadWindow.ts。 */
      reloadWindow?(): Promise<void>
      /** 只读状态检查:不安装 helper、不触发系统授权。 */
      desktopPermissionsStatus?(): Promise<DesktopPermissionsSnapshot>
      /** 仅由用户点击触发:打开系统授权引导;Computer Use 缺失时安装/启动。 */
      desktopPermissionRequest?(id: DesktopPermissionId, options?: DesktopPermissionRequestOptions): Promise<DesktopPermissionsSnapshot>
      /** 用户主动验证 Computer Use,可能探测实际屏幕访问。 */
      desktopPermissionsVerify?(): Promise<DesktopPermissionsSnapshot>
      /** 仅由用户点击触发:清掉这一项 Computer Use 权限的旧授权记录(tccutil reset)、重启助手并重新登记,等同系统设置里的「−」再「+」。 */
      desktopPermissionRepair?(id: DesktopPermissionId, options?: DesktopPermissionRequestOptions): Promise<DesktopPermissionsSnapshot>
      /** 离开权限页关闭指导窗;main 同时处理尚未完成的 request 取消竞态。 */
      desktopPermissionsCloseGuide?(): Promise<void>
      /** 插件沙箱的控制面:只有用户那份桌面 Forsion 有(沙箱自己、web、mobile 都没有)。 */
      pluginSandbox?: PluginSandboxApi
      /** 本进程就是插件沙箱:自身信息 + 沙箱条上的按钮(报告问题 / 安装 / 重置)转给父进程。普通实例没有这个键。 */
      sandbox?: {
        self: PluginSandboxSelf
        onDeepTrial?(run: import('../../shared/addonDeepSource').DeepTrialRunner): void
        /** install 带 note 'force' = 回执卡上的「重新安装」;openHost = 在我的 Forsion 打开;close = 关闭沙箱;keepAlive = 闲置提示上的「继续用」。 */
        action(a: 'report' | 'install' | 'reset' | 'openHost' | 'close' | 'keepAlive', note?: string): Promise<boolean>
        changed(): void
        saveRecording?(bytes: ArrayBuffer, ext: string): Promise<string | null>
        installed?(): Promise<SandboxInstalled | null>
        onInstalled?(cb: (v: SandboxInstalled | null) => void): () => void
        onInstallResult?(cb: (r: PluginSandboxInstallResult & { origin: 'sandbox' | 'host' }) => void): () => void
        idleWarn?(): Promise<PluginSandboxIdleWarn | null>
        onIdleWarn?(cb: (v: PluginSandboxIdleWarn | null) => void): () => void
      }
      /** 演示舞台的通道(宿主的 ctx.stage 按插件 id 调;插件别直接调)。 */
      pluginStage?: { exec(pluginId: string, op: string, args: Record<string, unknown>): Promise<{ ok: boolean; code?: string; error?: string } & Record<string, unknown>> }
      /** 电脑历史(主进程 electron/computerHistory.ts);无 agent 后端的产品形态没有这个键。 */
      computerHistory?: ComputerHistoryApi
      /** Tangu Web(浏览器云端客户端)标志:由 web 垫片注入;共享组件据此解闸云端可用特性(如技能)。 */
      cloudWeb?: boolean
      /** 移动端(Capacitor/Android)标志:由 mobile 垫片注入;Inbox 等据此走设备本地存储实现。 */
      mobile?: boolean
      /** 手机 App 是哪一种;没给 = 安卓(手机版网页也算安卓)。电脑的系统看 platform。 */
      mobilePlatform?: 'android' | 'ios'
      socialShare?: import('./services/socialShare').SocialShare
      /** 手机 App:桌面图标能跟随**内置**应用图标(系统只许在安装包自带的图标之间切换);mobile 垫片注入。 */
      launcherIcon?: boolean
      /** unit 设备页标志(B 端渲染,unitShim 注入):本页是另一台设备曝出来的 Forsion 面 ——
       *  插件清单走对方的 unit/plugins,无 vault 桥(本地 vault 面 = v2.1)。 */
      unitPage?: boolean
      /** Unit page opened by the account owner through the relay: the Unit's link to the account's cloud notes, and the call
       *  that connects it (rejects with `code`). null = nothing to show. `details` also asks the cloud for its size. */
      notesLink?: (details?: boolean) => Promise<UnitNotesLink | null>
      connectNotes?: () => Promise<UnitNotesLink>
      /** Explicit target accepted by the Unit projection, for this launch only. */
      unitLaunchSpace?: string
      /** 服务器 Unit 自己的网页主入口(/web/ 这类 projection=public 的投射,unitShim 注入;与 unitPage 同在)。
       *  页面账号就是来访者本人,所以 Forsion Extend 的账号 / 商店页在这里放行;看别的设备的设备页没有这个标志,照旧挡住。 */
      unitPublicEntry?: boolean
      /** The operator's public Unit directory (web shim, public entries with an account only): other web entries of
       *  this operator the visitor can switch to. `{ status, json }` of the account service's GET /units/web-entries;
       *  see components/webEntries.ts for the shape. Absent = no directory, the account panel draws no Unit section. */
      unitWebEntries?: () => Promise<{ status: number; json: unknown }>
      /** 设备页以**远端身份**驱动对方的引擎(unitShim 注入;便携 Unit 的工作区主人 projection=local 不算):
       *  引擎按远程钳制 —— 审批改参数被拒(REMOTE_ARGS_OVERRIDE_FORBIDDEN)、「总允许」降成单次,界面据此收起这两样。 */
      remoteCaller?: boolean
      /** 委托管理员角色(unitShim 按 unit/whoami 的 role 注入,只在 Unit 网页的这一种来路出现):壳只做 Agent 管理,
       *  白名单外的请求不发、入口收起。判断一律走 services/delegatedAdmin.ts 的 isDelegatedAdmin()。 */
      delegatedAdmin?: { name: string }
      /** A local engine sharing the active vault filesystem. Cloud/virtual vaults never qualify.
       *  pluginScripts: the engine has no shell (host is false) but runs the scripts that ship inside an installed plugin's skill
       *  folder through run_plugin_script (a multi-account engine). Plugins that fetch with a bundled script switch to that path. */
      executionCapabilities?: { host: boolean; pluginScripts?: boolean }
      /** Explicit host filesystem availability; published cloud Units set false. */
      hostFiles?: boolean
      /** Verified account config installed synchronously before stores initialize. */
      initialConfig?: StoredDesktopConfig
      account?: import('./amadeus/plugins/types').PluginAccount
      /** Verified Extend renderer is bundled with the mobile host. */
      extendMobile?: boolean
      /** 「这台手机」本机引擎(Android App,mobile/src/localEngine.ts;见 services/engine/phoneEngine.ts)。web / 桌面恒无。 */
      localEngine?: import('./services/engine/phoneEngine').PhoneEngineHost
      getConfig(): Promise<StoredDesktopConfig>
      /** config.json / provider-auth.json 读坏后从 .bak 恢复过:最近一次的时刻与恢复到的版本时刻(epoch ms);没有 = null。 */
      configRecoveryNotice?(): Promise<{ at: number; version: number } | null>
      clearConfigRecoveryNotice?(): Promise<void>
      documentTasks?: import('../../shared/documentTasks').DocumentTaskClaimsApi
      /** 普通网页只在本浏览器保存聊天、生图、后台和识图模型。 */
      modelConfigOnly?: boolean
      setConfig(patch: Partial<StoredDesktopConfig>): Promise<StoredDesktopConfig>
      cloudRoutes?: {
        get(refresh?: boolean): Promise<import('../../../tangu-agent/src/contracts/cloudServiceRoutes').ServiceRouteState & { extendReady: boolean }>
        set(service: string, preference: string): Promise<import('../../../tangu-agent/src/contracts/cloudServiceRoutes').ServiceRouteState & { extendReady: boolean }>
      }
      backendStatus?(): Promise<BackendStatusInfo>
      backendLogs?(): Promise<string[]>
      backendRestart?(): Promise<BackendStatusInfo>
      onBackendStatus?(cb: (st: BackendStatusInfo) => void): () => void
      onConfigChanged?(cb: () => void): () => void
      onProvidersReloaded?(cb: () => void): () => void
      /** 改设置要重启引擎、但正有任务在跑:设置已存,引擎等任务结束再重启(中断任务续跑方案 B 6.6)。 */
      onBackendRestartDeferred?(cb: () => void): () => void
      // ── 设备互联(Forsion Unit):名册 + 本机 host 状态(token 留主进程,渲染层只拿结果)──
      /** shared = 连同别人共享给当前账号的 Unit 一起要(旧版 Extend 忽略这个参数,回包里就没有 `shared`)。 */
      unitsList?(opts?: { shared?: boolean }): Promise<{ status: number; json: { units?: UnitInfo[]; shared?: unknown } | null }>
      /** The account's unit directory (own devices, organization and public Units; GET /units/directory, v1).
       *  Desktop: Extend channel units:directory (absent on an older Extend). Web: installed by the web shim.
       *  Parsed by shared/unitDirectory.ts; never trusted as is. */
      unitsDirectory?(): Promise<{ status: number; json: unknown }>
      /** Web only (web shim): what the directory needs about this page — the base `workspace` paths resolve against
       *  (null = not resolvable), the account the cache is kept for, and whether this is an organization member page. */
      unitDirectoryInfo?(): { apiBase: string | null; accountId: string | null; member: boolean }
      /** 系统浏览器开中转引导页:main 代拼 `#token=` 登录态递交(forsion_token 不下发渲染层)。 */
      unitsOpenInBrowser?(unitId: string): Promise<void>
      unitsUpdate?(id: string, patch: { name?: string; icon?: string }): Promise<{ status: number; json: any }>
      unitsRemove?(id: string): Promise<{ status: number; json: any }>
      /** selfUnitId:本机在名册里的 id(互联关着时 unitId 为 null,它还可能认得;null / 缺 = 不知道,不滤)。 */
      unitHostStatus?(): Promise<{ running: boolean; connected: boolean; unitId: string | null; selfUnitId?: string | null; lastError: string | null; webPort: number | null; lanUrl: string | null }>
      unitsOpenWindow?(id: string): Promise<{ ok: boolean }>
      /** 设备页 webview 绑定到一台设备(主进程核名册;之后只给这张 webview、只给这台自己的路径补登录头)。 */
      unitsBindFrame?(input: { webContentsId: number; unitId: string }): Promise<{ ok: true; url?: string } | { ok: false; code: string }>
      unitsPageBackground?(input: { webContentsId: number; background: boolean }): Promise<boolean>
      /** 这扇窗口重新拿到焦点(主进程 browser-window-focus;webview 占着焦点时渲染层自己的 focus 事件不可靠)。 */
      onWindowFocused?(cb: () => void): () => void
      /** 这扇窗口在不在前台:订阅后先异步给一次现状(问不到报 true),之后得焦 / 失焦各报一次。旧 preload 没有。 */
      onWindowActive?(cb: (active: boolean) => void): () => void
      onViewNavigation?(cb: (direction: 'back' | 'forward') => void): () => void
      unitsShowMain?(): void
      /** 本机多 Unit(这台电脑上的文件夹 Unit):只在主窗、有本机引擎、不是插件沙箱时存在。不依赖登录或云端扩展。 */
      localUnits?: LocalUnitsApi
      /** false = 这份 Forsion 不参加按账号的同步(组织的 Unit)。见 services/accountSyncOff.ts。 */
      accountSync?: boolean
      /** true = 组织的 Unit:建好时就带着登录和配置,不走首启引导。 */
      orgUnit?: boolean
      unitsAddToDesktop?(input: { id: string; fallbackName?: string; iconPng?: string }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }>
      /** 本机已配对的来访设备(T1)与回收。 */
      unitsPairedList?(): Promise<UnitPairedDevice[]>
      unitsPairedRemove?(id: string): Promise<{ ok: boolean }>
      /** LAN 直连探针(主进程发,免 CORS):是台 unitWeb 就回 meta,否则 null。unitId = 对方报的名册 id(旧版不报);
       *  self = 应答的就是本机。判「是不是名册里那一行」用 unitPanelModel.lanProbeMatches,别只看非 null。 */
      unitsProbeLan?(lanUrl: string): Promise<{ instanceId: string; name: string; unitId?: string; self?: true } | null>
      /** P2P 直连打开设备:成了回本机代理地址;失败 reject(UI 回落中转)。 */
      unitsP2pOpen?(id: string): Promise<{ url: string }>
      /** 桌面作为调用方(新会话建到账号下另一台电脑上):主进程本机中转口的地址 + 本次启动的口令(electron/unitRelay.ts)。
       *  forsion_token 不下发渲染层 —— 渲染层拿这枚口令打中转口,主进程换上云端凭据与调用方票再发往 hub 隧道。没登录 → null。
       *  只有桌面壳有;手机走原生中继、网页版手里本来就有 forsion_token。 */
      unitRelay?(): Promise<{ base: string; token: string; accountId: string | null } | null>
      // P1-K8 ── 手机本机作为 Unit(调用方)的身份:只在移动端 mobileShim 注入(web 路径回「仅手机 App」)。
      // 远端引擎请求的调用方票由原生中继透明附加(window.fetch 前置),票与凭据永不进 JS;中继模式下
      // 刻意没有 unitCallerHeaders(INTEGRATION R-05,那是桥模式的接缝)。relay:'unsupported' = 原生缺席或
      // 启动断言 cloudApiBase ≠ 原生 apiBase,中继面上的请求一律合成 503 CALLER_UNSUPPORTED;'native_only' = 不是手机 App。
      unitSelf?(): Promise<{ registered: boolean; unitId: string | null; name: string | null; relay?: 'ready' | 'unsupported' | 'native_only' }>
      /** 懒登记:没登记过才登记(kind='phone');失败 code:native_only / caller_unsupported / not_signed_in / no_api_base / network / server_<status> / storage。 */
      unitEnsureSelf?(): Promise<{ ok: true; unitId: string; name: string } | { ok: false; code: string }>
      /** 删本机条目并尽力从名册移除;之后各电脑对这台手机的授权都失效(按 unit id 认)。 */
      unitForgetSelf?(): Promise<{ ok: boolean }>
      // P1-DL ── 安卓 App 把字节存进系统公共「下载」(MediaStore.Downloads,Android 10+,原生 DownloadsPlugin 分块写)。
      // 只有 mobileShim 的 native 路径注入;desktop / web / 移动端 dev 缺席 → 调用方回落 `<a download>`(见 services/nativeDownload.ts)。
      // 回的 name 是 MediaStore 实际落下的显示名(同名去重成 `x (1).txt`)。上限 50 MB;reject 的 code:
      // too_large / unsupported_os(Android 8–9)/ busy / not_found / bad_request / io。
      // iOS App 弹系统面板让用户选位置:`to` = 存到了哪(shared = 交给别的 App 或拷贝,不算存下),`cancelled` = 用户没存就关了;
      // 另有 code photos_denied(相册权限关着)/ not_saved。
      saveDownload?(name: string, mime: string, data: Blob): Promise<{ name: string; to?: 'files' | 'photos' | 'shared'; cancelled?: boolean }>
      // P1-K5 ── 设备凭据存储状态(SecretStorageNotice;远程会话开关按它置灰)──
      secretStorageStatus?(): Promise<import('../../shared/secretStorage').SecretStorageStatus>
      secretStorageRetry?(): Promise<import('../../shared/secretStorage').SecretStorageStatus>
      /** 主进程先核「配对锁定」、再弹原生确认框;没锁定 / 这次运行加密不可用时 reject。 */
      secretStorageResetUnitPairing?(): Promise<import('../../shared/secretStorage').SecretStorageStatus>
      /** 只在 restartRequired 时放行:重启 Forsion(进程内的重试救不回钥匙串被拒绝)。 */
      secretStorageRelaunch?(): Promise<import('../../shared/secretStorage').SecretStorageStatus>
      // P1-K4 ── 「允许远程会话」开关 / 信任列表 / 远程会话最高审批档(主进程 electron/remoteSessions.ts;设备页 / web / 手机没有)──
      remoteSessions?: import('../../shared/remoteSessions').RemoteSessionsApi
      /** 设置 → 快捷键录制 / 按键查找期间挂起主进程全局快捷键(electron/globalHotkeyPause.ts);只有桌面端有。 */
      shortcuts?: { pauseGlobal(on: boolean): Promise<void> }
      // P1-K2 ── 急停 / 远程锁定(主进程 electron/remoteSafety.ts;设备页 / web / 手机没有)──
      remoteSafety?: import('../../shared/remoteSafety').RemoteSafetyApi
      // P1-K6 ── unit 目标的调用方头接缝(INTEGRATION R-05;§2.2 把声明记在 K8 的块里,消费方 services/engine/targets.ts 先落地,
      //   所以 K6-S2 先在这里声明)。⚠️ 保持**方法签名**:K8 合入时在自己的块里再声明一次(方法或属性签名皆可)= 重载合并,
      //   不报 TS2300(tsc 实测:只有「属性 + 属性」才重复标识符);K8 合入后二者留一即可,这一条可删。──
      /** 手机原生层给经 hub 隧道打「我的电脑」的请求现取调用方头(只认 `X-Forsion-Caller`)。K8 **桥模式**才实现;
       *  中继模式缺省(原生层自己附头)→ 渲染层不带头。实现了却抛错 / 拒绝 / 给不出有效的 X-Forsion-Caller = 失败关闭,请求不发。 */
      unitCallerHeaders?(unitId: string): Promise<Record<string, string>>
      authStatus?(): Promise<AuthStatusInfo>
      /** 在应用里登录(界面由 Extend 提供),没有界面时走浏览器。ok:false = 用户自己关掉了登录框,账号没变;失败才抛。 */
      forsionLogin?(cloudUrl?: string): Promise<{ ok: boolean; cloudUrl: string; cancelled?: boolean }>
      forsionLogout?(): Promise<{ ok: boolean }>
      authAccounts?(): Promise<AuthAccountInfo[]>
      forsionSwitchAccount?(accountId: string): Promise<{ ok: boolean; cloudUrl: string }>
      authProviders?(): Promise<Array<{ id: string; loggedIn: boolean }>>
      providerLogin?(id: string): Promise<{ ok: boolean; id: string }>
      openAccountCenter?(section?: string): Promise<{ ok: boolean }>
      /** 打开会员购买页({cloudUrl}/pay?tab=membership,token 主进程拼接)。
       *  entry(遥测 v3 契约 §17):从哪个入口点的,随下单记;宿主追加在通道参数末尾(老宿主 / 老 Extend 忽略),表外的值不带。 */
      openPayCenter?(opts?: { entry?: string }): Promise<{ ok: boolean }>
      /** 头像菜单额度视图(GET /api/token-quota/my 透传,含 resetCards)。 */
      accountQuota?(): Promise<{ status: number; json: any }>
      /** Official Web visitor: fixed read-only points/invite presentation, no generic cloud access. */
      accountRewards?(): Promise<{ balance: { status: number; json: any }; invite: { status: number; json: any } }>
      /** 用掉一张限额重置卡(今日+本周已用清零)。 */
      /** 周卡 2026-08-05 下线,只收缺省或 'both'。 */
      /** entry(遥测 v3):额度操作的入口,追加在末尾(下同);老接收方忽略,表外的值不带。 */
      accountUseResetCard?(type?: 'both', entry?: string): Promise<{ status: number; json: any }>
      /** 后台额度:从主额度等额转入 limit×percent%(本周期有效;POST /api/token-quota/background/convert)。 */
      accountBgConvert?(percent: number, entry?: string): Promise<{ status: number; json: any }>
      /** 后台额度用尽后改用主额度继续(开关;POST /api/token-quota/background/auto-main)。 */
      accountBgAutoMain?(enabled: boolean, entry?: string): Promise<{ status: number; json: any }>
      /** 以当前用户身份调 Forsion 云端 API(只收相对路径,主进程拼 cloudUrl 并盖 token;token 不下发渲染层)。
       *  返回 { status, json } 或 { status: 0, error }(0 = 没发出去:未登录 / 地址非法 / 网络断)。timeoutMs 缺省 15s,上限 120s。
       *  expectAccountId(口径 = authStatus().accountId):用这次请求的同一份凭据核账号,对不上 → { status: 0, error: 'account_changed' }、没出网;
       *  核过的回包带 accountChecked: true(没有 = 旧 Extend 没核)。 */
      cloudFetch?(req: { path: string; method?: string; body?: unknown; timeoutMs?: number; expectAccountId?: string }): Promise<{ status: number; json?: any; error?: string; accountChecked?: true }>
      /** 网页版专用(webShim):协议更新状态 GET /api/auth/terms 与确认 POST /api/auth/terms/agree。
       *  桌面 / Android 走 cloudFetch;网页版不给 cloudFetch(有它会顺带打开只给桌面的成就 / 插件数据同步)。见 components/TermsUpdateDialog。 */
      termsStatus?(): Promise<{ status: number; json?: any }>
      /** 网页版:笔记封面搜图(/amadeus/cover-search 及其 /used);桌面 / Android 走 cloudFetch */
      coverSearch?(req: { path: string; method?: string; body?: unknown }): Promise<{ status: number; json?: any }>
      /** 网页版:公开会员方案列表(会员徽章的配色与中英文名);桌面 / Android 走 cloudFetch */
      membershipPlans?(): Promise<{ status: number; json?: any }>
      /** 网页版:公开的可购买方案(含各方案 perks.modelMultiplierCap,模型选择器据此写「X 起可用」);桌面 / Android 走 cloudFetch('/payment/offerings') */
      membershipOfferings?(): Promise<{ status: number; json?: any }>
      termsAgree?(version: string): Promise<{ status: number; json?: any }>
      /** Forsion Extend 渲染半身调它自己主进程半身注册的通道;宿主通道一律拒。没装载 Extend 就没有这个键。 */
      cloudInvoke?(channel: string, ...args: unknown[]): Promise<unknown>
      /** 在线库代发通道的推送('cloudvault:event',订阅经 cloudInvoke('cloudvault:events:open') 开);原样转发。Extend 没注册代发通道就没有这个键。 */
      onCloudVaultEvent?(cb: (push: import('../../shared/cloudVaultEvents').CloudVaultPush) => void): () => void
      /** 帮助改进 Forsion(2.13.8 起):渲染层的崩溃 / 功能使用 / 长任务计数报给主进程(整形后转给 Extend;只进不出)。
       *  只有 Extend 注册了 telemetry:get 才有这个键 —— 引导第 7 步「帮助改进」页签据此同步判断本机有没有这一页。 */
      telemetryReport?(kind: import('../../shared/telemetryKeys').RendererReportKind, props: Record<string, unknown>): void
      /** 提交反馈到 Forsion 反馈中心(会话日志 JSON 随附为附件;token 留主进程)。 */
      submitFeedback?(input: import('../../shared/feedbackSubmission').FeedbackSubmission): Promise<{ ok: boolean; id?: string | null; error?: string; attachmentSkipped?: boolean }>
      appVersion?(): Promise<string>
      /** 应用内自动更新:检查 / 下载 / 重启安装(状态带 manualInstall 的 mac 不能自装,改用 openUpdateInstaller)。 */
      getCorePluginUpdates?(): Promise<CorePluginUpdates>
      onCorePluginUpdates?(cb: (status: CorePluginUpdates) => void): () => void
      checkForUpdates?(): Promise<UpdaterStatusInfo>
      getUpdaterStatus?(): Promise<UpdaterStatusInfo>
      restartForUpdate?(): Promise<{ ok: boolean }>
      /** auto = 主窗收到 autoDownload 的「有新版」后自动发起(version = 主窗查过跳过的那一版):只认 GitHub 源,失败不换到官网、退回等用户点 */
      downloadUpdate?(opts?: { auto?: boolean; version?: string }): Promise<void>
      installUpdate?(): Promise<{ ok: boolean }>
      /** 已下好、等重启时改下卡片上提示的更新的一版(newerManual);老主进程没有。
       *  state:busy = 别处在换 / 锁着,stale = 那一版已不是最新(都不算失败);老主进程不带 state */
      getNewerUpdate?(version: string): Promise<{ ok: boolean; state?: 'ok' | 'busy' | 'stale' | 'failed' }>
      /** Unattended, version-bound install (main.ts updater:installIfIdle); absent on older hosts. */
      installUpdateIfIdle?(args: { version: string; requireOsIdleSeconds: number }): Promise<{ ok: true } | { ok: false; reason: string }>
      /** 测试版通道开关(缺省关)。开了才收 x.y.z-beta.N;关着两层都隔离:
       *  Win/Linux 读的是 latest.yml 而非 beta.yml,mac 打的是 /releases/latest(按定义排除 prerelease)。 */
      getUpdateBeta?(): Promise<boolean>
      setUpdateBeta?(on: boolean): Promise<{ ok: boolean }>
      /** 更新来源:auto = 官网和 GitHub 都看;选了哪边就看哪边的版本、先从哪边下。改完马上重查一次。 */
      getUpdateSource?(): Promise<'auto' | 'website' | 'github'>
      setUpdateSource?(v: 'auto' | 'website' | 'github'): Promise<{ ok: boolean }>
      /** 下载中换到另一边。 */
      switchUpdateSource?(): Promise<boolean>
      /** One browser handoff for the checked Android version. Does not change source preferences. */
      openApkUpdate?(version: string, source: 'auto' | 'website' | 'github'): Promise<boolean>
      /** mac:在浏览器里开这一版 .dmg 的下载链接。 */
      openUpdateInstaller?(): Promise<boolean>
      /** What's new 弹窗正文:官网更新动态的已发布快照;拿不到 = null(退回打包的 CHANGELOG)。 */
      getWebsiteReleases?(): Promise<WebsiteRelease[] | null>
      /** 请主窗弹出 What's new(设置是独立浮窗,在那里点也要弹在主窗)。 */
      openWhatsNew?(): void
      onOpenWhatsNew?(cb: () => void): () => void
      onUpdaterStatus?(cb: (st: UpdaterStatusInfo) => void): () => void
      /** 应用内清空数据(卸载/重置);清完主进程 relaunch。 */
      clearAppData?(opts: { desktop?: boolean; tangu?: boolean }): Promise<{ ok: boolean }>
      /** 走正常退出链后重新拉起(插件页「重启以生效」)。 */
      relaunchApp?(): Promise<void>
      /** macOS 系统桌面小组件:写一份快照(几行文字)并刷新(electron/desktopWidget.ts)。 */
      writeDesktopWidget?(snap: { widgetId?: string; title?: string; lines: string[]; updatedAt?: string }): Promise<{ ok: boolean; via?: string; reason?: string }>
      /** macOS 系统桌面小组件 v2:按组件分开的快照 + 选单清单 + 旧快照(今日待办)。 */
      publishDesktopWidgets?(pub: { scope?: { account: string; vault: string }; items?: Record<string, unknown>; catalog?: unknown; legacy?: { widgetId?: string; title?: string; lines: string[] }; reset?: boolean; private?: string[] }): Promise<{ ok: boolean; reason?: string }>
      /** 桌面上放着哪几张;known=false = 读不到,placed 是上一次已知的。 */
      desktopWidgetsPlaced?(): Promise<{ known: boolean; placed: Array<{ key: string; family: 's' | 'm' | 'l' }> }>
      /** 带主进程半身的内置包(Forsion Extend)启停:只改下次开机装不装,回是否待重启。设备页没有这座桥。 */
      setBundleEnabled?(id: string, on: boolean): Promise<{ restartPending: boolean }>
      /** 主题请求窗口级材质;system-glass 在 macOS 映射为可取样窗口后方的高透原生 vibrancy。 */
      startupAppearance?: {
        readonly prefersReducedMotion?: boolean
        readonly softwareRendering?: boolean
        /** Resolves with the time the window came on screen (0 when it already was). */
        whenShown?(): Promise<number>
        initial: import('../../shared/startupAppearance').StartupAppearance
        update(patch: import('../../shared/startupAppearance').AppearancePatch, clearPlugin?: string): Promise<import('../../shared/startupAppearance').StartupAppearance>
        subscribe(cb: (value: import('../../shared/startupAppearance').StartupAppearance) => void): () => void
      }
      setWindowMaterial?(input: { material: 'opaque' | 'system-glass'; mode: 'light' | 'dark'; backgroundColor?: string }): Promise<{ ok: boolean; native?: boolean; supported?: boolean }>
      setTabTitleBar?(input: { height: number; symbolColor: string; wholeUnit?: boolean }): Promise<{ ok: boolean; fullscreen?: boolean }>
      setTrafficLights?(input: { centerY: number }): Promise<{ ok: boolean; end?: number }>
      onTabTitleBarFullscreen?(cb: (fullscreen: boolean) => void): () => void
      onAuthDevice?(cb: (info: { url: string; userCode: string }) => void): () => void
      /** 登录态变化(桌面登录/登出、CLI `tangu login` 等外部来源)→ 刷新账号卡/authInfo。 */
      onAuthChanged?(cb: (info: { loggedIn: boolean; committed?: boolean }) => void): () => void
      onAuthWillChange?(cb: () => Promise<void>): () => void
      /** 主内容区的三段平均色。窗口不在前台时返回 null,force = 不在前台也取。 */
      sampleAmbientPalette?(rect: import('../../shared/ambientPalette').AmbientRect, force?: boolean): Promise<import('../../shared/ambientPalette').AmbientPalette | null>
      /** 截当前窗口的一块视口矩形(Agent Desk 截屏 → 引擎 desk_screenshot);失败返回 null。 */
      captureRect?(rect: { x: number; y: number; width: number; height: number }): Promise<string | null>
      /** 插件出图 / 录屏(ctx.ui.capture / record,2026-11-19+):原生像素,不压尺寸。旧壳没有。 */
      captureRegion?(req: import('../../shared/pluginCapture').CaptureRegionRequest): Promise<import('../../shared/pluginCapture').CaptureRegionReply>
      /** purpose:'project' = 添加 / 导入项目:主进程把选中的目录登记为本机确认过的项目根(设备页 /unit/host* 只认这些会话目录);
       *  其余用途(技能导入、同步目录、额外可写根…)不传,不登记。 */
      pickDirectory?(opts?: { purpose?: 'project' }): Promise<string | null>
      /** 插件 ctx.app.pickFolder 的桥:系统「选择文件夹」框,回绝对路径,取消 = null。不登记项目根、不授予任何权限。 */
      pickFolder?(opts?: { title?: string; defaultPath?: string }): Promise<string | null>
      /** Chat Box 添加文件或文件夹；取消返回空数组。 */
      pickPaths?(): Promise<Array<{ path: string; isDirectory: boolean }>>
      /** Android:系统文件选择器选文件(内容随回,不是路径);取消返回空数组。原生半屏里没有用户激活,
       *  `<input type=file>.click()` 会被 Chromium 静默丢掉 —— 有这个能力时 Chat Box「添加文件」走它。 */
      pickFiles?(): Promise<File[]>
      /** Android:系统照片选择器(只列图片) / 系统相机拍一张。同上:内容随回,取消或没拍成返回空数组;
       *  两个都在时,Chat Box 的原生「＋」半屏把「添加文件」拆成 拍照 / 相册 / 文件 三行。 */
      pickPhotos?(): Promise<File[]>
      takePhoto?(): Promise<File[]>
      pickNewFile?(name: string): Promise<string | null>
      /** 另存为文本文件(导出日志等);取消返回 { ok:false }。 */
      saveTextFile?(defaultName: string, content: string): Promise<{ ok: boolean; path: string | null }>
      saveAutomationZip?(defaultName: string, bytes: Uint8Array): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>
      /** 用户活动日志埋点(fire-and-forget;拼行/消毒在 main 侧 activityLog.ts)。 */
      act?(event: string, detail?: Record<string, unknown>): void
      /** 导出近 days 天活动日志拼接文本。 */
      exportActivity?(days?: number): Promise<string>
      /** 前台窗口采样(host-only 接缝)。主进程 activeWindowEnabled 关着时恒 null —— 默认拒。 */
      activeWindow?(): Promise<ActiveWindowSample | null>
      /** 「插件拓展」本次启动开着吗(主进程启动时读一次;同步)。没有这座桥(网页 / 手机 / 旧壳)= 关。 */
      pluginAddonsEnabled?(): boolean
      /** 「拓展带自己的工具和技能」本次启动开着吗(主进程启动时读一次;同步;缺省关,只在插件拓展也开着时为 true)。没有这座桥 = 关。 */
      pluginAddonEngineEnabled?(): boolean
      pluginAddonPointsEnabled?(): boolean
      pluginAddonPointSuggestionsEnabled?(): boolean
      pluginAddonReplaceEnabled?(): boolean
      pluginAddonDeepEnabled?(): boolean
      addonDeep?: import('../../shared/addonDeep').DeepBridge
      /** 拓展自带的样例跑一轮(主进程排队、在样例自己的沙箱槽位里跑;回的东西用 shared/addonSamples.ts 的 parseAddonSampleRun 规整)。
       *  没有这座桥(网页 / 手机 / 旧壳)= 不跑也不扣着拓展。 */
      addonsRunSamples?(req: { folder: string; id: string; version: string; baseVersion: string; baseData: boolean; bases?: { id: string; version: string }[]; baseDataBy?: Record<string, boolean> }): Promise<unknown>
      /** 「已并入原版」(插件拓展 C5):主进程现读两份 manifest、现算拓展的文件夹摘要。回 AbsorbCheck(electron/addonAbsorbs.ts),只有主窗调。 */
      addonsAbsorbs?(req: { base: string; addon: string }): Promise<unknown>
      /** 拓展读原插件另存数据的用户选择(插件拓展 C3):形状见 amadeus/plugins/addons/dataAccess.ts。 */
      addonDataAccess?: GrantOperations & {
        get(): Promise<unknown>
        set(addonId: string, patch: Record<string, boolean | null> | null): Promise<unknown>
        /** 比较后写:expect = 原插件包名 → 此刻应是的值(null = 没设过);不等回 changed + current、读不出回 unreadable,都不写。 */
        set(addonId: string, patch: Record<string, boolean | null> | null, expect: AddonDataExpect): Promise<AddonDataSetResult>
        onChanged(cb: (r: unknown) => void): () => void
      }
      /** 让 Tangu 适配(插件拓展第 2 期第 6 步):形状见 amadeus/plugins/addons/rebase.ts。 */
      addonsRebase?: {
        list(): Promise<unknown>
        swapped(): Promise<unknown>
        start(req: unknown): Promise<unknown>
        verify(id: string, hooks: unknown): Promise<unknown>
        swap(id: string, records?: Record<string, string | null> | null): Promise<unknown>
        restore(id: string, why: 'post-check' | 'user', detail?: string): Promise<unknown>
        report(id: string, patch: unknown): Promise<unknown>
        dismiss(id: string): Promise<unknown>
        diff(id: string): Promise<unknown>
        /** list 条目带 stuck: 'digest-unreadable' 时的「就用现在这份」(只收主窗;shared/addonRebaseIpc.ts)。 */
        releaseStuck(id: string): Promise<AddonRebaseReleaseResult>
        /** 商店同版本重装时要写回的本机记录;写回后 ackPendingRecords(jobId)(收主窗和商店窗)。 */
        pendingRecords(): Promise<AddonRebasePendingRecords[]>
        ackPendingRecords(id: string): Promise<AddonRebaseAckResult>
        onChanged(cb: (jobs: unknown) => void): () => void
      }
      /** 本窗口订阅着的在飞 run 数 → 主进程「有会话运行时不休眠」(keepAwakeReport.ts 上报)。 */
      reportRunningSessions?(count: number): void
      /** 在跑 / 等你的会话 → 托盘 / 菜单栏(借鉴 Comma 2.6;trayReport.ts)。 */
      setTraySessions?(rows: Array<{ id: string; title: string; state: 'run' | 'wait' }>): void
      /** 拖入文件 → 绝对路径(本机模式粘贴路径用)。 */
      getPathForFile?(file: File): string
      /** 本机工作区文件浏览(host cwd)。 */
      listDir?(dirPath: string): Promise<Array<{ name: string; isDir: boolean; size: number; path: string }>>
      /** 单条目 stat(侧栏悬停提示):文件→修改/创建时间;目录→另带直接子项计数。
       *  birthtimeMs=null → 该文件系统给不出创建时间(Linux 常见)。 */
      inspectHostEntry?(path: string, destination?: boolean): Promise<{ path: string; stamp: string; folder: boolean }>
      pasteHostEntry?(request: { source: { path: string; stamp: string; folder: boolean }; dest: { path: string; stamp: string; folder: boolean }; mode: 'cut' | 'copy' }): Promise<{ target: string; warning?: 'partial' | 'retained' }>
      statPath?(p: string): Promise<{ isDir: boolean; mtimeMs: number; birthtimeMs: number | null; files?: number; folders?: number } | null>
      readHostFile?(filePath: string): Promise<{ mimeType: string; content: string; size: number; mtimeMs?: number; tooLarge?: boolean }>
      /** 用系统默认应用打开(预览不支持的类型)。 */
      openHostPath?(p: string): Promise<{ ok: boolean; error?: string }>
      openChatDirectory?(p: string): Promise<'opened' | 'file' | 'unavailable'>
      /** Forsion Clip 手动安装(设置 › 浏览器):复制出包的扩展文件夹 / 打开 Chrome / Edge 扩展页;拖拽用 startHostDrag。 */
      platformAccounts?: {
        status(platform: string): Promise<unknown>
        connect(platform: string, pluginId: string, pluginName: string): Promise<unknown>
        paste(platform: string, pluginId: string, text: string): Promise<unknown>
        disconnect(platform: string): Promise<unknown>
        cookie(platform: string, pluginId: string, pluginName: string): Promise<string | null>
      }
      clipExtension?: {
        /** update=false 只补缺不动已有副本;用户要(重新)装时传 true 换成随包版本(bundled)。 */
        prepare(update?: boolean): Promise<{ dir: string; version: string; bundled: string } | { error: string }>
        /** 本机装了哪些(按官方安装位置找);认不出 → []。 */
        browsers(): Promise<Array<'chrome' | 'edge'>>
        /** ok = 已停在扩展页(mac);launched = Windows 开了新窗口、地址已复制待粘贴;not-found / unsupported = 只复制了地址。 */
        openExtensionsPage(browser: 'chrome' | 'edge'): Promise<{ ok: true } | { ok: false; copied: true; reason: 'launched' | 'not-found' | 'unsupported' }>
      }
      /** Coding Space:把工作区目录挂本地静态服务器,返回 origin(iframe 多文件预览)。 */
      codePreviewServe?(rootDir: string): Promise<{ origin: string }>
      /** 单文件 HTML 预览:挂其所在目录到不可猜的令牌根,返回可直接加载的 http URL。 */
      codePreviewServePath?(filePath: string): Promise<{ url: string }>
      /** 无本机路径的 HTML(云沙箱/对话内联):把文本挂到令牌根,同样拿到真实源。 */
      codePreviewServeHtml?(html: string): Promise<{ url: string }>
      /** 网页卡片的缩略图:主进程离屏截一张 http(s) 页面;拍不到 → null。 */
      pageThumb?(url: string, version?: string): Promise<{ dataUrl: string; title: string } | null>
      codePreviewStop?(): Promise<{ ok: boolean }>
      /** Coding Space 项目根 ~/Forsion/Project(确保存在)。 */
      codeProjectsRoot?(): Promise<string>
      codeStudioWatch?(root: string | null): Promise<{ root: string | null }>
      onCodeStudioChanged?(cb: (change: { root: string; path: string | null; error?: string }) => void): () => void
      codeStudioVersions?(root: string): Promise<Array<{ id: string; name: string; createdAt: number; files: number }>>
      codeStudioSnapshot?(root: string, name: string): Promise<{ id: string; name: string; createdAt: number; files: number }>
      codeStudioRestore?(root: string, id: string): Promise<{ restored: string[]; deleted: string[]; conflicts: string[]; backupId: string }>
      /** git 版本(只给有 git 的用户)。宿主驱动:每轮 agent 结束自动提交 + 手动命名版本;agent 自己不跑 git。 */
      codeStudioGitStatus?(root: string): Promise<GitPanelStatus>
      codeStudioGitVersions?(root: string): Promise<GitVersion[]>
      codeStudioGitCommit?(root: string, input: { name: string; auto: boolean; untitled?: string }): Promise<GitVersion | null>
      codeStudioGitRestore?(root: string, id: string, labels?: { backup?: string; restorePrefix?: string }): Promise<GitRestoreSummary>
      /** 造物(Creations)Space:渲染层只传产物 id,目录由主进程回注册表重解。 */
      productsList?(): Promise<ProductSummary[]>
      productsGet?(id: string): Promise<ProductSummary | null>
      productsEnsure?(dir: string): Promise<ProductSummary | null>
      productsUpdate?(id: string, patch: { name?: string; entry?: string | null; kind?: ProductKind; devLoad?: boolean }): Promise<ProductSummary>
      productsServe?(id: string): Promise<{ origin: string; url: string; product: ProductSummary }>
      /** fallbackName:产物名清洗后为空时用的桌面文件名(落盘产物命名,跟随当前语言)。 */
      productsShortcut?(id: string, fallbackName?: string): Promise<ShortcutResult>
      /** 托管根里的 = 移进废纸篓;原地加入的外部造物 = 只取消登记(unregistered),文件夹不动。
       *  expect = 用户在确认框里同意的那件事(动作 + 卡片列出时那个目录的身份);宿主重解后对不上(期间被挪过 / 换过)就拒绝,得刷新后重新确认。 */
      productsTrash?(id: string, expect: { action: 'trash' | 'unregister'; dirId?: string }): Promise<{ ok: boolean; unregistered?: boolean }>
      /** 在造物的托管根里建一个新作品文件夹(名字宿主清洗 + 撞名接序号)。 */
      productsCreate?(name: string): Promise<{ dir: string; name: string; product: ProductSummary }>
      /** 原地加入造物(不复制、不移动)。within:源的真实路径必须在它里面(strict = 不能就是它本身)。 */
      productsRegister?(source: string, within: string, strict: boolean): Promise<{ ok: true; dir: string; name: string; product: ProductSummary } | { ok: false; code: 'invalid_source' | 'forbidden_source' | 'outside' | 'nested'; detail?: string }>
      /** 这个目录是不是造物(托管根的直接子目录 / 原地加入的外部文件夹);只读,不铸身份。 */
      productsIsCreation?(dir: string): Promise<boolean>
      /** 这件产物能否**从应用外**(桌面快捷方式 / forsion:// 深链)拉起:存在、是网页、且用户为它建过快捷方式。 */
      productsExternalLaunchAllowed?(id: string): Promise<boolean>
      productsExternalLaunchNeedsReauth?(id: string): Promise<boolean>
      onDevPluginsChanged?(cb: (change: { pluginIds: string[] }) => void): () => void
      /** Forsion Connect:Coding Space 项目发布到云端托管(主进程持 token 转发)。 */
      connectMeta?(dir: string): Promise<{ slug?: string }>
      connectList?(): Promise<{ ok: boolean; code?: string; detail?: string; base?: string; handle?: string | null; apps?: Array<{ slug: string; name: string; entry: string; status: string; total_bytes: number; updated_at?: string; listing_status?: string | null; listing_summary?: string | null; listing_note?: string | null }>; used?: number; limit?: number; tier?: string }>
      connectPublish?(p: { dir: string; name: string; slug: string; entry: string }): Promise<{ ok: boolean; code?: string; detail?: string; slug?: string; handle?: string; url?: string; used?: number; limit?: number }>
      connectUnpublish?(slug: string): Promise<{ ok: boolean; code?: string; detail?: string }>
      connectListingApply?(p: { slug: string; summary: string }): Promise<{ ok: boolean; code?: string; detail?: string; status?: string }>
      connectListingWithdraw?(slug: string): Promise<{ ok: boolean; code?: string; detail?: string }>
      /** 连接器目录:refresh = 现拉(拉不到回缓存,offline: true);否则只读本机缓存。只在桌面有。 */
      connectorsList?(refresh?: boolean): Promise<ConnectorCatalog>
      /** 把目录条目写进 MCP 配置(带 connector 标记);已连着就原样返回。登录 / 填 Key 另走引擎。 */
      connectorsConnect?(id: string, taken?: string[]): Promise<{ name: string; added: boolean }>
      /** 断开的最后一步:从 MCP 配置删掉这条(只删带连接器标记的)。 */
      connectorsRemove?(name: string): Promise<void>
      connectStore?(): Promise<{ ok: boolean; detail?: string; base?: string; items?: Array<{ name: string; summary: string; handle: string; slug: string; url: string; publicUrl?: string; updatedAt?: string }> }>
      /** 写回文本文件(工作区 .md 编辑):原子写;expectedMtimeMs 不符返回 conflict。 */
      writeHostFile?(filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean): Promise<{ ok?: boolean; conflict?: boolean; mtimeMs: number }>
      /** writeHostFile for a page that is going away (pagehide): blocks until written, refused (conflict) or failed ({ error }). */
      writeHostFileSync?(filePath: string, content: string, expectedMtimeMs?: number, createNew?: boolean): { ok?: boolean; conflict?: boolean; mtimeMs?: number; error?: string }
      /** Count of open workspace .md tabs plus drawing and database stores with work to save or collect. */
      reportOpenEditors?(count: number): void
      /** A peer window moved a note. Drafts follow immediately while title and link updates finish. */
      onNoteDraftMoved?(cb: (event: { root: string; from: string; to: string }) => void): () => void
      /** The host caps the save wait. Return false for outstanding writes to defer unattended installation.
       *  Ordinary quit proceeds even if the save fails. */
      onQuitSave?(cb: () => Promise<boolean | void>): () => void
      /** 本机工作区文件操作(host 模式)。 */
      renameHostPath?(oldPath: string, newName: string): Promise<{ path: string }>
      mkdirHost?(parentDir: string, name: string): Promise<{ path: string }>
      trashHostPath?(p: string): Promise<{ ok: boolean }>
      revealHostPath?(p: string): Promise<{ ok: boolean }>
      /** 设备页(unitShim):经 /unit/hostfile/download 下载对方电脑上的原文件并存下(P1-DL)。桌面没有(桌面用 revealHostPath)。 */
      downloadHostFile?(path: string, name: string): Promise<void>
      startHostDrag?(filePath: string | Promise<string | null>): void
      /** 拖 OS 文件/文件夹进 host 工作区目录 → 复制。 */
      copyHostFiles?(srcPaths: string[], destDir: string): Promise<{ copied: number }>
      /** 复合笔记(X.md + X.fd)成对复制:整套共用一个可用 stem(逐件复制会把两半拆散)。 */
      copyNoteBundles?(items: Array<{ md: string; fd?: string }>, destDir: string): Promise<{ copied: number }>
      /** 拖一行到文件夹 → 移动。 */
      moveHostPath?(srcPath: string, destDir: string): Promise<{ path: string }>
      // ── 内置浏览器 / 内置终端(builtins/)──
      /** 用系统浏览器打开(主进程只放 http(s))。 */
      openExternal?(url: string): Promise<void>
      /** 设备页开在 app 内的 WebView(移动端垫片独有;桌面走 UnitRemoteSurface,web 无此桥)。
       *  缺席即回落 openExternal —— 消费点必须保留那条链,否则旧壳上点了没反应。 */
      openOwnUnitPage?(opts: { unitId: string; name: string; lanUrl?: string | null }): Promise<void>
      openUnitPage?(url: string): Promise<{ ok: boolean }>
      /** 拉外部日历订阅(.ics);走主进程绕开 CORS(订阅地址一律不发 CORS 头)。 */
      fetchIcs?(url: string): Promise<{ ok: boolean; text?: string; error?: string }>
      /** 主页 Bing 壁纸目录(主进程固定目标代理,规避浏览器 CORS;不接受任意 URL)。 */
      wallpaperListBing?(market?: string, count?: number): Promise<{
        ok: boolean
        items: Array<{ id: string; url: string; thumbnailUrl: string; title: string; copyright: string; startDate: string }>
        error?: string
      }>
      /** 主进程回投的外链;渲染层决定进内置浏览器还是系统浏览器。fromGuest = 内置浏览器里的页面自己开的新窗口。返回取消订阅。 */
      onOpenUrl?(cb: (url: string, fromGuest?: boolean) => void): () => void
      /** 内置终端 PTY;spawn 失败(原生模块未就绪)返回 { error } 而非抛。 */
      pty?: {
        /** cmd:带命令启动(`shell -l -c cmd`,退出即 onExit 带退出码);缺省=交互登录 shell。 */
        spawn(opts: { cols?: number; rows?: number; cwd?: string; cmd?: string }): Promise<{ id?: string; shell?: string; error?: string }>
        write(id: string, data: string): void
        resize(id: string, cols: number, rows: number): void
        kill(id: string): void
        onData(id: string, cb: (data: string) => void): () => void
        onExit(id: string, cb: (code: number) => void): () => void
      }
      listProviders?(): Promise<DirectProviderConfig[]>
      saveProvider?(provider: DirectProviderConfig, expected?: DirectProviderConfig | null): Promise<DirectProviderConfig[]>
      /** 本机 CC Switch / Claude Code / Codex 里能导入的连接(electron/discovery/providers.ts;只有 key 末 4 位)。 */
      scanLocalProviders?(force?: boolean): Promise<LocalProviderCandidate[]>
      importLocalProviders?(ids: string[]): Promise<DirectProviderConfig[]>
      deleteProvider?(providerId: string): Promise<DirectProviderConfig[]>
      /** 桌面级共享语音转写:音频(base64)→ 文本。任意功能复用;主进程本地/自带-key,不经引擎。 */
      /** timestamps 不传 = 回纯文本(语音输入);传 true = 回 { text, segments }(视频转录要分段时间戳)。 */
      openVoiceInput?: import('../../shared/voiceInputStream').OpenVoiceInput
      /** 全局语音输入的窄接口(官方「语音输入」插件用;macOS / Windows 桌面才有)。没有一条能往别的应用写字。 */
      dictation?: {
        state(): Promise<import('../../shared/dictation').DictationState>
        attach(on: boolean): Promise<import('../../shared/dictation').DictationState>
        setHotkey(hotkey: string): Promise<import('../../shared/dictation').DictationState>
        allowAccessibility(): Promise<import('../../shared/dictation').DictationState>
        onChange(cb: (s: import('../../shared/dictation').DictationState) => void): () => void
      }
      transcribeAudio?(req: { audioBase64: string; dictation?: boolean; mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string }): Promise<string>
      transcribeAudio?(req: { audioBase64: string; mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps: true }): Promise<AsrTimedResult>
      /** 按路径转写(几十 MB 音轨不走 base64;主进程直接读盘)。 */
      transcribeAudioFile?(filePath: string, req?: { mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string }): Promise<string>
      transcribeAudioFile?(filePath: string, req: { mime?: string; modelId?: string; backend?: 'local' | 'cloud'; language?: string; timestamps: true }): Promise<AsrTimedResult>
      /** Computer Use:最近被操控窗口的一帧画面。只读——helper 没跑就 active:false,绝不因此拉起它。
       *  仅 macOS(Windows helper 是 stdio 子进程,桌面够不着);拿不到图会带 error 而不是伪造画面。 */
      computerUseLiveView?(opts?: { maxDimension?: number; quality?: number; activeWithinMs?: number; image?: boolean; sinceFrame?: string }): Promise<CuLiveFrame>
      /** Computer Use 悬浮小画面(宿主私有桥,不是公开插件 API;只有 Electron 桌面有)。
       *  open() 只在用户点「移到悬浮窗」时调:已开着就叫到原处回 true,插件没装 / 没启用回 false 且不开窗。 */
      computerUsePip?: { open(run?: string): Promise<boolean>; close(): Promise<void>; isOpen(): Promise<boolean> }
      /** pip 窗自己用:视图挂上了(带内容高)/ 插件不在;之后内容高变了再报。 */
      pipReady?(ok: boolean, height?: number): void
      pipResize?(height: number): void
      /** pip 窗里的停止 / 状态经主进程转给跑着这一轮的窗口(computerUsePipAgent.ts)。 */
      pipAgent?: {
        stop(target: unknown): Promise<boolean>
        watch(key: string, target: unknown): void
        unwatch(key: string): void
        onStatus(cb: (key: string, status: unknown) => void): () => void
      }
      /** 非 pip 窗口的应答方(computerUsePipHost.ts)。 */
      pipAgentHost?: {
        ready(): void
        onRequest(cb: (req: { id?: number; op: string; key?: string; target?: unknown }) => void): () => void
        reply(id: number, value: unknown): void
        status(key: string, status: unknown): void
      }
      /** 侧边拼接(App Dock,仅 macOS):对话面板贴在别的 App 窗口旁边。open 任何窗口可调(打开面板,先挑窗口);
       *  其余只在面板窗口自己里调得通,别处调回空结果。 */
      appDockSupported?: boolean
      appDockOpen?(): Promise<{ ok: boolean; error?: string }>
      appDockReady?(): Promise<import('../../shared/appDock').DockState>
      appDockCandidates?(): Promise<{ windows: import('../../shared/appDock').DockCandidate[]; error?: string }>
      appDockAttach?(target: import('../../shared/appDock').DockWindow): Promise<{ ok: boolean; error?: string }>
      appDockDetach?(): Promise<void>
      /** 内置浏览器点选元素(只有桌面有;契约见 shared/browserPick.ts)。 */
      browserControl?: import('../../shared/browserControl').BrowserControlClient
      browserPick?: {
        start(guestId: number): Promise<import('../../shared/browserPick').PickResponse>
        control(guestId: number, action: 'cancel' | 'parent'): Promise<boolean>
      }
      /** 应用 / 窗口引用(桌面 macOS 与 Windows;没有这组方法的宿主上引用只显示名字、不可点)。 */
      appRefs?: {
        list(): Promise<import('../../shared/appRefs').AppRefList>
        status(refs: import('../../shared/appRefs').AppRef[]): Promise<import('../../shared/appRefs').AppRefStatus[]>
        open(ref: import('../../shared/appRefs').AppRef): Promise<{ ok: boolean; landed?: 'window' | 'app'; error?: string }>
        frontmost(): Promise<import('../../shared/appRefs').AppRef | null>
        icons(ids: string[]): Promise<Record<string, string | null>>
        setGlobalHotkey?(hotkey: string): void
        snapshot?(ref: import('../../shared/appRefs').AppRef): Promise<{ mimeType: string; data: string } | null>
        takePendingHotkey?(): Promise<import('../../shared/appRefs').AppRef | null>
        onHotkey?(cb: (ref: import('../../shared/appRefs').AppRef) => void): () => void
      }
      appDockSelection?(): Promise<import('../../shared/appDock').DockSelection & { error?: string }>
      onAppDockState?(cb: (state: import('../../shared/appDock').DockState) => void): () => void
      /** 本地语音模型(SenseVoice)状态 / 下载 / 删除 + 下载进度订阅(返回取消函数)。 */
      asrLocalStatus?(): Promise<{ ready: boolean; sizeBytes: number }>
      asrLocalDownload?(): Promise<{ ok: boolean; ready: boolean }>
      asrLocalRemove?(): Promise<{ ok: boolean }>
      onAsrLocalProgress?(cb: (ev: { received: number; total: number }) => void): () => void
      importMcpConfig?(cfg: { config: unknown; name?: string; replaceNames?: string[]; expected?: Record<string, McpServerConfigEntry> }): Promise<{ mcpServers: Record<string, McpServerConfigEntry>; added: string[]; replaced: string[]; skipped: string[] }>
      readMcpConfig?(): Promise<{ mcpServers: Record<string, McpServerConfigEntry> }>
      writeMcpConfig?(cfg: { mcpServers: Record<string, McpServerConfigEntry>; base?: Record<string, McpServerConfigEntry> }): Promise<{ mcpServers: Record<string, McpServerConfigEntry> }>
      discoveryScan?(): Promise<DiscoveryResult>
      discoveryImportMcp?(names: string[]): Promise<{ imported: string[]; reserved?: string[] }>
      envCheck?(): Promise<EnvProbeResult[]>
      envRun?(installId: string): Promise<{ exitCode: number }>
      envTestMirror?(mirror?: 'default' | 'china'): Promise<MirrorTestResult>
      onEnvOutput?(cb: (ev: { installId: string; line: string }) => void): () => void
      /** Forsion 插件依赖应用一键安装:宿主白名单查表登记,拿 installId 走 envRun;null=无一键命令。 */
      requestKnownAppInstall?(appId: string): Promise<{ installId: string; command: string } | null>
      /** 拖入式主题:列 <home>/themes/(每项 {id,manifest,css};migratedFrom = 主进程迁移标记,见 electron/themeMigrations.ts)/ 打开该文件夹。 */
      listThemes?(): Promise<Array<{ id: string; manifest: Record<string, unknown>; css: string; migratedFrom?: string }>>
      openThemesDir?(): Promise<{ ok: boolean }>
      /** 设置界面「打开文件夹」:在系统文件管理器打开 agent(slug 缺省=agents 根)/ skills / plugins 目录(仅桌面)。 */
      openAgentDir?(slug?: string): Promise<{ ok: boolean }>
      openSkillsDir?(): Promise<{ ok: boolean }>
      openPluginsDir?(): Promise<{ ok: boolean }>
      /** Forsion Market:浏览(公开)/ 详情含 README / 安装(下载+按类型解压到 ~/.tangu)/ 已装列表。 */
      engineInbox?: boolean
      automationActions?: readonly string[]
      unitUiPlan?: () => Promise<UnitMarketRelease[]>
      unitUiChange?: (release: UnitMarketRelease) => Promise<{ ok: boolean }>
      unitMarketReleases?: () => Promise<UnitMarketRelease[]>
      unitMarketApply?: (release: UnitMarketRelease) => Promise<{ ok: boolean }>
      marketBrowseOnly?: boolean
      marketList?(type?: string): Promise<{ items: MarketCard[] }>
      marketRead?(id: string, resource: string, offset?: number): Promise<any>
      marketDetail?(id: string): Promise<MarketDetail>
      /** 商店「自动化」条目:只让服务端记一次下载(不下包)。 */
      marketCountAutomation?(id: string): Promise<{ ok: boolean; code?: string; network?: boolean }>
      marketUpdateStatus?(): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      marketSetAutoUpdate?(id: string, on: boolean): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      marketCheckUpdates?(): Promise<void>
      /** 插件拓展第 2 期第 3 步(换版前先查):这个商店条目暂存的那一个包(只读,清单经装好的插件同一套 sanitize)。 */
      marketStagedPlugin?(id: string): Promise<import('../../shared/marketPluginUpdates').StagedPluginInfo | null>
      /** 「有拓展对不上时先别更新」(按插件,缺省关)。 */
      marketSetHoldOnAddonMismatch?(id: string, on: boolean): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      /** 主窗算好的「这个暂存版本先别换」;null = 放行。 */
      marketSetAddonHold?(id: string, hold: import('../../shared/marketPluginUpdates').MarketAddonHold | null): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      /** 「仍然更新」:这个暂存版本下次启动换上。 */
      marketUpdateAnyway?(id: string, version: string): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      marketSetAutoUpdateAll?(on: boolean): Promise<import('../../shared/marketPluginUpdates').MarketPluginUpdates>
      marketRollback?(type: string, slug: string, version: string, market?: { id: string; name?: string }): Promise<import('../../shared/marketPluginUpdates').PluginRollbackResult & { path: string; id?: string }>
      onMarketUpdateStatus?(cb: (state: import('../../shared/marketPluginUpdates').MarketPluginUpdates) => void): () => void
      marketInlineReview?: boolean
      marketInstall?(id: string, version?: string, expect?: { type: string; commit?: string; ack?: { scripts: number; audit: boolean } }, extra?: { reviewSlot?: string; codeNotice?: boolean; createOnlySlug?: string; addonRecords?: Record<string, string | null> }): Promise<{ ok: boolean; path: string; files: number; type: string; slug: string; id?: string; addonKept?: { jobId: string; records: Record<string, string | null> | null; adapted: boolean } }>
      /** 内容拓展(C7,只在桌面):当前本机智库里的样子 / 放进去 / 退之前看一眼 / 退掉 / 这一版不再提示。 */
      marketContentState?(items: Array<{ itemId: string; folder: string }>): Promise<import('../../shared/marketContent').ContentStateAnswer>
      marketContentInstall?(itemId: string, opts: { folder: string; vault: string; version?: string; copy?: boolean }): Promise<import('../../shared/marketContent').ContentInstallResult>
      marketContentRemovePlan?(itemId: string, vault: string): Promise<import('../../shared/marketContent').ContentRemovePlan>
      marketContentRemove?(itemId: string, vault: string): Promise<import('../../shared/marketContent').ContentRemoveResult>
      marketContentDismiss?(itemId: string, version: string): Promise<boolean>
      /** 安装进度订阅(主进程只推给发起窗口);返回退订函数。 */
      onMarketInstallProgress?(cb: (ev: MarketInstallProgress) => void): () => void
      marketInstalled?(): Promise<Record<string, Array<{ slug: string; version: string | null; id?: string }>>>
      marketUninstall?(type: string, slug: string): Promise<{ ok: boolean; path: string; type: string; id?: string }>
      /** 商店来源(第三方目录)。网页 / 手机没有这一组,商店按存在性门控。 */
      marketSourcesList?(locale?: string): Promise<import('../../shared/storeSources').StoreSourceInfo[]>
      marketSourcesProbe?(input: string, locale?: string): Promise<{ uri: string; kind: string; title: string; count: number; duplicate?: string }>
      marketSourcesAdd?(input: string, locale?: string): Promise<import('../../shared/storeSources').StoreSourceInfo>
      marketSourcesRemove?(id: string): Promise<void>
      marketSourcesSetDisabled?(id: string, on: boolean): Promise<void>
      marketSourcesTrust?(id: string): Promise<void>
      marketSourcesSetDeclared?(list: import('../../shared/storeSources').DeclaredStoreSource[]): Promise<void>
      marketSourcesSearchSkillsSh?(query: string): Promise<import('../../../tangu-agent/src/contracts/skillsSh').SkillsShHit[]>
      marketSourcesSkillsShSummaries?(hits: import('../../../tangu-agent/src/contracts/skillsSh').SkillsShHit[]): Promise<{ repo: string; skill: string; summary: string }[]>
      marketSourcesPreviewSkillsSh?(repo: string, skill: string): Promise<{ summary: string; readme: string; excerpt: boolean } | null>
      marketSourcesResolveSkillsSh?(repo: string, skill: string): Promise<MarketDetail>
      marketSourcesCatalog?(id: string, opts?: { refresh?: boolean; locale?: string }): Promise<import('../../shared/storeSources').StoreSourceCatalog>
      onMarketSourcesChanged?(cb: () => void): () => void
      marketSourcesInstalls?(locale?: string): Promise<import('../../shared/storeSources').StoreSourceInstall[]>
      marketSourcesItem?(cardId: string, locale?: string): Promise<import('../../shared/storeSources').StoreSourceCard>
      /** 卸载走确认框之后撤掉商店的安装记录(文件已经由回收站那条路挪走)。 */
      marketForget?(type: string, slug: string): Promise<{ ok: boolean }>
      /** 本宿主能装的市场类型(缺省 = 全部)。Android App 没有本机引擎 / 主题目录 / Space 目录,只声明 ['amadeus-plugin'];
       *  MarketModal 只列这些类型,其余在发现页一句话说明去桌面端装。 */
      marketTypes?: readonly string[]
      /** 后端插件卸载:列用户目录已装(manifest id→目录名)/ 按 id 删目录(仅 ~/.tangu/plugins,首方插件删不到)。 */
      pluginsUserInstalled?(): Promise<Array<{ id: string; slug: string }>>
      pluginsUninstall?(id: string, movedSlug?: string): Promise<{ ok: boolean }>
      /** 用户自定义 Space:~/.tangu/spaces/<slug>/space.json(数据化布局配方;market type='space' 同目录)。 */
      spacesList?(disabledPluginIds?: string[]): Promise<Array<{ slug: string; json: string; plugin?: string; iconUrl?: string }>>
      spacesSave?(slug: string, json: string): Promise<{ ok: boolean }>
      spacesUserExists?(slug: string): Promise<boolean>
      spacesDelete?(slug: string): Promise<{ ok: boolean }>
      /** 收件箱:系统通知(点击回跳 Inbox Space)/ dock 角标(仅 mac 生效)/ 通知点击订阅。 */
      notifyInbox?(title: string, body: string): Promise<void>
      /** 通用系统通知(所有应用内通知同步发);web 下 undefined。meta.event = 哪类通知(NOTIFY_EVENTS 的 id / plugin:<id>),
       *  meta.key = 这条的 dedupeKey(只有有人在等的 urgent 卡才带,见 notificationStore 的 postOs):桌面都不看;
       *  安卓(mobile/src/liveIsland.ts)带 key 的按「来源 + key」、
       *  不带的按来源各只留一条,并略过由 Agent 运行状态通知报的「跑完了」。
       *  回话:安卓回 `{ posted }`(这一条真贴出去了没有:没通知权限、渠道被关、App 在前台 → false),拒绝也算没投;
       *  桌面和老安卓壳回 undefined,按投了算(notificationStore 的 osDelivered)。 */
      notify?(title: string, body: string, meta?: { event?: string; key?: string; id?: string }): Promise<void | { posted: boolean }>
      /** 系统通知带了 meta.id 的:点了送回这个编号;closeNotice 按编号收走。仅桌面壳。 */
      onNoticeClick?(cb: (id: string) => void): () => void
      closeNotice?(id: string): void
      /** 本机任务停在审批 / 提问 / 计划上的增减,和此刻在等的那些(stores/waitingNotify.ts)。仅桌面壳。 */
      onWaitingPrompt?(cb: (c: import('../../shared/waitingPrompt').WaitingPromptChange) => void): () => void
      sessionInFocus?(sessionId: string): Promise<boolean>
      /** 前台应用是不是 Forsion;仅 Windows 桌面壳(别处 document.hasFocus() 可信)。 */
      inForeground?(): boolean
      waitingPrompts?(): Promise<import('../../shared/waitingPrompt').WaitingPrompt[]>
      setInboxBadge?(count: number): Promise<void>
      onInboxOpen?(cb: () => void): () => void
      // P1-K3
      /** 远程会话待批的系统通知被点击(主进程 approvalDelivery)→ 打开那条会话。仅桌面壳。 */
      onApprovalOpen?(cb: (p: { sessionId: string }) => void): () => void
      // ── 多窗口:独立窗(拖出的 dockview,无 ribbon)+ mini 悬浮卡片 + floating 面板 ──
      /** Check whether an old draft may be recovered by this window. Unknown owners stay protected. */
      canClaimDraftWindow?(owner: { kind: 'detached' | 'mini' | 'floating'; id: string } | { kind: 'legacy'; at: number }): boolean
      /** 独立窗启动握手:pull 本窗待打开的初始视图(拖出时登记的 {type,params}[];重启已恢复布局则返回空)。 */
      detachedReady?(id: string): Promise<Array<{ type: string; params?: Record<string, unknown> }>>
      /** 开一个独立窗承载给定视图(右键「移到新窗口」/拖到空桌面);screen 坐标可选(拖出落点)。 */
      openDetached?(views: Array<{ type: string; params?: Record<string, unknown> }>, at?: { screenX: number; screenY: number }, opts?: { space?: string }): Promise<{ id: string }>
      /** Space「添加到桌面」(仅桌面宿主):快捷方式双击后这个 Space 开在自己的独立窗口里,不露出主窗。 */
      addSpaceToDesktop?(input: { id: string; name: string; fallbackName?: string; iconPng?: string; plugin?: string }): Promise<{ ok: true; path: string } | { ok: false; code: string; detail?: string }>
      cursorScreenPoint?(): { screenX: number; screenY: number }
      /** 开 / 叫出一扇 Mini 悬浮卡片(2.13.8 起多开:同一实体再开 = 叫出那扇,duplicate 才另开;普通 Mini 满 6 扇不开,
       *  结果 { ok: false, reason: 'limit' } 由调用方提示,用 openMiniWindow() 就带提示)。不带参数 = ⌘⇧M:开合最近用过的那扇。 */
      openMini?(opts?: import('../../shared/miniPanel').MiniOpenOptions): Promise<import('../../shared/miniPanel').MiniOpenResult | undefined> | void
      miniEntity?(target: import('../../shared/miniPanel').MiniOpenOptions): void
      onMiniNudge?(cb: () => void): () => void
      /** Open/focus a native Floating Panel window. Undefined on Web/mobile. */
      /** ctx.clipboard / ctx.files 的桥(仅桌面宿主;shared/pluginClipboard.ts、shared/pluginFiles.ts)。 */
      pluginClipboard?: {
        status(pluginId: string): Promise<import('../../shared/pluginClipboard').ClipboardStatus>
        watch(pluginId: string, opts: { ask: boolean; exclude?: readonly string[] }): Promise<import('../../shared/pluginClipboard').ClipboardWatchReply>
        unwatch(pluginId: string): void
        exclude(pluginId: string, apps: readonly string[]): Promise<boolean>
        write(pluginId: string, item: import('../../shared/pluginClipboard').ClipboardItem): Promise<boolean>
        paste(pluginId: string, item: import('../../shared/pluginClipboard').ClipboardItem): Promise<import('../../shared/pluginClipboard').ClipboardPasteReply>
        allowPaste(): void
        revoke(pluginId: string): Promise<boolean>
        onEvent(cb: (pluginId: string, event: import('../../shared/pluginClipboard').ClipboardEvent) => void): () => void
      }
      pluginFiles?: {
        stat(paths: string[]): Promise<import('../../shared/pluginFiles').HostFileInfo[]>
        thumbnail(path: string, size?: number): Promise<string | null>
        startDrag(what: import('../../shared/pluginFiles').DragRequest): Promise<import('../../shared/pluginFiles').DragReply>
      }
      /** 插件桌面小窗(2026-11-26,shared/desktopWindow.ts;只有主窗用得上)。 */
      desktopWindow?: {
        prepare(req: import('../../shared/desktopWindow').DesktopWindowPrepareRequest): Promise<import('../../shared/desktopWindow').DesktopWindowPrepareReply>
        setBounds(id: string, rect: Partial<import('../../shared/desktopWindow').DesktopRect>): void
        passThrough(id: string, ignore: boolean): void
        captureCursor(id: string, point: import('../../shared/desktopWindow').DesktopPoint): Promise<boolean>
        released(id: string): void
        close(id: string): void
        closePlugin(pluginId: string): void
        screens(): Promise<import('../../shared/desktopWindow').DesktopScreen[]>
        grant(pluginId: string): Promise<import('../../shared/desktopWindow').DesktopWindowGrant>
        revoke(pluginId: string): Promise<boolean>
        onClosed(cb: (id: string) => void): () => void
        onCursor(cb: (id: string, point: import('../../shared/desktopWindow').DesktopPoint | null, observedAt: number) => void): () => void
        onScreensChanged(cb: (screens: import('../../shared/desktopWindow').DesktopScreen[], placed: Record<string, import('../../shared/desktopWindow').DesktopRect>) => void): () => void
      }
      openFloatingPanel?(opts: import('../../shared/floatingPanel').FloatingPanelOpenOptions): Promise<{ id: string } | undefined>
      floatingReady?(id: string): Promise<import('../../shared/floatingPanel').FloatingPanelOpenOptions | undefined>
      onFloatingTarget?(cb: (opts: import('../../shared/floatingPanel').FloatingPanelOpenOptions) => void): () => void
      /** 已存在的 Mini 窗收到新的会话定向。返回取消订阅。 */
      onMiniTarget?(cb: (opts: import('../../shared/miniPanel').MiniOpenOptions) => void): () => void
      onMiniDockMotion?(cb: (request: import('../../shared/miniDock').MiniDockMotion) => void): () => void
      miniDockMotionDone?(id: number): void
      onMiniFreeResizeLayout?(cb: (layout: import('../../shared/miniFreeResize').MiniFreeResizeLayout) => void): () => void
      miniFreeResizePainted?(id: number): void
      /** 关闭当前(卫星)窗口。 */
      miniReady?(): void
      onComputerUseReturn?(cb: (sessionId: string) => void): () => void
      reportComputerUseChat?(phase: 'start' | 'end', sessionId: string, runId: string): void
      reportMiniSession?(context: import('../../shared/miniPanel').MiniSessionContext): void
      miniSessionReady?(sessionId: string): void
      showMainPanel?(target: import('../../shared/miniPanel').MainPanelTarget): void
      onMainPanelTarget?(cb: (target: import('../../shared/miniPanel').MainPanelTarget) => void): () => void
      /** 小窗里发起的对话草稿交给主窗打开(shared/chatHandoff.ts)。 */
      chatHandoff?(draft: import('../../shared/chatHandoff').ChatHandoff): void
      onChatHandoff?(cb: (draft: import('../../shared/chatHandoff').ChatHandoff) => void): () => void
      mainPanelReady?(): void
      requestMainAction?(action: import('../../shared/floatingPanel').MainAction, payload?: string): void
      onMainAction?(cb: (action: import('../../shared/floatingPanel').MainAction, payload?: string) => void): () => void
      /** 界面变更广播给其余窗口(主题/字体/缩放/光标/语言;主进程转发,不回发自己)。 */
      broadcastUi?(state: import('../../shared/uiSync').UiSyncPayload): void
      /** 本窗收到别处的界面变更 → 原样重放。返回取消订阅。 */
      onUiChanged?(cb: (state: import('../../shared/uiSync').UiSyncPayload) => void): () => void
      /** P1-KF:把本窗**生效**界面语言报给主进程(托盘 / 系统通知 / 对话框跟它走)。只有桌面 preload 有;web / 手机 / 设备页缺席 = 不报。 */
      reportUiLocale?(locale: 'zh' | 'en'): void
      /** 本机外观报给主进程(已配对的 Forsion Clip 经 /unit/appearance 跟随)。只有桌面 preload 有。 */
      reportUiAppearance?(appearance: { skin: string; bg: string; mode: 'light' | 'dark' }): void
      closeSelf?(): void
      miniResize?(edge: string | null, start?: boolean, cursor?: { x: number; y: number; radius?: number }): void
      trackViewDrag?(viewType: string | null): void
      dropView?(view: WindowView): Promise<{ routed: boolean }>
      onAcceptView?(cb: (view: WindowView, at: WindowDropPoint) => boolean): () => void
      onDragPreview?(cb: (at: WindowDropPoint | null) => void): () => void
    }
    /** Amadeus 页面级共享+发布(web=cloudCollab / 桌面=collab IPC;移动 undefined,共享 UI 据此解闸)。 */
    amadeusCollab?: {
      listVaults(): Promise<Array<{ id: string; name: string; role?: string; ownerName?: string | null }>>
      /** 库清单(智库同步第 3 步,网页 / 手机):/libraries 的自有库,原位置库也是一项;老服务端退回 /vaults。
       *  id = libraryId(默认库 / 独立库 = vault id;原位置库 = `<默认库 id>:Amadeus/<X>/`)。桌面没有(缺位)。 */
      listLibraries?(): Promise<CloudLibraryRow[]>
      activeVaultId(): Promise<string>
      /** 当前打开的库的 libraryId(与 listLibraries 的 id 同一口径)。 */
      activeLibraryId?(): Promise<string>
      /** 切活动云库(web=localStorage+reload,带 path 时切完直达这一页;桌面共享走镜像,不切库)。 */
      switchVault(id: string, path?: string): void
      /** 按 libraryId 切库(整页刷新);原位置库以 `X/` 为根打开。 */
      switchLibrary?(id: string): void
      /** 文件地址:不含凭据,能不能看由服务端判。 */
      fileUrl(vaultId: string, path: string): string
      /** Translate a wire location only when it belongs to the mounted online view. */
      fileViewPath?(vaultId: string, path: string): string | null
      noteLocation?(path: string): { vaultId: string; path: string } | null
      // 同步共享(owner):共享单位 = 页 + 子页面树
      pageShare(path: string): Promise<{ share: AmadeusPageShare | null; quota: AmadeusCollabQuota }>
      createPageShare(path: string, opts: { role?: 'editor' | 'viewer'; expiresDays?: number | null; password?: string | null; attachments?: boolean }): Promise<AmadeusPageShare>
      updatePageShare(id: string, patch: { role?: 'editor' | 'viewer'; password?: string | null; expiresDays?: number | null; rotate?: boolean }, vaultId?: string): Promise<AmadeusPageShare>
      revokePageShare(id: string): Promise<void>
      setParticipantRole(id: string, userId: string, role: 'editor' | 'viewer', vaultId?: string): Promise<void>
      removeParticipant(id: string, userId: string, vaultId?: string): Promise<void>
      /** 这一页直接引用、不在共享范围里的内容(分享卡「一起共享」)。 */
      relatedItems?(id: string, vaultId?: string): Promise<{ items: AmadeusRelatedItem[]; subpages: number }>
      setShareItem(id: string, path: string, included: boolean, vaultId?: string): Promise<void>
      // 参与者
      sharedWithMe(): Promise<AmadeusSharedItem[]>
      leaveShare(id: string, vaultId?: string): Promise<void>
      /** 桌面:重取链接的网址前缀,之后 inviteUrl / publishUrl / fileUrl 用新的。 */
      linkBase?(): Promise<string>
      inviteUrl(token: string): string
      // 发布(公开只读链接)
      publishes(path?: string): Promise<{ shares: Array<{ token: string; mode: string; path: string; createdAt: string; vaultId?: string }>; quota: AmadeusCollabQuota; target?: { vaultId: string; path: string } }>
      createPublish(mode: 'page' | 'subtree', path: string): Promise<{ token: string; mode: string; path: string; url: string }>
      revokePublish(token: string): Promise<void>
      /** Public View 跨库撤销：显式带 vaultId（默认变体只作用于 own vault）。 */
      revokePublishIn(vaultId: string, token: string): Promise<void>
      revokePageShareIn(vaultId: string, id: string): Promise<void>
      publishUrl(token: string): string
      // 多维表按视图发布:每个视图一条链接。旧 Extend / 旧服务端没有(调用会失败,界面写明要更新)
      viewPublishes?(path: string): Promise<{ publishes: AmadeusViewPublish[]; quota: AmadeusCollabQuota; used: number }>
      publishView?(path: string, viewId: string, guard?: string): Promise<AmadeusViewPublish>
      revokeViewPublish?(token: string, vaultId?: string): Promise<void>
      /** 这张视图发布过没有,不用知道云端路径。表被复制过时可能有几条。 */
      publishesOfView?(viewId: string): Promise<AmadeusViewPublish[]>
      /** 改问卷设置。 */
      updateViewPublish?(token: string, patch: Partial<AmadeusFormSettings>, vaultId?: string): Promise<AmadeusViewPublish>
      // 问卷答案并进表(amadeus/store/formIntake.ts)。对着云端那份,和当前打开的是哪个库无关
      pendingResponses?(): Promise<{ pending: Array<CloudTableRef & { count: number }>; live: boolean; /** 服务端存过这个账号的时区和列名没有。旧服务端不带。 */ writer?: boolean }>
      /** 服务端替主人把答案写进表时用的时区和列名。 */
      setFormWriter?(writer: { zone: string; time: string; submitter: string }): Promise<void>
      claimResponses?(target: CloudTableRef, device: string): Promise<FormClaim>
      ackResponses?(ids: string[]): Promise<{ merged: number }>
      readCloudTable?(target: CloudTableRef): Promise<CloudTable>
      /** 只在 base 那个版本上写。false = 已经是别的版本,没写。 */
      writeCloudTable?(target: CloudTableRef, content: string, base: CloudTable): Promise<boolean>
      /** Public View：跨全部 vault 汇总「我发布的公开链接 + 我创建的页面协作共享」。 */
      listAllShares(): Promise<{
        publishes: Array<{ token: string; mode: string; path: string; createdAt?: string; vaultId: string; vaultName: string }>
        pageShares: Array<AmadeusPageShare & { vaultId: string; vaultName: string }>
        linkBase: string
      }>
      // presence
      heartbeat(page: string | null): void
      stopHeartbeat(): void
      onPresence(cb: (list: Array<{ userId: string; username: string; page: string | null; at: number }>) => void): () => void
      myUserId(): string | null
    }
    /** Amadeus 云同步(桌面专属;web/mobile 下为 undefined,设置页/滑块据此隐藏)。 */
    amadeusSync?: {
      get(): Promise<AmadeusSyncStatus>
      /** 全部引擎(镜像 + 与我共享 + 按条目)的状态,只读(Forsion Extend 带 amadeus:sync:get-all 的版本起;旧的缺位)。
       *  get() 只回镜像:空闲的条目引擎不会再发事件,状态源启动时要先拉它。 */
      getAll?(): Promise<{ engines: AmadeusSyncStatus[]; pendingDeletionsTotal: number }>
      setEnabled(on: boolean): Promise<AmadeusSyncStatus>
      syncNow(): Promise<AmadeusSyncStatus>
      /** 放行被删除保护拦下的批量删除(可选:旧 preload 构建下缺位)。 */
      confirmDeletions?(): Promise<AmadeusSyncStatus>
      /** 处理先放着的文件(Forsion Extend 0.10.13+;旧的缺位)。binding = 按条目同步的库根(状态里的 binding),不带 = 云端镜像。
       *  paths = 服务端路径(held[].path)。newer 只在用户点了之后按修改时间替他逐篇选。 */
      resolveHeld?(payload: { binding?: string | null; shareKey?: string | null; paths: string[]; choice: AmadeusHeldChoice }): Promise<AmadeusSyncStatus | { error: string }>
      /** 胶囊滑块:Local↔Cloud 全局切活动 vault;返回与 restoreVault 同形载荷。 */
      switchSide(side: 'local' | 'cloud'): Promise<{ root: string; pages: string[]; folders: string[]; lastPage?: string; side: 'local' | 'cloud' } | null>
      onStatus(cb: (s: AmadeusSyncStatus) => void): () => void
      // ── 按条目云同步(全部可选:旧 preload 构建下优雅缺位) ──
      entrySyncGet?(): Promise<AmadeusEntrySyncState>
      entrySyncEnable?(payload: {
        entries: Array<{ path: string; kind: 'page' | 'folder' | 'asset' }>
        /** 取消勾选的子页面(被条目覆盖但不同步)。 */
        exclude?: string[]
        /** 勾上的子页面:显式解除历史排除。 */
        include?: string[]
        cloudName?: string
        merge?: boolean
      }): Promise<{ ok?: boolean; cloudName?: string; conflict?: string; error?: string }>
      entrySyncDisable?(path: string): Promise<{ ok: boolean }>
      /** 手动设 / 取消 Cloud 侧根文件夹的「同步库分区」标记(Forsion Extend 0.9+)。 */
      entrySyncMark?(name: string, on: boolean): Promise<{ ok?: boolean; error?: string }>
      /** 递归关联闭包(开启弹窗数据源):种子范围外的关联笔记+附件,外加种子页的子页面。 */
      entrySyncClosure?(rootRel: string, kind: 'page' | 'folder'): Promise<{ pages: string[]; files: string[]; subPages: string[] }>
      onEntrySyncChange?(cb: () => void): () => void
      /** 非活动侧(Local↔Cloud 另一侧)的 .db 只读快照,供 Calendar 汇总两侧日历。null = 无另一侧。 */
      otherSideCalDbs?(): Promise<AmadeusOtherSideDbs | null>
    }
    /** 同步记录(一轮一行,按账号存本机,留 30 天;桌面专属,web/mobile 下 undefined)。形状见 shared/vaultSync.ts SyncRoundRecord。 */
    syncRecords?: {
      /** feeds / vault:只要这个库的那几路(先筛后截 limit)。 */
      list(opts?: { since?: number; feeds?: string[]; vault?: string | null; limit?: number }): Promise<import('../../shared/vaultSync').SyncRoundRecord[]>
      onChanged(cb: () => void): () => void
    }
    /** 本地库远程同步(remotely-save 式,S3/WebDAV/文件夹;桌面专属,web/mobile 下 undefined)。 */
    remoteSync?: {
      get(): Promise<RemoteSyncState>
      set(patch: Partial<RemoteSyncConfig>): Promise<RemoteSyncConfig>
      run(opts?: { dryRun?: boolean; allowMassDelete?: boolean }): Promise<RemoteSyncReport>
      check(): Promise<{ ok: boolean; error?: string }>
      /** 本机笔记库多大(只估量级)。旧主进程没有。 */
      rootStats?(): Promise<{ files: number; bytes: number; name: string } | { error: string }>
      /** 第二台电脑「用云端那份」:把和云端不一样的文件挪到库外备份(label = 按界面语言的「同步前备份」)。旧主进程没有。 */
      adoptRemote?(label: string): Promise<{ ok: boolean; moved: number; backupDir?: string; error?: string }>
      /** mode:auto = 回环回调自动回填(结果走 onDropboxAuth);manual = 端口起不来,要用户手贴授权码。 */
      dropboxAuthStart(appKey: string): Promise<{ ok: boolean; error?: string; mode?: 'auto' | 'manual'; redirectUri?: string }>
      dropboxAuthFinish(appKey: string, code: string): Promise<{ ok: boolean; error?: string; email?: string; config?: RemoteSyncConfig }>
      onDropboxAuth(cb: (r: { ok: boolean; error?: string; email?: string; config?: RemoteSyncConfig }) => void): () => void
      onStatus(cb: (s: { running: boolean; lastReport: RemoteSyncReport | null; lastReportScope?: string | null; progress: RemoteSyncProgress | null }) => void): () => void
      /** 智库同步第 2 步起:「同步到哪」的网盘(主进程 syncTargets.ts)。list 永不回凭据。旧主进程没有。 */
      targets?: {
        list(): Promise<SyncTargetSummary[]>
        save(input: { id?: string; kind: SyncTargetSummary['kind']; label?: string; section: Record<string, unknown> }): Promise<SyncTargetSummary>
        remove(id: string): Promise<{ ok: boolean }>
        check(id: string): Promise<{ ok: boolean; error?: string }>
        /** 新加 / 重新授权 Dropbox 去处(契约 H-9):宿主做完 OAuth,凭据直接存进 sync-targets,事件只带摘要和账号显示名。
         *  给 id = 给那条重新授权(位置与自建应用沿用那条,换了账号回 target-location-changed);manual = 授权码贴回 authFinish。旧主进程没有。 */
        authStart?(kind: 'dropbox', opts?: { id?: string; label?: string; baseDir?: string; appKey?: string }): Promise<{ ok: true; attempt: string; mode: 'auto' | 'manual' } | { ok: false; error: string }>
        authFinish?(attempt: string, code: string): Promise<{ ok: boolean; error?: string }>
        authCancel?(attempt: string): Promise<{ ok: true }>
        /** 每个 attempt 恰好一个结果事件,只发给发起的窗口;按 attempt 认。 */
        onAuth?(cb: (ev: { attempt: string; ok: true; target: SyncTargetSummary; account: string } | { attempt: string; ok: false; error: string }) => void): () => void
      }
      /** 智库同步第 2 步起:退出门禁卡。订阅了才会在退出时还有没同步完的文件时被问(open:true 带结果,open:false = 收起)。旧主进程没有。 */
      quitGate?: {
        subscribe(cb: (s: { open: boolean; result?: { state: 'synced' | 'pending' | 'failed'; pending: number; failed: Array<{ path: string; reason: string }> } }) => void): () => void
        answer(a: 'quit' | 'cancel'): Promise<unknown>
      }
    }
  }
}

/** 一条「同步到哪」的网盘(镜像 electron/syncTargets.ts 的 SyncTargetSummary;不含凭据)。 */
export interface SyncTargetSummary {
  id: string
  /** gdrive = 存档里认得、这一版不支持(只列出;存 / 测试 / 授权回 target-kind-unsupported)。 */
  kind: 'folder' | 's3' | 'webdav' | 'dropbox' | 'gdrive'
  label: string
  /** 后端原有的基础目录(文件夹路径 / S3 前缀 / WebDAV baseDir / Dropbox baseDir;不支持的种类为空)。 */
  dirDefault: string
  /** remotesync = 从旧的远程同步导入的;user = 设置页里新建的。 */
  source: 'remotesync' | 'user'
}

/** 执行阶段进度(主进程 150ms 节流广播;key = 当前处理的文件)。 */
export interface RemoteSyncProgress {
  done: number
  total: number
  key: string
}

/** 本地库远程同步配置(镜像 electron/remotesyncIpc.ts 的 RemoteSyncConfig)。 */
export interface RemoteSyncConfig {
  backend: 'off' | 'folder' | 's3' | 'webdav' | 'penzor' | 'dropbox'
  /** 定时同步间隔(分钟);0 = 仅手动。 */
  intervalMin: number
  folder?: { path: string }
  s3?: { endpoint: string; region: string; accessKeyID: string; secretAccessKey: string; bucket: string; prefix?: string; forcePathStyle?: boolean }
  webdav?: { address: string; username: string; password: string; authType?: 'basic' | 'digest'; baseDir?: string }
  penzor?: { vault?: string }
  dropbox?: { appKey: string; refreshToken?: string; accountId?: string; email?: string; baseDir?: string }
  /** 同步方式:both=双向(默认);push=仅上传(增量备份);pull=仅下载(增量还原)。 */
  direction?: 'both' | 'push' | 'pull'
  /** 启动后自动同步一次(15s 后)。 */
  syncOnStart?: boolean
  /** 传输并发(1-16,缺省 4)。 */
  concurrency?: number
  ignore?: string[]
  maxFileMB?: number
}

/** 一次同步的结果(镜像 electron/remotesync/types.ts 的 SyncReport)。 */
export interface RemoteSyncReport {
  ok: boolean
  startedAt: number
  finishedAt: number
  pushed: number
  pulled: number
  deletedLocal: number
  deletedRemote: number
  conflicts: number
  skippedLarge: string[]
  pendingDeletions: number
  errors: string[]
  /** dryRun 时返回完整计划(不执行任何写)。 */
  plan?: Array<{ key: string; kind: 'push' | 'pull' | 'pushDelete' | 'deleteLocal' | 'join' | 'conflict'; same?: true }>
}

export interface RemoteSyncState {
  config: RemoteSyncConfig
  running: boolean
  lastReport: RemoteSyncReport | null
  progress: RemoteSyncProgress | null
  root: string | null
  rootError: string | null
  /** 装机自带 Forsion 官方 Dropbox 应用 → 无需用户填 App Key,点一下即登。 */
  dropboxBuiltin?: boolean
  /** 外置后端(Forsion Extend 注册的 kind,如 'penzor'):选项只列这里有的;老宿主没有这个字段 = 没有外置后端。 */
  backends?: string[]
  /** 智库同步第 2 步起:新同步接手了没有(主进程 remotesync/legacySeal.ts)。v2-holds = 这次启动新同步持有写权,旧入口(运行 / 预演 / 用云端那份)会回 sealed;
   *  imported = 接手过、现在交还着(自动同步已关,只能手动、从零基线跑);user-off = 没选后端;active = 照旧在用。旧主进程没有。 */
  seal?: { state: 'v2-holds' | 'imported' | 'user-off' | 'active'; hold: 'v2' | 'none' | 'unknown'; archived: boolean; archiveDir?: string; handshake: 'pending' | 'ok' | 'released'; blocked: boolean; running: boolean }
}

/** 非活动侧日历只读快照(Calendar 汇总另一侧用)。root=另一侧磁盘根;vaultName=显示名(云端/文件夹名)。 */
export interface AmadeusOtherSideDbs {
  root: string
  vaultName: string
  dbs: Array<{ rel: string; source: string }>
}

/** 按条目云同步注册表(镜像 electron/amadeus/sync/entryRegistry.ts)。 */
export interface AmadeusEntrySyncVault {
  vaultRoot: string
  cloudName: string
  entries: Array<{ path: string; kind: 'page' | 'folder' | 'asset' }>
  /** 被条目覆盖但用户剔除的路径(子树语义)。 */
  exclude?: string[]
}

export interface AmadeusEntrySyncState {
  vaults: AmadeusEntrySyncVault[]
  activeRoot: string | null
  cloudRoot: string
  /** 云镜像里带 `.forsion-vault.md` 标记的根级文件夹名(换设备时注册表为空,分区名只能靠它)。 */
  mirrorVaults?: string[]
  /** 标记里记的在同步各库的设备(库名 → 设备;旧的空标记、手动设的分区不在里面)。 */
  mirrorVaultDevices?: Record<string, Array<{ id: string; name: string; since?: string }>>
  /** 本机的 cloudSync.deviceId(据此把设备标签写成「本机」)。 */
  deviceId?: string | null
}

/** 页面级同步共享(分享卡片数据源)。 */
/** A cloud switcher row from /libraries or the legacy /vaults response. */
export interface CloudLibraryRow {
  id: string
  name: string
  kind: 'default' | 'own' | 'legacy'
  vaultId: string
  isDefault: boolean
  files?: number
  deviceNames?: string[]
}

export interface AmadeusPageShare {
  vaultId?: string
  id: string
  path: string
  title: string
  inviteToken: string
  inviteRole: 'editor' | 'viewer'
  hasPassword: boolean
  expiresAt: string | null
  /** 带已到期记录的列表才会出现 true。 */
  expired?: boolean
  /** 一起共享的内容(旧服务端没有这一项)。 */
  items?: string[]
  participants: Array<{ userId: string; username: string | null; role: 'editor' | 'viewer'; since: string }>
}

export interface AmadeusRelatedItem {
  path: string
  vaultId?: string
  displayPath?: string
  title: string
  kind: 'page' | 'file'
  included: boolean
}

export interface AmadeusSharedItem {
  /** 旧服务端没有这一项,退出共享入口据此隐藏。 */
  shareId?: string
  vaultId: string
  path: string
  title: string
  role: string
  ownerName: string | null
  expiresAt?: string | null
  items?: string[]
  /** 桌面:镜像内路径,点击本地直开。 */
  localPath?: string
}

/** 一个多维表视图的公开链接。kind:只能看 / 能填写。 */
export interface AmadeusViewPublish {
  token: string
  path: string
  viewId: string
  kind: 'read' | 'form'
  createdAt: string
  vaultId?: string
  // 以下只有问卷有
  state?: 'open' | 'paused' | 'expired' | 'full'
  /** 被后台停用。 */
  blocked?: boolean
  received?: number
  settings?: AmadeusFormSettings
  /** 服务端留的题目清单:表里的被老客户端丢掉时用它补回。 */
  keep?: FormKeep
  /** 服务端会收的问卷功能:'fill' 选中后填空、'when' 出现条件、'viewOwn' 填写人看自己的回答、'editOwn' 填写人改自己的回答。缺 = 服务端还不认得。 */
  features?: string[]
}

/** 云端的一张多维表:哪个库、库内路径。 */
export interface CloudTableRef { vaultId: string; path: string }
export interface CloudTable { id: string; seq: number; hash: string; content: string }
export interface AmadeusFormSettings { login: boolean; once: boolean; closesAt: string | null; max: number; thanks: string; notify: boolean; /** 填写人能看、能改自己交的那份。旧服务端不带。 */ viewOwn?: boolean; editOwn?: boolean }

export interface AmadeusCollabQuota {
  collab: number
  publish: number
}

/** 云同步状态(镜像 electron/amadeus/sync/engine.ts 的 SyncStatus;side 由 IPC get 附带)。 */
/** 先放着的一个文件。path = 服务端路径(处理时用);local = 本机库内相对路径(显示用)。
 *  两边的 seq / hash / 时间是发现时的样子,只给人看、给「都留较新的」参考,处理时会重新读两边。 */
export interface AmadeusHeldFile {
  path: string
  local: string
  localHash: string
  localSize: number
  /** 本机文件修改时间(epoch ms;-1 = 不知道)。 */
  localMtimeMs: number
  remoteSeq: number
  remoteHash: string | null
  /** 云端更新时间(ISO;null = 不知道)。 */
  remoteUpdatedAt: string | null
  since: number
}
export type AmadeusHeldChoice = 'local' | 'cloud' | 'both' | 'newer'

export interface AmadeusSyncStatus {
  enabled: boolean
  state: 'disabled' | 'starting' | 'idle' | 'syncing' | 'offline' | 'auth-required' | 'error'
  lastSyncAt: number | null
  pending: number
  conflicts: number
  skipped: Array<{ path: string; reason: string }>
  error: string | null
  /** 被删除保护拦下、等确认的删除条数(旧 preload 无此字段 → undefined 按 0 处理)。 */
  pendingDeletions?: number
  /** 两边都有、内容不同、又没有同步记录 → 先放着等用户选的文件(Forsion Extend 0.10.13+;旧的没有 = 当空)。
   *  这些文件同时以 reason 'HELD' 列在 skipped 里(给不认 held 的旧界面看),新界面显示时要把它们滤掉。 */
  held?: AmadeusHeldFile[]
  /** 与我共享的库的引擎发的状态带这个(不带 binding,和镜像一起画);处理它的待定文件时原样带回 resolveHeld。 */
  shareKey?: string
  /** 服务端下发的二进制单文件上限(字节,随会员档位);null / 缺 = 还没拉到(或旧引擎)。 */
  maxFileBytes?: number | null
  /** 仅 get() 响应携带:当前活动 vault 在哪一侧。 */
  side?: 'local' | 'cloud'
  /** 按条目同步绑定的状态事件携带:该绑定的本地 vault 根(区分多引擎,防互相覆盖)。 */
  binding?: string
  /** 服务器限速,等到这个时刻(ms);限速不算出错(Forsion Extend 0.10.13+)。 */
  rateLimitedUntil?: number | null
  /** 这个引擎自己的待确认删除数(pendingDeletions 是全引擎合计;智库同步统一方案第 1 步起的 Extend 才有)。 */
  ownPendingDeletions?: number
  /** 这一轮的进度 / 上一轮做了什么 / 按类归好的失败(同上,旧的没有)。 */
  round?: import('../../shared/vaultSync').SyncProgress | null
  lastRound?: { startedAt: number; finishedAt: number; completed: boolean; counts: Record<string, number>; failedCount: number } | null
  failures?: import('../../shared/vaultSync').SyncFailure[]
}

/** 市场卡片(浏览列表)。 */
export interface UnitMarketRelease {
  action?: 'install' | 'update' | 'disable' | 'enable' | 'rollback'
  item: string
  plugin: string
  version: string
  previous: string | null
  releaseId: string
}
export interface MarketCard {
  /** Optional public listing metadata. Older servers and external sources omit it. */
  storefront?: { topic?: string; rank?: number; zh?: string; en?: string }
  description?: string
  minAppVersion?: string | null
  maxAppVersion?: string | null
  platforms?: string[]
  id: string
  type: 'skill' | 'agent' | 'plugin' | 'space' | 'theme' | 'amadeus-plugin' | 'automation'
  source: 'github' | 'zip' | 'npm'
  name: string
  summary: string
  author: string
  installSlug: string
  downloads: number
  /** 卡片图标的绝对 URL（主进程已拼上 cloudUrl）。缺省/加载失败 → 回落类型字形。 */
  iconUrl?: string | null
  latestTag?: string | null
  /** 可比较的最新版本(github=release tag,zip=manifest/手填 version);null=不参与「可更新」判断。 */
  latestVersion?: string | null
  /** 投稿标签。旧服务端未返回时按空数组处理。保留标签 `desktop-only` = 这个包只能在电脑上用
   *  (services/marketService 的 `isDesktopOnlyItem`):卡片上画成「仅桌面」标记而不是普通标签,Android App 上不给装。 */
  tags?: string[]
  /** 用于商店「最近上架」和详情元信息；兼容旧服务端，均可缺省。 */
  createdAt?: string | null
  updatedAt?: string | null
  /** 来自商店来源(第三方目录 / 内置的 skills.sh)的条目:哪个来源。Forsion 商店的条目没有这一项。
   *  ⚠️ 判「是不是来源条目」用 isSourceCardId(id),别看 origin 真不真:对话卡片里 Forsion 条目也可能带 origin(kind: 'forsion')。 */
  origin?: { sourceId: string; sourceTitle: string }
  /** Forsion 商店条目的发布方(服务端后台标的;没有 = 开发者)。 */
  publisher?: 'official' | 'developer' | null
  /** 内置来源 skills.sh 的收录信息(审计、许可、需要什么、前置…),只有它有。 */
  collected?: import('../../shared/storeSources').CollectedInfo
  /** 来源包锁定的提交(GitHub / Forsion Git)。 */
  commit?: string
  /** 收录技能要一起装的前置(同一来源里的条目)。 */
  prereqs?: import('../../shared/storeSources').StorePrereq[]
  /** 包的 manifest `network`(ctx.net 能访问的域名,2026-11-16+)—— 目录给了才有;装好之后以本机 manifest 为准。 */
  network?: string[] | null
  /** 包的 manifest `capabilities`(服务端审核时从包里读的,2026-11-16+);客户端只认白名单里的。 */
  capabilities?: string[] | null
  /** 过了第二级内部接口(internals-raw)审核的那一版;没过或没声明为 null。官方商店安装时客户端按它再核一次。 */
  rawApprovedVersion?: string | null
  /** Whether the package now being served was reviewed by Forsion. Missing (older servers) = shown as reviewed. */
  reviewed?: boolean
  /** Whether the package being served has runnable code. Missing = decided by the item's type. */
  hasCode?: boolean
  /** 「自动化」条目要的插件(列表卡片就带,第 3 步):没装的在列表行上写「需要 某插件」。 */
  requiresPlugins?: Array<{ id: string; name?: { zh?: string; en?: string } }>
}

/** market:installProgress:resolve=向服务端要下载地址;download=在试第 attempt/attempts 个地址、已收 received 字节
 *  (total 常为 null:codeload / 代理站多不给长度);install=解压落盘。 */
export interface MarketInstallProgress {
  id: string
  phase: 'resolve' | 'download' | 'install'
  attempt?: number
  attempts?: number
  host?: string
  received?: number
  total?: number | null
}

/** 市场详情(含 README 正文)。 */
export interface MarketDetail extends MarketCard {
  readme: string
  /** 收录技能的适配说明(只为 Claude Code / Codex 写的那些);null = 没有或读不到。 */
  adapt?: import('../../shared/storeSources').AdaptView | null
  githubRepoUrl?: string | null
  npmPackage?: string | null
  /** 「自动化」条目的包内事实(服务端从 automation.json 读的,第 3 步);别的种类没有。 */
  automation?: MarketAutomationFacts | null
  /** 插件条目包里 automations/ 的模板摘要(没有就不给)。 */
  includesAutomations?: MarketIncludedAutomation[]
}

/** 商店自动化条目的模板(automation.json 原样)和服务端算好的事实。template 交给本机引擎开草稿,界面只读这里的摘要。 */
export interface MarketAutomationFacts {
  template: Record<string, unknown>
  rev: string
  does: string[]
  needsReview: boolean
  params: Array<{ key: string; type?: string; name?: { zh?: string; en?: string }; default?: string | number }>
  requiresPlugins: Array<{ id: string; name?: { zh?: string; en?: string } }>
  /** 触发类型(cond_type,如 daily_at)。 */
  trigger: string
  /** 服务端用同一份校验结构生成的审核摘要(新服务端才有):什么时候跑、每一步(原样,参数位不代入)。有就以它为准画流程。 */
  when?: { type: string; time?: string; timeZone?: string; interval?: string; path?: string; event?: string; columns?: string[]; match?: string; n?: number | string; params?: Record<string, string | number> }
  steps?: Array<Record<string, unknown>>
}
export interface MarketIncludedAutomation {
  key: string
  name?: { zh?: string; en?: string }
  description?: { zh?: string; en?: string }
  needsReview?: boolean
  valid?: boolean
  reason?: string
}
