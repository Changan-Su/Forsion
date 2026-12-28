/**
 * 通用 provider OAuth 登录(loopback + PKCE S256)—— 让用户"用 AI 订阅账号登录"当 LLM provider。
 * 照 hermes 的 `_xai_oauth_loopback_login` 模板:OIDC discovery → PKCE → 本地 loopback 收 code →
 * 换 access_token(+refresh)→ 存 ~/.tangu/provider-auth.json → 接进 provider registry。
 *
 * 首发 xAI Grok:公开 client_id + Grok Build 专用 CLI 代理(OpenAI chat-completions 形态),
 * 拿到的 token 直接当 DirectProvider.apiKey 用。其他 provider 加进 OAUTH_PROVIDERS 即可复用本流程。
 *
 * Codex/OpenAI 订阅在此登录,推理由 openaiResponses.ts 适配原生 Responses API。
 */
import { LoginFailure, loginMessages, withLoginCallback } from './providerLoginCallback.js';
import { readFileSync, lstatSync } from 'node:fs';
import { providerAuthFile } from '../core/tanguHome.js';
import { createHash, randomBytes } from 'node:crypto';
import type { DirectProvider, DirectProviderProtocol } from './providerRegistry.js';
import { buildGrokBuildHeaders } from './grokBuildCompat.js';
import { loadProviderCreds, saveProviderCred, updateProviderCred, type OAuthTokens } from '../standalone/providerCreds.js';
import { openBrowser } from '../utils/openBrowser.js';

export interface OAuthProvider {
  id: string; // 也作 modelId 前缀:xai/grok-2
  clientId: string;
  scope: string;
  discoveryUrl?: string; // OIDC discovery(优先)
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  redirectHost: string;
  redirectPort: number;
  redirectPath: string;
  baseUrl: string; // 推理根(protocol='openai' 时为 OpenAI 兼容根;订阅原生端点见 protocol)
  protocol?: DirectProviderProtocol; // 缺省 'openai';订阅登录据此切原生端点
  modelIds?: string[]; // 模型选择器提示(实际可填任意 <id>/<model>)
  extraAuthParams?: Record<string, string>; // 追加到 authorize URL(如 Codex 的 id_token_add_organizations)
  tokenTtlSeconds?: number; // token 响应缺 expires_in 时的官方默认有效期(仅作兜底)
}

// 后端按版本号 gate 新模型:0.150.0 的目录隐藏 GPT-6 Astra、0.153.4 才返回(09-06 同账号实测);
// GPT-6 Sol / Luna 同理:0.153.4 拉到的目录没有,0.155.1 才返回(09-22 同账号实测)。
// GPT-6.1 Sol:0.155.1 仍隐藏,0.159.2 返回(10-01 同账号实测)。
// GPT-6.1 Terra:0.158.0 隐藏,0.159.0 起返回,无需升版本(10-27 同账号实测;目录里的 minimal_client_version 写 0.153.0,不是实际门槛)。
// GPT-6.2 Sol / Astra:0.165.x 隐藏,0.166.0 起返回(11-17 同账号实测,这次目录的 minimal_client_version 写的正是 0.166.0);取当天发布的 CLI 0.169.1。
// GPT-6.3 Astra:同账号实测 0.177.0 不返回、0.177.1 返回(目录声明的 minimal_client_version 是 0.177.0)。
// 与缓存版本一起推进,升级后立即重拉,不能复用旧客户端过滤过的 24h 缓存。
export const CODEX_MODELS_CLIENT_VERSION = '0.177.1';

export const OAUTH_PROVIDERS: Record<string, OAuthProvider> = {
  xai: {
    id: 'xai',
    clientId: 'b1a00492-073a-47ea-816f-4c329264a828', // xAI 官方公开 desktop client
    scope: 'openid profile email offline_access grok-cli:access api:access',
    discoveryUrl: 'https://auth.x.ai/.well-known/openid-configuration',
    redirectHost: '127.0.0.1',
    redirectPort: 56121,
    redirectPath: '/callback',
    // Grok Build OAuth token 只应打到 CLI chat proxy;api.x.ai/v1 是 API key 端点,不接受这类订阅 token。
    baseUrl: 'https://cli-chat-proxy.grok.com/v1',
    protocol: 'grok-build',
    tokenTtlSeconds: 7 * 24 * 3600,
    extraAuthParams: { referrer: 'grok-build' },
    // 仅兜底提示(实拉 /models 失败时才用),快照会过时——Grok Build 默认 slug 是 grok-build,
    // 不是旧的 grok-build-0.1;真实列表以 fetchProviderModels 实拉为准。
    modelIds: [
      'grok-4.6',
      'grok-4.5',
      'grok-4.3',
      'grok-4.20-0309-reasoning',
      'grok-4.20-0309-non-reasoning',
      'grok-4.20-multi-agent-0309',
      'grok-build',
    ],
  },
  // ⛔ 这里**没有** claude 条目,是有意的(2026-07-31 删除,勿再加回)。
  //    那条走的是拿 Claude Code 的 client_id + 强制注入「You are Claude Code…」身份串冒充官方 CLI,
  //    去消费用户的 Claude 订阅额度;`Redirect URI … is not supported by client` 正是该客户端的
  //    准入控制在正常工作。要在 Tangu 里用 Claude 订阅,已有干净且更稳的路子:
  //      · `src/engines/`(ACP)—— 直接把真的 Claude Code 当子进程跑,鉴权是它自己的,不受私有契约变动影响
  //      · 用户自有 Anthropic API key —— DirectProvider protocol:'anthropic-messages'(见 anthropicMessages.ts)
  // Codex 订阅(ChatGPT Plus/Pro → Codex 额度)。原生 Responses API(chatgpt.com 后端),非 OpenAI 兼容。
  // ⚠️ 私有契约:固定回环 1455/auth/callback、需 id_token_add_organizations 才拿到 account_id。失效先核对此处。
  codex: {
    id: 'codex',
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann', // Codex CLI 公开 client
    scope: 'openid profile email offline_access',
    authorizationEndpoint: 'https://auth.openai.com/oauth/authorize',
    tokenEndpoint: 'https://auth.openai.com/oauth/token',
    redirectHost: 'localhost', // redirect_uri 须精确匹配注册值 http://localhost:1455/auth/callback
    redirectPort: 1455,
    redirectPath: '/auth/callback',
    baseUrl: 'https://chatgpt.com/backend-api/codex',
    protocol: 'openai-responses',
    // 仅兜底提示(实拉 /models 失败时才用),快照会过时——真实列表以 fetchProviderModels 实拉为准。
    // 真实目录按当前账号返回,不把兜底提示合并进成功的响应。
    modelIds: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'],
    extraAuthParams: { id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true' },
  },
};

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function resolveEndpoints(p: OAuthProvider): Promise<{ authorize: string; token: string }> {
  if (p.authorizationEndpoint && p.tokenEndpoint) return { authorize: p.authorizationEndpoint, token: p.tokenEndpoint };
  if (!p.discoveryUrl) throw new Error(`provider ${p.id} 缺少 endpoints/discovery`);
  const d: any = await fetch(p.discoveryUrl).then((r) => r.json());
  if (!d.authorization_endpoint || !d.token_endpoint) throw new Error(`${p.id} discovery 缺 endpoint`);
  return { authorize: d.authorization_endpoint, token: d.token_endpoint };
}

/** 解 JWT payload(不验签,只读 claim)。 */
function decodeJwtPayload(jwt?: string): any {
  if (!jwt || typeof jwt !== 'string') return null;
  const seg = jwt.split('.')[1];
  if (!seg) return null;
  try {
    return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/** 从 id_token / access_token 解出 Codex 的 chatgpt_account_id(responses 端点必需的 header)。 */
function extractChatgptAccountId(tok: any): string | undefined {
  for (const jwt of [tok?.id_token, tok?.access_token]) {
    const p = decodeJwtPayload(jwt);
    if (!p) continue;
    const auth = p['https://api.openai.com/auth'] || {};
    const id = auth.chatgpt_account_id || p.chatgpt_account_id || auth.organization_id;
    if (id) return String(id);
  }
  return undefined;
}

/**
 * 登录后问 provider 的 `/models` 端点拿真实可用模型列表,免得硬编 slug 过时。
 * Codex/OpenAI 兼容=`{base}/models`(Codex MODELS_ENDPOINT 即 /models)。
 * 失败/离线返回 null,调用方回退到 OAUTH_PROVIDERS 里的硬编提示。
 */
export async function fetchProviderModels(p: OAuthProvider, accessToken: string, accountId?: string): Promise<string[] | null> {
  return (await fetchProviderCatalog(p, accessToken, accountId))?.ids ?? null;
}

/**
 * 同一趟 `/models`,连 Fast 档一起拿:Codex 目录每个模型带 `service_tiers: [{ id: 'priority', name: 'Fast', description }]`
 * (10-25 实测 0.159.2 目录九个模型都有;Codex CLI 的 /fast 即请求体 `service_tier: "priority"`,`fast` / `flex` 后端 400)。
 * fastTiers 只收 id=priority 的那条,值是说明原文(「1.5x speed」/「2x speed, increased usage」),界面据此显示与翻译。
 */
export async function fetchProviderCatalog(p: OAuthProvider, accessToken: string, accountId?: string, request: LoginRequest = fetch): Promise<{ ids: string[]; fastTiers: Record<string, string> } | null> {
  try {
    const base = p.baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
    if (p.protocol === 'grok-build') Object.assign(headers, buildGrokBuildHeaders(accessToken));
    let url: string;
    if (p.protocol === 'openai-responses') {
      // Codex 后端强制要求 client_version query(缺=400),后端还按它 gate 新模型——太老的版本号看不到新 slug。
      url = `${base}/models?client_version=${CODEX_MODELS_CLIENT_VERSION}`;
      if (accountId) headers['chatgpt-account-id'] = accountId;
    } else {
      url = `${base}/models`; // OpenAI 兼容
      if (accountId) headers['chatgpt-account-id'] = accountId;
    }
    const res = await request(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const j: any = await res.json();
    const arr: any[] = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : []; // Codex 实测 { models: [...] }
    const visible = arr.filter((m) => {
      const v = m?.visibility;
      return v == null || (v !== 'hide' && v !== 'hidden');
    });
    const ids = visible
      .map((m) => m?.slug || m?.id)
      .filter((s: any): s is string => typeof s === 'string' && s.length > 0);
    const fastTiers: Record<string, string> = {};
    for (const m of visible) {
      const slug = m?.slug || m?.id;
      const tier = Array.isArray(m?.service_tiers) ? m.service_tiers.find((t: any) => t?.id === 'priority') : null;
      if (typeof slug === 'string' && slug && tier) fastTiers[slug] = String(tier.description || tier.name || 'Fast');
    }
    return ids.length ? { ids: Array.from(new Set(ids)), fastTiers } : null;
  } catch {
    return null;
  }
}

type LoginRequest = (url: string, init: RequestInit) => Promise<Response>;
interface LoginOptions {
  credentialFile?: string;
  request?: LoginRequest;
  locale?: 'zh' | 'en';
}

/** 跑完整 loopback+PKCE 登录,返回并落盘 OAuthTokens。 */
export async function providerOAuthLogin(p: OAuthProvider, options: LoginOptions = {}): Promise<OAuthTokens> {
  const { authorize, token } = await resolveEndpoints(p);
  const { verifier, challenge } = pkce();
  const state = randomBytes(16).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  const redirectUri = `http://${p.redirectHost}:${p.redirectPort}${p.redirectPath}`;

  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: redirectUri,
    scope: p.scope,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  for (const [k, v] of Object.entries(p.extraAuthParams || {})) authParams.set(k, v);
  const authUrl = `${authorize}?${authParams.toString()}`;

  const text = loginMessages[options.locale ?? 'zh'];
  const request = options.request ?? fetch;
  return withLoginCallback(p, state, text, () => {
    if (!options.credentialFile) {
      console.log(`\n  \x1b[36m在浏览器打开此链接登录 ${p.id}\x1b[0m(已尝试自动打开):`);
      console.log(`  ${authUrl}\n`);
      console.log('\x1b[2m  等待浏览器回调…\x1b[0m');
    }
    openBrowser(authUrl);
  }, async code => {
    const response = await request(token, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: p.clientId, redirect_uri: redirectUri }).toString(),
    }).catch(() => { throw new LoginFailure('network', text); });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new LoginFailure('exchange', text, response.status);
    }
    const tok: any = await response.json().catch(() => null);
    if (typeof tok?.access_token !== 'string' || !tok.access_token.trim()) throw new LoginFailure('exchange', text);

    const creds = await loginCredentials(p, token, tok, request);
    try { saveProviderCred(p.id, creds, options.credentialFile); } catch { throw new LoginFailure('save', text); }
    return creds;
  });
}

async function loginCredentials(p: OAuthProvider, token: string, tok: any, request: LoginRequest): Promise<OAuthTokens> {
  const expiresIn = Number(tok.expires_in ?? p.tokenTtlSeconds ?? 0);
  const creds: OAuthTokens = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined,
    baseUrl: p.baseUrl,
    tokenEndpoint: token,
    clientId: p.clientId,
  };
  // Codex 订阅:responses 端点必需 chatgpt-account-id,从 id_token JWT 解出存盘。
  if (p.protocol === 'openai-responses') {
    const acct = extractChatgptAccountId(tok);
    if (acct) creds.account_id = acct;
  }
  // 登录即问 /models 拿真实模型列表(失败则后续 load 时再懒补;再不行回退硬编提示)。
  const catalog = await fetchProviderCatalog(p, creds.access_token, creds.account_id, request);
  if (catalog) {
    creds.modelIds = normalizeProviderModelIds(p.id, catalog.ids);
    creds.modelIdsAt = Date.now();
    creds.fastTiers = catalog.fastTiers;
    if (p.id === 'codex') creds.modelIdsClientVersion = CODEX_MODELS_CLIENT_VERSION;
  }
  return creds;
}

async function refresh(t: OAuthTokens, p?: OAuthProvider): Promise<OAuthTokens> {
  if (!t.refresh_token) return t;
  const r: any = await fetch(t.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.clientId }).toString(),
    signal: AbortSignal.timeout(15_000), // 续期在每次取用模型的路径上:令牌端点挂住不能把所有 run 一起拖死
  }).then((r) => r.json()).catch(() => null);
  if (!r?.access_token) return t;
  return {
    ...t,
    access_token: r.access_token,
    refresh_token: r.refresh_token || t.refresh_token,
    expires_at: r.expires_in
      ? Date.now() + r.expires_in * 1000
      : p?.tokenTtlSeconds
        ? Date.now() + p.tokenTtlSeconds * 1000
        : t.expires_at,
  };
}

const refreshing = new Map<string, Promise<OAuthTokens | undefined>>();
/**
 * 取用前续期。access_token 此前只在引擎启动时检查一次(loadOAuthDirectProviders),xAI 的 token ≈6h 过期,
 * 后端跑过这个时长后每次调用都是「Invalid or expired credentials」,重启才好(反馈 6a239e58)。
 * 每次都从盘上读:别的进程(TUI、另一个引擎实例)可能已经续过并轮换了 refresh_token,或者换了账号重新登录。
 * force = 上游已经明说凭证失效(时钟偏差、服务端提前作废),不看 expires_at 直接续。
 * 返回盘上当前那条凭证(续不上就是旧的那条);不是订阅登录的 provider、或已不在盘上(登出)返回 undefined。
 * 调用方要 token 与 account_id **成对**用:Codex 的请求头带账号 id,新 token 配旧账号必被拒。
 */
export function freshOAuthCred(providerId: string, force = false): Promise<OAuthTokens | undefined> {
  const pending = refreshing.get(providerId);
  if (pending) return pending;
  const cfg = OAUTH_PROVIDERS[providerId];
  const tok = loadProviderCreds()[providerId];
  if (!cfg || !tok?.access_token) return Promise.resolve(undefined);
  if (!force && !(tok.expires_at && tok.expires_at < Date.now() + 120_000)) return Promise.resolve(tok);
  const run = refresh(tok, cfg)
    .then((next) => {
      let out: OAuthTokens | undefined;
      // 锁内以盘上此刻的记录为准:没续上、或续期期间这条已被别人动过(另一进程已续并轮换 / 重新登录 / 登出)→ 不写,用盘上那条。
      // 只换 token 三件套:模型目录等字段是别处(启动时的目录懒刷)写的,不拿续期前读到的旧值盖回去。
      updateProviderCred(providerId, (cur) => {
        out = cur;
        // 没续上 = refresh 原样把传进去的那条还回来(next === tok)。不能拿「access_token 没变」当没续上:
        // 有的端点续期只轮换 refresh_token、access_token 原样返回,那次不落盘,盘上就留着一个已经作废的 refresh_token。
        if (!cur || next === tok || cur.refresh_token !== tok.refresh_token) return undefined;
        return (out = { ...cur, access_token: next.access_token, refresh_token: next.refresh_token, expires_at: next.expires_at });
      });
      return out;
    })
    .finally(() => refreshing.delete(providerId));
  refreshing.set(providerId, run);
  return run;
}

/** 兼容 provider 端点/模型更名;旧凭证可能还记着 api.x.ai 和 grok-build-0.1。 */
function normalizeProviderModelIds(providerId: string, modelIds?: string[]): string[] | undefined {
  if (!modelIds?.length) return modelIds;
  if (providerId !== 'xai') return modelIds;
  return Array.from(new Set(modelIds.map((id) => id === 'grok-build-0.1' ? 'grok-build' : id)));
}

function subscriptionProvider(cfg: OAuthProvider, tok: OAuthTokens): DirectProvider {
  const ids = normalizeProviderModelIds(cfg.id, tok.modelIds);
  return {
    providerId: cfg.id, baseUrl: cfg.baseUrl, protocol: cfg.protocol, oauth: true,
    apiKey: tok.access_token, accountId: tok.account_id,
    modelIds: ids?.length ? ids : cfg.modelIds,
    ...(tok.fastTiers ? { fastTiers: tok.fastTiers } : {}),
  };
}

/** Reload is read-only. Use the saved catalog and let the usual request path renew tokens. */
export function readSubscriptionProviders(): DirectProvider[] {
  const path = providerAuthFile();
  let store: Record<string, OAuthTokens>;
  try {
    store = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !lstatSync(path, { throwIfNoEntry: false })) return [];
    throw new Error('Cannot read subscription providers');
  }
  if (!store || typeof store !== 'object' || Array.isArray(store)) throw new Error('Invalid subscription providers');
  const providers: DirectProvider[] = [];
  for (const [id, tok] of Object.entries(store)) {
    if (!Object.hasOwn(OAUTH_PROVIDERS, id)) continue;
    if (typeof tok?.access_token !== 'string' || !tok.access_token.trim() ||
        (tok.modelIds !== undefined && !Array.isArray(tok.modelIds))) throw new Error('Invalid subscription provider');
    providers.push(subscriptionProvider(OAUTH_PROVIDERS[id], tok));
  }
  return providers;
}

/** 读出所有已登录的 OAuth provider,过期(120s skew)则刷新并回写,转成 DirectProvider 接进 registry。 */
export async function loadOAuthDirectProviders(): Promise<DirectProvider[]> {
  const store = loadProviderCreds();
  const out: DirectProvider[] = [];
  for (const [id, t] of Object.entries(store)) {
    const cfg = OAUTH_PROVIDERS[id];
    // 认不出的 provider 一律跳过(**不删凭证,只是不装载**)。protocol 只存在于 cfg 里,凭证文件里没有 ——
    // 少了 cfg 就会默默按 'openai' 兼容协议去打人家的原生端点,变成一个「在模型列表里、点了就 404」的
    // 幽灵 provider。删掉的 claude 条目要靠这一步才真正对老装机生效。
    if (!Object.hasOwn(OAUTH_PROVIDERS, id)) continue;
    let tok = t;
    if (tok.expires_at && tok.expires_at < Date.now() + 120_000) {
      // 与取用时同一条续期(freshOAuthCred):续完在锁内比对盘上此刻的记录才写。以前这里续完整条写回 —— 续期是一次网络往返,
      // 期间别的进程(另一个引擎、TUI)已经续过并轮换了 refresh_token 的话,整条写回会把它盖成旧值,那家就只能重新登录。
      const fresh = await freshOAuthCred(id).catch(() => tok);
      if (!fresh) continue; // 续期期间已登出:不装载,也不写回来
      tok = fresh;
    }
    let changed = false;
    // 配置是端点协议的唯一真源,避免旧版本把 xAI OAuth token 继续发往 api.x.ai。
    if (tok.baseUrl !== cfg.baseUrl) {
      tok = { ...tok, baseUrl: cfg.baseUrl };
      changed = true;
    }
    const normalizedModelIds = normalizeProviderModelIds(id, tok.modelIds);
    const modelIdsChanged = normalizedModelIds?.length !== tok.modelIds?.length
      || normalizedModelIds?.some((modelId, i) => modelId !== tok.modelIds?.[i]);
    if (modelIdsChanged) {
      tok = { ...tok, modelIds: normalizedModelIds };
      changed = true;
    }
    // 模型列表懒刷:缓存为空或超过 24h(provider 会上新模型,冻结的缓存=用户「看不到最新模型」)→
    // 拉一次回写;失败保留旧缓存下次再试。
    const stale = !tok.modelIds?.length || (tok.modelIdsAt ?? 0) < Date.now() - 24 * 3600_000
      || (id === 'codex' && (tok.modelIdsClientVersion !== CODEX_MODELS_CLIENT_VERSION || !tok.fastTiers)); // 老文件没有 fastTiers:补拉一次
    if (stale) {
      const catalog = await fetchProviderCatalog(cfg, tok.access_token, tok.account_id);
      if (catalog) {
        tok = { ...tok, modelIds: normalizeProviderModelIds(id, catalog.ids), modelIdsAt: Date.now(), fastTiers: catalog.fastTiers };
        if (id === 'codex') tok.modelIdsClientVersion = CODEX_MODELS_CLIENT_VERSION;
        changed = true;
      }
    }
    if (changed) {
      // 锁内对着盘上**此刻**的记录补(上面拉模型列表也是一次网络往返),token 三件套始终以盘上为准:
      //  - 端点迁移与哪一次登录无关,照补;
      //  - 模型目录是拿这一趟开头那个 token 拉的。盘上的 token 已经不是它(别的进程续过期,或换了账号重新登录)→ 目录不补
      //    —— 换号的话那是另一个账号的目录,补上去还会被当成 24 小时内的新鲜缓存;改用盘上那条来装载,下次启动再拉;
      //  - 期间登出了的不写回来,也不装载。
      const fetchedWith = tok.access_token;
      const catalogue = Object.fromEntries(Object.entries({ modelIds: tok.modelIds, modelIdsAt: tok.modelIdsAt, modelIdsClientVersion: tok.modelIdsClientVersion, fastTiers: tok.fastTiers }).filter(([, v]) => v !== undefined));
      let onDisk: OAuthTokens | undefined;
      updateProviderCred(id, (cur) => {
        if (!cur) return (onDisk = undefined);
        const same = cur.access_token === fetchedWith;
        onDisk = { ...cur, baseUrl: cfg.baseUrl, ...(same ? catalogue : {}) };
        return same || cur.baseUrl !== cfg.baseUrl ? onDisk : undefined;
      });
      if (!onDisk) continue;
      tok = onDisk;
    }
    out.push(subscriptionProvider(cfg, tok));
  }
  return out;
}
