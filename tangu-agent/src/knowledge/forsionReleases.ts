/**
 * forsion_guide 的 whats_new:按版本 / 关键词取 Forsion 更新动态(12-18,仓谷查用户文档第 2 期,办法 B)。
 *
 * 为什么不再让模型自己 web_fetch 整份更新动态(第 1 期 ④ 绑微信腿 0/3):整份 JSON 约 530 KB、一整行,
 * web_fetch 的结果超过落盘阈值(tools/outputPersist.ts toolOutputTokenBudget:窗口的 5%,夹在 512~8500 token)
 * 只留头尾预览,答案在中段时模型不往下翻。这里在本地切小节、匹配,每次只回阈值以内的一段(调用方传 budget)。
 *
 * 约束(方案 docs/ToBeImproved/仓谷查用户文档_2026-12-18 §3、§5 第 2 期):
 *   - 只请求固定地址 RELEASES_API,不带账号身份、不经 brain;query 只在本地匹配,绝不出站。
 *   - 缓存只放进程内存、带过期,不落盘;失败不缓存。
 *   - 读失败 ≠ 没有:没连上 / 超时 / 非 2xx / 解析不了 / 结构不对都明说没连上、给链接、叫模型别猜;命中 0 条才说没找到。
 *   - 宿主沙箱里不联网(调用方判 isHostSandboxRestricted,这里只给文字)。
 * 纯逻辑(解析、切节、索引、匹配、按 budget 截断)都是纯函数,取数函数可替换(releasesSource.fetch),单测不联网。
 */
import { estimateTokensRough } from '../services/contextBudget.js';
import { fetchPublic, httpDeadline, readBodyCapped } from '../core/util/publicHttp.js';

export const RELEASES_API = 'https://forsion.net/api/website/releases';
export const RELEASES_PAGE = 'https://forsion.net/releases/';
export type ReleaseLang = 'zh' | 'en';

export interface Release {
  version: string;
  date: string;
  /** 适用端,如「桌面版与 Android」/「Desktop and Android」;接口没给就是空串。 */
  scope: { zh: string; en: string };
  markdown: { zh: string; en: string };
}

export interface ReleaseSection {
  release: Release;
  lang: ReleaseLang;
  title: string;
  /** 小节全文(含 `## 标题` 那行;版本总述那节没有标题行)。 */
  text: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const oneLine = (v: unknown): string => str(v).replace(/\s+/g, ' ').trim();

/** 接口结构不对 → null(当「没连上」处理,不当「没有更新」)。 */
export function parseReleases(json: unknown): Release[] | null {
  const list = (json as { releases?: unknown } | null)?.releases;
  if (!Array.isArray(list)) return null;
  const out: Release[] = [];
  for (const r of list) {
    const version = str(r?.version).trim();
    const zh = str(r?.markdown?.zh), en = str(r?.markdown?.en);
    if (!version || (!zh.trim() && !en.trim())) continue;
    out.push({ version, date: str(r?.date).trim(), scope: { zh: oneLine(r?.scope?.zh), en: oneLine(r?.scope?.en) }, markdown: { zh, en } });
  }
  return out.length ? out : null;
}

/** 按 `## ` 切小节;第一个 `## ` 之前的文字(版本总述)单独算一节,标题为空。 */
export function splitSections(markdown: string): Array<{ title: string; text: string }> {
  const out: Array<{ title: string; text: string }> = [];
  let cur: { title: string; lines: string[] } = { title: '', lines: [] };
  const flush = (): void => {
    const text = cur.lines.join('\n').trim();
    if (text) out.push({ title: cur.title, text });
  };
  let fence: string | null = null; // 代码块里的 `## ` 不算小节(Codex 评审)
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) fence = fence === null ? f[1][0] : fence === f[1][0] ? null : fence;
    const m = fence === null ? /^##[ \t]+(.+?)[ \t#]*$/.exec(line) : null;
    if (m) { flush(); cur = { title: m[1], lines: [line] }; } else cur.lines.push(line);
  }
  flush();
  return out;
}

const normVersion = (v: string): string => v.trim().replace(/^v/i, '');
/** 接口给的元数据进提示前先限长(Codex 评审:没限长的版本号 / 标题能把「没找到」这类短回复撑过阈值)。 */
const cap = (v: string, n: number): string => (v.length > n ? `${v.slice(0, n)}…` : v);
const LANG_NAME: Record<ReleaseLang, string> = { zh: 'Chinese', en: 'English' };

/** 「2.14.3 (2026-11-27; Desktop and Android)」:版本 + 日期 + 适用端(适用端按请求的语言,缺就用另一种)。 */
function label(r: Release, lang: ReleaseLang): string {
  const scope = r.scope[lang] || r.scope[lang === 'zh' ? 'en' : 'zh'];
  const meta = [cap(r.date, 24), cap(scope, 60)].filter(Boolean).join('; ');
  return `${cap(r.version, 40)}${meta ? ` (${meta})` : ''}`;
}

/** 取某语言的正文;那种语言缺时退回另一种并注明。 */
function pick(r: Release, lang: ReleaseLang): { lang: ReleaseLang; md: string; fallback: boolean } {
  if (r.markdown[lang].trim()) return { lang, md: r.markdown[lang], fallback: false };
  const other: ReleaseLang = lang === 'zh' ? 'en' : 'zh';
  return { lang: other, md: r.markdown[other], fallback: true };
}

const joinBlocks = (parts: string[]): string => parts.filter(Boolean).join('\n\n');

/**
 * 把若干块拼到 budget(token,按 estimateTokensRough 量)以内:只在块边界截;连第一块都放不下时把它截到字符边界。
 * 截了就在末尾写明还剩几块、怎么再取。返回值的 estimateTokensRough 一定 ≤ budget(budget 太小时连提示一起硬截)。
 */
export function fitBlocks(head: string, blocks: string[], budget: number, moreHint: (left: number) => string, tail = ''): string {
  const all = joinBlocks([head, ...blocks, tail]);
  if (estimateTokensRough(all) <= budget) return all;
  for (let n = blocks.length - 1; n >= 1; n--) {
    const text = joinBlocks([head, ...blocks.slice(0, n), moreHint(blocks.length - n), tail]);
    if (estimateTokensRough(text) <= budget) return text;
  }
  // 一块都放不下:第一块按字符截(二分),仍留「还剩」提示
  const hint = moreHint(Math.max(0, blocks.length - 1));
  const first = blocks[0] ?? '';
  const cutAt = (n: number): string => joinBlocks([head, n > 0 ? `${first.slice(0, n)}\n…[the rest of this section is cut]` : '', hint, tail]);
  let lo = 0, hi = first.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokensRough(cutAt(mid)) <= budget) lo = mid; else hi = mid - 1;
  }
  return clampTokens(cutAt(lo), budget);
}

/** 最后一道:超了就按 token 从头硬截(非 ASCII 每字 1 token、ASCII 4 字 1 token,逐字累加)。每种返回都过它。 */
export function clampTokens(text: string, budget: number): string {
  if (estimateTokensRough(text) <= budget) return text;
  let i = 0, ascii = 0;
  for (; i < text.length; i++) {
    const isAscii = text.charCodeAt(i) < 128;
    const next = Math.ceil((ascii + (isAscii ? 1 : 0)) / 4) + (i + 1 - ascii - (isAscii ? 1 : 0));
    if (next > budget) break;
    if (isAscii) ascii++;
  }
  return text.slice(0, i);
}

const TAIL = "A feature applies from the version it is listed under. The clients in parentheses are the whole release's scope, not proof that every item applies to every client: when an item names a platform, go by that. Quote menu paths and labels exactly as written above; never add one that is not there, and if the text confirms a feature but gives no path, say that.";

/** 不带参数:最近若干版的索引,每版一行(版本、日期、适用端、各小节标题),放不下就少列几版。 */
export function renderIndex(releases: Release[], lang: ReleaseLang, budget: number): string {
  const head = `# Forsion What's new (live from ${RELEASES_PAGE}, newest first)\nOne line per release: version (date; clients): section titles. Call forsion_guide again with topic "whats_new" and \`query\` (one short keyword) to search every release, or \`version\` for one release's text.`;
  const lines = releases.map((r) => {
    const titles = splitSections(pick(r, lang).md).map((s) => s.title).filter(Boolean);
    return `- ${label(r, lang)}: ${titles.length ? titles.join(' · ') : '(no sections)'}`;
  });
  const build = (k: number): string => joinBlocks([head, lines.slice(0, k).join('\n'), k < lines.length ? `…${lines.length - k} older release${lines.length - k === 1 ? '' : 's'} not listed; \`query\` searches them too.` : '']);
  let n = lines.length;
  while (n > 1 && estimateTokensRough(build(n)) > budget) n--;
  return fitBlocks(build(n), [], budget, () => '');
}

/** 查询词:按空白 / 逗号拆,去重,小写。 */
export function queryTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[\s,，、;；]+/).map((t) => t.trim()).filter(Boolean))];
}

/**
 * 本地对各版小节(标题 + 正文,中英两份都搜)做不分大小写的子串匹配,新到旧。
 * 先要所有词都在同一节;一节都没有再退成任一词命中。同一版里请求的语言有命中就只回那种语言(两份内容相同,免得重复)。
 */
export function searchSections(releases: Release[], query: string, lang: ReleaseLang): { hits: ReleaseSection[]; terms: string[]; mode: 'all' | 'any' } {
  const terms = queryTerms(query);
  if (!terms.length) return { hits: [], terms, mode: 'all' };
  const other: ReleaseLang = lang === 'zh' ? 'en' : 'zh';
  const run = (test: (hay: string) => boolean): ReleaseSection[] => {
    const hits: ReleaseSection[] = [];
    for (const release of releases) {
      const byLang = (l: ReleaseLang): ReleaseSection[] =>
        splitSections(release.markdown[l]).filter((s) => test(s.text.toLowerCase())).map((s) => ({ release, lang: l, title: s.title, text: s.text }));
      const mine = byLang(lang);
      hits.push(...(mine.length ? mine : byLang(other)));
    }
    return hits;
  };
  const all = run((h) => terms.every((t) => h.includes(t)));
  if (all.length || terms.length === 1) return { hits: all, terms, mode: 'all' };
  return { hits: run((h) => terms.some((t) => h.includes(t))), terms, mode: 'any' };
}

/** 一节里放进结果的部分:短节整节;长节只留标题行 + 命中的行(发布说明一段 / 一条就是一行),超长的行只留命中处前后。 */
const EXCERPT_OVER_TOKENS = 400;
const LINE_WINDOW = 240;
export function excerptSection(text: string, terms: string[]): string {
  if (estimateTokensRough(text) <= EXCERPT_OVER_TOKENS) return text;
  const lines = text.split('\n');
  const hit = (s: string): boolean => terms.some((t) => s.toLowerCase().includes(t));
  const out: string[] = [];
  let last = -2;
  lines.forEach((line, i) => {
    const isTitle = i === 0 && /^##[ \t]/.test(line);
    if (!isTitle && !hit(line)) return;
    if (!isTitle && last >= 0 && i > last + 1) out.push('…');
    if (!isTitle && line.length > LINE_WINDOW * 2) {
      const lower = line.toLowerCase();
      const at = Math.min(...terms.map((t) => lower.indexOf(t)).filter((x) => x >= 0));
      const from = Math.max(0, at - LINE_WINDOW), to = Math.min(line.length, at + LINE_WINDOW);
      out.push(`${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`);
    } else out.push(line);
    last = i;
  });
  if (!out.length || (out.length === 1 && /^##[ \t]/.test(out[0]))) return text; // 词只在标题里:整节
  return `${out.join('\n')}\n(excerpt: only the matching lines of this section)`;
}

function renderHits(head: string, hits: ReleaseSection[], terms: string[], lang: ReleaseLang, budget: number, more: string): string {
  const blocks = hits.map((h) => `### ${label(h.release, lang)}${h.lang !== lang ? ` [${LANG_NAME[h.lang]} text]` : ''}\n${excerptSection(h.text, terms)}`);
  return fitBlocks(head, blocks, budget, (left) => `…${left} more matching section${left === 1 ? '' : 's'} not shown. ${more}`, TAIL);
}

/** 带 query(可同时带 version = 只在那一版里搜)。 */
export function renderQuery(releases: Release[], query: string, lang: ReleaseLang, budget: number, version?: string): string {
  const scoped = version ? releases.filter((r) => normVersion(r.version) === normVersion(version)) : releases;
  if (version && !scoped.length) return noSuchVersion(releases, version);
  const { hits, terms, mode } = searchSections(scoped, query, lang);
  const q = JSON.stringify(cap(query, 80));
  const where = version ? `release ${cap(scoped[0].version, 40)}` : `${releases.length} releases (${cap(releases[releases.length - 1].version, 40)} to ${cap(releases[0].version, 40)})`;
  if (!hits.length) {
    return `# Forsion What's new: nothing found for ${q}\nWhat's new was fetched and ${where} searched in Chinese and English: no section mentions ${q}. Try one shorter keyword or the same word in the other language${version ? ', or drop `version`' : ''} before you conclude. If it is still not found, say What's new does not mention it; do not guess.`;
  }
  const head = `# Forsion What's new: ${hits.length} section${hits.length === 1 ? '' : 's'} matching ${q} in ${where}${mode === 'any' ? ' (no section has every word; these have at least one)' : ''}, newest first`;
  return renderHits(head, hits, terms, lang, budget, 'Call again with a narrower `query`, or with `version` plus this `query`, to get them.');
}

function noSuchVersion(releases: Release[], version: string): string {
  const near = releases.slice(0, 8).map((x) => cap(x.version, 40)).join(', ');
  const v = JSON.stringify(cap(version, 40));
  return `# Forsion What's new: no release ${v}\nWhat's new was fetched, but it lists no version ${v}. Recent versions: ${near}. Use \`query\` with one short keyword to search every release instead of guessing a version.`;
}

/** 带 version:那一版该语言的正文,放不下就列出没放下的小节标题。 */
export function renderVersion(releases: Release[], version: string, lang: ReleaseLang, budget: number): string {
  const r = releases.find((x) => normVersion(x.version) === normVersion(version));
  if (!r) return noSuchVersion(releases, version);
  const p = pick(r, lang);
  const secs = splitSections(p.md);
  const head = `# Forsion What's new ${label(r, lang)}${p.fallback ? ` (this release has no ${LANG_NAME[lang]} text; showing ${LANG_NAME[p.lang]})` : ''}`;
  const titles = secs.map((s) => s.title);
  return fitBlocks(head, secs.map((s) => s.text), budget, (left) => {
    const rest = titles.slice(titles.length - left).filter(Boolean);
    const shown = rest.slice(0, 10).map((t) => cap(t, 40));
    return `…${left} more section${left === 1 ? '' : 's'} of this release not shown${shown.length ? `: ${shown.join(' · ')}${rest.length > shown.length ? ' …' : ''}` : ''}. Call again with this \`version\` plus a \`query\` (one short keyword) to get the part you need.`;
  }, TAIL);
}

export function unreachable(why: string): string {
  return `# Forsion What's new: couldn't reach What's new\nCould not load ${RELEASES_API} (${why}). This says nothing about whether the feature exists: do not guess, and do not say there is no such update. Tell the user you could not reach Forsion's What's new right now and give the link: ${RELEASES_PAGE}`;
}

export const SANDBOX_NO_FETCH = `# Forsion What's new: not available in this conversation\nThis conversation runs in the host sandbox, which does not read online content, so What's new was not checked. Do not guess menu paths: tell the user you could not look it up here and give the link: ${RELEASES_PAGE}`;

// ── 取数(可替换)与进程内缓存 ──

export type FetchReleases = (signal?: AbortSignal) => Promise<Release[]>;

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 4 * 1024 * 1024; // 现在约 530 KB
export const CACHE_TTL_MS = 30 * 60_000;
const UA = 'Mozilla/5.0 (compatible; TanguAgent)';

/** 失败原因(给模型看的英文短语,带系统错误码便于台架判断断网;不含地址以外的任何东西)。 */
function reason(e: unknown, fallback: string, timedOut: boolean): string {
  if (timedOut) return 'timed out';
  const code = (e as { code?: unknown })?.code;
  return typeof code === 'string' && /^[A-Z_]{3,32}$/.test(code) ? `${fallback}, ${code}` : fallback;
}

/** 抛出的 Error.message 是给模型看的简短原因。只发 GET RELEASES_API:不带 Cookie / 账号头,跨源跳转不跟(fetchPublic 缺省同源)。 */
export const defaultFetchReleases: FetchReleases = async (outer) => {
  const deadline = httpDeadline(outer, TIMEOUT_MS);
  try {
    let page;
    try {
      // 只取这一个地址:不跟跳转(同源跳转也不跟,跨源的连目标都不解析 —— Codex 评审);3xx 当非 2xx
      page = await fetchPublic(RELEASES_API, { signal: deadline.signal, maxRedirects: 0, headers: { 'User-Agent': UA, Accept: 'application/json' } });
    } catch (e) {
      throw new Error(reason(e, 'could not connect', deadline.timedOut()));
    }
    if (page.status < 200 || page.status >= 300) { page.destroy(); throw new Error(`HTTP ${page.status}`); }
    let body: { buf: Buffer; truncated: boolean };
    try {
      body = await readBodyCapped(page, MAX_BYTES, deadline.signal);
    } catch (e) {
      throw new Error(reason(e, 'connection dropped', deadline.timedOut()));
    }
    if (body.truncated) throw new Error('response too large');
    let json: unknown;
    try { json = JSON.parse(body.buf.toString('utf8')); } catch { throw new Error('response was not valid JSON'); }
    const releases = parseReleases(json);
    if (!releases) throw new Error('unexpected response format');
    return releases;
  } finally {
    deadline.dispose();
  }
};

/** 单测替换 fetch / now;生产不动它。 */
export const releasesSource: { fetch: FetchReleases; now: () => number } = { fetch: defaultFetchReleases, now: () => Date.now() };

let cache: { at: number; releases: Release[] } | null = null;
let inflight: Promise<Release[]> | null = null;
let generation = 0; // 清缓存后,旧的那次请求回来也不许写回(Codex 评审)

export function clearReleasesCache(): void { cache = null; inflight = null; generation++; }

/**
 * 有新鲜缓存就用;否则取一次(并发调用共用一个请求)。失败抛错、不缓存。
 * 共用请求不挂调用方的 signal(一个 run 取消不该连累别的 run),各调用方自己在 signal 上退出等待。
 */
export async function loadReleases(signal?: AbortSignal): Promise<Release[]> {
  if (signal?.aborted) throw new Error('cancelled');
  if (cache && releasesSource.now() - cache.at < CACHE_TTL_MS) return cache.releases;
  if (!inflight) {
    const gen = generation;
    const p = releasesSource.fetch().then((releases) => { if (gen === generation) cache = { at: releasesSource.now(), releases }; return releases; });
    inflight = p;
    p.then(() => { if (inflight === p) inflight = null; }, () => { if (inflight === p) inflight = null; });
  }
  if (!signal) return inflight;
  if (signal.aborted) throw new Error('cancelled');
  return new Promise<Release[]>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    inflight!.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export interface WhatsNewArgs { version?: string; query?: string; lang?: ReleaseLang }

/**
 * whats_new 的整段返回(一定在 budget 以内)。sandboxed = 宿主沙箱:一次都不取数。
 * clientNote:非桌面客户端时提醒模型更新动态多半讲的是桌面版(「This client」那一节 whats_new 不带,这句替它)。
 */
export async function whatsNew(args: WhatsNewArgs, opts: { sandboxed: boolean; budget: number; signal?: AbortSignal; clientNote?: string }): Promise<string> {
  const note = opts.clientNote ? `\n\n${opts.clientNote}` : '';
  const room = Math.max(0, opts.budget - estimateTokensRough(note));
  const done = (text: string): string => clampTokens(text, room) + note;
  if (opts.sandboxed) return done(SANDBOX_NO_FETCH);
  const lang: ReleaseLang = args.lang === 'en' ? 'en' : 'zh';
  let releases: Release[];
  try {
    releases = await loadReleases(opts.signal);
  } catch (e) {
    return done(unreachable(e instanceof Error && e.message ? e.message : 'unknown error'));
  }
  const version = args.version?.trim();
  const query = args.query?.trim();
  if (query && queryTerms(query).length) return done(renderQuery(releases, query, lang, room, version || undefined));
  if (version) return done(renderVersion(releases, version, lang, room));
  return done(renderIndex(releases, lang, room));
}
