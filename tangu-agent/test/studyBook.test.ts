import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM plugin module without types
import { createBook, bookCsv, BookError } from '../../extensions/forsion-study/tangu-plugins/study/book.mjs';
import { parseModeDeclarations } from '../src/services/pluginModes.js';

const STUDY_DIR = path.resolve(__dirname, '../../extensions/forsion-study/tangu-plugins/study');
const day = (s: string) => new Date(`${s}T10:00:00`);
const fresh = () => mkdtempSync(path.join(tmpdir(), 'study-book-'));

describe('学习本', () => {
  it('答对按 3 → 7 → 14 → 30 天排;隔天连对两次才掌握,同一天连对不算', async () => {
    const b = createBook(fresh());
    const r1 = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-01'));
    expect([r1.level, r1.next]).toEqual(['learning', '2026-12-04']);
    const same = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-01'));
    expect([same.level, same.next]).toEqual(['learning', '2026-12-04']);
    const r2 = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-04'));
    expect([r2.level, r2.next]).toEqual(['mastered', '2026-12-11']);
    const r3 = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-11'));
    const r4 = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-25'));
    const r5 = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2027-01-24'));
    expect([r3.next, r4.next]).toEqual(['2026-12-25', '2027-01-24']);
    expect(r5.next).toBe('2027-02-23'); // 封顶 30 天
  });

  it('答错和看过答案都回到在学、明天再考;易混点记下来,到期时带出来', async () => {
    const b = createBook(fresh());
    await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-01'));
    await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-04'));
    const saw = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: true, sawAnswer: true, confusedWith: 'B', question: 'What is A?' }, day('2026-12-10'));
    expect([saw.level, saw.next]).toEqual(['learning', '2026-12-11']);
    expect(saw.memory).toMatch(/learning/);
    const wrong = await b.record('u1', 's1', { chapter: 'Ch1', topic: 'A', correct: false, sawAnswer: false }, day('2026-12-11'));
    expect(wrong.memory).toMatch(/Wrong twice/);
    const due = b.due('u1', {}, day('2026-12-12'));
    expect(due.due).toEqual([{ chapter: 'Ch1', topic: 'A', level: 'learning', next: '2026-12-12', lastQuestion: 'What is A?', confusedWith: ['B'] }]);
    expect(b.due('u1', {}, day('2026-12-11')).due).toEqual([]);
    expect(b.missed('u1')).toEqual([{ chapter: 'Ch1', topic: 'A' }]);
  });

  it('学习本坏了:两个工具都报错,文件原样留着,不当空写回', async () => {
    const dir = fresh();
    mkdirSync(path.join(dir, 'u1'));
    const f = path.join(dir, 'u1', 'book.json');
    writeFileSync(f, '{"version":1,"chapters":');
    const b = createBook(dir);
    await expect(b.record('u1', 's1', { chapter: 'C', topic: 'T', correct: true, sawAnswer: false })).rejects.toBeInstanceOf(BookError);
    expect(() => b.due('u1')).toThrow(BookError);
    expect(readFileSync(f, 'utf8')).toBe('{"version":1,"chapters":');
    writeFileSync(f, '');
    await expect(b.record('u1', 's1', { chapter: 'C', topic: 'T', correct: true, sawAnswer: false })).rejects.toThrow('damaged');
    expect(readFileSync(f, 'utf8')).toBe('');
  });

  it('同一账号并发两写都留下;账号名不合规不落盘', async () => {
    const b = createBook(fresh());
    await Promise.all([
      b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false }),
      b.record('u1', 's1', { chapter: 'C', topic: 'B', correct: false, sawAnswer: false }),
      b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: false, sawAnswer: false }),
    ]);
    const topics = b.read('u1').chapters.C.topics;
    expect(Object.keys(topics).sort()).toEqual(['A', 'B']);
    expect(topics.A.history).toHaveLength(2);
    await expect(b.record('../x', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('identity');
  });

  it('原型链上的名字不能当章名 / 知识点名,也不会污染对象原型', async () => {
    const b = createBook(fresh());
    for (const bad of ['__proto__', 'constructor', 'prototype']) {
      await expect(b.record('u1', 's1', { chapter: bad, topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('invalid');
      await expect(b.record('u1', 's1', { chapter: 'C', topic: bad, correct: true, sawAnswer: false })).rejects.toThrow('invalid');
    }
    await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: false, sawAnswer: false, confusedWith: '__proto__' });
    await expect(b.rename('u1', { chapter: 'C', to: '__proto__' })).rejects.toThrow('invalid');
    await expect(b.remove('u1', { chapter: '__proto__' })).rejects.toThrow('missing');
    expect(({} as any).level).toBeUndefined();
    expect(b.read('u1').chapters.C.topics.A.confusedWith).toEqual([]);
  });

  it('改名 / 删除章,会话归属跟着走;进度卡按会话找章', async () => {
    const b = createBook(fresh());
    await b.record('u1', 's1', { chapter: 'Old', topic: 'A', correct: true, sawAnswer: false });
    await b.rename('u1', { chapter: 'Old', to: 'New' });
    expect(b.chapterOfSession('u1', 's1')?.chapter).toBe('New');
    await expect(b.rename('u1', { chapter: 'Nope', to: 'X' })).rejects.toThrow('missing');
    await b.remove('u1', { chapter: 'New' });
    expect(b.chapterOfSession('u1', 's1')).toBeNull();
  });

  it('CSV:逗号引号换行转义,开头是公式符号的加单引号', () => {
    const csv = bookCsv({ chapters: { 'Ch, 1': { topics: { '=SUM(A1)': { level: 'learning', next: '2026-12-02', history: [{ question: 'Say "hi"\nnow' }] } } } } });
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('front,back,chapter,topic,level,next');
    expect(csv).toContain('"Say ""hi""\nnow"');
    expect(csv).toContain(`"Ch, 1",'=SUM(A1),learning,2026-12-02`);
  });
});

describe('学习插件的模式声明', () => {
  it('能被宿主解析:只读上限、关掉交付段、只有自己的两件工具', () => {
    const raw = JSON.parse(readFileSync(path.join(STUDY_DIR, 'tangu-plugin.json'), 'utf8'));
    const { modes, errors } = parseModeDeclarations(raw.id, STUDY_DIR, raw.modes, 'pkg');
    expect(errors).toEqual([]);
    expect(modes).toHaveLength(1);
    const m = modes[0];
    expect(m.id).toBe('plugin:study/study');
    expect(m.approvalCeiling).toBe('readonly');
    expect([...m.off]).toEqual(['delivery']);
    expect([...m.ownTools].sort()).toEqual(['study_due', 'study_record']);
    expect(m.memory.write).toBe('agent');
    expect(Buffer.byteLength(m.contract)).toBeLessThan(8 * 1024);
  });
});
