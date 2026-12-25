/**
 * Work that someone hands over through a channel, done in a folder of the owner.
 *
 *   message with a grant ─ offer() ─> the chat turn gets start_workspace_task ─ start ─> background run in its own session
 *
 * The chat turn stays a stand-in's turn and never sees the folder. The background run is the same stand-in with the folder of this
 * one task and the tools of runs.ts. What leaves the folder waits for the owner inside the tool call that asked, so an answer is
 * tied to exactly the arguments that were shown.
 *
 * One WorkspaceTasks per channel. Records are in taskStore.ts, text for people in taskText.ts.
 */
import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { checkWorkspaceRoot, openWorkspaceSandbox, stopLeftoverWorkspaceProcesses, workspaceShellCapability, type WorkspaceSandbox } from '../sandbox/workspaceSandbox.js';
import { canonicalFuturePath } from '../sandbox/hostSandboxProtection.js';
import { isInside } from '../sandbox/workspaceToolchain.js';
import { amadeusVaultPath } from '../tools/builtin/amadeus.js';
import { abortRun } from '../services/agentLoop.js';
import { subscribe, type AgentEvent } from '../services/eventBus.js';
import { ownerAlive } from '../services/runOwner.js';
import { remoteLocked } from '../services/remoteLock.js';
import type { ChannelApprovalAction, ChannelApprovalCard, ChannelApprovalOutcome, ChannelDriver, ChannelTaskChange, ChannelTaskEvent, ChannelWorkspaceGrant } from '../channels/types.js';
import { branchNameProblem, commitLeftovers, commitTree, describeChange, dropWorkspaceRef, importCommits, isGitDirty, isGitRoot, prepareGitCopy, pushCommit, showChanges } from './gitCopy.js';
import { normalizeHosts, startNetworkProxy } from './networkProxy.js';
import { bindWorkspaceRun, workspaceRun, type CommandInput, type WorkspaceHandle } from './runs.js';
import { createTask, FINAL, listTasks, readTask, removeTask, saveTask, taskDir, taskId, type TaskRecord } from './taskStore.js';
import { clip, say, stepText, withoutPaths, type Locale } from './taskText.js';

const MAX_RUNNING = 3;
const MAX_STEPS = 200;
const DAY = 24 * 60 * 60_000;
const KEEP_MS = 7 * DAY;
/** Cards of the owner stay open this long; the 30 minutes of work do not run meanwhile. */
const OWNER_WAIT_MS = DAY;

/** What the channel does for the tasks; the rest is engine code. */
export interface TaskHost {
  kind: string;
  driver: ChannelDriver;
  locale(): Locale;
  createSession(input: { userId: string; modelId: string; title: string; cwd: string; agentSlug: string }): Promise<string>;
  /** Creates and queues the run. `workspaceTask` goes into its input, without the restart recovery other runs get. */
  startRun(input: { runId: string; sessionId: string; userId: string; modelId: string; agentSlug: string; accountId: string; peerId: string; cwd: string; message: string; workspaceTask: string }): Promise<void>;
  /** null = no such run, false = it ended. */
  runLive(runId: string): Promise<boolean | null>;
  notifyOwner(userId: string, agentSlug: string, message: { zh: { title: string; body: string }; en: { title: string; body: string } }): Promise<boolean>;
}
export interface OfferInput {
  grant: ChannelWorkspaceGrant;
  accountId: string; peerId: string; userId: string; modelId: string; agentSlug: string; request: string; chatRunId: string;
}

interface Live {
  rec: TaskRecord;
  sandbox: WorkspaceSandbox | null;
  stop: AbortController;
  off: () => void;
  timer: NodeJS.Timeout | null;
  since: number;
  lastStep: string;
  /** Set once an outcome is decided; later ones are ignored. */
  ending: boolean;
  /** The run is done and its numbers are being collected. */
  finishing?: Promise<void>;
  settleCard?: (outcome: ChannelApprovalOutcome) => void;
}

const vaults = (): string[] => { const v = amadeusVaultPath(); return v ? [v] : []; };
const GIT_REMOTE = /\bgit\b[^\n;&|]*\s(push|fetch|pull)\b/;
const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The folder the owner picked, checked. Throws with a sentence for the owner. */
export async function inspectWorkspaceFolder(folder: string): Promise<{ root: string; folder: string; git: boolean; dirty?: boolean }> {
  if (!path.isAbsolute(folder)) throw new Error('A workspace needs an absolute folder path');
  const root = await fs.realpath(folder);
  if (await isGitRoot(root)) {
    // Only read by the engine's own git; the work happens in a copy. The owner's private folders still stay out.
    if (vaults().some((v) => isInside(canonicalFuturePath(v), root) || isInside(root, canonicalFuturePath(v)))) throw new Error('This folder holds notes and cannot be a workspace');
    return { root, folder: path.basename(root), git: true, dirty: await isGitDirty(root) };
  }
  return { root: checkWorkspaceRoot(root, vaults()), folder: path.basename(root), git: false };
}

export class WorkspaceTasks {
  private readonly live = new Map<string, Live>();
  private readonly queue: string[] = [];
  private readonly sending = new Set<string>();
  private readonly retries = new Map<string, NodeJS.Timeout>();
  private daily: NodeJS.Timeout | null = null;
  private detached = false;

  constructor(private readonly host: TaskHost) {}
  private get supported(): boolean { return !!this.host.driver.onTaskEvent && !!this.host.driver.sendApproval; }

  // ── The chat turn ────────────────────────────────────────────────────────

  /**
   * Called before the chat run exists. `duplicate` = this message was handled before, start nothing. null = the grant is unusable, go on
   * without a workspace. Otherwise bind() follows once the run row is written.
   */
  offer(input: OfferInput): 'duplicate' | { id: string } | null {
    const g = input.grant;
    if (!this.supported || typeof g?.taskKey !== 'string' || !g.taskKey || g.taskKey.length > 200 || typeof g.root !== 'string' || !path.isAbsolute(g.root)
      || typeof g.requester?.id !== 'string' || !g.requester.id || (g.autonomy !== 'ask' && g.autonomy !== 'workspace')) return null;
    const minutes = Number(g.maxMinutes ?? 30);
    const rec: TaskRecord = {
      id: taskId(this.host.kind, g.taskKey), kind: this.host.kind, taskKey: g.taskKey, accountId: input.accountId, peerId: input.peerId,
      requester: { id: g.requester.id, name: String(g.requester.name || g.requester.id).slice(0, 100) },
      state: 'offered', engine: '', createdAt: Date.now(), source: g.root, git: false, shell: false,
      maxMinutes: Number.isFinite(minutes) ? Math.min(240, Math.max(1, minutes)) : 30, activeMs: 0,
      userId: input.userId, modelId: input.modelId, agentSlug: input.agentSlug, request: input.request.slice(0, 40_000), chatRunId: input.chatRunId,
      title: '', sandboxes: [], seq: 0, steps: 0, unsent: [],
    };
    return createTask(rec) ? { id: rec.id } : 'duplicate';
  }
  /** The chat run could not be created: the message may come again. */
  withdraw(id: string): void { const rec = readTask(id); if (rec?.state === 'offered') removeTask(id); }
  /** After `duplicate`: the engine died between taking the message and writing the chat run. Nothing ever ran, so the message may be offered again. */
  async abandoned(taskKey: string): Promise<boolean> {
    const rec = readTask(taskId(this.host.kind, taskKey));
    if (rec?.state !== 'offered' || await ownerAlive(rec.engine) || await this.host.runLive(rec.chatRunId) !== null) return false;
    this.withdraw(rec.id);
    return true;
  }

  bind(id: string): void {
    const rec = readTask(id);
    if (rec?.state !== 'offered') return;
    const runId = rec.chatRunId;
    bindWorkspaceRun(runId, {
      domain: { taskId: id, role: 'offer', folder: path.basename(rec.source), root: '', git: false, shell: false, online: false },
      handle: { start: (input) => this.start(id, input) },
    });
    const off = subscribe(runId, (ev) => {
      if (ev.type !== 'done' && ev.type !== 'error') return;
      off();
      bindWorkspaceRun(runId, null);
      if (ev.payload?.interrupted) return; // picked up again after the restart, see start()
      const now = readTask(id);
      if (now?.state === 'offered') { now.state = 'closed'; now.finishedAt = Date.now(); saveTask(now); }
    });
  }

  private async start(id: string, input: { title: string; brief: string }): Promise<string> {
    const rec = readTask(id);
    if (!rec || rec.state !== 'offered') return 'Error: the work for this message has already been started. Its result will be posted here.';
    if (!input.title || !input.brief) return 'Error: title and brief are required.';
    try { const seen = await inspectWorkspaceFolder(rec.source); rec.source = seen.root; rec.git = seen.git; } catch (e: any) {
      return `Error: the folder cannot be used: ${withoutPaths(String(e?.message || e), [rec.source])}. Tell the person that the owner has to check the workspace folder.`;
    }
    if (readTask(id)?.state !== 'offered') return 'Error: this work was cancelled.';
    rec.title = clip(this.clean(rec, input.title).replace(/\s+/g, ' '), 80);
    rec.brief = input.brief;
    this.emit(rec, 'queued');
    this.live.set(id, this.fresh(rec));
    this.queue.push(id);
    this.pump();
    return 'Started. It runs in the background and its result will be posted in this chat. Tell the person in one short sentence that you have started; do not promise a result.';
  }

  // ── Events ───────────────────────────────────────────────────────────────

  private clean(rec: TaskRecord, text: string): string { return withoutPaths(text, [rec.root, rec.source, taskDir(rec.id), this.live.get(rec.id)?.sandbox?.scratch]); }

  /** Moves the record to `state`, writes it, then sends. The event is in the file before anyone hears of it. */
  private emit(rec: TaskRecord, state: ChannelTaskEvent['state'], extra: Pick<ChannelTaskEvent, 'step' | 'result'> = {}): void {
    rec.state = state;
    rec.seq += 1;
    if (FINAL.has(state)) rec.finishedAt = Date.now();
    rec.unsent.push({ taskKey: rec.taskKey, taskId: rec.id, title: rec.title, state, seq: rec.seq, ...extra });
    saveTask(rec);
    void this.send(rec);
  }
  private step(rec: TaskRecord, text: string): void {
    const line = clip(this.clean(rec, text), 200);
    const l = this.live.get(rec.id);
    if (rec.steps >= MAX_STEPS || !l || l.lastStep === line || FINAL.has(rec.state)) return;
    l.lastStep = line;
    this.emit(rec, rec.state as ChannelTaskEvent['state'], { step: { index: rec.steps++, text: line } });
  }
  /** One at a time per task and in order. A failure keeps the event and tries again later. */
  private async send(rec: TaskRecord, delay = 2_000): Promise<void> {
    if (this.sending.has(rec.id) || this.detached) return;
    this.sending.add(rec.id);
    try {
      while (rec.unsent.length && !this.detached) {
        await this.host.driver.onTaskEvent!(rec.accountId, rec.peerId, rec.unsent[0]);
        rec.unsent.shift();
        saveTask(rec);
      }
    } catch {
      if (this.detached) return;
      clearTimeout(this.retries.get(rec.id));
      const timer = setTimeout(() => { this.retries.delete(rec.id); void this.send(rec, Math.min(delay * 2, 60_000)); }, delay);
      timer.unref();
      this.retries.set(rec.id, timer);
    } finally { this.sending.delete(rec.id); }
  }

  // ── Running ──────────────────────────────────────────────────────────────

  private fresh(rec: TaskRecord): Live { return { rec, sandbox: null, stop: new AbortController(), off: () => {}, timer: null, since: 0, lastStep: '', ending: false }; }
  private pump(): void {
    for (const id of [...this.queue]) {
      const l = this.live.get(id);
      if (!l) { this.queue.splice(this.queue.indexOf(id), 1); continue; }
      const others = [...this.live.values()].filter((o) => o !== l && !this.queue.includes(o.rec.id));
      if (others.filter((o) => o.rec.state !== 'waiting_owner').length >= MAX_RUNNING) return;
      if (!l.rec.git && others.some((o) => !o.rec.git && (isInside(o.rec.source, l.rec.source) || isInside(l.rec.source, o.rec.source)))) continue; // worked on in place, one at a time
      this.queue.splice(this.queue.indexOf(id), 1);
      void this.launch(l).catch((e) => this.end(l, 'failed', say(this.host.locale(), 'failed', { x: String(e?.message || e) })));
    }
  }

  private async openSandbox(l: Live, extra: { proxyPort?: number } = {}): Promise<WorkspaceSandbox> {
    const box = await openWorkspaceSandbox({ root: l.rec.root!, forbidden: vaults(), ...extra });
    l.rec.sandboxes.push(box.id); // before anything runs in it, so a restart finds what is left
    try { saveTask(l.rec); } catch (e) { await box.dispose(); throw e; }
    return box;
  }
  private async closeSandbox(l: Live, box: WorkspaceSandbox): Promise<void> {
    await box.dispose();
    l.rec.sandboxes = l.rec.sandboxes.filter((id) => id !== box.id);
  }

  private async launch(l: Live): Promise<void> {
    const { rec } = l;
    const locale = this.host.locale();
    const again = !!rec.sessionId;
    this.startClock(l);
    this.emit(rec, 'running', { step: rec.steps < MAX_STEPS ? { index: rec.steps++, text: say(locale, again ? 'continued' : rec.git ? 'prepare' : 'begin') } : undefined });
    if (!again) {
      rec.shell = (await workspaceShellCapability()).shell;
      if (rec.git) {
        const made = await prepareGitCopy({ source: rec.source, dir: taskDir(rec.id), author: rec.agentSlug, branch: `task/${rec.id.slice(0, 8)}`, signal: l.stop.signal });
        rec.root = made.copy; rec.base = made.base; rec.ownerBranch = made.branch;
      } else rec.root = rec.source;
    }
    if (l.ending) return;
    if (rec.shell) l.sandbox = await this.openSandbox(l);
    if (l.ending) { if (l.sandbox) await this.closeSandbox(l, l.sandbox); return; }
    rec.sessionId ??= await this.host.createSession({ userId: rec.userId, modelId: rec.modelId, title: rec.title, cwd: rec.root!, agentSlug: rec.agentSlug });
    const runId = randomUUID();
    rec.runId = runId;
    saveTask(rec);
    if (l.ending) return;
    bindWorkspaceRun(runId, {
      domain: { taskId: rec.id, role: 'work', folder: path.basename(rec.source), root: rec.root!, git: rec.git, shell: rec.shell, online: rec.shell && rec.git && process.platform === 'darwin' },
      handle: this.handle(l),
    });
    l.off = subscribe(runId, (ev) => this.onRunEvent(l, ev));
    await this.host.startRun({
      runId, sessionId: rec.sessionId, userId: rec.userId, modelId: rec.modelId, agentSlug: rec.agentSlug, accountId: rec.accountId, peerId: rec.peerId, cwd: rec.root!, workspaceTask: rec.id,
      message: again ? 'The time limit stopped you before. The owner lets you continue: finish the task from where the files are now.'
        : `${rec.brief}\n\n---\nThe original message from ${rec.requester.name}:\n${rec.request}`,
    });
    if (l.ending) abortRun(runId);
  }

  private onRunEvent(l: Live, ev: AgentEvent): void {
    if (l.ending || this.detached) return;
    if (ev.type === 'tool_call') {
      const name = String(ev.payload?.name ?? '');
      let args = ev.payload?.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
      if (!l.rec.git && /^(write|edit|multi_edit|apply|delete|move|copy|workspace_delete)/.test(name)) l.rec.tests = undefined; // the tests saw an earlier version
      const text = stepText(this.host.locale(), name, args ?? {});
      if (text) this.step(l.rec, text);
    } else if (ev.type === 'done') {
      l.finishing ??= this.finish(l, closingText(ev.payload));
    } else if (ev.type === 'error') {
      if (ev.payload?.interrupted) return; // the engine is exiting; the next start reports it
      if (ev.payload?.aborted) void this.end(l, 'cancelled', say(this.host.locale(), 'cancelled'));
      else void this.end(l, 'failed', say(this.host.locale(), 'failed', { x: String(ev.payload?.detail || ev.payload?.error || '') }));
    }
  }

  private async finish(l: Live, content: string): Promise<void> {
    const { rec } = l;
    this.stopClock(l);
    let numbers: Partial<NonNullable<ChannelTaskEvent['result']>> = {};
    try {
      await l.sandbox?.stopCommands();
      if (rec.git) {
        const sha = await this.takeCommits(l, rec.title);
        const shown = rec.pushed?.sha ?? sha;
        const change = shown ? await describeChange(taskDir(rec.id), rec.base!, shown) : { files: 0, added: 0, removed: 0 };
        numbers = { files: change.files, added: change.added, removed: change.removed, ...(rec.pushed ? { branch: rec.pushed.branch, pushed: true } : { pushed: false }), tests: await this.testsOf(rec, shown) };
      } else numbers = { tests: await this.testsOf(rec, null) };
    } catch (e: any) {
      return this.end(l, 'failed', say(this.host.locale(), 'failed', { x: String(e?.message || e) }));
    }
    await this.end(l, 'done', content.trim() || say(this.host.locale(), 'noText'), numbers);
  }

  /** The only way a task stops. Everything it started is gone before the state is reported. */
  private async end(l: Live, state: 'done' | 'failed' | 'cancelled' | 'timed_out', text: string, extra: Partial<NonNullable<ChannelTaskEvent['result']>> = {}): Promise<void> {
    if (l.ending) return;
    l.ending = true;
    const { rec } = l;
    this.stopClock(l);
    l.off();
    l.stop.abort();
    l.settleCard?.('cancelled');
    const clean = this.clean(rec, text);
    if (rec.runId) { if (state !== 'done') abortRun(rec.runId); bindWorkspaceRun(rec.runId, null); }
    try { if (l.sandbox) await this.closeSandbox(l, l.sandbox); } catch (e: any) { console.warn(`[workspace] task ${rec.id}: ${e?.message || e}`); }
    this.live.delete(rec.id);
    this.emit(rec, state, { result: { text: clip(clean, 8000), ...(rec.pushed ? { branch: rec.pushed.branch, pushed: true } : {}), ...extra } });
    this.pump();
  }

  private startClock(l: Live): void {
    if (l.timer || l.ending) return;
    l.since = Date.now();
    l.timer = setTimeout(() => {
      this.stopClock(l);
      void this.end(l, 'timed_out', say(this.host.locale(), 'timedOut', { x: l.rec.maxMinutes }));
    }, Math.max(0, l.rec.maxMinutes * 60_000 - l.rec.activeMs));
  }
  private stopClock(l: Live): void {
    if (!l.timer) return;
    clearTimeout(l.timer);
    l.timer = null;
    l.rec.activeMs += Date.now() - l.since;
  }

  // ── Asking the owner ─────────────────────────────────────────────────────

  /** One question, one card. Whatever happens to the task meanwhile, only an explicit approval of this card is a yes. */
  private async ask(l: Live, card: { toolName: string; args: unknown; preview: string; change?: ChannelTaskChange }, signal?: AbortSignal): Promise<'approved' | string> {
    const { rec } = l;
    if (l.ending || signal?.aborted) return 'Error: this task has ended.';
    const approvalId = randomUUID();
    const wasRunning = rec.state === 'running';
    this.stopClock(l);
    if (wasRunning) this.emit(rec, 'waiting_owner');
    const full: ChannelApprovalCard = {
      approvalId, runId: rec.runId!, toolName: card.toolName, arguments: JSON.stringify(card.args), preview: this.clean(rec, card.preview), localOnly: false, ownerOnly: true, taskKey: rec.taskKey,
      ...(card.change ? { change: card.change } : {}),
    };
    const outcome = await new Promise<ChannelApprovalOutcome>((resolve) => {
      let open = true;
      const settle = (o: ChannelApprovalOutcome, answered = false): void => {
        if (!open) return;
        open = false;
        clearTimeout(timer);
        l.settleCard = undefined;
        signal?.removeEventListener('abort', onAbort);
        if (!answered) void Promise.resolve().then(() => this.host.driver.settleApproval?.(rec.accountId, rec.peerId, approvalId, o)).catch(() => { /* the card is over either way */ });
        resolve(o);
      };
      const onAbort = (): void => settle('cancelled');
      const timer = setTimeout(() => settle('timeout'), OWNER_WAIT_MS);
      timer.unref();
      l.settleCard = settle;
      signal?.addEventListener('abort', onAbort, { once: true });
      const respond = (action: ChannelApprovalAction): boolean => {
        if (!open || l.ending) return false;
        if (action === 'approve') { let locked = true; try { locked = remoteLocked(); } catch { /* unknown counts as locked */ } if (locked) return false; }
        settle(action === 'approve' ? 'approved' : 'rejected', true);
        return true;
      };
      void Promise.resolve().then(() => this.host.driver.sendApproval!(rec.accountId, rec.peerId, full, respond)).then((r) => { if (!r?.ok) settle('undelivered'); }, () => settle('undelivered'));
    });
    if (l.ending) return 'Error: this task has ended.';
    if (wasRunning) { this.emit(rec, 'running'); this.startClock(l); }
    if (outcome === 'approved') return 'approved';
    return outcome === 'rejected' ? 'The owner declined this. Do not try to reach the same result another way.'
      : outcome === 'timeout' ? 'The owner did not answer within a day, so this was not done.' : 'The question could not be delivered to the owner, so this was not done.';
  }

  // ── Tools ────────────────────────────────────────────────────────────────

  private handle(l: Live): WorkspaceHandle {
    const alive = <T extends unknown[]>(fn: (...args: T) => Promise<string>) => async (...args: T): Promise<string> => (l.ending ? 'Error: this task has ended.' : this.withoutFolders(l, await fn(...args)));
    return {
      run: alive(async (input: CommandInput) => {
        const r = await runCommand(l.sandbox!, input, l.stop.signal);
        if (input.test && !r.stopped) l.rec.tests = { tree: l.rec.git ? await workingTree(l.sandbox!) : '', passed: r.code === 0, command: clip(input.command, 200) };
        return l.rec.git && GIT_REMOTE.test(input.command) ? `${r.text}\n[This copy has no remote. To push, call workspace_push with the name of the new branch; it asks the owner and then pushes.]` : r.text;
      }),
      runOnline: alive((input) => this.runOnline(l, input)),
      changes: alive(async (input) => clipMiddle(await showChanges({ sandbox: l.sandbox, dir: taskDir(l.rec.id), base: l.rec.base!, path: input.path }))),
      push: alive((input) => this.push(l, input)),
      remove: alive((input) => this.remove(l, input)),
    };
  }
  /** The model may name its own folder; what it reads back should not teach it the rest of the disk. */
  private withoutFolders(l: Live, text: string): string { return l.sandbox ? text.split(l.sandbox.scratch).join('$TMPDIR') : text; }

  private async runOnline(l: Live, input: CommandInput & { hosts: unknown; reason: string }): Promise<string> {
    const hosts = normalizeHosts(input.hosts);
    if (!hosts?.length) return 'Error: name the exact public hosts, e.g. ["registry.npmjs.org"], without wildcards, addresses or ports.';
    if (!input.command) return 'Error: command is required.';
    const locale = this.host.locale();
    const answer = await this.ask(l, {
      toolName: 'workspace_run_online', args: { command: input.command, hosts },
      preview: [say(locale, 'cardOnline', { x: hosts.join(', ') }), input.command, input.reason ? say(locale, 'reason', { x: input.reason }) : ''].filter(Boolean).join('\n'),
    }, input.signal);
    if (answer !== 'approved') return answer;
    const proxy = await startNetworkProxy(hosts);
    let box: WorkspaceSandbox | null = null;
    try {
      box = await this.openSandbox(l, { proxyPort: proxy.port });
      const r = await runCommand(box, input, l.stop.signal);
      return proxy.refused.size ? `${r.text}\n\nRefused, because the owner did not approve them: ${[...proxy.refused].slice(0, 20).join(', ')}` : r.text;
    } finally {
      await proxy.close().catch(() => {});
      if (box) await this.closeSandbox(l, box);
    }
  }

  /** null = nothing was committed or changed. */
  private async takeCommits(l: Live, message: string): Promise<string | null> {
    const { rec } = l;
    const dir = taskDir(rec.id);
    await commitLeftovers({ sandbox: l.sandbox, dir, message });
    const sha = await importCommits({ sandbox: l.sandbox, dir, base: rec.base! });
    if (sha) { rec.head = sha; saveTask(rec); }
    return sha;
  }
  /** A test run counts only for exactly the files it saw. */
  private async testsOf(rec: TaskRecord, sha: string | null): Promise<'passed' | 'failed' | 'not_run'> {
    if (!rec.tests || (rec.git && (!sha || await commitTree(taskDir(rec.id), sha) !== rec.tests.tree))) return 'not_run';
    return rec.tests.passed ? 'passed' : 'failed';
  }

  private async push(l: Live, input: { branch: string; message: string; signal?: AbortSignal }): Promise<string> {
    const { rec } = l;
    const problem = branchNameProblem(input.branch, rec.ownerBranch ?? '');
    if (problem) return `Error: ${problem}`;
    const sha = await this.takeCommits(l, input.message);
    if (!sha) return 'There is nothing to push: the files are the same as at the start.';
    const dir = taskDir(rec.id);
    const change: ChannelTaskChange = { ...await describeChange(dir, rec.base!, sha), branch: input.branch, tests: await this.testsOf(rec, sha) };
    const locale = this.host.locale();
    const answer = await this.ask(l, {
      toolName: 'workspace_push', args: { branch: input.branch, commit: sha }, change,
      preview: [
        say(locale, 'cardPush', { x: input.branch }), say(locale, 'cardFiles', { x: change.files, a: change.added, b: change.removed }),
        change.tests === 'not_run' ? say(locale, 'testsNone') : say(locale, change.tests === 'passed' ? 'testsPassed' : 'testsFailed', { x: rec.tests!.command }),
        ...change.names,
      ].join('\n'),
    }, input.signal);
    if (answer !== 'approved') return answer;
    try { await pushCommit({ source: rec.source, dir, id: rec.id, sha, branch: input.branch, ownerBranch: rec.ownerBranch ?? '' }); } catch (e: any) {
      return `Error: ${this.clean(rec, String(e?.message || e))}`;
    }
    rec.pushed = { branch: input.branch, sha };
    saveTask(rec);
    return `Pushed to the new branch ${input.branch}: ${change.files} files, +${change.added} -${change.removed}. Tests on this version: ${change.tests}.`;
  }

  private async remove(l: Live, input: { path: string; reason: string; signal?: AbortSignal }): Promise<string> {
    const { rec } = l;
    const root = rec.root!;
    const find = async (): Promise<{ full: string; seen: string; files: number }> => {
      const asked = path.resolve(root, input.path);
      const full = path.join(await fs.realpath(path.dirname(asked)), path.basename(asked)); // the entry itself may be a link: then the link goes, not its target
      if (!input.path || full === root || !isInside(full, root)) throw new Error('the path is outside the workspace');
      const seen: string[] = [];
      const note = (rel: string, st: Stats): void => { seen.push(`${rel}\0${st.dev}\0${st.ino}\0${st.size}\0${st.mtimeMs}`); if (seen.length > 5000) throw new Error('this folder holds too many files, delete it in parts'); };
      const walk = async (rel: string): Promise<void> => {
        const st = await fs.lstat(path.join(full, rel));
        note(rel, st);
        if (st.isDirectory()) for (const name of (await fs.readdir(path.join(full, rel))).sort()) await walk(path.join(rel, name));
      };
      await walk('');
      return { full, seen: seen.join('\n'), files: seen.length };
    };
    const before = await find();
    const rel = path.relative(root, before.full);
    const locale = this.host.locale();
    const answer = await this.ask(l, {
      toolName: 'workspace_delete', args: { path: rel, entries: before.files },
      preview: [say(locale, 'cardDelete', { x: before.files > 1 ? `${rel} (${before.files})` : rel }), input.reason ? say(locale, 'reason', { x: input.reason }) : ''].filter(Boolean).join('\n'),
    }, input.signal);
    if (answer !== 'approved') return answer;
    const now = await find();
    if (now.full !== before.full || now.seen !== before.seen) return 'Error: this changed while the owner was deciding, so nothing was deleted. Ask again if it is still needed.';
    await fs.rm(before.full, { recursive: true });
    return `Deleted ${rel}.`;
  }

  // ── From the outside ─────────────────────────────────────────────────────

  /** Works in every state. `unknown`: no such work here. The key is taken, so a message that still comes with it starts nothing; nothing is reported. */
  async cancel(taskKey: string): Promise<'stopped' | 'over' | 'unknown'> {
    const id = taskId(this.host.kind, taskKey);
    const l = this.live.get(id);
    if (l) {
      if (l.finishing) { await l.finishing; return 'over'; } // the work was done before the request came: that is what gets reported
      await this.end(l, 'cancelled', say(this.host.locale(), 'cancelled'));
      return 'stopped';
    }
    const rec = readTask(id);
    if (rec) {
      if (!rec.chatRunId) return 'unknown'; // taken by an earlier cancel
      if (rec.state === 'offered') { // nobody has heard of this work yet, so there is nothing to report
        bindWorkspaceRun(rec.chatRunId, null);
        abortRun(rec.chatRunId);
        rec.state = 'cancelled'; rec.finishedAt = Date.now();
        saveTask(rec);
        return 'stopped';
      }
      if (rec.state !== 'timed_out') return 'over';
      this.emit(rec, 'cancelled', { result: { text: say(this.host.locale(), 'cancelled') } });
      return 'stopped';
    }
    createTask({
      id, kind: this.host.kind, taskKey, accountId: '', peerId: '', requester: { id: '', name: '' }, state: 'cancelled', engine: '', createdAt: Date.now(), finishedAt: Date.now(),
      source: '', git: false, shell: false, maxMinutes: 0, activeMs: 0, userId: '', modelId: '', agentSlug: '', request: '', chatRunId: '', title: '', sandboxes: [], seq: 0, steps: 0, unsent: [],
    });
    return 'unknown';
  }
  /** After a time-out, with the time starting over. */
  continue(taskKey: string): 'continued' | 'not_waiting' | 'unknown' {
    const rec = readTask(taskId(this.host.kind, taskKey));
    if (!rec?.chatRunId) return 'unknown';
    if (rec.state !== 'timed_out' || this.live.has(rec.id)) return 'not_waiting';
    clearTimeout(this.retries.get(rec.id));
    rec.activeMs = 0;
    delete rec.finishedAt;
    this.live.set(rec.id, this.fresh(rec));
    this.emit(rec, 'queued');
    this.queue.push(rec.id);
    this.pump();
    return 'continued';
  }
  /** The channel was closed or an account disconnected. */
  stopAll(accountId?: string): void {
    for (const l of [...this.live.values()]) if (accountId === undefined || l.rec.accountId === accountId) void this.end(l, 'cancelled', say(this.host.locale(), 'cancelled'));
  }
  /** The engine is exiting: commands end now, the records tell the next start what was going on. */
  detach(): void {
    this.detached = true;
    if (this.daily) clearInterval(this.daily);
    for (const t of this.retries.values()) clearTimeout(t);
    for (const l of this.live.values()) { this.stopClock(l); l.off(); l.settleCard = undefined; void l.sandbox?.stop().catch(() => {}); }
  }

  /** Once the channel is connected, and again after a reconnect. */
  async startUp(): Promise<void> {
    if (!this.supported) return;
    this.detached = false;
    if (!this.daily) { this.daily = setInterval(() => void this.cleanUp().catch(() => {}), DAY); this.daily.unref(); }
    for (const rec of listTasks(this.host.kind)) {
      if (this.live.has(rec.id)) continue;
      if (rec.state === 'offered') {
        if (workspaceRun(rec.chatRunId)) continue;
        const run = await this.host.runLive(rec.chatRunId);
        if (run) this.bind(rec.id);
        else if (run === false && !await ownerAlive(rec.engine)) { rec.state = 'closed'; rec.finishedAt = Date.now(); saveTask(rec); }
        continue;
      }
      if (FINAL.has(rec.state)) { if (rec.unsent.length) void this.send(rec); continue; }
      if (await ownerAlive(rec.engine)) continue; // another engine on this computer holds it
      for (const id of rec.sandboxes) await stopLeftoverWorkspaceProcesses(id).catch((e) => console.warn(`[workspace] task ${rec.id}: ${e?.message || e}`));
      rec.sandboxes = [];
      this.emit(rec, 'failed', { result: { text: say(this.host.locale(), 'restarted') } });
    }
    await this.cleanUp();
  }
  private async cleanUp(): Promise<void> {
    for (const rec of listTasks(this.host.kind)) {
      if (!rec.finishedAt || !FINAL.has(rec.state) || this.live.has(rec.id)) continue;
      const age = Date.now() - rec.finishedAt;
      if (age < KEEP_MS - DAY) continue;
      const unpushed = !!rec.head && rec.head !== rec.pushed?.sha;
      if (unpushed && !rec.noticeAt) {
        const text = (l: Locale): { title: string; body: string } => ({ title: say(l, 'cleanTitle', { x: rec.title }), body: say(l, 'cleanBody', { p: path.join(taskDir(rec.id), 'copy') }) });
        if (await this.host.notifyOwner(rec.userId, rec.agentSlug, { zh: text('zh'), en: text('en') })) { rec.noticeAt = Date.now(); saveTask(rec); }
        continue; // not told = not removed
      }
      if (age < KEEP_MS || (unpushed && Date.now() - rec.noticeAt! < DAY)) continue;
      if (rec.git && rec.pushed) await dropWorkspaceRef(rec.source, rec.id);
      removeTask(rec.id);
    }
  }
}

// ── Commands ─────────────────────────────────────────────────────────────────

/** What the agent said after its last tool call. The notes it made along the way are the steps, not the result. */
function closingText(done: any): string {
  const text = String(done?.content ?? '');
  const last = Array.isArray(done?.toolOffsets) ? Math.max(0, ...done.toolOffsets.map((t: any) => Number(t?.offset) || 0)) : 0;
  return text.slice(last).trim() ? text.slice(last) : text;
}

/** The start and the end of a long text; errors are usually at the end. */
function clipMiddle(text: string, max = 32_000): string {
  return text.length <= max ? text : `${text.slice(0, max / 4)}\n\n[${text.length - max} characters left out]\n\n${text.slice(-(max * 3) / 4)}`;
}

/** Runs one command to its end. What it left in the background is ended too, so nothing of the task runs while engine code opens the folder. */
async function runCommand(box: WorkspaceSandbox, input: CommandInput, stop: AbortSignal): Promise<{ code: number | null; text: string; stopped: boolean }> {
  if (!input.command) return { code: null, text: 'Error: command is required.', stopped: true };
  const child: ChildProcess = box.shell(input.command);
  let out = '';
  child.stdin?.on('error', () => { /* it did not read its input */ });
  child.stdin?.end();
  child.stdout!.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr!.setEncoding('utf8').on('data', (d) => { out += d; });
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const ended = new Promise<string | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => resolve(null));
    const timer = setTimeout(() => resolve('it reached its time limit'), input.timeoutMs ?? 300_000);
    void closed.then(() => clearTimeout(timer));
    for (const s of [stop, input.signal]) s?.addEventListener('abort', () => resolve('the task was stopped'), { once: true });
    if (stop.aborted || input.signal?.aborted) resolve('the task was stopped');
  });
  let reason = await ended;
  const code = child.exitCode;
  await box.stopCommands();
  await closed;
  reason = box.stopReason() ?? reason;
  const text = clipMiddle(out.trimEnd());
  return { code, stopped: !!reason, text: `${text}${text ? '\n\n' : ''}${reason ? `[Stopped: ${reason}]` : `[Exit code ${code ?? 'unknown'}]`}` };
}

/** Tree id of everything git would commit now, without touching the index of the copy. Empty when it cannot be told, which never matches a commit. */
async function workingTree(box: WorkspaceSandbox): Promise<string> {
  const index = q(path.join(box.scratch, 'tangu-index'));
  const r = await runCommand(box, { command: `rm -f ${index}; cp .git/index ${index}; export GIT_INDEX_FILE=${index}; git -c core.hooksPath=/dev/null -c core.fsmonitor=false add -A && echo "tree $(git write-tree)"`, timeoutMs: 120_000 }, new AbortController().signal);
  return /^tree ([0-9a-f]{40,64})$/m.exec(r.text)?.[1] ?? '';
}
