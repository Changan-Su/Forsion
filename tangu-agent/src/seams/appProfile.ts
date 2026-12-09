/**
 * 接缝①:AppProfile —— 每个 app/部署一份的装载声明(G1/G2)。
 * 工厂见 src/profiles/(aiStudio=云端多租户、tangu=本地/standalone);装配进 TanguDeps.profile。
 *   microserver:createAiStudioProfile()
 *   standalone/TUI:createTanguProfile({ sandboxMode, … })
 *   worker:createAiStudioProfile({ appId: cfg.appId, historian: false, … })
 */
import { deps } from './runtime.js';
import type { ToolProvider } from '../tools/toolRegistry.js';
import type { Preset } from '../core/presetTable.js';

export interface PromptSectionCtx {
  amadeusWorkRoot?: string;
  execMode: 'sandbox' | 'host';
  amadeusVault?: import('../core/amadeusVault.js').RunAmadeusVault;
  cwd?: string;
  /** host:用户显式添加的额外工作文件夹(绝对路径),已并入可写根,环境段据此告知模型。 */
  extraRoots?: string[];
  /** 本会话是否经消息通道(微信等)转发——通道端只渲染纯文本,回复风格段据此分裁。 */
  channelSession?: boolean;
  /** 工作预设:'coding' 时陪伴式指引(记忆日志/浏览器/笔记)退场;'chat' 时指引换 CHAT_MEMORY_GUIDANCE、
   *  环境段换 chat 变体——都与 core/presetTable.ts 的工具面保持一致。 */
  preset?: Preset;
  /** sandbox 模式下 run_python/pip_install 是否实际注册(profile.features.sandbox)。
   *  显式 false 时环境段不得提及代码执行——提示词与工具面必须一致,否则模型会
   *  反复宣称「现在执行脚本」却发不出调用而死循环。未传视为 true(既有调用点零影响)。 */
  sandboxExec?: boolean;
  /** 用户关了「让 Agent 记住你」:记忆指引退场(remember 不在工具表里)。缺省 = 开,段落逐字节不变。 */
  memoryOff?: boolean;
  /** 用户关了「搜索和引用过去的对话」:过去会话那几句退场(search_sessions / read_session 不在工具表里)。 */
  pastSessionsOff?: boolean;
}

/**
 * 系统提示静态段(G4),按插入位置分组(保持与原内联文本相同的段落顺序):
 *   guidance    在「用户长期记忆」段之后、技能段之前(记忆与日志使用指引);
 *   environment 在技能段之后(host=本地执行环境;sandbox=文件输出位置 + 执行效率)。
 */
export interface PromptSections {
  guidance: string[];
  environment: string[];
}

export interface AppProfile {
  /** 取代硬编码的 'ai-studio'(会话/沙箱/资产作用域)。 */
  appId: string;
  displayName: string;
  defaultModelId?: string;
  /** 代码执行后端:docker 沙箱 / 无(禁 exec 类工具)。 */
  sandboxMode: 'docker' | 'none';
  features: {
    sandbox: boolean;
    webSearch: boolean;
    historian: boolean;
    customTools: boolean;
  };
  /** 能力门禁(红线④):未声明 hostExec 的 app,agent_config.execMode='host' 一律强制回 sandbox。 */
  capabilities: {
    hostExec: boolean;
    /** 群聊编排(多轮 LLM,成员以 DONE 自决收场 + 主持人总结),纯编排无 host 访问 → 可 per-app 覆盖授予。 */
    groupChat: boolean;
    memory: boolean;
    log: boolean;
  };
  /** 'all'=全部内置工具(零行为变化基线);string[]=内置白名单。providers=app 自带工具(随 G3 生效)。 */
  toolLoadout: {
    builtins: 'all' | string[];
    providers?: ToolProvider[];
  };
  /** 系统提示静态段按 profile 装载(G4)。 */
  promptSections(ctx: PromptSectionCtx): PromptSections;
}

/**
 * 单个 app 对基线(ai-studio)的覆盖声明。来源:checked-in 文件(appProfiles.config.ts)
 * 与 DB 表 app_profile_overrides(admin panel 可改),DB 覆盖文件覆盖基线,逐字段。
 *
 * ⚠️ 故意**不含** hostExec / historian / sandboxMode / providers —— 这些是部署级强制字段,
 * 绝不可经覆盖授予(红线:云端永不可拿 host-exec)。合并时一律取基线值。
 * capabilities.groupChat 是例外:纯编排无 host 访问,**可** per-app 授予(云端 app opt-in 群聊)。
 */
export interface AppProfileOverride {
  /** false → 该 app 被路由拒绝(等同未知 app,400)。缺省 true。 */
  enabled?: boolean;
  displayName?: string;
  /** null/'' 清空(回落基线默认);string 设为该模型。 */
  defaultModelId?: string | null;
  /** 'all' 或内置工具白名单(未知名在合并时丢弃);缺省=继承基线。 */
  toolBuiltins?: 'all' | string[];
  capabilities?: { memory?: boolean; log?: boolean; groupChat?: boolean };
  features?: { webSearch?: boolean; customTools?: boolean; sandbox?: boolean };
  /** 整段替换默认 guidance(`promptSections().guidance`);缺省=继承。 */
  promptGuidance?: string[];
  /** 按 execMode 整段替换默认 environment;云端恒 sandbox,故只 .sandbox 生效。 */
  promptEnvironment?: { sandbox?: string[]; host?: string[] };
}

/**
 * 按 app_id 解析 profile。装配期 configureTangu 已建 ProfileStore(基线⊕文件⊕DB 快照),
 * 故走快照同步解析:缺省 appId → 基线 app;有快照条目 → 返回;无 → null(路由侧 400)。
 * 无 store 的退路(理论上不触发,configureTangu 恒建)保留旧单 profile 语义。
 */
export function resolveProfile(appId?: string | null): AppProfile | null {
  return deps().profileStore.resolve(appId);
}
