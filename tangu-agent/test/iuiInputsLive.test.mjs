import { describe, expect, it } from 'vitest';
import { observeInputs } from '../scripts/lib/iui-inputs-live.mjs';
import { validateUIDocument } from '../src/contracts/intelligentUi.js';
import { uiWebSource, sourcesFromMetadata } from '../src/contracts/citeSources.js';

const observer = (old = false) => observeInputs({ validateUIDocument, uiWebSource, sourcesFromMetadata }, old);
const urls = ['https://www.python.org/downloads/', 'https://nodejs.org/en/download'];
const web = { id: 'w', name: 'web_search', metadata: { sources: urls.map(url => ({ url, title: 'Result' })) } };
const base = { version: 1, id: 'trip', title: 'Trip', inputs: [], resources: [] };
const research = { ...base,
  resources: urls.map((url, i) => ({ url, id: 's' + i, title: 'Source', kind: 'source', sourceRef: 'w' })),
  blocks: [{ id: 'list', kind: 'sources', resourceIds: ['s0', 's1'] }, {
    id: 'compare', kind: 'comparison', items: urls.map((url, i) => ({ id: 'item' + i, title: 'Page', description: url, facts: [] })),
  }],
};
const multi = { ...base, inputs: [{ id: 'hobby', label: 'Hobby', kind: 'choice', multiple: true, min: 1, max: 3,
  options: ['A', 'B', 'C'].map(id => ({ id, label: id })) }], blocks: [{ id: 'c', kind: 'controls', inputIds: ['hobby'] }] };
const form = { ...base, blocks: [{ id: 'f', kind: 'form', fields: ['text', 'number', 'date', 'choice'].map(kind =>
  ({ kind, id: kind, label: kind, required: kind !== 'choice', options: [{ id: 'a', label: 'A' }] })) }] };
function events(o, ...docs) {
  const toolArgs = docs.map((doc, i) => ({ id: 'ui' + i, name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }) }));
  toolArgs.forEach(o.onToolCall);
  return { done: true, content: 'Answer', toolArgs, toolCalls: toolArgs.map(c => c.name),
    toolResults: toolArgs.map(c => ({ id: c.id, name: c.name, result: 'Intelligent UI rendered: Trip' })) };
}

describe('iuiinputs live judge', () => {
  it('checks every page against earlier web results of this run only', () => {
    const o = observer();
    o.onToolResult(web);
    o.onToolResult(web);
    expect(o.judge('research', events(o, research))).toMatchObject({ ok: true, matched: urls, web: [{ id: 'w', urls }] });
    const next = observer();
    const ev = events(next, research);
    next.onToolResult(web);
    expect(next.judge('research', ev)).toMatchObject({ ok: false, badSource: true });
    const extra = { ...research, resources: [...research.resources, { id: 'c', title: 'Unknown', url: 'https://example.org/c', kind: 'source' }],
      blocks: [...research.blocks, { id: 'extra', kind: 'sources', resourceIds: ['c'] }] };
    expect(o.judge('research', events(o, extra)).ok).toBe(false);
  });
  it('requires both official download pages on the comparison card, not hits from unrelated cards', () => {
    const o = observer();
    const unrelated = ['https://example.org/a', 'https://example.org/b'];
    o.onToolResult({ ...web, metadata: { sources: [...urls, ...unrelated].map(url => ({ url, title: 'Source' })) } });
    const other = { ...research, resources: research.resources.map((r, i) => ({ ...r, url: unrelated[i] })) };
    expect(o.judge('research', events(o, other))).toMatchObject({ ok: false, badSource: false });
    const single = id => ({ ...research, blocks: [{ ...research.blocks[0], resourceIds: [id] }, research.blocks[1]] });
    expect(o.judge('research', events(o, single('s0'), single('s1')))).toMatchObject({ ok: false, badSource: false });
  });
  it('requires the requested control, no HTML and success in at most two calls', () => {
    const o = observer();
    expect(o.judge('multi', events(o, multi)).ok).toBe(true);
    expect(o.judge('form', events(o, multi)).ok).toBe(false);
    expect(o.judge('form', events(o, {}, form)).ok).toBe(true);
    expect(o.judge('form', events(o, {}, {}, form)).ok).toBe(false);
    expect(o.judge('form', { ...events(o, form), toolCalls: ['sketch'] }).ok).toBe(false);
    expect(o.judge('form', { ...events(o, form), content: '<form></form>' }).ok).toBe(false);
    expect(o.judge('form', { ...events(o, form), toolResults: [] }).ok).toBe(false);
  });
  it('counts even a rejected new shape against the old-client control', () => {
    const o = observer(true);
    expect(o.judge('multi', events(o)).ok).toBe(true);
    for (const doc of [multi, form, research]) expect(o.judge('multi', events(o, doc, { ...base, blocks: [] })).ok).toBe(false);
  });
});
