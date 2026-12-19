import { describe, expect, it } from 'vitest';
import { pickLastLine, plainLine } from './soloLastLine.js';

describe('soloLastLine', () => {
  it('skips machine rows and empty assistant rows', () => {
    const line = pickLastLine([
      { role: 'user', content: '<child_sessions_update>\n<child id="a" title="x" status="done">', timestamp: 30 },
      { role: 'assistant', content: '', timestamp: 20 },
      { role: 'model', content: '报销理好了：**14 笔**，一共 ¥3,280。', timestamp: 10 },
      { role: 'user', content: '报销理了吗', timestamp: 5 },
    ]);
    expect(line).toEqual({ role: 'assistant', text: '报销理好了：14 笔，一共 ¥3,280。', at: 10 });
  });
  it('returns undefined when nothing a person said is there', () => {
    expect(pickLastLine([{ role: 'user', content: '<turn_resume>x</turn_resume>', timestamp: 1 }])).toBeUndefined();
  });
  it('flattens markdown to one line and truncates', () => {
    expect(plainLine('# 标题\n- 一\n- 二 [链接](http://x)')).toBe('标题 一 二 链接');
    expect(plainLine('a'.repeat(300)).length).toBe(120);
  });
});
