import { createHash } from 'node:crypto';

/** Opaque billing correlation for random engine session IDs. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function usageSessionKeyOf(id: string): string | undefined {
  if (!SESSION_ID.test(id)) return undefined;
  return createHash('sha256').update(`forsion-usage-v1:${id.toLowerCase()}`).digest('hex');
}
