/**
 * 模型能力表 —— 「哪个端点 × 哪个模型族,思考档位该怎么发线」的**唯一真源**。
 *
 * 背景:此前只有 `tuneOpenAiDirectPayload` 对官方 api.openai.com + `^gpt-5` 做特判,其余所有
 * provider(Anthropic / Gemini / DeepSeek / Qwen / GLM / Kimi / OpenRouter / 自建网关)的
 * thinkingLevel 被**静默吞掉**——用户拨了档位,payload 里什么都没变。本表把「档位 → 线上字段」
 * 这件事集中成数据,两条推理面共用:
 *   - 直连面:tangu-agent multiBrain(用户自带 key)
 *   - 托管面:server/src/services/thinkingAdapter.ts(Forsion 托管目录)
 * server 经 `@forsion/tangu-agent` 导入本模块(改这里须跑 `npm run vendor:tangu`)。
 *
 * 设计参考 Temp_Repo/pi 的 `OpenAICompletionsCompat.thinkingFormat` + `Model.thinkingLevelMap`
 * (packages/ai/src/types.ts / api/openai-completions.ts)。刻意**不**照搬 PI 的 models.dev 生成式
 * catalog:那要引外部数据源 + 定期同步。这里是手写表,规则粒度到「host + 模型族」,够用且可读。
 *
 * 铁律:**未知端点绝不发未知字段**。严格网关见到不认识的 `enable_thinking` / `thinking` 会 400,
 * 所以族级规则只在 KNOWN_GATEWAY 白名单上生效,其余一律退到 prefix(只改系统提示,零协议风险)。
 */

import type { ThinkingLevel } from '../core/types.js';

// ── 档位词表 ────────────────────────────────────────────────────────────────

export type { ThinkingLevel };

export const THINKING_LEVELS: readonly ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** 思考「开」的档位,由弱到强(降档遍历用)。 */
export const THINKING_ON_LEVELS: readonly ThinkingLevel[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === 'string' && (THINKING_LEVELS as readonly string[]).includes(v);
}

/**
 * 脏值/旧值 → 合法档位。兼容早期的布尔开关(`enable_thinking`)与大小写/空白。
 * 落盘的 agent frontmatter、DB 里的历史值都从这里过一道。
 */
export function normalizeThinkingLevel(v: unknown, fallback: ThinkingLevel = 'medium'): ThinkingLevel {
  if (typeof v === 'boolean') return v ? 'medium' : 'off';
  if (typeof v !== 'string') return fallback;
  const s = v.trim().toLowerCase();
  if (isThinkingLevel(s)) return s;
  if (s === 'none' || s === 'disabled' || s === 'false' || s === '0') return 'off';
  if (s === 'on' || s === 'enabled' || s === 'true') return 'medium';
  if (s === 'minimal_effort' || s === 'min') return 'minimal';
  if (s === 'ultra' || s === 'highest') return 'max';
  return fallback;
}

/** 命令入口才认的写法:低档显示名是 Light(12-18),`/think light` = low。只在 /think 这类命令入口用,
 *  不进通用的 normalizeThinkingLevel(那里还管工具参数、落盘值,别让模型写的 light 静默变档)。 */
export function thinkingCommandAlias(raw: string): string {
  const s = raw.trim();
  return s.toLowerCase() === 'light' ? 'low' : s;
}

// ── 能力描述 ────────────────────────────────────────────────────────────────

/**
 * 思考参数的线上形态。每种对应 provider 家的一套字段:
 *   openai-effort      `reasoning_effort: <string>`(OpenAI / Gemini OpenAI 兼容层 / 多数网关)
 *   anthropic-budget   `thinking: {type:'enabled', budget_tokens:<n>}`(Claude 扩展思考)
 *   anthropic-effort   `thinking: {type:'adaptive'}` + `output_config: {effort}`(Claude 自适应档)
 *   gemini-budget      `generationConfig.thinkingConfig.thinkingBudget`(Gemini 原生 REST)
 *   qwen               `enable_thinking: <bool>` + `thinking_budget: <n>`(Qwen3 / DashScope)
 *   qwen-chat-template `chat_template_kwargs.enable_thinking`(vLLM/SGLang 托的 Qwen3)
 *   zai                `thinking: {type}`(智谱 GLM / z.ai;GLM-5.3 起再带 `reasoning_effort`)
 *   deepseek           与 zai 同形状(V4 起也带 `reasoning_effort`);reasoner 系自带思考走 none
 *   openrouter         `reasoning: {effort}`(OpenRouter 归一层)
 *   none               模型自带思考且不可调 —— 什么都不发
 *   prefix             无原生支持 —— 退到系统提示兜底(唯一不碰协议字段的形态)
 */
export type ThinkingFormat =
  | 'openai-effort'
  | 'anthropic-budget'
  | 'anthropic-effort'
  | 'gemini-budget'
  | 'qwen'
  | 'qwen-chat-template'
  | 'zai'
  | 'deepseek-messages'
  | 'deepseek'
  | 'openrouter'
  | 'none'
  | 'prefix';

/**
 * 档位 → 线上取值。`null` = **该模型不支持此档**(须降档);缺键同 null。
 * 取值类型随 format:effort 类是字符串,budget 类是数字,开关类是布尔。
 */
export type LevelMap = Partial<Record<ThinkingLevel, string | number | boolean | null>>;

export interface ModelCapability {
  /** 命中的规则 id。排障/测试断言用——「为什么这个模型是这么发的」一眼可查。 */
  rule: string;
  format: ThinkingFormat;
  levels: LevelMap;
  /** max tokens 的字段名。OpenAI 推理模型只认 max_completion_tokens。 */
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /**
   * 不发 temperature:端点拒收(OpenAI 推理模型:temperature≠1 报「insufficient permissions」),
   * 或官方已弃用 / 建议保持缺省(Gemini 3+:调低会循环)。
   */
  dropTemperature?: boolean;
  /** 思考开时必须改道 /v1/responses(chat/completions + tools + effort 会被官方拒)。 */
  viaResponses?: boolean;
  /**
   * 带工具的续轮把 assistant 的 reasoning_content 原样回传(compatWireMessages 放行)。deepseek / zai /
   * 开思考的 qwen 按 format 判,不用标;format 是通用 openai-effort、官方又要求回传的族(Kimi K3)才标。
   */
  replayReasoning?: boolean;
}

// ── 档位映射预设 ────────────────────────────────────────────────────────────

/**
 * OpenAI gpt-5.x 公开 API('none' 即关)。`max` 保守压到 'xhigh' —— 公开 API 的档位文档只到 xhigh,
 * 发未知值会 400;ChatGPT 后端另有 EFFORT_CODEX。
 */
const EFFORT_FULL: LevelMap = {
  off: 'none', minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh',
};

/**
 * gpt-5.x-pro:官方模型页写死 **medium(最低)/ high(缺省)/ xhigh**,且**不支持 chat/completions**
 * (只有 Responses 与 Batch)。所以 off/minimal/low 一档都不能露 —— 露了就是确定性的 400。
 */
const EFFORT_PRO: LevelMap = {
  off: null, minimal: 'medium', low: 'medium', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh',
};

/** gpt-5.6 起的公开 API:'max' 是真档(5.5 的档表到 xhigh 为止)。 */
const EFFORT_FULL_MAX: LevelMap = { ...EFFORT_FULL, max: 'max' };

/** GPT-6 / 6.3 Astra、GPT-6.1 Sol、GPT-6.2 Sol / Astra 只支持 low/medium/high/xhigh/max,不可关闭思考,也不支持 minimal(6.1 Terra 不在此列,见 EFFORT_GPT6)。 */
const EFFORT_ASTRA: LevelMap = { ...EFFORT_FULL_MAX, off: null, minimal: null };

/**
 * GPT-6 Sol / Luna:同样不认 minimal,但**认 'none'(可关思考)**—— 与 Astra 不同,别合表。
 * 依据是 Codex 后端 400 原文列出的合法值(09-22 实测:Sol/Luna = none/low/…/max,Astra = low/…/max;
 * 'none' + 工具真请求走通)。Codex 客户端目录只展示 low 起步,比后端窄,不作准。
 * GPT-6.1 Terra 同表:10-27 后端 400 原文 = none/low/medium/high/xhigh/max,none + 工具真请求走通。
 */
const EFFORT_GPT6: LevelMap = { ...EFFORT_FULL_MAX, minimal: null };

/** Codex 订阅(ChatGPT 后端)。档位取自 codex-rs 的 ReasoningEffort 枚举,'max' 是真档不是别名。 */
const EFFORT_CODEX: LevelMap = {
  off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
};

/** 只认 low/medium/high 的 effort 端点(o 系、Gemini 兼容层、多数网关):关不掉 → off:null。 */
const EFFORT_LMH: LevelMap = {
  off: null, minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high',
};

/** 只认 low/high 两档(grok-3-mini、StepFun step-3.5-flash-2603):medium 往上折,关不掉。 */
const EFFORT_LH: LevelMap = {
  off: null, minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'high', max: 'high',
};

/** 认 'none' 的 low/medium/high 端点(Gemini OpenAI 兼容层可关思考)。 */
const EFFORT_LMH_OFF: LevelMap = { ...EFFORT_LMH, off: 'none' };

/** OpenRouter 归一 effort:'minimal' 也认。 */
const EFFORT_OPENROUTER: LevelMap = {
  off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high',
};

/** 纯开关型(zai / deepseek-chat / qwen 的 enable 位)。 */
const TOGGLE: LevelMap = {
  off: false, minimal: true, low: true, medium: true, high: true, xhigh: true, max: true,
};

/**
 * Claude 扩展思考的 token 预算。刻意取保守值:模型的 max output 各不相同(Opus 32k / Sonnet 64k),
 * 表里不存每模型上限,改由 applyThinking 用 `max_tokens - MIN_OUTPUT_TOKENS` 兜底夹紧。
 */
const CLAUDE_BUDGETS: LevelMap = {
  off: null, minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: 32768,
};

/**
 * Claude 自适应思考的 effort 档。官方五档 low < medium < high(缺省)< xhigh < max
 * —— `max` 是真档不是 xhigh 的别名(官方 effort 文档),旧表把 max 折成 xhigh 是白丢一档。
 * `off: false` → 发 `thinking:{type:'disabled'}`:Opus 4.7/4.8、Opus 5、Sonnet 5、Haiku 5.5 都支持关思考
 * (旧表写 off:null,导致「关闭思考」这一档在 Claude 上根本点不到)。
 * ⚠️ Opus 5 与 Haiku 5.5 的 disabled 只在 effort ≤ high 时合法(xhigh / max 是 400)—— 现在关的时候不发
 * output_config,走模型缺省档(Haiku 5.5 是 medium),所以成立;谁给 off 分支补 effort 谁负责夹到 high。
 */
const CLAUDE_EFFORT: LevelMap = {
  off: false, minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
};

/** Fable 5 / Mythos / Opus 5.5 / Sonnet 5.5:不收 `thinking:{type:'disabled'}` —— 思考关不掉,off 只能夹到 low。 */
const CLAUDE_EFFORT_ALWAYS_ON: LevelMap = { ...CLAUDE_EFFORT, off: null };

/** Gemini thinkingBudget。-1 = 动态(模型自己决定深度),0 = 关。 */
const GEMINI_BUDGETS: LevelMap = {
  off: 0, minimal: 512, low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: -1,
};

/**
 * ⚠️ Qwen3.8 系(max/flash)的 thinking_budget 是**另一个量级**:官方 OpenAI 兼容文档给的是
 * **0–262144、缺省 131072**,并附 effort 对照 low=4096 / medium=16384 / xhigh=262144。
 * 拿下面那张 3.x 的表(上限 32768)套 3.8,等于把最高档压到缺省值的 1/4 —— 静默降智,比报错难发现。
 * high=65536 是文档没给的一档,按 medium 与 xhigh 之间插值取的,仍在合法区间内。
 * ⚠️ 官方同时注明 reasoning_effort 与 thinking_budget **不能同发**(同发报错),故这里只发 budget。
 */
const QWEN38_BUDGETS: LevelMap = {
  off: false, minimal: 1024, low: 4096, medium: 16384, high: 65536, xhigh: 262144, max: 262144,
};

/**
 * Qwen3 / Qwen3.7 的 thinking_budget。官方「深度思考」文档区间 **1–32768**,
 * 旧表的 38912 是 Qwen3 首发时的上限,已超出——超上限的值要么被静默夹、要么 400,一律按新上限发。
 * off 由 enable_thinking:false 表达。
 */
const QWEN_BUDGETS: LevelMap = {
  off: false, minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 32768, max: 32768,
};

/**
 * 只认 low/high/max 三档的 effort 端点(DeepSeek V4 / GLM-5.3)。七档往下折,宁可少想也不发未知值。
 * `off: null` = 思考关不掉(GLM-5.3 就是),能关的族在自己的表里把 off 覆盖回去。
 */
const EFFORT_LHM: LevelMap = {
  off: null, minimal: 'low', low: 'low', medium: 'high', high: 'high', xhigh: 'max', max: 'max',
};

/**
 * DeepSeek V4 / V4.1:`thinking:{type}` 开关 + `reasoning_effort`,官方只认 low/high/max
 * (官方 thinking_mode 的兼容映射: minimal → low, medium / xhigh → high)。
 */
const DEEPSEEK_EFFORT: LevelMap = { ...EFFORT_LHM, off: false, xhigh: 'high' };

/**
 * GLM-5.2 的 effort 词表是各家里最全的(none/minimal/low/medium/high/xhigh/max,缺省 **max**),
 * 与 Tangu 七档一一对上,原样发即可(官方说明 low/medium 内部归 high、xhigh 归 max,不必预折)。
 * off 走 thinking:{type:'disabled'}(5.2 仍可关思考),那一格的 wire 值不会真上线。
 */
const GLM52_EFFORT: LevelMap = {
  off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
};

/**
 * 火山方舟豆包:`reasoning_effort` 认 minimal/low/medium/high(**minimal = 不思考**),**不认 'none'**。
 * 此前 volces.com 落在 gateway-generic 的通用 effort 表上,关思考时发的恰恰是它不认的 'none'。
 */
const DOUBAO_EFFORT: LevelMap = {
  off: 'minimal', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high',
};

/** 强制思考(关不掉)且深度不可调:只发 thinking:{type:'enabled'},请求 off 夹到最弱档。 */
const TOGGLE_ALWAYS_ON: LevelMap = { ...TOGGLE, off: null };

/** 全档不可调(模型自带思考)。 */
const FIXED: LevelMap = {
  off: null, minimal: true, low: true, medium: true, high: true, xhigh: true, max: true,
};

// ── 规则表 ──────────────────────────────────────────────────────────────────

interface Rule {
  id: string;
  /** baseUrl 的 hostname 匹配。 */
  host?: RegExp;
  /** baseUrl 的**路径**匹配。同 host 不同协议面时唯一的区分手段(Gemini 原生 REST vs /v1beta/openai)。 */
  urlPath?: RegExp;
  /** 直连 provider id / 托管 provider 名。 */
  provider?: RegExp;
  /** apiModelId(或 modelId)匹配。 */
  model?: RegExp;
  /** 直连协议标记(订阅登录路径:anthropic-messages / openai-responses)。 */
  protocol?: RegExp;
  cap: Omit<ModelCapability, 'rule'>;
}

/**
 * Kimi K3 / K3.1 Pro(-highspeed):思考常开,顶层 reasoning_effort 只收 low/high/max(缺省 max);
 * temperature / top_p 固定、不传;带工具的多轮要把完整 assistant message(含 reasoning_content)原样回传。
 * 10-26 百炼实测:K3.1 Pro 收到 'none' 回 400(「only 0.6 is allowed」),所以关思考夹到 low。
 */
const KIMI_K3_CAP: Omit<ModelCapability, 'rule'> = {
  format: 'openai-effort', levels: EFFORT_LHM, maxTokensField: 'max_tokens', dropTemperature: true, replayReasoning: true,
};
/** K2.8 Preview:同 K3 词表,但能关 —— 10-26 百炼实测 'none' 200 且 reasoning_content 为空。 */
const KIMI_K28_CAP: Omit<ModelCapability, 'rule'> = { ...KIMI_K3_CAP, levels: { ...EFFORT_LHM, off: 'none' } };

/** 网关转售的 Kimi(`kimi/kimi-k3.1-pro`、`moonshotai/Kimi-K3…`):K2.8 一条、K3 系一条。 */
function kimiGatewayRules(idPrefix: string, host: RegExp): Rule[] {
  return [
    { id: `${idPrefix}-kimi-k28`, host, model: /(^|\/)kimi-k2\.8/i, cap: KIMI_K28_CAP },
    { id: `${idPrefix}-kimi-k3`, host, model: /(^|\/)kimi-k3/i, cap: KIMI_K3_CAP },
  ];
}

/**
 * 已知「宽松」网关:允许在其上按**模型族**下发厂商私有字段(enable_thinking 等)。
 * 不在此列的端点一律只走 prefix —— 未知网关见到不认识的字段会 400,宁可不发。
 */
const KNOWN_GATEWAY =
  /(^|\.)(siliconflow\.cn|modelscope\.cn|aliyuncs\.com|openrouter\.ai|together\.(ai|xyz)|novita\.ai|deepinfra\.com|bigmodel\.cn|z\.ai|volces\.com|bailian\.aliyuncs\.com)$/i;

/** 模型 id 看着就自带思考(prefix 兜底时别再灌「一步步想」的废话)。 */
const SELF_REASONING = /(^|[-_/])(o\d|qwq|r1|reasoner|thinking|think|reasoning)([-_./]|$)/i;

const DEFAULT_CAP: Omit<ModelCapability, 'rule'> = {
  format: 'prefix',
  levels: TOGGLE,
  maxTokensField: 'max_tokens',
};

/**
 * Claude「自适应思考」族 = Opus 4.7 起 + Claude 5 家族(Sonnet/Opus/Fable/Mythos 5)+ Haiku 5.5 起。
 * 这些模型上手动扩展思考 `thinking:{type:'enabled',budget_tokens}` **返回 400**(官方迁移指南),
 * 不是降级——所以命中就必须走 anthropic-effort,不能退到 budget。
 *
 * ⚠️ 版本段要同时认 `-` 与 `.`:官方模型 id 是**连字符**形态(`claude-opus-4-7`),旧规则只写了
 * `opus-4\.[7-9]`(点),真 id 一个都不命中 → 静默落到 budget 规则 → 整条链路 400。
 * `([5-9]|\d\d)` 是给两位小版本留的口子(4.10 / sonnet-10 之类),别再按单个数字钉。
 * `(?!\d)`:老款带日期的 id 在族名后直接跟八位日期(`claude-3-5-haiku-20241022`),不拦会被 `\d\d` 当成两位版本号。
 */
const CLAUDE_ADAPTIVE = /(sonnet|opus|haiku|fable|mythos)-([5-9]|\d\d)(?!\d)|opus-4[-.]([7-9]|\d\d)|mythos-preview/i;

/**
 * 模型 id 属于 Claude 自适应思考族(上面那条正则):思考多长由模型自己定,没有预算可夹。
 * 只看 id、不看端点:托管行的思考字段由服务端按 reasoning_mode 决定,中转也可能把它换成任意 provider 名,
 * 引擎侧唯一靠得住的是发给厂商的模型 id。调用方:openaiCompat 的 thinkingHeadroom。
 */
export function isClaudeAdaptiveModel(modelId: string | undefined): boolean {
  return !!modelId && CLAUDE_ADAPTIVE.test(modelId);
}

/**
 * 其中思考关不掉的那几支:`thinking:{type:'disabled'}` 返回 400(官方 thinking 页的逐模型表)。
 * Opus 5.5 起在此列(Opus 5 还能关);Sonnet 5.5 也在 —— 它的最低档是 `between_tools`(只关开头那段思考),
 * 这里不发那个形态,关一律夹到最弱档(Sonnet 5 还能关)。`(?!\d)` 防 Opus 5 / Sonnet 5 的日期快照
 * (`opus-5-2026…`)被 `\d\d` 误吞。往后的 Opus / Sonnet 5.x 先按关不掉算:判错只是「关」夹到最弱档,反之是 400。
 */
const CLAUDE_ALWAYS_ON = /(fable|mythos)-([5-9]|\d\d)|mythos-preview|(opus|sonnet)-5[-.]([5-9]|\d\d)(?!\d)/i;

/**
 * 自适应族的能力(三个入口——自有 key 的 host / 订阅协议 / 托管 provider——共用同一份,
 * 三处各写一遍正是本轮修的漂移:协议入口与托管入口此前对 Claude 5 仍发 budget_tokens)。
 * dropTemperature:Sonnet 5 明确「temperature/top_p/top_k 非默认值返回 400」;Opus 4.7/4.8
 * 官方没逐条写,这里按同族推断一起丢——丢了只是失去采样调节(静默),留着可能整请求 400。
 */
const CLAUDE_ADAPTIVE_CAP: Omit<ModelCapability, 'rule'> = {
  format: 'anthropic-effort', levels: CLAUDE_EFFORT, maxTokensField: 'max_tokens', dropTemperature: true,
};
const CLAUDE_ALWAYS_ON_CAP: Omit<ModelCapability, 'rule'> = { ...CLAUDE_ADAPTIVE_CAP, levels: CLAUDE_EFFORT_ALWAYS_ON };

/**
 * 已核实的 GPT-6 型号(官方模型页只有裸 id,没有日期快照)。未知 GPT-6 变体刻意不预支(default-deny)。
 * Codex 目录里的 `ultra` 档是客户端概念(max + 自动派子任务),后端直接 400「Invalid value: 'ultra'」,
 * 不收(normalizeThinkingLevel 把 ultra 归到 max)。
 */
const GPT6_ASTRA = /^gpt-6(?:\.3)?-astra$/i;
// 6.2 Sol / Astra 同表(11-17 后端 400 原文:二者都只认 low/medium/high/xhigh/max,none 与 minimal 均拒;官方模型页也写明拒 none)。
const GPT61_SOL = /^gpt-6\.(1-sol|2-(sol|astra))$/i;
const GPT56_UP = /^gpt-5\.[6-9](?!\d)/i; // 5.6–5.9,带后缀的也算;5.60 不算
const GPT6_SOL_LUNA = /^gpt-6(-(sol|luna)|\.1-terra)$/i; // 含 6.1 Terra:档位与 Sol/Luna 同,不随 6.1 Sol

// 官方迁移指南要求带工具时走 Responses,并移除 temperature/top_p/top_logprobs。
// Responses 转换器按白名单重建请求,只需在这里保证所有档位(包括旧会话的 off)都改道。
const ASTRA_CAP: Omit<ModelCapability, 'rule'> = {
  format: 'openai-effort', levels: EFFORT_ASTRA, maxTokensField: 'max_completion_tokens',
  dropTemperature: true, viaResponses: true,
};

// Sol / Luna 的 off 发 'none' 留在 chat/completions(与 gpt-5.x 同一条官方出路:「…or set reasoning_effort
// to 'none'」),开档照旧改道 Responses;订阅路径本就是 Responses,'none' 直接上 wire。
const GPT6_CAP: Omit<ModelCapability, 'rule'> = { ...ASTRA_CAP, levels: EFFORT_GPT6 };

/** 首条命中即生效 —— 特例在前,族规则居中,兜底在后。 */
const RULES: Rule[] = [
  // The official Messages endpoint ignores budget_tokens. Other hosts can
  // implement different semantics, even for an identically named model.
  {
    id: 'deepseek-messages', host: /^api\.deepseek\.com$/, protocol: /^anthropic-messages$/,
    model: /^deepseek-(v4|flash)/i,
    cap: { format: 'deepseek-messages', levels: DEEPSEEK_EFFORT, maxTokensField: 'max_tokens' },
  },
  {
    id: 'deepseek-responses', host: /^api\.deepseek\.com$/, protocol: /^openai-responses$/,
    model: /^deepseek-(v4|flash)/i,
    cap: { format: 'openai-effort', levels: { ...DEEPSEEK_EFFORT, off: 'none' }, maxTokensField: 'max_tokens' },
  },
  {
    // TokenPlus routes on the model suffix. Keep it intact when sending the request.
    id: 'tokenplus-kimi-k32-flash',
    host: /^api\.tokenplus\.(cn|ai)$/,
    protocol: /^(openai(-responses)?)?$/,
    model: /^moonshot-ai\/kimi-k3\.2-flash(?:[?#]|$)/i,
    cap: {
      ...KIMI_K3_CAP,
      levels: { ...EFFORT_FULL_MAX, off: null, minimal: null },
      maxTokensField: 'max_completion_tokens',
    },
  },
  // ── 订阅登录(协议已定,不看 host)────────────────────────────────────────
  {
    // 6.1 Sol 与 Astra 同为强制思考;不能复用旧 Sol 的 none 档(10-01 后端 400 实测)。6.1 Terra 反而认 none,走 codex-gpt6。
    id: 'codex-gpt61-sol',
    protocol: /^openai-responses$/,
    model: GPT61_SOL,
    cap: ASTRA_CAP,
  },
  {
    id: 'codex-gpt61-sol',
    host: /(^|\.)chatgpt\.com$/,
    urlPath: /^\/backend-api\/codex(?:\/|$)/,
    model: GPT61_SOL,
    cap: ASTRA_CAP,
  },
  {
    id: 'codex-astra',
    protocol: /^openai-responses$/,
    model: GPT6_ASTRA,
    cap: ASTRA_CAP,
  },
  {
    // 模型目录只有 baseUrl、尚无协议标记,也须给 UI 同一份档位表。
    id: 'codex-astra',
    host: /(^|\.)chatgpt\.com$/,
    urlPath: /^\/backend-api\/codex(?:\/|$)/,
    model: GPT6_ASTRA,
    cap: ASTRA_CAP,
  },
  {
    // 必须排在 codex-subscription 之前:那张通用档表的 minimal 原样上 wire,Sol/Luna 直接 400。
    id: 'codex-gpt6',
    protocol: /^openai-responses$/,
    model: GPT6_SOL_LUNA,
    cap: GPT6_CAP,
  },
  {
    id: 'codex-gpt6',
    host: /(^|\.)chatgpt\.com$/,
    urlPath: /^\/backend-api\/codex(?:\/|$)/,
    model: GPT6_SOL_LUNA,
    cap: GPT6_CAP,
  },
  {
    // 只认 Codex 订阅的端点:这个后端对 gpt-5.6-luna 发 minimal 回 400,合法值 = none/low/medium/high/xhigh/max。
    // 光凭 openai-responses 协议不算:导入的 API key 和中转也是这个协议,认不认 minimal 各家自己定。
    id: 'codex-gpt56',
    host: /(^|\.)chatgpt\.com$/,
    urlPath: /^\/backend-api\/codex(?:\/|$)/,
    model: GPT56_UP,
    cap: GPT6_CAP,
  },
  {
    // Codex 订阅(ChatGPT 额度)走 chatgpt.com/backend-api/codex/responses,支持完整 effort 档。
    // 此前 tuneOpenAiDirectPayload 见到 PROTOCOL_MARK 直接 return,导致订阅路径**永远拿不到档位**。
    id: 'codex-subscription',
    protocol: /^openai-responses$/,
    cap: { format: 'openai-effort', levels: EFFORT_CODEX, maxTokensField: 'max_completion_tokens', dropTemperature: true },
  },
  {
    id: 'anthropic-messages-always-on',
    protocol: /^anthropic-messages$/,
    model: CLAUDE_ALWAYS_ON,
    cap: CLAUDE_ALWAYS_ON_CAP,
  },
  {
    // Claude 5 / Opus 4.7+ 走自适应。老规则不看模型一律 budget → 这些模型上 400。
    id: 'anthropic-messages-adaptive',
    protocol: /^anthropic-messages$/,
    model: CLAUDE_ADAPTIVE,
    cap: CLAUDE_ADAPTIVE_CAP,
  },
  {
    // Anthropic 原生 /v1/messages(用户自有 API key)。此前**完全没有** thinking 字段。
    // 留给 Sonnet 4.6 / Opus 4.5-4.6 / Haiku 4.5 这些仍走手动扩展思考的型号。
    id: 'anthropic-messages',
    protocol: /^anthropic-messages$/,
    cap: { format: 'anthropic-budget', levels: CLAUDE_BUDGETS, maxTokensField: 'max_tokens' },
  },

  // ── OpenAI 官方 ────────────────────────────────────────────────────────
  {
    id: 'openai-gpt61-sol',
    host: /(^|\.)api\.openai\.com$/,
    model: GPT61_SOL,
    cap: ASTRA_CAP,
  },
  {
    id: 'openai-astra',
    host: /(^|\.)api\.openai\.com$/,
    model: GPT6_ASTRA,
    cap: ASTRA_CAP,
  },
  {
    // 6.1 Terra 在公开 API 上的档位照搬 Codex 后端实测(目录 supported_in_api: true),公开 API 本身未实测。
    id: 'openai-gpt6',
    host: /(^|\.)api\.openai\.com$/,
    model: GPT6_SOL_LUNA,
    cap: GPT6_CAP,
  },
  {
    // gpt-5.x-pro:档位表只到 medium 起步,且**不能走 chat/completions** —— 永远改道 Responses。
    // 必须排在下面两条 gpt-5 规则之前,否则 pro 会拿到含 off/minimal/low 的通用档表(必 400)。
    id: 'openai-gpt5-pro',
    host: /(^|\.)api\.openai\.com$/,
    model: /^gpt-5(\.\d+)?-pro/i,
    cap: {
      format: 'openai-effort', levels: EFFORT_PRO, maxTokensField: 'max_completion_tokens',
      dropTemperature: true, viaResponses: true,
    },
  },
  {
    // gpt-5.6 起官方 effort 表是 none/low/medium/high/xhigh/max —— `max` 成了真档(旧表折成 xhigh
    // 是白丢一档);而 'minimal' 在 5.6 的档位表里查不到(与通用 reasoning 指南的全量列表冲突),
    // 冲突按保守解:minimal 折到 'low' —— 少想不报错,发未知值会 400。其余 quirk 与 gpt-5 同。
    // 刻意只认 5.6-5.9:GPT-6 各支的档位差异由上面的专用规则处理。
    id: 'openai-gpt5-latest',
    host: /(^|\.)api\.openai\.com$/,
    model: GPT56_UP,
    cap: {
      format: 'openai-effort', levels: EFFORT_FULL_MAX, maxTokensField: 'max_completion_tokens',
      dropTemperature: true, viaResponses: true,
    },
  },
  {
    // gpt-5.0–5.5(5.6 起走上面的 openai-gpt5-latest,那边多一档真 max):
    // chat/completions + tools 必须显式 'none';思考开只能改道 /v1/responses。
    // temperature≠1 被拒(错误文案是离谱的「insufficient permissions」);max_tokens 要换名。
    id: 'openai-gpt5',
    host: /(^|\.)api\.openai\.com$/,
    model: /^gpt-5/i,
    cap: {
      format: 'openai-effort', levels: EFFORT_FULL, maxTokensField: 'max_completion_tokens',
      dropTemperature: true, viaResponses: true,
    },
  },
  {
    // o 系:chat/completions 缺省档位即可带 tools,但**不认 'none'**(关不掉思考)。
    id: 'openai-o-series',
    host: /(^|\.)api\.openai\.com$/,
    model: /^o\d/i,
    cap: { format: 'openai-effort', levels: EFFORT_LMH, maxTokensField: 'max_completion_tokens', dropTemperature: true },
  },
  {
    // gpt-4o 等非推理模型:发 reasoning_effort 会被拒「Unrecognized request argument」。
    id: 'openai-nonreasoning',
    host: /(^|\.)api\.openai\.com$/,
    cap: { format: 'prefix', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },

  // ── Anthropic 原生 ─────────────────────────────────────────────────────
  {
    // Opus 4.7+ / Sonnet 5 / Fable 5 起支持自适应思考档(比 budget 更贴模型自身判断)。
    id: 'anthropic-always-on',
    host: /(^|\.)api\.anthropic\.com$/,
    model: CLAUDE_ALWAYS_ON,
    cap: CLAUDE_ALWAYS_ON_CAP,
  },
  {
    id: 'anthropic-adaptive',
    host: /(^|\.)api\.anthropic\.com$/,
    model: CLAUDE_ADAPTIVE,
    cap: CLAUDE_ADAPTIVE_CAP,
  },
  {
    id: 'anthropic-budget',
    host: /(^|\.)api\.anthropic\.com$/,
    model: /(claude-3-7|claude-(sonnet|opus|haiku)-4|claude-4)/i,
    cap: { format: 'anthropic-budget', levels: CLAUDE_BUDGETS, maxTokensField: 'max_tokens' },
  },
  {
    // claude-3-5 及更早:无扩展思考。
    id: 'anthropic-legacy',
    host: /(^|\.)api\.anthropic\.com$/,
    cap: { format: 'prefix', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },
  {
    id: 'anthropic-provider-always-on',
    provider: /^(anthropic|claude)/i,
    model: CLAUDE_ALWAYS_ON,
    cap: CLAUDE_ALWAYS_ON_CAP,
  },
  {
    id: 'anthropic-provider-adaptive',
    provider: /^(anthropic|claude)/i,
    model: CLAUDE_ADAPTIVE,
    cap: CLAUDE_ADAPTIVE_CAP,
  },
  {
    // 托管目录里的 anthropic/claude(baseUrl 可能是代理),4.6 及更早按 provider 名走 budget。
    id: 'anthropic-provider',
    provider: /^(anthropic|claude)/i,
    cap: { format: 'anthropic-budget', levels: CLAUDE_BUDGETS, maxTokensField: 'max_tokens' },
  },

  // ── Google Gemini ──────────────────────────────────────────────────────
  // ⚠️ 顺序:兼容层(/v1beta/openai)在前,原生 REST 在后。两者**同一个 host**,只有路径能区分;
  // 而托管面同时传 provider 与 baseUrl —— 若把 provider 规则放前面,配了兼容层地址的直连/托管
  // provider 会拿到原生 generationConfig 字段,兼容层根本不认(档位静默失效)。
  {
    // 3.x 与 4(gemini-4-argon)思考都关不掉:兼容层的 'none' 只对 2.5 有效,故用不带 none 的 EFFORT_LMH。
    // dropTemperature:官方建议 Gemini 3+ 保持缺省 1.0(调低会循环),07-21 起 temperature/top_p/top_k
    // 标为弃用;引擎缺省发 0.7,正是官方让别做的事。2.5 不在此列,照旧发。
    id: 'gemini-openai-compat-3',
    host: /(^|\.)generativelanguage\.googleapis\.com$/,
    urlPath: /\/openai(\/|$)/,
    model: /gemini-[34]/i,
    cap: { format: 'openai-effort', levels: EFFORT_LMH, maxTokensField: 'max_tokens', dropTemperature: true },
  },
  {
    // 直连走 Google 的 OpenAI 兼容层,那边只认 reasoning_effort。
    id: 'gemini-openai-compat',
    host: /(^|\.)generativelanguage\.googleapis\.com$/,
    urlPath: /\/openai(\/|$)/,
    cap: { format: 'openai-effort', levels: EFFORT_LMH_OFF, maxTokensField: 'max_tokens' },
  },
  {
    // 托管面走 Gemini 原生 REST(generationConfig)。关不掉思考的那几支 → off:null:
    // 整个 3.x 线与 4(官方 thinking 文档:3.1 Pro 明确不能关,3 Flash / Flash-Lite 也不支持完全关闭,
    // 4-argon 同)。thinkingBudget 本身在 3.x 上仍向后兼容(3 系开发指南;4 上收不收官方没写),故只改
    // off 一格,不迁 thinking_level —— 那套各型号档位还不一致(3.7-flash 不认 minimal),现在迁是净增风险。
    // dropTemperature 同 gemini-openai-compat-3。
    id: 'gemini-native-3',
    provider: /^(gemini|google)/i,
    model: /gemini-[34]/i,
    cap: { format: 'gemini-budget', levels: { ...GEMINI_BUDGETS, off: null }, maxTokensField: 'max_tokens', dropTemperature: true },
  },
  {
    // 2.5-pro 同样关不掉,但 temperature 照旧发(弃用说明只针对 3+)。
    id: 'gemini-native-nodisable',
    provider: /^(gemini|google)/i,
    model: /2\.5-pro/i,
    cap: { format: 'gemini-budget', levels: { ...GEMINI_BUDGETS, off: null }, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gemini-native',
    provider: /^(gemini|google)/i,
    cap: { format: 'gemini-budget', levels: GEMINI_BUDGETS, maxTokensField: 'max_tokens' },
  },

  // ── 中国厂商直连 ───────────────────────────────────────────────────────
  {
    // DeepSeek V4 / V4.1(deepseek-flash = V4.1 Flash,09-10 起的现役 id;deepseek-v4-pro;
    // 退役别名 deepseek-v4-flash 仍由 V4.1 Flash 回答):思考默认开,可用 thinking:{type} 关,
    // 深度用 reasoning_effort 调 —— 不再是「reasoner 系不可调 / chat 系只有开关」的老形态。
    // 老 id deepseek-chat / deepseek-reasoner 07-24 已停用,**用模型名选模式**,仍按下面两条老规则走。
    // 锚定 `deepseek-v4` / `deepseek-flash` 前缀而非裸 /v4/:后者在本 host 上会误吞 `myv4legacy` 这类
    // 自定义 id(2026-08-03 Codex 评审)。留开放后缀是有意的——官方带日期/别名的变体应继续命中本规则。
    // 刻意不收裸 `deepseek-pro`:`^deepseek-pro` 会吞 deepseek-prover-* 数学模型族;Pro 现役 id 是 v4-pro。
    id: 'deepseek-v4',
    host: /(^|\.)deepseek\.com$/,
    model: /^deepseek-(v4|flash)/i,
    cap: { format: 'deepseek', levels: DEEPSEEK_EFFORT, maxTokensField: 'max_tokens' },
  },
  {
    id: 'deepseek-reasoner',
    host: /(^|\.)deepseek\.com$/,
    model: /(reasoner|r1)/i,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },
  {
    id: 'deepseek-chat',
    host: /(^|\.)deepseek\.com$/,
    cap: { format: 'deepseek', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },
  {
    // GLM-5.3 / 5.3-flash:思考**强制常开** —— 官方已不支持 `thinking:{type:'disabled'}`(发了直接失败),
    // 深度改由 `reasoning_effort: low|high|max` 控,**缺省 max**。所以这条规则有两个职责:
    //   ① off:null —— 用户拨「关」被夹到最弱的 low,而不是发一个必然失败的 disabled;
    //   ② 把档位真发出去 —— 不发就是每次都按最贵的 max 跑(拨了低档静默烧钱,正是本表要防的失败模式)。
    // GLM-5.2 及更早仍可关思考,继续走下面的 zhipu-glm 老规则(它们的 effort 词表也不同,不合并)。
    id: 'zhipu-glm53',
    host: /(^|\.)(bigmodel\.cn|z\.ai)$/,
    model: /glm-5\.3/i,
    cap: { format: 'zai', levels: EFFORT_LHM, maxTokensField: 'max_tokens' },
  },
  {
    // GLM-5.2:七档 effort 全支持(官方词表 none/minimal/low/medium/high/xhigh/max,缺省 max)。
    // 不发 = 一直按最贵的 max 跑;和 5.3 是同一类静默烧钱,只是它还能关思考。
    id: 'zhipu-glm52',
    host: /(^|\.)(bigmodel\.cn|z\.ai)$/,
    model: /glm-5\.2/i,
    cap: { format: 'zai', levels: GLM52_EFFORT, maxTokensField: 'max_tokens' },
  },
  {
    // GLM-4.7 / GLM-4.5V:官方深度思考对照表列为「强制思考,不可关闭」,但 5.1 及以下**不支持**
    // reasoning_effort —— 所以只有开关的一半:能开不能关,也没有深度档。
    id: 'zhipu-glm-always-on',
    host: /(^|\.)(bigmodel\.cn|z\.ai)$/,
    model: /glm-(4\.7|4\.5v)/i,
    cap: { format: 'zai', levels: TOGGLE_ALWAYS_ON, maxTokensField: 'max_tokens' },
  },
  {
    // 智谱 GLM(5.1 及更早的可关线):thinking:{type} 纯开关,**不认** reasoning_effort。
    id: 'zhipu-glm',
    host: /(^|\.)(bigmodel\.cn|z\.ai)$/,
    cap: { format: 'zai', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },
  // 百炼标准域名上的 Kimi:下面三条 dashscope 规则只看 host,不先截走会被发 Qwen 的 enable_thinking +
  // thinking_budget。maas 专属域名与其他网关走后面的 gateway-kimi-*。
  ...kimiGatewayRules('dashscope', /(^|\.)(dashscope\.aliyuncs\.com|dashscope-intl\.aliyuncs\.com|bailian\.aliyuncs\.com)$/),
  {
    // 百炼上的**纯思考**模型(官方:「纯思考模型无此参数」)—— qwen3.7-max 的两支 preview 快照,
    // 以及带 -thinking 后缀的型号。给它们发 enable_thinking 是发未知字段,一律什么都不发。
    id: 'dashscope-qwen-pure',
    host: /(^|\.)(dashscope\.aliyuncs\.com|dashscope-intl\.aliyuncs\.com|bailian\.aliyuncs\.com)$/,
    model: /qwen3\.7-max-(preview|2026-05-17)|thinking/i,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },
  {
    // Qwen3.8 系:预算量级与 3.x 完全不同(见 QWEN38_BUDGETS)。
    id: 'dashscope-qwen38',
    host: /(^|\.)(dashscope\.aliyuncs\.com|dashscope-intl\.aliyuncs\.com|bailian\.aliyuncs\.com)$/,
    model: /qwen3\.8/i,
    cap: { format: 'qwen', levels: QWEN38_BUDGETS, maxTokensField: 'max_tokens' },
  },
  {
    // 阿里百炼 DashScope:Qwen3 系 enable_thinking + thinking_budget。
    id: 'dashscope-qwen',
    host: /(^|\.)(dashscope\.aliyuncs\.com|dashscope-intl\.aliyuncs\.com|bailian\.aliyuncs\.com)$/,
    cap: { format: 'qwen', levels: QWEN_BUDGETS, maxTokensField: 'max_tokens' },
  },
  {
    // Kimi K3(2026-07):思考常开不可关,深度用**顶层** reasoning_effort(low/high/max,缺省 max)。
    // 老规则把它当普通 moonshot 模型走 prefix —— 一个协议字段都不发 = 永远跑最贵的 max 档。
    id: 'moonshot-k3',
    host: /(^|\.)moonshot\.(cn|ai)$/,
    model: /^kimi-k3/i,
    cap: KIMI_K3_CAP,
  },
  {
    // 火山方舟(豆包 Doubao):thinking:{type} 与 reasoning_effort 都收,但 effort 词表是
    // minimal/low/medium/high(minimal 即不思考),**没有 'none'**。此前它只被 KNOWN_GATEWAY
    // 的通用规则兜着,关思考时发的正是 'none'。只发 effort 一个字段,不叠 thinking:{type}。
    // ⚠️ 必须带 model 条件:方舟上还转售 GLM / DeepSeek / Kimi / Qwen,只按 host 命中会把它们
    // 全部吞掉(它们本该落到后面的模型族规则),等于给它们发豆包专用的 effort 词表。
    id: 'volcengine-doubao',
    host: /(^|\.)volces\.com$/,
    model: /doubao/i,
    cap: { format: 'openai-effort', levels: DOUBAO_EFFORT, maxTokensField: 'max_tokens' },
  },
  {
    // Moonshot Kimi(K2 及更早):thinking 模型自带,普通模型无档可调;两者都不认 reasoning_effort。
    id: 'moonshot-thinking',
    host: /(^|\.)moonshot\.(cn|ai)$/,
    model: /thinking/i,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },
  {
    id: 'moonshot',
    host: /(^|\.)moonshot\.(cn|ai)$/,
    cap: { format: 'prefix', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },
  {
    // 阶跃 StepFun:step-3.5-flash-2603 只收 low/high(官方定价页),排在通用规则之前。
    id: 'stepfun-35-flash-2603',
    host: /(^|\.)stepfun\.com$/,
    model: /^step-3\.5-flash-2603/i,
    cap: { format: 'openai-effort', levels: EFFORT_LH, maxTokensField: 'max_tokens' },
  },
  {
    // step-5-preview / step-3.7-flash / step-3.5-flash:reasoning_effort low/medium/high。能不能关思考
    // 官方没写 → off:null(夹到 low,不发未知的 'none')。⚠️ 必须带 model:同 host 还挂
    // step-1o-turbo-vision、step-tts-*、stepaudio-*,官方没说它们收不收 reasoning_effort(未知字段不发)。
    // 推理内容回传官方也没写,先不进 compatWireMessages 的放行名单;流式 delta.reasoning 引擎已能读。
    id: 'stepfun',
    host: /(^|\.)stepfun\.com$/,
    model: /^step-(3\.[5-9]|5)/i,
    cap: { format: 'openai-effort', levels: EFFORT_LMH, maxTokensField: 'max_tokens' },
  },

  // ── 聚合网关 ───────────────────────────────────────────────────────────
  {
    // OpenRouter 转发的 Gemini 3/4:同样关不掉思考,且同 gemini-openai-compat-3 不发 temperature
    // (OpenRouter 把它原样转给 Google)。和下面那条共用档表,只多 dropTemperature。
    id: 'openrouter-gemini-3',
    host: /(^|\.)openrouter\.ai$/,
    model: /gemini-[34]/i,
    cap: { format: 'openrouter', levels: { ...EFFORT_OPENROUTER, off: null }, maxTokensField: 'max_tokens', dropTemperature: true },
  },
  {
    // OpenRouter 归一层用 effort:'none' 表达关思考,但对模型元数据里 `mandatory: true`
    // (思考不可关)的型号会被上游拒。保持 openrouter 形态不变,只把 off 这一格关掉。
    id: 'openrouter-mandatory-reasoning',
    host: /(^|\.)openrouter\.ai$/,
    model: /glm-5\.3|kimi-k3|grok-4\.[5-9]/i,
    cap: { format: 'openrouter', levels: { ...EFFORT_OPENROUTER, off: null }, maxTokensField: 'max_tokens' },
  },
  {
    id: 'openrouter',
    host: /(^|\.)openrouter\.ai$/,
    cap: { format: 'openrouter', levels: EFFORT_OPENROUTER, maxTokensField: 'max_tokens' },
  },
  {
    // xAI:grok-3-mini 只有 low/high 两档;grok-4 起不接受 reasoning_effort。
    id: 'xai-grok-mini',
    host: /(^|\.)x\.ai$/,
    model: /grok-3-mini/i,
    cap: { format: 'openai-effort', levels: EFFORT_LH, maxTokensField: 'max_tokens' },
  },
  {
    // grok-4.5 / 4.6:reasoning_effort 又回来了(4.5 认 low/medium/high;4.6 起多一档 xhigh,
    // 且官方明说不支持 xhigh 的型号**把它当 high 处理**、不报错 —— 故一条规则覆盖两代够用)。
    // 思考不可关 → off:null。grok-4 与 grok-4.20-reasoning/non-reasoning 收到该参数会**报错**,
    // 继续落下面的 'none' 兜底(default-deny:没实证的型号一律不发)。
    id: 'xai-grok-effort',
    host: /(^|\.)x\.ai$/,
    model: /grok-4\.[5-9]/i,
    cap: {
      format: 'openai-effort',
      levels: { off: null, minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' },
      maxTokensField: 'max_tokens',
    },
  },
  {
    id: 'xai-grok',
    host: /(^|\.)x\.ai$/,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },

  // ── 族规则(仅在已知宽松网关上生效)────────────────────────────────────
  {
    // Generic gateway support is not evidence of a reasoning knob on Qwen2.5-VL.
    id: 'gateway-qwen25-vl',
    host: KNOWN_GATEWAY,
    model: /(^|\/)qwen2\.5-vl(?:-|$)/i,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-qwen38',
    host: KNOWN_GATEWAY,
    model: /qwen-?3\.8/i,
    cap: { format: 'qwen', levels: QWEN38_BUDGETS, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-qwen3',
    host: KNOWN_GATEWAY,
    model: /qwen-?3|qwen3/i,
    cap: { format: 'qwen', levels: QWEN_BUDGETS, maxTokensField: 'max_tokens' },
  },
  {
    // 网关转售的 GLM-5.3(`zai-org/GLM-5.3` 之类):同样关不掉思考,同样要发 effort。
    // ⚠️ 本段整体在 `openrouter` 规则之后 —— OpenRouter 上的 glm-5.3 继续走它的 reasoning:{effort} 归一层。
    id: 'gateway-glm53',
    host: KNOWN_GATEWAY,
    model: /glm-5\.3/i,
    cap: { format: 'zai', levels: EFFORT_LHM, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-glm52',
    host: KNOWN_GATEWAY,
    model: /glm-5\.2/i,
    cap: { format: 'zai', levels: GLM52_EFFORT, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-glm-always-on',
    host: KNOWN_GATEWAY,
    model: /glm-(4\.7|4\.5v)/i,
    cap: { format: 'zai', levels: TOGGLE_ALWAYS_ON, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-glm',
    host: KNOWN_GATEWAY,
    model: /glm-/i,
    cap: { format: 'zai', levels: TOGGLE, maxTokensField: 'max_tokens' },
  },
  // 网关上的 Kimi K3 / K3.1 Pro / K2.8 Preview:此前落到 gateway-generic,关思考发 'none'(K3.1 Pro 回 400)、
  // max 档被夹成 high。
  ...kimiGatewayRules('gateway', KNOWN_GATEWAY),
  {
    id: 'gateway-self-reasoning',
    host: KNOWN_GATEWAY,
    model: SELF_REASONING,
    cap: { format: 'none', levels: FIXED, maxTokensField: 'max_tokens' },
  },
  {
    id: 'gateway-generic',
    host: KNOWN_GATEWAY,
    cap: { format: 'openai-effort', levels: EFFORT_LMH_OFF, maxTokensField: 'max_tokens' },
  },
];

// ── 解析 ────────────────────────────────────────────────────────────────────

export interface CapabilityQuery {
  /** Explicit capability from a registered single-inference plugin source. */
  thinkingLevels?: readonly ThinkingLevel[];
  /** 端点根(直连的 provider.baseUrl / 托管的 default_base_url)。 */
  baseUrl?: string;
  /** provider id / 名。 */
  provider?: string;
  /** 发给厂商的真实模型 id(apiModelId 优先;没有就用 modelId)。 */
  modelId?: string;
  /** 直连协议标记(anthropic-messages / openai-responses)。 */
  protocol?: string;
  /** Forsion 托管由服务端决定协议,兼容网关地址只用于直连规则。 */
  hosted?: boolean;
}

function hostOf(baseUrl: string | undefined): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return '';
  }
}

function pathOf(baseUrl: string | undefined): string {
  if (!baseUrl) return '';
  try {
    return new URL(baseUrl).pathname;
  } catch {
    return '';
  }
}

/** 端点 + 模型 → 能力。永远返回一条(兜底 prefix),调用方无需判空。 */
export function resolveModelCapability(q: CapabilityQuery): ModelCapability {
  if (q.thinkingLevels?.length) return { rule: 'plugin', format: 'none', maxTokensField: 'max_tokens',
    levels: Object.fromEntries(q.thinkingLevels.filter(isThinkingLevel).map(level => [level, level])) };
  const host = hostOf(q.baseUrl);
  const urlPath = pathOf(q.baseUrl);
  const model = q.modelId || '';
  // 托管服务按真实模型名发送 Responses,包括 OpenAI 命名空间和网关快照。
  // 此处只对托管目录和状态生效,自带 key 的第三方网关仍保留自己的协议能力。
  if (q.hosted && /^gpt-6\.3-astra$/i.test(model.replace(/^openai\//i, '').replace(/-\d{4}-\d{2}-\d{2}$/, ''))) {
    return { rule: 'hosted-astra', ...ASTRA_CAP };
  }
  const provider = q.provider || '';
  const protocol = q.protocol || '';

  for (const r of RULES) {
    if (r.protocol && !r.protocol.test(protocol)) continue;
    if (r.host && !(host && r.host.test(host))) continue;
    if (r.urlPath && !r.urlPath.test(urlPath)) continue;
    if (r.provider && !r.provider.test(provider)) continue;
    if (r.model && !r.model.test(model)) continue;
    if (!r.protocol && !r.host && !r.provider && !r.model && !r.urlPath) continue; // 空规则不算命中
    return { rule: r.id, ...r.cap };
  }

  // 兜底:自带思考的模型别再灌 prefix 废话,其余给系统提示兜底。
  return SELF_REASONING.test(model)
    ? { rule: 'default-self-reasoning', format: 'none', levels: FIXED, maxTokensField: 'max_tokens' }
    : { rule: 'default', ...DEFAULT_CAP };
}

/** 该能力实际支持的档位(levels 里非 null 的)。UI 据此收窄可选项。 */
export function supportedThinkingLevels(cap: ModelCapability): ThinkingLevel[] {
  return THINKING_LEVELS.filter((l) => cap.levels[l] !== null && cap.levels[l] !== undefined);
}

/**
 * 把用户请求的档位夹到模型真支持的档上。
 * 规则:请求档可用就用;否则**先往下**找更弱的档(宁可少想别报错),下面没有再往上找;
 * 一个都没有 → 'off'。模型强制思考(off:null)时请求 off 会落到最弱的可用档。
 */
export function clampThinkingLevel(cap: ModelCapability, level: ThinkingLevel): ThinkingLevel {
  if (cap.levels[level] !== null && cap.levels[level] !== undefined) return level;
  if (level === 'off') return THINKING_ON_LEVELS.find((l) => cap.levels[l] != null) ?? 'off';
  const idx = THINKING_ON_LEVELS.indexOf(level);
  for (let i = idx - 1; i >= 0; i--) {
    const l = THINKING_ON_LEVELS[i];
    if (cap.levels[l] != null) return l;
  }
  for (let i = idx + 1; i < THINKING_ON_LEVELS.length; i++) {
    const l = THINKING_ON_LEVELS[i];
    if (cap.levels[l] != null) return l;
  }
  return cap.levels.off !== null && cap.levels.off !== undefined ? 'off' : 'off';
}

// ── 下发 ────────────────────────────────────────────────────────────────────

/** Claude 预算思考:留给正文的最小输出额度。 */
const MIN_OUTPUT_TOKENS = 1024;
/**
 * 未指定 max_tokens 时,为预算 / 自适应思考补的上限(取所有 Claude 型号都吃得下的保守值)。
 * 服务端 anthropicStream 的 DEFAULT_MAX_TOKENS 同值;openaiCompat 的 CLAUDE_THINKING_HEADROOM 加上后台调用的正文上限也不超过它。
 */
export const CLAUDE_MAX_TOKENS_CEILING = 32000;

/** prefix 兜底的系统提示(英文——模型提示一律英文)。 */
const PREFIX_INSTRUCTIONS: Record<Exclude<ThinkingLevel, 'off'>, string> = {
  minimal: 'Answer directly. Only pause to think when the question is genuinely ambiguous.',
  low: 'Before answering, briefly plan your approach in one or two sentences, then respond.',
  medium:
    'Think through the problem step by step before responding. Consider edge cases and alternatives, then give a clear answer.',
  high: 'Reason carefully and exhaustively before answering. Break the problem into sub-problems, evaluate multiple approaches, surface assumptions, then give a detailed, well-justified answer.',
  xhigh:
    'Reason exhaustively before answering. Decompose the problem, enumerate the approaches worth considering, stress-test each against edge cases and failure modes, state your assumptions explicitly, then give a detailed, well-justified answer.',
  max: 'Reason exhaustively before answering. Decompose the problem, enumerate every approach worth considering, stress-test each against edge cases and failure modes, actively look for what your first answer would miss, state your assumptions explicitly, then give a detailed, well-justified answer.',
};

export interface ApplyThinkingResult {
  /** 夹紧后实际生效的档位(可能 ≠ 请求档)。 */
  effective: ThinkingLevel;
  /** 是否需要把请求改道 /v1/responses。 */
  viaResponses: boolean;
}

/**
 * 把思考档位写进 **OpenAI 形态** payload(两条推理面在此汇合)。
 * Anthropic / Responses / Gemini 的真实请求体由各自的转换器读这些字段再翻译,
 * 所以「档位怎么算」只有这一处,「字段怎么翻」在各转换器 —— 职责不重叠。
 *
 * @param appendSystem prefix 形态用:把兜底指令拼进系统提示(两侧的系统提示表示法不同,由调用方给)
 */
export function applyThinking(
  payload: any,
  level: ThinkingLevel,
  cap: ModelCapability,
  appendSystem?: (text: string) => void,
): ApplyThinkingResult {
  // 字段名/温度这类 quirk 与档位无关,先无条件修正。
  if (cap.dropTemperature) delete payload.temperature;
  if (cap.maxTokensField === 'max_completion_tokens' && payload.max_tokens != null) {
    payload.max_completion_tokens = payload.max_tokens;
    delete payload.max_tokens;
  }

  const effective = clampThinkingLevel(cap, level);
  const wire = cap.levels[effective];
  const on = effective !== 'off';
  const result: ApplyThinkingResult = { effective, viaResponses: false };

  switch (cap.format) {
    case 'none':
      break; // 模型自带思考,发什么都是噪音

    case 'prefix':
      if (on) appendSystem?.(PREFIX_INSTRUCTIONS[effective as Exclude<ThinkingLevel, 'off'>]);
      break;

    case 'openai-effort':
      if (typeof wire === 'string') payload.reasoning_effort = wire;
      result.viaResponses = !!cap.viaResponses && on;
      break;

    case 'openrouter':
      if (typeof wire === 'string') payload.reasoning = { effort: wire };
      break;

    case 'deepseek-messages':
      payload.thinking = { type: on ? 'enabled' : 'disabled' };
      if (on) payload.output_config = { effort: wire };
      break;

    case 'anthropic-effort':
      if (!on) payload.thinking = { type: 'disabled' }; // display 在 disabled 上非法,不带
      else {
        // Claude 5 家族 display 缺省 'omitted' = 思考文本整段不回;Opus 5.5 / Fable 5.1 连工具调用之间的旁白
        // 也改走思考块 → 不要 summarized,UI 在工具间一片静默(官方 Opus 5.5 迁移指南)。计费与 display 无关。
        payload.thinking = { type: 'adaptive', display: 'summarized' };
        if (typeof wire === 'string') payload.output_config = { effort: wire };
        // max_tokens 同时封顶思考 + 正文。调用方没给就落到转换器的 8192 缺省,xhigh / max 档一轮思考就能吃光,
        // 上游 stop_reason=max_tokens 且零正文 →「Upstream output limit reached」(2026-10-25 用户反馈,Opus 5.5 max 档)。
        if (!(typeof payload.max_tokens === 'number' && payload.max_tokens > 0)) payload.max_tokens = CLAUDE_MAX_TOKENS_CEILING;
      }
      break;

    case 'anthropic-budget':
      if (!on) payload.thinking = { type: 'disabled' };
      else if (typeof wire === 'number') {
        // Claude 强制 max_tokens > budget_tokens。调用方给了上限就把预算夹进去,没给就补一个。
        const cap0 = typeof payload.max_tokens === 'number' && payload.max_tokens > 0 ? payload.max_tokens : 0;
        let budget = wire;
        if (cap0) {
          if (cap0 - MIN_OUTPUT_TOKENS < 1024) {
            payload.thinking = { type: 'disabled' }; // 额度小到装不下思考,老实关掉
            result.effective = 'off';
            break;
          }
          budget = Math.min(budget, cap0 - MIN_OUTPUT_TOKENS);
        } else {
          payload.max_tokens = Math.min(budget + 4096, CLAUDE_MAX_TOKENS_CEILING);
        }
        payload.thinking = { type: 'enabled', budget_tokens: budget };
      }
      break;

    case 'gemini-budget':
      if (typeof wire === 'number') {
        payload.generationConfig = payload.generationConfig || {};
        payload.generationConfig.thinkingConfig = { thinkingBudget: wire, includeThoughts: on };
      }
      break;

    case 'qwen':
      payload.enable_thinking = on;
      if (on && typeof wire === 'number') payload.thinking_budget = wire;
      break;

    case 'qwen-chat-template':
      payload.chat_template_kwargs = { enable_thinking: on, preserve_thinking: true };
      break;

    // 两家线上形态字面相同(历史上分开写,DeepSeek V4 与 GLM-5.3 先后加了 effort 后已无差异)。
    // 深度可调的族在 levels 里给字符串档;老的纯开关族 levels 是布尔 → 只发开关,不发未知字段。
    case 'zai':
    case 'deepseek':
      payload.thinking = { type: on ? 'enabled' : 'disabled' };
      if (on && typeof wire === 'string') payload.reasoning_effort = wire;
      break;
  }

  return result;
}

// ── 视觉(图像识别)能力 ──────────────────────────────────────────────────────
/**
 * **黑名单制**:2026 年的主流对话模型绝大多数原生多模态,所以默认当作**有视觉**,只登记已知的
 * 纯文本族。误判方向是刻意选的——判错「有视觉」→ 图发过去 provider 直接报错(用户立刻看得见);
 * 判错「无视觉」→ 白跑一次辅助模型、丢掉原图细节(静默劣化,最难发现)。宁可默认放行。
 *
 * 覆盖顺序:显式 override(托管面 admin 在模型上标 supportsVision=false / 直连 provider 的
 * noVisionModelIds)> 本表。表刻意保持短:新模型不断出,靠标注比靠猜准。
 *
 * ⚠️**同族规则不要钉版本号**。原来写 `deepseek-(chat|coder|reasoner|v3|r1)`,DeepSeek-V4-Pro
 * 一出就漏网,被判成能看图 → 整 run 以「The model is not a VLM」报废(2026-08-04 实例)。
 * 一整族都没视觉的,按族写 + 反查排除已知的视觉分支,别按型号枚举。
 */
const NO_VISION_PATTERNS: readonly RegExp[] = [
  /(^|[-_])(embedding|embed|rerank|reranker|tts|whisper|moderation)([-_.]|$)/i, // 非对话模型
  /^gpt-3\.5/i,
  /^o1-(mini|preview)/i,
  /^(text|davinci|babbage|curie|ada)-/i,
  // DeepSeek 官方线整族纯文本,除视觉分支:deepseek-vl*(不在官方 API)、`*vision*`,以及 2026-09-10
  // 起的 Flash 线 —— V4.1 Flash(`deepseek-flash`)原生收图,退役别名 `deepseek-v4-flash` /
  // `deepseek-v4-flash-vision-exp` 也由它回答。Forsion 云端那行的 id 至今是 `deepseek-v4-flash`,
  // 而后台的 supportsVision=true 不算标注(见 visionOverrideOf),判错 = 图被转给辅助模型、主模型
  // 看不到原图(2026-10-19 用户报)。`deepseek-v4-pro` 仍纯文本。网关上纯文本的开放权重 V4-Flash
  // 判错是「图发过去报错」那个看得见的方向,由 admin 标 false / noVisionModelIds 兜。
  /^deepseek-(?!vl|.*vision|(?:v4(?:\.1)?-)?flash)/i,
  // GLM-5.3 官方文档明写「目前仅支持处理文本模态信息」。**但 5.3-Flash 是原生多模态**
  // (GLM-5 系首个原生多模态模型,收图片/视频)—— 同族里一支纯文本一支能看图,必须反查排除,
  // 否则把 Flash 判成无视觉 = 白跑辅助模型 + 丢原图(静默劣化,本表最不愿意的方向)。
  /^glm-5\.3(?!-flash)($|[-.])/i,
  /(^|[-_])qwq([-_.]|$)/i, // QwQ 推理模型纯文本
];

/**
 * 模型是否能直接「看」图。override 来自后端标注(null/undefined = 没标注 → 查表)。
 *
 * ⚠️只拿**裸模型名**(最后一个 `/` 之后)去匹配,绝不匹配 providerId 段:
 * `text-generation-webui/llava-v1.6-mistral-7b` 是个货真价实的视觉模型,匹配全串会被 `text-`
 * 规则误杀(2026-07-27 Codex 评审实例)。反过来「命名里带分隔符的别名漏网」(`azure-gpt-3.5-turbo`)
 * 是**刻意接受**的:漏网 → 图发过去 provider 报错,用户当场看得见;误伤 → 静默劣化。见上方误判方向。
 */
export function modelSupportsVision(modelId: string, override?: boolean | null): boolean {
  if (typeof override === 'boolean') return override;
  const id = (modelId || '').trim();
  if (!id) return true; // 未知模型不拦(见上:默认放行)
  const bare = id.slice(id.lastIndexOf('/') + 1);
  return !NO_VISION_PATTERNS.some((re) => re.test(bare));
}
