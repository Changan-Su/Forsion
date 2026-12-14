import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { initial, updatePreferences, choose, reserve, record, usage, visible, state } from './superAgent.js';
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
    expect(readProject(root, 'A.md', first.scope, batch.get('aria')!)).toBe('final');
    expect(choose(s, names, later, batch)).toHaveLength(1);
    const entry = record(s, 'aria', [], { text: 'summary' }, later, 'work')!;
    entry.event = batch.get('aria');
    entry.notify = 'pending';
    expect(projectEvents(s, names, root, later).size).toBe(0);
    updatePreferences(s, 'recita', { focus: 'Compare revisions' });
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
