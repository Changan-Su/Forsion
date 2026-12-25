/**
 * One file per workspace task: `<engine home>/workspaces/<id>/task.json`. The folder is made exclusively, so a message that is
 * delivered twice finds the first one even after an engine restart. A record that cannot be read counts as existing: the work is
 * not done a second time.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { workspaceCopiesDir } from '../sandbox/workspaceSandbox.js';
import { SELF_OWNER } from '../services/runOwner.js';
import type { ChannelTaskEvent } from '../channels/types.js';

/** `offered`: the message arrived, its chat turn may start the work. `closed`: that turn ended without starting any. Neither is reported. */
export type TaskState = ChannelTaskEvent['state'] | 'offered' | 'closed';
export const FINAL: ReadonlySet<TaskState> = new Set(['done', 'failed', 'cancelled', 'timed_out', 'rejected', 'closed']);

export interface TaskRecord {
  id: string;
  kind: string;
  taskKey: string;
  accountId: string;
  peerId: string;
  requester: { id: string; name: string };
  state: TaskState;
  /** The engine process that holds the task (services/runOwner.ts). */
  engine: string;
  createdAt: number;
  finishedAt?: number;
  /** The owner's folder. */
  source: string;
  git: boolean;
  /** Decided when the work starts and never raised later. */
  shell: boolean;
  maxMinutes: number;
  activeMs: number;
  userId: string;
  modelId: string;
  agentSlug: string;
  request: string;
  chatRunId: string;
  title: string;
  brief?: string;
  sessionId?: string;
  runId?: string;
  root?: string;
  base?: string;
  ownerBranch?: string;
  /** Ids of sandboxes that may still have processes (WorkspaceSandbox.id). */
  sandboxes: string[];
  seq: number;
  steps: number;
  /** Events the channel has not confirmed yet, oldest first. */
  unsent: ChannelTaskEvent[];
  tests?: { tree: string; passed: boolean; command: string };
  /** Last commit taken over into import.git. */
  head?: string;
  pushed?: { branch: string; sha: string };
  noticeAt?: number;
}

export const taskId = (kind: string, taskKey: string): string => createHash('sha256').update(`${kind}\0${taskKey}`).digest('hex').slice(0, 32);
export const taskDir = (id: string): string => path.join(workspaceCopiesDir(), id);
const file = (id: string): string => path.join(taskDir(id), 'task.json');

export function saveTask(rec: TaskRecord): void {
  rec.engine = SELF_OWNER;
  const temp = `${file(rec.id)}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try { writeFileSync(fd, JSON.stringify(rec)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file(rec.id));
}
/** false = this task exists already. */
export function createTask(rec: TaskRecord): boolean {
  mkdirSync(workspaceCopiesDir(), { recursive: true, mode: 0o700 });
  try { mkdirSync(taskDir(rec.id), { mode: 0o700 }); } catch (e: any) { if (e?.code === 'EEXIST') return false; throw e; }
  saveTask(rec);
  return true;
}
/** null = unreadable or absent. */
export function readTask(id: string): TaskRecord | null {
  try {
    const rec = JSON.parse(readFileSync(file(id), 'utf8')) as TaskRecord;
    return rec?.id === id && typeof rec.state === 'string' && Array.isArray(rec.unsent) && Array.isArray(rec.sandboxes) ? rec : null;
  } catch { return null; }
}
export function listTasks(kind: string): TaskRecord[] {
  let names: string[];
  try { names = readdirSync(workspaceCopiesDir()); } catch (e: any) { if (e?.code === 'ENOENT') return []; throw e; }
  return names.filter((n) => /^[0-9a-f]{32}$/.test(n)).map(readTask).filter((r): r is TaskRecord => r?.kind === kind);
}
export function removeTask(id: string): void { rmSync(taskDir(id), { recursive: true, force: true, maxRetries: 3 }); }
