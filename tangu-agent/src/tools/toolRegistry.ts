/**
 * 开放工具注册表(G3):工具以 ToolProvider 自注册,取代 registry.ts 的封闭 TOOLS 字面量;
 * 工具可声明 isEnabledFor(profile, ctx) 做运行时能力门禁(参考 hermes §4.2 + openhanako §3.2),
 * 杜绝 loop 里写 `if (app === 'xx')` 的分支蔓延。
 *
 * 内置 provider 由 registry.ts(门面)按固定顺序注册;app 自带工具经
 * AppProfile.toolLoadout.providers 注入(resolve 时排在内置之后,不受 builtins 白名单约束)。
 */
import { multiAccountToolAllowed } from './multiAccountTools.js';
import { standInOf, standInToolDenied } from '../services/accessDomain.js';
import type { ToolImpl, ToolContext } from './toolTypes.js';
import type { AppProfile } from '../seams/appProfile.js';
import { DIRECT_CHAT_FACE, presetOf } from '../core/presetTable.js';
import { WORKSPACE_TOOLS } from '../workspace/runs.js';
import { isHostSandboxRestricted, isHostSandboxToolAllowed, resolveHostSandboxPolicy } from '../sandbox/hostSandboxPolicy.js';
import { effectiveRemote } from '../services/remoteOrigin.js';
import { toolDefinitionIssue, warnInvalidTool, usableToolDefinition } from './toolDefinitionValidation.js';
import { mcpDeclaredApproval } from '../mcp/connectors.js';
import { sanitizePart, type LoadedMcpTool } from '../mcp/toolBridge.js';
import type { McpManager } from '../mcp/manager.js';

/**
 * 操控整台电脑桌面的工具(Computer Use)。唯一的现成声明是 capabilities.concurrencyKey === 'computer-use' —— 内置捆绑的
 * @forsion/tangu-computer-use 给它的每个工具都这么声明(Forsion-Instrumentality-Project/tangu-computer-use/src/tools.ts)。
 * ⚠️ 这是耦合:那边改 key 名,这道远程闸就静默失效 —— 改名前先改这里。
 */
export const COMPUTER_USE_CONCURRENCY_KEY = 'computer-use';
export function isComputerUseTool(t: { capabilities?: { concurrencyKey?: string } }): boolean {
  return t.capabilities?.concurrencyKey === COMPUTER_USE_CONCURRENCY_KEY;
}
/**
 * 主模型收不到原图时 Computer Use 不可用,给模型读的那句原因(英文)。系统提示 / 按名调用 / load_tools 三处共用。
 * 必须说清「不是插件没开」:工具从工具面里消失后,模型自己的诊断是「请启用 Computer Use 插件」(live 10-08 实测,
 * 尤其读了配套技能里那句「看不到观察工具就报告缺能力」之后)—— 用户照做也没用。
 * 两种原因各说各的(Codex 10-08):「图像识别」设成「总是」时模型也许本来能看图,那时说「这个模型没有图像输入」是错的,
 * 出路也不同:只有把那个设置改回按需这一条 —— 「总是」是全局设置,不看模型,换哪个模型图都照样先转成文字,
 * 所以这句里不能出现「或者换模型」(头两版写了,模型照着告诉用户,用户换了也没用)。
 * 「总是」那句里的设置名和选项名照抄桌面设置页实际显示的字(desktop AuxModelChoice 的 aux.visionBehavior / aux.visionCompact.*),
 * 用户要照着去找;第一版写的是引擎内部的叫法 "Auto",下拉里没有这一项。那边改文案时这句一起改。
 * 中文那套字(图像处理方式 / 始终使用 / 按需使用)另起一句、限定「用户用中文写的时候才用」,live 10-08 试了三种写法:
 *   · 括号里顺带一提「(in the Chinese interface …)」→ 英文提问 10 次里 2 次被整段用中文回答,其余 8 次英文里夹一段中文(之前 29 次是 0 次);
 *   · 完全不写 → 英文正常,但中文提问 6 次里只有 0 次用对设置页上的字(译成「图像处理 / 始终 / 需要时」,或者干脆留着英文);
 *   · 现在这样 → 见当天汇总。
 */
export function computerUseUnavailableReason(why: ToolContext['computerUseUnavailable']): string {
  // 两种原因同一个句式,只换「为什么」和「怎么办」。句式是 live 10-08 试出来的(见当天汇总),改之前重跑 --only cuoff:
  //   · 「不是插件没开」必须有 —— 工具消失后模型自己的诊断就是「请启用插件」;
  //   · 「别只报告工具缺失」必须有 —— 配套技能里写着「看不到观察工具就报告缺能力」,模型读完它会只说一句「工具用不了」,不带原因和出路;
  //   · 不带括号条件、不绕 —— 「总是」那句的第一版又长又带「(if the current model has image input)」,带技能时 0/3。
  const [cause, tell] = why === 'always-transcribe'
    ? ['because the "Image handling" setting is on "Always": every image is turned into text first, so no model gets to see the screen',
      'that computer control does not work while "Image handling" in Settings is on "Always", that they need to change it to "When needed", and that switching models will not help until they do. ' +
      'Reply in the language the user wrote in; only when that is Chinese, use the names shown in the Chinese interface instead: 图像处理方式, 始终使用, 按需使用']
    : ['with the current model because it has no image input',
      'that computer control does not work with this model and that they need to switch this chat to a model with image input'];
  return `Computer control (looking at the screen, clicking and typing in desktop apps) is unavailable ${cause}. ` +
    'This is not a missing plugin or permission, and enabling anything will not help. ' +
    `When the user asks for it, do not just report that the tools are missing: tell them plainly ${tell}.`;
}

export interface ToolDef extends ToolImpl {
  name: string;
  /** 运行时门禁:缺省=总可用。resolve 时统一过滤(在 mode/toolLoadout 过滤之后)。 */
  isEnabledFor?(profile: AppProfile, ctx: ToolContext): boolean;
  /** 按需装载(P0-2,借 pi deferred-tools):true=定义默认不进 defs,系统提示只留目录一行;
   *  经 load_tools 解锁(或历史里用过/系统 run)后追加在 defs 末尾。执行侧不受影响。 */
  deferred?: boolean;
  /** 同组连坐解锁(如 start/wait_discussion):解锁组内任一即整组解锁。 */
  deferGroup?: string;
  /** 目录行文案(英文一句话,带典型触发意图;缺省取 description 首行截断)。 */
  deferHint?: string;
  /** Match the catalog to a capability-dependent definitionFor without loading its full schema. */
  deferHintFor?(ctx: ToolContext): string;
  /** 客户端能力(如 'phone.intents'):本工具靠发起端原生层执行(ctx.requestClientAction)。声明了就过
   *  clientCapabilityAllowed 中央闸(default-deny),且工具名必须以 `<ns>_` 开头。契约 tangu-agent/docs/phone-control.md §2。 */
  clientCapability?: string;
}

/** 一组工具的提供者:内置工具按域拆若干 provider,app 自带工具经 AppProfile.toolLoadout.providers 注入。 */
export interface ToolProvider {
  id: string;
  tools(): ToolDef[];
  /** 'plugin' = 插件注册(plugins/bootstrap、plugins/registry 打标)。chat 正向面只认核心 provider:
   *  插件同名 web_search/write_file 也进不了 chat 面(creview 09-07 E6);work/coding 面为空,不受影响。 */
  origin?: 'plugin';
  /** 宿主打的标(plugins/bootstrap 按 plugins/official.ts 的判定现填,插件自己写的值一律被覆盖):官方签名捆绑包里的引擎插件。
   *  只开两扇门:chat 预设的 toolFace.officialPlugin 点名的工具、capabilities.approvalPreview。 */
  official?: boolean;
  /** 宿主打的标:注册这个 provider 的插件 id(plugins/bootstrap 现填)。分身只给注册它那个通道的插件的工具(services/accessDomain)。 */
  ownerPlugin?: string;
  /** 宿主打的标(plugins/bootstrap 现填,插件自己写的值一律被覆盖):这个 provider 来自被宿主点名的拓展包。
   *  有它的 provider 的工具只在名字没人占时才登记(见 providerTools / addonToolPlan):永远是拓展让。 */
  addon?: ToolAddonAttribution;
}

/** 拓展工具的归属:哪个拓展包(共享域 plugins/ 下的目录名、生效插件 id)、叠在哪几个原插件上(manifest extends 的 id)。 */
export interface ToolAddonAttribution { package: string; id: string | null; extends: string[] }

/** 拓展的工具为什么没登记:和核心工具 / 某个插件的工具 / 排在前面的拓展的工具同名,或用了保留的名字(旧工具别名、mcp__ 前缀)。 */
export type AddonToolConflict =
  | { kind: 'core' }
  | { kind: 'plugin'; plugin?: string }
  | { kind: 'addon'; package: string }
  | { kind: 'reserved' };

// 各 preset 的情境 deferred 集合住 core/presetTable.ts(单源);这里 re-export 保持既有 import 路径。
export { CODING_PRESET_DEFERRED } from '../core/presetTable.js';

/** MCP 工具是否按需加载(11-06):缺省是 —— 一个连接器的工具定义动辄几十 KB,不用也每次请求都重读。
 *  server 配置 `deferLoading: false` 的常驻。与 isDeferredIn 分开判:内置工具的判定与工具快照字节一个不动;
 *  也**不吃** Muse / 自动化的 deferBypass —— 那条豁免是怕系统驱动的 run 找不到内置工具,第三方工具照样按需。 */
export function isMcpDeferred(t: Pick<LoadedMcpTool, 'deferLoading'>): boolean {
  return t.deferLoading !== false;
}

type McpAccess = Pick<ToolContext, 'standIn' | 'preset' | 'modeFace' | 'hostSandbox' | 'execMode' | 'toolsStrict' | 'toolsList'>;

function mcpAllowed(ctx: McpAccess): boolean {
  return !standInOf(ctx) && presetOf(ctx.preset).externalTools && !ctx.modeFace && !isHostSandboxRestricted(ctx);
}

/** 严格名单只为可能产出获准工具的服务等待。名字截断和去重可能截掉服务名前缀的末尾。 */
export async function waitForVisibleMcp(mcp: McpManager, ctx: McpAccess, enabled: string[] | undefined, signal: AbortSignal): Promise<void> {
  if (!mcp.waitForStartup || !mcpAllowed(ctx) || enabled?.length === 0) return;
  if (ctx.toolsStrict) {
    const names = ctx.toolsList?.filter(name => name.startsWith('mcp__'));
    if (!names?.length) return;
    enabled = (enabled ?? mcp.listStatus().map(s => s.name)).filter(server => {
      const prefix = `mcp__${sanitizePart(server)}__`;
      return names.some(name => name.startsWith(prefix) || (name.length === 64 && prefix.startsWith(name.replace(/_\d+$/, ''))));
    });
    if (!enabled.length) return;
  }
  await mcp.waitForStartup(enabled, signal);
}

/** 本 run 工具面里看得见的 MCP 工具(外部工具闸、严格名单、定义校验、与内置 / 自定义撞名,全与 defs 同一判定)。
 *  目录(listDeferredTools)、defs(getToolDefinitions)、解锁(load_tools)三处共用,别各写一份 —— 三处一分叉,
 *  就会出现「目录里有、装不上」或「装上了、defs 里没有」。taken = 本 ctx 的内置 + 自定义工具名(调用方现算,本层拿不到 profile)。 */
export function visibleMcpTools(ctx: ToolContext, taken: ReadonlySet<string>): LoadedMcpTool[] {
  if (!ctx.mcpTools?.size) return [];
  if (!mcpAllowed(ctx)) return [];
  const out: LoadedMcpTool[] = [];
  for (const t of ctx.mcpTools.values()) {
    if (ctx.toolsStrict && !ctx.toolsList?.includes(t.name)) continue;
    if (!usableToolDefinition(t?.definition, `mcp:${t?.serverName || '(unknown)'}`, t?.name)) continue;
    if (taken.has(t.name)) continue; // mcp__ 前缀理论上不冲突,保险跳过
    out.push(t);
  }
  return out;
}

/** 目录里一行的说明:第三方文本进系统提示,只取首行、去掉控制字符、截 120 字,前面标上 server 名。 */
export function mcpCatalogHint(t: LoadedMcpTool): string {
  const first = String(t.definition?.function?.description || '').split('\n')[0].replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim();
  return `(MCP server ${t.serverName}) ${first}`.slice(0, 120);
}

/** 工具在本 ctx 下是否按 deferred 处理:静态标记 ∪ 本 preset 的情境集合(PRESET_TABLE.toolFace.deferred)。
 *  目录(listDeferredTools)、defs 过滤(getToolDefinitions)、解锁(load_tools)三处必须
 *  共用本判定——2026-08-09 前 load_tools 只认静态 deferred:true,coding 预设的情境 deferred
 *  工具在目录里被广而告之却解锁不了("Unknown/not loadable"),Codex 评审抓到的存量 bug。 */
export function isDeferredIn(ctx: ToolContext, name: string, deferred?: boolean): boolean {
  // 子代理(delegate)现在**有** load_tools 这条通道了(subAgent.ts 给它自己的 unlockedTools/
  // unlockTools + 目录段),deferred 工具不再是「看不见且取不回」。这条窄口因此不再是能力闸,
  // 只剩一个作用:省掉那一轮 load_tools。read_document 值得省 —— delegate 自己的描述就写着
  // batch file analysis,PDF/Office 正是那里的典型输入;read_file 读二进制文档只有乱码,且
  // (hostExec.ts 有意如此)不给任何指向 read_document 的提示,子代理拿到的是**静默的垃圾**
  // 而不是可恢复的报错,发现不了就不会去 load。
  // ponytail: 上限=一个工具名。别在这儿续名单 —— 其余按需工具走 load_tools 那条通道即可。
  if (name === 'read_document' && (ctx.subAgentDepth || 0) >= 1) return false;
  // 插件模式:声明点名的宿主工具一律常驻。工具面已收窄成那几件,再按需加载只会让点名的工具取不到(load_tools 不一定在面里)。
  if (ctx.modeFace?.host.has(name)) return false;
  return !!deferred || presetOf(ctx.preset).toolFace.deferred.has(name) || (!!ctx.shelvedTools?.has(name) && isShelvable(name));
}

/** agent 自己收不得的工具(读侧 isDeferredIn 与写侧 manage_harness 校验共用:HARNESS.md 可手改 / 可同步,盘面写了也不认):
 *  - 基建三件(同 LOADOUT_EXEMPT)、自进化入口本身(撤回收起靠它)、技能入口(/skill 的「先 use_skill」指令靠它在 defs 里);
 *  - 自我维护那几件(记忆 / 协作说明 / 日志 / 待办):它们是模型**不经提醒自己伸手**才有用的工具,「最近没调过」不等于没用 ——
 *    收进按需目录后模型就不会再主动记了,用户看到的是「它不记事了」而找不到原因。用量巡检(loadoutUsage)也因此不把它们列为候选。 */
const SELF_KEPT = new Set(['manage_harness', 'use_skill', 'remember', 'manage_human', 'log_event', 'todo_write']);
export function isShelvable(name: string): boolean {
  return !LOADOUT_EXEMPT.has(name) && !SELF_KEPT.has(name);
}

/** 旧工具名静默别名(不进 defs/快照):只兜升级瞬间仍引用旧名的存量会话上下文。
 *  住这里(而非 registry.ts)的理由与 SUB_AGENT_DENY_TOOLS 同:共享策略层要先归一再判闸,
 *  放在门面层会让 toolRegistry → registry 成环。 */
export const TOOL_NAME_ALIASES: Record<string, string> = {
  muse_watch: 'manage_automation',
  // 10-20 HTML 卡改名(sketch → intelligent_ui_html):旧会话历史、用户配置里的工具名单、照着历史叫旧名的模型都还说 sketch。
  // 线上协议(上屏事件、落库)仍叫 sketch,agentLoop 入口换回旧名(sketch.ts htmlCardToWire)。
  sketch: 'intelligent_ui_html',
};

/** 工具名归一:旧别名 → 正典名;非别名原样返回。
 *  必须 Object.hasOwn:模型硬调一个叫 `constructor` / `toString` / `__proto__` 的工具名时,
 *  普通对象的 `[name]` 会沿原型链取到函数/对象,下游 `name.startsWith` 直接 TypeError 掀翻整轮(Codex 09-15)。 */
export function canonicalToolName(name: string): string {
  return Object.hasOwn(TOOL_NAME_ALIASES, name) ? TOOL_NAME_ALIASES[name] : name;
}

/** 一个工具的全部拼写:正典名 + 指向它的旧别名。审批规则匹配用 —— 用户既可能按新名写规则
 *  (`deny: ["manage_automation"]`),也可能沿用旧名(`deny: ["muse_watch"]` / `muse_*`),两种都得挡得住。 */
export function toolNameSpellings(name: string): string[] {
  const canonical = canonicalToolName(name);
  return [canonical, ...Object.keys(TOOL_NAME_ALIASES).filter((k) => TOOL_NAME_ALIASES[k] === canonical)];
}

/**
 * 子代理(delegate;ctx.subAgentDepth ≥ 1)的管理面**缺省硬闸**。它们改的是 agent 定义 / 技能 /
 * 自动化规则 / 日程 / harness,即「下一次 run 长什么样」,越权后果跨 run 存续;而子代理的任务正文
 * 本身就是模型生成的文本(delegate 的 task/instructions),不该默认成为改配置的入口。
 *
 * **缺省仍是拒**;唯一的开口是「委派时由父代理逐次授予」:depth 0 的主 agent 在 delegate 的
 * `grantTools` 里点名某个管理工具,该名字经 SubAgentParams.grantTools → ctx.subAgentGrants 下来,
 * 本闸对它放行(见下方 isSubAgentDenied)。
 *
 * ⚠️ 不变量:**被授权的子代理永远不会比父代理更强**。两条一起保证:
 *   ① delegate 执行时按 resolveTools(父 profile, 父 ctx) 核验 —— 父自己此刻解析不出来的名字授不了;
 *   ② 授予只抬起**这一道**闸。宿主沙箱策略(hostSandboxPolicy)、toolsMode/toolsList、planMode、
 *      preset 正向面、工具自身 isEnabledFor、以及审批闸门(gateToolCall)一概照旧 ——
 *      被授权 ≠ 免审批,host 模式该弹的窗一个不少。
 *
 * 单源住这里(而不是 subAgent.ts):resolveTools(共享可见性层)与 executeTool(共享执行层)
 * 都要用它,放在 services 层会成环(toolRegistry → subAgent → registry → toolRegistry)。
 * `muse_watch` 这条旧别名留在集合里属 belt-and-braces:isSubAgentDenied 现在**先归一再判**,
 * 理论上它已是死条目 —— 但名单被当作纯名字集合直接 `.has()` 的调用点(测试、未来的新调用点)
 * 仍靠它兜住旧拼写,删掉只省不了什么,风险却是静默放行。
 *
 * ⚠️ 本硬闸**优先于** Muse / 自动化 run 的 deferBypass:父 run 是系统驱动的不等于它派出去的
 * 子代理也该有改配置的权限(此前 deferBypass 会把整族管理工具直接放进子代理首轮工具面)。
 */
export const SUB_AGENT_DENY_TOOLS: ReadonlySet<string> = new Set<string>([
  'manage_human',
  'manage_agent', 'manage_skill', 'manage_automation', 'manage_schedule', 'manage_harness',
  'muse_watch',
]);

/** 父代理可在 delegate.grantTools 里授予的管理工具(正典名,不含别名):delegate 的 enum 与入参校验单源。 */
export const SUB_AGENT_GRANTABLE_TOOLS: readonly string[] = [
  'manage_agent', 'manage_skill', 'manage_automation', 'manage_schedule', 'manage_harness',
];

/** 写入目标取自 **ALS 当前身份**(currentDisplayAgentSlug() || currentAgentSlug())而非入参的工具:
 *  同一份参数换个身份执行就写到**别人**的文件夹去。manage_harness → agents/<slug>/HARNESS.md;
 *  manage_skill(scope='agent')→ agents/<slug>/skills;manage_agent → 「不许改自己」那道自我判定。
 *
 *  用处:延后执行(pendingApprovals)时执行身份是**重建**的,与当时的 ALS 未必一致 ——
 *  子代理发起、用户事后批准的那一笔会落到父代理身上(2026-09-15 抓到的目标漂移)。
 *  参数里带显式目标的工具(manage_automation / manage_schedule / write_file …)不在此列,重放无歧义。 */
export const AGENT_SCOPED_TOOLS: ReadonlySet<string> = new Set<string>([
  'home_dashboard',
  'manage_human',
  'manage_harness', 'manage_skill', 'manage_agent',
]);

/** 本 ctx 下该工具是否命中子代理硬闸(深度 0 的主 loop 不受影响)。
 *  **先归一后判**:调用点传原始名(subAgent 审批前那道按 call.function.name 判)也拦得住旧别名;
 *  授予同样按正典名比对 —— 授了 manage_automation,子代理写 muse_watch 也一样放行。 */
export function isSubAgentDenied(ctx: Pick<ToolContext, 'subAgentDepth' | 'subAgentGrants'>, name: string): boolean {
  if ((ctx.subAgentDepth || 0) < 1) return false;
  const canonical = canonicalToolName(name);
  return SUB_AGENT_DENY_TOOLS.has(canonical) && !ctx.subAgentGrants?.has(canonical);
}

/** 客户端能力工具只给**发起端自己**的 run,按能力的命名空间认端:缺省 = 手机端(phone.* 与插件挂的别的命名空间,
 *  远程驱动阶段再放宽);列在 CLIENT_FOR_NS 里的另认 —— plugin.*(插件沙箱,契约 tangu-agent/docs/plugin-sandbox.md)= 桌面端,
 *  board.*(白板)= 桌面与手机。
 *  按命名空间而不是放宽成「手机或桌面」:桌面端带着 phone.* 能力来的 run 照旧一个 phone_* 都看不到。 */
const MOBILE_CLIENT_RE = /^mobile\//;
// board.*(白板 board_edit / board_look,契约 contracts/board.ts)= 跑 Forsion-Xuan 的渲染端:桌面与手机(web 暂不认:它连的是云端 worker,
// 写白板第一期只在本机 vault 上做)。
const CLIENT_FOR_NS: Readonly<Record<string, RegExp>> = { plugin: /^desktop\//, board: /^(desktop|mobile)\// };

/**
 * 客户端能力工具(ToolDef.clientCapability)的中央闸,default-deny。四条同时满足才可见:
 *   ① ctx.client 是这个命名空间认的那一端(缺省手机端,CLIENT_FOR_NS 另列;Muse / 自动化是 muse/*、automation/*,哪个都不认;团队 / 讨论成员继承 client tag 但不继承能力);
 *   ② 本 run 声明了该能力(routes/runs normalizeClientCapabilities → input.clientCapabilities);
 *   ③ 非子代理 / 计划模式 / 通道会话 / 讨论成员(与 uiSurfaceEnabledFor 同一组排除,理由同:没有人在那台手机前);
 *   ④ 工具名以 `<ns>_` 开头(phone.intents → phone_*):插件拿一个叫 write_file 的工具挂能力混不进来。
 * 住 add() 里:defs / 目录 / load_tools 可解锁集 / executeTool 按名解析四处同源,一处拒 = 四处都没有。
 * ⚠️ 与部署级白名单(profile.toolLoadout.builtins ← TANGU_TOOL_BUILTINS / app_profiles.tool_builtins)是**与**关系:
 *    白名单不是 'all' 时,phone_* 必须逐个列进去(插件工具在 add() 里同样按 isBuiltin=true 受它约束)。prod 为 'all'。
 */
export function clientCapabilityAllowed(
  t: Pick<ToolDef, 'name' | 'clientCapability'>,
  ctx: Pick<ToolContext, 'client' | 'clientCapabilities' | 'subAgentDepth' | 'planMode' | 'channelSession' | 'inDiscussion'>,
): boolean {
  if (t.clientCapability === undefined) return true;
  const cap = t.clientCapability;
  const ns = typeof cap === 'string' ? cap.split('.')[0] : '';
  const clientRe = Object.prototype.hasOwnProperty.call(CLIENT_FOR_NS, ns) ? CLIENT_FOR_NS[ns] : MOBILE_CLIENT_RE;
  return (
    clientRe.test(ctx.client || '')
    && Array.isArray(ctx.clientCapabilities) && ctx.clientCapabilities.includes(cap)
    && !((ctx.subAgentDepth ?? 0) >= 1)
    && !ctx.planMode
    && !ctx.channelSession
    && !ctx.inDiscussion
    && !!ns && t.name.startsWith(`${ns}_`)
  );
}

/**
 * 把 run 级的 ctx.requestClientAction 收窄到**正在执行的这一个工具**(registry.executeTool 按次调用)。
 * run 级闭包只按「本 run 声明过哪些能力」判 ns;不收窄的话,同一 run 里任何工具(没声明 clientCapability 的
 * 插件工具)都能直调 requestClientAction({ns:'phone',…}),绕过上面的中央闸。收窄后:
 *   - 工具没声明 clientCapability → requestClientAction 为 undefined(同「本 run 没能力」,工具照常优雅降级);
 *   - 声明了 → 只准发自己能力的 ns('phone.intents' → 'phone'),别的 ns 立即 undeclared,不发任何事件。
 * ⚠️ 返回新对象、绝不改入参:withTimeoutSignal 不设超时时 scopedCtx 就是 run 级 ctx 本身。
 */
export function bindClientActionToTool(ctx: ToolContext, t: Pick<ToolDef, 'clientCapability'>): ToolContext {
  const base = ctx.requestClientAction;
  if (!base) return ctx;
  const cap = t.clientCapability;
  const ns = typeof cap === 'string' ? cap.split('.')[0] : '';
  if (!ns) return { ...ctx, requestClientAction: undefined };
  return {
    ...ctx,
    requestClientAction: (req, opts) => {
      const want = String(req?.ns ?? '');
      if (want === ns) return base(req, opts);
      return Promise.resolve({
        ok: false, code: 'undeclared',
        error: `This tool only declared the "${ns}" client capability, so it cannot send "${want.slice(0, 24)}" actions. Nothing was sent.`,
      });
    },
  };
}

/** 可见性归引擎逻辑的「门禁工具」:不进 agent 编辑 UI 的工具黑白名单,也不受 tools_mode/tools_list 约束。
 *  客户端能力工具算门禁工具:否则 phone_* 会出现在桌面端的勾选目录里,allow 名单还会在手机上把它们静默砍掉。 */
const isGatedTool = (t: ToolDef): boolean => !!t.isEnabledFor || t.clientCapability !== undefined;

// ── 全局(内置)provider 注册表。注册顺序即工具喂给 LLM 的顺序——不可随意调换。──
const providers: ToolProvider[] = [];
const providerIndex = new Map<string, number>();

/** Validate every read, so dynamic plugin tools and repaired definitions take effect immediately.
 *  拓展的 provider(host 打了 addon 标、在注册表里)只交出名字没人占的那几件:登记面、审批声明、自动化、审批卡文案……
 *  所有按名字找工具的读者都经这里,所以撞名的那件在哪儿都不存在,而不是只在 resolveTools 里看不见。 */
function providerTools(p: ToolProvider): ToolDef[] {
  if (!p.addon) return addonPlanScope?.raw.get(p) ?? rawProviderTools(p);
  if (providers[providerIndex.get(p.id) ?? -1] !== p) return []; // 撤掉 / 换掉了的拓展句柄(有人留着旧的 listToolProviders 结果):一件不交
  const plan = addonPlanScope ?? computeAddonToolPlan();
  const kept = plan.kept.get(p.id);
  return kept ? (plan.raw.get(p) ?? []).filter((t) => kept.has(t.name)) : [];
}

interface AddonToolPlan {
  /** 本次读取里每个全局 provider 的那一次枚举:碰撞判定和交出去的工具出自同一份(动态清单在一次读取里不会前后不一)。 */
  raw: Map<ToolProvider, ToolDef[]>;
  kept: Map<string, Set<string>>;
  skipped: Map<string, Array<{ name: string; conflictsWith: AddonToolConflict }>>;
}
/** 正在进行的一次顶层读取(resolveTools / declared* / 目录 / 回报)共用的计划;读完即清,不跨读取缓存。 */
let addonPlanScope: AddonToolPlan | null = null;

/** 一次顶层读取内共用一份拓展工具计划。没有拓展 provider 时什么都不做:与没有这套机制时逐字节相同。 */
function withAddonPlan<T>(fn: () => T): T {
  if (addonPlanScope || !providers.some((p) => p.addon)) return fn();
  addonPlanScope = computeAddonToolPlan();
  try {
    return fn();
  } finally {
    addonPlanScope = null;
  }
}

/**
 * 拓展工具的去留,每次读取现算(工具清单可以是动态的)。规则:
 *   ① 核心 provider 与普通插件 provider 的工具名全算「已占」,旧工具别名(TOOL_NAME_ALIASES)也算;
 *   ② 拓展的工具名以 mcp__ 开头的不收(会挡住同名的 MCP 工具,见 visibleMcpTools 的 taken);
 *   ③ 拓展之间按拓展包目录名排、同包按 provider id 排,先到先得。
 * 不看谁先注册:普通插件后装、后升级带来同名工具,下一次读就轮到拓展那件让出来。
 * 会话自带的工具(ctx.customTools、profile.toolLoadout.providers)不在这张全局表里,由 resolveTools 按本次上下文再让一次。
 */
function computeAddonToolPlan(): AddonToolPlan {
  const plan: AddonToolPlan = { raw: new Map(), kept: new Map(), skipped: new Map() };
  const taken = new Map<string, AddonToolConflict>();
  for (const alias of Object.keys(TOOL_NAME_ALIASES)) taken.set(alias, { kind: 'reserved' });
  for (const p of providers) {
    const raw = rawProviderTools(p);
    plan.raw.set(p, raw);
    if (p.addon) continue;
    for (const t of raw) {
      const prev = taken.get(t.name);
      if (!prev || prev.kind === 'reserved') taken.set(t.name, p.origin === 'plugin' ? { kind: 'plugin', ...(p.ownerPlugin ? { plugin: p.ownerPlugin } : {}) } : { kind: 'core' });
    }
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const addons = providers.filter((p) => p.addon).sort((a, b) => cmp(a.addon!.package, b.addon!.package) || cmp(a.id, b.id));
  for (const p of addons) {
    const kept = new Set<string>();
    const skipped: Array<{ name: string; conflictsWith: AddonToolConflict }> = [];
    for (const name of new Set((plan.raw.get(p) ?? []).map((t) => t.name))) {
      const c: AddonToolConflict | undefined = name.startsWith('mcp__') ? { kind: 'reserved' } : taken.get(name);
      if (c) skipped.push({ name, conflictsWith: c });
      else kept.add(name);
    }
    for (const name of kept) taken.set(name, { kind: 'addon', package: p.addon!.package });
    plan.kept.set(p.id, kept);
    plan.skipped.set(p.id, skipped);
  }
  return plan;
}

/** 回报用:每个拓展 provider 登记上的工具名与因撞名没登记的。没有拓展 provider → []。 */
export function addonToolReport(): Array<{ providerId: string; ownerPlugin?: string; addon: ToolAddonAttribution; tools: string[]; skipped: Array<{ name: string; conflictsWith: AddonToolConflict }> }> {
  if (!providers.some((p) => p.addon)) return [];
  const plan = addonPlanScope ?? computeAddonToolPlan();
  return providers.filter((p) => p.addon).map((p) => ({
    providerId: p.id, ...(p.ownerPlugin ? { ownerPlugin: p.ownerPlugin } : {}), addon: p.addon!,
    tools: [...(plan.kept.get(p.id) ?? [])], skipped: plan.skipped.get(p.id) ?? [],
  }));
}

function rawProviderTools(p: ToolProvider): ToolDef[] {
  const source = `${p.origin || 'provider'}:${p.id}`;
  let raw: ReturnType<ToolProvider['tools']>;
  try {
    raw = p.tools();
  } catch (error) {
    const failure = error as { name?: string; code?: string } | null;
    if (p.origin !== 'plugin' || failure?.name === 'AbortError' || failure?.code === 'ABORT_ERR') throw error;
    warnInvalidTool(source, '(provider)', 'plugin tool enumeration failed');
    return [];
  }
  if (!Array.isArray(raw)) {
    warnInvalidTool(source, '(provider)', 'tools() must return an array');
    return [];
  }
  return raw.filter((t, i) => {
    const name = typeof t?.name === 'string' && t.name.trim() ? t.name : `tools[${i}]`;
    const issue = !t || typeof t !== 'object' || Array.isArray(t) ? 'tool must be an object'
      : typeof t.name !== 'string' || !t.name.trim() ? 'registered name must be a non-empty string'
      : typeof t.execute !== 'function' ? 'execute must be a function'
      : toolDefinitionIssue(t.definition, t.name);
    if (!issue) return true;
    warnInvalidTool(source, name, issue);
    return false;
  });
}

/** 「不开子会话」拿掉的工具(ctx.noChildSessions)。 */
export const CHILD_SESSION_TOOLS = new Set(['start_session', 'delegate']);

/**
 * 计划模式白名单:只读探查 + 规划辅助。写文件/跑命令/沙箱执行/记忆写入一律不可见;
 * custom/MCP 工具(外部副作用不可知)由 agentLoop 在 planMode 下整体跳过。
 * delegate 11-23 起不在名单里(插件开发优化方案第四节:计划阶段自己开子代理并行查,是撞限流的起头);Muse 例外见 resolveTools。
 */
const PLAN_MODE_TOOLS = new Set([
  'get_datetime', 'calculator', 'web_search', 'web_fetch',
  'browser_search', 'browser_navigate', 'browser_snapshot', 'browser_screenshot', 'browser_tabs',
  'search_files', 'glob_files', 'list_files', 'read_file', 'list_dir', 'view_image', 'view_video',
  'read_log', 'use_skill', 'todo_write', 'todo_read', 'read_only_code', 'read_tool_output',
  'read_session', 'search_sessions', // 只读回看过去会话;规划「继续上次讨论」类任务离不开
  'session_status', // 只读:上下文占用 / 已花 token / 步数;规划长任务前估预算
  'forsion_account', // 只读:账号额度 / 积分 / 套餐(动作那件不进计划模式)
  'forsion_guide', // 只读:Forsion 自家产品速查(固定文字;topic whats_new 只 GET 固定的更新动态接口,和 web_fetch 同属只读取数)

  'list_processes', 'read_process_output',
  'ask_user', 'exit_plan_mode',
  'self_brainstorm', // 纯推理无副作用(分身无工具),计划阶段的方案压力测试正是其主场
  'load_tools', // 纯解锁无副作用;planMode 下 deferred 白名单工具(calculator 等)须经它可达

  'add_muse_todo', // Muse 唯一写权限,只读 planMode 下仍可用(可见性另由 ctx.muse 收口)
  'set_automation_suggestions', // 同上:只是放在自动化首页的草稿建议,不建规则(可见性另由 ctx.muse 收口)
  'set_chat_starters', // 同上:只是向用户提议新对话的开场句,不碰用户资产(可见性另由 ctx.muse + muse.chatStarters 收口)
  'read_activity', // 只读用户活动日志;Muse 周期跑 planMode 故必须白名单(可见性另由 ctx.muse/activityAccess 收口)
  'read_computer_history', // 只读电脑历史;可见性另由 computerHistoryGate 收口(开关 + 本机客户端 + 非通道/团队)
]);

/** 名单不可及的基建工具:砍掉 exit_plan_mode 会让 planMode 死锁,ask_user 断交互,
 *  load_tools 会让 deferred 工具永久不可达。 */
const LOADOUT_EXEMPT = new Set(['exit_plan_mode', 'ask_user', 'load_tools']);

/** 有门禁、但**仍受**每-agent 黑白名单约束且进 UI 目录的工具:读用户隐私数据的面,全局开关打开后
 *  用户要能对单个 agent(市场导入的第三方 agent)关掉它。allow 模式的 agent 不列即不可见(默认拒)。 */
// manage_harness(10-04 起常驻、不审批):它给自己写进系统提示的笔记,用户要能对单个 agent 关掉这条自进化通道。
// search_sessions / read_session(12-05):「设置 › 记忆」的开关给它们加了门禁,名单照旧要管得到、编辑页目录里照旧列着。
const LOADOUT_GATED = new Set(['read_computer_history', 'manage_human', 'manage_harness', 'search_sessions', 'read_session']);

/** 注册一个 provider。同 id 幂等覆盖(保持原位置,热加载安全)。 */
export function registerToolProvider(p: ToolProvider): void {
  const i = providerIndex.get(p.id);
  if (i !== undefined) {
    providers[i] = p;
  } else {
    providerIndex.set(p.id, providers.length);
    providers.push(p);
  }
}

/**
 * 反注册(插件停用 / 卸载 / 原地升级用)。**保留槽位**、换成空 provider:其余 provider 的相对顺序
 * (= 工具喂给 LLM 的顺序)一个字节都不动;同 id 再注册时复用原槽位 → 停用→启用回到原位,不跑到队尾。
 */
export function unregisterToolProvider(id: string): boolean {
  const i = providerIndex.get(id);
  if (i === undefined) return false;
  providers[i] = { id, tools: () => [], origin: providers[i].origin };
  return true;
}

/** 注册表里这个 provider id 的槽位来自哪里:null = 没有这个槽位;撤销后留下的空槽位保留原 origin。 */
export function toolProviderOrigin(id: string): ToolProvider['origin'] | null {
  const i = providerIndex.get(id);
  return i === undefined ? null : providers[i].origin;
}

export function listToolProviders(): ToolProvider[] {
  // Profile discovery and approval readers also consume this public directory at startup.
  return providers.map((p) => ({ ...p, tools: () => providerTools(p) }));
}

/**
 * 解析本次调用可见的工具集(Map 保持插入顺序)。过滤顺序(语义与原 visibleTools 一致):
 *   ① mode 域:host 模式隐藏 sandbox 工具(由 hostExec 的真实 FS 工具同名覆盖语义接管),
 *      非 host 隐藏 host 工具;
 *   ② profile.toolLoadout.builtins 白名单('all' 跳过;仅约束内置 provider);
 *   ③ 工具自身 isEnabledFor(profile, ctx)。
 * 同名后注册者覆盖(host 模式下 hostExec 的 read_file/write_file 覆盖云工作区版本——
 * 后者已被 ① 滤掉,故 host 工具按注册序追加在末尾,对齐原「HOST_TOOLS 末尾叠加」行为)。
 */
/** 插件工具的主人(遥测 v3 契约 §19:tool_call / tool_result 带 pluginId + pluginOfficial)。resolveTools 的 owners 参数按名字填。 */
export interface ToolPluginOwner { ownerPlugin?: string; official: boolean; registered: boolean; addon?: ToolAddonAttribution }

/** Outside the Agent's strict tool list. What the owner's workspace grant adds is explicit and newer than that list, so the list does not take it away. */
export function outsideStrictList(ctx: ToolContext, name: string): boolean {
  return !!ctx.toolsStrict && !ctx.toolsList?.includes(name) && !(standInOf(ctx)?.workspace && WORKSPACE_TOOLS.has(name));
}

function resolveToolsUnscoped(profile: AppProfile, ctx: ToolContext, origins?: Map<string, 'plugin' | 'core'>, owners?: Map<string, ToolPluginOwner>,
  sources?: Map<string, ToolProvider>): Map<string, ToolDef> {
  sources?.clear();
  origins?.clear();
  owners?.clear();
  const host = ctx.execMode === 'host';
  const sandboxCtx = { ...ctx, hostSandbox: ctx.hostSandbox ?? (ctx.execMode === 'sandbox' ? undefined : resolveHostSandboxPolicy()) };
  const sandboxRestricted = isHostSandboxRestricted(sandboxCtx);
  // 工具自己的 isEnabledFor 拿不到 run 级 requestClientAction:可见性判定用不着它,而插件在这里存下闭包,
  // 之后就能绕过 executeTool 的按工具收窄(bindClientActionToTool)直调。
  const enabledForCtx: ToolContext = ctx.requestClientAction || ctx.reportComputerUseOutcome
    ? { ...ctx, requestClientAction: undefined, reportComputerUseOutcome: undefined } : ctx;
  let builtins = profile.toolLoadout.builtins;
  if (builtins !== 'all') builtins = builtins.map(canonicalToolName); // 代码里写死的白名单也可能还写着旧名(sketch)
  // 部署级白名单(TANGU_TOOL_BUILTINS 等)含 deferred 工具却漏列 load_tools → 自动补上:
  // 否则目录还在、唯一解锁入口没了,deferred 工具永久不可达(还可能被同名 custom 工具顶替)。
  if (builtins !== 'all' && !builtins.includes('load_tools')) {
    const wl = new Set(builtins);
    const hasDeferred = providers.some((p) => providerTools(p).some((t) => isDeferredIn(ctx, t.name, t.deferred) && wl.has(t.name)));
    if (hasDeferred) builtins = [...builtins, 'load_tools'];
  }
  const out = new Map<string, ToolDef>();
  const external = new Set<string>(); // out 里现在这件来自插件或 app(同名后来的会盖掉前面的)
  const standIn = standInOf(ctx);
  // 拓展也让给本次会话自带的工具(自定义工具、profile 自带的 provider):它们不在全局计划里,按本次上下文再让一次。
  // 只在有拓展 provider 时才算(addonPlanScope 只在那时存在)。
  const sessionOwned = addonPlanScope
    ? new Set<string>([...(ctx.customTools?.keys() ?? []), ...(profile.toolLoadout.providers ?? []).flatMap((p) => providerTools(p).map((t) => t.name))])
    : undefined;
  const add = (t: ToolDef, isBuiltin: boolean, provider: ToolProvider): void => {
    const fromPlugin = provider.origin === 'plugin';
    const official = isBuiltin && fromPlugin && provider.official === true;
    const ownerPlugin = provider.ownerPlugin;
    // 多账号模式(tools/multiAccountTools.ts):工具名白名单,缺省拒绝 —— 放在一切闸之前,defs / 目录 / load_tools / 执行四处同时生效。
    if (!multiAccountToolAllowed(t.name, t.mode)) return;
    // 分身闸(11-09)和子代理硬闸一样放在**最前**:内置只给白名单,插件只给注册这个通道的那个插件的,一处拒 = 四处都没有。
    if (standIn && standInToolDenied(standIn, t.name, { isBuiltin, fromPlugin, ownerPlugin })) return;
    // 子代理硬闸放在**最前**:defs / 目录 / load_tools 的可解锁集 / executeTool 的按名解析
    // 全经本函数,一处拒=四处都没有。放在 deferBypass 之前(Muse/自动化的子代理也一样拒)。
    if (isSubAgentDenied(ctx, t.name)) return;
    if (ctx.coreToolsOnly && (!isBuiltin || fromPlugin)) return;
    if (outsideStrictList(ctx, t.name)) return;
    // 远程污点 run 缺省不装 Computer Use(设备能力方案 §4.7 / §6.4-5):驱动它的人不在这台电脑前,而 CU 的观察类动作
    // (看屏幕、读任意窗口的文字)在 auto-edit 上限下不过审批。按 runId 现取 —— 起跑后被远端 steer 染上的 run,
    // 执行侧按名解析也经这里(registry.executeTool),工具随即变成未知工具。
    if (isComputerUseTool(t) && effectiveRemote(ctx)) return;
    // 主模型看不到图:整组不给(ctx.computerUseUnavailable 的注释)。没有截图它只能照文字猜坐标去点。
    if (isComputerUseTool(t) && ctx.computerUseUnavailable) return;
    if (!clientCapabilityAllowed(t, ctx)) return;
    if (sandboxRestricted && (!isBuiltin || fromPlugin || !isHostSandboxToolAllowed(t.name, sandboxCtx))) return;
    const m = t.mode || 'both';
    if (host && m === 'sandbox') return;
    if (!host && m === 'host') return;
    // 计划模式:只读集中过滤。Muse 例外:remember 只写它自己记忆域(agents/muse/MEMORY.md)的自我校准
    // 洞察,不触达用户资产——「对用户的唯一写」仍是 add_muse_todo;普通 plan mode 行为零变化。
    // Muse 另外留着 delegate:它的周期跑在计划模式里,系统提示让它把要更强模型的活 delegate 给 escalateTo(services/muse.ts)。
    if (ctx.planMode && !PLAN_MODE_TOOLS.has(t.name) && !((ctx as any).muse && (t.name === 'remember' || t.name === 'delegate'))) return;
    // 会话设置「不开子会话」(11-23):开子会话的两条路都拿掉 —— 只写在提示词里模型守不住(第二轮 dogfood 明令禁止仍开了一个)。
    if (ctx.noChildSessions && CHILD_SESSION_TOOLS.has(t.name)) return;
    // 插件模式的工具面(只能收窄):宿主工具只认核心 provider 上点名的,插件工具只认这个插件自己登记、点名的。
    // 按来源认,不按名字:别的插件 / app 工具同名顶替、带能力的工具、MCP、自定义工具一律不进。
    if (ctx.modeFace) {
      const mf = ctx.modeFace;
      const hostOk = isBuiltin && !fromPlugin && mf.host.has(t.name);
      const ownOk = isBuiltin && fromPlugin && !provider.addon && ownerPlugin === mf.plugin && mf.own.has(t.name);
      if (!hostOk && !ownOk) return;
    }
    // preset 硬闸(PRESET_TABLE.toolFace;chat 用):planMode 之后、isEnabledFor 之前——工具根本不进 out map,
    // defs / 目录 / load_tools 三处同时看不见。work/coding 的集合为空 → 零行为变化(旧快照逐字节不动)。
    // ① host 族按 t.mode 整族拒,不靠名单:host 侧同名的 read_file/write_file 打的是用户真实磁盘(D45);
    // ② 正向面:不在常驻 ∪ 按需集合里的一律拒(默认拒,明天新加的工具不会自动漏进 chat);且只认核心 provider——
    //    插件 provider(origin:'plugin')与 app 工具(isBuiltin=false)同名顶替也进不来;
    // ③ host execMode 下再拒按 cwd 爬真实磁盘的只读 both 工具(D11 纵深防御)。
    // 例外:带 clientCapability 的工具按「能力」放行、不看来源(内置与插件等价)—— 它们已过上面的中央闸,
    // 而 chat 恰是手机端的常用形态;内置 phone_* 另在 CHAT_PRESET_DEFERRED 里(按需装载)。
    const face = presetOf(ctx.preset).toolFace;
    if (face.rejectHostMode && m === 'host') return;
    // 点名给官方插件的名字先核来源,放在 clientCapability 的按能力放行之前:第三方插件给同名工具挂个能力也混不进来(Codex 10-27 #3)。
    if (face.face.size && face.officialPlugin.has(t.name) && !(isBuiltin && fromPlugin && official)) return;
    // 官方插件(签名捆绑包,plugins/official.ts)只放 toolFace.officialPlugin 点名的那几件;第三方插件同名照旧拒。
    if (face.face.size && t.clientCapability === undefined
      && (!isBuiltin || !face.face.has(t.name) || (fromPlugin && !(official && face.officialPlugin.has(t.name))))) return;
    if (host && face.hostDiskHidden.has(t.name)) return;
    if (isBuiltin && builtins !== 'all' && !builtins.includes(t.name)) return;
    // 每-agent 内置工具黑白名单(config.toml tools_mode/tools_list):只约束**无门禁**的内置工具(外加 LOADOUT_GATED)——
    // 门禁工具(isEnabledFor)可见性归引擎逻辑且不在 UI 目录里(allow 模式不误伤 Muse/inbox 系);
    // 基建工具豁免;MCP/app 工具(isBuiltin=false)不受约束。范围与 listLoadoutTools() 严格一致。
    if (isBuiltin && (!isGatedTool(t) || LOADOUT_GATED.has(t.name)) && !LOADOUT_EXEMPT.has(t.name)
      && (ctx.toolsMode === 'allow' || ctx.toolsMode === 'deny')) {
      const listed = !!ctx.toolsList?.includes(t.name);
      if (ctx.toolsMode === 'deny' ? listed : !listed) return;
    }
    if (t.isEnabledFor && !t.isEnabledFor(profile, enabledForCtx)) return;
    if (!fromPlugin && t.deferHintFor) t = { ...t, deferHint: t.deferHintFor(enabledForCtx) };
    // Make the online note descriptions visible to the deferred catalog and tool bridge as well as the main loop.
    if (ctx.amadeusVault?.kind === 'online' && t.name.startsWith('amadeus_') && t.definitionFor && !fromPlugin) {
      t = { ...t, definition: t.definitionFor(enabledForCtx), definitionFor: undefined };
    }
    out.set(t.name, t);
    if (fromPlugin || !isBuiltin) external.add(t.name); else external.delete(t.name);
    sources?.set(t.name, provider);
    origins?.set(t.name, fromPlugin ? 'plugin' : 'core');
    if (owners) { if (fromPlugin) owners.set(t.name, { ownerPlugin, official, registered: isBuiltin, ...(isBuiltin && provider.addon ? { addon: provider.addon } : {}) }); else owners.delete(t.name); }
  };
  for (const p of providers) for (const t of providerTools(p)) if (!(p.addon && sessionOwned?.has(t.name))) add(t, true, p);
  for (const p of profile.toolLoadout.providers ?? []) for (const t of providerTools(p)) add(t, false, p);
  if (directChatDelegates(ctx, out)) {
    for (const [name, t] of out) {
      if (keepInDirectChat(t, external.has(name))) {
        // 留下的工具里,说明随工具面变的(start_session)要知道 delegate 这些不在了
        const describe = external.has(name) ? undefined : t.definitionFor;
        if (describe) out.set(name, { ...t, definitionFor: (c) => describe({ ...c, directChatNarrowed: true }) });
        continue;
      }
      out.delete(name);
      sources?.delete(name); origins?.delete(name); owners?.delete(name);
    }
  }
  return out;
}

/** 私聊主对话留不留这件工具。内置的只认 DIRECT_CHAT_FACE(缺省拒)。插件 / app 的缺省留(查日历、发消息这类是一步操作),
 *  不留的:自带「跑命令」审批档的、操作电脑的(act_ui 等由 Computer Use 插件提供)、操作浏览器的,以及顶着一件不留的内置工具名字的。
 *  MCP 与自定义工具不经这里(ctx.mcpTools / ctx.customTools),照旧全留:它们没有「跑命令」这一档可认(mcpDeclaredApproval 只给 'always')。 */
function keepInDirectChat(t: ToolDef, external: boolean): boolean {
  if (DIRECT_CHAT_FACE.has(t.name)) return true;
  return external && declaredApproval(t.name) !== 'command' && t.capabilities?.approval !== 'command'
    && !isComputerUseTool(t) && t.capabilities?.sideEffect !== 'browser'
    && !providers.some((p) => p.origin !== 'plugin' && providerTools(p).some((x) => x.name === t.name));
}

/** 上面那种情况回给模型的话:不只说没有,指到能做的那条路(按名硬调与 load_tools 共用)。 */
export const DIRECT_CHAT_WITHHELD_NOTE =
  'You talk with the user in this chat and background tasks do the work. A background task has this tool: start one with start_session and put everything it needs in the brief, '
  + 'or use send_to_session if the work belongs to a task you already started. Do not write the result out in the chat instead.';

export const directChatRefusal = (name: string): string => `Not run: "${name}" is not one of your tools in this direct chat. ${DIRECT_CHAT_WITHHELD_NOTE}`;

/** `name` 是不是因为「私聊主对话只聊天和派活」而不在工具面里(去掉私聊标记再解析一次才看得见)。 */
export function withheldFromDirectChat(profile: AppProfile, ctx: ToolContext, name: string): boolean {
  if (!ctx.directChat || ctx.directChatInline) return false;
  const now = resolveTools(profile, ctx);
  return directChatDelegates(ctx, now) && !now.has(name) && resolveTools(profile, { ...ctx, directChat: undefined }).has(name);
}

/** 私聊主对话这一轮是不是「只聊天和派活」:私聊、不是要当场做完的那几种轮次、而且这一轮真的派得了任务。
 *  派不了(会话设了「不开子会话」、部署没有 hostExec 等)时工具面不动 —— 否则活没人做。
 *  提示词侧(agentLoop)用同一个函数,免得工具收了、话没改。 */
export function directChatDelegates(ctx: Pick<ToolContext, 'directChat' | 'directChatInline'>, tools: ReadonlyMap<string, unknown>): boolean {
  return !!ctx.directChat && !ctx.directChatInline && tools.has('start_session');
}
export function resolveTools(...args: Parameters<typeof resolveToolsUnscoped>): ReturnType<typeof resolveToolsUnscoped> {
  return withAddonPlan(() => resolveToolsUnscoped(...args));
}

/** 工具目录(agent 编辑 UI「工具黑白名单」的可勾选项)=名单能约束的范围:无门禁(外加 LOADOUT_GATED)、非豁免的内置工具。
 *  同名双版本(host/sandbox)按名字去重。description 取首行截断,供 UI 悬浮提示。 */
function listLoadoutToolsUnscoped(): { name: string; description: string }[] {
  const seen = new Map<string, string>();
  for (const p of providers) {
    for (const t of providerTools(p)) {
      if ((isGatedTool(t) && !LOADOUT_GATED.has(t.name)) || LOADOUT_EXEMPT.has(t.name)) continue;
      const d = t.definition?.function?.description || '';
      seen.set(t.name, d.split('\n')[0].slice(0, 160));
    }
  }
  return [...seen.entries()].map(([name, description]) => ({ name, description }));
}
export function listLoadoutTools(...args: Parameters<typeof listLoadoutToolsUnscoped>): ReturnType<typeof listLoadoutToolsUnscoped> {
  return withAddonPlan(() => listLoadoutToolsUnscoped(...args));
}

/**
 * 工具自声明的审批档（capabilities.approval）。approvals.toolNeedsApproval 据此把插件工具并入
 * 「跑命令」档——核心不硬编码插件工具名，插件在 capabilities 里声明 `approval:'command'` 即可。
 * 与 resolveTools 同序遍历全局 provider，同名后注册者覆盖（取最后一个匹配）。
 * gateToolCall 每次调用都读一次(判 'always':那一档不看档位也不看执行形态),并传本 run 的 profile ——
 * 应用自带工具(profile.toolLoadout.providers)执行侧找得到,声明不一起看的话它的 'always' 等于没写(Codex 10-10 #1)。
 */
const APPROVAL_RANK = { edit: 1, command: 2, always: 3 } as const;
type DeclaredApproval = keyof typeof APPROVAL_RANK;
const stricter = (a: DeclaredApproval | undefined, b: DeclaredApproval | undefined): DeclaredApproval | undefined =>
  !a ? b : !b ? a : APPROVAL_RANK[b] > APPROVAL_RANK[a] ? b : a;

function declaredApprovalUnscoped(name: string, profile?: Pick<AppProfile, 'toolLoadout'>): DeclaredApproval | undefined {
  // 同名工具(全局 provider 与会话 profile 的 toolLoadout 各有一个)取最严的那档:执行时解析到的可能是另一个,
  // 后注册的宽松声明('edit')不能把别处的 'command' / 'always' 压下去(Codex 11-26)。未知值不认(旧插件写错的照旧当不写)。
  let found: DeclaredApproval | undefined;
  for (const p of [...providers, ...(profile?.toolLoadout?.providers ?? [])]) {
    for (const t of providerTools(p)) {
      const a = t.capabilities?.approval;
      if (t.name === name && a && Object.hasOwn(APPROVAL_RANK, a)) found = stricter(found, a);
    }
  }
  // 远端 MCP 工具不在 provider 里:连接器目录的 alwaysAsk 经 manager 注册的回调查(mcp/connectors.ts)
  return stricter(found, mcpDeclaredApproval(name));
}
export function declaredApproval(...args: Parameters<typeof declaredApprovalUnscoped>): ReturnType<typeof declaredApprovalUnscoped> {
  return withAddonPlan(() => declaredApprovalUnscoped(...args));
}

/**
 * 工具自声明的「落库占位」(capabilities.persistPlaceholder)。与 declaredApproval 同款遍历语义。
 * 刻意不经 resolveTools / isEnabledFor:read_computer_history 的门禁读 state.json,用户恰在工具执行完之后关掉功能时,
 * 按 ctx 解析会解析不到它 → 丢了占位、全文落库 —— 正是「关闭后不留副本」要堵的那一刻。
 */
function declaredPersistPlaceholderUnscoped(name: string): string | undefined {
  let found: string | undefined;
  for (const p of providers) {
    for (const t of providerTools(p)) {
      if (t.name === name && typeof t.capabilities?.persistPlaceholder === 'string') found = t.capabilities.persistPlaceholder;
    }
  }
  return found;
}
export function declaredPersistPlaceholder(...args: Parameters<typeof declaredPersistPlaceholderUnscoped>): ReturnType<typeof declaredPersistPlaceholderUnscoped> {
  return withAddonPlan(() => declaredPersistPlaceholderUnscoped(...args));
}

/**
 * 插件自己写的审批卡文案(capabilities.approvalPreview)。只认官方插件(provider.official,宿主打的标):
 * 同名工具只要有一份来自非官方 provider(第三方插件、核心、app 工具)就不给 —— 卡上的字必须出自真正会执行的那份。
 * 与 declaredApproval 同款遍历(全局 provider + 各 profile 的 app provider:调用方传本次 run 的 ctx.profile 与部署基线),取最后一份。
 */
function declaredApprovalPreviewUnscoped(name: string, ...profiles: Array<Pick<AppProfile, 'toolLoadout'> | undefined>): ((args: any) => string) | undefined {
  let found: ((args: any) => string) | undefined;
  for (const p of [...providers, ...profiles.flatMap((pr) => pr?.toolLoadout?.providers ?? [])]) {
    for (const t of providerTools(p)) {
      if (t.name !== name) continue;
      if (p.origin !== 'plugin' || p.official !== true || !providers.includes(p)) return undefined;
      if (typeof t.capabilities?.approvalPreview === 'function') found = t.capabilities.approvalPreview;
    }
  }
  return found;
}
export function declaredApprovalPreview(...args: Parameters<typeof declaredApprovalPreviewUnscoped>): ReturnType<typeof declaredApprovalPreviewUnscoped> {
  return withAddonPlan(() => declaredApprovalPreviewUnscoped(...args));
}

/** 插件自己写的审批前自检(capabilities.preflight)。判定与 declaredApprovalPreview 逐行一致:只认官方插件,
 *  同名工具只要有一份来自非官方 provider 就不给。 */
function declaredPreflightUnscoped(name: string, ...profiles: Array<Pick<AppProfile, 'toolLoadout'> | undefined>): ((args: any) => string | null | undefined) | undefined {
  let found: ((args: any) => string | null | undefined) | undefined;
  for (const p of [...providers, ...profiles.flatMap((pr) => pr?.toolLoadout?.providers ?? [])]) {
    for (const t of providerTools(p)) {
      if (t.name !== name) continue;
      if (p.origin !== 'plugin' || p.official !== true || !providers.includes(p)) return undefined;
      if (typeof t.capabilities?.preflight === 'function') found = t.capabilities.preflight;
    }
  }
  return found;
}
export function declaredPreflight(...args: Parameters<typeof declaredPreflightUnscoped>): ReturnType<typeof declaredPreflightUnscoped> {
  return withAddonPlan(() => declaredPreflightUnscoped(...args));
}

/**
 * 审批前参数校验用:只取全由插件提供的同名工具的静态参数 schema。
 * 任一匹配的 provider 不是插件、定义随 ctx 变化、parameters 不是对象或没有匹配 → 跳过校验。
 */
function declaredToolSchemasUnscoped(name: string, ...profiles: Array<Pick<AppProfile, 'toolLoadout'> | undefined>): Array<Record<string, any>> | null {
  const out: Array<Record<string, any>> = [];
  for (const p of [...providers, ...profiles.flatMap((pr) => pr?.toolLoadout?.providers ?? [])]) {
    for (const t of providerTools(p)) {
      if (t.name !== name) continue;
      if (p.origin !== 'plugin') return null;
      const impl = t as Partial<ToolImpl>;
      if (typeof impl.definitionFor === 'function') return null;
      const params = (impl.definition as any)?.function?.parameters;
      if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
      out.push(params);
    }
  }
  return out.length ? out : null;
}
export function declaredToolSchemas(...args: Parameters<typeof declaredToolSchemasUnscoped>): ReturnType<typeof declaredToolSchemasUnscoped> {
  return withAddonPlan(() => declaredToolSchemasUnscoped(...args));
}

/** 工具自声明的自动化可用性(capabilities.automationSafe)。与 declaredApproval 同款遍历语义。 */
function declaredAutomationSafeUnscoped(name: string): boolean {
  let found = false;
  for (const p of providers) {
    for (const t of providerTools(p)) {
      if (t.name === name && t.capabilities?.automationSafe !== undefined) found = !!t.capabilities.automationSafe;
    }
  }
  return found;
}
export function declaredAutomationSafe(...args: Parameters<typeof declaredAutomationSafeUnscoped>): ReturnType<typeof declaredAutomationSafeUnscoped> {
  return withAddonPlan(() => declaredAutomationSafeUnscoped(...args));
}

/** `names` 里因「主模型看不到图」被收起的 Computer Use 工具(去掉标记再解析一次才看得见的那些)。 */
export function computerUseHiddenNames(profile: AppProfile, ctx: ToolContext, names: string[]): string[] {
  if (!ctx.computerUseUnavailable || !names.length) return [];
  const full = resolveTools(profile, { ...ctx, computerUseUnavailable: undefined });
  return names.filter((n) => { const t = full.get(n); return !!t && isComputerUseTool(t); });
}

/** Run-local routing hints. Only the winning built-in can advertise a built-in workflow.
 * A deferred schema may already be present via history or load_tools. Its catalog entry
 * stays stable, and the current request's schema always takes precedence. */
export function resolvePromptTools(profile: AppProfile, ctx: ToolContext) {
  const sources = new Map<string, ToolProvider>();
  const tools = resolveTools(profile, ctx, undefined, undefined, sources);
  const core = new Set([...sources].filter(([, p]) => p.origin !== 'plugin' && providers.includes(p)).map(([name]) => name));
  const toolPlugins = new Set(providers.flatMap(p => p.origin === 'plugin' && p.ownerPlugin ? [p.ownerPlugin] : []));
  const project = (bindings?: ReadonlyMap<string, { source: object }>, catalog?: ReadonlySet<string>) => {
    const direct = (name: string) => bindings ? bindings.get(name)?.source === sources.get(name) && bindings.has(name)
      : !isDeferredIn(ctx, name, tools.get(name)?.deferred) || ctx.muse || ctx.automationOrigin || ctx.unlockedTools?.has(name);
    const canLoad = core.has('load_tools') && !!direct('load_tools');
    const available = new Set<string>();
    const plugins = new Set<string>();
    const pluginTools = new Set<string>();
    const deferred = new Set<string>();
    let computerUse = false;
    for (const [name, tool] of tools) {
      const provider = sources.get(name)!;
      if (name === 'use_skill' && ctx.enabledSkillIds?.length === 0) continue;
      if (!direct(name)) {
        if (!canLoad || !(catalog ? catalog.has(name) : isDeferredIn(ctx, name, tool.deferred))) continue;
        if (bindings && provider.origin === 'plugin' && !providers.includes(provider)) continue;
        deferred.add(name);
      }
      if (provider.origin === 'plugin') {
        plugins.add(provider.id);
        if (provider.ownerPlugin) pluginTools.add(provider.ownerPlugin);
      }
      if (isComputerUseTool(tool)) computerUse = true;
      if (core.has(name)) available.add(name);
    }
    return {
      plugins, computerUse, canLoad,
      pluginAvailable: (id: string) => !toolPlugins.has(id) || pluginTools.has(id),
      has: (name: string) => available.has(name),
      route: (name: string) => !available.has(name) ? 'unavailable' as const
        : deferred.has(name) ? 'deferred' as const : 'direct' as const,
    };
  };
  return { ...project(), tools, forStep: project };
}

export type PromptTools = ReturnType<ReturnType<typeof resolvePromptTools>['forStep']>;
