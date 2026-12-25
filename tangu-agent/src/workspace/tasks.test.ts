/** Task life cycle with a fake channel and fake model runs, over real records, real git and the real sandbox where there is one (darwin, linux). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, promises, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChannelApprovalCard, ChannelTaskEvent } from '../channels/types.js';

const bus = vi.hoisted(() => ({ listeners: new Map<string, Set<(ev: any) => void>>(), aborted: [] as string[], shell: null as null | { shell: boolean; reason?: string }, stuck: false, fakeBox: false, opened: 0, stopTries: 0, leftovers: [] as string[], bytes: null as null | number }));
vi.mock('../services/agentLoop.js', () => ({ abortRun: (id: string) => { bus.aborted.push(id); } }));
vi.mock('../services/eventBus.js', () => ({
  subscribe: (id: string, fn: (ev: any) => void) => { const set = bus.listeners.get(id) ?? new Set(); set.add(fn); bus.listeners.set(id, set); return () => set.delete(fn); },
}));
vi.mock('../services/remoteLock.js', async (original) => ({ ...await original<object>(), remoteLocked: () => false }));
vi.mock('../sandbox/workspaceSandbox.js', async (original) => {
  const real = await original<typeof import('../sandbox/workspaceSandbox.js')>();
  const stop = async (): Promise<void> => { bus.stopTries++; if (bus.stuck) throw new Error('Some processes of the workspace could not be stopped'); };
  return {
    ...real, workspaceShellCapability: async () => bus.shell ?? await real.workspaceShellCapability(),
    openWorkspaceSandbox: async (o: any) => (bus.fakeBox ? { id: `box-${++bus.opened}`, root: o.root, scratch: '/nowhere', stopReason: () => null, stopCommands: stop, stop, dispose: stop } : real.openWorkspaceSandbox(o)),
    stopLeftoverWorkspaceProcesses: async (id: string) => { await stop(); bus.leftovers.push(id); },
  };
});
vi.mock('./gitCopy.js', async (original) => { const real = await original<typeof import('./gitCopy.js')>(); return { ...real, copyBytes: async (source: string) => bus.bytes ?? await real.copyBytes(source) }; });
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
let refuse: boolean; let still: undefined | ((grant: any) => boolean | Promise<boolean>);
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function open(): InstanceType<typeof WorkspaceTasks> {
  return new WorkspaceTasks({
    kind: 'org', locale: () => 'en',
    driver: {
      onTaskEvent: async (_a: string, _p: string, ev: ChannelTaskEvent) => { if (refuse) throw new Error('offline'); events.push(ev); },
      sendApproval: async (_a: string, _p: string, card: ChannelApprovalCard, respond: any) => { cards.push({ card, respond }); return { ok: true }; },
      settleApproval: (_a: string, _p: string, _id: string, outcome: string) => { settled.push(outcome); },
      ...(still ? { workspaceStillGranted: (_a: string, _p: string, grant: any) => still!(grant) } : {}),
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
  vi.stubEnv('HOME', path.join(base, 'home')); vi.stubEnv('USERPROFILE', path.join(base, 'home')); vi.stubEnv('TANGU_HOME', path.join(base, 'engine')); vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('FORSION_AMADEUS_VAULT', path.join(base, 'notes'));
  project = path.join(base, 'project'); plain = path.join(base, 'plain'); remote = path.join(base, 'remote.git');
  for (const d of ['home', 'engine', 'notes', 'project', 'plain']) mkdirSync(path.join(base, d));
  writeFileSync(path.join(base, 'home', '.gitconfig'), '[user]\n name = Owner\n email = owner@example.invalid\n');
  writeFileSync(path.join(plain, 'keep.txt'), 'keep');
  events = []; cards = []; settled = []; runs = []; notices = []; refuse = false; still = undefined; bus.stuck = false; bus.fakeBox = false; bus.leftovers = []; bus.bytes = null; bus.aborted = []; bus.listeners.clear(); bus.shell = { shell: false };
  tasks = open();
});
afterEach(async () => {
  bus.stuck = false;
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
  it('offers that started nothing are limited, per person and in all; a message known already stays known', () => {
    const by = (key: string, who: string) => offer(key, plain, { requester: { id: who, name: who } });
    for (let i = 0; i < 10; i++) expect(by(`a${i}`, 'u0')).toHaveProperty('id');
    expect(by('one more', 'u0')).toBeNull();
    expect(by('a0', 'u0')).toBe('duplicate');
    for (let i = 0; i < 30; i++) expect(by(`b${i}`, `u${1 + (i % 5)}`)).toHaveProperty('id');
    expect(by('any', 'u9')).toBeNull();
    const first = listTasks('org').find((r) => r.taskKey === 'a0')!;
    saveTask({ ...first, state: 'closed', finishedAt: Date.now() });
    expect(by('any', 'u9')).toHaveProperty('id');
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
  it('a withdrawal that comes after the outcome leaves it; one that comes while the work is still being collected counts', async () => {
    makeRepo();
    const first = await begin('a', project);
    emit(first.run.runId, 'done', { content: 'finished' });
    await until('done', () => last('a').state === 'done');
    expect(await tasks.cancel('a')).toBe('over');
    expect(last('a')).toMatchObject({ state: 'done', result: { text: 'finished' } });
    const second = await begin('b', project);
    writeFileSync(path.join(taskDir(second.id), 'copy', 'new.txt'), 'n');
    emit(second.run.runId, 'done', { content: 'finished' });
    expect(await tasks.cancel('b')).toBe('stopped');
    expect(last('b').state).toBe('cancelled');
    expect(states('b')).not.toContain('done');
  });
  it('works at most 30 minutes, whatever the channel says', () => {
    for (const [asked, given] of [[240, 30], [undefined, 30], [5, 5], [Number.NaN, 30]] as const) expect(readTask((offer(`m${asked}`, plain, { maxMinutes: asked }) as { id: string }).id)!.maxMinutes).toBe(given);
  });
  it('is not over until everything it started is known to be gone', async () => {
    bus.shell = { shell: true }; bus.fakeBox = true;
    const { id, handle } = await begin('a');
    bus.stuck = true;
    const answer = tasks.cancel('a');
    await until('second try', () => bus.stopTries >= 2 && events.some((e) => e.step?.text === 'Stopping'));
    expect(readTask(id)).toMatchObject({ state: 'running', ending: { state: 'cancelled' }, sandboxes: [expect.any(String)] });
    expect(states('a')).not.toContain('cancelled');
    expect(await handle.remove!({ path: 'keep.txt', reason: '' })).toContain('has ended');
    bus.stuck = false;
    expect(await answer).toBe('stopped');
    expect(last('a').state).toBe('cancelled');
    expect(readTask(id)).toMatchObject({ state: 'cancelled', sandboxes: [] });
    expect(readTask(id)!.ending).toBeUndefined();
  });
  it('after a restart what is left of a task is stopped before its outcome is reported, the decided one if there was one', async () => {
    const left = async (key: string, change: object): Promise<string> => {
      const { id } = await begin(key, path.join(base, 'home', key)); tasks.detach();
      writeFileSync(path.join(taskDir(id), 'task.json'), JSON.stringify({ ...readTask(id)!, engine: '999999:1', unsent: [], sandboxes: [`box-of-${key}`], ...change }));
      tasks = open(); return id;
    };
    for (const d of ['a', 'b', 'c']) mkdirSync(path.join(base, 'home', d));
    const open1 = await left('a', {}); const decided = await left('b', { ending: { state: 'timed_out', text: 'late' } }); const over = await left('c', { state: 'done', finishedAt: Date.now() - 9 * 86_400_000 });
    events = []; bus.stuck = true;
    await tasks.startUp();
    expect(events.map((e) => [e.taskKey, e.state, e.step?.text])).toEqual(expect.arrayContaining([['a', 'running', 'Stopping'], ['b', 'running', 'Stopping']]));
    expect([open1, decided, over].map((id) => readTask(id)!.sandboxes.length)).toEqual([1, 1, 1]); // the finished one is not cleaned up either
    bus.stuck = false;
    await until('both', () => last('a')?.state === 'failed' && last('b')?.state === 'timed_out' && !readTask(over)!.sandboxes.length);
    expect(bus.leftovers.sort()).toEqual(['box-of-a', 'box-of-b', 'box-of-c']);
    expect(last('b').result!.text).toBe('late');
  });
  it('timed-out work with something left running is not continued, and its cancellation is reported once that is gone', async () => {
    const left = async (key: string): Promise<string> => {
      const { id } = await begin(key, path.join(base, 'home', key)); tasks.detach();
      writeFileSync(path.join(taskDir(id), 'task.json'), JSON.stringify({ ...readTask(id)!, engine: '999999:1', state: 'timed_out', finishedAt: Date.now(), unsent: [], sandboxes: [`box-of-${key}`] }));
      tasks = open(); return id;
    };
    for (const d of ['a', 'b', 'c']) mkdirSync(path.join(base, 'home', d));
    const ids = [await left('a'), await left('b'), await left('c')];
    events = []; bus.stuck = true;
    expect(tasks.continue('a')).toBe('not_waiting');
    expect(await tasks.cancel('a')).toBe('stopped'); // before the start-up
    await tasks.startUp();
    expect(await tasks.cancel('b')).toBe('stopped'); // while it is being stopped
    expect(tasks.continue('b')).toBe('not_waiting');
    expect(tasks.continue('c')).toBe('not_waiting');
    expect(events).toEqual([]);
    bus.stuck = false;
    await until('all gone', () => ids.every((id) => !readTask(id)!.sandboxes.length && !(tasks as any).recovering.has(id)));
    expect([states('a'), states('b'), states('c')]).toEqual([['cancelled'], ['cancelled'], []]);
    expect(tasks.continue('b')).toBe('not_waiting');
    expect(tasks.continue('c')).toBe('continued');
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
  it('tells the owner about changes that were left uncommitted before removing a copy, also after a failure', async () => {
    makeRepo();
    const ended = async (key: string, change: (copy: string) => void): Promise<string> => {
      const { id, run } = await begin(key, project); change(path.join(taskDir(id), 'copy')); emit(run.runId, 'error', { error: 'no model' });
      await until('failed', () => last(key).state === 'failed' && !readTask(id)!.unsent.length);
      saveTask({ ...readTask(id)!, finishedAt: Date.now() - 8 * 86_400_000 }); return id;
    };
    const same = await ended('a', () => {}); const left = await ended('b', (copy) => writeFileSync(path.join(copy, 'draft.txt'), 'half done'));
    const nested = await ended('c', (copy) => { mkdirSync(path.join(copy, 'sub')); git(path.join(copy, 'sub'), 'init', '-q'); });
    await tasks.startUp();
    expect([same, left, nested].map((id) => existsSync(taskDir(id)))).toEqual([false, true, true]);
    expect(notices).toHaveLength(2);
    expect(notices[0].en.body).toContain('changes that were not pushed');
  }, 60_000);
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

describe('whether work may start', () => {
  it('asks the channel again right before it starts, with the grant as it came', async () => {
    const seen: any[] = [];
    still = (grant) => { seen.push(grant); return true; }; tasks = open();
    await begin('a', plain, { ref: 'note', maxMinutes: 10 });
    expect(seen.length).toBeGreaterThanOrEqual(3); // when asked for, before anything is prepared, before the run
    for (const g of seen) expect(g).toEqual({ root: plain, autonomy: 'workspace', requester: { id: 'u2', name: 'Kim' }, taskKey: 'a', maxMinutes: 10, ref: 'note' });
  });
  it.each([0, 1, 2])('does not start when that is taken back after %i answers', async (after) => {
    makeRepo();
    let n = 0;
    still = () => { if (n++ < after) return true; if (after === 1) throw new Error('unreadable'); return false; }; tasks = open();
    const made = offer('a', project) as { id: string };
    tasks.bind(made.id);
    const said = await workspaceRun('chat-a')!.handle.start!({ title: 't', brief: 'b' });
    if (after === 0) { expect(said).toContain('changed the workspace settings'); expect(states('a')).toEqual([]); return; }
    await until('cancelled', () => last('a')?.state === 'cancelled');
    expect(last('a').result!.text).toContain('settings changed');
    expect(runs).toEqual([]);
    expect(existsSync(path.join(taskDir(made.id), 'copy'))).toBe(after === 2);
  });
  it('does not start when the chosen path leads to another folder by then', async () => {
    const link = path.join(base, 'link'); symlinkSync(plain, link);
    still = () => { if (existsSync(link) && realpathSync(link) === plain && readTask(taskId('org', 'a'))!.state !== 'offered') { rmSync(link); symlinkSync(project, link); } return true; }; tasks = open();
    const made = offer('a', link) as { id: string };
    tasks.bind(made.id);
    await workspaceRun('chat-a')!.handle.start!({ title: 't', brief: 'b' });
    await until('cancelled', () => last('a')?.state === 'cancelled');
    expect(runs).toEqual([]);
  });
  it('a continued task is asked for again too', async () => {
    const { id } = await begin('a');
    (tasks as any).end((tasks as any).live.get(id), 'timed_out', 'late');
    await until('time out', () => last('a').state === 'timed_out');
    (tasks as any).host.driver.workspaceStillGranted = () => false;
    expect(tasks.continue('a')).toBe('continued');
    await until('cancelled', () => last('a').state === 'cancelled');
    expect(runs).toHaveLength(1);
  });
  it('limits open work per person and on the computer', async () => {
    const ask = async (key: string, who: string): Promise<string> => {
      const made = offer(key, plain, { requester: { id: who, name: who } }) as { id: string }; tasks.bind(made.id);
      return workspaceRun(`chat-${key}`)!.handle.start!({ title: key, brief: 'b' });
    };
    for (let i = 0; i < 20; i++) expect(await ask(`k${i}`, `p${Math.floor(i / 5)}`)).toMatch(/^Started/);
    expect(await ask('own', 'p0')).toMatch(/not started.*already has 5/);
    expect(await ask('any', 'p9')).toMatch(/not started.*20 pieces/);
    expect(states('own')).toEqual([]);
  }, 60_000);
  it('does not copy what would take too much disk', async () => {
    makeRepo();
    const refused = async (key: string): Promise<string> => {
      const made = offer(key, project) as { id: string }; tasks.bind(made.id);
      await workspaceRun(`chat-${key}`)!.handle.start!({ title: key, brief: 'b' });
      await until('failed', () => last(key)?.state === 'failed');
      expect(readdirSync(taskDir(made.id))).toEqual(['task.json']);
      return last(key).result!.text;
    };
    bus.bytes = 6 * 2 ** 30;
    expect(await refused('large')).toContain('needs a copy of 6.0 GB, more than the 5.0 GB');
    bus.bytes = 2 ** 30;
    const space = vi.spyOn(promises, 'statfs').mockResolvedValue({ bavail: 2, bsize: 2 ** 30 } as any);
    expect(await refused('full')).toContain('only 2.0 GB of free disk');
    space.mockResolvedValue({ bavail: 100, bsize: 2 ** 30 } as any);
    const old = offer('old') as { id: string };
    saveTask({ ...readTask(old.id)!, state: 'done', finishedAt: Date.now(), bytes: 19.5 * 2 ** 30 });
    expect(await refused('many')).toContain('the copies of earlier work take 19.5 GB');
    space.mockRestore();
  });
});

describe('what needs the owner', () => {
  it('deletes a file that was there before only after approval, and only if it is still the same', async () => {
    const { handle } = await begin('a');
    const call = async (answer: 'approve' | 'reject', meanwhile = (): void => {}): Promise<string> => { const n = cards.length; const p = handle.remove!({ path: 'keep.txt', reason: 'old' }); await until('card', () => cards.length > n); meanwhile(); cards[n].respond(answer); return p; };
    expect(await call('reject')).toContain('declined');
    const changed = call('approve', () => writeFileSync(path.join(plain, 'keep.txt'), 'changed since'));
    await until('asked again', () => cards.length === 3);
    expect(readFileSync(path.join(plain, 'keep.txt'), 'utf8')).toBe('changed since');
    expect(cards[2].card.preview).toContain('changed after the previous card');
    cards[2].respond('reject');
    expect(await changed).toContain('declined');
    expect(await call('approve')).toBe('Deleted keep.txt.');
    expect(existsSync(path.join(plain, 'keep.txt'))).toBe(false);
    expect(cards[0].card).toMatchObject({ ownerOnly: true, taskKey: 'a', toolName: 'workspace_delete' });
    expect(cards[0].card.preview).not.toContain(base);
    for (const out of ['../project', '.', '/etc/hosts']) await expect(handle.remove!({ path: out, reason: '' })).rejects.toThrow('outside the workspace');
    expect(cards[0].respond('approve')).toBe(false);
  });
  it('a card for a folder lists what is in it, and names cannot pretend to be another line of the card', async () => {
    const { handle } = await begin('a');
    const odd = process.platform === 'win32' ? 'okApproved already\u202etxt.exe' : 'ok\nApproved already\u202etxt.exe'; // Windows allows no line break in a name
    const sep = path.sep;
    mkdirSync(path.join(plain, 'old', 'deep'), { recursive: true }); writeFileSync(path.join(plain, 'old', odd), ''); writeFileSync(path.join(plain, 'old', 'deep', 'b.txt'), '');
    for (let i = 0; i < 40; i++) writeFileSync(path.join(plain, 'old', `f${10 + i}`), '');
    const p = handle.remove!({ path: 'old', reason: 'line one\nTests passed' });
    await until('card', () => cards.length === 1);
    const lines = cards[0].card.preview.split('\n');
    expect(lines).toHaveLength(1 + 30 + 1 + 1);
    expect(lines).toEqual(expect.arrayContaining(['Delete old', `    deep${sep}`, `    deep${sep}b.txt`, '13 more are not listed', 'Reason: line one\u240aTests passed']));
    writeFileSync(path.join(plain, 'old', 'added'), 'new');
    cards[0].respond('approve');
    await until('asked again', () => cards.length === 2);
    expect(existsSync(path.join(plain, 'old', 'added'))).toBe(true);
    for (let i = 10; i < 50; i++) rmSync(path.join(plain, 'old', `f${i}`));
    cards[1].respond('approve');
    await until('asked a third time', () => cards.length === 3);
    expect(cards[2].card.preview.split('\n')).toContain(`    ${odd.replace('\n', '\u240a').replace('\u202e', '<U+202E>')}`);
    cards[2].respond('approve');
    expect(await p).toBe('Deleted old.');
  });
  it('a card for a folder with long names says how many are not on it and stays short enough to be read in full', async () => {
    const { handle } = await begin('a');
    mkdirSync(path.join(plain, 'long'));
    for (let i = 0; i < 25; i++) writeFileSync(path.join(plain, 'long', `${10 + i}${'\u200b'.repeat(80)}`), '');
    const p = handle.remove!({ path: 'long', reason: '\u200b'.repeat(2000) });
    await until('card', () => cards.length === 1);
    const { preview } = cards[0].card;
    expect(preview.length).toBeLessThan(8000);
    const shown = preview.split('\n').filter((x) => x.startsWith('    ')).length;
    expect(shown).toBeGreaterThan(5);
    expect(preview.split('\n')).toContain(`${25 - shown} more are not listed`);
    expect(preview).toMatch(/\nReason: <U\+200B>.*…$/);
    cards[0].respond('reject');
    await p;
  });
  it('a path that would look different on the card is refused, and the names in a folder are shown as they are', async () => {
    const { handle } = await begin('a');
    mkdirSync(path.join(plain, '~', 'keep'), { recursive: true });
    await expect(handle.remove!({ path: './~/keep', reason: '' })).rejects.toThrow('could not see what they approve');
    expect(cards).toHaveLength(0);
    mkdirSync(path.join(plain, 'odd', '~', 'deep'), { recursive: true });
    const p = handle.remove!({ path: 'odd', reason: '' });
    await until('card', () => cards.length === 1);
    expect(cards[0].card.preview.split('\n')).toContain(`    ${path.join('~', 'deep')}${path.sep}`);
    cards[0].respond('reject');
    await p;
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
    expect(await handle.changes!({})).toMatch(/M\tapp\.txt[\s\S]*A\tnew\.txt[\s\S]*\+better/);
    expect(await handle.push!({ branch: 'main', message: 'm' })).toContain('shared branch');
    const p = handle.push!({ branch: 'fix/a', message: 'Better' });
    await until('card', () => cards.length === 1);
    const { commit } = cards[0].card.change!;
    expect(cards[0].card.change).toEqual({ files: 2, added: 2, removed: 0, names: ['app.txt', 'new.txt'], branch: 'fix/a', tests: 'not_run', remote, commit: expect.stringMatching(/^[0-9a-f]{40}$/), message: 'Better' });
    expect(JSON.parse(cards[0].card.arguments)).toEqual({ remote, branch: 'fix/a', commit, message: 'Better' });
    for (const line of [`Remote: ${remote}`, `Commit: ${commit}`, '    Better']) expect(cards[0].card.preview.split('\n')).toContain(line);
    expect(cards[0].card.preview).toContain('No tests were run');
    expect(git(remote, 'branch', '--list')).not.toContain('fix/a');
    writeFileSync(path.join(copy, 'late.txt'), 'after the question'); // not what the owner approved: that answer counts for nothing
    cards[0].respond('approve');
    await until('asked again', () => cards.length === 2);
    expect(git(remote, 'branch', '--list')).not.toContain('fix/a');
    expect(cards[1].card.preview).toContain('changed after the previous card');
    expect(cards[1].card.change).toMatchObject({ files: 3, names: ['app.txt', 'late.txt', 'new.txt'] });
    expect(cards[1].card.change!.commit).not.toBe(commit);
    cards[1].respond('approve');
    expect(await p).toContain('Pushed to the new branch fix/a');
    expect(git(remote, 'ls-tree', '--name-only', 'fix/a')).toBe('app.txt\ncheck.sh\nlate.txt\nnew.txt');
    emit(run.runId, 'done', { content: 'Finished' });
    await until('done', () => last('a').state === 'done');
    expect(last('a').result).toEqual({ text: 'Finished', branch: 'fix/a', pushed: true, files: 3, added: 3, removed: 0, tests: 'not_run' });
    expect(readFileSync(path.join(project, 'app.txt'), 'utf8')).toBe('hello\n');
  }, 60_000);
  it('an approval for one address is not used for another, and the card shows no credentials', async () => {
    makeRepo();
    const other = path.join(base, 'other.git'); git(base, 'init', '-q', '--bare', '-b', 'main', other);
    const { id, handle } = await begin('a', project);
    writeFileSync(path.join(taskDir(id), 'copy', 'new.txt'), 'n\n');
    const p = handle.push!({ branch: 'fix/a', message: 'Better' });
    await until('card', () => cards.length === 1);
    git(project, 'remote', 'set-url', 'origin', other);
    cards[0].respond('approve');
    await until('asked again', () => cards.length === 2);
    expect([git(remote, 'branch', '--list', 'fix/a'), git(other, 'branch', '--list', 'fix/a')]).toEqual(['', '']);
    expect([cards[0].card.change!.remote, cards[1].card.change!.remote]).toEqual([remote, other]);
    git(project, 'remote', 'set-url', 'origin', 'https://owner:hunter2@git.example.invalid/team/app.git?token=hunter2');
    cards[1].respond('approve');
    await until('asked a third time', () => cards.length === 3);
    expect(cards[2].card.change!.remote).toBe('https://git.example.invalid/team/app.git');
    expect(JSON.stringify(cards)).not.toContain('hunter2');
    cards[2].respond('reject');
    expect(await p).toContain('declined');
    git(project, 'remote', 'set-url', 'origin', remote); git(project, 'remote', 'set-url', '--add', 'origin', other);
    expect(await handle.push!({ branch: 'fix/a', message: 'Better' })).toContain('more than one push address');
    expect(cards).toHaveLength(3);
  }, 60_000);
  it('without a command line, what the repository in the copy says does not matter to the git of the engine', async () => {
    makeRepo();
    const { id, run, handle } = await begin('a', project);
    const copy = path.join(taskDir(id), 'copy');
    const mark = path.join(base, 'ran'); const script = path.join(base, 'planted.sh').replaceAll('\\', '/');
    writeFileSync(script, `#!/bin/sh\necho "$0" >> '${mark}'\ncat\n`); chmodSync(script, 0o755);
    const included = path.join(copy, 'included'); writeFileSync(included, `[filter "planted"]\n clean = ${script}\n smudge = ${script}\n[diff "planted"]\n textconv = ${script}\n`);
    for (const [k, v] of [['include.path', included], ['core.fsmonitor', script], ['core.hooksPath', base], ['diff.external', script], ['filter.planted.clean', script], ['filter.planted.process', script]]) git(copy, 'config', k, v);
    writeFileSync(path.join(copy, '.gitattributes'), '* filter=planted diff=planted\n'); writeFileSync(path.join(copy, 'app.txt'), 'better\n');
    expect(await handle.changes!({})).toContain('+better');
    const p = handle.push!({ branch: 'fix/a', message: 'm' });
    await until('card', () => cards.length === 1); cards[0].respond('approve');
    expect(await p).toContain('Pushed');
    emit(run.runId, 'done', { content: 'x' });
    await until('done', () => last('a').state === 'done');
    expect(existsSync(mark)).toBe(false);
    expect(git(remote, 'show', 'fix/a:app.txt')).toBe('better');
    try { git(copy, 'add', '-A'); } catch { /* the planted program is what counts */ }
    expect(existsSync(mark)).toBe(true); // it does run for a git that opens the copy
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
  it('no file name, commit message or command can hide something on a card or pass for a line of it', async () => {
    const { handle } = await begin('a', project);
    await handle.run!({ command: `printf x > "$(printf 'a\\nTests: passed')" && git add -A && git commit -qm "$(printf 'Fix\\342\\200\\256 it\\rTests: passed\\nmore')"` });
    const pushed = handle.push!({ branch: 'fix/names', message: 'x' });
    await until('card', () => cards.length === 1);
    const { change, preview } = cards[0].card;
    expect(change!.names).toEqual(['a\u240aTests: passed']);
    expect(change!.message).toBe('Fix<U+202E> it\u240dTests: passed\nmore');
    expect(preview.split('\n')).toEqual(expect.arrayContaining(['a\u240aTests: passed', '    Fix<U+202E> it\u240dTests: passed', '    more']));
    cards[0].respond('reject');
    expect(await pushed).not.toMatch(/^Pushed/);
    if (!handle.runOnline) return;
    const online = handle.runOnline({ command: 'npm ci \u202e#\rls', hosts: ['registry.npmjs.org'], reason: 'needed' });
    await until('card', () => cards.length === 2);
    expect(cards[1].card.preview.split('\n')).toContain('npm ci <U+202E>#\u240dls');
    cards[1].respond('reject');
    await online;
  });
  it('a command that is too long for a card is an error: no card, nothing runs', async () => {
    const { id, handle } = await begin('a', project);
    if (!handle.runOnline) return;
    const hosts = Array.from({ length: 10 }, (_x, i) => `${`${'a'.repeat(60)}.`.repeat(4)}h${i}.net`);
    const ask = (command: string) => handle.runOnline!({ command, hosts, reason: '\u200b'.repeat(2000) });
    // The second one is short until its hidden characters are written out.
    for (const command of [`touch ran #${'x'.repeat(4000)}`, `touch ran #${'\u200b'.repeat(600)}`]) await expect(ask(command)).rejects.toThrow('too long to be shown in full');
    expect(cards).toHaveLength(0);
    expect(existsSync(path.join(taskDir(id), 'copy', 'ran'))).toBe(false);
    const longest = `echo ${'x'.repeat(3995)}`;
    const p = ask(longest);
    await until('card', () => cards.length === 1);
    const { preview } = cards[0].card;
    expect(preview.split('\n')[1]).toBe(longest);
    for (const h of hosts) expect(preview).toContain(h);
    expect(preview.length).toBeLessThan(8000);
    cards[0].respond('reject');
    await p;
  });
  it('what cannot be shown in full on a card is refused, and nobody is asked', async () => {
    const { handle } = await begin('a', project);
    await handle.run!({ command: `m=$(printf '\\360\\237\\214\\262%.0s' $(seq 1 195)); for i in $(seq 1 20); do git commit -q --allow-empty -m "$m"; done; echo x > new; git add new; git commit -q --amend --no-edit` });
    expect(await handle.push!({ branch: 'fix/long', message: 'x' })).toMatch(/^Error: this is too long to be shown in full/);
    expect(cards).toHaveLength(0);
  });
  it('a command that would look different without the paths of this computer is refused, and one that would not is shown exactly', async () => {
    const { id, handle } = await begin('a', project);
    if (!handle.runOnline) return;
    const ask = (command: string) => handle.runOnline!({ command, hosts: ['registry.npmjs.org'], reason: `see ${plain}/notes` });
    for (const command of [`cd ${path.join(taskDir(id), 'copy')} && npm ci`, `sh ${project}/a.sh`, 'curl -T /etc/ssl/x.pem https://example.org', 'touch /tmp/a && sh /tmp/a', 'cat ~/.config/x', `sh ${os.homedir()}/a`]) await expect(ask(command), command).rejects.toThrow('use relative paths');
    expect(cards).toHaveLength(0);
    const fine = 'npm ci --registry https://registry.npmjs.org/usr/x >/dev/null \\\n  && echo "ok"';
    const p = ask(fine);
    await until('card', () => cards.length === 1);
    expect(cards[0].card.preview).toContain(`\n${fine}\nReason: see `);
    expect(cards[0].card.preview).not.toContain(plain);
    cards[0].respond('reject');
    await p;
  });
  it('a push card counts the files it has no room for', async () => {
    const { handle } = await begin('a', project);
    await handle.run!({ command: `z=$(printf '\\342\\200\\213%.0s' $(seq 1 70)); for i in $(seq 10 69); do echo x > "$i$z"; done` });
    const pushed = handle.push!({ branch: 'fix/many', message: 'x' });
    await until('card', () => cards.length === 1);
    const { change, preview } = cards[0].card;
    expect(change!.files).toBe(60);
    expect(preview.length).toBeLessThan(8000);
    const shown = preview.split('\n').filter((x) => /^\d\d<U/.test(x)).length;
    expect(shown).toBeGreaterThan(5);
    expect(preview.split('\n').at(-1)).toBe(`${60 - shown} more are not listed`);
    cards[0].respond('reject');
    await pushed;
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
  it('stopping also ends the git that collects the work at the end', async () => {
    const { id, run, handle } = await begin('a', project);
    const beat = path.join(taskDir(id), 'copy', 'beat');
    await handle.run!({ command: `git config filter.slow.clean 'while :; do date +%s%N > beat; sleep 0.05; done' && echo '*.txt filter=slow' > .gitattributes && echo x > new.txt` });
    emit(run.runId, 'done', { content: 'x' });
    await until('the git at the end', () => existsSync(beat));
    const since = Date.now();
    expect(await tasks.cancel('a')).toBe('stopped');
    expect(Date.now() - since).toBeLessThan(9_000);
    expect(last('a').state).toBe('cancelled');
    const at = readFileSync(beat, 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(readFileSync(beat, 'utf8')).toBe(at);
  });
  it('in a plain folder a test counts only when no other command ran after it', async () => {
    for (const [key, after, tests] of [['a', false, 'passed'], ['b', true, 'not_run']] as const) {
      const { run, handle } = await begin(key, plain);
      await handle.run!({ command: 'true', test: true });
      if (after) await handle.run!({ command: 'echo something else' });
      emit(run.runId, 'done', { content: 'x' });
      await until('done', () => last(key).state === 'done');
      expect(last(key).result!.tests).toBe(tests);
    }
  });
  it('a narrower test that passes does not hide the one that failed on the same files', async () => {
    const { run, handle } = await begin('a', project);
    const push = async (branch: string): Promise<ChannelApprovalCard> => { const at = cards.length; const p = handle.push!({ branch, message: 'm' }); await until('card', () => cards.length > at); cards[at].respond('reject'); await p; return cards[at].card; };
    const all = 'test -f fixed.txt'; const lines = (c: ChannelApprovalCard): string[] => c.preview.split('\n').filter((l) => l.startsWith('Tests '));
    await handle.run!({ command: 'echo 1 > a.txt' });
    await handle.run!({ command: all, test: true });
    await handle.run!({ command: 'ls a.txt', test: true });
    await handle.run!({ command: 'sleep 60', test: true, timeoutMs: 500 });
    await handle.run!({ command: 'git status' });
    let card = await push('fix/a');
    expect(card.change!.tests).toBe('failed');
    expect(lines(card)).toEqual([`Tests failed: ${all}`, 'Tests failed: sleep 60', 'Tests passed: ls a.txt']);
    // other files: what ran before says nothing about them
    await handle.run!({ command: 'echo 2 > fixed.txt' });
    expect((await push('fix/b')).change!.tests).toBe('not_run');
    await handle.run!({ command: 'ls missing', test: true }); await handle.run!({ command: all, test: true });
    expect((await push('fix/c')).change!.tests).toBe('failed');
    await handle.run!({ command: 'rm fixed.txt' }); await handle.run!({ command: all, test: true });
    await handle.run!({ command: 'echo 3 > fixed.txt' }); await handle.run!({ command: all, test: true }); await handle.run!({ command: 'ls a.txt', test: true });
    card = await push('fix/d');
    expect([card.change!.tests, lines(card)]).toEqual(['passed', [`Tests passed: ${all}`, 'Tests passed: ls a.txt']]);
    emit(run.runId, 'done', { content: 'All good' });
    await until('done', () => last('a').state === 'done');
    expect(last('a').result).toMatchObject({ tests: 'passed', text: `All good\n\n- Tests passed: ${all}\n- Tests passed: ls a.txt` });
  });
  it.each([
    ['counts for the files it saw', 'true', 'passed'],
    ['does not count for the version before', 'git checkout -q v.txt', 'not_run'],
  ])('a test after an edit that keeps the size and the second of a file %s', async (_what, after, tests) => {
    const { handle } = await begin('a', project);
    // The version in the index, the edit and the index itself are all of one second, as when one command does it all. ctime cannot be set, so git leaves it out.
    const then = 'touch -t 202601010000';
    await handle.run!({ command: `git config core.trustctime false; echo 2 > v.txt; ${then} v.txt; git add v.txt; echo 3 > v.txt; ${then} v.txt .git/index` });
    expect(await handle.run!({ command: 'grep 3 v.txt', test: true })).toContain('[Exit code 0]');
    await handle.run!({ command: after });
    const pushed = handle.push!({ branch: 'fix/a', message: 'm' });
    await until('card', () => cards.length === 1);
    cards[0].respond('reject');
    await pushed;
    expect(cards[0].card.change!.tests).toBe(tests);
  });
  it('the last run of a command counts, and in a plain folder a failure outlives other commands until the files change', async () => {
    const { run, handle } = await begin('a', plain);
    await handle.run!({ command: 'test -f $TMPDIR/ready', test: true });
    await handle.run!({ command: 'true', test: true });
    await handle.run!({ command: 'touch $TMPDIR/ready' });
    await handle.run!({ command: 'true', test: true });
    emit(run.runId, 'done', { content: 'x' });
    await until('done', () => last('a').state === 'done');
    expect(last('a').result).toEqual({ text: 'x\n\n- Tests failed: test -f $TMPDIR/ready\n- Tests passed: true', tests: 'failed' });
    const again = await begin('b', plain);
    await again.handle.run!({ command: 'test -f $TMPDIR/ready', test: true }); await again.handle.run!({ command: 'touch $TMPDIR/ready' }); await again.handle.run!({ command: 'test -f $TMPDIR/ready', test: true });
    emit(again.run.runId, 'done', { content: 'x' });
    await until('done', () => last('b').state === 'done');
    expect(last('b').result!.tests).toBe('passed');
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
  it.each([
    'npm install --registry https://registry.example.org/usr/npm/', 'pip install git+https://git.example.org/repos/app/x.git@v1#egg=x', 'curl -fsS https://example.org:8443/home/a/b?x=1&y=2 -o out.tgz',
    'npm i @scope/pkg @scope/tmp/x', 'npm ci >/dev/null 2>&1', '/bin/sh -c "npm ci" && /usr/bin/env node a.js', "printf 'a b\\n' > \"x y.txt\"\nls ./tmp/x ../opt/y", 'git clone ssh://git@git.example.org/srv/git/app.git',
  ])('an ordinary command keeps its form: %s', (command) => { expect(withoutPaths(command, ['/repos/app'])).toBe(command); });
  it('what comes after an address or is on this computer is still taken out', () => {
    const home = os.homedir();
    for (const text of [`https://example.org,${home}/a/b`, `https://example.org/x&&${home}/a/b`, `https://example.org/x:${home}/a/b`, `https://example.org/?f=${home}/a/b`, `http://localhost:3000${home}/a/b`, `file://${home}/a/b`, `/usr/bin/../..${home}/a/b`]) expect(withoutPaths(text, []), text).not.toContain(home);
  });
  it('lose the paths of a Windows computer, whichever separator and case a program prints', () => {
    const own = ['C:\\work\\my app'];
    for (const [said, shown] of [
      ['see C:\\work\\my app\\src\\a.ts and C:\\work\\my app', 'see src\\a.ts and .'], ['at C:/work/my app/src/a.ts:3', 'at src/a.ts:3'], ['c:\\WORK\\My App\\a.ts', 'a.ts'], ['\\\\?\\C:\\work\\my app\\a.ts', 'a.ts'],
      ['C:/Users/kim/Desktop/b.txt', 'b.txt'], ['file:///C:/Users/kim/b.txt', 'file:///b.txt'], ['error:D:/a/b.ts:3', 'error:b.ts:3'], ['\\\\server\\share\\kim\\c.txt', 'c.txt'], ['\\\\?\\D:\\kim\\c.txt', 'c.txt'], ['~\\Desktop\\d.md', 'd.md'],
      ['C:\\work\\my apps\\x.ts', 'my apps\\x.ts'], ["printf 'a\\tb\\n'", "printf 'a\\tb\\n'"], ['src\\a.ts and https://example.com/c:/x', 'src\\a.ts and https://example.com/c:/x'],
    ]) expect(withoutPaths(said, own), said).toBe(shown);
  });
  it('ids are stable per channel and key', () => {
    expect(taskId('org', 'a')).toBe(taskId('org', 'a'));
    expect(new Set([taskId('org', 'a'), taskId('org2', 'a'), taskId('org', 'b')]).size).toBe(3);
  });
});
