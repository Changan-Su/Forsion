/**
 * Inbox messages an agent also sends to the owner's phone (the `channel` argument of inbox_send).
 * The tool reaches the hub through this file: importing hub.ts from a tool closes a module cycle (see forward.ts).
 */
import { oneLine } from './cardText.js';
import type { ChannelKind } from './types.js';

/** `unconfirmed`: the channel gave no clear answer, so the message may or may not have arrived. */
export type DeliveryStatus = 'sent' | 'failed' | 'unconfirmed';

export interface AgentMessage {
  /** The saved inbox row. Its `delivery` column is the receipt and also what the hourly limit counts. */
  inboxId: string;
  userId: string;
  title: string;
  body: string;
  senderId: string;
  /** Session the agent works in. */
  sessionId: string;
  /** The agent's pick. Another allowed channel is used when it cannot deliver. */
  channel?: string;
  /** The user asked for a message on a channel, so it goes out even while they are at the computer. */
  userAsked: boolean;
  /** Inbox forwarding also handles this message. */
  forwarded: boolean;
}

export interface AgentMessageOutcome {
  result: DeliveryStatus | 'forwarded' | 'computer' | 'limit' | 'unreachable' | 'off';
  channel?: string;
}

export interface AgentMessageHub {
  /** Channels an agent may use now, empty when the setting is off. */
  agentMessageKinds(): Array<{ kind: ChannelKind; name: { zh: string; en: string } }>;
  deliverAgentMessage(message: AgentMessage): Promise<AgentMessageOutcome>;
}

let hub: AgentMessageHub | null = null;
export function setAgentMessageHub(h: AgentMessageHub): void { hub = h; }
export function agentMessageHub(): AgentMessageHub | null { return hub; }

const MAX_TEXT = 3500;
const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : s);

/** Title, body, then who wrote it and in which session. Only the body is shortened. Task cards and buttons do nothing in a chat, so they are left out. */
export function agentMessageText(title: string, body: string, agent: string, session: string): string {
  const from = [oneLine(agent), oneLine(session)].filter(Boolean).map(s => clip(s, 80)).join(' · ');
  const text = body.replace(/^[^\S\n]*```forsion-(?:task|button)\b[\s\S]*?^[^\S\n]*```[^\S\n]*$/gim, '').replace(/\n{3,}/g, '\n\n').trim();
  const head = clip(oneLine(title), 200);
  return [head, clip(text, MAX_TEXT - head.length - from.length - 4), from].filter(Boolean).join('\n\n');
}
