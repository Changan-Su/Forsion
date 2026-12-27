/** 插件 ctx.tangu.searchImages 的渲染层客户端:引擎 `POST /agent/image-search`(tangu-agent services/imageSearch.ts)。 */
import { engineFetch, homeTarget } from './engine/targets'
import { currentClientId } from './agentRunService'
import type { TanguFoundImage } from '../amadeus/plugins/tanguSeam'

/** 没有能搜图的源(没配 DeepSeek 搜索、云端没开)、或引擎太老:一律这个机器码。 */
export const IMAGE_SEARCH_UNAVAILABLE = 'image_search_unavailable'

export async function searchImages(req: { query: string; count?: number }, opts: { signal?: AbortSignal } = {}): Promise<TanguFoundImage[]> {
  const r = await engineFetch(homeTarget(), '/agent/image-search', {
    method: 'POST',
    signal: opts.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: req.query, ...(req.count != null ? { count: req.count } : {}), client: currentClientId() }),
  })
  if (r.status === 404 || r.status === 503) throw new Error(IMAGE_SEARCH_UNAVAILABLE)
  const body = await r.json().catch(() => null)
  if (!r.ok) throw Object.assign(new Error(String(body?.detail || `HTTP ${r.status}`)), { status: r.status })
  return (Array.isArray(body?.images) ? body.images : []).map((x: any): TanguFoundImage => ({
    name: String(x.name), mime: String(x.mime), dataUrl: `data:${x.mime};base64,${x.base64}`, title: String(x.title), pageUrl: String(x.pageUrl),
    ...(x.site ? { site: String(x.site) } : {}), ...(x.alt ? { alt: String(x.alt) } : {}),
  }))
}
