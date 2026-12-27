import { describe, expect, it } from 'vitest';
import { storeNeedScore, storeNeedsOf } from './storeNeeds.js';

const entry = (name: string, zh: string, en = '', more = {}) => ({ name, summary: '', tags: [], storefront: { zh, en }, ...more });
// Made-up listings, worded the way listings are: none of the phrases below appear in them.
const SHOP = {
  cards: entry('Recall Deck', '把笔记做成闪卡，按间隔重复计划复习。', 'Turn notes into flashcards.'),
  minutes: entry('Echo Notes', '录下会议并分段转写，整理出纪要和行动项。', 'Record meetings and write minutes.'),
  money: entry('Ledger Import', '把导出的账单文件变成一张表，按月看收支。', 'Turn bank statements into a table.'),
  cite: entry('Citation Bridge', '导入文献批注并插入引用。', 'Import annotations and insert citations.'),
  research: entry('Case File', '从一个问题出发，检索资料并生成带引注的档案。'),
  video: entry('Clip Studio', '用网页动画制作视频，剪辑片段。', 'Make videos from web animation.'),
  time: entry('Focus Trace', '把窗口记录写入本机活动日志。'),
};
const best = (text: string) => {
  const needs = storeNeedsOf(text);
  const found = Object.entries(SHOP).map(([id, e]) => [id, storeNeedScore(e, needs)] as const).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]);
  return found[0]?.[0] ?? null;
};

describe('storeNeeds', () => {
  it.each([
    ['下周期末，帮我把这章的概念列出来方便背', 'cards'], ['Make a table of these words for my exam next week', 'cards'], ['背单词', 'cards'],
    ['把昨天开会的内容整理一下，列出谁要做什么', 'minutes'], ['录音转文字', 'minutes'],
    ['我这个月花销有点大，帮我理一理都花哪了', 'money'], ['记账', 'money'],
    ['帮我把这几篇参考文献按格式排好', 'cite'], ['帮我调研一下社区食堂，每条结论都要有出处', 'research'],
    ['帮我做一个十秒的产品介绍视频', 'video'], ['时间都去哪了，是不是耗在浏览器上了', 'time'],
  ])('%s → %s', (text, want) => expect(best(text)).toBe(want));

  it.each(['17 乘以 23 等于多少？', '把这句话翻译成英文：今天下午三点开会。', '「账单」用英文怎么说？', '光合作用需要哪些条件？', '视频这个词在英式英语和美式英语里说法一样吗',
    '单词 affect 和 effect 到底怎么区分', '快开会了我好紧张', '论文里的“综上所述”换个说法', '上个月花了多少时间在路上', 'How long does a hard-boiled egg take?', ''])('one-off question, no need: %s', (text) => {
    expect(storeNeedsOf(text)).toEqual([]);
  });

  it('scores the one-line purpose above the longer summary, and judges by the summary when there is no purpose line', () => {
    const needs = storeNeedsOf('背单词');
    expect(storeNeedScore(entry('A', '别的用途', '', { summary: '也能做闪卡' }), needs)).toBe(0.5);
    expect(storeNeedScore({ name: 'B', summary: '把笔记做成闪卡' }, needs)).toBeGreaterThanOrEqual(1);
    expect(storeNeedScore(SHOP.cards, [])).toBe(0);
  });
  it('Latin listing words start at a word boundary; malformed entries score 0 instead of throwing', () => {
    expect(storeNeedScore({ name: 'Mediocre notes' }, [['ocr']])).toBe(0);
    expect(storeNeedScore({ name: 'OCR notes' }, [['ocr']])).toBe(1);
    expect(storeNeedScore({ name: 3, tags: 'x', storefront: 'y', summary: null }, [['ocr']])).toBe(0);
  });
});
