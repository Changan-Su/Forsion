import { randomInt } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { getDbType, query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import type { ChannelInbound, ChannelKind } from './types.js';

export interface PairingCode { code: string; expiresAt: number }

export function isPairedOwner(kind: ChannelKind, binding: { paired_at?: string | number | null } | null, multiPeer: boolean): boolean {
  return !multiPeer && (kind === 'wechat' || binding?.paired_at != null);
}

export function newPairingCode(previous?: string): PairingCode {
  let code: string;
  do { code = String(randomInt(1_000_000)).padStart(6, '0'); } while (code === previous);
  return { code, expiresAt: Date.now() + 10 * 60_000 };
}

export function pairingDigits(msg: ChannelInbound): string | null {
  if (msg.attachments?.length || msg.files?.length) return null;
  const text = msg.text.trim().replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  return /^\d(?:[ -]*\d){5}$/.test(text) ? text.replace(/[ -]/g, '') : null;
}

/** A failed handover must leave both the current binding and its session intact. */
export async function replaceOwner(
  old: { id: string; user_id: string; peer_id: string | null },
  peerId: string, at: number,
  session: { title: string; modelId: string; ws: string; config: string },
): Promise<void> {
  const id = uuidv4();
  const retire = `UPDATE tangu_wechat_bindings SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND peer_id = ? AND is_active = TRUE RETURNING user_id, channel, account_id, remote_approval_mode`;
  const create = `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, project_path, agent_config)`;
  const bind = `INSERT INTO tangu_wechat_bindings
    (id, user_id, channel, account_id, peer_id, session_id, remote_approval_mode, paired_at, owner_last_inbound_at)`;
  const oldParams = [old.id, old.peer_id];
  const sessionParams = [id, old.user_id, deps().profile.appId, session.title, session.modelId, session.ws, session.config];
  const host = deps().host;
  if (host.transactionSync) {
    host.transactionSync(run => {
      const [row] = run(retire, oldParams);
      if (!row) throw new Error('Channel binding changed');
      const [created] = run(`${create} VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, sessionParams);
      const [bound] = run(`${bind} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [uuidv4(), row.user_id, row.channel, row.account_id, peerId, id, row.remote_approval_mode, at, at]);
      if (!created || !bound) throw new Error('Channel handover failed');
    });
    return;
  }
  if (getDbType() !== 'postgres') throw new Error('Channel handover requires a transaction');
  const rows = await query<any[]>(`WITH retired AS (${retire}),
    fresh AS (${create} SELECT ?, ?, ?, ?, ?, ?, ? FROM retired RETURNING id)
    ${bind} SELECT ?, user_id, channel, account_id, ?, fresh.id, remote_approval_mode, ?, ?
    FROM retired CROSS JOIN fresh RETURNING id`, [...oldParams, ...sessionParams, uuidv4(), peerId, at, at]);
  if (!rows.length) throw new Error('Channel binding changed');
}
