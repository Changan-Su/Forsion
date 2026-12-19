// Study plugin, UI half. The engine half (tangu-plugins/study) owns the study book; this half only reads it through
// the engine's local routes, and renames, deletes or exports on the person's request. Nothing here sends a message.
const ENGINE = 'study';
const tr = (zh, en) => (ctx.getLocale() === 'en' ? en : zh);
const LEVEL = {
  'not-started': () => tr('未学', 'Not started'),
  learning: () => tr('在学', 'Learning'),
  mastered: () => tr('掌握', 'Mastered'),
};
const levelText = (l) => (LEVEL[l] || LEVEL['not-started'])();

const el = (parent, tag, cls = '', text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  parent?.append(n);
  return n;
};
const short = (d) => (d ? d.slice(5) : '');
const engineReady = () => typeof ctx.tangu?.request === 'function';
async function call(path, init) {
  if (!engineReady()) throw new Error('unavailable');
  const out = await ctx.tangu.request(ENGINE, path, init);
  if (out && typeof out === 'object' && out.error) throw new Error(String(out.error));
  return out;
}
const errorText = (e) =>
  String(e?.message) === 'damaged'
    ? tr('学习本文件读不出来,已原样留着,没有改动。', 'The study book file cannot be read. It was left as it is.')
    : tr('学习本暂时打不开。', 'The study book is unavailable right now.');

// 这条会话在学的那一章:课题条、进度卡、术语表共用,按会话缓存一小会儿
const subjects = new Map();
async function subjectOf(sessionId, fresh = false) {
  const hit = subjects.get(sessionId);
  if (!fresh && hit && Date.now() - hit.at < 4000) return hit.value;
  const value = (await call(`/session/${encodeURIComponent(sessionId)}`))?.subject || null;
  subjects.set(sessionId, { at: Date.now(), value });
  return value;
}

// ── 渲染声明(只收数据;画法由宿主出) ──
ctx.tangu?.registerChatMode?.({
  id: 'study',
  icon: 'graduation-cap',
  views: ['document'],
  process: 'folded',
  prose: ['steps', 'hint', 'terms', 'cite'],
  composer: {
    placeholder: { zh: '说说你的想法,或者问我…', en: 'Share your thinking, or ask me…' },
    quick: [
      { id: 'hint', label: { zh: '给个提示', en: 'Hint' }, insert: { zh: '给我一个提示,先别告诉我答案。', en: "Give me a hint, not the answer yet." } },
      { id: 'lost', label: { zh: '我不懂', en: "I don't get it" }, insert: { zh: '我不懂,直接讲给我听。', en: "I don't get it. Just explain it." } },
      { id: 'retell', label: { zh: '我来复述', en: 'Let me explain' }, insert: { zh: '我用自己的话讲一遍,你逐句帮我对:', en: "Let me explain it in my own words; check each sentence:" } },
      { id: 'quiz', label: { zh: '考考我', en: 'Quiz me' }, insert: { zh: '出一道题考我。', en: 'Give me a question.' } },
    ],
  },
  surround: {
    head: { kind: 'subject', card: 'plugin:forsion-study:subject' },
    rail: { open: 'auto', cards: ['plugin:forsion-study:progress', 'summary', 'sources'] },
  },
  empty: { card: 'plugin:forsion-study:start' },
  terms: async (sessionId) => {
    const s = await subjectOf(sessionId).catch(() => null);
    return s ? s.topics.map((t) => ({ term: t.name, def: `${levelText(t.level)}${t.next ? ' · ' + tr('下次 ', 'next ') + short(t.next) : ''}` })) : [];
  },
});

// ── 卡片 ──
function levelDots(parent, topics) {
  const dots = el(parent, 'span', 'st-dots');
  for (const t of topics.slice(0, 12)) el(dots, 'i', 'st-dot st-' + t.level).title = `${t.name} · ${levelText(t.level)}`;
  return dots;
}

function mountSubject(host, card) {
  let alive = true;
  const box = el(host, 'div', 'st-subject');
  const paint = async () => {
    const s = await subjectOf(card.sessionId).catch(() => null);
    if (!alive) return;
    box.textContent = '';
    if (!s) return void card.update({ hidden: true });
    card.update({ hidden: false });
    el(box, 'b', 'st-chapter', s.chapter);
    levelDots(box, s.topics);
  };
  paint();
  const timer = setInterval(paint, 5000);
  return () => {
    alive = false;
    clearInterval(timer);
    box.remove();
  };
}

function mountProgress(host, card) {
  let alive = true;
  const box = el(host, 'div', 'st-progress');
  const paint = async () => {
    let s;
    try {
      s = await subjectOf(card.sessionId);
    } catch (e) {
      if (!alive) return;
      box.textContent = '';
      el(box, 'p', 'st-muted', errorText(e));
      return;
    }
    if (!alive) return;
    box.textContent = '';
    if (!s) {
      el(box, 'p', 'st-muted', tr('答完第一道题后,这里会列出这一章的知识点。', 'Topics of this chapter show here after the first question.'));
      card.update({ count: null });
      return;
    }
    el(box, 'div', 'st-chapter', s.chapter);
    const counts = { mastered: 0, learning: 0 };
    for (const t of s.topics) if (counts[t.level] !== undefined) counts[t.level]++;
    el(box, 'div', 'st-muted', tr(`掌握 ${counts.mastered} · 在学 ${counts.learning} · 今天到期 ${s.dueCount}`, `Mastered ${counts.mastered} · learning ${counts.learning} · due today ${s.dueCount}`));
    const list = el(box, 'ul', 'st-list');
    for (const t of s.topics) {
      const li = el(list, 'li', 'st-row');
      el(li, 'i', 'st-dot st-' + t.level);
      el(li, 'span', 'st-name', t.name);
      el(li, 'span', 'st-muted', t.next ? short(t.next) : '');
    }
    card.update({ count: s.dueCount || null });
  };
  paint();
  const timer = setInterval(paint, 5000);
  return () => {
    alive = false;
    clearInterval(timer);
    box.remove();
  };
}

function mountStart(host) {
  let alive = true;
  const box = el(host, 'div', 'st-start');
  el(box, 'b', '', tr('从哪儿开始?', 'Where to start?'));
  el(box, 'p', 'st-muted', tr('说说你在学什么、用的哪本教材或哪份讲义。我会先问一两道题看看你会多少,再一次讲一个点。', "Tell me what you're studying and which book or notes you use. I'll ask a question or two to see what you know, then go one point at a time."));
  const due = el(box, 'p', 'st-muted');
  call('/book')
    .then((book) => {
      if (!alive) return;
      const today = new Date();
      const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      let n = 0;
      for (const ch of Object.values(book.chapters || {})) for (const t of Object.values(ch.topics || {})) if (t.next && t.next <= key) n++;
      if (n) due.textContent = tr(`学习本里今天有 ${n} 个点到期,开场会先复习它们。`, `${n} topics in your study book are due today; we'll review them first.`);
    })
    .catch(() => {});
  return () => {
    alive = false;
    box.remove();
  };
}

// 停用 / 卸载时宿主按插件撤掉这些登记(summaryCards.revokeSummaryCards)
if (ctx.summary?.registerCard) {
  ctx.summary.registerCard({ id: 'subject', title: { zh: '课题', en: 'Subject' }, mount: mountSubject });
  ctx.summary.registerCard({ id: 'progress', title: { zh: '学习进度', en: 'Progress' }, mount: mountProgress });
  ctx.summary.registerCard({ id: 'start', title: { zh: '开始学习', en: 'Start' }, mount: mountStart });
}

// ── 结果行:判完一题后对话里那一行 ──
ctx.registerToolResultRenderer?.({
  tool: 'study_record',
  title: () => tr('学习本', 'Study book'),
  match: (c) => !!c.args && typeof c.args === 'object',
  mount(host, c) {
    let r;
    try {
      r = JSON.parse(c.result);
    } catch {
      r = null;
    }
    const row = el(host, 'div', 'st-result');
    if (!r || !r.topic) {
      el(row, 'span', 'st-muted', tr('没有记上', 'Not recorded'));
      return () => row.remove();
    }
    el(row, 'span', r.correct && !r.sawAnswer ? 'st-ok' : 'st-bad', r.correct && !r.sawAnswer ? '✓' : '✗');
    el(row, 'span', 'st-name', r.topic);
    el(row, 'span', 'st-muted', `${levelText(r.level)}${r.next ? ' · ' + tr('下次 ', 'next ') + short(r.next) : ''}`);
    return () => row.remove();
  },
});

// ── 学习本视图 ──
async function exportCsv(status) {
  try {
    const { csv } = await call('/export');
    const name = tr('学习本', 'Study book') + '.csv';
    const folder = typeof ctx.app?.workFolder === 'function' ? ctx.app.workFolder() : null;
    if (folder && typeof ctx.app?.writeFile === 'function') {
      try {
        await ctx.app.writeFile(`${folder}/${name}`, '﻿' + csv);
        status.textContent = tr(`已导出到 ${folder}/${name}`, `Exported to ${folder}/${name}`);
        return;
      } catch {
        // 没有打开的资料库:改成下载
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    status.textContent = tr('已下载', 'Downloaded');
  } catch (e) {
    status.textContent = errorText(e);
  }
}

async function redoMissed(chapter, status) {
  try {
    const { items } = await call(`/missed${chapter ? '?chapter=' + encodeURIComponent(chapter) : ''}`);
    if (!items.length) {
      status.textContent = tr('没有答错过的点。', 'Nothing missed.');
      return;
    }
    const list = items.map((i) => i.topic).join(tr('、', ', '));
    const draft = tr(`只重做我答错过的:${list}。一次一题。`, `Only redo the ones I missed: ${list}. One question at a time.`);
    if (typeof ctx.tangu?.startChatMode === 'function') await ctx.tangu.startChatMode('study', { draft });
    else status.textContent = tr('这个版本不能从这里另开学习会话。', 'This version cannot start a study session from here.');
  } catch (e) {
    status.textContent = errorText(e);
  }
}

function mountBook(host) {
  let alive = true;
  const root = el(host, 'div', 'st-book');
  const head = el(root, 'div', 'st-book-head');
  el(head, 'b', '', tr('学习本', 'Study book'));
  const actions = el(head, 'span', 'st-actions');
  const status = el(root, 'p', 'st-muted');
  const body = el(root, 'div', 'st-book-body');
  const btn = (parent, text, fn) => {
    const b = el(parent, 'button', 'st-btn', text);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  btn(actions, tr('只重做答错的', 'Redo missed'), () => redoMissed(null, status));
  btn(actions, tr('导出 CSV', 'Export CSV'), () => exportCsv(status));
  const ask = (label, value) => {
    const v = window.prompt(label, value);
    return v && v.trim() && v.trim() !== value ? v.trim() : null;
  };
  const act = async (path, payload) => {
    try {
      await call(path, { method: 'POST', body: payload });
      subjects.clear();
      paint();
    } catch (e) {
      status.textContent = String(e?.message) === 'exists' ? tr('已经有这个名字了。', 'That name is taken.') : errorText(e);
    }
  };
  const paint = async () => {
    let book;
    try {
      book = await call('/book');
    } catch (e) {
      if (alive) status.textContent = errorText(e);
      return;
    }
    if (!alive) return;
    body.textContent = '';
    const chapters = Object.entries(book.chapters || {});
    if (!chapters.length) {
      el(body, 'p', 'st-muted', tr('还是空的。在学习模式里答过题,这里就会按章列出来。', 'Empty for now. Topics show here by chapter once you answer questions in study mode.'));
      return;
    }
    for (const [chapter, ch] of chapters) {
      const sec = el(body, 'section', 'st-sec');
      const h = el(sec, 'div', 'st-sec-head');
      el(h, 'b', '', chapter);
      const a = el(h, 'span', 'st-actions');
      btn(a, tr('重做答错的', 'Redo missed'), () => redoMissed(chapter, status));
      btn(a, tr('改名', 'Rename'), () => {
        const to = ask(tr('章名', 'Chapter name'), chapter);
        if (to) act('/rename', { chapter, to });
      });
      btn(a, tr('删除', 'Delete'), () => {
        if (window.confirm(tr(`删除「${chapter}」和它的全部记录?`, `Delete "${chapter}" and all its records?`))) act('/remove', { chapter });
      });
      const list = el(sec, 'ul', 'st-list');
      for (const [topic, t] of Object.entries(ch.topics || {})) {
        const li = el(list, 'li', 'st-row');
        el(li, 'i', 'st-dot st-' + t.level);
        el(li, 'span', 'st-name', topic);
        el(li, 'span', 'st-muted', `${levelText(t.level)}${t.next ? ' · ' + short(t.next) : ''}`);
        const ra = el(li, 'span', 'st-actions st-row-actions');
        btn(ra, tr('改名', 'Rename'), () => {
          const to = ask(tr('知识点', 'Topic'), topic);
          if (to) act('/rename', { chapter, topic, to });
        });
        btn(ra, tr('删除', 'Delete'), () => {
          if (window.confirm(tr(`删除「${topic}」?`, `Delete "${topic}"?`))) act('/remove', { chapter, topic });
        });
      }
    }
  };
  paint();
  return () => {
    alive = false;
    root.remove();
  };
}

ctx.registerView({ id: 'book', title: { zh: '学习本', en: 'Study book' }, icon: 'graduation-cap', mount: mountBook });

ctx.addStyle?.(`
.st-subject{display:flex;align-items:center;gap:8px;min-width:0}
.st-subject .st-chapter{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}
.st-dots{display:inline-flex;gap:3px}
.st-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--border-strong,var(--text-faint));flex:none}
.st-dot.st-learning{background:var(--warning,#9a6a12)}
.st-dot.st-mastered{background:var(--success,#2f7d4f)}
.st-progress,.st-start{display:grid;gap:6px;font-size:var(--ui-font-body)}
.st-muted{color:var(--text-muted);font-size:var(--ui-font-meta);margin:0}
.st-list{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.st-row{display:flex;align-items:center;gap:8px;min-width:0}
.st-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st-result{display:flex;align-items:center;gap:8px;font-size:var(--ui-font-meta)}
.st-ok{color:var(--success,#2f7d4f)}
.st-bad{color:var(--danger,#b4472f)}
.st-book{display:grid;gap:12px;max-width:720px;margin:0 auto;padding:16px 20px 28px;align-content:start;user-select:text}
.st-book-head,.st-sec-head{display:flex;align-items:center;gap:8px}
.st-book-head>b{font-size:var(--ui-font-title,16px)}
.st-actions{margin-left:auto;display:inline-flex;gap:6px}
.st-sec{display:grid;gap:6px;padding-top:8px;border-top:1px solid var(--border)}
.st-btn{border:none;background:none;color:var(--text-muted);font:inherit;font-size:var(--ui-font-meta);padding:2px 6px;border-radius:var(--radius-sm,6px);cursor:pointer}
.st-btn:hover{background:var(--bg-hover);color:var(--text)}
.st-row-actions{opacity:0}
.st-row:hover .st-row-actions,.st-row:focus-within .st-row-actions{opacity:1}
`);
