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
import { ownerAlive, SELF_OWNER } from '../services/runOwner.js';
import { remoteLocked } from '../services/remoteLock.js';
import { isGroupPeer } from '../channels/groupPeer.js';
import type { ChannelApprovalAction, ChannelApprovalCard, ChannelApprovalOutcome, ChannelDriver, ChannelTaskChange, ChannelTaskEvent, ChannelWorkspaceGrant, RemoteWorkspace } from '../channels/types.js';
import { branchNameProblem, commitFiles, commitLeftovers, commitTree, copyBytes, describeChange, describeCommits, differsFrom, dropWorkspaceRef, folderBytes, importCommits, isGitDirty, isGitRoot, prepareGitCopy, PushChanged, pushCommit, pushTarget, showChanges } from './gitCopy.js';
import { normalizeHosts, startNetworkProxy } from './networkProxy.js';
import { guardRemote, RemoteFailure, rememberFiles, remoteFileTools, type RemoteContext } from './remote.js';
import { bindWorkspaceRun, workspaceRun, type CommandInput, type WorkspaceDomain, type WorkspaceHandle } from './runs.js';
import { createTask, FINAL, listTasks, readTask, removeTask, saveTask, taskDir, taskId, taskKnown, type TaskRecord } from './taskStore.js';
import { clip, listed, MAX_CARD, MAX_CARD_COMMAND, remoteSentence, say, stepText, visible, withoutPaths, type Locale } from './taskText.js';

const MAX_RUNNING = 3;
/** Queued and running together. */
const MAX_OPEN = 20;
const MAX_OPEN_EACH = 5;
/** Messages whose chat turn may still start work. More than that are answered as ordinary chat. */
const MAX_OFFERED = 40;
const MAX_OFFERED_EACH = 10;
const GB = 2 ** 30;
/** Disk for the copy of one task, for all copies kept, and what stays free on the computer. */
const MAX_COPY = 5 * GB;
const MAX_COPIES = 20 * GB;
const KEEP_FREE = 5 * GB;
/** A channel can ask for less. */
const MAX_MINUTES = 30;
/** Id in TaskRecord.sandboxes while a remote workspace may be online. */
const NETWORK = 'network';
/** Test commands kept for one version of the files. */
const MAX_TESTS = 30;
/** How often a card is asked again because its content changed while the owner was deciding. */
const MAX_ROUNDS = 3;
const MAX_STEPS = 200;
const DAY = 24 * 60 * 60_000;
const KEEP_MS = 7 * DAY;
/** Cards of the owner stay open this long; the 30 minutes of work do not run meanwhile. */
const OWNER_WAIT_MS = DAY;

/** What the channel does for the tasks; the rest is engine code. */
export interface TaskHost {
  kind: string;
  multiPeer?: boolean;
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

/** Something that goes on outside the engine: a sandbox, a remote command, a remote workspace that is online. Both methods resolve when it is known to be over. */
type Box = Pick<WorkspaceSandbox, 'id' | 'stop' | 'dispose'>;
interface Live {
  rec: TaskRecord;
  sandbox: WorkspaceSandbox | null;
  remote?: RemoteWorkspace;
  /** One command has the approval to be online right now. */
  online?: boolean;
  /** Code was to be pushed from a remote workspace, or was handed over as a patch. */
  noPush?: boolean;
  /** Everything that is not known to be stopped, the sandbox above included. */
  boxes: Set<Box>;
  /** Work of the engine for this task that is still going on: a tool call, the start, the collecting at the end. */
  busy: Set<Promise<unknown>>;
  domain?: WorkspaceDomain;
  stop: AbortController;
  off: () => void;
  timer: NodeJS.Timeout | null;
  since: number;
  lastStep: string;
  /** Set once an outcome is decided (TaskRecord.ending); later ones are ignored. */
  ending: boolean;
  /** Resolves when everything is stopped and the outcome is reported. */
  over?: Promise<void>;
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
  /** Tasks of an earlier engine whose processes are being stopped. */
  private readonly recovering = new Map<string, TaskRecord>();
  private detached = false;
  /** Remote workspaces being put to sleep. Waking one meanwhile would lose what it starts. */
  private readonly sleeping = new Map<string, Promise<void>>();

  constructor(private readonly host: TaskHost) {}
  private get supported(): boolean { return !!this.host.driver.onTaskEvent && !!this.host.driver.sendApproval; }
  /** Stored tasks can outlive their channel binding and replay events without a new message. */
  private blocked(rec: TaskRecord): boolean {
    return !this.host.multiPeer && (typeof rec.peerId !== 'string' || isGroupPeer(this.host.kind, rec.peerId));
  }

  // ── The chat turn ────────────────────────────────────────────────────────

  /**
   * Called before the chat run exists. `duplicate` = this message was handled before, start nothing. null = the grant is unusable, go on
   * without a workspace. Otherwise bind() follows once the run row is written.
   */
  offer(input: OfferInput): 'duplicate' | { id: string } | null {
    const g = input.grant;
    if (!this.supported || typeof g?.taskKey !== 'string' || !g.taskKey || g.taskKey.length > 200 || (g.remote === true ? g.root !== undefined || !this.host.driver.openRemoteWorkspace : typeof g.root !== 'string' || !path.isAbsolute(g.root))
      || typeof g.requester?.id !== 'string' || !g.requester.id || (g.autonomy !== 'ask' && g.autonomy !== 'workspace')) return null;
    const id = taskId(this.host.kind, g.taskKey);
    if (taskKnown(id)) return 'duplicate'; // before the limits: a message that comes twice must not be answered twice
    // One whose chat turn never came into being has no end of its own, so an old one no longer counts.
    const open = listTasks(this.host.kind).filter((r) => r.state === 'offered' && Date.now() - r.createdAt < DAY);
    if (open.length >= MAX_OFFERED || open.filter((r) => r.requester.id === g.requester.id).length >= MAX_OFFERED_EACH) return null;
    const ref = typeof g.ref === 'string' ? { ref: g.ref.slice(0, 2000) } : {};
    let remote: TaskRecord['remote'];
    if (g.remote) try { const r = this.openRemote({ accountId: input.accountId, peerId: input.peerId, taskKey: g.taskKey, grant: { autonomy: g.autonomy, ...ref } }); remote = { id: r.id, root: r.root }; } catch { return null; }
    const minutes = Number(g.maxMinutes ?? MAX_MINUTES);
    const rec: TaskRecord = {
      id, kind: this.host.kind, taskKey: g.taskKey, accountId: input.accountId, peerId: input.peerId,
      requester: { id: g.requester.id, name: String(g.requester.name || g.requester.id).slice(0, 100) },
      state: 'offered', engine: '', createdAt: Date.now(), source: g.root ?? '', ...(remote ? { remote } : {}), git: false, shell: false,
      maxMinutes: Number.isFinite(minutes) ? Math.min(MAX_MINUTES, Math.max(1, minutes)) : MAX_MINUTES, activeMs: 0,
      userId: input.userId, modelId: input.modelId, agentSlug: input.agentSlug, request: input.request.slice(0, 40_000), chatRunId: input.chatRunId,
      title: '', sandboxes: [], seq: 0, steps: 0, unsent: [],
      grant: { ...(g.root ? { root: g.root } : {}), autonomy: g.autonomy, ...ref },
    };
    return createTask(rec) ? { id: rec.id } : 'duplicate';
  }
  private openRemote(rec: Pick<TaskRecord, 'accountId' | 'peerId' | 'taskKey' | 'grant'>): RemoteWorkspace {
    return guardRemote(() => this.host.driver.openRemoteWorkspace!(rec.accountId, rec.peerId, { taskKey: rec.taskKey, ...(rec.grant?.ref ? { ref: rec.grant.ref } : {}) }));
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
    if (rec?.state !== 'offered' || this.blocked(rec)) return;
    const runId = rec.chatRunId;
    bindWorkspaceRun(runId, {
      domain: { taskId: id, role: 'offer', folder: path.basename(rec.source), root: '', git: false, shell: false, online: false, ...(rec.remote ? { remote: rec.remote.root } : {}) },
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
    const theirs = [...this.live.values()].filter((l) => l.rec.requester.id === rec.requester.id).length;
    if (theirs >= MAX_OPEN_EACH) return `Error: this was not started. This person already has ${theirs} pieces of work waiting or running here, which is the limit. Tell them to ask again when one is finished.`;
    if (this.live.size >= MAX_OPEN) return `Error: this was not started. ${this.live.size} pieces of work are waiting or running on this computer, which is the limit. Tell the person to ask again later.`;
    if (!await this.granted(rec)) return 'Error: this was not started, because the owner changed the workspace settings. Tell the person to ask the owner.';
    if (!rec.remote) try { const seen = await inspectWorkspaceFolder(rec.source); rec.source = seen.root; rec.git = seen.git; } catch (e: any) {
      return `Error: the folder cannot be used: ${withoutPaths(String(e?.message || e), [rec.source])}. Tell the person that the owner has to check the workspace folder.`;
    }
    if (readTask(id)?.state !== 'offered') return 'Error: this work was cancelled.';
    rec.title = clip(visible(this.clean(rec, input.title).replace(/\s+/g, ' ').trim()), 80);
    rec.brief = input.brief;
    this.emit(rec, 'queued');
    this.live.set(id, this.fresh(rec));
    this.queue.push(id);
    this.pump();
    return 'Started. It runs in the background and its result will be posted in this chat. Tell the person in one short sentence that you have started; do not promise a result.';
  }

  // ── Events ───────────────────────────────────────────────────────────────

  private clean(rec: TaskRecord, text: string): string { return withoutPaths(text, [rec.remote?.root, rec.root, rec.source, taskDir(rec.id), this.live.get(rec.id)?.sandbox?.scratch]); }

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
    if (this.sending.has(rec.id) || this.detached || this.blocked(rec)) return;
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

  private fresh(rec: TaskRecord): Live { return { rec, sandbox: null, boxes: new Set(), busy: new Set(), stop: new AbortController(), off: () => {}, timer: null, since: 0, lastStep: '', ending: false }; }
  private pump(): void {
    // Of an earlier engine, with something that may still be running. Known from the disk, so also before startUp() gets to it.
    const leftovers = this.queue.length ? listTasks(this.host.kind).filter((r) => r.sandboxes.length && !this.live.has(r.id)) : [];
    for (const id of [...this.queue]) {
      const l = this.live.get(id);
      if (!l) { this.queue.splice(this.queue.indexOf(id), 1); continue; }
      const others = [...this.live.values()].filter((o) => o !== l && !this.queue.includes(o.rec.id));
      if (others.filter((o) => o.rec.state !== 'waiting_owner').length >= MAX_RUNNING) return;
      if ([...others.map((o) => o.rec), ...leftovers].some((o) => sharesFiles(o, l.rec))) continue; // worked on in place, one at a time
      this.queue.splice(this.queue.indexOf(id), 1);
      void this.track(l, this.launch(l)).catch((e) => this.end(l, 'failed', say(this.host.locale(), 'failed', { x: this.why(e) })));
    }
  }
  /** For people. */
  private why(e: any): string { return e instanceof RemoteFailure ? remoteSentence(this.host.locale(), e.reason) : String(e?.message || e); }

  private async openSandbox(l: Live, extra: { proxyPort?: number } = {}): Promise<WorkspaceSandbox> {
    const box = await openWorkspaceSandbox({ root: l.rec.root!, forbidden: vaults(), ...extra });
    l.boxes.add(box);
    l.rec.sandboxes.push(box.id); // before anything runs in it, so a restart finds what is left
    try { saveTask(l.rec); } catch (e) { await this.closeSandbox(l, box); throw e; }
    return box;
  }
  /** Throws while something in it may still run; then it stays on both lists and stopping is tried again when the task ends. */
  private async closeSandbox(l: Live, box: Box): Promise<void> {
    await box.dispose();
    this.forget(l, box);
  }
  private forget(l: Live, box: Box): void {
    l.boxes.delete(box);
    l.rec.sandboxes = l.rec.sandboxes.filter((id) => id !== box.id);
  }

  private track<T>(l: Live, work: Promise<T>): Promise<T> {
    l.busy.add(work);
    const gone = (): void => { l.busy.delete(work); };
    work.then(gone, gone);
    return work;
  }

  /** Asks the channel anew whether this person, folder and autonomy still stand, and looks whether the folder is still the same one. */
  private async granted(rec: TaskRecord): Promise<boolean> {
    const { driver } = this.host;
    if (!rec.grant || !driver.workspaceStillGranted) return true;
    const grant = { ...(rec.remote ? { remote: true as const } : { root: rec.grant.root! }), autonomy: rec.grant.autonomy, requester: rec.requester, taskKey: rec.taskKey, maxMinutes: rec.maxMinutes, ...(rec.grant.ref ? { ref: rec.grant.ref } : {}) };
    let timer: NodeJS.Timeout | undefined;
    try {
      const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 15_000); });
      return await Promise.race([Promise.resolve().then(() => driver.workspaceStillGranted!(rec.accountId, rec.peerId, grant)), late]) === true;
    } catch { return false; } finally { clearTimeout(timer); }
  }
  private async sameFolder(rec: TaskRecord): Promise<boolean> {
    return !rec.grant || !!rec.remote || (await fs.realpath(rec.grant.root!).catch(() => '') === rec.source && await isGitRoot(rec.source) === rec.git);
  }
  /** Throws with a sentence for people when the copy would take too much room. */
  private async reserveSpace(rec: TaskRecord): Promise<void> {
    const size = (n: number): string => `${(n / GB).toFixed(1)} GB`;
    const locale = this.host.locale();
    const need = await copyBytes(rec.source);
    if (need > MAX_COPY) throw new Error(say(locale, 'tooLarge', { x: size(need), m: size(MAX_COPY) }));
    const disk = await fs.statfs(taskDir(rec.id));
    const free = disk.bavail * disk.bsize;
    if (free < need + KEEP_FREE) throw new Error(say(locale, 'diskFull', { x: size(free), m: size(need) }));
    const kept = listTasks().reduce((n, r) => n + (r.id === rec.id ? 0 : r.bytes ?? 0), 0); // no await from here: two tasks that start together count each other
    if (kept + need > MAX_COPIES) throw new Error(say(locale, 'copiesFull', { x: size(kept), m: size(MAX_COPIES) }));
    rec.bytes = need;
    saveTask(rec);
  }

  private async launch(l: Live): Promise<void> {
    const { rec } = l;
    const locale = this.host.locale();
    const again = !!rec.sessionId;
    const allowed = async (): Promise<boolean> => {
      if (await this.granted(rec) && await this.sameFolder(rec)) return !l.ending;
      void this.end(l, 'cancelled', say(locale, 'grantGone'));
      return false;
    };
    if (!await allowed()) return;
    this.startClock(l);
    this.emit(rec, 'running', { step: rec.steps < MAX_STEPS ? { index: rec.steps++, text: say(locale, rec.remote ? 'wake' : again ? 'continued' : rec.git ? 'prepare' : 'begin') } : undefined });
    if (rec.remote) {
      await this.sleeping.get(rec.remote.id);
      l.remote = this.openRemote(rec);
      rec.shell = true;
      rec.root = path.join(taskDir(rec.id), 'files'); // stays empty: the run needs a folder on this computer, the work has none
      await fs.mkdir(rec.root, { recursive: true, mode: 0o700 });
      await l.remote.ensure(l.stop.signal);
      if (!again && !l.ending) await rememberFiles(this.remoteContext(l));
    } else if (!again) {
      rec.shell = (await workspaceShellCapability()).shell;
      if (rec.git) {
        await this.reserveSpace(rec);
        const made = await prepareGitCopy({ source: rec.source, dir: taskDir(rec.id), author: rec.agentSlug, branch: `task/${rec.id.slice(0, 8)}`, signal: l.stop.signal });
        rec.root = made.copy; rec.base = made.base; rec.ownerBranch = made.branch;
      } else rec.root = rec.source;
    }
    if (l.ending) return;
    if (rec.shell && !rec.remote) l.sandbox = await this.openSandbox(l);
    if (l.ending) return;
    if (again && rec.git && l.sandbox) await runCommand(l.sandbox, { command: 'rm -f .git/index.lock .git/HEAD.lock' }, l.stop.signal); // left by the git that the time limit ended
    rec.sessionId ??= await this.host.createSession({ userId: rec.userId, modelId: rec.modelId, title: rec.title, cwd: rec.root!, agentSlug: rec.agentSlug });
    const runId = randomUUID();
    rec.runId = runId;
    saveTask(rec);
    if (!await allowed()) return; // making the copy took time
    l.domain = rec.remote ? { taskId: rec.id, role: 'work', folder: '', root: '', git: false, shell: true, online: true, remote: rec.remote.root } : { taskId: rec.id, role: 'work', folder: path.basename(rec.source), root: rec.root!, git: rec.git, shell: rec.shell, online: rec.shell && rec.git && process.platform === 'darwin' };
    bindWorkspaceRun(runId, { domain: l.domain, handle: this.handle(l) });
    l.off = subscribe(runId, (ev) => this.onRunEvent(l, ev));
    await this.host.startRun({
      runId, sessionId: rec.sessionId, userId: rec.userId, modelId: rec.modelId, agentSlug: rec.agentSlug, accountId: rec.accountId, peerId: rec.peerId, cwd: rec.root!, workspaceTask: rec.id,
      message: again ? 'The time limit stopped you before. You may continue now: finish the task from where the files are now.'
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
      if (!l.rec.git && /^(write|edit|multi_edit|apply|delete|move|copy|workspace_(delete|write|edit|take_file))/.test(name)) l.rec.tests = undefined; // the tests saw an earlier version
      const text = stepText(this.host.locale(), name, args ?? {});
      if (text) this.step(l.rec, text);
    } else if (ev.type === 'done') {
      l.off();
      void this.track(l, this.finish(l, closingText(ev.payload)));
    } else if (ev.type === 'error') {
      if (ev.payload?.interrupted) return; // the engine is exiting; the next start reports it
      if (ev.payload?.aborted) void this.end(l, 'cancelled', say(this.host.locale(), 'cancelled'));
      else void this.end(l, 'failed', say(this.host.locale(), 'failed', { x: String(ev.payload?.detail || ev.payload?.error || '') }));
    }
  }

  /** A stop or a withdrawal still counts here: it ends whatever is being collected. */
  private async finish(l: Live, content: string): Promise<void> {
    const { rec } = l;
    const { signal } = l.stop;
    this.stopClock(l);
    let numbers: Partial<NonNullable<ChannelTaskEvent['result']>> = {};
    try {
      await l.sandbox?.stopCommands();
      if (rec.git) {
        const sha = await this.takeCommits(l, rec.title);
        const shown = rec.pushed?.sha ?? sha;
        const change = shown ? await describeChange(taskDir(rec.id), rec.base!, shown, signal) : { files: 0, added: 0, removed: 0 };
        numbers = { files: change.files, added: change.added, removed: change.removed, ...(rec.pushed ? { branch: rec.pushed.branch, pushed: true } : { pushed: false }), tests: await this.testsOf(rec, shown, signal) };
      } else numbers = { tests: await this.testsOf(rec, null) };
    } catch (e: any) {
      void this.end(l, 'failed', say(this.host.locale(), 'failed', { x: this.why(e) }));
      return;
    }
    // The chat shows Markdown: a list, or the lines run together.
    const ran = (numbers.tests === 'passed' || numbers.tests === 'failed' ? `\n\n${this.testLines(rec, numbers.tests).map((t) => `- ${t}`).join('\n')}` : '') + (l.noPush ? `\n\n${say(this.host.locale(), 'noPush')}` : '');
    void this.end(l, 'done', `${clip(content.trim() || say(this.host.locale(), 'noText'), 8000 - ran.length)}${ran}`, numbers);
  }

  /** The only way a task stops. The first outcome counts and is on disk before anything is stopped; it is reported when everything the task started is gone. */
  private end(l: Live, state: NonNullable<TaskRecord['ending']>['state'], text: string, extra?: NonNullable<TaskRecord['ending']>['extra']): Promise<void> {
    if (l.over) return l.over;
    const { rec } = l;
    l.ending = true;
    if (l.domain) l.domain.closed = true;
    this.stopClock(l);
    rec.ending = { state, text: clip(this.clean(rec, text), 8000), ...(extra ? { extra } : {}) };
    this.trySave(rec);
    l.off();
    l.stop.abort();
    l.settleCard?.('cancelled');
    this.release(l);
    return l.over = this.windDown(l);
  }
  private trySave(rec: TaskRecord): void { try { saveTask(rec); } catch (e: any) { console.warn(`[workspace] task ${rec.id}: ${e?.message || e}`); } }
  private release(l: Live): void {
    const { runId, ending } = l.rec;
    if (!runId) return;
    if (ending?.state !== 'done') abortRun(runId);
    bindWorkspaceRun(runId, null);
  }
  private async windDown(l: Live): Promise<void> {
    const { rec } = l;
    const stopping = (): void => this.step(rec, say(this.host.locale(), 'stopping'));
    const slow = setTimeout(stopping, 3_000);
    try {
      for (let wait = 1_000; ; wait = Math.min(wait * 2, 60_000)) {
        try {
          await Promise.all([...l.boxes].map((box) => box.stop()));
          await Promise.allSettled([...l.busy]);
          for (const box of [...l.boxes]) await this.closeSandbox(l, box); // also one that was being opened meanwhile
          if (!l.busy.size) break;
        } catch (e: any) {
          console.warn(`[workspace] task ${rec.id} is not stopped yet: ${e?.message || e}`);
          stopping();
          await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref(); });
        }
        if (this.detached) return; // the record has the outcome; the next start goes on from there
      }
    } finally { clearTimeout(slow); }
    l.off();
    this.release(l); // the run may have come up while the task was ending
    if (rec.git && rec.root) rec.bytes = await Promise.race([folderBytes([taskDir(rec.id)]), new Promise<undefined>((resolve) => { setTimeout(resolve, 10_000, undefined).unref(); })]).catch(() => undefined) ?? rec.bytes;
    this.live.delete(rec.id);
    this.report(rec);
    const { remote } = l;
    if (remote && ![...this.live.values()].some((o) => o.rec.remote?.id === remote.id)) {
      const asleep = remote.sleep().catch(() => { /* it falls asleep by itself when nothing uses it */ }).then(() => { this.sleeping.delete(remote.id); });
      this.sleeping.set(remote.id, asleep);
    }
    this.pump();
  }
  /** Sends the outcome that end() decided. */
  private report(rec: TaskRecord): void {
    const { state, text, extra } = rec.ending!;
    delete rec.ending;
    this.emit(rec, state, { result: { text, ...(rec.pushed ? { branch: rec.pushed.branch, pushed: true } : {}), ...extra } });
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

  /** A command as people see it on a card: exactly what will run, with hidden characters written out. If that is too long to be read in full, it is an error and nobody is asked. */
  private cardCommand(command: string): string {
    if (!command) throw new Error('command is required.');
    const shown = command.length > MAX_CARD_COMMAND ? command : visible(command, true);
    if (shown.length > MAX_CARD_COMMAND) throw new Error(`the command is too long to be shown in full to the people who decide (${shown.length} characters, at most ${MAX_CARD_COMMAND}). Nobody was asked and nothing was run. Split it into shorter commands.`);
    return shown;
  }
  /** What is approved is what happens, so a card for work on the owner's computer is not sent when taking the paths out would change this part of it. */
  private sameOnCard(rec: TaskRecord, what: 'command' | 'path', shown: string): string {
    if (this.clean(rec, shown) !== shown) throw new Error(`the ${what} contains a full path of this computer, which is not sent to the chat, so the owner could not see what they approve. Nobody was asked and nothing was done. ${what === 'command' ? 'Commands start in the workspace folder: leave out "cd" into it and use relative paths.' : 'Rename it first.'}`);
    return shown;
  }
  private cardReason(rec: TaskRecord, reason: string): string[] {
    return reason ? [say(this.host.locale(), 'reason', { x: clip(this.clean(rec, visible(reason)), 300) })] : [];
  }
  /** One question, one card; its text is already without the paths of this computer. Whatever happens to the task meanwhile, only an explicit approval of this card is a yes. */
  private async ask(l: Live, card: { toolName: string; args: unknown; preview: string; change?: ChannelTaskChange; action?: 'network'; minutes?: number; approvalId?: string }, signal?: AbortSignal): Promise<'approved' | string> {
    const { rec } = l;
    if (l.ending || signal?.aborted) return 'Error: this task has ended.';
    if (card.preview.length > MAX_CARD) return 'Error: this is too long to be shown in full to the people who decide, so nobody was asked and nothing was done. Make it shorter or split it into parts.';
    const approvalId = card.approvalId ?? randomUUID();
    const wasRunning = rec.state === 'running';
    this.stopClock(l);
    if (wasRunning) this.emit(rec, 'waiting_owner');
    const full: ChannelApprovalCard = {
      approvalId, runId: rec.runId!, toolName: card.toolName, arguments: JSON.stringify(card.args), preview: card.preview, localOnly: false, ...(rec.remote ? {} : { ownerOnly: true }), taskKey: rec.taskKey, // a remote workspace is not the owner's own computer: the channel knows who decides
      ...(card.change ? { change: card.change } : {}), ...(card.action ? { action: card.action, minutes: card.minutes } : {}),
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
    if (rec.remote) return outcome === 'rejected' ? 'This was declined. Do not try to reach the same result another way.' : outcome === 'timeout' ? 'Nobody answered within a day, so this was not done.' : 'The question could not be delivered, so this was not done.';
    return outcome === 'rejected' ? 'The owner declined this. Do not try to reach the same result another way.'
      : outcome === 'timeout' ? 'The owner did not answer within a day, so this was not done.' : 'The question could not be delivered to the owner, so this was not done.';
  }

  // ── Tools ────────────────────────────────────────────────────────────────

  private handle(l: Live): WorkspaceHandle {
    const alive = <T extends unknown[]>(fn: (...args: T) => Promise<string>) => async (...args: T): Promise<string> => (l.ending ? 'Error: this task has ended.' : this.withoutFolders(l, await this.track(l, fn(...args))));
    if (l.remote) return this.remoteHandle(l, alive);
    return {
      run: alive(async (input: CommandInput) => {
        // A plain folder has no version to compare with: another command makes what passed before worthless. What failed stays failed.
        if (!l.rec.git && !input.test && l.rec.tests) l.rec.tests.runs = l.rec.tests.runs.filter((t) => !t.passed);
        const r = await runCommand(l.sandbox!, input, l.stop.signal);
        if (input.test && input.command && !l.ending) await this.noteTest(l, input.command, r.code === 0 && !r.stopped);
        return l.rec.git && GIT_REMOTE.test(input.command) ? `${r.text}\n[This copy has no remote. To push, call workspace_push with the name of the new branch; it asks the owner and then pushes.]` : r.text;
      }),
      runOnline: alive((input) => this.runOnline(l, input)),
      changes: alive(async (input) => clipMiddle(await showChanges({ sandbox: l.sandbox, dir: taskDir(l.rec.id), base: l.rec.base!, head: l.rec.head, path: input.path, signal: l.stop.signal }))),
      push: alive((input) => this.push(l, input)),
      remove: alive((input) => this.remove(l, input)),
    };
  }
  /** The model may name its own folder; what it reads back should not teach it the rest of the disk. */
  private withoutFolders(l: Live, text: string): string { return l.sandbox ? text.split(l.sandbox.scratch).join('$TMPDIR') : text; }

  // ── Work on another computer ─────────────────────────────────────────────

  /** `id` is on record before anything starts there and stays until it is known to be over, so a task that ends and the next engine both stop what is left. */
  private async remoteBox(l: Live, id: string, stop: () => Promise<void>): Promise<Box> {
    const box: Box = { id, stop, dispose: stop };
    l.boxes.add(box);
    l.rec.sandboxes.push(id);
    try { saveTask(l.rec); } catch (e) { this.forget(l, box); throw e; }
    return box;
  }
  private remoteContext(l: Live): RemoteContext {
    const remote = l.remote!;
    return {
      remote, signal: l.stop.signal, clip: clipMiddle, handedPatch: () => { l.noPush = true; },
      command: async (argv, { timeoutMs, signal }) => {
        const left = l.online ? undefined : [...l.boxes].find((b) => b.id === NETWORK);
        if (left) await this.closeSandbox(l, left); // could not be confirmed offline before, and no command without an approval runs until it is
        const id = randomUUID();
        const box = await this.remoteBox(l, id, () => remote.stop(id));
        let out = '';
        try {
          const r = await remote.exec({ id, argv, cwd: remote.root, timeoutMs }, (text) => { out += text; }, signal ? AbortSignal.any([l.stop.signal, signal]) : l.stop.signal);
          this.forget(l, box);
          return { code: r.code, out, truncated: r.truncated, ...(r.stopped ? { stopped: r.stopped } : {}) };
        } catch (e) {
          await this.closeSandbox(l, box).catch(() => { /* stays on the list; tried again when the task ends */ });
          throw e;
        }
      },
    };
  }
  private async remoteRun(l: Live, context: RemoteContext, input: CommandInput): Promise<{ passed: boolean; text: string }> {
    if (!input.command) return { passed: false, text: 'Error: command is required.' };
    const r = await context.command(['/bin/sh', '-c', input.command], { timeoutMs: input.timeoutMs ?? 300_000, signal: input.signal });
    const why = { timeout: 'it reached its time limit', cancelled: 'the task was stopped', lost: 'the workspace stopped while it was running, so it did not finish' } as Record<string, string>;
    const text = clipMiddle(r.out.trimEnd());
    return {
      passed: r.code === 0 && !r.stopped,
      text: [text, ...(r.truncated ? ['[The output was too long. The rest is missing.]'] : []), r.stopped ? `[Stopped: ${why[r.stopped] ?? r.stopped}]` : `[Exit code ${r.code ?? 'unknown'}]`].filter(Boolean).join('\n\n'),
    };
  }
  private remoteHandle(l: Live, alive: <T extends unknown[]>(fn: (...args: T) => Promise<string>) => (...args: T) => Promise<string>): WorkspaceHandle {
    const context = this.remoteContext(l);
    const { changes, ...files } = remoteFileTools(context);
    const voidTests = (): void => { if (l.rec.tests) l.rec.tests.runs = l.rec.tests.runs.filter((t) => !t.passed); }; // no version to compare with, see handle()
    return {
      run: alive(async (input: CommandInput) => {
        if (!input.test) voidTests();
        const push = /\bgit\b[^\n;&|]*\spush\b/.test(input.command);
        if (push) l.noPush = true;
        const r = await this.remoteRun(l, context, input);
        if (input.test && input.command && !l.ending) await this.noteTest(l, input.command, r.passed);
        return push ? `${r.text}\n[Code cannot be pushed from here yet. Hand it over with workspace_hand_over and say that it was not pushed.]` : r.text;
      }),
      changes: alive(changes),
      remote: {
        read: alive(files.read), write: alive(files.write), edit: alive(files.edit), list: alive(files.list), search: alive(files.search),
        chatFiles: alive(files.chatFiles), take: alive(files.take), handOver: alive(files.handOver),
        runOnline: alive(async (input) => {
          const { minutes } = input;
          if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return `Error: minutes must be a whole number from 1 to ${MAX_MINUTES}.`;
          const shown = this.cardCommand(input.command);
          const locale = this.host.locale();
          const approvalId = randomUUID();
          const answer = await this.ask(l, {
            approvalId, action: 'network', minutes, toolName: 'workspace_network_run', args: { command: input.command, minutes },
            preview: [say(locale, 'cardNetwork', { x: minutes }), shown, ...this.cardReason(l.rec, input.reason)].join('\n'),
          }, input.signal);
          if (answer !== 'approved') return answer;
          voidTests();
          // The agent does nothing else meanwhile: tool calls never run in parallel, and pump() starts no other task of this workspace.
          const online = await this.remoteBox(l, NETWORK, () => l.remote!.closeNetwork());
          l.online = true;
          try {
            const { untilMs } = await l.remote!.openNetwork(approvalId, input.signal ? AbortSignal.any([l.stop.signal, input.signal]) : l.stop.signal);
            if (untilMs <= Date.now()) return 'Error: the time that was approved is over, so the command did not run.';
            return (await this.remoteRun(l, context, { command: input.command, timeoutMs: Math.min(minutes * 60_000, untilMs - Date.now()), signal: input.signal })).text;
          } finally { l.online = false; await this.closeSandbox(l, online); }
        }),
      },
    };
  }

  private async runOnline(l: Live, input: CommandInput & { hosts: unknown; reason: string }): Promise<string> {
    const hosts = normalizeHosts(input.hosts);
    if (!hosts?.length) return 'Error: name the exact public hosts, e.g. ["registry.npmjs.org"], without wildcards, addresses or ports.';
    const { rec } = l;
    const shown = this.sameOnCard(rec, 'command', this.cardCommand(input.command));
    const locale = this.host.locale();
    const answer = await this.ask(l, {
      toolName: 'workspace_run_online', args: { command: input.command, hosts },
      preview: [say(locale, 'cardOnline', { x: hosts.join(', ') }), shown, ...this.cardReason(rec, input.reason)].join('\n'),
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
    const { signal } = l.stop;
    if (l.sandbox) await commitLeftovers({ sandbox: l.sandbox, message, signal });
    const sha = l.sandbox ? await importCommits({ sandbox: l.sandbox, dir, base: rec.base!, signal }) : await commitFiles({ dir, base: rec.base!, from: rec.head ?? rec.base!, message, signal });
    if (sha) { rec.head = sha; saveTask(rec); }
    return sha;
  }
  /** Each command counts with its last outcome on this version of the files, so a narrower run that passes does not hide the one that failed. */
  private async noteTest(l: Live, command: string, passed: boolean): Promise<void> {
    const { rec } = l;
    const tree = rec.git ? await workingTree(l.sandbox!) : '';
    const name = visible(command.trim(), true).replace(/\s*\n\s*/g, ' ; ');
    const others = rec.tests?.tree === tree ? rec.tests.runs.filter((t) => t.command !== name) : [];
    const runs = [...others, { command: name, passed }];
    if (runs.length > MAX_TESTS) runs.splice(Math.max(0, runs.findIndex((t) => t.passed)), 1);
    rec.tests = { tree, runs };
  }
  /** What the owner and the chat read about the tests: every command and how it ended. */
  private testLines(rec: TaskRecord, tests: 'passed' | 'failed' | 'not_run'): string[] {
    const locale = this.host.locale();
    if (tests === 'not_run') return [say(locale, 'testsNone')];
    const runs = [...rec.tests!.runs].sort((a, b) => Number(a.passed) - Number(b.passed));
    const line = (t: { command: string; passed: boolean }): string => this.clean(rec, say(locale, t.passed ? 'testsPassed' : 'testsFailed', { x: clip(t.command, 200) }));
    return [...runs.slice(0, 10).map(line), ...(runs.length > 10 ? [say(locale, 'more', { x: runs.length - 10 })] : [])];
  }
  /** A test run counts only for exactly the files it saw. */
  private async testsOf(rec: TaskRecord, sha: string | null, signal?: AbortSignal): Promise<'passed' | 'failed' | 'not_run'> {
    if (!rec.tests?.runs?.length || (rec.git && (!sha || await commitTree(taskDir(rec.id), sha, signal) !== rec.tests.tree))) return 'not_run';
    return rec.tests.runs.every((t) => t.passed) ? 'passed' : 'failed';
  }

  private async push(l: Live, input: { branch: string; message: string; signal?: AbortSignal }): Promise<string> {
    const { rec } = l;
    const problem = branchNameProblem(input.branch, rec.ownerBranch ?? '');
    if (problem) return `Error: ${problem}`;
    const dir = taskDir(rec.id);
    const ownerBranch = rec.ownerBranch ?? '';
    const { signal } = l.stop;
    const locale = this.host.locale();
    for (let round = 0; round < MAX_ROUNDS; round++) {
      try {
        const target = await pushTarget(rec.source, ownerBranch);
        const sha = await this.takeCommits(l, input.message);
        if (!sha) return 'There is nothing to push: the files are the same as at the start.';
        const message = this.clean(rec, await describeCommits(dir, rec.base!, sha, signal));
        const change: ChannelTaskChange = { ...await describeChange(dir, rec.base!, sha, signal), branch: input.branch, tests: await this.testsOf(rec, sha, signal), remote: target.shown, commit: sha, message };
        const head = [
          ...(round ? [say(locale, 'cardChanged')] : []), say(locale, 'cardPush', { x: input.branch }), say(locale, 'cardRemote', { x: target.shown }), say(locale, 'cardCommit', { x: sha }),
          ...message.split('\n').map((line) => `    ${line}`), say(locale, 'cardFiles', { x: change.files, a: change.added, b: change.removed }),
          ...this.testLines(rec, change.tests),
        ].join('\n');
        const answer = await this.ask(l, {
          toolName: 'workspace_push', args: { remote: target.shown, branch: input.branch, commit: sha, message }, change,
          preview: [head, ...listed(locale, change.names, change.files, MAX_CARD - head.length)].join('\n'),
        }, input.signal);
        if (answer !== 'approved') return answer;
        // The approval is for this commit and this address. If either is another one now, it counts for nothing and the owner sees a new card.
        if (await this.takeCommits(l, input.message) !== sha) continue;
        await pushCommit({ source: rec.source, dir, id: rec.id, sha, branch: input.branch, ownerBranch, target, signal });
        rec.pushed = { branch: input.branch, sha };
        saveTask(rec);
        return `Pushed to the new branch ${input.branch}: ${change.files} files, +${change.added} -${change.removed}. Tests on this version: ${change.tests}.`;
      } catch (e: any) {
        if (!(e instanceof PushChanged)) return l.ending ? 'Error: this task has ended.' : `Error: ${this.clean(rec, String(e?.message || e))}`;
      }
    }
    return 'Error: the commits or the address of the remote kept changing while the owner was deciding. Nothing was pushed.';
  }

  private async remove(l: Live, input: { path: string; reason: string; signal?: AbortSignal }): Promise<string> {
    const { rec } = l;
    const root = rec.root!;
    const find = async (): Promise<{ full: string; seen: string; names: string[] }> => {
      const asked = path.resolve(root, input.path);
      const parent = await fs.realpath(path.dirname(asked)).catch((e) => { throw isInside(asked, root) ? e : new Error('the path is outside the workspace'); });
      const full = path.join(parent, path.basename(asked)); // the entry itself may be a link: then the link goes, not its target
      if (!input.path || full === root || !isInside(full, root)) throw new Error('the path is outside the workspace');
      const seen: string[] = [];
      const names: string[] = [];
      const note = (rel: string, st: Stats): void => { seen.push(`${rel}\0${st.dev}\0${st.ino}\0${st.size}\0${st.mtimeMs}`); if (seen.length > 5000) throw new Error('this folder holds too many files, delete it in parts'); };
      const walk = async (rel: string): Promise<void> => {
        const st = await fs.lstat(path.join(full, rel));
        note(rel, st);
        if (rel) names.push(visible(rel + (st.isDirectory() ? path.sep : '')));
        if (st.isDirectory()) for (const name of (await fs.readdir(path.join(full, rel))).sort()) await walk(path.join(rel, name));
      };
      await walk('');
      return { full, seen: seen.join('\n'), names };
    };
    const locale = this.host.locale();
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const before = await find();
      const rel = path.relative(root, before.full);
      const head = [...(round ? [say(locale, 'cardChanged')] : []), say(locale, 'cardDelete', { x: this.sameOnCard(rec, 'path', visible(rel)) })].join('\n');
      const reason = this.cardReason(rec, input.reason);
      const names = listed(locale, before.names.slice(0, 30).map((name) => `    ${name}`), before.names.length, MAX_CARD - head.length - reason.join('').length - 2);
      const answer = await this.ask(l, {
        toolName: 'workspace_delete', args: { path: rel, entries: before.names.length + 1 },
        preview: [head, ...names, ...reason].join('\n'),
      }, input.signal);
      if (answer !== 'approved') return answer;
      const now = await find();
      if (now.full !== before.full || now.seen !== before.seen) continue; // approved was something else
      await fs.rm(before.full, { recursive: true });
      return `Deleted ${rel}.`;
    }
    return 'Error: this kept changing while the owner was deciding, so nothing was deleted.';
  }

  // ── From the outside ─────────────────────────────────────────────────────

  /** Works in every state. `unknown`: no such work here. The key is taken, so a message that still comes with it starts nothing; nothing is reported. */
  async cancel(taskKey: string): Promise<'stopped' | 'over' | 'unknown'> {
    const id = taskId(this.host.kind, taskKey);
    const l = this.live.get(id);
    if (l) {
      const text = say(this.host.locale(), 'cancelled');
      if (l.rec.ending?.state === 'timed_out') { l.rec.ending = { state: 'cancelled', text }; this.trySave(l.rec); } // or it could still be continued
      const over = this.end(l, 'cancelled', text);
      const stopped = l.rec.ending?.state === 'cancelled'; // otherwise the outcome was decided before the request came, and that is what gets reported
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([over, new Promise<void>((resolve) => { timer = setTimeout(resolve, 10_000); })]); // what does not stop at once is reported later
      clearTimeout(timer);
      return stopped ? 'stopped' : 'over';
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
      const held = this.recovering.get(id) ?? rec;
      if (held.state !== 'timed_out' && held.ending?.state !== 'timed_out') return 'over';
      if (held.sandboxes.length || this.recovering.has(id)) return this.cancelLeftover(held);
      this.emit(rec, 'cancelled', { result: { text: say(this.host.locale(), 'cancelled') } });
      return 'stopped';
    }
    createTask({
      id, kind: this.host.kind, taskKey, accountId: '', peerId: '', requester: { id: '', name: '' }, state: 'cancelled', engine: '', createdAt: Date.now(), finishedAt: Date.now(),
      source: '', git: false, shell: false, maxMinutes: 0, activeMs: 0, userId: '', modelId: '', agentSlug: '', request: '', chatRunId: '', title: '', sandboxes: [], seq: 0, steps: 0, unsent: [],
    });
    return 'unknown';
  }
  /** Timed out, but what an earlier engine left running is not known to be gone. The cancellation is reported once it is. */
  private async cancelLeftover(rec: TaskRecord): Promise<'stopped' | 'over'> {
    if (!this.recovering.has(rec.id)) {
      if (rec.engine !== SELF_OWNER && await ownerAlive(rec.engine)) return 'over'; // another engine on this computer holds it
      rec = this.recovering.get(rec.id) ?? rec;
    }
    rec.ending = { state: 'cancelled', text: say(this.host.locale(), 'cancelled') };
    saveTask(rec);
    if (this.recovering.has(rec.id)) return 'stopped';
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.recover(rec), new Promise<void>((resolve) => { timer = setTimeout(resolve, 10_000); })]);
    clearTimeout(timer);
    return 'stopped';
  }
  /** After a time-out, with the time starting over. Not before everything of the first time is known to be gone. */
  continue(taskKey: string): 'continued' | 'not_waiting' | 'unknown' {
    const rec = readTask(taskId(this.host.kind, taskKey));
    if (!rec?.chatRunId) return 'unknown';
    if (rec.state !== 'timed_out' || this.blocked(rec) || rec.sandboxes.length || this.recovering.has(rec.id) || this.live.has(rec.id)) return 'not_waiting';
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
    this.recovering.clear();
    for (const l of this.live.values()) { this.stopClock(l); l.off(); l.settleCard = undefined; for (const box of l.boxes) void box.stop().catch(() => {}); }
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
      const final = FINAL.has(rec.state);
      if (final && !rec.sandboxes.length) { if (rec.unsent.length) void this.send(rec); continue; }
      if (this.recovering.has(rec.id) || await ownerAlive(rec.engine)) continue; // another engine on this computer holds it
      if (!final) { rec.ending ??= { state: 'failed', text: say(this.host.locale(), 'restarted') }; saveTask(rec); }
      await this.recover(rec);
    }
    await this.cleanUp();
  }
  /** Work of an engine that is gone: it is over once nothing of it runs any more. Tried again until that is certain. */
  private async recover(rec: TaskRecord, wait = 1_000): Promise<void> {
    this.recovering.set(rec.id, rec);
    const stop = async (id: string): Promise<void> => {
      if (!rec.remote) return stopLeftoverWorkspaceProcesses(id);
      const remote = this.openRemote(rec);
      await (id === NETWORK ? remote.closeNetwork() : remote.stop(id));
    };
    for (const id of [...rec.sandboxes]) {
      try { await stop(id); rec.sandboxes = rec.sandboxes.filter((x) => x !== id); } catch (e: any) { console.warn(`[workspace] task ${rec.id} is not stopped yet: ${e?.message || e}`); }
    }
    if (rec.sandboxes.length) {
      if (wait === 1_000 && !FINAL.has(rec.state) && rec.steps < MAX_STEPS) this.emit(rec, rec.state as ChannelTaskEvent['state'], { step: { index: rec.steps++, text: say(this.host.locale(), 'stopping') } });
      const timer = setTimeout(() => { this.retries.delete(`stop:${rec.id}`); void this.recover(rec, Math.min(wait * 2, 60_000)).catch(() => {}); }, wait);
      timer.unref();
      this.retries.set(`stop:${rec.id}`, timer);
      return;
    }
    this.recovering.delete(rec.id);
    if (rec.ending) this.report(rec); else { saveTask(rec); void this.send(rec); }
    this.pump(); // work on the same files was waiting for this
  }
  private async cleanUp(): Promise<void> {
    for (const rec of listTasks(this.host.kind)) {
      if (!rec.finishedAt || !FINAL.has(rec.state) || this.live.has(rec.id) || rec.sandboxes.length) continue;
      const age = Date.now() - rec.finishedAt;
      if (age < KEEP_MS - DAY) continue;
      const kept = rec.pushed?.sha ?? rec.base;
      const unpushed = !!rec.noticeAt || (!!rec.head && rec.head !== rec.pushed?.sha) || (rec.git && !!kept && await differsFrom(taskDir(rec.id), kept));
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

/** Tasks that work on the same files, not on a copy each. */
const sharesFiles = (a: TaskRecord, b: TaskRecord): boolean => (a.remote || b.remote ? a.remote?.id === b.remote?.id
  : !a.git && !b.git && (isInside(a.source, b.source) || isInside(b.source, a.source)));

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

/**
 * Tree id of everything git would commit now, without touching the index of the copy. Empty when it cannot be told, which never matches a commit.
 * `cp -p` keeps the time of the index. Git compares files with it by size and whole seconds, and reads a file only when the index is not newer than
 * that file: with a newer copy, an edit in the second of the last `git add` that keeps the size would be missed.
 */
async function workingTree(box: WorkspaceSandbox): Promise<string> {
  const index = q(path.join(box.scratch, 'tangu-index'));
  const r = await runCommand(box, { command: `rm -f ${index}; cp -p .git/index ${index}; export GIT_INDEX_FILE=${index}; git -c core.hooksPath=/dev/null -c core.fsmonitor=false add -A && echo "tree $(git write-tree)"`, timeoutMs: 120_000 }, new AbortController().signal);
  return /^tree ([0-9a-f]{40,64})$/m.exec(r.text)?.[1] ?? '';
}
