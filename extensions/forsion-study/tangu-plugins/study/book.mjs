// 学习本:每个账号一份 <dataDir>/<userId>/book.json。只有引擎这半写它(两个工具 + 界面半经路由来的改名 / 删除)。
// 同一进程内同一账号的读改写串行排队;两个引擎进程共用一个数据目录时不保证,后写的会盖掉先写的。
// 先写临时文件、fsync,再 rename,再 fsync 所在目录。读不出、解析不了或结构不对 = 报错停下,
// 不当空学习本写回覆盖(读失败 ≠ 空)。档位和下次复习日期由这里按固定表算,不让模型拍。
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const INTERVALS = [3, 7, 14, 30];
export const LEVELS = ['not-started', 'learning', 'mastered'];
const MAX_HISTORY = 20;
const MAX_TEXT = 300;
const SAFE_USER = /^[A-Za-z0-9._@-]{1,128}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class BookError extends Error {}

const clip = (v, n = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
// 章名、知识点名是模型 / 界面给的,要当对象键用:原型链上的名字一律拒,读的时候也只认自有键。
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** 不是字符串 → invalid;空串或保留名 → name。 */
const keyName = (v) => {
  if (typeof v !== 'string') throw new BookError('invalid');
  const k = clip(v, 120);
  if (!k || RESERVED_KEYS.has(k)) throw new BookError('name');
  return k;
};
const softKey = (v) => {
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

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isDayOrNull = (v) => v === null || (typeof v === 'string' && DAY.test(v));
const okKey = (k) => !RESERVED_KEYS.has(k);
function validTopic(t) {
  return isPlain(t)
    && LEVELS.includes(t.level)
    && Number.isInteger(t.step) && t.step >= -1 && t.step < INTERVALS.length
    && isCount(t.streak)
    && isDayOrNull(t.next)
    && isDayOrNull(t.lastRightDay)
    && isCount(t.wrong)
    && (t.lastWrong === undefined || typeof t.lastWrong === 'boolean')
    && Array.isArray(t.confusedWith) && t.confusedWith.every((c) => typeof c === 'string')
    && Array.isArray(t.history) && t.history.every(isPlain);
}
/** 每一层都核;任何一处不对整本当坏的。 */
function validBook(b) {
  if (!isPlain(b) || b.version !== 1 || !isPlain(b.chapters) || !isPlain(b.sessions)) return false;
  for (const [s, c] of Object.entries(b.sessions)) if (!okKey(s) || typeof c !== 'string') return false;
  for (const [name, ch] of Object.entries(b.chapters)) {
    if (!okKey(name) || !isPlain(ch) || !isPlain(ch.topics)) return false;
    for (const [topic, t] of Object.entries(ch.topics)) if (!okKey(topic) || !validTopic(t)) return false;
  }
  return true;
}

/** lstat:不存在 → null;别的错误 → damaged(读不到 ≠ 没有)。 */
function lstatOrNull(p) {
  try {
    return lstatSync(p);
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw new BookError('damaged');
  }
}

/** 选择要改 / 删的对象:scope 必须写明,操作知识点要带字符串 topic。 */
function targetOf(args) {
  if (!isPlain(args) || typeof args.chapter !== 'string') throw new BookError('invalid');
  if (args.scope === 'chapter') return { chapter: args.chapter, topic: null };
  if (args.scope === 'topic' && typeof args.topic === 'string') return { chapter: args.chapter, topic: args.topic };
  throw new BookError('invalid');
}

const topicNameExists = (book, name) => Object.values(book.chapters).some((ch) => own(ch.topics, name));
/** 名字已经对不上任何知识点时,把各条目 confusedWith 里的它改名(to)或删掉(to = null)。 */
function relinkConfused(book, from, to) {
  if (topicNameExists(book, from)) return; // 别的章还有同名知识点,引用仍有效
  for (const ch of Object.values(book.chapters)) {
    for (const [name, t] of Object.entries(ch.topics)) {
      if (!t.confusedWith.includes(from)) continue;
      const next = [];
      for (const c of t.confusedWith) {
        const v = c === from ? to : c;
        if (v && v !== name && !next.includes(v)) next.push(v);
      }
      t.confusedWith = next;
    }
  }
}

export function createBook(dataDir) {
  const queues = new Map();
  const userDir = (userId) => {
    const u = String(userId || '');
    if (!SAFE_USER.test(u) || u === '.' || u === '..') throw new BookError('identity');
    return join(dataDir, u);
  };
  /** 账号目录和 book.json 都不许是符号链接。返回 book.json 是否存在。 */
  const checkPaths = (dir, f) => {
    const d = lstatOrNull(dir);
    if (!d) return false;
    if (d.isSymbolicLink() || !d.isDirectory()) throw new BookError('damaged');
    const s = lstatOrNull(f);
    if (!s) return false;
    if (s.isSymbolicLink() || !s.isFile()) throw new BookError('damaged');
    return true;
  };
  const read = (userId) => {
    const dir = userDir(userId);
    const f = join(dir, 'book.json');
    if (!checkPaths(dir, f)) return emptyBook();
    let parsed;
    try { parsed = JSON.parse(readFileSync(f, 'utf8')); } catch { throw new BookError('damaged'); }
    if (!validBook(parsed)) throw new BookError('damaged');
    return parsed;
  };
  const write = (userId, book) => {
    const dir = userDir(userId);
    const f = join(dir, 'book.json');
    mkdirSync(dir, { recursive: true });
    checkPaths(dir, f);
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    const buf = Buffer.from(JSON.stringify(book, null, 1), 'utf8');
    const fd = openSync(tmp, 'wx');
    try {
      try {
        // writeSync 可能只写进一部分(磁盘满等),循环到全部写完
        let off = 0;
        while (off < buf.length) {
          const n = writeSync(fd, buf, off, buf.length - off);
          if (!(n > 0)) throw new BookError('unavailable');
          off += n;
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, f);
    } catch (e) {
      try { unlinkSync(tmp); } catch {}
      throw e;
    }
    // 换名要落到目录项上才算数;Windows 打不开目录就跳过
    let dfd = null;
    try {
      dfd = openSync(dir, 'r');
    } catch (e) {
      if (process.platform !== 'win32') throw e;
    }
    if (dfd !== null) {
      try { fsyncSync(dfd); } finally { closeSync(dfd); }
    }
  };
  /** 同一个账号的读改写排队,同一进程里两次并发 study_record 都不丢。 */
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
      const correct = args.correct === true;
      const sawAnswer = args.sawAnswer === true;
      const right = correct && !sawAnswer;
      return mutate(userId, (book) => {
        const today = dayOf(now);
        const ch = own(book.chapters, chapter) || (book.chapters[chapter] = { topics: Object.create(null) });
        const t = own(ch.topics, topic) || (ch.topics[topic] = { level: 'not-started', step: -1, streak: 0, lastRightDay: null, next: null, wrong: 0, lastWrong: false, confusedWith: [], history: [] });
        const before = t.level;
        const wrongBefore = t.lastWrong === true;
        if (right) {
          // 同一天再答对不推间隔、不算连对(间隔复习要隔开才算数);同一天对、错、再对,下次仍是明天
          if (t.lastRightDay !== today) {
            t.streak = t.streak > 0 ? t.streak + 1 : 1;
            t.step = Math.min(t.step + 1, INTERVALS.length - 1);
            t.next = addDays(today, INTERVALS[t.step]);
          }
          t.lastRightDay = today;
          t.level = t.streak >= 2 ? 'mastered' : 'learning';
          t.lastWrong = false;
        } else {
          // 答错和看答案过的都按答错算:回到在学、明天再考。lastRightDay 留着,同一天再答对不推间隔
          t.level = 'learning';
          t.step = -1;
          t.streak = 0;
          t.next = addDays(today, 1);
          t.wrong += 1;
          t.lastWrong = true;
          const confused = softKey(args.confusedWith);
          if (confused && confused !== topic && !t.confusedWith.includes(confused)) t.confusedWith = [...t.confusedWith, confused].slice(-3);
        }
        t.history = [...t.history, { at: today, correct, sawAnswer, sessionId: String(sessionId || ''), ...(clip(args.question) ? { question: clip(args.question) } : {}) }].slice(-MAX_HISTORY);
        if (sessionId && !RESERVED_KEYS.has(String(sessionId))) book.sessions[String(sessionId)] = chapter;
        const changed = before !== t.level;
        const stuck = !right && wrongBefore;
        return {
          chapter, topic, level: t.level, next: t.next, correct, sawAnswer,
          ...(changed || stuck ? { memory: stuck
            ? `Wrong twice in a row on "${topic}". Memory keeps one entry per chapter: what was studied and where the user is stuck. If "${chapter}" has no entry yet, add one with remember; otherwise update that entry to say the user is stuck here.`
            : `"${topic}" is now ${t.level} in the study book. Memory keeps one entry per chapter: what was studied and where the user is stuck, in one or two sentences, without levels, scores, questions or answers. If "${chapter}" has no entry yet, add one with remember; otherwise update that entry.` } : {}),
        };
      });
    },
    /** 到期的知识点(下次日期 ≤ 今天,含逾期),带上次的题和易混点。最多 10 条。只读。 */
    due(userId, args = {}, now = new Date()) {
      const book = read(userId);
      const today = dayOf(now);
      const want = clip(args.chapter, 120);
      const out = [];
      for (const [chapter, ch] of Object.entries(book.chapters)) {
        if (want && chapter !== want) continue;
        for (const [topic, t] of Object.entries(ch.topics)) {
          if (!t.next || t.next > today) continue;
          const last = [...t.history].reverse().find((h) => h.question);
          out.push({ chapter, topic, level: t.level, next: t.next, ...(last ? { lastQuestion: last.question } : {}), ...(t.confusedWith.length ? { confusedWith: t.confusedWith } : {}) });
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
      const topics = Object.entries(book.chapters[chapter].topics).map(([name, t]) => ({ name, level: t.level, next: t.next }));
      return { chapter, topics, today, dueCount: topics.filter((t) => t.next && t.next <= today).length };
    },
    /** args: { scope: 'chapter' | 'topic', chapter, topic?, to }。 */
    async rename(userId, args) {
      const { chapter, topic } = targetOf(args);
      const name = keyName(args.to);
      return mutate(userId, (book) => {
        const ch = own(book.chapters, chapter);
        if (!ch) throw new BookError('missing');
        if (topic === null) {
          if (own(book.chapters, name)) throw new BookError('exists');
          book.chapters[name] = ch;
          delete book.chapters[chapter];
          for (const [s, c] of Object.entries(book.sessions)) if (c === chapter) book.sessions[s] = name;
        } else {
          if (!own(ch.topics, topic)) throw new BookError('missing');
          if (own(ch.topics, name)) throw new BookError('exists');
          ch.topics[name] = ch.topics[topic];
          delete ch.topics[topic];
          relinkConfused(book, topic, name);
        }
        return { ok: true };
      });
    },
    /** args: { scope: 'chapter' | 'topic', chapter, topic? }。 */
    async remove(userId, args) {
      const { chapter, topic } = targetOf(args);
      return mutate(userId, (book) => {
        const ch = own(book.chapters, chapter);
        if (!ch) throw new BookError('missing');
        if (topic === null) {
          const gone = Object.keys(ch.topics);
          delete book.chapters[chapter];
          for (const [s, c] of Object.entries(book.sessions)) if (c === chapter) delete book.sessions[s];
          for (const g of gone) relinkConfused(book, g, null);
        } else {
          if (!own(ch.topics, topic)) throw new BookError('missing');
          delete ch.topics[topic];
          relinkConfused(book, topic, null);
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
        for (const [topic, t] of Object.entries(ch.topics)) if (t.wrong > 0 && t.level !== 'mastered') out.push({ chapter: c, topic });
      }
      return out;
    },
  };
}

/**
 * 导出 CSV(Anki 可导入)。列:front = 上次的题(没有就用知识点名),back = 「章 · 知识点」,
 * 另有 chapter、topic、level(档位)、next(下次日期)四列。RFC 4180 转义;
 * 开头是公式符号(含全角 ＝ ＋ － ＠)的格子前加单引号。
 */
export function bookCsv(book) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r＝＋－＠]/.test(s)) s = "'" + s;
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
