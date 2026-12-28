import { describe, expect, it } from 'vitest';
import { pickLastLine, plainLine, questionText } from './soloLastLine.js';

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

describe('questionText', () => {
  it.each([
    ['检查完成。要我把报告发给团队吗？', '要我把报告发给团队吗？'],
    ['第一段。\n\n先保留草稿。可以吗？', '先保留草稿。可以吗？'],
    ['检查完成。【要继续运行下一步吗？】', '【要继续运行下一步吗？】'],
    ['第一段。\n\n可以吗？', '可以吗？'],
    ['Done. Should we keep v1.2 in `report.md`?', 'Should we keep v1.2 in report.md?'],
    ['- 安装依赖\n- 要继续执行后续步骤吗？', '要继续执行后续步骤吗？'],
    ['完成了。**「要我再试一下吗？」**', '「要我再试一下吗？」'],
    ['Ready! (Should we proceed?)', '(Should we proceed?)'],
    ['```js\nconst x = 1;\n```\n要我保存这个文件吗？', '要我保存这个文件吗？'],
  ])('%s', (content, text) => expect(questionText(content)).toBe(text));
  it('从前面截断，连省略号最多 160 个字符', () => {
    expect(questionText('测'.repeat(200) + '？')).toBe('…' + '测'.repeat(158) + '？');
  });
});
