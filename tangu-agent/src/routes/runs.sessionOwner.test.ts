/**
 * POST /agent/runs 的会话归属。真 express + fetch 直打;state 是内存替身,建会话照真库的写法(已存在就什么都不做)。
 * 要钉的是「建完再读一次归属」:两个账号用同一个新会话 id 同时发第一条消息时,两边第一次都读到「还没有这个会话」,
 * 后插入的那次是空操作 —— 不复核,它的 run 就建在了先到那个人的会话上。
 * 这份的替身相当于直接接 SQL 库的宿主;云端 worker 那条路(server 的「建 run 验归属」为什么兜不住)在 runs.sessionOwner.worker.test.ts。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

// 路由起完 run 就把它交给 agent loop(不等结果)。这里只看路由自己的判断,不跑 loop。
const enqueueRun = vi.hoisted(() => vi.fn());
vi.mock('../services/agentLoop.js', () => ({
  enqueueRun, abortRun: vi.fn(), interruptComputerInput: () => 'b', currentInputBrake: (_: string, id: string) => id === 'b', enqueueSteer: vi.fn(() => true), expediteSteer: vi.fn(), cancelSteer: vi.fn(), waitForRunSettlement: vi.fn(),
}));

import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import runsRouter from './runs.js';

let withinCreate: (() => Promise<void>) | undefined;
const sessions = new Map<string, string>(); // 会话 id → 归属
const runs: Array<{ sessionId: string; userId: string }> = [];
const accepted = new Map<string, any>();
let ownerReads = 0;
/** 非空时:接下来的 left 次「读归属」各自先读完,再等到全部到齐才返回 —— 几个请求都在别人插入之前读到了「没有」。 */
let together: { left: number; go: Array<() => void> } | null = null;

const stub = new Proxy({}, { get: () => () => { throw new Error('stub'); } }) as any;
const strict = (name: string, impl: Record<string, any>): any =>
  new Proxy(impl, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub ${name}.${String(k)}`); }) });

let srv: Server;
let base: string;

beforeAll(() => {
  configureTangu({
    // Bearer <用户 id>
    host: strict('host', {
      authMiddleware: (req: any, _res: any, next: any) => { req.user = { userId: String(req.headers.authorization).slice('Bearer '.length) }; next(); },
    }),
    brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }),
    state: strict('state', {
      getSessionOwner: async (id: string) => {
        ownerReads++;
        const owner = sessions.get(id) ?? null;
        const t = together;
        if (t && t.left > 0) await new Promise<void>((r) => { t.go.push(r); if (--t.left === 0) t.go.forEach((g) => g()); });
        return owner;
      },
      // INSERT … ON CONFLICT (id) DO NOTHING
      autoCreateSession: async (s: { id: string; userId: string }) => { if (!sessions.has(s.id)) sessions.set(s.id, s.userId); },
      countSessionMessages: async () => 1,
      listSessionMessagesWindow: async () => {
        const first = [...accepted.values()][0];
        if (first.answer) return [first.answer];
        return [{ id: first.input.userMessageId, role: 'user', content: first.input.message }];
      },
      listSteps: async (id: string) => accepted.get(id)?.steps || [],
      getRunForUser: async (id: string, user: string) => accepted.get(id)?.userId === user ? accepted.get(id) : null,
      updateRunStatus: async (id: string, status: string) => { accepted.get(id).status = status; },
      createRun: async (r: any) => {
        await withinCreate?.();
        if (accepted.has(r.id)) throw new Error('duplicate primary key');
        accepted.set(r.id, { ...r, session_id: r.sessionId, assistant_message_id: r.assistantMessageId });
        runs.push({ sessionId: r.sessionId, userId: r.userId });
      },
    }),
  });
  const app = express();
  app.use(express.json());
  app.use(runsRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => { srv?.close(); });
beforeEach(() => { sessions.clear(); accepted.clear(); runs.length = 0; ownerReads = 0; together = null; enqueueRun.mockClear(); });

const send = async (user: string, sessionId: string): Promise<{ status: number; body: any }> => {
  const r = await fetch(`${base}/agent/runs`, {
    method: 'POST', headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, model_id: 'm1', message: 'hi' }),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const notFound = { status: 404, body: { detail: 'Session not found' } };

describe('POST /agent/runs:会话归属', () => {
  it('新会话的第一条消息:建会话、起 run', async () => {
    const r = await send('u1', 's-new');
    expect(r.status).toBe(200);
    expect(sessions.get('s-new')).toBe('u1');
    expect(runs).toEqual([{ sessionId: 's-new', userId: 'u1' }]);
    expect(enqueueRun).toHaveBeenCalledTimes(1);
    expect(enqueueRun).toHaveBeenCalledWith('s-new', r.body.runId);
  });

  it('自己已有的会话:照常起 run;复核只发生在新建那一次,这里只读一次归属', async () => {
    sessions.set('s-mine', 'u1');
    expect((await send('u1', 's-mine')).status).toBe(200);
    expect(ownerReads).toBe(1);
    expect(runs).toEqual([{ sessionId: 's-mine', userId: 'u1' }]);
  });

  it('别人已有的会话:404,不起 run', async () => {
    sessions.set('s-theirs', 'u2');
    expect(await send('u1', 's-theirs')).toEqual(notFound);
    expect(runs).toEqual([]);
    expect(enqueueRun).not.toHaveBeenCalled();
  });

  it('两个账号同时用同一个新会话 id 发第一条:插入落空的那个 404,它的 run 不会建在对方的会话上', async () => {
    together = { left: 2, go: [] };
    const [a, b] = await Promise.all([send('u1', 's-race'), send('u2', 's-race')]);
    const owner = sessions.get('s-race');
    expect(['u1', 'u2']).toContain(owner);
    const [won, lost] = owner === 'u1' ? [a, b] : [b, a];
    expect(won.status).toBe(200);
    expect(lost).toEqual(notFound);
    expect(runs).toEqual([{ sessionId: 's-race', userId: owner }]);
    expect(enqueueRun).toHaveBeenCalledTimes(1);
  });
});

it('accepts one request once even if the first receipt was lost', async () => {
  const post = async (message = 'hi', id = 'a9f13970-48de-4395-9747-f11a3d227487') => {
    const response = await fetch(base + '/agent/runs', {
      method: 'POST', headers: { Authorization: 'Bearer u1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 's', model_id: 'm1', message, client_request_id: id }),
    });
    return { status: response.status, body: await response.json() };
  };
  const [a, b] = await Promise.all([post(), post()]);
  expect(enqueueRun).toHaveBeenCalledTimes(1);
  expect(a.status).toBe(200);
  expect(b).toEqual(a);
  const receipt = await fetch(base + '/agent/runs/receipt?session_id=s&client_request_id=a9f13970-48de-4395-9747-f11a3d227487', { headers: { Authorization: 'Bearer u1' } });
  expect(await receipt.json()).toEqual({ accepted: true });
  expect(receipt.headers.get('cache-control')).toBe('no-store');
  const other = await fetch(receipt.url, { headers: { Authorization: 'Bearer u2' } });
  expect(other.status).toBe(404);
  const absent = await fetch(receipt.url.replace(/7$/, '8'), { headers: { Authorization: 'Bearer u1' } });
  expect(await absent.json()).toEqual({ accepted: false });
  expect((await post('changed')).status).toBe(409);
  expect((await post('hi', 'a9f13970-48de-4395-9747-f11a3d227488')).status).toBe(200);
  expect(enqueueRun).toHaveBeenCalledTimes(2);
});

async function postRetry(retryOf: string, id: string, message = 'hi', attachments: unknown[] = []) {
  const response = await fetch(base + '/agent/runs', {
    method: 'POST', headers: { Authorization: 'Bearer u1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: 's', model_id: 'm1', message, attachments, retry_of: retryOf, client_request_id: id }),
  });
  const body = await response.json() as { runId: string; assistantMessageId: string; userMessageId: string };
  return { status: response.status, body };
}

it('reuses only a failed original row and blocks tool side effects or changed attachments', async () => {
  const original = await send('u1', 's');
  const run = accepted.get(original.body.runId);
  const retry = (attachments?: unknown[]) => postRetry(run.id, 'test-retry-123456789', 'hi', attachments);
  expect((await retry()).status).toBe(409);
  run.status = 'failed';
  expect((await retry([{ name: 'other' }])).status).toBe(409);
  run.steps = [{ toolCalls: [{}] }];
  expect((await retry()).status).toBe(409);
  run.steps = [];
  const result = await retry();
  expect(result.status).toBe(200);
  expect(result.body.userMessageId).toBe(original.body.userMessageId);
  expect(result.body.runId).not.toBe(original.body.runId);
  expect(enqueueRun).toHaveBeenCalledTimes(2);
});

it('arbitrates two windows by failed run and replays only the winning receipt after the answer lands', async () => {
  const original = await send('u1', 's');
  const run = accepted.get(original.body.runId);
  run.status = 'failed';
  const post = (id: string, message?: string) => postRetry(run.id, id, message);
  const receipt = async (id: string) => {
    const res = await fetch(base + '/agent/runs/receipt?session_id=s&retry_of=' + run.id + '&client_request_id=' + id,
      { headers: { Authorization: 'Bearer u1' } });
    return res.json();
  };
  const ids = ['window-a-123456789', 'window-b-123456789'];
  together = { left: 2, go: [] };
  const results = await Promise.all(ids.map(id => post(id)));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = results.findIndex(r => r.status === 200);
  expect(await receipt(ids[winner])).toEqual({ accepted: true });
  expect(await receipt(ids[1 - winner])).toEqual({ accepted: false });
  run.answer = { id: results[winner].body.assistantMessageId, role: 'assistant', content: 'done' };
  expect(await post(ids[winner])).toEqual(results[winner]);
  expect((await post(ids[winner], 'changed')).status).toBe(409);
  expect((await post(ids[1 - winner])).status).toBe(409);
  expect(enqueueRun).toHaveBeenCalledTimes(2);
  expect(runs).toHaveLength(2);
});

it('replays a lost retry response after the tail changes and allows a new retry of a failed retry', async () => {
  const original = await send('u1', 's');
  const first = accepted.get(original.body.runId);
  first.status = 'failed';
  const retry = async (retryOf: string, id: string) => {
    const result = await postRetry(retryOf, id);
    expect(result.status).toBe(200);
    return result.body;
  };
  const second = await retry(first.id, 'window-a-123456789');
  accepted.get(second.runId).status = 'failed';
  const third = await retry(second.runId, 'window-a-123456780');
  expect(third.runId).not.toBe(second.runId);
  expect(third.userMessageId).toBe(original.body.userMessageId);
  first.answer = { id: third.assistantMessageId, role: 'assistant', content: 'done' };
  expect(await retry(second.runId, 'window-a-123456780')).toEqual(third);
  expect(enqueueRun).toHaveBeenCalledTimes(3);
});

it('only the reserving user and session can submit once, including cancellation during persistence', async () => {
  const post = (path: string, body: object, user = 'u1') => fetch(base + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + user, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const reserve = async () => (await (await post('/agent/voice-starts', { session_id: 'mine' })).json()).id;
  const cancel = async (id: string) => {
    expect((await fetch(base + '/agent/voice-starts/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer u1' } })).status).toBe(204);
  };
  const submit = (id: string, session_id = 'mine', user = 'u1') => post('/agent/runs', { voice_start: id, session_id, model_id: 'm1', message: 'play' }, user);
  const first = await reserve();
  await cancel(first);
  expect((await submit(first)).status).toBe(409);
  const second = await reserve();
  withinCreate = () => cancel(second);
  try { expect((await submit(second)).status).toBe(409); } finally { withinCreate = undefined; }
  expect(accepted.get(second).status).toBe('aborted');
  expect(accepted.get(second).input).toMatchObject({ liveControl: true, hostRecovery: false });
  expect(enqueueRun).not.toHaveBeenCalled();
  const third = await reserve();
  expect((await submit(third, 'other')).status).toBe(409);
  expect((await submit(third, 'mine', 'u2')).status).toBe(404);
  expect((await submit(third)).status).toBe(200);
  expect((await submit(third)).status).toBe(409);
  const path = '/agent/runs/' + third + '/steer';
  const brake = await (await post(path, { interrupt_input: true })).json();
  expect((await post(path, { message: 'old', voice_brake: 'expired' })).status).toBe(412);
  expect((await post(path, { message: 'new', voice_brake: brake.brake })).status).toBe(200);
  expect(enqueueRun).toHaveBeenCalledTimes(1);
});
