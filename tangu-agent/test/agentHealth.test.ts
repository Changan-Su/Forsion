import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectAgentHealth } from '../src/agents/agentHealth.js';
import { builtinAgentDef, serializeAgentConfig } from '../src/agents/agentRegistry.js';
import { builtinAgentAvatar, legacyAgentAvatar } from '../src/agents/builtinAvatars.js';
import { PUBLIC_AGENT_SLUG_RE } from '../src/contracts/agentHealth.js';

const prevHome = process.env.TANGU_HOME;
let home: string;
let agents: string;

const current = builtinAgentAvatar('xyra')!.data;

function agent(slug: string, toml: string, files: Record<string, Buffer | string> = {}) {
  const dir = join(agents, slug);
  mkdirSync(join(dir, 'Library'), { recursive: true });
  writeFileSync(join(dir, 'config.toml'), toml);
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tangu-health-'));
  process.env.TANGU_HOME = home;
  agents = join(home, 'agents');
  mkdirSync(agents, { recursive: true });
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prevHome;
});

describe('collectAgentHealth', () => {
  it('reports a finished migration whose default is a personal copy, with only public slugs', async () => {
    agent('xyra', 'name = "Arioso"\navatar = "builtin-avatar.webp"\n');
    agent('xyra-personal', 'name = "Arioso (personal)"\navatar = "avatar.png"\n', { 'Library/avatar.png': Buffer.from('my own picture') });
    agent('my-secret-friend', 'name = "Secret"\n');
    agent('broken-one', 'name = = nope');
    mkdirSync(join(agents, 'historian-abc123'), { recursive: true });
    mkdirSync(join(agents, '.persona-backup-11111111-2222-3333-4444-555555555555'));
    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ order: ['my-secret-friend'], defaultSlug: 'xyra-personal' }));
    writeFileSync(join(agents, '.persona-v2'), JSON.stringify({ version: 2, items: [{ slug: 'xyra', id: 'xyra-personal' }, { slug: 'aria', id: 'aria' }, { slug: 'recita', id: 'my-recita' }] }));
    agent('my-recita', 'name = "Mine"\n');
    agent('aria-personal-42', 'name = "Aria Personal 42"\n'); // a custom agent whose name happens to look like a copy

    const r = await collectAgentHealth(new Date('2026-12-19T00:00:00Z'));
    expect(r).toMatchObject({
      v: 1, dir: 'ok', meta: 'ok',
      defaultAgent: { slug: 'xyra-personal', role: 'personal-copy', target: 'exists', explicit: true, config: 'ok', portrait: 'custom' },
      migration: {
        marker: 'done', journal: 'none', backups: 1,
        choices: [{ slug: 'xyra', mode: 'personal', id: 'xyra-personal' }, { slug: 'aria', mode: 'direct', id: 'aria' }, { slug: 'recita', mode: 'personal', id: null }],
      },
      custom: { total: 3, configBad: 1, portraitBad: 0, unknown: 0 },
    });
    expect(r.agents).toEqual([
      { slug: null, role: 'personal-copy', config: 'ok', portrait: 'none' }, // my-recita: user-named copy, name stays home
      { slug: 'xyra', role: 'builtin', config: 'ok', portrait: 'builtin-new' }, // virtual stock reference, no file
      { slug: 'xyra-personal', role: 'personal-copy', config: 'ok', portrait: 'custom' },
    ]);
    const text = JSON.stringify(r);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('my-recita');
    expect(text).not.toContain('broken');
    expect(text).not.toContain('historian');
    expect(text).not.toContain('aria-personal-42');
  });

  it('classifies portraits the way the UI shows them', async () => {
    agent('aria', 'avatar = "builtin-avatar.webp"\n', { 'Library/builtin-avatar.webp': current });
    agent('aria-personal', 'avatar = "builtin-avatar.webp"\n', { 'Library/builtin-avatar.webp': current });
    agent('recita-personal', 'avatar = "avatar.jpg"\n'); // copy pointing at a stock name without the file
    agent('muse', 'created_by = "system"\n');
    agent('coding', 'name = "Coding"\n', { '.avatar-removed': 'x' });
    writeFileSync(join(agents, '.persona-v2'), JSON.stringify({ version: 2, items: [{ slug: 'aria', id: 'aria-personal' }, { slug: 'recita', id: 'recita-personal' }] }));
    const r = await collectAgentHealth();
    const by = Object.fromEntries(r.agents.map((a) => [a.slug, a.portrait]));
    expect(by).toEqual({ aria: 'builtin-new', 'aria-personal': 'builtin-new', 'recita-personal': 'file-missing', muse: 'none', coding: 'removed' });
  });

  it('reports the old portrait until the matching persona is in use', async () => {
    const jpeg = (await legacyAgentAvatar('aria'))!.data;
    for (const edited of [true, false]) {
      for (const slug of ['aria', 'xyra', 'muse']) {
        const stock = builtinAgentDef(slug)!;
        agent(slug, serializeAgentConfig({ ...stock, avatar: slug === 'muse' ? undefined : 'avatar.jpg' }), {
          'SOUL.md': edited ? 'Custom soul' : stock.soul!,
          ...(slug === 'aria' ? { 'Library/avatar.jpg': jpeg } : {}),
        });
      }
      const report = await collectAgentHealth();
      expect(Object.fromEntries(report.agents.map(a => [a.slug, a.portrait]))).toEqual(edited
        ? { aria: 'legacy-stock', xyra: 'legacy-stock', muse: 'none' }
        : { aria: 'builtin-new', xyra: 'builtin-new', muse: 'builtin-new' });
    }
  });

  it('reports a default that points nowhere, without falling back like the registry does', async () => {
    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ defaultSlug: 'gone-agent' }));
    let r = await collectAgentHealth();
    expect(r.defaultAgent).toEqual({ slug: null, role: 'custom', target: 'dir-missing', explicit: true, config: 'unknown', portrait: 'unknown' });

    // a user-named default with a broken config is visible without its name
    agent('my-friend', 'name = = nope');
    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ defaultSlug: 'my-friend' }));
    r = await collectAgentHealth();
    expect(r.defaultAgent).toEqual({ slug: null, role: 'custom', target: 'exists', explicit: true, config: 'unparsable', portrait: 'unknown' });

    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ defaultSlug: null }));
    r = await collectAgentHealth();
    expect(r.defaultAgent).toMatchObject({ explicit: true, target: 'invalid' });

    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ defaultSlug: 'writing-polish' }));
    r = await collectAgentHealth();
    expect(r.defaultAgent).toMatchObject({ slug: 'writing-polish', target: 'retired' });

    writeFileSync(join(agents, '.meta.json'), JSON.stringify({ defaultSlug: '../etc' }));
    r = await collectAgentHealth();
    expect(r.defaultAgent).toMatchObject({ slug: null, target: 'invalid' });

    writeFileSync(join(agents, '.meta.json'), '{ broken');
    r = await collectAgentHealth();
    expect(r.meta).toBe('unparsable');
    expect(r.defaultAgent.target).toBe('unknown');
  });

  it('uses the shipped default when nothing was chosen', async () => {
    agent('xyra', 'name = "Arioso"\n');
    const r = await collectAgentHealth();
    expect(r.meta).toBe('absent');
    expect(r.defaultAgent).toEqual({ slug: 'xyra', role: 'builtin', target: 'exists', explicit: false, config: 'ok', portrait: 'none' });
    expect(r.migration.marker).toBe('absent');
  });

  it('sees a migration that stopped half way', async () => {
    const dir = '.persona-backup-11111111-2222-3333-4444-555555555555';
    const journal = { dir, scopes: { xyra: { sessions: [] } }, plan: { resume: true, token: 't', coding: false, taken: [], items: [{ slug: 'xyra', id: 'xyra-personal', memory: true, skills: true, name: 'a', original: 'a', nameEn: 'a', originalEn: 'a' }] } };
    writeFileSync(join(agents, '.persona-migration.json'), JSON.stringify(journal));
    let r = await collectAgentHealth();
    expect(r.migration.journal).toBe('backup-missing');

    mkdirSync(join(agents, dir));
    r = await collectAgentHealth();
    expect(r.migration.journal).toBe('pending-v2');

    writeFileSync(join(agents, '.persona-update-v3.json'), JSON.stringify(journal));
    r = await collectAgentHealth();
    expect(r.migration.journal).toBe('conflicting');

    rmSync(join(agents, '.persona-update-v3.json'));
    writeFileSync(join(agents, '.persona-migration.json'), '{"dir":"elsewhere"}');
    r = await collectAgentHealth();
    expect(r.migration.journal).toBe('invalid');
  });

  it('says unknown, not empty, when the folder cannot be read', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    chmodSync(agents, 0o000);
    try {
      const r = await collectAgentHealth();
      expect(r).toMatchObject({ dir: 'unreadable', dirError: 'EACCES', meta: 'unknown', defaultAgent: { target: 'unknown' }, migration: { marker: 'unknown', journal: 'unknown', backups: null } });
    } finally {
      chmodSync(agents, 0o755);
    }
  });

  it('does not follow linked agent folders or files', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'tangu-health-out-'));
    writeFileSync(join(outside, 'x.toml'), 'name = "x"\n');
    agent('aria', 'name = "Aria"\n');
    rmSync(join(agents, 'aria', 'config.toml'));
    symlinkSync(join(outside, 'x.toml'), join(agents, 'aria', 'config.toml'));
    const r = await collectAgentHealth();
    expect(r.agents).toEqual([{ slug: 'aria', role: 'builtin', config: 'unknown', portrait: 'unknown' }]);
  });

  it('does not read through a linked Library folder, and a file at the agents path is unreadable', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'tangu-health-out-'));
    writeFileSync(join(outside, 'avatar.png'), 'x');
    agent('aria', 'avatar = "avatar.png"\n');
    rmSync(join(agents, 'aria', 'Library'), { recursive: true });
    symlinkSync(outside, join(agents, 'aria', 'Library'));
    let r = await collectAgentHealth();
    expect(r.agents).toEqual([{ slug: 'aria', role: 'builtin', config: 'ok', portrait: 'unreadable' }]);

    rmSync(agents, { recursive: true });
    writeFileSync(agents, 'not a folder');
    r = await collectAgentHealth();
    expect(r).toMatchObject({ dir: 'unreadable', dirError: 'ENOTDIR' });
    rmSync(agents);
    mkdirSync(agents);
  });

  it('does not call a malformed marker a finished migration', async () => {
    for (const bad of [{ items: [] }, { version: 2, items: [{ slug: 'xyra' }] }, { version: 2, items: [{ slug: 'xyra', id: 'a' }, { slug: 'xyra', id: 'b' }] }]) {
      writeFileSync(join(agents, '.persona-v2'), JSON.stringify(bad));
      expect((await collectAgentHealth()).migration.marker).toBe('unparsable');
    }
  });

  it('only lets fixed-shape slugs out', () => {
    for (const ok of ['xyra', 'xyra-personal', 'aria-personal-2', 'dsh', 'writing-polish']) expect(PUBLIC_AGENT_SLUG_RE.test(ok)).toBe(true);
    for (const no of ['christina', 'xyra-personal-x', 'xyra2', 'my-xyra-personal', 'xyra-personal-1234']) expect(PUBLIC_AGENT_SLUG_RE.test(no)).toBe(false);
  });
});
