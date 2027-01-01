/** 封面联网搜图:先 Unsplash(Forsion 云端代理,key 在服务端),用不了或没搜到再走各端桥上的 Openverse(免 key)。 */
import { amadeus } from '@amadeus/api'

export interface CoverHit {
  thumb: string
  full: string
  author?: string
  authorUrl?: string
  /** 只有 Unsplash 的图有:选用时要回报。 */
  downloadLocation?: string
}
export interface CoverResults { source: 'unsplash' | 'openverse'; hits: CoverHit[] }

/** 云端明说没配 key(503 + cover_search_not_configured)或没有这个接口(404):这段时间内直接走 Openverse,不让每次搜索都白等一趟。 */
const RETRY_CLOUD_MS = 10 * 60_000
let cloudOffUntil = 0
const TIMEOUT_MS = 12_000

/** 各端桥的请求不一定自带超时,这里兜住,免得界面一直停在「正在搜索」。 */
function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

type Reply = { status: number; json?: any }

function cloud(req: { path: string; method?: string; body?: unknown }): Promise<Reply> | null {
  const host = window.tangu
  if (host?.coverSearch) return host.coverSearch(req)
  return host?.cloudFetch ? host.cloudFetch({ ...req, timeoutMs: 10_000 }) : null
}

async function searchUnsplash(query: string): Promise<CoverHit[]> {
  if (Date.now() < cloudOffUntil) return []
  try {
    const pending = cloud({ path: `/amadeus/cover-search?q=${encodeURIComponent(query)}` })
    const r = pending && await withTimeout(pending)
    if (r?.status === 404 || (r?.status === 503 && r.json?.detail === 'cover_search_not_configured')) cloudOffUntil = Date.now() + RETRY_CLOUD_MS
    return r?.status === 200 && Array.isArray(r.json?.photos) ? r.json.photos : []
  } catch { return [] }
}

/** Unsplash 没有结果、Openverse 又用不了时抛;Openverse 搜到 0 张是正常结果。 */
export async function searchCovers(raw: string): Promise<CoverResults> {
  const query = raw.trim().slice(0, 100).replace(/[\uD800-\uDBFF]$/, '') // 不把 emoji 截成半个,半个编不进 URL
  const hits = await searchUnsplash(query)
  if (hits.length) return { source: 'unsplash', hits }
  if (!amadeus.searchImages) throw new Error('cover_search_unavailable')
  const open = await withTimeout(amadeus.searchImages(query))
  // 原图只有 http 的,页面的 CSP 不让加载,改用 https 缩略图
  return { source: 'openverse', hits: open.map((h) => /^https:/i.test(h.full) ? h : { ...h, full: h.thumb }) }
}

/** Unsplash 要求选用图片时回报一次;失败不影响换封面。 */
export function reportCoverUsed(hit: CoverHit): void {
  if (!hit.downloadLocation) return
  void cloud({ path: '/amadeus/cover-search/used', method: 'POST', body: { downloadLocation: hit.downloadLocation } })?.catch(() => {})
}

/** 存进 frontmatter 的封面地址:Unsplash 的图把摄影师放进 # 后面(不会发给图床),换设备打开也能署名。 */
export function coverValue(hit: CoverHit): string {
  return hit.downloadLocation && hit.author && hit.authorUrl
    ? `${hit.full}#${new URLSearchParams({ photographer: hit.author, profile: hit.authorUrl })}` : hit.full
}

/** 取回 coverValue 写进去的署名;frontmatter 可以手改,链接只认 unsplash.com。 */
export function coverCredit(cover: string): { author: string; authorUrl: string } | null {
  try {
    const url = new URL(cover)
    if (url.hostname !== 'images.unsplash.com') return null
    const p = new URLSearchParams(url.hash.slice(1))
    const author = p.get('photographer')
    const profile = new URL(p.get('profile') ?? '')
    return author && profile.protocol === 'https:' && profile.hostname === 'unsplash.com' ? { author, authorUrl: profile.href } : null
  } catch { return null }
}
