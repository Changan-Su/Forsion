import { getDbType, query } from '../core/db.js';
import type { Delivery } from '../contracts/delivery.js';

// Steers split the answer. assistant_message_id identifies the first segment only.
export async function deliveriesFor(sessionId: string, rows: Array<{ role: string; id: string }>) {
  const ids = rows.filter(row => row.role === 'assistant' || row.role === 'model').map(row => row.id);
  const records = new Map<string, Delivery>();
  if (!ids.length) return records;
  const sqlite = getDbType() === 'sqlite';
  const data = sqlite ? "json_extract(result, '$.delivery')" : "result->'delivery'";
  const key = sqlite ? "CASE WHEN json_valid(result) THEN json_extract(result, '$.delivery.finalMessageId') END" : "result->'delivery'->>'finalMessageId'";
  const values = await query<Array<{ delivery: Delivery | string }>>(
    `SELECT ${data} AS delivery FROM agent_runs WHERE session_id = ? AND status = 'done'
      AND ${key} IN (${ids.map(() => '?').join(',')})`, [sessionId, ...ids]);
  for (const row of values) {
    let d: Delivery;
    try { d = typeof row.delivery === 'string' ? JSON.parse(row.delivery) : row.delivery; }
    catch { continue; }
    if (d?.v === 1 && Array.isArray(d.items) && d.items.every(i => i && ['file_missing', 'capture_unverified', 'contents_unverified'].includes(i.missingCode)) && ids.includes(d.finalMessageId)) records.set(d.finalMessageId, d);
  }
  return records;
}
