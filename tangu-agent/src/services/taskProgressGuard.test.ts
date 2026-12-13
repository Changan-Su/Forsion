import { describe, expect, it } from 'vitest';
import type { ToolCall } from '../core/types.js';
import { TaskProgressGuard } from './taskProgressGuard.js';

const request = '[[notes/design file.md|Art]]\n帮我把前面几张设定图并排分栏。';
let id = 0;
const call = (name: string, a: object): ToolCall => ({
  id: String(++id), type: 'function', function: { name, arguments: JSON.stringify(a) },
});
const bash = (command: string) => call('run_bash', { command });
const target = call('read_file', { path: 'notes/design file.md' });
function batch(g: TaskProgressGuard, calls: ToolCall[], time = 0) {
  g.record(calls, calls.map(c => ({ tool_call_id: c.id, isError: false })), time);
  return g.notice;
}

describe('task progress nudges', () => {
  it('replays a 29-call detour including different probes, an image inspector and an expensive tree walk', () => {
    const g = new TaskProgressGuard(request);
    const steps = [
      target, call('use_skill', { skill_id: 'local:amadeus-note-format' }),
      bash('ls notes'), bash('grep -rl layout notes'), bash('python3 -c "print(1)"'),
      ...Array.from({ length: 8 }, (_, i) => bash('head notes/sample' + i)),
      bash('ls project | head'), bash('cd project && grep -rn width src'),
      bash('cd project && ls'), bash('cd project && grep -rl image src'), bash('cd project && grep -rl schema src'),
      bash('cd project && for d in a b c; do grep -rln schema "$d"; done'),
      ...Array.from({ length: 10 }, (_, i) => bash('cd project && head src/style' + i)),
    ];
    const deferred: number[] = [], hints: number[] = [];
    steps.forEach((c, i) => {
      const skip = !!g.before(c);
      if (skip) deferred.push(i + 1);
      g.record([c], [{ tool_call_id: c.id, isError: skip }], i * 1000);
      if (g.notice) hints.push(i + 1);
    });
    expect(steps).toHaveLength(29);
    expect(hints).toEqual([7, 10, 13, 18]);
    expect(deferred).toEqual([14, 15, 19]);
    expect(g.before(steps[18])).toBeUndefined();
  });

  it.each(['检查分栏是否正确', 'explain edit options', '分析分栏问题', '只读，检查排版', '研究修改方案', '修改两篇 [[other.md]]', 'debug and edit', 'compare before edit'])(
    'leaves research or multi-note tasks alone: %s', intent => {
      const g = new TaskProgressGuard('[[notes/design file.md]] ' + intent);
      batch(g, [target]);
      for (let i = 0; i < 24; i++) {
        const c = bash('cd project && grep -r file' + i);
        expect(g.before(c)).toBeUndefined();
        expect(batch(g, [c])).toBeUndefined();
      }
    });

  it('arms only after reading the named note, counts batches, allows in-scope paths, stops after a write', () => {
    const g = new TaskProgressGuard(request);
    batch(g, [call('read_file', { path: 'wrong.md' })]);
    g.record([target], [{ tool_call_id: target.id, isError: true }]);
    expect(g.editingNote).toBe(false);
    batch(g, [target]);
    expect(batch(g, Array.from({ length: 12 }, (_, i) => bash('ls notes/' + i)))).toBeUndefined();
    expect(batch(g, [bash('ls notes')], 46_000)).toContain('minimal local edit');
    expect(g.before(bash('cd notes && grep -r data .'))).toBeUndefined();
    expect(g.before(bash('cd notes2 && npm test'))).toBeUndefined();
    expect(g.before(bash('cd . && grep -n amadeus_layout "notes/design file.md"'))).toBeUndefined();
    expect(g.before(bash('cd . && grep -rn amadeus_layout other'))).toContain('outside');
    batch(g, [call('multi_edit', { path: 'notes/design file.md' })]);
    expect(g.before(bash('ls project'))).toBeUndefined();
    expect(g.editingNote).toBe(false);
  });

  it('lets target pagination continue and permits verification after a mixed batch with a write', () => {
    const g = new TaskProgressGuard(request);
    batch(g, [target]);
    for (let i = 0; i < 16; i++) {
      expect(batch(g, [call('read_file', { path: 'notes/design file.md', offset: i * 25 })])).toBeUndefined();
    }
    const probe = bash('grep -r foo notes');
    const edit = call('edit_file', { path: 'notes/design file.md' });
    g.record([probe, edit], [
      { tool_call_id: probe.id, isError: true, metadata: { shellTimedOut: true } },
      { tool_call_id: edit.id, isError: false },
    ]);
    expect(g.editingNote).toBe(false);
    expect(g.notice).toBeUndefined();
  });

  it('uses timeout metadata once, not command output', () => {
    const g = new TaskProgressGuard(request);
    batch(g, [target]);
    const b = bash('grep -r foo notes');
    const result = { tool_call_id: b.id, content: 'timed out', isError: true };
    g.record([b], [result]);
    expect(g.notice).toBeUndefined();
    for (const expected of [true, false]) {
      g.record([b], [{ ...result, metadata: { shellTimedOut: true } }], 1000);
      expect(!!g.notice).toBe(expected);
    }
  });

  it('reminds at 3/5/8 for successful repeated lookups without putting arguments into notices', () => {
    const g = new TaskProgressGuard('Look up a file');
    const hits = [];
    for (let i = 1; i <= 9; i++) {
      const hint = batch(g, [call('read_file', i % 2 ? { path: 'private', offset: 1 } : { offset: 1, path: 'private' })]);
      if (hint) { hits.push(i); expect(hint).not.toContain('private'); }
    }
    expect(hits).toEqual([3, 5, 8]);
  });
});
