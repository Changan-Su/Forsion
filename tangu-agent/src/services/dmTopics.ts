/**
 * Agent 私聊的自动话题(私聊聊天化方案第二步,docs/ToBeImproved/私聊聊天化方案_2026-12-18,用户选 A:话题留在对话线里)。
 *
 * 每条私聊消息可以归到一个话题名,存在本机旁表 dm_message_topics(不加 chat_messages 的列:那张表的列会被云端状态接口镜像,
 * 加列就碰同步协议)。没有行 = 没分,旧消息不回填。
 *
 * 谁来打标:Historian 那一次结构化判断(localHistorian.runMemoryUpkeep)到点时顺手给私聊加一个 "topics" 字段,不另花一轮模型。
 * 所以话题会晚几轮出现,补记 / 摘要都关着时不出现 —— 界面把「没有话题」当正常。
 *
 * 不变量:
 * - 自动打标只给**还没有行**的消息写(INSERT … ON CONFLICT DO NOTHING),所以永远盖不掉用户改过的名字和挪过的段。
 * - 用户改名 / 挪段写 manual = TRUE;后台不改 manual 行(上一条已保证,标记留着给以后的整理看)。
 * - 读不到 / 解析不了 = 不知道:什么都不写,下一次到点再来;绝不因此删行或清空。
 * - 只写本会话自己的消息:所有写入都先按 session_id 核对消息归属。
 */
import { messageTimeOrder, query } from '../core/db.js';

export const DM_TOPIC_MAX_CHARS = 40;
/** 一次交给判官的未分话题的用户消息上限(取最近的;更早没分的留着,不回填)。 */
export const DM_TOPIC_BATCH = 12;
const KNOWN_MAX = 10;

export interface DmTopicRow { messageId: string; topic: string; manual: boolean; /** 消息时间(ms);消息已删 = 不返回这行。 */ at: number }

/** 私聊会话(本机 Agent 私聊;外部引擎私聊不算)。 */
export function isAgentDmConfig(cfg: unknown): boolean {
  let c: any = cfg;
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch { return false; } }
  return !!c && typeof c === 'object' && !!c.soloAgentSlug && !c.soloEngineId;
}

export function cleanTopic(x: unknown): string {
  const s = String(x ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').replace(/^["'「『《]+|["'」』》]+$/g, '').trim();
  if (!s || s.toUpperCase() === 'NOTHING') return '';
  return [...s].slice(0, DM_TOPIC_MAX_CHARS).join('');
}

export async function listDmTopics(sessionId: string): Promise<DmTopicRow[]> {
  const rows = await query<any[]>(
    `SELECT t.message_id, t.topic, t.manual, m.timestamp FROM dm_message_topics t JOIN chat_messages m ON m.id = t.message_id
       WHERE t.session_id = ? AND m.session_id = ?`,
    [sessionId, sessionId],
  );
  return rows.map((r) => ({ messageId: String(r.message_id), topic: String(r.topic), manual: !!r.manual && r.manual !== 0 && r.manual !== '0', at: Number(r.timestamp) || 0 }));
}

/** 给判官的输入:最近的未分话题的用户消息(编号 1..n,按时间正序)+ 这条私聊已有的话题名(含分出去的大活的标题,便于沿用)。
 *  没有要分的 → null(这次不问)。 */
export async function dmTopicInput(sessionId: string, extraKnown: string[] = []): Promise<{ block: string; ids: string[] } | null> {
  const rows = await query<any[]>(
    `SELECT m.id, m.content FROM chat_messages m
       WHERE m.session_id = ? AND m.role = 'user'
         AND NOT EXISTS (SELECT 1 FROM dm_message_topics t WHERE t.message_id = m.id)
       ORDER BY ${messageTimeOrder('DESC').replace(/\b(timestamp|rowid|id)\b/g, 'm.$1')} LIMIT ?`,
    [sessionId, DM_TOPIC_BATCH * 2],
  );
  // 机器行(续跑 / 回报 / 会话消息,都以 `<标签` 开头)不是用户说的话,不分
  const said = rows.filter((r) => { const c = String(r.content || '').trim(); return c && !c.startsWith('<'); }).slice(0, DM_TOPIC_BATCH).reverse();
  if (!said.length) return null;
  const known = await query<any[]>(
    `SELECT topic, MAX(updated_at) AS at FROM dm_message_topics WHERE session_id = ? GROUP BY topic ORDER BY at DESC LIMIT ?`,
    [sessionId, KNOWN_MAX],
  );
  const names = [...new Set([...known.map((k) => String(k.topic)), ...extraKnown.map(cleanTopic)].filter(Boolean))].slice(0, KNOWN_MAX);
  const lines = said.map((r, i) => `${i + 1}. ${String(r.content).replace(/\s+/g, ' ').trim().slice(0, 200)}`);
  const block = `[Direct chat messages to sort into topics]\n${lines.join('\n')}` +
    (names.length ? `\n[Existing topics in this chat]\n${names.map((n) => `- ${n}`).join('\n')}` : '');
  return { block, ids: said.map((r) => String(r.id)) };
}

/** 判官 JSON 里 topics 字段的说明(进 judgeFieldSpecs)。 */
export const DM_TOPICS_FIELD =
  '"topics": this is a direct chat, so sort the numbered messages under [Direct chat messages to sort into topics] into topics — ' +
  'an array of {"n": the message number, "topic": a short topic name of 2–6 words in the user\'s language}. ' +
  'Reuse an existing topic name, exactly as written, when a message continues that subject; start a new name only for a genuinely new subject. ' +
  'Small talk and greetings go under the topic of what they are about, or a short name like "Chat" in the user\'s language. Give every numbered message exactly one entry.';

/** 把判官的回答落成行:只认编号在范围里的,只写还没有行的消息;每条用户消息之后、下一条用户消息之前的助手消息跟着它。
 *  返回写了几条。不抛:任何一步失败 = 这次不写。 */
export async function applyDmTopics(sessionId: string, ids: string[], answer: unknown, now = Date.now()): Promise<number> {
  if (!Array.isArray(answer) || !ids.length) return 0;
  const byUser = new Map<string, string>();
  for (const a of answer) {
    if (!a || typeof a !== 'object') continue;
    const n = Number((a as any).n);
    const topic = cleanTopic((a as any).topic);
    if (!Number.isInteger(n) || n < 1 || n > ids.length || !topic || byUser.has(ids[n - 1])) continue;
    byUser.set(ids[n - 1], topic);
  }
  if (!byUser.size) return 0;
  try {
    const msgs = await query<any[]>(
      `SELECT id, role, timestamp FROM chat_messages WHERE session_id = ? ORDER BY ${messageTimeOrder('ASC')}`,
      [sessionId],
    );
    let current: string | null = null;
    const writes: Array<[string, string]> = [];
    for (const m of msgs) {
      const id = String(m.id);
      if (m.role === 'user') {
        current = byUser.get(id) ?? null;
        if (current) writes.push([id, current]);
      } else if (current && (m.role === 'model' || m.role === 'assistant')) {
        writes.push([id, current]);
      }
    }
    let n = 0;
    for (const [id, topic] of writes) {
      await query(
        `INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, ?, ?, FALSE, ?)
           ON CONFLICT (message_id) DO NOTHING`,
        [id, sessionId, topic, now],
      );
      n++;
    }
    return n;
  } catch {
    return 0;
  }
}

/** 用户改名:这条私聊里叫 from 的话题整个改叫 to(连同手动挪过的),标 manual。返回改了几条。 */
export async function renameDmTopic(sessionId: string, from: string, to: string, now = Date.now()): Promise<number> {
  const a = cleanTopic(from), b = cleanTopic(to);
  if (!a || !b) throw new Error('topic name is required');
  if (a === b) return 0;
  const rows = await query<any[]>(
    `UPDATE dm_message_topics SET topic = ?, manual = TRUE, updated_at = ? WHERE session_id = ? AND topic = ? RETURNING message_id`,
    [b, now, sessionId, a],
  );
  return rows.length;
}

/** 用户挪段:把这几条消息归到 to(新名字也行),标 manual。只认属于这条会话的消息。返回写了几条。 */
export async function moveDmMessages(sessionId: string, messageIds: unknown, to: string, now = Date.now()): Promise<number> {
  const topic = cleanTopic(to);
  if (!topic) throw new Error('topic name is required');
  const ids = Array.isArray(messageIds) ? [...new Set(messageIds.map(String))].slice(0, 500) : [];
  if (!ids.length) return 0;
  const own = await query<any[]>(
    `SELECT id FROM chat_messages WHERE session_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [sessionId, ...ids],
  );
  for (const r of own) {
    await query(
      `INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, ?, ?, TRUE, ?)
         ON CONFLICT (message_id) DO UPDATE SET topic = excluded.topic, manual = TRUE, updated_at = excluded.updated_at`,
      [String(r.id), sessionId, topic, now],
    );
  }
  return own.length;
}
