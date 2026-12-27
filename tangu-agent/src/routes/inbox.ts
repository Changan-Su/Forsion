/**
 * 收件箱(Inbox Space)HTTP API。handler 自带 authMiddleware;本地特性(hostExec=false 一律 404)。
 *   GET    /agent/inbox?filter=all|unread|archived&limit=&offset=             消息列表
 *   GET    /agent/inbox/unread-count                                          未读数 + 最新消息 id
 *   PATCH  /agent/inbox/:id { read?, archived? }                              标已读/未读、归档/取消
 *   POST   /agent/inbox/read-all                                              全部已读
 *   POST   /agent/inbox/mirror { items:[{ broadcastId }] }                    云端那份已读 / 已归档 → 本机那份标已读(read_by='cloud',只进不退)
 *   DELETE /agent/inbox/:id                                                   软删
 *   POST   /agent/inbox/pull                                                  手动拉服务端广播
 *   POST   /agent/inbox/:id/claim { client? }                                  领取广播附件(发放 / 条件裁决全在服务端)
 *   POST   /agent/inbox { title, body?, sender_id?, idempotencyKey? }          本地系统消息(桌面壳用:插件引导提醒等)
 *
 * 时间纪律:写入/比较一律 JS 生成的 UTC 'YYYY-MM-DD HH:MM:SS' 串(不用 SQL CURRENT_TIMESTAMP 比较——
 * 外部 PG 的它是服务器本地墙钟);响应统一过 ts() 归一(PG host 回 Date、SQLite 回字符串)。
 * 定时消息(deliver_at)已下线(定时提醒改走自动化 at/every+notify);读端仍保留
 * `deliver_at IS NULL OR <= now` 过滤兜历史行——存量未到期定时消息按原时刻优雅日落,不提前冒出。
 * DELETE=软删,理由见 migrate.ts。
 */
import { parseAddonPointSuggestion, type AddonPointSuggestion } from '../contracts/addonPointSuggestion.js';
import { isMultiAccount } from '../core/accountScope.js';
import { localMail } from '../services/agentMailbox.js';
import { parseRemoteOrigin } from '../services/remoteOrigin.js';
import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { authMiddleware, AuthRequest } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { pullBroadcastsOnce } from '../services/inboxPull.js';
import { NOT_PAIRING_LETTER } from '../services/inboxCategory.js';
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

/** 插件拓展提议(服务端 market/services/proposals.ts threadOf;第 3 期 C5)。桌面据此画「提议卡」:谁提的、给哪个插件、
 *  拓展名、挂在哪几处、一句话,以及作者的推荐 / 做进下一版 / 婉拒。卡上的按钮都按 proposalId 打服务端的提议 API(服务端再认人),
 *  这里只把形状核死、按服务端的形状重建一份(只留认得的键;命令改写只留命令 id)。形状和服务端一致,是因为 Extend 接管收件箱时
 *  桌面直接拿到服务端的原文(云端那份),桌面那头用同一套核法(services/addonProposals.ts),两条路进来的长一个样。 */
export interface AddonProposalThread {
  kind: 'addon-proposal';
  event: 'created' | 'recommended' | 'planned' | 'declined' | 'absorbed';
  proposalId: string;
  itemId: string;
  parent: { id: string; name: string | null };
  addon: { name: string; packageId: string | null; version: string | null; kind: 'feature' | 'adapter' };
  /** declared = 包的清单里写的(叠在哪几个插件上、改哪几条命令);reported = 提议人自己附上的挂接清单(服务端只核形状,不解释)。 */
  hooks: {
    declared: { extends: { id: string }[]; overlay: { commands: Record<string, Record<string, never>> } | null } | null;
    reported: { selfReported: true; items: Record<string, string | number | boolean | null | string[]>[] } | null;
  };
  message: string;
  proposer: { id: string; name: string };
  reviewed: false;
  publish: boolean;
  publishedItemId: string | null;
  status: 'open' | 'recommended' | 'planned' | 'declined' | 'withdrawn' | 'absorbed';
  note: string | null;
  /** event = absorbed:做进了原插件的哪一版(服务端不知道 = null)。 */
  version?: string | null;
}
type Thread =
  | { kind: 'feedback'; ticketId: string; event?: string }
  | { kind: 'market-comment'; itemId: string; commentId: string; itemName?: string }
  | AddonProposalThread
  | AddonPointSuggestion
  | { kind: 'quota-pause'; pauseId: string };

/** 上限照服务端(proposals.ts / addons.ts):说明 4000、作者的话 1000、拓展名 100(一行)、插件名 255(商店条目名)、版本号 64、提议人附的挂接清单 256 项 × 16 个字段。 */
export const ADDON_PROPOSAL_MESSAGE_MAX = 4000;
export const ADDON_PROPOSAL_NOTE_MAX = 1000;
export const ADDON_PROPOSAL_REPORTED_MAX = 256;
const PROPOSAL_EVENTS = ['created', 'recommended', 'planned', 'declined', 'absorbed'] as const;
const PROPOSAL_STATUSES = ['open', 'recommended', 'planned', 'declined', 'withdrawn', 'absorbed'] as const;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CMD_ID = /^[A-Za-z0-9][\w.:-]{0,127}$/;
const HOOK_KEY = /^[A-Za-z][\w.:-]{0,63}$/;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
/** 一段文字:字符串、不带 NUL、不超长;`line` = 不许换行。 */
const text = (x: unknown, max: number, line = false): x is string =>
  typeof x === 'string' && x.length <= max && !x.includes('\u0000') && (!line || !/[\r\n]/.test(x));
const nullable = <T>(x: unknown, ok: (v: unknown) => v is T): x is T | null => x === null || x === undefined || ok(x);

function proposalHooks(h: unknown): AddonProposalThread['hooks'] | null {
  if (!isObj(h)) return null;
  let declared: AddonProposalThread['hooks']['declared'] = null;
  if (h.declared !== null && h.declared !== undefined) {
    const d = h.declared;
    if (!isObj(d) || !Array.isArray(d.extends) || d.extends.length > 2) return null;
    const ext: { id: string }[] = [];
    for (const e of d.extends) {
      if (!isObj(e) || typeof e.id !== 'string' || !PLUGIN_ID.test(e.id)) return null;
      ext.push({ id: e.id });
    }
    let overlay: { commands: Record<string, Record<string, never>> } | null = null;
    if (d.overlay !== null && d.overlay !== undefined) {
      if (!isObj(d.overlay) || !isObj(d.overlay.commands)) return null;
      const cmds = d.overlay.commands;
      const ids = Object.keys(cmds);
      if (ids.length > 64 || ids.some((id) => !CMD_ID.test(id) || !isObj(cmds[id]))) return null;
      overlay = { commands: Object.fromEntries(ids.map((id) => [id, {}])) };
    }
    declared = { extends: ext, overlay };
  }
  let reported: AddonProposalThread['hooks']['reported'] = null;
  if (h.reported !== null && h.reported !== undefined) {
    const r = h.reported;
    if (!isObj(r) || r.selfReported !== true || !Array.isArray(r.items) || r.items.length > ADDON_PROPOSAL_REPORTED_MAX) return null;
    const items: Record<string, string | number | boolean | null | string[]>[] = [];
    for (const e of r.items) {
      if (!isObj(e)) return null;
      const entries = Object.entries(e);
      if (entries.length > 16) return null;
      const out: Record<string, string | number | boolean | null | string[]> = Object.create(null);
      for (const [k, v] of entries) {
        if (!HOOK_KEY.test(k)) return null;
        if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || text(v, 500)) out[k] = v as string | number | boolean | null;
        else if (Array.isArray(v) && v.length <= 32 && v.every((y) => text(y, 200))) out[k] = [...v];
        else return null;
      }
      items.push(out);
    }
    reported = { selfReported: true, items };
  }
  return { declared, reported };
}

/** 服务端广播落下来的提议:逐项核形状(id 形状、长度上限、枚举),哪一项不对整条当无线程(老引擎也是这样当普通消息显示,
 *  服务端写的标题和正文自己读得通)。 */
export function parseAddonProposalThread(p: unknown): AddonProposalThread | null {
  if (!isObj(p) || p.kind !== 'addon-proposal') return null;
  if (!PROPOSAL_EVENTS.includes(p.event as never) || !PROPOSAL_STATUSES.includes(p.status as never)) return null;
  if (typeof p.proposalId !== 'string' || !UUID.test(p.proposalId)) return null;
  if (typeof p.itemId !== 'string' || !ITEM_ID.test(p.itemId)) return null;
  const parent = p.parent, addon = p.addon, proposer = p.proposer;
  if (!isObj(parent) || parent.id !== p.itemId || !nullable(parent.name, (x): x is string => text(x, 255))) return null;
  if (!isObj(addon) || !text(addon.name, 100, true) || !addon.name.trim()) return null;
  if (!nullable(addon.packageId, (x): x is string => typeof x === 'string' && PLUGIN_ID.test(x))) return null;
  if (!nullable(addon.version, (x): x is string => text(x, 64, true))) return null;
  if (addon.kind !== 'feature' && addon.kind !== 'adapter') return null;
  if (!isObj(proposer) || typeof proposer.id !== 'string' || !ITEM_ID.test(proposer.id) || !text(proposer.name, 100, true)) return null;
  if (!text(p.message ?? '', ADDON_PROPOSAL_MESSAGE_MAX)) return null;
  if (!nullable(p.note, (x): x is string => text(x, ADDON_PROPOSAL_NOTE_MAX))) return null;
  if (p.reviewed !== false || typeof p.publish !== 'boolean') return null;
  if (!nullable(p.publishedItemId, (x): x is string => typeof x === 'string' && ITEM_ID.test(x))) return null;
  if (p.version !== undefined && !nullable(p.version, (x): x is string => text(x, 64, true))) return null;
  const hooks = proposalHooks(p.hooks);
  if (!hooks) return null;
  return {
    kind: 'addon-proposal',
    event: p.event as AddonProposalThread['event'],
    proposalId: p.proposalId,
    itemId: p.itemId,
    parent: { id: parent.id as string, name: (parent.name as string | null | undefined) ?? null },
    addon: { name: addon.name, packageId: (addon.packageId as string | null | undefined) ?? null, version: (addon.version as string | null | undefined) ?? null, kind: addon.kind },
    hooks,
    message: (p.message as string | undefined) ?? '',
    proposer: { id: proposer.id, name: proposer.name },
    reviewed: false,
    publish: p.publish,
    publishedItemId: (p.publishedItemId as string | null | undefined) ?? null,
    status: p.status as AddonProposalThread['status'],
    note: (p.note as string | null | undefined) ?? null,
    ...(p.event === 'absorbed' ? { version: (p.version as string | null | undefined) ?? null } : {}),
  };
}

/** thread 只认服务端广播落下来的行(sender_kind='server'):本地 POST /agent/inbox 与 agent 信永远没有它;
 *  形状只认 {kind:'feedback', ticketId:<uuid>}(客户端据此挂回复框、按 ticketId 打反馈 API)、market-comment、
 *  addon-proposal、addon-point-suggestion(逐项核),别的一律当无线程。 */
function parseThread(r: any): Thread | null {
  if (!r.thread) return null;
  if (r.sender_kind === 'agent') {
    // 引擎自己写的那一种:后台额度用完(services/museQuota.ts)。inbox_send 工具带不进 thread。
    try { const p = JSON.parse(String(r.thread)); return p?.kind === 'quota-pause' && /^[0-9a-f-]{36}$/.test(p.pauseId || '') ? { kind: 'quota-pause', pauseId: p.pauseId } : null; } catch { return null; }
  }
  if (r.sender_kind !== 'server') return null;
  try {
    const p = JSON.parse(String(r.thread));
    if (p?.kind === 'market-comment' && /^[a-zA-Z0-9_-]{1,128}$/.test(p.itemId || '') && /^[a-zA-Z0-9_-]{1,128}$/.test(p.commentId || '')) return { kind: 'market-comment', itemId: p.itemId, commentId: p.commentId, itemName: String(p.itemName || '').slice(0, 200) };
    if (p?.kind === 'feedback' && typeof p.ticketId === 'string' && /^[0-9a-fA-F-]{36}$/.test(p.ticketId)) {
      return { kind: 'feedback', ticketId: p.ticketId, ...(typeof p.event === 'string' ? { event: p.event } : {}) };
    }
    if (p?.kind === 'addon-point-suggestion') return parseAddonPointSuggestion(p);
    if (p?.kind === 'addon-proposal') return parseAddonProposalThread(p);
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

function serializeLegacyState(r: any) {
  return {
    id: r.id,
    title: r.title,
    sender_kind: r.sender_kind,
    sender_id: r.sender_id,
    origin_broadcast_id: r.origin_broadcast_id ?? null,
    read_at: ts(r.read_at),
    read_by: r.read_by ?? null,
    archived_at: ts(r.archived_at),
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

// Local human inspection never changes an agent's receipts. Only the tool
// running as that agent has the acknowledgement and archive operations.
router.post('/agent/activity/mail', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers) || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
    return res.status(403).json({ detail: 'local only' });
  try {
    const mail = await localMail(req.user!.userId);
    const { op, recipient, id, title, body, nonce, archived, offset, plugin } = req.body || {};
    if (op === 'directory') return res.json(await mail.directory());
    if (op === 'list') return res.json(await mail.list(recipient, archived === true, offset));
    if (op === 'read' && typeof id === 'string') return res.json(await mail.read(recipient, id));
    if (op === 'send') {
      if (plugin !== undefined && (typeof plugin !== 'string' || !/^[a-z0-9_.-]{1,80}$/i.test(plugin))) throw Error('invalid');
      return res.json(await mail.send(recipient, plugin ? 'plugin:' + plugin : 'human', title, body, nonce));
    }
    return res.status(400).json({ detail: 'invalid' });
  } catch (e) {
    return res.status(400).json({ detail: e instanceof Error && e.message === 'limit' ? 'limit' : 'unavailable' });
  }
});

router.get('/agent/inbox', authMiddleware, async (req: AuthRequest, res) => {
  if (!isMultiAccount() && !ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const filter = String(req.query.filter || 'all');
    const limit = Math.floor(Math.min(Math.max(1, Number(req.query.limit) || 50), 200));
    const offset = Math.floor(Math.max(0, Number(req.query.offset) || 0));
    const now = nowUtc();
    const shown = parseRemoteOrigin(req.headers) ? ` AND ${NOT_PAIRING_LETTER}` : '';
    // Combined views read headers only. Never archive or download letter bodies on passive display.
    if (req.query.projection === 'headers') {
      const rows = await query<any[]>(`SELECT id,title,title_en,sender_kind,sender_id,origin_broadcast_id,read_at,created_at
        FROM inbox_messages WHERE user_id=? AND deleted_at IS NULL AND archived_at IS NULL
        AND (deliver_at IS NULL OR deliver_at<=?) AND (expires_at IS NULL OR expires_at>?)${shown}
        ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`, [userId,now,now]);
      return res.json({messages: rows.map(serialize)});
    }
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
    where += shown;
    const rows = await query<any[]>(
      `SELECT ${COLS} FROM inbox_messages WHERE ${where} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    // A saved reference may have aged out of the first page. Keep all folder,
    // visibility and owner predicates for the extra row.
    const include = req.query.include;
    if (!offset && typeof include === 'string' && include.length <= 160 && include && !rows.some(r => r.id === include)) {
      const [letter] = await query<any[]>(`SELECT ${COLS} FROM inbox_messages WHERE ${where} AND id=? LIMIT 1`, [...params, include]);
      if (letter) rows.push(letter);
    }
    res.json({ messages: (rows || []).map(serialize) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox list failed' });
  }
});

router.get('/agent/inbox/unread-count', authMiddleware, async (req: AuthRequest, res) => {
  if (!isMultiAccount() && !ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const now = nowUtc();
    await archiveExpired(userId, now); // 15s 轮询顺手扫:过期件不用等用户开列表就消失于未读
    const excludeCloudOrigin = req.query.excludeCloudOrigin === '1';
    const visible = `user_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND (deliver_at IS NULL OR deliver_at <= ?)${excludeCloudOrigin ? ' AND origin_broadcast_id IS NULL' : ''}${parseRemoteOrigin(req.headers) ? ` AND ${NOT_PAIRING_LETTER}` : ''}`;
    const cntRows = await query<any[]>(
      `SELECT COUNT(*) AS n FROM inbox_messages WHERE ${visible} AND read_at IS NULL`,
      [userId, now],
    );
    // latestId 含已读:read-all 之后前端仍能靠它感知新消息到达。
    const latestRows = await query<any[]>(
      `SELECT id, created_at FROM inbox_messages WHERE ${visible} ORDER BY created_at DESC, id DESC LIMIT 1`,
      [userId, now],
    );
    // revision:无参数沿用改写时间;排除云端镜像时覆盖本机可见行的列表字段,归档或改写同一秒也能触发重拉。
    // latestAt:同一封信改写后重新排到最前、变回未读,id 没变,靠它再提醒一次。
    const revised = await query<any[]>(`SELECT MAX(revised_at) AS at FROM inbox_messages WHERE user_id = ?`, [userId]);
    let revision: string | undefined;
    let legacy: ReturnType<typeof serializeLegacyState>[] | undefined;
    if (excludeCloudOrigin) {
      const revisionRows = await query<any[]>(
        `SELECT id, title, read_at, archived_at, created_at
         FROM inbox_messages WHERE ${visible} AND origin_broadcast_id IS NULL ORDER BY id`,
        [userId, now],
      );
      revision = createHash('sha256').update(JSON.stringify(revisionRows.map((row) => [row.id, row.title, row.read_at, row.archived_at, row.created_at]))).digest('hex');
      const legacyRows = await query<any[]>(
        `SELECT id, title, sender_kind, sender_id, origin_broadcast_id, read_at, read_by, archived_at, created_at
         FROM inbox_messages
         WHERE user_id = ? AND deleted_at IS NULL AND origin_broadcast_id IS NOT NULL
           AND (read_at IS NOT NULL OR archived_at IS NOT NULL)
           AND (read_by IS NULL OR read_by <> 'cloud')
           AND (archived_at IS NOT NULL OR deliver_at IS NULL OR deliver_at <= ?)${parseRemoteOrigin(req.headers) ? ` AND ${NOT_PAIRING_LETTER}` : ''}
         ORDER BY id`,
        [userId, now],
      );
      legacy = legacyRows.map(serializeLegacyState);
    }
    res.json({
      count: Number(cntRows?.[0]?.n) || 0,
      latestId: latestRows?.[0]?.id || null,
      latestAt: ts(latestRows?.[0]?.created_at),
      ...(excludeCloudOrigin
        ? { revision, supportsExcludeCloudOrigin: true, legacy }
        : (revised?.[0]?.at ? { revision: ts(revised[0].at) } : {})),
    });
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
    const source = String(req.body?.sender_id || 'desktop').trim() || 'desktop';
    const senderId = source.slice(0, 64);
    const key = req.body?.idempotencyKey;
    if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key))) {
      return res.status(400).json({ detail: 'Invalid idempotencyKey' });
    }
    const id = randomUUID();
    if (key === undefined) {
      await query(
        `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id)
         VALUES (?, ?, ?, ?, 'system', ?)`,
        [id, userId, title, body, senderId],
      );
    } else {
      // plugin:<id> 可能长于 sender_id。保留显示列的截断规则，用完整来源区分同前缀插件（外部键不含 /）。
      // 用原始 UTF-16 码元，避免 UTF-8 把孤立代理项与替换字符编码成相同的字节。
      const lossless = source === senderId && !/[\uD800-\uDFFF]/u.test(source);
      const scopedKey = lossless ? key : `${createHash('sha256').update(source, 'utf16le').digest('hex')}/${key}`;
      const inserted = await query<{ id: string }[]>(
        `INSERT INTO inbox_messages (id, user_id, title, body, sender_kind, sender_id, idempotency_key)
         VALUES (?, ?, ?, ?, 'system', ?, ?)
         ON CONFLICT (user_id, sender_kind, sender_id, idempotency_key) WHERE idempotency_key IS NOT NULL
         DO NOTHING RETURNING id`,
        [id, userId, title, body, senderId, scopedKey],
      );
      if (!inserted.length) {
        const [original] = await query<{ id: string }[]>(
          `SELECT id FROM inbox_messages WHERE user_id = ? AND sender_kind = 'system' AND sender_id = ? AND idempotency_key = ?`,
          [userId, senderId, scopedKey],
        );
        if (!original) throw new Error('Original inbox message unavailable');
        return res.json({ ok: true, id: original.id });
      }
    }
    forwardInboxToChannels({ userId, title, body, senderKind: 'system', senderId });
    res.json({ ok: true, id });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox post failed' });
  }
});

router.patch('/agent/inbox/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!isMultiAccount() && !ensureLocal(res)) return;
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
  if (!isMultiAccount() && !ensureLocal(res)) return;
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
// 云端已读或已归档、本机还未读的,经这里在本机标已读。
// - 只标已读、不抄归档,且记 read_by='cloud':本机收件箱是这台电脑上所有账号共用的,渲染层把本机的已读 / 归档导进云端时
//   (importLegacy)要跳过这些行,否则 B 账号读过的会被导进 A 账号的云端(Codex 12-06)。
// - 只进不退:云端改回未读不抄(本机一旦读过,卜算子就不该再提)。
router.post('/agent/inbox/mirror', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const raw = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : null;
    if (!raw) return res.status(400).json({ detail: 'items 必填' });
    const ids = [...new Set(raw.map((i: any) => i?.broadcastId).filter((v: unknown): v is string => typeof v === 'string' && /^[0-9a-zA-Z-]{1,64}$/.test(v)))] as string[];
    if (ids.length) {
      await query(
        `UPDATE inbox_messages SET read_at = ?, read_by = 'cloud' WHERE user_id = ? AND read_at IS NULL AND deleted_at IS NULL AND origin_broadcast_id IN (${ids.map(() => '?').join(',')})`,
        [nowUtc(), userId, ...ids],
      );
    }
    res.json({ ok: true, read: ids.length });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inbox mirror failed' });
  }
});

router.delete('/agent/inbox/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!isMultiAccount() && !ensureLocal(res)) return;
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
