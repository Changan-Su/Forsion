import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { utimesSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_PERSONAS } from '../src/agents/legacyPersonas.js';

let home: string;
let registry: typeof import('../src/agents/agentRegistry.js');
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-personas-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.resetModules();
  registry = await import('../src/agents/agentRegistry.js');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function writeLegacy(index: number, patch: Record<string, unknown> = {}) {
  const old = LEGACY_PERSONAS[index];
  const def = { ...registry.buildAgentDef(old.slug, null, old as any), ...patch };
  const dir = join(home, 'agents', old.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.toml'), registry.serializeAgentConfig(def));
  writeFileSync(join(dir, 'SOUL.md'), def.soul || '');
  return def;
}

async function restart() {
  vi.resetModules();
  registry = await import('../src/agents/agentRegistry.js');
  return registry.listAgents();
}

describe('built-in roster and non-destructive upgrades', () => {
  it('seeds exactly four agents in order, four portraits, and keeps Arioso as default', async () => {
    const agents = await registry.listAgents();
    expect(agents.map((a) => a.slug)).toEqual(['xyra', 'aria', 'recita', 'muse']);
    expect(agents.map((a) => a.name)).toEqual(['Arioso', 'Aria', 'Recita', 'Muse']);
    expect(registry.readAgentsMeta().defaultSlug).toBe('xyra');
    for (const slug of ['xyra', 'aria', 'recita', 'muse']) {
      const avatar = await registry.readAgentAvatar(slug);
      expect(avatar?.mimeType).toBe('image/webp');
      expect(avatar?.data.toString('ascii', 8, 12)).toBe('WEBP');
      expect(avatar!.data.length).toBeLessThan(100_000);
    }
    expect((await registry.getAgent('muse'))?.createdBy).toBe('system');
    expect((await restart()).map((a) => a.slug)).toEqual(agents.map((a) => a.slug));
  });

  it('upgrades seeded installations without losing memory, logs, or custom settings', async () => {
    const old = writeLegacy(0, { model: 'custom/model', toolsMode: 'deny', toolsList: ['run_command'],
      compaction: { keepRecentTokens: 12000 }, apps: ['tangu'], cloudSync: true });
    for (let i = 1; i < LEGACY_PERSONAS.length; i++) writeLegacy(i);
    writeFileSync(join(home, 'agents', '.seeded'), 'old installation');
    const dir = join(home, 'agents', 'xyra');
    writeFileSync(join(dir, 'MEMORY.md'), 'Keep this memory');
    mkdirSync(join(dir, 'LOG'));
    writeFileSync(join(dir, 'LOG', '2026-09-01.md'), 'Keep this log');
    const agents = await registry.listAgents();
    expect(agents.map((a) => a.slug)).toEqual(['xyra', 'aria', 'recita', 'muse']);
    const arioso = agents[0];
    expect(arioso.systemPrompt).toContain('quiet sensitivity');
    expect(arioso.soul).toContain('A steady presence');
    expect(arioso).toMatchObject({ model: old.model, toolsMode: old.toolsMode, toolsList: old.toolsList,
      compaction: old.compaction, apps: old.apps, cloudSync: true });
    expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe('Keep this memory');
    expect(readFileSync(join(dir, 'LOG', '2026-09-01.md'), 'utf8')).toBe('Keep this log');
    // Retirement is list-only: old sessions can still resolve their agent and its files.
    expect((await registry.getAgent('code-reviewer'))?.systemPrompt).toBe(LEGACY_PERSONAS[2].systemPrompt);
    expect(registry.builtinAgentDef('code-reviewer')).toBeNull();
  });

  it('preserves customized Arioso fields but removes retired identities even with older prompts or custom settings', async () => {
    writeLegacy(0, { name: 'My companion', systemPrompt: 'My instructions', soul: '# My persona' });
    for (let i = 1; i < LEGACY_PERSONAS.length; i++) writeLegacy(i, { systemPrompt: '历史中文提示词', model: 'review-model' });
    writeFileSync(join(home, 'agents', '.meta.json'), JSON.stringify({ order: ['code-reviewer', 'aria'], defaultSlug: 'code-reviewer' }));
    const agents = await registry.listAgents();
    expect(agents.find((a) => a.slug === 'xyra')).toMatchObject({ name: 'My companion', systemPrompt: 'My instructions', soul: '# My persona' });
    expect(agents.map((a) => a.slug).sort()).toEqual(['aria', 'muse', 'recita', 'xyra']);
    expect(registry.readAgentsMeta()).toEqual({ order: ['aria'], defaultSlug: 'xyra' });
    expect(await registry.writeAgentsMeta({ defaultSlug: 'general-assistant', order: ['writing-polish', 'recita'] }))
      .toEqual({ order: ['recita'], defaultSlug: 'xyra' });
    expect((await registry.getAgent('code-reviewer'))?.systemPrompt).toBe('历史中文提示词');
  });

  it('upgrades each original Arioso field independently and recognizes the old Xyra name', async () => {
    writeLegacy(0, { name: 'Tangu Xyra', systemPrompt: LEGACY_PERSONAS[0].systemPrompt.replaceAll('Tangu Arioso', 'Tangu Xyra'), soul: 'My soul' });
    const arioso = (await registry.listAgents())[0];
    expect(arioso.name).toBe('Arioso');
    expect(arioso.systemPrompt).toContain('quiet sensitivity');
    expect(arioso.soul).toBe('My soul');
  });

  it('respects agent deletion, avatar removal, replacement, and preserves configured paths for missing portraits', async () => {
    await registry.listAgents();
    await registry.deleteAgent('aria');
    await registry.deleteAgentAvatar('recita');
    await registry.deleteAgentAvatar('muse');
    await restart();
    expect(await registry.getAgent('aria')).toBeNull();
    expect(await registry.readAgentAvatar('recita')).toBeNull();
    expect(await registry.readAgentAvatar('muse')).toBeNull();
    const custom = Buffer.from('custom-image');
    await registry.saveAgentAvatar('xyra', custom.toString('base64'), 'image/jpeg');
    await registry.saveAgentAvatar('recita', custom.toString('base64'), 'image/png');
    await restart();
    expect((await registry.readAgentAvatar('recita'))?.data).toEqual(custom);
    expect((await registry.readAgentAvatar('xyra'))?.data).toEqual(custom);
    rmSync(join(home, 'agents', 'recita', 'Library', 'avatar.png'));
    await restart();
    expect(await registry.readAgentAvatar('recita')).toBeNull();
    expect((await registry.getAgent('recita'))?.avatar).toBe('avatar.png');
    expect(existsSync(join(home, 'agents', 'recita', '.avatar-removed'))).toBe(false);
  });

  it('shows a default on untouched legacy Muse scaffolds without rewriting them', async () => {
    await registry.listAgents();
    const dir = join(home, 'agents', 'muse');
    const file = join(dir, 'config.toml');
    const original = readFileSync(file, 'utf8').replace(/^avatar = .*\n/m, '');
    writeFileSync(file, original);
    const seeded = new Date(Date.now() - 60000);
    utimesSync(file, seeded, seeded);
    await restart();
    expect((await registry.readAgentAvatar('muse'))?.mimeType).toBe('image/webp');
    expect(readFileSync(file, 'utf8')).toBe(original);
    writeFileSync(join(dir, '.avatar-removed'), 'removed');
    await restart();
    expect(await registry.readAgentAvatar('muse')).toBeNull();
  });

  it('leaves a blank avatar on existing agents that shipped with one; Muse without a removal marker shows the default', async () => {
    await registry.listAgents();
    for (const slug of ['xyra', 'aria', 'recita', 'muse']) {
      const config = join(home, 'agents', slug, 'config.toml');
      writeFileSync(config, readFileSync(config, 'utf8').replace(/^avatar = .*\n/m, ''));
    }
    await restart();
    for (const slug of ['xyra', 'aria', 'recita']) {
      expect((await registry.getAgent(slug))?.avatar).toBeUndefined();
      expect(await registry.readAgentAvatar(slug)).toBeNull();
    }
    expect((await registry.readAgentAvatar('muse'))?.mimeType).toBe('image/webp');
  });

  it('shows the default on a Muse rewritten by older presets, the name migration and a prompt edit, without writing', async () => {
    const dir = join(home, 'agents', 'muse');
    mkdirSync(dir, { recursive: true });
    // Seeded before bilingual names: old description and no avatar key. The
    // one-time name migration prepends name_zh / name_en, and a later settings
    // save appends to the instructions, so config.toml is newer than SOUL.md.
    const raw = [
      'name_zh = "卜算子"', 'name_en = "Muse"', 'name = "Muse"', 'version = "1.0.0"',
      'description = "A quiet background observer that finds worthwhile next steps"',
      'created_by = "system"', 'created_at = "2026-09-06T14:35:46.803Z"',
      "developer_instructions = '''", 'You are Muse.', '', '## Background delivery', "Deliver before maintenance.'''", '',
    ].join('\n');
    writeFileSync(join(dir, 'SOUL.md'), '# Muse\n\nAn older soul.');
    writeFileSync(join(dir, 'config.toml'), raw);
    await restart();
    expect((await registry.getAgent('muse'))?.avatar).toBe('builtin-avatar.webp');
    expect((await registry.readAgentAvatar('muse'))?.mimeType).toBe('image/webp');
    expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toBe(raw);
    await registry.deleteAgentAvatar('muse');
    await restart();
    expect(await registry.readAgentAvatar('muse')).toBeNull();
  });

  it('does not give the Muse default to a user agent that owns the muse slug', async () => {
    const dir = join(home, 'agents', 'muse');
    mkdirSync(dir, { recursive: true });
    const def = registry.buildAgentDef('muse', null, { name: 'My Muse', systemPrompt: 'Custom role', soul: 'Custom soul' });
    writeFileSync(join(dir, 'config.toml'), registry.serializeAgentConfig(def));
    writeFileSync(join(dir, 'SOUL.md'), def.soul!);
    await restart();
    expect((await registry.getAgent('muse'))?.avatar).toBeUndefined();
    expect(await registry.readAgentAvatar('muse')).toBeNull();
  });

  it('preserves an existing user agent using a new built-in slug and user ordering', async () => {
    const dir = join(home, 'agents', 'aria');
    mkdirSync(dir, { recursive: true });
    const def = registry.buildAgentDef('aria', null, { name: 'My Aria', systemPrompt: 'Custom role', soul: 'Custom soul' });
    writeFileSync(join(dir, 'config.toml'), registry.serializeAgentConfig(def));
    writeFileSync(join(dir, 'SOUL.md'), def.soul!);
    await registry.writeAgentsMeta({ order: ['recita', 'aria'], defaultSlug: 'aria' });
    const agents = await registry.listAgents();
    expect(agents.slice(0, 2).map((a) => a.slug)).toEqual(['recita', 'aria']);
    expect(await registry.getAgent('aria')).toMatchObject({ name: 'My Aria', systemPrompt: 'Custom role', soul: 'Custom soul' });
    expect((await registry.getAgent('aria'))?.avatar).toBeUndefined();
    expect(registry.readAgentsMeta().defaultSlug).toBe('aria');
  });
});
