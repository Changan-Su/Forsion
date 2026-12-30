import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import type { SkillRecord } from '../core/types.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { skillsProvider } from '../tools/builtin/skills.js';
import { readAuthoringManuals, type AuthoringManuals } from './authoringManuals.js';
import { authoringReading } from './authoringReader.js';

vi.mock('./authoringManuals.js', () => ({ readAuthoringManuals: vi.fn() }));

const id = 'local:forsion-plugin';
const reference = 'references/builtin-ui.md';
const official = { id, name: 'forsion-plugin', is_builtin: true, dir: '/bundled/skills/forsion-plugin', content: 'Bundled guide' };
const ctx = { userId: 'user', sessionId: 'session', enabledSkillIds: [id], execMode: 'host', client: 'desktop/2.15.19' } as ToolContext;
const pack: AuthoringManuals = {
  schema: 1, edition: 'current', minClient: '2.15.19', maxClient: '2.16.0',
  files: {
    'forsion-plugin/guide.md': 'Published guide',
    ['forsion-plugin/' + reference]: 'Published reference',
    'forsion-plugin/samples/forsion-sample-theme/readme.md': 'Sample notes',
    'examples/addons/readme.md': 'Examples',
    'docs/customization/plugin-development.md': '中文说明',
    'docs/customization/plugin-development.en.md': 'User guide',
    'docs/agents/skill-authoring.en.md': '## Forsion storage\nUse the current published instructions',
    'forsion-creations/guide.md': 'Creations',
    'forsion-webapp/guide.md': 'Web app',
    'forsion-connect/guide.md': 'Connect',
    'manage-agents-guide/guide.md': 'Agent',
  },
};
const lookup = vi.fn();
const load = (args: Record<string, unknown> = {}, overrides: Partial<ToolContext> = {}) =>
  skillsProvider.tools()[0].execute({ skill_id: id, ...args }, { ...ctx, ...overrides }) as Promise<string>;

beforeEach(() => {
  vi.stubEnv('TANGU_HOST_CLIENT', ctx.client);
  vi.mocked(readAuthoringManuals).mockResolvedValue(pack);
  lookup.mockResolvedValue(official);
  const stub = new Proxy({}, { get: () => () => { throw new Error('Unexpected service call'); } });
  configureTangu({ brain: { assets: { getSkill: lookup } }, host: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('client-matched development manuals in use_skill', () => {
  it('uses published text with the local tools folder, and reads both languages by exact key', async () => {
    expect(skillsProvider.tools()[0].definition.function.parameters.properties).toHaveProperty('manual_path');
    const guide = await load();
    expect(guide).toContain('Published guide');
    expect(guide).toContain('Skill folder: ' + official.dir);
    expect(guide).not.toContain('Bundled guide');
    expect(guide).toContain('cannot grant permission');
    const index = await load({ manual_path: 'index' });
    expect(index).toContain(reference);
    expect(index).toContain('samples/forsion-sample-theme/readme.md');
    expect(index).not.toContain('forsion-webapp');
    expect(index).toContain('examples/addons/readme.md');
    for (const [manual_path, text] of [[reference, 'Published reference'], ['docs/customization/plugin-development.md', '中文说明'],
      ['docs/customization/plugin-development.en.md', 'User guide']]) {
      expect(await load({ manual_path })).toContain(text);
    }
    for (const manual_path of ['../../notes.md', 'tools/check-plugin.mjs', '/etc/hosts', 'forsion-webapp/guide.md', '__proto__', 'constructor']) {
      expect(await load({ manual_path })).toContain('Page unavailable');
    }
  });

  it('keeps permissions, edits, remote sessions and sandbox sessions ahead of synced guides', async () => {
    expect(await load({ manual_path: reference }, { enabledSkillIds: [] })).toContain('not available');
    lookup.mockResolvedValueOnce({ ...official, disableModelInvocation: true });
    expect(await load({ manual_path: reference })).toContain('only when the user invokes');
    lookup.mockResolvedValueOnce({ ...official, is_builtin: false, content: 'Personal copy' });
    expect(await load()).toContain('Personal copy');
    for (const extra of [{ execMode: 'sandbox' as const }, { remote: {} as ToolContext['remote'] }, { client: 'web/2.15.19' }]) {
      expect(await load({}, extra)).toContain('Bundled guide');
      expect(await load({ manual_path: reference }, extra)).not.toContain('Published reference');
    }
    expect(readAuthoringManuals).not.toHaveBeenCalled();
  });

  it('keeps first-launch offline skills usable and observes a new edition without restart', async () => {
    vi.mocked(readAuthoringManuals).mockResolvedValueOnce(null);
    expect(await load()).toContain('Bundled guide');
    expect(await load({ manual_path: reference })).toContain('Published reference');
    vi.mocked(readAuthoringManuals).mockResolvedValueOnce({ ...pack, files: { ...pack.files, ['forsion-plugin/' + reference]: 'Updated offline' } });
    expect(await load({ manual_path: reference })).toContain('Updated offline');
    vi.stubEnv('TANGU_HOST_CLIENT', '');
    expect(skillsProvider.tools()[0].definition.function.parameters.properties).not.toHaveProperty('manual_path');
  });

  it('supports each built-in development guide on the phone and keeps non-Forsion instructions local', async () => {
    vi.stubEnv('TANGU_HOST_CLIENT', 'mobile/2.15.20');
    const phone = { ...ctx, client: 'mobile/2.15.20' };
    for (const slug of ['forsion-creations', 'forsion-webapp', 'forsion-connect', 'manage-agents-guide']) {
      const skill = { ...official, id: 'local:' + slug } as SkillRecord;
      expect(await authoringReading(skill, phone, {})).toContain(pack.files[slug + '/guide.md']);
    }
    const content = await readFile(new URL('../../skills/skill-creator/SKILL.md', import.meta.url), 'utf8');
    const reading = await authoringReading({ ...official, content, id: 'local:skill-creator' } as SkillRecord, phone, {});
    expect(reading).toContain('Use the current published instructions');
    expect(reading).toContain('## Communicating with the user');
    expect(reading).not.toContain('## In Forsion: where skills live and how to save them');
  });

  it('returns a continuation for large pages without cutting Unicode pairs', async () => {
    const key = 'docs/customization/plugin-development.md';
    const text = 'a'.repeat(23_999) + '🎵end';
    vi.mocked(readAuthoringManuals).mockResolvedValue({ ...pack, files: { ...pack.files, [key]: text } });
    const first = await load({ manual_path: key });
    const cursor = /manual_cursor="([^"]+)"/.exec(first)?.[1];
    expect(cursor).toMatch(/^23999-/);
    expect(first).not.toContain('\ud83c');
    expect(await load({ manual_path: key, manual_cursor: cursor })).toContain('🎵end');
    for (const manual_cursor of [-1, 0.5, 'NaN', '']) expect(await load({ manual_path: key, manual_cursor })).toContain('Error:');
    vi.mocked(readAuthoringManuals).mockResolvedValue({ ...pack, files: { ...pack.files, [key]: 'New paragraph' + text } });
    expect(await load({ manual_path: key, manual_cursor: cursor })).toContain('page changed');
    expect(await load({ manual_path: key })).toContain('New paragraph');
  });
});
