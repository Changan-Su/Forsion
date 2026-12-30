/**
 * Reopening a chat: the composer settings each user message was sent with, so sending it again uses those and not the
 * ones the composer is on now. A message that started a run has them in `agent_runs.input.make`; one that joined a
 * running turn has them in that run's `turn_boundary` event. A lookup that fails returns nothing for the page.
 */
import { query, getDbType, sqliteLikely } from '../core/db.js';
import { normalizeMake } from '../contracts/composerMake.js';
import type { MessageMakeRecord } from '../contracts/clientTypes.js';

const parsed = (v: unknown): any => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return undefined; }
};

export async function messageMakesFor(sessionId: string, rows: Array<{ id: unknown; role: unknown }>): Promise<MessageMakeRecord[]> {
  const users = new Set(rows.filter((r) => r.role === 'user').map((r) => String(r.id)));
  if (!users.size) return [];
  try {
    const sqlite = getDbType() === 'sqlite';
    const uid = sqlite ? `json_extract(input, '$.userMessageId')` : `input->>'userMessageId'`;
    const make = sqlite ? `json_extract(input, '$.make')` : `input->>'make'`;
    const found = new Map<string, MessageMakeRecord['make']>();
    const keep = (id: unknown, raw: unknown) => {
      const m = normalizeMake(parsed(raw));
      if (m && users.has(String(id))) found.set(String(id), m);
    };
    for (const r of await query<any[]>(
      `SELECT ${uid} AS uid, ${make} AS make FROM agent_runs
        WHERE session_id = ? AND ${uid} IN (${[...users].map(() => '?').join(',')}) AND ${make} IS NOT NULL`,
      [sessionId, ...users])) keep(r.uid, r.make);
    // Only a chat that has used these settings can have steered messages that carry them.
    const steered = sqlite ? `e.payload LIKE '%"make":%'` : `CAST(e.payload AS TEXT) LIKE '%"make":%'`;
    for (const e of await query<any[]>(
      `SELECT e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
        WHERE r.session_id = ? AND ${sqliteLikely("e.type = 'turn_boundary'")} AND ${steered}`, [sessionId])) {
      for (const m of parsed(e.payload)?.userMessages ?? []) if (m?.make) keep(m.id, m.make);
    }
    return [...found].map(([user_message_id, make]) => ({ user_message_id, make }));
  } catch (e: any) {
    console.warn('[agent-core] message settings lookup failed:', e?.message || e);
    return [];
  }
}
