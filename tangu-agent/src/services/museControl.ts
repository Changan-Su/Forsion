/**
 * Muse settings managed by the Forsion admin for the signed-in account.
 *
 * The managed values live in their own file, one per account, and are laid over the user's `specialAgents.muse` when Muse decides
 * when to run and on which model (`effectiveMuseConfig`). config.json is never rewritten: releasing the account drops the layer and the
 * user's own values apply again.
 *
 * - The file name is the account namespace, so signing out or switching accounts takes the layer out of effect.
 * - A released account keeps its file with the last revision, so an older envelope that arrives late cannot bring the layer back.
 * - A missing file means "not managed". A file that cannot be read or parsed means "unknown": Muse's timed heartbeats and cache refresh
 *   stop, and local writes to the fields that may be managed are refused, until an envelope with the same or a newer revision replaces the file.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deps } from '../seams/runtime.js';
import { keepBadCopy, withConfigLock, writeAtomic } from '../core/config.js';
import { museControlDir } from '../core/tanguHome.js';
import type { MuseConfig } from './specialAgentsConfig.js';

export type TimedMode<M extends string> = { mode: 'cloud' | 'off' } | { mode: M; minutes: number };
export type ActiveHours = 'all' | { start: number; end: number };
/** A missing item is not managed. */
export interface MuseControlSettings {
  heartbeat?: TimedMode<'fixed'>;
  cache?: TimedMode<'manual'>;
  activeHours?: ActiveHours;
  model?: 'cloud-background';
}
export type MuseControlField = keyof MuseControlSettings;
export type MuseControlEnvelope = { v: 1; revision: number; managed: false } | { v: 1; revision: number; managed: true; settings: MuseControlSettings };
export type MuseControlReason = 'unsupported' | 'invalid' | 'account' | 'muse-off' | 'model' | 'engine-not-ready' | 'read-failed';
export type MuseControlLayer =
  | { state: 'none' }
  | { state: 'released'; revision: number }
  | { state: 'managed'; revision: number; settings: MuseControlSettings }
  | { state: 'unreadable' };

/** Stands for "the admin's background model" in an effective config. resolveBackgroundModelId skips the user's own picks for it. */
export const CLOUD_BACKGROUND_MODEL = '\0cloud-background'; // no provider can list this ID

const FIELDS: Record<MuseControlField, readonly string[]> = {
  heartbeat: ['heartbeatMode', 'heartbeatMinutes', 'heartbeatFixedMinutes', 'heartbeatHours'],
  cache: ['cacheMode', 'cacheKeepalive', 'cacheKeepaliveMinutes'],
  activeHours: ['activeHours'],
  model: ['modelId'],
};
export const MUSE_CONTROL_FIELDS = Object.keys(FIELDS) as MuseControlField[];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const int = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const NS_RE = /^[a-f0-9]{64}$/;

function timed<M extends string>(v: unknown, manual: M, lo: number, hi: number): TimedMode<M> | null {
  if (!isObj(v)) return null;
  if ((v.mode === 'cloud' || v.mode === 'off') && only(v, ['mode'])) return { mode: v.mode };
  if (v.mode === manual && only(v, ['mode', 'minutes']) && int(v.minutes, lo, hi)) return { mode: manual, minutes: v.minutes };
  return null;
}

/** Same rules as the server's parseSettings. Anything else, including an unknown key or settings on a release, is null. */
export function parseEnvelope(raw: unknown): MuseControlEnvelope | null {
  if (!isObj(raw) || raw.v !== 1 || !int(raw.revision, 0, 1e9)) return null;
  const revision = raw.revision;
  if (raw.managed === false) return only(raw, ['v', 'revision', 'managed']) ? { v: 1, revision, managed: false } : null;
  const s = raw.settings;
  if (raw.managed !== true || !only(raw, ['v', 'revision', 'managed', 'settings']) || !isObj(s) || !only(s, MUSE_CONTROL_FIELDS) || !Object.keys(s).length) return null;
  const settings: MuseControlSettings = {};
  if (s.heartbeat !== undefined) { const v = timed(s.heartbeat, 'fixed', 15, 10080); if (!v) return null; settings.heartbeat = v; }
  if (s.cache !== undefined) { const v = timed(s.cache, 'manual', 5, 1440); if (!v) return null; settings.cache = v; }
  if (s.activeHours !== undefined) {
    const h = s.activeHours;
    if (h === 'all') settings.activeHours = 'all';
    else if (isObj(h) && only(h, ['start', 'end']) && int(h.start, 0, 23) && int(h.end, 0, 23) && h.start !== h.end) settings.activeHours = { start: h.start, end: h.end };
    else return null;
  }
  if (s.model !== undefined) { if (s.model !== 'cloud-background') return null; settings.model = s.model; }
  // A cache refresh that is not covered by the heartbeat sent with it would run without that heartbeat's permit, or never.
  if (settings.cache?.mode === 'cloud' && settings.heartbeat?.mode !== 'cloud') return null;
  if (settings.cache?.mode === 'manual' && !(settings.heartbeat?.mode === 'fixed' && settings.cache.minutes < settings.heartbeat.minutes)) return null;
  return { v: 1, revision, managed: true, settings };
}

/** The signed-in account: a namespace, null = signed out, undefined = the credentials could not be read. */
export function controlAccount(): string | null | undefined {
  try {
    const owner = deps().brain.amadeus?.accountNamespace?.();
    return owner == null ? owner : NS_RE.test(owner) ? owner : undefined;
  } catch { return undefined; }
}
const fileOf = (owner: string) => join(museControlDir(), `${owner}.json`);

/** The highest revision each file is known to have held. The file itself cannot say so once its content is damaged. */
const seen = new Map<string, number>();
const note = (file: string, revision: number) => { seen.set(file, Math.max(revision, seen.get(file) ?? 0)); };

function readFile(file: string): MuseControlLayer {
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'none' } : { state: 'unreadable' }; }
  let env: MuseControlEnvelope | null = null;
  try { env = parseEnvelope(JSON.parse(text)); } catch { /* handled below */ }
  if (!env) return { state: 'unreadable' };
  note(file, env.revision);
  return env.managed ? { state: 'managed', revision: env.revision, settings: env.settings } : { state: 'released', revision: env.revision };
}

export function readMuseControl(owner = controlAccount()): MuseControlLayer {
  if (owner === null) return { state: 'none' };
  if (owner !== undefined) return readFile(fileOf(owner));
  // Which account this is cannot be read. Only matters on a computer where some account has been managed.
  try {
    return readdirSync(museControlDir()).some((f) => f.endsWith('.json') && readFile(join(museControlDir(), f)).state !== 'released')
      ? { state: 'unreadable' } : { state: 'none' };
  }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'none' } : { state: 'unreadable' }; }
}

/** Names the managed settings in force, account included. undefined when nothing is managed. A run started under one stamp must not
 *  continue under another. */
export function controlStamp(owner = controlAccount(), layer = readMuseControl(owner)): string | undefined {
  return layer.state === 'managed' ? `${owner}:${layer.revision}` : layer.state === 'unreadable' ? 'unreadable' : undefined;
}
/** Fields the user cannot change on this computer right now. An unreadable layer counts as all of them. */
export function managedFields(layer = readMuseControl()): MuseControlField[] {
  if (layer.state === 'unreadable') return [...MUSE_CONTROL_FIELDS];
  return layer.state === 'managed' ? MUSE_CONTROL_FIELDS.filter((f) => layer.settings[f] !== undefined) : [];
}

export class MuseControlled extends Error {
  readonly code = 'muse_controlled';
  constructor(readonly fields: MuseControlField[], readonly unreadable: boolean) {
    super(unreadable
      ? 'Forsion cannot read which Muse settings are managed for this account. Try again later.'
      : `Managed by Forsion for this account: ${fields.join(', ')}. These cannot be changed on this computer.`);
  }
}
/** Managed fields named by a patch, whatever the values are. */
export function managedIn(patch: object, layer = readMuseControl()): MuseControlField[] {
  return managedFields(layer).filter((f) => FIELDS[f].some((k) => (patch as Record<string, unknown>)[k] !== undefined));
}
export function assertUnmanaged(patch: object): void {
  const layer = readMuseControl();
  const hit = managedIn(patch, layer);
  if (hit.length) throw new MuseControlled(hit, layer.state === 'unreadable');
}
/** For a settings page that posts its changes. Older pages send the whole section back to flip one switch; those fields are then
 *  compared by value when saving (assertManagedUnchanged). */
export function assertPagePatch(patch: object): void {
  const mine = new Set(managedIn(patch).flatMap((f) => FIELDS[f]));
  if (Object.keys(patch).every((k) => mine.has(k))) assertUnmanaged(patch);
}
/** The patch without its managed fields, for answers that also carry other settings. */
export function withoutManaged<T extends object>(patch: T): Partial<T> {
  const drop = new Set(managedIn(patch).flatMap((f) => FIELDS[f]));
  return Object.fromEntries(Object.entries(patch).filter(([k]) => !drop.has(k))) as Partial<T>;
}
/** For writers that send a whole config back: refuse only when a managed value would change. */
export function assertManagedUnchanged(before: MuseConfig, after: MuseConfig): void {
  const layer = readMuseControl();
  const hit = managedFields(layer).filter((f) => [...FIELDS[f], ...(f === 'heartbeat' ? ['heartbeatOwner'] : [])]
    .some((k) => JSON.stringify((before as any)[k]) !== JSON.stringify((after as any)[k])));
  if (hit.length) throw new MuseControlled(hit, layer.state === 'unreadable');
}

/** The config Muse runs with. Only for deciding when and how to run; never write the result back. */
export function overlayMuseControl(cfg: MuseConfig, owner = controlAccount(), layer = readMuseControl(owner)): MuseConfig {
  const controlledBy = controlStamp(owner, layer);
  if (layer.state === 'unreadable')
    return { ...cfg, controlledBy, heartbeatMode: 'off', heartbeatMinutes: 0, heartbeatFirstRun: undefined, cacheMode: 'off', cacheKeepalive: false };
  if (layer.state !== 'managed') return cfg;
  const { heartbeat, cache, activeHours, model } = layer.settings;
  const next: MuseConfig = { ...cfg, controlledBy };
  if (heartbeat) {
    // The first-run choice between fixed and cloud is the user's own setting. It waits until the account is released.
    delete next.heartbeatFirstRun;
    delete next.heartbeatOwner;
    next.heartbeatMode = heartbeat.mode;
    next.heartbeatMinutes = heartbeat.mode === 'fixed' ? heartbeat.minutes : heartbeat.mode === 'off' ? 0 : cfg.heartbeatMinutes || cfg.heartbeatFixedMinutes || 120;
    if (heartbeat.mode === 'cloud' && owner) next.heartbeatOwner = owner;
  }
  if (cache) {
    next.cacheMode = cache.mode;
    next.cacheKeepalive = cache.mode === 'manual';
    if (cache.mode === 'manual') next.cacheKeepaliveMinutes = cache.minutes;
  }
  if (activeHours) next.activeHours = activeHours === 'all' ? null : { ...activeHours };
  if (model) next.modelId = CLOUD_BACKGROUND_MODEL;
  return next;
}

/** Lowest revision that may replace a damaged file. Throws when the file is there but cannot be read: it may be fine, so it stays. */
function damagedFloor(file: string): number {
  const found = /"revision"\s*:\s*(\d{1,10})/.exec(readFileSync(file, 'utf8'));
  return Math.max(found ? Number(found[1]) : 0, seen.get(file) ?? 0);
}

export type ApplyResult = { ok: true; changed: boolean } | { ok: false; reason: 'invalid' | 'account' | 'read-failed' };
/** Store an envelope for `owner`, which must be the account signed in here. The same or an older revision writes nothing. */
export function storeMuseControl(owner: unknown, raw: unknown): ApplyResult {
  const env = parseEnvelope(raw);
  if (!env) return { ok: false, reason: 'invalid' };
  if (typeof owner !== 'string' || !NS_RE.test(owner) || owner !== controlAccount()) return { ok: false, reason: 'account' };
  const file = fileOf(owner);
  try {
    return withConfigLock(file, (stillMine): ApplyResult => {
      const cur = readFile(file);
      if ((cur.state === 'managed' || cur.state === 'released') && env.revision <= cur.revision) return { ok: true, changed: false };
      if (cur.state === 'none' && !env.managed && env.revision === 0) return { ok: true, changed: false };
      if (owner !== controlAccount()) return { ok: false, reason: 'account' };
      if (cur.state === 'unreadable') {
        if (env.revision < damagedFloor(file)) return { ok: false, reason: 'read-failed' };
        keepBadCopy(file);
      }
      writeAtomic(file, JSON.stringify(env), stillMine);
      note(file, env.revision);
      return { ok: true, changed: true };
    });
  } catch (e) {
    console.warn('[muse] managed settings not stored:', (e as Error)?.message || e);
    return { ok: false, reason: 'read-failed' };
  }
}
