import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { entriesOf, loadSchedule, markEntryFired, nextScheduleOccurrence, ranHere, scheduleTime, type ScheduleEntry } from './agentSchedule.js';
import { executionRevision, museOccurrenceKey, museSlotReceipt, scheduleInput, scheduleKey, type MuseReceipt } from './agentScheduleExecution.js';
import { accountChanged, currentCloudAccount } from './cloudAccount.js';
import { noteRemoteEntriesCarried } from './remoteCreated.js';
import { remoteLocked } from './remoteLock.js';
import { createRun, getRunForUser } from './runStore.js';
import { isRecoveryHost } from './runProgress.js';
import { createRunStmt } from './stateStore/sqlStateStore.js';

export function museSlot(user: string, entry: ScheduleEntry, now: Date) {
  const at = nextScheduleOccurrence(entry, now);
  if (!at || at > now || !ranHere(entry)) return;
  const occurrence = { owner: 'muse', entryId: entry.id, originRunId: entry.originRunId, dueAt: at.toISOString() };
  const revision = executionRevision(entry);
  return { ...occurrence, occurrenceId: museOccurrenceKey(user, occurrence, revision), executionRevision: revision };
}

// A cycle may contain several independent entries. The set of siblings can change
// after a crash. Claim each slot separately, not by cycle, title or prompt.
export async function pendingMuseEntries(user: string, due: ScheduleEntry[], now: Date) {
  const pending: ScheduleEntry[] = [];
  for (const entry of due) {
    const slot = museSlot(user, entry, now);
    if (!slot) continue;
    const prior = await museSlotReceipt(user, slot, slot.executionRevision);
    if (!prior) { pending.push(entry); continue; }
    if (prior.executionRevision !== slot.executionRevision) continue;
    const run = await getRunForUser(prior.executionRunId, user);
    const input = scheduleInput(run?.input);
    if (run && run.app_id === deps().profile.appId && input.background === 'muse' &&
        !accountChanged(input) && currentCloudAccount() !== null &&
        input.scheduleOccurrences?.some((x: MuseReceipt) => x.occurrenceId === prior.occurrenceId &&
          x.executionRevision === slot.executionRevision && x.executionRunId === run.id)) {
      // Repair a missed write without replaying accepted work, even after failure.
      await noteRemoteEntriesCarried('muse', [entry.id], run.id);
      await markEntryFired('muse', entry.id, now, entry);
    }
  }
  return pending;
}

export function museOccurrences(user: string, due: ScheduleEntry[], now: Date, runId: string): MuseReceipt[] {
  return due.map(entry => {
    const slot = museSlot(user, entry, now);
    if (!slot) throw new Error('Schedule changed before launch');
    return { ...slot, type: 'agent_run', ok: true, executionRunId: runId,
      summary: `Muse · ${entry.name} · ${scheduleTime(new Date(slot.dueAt), entry.timeZone)}` };
  });
}

type Cycle = Parameters<typeof createRun>[0];

export async function commitMuseCycle(run: Cycle, slots: MuseReceipt[]) {
  if (!slots.length) return createRun(run);
  const account = currentCloudAccount();
  if (account === null || remoteLocked()) throw new Error('Muse schedule paused');
  const input = { ...run.input, scheduleOccurrences: slots, ...(isRecoveryHost() && { hostRecovery: true }),
    ...(typeof account === 'string' && { cloudAccount: account }) };
  const claims = slots.map(slot => [slot.occurrenceId, run.userId, scheduleKey('muse', slot.entryId), JSON.stringify([slot])]);
  const sql = `INSERT INTO automation_executions (id,user_id,trigger_id,origin,status,steps)
    VALUES ${claims.map(() => "(?,?,?,'auto','done',?)").join(',')}`;
  const host = deps().host;
  // The outer status records acceptance, like agent_run. listExecutions reads
  // the linked run status separately. A collision rolls back the entire cycle.
  if (host.transactionSync) {
    const stmt = createRunStmt({ ...run, input });
    host.transactionSync(q => { q(sql, claims.flat()); q(stmt.sql, stmt.params); });
    return;
  }
  await query(sql, claims.flat());
  try { await createRun({ ...run, input }); }
  catch (err) {
    // On hosts without transactions undo only our own claims after proving
    // the insert did not commit. An unavailable store must not cause replays.
    if (!await getRunForUser(run.id, run.userId)) {
      for (const [id, userId, , steps] of claims) {
        await query('DELETE FROM automation_executions WHERE id = ? AND user_id = ? AND steps = ?', [id, userId, steps]);
      }
    }
    throw err;
  }
}

export async function currentMuseEntry(step: MuseReceipt) {
  const db = await loadSchedule('muse');
  const entry = db && entriesOf(db).find(e => e.id === step.entryId);
  return entry && ranHere(entry) && executionRevision(entry) === step.executionRevision ? entry : null;
}
