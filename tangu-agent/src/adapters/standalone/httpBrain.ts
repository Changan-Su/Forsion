import { heartbeatCall, heartbeatLease } from '../../core/heartbeatContext.js';
import { readFile } from 'node:fs/promises';
import { fetchCloudRoute, type ServiceRouteState } from '../../contracts/cloudServiceRoutes.js';
import { bindHttpAmadeusLibrary } from './httpAmadeusLibrary.js';
/**
 * standalone 接缝②实现:CloudBrainServices over HTTP。
 * 持 forsion_token 调云端 /api/brain/*(契约对端见 server/microserver/brain-api/routes.ts)。
 * LLM 走云端代理(resolve/build-payload/stream),provider key 不下发;payload 对 core 不透明。
 */
import type {
  CloudBrainServices,
  BuildPayloadOpts,
  StreamOpts,
  StreamResult,
  FimCompletionOpts,
  DecisionResult,
  AmadeusNotes,
} from '../../seams/cloudBrain.js';
import { fimUnsupportedError, FIM_UNSUPPORTED, copyCloudMultipart } from '../../seams/cloudBrain.js';
import {
  AMADEUS_MAX_FILE_BYTES,
  AgentFileConflictError,
  AmadeusConflictError,
  AmadeusNotFoundError,
  AmadeusTooLargeError,
  GitHostingError,
  HumanCalendarConflictError,
} from '../../seams/cloudBrain.js';
import { LlmError } from '../../core/types.js';
import { withRetryAfter } from '../../llm/retry.js';
import { streamIdleGuard, mapStreamAbort } from '../../llm/streamIdle.js';
import { friendlyUpstreamError } from './upstreamError.js';
import { parseAgentConfig } from '../../agents/agentRegistry.js';
import { createHash } from 'node:crypto';
import { currentAgentSlug, matchesRunModelAccount, runCloudAccount } from '../../seams/runContext.js';
import { currentDispatchScope } from '../../services/stateStore/httpStateStore.js';
import { DEFAULT_AGENT_SLUG } from '../../core/tanguHome.js';
import { getDeviceId } from '../../core/deviceId.js';
import { engineVersion } from '../../core/version.js';
import { registerAgentSyncIdentity } from '../../services/cloudSyncAccount.js';
import { assertToolDefinitions, currentToolPayload } from '../../tools/toolDefinitionValidation.js';
import { stringifyWellFormed } from '../../llm/wellFormedJson.js';
import { hostOriginHeaders } from '../../core/hostOrigin.js';
import { hostedBackgroundAgent } from '../../core/version.js';
import { hostedImages } from './hostedImages.js';
import { hostedVideos } from './hostedVideos.js';
import { forsionAccountNamespace } from '../../core/forsionAccountNamespace.js';

export interface HttpBrainConfig {
  desktopRouteFile?: string;
  cloudUrl: string; // 形如 https://host(无尾斜杠)
  /**
   * forsion_token。standalone 传固定字符串(单用户);分离式 worker 传函数 —— 每次按当前 run 的
   * 用户(runContext)铸一枚 per-user JWT,实现一个进程多用户(见 worker/main.ts)。
   */
  token: string | (() => string);
  amadeusToken?: (() => string) & { accountNamespace?(): string | null | undefined };
}

/**
 * F2/C-2:托管链路的 usage 极性还原。server 为计费把 cached_tokens 恒归一成数字(没命中记 0),
 * 于是「上游根本没报缓存」在线上被压成了 0,与「上游报了 0 次命中」再也分不开;直连三家解析器
 * (openaiCompat / openaiResponses / anthropicMessages)在没报时留 undefined。不在这里还原极性,
 * agentLoop 的 `cached_tokens !== undefined` 在托管链路恒为真,两条链路的数据就进不了同一张表
 * (scripts/cache-hit-report.mjs 按 cacheReported === false 分桶)。
 *   cacheReported === true → 照抄;=== false → undefined;
 *   字段缺席(2.10.x 老服务端还没有这个标志)→ 只有 > 0 能反证上游确实报过,0 一律记「不知道」。
 * ponytail: reasoning_tokens 没有对应的 reported 标志(server 恒初始化 0,只在上游报了才覆盖),
 *   同样只能按 > 0 反证。上限:上游「报了 0 个推理 token」会被当成没报 —— 这对 A3 的结论等价
 *   (输出没花在推理上),真要分开得等 server 侧补一枚 reasoningReported。
 */
function normalizeHostedUsage(u: any): StreamResult['usage'] {
  const { cacheReported, cached_tokens: cached, reasoning_tokens: reasoning, ...rest } = u;
  const cacheKnown = cacheReported === true || (cacheReported === undefined && cached > 0);
  return {
    ...rest,
    ...(cacheKnown ? { cached_tokens: cached } : {}),
    ...(reasoning > 0 ? { reasoning_tokens: reasoning } : {}),
  };
}

/**
 * F1 合并端点的**负**能力缓存,按归一化 base URL 记「这个服务端没有 /build-and-stream」。
 * 必须模块级而非实例级:同进程重新装配 createHttpBrain(worker 换 token、断线重连、多 brain 并存)
 * 会让每个新实例再白传一次整份上下文去探测 —— 正是 F1 要省掉的那一腿(评审 #7)。
 * ponytail:只记否定、按 base URL 分桶、进程生命周期无 TTL。**比原实例内语义更长寿**:旧写法在
 * 重新装配 brain 时会重探,服务端中途升级能在重连后自动认出合并端点;现在要重启引擎才重新探测。
 * 这是 F1 省掉那一腿的代价,真要两头兼顾得加 TTL 或让服务端在 /health 里报能力位。
 */
const combinedUnsupported = new Set<string>();

type RoutedRequest = RequestInit & { prepareModel?: () => Pick<RequestInit, 'headers' | 'body'> };

// Route selection may wait for a file or an anonymous relay probe. Only the final
// model POST gets a credential and the tool definitions still valid at dispatch.
const dispatch: typeof fetch = (url, init?: RoutedRequest) => {
  if (!init?.prepareModel) return fetch(url, init);
  const { prepareModel, ...rest } = init;
  return fetch(url, { ...rest, ...prepareModel() });
};

export function createHttpBrain(cfg: HttpBrainConfig): CloudBrainServices {
  // Only the local desktop-managed engine receives this file. Hosted workers and external engines retain their own routing.
  const routeFile = cfg.desktopRouteFile;
  const serviceFetch = (url: string, init: RoutedRequest) => routeFile ? fetchCloudRoute(url, init, async () => {
    try { return JSON.parse(await readFile(routeFile, 'utf8')) as ServiceRouteState; } catch { return undefined; }
  }, dispatch) : dispatch(url, init);
  const base = cfg.cloudUrl.trim().replace(/\/+$/, '');
  // 宿主客户端与系统:进程级常量,装配时算一次(见 core/hostOrigin.ts)
  const origin = hostOriginHeaders();
  const tokenNow = () => typeof cfg.token === 'function' ? cfg.token() : cfg.token;
  const authHeaders = (token = tokenNow()): Record<string, string> => ({
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...origin,
  });
  const runBinding = (token: string) => {
    const credential = bindingOf(token);
    const account = forsionAccountNamespace(base, token);
    if (!account) return { credential, modelScope: currentDispatchScope(token) };
    // Identity and scope only. A renewed credential never inherits a tool grant.
    const { iss, aud, scope, role, tv, chainStart } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return { credential, account, modelScope: bindingOf(JSON.stringify([iss, aud, scope, role, tv, chainStart])) };
  };
  const checkedHeaders = (account: string | undefined, model = false) => {
    // Use the same credential for comparison and transmission, including retries.
    const token = tokenNow();
    const value = String(token || '').trim();
    if (account !== undefined && account !== bindingOf(value) && !(model && matchesRunModelAccount(runBinding(value)))) {
      throw new LlmError(409, 'account_changed');
    }
    return authHeaders(token);
  };

  /** 云端音色接口:错误保留状态码(409 = 到上限),引擎路由原样转给界面。 */
  const voicesCall = async <T = any>(method: string, path: string, body: unknown, timeoutMs: number): Promise<T> => {
    const r = await fetch(`${base}/api/brain/voices${path}`, {
      method, headers: { ...authHeaders(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new LlmError(r.status, String(j?.detail || `cloud voices ${r.status}`).slice(0, 200));
    return j;
  };

  // 所有 brain 请求加超时:thin worker 的 fetch 此前无超时,上游(模型/网关/网络)一挂死,整条 run
  // 无限 await;且 worker 按 session 串行 → 该 session 后续 run 全被堵死。默认 60s,env 可调。
  const REQ_TIMEOUT_MS = Number(process.env.TANGU_BRAIN_HTTP_TIMEOUT_MS) || 60_000;
  const GIT_INFO_TIMEOUT_MS = 4_000; // Forsion Git 的两个请求挡在用户点的推拉前面,见下面 git 段
  const GIT_CREDENTIAL_TIMEOUT_MS = 10_000;
  // 托管流的传输与语义兜底窗口。服务端 upstreamIdleGuard 默认 300s,
  // 这里多留 60s 余量让服务端先响,否则用户看到的是本地 504 而非上游真实错因。
  const BRAIN_STREAM_IDLE_MS = Number(process.env.TANGU_BRAIN_STREAM_IDLE_MS) || 360_000;
  // 超时随 body 放大:固定 60s 对 200 字节的 /llm/resolve 和带整页截图(view_image 的图按 base64
  // 进 messages,1.7MB PNG ≈ 2.3MB 文本)的 /llm/build-payload 是同一把尺子,后者在慢上行上必然
  // 先撞墙 —— 2026-08-27 桌面端 2.8.1 实证:两个 run 都恰好死在 view_image 之后那一 leg。
  // 基准 60s + 每 MB 追加 30s(≈270kbps 的保底上行假设),两个数都可经 env 调。
  const TIMEOUT_PER_MB_MS = Number(process.env.TANGU_BRAIN_HTTP_TIMEOUT_PER_MB_MS) || 30_000;
  const sizedTimeoutMs = (bytes: number): number =>
    REQ_TIMEOUT_MS + Math.floor((bytes / (1024 * 1024)) * TIMEOUT_PER_MB_MS);
  // ⚠️ 必须 any 合并而非 `s ?? timeout`:调用方一旦传了 run 的 abort signal,`??` 会把超时整个抹掉,
  // 请求变成无限等(上游半开连接时 run 永久挂死)。两个来源都要能中止。
  // floorMs = 端点自己的超时下限(生图 180s 等),与「用户取消信号」正交:早期把两者挤在同一个参数里
  // (`req.signal ?? AbortSignal.timeout(IMG)`),合并超时后通用 60s 会先杀掉慢生图 —— Codex 评审逮到。
  const reqSignal = (s?: AbortSignal, bytes = 0, floorMs = 0): AbortSignal => {
    const t = AbortSignal.timeout(Math.max(sizedTimeoutMs(bytes), floorMs));
    return s ? AbortSignal.any([s, t]) : t;
  };
  /**
   * 把 undici 的裸传输错换成能定位的 LlmError。原文("The operation was aborted due to timeout" /
   * "fetch failed")既不说是哪个端点、也不说是本机不通还是云端慢,用户只看到「请求超时」四个字,
   * 连"该查自己的网还是等厂商恢复"都判断不了。用户主动 abort 原样透传(agentLoop 据此标 aborted)。
   */
  const netError = (e: any, path: string, bytes: number, floorMs = 0): unknown => {
    if (e?.name === 'AbortError') return e;
    const body = bytes > 512 * 1024 ? `,body ${(bytes / 1024 / 1024).toFixed(1)}MB` : '';
    if (e?.name === 'TimeoutError') {
      const secs = Math.round(Math.max(sizedTimeoutMs(bytes), floorMs) / 1000);
      // 本地计时器判的超时(不是云端回的 504):标 localTransport,重试链按本地传输中断处理
      return Object.assign(new LlmError(504, `云端 ${path} 超时(${secs}s${body}):请求未在时限内完成，可能发生在上传、云端处理或下载阶段`), { localTransport: true });
    }
    if (e instanceof LlmError) return e;
    // 原错留在 cause 上:重试链据它的 code(ENOTFOUND / ENETUNREACH …)认出「本机断网」进入等网络(llm/netWait.ts)
    return Object.assign(new LlmError(0, `云端 ${path} 连接失败(${e?.message || e}${body}):检查本机网络与 ${base} 的连通性`), { cause: e });
  };
  const amadeusToken = cfg.amadeusToken ?? tokenNow;
  const amadeusHeaders = (token = amadeusToken()) => ({ ...authHeaders(token), 'X-Amadeus-Client': 'agent' });
  function amadeusNotes(vaultId: string): AmadeusNotes {
    const headers = amadeusHeaders;
    const vaultUrl = `${base}/api/amadeus/vaults/${encodeURIComponent(vaultId)}`;
    return {
      list: async () => {
        const r = await fetch(`${vaultUrl}/tree`, {
          headers: headers(),
          signal: reqSignal(),
        });
        if (r.status === 404) return []; // 旧云端无 Amadeus API → 空 vault 降级(工具报「无笔记」)
        if (!r.ok) throw new Error(`amadeus tree ${r.status}: ${await r.text().catch(() => '')}`);
        const j: any = await r.json();
        // pages=笔记(markdown 页面)路径;个别实现若省略扩展名则补 .md(页面即 .md 文件,file 端点按路径取)。
        const pages: Array<{ path: string; size: number }> = Array.isArray(j?.pages)
          ? j.pages.map((p: any) => ({ path: /\.md$/i.test(String(p)) ? String(p) : `${String(p)}.md`, size: 0 }))
          : [];
        const files: Array<{ path: string; size: number }> = Array.isArray(j?.files)
          ? j.files.map((f: any) => ({ path: String(f?.path ?? ''), size: Number(f?.size) || 0 })).filter((f: any) => f.path)
          : [];
        const seen = new Set(pages.map((p) => p.path));
        return [...pages, ...files.filter((f) => !seen.has(f.path))];
      },
      read: async (relPath: string) => {
        const r = await fetch(
          `${vaultUrl}/file?path=${encodeURIComponent(relPath)}`,
          { headers: headers(), signal: reqSignal() },
        );
        if (r.status === 404) {
          throw new AmadeusNotFoundError(relPath);
        }
        if (!r.ok) throw new Error(`amadeus read ${r.status}: ${await r.text().catch(() => '')}`);
        const j: any = await r.json();
        return { content: String(j?.content ?? ''), seq: Number(j?.seq) || 0 };
      },
      write: async (relPath: string, content: string, opts?: { baseSeq?: number; force?: boolean; expectedFileId?: string }) => {
        if (Buffer.byteLength(content, 'utf-8') > AMADEUS_MAX_FILE_BYTES) throw new AmadeusTooLargeError(relPath);
        const r = await fetch(`${vaultUrl}/file`, {
          method: 'PUT',
          headers: headers(),
          // force=无条件覆盖时不带 baseSeq(避免陈旧票据反而触发 409);否则带乐观锁票据。
          body: JSON.stringify({ path: relPath, content,
            ...(opts?.force ? { force: true } : { baseSeq: opts?.baseSeq }),
          }),
          signal: reqSignal(),
        });
        if (r.status === 409) {
          const j: any = await r.json().catch(() => ({}));
          throw new AmadeusConflictError(Number(j?.seq) || 0, String(j?.content ?? ''));
        }
        if (r.status === 413) throw new AmadeusTooLargeError(relPath);
        if (r.status === 404) throw new AmadeusNotFoundError(relPath);
        if (!r.ok) throw new Error(`amadeus write ${r.status}: ${await r.text().catch(() => '')}`);
        const j: any = await r.json().catch(() => null);
        return { seq: Number(j?.seq) || 0 };
      },
    };
  }

  async function onlineAmadeusLibrary(
    ref: { libraryId: string; vaultId: string; prefix: string }, account: string, signal?: AbortSignal,
  ): Promise<AmadeusNotes | null> {
    const request = (route: string, init: RequestInit = {}, bytes = 0) => {
      const token = amadeusToken();
      if (forsionAccountNamespace(base, token) !== account) throw new Error('The Forsion account changed');
      const headers = new Headers({
        ...amadeusHeaders(token),
        'X-Content-Caps': 'delete-guard,vaults,vault-moves',
      });
      if (init.body instanceof FormData) headers.delete('Content-Type');
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      const withRun = signal && init.signal ? AbortSignal.any([signal, init.signal]) : signal ?? init.signal ?? undefined;
      return fetch(`${base}${route}`, { ...init, headers, signal: init.signal ? withRun : reqSignal(withRun, bytes), redirect: 'error' });
    };
    const deadline = AbortSignal.timeout(5_000);
    return bindHttpAmadeusLibrary(ref, request, deadline);
  }

  const toB64 = (c: Buffer | string): string =>
    (Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf-8')).toString('base64');
  // 运行中 agent 的记忆作用域 slug(非默认才带;无 run 上下文 → ''=全局)。
  const scopedSlug = (): string => { const s = currentAgentSlug(); return s && s !== DEFAULT_AGENT_SLUG ? s : ''; };

  function modelPost(path: string, body: any, raw: string, signal: AbortSignal, onRequestStart?: () => void, definitions?: unknown) {
    return serviceFetch(`${base}${path}`, {
      method: 'POST', signal,
      prepareModel: () => {
        const headers = checkedHeaders(runCloudAccount(), true);
        const legacy = path === '/api/brain/llm/stream';
        const original = legacy ? body.payload : body;
        const current = currentToolPayload(original, definitions);
        const data = current === original ? raw : stringifyWellFormed(legacy ? { ...body, payload: current } : current);
        if (!signal.aborted) onRequestStart?.();
        return { headers, body: data };
      },
    });
  }

  async function postJson<T>(path: string, body: any, signal?: AbortSignal, floorMs = 0, onRequestStart?: () => void): Promise<T> {
    const raw = stringifyWellFormed(body);
    const bytes = Buffer.byteLength(raw, 'utf-8'); // 不是 raw.length:JSON 不转义非 ASCII,中文按 UTF-16 数会低估 3 倍
    const deadline = reqSignal(signal, bytes, floorMs);
    const request = path.startsWith('/api/brain/llm/')
      ? modelPost(path, body, raw, deadline, onRequestStart)
      : serviceFetch(`${base}${path}`, { method: 'POST', headers: authHeaders(), body: raw, signal: deadline });
    const r = await request.catch((e) => { throw netError(e, path, bytes, floorMs); });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new LlmError(r.status, detail || `brain ${path} ${r.status}`);
    }
    return (await r.json()) as T;
  }

  let imageSearchKnown: { token: string; ok: boolean; until: number } | undefined;

  async function getJson<T>(path: string, signal?: AbortSignal, account?: string): Promise<T> {
    const r = await serviceFetch(`${base}${path}`, { headers: checkedHeaders(account, path === '/api/brain/users/me'), signal: reqSignal(signal) })
      .catch((e) => { throw netError(e, path, 0); });
    if (r.status === 404) return null as unknown as T;
    if ((r.status === 401 || r.status === 403) && path.startsWith('/api/brain/custom-tools')) {
      throw new LlmError(r.status, `brain ${path} ${r.status}`);
    }
    if (!r.ok) throw new Error(`brain ${path} ${r.status}`);
    return (await r.json()) as T;
  }

  async function deleteJson<T>(path: string): Promise<T> {
    const r = await serviceFetch(`${base}${path}`, { method: 'DELETE', headers: authHeaders(), signal: reqSignal() });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new LlmError(r.status, detail || `brain ${path} ${r.status}`);
    }
    return (await r.json()) as T;
  }

  async function putJson<T>(path: string, body: any, signal?: AbortSignal): Promise<T> {
    const raw = JSON.stringify(body);
    const bytes = Buffer.byteLength(raw, 'utf-8');
    const r = await serviceFetch(`${base}${path}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: raw,
      signal: reqSignal(signal, bytes),
    }).catch((e) => { throw netError(e, path, bytes); });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new LlmError(r.status, detail || `brain ${path} ${r.status}`);
    }
    return (await r.json()) as T;
  }

  // ── F1 三次传输合一 ────────────────────────────────────────────────────────
  // 旧链路每轮迭代要传三次整份上下文:build-payload 上传 → 下载装配好的 payload → stream 再上传。
  // 现在 buildProviderPayload 只返回**惰性描述符**(零网络),stream 时一次 POST 到合并端点
  // /api/brain/llm/build-and-stream(服务端装配后直接流)。收益是首帧,不是 token。
  // 老服务端(2.10.x 在装机上仍在跑)没有该路由 → 404,本进程之后一律回落旧两步;两个老端点原样保留。
  const LAZY_MARK = '__forsion_lazy_build';
  type LazyBuild = { [LAZY_MARK]: true; modelId: string } & Record<string, unknown>;
  const UNSUPPORTED = Symbol('brain.combined.unsupported');

  /** 合并端点的探测判据必须**两面**:404(路由不存在)固然是,2xx 而非 SSE(反代/兜底页把未知路径
   *  吞成 HTML 200)也是 —— 否则 SSE 解析器一帧不见,静默返回空正文。真端点必走 stream 处理器,
   *  头里恒是 text/event-stream,所以这道闸不会误判真实响应。 */
  const notCombined = (r: Response): boolean =>
    r.status === 404 || (r.ok && !(r.headers.get('content-type') || '').includes('text/event-stream'));

  // ── LLM 流式:读 SSE,逐条转回 onToken/onReasoning/onToolCallDelta,done 时返回累积结果 ──
  async function streamProviderCompletion(opts: StreamOpts): Promise<StreamResult> {
    const lazy = (opts.payload as any)?.[LAZY_MARK] ? (opts.payload as LazyBuild) : null;
    if (lazy) assertToolDefinitions(lazy.tools, 'managed request');
    if (heartbeatLease()) {
      if (!lazy) throw new Error('heartbeat_payload_required');
      const { [LAZY_MARK]: _mark,...body } = lazy;
      const permit=heartbeatCall(body.modelId,bindingOf(bindingToken()));
      return await brainStream('/api/brain/llm/heartbeat-stream',{...body,permit},opts,false) as StreamResult;
    }
    if (lazy && !combinedUnsupported.has(base)) {
      const { [LAZY_MARK]: _mark, ...body } = lazy;
      const r = await brainStream('/api/brain/llm/build-and-stream', body, opts, true);
      if (r !== UNSUPPORTED) return r;
      combinedUnsupported.add(base);
    }
    // 回落:老两步。描述符在这里才真正物化(build-payload 的请求体与老链路逐字段相同)。
    let payload = opts.payload;
    if (lazy) {
      const { [LAZY_MARK]: _mark, usageSessionKey: _usageKey, ...body } = lazy;
      payload = (await postJson<{ payload: any }>('/api/brain/llm/build-payload', body, opts.signal, 0, opts.onRequestStart)).payload;
    }
    const modelId = String((payload as any)?.__forsion_model_id ?? lazy?.modelId ?? '');
    return await brainStream('/api/brain/llm/stream', { modelId, payload, usageSessionKey: lazy?.usageSessionKey }, opts, false) as StreamResult;
  }

  // ── FIM(行内补全):POST /api/brain/llm/fim-stream,帧与 /llm/stream 相同,读法复用 brainStream ──
  // 老服务端没有这条路由(404)/ 模型不能补全(400 detail=fim_unsupported)→ 统一抛 fim_unsupported,调用方据此落回别的路。
  async function fimCompletion(opts: FimCompletionOpts): Promise<StreamResult> {
    const body = {
      modelId: opts.modelId,
      prefix: opts.prefix,
      ...(opts.suffix ? { suffix: opts.suffix } : {}),
      ...(opts.maxTokens != null ? { maxTokens: opts.maxTokens } : {}),
      ...(opts.stop?.length ? { stop: opts.stop } : {}),
      ...(opts.client ? { client: opts.client } : {}),
      ...(opts.usageSource ? { projectSource: opts.usageSource } : {}),
    };
    const rejectAs = (status: number, detail: string): Error | null => {
      if (status === 404) return fimUnsupportedError();
      if (status === 400) {
        let code = '';
        try { code = String(JSON.parse(detail)?.detail ?? ''); } catch { /* 非 JSON */ }
        if (code === FIM_UNSUPPORTED) return fimUnsupportedError();
      }
      return null;
    };
    return await brainStream('/api/brain/llm/fim-stream', body,
      { apiKey: '', baseUrl: base, payload: null, onToken: opts.onToken, signal: opts.signal }, false, rejectAs) as StreamResult;
  }

  async function brainStream(
    path: string, body: unknown, opts: StreamOpts, detect: boolean,
    /** 非 2xx 时先问一句:返回 Error = 照它抛(FIM 用来认 404 / fim_unsupported);null = 走通用的 LlmError。 */
    rejectAs?: (status: number, detail: string) => Error | null,
  ): Promise<StreamResult | typeof UNSUPPORTED> {
    // 传输与语义各自计时:server 的 : ping / alive 只续传输;有效正文、思考或工具增量才续语义。
    // 这样持续心跳仍无法掩盖上游无进展,同时保留托管流原有 300s 预算。
    const guard = streamIdleGuard(opts.signal, BRAIN_STREAM_IDLE_MS);
    // 上传腿(首帧前)沿用 postJson 那把随体积放大的尺子。F1 之后整份上下文的真实上传发生在这里、
    // 不再是 build-payload,那道闸必须跟着搬过来 —— 否则带图的慢上行要一路吊到 360s 的流看门狗
    // 才收场(2026-08-27 实证:两个 run 都死在 view_image 之后那一 leg)。响应头一到即作废,
    // 绝不能让它在长流中途开火。
    const raw = stringifyWellFormed(body);
    const bytes = Buffer.byteLength(raw, 'utf-8');
    const upload = new AbortController();
    const uploadTimer = setTimeout(
      () => upload.abort(Object.assign(new Error('upload timeout'), { name: 'TimeoutError' })),
      sizedTimeoutMs(bytes),
    );
    try {
      const r = await modelPost(path, body, raw, AbortSignal.any([guard.signal, upload.signal]), opts.onRequestStart, opts.payload?.tools)
        .catch((e) => { throw netError(e, path, bytes); });
      clearTimeout(uploadTimer);
      // 探测失败不能算「已受理」:onResponseStart 会把 uploadMs 定格在这次白跑的上传上。
      if (detect && notCombined(r)) { await r.text().catch(() => ''); return UNSUPPORTED; }
      opts.onResponseStart?.(); // 服务端设完 SSE 头即 flush:头到达 = 整份上下文已送达服务端
      if (!r.ok || !r.body) {
        const detail = await r.text().catch(() => '');
        const special = rejectAs?.(r.status, detail);
        if (special) throw special;
        throw withRetryAfter(new LlmError(r.status || 502, friendlyUpstreamError(r.status, detail)), r.headers);
      }

      const result: StreamResult = {
        content: '',
        reasoning: '',
        toolCalls: [],
        usage: { prompt_tokens: 0, completion_tokens: 0 },
      };
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const toolProgress = new Map<string, { name: string; argsLen: number; args: string }>();
      guard.arm();
      while (true) {
        const { done, value } = await guard.read(reader);
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          let ev: any;
          try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (ev.t === 'token' && typeof ev.d === 'string' && ev.d) {
            guard.progress();
            result.content += ev.d;
            opts.onToken?.(ev.d);
          } else if (ev.t === 'reasoning' && typeof ev.d === 'string' && ev.d) {
            guard.progress();
            result.reasoning += ev.d;
            opts.onReasoning?.(ev.d);
          } else if (ev.t === 'tool') {
            const id = typeof ev.id === 'string' ? ev.id : '';
            const name = typeof ev.name === 'string' ? ev.name : '';
            const previous = toolProgress.get(id);
            const argsLen = typeof ev.args === 'string' ? ev.args.length
              : Number.isFinite(ev.argsLen) ? Math.max(0, ev.argsLen) : 0;
            if ((typeof ev.argsDelta === 'string' && ev.argsDelta)
              || argsLen > (previous?.argsLen ?? 0) || (id && name && !previous?.name)) guard.progress();
            // 托管 tool 帧不发累积串 args(server toolFrameOf,防流量平方涨),只发 argsDelta:在这里按 id 拼回,
            // 守住 StreamOpts 的 `args: string` 契约 —— 出站脱敏要拿整串换回占位符,拿到 undefined 就 `.slice` 崩(11-10 反馈)。
            const argsDelta = typeof ev.argsDelta === 'string' ? ev.argsDelta : '';
            const args = typeof ev.args === 'string' ? ev.args : (previous?.args ?? '') + argsDelta;
            toolProgress.set(id, { name: name || previous?.name || '', argsLen: Math.max(argsLen, previous?.argsLen ?? 0), args });
            opts.onToolCallDelta?.({ id: ev.id, name: ev.name, argsLen: Number.isFinite(ev.argsLen) ? ev.argsLen : args.length, args, argsDelta });
          } else if (ev.t === 'done') {
            result.content = ev.content ?? result.content;
            result.reasoning = ev.reasoning ?? result.reasoning;
            result.toolCalls = ev.toolCalls ?? [];
            result.usage = ev.usage ? normalizeHostedUsage(ev.usage) : result.usage;
            result.finishReason = ev.finishReason;
            // 回放原料:直连 provider 自己填 outputItems,托管面只能靠 done 帧转运。漏抄这一行
            // 不会红 —— 只是 historyReplay 写侧在整条托管链路上恒空,跨 run 思考延续性永远为零。
            // 老服务端不发这个字段(与「空组」同义):保持 undefined,绝不造一个空数组。
            if (Array.isArray(ev.outputItems) && ev.outputItems.length) result.outputItems = ev.outputItems;
          } else if (ev.t === 'notice' && typeof ev.kind === 'string') {
            opts.onNotice?.({ kind: ev.kind, from: ev.from, to: ev.to, toName: ev.toName });
          } else if (ev.t === 'error') {
            throw new LlmError(ev.status || 502, ev.message || 'brain stream error');
          }
        }
      }
      return result;
    } catch (err) {
      throw mapStreamAbort(err, guard.signal, opts.signal);
    } finally {
      clearTimeout(uploadTimer);
      guard.dispose();
    }
  }

  const brain: CloudBrainServices = {
    marketplace: {
      // include=collected: also the skills Forsion collected from skills.sh (older servers ignore the parameter).
      // Only when the host says it can install them and the built-in source is on (TANGU_MARKET_COLLECTED=1): the engine
      // hot-updates without the desktop shell, and an older shell's card install rejects src_ ids. No host (CLI, cloud
      // node) = no local install path = not listed. Read per call so a host restart is the only thing that changes it.
      list: async (signal) => (await getJson<{ items: unknown[] }>(
        `/api/market/items?include=${process.env.TANGU_MARKET_COLLECTED === '1' ? 'collected,storefront' : 'storefront'}`, signal))?.items || [],
      searchSkillsSh: async (query, signal) => process.env.TANGU_MARKET_COLLECTED === '1'
        ? (await getJson<{ items: unknown[] }>(`/api/market/skills-sh?q=${encodeURIComponent(query)}`, signal))?.items || [] : [],
      resolveSkillsSh: async (repo, skill, signal) => {
        if (process.env.TANGU_MARKET_COLLECTED !== '1') throw new Error('skills.sh is disabled');
        return postJson('/api/market/skills-sh/resolve', { repo, skill }, signal, 60_000);
      },
      detail: (id, signal) => getJson(`/api/market/items/${encodeURIComponent(id)}`, signal),
    },
    llm: {
      resolveModelAndKey: async (modelId: string) => {
        const r = await postJson<{ model: any; apiModelId: string }>('/api/brain/llm/resolve', { modelId });
        // apiKey/baseUrl 是占位(stream 一律走云端代理,不真用它们);model 透传给 build。
        return { model: r.model, apiKey: '__cloud_proxy__', baseUrl: base, apiModelId: r.apiModelId };
      },
      // F1:只造惰性描述符,不发网络请求 —— 真正的上传在 streamProviderCompletion 里发生一次。
      // ⚠️ `...rest` 整体展开是契约(见 httpBrain.client.test.ts):改成逐字段挑选,client/cacheKey 等
      // 会静默消失且没有任何东西变红。signal 摘掉:AbortSignal 进 JSON.stringify 会变成 {} 白送上云。
      // agentId 也摘掉:服务端不读,统计用的 agent 标识只经 backgroundAgent(提示词正文里的 slug 不归这里管)。
      buildProviderPayload: async (opts: BuildPayloadOpts) => {
        assertToolDefinitions(opts.tools, 'managed payload');
        const { signal: _signal, agentId: _agentId, backgroundAgent: slug, ...rest } = opts as BuildPayloadOpts & { signal?: AbortSignal };
        const backgroundAgent = hostedBackgroundAgent(opts.client, slug);
        return { [LAZY_MARK]: true, modelId: String((opts.model as any)?.id ?? ''), ...rest, ...(backgroundAgent ? { backgroundAgent } : {}) };
      },
      streamProviderCompletion,
      fimCompletion,
    },
    users: {
      getUserById: async (_id: string) => getJson<any>('/api/brain/users/me', undefined, runCloudAccount()),
    },
    // 记忆/日志按运行中 agent slug 作用域(B):非默认 agent 带 slug → server 路由到 per-agent 行;
    // 默认 xyra / 无 run 上下文 → 不带 slug → 旧全局(AI Studio 网页行为不变)。
    memory: {
      getMemory: async (_userId: string, opts) => {
        const s = scopedSlug();
        return getJson<{ content: string; updatedAt: any }>(`/api/brain/memory${s ? `?slug=${encodeURIComponent(s)}` : ''}`, opts?.signal);
      },
      appendMemoryEntry: async (_userId: string, text: string, opts) =>
        postJson('/api/brain/memory', { text, dedup: opts?.dedup, cap: opts?.cap, slug: scopedSlug() || undefined }, opts?.signal),
      setMemory: async (_userId: string, content: string, opts) =>
        putJson<{ content: string; updatedAt: any }>('/api/brain/memory', { content, slug: scopedSlug() || undefined }, opts?.signal),
      appendLogEntry: async (_userId: string, text: string, opts) =>
        postJson('/api/brain/log', { text, date: opts?.date, time: opts?.time, slug: scopedSlug() || undefined }, opts?.signal),
      getLog: async (_userId: string, date: string | undefined, opts) => {
        const q = new URLSearchParams();
        if (date) q.set('date', date);
        const s = scopedSlug();
        if (s) q.set('slug', s);
        const qs = q.toString();
        return getJson(`/api/brain/log${qs ? `?${qs}` : ''}`, opts?.signal);
      },
    },
    assets: {
      getSkillPackage: async (_userId, id) => getJson(`/api/brain/skills/${encodeURIComponent(id)}/package`),
      getSkill: async (id: string) => getJson<any>(`/api/brain/skills/${encodeURIComponent(id)}`),
      listCustomTools: async (filter) =>
        getJson<any[]>(`/api/brain/custom-tools?appId=${encodeURIComponent(filter?.appId || '')}&visibleOnly=${filter?.visibleOnly ? 'true' : 'false'}`, undefined, runCloudAccount()),
      listForcedCustomTools: async (appId?: string) =>
        getJson<any[]>(`/api/brain/custom-tools/forced?appId=${encodeURIComponent(appId || '')}`, undefined, runCloudAccount()),
      // 技能目录(桌面技能面板)。旧版云端无此端点 → getJson 对 404 返 null / 其余错误降级空列表。
      // forUser 由 token 隐含(brain-api 按请求者过滤),filter.forUser 在 http 面忽略。
      listSkills: async (filter) => {
        try {
          const r = await getJson<any[]>(`/api/brain/skills?visibleOnly=${filter?.visibleOnly ? 'true' : 'false'}`);
          return Array.isArray(r) ? r : [];
        } catch {
          return [];
        }
      },
      // 本地技能上云(POST /brain/skills;owner=token 用户)。旧版云端无端点 → 明确报错。
      upsertUserSkill: async (_userId, skill) => {
        try {
          return await postJson<{ id: string }>('/api/brain/skills', skill);
        } catch (e: any) {
          if (e?.status === 404) throw new Error('云端版本过旧,不支持用户技能上传(需更新 Forsion server)');
          throw e;
        }
      },
      deleteUserSkill: async (_userId, id) => {
        try {
          await deleteJson(`/api/brain/skills/${encodeURIComponent(id)}`);
          return true;
        } catch {
          return false;
        }
      },
    },
    search: {
      runSearch: async (query, maxResults, context) => postJson('/api/brain/search', {
        query, maxResults, modelId: context?.modelId, appId: context?.appId,
        client: context?.client,
      }, context?.signal, 60000),
      searchImages: async (query, maxResults, context) => postJson('/api/brain/search/images', { query, maxResults }, context?.signal, 30000),
      // 每个 run 起点都问,所以记 5 分钟;失败(没登录 / 断网)只记 30 秒。老云端没有这条路由,getJson 回 null = 没有。
      canSearchImages: async () => {
        const token = authHeaders().Authorization ?? '';
        if (imageSearchKnown && imageSearchKnown.token === token && imageSearchKnown.until > Date.now()) return imageSearchKnown.ok;
        let ok = false;
        let ttl = 30_000;
        try { ok = (await getJson<{ images?: boolean } | null>('/api/brain/search/capabilities'))?.images === true; ttl = 300_000; } catch { /* 当没有 */ }
        imageSearchKnown = { token, ok, until: Date.now() + ttl };
        return ok;
      },
    },
    models: {
      // 列出云端 admin 配的可用模型(供 TUI 的 /model 浏览);失败降级空列表(不阻断)。
      listGlobalModels: async () => {
        try {
          return await getJson<any[]>('/api/brain/models');
        } catch {
          return [];
        }
      },
      // 按应用过滤(project_model_configs)。旧版云端忽略 ?projectId 返回数组 → 视作无过滤;
      // 网络错误降级空列表(同 listGlobalModels,空/错的区分交给调用方探针)。
      listModelsForProject: async (projectId: string) => {
        try {
          const r = await getJson<any>(`/api/brain/models?projectId=${encodeURIComponent(projectId)}`);
          if (Array.isArray(r)) return { models: r, defaultModelId: null, backgroundModelId: null, imageModelId: null, visionModelId: null, reachable: true };
          return {
            models: Array.isArray(r?.models) ? r.models : [],
            defaultModelId: r?.defaultModelId ?? null,
            backgroundModelId: r?.backgroundModelId ?? null,
            imageModelId: r?.imageModelId ?? null,
            asrModelId: r?.asrModelId ?? null,
            fileTranscriptionModelId: r?.fileTranscriptionModelId ?? null,
            visionModelId: r?.visionModelId ?? null,
            realtimeModel: r?.realtimeModel?.id ? { id: String(r.realtimeModel.id), name: String(r.realtimeModel.name || r.realtimeModel.id), apiModelId: r.realtimeModel.apiModelId ?? null, ...(r.realtimeModel.defaultVoice ? { defaultVoice: String(r.realtimeModel.defaultVoice) } : {}) } : null,
            ttsModelId: r?.ttsModelId ?? null,
            ttsVoice: r?.ttsVoice ?? null,
            translateModels: (Array.isArray(r?.translateModels) ? r.translateModels : []).filter((m: any) => m?.id)
              .map((m: any) => ({ id: String(m.id), name: String(m.name || m.id), provider: String(m.provider || 'forsion'), apiModelId: m.apiModelId ?? null })),
            ttsModels: (Array.isArray(r?.ttsModels) ? r.ttsModels : []).filter((m: any) => m?.id)
              .map((m: any) => ({ id: String(m.id), name: String(m.name || m.id), apiModelId: m.apiModelId ?? null })),
            fimModels: (Array.isArray(r?.fimModels) ? r.fimModels : []).filter((m: any) => m?.id)
              .map((m: any) => ({ id: String(m.id), name: String(m.name || m.id), provider: String(m.provider || 'forsion'), apiModelId: m.apiModelId ?? null })),
            reachable: true,
          };
        } catch {
          // 降级成空列表是为了不让 TUI 抛;reachable:false 让调用方知道「空 ≠ 没配」(401/断网也长这样)。
          return { models: [], defaultModelId: null, backgroundModelId: null, imageModelId: null, visionModelId: null, reachable: false };
        }
      },
    },
    // 朗读走云端(POST /api/brain/tts):key 住云端、按字符计费;回的是音频字节,Content-Type 照上游。
    tts: {
      synthesize: async (req) => {
        const r = await serviceFetch(`${base}/api/brain/tts`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelId: req.model, text: req.text, voice: req.voice, speed: req.speed, format: req.format, projectSource: 'tangu' }),
          signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
        });
        if (!r.ok) {
          const j: any = await r.json().catch(() => ({}));
          throw new LlmError(r.status, `cloud tts ${r.status}: ${String(j?.detail || '').slice(0, 200)}`);
        }
        return { audio: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') || 'audio/mpeg' };
      },
    },
    // 决策模型走云端中转(POST /api/brain/decision):Key 住云端、按次 / 每 1k 输入计费;只发文本。超时短:调用方都有自己的启发式可退。
    decision: {
      decide: async (req) => {
        const r = await fetch(`${base}/api/brain/decision`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ state: req.state, questions: req.questions, ...(req.modelId ? { modelId: req.modelId } : {}), projectSource: 'tangu' }),
          signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
        });
        if (!r.ok) {
          const j: any = await r.json().catch(() => ({}));
          throw new LlmError(r.status, `cloud decision ${r.status}: ${String(j?.detail || '').slice(0, 200)}`);
        }
        return (await r.json()) as DecisionResult;
      },
    },
    // 云端语音识别(POST /api/brain/transcribe):一次一段;服务端按音频时长扣这枚令牌的额度。网关读超时约 60 秒,单段给 2 分钟。
    // 上游把「这段没人声」当 400 回、服务端转成 502:那是空文本,不是失败。client 不填:服务端那一列只收端标签,引擎不冒充桌面。
    asr: {
      transcribe: async (req) => {
        const r = await fetch(`${base}/api/brain/transcribe`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            audioBase64: Buffer.from(req.audio).toString('base64'), mime: req.mime,
            ...(req.language ? { language: req.language } : {}), ...(req.modelId ? { modelId: req.modelId } : {}), projectSource: 'tangu',
          }),
          signal: req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
        });
        if (!r.ok) {
          const j: any = await r.json().catch(() => ({}));
          const detail = String(j?.detail || '');
          if (/ASR_RESPONSE_HAVE_NO_WORDS/.test(detail)) return { text: '' };
          throw new LlmError(r.status, `cloud transcription ${r.status}${r.status === 402 ? ' (quota exceeded)' : r.status === 504 ? ' (gateway timeout)' : ''}: ${detail.slice(0, 200)}`);
        }
        // 200 之后读体断流 / 被取消 / 不是 JSON:如实报错(取消原样抛出),不能当成「没人声」的空文本
        let j: any;
        try { j = await r.json(); } catch (e) {
          if ((e as Error)?.name === 'AbortError' || req.signal?.aborted) throw e;
          throw new LlmError(502, 'cloud transcription returned an unreadable response');
        }
        if (typeof j?.text !== 'string') throw new LlmError(502, 'cloud transcription returned no text field');
        return { text: j.text.trim() };
      },
    },
    // 云端音色(GET|POST|DELETE /api/brain/voices):复刻要传样本,境外到百炼的上行很慢,给足 5 分钟。
    voices: {
      list: async () => voicesCall('GET', '', undefined, 20_000),
      clone: async (_userId, req) => voicesCall('POST', '', req, 300_000),
      remove: async (_userId, id) => { await voicesCall('DELETE', `/${encodeURIComponent(id)}`, undefined, 30_000) },
      sample: async (_userId, id) => voicesCall('GET', `/${encodeURIComponent(id)}/sample`, undefined, 20_000),
    },
    // 实时语音通话走云端中转(ws /api/brain/realtime):key 住云端、按通话时长计费;帧协议与直连百炼相同,连接与转发仍归 services/realtimeVoice。
    realtime: {
      endpoint: (model: string) => ({
        url: `${base.replace(/^http/, 'ws')}/api/brain/realtime?model=${encodeURIComponent(model)}&projectSource=tangu`,
        headers: { Authorization: authHeaders().Authorization, ...origin },
      }),
    },
    images: hostedImages(base, authHeaders),
    videos: hostedVideos(base, authHeaders),
    // 收件箱广播拉取:旧云端无此路由 → getJson 404 回 null → [](inboxPull 静默降级)。
    // created_at 是服务端 to_char 微秒原文,原样返回给调用方做游标,不做任何时区换算。
    inbox: {
      listBroadcasts: async (since?: string) => {
        const r = await getJson<{ broadcasts: Array<{
          id: string; title: string; body: string | null; created_at: string; title_en?: string | null; body_en?: string | null;
          attachments?: string | null; expires_at?: string | null; claimed?: boolean; claim_requirements?: string | null; thread?: string | null; kind?: string | null;
        }> }>(
          `/api/brain/inbox/broadcasts${since ? `?since=${encodeURIComponent(since)}` : ''}`,
        );
        return r?.broadcasts ?? [];
      },
      // 领取附件:postJson 失败抛 LlmError(status, detail),claim 路由按 status 透传(410=过期等)。
      claimBroadcast: (broadcastId: string, client?: string) =>
        postJson<{ claimed: boolean; alreadyClaimed?: boolean }>(
          `/api/brain/inbox/broadcasts/${encodeURIComponent(broadcastId)}/claim`, client ? { client } : {},
        ),
    },
    storage: {
      // 分离式 worker:经云端 /api/brain/storage/*(对端 routes.ts)把 agent 工作区文件回写 Penzor。
      // 否则 run 结束的 snapshot(snapshotDirToWorkspace → uploadFile)抛错被吞,文件全丢(这是
      // 「云端不再往 workspace 放文件」的根因)。userId 由 token 隐含(服务端取鉴权用户),入参 userId
      // 忽略;appId 由调用方(run 所属 app)给;二进制走 base64。standalone 单机走本地沙箱不会调到这。
      listDirectory: async (parentId, _userId, appId, filters) =>
        postJson<any[]>('/api/brain/storage/list', { parentId, appId, filters }),
      createDirectory: async (_userId, appId, parentId, name) =>
        postJson<any>('/api/brain/storage/mkdir', { parentId, appId, name }),
      getFileContent: async (fileId, _userId) => {
        const r = await postJson<{ contentBase64: string; mimeType: string }>('/api/brain/storage/get', { fileId });
        return { content: Buffer.from(r.contentBase64 || '', 'base64'), mimeType: r.mimeType };
      },
      updateFileContent: async (fileId, _userId, content) => {
        await postJson('/api/brain/storage/update', { fileId, contentBase64: toB64(content) });
      },
      uploadFile: async (_userId, appId, parentId, name, content, mimeType, autoRename) =>
        postJson<any>('/api/brain/storage/upload', { parentId, appId, name, contentBase64: toB64(content), mimeType, autoRename: !!autoRename }),
      deleteItem: async (...args: any[]) => postJson<any>('/api/brain/storage/delete', { fileId: args[0] }),
    },
    // Tangu 每-agent 云文件镜像(Phase 2):跨设备同步 + 云端运行水合。userId 由 token 隐含(忽略入参)。
    // put/delete 自带 fetch:CAS 409 需要结构化 body(postJson 只留 detail)→ 抛 AgentFileConflictError。
    agentFiles: {
      getManifest: async (_userId: string, opts?: { signal?: AbortSignal }) => {
        // device / client:服务端按设备记版本,回答这个账号还有没有旧客户端在用 USER.md(新版据此停镜像)
        // agent-archive:认得老账号存档(11-06)—— 已存档的账号上服务端照回清单 + agentArchive,不声明的旧客户端整轮 410
        // settings:认得随账号走的设置文件 human/Settings/<name>.db(11-10)—— 不声明的旧客户端清单里看不到这些路径
        const q = `paths=human,human-folder,agent-calendar,widget-data,agent-archive,settings&device=${encodeURIComponent(getDeviceId())}&client=${encodeURIComponent(`tangu/${engineVersion()}`)}`;
        const r = await getJson<{ agents: any[]; paths?: string[]; legacy?: string[]; legacySeenAt?: number | null; agentArchive?: { state?: unknown; at?: unknown } }>(`/api/brain/agents/manifest?${q}`, opts?.signal);
        return Object.assign(r?.agents ?? [], Array.isArray(r?.paths) ? { paths: r.paths } : {},
          Array.isArray(r?.legacy) ? { legacy: r.legacy.filter((x): x is string => typeof x === 'string'), legacySeenAt: typeof r?.legacySeenAt === 'number' ? r.legacySeenAt : null } : {},
          r?.agentArchive && typeof r.agentArchive === 'object' ? { agentArchive: { state: String(r.agentArchive.state ?? 'done'), at: typeof r.agentArchive.at === 'number' ? r.agentArchive.at : null } } : {});
      },
      getFile: async (_userId: string, slug: string, relPath: string, opts?: { signal?: AbortSignal }) => {
        const r = await postJson<any>('/api/brain/agents/file/get', { slug, relPath }, opts?.signal);
        return !r || r.notFound ? null : r;
      },
      putFile: async (_userId: string, slug: string, relPath: string, body: any, opts?: { signal?: AbortSignal }) => {
        const r = await fetch(`${base}/api/brain/agents/file/put`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ slug, relPath, ...body }),
          signal: reqSignal(opts?.signal),
        });
        if (r.status === 409) {
          const j: any = await r.json().catch(() => ({}));
          throw new AgentFileConflictError({
            code: String(j?.code || 'CONFLICT'), seq: Number(j?.seq) || 0, hash: j?.hash ?? null,
            mtimeMs: Number(j?.mtimeMs) || 0, deleted: !!j?.deleted, content: j?.content,
          });
        }
        if (!r.ok) throw new Error(`brain agents/file/put ${r.status}: ${await r.text().catch(() => '')}`);
        return (await r.json()) as { mtimeMs: number; seq?: number; hash?: string | null };
      },
      deleteFile: async (_userId: string, slug: string, relPath: string, mtimeMs: number, deviceId?: string, baseSeq?: number, opts?: { signal?: AbortSignal }) => {
        const r = await fetch(`${base}/api/brain/agents/file/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ slug, relPath, mtimeMs, deviceId, ...(baseSeq !== undefined ? { baseSeq } : {}) }),
          signal: reqSignal(opts?.signal),
        });
        if (r.status === 409) {
          const j: any = await r.json().catch(() => ({}));
          throw new AgentFileConflictError({
            code: String(j?.code || 'CONFLICT'), seq: Number(j?.seq) || 0, hash: j?.hash ?? null,
            mtimeMs: Number(j?.mtimeMs) || 0, deleted: !!j?.deleted, content: j?.content,
          });
        }
        if (!r.ok) throw new Error(`brain agents/file/delete ${r.status}: ${await r.text().catch(() => '')}`);
      },
    },
    // Keep the Worker's registered default routes and headers.
    amadeus: {
      ...amadeusNotes('default'),
      accountNamespace: cfg.amadeusToken?.accountNamespace ?? (() => forsionAccountNamespace(base, amadeusToken())),
      library: onlineAmadeusLibrary,
      readHumanCalendar: async (opts) => {
        const r = await fetch(`${base}/api/agent/human/CALENDAR.db`, { headers: authHeaders(), signal: reqSignal(opts?.signal) });
        // 401/403/404 = 旧云端(没这条路由、派发票没登记):worker 先于 server 上线那段窗口,退回库里的日历。422 = 文件坏了,同本机跳过
        if ([401, 403, 404, 422].includes(r.status)) return null;
        if (!r.ok) throw new Error(`human calendar read ${r.status}: ${await r.text().catch(() => '')}`);
        const j: any = await r.json();
        const legacy = typeof j?.legacy === 'string' ? j.legacy : null;
        return j?.status === 'ok' ? { data: j.data, version: String(j.version), legacy } : { data: null, version: null, legacy };
      },
      writeHumanCalendar: async (data: unknown, version: string | null, opts) => {
        const body = JSON.stringify({ data, version });
        if (Buffer.byteLength(body, 'utf-8') > AMADEUS_MAX_FILE_BYTES) throw new AmadeusTooLargeError('human/CALENDAR.db');
        const r = await fetch(`${base}/api/agent/human/CALENDAR.db`, { method: 'PUT', headers: authHeaders(), body, signal: reqSignal(opts?.signal) });
        if (r.status === 409) throw new HumanCalendarConflictError();
        if (r.status === 413) throw new AmadeusTooLargeError('human/CALENDAR.db');
        if (!r.ok) throw new Error(`human calendar write ${r.status}: ${await r.text().catch(() => '')}`);
      },
    },
    // ── Forsion Git:站点信息 + 当前用户的推拉凭据(对端 server microserver/git/routes/user.ts)。
    //    两个请求都自带短超时:它们挡在用户点的「推送 / 拉取」前面,云端慢 / 够不着时不能把通用的 60s 等满。
    //    失败一律抛 GitHostingError(status, code, webUrl),**不带响应体原文** —— 成功的响应体里就是令牌。──
    git: {
      info: async (opts?: { signal?: AbortSignal }) => {
        const timeout = AbortSignal.timeout(GIT_INFO_TIMEOUT_MS);
        const r = await fetch(`${base}/api/git/info`, { signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout })
          .catch(() => { throw new GitHostingError(0, 'NETWORK'); });
        if (r.status === 404) return { configured: false as const }; // 旧云端没有这个模块
        if (!r.ok) throw new GitHostingError(r.status, '');
        const j: any = await r.json().catch(() => null);
        return j?.configured === true && typeof j.webUrl === 'string' && j.webUrl
          ? { configured: true as const, webUrl: j.webUrl, credentials: j.credentials === true }
          : { configured: false as const };
      },
      credential: async (device: string, opts?: { signal?: AbortSignal }) => {
        const timeout = AbortSignal.timeout(GIT_CREDENTIAL_TIMEOUT_MS);
        const r = await fetch(`${base}/api/git/credential`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ device }),
          signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        }).catch(() => { throw new GitHostingError(0, 'NETWORK'); });
        const j: any = await r.json().catch(() => null);
        if (!r.ok) throw new GitHostingError(r.status, typeof j?.code === 'string' ? j.code : '', typeof j?.webUrl === 'string' ? j.webUrl : undefined);
        if (typeof j?.username !== 'string' || !j.username || typeof j?.password !== 'string' || !j.password) throw new GitHostingError(502, 'BAD_RESPONSE');
        return { webUrl: String(j.webUrl || ''), username: j.username, password: j.password };
      },
      // 商业版组织 ↔ Forsion Git 组织(对端 microserver/business 的 /api/org/me + microserver/git 的 /api/git/orgs/:id)。
      // 404 = 旧云端没这个模块 / 不是成员,503 = 没开 Forsion Git:都当没有;别的失败抛,调用方留着上一次读到的
      orgs: async (opts?: { signal?: AbortSignal }) => {
        const signal = opts?.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(GIT_INFO_TIMEOUT_MS)]) : AbortSignal.timeout(GIT_INFO_TIMEOUT_MS);
        const get = async (path: string): Promise<any> => {
          const r = await serviceFetch(`${base}${path}`, { headers: authHeaders(), signal }).catch(() => { throw new GitHostingError(0, 'NETWORK'); });
          if (r.status === 404 || r.status === 503) return null;
          if (!r.ok) throw new GitHostingError(r.status, '');
          const j = await r.json().catch(() => undefined);
          if (!j || typeof j !== 'object') throw new GitHostingError(502, 'BAD_RESPONSE'); // 半截 / 形状不对 = 读不到,不是「没有」
          return j;
        };
        const me = await get('/api/org/me');
        if (me && !Array.isArray(me.orgs)) throw new GitHostingError(502, 'BAD_RESPONSE');
        const orgs: any[] = me ? me.orgs.filter((o: any) => typeof o?.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.id)) : [];
        const linked = await Promise.all(orgs.map(async (o) => {
          const g = await get(`/api/git/orgs/${o.id}`);
          if (g && typeof g.linked !== 'boolean') throw new GitHostingError(502, 'BAD_RESPONSE');
          return g?.linked === true && typeof g.name === 'string' && g.name ? { gitName: g.name, name: typeof o.name === 'string' && o.name ? o.name : g.name } : null;
        }));
        return linked.filter((x): x is { gitName: string; name: string } => !!x);
      },
    },
    // ── 绑定的 GitHub 账号:绑没绑 + 推拉凭据(对端 server microserver/github/routes/user.ts)。超时与失败的口径同上。
    //    取凭据必须带 X-Forsion-Git-Credential 头:对端靠它把这个接口和下面那个通用出口(带不了自定义头)分开。──
    github: {
      status: async (opts?: { signal?: AbortSignal }) => {
        const timeout = AbortSignal.timeout(GIT_INFO_TIMEOUT_MS);
        const r = await fetch(`${base}/api/github/status`, { headers: authHeaders(), signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout })
          .catch(() => { throw new GitHostingError(0, 'NETWORK'); });
        if (r.status === 404) return { configured: false as const }; // 旧云端没有这个模块
        if (!r.ok) throw new GitHostingError(r.status, '');
        const j: any = await r.json().catch(() => null);
        if (j?.configured !== true) return { configured: false as const };
        return j.linked === true && typeof j.login === 'string' && j.login
          ? { configured: true as const, linked: true as const, login: j.login, avatarUrl: typeof j.avatarUrl === 'string' && j.avatarUrl ? j.avatarUrl : null }
          : { configured: true as const, linked: false as const };
      },
      credential: async (opts?: { signal?: AbortSignal }) => {
        const timeout = AbortSignal.timeout(GIT_CREDENTIAL_TIMEOUT_MS);
        const r = await fetch(`${base}/api/github/credential`, {
          method: 'POST',
          headers: { ...authHeaders(), 'X-Forsion-Git-Credential': '1' },
          body: '{}',
          signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        }).catch(() => { throw new GitHostingError(0, 'NETWORK'); });
        const j: any = await r.json().catch(() => null);
        if (!r.ok) throw new GitHostingError(r.status, typeof j?.code === 'string' ? j.code : '');
        if (typeof j?.username !== 'string' || !j.username || typeof j?.password !== 'string' || !j.password) throw new GitHostingError(502, 'BAD_RESPONSE');
        return { username: j.username, password: j.password };
      },
    },
    // 云端运行水合(B):worker 本地 FS 无 agents → 从云读 config.toml+SOUL.md 组装人格。软失败 → null。
    agents: {
      getAgent: async (_userId: string, slug: string) => {
        const cfg = await postJson<any>('/api/brain/agents/file/get', { slug, relPath: 'config.toml' }).catch(() => null);
        if (!cfg || cfg.notFound || cfg.deleted || !cfg.content) return null;
        const soul = await postJson<any>('/api/brain/agents/file/get', { slug, relPath: 'SOUL.md' }).catch(() => null);
        return parseAgentConfig(slug, cfg.content, soul && !soul.notFound && !soul.deleted ? (soul.content || '') : '');
      },
    },
  };
  // 账号面的通用出口(forsion_account 两个工具用)。与上面的 postJson / getJson 分开写:那几个按 brain 口径抛 LlmError,
  // 这里要的是「永不抛、状态码原样交回」—— 调用方要分得清没登录、令牌失效、接口没开(404)和网络断。
  const CLOUD_REQUEST_TIMEOUT_MS = 15_000;
  const bindingToken = () => String(tokenNow() || '').trim();
  const bindingOf = (token: string) => createHash('sha256').update(token).digest('hex');
  brain.cloud = {
    accountBinding: () => bindingOf(bindingToken()),
    runBinding: () => runBinding(bindingToken()),
    async request(req) {
      if (!base) return { status: 0, error: 'no_cloud_url' };
      const method = req.method ?? 'GET';
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return { status: 0, error: 'invalid_method' };
      // 路径闸:只许本云端 /api/ 之下的**规整形态**路径 —— 每段只含字母数字与 . _ ~ -,没有空段(//)、编码(%2e / %2f)、
      // 反斜杠;再交给 URL 规整一遍,规整前后必须逐字相同(点段在这一步现形)。不收「规整后才合法」的写法:
      // 前面的反代会合并斜杠、解码,引擎这边看着不是 /api/auth/ 的路径到 server 那里可以就是它。
      // /api/auth/ 整段不许:那里有把当前令牌原样换出来的接口(handoff / refresh),这个出口的约定是调用方只拿结果、拿不到令牌。
      // 发推拉凭据的两个接口同理(响应体里就是令牌):Forsion Git 的那个只由上面的 brain.git 取,GitHub 的那个留给它自己的接缝。
      const rawPath = typeof req.path === 'string' ? req.path.split('?')[0] : '';
      const lower = rawPath.toLowerCase();
      let url: URL;
      try { url = new URL(`${base}${req.path}`); } catch { return { status: 0, error: 'path_not_allowed' }; }
      if (!/^\/api\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(rawPath)
        || url.pathname !== `${new URL(base).pathname.replace(/\/+$/, '')}${rawPath}`
        || lower === '/api/auth' || lower.startsWith('/api/auth/')
        || lower === '/api/git/credential' || lower === '/api/github/credential') {
        return { status: 0, error: 'path_not_allowed' };
      }
      // multipart 上传只开给首次上架(POST /api/market/submit),与 body 互斥;校验并拷贝后再发,任何不合都在发请求之前返回。
      let form: FormData | undefined;
      if (req.multipart !== undefined) {
        if (req.body !== undefined) return { status: 0, error: 'body_and_multipart' };
        if (method !== 'POST' || rawPath !== '/api/market/submit') return { status: 0, error: 'multipart_not_allowed' };
        const copied = copyCloudMultipart(req.multipart);
        if (!copied.ok) return { status: 0, error: copied.error };
        form = new FormData();
        for (const [k, v] of Object.entries(copied.value.fields)) form.append(k, v);
        const f = copied.value.file;
        if (f) form.append(f.field, new Blob([f.data as Uint8Array<ArrayBuffer>], { type: f.type || 'application/zip' }), f.name);
      }
      const token = bindingToken();
      const accountBound = rawPath === '/api/wellness/agent/summary' || (method === 'POST' && (
        rawPath === '/api/market/submit' || /^\/api\/market\/mine\/[^/]+\/update$/.test(rawPath)
      ));
      const binding = accountBound ? runCloudAccount() : undefined;
      if (accountBound && binding !== bindingOf(token)) return { status: 403, error: 'account_changed' };
      if (!token) return { status: 401, json: null, error: 'not_signed_in' };
      const timeout = AbortSignal.timeout(Math.max(1_000, Number(req.timeoutMs) || CLOUD_REQUEST_TIMEOUT_MS));
      try {
        const r = await fetch(url, {
          method,
          // multipart 不写 Content-Type:由 fetch 按 FormData 补上带 boundary 的那一个。
          headers: form ? { ...origin, Authorization:'Bearer ' + token } : { ...origin, 'Content-Type':'application/json', Authorization:'Bearer ' + token },
          ...(form ? { body: form } : req.body === undefined || method === 'GET' ? {} : { body: JSON.stringify(req.body) }),
          // 不跟重定向:同源的 3xx 会带着身份落到路径闸没看过的地址(比如 /api/auth/refresh),3xx 原样交回(Codex 10-10 #4)。
          redirect: 'manual',
          signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
        });
        const json = await r.json().catch(() => null);
        if (accountBound && binding !== bindingOf(bindingToken())) return { status: 403, error: 'account_changed' };
        return { status: r.status, json };
      } catch (e: any) {
        return { status: 0, error: e?.name === 'TimeoutError' ? 'timeout' : e?.name === 'AbortError' ? 'aborted' : String(e?.message || e) };
      }
    },
  };
  // Optional capabilities describe configured services. Local Inbox storage uses
  // the host database independently; advertising this cloud-only seam starts the
  // broadcast poller even on an offline Unit with no Server or cloud credential.
  if (!base || (typeof cfg.token === 'string' && !cfg.token.trim())) { delete brain.inbox; delete brain.git; delete brain.github; }
  if (brain.agentFiles) registerAgentSyncIdentity(brain.agentFiles, base, cfg.token);
  return brain;
}
