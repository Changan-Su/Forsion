/**
 * 进程内事件总线：每个 run 一个 EventEmitter。
 * 每轮首次发布先异步读库，之后在本进程内按发布顺序分配序号并立即通知订阅方。
 * 合批只改变写入时机，每帧一行。终稿直接来自完整回答，不从这些帧重建。
 */
import { EventEmitter } from 'events';
import { bindAccount, isMultiAccount } from '../core/accountScope.js';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { historyRevision } from './historyRevision.js';
import { isProcessExiting } from './runProgress.js';

export interface AgentEvent {
  /** 正常从 1 起。0 只用于读不到序号时通知本进程的订阅方收尾，不写库。 */
  seq: number;
  type: string;
  payload: any;
}

const emitters = new Map<string, EventEmitter>();
type Counter = {
  seq: number;
  mode: 'single' | 'shared' | 'batch';
  assistantMessageId: string | null;
  sessionId?: string;
  revision?: number;
};
const seqCounters = new Map<string, Counter>();
const seedPromises = new Map<string, Promise<Counter | null>>();
const writeChains = new Map<string, { tail: Promise<void>; batched: boolean }>();
const INSERT_EVENT = `INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT (run_id, seq) DO NOTHING`;
// 同一请求重建时会复用运行 ID，助手消息 ID 会变。批量和逐条回退都要在插入时核对两者。
const INSERT_LOCAL = `INSERT INTO agent_run_events (run_id, seq, type, payload, created_at)
         SELECT ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP) FROM agent_runs WHERE id = ? AND assistant_message_id IS ?
         ON CONFLICT (run_id, seq) DO NOTHING`;
const STREAM_TYPES = new Set(['token', 'reasoning', 'tool_stream']);
const FLUSH_MS = 50;
const BATCH_SIZE = 64;
type EventRow = { seq: number; type: string; createdAt: string | null; json?: string };
const pending = new Map<string, { rows: EventRow[]; flush: () => void }>();

function getEmitter(runId: string): EventEmitter {
  let e = emitters.get(runId);
  if (!e) {
    e = new EventEmitter();
    e.setMaxListeners(0);
    emitters.set(runId, e);
  }
  return e;
}

function seedSeq(runId: string, previous?: Counter): Promise<Counter | null> {
  let p = seedPromises.get(runId);
  if (!p) {
    // 只有清理后丢了计数器才要等最后一批提交。核对会话变更时，同一轮沿用已发布的序号。
    const tail = previous ? undefined : writeChains.get(runId)?.tail;
    // 个人文件库可由桌面和终端同时打开，另一进程无法冲刷这里的队列。多账号库由同一引擎服务。
    const sqlite = !!deps().host.transactionSync;
    const enabled = sqlite && process.env.TANGU_EVENT_BATCH !== '0';
    const local = enabled && !isMultiAccount() ? ", (SELECT file = '' FROM pragma_database_list WHERE name = 'main') AS in_memory" : '';
    const max = 'SELECT COALESCE(MAX(seq), 0) AS m FROM agent_run_events WHERE run_id = ?';
    const read = () => sqlite
      ? query<any[]>(`SELECT e.m, r.session_id, r.assistant_message_id${local}
          FROM (${max}) e LEFT JOIN agent_runs r ON r.id = ?`, [runId, runId])
      : query<any[]>(max, [runId]);
    p = (tail ? tail.then(read) : read())
      .then((rows): Counter => {
        const value = rows?.[0]?.m;
        if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid event sequence');
        const { session_id: sessionId, assistant_message_id: assistantMessageId, in_memory: inMemory } = rows[0];
        // 删除后还可能收到迟到的帧。保留旧标识和旧版本号，不能把它们认作下一轮的首帧。
        if (previous && !sessionId) return previous;
        const revision = sessionId ? historyRevision(sessionId) : undefined;
        if (previous && previous.assistantMessageId === assistantMessageId) {
          previous.revision = revision;
          return previous;
        }
        const canBatch = typeof assistantMessageId === 'string' && assistantMessageId.trim().length > 0 && (isMultiAccount() || inMemory === 1);
        const mode = !enabled ? 'single' : canBatch ? 'batch' : 'shared';
        return { seq: Number(value), mode, assistantMessageId: assistantMessageId ?? null, sessionId, revision };
      })
      .catch((err) => {
        console.error(`[agent-core] read event sequence failed run=${runId}:`, err);
        return null;
      });
    seedPromises.set(runId, p);
  }
  return p;
}

export function subscribe(runId: string, listener: (ev: AgentEvent) => void): () => void {
  const e = getEmitter(runId);
  e.on('event', listener);
  return () => e.off('event', listener);
}

/** 返回本地分配的序号。远程上报或无法确认本地序号时返回 0。 */
export function publish(runId: string, type: string, payload: any): Promise<number> {
  return deps().state.appendEvent(runId, type, payload);
}

/** 立即冲刷，等待调用时已发布的事件结束写入或上报。单行写失败只记录日志。 */
export function drain(runId: string): Promise<void> {
  return deps().state.drain(runId);
}

function enqueueWrite(runId: string, events: EventRow[] | EventRow | AgentEvent, assistantMessageId: string | null): Promise<void> {
  const prev = writeChains.get(runId);
  const next = (prev?.tail ?? Promise.resolve()).then(async () => {
    const host = deps().host;
    const sql = host.transactionSync ? INSERT_LOCAL : INSERT_EVENT;
    const params = (e: EventRow | AgentEvent) => {
      const values = [runId, e.seq, e.type, 'createdAt' in e ? e.json : JSON.stringify(e.payload ?? null)];
      return host.transactionSync ? [...values, 'createdAt' in e ? e.createdAt : null, runId, assistantMessageId] : values;
    };
    const rows = Array.isArray(events) ? events.filter(e => e.json !== undefined) : [events];
    if (!rows.length) return;
    if (Array.isArray(events) && host.transactionSync) {
      try {
        host.transactionSync(run => {
          for (const event of rows) run(sql, params(event));
        });
        return;
      } catch {
        // 单行失败不能挡住后面的帧。
      }
    }
    for (const event of rows) {
      try {
        await host.query(sql, params(event));
      } catch (err) {
        console.error(`[agent-core] persist event failed run=${runId} seq=${event.seq}:`, err);
      }
    }
  });
  writeChains.set(runId, { tail: next, batched: Array.isArray(events) || !!prev?.batched });
  void next.then(() => {
    if (writeChains.get(runId)?.tail === next) writeChains.delete(runId);
  });
  return next;
}

function bufferFrame(runId: string, row: EventRow, assistantMessageId: string | null): void {
  let batch = pending.get(runId);
  if (!batch) {
    const rows: EventRow[] = [];
    // 退出和续播可能从发布者的账号上下文之外触发冲刷。
    const flush = bindAccount(() => {
      clearTimeout(timer);
      pending.delete(runId);
      enqueueWrite(runId, rows, assistantMessageId);
    });
    const timer = setTimeout(flush, FLUSH_MS);
    batch = { rows, flush };
    pending.set(runId, batch);
  }
  batch.rows.push(row);
  if (batch.rows.length >= BATCH_SIZE) batch.flush();
}

// 桌面 MCP 的首条事件就是审批卡。读号失败时，只有数据库确认运行存在且没有历史，才能发出序号 1。
function insertFirstApproval(runId: string, payload: unknown): boolean {
  const { host } = deps();
  if (!host.transactionSync) return false;
  try {
    const rows = host.transactionSync(run => run(
      `INSERT INTO agent_run_events (run_id, seq, type, payload)
       SELECT id, 1, 'approval_request', ? FROM agent_runs
       WHERE id = ? AND NOT EXISTS (SELECT 1 FROM agent_run_events WHERE run_id = agent_runs.id)
       RETURNING seq`, [JSON.stringify(payload ?? null), runId],
    ));
    return rows[0]?.seq === 1;
  } catch (err) {
    console.error(`[agent-core] persist first approval failed run=${runId}:`, err);
    return false;
  }
}

/** 并发的首次发布共用一次读取。 */
export async function appendEventLocal(runId: string, type: string, payload: any): Promise<number> {
  let counter = seqCounters.get(runId);
  // 删除后再用同一请求键创建运行时，旧批次仍按原助手消息写，新运行重新读号。
  if (!counter || (counter.sessionId && counter.revision !== historyRevision(counter.sessionId))) {
    if (counter) {
      pending.get(runId)?.flush();
      seqCounters.delete(runId);
    }
    const seed = seedSeq(runId, counter);
    const base = await seed;
    if (seedPromises.get(runId) === seed) seedPromises.delete(runId);
    if (!base) {
      if (!counter && type === 'approval_request' && insertFirstApproval(runId, payload)) {
        getEmitter(runId).emit('event', { seq: 1, type, payload });
        return 1;
      }
      if (type === 'done' || type === 'error') getEmitter(runId).emit('event', { seq: 0, type, payload });
      return 0;
    }
    counter = base;
    seqCounters.set(runId, counter);
  }
  const seq = ++counter.seq;
  const stream = STREAM_TYPES.has(type === 'subagent' ? payload?.phase : type);
  // 回调内就能续播或发布下一帧。先占好顺序，回调返回时取载荷，写链最早在下一个微任务执行。
  const row: EventRow | undefined = stream && deps().host.transactionSync ? { seq, type, createdAt: null } : undefined;
  const batch = counter.mode === 'batch' && !isProcessExiting();
  if (row && batch) {
    row.createdAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
    bufferFrame(runId, row, counter.assistantMessageId);
  } else {
    pending.get(runId)?.flush();
  }
  getEmitter(runId).emit('event', { seq, type, payload } as AgentEvent);
  if (row) {
    try {
      row.json = JSON.stringify(payload ?? null) ?? 'null';
    } catch (err) {
      console.error(`[agent-core] persist event failed run=${runId} seq=${seq}:`, err);
      return seq;
    }
    if (batch) return seq;
  }
  const write = enqueueWrite(runId, row ?? { seq, type, payload }, counter.assistantMessageId);
  if (row && counter.mode === 'shared') await write;
  return seq;
}

/** 逐条写的宿主可以在写入等锁时读取已提交的历史。 */
export function hasLocalBatch(runId: string): boolean {
  return pending.has(runId) || !!writeChains.get(runId)?.batched ||
    (seedPromises.has(runId) && !!deps().host.transactionSync && process.env.TANGU_EVENT_BATCH !== '0');
}

/** 只等待本进程这一次冲刷时的队尾。 */
export async function drainLocal(runId: string): Promise<void> {
  // 首次发布可能还在等 MAX(seq)，调用方不一定 await 了 publish。
  if (!seqCounters.has(runId) && seedPromises.has(runId)) await seedPromises.get(runId);
  pending.get(runId)?.flush();
  await writeChains.get(runId)?.tail;
}

/** 退出期间还可能有别的轮次在收尾。每次等待后重新核对所有账号。 */
export async function drainLocalEvents(): Promise<void> {
  while (pending.size || seedPromises.size || writeChains.size) {
    if (!deps().host.transactionSync) return;
    const active = new Set([...pending.keys(), ...seedPromises.keys(), ...writeChains.keys()]);
    await Promise.all(Array.from(active, drainLocal));
  }
}

/** run 结束后清理内存（延迟，给订阅者收尾）。 */
export function cleanup(runId: string): void {
  pending.get(runId)?.flush();
  const e = emitters.get(runId);
  if (e) e.removeAllListeners();
  emitters.delete(runId);
  seqCounters.delete(runId);
  seedPromises.delete(runId);
}
