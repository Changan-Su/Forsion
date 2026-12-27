/**
 * Handling tasks that wait on the computer from the paired owner's direct chat.
 *
 * "show" sends one waiting item. The next "approve", "reject" or answer goes to that item only: the view holds its id, and the
 * registry drops the id as soon as the item changes or someone else handles it. The chat can approve or answer only what it received
 * in full: an item too long to send shows its beginning, and one from a session run by a plugin shows no content at all.
 * Views are kept apart from the channel's own cards because they expire differently: letting a view go never rejects what still
 * waits on the computer.
 */
import { approvalLocalOnly, deferredPreview, resolveApproval } from '../services/approvals.js';
import { resolveInquiry } from '../services/inquiries.js';
import { promptContent, type PendingPrompt, type PromptContent } from '../services/pendingPromptIndex.js';
import { taintRunRemote } from '../services/remoteOrigin.js';
import { remoteModeDenied } from '../services/remotePromptPolicy.js';
import { getRun } from '../services/runStore.js';
import { APPROVAL_CARD_MAX_PARTS, CHANNEL_APPROVAL_TIMEOUT_MS, inquiryAnswerFor, previewHead, splitPreview } from './cardText.js';
import { channelMsg, type ChannelLocale } from './messages.js';
import { waitingOnComputer } from './ownerNotice.js';

const SHOW = /^(看看|查看|看|show|view)$/;
// Narrower than the words the channel's own cards accept: a casual "ok" must not run a command on the computer.
const APPROVE = /^(批准|同意|approve|yes)$/;
const REJECT = /^(拒绝|不批|reject|no)$/;
const ALL = /^((全部|都|全)(批准|同意|拒绝|不批)|(approve|reject) all)$/;
const LATER = /^(取消|cancel)$/;
const ANSWER_MAX = 4000; // the same limit as answering from another device
const NOTHING_LEFT_MS = 24 * 60 * 60_000;

const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'move_path', 'copy_path', 'delete_path']);
const RUN_TOOLS = new Set(['run_bash', 'run_background']);

interface View {
  bindingId: string;
  id: string;
  runId: string;
  kind: PromptContent['kind'];
  shownAt: number;
  /** none: only the computer can answer. reject: the chat may only reject. */
  allow: 'all' | 'reject' | 'none';
  /** Why approval is not allowed. */
  refusal: string;
  answers: string[];
}

export interface ComputerPromptInput {
  bindingId: string;
  paired: boolean;
  text: string;
  hasFiles: boolean;
  /** A slash command. */
  command: boolean;
  /** A word that stops the chat's own task, such as "stop" or "取消". */
  stop: boolean;
  /** Any word the channel's own cards take as a verdict, including casual ones. */
  casualVerdict: boolean;
  /** The channel's own card that is waiting in this chat. */
  ownCard: () => boolean;
  /** The channel stopped, the account disconnected or the owner changed since this message arrived. */
  gone: () => boolean;
  locale: ChannelLocale;
  send: (text: string) => Promise<boolean>;
}

export class ComputerPrompts {
  private view?: View;
  /** A view just ended. A verdict that arrives now was meant for it, not for the agent. */
  private ended?: { bindingId: string; until: number };
  private notice?: { bindingId: string; refusal: string; pending: () => boolean };
  private noticedAt?: { bindingId: string; at: number };

  constructor(private readonly locked: () => boolean, private readonly lockedReply: string) {}

  /** The owner was just told that tasks are waiting. `refusal` answers a chat that has not been paired. */
  noticed(bindingId: string, refusal: string, pending: () => boolean): void {
    this.notice = { bindingId, refusal, pending };
    this.noticedAt = { bindingId, at: Date.now() };
  }

  /** The channel shows a card of its own, so the next verdict belongs to that card. */
  dropView(): void {
    this.view = undefined;
    this.ended = undefined;
  }

  clear(): void {
    this.dropView();
    this.notice = undefined;
    this.noticedAt = undefined;
  }

  /** null = not about the computer, handle the message as usual. That answer never waits for anything. */
  handle(m: ComputerPromptInput): null | string | Promise<string> {
    for (const k of ['view', 'ended', 'notice', 'noticedAt'] as const) if (this[k]?.bindingId !== m.bindingId) this[k] = undefined;
    const word = m.command || m.hasFiles ? '' : m.text.trim().replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '').toLowerCase();
    const show = SHOW.test(word);
    const verdict = APPROVE.test(word) || REJECT.test(word);

    if (m.ownCard()) {
      if (!show || !waitingOnComputer().length) return null;
      return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskOwnCardFirst');
    }

    if (!m.paired) {
      this.view = undefined;
      if (m.casualVerdict && !m.hasFiles && this.notice?.pending()) return this.locked() ? this.lockedReply : this.notice.refusal;
      if (show && waitingOnComputer().length) return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskNeedsPairing');
      this.notice = undefined;
      return null;
    }

    if (show) return this.show(m);

    const view = this.view;
    if (view) {
      const expired = Date.now() - view.shownAt >= CHANNEL_APPROVAL_TIMEOUT_MS;
      const later = LATER.test(word);
      const isAnswer = view.kind === 'approval' ? verdict
        : verdict || (expired ? view.answers.includes(inquiryAnswerFor(view.answers, m.text.trim())) : later || (!m.command && !m.stop));
      if (expired) this.end(m);
      if (ALL.test(word) && !expired && view.kind === 'approval') return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskOneAtATime');
      if (isAnswer) {
        if (this.locked()) return this.lockedReply;
        if (expired) return channelMsg(m.locale, 'deskExpired');
        // Also when only the computer can answer: otherwise this word would stop the chat's own task.
        if (later) {
          this.view = undefined;
          return channelMsg(m.locale, 'deskPostponed');
        }
        if (view.allow === 'none') {
          if (verdict) return channelMsg(m.locale, 'deskOnlyOnComputer');
        } else if (view.kind === 'approval') {
          return this.decide(m, view, APPROVE.test(word));
        } else {
          return m.text.trim() ? this.answer(m, view) : channelMsg(m.locale, 'inquiryNeedsText');
        }
      }
      // Anything else moves the chat on. The task on the computer keeps waiting.
      this.view = undefined;
    } else if (verdict && this.ended && this.ended.until > Date.now()) {
      this.ended = undefined;
      return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskStale');
    } else if ((verdict || ALL.test(word)) && this.notice?.pending()) {
      return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskLookFirst');
    }
    this.ended = undefined;
    this.notice = undefined;
    return null;
  }

  private end(m: ComputerPromptInput): void {
    this.view = undefined;
    this.ended = { bindingId: m.bindingId, until: Date.now() + CHANNEL_APPROVAL_TIMEOUT_MS };
  }

  private show(m: ComputerPromptInput): null | string | Promise<string> {
    const waiting = waitingOnComputer();
    if (!waiting.length) {
      this.dropView();
      const recent = this.noticedAt && Date.now() - this.noticedAt.at < NOTHING_LEFT_MS;
      this.notice = undefined;
      this.noticedAt = undefined;
      if (!recent) return null;
      return this.locked() ? this.lockedReply : channelMsg(m.locale, 'deskNothing');
    }
    if (this.locked()) return this.lockedReply;
    // Asking again moves on to the next item, so one that only the computer can handle does not block the rest.
    const at = this.view ? waiting.findIndex((p) => p.id === this.view!.id) : -1;
    return this.deliver(m, waiting, (at + 1) % waiting.length);
  }

  private async deliver(m: ComputerPromptInput, waiting: PendingPrompt[], i: number): Promise<string> {
    const L = m.locale;
    const p = waiting[i];
    this.dropView();
    const content = promptContent(p.id, p.runId);
    const denied = await this.denied(p.runId);
    if (m.gone()) return '';
    if (this.locked()) return this.lockedReply;
    if (m.ownCard()) return channelMsg(L, 'deskOwnCardFirst');
    const args = { i: i + 1, n: waiting.length, session: clip(oneLine(p.sessionTitle ?? '') || channelMsg(L, 'untitled'), 60) };
    const card = content ? render(L, content) : { title: 'deskOther' as const, action: '', body: '', footer: channelMsg(L, 'deskOnlyOnComputer'), allow: 'none' as const, refusal: '', answers: [] };
    // Sessions run by a plugin accept input from this computer only, and their content stays there too.
    const shown = denied ? { ...card, body: '', footer: channelMsg(L, 'deskOnlyOnComputer'), allow: 'none' as const } : card;
    const title = channelMsg(L, shown.title, { ...args, action: shown.action });
    const footer = shown.footer + (waiting.length > 1 ? '\n' + channelMsg(L, 'deskMore') : '');
    const chunks = shown.body ? splitPreview(shown.body) : [];
    const parts = chunks.length > 1
      ? chunks.map((c, k) => `(${k + 1}/${chunks.length}) ` + (k ? '\n' : title + '\n') + c + (k === chunks.length - 1 ? '\n\n' + footer : ''))
      : [[title, ...chunks].join('\n') + '\n\n' + footer];
    const delivered = (await Promise.all(parts.map((t) => m.send(t)))).every(Boolean);
    if (m.gone()) return '';
    if (!delivered) {
      this.end(m);
      return channelMsg(L, 'deskNotDelivered');
    }
    // A card of the channel's own may have come up while this was being sent. It owns the next verdict.
    if (!m.ownCard()) {
      this.view = {
        bindingId: m.bindingId, id: p.id, runId: p.runId, kind: content?.kind ?? 'approval', shownAt: Date.now(),
        allow: shown.allow, refusal: shown.refusal, answers: shown.answers,
      };
    }
    return '';
  }

  private async decide(m: ComputerPromptInput, view: View, approve: boolean): Promise<string> {
    if (approve && view.allow === 'reject') return view.refusal;
    const blocked = await this.recheck(m, view);
    if (blocked !== null) return blocked;
    // No await from here to resolveApproval.
    if (approve && approvalLocalOnly(view.id, view.runId)) return channelMsg(m.locale, 'deskApproveOnComputer');
    this.end(m);
    if (!resolveApproval(view.id, { action: approve ? 'approve' : 'reject' }, view.runId, { via: 'channel' })) return channelMsg(m.locale, 'deskStale');
    return channelMsg(m.locale, approve ? 'deskApproved' : 'deskRejected') + this.left(m, view);
  }

  private async answer(m: ComputerPromptInput, view: View): Promise<string> {
    const blocked = await this.recheck(m, view);
    if (blocked !== null) return blocked;
    this.end(m);
    const text = inquiryAnswerFor(view.answers, m.text.trim()).slice(0, ANSWER_MAX);
    if (!resolveInquiry(view.id, text, view.runId, { via: 'channel' })) return channelMsg(m.locale, 'deskStale');
    // The answer now steers the run, like one from another device. Must stay in the same synchronous step: the run continues right after.
    taintRunRemote(view.runId, { marked: false });
    return channelMsg(m.locale, 'deskAnswered') + this.left(m, view);
  }

  /** Everything that may have changed since the item was shown, except the item itself: the registry checks that. */
  private async recheck(m: ComputerPromptInput, view: View): Promise<string | null> {
    const denied = await this.denied(view.runId);
    if (m.gone()) return '';
    if (this.locked()) return this.lockedReply;
    if (this.view !== view) return channelMsg(m.locale, 'deskStale');
    return denied ? channelMsg(m.locale, 'deskOnlyOnComputer') : null;
  }

  /** Unknown counts as denied. */
  private async denied(runId: string): Promise<boolean> {
    try {
      const run = await getRun(runId);
      return !run || !!(await remoteModeDenied(run));
    } catch { return true; }
  }

  private left(m: ComputerPromptInput, view: View): string {
    const n = waitingOnComputer().filter((p) => p.id !== view.id).length;
    return n ? '\n' + channelMsg(m.locale, 'deskRemaining', { n }) : '';
  }
}

/** A title with line breaks or invisible characters could pass for part of the card. */
const oneLine = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
const clip = (s: string, max: number): string => { const c = [...s]; return c.length > max ? c.slice(0, max).join('') + '…' : s; };

interface Card {
  title: 'deskApproval' | 'deskQuestion' | 'deskPlan' | 'deskOther';
  action: string;
  body: string;
  footer: string;
  allow: View['allow'];
  refusal: string;
  answers: string[];
}

function render(L: ChannelLocale, c: PromptContent): Card {
  if (c.kind === 'approval') {
    const full = deferredPreview({ id: '', type: 'function', function: { name: c.tool, arguments: c.args } }, c.preview);
    const tooLong = splitPreview(full).length > APPROVAL_CARD_MAX_PARTS;
    const refusal = c.computerOnly ? channelMsg(L, 'deskApproveOnComputer') : tooLong ? channelMsg(L, 'deskTooLong') : '';
    return {
      title: 'deskApproval',
      action: channelMsg(L, RUN_TOOLS.has(c.tool) ? 'deskActionRun' : EDIT_TOOLS.has(c.tool) ? 'deskActionEdit' : 'deskActionOther'),
      body: tooLong ? previewHead(full) : full,
      footer: refusal || channelMsg(L, 'deskReplyVerdict'),
      allow: refusal ? 'reject' : 'all',
      refusal,
      answers: [],
    };
  }
  const plan = c.kind === 'plan';
  // The plan option that asks for changes is not listed: in chat, any other text is sent as the requested change.
  const answers = plan ? [c.options[0], c.options[1], c.options[3]] : c.options;
  const labels = plan ? [channelMsg(L, 'planApproveStart'), channelMsg(L, 'planApproveManual'), channelMsg(L, 'planReject')] : c.options;
  const text = plan ? c.plan.trim() : c.question.trim();
  const body = [text, ...(labels.length ? [''] : []), ...labels.map((l, i) => `${i + 1}. ${l}`)].join('\n');
  // A plan whose text is missing or does not fit cannot be judged from here.
  const unusable = !text || splitPreview(body).length > APPROVAL_CARD_MAX_PARTS;
  return {
    title: plan ? 'deskPlan' : 'deskQuestion',
    action: '',
    body: unusable ? previewHead(text) : body,
    footer: unusable ? channelMsg(L, 'deskAnswerOnComputer') : channelMsg(L, labels.length ? 'deskReplyOption' : 'deskReplyText'),
    allow: unusable ? 'none' : 'all',
    refusal: '',
    answers: unusable ? [] : answers,
  };
}
