/**
 * #1085 × #1086 03a:手机 App 开始报 intelligent-ui.v1 之后,它随续问带的卡片状态(ui_state)也会被引擎收下 —— 这是有意的:
 * 手机上看到 / 勾过的原生卡与桌面同一份,状态该让模型看到。钉住三件事:
 * 报了 v1 的手机:ui_state 写进 input、回执 uiStateSeen;没报的老手机:照旧不收、不回执(客户端留着下次再带);
 * 手机不送应用卡目录 → input.uiCards 是空的(list_intelligent_cards 不会出现)。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/services/agentLoop.js', () => ({
  enqueueRun: vi.fn(), abortRun: vi.fn(), enqueueSteer: vi.fn(() => true), expediteSteer: vi.fn(() => true), cancelSteer: vi.fn(() => true),
  waitForRunSettlement: vi.fn(async () => true), sessionHasActiveRun: vi.fn(() => false),
}));

import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import runsRouter from '../src/routes/runs.js';

let srv: Server;
let base: string;
let home: string;
const send = async (body: unknown): Promise<{ status: number; body: any }> => {
  const r = await fetch(`${base}/agent/runs`, { method: 'POST', headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const runInput = async (runId: string): Promise<any> => {
  const v = (await query<any[]>(`SELECT input FROM agent_runs WHERE id = ?`, [runId]))[0].input;
  return typeof v === 'string' ? JSON.parse(v) : v;
};
const card = {
  v: 1, callId: 'call_trip1', documentId: 'trip', title: '东京三日行程',
  inputs: [{ id: 'people', label: '人数', value: 2 }],
  checklists: [{ blockId: 'pack', title: '行李', items: [{ id: 'passport', label: '护照', done: true }, { id: 'adapter', label: '转换插头', done: false }] }],
  state: [],
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-iui-phone-'));
  process.env.TANGU_HOME = home;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  const app = express(); app.use(express.json()); app.use(runsRouter);
  srv = app.listen(0); base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(async () => {
  await new Promise((r) => srv.close(r));
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('POST /agent/runs from the phone app (#1085)', () => {
  it('takes card state from a phone that reports the native renderer, and answers with uiStateSeen', async () => {
    const r = await send({ session_id: 'PH1', model_id: 'm1', message: '继续', client: 'mobile/2.14.7', client_capabilities: ['intelligent-ui.v1', 'intelligent-ui.v2'], ui_state: [card] });
    expect(r.status).toBe(200);
    expect(r.body.uiStateSeen).toEqual([expect.objectContaining({ callId: 'call_trip1' })]);
    const input = await runInput(r.body.runId);
    expect(input.client).toBe('mobile/2.14.7');
    expect(input.clientCapabilities).toEqual(['intelligent-ui.v1', 'intelligent-ui.v2']);
    expect(input.uiState).toHaveLength(1);
    expect(input.uiCards).toEqual([]); // 手机不送目录
  });

  it('leaves card state alone for an old phone that does not report it (the client keeps it for later)', async () => {
    const r = await send({ session_id: 'PH2', model_id: 'm1', message: '继续', client: 'mobile/2.13.0', ui_state: [card] });
    expect(r.status).toBe(200);
    expect(r.body.uiStateSeen).toBeUndefined();
    const input = await runInput(r.body.runId);
    expect(input.uiState).toBeUndefined();
    expect(input.uiCards).toBeUndefined();
  });
});
