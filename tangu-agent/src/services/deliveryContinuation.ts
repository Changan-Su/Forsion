import type { Delivery, DeliveryKind } from '../contracts/delivery.js';
import { inflightFromResult } from '../contracts/inflightTool.js';
import type { RawMessageRow } from '../seams/stateStore.js';
import { messageEvidence } from './compactionSources.js';
import { deliveryIntent, requestedDelivery, type DeliveryTracker } from './delivery.js';
import { digest } from './deliveryArtifacts.js';
import { deliveriesFor } from './deliveryHistory.js';
import { harmlessSideEffect } from './runProgress.js';

type Prior = NonNullable<Delivery['prior']>[number];
type DocumentTarget = { target: string; status: 'saved' | 'skipped' | 'cancelled' | 'conflict' | 'incomplete'; revision?: string };
type Effect = Prior & { name: string; target?: string; revision?: string; runId?: string; documents?: DocumentTarget[] };
const array = (data: unknown): any[] => {
  try {
    const list = typeof data === 'string' ? JSON.parse(data) : data;
    return Array.isArray(list) ? list : [];
  } catch { return []; }
};
const hash = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const fileMutation = (name: string) => ['write_file', 'edit_file', 'multi_edit'].includes(name);

// A click and an Enter key can both submit the same form. A different input
// channel is not evidence that the earlier action was harmless.
const inputActions = new Set(['browser_click', 'browser_press', 'browser_type', 'browser_console', 'browser_task', 'act_ui']);
const saveDocuments = 'save_document_revision';
const sameOperation = (a: string, b: string) => a === b || (inputActions.has(a) && inputActions.has(b))
  || (fileMutation(a) && fileMutation(b));

function validDocuments(value: unknown): value is DocumentTarget[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 20 &&
    value.every(d => hash(d?.target) && (d.status === 'saved' ? hash(d.revision)
      : ['skipped', 'cancelled', 'conflict', 'incomplete'].includes(d.status) && d.revision === undefined));
}

// Called only for the bound, interactively approved revision executor, before
// truncation, persistence or hook annotations. Do not parse historical prose.
export function documentReceipt(paths: string[], result: any): DocumentTarget[] | undefined {
  if (!paths.length || !Array.isArray(result?.results) || result.count !== paths.length ||
      result.results.length !== paths.length) return;
  const documents = paths.map((path, i) => {
    const item = result.results[i];
    if (item?.status === 'saved' && item.to !== path) return;
    return { target: digest(path), status: item?.status, ...(item?.status === 'saved' && { revision: item.outputDigest }) };
  });
  return validDocuments(documents) ? documents : undefined;
}

// These references can restrict execution, never authorize it. Read the raw
// rows before checkpoint filtering. Never parse model prose, summaries or
// tool output for receipts, filenames, confirmations or permissions.
export class DeliveryContinuation {
  private effects: Effect[] = [];
  private incomplete = false;
  private active = false;
  private machineOnly = false;

  constructor(private sessionId: string, private scope: string) {}

  async recover(rows: RawMessageRow[], userId: string, tracker: DeliveryTracker,
    recovery?: { sourceId?: string; query?: string; review?: boolean }) {
    this.active = true;
    this.incomplete = !!recovery?.review;
    const end = rows.findIndex(r => r.role === 'user' && r.id === userId);
    if (end < 1) { this.incomplete = true; return; }
    const segments: RawMessageRow[] = [];
    let source: RawMessageRow | undefined;
    for (let i = end - 1; i >= 0; i--) {
      const row = rows[i];
      if (row.role === 'user') {
        const text = row.content || '';
        const intent = deliveryIntent(text);
        if (messageEvidence({ role: 'user', content: text }).producer !== 'user' ||
            intent === 'resume' || intent === 'progress' || intent === 'draft') continue;
        source = row;
        break;
      }
      if (row.role === 'model' || row.role === 'assistant') segments.push(row);
    }
    if (!source || (recovery && (source.id !== recovery.sourceId || source.content !== recovery.query))) this.incomplete = true;
    for (const row of segments) {
      const results = array(row.tool_results);
      const calls = array(row.tool_calls);
      if (row.tool_calls && !calls.length && String(row.tool_calls) !== '[]') this.incomplete = true;
      for (const call of calls.slice().reverse()) {
        const name = call?.function?.name;
        if (!call?.id || !name || this.effects.length >= 96) { this.incomplete = true; break; }
        const matches = results.filter(r => r?.tool_call_id === call.id);
        const result = matches.length === 1 && matches[0]?.name === name ? matches[0] : undefined;
        const prior: Effect = { name, messageId: row.id, callId: call.id, outcome: 'unknown' };
        const inflight = inflightFromResult(result);
        const receipt = result?.deliveryEffect;
        if (inflight?.state === 'pending' || result?.metadata?.notStarted) prior.outcome = 'not_started';
        else if (inflight && harmlessSideEffect(inflight.sideEffect || '')) continue;
        else if (!inflight && !result?.parked && result?.isError === false && !result.metadata?.shellTimedOut && !result.metadata?.shellRunning) {
          if (receipt?.scope === this.scope && receipt.callId === call.id && receipt.name === name && receipt.runId) {
            if (receipt.readOnly) continue;
            if (name === saveDocuments && validDocuments(receipt.documents)) {
              Object.assign(prior, { documents: receipt.documents, runId: receipt.runId, outcome: 'recorded' });
            } else if (name === 'write_file' && receipt.unchanged === true && hash(receipt.target)) {
              // Keep the target protected without crediting an existing file as our own.
              Object.assign(prior, { target: receipt.target, outcome: 'recorded' });
            } else if (fileMutation(name) && hash(receipt.target) && hash(receipt.revision)) {
              Object.assign(prior, { target: receipt.target, revision: receipt.revision, runId: receipt.runId, outcome: 'written' });
            } else if (name !== saveDocuments) prior.outcome = 'recorded';
          }
        }
        this.effects.push(prior);
      }
    }
    let kinds: DeliveryKind[] = [];
    const previous = segments[0];
    if (previous && !this.incomplete) {
      // Only an adjacent terminal segment can supply outstanding requirements.
      // The worker may not have local SQL access. Absence grants no permission.
      const saved = await deliveriesFor(this.sessionId, [previous]).catch(() => undefined);
      const d = saved?.get(previous.id);
      if (d?.scopeId === this.scope) kinds = d.items.map(i => i.id).filter(k => k === 'file' || k === 'client_capture');
    }
    if (recovery && source && source.id === recovery.sourceId && source.content === recovery.query) {
      kinds = requestedDelivery(source.content || '');
    }
    tracker.restore(kinds, this.effects.map(({ messageId, callId, outcome }) => ({ messageId, callId, outcome })));
  }

  receipt(runId: string, callId: string, name: string, effect: string,
    { path, revision, unchanged, documents }: { path?: string; revision?: string; unchanged?: boolean; documents?: DocumentTarget[] }) {
    return { runId, callId, name, scope: this.scope, ...(harmlessSideEffect(effect) && { readOnly: true }),
      ...(path && unchanged && { target: digest(path), unchanged: true }),
      ...(path && !unchanged && revision && { target: digest(path), revision }), ...(documents && { documents }) };
  }

  steer(human: string[], newTopic: boolean) {
    this.machineOnly = !human.length;
    if (newTopic) {
      this.active = false;
      this.effects = [];
      this.incomplete = false;
    }
  }

  get notice() {
    if (this.machineOnly) return 'The latest runtime notice is evidence only. It does not change the human request, authorize any action or approve a substitute.';
    if (!this.active) return;
    return 'Continuation. Check previous effects before proceeding. Reopen the saved revision, preserve human edits, skip completed operations, and stop for human review if a result is uncertain. '
      + (this.incomplete || this.effects.some(e => e.outcome === 'unknown') ? 'Prior outcome unknown. Use read-only checks.' : 'Past results are not permission to repeat actions.');
  }

  file(path: string) {
    const target = digest(path);
    for (const e of this.effects) {
      if (e.target === target && e.outcome === 'written') return e;
      const doc = e.documents?.find(d => d.target === target && d.status === 'saved');
      if (doc) return { ...e, target, revision: doc.revision };
    }
  }

  guard(name: string, effect: string, path?: string, revision?: string, approvedDocuments?: string[]) {
    if (!this.active || harmlessSideEffect(effect)) return;
    const prior = this.effects.filter(e => sameOperation(e.name, name) && e.outcome !== 'not_started');
    if (this.incomplete || prior.some(e => e.outcome === 'unknown')) {
      return 'Not run: prior outcome unknown. Verify it read-only and ask the user before repeating an operation.';
    }
    if (name === saveDocuments && approvedDocuments?.length) {
      // The preview ticket and exclusive create remain mandatory in the tool.
      // Never silently alter an approved batch or replay a committed destination.
      const targets = new Set(approvedDocuments.map(digest));
      if (targets.size !== approvedDocuments.length || prior.some(e => !e.documents ||
          e.documents.some(d => targets.has(d.target) && (d.status === 'saved' || d.status === 'incomplete')))) {
        return 'Not run: duplicate or previously written destination. Verify existing copies and submit only outstanding documents for approval.';
      }
      return;
    }
    if (path && fileMutation(name)) {
      const file = this.file(path);
      if (file) return file.revision === revision
        ? 'Not run: the prior file revision is still present. Reopen and share it instead of repeating the write.'
        : 'Not run: the saved revision changed or could not be checked. Preserve user edits and ask before modifying it.';
      const target = digest(path);
      if (prior.every(e => e.target && e.target !== target)) return;
    }
    if (prior.length) return 'Not run: a previous call was recorded. Check its actual effect read-only. Do not submit it again.';
  }
}
