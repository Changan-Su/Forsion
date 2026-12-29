/**
 * 工具借用当前对话的模型(ctx.askModel):一次带图的补全,边写边收。只有声明了 capabilities.hostModel 的工具拿得到。
 * 工具拿不到密钥、选不了模型;额度预检、扣费、用量记录同主循环,花费并进 run 的费用上限。
 * 上游受理之后才中止或出错的,有上游报的用量按用量结算,没有就按估算的提示词和已流出的字数。没受理的(连不上、被隐私规则拦下)不结算。
 */
import { toolModelTiming } from './toolModelTiming.js';
import { isSafetyStop } from '../contracts/safetyStop.js';
import { deps } from '../seams/runtime.js';
import type { ChatMessage } from '../core/types.js';
import { cacheWriteArg, cacheWriteLogTail, cacheWriteOf, type CacheWriteUsage } from '../seams/billing.js';
import { estimateMessagesTokens, estimateTokensRough } from './contextBudget.js';
import { toImageParts } from './imageAttachments.js';
import { LlmError } from '../core/types.js';
import { isRateLimitedLlmError, retryAfterMsOf } from '../llm/retry.js';
import { whyNoImages } from './visionService.js';
import type { ThinkingLevel } from '../llm/modelCapabilities.js';

export interface ToolModelRequest {
  instructions: string;
  text: string;
  /** data:image/(jpeg|png|webp);base64,… 最多 4 张。 */
  images?: string[];
  /** 'low' = 这次最多用低思考档;缺省沿用对话的档位。 */
  thinking?: 'low';
  maxTokens?: number;
  /** 正文每来一段回调一次。模型把一次回复拆成几段时,段间补一个换行。抛错会中止这次请求。 */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
}
export interface ToolModelReply { text: string }
export type AskModel = (request: ToolModelRequest) => Promise<ToolModelReply>;

export const TOOL_MODEL_LIMITS = { calls: 60, liveCalls: 600, images: 4, imageChars: 4_000_000, textChars: 60_000, tokens: 4_096 };
const EST_TOKENS_PER_IMAGE = 1_500;
const IMAGE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

export interface ToolModelRun {
  modelId: string;
  userId: string;
  sessionId: string;
  runId: string;
  appId?: string;
  client?: string;
  thinkingLevel: () => ThinkingLevel;
  fast?: boolean | 'ultra';
  /** 「图像识别何时介入」。设成「总是」时原图只能给图像识别模型,这里就不收图。 */
  visionMode?: string;
  /** 隐私规则在这次请求里遮住或拦下了内容。 */
  onMasked?: (hits: Array<{ kind: string }>, action: 'mask' | 'warn' | 'block') => void;
  /** 花费并进 run 的累计,供费用上限判断。 */
  charge: (cost: number) => void;
  costExceeded: (reserved?: number) => boolean;
}

// Concurrent tools share the same run object. Reservations never reach the billing ledger.
const reservations = new WeakMap<ToolModelRun, number>();

/** Only a final consumed by this call starts a fresh allowance. */
export function makeAskModel(run: ToolModelRun, callSignal?: AbortSignal, liveTurn?: () => number | undefined): AskModel {
  let calls = 0, turn = 0, turnCalls = 0;
  return async (request) => {
    const instructions = String(request?.instructions ?? ''), text = String(request?.text ?? ''), images = request?.images ?? [];
    if (!text.trim()) throw new Error('askModel needs text.');
    if (instructions.length + text.length > TOOL_MODEL_LIMITS.textChars) throw new Error(`askModel accepts at most ${TOOL_MODEL_LIMITS.textChars} characters.`);
    if (!Array.isArray(images) || images.length > TOOL_MODEL_LIMITS.images) throw new Error(`askModel accepts at most ${TOOL_MODEL_LIMITS.images} images.`);
    if (images.some((url) => typeof url !== 'string' || url.length > TOOL_MODEL_LIMITS.imageChars || !IMAGE.test(url))) throw new Error('askModel images must be JPEG, PNG or WebP data URLs.');
    // Record sizes before any asynchronous work. A plugin can release the image array in onText.
    const observe = toolModelTiming.observe;
    const sample = observe ? {
      requestAt: Date.now(), instructionChars: instructions.length, textChars: text.length, images: images.length,
      imageBytes: images.reduce((sum, url) => sum + Buffer.byteLength(url.slice(url.indexOf(',') + 1), 'base64'), 0),
    } : undefined;
    const current = liveTurn?.();
    if (current !== undefined && current !== turn) { turn = current; turnCalls = 0; }
    if (calls >= TOOL_MODEL_LIMITS.liveCalls) throw new Error(`askModel allows at most ${TOOL_MODEL_LIMITS.liveCalls} calls per live session.`);
    if ((current === undefined ? calls : turnCalls) >= TOOL_MODEL_LIMITS.calls) {
      throw new Error(`askModel can be used ${TOOL_MODEL_LIMITS.calls} times in one ${current === undefined ? 'tool call' : 'user turn'}.`);
    }
    calls++; turnCalls++;
    const stop = new AbortController();
    const signals = [stop.signal, callSignal, request.signal].filter((s): s is AbortSignal => !!s);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    signal.throwIfAborted();
    const { modelId } = run;
    if (run.costExceeded(reservations.get(run))) throw new Error('run_cost_limit');
    const noImages = images.length ? await whyNoImages(modelId, run.appId, run.visionMode) : '';
    if (noImages) throw new Error(noImages === 'always-transcribe' ? 'images_always_transcribed' : 'model_has_no_vision');

    const { llm } = deps().brain, { billing } = deps();
    const maxTokens = Math.max(16, Math.min(TOOL_MODEL_LIMITS.tokens, Math.floor(Number(request.maxTokens) || 1_024)));
    const { model, apiKey, baseUrl, apiModelId } = await llm.resolveModelAndKey(modelId);
    const messages = [
      ...(instructions ? [{ role: 'system', content: instructions }] : []),
      { role: 'user', content: images.length ? toImageParts(text, images.map((url) => ({ url }))) : text },
    ] as ChatMessage[];
    const promptEstimate = estimateMessagesTokens([{ role: 'user', content: `${instructions}\n${text}` }] as ChatMessage[]) + images.length * EST_TOKENS_PER_IMAGE;
    const user = (await deps().brain.users.getUserById(run.userId).catch(() => null)) ?? { id: run.userId, username: 'local' };
    const estimate = await billing.calculateCost(modelId, promptEstimate, maxTokens, model);
    const reserved = (reservations.get(run) ?? 0) + estimate;
    if (!Number.isFinite(estimate) || estimate < 0 || run.costExceeded(reserved)) throw new Error('run_cost_limit');
    reservations.set(run, reserved);
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      const remaining = (reservations.get(run) ?? 0) - estimate;
      if (remaining > 0) reservations.set(run, remaining);
      else reservations.delete(run);
    };
    try {
      if (!(await billing.canConsumeTokenPoints(user.id, estimate)).ok) throw new Error('token_quota_exceeded');
      const level = run.thinkingLevel();
      const payload = await llm.buildProviderPayload({
        model, apiModelId, messages, projectSource: '', usageSource: run.appId, client: run.client, maxTokens, stream: true, signal,
        thinkingLevel: request.thinking === 'low' && level !== 'off' && level !== 'minimal' ? 'low' : level,
        ...(run.fast ? { fast: run.fast } : {}), cacheKey: `${run.sessionId}:tool`, runId: run.runId, reasoningSummary: 'none',
      } as Parameters<typeof llm.buildProviderPayload>[0]);
      signal.throwIfAborted();
      const settle = async (prompt: number, completion: number, cached: number, error?: string, cacheWrite?: CacheWriteUsage): Promise<void> => {
        const cost = await billing.calculateCost(modelId, prompt, completion, model, cached, ...cacheWriteArg(cacheWrite));
        release();
        run.charge(cost);
        await billing.consumeTokenPoints(user.id, cost).catch(() => {});
        await (billing.logApiUsage as (...args: unknown[]) => Promise<unknown>)(
          (user as { username?: string }).username || 'local', modelId, (model as { name?: string })?.name, (model as { provider?: string })?.provider,
          prompt, completion, !error, error, run.appId, cost, cached, run.client, ...cacheWriteLogTail(cacheWrite),
        ).catch(() => {});
      };
      let streamed = '', accepted = false, thrown: unknown;
      let responseMs: number | undefined, firstTextMs: number | undefined;
      const prepareMs = sample && Date.now() - sample.requestAt;
      // The adapters can estimate totals. Keep reported cache and reasoning counts, including explicit zeros.
      const report = (usage?: (LlmError['partialUsage'] & { reasoning_tokens?: number; prompt_estimated?: boolean }) | null, error?: unknown) => {
        if (!observe || !sample) return;
        // Diagnostics run after settlement. Even an unreadable error must preserve the original outcome.
        try {
          const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
          const status = number((error as { status?: unknown } | undefined)?.status);
          const limited = error instanceof LlmError ? isRateLimitedLlmError(error) : status === 429;
          const reported = observe({
            ...sample, prepareMs, responseMs, firstTextMs, elapsedMs: Date.now() - sample.requestAt,
            promptTokens: !usage?.prompt_estimated && usage && usage.prompt_tokens > 0 ? number(usage.prompt_tokens) : undefined,
            cachedTokens: number(usage?.cached_tokens), reasoningTokens: number(usage?.reasoning_tokens),
            status, rateLimited: Number(limited), retryAfterMs: number(retryAfterMsOf(error)),
          });
          reported?.catch(() => {});
        } catch { /* No diagnostic sample. */ }
      };
      const onToken = (delta: string): void => {
        if (signal.aborted) return;
        if (delta && sample) firstTextMs ??= Date.now() - sample.requestAt;
        streamed += delta;
        try { request.onText?.(delta); } catch (error) { thrown = error; stop.abort(error); }
      };
      let result: Awaited<ReturnType<typeof llm.streamProviderCompletion>>;
      try {
        result = await llm.streamProviderCompletion({ apiKey, baseUrl, payload, provider: (model as { provider?: string })?.provider, signal, maskScope: run.sessionId, onMasked: run.onMasked, onResponseStart: () => {
          accepted = true;
          if (sample) responseMs ??= Date.now() - sample.requestAt;
        }, onToken, onTextPart: () => { if (streamed && !streamed.endsWith('\n')) onToken('\n'); } });
        if (thrown) throw thrown;
        const refused = isSafetyStop(result.finishReason);
        if (refused || result.streamEndedEarly || ['length', 'max_tokens', 'incomplete'].includes(result.finishReason || '')) {
          throw Object.assign(new Error(refused ? 'model_refused' : 'model_reply_incomplete'), { partialUsage: result.usage });
        }
      } catch (error) {
        const reason = signal.aborted ? 'aborted' : String((error as Error)?.message || error || 'error').slice(0, 200);
        // Only provider errors carry trusted usage. Even reading a property of a callback error can throw.
        const used = error === thrown ? undefined : (error as LlmError)?.partialUsage;
        if (accepted || streamed || used) await settle(used?.prompt_tokens || promptEstimate, used?.completion_tokens || estimateTokensRough(streamed), used?.cached_tokens || 0, reason, cacheWriteOf(used)).catch(() => {});
        // A plugin can throw an arbitrary object from onText. It is never a provider response.
        report(used, thrown === undefined ? error : undefined);
        throw thrown ?? error;
      }
      const usage = result?.usage;
      const answer = streamed || String(result?.content || '');
      await settle(Number(usage?.prompt_tokens) || promptEstimate, Number(usage?.completion_tokens) || estimateTokensRough(answer), Number(usage?.cached_tokens) || 0, undefined, cacheWriteOf(usage));
      report(usage);
      signal.throwIfAborted();
      return { text: answer };
    } finally { release(); }
  };
}
