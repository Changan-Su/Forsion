import { describe, expect, it } from 'vitest';
import { UNCHECKED_NOTE_MAX, uncheckedNoteOf } from './uncheckedNote.js';

describe('uncheckedNoteOf', () => {
  it.each([
    ['半角冒号', '做好了。\nNot checked: 没打开看过', '没打开看过'],
    ['全角冒号', '做好了。\nNot checked：没打开看过', '没打开看过'],
    ['行尾有空白和空行', 'Done.\r\nNot checked: not opened  \r\n\n', 'not opened'],
    ['大小写', 'not Checked: x y', 'x y'],
    ['标签加粗', '**Not checked:** 没打开', '没打开'],
    ['标签加粗、冒号在外', '**Not checked**: 没打开', '没打开'],
    ['整行加粗', '**Not checked: 没打开**', '没打开'],
    ['列表符', '- Not checked: 没打开', '没打开'],
    ['反引号和正文加粗', 'Not checked: 没跑过 `primes.py`,**结果**没核对', '没跑过 primes.py,结果没核对'],
    ['HTML 原样当文字', 'Not checked: <b>x</b>', '<b>x</b>'],
  ])('%s', (_n, text, want) => expect(uncheckedNoteOf(text)).toBe(want));

  it.each([
    ['没有这一行', '做好了,没有在浏览器里打开检查。'],
    ['写在中间', 'Not checked: 没打开\n文件在 /w/a.html'],
    ['写在句子里', '还有一点。Not checked: 没打开'],
    ['空的', 'Not checked:'],
    ['写成「无」', 'Not checked: 无。'],
    ['写成 none', 'Not checked: None.'],
    ['不是字符串', null],
  ])('不算:%s', (_n, text) => expect(uncheckedNoteOf(text)).toBeUndefined());

  it('超长截断,不切开表情', () => {
    const out = uncheckedNoteOf(`Not checked: ${'😀'.repeat(500)}`)!;
    expect([...out]).toHaveLength(UNCHECKED_NOTE_MAX);
    expect(out).toMatch(/^(😀)+…$/u);
  });
});
