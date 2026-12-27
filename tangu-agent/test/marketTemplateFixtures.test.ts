/**
 * 共用夹具(服务端「商店收」的那一组,原样拷自 market 服务的 fixtures/automation-templates/valid):
 * 每一份都要能经引擎的 template-draft 打开(没默认值的参数给齐)。打不开 = 两边的格式对不上,改的是实现,不是夹具。
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { draftCheckValue, draftMarketTemplate, marketTemplate, setTemplateEngineHost, type TemplateEnv } from '../src/plugins/automationTemplates.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'market-templates');
const files = readdirSync(DIR).filter((f) => f.endsWith('.json')).sort();
const SAMPLE: Record<string, string | number> = { db: 'Fixtures/Table.db', file: 'Fixtures/a.md', folder: 'Fixtures', number: 1, agent: 'helper' };
const env: TemplateEnv = { vaultPath: '/vault-fixture', toolOk: () => true };

beforeAll(() => { setTemplateEngineHost({ plugins: () => [], automationSafeTools: () => [] }); });

describe('商店收的共用模板夹具', () => {
  it('夹具在', () => { expect(files.length).toBeGreaterThan(0); });
  for (const f of files) {
    it(`${f} 能经 template-draft 打开`, () => {
      const raw = JSON.parse(readFileSync(path.join(DIR, f), 'utf8'));
      const tpl = (raw.template ?? raw) as Record<string, unknown>;
      const m = marketTemplate(tpl);
      expect(m.ok ? '' : m.error).toBe('');
      if (!m.ok) return;
      const params = Object.fromEntries((m.tpl.params ?? []).filter((p) => p.default === undefined)
        .map((p) => [p.key, p.type === 'text' ? draftCheckValue(m.tpl.rule, p) : SAMPLE[p.type]]));
      const r = draftMarketTemplate(tpl, params, { kind: 'market', itemId: 'fixture-item', version: '1.0.0' }, 'en', env);
      expect(r.ok ? '' : `${r.error}: ${r.detail ?? ''}`).toBe('');
      if (r.ok) expect(r.missing).toEqual([]);
    });
  }
});
