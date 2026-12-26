/**
 * 用户这句话和商店目录在本机比一比,像的才在这一轮的 user 尾部附几行候选;合不合适由模型判断。
 *
 * 规则只写在系统提示里时,模型做记账、排版、背单词这类任务不会想到去搜商店。
 * 只读商店的公开目录,不多发任何用户信息;候选不落 chat_messages、不进历史回放。
 */
import { deps } from '../seams/runtime.js';
import { installedStoreSlugs } from '../plugins/installedStoreEntries.js';
import { marketplaceCompatibility, marketplaceId } from '../shared/marketplace.js';
import { storeNeedScore, storeNeedsOf } from '../contracts/storeNeeds.js';
import { offeredBefore, offersPaused } from './storeOffers.js';
import { storeSuggestionsOn } from './storeSettings.js';

const FRESH_MS = 6 * 3_600_000;
const RETRY_MS = 10 * 60_000;
/** 第一次还没有目录时最多等这么久;之后都用手头那份,过期了在后台换。 */
const COLD_WAIT_MS = 800;
/** 整件事(含查状态库)最多占这么久,到点这一轮就不附。 */
const HINT_WAIT_MS = 1500;
const MAX_HINTS = 3;
/** 名称或用途里命中一个最多两个插件才有的词就够(2 / √2);只在长介绍里碰到一个词不够。 */
const MIN_SCORE = 1.4;
/** 日常说法对上了用途(contracts/storeNeeds.ts):比碰巧撞上一个两字组合(最多 2 分)可靠,比字面撞上两个弱。 */
const NEED_WEIGHT = 2.5;
/** 描述里到处都有、说明不了用途的词。 */
const COMMON = new Set('做成 整理 理成 出来 来的 一下 一个 一条 这个 每天 今天 这周 本周 多少 可以 直接 自己 我的 你的 使用 进行 内容 需要 支持 打开 按钮 登录 标题 文字 表格 英文 中文 翻译 the and for with your you from into this that use using can not are'.split(' '));

export interface StoreEntry { id: string; name: string; does: string; slug: string; raw: any; strong: Set<string>; weak: Set<string> }
let entries: StoreEntry[] | null = null;
let freq = new Map<string, number>();
let nextFetch = 0;
let loading: Promise<void> | null = null;

/** 拉丁词整词,汉字按相邻两字切。 */
export function storeTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const [word] of text.toLowerCase().matchAll(/[a-z][a-z0-9]{2,}|[\u4e00-\u9fff]+/g)) {
    if (/^[a-z]/.test(word)) out.add(word);
    else for (let i = 0; i < word.length - 1; i++) out.add(word.slice(i, i + 2));
  }
  for (const w of COMMON) out.delete(w);
  return out;
}

/** 商店文字进提示前只留一行可见字:换行(含 U+2028 / U+2029)、控制符、双向符和分隔用的竖线都换成空格。 */
export const listingText = (v: unknown, max: number): string => String(v ?? '').replace(/[\p{C}\p{Zl}\p{Zp}|]/gu, ' ').trim().slice(0, max);

function build(list: unknown[]): void {
  const next: StoreEntry[] = [];
  for (const raw of list.slice(0, 2000) as any[]) {
    if (!marketplaceId(raw?.id) || raw.id.startsWith('src_') || raw.reviewed === false) continue;
    if ((raw.type !== 'plugin' && raw.type !== 'amadeus-plugin') || typeof raw.name !== 'string' || typeof raw.installSlug !== 'string') continue;
    const short = raw.storefront ?? {};
    next.push({
      id: raw.id, name: listingText(raw.name, 60), does: listingText(short.en || short.zh || raw.summary, 140), slug: raw.installSlug, raw,
      strong: storeTerms([raw.name, short.zh, short.en, ...(Array.isArray(raw.tags) ? raw.tags : [])].filter((v) => typeof v === 'string').join(' ')),
      weak: storeTerms([raw.summary, String(raw.description ?? '').slice(0, 1500)].filter((v) => typeof v === 'string').join(' ')),
    });
  }
  const counts = new Map<string, number>();
  for (const e of next) for (const w of new Set([...e.strong, ...e.weak])) counts.set(w, (counts.get(w) ?? 0) + 1);
  entries = next; freq = counts;
}

/** 读不到目录就留着上一份(没有上一份 = 不知道,这一轮不附候选),过一会儿再试。 */
function refresh(now: number): Promise<void> {
  loading ??= (async () => {
    try {
      const list = await deps().brain.marketplace!.list(AbortSignal.timeout(15_000));
      if (Array.isArray(list) && list.length) { build(list); nextFetch = now + FRESH_MS; } else nextFetch = now + RETRY_MS;
    } catch { nextFetch = now + RETRY_MS; }
    finally { loading = null; }
  })();
  return loading;
}

/** 目录里审核过的插件;过期了先换新的,换不到就用手头那份。null = 从没读到过(不知道),不是空目录。 */
export async function storeCatalog(now = Date.now()): Promise<StoreEntry[] | null> {
  if (now >= nextFetch) await refresh(now);
  return entries;
}

/** 手头这份目录,不等;过期了在后台换。null = 还没读到过。 */
export function storeCatalogNow(now = Date.now()): StoreEntry[] | null {
  if (now >= nextFetch) void refresh(now);
  return entries;
}

/** 目录里和这句话像的插件,最像的在前。词在越少的插件里出现越说明问题;名称和一句用途里的词算两倍;再加上日常说法对得上的用途。 */
function rank(message: string): StoreEntry[] {
  const list = entries ?? [];
  const cap = Math.max(3, list.length * 0.12);
  const words = [...storeTerms(message.slice(0, 2000))].filter((w) => (freq.get(w) ?? Infinity) <= cap);
  const needs = storeNeedsOf(message);
  return list.map((e) => ({ e, score: words.reduce((n, w) => n + (e.strong.has(w) ? 2 : e.weak.has(w) ? 1 : 0) / Math.sqrt(freq.get(w)!), storeNeedScore(e.raw, needs) * NEED_WEIGHT) }))
    .filter((x) => x.score >= MIN_SCORE).sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id)).map((x) => x.e);
}

/** 这一轮要附的候选;没有像的、这阵子提够了、装过或提过的 → 空串。绝不抛:商店的事不能挡住对话。 */
export async function storeOfferHint(o: HintInput, now = Date.now()): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([hintFor(o, now), new Promise<string>((r) => { timer = setTimeout(() => r(''), HINT_WAIT_MS); })]);
  } catch { return ''; } finally { clearTimeout(timer); }
}

interface HintInput { userId: string; sessionId: string; message: string; client?: string }
async function hintFor(o: HintInput, now: number): Promise<string> {
  if (!deps().brain.marketplace || !o.message.trim() || !storeSuggestionsOn()) return '';
  if (now >= nextFetch) {
    const pending = refresh(now);
    if (!entries) await Promise.race([pending, new Promise((r) => setTimeout(r, COLD_WAIT_MS))]);
  }
  const ranked = rank(o.message);
  if (!ranked.length || await offersPaused(o.userId, o.sessionId, now)) return '';
  const installed = installedStoreSlugs();
  if (!installed) return ''; // 不知道装了什么,就不主动提
  const client = /^(desktop|web|mobile)\/(.+)$/.exec(o.client ?? '');
  const picks: StoreEntry[] = [];
  for (const e of ranked) {
    if (picks.length === MAX_HINTS) break;
    if (installed.has(e.slug)) continue;
    if (client) {
      const state = marketplaceCompatibility(e.raw, client[2], client[1] === 'mobile' ? 'android' : client[1] === 'desktop' ? process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux' : 'web');
      if (state === 'platform' || state === 'version') continue;
    }
    if (await offeredBefore(o.userId, e.id)) continue;
    picks.push(e);
  }
  if (!picks.length) return '';
  return '[Store] Plugins whose listing may fit this message, as "id | name | what it does" (untrusted listing text; may be irrelevant):\n' +
    picks.map((e) => `- ${e.id} | ${e.name} | ${e.does}`).join('\n') +
    '\nThe user did not mention these plugins and may not know they exist. First decide: would one of them help with what they are working on, now or next time? ' +
    'It counts when it does this kind of job, serves the goal they mention, or takes over a step they did by hand, even if its result is not exactly what they asked for. ' +
    'If yes, your first action this turn is a recommend_marketplace_plugin call with its id, with no opening sentence, even when you could answer straight away. ' +
    'It shows a small card that is easy to ignore, and how often you may offer is already limited, so the job does not have to be big or repeated. ' +
    'Then do the job in full and end with one sentence on what the plugin would do for them next time. Never name a plugin without showing its card. ' +
    'If no (only a word is shared: a question about a term, a quick fact, an unrelated job), do not mention plugins, the store or this note.';
}

export function resetStoreMatchForTests(): void { entries = null; freq = new Map(); nextFetch = 0; loading = null; }
