import { v4 as uuidv4 } from 'uuid';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { endsWithQuestion } from './childSessions.js';

/** Caller holds the active Solo lock, including across a concurrent rotation. */
export async function appendProactiveMessage(input: {
  messageId?:string; sessionId: string; agentSlug: string; content: string; origin: string; ask: boolean;
}): Promise<{ sessionId: string; messageId: string }> {
  const { sessionId, agentSlug, content, origin, ask } = input;
  const clockSql = `SELECT proactive_at, last_read_at,
    (SELECT MAX(timestamp) FROM chat_messages WHERE session_id = ?) AS latest
    FROM chat_sessions WHERE id = ?`;
  const insertSql = `INSERT INTO chat_messages (id, session_id, role, content, timestamp, model_id, is_error, agent_slug, origin)
      VALUES (?, ?, 'model', ?, ?, NULL, FALSE, ?, ?)`;
  const updateSql = `UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP, proactive_at = ?${ask ? ', awaiting_user = TRUE' : ''} WHERE id = ?`;
  const messageId = input.messageId || uuidv4();
  const prior='SELECT id FROM chat_messages WHERE id=?';
  const timeAfter = (clock: any): number => Math.max(
    Date.now(), Number(clock?.latest || 0) + 1, Number(clock?.proactive_at || 0) + 1, Number(clock?.last_read_at || 0) + 1,
  );
  const host = deps().host;
  if (host.transactionSync) {
    host.transactionSync((run) => {
      if(input.messageId && run(prior,[messageId]).length)return;
      const at = timeAfter(run(clockSql, [sessionId, sessionId])[0]);
      run(insertSql, [messageId, sessionId, content, at, agentSlug, origin]);
      run(updateSql, [at, sessionId]);
    });
  } else {
    if(input.messageId && (await query<any[]>(prior,[messageId])).length)return {sessionId,messageId};
    const [clock] = await query<any[]>(clockSql, [sessionId, sessionId]);
    const at = timeAfter(clock);
    await query(insertSql, [messageId, sessionId, content, at, agentSlug, origin]);
    await query(updateSql, [at, sessionId]);
  }
  return { sessionId, messageId };
}

/** 私聊主动消息的每小时上限(私聊聊天化方案第二步:从卜算子专用提成私聊共用)。只数 Agent 自己决定开口的 origin='proactive':
 *  用户定的提醒 / 自动化投递、引擎发的通知、用户交代的活做完回报(子会话回报走 run,不经这里)都不算。 */
export const DM_PROACTIVE_PER_HOUR = 3;

/** 这条私聊最近一小时里 Agent 自己开口的条数是否已到上限。读失败按「到了」处理(宁可这次不发,下次再来)。 */
export async function proactiveHourFull(sessionId: string, now = Date.now()): Promise<boolean> {
  try {
    const [r] = await query<any[]>(
      `SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ? AND origin = 'proactive' AND timestamp >= ?`,
      [sessionId, now - 3600_000],
    );
    return (Number(r?.n) || 0) >= DM_PROACTIVE_PER_HOUR;
  } catch { return true; }
}

/** A trailing short sentence after a question still counts as awaiting a reply. */
export function asksUser(text: string): boolean {
  return endsWithQuestion(text) || /[?？][^?？]{1,40}$/.test(text.trim());
}
