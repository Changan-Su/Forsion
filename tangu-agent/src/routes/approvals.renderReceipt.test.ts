/**
 * inquiries 路由的 rr_ 分支(HTML 卡渲染回执,#1089)。真 express + fetch 直打。
 * 404 = run 不属于调用者;不在等待 / 已终态 / 迟到 = 410;不需要 answer 字段;远端来的回执给 run 染色(诊断文本进模型上下文)。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import approvalsRouter from './approvals.js';
import { closeRenderReceipts, registerRenderReceipt, takeRenderRepairNote } from '../services/renderReceipts.js';
import * as remoteOrigin from '../services/remoteOrigin.js';

const stub = new Proxy({}, { get: () => () => { throw new Error('stub'); } }) as any;
let srv: Server;
let base: string;

beforeAll(() => {
  const host = new Proxy({
    authMiddleware: (req: any, _res: any, next: any) => { req.user = { userId: req.headers.authorization === 'Bearer u2' ? 'u2' : 'u1' }; next(); },
  } as Record<string, any>, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub host.${String(k)}`); }) });
  const state = new Proxy({
    getRunForUser: async (id: string, uid: string) => (id === 'r1' && uid === 'u1' ? { id } : null),
  } as Record<string, any>, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub state.${String(k)}`); }) });
  configureTangu({ host, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }), state });
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(approvalsRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(() => { srv?.close(); });

const post = async (runId: string, id: string, body: unknown, user = 'u1', headers: Record<string, string> = {}): Promise<number> => {
  const r = await fetch(`${base}/agent/runs/${runId}/inquiries/${encodeURIComponent(id)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return r.status;
};

describe('POST /agent/runs/:runId/inquiries/rr_*', () => {
  it('404 when the run is not the caller\'s, 410 when the call is not pending', async () => {
    registerRenderReceipt('r1', 'call_a');
    expect(await post('r1', 'rr_call_a', { phase: 'ready' }, 'u2')).toBe(404);
    expect(await post('r-nope', 'rr_call_a', { phase: 'ready' })).toBe(404);
    expect(await post('r1', 'rr_call_unknown', { phase: 'ready' })).toBe(410);
    expect(await post('r1', 'rr_', { phase: 'ready' })).toBe(410);
    expect(await post('r1', `rr_${'x'.repeat(300)}`, { phase: 'ready' })).toBe(410);
    expect(await post('r1', 'rr_call_a', { phase: 'nope' })).toBe(410);
    closeRenderReceipts('r1');
  });

  it('200 for visible then terminal (no answer field needed); later receipts and post-close receipts get 410', async () => {
    registerRenderReceipt('r1', 'call/b:1', 'Chart'); // callId 带 URL 保留字符:客户端 encodeURIComponent,路由拿到的是解码后的
    expect(await post('r1', 'rr_call/b:1', { phase: 'first-visible', rev: 0 })).toBe(200);
    expect(await post('r1', 'rr_call/b:1', { phase: 'error', stage: 'module', message: 'Failed to resolve module specifier "x"', rev: 0 })).toBe(200);
    expect(await post('r1', 'rr_call/b:1', { phase: 'ready', rev: 0 })).toBe(410);
    expect(takeRenderRepairNote('r1')).toContain('a module failed to load');
    registerRenderReceipt('r1', 'call_c');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    closeRenderReceipts('r1');
    expect(await post('r1', 'rr_call_c', { phase: 'error', stage: 'runtime' }), 'late receipt after the run closed').toBe(410);
    vi.restoreAllMocks();
  });

  it('taints the run when the receipt came from a remote caller, and only after it was accepted', async () => {
    const taint = vi.spyOn(remoteOrigin, 'taintRunRemote').mockImplementation(() => {});
    vi.spyOn(remoteOrigin, 'parseRemoteOrigin').mockImplementation(() => ({ via: 'unit' } as any));
    registerRenderReceipt('r1', 'call_d');
    expect(await post('r1', 'rr_call_unknown', { phase: 'ready' })).toBe(410);
    expect(taint).not.toHaveBeenCalled();
    expect(await post('r1', 'rr_call_d', { phase: 'ready' })).toBe(200);
    expect(taint).toHaveBeenCalledWith('r1', expect.anything());
    vi.restoreAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    closeRenderReceipts('r1');
    vi.restoreAllMocks();
  });
});
