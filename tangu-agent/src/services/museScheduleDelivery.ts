/** One file location per calendar occurrence. The model never supplies a recipient,
 * an absolute path, a delivery status or a replacement body on retry. */
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { L } from '../tui/i18n.js';
import { query } from '../core/db.js';
import { agentsDir } from '../core/tanguHome.js';
import { deps } from '../seams/runtime.js';
import { normalizeLibraryPath } from '../contracts/museSpace.js';
import { isLibraryMemoryRel } from '../contracts/memoryLayers.js';
import { checkReadPath } from '../tools/fsPolicy.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { sendInboxMessage } from '../tools/builtin/inboxSend.js';
import { readSyncBytes } from './agentSyncPaths.js';
import { museReceipt, scheduleInput, type MuseReceipt } from './agentScheduleExecution.js';
import { accountChanged, currentCloudAccount } from './cloudAccount.js';
import { currentMuseEntry } from './museSchedule.js';
import { museLibraryDir } from './museSpace.js';
import { remoteLocked } from './remoteLock.js';
import { effectiveRemote } from './remoteOrigin.js';
import { getRunForUser } from './runStore.js';

// The synchronous tool catalog is also rebuilt for queued runs after restart.
// Cache only the current cycle's catalog decision. Execution always rechecks
// the durable run, session, account, calendar revision and individual receipt.
let catalog: { runId: string; userId: string; sessionId: string; enabled: boolean } | undefined;
export function beginScheduledDelivery(runId: string, userId: string, sessionId: string, count: number) {
  catalog = { runId, userId, sessionId, enabled: count > 0 };
}
export function canDeliverScheduledFile(ctx: ToolContext): boolean {
  const { runId, userId, sessionId } = ctx;
  if (!runId || !sessionId || !ctx.muse || ctx.agentSlug !== 'muse' ||
      ctx.subAgentDepth || ctx.planMode || effectiveRemote(ctx)) return false;
  if (catalog?.runId === runId && catalog.userId === userId && catalog.sessionId === sessionId) return catalog.enabled;
  try {
    const row = deps().host.transactionSync?.(q => q(
      "SELECT input FROM agent_runs WHERE id=? AND user_id=? AND session_id=? AND app_id=? AND status='running'",
      [runId, userId, sessionId, deps().profile.appId])[0]);
    if (!row) return false;
    const input = scheduleInput(row.input);
    if (!eligibleCycle(input)) return false;
    const enabled = (Array.isArray(input.scheduleOccurrences) && input.scheduleOccurrences.some(
      s => s?.owner === 'muse' && s.executionRunId === runId && s.occurrenceId)) ||
      (Array.isArray(input.scheduleRetries) && input.scheduleRetries.some(id => typeof id === 'string' && id));
    catalog = { runId, userId, sessionId, enabled };
    return enabled;
  } catch { return false; }
}

function eligibleCycle(input: Record<string, any>) {
  return input.background === 'muse' && currentCloudAccount() !== null && !accountChanged(input) &&
    (!input.museOwner || input.museOwner === deps().brain.amadeus?.accountNamespace?.());
}

async function cycle(user: string, id: string) {
  const run = await getRunForUser(id, user);
  if (!run || run.app_id !== deps().profile.appId) return;
  const input = scheduleInput(run.input);
  if (!eligibleCycle(input)) return;
  return { status: run.status, input, session: run.session_id };
}

function owns(input: Record<string, any>, step: MuseReceipt) {
  return input.scheduleOccurrences?.some((s: MuseReceipt) => s.occurrenceId === step.occurrenceId &&
    s.executionRunId === step.executionRunId && s.executionRevision === step.executionRevision && s.entryId === step.entryId);
}

// No wake, notification or new run for retries. Offer a single retry in a
// normal eligible cycle, only for a previously attempted, definitely failed send.
export async function pendingFileRetries(user: string): Promise<string[]> {
  const rows = await query<{ id: string }[]>(`SELECT id FROM automation_executions
    WHERE user_id = ? AND trigger_id LIKE 'sched:muse:%' AND steps LIKE '%"state":"failed"%'
    ORDER BY created_at DESC LIMIT 20`, [user]);
  const ids: string[] = [];
  for (const { id } of rows) {
    const step = (await museReceipt(id, user))?.step;
    if (!step || step.file?.state !== 'failed' || step.file.attempts !== 1) continue;
    const source = await cycle(user, step.executionRunId);
    if (source?.status === 'done' && owns(source.input, step) && await currentMuseEntry(step)) ids.push(id);
  }
  return ids;
}

function fingerprint(rel: string, ctx: ToolContext) {
  if (isLibraryMemoryRel(rel) || /[\r\n]/.test(rel)) return;
  const path = join(museLibraryDir(), rel);
  if (!checkReadPath(path, ctx).ok) return;
  const st = lstatSync(path);
  if (!st.isFile() || st.nlink !== 1 || !st.size || st.size > 16 * 1024 * 1024) return;
  const bytes = readSyncBytes(agentsDir(), path);
  if (!bytes || bytes.length !== st.size) return;
  return createHash('sha256').update(bytes).digest('hex');
}

export async function deliverScheduledFile(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const id = String(args.occurrence_id || '');
  const user = ctx.userId;
  const denied = 'Error: scheduled delivery unavailable. Do not substitute a DM or rerun the task.';
  if (!canDeliverScheduledFile(ctx) || !ctx.runId || remoteLocked() || ctx.signal?.aborted) return denied;
  const { resolveTools } = await import('../tools/toolRegistry.js');
  const origins = new Map<string, 'plugin' | 'core'>();
  resolveTools(ctx.profile ?? deps().profile, ctx, origins);
  if (origins.get('read_file') !== 'core' || origins.get('inbox_send') !== 'core') return denied;
  const current = await cycle(user, ctx.runId);
  if (current?.status !== 'running' || current.session !== ctx.sessionId) return denied;
  const receipt = await museReceipt(id, user);
  if (!receipt) return denied;
  const { step } = receipt;
  if (step.executionRunId === ctx.runId) {
    if (!owns(current.input, step)) return denied;
  } else {
    if (!Array.isArray(current.input.scheduleRetries) || !current.input.scheduleRetries.includes(id) || !step.file) return denied;
    const previous = await cycle(user, step.executionRunId);
    if (previous?.status !== 'done' || !owns(previous.input, step)) return denied;
  }
  const entry = await currentMuseEntry(step);
  if (!entry) return denied;
  const prior = step.file;
  if (prior?.state === 'sent') return prior.format === 'local-path' && prior.messageId
    ? 'Already delivered to the inbox. No duplicate sent.' : denied;
  if (prior && (prior.state !== 'failed' || prior.attempts !== 1)) return denied;
  const path = normalizeLibraryPath(args.path ?? prior?.path);
  if (!path || (prior && prior.path !== path)) return denied;
  let digest;
  try { digest = fingerprint(path, ctx); } catch { return denied; }
  if (!digest || (prior && prior.digest !== digest)) return denied;
  // Inbox notes reject file: URLs and resolve Markdown paths inside the vault.
  // This file is outside it. Provide an exact copyable path, never a dead link.
  const location = join(museLibraryDir(), path);
  if (/[\x00-\x1f\x7f\u2028\u2029]/.test(location)) return denied;
  const label = L('在本机打开此文件，请复制以下路径。', 'Copy this path to open the file on this device.');
  const body = `${label}\n\n\`\`\`text\n${location}\n\`\`\`\n\n<!-- schedule:${id} -->`;
  if (body.length > 4000) return denied;
  const update = async (file: NonNullable<MuseReceipt['file']>, expected: string) => {
    const steps = JSON.stringify([{ ...step, file }]);
    const rows = await query<{ id: string }[]>(`UPDATE automation_executions SET steps = ?
      WHERE id = ? AND user_id = ? AND steps = ? RETURNING id`, [steps, id, user, expected]);
    return rows.length === 1 ? steps : null;
  };
  const file = { path, digest, attempts: (prior?.attempts ?? 0) + 1, state: 'sending' as const };
  const claim = await update(file, receipt.raw);
  if (!claim) return denied;
  // Leave an ambiguous send claimed. A crash after INSERT cannot cause another send.
  const title = entry.name.trim().slice(0, 200);
  if (!canDeliverScheduledFile(ctx) || ctx.signal?.aborted || remoteLocked() || !eligibleCycle(current.input)) return denied;
  const result = await sendInboxMessage(user, { title, body, senderId: 'muse', forward: false });
  const [message] = await query<{ id: string }[]>(
    "SELECT id FROM inbox_messages WHERE user_id = ? AND sender_kind = 'agent' AND sender_id = 'muse' AND title = ? AND body = ? LIMIT 1",
    [user, title, body]);
  const state = message ? 'sent' : result.ok ? 'unknown' : 'failed';
  if (!await update({ ...file, state, messageId: message?.id, format: 'local-path' }, claim)) return denied;
  if (message) return 'Verified the file and delivered its local path to the inbox. Do not send another notification.';
  return state === 'failed' && file.attempts === 1
    ? 'Error: file verified, inbox delivery failed. Retry only this occurrence with no path. Do not repeat the task or DM.'
    : denied;
}
