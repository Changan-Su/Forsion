import { join } from 'node:path';
import { readdirSync, statSync } from 'node:fs';
import { deps } from '../seams/runtime.js';
import { randomUUID, createHash } from 'node:crypto';
import { commitLockedJson, readLockedJson, withConfigLock } from '../core/config.js';
import { agentsDir, tanguHome } from '../core/tanguHome.js';
import { isValidSlug } from '../agents/agentRegistry.js';

export const defaults = {
  enabled: false,
  social: false,
  share: false,
  autoShare: false,
  model: '',
  focus: '',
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
  kind: 'chat' | 'journal' | 'dm' | 'draft' | 'post' | 'proposal' | 'dispatched';
}
interface Mind {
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
}
export interface State {
  version: 1;
  identities?: Record<string, string>;
  profiles: Record<string, Preferences>;
  minds: Record<string, Mind>;
  entries: Entry[];
  charges: Charge[];
  life: number;
  social: number;
}
export function initial(): State {
  return { version: 1, profiles: {}, minds: {}, entries: [], charges: [], life: 15, social: 15 };
}
export function valid(slug: string) {
  return typeof slug === 'string' && isValidSlug(slug) && !(slug in Object.prototype);
}
export function updatePreferences(s: State, slug: string, patch: Record<string, unknown>) {
  if (!valid(slug)) throw Error('Invalid agent');
  const value = { ...defaults, ...s.profiles[slug] };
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
    value.cap < 0 ||
    value.cap > 100000000 ||
    !Number.isInteger(value.pace) ||
    value.pace < 15 ||
    value.pace > 1440 ||
    value.focus.length > 800 ||
    value.model.length > 200 ||
    !['work', 'guided', 'independent'].includes(value.autonomy)
  )
    throw Error('Invalid settings');
  if (value.enabled && !s.profiles[slug]?.enabled && s.minds[slug]) s.minds[slug].next = 0;
  if (!value.share) value.autoShare = false;
  s.profiles[slug] = value;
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
export function state(change?: (s: State) => void, file = statePath()): State {
  if (!change && !statSync(file, { throwIfNoEntry: false })) return initial();
  return withConfigLock(file, (lock) => {
    const read = readLockedJson(file, lock, 'Super Agent');
    const s = (read.cur ?? initial()) as State;
    if (s.version !== 1 || !Array.isArray(s.charges) || !Array.isArray(s.entries) || !s.profiles || !s.minds)
      throw Error('Invalid state');
    if (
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
    if (s.identities) reconcileIdentities(s, agentsDir());
    if (change) {
      change(s);
      const next = JSON.stringify(s, null, 2);
      if (next !== read.raw) commitLockedJson(file, s, read, lock);
    }
    return s;
  });
}
export function mind(s: State, slug: string): Mind {
  return s.minds[slug] ?? { last: 0, next: 0, interest: '', plan: '', impressions: {} };
}
export const visible = (e: Entry, slug: string) => e.from === slug || e.to.includes(slug);
export function snapshot(
  slug: string,
  muse: { enabled: boolean; modelId: string; maxTokensPerWindow: number; tokenBudgetWindowHours: number },
) {
  if (!valid(slug)) throw Error('Invalid agent');
  const s = state();
  const since = Date.now() - muse.tokenBudgetWindowHours * 3600000;
  return {
    ...defaults,
    ...s.profiles[slug],
    ...(slug === 'muse' ? { enabled: muse.enabled, model: muse.modelId } : {}),
    total: muse.maxTokensPerWindow,
    hours: muse.tokenBudgetWindowHours,
    life: s.life,
    socialShare: s.social,
    ...mind(s, slug),
    entries: s.entries
      .filter((e) => visible(e, slug))
      .slice(-100)
      .reverse(),
    spent: s.charges.filter((c) => c.slug === slug && c.at > since).reduce((a, c) => a + c.tokens, 0),
  };
}
export function choose(s: State, active: string[], now: number) {
  const due = active.flatMap((slug) => {
    const p = s.profiles[slug],
      m = mind(s, slug);
    if (!p?.enabled || now - m.last < 15 * 60000) return [];
    const incoming = p.social && p.autonomy !== 'work' && s.entries.some((e) => e.at > m.last && e.to.includes(slug));
    if (!incoming && m.next > now) return [];
    const turn = s.charges.filter((c) => c.slug === slug).length;
    const chat =
      p.social && active.some((x) => x !== slug && s.profiles[x]?.social && s.profiles[x]?.autonomy !== 'work');
    const lanes: Lane[] = [];
    if (p.focus && 100 > s.life + s.social) lanes.push('work');
    if (p.autonomy !== 'work' && (chat || (p.social && p.share && p.autoShare)) && s.social) lanes.push('social');
    if (p.autonomy !== 'work' && s.life) lanes.push('life');
    if (!lanes.length) return [];
    const start = incoming && lanes.includes('social') ? lanes.indexOf('social') : turn % lanes.length;
    return [...lanes.slice(start), ...lanes.slice(0, start)].map((lane) => ({ slug, lane, last: m.last }));
  });
  return due.sort((a, b) => a.last - b.last);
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
    return;
  if (total && lane === 'life') {
    // Half of the life pool is protected. Recompute under the same lock as
    // admission, so toggling an agent cannot replenish its rolling allowance.
    const members = [...new Set(active)].filter((name) => {
      const profile = s.profiles[name];
      return profile?.enabled && profile.autonomy !== 'work';
    });
    if (!members.includes(slug)) return;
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
    if (u.life + estimate + protectedForOthers > pool) return;
  }
  const id = randomUUID();
  s.charges.push({ id, at: now, slug, lane, tokens: estimate, gross: estimate });
  s.minds[slug] = { ...mind(s, slug), last: now, next: now + p.pace * 60000 };
  return id;
}
export function record(s: State, slug: string, peers: string[], reply: any, now: number, lane: Lane = 'life') {
  const p = s.profiles[slug],
    m = s.minds[slug];
  const short = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  if (!p?.enabled || !m || !reply || typeof reply !== 'object') return;
  if (Number.isFinite(reply.minutes))
    m.next = now + 60000 * Math.max(15, Math.min(1440, Math.round(reply.minutes), p.pace * 2), p.pace / 2);
  if (typeof reply.plan === 'string') m[lane === 'work' ? 'workPlan' : 'plan'] = short(reply.plan, 500);
  if (lane === 'life' && p.autonomy !== 'work' && reply.interest) m.interest = short(reply.interest, 400);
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
  if (!text || s.entries.slice(-40).some((e) => e.from === slug && e.text === text)) return;
  let kind: Entry['kind'] = 'journal';
  if (reply.kind === 'chat' && to.length && p.autonomy !== 'work') {
    const room = [...to, slug].sort().join(',');
    const recent = s.entries.filter(
      (e) => e.at > now - 3600000 && e.kind === 'chat' && [e.from, ...e.to].sort().join(',') === room,
    );
    if (recent.length >= 6 || recent.at(-1)?.from === slug) return;
    kind = 'chat';
    if (to.length === 1 && reply.impression) m.impressions[to[0]] = short(reply.impression, 300);
  } else if (reply.kind === 'dm' && !s.entries.some((e) => e.kind === 'dm' && e.at > now - 3600000)) kind = 'dm';
  else if (reply.kind === 'proposal' && p.focus) kind = 'proposal';
  else if (reply.kind === 'post' && p.share && p.autonomy !== 'work') kind = 'draft';
  const entry: Entry = { id: randomUUID(), at: now, from: slug, lane, to: kind === 'chat' ? to : [], kind, text };
  s.entries.push(entry);
  if (s.entries.length > 2000) s.entries.splice(0, s.entries.length - 2000);
  return entry;
}
