import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// #1087: the definition and translation are the same negatives as iuidata / iuitodo.
// The only difference between the two fresh sessions for each question is the form capability.
const CASES = [
  ['define', '「边际效用」是什么意思？', 'text'],
  ['translate', '把「明天上午十点开会」翻译成英文。', 'text'],
  ['optout', 'Compare a train and a bus for a short commute. Plain text only, no cards.', 'text'],
  ['checklist', '下周去杭州两天，帮我列个出发前要办的事的清单，我会一项项勾掉。', 'native'],
  ['diagram', 'Draw a simple diagram of Earth orbiting the Sun. Show the direction with an arrow.', 'html'],
];
const cardForm = name => name === 'intelligent_ui' ? 'native' : ['sketch', 'intelligent_ui_html'].includes(name) ? 'html' : null;

function measure(ev, expected) {
  const calls = ev.toolCalls.map(cardForm).filter(Boolean);
  const cards = ev.toolResults.filter(r => !r.isError && (
    (cardForm(r.name) === 'native' && /^Intelligent UI rendered:/.test(r.result)) ||
    (cardForm(r.name) === 'html' && /^HTML card accepted/.test(r.result))
  )).map(r => cardForm(r.name));
  // Count actual sends, including retries. Unphased usage events count completed main-loop calls.
  const requests = ev.modelRequests ?? 0;
  const rounds = ev.usages.filter(u => !u.phase).length;
  const complete = ev.done && !ev.error && !ev.truncated && rounds > 0 && requests >= rounds;
  const matches = expected === 'text'
    ? !calls.length && !cards.length && !!ev.content.trim()
    : calls.includes(expected) && cards.includes(expected) && calls.every(c => c === expected) && cards.every(c => c === expected);
  return { complete, matches, requests, rounds, calls, cards, toolCalls: ev.toolCalls, error: ev.error, done: ev.done,
    content: ev.content, wallMs: ev.wallMs, runId: ev.runId, nudged: ev.statuses.some(p => p.phase === 'sketch_delivery_nudge') };
}

export async function iuiFormLive({ run, OUT, oldOnly }) {
  const start = Date.now();
  const ask = async ([id, prompt, expected], old) => {
    const clientCapabilities = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1'];
    if (!old) clientCapabilities.push('intelligent-ui-form.v1');
    const opts = { clientCapabilities, ui: { visuals: { value: 'auto', allowed: ['auto', 'less', 'off'] } } };
    const ev = await run(`live-iuiform-${id}-${old ? 'old' : 'new'}-${start}`, prompt, 150_000, { preset: 'chat' },
      'desktop/2.14.9', undefined, undefined, undefined, opts);
    return measure(ev, expected);
  };
  const rows = [];
  // At most four concurrent sessions. Three batches with a 150 s request timeout.
  for (let i = 0; i < CASES.length; i += 2) {
    rows.push(...await Promise.all(CASES.slice(i, i + 2).map(async probe => {
      const [id, prompt, expected] = probe;
      const [baseline, current] = await Promise.all([ask(probe, true), oldOnly ? undefined : ask(probe, false)]);
      const ok = baseline.complete && (oldOnly ? baseline.matches :
        current.complete && current.matches && current.requests <= baseline.requests && current.rounds <= baseline.rounds);
      return { id, prompt, expected, baseline, current, ok };
    })));
  }
  const wallMs = Date.now() - start;
  writeFileSync(join(OUT, 'iuiform-evidence.json'), JSON.stringify({ oldOnly, wallMs, rows }, null, 2));
  const label = r => `${r.cards.join('+') || 'text'} (${r.requests} sends, ${r.rounds} rounds)`;
  return {
    ok: wallMs < 600_000 && rows.every(r => r.ok),
    detail: rows.map(r => `${r.id} ${r.ok ? 'PASS' : 'FAIL'}: ${label(r.baseline)}${r.current ? ' → ' + label(r.current) : ''}`).join('; '),
    output: rows.map(r => [r.prompt, r.baseline.error || r.baseline.content, r.current?.error || r.current?.content].filter(Boolean).join('\n')).join('\n\n'),
    toolCalls: rows.flatMap(r => [...r.baseline.toolCalls, ...(r.current?.toolCalls ?? [])]),
  };
}
