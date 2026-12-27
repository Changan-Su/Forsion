/**
 * 上下文窗口的**自动识别**层 —— 手写族表(contextBudget 的 FAMILY_WINDOWS)之外的证据源。
 *
 * 背景:窗口值是入站 25%/50% 闸门、压缩触发线(窗口 − 预留)与界面进度环的分母。
 * 此前它只有「手写族表 + 128k 兜底」两档:族表没收录的新模型一律按 128k 算,64k 就开始绞上下文;
 * 而族表收录错了(报大了)则是另一头 —— 直接撞 provider 溢出、整轮请求失败。
 *
 * 这里加的是**回学**:上游拒收超长 prompt 时,报错文案里几乎总会写明真实上限
 * (OpenAI「maximum context length is N tokens」/ Anthropic「N tokens > M maximum」)。
 * 那是**该 key、该部署**上的实际限制,比任何目录数字都准。学到就落盘,下次请求直接用。
 *
 * 三条不变量(测试钉死):
 *   1. **只调小,不调大**。估值偏小只会早折叠(自愈),永远走不到 provider 的上限、也就学不到东西;
 *      所以「溢出」这件事本身就意味着估值 > 真实值。允许调大等于把「目录里的总窗口」当成输入预算
 *      (gpt-5 族总窗 400k、输入上限只有 272k —— 族表存的是后者,调大会把它顶回 400k 再撞一次)。
 *   2. **手动永远优先**:env 覆盖 / admin 在模型上填的窗口都压过学到的值。学到的值与人填的冲突时,
 *      不静默改人的配置,只体现在 source 标注上。
 *   3. **脏值不入库**:只认 400/413 + 解析出的数在 [4k, 10M] 区间内,否则宁可不学。
 *
 * ponytail: 学到的值**不过期**,也没有界面上的清除入口。厂商事后**调大**窗口时(Anthropic 一代之内
 * 就从 200k 提到过 1M),不变量①会拒绝这次调大,旧的小值会一直留着。今天的逃生口是 env 覆盖
 * `TANGU_MODEL_CONTEXT_WINDOWS` 或手删本文件。要根治:条目带上 learnedAt,超过 N 天降级为参考值,
 * 或在设置里露一个「清空自动识别到的窗口」按钮。
 */
import { perAccount } from '../core/accountScope.js';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tanguHome } from '../core/tanguHome.js';
import { LlmError } from '../core/types.js';
import { quotaExhaustedText } from '../llm/retry.js';

const file = (): string => join(tanguHome(), 'context-windows.json');

/** 合理区间:比 4k 小的不像窗口(多半是别的数字),比 10M 大的今天还不存在。 */
const MIN_TOKENS = 4_000;
const MAX_TOKENS = 10_000_000;

/**
 * 上游报错里的「真实上限」。**只收真实见过的措辞**——多认一种没见过的句式,
 * 就是多一种把无关数字学成窗口的机会(误学的方向是把估值调小,虽不致命但会白白早折叠)。
 */
const PATTERNS: readonly RegExp[] = [
  /maximum context length is\s+(\d+)/i, // OpenAI 及大量兼容实现
  />\s*(\d+)\s*maximum/i, // Anthropic:「prompt is too long: N tokens > M maximum」
];

/**
 * 「输入超长被拒」的措辞表(借 pi packages/ai overflow.ts 的实测集,每条背后一个 issue)。
 * 与 PATTERNS 分工:PATTERNS 要抠出**数字**(回学窗口),这张表只回答**是不是溢出**(压缩后重试)。
 * 只在 400/413 上判:别的状态码里出现这些词多半是转述,不是本次请求超长。
 */
const OVERFLOW_HINTS: readonly RegExp[] = [
  /prompt (?:is )?too long/i, // Anthropic、z.ai(「Prompt too long」)
  /prompt exceeds max length/i, // z.ai CN
  /request_too_large/i, // Anthropic 413
  /input is too long for requested model/i, // Bedrock
  /exceeds the context window/i, // OpenAI Completions / Responses
  /exceeds (?:the )?(?:model'?s )?maximum context length/i, // LiteLLM 等兼容代理
  /input token count.*exceeds the maximum/i, // Gemini
  /maximum prompt length is \d+/i, // xAI
  /reduce the length of the messages/i, // Groq
  /maximum context length is \d+ tokens/i, // OpenRouter 及多数兼容实现
  /exceeds (?:the )?maximum allowed input length/i, // OpenRouter / Poolside
  /is longer than the model'?s context length/i, // Together
  /exceeds the limit of \d+/i, // GitHub Copilot
  /exceeds the available context size/i, // llama.cpp
  /greater than the context length/i, // LM Studio
  /context window exceeds limit/i, // MiniMax
  /exceeded model token limit/i, // Kimi
  /too large for model with \d+ maximum context length/i, // Mistral
  /but the configured context size is/i, // DeepSeek server
  /model_context_window_exceeded/i, // z.ai
  /prompt too long; exceeded (?:max )?context length/i, // Ollama
  /range of input length should be/i, // DashScope / Qwen
  /context[_ ]length[_ ]exceeded/i, // 通用
  /too many tokens/i, // 通用
];

/**
 * 这次模型调用是不是「输入超出上下文窗口」被拒(→ agentLoop 强制压缩一次后重试本轮)。
 * 只认 LlmError 400/413:传输错 / 5xx / 429 各有自己的重试语义,不许混进来。
 */
export function isContextOverflowError(err: unknown): boolean {
  if (!(err instanceof LlmError)) return false;
  if (err.status !== 400 && err.status !== 413) return false;
  return isContextOverflowText(`${(err as { code?: string }).code || ''} ${err.message || ''}`);
}

function isContextOverflowText(text: string | undefined): boolean {
  const t = String(text || '');
  return parseContextLimit(t) !== undefined || OVERFLOW_HINTS.some((re) => re.test(t));
}

/** 限流 / 额度 / 预算的措辞:「Too many tokens per minute」「Monthly token budget exceeded: N tokens > M maximum」会撞上超长表。 */
const NOT_OVERFLOW = /rate[_ ]?limit|quota|budget|billing|usage[_ ]?limit|insufficient|concurrent|per[ _]?(?:minute|min|second|hour|day|month)\b|daily|monthly|\b[RT]PM\b/i;

/**
 * 摘要请求被拒后该不该缩小重发:在 isContextOverflowError 之上再排除限流 / 额度措辞(「too many tokens per minute」
 * 「token budget exceeded: N tokens > M maximum」也会以 400 送来)。错误码明确写着超长的不受正文影响。
 */
export function isSummaryInputOverflow(err: unknown): boolean {
  if (!isContextOverflowError(err)) return false;
  const { code, message } = err as LlmError & { code?: string };
  if (/^(?:context_length_exceeded|request_too_large|model_context_window_exceeded)$/i.test(String(code || ''))) return true;
  const t = `${code || ''} ${message || ''}`;
  return !NOT_OVERFLOW.test(t) && !quotaExhaustedText(t);
}

/**
 * 流里来的失败(Responses 的 error / response.failed、Anthropic 的 error 事件)是不是输入超长 —— 客户端据此按 400 抛
 * (agentLoop 压缩后重试、学真实上限)还是按 502 抛。没有状态码可看,只能靠 code 和正文:
 *  - code 写明超长 → 是;
 *  - 别的 code(server_error / overloaded_error / rate_limit_* / billing_* / usage_limit_reached …)→ 不是,不看正文
 *    (「Request exceeds the limit of 5000 concurrent requests」这类正文会撞上措辞表);只有 invalid_request(_error) 或没 code 才往下看;
 *  - 正文写着限流 / 额度 / 预算的 → 不是(否则会被压缩、那个数字会被学成窗口);其余按措辞表。
 */
export function isStreamContextOverflow(code: string | undefined, message: string | undefined): boolean {
  const c = String(code || '');
  if (/^(?:context_length_exceeded|request_too_large|model_context_window_exceeded)$/i.test(c)) return true;
  if (c && !/^invalid_request(?:_error)?$/i.test(c)) return false;
  const t = `${c} ${message || ''}`;
  return !NOT_OVERFLOW.test(t) && !quotaExhaustedText(t) && isContextOverflowText(t);
}

/** 从上游错误文案里抠出真实上限;认不出返回 undefined(认不出是安全的,乱认才危险)。 */
export function parseContextLimit(detail: string | undefined): number | undefined {
  const text = String(detail || '');
  if (!text) return undefined;
  for (const re of PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= MIN_TOKENS && n <= MAX_TOKENS) return Math.floor(n);
  }
  return undefined;
}

// 多账号模式按账号分(core/accountScope.ts:文件在账号 home 里);单人模式一个槽,行为不变。
const cacheSlot = perAccount((): { v: Record<string, number> | null } => ({ v: null }));
/** 单测模式:只在内存里学,绝不碰真家目录(否则跑一次测试就往用户 ~/.tangu 里塞测试数据)。 */
let memoryOnly = false;

function load(): Record<string, number> {
  const hit = cacheSlot().v;
  if (hit) return hit;
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8'));
    const out: Record<string, number> = {};
    for (const k of Object.keys(raw || {})) {
      const v = Number(raw[k]);
      if (Number.isFinite(v) && v >= MIN_TOKENS && v <= MAX_TOKENS) out[k] = Math.floor(v);
    }
    cacheSlot().v = out;
  } catch {
    cacheSlot().v = {}; // 没有文件 / 文件坏了都当空表——这是可重新学到的缓存,不是真源
  }
  return cacheSlot().v!;
}

/** 落盘尽力而为:临时文件 + rename,失败不影响本次运行(内存里的值照样生效)。 */
function persist(): void {
  if (!cacheSlot().v || memoryOnly) return;
  try {
    mkdirSync(tanguHome(), { recursive: true });
    const tmp = `${file()}.tmp`;
    writeFileSync(tmp, JSON.stringify(cacheSlot().v, null, 2), 'utf8');
    renameSync(tmp, file());
  } catch {
    /* 只读家目录 / 磁盘满:学到的值本轮仍可用,下次重新学 */
  }
}

/** 学到的窗口(没学到返回 undefined)。 */
export function learnedWindow(modelId: string | undefined | null): number | undefined {
  const id = String(modelId || '').trim();
  return id ? load()[id] : undefined;
}

/**
 * 从上游报错里回学。返回学到的值(没学到 undefined)。
 * @param status HTTP 状态码 —— 只有 400/413 才可能是「超长被拒」,其它状态里的数字不能信。
 */
export function learnFromUpstreamError(
  modelId: string | undefined | null,
  status: number,
  detail: string | undefined,
): number | undefined {
  const id = String(modelId || '').trim();
  if (!id || (status !== 400 && status !== 413)) return undefined;
  const n = parseContextLimit(detail);
  if (!n) return undefined;
  const store = load();
  // 不变量①:只调小。已经学到过更小的值就保留更小的那个(不同 key/部署可能限得更死)。
  if (store[id] != null && store[id] <= n) return store[id];
  store[id] = n;
  persist();
  return n;
}

/** 单测用:清空内存表(各用例互不污染;不碰磁盘)。 */
export function resetContextWindowStoreForTest(seed?: Record<string, number>): void {
  cacheSlot().v = seed ? { ...seed } : {};
  memoryOnly = true;
}
