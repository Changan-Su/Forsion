/**
 * OpenAI Responses API 客户端 —— Codex 订阅(ChatGPT Plus/Pro 额度)的推理通道。
 *
 * 与 openaiCompat / anthropicMessages 并列的第三条直连面。Codex 订阅不走 api.openai.com,而是
 * ChatGPT 后端 chatgpt.com/backend-api/codex/responses,且请求体是 Responses 形态(input items +
 * instructions),不是 chat-completions。multiBrain 据 PROTOCOL_MARK='openai-responses' 分发到这里。
 *
 * 无官方文档,wire format 全靠逆向——常量集中在文件顶部,失效优先核对这里:端点/headers/事件名。
 * SSE 流式;把 function_call 项归一回 OpenAI 形态 StreamResult(loop 零改动)。
 *
 * ⚠️ 私有契约,随官方变动易碎。account_id 缺失会 401(登录时从 id_token JWT 解出,见 providerOAuth)。
 */
import { sendWithEffort, confirmEffort } from './effortWire.js';
import { createHash, randomUUID } from 'node:crypto';
import type { StreamOpts, StreamResult } from '../seams/cloudBrain.js';
import { LlmError } from '../core/types.js';
import { isOverloadedLlmError, providerErrorMessage, withRetryAfter } from './retry.js';
import { isStreamContextOverflow } from '../services/contextWindowStore.js';
import { ACCOUNT_MARK, RUN_MARK, SESSION_MARK } from './openaiCompat.js';
import { buildOpenCodeHeaders, isOpenCodeHost } from './opencodeGo.js';
import { withStreamIdle, type StreamIdleGuard } from './streamIdle.js';
import { stringifyWellFormed } from './wellFormedJson.js';

// —— 逆向所得常量(易碎,集中于此)——
const BETA_HEADER = 'responses=experimental';
const ORIGINATOR = 'codex_cli_rs';
/** Codex 后端的粘性路由态头(codex-rs client.rs:155:首个响应里拿到、同 turn 内每请求回带、跨 turn 不带)。 */
const TURN_STATE_HEADER = 'x-codex-turn-state';

/**
 * 粘性路由实验(TANGU_CODEX_TURN_STATE=1)。key=runId —— **绝不跨 run 回带**(codex-rs 按 turn 取,
 * run 是我们这边最接近 turn 的边界);上游没给 run 身份就不回带,宁可测不出也不串。
 * ponytail: 进程内 Map + 200 条硬上限,不做 TTL —— 闸默认关,开了也只在一次台架里跑几十个 run。
 */
const turnStateByRun = new Map<string, string>();
const TURN_STATE_MAX_RUNS = 200;

function rememberTurnState(runId: string | undefined, value: string | null | undefined): void {
  if (!runId || !value) return;
  turnStateByRun.set(runId, value);
  if (turnStateByRun.size > TURN_STATE_MAX_RUNS) {
    const oldest = turnStateByRun.keys().next().value;
    if (oldest !== undefined) turnStateByRun.delete(oldest);
  }
}

/** 会话级稳定 session UUID:cacheKey 本身是 UUID 就直用;否则 md5 → UUID 形状;没有则回退随机。 */
export function stableSessionUuid(cacheKey?: unknown): string {
  const k = typeof cacheKey === 'string' ? cacheKey.trim() : '';
  if (!k) return randomUUID();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return k.toLowerCase();
  const h = createHash('md5').update(k).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * 过载换路由(只管带账号的订阅请求,即发 session_id 的那条路):session_id 决定请求落到哪一组后端。
 * 那组过载时,同一把键原样重发多半还会撞上它,每次要等十几到二十几秒才失败;换一把新键通常一秒内成功。
 * 于是过载一次就给这把键换一个随机后缀,之后用这把键的请求(本次重试、后续轮次、同 Agent 的别的会话)都走新路由,
 * 新路由的前缀缓存从这次起重新积累;没过载的键照旧用原值。映射按「端点 + 账号 + 键」分开,只存在本进程内存里:
 * 进程重启,或映射超过 OVERLOAD_REROUTE_MAX 条被挤掉最早的一条,这把键就回到原值,再过载再换。
 */
const overloadReroutes = new Map<string, string>();
const OVERLOAD_REROUTE_MAX = 200;

const baseRoutingKey = (cacheKey: unknown): string => (typeof cacheKey === 'string' ? cacheKey.trim() : '');
const rerouteScope = (baseUrl: string, payload: any, k: string): string => `${baseUrl}\n${String(payload?.[ACCOUNT_MARK] ?? '')}\n${k}`;

/** 这次请求实际用的路由键:这把键在这个端点、这个账号下过载过,就用换过的那把。 */
export function routedSessionKey(baseUrl: string, payload: any): string | undefined {
  const k = baseRoutingKey(payload?.prompt_cache_key);
  if (!k) return undefined;
  return overloadReroutes.get(rerouteScope(baseUrl, payload, k)) ?? k;
}

/** sentKey = 这次请求发出时用的路由键。并发的请求各自过载时只换一次:映射已经被别人换过(当前值 ≠ sentKey),迟到的失败不再动它。 */
function rerouteAfterOverload(baseUrl: string, payload: any, sentKey: string | undefined, runId: string | undefined, err: unknown): void {
  if (!payload?.[ACCOUNT_MARK] || !sentKey || !isOverloadedLlmError(err)) return;
  if (routedSessionKey(baseUrl, payload) !== sentKey) return;
  const k = baseRoutingKey(payload.prompt_cache_key);
  const scope = rerouteScope(baseUrl, payload, k);
  overloadReroutes.delete(scope);
  overloadReroutes.set(scope, `${k}#overload-${randomUUID().slice(0, 8)}`);
  if (overloadReroutes.size > OVERLOAD_REROUTE_MAX) {
    const oldest = overloadReroutes.keys().next().value;
    if (oldest !== undefined) overloadReroutes.delete(oldest);
  }
  // turn-state 也是粘性路由凭据:回带旧值会把换了键的请求又带回原来那组后端
  if (runId) turnStateByRun.delete(runId);
  console.warn('[codex] upstream overloaded; later requests with this routing key use a new session_id');
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (p?.type === 'text' ? String(p.text ?? '') : typeof p === 'string' ? p : '')).filter(Boolean).join('\n');
  }
  return content == null ? '' : String(content);
}

/** OpenAI 形态 payload → Responses 请求体。system→instructions、messages→input items、tools 扁平化。 */
export function openaiToResponsesBody(payload: any): any {
  const sysTexts: string[] = [];
  const input: any[] = [];

  for (const m of Array.isArray(payload.messages) ? payload.messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system') {
      const t = contentToText(m.content);
      if (t) sysTexts.push(t);
      continue;
    }
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: contentToText(m.content) });
      continue;
    }
    if (m.role === 'assistant') {
      // reasoning 延续性:本 run 内产生的 assistant 轮挂着原始 output items(reasoning/message/
      // function_call,含 encrypted_content)→ 原样回灌,不再由文本重建。OpenAI 契约:函数调用续轮
      // 必须带回 reasoning items,否则模型每轮从零重推理(官方口径 SWE-bench ~3% 差距,输出token也涨)。
      // 跨 run 水合的历史没有 items → 走下面的文本重建,优雅降级。
      if (Array.isArray(m.providerItems) && m.providerItems.length) {
        input.push(...m.providerItems);
        continue;
      }
      const text = typeof m.content === 'string' ? m.content : contentToText(m.content);
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
        input.push({ type: 'function_call', call_id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments || '{}' });
      }
      continue;
    }
    // user(可能带图片 parts)
    const parts = Array.isArray(m.content)
      ? m.content.map((p: any) => (p?.type === 'image_url' ? { type: 'input_image', image_url: p.image_url?.url } : { type: 'input_text', text: String(p?.text ?? '') }))
      : [{ type: 'input_text', text: contentToText(m.content) }];
    input.push({ type: 'message', role: 'user', content: parts });
  }

  const body: any = {
    model: payload.model,
    input,
    stream: true,
    store: false,
    // store:false 下要拿回可回灌的思考态,必须显式要 encrypted_content。**无条件发**(codex-rs 同款):
    // 缺省 effort 时服务端仍可能按模型默认思考,按档位门控会让延续性静默失效(Codex 评审二轮 #1);
    // 非思考响应只是没有该 item,include 本身零成本。本路径只通官方 OpenAI / Codex 订阅端点。
    include: ['reasoning.encrypted_content'],
  };
  // 思考档由 tuneOpenAiDirectPayload 按能力表写进 payload.reasoning_effort(官方直连与 Codex 订阅都走这里)。
  // summary:'auto' 让思考过程以 reasoning delta 流回(否则 UI 只见沉默);effort 'none' 时不发 summary
  // ——「不思考」与「要思考摘要」互斥,同发会被拒。headless 场景(bench/自动化)可经
  // payload.reasoning_summary='none' 关摘要省输出(codex 模型目录默认即 none;UI 会看不到思考过程)。
  if (payload.reasoning_effort) {
    body.reasoning =
      payload.reasoning_effort === 'none'
        ? { effort: 'none' }
        : { effort: payload.reasoning_effort, ...(payload.reasoning_summary === 'none' ? {} : { summary: 'auto' }) };
  }
  // GPT-5 系 verbosity(coding 预设下发 low,对齐 codex 模型默认;省可见正文的输出量)。
  if (payload.text_verbosity) body.text = { verbosity: payload.text_verbosity };
  // Fast 档(multiBrain 只在 Codex 订阅 + 目录列了 Fast 时写):Codex CLI 同款顶层字段。响应里的 service_tier 恒回 default,
  // 别拿它判断生效与否(10-25 抓 Codex CLI 自己的请求,同样回 default)。
  if (payload.service_tier) body.service_tier = payload.service_tier;
  // 官方 Responses(BYOK)支持 max_output_tokens;**订阅私有端点直接 400 拒**("Unsupported parameter")
  // ——未知端点绝不发未知字段。实证:self_brainstorm 真机首跑三席全灭、compaction 传 maxTokens 同病(07-31)。
  const cap = payload.max_completion_tokens ?? payload.max_tokens;
  if (cap && !payload[ACCOUNT_MARK]) body.max_output_tokens = cap;
  // 官方 Responses(BYOK,无 accountId)支持 body 级 prompt_cache_key;订阅私有端点不发未知字段。
  if (payload.prompt_cache_key && !payload[ACCOUNT_MARK]) body.prompt_cache_key = payload.prompt_cache_key;
  const instructions = sysTexts.join('\n\n');
  if (instructions) body.instructions = instructions;
  if (Array.isArray(payload.tools) && payload.tools.length) {
    body.tools = payload.tools
      .map((t: any) => {
        const fn = t?.function ?? t;
        if (!fn?.name) return null;
        return { type: 'function', name: fn.name, description: fn.description ?? '', parameters: fn.parameters ?? { type: 'object', properties: {} }, strict: false };
      })
      .filter(Boolean);
  }
  const tc = payload.tool_choice;
  if (tc === 'none' || tc === 'auto') body.tool_choice = tc;
  else if (tc && typeof tc === 'object' && tc.type === 'function') body.tool_choice = { type: 'function', name: tc.function?.name };
  return body;
}

/** Codex 订阅流式调用(OAuth Bearer + chatgpt-account-id);归一回 OpenAI 形态。 */
export async function streamOpenAiResponses(opts: StreamOpts): Promise<StreamResult> {
  const sentKey = routedSessionKey(opts.baseUrl, opts.payload);
  try {
    return await withStreamIdle(opts.signal, (guard) => runOpenAiResponsesStream(opts, guard, sentKey));
  } catch (err) {
    const runId = (opts.payload as any)?.[RUN_MARK];
    rerouteAfterOverload(opts.baseUrl, opts.payload, sentKey, typeof runId === 'string' && runId ? runId : undefined, err);
    throw err;
  }
}

async function runOpenAiResponsesStream(opts: StreamOpts, guard: StreamIdleGuard, sentKey: string | undefined): Promise<StreamResult> {
  const { apiKey, baseUrl, payload, onToken, onTextPart, onReasoning, onToolCallDelta } = opts;
  const accountId = (payload as any)?.[ACCOUNT_MARK];
  const runIdMark = (payload as any)?.[RUN_MARK];
  const runId = typeof runIdMark === 'string' && runIdMark ? runIdMark : undefined;
  const turnStateOn = process.env.TANGU_CODEX_TURN_STATE === '1';
  const body = openaiToResponsesBody(payload);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  // Codex 逆向头只在订阅路径(accountId 存在)发:官方 api.openai.com 带 OpenAI-Beta:
  // responses=experimental 会**静默压掉 reasoning summary**(A/B 实测同 body 0 vs 160 条 delta),
  // 表现为「开了思考却看不到思考过程」。官方 BYOK 走纯 Bearer。
  if (accountId) {
    headers['OpenAI-Beta'] = BETA_HEADER;
    headers.originator = ORIGINATOR;
    // session_id 按会话粘住(codex-rs 用整场会话同一 conversation UUID):每请求随机会打散
    // 服务端的缓存/路由粘性。cacheKey(=sessionId)非 UUID 形状时降级为哈希出的稳定 UUID。
    // 这把键过载过就换成新路由(routedSessionKey)。
    headers.session_id = stableSessionUuid(sentKey);
    headers['chatgpt-account-id'] = String(accountId);
    // 同 run 内回带上一次响应给的路由态(实验闸)。
    const prevTurnState = turnStateOn && runId ? turnStateByRun.get(runId) : undefined;
    if (prevTurnState) headers[TURN_STATE_HEADER] = prevTurnState;
  }
  // OpenCode Go 的 /responses 同样要求会话头(缺了 400,见 opencodeGo.ts):导入的 Codex 配置可能把它挂成 openai-responses。
  if (isOpenCodeHost(baseUrl)) Object.assign(headers, buildOpenCodeHeaders((payload as any)?.[SESSION_MARK] || runId));

  const response = await sendWithEffort('responses', baseUrl, apiKey, body, wire => fetch(`${baseUrl}/responses`, {
    method: 'POST',
    headers,
    body: stringifyWellFormed(wire),
    signal: guard.signal,
  }));
  // 取证:这个头**在不在**永远记一行(不记取值——它是路由凭据)。否则「上游根本没这个头」与
  // 「回带了但没效果」在实验报表里长得一模一样,B4① 判不了。
  const turnState = accountId ? response.headers?.get?.(TURN_STATE_HEADER) : null;
  if (accountId) {
    console.debug(
      `[codex] ${TURN_STATE_HEADER} ${turnState ? `present(len=${turnState.length})` : 'absent'}` +
        ` run=${runId || 'n/a'} echo=${turnStateOn ? 'on' : 'off'}`,
    );
  }
  // 请求在路上时这把键已被换路由(并发的另一次过载了):它带回的 turn-state 属于旧路由,不记
  if (turnStateOn && routedSessionKey(baseUrl, payload) === sentKey) rememberTurnState(runId, turnState);
  opts.onResponseStart?.();

  if (!response.ok || !response.body) {
    let detail = '';
    let resetsAtMs = 0;
    let code = '';
    try {
      const j: any = await response.json();
      detail = j?.error?.message || JSON.stringify(j).slice(0, 300);
      code = j?.error?.code || j?.error?.type || '';
      // Codex 订阅额度用尽:带上重置时间,否则用户只看到一句「usage limit」不知道等多久(PI-DSH 评审 R5)。
      // 绝对时刻(ISO)也写进去:界面据此说「X 点重置」;额度用完接力据 err.resetsAt 判重置前直接用后备。
      const resetsAt = Number(j?.error?.resets_at) || (Number(j?.error?.resets_in_seconds) ? Date.now() / 1000 + Number(j.error.resets_in_seconds) : 0);
      if (resetsAt && /usage/i.test(`${j?.error?.type || ''} ${j?.error?.code || ''} ${detail}`)) {
        resetsAtMs = resetsAt * 1000;
        detail += ` (resets in ~${Math.max(1, Math.round((resetsAtMs - Date.now()) / 60_000))} min, at ${new Date(resetsAtMs).toISOString()})`;
      }
    } catch { /* keep empty */ }
    const status = response.status || 502;
    throw withRetryAfter(Object.assign(new LlmError(status, providerErrorMessage(code, detail) || `Codex upstream error ${response.status}`), code ? { code } : {}, resetsAtMs ? { resetsAt: resetsAtMs } : {}), response.headers);
  }

  let content = '';
  let reasoning = '';
  let finishReason: string | undefined;
  let terminal = false;
  let filtered = false;
  const hasRefusal = (item: any): boolean =>
    item?.type === 'refusal' || (Array.isArray(item?.content) && item.content.some((part: any) => part?.type === 'refusal'));
  let incomplete = false; // response.incomplete(max_output_tokens 等):输出被截断,工具参数不可信
  // cached_tokens / reasoning_tokens 都不预置 0:上游没报时必须保持 undefined(报 0 = 真没命中/真没思考,
  // 是两回事)。预置 0 会让「上游压根没这个字段」在下游报表里长得和「明确报了 0」一模一样。
  const usage: {
    prompt_tokens: number;
    completion_tokens: number;
    cached_tokens?: number;
    cache_write_tokens: number;
    reasoning_tokens?: number;
  } = { prompt_tokens: 0, completion_tokens: 0, cache_write_tokens: 0 };
  // 完整 output items(reasoning/message/function_call,按 output_item.done 到达序):回给 loop 挂到
  // assistant 消息上,续轮原样回灌(reasoning 延续性)。截断响应(incomplete)不回——半截参数不可信。
  const outputItems: any[] = [];
  // function_call:按 item_id 累积,order 保留输出顺序
  const fnCalls = new Map<string, { id: string; name: string; arguments: string }>();
  const fnIndices = new Map<string, number>();
  const order: string[] = [];

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  guard.arm();
  while (true) {
    const { done, value } = await guard.read(reader);
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).replace(/^ /, '');
      if (!data || data === '[DONE]') continue;
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      const type: string = ev.type || '';
      if (type === 'response.refusal.delta' || type === 'response.refusal.done' ||
          ((type === 'response.content_part.added' || type === 'response.content_part.done') && hasRefusal(ev.part))) {
        filtered = true;
        guard.progress();
      }
      if (type === 'response.output_text.delta') {
        if (typeof ev.delta === 'string') {
          if (ev.delta) guard.progress();
          content += ev.delta;
          onToken?.(ev.delta);
        }
      } else if (type === 'response.output_item.added' && ev.item?.type === 'function_call') {
        const key = ev.item.id || ev.item_id || `fc_${ev.output_index ?? order.length}`;
        if (typeof ev.output_index === 'number') fnIndices.set(key, ev.output_index);
        if (!fnCalls.has(key)) {
          if ([ev.item.id, ev.item.call_id, ev.item.name, ev.item.arguments].some((v) => typeof v === 'string' && v)) guard.progress();
          fnCalls.set(key, { id: ev.item.call_id || ev.item.id || key, name: ev.item.name || '', arguments: ev.item.arguments || '' });
          order.push(key);
        }
      } else if (type === 'response.function_call_arguments.delta') {
        const key = ev.item_id || `fc_${ev.output_index ?? 0}`;
        const c = fnCalls.get(key);
        if (c && typeof ev.delta === 'string') {
          if (ev.delta) guard.progress();
          c.arguments += ev.delta;
          onToolCallDelta?.({ id: c.id, name: c.name, argsLen: c.arguments.length, args: c.arguments, argsDelta: ev.delta });
        }
      } else if (type.startsWith('response.reasoning') && type.endsWith('.delta')) {
        if (typeof ev.delta === 'string') {
          if (ev.delta) guard.progress();
          reasoning += ev.delta;
          onReasoning?.(ev.delta);
        }
      } else if (type === 'response.output_item.done' && ev.item && typeof ev.item === 'object') {
        if (hasRefusal(ev.item)) filtered = true;
        if (ev.item.type === 'message') onTextPart?.();
        // Some Codex batches deliver complete arguments only in the final item. Treat it as
        // authoritative; otherwise real parallel calls execute as {} despite correct history.
        if (ev.item.type === 'function_call') {
          const item = ev.item;
          const key = item.id || ev.item_id || `fc_${ev.output_index ?? order.length}`;
          if (typeof ev.output_index === 'number') fnIndices.set(key, ev.output_index);
          const previous = fnCalls.get(key);
          const complete = {
            id: item.call_id || previous?.id || item.id || key,
            name: item.name || previous?.name || '',
            arguments: typeof item.arguments === 'string' ? item.arguments : previous?.arguments || '',
          };
          if (!previous) order.push(key);
          fnCalls.set(key, complete);
          if (complete.arguments !== previous?.arguments) {
            guard.progress();
            const prefix = previous?.arguments || '';
            // Append only a missing suffix to live previews. A corrected non-prefix value is
            // delivered by the final tool_call event, never appended to stale preview JSON.
            const argsDelta = complete.arguments.startsWith(prefix) ? complete.arguments.slice(prefix.length) : '';
            onToolCallDelta?.({ id: complete.id, name: complete.name, argsLen: complete.arguments.length, args: complete.arguments, argsDelta });
          }
        }
        // 记 output_index 供收尾排序:正常 SSE 有序,但代理重排/实现差异下按 index 恢复原始输出序(防御)。
        outputItems.push({ __idx: typeof ev.output_index === 'number' ? ev.output_index : outputItems.length, item: ev.item });
      } else if (type === 'response.completed' || type === 'response.incomplete') {
        terminal = true;
        if (Array.isArray(ev.response?.output) && ev.response.output.some(hasRefusal)) filtered = true;
        // incomplete=响应被截断(常见 max_output_tokens;其他原因的半截参数同样不可信)
        // → 归一化为 finishReason:'length',让 agentLoop 的截断硬化把工具调用全部置错不执行。
        //   content_filter 例外,单独报(见下):它也不执行工具,但不续写。
        if (type === 'response.incomplete') {
          incomplete = true;
          // 安全审核拦下的单列出来(isSafetyStop):agentLoop 换固定文案、不进上下文;并进 length 会被当成写到上限去自动续写。
          if (ev.response?.incomplete_details?.reason === 'content_filter') filtered = true;
        }
        const u = ev.response?.usage;
        if (u) {
          usage.prompt_tokens = u.input_tokens || usage.prompt_tokens;
          usage.completion_tokens = u.output_tokens || usage.completion_tokens;
          const cached = u.input_tokens_details?.cached_tokens;
          if (typeof cached === 'number') usage.cached_tokens = cached;
          // 报了就赋值(**含 0**);没报保持缺席 —— 与 openaiCompat 同一条极性契约。
          const rt = u.output_tokens_details?.reasoning_tokens;
          if (typeof rt === 'number') usage.reasoning_tokens = rt;
        }
      } else if (type === 'response.failed' || type === 'error') {
        // 流里的失败(Codex 额度用完也会走这里):code 和重置时刻同 HTTP 429 那条路一样带上，额度接力才认得出、界面才说得出几点重置
        // 标准 error 事件的 code / message 在顶层(openai-node ResponseErrorEvent);Codex 有时包在 error 里
        const e = ev.response?.error || ev.error || ev;
        let msg = e.message || 'Codex stream error';
        const resetsAt = Number(e.resets_at) || (Number(e.resets_in_seconds) ? Date.now() / 1000 + Number(e.resets_in_seconds) : 0);
        if (resetsAt) msg += ` (resets in ~${Math.max(1, Math.round((resetsAt * 1000 - Date.now()) / 60_000))} min, at ${new Date(resetsAt * 1000).toISOString()})`;
        const code = e.code || (e === ev ? undefined : e.type);
        // 超长(HTTP 200 的流里送来 context_length_exceeded,借 magpie #4040)按 400 抛:走 agentLoop 的压缩后重试、学真实上限;
        // 按 502 抛会被当成网关抖动原样重发 3 次。额度类带着 code 仍是 502(retry.ts 按 code 认),其余照旧 502。
        const overflow = isStreamContextOverflow(code, msg);
        throw Object.assign(new LlmError(overflow ? 400 : 502, providerErrorMessage(code, msg)), { code }, resetsAt ? { resetsAt: resetsAt * 1000 } : {});
      }
    }
  }

  const toolCalls = order
    .map((key, fallbackIndex) => ({ key, index: fnIndices.get(key) ?? fallbackIndex }))
    .sort((a, b) => a.index - b.index)
    .map(({ key }) => fnCalls.get(key))
    .filter((c): c is { id: string; name: string; arguments: string } => !!c && !!c.name)
    .map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments || '{}' } }));

  finishReason = filtered ? 'content_filter' : incomplete ? 'length' : toolCalls.length ? 'tool_calls' : 'stop';
  if (usage.completion_tokens === 0 && content) usage.completion_tokens = Math.ceil(content.length / 4);

  const orderedItems = outputItems.sort((a, b) => a.__idx - b.__idx).map((o) => o.item);
  if (terminal) confirmEffort(response, finishReason, content, toolCalls.length);
  return { content, reasoning, toolCalls, usage, finishReason, ...(!terminal ? { streamEndedEarly: true } : {}), ...(filtered || incomplete || !orderedItems.length ? {} : { outputItems: orderedItems }) };
}
