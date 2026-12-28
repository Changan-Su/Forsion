/**
 * An account without a sandbox of its own must not notice that the feature exists: what the model is sent (every system
 * message in full, every tool definition in order) stays byte for byte what it was before.
 *
 * test/fixtures/multiAccountBaseline.json was written by this file at commit 837bea8b8, before the feature. To write it
 * again after a wanted change of prompts or tools: BASELINE_WRITE=1 npx vitest run test/multiAccountBaseline.test.ts
 *
 * The account, the clock, the time zone and the facts about this computer are fixed. Only the engine folder is replaced
 * afterwards: it is a random path, so nothing else can contain it.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tangu-ma-baseline-')));
  for (const d of ['home', 'user-home', 'tmp']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const k of ['TANGU_DATABASE_URL', 'DATABASE_URL', 'TANGU_EMBED', 'TANGU_DATA_DIR', 'TANGU_BUNDLE_DIRS']) delete process.env[k];
  Object.assign(process.env, { TZ: 'UTC', TANGU_MULTI_ACCOUNT: '1', TANGU_HOME: path.join(root, 'home'), TANGU_LOCAL_TOKEN: 'multi-account-local-host-token-qwertyuiop', HOME: path.join(root, 'user-home'), TMPDIR: path.join(root, 'tmp') });
  return { root, home: path.join(root, 'home') };
});
vi.mock('../src/tools/hostEnvironment.js', async (orig) => ({ ...(await orig<object>()), machineEnvironmentLines: () => '- Computer: fixed for this test\n' }));
vi.mock('node:child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));
vi.mock('child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootMultiAccount, runToEnd, steps, type MaEngine } from './helpers/multiAccountHarness.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/multiAccountBaseline.json', import.meta.url));
const ACCOUNT = 'baseline-account';
let E: MaEngine;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-28T04:00:00Z'), shouldAdvanceTime: false });
  E = await bootMultiAccount();
}, 60_000);
afterAll(async () => { vi.useRealTimers(); await E?.dispose(); rmSync(env.root, { recursive: true, force: true }); });

it('what the model is sent for an account without a sandbox is unchanged', async () => {
  const script = E.fake.script(ACCOUNT, 'baseline', steps([{ calls: [{ name: 'list_dir', args: {} }, { name: 'run_bash', args: { user_note: 'x', command: 'id' } }] }], 'done'));
  const run = await runToEnd(E.client, ACCOUNT, script, { sessionId: '11111111-2222-4333-8444-555555555555' });
  expect(run.follow?.status).toBe('done');
  const sent = script.requests.map((r) => JSON.parse(r.text)).map((p) => ({ system: p.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content), tools: p.tools,
    results: p.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content) }));
  expect(sent.length).toBe(2);
  const text = `${JSON.stringify(sent, null, 1).split(env.root).join('<ENGINE>')}\n`;
  if (process.env.BASELINE_WRITE) { mkdirSync(path.dirname(FIXTURE), { recursive: true }); writeFileSync(FIXTURE, text); }
  expect(text).toBe(readFileSync(FIXTURE, 'utf8'));
  expect(existsSync(path.join(env.home, 'accounts', ACCOUNT, 'account-sandbox.json'))).toBe(false);
});
