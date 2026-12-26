/**
 * 会话激活的 Normal Agent 人格解析(从 agentLoop.runLoop 抽出,以便对**云端 worker 路径**做单测)。
 *
 * 解析顺序:本地 FS(`getAgent`)→ 命中即用;未命中且有 `brain.agents`(云端 worker:本地 agents 目录为空)
 * → 从云端 tangu_agent_files 读 config.toml+SOUL.md 组装人格。把 def 里「会话未显式覆盖」的字段并入
 * agentConfig(就地修改,会话值优先),返回记忆/日志作用域 slug。无 agentSlug / 两路都未命中 / 出错 → 默认。
 */
import { DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { agentCapOf, agentEngineOf, builtinAgentDef, resolveActiveSlug, resolveMemorySlug, unreadableToolConfig, upgradeAriosoPersona, type NormalAgentDef } from '../agents/agentRegistry.js';
import { clampApprovalMode, type CapMode } from './remoteOrigin.js';

export interface AgentActivation {
  /** 人格 slug(start_discussion 分身、prompt section、Library 取用据此)。 */
  activeAgentSlug: string;
  /** 记忆/日志作用域 slug(shareDefaultMemory → DEFAULT,否则该 agent 自己)。 */
  memScopeSlug: string;
  /** 当前显示名 / 简介(用户随时可改;无激活 agent → undefined)。经 agentIdentitySection 进系统提示词。 */
  profile?: AgentProfile;
  /** 激活到的 Agent 定义里自己设的审批档(原值;'' / 缺席 = 没设)。通道 run 拿它收紧通道档(channels/runApproval.ts)。 */
  agentApprovalMode?: string;
  /** 读 Agent 定义时抛错了(区别于「没有这个 Agent」/「没设档」):不知道它设了什么档。通道 run 据此按只读收紧,不当成没设。 */
  agentReadFailed?: true;
  toolConfigUnknown?: true;
  /** 这个 Agent 由别的程序来跑(定义里的 engine,如 'dsh')。Tangu 自己的循环拿到它必须明确失败,不能用它的名字和人设替它答
   *  (见 agentLoop 激活之后那道闸)。正常情况下 dispatchRun 已经把这类 run 交给了外部引擎,走到这里的是团队成员、委派之类还没接的路。 */
  engine?: string;
}

export interface AgentProfile extends Pick<NormalAgentDef, 'name' | 'nameZh' | 'nameEn' | 'namePref'> { description: string }

/** 两个名字都有时写清用哪个:引擎拿不到桌面的界面语言,跟随界面时按对话语言选。 */
function identityName({ name, nameZh, nameEn, namePref }: AgentProfile): string {
  if (!nameZh || !nameEn || nameZh === nameEn) return name;
  if (namePref === 'zh') return `${nameZh}, in every language (you also answer to ${nameEn})`;
  if (namePref === 'en') return `${nameEn}, in every language (you also answer to ${nameZh})`;
  return `${nameZh} when the conversation is in Chinese, ${nameEn} in any other language (you answer to both)`;
}

/**
 * 身份段:名字 / 简介是用户随时可改的展示信息,人格正文里却常写死名字(内置 "You are Aria…"、引导建的
 * "You are <name>…")—— 不注入的话改名后模型仍自称旧名(09-18 用户实报)。排在人格之后,声明以此为准。
 * 只在改名 / 改简介时变,属稳定区(不破前缀缓存)。模型读的提示词一律英文。
 */
export function agentIdentitySection(profile: AgentProfile): string {
  return '## Identity\n' +
    `- Name: ${identityName(profile)}\n` +
    (profile.description ? `- Description (shown to the user): ${profile.description}\n` : '') +
    'The user can change these in the app at any time; they are current. Introduce yourself by this name, and if the instructions above call you by a different name, treat that name as outdated.';
}

export interface AgentsBrainLike {
  getAgent(userId: string, slug: string): Promise<NormalAgentDef | null>;
}

/**
 * 解析并就地并入人格字段。`localGet`=本地 FS 读(standalone/TUI/desktop),`agentsBrain`=云端兜底(worker)。
 * 依赖注入便于测试:云端 worker 用「localGet 恒 null + agentsBrain 命中」复现。
 */
export async function applyAgentActivation(
  agentConfig: any,
  userId: string,
  localGet: (slug: string) => Promise<NormalAgentDef | null>,
  agentsBrain?: AgentsBrainLike | null,
  /** approvalCap:远程污点 run(契约 C3)—— Agent 定义里的审批档填进来时钳到这一档(远端不带 approvalMode 就继承本机 full-auto Agent 的洞)。 */
  opts?: { approvalCap?: CapMode },
): Promise<AgentActivation> {
  let activeAgentSlug = DEFAULT_AGENT_SLUG;
  let memScopeSlug = DEFAULT_AGENT_SLUG;
  let profile: AgentProfile | undefined;
  let agentApprovalMode: string | undefined;
  let agentReadFailed = false;
  let toolConfigUnknown = false;
  if (!agentConfig || !agentConfig.agentSlug) return { activeAgentSlug, memScopeSlug };
  try {
    let def = await localGet(String(agentConfig.agentSlug)).catch((e) => { agentReadFailed = true; throw e; });
    // 云端运行水合:worker 的 ~/.tangu/agents 是空的 → 从云端读人格。软失败 → null,回落默认行为。
    if (!def && agentsBrain) {
      def = await agentsBrain.getAgent(userId, String(agentConfig.agentSlug)).catch(() => { toolConfigUnknown = true; return null; });
      // 内置预设兜底(与 cloudAgentStore 列表的虚拟条目同源):web Picker 选的预设不落库,
      // 云端 tangu_agent_files 里没有它 → 用内置定义注入人格。仅云端形态(有 agentsBrain)兜底,
      // 本地删过的 agent 保持今天的降级行为。
      if (!def) def = builtinAgentDef(String(agentConfig.agentSlug));
    }
    if (def) {
      if (def[unreadableToolConfig]) toolConfigUnknown = true;
      agentApprovalMode = def.approvalMode || undefined; // 先记下:后面任何一步抛了也不丢(通道收紧靠它)
      const engine = agentEngineOf(def);
      if (engine) return { activeAgentSlug: resolveActiveSlug(agentConfig.agentSlug), memScopeSlug: resolveMemorySlug(def), engine, ...(agentApprovalMode ? { agentApprovalMode } : {}) };
      // 云端 Brain 直接读存储,绕过 cloudAgentStore;原装人格升级必须与列表展示同源。
      def = upgradeAriosoPersona(def);
      activeAgentSlug = resolveActiveSlug(agentConfig.agentSlug);
      memScopeSlug = resolveMemorySlug(def);
      const name = String(def.name || '').trim();
      if (name) profile = { name, nameZh: def.nameZh, nameEn: def.nameEn, namePref: def.namePref, description: String(def.description || '').trim() };
      if (!agentConfig.systemPrompt && def.systemPrompt) agentConfig.systemPrompt = def.systemPrompt;
      if (!agentConfig.soul && def.soul) agentConfig.soul = def.soul;
      if (!agentConfig.libraryOrder && def.libraryOrder?.length) agentConfig.libraryOrder = def.libraryOrder;
      // Agent 级轮数下限:低于下限视为误设(一个写了 3 的 agent 每回合两次工具调用就被迫收尾,09-13 用户导出实证),
      // 忽略并回落默认,告警点名文件与值,让人能在设置里看见并改掉。会话级 /loop 不套下限(那是显式意图)。
      if (agentConfig.maxIterations == null) {
        const cap = agentCapOf(def); // 低于下限 → null + 告警(同一函数也服务 groupChat / automation)
        if (cap != null) agentConfig.maxIterations = cap;
      }
      if (!agentConfig.thinkingLevel && def.thinkingLevel) agentConfig.thinkingLevel = def.thinkingLevel;
      if (!agentConfig.approvalMode && def.approvalMode) {
        agentConfig.approvalMode = opts?.approvalCap ? clampApprovalMode(def.approvalMode, opts.approvalCap) : def.approvalMode;
      }
      if ((!agentConfig.enabledToolIds || !agentConfig.enabledToolIds.length) && def.tools.length) {
        agentConfig.enabledToolIds = def.tools;
      }
      const legacyEmptySkills = Array.isArray(agentConfig.enabledSkillIds) && !agentConfig.enabledSkillIds.length && agentConfig.skillsConfigured !== true;
      if ((agentConfig.enabledSkillIds == null || legacyEmptySkills) && def.enabledSkillIds) {
        agentConfig.enabledSkillIds = def.enabledSkillIds;
        agentConfig.skillsConfigured = true;
      }
      if (agentConfig.enabledMcpServers == null && def.enabledMcpServers) agentConfig.enabledMcpServers = def.enabledMcpServers;
      if (agentConfig.activityAccess == null && def.activityAccess) agentConfig.activityAccess = true;
      if (def.toolsStrict) {
        agentConfig.toolsStrict = true;
        agentConfig.toolsMode = 'allow';
        agentConfig.toolsList = def.toolsList || [];
      }
      if (agentConfig.toolsMode == null && def.toolsMode) {
        agentConfig.toolsMode = def.toolsMode;
        agentConfig.toolsList = def.toolsList || [];
      }
      // 压缩旋钮:会话级显式值优先,否则 Agent config.toml 的 [compaction] 表(run 级层,压过 config.json)。
      if (agentConfig.compaction == null && def.compaction) agentConfig.compaction = def.compaction;
    }
  } catch {
    toolConfigUnknown = true;
  }
  return { activeAgentSlug, memScopeSlug, profile, ...(agentApprovalMode ? { agentApprovalMode } : {}),
    ...(agentReadFailed ? { agentReadFailed: true as const } : {}), ...(toolConfigUnknown ? { toolConfigUnknown: true as const } : {}) };
}
