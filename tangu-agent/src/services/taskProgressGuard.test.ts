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

  it('preserves 3/5/8 for success-only callers without putting arguments into notices', () => {
    const g = new TaskProgressGuard('Look up a file');
    const hits = [];
    for (let i = 1; i <= 9; i++) {
      const hint = batch(g, [call('read_file', i % 2 ? { path: 'private', offset: 1 } : { offset: 1, path: 'private' })]);
      if (hint) { hits.push(i); expect(hint).not.toContain('private'); }
    }
    expect(hits).toEqual([3, 5, 8]);
  });
});

describe('read evidence', () => {
  const read = (path = 'a') => call('read_file', { path });
  function record(g: TaskProgressGuard, calls: ToolCall[], contents: string[]) {
    // Parallel results may arrive in a different order.
    g.record(calls, calls.map((c, i) => ({ tool_call_id: c.id, isError: false, content: contents[i] })).reverse(), 0);
    return g.notice;
  }
  function hits(count: number, step: (i: number) => string | undefined) {
    const result: number[] = [];
    for (let i = 0; i < count; i++) if (step(i)) result.push(i + 1);
    return result;
  }

  it('nudges once per unchanged version, canonicalizes keys and retains no text or arguments', () => {
    const g = new TaskProgressGuard('Compare');
    const seen = hits(12, i => {
      const path = 'private-path';
      const c = call('read_file', i % 2 ? { path, offset: 0 } : { offset: 0, path });
      expect(g.before(c)).toBeUndefined();
      const hint = record(g, [c], ['private-body-' + (i < 8 ? 'v1' : 'v2')]);
      if (hint) expect(hint).toContain('same read succeeded');
      return hint;
    });
    expect(seen).toEqual([3, 11]);
    expect(JSON.stringify(g, (_, v) => v instanceof Map ? [...v] : v)).not.toContain('private-');
  });

  it('does not confuse changing content, including oscillating versions, with a read cycle', () => {
    const g = new TaskProgressGuard('Observe');
    expect(hits(12, i => record(g, [read()], [String(i % 2)]))).toEqual([]);
    expect(hits(12, i => record(g, [read(), read('b')], ['same', String(i)]))).toEqual([]);
    expect(hits(12, offset => record(g, [call('read_file', { path: 'a', offset })], ['same']))).toEqual([]);
  });

  it('waits for three complete AB cycles and restarts on a change to either result', () => {
    const g = new TaskProgressGuard('Compare');
    expect(hits(20, i => record(g, [read(i % 2 ? 'b' : 'a')], [i >= 10 && i % 2 === 0 ? 'new' : 'old'])))
      .toEqual([6, 16]);
  });

  it('compares batches by tool, arguments, result and multiplicity independent of order', () => {
    const g = new TaskProgressGuard('Compare');
    expect(hits(9, i => {
      const a = read(), b = call('list_dir', { path: 'b' });
      if (i < 2) return record(g, [a, b, read()], ['A', 'B', 'A']);
      return i % 2 ? record(g, [b, a], ['B', 'A']) : record(g, [a, b], ['A', 'B']);
    })).toEqual([5]);
    expect(hits(6, i => record(g, [read(), read('b')], i % 2 ? ['B', 'A'] : ['A', 'B']))).toEqual([]);
    expect(hits(4, i => record(g, [call(i < 2 ? 'read_file' : 'list_dir', { path: 'a' })], ['same']))).toEqual([]);
  });

  it('never bridges a missing or failed result, a write, an unknown tool or a progress reset', () => {
    const g = new TaskProgressGuard('Compare');
    const c = read();
    const ok = { tool_call_id: c.id, isError: false, content: 'same' };
    const unchanged = () => record(g, [c], ['same']);
    for (const interrupt of [
      () => g.record([c], []),
      () => g.record([c], [{ ...ok, isError: true }]),
      () => g.record([c], [{ ...ok, isError: undefined }]),
      () => g.record([c], [{ ...ok, tool_call_id: 'other' }]),
      () => g.record([c], [{ ...ok, name: 'other' }]),
      () => g.record([c, read('b')], [ok, ok]),
      () => g.record([c], [{ ...ok, metadata: { truncated: true } }]),
      () => record(g, [c, call('edit_file', {})], ['same', 'ok']),
      () => record(g, [call('task_status', {})], ['running']),
      () => record(g, [bash('cat a')], ['same']),
      () => g.resetReads(),
    ]) {
      expect(hits(2, unchanged)).toEqual([]);
      interrupt();
      expect(g.notice).toBeUndefined();
    }
    expect(hits(3, unchanged)).toEqual([3]);
    g.resetReads();
    expect(g.notice).toBeUndefined();
    expect(hits(3, unchanged)).toEqual([3]);
  });

  it('keeps legacy successes separate from evidence and ignores partial batches', () => {
    const g = new TaskProgressGuard('Compare');
    const c = read(), b = read('b');
    const unchanged = () => record(g, [c], ['same']);
    expect(hits(2, unchanged)).toEqual([]);
    expect(hits(3, () => batch(g, [c]))).toEqual([3]);
    expect(hits(3, unchanged)).toEqual([3]);
    expect(hits(8, () => batch(g, [c, b]))).toEqual([]);
    expect(hits(8, () => record(g, [c, b], ['same']))).toEqual([]);
  });

  it('skips previews, non-text evidence and oversized inputs', () => {
    const g = new TaskProgressGuard('Compare');
    for (const text of ['', '…[truncated at 100 chars; continue with offset:8]', '…[omitted 10 of 50 characters]…',
      '…[4 more line(s) below; read with offset:2]\nCite for the user: ...', 'a'.repeat(70_000)]) {
      expect(hits(4, () => record(g, [read()], [text]))).toEqual([]);
    }
    expect(hits(4, () => record(g, [call('view_image', { path: 'a.png' })], ['Loaded image']))).toEqual([]);
    expect(hits(4, () => record(g, [read('a'.repeat(4096))], ['same']))).toEqual([]);
    expect(hits(4, () => record(g, Array.from({ length: 65 }, () => read()), Array(65).fill('same')))).toEqual([]);
  });

  it('keeps the note scope and its staged nudges independent of read history', () => {
    const g = new TaskProgressGuard(request);
    record(g, [target], ['note']);
    record(g, [read('notes/other')], ['other']);
    g.resetReads();
    expect(g.editingNote).toBe(true);
    const other = () => record(g, [read('notes/other')], ['other']);
    expect(hits(3, other)).toEqual([3]);
    expect(g.notice).toContain('same read succeeded');
    expect(other()).toContain('minimal local edit');
    g.resetReads();
    expect(g.notice).toContain('minimal local edit');
    expect(g.before(read('notes/other'))).toBeUndefined();
  });
});
