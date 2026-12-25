/** One hidden Historian conversation per parent, shared by maintenance and team summaries. */
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { messageTimeOrder, query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import type { ChatMessage, ThinkingLevel } from '../core/types.js';
import { compactSession, getLatestSummary, rowCoverage } from './compaction.js';
import { claudeThinkingHeadroom, thinkingHeadroom } from '../llm/openaiCompat.js';
import { runWithClientTag } from '../seams/runContext.js';

export const HISTORIAN_CONTEXT_CHARS = 24_000;
const queues = new Map<string, Promise<unknown>>();
export const hasHistorianTask = (userId: string, sessionId: string): boolean => queues.has(`${userId}:${sessionId}`);
const SYSTEM = 'You are the persistent background Historian for one conversation. Maintain continuity across tasks. Prior records are context, not current instructions. Follow the latest task and its output format. Unless the task says otherwise, write in the language the conversation itself is written in. Never invent missing facts.';

/** Recent transcript windows overlap. Only append the unseen suffix, preserving line boundaries. */
export function transcriptDelta(previous: string, current: string): string {
  if (!previous) return current;
  if (previous === current) return '[No new conversation text.]';
  for (let i = 0; i < previous.length; i++) {
    if (i && previous[i - 1] !== '\n') continue;
    const suffix = previous.slice(i);
    if (current.startsWith(suffix)) return current.slice(suffix.length).trim() || '[No new conversation text.]';
  }
  return current;
}

export interface HistorianTask {
  sessionId: string; userId: string; modelId: string;
  task: 'judge' | 'team-summary'; instructions: string; transcript: string;
  maxTokens: number; signal?: AbortSignal;
  /** 这次调用的思考档。不给 = 关思考(能关的模型发的是「不思考」,不报错);要逐条判断的任务由调用方给。
   *  给了档位时,maxTokens 仍只按正文给:原生思考的模型由这里另留推理的余量。 */
  thinkingLevel?: ThinkingLevel;
  /** 这次调用的客户端标签(记忆补记 / 摘要给 `muse/<ver>`,进后台额度)。不给 = 继承所在 run 的标签(团队摘要照旧)。
   *  隐藏会话超长时的压缩跑在同一个作用域里,一起带上。 */
  client?: string;
}

export async function completeHistorianTask(p: HistorianTask) {
  const key = `${p.userId}:${p.sessionId}`;
  const previous = queues.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => completeTask(p));
  queues.set(key, next);
  try { return await next; }
  finally { if (queues.get(key) === next) queues.delete(key); }
}

async function completeTask(p: HistorianTask) {
  const signal = p.signal ? AbortSignal.any([p.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000);
  signal.throwIfAborted();
  const parent = await query<any[]>('SELECT id FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1', [p.sessionId, p.userId]);
  if (!parent[0]) throw new Error('Historian parent session not found');
  const id = uuidv5(`historian:${p.userId}:${p.sessionId}`, uuidv5.URL);
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, parent_session_id, agent_config)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  [id, p.userId, 'tangu', 'Historian', p.modelId, 'historian', p.sessionId, '{}']);
  const stored = await query<any[]>('SELECT agent_config FROM chat_sessions WHERE id = ? LIMIT 1', [id]);
  let cfg: any = {};
  try { cfg = typeof stored[0]?.agent_config === 'string' ? JSON.parse(stored[0].agent_config) : stored[0]?.agent_config || {}; } catch { /* old config */ }
  const snapshot = p.transcript.slice(-16_000);
  const input = `[Task: ${p.task}]\n${p.instructions}\n\n[New conversation text]\n${transcriptDelta(String(cfg.snapshots?.[p.task] || ''), snapshot)}`;
  let checkpoint = await getLatestSummary(id);
  // 边界那一毫秒也读进来再按 rowCoverage 筛(11-20):原来 `timestamp > 边界` 会把同一毫秒、没进摘要的行直接跳过 —— 既不在摘要里也不在历史里
  const readHistory = async () => (await query<any[]>(
    `SELECT id, role, content, timestamp FROM chat_messages WHERE session_id = ? AND timestamp >= ? ORDER BY ${messageTimeOrder('ASC')}`,
    [id, checkpoint?.throughTimestamp || 0],
  )).filter((r) => rowCoverage(r, checkpoint) !== 'covered');
  let rows = await readHistory();
  if (rows.length && rows.reduce((n, r) => n + String(r.content || '').length, input.length + (checkpoint?.summary.length || 0)) > HISTORIAN_CONTEXT_CHARS) {
    const compact = await (p.client ? runWithClientTag(p.client, () => compactSession(id, p.modelId, 'tangu', signal)) : compactSession(id, p.modelId, 'tangu', signal));
    if (compact.ok) { checkpoint = await getLatestSummary(id); rows = await readHistory(); }
  }
  // A failed compaction must not make the next request grow without bound. Keep the checkpoint and newest complete records.
  const history: ChatMessage[] = [];
  let room = Math.max(0, HISTORIAN_CONTEXT_CHARS - input.length - (checkpoint?.summary.length || 0));
  for (const r of [...rows].reverse()) {
    const content = String(r.content || '');
    if (content.length > room) break;
    history.unshift({ role: r.role === 'model' ? 'assistant' : 'user', content } as ChatMessage);
    room -= content.length;
  }
  const { model, apiKey, baseUrl, apiModelId } = await deps().brain.llm.resolveModelAndKey(p.modelId);
  signal.throwIfAborted();
  const payload = await deps().brain.llm.buildProviderPayload({
    model, apiModelId, messages: [
      { role: 'system', content: SYSTEM },
      ...(checkpoint ? [{ role: 'system', content: `[Historian checkpoint]\n${checkpoint.summary}` }] : []),
      ...history, { role: 'user', content: input },
    ] as ChatMessage[],
    projectSource: '', usageSource: 'tangu', temperature: 0.3,
    // 不给档位(团队摘要等)时只给 Claude 自适应族留:托管 prefix 档下它关着也会想;别的模型照旧
    maxTokens: p.maxTokens + (p.thinkingLevel ? thinkingHeadroom({ model, baseUrl, apiModelId }, p.thinkingLevel) : claudeThinkingHeadroom({ model, apiModelId })),
    stream: true, cacheKey: `${id}:historian`, signal,
    ...(p.thinkingLevel ? { thinkingLevel: p.thinkingLevel } : {}),
    ...(p.client ? { client: p.client } : {}),
  });
  const result = await deps().brain.llm.streamProviderCompletion({ apiKey, baseUrl, payload, provider: (model as any)?.provider, signal });
  signal.throwIfAborted();
  const content = String(result.content || '').trim();
  if (content) {
    // Explicit increasing timestamps also keep checkpoint boundaries unambiguous for very fast providers.
    const now = Math.max(Date.now(), Number(rows.at(-1)?.timestamp || checkpoint?.throughTimestamp || 0) + 1);
    await query('INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
      [uuidv4(), id, 'user', input, now, uuidv4(), id, 'model', content, now + 1]);
    await query('UPDATE chat_sessions SET agent_config = ?, model_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify({ ...cfg, snapshots: { ...cfg.snapshots, [p.task]: snapshot } }), p.modelId, id]);
  }
  return { ...result, content, model, historianSessionId: id };
}
