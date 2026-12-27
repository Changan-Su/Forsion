import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deps } from '../seams/runtime.js';
import type { MuseConfig } from './specialAgentsConfig.js';

type Choice = { heartbeat_mode?: 'cloud'; cache_mode?: 'cloud' | 'off' };
type Change = { field: 'heartbeatMode' | 'cacheMode'; from: string | number; to: 'cloud' | 'off' };
export class ProposalChanged extends Error {}

/** Build only the two cloud preferences. Never copy arbitrary tool arguments into a card or config patch. */
export function cloudProposal(cur: MuseConfig, source: string, input: Choice) {
  if (!source || !input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => k !== 'heartbeat_mode' && k !== 'cache_mode') ||
      (input.heartbeat_mode !== undefined && input.heartbeat_mode !== 'cloud') ||
      (input.cache_mode !== undefined && input.cache_mode !== 'cloud' && input.cache_mode !== 'off')) {
    return { error: 'Only heartbeat_mode=cloud and cache_mode=cloud or off are supported.' } as const;
  }
  const owner = deps().brain.amadeus?.accountNamespace?.();
  if (owner === undefined) return { error: 'The active account could not be read. Try again later.' } as const;
  const heartbeat = cur.heartbeatMode ?? (cur.heartbeatMinutes ? 'fixed' : 'off');
  const cache = cur.cacheMode ?? (cur.cacheKeepalive ? 'manual' : 'off');
  const follow = input.heartbeat_mode === 'cloud';
  if (heartbeat === 'cloud' && (!owner || owner !== cur.heartbeatOwner))
    return { error: 'Confirm the account in the Muse profile first.' } as const;
  if (follow || input.cache_mode === 'cloud') {
    if (!owner || !/^[a-f0-9]{64}$/.test(owner)) return { error: 'Sign in on this computer before requesting cloud settings.' } as const;
    if (!follow && heartbeat !== 'cloud') return { error: 'Cloud cache requires a cloud heartbeat. Ask whether the user wants both.' } as const;
    if (follow && heartbeat !== 'cloud' && cache !== 'off' && !input.cache_mode)
      return { error: 'Ask whether cache refresh should follow the cloud or be turned off, then include that choice.' } as const;
  }
  const changes: Change[] = [];
  const patch: Choice = {};
  if (follow && heartbeat !== 'cloud') {
    changes.push({ field: 'heartbeatMode', from: heartbeat === 'fixed' ? cur.heartbeatMinutes : heartbeat, to: 'cloud' });
    patch.heartbeat_mode = 'cloud';
  }
  if (input.cache_mode && (cache !== input.cache_mode || (input.cache_mode === 'cloud' && patch.heartbeat_mode))) {
    changes.push({ field: 'cacheMode', from: cache === 'manual' ? cur.cacheKeepaliveMinutes :
      cache === 'cloud' && heartbeat !== 'cloud' ? 'paused' : cache, to: input.cache_mode });
    patch.cache_mode = input.cache_mode;
  }
  if (!changes.length) return { error: 'Nothing to change. These are already the current preferences.' } as const;
  // Snapshot only the state relevant to consent. Keep account identifiers out of the card.
  const stamp = createHash('sha256').update(JSON.stringify([
    owner, cur.heartbeatOwner, cur.enabled, cur.modelId, heartbeat, cur.heartbeatMinutes, cache, cur.cacheKeepaliveMinutes,
    source, changes,
  ])).digest('hex');
  return { payload: { cloudProposal: { source, stamp, ...patch }, changes } };
}

/** Called inside updateMuseConfig's write lock after the card's pending-state check. */
export function confirmedCloudPatch(cur: MuseConfig, payload: Record<string, any>): Partial<MuseConfig> {
  const { source, stamp, ...choice } = payload.cloudProposal ?? {};
  if (typeof source !== 'string' || !stamp) throw new ProposalChanged();
  const fresh = cloudProposal(cur, source, choice);
  if (!fresh.payload || !isDeepStrictEqual(payload, fresh.payload)) throw new ProposalChanged();
  return {
    ...(choice.heartbeat_mode && { heartbeatMode: 'cloud' as const }),
    ...(choice.cache_mode && { cacheMode: choice.cache_mode }),
  };
}
