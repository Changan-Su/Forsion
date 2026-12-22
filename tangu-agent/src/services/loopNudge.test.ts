import { describe, expect, it } from 'vitest';
import type { ToolCall } from '../core/types.js';
import { LOOKING_STEPS, LoopNudgeGuard, REPEAT_WINDOW_STEPS } from './loopNudge.js';

let id = 0;
type Step = { name: string; args?: unknown; content?: string; isError?: boolean; parked?: boolean; hasImage?: boolean };
function step(guard: LoopNudgeGuard, ...items: Step[]) {
  const calls = items.map(item => ({ id: `c${++id}`, type: 'function', function: { name: item.name, arguments: JSON.stringify(item.args ?? {}) } }) as ToolCall);
  guard.record(calls, items.map(({ name: _name, args: _args, content = 'same', ...rest }, i) => ({ tool_call_id: calls[i].id, content, ...rest })));
  return guard.notice;
}
const bash = (command: string, content = 'same'): Step => ({ name: 'run_bash', args: { command }, content });

describe('repeated identical results', () => {
  it('speaks on the third time, stays quiet, then speaks again on the sixth', () => {
    const guard = new LoopNudgeGuard();
    const seen = Array.from({ length: 6 }, () => step(guard, bash('npm run build'))?.count);
    expect(seen).toEqual([undefined, undefined, 3, undefined, undefined, 6]);
  });

  it('finds a repeat hidden between other calls and ignores argument order', () => {
    const guard = new LoopNudgeGuard();
    step(guard, { name: 'web_fetch', args: { url: 'u', page: 1 } });
    step(guard, bash('npm test', 'a'));
    step(guard, { name: 'web_fetch', args: { page: 1, url: 'u' } }, bash('npm test', 'b'));
    step(guard, bash('npm test', 'c'));
    expect(step(guard, { name: 'web_fetch', args: { url: 'u', page: 1 } })).toMatchObject({ kind: 'repeat', count: 3, tool: 'web_fetch' });
  });

  it('treats a changed result as progress', () => {
    const guard = new LoopNudgeGuard();
    for (const content of ['3 failed', '3 failed', '1 failed', '1 failed', '0 failed']) expect(step(guard, bash('npm test', content))).toBeUndefined();
  });

  it('ignores the elapsed time that run_bash appends, but not the exit code or the output', () => {
    const run = (left: number, code: number, seconds: string) => bash('./drain.sh', `stdout:\n${left} items left\n\nexit_code: ${code} | wall_time: ${seconds}s`);
    const same = new LoopNudgeGuard();
    step(same, run(8, 0, '0.1')); step(same, run(8, 0, '0.0'));
    expect(step(same, run(8, 0, '12.3'))).toMatchObject({ kind: 'repeat', count: 3 });
    const moving = new LoopNudgeGuard();
    for (const item of [run(8, 0, '0.1'), run(7, 0, '0.1'), run(7, 1, '0.1'), run(6, 1, '0.1')]) expect(step(moving, item)).toBeUndefined();
  });

  it('counts duplicates inside one step once', () => {
    const guard = new LoopNudgeGuard();
    expect(step(guard, bash('make'), bash('make'), bash('make'))).toBeUndefined();
  });

  it('starts over after a file change, but not after a checklist update', () => {
    const guard = new LoopNudgeGuard();
    step(guard, bash('make')); step(guard, bash('make'));
    step(guard, { name: 'edit_file', args: { path: 'a' } });
    expect(step(guard, bash('make'))).toBeUndefined();
    step(guard, bash('make'));
    step(guard, { name: 'todo_write', args: { items: [] } });
    expect(step(guard, bash('make'))?.kind).toBe('repeat');
  });

  it('keeps counting when the edit failed', () => {
    const guard = new LoopNudgeGuard();
    step(guard, bash('make')); step(guard, bash('make'));
    step(guard, { name: 'edit_file', args: { path: 'a' }, isError: true });
    expect(step(guard, bash('make'))?.kind).toBe('repeat');
  });

  it('counts an edit that keeps failing the same way', () => {
    const guard = new LoopNudgeGuard();
    const edit: Step = { name: 'edit_file', args: { path: 'a', old: 'x' }, content: 'no match', isError: true };
    step(guard, edit); step(guard, edit);
    expect(step(guard, edit)).toMatchObject({ kind: 'repeat', tool: 'edit_file' });
  });

  it.each<Step>([{ name: 'wait_discussion' }, bash('sleep 20')])('treats the same question after waiting as new: $name', (wait) => {
    const guard = new LoopNudgeGuard();
    for (let i = 0; i < 6; i++) { expect(step(guard, bash('gh run view 1'))).toBeUndefined(); step(guard, wait); }
  });

  it('keeps counting a text call that shares a step with an image', () => {
    const guard = new LoopNudgeGuard();
    const both = () => step(guard, bash('make'), { name: 'render', hasImage: true });
    both(); both();
    expect(both()).toMatchObject({ kind: 'repeat', tool: 'run_bash' });
  });

  it('forgets a call that has not come back for a while', () => {
    const guard = new LoopNudgeGuard(false);
    step(guard, bash('make')); step(guard, bash('make'));
    for (let i = 0; i <= REPEAT_WINDOW_STEPS; i++) step(guard, bash(`echo ${i}`));
    expect(step(guard, bash('make'))).toBeUndefined();
  });

  it.each<Step>([
    { name: 'read_process_output', args: { id: 1 } }, { name: 'wait_discussion' }, { name: 'session_status' },
    { name: 'browser_press', args: { key: 'ArrowDown' } }, { name: 'computer_scroll', args: { dy: 5 } },
    { name: 'view_image', args: { path: 'a.png' } }, bash('sleep 5; curl -s localhost:1/health'),
    { name: 'render', hasImage: true }, { name: 'delegate', parked: true },
  ])('never counts waiting, driving a UI, or images: $name', (item) => {
    const guard = new LoopNudgeGuard();
    for (let i = 0; i < 7; i++) expect(step(guard, item)).toBeUndefined();
  });

  it('starts over on new user input', () => {
    const guard = new LoopNudgeGuard();
    step(guard, bash('make')); step(guard, bash('make'));
    guard.reset();
    expect(step(guard, bash('make'))).toBeUndefined();
  });
});

describe('looking without acting', () => {
  const look = (guard: LoopNudgeGuard, n: number, make = (i: number): Step => bash(`cat f${i}`, `${i}`)) =>
    Array.from({ length: n }, (_, i) => step(guard, make(i))).flatMap((notice, i) => notice ? [[i + 1, notice.kind]] : []);

  it('speaks at each threshold only', () => {
    expect(look(new LoopNudgeGuard(), 70)).toEqual(LOOKING_STEPS.map(n => [n, 'looking']));
  });

  it.each([
    'cd /a && ls -la', 'sqlite3 -readonly s.db "select * from t where a > 1"', "grep -rn 'a|b;c' src 2>/dev/null | head -20",
    'git log --oneline | head', 'cat a.json | jq .x', 'find . -name "*.ts" 2>&1 | xargs grep -l foo',
  ])('counts %s as looking', (command) => {
    expect(look(new LoopNudgeGuard(), 15, i => bash(command, `${i}`))).toEqual([[15, 'looking']]);
  });

  it.each([
    'echo x > a.txt', 'sed -i "" s/a/b/ f', 'find . -name x -delete', 'sqlite3 s.db "delete from t"', 'npm test', 'ls && rm -rf x',
    'cat a | tee b', 'ls | xargs rm', 'echo $(rm x)', 'python3 - <<X\nprint(1)\nX', 'git commit -m x', 'cat a\nrm b',
  ])('counts %s as acting', (command) => {
    expect(look(new LoopNudgeGuard(), 20, i => bash(command, `${i}`))).toEqual([]);
  });

  it('counts prefixed read tools, but not prefixed changes', () => {
    expect(look(new LoopNudgeGuard(), 15, i => ({ name: 'amadeus_read_note', args: { i } }))).toEqual([[15, 'looking']]);
    expect(look(new LoopNudgeGuard(), 20, i => ({ name: 'update_list_item', args: { i } }))).toEqual([]);
  });

  it('starts over after a step that only handed work off', () => {
    const guard = new LoopNudgeGuard();
    look(guard, 14);
    step(guard, { name: 'delegate', parked: true });
    expect(look(guard, 14)).toEqual([]);
  });

  it('leaves web research and mixed steps alone', () => {
    expect(look(new LoopNudgeGuard(), 40, i => ({ name: 'web_fetch', args: { i }, content: `${i}` }))).toEqual([]);
    const guard = new LoopNudgeGuard();
    for (let i = 0; i < 20; i++) expect(step(guard, bash(`cat ${i}`, `${i}`), { name: 'write_file', args: { path: `${i}` } })).toBeUndefined();
  });

  it('is off where reading is the assignment, while repeats still count', () => {
    const guard = new LoopNudgeGuard(false);
    expect(look(guard, 20)).toEqual([]);
    step(guard, bash('ls')); step(guard, bash('ls'));
    expect(step(guard, bash('ls'))?.kind).toBe('repeat');
  });
});
