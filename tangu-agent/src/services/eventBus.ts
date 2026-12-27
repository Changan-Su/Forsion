/**
 * 进程内事件总线：每个 run 一个 EventEmitter。
 * publish = 同步分配单调 seq（从 DB MAX 播种，跨重启安全）+ 立即 emit 给在线订阅者
 * 流式帧按 run 合批写入，每帧一行。终稿直接来自本轮回答，不从这些帧重建。
 * drain(runId) 立即冲刷并等待该 run 的写入完成。
 *
 * 多实例扩展接缝：把 emit 换成 Redis pub/sub（host 已有 redis），SSE 订阅 channel agent:run:{id}。
 */
import { EventEmitter } from 'events';
import { bindAccount } from '../core/accountScope.js';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { isProcessExiting } from './runProgress.js';

export interface AgentEvent {
  seq: number;
  type: string;
  payload: any;
}

const emitters = new Map<string, EventEmitter>();
const seqCounters = new Map<string, number>();
const seedPromises = new Map<string, Promise<number | null>>();
const writeChains = new Map<string, Promise<void>>();
const INSERT_EVENT = `INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, ?, ?, ?)
         ON CONFLICT (run_id, seq) DO NOTHING`;
const STREAM_TYPES = new Set(['token', 'reasoning', 'tool_stream']);
const FLUSH_MS = 50;
const BATCH_SIZE = 64;
type EventRow = { seq: number; type: string; json: string };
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

/** 首次为某 run 发布前，从 DB 播种 seq（COALESCE(MAX(seq),0)），保证跨进程重启单调、不撞 UNIQUE。 */
function seedSeq(runId: string): Promise<number | null> {
  let p = seedPromises.get(runId);
  if (!p) {
    // 清理后仍可能为同一轮追加事件。重新读序号之前要等最后一批提交。
    const tail = writeChains.get(runId);
    const read = () => query<any[]>(`SELECT COALESCE(MAX(seq), 0) AS m FROM agent_run_events WHERE run_id = ?`, [runId]);
    p = (tail ? tail.then(read) : read())
      .then((rows) => {
        const value = rows?.[0]?.m;
        if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid event sequence');
        return Number(value);
      })
      .catch((err) => {
        seedPromises.delete(runId);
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

/** 发布一个事件(对外):路由到 deps().state.appendEvent —— SqlStateStore 走本地机制,HttpStateStore 走 NDJSON 上报。 */
export function publish(runId: string, type: string, payload: any): Promise<number> {
  return deps().state.appendEvent(runId, type, payload);
}

/** 等待该 run 已发布事件全部落库/上报(对外):路由到 deps().state.drain。 */
export function drain(runId: string): Promise<void> {
  return deps().state.drain(runId);
}

function enqueueWrite(runId: string, events: EventRow[] | AgentEvent): void {
  const prev = writeChains.get(runId) ?? Promise.resolve();
  const next = prev.then(async () => {
    const host = deps().host;
    const params = (e: EventRow | AgentEvent) => [
      runId, e.seq, e.type, 'json' in e ? e.json : JSON.stringify(e.payload ?? null),
    ];
    if (Array.isArray(events) && host.transactionSync) {
      try {
        host.transactionSync(run => {
          for (const event of events) run(INSERT_EVENT, params(event));
        });
        return;
      } catch {
        // 整批已回滚。逐行写一次，让坏行之后的帧也能落库。
      }
    }
    for (const event of Array.isArray(events) ? events : [events]) {
      try {
        await host.query(INSERT_EVENT, params(event));
      } catch (err) {
        console.error(`[agent-core] persist event failed run=${runId} seq=${event.seq}:`, err);
      }
    }
  });
  writeChains.set(runId, next);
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
 * 本地事件发布(seq 播种 + emit + per-run 写链落库)——SqlStateStore.appendEvent 透传到此。
 * 仅持库进程(microserver/standalone/TUI/网关/server 状态端点)走这里;worker 经 HttpStateStore 上报。
 */
export async function appendEventLocal(runId: string, type: string, payload: any): Promise<number> {
  if (!seqCounters.has(runId)) {
    const base = await seedSeq(runId);
    if (base === null) return 0;
    if (!seqCounters.has(runId)) seqCounters.set(runId, base);
  }
  const seq = (seqCounters.get(runId) ?? 0) + 1;
  seqCounters.set(runId, seq);

  // 订阅者可以在回调里续播或发布下一帧。先按序入队，实际写入在 emit 返回后才开始。
  const stream = STREAM_TYPES.has(type === 'subagent' ? payload?.phase : type);
  if (stream && deps().host.transactionSync && process.env.TANGU_EVENT_BATCH !== '0' && !isProcessExiting()) {
    try {
      bufferFrame(runId, { seq, type, json: JSON.stringify(payload ?? null) });
    } catch (err) {
      console.error(`[agent-core] persist event failed run=${runId} seq=${seq}:`, err);
    }
  } else {
    pending.get(runId)?.flush();
    enqueueWrite(runId, { seq, type, payload });
  }
  getEmitter(runId).emit('event', { seq, type, payload } as AgentEvent);
  return seq;
}

/** 本地写链 drain(finalize / done 前)——SqlStateStore.drain 透传到此。 */
export async function drainLocal(runId: string): Promise<void> {
  // 首次发布可能还在等 MAX(seq)，调用方不一定 await 了 publish。
  if (!seqCounters.has(runId) && seedPromises.has(runId)) await seedPromises.get(runId);
  pending.get(runId)?.flush();
  await writeChains.get(runId);
}

/** 删除会话前只排空该会话，进程退出时排空所有账号。 */
export async function drainLocalEvents(sessionId?: string): Promise<void> {
  const active = new Set([...seedPromises.keys(), ...writeChains.keys()]);
  if (!active.size || !deps().host.transactionSync) return;
  const ids = sessionId === undefined ? active :
    (await query<{ id: string }[]>('SELECT id FROM agent_runs WHERE session_id = ?', [sessionId]))
      .map(row => row.id).filter(id => active.has(id));
  await Promise.all(Array.from(ids, drainLocal));
}

/** run 结束后清理内存（延迟，给订阅者收尾）。 */
export function cleanup(runId: string): void {
  pending.get(runId)?.flush();
  const e = emitters.get(runId);
  if (e) e.removeAllListeners();
  emitters.delete(runId);
  seqCounters.delete(runId);
  seedPromises.delete(runId);
  const tail = writeChains.get(runId);
  if (tail) void tail.then(() => {
    if (writeChains.get(runId) === tail) writeChains.delete(runId);
  });
}
