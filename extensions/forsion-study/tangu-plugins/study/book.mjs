// 学习本:每个账号一份 <dataDir>/<userId>/book.json。只有引擎这半写它(两个工具 + 界面半经路由来的改名 / 删除),
// 同一个文件的写串行排队;先写临时文件再 rename。读不出或解析不了 = 报错停下,不当空学习本写回覆盖(读失败 ≠ 空)。
// 档位和下次复习日期由这里按固定表算,不让模型拍。
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const INTERVALS = [3, 7, 14, 30];
export const LEVELS = ['not-started', 'learning', 'mastered'];
const MAX_HISTORY = 20;
const MAX_TEXT = 300;
const SAFE_USER = /^[A-Za-z0-9._@-]{1,128}$/;

export class BookError extends Error {}

const clip = (v, n = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
// 章名、知识点名是模型 / 界面给的,要当对象键用:原型链上的名字一律拒,读的时候也只认自有键。
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const keyName = (v) => {
  const k = clip(v, 120);
  return k && !RESERVED_KEYS.has(k) ? k : '';
};
const own = (obj, k) => (obj && Object.hasOwn(obj, k) ? obj[k] : undefined);

export function dayOf(now) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n));
}

const emptyBook = () => ({ version: 1, chapters: Object.create(null), sessions: Object.create(null) });

export function createBook(dataDir) {
  const queues = new Map();
  const fileOf = (userId) => {
    if (!SAFE_USER.test(String(userId || ''))) throw new BookError('identity');
    return join(dataDir, String(userId), 'book.json');
  };
  const read = (userId) => {
    const f = fileOf(userId);
    if (!existsSync(f)) return emptyBook();
    let parsed;
    try { parsed = JSON.parse(readFileSync(f, 'utf8')); } catch { throw new BookError('damaged'); }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || typeof parsed.chapters !== 'object' || !parsed.chapters) throw new BookError('damaged');
    if (!parsed.sessions || typeof parsed.sessions !== 'object') parsed.sessions = {};
    return parsed;
  };
  const write = (userId, book) => {
    const f = fileOf(userId);
    mkdirSync(join(dataDir, String(userId)), { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    // 落盘后再换名:断电时要么是旧文件、要么是写完的新文件,不会留下零字节的学习本
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, JSON.stringify(book, null, 1));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, f);
  };
  /** 同一个账号的读改写排队,两次并发 study_record 都不丢。 */
  const mutate = (userId, fn) => {
    const key = String(userId);
    const prev = queues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => {
      const book = read(userId);
      const out = fn(book);
      write(userId, book);
      return out;
    });
    queues.set(key, next);
    return next;
  };

  return {
    read,
    /** 记一题的结果。模型只报知识点、对没对、看没看答案;档位和下次日期在这里算。 */
    async record(userId, sessionId, args, now = new Date()) {
      const chapter = keyName(args.chapter);
      const topic = keyName(args.topic);
      if (!chapter || !topic) throw new BookError('invalid');
      const correct = args.correct === true;
      const sawAnswer = args.sawAnswer === true;
      return mutate(userId, (book) => {
        const today = dayOf(now);
        const ch = own(book.chapters, chapter) || (book.chapters[chapter] = { topics: Object.create(null) });
        const t = own(ch.topics, topic) || (ch.topics[topic] = { level: 'not-started', step: -1, streak: 0, lastRightDay: null, next: null, wrong: 0, lastWrong: false, confusedWith: [], history: [] });
        const before = t.level;
        const wrongBefore = t.lastWrong;
        if (correct && !sawAnswer) {
          // 同一天再答对不推间隔、不算连对(间隔复习要隔开才算数)
          if (t.lastRightDay !== today) {
            t.streak = t.lastRightDay ? t.streak + 1 : 1;
            t.step = Math.min(t.step + 1, INTERVALS.length - 1);
            t.next = addDays(today, INTERVALS[t.step]);
          }
          t.lastRightDay = today;
          t.level = t.streak >= 2 ? 'mastered' : 'learning';
          t.lastWrong = false;
        } else {
          // 答错和看答案过的都按答错算:回到在学、明天再考
          t.level = 'learning';
          t.step = -1;
          t.streak = 0;
          t.lastRightDay = null;
          t.next = addDays(today, 1);
          t.wrong += 1;
          t.lastWrong = true;
          const confused = keyName(args.confusedWith);
          if (confused && confused !== topic && !t.confusedWith.includes(confused)) t.confusedWith = [...t.confusedWith, confused].slice(-3);
        }
        t.history = [...t.history, { at: today, correct, sawAnswer, sessionId: String(sessionId || ''), ...(clip(args.question) ? { question: clip(args.question) } : {}) }].slice(-MAX_HISTORY);
        if (sessionId && !RESERVED_KEYS.has(String(sessionId))) book.sessions[String(sessionId)] = chapter;
        const changed = before !== t.level;
        const stuck = !correct && wrongBefore;
        return {
          chapter, topic, level: t.level, next: t.next, correct, sawAnswer,
          ...(changed || stuck ? { memory: stuck
            ? `Wrong twice in a row on "${topic}". If your memory entry for this chapter does not say the user is stuck here, update that one entry (do not add a new one).`
            : `"${topic}" is now ${t.level}. Update your one memory entry for "${chapter}" to reflect what is mastered and where the user is stuck (update, do not add).` } : {}),
        };
      });
    },
    /** 到期的知识点(下次日期 ≤ 今天),带上次的题和易混点。最多 10 条。只读。 */
    due(userId, args = {}, now = new Date()) {
      const book = read(userId);
      const today = dayOf(now);
      const want = clip(args.chapter, 120);
      const out = [];
      for (const [chapter, ch] of Object.entries(book.chapters)) {
        if (want && chapter !== want) continue;
        for (const [topic, t] of Object.entries(ch.topics || {})) {
          if (!t.next || t.next > today) continue;
          const last = [...(t.history || [])].reverse().find((h) => h.question);
          out.push({ chapter, topic, level: t.level, next: t.next, ...(last ? { lastQuestion: last.question } : {}), ...(t.confusedWith?.length ? { confusedWith: t.confusedWith } : {}) });
        }
      }
      out.sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : 0));
      return { today, due: out.slice(0, 10), total: out.length };
    },
    /** 这条会话在学的那一章(进度卡、课题条用)。 */
    chapterOfSession(userId, sessionId) {
      const book = read(userId);
      const chapter = own(book.sessions, String(sessionId));
      if (!chapter || !own(book.chapters, chapter)) return null;
      const today = dayOf(new Date());
      const topics = Object.entries(book.chapters[chapter].topics || {}).map(([name, t]) => ({ name, level: t.level, next: t.next }));
      return { chapter, topics, today, dueCount: topics.filter((t) => t.next && t.next <= today).length };
    },
    async rename(userId, { chapter, topic, to }) {
      const name = keyName(to);
      if (!name) throw new BookError('invalid');
      return mutate(userId, (book) => {
        const ch = own(book.chapters, chapter);
        if (!ch) throw new BookError('missing');
        if (topic == null) {
          if (own(book.chapters, name)) throw new BookError('exists');
          book.chapters[name] = ch;
          delete book.chapters[chapter];
          for (const [s, c] of Object.entries(book.sessions)) if (c === chapter) book.sessions[s] = name;
        } else {
          if (!own(ch.topics, topic)) throw new BookError('missing');
          if (own(ch.topics, name)) throw new BookError('exists');
          ch.topics[name] = ch.topics[topic];
          delete ch.topics[topic];
        }
        return { ok: true };
      });
    },
    async remove(userId, { chapter, topic }) {
      return mutate(userId, (book) => {
        const ch = own(book.chapters, chapter);
        if (!ch) throw new BookError('missing');
        if (topic == null) {
          delete book.chapters[chapter];
          for (const [s, c] of Object.entries(book.sessions)) if (c === chapter) delete book.sessions[s];
        } else {
          if (!own(ch.topics, topic)) throw new BookError('missing');
          delete ch.topics[topic];
        }
        return { ok: true };
      });
    },
    /** 只重做答错的:这一章(或全部)答错过、还没掌握的点。 */
    missed(userId, { chapter } = {}) {
      const book = read(userId);
      const out = [];
      for (const [c, ch] of Object.entries(book.chapters)) {
        if (chapter && c !== chapter) continue;
        for (const [topic, t] of Object.entries(ch.topics || {})) if (t.wrong > 0 && t.level !== 'mastered') out.push({ chapter: c, topic });
      }
      return out;
    },
  };
}

/** 导出 CSV(Anki 可导入):正面 = 题目(没有就用知识点),背面 = 章 · 知识点 · 档位。RFC 4180 转义;防公式注入。 */
export function bookCsv(book) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['front', 'back', 'chapter', 'topic', 'level', 'next']];
  for (const [chapter, ch] of Object.entries(book.chapters || {})) {
    for (const [topic, t] of Object.entries(ch.topics || {})) {
      const last = [...(t.history || [])].reverse().find((h) => h.question);
      rows.push([last?.question || topic, `${chapter} · ${topic}`, chapter, topic, t.level, t.next || '']);
    }
  }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
