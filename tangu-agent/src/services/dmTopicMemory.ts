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
import { deps } from '../seams/runtime.js';
import type { ChatMessage, ThinkingLevel } from '../core/types.js';

/** 一次整理最多调几次摘要模型(每个话题至少一次,大话题分段各算一次)。 */
export const DM_TOPIC_MEMORY_CALLS_PER_PASS = 3;
/** 目录里每个话题的一句话(记忆的第一行)最多几个字。 */
const GIST_MAX = 160;
/** 话题段(目录 + 当前话题的记忆)超过这么多字就整段走老路:别让它挤掉窗口、撞上下文硬墙(Codex 12-19 #10)。 */
const SEGMENT_MAX_CHARS = 32_000;

interface TopicRow {
  id: string; role: string; ts: number; topic: string | null; ver: string;
  /** 机器行(12-19 用户定 B):带 origin 的主动消息 / 通知、`<` 开头的回报,以及这种行引起的那一轮里模型的回复(打标器从不给它们打标)。 */
  machine: boolean;
}
interface MemoryRow {
  topic: string; summary: string; throughTs: number | null; firstTs: number; fingerprint: string | null;
  /** 这份记忆实际总结了哪些消息(id)。回放要求它和「现在被线性检查点覆盖的这个话题的行」一模一样。 */
  rowIds: string[];
}

const CONVO_ROLES = new Set(['user', 'assistant', 'model']);

/** 一组消息的指纹:id + 行版本(SQLite history_version / PG xmin,改任何一列都变)+ 正文长度。顺序无关。 */
export function topicFingerprint(rows: Array<Pick<TopicRow, 'id' | 'ver'>>): string {
  const parts = rows.map((r) => `${r.id}:${r.ver}`).sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32);
}

const verSql = (): string => getDbType() === 'sqlite' ? `CAST(COALESCE(m.history_version, 0) AS TEXT)` : `CAST(m.xmin AS TEXT)`;
const TOPIC_ROWS_SQL = (): string =>
  `SELECT m.id, m.role, m.timestamp, t.topic, ${verSql()} AS hv, LENGTH(COALESCE(m.content, '')) AS len,
          CASE WHEN m.role = 'user' AND COALESCE(m.content, '') LIKE '<%' THEN 1
               WHEN m.role IN ('model', 'assistant') AND COALESCE(m.origin, '') <> '' THEN 1 ELSE 0 END AS mach
     FROM chat_messages m LEFT JOIN dm_message_topics t ON t.message_id = m.id AND t.session_id = m.session_id
    WHERE m.session_id = ? AND m.timestamp IS NOT NULL
    ORDER BY ${messageTimeOrder('ASC').replace(/\b(timestamp|rowid)\b/g, 'm.$1')}`;

function toTopicRows(rows: any[]): TopicRow[] {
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

/** 这条会话所有带时间的消息(时间正序)+ 话题名。读失败向上抛(调用方当「不知道」)。 */
async function readTopicRows(sessionId: string): Promise<TopicRow[]> {
  return toTopicRows(await query<any[]>(TOPIC_ROWS_SQL(), [sessionId]));
}

function parseIds(v: unknown): string[] {
  try { const a = JSON.parse(String(v ?? '')); return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}
function toMemory(r: any): MemoryRow {
  return {
    topic: String(r.topic), summary: String(r.summary ?? ''),
    throughTs: r.through_ts == null ? null : Number(r.through_ts), firstTs: Number(r.first_ts) || 0,
    fingerprint: r.fingerprint == null ? null : String(r.fingerprint), rowIds: parseIds(r.row_ids),
  };
}
const MEMORY_SQL = `SELECT topic, summary, through_ts, first_ts, fingerprint, row_ids FROM dm_topic_memory WHERE session_id = ?`;
async function readMemory(sessionId: string): Promise<MemoryRow[]> {
  return (await query<any[]>(MEMORY_SQL, [sessionId])).map(toMemory);
}

/** 线性检查点整行覆盖的对话行(rowCoverage 同一把尺,含同毫秒邻行);有行内切点(partial)→ null(不整理、不回放话题段)。 */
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

/** 记忆总结过的那批行现在还在、还归这个话题、版本没变(没被删 / 挪 / 改)。 */
function memoryIntact(mem: MemoryRow | undefined, rows: TopicRow[], topic: string): mem is MemoryRow {
  if (!mem || mem.throughTs == null || !mem.fingerprint || !mem.summary.trim() || !mem.rowIds.length) return false;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const mine = mem.rowIds.map((id) => byId.get(id));
  if (mine.some((r) => !r || r.topic !== topic)) return false;
  return topicFingerprint(mine as TopicRow[]) === mem.fingerprint;
}
/** 回放能用:完好,而且总结的正好是现在被覆盖的这个话题的那批行(不多不少:多了是检查点退回去了,少了是有行没进记忆)。 */
function memoryCovers(mem: MemoryRow | undefined, rows: TopicRow[], topic: string, covered: TopicRow[]): boolean {
  if (!memoryIntact(mem, rows, topic)) return false;
  const want = new Set(covered.filter((r) => r.topic === topic).map((r) => r.id));
  return want.size === mem.rowIds.length && mem.rowIds.every((id) => want.has(id));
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
 * windowFirstId = 回放窗口的第一行:它之前的每一行都必须被线性检查点覆盖(否则那段本来就是缺口,话题路不能把缺口藏起来,Codex 12-19 #3)。
 * 当前话题 = 这一轮之前最后一条已打标的消息的话题(12-19 用户定)。
 */
export async function planDmTopicReplay(
  sessionId: string, cp: Checkpoint | null, currentUserMessageId?: string, windowFirstId?: string,
): Promise<DmTopicReplay | { reason: string }> {
  try {
    if (!cp || !(cp.throughTimestamp > 0)) return { reason: 'no checkpoint' };
    const rows = await readTopicRows(sessionId);
    const covered = coveredRows(rows, cp);
    if (!covered) return { reason: 'partial checkpoint' };
    if (windowFirstId) {
      const at = rows.findIndex((r) => r.id === windowFirstId);
      if (at < 0) return { reason: 'window start not found' };
      const coveredIds = new Set(covered.map((r) => r.id));
      if (rows.slice(0, at).some((r) => CONVO_ROLES.has(r.role) && !coveredIds.has(r.id))) return { reason: 'gap before the window' };
    }
    if (!covered.length) return { reason: 'nothing outside the window' };
    if (!covered.some((r) => r.topic)) return { reason: 'no topics outside the window' };
    // 没分话题的对话行(功能上线前的、判官还没打标的)→ 走老路;机器行不挡(12-19 用户定 B),只进线性摘要、话题段里注一句
    if (covered.some((r) => !r.topic && !r.machine)) return { reason: 'untagged rows outside the window' };
    const machineOnly = covered.filter((r) => !r.topic && r.machine).length;
    const topics = [...new Set(covered.filter((r) => r.topic).map((r) => r.topic!))];
    const mems = new Map((await readMemory(sessionId)).map((m) => [m.topic, m]));
    for (const topic of topics) {
      if (!memoryCovers(mems.get(topic), rows, topic, covered)) return { reason: mems.has(topic) ? 'stale topic memory' : 'topic not organized' };
    }
    const ordered = topics.map((t) => mems.get(t)!).sort((a, b) => a.firstTs - b.firstTs || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
    // 只看这一轮那条消息之前的行(排队的插话、后面已打标的轮次不算)
    let currentTopic: string | undefined;
    for (const r of rows) { if (r.id === currentUserMessageId) break; if (r.topic) currentTopic = r.topic; }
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
    const current = mem && topics.includes(mem.topic)
      ? { role: 'system', content: `## Memory of the current topic: ${mem.topic}\n${mem.summary}` } as ChatMessage
      : undefined;
    if (String(directory.content).length + String(current?.content ?? '').length > SEGMENT_MAX_CHARS) return { reason: 'topic segment too large' };
    return { directory, ...(current ? { current } : {}), topics: ordered.map((m) => m.topic), ...(currentTopic ? { currentTopic } : {}) };
  } catch (e: any) {
    return { reason: `read failed: ${e?.message || e}` };
  }
}

/** 同一会话上一次整理完的线性检查点(进程内);检查点没前进就不整理(前缀不碎、花费有上限)。 */
const organizedAt = new Map<string, string>();
/** 正在整理的会话:同一会话不并发整理(旧任务不覆盖新任务)。 */
const organizing = new Set<string>();
/** 上一次整理没成的话题(进程内):下一次排到后面,别让一个老失败的大话题一直占着名额(Codex 12-19 #13)。 */
const failedTopics = new Map<string, Set<string>>();
/** 用户改名 / 挪段 / 删消息的进程内版本号:整理提交前复核,变了就不写(别把用户刚标的过期又写回有效)。 */
const userEdits = new Map<string, number>();
export function noteDmTopicEdit(sessionId: string): void { userEdits.set(sessionId, (userEdits.get(sessionId) ?? 0) + 1); }
export function __resetDmTopicMemoryForTests(): void { organizedAt.clear(); organizing.clear(); failedTopics.clear(); userEdits.clear(); }

/**
 * 线性检查点前进之后,把窗口外这一截按话题整理进 dm_topic_memory。run 收尾、checkpointRowsOutsideWindow 之后调用。
 * 绝不抛;任何一步读失败 = 这次不整理、不写(下一轮照老路回放),也不记「整理过」,下一轮再试。
 * stillOn:开始和每次提交前再问一次开关(用户可能刚在设置里关掉)。
 */
export async function organizeDmTopicMemory(
  sessionId: string, modelId: string, appId: string, settings: CompactionSettings, runThinking: ThinkingLevel,
  stillOn: () => boolean = () => true,
): Promise<{ organized: string[]; skipped?: string }> {
  if (!settings.enabled || !settings.topicMemory || !modelId || !stillOn()) return { organized: [], skipped: 'off' };
  if (organizing.has(sessionId)) return { organized: [], skipped: 'busy' };
  organizing.add(sessionId);
  try {
    const cp = await getLatestSummary(sessionId);
    if (!cp || !(cp.throughTimestamp > 0)) return { organized: [], skipped: 'no checkpoint' };
    const mark = `${cp.throughTimestamp}:${cp.throughMessageId ?? ''}:${cp.throughToolCallId ?? ''}:${(cp.throughPeerIds ?? []).join(',')}`;
    if (organizedAt.get(sessionId) === mark) return { organized: [], skipped: 'checkpoint unchanged' };
    const revision = historyRevision(sessionId);
    const edits = userEdits.get(sessionId) ?? 0;
    const rows = await readTopicRows(sessionId);
    const covered = coveredRows(rows, cp);
    if (!covered) { organizedAt.set(sessionId, mark); return { organized: [], skipped: 'partial checkpoint' }; }
    // 回放反正要退回老路的(窗口外有没分话题的对话行)→ 这次不花钱整理
    if (covered.some((r) => !r.topic && !r.machine)) { organizedAt.set(sessionId, mark); return { organized: [], skipped: 'untagged rows outside the window' }; }
    const byTopic = new Map<string, TopicRow[]>();
    for (const r of covered) if (r.topic) { const l = byTopic.get(r.topic); if (l) l.push(r); else byTopic.set(r.topic, [r]); }
    const mems = new Map((await readMemory(sessionId)).map((m) => [m.topic, m]));
    organizedAt.set(sessionId, mark); // 读都成了:这个检查点算整理过(下面个别话题摘要失败也不在同一检查点上反复花钱)
    if (!byTopic.size) return { organized: [], skipped: 'no tagged rows outside the window' };
    const firstTs = new Map<string, number>();
    for (const r of rows) if (r.topic && !firstTs.has(r.topic)) firstTs.set(r.topic, r.ts);
    const failed = failedTopics.get(sessionId) ?? new Set<string>();
    const due = [...byTopic.entries()]
      .filter(([topic]) => !memoryCovers(mems.get(topic), rows, topic, covered))
      .sort((a, b) => Number(failed.has(a[0])) - Number(failed.has(b[0])) || (firstTs.get(a[0]) ?? 0) - (firstTs.get(b[0]) ?? 0));
    if (!due.length) return { organized: [] };
    const organized: string[] = [];
    let calls = DM_TOPIC_MEMORY_CALLS_PER_PASS;
    for (const [topic, list] of due) {
      if (calls <= 0 || !stillOn()) break;
      const mem = mems.get(topic);
      // 记忆完好、总结的那批都还在覆盖区里 → 增量(只喂新进来的);否则整个话题重新整理(不拼接旧的)
      const listIds = new Set(list.map((r) => r.id));
      const incremental = memoryIntact(mem, rows, topic) && mem.rowIds.every((id) => listIds.has(id));
      const done = new Set(incremental ? mem!.rowIds : []);
      const fresh = list.filter((r) => !done.has(r.id));
      if (!fresh.length) continue;
      const input = await query<any[]>(
        `SELECT id, role, content, timestamp, tool_calls, tool_results FROM chat_messages WHERE session_id = ? AND id IN (${fresh.map(() => '?').join(',')})
          ORDER BY ${messageTimeOrder('ASC')}`,
        [sessionId, ...fresh.map((r) => r.id)],
      );
      if (input.length !== fresh.length) continue; // 两次读之间有行没了:这次不整理这个话题
      let result: { summary: string; calls: number };
      try {
        result = await summarizeTopicRows(sessionId, input, incremental ? mem!.summary : null, { modelId, appId, settings, runThinking, topic, maxCalls: calls });
      } catch (e: any) {
        calls -= Number(e?.calls) || 1;
        failed.add(topic); failedTopics.set(sessionId, failed);
        console.warn(`[agent-core] session=${sessionId} 私聊话题「${topic}」记忆整理未成: ${e?.message || e}`);
        continue;
      }
      calls -= result.calls;
      // 指纹 = 整理开始时读到的那批行(摘要就是照它写的)的版本;提交时在同一事务里复核这批行现在还是这个样子
      const summarized = list; // 增量时 = 旧记忆那批 + 新喂的;整个重整时 = 全部
      const fp = topicFingerprint(summarized);
      const ids = summarized.map((r) => r.id);
      const through = list[list.length - 1].ts;
      const ok = commitTopicMemory(sessionId, topic, {
        summary: result.summary, through, firstTs: firstTs.get(topic) ?? list[0].ts, fp, ids,
        still: () => stillOn() && historyRevision(sessionId) === revision && (userEdits.get(sessionId) ?? 0) === edits,
      });
      if (!(await ok)) continue;
      failed.delete(topic);
      organized.push(topic);
    }
    if (organized.length) console.info(`[agent-core] session=${sessionId} 私聊话题记忆已整理: ${organized.join(' / ')}`);
    return { organized };
  } catch (e: any) {
    console.warn(`[agent-core] session=${sessionId} 私聊话题记忆整理失败: ${e?.message || e}`);
    return { organized: [], skipped: 'failed' };
  } finally {
    organizing.delete(sessionId);
  }
}

/**
 * 写一份话题记忆:先复核(开关还开着、历史没删改、用户没改名挪段、这批行现在的版本和话题跟整理时一样),再 UPSERT。
 * 本机 SQLite 走同步事务:复核和写入之间没有别的 JS 能插进来。没有同步事务的宿主(PG)按顺序做,回放时还会再核指纹。
 */
async function commitTopicMemory(
  sessionId: string, topic: string,
  m: { summary: string; through: number; firstTs: number; fp: string; ids: string[]; still: () => boolean },
): Promise<boolean> {
  const upsert: [string, any[]] = [
    `INSERT INTO dm_topic_memory (session_id, topic, summary, through_ts, first_ts, fingerprint, row_ids, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (session_id, topic) DO UPDATE SET summary = excluded.summary, through_ts = excluded.through_ts,
         first_ts = excluded.first_ts, fingerprint = excluded.fingerprint, row_ids = excluded.row_ids, updated_at = excluded.updated_at`,
    [sessionId, topic, m.summary, m.through, m.firstTs, m.fp, JSON.stringify(m.ids), Date.now()],
  ];
  const unchanged = (raw: any[]): boolean => {
    const byId = new Map(toTopicRows(raw).map((r) => [r.id, r]));
    const now = m.ids.map((id) => byId.get(id));
    return now.every((r) => r && r.topic === topic) && topicFingerprint(now as TopicRow[]) === m.fp;
  };
  const host = deps().host;
  if (host.transactionSync) {
    return host.transactionSync((run) => {
      if (!m.still() || !unchanged(run(TOPIC_ROWS_SQL(), [sessionId]))) return false;
      run(upsert[0], upsert[1]);
      return true;
    });
  }
  if (!m.still() || !unchanged(await query<any[]>(TOPIC_ROWS_SQL(), [sessionId]))) return false;
  await query(upsert[0], upsert[1]);
  return m.still();
}

/** 删消息之后:这条会话的话题记忆全部标过期(删掉的内容不能继续活在记忆里)。吞错:指纹在回放时还会再核一遍。 */
export async function staleAllDmTopicMemory(sessionId: string): Promise<void> {
  noteDmTopicEdit(sessionId);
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
