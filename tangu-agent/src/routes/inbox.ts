/**
 * 收件箱(Inbox Space)HTTP API。handler 自带 authMiddleware;本地特性(hostExec=false 一律 404)。
 *   GET    /agent/inbox?filter=all|unread|archived&limit=&offset=             消息列表
 *   GET    /agent/inbox/unread-count                                          未读数 + 最新消息 id
 *   PATCH  /agent/inbox/:id { read?, archived? }                              标已读/未读、归档/取消
 *   POST   /agent/inbox/read-all                                              全部已读
 *   POST   /agent/inbox/mirror { items:[{ broadcastId, read?, archived? }] }  把云端收件箱的已读 / 归档抄到本机那份(只进不退)
 *   DELETE /agent/inbox/:id                                                   软删
 *   POST   /agent/inbox/pull                                                  手动拉服务端广播
 *   POST   /agent/inbox/:id/claim { client? }                                  领取广播附件(发放 / 条件裁决全在服务端)
 *   POST   /agent/inbox { title, body? }                                      本地系统消息(桌面壳用:插件引导提醒等)
 *
 * 时间纪律:写入/比较一律 JS 生成的 UTC 'YYYY-MM-DD HH:MM:SS' 串(不用 SQL CURRENT_TIMESTAMP 比较——
 * 外部 PG 的它是服务器本地墙钟);响应统一过 ts() 归一(PG host 回 Date、SQLite 回字符串)。
 * 定时消息(deliver_at)已下线(定时提醒改走自动化 at/every+notify);读端仍保留
 * `deliver_at IS NULL OR <= now` 过滤兜历史行——存量未到期定时消息按原时刻优雅日落,不提前冒出。
 * DELETE=软删,理由见 migrate.ts。
 */
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { authMiddleware, AuthRequest } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { pullBroadcastsOnce } from '../services/inboxPull.js';
import { forwardInboxToChannels } from '../channels/forward.js';

const router = Router();

function ensureLocal(res: any): boolean {
  if (!deps().profile.capabilities.hostExec) {
    res.status(404).json({ detail: '收件箱仅在本地(桌面/TUI)可用' });
    return false;
  }
  return true;
}

const nowUtc = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');
/** 响应时间归一:UTC、无时区后缀(前端按 +'Z' 解析)。广播行的微秒原文也截到秒,展示层不需要微秒。 */
const ts = (v: any): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : String(v).slice(0, 19);

const COLS = 'id, title, body, title_en, body_en, sender_kind, sender_id, origin_broadcast_id, read_at, read_by, archived_at, attachments, expires_at, thread, created_at';

/** thread 只认服务端广播落下来的行(sender_kind='server'):本地 POST /agent/inbox 与 agent 信永远没有它;
 *  形状只认 {kind:'feedback', ticketId:<uuid>}(客户端据此挂回复框、按 ticketId 打反馈 API),别的一律当无线程。 */
function parseThread(r: any): { kind: 'feedback'; ticketId: string; event?: string } | { kind: 'market-comment'; itemId: string; commentId: string; itemName?: string } | null {
  if (r.sender_kind !== 'server' || !r.thread) return null;
  try {
    const p = JSON.parse(String(r.thread));
    if (p?.kind === 'market-comment' && /^[a-zA-Z0-9_-]{1,128}$/.test(p.itemId || '') && /^[a-zA-Z0-9_-]{1,128}$/.test(p.commentId || '')) return { kind: 'market-comment', itemId: p.itemId, commentId: p.commentId, itemName: String(p.itemName || '').slice(0, 200) };
    if (p?.kind === 'feedback' && typeof p.ticketId === 'string' && /^[0-9a-fA-F-]{36}$/.test(p.ticketId)) {
      return { kind: 'feedback', ticketId: p.ticketId, ...(typeof p.event === 'string' ? { event: p.event } : {}) };
    }
  } catch { /* 脏行按无线程 */ }
  return null;
}

function serialize(r: any) {
  // attachments 落库形态 {items:[...], claimed:bool, requires?}(inboxPull 包装);脏 JSON 按无附件。
  let attachments: { items: any[]; claimed: boolean; requires?: Record<string, unknown> } | null = null;
  if (r.attachments) {
    try {
      const p = JSON.parse(String(r.attachments));
      if (Array.isArray(p?.items) && p.items.length) {
        attachments = { items: p.items, claimed: !!p.claimed, ...(p.requires && typeof p.requires === 'object' ? { requires: p.requires } : {}) };
      }
    } catch { /* 脏行防御 */ }
  }
  return {
    id: r.id,
    title: r.title,
    body: r.body ?? '',
    title_en: r.title_en || null,
    body_en: r.body_en || null,
    sender_kind: r.sender_kind,
    sender_id: r.sender_id,
    origin_broadcast_id: r.origin_broadcast_id ?? null,
    thread: parseThread(r),
    read_at: ts(r.read_at),
    read_by: r.read_by ?? null,
    archived_at: ts(r.archived_at),
    attachments,
    expires_at: ts(r.expires_at),
    created_at: ts(r.created_at),
  };
}

/** 惰性过期归档:到期的消息在读端顺手归档(无定时器)。归档后仍可在 archived 里翻到,附件不可再领(服务端也拒)。 */
async function archiveExpired(userId: string, now: string): Promise<void> {
  await query(
    `UPDATE inbox_messages SET archived_at = ?
     WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NULL
       AND expires_at IS NOT NULL AND expires_at <= ?`,
    [now, userId, now],
  );
}

router.get('/agent/inbox', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const filter = String(req.query.filter || 'all');
    const limit = Math.floor(Math.min(Math.max(1, Number(req.query.limit) || 50), 200));
    const offset = Math.floor(Math.max(0, Number(req.query.offset) || 0));
    const now = nowUtc();
    await archiveExpired(userId, now);
    let where: string;
    let order: string;
    let params: any[];
    if (filter === 'archived') {
      where = `user_id = ? AND deleted_at IS NULL AND archived_at IS NOT NULL`;
      order = `archived_at DESC, id DESC`;
      params = [userId];
    } else {
      // all / unread(非法值按 all)。deliver_at 过滤=legacy 定时行日落,见头注释。
      where = `user_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND (deliver_at IS NULL OR deliver_at <= ?)`;
      if (filter === 'unread') where += ` AND read_at IS NULL`;
      order = `created_at DESC, id DESC`;
      params = [userId, now];
    }
    const rows = await query<any[]>(
      `SELECT ${COLS} FROM inbox_messages WHERE ${where} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    res.json({ messages: (rows || []).map(serialize) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox list failed' });
  }
});

router.get('/agent/inbox/unread-count', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const now = nowUtc();
    await archiveExpired(userId, now); // 15s 轮询顺手扫:过期件不用等用户开列表就消失于未读
    const visible = `user_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND (deliver_at IS NULL OR deliver_at <= ?)`;
    const cntRows = await query<any[]>(
      `SELECT COUNT(*) AS n FROM inbox_messages WHERE ${visible} AND read_at IS NULL`,
      [userId, now],
    );
    // latestId 含已读:read-all 之后前端仍能靠它感知新消息到达。
    const latestRows = await query<any[]>(
      `SELECT id FROM inbox_messages WHERE ${visible} ORDER BY created_at DESC, id DESC LIMIT 1`,
      [userId, now],
    );
    res.json({ count: Number(cntRows?.[0]?.n) || 0, latestId: latestRows?.[0]?.id || null });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'unread-count failed' });
  }
});

// 本地系统消息:桌面壳自用(插件引导提醒、更新提示等)。sender_kind 钉死 'system'(不可伪装 agent/server 消息);
// 立即投递、无定时;标题/正文与 inbox_send 同口径截断。仅本地形态(hostExec)可写,与其余 inbox 路由同门禁。
router.post('/agent/inbox', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const title = String(req.body?.title || '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ detail: 'title 必填' });
    const body = String(req.body?.body || '').trim().slice(0, 4000);
    const senderId = String(req.body?.sender_id || 'desktop').trim().slice(0, 64) || 'desktop';
    const id = randomUUID();
    await query(
      `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id)
       VALUES (?, ?, ?, ?, 'system', ?)`,
      [id, userId, title, body, senderId],
    );
    forwardInboxToChannels({ userId, title, body, senderKind: 'system', senderId });
    res.json({ ok: true, id });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox post failed' });
  }
});

router.patch('/agent/inbox/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const read = req.body?.read;
    const archived = req.body?.archived;
    if (typeof read !== 'boolean' && typeof archived !== 'boolean') {
      return res.status(400).json({ detail: 'read 或 archived 至少一项' });
    }
    const exist = await query<any[]>(
      `SELECT id FROM inbox_messages WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1`,
      [req.params.id, userId],
    );
    if (!exist?.length) return res.status(404).json({ detail: 'message not found' });
    const sets: string[] = [];
    const params: any[] = [];
    if (typeof read === 'boolean') {
      sets.push(`read_at = ?`, `read_by = NULL`); // 用户自己碰过这封:不再算 Muse 标的
      params.push(read ? nowUtc() : null);
    }
    if (typeof archived === 'boolean') {
      sets.push(`archived_at = ?`);
      params.push(archived ? nowUtc() : null);
    }
    await query(`UPDATE inbox_messages SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, [...params, req.params.id, userId]);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox patch failed' });
  }
});

router.post('/agent/inbox/read-all', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const now = nowUtc();
    await query(
      `UPDATE inbox_messages SET read_at = ?
       WHERE user_id = ? AND deleted_at IS NULL AND archived_at IS NULL
         AND read_at IS NULL AND (deliver_at IS NULL OR deliver_at <= ?)`,
      [now, userId, now],
    );
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'read-all failed' });
  }
});

// 12-06:Forsion Extend 接管收件箱(云端通道)后,用户读的是云端那份(cloud:<服务端 id>),本机拉下来的同一封(origin_broadcast_id)
// 被藏起来、永远停在未读 —— 卜算子读的正是本机这张表,于是把用户早读过的信一遍遍当「待你查看」。渲染层拉列表时把两边对一下,
// 云端已读 / 已归档、本机还没有的,经这里抄过来。只进不退:云端改回未读不抄(本机一旦读过,卜算子就不该再提)。
router.post('/agent/inbox/mirror', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const raw = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : null;
    if (!raw) return res.status(400).json({ detail: 'items 必填' });
    const valid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-zA-Z-]{1,64}$/.test(v);
    const read = raw.filter((i: any) => i?.read === true && valid(i?.broadcastId)).map((i: any) => i.broadcastId as string);
    const archived = raw.filter((i: any) => i?.archived === true && valid(i?.broadcastId)).map((i: any) => i.broadcastId as string);
    const now = nowUtc();
    const marks = (ids: string[]) => ids.map(() => '?').join(',');
    if (read.length) {
      await query(`UPDATE inbox_messages SET read_at = ?, read_by = NULL WHERE user_id = ? AND read_at IS NULL AND deleted_at IS NULL AND origin_broadcast_id IN (${marks(read)})`, [now, userId, ...read]);
    }
    if (archived.length) {
      await query(`UPDATE inbox_messages SET archived_at = ? WHERE user_id = ? AND archived_at IS NULL AND deleted_at IS NULL AND origin_broadcast_id IN (${marks(archived)})`, [now, userId, ...archived]);
    }
    res.json({ ok: true, read: read.length, archived: archived.length });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox mirror failed' });
  }
});

router.delete('/agent/inbox/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const exist = await query<any[]>(
      `SELECT id FROM inbox_messages WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1`,
      [req.params.id, userId],
    );
    if (!exist?.length) return res.status(404).json({ detail: 'message not found' });
    await query(`UPDATE inbox_messages SET deleted_at = ? WHERE id = ? AND user_id = ?`, [nowUtc(), req.params.id, userId]);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox delete failed' });
  }
});

// 领取广播附件:发放/资格/过期/领取条件/幂等全在服务端(brain seam 转发);本地只把 attachments.claimed 翻真。
// 过期本地先拒一道(410),但真正的闸在服务端(本地钟不可信)。body.client(`desktop/2.10.1`)原样转发,
// 服务端按它判最低版本并做白名单校验——这里只截长度,不另养一份标签正则。
router.post('/agent/inbox/:id/claim', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const rows = await query<any[]>(
      `SELECT id, origin_broadcast_id, attachments, expires_at FROM inbox_messages
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1`,
      [req.params.id, userId],
    );
    const m = rows?.[0];
    if (!m) return res.status(404).json({ detail: 'message not found' });
    if (!m.origin_broadcast_id || !m.attachments) return res.status(400).json({ detail: '该消息没有可领取的物品' });
    const exp = ts(m.expires_at);
    if (exp && exp <= nowUtc()) return res.status(410).json({ error: 'broadcast_expired', detail: '已过期,物品无法领取' });
    const seam = deps().brain.inbox;
    if (!seam?.claimBroadcast) return res.status(501).json({ detail: '未配置云端连接,无法领取' });
    let r: { claimed: boolean; alreadyClaimed?: boolean };
    try {
      const client = typeof req.body?.client === 'string' ? req.body.client.slice(0, 64) : undefined;
      r = await seam.claimBroadcast(m.origin_broadcast_id, client);
    } catch (e: any) {
      // httpBrain 抛 LlmError(status, detail);detail 是服务端 JSON 文本({error, detail}),解析透传
      const status = Number(e?.status);
      let detail = e?.message || 'claim failed';
      let code: string | undefined;
      try { const j = JSON.parse(String(e?.message || '')); detail = j.detail || detail; code = j.error; } catch { /* 非 JSON 原样透传 */ }
      return res.status(status >= 400 && status < 600 ? status : 502).json({ error: code, detail });
    }
    try {
      const parsed = JSON.parse(String(m.attachments));
      parsed.claimed = true;
      await query(`UPDATE inbox_messages SET attachments = ? WHERE id = ? AND user_id = ?`, [JSON.stringify(parsed), req.params.id, userId]);
    } catch { /* 脏 JSON:本地态放弃,服务端已入账 */ }
    res.json({ ok: true, alreadyClaimed: !!r.alreadyClaimed });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'claim failed' });
  }
});

router.post('/agent/inbox/pull', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    if (!deps().brain.inbox) return res.json({ pulled: false, added: 0, detail: '未配置云端连接' });
    const { added } = await pullBroadcastsOnce(req.user!.userId);
    res.json({ pulled: true, added });
  } catch (e: any) {
    // 手动按钮的失败给 200+detail(前端 toast),不用 5xx 炸前端。
    res.json({ pulled: false, added: 0, detail: e?.message || 'pull failed' });
  }
});

export default router;
