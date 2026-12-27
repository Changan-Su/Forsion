/**
 * 进程内事件总线：每个 run 一个 EventEmitter。
 * 每轮首次发布先异步读库，之后在本进程内按发布顺序分配序号并立即通知订阅方。
 * 合批只改变写入时机，每帧一行。终稿直接来自完整回答，不从这些帧重建。
 */
import { EventEmitter } from 'events';
import { bindAccount, isMultiAccount } from '../core/accountScope.js';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { isProcessExiting } from './runProgress.js';

export interface AgentEvent {
  /** 正常从 1 起。0 只用于读不到序号时通知本进程的订阅方收尾，不写库。 */
  seq: number;
  type: string;
  payload: any;
}

const emitters = new Map<string, EventEmitter>();
type Counter = { seq: number; mode: 'single' | 'shared' | 'batch' };
const seqCounters = new Map<string, Counter>();
const seedPromises = new Map<string, Promise<Counter | null>>();
const writeChains = new Map<string, { tail: Promise<void>; batched: boolean }>();
const INSERT_EVENT = `INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT (run_id, seq) DO NOTHING`;
// SQLite 的事件表没有外键。删除可能先于定时器或逐行回退完成，检查和插入必须在同一条语句里。
const INSERT_LOCAL = `INSERT INTO agent_run_events (run_id, seq, type, payload, created_at)
         SELECT ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP) FROM agent_runs WHERE id = ?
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

function seedSeq(runId: string): Promise<Counter | null> {
  let p = seedPromises.get(runId);
  if (!p) {
    // 清理后仍可能为同一轮追加事件。重新读序号之前要等最后一批提交。
    const tail = writeChains.get(runId)?.tail;
    // 个人文件库可由桌面和终端同时打开，另一进程无法冲刷这里的队列。多账号库由同一引擎服务。
    const enabled = !!deps().host.transactionSync && process.env.TANGU_EVENT_BATCH !== '0';
    const local = enabled && !isMultiAccount() ? ", (SELECT file = '' FROM pragma_database_list WHERE name = 'main') AS in_memory" : '';
    const read = () => query<any[]>(`SELECT COALESCE(MAX(seq), 0) AS m${local} FROM agent_run_events WHERE run_id = ?`, [runId]);
    p = (tail ? tail.then(read) : read())
      .then((rows): Counter => {
        const value = rows?.[0]?.m;
        if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid event sequence');
        const mode = !enabled ? 'single' : isMultiAccount() || rows[0].in_memory === 1 ? 'batch' : 'shared';
        return { seq: Number(value), mode };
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

/** 返回本地分配的序号。远程上报或无法读取起始序号时返回 0。 */
export function publish(runId: string, type: string, payload: any): Promise<number> {
  return deps().state.appendEvent(runId, type, payload);
}

/** 立即冲刷，等待调用时已发布的事件结束写入或上报。单行写失败只记录日志。 */
export function drain(runId: string): Promise<void> {
  return deps().state.drain(runId);
}

function enqueueWrite(runId: string, events: EventRow[] | EventRow | AgentEvent): Promise<void> {
  const prev = writeChains.get(runId);
  const next = (prev?.tail ?? Promise.resolve()).then(async () => {
    const host = deps().host;
    const sql = host.transactionSync ? INSERT_LOCAL : INSERT_EVENT;
    const params = (e: EventRow | AgentEvent) => {
      const values = [runId, e.seq, e.type, 'createdAt' in e ? e.json : JSON.stringify(e.payload ?? null)];
      return host.transactionSync ? [...values, 'createdAt' in e ? e.createdAt : null, runId] : values;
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

function bufferFrame(runId: string, row: EventRow): void {
  let batch = pending.get(runId);
  if (!batch) {
    const rows: EventRow[] = [];
    // 退出和续播可能从发布者的账号上下文之外触发冲刷。
    const flush = bindAccount(() => {
      clearTimeout(timer);
      pending.delete(runId);
      enqueueWrite(runId, rows);
    });
    const timer = setTimeout(flush, FLUSH_MS);
    batch = { rows, flush };
    pending.set(runId, batch);
  }
  batch.rows.push(row);
  if (batch.rows.length >= BATCH_SIZE) batch.flush();
}

/**
 * 并发的首次发布共用一次读取。读失败不推算序号、不落库，只有终态仍通知在线订阅方。
 */
export async function appendEventLocal(runId: string, type: string, payload: any): Promise<number> {
  let counter = seqCounters.get(runId);
  if (!counter) {
    const seed = seedSeq(runId);
    const base = await seed;
    if (seedPromises.get(runId) === seed) seedPromises.delete(runId);
    if (!base) {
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
    bufferFrame(runId, row);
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
  const write = enqueueWrite(runId, row ?? { seq, type, payload });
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
