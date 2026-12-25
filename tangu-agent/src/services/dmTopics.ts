/**
 * Agent 私聊的自动话题(私聊聊天化方案第二步,docs/ToBeImproved/私聊聊天化方案_2026-12-18,用户选 A:话题留在对话线里)。
 *
 * 每条私聊消息可以归到一个话题名,存在本机旁表 dm_message_topics(不加 chat_messages 的列:那张表的列会被云端状态接口镜像,
 * 加列就碰同步协议)。没有行 = 没分。
 *
 * 谁来打标:Historian 那一次结构化判断(localHistorian.runMemoryUpkeep)到点时顺手给私聊加一个 "topics" 字段,不另花一轮模型。
 * 所以话题会晚几轮出现,补记 / 摘要都关着时不出现 —— 界面把「没有话题」当正常。
 *
 * 不变量:
 * - 不回填:只分功能开始那一刻(global_settings.dm_topics_since,迁移时写一次)以后的消息;读不到这个时刻 = 这次不分。
 * - 自动打标只给**还没有行**的消息写(INSERT … ON CONFLICT DO NOTHING),所以永远盖不掉用户改过的名字和挪过的段。
 * - 用户改名 / 挪段写 manual = TRUE;后台不改 manual 行(上一条已保证,标记留着给以后的整理看)。
 * - 读不到 / 解析不了 = 不知道:什么都不写,下一次到点再来;绝不因此删行或清空。
 * - 一次写入要么全成要么全不成(本机 SQLite 走同一个事务);返回的条数是真写进去的条数。
 * - 只写本会话自己的消息:所有写入都先按 session_id 核对消息归属;已删的消息的话题名不再给判官看。
 */
import { messageTimeOrder, query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { moveMemoryStatements, noteDmTopicEdit, renameMemoryStatements } from './dmTopicMemory.js';

export const DM_TOPIC_MAX_CHARS = 40;
/** 一次交给判官的未分话题的用户消息上限(取最近的;更早没分的留着,不回填)。 */
export const DM_TOPIC_BATCH = 8;
/** 一次挪段最多几条(界面上的一段远小于这个数;超了整个拒,不截断)。 */
export const DM_MOVE_MAX = 500;
const KNOWN_MAX = 10;
export const DM_TOPICS_SINCE_KEY = 'dm_topics_since';

export interface DmTopicRow { messageId: string; topic: string; manual: boolean; /** 消息时间(ms);消息已删 = 不返回这行。 */ at: number }

/** 私聊会话(本机 Agent 私聊;外部引擎私聊不算)。 */
export function isAgentDmConfig(cfg: unknown): boolean {
  let c: any = cfg;
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch { return false; } }
  return !!c && typeof c === 'object' && !!c.soloAgentSlug && !c.soloEngineId;
}

/** 话题名的规整:只收字符串;去换行、收空白、去两头的引号;最多 40 字。不是字符串 / 空 / NOTHING = ''。 */
export function cleanTopic(x: unknown): string {
  if (typeof x !== 'string') return '';
  const s = x.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^["'「『《“]+|["'」』》”]+$/g, '').trim();
  if (!s || s.toUpperCase() === 'NOTHING') return '';
  return [...s].slice(0, DM_TOPIC_MAX_CHARS).join('');
}

/** 一组写语句全成或全不成;返回每条语句 RETURNING 回来的行数之和(= 真写进去的条数)。 */
async function writeAll(stmts: Array<[string, any[]]>): Promise<number> {
  if (!stmts.length) return 0;
  const host = deps().host;
  if (host.transactionSync) return host.transactionSync((run) => stmts.reduce((n, [sql, p]) => n + run(sql, p).length, 0));
  let n = 0;
  for (const [sql, p] of stmts) n += (await query<any[]>(sql, p)).length;
  return n;
}

/** 功能开始的时刻(迁移时写一次)。读不到 / 不是数 = null(不知道,这次不分)。 */
async function topicsSince(): Promise<number | null> {
  const [r] = await query<any[]>(`SELECT value FROM global_settings WHERE "key" = ? LIMIT 1`, [DM_TOPICS_SINCE_KEY]);
  const v = Number(r?.value);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export async function listDmTopics(sessionId: string): Promise<DmTopicRow[]> {
  const rows = await query<any[]>(
    `SELECT t.message_id, t.topic, t.manual, m.timestamp FROM dm_message_topics t JOIN chat_messages m ON m.id = t.message_id
       WHERE t.session_id = ? AND m.session_id = ?`,
    [sessionId, sessionId],
  );
  return rows.map((r) => ({ messageId: String(r.message_id), topic: String(r.topic), manual: !!r.manual && r.manual !== 0 && r.manual !== '0', at: Number(r.timestamp) || 0 }));
}

/** 给判官的输入:功能开始以后、最近的未分话题的用户消息(编号 1..n,按时间正序)+ 这条私聊已有的话题名(含分出去的大活的标题,
 *  便于沿用;已删消息的名字不算)。没有要分的或读不到开始时刻 → null(这次不问)。 */
export async function dmTopicInput(sessionId: string, extraKnown: string[] = []): Promise<{ block: string; ids: string[]; known: string[] } | null> {
  const since = await topicsSince();
  if (since == null) return null;
  // 机器行(续跑 / 回报 / 会话消息,都以 `<标签` 开头)不是用户说的话:在 SQL 里先筛掉,免得一串回报把真的话挤出这一批
  const rows = await query<any[]>(
    `SELECT m.id, m.content FROM chat_messages m
       WHERE m.session_id = ? AND m.role = 'user' AND m.timestamp >= ?
         AND COALESCE(m.content, '') <> '' AND m.content NOT LIKE '<%'
         AND NOT EXISTS (SELECT 1 FROM dm_message_topics t WHERE t.message_id = m.id)
       ORDER BY ${messageTimeOrder('DESC').replace(/\b(timestamp|rowid)\b/g, 'm.$1')} LIMIT ?`,
    [sessionId, since, DM_TOPIC_BATCH],
  );
  const said = rows.filter((r) => String(r.content || '').trim()).reverse();
  if (!said.length) return null;
  const known = await query<any[]>(
    `SELECT t.topic, MAX(t.updated_at) AS at FROM dm_message_topics t JOIN chat_messages m ON m.id = t.message_id
       WHERE t.session_id = ? AND m.session_id = ? GROUP BY t.topic ORDER BY at DESC LIMIT ?`,
    [sessionId, sessionId, KNOWN_MAX],
  );
  const names = [...new Set([...known.map((k) => String(k.topic)), ...extraKnown.map(cleanTopic)].filter(Boolean))].slice(0, KNOWN_MAX);
  const lines = said.map((r, i) => `${i + 1}. ${String(r.content).replace(/\s+/g, ' ').trim().slice(0, 200)}`);
  const block = `[Direct chat messages to sort into topics]\n${lines.join('\n')}` +
    (names.length ? `\n[Existing topics in this chat]\n${names.map((n) => `- ${n}`).join('\n')}` : '');
  // known = 这次给判官看的、来自本表的话题名(大活标题不算):判官回来时若这名字已被用户改掉 / 挪空,就不再用它写(见 applyDmTopics)
  return { block, ids: said.map((r) => String(r.id)), known: known.map((k) => String(k.topic)) };
}

/** 判官 JSON 里 topics 字段的说明(进 judgeFieldSpecs)。 */
export const DM_TOPICS_FIELD =
  '"topics": this is a direct chat, so sort the numbered messages under [Direct chat messages to sort into topics] into topics — ' +
  'an array of {"n": the message number, "topic": a short topic name of 2–6 words in the user\'s language}. ' +
  'Reuse an existing topic name, exactly as written, when a message continues that subject; start a new name only for a genuinely new subject. ' +
  'Small talk and greetings go under the topic of what they are about, or a short name like "Chat" in the user\'s language. Give every numbered message exactly one entry.';

/** 把判官的回答落成行:只认编号在范围里的,只写还没有行的消息;每条用户消息之后、下一条用户消息之前的**本轮回答**跟着它
 *  (主动消息 / 通知 / 自动化投递不是在答这句话,不跟)。返回真写了几条。绝不抛:任何一步失败 = 这次不写。
 *  askedWith = 问判官时给它看的已有话题名(dmTopicInput 的 known)。判官跑的这段时间里用户可能把其中一个改了名或挪空了:
 *  判官回的若还是这个旧名,而写入那一刻表里已经没有它,这几条就不写(留着没分,下一次到点判官看到的是新名字)——
 *  否则旧名会在新消息上复活。核对放在同一条 INSERT 里(同一事务),不留先查后写的空档。 */
export async function applyDmTopics(sessionId: string, ids: string[], answer: unknown, now = Date.now(), askedWith: string[] = []): Promise<number> {
  try {
    if (!Array.isArray(answer) || !ids.length) return 0;
    const byUser = new Map<string, string>();
    for (const a of answer) {
      if (!a || typeof a !== 'object') continue;
      const n = (a as any).n;
      const topic = cleanTopic((a as any).topic);
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > ids.length || !topic || byUser.has(ids[n - 1])) continue;
      byUser.set(ids[n - 1], topic);
    }
    if (!byUser.size) return 0;
    // 开始时刻以前(含没有时间)的消息一律不碰:不回填
    const since = await topicsSince();
    if (since == null) return 0;
    const msgs = await query<any[]>(
      `SELECT id, role, origin FROM chat_messages WHERE session_id = ? AND timestamp IS NOT NULL AND timestamp >= ? ORDER BY ${messageTimeOrder('ASC')}`,
      [sessionId, since],
    );
    let current: string | null = null;
    const writes: Array<[string, any[]]> = [];
    const insert = `INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, ?, ?, FALSE, ?)
         ON CONFLICT (message_id) DO NOTHING RETURNING message_id`;
    // 旧名:只在表里此刻还有这个名字(且挂在没删的消息上)时才写(INSERT … SELECT 的参数显式 CAST:Postgres 宿主不会把裸参数推成列的类型)
    const insertIfStill = `INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at)
         SELECT CAST(? AS VARCHAR(36)), CAST(? AS VARCHAR(36)), CAST(? AS VARCHAR(80)), FALSE, CAST(? AS BIGINT) WHERE EXISTS (SELECT 1 FROM dm_message_topics t JOIN chat_messages m ON m.id = t.message_id
                        WHERE t.session_id = ? AND m.session_id = t.session_id AND t.topic = ?)
         ON CONFLICT (message_id) DO NOTHING RETURNING message_id`;
    const asked = new Set(askedWith);
    const row = (id: string, topic: string): [string, any[]] =>
      asked.has(topic) ? [insertIfStill, [id, sessionId, topic, now, sessionId, topic]] : [insert, [id, sessionId, topic, now]];
    for (const m of msgs) {
      const id = String(m.id);
      if (m.role === 'user') {
        current = byUser.get(id) ?? null;
        if (current) writes.push(row(id, current));
      } else if (current && (m.role === 'model' || m.role === 'assistant') && !m.origin) {
        writes.push(row(id, current));
      }
    }
    return await writeAll(writes);
  } catch {
    return 0;
  }
}

/** 用户改名:这条私聊里叫 from 的话题整个改叫 to(连同手动挪过的),标 manual。from 按存的原样找。返回改了几条(0 = 没找到)。 */
export async function renameDmTopic(sessionId: string, from: unknown, to: unknown, now = Date.now()): Promise<number> {
  const a = typeof from === 'string' ? from : '', b = cleanTopic(to);
  if (!a.trim() || !b) throw new Error('topic name is required');
  if (a === b) return 0;
  // 话题记忆跟着改名(同一事务,先于改话题行:要看改名前「新名字是不是已经有了」来判是不是并名,见 dmTopicMemory.ts)
  noteDmTopicEdit(sessionId); // 在飞的整理提交前复核这个,变了就不写
  return writeAll([...renameMemoryStatements(sessionId, a, b), [
    `UPDATE dm_message_topics SET topic = ?, manual = TRUE, updated_at = ? WHERE session_id = ? AND topic = ? RETURNING message_id`,
    [b, now, sessionId, a],
  ]]);
}

/** 用户挪段:把这几条消息归到 to(新名字也行),标 manual。只认属于这条会话的消息;超过上限整个拒。返回写了几条。 */
export async function moveDmMessages(sessionId: string, messageIds: unknown, to: unknown, now = Date.now()): Promise<number> {
  const topic = cleanTopic(to);
  if (!topic) throw new Error('topic name is required');
  const ids = Array.isArray(messageIds) ? [...new Set(messageIds.filter((x): x is string => typeof x === 'string' && !!x))] : [];
  if (ids.length > DM_MOVE_MAX) throw new Error(`at most ${DM_MOVE_MAX} messages per move`);
  if (!ids.length) return 0;
  const own = await query<any[]>(
    `SELECT id FROM chat_messages WHERE session_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [sessionId, ...ids],
  );
  // 挪出和挪入的话题记忆都标过期(同一事务,先于改话题行)
  noteDmTopicEdit(sessionId);
  return writeAll([...moveMemoryStatements(sessionId, own.map((r) => String(r.id)), topic), ...own.map((r): [string, any[]] => [
    `INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, ?, ?, TRUE, ?)
       ON CONFLICT (message_id) DO UPDATE SET topic = excluded.topic, manual = TRUE, updated_at = excluded.updated_at
         WHERE dm_message_topics.session_id = excluded.session_id RETURNING message_id`,
    [String(r.id), sessionId, topic, now],
  ])]);
}
