import { v5 as uuidv5 } from 'uuid';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { accountChanged, currentCloudAccount } from './cloudAccount.js';
import { parseLocalCalStart, parseRepeat, ranHere, type ScheduleEntry } from './agentSchedule.js';
import { getRunForUser } from './runStore.js';

// If admission throws after the durable insert, leave an explicit terminal
// receipt. Never replace another worker's running or terminal result.
export async function failQueuedSchedule(user: string, id: string): Promise<void> {
  await query(`UPDATE agent_runs SET status='failed', error='schedule: queue admission failed', updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND user_id=? AND status='queued'`, [id, user]);
}

export interface ScheduleOccurrence {
  entryId: string;
  owner: string;
  dueAt: string;
  originRunId?: string;
}

export const scheduleKey = (owner: string, id: string) => `sched:${owner}:${id}`;

export function occurrenceKey(userId: string, appId: string, occurrence: ScheduleOccurrence) {
  const { owner, entryId, dueAt } = occurrence;
  return uuidv5(JSON.stringify(['tangu:schedule', appId, userId, scheduleKey(owner, entryId), owner, entryId, dueAt]), uuidv5.URL);
}

// Keep the original key through a rename or a retry in a different editing run.
export function executionRevision(entry: ScheduleEntry) {
  return uuidv5(JSON.stringify([
    entry.device, entry.auto, entry.date, entry.timeZone, entry.repeat, entry.prompt, entry.description,
  ]), uuidv5.URL);
}

export function scheduleInput(raw: unknown): Record<string, any> {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return value && typeof value === 'object' ? value : {};
}

export type MuseReceipt = ScheduleOccurrence & {
  type: 'agent_run';
  ok: true;
  summary: string;
  executionRunId: string;
  executionRevision: string;
  occurrenceId: string;
  file?: { path: string; digest: string; state: 'sending' | 'failed' | 'sent' | 'unknown'; attempts: number; messageId?: string; format?: 'local-path' };
};

export async function museReceipt(id: string, user: string) {
  const [row] = await query<{ steps: string }[]>(
    "SELECT steps FROM automation_executions WHERE id = ? AND user_id = ? AND trigger_id LIKE 'sched:muse:%'", [id, user]);
  if (!row) return;
  const [step] = JSON.parse(row.steps) as MuseReceipt[];
  if (step?.occurrenceId !== id || step.owner !== 'muse' || !step.executionRunId) throw new Error('Invalid schedule receipt');
  return { step, raw: row.steps };
}

// A replacement can keep the same due time while the previous cycle is
// between its durable insert and the calendar write. Only Muse groups tasks
// into a carrier. Leave ordinary agents' existing run IDs unchanged.
export function museOccurrenceKey(user: string, slot: ScheduleOccurrence, revision: string) {
  return uuidv5(revision, occurrenceKey(user, deps().profile.appId, slot));
}

export async function museSlotReceipt(user: string, slot: ScheduleOccurrence, revision: string) {
  const current = await museReceipt(museOccurrenceKey(user, slot, revision), user);
  if (current) return current.step;
  // Pre-revision IDs can repair only the exact task they admitted.
  const legacy = await museReceipt(occurrenceKey(user, deps().profile.appId, slot), user);
  return legacy?.step.executionRevision === revision ? legacy.step : undefined;
}

// lastRun is the time of the tick, which can be hours later than the slot.
// Only join this particular occurrence, never the most recent run in a session.
export async function scheduleOutcome(owner: string, entry: ScheduleEntry, user: string): Promise<string> {
  if (!entry.auto || !entry.lastRun || !ranHere(entry)) return '';
  const unknown = ' Execution and delivery unverified.';
  try {
    const at = Date.parse(entry.lastRun);
    const anchor = parseLocalCalStart(entry.date, entry.timeZone)?.getTime();
    const every = parseRepeat(entry.repeat);
    if (anchor === undefined || !Number.isFinite(at) || at < anchor || (entry.repeat && !every)) return '';
    const dueAt = new Date(every ? anchor + Math.floor((at - anchor) / every) * every : anchor).toISOString();
    const slot = { owner, entryId: entry.id, dueAt };
    const muse = owner === 'muse';
    const step = muse ? await museSlotReceipt(user, slot, executionRevision(entry)) : undefined;
    if (muse && !step) return unknown;
    const id = step?.occurrenceId ?? occurrenceKey(user, deps().profile.appId, slot);
    const run = await getRunForUser(step?.executionRunId ?? uuidv5('run', id), user);
    if (!run || run.app_id !== deps().profile.appId) return unknown;
    const input = scheduleInput(run.input);
    if (currentCloudAccount() === null || accountChanged(input)) return unknown;
    const occurrence = muse ? input.scheduleOccurrences?.find((x: MuseReceipt) => x.occurrenceId === id) : input.scheduleOccurrence;
    if (occurrence?.occurrenceId !== id || occurrence.executionRunId !== run.id ||
        occurrence.executionRevision !== executionRevision(entry)) return unknown;
    const file = step?.file;
    const delivery = file?.state === 'sent' && file.messageId && file.format === 'local-path' ? 'local file path delivered to inbox'
      : file?.state === 'failed' ? 'file delivery failed' : 'delivery unverified';
    return ` Trigger ${dueAt}, ${muse ? 'Muse cycle' : 'execution'} ${run.status}, ${delivery}. Run status alone does not verify the task.`;
  } catch { return unknown; }
}
