/**
 * Reopening a chat: which cards each user message carried to the model (#1097 IUI-10).
 *
 * The card state a message sends (`ui_state`, #1086 03a) is stored only on its run, `agent_runs.input.uiState`, next to
 * `userMessageId`; chat_messages has nothing of it. While sending, the run response's receipt shows it under the message;
 * this brings the same receipt back with the messages, found the way failedRuns.ts finds failed turns (by the page's
 * user message ids). "Seen" is recomputed exactly as the run did (`uiStateContext`), so a card left out for length is
 * not claimed. A lookup that fails returns nothing for this page: the client then shows no receipt, never a false one.
 */
import { query, getDbType } from '../core/db.js';
import { normalizeUIStateSnapshots, uiStateContext } from '../contracts/intelligentUiSnapshot.js';
import { uiStateReceipt } from '../contracts/intelligentUiReceipt.js';
import type { UIStateSeenRecord } from '../contracts/clientTypes.js';

type Row = { id: unknown; role: unknown };

/** The receipt of one run's stored input. */
export function receiptOfRunInput(uiState: unknown): UIStateSeenRecord['cards'] {
  const sent = normalizeUIStateSnapshots(uiState);
  return sent.length ? uiStateReceipt(sent, uiStateContext(sent).seen) : [];
}

export async function uiStateSeenFor(sessionId: string, rows: Row[]): Promise<UIStateSeenRecord[]> {
  const users = rows.filter((r) => r.role === 'user').map((r) => String(r.id));
  if (!users.length) return [];
  try {
    const sqlite = getDbType() === 'sqlite';
    const uid = sqlite ? `json_extract(input, '$.userMessageId')` : `input->>'userMessageId'`;
    const state = sqlite ? `json_extract(input, '$.uiState')` : `input->>'uiState'`;
    const runs = await query<any[]>(
      `SELECT ${uid} AS uid, ${state} AS ui_state FROM agent_runs
        WHERE session_id = ? AND ${uid} IN (${users.map(() => '?').join(',')}) AND ${state} IS NOT NULL`,
      [sessionId, ...users],
    );
    const out: UIStateSeenRecord[] = [];
    for (const r of runs) {
      let raw: unknown = r.ui_state;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { continue; } }
      const cards = receiptOfRunInput(raw);
      // One user message, one run (a retry deletes the message with its answer); the first receipt found wins.
      if (cards.length && !out.some((o) => o.user_message_id === String(r.uid))) out.push({ user_message_id: String(r.uid), cards });
    }
    return out;
  } catch (e: any) {
    console.warn('[agent-core] ui state receipts lookup failed:', e?.message || e);
    return [];
  }
}
