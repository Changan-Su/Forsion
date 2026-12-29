/**
 * 工具系统共享类型(从 registry.ts 抽出,供 toolRegistry/builtin providers/hostExec 共用,
 * 避免值模块间的循环依赖——本文件零运行时依赖)。
 */
import type { ComposerMake } from '../contracts/composerMake.js';
import type { DbCardParams, TableChange, TableDesign, TableSetupChange } from '../contracts/tableChange.js';
import type { WidgetCardLink } from '../contracts/widgetLink.js';
import type { Tool } from '../core/types.js';
import type { LoadedCustomTool } from './customTools.js';
import type { LoadedMcpTool } from '../mcp/toolBridge.js';
import type { AppProfile } from '../seams/appProfile.js';
import type { Preset } from '../core/presetTable.js';
import type { WebSource } from '../contracts/clientTypes.js';

export interface ToolContext {
  timeZone?: string;
  /** Internal read-only PTC bridge; policy checks remain in the agent loop. */
  supportsReadOnlyCode?: boolean;
  canReadToolOutput?: boolean;
  runReadOnlyTool?: (name: string, args: Record<string, unknown>, signal: AbortSignal, parentCallId: string) => Promise<string>;
  toolCallId?: string;
  /** 审批闸认定的网站(ApprovalDecision.expectSite;主循环与子代理执行时按这一次的决定显式给,不从父上下文继承)。
   *  浏览器工具动手前现读标签的网站,对不上就不动手(按网站放行,12-07)。 */
  expectSite?: string;
  /** Nested reads return raw text to the isolated reducer, not directly to the model. */
  ptcRead?: boolean;
  userId: string;
  sessionId: string;
  appId: string;
  /** Host-issued scope for this user turn. An incoming steer invalidates the previous scope. */
  userTurnId?: string;
  /** User input revokes this signal except for the tool taking the input through its open reader. */
  userTurnSignal?: AbortSignal;
  /** Set on this call only after its mandatory interactive approval in the same turn. */
  userConfirmedCall?: boolean;
  /** With userConfirmedCall, for a call that changes a table: what the approval card showed. */
  approvedChange?: import('../services/tableChanges.js').ApprovedChange;
  runId?: string;
  /** 客户端面标识(input.client,经 routes/runs 白名单:desktop|web|mobile|cli|tui/版本)。
   *  GUI 门禁工具(sketch)据此判定;TUI/通道/自动化/子代理 run 无 tag → 缺省即不可见(default-deny)。 */
  client?: string;
  /** Set by the run ingress after checking the actual socket and remote provenance. */
  localDesktopBrowser?: true;
  /** Stop and tool deadlines cancel this signal. Cleanup may outlive the caller. */
  signal?: AbortSignal;
  /** 前台 run_bash 跑着时用户插话,或到了时限还没跑完 → 命令移交进后台进程表、工具立刻返回。
   *  只有主循环、本机交互 run 的那次调用带它(agentLoop runApprovedCall 装配);子代理 / PTC / 远程 / 通道 / 无人值守一律没有。 */
  steerHandoff?: {
    /** 这条 run 此刻还许不许移交(中途被远端插话染色就不许了)。到时限移交前现问。 */
    allowed(): boolean;
    /** 有用户插话还在排队、模型没读到,且还没有哪条命令因它移交过。 */
    pending(): boolean;
    /** 这条命令因眼下排着的插话移交了:同一批后面的命令不再因它们移交。 */
    claim(): void;
    /** 用户插话到达时回调;返回退订。 */
    onSteer(cb: () => void): () => void;
  };
  /** 本次 run 的自定义工具（HTTP/JS），按工具名索引。 */
  customTools?: Map<string, LoadedCustomTool>;
  /** 本次 run 的 MCP 工具快照(run 开始取一次、run 内冻结——prompt 缓存纪律)。 */
  mcpTools?: Map<string, LoadedMcpTool>;
  /** 本次 run 启用的技能 id（use_skill 的 allowlist）。 */
  enabledSkillIds?: string[];
  /** 用户这一轮亲手点名的技能 id(桌面 /skill 选择器 → agentConfig.requestedSkillIds)。
   *  frontmatter `disable-model-invocation: true` 的技能只有在这里才放行 use_skill;子代理不继承。 */
  userInvokedSkillIds?: string[];
  /** 执行形态：'host'=本地直连真实 FS/shell（TUI），缺省/'sandbox'=云沙箱 + 云工作区。 */
  execMode?: 'sandbox' | 'host';
  /** OS restrictions for local model-driven execution; independent from tool approval. */
  hostSandbox?: import('../sandbox/hostSandbox.js').HostSandboxConfig;
  /** host 模式的工作目录（文件/命令相对此解析）。 */
  cwd?: string;
  /** host 模式的**额外工作文件夹**(绝对路径):并入可写根,免逐次「越界写」审批。
   *  相对路径**仍只**相对 cwd 解析 —— 这些目录一律用绝对路径引用,避免多根相对解析的歧义。 */
  extraRoots?: string[];
  /** 云端 Project 工作区名(sandbox 模式):有值时文件工具落 <appId>/Cloud-Workspaces/Projects/<name>/(跨会话共享),缺省落旧 per-session 工作区。 */
  wsProject?: string | null;
  /** host 模式的审批档（loop 据此决定哪些破坏性工具执行前需用户批准）。 */
  approvalMode?: 'readonly' | 'auto-edit' | 'full-auto' | 'custom';
  /** 审批时现读这个会话存着的档(gateToolCall.modeSessionId;子代理随父 run 走同一个)。缺省 = 只用 approvalMode 快照。 */
  approvalModeSessionId?: string;
  /** 远程污点(契约 C1/C5:run.input.remote,经 unitWeb 隧道 / P2P / 局域网进来,或由这样的 run 派生)。
   *  有值 → 审批档钳到 config.json remote.maxApprovalMode(C3)、保护路径写入硬拒(C4);派生 run(团队成员 / 讨论 / 项目会话)照抄。
   *  子代理随 parentCtx 展开继承。run 中途被远端 steer 染色的见 services/remoteOrigin.effectiveRemote。
   *  设备页的 client 同样自报 desktop/…,本机专属数据面(read_computer_history)也据此(effectiveRemote)拒。 */
  remote?: import('../services/remoteOrigin.js').RemoteInfo;
  /** G5 方案 B:这一次起的进程在 macOS、宿主沙箱关时也套写拒绝 profile(同远程 shell 那层),哪怕 run 不带远程污点。
   *  两处设它:引擎自己的 git(runGit,每次都设)与审批闸按 known-safe 放行的 `git` 读命令(decision.writeProtect,逐次设在副本上)。
   *  不落库、不跨调用;宿主沙箱开时沿用那一档自己的 profile。 */
  writeProtectShell?: boolean;
  /** 本次 run 的 AppProfile(接缝①):工具门禁 isEnabledFor 据此过滤。缺省回退 deps().profile。 */
  profile?: AppProfile;
  /** delegate 子代理深度(0/缺省=主 loop,1=子代理内)。深度 ≥1 时 delegate 工具不可见,防递归裂变。 */
  subAgentDepth?: number;
  /** 委派方(depth 0 的主 agent)在本次 delegate 里**显式授予**的管理面工具名(已归一的正典名)。
   *  仅在 subAgentDepth ≥ 1 时有意义;引擎内部字段 —— 本字段本身不落库、不从历史重建:每次委派都由
   *  delegate 的实参重新校验后生成。(模型写在 delegate 实参里的 grantTools 与 start 事件里的 grants
   *  照常随工具调用历史 / 审计事件落库 —— 那是模型的原话与审计面,不是权限来源,回放时不会据此恢复权限。)
   *  它只抬起**一道**闸:子代理管理面硬闸(isSubAgentDenied)。宿主沙箱策略 / toolsMode / planMode /
   *  preset 正向面 / isEnabledFor / 审批闸门(gateToolCall)一概照旧 —— 被授权的子代理永远不会比父代理更强。 */
  subAgentGrants?: ReadonlySet<string>;
  /** 委派方(发起本次 delegate 的 agent)的 slug;仅 subAgentDepth ≥ 1 时有值。manage_agent 的
   *  「不能删/改自己」守卫按**执行身份**判,具名子代理 B 在自己的 ALS 里跑时 A 就成了「别人」——
   *  A 借 B 之手删改 A 自己,等于子代理比父代理更强(Codex 09-15 复审 #1)。守卫因此同时保护本字段。 */
  subAgentDelegator?: string;
  /** 父 run 的成本闸(TANGU_MAX_RUN_COST)接缝,主 loop 挂上、子代理随 parentCtx 拿到:子代理走 noopBilling,
   *  它每轮的计价由这里记进父 run 的累计成本,越限后它自己停、父 run 下一轮按 run_cost_exceeded 收尾。
   *  没挂(Muse 判官 / 测试替身等)= 不记账、不设闸,与改动前一致。 */
  chargeRunCost?: (cost: number) => void;
  runCostExceeded?: () => boolean;
  /** 本 run 激活的 Normal Agent 定义 slug(start_discussion 的「分身」据此取主 agent 人设;缺省=默认 agent)。 */
  agentMailboxKey?: string;
  agentSlug?: string;
  /** 讨论 run 标记:start_discussion 起的后台群聊 run 内,start_discussion/wait_discussion 不可见(防递归)。 */
  inDiscussion?: boolean;
  teamSessionId?: string;
  sayToTeam?: (text: string, requestReply: boolean) => Promise<void>;
  /** 临时团队成员(定义随 run 下发,不在 ~/.tangu/agents):持久写面(记忆 / 日志 / 人格 / 工作笔记 / 日程)一律不可见。 */
  ephemeral?: boolean;
  /** 私聊里本轮 @ 了的项目(realpath):start_project_session 只在非空时可见,且只能派往其中之一(引擎内部字段,不落库)。 */
  dispatchTargets?: string[];
  /** 计划模式(类 Claude plan mode):只暴露只读工具 + exit_plan_mode;custom/MCP 工具一并隐藏。 */
  planMode?: boolean;
  /** 这个会话不开子会话(会话设置「不开子会话」,11-23):start_session 和 delegate 不进工具表,模型看不到也就开不了。 */
  noChildSessions?: boolean;
  /** 私聊 run（会话配了 soloAgentSlug）：开出去的子会话对用户叫「后台任务」；派往项目的会话不挂在私聊下。 */
  directChat?: boolean;
  /** 私聊里这一轮要当场把活做完,主对话的工具面不收窄(promptSections.directChatWorksInline):语音通话委派的活、远程起的轮、Muse 手聊。 */
  directChatInline?: boolean;
  /** 这一轮私聊主对话的工具面已收窄(没有画卡、写文件、delegate 等)。只由 resolveTools 在取工具说明(definitionFor)时填,别处不要读。 */
  directChatNarrowed?: boolean;
  /** 插件模式的工具面(services/pluginModes.ts modeToolFace):只留宿主核心工具里点名的 + 这个插件自己登记、点名的。
   *  在 toolRegistry 的 add() 里和其他闸取交集;MCP、自定义工具、别的插件一律不进。 */
  modeFace?: { plugin: string; host: ReadonlySet<string>; own: ReadonlySet<string> };
  /** 用户在「设置 › 记忆」关了「让 Agent 记住你」(本机引擎在 run 起点读一次,run 内冻结):remember 不进工具表,直调它的 execute 也拒。 */
  memoryOff?: boolean;
  /** 用户关了「搜索和引用过去的对话」(同上冻结):search_sessions / read_session 不进工具表。 */
  pastSessionsOff?: boolean;
  /** 这个 run 能查回本会话被压缩的原话(services/sessionLookback.ts)。只由 agentLoop 主循环填:它的上下文就是从这个会话的检查点来的,
   *  而且隐私门要用的字段都在。缺省 = 不能查,别的上下文(外部引擎的工具桥、插件任务、批准后的补执行)不用各自记得关。 */
  compactedLookback?: boolean;
  /** 这个 run 刚压缩过、检查点还在等这次回复落库:此刻查不回刚压缩掉的那段,工具据此如实说(主循环填)。 */
  compactionUnsaved?: () => boolean;
  /** Muse run 标记:仅此时 add_muse_todo(Muse 唯一写权限)可见。 */
  muse?: boolean;
  /** 本会话属于一个本机项目(agentLoop 按会话存档的 project_path 定;可信,模型给不了)。remember 据此露出「项目级」。 */
  projectScoped?: boolean;
  /** 同上那个项目的 canonical 目录(git_* 工具只在这里动手,不认 cwd:运行目录可被别处改,而 Git 页 / 卡片 / 审批卡读的是项目)。 */
  projectPath?: string;
  /** 无人值守 run 的异步审批档(仅引擎内部按 run 来源设定;delegate 子代理从父 ctx 继承,否则子代理越界会挂在同步审批上)。 */
  approvalDeferral?: 'queue' | 'agent';

  /** 用户活动日志读取授权(config.toml activity_access;Muse 之外的 agent 用 read_activity 需显式开)。 */
  activityAccess?: boolean;
  /** 无人值守自动化的来源(triggerKey):活动行加 o= 标记,event_seen 评估据此跳过本规则自己产生的事件(防自激)。 */
  automationOrigin?: string;
  /** 插件的自动化规则执行 tool_call 时:解析到的 provider id 是否属于这条规则的插件(不是 → 不执行)。 */
  automationToolOwner?: (providerId: string | undefined) => boolean;
  /** 内置工具黑白名单(config.toml tools_mode/tools_list):'deny'=名单内禁用,'allow'=仅名单内可用;
   *  缺省=不限制。只约束无门禁的内置工具,见 resolveTools。 */
  /** Only registered core tools, even when a plugin claims the same name. */
  coreToolsOnly?: boolean;
  toolsStrict?: boolean;
  toolsMode?: 'allow' | 'deny';
  toolsList?: string[];
  /** 本会话是否连接着聊天通道(微信/TG/QQ 活跃绑定):channel_send_* 仅此时暴露。loop 每 run 预查一次。
   *  ⚠️ 会话级旗标,不是 run 的来源:同一会话里用户在桌面敲的 run 也为真。判「这条 run 从哪来」用 runOrigin。 */
  channelSession?: boolean;
  /** 这一轮查不出会话连没连通道:隐私边界按连着算(不写画像)。 */
  channelUnknown?: boolean;
  /** 分身的权限域(11-09,services/accessDomain.ts):有它 = 这次是某个本体的分身,工具面 / 文件读写根 / 委派 / 画像都按它收。
   *  agentLoop 解析身份后写进来,子代理随 parentCtx 继承;另有同一份在 run 的 ALS 里(currentStandIn)。 */
  standIn?: import('../seams/runContext.js').StandInDomain;
  amadeusVault?: import('../core/amadeusVault.js').RunAmadeusVault;
  amadeusWork?: import('../services/amadeusWorkingCopy.js').AmadeusWorkingCopy;
  amadeusWorkAccess?: boolean;
  /** P1 · K2:这条 run 自己的来源(= remoteActivity.runCategory(input),只看引擎自写字段;loop 每 run 算一次,子代理随 parentCtx 继承)。
   *  后台进程据此打来源标签;中途被远端染色另由 effectiveRemote(ctx) 现判。 */
  runOrigin?: 'remote' | 'channel' | 'unattended' | 'local';
  /** 工作预设(会话事实,由 agentLoop 解析+锁定后传入):'coding'=编码任务形态(Coding Space / bench / CLI 项目模式),
   *  'chat'=轻聊天形态(正向工具面 + Conversation Contract);缺省=work。分档真源 core/presetTable.ts。 */
  preset?: Preset;
  /** 已解锁的 deferred 工具名(P0-2):**严格 run-local**,每 run 从空集起步、本 run 内经 load_tools 增量;
   *  不从历史恢复(hydrate 不带 tool_calls)。 */
  unlockedTools?: ReadonlySet<string>;
  /** 本 agent 自己收起的工具(HARNESS.md 的 equip 条目;agentLoop 只在笔记段注入的 run 里传):按 deferred 处理 ——
   *  定义不进 defs、目录里留一行、load_tools 取得回。只是上下文体量,不是能力闸(按名直调照常执行)。 */
  shelvedTools?: ReadonlySet<string>;
  /** load_tools 的解锁回调(loop 提供):记入 run 级集合并触发下一迭代 defs 重算。
   *  缺省(群聊等)= 不支持解锁 → load_tools 不暴露,deferred 保持隐藏。
   *  返回值可选:给回**实际解锁的**名字 —— 实现方可以拒掉一部分(子代理的管理面 deny 名单),
   *  load_tools 据此把被拒的如实报成「本会话不可用」,而不是谎报已装载。 */
  unlockTools?: (names: string[]) => void | string[];
  /** load_tools 本 run 已露过面(getToolDefinitions 首次把它放进 defs 时置位)。之后即使目录被解锁光
   *  (lockedCount===0)也继续留在原位 —— 从 defs 中间删掉它会让后面所有工具头整体错位,
   *  「解锁前是解锁后的逐字节前缀」这条前缀缓存承诺就断了。run 级 ctx 对象上的标志,不落库。 */
  loadToolsExposed?: boolean;
  /** 本次 run 的模型 id(delegate 子代理沿用父模型)。 */
  modelId?: string;
  /** 默认生图模型 id(generate_image 缺省据此选模型;来自 agentConfig.imageModelId)。 */
  imageModelId?: string;
  /** Settings the composer sent with the message being answered (contracts/composerMake.ts): fill what the model leaves out. */
  make?: ComposerMake;
  /** 有能搜图的源 → image_search 可见(run 起点定一次,见 services/imageSearch.imageSearchReady)。 */
  imageSearch?: boolean;
  /** 默认视频模型 id(generate_video 缺省据此选模型;来自 agentConfig.videoModelId)。 */
  videoModelId?: string;
  /** 辅助模型 · 图像识别 id(主模型无原生视觉时,collectImage 的图先经它转文字;来自 agentConfig.visionModelId)。 */
  visionModelId?: string;
  /**
   * 主模型收不到原图,而这一 run 里本来有 Computer Use 那组工具 → 这组工具不给它(10-08 用户定:
   * 「主模型没有图像识别能力,就告诉用户该模型电脑控制不可用」)。值 = 收不到原图的原因(visionService.whyNoImages),
   * run 起点定一次(agentLoop)。resolveTools 据此收起整组;系统提示 / 按名调用 / load_tools 三处回同一句原因
   * (toolRegistry.computerUseUnavailableReason)。子代理随父 ctx 继承:它们没有自己的图像通道,放给它们等于留一条盲操作的后门。
   */
  computerUseUnavailable?: 'no-image-input' | 'always-transcribe';
  /**
   * 工具产出图片的回流闸(view_image 用):工具把图片 data URL 交回 loop,
   * loop 在本轮工具执行完后把它物化成一条 user 图像消息追加到对话尾部,让模型"看见"图片。
   * 缺省(未装配此闸的运行环境)时工具应优雅降级,不要假定一定可用。
   * `untrusted`:图里是**第三方内容**(如 phone_observe 截到的别的 App 屏幕)时,传一句前言(英文,给模型读)。
   * loop 会把这类图单独成条、用这句前言标成不可信,视觉转写也圈进围栏(services/toolImages.ts)。
   * ⚠️ 这类图只能进 user 角色消息,不标就等于把屏幕上的注入以用户权威送进上下文。
   */
  // The built-in collectors return false when the round's image limit has been reached.
  // Existing hosts can still use a callback that returns nothing.
  collectImage?: (img: { url: string; name?: string; untrusted?: string }) => void | boolean;
  /**
   * 「在对话区展示文件」闸(display_file / generate_image / 表情包用):工具把要展示给**用户**的
   * 文件交给 loop,loop 即时 publish 'display_file' 事件(桌面端内联渲染、图片可点击放大),并在
   * finalize 时持久化到 assistant 消息。与 collectImage 不同:不回灌进模型上下文、不计费。
   * 缺省(未装配此闸,如 TUI/纯云)时工具应优雅降级,不要假定一定可用。
   */
  displayFile?: (item: DisplayFileItem) => void;
  /** Persist image files in the conversation before acknowledging paid delivery. Throws on capacity/storage failure. */
  persistImageFiles?: (items: DisplayFileItem[]) => Promise<void>;
  /**
   * 「Agent Desk」演出闸(desk_present 用):把要给用户看的视图清单交给 loop,loop 即时 publish
   * 'desk_present' 事件,桌面端在聊天右侧的实验性 Agent Desk 面板里并排展示(不落库、不回灌上下文)。
   * 缺省(TUI/纯云等未装配此闸的运行环境)时工具应优雅降级,不要假定一定可用。
   */
  presentDesk?: (spec: DeskPresentSpec) => void;
  /** 父 run 的思考档(self_brainstorm 分身须同档:无原生思考的模型档位是注进 system 的文本,档不同=前缀不同)。 */
  thinkingLevel?: string;
  /**
   * 本 run 发起端(GUI)自报的**可派发命令目录**(input.uiCommands,随 run 请求体上送,与 client
   * tag 同一条链)。字段**在场即代表渲染端够新、会处理 `ui_cmd` 事件** —— 界面面三工具据此
   * default-deny(见 tools/builtin/uiCommands.ts)。
   * ⚠️ 内容随端而异是正确行为:插件命令只在桌面注册,web/移动端拿到的目录本就更短。
   * ⚠️ 绝不注入 system prompt —— 只作 list_ui_commands 的返回值(前缀缓存纪律)。
   */
  uiCommands?: UiCommandEntry[];
  /** Presentation catalog only; records stay in the initiating client. */
  uiCards?: import('../shared/intelligentCards.js').UIAppCardDescriptor[];
  /** 同上,发起端自报的界面设置当前值快照(run 开始那一刻;之后由 updateUiSettings 就地刷新)。 */
  uiSettings?: Record<string, UiSettingEntry>;
  /** 本 run 冻结的「对话里的可视化」档位(agentLoop 拼提示时从 uiSettings.visuals 取一次)。⚠️ 工具门必须读这个而不是
   *  uiSettings:set_ui_setting 的回执会就地刷新 uiSettings,run 中途改成 off 会让「提示段还在催、工具已拒绝」(Codex 10-09)。
   *  缺省(老调用方 / 子代理展开)回落到 uiSettings 现算。 */
  visuals?: 'auto' | 'less' | 'off';
  /** 本 run 冻结的界面语言(zh / en)。工具定义要按语言变时读它,不读会就地刷新的 uiSettings:run 中途变了,前缀缓存和工具绑定都会失效。 */
  uiLocale?: string;
  /** Update the run's settings. Assigning to the tool's context copy has no effect on the run. */
  updateUiSettings?: (values: Record<string, string>) => void;
  /**
   * 发起端(手机)自报的客户端能力(input.clientCapabilities,经 routes/runs normalizeClientCapabilities 消毒;
   * run 内冻结)。带 `clientCapability` 的工具据此在 toolRegistry 的中央闸 default-deny。
   * 契约:tangu-agent/docs/phone-control.md §2。
   */
  clientCapabilities?: readonly string[];
  /**
   * 让发起端的原生层执行一个动作(services/clientAck.ts):发 `client_cmd` → 原生 claim → 执行 → 回执。
   * 闭包已绑定本 run 的 runId/sessionId —— 调用方指定不了别的 run。只在 clientCapabilities 非空时装配;
   * 工具执行时再由 registry 按工具收窄(toolRegistry.bindClientActionToTool):没声明 `clientCapability` 的工具
   * 拿到 undefined,声明了的只能发自己能力的 ns(别的 ns 立即 `undeclared`);isEnabledFor 里一律 undefined。
   * `opts.signal` 传工具拿到的 `ctx.signal`(registry 的超时信号);run 级中止信号总会一并监听。
   * ⚠️ 带 capabilities.defaultTimeoutMs 的工具,超时必须 ≥ claimMs + execMs,否则 registry 先把工具判超时,
   *    手机那边却可能在稍后照样执行(模型以为失败、实际做了)。
   */
  requestClientAction?: (req: ClientActionRequest, opts?: ClientActionOptions) => Promise<ClientActionResult>;
  /** 借用当前对话的模型的 run 级原件。只有 executeTool 读它,工具一律看不到(交给工具的是下面的 askModel)。 */
  toolModel?: import('../services/toolModel.js').ToolModelRun;
  /** 用当前对话的模型做一次补全,边写边收。只给声明了 capabilities.hostModel 的工具,每次调用一份。 */
  askModel?: import('../services/toolModel.js').AskModel;
  /** Internal run handle. Only the executor binds it to a call. */
  liveInputRun?: import('../services/liveInput.js').LiveInputRun;
  liveInput?: import('../services/liveInput.js').LiveInput;
  say?: (text: string) => void;
  /** 只在执行 web_search / web_fetch 时由 executeTool 挂上(每次调用一份,并行搜索互不串):工具把结构化来源交给它,
   *  落进 ToolResult.metadata.sources → tool_result 事件与 chat_messages.tool_results,**不进模型那份文字**。 */
  /** Optional outcome self-report scoped to the registered Computer Use act_ui call. */
  reportComputerUseOutcome?: (receipt: import('./computerUseOutcome.js').ComputerUseOutcomeReceipt) => void;
  noteWebSources?: (sources: WebSource[]) => void;
  /** 只在执行多维表工具和会连多维表的小组件工具时由 executeTool 挂上:卡片数据(contracts/tableChange.ts)落进 ToolResult.metadata,不进模型那份文字。 */
  noteTableResult?: (data: { tableChange?: TableChange; tableDesign?: TableDesign | TableSetupChange; dbCard?: DbCardParams; widgetLink?: WidgetCardLink }) => void;
  /** Set only on a direct host read. The current run may construct an exact column diff from this snapshot. */
  onNoteRead?: (abs: string, text: string) => void;
  /** Only the native column writer supplies the exact committed text to the checkpoint. */
  onNoteCommit?: (abs: string, text: string) => void;
  /** Report only a completed, exclusively created revision, with the bytes supplied by the writer. */
  onRevisionCommit?: (abs: string, text: string) => Promise<void>;
  shellProbeTimeoutMs?: number;
  noteToolFailure?: (failure: { reason: 'credential_read_denied'; path: string } | { reason: 'shell_exit_failed'; timedOut?: boolean }
    /** 命令移交进后台、还没有结果:不算失败,也不能当成已完成的证据。 */
    | { reason: 'shell_still_running' }) => void;
  /**
   * 当前 run 的在存工作消息数组冻结快照(self_brainstorm 用):返回主 loop workingMessages 的浅拷贝。
   * 分身补全的共享前缀**必须**取自这里而非 DB 重建——脚手架消息不落库、运行内折叠、pin 锚定都会让
   * 重建序列字节不一致,provider 前缀缓存全 miss(这是该工具「命中缓存」承诺的唯一真源)。
   * 仅主 agentLoop 装配;子代理/群聊等旁路 loop 不装配,消费方须优雅降级。
   */
  getWorkingMessages?: () => any[];
  /** Images the model can currently see: this run's attachments, else the originals of the latest image-bearing user message
   *  that hydrate sends to the model (gone once a persisted compaction checkpoint covers it; like this run's own attachments,
   *  it survives in-run compaction). Never a model-supplied path or URL. */
  getImageInputs?: () => ReadonlyArray<{ url: string; name?: string }>;
  /** Timestamp (ms) of the earlier user message getImageInputs fell back to; undefined = this run's own attachments. */
  getImageInputsSentAt?: () => number | undefined;
  /** Image tool outputs in this run only, excluding attachments and persisted history. */
  currentImageOutputs?: () => readonly DisplayFileItem[];
  /** This session's display files, newest first (current run + persisted); edit_image looks up its own outputs here. */
  listDisplayFiles?: () => Promise<DisplayFileItem[]>;
  /** 本 run 实际用的上下文窗口(token;Ultra 不封顶)。self_brainstorm 的超窗护栏与主 loop 同一分母;只有主 agentLoop 装配。 */
  contextWindow?: number;
  /** 本 run 此刻的进度(上下文占用 / 压缩线 / 已花 token / 步数 / 起始时刻),session_status 工具读它。
   *  数只活在主循环里(见 services/runStatus.ts),只有主 agentLoop 装配;子代理拿到的是父 run 的那份,消费方按 subAgentDepth 自己收口。 */
  getRunStatus?: () => import('../services/runStatus.js').RunStatus;
}

/** Agent Desk 演出请求:views=从上到下的展示项(file=本地文件;view=已注册的桌面视图,含插件注册);
 *  size=展示形态(card=收起成预览卡片,half/wide=展开侧板;宽度被用户拖过后不再被 agent 覆盖)。 */
export interface DeskPresentSpec {
  views: Array<
    | { type: 'file'; path: string; name?: string }
    | { type: 'view'; view: string; params?: Record<string, unknown>; name?: string }
  >;
  size?: 'card' | 'half' | 'wide';
  note?: string;
}

/** 展示给用户的文件:path=工作区文件(前端懒加载字节);dataUrl=内联字节(无工作区路径,如表情包 blob)。二选一。 */
export interface DisplayFileItem {
  /** Durable receipt: retry settlement after reconnect/restart without regenerating. */
  imageDelivery?: { id: string; receipt: string };
  name: string;
  mime?: string;
  /** 工作区相对路径(host=cwd 相对;sandbox=工作区相对)。前端按会话形态读字节。 */
  path?: string;
  /** 内联数据 URL(data:<mime>;base64,...);用于无工作区路径的小文件。 */
  dataUrl?: string;
  /** 生图工具自己产出的图才打;edit_image 的 previous_outputs 只认带这个标记的(display_file 展示的本机文件不算)。 */
  source?: 'generate_image' | 'edit_image' | 'recover_image' | 'image_search';
  /** image_search 的图:来源网页与站名,界面标在图旁。 */
  pageUrl?: string;
  site?: string;
  /** path 型产出落盘时的 sha256:previous_outputs 读回来要对得上,防模型事后把文件换成别的图 / 软链。 */
  sha256?: string;
  /** 这份文件没检查过什么(后台任务自己写的一句话,纯文本)。只有私聊处理任务回报那一轮由引擎填,工具不填。 */
  note?: string;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  result: string;
  /** Keep the bounded speech suffix intact when the main output needs a preview. */
  speechLength?: number;
  isError: boolean;
  artifactPath?: string;
  metadata?: Record<string, any>;
  /** Execution-time origin for act_ui, including results without a receipt. */
  resolvedToolOrigin?: import('./registry.js').ToolOrigin;
}

export interface ToolCapabilities {
  /** Internal delivery semantics, never caller-controlled authority. Instructions
   * loaded on demand must reach the model intact; ordinary data uses output spill.
   * Source limits, approval/visibility and privacy retention policies still apply. */
  outputKind?: 'data' | 'instructions';
  /** 副作用类别；unknown/write/system/browser 均默认串行。 */
  sideEffect?: 'none' | 'read' | 'network' | 'browser' | 'write' | 'system' | 'unknown';
  /** 仅显式声明 true 的工具可被 agentLoop 并发执行。 */
  parallel?: boolean;
  /** 同一 key 的调用应串行；浏览器等有会话态的工具使用固定 key。 */
  concurrencyKey?: string;
  /** 默认超时；executeTool 会把它并入 ctx.signal。 */
  defaultTimeoutMs?: number;
  /** 审批档：'edit' = 与 write_file 同档(只有 readonly 下需批准;auto-edit「替我批准」与完全通行直接做)。
   *  给只改插件自己那份数据、参数里不带路径的写工具用(如 Showcase 存稿 / 出图);不认得它的旧引擎当缺省(不问)处理。
   *  'command' = 与 run_bash 同档(readonly/auto-edit 下需批准）。缺省=只读语义、不触发审批。
   *  approvals.toolNeedsApproval 经 declaredApproval(name) 读此，插件工具无需核心硬编码工具名。
   *  'always' = 每次都问用户本人:任何档位(含完全通行与云端的空档)、任何执行形态(host / sandbox / 云端)都弹审批,
   *  不进「总允许」,custom 的 allow 规则与 PermissionRequest hook 的 allow 也不放行;没人能当场答的 run
   *  (自动化 / Muse / 远程污点)直接拒。给「花掉用户账号里的东西」这类动作用(approvals.gateToolCall)。 */
  approval?: 'edit' | 'command' | 'always';
  /** 正向声明:允许作为自动化 tool_call 动作(不经 LLM 定参直执行)。缺省 false——
   *  插件工具不声明就不进动作目录(declaredAutomationSafe;内置另有 curated 白名单)。 */
  automationSafe?: boolean;
  /** 本工具要用当前对话的模型(ctx.askModel)。费用算在这次对话里,图片会发给这个模型。 */
  hostModel?: boolean;
  /** Receive text and publish short replies during execution. */
  liveInput?: boolean;
  /** Accept an explicit spoken app request as the first live_session call. Normal approval still applies. */
  directVoice?: boolean;
  /** Explicitly expose this plugin tool through Desktop MCP. Writes require native approval. */
  externalMcp?: boolean;
  /** 结果不落库:本轮模型拿到全文(tool 消息),而 chat_messages.tool_results / agent_steps.tool_results /
   *  tool_result 事件(agent_run_events,也是界面工具卡的数据)只存这句占位,下一轮回放也只见占位。
   *  给数据自带保留期 / 清除语义的工具(read_computer_history:7 天 + 用户清除)—— 落库副本会绕过它。
   *  出错结果照常落库(不含数据)。agentLoop 经 declaredPersistPlaceholder(name) 读,不走 ctx 门禁。 */
  persistPlaceholder?: string;
  /** 审批卡文案(同步,收到的是本次调用解析后的参数)。**只对官方插件的工具生效**(plugins/official.ts):
   *  其余工具(含第三方插件)一律忽略,卡上照旧是整份参数。返回值过同一道 previewText;抛错或不是字符串 → 退回整份参数。
   *  内置工具有自己的预览分支,这里覆盖不了它们。 */
  approvalPreview?: (args: any) => string;
  /** 审批前自检(同步,收到本次调用解析后的参数)。**只对官方插件的工具生效**(与 approvalPreview 同一判定):
   *  返回非空字符串 = 参数不对,不弹审批卡,这句作为错误结果回给模型(没以 `Error:` 开头宿主补上);
   *  返回 null / undefined / 空串 = 通过;抛错或返回非字符串 = 当作通过(照常弹卡)。只在要弹卡的调用上跑。 */
  preflight?: (args: any) => string | null | undefined;
}

export interface ToolImpl {
  definition: Tool;
  /** 定义随运行上下文变的工具才给(缺省 = 恒用 definition)。返回的必须是同名工具的**预先建好**的定义对象之一
   *  (别每次新建:同一个 run 里逐轮取到的定义要逐字节一致,前缀缓存靠它)。执行侧不看这个,参数多一个少一个都要兜得住。
   *  现有用户:remember —— 「级别(scope)」那段说明只在会话属于一个项目时才有意义,云端聊天面的体量预算放不下它。 */
  definitionFor?(ctx: ToolContext): Tool;
  execute: (args: Record<string, any>, ctx: ToolContext) => Promise<string> | string;
  /** 工具可见性域：'sandbox'=仅云沙箱模式，'host'=仅本地直连模式，缺省='both'=两者皆可。 */
  mode?: 'sandbox' | 'host' | 'both';
  capabilities?: ToolCapabilities;
}

/** GUI 客户端上报的一条可派发命令(渲染端 `Command.invoke` 的投影)。 */
export interface UiCommandEntry {
  id: string;
  /** 英文,给模型看(渲染端 invoke.description;**不是** title —— title 跟随界面语言)。 */
  description: string;
  /** 参数 JSON Schema;无参命令省略。 */
  params?: Record<string, unknown>;
  /** 当前值探针的结果,省得模型靠猜。 */
  state?: string;
}

/** 一项界面设置的当前值 + 本端合法值(合法值由渲染端给,引擎不维护枚举——主题包/插件字体可上盘)。 */
export interface UiSettingEntry {
  value: string;
  allowed?: string[];
}

/** 发给客户端原生层的一个动作(契约 tangu-agent/docs/phone-control.md §3.1 / §4)。
 *  ns 必须命中本 run 已声明的某个 `<ns>.*` 能力;op 由原生 verb 表解释。 */
export interface ClientActionRequest {
  ns: string;
  op: string;
  args?: Record<string, unknown>;
}

/** claimMs:等原生 claim 的时长(缺省 15s,钳 3–30s);execMs:claim 之后等结果的时长(缺省 20s,钳 5–120s)。 */
export interface ClientActionOptions {
  claimMs?: number;
  execMs?: number;
  signal?: AbortSignal;
}

/** 原生回执(经 routes/runs normalizeClientResult 消毒)或引擎自产的失败(两种中止 aborted / aborted_claimed、
 *  undeclared、两种超时 not_picked_up / no_report)。
 *  code 恒匹配 /^[a-z_]{1,32}$/,取值见契约 §3.4。 */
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
