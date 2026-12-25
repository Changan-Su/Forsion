import { BACKGROUND_UPDATE_HEADERS } from '../contracts/approvalQueue.js';
import { autoResumeMarker, interruptedNoticeMarker, INTERRUPT_REASONS, LENGTH_RESUME_CHECK, turnResumeMarker } from '../contracts/turnResume.js';
import type { ChatMessage } from '../core/types.js';

/** The row, producer and replay evidence are independent of the provider role.
 * Tags are local to this projection. Never spread them into provider messages. */
export interface MessageSource { id: string; ts: number }
export type MessageProducer = 'user' | 'assistant' | 'tool' | 'tool-images' | 'untrusted-images'
  | 'runtime' | 'summary' | 'recovery' | 'approval' | 'inquiry' | 'background';
export type ReplayOutcome = 'pending' | 'interrupted-read' | 'unknown' | 'expired' | 'recorded';
export interface MessageEvidence {
  producer: MessageProducer;
  sourceMessageId?: string;
  toolCallId?: string;
  outcome?: ReplayOutcome;
}
const sources = new WeakMap<object, MessageSource>();
const evidence = new WeakMap<object, MessageEvidence>();

export function tagMessageEvidence<T extends object>(m: T, value: MessageEvidence): T {
  evidence.set(m, { ...value });
  return m;
}

export function tagMessageSource<T extends object>(m: T, src: MessageSource, producer?: MessageProducer): T {
  if (m && src?.id) {
    sources.set(m, { id: src.id, ts: Number(src.ts) || 0 });
    if (producer) tagMessageEvidence(m, { ...evidence.get(m), producer, sourceMessageId: src.id });
  }
  return m;
}

export function messageSource(m: unknown): MessageSource | undefined {
  return m && typeof m === 'object' ? sources.get(m) : undefined;
}

// Older rows share the provider's user role. Only recognize complete engine
// notices, never a leading tag or the first part of a multipart user message.
const recoveryNotices = new Set([
  ...INTERRUPT_REASONS.flatMap(reason => [autoResumeMarker(reason), interruptedNoticeMarker(reason), turnResumeMarker(reason)]),
  turnResumeMarker(), turnResumeMarker('length'), turnResumeMarker('stopped'), LENGTH_RESUME_CHECK,
  '[The previous turn was interrupted by the user]',
  '<turn_interrupted>\nThe user interrupted this turn on purpose. Any tool calls that were aborted may have partially executed; the task above is likely unfinished.\n</turn_interrupted>',
]);

function legacyProducer(content: ChatMessage['content'], persisted: boolean): MessageProducer {
  if (typeof content !== 'string') return 'user';
  if (recoveryNotices.has(content)) return 'recovery';
  if (!content.startsWith('<')) return 'user';
  const envelope = (tag: string, header: string) =>
    content.startsWith(`<${tag}>\n${header}`) && content.endsWith(`\n</${tag}>`);
  if (envelope('approval_update', 'The user has decided on tool calls that were waiting for approval:\n\n[')) return 'approval';
  if (envelope('inquiry_update', 'Questions you asked with ask_user now have an answer:\n\n[')) return 'inquiry';
  if (Object.values(BACKGROUND_UPDATE_HEADERS).some(header => envelope('background_update', `${header}\n\n[`))) return 'background';
  // These reminders are never standalone persisted user rows. Replayed runtime
  // snapshots carry explicit evidence, and live snapshots share their source id.
  if (!persisted) {
    if (envelope('stream_resume', 'Your previous message was cut off mid-stream by a transient network error.')) return 'recovery';
    if (envelope('runtime_context', 'Ambient state injected by the harness')
      || envelope('file_changes', 'Injected by the harness between your tool calls')
      || envelope('plan_submit_check', 'You are in plan mode and about to end your turn')
      || envelope('visual_delivery_check', 'You are about to finish a turn that was identified as strongly visual')
      || envelope('action_delivery_check', 'You are about to end this turn without having called any tool')
      || envelope('creation_card_check', 'You loaded the forsion-creations skill in this turn')
      || envelope('ui_document_check', 'Your last message printed an Intelligent UI document')) return 'runtime';
  }
  return 'user';
}

export function messageEvidence(m: ChatMessage): MessageEvidence {
  const tagged = evidence.get(m);
  if (tagged) return tagged;
  const row = messageSource(m);
  const ref = row ? { sourceMessageId: row.id } : {};
  if (m.role === 'tool') return { ...ref, producer: 'tool', toolCallId: m.tool_call_id };
  if (m.role === 'assistant') return { ...ref, producer: 'assistant' };
  if (m.role === 'system') return { ...ref, producer: 'runtime' };
  return { ...ref, producer: legacyProducer(m.content, !!row) };
}
