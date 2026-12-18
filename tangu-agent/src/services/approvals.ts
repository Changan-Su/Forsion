import { standInOf, type StandInDomain } from './accessDomain.js';
import { waitingOnUser } from './runAdmission.js';

const passThrough = <T>(_runId: string, p: Promise<T>): Promise<T> => p;
import { mcpSettingsPreview } from './mcpSettings.js';
/**
 * 进程内工具审批登记表（host-exec 模式 / TUI 专用）。
 *
 * 事件总线是单向的（run publish → 订阅者）。审批需要「订阅者把决定送回正在等待的 run」。
 * 因为 TUI 在**同一进程**里跑 loop（无 HTTP，同 cli），用一张进程内登记表即可：
 *   loop 调 requestApproval → 发 `approval_request` 事件 + 登记 resolver，await Promise；
 *   TUI 收到事件、用户按键 → resolveApproval(approvalId, decision)，Promise 兑现，loop 继续。
 *
 * **安全边界**：gateToolCall 在 execMode!=='host' 时只有 mcp__ 工具过闸，其余立即放行（无 await、无事件）；
 * 会话档现读(modeSessionId)只在 hostExec 引擎形态由 agentLoop 给出 —— 云端形态(microserver / worker)一律用 run 快照。
 *
 * 远程 host-exec（跨进程）需要的是 HTTP「租赁」端点（见架构 v2.0 §3.3 Lease），不在此文件范围。
 */
import path from 'node:path';
import { prepareReadOnlyCmd } from '../tools/cmdReadOnly.js';
import { hostShell, msysToWindowsPath, windowsToMsysPath, type HostShellKind } from '../tools/hostShell.js';
import { openPathKnownSafe } from '../tools/hostFileOps.js';
import { randomUUID } from 'node:crypto';
import { publish } from './eventBus.js';
import { isOutsideWorkspace, writableRoots, protectedLocalWrite, protectedRemoteWrite } from '../tools/fsPolicy.js';
import { credentialPaths, credentialReadTarget, pathWithin, canonicalFuturePath, procTreeTouched, pluginSettingsTreeTouched } from '../sandbox/hostSandboxProtection.js';
import { gitDiscovery, repoGitPrograms, type GitDiscovery } from './gitRepoPrograms.js';
import { hostSandboxBackend } from '../sandbox/hostSandbox.js';
import { clampApprovalMode, effectiveRemote, minCapMode, remoteApprovalCap, remoteApprovalPayload, remoteManagementDenied, type CapMode, type RemoteInfo } from './remoteOrigin.js';
import { WRITE_TOOLS, writeTargetsOf } from '../tools/writeTargets.js';
import type { ToolCall } from '../core/types.js';
import { runHooks } from '../hooks/index.js';
import { currentAgentSlug } from '../seams/runContext.js';
import type { ConfirmCallContext } from '../tools/toolTypes.js';
import { canonicalToolName, declaredApproval, declaredApprovalPreview, declaredPreflight, declaredToolSchemas, pluginProviderOwner, toolNameSpellings, type ToolDef } from '../tools/toolRegistry.js';
import { consentGranted, consentPreview, onPreauthRevoked, recordPreauthConsent, runConsent, runPreauth, type RunPreauth } from './pluginRunPreauth.js';
import { invalidArgsMessage, parseArgsForPreflight } from './approvalArgs.js';
import { SITE_GRANT_ACTIONS, USER_BROWSER_ACTIONS, userBrowserActionGated, userBrowserSite } from '../tools/builtin/browserTools.js';
import { grantSite, isSiteGranted } from './browserSiteGrants.js';
import { getRawSection } from '../core/config.js';
import { deps } from '../seams/runtime.js';
import type { AppProfile } from '../seams/appProfile.js';
import { trackPrompt, untrackPrompt, type AnswerBy } from './pendingPromptIndex.js';
import { isUnattendedRun } from './remoteActivity.js';
export type { AnswerBy } from './pendingPromptIndex.js';
import { DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { MUSE_AGENT_SLUG, AGENT_MAX_ITERATIONS_MIN, buildAgentDef, getAgent, isValidSlug, slugFromNames, type NormalAgentDef } from '../agents/agentRegistry.js';
// 控制面预览按**落盘前的校验结果**渲染(见 savedText)。两个校验都是纯同步函数;museTriggers 只在函数体里用 agentRegistry 的导出,
// 与本文件 ↔ agentRegistry 的既有互引同理,求值顺序无关。
import { validateEntryInput } from './agentSchedule.js';
import { validateTriggerInput } from './museTriggers.js';
import { describeAppSettingsChange, touchesWorkspaceSetting } from './appSettings.js';
import { accountActionPreview, accountActionPreviewI18n } from '../tools/builtin/forsionAccount.js';
import { webPublishPreview, webPublishPreviewI18n } from '../tools/builtin/webPublish.js';

export type ApprovalMode = 'readonly' | 'auto-edit' | 'full-auto' | 'custom';

const KNOWN_APPROVAL_MODES: readonly string[] = ['readonly', 'auto-edit', 'full-auto', 'custom'];
const warnedUnknownModes = new Set<string>();
/**
 * 审批档归一(H5 fail-closed):空 / 缺席 → undefined(调用方按原口径兜底:host=auto-edit、云端=full-auto);
 * 四个 id 原样;**其它任何非空值** → readonly 并告警。旧口径是 `||` 透传,落到 toolNeedsApproval 末尾的
 * `return false` —— 一个拼错 / 新客户端才认识的档位 = 全部放行。同一个值只告警一次(每次工具调用都会过这里)。
 */
export function normalizeApprovalMode(raw: unknown, source = 'approvalMode'): ApprovalMode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string' && KNOWN_APPROVAL_MODES.includes(raw)) return raw as ApprovalMode;
  warnUnknownMode(raw, source);
  return 'readonly';
}
function warnUnknownMode(raw: unknown, source: string): void {
  const key = `${source}|${String(raw)}`;
  if (warnedUnknownModes.has(key)) return;
  if (warnedUnknownModes.size > 200) warnedUnknownModes.clear(); // ponytail: 只防无界增长
  warnedUnknownModes.add(key);
  console.warn(`[tangu] 未知审批档 ${JSON.stringify(raw)}(来源 ${source}),按 readonly 处理`);
}
/** approve_site(12-07):批准这一次,并记下「这个网站以后不再问」—— 只对用户自己标签上的点击 / 输入 / 按键 / 后退有效
 *  (请求带 browser.siteGrant),别的请求收到它按单次批准算。 */
export type ApprovalAction = 'approve' | 'approve_always' | 'approve_site' | 'reject';
export interface ApprovalDecision {
  action: ApprovalAction;
  /** Set only when the user approves an interactive card. */
  userConfirmed?: true;
  /** 插件参数校验没过(缺必填参数 / 顶层类型明显错 / 官方插件 preflight 回了错误):拒绝来自引擎,
   *  rejectReason 是给模型的 `Error: Not run — …`。调用方据此别记成「用户拒绝」。 */
  invalidArgs?: true;
  /** 用户在审批时修改了参数（如改 bash 命令）：用这份覆盖原 call 的 arguments 执行。 */
  argsOverride?: Record<string, any>;
  /** 拒绝原因（仅规则自动拒绝时有）：让模型与用户都看得见是**哪条规则**挡的，否则无从调起。 */
  rejectReason?: string;
  /** G5 方案 B:这次放行只因为它是 known-safe 的 `git` 读命令(没人看过卡)→ 执行时套写拒绝 profile(macOS、宿主沙箱关;
   *  本机 run 也套)。用户亲手批的命令不带它,照旧不包。 */
  writeProtect?: boolean;
  /** 按网站放行(12-07):这次批准管的是用户标签上的哪个网站(卡上写的 / 放行名单认的)。调用方把它放进执行上下文
   *  (ToolContext.expectSite),浏览器工具动手前现读标签的网站,对不上就不动手。跟着这一次决定走,不进全局表 ——
   *  按调用 id 记的话,不同 run 的 call_0 会互相覆盖(Codex 12-07 复审)。 */
  expectSite?: string;
  /** Approved only by a plugin task pre-authorization (nobody saw a card). Right before the tool starts the caller
   *  asks again: null = still holds; otherwise the call goes through the gate again without pre-authorization
   *  (remote taint, revoked consent, cleared run) and that decision applies. */
  preauthRecheck?: () => Promise<ApprovalDecision> | null;
  /** Same condition as preauthRecheck, cheap and synchronous: the executor's last look (ToolContext.stillPreauthorized). */
  preauthHolds?: () => boolean;
}

/** 挂起的审批(gateToolCall 带 park):审批请求已发出、**不等**用户,调用方先给模型一个占位结果继续干活,
 *  decided 兑现(用户拍板 / run 结束被撤)后再在迭代边界执行。「总允许」已在 decided 里记好。 */
export interface ParkedApproval {
  action: 'park';
  decided: Promise<ApprovalDecision>;
  preview: string;
}

interface Pending {
  runId: string;
  resolve: (d: ApprovalDecision) => void;
  /** reason.kind==='protected'(P1 · K3):只有执行设备本机能批准,远端只能拒绝(方案 §6.3)。 */
  localOnly: boolean;
  /** What the card showed (listRunApprovals: the owner plugin renders its own prompt from this). */
  tool?: string;
  preview?: string;
  previewI18n?: ApprovalPreviewI18n;
  reason?: ApprovalReason;
  /** Plugin pre-authorization consent card: the plugin answer API can only reject it. */
  consent?: boolean;
  /** Must-confirm card in the main loop of a plugin task that asked for pre-authorization: only the owner plugin can approve. */
  pluginOnly?: boolean;
  /** Plugin that started this run (run input, main-loop cards only). */
  runOwner?: string;
  /** Plugin that registered the implementation this call is bound to. */
  toolOwner?: string;
}

const pending = new Map<string, Pending>(); // approvalId -> resolver
const alwaysAllow = new Map<string, Set<string>>(); // sessionId -> 本会话「总允许」的工具名

// 审批 id 就是兑现凭据:随机不可猜(旧版 时间戳+全局序号 可预测)。前缀 apv_ 保留,客户端只原样回传不解析。
function nextApprovalId(): string {
  return `apv_${randomUUID()}`;
}

/**
 * 破坏性工具在某审批档下是否需要批准。
 *   readonly  : 写文件 + 跑命令都要批
 *   auto-edit : 写文件放行，跑命令要批（codex「auto edit」语义）
 *   full-auto : 全放行
 *   custom    : 按 config.json approval 段的 base 档(逐条规则的命中判定在 gateToolCall)
 *   不认识的非空档:按 readonly(H5,见 normalizeApprovalMode);空 / 缺席 = 不审批(云端口径)
 * 只读工具（read_file/list_dir/web_search/...）永不在此返回 true。
 * 控制面(manage_agent 建改 / 无人值守自动化与日程)按参数判定,不在此处 —— 见 controlPlaneCall。
 */
// 远程污点 run 的持久化后续执行入口(manage_automation / manage_schedule,§6.6)与 Agent / 技能管理面不走审批档:
// 写动作在 gateToolCall 入口按 remoteManagementDenied 硬拒(按 D1 远端能批自己的卡,「要审批」挡不住),list 与本机同档。

/** 这次调用会把小组件写进磁盘(存 / 改原件、记一笔、删):工具本身是无副作用的,所以按参数判,否则绕过只读档。参数解析不了时按写算。
 *  muse_space 的 widget(建卜算子自己的小组件)同写文件档(11-08 方案 D:「建自家原生小组件的入口,走写文件审批档」);
 *  它的 update 只改 Space 目录里自己那份 space.json —— 那个目录三档都免审,不进这一档。 */
export function widgetWrite(call: ToolCall): boolean {
  const name = call.function.name;
  if (name === 'muse_space') return String(parseCallArgs(call)?.action ?? 'widget') === 'widget';
  if (name !== 'intelligent_ui_html' && name !== 'sketch' && name !== 'intelligent_ui' && name !== 'manage_widget') return false;
  const args: any = parseCallArgs(call);
  if (name === 'manage_widget') return !['list', 'read'].includes(String(args?.action ?? ''));
  return args?.widget != null || args?.edits != null;
}

export function toolNeedsApproval(name: string, rawMode: ApprovalMode | undefined, opts?: { userBrowser?: boolean; widgetWrite?: boolean; profile?: Pick<AppProfile, 'toolLoadout'> }): boolean {
  // 带上会话的 profile:应用 profile 自带的工具(toolLoadout.providers)声明的档也要认,不只全局注册的(Codex 11-26)。
  const declared = declaredApproval(name, opts?.profile);
  if (declared === 'always') return true; // 每次都问那一档:不看档位(空档 / 完全通行也问)
  let mode = normalizeApprovalMode(rawMode, 'toolNeedsApproval');
  if (mode === 'custom') mode = customRules().base;
  if (!mode || mode === 'full-auto') return false;
  // git_commit 同写文件档:只动本机仓库、可撤回(10-28 用户定「有权限就直接做」;push / pull 经 capabilities.approval:'command' 进跑命令档)
  const writesFiles = name === 'write_file' || name === 'edit_file' || name === 'multi_edit' || name === 'apply_patch' || name === 'git_commit' ||
    name === 'move_path' || name === 'copy_path' || name === 'delete_path' || opts?.widgetWrite === true ||
    // 插件工具经 capabilities.approval:'edit' 自声明并入写文件档(只改插件自己那份数据、不带路径的写;如 Showcase 存稿)。
    declared === 'edit';
  // 跑命令档(auto-edit 也要批):run_bash / kill_process / MCP 任意能力 / 后台起进程 / 给进程喂 stdin。
  // run_background + write_process_input = 启动任意 shell 进程并向其喂输入,危险性同 run_bash,纳入此档。
  // browser_task = 自主 agent 以用户身份操作已登录网站(点按/提交),危险性同档。
  const runsCommands =
    name === 'run_bash' || name === 'kill_process' || name === 'run_background' ||
    name === 'write_process_input' || name === 'browser_task' || name.startsWith('mcp__') ||
    // open_path 可能拉起程序(.app / .exe / 脚本);纯文档 / 普通文件夹在 gateToolCall 里按 openPathKnownSafe 先放行。
    name === 'open_path' ||
    // 接管了用户自己的 Chrome(browserTools.userBrowserEndpoint)时,点按 / 输入 / 页内执行 JS 就是以用户身份
    // 操作已登录网站,与 browser_task 同档;没接管时它们只动 Tangu 自己的后台浏览器,照旧免批。由调用方判定后传入。
    (opts?.userBrowser === true && USER_BROWSER_ACTIONS.has(name)) ||
    // 插件工具经 capabilities.approval:'command' 自声明并入本档(核心不硬编码插件工具名;如 computer-use 的 act_ui)。
    declared === 'command';
  if (mode === 'auto-edit') return runsCommands;
  // readonly(归一后已不可能再有别的值;即便有,也按最严的一档兜 —— 旧代码这里 return false = 未知档全放行)
  return writesFiles || runsCommands;
}

/**
 * 控制面(H1):agent 发起的「建出之后无人值守、以完全放行跑的工作」。前两档(readonly / auto-edit)
 * 每次都问、**不进「总允许」**;full-auto 放行;custom 规则照旧先裁决(deny / allow / ask)。
 * 这三个都是核心工具,按参数判定写在核心里(插件声明式 capabilities.approval 管不了「同一工具的某些动作」)。
 *   - manage_agent  : create / update(改的是别的 agent 下次怎么跑,含模型 / 工具 / 思考档);list / delete 免批
 *   - manage_schedule: set 且 auto=true(到期经 automation 管道以 full-auto 起跑);auto=false 纯规划免批。
 *                     例外:Muse 自己的后台周期给**自己**排的 auto 条目 —— 它们回灌进 Muse 的周期、按 Muse 当前档跑
 *                     (automation.ts 跳过 muse),不是提权;不豁免的话 ask/agent 档的 Muse 每个自排跟进都要排队等人批。
 *   - update_app_settings: 恒是(改的是本机 config.json:默认模型 / 辅助模型 / 语音 / 联网搜索 / 默认工作目录,之后每个会话都吃它)。
 *                     其中默认工作目录另按保护配置处理 —— 完全放行也问(见 gateToolCall 的 protectedAsk)。
 *   - manage_automation: set 且规则启用,并且含 agent_run / tool_call 步骤、或旧式 agent 简写(单步 agent_run);
 *                     更新时省略 actions = 保留旧动作链(upsertTrigger),看不到旧链 → 按控制面问(fail-closed)。
 *                     list / remove / 纯停用(enabled:false 且不同时写入 agent_run / tool_call / 旧式 agent)、
 *                     纯 notify / db 动作链、唤醒 Muse 的旧式规则免批。
 *   非 host 会话(本机引擎的 sandbox 会话)里控制面**不论档位**都问:sandbox 的 full-auto 是缺省值、只授权沙箱内的事,
 *   不是对「到点在 host 上以完全放行跑」的授权(见 gateToolCall)。
 * 解析口径逐一对齐各工具自己的校验(validateEntryInput 的 auto、validateTriggerInput 的 enabled / agent_slug)。
 */
export function controlPlaneCall(
  name: string,
  args: unknown,
  opts: { agentSlug?: string; museCycle?: boolean } = {},
): boolean {
  const a: Record<string, any> = args && typeof args === 'object' ? (args as Record<string, any>) : {};
  const action = String(a.action ?? '');
  if (name === 'manage_agent') return action === 'create' || action === 'update';
  if (name === 'manage_mcp') return !['list', 'check'].includes(action);
  if (name === 'update_app_settings') return true;
  if (name === 'manage_schedule') {
    if (action !== 'set' || !(a.auto === true || a.auto === 'true')) return false;
    const target = String(a.agent || opts.agentSlug || DEFAULT_AGENT_SLUG).trim(); // 与 manageSchedule.execute 同口径
    return !(opts.museCycle && target === MUSE_AGENT_SLUG);
  }
  if (name === 'manage_automation') {
    if (action !== 'set') return false;
    const agent = String(a.agent_slug ?? a.agent ?? '').trim(); // manageAutomation:agent_slug ?? agent;muse 归一为唤醒 Muse
    // 本次调用**写进去**的控制内容:非 Muse 的旧式 agent 简写,或含 agent_run / tool_call 的动作链(形状不对按最严)。
    const writesControl = (agent !== '' && agent !== MUSE_AGENT_SLUG) ||
      (a.actions != null && (!Array.isArray(a.actions) || a.actions.some((s: any) => {
        const t = String(s?.type || '');
        // A limited Muse run can only show a rule card; acceptance is the approval.
        return t === 'agent_run' || t === 'tool_call' || t === 'send_message' && !opts.museCycle;
      })));
    // 停用(validateTriggerInput:缺席=启用)只在**不写入**控制内容时免批:停用的同时改写 agent_run 链 / 旧式 agent 的 prompt,
    // 用户之后在面板里一键重新启用,跑的就是模型写的那条链(面板不显示改动)。省略 actions 的纯停用照旧免批。
    if (a.enabled !== undefined && !a.enabled) return writesControl;
    if (writesControl) return true;
    // 启用且省略 actions 的更新 = 保留旧动作链(upsertTrigger),分类器看不到旧链 → 按控制面问(fail-closed);null = 显式清空。
    return a.actions === undefined && !!String(a.id ?? '').trim();
  }
  return false;
}

/** controlPlaneCall 可能为真的工具(闸门据此决定要不要为非 host 调用解析参数)。 */
const CONTROL_PLANE_TOOLS = new Set(['manage_agent', 'manage_schedule', 'manage_automation', 'update_app_settings', 'manage_mcp']);

/*
 * 审批预览的排版(Codex 09-25 二轮 #2)。控制面审批卡的待批内容**一个字都不省**:无人值守要跑的提示词、tool_call 的参数、
 * Agent 的指令 / 人格 / 工具名单 —— 桌面 / TUI 审批卡、通道卡与 Muse 代批判官都只看得到 preview(Codex 09-25 P1)。
 * **换行不折**:旧口径把所有空白折成一个空格,`echo ok # safe\nrm -rf ~/Documents` 显示成一行,后一条命令看着像在注释里。
 * 所以:
 *   - 内容字段(命令 / 提示词 / 指令 / 人格 / 正文 / stdin / 浏览器任务)换行与缩进原样;结构化预览(manage_*)里多行的值排成块,
 *     每行带固定前缀 PREVIEW_GUTTER —— 内容行冒充不了结构行(「· tools → […]」),截断标记落在块外、不带前缀;
 *     tool_call 步骤 / 兜底分支(mcp__ 等)的参数里,顶层含换行的字符串值同样抽出来排成块(`args.<键>:`),其余照旧 JSON;
 *     **要执行的值**(这些参数、write_process_input 的 stdin)首尾的换行不吞:写成块前的 `[starts with "…" · ends with "…"]`,
 *     只剩一行时整值写 JSON 字面量(见 execBlock;对交互进程一个空行就是一次回车);
 *   - 标识类字段(slug / 名字 / id / 模型 / 日期 / 工具名)保持单行,换行写成可见的 `\n`,不静默折掉;
 *   - 整段预览最后过一遍 previewText:C0(留 \t \n)/ C1 / 零宽 / 方向控制 / 行段分隔符换成可见转义(见 SPOOF_CHARS);
 *     **长空白串**(不论行首行中,宽于 MAX_BLANK_COLS 列)换成可见的 `[N spaces]` —— pre-wrap 的卡片里,一长串空白挂在
 *     行尾(CSS 对 pre-wrap 行尾空白无条件 hang),其后的文字**与卡片宽度无关地**软换行到第 0 列、不带前缀,冒充结构行
 *     (Codex 09-25 三轮 #5;280/400/640px 实测都落在第 0 列)。缩进与对齐在阈值内原样。
 *   - 前缀只挡得住「硬换行」:卡片比内容行窄时,普通长行照样软换行到第 0 列。所以引擎补的事实(改哪个 agent、审批档)
 *     放第一行、在任何模型内容之前(controlPreview),不靠排在末尾的位置说话 —— 收件箱按 2000 字截断时也截不掉它。
 * 客户端原样显示(桌面 .approval-preview 是 pre-wrap;TUI 的 Ink Text 认 \n;通道按行切条)。界面要折叠自己折,不能在这里省。
 */
/** 块内容行的前缀(结构化预览里多行的值)。 */
export const PREVIEW_GUTTER = '  │ ';
// 能在展示面上伪装内容的字符:C0 控制符(不含 \t \n;\r 单独出现时也算 —— 终端里它把光标拉回行首、覆盖前文)、DEL、
// C1(8 位 CSI 0x9B 真终端会解释,TUI 就跑在终端里)、软连字符、阿拉伯字母标记、蒙古文元音分隔符、零宽空格、
// LRM / RLM、行 / 段分隔符(浏览器里会断行)、方向嵌入 / 覆盖 / 隔离、word joiner 与不可见运算符、BOM。
// 换成**可见**转义而不是空格:空格能把伪装后的串变得像无害的,可见的 \u202E 会让人多看一眼。
// ZWNJ / ZWJ(U+200C / U+200D)不在内:波斯文、印地文与 emoji 序列正常要用它们,单独出现也改不了显示顺序。
const SPOOF_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00AD\u061C\u180E\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g;
/** 一段横向空白(行首行中都算)宽过这么多列(tab 按 8 列)就换成可见标记。24 = 六级 4 空格缩进 / 三个 tab 仍原样;
 *  桌面卡片 / 终端都宽过它,挂在行尾的空白推不走后面的文字(见上方排版说明)。 */
const MAX_BLANK_COLS = 24;
/** String.replace 的回调:run 是一段极大的横向空白,at 是它在 all 里的位置。 */
const blankRun = (run: string, at: number, all: string): string => {
  // 块前缀(行首的 PREVIEW_GUTTER)末尾那个空格和内容的行首缩进连成一串:它不算内容,原样留着
  const lead = at >= 3 && all.startsWith(PREVIEW_GUTTER, at - 3) && (at === 3 || all[at - 4] === '\n') ? run[0] : '';
  const content = run.slice(lead.length);
  let cols = 0;
  for (const c of content) cols += c === '\t' ? 8 : 1;
  if (cols <= MAX_BLANK_COLS) return run;
  // 无损:按「同种字符」分段、保序写出种类与个数(`[1 tab + 25 spaces]` ≠ `[25 spaces + 1 tab]`)。
  // 待写入的内容里空白的种类与顺序有语义(Makefile 配方行必须 tab 开头),旧版一律写成 `[N whitespace chars]` 会把两者显示成同一份(Codex 09-26 五轮)。
  const label = (c: string, n: number): string =>
    c === ' ' ? `${n} space${n === 1 ? '' : 's'}` : c === '\t' ? `${n} tab${n === 1 ? '' : 's'}` : `${n} × U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  const groups = content.match(/(.)\1*/gsu) || [];
  const desc = groups.map((g) => label(g[0], g.length)).join(' + ');
  // 两侧各留一个空格与邻字隔开;行首 / 行尾不补
  const before = lead || (at === 0 || all[at - 1] === '\n' ? '' : ' ');
  const end = at + run.length;
  const after = end === all.length || all[end] === '\n' ? '' : ' ';
  return `${before}[${desc}]${after}`;
};
/** 审批预览的展示净化:保留换行、缩进与制表符,其余能伪装显示的字符换成可见转义(\x1B、\u202E);CRLF 归一为 \n、去掉末尾空白;
 *  宽过 MAX_BLANK_COLS 列的空白串换成 `[N spaces]`(见上方排版说明)。
 *  approvalPreview 的返回值已经过这一道;收件箱 / 其它要**多行**展示预览的地方复用它(单行的 LOG / 标题照旧用 displayText)。 */
export function previewText(s: unknown): string {
  return String(s ?? '')
    .replace(/\r\n/g, '\n')
    .replace(SPOOF_CHARS, (c) => {
      const n = c.charCodeAt(0);
      return n < 0x100 ? `\\x${n.toString(16).toUpperCase().padStart(2, '0')}` : `\\u${n.toString(16).toUpperCase().padStart(4, '0')}`;
    })
    // 不用 .replace(/\s+$/, ''):一长串空白后面跟着别的字(`"yes<空白>"` 的引号、`[ends with "<空白>"]`)时它是平方级
    // (9 万个空格 ≈ 3.6s,同步卡在审批闸里,入队时 storedPreview 还再来一遍 —— 三轮 C #2)。trimEnd 线性,剥的字符集相同
    // (WhiteSpace + LineTerminator,与 \s 同一张表)。
    .trimEnd()
    // 净化之后剩下的横向空白:空格、\t、NBSP、U+1680、U+2000–U+200A、U+202F、U+205F、U+3000(\v \f \r 已转义)
    .replace(/[^\S\n]+/g, blankRun);
}
/** 标识类字段:单行,换行写成可见的 `\n`(不折、不丢)。其余控制符由 previewText 统一转义。 */
const full = (v: unknown): string => String(v ?? '').trim().replace(/\r?\n/g, '\\n');
/** 写类工具的路径:同 full 单行、换行可见,但**不去首尾空白** —— 工具按原串解析路径,去掉空格显示的就是另一个路径。
 *  普通路径与旧口径逐字相同(`${args.path}`);路径里的换行不再在卡上另起一行冒充结构行(见 deferredPreview 的块)。 */
const pathLine = (v: unknown): string => String(v).replace(/\r?\n/g, '\\n');
/** 内容字段:换行与缩进原样。单行 → 原样(去首尾空白);多行 → 以换行开头、每行带 PREVIEW_GUTTER、以换行结尾的块
 *  (只去掉开头的空行与末尾空白,首行缩进也保留)。拼接用 labeled / joinParts,块后面的结构从新的一行起。 */
const body = (v: unknown): string => {
  const s = String(v ?? '').replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  if (!s.includes('\n')) return s.trim();
  return `\n${s.split('\n').map((l) => (l ? PREVIEW_GUTTER + l : PREVIEW_GUTTER.trimEnd())).join('\n')}\n`;
};
/** 可执行的值(write_process_input 的 stdin、tool_call 步骤 / mcp__ 等兜底分支的参数)排成块:**每个换行都看得见**
 *  (Codex 09-25 三轮 B #2)。body() 是给提示词这类正文用的,去掉开头的空行与末尾空白 —— 对要执行的值那就是吞掉回车:
 *  发按键的 `"\nyes\n"` 显示成 `args.input: yes`,实际先回车、再 yes、再回车。所以:
 *    - 剥出开头的空白行(start 之前)与末尾空白(end 之后,含换行 / \r / 空格);都在**原串**上算,\r\n 与单独的 \r 原样进 JSON;
 *    - 中间是多行 → 照旧排块(两端没有空白时与 body 逐字相同);两端有东西时,块**前**加一行不带前缀的结构行
 *      `[starts with "…" · ends with "…"]`(JSON 字面量,每个 \n 都写出来;内容行都带前缀,冒充不了)。
 *      「ends with」也写在块前,不写在块后:引擎补的事实放在模型内容之前(见上方排版说明),长脚本被收件箱 / LOG / 通道
 *      截断时截不掉它。不整值退成 JSON:脚本几乎都以换行结尾,整段 JSON 会把三轮 #6 的多行命令打回一行;
 *    - 中间只剩一行(含全空白)→ undefined:调用方整值写 JSON 字面量(withArgs 留在参数 JSON 里)。
 *  不用 /\s+$/ 剥末尾:对 10 万字的参数是平方级(5 万个空格 + 1 个字 ≈ 1s);开头按行走一遍,线性。 */
const execBlock = (s: string): string | undefined => {
  let start = 0;
  for (let nl = s.indexOf('\n'); nl !== -1 && !s.slice(start, nl).trim(); nl = s.indexOf('\n', start)) start = nl + 1;
  const end = start + s.slice(start).trimEnd().length;
  const core = s.slice(start, end);
  if (!core.includes('\n')) return undefined;
  const lines = core.replace(/\r\n/g, '\n').split('\n').map((l) => (l ? PREVIEW_GUTTER + l : PREVIEW_GUTTER.trimEnd()));
  const edges = [
    start ? `starts with ${JSON.stringify(s.slice(0, start))}` : '',
    end < s.length ? `ends with ${JSON.stringify(s.slice(end))}` : '',
  ].filter(Boolean).join(' · ');
  return `\n${edges ? `[${edges}]\n` : ''}${lines.join('\n')}\n`;
};
/** `label: 值`;值是块时冒号后直接换行。 */
const labeled = (label: string, b: string): string => (b.startsWith('\n') ? `${label}:${b}` : `${label}: ${b}`);
/** 按分隔符拼接;前一段以块结尾(已换行)时分隔符去掉行首空格,不把结构接在内容行后面。 */
const joinParts = (parts: string[], sep = ' · '): string =>
  parts.reduce((acc, p, i) => (i === 0 ? p : `${acc}${acc.endsWith('\n') ? sep.trimStart() : sep}${p}`), '');
/** 参数原样 JSON(不折空白:字符串里的换行按 \n 转义,一个字符不丢;方向控制符由 previewText 转义)。 */
const asJson = (v: unknown): string => {
  try { return JSON.stringify(v ?? {}) ?? String(v); } catch { return String(v); }
};
/** `head {参数 JSON}`;参数对象里**顶层**的多行字符串值(命令、脚本、正文)抽出来排成 `args.<键>:` 块,其余键照旧 JSON
 *  (Codex 09-25 三轮 #6:无人值守 tool_call run_bash 的 `echo ok # safe\nrm -rf ~` 在单行 JSON 里只剩一个可见的 \n 区分)。
 *  块走 execBlock:首尾的换行 / 空白行写成块前的 `[starts with … · ends with …]`,不吞(三轮 B #2)。
 *  去掉首尾空白后只剩一行的值(`"\nyes\n"`、`"yes\n\n"`)与全空白的值留在 JSON 里 —— 每个 \n 都转义可见。
 *  只看顶层:嵌套对象里的字符串照旧 JSON 转义,一个字符不丢。 */
const withArgs = (head: string, v: unknown): string => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return `${head} ${asJson(v)}`;
  const rest: Record<string, unknown> = {};
  const blocks: string[] = [];
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const block = typeof val === 'string' ? execBlock(val) : undefined;
    if (block) blocks.push(labeled(`args.${full(k)}`, block));
    else rest[k] = val;
  }
  if (!blocks.length) return `${head} ${asJson(v)}`;
  return joinParts([Object.keys(rest).length ? `${head} ${asJson(rest)}` : head, ...blocks]);
};
/**
 * 卡上写的必须是**实际落盘**的那一份(09-25 评审 #4):写全之后卡片展示的是原始参数,而各工具落盘前会截断 ——
 * agent_run / 旧式 prompt 500、日程 prompt 4000 / description 500、notify 正文 4000、Agent 指令 / 人格 100k。
 * 模型在 500 字之后补一句「更正:什么都别删」,卡上看得见、存下来的却没有。所以控制面三件先过各自的校验
 * (validateTriggerInput / validateEntryInput / buildAgentDef,都是纯同步函数)再渲染;截掉了就明说。
 * 校验不过 = 工具会报错、什么都不存 → 退回原始参数渲染(不把校验的中文错误语塞进英文卡片)。
 */
const savedText = (saved: string, raw: unknown): string => {
  const shown = body(saved);
  if (String(raw ?? '').trim() === saved.trim()) return shown;
  // 块:标记单独一行、不带前缀 —— 内容写不出「看着没截断」的样子
  const mark = `[truncated: only the first ${saved.length} characters are saved]`;
  return shown.endsWith('\n') ? `${shown}${mark}` : `${shown} ${mark}`;
};

/** manage_agent 的参数 → buildAgentDef 会存下的那份(与 manageAgent.execute 的映射同口径;existing=null 只取字段校验 / 截断)。
 *  轮数低于下限的由工具自己拒(且会触发 clamp 的告警),不传进来。缺 name / system_prompt → buildAgentDef 抛 → undefined。 */
function savedAgentFields(args: any): NormalAgentDef | undefined {
  const iter = Number(args.max_iterations);
  try {
    return buildAgentDef('preview', null, {
      name: String(args.name ?? ''),
      nameZh: args.name_zh != null ? String(args.name_zh) : undefined,
      nameEn: args.name_en != null ? String(args.name_en) : undefined,
      description: args.description != null ? String(args.description) : undefined,
      model: args.model != null ? String(args.model) : undefined,
      tools: Array.isArray(args.tools) ? args.tools.map((t: unknown) => String(t)) : undefined,
      thinkingLevel: args.thinking_level,
      maxIterations: Number.isFinite(iter) && iter >= AGENT_MAX_ITERATIONS_MIN ? iter : undefined,
      systemPrompt: String(args.system_prompt ?? ''),
      soul: args.soul != null ? String(args.soul) : undefined,
    });
  } catch {
    return undefined;
  }
}

/** 给审批弹窗用的人类可读预览（从 tool 参数里抽要害）。多行内容原样保留(见 previewText 上方的排版说明),
 *  返回前整段过 previewText。
 *  opts.keptActions:manage_automation 更新且省略 actions 时,闸门读到的旧动作链(undefined = 没读 / 读不到;
 *  null 或 [] = 旧规则没有动作链)。 */
export function approvalPreview(call: ToolCall, opts: { keptActions?: unknown[] | null; profile?: AppProfile } = {}): string {
  return previewText(rawPreview(call, opts));
}

/** approvalPreview 的结构化版(只有散文类预览有;命令 / 路径类原样就是对的,不翻)。串值与英文那份同一道 previewText。 */
export function approvalPreviewI18n(call: ToolCall): ApprovalPreviewI18n | undefined {
  const args = parseCallArgs(call);
  const name = call.function.name;
  const p = name === 'forsion_account_action' ? accountActionPreviewI18n(args) : name === 'publish_web_page' ? webPublishPreviewI18n(args) : undefined;
  if (!p?.vars) return p;
  return { key: p.key, vars: Object.fromEntries(Object.entries(p.vars).map(([k, v]) => [k, typeof v === 'number' ? v : previewText(v)])) };
}

const profileOrUndefined = (): AppProfile | undefined => {
  try { return deps().profile; } catch { return undefined; }
};

/** approvalPreview 的未净化版本:末尾可能是块(以换行结尾),controlPreview 据此在后面接补充信息。 */
function rawPreview(call: ToolCall, opts: { keptActions?: unknown[] | null; profile?: AppProfile } = {}): string {
  let args: any = {};
  try {
    args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch {
    /* ignore */
  }
  const name = call.function.name;
  if (name === 'run_bash') return `$ ${String(args.command ?? '').trim()}`;
  // 写类四件在实时卡上只写一行摘要(桌面卡按参数自己算 diff);无人值守排队的那份由 deferredPreview 接上完整改动。
  if (name === 'write_file') return `write ${pathLine(args.path)} (${String(args.content ?? '').length} chars)`;
  if (name === 'edit_file') return `edit ${pathLine(args.path)}`;
  if (name === 'multi_edit') return `multi_edit ${pathLine(args.path)} (${Array.isArray(args.edits) ? args.edits.length : '?'} edits)`;
  if (name === 'run_background') return `bg$ ${String(args.command ?? '').trim()}`;
  if (name === 'move_path') return `move ${pathLine(args.from)} → ${pathLine(args.to)}${args.overwrite === true ? ' (overwrite)' : ''}`;
  if (name === 'copy_path') return `copy ${pathLine(args.from)} → ${pathLine(args.to)}${args.overwrite === true ? ' (overwrite)' : ''}`;
  if (name === 'delete_path') return `${args.permanent === true ? 'delete permanently' : 'move to trash'} ${pathLine(args.path)}`;
  if (name === 'open_path') return `open ${pathLine(args.path)}`;
  if (name === 'muse_space') return widgetWrite(call) ? `save Muse widget ${pathLine(args.name ?? '')}` : `update Muse's Space layout`;
  // 带 widget 的卡:不把整份 HTML 铺到卡上
  if (widgetWrite(call) && name !== 'manage_widget') {
    const w = args.widget && typeof args.widget === 'object' ? args.widget : {};
    return w.id ? `change widget ${pathLine(w.id)} from rev ${pathLine(w.expectedRev)}${Array.isArray(args.edits) ? ` (${args.edits.length} edits)` : ''}` : `save widget ${pathLine(w.name ?? '')}`;
  }
  if (name === 'write_process_input') {
    // 与 run_bash 同档,写全不截(Codex 09-25 三轮 #3:旧口径截到 80 字,`echo ok` + 80 个空格 + `\nrm -rf ~` 卡上只剩 echo ok)。
    // 取值与工具同口径:input 不是字符串 = 空 = 只轮询。
    const inp: string = typeof args.input === 'string' ? args.input : '';
    const head = `→ proc ${full(args.process_id)}`;
    if (!inp) return `${head}: (poll)`;
    // 单独的 Ctrl-C:工具不写 stdin,改发 SIGINT,也不补换行(processRegistry.writeStdin 的 CTRL_C 分支)。
    // 只写在头部、不带冒号:内容一律在 `: ` 之后,单行输入写不出这个样子(process_id 伪造不了:对不上进程,工具直接报错)。
    if (inp === '\x03') return `${head} (Ctrl-C → SIGINT)`;
    // 卡上写的是**实际写进 stdin 的字节**(Codex 09-25 三轮 C #1):工具默认在 input 后再补一个 \n
    // (hostProcess.ts `append_newline !== false` → writeStdin 写 `data + '\n'`)。只写 input 就少一个回车 ——
    // `"\nyes\n"` 卡上两个 \n,实际三个,多出来的那个能确认下一个 [Y/n]。所以 sent = 真正写出去的那串:
    //   - 默认补换行、单行、两端无空白 → 原样(`yes` = 敲 yes 再回车,最常见的一种)。长得像引擎自己写的形态的除外:
    //     一行字 `(poll)` 原样写就是「只轮询、什么都不写」的卡,实际敲字再回车;以 `"` 开头的读起来是 JSON 字面量 —— 都按字节写;
    //   - 其余一律按 sent 渲染,与 tool_call / mcp__ 参数同一套(execBlock,三轮 B #2):中间是多行 → 块,块里的行就是字节,
    //     首尾写成块前的 `[starts with … · ends with …]`(默认模式下至少有 ends with "\n");否则整串 JSON 字面量,每个 \n 都在;
    //   - append_newline:false → 头部标 `(no trailing newline)`,且单行也写成 JSON 字面量:与默认模式的 `yes` 一眼分得开。
    //     标记同样在冒号之前,内容冒充不了。取值与工具同口径:只有布尔 false 才不补(字符串 "false" 照样补)。
    const append = args.append_newline !== false;
    if (append && !inp.includes('\n') && inp === inp.trim() && inp !== '(poll)' && !inp.startsWith('"')) return `${head}: ${inp}`;
    const sent = append ? `${inp}\n` : inp;
    return labeled(append ? head : `${head} (no trailing newline)`, execBlock(sent) ?? JSON.stringify(sent));
  }
  if (name === 'apply_patch') {
    const n = (String(args.patch ?? args.input ?? '').match(/^\*\*\* (?:Add|Update|Delete) File:/gm) || []).length;
    return `apply_patch (${n} file change(s))`;
  }
  if (name === 'kill_process') return `kill process ${args.process_id ?? ''}`;
  if (name === 'update_session_settings') {
    const parts = [args.model ? `model → ${args.model}` : '', args.thinking_level ? `thinking → ${args.thinking_level}` : ''].filter(Boolean);
    return `session settings: ${parts.join(' · ') || '(nothing)'}${args.reason ? ` — ${String(args.reason).slice(0, 200)}` : ''}`;
  }
  if (name === 'forsion_account_action') return accountActionPreview(args);
  if (name === 'publish_web_page') return webPublishPreview(args);
  if (name === 'manage_mcp') return mcpSettingsPreview(args);
  if (name === 'update_app_settings') {
    const v = args.values && typeof args.values === 'object' && !Array.isArray(args.values) ? (args.values as Record<string, unknown>) : {};
    const parts = Object.entries(v).map(([k, x]) => `${String(args.section ?? '')}.${k} → ${JSON.stringify(x)}`);
    return `app settings: ${parts.join(' · ') || '(nothing)'}${args.reason ? ` — ${String(args.reason).slice(0, 200)}` : ''}`;
  }
  // 接管用户 Chrome 时 browser_console 要批:用户批的是整段页内 JS,不许在 200 字处截断藏住后半段(Codex 09-24 #5)
  if (name === 'browser_console') return args.expression != null ? `browser_console — run JS in the page:\n${String(args.expression)}` : 'browser_console (read console/errors)';
  if (name === 'browser_task') {
    // 以用户身份操作已登录网站,与 run_bash 同档:任务全文写出,不在 160 字处截断(Codex 09-25 三轮 #3)
    const domains = Array.isArray(args.allowed_domains) && args.allowed_domains.length ? ` [${args.allowed_domains.map(full).join(', ')}]` : '';
    return labeled(`browser_task${domains}`, body(args.task));
  }
  // 控制面三件:审批卡(旧客户端不认 reason.kind='control')和 Muse 代批判官都只看得到 preview ——
  // 截断的 JSON 答不了「它要建什么、谁到时候无人值守去跑、跑什么」。
  if (name === 'manage_agent') {
    const act = String(args.action ?? '');
    if (act !== 'create' && act !== 'update') return `manage_agent ${act}${args.slug ? ` ${full(args.slug)}` : ''}`;
    // 只列模型本次传了的字段(省略的由 manageAgent 保留原值);值取落盘那份。description 进 Agent 系统提示的 Identity 段,同样要写出来。
    const sv = savedAgentFields(args);
    const iter = Number(args.max_iterations);
    const parts = [
      args.description != null ? labeled('description', sv ? savedText(sv.description, args.description) : body(args.description)) : '',
      args.model != null ? `model → ${sv ? full(sv.model) || '(session model)' : full(args.model)}` : '',
      args.thinking_level != null ? `thinking → ${sv ? sv.thinkingLevel || '(not set)' : full(args.thinking_level)}` : '',
      Array.isArray(args.tools) ? `tools → [${(sv ? sv.tools : args.tools).map(full).join(', ')}]` : '',
      args.max_iterations != null
        ? `max_iterations → ${sv && Number.isFinite(iter) && iter >= AGENT_MAX_ITERATIONS_MIN ? sv.maxIterations : full(args.max_iterations)}`
        : '',
      args.system_prompt != null ? labeled('instructions', sv ? savedText(sv.systemPrompt, args.system_prompt) : body(args.system_prompt)) : '',
      args.soul != null ? labeled('persona', sv ? savedText(sv.soul ?? '', args.soul) : body(args.soul)) : '',
    ].filter(Boolean);
    return joinParts([`manage_agent ${act} ${args.slug ? full(args.slug) : '(slug from name)'} "${sv ? full(sv.name) : full(args.name)}"`, ...parts]);
  }
  if (name === 'manage_schedule') {
    const act = String(args.action ?? '');
    const who = args.agent ? ` for agent "${full(args.agent)}"` : '';
    if (act !== 'set') return `manage_schedule ${act}${who}${args.id ? ` ${full(args.id)}` : ''}`;
    const auto = args.auto === true || args.auto === 'true';
    // description 到点拼进无人值守 kickoff 的「Context:」(automation.scheduleMessage),与 prompt 同样是要跑的指令(评审 #2)。
    const v = validateEntryInput(args);
    const prompt = v.ok ? savedText(v.value.prompt, args.prompt) : body(args.prompt);
    const desc = v.ok ? (v.value.description ? savedText(v.value.description, args.description) : '') : body(args.description);
    return joinParts([
      `manage_schedule set ${args.id ? full(args.id) : '(new)'}${who}: "${v.ok ? full(v.value.name) : full(args.name)}" @ ${full(args.date || '?')}` +
        `${args.repeat ? ` every ${full(args.repeat)}` : ''}`,
      auto ? labeled('runs unattended when due', prompt) : 'planning only',
      desc ? labeled('context', desc) : '',
    ].filter(Boolean));
  }
  if (name === 'manage_automation') {
    const act = String(args.action ?? '');
    if (act !== 'set') return `manage_automation ${act}${args.id ? ` ${full(args.id)}` : ''}`;
    const when = [args.cond_type, args.datetime || args.interval || args.time || args.match || args.path || args.event || (args.params ? JSON.stringify(args.params) : '')]
      .filter(Boolean).map(full).join(' ');
    // 本次写入的动作链 / 旧式 prompt 取校验后的那份(见 savedText)。cond 换成 manual 只为绕开这里给不了的 cwd / vault
    // (file_chars_gte / db_changed 要),动作与 prompt 的校验与 cond 无关;与工具同样 allowToolCall=false。
    // cond 真不合法时工具照样报错、什么都不存 —— 卡上多写了几个字,不放宽任何东西。
    const v = validateTriggerInput({ ...args, agent_slug: args.agent_slug ?? args.agent, cond_type: 'manual' });
    const agent = v.ok ? (v.value.agentSlug ?? '') : String(args.agent_slug ?? args.agent ?? '').trim();
    const newActions: unknown = v.ok ? v.value.actions : args.actions;
    const legacyPrompt = v.ok ? savedText(v.value.prompt ?? '', args.prompt) : body(args.prompt);
    // 原始参数里同一步的原文(按下标对齐,校验不改顺序):截断标记要拿它比。kept 链是已落盘的值,没有原文 → 不标。
    const rawSteps: any[] = v.ok && Array.isArray(args.actions) ? args.actions : [];
    // 每步写全:agent_run 的整段提示词、tool_call 的整份参数、notify 正文、多维表写入的目标与单元格。
    const renderSteps = (list: any[], raw: any[] = []): string => joinParts(list.map((s: any, i: number) => {
      const t = String(s?.type || '?');
      const text = (key: 'prompt' | 'body'): string => (raw[i] ? savedText(String(s?.[key] ?? ''), raw[i]?.[key]) : body(s?.[key]));
      if (t === 'agent_run') return labeled(`agent_run "${full(s.agentSlug || s.agent_slug)}" unattended`, text('prompt'));
      if (t === 'send_message') return labeled(
        `send_message as "${full(s.agentSlug)}" → ${full(s.delivery)} (${full(s.source)})`,
        text(s.source === 'agent' ? 'prompt' : 'body'),
      );
      if (t === 'tool_call') return withArgs(`tool_call ${full(s.tool)}`, s.args);
      if (t === 'notify') return s.body ? labeled(`notify "${full(s.title)}"`, text('body')) : `notify "${full(s.title)}"`;
      const { type: _t, path: p, ...rest } = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
      return `${t}${p ? ` ${full(p)}` : ''}${Object.keys(rest).length ? ` ${asJson(rest)}` : ''}`;
    }), ' → ');
    // 更新且省略 actions = 保留旧链(upsertTrigger);旧式 agent / prompt 则按本次参数整量覆写。
    // 闸门读得到旧链时经 opts.keptActions 传进来,让用户看见批的这条规则到点**实际**跑什么(评审 #7)。
    const keeps = args.actions === undefined && !!args.id;
    const kept = keeps && Array.isArray(opts.keptActions) && opts.keptActions.length ? opts.keptActions : undefined;
    const steps = Array.isArray(newActions)
      ? renderSteps(newActions, rawSteps)
      : kept
        ? `keeps existing actions: ${renderSteps(kept)}`
        : agent && agent !== MUSE_AGENT_SLUG
          ? labeled(`agent_run "${full(agent)}" unattended`, legacyPrompt)
          : keeps && opts.keptActions === undefined ? '(actions unchanged)' : 'wake Muse';
    const off = args.enabled !== undefined && !args.enabled ? ' (disabled)' : args.observe === true ? ' (observe only)' : '';
    return joinParts([`manage_automation set ${args.id ? full(args.id) : '(new)'}${off}: "${full(args.desc)}"`, `when ${when || '?'}`, steps]);
  }
  // 官方插件(签名捆绑包,plugins/official.ts)自己写的卡面文案:只在兜底处生效,覆盖不了上面任何内置分支;
  // 同名工具里有一份非官方的就不给(declaredApprovalPreview)。抛错 / 不是字符串 → 退回整份参数。外层 approvalPreview 照旧过 previewText。
  // 同名碰撞按本次 run 的 profile(执行侧按它解析)与部署基线两份一起查(Codex 10-27 #2)。
  const custom = declaredApprovalPreview(name, opts.profile, profileOrUndefined());
  if (custom) {
    try {
      const text = custom(args);
      if (typeof text === 'string') return text;
    } catch { /* 退回整份参数 */ }
  }
  // 兜底(mcp__ 任意能力、插件声明 command 档的工具):整份参数,不在 200 字处截断(Codex 09-25 三轮 #3);多行字符串排成块(#6)
  return withArgs(name, args);
}

/** 要落盘的值(写入内容 / 替换前后的文本 / 补丁):与 tool_call 参数同一套(execBlock)—— 多行排块、每行带前缀,
 *  首尾的换行 / 空白写成块前的 `[starts with … · ends with …]`;只剩一行(含空串、全空白)→ 整值 JSON 字面量,一个字符不丢。 */
const exactValue = (label: string, v: string): string => labeled(label, execBlock(v) ?? JSON.stringify(v));

/** 写类工具**完整的待落盘改动**;取值与各工具的 execute 逐一同口径(hostExec.ts write_file / edit_file / multi_edit、
 *  applyPatch.ts),卡上写的就是批准后落盘的那份。非写类 → undefined。 */
function pendingChange(call: ToolCall): string | undefined {
  const name = call.function.name;
  if (!WRITE_TOOLS.has(name)) return undefined;
  const args: any = parseCallArgs(call) ?? {}; // 与 executeTool 同:坏 JSON 按 {} 跑
  if (name === 'write_file') return exactValue('content', String(args.content ?? ''));
  if (name === 'edit_file') {
    return joinParts([exactValue('old_string', String(args.old_string ?? '')), exactValue('new_string', String(args.new_string ?? ''))], '\n');
  }
  if (name === 'multi_edit') {
    // 不是非空数组 = 工具直接报错、什么都不写;照样原样写出来,不猜
    if (!Array.isArray(args.edits) || !args.edits.length) return `edits: ${args.edits === undefined ? '(missing)' : asJson(args.edits)}`;
    return joinParts(args.edits.flatMap((e: any, i: number) => [
      exactValue(`edits[${i}].old_string`, String(e?.old_string ?? '')),
      exactValue(`edits[${i}].new_string`, String(e?.new_string ?? '')),
    ]), '\n');
  }
  return exactValue('patch', String(args.patch ?? args.input ?? '')); // apply_patch
}

/**
 * 无人值守排队(收件箱审批卡 / Muse 待批清单)存的预览(Codex 09-26 四轮 #1):闸门给的 preview(与实时卡同一份摘要,
 * 越界写带 `⚠ Write outside the workspace` 前缀)之后,写类工具再接上**完整的待落盘改动** —— write_file 的全文、
 * edit_file 的 old/new、multi_edit 的每一处、apply_patch 的补丁原文。实时卡由桌面按参数自己算 diff;收件箱与 Muse 清单
 * 只渲染存下来的这份,旧口径只有 `write /path (N chars)`,用户批的是看不见的内容,批准却按完整参数落盘。
 * 整段过 previewText(换行保留、伪装字符转义、宽空白标记);放不下 STORED_PREVIEW_MAX 由 queueApproval 拒绝排队。
 * 单行的 LOG / 收件箱标题 / 给模型的回话照旧用短 preview 经 displayText 折叠,不走这里。
 */
export function deferredPreview(call: ToolCall, preview: string): string {
  const change = pendingChange(call);
  return previewText(change === undefined ? preview : joinParts([preview, change], '\n'));
}

/**
 * deferredPreview 的逆:从存下的预览取回闸门那行摘要,给**单行**的展示面用(批准 / 拒绝 / 撤回的 LOG 行、收件箱回执标题)
 * —— 写类行存的是摘要 + 完整改动,整段 displayText 折叠会把文件内容片段塞进给模型读的 LOG 与收件箱标题(Codex 09-26 四轮复核 #2)。
 * 写类工具的闸门摘要一定是单行:rawPreview 的四个分支只有 `write|edit|multi_edit <pathLine(path)> …` 与
 * `apply_patch (N file change(s))`,pathLine 把 \n 写成可见的 `\n`,孤立的 \r、U+2028/2029 在 SPOOF_CHARS 里,
 * 闸门交出来之前已过 previewText 转义;越界前缀也是单行 —— 所以第一个换行就是 joinParts 接改动的那个。
 * 非写类原样返回:run_bash 等多行预览本身就是动作,整段折进 LOG,拆第一行会让第二条命令从 LOG 里消失。
 */
export function deferredSummary(tool: string, stored: unknown): string {
  const s = String(stored ?? '');
  return WRITE_TOOLS.has(tool) ? s.split('\n', 1)[0] : s;
}

/**
 * 拒绝的模型面文案(英文),按原因区分 —— ApprovalDecision.rejectReason 是唯一载体:
 *   - 规则 / hook / 无人值守排队:各自在产生处写 rejectReason(`Denied by approval rule: …` 等);
 *   - 中止(用户停了 run、审批还挂着):ABORTED_REJECT_REASON;
 *   - 用户在审批卡 / 通道里点了拒绝:决定体不带 rejectReason → 消费方回落 USER_REJECT_REASON。
 * 旧文案是写死的中文「用户拒绝了该操作。」,且三种原因共用,模型分不清是被拒、被停还是被规则挡。
 * 「用户拒绝」那句放在 contracts/toolRejection(桌面的过程行据此认出「已拒绝」,不当失败)。
 */
export { USER_REJECT_REASON } from '../contracts/toolRejection.js';
export const ABORTED_REJECT_REASON =
  'The run was stopped while this tool call was waiting for approval, so it was NOT run.';
export const UNATTENDED_REJECT_REASON = 'This unattended run cannot ask for approval, so the action was not performed.';

// 同 run 审批串行化(Codex 评审 07-30 #2):TUI 的审批 UI 是单槽,通道端收到首个决定即退订——
// 并行子代理同时弹审批会互相顶掉,后到的一直挂到超时。同 run 的请求排队逐个发布。
const approvalQueues = new Map<string, Promise<unknown>>(); // runId -> 队尾
const SUPERSEDED_REJECT_REASON = 'The user changed the request before approval. Reassess the current turn.';
interface ApprovalRequestOptions {
  parked?: boolean;
  browser?: BrowserApprovalInfo;
  approvalTurnIsCurrent?: () => boolean;
  /** Only the executing device can approve (in addition to reason.kind === 'protected'). */
  localOnly?: boolean;
  /** Plugin pre-authorization consent card (see Pending.consent). */
  consent?: boolean;
  /** Only the owner plugin can approve (see Pending.pluginOnly). */
  pluginOnly?: boolean;
  /** See Pending.runOwner / Pending.toolOwner (who may answer through plugins/runs.ts). */
  runOwner?: string;
  toolOwner?: string;
}
// 审批托盘客户端起的 run(POST /agent/runs 带 approval_tray,agentLoop 登记):桌面把待批卡攒在输入框上方、
// 按 approvalId 各自兑现,不怕互相顶掉 → 同 run 的审批一起发出去,不再排队。TUI / 通道 / 其它入口照旧串行。
const trayRuns = new Set<string>();
export function setApprovalTray(runId: string, on: boolean): void {
  if (on) trayRuns.add(runId);
  else trayRuns.delete(runId);
}

/** 登记一次审批请求:同 run 内排队逐个发布(发事件 + await 决定)。中止信号触发时按拒绝兑现。
 *  origin = 这次调用的有效远程污点(P1 · K1):远程污点 run 的 approval_request 带 `remote {via, callerUnit?, callerKind?, callerName?}`,
 *  审批卡据此写「来自远程会话 · X」;本机 run 不带该键。只作展示,不参与任何判定。 */
export function requestApproval(
  runId: string,
  call: ToolCall,
  preview: string,
  signal?: AbortSignal,
  reason?: ApprovalReason,
  origin?: RemoteInfo,
  previewI18n?: ApprovalPreviewI18n,
  /** parked:调用方不等这个决定、这一轮照常往下跑(gateToolCall 带 park)—— 多账号模式的名额不在这里还。
   *  browser:动作落在用户自己的浏览器上(审批卡的网站栏与「允许这个网站」)。 */
  opts?: ApprovalRequestOptions,
): Promise<ApprovalDecision> {
  // 无人值守 run 没人答:当场拒(gateToolCall 的同名分支只管自己那条路;引擎委派中继 / 外部引擎主循环直调这里)。
  if (isUnattendedRun(runId)) return Promise.resolve({ action: 'reject', rejectReason: UNATTENDED_REJECT_REASON });
  if (trayRuns.has(runId)) return requestApprovalNow(runId, call, preview, signal, reason, origin, previewI18n, opts);
  const tail = approvalQueues.get(runId) || Promise.resolve();
  const mine = tail.then(() => requestApprovalNow(runId, call, preview, signal, reason, origin, previewI18n, opts));
  const entry = mine.then(() => undefined, () => undefined);
  approvalQueues.set(runId, entry);
  void entry.then(() => { if (approvalQueues.get(runId) === entry) approvalQueues.delete(runId); });
  return mine;
}

function requestApprovalNow(
  runId: string,
  call: ToolCall,
  preview: string,
  signal?: AbortSignal,
  reason?: ApprovalReason,
  origin?: RemoteInfo,
  previewI18n?: ApprovalPreviewI18n,
  opts?: ApprovalRequestOptions,
): Promise<ApprovalDecision> {
  // 中止 ≠ 用户拒绝:按拒绝兑现,但原因写清(主 loop 随后抛 AbortLikeError 不会读到;子代理等其它消费方会)
  if (signal?.aborted) return Promise.resolve({ action: 'reject', rejectReason: ABORTED_REJECT_REASON });
  // The previous prompt can hold this run's queue across a change of turn.
  if (opts?.approvalTurnIsCurrent?.() === false) return Promise.resolve({ action: 'reject', rejectReason: SUPERSEDED_REJECT_REASON });
  const approvalId = nextApprovalId();
  // P1 · K3:受保护路径的审批只在执行设备本机批准 —— 兑现路由 / 异步审批 / 通道据此拒远端「批准」,卡片据此不给远端批准键。
  const localOnly = reason?.kind === 'protected' || opts?.localOnly === true;
  // 多账号模式:等用户批准时不占任务名额、不计这一轮的时长(services/runAdmission.ts);单人模式原样。
  // 挂起的审批不在这里还:这一轮还在跑,真正停下来等的地方是 agentLoop 的 waitForParked。当场等的(含托盘 run 里不挂起的)照常还。
  return (opts?.parked ? passThrough : waitingOnUser)(runId, new Promise<ApprovalDecision>((resolve) => {
    const onAbort = (): void => {
      pending.delete(approvalId);
      untrackPrompt(approvalId, 'expired'); // 中止分支不发 approval_result:索引(通知 / 角标)要在这里撤,否则残留
      resolve({ action: 'reject', rejectReason: ABORTED_REJECT_REASON });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    pending.set(approvalId, {
      runId,
      localOnly,
      tool: call.function.name, preview, ...(previewI18n ? { previewI18n } : {}), ...(reason ? { reason } : {}),
      ...(opts?.consent ? { consent: true } : {}), ...(opts?.pluginOnly ? { pluginOnly: true } : {}),
      ...(opts?.runOwner ? { runOwner: opts.runOwner } : {}), ...(opts?.toolOwner ? { toolOwner: opts.toolOwner } : {}),
      resolve: (d) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(d);
      },
    });
    void publish(runId, 'approval_request', {
      approvalId,
      name: call.function.name,
      arguments: call.function.arguments,
      preview,
      ...(previewI18n ? { previewI18n } : {}), // 桌面卡按界面语言渲染;旧客户端忽略,照旧显示 preview
      ...(reason ? { reason } : {}), // 旧客户端忽略未知字段;preview 一个字都没动(它是越界警示的唯一载体)
      ...(origin ? { remote: remoteApprovalPayload(origin) } : {}), // 远程污点 run 才带(P1 · K1);旧客户端忽略
      ...(localOnly ? { localOnly: true } : {}), // P1 · K3;旧客户端忽略
      ...(opts?.browser ? { browser: opts.browser } : {}), // 12-07 按网站放行;旧客户端忽略,照旧三个按钮
      ...(opts?.pluginOnly ? { pluginOnly: true } : {}), // only the owner plugin can approve; old clients ignore it (the engine still refuses)
      toolCallId: call.id, // 客户端据此把审批挂回对应的工具卡(挂起的调用在卡上显示「等你批准」)
    });
    trackPrompt({ id: approvalId, kind: 'approval', runId, tool: call.function.name, localOnly, origin });
  }), signal);
}

/**
 * TUI 按键 / 通道 / HTTP 审批端点调用：兑现某审批。返回 false 表示该 id 已不在等待（重复/过期）。
 * ⚠️ HTTP 路由**必须**传 runId(同 uiAck.ts):路由只能证明 URL 里的 runId 属于调用者,证明不了这条审批属于那条 run
 * —— 桌面引擎所有 run 都属于 'local',不比对 = 拿任意 run 的 URL 兑现任意 run 的审批。
 * 进程内调用方(TUI / 通道)拿的是自己订阅的那条 run 事件流里的 id,可不传。
 */
export function resolveApproval(approvalId: string, decision: ApprovalDecision, runId?: string, by?: AnswerBy): boolean {
  const p = pending.get(approvalId);
  // runId 不匹配 → 一律当作「不在等待」,不泄露它是否存在。
  if (!p || (runId !== undefined && p.runId !== runId)) return false;
  // Must-confirm card in a pre-authorized plugin run: only the owner plugin approves it (resolvePluginApproval).
  // Every other path (renderer route, TUI, channels) can still reject.
  if (p.pluginOnly && decision.action !== 'reject') return false;
  return settleApproval(approvalId, p, decision, by);
}

function settleApproval(approvalId: string, p: Pending, decision: ApprovalDecision, by?: AnswerBy): boolean {
  pending.delete(approvalId);
  p.resolve(decision);
  // 谁答的(P1 · K3):先答先得的另一端据此把卡收起成「已在 X 上批准」。进程内调用方(TUI)不传 = 本机。
  const answeredBy: AnswerBy = by ?? { via: 'local' };
  // 广播审批结果:SSE 回放/多端订阅者据此知道该审批已被消化(TUI 忽略未知事件类型,零影响)。
  void publish(p.runId, 'approval_result', { approvalId, action: decision.action, by: answeredBy });
  untrackPrompt(approvalId, decision.action === 'reject' ? 'rejected' : 'approved', answeredBy);
  return true;
}

/** 受保护路径的审批只能在执行设备本机批准(方案 §6.3,P1 · K3);远端(隧道 / P2P / 局域网 / 设备页)仍可拒绝。
 *  兑现路由与异步审批(special.ts)共用同一个 403 回包。 */
export const APPROVAL_LOCAL_ONLY_BODY = {
  code: 'APPROVAL_LOCAL_ONLY',
  detail: 'This action touches protected configuration or credentials and can only be approved on the computer running it. You can still reject it here.',
} as const;

/** 这条审批是不是只能在本机批准(受保护路径,P1 · K3)。null = 不在等 / 不属于这条 run(与兑现路由的 410 同口径,不泄露存在性)。 */
export function approvalLocalOnly(approvalId: string, runId: string): boolean | null {
  const p = pending.get(approvalId);
  if (!p || p.runId !== runId) return null;
  return p.localOnly;
}

/** A plugin pre-authorization consent card (either level) pending in this run (null: not pending / another run). */
export function approvalIsConsent(approvalId: string, runId: string): boolean | null {
  const p = pending.get(approvalId);
  if (!p || p.runId !== runId) return null;
  return p.consent === true;
}

/** Renderer route answer for an approval only the owner plugin can approve (must-confirm in a pre-authorized plugin run). */
export const APPROVAL_PLUGIN_ONLY_BODY = {
  code: 'APPROVAL_PLUGIN_ONLY',
  detail: 'This action is confirmed in the plugin that started the task. You can still reject it here.',
} as const;

/** 'plugin-only' = only the owner plugin can approve this one. null = not pending / not this run, or no restriction. */
export function approvalApproveRefusal(approvalId: string, runId: string): 'plugin-only' | null {
  const p = pending.get(approvalId);
  if (!p || p.runId !== runId) return null;
  return p.pluginOnly ? 'plugin-only' : null;
}

export interface RunApprovalItem {
  approvalId: string;
  tool: string;
  preview: string;
  previewI18n?: ApprovalPreviewI18n;
  reason?: ApprovalReason;
  localOnly: boolean;
  consent: boolean;
  pluginOnly: boolean;
  /** What `pluginId` (listRunApprovals' second argument) may do with it; the same rule resolvePluginApproval enforces. */
  pluginCanApprove: boolean;
  pluginCanReject: boolean;
}

/**
 * The one rule for a plugin answering an approval (plugins/runs.ts approvals() and answerApproval, and the
 * resolver below). Only cards raised in the main loop of a run this plugin started (Pending.runOwner):
 * approve = the call is bound to this plugin's own implementation, not local-only, not the consent card,
 * the run is not remote-tainted; reject = the same run and either its own tool or the consent card.
 */
function pluginAnswerRights(p: Pending, pluginId: string): { approve: boolean; reject: boolean } {
  const ownRun = !!pluginId && p.runOwner === pluginId;
  const ownTool = !!pluginId && p.toolOwner === pluginId;
  return {
    approve: ownRun && ownTool && !p.localOnly && !p.consent && !effectiveRemote({ runId: p.runId }),
    reject: ownRun && (ownTool || p.consent === true),
  };
}

/** Pending approvals of one run, oldest first (plugins/runs.ts approvals()). Snapshot copies; no resolver leaks. */
export function listRunApprovals(runId: string, pluginId = ''): RunApprovalItem[] {
  const out: RunApprovalItem[] = [];
  for (const [approvalId, p] of pending) {
    if (p.runId !== runId) continue;
    const rights = pluginAnswerRights(p, pluginId);
    out.push({
      approvalId, tool: p.tool ?? '', preview: p.preview ?? '',
      ...(p.previewI18n ? { previewI18n: { key: p.previewI18n.key, ...(p.previewI18n.vars ? { vars: { ...p.previewI18n.vars } } : {}) } } : {}),
      ...(p.reason ? { reason: { ...p.reason } } : {}),
      localOnly: p.localOnly, consent: p.consent === true, pluginOnly: p.pluginOnly === true,
      pluginCanApprove: rights.approve, pluginCanReject: rights.reject,
    });
  }
  return out;
}

/**
 * The owner plugin answers an approval in its own run (plugins/runs.ts answerApproval adds liveness and the
 * native-gesture requirement). This resolver enforces pluginAnswerRights itself, so no caller can widen it;
 * the answer is recorded as `{ via: 'plugin', callerName: pluginId }` so audits can tell it apart.
 */
export function resolvePluginApproval(approvalId: string, runId: string, pluginId: string, action: 'approve' | 'reject'): boolean {
  const p = pending.get(approvalId);
  if (!p || p.runId !== runId) return false;
  const rights = pluginAnswerRights(p, pluginId);
  if (action === 'approve' && !rights.approve) throw new Error('This approval cannot be approved by this plugin');
  if (action !== 'approve' && !rights.reject) throw new Error('This approval cannot be answered by this plugin');
  return settleApproval(approvalId, p, { action }, { via: 'plugin', callerName: pluginId });
}

// Consent withdrawn (or the plugin removed) while its consent card is open: settle the card as declined.
onPreauthRevoked((runIds, pluginId) => {
  for (const [approvalId, p] of pending) {
    if (p.consent && runIds.has(p.runId)) settleApproval(approvalId, p, { action: 'reject' }, { via: 'plugin', callerName: pluginId });
  }
});

export function isAlwaysAllowed(sessionId: string, toolName: string): boolean {
  return alwaysAllow.get(sessionId)?.has(toolName) ?? false;
}
export function allowAlways(sessionId: string, toolName: string): void {
  let s = alwaysAllow.get(sessionId);
  if (!s) {
    s = new Set();
    alwaysAllow.set(sessionId, s);
  }
  s.add(toolName);
}
// A convenience classifier, not a security boundary. Unknown syntax/options require approval.
const SAFE_BASH_PROGRAMS = new Set([
  'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'echo', 'stat', 'which', 'whoami',
  'du', 'df', 'basename', 'dirname', 'realpath', 'readlink', 'uname',
]);
const SAFE_GIT_FLAGS = new Set([
  '--short', '--branch', '--porcelain', '--porcelain=v1', '--porcelain=v2',
  '--stat', '--numstat', '--shortstat', '--name-only', '--name-status',
  '--cached', '--staged', '--check', '--no-patch', '--oneline', '--all',
  '--no-color', '--no-ext-diff', '--no-textconv', '--abbrev-ref', '--show-toplevel',
  '--show-prefix', '--show-cdup', '--is-inside-work-tree', '--verify',
]);

/** Contract C4: a read-only shortcut must not reach credential files. Any path-like argument (resolved against cwd)
 * that is a credential file, lies inside a credential directory, or — for recursive readers — contains one, disqualifies.
 * Recursive roots are compared in both the literal and the realpath form: rg and `grep -r` follow a symlink given as a root
 * (`rg SECRET link` with link -> ~/.forsion reads auth.json), so a lexical check alone lets that through (review B#1).
 * Symlinks *inside* the tree are only followed with rg -L/--follow or grep -R — those flags are not on the safe list. */
/** Split at the first `--`: before it, dash-words are options; after it, *everything* is an operand
 * (`rg SECRET -- -n` reads a file literally named `-n` — Codex 09-27). */
function splitOptions(args: string[]): { options: string[]; operands: string[] } {
  const i = args.indexOf('--');
  const before = i < 0 ? args : args.slice(0, i);
  const after = i < 0 ? [] : args.slice(i + 1);
  return { options: before.filter((a) => a.startsWith('-') && a !== '-'), operands: [...before.filter((a) => !a.startsWith('-') || a === '-'), ...after] };
}

function touchesCredentials(program: string, args: string[], cwd: string): boolean {
  const creds = credentialPaths();
  const { options, operands } = splitOptions(args);
  const recursive = program === 'rg' || ((program === 'grep') && options.some((a) => a === '-r' || a === '-R'));
  // grep/rg: first operand is the pattern; no path operands = search cwd (rg always, grep only when recursive).
  // `rg --files` takes no pattern — every operand is a path to list (Codex 09-27 third pass).
  const takesPattern = program === 'grep' || (program === 'rg' && !options.includes('--files'));
  const paths = takesPattern ? operands.slice(1) : operands;
  const roots = recursive && !paths.length ? [cwd] : paths;
  return roots.some((a) => {
    const abs = path.resolve(cwd, a);
    // credentialReadTarget = the credential list (literal + realpath) plus, on Linux, /proc/self/** and /proc/<pid>/environ & co.
    if (credentialReadTarget(abs)) return true;
    if (!recursive) return false;
    if (procTreeTouched(abs) || pluginSettingsTreeTouched(abs)) return true;
    const real = canonicalFuturePath(abs);
    return creds.some((c) => pathWithin(c, abs) || pathWithin(c, real));
  });
}

/** Contract C4 for `git diff` / `git show` (review F#0): given a path outside the work tree, `git diff` silently switches to
 * `--no-index` and prints the file — `git diff --no-ext-diff --no-textconv ~/.forsion/auth.json /dev/null` read the token
 * with zero approvals. Known-safe only when inside a repo, and every operand (revisions resolve harmlessly as in-tree names)
 * passes the same credential check as `cat` and lies inside the toplevel in both its literal and its realpath form
 * (`link/auth.json` with link -> ~/.forsion is literally inside, canonically outside). A repo whose tree contains a
 * credential file (a dotfiles repo at ~) is never known-safe for diff/show either: their output is file content. */
function gitReadStaysInRepo(sub: string, args: string[], cwd: string, found: Exclude<GitDiscovery, 'unvetted'>): boolean {
  if (args.includes('--no-index')) return false;
  const operands = splitOptions(args).operands;
  if (found === 'none') return !['diff', 'show'].includes(sub) && operands.length === 0;
  const top = found.top;
  const tops = [...new Set([top, canonicalFuturePath(top)])];
  if (['diff', 'show'].includes(sub) && credentialPaths().some((c) => tops.some((t) => pathWithin(c, t)))) return false;
  return operands.every((a) => {
    const abs = path.resolve(cwd, a);
    if (credentialReadTarget(abs)) return false;
    return [abs, canonicalFuturePath(abs)].every((f) => tops.some((t) => pathWithin(f, t)));
  });
}

/** Options a known-safe rg/grep may carry. Deliberately absent: rg `-L`/`--follow` and grep `-R` (they dereference symlinks
 * inside the tree, which a root check cannot see), `--pre` and every option with side effects, and **every option that takes
 * a value**: rg's `-r` (--replace) and `-E` (--encoding) would swallow a following `--` as their argument, so
 * `rg -r -- --pre=sh x f` runs `sh` while the `--` split above thinks option parsing ended (Codex 09-27 re-review).
 * Same letters mean different things per program (grep `-L` = files-without-match, `-r` = recursive, `-E` = extended
 * regex — all argument-free) — hence per-program sets. */
const SAFE_SEARCH_FLAGS = ['-n', '-i', '-l', '-c', '-v', '-w', '-F', '--files', '--hidden', '--no-ignore', '--no-config', '--line-number', '--ignore-case', '--fixed-strings', '--files-with-matches', '--count'];
const SAFE_RG_FLAGS = new Set(SAFE_SEARCH_FLAGS);
const SAFE_GREP_FLAGS = new Set([...SAFE_SEARCH_FLAGS, '-r', '-E', '-L']);

/** A relative operand that climbs (`../..`): MSYS programs resolve it in their own tree, where `..` above `/c` is
 *  `/` (so `../../c/Users` from C:\work is C:\Users), while Node resolves it the Windows way (C:\c\Users).
 *  Classified only when both land on the same file. */
function sameMsysTarget(rel: string, cwd: string): boolean {
  const msys = path.posix.normalize(`${windowsToMsysPath(path.win32.resolve(cwd))}/${rel}`);
  if (!/^\/[a-zA-Z](\/|$)/.test(msys)) return false;
  const strip = (x: string) => path.win32.normalize(x).replace(/(?<!^[A-Za-z]:)\\+$/, '').toLowerCase();
  return strip(msysToWindowsPath(msys)) === strip(path.win32.resolve(cwd, rel));
}

/**
 * Windows + Git for Windows bash: rewrite operands into the paths Node will check, or refuse to classify.
 * Bash takes `/c/Users/x/.forsion/auth.json`; Node would resolve that to `<drive>:\\c\\Users…` and miss the credential
 * check, so drive paths are converted first. Every other root path (`/proc/registry/…`, `/dev`, `/tmp`, `/usr`) lives
 * inside the MSYS runtime's own namespace, which Node cannot see → not known-safe. Also refused, as in cmdReadOnly.ts:
 * UNC (`//host/share` sends the user's credentials over the network), alternate data streams and drive-relative
 * `C:x` (a colon anywhere but `C:/`), and Win32 aliases with trailing dots (`auth.json.` opens `auth.json`).
 */
function windowsBashOperands(args: string[], cwd: string): string[] | null {
  const out: string[] = [];
  for (const a of args) {
    // A relative path that climbs must land on the same file both ways — also one spelled like an option (`-x/../..`
    // after `--` is an operand to cat).
    if (!a.startsWith('/') && !a.includes(':') && a.split('/').includes('..') && !sameMsysTarget(a, cwd)) return null;
    // Options are matched against fixed allowlists below; `+FORMAT` is date's format (may contain colons). A path
    // spelled `+x/…` stays relative, and Node and bash resolve it the same way.
    if (a.startsWith('-') || a.startsWith('+')) { out.push(a); continue; }
    if (a.startsWith('//')) return null;
    let p = a;
    if (p.startsWith('/')) {
      p = msysToWindowsPath(p); // normalizes `..` first, as MSYS does
      if (!/^[A-Z]:\\/.test(p)) return null; // /proc, /tmp, /dev, /usr …: MSYS's own tree
    } else if (p.includes(':') && !/^[a-zA-Z]:[\\/]/.test(p)) return null;
    if (p.indexOf(':', 2) >= 0) return null;
    if (p.split(/[\\/]/).some((seg) => seg !== '.' && seg !== '..' && /[. ]$/.test(seg))) return null;
    out.push(p);
  }
  return out;
}

/** Only simple unquoted word tokens are classified. Shell parsing remains the shell's job. */
export function isKnownSafeBash(
  command: string,
  cwd: string = process.cwd(),
  platform: NodeJS.Platform = process.platform,
  shell: HostShellKind = hostShell(platform).kind,
): boolean {
  const cmd = String(command || '').trim();
  // Windows without bash: cmd.exe grammar (dir / type only, see cmdReadOnly.ts). With bash: the POSIX list below.
  if (platform === 'win32' && shell !== 'bash') return prepareReadOnlyCmd(cmd, cwd) !== null;
  // Deny substitutions, expansions, quotes, shell operators, escapes and control characters.
  if (!cmd || /[^A-Za-z0-9_./:@%+=, \-]/.test(cmd)) return false;
  const [program, ...rawArgs] = cmd.split(/ +/);
  const args = platform === 'win32' ? windowsBashOperands(rawArgs, cwd) : rawArgs;
  if (!args) return false;
  if ((SAFE_BASH_PROGRAMS.has(program) || program === 'rg' || program === 'grep') && touchesCredentials(program, args, cwd)) return false;
  if (SAFE_BASH_PROGRAMS.has(program)) return true;
  if (program === 'date') return args.every((a) => a === '-u' || a === '--utc' || a.startsWith('+'));
  if (program === 'hostname') return args.length === 0;
  // rg can execute --pre helpers and read config containing --pre; remove that implicit input.
  // Even without --pre, arbitrary flags can gain new behavior, so only a bounded option set.
  if (program === 'rg' || program === 'grep') {
    const flags = program === 'rg' ? SAFE_RG_FLAGS : SAFE_GREP_FLAGS;
    if (program === 'rg' && process.env.RIPGREP_CONFIG_PATH) return false;
    return splitOptions(args).options.every((a) => flags.has(a));
  }
  if (program !== 'git') return false;
  // Every git subcommand reads the discovered git dir's config; only a repo whose config the agent cannot write qualifies.
  const found = gitDiscovery(cwd);
  if (found === 'unvetted') return false;
  // G5 方案 B:仓库级配置(含已检出的子模块)里有 git 会替人跑的程序 —— filter、fsmonitor、post-index-change 钩子、外部 diff /
  // textconv、pager、gpg、ssh、credential、include …… —— 就不算只读(读不懂也不算)。远程命令能在 .git 里摆这些,卡上却只写着 `git status`。
  if (found !== 'none') {
    const programs = repoGitPrograms(found.top);
    if (programs === 'unknown' || programs.keys.length) return false;
  }
  // macOS:免审批的 git 在写拒绝 profile 里跑(agentLoop 按 decision.writeProtect 包);包不上(sandbox-exec 缺失)就回到审批。
  if (process.platform === 'darwin' && !hostSandboxBackend('darwin').available) return false;
  const [sub, ...rest] = args;
  // branch and remote have mutating forms; only exact listing invocations qualify.
  if (sub === 'branch') return rest.every((a) => ['-a', '-r', '--all', '--remotes', '--list'].includes(a));
  if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v');
  // diff/show can invoke configured external diff/textconv commands. Keep these behind approval
  // unless callers explicitly disable both extension mechanisms.
  if (['diff', 'show'].includes(sub) && !(rest.includes('--no-ext-diff') && rest.includes('--no-textconv'))) return false;
  if (!['status', 'diff', 'show', 'log', 'rev-parse', 'describe'].includes(sub)) return false;
  if (!rest.every((a) => !a.startsWith('-') || a === '--' || SAFE_GIT_FLAGS.has(a) || /^--max-count=[0-9]+$/.test(a))) return false;
  return gitReadStaysInRepo(sub, rest, cwd, found);
}

// 路径抽取已迁 tools/writeTargets.ts(检查点快照共用同一口径,见该文件头注)。

/** 会话此刻存着的审批档(输入区切档 = PUT 进 agent_config)。没存 → undefined;**读失败照抛**(调用方自己决定兜底方向)。
 *  存了个不认识的非空值 → readonly(H5):从前当「没存」,回落到可能更宽的启动快照。 */
/** 单个 run 的审批档上限(远程污点之外的另一种):树外会话发来的消息起的那一轮 = 发方的档(services/childSessions.ts sendSessionMessage)。
 *  agentLoop 起跑时登记、childSessions.onRunSettled 收尾时清;审批闸与远程上限取较严的那个。 */
const runApprovalCaps = new Map<string, CapMode>();
export function setRunApprovalCap(runId: string, cap: CapMode): void { runApprovalCaps.set(runId, cap); }
export function clearRunApprovalCap(runId: string): void { runApprovalCaps.delete(runId); }
export function runApprovalCap(runId: string): CapMode | undefined { return runApprovalCaps.get(runId); }

export async function storedApprovalMode(sessionId: string): Promise<ApprovalMode | undefined> {
  const raw = await deps().state.getAgentConfig(sessionId);
  const mode = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.approvalMode;
  return normalizeApprovalMode(mode, `session ${sessionId}`);
}


/** 越界写诊断:同 run 同目录只记一次(反馈包带后端日志;09-21 那份只剩工具名,答不了「它到底写哪儿了」)。 */
const loggedEscalations = new Set<string>();
function logEscalation(runId: string, call: ToolCall, ctx: { cwd?: string; extraRoots?: string[]; remote?: RemoteInfo }): void {
  const cwd = ctx.cwd || process.cwd();
  for (const t of writeTargetsOf(call)) {
    const dir = path.dirname(path.resolve(cwd, t));
    const key = `${runId}|${dir}`;
    if (loggedEscalations.has(key)) continue;
    if (loggedEscalations.size > 500) loggedEscalations.clear(); // ponytail: 只防无界增长,清空后最多重复记一行
    loggedEscalations.add(key);
    console.warn(`[tangu] 越界写需审批 run=${runId.slice(0, 8)} dir=${dir} roots=${JSON.stringify(writableRoots({ cwd, extraRoots: ctx.extraRoots, remote: ctx.remote } as any))}`);
  }
}

/** 写目标是否越界(工作区外,但非硬拒保护路径)→ 需升级审批。借 Codex writable-roots escalation。 */
export function writeEscalationNeeded(call: ToolCall, ctx: { cwd?: string; extraRoots?: string[]; remote?: RemoteInfo }): boolean {
  const targets = writeTargetsOf(call);
  if (!targets.length) return false;
  const cwd = ctx.cwd || process.cwd();
  // extraRoots 必须一起带上,否则用户在「工作范围」里加的目录仍会被判越界写、逐次弹审批。
  // remote 也要带:远程污点 run 的 cwd 若是家目录一类(C8),fsPolicy.writableRoots 不认它 —— 不带就等于没这道兜底。
  const fakeCtx = { cwd, extraRoots: ctx.extraRoots, remote: ctx.remote } as any;
  return targets.some((t) => isOutsideWorkspace(fakeCtx, path.isAbsolute(t) ? t : path.resolve(cwd, t)));
}

function bashCommandOf(call: ToolCall): string {
  try {
    return String((call.function.arguments ? JSON.parse(call.function.arguments) : {}).command || '');
  } catch {
    return '';
  }
}

/** 安全解析工具参数（供 PermissionRequest hook payload）。坏 JSON → 空对象。 */
function parseCallArgs(call: ToolCall): any {
  try {
    return call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch {
    return {};
  }
}

// ── custom 档：规则来自 ~/.tangu/config.json 的 approval 段（与三档并列的第四档）。────────────
//   { "approval": { "base": "auto-edit", "allow": [...], "ask": [...], "deny": [...] } }
//   规则串 = 工具名（`*` 结尾为前缀通配），可再跟 `:参数前缀`（跑命令比 command，写文件比 path）：
//     "web_fetch"    "mcp__*"    "run_bash:npm test"    "write_file:/etc/"
//   优先级 deny > ask > allow > base 档；一条都没命中就退回 base 档的原三档语义。
/**
 * 「这次为什么要问你」——审批卡的解释来源(B3)。
 * 判定分支在 gateToolCall 里已经算过一遍,不带出来客户端只能猜(而它猜不到引擎侧生效的 base 档)。
 */
export interface ApprovalReason {
  /** custom-ask=用户规则要求问 · escalate=工作区外写入升级 · mode=该档位本就需要审批 ·
   *  protected=写凭据 / ~/.forsion(-dev) 本机配置(契约 C4 / C6:完全通行也问、总允许不作数)。老客户端不认 protected → 按无理由渲染。
   *  always=工具自己声明每次都问(capabilities.approval:'always';完全通行也问、总允许不作数)。与 protected 的差别:
   *  不限「只在执行设备本机批」—— 云端 run 没有本机,答的人就是发起对话的那一端。老客户端不认 → 按无理由渲染。 */
  kind: 'custom-ask' | 'escalate' | 'mode' | 'protected' | 'control' | 'always' | 'confirm' | 'consent';
  /** 命中的规则串(仅 custom-ask) */
  rule?: string;
  /** confirm = the tool's confirmRequired said this call needs a person (text from the tool, sanitized);
   *  consent = asking once whether a plugin's own actions may skip per-call approval in tasks it starts. */
  detail?: string;
  /** 引擎侧**生效**的档位(custom 未命中时是降解后的 base;客户端算不出来) */
  mode?: Exclude<ApprovalMode, 'custom'>;
}

/**
 * 散文类预览的结构化版(approval_request.previewI18n):桌面卡按界面语言渲染 `approval.preview.<key>`,
 * preview 照旧是英文(TUI / 通道 / 代批判官 / 收件箱读它,旧客户端也只认它)。vars 里的串已过 previewText。
 */
export interface ApprovalPreviewI18n {
  key: string;
  vars?: Record<string, string | number>;
}

export interface CustomApprovalRules {
  base: Exclude<ApprovalMode, 'custom'>;
  allow: string[];
  ask: string[];
  deny: string[];
}

const strList = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);

/** 读 approval 段。ponytail: 每次现读(config.json 就几 KB)——改完规则立刻生效，不必重启引擎。 */
export function customRules(): CustomApprovalRules {
  const raw = (getRawSection('approval') as any) || {};
  // H5:缺席 / 空 = 缺省 auto-edit(照旧);三档原样;其它任何值(拼错的 "read-only"、大小写变体、把 custom 当 base)
  // → readonly 并告警。旧口径是一律落 auto-edit —— 用户想写只读、手滑写成 "Readonly",就被静默放宽成自动改文件。
  let base = normalizeApprovalMode(raw.base, 'config.json approval.base');
  if (base === 'custom') { warnUnknownMode(raw.base, 'config.json approval.base'); base = 'readonly'; }
  return {
    base: base ?? 'auto-edit',
    allow: strList(raw.allow),
    ask: strList(raw.ask),
    deny: strList(raw.deny),
  };
}

/** 规则串里 `:` 后半段要比对的「参数主体」：跑命令取 command，写工具取目标路径。 */
function ruleSubject(call: ToolCall): string {
  const name = call.function.name;
  if (name === 'run_bash' || name === 'run_background') return bashCommandOf(call);
  return writeTargetsOf(call)[0] || '';
}

function ruleMatches(rule: string, call: ToolCall): boolean {
  const i = rule.indexOf(':');
  const toolPat = (i >= 0 ? rule.slice(0, i) : rule).trim();
  const argPrefix = i >= 0 ? rule.slice(i + 1).trim() : '';
  // 工具名按**全部拼写**比:gateToolCall 入口已把调用归一成正典名,但用户的存量规则可能还写着旧名
  // (`deny: ["muse_watch"]` / `muse_*`)—— 只拿正典名去比,升级那一刻这些规则就静默失效(Codex 09-15)。
  // 精确规则本身也先归一(规则写 muse_watch = 规则写 manage_automation);通配规则按前缀对每个拼写各试一次。
  const spellings = toolNameSpellings(call.function.name);
  const wildcard = toolPat.endsWith('*');
  const patCanon = wildcard ? toolPat : canonicalToolName(toolPat);
  const toolOk = spellings.some((n) => (wildcard ? n.startsWith(patCanon.slice(0, -1)) : n === patCanon));
  if (!toolOk) return false;
  return !argPrefix || ruleSubject(call).trim().startsWith(argPrefix);
}

/**
 * custom 档判定（详版）：连**命中的那条规则**一起返回。
 * 界面要回答「为什么问你/为什么被拒」，只给一个档位是答不了的；用户写坏一条 deny 规则时，
 * 没有规则串就只能看到 agent 莫名失败，无从调起。
 */
export function customVerdictDetailed(
  call: ToolCall,
  rules: CustomApprovalRules,
): { verdict: 'allow' | 'ask' | 'deny'; rule: string } | undefined {
  const hit = (list: string[]): string | undefined => list.find((r) => ruleMatches(r, call));
  const d = hit(rules.deny); if (d) return { verdict: 'deny', rule: d };
  const a = hit(rules.ask); if (a) return { verdict: 'ask', rule: a };
  const w = hit(rules.allow); if (w) return { verdict: 'allow', rule: w };
  return undefined;
}

/** custom 档判定：命中即返回该档，全不命中返回 undefined（交回 base 档处理）。 */
export function customVerdict(call: ToolCall, rules: CustomApprovalRules): 'allow' | 'ask' | 'deny' | undefined {
  return customVerdictDetailed(call, rules)?.verdict;
}

export interface GateCtx {
  sessionId: string; execMode?: string; approvalMode?: ApprovalMode; cwd?: string; extraRoots?: string[]; profile?: AppProfile;
  /** 会话所属项目的目录(git_* 的审批说明按它读,和执行同一个目录)。 */
  projectPath?: string;
  /** 审批档跟这个会话**此刻**存的设置走(run 中途在输入区切档当场生效;团队成员 = 团队会话);没存才用 approvalMode 快照。
   *  只给「档位本就来自会话设置」的 run(见 agentLoop.approvalModeSessionId),通道 / Muse / 自动化各自定档,不给。 */
  modeSessionId?: string;
  /** A card from a superseded user turn cannot grant future automatic approvals. */
  approvalTurnIsCurrent?: () => boolean;
  /** 无人值守 run(Muse ask/agent 档):需要人决定时不 await 订阅者,改走 pendingApprovals(排队 / 代批)。 */
  approvalDeferral?: 'queue' | 'agent'; userId?: string; agentSlug?: string;
  /** 本次调用**此刻真正的执行身份**(具名子代理的展示 slug),与 agentSlug(run 的归属 agent)不同时才给。
   *  两个用处:① PermissionRequest hook 的 agent_slug 用它(hook 按执行身份裁决);
   *  ② pendingApprovals:ALS 作用域的工具不能排队等事后重放,否则会写到 agentSlug 那个 agent 头上。 */
  execAgentSlug?: string;
  /** 远程污点(契约 C1/C3):有效档钳到 config.json remote.maxApprovalMode;保护路径写入硬拒;「总允许」不作数。
   *  run 起跑后才被远端 steer 染上的按 runId 现取(effectiveRemote)。 */
  remote?: RemoteInfo;
  /** 无人值守且无异步审批通道的 run(自动化:强制完全通行、没有订阅者):本该问人的保护路径写入直接拒,不挂死等。 */
  unattended?: boolean;
  disableHooks?: boolean;
  /** 挂起而不等(托盘客户端的主循环,见 ParkedApproval):要问用户时发出请求就返回凭条。只有自己会在迭代边界
   *  兑现的调用方才能给;子代理 / 引擎中继 / TUI / 通道都是当场要结果的,不给。 */
  park?: boolean;
  /** 内部:这次审阅属于一张挂起的卡(主循环不等它),多账号模式的名额不在审批这里还。 */
  parkedWait?: boolean;
  /** 浏览器工具执行时按哪个会话找它绑着的标签(= 工具 ctx 的 sessionId)。只有主循环与子代理给 ——
   *  它们的浏览器工具就在本进程里按这个会话执行;没给(引擎中继、插件外部工具…)→ 不认按网站放行,卡上也不给那个按钮。 */
  browserSessionId?: string;
  /** Main-loop call of this run (agentLoop, not PTC). Only these can use a plugin task pre-authorization
   *  (services/pluginRunPreauth.ts); sub-agents, engine relays and Desktop MCP share run ids but never set it. */
  pluginPreauth?: boolean;
  /** The implementation this call is bound to at this step (ToolStep bindings; agentLoop and sub-agents give it).
   *  Plugin task pre-authorization and capabilities.confirmRequired read only this one; without it neither applies. */
  boundTool?: (name: string) => { source: object; tool?: ToolDef } | undefined;
  /** Plugin that started this run (run input), main loop only: who may answer its cards (pluginAnswerRights). */
  runOwner?: string;
}

/** 审批卡上「用户自己的浏览器」那一栏(approval_request 的 browser 字段;旧客户端忽略)。 */
export interface BrowserApprovalInfo {
  /** 动作此刻会落在的网站(origin);说不准就没有。 */
  site?: string;
  /** 卡上给不给「允许这个网站」:有网站、且是放行管得到的动作(页内执行 JS 不算)。 */
  siteGrant: boolean;
}

/** child 是否在 parent 之内(含相等);两侧都应是 canonicalFuturePath 归一过的绝对路径。 */
function isInsideDir(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * H3:custom 的 allow 规则能否豁免「越界写」升级。只有规则带**绝对路径前缀**、且本次**全部**写目标
 * (相对路径按 cwd 解析)经真实路径归一后都落在该前缀之内才算 —— 裸 `write_file` 这种 allow 从前在越界升级之前
 * 就返回了,等于静默放行工作区外任意位置的写入。归一用 canonicalFuturePath(与 fsPolicy.realResolve 同一算法:
 * realpath 最深已存在祖先再拼回),前缀与目标两侧同规归一:`../` 逃逸、前缀内的软链指向外面、macOS /tmp→/private/tmp 都挡得住。
 * 规则匹配本身(ruleMatches)仍是字面前缀、只看首个目标 —— deny / ask 语义不动,这里只收紧 allow 的豁免面。
 */
export function allowRuleCoversWrites(rule: string, call: ToolCall, cwd?: string): boolean {
  const i = rule.indexOf(':');
  const prefix = i >= 0 ? rule.slice(i + 1).trim() : '';
  if (!prefix || !path.isAbsolute(prefix)) return false;
  const targets = writeTargetsOf(call);
  if (!targets.length) return false;
  const root = canonicalFuturePath(prefix);
  const base = cwd || process.cwd();
  return targets.every((t) => isInsideDir(canonicalFuturePath(path.resolve(base, t)), root));
}

/** 本次 run 的 profile 是否本机引擎形态(ctx.profile 缺省回退部署基线;未配置 = 否)。 */
function profileHasHostExec(p?: AppProfile): boolean {
  try { return !!(p ?? deps().profile).capabilities.hostExec; } catch { return false; }
}

/**
 * 控制面审批卡的预览:在 approvalPreview 之上补**只有闸门读得到**的事实(评审 #7),用户据此才批得明白 ——
 *   - manage_automation 更新且省略 actions:旧动作链会保留,写出它到点实际跑什么(从前只有「(actions unchanged)」);
 *   - manage_agent create / update:是否覆盖已有 agent,以及生效的审批档 —— Agent 自带档由 manageAgent 保留;
 *     没有自带档(新建,或先 delete 再 create)= 跟会话档。先免批 delete 再 create,卡上写的是「new agent」,不再像无害的新建。
 * 读失败只是少这点补充,判定不受影响。
 */
async function controlPreview(call: ToolCall): Promise<string> {
  const args = parseCallArgs(call) || {};
  const name = call.function.name;
  try {
    const id = String(args.id ?? '').trim();
    if (name === 'manage_automation' && args.actions === undefined && id) {
      const { loadTriggers } = await import('./museTriggers.js');
      const cur = (await loadTriggers()).find((t) => t.id === id);
      return approvalPreview(call, { keptActions: cur ? (cur.actions ?? null) : undefined });
    }
    if (name === 'manage_agent') {
      // slug 归一与 manageAgent.execute 同口径(非法 slug → 由名字推),否则预览说的和实际写的不是同一个 agent
      const requested = args.slug ? String(args.slug) : '';
      const slug = requested && isValidSlug(requested) ? requested : slugFromNames(args.name_en, args.name);
      const existing = slug ? await getAgent(slug) : null;
      const create = String(args.action) === 'create';
      const what = existing
        ? create ? `overwrites existing agent "${slug}"` : `edits agent "${slug}"`
        : create ? `new agent "${slug}"` : `agent "${slug}" does not exist`;
      const tier = existing?.approvalMode
        ? `approval tier stays ${existing.approvalMode}`
        : 'no approval tier of its own (follows the session)';
      // 引擎补的事实放**第一行**、在任何模型内容之前(Codex 09-25 三轮 #5):排在末尾时,人格 / 指令里一长串空白能让一行
      // 伪造的「· approval tier stays readonly」软换行到第 0 列、冒充结构行;收件箱按 2000 字截断时末尾的事实也会被截掉。
      // 第一行全是引擎写的:slug 已按 isValidSlug / slugify 归一,审批档来自磁盘。
      return previewText(`${what} · ${tier}\n${rawPreview(call)}`);
    }
    if (name === 'update_app_settings') {
      // 现值 → 新值排在第一段(引擎读的现值在前,模型写的理由在后;同 manage_agent 那条的排法)
      const lines = describeAppSettingsChange(args.section, args.values);
      if (lines) return previewText(`app settings\n${lines}${args.reason ? `\nreason: ${String(args.reason).slice(0, 200)}` : ''}`);
    }
  } catch { /* 补充信息读不到就不补 */ }
  return approvalPreview(call);
}

/**
 * loop 工具执行前的审批闸门。返回归一化决定（approve / reject）。
 *   - execMode!=='host' 且非 mcp__ → 立即 approve（**server/worker 零影响**）—— 唯一例外:本机引擎(hostExec)的
 *     sandbox 会话发起控制面调用,不论档位都问(sandbox 的 full-auto 只是缺省值,不是对 host 无人值守工作的授权)
 *   - 入口先把工具名归一成正典名(旧别名不得绕过用户规则),此后全程按归一后的 call 判定
 *   - 档位归一:不认识的非空档按 readonly(H5)
 *   - custom 档命中规则 → deny 直接拒 / ask 强制批 / allow 直接放 —— 但 allow 不豁免越界写升级,
 *     除非规则带绝对路径前缀且全部写目标都在其内(H3);未命中按其 base 档
 *   - run_bash 且 known-safe(只读单命令) → 立即 approve（纯 UX,即便 readonly）
 *   - 越界写(工作区外,非保护路径)→ 强制升级审批（auto-edit 也要批;full-auto 放行;不吃「总允许」）
 *   - 控制面(controlPlaneCall:建无人值守工作 / 建改 Agent)→ readonly / auto-edit 必问,不吃「总允许」(H1);
 *     无人值守 run 的代批档('agent')对控制面不代批,一律排队给用户;预览补上旧动作链 / 覆盖与审批档(评审 #7)
 *   - 否则按档:不需审批 / 已「总允许」→ approve;否则 await 用户决定
 */
export function gateToolCall(runId: string, call: ToolCall, ctx: GateCtx & { park?: false }, signal?: AbortSignal, editedOnCard?: boolean): Promise<ApprovalDecision>;
export function gateToolCall(runId: string, call: ToolCall, ctx: GateCtx, signal?: AbortSignal): Promise<ApprovalDecision | ParkedApproval>;
export async function gateToolCall(
  runId: string,
  call: ToolCall,
  ctx: GateCtx,
  signal?: AbortSignal,
  /** 内部用:这一趟是审批卡上**改过参数**的重闸(见函数末尾)。外部调用方不传。 */
  editedOnCard = false,
): Promise<ApprovalDecision | ParkedApproval> {
  // 工具名**先归一**(旧别名 muse_watch → manage_automation):下面每一道判定都直接读
  // call.function.name —— custom 规则匹配(customVerdictDetailed/ruleMatches)、approvalPreview、
  // PermissionRequest hook 的 tool_name、approval_request 事件、以及「总允许」的键。只归一一个局部变量
  // 的话,模型写旧别名就能整片绕过用户写的 deny/ask 规则(executeTool 照样按正典名执行真工具),
  // 而 manage_automation 这类工具的**唯一**审批控制正是 custom 规则。归一后弹窗显示的也是真正会跑的那个名字。
  const canonical = canonicalToolName(call.function.name);
  if (canonical !== call.function.name) call = { ...call, function: { ...call.function, name: canonical } };
  const name = call.function.name;
  const remote = effectiveRemote({ remote: ctx.remote, runId });
  // 远程污点 run 改 Agent / 技能 / 自动化 / 日程(P0 第三轮 E5 / E6):硬拒,排在一切放行捷径(custom allow / hook allow /
  // 改参重闸 / 总允许)之前,也不看 execMode —— 工具实现里还有同一个判定兜底。
  const mgmtDenied = remote ? remoteManagementDenied(name, parseCallArgs(call).action) : null;
  if (mgmtDenied) return { action: 'reject', rejectReason: mgmtDenied };
  // host 模式全部过闸;非 host 仅 MCP 工具过闸(本地形态的 sandbox 会话也可能挂 MCP)。
  const cap: CapMode | undefined = minCapMode(remote ? remoteApprovalCap() : undefined, runApprovalCaps.get(runId));

  // 契约 C4 · 保护路径写入(凭据 + ~/.forsion(-dev) 配置):远程污点 → 硬拒(不进审批 —— 按 D1 会被推到远端批,
  // 与「只在本机」矛盾;不依赖宿主沙箱);本机 → 每次都问人(完全通行 / 总允许 / custom allow / hook allow 都不放行);
  // 自动化这类无人值守又没有异步审批通道的 → 拒(问了也没人答,只会挂死)。
  let protectedAsk = '';
  if (ctx.execMode === 'host') {
    const cwd = ctx.cwd || process.cwd();
    for (const t of writeTargetsOf(call)) {
      const abs = path.isAbsolute(t) ? t : path.resolve(cwd, t);
      if (remote && protectedRemoteWrite(abs)) {
        return { action: 'reject', rejectReason: `Remote sessions cannot write protected configuration, credential or startup files (${abs}). Ask the user to make this change on the host computer.` };
      }
      if (!protectedAsk && protectedLocalWrite(abs)) protectedAsk = abs;
    }
    // 默认工作目录(update_app_settings 的 workspace 段)决定以后每个新会话的免审批写入范围,与直接写 config.json 同档。
    if (!protectedAsk && name === 'update_app_settings' && touchesWorkspaceSetting(parseCallArgs(call))) protectedAsk = 'config.json (default workspace folder)';
    if (protectedAsk && ctx.unattended && !ctx.approvalDeferral) {
      return { action: 'reject', rejectReason: `Unattended runs cannot write protected configuration or credential files (${protectedAsk}).` };
    }
  }
  const isControl = CONTROL_PLANE_TOOLS.has(name) &&
    controlPlaneCall(name, parseCallArgs(call), { agentSlug: ctx.agentSlug, museCycle: !!ctx.approvalDeferral });
  // host 模式全部过闸;非 host 仅 MCP 工具过闸(本地形态的 sandbox 会话也可能挂 MCP)。
  // 例外(评审 H1 #1):manage_automation / manage_schedule 是 mode:'both'、只按 profile 的 hostExec 门禁 ——
  // 本机的 sandbox 会话(桌面「未选工作区」、TUI / API 直接传 execMode:'sandbox')也看得见,而它们建出的规则 / auto 日程
  // 到点以 execMode:'host' + full-auto 起跑。从前这里直接放行 = 沙箱会话一句话建出 host 上的无人值守全开工作,
  // 连审批卡都不弹。sandbox 的档(缺省 full-auto,或 agent 定义带的档)只管沙箱内,不是这件事的授权 → 控制面一律问。
  // 云端(profile 无 hostExec)这几个工具本就不可见,且照旧零影响:不进闸、不发事件。
  const nonHost = ctx.execMode !== 'host';
  const nonHostControl = nonHost && isControl && profileHasHostExec(ctx.profile);
  // 每次都问(capabilities.approval:'always'):花掉用户账号里的东西这类动作。不看执行形态(云端 / sandbox 会话照样过闸 ——
  // 网页与手机的 run 全是非 host)、不看档位(云端的空档、完全通行都问),下面的 custom allow / hook allow / 总允许一律不放行。
  // 必须是发起对话的人当场点头:没人能答的 run(自动化 / Muse 排队与代批)和远程污点 run(按 D1 远端能批自己的卡)直接拒。
  const alwaysAsk = declaredApproval(name, ctx.profile) === 'always';
  if (alwaysAsk && (ctx.unattended || ctx.approvalDeferral)) {
    return { action: 'reject', rejectReason: 'This action needs the user to confirm it in the conversation, so it cannot run unattended.' };
  }
  if (alwaysAsk && remote) {
    return { action: 'reject', rejectReason: 'This action needs the user to confirm it on the device where this conversation runs; it is not available from a remote session.' };
  }
  // Per-call "a person must confirm" (capabilities.confirmRequired): same strength as 'always' for this call —
  // nothing below (full-auto, always-allow, custom / hook allow, plugin pre-authorization) approves it.
  // Only the bound implementation of the plugin that started this run (with a pre-authorization request) is asked.
  const owned = ownerCall(runId, name, ctx);
  const scope = owned && preauthScope(runId, owned, ctx, remote);
  const confirmDetail = owned ? confirmRequiredDetail(owned.tool, call, () => ({
    runId, sessionId: ctx.sessionId || '', preauthorized: !!scope && consentGranted(runConsent(scope.entry)),
  })) : null;
  const mustAsk = confirmDetail !== null;
  if (mustAsk && (ctx.unattended || ctx.approvalDeferral)) {
    return { action: 'reject', rejectReason: 'This action needs the user to confirm it, so it cannot run unattended.' };
  }
  if (mustAsk && remote) {
    return { action: 'reject', rejectReason: 'This action needs the user to confirm it on the device where this conversation runs; it is not available from a remote session.' };
  }
  if (nonHost && !name.startsWith('mcp__') && !nonHostControl && !alwaysAsk && !mustAsk) return { action: 'approve' };

  // custom 档先裁决:用户写下的规则**压过**下面的 known-safe 捷径(把 `run_bash:ls` 放进 ask
  // 就该真弹审批,否则规则形同虚设);未命中则降解成 base 档,后续逻辑与三档完全一致。
  // 档位现读:团队 run 一跑几小时、成员子 run 各自冻着启动那刻的档 —— 只认快照,用户切到「完全通行」整场纹丝不动(09-21 反馈)。
  // 读失败 fail-closed:回落快照可能正好放开用户刚收紧的档 → 按只读问,用户写的 deny / ask 规则照样生效、allow 不放行
  // (只读档管不到 manage_automation 这类只靠 custom 规则把关的工具,光落 readonly 等于绕过 deny —— Codex 09-21 二轮)。
  let mode = normalizeApprovalMode(ctx.approvalMode, 'run snapshot');
  let readFailed = false;
  if (ctx.modeSessionId) {
    try { mode = (await storedApprovalMode(ctx.modeSessionId)) || mode; } catch { readFailed = true; }
  }
  // C3:远程污点 run 的**有效**档 = min(档, 上限) —— 钳在现读会话存档之后(本机建成完全通行的会话被手机继续,照样钳);
  // 没设档(undefined 在下面等于免审批)按上限。custom 在下面按规则层钳。
  if (cap && mode !== 'custom') mode = clampApprovalMode(mode, cap) as CapMode;
  let forceAsk = false;
  let askRule = '';
  let allowRule = '';
  if (mode === 'custom' || readFailed) {
    const rules = customRules();
    const v = customVerdictDetailed(call, readFailed ? { ...rules, allow: [] } : rules);
    // 拒绝时把规则串一并带出:否则用户写坏一条 deny 规则,只看到 agent 莫名失败,无从调起。
    // 模型面文本一律英文(项目约定:提示/工具结果英文,UI/日志中文)
    if (v?.verdict === 'deny') return { action: 'reject', rejectReason: `Denied by approval rule: ${v.rule}` };
    if (v?.verdict === 'allow') allowRule = v.rule; // 先不放:越界升级算完再定(H3)
    forceAsk = v?.verdict === 'ask';
    askRule = forceAsk ? v!.rule : '';
    const base: CapMode = readFailed ? 'readonly' : rules.base;
    mode = cap ? (clampApprovalMode(base, cap) as CapMode) : base;
  }

  // 越界写升级:工作区外写一律要批(full-auto 例外:用户已全信任)。远程污点 run 不认额外可写根(同 fsPolicy.writableRoots)。
  const escCtx = remote ? { ...ctx, extraRoots: undefined, remote } : ctx;
  const escalate = ctx.execMode === 'host' && mode !== 'full-auto' && writeEscalationNeeded(call, escCtx);
  if (escalate) logEscalation(runId, call, escCtx);

  if (allowRule && !protectedAsk && !alwaysAsk && !mustAsk && !(cap && (await capWouldAsk(call, cap, ctx, remote))) && (!escalate || allowRuleCoversWrites(allowRule, call, ctx.cwd))) return { action: 'approve' };
  // known-safe 只读 bash:免审批(碰凭据文件的不算 known-safe,见 isKnownSafeBash)。
  // 分身(11-09)不走免审批捷径(它本来就没有 shell / open_path,这里是同一判定的兜底:只读命令也读得到 human/ 和本体的文件夹)
  if (!forceAsk && !alwaysAsk && !mustAsk && name === 'run_bash' &&!standInOf(ctx as { standIn?: StandInDomain }) && isKnownSafeBash(bashCommandOf(call), ctx.cwd)) {
    // known-safe git 读的是仓库里可被改写的配置:没人看过卡,就在写拒绝 profile 里跑(G5 方案 B;其余 known-safe 程序不读仓库配置,不包)。
    return /^git( |$)/.test(bashCommandOf(call).trim()) ? { action: 'approve', writeProtect: true } : { action: 'approve' };
  }
  // 打开一份普通文档 / 一个普通文件夹:免审批(和只读 bash 同档)。远程污点 run 和无人值守 run 不走这条 ——
  // 驱动它的人不在这台电脑前,屏幕上凭空弹窗没人看。
  if (!forceAsk && !alwaysAsk && !mustAsk && name === 'open_path' &&!remote && !ctx.approvalDeferral && !ctx.unattended && !standInOf(ctx as { standIn?: StandInDomain }) &&
      openPathKnownSafe(String(parseCallArgs(call).path ?? ''), ctx.cwd || process.cwd())) {
    return { action: 'approve' };
  }

  // 控制面(H1):host 会话 mode 为空 = 不审批的云端口径,与 toolNeedsApproval 一致;custom 已降解成 base。
  // 非 host 会话不看档位(见入口处的例外)。
  const control = nonHost ? nonHostControl : isControl && !!mode && mode !== 'full-auto';

  // 用户自己浏览器上的动作才有(审批卡据此不给「总允许」、给「允许这个网站」)
  let browserCard: BrowserApprovalInfo | undefined;
  if (!escalate && !forceAsk && !control && !protectedAsk && !alwaysAsk && !mustAsk) {
    // 接管态的点按类工具只能作用在绑定过的用户标签上 → 「有活绑定」即要批(与执行侧同一真源,不另探端口);
    // 无人值守 run 本就不接管,也就不因此排队审批
    // 扩展那一路:动的是 Tangu 标签组里它自己开的页 → 不批;动用户自己的标签 → 批
    const userBrowser = mode !== 'full-auto' && USER_BROWSER_ACTIONS.has(name) && !ctx.approvalDeferral && await userBrowserActionGated(ctx.sessionId);
    if (!toolNeedsApproval(name, mode, { userBrowser, widgetWrite: widgetWrite(call), profile: ctx.profile })) return { action: 'approve' };
    if (userBrowser) {
      // 按网站放行(12-07,services/browserSiteGrants.ts):网址现读(读不到 / 说不准 → 没有网站,照旧问)。
      // 远程污点 run 不认(同「总允许」:驱动它的人不在这台电脑前,本机记下的放行不替远端代答);上限档要问的也不代答。
      const site = ctx.browserSessionId ? await userBrowserSite(ctx.browserSessionId).catch(() => null) : null;
      browserCard = { ...(site ? { site } : {}), siteGrant: !!site && SITE_GRANT_ACTIONS.has(name) };
      if (browserCard.siteGrant && !editedOnCard && !remote && await isSiteGranted(site!) && !(cap && (await capWouldAsk(call, cap, ctx, remote)))) {
        return { action: 'approve', expectSite: site! }; // 执行前再核一次还在这个网站(ToolContext.expectSite)
      }
    }
    // 改参重闸不走「总允许」捷径:同会话另一张卡刚点了总允许,也不能让这次改过的参数跳过下面的 hook(Codex 09-27 复审)。
    // 远程污点 run 也不走:本机在这个会话里点过的「总允许 run_bash」会让远程 run 越过上限档(C3)。
    // 会话互发起的那一轮带了上限档(runApprovalCaps):上限档要问的,本会话以前点过的「总允许」也不代答(Codex 11-08)。
    // 用户自己的标签不认「总允许」(12-07 用户定:那张卡只有 批准 / 允许 <网站> / 拒绝;运行 JS 每次问),按网站放行代替它。
    if (!userBrowser && !editedOnCard && !remote && isAlwaysAllowed(ctx.sessionId, name) && !(cap && (await capWouldAsk(call, cap, ctx, remote)))) return { action: 'approve' };
  }

  // —— PermissionRequest hook：在弹审批 UI 前问 hook（host-only）。deny → 拒绝；allow → 跳过用户审批直接放行。——
  const permV = await runHooks('PermissionRequest', {
    tool_name: name,
    tool_input: parseCallArgs(call),
    // 具名子代理的调用在父 run 的 ALS 里送审、却在子代理的 ALS 里执行(subAgent.ts runWithAgentSlug):
    // hook 必须看到**执行身份**,否则「只允许父代理」的 hook 会放行一个其实由 subby 执行的 manage_harness(Codex 09-15)。
    session_id: ctx.sessionId, run_id: runId, cwd: ctx.cwd, agent_slug: ctx.execAgentSlug ?? currentAgentSlug(),
  }, {
    profile: ctx.profile,
    execMode: ctx.execMode === 'host' ? 'host' : 'sandbox',
    cwd: ctx.cwd, sessionId: ctx.sessionId, runId, signal, disableHooks: ctx.disableHooks,
  });
  // 诚实性:这是 hook 挡的,不是用户拒的 —— 不写清楚,模型和用户都会以为「用户拒绝了该操作」
  if (permV.block) return { action: 'reject', rejectReason: 'Denied by a PermissionRequest hook.' };
  // hook 的 allow 对远程污点 run 同样不越过上限档(C3):上限档本身要问的,hook 也不代答;block 照常生效。
  if (permV.allow && !protectedAsk && !alwaysAsk && !mustAsk && !(cap && (await capWouldAsk(call, cap, escCtx, remote)))) return { action: 'approve' };
  // 弹卡前和改参重闸都校验插件参数,错误直接回模型。没人能答的 run 走下面的无人值守拒绝。
  if (!(ctx.unattended && !ctx.approvalDeferral)) {
    const schemas = declaredToolSchemas(name, ctx.profile, profileOrUndefined());
    const invalid = schemas && invalidArgsMessage(name, call.function.arguments, schemas);
    if (invalid) return { action: 'reject', rejectReason: invalid, invalidArgs: true };
    const preflight = declaredPreflight(name, ctx.profile, profileOrUndefined());
    const pfArgs = preflight ? parseArgsForPreflight(call.function.arguments) : null;
    if (preflight && pfArgs) {
      let msg: unknown;
      try { msg = preflight(pfArgs); } catch { msg = undefined; }
      if (typeof msg === 'string' && msg.trim()) {
        return { action: 'reject', rejectReason: /^Error:/.test(msg) ? msg : `Error: ${msg}`, invalidArgs: true };
      }
    }
  }

  // 改参重闸:「这个档位下这个工具要不要问」刚在审批卡上被答过(批准者就是在那张卡上改的参数),不问第二遍 ——
  // 否则桌面 / TUI 改完 bash 命令还得再批一次。越界写与 custom ask 规则看的是**参数**,照新参数重问(上面的 deny 规则与 hook 也已按新参数判过)。
  // Must-confirm is judged on the new arguments too (Desktop MCP always re-gates with editedOnCard).
  if (editedOnCard && !escalate && !forceAsk && !protectedAsk && !mustAsk) return { action: 'approve' };

  // Plugin task pre-authorization: only replaces a plain mode ask for the owner plugin's own 'command' tool.
  // Everything that rejects or forces an ask has already been decided above.
  const plainModeAsk = !escalate && !forceAsk && !control && !protectedAsk && !alwaysAsk && !mustAsk && !browserCard;
  // A must-confirm call of the owner (no other reason to ask) also brings the run's one consent card forward:
  // without it a task whose first steps all need confirmation would only see the consent card much later.
  // Consent never approves it: the same call is gated again and confirmRequired is judged with the new state.
  // The separate approval for acting on the user's own browser tab is only computed above when nothing else asks;
  // it is its own gate, so the 'all' level (which waives confirmRequired only) must never stand in for it.
  const userTabAsk = mustAsk && mode !== 'full-auto' && USER_BROWSER_ACTIONS.has(name) && !ctx.approvalDeferral
    && await userBrowserActionGated(ctx.sessionId);
  const confirmOnlyAsk = mustAsk && !escalate && !forceAsk && !control && !protectedAsk && !alwaysAsk && !browserCard && !userTabAsk;
  if ((plainModeAsk || confirmOnlyAsk) && !editedOnCard) {
    // A must-confirm call is approved here only at the 'all' level (pluginPreauthVerdict checks it).
    const verdict = pluginPreauthVerdict(runId, call, scope || undefined, ctx, mode, cap, signal, confirmOnlyAsk);
    if (verdict === 'approve' && scope) {
      // Checked again right before the tool starts (remote taint / revocation can land in between).
      const held = scope;
      const needAll = confirmOnlyAsk;
      const preauthHolds = (): boolean => preauthStillHolds(runId, held, ctx, needAll);
      const regate = (): Promise<ApprovalDecision> =>
        gateToolCall(runId, call, { ...ctx, pluginPreauth: false, park: false, parkedWait: !!ctx.park || !!ctx.parkedWait }, signal);
      return {
        action: 'approve', preauthHolds,
        // Also re-reads the session's approval mode: switched to one where this skip does not apply (e.g. readonly)
        // → gated again, as a fresh gate would now. Unreadable → gated again.
        preauthRecheck: () => {
          if (!preauthHolds()) return regate();
          if (!ctx.modeSessionId) return null; // the run's snapshot mode cannot change
          return storedApprovalMode(ctx.modeSessionId).then((stored) => {
            let now = stored || normalizeApprovalMode(ctx.approvalMode, 'run snapshot');
            if (now === 'custom') now = customRules().base;
            return preauthModeAllows(now, needAll) && preauthHolds() ? { action: 'approve' as const, preauthHolds } : regate();
          }, () => regate());
        },
      };
    }
    if (verdict !== 'no' && verdict !== 'approve') {
      // First use in this run: one consent card (shared by parallel calls). Once it settles, this call goes through
      // the gate again: consent given → skipped (or its confirm card when confirmRequired still asks);
      // declined / stopped / superseded → the normal per-call card.
      // Tray runs park like any other card (same pattern as the edited-on-card re-gate below).
      const parkedWait = !!ctx.park || !!ctx.parkedWait;
      const decided = verdict.consent.then(() => gateToolCall(runId, call, { ...ctx, park: false, parkedWait }, signal));
      if (ctx.park) return { action: 'park', decided, preview: approvalPreview(call, { profile: ctx.profile }) };
      return decided;
    }
  }

  // 控制面调用因保护配置而问(完全放行档改默认工作目录)时,卡上同样先放引擎自己读到的事实,不只是模型写的那句。
  const base = control || (protectedAsk && isControl) ? await controlPreview(call)
    : name === 'git_commit' || name === 'git_push' || name === 'git_pull' || name === 'git_publish' ? await gitPreview(call, ctx.projectPath, ctx.profile, ctx.extraRoots)
    : approvalPreview(call, { profile: ctx.profile });
  const preview = protectedAsk
    ? '⚠ Protected config or credentials · ' + base
    : escalate ? '⚠ Write outside the workspace · ' + base : base;
  // 带了 ⚠ 前缀的不给结构化版:警示只在 preview 里,卡上换成本地化那句就把它丢了。
  const previewI18n = preview === base ? approvalPreviewI18n(call) : undefined;
  // 「为什么问你」(B3):保护路径 > 用户自己写的规则 > 越界升级 > 档位本身。
  // 保护路径排最前:它是「总允许在这里不作数、完全通行也要问」的那个理由,卡片据此说清(契约 C6,桌面映射 zh/en 文案)。
  const reason: ApprovalReason = protectedAsk
    ? { kind: 'protected', mode }
    : alwaysAsk
      ? { kind: 'always', mode }
      : mustAsk
        ? { kind: 'confirm', mode, detail: confirmDetail! }
      : forceAsk
        ? { kind: 'custom-ask', rule: askRule, mode }
        : escalate
          ? { kind: 'escalate', mode }
          : control ? { kind: 'control', mode } : { kind: 'mode', mode };
  if (ctx.approvalTurnIsCurrent?.() === false) {
    return { action: 'reject', rejectReason: SUPERSEDED_REJECT_REASON };
  }
  // 无人值守且没有异步审批通道(自动化 / Muse 完全通行档,被远端 steer 染色后才会走到这里):没人答,await 就是永久挂起 → 直接拒。
  if (ctx.unattended && !ctx.approvalDeferral) {
    return { action: 'reject', rejectReason: UNATTENDED_REJECT_REASON };
  }
  // 无人值守 run:没有订阅者能应答 approval_request,await 就是永久卡死 → 排队 / 代批(动态 import 防模块环)。
  if (ctx.approvalDeferral) {
    const { deferApproval } = await import('./pendingApprovals.js');
    if (ctx.approvalTurnIsCurrent?.() === false) return { action: 'reject', rejectReason: SUPERSEDED_REJECT_REASON };
    // 控制面不交给代批判官(评审 #2):判官的放行口径是「可逆 / 在工作区内」,答不了「要不要让某个 agent 到点无人值守全开跑」,
    // 而 H1 的约定是这类调用必须由用户本人点头 → 'agent' 档也按 'queue' 排队进收件箱。
    return deferApproval(runId, call, preview, reason, control ? { ...ctx, approvalDeferral: 'queue' } : ctx);
  }
  // 挂起(park)的这张,以及它兑现途中改参数后的重闸(主循环同样不等它):名额不在审批这里还(services/runAdmission.ts)
  const parkedWait = !!ctx.park || !!ctx.parkedWait;
  // Must-confirm on the owner's tool in the main loop of a run that asked for pre-authorization: only the owner
  // plugin approves it, whether consent is granted, declined, revoked or unreadable (same scope as the skip itself).
  const pluginOnly = mustAsk && !protectedAsk && !!scope;
  const toolOwner = boundToolOwner(name, ctx);
  const decided = requestApproval(runId, call, preview, signal, reason, remote, previewI18n, {
    parked: parkedWait, approvalTurnIsCurrent: ctx.approvalTurnIsCurrent, ...(browserCard ? { browser: browserCard } : {}),
    ...(pluginOnly ? { pluginOnly: true } : {}),
    ...(ctx.runOwner ? { runOwner: ctx.runOwner } : {}), ...(toolOwner ? { toolOwner } : {}),
  }).then(async (d): Promise<ApprovalDecision> => {
    if (d.action === 'reject') return d;
    let out: ApprovalDecision = { action: 'approve' };
    if (d.argsOverride) {
      // 批准时改了参数 → 真正要执行的是新参数,批准只覆盖卡上显示过的那份:按新参数把整道闸重过一遍
      // (custom 规则 / known-safe / 越界升级 / PermissionRequest hook 都认新参数)。从前改写后直接执行,
      // 改成工作区外路径或 deny 规则挡的命令都不再过闸。再次弹卡时批准者可能又改一次 → 取最后一次的参数。
      // 重闸一律当场等(park:false):挂起的那张卡正由这条 decided 兑现,重闸再挂一次就没人兑现了。
      const edited: ToolCall = { ...call, function: { ...call.function, arguments: JSON.stringify(d.argsOverride) } };
      const again = await gateToolCall(runId, edited, { ...ctx, park: false, parkedWait }, signal, true);
      if (again.action === 'reject') return again;
      out = { action: 'approve', argsOverride: again.argsOverride ?? d.argsOverride };
    }
    // 「总允许」在重闸**之后**才记:先记的话,重闸那一趟被 isAlwaysAllowed 提前放行,改后的参数就绕过了 PermissionRequest hook(Codex 09-27)。
    // 越界写、custom 的 ask 规则都不进「总允许」:前者每次都确认,后者是用户写死的「永远问我」。
    // 远程污点 run 的「总允许」按单次批准算:记下来就等于远端改了本机会话的审批面(本机 run 随后也吃它)。
    // 用户自己标签上的卡(browserCard)按了「总允许」也只算这一次:旧客户端 / TUI 发来的 approve_always 不能绕开「运行 JS 每次问」和按网站划的界。
    if (d.action === 'approve_always' && !browserCard && !escalate && !forceAsk && !protectedAsk && !control && !remote && !alwaysAsk && !mustAsk
      && ctx.approvalTurnIsCurrent?.() !== false) allowAlways(ctx.sessionId, name);
    // 「允许这个网站」:同「总允许」的几道条件,外加这张卡确实给了这个按钮(有网站、是放行管得到的动作)。
    // 卡上改过参数的不记(批的是改后的那一次,不是这个网站);远端染色按拍板这一刻现判 —— 卡挂着的时候,
    // 同一轮里另一张卡被远端答了也会染上(Codex 12-07)。记不下来(名单文件读不了)也不影响这一次的批准。
    if (d.action === 'approve_site' && browserCard?.siteGrant && browserCard.site && !d.argsOverride && !escalate && !forceAsk && !protectedAsk && !control && !alwaysAsk && !mustAsk
      && !remote && !effectiveRemote({ remote: ctx.remote, runId }) && ctx.approvalTurnIsCurrent?.() !== false) {
      await grantSite(browserCard.site).catch((e) => console.warn(`[approvals] could not remember the site grant: ${e?.message || e}`));
    }
    // 卡上写给用户看的网站 = 这次批准管的网站:执行前再核一次,标签已经不在这个网站就不动手
    if (browserCard?.site) out.expectSite = browserCard.site;
    out.userConfirmed = true;
    return out;
  });
  if (ctx.park) return { action: 'park', decided, preview };
  return decided;
}

// ── Per-call must-confirm + plugin task pre-authorization ─────────────────────

const CONFIRM_FALLBACK = 'This action needs your confirmation.';
/** capabilities.confirmRequired of the bound owner implementation: null = no confirmation needed; otherwise the
 *  sanitized reason. Any doubt (unparseable arguments, a throw, an unexpected return value, a declaration that is
 *  not a function) means "must confirm". */
function confirmRequiredDetail(tool: ToolDef, call: ToolCall, callContext: () => ConfirmCallContext): string | null {
  const caps = tool.capabilities;
  if (!caps || !('confirmRequired' in caps) || caps.confirmRequired === undefined) return null;
  const check = caps.confirmRequired;
  if (typeof check !== 'function') return CONFIRM_FALLBACK;
  const args = parseArgsForPreflight(call.function.arguments);
  if (!args) return CONFIRM_FALLBACK;
  // Read-only snapshot (no prompts, no writes).
  let info: ConfirmCallContext;
  try { info = Object.freeze({ ...callContext() }); } catch { return CONFIRM_FALLBACK; }
  let v: unknown;
  try { v = check(args, info); } catch { return CONFIRM_FALLBACK; }
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !v.trim()) return CONFIRM_FALLBACK;
  return previewText(v).slice(0, 300) || CONFIRM_FALLBACK;
}

/** Plugin that registered the implementation this call is bound to (undefined: unbound, core, app tool). */
function boundToolOwner(name: string, ctx: GateCtx): string | undefined {
  try { return pluginProviderOwner(ctx.boundTool?.(canonicalToolName(name))?.source); } catch { return undefined; }
}

interface OwnerCall { entry: RunPreauth; tool: ToolDef }
/** This run asked for pre-authorization (plugins/runs.ts start), its plugin is still enabled, and the call is bound to
 *  that plugin's own implementation. Same-name tools of other plugins, the core or apps never count. */
function ownerCall(runId: string, name: string, ctx: GateCtx): OwnerCall | undefined {
  const entry = runPreauth(runId);
  if (!entry) return undefined;
  try { if (!entry.alive()) return undefined; } catch { return undefined; }
  let bound: { source: object; tool?: ToolDef } | undefined;
  try { bound = ctx.boundTool?.(canonicalToolName(name)); } catch { return undefined; }
  if (!bound?.tool || pluginProviderOwner(bound.source) !== entry.owner) return undefined;
  return { entry, tool: bound.tool };
}

/**
 * Where the pre-authorization can apply at all (consent not consulted): main-loop call, local and attended run,
 * host execution, same session and user as registered, and the owner's own tool declared exactly
 * `approval: 'command'` with a confirmRequired function. The skip, `preauthorized` and `pluginOnly` all use this.
 */
function preauthScope(runId: string, owned: OwnerCall, ctx: GateCtx, remote: RemoteInfo | undefined): OwnerCall | undefined {
  if (!ctx.pluginPreauth || ctx.execMode !== 'host' || remote || effectiveRemote({ remote: ctx.remote, runId })) return undefined;
  if (ctx.unattended || ctx.approvalDeferral || isUnattendedRun(runId)) return undefined;
  const { entry, tool } = owned;
  if (entry.sessionId !== ctx.sessionId || (ctx.userId !== undefined && ctx.userId !== entry.userId)) return undefined;
  if (tool.capabilities?.approval !== 'command' || typeof tool.capabilities?.confirmRequired !== 'function') return undefined;
  return owned;
}

/** A pre-authorized approval still holds right before execution: same registration, plugin enabled, run local, consent
 *  granted (at the 'all' level when the call needed confirmation). */
function preauthStillHolds(runId: string, held: OwnerCall, ctx: GateCtx, needAll = false): boolean {
  try {
    if (runPreauth(runId) !== held.entry || !held.entry.alive() || effectiveRemote({ remote: ctx.remote, runId }) || isUnattendedRun(runId)) return false;
    const c = runConsent(held.entry);
    return needAll ? c === 'granted-all' : consentGranted(c);
  } catch { return false; }
}

/**
 * Would a plain mode ask (or, with `confirmOnly`, a must-confirm ask) on this call be skipped by the plugin's
 * pre-authorization? Needs preauthScope (above), effective mode 'auto-edit' (readonly never; full-auto never reaches
 * here for a plain ask; an 'all'-level run also in full-auto for must-confirm), no run cap, and consent. A plain ask
 * is skipped at either level; a must-confirm ask only when the run asked for 'all' and 'all' consent is on record.
 * Missing consent for what the run asked → ask once per run with a local-only consent card the plugin cannot approve;
 * declined → the rest of the run keeps what it had. Unreadable record → ask per call, never prompt or write.
 */
/** The effective approval mode under which pluginPreauthVerdict can approve (plain ask: auto-edit; must-confirm at
 *  the 'all' level: auto-edit or full-auto). */
function preauthModeAllows(mode: ApprovalMode | undefined, confirmOnly: boolean): boolean {
  return mode === 'auto-edit' || (confirmOnly && mode === 'full-auto');
}

function pluginPreauthVerdict(
  runId: string, call: ToolCall, scope: OwnerCall | undefined, ctx: GateCtx, mode: ApprovalMode | undefined,
  cap: CapMode | undefined, signal?: AbortSignal, confirmOnly = false,
): 'approve' | 'no' | { consent: Promise<boolean> } {
  if (cap || !scope) return 'no';
  const wantAll = scope.entry.level === 'all';
  if (!preauthModeAllows(mode, confirmOnly && wantAll)) return 'no';
  // Defensive: no same-name declaration anywhere may be stricter than 'command'.
  if (declaredApproval(call.function.name, ctx.profile) !== 'command') return 'no';
  const { entry } = scope;
  const consent = runConsent(entry);
  if (consent === 'granted-all' || (consent === 'granted' && !confirmOnly && (!wantAll || entry.allDeclined || entry.consentSettled))) return 'approve';
  // Unreadable record, declined, or the one consent card of this run already settled → per-call asks.
  if (consent === 'unknown' || entry.declined || entry.consentSettled) return 'no';
  // Standard consent on record: only a run that asked for 'all' (and has not declined it) gets the all-level card.
  // An 'all' run whose all level was declined or revoked gets no card at all (approving it could not count).
  if (wantAll ? entry.allDeclined : consent === 'granted') return 'no';
  entry.consentAsk ??= askPreauthConsent(runId, call, entry, ctx, signal, !!ctx.park || !!ctx.parkedWait);
  return { consent: entry.consentAsk };
}

async function askPreauthConsent(runId: string, call: ToolCall, entry: RunPreauth, ctx: GateCtx, signal: AbortSignal | undefined, parked: boolean): Promise<boolean> {
  try {
    const level = entry.level === 'all' ? 'all' : 'standard';
    const text = consentPreview(entry.owner, level);
    const vars = Object.fromEntries(Object.entries(text.previewI18n.vars).map(([k, v]) => [k, previewText(v)]));
    const d = await requestApproval(runId, call, previewText(text.preview), signal, { kind: 'consent', detail: previewText(entry.owner) }, undefined,
      { key: text.previewI18n.key, vars }, { parked, localOnly: true, consent: true, approvalTurnIsCurrent: ctx.approvalTurnIsCurrent,
        ...(ctx.runOwner ? { runOwner: ctx.runOwner } : {}) });
    // Rejected, stopped, superseded, answered while the run became remote-tainted, consent revoked meanwhile
    // (declineRuns marks this run), or this run's registration is gone / its plugin disabled: not consent, nothing is
    // written. A revocation from before this card is not a reason: approving the card is the new consent.
    let current = false;
    try { current = runPreauth(runId) === entry && entry.alive(); } catch { current = false; }
    if (d.action === 'reject' || ctx.approvalTurnIsCurrent?.() === false || effectiveRemote({ remote: ctx.remote, runId })
      || !current || entry.declined || (level === 'all' && entry.allDeclined)) {
      // Declining the all-level card only declines that level: a standard consent on record still applies.
      if (level === 'all') entry.allDeclined = true; else entry.declined = true;
      return false;
    }
    try { recordPreauthConsent(entry.userId, entry.owner, level); } catch (e: any) {
      // Not saved (unreadable record, disk, lock): not consented (at this level), this run included.
      console.warn(`[approvals] could not save the plugin pre-authorization consent; treating it as not given: ${e?.message || e}`);
      if (level === 'all') entry.allDeclined = true; else entry.declined = true;
      return false;
    }
    return true;
  } catch {
    if (entry.level === 'all') entry.allDeclined = true; else entry.declined = true;
    return false;
  } finally {
    entry.consentSettled = true;
  }
}

/** git_commit / git_push / git_pull 的卡面:提交哪些文件、推到哪个站哪个仓库用谁的账号(tools/builtin/git.ts gitApprovalPreview)。
 *  限时 3 秒(它挡在审批卡前面),读不到 / 出错退回参数。动态 import:git 工具模块经 registry 回连这里。 */
async function gitPreview(call: ToolCall, cwd: string | undefined, profile: AppProfile | undefined, extraRoots?: string[]): Promise<string> {
  try {
    const { gitApprovalPreview } = await import('../tools/builtin/git.js');
    const timeout = new Promise<null>((resolve) => { setTimeout(() => resolve(null), 3000).unref(); });
    const text = await Promise.race([gitApprovalPreview(call.function.name, parseCallArgs(call), cwd, extraRoots), timeout]);
    if (text) return previewText(text);
  } catch { /* 退回参数 */ }
  return approvalPreview(call, { profile });
}

/** 这次调用若按上限档 cap 判,需不需要问人(custom 的 allow 规则对远程污点 run / 树外会话消息那一轮不许越过它)。 */
async function capWouldAsk(
  call: ToolCall,
  cap: CapMode,
  ctx: { sessionId?: string; execMode?: string; cwd?: string; extraRoots?: string[]; approvalDeferral?: 'queue' | 'agent'; profile?: AppProfile },
  remote: RemoteInfo | undefined, // 没有 = 会话消息上限(跨树互发):同样不让 custom allow 越过上限,额外可写根也不认
): Promise<boolean> {
  if (cap === 'full-auto') return false;
  const name = call.function.name;
  if (name === 'run_bash' && isKnownSafeBash(bashCommandOf(call), ctx.cwd)) return false;
  if (ctx.execMode === 'host' && writeEscalationNeeded(call, { cwd: ctx.cwd, remote })) return true; // 远程不认额外可写根,也不认 C8 禁用的 cwd
  const userBrowser = USER_BROWSER_ACTIONS.has(name) && !ctx.approvalDeferral && await userBrowserActionGated(ctx.sessionId || '');
  return toolNeedsApproval(name, cap, { userBrowser, widgetWrite: widgetWrite(call), profile: ctx.profile });
}
