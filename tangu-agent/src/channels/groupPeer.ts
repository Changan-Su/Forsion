import type { ChannelKind } from './types.js';

/** Telegram also uses negative chat IDs for supergroups and broadcast channels. */
export function isGroupPeer(kind: ChannelKind, peerId: string): boolean {
  if (kind === 'wechat') return false;
  return peerId.startsWith(kind === 'telegram' ? '-' : 'group:');
}
