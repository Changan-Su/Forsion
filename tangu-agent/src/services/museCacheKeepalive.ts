import { runWithHeartbeat } from '../core/heartbeatContext.js';
/** 实验性 Muse 缓存延续。只留最近一个主动周期的固定前缀，进程退出就丢弃。
 *  定时器只能催一次常规巡检，不能自行越过时段、休眠、让位、急停和预算检查。 */
import type { LlmError, ResolvedModel, ThinkingLevel, Tool } from '../core/types.js';
import { backgroundClientTag } from '../core/version.js';
import { DIRECT_MARK, PROTOCOL_MARK } from '../llm/openaiCompat.js';
import { channelKeyOf, withChannelSlot } from '../llm/channelGate.js';
import { deps } from '../seams/runtime.js';
import { cleanup, drainLocal } from './eventBus.js';
import { publishBackgroundUsage } from './backgroundUsage.js';
import type { MuseConfig } from './specialAgentsConfig.js';

interface Prefix {
  channel: string;
  apiModelId: string;
  provider: string;
  baseUrl: string;
  thinkingLevel: ThinkingLevel;
  protocol?: string;
  system: string;
  tools?: Tool[];
}
interface Cycle {
  losses?: number;
  runId: string;
  sessionId: string;
  modelId: string;
  scope: string;
  startedAt: number;
  lastAt: number;
  prefix?: Prefix;
  timer?: ReturnType<typeof setTimeout>;
  request?: AbortController;
}
let cycle: Cycle | undefined;

export function clearMuseCache(): void {
  clearTimeout(cycle?.timer);
  cycle?.request?.abort();
  cycle = undefined;
}

export function beginMuseCache(cfg: MuseConfig, runId: string, sessionId: string, scope: string, startedAt: number): void {
  clearMuseCache();
  if (cfg.enabled && cfg.cacheKeepalive && cfg.heartbeatMinutes > 0) {
    cycle = { runId, sessionId, scope, modelId: cfg.modelId, startedAt, lastAt: startedAt };
  }
}

/** 来自主循环成功的调用。工具定义也参与前缀匹配。只取 system 的固定开头，
 *  不截取尾部简报、历史、图片或工具结果。末轮可能主动剥掉 tools，保留常规轮的工具面。 */
export function rememberMusePrefix(runId: string, modelId: string, resolved: ResolvedModel,
  system: string, thinkingLevel: ThinkingLevel, tools?: Tool[]): void {
  if (!cycle || cycle.runId !== runId) return;
  if (cycle.modelId !== modelId) return clearMuseCache();
  cycle.losses=0;
  cycle.lastAt = Date.now();
  if (!system) return clearMuseCache();
  const { model, apiModelId, baseUrl, apiKey } = resolved;
  try {
    const prior = cycle.prefix;
    if (prior) {
      // A normal turn replaces the next refresh only within the same group.
      // A final tool-less turn is expected, a different tool set is not.
      if (prior.channel !== channelKeyOf(model, baseUrl, apiKey, modelId) ||
          prior.apiModelId !== apiModelId || prior.provider !== model.provider ||
          prior.baseUrl !== baseUrl || prior.protocol !== model[PROTOCOL_MARK] ||
          prior.system !== system || prior.thinkingLevel !== thinkingLevel ||
          (tools !== undefined && JSON.stringify(prior.tools) !== JSON.stringify(tools))) {
        clearMuseCache();
      } else {
        cycle.request?.abort();
      }
      return;
    }
    cycle.prefix = {
      channel: channelKeyOf(model, baseUrl, apiKey, modelId), apiModelId, provider: model.provider, baseUrl,
      protocol: model[PROTOCOL_MARK], thinkingLevel, system, tools: tools && structuredClone(tools),
    };
  } catch {
    // 第三方工具若带不可克隆的元数据，只放弃延续，不影响原来的周期。
    clearMuseCache();
  }
}

/** 心跳同刻优先。睡眠或额度不足导致的错过不补发多次，等下一次正常巡检再判。 */
export function museCacheDue(cfg: MuseConfig, scope: string, poll: () => void): boolean {
  const c = cycle;
  if (!c) return false;
  clearTimeout(c.timer);
  if (!cfg.enabled || !cfg.cacheKeepalive || cfg.modelId !== c.modelId || scope !== c.scope ||
      cfg.heartbeatMinutes <= 0 || Date.now() >= c.startedAt + cfg.heartbeatMinutes * 60_000) {
    clearMuseCache();
    return false;
  }
  if (!c.prefix || c.request) return false;
  const next = c.lastAt + cfg.cacheKeepaliveMinutes * 60_000;
  if (next >= c.startedAt + cfg.heartbeatMinutes * 60_000) return false;
  const delay = next - Date.now();
  if (delay <= 0) return true;
  c.timer = setTimeout(poll, delay);
  c.timer.unref?.();
  return false;
}

/** 不起 run，不执行工具，不续写会话。失败只记已产生的用量，下一间隔再试。 */
export async function refreshMuseCache(cfg: MuseConfig, scope: string, poll: () => void, allowed: () => Promise<boolean> | boolean): Promise<void> {
  const c = cycle;
  const prefix = c?.prefix;
  if (!c || !prefix || !museCacheDue(cfg, scope, poll)) return;
  c.lastAt = Date.now();
  c.request = new AbortController();
  const signal = AbortSignal.any([c.request.signal, AbortSignal.timeout(20_000)]);
  const { modelId, sessionId, runId } = c;
  const assess=(usage?:{prompt_tokens?:number;cached_tokens?:number;completion_tokens?:number})=>{
    // Compare quota tokens spent against the cached portion. A missing
    // hit report cannot justify more speculative refreshes indefinitely.
    const input=usage?.prompt_tokens || 0;
    const cached=Math.max(0,Math.min(input,usage?.cached_tokens || 0));
    const cost=input-cached+(usage?.completion_tokens || 0);
    c.losses=cost>=cached?(c.losses??0)+1:0;
    if(c.losses>=2 && cycle===c)clearMuseCache();
  };
  try {
    const llm = deps().brain.llm;
    const { model, apiModelId, baseUrl, apiKey } = await llm.resolveModelAndKey(modelId);
    if (signal.aborted) return;
    if (model[PROTOCOL_MARK] !== prefix.protocol || apiModelId !== prefix.apiModelId || model.provider !== prefix.provider || baseUrl !== prefix.baseUrl ||
        channelKeyOf(model, baseUrl, apiKey, modelId) !== prefix.channel) return clearMuseCache();

    await withChannelSlot(prefix.channel, { signal, sessionId, onQueued: () => c.request?.abort() }, async () => {
      if (!(await allowed()) || signal.aborted) return;
      const payload = await llm.buildProviderPayload({
        model, apiModelId, projectSource: deps().profile.appId, client: backgroundClientTag('muse'),
        // 托管面同时用 cacheKey 给进行中的 run 预支额度。续缓存必须单独做额度预检。
        cacheKey: model[DIRECT_MARK] ? sessionId : undefined, agentId: 'muse', temperature: 0.7, stream: true, attachments: [], signal,
        messages: [{ role: 'system', content: prefix.system }, { role: 'user', content: 'Cache refresh only. Do not run tasks or call tools. Reply OK.' }],
        tools: prefix.tools, toolChoice: prefix.tools ? 'auto' : undefined,
        // 切换思考档可能改变系统提示或请求路由。保持原档位，只压缩回复。
        maxTokens: 8, thinkingLevel: prefix.thinkingLevel,
      });
      if (!(await allowed()) || signal.aborted) return;
      const {meterMuse}=await import('./superBudget.js');
      const meter=await meterMuse(modelId,Buffer.byteLength(JSON.stringify(payload))+128,'keepalive',signal,model);
      try {
        // 订阅协议可能不接受 max_tokens。超出简短应答或模型试图调工具时即中断流。
        let chars = 0;
        const limit = (delta: string) => { if ((chars += delta.length) > 64) c.request?.abort(); };
        // Under a managed cloud heartbeat the user's own fixed refresh asks for the permit too.
        const permit=cfg.cacheMode==='cloud'||(!!cfg.controlledBy&&cfg.heartbeatMode==='cloud');
        const lease=permit?await (await import('./museHeartbeat.js')).claimHeartbeat(cfg,'cache'):undefined;
        const res = await runWithHeartbeat(lease,async()=>{
          let complete=false;
          try{
            if(permit&&(!lease||!lease.valid()||!await allowed()))throw new Error('heartbeat_changed');
            const result=await llm.streamProviderCompletion({
              apiKey, baseUrl, payload, provider: model.provider, signal, maskScope: sessionId,
              onToken: limit, onReasoning: limit, onToolCallDelta: () => c.request?.abort(),
            });
            complete=true;
            return result;
          }finally{await lease?.finish(complete);}
        });
        meter.finish(res.usage);
        assess(res.usage);
        if (res.usage?.prompt_tokens || res.usage?.completion_tokens) await publishBackgroundUsage('muse-keepalive', modelId, res.usage, { runId, model, superReceipt:meter.id });
        if (!res.usage?.prompt_tokens && cycle === c) clearMuseCache(); // 没拿到输入用量时本轮不再续，避免重复产生不可核算的开销
      } catch (e) {
        const partial = (e as LlmError)?.partialUsage;
        meter.finish(partial, true);
        assess(partial);
        if (partial?.prompt_tokens || partial?.completion_tokens) await publishBackgroundUsage('muse-keepalive', modelId, partial, { runId, model, superReceipt:meter.id });
        if (!partial?.prompt_tokens && cycle === c) clearMuseCache();
        throw e;
      } finally {
        // 终态 run 的事件总线已在 30 秒后释放；追加 usage 会重新打开它。
        await drainLocal(runId);
        cleanup(runId);
      }
    });
  } catch {
    // 不输出可能带原文的供应商错误，也不向用户会话插入消息。
    if (!signal.aborted) console.warn('[muse] cache refresh failed');
  } finally {
    c.request = undefined;
    if (cycle === c) museCacheDue(cfg, scope, poll);
  }
}
