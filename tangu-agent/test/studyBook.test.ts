import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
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
      await expect(b.record('u1', 's1', { chapter: bad, topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('name');
      await expect(b.record('u1', 's1', { chapter: 'C', topic: bad, correct: true, sawAnswer: false })).rejects.toThrow('name');
    }
    await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: false, sawAnswer: false, confusedWith: '__proto__' });
    await expect(b.rename('u1', { scope: 'chapter', chapter: 'C', to: '__proto__' })).rejects.toThrow('name');
    await expect(b.remove('u1', { scope: 'chapter', chapter: '__proto__' })).rejects.toThrow('missing');
    expect(({} as any).level).toBeUndefined();
    expect(b.read('u1').chapters.C.topics.A.confusedWith).toEqual([]);
  });

  it('改名 / 删除章,会话归属跟着走;进度卡按会话找章', async () => {
    const b = createBook(fresh());
    await b.record('u1', 's1', { chapter: 'Old', topic: 'A', correct: true, sawAnswer: false });
    await b.rename('u1', { scope: 'chapter', chapter: 'Old', to: 'New' });
    expect(b.chapterOfSession('u1', 's1')?.chapter).toBe('New');
    await expect(b.rename('u1', { scope: 'chapter', chapter: 'Nope', to: 'X' })).rejects.toThrow('missing');
    await b.remove('u1', { scope: 'chapter', chapter: 'New' });
    expect(b.chapterOfSession('u1', 's1')).toBeNull();
  });

  it('结构不对的每一层都当坏的,不写回', async () => {
    const topic = { level: 'learning', step: 0, streak: 1, next: '2026-12-04', lastRightDay: '2026-12-01', wrong: 0, lastWrong: false, confusedWith: [], history: [] };
    const bad: unknown[] = [
      { version: 1, chapters: [], sessions: {} },
      { version: 1, chapters: {}, sessions: [] },
      { version: 1, chapters: {} },
      { version: 1, chapters: {}, sessions: { s1: 3 } },
      { version: 1, chapters: { C: { topics: [] } }, sessions: {} },
      { version: 1, chapters: { C: [] }, sessions: {} },
      ...([
        ['level', 'done'], ['step', 1.5], ['step', 9], ['streak', -1], ['next', 'tomorrow'], ['lastRightDay', 5],
        ['wrong', '2'], ['confusedWith', [1]], ['confusedWith', 'B'], ['history', {}],
      ] as const).map(([k, v]) => ({ version: 1, chapters: { C: { topics: { A: { ...topic, [k]: v } } } }, sessions: {} })),
    ];
    for (const raw of bad) {
      const dir = fresh();
      mkdirSync(path.join(dir, 'u1'));
      const f = path.join(dir, 'u1', 'book.json');
      const text = JSON.stringify(raw);
      writeFileSync(f, text);
      const b = createBook(dir);
      await expect(b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false }), text).rejects.toThrow('damaged');
      expect(readFileSync(f, 'utf8')).toBe(text);
    }
    const dir = fresh();
    mkdirSync(path.join(dir, 'u1'));
    writeFileSync(path.join(dir, 'u1', 'book.json'), JSON.stringify({ version: 1, chapters: { C: { topics: { A: topic } } }, sessions: { s1: 'C' } }));
    expect((await createBook(dir).record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false }, day('2026-12-04'))).level).toBe('mastered');
  });

  it('账号名 . / .. 拒;账号目录或 book.json 是符号链接 → damaged,不跟着写', async () => {
    const b = createBook(fresh());
    for (const u of ['.', '..']) await expect(b.record(u, 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('identity');
    const dir = fresh();
    const elsewhere = fresh();
    symlinkSync(elsewhere, path.join(dir, 'u1'));
    await expect(createBook(dir).record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('damaged');
    const dir2 = fresh();
    mkdirSync(path.join(dir2, 'u1'));
    const target = path.join(elsewhere, 'other.json');
    writeFileSync(target, JSON.stringify({ version: 1, chapters: {}, sessions: {} }));
    symlinkSync(target, path.join(dir2, 'u1', 'book.json'));
    await expect(createBook(dir2).record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('damaged');
    expect(() => createBook(dir2).due('u1')).toThrow('damaged');
    expect(JSON.parse(readFileSync(target, 'utf8')).chapters).toEqual({});
  });

  it('同一天先对、后错、再对:下次仍是明天,不推间隔;隔天再对才重新起步', async () => {
    const b = createBook(fresh());
    const rec = (correct: boolean, d: string) => b.record('u1', 's1', { chapter: 'C', topic: 'A', correct, sawAnswer: false }, day(d));
    expect((await rec(true, '2026-12-01')).next).toBe('2026-12-04');
    expect((await rec(false, '2026-12-01')).next).toBe('2026-12-02');
    const again = await rec(true, '2026-12-01');
    expect([again.level, again.next]).toEqual(['learning', '2026-12-02']);
    const next = await rec(true, '2026-12-02');
    expect([next.level, next.next]).toEqual(['learning', '2026-12-05']);
    const third = await rec(true, '2026-12-05');
    expect([third.level, third.next]).toEqual(['mastered', '2026-12-12']);
  });

  it('连续两次看答案(答对但看过)也算卡住', async () => {
    const b = createBook(fresh());
    const first = await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: true }, day('2026-12-01'));
    expect(first.memory).not.toMatch(/Wrong twice/);
    const second = await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: true }, day('2026-12-01'));
    expect(second.memory).toMatch(/Wrong twice/);
    expect(second.memory).toMatch(/add one with remember/);
  });

  it('改名 / 删除知识点:别的条目 confusedWith 跟着改 / 删;同名知识点还在别章时引用留着', async () => {
    const b = createBook(fresh());
    await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: false, sawAnswer: false, confusedWith: 'B' });
    await b.record('u1', 's1', { chapter: 'C', topic: 'B', correct: false, sawAnswer: false, confusedWith: 'A' });
    await b.rename('u1', { scope: 'topic', chapter: 'C', topic: 'B', to: 'B2' });
    expect(b.read('u1').chapters.C.topics.A.confusedWith).toEqual(['B2']);
    await b.record('u1', 's1', { chapter: 'D', topic: 'B2', correct: true, sawAnswer: false });
    await b.remove('u1', { scope: 'topic', chapter: 'C', topic: 'B2' });
    expect(b.read('u1').chapters.C.topics.A.confusedWith).toEqual(['B2']);
    await b.remove('u1', { scope: 'chapter', chapter: 'D' });
    expect(b.read('u1').chapters.C.topics.A.confusedWith).toEqual([]);
  });

  it('改名 / 删除要写明 scope,参数类型不对 → invalid', async () => {
    const b = createBook(fresh());
    await b.record('u1', 's1', { chapter: 'C', topic: 'A', correct: true, sawAnswer: false });
    for (const args of [{ chapter: 'C', to: 'X' }, { scope: 'topic', chapter: 'C', to: 'X' }, { scope: 'topic', chapter: 'C', topic: 3, to: 'X' }, { scope: 'chapter', chapter: 7, to: 'X' }, null]) {
      await expect(b.rename('u1', args as never)).rejects.toThrow('invalid');
    }
    await expect(b.remove('u1', { chapter: 'C', topic: 'A' })).rejects.toThrow('invalid');
    await expect(b.record('u1', 's1', { chapter: 1, topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('invalid');
    await expect(b.record('u1', 's1', { chapter: '  ', topic: 'A', correct: true, sawAnswer: false })).rejects.toThrow('name');
    expect(Object.keys(b.read('u1').chapters.C.topics)).toEqual(['A']);
  });

  it('CSV:逗号引号换行转义,开头是公式符号的加单引号', () => {
    const csv = bookCsv({ chapters: { 'Ch, 1': { topics: { '=SUM(A1)': { level: 'learning', next: '2026-12-02', history: [{ question: 'Say "hi"\nnow' }] } } } } });
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('front,back,chapter,topic,level,next');
    expect(csv).toContain('"Say ""hi""\nnow"');
    expect(csv).toContain(`"Ch, 1",'=SUM(A1),learning,2026-12-02`);
    const wide = bookCsv({ chapters: { C: { topics: { '＝1+1': { level: 'learning', next: null }, '＋A': { level: 'learning', next: null }, '－B': { level: 'learning', next: null }, '＠C': { level: 'learning', next: null } } } } });
    for (const t of ['＝1+1', '＋A', '－B', '＠C']) expect(wide).toContain(`,'${t},learning,`);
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
