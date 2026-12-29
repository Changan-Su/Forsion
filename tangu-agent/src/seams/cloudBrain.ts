/**
 * 接缝②:CloudBrainServices —— 云端共享大脑(LLM / 用户 / 记忆 / 资产 / 搜索 / 存储 / 模型)。
 *
 * 两个实现:
 *   - microserver:forsionSeams 进程内直连 server/src/services/*(零行为变化)
 *   - standalone:httpBrain 调云端 /api/brain/*(持 forsion_token)
 *
 * core 只通过本接口访问大脑,不再硬 import 任何 Forsion service。
 */
import type {
  AgentModel,
  AgentUser,
  ChatMessage,
  ResolvedModel,
  SkillRecord,
  CustomToolRecord,
  ListFilter,
  ThinkingLevel,
  Tool,
  ToolCall,
  AppendMemoryResult,
} from '../core/types.js';
import type { VideoModel, VideoParams, VideoQuote } from '../contracts/videoTickets.js';

// ── LLM 子接口(签名对齐 server/src/services/llmService 的三个导出)─────────────
export interface BuildPayloadOpts {
  model: AgentModel;
  apiModelId: string;
  messages: ChatMessage[];
  projectSource?: string;
  /** 记账归因(api_usage_logs.project_source),与提示词分层解耦:后台任务(压缩/Historian)传 appId
   *  归进应用桶而 projectSource 留空保持指令干净。缺省时云端盖印回退 projectSource。 */
  usageSource?: string;
  /** Opaque key for personal usage analytics, sent only to the Forsion billing relay. */
  usageSessionKey?: string;
  /** 客户端面标识 `<desktop|web|mobile>/<版本>`(api_usage_logs.client,与 projectSource 正交)。
   *  来自 run 的 input.client(已过 /agent/runs 的白名单闸);runtime 接缝会让压缩/Historian/vision/
   *  子代理等派生调用自动继承。仅无用户 run 来源的服务端定时任务保持为空。 */
  client?: string;
  /** 后台调用属于哪个 agent:随包的传 slug,自建的(含和内置重名的)传 `custom`。只有 super 回合要传;发出去的值由 httpBrain 经 hostedBackgroundAgent 换成内置 slug 或 `custom`,
   *  直连面忽略。 */
  backgroundAgent?: string;
  temperature?: number;
  maxTokens?: number;
  tools?: Tool[];
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
  attachments?: any[];
  thinkingLevel?: ThinkingLevel;
  /** Fast 档(会话键 fast):直连 provider 的 fastTiers 列了这个模型时上 wire(Codex 订阅 / 官方 OpenAI / 官方 Anthropic,见 multiBrain)。
   *  'ultra' = 极速档,只对 ultrafastTiers 列了的模型(官方 OpenAI astra / 6.1-sol)生效,其余按 Fast。托管面忽略。 */
  fast?: boolean | 'ultra';
  stream?: boolean;
  /** 缓存路由键(传 sessionId):OpenAI 官方 API 的 prompt_cache_key,同会话请求粘到同一推理机提升前缀缓存命中。 */
  cacheKey?: string;
  /** 翻译请求(正文 AI 的 translate 动作带):原文 + 目标语言(自由文本)。云端的机器翻译模型(model_type='mt',
   *  百炼 qwen-mt 那一类)只收一条待翻译的消息,服务端据此另装请求体;普通模型忽略它,照常用 messages。 */
  translate?: { text: string; target: string };
  /** 运行中的 agent slug(B4② 实验载体)。TANGU_CACHE_KEY_SCOPE='agent' 时直连面据此把缓存路由键
   *  改成 agent+模型 维度(resolveCacheKey);缺省档忽略它;httpBrain 不把它发给托管面。 */
  agentId?: string;
  /** 当前 run id(B4① 实验载体)。直连 Responses 客户端据此把 Codex 的粘性路由态按 run 存,绝不跨 run;
   *  缺省档与托管面都忽略它。 */
  runId?: string;
  /** GPT-5 系可见正文详略(Responses 直连才上 wire;coding 预设传 'low' 对齐 codex 模型默认)。 */
  verbosity?: 'low' | 'medium' | 'high';
  /** 思考摘要开关(Responses 直连):'none'=不生成摘要(headless/bench 省输出;UI 将看不到思考过程)。缺省=auto。 */
  reasoningSummary?: 'none';
  /** run 的 abort 信号。托管面的 build-payload 是一次真实 HTTP 上传(带图时 body 可达数 MB),
   *  不接 signal 则用户点「停」停不掉它,且客户端只能干等固定超时。直连面忽略此字段。 */
  signal?: AbortSignal;
}

export interface StreamResult {
  content: string;
  /** The display text includes private values restored from the provider's placeholders. */
  restoredText?: true;
  reasoning: string;
  toolCalls: ToolCall[];
  /** cached_tokens/cache_write_tokens:prompt 缓存命中/写入量(provider 上报,brain 归一化;未上报为 0/缺省)。
   *  cache_write_long_tokens:写入里长档(Claude 1h / GPT-5.6+ 12h)那部分,server #209 起给出,计费接缝按它分档。
   *  reasoning_tokens:completion 里的隐藏思考量(Responses output_tokens_details;计量拆账用)。 */
  usage: { prompt_tokens: number; prompt_estimated?: boolean; completion_tokens: number; cached_tokens?: number; cache_write_tokens?: number; cache_write_long_tokens?: number; reasoning_tokens?: number };
  finishReason?: string;
  /** A direct provider stream reached EOF without a terminal event. */
  streamEndedEarly?: true;
  /** Responses 协议的原始 output items(reasoning/message/function_call,按输出序):agentLoop 把它挂到
   *  该轮 assistant 消息(仅 in-memory),下一轮原样回灌以维持 reasoning 延续性(OpenAI:函数调用续轮
   *  必须带回 reasoning items,store:false 时靠 encrypted_content)。其他协议缺省 undefined。 */
  outputItems?: any[];
}

export interface StreamOpts {
  /** Strict local Chat Completions requests must not leave the selected endpoint. */
  rejectRedirects?: boolean;
  apiKey: string;
  baseUrl: string;
  payload: any;
  /** speechDelta preserves placeholders when the display delta contains restored values. */
  onToken?: (delta: string, speechDelta?: string) => void;
  /** 一段正文写完。Responses 的一次回复可以有好几段,段间没有换行,onToken 看不出边界。目前只有直连 Responses 会报。 */
  onTextPart?: () => void;
  onReasoning?: (delta: string) => void;
  onToolCallDelta?: (info: {
    id: string;
    name: string;
    argsLen: number;
    args: string;
    argsDelta: string;
  }) => void;
  /** 响应头已到达(请求体上传完毕、上游/服务端已受理),早于首帧。agentLoop 据此拆分「上传」与「等首帧」两段耗时。 */
  onResponseStart?: () => void;
  /** 托管面的提示帧(`t:'notice'`)。目前只有 model_fallback:请求的模型已被 admin 停用,服务端改用了 to(按 to 计费)。 */
  onNotice?: (notice: { kind: string; from?: string; to?: string; toName?: string }) => void;
  signal?: AbortSignal;
  /** 模型 provider:anthropic/claude 时 server 侧走原生 /v1/messages;httpBrain 路径由 brain-api 自行解析,可省略。 */
  provider?: string;
  /** 发给模型前脱敏(llm/outboundMask.ts):记录归到哪个会话;不传 = 后台调用,只记不报。 */
  maskScope?: string;
  /** 这一轮发出前遮住了哪些值(不含原值)。action = warn 时是「找到了、原样发出」。 */
  onMasked?: (hits: Array<{ kind: string; ph: string; head: string; len: number }>, action: 'mask' | 'warn' | 'block') => void;
}

export interface LlmBrain {
  resolveModelAndKey(modelId: string): Promise<ResolvedModel>;
  buildProviderPayload(opts: BuildPayloadOpts): Promise<any>;
  streamProviderCompletion(opts: StreamOpts): Promise<StreamResult>;
  /** 上游报凭证失效时强制续期,返回新 key;该模型的凭证续不了(API key、托管面)返回 null。仅订阅登录的直连 provider 实现。 */
  refreshModelKey?(modelId: string): Promise<string | null>;
  /**
   * FIM(fill-in-the-middle,按光标前后文补中间;行内补全用,2026-10-26+)。无系统提示、无消息包装:prefix / suffix 原样交给
   * 模型,返回的 content 是模型原文。帧与计费同 streamProviderCompletion(httpBrain 走云端 /api/brain/llm/fim-stream)。
   * 可选:老 brain 没有 = 不支持。模型 / 服务端做不了 FIM → 抛 fimUnsupportedError()(`.code === 'fim_unsupported'`)。
   */
  fimCompletion?(opts: FimCompletionOpts): Promise<StreamResult>;
}

export interface FimCompletionOpts {
  modelId: string;
  prefix: string;
  suffix?: string;
  maxTokens?: number;
  stop?: string[];
  client?: string;
  /** 用量归属(记账的应用来源;httpBrain 上云时作 projectSource)。 */
  usageSource?: string;
  signal?: AbortSignal;
  onToken?: (delta: string) => void;
}

export const FIM_UNSUPPORTED = 'fim_unsupported';
/** 模型 / 服务端 / brain 做不了 FIM:统一的错误形状(message 与 code 都是 'fim_unsupported')。 */
export function fimUnsupportedError(): Error & { code: string } {
  return Object.assign(new Error(FIM_UNSUPPORTED), { code: FIM_UNSUPPORTED });
}
export const isFimUnsupported = (e: unknown): boolean => (e as any)?.code === FIM_UNSUPPORTED;

// ── 其余子接口 ──────────────────────────────────────────────────────────────
export interface UsersBrain {
  getUserById(id: string): Promise<AgentUser | null>;
}

export interface MemoryBrain {
  /** Optional local structured memory API. All operations inherit the trusted active
   * agent scope; callers cannot select another agent via model-generated arguments. */
  getMemorySnapshot?(userId: string): Promise<import('../services/memoryRepository.js').MemorySnapshot>;
  commitMemory?(userId: string, proposal: import('../services/memoryRepository.js').MemoryCommit): Promise<import('../services/memoryRepository.js').MemorySnapshot>;
  mutateMemory?(userId: string, mutation: import('../services/memoryRepository.js').MemoryMutation): Promise<import('../services/memoryRepository.js').MemorySnapshot>;
  listMemoryRevisions?(userId: string): Promise<import('../services/memoryRepository.js').MemoryRevision[]>;
  restoreMemoryRevision?(userId: string, version: string, expectedVersion: string, signal?: AbortSignal): Promise<import('../services/memoryRepository.js').MemorySnapshot>;
  /** 记忆分层(11-09):常驻 + 详情 + 归档的视图,和这份记忆在本机的目录(记用量、写详情用)。只有本机文件后端有;没有 = 只有常驻。 */
  getMemoryLayers?(userId: string): Promise<import('../services/agentMemoryLayers.js').AgentLayers & { baseDir: string }>;
  getMemory(userId: string, opts?: { signal?: AbortSignal }): Promise<{ content: string; updatedAt: any }>;
  appendMemoryEntry(
    userId: string,
    text: string,
    opts?: { dedup?: boolean; cap?: number; signal?: AbortSignal },
  ): Promise<AppendMemoryResult>;
  /** 整体覆盖用户长期记忆(读-改-写:Historian 据现有记忆做增量或修订)。可选——旧 brain 未实现时调用方降级为 append。 */
  setMemory?(userId: string, content: string, opts?: { signal?: AbortSignal }): Promise<{ content: string; updatedAt: any }>;
  appendLogEntry(
    userId: string,
    text: string,
    opts?: { date?: string; time?: string; signal?: AbortSignal },
  ): Promise<{ date: string; time: string }>;
  getLog(userId: string, date?: string, opts?: { signal?: AbortSignal }): Promise<{ date: string; content: string; updatedAt: any }>;
}

export interface AssetsBrain {
  getSkill(id: string, forUser?: string): Promise<SkillRecord | null>;
  getSkillPackage?(userId: string, id: string): Promise<{ files: { path: string; base64: string }[] } | null>;
  listCustomTools(filter?: ListFilter): Promise<CustomToolRecord[]>;
  listForcedCustomTools(appId?: string): Promise<CustomToolRecord[]>;
  /** 技能目录(桌面/TUI 的技能面板用)。可选:旧版云端未实现时调用方降级空列表。 */
  listSkills?(filter?: ListFilter): Promise<SkillRecord[]>;
  /**
   * 上传/更新「请求者自己的」技能到云端(本地技能上云;owner 隔离,private,绝不进市场)。
   * 可选:旧版云端 404 → httpBrain 抛「云端版本过旧」;进程内实现需显式 userId。
   */
  upsertUserSkill?(
    userId: string,
    skill: { id?: string; name: string; description?: string; content: string; category?: string; icon?: string },
  ): Promise<{ id: string }>;
  /** 删除自己的云端技能(他人/全局 → false)。可选,同上。 */
  deleteUserSkill?(userId: string, id: string): Promise<boolean>;
}

export interface WebSearchContext {
  userId: string;
  modelId?: string;
  appId: string;
  client?: string;
  signal?: AbortSignal;
}

export interface SearchBrain {
  /** 返回 { provider, text, results } 或字符串(见 ai-studio webSearchService.runSearch)。 */
  runSearch(query: string, maxResults: number, context?: WebSearchContext): Promise<any>;
  /** 按文字搜图。可选:老云端 / 没接的宿主没有;有没有可用的源看 canSearchImages。 */
  searchImages?(query: string, maxResults: number, context?: WebSearchContext): Promise<{ provider: string; images: ImageSearchHit[] }>;
  /** 现在有没有能搜图的源(配了 Key 且没停用)。引擎每个 run 起点问一次,决定给不给 image_search。 */
  canSearchImages?(): Promise<boolean>;
}

/** 一张搜到的图。imageUrl / thumbnailUrl 是搜索服务的临时外链(DeepSeek 7 天后失效),originalUrl 是原站地址(不保证能打开)。 */
export interface ImageSearchHit {
  title: string;
  pageUrl: string;
  site?: string;
  date?: string;
  alt?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  originalUrl?: string;
}

/** 模型目录(admin 列表用)。 */
export interface ModelsBrain {
  listGlobalModels(...args: any[]): Promise<any[]>;
  /** Live local engine-plugin sources; no credentials and no fixed catalog mutation. */
  listPluginModels?(): Promise<AgentModel[]>;
  /**
   * 本地直连 provider 列表(BYO-key,桌面/TUI 模型选择器用;绝不含 apiKey,baseUrl 仅供 UI 展示)。
   * 可选:仅 standalone 的 multiBrain 实现;forsionSeams/httpBrain 不实现 → 调用方跳过。
   */
  listDirectProviders?(): Array<{ providerId: string; protocol?: string; baseUrl?: string; modelIds?: string[]; imageModelIds?: string[]; videoModelIds?: string[]; ttsModelIds?: string[]; noVisionModelIds?: string[]; fastTiers?: Record<string, string>; ultrafastTiers?: Record<string, string> }>;
  /**
   * modelId 是否命中本地直连 provider(`<providerId>/<模型>` 或 modelIds 精确匹配)。
   * 可选:仅 standalone 的 multiBrain 实现。agentLoop 据此在云端不可达(未登录 Forsion)时
   * 对 BYOK/订阅模型降级放行(用户探针/计费本就 no-op),云端部署无此方法 → 行为不变。
   */
  hasDirectModel?(modelId: string): boolean;
  /**
   * modelId 所属直连 provider 的额度 / 余额(输入框上下文环弹层用);不是直连模型、或该来源查不到 → null。
   * 可选:仅 standalone 的 multiBrain 实现。口径见 llm/providerQuota.ts。
   */
  providerQuota?(modelId: string): Promise<import('../contracts/clientTypes.js').ProviderQuota | null>;
  /**
   * 按应用过滤的模型列表(遵守 Forsion admin「应用模型配置」project_model_configs)。
   * 可选:旧版云端/brain 未实现 → 调用方回退 listGlobalModels。
   * 语义:project 无配置行 → 等价全局列表(优雅降级);有配置行 → 严格遵守。
   * 附带 admin 的 app 级槽默认(对话/辅助 LLM(background)/生图/图像识别;旧云端缺字段 → null,
   * 客户端按各自回退链降级)。
   * 错误处理与 listGlobalModels 同款:httpBrain 对网络/旧契约降级全 null(TUI 依赖不抛;
   * 空列表真相由调用方探针补全),进程内实现可抛(调用方捕获)。
   */
  listModelsForProject?(projectId: string): Promise<{
    models: any[];
    defaultModelId: string | null;
    backgroundModelId?: string | null;
    imageModelId?: string | null;
    /** 辅助模型 · 图像识别槽(主模型无原生视觉时的兜底;空 = 不启用)。 */
    asrModelId?: string | null;
    fileTranscriptionModelId?: string | null;
    visionModelId?: string | null;
    /** 云端的实时语音通话模型(不在 models 里;apiModelId = 上游模型名,客户端按它分音色家族)。老云端不给 = 没有云端通话。 */
    realtimeModel?: { id: string; name: string; apiModelId?: string | null; defaultVoice?: string } | null;
    /** 后台给这个应用定的朗读默认模型与音色;没定 = 不默认开朗读。 */
    ttsModelId?: string | null;
    ttsVoice?: string | null;
    /** 云端的机器翻译模型(百炼 qwen-mt 那一类;不在 models 里 —— 它们不能聊天)。老云端不给 = 没有。 */
    translateModels?: Array<{ id: string; name: string; provider?: string; apiModelId?: string | null }>;
    /** 云端的朗读模型(不在 models 里 —— 它们只合成语音;桌面「语音朗读」的模型框列它们)。老云端不给 = 没有。 */
    ttsModels?: Array<{ id: string; name: string; apiModelId?: string | null }>;
    /** 云端的补全(FIM)模型:只做补全的不在 models 里;标了 FIM 协议的聊天模型两边都在。客户端「补全」模型槽列它们。老云端不给 = 没有。 */
    fimModels?: Array<{ id: string; name: string; provider?: string; apiModelId?: string | null }>;
    /** 这次目录是真读到了,还是被降级填的空?未实现此字段的实现留 undefined(调用方回落长度启发式)。
     *  空列表有两种成因(未登录/断网 vs admin 真没授权),分不清就会把掉线用户支去设置页空等。 */
    reachable?: boolean;
  }>;
}

/**
 * 工作区存储:microserver 走 Penzor 云空间(cloudStorageService),standalone 走本地 FS。
 * 方法形态对齐 fileWorkspace 现用的 cloudStorageService 子集(返回结构沿用,故 any)。
 */
export interface StorageBrain {
  listDirectory(parentId: string | null, userId: string, appId: string, filters?: any): Promise<any[]>;
  createDirectory(userId: string, appId: string, parentId: string, name: string): Promise<any>;
  getFileContent(fileId: string, userId: string): Promise<{ content: Buffer; mimeType: string }>;
  updateFileContent(fileId: string, userId: string, content: Buffer | string): Promise<void>;
  uploadFile(
    userId: string,
    appId: string,
    parentId: string,
    name: string,
    content: Buffer | string,
    mimeType: string,
    // 对应 cloudStorageService.uploadFile 第 7 参 autoRename(默认 true:重名自动改名)。
    // 调用方(fileWorkspace)恒传 false（先 listDirectory 查重命中走 updateFileContent，
    // 故 uploadFile 只用于全新文件）。勿误名为 isDeleted —— 接到 is_deleted 会把上传文件标删、悄悄丢快照。
    autoRename?: boolean,
  ): Promise<any>;
  deleteItem(...args: any[]): Promise<any>;
}

/**
 * Tangu 每-agent 云文件镜像(Phase 2):跨设备同步(agentFileSync 读写)+ 云端运行水合共用。
 * 一行 = 一个 agent 的一个文件(config.toml/SOUL.md/MEMORY.md/LOG/<date>.md/Library/*),哨兵
 * slug '__user__'(USER.md) / '__meta__'(.meta.json)。文本内联,二进制 base64。可选:旧云端 404 → 调用方降级。
 */
/** seq/hash 为 2026-07 起的三方对账升级字段;旧云端缺省 → 客户端回退 mtime-LWW(全部 optional 保双向兼容)。 */
export interface AgentFileMeta { relPath: string; mtimeMs: number; size: number; isBinary: boolean; deleted: boolean; seq?: number; hash?: string | null }
export interface AgentFileContent { content?: string; contentBase64?: string; isBinary: boolean; mtimeMs: number; deleted: boolean; seq?: number; hash?: string | null }
export interface AgentFilePutBody {
  content?: string; contentBase64?: string; isBinary: boolean; size: number; mtimeMs: number; deviceId?: string;
  /** CAS 票据:0=仅创建;>0=期望当前 seq。不符 → httpBrain 抛 AgentFileConflictError。缺省 = 旧 mtime-LWW。 */
  baseSeq?: number;
}
/** paths = 服务端回带的、它认识的可选路径族('human' = agent 文件夹里的 HUMAN.md;'human-folder' = 人的文件夹 __human__ 整个槽位;'widget-data' = 小组件的记录 WidgetData/<id>/data.db;'settings' = 随账号走的设置文件 __human__ 槽位里的 Settings/<name>.db)。老服务端不回带 → 那一族本次不同步(推上去只会 400)。
 *  反方向同理:客户端请求清单时声明自己认识哪些族,服务端只对声明了的客户端列出那些文件(老客户端见到不认识的路径会判整次同步失败)。 */
/** legacy:这个账号还有谁在用人的资料的旧位置(目前只有 'user-md' = 云端 USER.md);服务端没说 = 不知道。legacySeenAt:最后一次见到旧客户端(毫秒)。 */
/** agentArchive:这个账号云端的 Agent 数据进了存档(老账号 B,2026-11-06);有它就不再碰任何 Agent,只同步 human/。
 *  只有声明了 agent-archive 的客户端拿得到;没声明的旧客户端在已存档账号上整轮收到 410。 */
export type AgentManifest = Array<{ slug: string; files: AgentFileMeta[] }> & { paths?: string[]; legacy?: string[]; legacySeenAt?: number | null; agentArchive?: { state: string; at: number | null } };
export interface AgentFilesBrain {
  getManifest(userId: string, opts?: { signal?: AbortSignal }): Promise<AgentManifest>;
  getFile(userId: string, slug: string, relPath: string, opts?: { signal?: AbortSignal }): Promise<AgentFileContent | null>;
  putFile(userId: string, slug: string, relPath: string, body: AgentFilePutBody, opts?: { signal?: AbortSignal }): Promise<{ mtimeMs: number; seq?: number; hash?: string | null }>;
  deleteFile(userId: string, slug: string, relPath: string, mtimeMs: number, deviceId?: string, baseSeq?: number, opts?: { signal?: AbortSignal }): Promise<void>;
}

/** agent 文件 CAS 条件写失败(409)。info.seq=0 = 服务端已无 live 行;content 仅文本 live 行携带。 */
export class AgentFileConflictError extends Error {
  constructor(readonly info: { code: string; seq: number; hash: string | null; mtimeMs: number; deleted: boolean; content?: string | null }) {
    super(`agent file conflict (${info.code}, seq=${info.seq})`);
    this.name = 'AgentFileConflictError';
  }
}

/**
 * 云端运行水合(Phase 2,B):云端 worker 的 `~/.tangu/agents/` 是空的,getAgent(本地 FS)拿不到人格 →
 * 经此从云端 tangu_agent_files 读 config.toml+SOUL.md 组装 def(人格/模型/库顺序),agentLoop 兜底用之。
 * 可选:旧云端/纯本地未注入 → agentLoop 回落今天行为(无 per-agent 人格)。
 */
export interface AgentsBrain {
  getAgent(userId: string, slug: string): Promise<import('../agents/agentRegistry.js').NormalAgentDef | null>;
}

/** 文生图(generate_image 用)。managed:调云端 /v1/images;direct:调 provider 自有 /images/generations。 */
export interface ImageGenRequest {
  model: string; // 图像模型 id(managed=Forsion model id;direct=apiModelId 或 <providerId>/<model>)
  prompt: string;
  size?: string; // 规范尺寸 '1:1'|'2:3'|'3:2'|'16:9'|'9:16' 或 'WxH';缺省 '1:1'
  n?: number;
  transparentBackground?: boolean;
  /** 渲染档位(OpenAI 图像 API 里这个字段就叫 quality,没有 effort):'low'|'medium'|'high'|'xhigh'|'max'|'auto'。
   *  'xhigh'/'max' 仅 gpt-image-2.5+ 有,档位直接换算成 output_tokens(实测 low 425 → xhigh 1650)。
   *  ⚠️不传就不发这个字段 —— 让上游用自己的缺省,别在这里替用户选贵档。 */
  quality?: string;
  outputFormat?: 'png' | 'gif';
  frameCount?: number;
  frameDurationMs?: number;
  complexity?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

/** Fields shared by the hosted JSON, direct JSON and direct multipart image requests. */
export function imageOutputFields(req: ImageGenRequest) {
  return {
    ...(req.outputFormat ? { output_format: req.outputFormat } : {}),
    ...(req.outputFormat === 'gif' && req.frameCount !== undefined ? { frame_count: req.frameCount } : {}),
    ...(req.outputFormat === 'gif' && req.frameDurationMs !== undefined ? { frame_duration_ms: req.frameDurationMs } : {}),
    ...(req.complexity ? { complexity: req.complexity } : {}),
  };
}
export interface ImageGenResult {
  /** `mime` must describe the bytes: Seedream answers JPEG even when everything else is PNG, and edit_image
   *  later re-validates attachment bytes against their declared type — a JPEG labelled PNG fails there. */
  images: Array<{ b64: string; mime: string }>;
  /** Hosted result receipt. Acknowledge only after saving/displaying all returned images. */
  delivery?: { id: string; receipt: string };
}

/** Image type from the first bytes of a base64 payload (PNG / JPEG / WebP / GIF); unknown → PNG, the old default. */
export function imageMimeOf(b64: string): string {
  const head = Buffer.from(b64.slice(0, 24), 'base64');
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (head.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  return 'image/png';
}
export interface ImageEditRequest extends ImageGenRequest {
  /** Inline source images; never model-supplied file paths or fetched URLs. */
  images: Array<{ b64: string; mime: string }>;
}
export interface ImagesBrain {
  generate(req: ImageGenRequest): Promise<ImageGenResult>;
  edit?(req: ImageEditRequest): Promise<ImageGenResult>;
  listPending?(): Promise<Array<{ id: string; state: string; receipt?: string; model: string; prompt: string; createdAt: string }>>;
  recover?(id: string, signal?: AbortSignal): Promise<ImageGenResult>;
  acknowledge?(delivery: NonNullable<ImageGenResult['delivery']>): Promise<void>;
}

/** 视频。一次拍摄(shoot)= 一张单子的一次开拍,里面按条数有几条片子;单子状态与落盘在 services/videoTickets.ts,这里只管跟厂商 / 云端说话。 */
export interface VideoShootRequest {
  /** 由单子 id + 第几次开拍导出,同一次点击重试时不变:云端据此只收一次。 */
  requestId: string;
  /** 云端报价 id;自带 Key 的模型没有。 */
  quoteId: string | null;
  params: VideoParams;
  prompt: string;
  /** PNG / JPEG / WebP 的 data URL。只在真要把片子交出去时才读(每张可能十几 MB,轮询用不着)。 */
  frames(): Promise<{ first?: string; last?: string }>;
  /** 云端:马上要交(true,落库以后才发)/ 确定没连上、没交出去(false)。没交过的才能不问云端直接取消。 */
  sending?(on: boolean): Promise<void>;
}
export interface VideoShootClip {
  index: number;
  /** submitting = 正在交给没有幂等键的厂商:这一刻断了就不知道对方收没收,之后一律不重发。 */
  state: 'queued' | 'submitting' | 'running' | 'ready' | 'failed' | 'cancelled';
  /** 厂商任务号(只有直连用)。 */
  taskId?: string;
  submittingAt?: number;
  startedAt?: string;
  error?: { code: string; message: string };
  /** 成片下载地址,临时的,每次查都可能换。云端的带字节数和校验值。 */
  video?: { url: string; bytes?: number; sha256?: string };
}
export interface VideoShoot {
  /** 云端任务号;直连没有。 */
  jobId?: string;
  clips: VideoShootClip[];
}
/** 开拍被拒(什么都没拍、没扣)。quote = 云端顺手给的新报价。 */
export class VideoRefusedError extends Error {
  constructor(readonly code: string, message: string, readonly quote?: VideoQuote) { super(message); this.name = 'VideoRefusedError'; }
}
export interface VideosBrain {
  models(signal?: AbortSignal): Promise<{ models: VideoModel[]; defaultModelId: string | null }>;
  quote(params: Partial<VideoParams> & { model: string }, signal?: AbortSignal): Promise<VideoQuote>;
  /**
   * 把这次拍摄往前推一步:还没交的交出去、交了的查一次状态。可以反复调(断网、引擎重启后接着调),同一次拍摄不会付两次钱。
   * prior = 上一次的结果,null = 还没有回音。save 必须落了库才返回;它抛错(别的进程抢先改了)就不许再往外发。
   */
  advance(req: VideoShootRequest, prior: VideoShoot | null, save: (shoot: VideoShoot) => Promise<void>): Promise<VideoShoot>;
  /** 还没开拍的取消掉;已经在拍的不动。 */
  cancel(req: Pick<VideoShootRequest, 'params'>, shoot: VideoShoot): Promise<VideoShoot>;
}

/** 语音合成(朗读按钮/自动朗读用)。direct:调 provider 自有 OpenAI 兼容 /audio/speech;没命中直连的走 Forsion 云端 /api/brain/tts。 */
export interface SpeechRequest {
  model: string; // TTS 模型 id(direct=apiModelId 或 <providerId>/<model>)
  text: string;
  voice?: string; // provider 特定音色 id
  speed?: number; // 0.5–2,缺省 1
  format?: 'mp3' | 'wav' | 'pcm'; // 缺省 mp3(朗读用);微信语音气泡需 wav(转 SILK)
  signal?: AbortSignal;
}
export interface SpeechResult {
  audio: Uint8Array;
  mime: string;
}
export interface TtsBrain {
  synthesize(req: SpeechRequest): Promise<SpeechResult>;
}

/** 决策模型的一次提问。questions 的键是自己起的题号;题型 choice(criteria = 选项名 → 说明)/ noul(是非)/ score(criteria = 由低到高的档位说明)。
 *  只发文本:云端中继不收图。modelId 缺省 = 云端排序最前、已启用的决策模型。 */
export interface DecisionRequest {
  state: unknown;
  questions: Record<string, { type: 'choice' | 'noul' | 'score'; instructions?: string; criteria?: unknown }>;
  modelId?: string;
  signal?: AbortSignal;
}
/** answers 与 questions 同键:noul = P(是),choice = 选中的选项,score = 概率加权的期望档位;confidence / probabilities 照上游。 */
export interface DecisionResult {
  model: string;
  answers: Record<string, { type: string; noul?: number; choice?: string; score?: number; confidence?: number; probabilities?: Record<string, number> }>;
  usage?: { input_tokens?: number };
  latency_ms?: number;
}
export interface DecisionBrain {
  decide(req: DecisionRequest): Promise<DecisionResult>;
}

/** 云端语音识别(POST /api/brain/transcribe):Key 住云端,按音频时长扣调用者的额度;只回整段文字。
 *  一次一段:生产网关读超时约 60 秒,长音频由调用方切段(services/cloudTranscribe.ts)。 */
export interface AsrBrain {
  transcribe(req: { audio: Uint8Array; mime: string; language?: string; modelId?: string; signal?: AbortSignal }): Promise<{ text: string }>;
}

/** Forsion 账号代管的通话音色(云端复刻):key 住云端,按用户隔离;只有云端实现。 */
export interface CloudVoice { id: string; voice: string; name: string; modelId: string; hasSample: boolean }
export interface VoicesBrain {
  list(userId: string): Promise<{ voices: CloudVoice[]; limit: number }>;
  clone(userId: string, req: { modelId: string; name: string; audioData: string; text?: string; language?: string }): Promise<CloudVoice>;
  remove(userId: string, id: string): Promise<void>;
  sample(userId: string, id: string): Promise<{ data: string; mime: string }>;
}

/** 实时语音(speech-to-speech)上游:给出 WebSocket 地址与鉴权头,连接与转发归调用方(services/realtimeVoice)。 */
export interface RealtimeBrain {
  /** model = `<providerId>/<model>`(自带百炼 key 直连)或 Forsion 云端的实时模型 id(经云端中转,计费在云端)。 */
  endpoint(model: string): { url: string; headers: Record<string, string> };
}

// ── Amadeus 云笔记库(v1)────────────────────────────────────────────────────
// Worker uses the legacy default-vault routes. Desktop online notes bind a verified library.

/** Amadeus 文本文件上限(与 workspace WS_MAX_FILE_BYTES 同款 5MB 契约;服务端 413 对应)。 */
export const AMADEUS_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** 写冲突(409):携带服务端当前 seq+content,调用方据此重放读-改-写(重试一次)。 */
export class AmadeusConflictError extends Error {
  constructor(
    public seq: number,
    public content: string,
  ) {
    super(`amadeus write conflict (server seq=${seq})`);
    this.name = 'AmadeusConflictError';
  }
}
/** 文件不存在(404)。 */
export class AmadeusNotFoundError extends Error {
  constructor(public path: string) {
    super(`amadeus file not found: ${path}`);
    this.name = 'AmadeusNotFoundError';
  }
}
/** 超限(413 / 客户端预检):文本 ≤ AMADEUS_MAX_FILE_BYTES。 */
export class AmadeusTooLargeError extends Error {
  constructor(public path: string) {
    super(`amadeus file too large (max ${AMADEUS_MAX_FILE_BYTES} bytes): ${path}`);
    this.name = 'AmadeusTooLargeError';
  }
}
/** 默认日历写冲突(409):版本已前进,响应不带内容,调用方重读再重放。 */
export class HumanCalendarConflictError extends Error {
  constructor() {
    super('human calendar write conflict');
    this.name = 'HumanCalendarConflictError';
  }
}

type VaultLibraryScope = import('../core/amadeusWorkProtocol.js').VaultLibraryScope;

export interface AmadeusNotes {
  readonly work?: import('../core/amadeusWorkProtocol.js').VaultWorkRemote;
  /** 全 vault 文件清单(GET tree 的 pages+files 合并;path=vault 相对路径)。 */
  list(): Promise<Array<{ path: string; size: number }>>;
  /** 读文本文件;404 → AmadeusNotFoundError(二进制 → 服务端 400,原样上抛)。 */
  read(path: string): Promise<{ content: string; seq: number; fileId?: string; scope?: VaultLibraryScope }>;
  /** 写文本文件;baseSeq=乐观锁(409 → AmadeusConflictError 带最新 seq+content),force=无条件覆盖。 */
  write(path: string, content: string, opts?: {
    baseSeq?: number; force?: boolean; expectedFileId?: string; expectedScope?: VaultLibraryScope;
    publish?: import('../core/amadeusWorkProtocol.js').VaultWriteBarrier;
    observe?: import('../core/amadeusWorkProtocol.js').VaultWriteObserver;
  }): Promise<{
    seq: number;
    receipt?: { fileId: string; hash: string; scope: VaultLibraryScope };
  }>;
}

/** One published view of a table, as the server lists it (only the fields used here). `keep`: the settings of a form it holds. */
export interface AmadeusViewPublish { path: string; viewId: string; vaultId?: string; keep?: import('../contracts/db/formView.js').FormKeep }

export interface AmadeusBrain extends AmadeusNotes {
  /** Links under which this view is open to other people, in every library of the account. null = nobody is signed in, or the
   *  server has no such feature. Any other failure throws: not known is not "none". */
  viewPublishes?(viewId: string, opts?: { signal?: AbortSignal }): Promise<AmadeusViewPublish[] | null>;
  /** Legacy host integration only. Providing work for recovery never mounts a library in a new turn. */
  readonly mountOnlineWorkspace?: true;
  /** Account namespace for the credential used by this adapter. */
  /** undefined means the selected account could not be read. */
  accountNamespace?(): string | null | undefined;
  /** Bind notes to the authenticated library selection. */
  library?(ref: { libraryId: string; vaultId: string; prefix: string }, account: string, signal?: AbortSignal): Promise<AmadeusNotes | null>;
  /** 读默认日历 human/CALENDAR.db(对端 /api/agent/human/CALENDAR.db)。data=null = 还没有这个文件;legacy = 它的旧位置
   *  (`cloud://<vault>/Calendar.db`)。返回 null = 用不了(旧云端 / 文件坏了);其余失败抛错,不当成没有。 */
  readHumanCalendar?(opts?: { signal?: AbortSignal }): Promise<{ data: unknown; version: string | null; legacy: string | null } | null>;
  /** 比对交换写;version=null = 新建。409 → HumanCalendarConflictError。 */
  writeHumanCalendar?(data: unknown, version: string | null, opts?: { signal?: AbortSignal }): Promise<void>;
}

/** cloud.request 的一次请求。path 以 /api/ 开头(可带查询串);body 按 JSON 发。 */
export interface CloudRequest {
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** multipart/form-data 上传;只对 POST /api/market/submit,与 body 互斥,文件 ≤ CLOUD_MULTIPART_MAX_BYTES。 */
  multipart?: CloudMultipart;
  /** 缺省 15s。 */
  timeoutMs?: number;
  signal?: AbortSignal;
}
/** 一次 multipart 上传:fields 逐个作为文本字段,file 作为文件字段(type 缺省 application/zip)。 */
export interface CloudMultipart {
  fields: Record<string, string>;
  file?: { field: string; name: string; data: Uint8Array; type?: string };
}
export const CLOUD_MULTIPART_MAX_BYTES = 50 * 1024 * 1024;
/** 校验并拷贝一份 multipart(字段值必须是字符串,文件 data 是 Uint8Array 且不超上限);返回的是新对象,data 也拷贝。 */
export function copyCloudMultipart(m: unknown): { ok: true; value: CloudMultipart } | { ok: false; error: 'invalid_multipart' | 'file_too_large' } {
  const bad = { ok: false as const, error: 'invalid_multipart' as const };
  if (!m || typeof m !== 'object' || Array.isArray(m)) return bad;
  const src = m as { fields?: unknown; file?: unknown };
  if (!src.fields || typeof src.fields !== 'object' || Array.isArray(src.fields)) return bad;
  const fields: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(src.fields as Record<string, unknown>)) {
    if (!k || typeof v !== 'string') return bad;
    fields[k] = v;
  }
  const value: CloudMultipart = { fields: { ...fields } };
  if (src.file !== undefined) {
    const f = src.file as { field?: unknown; name?: unknown; data?: unknown; type?: unknown } | null;
    if (!f || typeof f !== 'object') return bad;
    if (typeof f.field !== 'string' || !f.field || typeof f.name !== 'string' || !f.name) return bad;
    if (!(f.data instanceof Uint8Array)) return bad;
    if (f.type !== undefined && typeof f.type !== 'string') return bad;
    if (f.data.byteLength > CLOUD_MULTIPART_MAX_BYTES) return { ok: false, error: 'file_too_large' };
    value.file = { field: f.field, name: f.name, data: new Uint8Array(f.data), ...(f.type ? { type: f.type } : {}) };
  }
  return { ok: true, value };
}
/** status 0 = 没发出去或没收到(error 写原因);401 + error:'not_signed_in' = 本机没有云端凭据,请求根本没发。json 解不出给 null。 */
export interface CloudResponse { status: number; json?: any; error?: string }
/**
 * 以当前调用方的身份请求 Forsion 云端(账号面:额度 / 会员 / 积分这类不属于 brain 命名空间的接口)。
 * 身份由 brain 自己带:桌面本机引擎 = 登录的那枚令牌;云端 worker = 这条 run 的派发票(server 只放行登记过的路由)。
 * 调用方拿不到令牌,只拿结果;**永不抛**。
 */
export interface CloudAccountBrain {
  /** Opaque identity of the credential currently used by this adapter. */
  accountBinding?(): string;
  request(req: CloudRequest): Promise<CloudResponse>;
}

// ── Forsion Git(云端的 Git 托管;对端 server microserver/git 的 /api/git/*)──────────────
/** 这里有没有 Git 托管、站点地址、发不发推拉凭据。不用登录、没有副作用。 */
export type GitHostingInfo = { configured: false } | { configured: true; webUrl: string; credentials: boolean };

/** 取推拉凭据失败。status / code 照对端原样:409 GIT_NEEDS_SETUP(这个人在站上还没有账号,webUrl = 去哪里开)、
 *  429 GIT_CREDENTIAL_RATE_LIMITED、503 GIT_NOT_CONFIGURED | GIT_CREDENTIALS_NOT_CONFIGURED、502 GIT_UNAVAILABLE;
 *  连不上 / 超时 → status 0。**不带响应体原文**(成功的响应体里是令牌,别让任何一条路把它带进错误里)。 */
export class GitHostingError extends Error {
  constructor(readonly status: number, readonly code: string, readonly webUrl?: string) {
    super(`git hosting request failed (${status}${code ? ` ${code}` : ''})`);
    this.name = 'GitHostingError';
  }
}

export interface GitHostingBrain {
  info(opts?: { signal?: AbortSignal }): Promise<GitHostingInfo>;
  /** 给当前用户发一枚这台设备专用的访问令牌(password)。同一个设备名再要一次,旧的那枚作废;服务端对同一用户限次。 */
  credential(device: string, opts?: { signal?: AbortSignal }): Promise<{ webUrl: string; username: string; password: string }>;
  /** 当前用户所在、开了 Forsion Git 的商业版组织(`/api/org/me` + `/api/git/orgs/:id`):gitName = 站上的组织名,name = 组织显示名。
   *  云端没有商业版 / 没开 Forsion Git → [];连不上 / 5xx → 抛 GitHostingError(调用方当作读不到,不是「没有」)。 */
  orgs?(opts?: { signal?: AbortSignal }): Promise<Array<{ gitName: string; name: string }>>;
}

// ── 绑定的 GitHub 账号(对端 server microserver/github 的 /api/github/{status,credential};绑定 / 解绑只在账户中心做)──
/** 云端开没开 GitHub 绑定、当前用户绑没绑。只有登录名和头像,没有令牌。 */
export type GithubLinkStatus =
  | { configured: false }
  | { configured: true; linked: false }
  | { configured: true; linked: true; login: string; avatarUrl: string | null };

export interface GithubBrain {
  status(opts?: { signal?: AbortSignal }): Promise<GithubLinkStatus>;
  /** 当前用户绑定的那个 GitHub 账号的推拉凭据(password = 那枚 OAuth 令牌)。失败抛 GitHostingError,status / code 照对端原样:
   *  404 GITHUB_NOT_LINKED、409 GITHUB_RELINK_REQUIRED、503 GITHUB_NOT_CONFIGURED;旧云端没有这个模块 → 404 不带 code;
   *  连不上 / 超时 → status 0。同样**不带响应体原文**。 */
  credential(opts?: { signal?: AbortSignal }): Promise<{ username: string; password: string }>;
}

export interface CloudBrainServices {
  llm: LlmBrain;
  users: UsersBrain;
  memory: MemoryBrain;
  assets: AssetsBrain;
  search: SearchBrain;
  /** Public Forsion marketplace. Only approved entries are returned; tools never install packages. */
  marketplace?: {
    list(signal?: AbortSignal): Promise<unknown[]>;
    searchSkillsSh?(query: string, signal?: AbortSignal): Promise<unknown[]>;
    resolveSkillsSh?(repo: string, skill: string, signal?: AbortSignal): Promise<unknown>;
    detail(id: string, signal?: AbortSignal): Promise<unknown | null>;
  };
  models: ModelsBrain;
  storage: StorageBrain;
  /** 文生图;可选:仅 standalone(httpBrain/multiBrain)实现,云端 worker/microserver 未注入 → 工具优雅降级。 */
  images?: ImagesBrain;
  /** 视频;可选:同 images,仅 standalone 实现 → 没注入时 generate_video 不出现。 */
  videos?: VideosBrain;
  /** 语音合成;可选:仅 standalone multiBrain 实现(BYO-key 直连),云端未注入 → /agent/tts 返回 501。 */
  tts?: TtsBrain;
  /** 云端音色;可选:没接云端 → /agent/tts/cloud-voices 回 501。 */
  voices?: VoicesBrain;
  /** 实时语音;可选:standalone 实现(multiBrain 自带 key 直连百炼,否则 httpBrain 走 Forsion 云端中转);云端 worker 未注入 → /agent/realtime 拒连。 */
  realtime?: RealtimeBrain;
  /** 决策模型(System One:选择 / 是非 / 打分的概率,不生成文字);可选:仅 httpBrain 实现(Forsion 云端中转 /api/brain/decision,Key 住云端)。
   *  未注入 / 没登录 → 调用方退回自己的启发式(services/judgeSignals.ts 的纠正判定)。 */
  decision?: DecisionBrain;
  /** 云端语音识别;可选:仅 httpBrain 实现(Forsion 云端,Key 住云端)。transcribe_audio 没有桌面桥时走它;未注入 → 那条路不出现。 */
  asr?: AsrBrain;
  /** 每-agent 云文件(Phase 2);可选:旧云端/纯本地未注入 → 同步/水合调用方跳过。 */
  agentFiles?: AgentFilesBrain;
  /** 每-agent 人格(Phase 2 云端运行水合);可选:未注入 → agentLoop 回落本地 getAgent。 */
  agents?: AgentsBrain;
  /** 收件箱广播拉取(桌面 standalone 定期拉服务端公告);可选:旧云端/微服务进程/纯本地未注入 → inboxPull 调度器不启动。 */
  inbox?: InboxBrain;
  /** Optional Amadeus API for Worker notes/calendar and desktop online notes. */
  amadeus?: AmadeusBrain;
  /** 以当前身份请求 Forsion 云端的账号面;可选:仅 httpBrain(standalone 云连 / thin worker)实现,server 内嵌的 brain 与纯本地没有 → 账号工具隐藏。 */
  cloud?: CloudAccountBrain;
  /** Forsion Git 的站点信息与推拉凭据;可选:仅 httpBrain 实现,没配云端地址 / 没登录时不挂 → 推拉照用户自己的 git 配置跑。 */
  git?: GitHostingBrain;
  /** 绑定的 GitHub 账号:绑没绑 + 推拉凭据;可选:仅 httpBrain 实现,没配云端地址 / 没登录时不挂 → github.com 的推拉照用户自己的 git 配置跑。 */
  github?: GithubBrain;
}

/** 服务端收件箱广播(对端 GET /api/brain/inbox/broadcasts;created_at 为服务端微秒原文,原样回传做游标)。
 *  attachments=物品奖励 JSON 原文(服务端冻结的归一化数组);expires_at 秒级;claimed=本用户是否已领取。 */
export interface InboxBrain {
  listBroadcasts(since?: string): Promise<Array<{
    id: string; title: string; body: string | null; created_at: string;
    /** 英文版(可空;老云端不给)。title/body 是中文主版本。 */
    title_en?: string | null; body_en?: string | null;
    attachments?: string | null; expires_at?: string | null; claimed?: boolean;
    /** 领取条件 JSON 原文({minVersion?, tiers?},服务端 claimRequirements.ts);只拿来展示,裁决在服务端。 */
    claim_requirements?: string | null;
    /** 线程判别 JSON 原文(服务端 inboxNotify.ts:{kind:'feedback',ticketId,event});普通广播为空。原样落进 inbox_messages.thread。 */
    thread?: string | null;
    /** 广播类型:update / store / maintenance / promo / other;老服务端不给(入库时按 other)。 */
    kind?: string | null;
  }>>;
  /** 领取广播附件(对端 POST /api/brain/inbox/broadcasts/:id/claim;发放全在服务端)。
   *  client=领取端自报的 `desktop/2.10.1`(服务端按它判最低版本)。
   *  失败抛错;错误对象带 status(410=已过期/403=非目标或不满足领取条件/404=不存在)。 */
  claimBroadcast(broadcastId: string, client?: string): Promise<{ claimed: boolean; alreadyClaimed?: boolean }>;
}
