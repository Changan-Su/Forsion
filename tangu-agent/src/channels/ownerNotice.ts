import { isGroupPeer } from './groupPeer.js';
import { listPrompts, type PendingPrompt } from '../services/pendingPromptIndex.js';

export interface NoticeSettings { enabled: boolean; channel: string }
export interface NoticeRequest { count: number; deviceName: string; locale: 'zh' | 'en'; hasPhone: boolean }
export interface NoticeTarget {
  kind: string;
  enabled: boolean;
  multiPeer: boolean;
  peer: string | null;
  busy: boolean;
  lastInbound: number | null;
  hours?: number;
}

/** Prompts from sessions started on this computer, oldest first. The reminder counts these. A paired owner can view them from chat; computerPrompts.ts decides what the chat may answer. */
export function waitingOnComputer(): PendingPrompt[] {
  return listPrompts().filter(p => !p.remote && !p.channel && p.sessionId.trim());
}

export function noticeSettings(value: unknown = {}): NoticeSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { enabled = true, channel = 'auto' } = value as Partial<NoticeSettings>;
  if (typeof enabled !== 'boolean' || typeof channel !== 'string' || !/^[a-z][a-z0-9-]{1,15}$/.test(channel)) return null;
  return { enabled, channel };
}

export function selectNoticeTargets<T extends NoticeTarget>(targets: T[], channel: string, now: number) {
  const bound = targets.filter(t => (channel === 'auto' || t.kind === channel) && t.enabled && !t.multiPeer
    && t.peer && !isGroupPeer(t.kind, t.peer));
  const open = bound.filter(t => t.hours === undefined || (Number.isFinite(t.hours) && t.hours > 0
    && t.lastInbound !== null && now >= t.lastInbound && now - t.lastInbound < t.hours * 3_600_000));
  const ready = open.filter(t => !t.busy).sort((a, b) =>
    Number(a.kind === 'qq') - Number(b.kind === 'qq') || (b.lastInbound ?? -1) - (a.lastInbound ?? -1));
  const reason = ready.length ? null : channel !== 'auto' ? 'selected' : !bound.length ? 'unbound' : !open.length ? 'expired' : 'busy';
  return { ready, reason };
}

function device({ deviceName, locale }: NoticeRequest): string {
  const name = Array.from(deviceName.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()).slice(0, 60).join('').trim();
  return name || (locale === 'zh' ? '这台电脑' : 'this computer');
}

export function noticeText(input: NoticeRequest, first: boolean, paired = false): string {
  const { count, locale } = input;
  const name = device(input);
  if (locale === 'zh') return `「${name}」上有 ${count} 件事在等你处理。` + (paired ? '回「看看」可以在这里处理。' : '') + (first ? '\n不想收到，在 设置 → 通道 里关。' : '');
  return `${count} ${count === 1 ? 'task' : 'tasks'} on “${name}” ${count === 1 ? 'needs' : 'need'} your attention.`
    + (paired ? ' Reply “show” to handle it here.' : '') + (first ? '\nTo stop these, go to Settings → Channels.' : '');
}

export function noticeReply(input: NoticeRequest): string {
  const name = device(input);
  return input.locale === 'zh'
    ? `这里批不了：要批的内容没有发到聊天里。请回到「${name}」${input.hasPhone ? '，或打开手机上的 Forsion ' : ''}处理。`
    : `You can’t approve this here because the details weren’t sent to this chat. Go back to “${name}”`
      + (input.hasPhone ? ', or open Forsion on your phone.' : ' to handle it.');
}
