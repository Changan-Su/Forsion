/**
 * Must-confirm card in a pre-authorized plugin task (pluginOnly): the renderer route can reject it but never approve it
 * (approve / approve_always / approve_site → 403 APPROVAL_PLUGIN_ONLY, the card stays pending). Other cards unchanged.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import approvalsRouter from './approvals.js';
import { requestApproval, listRunApprovals, setApprovalTray } from '../services/approvals.js';
import type { ToolCall } from '../core/types.js';
import type { HostServices } from '../seams/hostServices.js';
import type { StateStore } from '../seams/stateStore.js';

const stub = new Proxy({}, { get: () => () => { throw new Error('stub'); } }) as any;
const events: any[] = [];
let srv: Server;
let base: string;

beforeAll(() => {
  const host = new Proxy({
    authMiddleware: (req: any, _res: any, next: any) => { req.user = { userId: 'u1' }; next(); },
  } as Record<string, any>, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub host.${String(k)}`); }) });
  const state = new Proxy({
    getRunForUser: async (id: string, uid: string) => (id === 'r1' && uid === 'u1' ? { id } : null),
    getRun: async () => null,
    appendEvent: async (runId: string, type: string, payload: any) => { events.push({ runId, type, payload }); return events.length; },
  } as Record<string, any>, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub state.${String(k)}`); }) });
  configureTangu({ host: host as unknown as HostServices, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }), state: state as unknown as StateStore });
  const app = express();
  app.use(express.json());
  // Test-only: pretend the connection comes from another machine (a listener bound to a network address).
  app.use((req, _res, next) => {
    const peer = req.headers['x-test-peer'];
    if (typeof peer === 'string') Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
    next();
  });
  app.use(approvalsRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
  setApprovalTray('r1', true);
});
afterAll(() => { setApprovalTray('r1', false); srv?.close(); });

const call = (id: string): ToolCall => ({ id, type: 'function', function: { name: 'demo_click', arguments: '{}' } }) as ToolCall;
const answer = async (approvalId: string, action: string, peer?: string) => {
  const r = await fetch(`${base}/agent/runs/r1/approvals/${approvalId}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(peer ? { 'x-test-peer': peer, Connection: 'close' } : {}) }, body: JSON.stringify({ action }),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as { code?: string } | null };
};
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('renderer route and plugin-only cards', () => {
  it('approve variants are refused with 403; reject still works', async () => {
    const p = requestApproval('r1', call('c1'), 'preview', undefined, { kind: 'confirm', detail: 'Sends a message' }, undefined, undefined, { pluginOnly: true });
    await tick();
    const [item] = listRunApprovals('r1');
    for (const action of ['approve', 'approve_always', 'approve_site']) {
      const r = await answer(item.approvalId, action);
      expect(r.status).toBe(403);
      expect(r.body?.code).toBe('APPROVAL_PLUGIN_ONLY');
    }
    expect(listRunApprovals('r1')).toHaveLength(1);
    expect((await answer(item.approvalId, 'reject')).status).toBe(200);
    await expect(p).resolves.toEqual({ action: 'reject' });
  });

  it('a normal card is approved as before', async () => {
    const p = requestApproval('r1', call('c2'), 'preview', undefined, { kind: 'mode', mode: 'auto-edit' });
    await tick();
    const [item] = listRunApprovals('r1');
    expect((await answer(item.approvalId, 'approve')).status).toBe(200);
    await expect(p).resolves.toEqual({ action: 'approve' });
  });
});

describe('#2 consent cards need a loopback connection to be approved', () => {
  it('a client on another machine (no remote header) cannot approve a consent card; reject still works', async () => {
    const p = requestApproval('r1', call('c3'), 'consent', undefined, { kind: 'consent', detail: 'demo' }, undefined, undefined, { localOnly: true, consent: true });
    await tick();
    const [item] = listRunApprovals('r1');
    for (const action of ['approve', 'approve_always', 'approve_site']) {
      const r = await answer(item.approvalId, action, '192.168.1.20');
      expect(r.status).toBe(403);
      expect(r.body?.code).toBe('APPROVAL_LOCAL_ONLY');
    }
    expect(listRunApprovals('r1')).toHaveLength(1);
    expect((await answer(item.approvalId, 'reject', '192.168.1.20')).status).toBe(200);
    await expect(p).resolves.toMatchObject({ action: 'reject' });
  });

  it('the same card is approved from this machine (IPv4, IPv6 and mapped loopback)', async () => {
    for (const [i, peer] of ['127.0.0.1', '::1', '::ffff:127.0.0.1', undefined].entries()) {
      const p = requestApproval('r1', call(`c4-${i}`), 'consent', undefined, { kind: 'consent', detail: 'demo' }, undefined, undefined, { localOnly: true, consent: true });
      await tick();
      const [item] = listRunApprovals('r1');
      expect((await answer(item.approvalId, 'approve', peer)).status).toBe(200);
      await expect(p).resolves.toMatchObject({ action: 'approve' });
    }
  });

  it('an ordinary card from another machine is unchanged', async () => {
    const p = requestApproval('r1', call('c5'), 'preview', undefined, { kind: 'mode', mode: 'auto-edit' });
    await tick();
    const [item] = listRunApprovals('r1');
    expect((await answer(item.approvalId, 'approve', '192.168.1.20')).status).toBe(200);
    await expect(p).resolves.toEqual({ action: 'approve' });
  });
});
