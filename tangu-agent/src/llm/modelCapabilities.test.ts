import { describe, it, expect } from 'vitest';
import {
  resolveModelCapability,
  clampThinkingLevel,
  supportedThinkingLevels,
  normalizeThinkingLevel,
  applyThinking,
  modelSupportsVision,
  type ThinkingLevel,
} from './modelCapabilities.js';

/**
 * 能力表的回归仪器。新增/改规则先在这里加一行断言,再动 applyThinking。
 * 「拨了档位却什么都没发」这类静默失败,只有矩阵测试能挡住。
 */

const cap = (q: Parameters<typeof resolveModelCapability>[0]) => resolveModelCapability(q);
const apply = (q: Parameters<typeof resolveModelCapability>[0], level: ThinkingLevel, payload: any = {}) => {
  const sys: string[] = [];
  const r = applyThinking(payload, level, cap(q), (t) => sys.push(t));
  return { payload, sys, ...r };
};

describe('resolveModelCapability — 路由矩阵', () => {
  const cases: Array<[string, Parameters<typeof resolveModelCapability>[0], string]> = [
    ['OpenAI GPT-6.1 Sol', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.1-sol' }, 'openai-gpt61-sol'],
    ['Codex GPT-6.1 Sol 请求', { protocol: 'openai-responses', modelId: 'gpt-6.1-sol' }, 'codex-gpt61-sol'],
    ['Codex GPT-6.1 Sol 目录', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6.1-sol' }, 'codex-gpt61-sol'],
    // 6.2 Sol / Astra 与 6.1 Sol 同表(11-17 后端 400 原文:low…max,none / minimal 均拒)
    ['OpenAI GPT-6.2 Sol', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.2-sol' }, 'openai-gpt61-sol'],
    ['OpenAI GPT-6.2 Astra', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.2-astra' }, 'openai-gpt61-sol'],
    ['Codex GPT-6.2 Sol 请求', { protocol: 'openai-responses', modelId: 'gpt-6.2-sol' }, 'codex-gpt61-sol'],
    ['Codex GPT-6.2 Astra 目录', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6.2-astra' }, 'codex-gpt61-sol'],
    ['OpenAI GPT-6.3 Astra', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.3-astra' }, 'openai-astra'],
    ['Codex GPT-6.3 Astra 请求', { protocol: 'openai-responses', modelId: 'gpt-6.3-astra' }, 'codex-astra'],
    ['Codex GPT-6.3 Astra 目录', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6.3-astra' }, 'codex-astra'],
    ['Forsion hosted GPT-6.3 Astra', { provider: 'external', baseUrl: 'https://gateway.test/v1', modelId: 'openai/gpt-6.3-astra-2026-12-11', hosted: true }, 'hosted-astra'],
    ['Third-party GPT-6.3 Astra BYOK keeps its endpoint rules', { provider: 'external', baseUrl: 'https://gateway.test/v1', modelId: 'gpt-6.3-astra' }, 'default'],
    ['未知 GPT-6.3 变体不预支档位', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.3-sol' }, 'openai-nonreasoning'],
    ['未知 GPT-6.2 变体不预支档位', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.2-luna' }, 'openai-nonreasoning'],
    // ⚠️ 判别式:6.1 Terra 认 none(10-27 后端 400 原文),必须落 Sol/Luna 表,不能跟 6.1 Sol 进 Astra 表
    ['OpenAI GPT-6.1 Terra', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.1-terra' }, 'openai-gpt6'],
    ['Codex GPT-6.1 Terra 请求', { protocol: 'openai-responses', modelId: 'gpt-6.1-terra' }, 'codex-gpt6'],
    ['Codex GPT-6.1 Terra 目录', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6.1-terra' }, 'codex-gpt6'],
    ['未知 GPT-6.1 变体不预支档位', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6.1-luna' }, 'openai-nonreasoning'],
    ['OpenAI GPT-6 Astra', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6-astra' }, 'openai-astra'],
    ['OpenAI GPT-6 Sol', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6-sol' }, 'openai-gpt6'],
    ['OpenAI GPT-6 Luna', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6-luna' }, 'openai-gpt6'],
    ['Codex GPT-6 Astra 请求', { protocol: 'openai-responses', modelId: 'gpt-6-astra' }, 'codex-astra'],
    // ⚠️ 判别式:改前 Sol / Luna 落 codex-subscription 的通用档表,minimal 原样上 wire(后端 400)
    ['Codex GPT-6 Sol 请求', { protocol: 'openai-responses', modelId: 'gpt-6-sol' }, 'codex-gpt6'],
    ['Codex GPT-6 Luna 请求', { protocol: 'openai-responses', modelId: 'gpt-6-luna' }, 'codex-gpt6'],
    ['Codex GPT-6 Astra 目录(无协议标记)', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6-astra' }, 'codex-astra'],
    ['Codex GPT-6 Sol 目录(无协议标记)', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-6-sol' }, 'codex-gpt6'],
    ['未知网关不预支 Astra 协议', { baseUrl: 'https://proxy.example/v1', modelId: 'gpt-6-astra' }, 'default'],
    ['未知 GPT-6 变体不预支 GPT-6 档位', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-6-other' }, 'openai-nonreasoning'],
    ['OpenAI gpt-5.6+', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-luna' }, 'openai-gpt5-latest'],
    ['OpenAI gpt-5.5', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.5' }, 'openai-gpt5'],
    ['OpenAI gpt-5.5-pro', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.5-pro' }, 'openai-gpt5-pro'],
    ['OpenAI o 系', { baseUrl: 'https://api.openai.com/v1', modelId: 'o3-mini' }, 'openai-o-series'],
    ['OpenAI gpt-4o', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4o-mini' }, 'openai-nonreasoning'],
    ['Claude 自适应', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-4.8' }, 'anthropic-adaptive'],
    // ⚠️ 官方 id 是**连字符**形态,旧正则只认点号 → 真 id 全落 budget → 400。这是本轮的判别式用例。
    ['Claude Opus 4.7(连字符真 id)', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-4-7' }, 'anthropic-adaptive'],
    ['Claude Opus 5', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-5' }, 'anthropic-adaptive'],
    ['Claude Fable 5(思考常开)', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-fable-5' }, 'anthropic-always-on'],
    // ⚠️ 判别式:Opus 5.5 是 Adaptive (always on),disabled 直接 400;改前它落 anthropic-adaptive(可关)
    ['Claude Opus 5.5(思考常开)', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-5-5' }, 'anthropic-always-on'],
    ['Anthropic API key(Opus 5.5)', { protocol: 'anthropic-messages', modelId: 'claude-opus-5-5' }, 'anthropic-messages-always-on'],
    ['Claude 托管 provider(Opus 5.5)', { provider: 'anthropic', modelId: 'claude-opus-5-5' }, 'anthropic-provider-always-on'],
    // ⚠️ 判别式:Sonnet 5.5 同样不收 disabled(官方 thinking 表;它的最低档是 between_tools);改前落 anthropic-adaptive(可关)
    ['Claude Sonnet 5.5(思考关不掉)', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-5-5' }, 'anthropic-always-on'],
    ['Anthropic API key(Sonnet 5.5)', { protocol: 'anthropic-messages', modelId: 'claude-sonnet-5-5' }, 'anthropic-messages-always-on'],
    ['Claude 托管 provider(Sonnet 5.5)', { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }, 'anthropic-provider-always-on'],
    // ⚠️ 判别式:Haiku 5.5 只收自适应思考(enabled + budget_tokens 是 400);改前三个入口分别落 legacy / budget / budget
    ['Claude Haiku 5.5', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-haiku-5-5' }, 'anthropic-adaptive'],
    ['Anthropic API key(Haiku 5.5)', { protocol: 'anthropic-messages', modelId: 'claude-haiku-5-5' }, 'anthropic-messages-adaptive'],
    ['Claude 托管 provider(Haiku 5.5)', { provider: 'anthropic', modelId: 'claude-haiku-5-5' }, 'anthropic-provider-adaptive'],
    // 反例:Opus 5 仍能关;它的日期快照不许被常开规则的两位小版本口子吞掉
    ['Claude Opus 5 日期快照', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-5-20260601' }, 'anthropic-adaptive'],
    // 反例:老款带日期的 id 在族名后直接跟八位日期,不许被两位小版本口子当成自适应族
    ['Claude 3.5 Haiku 带日期', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-3-5-haiku-20241022' }, 'anthropic-legacy'],
    ['Claude 3.7 Sonnet 带日期', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-3-7-sonnet-20250219' }, 'anthropic-budget'],
    // 4.6 及更早仍是手动扩展思考,不许被自适应族吞掉
    ['Claude Sonnet 4.6', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4-6' }, 'anthropic-budget'],
    ['Claude Opus 4.5 快照', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-4-5-20251101' }, 'anthropic-budget'],
    ['Claude Haiku 4.5', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-haiku-4-5-20251001' }, 'anthropic-budget'],
    ['Claude 托管 provider(5 家族)', { provider: 'anthropic', modelId: 'claude-sonnet-5' }, 'anthropic-provider-adaptive'],
    ['Claude 托管 provider(4.6)', { provider: 'anthropic', modelId: 'claude-sonnet-4-6' }, 'anthropic-provider'],
    ['Claude 预算', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4-20250514' }, 'anthropic-budget'],
    ['Claude 旧款', { baseUrl: 'https://api.anthropic.com', modelId: 'claude-3-5-haiku' }, 'anthropic-legacy'],
    ['Codex 订阅', { protocol: 'openai-responses', modelId: 'gpt-5.5-codex' }, 'codex-subscription'],
    // 后端对 gpt-5.6-luna 发 minimal 回 400
    ['Codex GPT-5.6 Luna 请求', { provider: 'codex', protocol: 'openai-responses', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-5.6-luna' }, 'codex-gpt56'],
    ['导入的 API key(responses 协议)不套 Codex 的 5.6 表', { provider: 'imported', protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-luna' }, 'codex-subscription'],
    ['中转(responses 协议)不套 Codex 的 5.6 表', { provider: 'relay', protocol: 'openai-responses', baseUrl: 'https://relay.example/v1', modelId: 'gpt-5.6-luna' }, 'codex-subscription'],
    ['gpt-5.60 不是 5.6', { provider: 'codex', protocol: 'openai-responses', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-5.60' }, 'codex-subscription'],
    ['OpenAI gpt-5.6 带日期后缀', { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-2026-07-01' }, 'openai-gpt5-latest'],
    ['Codex GPT-5.6 Luna 目录', { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId: 'gpt-5.6-luna' }, 'codex-gpt56'],
    ['Anthropic API key(5 家族)', { protocol: 'anthropic-messages', modelId: 'claude-sonnet-5' }, 'anthropic-messages-adaptive'],
    ['Anthropic API key(4.6)', { protocol: 'anthropic-messages', modelId: 'claude-sonnet-4-6' }, 'anthropic-messages'],
    ['Gemini 兼容层', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelId: 'gemini-2.5-flash' }, 'gemini-openai-compat'],
    ['Gemini 托管 pro', { provider: 'gemini', modelId: 'gemini-2.5-pro' }, 'gemini-native-nodisable'],
    ['Gemini 3 托管', { provider: 'google', modelId: 'gemini-3.1-pro-preview' }, 'gemini-native-3'],
    // Gemini 4 同样关不掉思考:不许落到可关的 gemini-native / gemini-openai-compat / openrouter 通用规则
    ['Gemini 4 托管', { provider: 'gemini', modelId: 'gemini-4-argon' }, 'gemini-native-3'],
    ['Gemini 4 兼容层', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelId: 'gemini-4-argon' }, 'gemini-openai-compat-3'],
    ['OpenRouter Gemini 4', { baseUrl: 'https://openrouter.ai/api/v1', modelId: 'google/gemini-4-argon' }, 'openrouter-gemini-3'],
    ['Gemini 2.5-flash 托管(可关)', { provider: 'gemini', modelId: 'gemini-2.5-flash' }, 'gemini-native'],
    ['Gemini 3 兼容层', { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelId: 'gemini-3-flash-preview' }, 'gemini-openai-compat-3'],
    // ⚠️ 同一个 host,只有路径能区分原生 REST 与兼容层;而调用方**同时**传 provider 与 baseUrl。
    // provider 规则若排在前面,配了兼容层地址的 provider 会拿到原生 generationConfig(静默失效)。
    ['provider=google + 兼容层地址', { provider: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelId: 'gemini-3.1-pro' }, 'gemini-openai-compat-3'],
    ['provider=gemini + 原生 REST 地址', { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', modelId: 'gemini-3.1-pro' }, 'gemini-native-3'],
    ['火山方舟转售的 GLM(不该被豆包规则吞)', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', modelId: 'zai-org/GLM-5.3' }, 'gateway-glm53'],
    ['DeepSeek V4 flash', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-v4-flash' }, 'deepseek-v4'],
    ['DeepSeek V4 pro', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-v4-pro' }, 'deepseek-v4'],
    // V4.1 Flash 的现役 id 没有 v4 字样:曾落到 deepseek-chat 的纯开关规则,档位静默失效
    ['DeepSeek V4.1 flash', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-flash' }, 'deepseek-v4'],
    // 反例:不收裸 `deepseek-pro`,否则 deepseek-prover-* 数学模型被一起吞
    ['DeepSeek prover', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-prover-v2' }, 'deepseek-chat'],
    // 反例:v4 规则必须锚在 `deepseek-v4` 前缀,别把同 host 上的自定义 id 一起吞了。
    ['DeepSeek 自定义含 v4', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'myv4legacy' }, 'deepseek-chat'],
    ['假冒 deepseek 域名', { baseUrl: 'https://notdeepseek.com/v1', modelId: 'deepseek-v4-flash' }, 'default'],
    ['DeepSeek reasoner', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-reasoner' }, 'deepseek-reasoner'],
    ['DeepSeek chat', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-chat' }, 'deepseek-chat'],
    ['智谱 GLM', { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-4.6' }, 'zhipu-glm'],
    ['智谱 GLM-5.3', { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-5.3' }, 'zhipu-glm53'],
    ['z.ai GLM-5.3-flash', { baseUrl: 'https://api.z.ai/api/paas/v4', modelId: 'glm-5.3-flash' }, 'zhipu-glm53'],
    // 5.2 仍可关思考、effort 词表也不同(七档全支持)→ 自己一条规则,不许被 5.3 规则吞
    ['智谱 GLM-5.2', { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-5.2' }, 'zhipu-glm52'],
    ['智谱 GLM-4.7(强制思考)', { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-4.7' }, 'zhipu-glm-always-on'],
    ['智谱 GLM-4.5V(强制思考)', { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-4.5v' }, 'zhipu-glm-always-on'],
    ['火山方舟豆包', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', modelId: 'doubao-seed-2-0-pro' }, 'volcengine-doubao'],
    ['百炼纯思考模型', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.7-max-preview' }, 'dashscope-qwen-pure'],
    ['DashScope Qwen', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3-max' }, 'dashscope-qwen'],
    ['DashScope Qwen3.8', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.8-max' }, 'dashscope-qwen38'],
    ['DashScope Qwen3.7', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.7-plus' }, 'dashscope-qwen'],
    ['DeepSeek V4 视觉实验版', { baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-v4-flash-vision-exp' }, 'deepseek-v4'],
    ['Kimi thinking', { baseUrl: 'https://api.moonshot.cn/v1', modelId: 'kimi-k2-thinking' }, 'moonshot-thinking'],
    ['Kimi K3', { baseUrl: 'https://api.moonshot.ai/v1', modelId: 'kimi-k3' }, 'moonshot-k3'],
    ['Kimi K3.1 Pro', { baseUrl: 'https://api.moonshot.ai/v1', modelId: 'kimi-k3.1-pro-highspeed' }, 'moonshot-k3'],
    // 生产 Kimi 行走百炼专属 maas 域名 / 硅基;此前落到 gateway-generic
    ['百炼 Kimi K3.1 Pro', { baseUrl: 'https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'kimi/kimi-k3.1-pro' }, 'gateway-kimi-k3'],
    ['百炼 Kimi K2.8 Preview', { baseUrl: 'https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'kimi/kimi-k2.8-preview' }, 'gateway-kimi-k28'],
    ['百炼标准域名 Kimi(不许被 dashscope-qwen 吞)', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'kimi/kimi-k3.1-pro' }, 'dashscope-kimi-k3'],
    ['硅基 Kimi K3', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'moonshotai/Kimi-K3' }, 'gateway-kimi-k3'],
    // K2.7-code 不在本规则(思考字段是 thinking:{type},不是 reasoning_effort)
    ['硅基 Kimi K2.7 Code', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'moonshotai/Kimi-K2.7-Code' }, 'gateway-generic'],
    ['StepFun Step 5', { baseUrl: 'https://api.stepfun.com/v1', modelId: 'step-5-preview' }, 'stepfun'],
    ['StepFun 3.7 flash', { baseUrl: 'https://api.stepfun.com/v1', modelId: 'step-3.7-flash' }, 'stepfun'],
    ['StepFun 3.5 flash 2603(只收 low/high)', { baseUrl: 'https://api.stepfun.com/v1', modelId: 'step-3.5-flash-2603' }, 'stepfun-35-flash-2603'],
    // 反例:同 host 的非推理模型不许被发 reasoning_effort(官方没说收不收 → 未知字段不发)
    ['StepFun 视觉模型', { baseUrl: 'https://api.stepfun.com/v1', modelId: 'step-1o-turbo-vision' }, 'default'],
    ['OpenRouter', { baseUrl: 'https://openrouter.ai/api/v1', modelId: 'anthropic/claude-sonnet-4' }, 'openrouter'],
    ['Grok mini', { baseUrl: 'https://api.x.ai/v1', modelId: 'grok-3-mini' }, 'xai-grok-mini'],
    ['Grok 4.6', { baseUrl: 'https://api.x.ai/v1', modelId: 'grok-4.6' }, 'xai-grok-effort'],
    // grok-4 与 4.20 的 reasoning/non-reasoning 变体收到 reasoning_effort 会报错 → 继续走 none
    ['Grok 4', { baseUrl: 'https://api.x.ai/v1', modelId: 'grok-4' }, 'xai-grok'],
    ['Grok 4.20 reasoning', { baseUrl: 'https://api.x.ai/v1', modelId: 'grok-4.20-reasoning' }, 'xai-grok'],
    ['硅基流动 Qwen3', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'Qwen/Qwen3-235B-A22B' }, 'gateway-qwen3'],
    ['硅基流动 Qwen3.8', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'Qwen/Qwen3.8-2.4T-A95B' }, 'gateway-qwen38'],
    ['硅基流动 GLM-5.3', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'zai-org/GLM-5.3' }, 'gateway-glm53'],
    ['硅基流动 GLM-4.6', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'zai-org/GLM-4.6' }, 'gateway-glm'],
    // ⚠️ OpenRouter 上的 GLM-5.3 必须继续走 OpenRouter 自己的归一层(reasoning:{effort}),
    // 不能被 zai 族规则抢走改发厂商私有字段 —— 族规则整段刻意排在 openrouter 规则之后。
    // 但它是「思考不可关」的型号,归一层的 effort:'none' 会被上游拒 → 专门一条只改 off 的规则。
    ['OpenRouter GLM-5.3', { baseUrl: 'https://openrouter.ai/api/v1', modelId: 'z-ai/glm-5.3' }, 'openrouter-mandatory-reasoning'],
    ['OpenRouter 普通模型', { baseUrl: 'https://openrouter.ai/api/v1', modelId: 'openai/gpt-5.6' }, 'openrouter'],
    ['硅基流动 R1', { baseUrl: 'https://api.siliconflow.cn/v1', modelId: 'deepseek-ai/DeepSeek-R1' }, 'gateway-self-reasoning'],
    ['Ollama 本地', { baseUrl: 'http://localhost:11434/v1', modelId: 'llama3' }, 'default'],
    ['自建网关', { baseUrl: 'https://llm.mycorp.internal/v1', modelId: 'my-model' }, 'default'],
  ];
  it.each(cases)('%s → %s', (_name, q, ruleId) => {
    expect(cap(q).rule).toBe(ruleId);
  });
});

describe('未知端点零协议风险', () => {
  const unknown = { baseUrl: 'https://llm.mycorp.internal/v1', modelId: 'my-model' };

  it('只改系统提示,不下发任何厂商私有字段', () => {
    const { payload, sys } = apply(unknown, 'high');
    expect(payload).toEqual({}); // 一个字段都没往 body 里塞
    expect(sys).toHaveLength(1);
  });

  it('思考关 → 连系统提示也不动(与改造前行为一致)', () => {
    const { payload, sys } = apply(unknown, 'off');
    expect(payload).toEqual({});
    expect(sys).toHaveLength(0);
  });

  it('自带思考的模型不灌 prefix 废话', () => {
    const { sys } = apply({ baseUrl: 'https://llm.mycorp.internal/v1', modelId: 'my-qwq-32b' }, 'high');
    expect(sys).toHaveLength(0);
  });
});

describe('applyThinking — 各家线上形态', () => {
  it('OpenAI gpt-5 思考关:reasoning_effort=none + 剥 temperature + 不改道', () => {
    const { payload, viaResponses } = apply(
      { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-luna' },
      'off',
      { temperature: 0.7 },
    );
    expect(payload.reasoning_effort).toBe('none');
    expect(payload.temperature).toBeUndefined();
    expect(viaResponses).toBe(false);
  });

  it('OpenAI gpt-5 思考开:改道 responses + max_tokens 换名', () => {
    const { payload, viaResponses } = apply(
      { baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-luna' },
      'medium',
      { max_tokens: 1200 },
    );
    expect(payload.reasoning_effort).toBe('medium');
    expect(payload.max_tokens).toBeUndefined();
    expect(payload.max_completion_tokens).toBe(1200);
    expect(viaResponses).toBe(true);
  });

  it.each(['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra'])('%s 的目录与请求都只允许 low 起步,保留 max 真档', (modelId) => {
    for (const q of [
      { baseUrl: 'https://api.openai.com/v1', modelId },
      { protocol: 'openai-responses', modelId },
      { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId },
    ]) {
      expect(supportedThinkingLevels(cap(q))).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
      for (const level of ['off', 'minimal', 'low'] as const) {
        const result = apply(q, level, { temperature: 0.7 });
        expect(result.effective).toBe('low');
        expect(result.payload.reasoning_effort).toBe('low');
        expect(result.payload.temperature).toBeUndefined();
        expect(result.viaResponses).toBe(true);
      }
      expect(apply(q, 'max').payload.reasoning_effort).toBe('max');
    }
  });

  // 后端 400 原文(09-22 实测):Sol/Luna 合法值 = none/low/medium/high/xhigh/max —— 能关、没有 minimal,
  // 与 Astra(没有 none)不同,别合表。
  it.each(['gpt-6-sol', 'gpt-6-luna', 'gpt-6.1-terra'])('%s:off 发 none(官方路径留在 chat/completions),minimal 折到 low,max 真档', (modelId) => {
    for (const q of [
      { baseUrl: 'https://api.openai.com/v1', modelId },
      { protocol: 'openai-responses', modelId },
      { provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex', modelId },
    ]) {
      expect(supportedThinkingLevels(cap(q))).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max']);
      const off = apply(q, 'off', { temperature: 0.7 });
      expect(off.effective).toBe('off');
      expect(off.payload.reasoning_effort).toBe('none');
      expect(off.payload.temperature).toBeUndefined();
      expect(off.viaResponses).toBe(false);
      const minimal = apply(q, 'minimal');
      expect(minimal.effective).toBe('low');
      expect(minimal.payload.reasoning_effort).toBe('low');
      expect(minimal.viaResponses).toBe(true);
      expect(apply(q, 'max').payload.reasoning_effort).toBe('max');
    }
  });

  it('Codex 订阅拿得到档位(改造前这里永远是空的)', () => {
    const { payload, effective } = apply({ protocol: 'openai-responses', modelId: 'gpt-5.6-codex' }, 'xhigh');
    expect(payload.reasoning_effort).toBe('xhigh');
    expect(effective).toBe('xhigh');
  });

  it('Claude 订阅拿得到 thinking(改造前完全没有此字段)', () => {
    const { payload } = apply({ protocol: 'anthropic-messages', modelId: 'claude-sonnet-4-6' }, 'medium');
    expect(payload.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 });
  });

  it('⚠️Claude 5 / Opus 4.7+ 三个入口都不许再发 budget_tokens(发了是 400,不是降级)', () => {
    for (const q of [
      { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-4-7' },
      { protocol: 'anthropic-messages', modelId: 'claude-sonnet-5' },
      { provider: 'anthropic', modelId: 'claude-opus-5' },
      { provider: 'claude-proxy', modelId: 'claude-fable-5' },
      { baseUrl: 'https://api.anthropic.com', modelId: 'claude-haiku-5-5' },
      { protocol: 'anthropic-messages', modelId: 'claude-haiku-5-5' },
    ]) {
      const { payload } = apply(q, 'high', { temperature: 0.7 });
      expect(payload.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
      expect(payload.output_config).toEqual({ effort: 'high' });
      expect(payload.thinking.budget_tokens).toBeUndefined();
      expect(payload.temperature).toBeUndefined(); // 非默认 temperature 在 Sonnet 5 上同样是 400
    }
  });

  it('Claude 自适应:能关思考;Fable 5 / Opus 5.5 / Sonnet 5.5 关不掉只能夹到最弱档', () => {
    // Opus 5 与 Haiku 5.5 的 disabled 只在 high 及以下合法:关的时候不带 effort(走模型缺省档),temperature 也得丢
    for (const modelId of ['claude-opus-5', 'claude-haiku-5-5']) {
      const off = apply({ baseUrl: 'https://api.anthropic.com', modelId }, 'off', { temperature: 0.7 });
      expect(off.payload).toEqual({ thinking: { type: 'disabled' } }); // 不带 effort / display:disabled+xhigh/max 与 disabled+display 都是 400
      expect(off.effective).toBe('off');
    }
    for (const q of [
      { baseUrl: 'https://api.anthropic.com', modelId: 'claude-fable-5' },
      { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-5-5' },
      { protocol: 'anthropic-messages', modelId: 'claude-opus-5-5' },
      { provider: 'anthropic', modelId: 'claude-opus-5-5' },
      { baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-5-5' },
      { protocol: 'anthropic-messages', modelId: 'claude-sonnet-5-5' },
    ]) {
      const on = apply(q, 'off');
      expect(on.payload.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
      expect(on.payload.output_config).toEqual({ effort: 'low' });
      expect(on.effective).toBe('minimal');
    }
  });

  it('Claude 预算:未给 max_tokens 时自动补到大于预算', () => {
    const { payload } = apply({ baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4' }, 'high');
    expect(payload.thinking.budget_tokens).toBe(16384);
    expect(payload.max_tokens).toBeGreaterThan(payload.thinking.budget_tokens);
  });

  it('Claude 预算:给了小 max_tokens 时把预算夹进去而不是超发', () => {
    const { payload } = apply({ baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4' }, 'max', {
      max_tokens: 4096,
    });
    expect(payload.thinking.budget_tokens).toBe(4096 - 1024);
    expect(payload.max_tokens).toBe(4096);
  });

  it('Claude 预算:额度小到装不下思考就老实关掉', () => {
    const { payload, effective } = apply({ baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4' }, 'high', {
      max_tokens: 1500,
    });
    expect(payload.thinking).toEqual({ type: 'disabled' });
    expect(effective).toBe('off');
  });

  it('Claude 自适应:thinking:adaptive + output_config.effort(max 是真档,别再折成 xhigh)', () => {
    const { payload } = apply({ baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-4.8' }, 'max');
    expect(payload.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(payload.output_config).toEqual({ effort: 'max' });
  });

  it('Claude 自适应:未给 max_tokens 时补足上限(否则 8192 缺省被 max 档思考吃光),给了就不动', () => {
    const target = { baseUrl: 'https://api.anthropic.com', modelId: 'claude-opus-5-5' };
    expect(apply(target, 'max').payload.max_tokens).toBe(32000);
    expect(apply(target, 'low', { max_tokens: 1600 }).payload.max_tokens).toBe(1600);
  });

  it('Codex 订阅的 gpt-5.6:minimal 不可选,请求 minimal 报的和发的都是 low;导入的 key 和中转照原样发', () => {
    const q = (baseUrl: string) => ({ protocol: 'openai-responses', baseUrl, modelId: 'gpt-5.6-luna' });
    const codex = q('https://chatgpt.com/backend-api/codex');
    expect(supportedThinkingLevels(cap(codex))).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(apply(codex, 'minimal')).toMatchObject({ effective: 'low', payload: { reasoning_effort: 'low' } });
    for (const url of ['https://api.openai.com/v1', 'https://relay.example/v1']) expect(apply(q(url), 'minimal').payload.reasoning_effort).toBe('minimal');
  });
  it('gpt-5.6 起 effort 有真 max;5.5 到 xhigh 为止;两代都没有 minimal', () => {
    const oa = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.openai.com/v1', modelId: m }, lv).payload;
    expect(oa('gpt-5.6-luna', 'max').reasoning_effort).toBe('max');
    expect(oa('gpt-5.5', 'max').reasoning_effort).toBe('xhigh');
    // 官方模型页:5.5 与 5.6 的档表都是 none/low/medium/high/xhigh(+5.6 的 max),没有 minimal
    for (const m of ['gpt-5.6-luna', 'gpt-5.5']) expect(oa(m, 'minimal').reasoning_effort).toBe('low');
  });

  it('gpt-5.x-pro:最低只到 medium,且永远改道 Responses', () => {
    const pro = (lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.5-pro' }, lv);
    expect(pro('off').payload.reasoning_effort).toBe('medium'); // 关不掉,也没有 low
    expect(pro('low').payload.reasoning_effort).toBe('medium');
    expect(pro('max').payload.reasoning_effort).toBe('xhigh');
    expect(pro('off').viaResponses).toBe(true); // pro 不支持 chat/completions
    expect(supportedThinkingLevels(cap({ baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.5-pro' })))
      .not.toContain('off');
  });

  it('Kimi K3:顶层 reasoning_effort(low/high/max),思考不可关', () => {
    const k3 = (lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.moonshot.ai/v1', modelId: 'kimi-k3' }, lv);
    expect(k3('low').payload).toEqual({ reasoning_effort: 'low' });
    expect(k3('max').payload).toEqual({ reasoning_effort: 'max' });
    expect(k3('off').effective).toBe('minimal'); // 关不掉 → 夹到最弱档
    // K2 线仍然一个字段都不发(它们不认这个参数)
    expect(apply({ baseUrl: 'https://api.moonshot.cn/v1', modelId: 'kimi-k2-thinking' }, 'max').payload).toEqual({});
  });

  it('网关上的 Kimi K3 系:只发 low/high/max,不给关,不发 temperature', () => {
    const q = { baseUrl: 'https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'kimi/kimi-k3.1-pro' };
    const k = (lv: Parameters<typeof apply>[1]) => apply(q, lv, { temperature: 0.7 }).payload;
    expect(k('off').reasoning_effort).toBe('low'); // 不发 'none'
    expect(k('medium').reasoning_effort).toBe('high'); // 不发 'medium'
    expect(k('max').reasoning_effort).toBe('max'); // 不再被夹成 high
    expect(k('high').temperature).toBeUndefined();
    expect(supportedThinkingLevels(cap(q))).not.toContain('off');
  });

  it('网关上的 Kimi K2.8 Preview:同词表但能关(百炼实测 none → 不思考)', () => {
    const q = { baseUrl: 'https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', modelId: 'kimi/kimi-k2.8-preview' };
    expect(apply(q, 'off').payload.reasoning_effort).toBe('none');
    expect(apply(q, 'max').payload.reasoning_effort).toBe('max');
    expect(supportedThinkingLevels(cap(q))).toContain('off');
  });

  it('Grok 4.5+:reasoning_effort 回来了;grok-4 与 4.20 变体仍然什么都不发', () => {
    const x = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.x.ai/v1', modelId: m }, lv).payload;
    expect(x('grok-4.6', 'xhigh').reasoning_effort).toBe('xhigh');
    expect(x('grok-4.5', 'medium').reasoning_effort).toBe('medium');
    expect(x('grok-4.5', 'max').reasoning_effort).toBe('xhigh'); // 不支持 xhigh 的型号官方按 high 处理
    expect(x('grok-4', 'max')).toEqual({});
    expect(x('grok-4.20-reasoning', 'max')).toEqual({});
  });

  it('Qwen:enable_thinking + thinking_budget', () => {
    const on = apply({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3-max' }, 'low');
    expect(on.payload).toMatchObject({ enable_thinking: true, thinking_budget: 2048 });
    const off = apply({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3-max' }, 'off');
    expect(off.payload).toEqual({ enable_thinking: false });
  });

  it('智谱 GLM / DeepSeek chat:thinking:{type}', () => {
    expect(apply({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-4.6' }, 'high').payload.thinking)
      .toEqual({ type: 'enabled' });
    expect(apply({ baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-chat' }, 'off').payload.thinking)
      .toEqual({ type: 'disabled' });
  });

  it('DeepSeek V4:thinking:{type} + reasoning_effort(只发 low/high/max)', () => {
    const ds = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.deepseek.com/v1', modelId: m }, lv).payload;
    expect(ds('deepseek-v4-flash', 'low')).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(ds('deepseek-v4-pro', 'max')).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' });
    // 'medium' 不是官方档位 → 必须落到 high,绝不原样上 wire。
    expect(ds('deepseek-v4-flash', 'medium').reasoning_effort).toBe('high');
    // 关思考时不带 effort(DeepSeek 非思考模式不认它)。
    expect(ds('deepseek-v4-flash', 'off')).toEqual({ thinking: { type: 'disabled' } });
    // 老 chat 线仍是纯开关,不许因本次改动多出 reasoning_effort。
    expect(ds('deepseek-chat', 'high')).toEqual({ thinking: { type: 'enabled' } });
  });

  it('DeepSeek V4.1 Flash(deepseek-flash):三档真上 wire,关思考不带 effort', () => {
    const ds = (lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-flash' }, lv).payload;
    expect(ds('low')).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(ds('medium').reasoning_effort).toBe('high');
    expect(ds('max').reasoning_effort).toBe('max');
    expect(ds('off')).toEqual({ thinking: { type: 'disabled' } });
  });

  it('Gemini 3/4:思考关不掉 —— 拨「关」不许发 none / thinkingBudget:0;temperature 不发,2.5 照旧', () => {
    const compat = { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelId: 'gemini-4-argon' };
    const native = { provider: 'gemini', modelId: 'gemini-4-argon' };
    expect(supportedThinkingLevels(cap(compat))).not.toContain('off');
    expect(supportedThinkingLevels(cap(native))).not.toContain('off');
    const c = apply(compat, 'off', { temperature: 0.7 });
    expect(c.effective).toBe('minimal');
    expect(c.payload).toEqual({ reasoning_effort: 'low' }); // 没有 'none',也没有 temperature
    const n = apply(native, 'off', { temperature: 0.7 });
    expect(n.effective).toBe('minimal');
    expect(n.payload.generationConfig.thinkingConfig.thinkingBudget).not.toBe(0);
    expect(n.payload.temperature).toBeUndefined();
    expect(apply({ ...compat, modelId: 'gemini-3.8-flash' }, 'low', { temperature: 0.7 }).payload.temperature).toBeUndefined();
    // OpenRouter 转发的 Gemini 4:同样不发 none、不发 temperature
    const or = apply({ baseUrl: 'https://openrouter.ai/api/v1', modelId: 'google/gemini-4-argon' }, 'off', { temperature: 0.7 });
    expect(or.payload).toEqual({ reasoning: { effort: 'minimal' } });
    // 弃用说明只针对 3+;2.5 不动
    expect(apply({ provider: 'gemini', modelId: 'gemini-2.5-pro' }, 'low', { temperature: 0.7 }).payload.temperature).toBe(0.7);
    expect(apply({ ...compat, modelId: 'gemini-2.5-flash' }, 'low', { temperature: 0.7 }).payload.temperature).toBe(0.7);
  });

  it('StepFun:reasoning_effort low/medium/high;3.5-flash-2603 只发 low/high;关不掉', () => {
    const sf = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://api.stepfun.com/v1', modelId: m }, lv);
    expect(sf('step-5-preview', 'medium').payload).toEqual({ reasoning_effort: 'medium' });
    expect(sf('step-5-preview', 'max').payload.reasoning_effort).toBe('high');
    expect(sf('step-5-preview', 'off').payload).toEqual({ reasoning_effort: 'low' }); // 不发未知的 'none'
    expect(sf('step-3.5-flash-2603', 'medium').payload.reasoning_effort).toBe('high');
    expect(sf('step-3.5-flash-2603', 'off').payload.reasoning_effort).toBe('low');
    expect(sf('step-1o-turbo-vision', 'high').payload.reasoning_effort).toBeUndefined();
  });

  it('GLM-5.3:思考关不掉 —— 拨「关」也发 enabled + 最弱档,绝不发 disabled', () => {
    const glm = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: m }, lv);
    // 官方已下线 thinking:{type:'disabled'} —— 发过去直接失败,故 off 被夹到 low。
    const off = glm('glm-5.3', 'off');
    expect(off.payload).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    expect(off.effective).toBe('minimal');
    // 不发 effort = 每次都按官方缺省的 max 跑(拨了低档静默烧钱)。三档都要真的上 wire。
    expect(glm('glm-5.3', 'medium').payload.reasoning_effort).toBe('high');
    expect(glm('glm-5.3-flash', 'max').payload.reasoning_effort).toBe('max');
    expect(supportedThinkingLevels(cap({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: 'glm-5.3' })))
      .not.toContain('off'); // 客户端据此把「关闭思考」标灰
    // 5.1 及更早才是纯开关,不许因本次改动多出 reasoning_effort
    expect(glm('glm-4.6', 'high').payload).toEqual({ thinking: { type: 'enabled' } });
    expect(glm('glm-4.6', 'off').payload).toEqual({ thinking: { type: 'disabled' } });
  });

  it('GLM-5.2:七档 effort 原样发;仍然可以关思考', () => {
    const glm = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: m }, lv).payload;
    expect(glm('glm-5.2', 'xhigh')).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'xhigh' });
    expect(glm('glm-5.2', 'minimal').reasoning_effort).toBe('minimal');
    expect(glm('glm-5.2', 'off')).toEqual({ thinking: { type: 'disabled' } }); // 关思考时不带 effort
  });

  it('GLM-4.7 / 4.5V:强制思考且无深度档 —— 只发开关,off 夹到最弱', () => {
    const g = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelId: m }, lv);
    expect(g('glm-4.7', 'off').payload).toEqual({ thinking: { type: 'enabled' } });
    expect(g('glm-4.7', 'off').effective).toBe('minimal');
    expect(g('glm-4.5v', 'max').payload.reasoning_effort).toBeUndefined(); // 5.1 及以下不认 effort
  });

  it('豆包:effort 只发它认的四档,永远不发 none', () => {
    const d = (lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', modelId: 'doubao-seed-2-0-pro' }, lv).payload;
    expect(d('off')).toEqual({ reasoning_effort: 'minimal' }); // minimal = 不思考
    expect(d('medium')).toEqual({ reasoning_effort: 'medium' });
    expect(d('max')).toEqual({ reasoning_effort: 'high' });
    for (const lv of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(['minimal', 'low', 'medium', 'high']).toContain(d(lv).reasoning_effort);
    }
  });

  it('Gemini 3 关不掉思考:请求 off 也不发 thinkingBudget:0', () => {
    const g3 = apply({ provider: 'google', modelId: 'gemini-3.1-pro-preview' }, 'off');
    expect(g3.effective).toBe('minimal');
    expect(g3.payload.generationConfig.thinkingConfig.thinkingBudget).toBe(512);
    // 2.5-flash 仍可关(不许把整族一起锁死)
    const f = apply({ provider: 'gemini', modelId: 'gemini-2.5-flash' }, 'off');
    expect(f.payload.generationConfig.thinkingConfig.thinkingBudget).toBe(0);
  });

  it('百炼纯思考模型不发 enable_thinking(官方:该参数不存在)', () => {
    const q = apply({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.7-max-preview' }, 'high');
    expect(q.payload).toEqual({});
    // 混合思考的正常型号不受影响
    expect(apply({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen3.8-max' }, 'high')
      .payload.enable_thinking).toBe(true);
  });

  it('⚠️Qwen3.8 与 Qwen3.x 的预算量级不同,别混用一张表', () => {
    const dash = (m: string, lv: Parameters<typeof apply>[1]) =>
      apply({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: m }, lv).payload;
    // 3.8:官方 0–262144、缺省 131072,effort 对照 low=4096 / medium=16384 / xhigh=262144
    expect(dash('qwen3.8-max', 'low')).toMatchObject({ enable_thinking: true, thinking_budget: 4096 });
    expect(dash('qwen3.8-max', 'medium').thinking_budget).toBe(16384);
    expect(dash('qwen3.8-max', 'xhigh').thinking_budget).toBe(262144);
    expect(dash('qwen3.8-max', 'max').thinking_budget).toBe(262144);
    // 最高档绝不能低于官方缺省预算(131072),否则是「拨到最高反而降智」
    expect(dash('qwen3.8-max', 'max').thinking_budget).toBeGreaterThanOrEqual(131072);
    // 3.x 老线仍是 1–32768 的量级
    for (const lv of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(dash('qwen3-max', lv).thinking_budget).toBeLessThanOrEqual(32768);
    }
    expect(dash('qwen3.8-max', 'off')).toEqual({ enable_thinking: false });
  });

  it('OpenRouter:reasoning:{effort}', () => {
    const { payload } = apply({ baseUrl: 'https://openrouter.ai/api/v1', modelId: 'openai/gpt-5' }, 'minimal');
    expect(payload.reasoning).toEqual({ effort: 'minimal' });
  });

  it('Gemini 托管:generationConfig.thinkingConfig', () => {
    const { payload } = apply({ provider: 'gemini', modelId: 'gemini-2.5-flash' }, 'medium');
    expect(payload.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 8192, includeThoughts: true });
  });

  it('自带思考的模型什么都不发', () => {
    const { payload } = apply({ baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-reasoner' }, 'max', {});
    expect(payload).toEqual({});
  });
});

describe('clampThinkingLevel — 降档', () => {
  it('模型没有的档位往下降', () => {
    const c = cap({ baseUrl: 'https://api.x.ai/v1', modelId: 'grok-3-mini' });
    expect(clampThinkingLevel(c, 'max')).toBe('max'); // max→'high' 有值,不算降档
    expect(supportedThinkingLevels(c)).not.toContain('off');
  });

  it('关不掉思考的模型:请求 off 落到最弱可用档', () => {
    const c = cap({ baseUrl: 'https://api.openai.com/v1', modelId: 'o3-mini' });
    expect(clampThinkingLevel(c, 'off')).toBe('minimal');
  });

  it('gpt-5 七档全支持', () => {
    const c = cap({ baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-5.6-luna' });
    expect(supportedThinkingLevels(c)).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('Gemini 2.5-pro 关不掉思考', () => {
    const c = cap({ provider: 'gemini', modelId: 'gemini-2.5-pro' });
    expect(supportedThinkingLevels(c)).not.toContain('off');
    expect(clampThinkingLevel(c, 'off')).toBe('minimal');
  });
});

describe('normalizeThinkingLevel — 旧值兼容', () => {
  it.each([
    [true, 'medium'],
    [false, 'off'],
    ['HIGH', 'high'],
    ['none', 'off'],
    ['enabled', 'medium'],
    ['xhigh', 'xhigh'],
    ['垃圾值', 'medium'],
    [undefined, 'medium'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeThinkingLevel(input)).toBe(expected);
  });

  it('可指定兜底档', () => {
    expect(normalizeThinkingLevel(undefined, 'off')).toBe('off');
  });
});

describe('modelSupportsVision — 黑名单制', () => {
  it('未登记的模型一律当作有视觉(默认放行,含未来新模型)', () => {
    for (const id of ['gpt-5', 'claude-sonnet-5', 'gemini-3-pro', 'qwen3-max', 'openai/gpt-6-turbo', '', '某个还没出的模型']) {
      expect(modelSupportsVision(id)).toBe(true);
    }
  });

  it('已知纯文本族判为无视觉', () => {
    for (const id of ['gpt-3.5-turbo', 'o1-mini', 'o1-preview', 'deepseek-chat', 'deepseek-reasoner', 'qwq-32b', 'text-embedding-3-large', 'whisper-1']) {
      expect(modelSupportsVision(id)).toBe(false);
    }
  });

  // 2026-08-04 实例:表里写 `deepseek-(chat|coder|reasoner|v3|r1)`,DeepSeek-V4-Pro 一出就漏网,
  // 被判成能看图 → 图原样发过去 → 整 run 以「The model is not a VLM」报废。同族规则不许钉版本号。
  it('⚠️DeepSeek 整族无视觉,不按型号枚举(新版本不许漏网)', () => {
    for (const id of ['DeepSeek-V4-Pro', 'deepseek-v4-pro', 'deepseek-v5', 'deepseek-r2', 'deepseek-chat']) {
      expect(modelSupportsVision(id)).toBe(false);
    }
    expect(modelSupportsVision('deepseek-vl2')).toBe(true); // 唯一的视觉分支不能被族规则吞掉
  });

  // 2026-08:DeepSeek 出了官方视觉分支、GLM-5.3 反过来是纯文本 —— 两个方向都得钉住。
  it('⚠️族规则要按能力反查排除:DeepSeek 视觉分支不能被整族吞掉', () => {
    expect(modelSupportsVision('deepseek-v4-flash-vision-exp')).toBe(true);
    expect(modelSupportsVision('deepseek-ai/DeepSeek-V4-Flash-Vision-Exp')).toBe(true);
    expect(modelSupportsVision('deepseek-v4-pro')).toBe(false); // 非视觉分支不受影响
  });

  // 2026-10-19 用户报:Forsion 云端 DeepSeek 那行 id 是 `deepseek-v4-flash`(官方别名,由 V4.1 Flash
  // 回答、能看图),后台标 supportsVision=true 不算 override → 整族规则判纯文本 → 图被转给辅助模型。
  it('⚠️DeepSeek V4.1 Flash 线能看图(新 id 与退役别名都算)', () => {
    for (const id of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017']) {
      expect(modelSupportsVision(id)).toBe(true);
    }
    expect(modelSupportsVision('deepseek-v4-flash', false)).toBe(false); // admin 标 false 仍压得住
  });

  // 2026-09-10:V4.1 Flash 的现役 id `deepseek-flash` 官方支持图像输入;同代的 v4-pro 仍是纯文本。
  it('⚠️DeepSeek V4.1 Flash 能看图,不能被整族吞;v4-pro 仍纯文本', () => {
    expect(modelSupportsVision('deepseek-flash')).toBe(true);
    expect(modelSupportsVision('deepseek-ai/DeepSeek-Flash')).toBe(true);
    expect(modelSupportsVision('deepseek-v4-pro')).toBe(false);
  });

  it('GLM-5.3 官方明写纯文本 → 走辅助识图;但 5.3-Flash 是原生多模态,不许一起吞', () => {
    expect(modelSupportsVision('glm-5.3')).toBe(false);
    expect(modelSupportsVision('glm-5.3-0815')).toBe(false);
    expect(modelSupportsVision('glm-5.3-flash')).toBe(true); // GLM-5 系首个原生多模态,收图片/视频
    expect(modelSupportsVision('zai-org/GLM-5.3-Flash')).toBe(true);
    expect(modelSupportsVision('zai-org/GLM-5.3')).toBe(false);
    expect(modelSupportsVision('glm-4.5v')).toBe(true); // 视觉分支不许被吞
    expect(modelSupportsVision('glm-5.2')).toBe(true); // 只收 5.3,别扩到整族
  });

  it('带 <providerId>/ 前缀的直连 id 同样命中(只拿裸模型名匹配)', () => {
    expect(modelSupportsVision('siliconflow/deepseek-chat')).toBe(false);
    expect(modelSupportsVision('ollama/qwq')).toBe(false);
    // 只是名字里含 "text" 不算(锚点要求 text- 在段首)
    expect(modelSupportsVision('my-text-model')).toBe(true);
  });

  it('⚠️providerId 段绝不参与匹配(误伤是最坏的方向)', () => {
    // text-generation-webui 托的 LLaVA 是货真价实的视觉模型;匹配全串会被 `text-` 规则误杀
    expect(modelSupportsVision('text-generation-webui/llava-v1.6-mistral-7b')).toBe(true);
    expect(modelSupportsVision('openrouter/deepseek-ai/DeepSeek-R1')).toBe(false); // 裸名仍命中
  });

  it('显式 override 压过表(admin 标注 / provider noVisionModelIds)', () => {
    expect(modelSupportsVision('gpt-5', false)).toBe(false);
    expect(modelSupportsVision('deepseek-chat', true)).toBe(true);
    expect(modelSupportsVision('deepseek-chat', null)).toBe(false); // null = 没标注 → 查表
  });
});
