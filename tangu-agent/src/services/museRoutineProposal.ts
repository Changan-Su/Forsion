import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deps } from '../seams/runtime.js';
import { ProposalChanged } from './museCloudProposal.js';
import type { MuseConfig } from './specialAgentsConfig.js';

type Routine = Pick<MuseConfig, 'heartbeatMinutes' | 'activeHours' | 'notify'>;
type Input = {
  heartbeat_minutes?: number;
  active_hours?: NonNullable<Routine['activeHours']>;
  all_day?: boolean;
  notify?: Routine['notify'];
};
const fields = new Set(['heartbeat_minutes', 'active_hours', 'all_day', 'notify']);
const hour = (v: number) => Number.isInteger(v) && v >= 0 && v <= 23;

/** Rebuild the preview and patch from the same whitelist at proposal and confirmation time. */
export function routineProposal(cur: MuseConfig, source: string, input: Input) {
  if (!source || !input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !fields.has(key))) {
    return { error: 'Only fixed heartbeat, active hours and notifications are supported.' } as const;
  }
  const { heartbeat_minutes: minutes, active_hours: hours, all_day: allDay, notify } = input;
  if ((minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)) ||
      (allDay !== undefined && typeof allDay !== 'boolean') ||
      (hours !== undefined && (!hours || typeof hours !== 'object' || Array.isArray(hours) || allDay ||
        Object.keys(hours).some(k => k !== 'start' && k !== 'end') ||
        !hour(hours.start) || !hour(hours.end) || hours.start === hours.end)) ||
      (notify !== undefined && notify !== 'immediate' && notify !== 'digest')) {
    return { error: 'Invalid routine. Use distinct whole hours or all_day, a positive interval and immediate or digest notifications.' } as const;
  }
  const owner = deps().brain.amadeus?.accountNamespace?.();
  // null is a known signed-out state. An unreadable account must never share its snapshot.
  if (owner !== null && (!owner || !/^[a-f0-9]{64}$/.test(owner)))
    return { error: 'The active account could not be read. Try again when account information is available.' } as const;
  if (cur.heartbeatMode === 'cloud') {
    if (!owner || owner !== cur.heartbeatOwner) return { error: 'Confirm the account in the Muse profile first.' } as const;
    if (minutes !== undefined) return { error: 'Heartbeat follows the cloud. Ask the user to switch to fixed mode in the Muse profile first.' } as const;
  }
  const patch: Partial<Routine> = {};
  const choice: Input = {};
  if (minutes !== undefined && minutes !== cur.heartbeatMinutes) {
    patch.heartbeatMinutes = choice.heartbeat_minutes = minutes;
  }
  if (allDay && cur.activeHours !== null) {
    choice.all_day = true;
    patch.activeHours = null;
  } else if (hours && (cur.activeHours?.start !== hours.start || cur.activeHours?.end !== hours.end)) {
    patch.activeHours = choice.active_hours = { start: hours.start, end: hours.end };
  }
  if (notify !== undefined && notify !== cur.notify) patch.notify = choice.notify = notify;
  const changes = (Object.keys(patch) as (keyof Routine)[]).map(field => ({ field, from: cur[field], to: patch[field] }));
  if (!changes.length) return { error: 'Nothing to change. These are already the current preferences.' } as const;
  const stamp = createHash('sha256').update(JSON.stringify([
    owner, cur.heartbeatOwner, cur.heartbeatMode, cur.enabled, cur.modelId, source, changes,
  ])).digest('hex');
  return { payload: { routineProposal: { source, stamp, choice }, changes }, patch };
}

export function confirmedRoutinePatch(cur: MuseConfig, payload: Record<string, any>): Partial<Routine> {
  const { source, stamp, choice } = payload.routineProposal ?? {};
  if (typeof source !== 'string' || !stamp) throw new ProposalChanged();
  const fresh = routineProposal(cur, source, choice);
  if (!fresh.payload || !isDeepStrictEqual(payload, fresh.payload)) throw new ProposalChanged();
  return fresh.patch;
}
