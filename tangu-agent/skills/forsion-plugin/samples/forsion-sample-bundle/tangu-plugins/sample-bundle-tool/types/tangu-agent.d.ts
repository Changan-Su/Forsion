/**
 * Tangu 插件公开 API 正典(apiVersion 1)。这是「稳定公共子集」,不是核心全量类型——
 * 面越小,兼容承诺越小;插件需要新能力时按需扩这里并升 apiVersion。
 *
 * 单源规则:只编辑本文件,然后 `npm run sync:plugin-api` 同步到 plugins/<dir>/types/(逐字节拷贝);
 * 与核心真类型的兼容由 src/plugins/apiContract.ts 双向断言,随 `npm run typecheck` 跑,漂移即编译错误。
 * 插件侧用法:tsconfig `paths` 把裸标识符 @forsion/tangu-agent 映射到本文件拷贝,一律 `import type`
 * (verbatimModuleSyntax 把值导入变成编译错误);运行时能力全经 activate(ctx) 按引用传入的 ctx.sdk。
 */

/** core/types 的 Tool 最小投影(function 工具)。 */
export interface Tool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** 设置/数据作用域:全局 或 按 agent。 */
export type Scope = 'global' | { agentSlug: string };

/** 能力门禁(只投影工具门禁读到的 capabilities)。 */
export interface AppProfile {
  capabilities: { hostExec: boolean; groupChat: boolean; memory: boolean; log: boolean };
}

/** ToolContext.presentDesk 的参数:最多两格,size 是形态(card 收回卡片 / half / wide 展开侧板;不带 = 保持现状)。 */
export interface DeskPresentSpec {
  views: Array<
    | { type: 'file'; path: string; name?: string }
    | { type: 'view'; view: string; params?: Record<string, unknown>; name?: string }
  >;
  size?: 'card' | 'half' | 'wide';
  note?: string;
}

export interface ComputerUseOutcomeReceipt {
  version: 1;
  outcome: 'not_sent' | 'sent_unverified' | 'confirmed' | 'partial' | 'unknown';
  reason?: 'focus_changed' | 'stale_state' | 'policy' | 'helper_unavailable' | 'unsafe_text' | 'cancelled';
}

export interface ToolContext {
  /** Optional outcome self-report scoped to the registered Computer Use act_ui call. */
  reportComputerUseOutcome?: (receipt: ComputerUseOutcomeReceipt) => void;
  userId: string;
  sessionId: string;
  appId: string;
  signal?: AbortSignal;
  execMode?: 'sandbox' | 'host';
  cwd?: string;
  agentSlug?: string;
  /** 工具产出图片的回流闸(view_image / computer-use observe 用):把图片 data URL 交回 loop,
   *  loop 在本轮工具执行完后物化成一条 user 图像消息追加到对话尾部,让模型"看见"图片。
   *  缺省(未装配此闸)时工具应优雅降级,不要假定一定可用。 */
  collectImage?: (img: { url: string; name?: string }) => void;
  displayFile?: (item: { name: string; mime?: string; path?: string; dataUrl?: string }) => void;
  /** 本次 run 的 id(一条用户消息引起的那一整轮)。拿来做「每轮只做一次」;缺省时按 sessionId 兜底。 */
  /** Host-issued scope for this user turn. An incoming steer invalidates the previous scope. */
  userTurnId?: string;
  /** Revoked immediately on incoming user input, including during a running tool call. */
  userTurnSignal?: AbortSignal;
  /** Set on this call only after its mandatory interactive approval in the same turn. */
  userConfirmedCall?: boolean;
  runId?: string;
  /** Agent Desk 演出闸(同 desk_present 工具):把文件或已注册的视图(插件视图写 `plugin:<插件 id>:<视图 id>`)
   *  摆到聊天右侧的 Agent Desk。不落库、不回灌上下文;每个 run 有次数上限;用户关掉 Desk 后到下一条用户消息前不再弹。
   *  view 不带 name 时宿主用注册时的视图标题。缺省(TUI / 云端等没有 Desk 的环境)时工具应优雅降级。 */
  presentDesk?: (spec: DeskPresentSpec) => void;
  /** 发起端(手机)自报的客户端能力,如 'phone.intents'(run 内冻结)。契约 tangu-agent/docs/phone-control.md §2。 */
  clientCapabilities?: readonly string[];
  /** 让发起端原生层执行一个动作:发 `client_cmd` → 原生 claim → 执行 → 回执。闭包已绑定本 run,只在
   *  clientCapabilities 非空时存在(缺省时工具应优雅降级),且**只给声明了 `clientCapability` 的工具**:
   *  没声明的工具(以及任何工具的 isEnabledFor)拿到 undefined;声明了的只能发自己能力的 ns
   *  ('phone.intents' → 'phone'),别的 ns 立即 {ok:false, code:'undeclared'}、什么都不发。
   *  `opts.signal` 传 ctx.signal;run 级中止总会一并监听。
   *  ⚠️ 若工具声明了 capabilities.defaultTimeoutMs,它必须 ≥ claimMs + execMs —— 否则工具先被判超时,
   *  手机那边却可能在稍后照样执行。 */
  requestClientAction?: (req: ClientActionRequest, opts?: ClientActionOptions) => Promise<ClientActionResult>;
}

/** 客户端动作。ns 必须命中本 run 已声明的 `<ns>.*` 能力(否则立即 {ok:false, code:'undeclared'});op 由原生 verb 表解释。 */
export interface ClientActionRequest {
  ns: string;
  op: string;
  args?: Record<string, unknown>;
}

/** claimMs:等原生 claim(缺省 15s,钳 3–30s);execMs:claim 之后等结果(缺省 20s,钳 5–120s)。 */
export interface ClientActionOptions {
  claimMs?: number;
  execMs?: number;
  signal?: AbortSignal;
}

/** 原生回执(已消毒)或引擎自产的失败。code 恒匹配 /^[a-z_]{1,32}$/:原生码见契约 §3.4,
 *  引擎自产 undeclared / not_picked_up(没接,什么都没发生)/ no_report(接了没回,可能发生了)/
 *  aborted(没接就被中止,什么都没发生)/ aborted_claimed(接了之后被中止,可能发生了)。 */
export interface ClientActionResult {
  ok: boolean;
  code?: string;
  error?: string;
  text?: string;
  image?: string;
  app?: string;
  handoff?: boolean;
  verified?: boolean;
}

export interface ToolCapabilities {
  sideEffect?: 'none' | 'read' | 'network' | 'browser' | 'write' | 'system' | 'unknown';
  parallel?: boolean;
  concurrencyKey?: string;
  defaultTimeoutMs?: number;
  /** 声明本工具的审批档:'edit' = 与 write_file 同档(只在「询问我批准」下需用户批准,
   *  「替我批准」与完全通行直接做)。给只改插件自己那份数据、参数里不带路径的写工具用;旧引擎不认得,当缺省(不问)处理,
   *  先判 ctx.toolCapabilities?.approvalEdit,不认就声明 'command'。
   *  'command' = 与 run_bash 同档(readonly/auto-edit 下需用户批准)。
   *  缺省=只读语义,不触发审批。核心据此把插件工具并入审批,无需硬编码工具名。
   *  'always' = 每次都问用户本人:任何档位(含完全通行)、任何执行形态都弹审批,不进「总允许」,
   *  用户写的 allow 规则与 PermissionRequest hook 的 allow 也不放行;自动化 / Muse / 远程会话里直接拒。
   *  给花掉用户资产、对外发出内容这类「每次都该本人点头」的动作用;读写要拆成两个工具名。 */
  approval?: 'edit' | 'command' | 'always';
  /** 正向声明:允许作为自动化 tool_call 动作(不经 LLM、参数在规则里冻结、full-auto 直执行)。
   *  缺省 false——不声明就不进桌面自动化构建器的动作目录。只给参数可完整预填、
   *  无会话交互依赖、副作用可控的工具声明。 */
  automationSafe?: boolean;
  /** Explicitly expose this plugin tool through Desktop MCP. Writes require native approval. */
  externalMcp?: boolean;
  /** 审批卡文案(同步,收到本次调用的参数)。**只对官方签名捆绑包里的插件生效**,第三方插件写了也被忽略(卡上照旧是整份参数)。
   *  抛错或返回非字符串 → 退回整份参数。 */
  approvalPreview?: (args: any) => string;
  /** Pre-approval check (sync, receives this call's args). **Only honored for plugins in an official signed bundle**;
   *  ignored for third-party plugins. Return a non-empty string to skip the approval card and send that string back
   *  to the model as the error result (e.g. "nothing to submit"); throwing or returning a non-string → the card shows as usual. */
  preflight?: (args: any) => string | null | undefined;
  /** Per-call "a person must confirm this" (sync, receives this call's parsed args and a read-only call context).
   *  Called only in runs your plugin started with `preauthorizeOwnTools: true` (accepted by the engine), and only for
   *  your own implementation of the tool. Everywhere else it is not called and the tool follows the person's approval
   *  setting. Declaring it is also what makes the tool eligible for task pre-authorization.
   *  Non-empty string = must ask (the string is the reason shown on the card); null / undefined / '' = no.
   *  Throwing, returning anything else, or unparseable args = must ask. Beats standard task pre-authorization, session "always allow",
   *  custom / hook allow rules and full-auto; unattended / remote runs reject the call; "always allow" on it counts once.
   *  In the run's main loop the card can be approved only through your plugin (`runs.answerApproval` with a native
   *  gesture); the host card offers reject only, whether or not consent is on record. Sub-agent calls in that run are
   *  still checked, but their cards are ordinary host cards your plugin cannot answer.
   *  Exception: in a run started with `preauthorizeOwnTools: 'all'` whose user gave all-level consent, a must-ask answer
   *  in the main loop is skipped (the call runs without a card). It is still called there.
   *  The approved call runs with `ctx.userConfirmedCall === true`, so re-check the target before acting. Older engines ignore it.
   *  Checks written as `(args) => …` keep working; engines before the second argument pass none. */
  confirmRequired?: (args: any, call: ConfirmCallContext) => string | null | undefined;
}

/** Second argument of `capabilities.confirmRequired` (frozen snapshot, taken when the call is checked). */
export interface ConfirmCallContext {
  /** The run this call belongs to. */
  readonly runId: string;
  /** The conversation (session) of that run; '' when unknown. */
  readonly sessionId: string;
  /** True only when pre-authorization actually covers this call right now: the run's main loop (false for sub-agent
   *  calls), same session and user, host execution, attended, not remote, your own `approval: 'command'` tool, and
   *  the person's consent is on record. The same test the engine uses to skip the per-call card. */
  readonly preauthorized: boolean;
}

export interface ToolDef {
  name: string;
  definition: Tool;
  execute: (args: Record<string, any>, ctx: ToolContext) => Promise<string> | string;
  mode?: 'sandbox' | 'host' | 'both';
  capabilities?: ToolCapabilities;
  isEnabledFor?(profile: AppProfile, ctx: ToolContext): boolean;
  /** 按需装载:true = 定义默认不进工具面,系统提示「Additional Tools」目录里只留一行,模型经 load_tools 解锁。 */
  deferred?: boolean;
  /** 同组连坐解锁:解锁组内任一即整组解锁。 */
  deferGroup?: string;
  /** 目录行文案(英文一句话,带典型触发意图;缺省取 description 首行截断)。 */
  deferHint?: string;
  /** 客户端能力(如 'phone.intents'):本工具经 ctx.requestClientAction 让发起端原生层执行。声明后由核心中央闸
   *  default-deny(手机端发起 + 本 run 声明了该能力 + 非子代理 / 计划 / 通道 / 讨论),且工具名必须以 `<ns>_` 开头
   *  ('phone.intents' → phone_*),否则永不可见。chat 预设按能力放行,内置与插件等价。 */
  clientCapability?: string;
}

export interface ToolProvider {
  id: string;
  tools(): ToolDef[];
}

export type SettingsScope = 'global' | 'agent';

export type SettingsField =
  | { key: string; type: 'toggle'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: boolean }
  | { key: string; type: 'text' | 'textarea'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: string; placeholder?: string; secret?: boolean }
  | { key: string; type: 'number'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: number; min?: number; max?: number }
  | { key: string; type: 'select'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: string; options: Array<{ value: string; label: string; labelEn?: string }> }
  | { key: string; type: 'image-list'; label: string; labelEn?: string; help?: string; helpEn?: string; itemFields: SettingsField[] };

export interface PluginSettingsSchema { fields: SettingsField[] }

export interface PluginPromptCtx { slug: string; userId: string; execMode: 'host' | 'sandbox' }

export interface PluginMeta {
  id: string;
  name: string;
  nameEn?: string;
  description: string;
  descriptionEn?: string;
  scopes?: SettingsScope[];
  settings?: PluginSettingsSchema;
  defaultEnabled?: boolean;
  source?: 'builtin' | 'folder';
  toolProvider?: ToolProvider;
  promptSection?(ctx: PluginPromptCtx): Promise<string> | string;
}

/** ctx.sdk.pluginStore —— 只列插件常用成员(读写自身设置 + image-list blob)。 */
export interface PluginStore {
  isPluginEnabledSync(id: string): boolean;
  resolveImageListScope(id: string, field: string, agentSlug?: string): Scope;
  getScopeSettings(id: string, scope: Scope): Record<string, any>;
  setScopeSettings(id: string, scope: Scope, patch: Record<string, any>): Promise<Record<string, any>>;
  readPluginFile(id: string, scope: Scope, name: string): Promise<{ buffer: Buffer; mimeType: string } | null>;
  writePluginFile(id: string, scope: Scope, name: string, buf: Buffer): Promise<string>;
  deletePluginFile(id: string, scope: Scope, name: string): Promise<void>;
}

/** Local task sessions owned by the calling engine plugin. requestId makes submission idempotent. */
export interface PluginRunStart {
  userId: string; prompt: string; cwd: string; modelId?: string; thinkingLevel?: string;
  agentSlug?: string; engineId?: string; engineModelId?: string; planMode?: boolean;
  parentSessionId?: string; sessionId?: string; requestId?: string; title?: string;
  readOnly?: boolean;
  /** Tools the task needs: only this plugin's own tools plus `ask_user` (any other name makes `start` throw). On the
   *  native engine, in a run started with `preauthorizeOwnTools: true` (whether or not consent is on record), the ones
   *  that resolve to your plugin's implementation are loaded up front instead of waiting for the model to request them;
   *  other native runs ignore the list as before. This does not restrict the core tools the run may use. */
  toolNames?: string[];
  resumeSessionId?: string;
  /** Request (not a grant): in this run only, this plugin's own tools that declare both `approval: 'command'` and
   *  `confirmRequired` skip per-call approval (approval mode 'auto-edit', main loop only). Ownership and the
   *  declaration are taken from the implementation that actually runs; a same-name tool from the core or another
   *  plugin never qualifies. Takes effect only while the user's consent for this plugin is on record (asked once per
   *  run, on a host card the plugin cannot approve, at the first such call, even one confirmRequired asks for: the
   *  consent card comes first and that call's own confirmation follows; if declined, or saving the consent fails, the
   *  run continues as not consented and is not asked again). Ignored
   *  for read-only and external-engine runs; never stored in the session, so later runs do not inherit it. When the
   *  plugin is disabled, the engine stops its pre-authorized runs. Older engines ignore it (every call follows the
   *  user's approval setting).
   *  `'all'` asks for more: in that run, these tools' `confirmRequired` asks are skipped too (sending, deleting,
   *  payments, passwords). It needs the user's separate all-level consent, asked on its own host card (same timing and
   *  rules as above; it says plainly that such actions will run without asking). Without it the run gets the standard
   *  level (`confirmRequired` still asks); a declined all-level card leaves standard consent in place. Engines before
   *  this change ignore `'all'` (no pre-authorization at all). There is no capability flag: `preauthConsent` existing
   *  does not prove the engine knows levels (older engines had it too); only a `'granted-all'` answer does. */
  preauthorizeOwnTools?: boolean | 'all';
  /** Live control in a voice call: the one-time grant the engine handed your live-control provider (`task.grant`).
   *  The run is created in that call's chat session (its approval cards show there), with the call's words as this
   *  turn's user message; `prompt` becomes an extra instruction for this run. `sessionId` must be omitted or be the
   *  call's session; `agentSlug`, `engineId`, `planMode`, `readOnly`, `resumeSessionId` and `parentSessionId` are refused.
   *  Without `modelId`, Forsion's default model. The session's settings are not changed; the run is never resumed after
   *  an engine restart and is stopped when your plugin is disabled. One run per grant; a request ID already used is refused.
   *  Newer engines only. */
  voiceGrant?: string;
}
/** Voice call live control (newer local engines: `ctx.sdk.voice`). */
export type LiveControlAvailability = 'ready' | 'companion-off' | 'unavailable';
export interface LiveControlSink {
  /** One short progress line in the user's language; never put screen content or approval details in it. Lines that
   *  come too fast are dropped. */
  progress(line: string): void;
  /** The person hung up on your native surface: the call ends. */
  hangUp(): void;
}
export interface LiveControlTask {
  userId: string; callId: string; sessionId: string;
  /** The complete task the call model handed over, in the user's language. */
  task: string;
  /** Pass to `runs.start({ voiceGrant })`. One-time, 60 s, until a run is created; revoked on hang-up / stop / switch-off. */
  grant: string;
  locale?: 'zh' | 'en';
}
export interface LiveControlProvider {
  /** Answered within 2 s, else unavailable. A throw or any other value = unavailable. */
  availability(userId: string): Promise<LiveControlAvailability>;
  /** Stop this call's previous task first (confirmed), then start this one; return the run created with the grant. */
  start(task: LiveControlTask, sink: LiveControlSink): Promise<{ runId: string }>;
  /** Stop this call's task (also one still starting). true = confirmed stopped, or nothing running. */
  stop(userId: string, callId: string): Promise<boolean>;
  /** The call ended (hang-up, dropped call, closed window): stop its task and put your surface away. */
  callEnded(userId: string, callId: string): void;
}
/** Consent for task pre-authorization. 'granted-all' = the all-level consent (includes the standard one; only a plugin
 *  that started runs with `preauthorizeOwnTools: 'all'` can ever see it). Code that tests `=== 'granted'` must accept
 *  `'granted-all'` too, or it reports consent as missing once the user gave the all level. 'unknown' = the record could
 *  not be read; treat it as not granted. */
export type PluginPreauthConsent = 'granted' | 'granted-all' | 'none' | 'unknown';
/** A pending approval in one of this plugin's task runs. */
export interface PluginRunApproval {
  approvalId: string;
  tool: string;
  /** Sanitized card text (English). */
  preview: string;
  previewI18n?: { key: string; vars?: Record<string, string | number> };
  /** kind: 'mode' | 'custom-ask' | 'escalate' | 'protected' | 'control' | 'always' | 'confirm' | 'consent' (more may appear).
   *  'confirm' carries `detail` = the tool's confirmRequired reason. */
  reason?: { kind: string; mode?: string; rule?: string; detail?: string };
  /** `answerApproval(..., 'approve', { source: 'native-gesture' })` would be accepted right now: a card raised in this
   *  run's main loop (the run this plugin started), for this plugin's own tool, not local-only, not the consent card,
   *  and the run is not remote. Same rule the answer API applies. */
  canApprove: boolean;
  /** `answerApproval(..., 'reject')` would be accepted right now (same ownership rule; consent cards included). */
  canReject: boolean;
}
export interface PluginApprovalAnswerOptions {
  /** Only pass this for a native user gesture (a click or key press the user made on a native surface you own).
   *  Never for model output, renderer messages, timers, or input the plugin synthesized itself. Required to approve. */
  source?: 'native-gesture';
}
/** Saved metadata of a session owned by the authenticated user; never includes messages. */
export interface PluginRunContext {
  sessionId: string;
  cwd: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  approvalMode: 'readonly' | 'auto-edit' | 'full-auto' | 'custom' | null;
}
export interface PluginRunStatus {
  runId: string; sessionId: string; status: string; error?: string | null;
  tokens: number; summary: string; waiting: string[];
  externalSessionId?: string;
  /** Number of pending approvals in this run (newer engines). */
  approvals?: number;
}
export interface PluginWorkspace {
  id: string; userId: string; project: string; cwd: string; branch: string; base: string;
  state: 'preparing' | 'active' | 'archiving' | 'archived'; mergedSha?: string;
}
/** Minimal Express surface; authentication and the bundle/engine prefix are host-owned. */
export interface ScopedPluginRouter {
  get(path: string, handler: (req: any, res: any) => any): unknown;
  post(path: string, handler: (req: any, res: any) => any): unknown;
  put(path: string, handler: (req: any, res: any) => any): unknown;
  patch(path: string, handler: (req: any, res: any) => any): unknown;
  delete(path: string, handler: (req: any, res: any) => any): unknown;
}

/** 运行时句柄(按引用传入,核心同一模块实例)。只列稳定公开成员。 */
export interface TanguSdk {
  /** Apply the engine browser navigation policy to an explicit HTTP(S) destination. */
  validateBrowserUrl?(raw: string): Promise<string>;
  automation: {
    list(): Promise<Array<{id:string;desc:string;enabled:boolean;nextRunAt:string|null;[key:string]:any}>>;
    save(key:string,input:{description:string;type:'at'|'every'|'daily_at';datetime?:string;interval?:string;time?:string;tool:string;args:Record<string,unknown>;enabled:boolean}):Promise<{id:string;[key:string]:any}>;
    remove(key:string):Promise<boolean>;
    notify(userId:string,title:string,body:string):Promise<{ok:boolean;error?:string}>;
  };
  workspaces: {
    prepare(input: { id: string; userId: string; cwd: string; baseRef?: string; trust?: boolean }): Promise<PluginWorkspace>;
    inspect(id: string, userId: string): Promise<PluginWorkspace & { sourceHead: string; targetHead: string; targetBranch: string; revision: string; diff: string; truncated: boolean; dirty: boolean; untracked: string[] }>;
    merge(id: string, userId: string, revision: string): Promise<{sha: string; branch: string}>;
    archive(id: string, userId: string): Promise<PluginWorkspace>;
  };
  runs: {
    /** Local only. Use req.user.userId, never a body owner. Missing/foreign sessions throw. */
    context(sessionId: string, userId: string): Promise<PluginRunContext>;
    followupParent(childSessionId: string, userId: string, requestId: string, message: string): Promise<{delivered:boolean}>;
    start(input: PluginRunStart): Promise<{ sessionId: string; runId: string }>;
    sessionRuns(sessionId: string, userId: string): Promise<Array<{runId:string; status:string; createdAt:string}>>;
    usage(sessionId: string, userId: string): Promise<{runs:number;tokens:number|null;completed:number;unreportedRuns:number}>;
    status(runId: string, userId: string): Promise<PluginRunStatus>;
    events(runId: string, userId: string, cursor?: number): Promise<Array<{ seq: number; type: string; payload: any }>>;
    subscribe(runId: string, userId: string, onChange: () => void): Promise<() => void>;
    stop(runId: string, userId: string): Promise<void>;
    /** Pending approvals in one of this plugin's runs, oldest first. Newer engines only: feature-detect; on older engines
     *  fall back to "follow the user's approval setting and ask them to handle it in Forsion". */
    approvals?(runId: string, userId: string): Promise<PluginRunApproval[]>;
    /** Answer an approval in a run this plugin started on this device. Approve needs `{ source: 'native-gesture' }`.
     *  Resolves false when it is no longer pending; throws when this plugin may not answer it that way. Newer engines only. */
    answerApproval?(runId: string, userId: string, approvalId: string, decision: 'approve' | 'reject', opts?: PluginApprovalAnswerOptions): Promise<boolean>;
    /** This user's consent for this plugin's task pre-authorization. Newer engines only. */
    preauthConsent?(userId: string): Promise<PluginPreauthConsent>;
    /** Withdraw this user's consent. Always safe; running tasks ask per call from their next tool call, and an open
     *  consent card for this plugin is closed as declined. `{ level: 'all' }` withdraws only the all-level consent (the
     *  standard one stays; running 'all' tasks drop to the standard level). An older engine ignores the option and
     *  withdraws everything (the strict direction: the user is asked again); only call it with `{ level: 'all' }` once
     *  `preauthConsent` has answered `'granted-all'` on this engine. `persisted: false` = the record on disk could
     *  not be updated (it may come back after an engine restart). Newer engines only. */
    revokePreauthConsent?(userId: string, opts?: { level?: 'all' }): Promise<{ persisted: boolean }>;
  };
  engines: {
    list(): Array<{ id: string; name: string; available: boolean; reason?: string }>;
    /** 2026-11-15+:让常驻进程把一场 Forsion 对话的引擎会话接上(工作台打开它之前)。userId 用 req.user.userId。
     *  老宿主没有这个成员,先判 `typeof ctx.sdk.engines.hold === 'function'`。 */
    hold?(engineId: string, sessionId: string, userId: string): Promise<ResidentHoldResult>;
  };
  /** Voice calls (newer local engines only). One live-control provider per engine (throws when another enabled plugin
   *  has one); removed when your plugin is disabled, or earlier with the returned function. */
  voice?: { provideLiveControl(provider: LiveControlProvider): () => void };
  pluginStore: PluginStore;
  sendWechatMedia(
    userId: string,
    sessionId: string,
    buffer: Buffer,
    opts: { kind: 'image' | 'file'; fileName: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string }>;
  /** 读某通道的设置(插件通道驱动经此读自己的凭据,每次现读)。老宿主没有。 */
  channelSettings?(kind: string): ChannelSettings;
}

/** 通道设置(config.json channels.<kind>)。凭据键 appId / appSecret / botToken 由通道自定含义。 */
export interface ChannelSettings {
  enabled: boolean;
  sessions: boolean;
  approvalMode: 'readonly' | 'auto-edit' | 'full-auto';
  locale?: 'zh' | 'en';
  appId?: string;
  appSecret?: string;
  botToken?: string;
}
/** 入站消息:peerId 由驱动编码(如 `single:<userid>` / `group:<chatid>`),同一聊天恒定。 */
export interface ChannelInbound {
  accountId: string;
  peerId: string;
  text: string;
  messageId?: string;
  /** 图片走多模态:{ name, mimeType, data: base64 }。 */
  attachments?: Array<{ name: string; mimeType: string; data: string }>;
  /** 文件由宿主落盘到通道工作区。 */
  files?: Array<{ name: string; mimeType: string; buffer: Buffer }>;
  /** 钉这个 peer 的会话用哪个 Agent(优先于会话存值与通道默认);写法不合法的忽略。 */
  agentSlug?: string;
}
export interface ChannelSendResult { ok: boolean; error?: string }
/** 结构化审批卡(driver.sendApproval):怎么画、谁能批由驱动决定。 */
export interface ChannelApprovalCard {
  approvalId: string;
  runId: string;
  toolName: string;
  /** 工具参数的 JSON 原串(批准后执行的就是它)。 */
  arguments: string;
  /** 摘要 + 完整改动,与文字卡同一份。 */
  preview: string;
  /** true = 只能在执行设备本机批准:respond('approve') 恒回 false,仍可 reject。 */
  localOnly: boolean;
}
export type ChannelApprovalAction = 'approve' | 'reject';
/** 卡片怎么结束的:approved / rejected = 别处答的(桌面等);cancelled = run 结束 / 被停 / 通道停止。 */
export type ChannelApprovalOutcome = 'approved' | 'rejected' | 'timeout' | 'cancelled' | 'undelivered';
/** 通道驱动 = 传输层。会话绑定、审批、slash、收件箱转发都在宿主管线里。 */
export interface ChannelDriver {
  /** 通道 kind:小写字母开头、`[a-z0-9-]`、2–16 字符,不得与内置 wechat / telegram / qq 撞。 */
  readonly kind: string;
  /** 起连接(幂等)。入站一律交 onMessage;它恒立即回 '',回复都经 send 推送。凭据不齐就直接返回。 */
  start(onMessage: (msg: ChannelInbound) => Promise<string>): Promise<void>;
  /** 停连接;宿主换凭据会 stop → start。 */
  stop(): void;
  status(): Array<{ accountId: string; running: boolean; label?: string }>;
  send(accountId: string, peerId: string, text: string): Promise<ChannelSendResult>;
  sendMedia?(accountId: string, peerId: string, buffer: Buffer, opts: { kind: 'image' | 'file'; fileName: string }, signal?: AbortSignal): Promise<ChannelSendResult>;
  setTyping?(accountId: string, peerId: string, on: boolean): Promise<void>;
  /**
   * 有它就不发文字审批卡:卡片交给驱动,respond 兑现(true = 生效;false = 卡已结束,或此刻批不了:还没送达 / 只能本机批 / 已锁定远程)。
   * 沿用文字卡那条每 peer 一张的队列与 10 分钟超时(从显示起算);该 peer 的文字消息不再作用于它。回 ok:false 或抛错 = 没送达,按拒绝兑现。
   */
  sendApproval?(accountId: string, peerId: string, card: ChannelApprovalCard, respond: (action: ChannelApprovalAction) => boolean): Promise<ChannelSendResult>;
  /** 交出去的卡结束了(respond 回 true 的那次除外),驱动据此收卡。有它时宿主不再发超时之类的文字提示。 */
  settleApproval?(accountId: string, peerId: string, approvalId: string, outcome: ChannelApprovalOutcome): void | Promise<void>;
  /** 设置页「连接」:校验凭据(失败抛错,文案给用户看),返回绑定用账号 id 与显示名。 */
  verify(): Promise<{ accountId: string; label: string }>;
}
export interface ChannelText { zh: string; en: string }
export interface PluginChannelSpec {
  driver: ChannelDriver;
  /**
   * 一个账号服务多个 peer:每个 peer 一条绑定 + 一个会话 + 一个工作目录。缺省 = 第一个发消息的 peer 认领,其余拒绝。
   * 准入归驱动:它交上来的 peer 都会开会话。这些 peer 不是通道主人:只有 /stop 算命令,收件箱不转发。peerId ≤ 128 字符。
   * 老引擎静默忽略这个键,先判 ctx.channelCapabilities?.multiPeer。
   */
  multiPeer?: boolean;
  /** 设置卡与侧栏文件夹的显示名。 */
  name: ChannelText;
  /** 凭据下方的一句提示(去哪儿拿凭据)。 */
  hint?: ChannelText;
  /** 设置卡要填的凭据,键复用 appId / appSecret / botToken;secret 的不回显。全部填齐才启动。 */
  fields: Array<{ key: 'appId' | 'appSecret' | 'botToken'; label: ChannelText; secret?: boolean }>;
}

/** 插件注册的 CLI 子命令(`tangu <name> ...`)。 */
export interface PluginCommand {
  name: string;
  summary: string;
  /** 命令名之后的 argv;返回退出码(或 void=保持进程存活,由其打开的句柄决定)。 */
  run(argv: string[]): Promise<number | void>;
}

/** One read-only skill currently enabled at the external source. */
export interface PluginSkillEntry {
  /** Provider-local kebab-case slug, 1–64 characters. The host assigns the full id. */
  id: string;
  name: string;
  description: string;
  /** Markdown instructions without YAML frontmatter. */
  content: string;
  /** Optional absolute directory for relative resources; does not grant file access. */
  dir?: string;
}
export interface PluginSkillListContext {
  cwd?: string;
  /** Always supplied by this host; aborted after 5 seconds or on provider revocation. */
  signal?: AbortSignal;
}
export interface PluginSkillProvider {
  /** Provider-local kebab-case slug, 1–64 characters. */
  id: string;
  /** Re-read current source state. Return only enabled skills; no persistent copy is made. */
  list(context: PluginSkillListContext): Promise<readonly PluginSkillEntry[]>;
}

export type PluginModelThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface PluginModel {
  /** Source-local ID (1–240 characters); the host percent-encodes and namespaces it. */
  id: string;
  name: string;
  contextWindow?: number;
  /** Default false. Declare true only when the source accepts image parts. */
  supportsVision?: boolean;
  thinkingLevels?: PluginModelThinkingLevel[];
}
export interface PluginModelReadContext { signal: AbortSignal }
/** Host-bound local adapter isolation. Never send these identities upstream. */
export interface PluginModelCallContext {
  readonly sessionId: string;
  readonly userId: string;
  readonly cwd: string | null;
}
export interface PluginModelToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface PluginModelMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | any[] | null;
  tool_calls?: PluginModelToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
}
export interface PluginModelRequest {
  /** The source-local model ID, not its namespaced host ID. */
  modelId: string;
  messages: PluginModelMessage[];
  tools?: Tool[];
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: PluginModelThinkingLevel;
  cacheKey?: string;
  /** Absent outside a bound native run. Never inferred from cacheKey or payload fields. */
  readonly context?: PluginModelCallContext;
  signal: AbortSignal;
  onToken?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolCallDelta?: (info: { id: string; name: string; argsLen: number; args: string; argsDelta: string }) => void;
  onResponseStart?: () => void;
}
export interface PluginModelResult {
  content: string;
  reasoning: string;
  toolCalls: PluginModelToolCall[];
  usage: { prompt_tokens: number; completion_tokens: number; cached_tokens?: number; cache_write_tokens?: number; reasoning_tokens?: number };
  finishReason?: string;
}
export interface PluginModelProvider {
  /** Provider-local kebab-case slug, 1–64 characters. */
  id: string;
  listModels(context: PluginModelReadContext): Promise<readonly PluginModel[]>;
  resolveModel(modelId: string, context: PluginModelReadContext): Promise<PluginModel | null>;
  /** Exactly one inference; return tool calls to the host without executing them. */
  stream(input: PluginModelRequest): Promise<PluginModelResult>;
}

/** Shared, browser-safe opt-in contract. No access to plugin storage is implied. */
export type AgentSettingValue = string | number | boolean | null;
export interface AgentSettingField {
  key: string;
  type: 'string' | 'number' | 'boolean' | 'secret';
  description: string;
  scope?: 'device' | 'account' | 'workspace';
}
export interface AgentSettingsReadContext {
  userId?: string;
  workspaceId?: string;
  signal?: AbortSignal;
  keys: readonly string[];
}
export interface AgentSettingsContribution {
  fields: readonly AgentSettingField[];
  /** Return current effective values for declared keys only. A secret MUST return a boolean configured flag. */
  read(context: AgentSettingsReadContext): Record<string, AgentSettingValue> | Promise<Record<string, AgentSettingValue>>;
}

/** ctx.sdk.engines.hold 的结果。 */
export type ResidentHoldResult =
  | { ok: true; engineSessionId: string; state: 'open' | 'resumed' }
  | { ok: false; status: number; detail: string; code?: 'no_engine_session' | 'not_running' | 'busy' | 'gone' | 'failed' };

/** ctx.registerResidentEngine 的连接:进程的 stdin、只剩 JSON 行的 stdout(不是 JSON 的行插件自己滤掉)、进程没了就 resolve。
 *  引擎可以在 stdout 上发 ACP 扩展通知 `_forsion/notice`,给 Forsion 正在这场会话上跑的那一轮一条提示(进审批托盘,这一轮结束就清掉;
 *  没有 Forsion 的轮在等这一场就不上屏):`{ sessionId, id, text: { zh, en }, action?: { id, label: { zh, en } } }` 显示,
 *  `{ sessionId, id, clear: true }` 撤掉。`action.id` 只认插件用 ctx.registerEngineHarness 给这个引擎登记的对话菜单项
 *  (sessionActions,按钮就是跑它);认不到(网页 / 手机、插件停用)只显示那句话。DSH 融合插件用它报「DSH 在工作台里等你批准」。 */
export interface ResidentConnection {
  /** 这个进程这一次启动的标识;变了 = 重启过。 */
  id: string;
  input: import('node:stream').Writable;
  output: import('node:stream').Readable;
  closed: Promise<void>;
}
/** 宿主关掉重接(reopened)/ 替工作台接上(held)一场会话时告诉插件。 */
export interface ResidentSessionEvent { type: 'reopened' | 'held'; engineSessionId: string; sessionId?: string }
export interface ResidentEngineHost {
  /** 引擎清单里的 id,如 'dsh'。 */
  engineId: string;
  /** 回在跑的那个进程;只在进程确实没在跑时回 null(这一轮照旧每轮起一个进程)。 */
  connect(signal?: AbortSignal): Promise<ResidentConnection | null>;
  onSession?(event: ResidentSessionEvent): void;
}

export interface TanguPluginContext {
  /** Explicit read-only fields; secret read values must be boolean configured flags. */
  registerAgentSettings(contribution: AgentSettingsContribution): void;
  registerPlugin(meta: PluginMeta): void;
  registerToolProvider(p: ToolProvider): void;
  /** Live read-only source; IDs are local:plugin/<engineId>/<providerId>/<entryId>.
   * Automatically revoked on disable, unload, failed activation or replacement. */
  registerSkillProvider(provider: PluginSkillProvider): void;
  /** Local single-inference source. Full IDs: plugin:<engineId>/<providerId>/<encodedModelId>.
   * Automatically revoked, including in-flight requests, when this activation is disposed. */
  registerModelProvider(provider: PluginModelProvider): void;
  /**
   * 2026-11-15+,本机引擎:替一个外部引擎提供一个已经在跑的进程,这个引擎的普通对话改连它、不再每轮起一个(DSH 融合插件)。
   * 老宿主没有:`ctx.registerResidentEngine?.(…)`。停用时撤销。
   */
  registerResidentEngine?(host: ResidentEngineHost): void;
  /** 注册 `tangu <name>` 子命令(如 computer-use 的 doctor/setup)。 */
  registerCommand(cmd: PluginCommand): void;
  registerScopedRoutes(mount: (router: ScopedPluginRouter) => void): void;
  /**
   * 贡献一个 IM 通道(企业微信等):宿主给它整条通道管线(连接即新会话、审批、slash、收件箱转发、侧栏工作区)
   * 和「设置 → 通道」里的一张卡(按 fields 画凭据)。停用插件时宿主完全停止该通道,绑定保留。仅本机引擎生效。
   * 老宿主没有:`if (!ctx.registerChannel) return ctx.log('host too old')`。kind 非法或撞名会抛错(激活作废)。
   */
  registerChannel?(spec: PluginChannelSpec): void;
  /** 本引擎的通道管线认哪些字段;老引擎没有这个键。 */
  channelCapabilities?: { multiPeer: true; agentPin: true; sendApproval: true };
  /** 本引擎的工具声明认哪些档;老引擎没有这个键。approvalEdit = 认 capabilities.approval:'edit',
   *  老引擎把 'edit' 当缺省(从不问),要守住「询问我批准」就 `ctx.toolCapabilities?.approvalEdit ? 'edit' : 'command'`。 */
  toolCapabilities?: { approvalEdit: true };
  sdk: TanguSdk;
  log(msg: string): void;
  /**
   * `dataDir`: `<TANGU_HOME>/plugin-data/<this engine plugin's id>/`, host-owned, never inside the vault.
   * `bundleDataDir` (2026-11-26+, only for an engine plugin shipped inside a Forsion plugin bundle): the bundle's
   * plugin data folder `<TANGU_HOME>/plugin-data/<bundle plugin id>/` — the same folder the desktop half sees as
   * `ctx.storage` (bundle plugin id = the `market-<uuid>` folder for store installs, the bundle manifest id otherwise).
   * Use it to share files between the two halves. Equal to `dataDir` when the ids match.
   */
  paths: { pluginDir: string; dataDir: string; bundleDataDir?: string };
  /**
   * 以用户的 Forsion 账号请求云端。**只有官方签名捆绑包里的插件有**,第三方插件恒为 undefined。
   * 路径白名单:`GET /api/market/mine`、`POST /api/market/mine/<id>/update`(可带 `?dryRun=1`)、`POST /api/market/submit`(首次上架,可带 `?dryRun=1`);其余 → `{ status: 403, error: 'path_not_allowed' }`。
   * `multipart` 只给 `POST /api/market/submit`:与 `body` 互斥,总量上限 50 MB;`file.data` 为原始字节。
   * 没有云端 → `{ status: 0, error: 'no_cloud' }`。令牌由宿主带、插件拿不到;永不抛。
   */
  cloud?: {
    request(req: {
      path: string; method?: 'GET' | 'POST'; body?: unknown;
      multipart?: { fields: Record<string, string>; file?: { field: string; name: string; data: Uint8Array; type?: string } };
      timeoutMs?: number; signal?: AbortSignal;
    }): Promise<{ status: number; json?: any; error?: string }>;
  };
  /** 发用户活动事件(宿主强制加 `plugin:<id>:` 前缀)——自动化 event_seen 可盯;云端 worker no-op。 */
  activity: { append(event: string, detail?: Record<string, unknown>): void };
}

/**
 * 生命周期:启动时每个插件都 activate 一次,未启用 / 前置没齐的随即 deactivate 休眠(仍列在设置页)。
 * 停用、卸载、原地升级、前置消失时宿主调 `deactivate()`(限时 5s),再撤掉本次激活注册的一切(工具、命令、路由;meta 留着休眠)。
 * 再启用会在**同一个模块对象**上再调一次 `activate(ctx)`:别依赖模块级「只做一次」的状态,activate 里起的定时器 /
 * 子进程 / 监听都要在 deactivate 里收掉。activate 抛错则本次激活作废(回滚 + 调一次 deactivate 收尾),插件休眠不自动重试。
 */
export interface TanguPlugin {
  manifest?: {
    id: string; name: string; version: string; apiVersion: number; entry: string; commands?: string[]; description?: string;
    /** 前置插件:`"id"` 或 `{ id, minVersion? }`。前置已启用且在跑(版本 ≥ minVersion)时本插件才激活;否则休眠,就位后自动激活。 */
    requiresPlugins?: Array<string | { id: string; minVersion?: string }>;
  };
  activate(ctx: TanguPluginContext): void | Promise<void>;
  /** 停用 / 卸载 / 原地升级时调用(限时 5s):停掉 activate 里起的后台工作。启动期那次早于引擎装配完成,只做自身收尾。 */
  deactivate?(): void | Promise<void>;
}
