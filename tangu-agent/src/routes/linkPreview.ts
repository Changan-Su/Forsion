/**
 * Chat 链接悬停卡的富卡数据(services/linkPreview.ts)。
 *
 *   GET /agent/link-preview?url=  → { preview: LinkPreview | null }
 *
 * 服务不识别链接或取不到内容时返回 200 和空预览，渲染端显示素卡。服务意外抛错时返回 500。
 * 使用本机绑定的凭据，不向远端开放。
 */
import { Router } from 'express';
import { L } from '../tui/i18n.js';
import { authMiddleware, type AuthRequest, httpErrorMessage } from '../core/http.js';
import { linkPreview } from '../services/linkPreview.js';

const router = Router();

router.get('/agent/link-preview', authMiddleware, async (req: AuthRequest, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url : '';
  if (!url || url.length > 2048) return res.status(400).json({ detail: 'url is required' });
  try {
    res.json({ preview: await linkPreview(req.user!.userId, url) });
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ detail: httpErrorMessage(e) ?? L('无法加载链接预览', 'Link preview failed') });
  }
});

export default router;
