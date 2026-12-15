import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { iuiFormLive } from '../scripts/lib/iui-form-live.mjs';
import { sketchTurnSignalFor } from '../src/tools/builtin/sketch.js';
import { answerTurnSignalFor, ANSWER_FORM_CAPABILITY } from '../src/tools/builtin/answerForm.js';

let OUT;
beforeEach(() => { OUT = mkdtempSync(join(tmpdir(), 'iui-form-')); });
afterEach(() => rmSync(OUT, { recursive: true, force: true }));

async function exercise({ oldOnly = false, change = () => {} } = {}) {
  const sessions = new Map();
  const run = async (session, prompt, timeout, config, client, _approval, _headers, _approveHeaders, opts) => {
    const fresh = opts.clientCapabilities.includes('intelligent-ui-form.v1');
    sessions.set(session, { prompt, fresh, client, config, timeout, opts });
    const name = prompt.includes('勾掉') ? 'intelligent_ui' : prompt.startsWith('Draw') ? 'sketch' : null;
    const ev = {
      done: true, content: 'Answer', statuses: [], modelRequests: name ? 2 : 1,
      usages: [...(name ? [{}, {}] : [{}]), { phase: 'background' }],
      toolCalls: name ? [name] : [],
      toolResults: name ? [{ name, result: name === 'sketch' ? 'HTML card accepted.' : 'Intelligent UI rendered: Plan' }] : [],
    };
    change(ev, { prompt, fresh, name });
    return ev;
  };
  const result = await iuiFormLive({ run, OUT, oldOnly });
  const { rows } = JSON.parse(readFileSync(join(OUT, 'iuiform-evidence.json'), 'utf8'));
  return { result, sessions, rows };
}

describe('iuiform live scoring', () => {
  it('pairs five questions in independent sessions, varying only the form capability', async () => {
    const { result, sessions, rows } = await exercise();
    expect(result.ok).toBe(true);
    expect(sessions.size).toBe(10);
    expect(rows.map(r => r.expected)).toEqual(['text', 'text', 'text', 'native', 'html']);
    for (const row of rows) {
      const t = { message: row.prompt, visuals: 'auto', nativeUi: true, html: true, computed: true, data: true };
      const signal = answerTurnSignalFor(t, [ANSWER_FORM_CAPABILITY]);
      if (row.expected === 'text') expect(signal?.section).toContain('Do not call any card tool.');
      else expect(signal).toEqual(sketchTurnSignalFor(row.prompt, 'auto', true, true, true, true));
      const pair = [...sessions.values()].filter(s => s.prompt === row.prompt);
      const old = pair.find(s => !s.fresh);
      expect(pair.find(s => s.fresh)).toEqual({ ...old, fresh: true,
        opts: { ...old.opts, clientCapabilities: [...old.opts.clientCapabilities, ANSWER_FORM_CAPABILITY] } });
      expect(row.current.rounds).toBe(row.current.requests);
    }
  });

  it('runs just the old path for the negative control', async () => {
    const { result, sessions } = await exercise({ oldOnly: true });
    expect(result.ok).toBe(true);
    expect(sessions.size).toBe(5);
    expect([...sessions.values()].every(s => !s.fresh)).toBe(true);
  });

  it.each([
    ['card attempt on a prose turn', (e, c) => { if (c.fresh && !c.name) e.toolCalls.push('sketch'); }],
    ['empty prose reply', (e, c) => { if (c.fresh && !c.name) e.content = ' '; }],
    ['rejected HTML', (e, c) => { if (c.fresh && c.name === 'sketch') e.toolResults[0].isError = true; }],
    ['wrong card', (e, c) => { if (c.fresh && c.name === 'sketch') e.toolResults = [{ name: 'intelligent_ui', result: 'Intelligent UI rendered: A' }]; }],
    ['missing baseline usage', (e, c) => { if (!c.fresh) e.usages = []; }],
    ['missing sends', (e, c) => { if (c.fresh) delete e.modelRequests; }],
    ['more sends on one question despite equal totals', (e, c) => { if (c.fresh === (c.name === 'sketch') && c.name) e.modelRequests++; }],
    ['more completed rounds despite equal sends', (e, c) => { if (c.name && !c.fresh) e.usages.shift(); }],
  ])('fails for %s', async (_name, change) => {
    expect((await exercise({ change })).result.ok).toBe(false);
  });
});
