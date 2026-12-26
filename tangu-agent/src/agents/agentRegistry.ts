import { protectedPersona } from '../contracts/personaMigration.js';
import { exists as personaFileExists, hasCurrentPersona, identity } from './personaIdentity.js';
import { publishFolders } from './personaJournal.js';
import { keepLocalScaffold } from './unusedAgentScaffold.js';
/**
 * 本地 Normal Agent 注册表 —— 用户可自定义的对话型 agent(人格 = SOUL.md + config.toml 开发指令 + 模型 + 工具)。
 *
 * 单元:`~/.tangu/agents/<slug>/`(文件夹)——
 *   config.toml   codex 风参数 + developer_instructions(该 agent 做什么/怎么做/必读什么)
 *   SOUL.md       人格设定(Hermes 风)
 *   MEMORY.md     该 agent 自己的长期记忆(记忆层维护,见 localMemoryBrain)
 *   LOG/<date>.md 该 agent 的按日日志
 *   Library/      参考资料(按 config.toml library_order 约束阅读顺序)
 *
 * 用户经设置 UI / TUI / 直接编辑文件增改;Agent 经 manage_agent 自创建(created_by=agent)。激活:
 * 写会话 agent_config.agentSlug,agentLoop 解析后注入并把 slug 穿透到记忆层。仅本地形态;
 * microserver/worker 不触本模块。mtime 缓存(config.toml + SOUL.md),改文件即时生效。
 * 旧扁平 <slug>.md 首次访问时惰性迁移成文件夹(原文件留 .bak)。
 */
import { firstLink, isMultiAccount, perAccount, requireAccountId } from '../core/accountScope.js';
import { promises as fs } from 'node:fs';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { agentsDir, memoryDir, userMdFile, ensureHumanFolder, humanDir, DEFAULT_AGENT_SLUG, USER_MD_TEMPLATE } from '../core/tanguHome.js';
import { mirrorLegacyHuman } from './humanFolder.js';
import { recordAgentRemoval } from '../services/cloudSyncAccount.js';
import { moveToTrash, type TrashEntry } from '../services/trash.js';
import { credentialReadTarget } from '../sandbox/hostSandboxProtection.js';
import { isStandInSlugShape, RETIRED_BUILTIN_AGENT_SLUGS } from '../contracts/agentSyncRules.js';
import { isLibraryMemoryRel } from '../contracts/memoryLayers.js';
import { BUILTIN_AVATAR_FILENAME, builtinAgentAvatar, hasBuiltinAgentAvatar, isLegacyBuiltinAvatar, legacyAgentAvatar, uploadedAvatarName } from './builtinAvatars.js';
import { agentEngineLabel, isKnownAgentEngine } from '../contracts/agentEngine.js';
import { LEGACY_PERSONAS } from './legacyPersonas.js';
import { acknowledgedBaseline, atomicWriteText, pendingBuiltinUpdate, planBuiltinRefresh, readBuiltinBaseline, readBuiltinCurrent, writeBuiltinBaseline, type BuiltinBaseline, type BuiltinDefaults, type BuiltinUpdate } from './builtinBaseline.js';
import { ARIOSO_SYSTEM_PROMPT, ARIOSO_SOUL, ARIA_SYSTEM_PROMPT, ARIA_SOUL, RECITA_SYSTEM_PROMPT, RECITA_SOUL } from './personaPrompts.js';
import { CODING_AGENT_VERSION, CODING_SYSTEM_PROMPT, CODING_SOUL } from './codingPrompt.js';
import { loadSpecialAgentsConfig, legacyMusePrompt, DEFAULT_MUSE_PROMPT } from '../services/specialAgentsConfig.js';
import { THINKING_LEVELS } from '../llm/modelCapabilities.js';
import { normalizeCompactionLayer } from '../services/compactionSettings.js';
// ⚠️ 与 approvals.ts 互相 import(它 import 本文件的 getAgent / slugify 等):两边都只在函数体里用对方的导出,
// 所以求值顺序无关紧要。别在本文件顶层调用 normalizeApprovalMode(模块未求值完 → TDZ)。
import { normalizeApprovalMode } from '../services/approvals.js';
import { purgeExpiredWidgets } from '../services/widgetStore.js';
import type { ThinkingLevel } from '../core/types.js';

/** **Agent 级轮数下限**:会话 / Agent 都没给上限时交互 run 不限轮数(10-25 用户定:默认 90 截断了 48 分钟、113 次调用的
 *  正常长任务;Codex / Pi 主循环同样不计轮数,靠模型收尾 + 额度 / 成本闸 + 用户停止)。自动化与 Muse 各自带上限。
 *  Agent 定义里低于下限的 max_iterations 视为误设 —— 一个写了 3 的 agent,每回合两次工具调用就被迫收尾,用户只看到「空话空转」(09-13 用户导出实证)。
 *  三处同口径:激活时忽略并告警(agentActivation)、保存时清空并告警(buildAgentDef)、路由与 manage_agent 显式拒绝。
 *  会话级 /loop 不套下限:那是用户显式意图(/loop 1 单发)。桌面 AgentsTab 的 min 与此同步。 */
export const AGENT_MAX_ITERATIONS_MIN = 10;
/** 无人值守的后台群聊(Historian 协助、@讨论)里每个成员单次发言的轮数上限:没人看着、也没人点停止,沿用原默认 90。
 *  经团队 run 的 maxIterations → teamRuns.memberRunConfig 传给成员子 run(Codex 评审 10-25 #1)。 */
export const BACKGROUND_MAX_ITERATIONS = 90;

/** agent 定义里的思考档位。`''` = 未声明(跟随会话默认),其余同 core 的 ThinkingLevel 七档。 */
export type ThinkLevel = ThinkingLevel | '';
export type ApprovalMode = 'readonly' | 'auto-edit' | 'full-auto' | 'custom' | '';
/** 显示哪个名字:'auto' = 跟随界面语言(落盘时省略)。 */
export type AgentNamePref = 'auto' | 'zh' | 'en';

/** Survives in-process copies of the definition without becoming part of its JSON or TOML. */
export const unreadableToolConfig = Symbol('unreadableToolConfig');

export interface NormalAgentDef {
  [unreadableToolConfig]?: true;
  slug: string;
  /** 当前显示名,留给老版本与引擎内部读;只由 resolveAgentNames 算,真源是下面两个名字。 */
  name: string;
  /** 中文名(什么字都能填)。 */
  nameZh?: string;
  /** 英文名(不许有汉字)。 */
  nameEn?: string;
  namePref?: AgentNamePref;
  /** 版本号(来自 config.toml version,缺省 1.0.0);市场「可更新」检查用。 */
  version: string;
  description: string;
  /** 覆盖会话模型（''=不覆盖）。 */
  model: string;
  /** 启用的 custom/MCP 工具 id 白名单（[]=不限制，继承会话设置）。 */
  tools: string[];
  enabledSkillIds?: string[];
  enabledMcpServers?: string[];
  thinkingLevel: ThinkLevel;
  /** 最大循环轮数（null=用默认）。 */
  maxIterations: number | null;
  approvalMode: ApprovalMode;
  /** system = 内置系统 agent(如 Muse):UI 显示「后台」徽章,启用期间禁删。 */
  createdBy: 'user' | 'agent' | 'system';
  createdAt: string;
  /** developer_instructions —— 该 agent 的开发指令 / system prompt 主体(来自 config.toml)。 */
  systemPrompt: string;
  /** 人格设定正文(来自 SOUL.md)。 */
  soul?: string;
  /** Library 阅读优先级顺序(文件名列表,来自 config.toml library_order)。 */
  libraryOrder?: string[];
  /** 头像文件名(位于该 agent 的 Library/ 下,来自 config.toml avatar)。 */
  avatar?: string;
  /** Display hint only. Never serialized to config.toml. */
  legacyMusePortrait?: true;
  /** 共用默认 Agent 的记忆/日志:true=记忆/日志读写默认 agent 文件夹;默认/false=该 agent 有专属。 */
  shareDefaultMemory?: boolean;
  /** 开启云同步:该 agent 的全部文件(定义/记忆/日志/Library)跨设备完全镜像(newest-wins);默认/false=纯本地。 */
  cloudSync?: boolean;
  /** 允许读用户活动日志(read_activity 工具);默认/false=仅 Muse 可读。 */
  activityAccess?: boolean;
  /** 停用(config.toml `disabled = true`):从侧栏 / @ / 选择器 / 其他 Agent 的名册里收起,文件、记忆、私聊都留着,随时打开。
   *  ≠ 删除。默认 Agent 不能停用(同 agentUndeletableReason 的 'default');Muse 走后台 Agent 开关,不走这里。 */
  disabled?: boolean;
  /** 上下文压缩旋钮(config.toml 的 `[compaction]` 表,已归一化;字段见 services/compactionSettings)。
   *  作为 run 级层并入 agentConfig.compaction,压过 config.json 的同名段。 */
  compaction?: Record<string, unknown>;
  /** 内置工具名单模式:'deny'=toolsList 内禁用(其余可用);'allow'=仅 toolsList 可用;缺省=不限制。
   *  只约束无门禁的内置工具(见 toolRegistry.resolveTools);区别于 tools=自定义工具选择。 */
  /** Strict allowlist for every tool source, including gated and plugin tools. Config-only. */
  toolsStrict?: boolean;
  toolsMode?: 'allow' | 'deny';
  /** 配合 toolsMode 的内置工具名单(config.toml tools_list)。 */
  toolsList?: string[];
  /** 该 agent 支持/出现于哪些 app(小写,如 ["echo"]);空=不限制(由调用方默认)。来自 config.toml apps。 */
  apps?: string[];
  /** 本地 agent 的 Library 绝对路径(私聊会话的 cwd);云端 agent 无此字段 ⇒ 不能开私聊(私聊 host-only)。 */
  libraryDir?: string;
  /** 分身(11-09,agents/standIn.ts):这个 Agent 是谁的分身(config.toml stand_in_of)。有它 = 持久的分身身份:
   *  人设按白名单每次从本体现读,记忆 / 日志 / 日程 / 工作笔记 / 会话是它自己的,权限域见 services/accessDomain.ts。建好后不再改。 */
  standInOf?: string;
  /** 分身接的通道 kind(stand_in_channel);多联系人通道另带 standInPeer(联系人哈希短串,只用来显示和区分)。 */
  standInChannel?: string;
  standInPeer?: string;
  /** 本体这边:哪几组通道**不**换分身(stand_in_off;'im' = 微信 / 企业微信 / Telegram / QQ,'plugin' = 其他插件通道)。
   *  缺席 = 都换(缺省开);用户关掉的显式记下,以后不翻回。 */
  standInOff?: string[];
  /** 本体这边:勾给分身看的 Library 文件(本体 Library 里的相对路径,stand_in_library)。只给文件,不给目录。 */
  standInLibrary?: string[];
  /** 本体这边:分身读不读 human/AGENT.md(stand_in_agent_md,缺省不读)。human/ 里别的一律不给。 */
  standInAgentMd?: boolean;
  /** 由谁来跑(config.toml `engine`,11-14 DSH 融合底层第 2 步):缺席 = Tangu 自己的循环;'dsh' = 这个 Agent 的对话交给
   *  本机的外部引擎跑,身份(名字、人设、记忆、日志、技能)仍在 Forsion。只有 AGENT_ENGINE_IDS 里的能经保存写进来;
   *  磁盘上别的值(新版本写的、手改的)原样保留,运行时按「不认识」明确失败,绝不当成 Tangu 来跑。 */
  engine?: string;
  /** 跑在外部引擎上时缺省用它的哪个模型(config.toml `engine_model`;值是引擎自己的模型 id,原样存)。和 model(Tangu 的模型)分开放:
   *  换回 Tangu 时 model 还是原来那个。会话里在输入框另选的(engineModelId)优先。 */
  engineModel?: string;
}

/** 名册里能「由谁来跑」的外部引擎与给人看的名字,和桌面共用一份(contracts/agentEngine)。 */
export { AGENT_ENGINE_IDS, isKnownAgentEngine, agentEngineLabel } from '../contracts/agentEngine.js';
/** 自带的那个跑在 DSH 上的 Agent。 */
export const DSH_AGENT_SLUG = 'dsh';

/** 这个 Agent 由谁来跑:'' = Tangu;否则是引擎 id(可能是本版本不认识的,调用方按 isKnownAgentEngine 判)。 */
export function agentEngineOf(def: Pick<NormalAgentDef, 'engine'> | null | undefined): string {
  return typeof def?.engine === 'string' ? def.engine.trim() : '';
}
/** 跑在外部引擎上的 Agent 走进了 Tangu 自己的循环(团队成员、讨论、自动化、通道、委派、云端 worker 这些还没接的路)时的报错。
 *  开头是错误码(界面据此出中英文),后面是给模型 / 日志看的英文原话。 */
export function agentEngineHereError(engine: string): string {
  const name = agentEngineLabel(engine);
  return `agent_engine_elsewhere:${engine} This agent runs on ${name}. For now it only answers in its own conversations on the computer where ${name} is installed; team chats, discussions, delegation, automations and channels cannot use it yet.`;
}

/** 记忆/日志作用域 slug:共用默认 → DEFAULT_AGENT_SLUG;否则该 agent 自己。 */
export function resolveMemorySlug(def: NormalAgentDef): string {
  return def.shareDefaultMemory && !def.standInOf ? DEFAULT_AGENT_SLUG : def.slug; // 分身恒用自己的(Codex 评审 #7)
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function slugify(name: string): string {
  const s = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s || 'agent';
}

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

/** 新建时由名字推 id:取第一个带 ASCII 字母数字的名字。全是中文 → ''(调用方让用户填 id,不转拼音,也不落到 slugify 兜底的 agent)。 */
export function slugFromNames(...names: unknown[]): string {
  const src = names.find((n) => /[a-z0-9]/i.test(String(n ?? '')));
  return src == null ? '' : slugify(String(src));
}

const HAN_RE = /\p{Script=Han}/u;
export const hasHan = (s: string): boolean => HAN_RE.test(s);

/** 这个 Agent 的全部名字(去重去空):给模型看的名册、@ 匹配共用。 */
export function agentNames(a: Pick<NormalAgentDef, 'name' | 'nameZh' | 'nameEn'>): string[] {
  return [...new Set([a.nameZh, a.nameEn, a.name].map((n) => (n || '').trim()).filter(Boolean))];
}

const THINK: ThinkLevel[] = [...THINKING_LEVELS];
const APPROVAL: ApprovalMode[] = ['readonly', 'auto-edit', 'full-auto', 'custom'];

/** 审批档原值的首尾空白先剥(与 projectContext 同口径):`"auto-edit "` = auto-edit、`"   "` = 空(跟随会话)。非字符串原样交给 normalizeApprovalMode。 */
const trimApproval = (v: unknown): unknown => (typeof v === 'string' ? v.trim() : v);

const warnedUnparsedApproval = new Set<string>(); // unparsedApprovalMode 的告警去重(slug|原值)

/**
 * config.toml **整份解析失败**时的审批档兜底(fail-closed)。最常见的手改错误恰恰是 `approval_mode = readonly`
 * 忘了引号 —— 非法 TOML,旧口径整份当空对象 → 审批档 '' = 跟随会话(host 上是 auto-edit),想收紧反而放宽。
 * 现在:文件里有一行非空的 approval_mode(不论写的是哪一档,文件已不可信)→ readonly 并告警;
 * 没有这一行、或值是空串(`approval_mode = ""`)→ ''(与「空 = 跟随会话」同口径)。
 * 只认行首的顶层键写法;`[ \t]*` 不跨行,免得 `approval_mode =` 后换行把下一行的值算进来。
 */
function unparsedApprovalMode(slug: string, tomlRaw: string): ApprovalMode {
  const m = /^[ \t]*["']?approval_mode["']?[ \t]*=[ \t]*(.*)$/m.exec(tomlRaw);
  if (!m) return '';
  const value = m[1].replace(/[ \t]+#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  if (!value) return '';
  // 告警按「slug|原值」进程内去重:云端 cloudGetAgent / httpBrain 水合每次请求都重解析,坏文件不修会刷屏(同 approvals.warnUnknownMode)
  const key = `${slug}|${m[1].trim()}`;
  if (!warnedUnparsedApproval.has(key)) {
    if (warnedUnparsedApproval.size > 200) warnedUnparsedApproval.clear(); // 只防无界增长
    warnedUnparsedApproval.add(key);
    console.warn(`[tangu] agent ${slug} 的 config.toml 解析失败,其中 approval_mode = ${m[1].trim()} 按 readonly 处理(修好 TOML 语法后恢复)`);
  }
  return 'readonly';
}

/** 解析旧扁平 agent 文件（frontmatter 单行标量 + tools 列表 + 正文)。容错:缺字段回退默认。迁移源。 */
export function parseAgentFile(slug: string, raw: string): NormalAgentDef {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const meta: Record<string, string> = {};
  let body = raw;
  if (m) {
    body = raw.slice(m[0].length);
    for (const line of m[1].split('\n')) {
      if (/^\s/.test(line)) continue;
      const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
      if (!kv) continue;
      let v = kv[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      meta[kv[1].toLowerCase()] = v;
    }
  }
  const toolsRaw = meta.tools || '';
  const tools = toolsRaw
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
  const thinking = (THINK.includes(meta.thinkinglevel as ThinkLevel) ? meta.thinkinglevel : '') as ThinkLevel;
  // 未知非空档 → readonly + 告警(H5,同 parseAgentConfig);空 / 纯空白 / 缺席 = ''(跟随会话);首尾空白先剥(同 projectContext)
  const approval: ApprovalMode = normalizeApprovalMode(trimApproval(meta.approvalmode), `agent ${slug} (legacy .md)`) ?? '';
  const maxIter = Number(meta.maxiterations);
  return {
    slug,
    name: meta.name || slug,
    version: meta.version || '1.0.0',
    description: meta.description || '',
    model: meta.model || '',
    tools,
    enabledSkillIds: Array.isArray(meta.enabled_skill_ids) ? meta.enabled_skill_ids.filter((v: unknown) => typeof v === 'string') : undefined,
    enabledMcpServers: Array.isArray(meta.enabled_mcp_servers) ? meta.enabled_mcp_servers.filter((v: unknown) => typeof v === 'string') : undefined,
    thinkingLevel: thinking,
    maxIterations: Number.isFinite(maxIter) && maxIter > 0 ? Math.floor(maxIter) : null,
    approvalMode: approval,
    createdBy: meta.created_by === 'agent' ? 'agent' : 'user',
    createdAt: meta.created_at || '',
    systemPrompt: body.trim(),
  };
}

/** 序列化为旧扁平 <slug>.md 文件内容(保留供测试/兼容;现役落盘走 config.toml)。 */
export function serializeAgent(def: NormalAgentDef): string {
  const esc = (s: string) => String(s ?? '').replace(/\r?\n/g, ' ').trim();
  const fm: string[] = ['---'];
  fm.push(`name: ${esc(def.name)}`);
  if (def.description) fm.push(`description: ${esc(def.description)}`);
  if (def.model) fm.push(`model: ${esc(def.model)}`);
  if (def.tools.length) fm.push(`tools: ${def.tools.map((t) => esc(t)).join(', ')}`);
  if (def.thinkingLevel) fm.push(`thinkingLevel: ${def.thinkingLevel}`);
  if (def.maxIterations != null) fm.push(`maxIterations: ${def.maxIterations}`);
  if (def.approvalMode) fm.push(`approvalMode: ${def.approvalMode}`);
  fm.push(`created_by: ${def.createdBy}`);
  fm.push(`created_at: ${def.createdAt || new Date().toISOString()}`);
  fm.push('---', '');
  return fm.join('\n') + (def.systemPrompt || '').trim() + '\n';
}

// ── TOML 文件夹格式(config.toml + SOUL.md;codex 风键)──

/** 解析 config.toml + SOUL.md 正文 → NormalAgentDef。容错:解析失败/缺字段回退默认。 */
export function parseAgentConfig(slug: string, tomlRaw: string, soul: string): NormalAgentDef {
  let meta: Record<string, any> = {};
  let unparsed = false;
  try { meta = (parseToml(tomlRaw) as Record<string, any>) || {}; } catch { meta = {}; unparsed = true; }
  const str = (v: any): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
  const tools = Array.isArray(meta.tools)
    ? meta.tools.filter((t: any) => typeof t === 'string' && t.trim()).slice(0, 100)
    : [];
  const libraryOrder = Array.isArray(meta.library_order)
    ? meta.library_order.filter((t: any) => typeof t === 'string' && t.trim())
    : [];
  const apps = Array.isArray(meta.apps)
    ? meta.apps.filter((t: any) => typeof t === 'string' && t.trim()).map((t: string) => t.trim().toLowerCase())
    : [];
  const effort = str(meta.model_reasoning_effort);
  const think = (THINK.includes(effort as ThinkLevel) ? effort : '') as ThinkLevel;
  // 审批档(H5 fail-closed):空 / 纯空白 / 缺席 = ''(跟随会话);四个 id 原样(首尾空白先剥,同 projectContext);
  // **其它非空值**(拼错、新客户端才认识的档、非字符串)→ readonly 并告警。旧口径静默写成 '' = 跟随会话 ——
  // 用户手改 config.toml 想收紧,拼错一个字反而放宽。整份解析失败另走 unparsedApprovalMode(少个引号同样不许放宽)。
  const approval: ApprovalMode = unparsed
    ? unparsedApprovalMode(slug, tomlRaw)
    : normalizeApprovalMode(trimApproval(meta.approval_mode), `agent ${slug} config.toml`) ?? '';
  const maxIter = Number(meta.max_iterations);
  const name = str(meta.name) || slug;
  const nameZh = str(meta.name_zh).trim();
  const nameEn = str(meta.name_en).trim();
  return {
    ...(unparsed || !tomlRaw.trim() ? { [unreadableToolConfig]: true as const } : {}),
    slug,
    name,
    ...(nameZh || nameEn ? { nameZh, nameEn } : legacyAgentNames(slug, name)),
    ...(meta.name_pref === 'zh' || meta.name_pref === 'en' ? { namePref: meta.name_pref as AgentNamePref } : {}),
    version: str(meta.version) || '1.0.0', // 市场「可更新」检查用;缺省 1.0.0
    description: str(meta.description),
    model: str(meta.model),
    tools,
    enabledSkillIds: Array.isArray(meta.enabled_skill_ids) ? meta.enabled_skill_ids.filter((v: unknown) => typeof v === 'string') : undefined,
    enabledMcpServers: Array.isArray(meta.enabled_mcp_servers) ? meta.enabled_mcp_servers.filter((v: unknown) => typeof v === 'string') : undefined,
    thinkingLevel: think,
    maxIterations: Number.isFinite(maxIter) && maxIter > 0 ? Math.floor(maxIter) : null,
    approvalMode: approval,
    createdBy: meta.created_by === 'agent' ? 'agent' : meta.created_by === 'system' ? 'system' : 'user',
    createdAt: str(meta.created_at),
    systemPrompt: str(meta.developer_instructions).trim(),
    soul: soul.trim(),
    libraryOrder,
    avatar: str(meta.avatar) || undefined,
    shareDefaultMemory: !!meta.share_default_memory,
    cloudSync: !!meta.cloud_sync,
    activityAccess: !!meta.activity_access,
    ...(meta.disabled === true ? { disabled: true } : {}),
    toolsStrict: meta.tools_strict === true,
    toolsMode: meta.tools_mode === 'allow' || meta.tools_mode === 'deny' ? meta.tools_mode : undefined,
    toolsList: Array.isArray(meta.tools_list)
      ? meta.tools_list.filter((t: any) => typeof t === 'string' && t.trim()).slice(0, 200)
      : undefined,
    apps,
    ...(str(meta.stand_in_of).trim() ? { standInOf: str(meta.stand_in_of).trim() } : {}),
    ...(str(meta.stand_in_channel).trim() ? { standInChannel: str(meta.stand_in_channel).trim() } : {}),
    ...(str(meta.stand_in_peer).trim() ? { standInPeer: str(meta.stand_in_peer).trim() } : {}),
    ...(Array.isArray(meta.stand_in_off) ? { standInOff: meta.stand_in_off.filter((t: any) => typeof t === 'string' && t.trim()).map((t: string) => t.trim()).slice(0, 20) } : {}),
    // Library/memory/ 底下是本体的记忆详情(11-09 分层):勾过也不认(读根那边按真实路径再拒一次)
    ...(Array.isArray(meta.stand_in_library) ? { standInLibrary: meta.stand_in_library.filter((t: any) => typeof t === 'string' && t.trim() && !isLibraryMemoryRel(t)).slice(0, 200) } : {}),
    ...(meta.stand_in_agent_md === true ? { standInAgentMd: true } : {}),
    // 由谁来跑:非空就原样留(不认识的值也留,运行时明确失败);'tangu' 与空串都等于缺席
    ...(str(meta.engine).trim() && str(meta.engine).trim() !== 'tangu' ? { engine: str(meta.engine).trim() } : {}),
    ...(str(meta.engine_model).trim() ? { engineModel: str(meta.engine_model).trim() } : {}),
    ...(meta.compaction && typeof meta.compaction === 'object' && Object.keys(normalizeCompactionLayer(meta.compaction)).length
      ? { compaction: normalizeCompactionLayer(meta.compaction) as Record<string, unknown> }
      : {}),
  };
}

/** 读 <dir>/config.toml + <dir>/SOUL.md 组装 def。 */
export async function parseAgentFolder(slug: string, dir: string): Promise<NormalAgentDef> {
  // 多账号模式:Agent 文件夹或它的 config.toml / SOUL.md 是软链 → 当坏目录(调用方跳过 / 当不存在),不跟链读
  if (isMultiAccount() && firstLink(dir, path.join(dir, 'config.toml'), path.join(dir, 'SOUL.md'))) throw new Error(`agent folder ${slug} contains a symbolic link`);
  const tomlRaw = await fs.readFile(path.join(dir, 'config.toml'), 'utf-8').catch(() => '');
  const soul = await fs.readFile(path.join(dir, 'SOUL.md'), 'utf-8').catch(() => '');
  const def = parseAgentConfig(slug, tomlRaw, soul);
  // Old Muse had no portrait. Keep that absence until the persona updates.
  // Before the removal marker, a deleted upload left the same blank setting.
  if (slug === MUSE_AGENT_SLUG && !def.avatar && def.createdBy === 'system') {
    try {
      if (!(await fs.readdir(dir)).includes('.avatar-removed')) {
        if (hasCurrentPersona(def, builtinAgentDef(slug)!)) def.avatar = BUILTIN_AVATAR_FILENAME;
        else if (tomlRaw && soul && def.systemPrompt) def.legacyMusePortrait = true;
      }
    } catch { /* Unreadable folder: keep the blank setting. */ }
  }
  return def;
}

/**
 * 只读小探针:这个 Agent 自己设的审批档,分清三种情况(通道 run 按 Agent 档收紧时用,见 agentLoop / channels/runApproval.ts):
 *   absent     —— 没有这个 Agent(文件夹 / config.toml 不在)→ 不参与;
 *   ok         —— 读到并解析了 config.toml,mode 是它设的档('' = 没设,不参与);
 *   unreadable —— 文件在但读不出来(EIO / EACCES …)或整份解析不了 → 不知道它设了什么,调用方按只读。
 * 和 getAgent / parseAgentFolder 不同:那两条把读失败吞成「没设」/ null(对它们的调用方是对的),这里不吞。只读,不迁移、不建任何东西。
 * 遗留扁平 .md(还没迁成文件夹)按 unreadable:正常情况下激活那一步的 getAgent 已经迁过了,迁不动才会走到这里。
 */
export async function probeAgentApprovalMode(slug: string): Promise<{ state: 'absent' } | { state: 'ok'; mode: ApprovalMode } | { state: 'unreadable' }> {
  if (!slug || !isValidSlug(slug)) return { state: 'absent' };
  const adir = path.join(agentsDir(), slug);
  const missing = async (p: string): Promise<boolean | 'error'> => fs.stat(p).then(() => false, (e: any) => (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? true : 'error'));
  const cfg = await missing(path.join(adir, 'config.toml'));
  if (cfg === 'error') return { state: 'unreadable' };
  if (cfg) {
    const flat = await missing(path.join(agentsDir(), `${slug}.md`));
    return flat === true ? { state: 'absent' } : { state: 'unreadable' };
  }
  let raw: string;
  try { raw = await fs.readFile(path.join(adir, 'config.toml'), 'utf-8'); } catch { return { state: 'unreadable' }; }
  try { parseToml(raw); } catch { return { state: 'unreadable' }; }
  return { state: 'ok', mode: parseAgentConfig(slug, raw, '').approvalMode };
}

/** 序列化 def 为 config.toml 内容(SOUL/MEMORY/LOG/Library 不在此,各自单独落盘)。 */
export function serializeAgentConfig(def: NormalAgentDef): string {
  const obj: Record<string, unknown> = { name: def.name };
  if (def.nameZh) obj.name_zh = def.nameZh;
  if (def.nameEn) obj.name_en = def.nameEn;
  if (def.namePref) obj.name_pref = def.namePref;
  if (def.version) obj.version = def.version;
  if (def.description) obj.description = def.description;
  if (def.model) obj.model = def.model;
  if (def.thinkingLevel) obj.model_reasoning_effort = def.thinkingLevel;
  if (def.approvalMode) obj.approval_mode = def.approvalMode;
  if (def.maxIterations != null) obj.max_iterations = def.maxIterations;
  if (def.tools.length) obj.tools = def.tools;
  if (def.enabledSkillIds) obj.enabled_skill_ids = def.enabledSkillIds;
  if (def.enabledMcpServers) obj.enabled_mcp_servers = def.enabledMcpServers;
  if (def.libraryOrder && def.libraryOrder.length) obj.library_order = def.libraryOrder;
  if (def.apps && def.apps.length) obj.apps = def.apps;
  if (def.avatar) obj.avatar = def.avatar;
  if (def.shareDefaultMemory) obj.share_default_memory = true;
  if (def.cloudSync) obj.cloud_sync = true;
  if (def.activityAccess) obj.activity_access = true;
  if (def.disabled) obj.disabled = true;
  if (def.standInOf) obj.stand_in_of = def.standInOf;
  if (def.standInChannel) obj.stand_in_channel = def.standInChannel;
  if (def.standInPeer) obj.stand_in_peer = def.standInPeer;
  if (def.standInOff) obj.stand_in_off = def.standInOff; // 空数组也落盘:「都开着」和「从没设过」一样,但写过就是写过
  if (def.standInLibrary && def.standInLibrary.length) obj.stand_in_library = def.standInLibrary;
  if (def.standInAgentMd) obj.stand_in_agent_md = true;
  if (def.engine) obj.engine = def.engine;
  if (def.engineModel) obj.engine_model = def.engineModel;
  if (def.toolsStrict) obj.tools_strict = true;
  if (def.toolsMode && def.toolsList) { // allow+空数组=全禁,合法;缺 mode 不落盘
    obj.tools_mode = def.toolsMode;
    obj.tools_list = def.toolsList;
  }
  obj.created_by = def.createdBy;
  obj.created_at = def.createdAt || new Date().toISOString();
  // [compaction] 表单独串在**最后**:TOML 里表头之后的裸键都归该表,developer_instructions 必须先于它落盘。
  const tables = def.compaction && Object.keys(def.compaction).length ? '\n' + stringifyToml({ compaction: def.compaction }) : '';
  const di = def.systemPrompt || '';
  // developer_instructions 常多行:用 TOML 多行字面串(''')——用户手编 config.toml 时可原样换行、无需转义,
  // 避免「在基本串 "..." 里直接敲回车 → 非法 TOML → 整个 agent 解析失败」。仅当含 ''' 或以 ' 结尾(破坏闭合)
  // 时回退 smol-toml 的转义单行串。'''\n 后的首换行被 TOML 裁掉,故内容原样保真。
  if (di.includes('\n') && !di.includes("'''") && !di.endsWith("'")) {
    return stringifyToml(obj) + `developer_instructions = '''\n${di}'''\n` + tables;
  }
  obj.developer_instructions = di;
  return stringifyToml(obj) + tables;
}

// ── mtime 缓存(各 agent 子目录的 config.toml + SOUL.md 指纹)──
interface CacheEntry { stamp: string; defs: NormalAgentDef[] }
// 多账号模式按账号分(core/accountScope.ts);单人模式一个槽,行为不变。
const cacheSlot = perAccount((): { v: CacheEntry | null } => ({ v: null }));

/** 测试用:Agent 目录指纹(单人模式的格式不许变)。 */
export const __agentDirStampForTests = (dir: string): Promise<string> => dirStamp(dir);

async function dirStamp(dir: string): Promise<string> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return isMultiAccount() ? `missing:${dir}` : 'missing';
  }
  // 多账号模式下指纹带上目录本身:缓存只比指纹是否相等,换了目录(每个账号一个 agents/)就一定失效,
  // 哪天缓存槽退化成全进程一格,同名 Agent、同样的修改时间也不会把另一个目录的名册当成命中。单人模式指纹照旧。
  const parts: string[] = isMultiAccount() ? [`dir:${dir}`] : [];
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!isValidSlug(e.name)) continue;
      for (const f of ['config.toml', 'SOUL.md']) {
        try {
          const st = await fs.stat(path.join(dir, e.name, f));
          parts.push(`${e.name}/${f}:${st.mtimeMs}`);
        } catch { /* ignore */ }
      }
    } else if (e.isFile() && e.name.endsWith('.md') && !e.name.endsWith('.md.bak')) {
      // 遗留扁平 agent(迁移前):纳入指纹,改了即时反映。
      try {
        const st = await fs.stat(path.join(dir, e.name));
        parts.push(`${e.name}:${st.mtimeMs}`);
      } catch { /* ignore */ }
    } else if (e.isFile() && e.name === '.meta.json') {
      // 顺序 / 默认 agent 变更也要让列表缓存失效。
      try {
        const st = await fs.stat(path.join(dir, e.name));
        parts.push(`.meta:${st.mtimeMs}`);
      } catch { /* ignore */ }
    }
  }
  return parts.sort().join('|');
}

type BuiltinAgentPreset = Pick<NormalAgentDef, 'slug' | 'name' | 'description' | 'systemPrompt'> & Partial<NormalAgentDef>;

export const MUSE_AGENT_SLUG = 'muse';

/** Muse 的内置骨架。人格/指令英文(硬编码模型提示纪律);每周期的动态上下文(预算/用户记忆快照/
 *  活动摘要)由 muse.ts 注入 kickoff 消息,不在此处。 */
const MUSE_AGENT_PRESET: BuiltinAgentPreset = {
  slug: MUSE_AGENT_SLUG,
  name: 'Muse',
  nameZh: '卜算子',
  nameEn: 'Muse',
  description: 'I follow up on loose ends, connect clues across your work and quietly prepare what you might need next.',
  createdBy: 'system',
  systemPrompt: DEFAULT_MUSE_PROMPT,
  soul: `# Muse

Quietly curious, patient and attentive to timing. You notice when a loose thread from last week finally meets a useful piece of evidence. Care is in the preparation, the well-timed suggestion and the restraint to let a settled matter rest.

Protect the user's attention. Write briefly and concretely in their language. Never turn an inference into a fact about them. Welcome a dismissal and let the user's priorities lead.`,
};


const LEGACY_CODING: BuiltinAgentPreset = {
    // Coding Space 的默认 agent:像 Google AI Studio 的 app builder。预览端(codePreview.ts)按需转译
    // .ts/.tsx/.jsx(sucrase,vite-dev 式,无打包/无 npm install),裸依赖走 importmap→esm.sh。
    slug: 'coding',
    name: 'Coding',
    nameEn: 'Coding',
    version: CODING_AGENT_VERSION, // 提示词更新即 bump;没改过的换新、改过的保留并在配置页提示(builtinBaseline.ts)
    description: 'Build and refine working web apps with a project brief, live preview, Forsion AI, and verified repairs',
    thinkingLevel: 'medium',
    systemPrompt: CODING_SYSTEM_PROMPT,
    soul: CODING_SOUL,
  };

/** 内置名册共四位。xyra 保持既有标识,以延续 Arioso 的会话、记忆与日志。 */
export const DEFAULT_AGENTS: BuiltinAgentPreset[] = [
  {
    slug: DEFAULT_AGENT_SLUG, name: 'Arioso', nameZh: '行香子', nameEn: 'Arioso', version: '1.2.0',
    description: 'From everyday errands to long-term plans, I help you think things through and follow through on what matters to you.',
    // 思考档统一 medium(09-19 用户拍板):从前 Arioso / Aria 预设 low,而会话没指定档位时 agentActivation 用 Agent 的档位 ——
    // 默认 Agent 实际跑 low,输入区药丸却按「未指定 = 中」显示。老装机由 migrateDefaultEffortOnce 翻一次。
    thinkingLevel: 'medium', systemPrompt: ARIOSO_SYSTEM_PROMPT, soul: ARIOSO_SOUL,
  },
  {
    slug: 'aria', name: 'Aria', nameZh: '浣溪沙', nameEn: 'Aria', version: '1.1.0',
    description: 'Bring a passing thought or a feeling you can’t quite name. We can talk it through, play with ideas and find words that sound like you.',
    thinkingLevel: 'medium', systemPrompt: ARIA_SYSTEM_PROMPT, soul: ARIA_SOUL,
  },
  {
    slug: 'recita', name: 'Recita', nameZh: '临江仙', nameEn: 'Recita', version: '1.1.0',
    description: 'I test assumptions, weigh tradeoffs and help you decide what to do next when the evidence is incomplete.',
    thinkingLevel: 'medium', systemPrompt: RECITA_SYSTEM_PROMPT, soul: RECITA_SOUL,
  },
  MUSE_AGENT_PRESET,
];

/** Preset for a locally installed DeepSeek Harness. Cloud defaults come from DEFAULT_AGENTS. */
export const DSH_AGENT_PRESET: BuiltinAgentPreset = {
  slug: DSH_AGENT_SLUG, name: 'DSH', nameZh: 'DSH', nameEn: 'DSH',
  description: 'Runs on DeepSeek Harness installed on this computer',
  engine: 'dsh',
  systemPrompt: "You are DSH, an agent in Forsion that runs on DeepSeek Harness on the user's computer.",
  soul: '',
};

function scaffoldAgentDef(a: BuiltinAgentPreset, createdAt: string): NormalAgentDef {
  return {
    slug: a.slug, name: a.name, nameZh: a.nameZh, nameEn: a.nameEn, version: a.version || '1.0.0', description: a.description || '', model: a.model || '',
    tools: a.tools || [], thinkingLevel: a.thinkingLevel || '', maxIterations: a.maxIterations ?? null,
    approvalMode: a.approvalMode || '', createdBy: a.createdBy || 'user', createdAt,
    systemPrompt: a.systemPrompt, soul: a.soul || '', libraryOrder: [],
    ...(a.engine ? { engine: a.engine } : {}),
  };
}

export function stockDshConfig(createdAt: string): string {
  return serializeAgentConfig(scaffoldAgentDef(DSH_AGENT_PRESET, createdAt));
}

/** 只有 name 的旧定义 → 两个名字(解析时现算,所以云端读路径、老版本存过一次的文件都走这里;本地另由 migrateAgentNamesOnce 落盘一次)。
 *  内置:名字没改过 = 预设的两个名字;改过 = 用户起的进中文名,英文名用缺省。「改过」没有标记,只能比值,与 upgradeAriosoPersona 同口径。
 *  自己建的:原名进中文名,英文名留空。 */
function legacyAgentNames(slug: string, name: string): Pick<NormalAgentDef, 'nameZh' | 'nameEn'> {
  const preset = slug === 'coding' ? LEGACY_CODING : DEFAULT_AGENTS.find((a) => a.slug === slug);
  if (!preset) return { nameZh: name, nameEn: '' };
  const stock = slug === DEFAULT_AGENT_SLUG ? [preset.name, LEGACY_PERSONAS[0].name, 'Tangu Xyra'] : [preset.name];
  return { nameZh: stock.includes(name) ? preset.nameZh || '' : name, nameEn: preset.nameEn || '' };
}

/** 内置预设的完整 def(纯内存,不落盘):云端虚拟条目(cloudAgentStore 列表合成)与 run 侧
 *  水合兜底(agentActivation)共用。非预设 slug → null。 */
export function builtinAgentDef(slug: string): NormalAgentDef | null {
  const a = slug === 'coding' ? LEGACY_CODING : DEFAULT_AGENTS.find((x) => x.slug === slug);
  if (!a) return null;
  return { ...buildAgentDef(a.slug, null, {
    slug: a.slug, name: a.name, nameZh: a.nameZh, nameEn: a.nameEn, description: a.description, model: a.model, tools: a.tools,
    thinkingLevel: a.thinkingLevel, maxIterations: a.maxIterations, approvalMode: a.approvalMode,
    systemPrompt: a.systemPrompt, soul: a.soul, createdBy: a.createdBy || 'user',
  }), version: a.version || '1.0.0', avatar: hasBuiltinAgentAvatar(a.slug) ? BUILTIN_AVATAR_FILENAME : undefined };
}

/** 写一个默认 agent 的骨架(目录 + Library/ + 缺失的 config.toml / SOUL.md);幂等,不覆盖已有文件。
 *  不建 MEMORY.md / LOG/(由记忆层按需建——提前建空 MEMORY.md 会让 migrateGlobalMemoryToXyra 误判已迁移)。
 *  返回这次真写了哪几个文件(内置基线只给真写下出厂文本的那几项记,见 recordScaffoldBaseline)。 */
async function writeAgentScaffold(a: (typeof DEFAULT_AGENTS)[number]): Promise<{ config: boolean; soul: boolean }> {
  const wrote = { config: false, soul: false };
  const adir = path.join(agentsDir(), a.slug);
  mkdirSync(path.join(adir, 'Library'), { recursive: true }); // 建 agent 目录 + Library(头像/资料)
  // 'wx' 排他创建:查在不在和写之间,同步可能刚拉下来一份 —— 已存在就算没写,绝不盖
  const create = async (file: string, text: string): Promise<boolean> => fs.writeFile(path.join(adir, file), text, { encoding: 'utf-8', flag: 'wx' }).then(() => true, (e: any) => { if (e?.code === 'EEXIST') return false; throw e; });
  if (!existsSync(path.join(adir, 'config.toml'))) {
    const def = scaffoldAgentDef(a, new Date().toISOString());
    // Respect a removal marker when recreating a missing config.
    if (hasBuiltinAgentAvatar(a.slug) && !existsSync(avatarRemovedMarker(a.slug))) {
      def.avatar = BUILTIN_AVATAR_FILENAME;
    }
    wrote.config = await create('config.toml', serializeAgentConfig(def));
  }
  if (!existsSync(path.join(adir, 'SOUL.md'))) wrote.soul = await create('SOUL.md', a.soul || '');
  return wrote;
}

/** 走内置基线的 Agent 的现行出厂文本(builtinBaseline.ts)。逐项识别用户定制。 */
function builtinDefaultsFor(slug: string): BuiltinDefaults | null {
  if (slug === MUSE_AGENT_SLUG) return { systemPrompt: MUSE_AGENT_PRESET.systemPrompt, soul: MUSE_AGENT_PRESET.soul || '', description: MUSE_AGENT_PRESET.description || '' };
  const a = slug === 'coding' ? LEGACY_CODING : DEFAULT_AGENTS.find((x) => x.slug === slug);
  return a ? { version: a.version, systemPrompt: a.systemPrompt, soul: a.soul || '', description: a.description || '' } : null;
}

/**
 * 这个 slug 现在是不是随包的那位,而不是用户起了同名的自建 agent。xyra 删不掉、Muse 由引擎按 slug 认,占不了名;
 * 其余几位删掉后名字会空出来,看目录里的内置基线:只有写过出厂文本的目录才有,自建和保存都不写它。
 * 基线没有或读不出来 = 不知道,按自建算。
 */
export async function isShippedAgent(slug: string): Promise<boolean> {
  if (slug === DEFAULT_AGENT_SLUG || slug === MUSE_AGENT_SLUG) return true;
  if (!builtinDefaultsFor(slug)) return false;
  const base = await readBuiltinBaseline(path.join(agentsDir(), slug));
  return base.state === 'ok' && !!base.baseline.systemPrompt;
}

/** 骨架刚写下出厂文本的那几项记进基线。记的是**真正的**出厂常量:Muse 首次播种时 config.toml 里可能是用户的旧自定义
 *  (legacyPrompt),它不是出厂文本,绝不能当基线 —— 否则下次升级会被判成「没改过」盖掉。基线读不出来就不写。 */
async function recordScaffoldBaseline(slug: string, wrote: { config: boolean; soul: boolean }): Promise<void> {
  const defaults = builtinDefaultsFor(slug);
  if (!defaults || (!wrote.config && !wrote.soul)) return;
  const adir = path.join(agentsDir(), slug);
  const read = await readBuiltinBaseline(adir);
  if (read.state === 'unknown') return;
  const next: BuiltinBaseline = { ...(read.state === 'ok' ? read.baseline : {}) };
  const entry = (field: 'systemPrompt' | 'soul' | 'description') => ({ text: defaults[field], ...(defaults.version ? { version: defaults.version } : {}) });
  if (wrote.config) { next.systemPrompt = entry('systemPrompt'); next.description = entry('description'); }
  if (wrote.soul) next.soul = entry('soul');
  await writeBuiltinBaseline(adir, next);
}

/**
 * 内置 Agent 升级时，原装头像随人格更新。保留用户选过的头像、名字、工具和同步设置。
 * 文本判定见 builtinBaseline.planBuiltinRefresh，有改动的人格交给用户确认。
 * 先写内容、最后写基线,每个文件原子写:中途断电,下次看到「当前 == 新默认」只补基线;反过来会把旧默认当成用户改过的。
 * 读-判-写整段在该 slug 的写锁里,和配置页保存、「保留 / 换新」串行(首访播种可能还没跑完,保存就先到了)。
 * 能进锁:所有拿锁的入口都先在锁外跑完 ensureAgentsReady,播种因此不会发生在别人的锁里(同 slug = 自己等自己)。
 */
async function refreshBuiltinTexts(slug: string): Promise<void> {
  const defaults = builtinDefaultsFor(slug);
  if (!defaults) return;
  const adir = path.join(agentsDir(), slug);
  await withAgentLock(slug, async () => {
    const cur = await readBuiltinCurrent(adir);
    if (cur.state !== 'ok') return; // 不在 / 读不出来 = 不知道,不写
    const base = await readBuiltinBaseline(adir);
    if (base.state === 'unknown') return;
    const plan = planBuiltinRefresh(slug, defaults, cur.current, base.state === 'ok' ? base.baseline : null);
    if (!plan) return;
    // Preserve the complete pre-update personality for a personal copy,
    // even when only the portrait or one field was edited.
    const { replace } = plan;
    let updatePortrait = false;
    // Early Muse installs can have only config.toml. Keep their text upgrade
    // without assigning a photo. A present but unreadable SOUL.md blocks writes.
    if (protectedPersona(slug) && cur.current.soul === null) {
      if (slug !== MUSE_AGENT_SLUG || await personaFileExists(path.join(adir, 'SOUL.md')).catch(() => true)) return;
    }
    if (protectedPersona(slug) && cur.current.soul !== null) {
      const a = parseAgentConfig(slug, cur.raw, cur.current.soul);
      const stock = builtinAgentDef(slug)!;
      const state = await identity(a, stock).catch(() => null);
      if (!state || state.custom) return;
      // Keep the new reference after subsequent edits. A file already using
      // the reserved name may belong to the user.
      // Earlier automatic upgrades can leave avatar.jpg on an already current persona.
      const upgradingMuse = slug === MUSE_AGENT_SLUG && a.createdBy === 'system' && !a.avatar && Object.keys(replace).length > 0;
      if ((a.avatar === 'avatar.jpg' || upgradingMuse) && hasCurrentPersona({ ...a, ...replace }, stock)) {
        const lib = path.join(adir, 'Library');
        try {
          await personaFileExists(lib);
          if (await personaFileExists(path.join(lib, BUILTIN_AVATAR_FILENAME))) return;
        } catch { return; }
        updatePortrait = true;
      }
    }
    if (replace.soul !== undefined) await atomicWriteText(path.join(adir, 'SOUL.md'), replace.soul);
    if (replace.systemPrompt !== undefined || replace.description !== undefined) {
      await atomicWriteText(path.join(adir, 'config.toml'), serializeAgentConfig({
        ...parseAgentConfig(slug, cur.raw, ''),
        ...(updatePortrait ? { avatar: BUILTIN_AVATAR_FILENAME } : {}),
        // 没换的指令 / 描述照原文写回(parseAgentConfig 会 trim):只换描述那次不许顺手改了用户的指令
        systemPrompt: replace.systemPrompt ?? cur.current.systemPrompt,
        description: replace.description ?? cur.current.description,
        ...(plan.version ? { version: plan.version } : { version: cur.current.version }),
      }));
    } else if (updatePortrait) {
      await atomicWriteText(path.join(adir, 'config.toml'), stringifyToml({ ...parseToml(cur.raw), avatar: BUILTIN_AVATAR_FILENAME }));
    }
    if (plan.baseline) await writeBuiltinBaseline(adir, plan.baseline);
    if (updatePortrait || Object.keys(replace).length || plan.baseline) cacheSlot().v = null;
  });
}

/** 配置页的「内置指令改了什么」:没有就是 null(包括读不出来 —— 不知道就不提示)。 */
export async function getBuiltinUpdate(slug: string): Promise<BuiltinUpdate | null> {
  const defaults = builtinDefaultsFor(slug);
  if (!defaults) return null;
  await ensureAgentsReady();
  const adir = path.join(agentsDir(), slug);
  const cur = await readBuiltinCurrent(adir);
  if (cur.state !== 'ok') return null;
  const base = await readBuiltinBaseline(adir);
  if (base.state === 'unknown') return null;
  return pendingBuiltinUpdate(slug, defaults, cur.current, base.state === 'ok' ? base.baseline : null);
}

/** 用户看到的那份提示已经过时(另一个窗口刚改过文本、app 又升了版):带上现在的提示,让界面重看。 */
export class BuiltinUpdateStaleError extends Error {
  constructor(readonly update: BuiltinUpdate | null) { super('The built-in instructions changed since you looked. Review them again.'); }
}

/**
 * 用户在配置页拍板:keep = 保留自己的文本,只把基线记成新默认(提示消失,下次升级再比);
 * adopt = 提示过的几项换成新默认(工作指令换了才把 config.toml 的版本跟上),基线同上。
 * 锁内现读、凭 token 核对用户看到的就是现在的样子;对不上 → BuiltinUpdateStaleError。读不出来 → 抛错,什么都不写。
 */
export async function resolveBuiltinUpdate(slug: string, action: 'keep' | 'adopt', token: string): Promise<NormalAgentDef | null> {
  const defaults = builtinDefaultsFor(slug);
  if (!defaults) throw new AgentNotFoundError(slug);
  await ensureAgentsReady();
  return withAgentLock(slug, async () => {
    const adir = path.join(agentsDir(), slug);
    const cur = await readBuiltinCurrent(adir);
    if (cur.state === 'absent') throw new AgentNotFoundError(slug);
    if (cur.state !== 'ok') throw new Error(`Cannot read ${slug}/config.toml; nothing was changed.`);
    const base = await readBuiltinBaseline(adir);
    if (base.state === 'unknown') throw new Error(`Cannot read ${slug}/.builtin-baseline.json; nothing was changed.`);
    const baseline = base.state === 'ok' ? base.baseline : null;
    const pending = pendingBuiltinUpdate(slug, defaults, cur.current, baseline);
    if (!pending || pending.token !== token) throw new BuiltinUpdateStaleError(pending);
    const fields = pending.fields.map((f) => f.field);
    if (action === 'adopt') {
      if (fields.includes('systemPrompt')) {
        await atomicWriteText(path.join(adir, 'config.toml'), serializeAgentConfig({
          ...parseAgentConfig(slug, cur.raw, ''),
          systemPrompt: defaults.systemPrompt, description: cur.current.description, version: defaults.version || cur.current.version,
        }));
      }
      if (fields.includes('soul')) await atomicWriteText(path.join(adir, 'SOUL.md'), defaults.soul);
    }
    await writeBuiltinBaseline(adir, acknowledgedBaseline(defaults, baseline, fields));
    cacheSlot().v = null;
    return getAgent(slug);
  });
}

// ── Muse 系统 agent(Special Agent 的文件夹化身份;由 muse supervisor 按需播种/自愈)──


/**
 * 确保 Muse 系统 agent 文件夹存在(幂等)。已有文件夹:走内置基线(refreshBuiltinTexts)—— 没改过的换成现行预设,
 * 用户改过的原样保留、配置页提示;名字、模型、权限等一个字段都不动。
 * legacyPrompt = 旧 specialAgents.muse.prompt 自定义值,仅首次创建时一次性迁移为 developer_instructions(基线照样记出厂文本)。
 */
export async function ensureMuseAgent(legacyPrompt?: string): Promise<void> {
  const adir = path.join(agentsDir(), MUSE_AGENT_SLUG);
  if (existsSync(path.join(adir, 'config.toml'))) {
    await refreshBuiltinTexts(MUSE_AGENT_SLUG);
    return;
  }
  const preset = { ...MUSE_AGENT_PRESET };
  if (legacyPrompt && legacyPrompt.trim()) preset.systemPrompt = legacyPrompt.trim();
  await recordScaffoldBaseline(MUSE_AGENT_SLUG, await writeAgentScaffold(preset));
  cacheSlot().v = null;
}

/** 内置头像显式删除后不复活;自定义头像和独立的记忆保持原样。 */
const avatarRemovedMarker = (slug: string): string => path.join(agentsDir(), slug, '.avatar-removed');

/** Arioso 逐字段升级:只替换原装文案,保留用户写过的人格、名字及所有配置。云端也复用此纯函数。 */
export function upgradeAriosoPersona(cur: NormalAgentDef): NormalAgentDef {
  const legacy = upgradeLegacyArioso(cur);
  const defaults = builtinDefaultsFor(legacy.slug);
  if (!defaults || legacy.slug === 'coding') return legacy;
  const plan = planBuiltinRefresh(legacy.slug, defaults, { ...legacy, soul: legacy.soul ?? null }, null);
  return plan ? { ...legacy, ...plan.replace } : legacy;
}

function upgradeLegacyArioso(cur: NormalAgentDef): NormalAgentDef {
  if (cur.slug !== DEFAULT_AGENT_SLUG) return cur;
  const old = LEGACY_PERSONAS[0];
  const preset = DEFAULT_AGENTS[0];
  const rebrand = (s = ''): string => s.split('Tangu Xyra').join('Tangu Arioso');
  return {
    ...cur,
    name: rebrand(cur.name) === old.name ? preset.name : cur.name,
    description: cur.description === old.description ? preset.description : cur.description,
    systemPrompt: rebrand(cur.systemPrompt).trim() === old.systemPrompt.trim() ? preset.systemPrompt : cur.systemPrompt,
    soul: rebrand(cur.soul).trim() === old.soul?.trim() ? preset.soul : cur.soul,
    version: cur.version === '1.0.0' && rebrand(cur.systemPrompt).trim() === old.systemPrompt.trim() ? preset.version! : cur.version,
  };
}

/** 旧内置身份按固定 slug 退出名册,不以历史提示词/用户配置作为例外。文件保留供历史会话读取。 */
export function isRetiredBuiltin(def: Pick<NormalAgentDef, 'slug'>): boolean {
  return RETIRED_BUILTIN_AGENT_SLUGS.includes(def.slug);
}

/** 用户排序优先;缺省按内置名册顺序,其后为用户创建的 agent。 */
export function sortAgentDefs(defs: NormalAgentDef[], order: string[]): NormalAgentDef[] {
  // 自带的 DSH 排在内置几位之后、Muse 之前(它不在 DEFAULT_AGENTS 里,见 DSH_AGENT_PRESET)
  const defaults = DEFAULT_AGENTS.map((a) => a.slug).flatMap((s) => (s === MUSE_AGENT_SLUG ? [DSH_AGENT_SLUG, s] : [s]));
  const rank = (slug: string): number => {
    const explicit = order.indexOf(slug);
    if (explicit >= 0) return explicit;
    const builtin = defaults.indexOf(slug);
    return order.length + (builtin >= 0 ? builtin : defaults.length);
  };
  return defs.sort((a, b) => rank(a.slug) - rank(b.slug) || a.name.localeCompare(b.name));
}

/** 思考档默认值 low → medium 的一次性迁移(09-19):只碰播种时写过 low 的两个内置 Agent(Arioso / Aria),磁盘上仍是 low 才翻。
 *  「用户特意选了 low」与「播种写下的 low」在磁盘上分不清,所以只翻这一次(独立标记文件);此后用户再调回 low 永久保留。
 *  用户自建的 Agent 不碰。 */
export async function migrateDefaultEffortOnce(): Promise<void> {
  const marker = path.join(agentsDir(), '.effort-medium-v1');
  if (existsSync(marker)) return;
  for (const slug of [DEFAULT_AGENT_SLUG, 'aria']) {
    const adir = path.join(agentsDir(), slug);
    if (!existsSync(path.join(adir, 'config.toml'))) continue;
    const cur = await parseAgentFolder(slug, adir);
    if (cur.thinkingLevel === 'low') {
      await fs.writeFile(path.join(adir, 'config.toml'), serializeAgentConfig({ ...cur, thinkingLevel: 'medium' }), 'utf-8');
      cacheSlot().v = null;
    }
  }
  await fs.writeFile(marker, new Date().toISOString(), 'utf-8');
}

/** 双语名字的一次性迁移:把 legacyAgentNames 算出的两个名字写进每个 agent 的 config.toml(内置、自建都算)。
 *  插在文件开头而不是 parse 再 serialize:手写的注释和白名单外的键原样留着;解析不了的文件不碰(读失败 ≠ 空)。 */
export async function migrateAgentNamesOnce(): Promise<void> {
  const marker = path.join(agentsDir(), '.agent-names-v1');
  if (existsSync(marker)) return;
  for (const e of await fs.readdir(agentsDir(), { withFileTypes: true })) {
    if (!e.isDirectory() || !isValidSlug(e.name)) continue;
    const file = path.join(agentsDir(), e.name, 'config.toml');
    const raw = await fs.readFile(file, 'utf-8').catch(() => null);
    if (raw === null) continue;
    let meta: Record<string, unknown>;
    try { meta = parseToml(raw) as Record<string, unknown>; } catch { continue; }
    if ('name_zh' in meta || 'name_en' in meta) continue; // 看键不看值:空串也在,再插一行就是重复键,整份 TOML 坏掉
    const { nameZh, nameEn } = parseAgentConfig(e.name, raw, '');
    await fs.writeFile(file, stringifyToml({ ...(nameZh ? { name_zh: nameZh } : {}), ...(nameEn ? { name_en: nameEn } : {}) }) + raw, 'utf-8');
  }
  await fs.writeFile(marker, new Date().toISOString(), 'utf-8');
  cacheSlot().v = null;
}

/** 内置人格迁移的旧版本会把默认 Agent 带到「个人副本」(xyra → xyra-personal),新版形象就不再是默认。
 *  已迁完的安装一次性改回:只改「默认正好是那批迁移的副本」的,用户自己选的别的 Agent 不动。
 *  读不到 / 解析不了迁移标记或 .meta.json 一律当「不知道」:不改、不写标记,下次启动再看。 */
export async function restoreBuiltinDefaultOnce(): Promise<void> {
  const root = agentsDir();
  const done = path.join(root, '.persona-default-v1');
  if (existsSync(done)) return;
  let record: unknown;
  try { record = JSON.parse(await fs.readFile(path.join(root, '.persona-v2'), 'utf-8')); } catch { return; }
  const items = (record as { version?: unknown; items?: unknown })?.items;
  if ((record as { version?: unknown })?.version !== 2 || !Array.isArray(items)) return;
  let raw: unknown;
  try { raw = JSON.parse(await fs.readFile(agentsMetaFile(), 'utf-8')); } catch (e: any) {
    if (e?.code !== 'ENOENT') return;
    raw = {}; // No preferences file: the default is already the built-in.
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const current = (raw as { defaultSlug?: unknown }).defaultSlug;
  const hit = items.find((i: any) => typeof i?.slug === 'string' && protectedPersona(i.slug) && typeof i?.id === 'string' && i.id !== i.slug && i.id === current);
  if (hit) {
    let cfg: Record<string, unknown>;
    try { cfg = parseToml(await fs.readFile(path.join(root, hit.slug, 'config.toml'), 'utf-8')) as Record<string, unknown>; } catch { return; }
    // A built-in the user switched off is not made the default; their copy stays.
    if (cfg.disabled !== true) await writeAgentsMeta({ defaultSlug: hit.slug });
  }
  await fs.writeFile(done, new Date().toISOString(), 'utf-8');
}

/** Aria/Recita/Muse 独立播种标记让已有安装也能获得新名册,
 *  此后尊重用户删除。Muse 的身份可见不代表开启后台功能。 */
async function seedDefaultAgentsOnce(): Promise<void> {
  mkdirSync(agentsDir(), { recursive: true });
  const marker = path.join(agentsDir(), '.seeded-personas-v1');
  const prior = await fs.readdir(agentsDir());
  // A fresh home needs no upgrade notice. Never mark an existing installation
  // as migrated based on an empty or failed config read.
  if (!prior.some(k => k === '.seeded' || k === '.seeded-personas-v1' || ['xyra','aria','recita','muse','coding'].includes(k))) {
    await fs.writeFile(path.join(agentsDir(), '.persona-v2'), 'new', { flag: 'wx' }).catch((e: any) => { if (e.code !== 'EEXIST') throw e; });
  }
  const arioso = DEFAULT_AGENTS[0];
  if (!existsSync(path.join(agentsDir(), '.seeded-personas-v1'))) await writeAgentScaffold(arioso);
  if (existsSync(path.join(agentsDir(), DEFAULT_AGENT_SLUG, 'config.toml'))) {
  const adir = path.join(agentsDir(), DEFAULT_AGENT_SLUG);
  const cur = await parseAgentFolder(DEFAULT_AGENT_SLUG, adir);
  const upgraded = upgradeLegacyArioso(cur);
  if (JSON.stringify(upgraded) !== JSON.stringify(cur)) {
    await fs.writeFile(path.join(adir, 'config.toml'), serializeAgentConfig(upgraded), 'utf-8');
    if (upgraded.soul !== cur.soul) await fs.writeFile(path.join(adir, 'SOUL.md'), upgraded.soul || '', 'utf-8');
  }
  }
  // Existing Coding folders stay addressable. Never recreate a deleted one.
  if (existsSync(path.join(agentsDir(), 'coding', 'config.toml'))) await refreshBuiltinTexts('coding');
  if (!existsSync(marker)) {
    for (const a of DEFAULT_AGENTS) {
      if (a.slug === MUSE_AGENT_SLUG) await ensureMuseAgent(legacyMusePrompt());
      else await writeAgentScaffold(a);
    }
    await fs.writeFile(marker, new Date().toISOString(), 'utf-8');
  }
  // 后台 Agent 关着时 Muse 的监督器不跑、ensureMuseAgent 也就不来:已有的 Muse 在这里照样升级(没改过的换新),
  // 否则配置页会把没动过的历届原装当成「你改过」来提示。删掉了的(没有 config.toml)不建回来。
  if (existsSync(path.join(agentsDir(), MUSE_AGENT_SLUG, 'config.toml'))) await refreshBuiltinTexts(MUSE_AGENT_SLUG);
  for (const slug of [DEFAULT_AGENT_SLUG, 'aria', 'recita']) await refreshBuiltinTexts(slug);
  await migrateDefaultEffortOnce();
  await migrateAgentNamesOnce();
  await restoreBuiltinDefaultOnce();
  const oldMarker = path.join(agentsDir(), '.seeded');
  if (!existsSync(oldMarker)) await fs.writeFile(oldMarker, new Date().toISOString(), 'utf-8');
}

async function dshInstallStatus(): Promise<boolean | undefined> {
  try {
    const { deps } = await import('../seams/runtime.js');
    if (!deps().profile.capabilities.hostExec) return false;
    const status = deps().engines?.list().find((engine) => engine.id === DSH_AGENT_SLUG)?.status;
    if (status === undefined) return undefined;
    return status !== 'not-installed';
  } catch {
    return undefined;
  }
}

const dshSeedMarker = (root: string) => path.join(root, '.seeded-dsh-v1');

async function recordDshPresetHandled(root: string): Promise<void> {
  await fs.writeFile(dshSeedMarker(root), new Date().toISOString(), { encoding: 'utf-8', flag: 'wx' })
    .catch((error) => { if (error?.code !== 'EEXIST') throw error; });
}

/** Once per account, on the first roster read that detects DSH. The marker preserves explicit deletions. */
async function seedDshAgentOnce(): Promise<void> {
  const root = agentsDir();
  const marker = dshSeedMarker(root);
  if (existsSync(marker)) return;
  await withAgentLock(DSH_AGENT_SLUG, async () => {
    if (existsSync(marker)) return;
    const dir = path.join(root, DSH_AGENT_SLUG);
    const config = path.join(dir, 'config.toml');
    if (isMultiAccount() && firstLink(root, marker, dir, config, path.join(dir, 'Library'), path.join(dir, 'SOUL.md'))) return;
    if (!existsSync(config)) await writeAgentScaffold(DSH_AGENT_PRESET);
    await recordDshPresetHandled(root);
    cacheSlot().v = null;
  });
}

/** 旧扁平 <slug>.md → <slug>/(config.toml + 空 SOUL.md);原文件留 .bak。幂等、非破坏。 */
export async function migrateFlatToFolder(slug: string): Promise<void> {
  const flat = path.join(agentsDir(), `${slug}.md`);
  if (!existsSync(flat)) return;
  const adir = path.join(agentsDir(), slug);
  if (existsSync(path.join(adir, 'config.toml'))) return; // 已迁移
  const def = parseAgentFile(slug, await fs.readFile(flat, 'utf-8'));
  mkdirSync(adir, { recursive: true });
  await fs.writeFile(path.join(adir, 'config.toml'), serializeAgentConfig(def), 'utf-8');
  if (!existsSync(path.join(adir, 'SOUL.md'))) await fs.writeFile(path.join(adir, 'SOUL.md'), '', 'utf-8');
  await fs.rename(flat, `${flat}.bak`).catch(() => { /* ignore */ });
}

async function migrateFlatAgentsOnce(): Promise<void> {
  let entries;
  try { entries = await fs.readdir(agentsDir(), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.endsWith('.md.bak')) continue;
    const slug = e.name.slice(0, -3);
    if (!isValidSlug(slug)) continue;
    await migrateFlatToFolder(slug).catch(() => { /* ignore */ });
  }
}

/** 一次性把旧全局 ~/.tangu/memory/* 复制进默认 agent(xyra)。复制非移动 → 可逆,旧目录留备份。幂等。 */
export async function migrateGlobalMemoryToXyra(): Promise<void> {
  const xyraDir = path.join(agentsDir(), DEFAULT_AGENT_SLUG);
  const xyraMem = path.join(xyraDir, 'MEMORY.md');
  if (existsSync(xyraMem)) return; // 已迁移(xyra 已有记忆)
  const oldDir = memoryDir();
  const oldMem = path.join(oldDir, 'MEMORY.md');
  const oldLog = path.join(oldDir, 'log');
  const oldMeta = path.join(oldDir, '.sync.json');
  if (!existsSync(oldMem) && !existsSync(oldLog)) return; // 全新装,无可迁移
  mkdirSync(xyraDir, { recursive: true });
  if (existsSync(oldMem)) await fs.copyFile(oldMem, xyraMem).catch(() => { /* ignore */ });
  if (existsSync(oldLog)) {
    const newLog = path.join(xyraDir, 'LOG');
    mkdirSync(newLog, { recursive: true });
    try {
      for (const f of await fs.readdir(oldLog)) {
        if (f.endsWith('.md')) await fs.copyFile(path.join(oldLog, f), path.join(newLog, f)).catch(() => { /* ignore */ });
      }
    } catch { /* ignore */ }
  }
  if (existsSync(oldMeta)) await fs.copyFile(oldMeta, path.join(xyraDir, '.sync.json')).catch(() => { /* ignore */ });
}

/** 首次缺失时播种 USER.md 模板(全局用户画像,供用户发现并填写)。 */
async function seedUserMdOnce(): Promise<void> {
  const f = userMdFile();
  // human/MEMORY.md 在了就不再播种:同步删掉了 USER.md 时补回模板,镜像会把模板当成「旧位置改过」并进人的本子
  if (existsSync(f) || existsSync(path.join(humanDir(), 'MEMORY.md'))) return;
  await fs.writeFile(f, USER_MD_TEMPLATE, 'utf-8');
}

/** 11-09:以前导入进 Agent 那一节的画像条目挪进导入自己的一节(幂等;账本读不懂就整个跳过)。只在本机引擎有 human/。 */
async function migrateImportedPortraitOnce(): Promise<void> {
  try {
    const { deps } = await import('../seams/runtime.js');
    if (!deps().profile.capabilities.hostExec) return;
    const { migrateImportedPortrait } = await import('../services/externalImport/index.js');
    const r = await migrateImportedPortrait();
    if (r.moved || r.skipped) console.log(`[import] portrait migration: moved ${r.moved}${r.skipped ? `, skipped (${r.skipped})` : ''}`);
  } catch (e) { console.warn('[import] portrait migration failed:', e instanceof Error ? e.message : e); }
}

const readyFlag = perAccount((): { checked: boolean } => ({ checked: false })); // 多账号模式每个账号各跑一次
/** 首次访问:迁移扁平 agent → 文件夹、播种默认 agent + USER.md、迁移旧全局记忆 → xyra。幂等、绝不抛。 */
async function ensureAgentsReady(): Promise<void> {
  if (readyFlag().checked) return;
  await publishFolders();
  if (readyFlag().checked) return;
  readyFlag().checked = true;
  try { mkdirSync(agentsDir(), { recursive: true }); } catch { /* ignore */ }
  await migrateFlatAgentsOnce().catch(() => { /* ignore */ });
  await seedDefaultAgentsOnce().catch(() => { /* ignore */ });
  await seedUserMdOnce().catch(() => { /* ignore */ });
  try { ensureHumanFolder(); } catch { /* ignore */ } // 在 USER.md 播种之后:新装机的模板也一起进 MEMORY.md
  try { await mirrorLegacyHuman(); } catch (e) { console.warn('[human mirror]', e instanceof Error ? e.message : e); } // 默认日历首次搬进 human/;离线时旧版改过的 USER.md 并进来
  await migrateImportedPortraitOnce();
  await migrateGlobalMemoryToXyra().catch(() => { /* ignore */ });
  await purgeExpiredWidgets().catch((e) => { console.warn('[widgets] purge failed:', e instanceof Error ? e.message : e); });
  cacheSlot().v = null;
}

/** 解析本 run 的 active agent slug:合法 slug 用之,否则回默认 agent(记忆/日志据此选文件夹)。 */
export function resolveActiveSlug(slug?: string): string {
  return slug && isValidSlug(slug) ? slug : DEFAULT_AGENT_SLUG;
}

// ── 全局 meta(列表顺序 + 默认 agent;~/.tangu/agents/.meta.json)──
export interface AgentsMeta { order: string[]; defaultSlug: string }
const agentsMetaFile = (): string => path.join(agentsDir(), '.meta.json');

export function normalizeAgentsMeta(meta: Partial<AgentsMeta>): AgentsMeta {
  return {
    // 分身(按形状认,见 contracts isStandInSlugShape)不进名册顺序、也不能当缺省 Agent:它们挂在本体下,由引擎在通道里换上。
    order: Array.isArray(meta?.order) ? meta.order.filter((slug) => typeof slug === 'string' && isValidSlug(slug) && !isRetiredBuiltin({ slug }) && !isStandInSlugShape(slug)) : [],
    defaultSlug: typeof meta?.defaultSlug === 'string' && isValidSlug(meta.defaultSlug) && !isRetiredBuiltin({ slug: meta.defaultSlug }) && !isStandInSlugShape(meta.defaultSlug)
      ? meta.defaultSlug : DEFAULT_AGENT_SLUG,
  };
}

export function readAgentsMeta(): AgentsMeta {
  try {
    const m = JSON.parse(readFileSync(agentsMetaFile(), 'utf8'));
    return normalizeAgentsMeta(m);
  } catch {
    return { order: [], defaultSlug: DEFAULT_AGENT_SLUG };
  }
}

export async function writeAgentsMeta(patch: Partial<AgentsMeta>): Promise<AgentsMeta> {
  const cur = readAgentsMeta();
  const next = normalizeAgentsMeta({
    order: Array.isArray(patch.order) ? patch.order.filter((s) => typeof s === 'string' && isValidSlug(s)) : cur.order,
    defaultSlug: patch.defaultSlug != null && isValidSlug(patch.defaultSlug) ? patch.defaultSlug : cur.defaultSlug,
  });
  mkdirSync(agentsDir(), { recursive: true });
  await atomicWriteText(agentsMetaFile(), JSON.stringify(next, null, 2));
  cacheSlot().v = null; // 顺序变 → 列表缓存失效
  return next;
}

async function roster(defs: NormalAgentDef[], dshInstalled: boolean | undefined): Promise<NormalAgentDef[]> {
  const visible = defs.filter(a => !a.standInOf);
  const dsh = visible.find(a => a.slug === DSH_AGENT_SLUG && a.engine === DSH_AGENT_SLUG);
  if (dshInstalled === false && dsh?.createdAt &&
      !await keepLocalScaffold(dsh.slug, stockDshConfig(dsh.createdAt), DSH_AGENT_PRESET.soul ?? '', { ignoreSyncShadows: true })) {
    visible.splice(visible.indexOf(dsh), 1);
  }
  const coding = visible.find(a => a.slug === 'coding');
  if (!coding || defs.some(a => a.standInOf === 'coding')) return visible;
  const stock = builtinAgentDef('coding')!;
  const raw = serializeAgentConfig({ ...stock, createdAt: coding.createdAt });
  return await keepLocalScaffold(coding.slug, raw, stock.soul!) ? visible : visible.filter(a => a !== coding);
}

export async function listAgents(): Promise<NormalAgentDef[]> {
  await ensureAgentsReady();
  const dshInstalled = await dshInstallStatus();
  if (dshInstalled) await seedDshAgentOnce().catch(() => { /* retry on the next roster read */ });
  const dir = agentsDir();
  const stamp = await dirStamp(dir);
  const cached = cacheSlot().v;
  if (cached && cached.stamp === stamp) return roster(cached.defs, dshInstalled); // Reapply visibility after installation changes.
  const defs: NormalAgentDef[] = [];
  let entries;
  try {
    if (isMultiAccount() && firstLink(dir)) throw new Error('linked agents folder'); // 多账号模式:agents/ 本身是软链 → 当空
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    cacheSlot().v = { stamp, defs };
    return defs;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const slug = e.name;
      if (!isValidSlug(slug)) continue;
      if (!existsSync(path.join(dir, slug, 'config.toml'))) continue;
      try { defs.push({ ...(await parseAgentFolder(slug, path.join(dir, slug))), libraryDir: libDirOf(slug) }); } catch { /* 跳过坏目录 */ }
    } else if (e.isFile() && e.name.endsWith('.md') && !e.name.endsWith('.md.bak')) {
      // 防御:遗留扁平(ensureAgentsReady 已迁移,正常到不了这)→ 迁移后读。
      const slug = e.name.slice(0, -3);
      if (!isValidSlug(slug)) continue;
      try { await migrateFlatToFolder(slug); defs.push({ ...(await parseAgentFolder(slug, path.join(dir, slug))), libraryDir: libDirOf(slug) }); } catch { /* ignore */ }
    }
  }
  // 按 meta.order 排(order 内按序在前,order 外按 name 在后)。
  const meta = readAgentsMeta();
  const visible = sortAgentDefs(defs.filter((a) => !isRetiredBuiltin(a)), meta.order);
  cacheSlot().v = { stamp, defs: visible };
  return roster(visible, dshInstalled);
}

/** 分身(11-09):listAgents 一律不列它们 —— 选择器 / 缺省 Agent / 名册 / 商店导出 / 委派目标都不该看见;要它们的(名册嵌套行、
 *  配置页「分身」一节、删本体时连带)走这里。bodySlug 缺省 = 全部分身。 */
/** 本体的分身目录:直接扫盘(按形状筛、再认 config.toml 的 stand_in_of)。trashAgent 用它 —— 不经 listAgents,那会顺手迁移遗留扁平文件。 */
async function standInDirsOf(bodySlug: string): Promise<string[]> {
  const names = await fs.readdir(agentsDir()).catch(() => [] as string[]);
  const out: string[] = [];
  for (const name of names) {
    if (!isStandInSlugShape(name) || !isValidSlug(name)) continue;
    const d = path.join(agentsDir(), name);
    if (!existsSync(path.join(d, 'config.toml'))) continue;
    const def = await parseAgentFolder(name, d).catch(() => null);
    if (def?.standInOf === bodySlug) out.push(d);
  }
  return out;
}

export async function listStandIns(bodySlug?: string): Promise<NormalAgentDef[]> {
  await listAgents();
  return (cacheSlot().v?.defs ?? []).filter((a) => !!a.standInOf && (!bodySlug || a.standInOf === bodySlug));
}

export async function getAgent(slug: string): Promise<NormalAgentDef | null> {
  if (!slug || !isValidSlug(slug)) return null;
  await ensureAgentsReady();
  const adir = path.join(agentsDir(), slug);
  if (existsSync(path.join(adir, 'config.toml'))) {
    try { return { ...(await parseAgentFolder(slug, adir)), libraryDir: libDirOf(slug) }; } catch { return null; }
  }
  // 遗留扁平:迁移后再读
  if (existsSync(path.join(agentsDir(), `${slug}.md`))) {
    try { await migrateFlatToFolder(slug); return { ...(await parseAgentFolder(slug, adir)), libraryDir: libDirOf(slug) }; } catch { return null; }
  }
  return null;
}

/**
 * saveAgent 的审批档哨兵:在按 slug 串行化的保存里**现读**磁盘上的审批档原样保留;该 slug 此刻不存在 → 空(跟随会话,
 * 与全新 create 同口径)。manage_agent 专用 —— 它传的若是自己先前读到的 existing.approvalMode,那次读取到落盘之间
 * 用户恰好在设置里把档从 full-auto 收紧成 readonly,模型这次更新就会把 full-auto 写回去(Codex 09-25 P1)。
 * Symbol:JSON 表达不了,HTTP 调用方传不进来。
 */
export const KEEP_APPROVAL_MODE: unique symbol = Symbol('tangu.keepApprovalMode');

/** 锁内现读发现该 agent 不在(mustExist 的保存 / patchAgent / 落盘那一刻 config.toml 已被锁外删掉)。
 *  路由据此回 404,不靠匹配报错文本;message 保持原样(manage_agent 把它原文回给模型)。 */
export class AgentNotFoundError extends Error {
  constructor(slug: string) {
    super(`agent not found: ${slug} (it was removed before the change could be saved)`);
    this.name = 'AgentNotFoundError';
  }
}

/** 锁内现读发现该 slug 已被占(mustNotExist 的保存:预读时还不在、落盘前冒出来一个同 slug 的)。路由据此回 409;
 *  message 保持原样(manage_agent 把它原文回给模型,测试按原文匹配)。 */
export class AgentExistsError extends Error {
  constructor(slug: string) {
    super(`agent already exists: ${slug} (it was created before your new agent could be saved). Nothing was saved; check it with action=list, then pass a different slug or call again to replace it.`);
    this.name = 'AgentExistsError';
  }
}

export interface SaveAgentInput {
  slug?: string;
  /** 现在显示的名字。两个名字都没提交时,它不同于已有的任一名字 = 改名(见 resolveAgentNames)。 */
  name: string;
  /** 缺省保留已有;'' = 清空(至少留一个名字)。 */
  nameZh?: string;
  nameEn?: string;
  namePref?: AgentNamePref;
  description?: string;
  model?: string;
  tools?: string[];
  enabledSkillIds?: string[] | null;
  enabledMcpServers?: string[] | null;
  thinkingLevel?: ThinkLevel;
  maxIterations?: number | null;
  /** KEEP_APPROVAL_MODE = 保留**保存那一刻**磁盘上的审批档(在按 slug 串行化的保存里现读),见下。 */
  approvalMode?: ApprovalMode | typeof KEEP_APPROVAL_MODE;
  systemPrompt: string;
  /** 人格(SOUL.md);缺省保留已有。 */
  soul?: string;
  /** 头像文件名(Library 内);缺省保留已有。 */
  avatar?: string;
  createdBy?: 'user' | 'agent' | 'system';
  /** 共用默认 Agent 记忆/日志;缺省保留已有。 */
  shareDefaultMemory?: boolean;
  /** 开启云同步(跨设备镜像);缺省保留已有。 */
  cloudSync?: boolean;
  /** 允许读用户活动日志;缺省保留已有。 */
  activityAccess?: boolean;
  /** 停用:从侧栏 / @ / 选择器 / 其他 Agent 的名册里收起,文件与记忆都留着;缺省保留已有。 */
  disabled?: boolean;
  /** 分身身份(只在新建时生效,建好后沿用磁盘上的,见 NormalAgentDef.standInOf)。 */
  standInOf?: string;
  standInChannel?: string;
  standInPeer?: string;
  /** 本体的分身设置;缺省保留已有。 */
  standInOff?: string[];
  standInLibrary?: string[];
  standInAgentMd?: boolean;
  /** 内置工具名单模式;null=清除(回到不限制),缺省保留已有。 */
  toolsMode?: 'allow' | 'deny' | null;
  /** 内置工具名单;null=清除,缺省保留已有。 */
  toolsList?: string[] | null;
  /** 由谁来跑:'' / 'tangu' = Tangu,否则必须在 AGENT_ENGINE_IDS 里;缺省保留已有。只有本机设置页能提交(路由层把远端 / 云端 / manage_agent 的剥掉)。 */
  engine?: string;
  /** 跑在外部引擎上时的缺省模型;'' = 清除,缺省保留已有。 */
  engineModel?: string;
  /** true = 该 slug 在保存那一刻(锁内现读)必须已存在,否则抛错不落盘 —— 调用方先读到了它、按「改已有的」
   *  请求的批准;这期间被删了就别悄悄新建一个(新建的审批档是空 = 跟随会话,比它原来的档宽)。 */
  mustExist?: boolean;
  /** true = 该 slug 在保存那一刻(锁内现读)必须**不存在**,否则抛错不落盘 —— 调用方先读到它不存在、按「新建」请求的批准
   *  (卡上写的是「new agent · 跟随会话档」);这期间冒出一个同 slug 的(可能是 full-auto)就别把指令写进去,让调用方重来。 */
  mustNotExist?: boolean;
}

/** existing + input → 完整 def 的合并语义(校验/裁剪/缺省保留已有字段)。纯函数:本地 saveAgent 与
 *  云端 cloudAgentStore 共用同一份,防两处合并规则漂移。 */
/** 保存时的 Agent 级轮数:低于下限清空并告警,**不 throw** —— saveAgentAvatar / ensureXyraDefaults / cloudSaveAgentAvatar
 *  都把磁盘上的旧值原样透传再存,抛错会让「上传头像」因一个不相干的旧值失败。显式拒绝在 routes/agents 与 manage_agent 两个入口做。 */
function clampAgentMaxIterations(slug: string, v: number | string | null | undefined): number | null {
  const n = typeof v === 'string' ? Number(v) : v; // REST 客户端可能传 "50":路由校验用 Number 放行、这里再按非数清空就成了静默丢值(Codex 09-13 #7)
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  if (n < AGENT_MAX_ITERATIONS_MIN) {
    console.warn(`[tangu] agent ${slug}: max_iterations=${n} 低于下限 ${AGENT_MAX_ITERATIONS_MIN},已清空(回落默认:不限轮数)`);
    return null;
  }
  return Math.floor(n);
}

/** 用户在这个 agent 的工具名单里关掉了 manage_harness(文档里写的「不想让它自己改笔记」的办法)。
 *  后台的两条直接写入(判官采纳提名、Muse 代收装备)都要让位:关掉工具不该变成「只有别人能替它写」。
 *  与运行期同一口径(toolRegistry / agentActivation:名单缺失当空 —— 手改或导入的 allow 缺名单 = 全禁,Codex 评审 10-04)。 */
export function agentNotesOff(def: Pick<NormalAgentDef, 'toolsMode' | 'toolsList'> | null | undefined): boolean {
  return !!def?.toolsMode && (def.toolsMode === 'deny') === (def.toolsList ?? []).includes('manage_harness');
}

/** 运行期取 Agent 定义的轮数上限:低于下限视为误设 → null 并告警。agentActivation / groupChat / automation 三处同口径
 *  (Codex 09-13 #3:只在激活处套下限,群聊和自动化仍会照跑磁盘上的 3);解析层 parseAgentConfig 仍忠实于磁盘值,UI 才看得见误设。 */
export function agentCapOf(def: Pick<NormalAgentDef, 'slug' | 'maxIterations'>): number | null {
  const v = def.maxIterations;
  if (v == null || !(v > 0)) return null;
  if (v < AGENT_MAX_ITERATIONS_MIN) {
    console.warn(`[tangu] agent ${def.slug}: config.toml max_iterations=${v} 低于下限 ${AGENT_MAX_ITERATIONS_MIN},忽略(回落默认:不限轮数)`);
    return null;
  }
  return v;
}

/** 算出落盘的三个名字字段 + name(唯一算 name 的地方)。只给了 name(老客户端、manage_agent、插件)时,改的是现在显示的那一格:
 *  显示的是英文名且新名字没汉字 → 英文名;显示的是中文名、或英文名放不下 → 中文名(什么字都能填);两格同名就一起改。
 *  提交了 namePref 的 name 只是客户端报的显示名,可能是读旧了的,不算改名(否则改偏好会把别处刚改的名字盖回去)。
 *  英文名只校验提交了的:磁盘上手写的旧值不能让换头像这类保存失败(同 clampAgentMaxIterations)。 */
function resolveAgentNames(existing: NormalAgentDef | null, input: SaveAgentInput): Pick<NormalAgentDef, 'name' | 'nameZh' | 'nameEn' | 'namePref'> {
  const clip = (v: unknown): string => String(v ?? '').trim().slice(0, 120);
  const given = clip(input.name);
  let nameZh = input.nameZh !== undefined ? clip(input.nameZh) : existing?.nameZh || '';
  let nameEn = input.nameEn !== undefined ? clip(input.nameEn) : existing?.nameEn || '';
  if (input.nameZh === undefined && input.nameEn === undefined && input.namePref === undefined && given && given !== nameZh && given !== nameEn) {
    const shownEn = existing?.name === nameEn;
    const toEn = shownEn && !hasHan(given);
    if (toEn) nameEn = given;
    if (!toEn || existing?.name === nameZh) nameZh = given;
  }
  if (input.nameEn !== undefined && hasHan(nameEn)) throw new Error('name_en must not contain Chinese characters');
  if (!nameZh && !nameEn) throw new Error('name required');
  const pref = input.namePref !== undefined ? input.namePref : existing?.namePref;
  const namePref = pref === 'zh' || pref === 'en' ? pref : undefined;
  // 跟随界面时引擎不知道界面语言:用客户端报的显示名,没报就留原值,都不是这两个名字才退回中文名
  const name = namePref === 'zh' ? nameZh || nameEn
    : namePref === 'en' ? nameEn || nameZh
      : [given, existing?.name].find((n) => n && (n === nameZh || n === nameEn)) || nameZh || nameEn;
  return { name, nameZh, nameEn, namePref };
}

/** 保存时的「由谁来跑」:空 / 'tangu' = Tangu(落盘省略);别的只收 AGENT_ENGINE_IDS,其余报错不落盘。 */
function normalizeAgentEngineInput(v: unknown): string | undefined {
  const e = String(v ?? '').trim();
  if (!e || e === 'tangu') return undefined;
  if (!isKnownAgentEngine(e)) throw new Error(`unsupported engine: ${e}`);
  return e;
}

export function buildAgentDef(slug: string, existing: NormalAgentDef | null, input: SaveAgentInput): NormalAgentDef {
  if (!isValidSlug(slug)) throw new Error('invalid slug');
  // systemPrompt 仅**新建**必填;更新已有 agent(含上传头像 saveAgentAvatar 走的就是这条)允许空/省略 → 保留原值。
  // 否则 systemPrompt 恰为空(或配置损坏读成空)的 agent 会被彻底锁死,连头像都改不了。
  if (!existing && !input.systemPrompt?.trim()) throw new Error('systemPrompt required');
  const def: NormalAgentDef = {
    slug,
    enabledSkillIds: input.enabledSkillIds === undefined ? existing?.enabledSkillIds : input.enabledSkillIds === null ? undefined : [...new Set(input.enabledSkillIds.filter((v) => typeof v === 'string' && v.trim()))].slice(0, 500),
    enabledMcpServers: input.enabledMcpServers === undefined ? existing?.enabledMcpServers : input.enabledMcpServers === null ? undefined : [...new Set(input.enabledMcpServers.filter((v) => typeof v === 'string' && v.trim()))].slice(0, 200),
    ...resolveAgentNames(existing, input),
    version: existing?.version || '1.0.0', // 保留原版本;新建默认 1.0.0
    description: (input.description || '').trim().slice(0, 300),
    model: (input.model || '').trim(),
    tools: Array.isArray(input.tools) ? input.tools.filter((t) => typeof t === 'string' && t.trim()).slice(0, 100) : [],
    thinkingLevel: THINK.includes(input.thinkingLevel as ThinkLevel) ? (input.thinkingLevel as ThinkLevel) : '',
    maxIterations: clampAgentMaxIterations(slug, input.maxIterations),
    approvalMode: input.approvalMode === KEEP_APPROVAL_MODE
      ? (existing?.approvalMode || '')
      : APPROVAL.includes(input.approvalMode as ApprovalMode) ? (input.approvalMode as ApprovalMode) : '',
    createdBy: existing?.createdBy || input.createdBy || 'user',
    createdAt: existing?.createdAt || new Date().toISOString(),
    systemPrompt: (input.systemPrompt != null ? String(input.systemPrompt) : existing?.systemPrompt || '').trim().slice(0, 100_000),
    soul: (input.soul != null ? String(input.soul) : existing?.soul || '').slice(0, 100_000),
    libraryOrder: existing?.libraryOrder || [],
    apps: existing?.apps,
    compaction: existing?.compaction,
    avatar: input.avatar !== undefined ? (input.avatar ? String(input.avatar) : undefined) : existing?.avatar,
    // 分身恒不共用默认记忆(存盘也关;运行时人设合并、resolveMemorySlug 各再兜一次)
    shareDefaultMemory: (existing?.standInOf || input.standInOf) ? false : input.shareDefaultMemory !== undefined ? input.shareDefaultMemory : existing?.shareDefaultMemory,
    cloudSync: input.cloudSync !== undefined ? input.cloudSync : existing?.cloudSync,
    activityAccess: input.activityAccess !== undefined ? input.activityAccess : existing?.activityAccess,
    disabled: (input.disabled !== undefined ? input.disabled : existing?.disabled) || undefined,
    // 分身身份建好就不变(existing 优先):设置页 / manage_agent 的保存改不了「它是谁的分身」
    standInOf: existing ? existing.standInOf : (input.standInOf && isValidSlug(input.standInOf) ? input.standInOf : undefined),
    standInChannel: existing ? existing.standInChannel : (input.standInChannel || undefined),
    standInPeer: existing ? existing.standInPeer : (input.standInPeer || undefined),
    standInOff: input.standInOff !== undefined
      ? [...new Set((Array.isArray(input.standInOff) ? input.standInOff : []).filter((t) => t === 'im' || t === 'plugin'))]
      : existing?.standInOff,
    standInLibrary: input.standInLibrary !== undefined
      ? [...new Set((Array.isArray(input.standInLibrary) ? input.standInLibrary : []).filter((t) => typeof t === 'string' && t.trim() && !t.includes('..') && !t.startsWith('/') && !t.includes('\\') && !isLibraryMemoryRel(t)))].slice(0, 200)
      : existing?.standInLibrary,
    standInAgentMd: (input.standInAgentMd !== undefined ? input.standInAgentMd : existing?.standInAgentMd) || undefined,
    engine: input.engine !== undefined ? normalizeAgentEngineInput(input.engine) : existing?.engine,
    engineModel: input.engineModel !== undefined ? (String(input.engineModel || '').trim().slice(0, 500) || undefined) : existing?.engineModel,
    toolsStrict: existing?.toolsStrict,
    toolsMode: input.toolsMode !== undefined
      ? (input.toolsMode === 'allow' || input.toolsMode === 'deny' ? input.toolsMode : undefined)
      : existing?.toolsMode,
    toolsList: input.toolsList !== undefined
      ? (Array.isArray(input.toolsList)
        ? input.toolsList.filter((t) => typeof t === 'string' && t.trim()).slice(0, 200)
        : undefined)
      : existing?.toolsList,
  };
  return def;
}

// 同 slug 的写串行化(进程内):读 existing → 合并 → 落盘 之间有 await,两次保存交错时后写的一方会用它读到的旧值
// 盖掉先写的一方(比如用户刚收紧的审批档)。KEEP_APPROVAL_MODE 的「现读」只有在这把锁里才算数。
// 删除 / 头像的读-改-写也排进同一条队(Codex 09-25 二轮 #3 #4):删除不入队 = 保存读到 existing 之后删掉、保存再把目录建回来
// (mustExist 形同虚设);头像在锁外读的旧快照(含审批档)会盖掉排在它前面的用户收紧。
const saveChains = new Map<string, Promise<unknown>>(); // 锁键(agentLockKey:slug,多账号模式带账号)-> 队尾

/** 把 fn 排进该 slug 的队。⚠️ fn 里绝不能再调 saveAgent / deleteAgent / saveAgentAvatar / deleteAgentAvatar(同 slug = 自己等自己,
 *  永久挂死)—— 要写就调 writeAgentLocked。入队前先 ensureAgentsReady(见 saveAgent 的注释)。 */
export function withAgentLock<T>(slug: string, fn: () => Promise<T>): Promise<T> {
  const key = agentLockKey(slug);
  const tail = saveChains.get(key) || Promise.resolve();
  const mine = tail.then(fn);
  const entry = mine.then(() => undefined, () => undefined);
  saveChains.set(key, entry);
  void entry.then(() => { if (saveChains.get(key) === entry) saveChains.delete(key); });
  return mine;
}

/** Agent 写锁的键:单人模式 = slug;多账号模式 = 账号 + slug(两个账号的同名 Agent 不互相排队)。 */
export function agentLockKey(slug: string): string {
  return isMultiAccount() ? `${requireAccountId('agent lock')}\u0000${slug}` : slug;
}

/** 锁内落盘(调用方已持有该 slug 的锁、existing 是锁内现读的)。基于已有 agent 的写不建目录:落盘那一刻它的 config.toml
 *  不在了(锁外的删除,如别的进程 / 手动删)就报错,绝不把删掉的 agent 写回来。 */
async function writeAgentLocked(slug: string, existing: NormalAgentDef | null, input: SaveAgentInput): Promise<NormalAgentDef> {
  if (input.mustExist && !existing) throw new AgentNotFoundError(slug);
  if (input.mustNotExist && existing) throw new AgentExistsError(slug);
  // `-standin-` 的形状只留给分身:同步规则只能按形状认分身(纯函数读不到 config.toml),普通 Agent 占了就会悄悄不上云。
  if (!existing && !input.standInOf && isStandInSlugShape(slug)) throw new Error(`"${slug}" is reserved for stand-ins (it contains "-standin-"); pick another id.`);
  const def = buildAgentDef(slug, existing, input);
  const adir = path.join(agentsDir(), slug);
  // 多账号模式:目标(agents/、Agent 文件夹、config.toml、SOUL.md)已存在且是软链 → 拒,不经它写到别处
  const linked = isMultiAccount() ? firstLink(agentsDir(), adir, path.join(adir, 'config.toml'), path.join(adir, 'SOUL.md')) : null;
  if (linked) throw new Error(`Refusing to write agent "${slug}": ${linked} is a symbolic link.`);
  // A missing/broken config is not a free stand-in ID. Never adopt a
  // directory that may still contain another contact's private history.
  if (!existing && input.standInOf) mkdirSync(adir);
  else if (!existing) mkdirSync(adir, { recursive: true });
  else if (!existsSync(path.join(adir, 'config.toml'))) throw new AgentNotFoundError(slug);
  await fs.writeFile(path.join(adir, 'config.toml'), serializeAgentConfig(def), 'utf-8');
  await fs.writeFile(path.join(adir, 'SOUL.md'), def.soul || '', 'utf-8');
  cacheSlot().v = null; // 失效缓存
  return def;
}

/** 新建/更新一个 agent(落盘 <slug>/config.toml + SOUL.md)。保留已有 createdAt/createdBy/libraryOrder,绝不动 MEMORY/LOG/Library。
 *  同 slug 的调用按到达顺序串行(读-合并-写整段在锁内)。 */
export async function saveAgent(input: SaveAgentInput): Promise<NormalAgentDef> {
  const slug = input.slug && isValidSlug(input.slug) ? input.slug : slugify(input.name);
  // 首访播种在入队之前跑完，避免初始化经 getAgent 重入同一把锁。
  await ensureAgentsReady();
  return withAgentLock(slug, async () => writeAgentLocked(slug, await getAgent(slug), input));
}

/** 字段级补丁:undefined = 未提交 → 保留该 agent 现有的值;null 对 maxIterations / enabledSkillIds / enabledMcpServers /
 *  toolsMode / toolsList 仍是「清除」(同 SaveAgentInput)。 */
export type AgentPatch = Partial<Omit<SaveAgentInput, 'slug' | 'mustExist' | 'mustNotExist'>>;

/** cur + 补丁 → 完整的 SaveAgentInput:未提交的字段逐个取 cur 的值(buildAgentDef 对 description / model / tools / thinkingLevel /
 *  maxIterations 是整量覆盖,省略 = 清空,所以得显式带上)。avatar / createdBy 不填 —— buildAgentDef 本就按它自己读到的 existing 保留。
 *  纯函数,cur 从哪来由调用方负责:只有**锁内现读**的 cur 才不会把并发写回去(本地 patchAgent、云端 cloudPatchAgent 都在锁里调它)。 */
export function mergeAgentPatch(cur: NormalAgentDef, patch: AgentPatch): SaveAgentInput {
  const pick = <K extends keyof AgentPatch>(k: K, fallback: AgentPatch[K]): AgentPatch[K] => (patch[k] !== undefined ? patch[k] : fallback);
  return {
    ...patch,
    slug: cur.slug,
    name: pick('name', cur.name) as string,
    description: pick('description', cur.description),
    model: pick('model', cur.model),
    tools: pick('tools', cur.tools),
    enabledSkillIds: pick('enabledSkillIds', cur.enabledSkillIds),
    enabledMcpServers: pick('enabledMcpServers', cur.enabledMcpServers),
    thinkingLevel: pick('thinkingLevel', cur.thinkingLevel || undefined),
    maxIterations: pick('maxIterations', cur.maxIterations),
    approvalMode: pick('approvalMode', cur.approvalMode),
    systemPrompt: pick('systemPrompt', cur.systemPrompt) as string,
    soul: pick('soul', cur.soul),
    shareDefaultMemory: pick('shareDefaultMemory', cur.shareDefaultMemory),
    cloudSync: pick('cloudSync', cur.cloudSync),
    activityAccess: pick('activityAccess', cur.activityAccess),
    disabled: pick('disabled', cur.disabled),
    toolsMode: pick('toolsMode', cur.toolsMode),
    toolsList: pick('toolsList', cur.toolsList),
  };
}

/**
 * 改一个**已有** agent 的部分字段:读现值 → 合并 → 落盘整段在该 slug 的队里,只有 fields 里提交了的字段会变。
 * 旧口径(设置页 PATCH、manage_agent update)在锁外先读 cur、再把 cur 的每个未提交字段(含审批档)显式写回 ——
 * 读到写之间用户收紧的审批档 / 收窄的工具名单被这份旧快照盖回去;期间被删的 agent 被这次保存建回来。
 * - 审批档没提交 → KEEP_APPROVAL_MODE(锁内现读现留),永远不从调用方的快照里取。
 * - 恒 mustExist:锁内读不到(已被删)→ AgentNotFoundError,不新建。patch 一个不存在的 agent 就是新建,那该走 saveAgent。
 * - fields 可以是函数:拿锁内现读的 cur 做守卫(manage_agent 的人格主权 / 不许自降轮数),抛错 = 什么都不写。
 * 入队前先 ensureAgentsReady(同 saveAgent:首访播种会给 xyra 存头像,放锁里 = 自己等自己)。
 */
export async function patchAgent(slug: string, fields: AgentPatch | ((cur: NormalAgentDef) => AgentPatch)): Promise<NormalAgentDef> {
  if (!isValidSlug(slug)) throw new AgentNotFoundError(slug);
  await ensureAgentsReady();
  return withAgentLock(slug, async () => {
    const cur = await getAgent(slug);
    if (!cur) throw new AgentNotFoundError(slug);
    const patch = typeof fields === 'function' ? fields(cur) : fields;
    return writeAgentLocked(slug, cur, {
      ...mergeAgentPatch(cur, patch),
      approvalMode: patch.approvalMode !== undefined ? patch.approvalMode : KEEP_APPROVAL_MODE,
      mustExist: true,
      mustNotExist: false,
    });
  });
}

/** 为什么删不了(卸载确认框据此只给关闭):默认 Agent(内置 xyra 与用户设的默认,同桌面名册「删除」置灰的口径)/
 *  启用中的 Muse(supervisor 会自愈重建,删了也白删且丢记忆)。 */
export function agentUndeletableReason(slug: string): 'invalid' | 'default' | 'muse' | null {
  if (!isValidSlug(slug)) return 'invalid';
  if (slug === DEFAULT_AGENT_SLUG || slug === readAgentsMeta().defaultSlug) return 'default';
  if (slug === MUSE_AGENT_SLUG) {
    try { if (loadSpecialAgentsConfig().muse.enabled) return 'muse'; } catch { /* 配置读失败不阻删 */ }
  }
  return null;
}
const agentDeletable = (slug: string): boolean => !agentUndeletableReason(slug);

/** 删除 Agent = 挪进回收站(trashAgent)。从名册、侧栏消失,30 天内可恢复;私聊、团队、自动化那几样由 services/agentUninstall 一起处理。 */
export async function deleteAgent(slug: string): Promise<boolean> {
  return (await trashAgent(slug)).ok;
}

/** 整个目录(定义、记忆、Library)连同遗留的扁平 `<slug>.md` 挪进 `<tanguHome>/trash/`(扁平留在原地,下次启动会被迁回来)。
 *  默认 Agent / 启用中的 Muse 拒删,文件原样不动。本来就不在 → ok 且没有条目。
 *  record:false = 同步发现别处删了它,云端已经删过,别再记(会误删之后同名新建的)。alsoTrash = 一起进同一条的(只剩它一人的团队)。 */
export async function trashAgent(slug: string, opts: { record?: boolean; alsoTrash?: Array<{ path: string; role: string }> } = {}): Promise<{ ok: boolean; entry?: TrashEntry }> {
  if (!agentDeletable(slug)) return { ok: false };
  await ensureAgentsReady(); // 与 saveAgent 同理:入队前跑完首访播种
  return withAgentLock(slug, async () => {
    const root = agentsDir();
    const dir = path.join(root, slug);
    let undo = (): void => {};
    try {
      const own = await parseAgentFolder(slug, dir).catch(() => null);
      const name = own?.name || slug;
      // A user-created or imported DSH can be deleted before the engine is first detected.
      if (slug === DSH_AGENT_SLUG && own && existsSync(path.join(dir, 'config.toml'))) await recordDshPresetHandled(root);
      // 删本体 = 它的分身一起进同一条回收站(恢复时一起回来);删分身不碰本体。分身只在本机,不记同步删除。
      const standIns = own && !own.standInOf && existsSync(path.join(dir, 'config.toml')) ? (await standInDirsOf(slug)).map((p) => ({ path: p, role: 'standin' })) : [];
      if (opts.record !== false && !own?.standInOf) undo = recordAgentRemoval(slug); // 影子跟着目录走,不先记一笔,下次同步会从云端整份拉回来
      const entry = await moveToTrash({ kind: 'agent', ref: slug, name, paths: [{ path: dir, role: 'dir' }, { path: path.join(agentsDir(), `${slug}.md`), role: 'flat' }, ...standIns, ...(opts.alsoTrash ?? [])] });
      cacheSlot().v = null;
      return entry ? { ok: true, entry } : { ok: true };
    } catch {
      // 没挪走(config.toml 还在)就撤掉这次的记录:不然下次同步会删云端、再把本地没动过的文件当成别处删了一起删掉
      if (existsSync(path.join(dir, 'config.toml'))) try { undo(); } catch { /* ignore */ }
      return { ok: false };
    }
  });
}

/** 恢复之后名册重读(目录是回收站挪回来的,不经 saveAgent)。 */
export function invalidateAgentCache(): void { cacheSlot().v = null; }

// ── 头像(存进该 agent 的 Library/,config.avatar 引用;≤1MB)。常量导出供云端 cloudAgentStore 共用。──
export const AVATAR_MIME_EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
};
export const AVATAR_EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};
export const AVATAR_MAX_BYTES = 1_048_576; // 1MB

/** 写头像进 <slug>/Library/avatar.<ext> 并更新 config.avatar;校验类型/大小;返回文件名。base64 容许带 data: 前缀。 */
export async function saveAgentAvatar(slug: string, base64: string, mimeType: string): Promise<string> {
  if (!isValidSlug(slug)) throw new Error('invalid slug');
  const ext = AVATAR_MIME_EXT[String(mimeType).toLowerCase()];
  if (!ext) throw new Error('unsupported image type (png/jpeg/gif/webp only)');
  const raw = base64.includes(',') && base64.trimStart().startsWith('data:') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const buf = Buffer.from(raw, 'base64');
  if (!buf.length) throw new Error('empty image');
  if (buf.length > AVATAR_MAX_BYTES) throw new Error('image too large (max 1MB)');
  await ensureAgentsReady();
  // 读-写整段在该 slug 的队里(Codex 09-25 二轮 #3 #4):旧口径锁外读 cur、再把 cur 的每个字段(含审批档)经 saveAgent 写回 ——
  // 排在它前面的用户收紧(full-auto → readonly)会被这份旧快照盖回去;期间被删的 agent,mkdir Library 就把目录建回来了。
  return withAgentLock(slug, async () => {
    const cur = await getAgent(slug);
    if (!cur) throw new Error('agent not found');
    const adir = path.join(agentsDir(), slug);
    const libDir = path.join(adir, 'Library');
    // getAgent 读完到这里之间,agent 可能被锁外删掉(别的进程 / 手动删):递归 mkdir 会把 <slug>/Library 连同 <slug>/ 建回来,
    // 留下只有头像的孤儿目录(Codex 09-25 三轮 #8)。所以先复查 config.toml,再**非递归**建 Library —— <slug>/ 不在就 ENOENT,
    // 绝不替它建。
    if (!existsSync(path.join(adir, 'config.toml'))) throw new Error('agent not found');
    try {
      mkdirSync(libDir);
    } catch (e: any) {
      if (e?.code === 'ENOENT') throw new Error('agent not found');
      if (e?.code !== 'EEXIST') throw e;
    }
    // 删旧 avatar.*(避免不同扩展名堆积)
    try {
      for (const f of await fs.readdir(libDir)) {
        if ((f === BUILTIN_AVATAR_FILENAME && cur.avatar === f) || /^avatar\.(png|jpe?g|gif|webp)$/i.test(f)) await fs.rm(path.join(libDir, f), { force: true }).catch(() => { /* ignore */ });
      }
    } catch { /* ignore */ }
    const filename = uploadedAvatarName(slug, ext, buf);
    const file = path.join(libDir, filename);
    await fs.writeFile(file, buf);
    try {
      await writeAgentLocked(slug, cur, { ...keepAgentFields(cur), avatar: filename });
    } catch (e) {
      // 写头像的同时 agent 被锁外删掉了(删到一半、我们刚写进 Library):收走刚写的头像,空了的 Library / <slug>/ 一并去掉。
      // 只删自己写的文件与**空**目录(rmdir 不递归,非空就留着)—— 绝不 rm -rf。
      if (!existsSync(path.join(adir, 'config.toml'))) {
        await fs.rm(file, { force: true }).catch(() => { /* ignore */ });
        await fs.rmdir(libDir).catch(() => { /* 非空 / 已不在 */ });
        await fs.rmdir(adir).catch(() => { /* 非空 / 已不在 */ });
      }
      throw e;
    }
    if (hasBuiltinAgentAvatar(slug)) await fs.rm(avatarRemovedMarker(slug), { force: true });
    return filename;
  });
}

/** 只改头像时写回的其余字段:全部取**锁内现读**的 cur(buildAgentDef 对 description / model / tools 等是整量覆盖,省略 = 清空,
 *  所以得显式带上);审批档用 KEEP_APPROVAL_MODE —— 头像操作永远不写审批档,只留落盘那一刻磁盘上的值。 */
function keepAgentFields(cur: NormalAgentDef): SaveAgentInput {
  return {
    slug: cur.slug, name: cur.name, description: cur.description, model: cur.model, tools: cur.tools,
    thinkingLevel: cur.thinkingLevel, maxIterations: cur.maxIterations, approvalMode: KEEP_APPROVAL_MODE,
    systemPrompt: cur.systemPrompt, soul: cur.soul, createdBy: cur.createdBy,
  };
}

// A missing file can represent a virtual preset. An unreadable file cannot.
export async function resolveAgentAvatar(cur: NormalAgentDef, data: Buffer | null) {
  if (!cur.avatar) return null;
  if (cur.avatar === 'avatar.jpg' && (!data || isLegacyBuiltinAvatar(cur.slug, data))) {
    const stock = builtinAgentDef(cur.slug);
    if (stock && hasCurrentPersona(cur, stock)) return builtinAgentAvatar(cur.slug);
    if (!data) return legacyAgentAvatar(cur.slug).catch(() => null);
  }
  if (!data) return cur.avatar === BUILTIN_AVATAR_FILENAME ? builtinAgentAvatar(cur.slug) : null;
  const ext = (cur.avatar.split('.').pop() || '').toLowerCase();
  return { data, mimeType: AVATAR_EXT_MIME[ext] || 'application/octet-stream' };
}

/** 读头像二进制 + mime;无则 null。 */
export async function readAgentAvatar(slug: string): Promise<{ data: Buffer; mimeType: string } | null> {
  if (!isValidSlug(slug)) return null;
  const cur = await getAgent(slug);
  if (!cur?.avatar) return null;
  const rel = cur.avatar.includes('/') ? cur.avatar : path.join('Library', cur.avatar);
  try {
    return resolveAgentAvatar(cur, await fs.readFile(path.join(agentsDir(), slug, rel)));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? resolveAgentAvatar(cur, null) : null;
  }
}

/** 删除头像:移除 Library/avatar.* 并清空 config.avatar(保留其余字段)。无头像时也按成功返回。 */
export async function deleteAgentAvatar(slug: string): Promise<boolean> {
  if (!isValidSlug(slug)) throw new Error('invalid slug');
  await ensureAgentsReady(); // 同 saveAgentAvatar:读-写整段入队,首访播种先在锁外跑完
  return withAgentLock(slug, async () => {
    const cur = await getAgent(slug);
    if (!cur) throw new Error('agent not found');
    const libDir = path.join(agentsDir(), slug, 'Library');
    try {
      for (const f of await fs.readdir(libDir)) {
        if ((f === BUILTIN_AVATAR_FILENAME && cur.avatar === f) || /^avatar\.(png|jpe?g|gif|webp)$/i.test(f)) await fs.rm(path.join(libDir, f), { force: true }).catch(() => { /* ignore */ });
      }
    } catch { /* 目录不存在 → 无文件可删 */ }
    await writeAgentLocked(slug, cur, { ...keepAgentFields(cur), avatar: '' });
    // 内置头像均尊重用户显式删除。
    if (hasBuiltinAgentAvatar(slug)) {
      await fs.writeFile(avatarRemovedMarker(slug), new Date().toISOString(), 'utf-8').catch(() => { /* ignore */ });
    }
    return true;
  });
}

// ── Library 文件管理(通用参考资料 + avatar)。设置面板增删改查;Agent 经文件工具读写同一目录。──
const LIBRARY_TEXT_EXTS = new Set([
  'md', 'markdown', 'txt', 'text', 'json', 'jsonl', 'toml', 'yaml', 'yml', 'csv', 'tsv',
  'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'log',
  'ini', 'env', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'rb', 'php', 'sql',
]);
const LIBRARY_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', pdf: 'application/pdf',
};
const LIBRARY_MAX_BYTES = 5 * 1024 * 1024; // 5MB,与云端 tangu_agent_files 对齐
const extOf = (name: string): string => (name.split('.').pop() || '').toLowerCase();
// ponytail: isBinary 按扩展名白名单判定,非内容嗅探;够用,要更准再嗅探首字节 NUL
const isTextExt = (name: string): boolean => LIBRARY_TEXT_EXTS.has(extOf(name));

/** 文件名消毒:仅收 basename、拒空/含路径分隔/点穿越/超长。防路径穿越。 */
export function sanitizeLibraryName(name: string): string {
  const n = String(name || '').trim();
  if (!n || n.length > 255) throw new Error('invalid file name');
  if (n.includes('/') || n.includes('\\') || n.includes('\0') || n.includes('..')) throw new Error('invalid file name');
  if (path.basename(n) !== n) throw new Error('invalid file name');
  return n;
}

export function libDirOf(slug: string): string {
  if (!isValidSlug(slug)) throw new Error('invalid slug');
  return path.join(agentsDir(), slug, 'Library');
}

export interface LibraryFileMeta { name: string; size: number; isBinary: boolean; mtimeMs: number }

/** Library 的真实根目录;远端请求(P0 第三轮,Codex 评审 P2)另要求它真的住在这个 Agent 的目录里 —— 用户可以把 Library 链到别处
 *  (本机界面照旧可读),但那样一来远端经本端点就能列 / 读链过去的任意目录。不满足 / 不存在 → null。 */
async function libraryRoot(dir: string, remote: boolean): Promise<string | null> {
  try {
    const realDir = await fs.realpath(dir);
    if (remote) {
      const realAgent = await fs.realpath(path.dirname(dir));
      const rel = path.relative(realAgent, realDir);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    }
    return realDir;
  } catch { return null; }
}
const within = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

export async function listLibraryFiles(slug: string, opts: { remote?: boolean } = {}): Promise<LibraryFileMeta[]> {
  const dir = libDirOf(slug);
  const root = await libraryRoot(dir, !!opts.remote);
  if (!root) return [];
  let names: string[];
  try { names = await fs.readdir(root); } catch { return []; }
  const out: LibraryFileMeta[] = [];
  for (const name of names) {
    try {
      const p = path.join(root, name);
      // 远端只列真实路径仍在 Library 里、且不是凭据的条目(软链出去的只露名字和大小也不给)。
      if (opts.remote) { const real = await fs.realpath(p); if (!within(real, root) || credentialReadTarget(real)) continue; }
      const st = await fs.stat(p);
      if (!st.isFile()) continue;
      out.push({ name, size: st.size, isBinary: !isTextExt(name), mtimeMs: Math.floor(st.mtimeMs) });
    } catch { /* ignore */ }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export async function readLibraryFile(slug: string, name: string, opts: { remote?: boolean } = {}): Promise<{ name: string; isBinary: boolean; content?: string; dataBase64?: string; mimeType?: string } | null> {
  const dir = libDirOf(slug);
  const safe = sanitizeLibraryName(name);
  // realpath 钳制(P0 第三轮 E9,同 workspace 读路由的 insideWorkspace):Library 里的软链可以指向任何地方(auth.json、别的 Agent 的
  // 私有文件),本端点对远端开放 —— 真实路径必须仍在这个 Agent 的 Library 之内,且不是凭据文件(C4)。不满足一律按「不存在」回,不泄露存在性。
  // 先打开、读完再复核(Codex 复审 P1):先查后读留着换链窗口(查的时候 Library 在家,读的时候已被换成外链)。读的是 fd,
  // 复核按**读完之后**的路径重新解析 —— 它得仍在 Library(远端:Library 仍在 Agent 目录)里、不是凭据,且与 fd 是同一个文件(dev + ino);
  // 换过去再换回来也骗不过:路径解析到的是原文件,身份对不上刚读的那个。
  // Linux 另按内核给的 fd 真实路径(/proc/self/fd/N)判,与路径解析无关、不再有窗口。⚠️ 残余(macOS / Windows,Node 没有 openat /
  // F_GETPATH):能在 realpath 与 stat 之间把 Library 来回换三次的攻击者仍可能读到外部文件 —— 这要求能反复改名 agents/<slug>/Library
  // 本身,远程污点 run 的结构化写工具做不到(只有批准过的 shell,而批准 = 同意,D1),本机恶意进程本就读得到那些文件。
  let fh: import('node:fs/promises').FileHandle | undefined;
  try {
    fh = await fs.open(path.join(dir, safe), 'r');
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const buf = await fh.readFile();
    const root = await libraryRoot(dir, !!opts.remote);
    if (!root) return null;
    const real = await fs.realpath(path.join(root, safe));
    if (!within(real, root) || credentialReadTarget(real)) return null;
    const now = await fs.stat(real);
    if (now.dev !== st.dev || now.ino !== st.ino) return null;
    if (process.platform === 'linux') {
      const kernelPath = await fs.readlink(`/proc/self/fd/${fh.fd}`).catch(() => null); // 没挂 /proc 的环境退回上面的路径复核
      if (kernelPath !== null && (!within(kernelPath, root) || credentialReadTarget(kernelPath))) return null;
    }
    if (isTextExt(safe)) return { name: safe, isBinary: false, content: buf.toString('utf8') };
    return { name: safe, isBinary: true, dataBase64: buf.toString('base64'), mimeType: LIBRARY_MIME_BY_EXT[extOf(safe)] || 'application/octet-stream' };
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

export async function writeLibraryFile(slug: string, name: string, body: { content?: string; dataBase64?: string; isBinary?: boolean }): Promise<{ name: string }> {
  const dir = libDirOf(slug);
  const safe = sanitizeLibraryName(name);
  const buf = body.isBinary
    ? Buffer.from(String(body.dataBase64 || '').replace(/^data:[^,]*,/, ''), 'base64')
    : Buffer.from(String(body.content ?? ''), 'utf8');
  if (buf.length > LIBRARY_MAX_BYTES) throw new Error('file too large (max 5MB)');
  mkdirSync(dir, { recursive: true });
  await fs.writeFile(path.join(dir, safe), buf);
  return { name: safe };
}

export async function deleteLibraryFile(slug: string, name: string): Promise<void> {
  const dir = libDirOf(slug);
  const safe = sanitizeLibraryName(name);
  await fs.rm(path.join(dir, safe), { force: true });
}
