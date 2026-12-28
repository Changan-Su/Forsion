/**
 * An account with a sandbox of its own, through the real engine: requests, task loop, tools, prompt. The sandbox service
 * is local and really runs the commands; the host is in memory.
 *
 * Every call of node:fs that names the folders this account's files came from, or the work folder of a sandbox, is
 * recorded. Nothing but the first copying into the sandbox may do that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tangu-ma-sandbox-')));
  for (const d of ['home', 'user-home', 'tmp']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const k of ['TANGU_DATABASE_URL', 'DATABASE_URL', 'TANGU_EMBED', 'TANGU_DATA_DIR', 'TANGU_BUNDLE_DIRS']) delete process.env[k];
  Object.assign(process.env, { TANGU_MULTI_ACCOUNT: '1', TANGU_HOME: path.join(root, 'home'), TANGU_LOCAL_TOKEN: 'multi-account-local-host-token-qwertyuiop', HOME: path.join(root, 'user-home'), TMPDIR: path.join(root, 'tmp') });
  return { root, home: path.join(root, 'home') };
});
vi.mock('node:fs', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapFs(await orig()));
vi.mock('fs', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapFs(await orig()));
vi.mock('node:fs/promises', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapPromises(await orig()));
vi.mock('fs/promises', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapPromises(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));
vi.mock('child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain JS helper shared with scripts
import { startFakeE2b } from '../scripts/lib/fake-e2b.mjs';
import { bootMultiAccount, runToEnd, steps, type MaEngine, type StepOut } from './helpers/multiAccountHarness.js';
import { spawnLog } from './helpers/multiAccountSpawnSpy.js';
import { diskSpy } from './helpers/localDiskSpy.js';
import { memoryHost, newUser, startObjects, type MemoryHost, type Objects } from './helpers/accountSandboxHost.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let E: MaEngine, fake: any, storage: Objects, cloud: MemoryHost;
const accountDir = (user: string, ...p: string[]) => path.join(env.home, 'accounts', user, ...p);
const work = (user: string, ...p: string[]) => path.join(fake.sandboxes.get(cloud.account(user).box!.id).root, 'work', ...p);
/** The test itself may look. */
const quietly = <T,>(look: () => T): T => { const s = diskSpy(); s.paused++; try { return look(); } finally { s.paused--; } };

const suite = describe.skipIf(process.platform === 'win32');
beforeAll(async () => {
  fake = await startFakeE2b(); storage = await startObjects(); cloud = memoryHost(fake, storage);
  E = await bootMultiAccount({ accountSandbox: cloud.host });
});
afterAll(async () => { await E?.dispose(); await fake?.stop(); await storage?.stop(); rmSync(env.root, { recursive: true, force: true }); });

let user: string;
beforeEach(() => {
  user = newUser();
  const s = diskSpy(), moved = [accountDir(user, 'workspace'), accountDir(user, 'uploads')];
  s.log.length = 0; spawnLog().length = 0;
  s.forbidden = [(p) => p === '/work' || p.startsWith('/work/'), (p) => moved.some((m) => p === m || p.startsWith(m + path.sep))];
});
afterEach(() => { diskSpy().forbidden = []; });
/**
 * What touched this machine's copy of the files. Not counted: the first copying into the sandbox, making the account's empty
 * folders when it is opened, and adding up how much disk an account takes. None of them reads or changes a file for a task.
 */
const FINE = /accountSandbox\/localFiles|Object\.provision|services\/accountStorage/;
const touched = () => [...new Set(diskSpy().log.filter((t) => !FINE.test(t.stack)).map((t) => `${t.fn} ${t.path.split(env.root).join('')} ${t.stack.split('\n').filter((l) => /\/src\//.test(l)).slice(0, 3).map((l) => l.trim().replace(/^at (\S+ )?.*\/src\//, '$1')).join(' < ')}`))];

type Call = { name: string; args: Record<string, unknown> };
async function ask(who: string, list: Array<Call[] | ((results: string[]) => Call[])>, o: Record<string, unknown> = {}) {
  let script: any;
  script = E.fake.script(who, `s-${randomUUID().slice(0, 8)}`, steps(list.map((one) => (): StepOut => ({ calls: typeof one === 'function' ? one(results()) : one }) as StepOut), 'done'));
  const sent = () => script.requests.map((r: any) => JSON.parse(r.text));
  const results = (): string[] => { const all = sent(); return all.length ? all[all.length - 1].messages.filter((m: any) => m.role === 'tool').map((m: any) => String(m.content)) : []; };
  const run = await runToEnd(E.client, who, script, { sessionId: randomUUID(), ...o } as any);
  return { run, results: results(), sent: sent() };
}
const systemOf = (payload: any): string => payload.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');
const toolsOf = (payload: any): string[] => payload.tools.map((t: any) => t.function.name);

suite('an account whose files are in its sandbox', () => {
  it('works there with every tool, and nothing looks at the old folders of this machine', async () => {
    quietly(() => { mkdirSync(accountDir(user, 'workspace'), { recursive: true }); writeFileSync(accountDir(user, 'workspace', 'old.txt'), 'from before\n'); });
    const r = await ask(user, [
      [{ name: 'list_dir', args: {} }],
      [{ name: 'read_file', args: { path: 'old.txt' } }, { name: 'read_file', args: { path: accountDir(user, 'workspace', 'old.txt') } }],
      [{ name: 'write_file', args: { path: 'src/a.py', content: 'def f():\n    return 1\n' } }],
      [{ name: 'edit_file', args: { path: 'src/a.py', old_string: 'return 1', new_string: 'return 2' } }],
      [{ name: 'multi_edit', args: { path: '/work/src/a.py', edits: [{ old_string: 'return 2', new_string: 'return 3' }] } }],
      [{ name: 'apply_patch', args: { patch: '*** Begin Patch\n*** Update File: src/a.py\n@@\n def f():\n-    return 3\n+    return 4\n*** Add File: src/b.txt\n+hello\n*** End Patch' } }],
      [{ name: 'run_bash', args: { user_note: 'x', command: 'cat src/a.py; ls src' } }],
      [{ name: 'search_files', args: { pattern: 'return \\d' } }, { name: 'glob_files', args: { pattern: '**/*.py' } }],
      [{ name: 'copy_path', args: { from: 'src/b.txt', to: 'src/c.txt' } }, { name: 'move_path', args: { from: 'src/c.txt', to: 'd.txt' } }, { name: 'delete_path', args: { path: 'src/b.txt' } }],
      [{ name: 'run_background', args: { command: 'echo up; sleep 30' } }],
      [{ name: 'list_processes', args: {} }],
      (all) => [{ name: 'read_process_output', args: { process_id: /process (p-\S+)/.exec(all.join('\n'))?.[1] } }],
      (all) => [{ name: 'kill_process', args: { process_id: /process (p-\S+)/.exec(all.join('\n'))?.[1] } }],
    ]);
    expect(r.run.follow?.status).toBe('done');
    const text = r.results.join('\n---\n');
    expect(text).not.toContain('Error');
    expect(r.results[0]).toBe('[file] old.txt (12 bytes)');
    expect(r.results[1]).toContain('from before'); expect(r.results[2]).toContain('from before');
    expect(text).toContain('return 4'); expect(text).toContain('src/a.py:2:return 4');
    expect(text).toMatch(/up\n/); expect(text).toContain('with everything it had started');
    expect(quietly(() => readFileSync(work(user, 'd.txt'), 'utf8'))).toBe('hello');
    expect(touched()).toEqual([]);
    expect(quietly(() => readFileSync(accountDir(user, 'workspace', 'old.txt'), 'utf8'))).toBe('from before\n');
    expect(quietly(() => existsSync(accountDir(user, 'workspace', 'src')))).toBe(false);
    expect(spawnLog().filter((s) => !s.stack.includes('fake-e2b'))).toEqual([]);
    // Said to the model: where it is, and only that
    const system = systemOf(r.sent[0]);
    expect(system).toContain('## Your Cloud Computer'); expect(system).not.toContain("user's own machine**; the current");
    expect(toolsOf(r.sent[0])).toEqual(expect.arrayContaining(['run_bash', 'run_background', 'apply_patch', 'view_image']));
    expect(JSON.stringify(r.sent[0].tools)).not.toMatch(/on the user's machine|on the machine/);
    // The task is over: its files get saved without anybody asking
    await vi.waitFor(() => { expect(cloud.saved(user)['d.txt']).toBe('hello'); }, { timeout: 20_000 });
  });
});
