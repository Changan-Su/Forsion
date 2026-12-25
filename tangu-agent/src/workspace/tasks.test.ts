/** Task life cycle with a fake channel and fake model runs, over real records, real git and the real sandbox where there is one (darwin, linux). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChannelApprovalCard, ChannelTaskEvent } from '../channels/types.js';

const bus = vi.hoisted(() => ({ listeners: new Map<string, Set<(ev: any) => void>>(), aborted: [] as string[], shell: null as null | { shell: boolean; reason?: string } }));
vi.mock('../services/agentLoop.js', () => ({ abortRun: (id: string) => { bus.aborted.push(id); } }));
vi.mock('../services/eventBus.js', () => ({
  subscribe: (id: string, fn: (ev: any) => void) => { const set = bus.listeners.get(id) ?? new Set(); set.add(fn); bus.listeners.set(id, set); return () => set.delete(fn); },
}));
vi.mock('../services/remoteLock.js', async (original) => ({ ...await original<object>(), remoteLocked: () => false }));
vi.mock('../sandbox/workspaceSandbox.js', async (original) => {
  const real = await original<typeof import('../sandbox/workspaceSandbox.js')>();
  return { ...real, workspaceShellCapability: async () => bus.shell ?? await real.workspaceShellCapability() };
});
const probeHome = mkdtempSync(path.join(os.tmpdir(), 'tangu-tprobe-'));
vi.stubEnv('TANGU_HOME', probeHome);
const { WorkspaceTasks, inspectWorkspaceFolder } = await import('./tasks.js');
const { workspaceRun, workspaceToolNames } = await import('./runs.js');
const { readTask, saveTask, taskDir, taskId, listTasks } = await import('./taskStore.js');
const { withoutPaths } = await import('./taskText.js');
const { workspaceShellCapability } = await import('../sandbox/workspaceSandbox.js');
const usable = process.platform !== 'win32' && (await workspaceShellCapability()).shell;
vi.unstubAllEnvs();
rmSync(probeHome, { recursive: true, force: true });

const emit = (runId: string, type: string, payload: unknown): void => { for (const fn of [...(bus.listeners.get(runId) ?? [])]) fn({ seq: 1, type, payload }); };
const until = async (what: string, ready: () => unknown): Promise<void> => { for (let i = 0; i < 1200; i++) { if (ready()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`waited for: ${what}`); };

let base: string; let project: string; let plain: string; let remote: string;
let tasks: InstanceType<typeof WorkspaceTasks>;
let events: ChannelTaskEvent[]; let cards: Array<{ card: ChannelApprovalCard; respond: (a: 'approve' | 'reject') => boolean }>; let settled: string[]; let runs: any[]; let notices: any[];
let refuse: boolean;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function open(): InstanceType<typeof WorkspaceTasks> {
  return new WorkspaceTasks({
    kind: 'org', locale: () => 'en',
    driver: {
      onTaskEvent: async (_a: string, _p: string, ev: ChannelTaskEvent) => { if (refuse) throw new Error('offline'); events.push(ev); },
      sendApproval: async (_a: string, _p: string, card: ChannelApprovalCard, respond: any) => { cards.push({ card, respond }); return { ok: true }; },
      settleApproval: (_a: string, _p: string, _id: string, outcome: string) => { settled.push(outcome); },
    } as any,
    createSession: async () => 'session-1',
    startRun: async (r) => { runs.push(r); },
    runLive: async () => true,
    notifyOwner: async (_u, _s, m) => { notices.push(m); return true; },
  });
}
const offer = (key: string, root = plain, extra: object = {}) => tasks.offer({
  grant: { root, autonomy: 'workspace', requester: { id: 'u2', name: 'Kim' }, taskKey: key, ...extra }, accountId: 'acc', peerId: 'room', userId: 'owner', modelId: 'm', agentSlug: 'helper', request: 'please fix it', chatRunId: `chat-${key}`,
});
/** Offer, the chat turn starts it, the background run exists. */
async function begin(key: string, root = plain, extra: object = {}): Promise<{ id: string; run: any; handle: NonNullable<ReturnType<typeof workspaceRun>>['handle'] }> {
  const made = offer(key, root, extra) as { id: string };
  tasks.bind(made.id);
  const before = runs.length;
  expect(await workspaceRun(`chat-${key}`)!.handle.start!({ title: `Work ${key}`, brief: 'Do it' })).toMatch(/^Started/);
  await until(`run of ${key}`, () => runs.length > before);
  const run = runs.find((r) => r.workspaceTask === made.id);
  return { id: made.id, run, handle: workspaceRun(run.runId)!.handle };
}
const states = (key: string): string[] => events.filter((e) => e.taskKey === key && !e.step).map((e) => e.state);
const last = (key: string): ChannelTaskEvent => events.filter((e) => e.taskKey === key).at(-1)!;

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'tangu-wtask-')));
  vi.stubEnv('HOME', path.join(base, 'home')); vi.stubEnv('TANGU_HOME', path.join(base, 'engine')); vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('FORSION_AMADEUS_VAULT', path.join(base, 'notes'));
  project = path.join(base, 'project'); plain = path.join(base, 'plain'); remote = path.join(base, 'remote.git');
  for (const d of ['home', 'engine', 'notes', 'project', 'plain']) mkdirSync(path.join(base, d));
  writeFileSync(path.join(base, 'home', '.gitconfig'), '[user]\n name = Owner\n email = owner@example.invalid\n');
  writeFileSync(path.join(plain, 'keep.txt'), 'keep');
  events = []; cards = []; settled = []; runs = []; notices = []; refuse = false; bus.aborted = []; bus.listeners.clear(); bus.shell = { shell: false };
  tasks = open();
});
afterEach(async () => {
  tasks.stopAll();
  await until('tasks to end', () => !existsSync(path.join(base, 'engine', 'workspaces')) || listTasks('org').every((r) => !['queued', 'running', 'waiting_owner'].includes(r.state)));
  vi.unstubAllEnvs(); vi.useRealTimers(); rmSync(base, { recursive: true, force: true, maxRetries: 3 });
}, 60_000);
function makeRepo(): void {
  git(base, 'init', '-q', '--bare', '-b', 'main', remote); git(project, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(project, 'app.txt'), 'hello\n'); writeFileSync(path.join(project, 'check.sh'), 'grep -q better app.txt\n');
  git(project, 'add', '-A'); git(project, 'commit', '-qm', 'first'); git(project, 'remote', 'add', 'origin', remote); git(project, 'push', '-q', '-u', 'origin', 'main');
}

describe('grants', () => {
  it('starts nothing for a grant that is incomplete, and nothing on a channel without task events', () => {
    for (const bad of [{ taskKey: '' }, { root: 'relative' }, { requester: null }, { autonomy: 'all' }]) expect(offer('x', plain, bad as any), JSON.stringify(bad)).toBeNull();
    const mute = new WorkspaceTasks({ kind: 'org', locale: () => 'en', driver: {} } as any);
    expect(mute.offer({ grant: { root: plain, autonomy: 'workspace', requester: { id: 'u', name: 'U' }, taskKey: 'y' } } as any)).toBeNull();
    expect(workspaceRun('chat-x')).toBeUndefined();
  });
  it('a message delivered twice starts once, also after a restart and with an unreadable record', async () => {
    const made = offer('a') as { id: string };
    expect(offer('a')).toBe('duplicate');
    expect(open().offer({ grant: { root: plain, autonomy: 'workspace', requester: { id: 'u2', name: 'Kim' }, taskKey: 'a' }, accountId: 'other', peerId: 'x', userId: 'o', modelId: 'm', agentSlug: 's', request: '', chatRunId: 'again' })).toBe('duplicate');
    writeFileSync(path.join(taskDir(made.id), 'task.json'), '');
    expect(offer('a')).toBe('duplicate');
  });
  it('a message taken by an engine that died before the chat run existed can come again; any other cannot', async () => {
    const made = offer('a') as { id: string };
    const host = (tasks as any).host;
    host.runLive = async () => null;
    expect(await tasks.abandoned('a')).toBe(false); // this engine is alive and may be about to write the chat run
    host.runLive = async () => true;
    const file = path.join(taskDir(made.id), 'task.json');
    writeFileSync(file, JSON.stringify({ ...readTask(made.id)!, engine: '999999:1' }));
    expect(await tasks.abandoned('a')).toBe(false); // its chat run is there and is picked up from the queue
    host.runLive = async () => null;
    expect(await tasks.abandoned('a')).toBe(true);
    expect(offer('a')).toEqual({ id: made.id });
  });
  it('the chat turn can start one task, and nothing after it ended', async () => {
    const { id } = await begin('a');
    expect(await workspaceRun('chat-a')!.handle.start!({ title: 't', brief: 'b' })).toContain('already been started');
    const other = offer('b') as { id: string };
    tasks.bind(other.id);
    emit('chat-b', 'done', { content: 'just an answer' });
    expect(workspaceRun('chat-b')).toBeUndefined();
    expect(readTask(other.id)!.state).toBe('closed');
    expect(states('b')).toEqual([]);
    expect(states('a')).toEqual(['queued']);
    expect(readTask(id)!.state).toBe('running');
  });
  it('refuses protected folders in words without the path', async () => {
    const made = offer('n', path.join(base, 'notes')) as { id: string };
    tasks.bind(made.id);
    const said = await workspaceRun('chat-n')!.handle.start!({ title: 't', brief: 'b' });
    expect(said).toContain('cannot be used');
    expect(said).not.toContain(base);
    await expect(inspectWorkspaceFolder(path.join(base, 'home'))).rejects.toThrow('cannot be a workspace');
  });
});

describe('life of a task', () => {
  it('reports in order with a running number, relative names and the result', async () => {
    const { run } = await begin('a');
    emit(run.runId, 'tool_call', { name: 'read_file', arguments: { path: `${plain}/keep.txt` } });
    emit(run.runId, 'tool_call', { name: 'read_file', arguments: '{"path":"other"}' });
    emit(run.runId, 'tool_call', { name: 'write_file', arguments: { path: `${plain}/sub/new.txt` } });
    emit(run.runId, 'done', { content: `Wrote ${plain}/sub/new.txt and ${path.join(base, 'home')}/x/secret.txt` });
    await until('done', () => last('a')?.state === 'done');
    const mine = events.filter((e) => e.taskKey === 'a');
    expect(mine.map((e) => e.seq)).toEqual(mine.map((_, i) => i + 1));
    expect(mine.filter((e) => e.step).map((e) => [e.step!.index, e.step!.text])).toEqual([[0, 'Starting'], [1, 'Looking at files'], [2, 'Editing sub/new.txt']]);
    expect(last('a').result).toEqual({ text: 'Wrote sub/new.txt and secret.txt', tests: 'not_run' });
    expect(workspaceRun(run.runId)).toBeUndefined();
    expect(run.message).toContain('please fix it');
  });
  it('works on one plain folder at a time, and withdrawing ends the running and the waiting one', async () => {
    const first = await begin('a');
    const second = offer('b') as { id: string }; tasks.bind(second.id);
    await workspaceRun('chat-b')!.handle.start!({ title: 'B', brief: 'b' });
    await new Promise((r) => setTimeout(r, 100));
    expect(runs).toHaveLength(1);
    expect(await tasks.cancel('b')).toBe('stopped');
    expect(await tasks.cancel('a')).toBe('stopped');
    await until('both', () => last('a').state === 'cancelled' && last('b').state === 'cancelled');
    expect(runs).toHaveLength(1);
    expect(bus.aborted).toContain(first.run.runId);
    expect(await first.handle.remove!({ path: 'keep.txt', reason: '' })).toContain('has ended');
    emit(first.run.runId, 'done', { content: 'late' });
    expect(last('a').state).toBe('cancelled');
    expect(await tasks.cancel('a')).toBe('over');
  });
  it('the result is what was said after the last tool call', async () => {
    const said = async (key: string, payload: object): Promise<string> => {
      const { run } = await begin(key); emit(run.runId, 'done', payload); await until('done', () => last(key).state === 'done'); return last(key).result!.text;
    };
    expect(await said('a', { content: 'Let me look.\n\nFixed it.', toolOffsets: [{ id: '1', offset: 0 }, { id: '2', offset: 12 }] })).toBe('Fixed it.');
    expect(await said('b', { content: 'All in one go.', toolOffsets: [{ id: '1', offset: 14 }] })).toBe('All in one go.');
  });
  it('a withdrawal that comes when the work is already done leaves it done', async () => {
    makeRepo();
    const { run } = await begin('a', project);
    emit(run.runId, 'done', { content: 'finished' });
    expect(await tasks.cancel('a')).toBe('over');
    expect(last('a')).toMatchObject({ state: 'done', result: { text: 'finished' } });
  });
  it('says which branch was pushed when the work is stopped afterwards', async () => {
    const { id } = await begin('a');
    (tasks as any).live.get(id).rec.pushed = { branch: 'fix/x', sha: 'f'.repeat(40) };
    await tasks.cancel('a');
    expect(last('a')).toMatchObject({ state: 'cancelled', result: { branch: 'fix/x', pushed: true } });
  });
  it('a withdrawal that arrives first keeps the message from starting anything', async () => {
    expect(await tasks.cancel('later')).toBe('unknown');
    expect(offer('later')).toBe('duplicate');
    expect(await tasks.cancel('later')).toBe('unknown'); // asked again after a lost reply: still nothing to report from here
    expect(tasks.continue('later')).toBe('unknown');
    const chat = offer('chat only') as { id: string };
    tasks.bind(chat.id);
    expect(await tasks.cancel('chat only')).toBe('stopped');
    expect(bus.aborted).toContain('chat-chat only');
    expect(events.some((e) => e.taskKey === 'chat only' || e.taskKey === 'later')).toBe(false);
  });
  it('stops at its time limit, keeps the work and can be continued; waiting for the owner does not count', async () => {
    const { id, run, handle } = await begin('a', plain, { maxMinutes: 1 });
    const rec = readTask(id)!;
    const asked = handle.remove!({ path: 'keep.txt', reason: 'old' });
    await until('card', () => cards.length === 1);
    expect(last('a').state).toBe('waiting_owner');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(last('a').state).toBe('waiting_owner');
    cards[0].respond('reject');
    expect(await asked).toContain('declined');
    await vi.advanceTimersByTimeAsync(61_000);
    vi.useRealTimers();
    await until('time out', () => last('a').state === 'timed_out');
    expect(bus.aborted).toContain(run.runId);
    expect(tasks.continue('a')).toBe('continued');
    expect(tasks.continue('a')).toBe('not_waiting');
    await until('second run', () => runs.length === 2);
    expect(runs[1]).toMatchObject({ sessionId: 'session-1', workspaceTask: rec.id });
    expect(runs[1].message).toContain('continue');
    emit(runs[1].runId, 'done', { content: 'ok' });
    await until('done', () => last('a').state === 'done');
    expect(tasks.continue('a')).toBe('not_waiting');
  });
  it('after a restart unfinished work is reported as failed and not run again; unsent events arrive then', async () => {
    refuse = true;
    const { id, run } = await begin('a');
    tasks.detach();
    emit(run.runId, 'error', { aborted: true, interrupted: 'exit' });
    const rec = readTask(id)!;
    expect(rec.unsent.map((e) => e.state)).toEqual(['queued', 'running']);
    // The record of an engine process that is gone.
    writeFileSync(path.join(taskDir(id), 'task.json'), JSON.stringify({ ...rec, engine: '999999:1' }));
    refuse = false; tasks = open();
    await tasks.startUp();
    await until('failed', () => last('a')?.state === 'failed');
    expect(events.map((e) => [e.state, e.seq])).toEqual([['queued', 1], ['running', 2], ['failed', 3]]);
    expect(last('a').result!.text).toContain('restarted');
    expect(runs).toHaveLength(1);
    expect(offer('a')).toBe('duplicate');
  });
  it('removes a finished task after a week, but tells the owner first when commits were not pushed', async () => {
    const finish = async (key: string, change: object): Promise<string> => {
      const { id, run } = await begin(key); emit(run.runId, 'done', { content: 'x' });
      await until('done', () => last(key).state === 'done' && !readTask(id)!.unsent.length);
      const rec = readTask(id)!; saveTask({ ...rec, finishedAt: Date.now() - 8 * 86_400_000, ...change }); return id;
    };
    const plainOne = await finish('a', {}); const kept = await finish('b', { head: 'f'.repeat(40) });
    await tasks.startUp();
    expect(existsSync(taskDir(plainOne))).toBe(false);
    expect(existsSync(taskDir(kept))).toBe(true);
    expect(notices).toHaveLength(1);
    await tasks.startUp();
    expect(notices).toHaveLength(1);
    expect(existsSync(taskDir(kept))).toBe(true);
    saveTask({ ...readTask(kept)!, noticeAt: Date.now() - 2 * 86_400_000 });
    await tasks.startUp();
    expect(existsSync(taskDir(kept))).toBe(false);
  });
});

describe('what needs the owner', () => {
  it('deletes a file that was there before only after approval, and only if it is still the same', async () => {
    const { handle } = await begin('a');
    const call = async (answer: 'approve' | 'reject', meanwhile = (): void => {}): Promise<string> => { const n = cards.length; const p = handle.remove!({ path: 'keep.txt', reason: 'old' }); await until('card', () => cards.length > n); meanwhile(); cards[n].respond(answer); return p; };
    expect(await call('reject')).toContain('declined');
    expect(await call('approve', () => writeFileSync(path.join(plain, 'keep.txt'), 'changed since'))).toContain('nothing was deleted');
    expect(readFileSync(path.join(plain, 'keep.txt'), 'utf8')).toBe('changed since');
    expect(await call('approve')).toBe('Deleted keep.txt.');
    expect(existsSync(path.join(plain, 'keep.txt'))).toBe(false);
    expect(cards[0].card).toMatchObject({ ownerOnly: true, taskKey: 'a', toolName: 'workspace_delete' });
    expect(cards[0].card.preview).not.toContain(base);
    for (const out of ['../project', '.', '/etc/hosts']) await expect(handle.remove!({ path: out, reason: '' })).rejects.toThrow('outside the workspace');
    expect(cards[0].respond('approve')).toBe(false);
  });
  it('a card nobody can answer any more is closed when the task is withdrawn', async () => {
    const { handle } = await begin('a');
    const p = handle.remove!({ path: 'keep.txt', reason: '' });
    await until('card', () => cards.length === 1);
    await tasks.cancel('a');
    expect(await p).toContain('has ended');
    await until('settled', () => settled.length === 1);
    expect(settled).toEqual(['cancelled']);
    expect(cards[0].respond('approve')).toBe(false);
    expect(existsSync(path.join(plain, 'keep.txt'))).toBe(true);
  });
  it('pushes the commit that was shown to a new branch, with the numbers counted here (file tools only)', async () => {
    makeRepo();
    const { id, run, handle } = await begin('a', project);
    const copy = path.join(taskDir(id), 'copy');
    expect(run.cwd).toBe(copy);
    expect(workspaceToolNames(workspaceRun(run.runId)!.domain)).toEqual(['workspace_changes', 'workspace_push']);
    expect(await handle.push!({ branch: 'fix/a', message: 'm' })).toContain('nothing to push');
    writeFileSync(path.join(copy, 'app.txt'), 'hello\nbetter\n'); writeFileSync(path.join(copy, 'new.txt'), 'n\n');
    expect(await handle.changes!({})).toMatch(/M app\.txt[\s\S]*\?\? new\.txt[\s\S]*\+better/);
    expect(await handle.push!({ branch: 'main', message: 'm' })).toContain('shared branch');
    const p = handle.push!({ branch: 'fix/a', message: 'Better' });
    await until('card', () => cards.length === 1);
    expect(cards[0].card.change).toEqual({ files: 2, added: 2, removed: 0, names: ['app.txt', 'new.txt'], branch: 'fix/a', tests: 'not_run' });
    expect(cards[0].card.preview).toContain('No tests were run');
    expect(git(remote, 'branch', '--list')).not.toContain('fix/a');
    writeFileSync(path.join(copy, 'late.txt'), 'after the question'); // not part of what the owner sees
    cards[0].respond('approve');
    expect(await p).toContain('Pushed to the new branch fix/a');
    expect(git(remote, 'ls-tree', '--name-only', 'fix/a')).toBe('app.txt\ncheck.sh\nnew.txt');
    emit(run.runId, 'done', { content: 'Finished' });
    await until('done', () => last('a').state === 'done');
    expect(last('a').result).toEqual({ text: 'Finished', branch: 'fix/a', pushed: true, files: 2, added: 2, removed: 0, tests: 'not_run' });
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('hello\n');
  }, 60_000);
});

describe.runIf(usable)('with the command line (darwin, linux)', { timeout: 120_000 }, () => {
  beforeEach(() => { bus.shell = null; makeRepo(); });
  it('counts a test run only for the files it saw', async () => {
    const { id, run, handle } = await begin('a', project);
    const copy = path.join(taskDir(id), 'copy');
    const card = async (): Promise<ChannelApprovalCard> => { const n = cards.length; const p = handle.push!({ branch: `fix/${n}`, message: 'm' }); await until('card', () => cards.length > n); cards[n].respond('reject'); await p; return cards[n].card; };
    expect(await handle.run!({ command: 'sh check.sh', test: true })).toContain('[Exit code 1]');
    writeFileSync(path.join(copy, 'app.txt'), 'better\n');
    expect((await card()).change!.tests).toBe('not_run');
    expect(await handle.run!({ command: 'sh check.sh && echo ok', test: true })).toBe('ok\n\n[Exit code 0]');
    const shown = await card();
    expect(shown.change!.tests).toBe('passed');
    expect(shown.preview).toContain('Tests passed: sh check.sh && echo ok');
    expect(await handle.run!({ command: 'echo more >> app.txt; exit 3' })).toBe('[Exit code 3]');
    expect((await card()).change!.tests).toBe('not_run');
    emit(run.runId, 'done', { content: 'x' });
    await until('done', () => last('a').state === 'done');
    expect(last('a').result).toMatchObject({ pushed: false, tests: 'not_run', files: 1 });
  });
  it('points a failed git push at workspace_push', async () => {
    const { id, handle } = await begin('a', project);
    const said = await handle.run!({ command: 'git push -u origin fix/one' });
    expect(said).toContain('call workspace_push');
    expect(said).not.toContain('[Exit code 0]');
    expect(await handle.run!({ command: 'echo git push; exit 3' })).toContain('[Exit code 3]');
    expect(await handle.run!({ command: 'git status; exit 3' })).not.toContain('workspace_push');
    expect(await handle.run!({ command: 'git push origin x || true' })).toContain('workspace_push');
    await tasks.cancel('a');
    expect(existsSync(taskDir(id))).toBe(true);
  });
  it('withdrawing ends a running command and what it started', async () => {
    const { id, handle } = await begin('a', project);
    const beat = path.join(taskDir(id), 'copy', 'beat');
    const p = handle.run!({ command: '(while :; do date +%s%N > beat; sleep 0.05; done) & sleep 60' });
    await until('beat', () => existsSync(beat));
    await tasks.cancel('a');
    expect(await p).toMatch(/Stopped/);
    const at = readFileSync(beat, 'utf8');
    await new Promise((r) => setTimeout(r, 300));
    expect(readFileSync(beat, 'utf8')).toBe(at);
    expect(last('a').state).toBe('cancelled');
    expect(readTask(id)!.sandboxes).toEqual([]);
  });
  it('a command that hangs is stopped at its limit and leaves the task usable', async () => {
    const { handle } = await begin('a', project);
    expect(await handle.run!({ command: 'echo begin; sleep 60', timeoutMs: 1500 })).toBe('begin\n\n[Stopped: it reached its time limit]');
    expect(await handle.run!({ command: 'echo next' })).toContain('next');
  });
  it('commands in a plain folder can read it but not write it', async () => {
    const { run, handle } = await begin('a', plain);
    expect(workspaceToolNames(workspaceRun(run.runId)!.domain)).toEqual(['workspace_run', 'workspace_delete']);
    expect(await handle.run!({ command: 'cat keep.txt; rm keep.txt; echo x > new.txt' })).toMatch(/^keep/);
    expect([existsSync(path.join(plain, 'keep.txt')), existsSync(path.join(plain, 'new.txt'))]).toEqual([true, false]);
  });
});

describe('texts for other people', () => {
  it('lose the paths of this computer', () => {
    vi.stubEnv('TANGU_HOME', '/Users/someone/engine home');
    expect(withoutPaths('see /work/my app/src/a.ts, /work/my app and /Users/someone/engine home/config.json', ['/work/my app'])).toBe('see src/a.ts, . and config.json');
    expect(withoutPaths('open file:///Users/x/Desktop/a.txt and C:\\Users\\x\\b.txt or ~/c/d.md', [])).toBe('open a.txt and b.txt or d.md');
    expect(withoutPaths('error:/Users/x/y.ts:3', [])).toBe('error:y.ts:3');
    expect(withoutPaths('https://example.com/usr/bin and src/usr/x and a/b', [])).toBe('https://example.com/usr/bin and src/usr/x and a/b');
  });
  it('ids are stable per channel and key', () => {
    expect(taskId('org', 'a')).toBe(taskId('org', 'a'));
    expect(new Set([taskId('org', 'a'), taskId('org2', 'a'), taskId('org', 'b')]).size).toBe(3);
  });
});
