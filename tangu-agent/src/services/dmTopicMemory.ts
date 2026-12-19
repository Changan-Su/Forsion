/**
 * Agent 私聊的话题记忆(私聊聊天化方案第二步第 4 条;规矩:docs/ToBeImproved/私聊聊天化方案_2026-12-18/instrument/话题记忆规矩.md,
 * 12-19 用户已定)。私聊永远是同一个会话,窗口外的老行原来只压成一份线性摘要(session_summaries),所有话题揉在一起。
 * 这里给每个话题另存一份记忆(本机旁表 dm_topic_memory),回放时用「话题目录 + 当前话题的记忆」整段替换线性摘要。
 *
 * 不变量(和规矩一一对应):
 * 1. 读不到 = 不知道:任何一步读失败、某话题没整理过 / 过期 / 指纹对不上 → planDmTopicReplay 返回 null,这一轮照老路
 *    (窗口 + 线性摘要)回放。窗口外那段绝不因此扔掉。
 * 2. 不删、不改 chat_messages,也不加它的列;记忆只在本机旁表,不同步。
 * 3. 线性摘要照写:这里只读 session_summaries,不写它;它是退路。run 内压缩前回放里的话题段先换回线性摘要
 *    (agentLoop 的 runCompaction),所以落库的检查点不会只见过一个话题。
 * 4. 前缀不碎:只在线性检查点前进之后整理(跟着窗口 10 行一块的节奏);目录只从本表生成、按话题第一次出现的时间排;
 *    当前话题单独一段,放在目录之后、窗口之前。
 * 5. 用户改过的名字、挪过的段说了算:改名时记忆跟着改名(同一事务,dmTopics.renameDmTopic);并进已有名字 / 挪段 / 删消息
 *    → 标过期(through_ts 清空)。另外每份记忆存一个「覆盖了哪些消息」的指纹,回放时现算,对不上也当过期 —— 挂漏了哪条
 *    删改路径也不会把删掉的内容念出来。
 * 6. 话题记忆可用时整段替换线性摘要,不并存;不能用时整段退回,不拼半套。
 * 7. 只对私聊(isAgentDmConfig)生效:调用方判断。
 * 8. 花费有上限:每次检查点前进最多整理 DM_TOPIC_MEMORY_PER_PASS 个话题,一个话题最多分 TOPIC_MEMORY_MAX_BATCHES 段;
 *    设置 compaction.topicMemory = false 关掉,关掉就是原来的行为。
 * 9. 没分话题的老行只进线性摘要,不进任何话题的记忆;窗口外有这种行 → 这一轮走老路。
 */
import { createHash } from 'node:crypto';
import { getDbType, messageTimeOrder, query } from '../core/db.js';
import { getLatestSummary, rowCoverage, summarizeTopicRows, type Checkpoint } from './compaction.js';
import type { CompactionSettings } from './compactionSettings.js';
import { historyRevision } from './historyRevision.js';
import type { ChatMessage, ThinkingLevel } from '../core/types.js';

/** 一次整理最多几个话题(每个话题一次摘要调用,大话题最多三段)。 */
export const DM_TOPIC_MEMORY_PER_PASS = 3;
/** 目录里每个话题的一句话(记忆的第一行)最多几个字。 */
const GIST_MAX = 160;

interface TopicRow {
  id: string; role: string; ts: number; topic: string | null; ver: string;
  /** 机器行(12-19 用户定 B):带 origin 的主动消息 / 通知、`<` 开头的回报,以及这种行引起的那一轮里模型的回复(打标器从不给它们打标)。 */
  machine: boolean;
}
interface MemoryRow { topic: string; summary: string; throughTs: number | null; firstTs: number; fingerprint: string | null }

const CONVO_ROLES = new Set(['user', 'assistant', 'model']);

/** 一组消息的指纹:id + 版本(SQLite 的 history_version 每次改行都变;另加正文长度)。顺序无关。 */
export function topicFingerprint(rows: Array<Pick<TopicRow, 'id' | 'ver'>>): string {
  const parts = rows.map((r) => `${r.id}:${r.ver}`).sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32);
}

/** 这条会话所有带时间的消息(时间正序)+ 话题名。读失败向上抛(调用方当「不知道」)。 */
async function readTopicRows(sessionId: string): Promise<TopicRow[]> {
  const ver = getDbType() === 'sqlite' ? `COALESCE(m.history_version, 0)` : '0';
  const rows = await query<any[]>(
    `SELECT m.id, m.role, m.timestamp, t.topic, ${ver} AS hv, LENGTH(COALESCE(m.content, '')) AS len,
            CASE WHEN m.role = 'user' AND COALESCE(m.content, '') LIKE '<%' THEN 1
                 WHEN m.role IN ('model', 'assistant') AND COALESCE(m.origin, '') <> '' THEN 1 ELSE 0 END AS mach
       FROM chat_messages m LEFT JOIN dm_message_topics t ON t.message_id = m.id AND t.session_id = m.session_id
      WHERE m.session_id = ? AND m.timestamp IS NOT NULL
      ORDER BY ${messageTimeOrder('ASC').replace(/\b(timestamp|rowid)\b/g, 'm.$1')}`,
    [sessionId],
  );
  let turnByMachine = false; // 这一轮是不是机器行起的(回报之后模型那句回复也归机器行;applyDmTopics 同样不给它打标)
  return rows.map((r) => {
    const role = String(r.role);
    const mach = Number(r.mach) === 1;
    if (role === 'user') turnByMachine = mach;
    return {
      id: String(r.id), role, ts: Number(r.timestamp) || 0,
      topic: r.topic == null ? null : String(r.topic), ver: `${r.hv}/${r.len}`,
      machine: mach || (role !== 'user' && turnByMachine),
    };
  });
}

async function readMemory(sessionId: string): Promise<MemoryRow[]> {
  const rows = await query<any[]>(
    `SELECT topic, summary, through_ts, first_ts, fingerprint FROM dm_topic_memory WHERE session_id = ?`, [sessionId],
  );
  return rows.map((r) => ({
    topic: String(r.topic), summary: String(r.summary ?? ''),
    throughTs: r.through_ts == null ? null : Number(r.through_ts), firstTs: Number(r.first_ts) || 0,
    fingerprint: r.fingerprint == null ? null : String(r.fingerprint),
  }));
}

/** 线性检查点整行覆盖的对话行;有行内切点(partial)→ null(不整理、不回放话题段)。 */
function coveredRows(rows: TopicRow[], cp: Checkpoint): TopicRow[] | null {
  const out: TopicRow[] = [];
  for (const r of rows) {
    if (!CONVO_ROLES.has(r.role)) continue;
    const c = rowCoverage({ id: r.id, timestamp: r.ts }, cp); // rowCoverage 认的是 timestamp 字段
    if (c === 'partial') return null;
    if (c === 'covered') out.push(r);
  }
  return out;
}

/** 某话题的记忆还能不能用:没过期、覆盖到了窗口外这个话题的最后一行、指纹和现在的消息对得上。 */
function memoryValid(mem: MemoryRow | undefined, rows: TopicRow[], topic: string, mustCoverTs: number): boolean {
  if (!mem || mem.throughTs == null || !mem.fingerprint || !mem.summary.trim()) return false;
  if (mem.throughTs < mustCoverTs) return false;
  const through = mem.throughTs;
  return topicFingerprint(rows.filter((r) => r.topic === topic && r.ts <= through && CONVO_ROLES.has(r.role))) === mem.fingerprint;
}

function gistOf(summary: string): string {
  const line = summary.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) || '';
  return [...line].length > GIST_MAX ? [...line].slice(0, GIST_MAX).join('') + '…' : line;
}

export interface DmTopicReplay {
  /** 目录(固定的前缀那段)。 */
  directory: ChatMessage;
  /** 当前话题的记忆(换话题时只有这一段变);当前话题没有记忆(还在窗口里 / 没打标)时没有。 */
  current?: ChatMessage;
  topics: string[];
  currentTopic?: string;
}

/**
 * 这一轮能不能用话题记忆回放。能 → 目录 + 当前话题的记忆;不能 → { reason }(调用方整段走老路)。绝不抛。
 * 当前话题 = 这一轮之前最后一条已打标的消息的话题(12-19 用户定)。
 */
export async function planDmTopicReplay(
  sessionId: string, cp: Checkpoint | null, currentUserMessageId?: string,
): Promise<DmTopicReplay | { reason: string }> {
  try {
    if (!cp || !(cp.throughTimestamp > 0)) return { reason: 'no checkpoint' };
    const rows = await readTopicRows(sessionId);
    const covered = coveredRows(rows, cp);
    if (!covered) return { reason: 'partial checkpoint' };
    if (!covered.length) return { reason: 'nothing outside the window' };
    if (!covered.some((r) => r.topic)) return { reason: 'no topics outside the window' };
    // 没分话题的对话行(功能上线前的、判官还没打标的)→ 走老路;机器行不挡(12-19 用户定 B),只进线性摘要、话题段里注一句
    if (covered.some((r) => !r.topic && !r.machine)) return { reason: 'untagged rows outside the window' };
    const machineOnly = covered.filter((r) => !r.topic && r.machine).length;
    const lastTs = new Map<string, number>();
    for (const r of covered) if (r.topic) lastTs.set(r.topic, Math.max(lastTs.get(r.topic) ?? 0, r.ts));
    const mems = new Map((await readMemory(sessionId)).map((m) => [m.topic, m]));
    for (const [topic, ts] of lastTs) {
      if (!memoryValid(mems.get(topic), rows, topic, ts)) return { reason: mems.has(topic) ? 'stale topic memory' : 'topic not organized' };
    }
    const ordered = [...lastTs.keys()].map((t) => mems.get(t)!).sort((a, b) => a.firstTs - b.firstTs || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
    let currentTopic: string | undefined;
    for (const r of rows) if (r.id !== currentUserMessageId && r.topic) currentTopic = r.topic;
    const lines = ordered.map((m, i) => `${i + 1}. ${m.topic}${gistOf(m.summary) ? ` — ${gistOf(m.summary)}` : ''}`);
    const directory: ChatMessage = {
      role: 'system',
      content: '## Earlier conversation, organized by topic\n' +
        'This direct chat is long-running. Older messages are not replayed word for word; they were organized into one memory per topic. ' +
        'Topics so far, in the order they first came up:\n' + lines.join('\n') + '\n' +
        'Only the memory of the current topic follows (when it has one). For another topic, rely on its line above, and say plainly when a detail you need is not there rather than guessing.' +
        (machineOnly ? `\n${machineOnly} earlier automated message(s) (proactive messages, notifications, background reports and the replies to them) are not part of any topic and are not shown here.` : ''),
    } as ChatMessage;
    const mem = currentTopic ? mems.get(currentTopic) : undefined;
    const current = mem && lastTs.has(mem.topic)
      ? { role: 'system', content: `## Memory of the current topic: ${mem.topic}\n${mem.summary}` } as ChatMessage
      : undefined;
    return { directory, ...(current ? { current } : {}), topics: ordered.map((m) => m.topic), ...(currentTopic ? { currentTopic } : {}) };
  } catch (e: any) {
    return { reason: `read failed: ${e?.message || e}` };
  }
}

/** 同一会话上一次整理时的线性检查点(进程内);检查点没前进就不整理(前缀不碎、花费有上限)。 */
const organizedAt = new Map<string, string>();
export function __resetDmTopicMemoryForTests(): void { organizedAt.clear(); }

/**
 * 线性检查点前进之后,把窗口外这一截按话题整理进 dm_topic_memory。run 收尾的惰性检查点链上调用(在 checkpointRowsOutsideWindow
 * 之后,下一轮 hydrate 会等它)。绝不抛;任何一步读失败 = 这次不整理、不写(下一轮照老路回放)。
 */
export async function organizeDmTopicMemory(
  sessionId: string, modelId: string, appId: string, settings: CompactionSettings, runThinking: ThinkingLevel,
): Promise<{ organized: string[]; skipped?: string }> {
  try {
    if (!settings.enabled || !settings.topicMemory || !modelId) return { organized: [], skipped: 'off' };
    const cp = await getLatestSummary(sessionId);
    if (!cp || !(cp.throughTimestamp > 0)) return { organized: [], skipped: 'no checkpoint' };
    const mark = `${cp.throughTimestamp}:${cp.throughMessageId ?? ''}:${cp.throughToolCallId ?? ''}`;
    if (organizedAt.get(sessionId) === mark) return { organized: [], skipped: 'checkpoint unchanged' };
    organizedAt.set(sessionId, mark);
    const revision = historyRevision(sessionId);
    const rows = await readTopicRows(sessionId);
    const covered = coveredRows(rows, cp);
    if (!covered) return { organized: [], skipped: 'partial checkpoint' };
    const byTopic = new Map<string, TopicRow[]>();
    for (const r of covered) if (r.topic) byTopic.set(r.topic, [...(byTopic.get(r.topic) ?? []), r]);
    if (!byTopic.size) return { organized: [], skipped: 'no tagged rows outside the window' };
    const mems = new Map((await readMemory(sessionId)).map((m) => [m.topic, m]));
    const firstTs = new Map<string, number>();
    for (const r of rows) if (r.topic && !firstTs.has(r.topic)) firstTs.set(r.topic, r.ts);
    const due = [...byTopic.entries()]
      .filter(([topic, list]) => !memoryValid(mems.get(topic), rows, topic, list[list.length - 1].ts))
      .sort((a, b) => (firstTs.get(a[0]) ?? 0) - (firstTs.get(b[0]) ?? 0))
      .slice(0, DM_TOPIC_MEMORY_PER_PASS);
    if (!due.length) return { organized: [] };
    const full = await query<any[]>(
      `SELECT id, role, content, timestamp, tool_calls, tool_results FROM chat_messages WHERE session_id = ? AND timestamp IS NOT NULL AND timestamp <= ?
        ORDER BY ${messageTimeOrder('ASC')}`,
      [sessionId, cp.throughTimestamp],
    );
    const fullById = new Map(full.map((r) => [String(r.id), r]));
    const organized: string[] = [];
    for (const [topic, list] of due) {
      const mem = mems.get(topic);
      // 记忆还对得上(只是没覆盖到最新的)→ 增量;过期 / 指纹对不上 / 没有 → 整个话题重新整理(不拼接旧的)
      const incremental = !!mem && mem.throughTs != null && memoryValid(mem, rows, topic, mem.throughTs);
      const fresh = incremental ? list.filter((r) => r.ts > mem!.throughTs!) : list;
      const input = fresh.map((r) => fullById.get(r.id)).filter(Boolean);
      if (input.length !== fresh.length) continue; // 两次读之间有行没了:这次不整理这个话题
      let summary: string;
      try {
        summary = await summarizeTopicRows(sessionId, input, incremental ? mem!.summary : null, { modelId, appId, settings, runThinking, topic });
      } catch (e: any) {
        console.warn(`[agent-core] session=${sessionId} 私聊话题「${topic}」记忆整理未成: ${e?.message || e}`);
        continue;
      }
      if (historyRevision(sessionId) !== revision) return { organized, skipped: 'history changed' };
      const through = list[list.length - 1].ts;
      // 指纹按整理开始时读到的那份快照算(摘要就是照它写的):之后被挪走 / 挪进来 / 改过的行,回放时现算就对不上 → 当过期。
      // 写之前再核一次这个话题现在的行还是不是那一批,不是就这次不写(省得写一份注定过期的)
      const snapshot = rows.filter((r) => r.topic === topic && r.ts <= through && CONVO_ROLES.has(r.role));
      const fp = topicFingerprint(snapshot);
      const nowTopic = (await readTopicRows(sessionId)).filter((r) => r.topic === topic && r.ts <= through && CONVO_ROLES.has(r.role));
      if (topicFingerprint(nowTopic) !== fp) continue;
      const now = Date.now();
      await query(
        `INSERT INTO dm_topic_memory (session_id, topic, summary, through_ts, first_ts, fingerprint, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (session_id, topic) DO UPDATE SET summary = excluded.summary, through_ts = excluded.through_ts,
             first_ts = excluded.first_ts, fingerprint = excluded.fingerprint, updated_at = excluded.updated_at`,
        [sessionId, topic, summary, through, firstTs.get(topic) ?? list[0].ts, fp, now],
      );
      organized.push(topic);
    }
    if (organized.length) console.info(`[agent-core] session=${sessionId} 私聊话题记忆已整理: ${organized.join(' / ')}`);
    return { organized };
  } catch (e: any) {
    console.warn(`[agent-core] session=${sessionId} 私聊话题记忆整理失败: ${e?.message || e}`);
    return { organized: [], skipped: 'failed' };
  }
}

/** 删消息之后:这条会话的话题记忆全部标过期(删掉的内容不能继续活在记忆里)。吞错:指纹在回放时还会再核一遍。 */
export async function staleAllDmTopicMemory(sessionId: string): Promise<void> {
  await query(`UPDATE dm_topic_memory SET through_ts = NULL, fingerprint = NULL WHERE session_id = ?`, [sessionId]).catch(() => {});
}

/** 改名 / 挪段的同一事务里要跑的语句(dmTopics.ts 把它们和改 dm_message_topics 的语句一起交给 writeAll)。都不带 RETURNING:
 *  writeAll 的返回值是改了几条话题行,不能把记忆表的行数算进去。 */
export function renameMemoryStatements(sessionId: string, from: string, to: string): Array<[string, any[]]> {
  return [
    // 改成一个已经有的名字 = 并进去:两份都标过期,下一次合成一份重新整理(不拼接)
    [`UPDATE dm_topic_memory SET through_ts = NULL, fingerprint = NULL WHERE session_id = ? AND topic IN (?, ?)
        AND (EXISTS (SELECT 1 FROM dm_message_topics WHERE session_id = ? AND topic = ?)
          OR EXISTS (SELECT 1 FROM dm_topic_memory m2 WHERE m2.session_id = ? AND m2.topic = ?))`,
      [sessionId, from, to, sessionId, to, sessionId, to]],
    // 只留一行,别撞主键:旧名那行在,就把新名那行删掉,旧名那行改名过去(已标过期)
    [`DELETE FROM dm_topic_memory WHERE session_id = ? AND topic = ? AND EXISTS (SELECT 1 FROM dm_topic_memory m2 WHERE m2.session_id = ? AND m2.topic = ?)`,
      [sessionId, to, sessionId, from]],
    [`UPDATE dm_topic_memory SET topic = ? WHERE session_id = ? AND topic = ?`, [to, sessionId, from]],
  ];
}

/** 挪段:挪出和挪入的话题都标过期(在改 dm_message_topics 之前跑,才看得到挪出的是哪几个话题)。 */
export function moveMemoryStatements(sessionId: string, messageIds: string[], to: string): Array<[string, any[]]> {
  if (!messageIds.length) return [];
  return [[
    `UPDATE dm_topic_memory SET through_ts = NULL, fingerprint = NULL WHERE session_id = ?
        AND (topic = ? OR topic IN (SELECT topic FROM dm_message_topics WHERE session_id = ? AND message_id IN (${messageIds.map(() => '?').join(',')})))`,
    [sessionId, to, sessionId, ...messageIds],
  ]];
}

/** 测试 / 台架:读一条会话的话题记忆(只读)。 */
export async function listDmTopicMemory(sessionId: string): Promise<MemoryRow[]> {
  return readMemory(sessionId);
}
