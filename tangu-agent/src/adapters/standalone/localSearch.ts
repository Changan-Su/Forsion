/**
 * standalone 本地联网搜索(BYO-key)—— server 端 webSearchService 的引擎侧镜像。
 *
 * 场景:未登录 Forsion 或想用自己 key 的用户。配置在 config.json 的 `webSearch` 段:
 *   { "provider": "auto"|"bocha"|"tavily"|"zhipu"|"deepseek"|"duckduckgo",
 *     "bochaApiKey": string, "tavilyApiKey": string, "zhipuApiKey": string, "deepseekApiKey": string,
 *     "order": ["bocha", "deepseek", ...] }   // 设置页排的「使用中」顺序;缺省 = 老规则推出来
 *
 * 路由语义见 multiBrain:本地配置了 provider → 本地直搜;否则走云 brain;云不可用 → 本地
 * DuckDuckGo 免费兜底。运行时降级与 server 同款:按 order 从上往下试,出错换下一个;
 * 非中文查询把 Tavily / DuckDuckGo 提到最前(其余相对顺序不变)。
 *
 * provider 协议实现须与 server/microserver/brain-api/services/webSearchService.ts 保持一致(两份)。
 * ponytail: 不支持 outbound proxy —— 引擎零新依赖(Node 裸 fetch 无 ProxyAgent);大陆用户
 * 用国内 provider(博查/智谱)即可,需要代理再引 undici。
 */
import { getRawSection } from '../../core/config.js';
import type { ImageSearchHit } from '../../seams/cloudBrain.js';

export type LocalSearchProvider = 'auto' | 'bocha' | 'tavily' | 'zhipu' | 'deepseek' | 'duckduckgo';
export type ConcreteProvider = Exclude<LocalSearchProvider, 'auto'>;
/** 老 auto 序(没排过顺序时照它推);DDG 免 Key、恒「已连接」。 */
export const SEARCH_PROVIDERS: ConcreteProvider[] = ['bocha', 'tavily', 'zhipu', 'deepseek', 'duckduckgo'];

/** 智谱引擎档位(与 server webSearchService 同表):std ¥0.01 基础(长尾专名易糊)/
 *  pro ¥0.03 自研多引擎 / sogou ¥0.05 搜狗 / quark ¥0.05 夸克(默认,真引擎索引)。 */
export type ZhipuEngine = 'search_std' | 'search_pro' | 'search_pro_sogou' | 'search_pro_quark';
export const ZHIPU_ENGINES: ZhipuEngine[] = ['search_std', 'search_pro', 'search_pro_sogou', 'search_pro_quark'];
const DEFAULT_ZHIPU_ENGINE: ZhipuEngine = 'search_pro_quark';

export interface LocalWebSearchConfig {
  provider: LocalSearchProvider;
  bochaApiKey: string | null;
  tavilyApiKey: string | null;
  zhipuApiKey: string | null;
  deepseekApiKey: string | null;
  zhipuEngine: ZhipuEngine;
  /** 「使用中」的搜索源,按试的顺序;null = 没排过,照老规则。不在里面的已连接源 = 停用。 */
  order: ConcreteProvider[] | null;
}

export type LastTest = { ok: boolean; latencyMs: number; resultCount?: number; error?: string; at: number };

/** date:服务给了发布日期才带(只进结构化来源,formatHits 不印它,给模型的文字不变)。 */
export type SearchHit = { title: string; url?: string; snippet?: string; date?: string };
export type SearchOk = { provider: string; text: string; results: SearchHit[] };

const SEARCH_TIMEOUT_MS = 8_000;
const IMAGE_SEARCH_TIMEOUT_MS = 15_000;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** 读 config.json webSearch 段并归一化;段缺失 → 全空(auto)。 */
export function loadLocalWebSearchConfig(): LocalWebSearchConfig {
  const raw = getRawSection('webSearch');
  const o = raw && typeof raw === 'object' ? raw : {};
  const p = String(o.provider ?? 'auto');
  return {
    provider: (['auto', 'bocha', 'tavily', 'zhipu', 'deepseek', 'duckduckgo'] as const).includes(p as any) ? (p as LocalSearchProvider) : 'auto',
    bochaApiKey: str(o.bochaApiKey),
    tavilyApiKey: str(o.tavilyApiKey),
    zhipuApiKey: str(o.zhipuApiKey),
    deepseekApiKey: str(o.deepseekApiKey),
    zhipuEngine: ZHIPU_ENGINES.includes(o.zhipuEngine as ZhipuEngine) ? (o.zhipuEngine as ZhipuEngine) : DEFAULT_ZHIPU_ENGINE,
    order: Array.isArray(o.order) ? normalizeOrder(o.order) : null,
  };
}

/** 只留认得的、去重。 */
export function normalizeOrder(v: unknown[]): ConcreteProvider[] {
  return [...new Set(v.map(String))].filter((p): p is ConcreteProvider => SEARCH_PROVIDERS.includes(p as ConcreteProvider));
}

export function isConnected(cfg: LocalWebSearchConfig, p: ConcreteProvider): boolean {
  if (p === 'duckduckgo') return true;
  return !!({ bocha: cfg.bochaApiKey, tavily: cfg.tavilyApiKey, zhipu: cfg.zhipuApiKey, deepseek: cfg.deepseekApiKey })[p];
}

/** 用户是否显式配置了本地搜索(任一 key,或明选了具体 provider)。auto 且无 key = 未配置。 */
export function hasLocalSearchProvider(cfg: LocalWebSearchConfig): boolean {
  return !!(cfg.bochaApiKey || cfg.tavilyApiKey || cfg.zhipuApiKey || cfg.deepseekApiKey) || cfg.provider !== 'auto';
}

function pickProvider(cfg: LocalWebSearchConfig): Exclude<LocalSearchProvider, 'auto'> {
  if (cfg.provider !== 'auto') return cfg.provider;
  if (cfg.bochaApiKey) return 'bocha';
  if (cfg.tavilyApiKey) return 'tavily';
  if (cfg.zhipuApiKey) return 'zhipu';
  if (cfg.deepseekApiKey) return 'deepseek';
  return 'duckduckgo';
}

/** 用户排的顺序(还没按语种调):排过 = order 里已连接的;没排过 = 老规则(选中者打头 → 其余已配 key → DDG 垫底)。
 *  provider ≠ auto 的「钉住」只有 Tangu 改设置会写(设置页保存顺序时写回 auto),意思是把它提到最前。 */
export function searchOrder(cfg: LocalWebSearchConfig): ConcreteProvider[] {
  if (!cfg.order) {
    const primary = pickProvider(cfg);
    return [primary, ...SEARCH_PROVIDERS.filter((p) => p !== primary && isConnected(cfg, p))];
  }
  const base = cfg.order.filter((p) => isConnected(cfg, p));
  return cfg.provider === 'auto' ? base : [cfg.provider, ...base.filter((p) => p !== cfg.provider)];
}

/** 查询含 CJK(汉字/假名/谚文)= 中文生态源(博查/智谱/DeepSeek)的主场;与 server 同一判据。 */
export function hasCjk(q: string): boolean {
  return /[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]/.test(q);
}
const GLOBAL_SOURCES: ConcreteProvider[] = ['tavily', 'duckduckgo'];

/** 实际试的顺序:非中文查询把 Tavily / DDG 提到最前,其余相对顺序不变(中文源对英文查询常返回「成功的无关结果」,
 *  事后降级触发不了,只能事前排;与 server candidateOrder 同一算法)。纯函数,导出供测试。 */
export function candidateOrder(cfg: LocalWebSearchConfig, queryText?: string): ConcreteProvider[] {
  const base = searchOrder(cfg);
  if (!queryText || hasCjk(queryText)) return base;
  return [...base.filter((p) => GLOBAL_SOURCES.includes(p)), ...base.filter((p) => !GLOBAL_SOURCES.includes(p))];
}

// ── provider 实现(与 server 同协议)──────────────────────────────────────────

async function searchBocha(query: string, maxResults: number, apiKey: string): Promise<SearchOk> {
  const r = await fetch('https://api.bochaai.com/v1/web-search', {
    method: 'POST',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, count: maxResults, summary: true, freshness: 'noLimit' }),
  });
  if (!r.ok) throw new Error(`Bocha HTTP ${r.status} — ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const results: SearchHit[] = (j?.data?.webPages?.value || []).slice(0, maxResults).map((p: any) => ({
    title: p.name || p.title || '', url: p.url, snippet: p.summary || p.snippet, date: p.datePublished || undefined,
  }));
  return { provider: 'bocha', text: formatHits('Bocha', results), results };
}

async function searchTavily(query: string, maxResults: number, apiKey: string): Promise<SearchOk> {
  const r = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults, include_answer: true, search_depth: 'basic' }),
  });
  if (!r.ok) throw new Error(`Tavily HTTP ${r.status} — ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const results: SearchHit[] = (j?.results || []).slice(0, maxResults).map((p: any) => ({
    title: p.title, url: p.url, snippet: p.content, date: p.published_date || undefined,
  }));
  const parts: string[] = [];
  if (typeof j?.answer === 'string' && j.answer.trim()) parts.push(`Answer: ${j.answer}`);
  if (results.length) parts.push(formatHits('Tavily', results));
  return { provider: 'tavily', text: parts.length ? parts.join('\n\n') : 'No results found.', results };
}

async function searchZhipu(query: string, maxResults: number, apiKey: string, engine: ZhipuEngine): Promise<SearchOk> {
  const r = await fetch('https://open.bigmodel.cn/api/paas/v4/web_search', {
    method: 'POST',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ search_query: query, search_engine: engine, count: maxResults }),
  });
  if (!r.ok) throw new Error(`Zhipu HTTP ${r.status} — ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const items = j?.search_result || j?.data?.search_result || [];
  const results: SearchHit[] = items.slice(0, maxResults).map((p: any) => ({
    title: p.title, url: p.link || p.url, snippet: p.content || p.snippet, date: p.publish_date || undefined,
  }));
  return { provider: 'zhipu', text: formatHits('Zhipu', results), results };
}

/** 上游的上限是 10000 个 Unicode 字符,超了整个请求 400。按码点截,别把代理对切成两半。 */
function clipDeepSeekQuery(query: string): string {
  return Array.from(query.trim()).slice(0, 10_000).join('');
}

/** DeepSeek Search(api-docs.deepseek.com/zh-cn/guides/search):¥5/千次成功请求,账号级 100 QPS(文本与图片共用)。
 *  上游对越界参数直接 400:query 1~10000 字符、count 1~50 —— 在这里夹住,别让长查询每次都掉进降级链。 */
async function searchDeepSeek(query: string, maxResults: number, apiKey: string): Promise<SearchOk> {
  const count = Math.min(50, Math.max(1, Number.isFinite(maxResults) ? Math.trunc(maxResults) : 5));
  const r = await fetch('https://api.deepseek.com/v1/tools/search', {
    method: 'POST',
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: clipDeepSeekQuery(query), count }),
  });
  if (!r.ok) throw new Error(`DeepSeek HTTP ${r.status} — ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const j: any = await r.json();
  const results: SearchHit[] = (j?.results || []).slice(0, count).map((p: any) => ({
    title: p.title || p.site_name || '', url: p.url, snippet: p.summary || p.snippet,
  }));
  return { provider: 'deepseek', text: formatHits('DeepSeek', results), results };
}

/** DeepSeek 图片搜索的响应 → ImageSearchHit[]。没有来源网页、或三个图片地址一个都没有的不要。
 *  与 server webSearchService.ts 的同名函数保持一致(两份)。 */
export function parseDeepSeekImages(body: any, max: number): ImageSearchHit[] {
  const http = (v: unknown): string | undefined => {
    if (typeof v !== 'string' || v.length > 8192) return undefined;
    try { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? v : undefined; } catch { return undefined; }
  };
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, 300) : undefined);
  const out: ImageSearchHit[] = [];
  for (const r of Array.isArray(body?.results) ? body.results : []) {
    if (out.length >= max) break;
    const pageUrl = http(r?.url);
    const imageUrl = http(r?.image?.url);
    const thumbnailUrl = http(r?.image?.thumbnail_url);
    const originalUrl = http(r?.image?.originurl);
    if (!pageUrl || !(imageUrl || thumbnailUrl || originalUrl)) continue;
    const site = text(r.site_name);
    const alt = text(r.image.image_alt);
    const date = text(r.date);
    out.push({
      title: text(r.title) ?? alt ?? site ?? new URL(pageUrl).hostname, pageUrl,
      ...(site ? { site } : {}), ...(date ? { date } : {}), ...(alt ? { alt } : {}),
      ...(imageUrl ? { imageUrl } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}), ...(originalUrl ? { originalUrl } : {}),
    });
  }
  return out;
}

async function searchDuckDuckGo(query: string, maxResults: number): Promise<SearchOk> {
  // Instant Answer 先;无 abstract/answer/related 落 html.duckduckgo.com 爬结果页。
  const r = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, {
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { Accept: 'application/json', 'User-Agent': 'Tangu-WebAccess/1.0' },
  }).catch(() => null);

  const data: any = r && r.ok ? await r.json().catch(() => ({})) : {};
  const related: SearchHit[] = [];
  const flatten = (topics: any[]) => {
    for (const t of topics) {
      if (t?.Text) related.push({ title: t.Text, url: t.FirstURL });
      if (Array.isArray(t?.Topics)) flatten(t.Topics);
    }
  };
  if (Array.isArray(data?.RelatedTopics)) flatten(data.RelatedTopics);

  const textParts: string[] = [];
  if (typeof data?.AbstractText === 'string' && data.AbstractText.trim()) {
    textParts.push(data.AbstractURL ? `${data.AbstractText}\nSource: ${data.AbstractURL}` : data.AbstractText);
  }
  if (typeof data?.Answer === 'string' && data.Answer.trim()) textParts.push(`Answer: ${data.Answer}`);
  let finalResults = related.slice(0, maxResults);
  if (finalResults.length) {
    textParts.push(`Related results:\n${finalResults.map((it) => `- ${it.title}${it.url ? ` (${it.url})` : ''}`).join('\n')}`);
  }

  if (textParts.length === 0) {
    const htmlR = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; Tangu-WebAccess/1.0)',
      },
    });
    if (htmlR.ok) {
      const out = parseDdgHtml(await htmlR.text(), maxResults);
      if (out.length) {
        finalResults = out;
        textParts.push(formatHits('', out));
      }
    }
  }

  return {
    provider: textParts.length === 0 || related.length === 0 ? 'duckduckgo_html' : 'duckduckgo_instant_answer',
    text: textParts.length ? textParts.join('\n\n') : 'No results found.',
    results: finalResults,
  };
}

/** DDG 结果页解析(与 server 同一正则);导出供测试。 */
export function parseDdgHtml(html: string, maxResults: number): SearchHit[] {
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/div>)?/gi;
  const decode = (s: string) => s
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
  const stripHtml = (s: string) => decode(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  const normalizeUrl = (raw: string) => {
    try {
      const u = new URL(decode(raw), 'https://duckduckgo.com');
      return u.searchParams.get('uddg') ? decodeURIComponent(u.searchParams.get('uddg')!) : u.toString();
    } catch { return decode(raw); }
  };
  const out: SearchHit[] = [];
  for (const m of html.matchAll(re)) {
    const title = stripHtml(m[2] ?? '');
    const url = normalizeUrl(m[1] ?? '');
    const snippet = (m[3] ?? m[4]) ? stripHtml(m[3] ?? m[4] ?? '') : undefined;
    if (!title || !url) continue;
    out.push({ title, url, snippet });
    if (out.length >= maxResults) break;
  }
  return out;
}

function formatHits(label: string, results: SearchHit[]): string {
  if (!results.length) return 'No results found.';
  const head = label ? `Search results (${label}):` : 'Search results:';
  return `${head}\n${results
    .map((it, i) => `${i + 1}. ${it.title}\n  ${it.url}${it.snippet ? `\n  ${it.snippet}` : ''}`)
    .join('\n')}`;
}

/** 报错会原样进搜索结果:Key 中间夹换行时,fetch 的 header 校验错误会带出整串 `Bearer <key>`,先抹掉。 */
function scrubKeys(msg: string, cfg: LocalWebSearchConfig): string {
  for (const k of [cfg.bochaApiKey, cfg.tavilyApiKey, cfg.zhipuApiKey, cfg.deepseekApiKey]) if (k) msg = msg.split(k).join('***');
  return msg;
}

async function runProvider(which: Exclude<LocalSearchProvider, 'auto'>, cfg: LocalWebSearchConfig, query: string, maxResults: number): Promise<SearchOk> {
  switch (which) {
    case 'bocha':
      if (!cfg.bochaApiKey) throw new Error('Bocha selected but no API key configured');
      return searchBocha(query, maxResults, cfg.bochaApiKey);
    case 'tavily':
      if (!cfg.tavilyApiKey) throw new Error('Tavily selected but no API key configured');
      return searchTavily(query, maxResults, cfg.tavilyApiKey);
    case 'zhipu':
      if (!cfg.zhipuApiKey) throw new Error('Zhipu selected but no API key configured');
      return searchZhipu(query, maxResults, cfg.zhipuApiKey, cfg.zhipuEngine);
    case 'deepseek':
      if (!cfg.deepseekApiKey) throw new Error('DeepSeek selected but no API key configured');
      return searchDeepSeek(query, maxResults, cfg.deepseekApiKey);
    default:
      return searchDuckDuckGo(query, maxResults);
  }
}

/** 本地搜索入口:降级链 + 注记。cfgOverride 供「云不可用 → 强制 DDG 兜底」等场景。 */
export async function runLocalSearch(query: string, maxResults: number, cfgOverride?: Partial<LocalWebSearchConfig>): Promise<SearchOk> {
  const cfg: LocalWebSearchConfig = { ...loadLocalWebSearchConfig(), ...cfgOverride };
  const failures: string[] = [];
  for (const which of candidateOrder(cfg, query)) {
    try {
      const out = await runProvider(which, cfg, query, maxResults);
      if (failures.length) {
        out.text = `[web_search note] primary provider failed (${failures.join('; ')}); results served by ${out.provider}.\n\n${out.text}`;
      }
      return out;
    } catch (e) {
      failures.push(`${which}: ${scrubKeys(e instanceof Error ? e.message : String(e), cfg)}`);
    }
  }
  throw new Error(`All local search providers failed — ${failures.join(' | ')}`);
}

/** 图片搜索目前只有 DeepSeek 一家:连着、且没在设置里停用才算有。 */
export function hasLocalImageSearch(cfg: LocalWebSearchConfig): boolean {
  return !!cfg.deepseekApiKey && searchOrder(cfg).includes('deepseek');
}

/** 按文字搜图(type: text_to_image),用户自己的 Key。没有可换的源,出错直接抛;Key 不进报错。 */
export async function searchLocalImages(queryText: string, maxResults: number, signal?: AbortSignal): Promise<{ provider: string; images: ImageSearchHit[] }> {
  const cfg = loadLocalWebSearchConfig();
  const query = clipDeepSeekQuery(queryText);
  if (!query) throw new Error('query is required');
  if (!hasLocalImageSearch(cfg)) throw new Error('image_search_unavailable');
  const count = Math.min(20, Math.max(1, Math.trunc(maxResults) || 8));
  const timeout = AbortSignal.timeout(IMAGE_SEARCH_TIMEOUT_MS);
  try {
    const r = await fetch('https://api.deepseek.com/v1/tools/search', {
      method: 'POST',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.deepseekApiKey}` },
      body: JSON.stringify({ type: 'text_to_image', query, count }),
    });
    if (!r.ok) {
      // 报错正文是对方写的,进日志不进模型
      console.warn('[image-search] DeepSeek', r.status, scrubKeys((await r.text().catch(() => '')).slice(0, 200), cfg));
      throw new Error(`DeepSeek HTTP ${r.status}`);
    }
    return { provider: 'deepseek', images: parseDeepSeekImages(await r.json(), count) };
  } catch (e) {
    signal?.throwIfAborted();
    throw new Error(scrubKeys(e instanceof Error ? e.message : String(e), cfg));
  }
}

// ponytail: 只记在内存里,引擎重启就没了;要跨重启再落 config.json。
const lastTests: Partial<Record<ConcreteProvider, LastTest>> = {};

/** 设置页「测试」:只测指定 provider,不降级、不落盘(结果记进 lastTests)。apiKey 传 '__keep__' 用已存 key。 */
export async function testLocalSearch(input: { provider: LocalSearchProvider; apiKey?: string; zhipuEngine?: string }): Promise<{
  ok: boolean; provider: string; latencyMs: number; resultCount?: number; sampleTitle?: string; error?: string;
}> {
  const stored = loadLocalWebSearchConfig();
  const key = input.apiKey === '__keep__' || input.apiKey === undefined ? undefined : (input.apiKey || null);
  const cfg: LocalWebSearchConfig = {
    ...stored,
    provider: input.provider,
    ...(input.provider === 'bocha' && key !== undefined ? { bochaApiKey: key } : {}),
    ...(input.provider === 'tavily' && key !== undefined ? { tavilyApiKey: key } : {}),
    ...(input.provider === 'zhipu' && key !== undefined ? { zhipuApiKey: key } : {}),
    ...(input.provider === 'deepseek' && key !== undefined ? { deepseekApiKey: key } : {}),
    ...(ZHIPU_ENGINES.includes(input.zhipuEngine as ZhipuEngine) ? { zhipuEngine: input.zhipuEngine as ZhipuEngine } : {}),
  };
  const which = input.provider === 'auto' ? searchOrder({ ...cfg, provider: 'auto' })[0] ?? 'duckduckgo' : input.provider;
  const start = Date.now();
  try {
    const out = await runProvider(which, cfg, 'forsion connectivity test', 3);
    lastTests[which] = { ok: true, latencyMs: Date.now() - start, resultCount: out.results.length, at: Date.now() };
    return { ok: true, provider: out.provider, latencyMs: Date.now() - start, resultCount: out.results.length, sampleTitle: out.results[0]?.title };
  } catch (e) {
    const error = scrubKeys(e instanceof Error ? e.message : String(e), cfg);
    lastTests[which] = { ok: false, latencyMs: Date.now() - start, error, at: Date.now() };
    return { ok: false, provider: which, latencyMs: Date.now() - start, error };
  }
}

/** 设置页 GET 用:key 只回 hasKey 布尔,永不回明文。 */
export function redactedLocalConfig(): {
  provider: LocalSearchProvider; bochaHasKey: boolean; tavilyHasKey: boolean; zhipuHasKey: boolean; deepseekHasKey: boolean; zhipuEngine: ZhipuEngine;
  effectiveProvider: string; configured: boolean; order: ConcreteProvider[]; lastTests: Partial<Record<ConcreteProvider, LastTest>>;
} {
  const cfg = loadLocalWebSearchConfig();
  return {
    provider: cfg.provider,
    bochaHasKey: !!cfg.bochaApiKey,
    tavilyHasKey: !!cfg.tavilyApiKey,
    zhipuHasKey: !!cfg.zhipuApiKey,
    deepseekHasKey: !!cfg.deepseekApiKey,
    zhipuEngine: cfg.zhipuEngine,
    effectiveProvider: searchOrder(cfg)[0] ?? 'none',
    configured: hasLocalSearchProvider(cfg),
    order: searchOrder(cfg).filter((p) => isConnected(cfg, p)), // 设置页「使用中」;钉住了却没 Key 的不列
    lastTests: { ...lastTests },
  };
}
