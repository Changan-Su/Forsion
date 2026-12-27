import { channel } from 'node:diagnostics_channel';
import { inflightFromResult } from '../contracts/inflightTool.js';
import { harmlessSideEffect } from './runProgress.js';
import { sanitizeComputerUseOutcome } from '../tools/computerUseOutcome.js';
import type { ToolResult } from '../tools/toolTypes.js';
import { claimsAction, userRequestedAction } from './actionDeliveryCheck.js';
import { finishCandidates, waitingForUser, type FinishCandidates } from './finishNudge.js';
import { digest, type Capture } from './deliveryArtifacts.js';
import { messageEvidence } from './compactionSources.js';
import { CAPTURE_TTL_MS, type Delivery, type DeliveryArtifact, type DeliveryKind, type DeliveryStop } from '../contracts/delivery.js';

// Apply withdrawals only to the named requirement. A question, a draft request
// or a refusal to cancel is not a withdrawal.
function cancelsCapture(clause: string): boolean {
  if (/[?？]|如何|怎么|不要取消|别取消|(?:do not|don't) (?:cancel|skip)/i.test(clause)) return false;
  return /(?:取消|去掉|不要|不用|无需|不需要|别再|别)(?:再|给我|提供|附上|客户端|的|那张|这张|拍|发|\s)*(?:截[图屏]|实拍)|(?:截[图屏]|实拍)(?:这项|部分|要求|就|先|\s)*(?:取消|去掉|不要|不用|不需要|算了)|\b(?:no(?: more| need (?:for|to take))?|skip|cancel|omit|drop|don't (?:take|send|include)|do not (?:take|send|include)) (?:a |the |any )?screen ?shots?\b/i.test(clause);
}

function deliveryChanges(text: string) {
  const kinds: DeliveryKind[] = [];
  let cancelCapture = false;
  for (const clause of text.replace(/[’‘]/g, "'").split(/[。！!;；，,\n]|(?<=[?？])/)) {
    if (cancelsCapture(clause)) {
      cancelCapture = true;
      continue;
    }
    if (/不要|不用|无需|不需要|别给|do not|don't|no need|how (?:do|can)|怎么|如何/i.test(clause)) continue;
    if (/(?:请|给我|需要|我要|发来|提供|交付|附上|务必|必须|帮我).{0,36}(?:截[图屏]|实拍)|^(?:请)?(?:截[图屏]|实拍)$|(?:截[图屏]|实拍).{0,10}(?:发给我|给我|交付)|\b(?:send|show|take|provide|capture|need|want|attach)\b.{0,45}\bscreen ?shots?\b/i.test(clause.trim())) {
      cancelCapture = false;
      kinds.push('client_capture');
    }
    if (/(?:给我|发我|交付|生成|导出|写一|写个|做一|保存为).{0,24}(?:文件|报告|文档|幻灯片|初稿|pdf|docx|pptx)|\b(?:send|deliver|export|create|write|produce|save)\b.{0,32}\b(?:file|document|pdf|docx|pptx|report|draft)\b/i.test(clause)) kinds.push('file');
  }
  return { kinds: [...new Set(kinds)].filter(k => !cancelCapture || k !== 'client_capture'), cancelCapture };
}

export function requestedDelivery(text: string): DeliveryKind[] {
  return deliveryChanges(text).kinds;
}

export class DeliveryTracker {
  readonly review = new DeliveryReview();
  private kinds = new Set<DeliveryKind>();
  private fileRefs = new Map<string, string>();
  private written = new Map<string, { callId: string; sha256: string; runId?: string }>();
  private captures: NonNullable<Delivery['captures']> = [];
  private frames = new Map<string, number>();
  private previous?: Delivery['prior'];
  constructor(private runId?: string, private scopeId?: string) {}
  get active() { return this.kinds.size > 0; }
  get notice() {
    if (!this.requiresCapture) return;
    return 'Real client screenshot requested. Show input and result together in the intended window. A browser screenshot, Desk preview, image tool output, file name or template cannot independently verify the client or business result. Never prefill success. Ask before substituting a render. If blocked, share only outputs actually reopened, state exactly what remains unverified, and ask the user to bring the target window forward or supply the missing screenshot. This adds no permissions.';
  }
  restore(kinds: DeliveryKind[], prior: Delivery['prior']) {
    for (const kind of kinds) this.kinds.add(kind);
    this.previous = prior;
  }
  capture(callId: string, frame: Capture) {
    if (!this.runId || !callId || !this.requiresCapture || this.captures.length >= 40) return;
    if (frame.path) this.frames.set(frame.path, this.captures.length);
    this.captures.push({ callId, runId: this.runId, source: frame.source, observedAt: Date.now(),
      targetId: digest(JSON.stringify([this.runId, frame.target])), sha256: frame.digest });
  }
  private evidence: Delivery['evidence'] = [];
  get requiresCapture() { return this.kinds.has('client_capture'); }
  request(text: string, newTopic = false) {
    if (newTopic) { this.kinds.clear(); this.evidence = []; this.previous = undefined; }
    const { kinds, cancelCapture } = deliveryChanges(text);
    if (cancelCapture) this.kinds.delete('client_capture');
    if (newTopic || cancelCapture || kinds.includes('client_capture')) {
      this.captures = [];
      this.frames.clear();
      // Do not reuse a previous target's browser binding after a change of requirements.
      this.evidence = this.evidence.map(e => e.artifact?.source === 'browser_capture'
        ? { ...e, artifact: { runId: e.artifact.runId, callId: e.artifact.callId, sha256: e.artifact.sha256, source: 'unknown' } } : e);
    }
    this.review.request(text, kinds, newTopic, cancelCapture);
    if (newTopic || (kinds.includes('file') && deliveryIntent(text) !== 'draft')) {
      this.fileRefs.clear();
      this.written.clear();
    }
    for (const kind of kinds) this.kinds.add(kind);
  }
  // Only successful writes to the active file request can link a later card.
  // No basename fallback: a source file or an old revision may share the name.
  fileWritten(path: string, version?: { callId: string; sha256: string; runId?: string }) {
    for (const [id, file] of this.fileRefs) if (file === path) this.fileRefs.delete(id);
    this.frames.delete(path);
    this.written.delete(path);
    if (path && version && this.kinds.has('file')) this.written.set(path, version);
  }
  display(messageId: string, index: number, imageTool = false, path?: string, proof?: { callId: string; sha256: string }) {
    if (!this.kinds.size || !messageId || !Number.isSafeInteger(index) || index < 0 ||
        this.evidence.some(e => e.messageId === messageId && e.index === index)) return;
    const observedAt = Date.now();
    const id = String(this.evidence.length);
    const write = path ? this.written.get(path) : undefined;
    let artifact: DeliveryArtifact | undefined;
    if (this.runId && proof?.callId && /^[a-f0-9]{64}$/.test(proof.sha256)) {
      const capture = path && this.captures[this.frames.get(path) ?? -1];
      artifact = { runId: this.runId, ...proof, source: imageTool ? 'image_tool' : 'unknown' };
      if (!imageTool && capture && capture.sha256 === proof.sha256 && capture.source === 'browser_capture'
          && observedAt >= capture.observedAt && observedAt - capture.observedAt < CAPTURE_TTL_MS) {
        artifact = { ...artifact, source: capture.source, producerCallId: capture.callId, targetId: capture.targetId };
      } else if (!imageTool && write && write.sha256 === proof.sha256) {
        artifact = { ...artifact, source: 'written_file', producerCallId: write.callId, producerRunId: write.runId || this.runId };
      }
    }
    if (!imageTool && path && write && proof && write.sha256 !== proof.sha256) this.fileWritten(path);
    if (!imageTool && path && this.written.has(path) && artifact?.source === 'written_file') {
      this.fileRefs.set(id, path);
      this.review.display();
    }
    this.evidence.push({ id, messageId, check: 'display', index, observedAt, ...(artifact && { artifact }) });
  }
  finish(finalMessageId: string, stopReason: DeliveryStop, source: string, turns: number): Delivery | undefined {
    if (!this.kinds.size) return;
    const shown = this.fileRefs.size > 0;
    return {
      v: 1, finalMessageId, stopReason, ...(this.scopeId && { scopeId: this.scopeId }), evidence: [...this.evidence], remainingIds: [...this.kinds],
      ...(this.captures.length && { captures: [...this.captures] }),
      ...(this.previous?.length && { prior: this.previous }),
      ...(stopReason === 'iteration_limit' && Number.isFinite(turns) ? { limit: { source, turns } } : {}),
      items: [...this.kinds].map(id => id === 'client_capture'
        ? { id, state: 'handoff', missingCode: 'capture_unverified', nextAction: 'capture_and_read_back', evidenceIds: [] }
        : { id, state: shown ? 'pending' : 'handoff', missingCode: shown ? 'contents_unverified' : 'file_missing',
          nextAction: shown ? 'check_contents' : 'share_file', evidenceIds: [...this.fileRefs.keys()] }),
    };
  }
}

export function deliveryIntent(text: string) {
  if (text.startsWith('<turn_resume>') && messageEvidence({ role: 'user', content: text }).producer === 'recovery') return 'resume';
  if (/先别(?:改|做|动|发|执行)|暂停|停一下|以后再说|只给(?:我)?方案|\b(?:pause|hold off|stop working|plan only|just (?:the )?plan)\b/i.test(text)) return 'pause';
  if (/(?:先|只)(?:要|给我|发我|看).{0,6}(?:现稿|草稿|初稿|版本)|赶紧交稿|现在就交|wrap (it )?up|send (me )?(the )?(current )?draft now|\b(?:only|just) (?:the )?(?:current )?draft\b/i.test(text)) return 'draft';
  if (/^\s*(继续|接着做|续写|continue|resume)[。.!！\s]*$/i.test(text)) return 'resume';
  if (/^\s*(?:到哪了|进度如何|怎么样了|还要多久|快点|progress|status(?: update)?|how far along)[?？。.!！\s]*$/i.test(text)) return 'progress';
}

type Effect = 'denied' | 'not_sent' | 'unknown' | 'partial' | 'sent_unverified' | 'confirmed' | 'written' | 'management';
type ReviewSource = 'request' | 'retry' | 'recovery';
type ReviewItem = { originatingTurn: number; revision: number; kind: DeliveryKind | 'action'; targetRef: number };
const reviews = channel('tangu.delivery.review');

// Run-local observation only. Never inspect tool text, write a new history record,
// alter approval state or feed a decision to the model. All references are local.
export class DeliveryReview {
  private turn = 0;
  private sequence = 0;
  private items = new Map<ReviewItem['kind'], ReviewItem>();
  private constraint?: 'pause' | 'draft' | 'resume';
  private effects = new Map<Effect, number>();
  private displayed?: number;
  private nudged = false;
  private revision = 0;
  private previous?: 'not_started' | 'read_only' | 'verify' | 'unknown';

  get resuming() { return this.constraint === 'resume'; }

  // Only inspect structured flags on the adjacent segment. Past receipts cannot
  // satisfy a new target. A missing result or a legacy origin requires readback.
  recover(rows: ReadonlyArray<{ id: string; role: string; tool_results?: unknown }>, userMessageId: string) {
    this.previous = 'unknown';
    const row = rows[rows.findIndex(r => r.id === userMessageId && r.role === 'user') - 1];
    if (!row || !['assistant', 'model'].includes(row.role)) return;
    let data = row.tool_results;
    try { if (typeof data === 'string') data = JSON.parse(data); } catch { return; }
    if (!Array.isArray(data) || !data.length) return;
    const states = data.map(r => {
      const inflight = inflightFromResult(r);
      if (inflight?.state === 'pending' || r?.parked === true || r?.metadata?.notStarted) return 'not_started';
      if (inflight) return harmlessSideEffect(inflight.sideEffect ?? '') ? 'read_only' : 'unknown';
      return r?.isError === false && !r?.metadata?.shellTimedOut && !r?.metadata?.shellRunning ? 'verify' : 'unknown';
    });
    this.previous = states.includes('unknown') ? 'unknown' : states.includes('verify') ? 'verify'
      : states.includes('not_started') ? 'not_started' : 'read_only';
  }

  request(text: string, kinds: DeliveryKind[], newTopic: boolean, cancelCapture = false) {
    const turn = ++this.turn;
    const intent = deliveryIntent(text);
    if (!newTopic && intent === 'progress') return;
    if (newTopic) {
      this.items.clear();
      this.effects.clear();
      this.previous = undefined;
      this.displayed = undefined;
      this.constraint = undefined;
      this.nudged = false;
    }
    if (cancelCapture && this.items.delete('client_capture')) {
      this.revision++;
      this.nudged = false;
    }
    if (intent && intent !== 'progress') {
      if (intent !== this.constraint) this.revision++;
      this.constraint = intent;
      if (intent !== 'resume') return;
    }
    const targets: ReviewItem['kind'][] = kinds.length ? kinds : !cancelCapture && userRequestedAction(text) ? ['action'] : [];
    if (targets.length || newTopic) {
      this.revision++;
      this.nudged = false;
      for (const kind of targets) {
        if (kind === 'file') this.displayed = undefined;
        this.items.set(kind, { kind, originatingTurn: turn, revision: this.revision, targetRef: ++this.sequence });
      }
    }
  }

  display() { if (this.items.has('file')) this.displayed = ++this.sequence; }
  record(effect: Effect) { this.effects.set(effect, ++this.sequence); }

  // Called at the actual execution boundary, including approvals resolved later.
  // act_ui identity must come from the dispatch, never a subsequent registry lookup.
  result(result: Pick<ToolResult, 'name' | 'isError' | 'metadata' | 'resolvedToolOrigin'>, sideEffect: string) {
    const { name, metadata, resolvedToolOrigin: origin } = result;
    if (metadata?.credentialReadDenied || metadata?.computerUseRecoveryExhausted) return this.record('denied');
    if (metadata?.shellTimedOut || metadata?.shellRunning) return this.record('unknown');
    if (name === 'act_ui') {
      const receipt = origin?.source === 'plugin' && origin.pluginId === 'computer-use'
        ? sanitizeComputerUseOutcome(metadata?.computerUse) : undefined;
      if (!receipt || (result.isError !== false && receipt.outcome === 'confirmed')) return this.record('unknown');
      return this.record(receipt.outcome === 'not_sent' && receipt.reason === 'policy' ? 'denied' : receipt.outcome);
    }
    if (harmlessSideEffect(sideEffect) || name === 'todo_write') return;
    if (result.isError !== false) return this.record('unknown');
    if (name === 'write_file' || name === 'edit_file') this.record('written');
    // Management tools include list, proposal and disabled rules. No execution
    // or delivery receipt can be inferred from the tool returning without error.
    else if (name === 'manage_schedule' || name === 'manage_automation') this.record('management');
    else this.record('sent_unverified');
  }

  assess(input: {
    checks: FinishCandidates; reply: string; source?: ReviewSource; pending?: boolean;
    exhausted?: boolean; auditUnknown?: boolean;
  }) {
    const candidates = finishCandidates(input.checks);
    const source = input.source ?? 'request';
    const effects = [...this.effects.keys()];
    const claimed = claimsAction(input.reply);
    const items = [...this.items.values()].map(item => ({
      ...item,
      remaining: item.kind === 'client_capture' ? 'capture_unverified'
        : item.kind === 'file' ? this.displayed ? 'contents_unverified' : 'file_missing' : 'action_unverified',
      evidenceRefs: item.kind === 'file' && this.displayed ? [this.displayed] : [],
    }));
    const gap = items.find(item => item.kind !== 'action' || claimed)?.remaining;
    const waitReason = this.constraint === 'pause' || this.constraint === 'draft' ? this.constraint
      : input.pending ? 'approval' : this.effects.has('denied') ? 'denied'
      : waitingForUser(input.reply) ? 'waiting' : input.exhausted ? 'limit' : undefined;
    const uncertain = effects.some(e => e === 'unknown' || e === 'partial' || e === 'sent_unverified');
    const decision = waitReason ? 'blocked'
      : uncertain || source === 'recovery' || this.constraint === 'resume' ? 'check_prior_effects'
      : this.nudged && (gap || candidates.length) ? 'duplicate'
      : effects.length || this.displayed ? 'check_evidence'
      : gap === 'action_unverified' || gap === 'file_missing' || gap === 'capture_unverified' ? 'no_evidence'
      : input.auditUnknown ? 'unknown' : candidates.length ? 'candidate' : 'none';
    // A single hypothetical correction across overlapping checks. Missing evidence
    // warrants a check of the claim only, never permission to retry an action.
    const wouldNudge = decision === 'candidate' || (decision === 'no_evidence' && claimed);
    if (wouldNudge) this.nudged = true;
    return {
      decision, wouldNudge, candidates, source, revision: this.revision, gap, waitReason, effects,
      auditUnknown: !!input.auditUnknown, items, previous: this.previous, constraint: this.constraint,
      evidenceRefs: [...this.effects.values(), ...(this.displayed ? [this.displayed] : [])],
    };
  }

  observe(runId: string, iteration: number, input: Parameters<DeliveryReview['assess']>[0]) {
    const review = this.assess(input);
    if (reviews.hasSubscribers) reviews.publish({ runId, iteration, ...review });
  }
}
