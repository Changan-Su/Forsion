/**
 * 搜图(插件 ctx.tangu.searchImages 的引擎侧,services/imageSearch.ts)。
 *
 *   POST /agent/image-search { query, count? } → { images: [{ name, mime, base64, title, pageUrl, site?, alt? }] }
 *
 * 图取回来核过再给:插件拿到的是字节,不是会过期的外链。没有能搜图的源 → 503 image_search_unavailable。
 */
import { Router } from 'express';
import { authMiddleware, type AuthRequest } from '../core/http.js';
import { normalizeClientTag } from './runs.js';
import { fetchImages, imageCount, imageSearchReady } from '../services/imageSearch.js';

const router = Router();
const MAX_IN_FLIGHT = 2;
const inFlight = new Map<string, number>();

router.post('/agent/image-search', authMiddleware, async (req: AuthRequest, res) => {
  const userId = req.user!.userId;
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!query) return res.status(400).json({ detail: 'query is required' });
  const n = inFlight.get(userId) || 0;
  if (n >= MAX_IN_FLIGHT) return res.status(429).json({ detail: 'Too many image searches in flight' });
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  inFlight.set(userId, n + 1);
  try {
    if (!(await imageSearchReady())) return res.status(503).json({ detail: 'image_search_unavailable' });
    const images = await fetchImages(query, imageCount(req.body?.count), {
      userId, appId: 'tangu', client: normalizeClientTag(req.body?.client), signal: ac.signal,
    });
    res.json({ images });
  } catch (e: any) {
    if (!ac.signal.aborted) res.status(502).json({ detail: String(e?.message || 'image search failed').slice(0, 300) });
  } finally {
    const left = (inFlight.get(userId) || 1) - 1;
    if (left > 0) inFlight.set(userId, left); else inFlight.delete(userId);
  }
});

export default router;
