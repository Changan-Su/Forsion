import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { utimesSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v211 from './fixtures/personas211.js';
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

const historical = [
  { slug: 'xyra', name: 'Arioso', version: '1.1.0', systemPrompt: v211.ARIOSO_SYSTEM_PROMPT, soul: v211.ARIOSO_SOUL,
    description: 'Quiet warmth and clear judgment, with memory of what matters to you' },
  { slug: 'aria', name: 'Aria', version: '1.0.0', systemPrompt: v211.ARIA_SYSTEM_PROMPT, soul: v211.ARIA_SOUL,
    description: 'Emotional insight, expressive writing, and imaginative collaboration' },
  { slug: 'recita', name: 'Recita', version: '1.0.0', systemPrompt: v211.RECITA_SYSTEM_PROMPT, soul: v211.RECITA_SOUL,
    description: 'Critical thinking, grounded decisions, and practical next steps' },
];

function seedHistorical(bilingual: boolean, edited?: string) {
  for (const old of historical) {
    const dir = join(home, 'agents', old.slug);
    mkdirSync(dir, { recursive: true });
    const stock = registry.builtinAgentDef(old.slug)!;
    const prompt = bilingual ? old.systemPrompt.replace(/^You are (Tangu Arioso|Aria|Recita), /, 'You are ')
      .replace('Your name draws on recitative', 'Your manner draws on recitative') : old.systemPrompt;
    const def = { ...stock, ...old, nameZh: bilingual ? stock.nameZh : undefined, nameEn: bilingual ? stock.nameEn : undefined,
      systemPrompt: prompt + (edited === old.slug ? '!' : ''), model: 'chosen', approvalMode: 'readonly' as const, avatar: 'avatar.jpg' };
    writeFileSync(join(dir, 'config.toml'), registry.serializeAgentConfig(def));
    writeFileSync(join(dir, 'SOUL.md'), old.soul);
    if (old.slug !== 'recita') {
      mkdirSync(join(dir, 'Library'));
      writeFileSync(join(dir, 'Library', 'avatar.jpg'), readFileSync(new URL(`../src/agents/legacyPortraits/${old.slug}.jpg`, import.meta.url)));
    }
    writeFileSync(join(dir, 'MEMORY.md'), 'memory');
  }
  writeFileSync(join(home, 'agents', '.seeded-personas-v1'), 'installed');
}

describe('automatic updates from historical presets', { timeout: 30_000 }, () => {
  it.each([false, true])('updates untouched agents once without asking (bilingual names %s)', async bilingual => {
    seedHistorical(bilingual);
    for (let launch = 0; launch < 2; launch++) {
      if (launch === 0) await registry.listAgents();
      else await restart();
      const { personaPlan } = await import('../src/agents/personaMigration.js');
      expect(await personaPlan()).toBeNull();
      for (const { slug } of historical) {
        const { systemPrompt, soul, description, version } = registry.builtinAgentDef(slug)!;
        expect(await registry.getAgent(slug)).toMatchObject({ systemPrompt, soul, description, version,
          model: 'chosen', approvalMode: 'readonly' });
        expect((await registry.readAgentAvatar(slug))?.mimeType).toBe('image/webp');
        expect(readFileSync(join(home, 'agents', slug, 'MEMORY.md'), 'utf8')).toBe('memory');
        expect(existsSync(join(home, 'agents', slug + '-personal'))).toBe(false);
      }
    }
  });

  it('keeps the refreshed portrait after a later edit, including a virtual original', async () => {
    seedHistorical(true);
    await registry.listAgents();
    for (const {slug} of historical) {
      const dir = join(home, 'agents', slug);
      expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toContain('avatar = "builtin-avatar.webp"');
      writeFileSync(join(dir, 'SOUL.md'), 'Later edit');
    }
    await restart();
    for (const {slug} of historical) expect((await registry.readAgentAvatar(slug))?.mimeType).toBe('image/webp');
  });

  it('pins the current photo after an older engine already updated the texts alone', async () => {
    seedHistorical(true);
    for (const {slug} of historical) {
      const stock = registry.builtinAgentDef(slug)!;
      const dir = join(home, 'agents', slug);
      writeFileSync(join(dir, 'config.toml'), registry.serializeAgentConfig({...stock, avatar:'avatar.jpg'}));
      writeFileSync(join(dir, 'SOUL.md'), stock.soul!);
    }
    await registry.listAgents();
    for (const {slug} of historical) {
      expect((await registry.getAgent(slug))?.avatar).toBe('builtin-avatar.webp');
      writeFileSync(join(home, 'agents', slug, 'SOUL.md'), 'My later edit');
    }
    await restart();
    for (const {slug} of historical) expect((await registry.readAgentAvatar(slug))?.mimeType).toBe('image/webp');
  });

  it('does not switch to an unrelated file occupying the reserved name', async () => {
    seedHistorical(true);
    const dir = join(home, 'agents', 'aria');
    const file = join(dir, 'Library', 'builtin-avatar.webp');
    writeFileSync(file, 'unrelated');
    const config = readFileSync(join(dir,'config.toml'), 'utf8');
    await registry.listAgents();
    expect((await registry.readAgentAvatar('aria'))?.mimeType).toBe('image/jpeg');
    expect(readFileSync(join(dir,'config.toml'), 'utf8')).toBe(config);
    expect(readFileSync(file, 'utf8')).toBe('unrelated');
  });

  it.each(historical)('asks only for $slug after a one-character edit', async old => {
    seedHistorical(false, old.slug);
    await registry.listAgents();
    const { personaPlan } = await import('../src/agents/personaMigration.js');
    expect((await personaPlan())?.items).toMatchObject([{ slug: old.slug, changed: ['systemPrompt'] }]);
    expect(await registry.getAgent(old.slug)).toMatchObject({ systemPrompt: old.systemPrompt + '!', soul: old.soul });
    const jpeg = readFileSync(new URL(`../src/agents/legacyPortraits/${old.slug}.jpg`, import.meta.url));
    for (let launch = 0; launch < 2; launch++) {
      if (launch) await restart();
      const avatar = await registry.readAgentAvatar(old.slug);
      expect(avatar?.mimeType).toBe('image/jpeg');
      expect(avatar?.data.equals(jpeg)).toBe(true);
    }
  });
});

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

  it('preserves an explicit upload even when it is identical to the former default', async () => {
    const original = readFileSync(new URL('../src/agents/legacyPortraits/aria.jpg', import.meta.url));
    await registry.listAgents();
    expect(await registry.saveAgentAvatar('aria', original.toString('base64'), 'image/jpeg')).toBe('avatar.jpeg');
    await restart();
    expect((await registry.readAgentAvatar('aria'))?.data.equals(original)).toBe(true);
    const { personaPlan } = await import('../src/agents/personaMigration.js');
    expect((await personaPlan())?.items).toMatchObject([{ slug:'aria', changed:['avatar'] }]);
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

  it('keeps a customized legacy Muse blank until confirmation without rewriting it', async () => {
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
    expect((await registry.getAgent('muse'))?.avatar).toBeUndefined();
    expect((await registry.getAgent('muse'))?.legacyMusePortrait).toBe(true);
    expect(await registry.readAgentAvatar('muse')).toBeNull();
    expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toBe(raw);
    await registry.deleteAgentAvatar('muse');
    await restart();
    expect((await registry.getAgent('muse'))?.legacyMusePortrait).toBeUndefined();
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
