/**
 * 商店自动化的规则路由(真 router、真落盘;鉴权与环境打桩):商店查询走只读严格列表(坏文件原样留着)、换新版保留停用、
 * market 来源只落 w-、重复添加回 instance-exists。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

vi.mock('../seams/runtime.js', async (orig) => ({ ...(await orig<typeof import('../seams/runtime.js')>()), deps: () => ({ profile: { appId: 'test', capabilities: { hostExec: true } } }) }));
vi.mock('../core/http.js', async (orig) => ({ ...(await orig<typeof import('../core/http.js')>()), authMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../services/muse.js', async (orig) => ({ ...(await orig<typeof import('../services/muse.js')>()), kickMuse: () => {} }));
vi.mock('../tools/builtin/amadeus.js', async (orig) => ({ ...(await orig<typeof import('../tools/builtin/amadeus.js')>()), amadeusVaultPath: () => null }));

let root = '';
let server: Server;
let base = '';
const RULES = '/agent/special/muse/triggers';
const origin = { kind: 'market', itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345' };
const rule = { desc: 'Daily brief', cond_type: 'daily_at', time: '08:30', actions: [{ type: 'notify', title: 'Hi' }], actor: 'user' };

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangu-market-routes-'));
  process.env.TANGU_HOME = path.join(root, 'home');
  const express = (await import('express')).default;
  const router = (await import('./special.js')).default;
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);
afterAll(async () => {
  server?.close();
  await fs.rm(root, { recursive: true, force: true });
  delete process.env.TANGU_HOME;
});
beforeEach(async () => { await fs.rm(path.join(root, 'home'), { recursive: true, force: true }); });

const post = (url: string, body: unknown) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const tri = () => import('../services/museTriggers.js');

describe('商店自动化 × 规则路由', () => {
  it('商店查询用只读严格列表:规则文件坏了 → 500「查不到」,文件原样留在原处(不被挪走、不当成空)', async () => {
    const file = (await tri()).triggersFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{ not json', 'utf8');
    const r = await fetch(base + '/agent/special/automation/market-rules');
    expect(r.status).toBe(500);
    expect((await r.json()).error).toBe('rules-unreadable');
    expect(await fs.readFile(file, 'utf8')).toBe('{ not json');
  });

  it('列表只回带商店来源的规则摘要(启停 / 观察 / 版本 / rev)', async () => {
    expect((await post(RULES, { ...rule, origin, enabled: false })).status).toBe(200);
    expect((await post(RULES, { ...rule, desc: 'Plain' })).status).toBe(200);
    const body = await (await fetch(base + '/agent/special/automation/market-rules')).json();
    expect(body.rules).toHaveLength(1);
    expect(body.rules[0]).toMatchObject({ itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345', enabled: false, observe: false });
  });

  it('换成新版:请求没写 enabled → 沿用原规则的停用,不顺手开起来', async () => {
    await post(RULES, { ...rule, origin, enabled: false });
    const cur = (await (await tri()).loadTriggersStrict())[0];
    const { triggerRev } = await tri();
    const r = await post(RULES, { ...rule, id: cur.id, expectedRev: triggerRev(cur), origin: { ...origin, version: '1.1.0', rev: '0123456789ab' } });
    expect(r.status).toBe(200);
    const after = (await (await tri()).loadTriggersStrict())[0];
    expect(after.enabled).toBe(false);
    expect(after.origin).toMatchObject({ version: '1.1.0' });
  });

  it('market 来源落在非 w- id 上被拒,不写', async () => {
    const r = await post(RULES, { ...rule, id: 'custom-rule', origin });
    expect(r.status).toBe(400);
    expect(await fs.stat((await tri()).triggersFile()).then(() => true, () => false)).toBe(false);
  });

  it('同一条目再添加 → 409 error: instance-exists(构建器据此给「打开那条规则」)', async () => {
    await post(RULES, { ...rule, origin });
    const r = await post(RULES, { ...rule, origin });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe('instance-exists');
  });
});
