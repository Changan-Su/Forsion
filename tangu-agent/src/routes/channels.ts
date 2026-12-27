/**
 * 多通道路由:设置读写 / 连接与断开 / 会话新建。微信扫码仍走 routes/wechat.ts(QR 流程特有)。
 * host-only:云端 profile 调用返回 500(与 WeChat Remote 历史行为一致,门禁在服务层)。
 */
import { Router, type RequestHandler } from 'express';
import { isMultiAccount } from '../core/accountScope.js';
import { parseRemoteOrigin } from '../services/remoteOrigin.js';
import { readAgentMessagesConfig, readNoticeConfig, saveAgentMessagesSettings, saveNoticeSettings } from '../channels/config.js';
import { authMiddleware, AuthRequest } from '../core/http.js';
import { channelHub } from '../channels/hub.js';
import type { ChannelKind, ChannelSettings } from '../channels/types.js';
import { answerPresence } from '../services/presenceQuery.js';

const router = Router();

function kindOf(v: any): ChannelKind {
  if (typeof v !== 'string' || !channelHub.has(v)) throw new Error(`unknown channel: ${v}`);
  return v as ChannelKind;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined);

/** 从请求 body 提取允许的设置键(白名单;secrets 传空串 = 清除)。 */
function settingsPatch(body: any): Partial<ChannelSettings> {
  const patch: Partial<ChannelSettings> = {};
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (typeof body.sessions === 'boolean') patch.sessions = body.sessions;
  for (const k of ['agentSlug', 'modelId', 'imageModelId', 'ttsModelId', 'ttsVoice', 'botToken', 'appId', 'appSecret'] as const) {
    const v = str(body[k]);
    if (v !== undefined) (patch as any)[k] = v;
  }
  const am = body.approvalMode;
  if (am === 'readonly' || am === 'auto-edit' || am === 'full-auto') patch.approvalMode = am;
  // 通道回复语言:'zh' / 'en' 手选;'' 或 'auto' = 清掉手选,回到自动判定(见 channels/messages.ts)。
  const loc = body.locale;
  if (loc === 'zh' || loc === 'en') patch.locale = loc;
  else if (loc === '' || loc === 'auto') (patch as any).locale = '';
  if (body.inboxForward && typeof body.inboxForward === 'object') {
    const senders = body.inboxForward.senders;
    patch.inboxForward = {
      enabled: body.inboxForward.enabled === true,
      senders: senders === 'all' || !Array.isArray(senders) ? 'all' : senders.map((s: any) => String(s)).filter(Boolean),
    };
  }
  return patch;
}

router.get('/agent/channels', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const available = channelHub.available();
    // Search needs to know which controls exist before the channel page is mounted.
    let ownerNoticeEnabled: boolean | undefined;
    let agentMessagesEnabled: boolean | undefined;
    if (available && !isMultiAccount() && !parseRemoteOrigin(req.headers)) {
      try { ownerNoticeEnabled = readNoticeConfig().settings.enabled; } catch { /* unavailable */ }
      try { agentMessagesEnabled = readAgentMessagesConfig().enabled; } catch { /* unavailable */ }
    }
    res.json({ available, channels: await channelHub.statusAll(req.user!.userId), ownerNoticeEnabled, agentMessagesEnabled });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channels status failed' });
  }
});

const localChannel: RequestHandler = (req, res, next) => {
  if (isMultiAccount() || !channelHub.available()) { res.sendStatus(404); return; }
  if (parseRemoteOrigin(req.headers) || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) { res.status(403).json({ code: 'LOCAL_ONLY' }); return; }
  next();
};

router.post('/agent/channels/presence', authMiddleware, localChannel, (req, res) => {
  res.json({ ok: answerPresence(req.body?.id, req.body?.away) });
});

router.get('/agent/channels/owner-notice', authMiddleware, localChannel, async (req: AuthRequest, res) => {
  try { res.json(await channelHub.ownerNoticeStatus(req.user!.userId)); }
  catch { res.sendStatus(503); }
});

router.put('/agent/channels/owner-notice', authMiddleware, localChannel, async (req: AuthRequest, res) => {
  const patch = req.body;
  if (!patch || !Object.keys(patch).length || Object.keys(patch).some(k => k !== 'enabled' && k !== 'channel')
    || (patch.enabled !== undefined && typeof patch.enabled !== 'boolean')
    || (patch.channel !== undefined && patch.channel !== 'auto' &&
        (typeof patch.channel !== 'string' || !channelHub.has(patch.channel) || channelHub.service(patch.channel).multiPeer))) {
    res.sendStatus(400);
    return;
  }
  try {
    saveNoticeSettings(patch);
    res.json(await channelHub.ownerNoticeStatus(req.user!.userId));
  } catch { res.sendStatus(503); }
});

router.get('/agent/channels/agent-messages', authMiddleware, localChannel, (_req, res) => {
  try { res.json(channelHub.agentMessageSettings()); }
  catch { res.sendStatus(503); }
});

router.put('/agent/channels/agent-messages', authMiddleware, localChannel, (req, res) => {
  const { enabled, channels, ...rest } = req.body ?? {};
  if (Object.keys(rest).length || (enabled !== undefined && typeof enabled !== 'boolean')
    || (channels !== undefined && (!channels || typeof channels !== 'object' || Array.isArray(channels)
      || Object.entries(channels).some(([kind, on]) => !channelHub.kinds().includes(kind) || typeof on !== 'boolean')))) return res.sendStatus(400);
  try {
    saveAgentMessagesSettings({ enabled, channels });
    res.json(channelHub.agentMessageSettings());
  } catch { res.sendStatus(503); }
});

router.post('/agent/channels/owner-notice', authMiddleware, localChannel, async (req: AuthRequest, res) => {
  const { count, deviceName, locale, hasPhone = false } = req.body ?? {};
  if (!Number.isSafeInteger(count) || count < 1 || typeof deviceName !== 'string' || typeof hasPhone !== 'boolean'
    || (locale !== 'zh' && locale !== 'en') || Object.keys(req.body).some(k => !['count', 'deviceName', 'locale', 'hasPhone'].includes(k))) {
    res.sendStatus(400);
    return;
  }
  try { res.json({ ok: await channelHub.noticeOwner(req.user!.userId, { count, deviceName, locale, hasPhone }) }); }
  catch { res.sendStatus(503); }
});

router.put('/agent/channels/:kind/config', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    const settings = await channelHub.applySettings(kind, settingsPatch(req.body || {}));
    const { botToken, appSecret, appId, ...safe } = settings;
    res.json({ ok: true, settings: { ...safe, ...(channelHub.isSecretField(kind, 'appId') ? {} : { appId }), botTokenSet: !!botToken, appSecretSet: !!appSecret } });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channel config failed' });
  }
});

/**
 * 连接通道(telegram/qq/插件通道:校验凭据 → 启动 → **新建全新会话**并绑定;连接即新会话)。
 * 微信走 /agent/wechat/login/*(扫码)。
 */
router.post('/agent/channels/:kind/connect', authMiddleware, localChannel, async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    channelHub.ensureAvailable();
    if (kind === 'wechat') return res.status(400).json({ detail: 'WeChat connects by QR code: use /agent/wechat/login/start' });
    const svc = channelHub.service(kind);
    let accountId = '';
    let label = '';
    const plugin = channelHub.pluginChannel(kind);
    if (plugin) {
      ({ accountId, label } = await plugin.driver.verify());
      if (!accountId) throw new Error(`${kind}: verify() returned no accountId`);
      if (channelHub.pluginChannel(kind) !== plugin) throw new Error(`${kind}: the plugin was disabled while connecting`); // 校验期间插件被停用:别再写绑定 / 设置
    } else if (kind === 'telegram') {
      const me = await channelHub.telegramDriver.verify();
      accountId = `tg:${me.id}`;
      label = me.username ? `@${me.username}` : String(me.id);
    } else {
      const me = await channelHub.qqDriver.verify();
      accountId = channelHub.qqDriver.status()[0]?.accountId || 'qq:bot';
      label = me.username;
    }
    // QQ 的连接握手在后台完成，首次配对码跟随刚创建的绑定返回。
    const { sessionId } = await svc.bindAccount({ userId: req.user!.userId, accountId, label });
    await channelHub.applySettings(kind, { enabled: true });
    await channelHub.resumeStopped(kind);
    const pairing = svc.pairingSupported
      ? await svc.issuePairing(req.user!.userId, { sessionId, inbox: req.body?.showsPairingCode !== true })
        .catch(() => null)
      : undefined;
    if (pairing === null) return res.sendStatus(503);
    res.json({ ok: true, accountId, label, sessionId, ...(pairing && { pairing }) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channel connect failed' });
  }
});

router.post('/agent/channels/:kind/pairing', authMiddleware, localChannel, async (req: AuthRequest, res) => {
  try {
    const svc = channelHub.service(kindOf(req.params.kind));
    if (!svc.pairingSupported || !svc.settings().enabled) return res.sendStatus(409);
    const pairing = await svc.issuePairing(req.user!.userId);
    if (!pairing) return res.sendStatus(409);
    res.json(pairing);
  } catch { res.sendStatus(503); }
});

router.post('/agent/channels/:kind/disconnect', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    const svc = channelHub.service(kind);
    const accountId = str(req.body?.account_id);
    await svc.disconnect(req.user!.userId, accountId || undefined);
    if (kind === 'wechat' && accountId) await channelHub.wechatDriver.removeAccount(accountId);
    else channelHub.stopChannel(kind);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channel disconnect failed' });
  }
});

/** 把某会话切为该通道「正在连接」的会话(校验须在通道工作区下)。 */
router.post('/agent/channels/:kind/connect-session', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    const sessionId = str(req.body?.session_id);
    if (!sessionId) return res.status(400).json({ detail: 'session_id is required' });
    res.json(await channelHub.service(kind).setConnectedSession(req.user!.userId, sessionId));
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channel connect-session failed' });
  }
});

/** 在通道工作区新建会话(可选立即切为正在连接;desktop / bot 均可用)。 */
router.post('/agent/channels/:kind/sessions/new', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const kind = kindOf(req.params.kind);
    channelHub.ensureAvailable();
    const svc = channelHub.service(kind);
    const id = await svc.createChannelSession(req.user!.userId, str(req.body?.model_id), str(req.body?.title));
    // multiPeer 的会话各归各的 peer:这里只新建一条普通会话,不去挪绑定。
    if (req.body?.connect !== false && !svc.multiPeer) await svc.setConnectedSession(req.user!.userId, id);
    res.json({ sessionId: id });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'channel session create failed' });
  }
});

export default router;
