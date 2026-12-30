/**
 * 收件箱信的类别(Muse 读 / 标已读共用,纯函数)。全从现有字段推:正文里的审批围栏、没领的附件、反馈线程、发件人。
 * 官方信按服务端广播的 kind 分;other 与老服务端没这个字段的信都算 official(只提醒,不自动标)。
 */
export type InboxCategory = 'approval' | 'reward' | 'feedback' | 'muse' | 'automation' | 'agent' | 'system' | 'official' | 'update' | 'store' | 'maintenance' | 'promo' | 'quota-pause';

/** 服务端广播的类型(GET /api/brain/inbox/broadcasts 的 kind,server 与 Genesis 的约定,别改名)。 */
const BROADCAST_KINDS = ['update', 'store', 'maintenance', 'promo'] as const;
/** 入库口:没有这个字段、或不认识的值都是 other。 */
export const broadcastKind = (v: unknown): string => ((BROADCAST_KINDS as readonly unknown[]).includes(v) ? String(v) : 'other');

/** 要用户动手的:永远不自动已读,inbox_mark 恒拒,只进清单提醒。 */
export const NEEDS_USER: ReadonlySet<InboxCategory> = new Set(['approval', 'reward', 'feedback']);
/** 用户点过「好」才能自动标的类别。promo 和其余官方信只提醒,不在这里。 */
export const AUTO_READ_CATEGORIES: readonly InboxCategory[] = ['muse', 'update', 'store', 'maintenance'];

/** Sender of the letter that carries a channel pairing code. Whoever reads the code can claim the channel, so only the local desktop may show it. */
export const PAIRING_SENDER = 'channel-pairing';
/** SQL condition that hides those letters from remote callers and from Muse. */
export const NOT_PAIRING_LETTER = `NOT (sender_kind = 'system' AND COALESCE(sender_id, '') = '${PAIRING_SENDER}')`;

export interface InboxRow { sender_kind?: string | null; sender_id?: string | null; thread?: unknown; attachments?: unknown; body?: string | null; broadcast_kind?: string | null }

/** 有没领的附件(落库形态 {items, claimed},inboxPull 包装;脏 JSON 按没有)。 */
export function unclaimedAttachment(r: Pick<InboxRow, 'attachments'>): boolean {
  if (!r.attachments) return false;
  try {
    const p = JSON.parse(String(r.attachments));
    return Array.isArray(p?.items) && p.items.length > 0 && !p.claimed;
  } catch { return false; }
}

/** 服务端信的 thread.kind(feedback / subscription / membership / business / market-review …;脏值或没有 → '')。 */
function threadKind(thread: unknown): string {
  if (!thread) return '';
  try {
    const p = typeof thread === 'string' ? JSON.parse(thread) : thread;
    return typeof p?.kind === 'string' ? p.kind : '';
  } catch { return ''; }
}

export function inboxCategory(r: InboxRow): InboxCategory {
  if (String(r.body || '').includes('```forsion-approval')) return 'approval';
  if (unclaimedAttachment(r)) return 'reward';
  if (r.sender_kind === 'server') {
    // 只有反馈工单的回复算 feedback(要用户去看)。会员到期 / 退款(membership / subscription)、商业版群聊回复(business,
    // 那边有自己的提醒)、商店审核这些带 thread 的信只是告知:12-06 之前一律算 feedback,退款通知被当成「要你处理」天天提。
    if (threadKind(r.thread) === 'feedback') return 'feedback';
    const kind = broadcastKind(r.broadcast_kind);
    return kind === 'other' ? 'official' : kind as InboxCategory;
  }
  if (r.sender_kind === 'system') return 'system';
  // 后台额度用完的那封信(museQuota.ts):引擎替卜算子说的,给用户看;卜算子自己不提、不标、不列进清单
  if (r.sender_kind === 'agent' && threadKind(r.thread) === 'quota-pause') return 'quota-pause';
  const id = String(r.sender_id || '');
  if (id === 'muse') return 'muse';
  return id.startsWith('automation:') ? 'automation' : 'agent';
}
