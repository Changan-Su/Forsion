// Convert wall times without changing the process clock shared by concurrent runs.
export function validZone(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 96 || !/^[A-Za-z][\w+./-]*$/.test(value)) return;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return; }
}

export function wallMinute(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function zoneOffset(at: Date, zone: string): number {
  return Date.parse(wallMinute(at, zone) + 'Z') / 60000 - Math.floor(at.getTime() / 60000);
}

// Probe both sides of a transition and round-trip. Zero matches is a gap, two a fold.
export function wallInstants(minute: string, zone: string): Date[] {
  if (!validZone(zone) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(minute)) return [];
  const stamp = Date.parse(minute + 'Z');
  if (!Number.isFinite(stamp)) return [];
  const offsets = new Set([-1, 0, 1].map(n => zoneOffset(new Date(stamp + n * 86400000), zone)));
  return [...offsets].map(offset => new Date(stamp - offset * 60000))
    .filter(at => wallMinute(at, zone) === minute).sort((a, b) => +a - +b);
}

export function uniqueInstant(minute: string, zone: string): Date | null {
  const candidates = wallInstants(minute, zone);
  return candidates.length === 1 ? candidates[0] : null;
}

export function wallError(minute: string, zone: string): string | undefined {
  if (!validZone(zone)) return 'Unknown time zone. Confirm an IANA time zone.';
  const choices = wallInstants(minute, zone);
  if (!choices.length) return `${minute} does not exist in ${zone}. Ask for another time.`;
  if (choices.length > 1) return `${minute} occurs twice in ${zone}. Confirm which UTC time and schedule in UTC: ${choices.map(x => x.toISOString()).join(' or ')}.`;
}

// An explicit zone can travel inside the existing time string without adding tool arguments.
export function splitZone(value: unknown) {
  const raw = String(value ?? '').trim();
  const separator = raw.indexOf('@');
  return separator < 0 ? { local: raw, zone: undefined }
    : { local: raw.slice(0, separator).trim(), zone: raw.slice(separator + 1).trim() };
}
