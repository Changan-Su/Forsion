/**
 * An account with a sandbox of its own, through the real engine: requests, task loop, tools, prompt. The sandbox service
 * is local and really runs the commands; the host is in memory.
 *
 * Every call of node:fs that names the folders this account's files came from, or the work folder of a sandbox, is
 * recorded, and so is every program started there. Nothing but the first copying into the sandbox may do that.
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
  // A plugin with a skill that brings a script along
  const pkg = path.join(root, 'pkg'), scripts = path.join(pkg, 'skills', 'counter', 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'manifest.json'), JSON.stringify({ id: 'counter-plugin', name: 'Counter', version: '1.0.0' }));
  fs.writeFileSync(path.join(pkg, 'skills', 'counter', 'SKILL.md'), '---\nname: counter\ndescription: counts words\n---\nRun scripts/count.mjs with a file.\n');
  fs.writeFileSync(path.join(scripts, 'count.mjs'), `import fs from 'node:fs';
    const [file, out, kind] = process.argv.slice(2), n = String(fs.readFileSync(file, 'utf8').trim().split(' ').length);
    fs.writeFileSync(out.slice('--out='.length), n); console.log(n + ' words, ' + kind + ', written to ' + out);`);
  return { root, home: path.join(root, 'home'), pkg };
});
vi.mock('node:fs', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapFs(await orig()));
vi.mock('fs', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapFs(await orig()));
vi.mock('node:fs/promises', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapPromises(await orig()));
vi.mock('fs/promises', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapPromises(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));
vi.mock('child_process', async (orig) => (await import('./helpers/multiAccountSpawnSpy.js')).wrapChildProcess(await orig()));

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain JS helper shared with scripts
import { startFakeE2b } from '../scripts/lib/fake-e2b.mjs';
import { bootMultiAccount, runToEnd, steps, type MaEngine, type StepOut } from './helpers/multiAccountHarness.js';
import { spawnLog } from './helpers/multiAccountSpawnSpy.js';
import { AccountBox } from '../src/accountSandbox/box.js';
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
  E = await bootMultiAccount({ accountSandbox: cloud.host, bundleDirs: [env.pkg] });
});
afterAll(async () => { await E?.dispose(); await fake?.stop(); await storage?.stop(); rmSync(env.root, { recursive: true, force: true }); });

/** Asks the program in an account's sandbox, past the engine. */
const cloudTool = async (who: string, op: string, input: object): Promise<any> => {
  const box = fake.sandboxes.get(cloud.account(who).box!.id);
  return new AccountBox({ sandboxId: box.id, domain: fake.domain, accessToken: box.token, trafficToken: box.trafficToken, sandboxUrl: fake.sandboxUrl }).tool(op, input);
};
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
 * folders when it is opened, adding up how much disk an account takes, looking for links scripts left behind, and checking that a folder a client names is inside the account. None of them reads or changes a file for a task.
 */
const FINE = /accountSandbox\/localFiles|Object\.provision|services\/accountStorage|walkAccount|accountCwdDenied/;
/** Programs of this machine that were started in one of these folders, or with one as an argument. */
const started = () => spawnLog().filter((c) => !/lib\/fake-e2b/.test(c.stack)).filter((c) => [c.cwd ?? '', ...c.command.split(/[\s'"=:]+/)].some((p) => diskSpy().forbidden.some((f) => f(p))))
  .map((c) => ({ fn: `${c.fn} ${c.command.slice(0, 80)} in`, path: c.cwd ?? '', stack: c.stack }));
const touched = () => [...new Set([...diskSpy().log, ...started()].filter((t) => !FINE.test(t.stack)).map((t) => `${t.fn} ${t.path.split(env.root).join('')} ${t.stack.split('\n').filter((l) => /\/src\//.test(l)).slice(0, 3).map((l) => l.trim().replace(/^at (\S+ )?.*\/src\//, '$1')).join(' < ')}`))];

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
    expect(touched()).toEqual([]);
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

  it('a reader that still uses the local disk is caught', async () => {
    const { enterAccountSandbox } = await import('../src/accountSandbox/gate.js');
    const { applyPatchProvider } = await import('../src/tools/builtin/applyPatch.js');
    await E.scope.runWithAccount(user, async () => {
      const leave = await enterAccountSandbox();
      await applyPatchProvider.tools()[0].execute({ patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n*** End Patch' }, { execMode: 'host', cwd: '/work', sessionId: 's', userId: user } as any);
      leave();
    });
    expect(touched().join('\n')).toMatch(/readFile \/work\/a\.txt .*applyPatch/);
  });

  it('the watch over this machine also sees programs that are started in the work folder', async () => {
    const { spawnSync } = await import('node:child_process');
    spawnSync(process.execPath, ['--version'], { cwd: '/work' }); spawnSync(process.execPath, ['--version', `--x=${accountDir(user, 'workspace')}`]);
    expect(started()).toHaveLength(2);
  });

  it('when nobody can say where the files are, tools touch neither place; the rest goes on', async () => {
    quietly(() => { mkdirSync(accountDir(user, 'workspace'), { recursive: true }); writeFileSync(accountDir(user, 'workspace', 'old.txt'), 'old'); });
    cloud.state.down = true;
    try {
      const r = await ask(user, [[{ name: 'read_file', args: { path: 'old.txt' } }, { name: 'write_file', args: { path: 'new.txt', content: 'x' } }, { name: 'list_dir', args: {} }, { name: 'search_files', args: { pattern: 'o' } }, { name: 'glob_files', args: { pattern: '*' } }],
        [{ name: 'list_dir', args: { path: accountDir(user, 'workspace') } }, { name: 'remember', args: { action: 'add', fact: 'The user likes tea.' } }]]);
      expect(r.run.follow?.status).toBe('done');
      for (const text of r.results.slice(0, 6)) expect(text).toContain('it cannot be checked right now where the files of this account are');
      expect(r.results[6]).not.toContain('Error');
      const list = await E.client.call(user, 'GET', `/agent/workspace/list?sessionId=${randomUUID()}`);
      expect([list.status, list.json.code]).toEqual([503, 'SANDBOX_UNKNOWN']);
    } finally { cloud.state.down = false; }
    expect(touched()).toEqual([]);
    expect(quietly(() => existsSync(accountDir(user, 'workspace', 'new.txt')))).toBe(false);
  });

  describe('the host cannot be asked', () => {
    const unlisted = () => path.join(env.home, 'account-sandbox-unlisted', `${user}.json`);
    const record = () => accountDir(user, 'account-sandbox.json');
    /** One task that reads a file of this machine. `answers` = the host still answers during it. */
    const look = async (answers: boolean) => { cloud.state.down = !answers; try { return await ask(user, [[{ name: 'read_file', args: { path: 'old.txt' } }]]); } finally { cloud.state.down = false; } };
    const UNKNOWN = 'it cannot be checked right now where the files of this account are';
    /** Past the minute for which an answer is kept in memory. */
    const later = () => { const real = Date.now, from = real(); return vi.spyOn(Date, 'now').mockImplementation(() => real() + 61_000 + (real() - from)); };
    beforeEach(() => quietly(() => { mkdirSync(accountDir(user, 'workspace'), { recursive: true }); writeFileSync(accountDir(user, 'workspace', 'old.txt'), 'from here'); }));
    afterEach(() => { vi.restoreAllMocks(); });
    const saidNoOnce = async () => { cloud.account(user).enrolled = false; const r = await look(true); expect(r.results[0]).toContain('from here'); expect(existsSync(unlisted())).toBe(true); later(); return r; };

    it('last answer "not on the list", never had a sandbox here: works with this machine, and is told exactly the same', async () => {
      const before = await saidNoOnce();
      const r = await look(false);
      expect(r.results[0]).toContain('from here');
      const same = (x: typeof r) => JSON.stringify([x.sent[0].tools, systemOf(x.sent[0])]).replace(/\d\d:\d\d(:\d\d)?/g, 'TIME');
      expect(same(r)).toBe(same(before));
      cloud.state.down = true;
      vi.restoreAllMocks(); later();
      try { expect((await E.client.call(user, 'GET', '/agent/account-sandbox')).status).toBe(403); } finally { cloud.state.down = false; }
    });
    it('the same after a restart: the answer is read from the disk', async () => {
      await saidNoOnce();
      const { createAccountSandboxes } = await import('../src/accountSandbox/sandboxes.js'), gate = await import('../src/accountSandbox/gate.js');
      const running = gate.accountSandboxGate();
      const next = createAccountSandboxes({ host: { ...cloud.host, status: async () => { throw new Error('down'); } }, log: () => {} });
      try {
        await E.scope.runWithAccount(user, async () => { expect(await next.enrolled(user)).toBe(false); await gate.inAccountSandbox(async () => { expect(gate.sandboxWhere().kind).toBe('local'); }); });
      } finally { next.dispose(); gate.setAccountSandboxGate(running); }
    });
    it('never answered: not known', async () => {
      const r = await look(false);
      expect(r.results[0]).toContain(UNKNOWN); expect(existsSync(unlisted())).toBe(false);
    });
    it('the last answer cannot be read: not known', async () => {
      await saidNoOnce();
      for (const bad of ['', '{"version":1', '{"version":1,"account":"someone-else","enrolled":false}', '{"version":2}']) {
        writeFileSync(unlisted(), bad);
        expect((await look(false)).results[0]).toContain(UNKNOWN);
      }
    });
    it('a sandbox was opened here before, also when its record cannot be read: not known', async () => {
      await saidNoOnce();
      writeFileSync(record(), '');
      expect((await look(false)).results[0]).toContain(UNKNOWN);
      rmSync(record()); symlinkSync('account-sandbox.json', record()); // there, but nothing can be read from it
      expect((await look(false)).results[0]).toContain(UNKNOWN);
      rmSync(record());
      expect((await look(false)).results[0]).toContain('from here');
    });
    it('a sandbox was used by this process: not known, also without its record and after a clear "no"', async () => {
      await saidNoOnce();
      cloud.account(user).enrolled = true;
      const there = await ask(user, [[{ name: 'write_file', args: { path: 'there.txt', content: 't' } }]]);
      expect(there.results[0]).not.toContain('Error'); expect(existsSync(unlisted())).toBe(false);
      let ahead = 200_000;
      vi.restoreAllMocks(); const wall = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => wall() + ahead);
      expect((await look(false)).results[0]).toContain(UNKNOWN);
      cloud.account(user).enrolled = false; ahead += 61_000;
      expect((await look(true)).results[0]).toContain('from here'); // closed, this machine counts again
      expect(existsSync(unlisted())).toBe(true);
      rmSync(record()); ahead += 61_000;
      expect((await look(false)).results[0]).toContain(UNKNOWN);
    });
    it.skipIf(process.getuid?.() === 0)('an old answer that cannot be removed: not known, and it is not believed afterwards', async () => {
      await saidNoOnce();
      const folder = path.dirname(unlisted());
      cloud.account(user).enrolled = true;
      chmodSync(folder, 0o500);
      try {
        expect((await look(true)).results[0]).toContain(UNKNOWN);
        expect(JSON.parse(readFileSync(unlisted(), 'utf8')).enrolled).toBe(false); // still there and readable
        expect((await look(false)).results[0]).toContain(UNKNOWN);
      } finally { chmodSync(folder, 0o700); }
      expect((await look(true)).results[0]).toContain('from here'); // copied into the sandbox and read there
      expect(existsSync(unlisted())).toBe(false);
    });
    it('the host answers again: it is asked soon, not after a minute', async () => {
      await saidNoOnce();
      expect((await look(false)).results[0]).toContain('from here');
      cloud.account(user).enrolled = true;
      vi.restoreAllMocks(); const wall = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => wall() + 61_000 + 6000);
      expect(toolsOf((await look(true)).sent[0])).toContain('run_bash');
    });
  });

  it('a note library on this machine is not mentioned to an account that cannot reach it', async () => {
    const library = path.join(env.root, 'user-home', 'Forsion', 'Amadeus');
    mkdirSync(library, { recursive: true });
    try {
      const r = await ask(user, [[{ name: 'write_file', args: { path: 'notes.md', content: 'x' } }]]);
      expect(systemOf(r.sent[0])).toContain('## Your Cloud Computer');
      expect(systemOf(r.sent[0])).not.toContain(library);
      expect(systemOf(r.sent[0])).not.toContain('Amadeus Notes');
      expect(quietly(() => readFileSync(work(user, 'notes.md'), 'utf8'))).toBe('x');
      cloud.state.down = true;
      const asker = newUser();
      const unknown = await ask(asker, [[{ name: 'list_dir', args: {} }]]).finally(() => { cloud.state.down = false; });
      expect(unknown.results[0]).toContain('it cannot be checked right now');
      expect(systemOf(unknown.sent[0])).not.toContain(library);
      const other = newUser(); cloud.account(other).enrolled = false;
      expect(systemOf((await ask(other, [[{ name: 'list_dir', args: {} }]])).sent[0])).toContain(library);
    } finally { rmSync(path.join(env.root, 'user-home', 'Forsion'), { recursive: true, force: true }); }
  });

  it('commands run without a question, and with one where the conversation asks for it', async () => {
    const free = await ask(user, [[{ name: 'run_bash', args: { user_note: 'x', command: 'echo free' } }]]);
    expect(free.results[0]).toContain('free');
    const session = randomUUID(), asked: any[] = [];
    const script = E.fake.script(user, 'asks', steps([{ calls: [{ name: 'write_file', args: { path: 'a', content: '1' } }] }, { calls: [{ name: 'run_bash', args: { user_note: 'x', command: 'echo asked > b; cat b' } }] },
      { calls: [{ name: 'run_bash', args: { user_note: 'x', command: `echo ${'y'.repeat(4100)}` } }] }], 'done'));
    const { startRun } = await import('./helpers/multiAccountHarness.js');
    const started = await startRun(E.client, user, script, { sessionId: session, agentConfig: { approvalMode: 'auto-edit' } });
    const end = await E.client.follow(user, started.runId!, { timeoutMs: 50_000, until: (ev: any) => { if (ev.type === 'approval_request') asked.push(ev.payload); return false; } });
    expect(end.status).toBe('done');
    expect(asked.map((a) => a.preview)).toEqual(['$ echo asked > b; cat b']); // the long one was turned down without asking
    const last = JSON.parse(script.requests.at(-1)!.text).messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
    expect(last[1]).toContain('asked\n'); expect(last[2]).toContain('too long to be shown in full');
    expect(touched()).toEqual([]);
  });

  it('stopping a task stops its command with everything it started', async () => {
    const mark = `7${Math.floor(Math.random() * 1e6)}.25`;
    const script = E.fake.script(user, 'stop', steps([{ calls: [{ name: 'run_bash', args: { user_note: 'x', command: `sleep ${mark} & sleep ${mark}` } }] }], 'done'));
    const { startRun } = await import('./helpers/multiAccountHarness.js');
    const { execFileSync } = await import('node:child_process');
    const alive = () => { try { return execFileSync('pgrep', ['-f', `sleep ${mark}`]).toString().trim().split('\n').length; } catch { return 0; } };
    const started = await startRun(E.client, user, script, {});
    const following = E.client.follow(user, started.runId!, { timeoutMs: 50_000 });
    await vi.waitFor(() => { expect(alive()).toBeGreaterThan(1); }, { timeout: 20_000, interval: 500 }); // each look holds up the engine, which runs in this process
    await E.client.call(user, 'POST', `/agent/runs/${started.runId}/abort`);
    await following;
    await vi.waitFor(() => { expect(alive()).toBe(0); }, { timeout: 20_000, interval: 500 });
  });

  it('a file that changed after it was read is not overwritten', async () => {
    const r = await ask(user, [
      [{ name: 'write_file', args: { path: 'a.md', content: 'one\n' } }], [{ name: 'read_file', args: { path: 'a.md' } }],
      [{ name: 'run_bash', args: { user_note: 'x', command: 'echo from the user > a.md' } }],
      [{ name: 'write_file', args: { path: 'a.md', content: 'two\n' } }], [{ name: 'read_file', args: { path: 'a.md' } }], [{ name: 'write_file', args: { path: 'a.md', content: 'three\n' } }],
    ]);
    expect(r.results[3]).toMatch(/^Error: a\.md has changed since you last read it/);
    expect(r.results[4]).toContain('from the user'); expect(r.results[5]).toContain('wrote a.md');
  });

  it('says what is not saved and what was lost, and never that everything is fine', async () => {
    await ask(user, [[{ name: 'write_file', args: { path: 'kept.txt', content: 'k' } }]]);
    await vi.waitFor(() => { expect(cloud.saved(user)['kept.txt']).toBe('k'); }, { timeout: 20_000 });
    storage.state.failPuts = 1000;
    try {
      await ask(user, [[{ name: 'write_file', args: { path: 'late.txt', content: 'unsaved' } }]]);
      await vi.waitFor(async () => { expect((await E.client.call(user, 'GET', '/agent/account-sandbox')).json.failure).toBeTruthy(); }, { timeout: 20_000 });
      const during = await ask(user, [[{ name: 'list_dir', args: {} }]]);
      expect(systemOf(during.sent[0])).toContain('Files could not be saved since');
      expect(systemOf(during.sent[0])).toContain('Do not tell the user that their files are saved');
    } finally { storage.state.failPuts = 0; }
    // The machine goes away with that file in it
    await fetch(`${fake.apiUrl}/sandboxes/${cloud.account(user).box!.id}`, { method: 'DELETE', headers: { 'X-API-KEY': fake.apiKey } });
    const after = await ask(user, [[{ name: 'list_dir', args: {} }], [{ name: 'list_dir', args: {} }], [{ name: 'read_file', args: { path: 'kept.txt' } }]]);
    const said = `${systemOf(after.sent[0])}\n${after.results.join('\n')}`;
    expect(said).toMatch(/ended unexpectedly and was replaced\. Changes made to files after .* UTC were lost/);
    expect(after.results.at(-1)).toContain('k');
    expect(after.results.join('\n')).not.toContain('late.txt');
  });

  it('the time is used up: said once and plainly, memory still works', async () => {
    cloud.state.budget = { ...cloud.state.budget, reached: 'daily' };
    try {
      const r = await ask(user, [[{ name: 'run_bash', args: { user_note: 'x', command: 'id' } }, { name: 'remember', args: { action: 'add', fact: 'The user likes tea.' } }]]);
      expect(r.results[0]).toMatch(/^Error: today's time on the cloud computer is used up \(120 minutes a day\).*midnight.*Do not try again/s);
      expect(r.results[1]).not.toContain('Error');
    } finally { cloud.state.budget = { ...cloud.state.budget, reached: null }; }
  });

  it('the time runs out during a task: it gets some more minutes and is then stopped', async () => {
    const real = Date.now;
    let ahead = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
    try {
      const { startRun } = await import('./helpers/multiAccountHarness.js');
      const script = E.fake.script(user, 'limit', steps([{ calls: [{ name: 'run_bash', args: { user_note: 'x', command: 'echo go > started; sleep 40' } }] }], 'done'));
      const started = await startRun(E.client, user, script, {}), following = E.client.follow(user, started.runId!, { timeoutMs: 40_000 });
      await vi.waitFor(() => { expect(quietly(() => existsSync(work(user, 'started')))).toBe(true); }, { timeout: 20_000 });
      cloud.state.budget = { ...cloud.state.budget, reached: 'daily' };
      ahead = 11 * 60_000; // the next extension brings the news
      await vi.waitFor(async () => { expect((await E.client.call(user, 'GET', '/agent/account-sandbox')).json.budget.reached).toBe('daily'); }, { timeout: 15_000 });
      ahead = 22 * 60_000;
      const end = await following;
      expect([end.status, JSON.stringify(end.events.at(-1))]).toEqual(['error', expect.stringContaining('sandbox_time_limit')]);
      await vi.waitFor(async () => { expect((await cloudTool(user, 'list', { session: started.sessionId })).commands.every((c: any) => c.status.state !== 'running')).toBe(true); }, { timeout: 10_000 });
    } finally { clock.mockRestore(); cloud.state.budget = { ...cloud.state.budget, reached: null }; }
  });

  it('two accounts: no path, conversation or process number of one reaches the other', async () => {
    const other = newUser(), session = randomUUID();
    await ask(user, [[{ name: 'write_file', args: { path: 'secret.txt', content: 'of the first' } }], [{ name: 'run_background', args: { command: 'echo first; sleep 20' } }]], { sessionId: session }).then(async (a) => {
      const id = /process (p-\S+)/.exec(a.results.join('\n'))![1];
      const own = await ask(other, [[{ name: 'write_file', args: { path: 'mine.txt', content: 'of the second' } }, { name: 'read_file', args: { path: 'mine.txt' } }]]);
      expect(own.results[1]).toContain('of the second'); // its tools do work
      const b = await ask(other, [[{ name: 'read_file', args: { path: accountDir(user, 'workspace', 'secret.txt') } }, { name: 'read_file', args: { path: '/work/secret.txt' } }, { name: 'read_process_output', args: { process_id: id } }, { name: 'kill_process', args: { process_id: id } }]]);
      expect(b.results).toHaveLength(4);
      expect((await cloudTool(user, 'list', { session })).commands[0]).toMatchObject({ id, status: { state: 'running' } });
      for (const text of b.results) { expect(text).toMatch(/^Error: /); expect(text).not.toContain('of the first'); }
      expect((await E.client.call(other, 'GET', `/agent/workspace/read?sessionId=${session}&path=secret.txt`)).status).toBe(404);
    });
  });

  it('the file panel shows the whole work folder, also while the sandbox is closed', async () => {
    const session = randomUUID(), at = (p: string, q = '') => E.client.call(user, 'GET', `/agent/workspace/${p}?sessionId=${session}${q}`);
    const up = await E.client.call(user, 'POST', '/agent/workspace/upload', { body: { sessionId: session, files: [{ path: 'photo.txt', content: 'pic' }, { path: '../../x', content: 'no' }] } });
    expect(up.json).toMatchObject({ saved: 1, total: 2, errors: ['../../x: invalid path'], paths: [`/uploads/${session}/photo.txt`] });
    expect(Buffer.from((await at('read', '&path=photo.txt')).json.content, 'base64').toString()).toBe('pic');
    const r = await ask(user, [[{ name: 'run_bash', args: { user_note: 'x', command: 'echo report > report.docx; echo mine > photo.txt' } }]], { sessionId: session });
    expect(JSON.stringify(r.sent[0].messages)).toContain(`/work/uploads/${session}/photo.txt`); // the model learns where the attachment is
    const files = (res: any) => res.json.files.map((f: any) => f.path).sort();
    expect(files(await at('list'))).toEqual(['/photo.txt', '/report.docx', `/uploads/${session}/photo.txt`]);
    expect((await at('download', '&path=/report.docx')).text).toBe('report\n');
    const { sandboxAccess, enterAccountSandbox } = await import('../src/accountSandbox/gate.js');
    await E.scope.runWithAccount(user, async () => { const leave = await enterAccountSandbox(); const m = sandboxAccess()!.machine; leave(); await vi.waitFor(async () => { expect(await m.close('idle')).toBe(true); }, { timeout: 20_000 }); });
    expect(cloud.account(user).box).toBeNull();
    expect(files(await at('list'))).toEqual(['/photo.txt', '/report.docx', `/uploads/${session}/photo.txt`]);
    expect((await at('download', '&path=/report.docx')).text).toBe('report\n');
    expect((await at('read', '&path=/nope')).status).toBe(404);
    expect(cloud.account(user).box).toBeNull(); // looking did not start it
    expect((await E.client.call(user, 'POST', '/agent/workspace/delete', { body: { sessionId: session, path: '/report.docx' } })).json.ok).toBe(true);
    expect(files(await at('list'))).not.toContain('/report.docx');
    expect(touched()).toEqual([]);
  });

  it('a conversation that belonged to a project folder here: the folder is not read any more, the one in the sandbox is used', async () => {
    const old = accountDir(user, 'workspace', 'shop');
    await E.client.call(user, 'GET', '/agent/sessions');
    quietly(() => { mkdirSync(path.join(old, '.git'), { recursive: true }); writeFileSync(path.join(old, 'HUMAN.md'), 'OLD-LOCAL-RULES'); writeFileSync(path.join(old, 'AGENTS.md'), 'OLD-LOCAL-RULES'); writeFileSync(path.join(old, 'price.txt'), '5'); });
    const made = await E.client.call(user, 'POST', '/agent/sessions', { body: { title: 'shop', project_path: old } });
    expect(made.status).toBe(200);
    diskSpy().log.length = 0;
    const r = await ask(user, [[{ name: 'read_file', args: { path: 'price.txt' } }, { name: 'run_bash', args: { user_note: 'x', command: 'pwd' } }]], { sessionId: made.json.id ?? made.json.session?.id, agentConfig: { cwd: old } });
    expect(r.results.join('\n')).toMatch(/5[^]*\/work\/shop/);
    expect(r.sent.map((s: any) => JSON.stringify(s)).join('')).not.toContain('OLD-LOCAL-RULES');
    expect(touched()).toEqual([]);
  });

  it('skills, scripts of plugins, transcription and delegates work with its files', async () => {
    const r = await ask(user, [
      [{ name: 'run_bash', args: { user_note: 'x', command: 'echo "some words here" > words.txt; python3 -c "import wave; w = wave.open(\'talk.wav\', \'wb\'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b\'hello \' * 100)"' } }],
      [{ name: 'use_skill', args: { skill_id: 'counter' } }],
      [{ name: 'run_plugin_script', args: { skill: 'counter', script: 'scripts/count.mjs', args: ['words.txt', '--out=/work/result.txt', 'text/plain'] } }],
      [{ name: 'transcribe_audio', args: { path: '/work/talk.wav' } }],
      [{ name: 'delegate', args: { prompt: 'Count the files.', task: 'Count the files.', description: 'count' } }],
    ]);
    const [, skill, script, audio] = r.results;
    expect(skill).toMatch(/Skill folder: \/opt\/skills\/\S*counter/);
    expect(script).toContain('3 words, text/plain');
    const out = /(\/work\/plugin-output\/\w+)\/result\.txt/.exec(script)!;
    expect(quietly(() => readFileSync(work(user, out[0].slice('/work/'.length)), 'utf8'))).toBe('3');
    expect(script).not.toContain('.plugin-files');
    expect(audio).toContain('hello');
    expect(E.fake.asrCalls.at(-1)?.bytes).toBeGreaterThan(600);
    expect(touched()).toEqual([]);
    expect(quietly(() => readdirSync(accountDir(user)).filter((n) => n.startsWith('.plugin-files')))).toEqual([]);
  });

  it('put on the list while a task runs: that task stays here, the next one goes there; taken off again: the reverse', async () => {
    cloud.account(user).enrolled = false;
    const known = (await import('../src/accountSandbox/gate.js')).sandboxWhere;
    let kind = '';
    const first = await ask(user, [[{ name: 'write_file', args: { path: 'here.txt', content: 'h' } }], () => { cloud.account(user).enrolled = true; kind = E.scope.runWithAccount(user, () => known().kind); return [{ name: 'write_file', args: { path: 'here2.txt', content: 'h2' } }]; }]);
    expect(kind).toBe('local');
    expect(toolsOf(first.sent[0])).not.toContain('run_bash');
    expect(quietly(() => readFileSync(accountDir(user, 'workspace', 'here2.txt'), 'utf8'))).toBe('h2');
    // The answer of the host is remembered for a minute
    const real = Date.now;
    let ahead = 61_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead);
    try {
      diskSpy().log.length = 0;
      const second = await ask(user, [[{ name: 'list_dir', args: {} }], [{ name: 'write_file', args: { path: 'there.txt', content: 't' } }]]);
      expect(second.results[0]).toContain('here2.txt');
      expect(touched()).toEqual([]);
      await vi.waitFor(() => { expect(cloud.saved(user)['there.txt']).toBe('t'); }, { timeout: 20_000 });
      cloud.account(user).enrolled = false; ahead += 61_000;
      const third = await ask(user, [[{ name: 'list_dir', args: {} }]]);
      expect(toolsOf(third.sent[0])).not.toContain('run_bash');
      expect(third.results[0]).toContain('here2.txt'); expect(third.results[0]).not.toContain('there.txt');
      expect(cloud.account(user).box).toBeNull(); // saved and removed first
      expect(cloud.saved(user)['there.txt']).toBe('t');
    } finally { clock.mockRestore(); }
  });
});
