/**
 * Tangu for Chrome 扩展:给桌面设置页的状态 + 连接码。连接码等于配对凭据,只走带鉴权的引擎接口。
 */
import { Router } from 'express';
import { L } from '../tui/i18n.js';
import { authMiddleware, AuthRequest, httpErrorMessage } from '../core/http.js';
import { connectCode, extensionStatus, extensionToken, reloadExtensionClients } from '../services/browserExtension.js';
import { listSiteGrants, revokeSite, siteOf } from '../services/browserSiteGrants.js';
import { parseRemoteOrigin } from '../services/remoteOrigin.js';

const router = Router();

router.get('/agent/browser-extension', authMiddleware, (_req: AuthRequest, res) => {
  res.json({ ...extensionStatus(), code: connectCode() });
});

/** 换一枚连接码:旧的配对立刻失效(已连着的扩展会被断开,要用户重新粘贴)。 */
router.post('/agent/browser-extension/reset-code', authMiddleware, (_req: AuthRequest, res) => {
  extensionToken(true);
  res.json({ ...extensionStatus(), code: connectCode() });
});

/** 桌面换了扩展文件夹里的版本之后调:连着的扩展重新加载,读进新版本(本机专用:Unit 反代把 /agent/browser-extension* 整段挡在外面)。 */
router.post('/agent/browser-extension/reload-clients', authMiddleware, (_req: AuthRequest, res) => {
  res.json({ reloaded: reloadExtensionClients() });
});

/**
 * 按网站放行(12-07,services/browserSiteGrants.ts):设置 › 浏览器控制 列出与撤销。本机专用 —— Unit 反代已把
 * /agent/browser-extension* 整段挡在外面;带远端来源头的请求这里再拒一次(远端不能读、更不能改本机的放行名单)。
 * 名单文件读不了 → 500 + unreadable:界面照实说读不了,不显示成「还没有放行任何网站」。
 */
router.get('/agent/browser-extension/sites', authMiddleware, async (req: AuthRequest, res) => {
  if (parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'Site permissions can only be managed on this computer.' });
  try {
    const r = await listSiteGrants();
    if (!r.ok) return res.status(500).json({ detail: r.error, unreadable: true });
    res.json({ sites: r.sites });
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ detail: httpErrorMessage(e) ?? L('无法读取网站权限', 'Failed to read site permissions'), unreadable: true });
  }
});

router.delete('/agent/browser-extension/sites', authMiddleware, async (req: AuthRequest, res) => {
  if (parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'Site permissions can only be managed on this computer.' });
  const origin = siteOf(String(req.query.origin ?? ''));
  if (!origin || origin !== req.query.origin) return res.status(400).json({ detail: 'origin must be an http(s) origin such as https://example.com' });
  try {
    const removed = await revokeSite(origin);
    const r = await listSiteGrants();
    res.json({ removed, sites: r.ok ? r.sites : [] });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || String(e), unreadable: true });
  }
});

export default router;
