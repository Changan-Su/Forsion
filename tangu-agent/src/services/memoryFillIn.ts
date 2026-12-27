/**
 * 卜算子补记的轮次游标(12-04 方案 B「史官退场」,docs/ToBeImproved/记忆体系与后台整理方案_2026-12-04 第五节)。
 *
 * 「没记的轮数」= 上一次补记、或上一次主模型**成功**的 remember 增 / 改 / 删之后,完成了几轮(1 轮 = 1 个 done run)。
 * 主模型会调记忆工具,轮数就一直被刷新,补记基本不跑;不调的模型,每 everyRounds 个没记的轮次被补一次。
 * 这和摘要用的「总轮数取余」(isRoundDue)是两套数法,互不影响。
 *
 * 全部从库里现算,不另存计数器(照 sessionCalledTool 的做法):
 *   - 轮的先后:先按 created_at 的时刻(PostgreSQL 驱动给 Date、SQLite 给整秒字符串,统一折成毫秒比,别按字符串比:
 *     String(Date) 以星期名开头),同一秒里再按 run 的第一条非流式事件的自增 id(agent_run_events.id 两方言都单调;
 *     取第一条而不是最后一条:晚到的事件(异步落的标题帧)不会把旧轮排到新轮后面,保留期删的流式帧也不参与),
 *     没有事件(还在排队)的排在同一秒的最后,再按 id。
 *   - 主模型记没记:那一轮的 tool_result 事件里 remember 的回执(rememberWriteSucceeded;查不算、出错不算)。
 *     事件表的保留期只删流式帧(runEventRetention),tool_result 一直在。
 *   - 补记:special_agent_log 里的 memory_fillin 行,detail 记着它补的是哪一轮(`run:<id>`)。只在补记真跑完时写,
 *     锁忙 / 地板 / 调用失败都不写,下一轮自然再来。
 * 记过的那一轮本身算 0(锚在 run 上,不锚在消息时间上:那一轮的 done 落在工具调用之后)。
 */
import { query } from '../core/db.js';
import { rememberWriteSucceeded } from '../tools/builtin/memoryLog.js';

/** special_agent_log 里补记跑完的那一行(agent 仍记 'historian':活动流 / 工作视图按它读,第 2 步设置页改名时一起换)。 */
export const FILLIN_ACTION = 'memory_fillin';
export const fillInDetail = (runId: string, note: string): string => `run:${runId} ${note}`.trim();
const runOfDetail = (detail: unknown): string => /^run:([^\s]+)/.exec(String(detail || ''))?.[1] || '';

export interface FillInCursor {
  /** 完成的轮数(done run 数),摘要的节奏按它数。 */
  rounds: number;
  /** 没记的轮数:上一次补记或主模型成功记过之后完成的轮数。 */
  sinceRounds: number;
  /** 最近完成的那一轮里主模型自己记过(信号轮据此不加评)。 */
  rememberedThisRound: boolean;
  /** 最近完成的那一轮;补记标记记它。 */
  lastDoneRunId?: string;
}

const parse = (v: unknown): any => {
  if (v && typeof v === 'object') return v;
  try { return JSON.parse(String(v ?? '')); } catch { return null; }
};

/** 这个会话里哪些 run 有一次成功的 remember 增 / 改 / 删。 */
async function runsThatRemembered(sessionId: string): Promise<Set<string>> {
  const rows = await query<any[]>(
    `SELECT e.run_id, e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
      WHERE r.session_id = ? AND e.type = 'tool_result' AND LOWER(CAST(e.payload AS TEXT)) LIKE ?`,
    [sessionId, '%remember%'],
  );
  const hit = new Set<string>();
  for (const row of rows) {
    const p = parse(row.payload);
    if (p && p.name === 'remember' && p.isError !== true && !p.parked && rememberWriteSucceeded(p.result)) hit.add(String(row.run_id));
  }
  return hit;
}

/** created_at 折成毫秒:PostgreSQL 驱动给 Date,SQLite 给「YYYY-MM-DD HH:MM:SS」。同一个库里口径一致,只拿来比先后。 */
export function timeMs(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  const t = Date.parse(String(v ?? '').trim().replace(' ', 'T'));
  return Number.isFinite(t) ? t : 0;
}

/** 一个会话里 run 的先后(补记游标与起标题共用)。行里要有 id / created_at / first_ev(第一条非流式事件的 id)。 */
export const RUN_FIRST_EVENT_SQL = `(SELECT MIN(e.id) FROM agent_run_events e WHERE e.run_id = r.id AND e.type NOT IN ('token', 'reasoning', 'tool_stream')) AS first_ev`;
export function byRunOrder(a: any, b: any): number {
  const ev = (r: any): number => (r.first_ev == null ? Number.MAX_SAFE_INTEGER : Number(r.first_ev));
  return timeMs(a.created_at) - timeMs(b.created_at) || ev(a) - ev(b) || String(a.id).localeCompare(String(b.id));
}

/** 触发维护的那一轮用的模型和标签(后台模型的额度用完时改用它,memoryQuotaFallback.ts);runId 不给 = 最近的一轮。
 *  那一轮自己换过后备模型(额度接力)的,以换过去的为准:原来那个已经用完了。
 *  它之后又来了一轮、选的是别的模型 → null:手上的内容可能已经带着新一轮的话,不发给用户刚换掉的模型;反过来也不抢用新选的。 */
export async function conversationRoute(sessionId: string, runId?: string): Promise<{ modelId: string; client?: string } | null> {
  const rows = await query<any[]>(
    `SELECT r.id, r.model_id, r.input, r.created_at, ${RUN_FIRST_EVENT_SQL} FROM agent_runs r WHERE r.session_id = ?`,
    [sessionId],
  );
  rows.sort(byRunOrder);
  const at = runId ? rows.findIndex((r) => String(r.id) === runId) : rows.length - 1;
  const run = rows[at];
  if (!run || rows.slice(at + 1).some((r) => String(r.model_id) !== String(run.model_id))) return null;
  const { relayedTo } = await import('./museQuota.js');
  const modelId = (await relayedTo(String(run.id))) || String(run.model_id || '');
  const client = parse(run.input)?.client;
  return modelId ? { modelId, ...(typeof client === 'string' && client && { client }) } : null;
}

export async function fillInCursor(sessionId: string): Promise<FillInCursor> {
  const runs = await query<any[]>(
    `SELECT r.id, r.status, r.created_at, ${RUN_FIRST_EVENT_SQL} FROM agent_runs r WHERE r.session_id = ?`,
    [sessionId],
  );
  runs.sort(byRunOrder);
  const pos = new Map<string, number>(runs.map((r, i) => [String(r.id), i]));
  const remembered = await runsThatRemembered(sessionId);
  const marks = await query<any[]>(
    `SELECT detail FROM special_agent_log WHERE session_ref = ? AND agent = 'historian' AND action = ?`,
    [sessionId, FILLIN_ACTION],
  );
  let reset = -1;
  for (const id of remembered) reset = Math.max(reset, pos.get(id) ?? -1);
  for (const m of marks) reset = Math.max(reset, pos.get(runOfDetail(m.detail)) ?? -1);
  const done = runs.filter((r) => r.status === 'done');
  const last = done.at(-1);
  return {
    rounds: done.length,
    sinceRounds: runs.slice(reset + 1).filter((r) => r.status === 'done').length,
    rememberedThisRound: !!last && remembered.has(String(last.id)),
    lastDoneRunId: last ? String(last.id) : undefined,
  };
}

/**
 * 纯判定:这一轮补不补。第 1 轮也看(沿用「首轮必触发」;主模型第 1 轮自己记过 → since 0 → 不补);
 * 之后没记的轮数够 every 就补。
 */
export function fillInDue(c: Pick<FillInCursor, 'rounds' | 'sinceRounds'>, every: number): boolean {
  if (c.sinceRounds < 1) return false;
  if (c.rounds === 1) return true;
  return c.sinceRounds >= Math.max(1, Math.floor(every) || 1);
}
