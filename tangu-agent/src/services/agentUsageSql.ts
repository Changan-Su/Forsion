import { query } from '../core/db.js';

/** Local session databases are account-scoped. The shared backend always passes
 * userId. Include archived chats, old speakers after a switch, and delegation. */
export async function agentHistory(slug: string, userId?: string): Promise<boolean> {
  const scope = userId === undefined ? '' : 's.user_id = ? AND ';
  const params = userId === undefined ? [] : [userId];
  try {
    const rows = await query<unknown[]>(`SELECT 1 FROM chat_sessions s WHERE ${scope}
      (CAST(s.agent_config AS TEXT) LIKE ? OR EXISTS
       (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id AND m.agent_slug = ?)) LIMIT 1`,
    [...params, `%${JSON.stringify(slug)}%`, slug]);
    return rows.length !== 0;
  } catch {
    return true; // Never retire on a failed read.
  }
}
