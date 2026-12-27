import { paused, validProtection, type Protection } from './superQuota.js';
import { classifyRunError } from '../llm/runErrorKind.js';
import { join } from 'node:path';
import { readdirSync, statSync } from 'node:fs';
import { deps } from '../seams/runtime.js';
import { randomUUID, createHash } from 'node:crypto';
import { commitLockedJson, readLockedJson, withConfigLock } from '../core/config.js';
import { agentsDir, tanguHome } from '../core/tanguHome.js';
import { isValidSlug } from '../agents/agentRegistry.js';

import { newResearch, sources, type Research } from './superReading.js';

import { available, connect, type Room } from './superRooms.js';
export const defaults = {
  enabled: false,
  social: true,
  feedRead: false,
  share: true,
  autoShare: false,
  model: '',
  focus: '',
  project: '',
  reviewSkill: '',
  criterion: '',
  reading: '',
  visibleBrowser: false,
  discover: false,
  exchange: false,
  shareFindings: false,
  freezeGrowth: false,
  repeatHours: 0,
  localOnly: false,
  pace: 120,
  cap: 0,
  autonomy: 'independent',
};
export type Preferences = typeof defaults;
export type Lane = 'work' | 'life' | 'social';
export interface Entry {
  id: string;
  at: number;
  from: string;
  to: string[];
  text: string;
  lane?: Lane;
  claimed?: boolean;
  source?: string;
  event?: string;
  delivered?: number;
  batch?: string;
  notify?: 'pending' | 'cancelled' | 'claimed' | 'sent';
  postId?: string;
  goalId?: string;
  roomId?: string;
  kind: 'chat' | 'journal' | 'dm' | 'draft' | 'post' | 'proposal' | 'dispatched';
}
export interface Mind {
  scope?: string;
  reviewed?: string;
  continuation?: 'work' | 'life';
  goal?: Research;
  socialSeen?: Record<string, number>;
  growth?: { before: string; after: string; evidence: string[]; at: number; reverted?: boolean }[];
  candidate?: { interest: string; evidence: string };
  holdUntil?: number;
  skip?: string;
  denied?: { lane: Lane; estimate: number };
  retryAfter?: number;
  next: number;
  last: number;
  interest: string;
  plan: string;
  workPlan?: string;
  impressions: Record<string, string>;
}
interface Charge {
  id: string;
  at: number;
  slug: string;
  lane: Lane;
  tokens: number;
  gross: number;
  cached?: number;
  output?: number;
  model?: string;
  pending?: boolean;
  failedWithoutUsage?: boolean;
  failure?: 'quota' | 'auth' | 'rate';
  group?: string;
  elapsedMs?: number;
  phase?: string;
}
export interface State {
  protection?: Protection;
  pauses?: Record<string, true>;
  version: 1;
  // Per-store one-time migration markers. Older engines accept and keep unknown top-level keys.
  migrations?: { socialShareDefaultOn?: number; museSaved?: number };
  cooldowns?: Record<string, number>;
  rooms?: Room[];
  blocks?: Record<string, string[]>;
  identities?: Record<string, string>;
  profiles: Record<string, Preferences>;
  minds: Record<string, Mind>;
  entries: Entry[];
  charges: Charge[];
  life: number;
  social: number;
}
// One-time switch per store file: social and share became default-on, and profiles
// saved before that are switched on once as well. The marker lives in this file so
// each account's store migrates on its own. Never bump this number: owners who turned
// a grant off after the migration would be switched back on. Add a new key instead.
const SOCIAL_SHARE_DEFAULT_ON = 1;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function grantsMigrated(s: State) {
  return s.migrations?.socialShareDefaultOn === SOCIAL_SHARE_DEFAULT_ON;
}
function migrateGrants(s: State) {
  // Only the two grants turn on. Abilities that a grant was holding back stay off, so
  // feed reading, evidence exchange and automatic posting never start because of this.
  for (const p of Object.values(s.profiles)) {
    if (!p.social) {
      p.feedRead = false;
      p.exchange = false;
    }
    if (!p.share) {
      p.autoShare = false;
      p.shareFindings = false;
    }
    p.social = true;
    p.share = true;
  }
  s.migrations = { ...s.migrations, socialShareDefaultOn: SOCIAL_SHARE_DEFAULT_ON };
}
export function initial(): State {
  return { version: 1, profiles: {}, minds: {}, entries: [], charges: [], life: 15, social: 15 };
}
// Muse posts to the local feed unless the owner turned that off. Only a store that never
// held Muse settings gets this default. Once saved, or once saved settings moved away with
// a renamed or replaced agent folder, an earlier opt-out may exist, so publishing stays off.
export function startingPreferences(s: State, slug: string): Preferences {
  const held = !!s.migrations?.museSaved ||
    Object.keys(s.profiles).some((k) => /^(muse|muse-personal(-\d+)?|retired-[0-9a-f]{20})$/.test(k));
  return slug === 'muse' && !held ? { ...defaults, autoShare: true } : { ...defaults };
}
export function preferencesOf(s: State, slug: string): Preferences {
  return { ...startingPreferences(s, slug), ...s.profiles[slug] };
}
// The background switch is the only one the owner sees for Muse, but the scheduler reads the
// stored profile. Without this, Muse shows as on and never gets a turn.
export function museOutOfStep(s: State, museEnabled: boolean) {
  return museEnabled && !s.profiles.muse?.enabled;
}
export function alignMuse(s: State, muse: { enabled: boolean; modelId: string }, root = agentsDir()) {
  if (!museOutOfStep(s, muse.enabled)) return;
  if (!s.profiles.muse) bindIdentity(s, 'muse', root);
  updatePreferences(s, 'muse', { enabled: true, model: muse.modelId });
}
export function valid(slug: string) {
  return typeof slug === 'string' && isValidSlug(slug) && !(slug in Object.prototype);
}
export function updatePreferences(s: State, slug: string, patch: Record<string, unknown>) {
  if (!valid(slug)) throw Error('Invalid agent');
  const value = preferencesOf(s, slug);
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'life' || k === 'socialShare') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100) throw Error('Invalid share');
      s[k === 'life' ? 'life' : 'social'] = v;
    } else {
      if (!Object.hasOwn(defaults, k) || typeof v !== typeof defaults[k as keyof Preferences])
        throw Error('Invalid setting');
      Object.assign(value, { [k]: v });
    }
  }
  if (
    s.life + s.social > 100 ||
    !Number.isInteger(value.cap) ||
    ![0, 6, 24, 168].includes(value.repeatHours) ||
    (value.localOnly && (slug === 'muse' || !value.model.trim())) ||
    value.cap < 0 ||
    value.cap > 100000000 ||
    !Number.isInteger(value.pace) ||
    value.pace < 15 ||
    value.pace > 1440 ||
    value.criterion.length > 160 ||
    value.focus.length > 800 ||
    value.model.length > 200 ||
    ![
      '',
      'local:document-writing-cn',
      'local:code-review',
      'local:debugging-methodology',
      'local:amadeus-note-format',
    ].includes(value.reviewSkill) ||
    !['work', 'guided', 'independent'].includes(value.autonomy)
  )
    throw Error('Invalid settings');
  if (value.project !== (s.profiles[slug]?.project || '')) {
    const m = (s.minds[slug] ??= mind(s, slug));
    delete m.scope;
    delete m.reviewed;
    m.next = 0;
  }
  if (value.criterion !== (s.profiles[slug]?.criterion || '')) {
    const m = s.minds[slug];
    if (m?.goal && ['reading', 'queued', 'blocked', 'paused'].includes(m.goal.phase)) {
      if (m.goal.phase === 'reading') m.goal.phase = 'queued';
      delete m.goal.question;
      if (m.goal.phase === 'queued') m.continuation = 'work';
    }
  }
  if (value.reading !== (s.profiles[slug]?.reading || '')) {
    sources(value.reading);
    const m = (s.minds[slug] ??= mind(s, slug));
    m.goal = value.reading.trim() ? newResearch(value.reading) : undefined;
    value.shareFindings = false;
    m.next = 0;
  }
  // The opt-in belongs to this exact grant, never carry it to a replacement.
  if (!value.reading || value.reading !== s.profiles[slug]?.reading) {
    value.discover = false;
    value.exchange = false;
  }
  if (value.model !== s.profiles[slug]?.model && s.minds[slug]) {
    delete s.minds[slug].holdUntil;
    delete s.minds[slug].skip;
  }
  if (
    !value.reading ||
    value.reading !== s.profiles[slug]?.reading ||
    value.discover ||
    value.visibleBrowser ||
    value.shareFindings ||
    !value.enabled
  )
    value.repeatHours = 0;
  if (value.visibleBrowser) value.discover = false;
  if (!value.social || value.autonomy === 'work' || value.discover) value.exchange = false;
  if (!value.discover && s.minds[slug]?.goal?.discovered?.length) {
    const goal = s.minds[slug].goal!;
    goal.sources = sources(value.reading);
    goal.notes = goal.notes.filter((n) => goal.sources.includes(n.observation.url));
    goal.cursor = goal.notes.length;
    goal.phase = 'stopped';
    delete goal.discovered;
    delete goal.acceptedCriterion;
    delete goal.question;
    delete s.minds[slug].continuation;
    for (const e of s.entries) if (e.goalId === goal.id && e.notify === 'pending') e.notify = 'cancelled';
  }
  if (!value.reading || !value.share || value.discover) value.shareFindings = false;
  const m = s.minds[slug];
  const previous = s.profiles[slug];
  if (m && previous && (Object.keys(value) as (keyof Preferences)[]).some(
    key => key !== 'cap' && previous[key] !== value[key],
  )) delete m.denied;
  if (
    m &&
    (!value.enabled ||
      !value.reading ||
      value.reading !== s.profiles[slug]?.reading ||
      (m.continuation === 'life' && (!value.shareFindings || !value.autoShare || value.autonomy === 'work')))
  )
    delete m.continuation;
  if (value.enabled && !s.profiles[slug]?.enabled && s.minds[slug]) s.minds[slug].next = 0;
  if (!value.share) value.autoShare = false;
  if (!value.enabled || value.project !== s.profiles[slug]?.project || value.reading !== s.profiles[slug]?.reading)
    for (const e of s.entries)
      if (e.from === slug && (e.notify === 'pending' || e.notify === 'claimed')) e.notify = 'cancelled';
  s.profiles[slug] = value;
  if (slug === 'muse') s.migrations = { ...s.migrations, museSaved: 1 };
}
export function statePath() {
  const owner = deps().brain?.amadeus?.accountNamespace?.();
  const scope = owner ? createHash('sha256').update(owner).digest('hex') : 'local';
  return join(tanguHome(), 'super-agents', scope, 'super-agents.json');
}
// Follow a directory through local renames. A newly created folder at the old slug must
// never receive the previous owner's settings, proposals or conversations.
export function reconcileIdentities(s: State, root: string) {
  const identities = (s.identities ??= {});
  const identity = (slug: string) => {
    const info = statSync(join(root, slug), { throwIfNoEntry: false, bigint: true });
    return info?.isDirectory() ? [info.dev, info.ino, info.birthtimeNs].join(':') : undefined;
  };
  let live: Map<string | undefined, string> | undefined;
  const names = new Map<string, string>();
  for (const [slug, id] of Object.entries(identities)) {
    if (!valid(slug)) throw Error('Invalid identity');
    if (identity(slug) === id) continue;
    live ??= new Map(
      readdirSync(root)
        .filter(valid)
        .map((k) => [identity(k), k]),
    );
    const next = live.get(id);
    names.set(slug, next ?? 'retired-' + createHash('sha256').update(id).digest('hex').slice(0, 20));
  }
  if (!names.size) return;
  const name = (k: string) => names.get(k) ?? k;
  const remap = <T>(rows: Record<string, T>) => Object.fromEntries(Object.entries(rows).map(([k, v]) => [name(k), v]));
  for (const r of s.rooms ?? []) {
    r.owner = name(r.owner);
    if (r.following) r.following = r.following.map(name);
    for (const c of r.receipts ?? []) c.slug = name(c.slug);
    for (const k of ['members', 'invited', 'muted', 'former'] as const) r[k] = r[k].map(name);
  }
  if (s.blocks) s.blocks = remap(Object.fromEntries(Object.entries(s.blocks).map(([k, v]) => [k, v.map(name)])));
  if (s.pauses) s.pauses = remap(s.pauses);
  s.identities = remap(identities);
  s.profiles = remap(s.profiles);
  s.minds = remap(s.minds);
  for (const m of Object.values(s.minds)) m.impressions = remap(m.impressions);
  for (const e of s.entries) {
    e.from = name(e.from);
    e.to = e.to.map(name);
  }
  for (const c of s.charges) c.slug = name(c.slug);
}
export function bindIdentity(s: State, slug: string, root = agentsDir()) {
  const info = statSync(join(root, slug), { bigint: true });
  if (!info.isDirectory()) throw Error('Missing agent');
  (s.identities ??= {})[slug] = [info.dev, info.ino, info.birthtimeNs].join(':');
}
export function state(change?: (s: State) => void, file = statePath(), preview = false): State {
  if (!change && !statSync(file, { throwIfNoEntry: false })) return initial();
  return withConfigLock(file, (lock) => {
    const read = readLockedJson(file, lock, 'Super Agent');
    const s = (read.cur ?? initial()) as State;
    if (
      s.version !== 1 ||
      !Array.isArray(s.charges) ||
      !Array.isArray(s.entries) ||
      !plain(s.profiles) ||
      !plain(s.minds) ||
      (s.migrations !== undefined && !plain(s.migrations))
    )
      throw Error('Invalid state');
    if (
      (s.protection !== undefined && !validProtection(s.protection)) ||
      (s.pauses !== undefined && (!s.pauses || typeof s.pauses !== 'object' || Array.isArray(s.pauses) ||
        Object.keys(s.pauses).some(k => !valid(k) || s.pauses![k] !== true))) ||
      !Number.isInteger(s.life) ||
      !Number.isInteger(s.social) ||
      s.life < 0 ||
      s.social < 0 ||
      s.life + s.social > 100 ||
      Array.isArray(s.profiles) ||
      Array.isArray(s.minds) ||
      Object.keys(s.profiles).some((k) => !valid(k) || typeof s.profiles[k]?.enabled !== 'boolean')
    )
      throw Error('Invalid profile data');
    // Before the migration a missing grant meant the old default, off.
    const held = grantsMigrated(s) ? {} : { social: false, share: false };
    for (const [slug, p] of Object.entries(s.profiles)) {
      const legacy = !Object.hasOwn(p, 'feedRead') && p.social && p.share && p.autoShare;
      s.profiles[slug] = { ...defaults, ...held, ...p, feedRead: legacy || p.feedRead === true };
    }
    // Before a renamed folder takes the profile along, remember that Muse had one.
    if (s.profiles.muse) s.migrations = { ...s.migrations, museSaved: 1 };
    if (s.identities) reconcileIdentities(s, agentsDir());
    // Runs after the loop above, so feedRead is already an explicit value taken from the
    // pre-migration grants. Any edit migrates first, including one on a restored backup or
    // a new file, so the saved values are never switched back by a later read. A plain
    // read of a restored backup waits for the next clean read.
    const migrate = !grantsMigrated(s) && (read.raw !== null || !!change);
    if (!change && preview) {
      // Simulate the migration a confirmed edit would perform, without touching disk.
      if (!grantsMigrated(s)) migrateGrants(s);
      return s;
    }
    if (!change) {
      if (!migrate) return s;
      // Migrate a copy and hand it out only once it is on disk. If the write fails the
      // caller sees the grants as they are stored, and the next read tries again.
      const next = structuredClone(s);
      migrateGrants(next);
      try {
        commitLockedJson(file, next, read, lock);
        return next;
      } catch (e) {
        console.warn('[super] grant migration not saved:', (e as Error)?.message);
        return s;
      }
    }
    if (migrate) migrateGrants(s);
    change(s);
    const next = JSON.stringify(s, null, 2);
    if (next !== read.raw) commitLockedJson(file, s, read, lock);
    return s;
  });
}
export function mind(s: State, slug: string): Mind {
  return s.minds[slug] ?? { last: 0, next: 0, interest: '', plan: '', impressions: {} };
}
export const visible = (e: Entry, slug: string) => e.from === slug || e.to.includes(slug);
/**
 * The last three posts this agent wrote and nobody has claimed, each cut to 1,000 characters. A claimed draft is being published,
 * or its publication ended without a clear result, so it is left out. Entries from other agents never qualify, even when addressed to it.
 */
export const unpublished = (s: State, slug: string) =>
  s.entries
    .filter((e) => e.from === slug && e.kind === 'draft' && !e.claimed)
    .slice(-3)
    .map((e) => ({ at: new Date(e.at).toISOString(), text: e.text.slice(0, 1000), ...(e.text.length > 1000 ? { cut: true } : {}) }));
export function control(s: State, slug: string, command: string) {
  const m = s.minds[slug],
    p = s.profiles[slug];
  if (!p || !m) throw Error('Unknown agent');
  if (command === 'undo') {
    const change = m.growth
      ?.slice()
      .reverse()
      .find((x) => !x.reverted);
    if (!change) throw Error('No change');
    m.interest = change.before;
    change.reverted = true;
    delete m.candidate;
    m.plan = '';
    p.freezeGrowth = true;
    return;
  }
  const goal = m.goal;
  delete m.continuation;
  if (!goal) throw Error('Unknown research');
  if (command === 'pause' && !['done', 'stopped'].includes(goal.phase)) goal.phase = 'paused';
  else if (command === 'resume' && ['paused', 'blocked'].includes(goal.phase)) {
    goal.phase = 'queued';
    m.continuation = 'work';
    delete goal.reason;
    m.next = 0;
  } else if (command === 'stop') {
    goal.phase = 'stopped';
    p.repeatHours = 0;
    p.shareFindings = false;
  } else if (command === 'restart') {
    m.goal = newResearch(p.reading);
    m.continuation = 'work';
    m.next = 0;
  } else throw Error('Invalid transition');
}

/** How many undelivered digest rows older than the 2000-entry activity window are kept (record() trim). */
export const UNDELIVERED_KEEP = 200;

export function digest(s: State, names: string[], now: number) {
  const retry = s.entries.find(
    (e) => e.notify === 'claimed' && e.batch && names.includes(e.from) && s.profiles[e.from]?.enabled,
  );
  if (retry) return s.entries.filter((e) => e.from === retry.from && e.notify === 'claimed' && e.batch === retry.batch);
  const sent = s.entries.filter((e) => e.delivered && e.delivered > now - 86400000);
  // Pick the sender only after excluding already delivered notifications.
  // Keep same-batch deduplication local to that sender.
  const keyOf = (e: Entry) => e.event || e.source || e.text.trim();
  const seen = new Set(sent.map(keyOf));
  const pending = s.entries.filter(
    (e) => e.notify === 'pending' && names.includes(e.from) && s.profiles[e.from]?.enabled && !seen.has(keyOf(e)),
  );
  const first =
    pending.find((e) => e.kind === 'dm' && /[?？]$/.test(e.text) && !sent.some((x) => x.delivered! > now - 3600000)) ??
    pending.find((e) => now - e.at >= 86400000 && !sent.some((x) => x.from === e.from));
  if (!first) return [];
  return pending
    .filter((e) => {
      if (e.from !== first.from) return false;
      const key = keyOf(e);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 6);
}

export function activityPage(s: State, slug: string, before?: string) {
  const entries = s.entries.filter((e) => visible(e, slug));
  const end = before ? entries.findIndex((e) => e.id === before) : entries.length;
  if (end < 0) throw Error('Unknown activity cursor');
  return { entries: entries.slice(Math.max(0, end - 100), end).reverse(), more: end > 100 };
}

export function roomsFor(s: State, slug: string) {
  return s.rooms
    ?.filter((r) => r.members.includes(slug) || r.invited.includes(slug))
    .slice()
    .reverse();
}

export function repeatAt(s: State, slug: string) {
  const p = s.profiles[slug],
    g = s.minds[slug]?.goal;
  if (
    !p?.enabled ||
    !p.repeatHours ||
    !p.reading ||
    p.visibleBrowser ||
    p.discover ||
    p.shareFindings ||
    g?.phase !== 'done' ||
    !g.notes.length
  )
    return;
  return g.notes[g.notes.length - 1].observation.at + p.repeatHours * 3600000;
}
// Plan without writing. A new round replaces the goal only after admission.
export function planRepeat(s: State, slug: string, now: number) {
  return (repeatAt(s, slug) ?? Infinity) <= now ? newResearch(s.profiles[slug].reading) : undefined;
}
type WindowConfig = {
  enabled: boolean;
  modelId: string;
  maxTokensPerWindow: number;
  tokenBudgetWindowHours: number;
  activeHours?: { start: number; end: number } | null;
};
// Only a portable scheduling template. No grants, model endpoints, activity,
// identities, or automatic activation can follow a profile to another host.
export function portableProfile(p: Preferences) {
  return { version: 1, enabled: false, pace: p.pace, autonomy: p.autonomy, freezeGrowth: p.freezeGrowth, cap: p.cap };
}
// The scheduler's 90s in-flight guard is not a billing timeout. Missing
// receipts still count against all limits until settled or outside the window.
export const requestGuardMs = 90000;
function reservation(c: Charge, now: number) {
  if (!c.pending) return;
  if (c.failedWithoutUsage || c.failure) return 'failed';
  if (c.elapsedMs !== undefined || c.at + requestGuardMs <= now) return 'unknown';
  return 'active';
}
export function overview(s: State, cfg: WindowConfig, now: number, legacy = 0, legacyGross = 0, activeSlugs?: string[]) {
  const windowMs = cfg.tokenBudgetWindowHours * 3600000;
  const rows = s.charges.filter((c) => c.at >= now - windowMs && c.at <= now);
  const total = cfg.maxTokensPerWindow;
  const remaining = total ? Math.max(0, total - rows.reduce((v, r) => v + r.tokens, legacy)) : null;
  const ah = cfg.activeHours,
    h = new Date(now).getHours();
  const quiet =
    ah && ah.start !== ah.end && (ah.start < ah.end ? h < ah.start || h >= ah.end : h >= ah.end && h < ah.start);
  const open = new Date(now);
  if (ah) open.setHours(ah.start, 0, 0, 0);
  if (open.getTime() <= now) open.setDate(open.getDate() + 1);
  const agents = [...new Set(['muse', ...Object.keys(s.profiles), ...rows.map((c) => c.slug)])].map((slug) => {
    const p = s.profiles[slug],
      m = mind(s, slug),
      mine = rows.filter((c) => c.slug === slug);
    const settled = mine.filter((r) => !r.pending);
    const used = settled.reduce((v, r) => v + r.tokens, slug === 'muse' ? legacy : 0);
    const pending = mine.filter((r) => r.pending).reduce((v, r) => v + r.tokens, 0);
    const cached = settled.reduce((v, r) => v + (r.cached || 0), 0);
    const gross = settled.reduce((v, r) => v + r.gross, 0);
    const left = p?.cap ? Math.max(0, Math.min(remaining ?? Infinity, p.cap - used - pending)) : remaining;
    const projected = Math.round(
      settled.filter((r) => r.at >= now - 3600000).reduce((v, r) => v + r.tokens, 0) * cfg.tokenBudgetWindowHours,
    );
    const active = mine.filter((r) => reservation(r, now) === 'active');
    const recent = active.at(-1);
    const unconfirmed = pending - active.reduce((sum, r) => sum + r.tokens, 0);
    const enabled = slug === 'muse' ? cfg.enabled : p?.enabled;
    const due = repeatAt(s, slug);
    const next = m.continuation ? 0 : Math.max(m.last + 900000, m.next);
    const blocked = m.goal?.phase === 'blocked' || m.goal?.phase === 'paused';
    // Re-evaluate the last estimate without reserving or waking an agent.
    const denied = m.skip === 'budget' && m.denied;
    const limited = denied && !fitsBudget(
      s, slug, denied.lane, now - windowMs, total, { billable: legacy, gross: legacyGross },
      denied.estimate, activeSlugs,
    );
    const status = !enabled
      ? 'off'
      : paused(s, slug)
        ? 'suspended'
        : recent
        ? 'request'
        : quiet
          ? 'quiet'
          : (m.holdUntil || 0) > now
            ? 'hold'
            : left === 0 || limited
              ? 'limit'
              : m.skip === 'route'
                ? 'route'
                : m.skip === 'skill'
                  ? 'missing'
                  : m.continuation
                    ? 'queued'
                    : blocked
                      ? m.goal!.phase
                      : next > now
                        ? 'waiting'
                        : 'idle';
    const wake =
      status === 'quiet' ? open.getTime() : status === 'hold' ? m.holdUntil : status === 'waiting' ? next : undefined;
    return { slug, used, pending, unconfirmed, left, cached, gross, projected, status, wake, due, lane: recent?.lane };
  });
  return { agents, remaining, legacy };
}

export function enabledSuperAgents(s: State, museEnabled: boolean) {
  return [
    ...(museEnabled ? ['muse'] : []),
    ...Object.keys(s.profiles).filter(slug => slug !== 'muse' && s.profiles[slug].enabled),
  ];
}

// Muse's normal heartbeat runs outside the shared Super Agent scheduler.
export function participatesInSuper(s: State, slug: string, museEnabled: boolean) {
  const p = s.profiles[slug];
  return !paused(s, slug) && !!p?.enabled && (slug !== 'muse' ||
    (museEnabled && !!(p.social || p.share || p.reading || p.project || p.focus)));
}

// Rebuild the display from current routes. Never persist a peer's error or
// inferred deadline, and never expose provider identifiers in the response.
export async function withChannelHolds(
  s: State, cfg: WindowConfig, now: number,
  resolveBucket: (model: string, localOnly: boolean) => Promise<string | undefined>,
): Promise<State> {
  const active = Object.values(s.cooldowns ?? {}).some(until => until > now);
  const minds = { ...s.minds };
  const routes = new Map<string, Promise<string | undefined>>();
  await Promise.all(enabledSuperAgents(s, cfg.enabled).map(async slug => {
    const p = s.profiles[slug];
    const m = mind(s, slug);
    if (!active && !m.holdUntil) return;
    if (!participatesInSuper(s, slug, cfg.enabled)) {
      if (m.holdUntil) minds[slug] = { ...m, holdUntil: undefined, skip: undefined };
      return;
    }
    const model = slug === 'muse' ? cfg.modelId : p.model;
    const localOnly = !!p?.localOnly;
    const key = JSON.stringify([model, localOnly]);
    if (active && !routes.has(key)) routes.set(key, resolveBucket(model, localOnly).catch(() => undefined));
    const bucket = await routes.get(key);
    const until = bucket ? s.cooldowns?.[bucket] : undefined;
    const next = { ...m };
    if (until && until > now) next.holdUntil = until;
    else delete next.holdUntil;
    if (m.holdUntil && m.holdUntil !== next.holdUntil && ['auth','quota','rate'].includes(m.skip || '')) delete next.skip;
    minds[slug] = next;
  }));
  return { ...s, minds };
}

export function snapshot(slug: string, muse: WindowConfig, before?: string, legacy: number | null = 0, s = state(), legacyGross = 0, activeSlugs?: string[]) {
  if (!valid(slug)) throw Error('Invalid agent');
  const now = Date.now();
  const windowMs = muse.tokenBudgetWindowHours * 3600000;
  const since = now - windowMs;
  const summary = legacy === null ? undefined : overview(s, muse, now, legacy, legacyGross, activeSlugs);
  const current = mind(s, slug);
  // A skipped attempt is historical. Only a current cap can prove depletion.
  const skip = current.skip === 'budget'
    ? (summary?.agents.find(a => a.slug === slug)?.status === 'limit' ? 'budget' : undefined)
    : (current.holdUntil ?? Infinity) <= now ? undefined : current.skip;
  let refreshAt = legacy && summary?.agents.some(a => a.status === 'limit') ? now + 60000 : Infinity;
  for (const c of s.charges) {
    if (c.at < since || c.at > now) continue;
    refreshAt = Math.min(refreshAt, c.at + windowMs + 1);
    if (reservation(c, now) === 'active') refreshAt = Math.min(refreshAt, c.at + requestGuardMs);
  }
  return {
    ...preferencesOf(s, slug),
    ...(slug === 'muse' ? { enabled: muse.enabled, model: muse.modelId } : {}),
    overview: summary,
    refreshAt: Number.isFinite(refreshAt) ? refreshAt : undefined,
    portable: portableProfile(preferencesOf(s, slug)),
    total: muse.maxTokensPerWindow,
    hours: muse.tokenBudgetWindowHours,
    life: s.life,
    socialShare: s.social,
    ...current,
    skip,
    ...activityPage(s, slug, before),
    milestones: s.entries
      .filter((e) => visible(e, slug) && (e.kind === 'post' || e.kind === 'journal' || e.kind === 'dispatched'))
      .slice(-12)
      .reverse()
      .map(({ id, at, text, kind, source }) => ({ id, at, kind, text: text.slice(0, 180), source })),
    connections: (s.rooms ?? [])
      .filter((r) => r.kind === 'direct' && available(s, r, slug) && r.members.length === 2)
      .map((r) => {
        const peer = r.members.find((x) => x !== slug)!;
        const chats = s.entries.filter((e) => e.roomId === r.id && visible(e, slug));
        const projects = (s.rooms ?? []).filter(
          (a) =>
            a.kind === 'project' &&
            a.status === 'done' &&
            !a.muted.length &&
            !a.former.length &&
            a.members.length === 2 &&
            a.members.includes(peer) &&
            a.members.includes(slug),
        );
        return {
          peer,
          since: r.created,
          last: chats.at(-1)?.at,
          messages: chats.length,
          projects: projects.slice(-5).map((a) => a.title),
        };
      }),
    rooms: roomsFor(s, slug),
    blocked: s.blocks?.[slug],
    ledger: s.charges
      .filter((c) => c.slug === slug && c.at >= since && c.at <= now)
      .slice(-100)
      .reverse()
      .map(c => ({ ...c, reservation: reservation(c, now), expiresAt: c.pending ? c.at + windowMs + 1 : undefined })),
    allocation: usage(s, since),
    spent: s.charges.filter((c) => c.slug === slug && c.at >= since && c.at <= now).reduce((a, c) => a + c.tokens, 0),
  };
}
export function choose(s: State, active: string[], now: number, events = new Map<string, string>()) {
  const due = active.flatMap((slug) => {
    const p = s.profiles[slug],
      m = mind(s, slug);
    if (paused(s, slug) || !p?.enabled || (m.retryAfter ?? 0) > now) return [];
    if (
      ((repeatAt(s, slug) ?? Infinity) <= now || (m.continuation === 'work' && m.goal?.phase === 'queued')) &&
      s.life + s.social < 100
    )
      return [{ slug, lane: 'work' as Lane, last: m.last }];
    if (
      m.continuation === 'life' &&
      m.goal?.phase === 'done' &&
      p.autoShare &&
      p.shareFindings &&
      s.life &&
      p.autonomy !== 'work'
    )
      return [{ slug, lane: 'life' as Lane, last: m.last }];
    if (now - m.last < 15 * 60000) return [];
    if (events.has(slug) && s.life + s.social < 100) return [{ slug, lane: 'work' as Lane, last: -1 }];
    const incoming =
      p.social &&
      p.autonomy !== 'work' &&
      (s.entries.some((e) => e.at > m.last && e.to.includes(slug)) ||
        s.rooms?.some((r) => r.status === 'waiting' && r.invited.includes(slug)));
    if (!incoming && m.next > now) return [];
    const turn = s.charges.filter((c) => c.slug === slug).length;
    const chat =
      p.social && active.some((x) => x !== slug && s.profiles[x]?.social && s.profiles[x]?.autonomy !== 'work');
    const lanes: Lane[] = [];
    if (
      ((!p.project && !p.reading && p.focus) ||
        (p.reading && m.goal && ['reading', 'queued'].includes(m.goal.phase))) &&
      100 > s.life + s.social
    )
      lanes.push('work');
    if (p.autonomy !== 'work' && (chat || (p.social && p.feedRead)) && s.social) lanes.push('social');
    if (p.autonomy !== 'work' && s.life) lanes.push('life');
    if (!lanes.length) return [];
    const start = incoming && lanes.includes('social') ? lanes.indexOf('social') : turn % lanes.length;
    return [...lanes.slice(start), ...lanes.slice(0, start)].map((lane) => ({ slug, lane, last: m.last }));
  });
  return due.sort((a, b) => a.last - b.last);
}
// Only hash identifiers are stored. Never persist a transport key or prompt.
export function providerHold(error: unknown): Charge['failure'] {
  const status = (error as { status?: number })?.status;
  if (status && status >= 400 && status < 500 && ![401, 402, 403, 429].includes(status)) return undefined;
  const kind = classifyRunError(error);
  if (kind === 'auth' || kind === 'quota') return kind;
  if (kind === 'rate_limit' || (error as { status?: number })?.status === 429) return 'rate';
  return undefined;
}
export function logFailure(row: Charge | undefined, error: unknown, elapsedMs: number) {
  const hold = providerHold(error);
  if (row) {
    row.elapsedMs = elapsedMs;
    row.failure = hold;
  }
  return hold;
}
export function coolChannel(s: State, hash: string, now: number) {
  const map = (s.cooldowns ??= {});
  for (const key of Object.keys(map)) if (map[key] <= now) delete map[key];
  return (map[hash] = now + 30 * 60000);
}
export function naturalPlan(s: State, group: string, since: number) {
  const turns = s.charges.filter((c) => c.group === group && c.at >= since);
  const latest = turns.at(-1);
  // No synthetic call for unpriced prefixes or missing usage.
  return {
    occupied: turns.some((c) => c.pending),
    last: latest?.at,
    hits: turns.filter((c) => !c.pending && (c.cached ?? 0) > 0).length,
  };
}
export function usage(s: State, since: number) {
  const sums = { work: 0, life: 0, social: 0, gross: 0, total: 0 };
  for (const c of s.charges)
    if (c.at >= since) {
      sums[c.lane] += c.tokens;
      sums.total += c.tokens;
      sums.gross += c.gross;
    }
  return sums;
}
export function reserve(
  s: State,
  slug: string,
  lane: Lane,
  now: number,
  since: number,
  total: number,
  muse: { billable: number; gross: number },
  estimate: number,
  active: string[] = Object.keys(s.profiles),
) {
  s.charges = s.charges.filter((c) => c.at >= now - 31 * 86400000);
  if (paused(s, slug) || !fitsBudget(s, slug, lane, since, total, muse, estimate, active)) return;
  const p = s.profiles[slug];
  const id = randomUUID();
  s.charges.push({ id, at: now, slug, lane, tokens: estimate, gross: estimate });
  s.minds[slug] = { ...mind(s, slug), last: now, next: now + p.pace * 60000 };
  return id;
}
function fitsBudget(
  s: State,
  slug: string,
  lane: Lane,
  since: number,
  total: number,
  muse: { billable: number; gross: number },
  estimate: number,
  active: string[] = Object.keys(s.profiles),
) {
  const p = s.profiles[slug],
    u = usage(s, since);
  const personal =
    (slug === 'muse' ? muse.billable : 0) +
    s.charges.filter((c) => c.at >= since && c.slug === slug).reduce((a, c) => a + c.tokens, 0);
  const share = lane === 'work' ? 100 - s.life - s.social : s[lane];
  if (
    !p?.enabled ||
    !share ||
    (p.cap && personal + estimate > p.cap) ||
    (total &&
      (muse.billable + u.total + estimate > total ||
        muse.gross + u.gross + estimate > total * 6 ||
        u[lane] + (lane === 'work' ? muse.billable : 0) + estimate > (total * share) / 100))
  )
    return false;
  if (total && lane === 'life') {
    // Half of the life pool is protected. Recompute under the same lock as
    // admission, so toggling an agent cannot replenish its rolling allowance.
    const members = [...new Set(active)].filter((name) => {
      const profile = s.profiles[name];
      return profile?.enabled && profile.autonomy !== 'work';
    });
    if (!members.includes(slug)) return false;
    const pool = Math.floor((total * s.life) / 100);
    const floor = Math.floor(pool / (2 * members.length));
    const life = new Map<string, number>();
    const used = new Map<string, number>([['muse', muse.billable]]);
    for (const c of s.charges) {
      if (c.at < since) continue;
      used.set(c.slug, (used.get(c.slug) ?? 0) + c.tokens);
      if (c.lane === 'life') life.set(c.slug, (life.get(c.slug) ?? 0) + c.tokens);
    }
    let protectedForOthers = 0;
    for (const name of members) {
      if (name === slug) continue;
      const cap = s.profiles[name].cap;
      const room = cap ? cap - (used.get(name) ?? 0) : floor;
      protectedForOthers += Math.max(0, Math.min(room, floor - (life.get(name) ?? 0)));
    }
    if (u.life + estimate + protectedForOthers > pool) return false;
  }
  return true;
}
export function record(s: State, slug: string, peers: string[], reply: any, now: number, lane: Lane = 'life') {
  const p = s.profiles[slug],
    m = s.minds[slug];
  const short = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  if (!p?.enabled || !m || !reply || typeof reply !== 'object') return;
  if (Number.isFinite(reply.minutes))
    m.next = now + 60000 * Math.max(15, Math.min(1440, Math.round(reply.minutes), p.pace * 2), p.pace / 2);
  if (typeof reply.plan === 'string') m[lane === 'work' ? 'workPlan' : 'plan'] = short(reply.plan, 500);

  const to = p.social
    ? peers.filter(
        (x) =>
          x !== slug &&
          s.profiles[x]?.enabled &&
          s.profiles[x]?.social &&
          Array.isArray(reply.to) &&
          reply.to.includes(x),
      )
    : [];
  const text = short(reply.text, 1800);
  if (!text || (!reply.event && !reply.goalId && s.entries.slice(-40).some((e) => e.from === slug && e.text === text)))
    return;
  let kind: Entry['kind'] = 'journal';
  let roomId: string | undefined;
  if (reply.kind === 'chat' && to.length && p.autonomy !== 'work') {
    const room = reply.roomId ? s.rooms?.find((r) => r.id === reply.roomId) : connect(s, slug, to, '', 'direct', now);
    if (
      !room ||
      !available(s, room, slug) ||
      room.members.length !== to.length + 1 ||
      !to.every((x) => room.members.includes(x))
    )
      return;
    roomId = room.id;
    const recent = s.entries.filter((e) => e.at > now - 3600000 && e.kind === 'chat' && e.roomId === room.id);
    if (recent.length >= 6 || recent.at(-1)?.from === slug) return;
    kind = 'chat';
    if (room.kind === 'project' && room.owner !== slug) {
      room.result = text;
      room.status = 'done';
    }
    if (to.length === 1 && reply.impression) m.impressions[to[0]] = short(reply.impression, 300);
  } else if (reply.kind === 'dm' && !s.entries.some((e) => e.kind === 'dm' && e.at > now - 3600000)) kind = 'dm';
  else if (reply.kind === 'proposal' && p.focus) kind = 'proposal';
  else if (reply.kind === 'post' && p.share && p.autonomy !== 'work') kind = 'draft';
  const entry: Entry = { id: randomUUID(), at: now, from: slug, lane, to: kind === 'chat' ? to : [], kind, text };
  if (roomId) entry.roomId = roomId;
  if (
    kind === 'journal' &&
    lane === 'life' &&
    !p.freezeGrowth &&
    p.autonomy !== 'work' &&
    !s.entries.some((e) => e.from === slug && e.kind === 'journal' && e.text.trim() === text)
  ) {
    const interest = short(reply.interest, 400);
    if (interest && interest !== m.interest) {
      if (m.candidate?.interest === interest && m.candidate.evidence !== entry.id) {
        (m.growth ??= []).push({
          before: m.interest,
          after: interest,
          evidence: [m.candidate.evidence, entry.id],
          at: now,
        });
        m.interest = interest;
        delete m.candidate;
      } else m.candidate = { interest, evidence: entry.id };
    }
  }
  if (kind === 'dm') entry.notify = 'pending';
  s.entries.push(entry);
  // Retain conversations and source receipts beyond the bounded recent activity view.
  // Undelivered DM digest rows (pending / claimed) stay too: the hourly DM cap may hold them back, and trimming them would lose
  // the message. Only the newest UNDELIVERED_KEEP of them outside the window are kept, so a sender held for a long time (or a
  // count that keeps failing) cannot grow the state file without bound; past that the oldest undelivered rows go.
  if (s.entries.length > 2000) {
    const cutoff = s.entries.length - 2000;
    const undelivered = (e: Entry) => e.notify === 'pending' || e.notify === 'claimed';
    let room = UNDELIVERED_KEEP;
    const keepHeld = new Set<number>();
    for (let i = cutoff - 1; i >= 0 && room > 0; i--) if (undelivered(s.entries[i])) { keepHeld.add(i); room--; }
    s.entries = s.entries.filter(
      (e, i) =>
        i >= cutoff || e.kind === 'chat' || !!e.goalId || e.kind === 'draft' || e.kind === 'proposal' || keepHeld.has(i),
    );
  }
  return entry;
}
