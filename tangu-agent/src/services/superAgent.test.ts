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
  it('offers a single agent a feed turn only under social and auto-share budgets', () => {
    const s = initial();
    const due = () => choose(s, ['aria'], now).map((x) => x.lane);
    updatePreferences(s, 'aria', { enabled: true, social: true, share: true, life: 0 });
    expect(due()).toEqual([]);
    updatePreferences(s, 'aria', { autoShare: true });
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
