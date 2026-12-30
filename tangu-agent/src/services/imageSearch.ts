/**
 * 按文字搜图:brain.search.searchImages 给出候选(标题、来源网页、图片地址),这里把图取回来核过再交出去。
 * 两个调用方:image_search 工具(聊天里摆图)、POST /agent/image-search(插件 ctx.tangu.searchImages)。
 *
 * - 图片地址分两种:DeepSeek 的临时外链 7 天后失效(410),原站地址长期有效但不一定打得开。
 *   要留下来的图一律取回字节(fetchImages);只要地址的(智能界面)用取得到的原站 https 地址(lastingUrls)。
 * - 地址来自搜索结果,等于网页写的:走 fetchPublic(拒内网、钉住解析到的 IP),按真实字节认格式,不信 content-type。
 */
import { createHash } from 'node:crypto';
import { deps } from '../seams/runtime.js';
import type { ImageSearchHit, WebSearchContext } from '../seams/cloudBrain.js';
import { fetchPublic, httpDeadline, readBodyCapped } from '../core/util/publicHttp.js';
import { imageMimeFromBytes } from './imageFormat.js';

export const MAX_IMAGE_COUNT = 8;
export const DEFAULT_IMAGE_COUNT = 4;
/** 图随消息存成 dataUrl:单张太大的换缩略图,一次搜索的总量也封顶。 */
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 6 * 1024 * 1024;
/** 只给地址时不存字节,原图可以大得多。 */
const MAX_LINKED_BYTES = 12 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 12_000;
const GATE_TIMEOUT_MS = 1_500;
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

export interface FoundImage { name: string; mime: string; base64: string; title: string; pageUrl: string; site?: string; alt?: string }
export interface LinkedImage { url: string; title: string; pageUrl: string; site?: string; alt?: string }

/** 这一 run 给不给搜图工具。查不到 / 太慢都当没有:宁可少一个工具,不让首帧等网络。 */
export async function imageSearchReady(): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const search = deps().brain.search;
    if (!search?.searchImages || !search.canSearchImages) return false;
    return await Promise.race([
      search.canSearchImages().then((v) => v === true),
      new Promise<boolean>((resolve) => { timer = setTimeout(resolve, GATE_TIMEOUT_MS, false); timer.unref?.(); }),
    ]);
  } catch { return false; } finally { clearTimeout(timer); }
}

export function imageCount(v: unknown): number {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_IMAGE_COUNT) : DEFAULT_IMAGE_COUNT;
}

/** 候选多要一些:有的图取不回来,用后面的补。 */
async function candidates(query: string, count: number, context?: WebSearchContext): Promise<ImageSearchHit[]> {
  const search = deps().brain.search;
  if (!search?.searchImages) throw new Error('image_search_unavailable');
  const r = await search.searchImages(query, Math.min(20, count * 2 + 2), context);
  return Array.isArray(r?.images) ? r.images : [];
}

async function download(url: string, maxBytes: number, signal?: AbortSignal): Promise<{ mime: string; buf: Buffer } | null> {
  const deadline = httpDeadline(signal, FETCH_TIMEOUT_MS);
  try {
    const page = await fetchPublic(url, {
      signal: deadline.signal, crossOrigin: 'public-read',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; TanguAgent/1.0)', accept: 'image/avif;q=0,image/webp,image/png,image/jpeg,image/gif' },
    });
    if (page.status !== 200 || Number(page.headers['content-length']) > maxBytes) { page.destroy(); return null; }
    const { buf, truncated } = await readBodyCapped(page, maxBytes, deadline.signal);
    const mime = truncated ? null : imageMimeFromBytes(buf);
    return mime && EXT[mime] ? { mime, buf } : null;
  } catch { return null; } finally { deadline.dispose(); }
}

/** 按名次挑出前 count 个成功的;一次只跑还缺的那几个,够了就不再取。 */
async function firstGood<T>(hits: ImageSearchHit[], count: number, load: (hit: ImageSearchHit) => Promise<T | null>, signal?: AbortSignal): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < hits.length && out.length < count;) {
    signal?.throwIfAborted();
    const batch = hits.slice(i, i + count - out.length);
    i += batch.length;
    for (const r of await Promise.all(batch.map(load))) if (r) out.push(r);
  }
  signal?.throwIfAborted();
  return out;
}

function fileName(title: string, hash: string, mime: string): string {
  const base = Array.from(title.replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 40).join('').replace(/^[.\s]+|[.\s]+$/g, '') || 'image';
  return `${base}-${hash.slice(0, 6)}.${EXT[mime]}`;
}

const attribution = (hit: ImageSearchHit) => ({
  title: hit.title, pageUrl: hit.pageUrl, ...(hit.site ? { site: hit.site } : {}), ...(hit.alt ? { alt: hit.alt } : {}),
});

/** 搜图并取回字节。同一张图只留第一次出现的;seen 由调用方给就跨几次搜索一起去重(取到的会记进去)。 */
export async function fetchImages(query: string, count: number, context?: WebSearchContext, seen = new Set<string>()): Promise<FoundImage[]> {
  let total = 0;
  return firstGood(await candidates(query, count, context), count, async (hit) => {
    for (const url of [hit.imageUrl, hit.originalUrl, hit.thumbnailUrl]) {
      const got = url ? await download(url, MAX_IMAGE_BYTES, context?.signal) : null;
      if (!got) continue;
      const hash = createHash('sha256').update(got.buf).digest('hex');
      if (seen.has(hash) || total + got.buf.length > MAX_TOTAL_BYTES) return null;
      seen.add(hash);
      total += got.buf.length;
      return { name: fileName(hit.title, hash, got.mime), mime: got.mime, base64: got.buf.toString('base64'), ...attribution(hit) };
    }
    return null;
  }, context?.signal);
}

/** 搜图,只要长期有效、现在打得开的 https 原图地址。 */
export async function lastingUrls(query: string, count: number, context?: WebSearchContext): Promise<LinkedImage[]> {
  const seen = new Set<string>();
  const hits = (await candidates(query, count, context)).filter((h) => {
    if (!h.originalUrl || !/^https:\/\//i.test(h.originalUrl) || seen.has(h.originalUrl)) return false;
    seen.add(h.originalUrl);
    return true;
  });
  return firstGood(hits, count, async (hit) => (await download(hit.originalUrl!, MAX_LINKED_BYTES, context?.signal)) ? { url: hit.originalUrl!, ...attribution(hit) } : null, context?.signal);
}
