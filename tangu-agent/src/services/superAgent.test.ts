import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { configBackupDir } from '../core/config.js';
import { tmpdir } from 'node:os';
import { initial, updatePreferences, choose, reserve, record, usage, visible, unpublished, state, UNDELIVERED_KEEP, alignMuse, museOutOfStep, participatesInSuper, preferencesOf, snapshot } from './superAgent.js';
const now = 1700000000000;
function setup() {
  const s = initial();
  for (const slug of ['aria', 'recita', 'xyra']) updatePreferences(s, slug, { enabled: true, social: true });
  return s;
}
const zero = { billable: 0, gross: 0 };
describe('Super Agent local runtime', () => {
  it('does not wake unconfigured agents, preserves opt outs and keeps a stable identity', () => {
    const s = setup();
    updatePreferences(s, 'aria', { enabled: false });
    expect(choose(s, ['aria', 'other'], now)).toEqual([]);
    expect(() => updatePreferences(s, '__proto__', { enabled: true })).toThrow();
    expect(() => updatePreferences(s, 'aria', { life: 99 })).toThrow();
  });
  it('shows an agent the text of its own unpublished drafts and nothing written by others', () => {
    const s = setup();
    const add = (from: string, kind: 'draft' | 'post' | 'chat' | 'journal', text: string, more = {}) =>
      s.entries.push({ id: text, at: now + s.entries.length, from, lane: 'life', to: [], kind, text, ...more });
    add('aria', 'draft', 'own draft');
    add('aria', 'draft', 'claimed', { claimed: true });
    add('aria', 'post', 'published');
    add('aria', 'journal', 'note');
    add('xyra', 'draft', 'draft by another agent', { to: ['aria'] });
    add('xyra', 'chat', 'message to aria', { to: ['aria'] });
    expect(unpublished(s, 'aria').map((d) => d.text)).toEqual(['own draft']);
    expect(unpublished(s, 'recita')).toEqual([]);
    for (const text of ['second', 'third', 'x'.repeat(5000)]) add('aria', 'draft', text);
    const latest = unpublished(s, 'aria');
    expect(latest.map((d) => [d.text.length, d.cut])).toEqual([[6, undefined], [5, undefined], [1000, true]]);
  });
  it('respects explicit reading revocation even with legacy automatic posts', () => {
    const s = initial();
    const due = () => choose(s, ['aria'], now).map((x) => x.lane);
    updatePreferences(s, 'aria', { enabled: true, social: true, share: true, life: 0 });
    expect(due()).toEqual([]);
    updatePreferences(s, 'aria', { autoShare: true });
    expect(due()).toEqual([]);
    updatePreferences(s, 'aria', { feedRead: true });
    expect(due()).toEqual(['social']);
    updatePreferences(s, 'aria', { socialShare: 0 });
    expect(due()).toEqual([]);
    updatePreferences(s, 'aria', { socialShare: 20, autonomy: 'work' });
    expect(due()).toEqual([]);
    updatePreferences(s, 'aria', { autonomy: 'independent', social: false });
    expect(due()).toEqual([]);
  });
  it('charges a single pool, protects personal time from work, and enforces caps before starting', () => {
    const s = setup();
    expect(reserve(s, 'aria', 'work', now, 0, 100, zero, 71)).toBeUndefined();
    expect(reserve(s, 'aria', 'life', now, 0, 100, { billable: 70, gross: 50 }, 15, ['aria'])).toBeTruthy();
    expect(reserve(s, 'xyra', 'life', now, 0, 100, zero, 1)).toBeUndefined();
    expect(reserve(s, 'xyra', 'social', now, 0, 100, { billable: 86, gross: 1 }, 1)).toBeUndefined();
    expect(reserve(s, 'xyra', 'social', now, 0, 100, { billable: 0, gross: 600 }, 1)).toBeUndefined();
    updatePreferences(s, 'xyra', { cap: 10 });
    expect(reserve(s, 'xyra', 'social', now, 0, 100, zero, 11)).toBeUndefined();
    expect(usage(s, now + 1).total).toBe(0);
  });
  it.each([1, 3, 10])('protects life for %i active agents even when work is full', (count) => {
    const s = initial();
    const members = Array.from({ length: count }, (_, i) => 'agent' + i);
    for (const slug of members) updatePreferences(s, slug, { enabled: true });
    const take = (slug: string, amount: number) =>
      reserve(s, slug, 'life', now, 0, 1_000_000, { billable: 700_000, gross: 700_000 }, amount);
    const floor = 75_000 / count;
    expect(take(members[0], 75_000 + floor)).toBeTruthy();
    updatePreferences(s, members[0], { enabled: false });
    updatePreferences(s, members[0], { enabled: true });
    expect(take(members[0], 1)).toBeUndefined();
    for (const other of members.slice(1)) expect(take(other, floor)).toBeTruthy();
    expect(usage(s, 0).life).toBe(150_000);
  });
  it('excludes work-only agents and respects remaining personal caps', () => {
    const s = setup();
    updatePreferences(s, 'xyra', { autonomy: 'work' });
    updatePreferences(s, 'recita', { cap: 10 });
    expect(reserve(s, 'aria', 'life', now, 0, 1000, zero, 141)).toBeUndefined();
    expect(reserve(s, 'aria', 'life', now, 0, 1000, zero, 140)).toBeTruthy();
    expect(reserve(s, 'recita', 'life', now, 0, 1000, zero, 10)).toBeTruthy();
  });
  it('preserves relationships, wakes the recipient only, and suppresses echoes', () => {
    const s = setup(),
      names = Object.keys(s.profiles);
    for (const name of names) reserve(s, name, 'life', now, 0, 0, zero, 500);
    const msg = { kind: 'chat', text: 'How do you expose for moonlight?', to: ['recita'], impression: 'Knows optics' };
    const e = record(s, 'aria', names, msg, now + 1)!;
    expect(visible(e, 'xyra')).toBe(false);
    expect(s.minds.aria.impressions.recita).toBe('Knows optics');
    expect([...new Set(choose(s, names, now + 1000000).map((x) => x.slug))]).toEqual(['recita']);
    expect(record(s, 'aria', names, msg, now + 5)).toBeUndefined();
    updatePreferences(s, 'recita', { social: false });
    expect(record(s, 'xyra', names, { ...msg, text: 'another' }, now + 2)?.to).toEqual([]);
  });
  it('does not replace corrupted storage and keeps explicit settings across restarts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'super-')),
      file = join(dir, 'state.json');
    try {
      state((s) => updatePreferences(s, 'aria', { enabled: true, model: 'test' }), file);
      expect(state(undefined, file).profiles.aria.model).toBe('test');
      writeFileSync(file, 'broken');
      expect(() => state((s) => updatePreferences(s, 'aria', { enabled: false }), file)).toThrow();
      expect(readFileSync(file, 'utf8')).toBe('broken');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

describe('Super Agent boundaries', () => {
  it('separates private rooms, work and life while keeping the current audience', async () => {
    const { requestContext } = await import('./superRuntime.js');
    const s = setup(),
      names = Object.keys(s.profiles);
    for (const slug of names) reserve(s, slug, 'life', now, 0, 0, zero, 1);
    record(s, 'xyra', names, { kind: 'chat', to: ['aria', 'recita'], text: 'group-only' }, now + 1, 'social');
    record(s, 'recita', names, { kind: 'chat', to: ['aria'], text: 'private-only' }, now + 2, 'social');
    record(s, 'aria', [], { kind: 'journal', text: 'work-only', plan: 'work plan' }, now + 3, 'work');
    const input = requestContext(s, 'aria', ['recita', 'xyra'], 'social');
    expect(JSON.parse(input).replyTo).toEqual(['recita']);
    expect(input).toContain('private-only');
    expect(input).not.toMatch(/work-only|work plan|group-only/);
    expect(requestContext(s, 'aria', [], 'life')).not.toMatch(/work-only|work plan|group-only|private-only/);
    expect(requestContext(s, 'aria', [], 'work')).toContain('work plan');
  });
  it('keeps a zero allocation inactive and includes Muse heartbeat costs in personal caps', () => {
    const s = setup();
    updatePreferences(s, 'muse', { enabled: true, social: true, cap: 500, life: 0, socialShare: 100 });
    expect(choose(s, ['aria', 'muse'], now).map((x) => x.lane)).toEqual(['social', 'social']);
    expect(reserve(s, 'muse', 'social', now, 0, 0, { billable: 490, gross: 600 }, 11)).toBeUndefined();
    updatePreferences(s, 'aria', { autonomy: 'work', focus: 'only work' });
    expect(choose(s, ['aria', 'muse'], now)).toEqual([]);
  });
  it('keeps a proposed task and a share local until the owner acts', () => {
    const s = setup();
    updatePreferences(s, 'aria', { share: true, focus: 'optics' });
    reserve(s, 'aria', 'life', now, 0, 0, zero, 1);
    expect(record(s, 'aria', [], { kind: 'post', text: 'a post' }, now)?.kind).toBe('draft');
    expect(record(s, 'aria', [], { kind: 'proposal', text: 'a task' }, now, 'work')?.kind).toBe('proposal');
    expect(s.entries.every((e) => !visible(e, 'recita'))).toBe(true);
  });
});

it('follows a local rename without handing permissions or private messages to a replacement', async () => {
  const { mkdirSync, renameSync } = await import('node:fs');
  const { bindIdentity, reconcileIdentities } = await import('./superAgent.js');
  const root = mkdtempSync(join(tmpdir(), 'identity-'));
  try {
    const s = initial();
    mkdirSync(join(root, 'alice'));
    updatePreferences(s, 'alice', { enabled: true, share: true, autoShare: true });
    bindIdentity(s, 'alice', root);
    reserve(s, 'alice', 'life', now, 0, 0, zero, 30);
    record(s, 'alice', [], { kind: 'post', text: 'original' }, now);
    renameSync(join(root, 'alice'), join(root, 'renamed'));
    mkdirSync(join(root, 'alice'));
    reconcileIdentities(s, root);
    expect(s.profiles.alice).toBeUndefined();
    expect(s.profiles.renamed.autoShare).toBe(true);
    expect(s.entries[0].from).toBe('renamed');
    expect(s.charges[0].slug).toBe('renamed');
    rmSync(join(root, 'renamed'), { recursive: true });
    mkdirSync(join(root, 'renamed'));
    reconcileIdentities(s, root);
    expect(s.profiles.renamed).toBeUndefined();
    expect(visible(s.entries[0], 'renamed')).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { control, activityPage } from './superAgent.js';
import { sources, newResearch, completeReading, extractObservation, publicFinding } from './superReading.js';
import { conversation, changeRoom, connect, permitted } from './superRooms.js';

describe('super agent evidence and boundaries', () => {
  it('rejects ambiguous grants before persisting settings', () => {
    for (const bad of [
      'http://example.org',
      'https://u:p@example.org/',
      'https://example.org/?private=1',
      'https://example.org/#private',
      'https://localhost',
    ])
      expect(() => sources(bad)).toThrow();
    expect(sources('https://example.org\nhttps://example.org/')).toEqual(['https://example.org/']);
  });
  it('requires a verbatim quote and separates private notes from public material', () => {
    const g = newResearch('https://example.org/x https://example.org/y');
    const page = extractObservation(
      g.sources[0],
      '<html><body><article>' + 'A real experiment. '.repeat(20) + '</article></body></html>',
      true,
      false,
    );
    g.phase = 'reading';
    expect(completeReading(g, page, { note: 'invented', quote: 'another document' })).toBe(false);
    expect(g.notes).toHaveLength(0);
    g.phase = 'reading';
    expect(
      completeReading(g, page, {
        note: 'private annotation',
        quote: 'A real experiment.',
        nextQuestion: 'private comparison',
      }),
    ).toBe(true);
    expect(JSON.stringify(publicFinding(g))).not.toContain('private annotation');
    expect(g.question).toBe('private comparison');
    expect(JSON.stringify(publicFinding(g))).not.toContain('private comparison');
    expect(g.cursor).toBe(1);
    expect(g.phase).toBe('queued');
    expect(completeReading(g, page, { note: 'duplicate', quote: 'A real experiment.' })).toBe(false);
    expect(() => extractObservation(g.sources[0], '', true, false)).toThrow();
  });
  it('invalidates queued skill requests on per-agent and global revocation', async () => {
    const { authorizationStamp } = await import('./superRuntime.js');
    const { setSkillDisabled } = await import('../skills/availability.js');
    const old = process.env.TANGU_HOME;
    const dir = mkdtempSync(join(tmpdir(), 'super-auth-'));
    try {
      process.env.TANGU_HOME = dir;
      const a = authorizationStamp('aria', true),
        b = authorizationStamp('recita', true);
      await setSkillDisabled('inherited', 'web-research', true, 'aria');
      expect(authorizationStamp('aria', true)).not.toBe(a);
      expect(authorizationStamp('recita', true)).toBe(b);
      await setSkillDisabled('user', 'web-research', true);
      expect(authorizationStamp('recita', true)).not.toBe(b);
      expect(() => authorizationStamp('../invalid', true)).toThrow();
    } finally {
      if (old === undefined) delete process.env.TANGU_HOME;
      else process.env.TANGU_HOME = old;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('limits unattended skill use to the selected tool and skill intersection', async () => {
    const { canUseResearchSkill } = await import('./superRuntime.js');
    expect(canUseResearchSkill({})).toBe(false);
    expect(
      canUseResearchSkill({ enabledSkillIds: ['local:web-research'], toolsMode: 'deny', toolsList: ['use_skill'] }),
    ).toBe(false);
    expect(canUseResearchSkill({ enabledSkillIds: [] })).toBe(false);
    expect(canUseResearchSkill({ toolsStrict: true })).toBe(false);
    expect(canUseResearchSkill({ toolsMode: 'deny', toolsList: ['use_skill'] })).toBe(false);
    expect(canUseResearchSkill({ toolsMode: 'allow', toolsList: ['web_fetch'] })).toBe(false);
    expect(
      canUseResearchSkill({ toolsMode: 'allow', toolsList: ['use_skill'], enabledSkillIds: ['local:web-research'] }),
    ).toBe(true);
  });
  it('cancels outstanding grants on source change and preserves a paused checkpoint', () => {
    const s = setup();
    updatePreferences(s, 'aria', { reading: 'https://example.org/', share: true });
    updatePreferences(s, 'aria', { shareFindings: true });
    control(s, 'aria', 'pause');
    const copy = JSON.parse(JSON.stringify(s));
    expect(copy.minds.aria.goal.phase).toBe('paused');
    control(copy, 'aria', 'resume');
    expect(copy.minds.aria.goal.phase).toBe('queued');
    updatePreferences(copy, 'aria', { reading: 'https://example.org/next' });
    expect(copy.profiles.aria.shareFindings).toBe(false);
    expect(copy.minds.aria.goal.id).not.toBe(s.minds.aria.goal?.id);
  });
  it('keeps same-member groups separate and prevents deliveries after leaving', () => {
    const s = setup(),
      peers = ['recita', 'xyra'];
    for (const slug of Object.keys(s.profiles)) reserve(s, slug, 'life', now, 0, 0, zero, 1);
    const rooms = ['A', 'B'].map((t) => connect(s, 'aria', peers, t, 'group', now)!);
    for (const room of rooms) {
      for (const name of peers) changeRoom(s, name, room.id, 'accept');
      expect(
        record(s, 'aria', peers, { kind: 'chat', roomId: room.id, text: room.title, to: peers }, now, 'social')?.roomId,
      ).toBe(room.id);
    }
    const context = conversation(s, 'recita', ['aria', 'xyra']);
    expect(context.inbox).toHaveLength(1);
    changeRoom(s, 'recita', rooms[0].id, 'leave');
    rooms[0].result = 'late result';
    expect(roomsFor(s, 'recita')?.some((r) => r.id === rooms[0].id)).toBe(false);
    expect(conversation(s, 'recita', ['aria', 'xyra']).roomId).toBe(rooms[1].id);
    changeRoom(s, 'recita', rooms[1].id, 'mute');
    expect(conversation(s, 'recita', ['aria', 'xyra']).inbox).toHaveLength(0);
    expect(() => changeRoom(s, 'unknown', rooms[0].id, 'accept')).toThrow();
  });
  it('requires mutual friendship, honours refusal and records one actual contribution', () => {
    const s = setup();
    for (const slug of Object.keys(s.profiles)) reserve(s, slug, 'life', now, 0, 0, zero, 1);
    const friend = connect(s, 'aria', ['recita'], 'poetry', 'friend', now)!;
    expect(friend.status).toBe('waiting');
    changeRoom(s, 'recita', friend.id, 'accept');
    expect(conversation(s, 'aria', ['recita']).friends).toContain('recita');
    const declined = connect(s, 'aria', ['xyra'], 'compare', 'project', now)!;
    changeRoom(s, 'xyra', declined.id, 'decline');
    expect(connect(s, 'aria', ['xyra'], 'compare again', 'project', now)).toBeUndefined();
    const project = connect(s, 'aria', ['recita'], 'review', 'project', now)!;
    changeRoom(s, 'recita', project.id, 'accept');
    const msg = { kind: 'chat', roomId: project.id, text: 'actual result', to: ['aria'] };
    expect(record(s, 'recita', ['aria'], msg, now, 'social')).toBeTruthy();
    expect(project.result).toBe(msg.text);
    expect(record(s, 'recita', ['aria'], { ...msg, text: 'again' }, now + 1, 'social')).toBeUndefined();
    changeRoom(s, 'aria', friend.id, 'block');
    expect(permitted(s, 'recita', 'aria')).toBe(false);
  });
  it('retains owner-scoped paged history beyond the activity window', () => {
    const s = setup();
    const first = { id: 'first', text: 'old', at: now, from: 'aria', to: ['recita'], kind: 'chat' as const };
    s.entries = Array.from({ length: 2050 }, (_, i) => ({ ...first, id: String(i) }));
    reserve(s, 'aria', 'life', now, 0, 0, zero, 1);
    record(s, 'aria', [], { kind: 'journal', text: 'new' }, now + 1);
    expect(activityPage(s, 'recita', '100').entries.at(-1)?.id).toBe('0');
    expect(activityPage(s, 'xyra').entries).toEqual([]);
    expect(() => activityPage(s, 'xyra', '100')).toThrow();
  });
  it('keeps undelivered DM digest rows through the activity trim', () => {
    const s = setup();
    const first = { id: 'first', text: 'old', at: now, from: 'aria', to: [], kind: 'journal' as const };
    s.entries = Array.from({ length: 2050 }, (_, i) => ({ ...first, id: String(i) }));
    s.entries[0] = { ...first, id: 'held', kind: 'dm' as any, notify: 'pending' };
    s.entries[1] = { ...first, id: 'claimed', kind: 'dm' as any, notify: 'claimed', batch: 'b' };
    s.entries[2] = { ...first, id: 'sent', kind: 'dm' as any, notify: 'sent' };
    reserve(s, 'aria', 'life', now, 0, 0, zero, 1);
    record(s, 'aria', [], { kind: 'journal', text: 'new' }, now + 1);
    const ids = new Set(s.entries.map((e) => e.id));
    expect(ids.has('held')).toBe(true);
    expect(ids.has('claimed')).toBe(true);
    expect(ids.has('sent')).toBe(false);
  });
  it('bounds the undelivered digest rows kept outside the window (newest first)', () => {
    const s = setup();
    const first = { id: 'first', text: 'old', at: now, from: 'aria', to: [], kind: 'dm' as any, notify: 'pending' as const };
    s.entries = Array.from({ length: 2000 + UNDELIVERED_KEEP + 50 }, (_, i) => ({ ...first, id: String(i) }));
    reserve(s, 'aria', 'life', now, 0, 0, zero, 1);
    record(s, 'aria', [], { kind: 'journal', text: 'new' }, now + 1);
    const ids = new Set(s.entries.map((e) => e.id));
    expect(s.entries.length).toBe(2000 + UNDELIVERED_KEEP);
    expect(ids.has('0')).toBe(false); // oldest undelivered goes first
    expect(ids.has(String(UNDELIVERED_KEEP + 50))).toBe(true);
  });
  it('requires repeat evidence and supports undo with freeze', () => {
    const s = setup();
    reserve(s, 'aria', 'life', now, 0, 0, zero, 1);
    const log = (text: string) => record(s, 'aria', [], { kind: 'journal', interest: 'painting', text }, now);
    log('one');
    log('one');
    expect(s.minds.aria.interest).toBe('');
    log('two');
    expect(s.minds.aria.interest).toBe('painting');
    control(s, 'aria', 'undo');
    log('three');
    log('four');
    expect(s.minds.aria.interest).toBe('');
    expect(s.minds.aria.growth?.[0].reverted).toBe(true);
  });
});

import { admitMuse, settle } from './superBudget.js';
it('keeps missing receipts through a restart and settles a late reply only once', () => {
  const s = setup();
  const id = admitMuse(s, now, 0, 1000, zero, 600, 'demo', 'cycle')!;
  expect(id).toBeTruthy();
  expect(reserve(s, 'aria', 'work', now, 0, 1000, zero, 101)).toBeUndefined();
  const next = JSON.parse(JSON.stringify(s));
  settle(next, id);
  expect(admitMuse(next, now, 0, 1000, zero, 101, 'demo', 'keepalive')).toBeUndefined();
  settle(next, id, { prompt_tokens: 500, cached_tokens: 490, completion_tokens: 2 });
  settle(next, id, { prompt_tokens: 100 });
  expect(usage(next, 0).total).toBe(12);
  expect(admitMuse(next, now, 0, 1000, zero, 688, 'demo', 'keepalive')).toBeTruthy();
  expect(reserve(next, 'aria', 'work', now, 0, 1000, zero, 1)).toBeUndefined();
});

import { projectScope, projectEvents, readProject } from './superProject.js';
import { digest, roomsFor } from './superAgent.js';
import { symlinkSync } from 'node:fs';
it('coalesces saves in an exact vault grant and rejects other notes, stale revisions and links', () => {
  const root = mkdtempSync(join(tmpdir(), 'super-project-'));
  try {
    const file = join(root, 'A.md');
    writeFileSync(file, 'one');
    const s = setup();
    for (const slug of ['aria', 'recita']) {
      updatePreferences(s, slug, { project: 'A.md', autonomy: 'work' });
      s.minds[slug].scope = projectScope(root, 'A.md').scope;
    }
    const first = projectScope(root, 'A.md');
    writeFileSync(file, 'two');
    writeFileSync(file, 'final');
    writeFileSync(join(root, 'B.md'), 'private');
    expect(() => readProject(root, 'A.md', first.scope, first.stamp)).toThrow();
    symlinkSync(file, join(root, 'C.md'));
    for (const bad of ['../A.md', 'C.md', '.secret.md']) expect(() => projectScope(root, bad)).toThrow();
    const names = ['aria', 'recita'];
    expect(projectEvents(s, names, root, Date.now()).size).toBe(0);
    const later = Date.now() + 30000;
    const batch = projectEvents(s, names, root, later);
    expect(batch.size).toBe(1);
    const eligible = projectEvents(s, names, root, later, true);
    expect(eligible.get('recita')).toBe(eligible.get('aria'));
    s.minds.aria.retryAfter = later + 1000;
    expect(choose(s, names, later, eligible)[0].slug).toBe('recita');
    delete s.minds.aria.retryAfter;
    expect(readProject(root, 'A.md', first.scope, batch.get('aria')!)).toBe('final');
    expect(choose(s, names, later, batch)).toHaveLength(1);
    const entry = record(s, 'aria', [], { text: 'summary' }, later, 'work')!;
    entry.event = batch.get('aria');
    entry.notify = 'pending';
    expect(projectEvents(s, names, root, later, true).size).toBe(0);
    updatePreferences(s, 'recita', { reviewSkill: 'local:code-review' });
    const key = projectEvents(s, names, root, later).get('recita')!;
    expect(readProject(root, 'A.md', first.scope, key, '', 'local:code-review')).toBe('final');
    expect(() => readProject(root, 'A.md', first.scope, key)).toThrow();
    updatePreferences(s, 'recita', { focus: 'Compare revisions', reviewSkill: '' });
    expect([...projectEvents(s, names, root, later).keys()]).toEqual(['recita']);
    entry.notify = 'claimed';
    entry.batch = 'receipt';
    expect(digest(JSON.parse(JSON.stringify(s)), names, later)).toHaveLength(1);
    entry.notify = 'pending';
    expect(digest(s, names, later)).toEqual([]);
    expect(digest(s, names, later + 86400000)).toEqual([entry]);
    updatePreferences(s, 'aria', { project: '' });
    expect(digest(s, names, later + 86400000)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { validReading, relatedDocuments } from './superReading.js';
describe('Super Agent opt-in work', () => {
  const start = 'https://example.org/guides/moon.html';
  const page = extractObservation(
    start,
    'The Moon is an astronomical body. '.repeat(5) +
      '[facts](facts.md) [bad](../bad.md) [another](https://example.com/guides/more.md) [self](moon.html) [api](logout) [hidden](more.md?user=2) [escape](%2e%2e/evil.md) [bad](https://u@example.org/guides/more.md)',
    false,
    false,
  );
  it('lets a worker pick one static sibling, never a model-supplied address', () => {
    const s = setup();
    updatePreferences(s, 'aria', { reading: start });
    updatePreferences(s, 'aria', { discover: true, exchange: true, share: true, shareFindings: true });
    expect(s.profiles.aria.exchange || s.profiles.aria.shareFindings).toBe(false);
    const g = s.minds.aria.goal!;
    expect(relatedDocuments(g, page, start)).toEqual(['https://example.org/guides/facts.md']);
    g.phase = 'reading';
    expect(completeReading(g, page, { note: 'Test', quote: 'The Moon', related: 0 }, start)).toBe(true);
    expect(g.phase).toBe('queued');
    expect(g.sources).toHaveLength(2);
    expect(relatedDocuments(g, page, start)).toEqual([]);
    expect(validReading(g, start, true)).toBe(true);
    expect(validReading(g, start, false)).toBe(false);
    const tampered = structuredClone(g);
    tampered.sources[1] = tampered.discovered![0] = 'https://example.org/guides/unknown.html';
    expect(validReading(tampered, start, true)).toBe(false);
    const html = extractObservation(
      start,
      '<p>' + 'A guide. '.repeat(30) + '</p><a href="facts.md">Read this</a>',
      true,
      false,
    );
    expect(relatedDocuments(newResearch(start), html, start)).toEqual(['https://example.org/guides/facts.md']);
    updatePreferences(s, 'aria', { discover: false });
    expect(g.sources).toEqual([start]);
    expect(g.phase).toBe('stopped');
    for (const related of [0, 1, -1, 'https://untrusted.org']) {
      const g = newResearch(start);
      g.phase = 'reading';
      completeReading(g, page, { note: 'Test', quote: 'The Moon', related }, related === 0 ? undefined : start);
      expect(g.sources).toHaveLength(1);
    }
  });
  it('shares only mutually authorized public evidence after project acceptance', () => {
    const s = setup();
    for (const name of ['aria', 'recita']) {
      updatePreferences(s, name, { reading: start });
      updatePreferences(s, name, { exchange: true });
      const g = s.minds[name].goal!;
      g.phase = 'reading';
      completeReading(g, page, { note: 'PRIVATE', quote: 'The Moon' });
    }
    const room = connect(s, 'aria', ['recita'], 'check sources', 'project', now)!;
    const view = () => conversation(s, 'recita', ['aria']);
    expect(JSON.stringify(view())).not.toContain('The Moon');
    changeRoom(s, 'recita', room.id, 'accept');
    expect(view().evidence?.length).toBe(2);
    expect(JSON.stringify(view())).not.toMatch(/PRIVATE|guides/);
    updatePreferences(s, 'aria', { exchange: false });
    expect(view().evidence).toBeUndefined();
  });
  it('checks updated criteria after pause and restart without discarding completed evidence', () => {
    const s = setup();
    updatePreferences(s, 'aria', { reading: start, criterion: 'old' });
    control(s, 'aria', 'pause');
    updatePreferences(s, 'aria', { criterion: 'Moon' });
    const saved = JSON.parse(JSON.stringify(s));
    expect(saved.minds.aria.goal.phase).toBe('paused');
    const g = saved.minds.aria.goal;
    const result = { quote: 'The Moon', note: 'Compare' };
    for (const satisfied of [false, true]) {
      saved.minds.aria.last = now;
      control(saved, 'aria', 'resume');
      expect(choose(saved, ['aria'], now + 1)[0].lane).toBe('work');
      g.phase = 'reading';
      expect(
        completeReading(
          g,
          page,
          { ...result, satisfied: true, note: satisfied ? 'The Moon' : 'Unrelated' },
          undefined,
          saved.profiles.aria.criterion,
        ),
      ).toBe(satisfied);
      expect(g.cursor).toBe(Number(satisfied));
    }
    expect(g.acceptedCriterion).toBe('Moon');
  });
  it('coalesces a prefix only while in flight and expires shared cooldowns', async () => {
    const { coolChannel, naturalPlan } = await import('./superAgent.js');
    const s = setup();
    s.charges.push({
      id: 'one',
      slug: 'aria',
      lane: 'work',
      tokens: 800,
      gross: 800,
      at: now,
      group: 'first',
      pending: true,
    });
    expect(naturalPlan(s, 'first', now).occupied).toBe(true);
    expect(naturalPlan(s, 'other', now).occupied).toBe(false);
    expect(naturalPlan(s, 'first', now + 1).occupied).toBe(false);
    Object.assign(s.charges[0], { pending: false, cached: 100 });
    expect(naturalPlan(s, 'first', now)).toMatchObject({ hits: 1, occupied: false });
    const end = coolChannel(s, 'first', now);
    expect(s.cooldowns?.first).toBe(now + 1800000);
    coolChannel(s, 'other', end);
    expect(s.cooldowns?.first).toBeUndefined();
  });
  it('offers only valid social actions for the current stage', async () => {
    const { socialInstruction } = await import('./superRuntime.js');
    const s = setup();
    const prompt = (actor: string, peer: string) => socialInstruction(conversation(s, actor, [peer]));
    expect(prompt('aria', 'recita')).not.toMatch(/project|accept|journal/);
    reserve(s, 'aria', 'social', now, 0, 1000000, zero, 500);
    record(s, 'aria', ['recita'], { kind: 'chat', to: ['recita'], text: 'Hi' }, now, 'social');
    expect(prompt('aria', 'recita')).toContain('"kind":"project"');
    const joint = connect(s, 'aria', ['recita'], 'Moon', 'project', now + 1)!;
    expect(prompt('recita', 'aria')).toContain('"kind":"accept"');
    expect(prompt('recita', 'aria')).not.toContain('"kind":"chat"');
    changeRoom(s, 'recita', joint.id, 'accept');
    expect(prompt('recita', 'aria')).toContain('actual work');
    expect(prompt('recita', 'aria')).not.toContain('"kind":"accept"');
  });
  it('remembers a two-person project across days only in the same pair and stops on block', () => {
    const s = setup();
    const dm = connect(s, 'aria', ['recita'], '', 'direct', now)!;
    changeRoom(s, 'aria', dm.id, 'follow');
    expect(conversation(s, 'aria', ['recita']).following).toEqual(['recita']);
    expect(conversation(s, 'recita', ['aria']).following).toEqual([]);
    const joint = connect(s, 'aria', ['recita'], 'Moon', 'project', now)!;
    changeRoom(s, 'recita', joint.id, 'accept');
    reserve(s, 'recita', 'social', now, 0, 1000000, zero, 500);
    const post = record(
      s,
      'recita',
      ['aria'],
      { kind: 'chat', to: ['aria'], roomId: joint.id, text: 'Joint result' },
      now + 1,
      'social',
    );
    expect(post).toBeTruthy();
    expect(joint.status).toBe('done');
    const restored = JSON.parse(JSON.stringify(s));
    record(
      restored,
      'recita',
      ['aria'],
      { kind: 'chat', to: ['aria'], roomId: dm.id, text: 'What about yesterday?' },
      now + 86400000,
      'social',
    );
    expect(conversation(restored, 'aria', ['recita']).shared).toEqual([{ title: 'Moon', at: now }]);
    expect(JSON.stringify(conversation(restored, 'xyra', ['aria', 'recita']))).not.toContain('Moon');
    changeRoom(restored, 'aria', dm.id, 'block');
    expect(conversation(restored, 'aria', ['recita']).peers).toEqual([]);
  });
  it('distinguishes an expired session and quota exhaustion from rate limiting without saving raw errors', async () => {
    const { LlmError } = await import('../core/types.js');
    const { providerHold, logFailure, coolChannel } = await import('./superAgent.js');
    expect(providerHold(new LlmError(400, 'invalid rate_limit parameter'))).toBeUndefined();
    const s = setup();
    updatePreferences(s, 'aria', { reading: start });
    const id = reserve(s, 'aria', 'work', now, 0, 1000000, zero, 500);
    const charge = s.charges.find((c) => c.id === id)!;
    charge.pending = true;
    const error = new LlmError(401, 'FIXTURE_PRIVATE_PROVIDER_DATA');
    expect(logFailure(charge, error, 300)).toBe('auth');
    expect(JSON.stringify(s)).not.toContain('FIXTURE_PRIVATE_PROVIDER_DATA');
    expect(charge).toMatchObject({ failure: 'auth', elapsedMs: 300, pending: true, tokens: 500 });
    s.minds.aria.continuation = 'work';
    coolChannel(s, 'old', now);
    updatePreferences(s, 'aria', { model: 'another-provider/other' });
    expect(choose(s, ['aria'], now + 1000)[0].lane).toBe('work');
    expect(s.cooldowns?.old).toBeGreaterThan(now + 1000);
    expect(s.cooldowns?.other).toBeUndefined();
    expect(providerHold(new LlmError(401, 'private provider message'))).toBe('auth');
    expect(providerHold(new LlmError(402, 'payment required'))).toBe('quota');
    expect(providerHold(new LlmError(502, 'Rate limit reached'))).toBe('rate');
    expect(providerHold(new LlmError(400, 'invalid parameter'))).toBeUndefined();
  });
  it('keeps a queued task asleep during provider cooldown', () => {
    const s = setup();
    updatePreferences(s, 'aria', { reading: start });
    const m = s.minds.aria;
    m.continuation = 'work';
    m.retryAfter = now + 1800000;
    expect(choose(s, ['aria'], now)).toEqual([]);
    expect(choose(s, ['aria'], m.retryAfter)[0].lane).toBe('work');
    expect(() => updatePreferences(s, 'aria', { reviewSkill: 'local:git-workflow' })).toThrow();
  });
});

import { overview, planRepeat, portableProfile, control } from './superAgent.js';
describe('shared dashboard and scoped recurrence', () => {
  it('requires an explicit locally routed model and cannot override Muse billing', async () => {
    const { localEndpoint } = await import('./superRuntime.js');
    expect(localEndpoint('http://127.0.0.1:11434/v1')).toBe(true);
    expect(localEndpoint('http://localhost.example.org/v1')).toBe(false);
    expect(localEndpoint('https://example.org/')).toBe(false);
    const s = setup();
    expect(() => updatePreferences(s, 'aria', { localOnly: true })).toThrow();
    expect(() => updatePreferences(s, 'muse', { model: 'test', localOnly: true })).toThrow();
    updatePreferences(s, 'aria', { model: 'test', localOnly: true });
    expect(s.profiles.aria.localOnly).toBe(true);
  });
  it('excludes pending reservations and legacy costs from rate projections but reserves both', () => {
    const s = setup();
    updatePreferences(s, 'aria', { cap: 100 });
    s.charges = [
      { id: '1', at: now, slug: 'aria', lane: 'life', tokens: 30, gross: 120, cached: 100 },
      { id: '2', at: now, slug: 'aria', lane: 'work', tokens: 45, gross: 45, pending: true },
      { id: '3', at: now - 7 * 3600000, slug: 'aria', lane: 'work', tokens: 55, gross: 55 },
    ];
    const report = overview(
      s,
      { enabled: false, modelId: '', maxTokensPerWindow: 200, tokenBudgetWindowHours: 5 },
      now,
      20,
    );
    expect(report.remaining).toBe(105);
    expect(report.agents.find((a) => a.slug === 'aria')).toMatchObject({
      status: 'request',
      left: 25,
      pending: 45,
      used: 30,
      cached: 100,
      projected: 150,
    });
    expect(report.agents.find((a) => a.slug === 'muse')).toMatchObject({ status: 'off', used: 20 });
  });
  it('rechecks the exact grant, never carries recurring consent across a change or stop', () => {
    const s = setup();
    updatePreferences(s, 'aria', { reading: 'https://example.com/', repeatHours: 6 });
    expect(s.profiles.aria.repeatHours).toBe(0);
    updatePreferences(s, 'aria', { repeatHours: 6 });
    const g = s.minds.aria.goal!;
    g.phase = 'done';
    g.notes.push({ observation: { at: now } } as (typeof g.notes)[number]);
    expect(planRepeat(s, 'aria', now + 6 * 3600000 - 1)).toBeUndefined();
    expect(s.minds.aria.goal?.id).toBe(g.id);
    const due = now + 6 * 3600000;
    const next = planRepeat(s, 'aria', due);
    expect(next?.id).not.toBe(g.id);
    expect(next?.sources).toEqual(g.sources);
    expect(choose(s, ['aria'], due)[0].lane).toBe('work');
    expect(reserve(s, 'aria', 'work', due, now, 100, zero, 200)).toBeUndefined();
    expect(s.minds.aria.goal).toBe(g);
    expect(s.minds.aria.goal?.sources).toEqual(g.sources);
    control(s, 'aria', 'stop');
    expect(s.profiles.aria.repeatHours).toBe(0);
    updatePreferences(s, 'aria', { repeatHours: 6 });
    updatePreferences(s, 'aria', { reading: 'https://example.org/' });
    expect(s.profiles.aria.repeatHours).toBe(0);
    expect(portableProfile(s.profiles.aria)).toEqual({
      version: 1,
      enabled: false,
      pace: 120,
      autonomy: 'independent',
      freezeGrowth: false,
      cap: 0,
    });
  });
});

describe('workspace flags and channel cooldown display', () => {
  const cfg = { enabled: false, modelId: '', maxTokensPerWindow: 100000, tokenBudgetWindowHours: 5 };
  it('uses the actual Muse switch and only returns slugs', async () => {
    const { enabledSuperAgents } = await import('./superAgent.js');
    const s = initial();
    expect(enabledSuperAgents(s, true)).toEqual(['muse']);
    updatePreferences(s, 'muse', { enabled: true });
    updatePreferences(s, 'aria', { enabled: true, focus: 'private' });
    updatePreferences(s, 'xyra', { enabled: false });
    expect(enabledSuperAgents(s, false)).toEqual(['aria']);
  });
  it('shares the deadline across model IDs, follows a changed route and expires without writing peer errors', async () => {
    const { withChannelHolds, coolChannel, mind } = await import('./superAgent.js');
    const s = setup();
    for (const slug of Object.keys(s.profiles)) updatePreferences(s, slug, { model: slug });
    const until = coolChannel(s, 'common', now);
    s.minds.aria = { ...mind(s, 'aria'), holdUntil: until, skip: 'rate' };
    const before = JSON.stringify(s);
    const routes = async (id: string) => id === 'xyra' ? 'other' : 'common';
    const report = overview(await withChannelHolds(s, cfg, now, routes), cfg, now);
    expect(report.agents.filter(a => a.status === 'hold').map(a => [a.slug,a.wake])).toEqual([['aria',until],['recita',until]]);
    const moved = await withChannelHolds(s, cfg, now, async () => 'other');
    expect(moved.minds.aria.skip).toBeUndefined();
    expect(overview(moved, cfg, now).agents.some(a => a.status === 'hold')).toBe(false);
    const expired = await withChannelHolds(s, cfg, until, routes);
    expect(overview(expired, cfg, until).agents.some(a => a.status === 'hold')).toBe(false);
    expect(JSON.stringify(s)).toBe(before);
  });
});

it('keeps ordinary Muse heartbeats independent of shared holds and rejects other local protocols', async () => {
  const { withChannelHolds, coolChannel, participatesInSuper } = await import('./superAgent.js');
  const { usableLocalRoute } = await import('./superRuntime.js');
  const { DIRECT_MARK, PROTOCOL_MARK } = await import('../llm/openaiCompat.js');
  const s = initial();
  const cfg = { enabled: true, modelId: 'same', maxTokensPerWindow: 100000, tokenBudgetWindowHours: 5 };
  coolChannel(s, 'common', now);
  const report = async () => overview(await withChannelHolds(s, cfg, now, async () => 'common'), cfg, now);
  // Default grants are on, so a Muse with its main switch on joins the shared scheduler.
  updatePreferences(s, 'muse', { enabled: true });
  expect(participatesInSuper(s, 'muse', true)).toBe(true);
  expect((await report()).agents[0].status).toBe('hold');
  // With both grants turned off and nothing else set, it stays an ordinary heartbeat.
  updatePreferences(s, 'muse', { social: false, share: false });
  expect(participatesInSuper(s, 'muse', true)).toBe(false);
  expect((await report()).agents[0].status).not.toBe('hold');
  updatePreferences(s, 'muse', { focus: 'review' });
  expect((await report()).agents[0].status).toBe('hold');
  const local = (protocol: string) => usableLocalRoute({
    model: { [DIRECT_MARK]: true, [PROTOCOL_MARK]: protocol }, baseUrl: 'http://localhost:11434/v1'
  } as unknown as Parameters<typeof usableLocalRoute>[0]);
  expect(local('openai')).toBe(true);
  expect(local('openai-responses')).toBe(false);
});

import { snapshot, mind } from './superAgent.js';
describe('Super Agent notification and budget recovery', () => {
  const hour = 3600000;
  const cfg = { enabled: true, modelId: '', maxTokensPerWindow: 1000, tokenBudgetWindowHours: 5 };
  it('selects a sender after deduplication, respecting the global quiet hour and claimed retries', () => {
    const s = setup();
    const names = Object.keys(s.profiles);
    for (const slug of names) s.minds[slug] = mind(s, slug);
    const first = record(s, 'aria', [], { kind: 'dm', text: 'Ready?' }, now - 5 * hour)!;
    first.notify = 'sent';
    first.delivered = now - 2 * hour;
    const duplicate = record(s, 'recita', [], { kind: 'dm', text: 'Ready?' }, now - 3 * hour)!;
    const next = record(s, 'xyra', [], { kind: 'dm', text: 'Approve this?' }, now - hour)!;
    expect(digest(s, names, now)).toEqual([next]);
    first.delivered = now - 100;
    expect(digest(s, names, now)).toEqual([]);
    duplicate.notify = 'claimed';
    duplicate.batch = 'existing';
    expect(digest(s, names, now)).toEqual([duplicate]);
  });
  it('drops stale refusals when the rolling window releases the cap', () => {
    const s = setup();
    const at = Date.now();
    updatePreferences(s, 'aria', { cap: 400 });
    s.minds.aria = { ...mind(s, 'aria'), skip: 'budget' };
    s.charges.push({ id: 'q', slug: 'aria', lane: 'work', at, tokens: 400, gross: 400 });
    const row = (time: number) => overview(s, cfg, time).agents.find((a) => a.slug === 'aria')!;
    expect(row(at + 5 * hour).status).toBe('limit');
    expect(row(at + 5 * hour + 1)).toMatchObject({ left: 400, status: 'idle' });
    s.charges.length = 0;
    expect(snapshot('aria', cfg, undefined, 0, s).skip).toBeUndefined();
  });
  it('rechecks category limits without consuming a second reservation', () => {
    const s = setup();
    s.charges.push({ id: 'q', slug: 'xyra', lane: 'work', at: now, tokens: 600, gross: 600 });
    s.minds.aria = { ...mind(s, 'aria'), skip: 'budget', denied: { lane: 'work', estimate: 120 } };
    const row = (time: number) => overview(s, cfg, time).agents.find((a) => a.slug === 'aria')!;
    expect(row(now + 10)).toMatchObject({ left: 400, status: 'limit' });
    expect(row(now + 5 * hour + 1)).toMatchObject({ left: 1000, status: 'idle' });
    expect(s.charges).toHaveLength(1);
  });
  it('preserves a real denial across Muse cap changes and an empty window', () => {
    const s = setup();
    const prefs = { enabled: true, model: 'demo', focus: 'review' };
    updatePreferences(s, 'muse', prefs);
    s.minds.muse = { ...mind(s, 'muse'), skip: 'budget', denied: { lane: 'work', estimate: 800 } };
    updatePreferences(s, 'muse', { enabled: true, model: 'demo', cap: 650 });
    const status = (total: number) =>
      overview(s, { ...cfg, maxTokensPerWindow: total }, now + 6 * hour).agents[0].status;
    expect(status(2000)).toBe('limit');
    updatePreferences(s, 'muse', { ...prefs, cap: 900 });
    expect(status(1000)).toBe('limit');
    expect(status(2000)).toBe('idle');
  });
  it('separates live, unconfirmed and failed reservations, then reconciles once or ages out', () => {
    const s = setup();
    const at = Date.now();
    const id = admitMuse(s, at, 0, 1000, zero, 200, 'demo', 'cycle')!;
    const report = (time: number) => overview(s, cfg, time).agents.find((a) => a.slug === 'muse')!;
    expect(report(at)).toMatchObject({ pending: 200, unconfirmed: 0, status: 'request' });
    expect(report(at + 90000)).toMatchObject({ pending: 200, unconfirmed: 200, status: 'idle' });
    settle(s, id);
    expect(snapshot('muse', cfg, undefined, 0, s).ledger[0]).toMatchObject({ reservation: 'unknown' });
    settle(s, id, undefined, true);
    expect(snapshot('muse', cfg, undefined, 0, s).ledger[0]).toMatchObject({
      reservation: 'failed',
      expiresAt: at + 5 * hour + 1,
    });
    expect(report(at)).toMatchObject({ pending: 200, unconfirmed: 200, status: 'idle', used: 0 });
    expect(report(at + 5 * hour + 1)).toMatchObject({ pending: 0, unconfirmed: 0, left: 1000 });
    settle(s, id, { prompt_tokens: 80, cached_tokens: 60, completion_tokens: 3 });
    settle(s, id, { prompt_tokens: 500 });
    expect(report(at)).toMatchObject({ pending: 0, unconfirmed: 0, used: 23 });
  });
});

describe('social and share default on', () => {
  const store = (profiles: Record<string, Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ version: 1, profiles, minds: {}, entries: [], charges: [], life: 15, social: 15, ...extra }, null, 2);
  const onDisk = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const withDir = (fn: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'super-grants-'));
    try { fn(dir); } finally { rmSync(dir, { force: true, recursive: true }); }
  };
  it('gives new profiles both grants', () => {
    const s = initial();
    updatePreferences(s, 'aria', { enabled: true });
    expect(s.profiles.aria).toMatchObject({ social: true, share: true, feedRead: false, autoShare: false, exchange: false });
  });
  it('switches stored grants on once and keeps a later opt-out', () => withDir((dir) => {
    const file = join(dir, 'state.json');
    const aria = { enabled: true, social: false, share: false, feedRead: false, autoShare: false, exchange: false, pace: 60, autonomy: 'guided', cap: 7 };
    writeFileSync(file, store({ aria, recita: { enabled: false, social: false, share: false } }));
    expect(state(undefined, file).profiles.aria).toMatchObject({ ...aria, social: true, share: true });
    const disk = onDisk(file);
    expect(disk.migrations).toEqual({ socialShareDefaultOn: 1 });
    expect(disk.profiles.aria).toMatchObject({ ...aria, social: true, share: true });
    expect(disk.profiles.recita).toMatchObject({ enabled: false, social: true, share: true });
    state((s) => updatePreferences(s, 'aria', { social: false, share: false }), file);
    for (let i = 0; i < 2; i++) expect(state(undefined, file).profiles.aria).toMatchObject({ social: false, share: false });
    expect(onDisk(file).profiles.aria).toMatchObject({ social: false, share: false, enabled: true, pace: 60 });
  }));
  it('never switches on what a grant was holding back', () => withDir((dir) => {
    const file = join(dir, 'state.json');
    writeFileSync(file, store({
      // No feedRead key: the legacy rule must use the grants from before the migration.
      quiet: { enabled: true, social: false, share: true, autoShare: true },
      legacy: { enabled: true, social: true, share: true, autoShare: true },
      gated: {
        enabled: true, social: false, share: false, feedRead: true, exchange: true,
        autoShare: true, shareFindings: true, reading: 'https://example.org/',
      },
      reader: { enabled: true, social: true, share: false, feedRead: true, exchange: true, reading: 'https://example.org/' },
      // Grants missing from the file were off under the old defaults.
      sparse: { enabled: true, feedRead: true, exchange: true, autoShare: true, shareFindings: true, reading: 'https://example.org/' },
    }));
    const s = state(undefined, file);
    // The same conditions the runtime checks before each ability.
    const live = (slug: string) => {
      const p = s.profiles[slug];
      return {
        feed: p.social && p.feedRead && p.autonomy !== 'work',
        exchange: p.social && p.exchange,
        autoPost: p.share && p.autoShare && p.autonomy !== 'work',
        findings: p.share && p.shareFindings,
      };
    };
    expect(s.profiles.gated).toMatchObject({ social: true, share: true });
    expect(live('gated')).toEqual({ feed: false, exchange: false, autoPost: false, findings: false });
    expect(choose(s, ['gated'], now).map((x) => x.lane)).not.toContain('social');
    expect(s.profiles.sparse).toMatchObject({ social: true, share: true });
    expect(live('sparse')).toEqual({ feed: false, exchange: false, autoPost: false, findings: false });
    expect(choose(s, ['sparse'], now).map((x) => x.lane)).not.toContain('social');
    expect(live('quiet')).toEqual({ feed: false, exchange: false, autoPost: true, findings: false });
    expect(live('legacy')).toMatchObject({ feed: true, autoPost: true });
    expect(live('reader')).toEqual({ feed: true, exchange: true, autoPost: false, findings: false });
    expect(onDisk(file).profiles.gated).toMatchObject({ feedRead: false, exchange: false, autoShare: false, shareFindings: false });
    expect(state(undefined, file).profiles.quiet.feedRead).toBe(false);
  }));
  it('hands out the stored grants when the migration cannot be saved', () => withDir((dir) => {
    const file = join(dir, 'state.json');
    const old = store({ aria: { enabled: true, social: false, share: false } });
    writeFileSync(file, old);
    // A directory where the backup goes makes the commit fail after the lock is taken.
    mkdirSync(join(configBackupDir(file), 'state.json.bak'), { recursive: true });
    const s = state(undefined, file);
    expect(s.profiles.aria).toMatchObject({ social: false, share: false });
    expect(s.migrations).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe(old);
    rmSync(configBackupDir(file), { recursive: true });
    expect(state(undefined, file).profiles.aria).toMatchObject({ social: true, share: true });
  }));
  it('migrates before saving an edit to a restored backup', () => withDir((dir) => {
    const file = join(dir, 'state.json');
    mkdirSync(configBackupDir(file), { recursive: true });
    writeFileSync(join(configBackupDir(file), 'state.json.bak'), store({
      aria: { enabled: true, social: false, share: false },
      recita: { enabled: true, social: false, share: false },
    }));
    writeFileSync(file, 'broken');
    state((s) => updatePreferences(s, 'aria', { social: false, share: false }), file);
    expect(onDisk(file)).toMatchObject({
      migrations: { socialShareDefaultOn: 1 },
      profiles: { aria: { social: false, share: false }, recita: { social: true, share: true } },
    });
    for (let i = 0; i < 2; i++) expect(state(undefined, file).profiles.aria).toMatchObject({ social: false, share: false });
  }));
  it('migrates each account store on its own', () => withDir((dir) => {
    const a = join(dir, 'a', 'state.json'), b = join(dir, 'b', 'state.json');
    for (const f of [a, b]) state(() => {}, f);
    const old = store({ aria: { enabled: true, social: false, share: false } });
    writeFileSync(a, old);
    writeFileSync(b, old);
    expect(state(undefined, a).profiles.aria.social).toBe(true);
    expect(readFileSync(b, 'utf8')).toBe(old);
    expect(state(undefined, b).profiles.aria.share).toBe(true);
    expect(onDisk(b).migrations).toEqual({ socialShareDefaultOn: 1 });
  }));
  it('marks a new or empty store without touching values', () => withDir((dir) => {
    const fresh = join(dir, 'fresh.json'), empty = join(dir, 'empty.json');
    state(undefined, fresh);
    expect(() => readFileSync(fresh)).toThrow();
    state((s) => updatePreferences(s, 'aria', { enabled: true, social: false }), fresh);
    expect(onDisk(fresh)).toMatchObject({ migrations: { socialShareDefaultOn: 1 }, profiles: { aria: { social: false, share: true } } });
    expect(state(undefined, fresh).profiles.aria.social).toBe(false);
    writeFileSync(empty, store({}));
    state(undefined, empty);
    expect(onDisk(empty)).toMatchObject({ profiles: {}, migrations: { socialShareDefaultOn: 1 } });
  }));
  it('neither writes nor marks a store it cannot read', () => withDir((dir) => {
    const broken = join(dir, 'broken.json'), future = join(dir, 'future.json');
    writeFileSync(broken, 'broken');
    expect(() => state(undefined, broken)).toThrow();
    expect(readFileSync(broken, 'utf8')).toBe('broken');
    const next = store({ aria: { enabled: true, social: false, share: false } }, { version: 2 });
    writeFileSync(future, next);
    expect(() => state(undefined, future)).toThrow();
    expect(readFileSync(future, 'utf8')).toBe(next);
  }));
  it('rejects malformed profiles or markers and takes only the number 1 as done', () => withDir((dir) => {
    const off = { aria: { enabled: true, social: false, share: false } };
    for (const [name, extra] of [
      ['profiles', { profiles: true }],
      ['minds', { minds: true }],
      ['marks-string', { migrations: 'done' }],
      ['marks-array', { migrations: [1] }],
    ] as const) {
      const file = join(dir, name + '.json'), raw = store(off, extra);
      writeFileSync(file, raw);
      expect(() => state(undefined, file)).toThrow();
      expect(readFileSync(file, 'utf8')).toBe(raw);
    }
    for (const mark of ['1', true, 2]) {
      const file = join(dir, 'mark-' + String(mark) + '.json');
      writeFileSync(file, store(off, { migrations: { socialShareDefaultOn: mark } }));
      expect(state(undefined, file).profiles.aria).toMatchObject({ social: true, share: true });
      expect(onDisk(file).migrations.socialShareDefaultOn).toBe(1);
    }
  }));
});

describe('Muse follows its background switch', () => {
  const muse = { enabled: true, modelId: '', maxTokensPerWindow: 100000, tokenBudgetWindowHours: 5 };
  const withAgents = (fn: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'super-muse-'));
    mkdirSync(join(root, 'muse'));
    try { fn(root); } finally { rmSync(root, { force: true, recursive: true }); }
  };
  const shown = (s: ReturnType<typeof initial>) => snapshot('muse', muse, undefined, null, s);
  it('gives an untouched Muse a turn and lets it publish, as the page shows', () => withAgents((root) => {
    const s = initial();
    expect(shown(s)).toMatchObject({ enabled: true, autoShare: true });
    expect(participatesInSuper(s, 'muse', true)).toBe(false);
    alignMuse(s, muse, root);
    expect(participatesInSuper(s, 'muse', true)).toBe(true);
    expect(choose(s, ['muse'], now)).toMatchObject([{ slug: 'muse', lane: 'life' }]);
    expect(s.profiles.muse).toMatchObject({ share: true, autoShare: true, feedRead: false, shareFindings: false });
    expect(s.identities?.muse).toBeTruthy();
    expect(museOutOfStep(s, true)).toBe(false);
  }));
  it('does nothing while the background switch is off', () => withAgents((root) => {
    const s = initial();
    alignMuse(s, { enabled: false, modelId: '' }, root);
    expect(s.profiles).toEqual({});
  }));
  it('turns on a stored profile without changing any other saved value', () => withAgents((root) => {
    const s = initial();
    updatePreferences(s, 'muse', { enabled: false, social: false, autoShare: false, pace: 60, cap: 9 });
    alignMuse(s, muse, root);
    expect(s.profiles.muse).toMatchObject({ enabled: true, social: false, autoShare: false, pace: 60, cap: 9 });
  }));
  it('keeps an opt-out saved before the first turn', () => withAgents((root) => {
    const s = initial();
    updatePreferences(s, 'muse', { enabled: true, autoShare: false });
    alignMuse(s, muse, root);
    expect(s.profiles.muse.autoShare).toBe(false);
  }));
  it('never publishes by default once earlier settings moved away with a folder', () => withAgents((root) => {
    for (const moved of ['muse-personal', 'retired-0123456789abcdef0123']) {
      const s = initial();
      updatePreferences(s, moved, { enabled: true });
      alignMuse(s, muse, root);
      expect(s.profiles.muse).toMatchObject({ enabled: true, autoShare: false });
    }
    const s = initial();
    updatePreferences(s, 'muse', { enabled: true });
    delete s.profiles.muse;
    expect(preferencesOf(s, 'muse').autoShare).toBe(false);
  }));
  it('leaves every other agent off by default', () => {
    expect(preferencesOf(initial(), 'aria')).toMatchObject({ enabled: false, autoShare: false });
  });
  it('fails without a Muse folder and stores nothing', () => withAgents((root) => {
    rmSync(join(root, 'muse'), { recursive: true });
    const s = initial();
    expect(() => alignMuse(s, muse, root)).toThrow();
    expect(s.profiles).toEqual({});
  }));
});
