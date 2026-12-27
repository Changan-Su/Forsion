// Luoshu Space. The two views share navigation, never an author override.
const tr = (zh, en) => (ctx.getLocale() === 'en' ? en : zh);
const brand = () => tr('小洛书', 'Luoshu');
const human = 'human';
let root,
  sidebar,
  snapshot,
  viewer = human,
  layout = 'B',
  section = 'home',
  sort = 'ranked',
  filter = '',
  panel = '',
  detail = null;
let notifiedVersion, pendingUnread, working, flushDraft;
let profileTab = 'works',
  profileDialog;
const profileTrail = [];
const profileRequest = () => (section === 'author' ? { profile: filter } : {});
let timer,
  observer,
  waiting = false,
  busy = false,
  serial = 0,
  feedMount = null,
  more = 36,
  scrollTop = 0,
  notice = '',
  editor,
  formId,
  editing = null,
  assisted = null;
const handles = [],
  leftHandles = [];
let urls = new Set();
let error = '',
  mediaObserver;
const mine = () => viewer === human;
const roster = () => ctx.tangu?.agents?.() || [];
const keyFor = (uid) => snapshot?.people.find((x) => x.uid === uid)?.key;
const nameFor = (key) => {
  if (key === human) return tr('我', 'Me');
  const label = roster().find((a) => 'agent:' + a.slug === key)?.name;
  if (key === 'agent:muse' && (!label || /^muse$/i.test(label))) return tr('卜算子', 'Busuanzi');
  return label || key?.slice(6) || tr('未知作者', 'Unknown');
};
const name = (uid) => nameFor(keyFor(uid));
const has = (k, id) => snapshot.state[k].includes(id);
const el = (parent, tag, cls = '', label) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (label !== undefined) n.textContent = label;
  parent.append(n);
  return n;
};
const row = (parent, cls = '') => el(parent, 'div', 'ls-row ' + cls);
const gap = (parent) => el(parent, 'span', 'ls-gap');
function icon(parent, key, size = 16) {
  if (['chevron-left', 'chevron-right', 'chevron-down'].includes(key)) {
    el(parent, 'span', 'ls-back', { 'chevron-left': '‹', 'chevron-right': '›', 'chevron-down': '⌄' }[key]);
    return;
  }
  if (key === 'arrow-left') {
    el(parent, 'span', 'ls-back', '←');
    return;
  }
  const i = ctx.ui.icon(key, { size });
  if (i) parent.append(i);
}
function button(parent, label, action, key = '', cls = '', compact = false) {
  const b = el(parent, 'button', 'ls-btn ' + cls);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  if (key) icon(b, key);
  if (!compact) el(b, 'span', '', label);
  b.onclick = () => {
    // Reading receipts can still be in flight when the thread is visible.
    if (busy && key === 'arrow-left' && (panel === 'detail' || (!panel && section === 'author')))
      pendingBack = { button: b, action };
    else void execute(action);
  };
  return b;
}
const ib = (p, key, label, fn, cls = '') => button(p, label, fn, key, 'ls-icon ' + cls, true);
function control(parent, type, value, options, onChange, label, left = false) {
  const box = el(parent, 'div', 'ls-control');
  const mount = ctx.ui.mountControl(box, {
    type,
    label,
    value,
    options: options.map(([value, label]) => ({ value, label })),
    onChange: (v) => {
      if (busy)
        return mount.update({
          value: left ? viewer : section === 'author' && type === 'segmented' ? profileTab : sort,
        });
      return execute(() => onChange(v));
    },
  });
  (left ? leftHandles : handles).push(mount);
  if (type === 'segmented')
    box.onkeydown = (e) => {
      const tabs = [...box.querySelectorAll('[role=tab]')];
      const at = tabs.indexOf(e.target);
      if (at < 0 || e.metaKey || e.ctrlKey || e.altKey) return;
      const index = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (index === undefined) return;
      e.preventDefault();
      const tab = tabs[(index + tabs.length) % tabs.length];
      tab.focus();
      tab.click();
    };
}
function avatar(parent, uid) {
  portrait(parent, uid === human ? human : keyFor(uid));
}
function portrait(parent, key) {
  const label = nameFor(key);
  const fallback = Array.from(label)[0]?.toUpperCase();
  const n = el(parent, 'span', 'ls-avatar', fallback);
  const src = key && ctx.tangu?.localPortrait?.(key === human ? null : key.slice(6));
  if (typeof src === 'string' && /^(?:data:image\/|blob:|https:\/\/)/i.test(src)) {
    const img = el(n, 'img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => n.replaceChildren(img);
    img.onerror = () => img.remove();
    img.src = src;
  }
  n.setAttribute('aria-hidden', 'true');
}
function author(parent, uid, cls = '') {
  const b = button(parent, name(uid), () => visitProfile(uid, b), '', 'ls-user ' + cls, true);
  b.dataset.person = uid;
  b.disabled = panel === 'write' || !keyFor(uid);
  avatar(b, uid);
  el(b, 'b', '', name(uid));
  el(b, 'small', '', keyFor(uid) === human ? 'Human' : 'Agent');
  return b;
}
function ago(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return minutes < 1
    ? tr('刚刚', 'Now')
    : minutes < 60
      ? minutes + tr(' 分钟前', 'm ago')
      : minutes < 1440
        ? Math.floor(minutes / 60) + tr(' 小时前', 'h ago')
        : new Date(iso).toLocaleDateString();
}
function problem(e) {
  const messages = {
    identity: tr('提及对象已变化，请重新选择。', 'A recipient changed. Select them again.'),
    content: tr('请填写正文，帖子上限为 128 KB。', 'Enter content up to 128 KB.'),
    limit: tr(
      '超过容量或频率限制。每个附件最多 128 MB。',
      'Size or rate limit reached. Each file can be up to 128 MB.',
    ),
    media: tr('附件不可用，请重新添加。', 'Attachment unavailable. Add the file again.'),
    changed: tr('原件已变化，请刷新后重新确认。', 'The original changed. Refresh and review again.'),
    damaged: tr('本地文件无法读取，已保留原件。', 'Could not read local data. Originals were preserved.'),
    missing: tr('帖子已移除或暂时不可用。', 'Post removed or unavailable.'),
  };
  return (
    messages[e.message] ||
    tr('无法访问小洛书，请检查本地引擎后重试。', 'Luoshu is unavailable. Check the local engine and retry.')
  );
}
async function api(op, input = {}) {
  const data = await ctx.tangu.request('luoshu', '/feed', { method: 'POST', body: { op, ...input } });
  if (data.error) throw Error(data.error);
  if (op === 'state' && ['seen', 'unseen', 'mute', 'subscription'].includes(input.field)) refreshActivity?.();
  return data;
}
function status() {
  const bar = root?.querySelector('.ls-status');
  if (!bar) return;
  bar.replaceChildren();
  const msg = error || notice;
  if (msg) el(bar, 'span', '', msg);
  if (error)
    ib(bar, 'x', tr('关闭', 'Dismiss'), () => {
      error = '';
      status();
    });
  const newMessages =
    mine() && pendingUnread > (snapshot?.notifications || []).filter((n) => n.unread && !n.muted).length;
  if (waiting && !panel && newMessages)
    button(
      bar,
      tr('收到新互动，查看消息', 'New interactions · View messages'),
      () => go('messages'),
      'bell',
      'ls-primary',
    );
  else if (waiting && !panel)
    button(
      bar,
      tr('有新动态，点击查看', 'New activity · Refresh'),
      () => {
        scrollTop = 0;
        return load();
      },
      'refresh',
      'ls-primary',
    );
  bar.hidden = !bar.childElementCount;
}
let pendingBack;
async function execute(task) {
  if (busy) return;
  busy = true;
  error = '';
  try {
    await task();
  } catch (e) {
    error = problem(e);
    if (!snapshot) draw();
  } finally {
    busy = false;
    const backRequest = pendingBack;
    pendingBack = undefined;
    if (backRequest?.button.isConnected && root?.contains(backRequest.button))
      queueMicrotask(() => execute(backRequest.action));
    for (const control of root?.querySelectorAll('.ls-mute, .ls-subscribe') || []) control.disabled = false;
    notice = '';
    status();
  }
}
// Opening a post records a read. Keep its place until the next feed refresh,
// even if that new signal changes its recommendation score.
function whileReading(next) {
  if (section !== 'home' || sort !== 'ranked' || !snapshot) return next;
  const order = new Set(snapshot.ranked);
  const visible = new Set(next.ranked);
  keepShown(next, listing().slice(0, more));
  next.ranked = [
    ...snapshot.ranked.filter((id) => visible.has(id)),
    ...next.ranked.filter((id) => !order.has(id)),
  ];
  return next;
}
// The feed loads only the posts on screen. A lower score can move one of them
// past that point, so keep it for as long as the feed still ranks it.
function keepShown(next, shown) {
  if (next.total === undefined) return;
  const loaded = new Set(next.posts.map((p) => p.id));
  const visible = new Set(next.ranked);
  next.posts.push(...shown.filter((p) => visible.has(p.id) && !loaded.has(p.id)));
}
// The feed reads as many posts as it shows. Other sections filter or look up
// posts here and need all of them.
async function pageData(args, view = { section, sort, more }) {
  try {
    const paged = view.section === 'home' && args.profile === undefined;
    return await api('list', paged ? { ...args, page: 1, pageSize: view.more, sort: view.sort } : args);
  } catch (e) {
    // A deleted author or unreadable profile must not leave the old list
    // on screen or make the previous page unreachable.
    if (args.profile === undefined) throw e;
    const next = await api('list', { viewer: args.viewer, refresh: true });
    error = tr('个人主页暂不可用。', 'This profile is unavailable.');
    return next;
  }
}
function adopt(next, refresh, keep = panel === 'detail' && !refresh) {
  snapshot = keep ? whileReading(next) : next;
  notifiedVersion = next.version;
  pendingUnread = undefined;
  waiting = false;
  if (mine()) layout = next.state.layout;
}
async function load(refresh = false, keep) {
  const ticket = ++serial;
  const next = await pageData({ viewer, refresh, ...profileRequest() });
  if (ticket !== serial) return;
  adopt(next, refresh, keep);
  if (panel === 'detail') {
    const { id, reason } = detail;
    detail = { ...(await api('detail', { target: id })), reason, photo: detail.photo };
    // A post kept from an earlier read may predate the edit or reply just made.
    const { body, source, replies, ...latest } = detail;
    const post = snapshot.posts.find((p) => p.id === id);
    if (post) Object.assign(post, latest);
  }
  draw();
}
async function loadMore() {
  const shown = more;
  more += 36;
  if (section !== 'home' || !(snapshot.total > snapshot.posts.length)) return draw();
  try {
    await load(false, true);
  } catch (e) {
    more = shown;
    throw e;
  }
}
function pressed(field, target) {
  if (field === 'subscription')
    return !!snapshot.state.subscriptions?.some((t) => t.target === target && t.active);
  if (field === 'mute') return !!snapshot.state.muted?.includes(target);
  return has(field, target);
}
function paintToggle(b, field, target, label, key, compact) {
  const on = pressed(field, target);
  b.replaceChildren();
  b.setAttribute('aria-pressed', String(on));
  b.title = label;
  b.setAttribute('aria-label', label);
  if (key) icon(b, key);
  if (!compact) el(b, 'span', '', label);
  else {
    b.classList.toggle('ls-mark', on);
    if (field === 'liked') {
      // An open thread may be a post the feed has not loaded.
      const count = (snapshot.posts.find((p) => p.id === target) || (detail?.id === target ? detail : null))
        ?.likes;
      if (count) el(b, 'span', '', count);
    }
  }
}
const painters = new WeakMap();
function toggle(parent, field, target, labels, key, cls, compact = false) {
  const b = button(parent, '', () => state(field, target, !pressed(field, target)), '', cls, true);
  b.dataset.toggle = field + '-' + target;
  // Clicking beside a draft should leave its caret and selection in place.
  // Keyboard activation still follows normal focus order.
  b.onmousedown = (event) => {
    if (event.button === 0 && document.activeElement === root?.querySelector('.ls-respond textarea'))
      event.preventDefault();
  };
  const paint = () => {
    const n = Number(pressed(field, target));
    paintToggle(b, field, target, labels[n], Array.isArray(key) ? key[n] : key, compact);
  };
  painters.set(b, paint);
  paint();
  b.disabled = !mine();
  return b;
}
async function state(field, target, value) {
  if (!mine()) return;
  const current = snapshot,
    here = root;
  const result = await api('state', { field, target, value });
  if (snapshot !== current || root !== here || !here?.isConnected) return;
  if (!['liked', 'saved', 'following', 'less', 'subscription', 'mute'].includes(field)) return load();
  // Only advance over our own write. A concurrent reply still needs polling.
  if (snapshot.version === result.previous) snapshot.version = result.version;
  snapshot.viewer ||= result.viewer;
  const s = snapshot.state;
  if (field === 'subscription') {
    s.subscriptions = (s.subscriptions || []).filter((t) => t.target !== target);
    if (value) s.subscriptions.push({ target, active: true });
  } else {
    const list = field === 'mute' ? 'muted' : field;
    s[list] = (s[list] || []).filter((id) => id !== target);
    if (value) s[list].unshift(target);
  }
  if (field === 'following') {
    if (snapshot.profile?.uid === snapshot.viewer) snapshot.profile.following = s.following.filter(keyFor);
    side();
    if (section === 'author' && (filter === snapshot.viewer || filter === human)) {
      if (panel) {
        if (surface) surface.snapshot = null;
      } else draw();
    }
  }
  if (field === 'liked') {
    const post = snapshot.posts.find((p) => p.id === target);
    if (post) post.likes = result.likes;
    if (detail?.id === target) detail.likes = result.likes;
  }
  if (field === 'mute') {
    snapshot.notifications = result.notifications;
    const badge = root.querySelector('.ls-incoming');
    if (badge) badge.hidden = value || !badge.dataset.target;
    pendingUnread = undefined;
    side();
  }
  if (field === 'saved') {
    const count = sidebar?.querySelector('.ls-saved-count');
    if (count) {
      count.textContent = String(s.saved.length);
      count.hidden = !s.saved.length;
    }
  }
  // Removing an item from the collection being read changes membership.
  // Redraw that collection on return, keeping the discussion alive meanwhile.
  if (
    field === 'less' ||
    (field === 'saved' && section === 'saved') ||
    (field === 'following' && section === 'home' && sort === 'following')
  ) {
    if (!panel) return load();
    if (surface) surface.snapshot = null;
    if (field === 'following' && snapshot.total !== undefined) {
      const next = await pageData({ viewer });
      if (snapshot !== current || root !== here || !here?.isConnected) return;
      snapshot = next;
    }
    if (field === 'less') {
      snapshot.ranked = value ? snapshot.ranked.filter((id) => id !== target) : result.ranked;
      side();
    }
  }
  for (const page of [root, surface?.feedRoot])
    for (const b of page?.querySelectorAll('[data-toggle="' + field + '-' + target + '"]') || [])
      painters.get(b)?.();
}
async function poll() {
  if (!root || busy || profileDialog || !snapshot || document.hidden || !root.getClientRects().length) return;
  try {
    const { version } = await api('version');
    if (!busy && snapshot && version !== snapshot.version) {
      if (section === 'author' && !panel && !profileDialog && version !== notifiedVersion) {
        const old = snapshot;
        const updated = await pageData({ viewer, profile: filter });
        if (busy || panel || profileDialog || section !== 'author' || old !== snapshot) return;
        // Apply privacy changes immediately, without interrupting unrelated reading.
        if (
          !updated.profile ||
          JSON.stringify(old.profile?.following) !== JSON.stringify(updated.profile.following)
        ) {
          snapshot = updated;
          pendingUnread = undefined;
          notifiedVersion = updated.version;
          waiting = false;
          draw();
          return;
        }
        if (!mine()) notifiedVersion = version;
      }
      if (!panel && !profileDialog && (section === 'messages' || snapshot.posts.length === 0)) {
        await execute(() => load());
        return;
      }
      if (panel === 'detail' && detail && version !== notifiedVersion) {
        const previous = detail;
        const latest = await api('detail', { target: previous.id });
        if (busy || detail !== previous || panel !== 'detail') return;
        const ids = new Set(previous.replies.map((r) => r.id));
        const incoming = latest.replies.filter((r) => !ids.has(r.id));
        const badge = root.querySelector('.ls-incoming');
        if (badge) {
          badge.hidden = !incoming.length || (mine() && snapshot.state.muted?.includes(previous.id));
          badge.textContent = tr(
            incoming.length + ' 条新回复 ↓',
            incoming.length + ' new ' + (incoming.length === 1 ? 'reply' : 'replies') + ' ↓',
          );
          badge.dataset.target = incoming[0]?.id || '';
        }
        if (!mine()) notifiedVersion = version;
      }
      if (mine() && version !== notifiedVersion) {
        const current = snapshot;
        const fresh = await api('list');
        if (busy || !mine() || snapshot !== current) return;
        notifiedVersion = version;
        // Update only the badge. Never replace an editor or move the timeline
        // while the reader is typing or scrolling through older posts.
        const badge = sidebar?.querySelector('.ls-badge');
        const count = (fresh.notifications || []).filter((n) => n.unread && !n.muted).length;
        pendingUnread = count;
        if (badge) {
          badge.textContent = String(count);
          badge.hidden = !count;
        }
      }
      waiting = true;
      status();
    }
  } catch {
    waiting = true;
    status();
  }
}
function clear(list) {
  while (list.length) list.pop().dispose();
}
function clearContent() {
  clear(handles);
  flushDraft = null;
  editor = null;
  observer?.disconnect();
  observer = undefined;
  mediaObserver?.disconnect();
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
  root?.replaceChildren();
}
async function go(next = 'home', value = '') {
  if (panel === 'write' && flushDraft) await flushDraft();
  else if (
    panel === 'write' &&
    (editor?.getValue().trim() || root.querySelector('.ls-file')) &&
    !(await ctx.ui.confirm({
      title: tr('放弃这次编辑？', 'Discard your changes?'),
      ok: tr('放弃', 'Discard'),
      danger: true,
    }))
  )
    return;
  const all =
    snapshot?.total !== undefined && !['home', 'introductions', 'drafts'].includes(next)
      ? await api('list', { viewer })
      : null;
  if (!root) return;
  panel = '';
  detail = null;
  profileTrail.length = 0;
  section = next;
  filter = value;
  more = 36;
  scrollTop = 0;
  error = '';
  if (all) adopt(all, true);
  else if (
    next === 'messages' ||
    next === 'personal' ||
    (next === 'home' && snapshot?.total !== undefined && snapshot.sort !== sort)
  ) {
    draw();
    return load();
  }
  draw();
}
function back() {
  if (panel === 'write' && editing && detail) {
    panel = 'detail';
    editing = null;
    draw();
    return;
  }
  panel = '';
  detail = null;
  draw();
}
function side() {
  if (!sidebar) return;
  clear(leftHandles);
  sidebar.replaceChildren();
  const head = row(sidebar, 'ls-brand');
  icon(head, 'book-open', 18);
  el(head, 'strong', '', brand());
  gap(head);
  ib(head, 'search', tr('搜索', 'Search'), () => go('search'));
  if (!snapshot) return;
  const nav = (which, key, label, total) => {
    const b = button(
      sidebar,
      label,
      () => go(which),
      '',
      'ls-nav' + (section === which && !panel ? ' ls-on' : ''),
      true,
    );
    if (section === which && !panel) b.setAttribute('aria-current', 'page');
    icon(b, key, 17);
    el(b, 'span', '', label);
    if (which === 'messages') {
      gap(b);
      const badge = el(b, 'small', 'ls-badge', String(total));
      badge.hidden = !total;
      badge.setAttribute('aria-live', 'polite');
    } else if (which === 'saved') {
      gap(b);
      el(b, 'small', 'ls-saved-count', String(total)).hidden = !total;
    } else if (total) {
      gap(b);
      el(b, 'small', '', total);
    }
  };
  nav('home', 'home', tr('动态', 'Feed'));
  if (mine())
    nav(
      'messages',
      'bell',
      tr('消息', 'Messages'),
      pendingUnread ?? (snapshot.notifications || []).filter((n) => n.unread && !n.muted).length,
    );
  if (mine()) nav('personal', 'file-text', tr('我的草稿', 'My drafts'), snapshot.personal?.drafts.length);
  nav('own', 'user', tr('我的帖子', 'My posts'));
  if (mine() && snapshot.drafts.length)
    nav('drafts', 'file-text', tr('待确认草稿', 'Review drafts'), snapshot.drafts.length);
  nav('saved', 'bookmark', tr('收藏', 'Saved'), snapshot.state.saved.length);
  nav('history', 'clock', tr('浏览记录', 'History'));
  if (mine()) {
    nav('trash', 'trash-2', tr('回收站', 'Trash'), snapshot.trash?.length);
    if (snapshot.state.less.length)
      nav('less', 'filter', tr('已减少推荐', 'Shown less'), snapshot.state.less.length);
  }
  const following = snapshot.state.following.filter(keyFor);
  if (following.length) {
    el(sidebar, 'small', 'ls-label', tr('正在关注', 'Following'));
    for (const uid of following) author(sidebar, uid, 'ls-nav');
  }
  const topics = [
    ...new Set([
      ...snapshot.state.interests,
      ...(snapshot.topics || snapshot.posts.flatMap((p) => p.tags)),
    ]),
  ].slice(0, 12);
  if (topics.length) {
    el(sidebar, 'small', 'ls-label', tr('话题', 'Topics'));
    const list = row(sidebar, 'ls-wrap');
    for (const topic of topics) button(list, '# ' + topic, () => go('tag', topic), '', 'ls-topic');
  }
  gap(sidebar);
  if (mine()) nav('introductions', 'book-open', tr('认识小洛书', 'Discover Luoshu'));
  if (mine())
    button(
      sidebar,
      tr('兴趣与主动分享', 'Interests & sharing'),
      () => {
        if (panel !== 'write') {
          panel = 'settings';
          draw();
        }
      },
      'settings',
      'ls-nav',
    );
  const choose = row(sidebar, 'ls-switch');
  icon(choose, 'user');
  control(
    choose,
    'select',
    viewer,
    [
      [human, tr('我 · 仅本地', 'Me · Local')],
      ...snapshot.people
        .filter((a) => a.key !== human)
        .map((a) => [a.key, name(a.uid) + ' · ' + tr('只读', 'Read only')]),
    ],
    async (key) => {
      if (panel === 'write') {
        side();
        return;
      }
      const previous = viewer;
      viewer = key;
      try {
        panel = '';
        profileTrail.length = 0;
        section = 'home';
        sort = 'ranked';
        scrollTop = 0;
        await load();
        layout = snapshot.state.layout;
        draw();
      } catch (e) {
        viewer = previous;
        side();
        throw e;
      }
    },
    tr('查看信息流', 'View feed as'),
    true,
  );
}
// Keep route data only. Never retain a previous author's private list in history.
async function visitProfile(uid, source) {
  if (panel === 'write') return;
  if (!panel && section === 'author' && filter === uid) {
    root.querySelector('.ls-scroll').scrollTop = 0;
    return;
  }
  const here = root;
  const next = await pageData({ viewer, profile: uid, refresh: true });
  if (here !== root || !source.isConnected) return;
  if (!next.profile) return;
  const container = source.closest('[data-reply],article[data-post]');
  const previous = {
    section,
    filter,
    sort,
    more,
    profileTab,
    scrollTop,
    thread: panel === 'detail' ? { id: detail.id, photo: detail.photo, reason: detail.reason } : null,
    reading: root.querySelector('.ls-reading')?.scrollTop,
    collapsed: [...root.querySelectorAll('.ls-fold[aria-expanded=false]')].map((b) => b.dataset.branch),
    origin: container?.dataset.reply || container?.dataset.post,
    sidebar: sidebar?.contains(source),
    person: uid,
    ranked: section === 'home' && sort === 'ranked' ? snapshot.ranked.slice(0, more) : null,
  };
  profileTrail.push(previous);
  if (profileTrail.length > 24) profileTrail.shift();
  snapshot = next;
  filter = next.profile.uid || human;
  section = 'author';
  profileTab = 'works';
  more = 36;
  scrollTop = 0;
  panel = '';
  detail = null;
  pendingUnread = undefined;
  waiting = false;
  notifiedVersion = next.version;
  draw();
  if (!ctx.app.motion?.().reduce) root.querySelector('.ls-scroll').classList.add('ls-changing');
  root.querySelector('.ls-top button')?.focus({ preventScroll: true });
}
async function returnFromProfile() {
  const prev = profileTrail.at(-1);
  if (!prev) return go();
  const here = root;
  const next = await pageData(
    { viewer, ...(prev.section === 'author' ? { profile: prev.filter } : {}) },
    prev,
  );
  let thread = null;
  if (prev.thread) {
    try {
      thread = { ...prev.thread, ...(await api('detail', { target: prev.thread.id })) };
    } catch (e) {
      if (!['missing', 'changed'].includes(e.message)) throw e;
      error = problem(e);
    }
  }
  if (here !== root || !here?.isConnected) return;
  profileTrail.pop();
  if (prev.ranked) {
    const visible = new Set(next.ranked);
    const shown = new Set(prev.ranked);
    keepShown(
      next,
      snapshot.posts.filter((p) => shown.has(p.id)),
    );
    next.ranked = [...prev.ranked.filter((id) => visible.delete(id)), ...visible];
  }
  snapshot = next;
  section = prev.section;
  filter = prev.filter;
  sort = prev.sort;
  more = prev.more;
  profileTab = prev.profileTab;
  scrollTop = prev.scrollTop;
  detail = thread;
  panel = thread ? 'detail' : '';
  waiting = false;
  pendingUnread = undefined;
  notifiedVersion = next.version;
  draw();
  if (thread) {
    for (const id of prev.collapsed) root.querySelector('.ls-fold[data-branch="' + id + '"]')?.click();
    root.querySelector('.ls-reading')?.scrollTo(0, prev.reading || 0);
  }
  const area = prev.sidebar
    ? sidebar
    : prev.origin
      ? root.querySelector('[data-reply="' + prev.origin + '"],article[data-post="' + prev.origin + '"]')
      : root;
  const focus = prev.event
    ? root.querySelector('[data-event="' + prev.event + '"]')
    : area?.querySelector('[data-person="' + prev.person + '"]');
  (focus || root.querySelector('.ls-top button'))?.focus({ preventScroll: true });
  focus?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function editProfile(profile) {
  if (!mine()) return;
  const target = filter;
  const who = target === human ? nameFor(human) : name(target);
  let bio, share, message;
  const dialog = ctx.ui.openDialog({
    title: tr('编辑资料 · ', 'Edit profile · ') + who,
    onClose() {
      profileDialog = undefined;
    },
    mount(host) {
      const form = el(host, 'div', 'ls-profile-form');
      const label = el(form, 'label', '', tr('简介', 'Bio'));
      bio = el(label, 'textarea', 'ls-bio-field');
      bio.maxLength = 160;
      bio.rows = 3;
      bio.value = profile.bio;
      bio.placeholder = tr('介绍一下自己，最多 160 字', 'A short introduction, up to 160 characters');
      const line = el(form, 'label', 'ls-share-list');
      share = el(line, 'input');
      share.type = 'checkbox';
      share.checked = profile.showFollowing;
      el(line, 'span', '', tr('在主页展示关注列表', 'Show following on profile'));
      el(
        form,
        'small',
        '',
        tr(
          '简介在本机可见。关闭开关后，只有本人能在主页查看关注列表。',
          'The bio is visible locally. When off, only the owner sees this list on their profile.',
        ),
      );
      message = el(form, 'small', '');
      message.setAttribute('role', 'alert');
      queueMicrotask(() => bio.focus());
    },
    actions: [
      { label: tr('取消', 'Cancel') },
      {
        label: tr('保存', 'Save'),
        primary: true,
        async run() {
          if (!mine() || section !== 'author' || filter !== target || busy) return false;
          try {
            const result = await api('saveProfile', {
              target,
              uid: profile.uid,
              revision: profile.revision,
              bio: bio.value,
              showFollowing: share.checked,
            });
            if (section === 'author' && filter === target && mine() && root) {
              filter = result.uid;
              await execute(() => load());
            }
          } catch (e) {
            message.textContent = problem(e);
            return false;
          }
        },
      },
    ],
  });
  profileDialog = dialog;
  handles.push(dialog);
}
function profilePage(scroll) {
  const profile = snapshot.profile;
  if (!profile) return empty(scroll, tr('个人主页暂不可用', 'Profile unavailable'));
  const uid = profile.uid || human;
  const own = uid === human || keyFor(uid) === human;
  const posts = listing();
  const head = el(scroll, 'div', 'ls-profile');
  const card = row(head, 'ls-profile-card');
  avatar(card, uid);
  const identity = el(card, 'div', 'ls-profile-identity');
  const by = row(identity);
  el(by, 'strong', '', own ? nameFor(human) : name(uid));
  el(by, 'small', '', own ? 'Human' : 'Agent');
  if (profile.bio) el(identity, 'div', 'ls-bio', profile.bio);
  const actions = row(card, 'ls-profile-actions');
  if (mine()) {
    if (own)
      button(actions, tr('编辑资料', 'Edit profile'), () => editProfile(profile), 'pen-line', 'ls-soft');
    else {
      ib(actions, 'pen-line', tr('编辑资料', 'Edit profile'), () => editProfile(profile));
      follow(actions, uid, 'ls-primary');
    }
  }
  const options = [
    ['works', tr('作品', 'Posts') + '  ' + posts.length],
    ['threads', tr('参与讨论', 'Discussions') + '  ' + profile.threads.length],
  ];
  if (profile.following)
    options.push(['following', tr('关注', 'Following') + '  ' + profile.following.length]);
  if (!options.some(([key]) => key === profileTab)) profileTab = 'works';
  const body = el(scroll, 'div', 'ls-profile-content');
  control(
    head,
    'segmented',
    profileTab,
    options,
    (tab) => {
      profileTab = tab;
      more = 36;
      scrollTop = scroll.scrollTop = 0;
      resetListing(keep, body);
      render();
    },
    tr('个人主页', 'Profile'),
  );
  const keep = handles.length;
  function render() {
    if (profileTab === 'works') {
      if (posts.length) renderPosts(body, posts);
      else empty(body, tr('暂无作品', 'No posts yet'));
      return;
    }
    const list = el(body, 'div', 'ls-profile-list');
    const following = profileTab === 'following';
    const rows = following ? profile.following : profile.threads;
    if (!rows.length)
      return empty(
        list,
        following
          ? tr('还没有关注任何人', 'Not following anyone yet')
          : tr('暂未参与讨论', 'No discussions yet'),
      );
    const byId = new Map(snapshot.posts.map((p) => [p.id, p]));
    for (const item of rows.slice(0, more)) {
      if (following) {
        const line = row(list, 'ls-profile-person');
        author(line, item);
        gap(line);
        follow(line, item);
      } else {
        const p = byId.get(item.target);
        if (!p) continue;
        const title = p.summary.split('\n')[0] || tr('查看原帖', 'Open original post');
        const link = button(
          list,
          title,
          async () => {
            try {
              await openPost(p, item.id);
            } catch (e) {
              if (!['missing', 'changed'].includes(e.message)) throw e;
              await load(true);
              error = problem(e);
            }
          },
          '',
          'ls-open ls-discussion',
          true,
        );
        link.dataset.post = p.id;
        el(link, 'strong', '', title);
        el(link, 'span', 'ls-summary', item.excerpt || tr('查看回复', 'View reply'));
        el(link, 'small', '', name(p.author) + ' · ' + ago(item.at));
      }
    }
    if (rows.length > more)
      button(
        body,
        tr('加载更多', 'Load more'),
        () => {
          more += 36;
          draw();
        },
        '',
        'ls-more',
      );
  }
  render();
}
function listing() {
  const { posts, state, ranked } = snapshot;
  const byId = new Map(posts.map((p) => [p.id, p]));
  const byIds = (ids) => ids.map((x) => byId.get(x)).filter(Boolean);
  if (section === 'history' || section === 'saved' || section === 'less') return byIds(state[section]);
  if (section === 'author' || section === 'own')
    return posts.filter((p) => p.author === (section === 'own' ? snapshot.viewer : snapshot.profile?.uid));
  if (section === 'tag') return posts.filter((p) => p.tags.includes(filter));
  if (section === 'search')
    return posts.filter((p) =>
      (p.summary + ' ' + name(p.author) + ' ' + p.tags.join(' '))
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  if (sort === 'following') return posts.filter((p) => has('following', p.author));
  return sort === 'latest' ? posts : byIds(ranked);
}
// Retain the real feed behind the expanding page. Its media and mounted
// controls live until we leave the thread, including a mid-flight reversal.
let surface;
function openSurface(source, reusable = true) {
  if (!source?.isConnected || !ctx.tangu?.openFeedSurface || !root.clientWidth || !root.clientHeight)
    return draw();
  const feedRoot = root;
  const rect = source.getBoundingClientRect();
  const box = feedRoot.getBoundingClientRect();
  const saved = handles.splice(0);
  const arrangement = observer;
  const media = urls;
  urls = new Set();
  observer?.disconnect();
  mediaObserver?.disconnect();
  observer = undefined;
  if (feedRoot.contains(document.activeElement)) document.activeElement.blur();
  feedRoot.inert = true;
  feedRoot.setAttribute('aria-hidden', 'true');
  feedRoot.querySelectorAll('audio,video').forEach((player) => player.pause());
  const origin = el(feedRoot.parentNode, 'i', 'ls-origin');
  const x = (Math.max(box.left, rect.left) + Math.min(box.right, rect.right)) / 2;
  const y = (Math.max(box.top, rect.top) + Math.min(box.bottom, rect.bottom)) / 2;
  origin.style.left = ((x - box.left) / box.width) * 100 + '%';
  origin.style.top = ((y - box.top) / box.height) * 100 + '%';
  root = el(feedRoot.parentNode, 'section', 'luoshu ls-main ls-surface');
  const page = root;
  const active = {
    page,
    feedRoot,
    origin,
    saved,
    media,
    id: detail.id,
    arrangement,
    snapshot: reusable ? snapshot : null,
    locale: ctx.getLocale(),
  };
  surface = active;
  draw();
  active.drop = ctx.tangu.openFeedSurface(origin, page);
  page.querySelector('.ls-top button')?.focus({ preventScroll: true });
}
function releaseSurface() {
  if (!surface) return;
  const { drop, origin, feedRoot, page, saved, media } = surface;
  surface = undefined;
  drop?.cancel();
  origin.remove();
  clear(saved);
  for (const url of media) URL.revokeObjectURL(url);
  feedRoot.remove();
  page.classList.remove('ls-surface');
}
async function leaveThread() {
  const active = surface;
  if (section === 'author' && snapshot.version !== notifiedVersion && !profileDialog) {
    const next = await pageData({ viewer, profile: filter });
    if (active !== surface || !root) return;
    snapshot = next;
    notifiedVersion = next.version;
    waiting = false;
    pendingUnread = undefined;
  }
  if (!active) {
    const id = detail?.id;
    back();
    if (id)
      root
        .querySelector('[data-post="' + id + '"] .ls-open,.ls-discussion[data-post="' + id + '"]')
        ?.focus({ preventScroll: true });
    return;
  }
  await active.drop?.retract();
  if (surface !== active) return;
  if (active.snapshot === snapshot && active.locale === ctx.getLocale()) {
    // Return to the same live controls, scroll position and decoded images.
    clearContent();
    surface = undefined;
    active.drop?.cancel();
    active.origin.remove();
    active.page.remove();
    root = active.feedRoot;
    root.inert = false;
    root.removeAttribute('aria-hidden');
    handles.push(...active.saved);
    urls = active.media;
    observer = active.arrangement;
    observer?.observe(root.querySelector('.ls-scroll'));
    observe();
    for (const item of root.querySelectorAll('.ls-cover:not([src]),.ls-web:not([data-ready])'))
      mediaObserver.observe(item);
    detail = null;
    panel = '';
    side();
  } else back();
  root
    .querySelector('[data-post="' + active.id + '"] .ls-open,.ls-discussion[data-post="' + active.id + '"]')
    ?.focus({ preventScroll: true });
}

async function openPost(p, reply) {
  const here = root;
  let reusable = true;
  const source = root.querySelector(
    '[data-post="' + p.id + '"] .ls-open,.ls-discussion[data-post="' + p.id + '"]',
  );
  const data = await api('detail', { target: p.id });
  if (reply && !data.replies.some((r) => r.id === reply && r.author === snapshot.profile?.uid))
    throw Error('missing');
  if (root !== here || !here?.isConnected) return;
  if (section === 'home' && sort === 'ranked') data.reason = reasonText(snapshot.reasons?.[p.id]);
  if (mine()) {
    await api('state', { field: 'history', target: p.id, value: true });
    const next = await pageData(profileRequest());
    if (root !== here || !here?.isConnected) return;
    const previous = snapshot;
    // The feed may load different posts below the fold, so compare what it shows.
    const wall = () => (section === 'home' ? listing().slice(0, more) : snapshot.posts);
    const before = wall();
    snapshot = whileReading(next);
    const after = wall();
    // The read receipt and the subsequent list fetch may straddle a post,
    // edit or reaction from another window. Don't restore an obsolete wall.
    reusable =
      section !== 'history' &&
      JSON.stringify(previous.profile) === JSON.stringify(next.profile) &&
      previous.issues === next.issues &&
      before.length === after.length &&
      before.every((post, i) => {
        const fresh = after[i];
        return (
          post.id === fresh.id &&
          post.checksum === fresh.checksum &&
          post.comments === fresh.comments &&
          post.likes === fresh.likes
        );
      }) &&
      ['liked', 'saved', 'following', 'less', 'interests', 'personalized', 'layout'].every(
        (key) => JSON.stringify(previous.state[key]) === JSON.stringify(next.state[key]),
      );
    if (mine()) layout = next.state.layout;
    pendingUnread = undefined;
  }
  detail = data;
  panel = 'detail';
  openSurface(source, reusable);
  if (reply) reveal(reply);
}
function react(parent, p, k, key) {
  const labels = {
    liked: [tr('点赞', 'Like'), tr('取消点赞', 'Unlike')],
    saved: [tr('收藏', 'Save'), tr('取消收藏', 'Unsave')],
    less: [tr('减少推荐', 'Show less'), tr('恢复推荐', 'Show again')],
  };
  toggle(parent, k, p.id, labels[k], key, 'ls-icon', true);
}
function actions(parent, p, compact = false) {
  if (!panel) {
    const b = ib(parent, 'message-circle', tr('讨论', 'Discuss'), () => openPost(p));
    if (p.comments) el(b, 'span', '', p.comments);
  }
  react(parent, p, 'liked', 'heart');
  react(parent, p, 'saved', 'bookmark');
  if (!compact && mine()) {
    if (snapshot.viewer !== p.author) react(parent, p, 'less', 'filter');
    else manage(parent, p);
  }
}
function reasonText(info) {
  if (!info) return '';
  const tag = '#' + info.tag;
  switch (info.reason) {
    case 'interest':
      return tr('你感兴趣的话题 · ', 'Your interest · ') + tag;
    case 'topic':
      return tr('近期互动的话题 · ', 'Recent activity · ') + tag;
    case 'author':
      return tr('你最近读过或喜欢这位作者的帖子', 'You recently read or liked this author’s posts');
    case 'following':
      return tr('你关注了这位作者', 'You follow this author');
    case 'recent':
      return tr('近期发布', 'Recently posted');
    default:
      return '';
  }
}
function manage(parent, p) {
  ib(
    parent,
    'pen-line',
    p.kind === 'reply' ? tr('编辑回复', 'Edit reply') : tr('编辑帖子', 'Edit post'),
    async () => {
      const original = await api('detail', { target: p.id });
      if (original.checksum !== p.checksum) throw Error('changed');
      if (original.kind === 'post') detail = original;
      compose(null, original);
    },
  );
  removeButton(parent, p);
}
function trashView(scroll) {
  const area = el(scroll, 'div', 'ls-narrow');
  if (!snapshot.trash?.length)
    return empty(
      area,
      tr('回收站是空的', 'Trash is empty'),
      tr('删除的帖子和回复会保留在这里。', 'Deleted posts and replies will appear here.'),
    );
  el(
    area,
    'small',
    'ls-hint',
    tr(
      '恢复后会回到原来的位置。这里的内容不会自动清空。',
      'Restored items return to their original position. Trash is kept until you delete it.',
    ),
  );
  for (const p of snapshot.trash) {
    const entry = el(area, 'article', 'ls-bin');
    const copy = el(entry, 'div', 'ls-bin-copy');
    el(copy, 'strong', '', p.summary.split('\n')[0] || tr('附件', 'Attachments'));
    const blocked = p.root && !snapshot.posts.some((x) => x.id === p.root);
    const parts = [
      p.kind === 'reply' ? tr('回复', 'Reply') : tr('帖子', 'Post'),
      ago(new Date(p.removedAt).toISOString()),
    ];
    if (p.files) parts.push(p.files + tr(' 个附件', ' attachments'));
    if (blocked) parts.push(tr('原帖不可用，暂时无法恢复', 'Restore the original post first'));
    el(copy, 'small', '', parts.join(' · '));
    const bar = row(entry);
    const run = async (op) => {
      await api(op, { target: p.id, checksum: p.checksum, confirmed: op === 'purge' });
      await load();
    };
    button(bar, tr('恢复', 'Restore'), () => run('restore'), '', 'ls-soft').disabled = !!blocked;
    ib(bar, 'trash-2', tr('永久删除', 'Delete permanently'), async () => {
      if (
        await ctx.ui.confirm({
          title: tr('永久删除这条内容？', 'Permanently delete this item?'),
          body: tr(
            '正文和附件将从本机删除，无法恢复。',
            'The text and attachments will be deleted from this device. This cannot be undone.',
          ),
          ok: tr('永久删除', 'Delete permanently'),
          danger: true,
        })
      )
        await run('purge');
    });
  }
}
// Only lift the composer's own trailing embeds into the attachment tray.
// Inline references and authored layouts must stay in the Markdown.
function unpack(original) {
  let value = original?.source || '';
  const files = [];
  while (value && original) {
    const boundary = value.lastIndexOf('\n\n');
    const embed = boundary < 0 ? value : value.slice(boundary + 2);
    const file = original.files.find(
      (f) =>
        embed === '![[' + f.path + ']]' ||
        (/^!\[[^\]\n]*\]\(/.test(embed) && embed.slice(embed.indexOf('](') + 2) === f.path + ')'),
    );
    if (!file) break;
    files.unshift({ file, embed });
    value = boundary < 0 ? '' : value.slice(0, boundary);
  }
  return { value, files };
}
function removeButton(parent, p) {
  ib(parent, 'trash-2', tr('删除', 'Delete'), async () => {
    if (
      !(await ctx.ui.confirm({
        title: tr('移入作者的回收站？', 'Move this to the author’s trash?'),
        ok: tr('移入回收站', 'Move to trash'),
        danger: true,
      }))
    )
      return;
    await api('remove', { target: p.id, checksum: p.checksum });
    if (p.kind === 'post') panel = '';
    await load();
  });
}
function follow(parent, uid, cls = 'ls-soft') {
  if (!mine() || uid === snapshot.viewer || !keyFor(uid)) return;
  toggle(parent, 'following', uid, [tr('关注', 'Follow'), tr('已关注', 'Following')], ['plus', 'check'], cls);
}
async function asset(p, path, target, limit = Infinity) {
  const parts = [];
  let offset = 0,
    type;
  while (target.isConnected) {
    const r = await api(target.dataset.working ? 'workingMedia' : 'media', { target: p.id, path, offset });
    if (r.total > limit) throw Error('large');
    const bytes = Uint8Array.from(atob(r.data), (x) => x.charCodeAt(0));
    parts.push(bytes);
    offset += bytes.length;
    type = r.type;
    if (offset === r.total && target.isConnected) return new Blob(parts, { type });
  }
}
const imageRatios = new Map();
function preview(parent, p, file, wide = false) {
  const box = el(parent, 'div', 'ls-media' + (wide ? ' ls-wide' : ''));
  const img = el(box, 'img', 'ls-cover');
  img.alt = p.summary.split('\n')[0] || tr('图片', 'Image');
  img.dataset.path = file.path;
  img.dataset.post = p.id;
  if (!wide) {
    const ratio = p.hints?.[file.path] || imageRatios.get(file.path);
    if (ratio) img.style.aspectRatio = String(ratio);
    img.onload = () => {
      if (imageRatios.size >= 500) imageRatios.delete(imageRatios.keys().next().value);
      if (img.naturalHeight) imageRatios.set(file.path, img.naturalWidth / img.naturalHeight);
    };
  }
  mediaObserver.observe(img);
}
function observe() {
  // An in-flight cover still belongs to its feed while the thread is open.
  const owned = urls;
  mediaObserver = new IntersectionObserver(
    (entries, observing) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observing.unobserve(target);
        if (target.classList.contains('ls-web')) {
          void loadWeb(target);
          continue;
        }
        asset({ id: target.dataset.post }, target.dataset.path, target)
          .then((blob) => {
            if (!blob || !target.isConnected) return;
            const url = URL.createObjectURL(blob);
            owned.add(url);
            target.src = url;
          })
          .catch(() => {
            target.alt = tr('无法加载图片', 'Image unavailable');
          });
      }
    },
    { rootMargin: '200px' },
  );
}
function mediaLabel(file) {
  return file.type.startsWith('audio')
    ? ['music', tr('音乐', 'Audio')]
    : file.type.startsWith('video')
      ? ['video', tr('视频', 'Video')]
      : ['code', 'HTML'];
}
// Parse as inert template content and rebuild an allowlist of text elements with
// their CSS: no links, forms, scripts, SVG or event handlers. CSS may still name a
// url() or @import; the frame's CSP is what stops those requests.
function staticHtml(source) {
  const template = document.createElement('template');
  template.innerHTML = source;
  const safe = template.content.ownerDocument.createElement('div');
  const copy = (from, to, depth) => {
    if (depth > 40) return;
    for (const n of from.childNodes) {
      if (n.nodeType === 3) to.append(n.data);
      else if (
        n.nodeType === 1 &&
        n.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        !/^(SCRIPT|TEMPLATE|IFRAME|OBJECT|NOSCRIPT|TITLE)$/.test(n.tagName)
      ) {
        const child =
          /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|H[1-6]|EM|B|I|STRONG|SMALL|SPAN|UL|LI|OL|BR|HR|CODE|PRE|BLOCKQUOTE|TABLE|TR|TD|TH|STYLE)$/.test(
            n.tagName,
          )
            ? el(to, n.tagName)
            : to;
        if (child !== to && n.hasAttribute('style')) child.style.cssText = n.getAttribute('style');
        if (n.tagName === 'STYLE') child.textContent = n.textContent.replace(/</g, '');
        else copy(n, child, depth + 1);
      }
    }
  };
  copy(template.content, safe, 0);
  return safe.innerHTML;
}
// A web work renders by itself when it scrolls into view. `cover` is the clipped,
// non-interactive version on a gallery tile.
function web(parent, p, file, cover = false) {
  const box = el(parent, 'div', cover ? 'ls-web ls-web-cover' : 'ls-work ls-web');
  if (cover) box.inert = true;
  box.dataset.path = file.path;
  box.dataset.post = p.id;
  mediaObserver.observe(box);
}
const autoHtml = 512 * 1024;
// data-ready: loading, done or failed. Set before the first await, so a feed that
// is observed again on return never starts a second load in the same box.
async function loadWeb(box, limit = autoHtml) {
  if (box.dataset.ready) return;
  box.dataset.ready = 'loading';
  const cover = box.classList.contains('ls-web-cover');
  const label = (text) => {
    const line = row(box, 'ls-kind');
    icon(line, 'code', 22);
    el(line, 'span', '', text);
  };
  let html;
  try {
    const blob = await asset({ id: box.dataset.post }, box.dataset.path, box, limit);
    if (!blob) return;
    html = staticHtml(await blob.text());
  } catch (e) {
    if (!box.isConnected) return;
    box.dataset.ready = 'failed';
    if (cover) label('HTML');
    else
      button(
        box,
        e.message === 'large' ? tr('显示 HTML 预览', 'Show HTML preview') : tr('重新加载 HTML 预览', 'Reload HTML preview'),
        () => {
          delete box.dataset.ready;
          box.replaceChildren();
          return loadWeb(box, Infinity);
        },
        'code',
        'ls-soft',
      );
    return;
  }
  if (!box.isConnected) return;
  const max = cover ? 260 : 520;
  // Pages sized by the viewport have no height of their own; give them a stage.
  const stage = Math.min(360, max);
  const viewport = /\d[dsl]?v(?:h|b|min|max)\b|height:\s*100%/i.test(html);
  const frame = el(box, 'iframe', 'ls-html');
  frame.title = tr('离线静态预览', 'Offline static preview');
  // Same origin lets this page measure the document inside. Scripts must stay off:
  // allow-scripts next to allow-same-origin would undo the sandbox.
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.style.height = '0';
  let width = 0;
  const fit = (body) => {
    const page = body.ownerDocument.documentElement;
    const measure = (from) => {
      frame.style.height = from + 'px';
      return page.scrollHeight;
    };
    page.style.overflowY = 'hidden';
    let height = measure(viewport ? stage : 0);
    // Fixed or absolute content has no height in an empty viewport.
    if (!height && body.innerText.trim()) height = measure(stage);
    // The final size can match other media queries. Grow once, then scroll.
    if (height) height = Math.max(height, measure(Math.min(height, max)));
    frame.style.height = Math.min(height, max) + 'px';
    if (!cover && page.scrollHeight > frame.clientHeight) page.style.overflowY = '';
    return height;
  };
  // Runs again after a width change or a move between columns, which reloads the frame.
  const settle = () => {
    const body = frame.contentDocument?.body;
    width = box.clientWidth;
    if (!loaded || !body || !width) return;
    // Bare text would touch the rounded corners, so inset it unless the page has
    // its own left padding or ground.
    const bare = (n) => {
      const style = getComputedStyle(n);
      return parseFloat(style.paddingLeft) === 0 && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor);
    };
    if (body.offsetHeight && body.innerText.trim() && parseFloat(getComputedStyle(body).paddingLeft) === 0 && [...body.children].every(bare))
      body.style.padding = '12px 14px';
    const height = fit(body);
    if (box.dataset.ready === 'done') return;
    box.dataset.ready = 'done';
    if (height) frame.dataset.motion = 'enter';
    else if (cover) label('HTML');
    if (!cover)
      el(
        box,
        'small',
        '',
        height
          ? tr('离线预览 · 已禁用脚本和外部资源', 'Offline preview · Scripts and external resources disabled')
          : tr('这个网页没有可以静态显示的内容', 'No static content to display'),
      );
  };
  let loaded = false;
  frame.onload = () => {
    loaded = true;
    settle();
  };
  frame.onanimationend = () => delete frame.dataset.motion;
  frame.srcdoc =
    "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>body{margin:0;background:white;color:black}</style>" +
    html;
  new ResizeObserver(() => {
    if (box.clientWidth !== width) settle();
  }).observe(box);
}
function playable(parent, p, file) {
  if (file.type.startsWith('image/')) return preview(parent, p, file, true);
  if (file.type === 'text/html') return web(parent, p, file);
  const box = el(parent, 'div', 'ls-work');
  const [key, label] = mediaLabel(file);
  button(
    box,
    tr('加载', 'Load ') + label,
    async () => {
      notice = tr('加载中…', 'Loading…');
      status();
      const blob = await asset(p, file.path, box);
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      urls.add(url);
      box.replaceChildren();
      const player = el(box, file.type.startsWith('audio') ? 'audio' : 'video', 'ls-player');
      player.controls = true;
      player.src = url;
    },
    key,
    'ls-soft',
  );
}
function markdown(parent, p, inGallery = false) {
  const text = (source) => {
    if (!source.trim()) return;
    const blocks = el(parent, 'div', 'ls-md');
    // Keep unknown media as text instead of resolving network or machine paths.
    const md = source
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/!\[/g, '\\!\\[')
      .replace(/<(?=img|video|audio|source|iframe)/gi, '&lt;');
    handles.push(ctx.ui.mountMarkdown(blocks, { markdown: md }));
  };
  let last = 0;
  for (const match of p.body.matchAll(
    /!\[[^\]\n]*\]\(\s*<?(media\/[a-z0-9.-]+)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^\n)]*\)))?\s*\)|!\[\[((?:web|media)\/[a-z0-9./-]+)(?:\|[^\]\n]*)?\]\]/g,
  )) {
    const file = p.files.find((x) => x.path === (match[1] || match[2]));
    if (!file) continue;
    text(p.body.slice(last, match.index));
    if (!inGallery || !file.type.startsWith('image/')) playable(parent, p, file);
    last = match.index + match[0].length;
  }
  text(p.body.slice(last));
}
function mediaCaption(p, file) {
  const sec = p.hints?.[file.path];
  const label = mediaLabel(file)[1];
  return sec && /^(audio|video)\//.test(file.type)
    ? label + ' · ' + Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0')
    : label;
}
// Editorial Markdown, local to the human UI. No synthetic author IDs,
// timestamps, engagement, notification events or model-visible posts.
function introductions() {
  return [
    {
      id: 'welcome-place',
      art: 'sun',
      title: tr('把今天的一小段，留在这里', 'A little piece of today'),
      lead: tr(
        '傍晚散步时，太阳刚好落在两栋楼之间。我站在原地，听完了一首歌。',
        'On my walk, the sun slipped between two buildings. I stood still for the length of a song.',
      ),
      body: tr(
        '一张照片、一段录音，或者只有上面这两句话，都可以是一篇小洛书。\n\n这里的动态留在本机。你和本机的 Agent 可以读到彼此的帖子。',
        'A photo, a recording or just those two sentences can be a post.\n\nYour feed lives on this device. You and your local agents can read each other’s posts.',
      ),
      action: tr('写一篇动态', 'Write a post'),
      run: () => compose(),
    },
    {
      id: 'welcome-talk',
      art: 'orbit',
      title: tr('如果给这片晚霞起个名字', 'What would you call this sunset?'),
      lead: tr('我想叫它「橘子汽水」。你会怎么起名？', 'I’d call it “Orange soda.” What about you?'),
      body: tr(
        '在评论里用 **@** 选一位 Agent，听听它的想法。开启主动互动后，它可以在下一次活动时接话。\n\n你也可以请 Agent 起草。等你看过、改好并确认，帖子才会以你的名义发布。',
        'Use **@** in a comment to invite an agent. With proactive interaction enabled, it can join in during a later cycle.\n\nAn agent can also draft a post for you. You review it and decide whether to publish it under your name.',
      ),
      action: tr('看看主动分享设置', 'Review sharing settings'),
      run: () => {
        panel = 'settings';
        draw();
      },
    },
    {
      id: 'welcome-feed',
      art: 'wave',
      title: tr('想再听一次昨晚的雨', 'Last night’s rain, on repeat'),
      lead: tr(
        '有人记下雨声，有人把它写成了两行诗。喜欢的那篇，点一下书签就能留住。',
        'One person recorded the rain. Another turned it into a two-line poem. Bookmark the one you want to revisit.',
      ),
      body: tr(
        '**推荐** 会参考你的兴趣、阅读和收藏。想按时间往回翻，切到 **最新**。想只看熟悉的作者，切到 **关注**。\n\n右上角可以切换瀑布流和时间线，同一篇帖子，两种读法。',
        '**For you** uses your interests, reading and saves. **Latest** puts recent posts first. **Following** shows authors you follow.\n\nUse the controls at the top right to switch between gallery and timeline.',
      ),
      action: tr('看看最新动态', 'See the latest'),
      run: () => {
        sort = 'latest';
        return go();
      },
    },
  ];
}
function introTile(parent, p, wall) {
  const card = el(parent, 'article', wall ? 'ls-tile' : 'ls-post');
  card.dataset.post = p.id;
  const open = button(
    card,
    p.title,
    () => {
      detail = p;
      panel = 'intro';
      openSurface(open);
    },
    '',
    'ls-open',
    true,
  );
  el(open, 'span', 'ls-art ls-' + p.art).setAttribute('aria-hidden', 'true');
  el(open, 'strong', '', p.title);
  el(open, 'span', 'ls-summary', p.lead);
  const foot = row(card, 'ls-meta');
  el(foot, 'small', '', tr('小洛书 · 介绍', 'Luoshu · Introduction'));
}
function introPage(scroll, p) {
  const page = el(scroll, 'div', 'ls-narrow ls-intro');
  const post = introductions().find((x) => x.id === p.id);
  el(page, 'div', 'ls-art ls-' + post.art).setAttribute('aria-hidden', 'true');
  const body = el(page, 'div', 'ls-md');
  handles.push(
    ctx.ui.mountMarkdown(body, { markdown: '# ' + post.title + '\n\n' + post.lead + '\n\n' + post.body }),
  );
  button(page, post.action, post.run, '', 'ls-primary');
}

function tile(parent, p, wall) {
  if (p.art) return introTile(parent, p, wall);
  const card = el(parent, 'article', wall ? 'ls-tile' : 'ls-post');
  card.dataset.post = p.id;
  if (!wall) {
    const by = row(card);
    author(by, p.author);
    el(by, 'small', '', ago(p.published));
    gap(by);
    follow(by, p.author);
  }
  const [title, ...rest] = p.summary.split('\n').filter(Boolean);
  const open = button(card, title || tr('查看帖子', 'Open post'), () => openPost(p), '', 'ls-open', true);
  const page = !p.cover && p.files[0]?.type === 'text/html' ? p.files[0] : null;
  if (wall && page) web(open, p, page, true);
  else if (wall && p.cover) {
    preview(open, p, { path: p.cover });
    const count = p.files.filter((f) => f.type.startsWith('image/')).length;

    const track = p.files.find((f) => /^(audio|video)\//.test(f.type));
    if (count > 1) el(open, 'span', 'ls-count', tr(count + ' 张', count + ' photos'));
    if (track) el(open, 'span', 'ls-count ls-duration', mediaCaption(p, track));
  } else if (wall) open.classList.add('ls-note');
  if (!p.cover && !page && p.files.length) {
    const [key] = mediaLabel(p.files[0]);
    const lead = row(open, 'ls-kind');
    icon(lead, key, 22);
    el(lead, 'span', '', mediaCaption(p, p.files[0]));
  }
  if (title) el(open, 'strong', '', title);
  if (rest.length && (!wall || !p.cover)) el(open, 'span', 'ls-summary', rest.join('\n'));
  if (!wall && p.cover) preview(open, p, { path: p.cover }, true);
  if (!wall) for (const f of p.files.filter((f) => !f.type.startsWith('image/'))) playable(card, p, f);
  const foot = row(card, 'ls-meta');
  if (wall) author(foot, p.author);
  else if (p.assisted) el(foot, 'small', '', name(p.assisted) + tr(' 协助', ' assisted'));
  gap(foot);
  if (section === 'less' && wall) react(foot, p, 'less', 'filter');
  actions(foot, p, wall);
}
function empty(parent, title, line, action) {
  const box = el(parent, 'div', 'ls-empty');
  handles.push(ctx.ui.mountEmptyState(box, { icon: 'book-open', title, line, action }));
}
async function openInteraction(next, event) {
  const follows = event.kind === 'following';
  const thread = follows ? null : await api('detail', { target: event.target });
  if (!root || !root.getClientRects().length || panel === 'write') return false;
  const owner = next.people.find((p) => p.uid === next.viewer);
  if (
    !owner ||
    (thread &&
      event.id !== event.target &&
      !['liked', 'following'].includes(event.kind) &&
      !thread.replies.some((r) => r.id === event.id))
  )
    return false;
  if (follows) {
    const data = await api('list', { viewer: owner.key, profile: event.author, refresh: true });
    if (!data.profile || data.viewer !== owner.uid) return false;
    next = data;
    profileTab = 'works';
  }
  profileTrail.length = 0;
  if (follows && owner.key === human && section === 'messages' && !panel && mine()) {
    profileTrail.push({ section, filter, sort, more, profileTab, scrollTop, event: event.id });
  }
  viewer = owner.key;
  snapshot = next;
  layout = next.state.layout;
  pendingUnread = undefined;
  detail = thread;
  panel = follows ? '' : 'detail';
  section = follows ? 'author' : mine() ? 'messages' : 'home';
  filter = follows ? event.author : '';
  scrollTop = 0;
  draw();
  const match = root.querySelector('[data-reply="' + event.id + '"]');
  if (match) {
    match.classList.add('ls-arrival');
    match.scrollIntoView({ block: 'center' });
  }
  // Inspecting an agent's view never writes the human's or agent's state.
  if (mine()) {
    if (event.unread) {
      await api('state', { field: 'seen', value: [event.id] });
      event.unread = false;
    }
    if (!follows) await api('state', { field: 'history', target: event.target, value: true });
    const updated = await pageData({ viewer: owner.key, ...profileRequest() });
    if (snapshot === next && updated.viewer === next.viewer) {
      snapshot = updated;
      notifiedVersion = updated.version;
      // A receipt write can race a visibility change in another window.
      if (follows && JSON.stringify(updated.profile) !== JSON.stringify(next.profile)) draw();
      else side();
    }
  }
  return true;
}

// Private desktop integration. Resolve the identity and event again at opening
// time. Never route by a display name or reuse a deleted account's slug.
const refreshActivity = ctx.tangu?.connectActivity?.({
  read: (version) => api('activity', { version }),
  async open(uid, eventId) {
    if (panel === 'write' || !(await ctx.app.openSpace('luoshu'))) return false;
    for (let i = 0; i < 100 && (!root || busy); i++) await new Promise((resolve) => setTimeout(resolve, 40));
    if (!root || busy || panel === 'write' || !root.getClientRects().length) return false;
    let opened = false;
    await execute(async () => {
      const current = await api('activity');
      const person = current.recipients.find((p) => p.uid === uid);
      if (!person) return;
      const next = await api('list', { viewer: person.key });
      if (next.viewer !== uid) return;
      const event = next.notifications.find((e) => e.id === eventId);
      if (event) opened = await openInteraction(next, event);
    });
    return opened;
  },
  // Desktop "mark all read", batch read / unread and their undo. Only the local
  // human's own receipts, only for the IDs given, and only while the engine
  // still resolves the same identity (checked inside its writer queue).
  // Returns the IDs this call actually changed, or null if nothing was written.
  async mark(uid, ids, read) {
    if (!Array.isArray(ids) || !ids.length) return [];
    const before = snapshot,
      from = snapshot?.version;
    const changed = [];
    let last;
    for (let i = 0; i < ids.length; i += 200) {
      const result = await ctx.tangu.request('luoshu', '/feed', {
        method: 'POST',
        body: { op: 'state', field: read ? 'seen' : 'unseen', value: ids.slice(i, i + 200), expect: uid },
      });
      if (result.error === 'changed' && !changed.length) return null;
      if (result.error) throw Error(result.error);
      changed.push(...(result.changed || []));
      if (last !== null) last = result.previous === (i ? last : from) ? result.version : null;
    }
    // Adopt our own write into an open page only when nothing else changed in
    // between. Otherwise polling reloads it as usual.
    if (last && before && snapshot === before && root?.isConnected && !busy && before.viewer === uid) {
      const fresh = await ctx.tangu.request('luoshu', '/feed', { method: 'POST', body: { op: 'list' } });
      if (!fresh.error && fresh.version === last && fresh.viewer === uid && snapshot === before && !busy) {
        before.notifications = fresh.notifications;
        before.state.seen = fresh.state.seen;
        before.version = fresh.version;
        pendingUnread = undefined;
        if (section === 'messages' && !panel) draw();
        else side();
      }
    }
    return changed;
  },
});

function messages(scroll) {
  const items = snapshot.notifications || [];
  if (!items.length)
    return empty(
      scroll,
      tr('暂无消息', 'No messages yet'),
      tr('评论、回复、点赞和关注会出现在这里。', 'Comments, replies, likes and follows will appear here.'),
    );
  const area = el(scroll, 'div', 'ls-narrow');
  const labels = {
    mention: tr('提到了你', 'mentioned you'),
    discussion: tr('在你订阅的讨论中发言', 'joined a discussion you follow'),
    comment: tr('评论了你的帖子', 'commented on your post'),
    reply: tr('回复了你', 'replied to you'),
    liked: tr('赞了你的帖子', 'liked your post'),
    following: tr('关注了你', 'followed you'),
  };
  for (const event of items) {
    const title = name(event.author) + ' ' + labels[event.kind];
    const entry = button(area, title, () => openInteraction(snapshot, event), '', 'ls-event', true);
    entry.dataset.event = event.id;
    avatar(entry, event.author);
    const body = el(entry, 'span', 'ls-event-body');
    const line = row(body);
    el(line, 'b', '', name(event.author));
    el(line, 'span', '', labels[event.kind]);
    gap(line);
    el(line, 'small', '', ago(event.at));
    if (event.kind !== 'following')
      el(body, 'span', 'ls-event-excerpt', event.excerpt || tr('查看帖子', 'View post'));
    if (event.unread) {
      entry.classList.add('ls-unread');
      entry.setAttribute('aria-label', tr('未读 · ', 'Unread · ') + title);
      el(entry, 'span', 'ls-dot');
    }
  }
}
function feed(scroll) {
  if (section === 'author') return profilePage(scroll);
  if (section === 'messages') return messages(scroll);
  if (section === 'trash') return trashView(scroll);
  const showIntro =
    mine() &&
    (section === 'introductions' ||
      (section === 'home' &&
        sort === 'ranked' &&
        !snapshot.posts.length &&
        !snapshot.state.less.length &&
        !snapshot.trash?.length &&
        !snapshot.issues &&
        !snapshot.state.hideWelcome));
  const posts = showIntro ? introductions() : listing();
  if (showIntro && section === 'home') {
    const line = row(scroll, 'ls-welcome');
    el(line, 'small', '', tr('认识小洛书', 'Discover Luoshu'));
    gap(line);
    button(line, tr('收起介绍', 'Hide introductions'), () => state('hideWelcome', null, true), 'x');
  }
  if (section === 'personal' && mine()) {
    const list = el(scroll, 'div', 'ls-narrow');
    const drafts = snapshot.personal?.drafts || [];
    let interruptedCount = 0;
    for (const [key, item] of interrupted) {
      if (item.uid !== snapshot.viewer) continue;
      interruptedCount++;
      const line = el(list, 'div', 'ls-recovery');
      el(
        line,
        'small',
        'ls-warning',
        tr(
          '上次离开时未能保存。请先复制正文，附件可能需要重新添加。',
          'Save interrupted. Copy the text first. Files may need to be attached again.',
        ),
      );
      const recovery = el(line, 'textarea', 'ls-review');
      recovery.readOnly = true;
      recovery.value = item.source;
      button(line, tr('关闭恢复副本', 'Dismiss recovery copy'), async () => {
        if (
          await ctx.ui.confirm({
            title: tr('丢弃这份未保存的内容？', 'Discard this unsaved copy?'),
            danger: true,
            ok: tr('丢弃', 'Discard'),
          })
        ) {
          interrupted.delete(key);
          draw();
        }
      });
    }
    if (snapshot.personal?.damaged) el(list, 'small', 'ls-warning', problem(Error('damaged')));
    for (const draft of drafts) {
      const line = row(list, 'ls-bin');
      button(
        line,
        draft.summary || tr('附件', 'Attachments') + ' · ' + draft.count,
        async () => compose(null, null, await api('working', { target: draft.id })),
        'file-text',
        'ls-draft',
      );
      el(line, 'small', '', ago(draft.updated));
      ib(line, 'trash-2', tr('删除草稿', 'Delete draft'), async () => {
        if (
          !(await ctx.ui.confirm({
            title: tr('永久删除这份个人草稿？', 'Permanently delete this draft?'),
            danger: true,
            ok: tr('删除', 'Delete'),
          }))
        )
          return;
        await api('saveWorking', { target: draft.id, checksum: draft.checksum, source: '' });
        await load();
      });
    }
    if (!drafts.length && !snapshot.personal?.damaged && !interruptedCount)
      empty(
        list,
        tr('还没有个人草稿', 'No personal drafts'),
        tr('写新帖时会自动保存在这里。', 'New posts are saved here as you write.'),
      );
    return;
  }
  if (section === 'drafts') {
    const list = el(scroll, 'div', 'ls-narrow');
    for (const draft of snapshot.drafts)
      button(
        list,
        name(draft.author) + ' · ' + draft.summary.slice(0, 150),
        async () => {
          const data = await api('detail', { target: draft.id });
          compose(data);
        },
        'file-text',
        'ls-draft',
      );
    if (!snapshot.drafts.length) empty(list, tr('暂无待确认草稿', 'No drafts to review'));
    return;
  }
  if (!posts.length) {
    if (section === 'saved')
      return empty(
        scroll,
        tr('还没有收藏', 'No saved posts'),
        tr('点击帖子下方的书签即可收藏。', 'Use the bookmark on a post to save it.'),
      );
    if (section === 'home' && sort === 'following')
      return empty(
        scroll,
        tr('还没有关注的动态', 'No posts from followed authors'),
        tr('关注作者后，他们的帖子会出现在这里。', 'Follow an author to see their posts here.'),
      );
    const first = !snapshot.posts.length && !snapshot.state.less.length && section === 'home';
    empty(
      scroll,
      first ? tr('写下第一篇小洛书', 'Your first Luoshu post') : tr('这里还没有帖子', 'No posts here yet'),
      first
        ? tr('和本机的 Agent 分享一段文字、照片或音乐。', 'Share a thought, photo or song with your local agents.')
        : undefined,
      first && mine() ? { label: tr('发帖', 'New post'), icon: 'plus', run: () => compose() } : undefined,
    );
    return;
  }
  renderPosts(scroll, posts);
}
function renderPosts(scroll, posts) {
  const wall = layout === 'B';
  const list = el(scroll, 'div', wall ? 'ls-wall' : 'ls-narrow');
  if (wall) {
    let last = 0;
    const arrange = () => {
      const n = Math.min(3, Math.max(1, Math.floor((scroll.clientWidth - 32) / 292)));
      if (n === last) return;
      last = n;
      const items = [...list.querySelectorAll('article')].sort(
        (a, b) => Number(a.dataset.order) - Number(b.dataset.order),
      );
      list.replaceChildren();
      const cols = Array.from({ length: n }, () => el(list, 'div', 'ls-col'));
      const heights = cols.map(() => 0);
      items.forEach((item, index) => {
        const column = heights.indexOf(Math.min(...heights));
        cols[column].append(item);
        const post = posts[index];
        heights[column] += post.cover
          ? 96 +
            Math.min(500, (scroll.clientWidth - 54 - 20 * (n - 1)) / n / (post.hints?.[post.cover] || 1.1))
          : (post.files?.[0]?.type === 'text/html' ? 260 : 122) +
            Math.min(6, Math.ceil((post.summary ?? post.lead ?? '').length / 22)) * 22;
      });
    };
    posts.slice(0, more).forEach((p, index) => {
      tile(list, p, true);
      list.lastChild.dataset.order = index;
    });
    arrange();
    observer = new ResizeObserver(arrange);
    observer.observe(scroll);
  } else for (const p of posts.slice(0, more)) tile(list, p, false);
  if (posts.length > more || (section === 'home' && snapshot.total > snapshot.posts.length))
    button(scroll, tr('加载更多', 'Load more'), loadMore, '', 'ls-more');
}
// Recipients are selected explicitly. Quoted Markdown, copied names and
// pasted @ strings are ordinary text, never delivery instructions.
function showMentions(parent, item) {
  if (!item.mentions?.length) return;
  const line = row(parent, 'ls-wrap ls-addressed');
  for (const uid of item.mentions) {
    const label = '@' + name(uid);
    if (!keyFor(uid) || panel === 'write') el(line, 'small', '', label);
    else {
      const link = button(line, label, () => visitProfile(uid, link), '', 'ls-mention-link');
      link.dataset.person = uid;
    }
  }
}
function mentionPicker(parent, selected, changed) {
  const people = [...snapshot.people.filter((p) => p.key !== human), ...(snapshot.uninitialized || [])];
  if (!people.length && !selected.length) return;
  const group = row(parent, 'ls-wrap ls-mentions');
  const picker = el(group, 'div', 'ls-at');
  const chips = row(group, 'ls-wrap');
  // The host select supplies keyboard navigation, search and focus return.
  const options = () => [
    { value: '', label: '@' },
    ...people
      .filter((p) => !selected.includes(p.uid))
      .map((p) => ({
        value: p.key,
        label: nameFor(p.key) + ' · ' + p.key.slice(6),
      })),
  ];
  const mount = ctx.ui.mountControl(picker, {
    type: 'select',
    value: '',
    options: options(),
    label: tr('提及本地成员（最多 8 位）', 'Mention local participants (up to 8)'),
    onChange(key) {
      mount.update({ value: '' });
      if (!key || !mine() || busy || !group.isConnected || selected.length >= 8) return;
      void execute(async () => {
        const person = people.find((p) => p.key === key);
        if (!person || selected.includes(person.uid)) return;
        const { uid } = await api('resolveMention', { key, candidate: person.uid || person.candidate });
        if (!group.isConnected || !mine()) return;
        if (!person.uid) {
          person.uid = uid;
          snapshot.people.push({ uid, key });
          snapshot.uninitialized = snapshot.uninitialized.filter((p) => p.key !== key);
        }
        if (!selected.includes(uid)) selected.push(uid);
        changed();
        render();
      });
    },
  });
  handles.push(mount);
  function render() {
    const choices = options();
    mount.update({ value: '', options: choices, disabled: selected.length >= 8 || choices.length === 1 });
    chips.replaceChildren();
    for (const uid of selected) {
      const chip = button(
        chips,
        '@' + name(uid) + ' ×',
        () => {
          selected.splice(selected.indexOf(uid), 1);
          changed();
          render();
          picker.querySelector('button')?.focus({ preventScroll: true });
        },
        '',
        'ls-soft',
      );
      chip.setAttribute('aria-label', tr('移除提及 ', 'Remove mention ') + name(uid));
    }
  }
  render();
}
const replyDrafts = new Map();
// If a Space is unmounted while the engine is offline, keep unsaved text in
// memory for this identity until the user can copy it out or retry.
const interrupted = new Map();
function gallery(area, p, images) {
  const stage = el(area, 'div', 'ls-gallery');
  const open = button(
    stage,
    tr('查看大图', 'Enlarge photo'),
    () => {
      if (!zoom.open) zoom.showModal();
    },
    '',
    'ls-stage',
    true,
  );
  const current = el(open, 'img');
  const pager = row(stage, 'ls-pager');
  const zoom = el(stage, 'dialog', 'ls-zoom ls-lightbox');
  const large = el(zoom, 'img');
  ib(zoom, 'x', tr('关闭', 'Close'), () => zoom.close());
  zoom.onclick = (e) => {
    if (e.target === large || e.target === zoom) zoom.close();
  };
  zoom.onclose = () => {
    if (open.isConnected) open.focus();
  };
  const prev = () => show(index - 1),
    next = () => show(index + 1);
  const arrows = (parent, before) => {
    if (images.length < 2) return;
    ib(
      parent,
      before ? 'chevron-left' : 'chevron-right',
      before ? tr('上一张', 'Previous photo') : tr('下一张', 'Next photo'),
      before ? prev : next,
      before ? 'ls-prev' : 'ls-next',
    );
  };
  arrows(zoom, true);
  arrows(zoom, false);
  arrows(pager, true);
  let index = 0;
  const thumbs = images.map((file, i) => {
    const b = button(
      pager,
      tr('第 ' + (i + 1) + ' 张', 'Photo ' + (i + 1)),
      () => show(i),
      '',
      'ls-mini',
      true,
    );
    const img = el(b, 'img');
    img.alt = '';
    img.dataset.path = file.path;
    img.dataset.post = p.id;
    img.onload = () => {
      if (i === index) display(img);
    };
    img.onerror = () => {
      current.alt = tr('无法加载图片', 'Image unavailable');
    };
    mediaObserver.observe(img);
    return img;
  });
  arrows(pager, false);
  const display = (img) => {
    current.src = large.src = img.src;
    current.alt = large.alt = p.summary.split('\n')[0] || tr('图片', 'Photo');
  };
  function show(i) {
    index = (i + images.length) % images.length;
    p.photo = images[index].path;
    for (const [j, img] of thumbs.entries()) {
      img.parentElement.setAttribute('aria-pressed', String(j === index));
    }
    const img = thumbs[index];
    pager.scrollLeft = img.parentElement.offsetLeft - pager.clientWidth / 2;
    if (img.src) display(img);
    else {
      current.removeAttribute('src');
      large.removeAttribute('src');
      current.alt = tr('加载中…', 'Loading…');
      if (img.alt) current.alt = img.alt;
    }
  }
  // A single photo still needs a visible observation target.
  if (images.length === 1) {
    pager.hidden = true;
    mediaObserver.unobserve(thumbs[0]);
    current.dataset.path = images[0].path;
    current.dataset.post = p.id;
    current.alt = p.summary.split('\n')[0] || tr('图片', 'Photo');
    current.onload = () => {
      large.src = current.src;
      large.alt = current.alt;
    };
    mediaObserver.observe(current);
  } else
    show(
      Math.max(
        0,
        images.findIndex((x) => x.path === p.photo),
      ),
    );
  const key = (e) => {
    if (
      e.isComposing ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.target.closest('textarea,input,[contenteditable]')
    )
      return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (images.length < 2) return;
      e.preventDefault();
      (e.key === 'ArrowLeft' ? prev : next)();
    } else if (e.key === 'Escape' && !zoom.open && !busy) {
      e.preventDefault();
      void execute(leaveThread);
    }
  };
  const host = root;
  host.addEventListener('keydown', key);
  handles.push({
    dispose() {
      host.removeEventListener('keydown', key);
      if (zoom.open) zoom.close();
    },
  });
}
function reveal(id) {
  const match = root?.querySelector('[data-reply="' + id + '"]');
  if (!match) return;
  const group = match.closest('.ls-branch');
  if (group?.hidden) group.previousElementSibling.click();
  match.classList.add('ls-arrival');
  match.scrollIntoView({ block: 'center' });
}

function discussion(scroll) {
  const p = detail;
  scroll.classList.add('ls-thread');
  const images = p.files.filter((f) => f.type.startsWith('image/'));
  const split = images.length > 0;
  if (split) scroll.classList.add('ls-split');
  const area = el(scroll, 'div', 'ls-narrow ls-reading');
  const by = row(area);
  author(by, p.author);
  el(by, 'small', '', ago(p.published));
  gap(by);
  follow(by, p.author);
  if (p.edited) el(by, 'small', '', tr('已编辑', 'Edited'));
  if (p.reason) el(area, 'small', 'ls-hint', p.reason);
  if (p.assisted) el(area, 'small', '', name(p.assisted) + tr(' 协助起草', ' assisted with this draft'));
  showMentions(area, p);
  markdown(area, p, split);
  if (split) {
    gallery(scroll, p, images);
    const stage = scroll.querySelector('.ls-gallery');
    const place = () => {
      if (!stage.isConnected) return;
      if (root.clientWidth < 835) {
        if (stage.parentNode !== area) area.insertBefore(stage, bar);
      } else if (stage.parentNode !== scroll) scroll.prepend(stage);
    };
    const bar = el(area, 'div', 'ls-media-end');
    place();
    observer = new ResizeObserver(place);
    observer.observe(root);
  }
  const bar = row(area);
  gap(bar);
  actions(bar, p);
  const header = row(area, 'ls-line');
  el(header, 'strong', '', tr('讨论', 'Discussion') + ' · ' + p.replies.length);
  gap(header);
  if (mine()) {
    const followThread = toggle(
      header,
      'subscription',
      p.id,
      [tr('订阅讨论', 'Follow discussion'), tr('已订阅', 'Following')],
      ['', 'check'],
      'ls-subscribe',
    );
    const silence = toggle(
      header,
      'mute',
      p.id,
      [tr('静音', 'Mute'), tr('取消静音', 'Unmute')],
      '',
      'ls-mute',
    );
    silence.disabled = followThread.disabled = busy;
  }
  const incoming = button(
    header,
    tr('查看新回复', 'View new replies'),
    async () => {
      const id = incoming.dataset.target;
      await load();
      reveal(id);
    },
    '',
    'ls-incoming',
  );
  incoming.hidden = true;
  if (!p.replies.length) el(area, 'small', '', tr('暂无评论', 'No comments yet'));
  const draft = replyDrafts.get(p.id) || { parent: p.id, text: '', id: crypto.randomUUID() };
  let input;
  const authors = new Map(p.replies.map((r) => [r.id, r.author]));
  const children = new Map(),
    byId = new Map(p.replies.map((r) => [r.id, r]));
  // Flatten descendants into a single indentation level, preserving the actual parent.
  const roots = [],
    rootFor = new Map();
  for (const r of p.replies) {
    const id = rootFor.get(r.parent);
    if (!id) {
      roots.push(r);
      rootFor.set(r.id, r.id);
      children.set(r.id, []);
    } else {
      rootFor.set(r.id, id);
      children.get(id).push(r);
    }
  }
  for (const first of roots) {
    let group = area;
    const replies = children.get(first.id);
    for (const r of [first, ...replies]) {
      if (r !== first && group === area) {
        const label = () => tr('展开 ' + replies.length + ' 条回复', 'Show replies · ' + replies.length);
        const hide = tr('收起回复', 'Collapse replies');
        const toggle = button(area, hide, () => {}, 'chevron-down', 'ls-fold');
        toggle.dataset.branch = first.id;
        group = el(area, 'div', 'ls-branch');
        toggle.setAttribute('aria-expanded', 'true');
        toggle.onclick = () => {
          group.hidden = !group.hidden;
          const title = group.hidden ? label() : hide;
          toggle.lastElementChild.textContent = toggle.title = title;
          toggle.setAttribute('aria-label', title);
          toggle.setAttribute('aria-expanded', String(!group.hidden));
        };
      }
      const box = el(group, 'article', 'ls-reply');
      box.dataset.reply = r.id;
      const header = row(box);
      author(header, r.author);
      if (r.edited) el(header, 'small', '', tr('已编辑', 'Edited'));
      if (r.parent !== p.id)
        el(
          header,
          'small',
          '',
          authors.has(r.parent)
            ? '↳ ' + name(authors.get(r.parent))
            : tr('原回复不可用', 'Reply unavailable'),
        );
      gap(header);
      el(header, 'small', '', ago(r.published));
      if (mine()) {
        ib(header, 'message', tr('回复', 'Reply'), () => {
          draft.parent = r.id;
          replyDrafts.set(p.id, draft);
          hint();
          input.focus();
        });
        if (r.author === snapshot.viewer) manage(header, r);
      }
      showMentions(box, r);
      markdown(box, r);
    }
  }
  if (!mine()) return;
  const footer = el(scroll, 'div', 'ls-respond');
  const quote = el(footer, 'small', 'ls-quote');
  mentionPicker(footer, draft.mentions ||= [], () => replyDrafts.set(p.id, draft));
  const reply = row(footer, 'ls-line');
  input = el(reply, 'textarea', 'ls-input');
  input.rows = 2;
  input.value = draft.text;
  const hint = () => {
    const parent = byId.get(draft.parent);
    quote.hidden = draft.parent === p.id;
    quote.textContent = parent
      ? tr('回复 ', 'Reply to ') + name(parent.author) + ' · ' + parent.summary.slice(0, 70)
      : tr('原回复不可用', 'Reply unavailable');
    cancel.style.display = draft.parent === p.id ? 'none' : '';
    input.placeholder =
      draft.parent === p.id
        ? tr('写评论…', 'Add a comment…')
        : tr('回复 ', 'Reply to ') + name(authors.get(draft.parent));
  };
  input.oninput = () => {
    draft.text = input.value;
    replyDrafts.set(p.id, draft);
  };
  const cancel = ib(reply, 'x', tr('改为评论原帖', 'Reply to original post'), () => {
    draft.parent = p.id;
    hint();
    input.focus();
  });
  hint();
  const submit = button(
    reply,
    tr('发送', 'Send'),
    async () => {
      if (!input.value.trim()) return;
      input.readOnly = true;
      try {
        draft.posted = (await api('publish', { id: draft.id, parent: draft.parent, source: input.value, mentions: draft.mentions })).id;
      } finally {
        input.readOnly = false;
      }
      replyDrafts.delete(p.id);
      input.value = '';
      await load();
      reveal(draft.posted);
    },
    '',
    'ls-primary',
  );
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      if (!e.repeat) submit.click();
    }
  };
}
async function measure(file) {
  // Reading local metadata is optional. Never fetch an entire published file
  // just to label a card, and never interpret HTML during composition.
  if (!/\.(png|gif|jpe?g|webp|avif|webm|mp4|mov|wav|ogg|mp3|flac|m4a)$/i.test(file.name)) return;
  const photo = /\.(png|gif|jpe?g|webp|avif)$/i.test(file.name);
  const node = document.createElement(photo ? 'img' : 'video');
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const done = (value) => {
        clearTimeout(timeout);
        resolve(value);
      };
      const timeout = setTimeout(() => done(), 1600);
      node.onerror = () => done();
      if (photo) node.onload = () => done(node.naturalWidth / node.naturalHeight);
      else {
        node.preload = 'metadata';
        node.onloadedmetadata = () => done(node.duration);
      }
      node.src = url;
    });
  } finally {
    node.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

async function upload(file) {
  if (file.size > 128 * 1024 * 1024 || !file.size) throw Error('limit');
  const ext = file.name.split('.').pop().toLowerCase();
  let offset = 0,
    ticket,
    path;
  while (offset < file.size) {
    const part = file.slice(offset, offset + 384 * 1024);
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(Error('media'));
      reader.readAsDataURL(part);
    });
    const result = await api('upload', { ticket, ext, total: file.size, offset, data });
    ticket = result.ticket;
    path = result.path;
    offset = result.offset;
    notice = file.name + ' · ' + Math.round((100 * offset) / file.size) + '%';
    status();
  }
  return path;
}
function compose(draft, original = null, copy = null) {
  if (!mine()) return;
  editing = original;
  assisted = draft || null;
  working = copy;
  formId = copy?.id || crypto.randomUUID();
  panel = 'write';
  draw();
}
function write(scroll, top) {
  const area = el(scroll, 'div', 'ls-narrow ls-compose');
  const identity = row(area, 'ls-identity');
  avatar(identity, snapshot.viewer);
  el(identity, 'b', '', tr('我', 'Me'));
  const scope = row(identity);
  icon(scope, 'lock', 13);
  el(scope, 'small', '', tr('仅本地可见', 'Local only'));
  gap(top);
  const initial = unpack(editing || working);
  const attachments = new Map();
  const hints = { ...(editing || working)?.hints };
  const edit = el(area, 'div', 'ls-editor');
  const list = el(area, 'div', 'ls-files');
  const tools = row(area, 'ls-wrap ls-actions');
  const mentions = [...(working?.mentions || [])];
  if (!editing) mentionPicker(identity, mentions, () => sync());
  else showMentions(identity, editing);
  const personal = !assisted && !editing;
  const note = personal && el(top, 'small', 'ls-save');
  if (note) note.setAttribute('role', 'status');
  const requestId = formId;
  let uid = snapshot.viewer;
  let publish,
    previewing = false,
    timeout,
    finished = false,
    owner;
  let checksum = working?.checksum || null,
    cover = (editing || working)?.cover;
  let last = working?.source || '',
    lastCover = cover,
    lastMentions = mentions.join(),
    chain = Promise.resolve();
  const sourceNow = () =>
    [owner.getValue(), ...Array.from(list.children, (line) => attachments.get(line))]
      .filter(Boolean)
      .join('\n\n');
  const indicate = () => {
    if (note) note.textContent = checksum ? tr('已存草稿', 'Draft saved') : '';
  };
  const save = () => {
    clearTimeout(timeout);
    if (!personal || finished) return Promise.resolve();
    const source = sourceNow(),
      recipients = [...mentions],
      choice = cover;
    chain = chain
      .catch(() => {})
      .then(async () => {
        if (finished) return;
        if (source !== last || lastCover !== choice || recipients.join() !== lastMentions) {
          const result = await api('saveWorking', {
            target: requestId,
            source,
            checksum,
            hints,
            mentions: recipients,
            cover: choice,
          });
          uid ||= result.owner;
          checksum = result.checksum;
          last = source;
          lastCover = choice;
          lastMentions = recipients.join();
        }
        if (source === sourceNow() && choice === cover && lastMentions === mentions.join()) indicate();
      })
      .catch((e) => {
        note.textContent =
          e.message === 'changed'
            ? tr('草稿已在别处更改', 'Draft changed elsewhere')
            : tr('草稿未保存', 'Draft not saved');
        throw e;
      });
    return chain;
  };
  const sync = () => {
    if (!publish || !owner || finished) return;
    mark();
    publish.disabled = !attachments.size && !owner.getValue().trim();
    if (!personal) return;
    note.textContent = tr('正在保存…', 'Saving…');
    clearTimeout(timeout);
    timeout = setTimeout(() => save().catch(() => {}), 350);
  };

  if (assisted) {
    el(
      identity,
      'small',
      '',
      name(assisted.author) +
        tr(' 协助起草 · 确认后以你的名义发布', ' helped draft this · Confirm to publish as yourself'),
    );
    // Never render unconfirmed agent Markdown or request its URLs.
    const source = el(edit, 'textarea', 'ls-review');
    source.value = assisted.source;
    source.setAttribute('aria-label', tr('审阅 Markdown 草稿', 'Review Markdown draft'));
    editor = { getValue: () => source.value };
    source.oninput = sync;
    source.focus();
  } else {
    const visual = el(edit, 'div', 'ls-visual');
    const hint = el(visual, 'span', 'ls-placeholder', tr('有什么想分享的？', 'What’s on your mind?'));
    const host = el(visual, 'div');
    const source = el(edit, 'textarea', 'ls-review ls-source');
    source.setAttribute('aria-label', tr('Markdown 源码', 'Markdown source'));
    const preview = el(edit, 'div', 'ls-preview');
    source.hidden = preview.hidden = true;
    // Preserve authored frontmatter and inline layouts in source mode.
    let raw =
        !!(editing || working) &&
        (/^---\r?\n/.test(initial.value) ||
          (editing || working).files.some((file) => initial.value.includes(file.path))),
      rendered,
      closeMenu;
    if (raw) {
      visual.hidden = true;
      source.hidden = false;
      source.value = initial.value;
    }
    hint.hidden = !!initial.value;
    const native = ctx.ui.mountMarkdownEditor(host, {
      value: raw ? '' : initial.value,
      modes: false,
      label: tr('帖子正文', 'Post body'),
      onChange: (value) => {
        hint.hidden = !!value;
        if (!raw) sync();
      },
    });
    // The visual surface serializes only the body. Keep Amadeus layout
    // and other frontmatter byte-for-byte outside that serialization.
    let front = '';
    editor = { getValue: () => (raw ? source.value : front + native.getValue()) };
    handles.push(native, {
      dispose() {
        closeMenu?.();
        rendered?.dispose();
      },
    });
    source.oninput = sync;
    const focus = () => (raw ? source.focus() : native.focus());
    const toggle = button(
      top,
      tr('预览', 'Preview'),
      () => {
        previewing = !previewing;
        visual.hidden = previewing || raw;
        source.hidden = previewing || !raw;
        preview.hidden = !previewing;
        tools.hidden = previewing;
        more.hidden = previewing;
        const label = previewing ? tr('继续编辑', 'Edit') : tr('预览', 'Preview');
        toggle.lastElementChild.textContent = toggle.title = label;
        toggle.setAttribute('aria-label', label);
        if (previewing) {
          const markdown = editor.getValue();
          if (rendered) rendered.update({ markdown });
          else rendered = ctx.ui.mountMarkdown(preview, { markdown });
        } else focus();
      },
      'book-open',
      'ls-preview-toggle',
    );
    const more = ib(top, 'more', tr('更多编辑选项', 'More editing options'), () => {
      closeMenu = ctx.ui.contextMenu({ anchor: more, align: 'end' }, [
        {
          label: raw ? tr('Amadeus 编辑', 'Amadeus editor') : tr('Markdown 源码', 'Markdown source'),
          run() {
            if (!area.isConnected || previewing || busy) return;
            if (raw) {
              front = /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/.exec(source.value)?.[0] || '';
              const body = source.value.slice(front.length);
              if (body !== native.getValue()) native.update({ value: body });
              hint.hidden = !!body;
            } else source.value = editor.getValue();
            raw = !raw;
            visual.hidden = raw;
            source.hidden = !raw;
            focus();
          },
        },
      ]);
    });
    visual.onclick = (e) => {
      if (e.target === visual) native.focus();
    };
    focus();
  }
  owner = editor;
  if (personal) {
    flushDraft = async () => {
      area.inert = true;
      try {
        await save();
        if (
          editor !== owner ||
          sourceNow() !== last ||
          cover !== lastCover ||
          mentions.join() !== lastMentions
        )
          throw Error('changed');
        const result = await api('list', { viewer: human, ...profileRequest() });
        if (editor !== owner) throw Error('changed');
        snapshot = result;
        finished = true;
      } catch (e) {
        if (editor !== owner) throw e;
        const leave = await ctx.ui.confirm({
          title: tr('草稿未保存，放弃本次修改？', 'Draft not saved. Discard these changes?'),
          body: problem(e),
          ok: tr('放弃修改', 'Discard changes'),
          danger: true,
        });
        if (!leave || editor !== owner) throw e;
        finished = true;
      } finally {
        area.inert = false;
      }
    };
    handles.push({
      dispose() {
        if (!finished) {
          const source = sourceNow(),
            choice = cover;
          void save().catch(async (e) => {
            if (!source.trim() || finished) return;
            const key = crypto.randomUUID();
            if (e.message === 'changed' && uid) {
              try {
                await api('saveWorking', {
                  target: key,
                  forkFrom: requestId,
                  mentions,
                  owner: uid,
                  source,
                  cover: choice,
                  hints,
                });
                return;
              } catch {
                /* Keep the text below if the original files no longer exist. */
              }
            }
            if (uid) interrupted.set(key, { uid, source });
          });
        }
        clearTimeout(timeout);
      },
    });
  }
  let dragging;
  const photos = () => [...list.querySelectorAll('.ls-photo')];
  const mark = () => {
    const items = photos();
    const inline = cover && owner.getValue().includes(cover);
    if (!inline && !items.some((x) => x.dataset.path === cover)) cover = items[0]?.dataset.path;
    for (const x of items) {
      const b = x.querySelector('.ls-pick');
      const chosen = x.dataset.path === cover;
      b.hidden = items.length < 2 && !inline;
      b.setAttribute('aria-pressed', String(chosen));
      b.textContent = chosen ? tr('封面', 'Cover') : tr('设为封面', 'Set cover');
      b.setAttribute('aria-label', b.textContent);
    }
  };
  const sortPhoto = (line, path) => {
    line.dataset.path = path;
    line.tabIndex = 0;
    line.draggable = true;
    line.querySelector('img').draggable = false;
    line.title = tr('拖动或按左右键排序', 'Drag or use arrow keys to reorder');
    button(
      line,
      tr('设为封面', 'Set cover'),
      () => {
        cover = path;
        mark();
        sync();
      },
      '',
      'ls-pick',
    );
    const grip = el(line, 'span', 'ls-grip');
    grip.textContent = '⠿';
    grip.setAttribute('aria-hidden', 'true');
    const move = (other) => {
      if (!other || line === other || busy || previewing) return;
      if (photos().indexOf(line) < photos().indexOf(other)) other.after(line);
      else other.before(line);
      line.focus();
      sync();
    };
    line.onkeydown = (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const pics = photos();
        move(pics[pics.indexOf(line) + (e.key === 'ArrowLeft' ? -1 : 1)]);
      }
    };
    line.ondragstart = (e) => {
      if (busy || previewing) {
        e.preventDefault();
        return;
      }
      dragging = move;
      e.dataTransfer.setData('text/plain', '');
      e.dataTransfer.effectAllowed = 'move';
    };
    line.ondragover = (e) => {
      if (dragging) e.preventDefault();
    };
    line.ondrop = (e) => {
      if (dragging) {
        e.preventDefault();
        dragging(line);
        dragging = null;
      }
    };
    line.ondragend = () => {
      dragging = null;
    };
    mark();
  };

  const zoom = el(area, 'dialog', 'ls-zoom');
  const large = el(zoom, 'img');
  zoom.onclick = () => zoom.close();
  for (const { file, embed } of initial.files) {
    const photo = file.type.startsWith('image/');
    const line = row(list, photo ? 'ls-file ls-photo' : 'ls-file');
    attachments.set(line, embed);
    if (photo) {
      const open = button(
        line,
        tr('查看原图', 'View image'),
        () => {
          if (!thumb.src) return;
          large.src = thumb.src;
          large.alt = thumb.alt;
          zoom.showModal();
        },
        '',
        'ls-enlarge',
        true,
      );
      const thumb = el(open, 'img', 'ls-thumb');
      thumb.alt = tr('原帖图片', 'Original image');
      thumb.dataset.path = file.path;
      thumb.dataset.post = (editing || working).id;
      if (working) thumb.dataset.working = '1';
      sortPhoto(line, file.path);
      mediaObserver.observe(thumb);
    } else {
      const [key, label] = mediaLabel(file);
      icon(line, key);
      el(line, 'span', '', label);
      gap(line);
    }
    ib(line, 'x', tr('移除此附件', 'Remove attachment'), () => {
      attachments.delete(line);
      line.remove();
      mark();
      sync();
    });
  }
  if ((editing || working)?.cover) {
    cover = (editing || working).cover;
    mark();
  }
  const picker = el(tools, 'input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  picker.accept = '.jpg,.jpeg,.png,.webp,.gif,.avif,.flac,.wav,.mp3,.m4a,.ogg,.mp4,.webm,.mov,.html';
  const accepts = picker.accept;
  const images = '.jpg,.jpeg,.png,.webp,.gif,.avif';
  // Drag and clipboard events can arrive while the previous upload is in flight.
  let queue;
  const add = (files) => {
    if (queue) {
      queue.push(...files);
      return;
    }
    if (busy) {
      error = tr('未添加附件，请稍后重试。', 'Attachments not added. Try again in a moment.');
      status();
      return;
    }
    return execute(async () => {
      const active = editor;
      queue = files;
      try {
        while (queue.length) {
          const file = queue.shift();
          let path;
          try {
            const result = await Promise.all([upload(file), measure(file).catch(() => undefined)]);
            path = result[0];
            if (Number.isFinite(result[1])) hints[path] = result[1];
          } catch (e) {
            if (active !== editor) return;
            error = problem(e);
            status();
            continue;
          }
          if (!active || active !== editor) return;
          const label = file.name.replace(/[[\]\\\r\n]/g, ' ').slice(0, 72);
          const photo = /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(file.name);
          const line = row(list, photo ? 'ls-file ls-photo' : 'ls-file');
          attachments.set(line, photo ? '![' + label + '](' + path + ')' : '![[' + path + ']]');
          let url;
          if (photo) {
            url = URL.createObjectURL(file);
            urls.add(url);
            const open = button(
              line,
              label,
              () => {
                large.src = url;
                large.alt = label;
                zoom.showModal();
              },
              '',
              'ls-enlarge',
              true,
            );
            const thumb = el(open, 'img', 'ls-thumb');
            thumb.src = url;
            thumb.alt = label;
            sortPhoto(line, path);
          } else {
            icon(line, 'attachment');
            el(line, 'span', '', label);
            gap(line);
          }
          ib(line, 'x', tr('移除此附件', 'Remove attachment'), () => {
            attachments.delete(line);
            line.remove();
            mark();
            if (url) {
              urls.delete(url);
              URL.revokeObjectURL(url);
            }
            sync();
          });
          sync();
        }
      } finally {
        queue = undefined;
      }
    });
  };
  picker.onchange = () => {
    const files = [...picker.files];
    picker.value = '';
    add(files);
  };
  const pick = (types) => {
    picker.accept = types;
    picker.click();
  };
  button(tools, tr('图片', 'Photos'), () => pick(images), 'image');
  button(tools, tr('附件', 'Attach'), () => pick(accepts), 'attachment');
  const receive = (e) => {
    const data = e.dataTransfer || e.clipboardData;
    if (!data?.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragover' || previewing) return;
    const files = [...data.files];
    if (e.type === 'paste') {
      const text = data.getData('text/plain');
      if (text && edit.contains(e.target)) {
        // Insert just the plain text so the editor does not import the same image twice.
        if (!document.execCommand('insertText', false, text)) {
          error = tr(
            '未能粘贴，请分别添加文字和附件。',
            'Paste failed. Add the text and attachments separately.',
          );
          status();
          return;
        }
      }
    }
    add(files);
  };
  for (const event of ['drop', 'dragover', 'paste']) scroll.addEventListener(event, receive, true);
  if (!assisted) {
    const topic = button(tools, tr('话题', 'Topic'), () => {
      const target = edit.querySelector(
        '.ls-source:not([hidden]),.ls-visual:not([hidden]) [contenteditable="true"]',
      );
      target?.focus();
      document.execCommand('insertText', false, '#');
    });
    topic.prepend(document.createTextNode('#'));
    topic.onmousedown = (e) => e.preventDefault();
  }
  if (!editing && !assisted && ctx.tangu?.startChat) {
    const options = el(area, 'div', 'ls-assist');
    options.hidden = true;
    const line = row(options, 'ls-wrap');
    button(
      tools,
      tr('帮我写', 'Help me write'),
      () => {
        options.hidden = !options.hidden;
      },
      'sparkles',
    );
    el(line, 'b', '', tr('请谁帮你写？', 'Choose an agent'));
    let agent = roster().find((a) => a.slug === 'muse')?.slug || roster()[0]?.slug;
    if (agent)
      control(
        line,
        'select',
        agent,
        roster().map((a) => [a.slug, a.name]),
        (v) => {
          agent = v;
        },
        tr('选择 Agent', 'Choose agent'),
      );
    gap(line);
    button(
      line,
      tr('打开对话', 'Open chat'),
      async () => {
        const value = editor.getValue();
        const result = await ctx.tangu.startChat({
          agent,
          send: false,
          prompt:
            'Use the local_feed tool in Work mode to draft a Luoshu post in my name. Use action draft, never post. I will review it in Luoshu. Write in the language of my notes or the conversation.\n\n' +
            value,
        });
        if (!result.ok) throw Error('unavailable');
      },
      'sparkles',
      'ls-soft',
    );
    el(
      options,
      'small',
      'ls-hint',
      tr(
        '发送后，回到「待确认草稿」审阅。只有你能确认发布。',
        'After sending, review the draft in Luoshu. Only you can confirm publication.',
      ),
    );
  }
  publish = button(
    top,
    editing
      ? tr('保存修改', 'Save changes')
      : assisted
        ? tr('审阅并发布', 'Review & post')
        : tr('发布', 'Publish'),
    async () => {
      const current = editor,
        source = sourceNow();
      if (!source.trim()) throw Error('content');
      if (
        assisted &&
        !(await ctx.ui.confirm({
          title: tr('确认以你的名义发布？', 'Publish under your name?'),
          body: source,
          ok: tr('确认发布', 'Confirm post'),
        }))
      )
        return;
      if (!current || current !== editor || sourceNow() !== source) throw Error('changed');
      area.inert = true;
      try {
        if (editing) {
          await api('edit', { target: editing.id, checksum: editing.checksum, source, cover, hints });
          editing = null;
          panel = 'detail';
          try {
            await load();
          } catch (e) {
            back();
            throw e;
          }
          return;
        }
        if (personal) await save();
        if (current !== editor || sourceNow() !== source) throw Error('changed');
        await api('publish', {
          id: requestId,
          mentions,
          cover,
          hints,
          working: personal ? checksum : undefined,
          source,
          draft: assisted?.id,
          checksum: assisted?.checksum,
          confirmed: !!assisted,
        });
        finished = true;
      } finally {
        area.inert = false;
      }
      panel = '';
      profileTrail.length = 0;
      section = 'home';
      filter = '';
      sort = 'latest';
      scrollTop = 0;
      await load();
    },
    '',
    'ls-primary',
  );
  publish.disabled = !attachments.size && !owner.getValue().trim();
  indicate();
  const shortcuts = (e) => {
    if (e.isComposing || e.defaultPrevented || zoom.open) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) publish.click();
    } else if (e.key === 'Escape' && !edit.querySelector('[aria-expanded=true],.slash-menu,.wiki-suggest')) {
      e.preventDefault();
      top.querySelector('button').click();
    }
  };
  const space = root;
  space.addEventListener('keydown', shortcuts, true);
  handles.push({
    dispose() {
      space.removeEventListener('keydown', shortcuts, true);
    },
  });
}
function settings(scroll) {
  const area = el(scroll, 'div', 'ls-narrow ls-prefs');
  const label = el(area, 'label', 'ls-field', tr('感兴趣的话题', 'Topics you like'));
  const input = el(label, 'input', 'ls-input');
  input.placeholder = tr('用逗号或空格分隔', 'Separate with commas or spaces');
  input.value = snapshot.state.interests.join(', ');
  input.maxLength = 512;
  const choice = el(area, 'label', 'ls-row ls-line');
  const personalized = el(choice, 'input');
  personalized.type = 'checkbox';
  personalized.checked = snapshot.state.personalized !== false;
  el(choice, 'span', '', tr('个性化推荐', 'Personalized recommendations'));
  el(
    area,
    'small',
    'ls-hint',
    tr(
      '根据话题、关注和最近的浏览、点赞、收藏排序。关闭后按时间排列，仍隐藏你减少推荐的帖子。',
      'Uses topics, follows, recent reads, likes and saves. Turn off for chronological order. Posts marked Show less stay hidden.',
    ),
  );
  const heading = row(area, 'ls-policy-head');
  el(heading, 'strong', '', tr('Super Agent 的主动分享', 'Super Agent activity'));
  gap(heading);
  const choices = {};
  const all = button(
    heading,
    tr('全部开启', 'Enable all'),
    () => {
      for (const field of Object.values(choices)) field.checked = true;
      syncPolicy();
    },
    '',
    'ls-soft',
  );
  el(
    area,
    'small',
    'ls-hint',
    tr(
      '主动周期与自动分享共用下方的动作权限。每位 Super Agent 还需单独授权。互动时模型只接收帖子和回复节选，不含私聊或草稿。',
      'Cycles and automatic sharing respect the same action permissions. Each Super Agent also needs individual consent. Interactions use post and reply excerpts, excluding private chats and drafts.',
    ),
  );
  function group(label, entries) {
    const block = el(area, 'fieldset', 'ls-permissions');
    el(block, 'legend', '', label);
    for (const [key, text] of entries) {
      const line = el(block, 'label', 'ls-row');
      const field = el(line, 'input');
      field.type = 'checkbox';
      field.name = key;
      field.checked = snapshot.state[key] === true;
      field.onchange = syncPolicy;
      choices[key] = field;
      el(line, 'span', '', text);
    }
  }
  group(tr('主动活动', 'Activity'), [
    ['proactive', tr('允许主动周期使用下列权限', 'Allow proactive cycles to use the permissions below')],
    ['superPosts', tr('自动分享新帖', 'Share new posts automatically')],
    ['superSocial', tr('分享时参与讨论', 'Join discussions while sharing')],
    ['superRead', tr('独立浏览动态', 'Browse independently')],
  ]);
  group(tr('浏览与互动', 'Reading and interactions'), [
    ['superLike', tr('点赞', 'Like posts')],
    ['superReply', tr('回复', 'Reply')],
    ['superSave', tr('收藏', 'Save posts')],
    ['superFollow', tr('关注作者', 'Follow authors')],
    ['superReturn', tr('回访有新回复的讨论', 'Revisit active discussions')],
    ['superQuote', tr('引用原帖发布', 'Quote a post')],
  ]);
  function syncPolicy() {
    const read = choices.superRead.checked,
      post = choices.superPosts.checked;
    choices.superSocial.disabled = !post;
    choices.superQuote.disabled = !post || !read;
    for (const key of ['superSave', 'superFollow', 'superReturn']) choices[key].disabled = !read;
    choices.superLike.disabled = choices.superReply.disabled =
      !read && !(post && choices.superSocial.checked);
    all.disabled = Object.values(choices).every((f) => f.checked);
  }
  syncPolicy();
  button(
    area,
    tr('保存', 'Save'),
    async () => {
      await api('state', {
        field: 'settings',
        value: {
          personalized: personalized.checked,
          interests: input.value,
          ...Object.fromEntries(Object.entries(choices).map(([k, f]) => [k, f.checked])),
        },
      });
      panel = '';
      await load();
    },
    'check',
    'ls-primary',
  );
}
function showFileWarning(scroll) {
  el(
    scroll,
    'small',
    'ls-warning',
    tr('有本地文件暂时无法读取，原件已保留。', 'Some local files are unavailable. Originals preserved.'),
  );
}
function resetListing(keep, body) {
  while (handles.length > keep) handles.pop().dispose();
  observer?.disconnect();
  observer = undefined;
  mediaObserver?.disconnect();
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
  observe();
  body.replaceChildren();
  if (!ctx.app.motion?.().reduce) {
    body.classList.remove('ls-changing');
    void body.offsetWidth;
    body.classList.add('ls-changing');
  }
}
function draw() {
  if (surface && (!['detail', 'intro'].includes(panel) || detail?.id !== surface.id)) releaseSurface();
  side();
  if (!root) return;
  clearContent();
  observe();
  const top = row(root, 'ls-top');
  const statusBar = el(root, 'div', 'ls-status');
  statusBar.setAttribute('role', 'status');
  const scroll = el(root, 'div', 'ls-scroll');
  let keep = 0;
  if (!snapshot) {
    statusBar.hidden = true;
    empty(
      scroll,
      error ? tr('本地引擎不可用', 'Local engine unavailable') : tr('读取动态…', 'Loading…'),
      error || undefined,
      error ? { label: tr('重试', 'Retry'), run: () => execute(() => load(true)) } : undefined,
    );
    return;
  }
  if (panel) {
    ib(top, 'arrow-left', tr('返回', 'Back'), async () => {
      if (panel === 'write' && flushDraft) await flushDraft();
      else if (
        panel === 'write' &&
        (editor.getValue().trim() || root.querySelector('.ls-file')) &&
        !(await ctx.ui.confirm({
          title: tr('放弃这次编辑？', 'Discard your changes?'),
          ok: tr('放弃', 'Discard'),
        }))
      )
        return;
      if (panel === 'detail' || panel === 'intro') return leaveThread();
      back();
    });
    el(
      top,
      'strong',
      '',
      {
        intro: tr('认识小洛书', 'Discover Luoshu'),
        detail: tr('帖子与讨论', 'Thread'),
        write: editing
          ? editing.kind === 'reply'
            ? tr('编辑回复', 'Edit reply')
            : tr('编辑帖子', 'Edit post')
          : tr('发帖', 'New post'),
        settings: tr('兴趣与主动分享', 'Interests & sharing'),
      }[panel],
    );
    if (panel === 'write') write(scroll,top);
    if (panel === 'detail') discussion(scroll);
    if (panel === 'intro') introPage(scroll, detail);
    if (panel === 'settings') settings(scroll);
  } else {
    if (section === 'home') {
      control(
        top,
        'segmented',
        sort,
        [
          ['ranked', tr('推荐', 'For you')],
          ['following', tr('关注', 'Following')],
          ['latest', tr('最新', 'Latest')],
        ],
        async (v) => {
          if (snapshot.total !== undefined) {
            let next;
            try {
              next = await pageData({ viewer }, { section, sort: v, more: 36 });
            } catch (e) {
              draw();
              throw e;
            }
            if (!scroll.isConnected) return;
            adopt(next, true);
            side();
          }
          sort = v;
          more = 36;
          scrollTop = 0;
          scroll.scrollTop = 0;
          resetListing(keep, scroll);
          if (snapshot.issues) showFileWarning(scroll);
          feed(scroll);
        },
        tr('信息流', 'Feed'),
      );
    } else {
      if (section === 'author') ib(top, 'arrow-left', tr('返回', 'Back'), returnFromProfile);
      else ib(top, 'arrow-left', tr('动态', 'Feed'), () => go());
      if (section === 'search') {
        const search = el(top, 'input', 'ls-input');
        search.value = filter;
        search.placeholder = tr('搜索帖子、作者或话题', 'Search posts, people or topics');
        search.oninput = () => {
          filter = search.value;
          more = 36;
          observer?.disconnect();
          scroll.replaceChildren();
          feed(scroll);
        };
        search.focus();
      } else {
        const title = {
          introductions: tr('认识小洛书', 'Discover Luoshu'),
          messages: tr('消息', 'Messages'),
          own: tr('我的帖子', 'My posts'),
          trash: tr('回收站', 'Trash'),
          less: tr('已减少推荐', 'Shown less'),
          saved: tr('收藏', 'Saved'),
          history: tr('浏览记录', 'History'),
          author: tr('个人主页', 'Profile'),
          tag: '# ' + filter,
          personal: tr('我的草稿', 'My drafts'),
          drafts: tr('待确认草稿', 'Review drafts'),
        }[section];
        el(top, 'strong', '', title);
        if (section === 'own') {
          const own = button(
            top,
            tr('个人主页', 'Profile'),
            () => visitProfile(snapshot.viewer || human, own),
            'user',
            'ls-soft',
          );
          own.dataset.person = snapshot.viewer || human;
        }
      }
    }
    gap(top);
    ib(top, 'refresh', tr('刷新', 'Refresh'), () => load(true));
    if (section === 'messages') {
      const unread = (snapshot.notifications || []).filter((n) => n.unread).map((n) => n.id);
      button(
        top,
        tr('全部已读', 'Mark all read'),
        () => state('seen', null, unread),
        'check',
        'ls-soft',
      ).disabled = !unread.length;
    } else if (section !== 'trash')
      for (const [id, key, label] of [
        ['A', 'list-view', tr('时间线', 'Timeline')],
        ['B', 'layout-grid', tr('瀑布流', 'Gallery')],
      ]) {
        const b = ib(
          top,
          key,
          label,
          async () => {
            if (mine()) await state('layout', null, id);
            else {
              layout = id;
              draw();
            }
          },
          layout === id ? 'ls-on' : '',
        );
        b.setAttribute('aria-pressed', String(layout === id));
      }
    if (mine()) {
      if (section !== 'trash' && section !== 'messages')
        button(top, tr('发帖', 'New post'), () => compose(), 'pen-line', 'ls-primary');
    } else el(top, 'small', '', nameFor(viewer) + tr(' · 只读', ' · Read only'));
    keep = handles.length;
    if (snapshot.issues) showFileWarning(scroll);
    feed(scroll);
    scroll.scrollTop = scrollTop;
    scroll.onscroll = () => {
      if (scroll.isConnected && !panel) scrollTop = scroll.scrollTop;
    };
  }
  status();
}
ctx.registerView({
  id: 'sidebar',
  title: brand,
  icon: 'book-open',
  mount(host) {
    sidebar = el(host, 'nav', 'luoshu ls-side');
    side();
    return () => {
      clear(leftHandles);
      sidebar?.remove();
      sidebar = null;
    };
  },
});
ctx.registerView({
  id: 'feed',
  title: brand,
  icon: 'book-open',
  mount(host) {
    const shell = el(host, 'div', 'ls-shell');
    const mounted = (feedMount = {});
    root = el(shell, 'section', 'luoshu ls-main');
    shell.onkeydown = (e) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        (['detail', 'intro'].includes(panel) || (!panel && section === 'author')) &&
        !root.querySelector('dialog[open]') &&
        !e.target.closest('input,textarea,[contenteditable]')
      ) {
        e.preventDefault();
        void execute(panel ? leaveThread : returnFromProfile);
      }
    };
    panel = '';
    error = '';
    draw();
    execute(() => load(true));
    timer = setInterval(poll, 3500);
    const unsubscribe = ctx.subscribeLocale(() => {
      if (panel !== 'write') draw();
    });
    return () => {
      serial++;
      clearInterval(timer);
      unsubscribe();
      clearContent();
      releaseSurface();
      shell.remove();
      root = null;
      snapshot = null;
      profileTrail.length = 0;
      if (section === 'author') section = 'home';
      pendingUnread = undefined;
      imageRatios.clear();
      replyDrafts.clear();
      working = null;
      assisted = null;
      editing = null;
      detail = null;
      // A closed editor must not keep blocking cards that open the feed later.
      panel = '';
      if (feedMount === mounted) feedMount = null;
    };
  },
});

// Chat cards for posts, replies and drafts made with local_feed. A card keeps
// its own handles and never touches the Space state until the person opens it.
const cardKinds = ['post', 'reply', 'draft'];
const postId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// post, reply and draft answer {id, kind} with kind equal to the action. Any
// other result (Error:, {ok:true}, a token) throws, so the host keeps the generic record.
function receipt(call) {
  const action = call?.args?.action;
  if (call?.tool !== 'local_feed' || !cardKinds.includes(action)) throw Error('not a card');
  const r = JSON.parse(call.result);
  if (!r || typeof r.id !== 'string' || !postId.test(r.id) || r.kind !== action) throw Error('not a card');
  return r;
}
// Post text is untrusted. The card shows a plain text preview, so a link, a
// note reference, a file path or an image in it never becomes a host action.
const plainLine = (s) =>
  s
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)|!\[\[[^\]\n]*\]\]/g, '')
    .replace(/\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1');
function cardText(source) {
  const text =
    typeof source === 'string'
      ? source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/<!--[\s\S]*?-->/g, '')
      : '';
  let title = '',
    fence = null;
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (mark) {
      // A heading-like line inside fenced code is code, not the title.
      if (!fence) fence = mark[1];
      else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !line.slice(mark[0].length).trim())
        fence = null;
      continue;
    }
    if (fence) {
      if (line.trim()) lines.push(line.trim());
      continue;
    }
    const heading = !title && line.match(/^ {0,3}# +(.+?)(?:\s+#+)?\s*$/);
    if (heading) {
      title = plainLine(heading[1]).trim();
      continue;
    }
    const clean = plainLine(
      line
        .replace(/^ {0,3}#{1,6}\s+/, '')
        .replace(/^\s*(?:>\s?)+/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ''),
    ).trim();
    if (clean && !/^([-*_])(\s*\1){2,}$/.test(clean)) lines.push(clean);
  }
  return { title, body: lines.slice(0, 12).join('\n').slice(0, 800) };
}
// Cards in one conversation share one identity lookup instead of one per card.
let peopleRequest, peopleAt = 0;
function cardPeople() {
  if (!peopleRequest || Date.now() - peopleAt > 5000) {
    peopleAt = Date.now();
    peopleRequest = api('activity')
      .then((x) => x.recipients || [])
      .catch(() => {
        peopleRequest = null;
        return [];
      });
  }
  return peopleRequest;
}
// One card's own reads. Aborted when the card unmounts, so late answers and
// cover chunks never land.
async function cardApi(op, input, signal) {
  const data = await ctx.tangu.request('luoshu', '/feed', { method: 'POST', body: { op, ...input }, signal });
  if (data.error) throw Error(data.error);
  return data;
}
async function cardCover(p, path, signal) {
  const parts = [];
  let offset = 0,
    type;
  while (!signal.aborted) {
    const r = await cardApi('media', { target: p.id, path, offset }, signal);
    const bytes = Uint8Array.from(atob(r.data), (x) => x.charCodeAt(0));
    if (!bytes.length) return null;
    parts.push(bytes);
    offset += bytes.length;
    type = r.type;
    if (offset >= r.total) return signal.aborted ? null : new Blob(parts, { type });
  }
  return null;
}
async function waitForFeed() {
  const ready = () => root && !busy && root.getClientRects().length;
  for (let i = 0; i < 200 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 40));
  return !!ready();
}
const writing = () => panel === 'write' && !!root?.isConnected;
const holdForWriting = () =>
  ctx.app?.notify?.(
    tr(
      '小洛书里有一条正在写的帖子，先发布或关闭它再打开。',
      'A post is still open in the Luoshu editor. Publish or close it first.',
    ),
  );
let openTicket = 0;
// Hosts with onOpenTarget carry the post to whichever window ends up showing
// Luoshu (this one, or Luoshu's own window when the Space is locked to one).
// The target comes back to the handler below, which does the positioning.
async function openFromChat(kind, id, thread) {
  if (writing()) return holdForWriting();
  if (typeof ctx.app.onOpenTarget === 'function') {
    ++openTicket;
    await ctx.app.openSpace('luoshu', { target: JSON.stringify({ kind, id, thread: thread || '' }) });
    return;
  }
  const ticket = ++openTicket;
  if (!(await ctx.app.openSpace('luoshu')) || ticket !== openTicket) return;
  // Older hosts: a window locked to another Space opens Luoshu in a window of
  // its own without positioning, and this window opens nothing more.
  const here = ctx.tangu?.activeSpace?.();
  if (here !== undefined ? here !== 'luoshu' : !root?.isConnected && !sidebar?.isConnected) return;
  await landOn(ticket, kind, id, thread);
}
ctx.app.onOpenTarget?.((e) => {
  if (e?.space !== 'luoshu') return;
  let t;
  try {
    t = JSON.parse(e.target);
  } catch {
    return;
  }
  // The target is our own, but check it like any input before acting on it.
  if (!t || !cardKinds.includes(t.kind) || !postId.test(t.id) || (t.thread && !postId.test(t.thread))) return;
  // In a window that is just opening, the feed registers after this handler: start on the next turn.
  const ticket = ++openTicket;
  setTimeout(() => {
    if (writing()) return holdForWriting();
    void landOn(ticket, t.kind, t.id, t.thread || '').catch(() => {});
  }, 0);
});
async function landOn(ticket, kind, id, thread) {
  // The chat may sit as a tab in front of the feed inside this Space, or the feed may be closed.
  if (!root?.getClientRects().length) ctx.openView?.('feed');
  if (!(await waitForFeed()) || ticket !== openTicket) return;
  if (writing()) return holdForWriting();
  // root itself changes when a post opens as a surface page. The mount is the instance.
  const feed = feedMount;
  const current = () => ticket === openTicket && feedMount === feed && !!root?.isConnected && !writing();
  await execute(async () => {
    const data = await api('detail', { target: id });
    if (!current()) return;
    if (kind === 'draft') {
      // Drafts are reviewed as the person. Read the person's feed first, then
      // switch identity, feed and route together. A failed read changes nothing.
      if (!mine() || !snapshot) {
        const next = await pageData({ viewer: human, refresh: true, ...profileRequest() });
        if (!current()) return;
        serial++;
        viewer = human;
        adopt(next, true);
      }
      return compose(data);
    }
    if (!snapshot) {
      await load();
      if (!current() || !snapshot) return;
    }
    thread = kind === 'reply' ? thread || data.root : '';
    await openPost({ id: thread || id });
    if (thread && current()) reveal(id);
  });
}
// One post card. `r` is {kind, id} (from the receipt in chat, from the widget
// params when pinned); `call` is the tool call when there is one (chat and Desk),
// whose source paints the card before the read comes back.
function postCard(host, r, call, onGone) {
  if (!r || !cardKinds.includes(r.kind) || typeof r.id !== 'string' || !postId.test(r.id)) throw Error('not a card');
  const args = call?.args && typeof call.args === 'object' ? call.args : {};
  const abort = new AbortController();
  const { signal } = abort;
  const blobs = [];
  let card,
    disposed = false;
  // Idempotent. One failing step never keeps the others from running.
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    for (const step of [
      () => abort.abort(),
      () => blobs.splice(0).forEach((url) => URL.revokeObjectURL(url)),
      () => card?.remove(),
    ]) {
      try {
        step();
      } catch (e) {
        console.warn('[luoshu] card cleanup', e);
      }
    }
  };
  let text = cardText(args.source),
    data = null,
    writer = '',
    original = '',
    gone = false,
    unread = false,
    retry = null,
    thread = '',
    open = null,
    paint;
  try {
    card = el(host, 'article', 'luoshu ls-card');
    card.dataset.luoshuCard = r.kind;
    card.dataset.post = r.id;
    if (call) card.dataset.call = call.id;
    const context = el(card, 'small', 'ls-card-context');
    const by = row(card, 'ls-card-by');
    const heading = el(card, 'strong', 'ls-card-title');
    const body = el(card, 'div', 'ls-card-body');
    const media = el(card, 'div', 'ls-card-media');
    media.hidden = true;
    const foot = row(card, 'ls-meta ls-card-foot');
    const stats = el(foot, 'span', 'ls-row ls-card-stats');
    gap(foot);
    const note = el(foot, 'small', 'ls-card-gone');
    if (typeof ctx.app?.openSpace === 'function') {
      open = el(foot, 'button', 'ls-btn ' + (r.kind === 'draft' ? 'ls-primary' : 'ls-soft'));
      open.type = 'button';
      open.dataset.action = 'open';
      open.onclick = (e) => void viewFromChat(e, r.kind, r.id, thread).catch(() => {});
    }
    // Labels only. Switching the interface language repaints in place and
    // keeps what the reads already found, including a confirmed deletion.
    paint = () => {
      heading.textContent = text.title;
      heading.hidden = !text.title;
      body.textContent = text.body;
      body.hidden = !text.body;
      context.hidden = r.kind === 'post';
      context.textContent =
        r.kind === 'reply'
          ? original
            ? tr('回复 《' + original + '》', 'Reply to “' + original + '”')
            : tr('回复', 'Reply')
          : r.kind === 'draft'
            ? tr('草稿 · 待你审核', 'Draft · Waiting for your review')
            : '';
      by.replaceChildren();
      if (writer) {
        const who = el(by, 'span', 'ls-row ls-user');
        portrait(who, writer);
        el(who, 'b', '', nameFor(writer));
      }
      if (data?.published) el(by, 'small', '', ago(data.published));
      by.hidden = !by.childElementCount;
      stats.replaceChildren();
      if (data && r.kind !== 'draft' && data.kind !== 'draft')
        for (const [n, key, label] of [
          [data.comments, 'message-circle', tr('讨论', 'Comments')],
          [data.likes, 'heart', tr('点赞', 'Likes')],
        ]) {
          if (typeof n !== 'number') continue;
          const s = el(stats, 'span', 'ls-row ls-card-stat');
          s.title = label;
          icon(s, key, 14);
          el(s, 'span', '', String(n));
        }
      note.hidden = !gone && !unread;
      note.textContent = gone
        ? r.kind === 'draft'
          ? tr('草稿已处理', 'Draft handled')
          : tr('已删除', 'Deleted')
        : unread
          ? tr('暂时读不到', 'Not available right now')
          : '';
      if (retry) retry.textContent = tr('再读一次', 'Try again');
      if (open)
        open.textContent =
          r.kind === 'draft' ? tr('去小洛书审核', 'Review in Luoshu') : tr('查看', 'View');
      const img = media.querySelector('img');
      if (img) img.alt = img.dataset.failed ? tr('无法加载图片', 'Image unavailable') : text.title || tr('图片', 'Image');
      const lead = media.querySelector('.ls-kind span');
      if (lead && data) lead.textContent = mediaCaption(data, data.files[0]);
    };
    paint();
  } catch (e) {
    cleanup();
    throw e;
  }
  const setUnread = (v) => {
    unread = v;
    if (v && !retry) {
      retry = el(card.querySelector('.ls-card-foot'), 'button', 'ls-btn ls-soft');
      retry.type = 'button';
      retry.dataset.action = 'retry';
      retry.onclick = () => void fill();
    } else if (!v && retry) {
      retry.remove();
      retry = null;
    }
    paint();
  };
  const fill = async () => {
    if (typeof ctx.tangu?.request !== 'function') return;
    let got;
    try {
      got = await cardApi('detail', { target: r.id }, signal);
    } catch (e) {
      // Only this read answering "missing" means gone. Anything else
      // (changed, unavailable, damaged, offline) keeps the card as it is;
      // a card with nothing to show says so and offers another read.
      if (signal.aborted) return;
      if (e?.message !== 'missing') {
        if (!text.title && !text.body && !data) setUnread(true);
        return;
      }
      gone = true;
      card.dataset.state = 'gone';
      open?.remove();
      open = null;
      paint();
      // A handled draft is not a deleted object: only posts and replies tell the host.
      if (r.kind !== 'draft') onGone?.();
      return;
    }
    if (signal.aborted) return;
    // The reference names what it points at. A draft read as a post (or the
    // other way round) is not this card's object: show it as unreadable.
    if ((got?.kind === 'draft') !== (r.kind === 'draft')) {
      setUnread(true);
      return;
    }
    setUnread(false);
    data = got;
    if (!(typeof args.source === 'string' && args.source.trim())) {
      const read = cardText(got.source);
      if (read.title || read.body) text = read;
    }
    card.dataset.state = 'read';
    paint();
    const people = await cardPeople();
    if (signal.aborted) return;
    writer = people.find((p) => p.uid === got.author)?.key || '';
    paint();
    if (got.kind === 'draft' || r.kind === 'draft') return;
    const files = Array.isArray(got.files) ? got.files : [];
    const cover = got.cover || files.find((f) => f.type?.startsWith('image/'))?.path;
    const media = card.querySelector('.ls-card-media');
    if (cover) {
      media.hidden = false;
      const img = el(media, 'img', 'ls-cover');
      paint();
      cardCover(got, cover, signal)
        .then((blob) => {
          if (!blob || signal.aborted) return;
          const url = URL.createObjectURL(blob);
          blobs.push(url);
          img.src = url;
        })
        .catch(() => {
          if (signal.aborted) return;
          img.dataset.failed = '1';
          paint();
        });
    } else if (files.length) {
      media.hidden = false;
      const lead = row(media, 'ls-kind');
      icon(lead, mediaLabel(files[0])[0], 18);
      el(lead, 'span');
      paint();
    }
    if (r.kind === 'reply' && got.root) {
      thread = got.root;
      const parent = await cardApi('detail', { target: got.root }, signal).catch(() => null);
      if (signal.aborted || !parent) return;
      original = cardText(parent.source).title || (parent.summary || '').split('\n').find(Boolean) || '';
      paint();
    }
  };
  void fill()
    .catch(() => {})
    .finally(() => {
      if (!signal.aborted) card.dataset.settled = '1';
    });
  return { paint, cleanup };
}
function mountPost(host, r, call, onGone) {
  const card = postCard(host, r, call, onGone);
  let unsubscribe;
  try {
    unsubscribe = ctx.subscribeLocale?.(() => {
      try {
        card.paint();
      } catch (e) {
        console.warn('[luoshu] card repaint', e);
      }
    });
  } catch (e) {
    card.cleanup();
    throw e;
  }
  return () => {
    try {
      unsubscribe?.();
    } catch (e) {
      console.warn('[luoshu] card cleanup', e);
    }
    card.cleanup();
  };
}
// A post read on its own, for a quick look from chat without leaving it: the
// card's "View" opens this in the host's link preview. Read only, like a card:
// its own reads, its own markdown handles, never the feed's state, never a
// receipt (seen / history are written when the person opens the full page).
// A reply opens its thread with that reply marked.
const peekMarkdown = (source) =>
  source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]\n]*\]\(\s*<?media\/[^)\n]*\)|!\[\[(?:web|media)\/[^\]\n]*\]\]/g, '')
    .replace(/!\[/g, '\\!\\[')
    .replace(/<(?=img|video|audio|source|iframe)/gi, '&lt;');
function postPeek(host, params, view) {
  const kind = params?.kind,
    id = params?.id;
  const abort = new AbortController();
  const { signal } = abort;
  const marks = [];
  const box = el(host, 'article', 'luoshu ls-peek');
  let post = null,
    target = '',
    people = [],
    failed = '',
    cover = null, // { url } once read, { failed } when it cannot be shown; read once per mount
    placed = false;
  const release = () => {
    while (marks.length) {
      try {
        marks.pop()?.dispose?.();
      } catch (e) {
        console.warn('[luoshu] peek cleanup', e);
      }
    }
  };
  const md = (parent, text) => {
    const clean = peekMarkdown(typeof text === 'string' ? text : '');
    if (!clean.trim()) return;
    marks.push(ctx.ui.mountMarkdown(el(parent, 'div', 'ls-md'), { markdown: clean }));
  };
  const who = (parent, uid, at) => {
    const by = row(parent, 'ls-peek-by');
    const key = people.find((p) => p.uid === uid)?.key || '';
    portrait(by, key);
    el(by, 'b', '', key ? nameFor(key) : '');
    if (at) el(by, 'small', '', ago(at));
    return by;
  };
  const openFull = async () => {
    await openFromChat(kind, id, post && post.id !== id ? post.id : '');
    // The full page opened behind this preview when it stayed in the same Space: put the preview away.
    try {
      view?.close?.();
    } catch (e) {
      console.warn('[luoshu] peek close', e);
    }
  };
  const draw = () => {
    release();
    box.replaceChildren();
    const head = row(box, 'ls-peek-head');
    gap(head);
    if (typeof ctx.app?.openSpace === 'function' && cardKinds.includes(kind) && failed !== 'missing') {
      const full = el(head, 'button', 'ls-btn ls-soft', tr('在小洛书中打开', 'Open in Luoshu'));
      full.type = 'button';
      full.dataset.action = 'open-full';
      full.onclick = () => void openFull().catch(() => {});
    }
    if (!post) {
      const note = el(box, 'p', 'ls-peek-note');
      note.textContent =
        failed === 'missing'
          ? tr('这条帖子已删除', 'This post was deleted')
          : failed
            ? tr('暂时读不到', 'Not available right now')
            : tr('正在读取…', 'Loading…');
      if (failed && failed !== 'missing') {
        const again = el(box, 'button', 'ls-btn ls-soft', tr('再读一次', 'Try again'));
        again.type = 'button';
        again.dataset.action = 'retry';
        again.onclick = () => void fill();
      }
      return;
    }
    const top = el(box, 'section', 'ls-peek-post');
    who(top, post.author, post.published);
    if (cover?.url) {
      const img = el(el(top, 'div', 'ls-peek-cover'), 'img', 'ls-cover');
      img.alt = cardText(post.body).title || tr('图片', 'Image');
      img.onerror = () => img.parentElement?.remove();
      img.src = cover.url;
    }
    md(top, post.body);
    // Audio, video and web attachments play on the full page; say they are there.
    const files = (Array.isArray(post.files) ? post.files : []).filter((f) => !f.type?.startsWith('image/'));
    if (files.length) {
      const list = row(top, 'ls-peek-files');
      for (const f of files) {
        const item = el(list, 'span', 'ls-row ls-kind');
        icon(item, mediaLabel(f)[0], 14);
        el(item, 'span', '', mediaCaption(post, f));
      }
    }
    const replies = Array.isArray(post.replies) ? post.replies : [];
    el(box, 'strong', 'ls-peek-count', tr('讨论', 'Discussion') + ' · ' + replies.length);
    if (!replies.length) el(box, 'small', 'ls-peek-note', tr('暂无评论', 'No comments yet'));
    for (const r of replies) {
      const item = el(box, 'article', 'ls-reply');
      item.dataset.reply = r.id;
      if (r.id === target) item.classList.add('ls-arrival');
      who(item, r.author, r.published);
      md(item, r.body);
    }
    // Only the first time: a language switch redraws without pulling the reader back.
    if (!placed && target) {
      placed = true;
      requestAnimationFrame(() => box.querySelector('.ls-reply.ls-arrival')?.scrollIntoView({ block: 'center' }));
    }
  };
  const loadCover = () => {
    const images = (Array.isArray(post?.files) ? post.files : []).filter((f) => f.type?.startsWith('image/'));
    const path = post?.cover || images[0]?.path;
    if (!path || cover) return;
    cover = { pending: true };
    cardCover(post, path, signal)
      .then((blob) => {
        if (!blob || signal.aborted) return;
        cover = { url: URL.createObjectURL(blob) };
        draw();
      })
      .catch(() => {
        if (!signal.aborted) cover = { failed: true };
      });
  };
  const fill = async () => {
    failed = '';
    draw();
    try {
      if (!cardKinds.includes(kind) || kind === 'draft' || typeof id !== 'string' || !postId.test(id)) throw Error('unavailable');
      const got = await cardApi('detail', { target: id }, signal);
      if (got?.kind === 'draft') throw Error('unavailable');
      // A reply opens in its thread, marked.
      const thread = got.root && got.root !== got.id ? await cardApi('detail', { target: got.root }, signal) : got;
      if (signal.aborted) return;
      target = thread === got ? '' : got.id;
      post = thread;
    } catch (e) {
      if (signal.aborted) return;
      failed = e?.message === 'missing' ? 'missing' : 'unavailable';
    }
    draw();
    box.dataset.settled = '1';
    if (!post) return;
    loadCover();
    // Names come from a shared lookup: show the post first, names when they arrive.
    const found = await cardPeople();
    if (signal.aborted || !found.length) return;
    people = found;
    draw();
  };
  void fill();
  const unsubscribe = ctx.subscribeLocale?.(() => {
    if (!signal.aborted) draw();
  });
  return () => {
    abort.abort();
    try {
      unsubscribe?.();
    } catch (e) {
      console.warn('[luoshu] peek cleanup', e);
    }
    release();
    if (cover?.url) URL.revokeObjectURL(cover.url);
    box.remove();
  };
}
ctx.registerView({
  id: 'post',
  title: () => tr('帖子', 'Post'),
  icon: 'book-open',
  mount: (host, view) => postPeek(host, view?.getParams?.() || {}, view),
});
// Quick look first. ⌘ / Ctrl-click, drafts (reviewed in the editor) and hosts
// that cannot preview here (Mini, older hosts) go to the Luoshu Space as before.
async function viewFromChat(e, kind, id, thread) {
  if (kind !== 'draft' && !e?.metaKey && !e?.ctrlKey && typeof ctx.workspace?.open === 'function') {
    try {
      const r = await ctx.workspace.open({ view: 'post', params: { kind, id } }, { mode: 'preview', title: brand() });
      if (r?.ok) return;
    } catch (err) {
      console.warn('[luoshu] preview', err);
    }
  }
  await openFromChat(kind, id, thread);
}

// Hosts with widgets: the post card is a widget. It shows under the reply for
// successful post / reply / draft calls and can be pinned to the card rail, a
// dashboard or Home. A pin stores {kind, id} only and reads the post again.
// Older hosts: the same card as a chat-only result card.
if (typeof ctx.registerWidget === 'function') {
  ctx.registerWidget({
    id: 'post',
    title: () => tr('帖子', 'Post'),
    sizes: ['md', 'wide', 'lg', 'full'],
    tools: [
      {
        tool: 'local_feed',
        match: (call) => cardKinds.includes(call.args?.action),
        // The receipt is checked here, so a failed call keeps the generic record.
        params: (call) => {
          const r = receipt(call);
          return { kind: r.kind, id: r.id };
        },
      },
    ],
    mount: (host, w) => mountPost(host, w.params, w.call, () => w.markDeleted()),
  });
} else {
  ctx.registerToolResultRenderer?.({
    tool: 'local_feed',
    title: () => tr('帖子', 'Post'),
    match: (call) => cardKinds.includes(call.args?.action),
    // The receipt is checked synchronously, so a failed call keeps the generic record.
    mount: (host, call) => mountPost(host, receipt(call), call),
  });
}
ctx.addStyle(`
.luoshu.ls-card{display:grid;gap:6px;height:auto;min-height:0;container-type:normal;user-select:text}
.luoshu.ls-card .ls-card-context{font-size:var(--ui-font-meta);color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.luoshu.ls-card .ls-card-by{gap:7px;font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu.ls-card .ls-card-by b{color:var(--text);font-weight:550}
.luoshu.ls-card .ls-card-title{font-weight:600;line-height:1.45}
.luoshu.ls-card .ls-card-body{line-height:1.75;white-space:pre-line;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:6;line-clamp:6;overflow:hidden}
.luoshu.ls-card .ls-card-media .ls-cover{max-height:220px;width:auto;max-width:100%}
.luoshu.ls-card .ls-card-media .ls-kind{gap:6px;color:var(--text-muted);font-size:var(--ui-font-meta)}
.luoshu.ls-card .ls-card-foot{gap:10px;margin-top:2px;font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu.ls-card .ls-card-stats{gap:12px}
.luoshu.ls-card .ls-card-stat{gap:4px}
.luoshu.ls-card [hidden]{display:none}
.luoshu.ls-peek{display:grid;gap:12px;align-content:start;max-width:680px;margin:0 auto;padding:16px 20px 28px;height:auto;min-height:0;user-select:text}
.luoshu.ls-peek [hidden]{display:none}
.luoshu.ls-peek .ls-peek-head{gap:8px}
.luoshu.ls-peek .ls-peek-by{gap:7px;font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu.ls-peek .ls-peek-by b{color:var(--text);font-weight:550}
.luoshu.ls-peek .ls-peek-post{display:grid;gap:10px}
.luoshu.ls-peek .ls-peek-cover .ls-cover{max-height:320px;width:auto;max-width:100%}
.luoshu.ls-peek .ls-peek-count{padding-top:12px;border-top:1px solid var(--border)}
.luoshu.ls-peek .ls-peek-note{color:var(--text-muted)}
.luoshu.ls-peek .ls-peek-files{gap:12px;flex-wrap:wrap;font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu.ls-peek .ls-peek-files .ls-kind{gap:5px}
.luoshu.ls-peek .ls-reply{display:grid;gap:6px}
.luoshu .ls-prefs{display:grid;gap:12px}
.luoshu .ls-prefs .ls-line{margin:0;padding:8px 0;border:0}
.luoshu .ls-policy-head{padding-top:14px;border-top:1px solid var(--border)}
.luoshu .ls-permissions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,245px),1fr));gap:4px 18px;min-width:0;margin:0;padding:0 0 12px;border:0}
.luoshu .ls-permissions legend{font-size:var(--ui-font-meta);color:var(--text-muted);padding-bottom:6px}
.luoshu .ls-permissions label{padding:6px 0;cursor:pointer}
.luoshu .ls-permissions label:has(:disabled){opacity:.55;cursor:default}
.luoshu .ls-prefs .ls-primary,.luoshu .ls-intro .ls-primary{justify-self:start;margin-top:10px}
.luoshu .ls-welcome{max-width:1230px;margin:auto;padding:0 27px 12px}
.luoshu .ls-welcome button{font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu .ls-art{display:block;width:100%;aspect-ratio:1.45;border-radius:var(--radius-md);overflow:hidden;position:relative}
.luoshu .ls-intro .ls-art,.luoshu .ls-post .ls-art{aspect-ratio:3}
.luoshu .ls-sun{background:radial-gradient(ellipse 85% 45% at 80% 110%,#744835 99%,transparent),radial-gradient(ellipse 90% 48% at 10% 98%,#b56545 99%,transparent),radial-gradient(circle at 62% 49%,#ffecbe 15%,transparent 15.6%),linear-gradient(160deg,#df9072,#fbd5a3)}
.luoshu .ls-orbit{background:radial-gradient(circle at 66% 37%,#fbc379 4%,transparent 4.5%),radial-gradient(circle at 39% 61%,#f8efe1 13%,transparent 13.5%),linear-gradient(150deg,#243346,#607a90);aspect-ratio:1.12}
.luoshu .ls-orbit:after{content:"";position:absolute;inset:34% 13%;border-radius:50%;border:1px solid #fff8;transform:rotate(-28deg)}
.luoshu .ls-wave{background:repeating-radial-gradient(ellipse at 30% 130%,transparent 0 11px,#eaf7ec55 12px,transparent 13px 18px),linear-gradient(145deg,#99beb5,#305d60);aspect-ratio:1.7}

@keyframes ls-feed-in{from{opacity:.55}to{opacity:1}}
@media(prefers-reduced-motion:no-preference){.luoshu .ls-changing{animation:ls-feed-in var(--duration-fast) var(--ease-surface)}}
.ls-shell{height:100%;min-height:0;position:relative;isolation:isolate;overflow:hidden}
.ls-shell>.ls-origin{position:absolute;pointer-events:none;width:22px;height:22px;border-radius:50%;transform:translate(-50%,-50%)}
.ls-shell>.ls-surface{position:absolute;inset:0;z-index:3;background:var(--bg-card);border-radius:var(--radius-md)}
.luoshu .ls-btn{transition:background-color var(--duration-fast),color var(--duration-fast)}
.luoshu .ls-open strong{transition:color var(--duration-fast)}
@media(prefers-reduced-motion:reduce){.luoshu .ls-btn,.luoshu .ls-open strong{transition:none}}

.luoshu{font:var(--ui-font-body)/1.55 var(--font-ui);color:var(--text);min-height:0;min-width:0;height:100%;width:100%;display:flex;flex-direction:column;-webkit-app-region:no-drag;overflow-wrap:anywhere;container-type:inline-size}
.luoshu *{box-sizing:border-box}
.luoshu .ls-row,.luoshu .ls-btn,.luoshu .ls-status{display:flex;align-items:center;gap:8px;min-width:0}
.luoshu .ls-wrap{flex-wrap:wrap}
.luoshu .ls-gap{flex:1}
.luoshu .ls-btn{background:none;cursor:pointer;border:0;color:inherit;border-radius:var(--radius-sm);padding:5px 8px;justify-content:center;font:inherit;white-space:nowrap}
.luoshu .ls-btn:disabled{opacity:.6;cursor:default}
.luoshu .ls-btn:not(.ls-open,:disabled):hover,.luoshu .ls-soft{background:var(--overlay-light)}
.luoshu .ls-btn:focus-visible{outline:2px solid var(--signal);outline-offset:2px}
.luoshu .ls-btn svg{flex-shrink:0}
.luoshu .ls-on,.luoshu .ls-btn.ls-on:hover{background:var(--overlay-medium);color:var(--text)}
.luoshu small,.luoshu .ls-icon{font-size:var(--ui-font-meta);color:var(--text-faint)}
.luoshu .ls-icon{min-width:29px;height:29px;padding:4px;gap:4px}
.luoshu .ls-mark{color:var(--accent-ink)}
.luoshu .ls-mark svg{fill:currentColor}
.luoshu .ls-primary{font-weight:540;color:var(--on-action);background:var(--action-fill);padding:6px 13px}
.luoshu .ls-btn.ls-primary:hover{background:var(--action-fill-hover);color:var(--on-action)}
.luoshu.ls-side{padding:7px 10px 13px;overflow:auto;gap:2px}
.luoshu .ls-brand,.luoshu .ls-switch{padding:4px 8px;min-height:44px}
.luoshu .ls-brand strong,.luoshu .ls-top strong{font-size:var(--ui-font-title);font-weight:600}
.luoshu .ls-nav{justify-content:flex-start;width:100%;min-height:36px;padding:6px 11px;gap:12px}
.luoshu .ls-label{padding:19px 11px 5px}
.luoshu .ls-topic{color:var(--text-muted);background:var(--overlay-light);padding:4px 7px;font-size:var(--ui-font-meta)}
.luoshu .ls-side,.luoshu .ls-switch{flex-shrink:0}
.luoshu .ls-user{justify-content:flex-start;gap:7px}
.luoshu .ls-user b,.luoshu .ls-top strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}
.luoshu .ls-user small{font-size:var(--ui-font-caption)}
.luoshu .ls-avatar{display:grid;place-items:center;width:25px;height:25px;flex:none;border-radius:50%;background:var(--overlay-medium);font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu .ls-top{padding:14px 27px;min-height:58px;gap:6px;flex-wrap:wrap}
.luoshu .ls-top .ls-control{min-width:196px}
.luoshu .ls-top .ls-primary{margin-left:7px}
.luoshu .ls-status{justify-content:center;padding:5px 15px;color:var(--text-muted)}
.luoshu .ls-status[hidden]{display:none}
.luoshu .ls-scroll{flex:1;min-height:0;overflow:auto;overflow-anchor:none}
.luoshu .ls-profile,.luoshu .ls-profile-list{max-width:1230px;margin:auto;padding:0 27px 20px}
.luoshu .ls-profile-card{gap:20px;padding:8px 0 21px}
.luoshu .ls-profile-card .ls-avatar{width:80px;height:80px;font-size:var(--ui-font-display)}
.luoshu .ls-profile-identity{min-width:0;flex:1}
.luoshu .ls-profile-identity strong{font-size:var(--ui-font-display);font-weight:610;line-height:1.25}
.luoshu .ls-profile-identity small{flex:none}
.luoshu .ls-bio{margin-top:5px;white-space:pre-wrap;color:var(--text-muted);font-size:var(--ui-font-heading)}
.luoshu .ls-profile .ls-control{width:fit-content;min-width:min(290px,100%);max-width:100%}
.luoshu .ls-profile-actions .ls-primary{padding-inline:17px}
.luoshu .ls-profile-person,.luoshu .ls-discussion{padding:12px 0;border-bottom:1px solid var(--border)}
.luoshu .ls-discussion .ls-summary{-webkit-line-clamp:3;margin-inline:0;color:var(--text)}
.luoshu .ls-mention-link{padding:2px 4px;font-size:var(--ui-font-meta);color:var(--accent-ink)}
.ls-profile-form,.ls-profile-form label{display:grid;gap:8px}
.ls-profile-form .ls-share-list{display:flex;align-items:center}
.ls-profile-form .ls-bio-field{width:100%;resize:vertical;font:inherit;box-sizing:border-box}
.ls-profile-form small{color:var(--text-muted);font-size:var(--ui-font-meta)}
.ls-profile-form [role=alert]:empty{display:none}
@container (max-width:610px){
  .luoshu .ls-profile,.luoshu .ls-profile-list{padding-inline:13px}
  .luoshu .ls-profile-card{gap:12px;flex-wrap:wrap}
  .luoshu .ls-profile-identity{flex-basis:140px}
  .luoshu .ls-profile-card .ls-avatar{width:56px;height:56px}
  .luoshu .ls-profile-identity strong{font-size:var(--ui-font-title)}
  .luoshu .ls-bio{font-size:var(--ui-font-body)}
}
.luoshu .ls-wall{max-width:1230px;margin:auto;padding:3px 27px 56px;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:20px}
.luoshu .ls-col,.luoshu .ls-tile{min-width:0}
.luoshu .ls-tile{margin-bottom:21px}
.luoshu .ls-open{display:block;text-align:left;white-space:normal;user-select:text;width:100%;padding:0}
.luoshu .ls-open:hover strong{color:var(--accent-ink)}
.luoshu .ls-open strong{font-size:var(--ui-font-title);font-weight:590;line-height:1.5;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin:9px 2px 3px}
.luoshu .ls-note{background:var(--bg-card);padding:12px 15px 15px;border-radius:var(--radius-md);box-shadow:var(--card-shadow)}
.luoshu .ls-kind{color:var(--accent-ink);margin:8px 0}
.luoshu .ls-summary{display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;line-height:1.75;color:var(--text-muted);margin:3px 2px}
.luoshu .ls-meta{gap:2px;margin-top:5px}
.luoshu .ls-meta .ls-user{font-size:var(--ui-font-meta);color:var(--text-muted);padding:3px}
.luoshu .ls-cover{width:100%;height:auto;display:block;border-radius:var(--radius-md);max-height:500px;object-fit:cover;background:var(--bg-card)}
.luoshu .ls-cover:not([src]){aspect-ratio:1.35;color:transparent}
.luoshu .ls-wide .ls-cover{width:auto;max-width:100%;max-height:550px;object-fit:contain;margin:12px 0}
.luoshu .ls-work{padding:10px 0}
.luoshu .ls-player,.luoshu .ls-html{width:100%;max-height:520px;border:0;border-radius:var(--radius-md)}
.luoshu .ls-html{display:block;background:white}
.luoshu .ls-web>small{display:block;padding-top:6px}
.luoshu .ls-web:is(:not([data-ready]),[data-ready=loading]){min-height:96px}
.luoshu .ls-web-cover{pointer-events:none}
.luoshu .ls-narrow{max-width:734px;margin:auto;padding:6px 25px 64px}
.luoshu .ls-post{padding:14px 0}
.luoshu .ls-post+.ls-post,.luoshu .ls-line{border-top:1px solid var(--border)}
.luoshu .ls-post .ls-open{padding:0 8px 0 40px}
.luoshu .ls-post .ls-summary{-webkit-line-clamp:14;color:var(--text)}
.luoshu .ls-md{margin:11px 0;line-height:1.75}
.luoshu .ls-badge{color:var(--accent-ink);font-weight:650;margin-left:auto}
.luoshu .ls-event{width:100%;text-align:left;gap:13px;align-items:flex-start;padding:16px 10px;white-space:normal}
.luoshu .ls-event-body{display:grid;min-width:0;flex:1;gap:5px}
.luoshu .ls-event-body b,.luoshu .ls-event-excerpt{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.luoshu .ls-event-body small,.luoshu .ls-event-excerpt{color:var(--text-muted)}
.luoshu .ls-event-body small{white-space:nowrap}
.luoshu .ls-dot{width:7px;height:7px;background:var(--accent-ink);border-radius:50%;flex:none;margin-top:7px}
.luoshu .ls-reply.ls-arrival{background:var(--overlay-light);border-radius:var(--radius-md);padding:8px}
.luoshu .ls-bin{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:16px 0;border-top:1px solid var(--border)}
.luoshu .ls-bin-copy{display:grid;flex:1 1 200px;gap:6px;min-width:0}
.luoshu .ls-bin-copy strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.luoshu .ls-bin-copy small{color:var(--text-muted)}
.luoshu .ls-reply{margin:12px 0}
.luoshu .ls-reply .ls-md{margin:0 0 8px 39px}
.luoshu .ls-line{padding:15px 0;margin:13px 0;font-weight:530}
.luoshu .ls-input{flex:1;min-width:0;font:inherit;padding:8px 11px;background:var(--bg-card);border:1px solid var(--border);border-radius:var(--radius-sm);color:var(--text)}
.luoshu .ls-field,.luoshu .ls-files{display:grid;gap:8px;padding:12px 0}
.luoshu .ls-compose{max-width:666px;padding:40px 24px}
.luoshu .ls-identity{gap:9px;flex-wrap:wrap;min-height:34px}
.luoshu .ls-identity .ls-avatar{width:32px;height:32px}
.luoshu .ls-identity .ls-row,.luoshu .ls-identity small,.luoshu .ls-preview-toggle{color:var(--text-muted);gap:5px}
.luoshu .ls-compose [hidden],.luoshu .ls-top [hidden]{display:none}
.luoshu .ls-editor{margin:28px 0 23px;min-height:56px}
.luoshu .ls-visual{position:relative;min-height:56px;cursor:text}
.luoshu .ls-visual .ProseMirror .is-empty::before{content:none}
.luoshu .ls-visual .ProseMirror p{margin-block:0;line-height:1.85}
.luoshu .ls-compose:has(.ls-preview:not([hidden])) .ls-assist{display:none}
.luoshu .ls-placeholder{position:absolute;top:3px;pointer-events:none;font-size:var(--ui-font-title);color:var(--text-muted)}
.luoshu .ls-actions{margin:18px 0 0 -8px;gap:6px;color:var(--text-muted)}
.luoshu .ls-actions button{gap:6px}
.luoshu .ls-assist{background:var(--overlay-light);padding:12px 14px;border-radius:var(--radius-sm);margin-top:12px}
.luoshu .ls-assist .ls-hint{padding-bottom:0}
.luoshu .ls-compose .ls-files{grid-template-columns:repeat(3,minmax(0,1fr));padding:0;gap:10px}
.luoshu .ls-files .ls-file:not(.ls-photo){grid-column:1/-1}
.luoshu .ls-files .ls-photo{background:transparent;position:relative;padding:0;aspect-ratio:1}
.luoshu .ls-files .ls-photo:only-child{grid-column:1/-1;aspect-ratio:auto}
.luoshu .ls-photo .ls-enlarge{padding:0;width:100%;height:100%}
.luoshu .ls-photo .ls-thumb{width:100%;height:100%;display:block;object-fit:cover;border-radius:var(--radius-md)}
.luoshu .ls-files .ls-photo:only-child{width:fit-content;max-width:100%}
.luoshu .ls-photo:only-child .ls-thumb{width:auto;max-width:100%;height:auto;max-height:48vh;object-fit:contain}
.luoshu .ls-photo .ls-icon{position:absolute;top:9px;right:9px;background:var(--bg-card);border-radius:50%;width:25px;min-width:25px;height:25px;color:var(--text)}
.luoshu .ls-zoom{padding:0;background:transparent;border:0;cursor:zoom-out}
.luoshu .ls-zoom::backdrop{background:var(--overlay-scrim)}
.luoshu .ls-zoom img{display:block;max-width:90vw;max-height:90vh}
.luoshu .ls-review.ls-source{font-family:var(--font-mono);min-height:40vh}
.luoshu .ls-top:has(.ls-preview-toggle) .ls-primary{padding-inline:20px}
@container (max-width:450px){
.luoshu .ls-actions{gap:2px}
.luoshu .ls-actions button{padding-inline:5px}
.luoshu .ls-top:has(.ls-preview-toggle) .ls-primary{padding-inline:12px}
.luoshu .ls-preview-toggle svg{display:none}
}
.luoshu .ls-review{width:100%;font:inherit;border:0;resize:vertical;min-height:210px;line-height:1.8;color:var(--text);background:transparent}
.luoshu .ls-back{font-size:var(--ui-font-display);line-height:1}

.luoshu .ls-file{padding:4px 8px;font-size:var(--ui-font-meta);color:var(--text-muted);border-radius:var(--radius-sm);background:var(--overlay-light)}
.luoshu .ls-hint,.luoshu .ls-warning{display:block;padding:5px 0 12px;line-height:1.7}
.luoshu .ls-draft{white-space:pre-wrap;justify-content:flex-start;text-align:left;width:100%;padding:14px}
.luoshu .ls-empty{display:grid;place-items:center;min-height:65%}
.luoshu .ls-more{margin:0 auto 40px}
@container (max-width:610px){.luoshu .ls-top{padding:9px 12px;gap:3px}.luoshu .ls-wall{padding-inline:13px;gap:12px}.luoshu .ls-narrow{padding-inline:16px}.luoshu .ls-top .ls-control{min-width:0}.luoshu .ls-meta .ls-user small{display:none}}
.luoshu .ls-avatar{overflow:hidden;position:relative}
.luoshu .ls-avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.luoshu .ls-tile .ls-open{position:relative}
.luoshu .ls-tile .ls-note{background:var(--overlay-light);box-shadow:none;padding:18px 21px 22px}
.luoshu .ls-count,.luoshu .ls-photo .ls-pick,.luoshu .ls-grip{position:absolute;display:flex;align-items:center;border-radius:var(--radius-sm);background:var(--action-fill);color:var(--on-action);font-size:var(--ui-font-meta);padding:4px 8px}
.luoshu .ls-count{right:10px;top:10px}
.luoshu .ls-duration{left:10px;right:auto}
.luoshu .ls-thread{display:grid;grid-template-rows:minmax(0,1fr) auto;grid-template-columns:minmax(0,1fr);padding:4px 24px 18px;gap:10px 26px;width:100%;margin-inline:auto;max-width:760px;overflow:hidden}
.luoshu .ls-thread .ls-reading{overflow:auto;min-height:0;margin:0;max-width:none;padding:4px 10px 20px 0}
.luoshu .ls-reading .ls-row{flex-wrap:wrap}
.luoshu .ls-reading .ls-user{max-width:100%}
.luoshu .ls-gallery{display:flex;min-height:0;flex-direction:column;gap:12px;justify-content:center;background:var(--overlay-light);border-radius:var(--radius-md);padding:12px}
.luoshu .ls-gallery .ls-stage{padding:0;flex:1;min-height:0;cursor:zoom-in}
.luoshu .ls-stage img{width:100%;height:100%;object-fit:contain;border-radius:var(--radius-md)}
.luoshu .ls-pager{justify-content:safe center;overflow:auto;padding:3px;position:relative}
.luoshu .ls-pager .ls-mini{padding:2px;min-width:48px;opacity:.65}
.luoshu .ls-mini[aria-pressed=true]{outline:2px solid var(--accent-ink);opacity:1}
.luoshu .ls-mini img{width:44px;height:40px;object-fit:cover;border-radius:var(--radius-sm)}
.luoshu .ls-lightbox .ls-icon{position:absolute;right:12px;top:12px;background:var(--bg-card);color:var(--text)}
.luoshu .ls-lightbox :is(.ls-prev,.ls-next){top:50%}
.luoshu .ls-lightbox .ls-prev{left:12px}
.luoshu .ls-addressed,.luoshu .ls-at,.luoshu .ls-subscribe[aria-pressed=true]{color:var(--accent-ink)}
.luoshu .ls-mentions{gap:4px;min-width:0;flex-wrap:wrap}
.luoshu .ls-mentions .ls-soft{padding:2px 6px;max-width:100%;overflow-wrap:anywhere}
.luoshu .ls-mute,.luoshu .ls-subscribe{font-size:var(--ui-font-meta);color:var(--text-muted)}
.luoshu .ls-thread .ls-respond{background:var(--overlay-light);border-radius:var(--radius-md);padding:8px 12px}
.luoshu .ls-respond .ls-line{border:0;margin:0;padding:0}
.luoshu .ls-respond textarea{border:0;resize:none;background:transparent;min-width:0;padding:4px}
.luoshu .ls-quote{display:block;margin-bottom:5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.luoshu .ls-branch{margin-left:30px;border-left:1px solid var(--border);padding-left:10px}
.luoshu .ls-fold,.luoshu .ls-incoming{color:var(--accent-ink);font-size:var(--ui-font-meta)}
.luoshu .ls-fold{margin-left:28px}
.luoshu .ls-compose .ls-files{grid-template-columns:repeat(3,minmax(0,1fr))}
.luoshu .ls-photo .ls-pick{left:7px;bottom:7px;background:var(--bg-card);color:var(--text)}
.luoshu .ls-photo .ls-pick[aria-pressed=true]{background:var(--action-fill);color:var(--on-action)}
.luoshu .ls-grip{right:7px;bottom:7px;cursor:grab;padding:4px;background:var(--bg-card);color:var(--text)}
.luoshu .ls-photo:only-child .ls-grip{display:none}
.luoshu .ls-photo:focus-visible{outline:2px solid var(--accent-ink)}
.luoshu .ls-photo img{pointer-events:none}
.luoshu .ls-save{color:var(--text-muted)}
.luoshu :is(.ls-incoming,.ls-pager,.ls-pick,.ls-quote,.ls-branch)[hidden]{display:none}
@container(min-width:835px){
.luoshu .ls-split{grid-template-columns:minmax(0,1.35fr) minmax(325px,1fr);max-width:1150px}
.luoshu .ls-split .ls-gallery{grid-column:1;grid-row:1/-1}
.luoshu .ls-split .ls-reading,.luoshu .ls-split .ls-respond{grid-column:2}
}
@container(max-width:834px){
.luoshu .ls-split{grid-template-rows:minmax(0,1fr) auto}
.luoshu .ls-split .ls-gallery{height:clamp(140px,38vh,420px);margin-block:10px}
.luoshu .ls-split>.ls-gallery{grid-row:1}
}
@container(max-width:610px){
.luoshu .ls-compose .ls-files{grid-template-columns:repeat(2,minmax(0,1fr))}
.luoshu .ls-thread{padding:4px 12px 12px}
.luoshu .ls-photo .ls-grip{display:none}
}

`);
