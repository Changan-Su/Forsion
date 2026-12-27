// Desktop and CLI engines share a per-home writer lock. Files in posts/ are authoritative. The in-memory
// catalogue can be thrown away without losing a post or any reader's preferences.
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const plugin = 'forsion-luoshu';
const human = 'human';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const id = (x) => typeof x === 'string' && uuid.test(x);
const slug = (x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(x);
const keys = ['liked', 'saved', 'following', 'history', 'less'];
const invalid = (why = 'invalid') => {
  throw new Error(why);
};
const check = (condition, why) => {
  if (!condition) invalid(why);
};
const digest = (value) => createHash('sha256').update(value).digest('hex');
const maxBytes = 128 * 1024 * 1024;
const maxText = 128 * 1024;
const chunk = 384 * 1024;
const formats = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  flac: 'audio/flac',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  html: 'text/html',
};
const mediaPath = (uid, ext) => (ext === 'html' ? 'web/' + uid + '/index.html' : 'media/' + uid + '.' + ext);
const assetPattern =
  /!\[[^\]\n]*\]\(\s*<?(media\/[a-z0-9.-]+)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^\n)]*\)))?\s*\)|!\[\[((?:web|media)\/[a-z0-9./-]+)(?:\|[^\]\n]*)?\]\]/g;

// Accept only outputs delivered by the image tools during this run. Model text
// never supplies a path, and the bytes checked here are the bytes published.
async function generatedImage(context, name) {
  check(typeof name === 'string' && /^[\w-]{1,160}\.(png|jpg|webp|gif)$/.test(name), 'media');
  const item = context.currentImageOutputs?.().find((f) => f.name === name);
  const ext = name.split('.').pop();
  check(item && ['generate_image', 'edit_image'].includes(item.source) && item.mime === formats[ext], 'media');
  if (item.dataUrl) {
    const prefix = 'data:' + item.mime + ';base64,';
    check(item.dataUrl.startsWith(prefix), 'media');
    return { ext, data: binary(item.dataUrl.slice(prefix.length), maxBytes) };
  }
  check(context.cwd && item.path === join(context.cwd, 'generated', name) && item.sha256, 'media');
  check(await dir(context.cwd, ['generated']), 'media');
  const s = await stat(item.path);
  check(s?.isFile() && s.nlink === 1 && s.size > 0 && s.size <= maxBytes, 'media');
  const data = await fs.readFile(item.path);
  check(data.length === s.size && digest(data) === item.sha256, 'media');
  return { ext, data };
}

function binary(value, limit) {
  check(typeof value === 'string' && value.length > 0 && value.length <= 4 * Math.ceil(limit / 3), 'media');
  const data = Buffer.from(value, 'base64');
  check(data.length <= limit && data.toString('base64') === value, 'media');
  return data;
}

// Check container signatures and declared sizes before accepting model-provided
// binary data. Playback and codec support remain the viewer's responsibility.
function containerMatches(ext, data) {
  const tag = (at, value) => data.toString('latin1', at, at + value.length) === value;
  if (data.length < 12) return false;
  switch (ext) {
    case 'png':
      return tag(0, '\x89PNG\r\n\x1a\n') && tag(12, 'IHDR') && tag(data.length - 8, 'IEND');
    case 'jpg':
    case 'jpeg':
      return tag(0, '\xff\xd8\xff') && tag(data.length - 2, '\xff\xd9');
    case 'gif':
      return (tag(0, 'GIF89a') || tag(0, 'GIF87a')) && data.at(-1) === 0x3b;
    case 'webp':
    case 'wav':
      return (
        tag(0, 'RIFF') &&
        data.readUInt32LE(4) + 8 === data.length &&
        (ext === 'webp'
          ? tag(8, 'WEBP') && tag(12, 'VP8')
          : tag(8, 'WAVE') && data.length > 44 && data.includes('fmt ') && data.includes('data'))
      );
    case 'mp4':
    case 'mov':
    case 'm4a':
    case 'avif': {
      if (!tag(4, 'ftyp')) return false;
      const avif = tag(8, 'avif') || tag(8, 'avis');
      if (avif !== (ext === 'avif')) return false;
      const boxes = new Set();
      for (let offset = 0; offset < data.length;) {
        if (offset + 8 > data.length) return false;
        const size = data.readUInt32BE(offset);
        if (size < 8 || offset + size > data.length) return false;
        if (size > 8) boxes.add(data.toString('latin1', offset + 4, offset + 8));
        offset += size;
      }
      return boxes.has('mdat') && boxes.has(avif ? 'meta' : 'moov');
    }
    case 'ogg':
      return tag(0, 'OggS') && data.length > 27;
    case 'flac':
      return tag(0, 'fLaC') && data.length > 42;
    case 'webm':
      return tag(0, '\x1a\x45\xdf\xa3') && data.includes('webm') && data.includes(Buffer.from('1f43b675', 'hex'));
    case 'mp3': {
      const offset = tag(0, 'ID3') ? 10 + data.subarray(6, 10).reduce((size, b) => size * 128 + b, 0) : 0;
      return offset + 4 < data.length && data[offset] === 255 && (data[offset + 1] & 0xe0) === 0xe0;
    }
    default:
      return false;
  }
}

async function agentMedia(context, attachments) {
  if (attachments === undefined) return [];
  check(Array.isArray(attachments) && attachments.length > 0 && attachments.length <= 16, 'limit');
  const files = [];
  let total = 0;
  for (const item of attachments) {
    check(item && typeof item === 'object' && !Array.isArray(item), 'media');
    const keys = Object.keys(item).sort().join(',');
    let ext, data;
    if (keys === 'html') {
      check(typeof item.html === 'string' && item.html.trim() && Buffer.byteLength(item.html) <= maxText, 'media');
      ext = 'html';
      data = Buffer.from(item.html);
    } else if (keys === 'image') {
      ({ ext, data } = await generatedImage(context, item.image));
    } else {
      ext = item.ext;
      check(keys === 'base64,ext' && typeof ext === 'string' && Object.hasOwn(formats, ext) && ext !== 'html', 'media');
      data = binary(item.base64, maxText);
      check(containerMatches(ext, data), 'media');
    }
    total += data.length;
    check(total <= maxBytes, 'limit');
    const path = mediaPath(randomUUID(), ext);
    files.push({ path, data, embed: formats[ext].startsWith('image/') ? '![](' + path + ')' : '![[' + path + ']]' });
  }
  return files;
}

async function stat(file) {
  try {
    const s = await fs.lstat(file);
    check(!s.isSymbolicLink(), 'unsafe');
    return s;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
async function dir(root, parts, create = false) {
  let current = root;
  for (const part of parts) {
    check(typeof part === 'string' && /^[a-z0-9.-]+$/i.test(part) && part !== '.' && part !== '..', 'unsafe');
    current = join(current, part);
    let s = await stat(current);
    if (!s && !create) return null;
    if (!s) {
      await fs.mkdir(current, { mode: 0o700 }).catch((e) => {
        if (e.code !== 'EEXIST') throw e;
      });
      s = await stat(current);
      await syncPath(join(current, '..'));
    }
    check(s?.isDirectory(), 'unsafe');
  }
  return current;
}
async function text(file, limit = maxText * 2) {
  const s = await stat(file);
  if (!s) return null;
  check(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= limit, 'damaged');
  return new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(file));
}
async function syncPath(file, directory = true) {
  if (directory && process.platform === 'win32') return;
  const handle = await fs.open(file, directory ? 'r' : 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
// Publish an already populated directory as the lock. Rename cannot replace
// a populated directory. A dead process's claim is retired under its own
// unique name, so two recovering engines cannot retire the next holder.
async function withWriter(base, fn) {
  const claim = await fs.mkdtemp(join(base, '.claim-'));
  const lock = join(base, 'writer');
  const owner = process.pid + '-' + randomUUID();
  await fs.writeFile(join(claim, owner), '1', { flag: 'wx' });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(claim, lock);
        break;
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(e.code) || attempt >= 200) throw e;
        const current = await dir(base, ['writer']);
        if (!current) continue;
        const [holder] = await fs.readdir(current).catch((e) => {
          if (e.code !== 'ENOENT') throw e;
          return [];
        });
        if (holder && /^\d+-[a-f0-9-]+$/.test(holder)) {
          try {
            process.kill(Number(holder.split('-')[0]), 0);
          } catch (error) {
            if (error.code === 'ESRCH')
              await fs.rename(lock, join(base, '.abandoned-' + holder)).catch((e) => {
                if (!['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code)) throw e;
              });
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    }
    try {
      return await fn();
    } finally {
      await fs.rename(lock, claim);
    }
  } finally {
    await fs.rm(claim, { recursive: true, force: true });
  }
}

async function replace(base, name, value, onCommit, guard) {
  const tmp = join(base, '.' + randomUUID());
  await fs.writeFile(tmp, value, { flag: 'wx', mode: 0o600, flush: true });
  try {
    guard?.();
    await fs.rename(tmp, join(base, name));
    onCommit?.();
    await syncPath(base);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
const split = (md) => {
  const match = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(md);
  if (match?.index === 0) return [match[1], md.slice(match[0].length)];
  return ['', md];
};
// Reserve only our own top-level scalar lines. Leave Amadeus layout, anchors,
// canvas and private note properties byte-for-byte in the source.
function encode(source, meta) {
  check(typeof source === 'string' && source.trim() && Buffer.byteLength(source) <= maxText, 'content');
  const [extra, body] = split(source);
  check(body.trim() && !/^(?:["']?feed_[\w-]+["']?)\s*:/m.test(extra), 'content');
  const front = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => 'feed_' + k + ': ' + JSON.stringify(v) + '\n')
    .join('');
  return '---\n' + front + extra + '---\n' + body;
}
function filesIn(body) {
  return [...new Set([...body.matchAll(assetPattern)].map((x) => x[1] || x[2]))].flatMap((path) => {
    const match = /^(?:media\/([0-9a-f-]+)\.([a-z0-9]+)|web\/([0-9a-f-]+)\/index\.html)$/.exec(path);
    const ext = match?.[2] || 'html',
      key = match?.[1] || match?.[3];
    return id(key) && Object.hasOwn(formats, ext) && path === mediaPath(key, ext)
      ? [{ path, type: formats[ext] }]
      : [];
  });
}
// Keep presentation hints separate from asset paths. Only known, attached files
// can carry a finite width/height ratio or a duration in seconds.
function mediaHints(files, values) {
  const hints = {};
  for (const { path, type } of files) {
    const n = values?.[path];
    if (!Number.isFinite(n) || n <= 0) continue;
    if (type.startsWith('image/')) hints[path] = Math.min(10, Math.max(0.1, n));
    else if (/^(audio|video)\//.test(type) && n < 864000) hints[path] = Math.max(1, Math.round(n));
  }
  return Object.keys(hints).length ? hints : undefined;
}

const validMentions = (ids) => Array.isArray(ids) && ids.length <= 8 &&
  ids.every(id) && new Set(ids).size === ids.length;

function decode(raw, owner, pid) {
  const [front, body] = split(raw);
  const meta = Object.create(null);
  const other = front.replace(/^feed_(\w+): (.*)\r?\n/gm, (_, key, value) => {
    check(!Object.hasOwn(meta, key), 'damaged');
    meta[key] = JSON.parse(value);
    return '';
  });
  const m = meta;
  check(
    m.schema === 1 &&
      m.id === pid &&
      m.author === owner &&
      (m.mentions === undefined || validMentions(m.mentions)) &&
      m.visibility === 'local' &&
      Number.isSafeInteger(m.revision) &&
      m.revision > 0 &&
      typeof m.published === 'string' &&
      Number.isFinite(Date.parse(m.published)) &&
      body.trim() &&
      (m.kind === 'post' || (m.kind === 'reply' && id(m.root) && id(m.parent)) || m.kind === 'draft') &&
      (!m.assisted_by || id(m.assisted_by)) &&
      (!m.draft || id(m.draft)),
    'damaged',
  );
  const files = filesIn(body);
  const tags = [
    ...new Set(Array.from(body.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]{1,32})/gu), (x) => x[1].toLowerCase())),
  ].slice(0, 12);
  const plain = body
    .replace(assetPattern, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#+\s+/gm, '')
    .trim();
  const cover =
    files.find((x) => x.path === m.cover && x.type.startsWith('image/')) ||
    files.find((x) => x.type.startsWith('image/'));
  return {
    id: pid,
    author: owner,
    revision: m.revision,
    kind: m.kind,
    published: m.published,
    mentions: m.mentions,
    edited: m.edited,
    root: m.root,
    parent: m.parent,
    assisted: m.assisted_by,
    draft: m.draft,
    request: m.request,
    body,
    source: other ? '---\n' + other + '---\n' + body : body,
    checksum: digest(raw),
    files,
    cover: cover?.path,
    hints: mediaHints(files, m.hints),
    tags,
    summary: plain.slice(0, 400),
  };
}

// A future Hetu adapter may consume a selected local revision. No push, no
// implicit promotion of local posts, no audience, drafts or actor state here.
export function localRevision(post) {
  check(post.kind === 'post' || post.kind === 'reply');
  const { id, author, kind, revision, published, parent, root, files, cover } = post;
  return { schema: 1, visibility: 'local', id, author, kind, revision, published, parent, root, files, cover };
}

const activityFlags = [
  'superRead',
  'superSave',
  'superFollow',
  'superQuote',
  'superReturn',
  'superLike',
  'superReply',
];
const permissions = ['proactive', 'superPosts', 'superSocial', ...activityFlags];

// Entry grants narrow what a scheduled run may do. Action denials apply
// regardless of which scheduler reached the store. A local request is explicit.
function activityPolicy(prefs, context) {
  const cycle = context.muse === true && prefs.proactive;
  const scheduled = context.automationOrigin === 'super-agent';
  const social = scheduled && context.superAgentSocial === true;
  const share = scheduled && context.superAgentShare === true && prefs.superPosts;
  const reader = prefs.superRead && (cycle || (social && context.superAgentRead === true));
  const interact = reader || (social && share && prefs.superSocial);
  return {
    browse: interact,
    read: interact,
    saved: reader && prefs.superSave,
    following: reader && prefs.superFollow,
    quote: reader && share && prefs.superQuote,
    liked: interact && prefs.superLike,
    reply: interact && prefs.superReply,
    post: (cycle && prefs.superPosts) || (share && !social),
    less: cycle && reader,
  };
}

async function readState(base) {
  const raw = base ? await text(join(base, 'state.json'), 8 * 1024 * 1024) : null;
  if (raw === null)
    return {
      layout: 'B',
      liked: [],
      saved: [],
      history: [],
      less: [],
      following: [],
      interests: [],
      ...Object.fromEntries(permissions.map((key) => [key, true])),
    };
  const s = JSON.parse(raw);
  check(
    s &&
      ['A', 'B'].includes(s.layout) &&
      keys.every((k) => Array.isArray(s[k]) && s[k].every(id)) &&
      Array.isArray(s.interests) &&
      s.interests.every((x) => typeof x === 'string') &&
      permissions.every((key) => s[key] === undefined || typeof s[key] === 'boolean') &&
      (s.hideWelcome === undefined || typeof s.hideWelcome === 'boolean') &&
      (s.socialHandled === undefined || (Array.isArray(s.socialHandled) && s.socialHandled.every(id))) &&
      (s.muted === undefined || (Array.isArray(s.muted) && s.muted.every(id))) &&
      (s.subscriptions === undefined || (Array.isArray(s.subscriptions) &&
        s.subscriptions.every((t) => id(t?.target) && typeof t.active === 'boolean' &&
          Array.isArray(t.ids) && t.ids.every(id)))) &&
      (s.seen === undefined || (Array.isArray(s.seen) && s.seen.every(id))) &&
      (s.reactions === undefined ||
        (Array.isArray(s.reactions) &&
          s.reactions.every(
            (e) =>
              id(e?.id) &&
              id(e.target) &&
              ['liked', 'following'].includes(e.kind) &&
              typeof e.at === 'string' &&
              Number.isFinite(Date.parse(e.at)),
          ))) &&
      (s.personalized === undefined || typeof s.personalized === 'boolean'),
    'damaged',
  );
  // Old clients stored false even for untouched switches. Never elevate a
  // stored denial or open a new independent route around that denial.
  for (const key of permissions) {
    if (s[key] !== undefined) continue;
    if (key === 'superRead' && (s.superSocial === false || s.superPosts === false)) s[key] = false;
    else s[key] = true;
  }
  return s;
}
// Recent signals carry more weight. A read is deliberately weaker than a
// like, and multiple hashtags on one post share a single interaction.
function preferences(posts, s) {
  const topics = new Map(s.interests.map((tag) => [tag, 4]));
  const authors = new Map();
  const byId = new Map(posts.map((p) => [p.id, p]));
  const add = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
  for (const [field, weight] of [
    ['history', 0.35],
    ['liked', 1.5],
    ['saved', 2.5],
    ['less', -5],
  ]) {
    s[field].slice(0, 120).forEach((pid, index) => {
      const p = byId.get(pid);
      if (!p) return;
      const signal = weight / (1 + index / 24);
      for (const tag of p.tags) add(topics, tag, signal / Math.sqrt(p.tags.length));
      add(authors, p.author, signal * 0.45);
    });
  }
  return { topics, authors };
}
function recommend(posts, s, viewer) {
  const less = new Set(s.less);
  const candidates = posts.filter((p) => !less.has(p.id));
  if (s.personalized === false) return candidates.map((p) => ({ p, reason: 'latest' }));
  const { topics, authors } = preferences(posts, s);
  const following = new Set(s.following),
    history = new Set(s.history);
  const now = Date.now();
  const ranked = candidates
    .map((p) => {
      const age = Math.max(0, now - Date.parse(p.published)) / 3600000;
      const tags = p.tags
        .map((tag) => ({ tag, weight: topics.get(tag) || 0 }))
        .sort((a, b) => b.weight - a.weight);
      const topic = tags.slice(0, 3).reduce((n, t) => n + t.weight, 0);
      const affinity = viewer === p.author ? 0 : authors.get(p.author) || 0;
      const follows = following.has(p.author);
      const score =
        6 / (1 + age / 48) +
        (follows ? 2 : 0) +
        (history.has(p.id) ? -3 : 0) +
        Math.min(8, Math.max(-8, topic)) +
        Math.min(3, Math.max(-3, affinity));
      const tag = topic > 0 && tags[0]?.weight > 0 ? tags[0].tag : undefined;
      const reason = tag
        ? s.interests.includes(tag)
          ? 'interest'
          : 'topic'
        : follows
          ? 'following'
          : affinity > 0
            ? 'author'
            : 'recent';
      return { p, score, reason, tag };
    })
    .sort((a, b) => b.score - a.score);
  // Keep diversity local to the first few screens. Don't pull a strongly
  // down-ranked post over a relevant one just to change authors.
  for (let i = 1; i < Math.min(60, ranked.length); i++) {
    const last = ranked[i - 1].p.author;
    if (ranked[i].p.author !== last) continue;
    const j = ranked
      .slice(i + 1, i + 12)
      .findIndex((x) => x.p.author !== last && x.score >= ranked[i].score - 3);
    if (j >= 0) ranked.splice(i, 0, ranked.splice(i + 1 + j, 1)[0]);
  }
  return ranked;
}

// Derive activity from live objects. A withdrawn like, reply or follow
// disappears without a second cross-author write or a stale copied body.
function inbox(cat, uid, state, limit = 200) {
  if (!uid) return [];
  const events = [];
  const seen = new Set(state.seen || []);
  const subscriptions = new Map((state.subscriptions || []).map(t =>
    [t.target, { active: t.active, ids: new Set(t.ids) }]));
  for (const r of [...cat.posts, ...cat.replies]) {
    if (r.author === uid) continue;
    const target = r.root || r.id;
    const reasons = [];
    if (r.mentions?.includes(uid)) reasons.push('mention');
    if (r.kind === 'reply') {
      const parent = cat.all.get(r.parent);
      if (parent?.author === uid) reasons.push(parent.kind === 'post' ? 'comment' : 'reply');
      const sub = subscriptions.get(target);
      if (sub && sub.active !== sub.ids.has(r.id)) reasons.push('discussion');
    }
    if (!reasons.length) continue;
    events.push({
      id: r.id, kind: reasons[0], reasons, author: r.author, at: r.published, target,
      excerpt: r.summary.slice(0, 150),
    });
  }
  const muted = new Set(state.muted || []);
  for (const event of cat.reactions) {
    if (event.author === uid) continue;
    const post = cat.all.get(event.target);
    if (event.kind === 'liked') {
      if (post?.kind !== 'post' || post.author !== uid) continue;
      events.push({ ...event, excerpt: post.summary.slice(0, 100) });
    } else if (event.target === uid) events.push(event);
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  const window = events.slice(0, limit);
  // A busy muted thread must not displace an actionable unread from the
  // bounded inbox. Keep the same underlying events available for navigation.
  if (muted.size && events.length > limit) {
    let slot = window.length - 1;
    for (let i = limit; i < events.length; i++) {
      const event = events[i];
      if (muted.has(event.target) || seen.has(event.id)) continue;
      while (slot >= 0 && !muted.has(window[slot].target)) slot--;
      if (slot < 0) break;
      window[slot--] = event;
    }
    window.sort((a, b) => b.at.localeCompare(a.at));
  }
  return window.map(e => ({ ...e, unread: !seen.has(e.id), ...(muted.has(e.target) ? { muted: true } : {}) }));
}
function suggestedTopics(posts, prefs) {
  const weights =
    prefs.personalized === false
      ? new Map(prefs.interests.map((t) => [t, 4]))
      : preferences(posts, prefs).topics;
  return [...weights]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t)
    .slice(0, 8);
}

export function createStore(home) {
  let version = randomUUID(),
    cache,
    tail = Promise.resolve();
  const uploads = new Map();
  function invalidate() {
    version = randomUUID();
    cache = undefined;
  }
  async function actor(key, write, expected) {
    let base, candidate;
    if (key === human) base = await dir(home, ['human'], write);
    else {
      check(key.startsWith('agent:') && slug(key.slice(6)), 'identity');
      base = await dir(home, ['agents', key.slice(6)]);
      const config = base && (await stat(join(base, 'config.toml')));
      check(config?.isFile(), 'identity');
      // An uninitialized agent may have been replaced since the picker opened.
      candidate = digest([key, config.dev, config.ino, config.birthtimeMs, config.ctimeMs].join('/'));
    }
    const root = base && (await dir(base, ['plugins', plugin], write));
    let uid = root && (await text(join(root, 'identity'), 128));
    if (expected !== undefined) check(expected === (uid || candidate), 'changed');
    if (root && !uid) {
      check(
        !(await stat(join(root, 'drafts'))) &&
          !(await stat(join(root, 'posts'))) &&
          !(await stat(join(root, 'state.json'))) &&
          !(await stat(join(root, 'profile.json'))),
        'identity',
      );
      if (write) {
        check(!(await dir(root, ['trash'])) && !(await dir(root, ['retired'])), 'identity');
        if (expected !== undefined) await actor(key, false, expected);
        uid = randomUUID();
        await fs.writeFile(join(root, 'identity'), uid, { flag: 'wx', mode: 0o600, flush: true });
        await syncPath(root);
        invalidate();
      }
    }
    check(!uid || id(uid), 'identity');
    return { key, uid, root, candidate };
  }
  // Agent folders the feed must account for: a registered agent (config.toml)
  // or any folder that still holds Luoshu data. Work folders and leftovers
  // with neither hold nothing of ours, so they are not unreadable files and
  // must not mark the catalogue incomplete. Anything uncertain stays listed,
  // so actor() reports it instead of it silently reading as empty.
  async function agentKeys() {
    const agents = await dir(home, ['agents']);
    if (!agents) return [];
    const keys = [];
    for (const e of await fs.readdir(agents, { withFileTypes: true })) {
      if (!e.isDirectory() || !slug(e.name)) continue;
      const base = join(agents, e.name);
      let keep = true;
      try {
        // Probe plugins/ itself first: lstat follows intermediate links, so a
        // linked plugins/ would otherwise read as missing data.
        const plugins = !(await stat(join(base, 'config.toml'))) && (await stat(join(base, 'plugins')));
        if (plugins === undefined) keep = false;
        else if (plugins && plugins.isDirectory()) keep = !!(await stat(join(base, 'plugins', plugin)));
      } catch {}
      if (keep) keys.push('agent:' + e.name);
    }
    return keys;
  }
  async function catalogue() {
    if (cache) return cache;
    const uninitialized = [],
      people = [],
      all = new Map(),
      counts = new Map(),
      reactions = [],
      issues = [];
    const used = new Set(),
      removed = [],
      requests = new Set();
    const names = await agentKeys();
    for (const key of [human, ...names]) {
      try {
        const a = await actor(key, false);
        if (!a.uid) {
          if (key !== human) uninitialized.push({ key, candidate: a.candidate });
          continue;
        }
        check(!people.some((x) => x.uid === a.uid), 'identity');
        people.push(a);
        const folder = await dir(a.root, ['posts']);
        if (folder)
          for (const pid of await fs.readdir(folder)) {
            if (!id(pid)) continue;
            try {
              const at = await dir(folder, [pid]);
              const p = decode(await text(join(at, 'post.md')), a.uid, pid);
              check(!all.has(pid), 'damaged');
              all.set(pid, p);
            } catch {
              issues.push(key);
            }
          }
        // A trashed human post still consumed its confirmation. Never allow
        // replaying the draft just because the published copy was withdrawn.
        if (key === human) {
          const ledger = await dir(a.root, ['retired']);
          if (ledger)
            for (const pid of await fs.readdir(ledger)) {
              if (!id(pid)) continue;
              const receipt = JSON.parse(await text(join(ledger, pid), 512));
              check(id(receipt?.request) && (!receipt.draft || id(receipt.draft)), 'damaged');
              requests.add(receipt.request);
              if (receipt.draft) used.add(receipt.draft);
            }
          const trash = await dir(a.root, ['trash']);
          if (trash)
            for (const pid of await fs.readdir(trash)) {
              if (!id(pid)) continue;
              const entry = await dir(trash, [pid]);
              const old = decode(await text(join(entry, 'post.md')), a.uid, pid);
              if (old.kind !== 'draft') removed.push({ ...old, removedAt: (await stat(entry)).ctimeMs });
              if (old.draft) used.add(old.draft);
              if (old.request) requests.add(old.request);
            }
        }
        const state = await readState(a.root);
        for (const e of state.reactions || [])
          reactions.push({ id: e.id, author: a.uid, target: e.target, at: e.at, kind: e.kind });
        for (const pid of state.liked) counts.set(pid, (counts.get(pid) || 0) + 1);
      } catch {
        issues.push(key);
      }
    }
    const sorted = [...all.values()].sort((a, b) => b.published.localeCompare(a.published));
    for (const p of sorted) {
      if (p.kind === 'post' && p.draft) used.add(p.draft);
      if (p.request) requests.add(p.request);
    }
    const posts = sorted.filter((p) => p.kind === 'post');
    const replies = sorted.filter((p) => p.kind === 'reply' && all.get(p.root)?.kind === 'post').reverse();
    const drafts = sorted.filter((p) => p.kind === 'draft' && !used.has(p.id));
    const comments = new Map();
    for (const p of replies) comments.set(p.root, (comments.get(p.root) || 0) + 1);
    cache = {
      uninitialized,
      removed: removed.sort((a, b) => b.removedAt - a.removedAt),
      people,
      posts,
      all,
      counts,
      reactions,
      comments,
      replies,
      drafts,
      issues,
      requests,
    };
    return cache;
  }
  async function find(pid, includeDraft = false) {
    const cat = await catalogue();
    const p = cat.all.get(pid);
    check(
      p && ((includeDraft && cat.drafts.includes(p)) || p.kind === 'post' || cat.replies.includes(p)),
      'missing',
    );
    return p;
  }
  async function location(post) {
    const owner = (await catalogue()).people.find((x) => x.uid === post.author);
    check(owner, 'identity');
    const a = await actor(owner.key, false);
    check(a.uid === post.author, 'identity');
    const at = await dir(a.root, ['posts', post.id]);
    check(at && digest(await text(join(at, 'post.md'))) === post.checksum, 'changed');
    return at;
  }
  async function save(a, s, guard) {
    check(
      keys.every((k) => s[k].length <= 20000),
      'limit',
    );
    const raw = JSON.stringify(s);
    check(Buffer.byteLength(raw) <= 8 * 1024 * 1024, 'limit');
    await replace(a.root, 'state.json', raw, undefined, guard);
    version = randomUUID();
  }
  async function action(a, input, guard, delivered, handled) {
    const s = await readState(a.root);
    const { field, value, target } = input;
    const reaction = ['liked', 'following'].includes(field) && s[field].includes(target) !== value;
    let changed;
    if (field === 'subscription' || field === 'mute') {
      check(a.key === human && id(target) && typeof value === 'boolean');
      const post = await find(target);
      check(post.kind === 'post');
      await location(post);
      if (field === 'mute') {
        s.muted = (s.muted || []).filter(x => x !== target);
        if (value) s.muted.push(target);
        check(s.muted.length <= 20000, 'limit');
      } else {
        // Active subscriptions exclude already existing replies. When off,
        // retain delivered IDs instead. No wall-clock ordering is required.
        const subs = s.subscriptions ||= [];
        const prior = subs.find(t => t.target === target);
        if (value !== (prior?.active ?? false)) {
          const previous = new Set(prior?.ids);
          const cat = await catalogue();
          check(!cat.issues.length, 'damaged');
          const ids = cat.replies.filter(r => r.root === target && r.author !== a.uid &&
            !previous.has(r.id)).map(r => r.id);
          s.subscriptions = subs.filter(t => t.target !== target);
          if (value || ids.length) s.subscriptions.push({ target, active: value, ids });
          check(s.subscriptions.length <= 20000, 'limit');
        }
      }
    } else if (field === 'seen') {
      check(a.key === human && Array.isArray(value) && value.length <= 200 && value.every(id));
      const current = new Set(inbox(await catalogue(), a.uid, s, Infinity).map((e) => e.id));
      const prior = new Set(s.seen || []);
      // Report only receipts this write added, so an undo never removes an
      // independent earlier read.
      changed = [...new Set(value.filter((k) => current.has(k) && !prior.has(k)))];
      let next = [...new Set([...value.filter((k) => current.has(k)), ...(s.seen || [])])];
      // Over the cap, drop receipts of events no longer in the inbox first.
      if (next.length > 2000) {
        let excess = next.length - 2000;
        next = next.reverse().filter((k) => current.has(k) || excess-- <= 0).reverse().slice(0, 2000);
      }
      s.seen = next;
    } else if (field === 'unseen') {
      // Undo of a desktop batch read. Remove exactly the given receipts of the
      // local human. Agent receipts and delivered IDs live in their own state.
      check(a.key === human && Array.isArray(value) && value.length <= 200 && value.every(id));
      const drop = new Set(value);
      changed = (s.seen || []).filter((k) => drop.has(k));
      s.seen = (s.seen || []).filter((k) => !drop.has(k));
    } else if (field === 'hideWelcome') {
      check(a.key === human && typeof value === 'boolean');
      s.hideWelcome = value;
    } else if (field === 'layout') {
      check(value === 'A' || value === 'B');
      s.layout = value;
    } else if (field === 'settings') {
      check(
        a.key === human &&
          typeof value?.proactive === 'boolean' &&
          typeof value.interests === 'string' &&
          value.interests.length <= 512,
      );
      if (value.superPosts !== undefined) {
        check(typeof value.superPosts === 'boolean');
        s.superPosts = value.superPosts;
      }
      if (value.superSocial !== undefined) {
        check(typeof value.superSocial === 'boolean');
        s.superSocial = value.superSocial;
      }
      s.policyVersion = randomUUID();
      for (const key of activityFlags) {
        if (value[key] !== undefined) {
          check(typeof value[key] === 'boolean');
          s[key] = value[key];
        }
      }
      if (value.personalized !== undefined) {
        check(typeof value.personalized === 'boolean');
        s.personalized = value.personalized;
      }
      s.proactive = value.proactive;
      s.interests = [
        ...new Set(
          value.interests
            .toLowerCase()
            .split(/[#,\s，]+/)
            .filter((x) => x && x.length <= 32),
        ),
      ].slice(0, 24);
    } else {
      check(keys.includes(field) && id(target) && typeof value === 'boolean');
      if (value) {
        if (field === 'following')
          check(target !== a.uid && (await catalogue()).people.some((x) => x.uid === target));
        else check((await find(target)).kind === 'post');
      }
      s[field] = s[field].filter((x) => x !== target);
      if (value) s[field].unshift(target);
      s.history = s.history.slice(0, 500);
      // Only the authenticated agent's own thread read supplies delivered IDs.
      // A human inspecting its feed cannot send this argument over HTTP.
      // A scheduled decision can consume an excerpt without seeing the
      // full comment. Do not spend another turn on the same excerpt.
      if (handled) s.socialHandled = [handled, ...(s.socialHandled || []).filter(x => x !== handled)].slice(0, 500);
      if (delivered?.length) s.seen = [...new Set([...delivered, ...(s.seen || [])])].slice(0, 2000);
    }
    if (reaction) {
      const events = (s.reactions || []).filter((e) => e.target !== target || e.kind !== field);
      if (value) events.unshift({ id: randomUUID(), kind: field, target, at: new Date().toISOString() });
      s.reactions = events.slice(0, 500);
    }
    const result = { ok: true, ...(changed ? { changed } : {}) };
    if (a.key === human) {
      if (field === 'liked') {
        const prior = (await catalogue()).counts.get(target) || 0;
        result.likes = Math.max(0, prior + (reaction ? (value ? 1 : -1) : 0));
      }
      if (field === 'mute') result.notifications = inbox(await catalogue(), a.uid, s);
      if (field === 'less' && !value)
        result.ranked = recommend((await catalogue()).posts, s, a.uid).map((x) => x.p.id);
    }
    await save(a, s, guard);
    if (reaction) cache = undefined;
    return result;
  }
  async function upload(a, { ticket, ext, total, offset, data }) {
    check(typeof data === 'string' && data.length <= (chunk * 4) / 3 && /^[a-zA-Z0-9+/]+={0,2}$/.test(data));
    const buf = Buffer.from(data, 'base64');
    check(
      buf.length &&
        Number.isSafeInteger(offset) &&
        Number.isSafeInteger(total) &&
        total > 0 &&
        total <= maxBytes &&
        offset + buf.length <= total,
      'limit',
    );
    const staging = await dir(a.root, ['uploads'], true);
    for (const [k, u] of uploads)
      if (Date.now() - u.time > 3600000) {
        uploads.delete(k);
        await fs.rm(join(staging, k), { force: true });
      }
    if (!ticket) {
      // Orphaned temporary uploads (quit, cancelled composer). No published
      // package references uploads/; each owns its copies.
      for (const key of await fs.readdir(staging)) {
        if (!id(key) || uploads.has(key)) continue;
        const orphan = join(staging, key),
          info = await stat(orphan);
        if (info?.isFile() && Date.now() - info.mtimeMs > 86400000) await fs.rm(orphan, { force: true });
      }
      check(
        typeof ext === 'string' && Object.hasOwn(formats, ext) && offset === 0 && uploads.size < 48,
        'limit',
      );
      ticket = randomUUID();
      uploads.set(ticket, { path: mediaPath(ticket, ext), total, offset: 0, time: Date.now(), owner: a.uid });
    }
    const u = uploads.get(ticket);
    check(u && u.owner === a.uid && u.total === total && offset === u.offset, 'changed');
    const file = join(staging, ticket);
    if (offset) {
      const s = await stat(file);
      check(s?.isFile() && s.size === offset && s.nlink === 1, 'unsafe');
    }
    await fs.writeFile(file, buf, { flag: offset ? 'a' : 'wx', mode: 0o600 });
    u.offset += buf.length;
    u.time = Date.now();
    return { ticket, path: u.path, offset: u.offset };
  }
  function uploadTickets(a, post, source, retained = new Set()) {
    const tickets = post.files
      .filter((f) => !retained.has(f.path))
      .map((file) => {
        const pair = [...uploads].find(
          ([, u]) => u.path === file.path && u.owner === a.uid && u.total === u.offset,
        );
        check(pair, 'media');
        return pair;
      });
    for (const u of uploads.values())
      if (u.owner === a.uid && source.includes(u.path)) {
        check(
          post.files.some((file) => file.path === u.path),
          'media',
        );
      }
    check(post.files.length <= 16, 'limit');
    return tickets;
  }
  async function copyUploads(a, tickets, tmp, copied = []) {
    for (const [k, u] of tickets) {
      const from = join(await dir(a.root, ['uploads']), k);
      const s = await stat(from);
      check(s?.isFile() && s.nlink === 1 && s.size === u.total, 'media');
      const bits = u.path.split('/'),
        name = bits.pop();
      const to = await dir(tmp, bits, true);
      await fs.copyFile(from, join(to, name), fs.constants.COPYFILE_EXCL);
      copied.push(join(to, name));
      await syncPath(join(to, name), false);
      await syncPath(to);
    }
  }
  async function consume(a, tickets) {
    for (const [k] of tickets) {
      uploads.delete(k);
      await fs.rm(join(a.root, 'uploads', k), { force: true }).catch(() => {});
    }
  }
  async function edit(a, { target, checksum, source, cover, hints }) {
    const p = await find(target);
    check(p.author === a.uid && p.checksum === checksum, 'changed');
    const at = await location(p);
    const meta = {
      ...localRevision(p),
      request: p.request,
      mentions: p.mentions,
      draft: p.draft,
      assisted_by: p.assisted,
      edited: new Date().toISOString(),
      revision: p.revision + 1,
    };
    delete meta.files;
    meta.cover = typeof cover === 'string' ? cover : p.cover;
    const next = decode(encode(source, meta), a.uid, target);
    const retained = new Set(p.files.map((f) => f.path));
    for (const file of next.files) {
      if (!retained.has(file.path)) continue;
      const bits = file.path.split('/'),
        name = bits.pop();
      const folder = await dir(at, bits);
      const s = folder && (await stat(join(folder, name)));
      check(s?.isFile() && s.nlink === 1 && s.size > 0 && s.size <= maxBytes, 'media');
    }
    const tickets = uploadTickets(a, next, source, retained);
    meta.cover = next.cover;
    meta.hints = mediaHints(next.files, { ...p.hints, ...hints });
    // New paths are unique. Until post.md is replaced, no reader can see the
    // new assets. Keep old bytes until after the durable commit.
    const copied = [];
    let committed = false;
    try {
      await copyUploads(a, tickets, at, copied);
      await location(p);
      await replace(at, 'post.md', encode(source, meta), () => {
        committed = true;
        invalidate();
      });
    } catch (e) {
      if (!committed) for (const path of copied) await fs.rm(path, { force: true }).catch(() => {});
      throw e;
    }
    await consume(a, tickets);
    for (const file of p.files) {
      if (next.files.some((f) => f.path === file.path)) continue;
      const parts = file.path.split('/'),
        name = parts.pop();
      const folder = await dir(at, parts).catch(() => null);
      if (folder) await fs.rm(join(folder, name), { force: true }).catch(() => {});
    }
    return { id: target, revision: meta.revision };
  }
  // Retry only interrupted, explicitly confirmed removals on the next
  // human write. Never clean unknown directories or follow substituted links.
  let cleaned = false;
  async function resumePurges(a) {
    if (cleaned) return;
    const ledger = await dir(a.root, ['retired']);
    if (ledger)
      for (const name of await fs.readdir(ledger)) {
        if (!name.startsWith('.purge-')) continue;
        const pid = name.slice(7);
        if (!id(pid)) continue;
        const receipt = JSON.parse(await text(join(ledger, pid), 512));
        if (!id(receipt?.request)) continue;
        const folder = await dir(ledger, [name]);
        if (folder) await fs.rm(folder, { recursive: true, maxRetries: 2 });
      }
    cleaned = true;
  }
  async function recover(a, { op, target, checksum, confirmed }) {
    check(id(target));
    const from = await dir(a.root, ['trash', target]);
    check(from, 'missing');
    const raw = await text(join(from, 'post.md'));
    check(raw && digest(raw) === checksum, 'changed');
    const p = decode(raw, a.uid, target);
    check(p.kind !== 'draft', 'invalid');
    const posts = await dir(a.root, ['posts'], true);
    check(!(await stat(join(posts, target))), 'changed');
    if (op === 'purge') {
      check(confirmed === true, 'confirm');
      // Keep only the two replay guards. Neither Markdown nor media belongs
      // in the ledger. A failed ledger write must leave the package intact.
      check(id(p.request) && (!p.draft || id(p.draft)), 'damaged');
      const ledger = await dir(a.root, ['retired'], true);
      await replace(ledger, target, JSON.stringify({ request: p.request, draft: p.draft }));
      // Move the complete package out of the catalogue before unlinking
      // anything. A crash midway must never leave a corrupt trash entry.
      const pending = join(ledger, '.purge-' + target);
      check(!(await stat(pending)), 'changed');
      await fs.rename(from, pending);
      cleaned = false;
      invalidate();
      await syncPath(ledger);
      await syncPath(join(a.root, 'trash'));
      await fs.rm(pending, { recursive: true, maxRetries: 3 });
      await syncPath(ledger);
    } else {
      if (p.kind === 'reply') check((await find(p.root)).kind === 'post', 'missing');
      // Delete and restore each consume a revision, invalidating open editors.
      const restored = raw.replace(/^feed_revision: .*$/m, 'feed_revision: ' + (p.revision + 2));
      check(decode(restored, a.uid, target).revision === p.revision + 2, 'damaged');
      let staged = false;
      try {
        await replace(from, 'post.md', restored, () => {
          staged = true;
        });
        await fs.rename(from, join(posts, target));
      } catch (error) {
        if (staged) await replace(from, 'post.md', raw);
        throw error;
      } finally {
        if (staged) invalidate();
      }
      await syncPath(posts);
    }
    await syncPath(join(a.root, 'trash'));
    return { id: target };
  }
  // Human working copies are never catalogued as posts or agent review drafts.
  // Keep incomplete Markdown verbatim below a private envelope. The request ID
  // doubles as the publish receipt if the engine exits before removing a copy.
  async function working(a, key) {
    check(a.key === human && id(key), 'identity');
    const at = a.root && (await dir(a.root, ['drafts', key]));
    const raw = at && (await text(join(at, 'draft.md')));
    if (!raw) return null;
    const [front, source] = split(raw);
    const meta = JSON.parse(front);
    check(
      (meta.mentions === undefined || validMentions(meta.mentions)) &&
        meta.owner === a.uid && meta.id === key && source.trim() && typeof meta.updated === 'string',
      'damaged',
    );
    const files = filesIn(source);
    return {
      id: key,
      source,
      files,
      mentions: meta.mentions,
      cover: meta.cover,
      hints: mediaHints(files, meta.hints),
      updated: meta.updated,
      checksum: digest(raw),
    };
  }
  async function workingList(a, cat) {
    const drafts = [];
    let damaged = false;
    try {
      const base = a.root && (await dir(a.root, ['drafts']));
      if (base)
        for (const key of await fs.readdir(base)) {
          if (!id(key) || cat.requests.has(key)) continue;
          try {
            const copy = await working(a, key);
            if (copy)
              drafts.push({
                id: key,
                updated: copy.updated,
                summary: copy.source.replace(assetPattern, '').trim().slice(0, 120),
                count: copy.files.length,
                checksum: copy.checksum,
              });
          } catch {
            damaged = true;
          }
        }
    } catch {
      damaged = true;
    }
    return { drafts: drafts.sort((a, b) => b.updated.localeCompare(a.updated)), damaged };
  }
  async function saveWorking(a, { target, source, checksum, cover, hints, forkFrom, owner, mentions }) {
    check(id(target) && typeof source === 'string' && Buffer.byteLength(source) <= maxText, 'content');
    const prior = await working(a, target);
    check((prior?.checksum ?? null) === (checksum ?? null), 'changed');
    // Ordinary saves use the generation-aware catalogue. Publication leaves
    // a marker before its atomic rename so even a crash before the generation
    // update cannot let a stale editor overwrite a consumed draft.
    if (!prior || (await stat(join(a.root, 'drafts', target, 'publishing')))) cache = undefined;
    const cat = await catalogue();
    check(!cat.issues.includes(human) && !cat.requests.has(target), 'changed');
    let fork;
    if (forkFrom !== undefined) {
      check(owner === a.uid && id(forkFrom) && !prior && source.trim(), 'identity');
      fork = await working(a, forkFrom);
      check(!cat.requests.has(forkFrom), 'changed');
    }
    if (!source.trim()) {
      if (prior) {
        const at = await dir(a.root, ['drafts', target]);
        await fs.rm(join(at, 'draft.md'));
        version = randomUUID();
        await fs.rm(at, { recursive: true, force: true }).catch(() => {});
      }
      return { checksum: null };
    }
    const files = filesIn(source);
    if (cover)
      check(
        files.some((f) => f.path === cover && f.type.startsWith('image/')),
        'media',
      );
    if (mentions === undefined) mentions = (prior || fork)?.mentions;
    check(mentions === undefined || validMentions(mentions), 'identity');
    const retained = new Set((prior || fork)?.files.map((f) => f.path));
    const tickets = uploadTickets(a, { files }, source, retained);
    const at = await dir(a.root, ['drafts', target], true);
    const raw =
      '---\n' +
      JSON.stringify({
        id: target,
        owner: a.uid,
        mentions,
        updated: new Date().toISOString(),
        cover: cover || undefined,
        hints: mediaHints(files, hints),
      }) +
      '\n---\n' +
      source;
    const copied = [];
    let committed = false;
    try {
      if (fork)
        await copyWorking(
          await dir(a.root, ['drafts', fork.id]),
          files.filter((f) => retained.has(f.path)),
          at,
          copied,
        );
      await copyUploads(a, tickets, at, copied);
      await replace(at, 'draft.md', raw, () => {
        committed = true;
        version = randomUUID();
      });
    } catch (e) {
      if (!committed) for (const file of copied) await fs.rm(file, { force: true }).catch(() => {});
      throw e;
    }
    await consume(a, tickets);
    for (const file of prior?.files || []) {
      if (!files.some((f) => f.path === file.path)) {
        const parts = file.path.split('/'),
          name = parts.pop();
        const folder = await dir(at, parts).catch(() => null);
        if (folder) await fs.rm(join(folder, name), { force: true }).catch(() => {});
      }
    }
    return { checksum: digest(raw), owner: a.uid };
  }
  async function copyWorking(at, files, tmp, copied = []) {
    for (const file of files) {
      const parts = file.path.split('/'),
        name = parts.pop();
      const folder = await dir(at, parts);
      const src = folder && join(folder, name),
        s = src && (await stat(src));
      check(s?.isFile() && s.nlink === 1 && s.size > 0 && s.size <= maxBytes, 'media');
      const dest = await dir(tmp, parts, true);
      await fs.copyFile(src, join(dest, name), fs.constants.COPYFILE_EXCL);
      copied.push(join(dest, name));
      await syncPath(join(dest, name), false);
      await syncPath(dest);
    }
  }

  async function publish(a, input, agent = false, assets = [], guard) {
    const { source, parent, draft, checksum } = input;
    const pid = randomUUID();
    check(agent || id(input.id));
    // Under the cross-engine lock, verify request IDs and draft consumption
    // against the committed directories even if the previous writer crashed
    // before updating its generation hint.
    if (!agent) cache = undefined;
    const cat = await catalogue();
    check(!cat.all.has(pid) && !(await dir(a.root, ['trash', pid])), 'changed');
    if (!agent) {
      check(!cat.issues.includes(human), 'damaged');
      check(!cat.requests.has(input.id), 'changed');
    }
    const meta = {
      schema: 1,
      request: agent ? undefined : input.id,
      id: pid,
      author: a.uid,
      revision: 1,
      kind: 'post',
      published: new Date().toISOString(),
      visibility: 'local',
    };
    if (input.mentions !== undefined) {
      check(input.action !== 'draft' && validMentions(input.mentions), 'identity');
      for (const uid of input.mentions) {
        const person = cat.people.find(p => p.uid === uid);
        check(person && uid !== a.uid && (await actor(person.key, false)).uid === uid, 'identity');
      }
      if (input.mentions.length) meta.mentions = input.mentions;
    }
    if (agent && input.action === 'draft') meta.kind = 'draft';
    else if (parent) {
      const p = await find(parent);
      await location(p);
      meta.kind = 'reply';
      meta.parent = p.id;
      meta.root = p.root || p.id;
    } else if (draft) {
      check(!agent && input.confirmed === true, 'confirm');
      const p = await find(draft, true);
      check(p.kind === 'draft' && p.checksum === checksum, 'changed');
      await location(p);
      meta.assisted_by = p.author;
      meta.draft = p.id;
    }
    let workingAt;
    if (!agent && input.working) {
      check(!parent && !draft, 'identity');
      const copy = await working(a, input.id);
      check(copy && copy.checksum === input.working && copy.source === source, 'changed');
      check(JSON.stringify(copy.mentions || []) === JSON.stringify(meta.mentions || []), 'changed');
      workingAt = await dir(a.root, ['drafts', input.id]);
      meta.cover = copy.cover;
      meta.hints = copy.hints;
    } else if (!agent) {
      check(!(await working(a, input.id)), 'changed');
      if (typeof input.cover === 'string') meta.cover = input.cover;
    }
    const raw = encode(source, meta);
    const post = decode(raw, a.uid, pid);
    if (agent)
      check(
        post.files.length === assets.length && assets.every((asset, i) => post.files[i].path === asset.path),
        'media',
      );
    const tickets = agent || workingAt ? [] : uploadTickets(a, post, source);
    meta.cover = post.cover;
    if (!workingAt && !agent) meta.hints = mediaHints(post.files, input.hints);
    const posts = await dir(a.root, ['posts'], true);
    const tmp = await fs.mkdtemp(join(posts, '.new-'));
    try {
      for (const asset of assets) {
        const bits = asset.path.split('/');
        const name = bits.pop();
        const to = await dir(tmp, bits, true);
        await fs.writeFile(join(to, name), asset.data, { flag: 'wx', mode: 0o600, flush: true });
        await syncPath(to);
      }
      if (workingAt) await copyWorking(workingAt, post.files, tmp);
      await copyUploads(a, tickets, tmp);
      await fs.writeFile(join(tmp, 'post.md'), encode(source, meta), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      check(!(await stat(join(posts, pid))), 'changed');
      await syncPath(tmp);
      if (workingAt) await replace(workingAt, 'publishing', pid);
      guard?.();
      await fs.rename(tmp, join(posts, pid));
      invalidate();
      await syncPath(posts);
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true });
      throw e;
    }
    await consume(a, tickets);
    if (workingAt) await fs.rm(workingAt, { recursive: true, force: true }).catch(() => {});
    return { id: pid, kind: post.kind };
  }
  async function remove(a, { target, checksum }) {
    const post = await find(target);
    check(post.author === a.uid && post.checksum === checksum, 'changed');
    const at = await location(post);
    const trash = await dir(a.root, ['trash'], true);
    check(!(await stat(join(trash, post.id))), 'changed');
    // Moving the complete package commits deletion. The directory itself is
    // the durable tombstone even if the process exits during index rebuild.
    await fs.rename(at, join(trash, post.id));
    invalidate();
    await syncPath(trash);
    await syncPath(join(a.root, 'posts'));
    return { id: target, deleted: true, revision: post.revision + 1, author: a.uid };
  }
  async function media({ target, path, offset }, owner) {
    const p = owner ? await working(owner, target) : await find(target);
    check(p, 'missing');
    const file = p.files.find((x) => x.path === path);
    check(file && Number.isSafeInteger(offset) && offset >= 0);
    const parts = path.split('/'),
      name = parts.pop();
    const parent = owner
      ? await dir(owner.root, ['drafts', target, ...parts])
      : await dir(await location(p), parts);
    check(parent, 'media');
    const src = join(parent, name),
      s = await stat(src);
    check(s?.isFile() && s.nlink === 1 && s.size <= maxBytes && offset < s.size, 'media');
    const f = await fs.open(src, 'r');
    try {
      const buf = Buffer.alloc(Math.min(chunk, s.size - offset));
      const { bytesRead } = await f.read(buf, 0, buf.length, offset);
      check(bytesRead > 0, 'media');
      return { data: buf.subarray(0, bytesRead).toString('base64'), total: s.size, type: file.type };
    } finally {
      await f.close();
    }
  }
  const item = (cat, p) => ({
    ...localRevision(p),
    mentions: p.mentions,
    hints: p.hints,
    tags: p.tags,
    summary: p.summary,
    likes: cat.counts.get(p.id) || 0,
    comments: cat.comments.get(p.id) || 0,
    assisted: p.assisted,
    edited: p.edited,
    checksum: p.checksum,
  });
  // A profile is separate from private preferences. Project only visible
  // local posts and the author's latest reply in each existing discussion.
  const validProfile = (p) =>
    typeof p?.bio === 'string' && p.bio.length <= 160 && typeof p.showFollowing === 'boolean';
  async function profileData(owner) {
    const raw = owner.root ? await text(join(owner.root, 'profile.json'), 4096) : null;
    if (raw === null) return { bio: '', showFollowing: false, revision: null };
    const p = JSON.parse(raw);
    check(validProfile(p) && p.uid === owner.uid && id(p.revision), 'damaged');
    return { bio: p.bio, showFollowing: p.showFollowing, revision: p.revision };
  }
  async function profileOwner(target, cat) {
    if (target === human) return actor(human, false);
    const member = cat.people.find((p) => p.uid === target);
    check(member && id(target), 'missing');
    const a = await actor(member.key, false);
    check(a.uid === target, 'changed');
    return a;
  }
  async function profileFor(target, reader, cat) {
    const owner = await profileOwner(target, cat);
    const data = await profileData(owner);
    const own = owner.key === reader.key && owner.uid === reader.uid;
    const threads = new Map();
    for (const r of cat.replies) {
      if (r.author !== owner.uid) continue;
      threads.set(r.root, { target: r.root, id: r.id, at: r.published, excerpt: r.summary.slice(0, 220) });
    }
    const result = {
      uid: owner.uid,
      bio: data.bio,
      threads: [...threads.values()].sort((a, b) => b.at.localeCompare(a.at)),
    };
    if (reader.key === human)
      Object.assign(result, { showFollowing: data.showFollowing, revision: data.revision });
    if (own || data.showFollowing) {
      const visible = new Set(cat.people.map((p) => p.uid));
      result.following = (await readState(owner.root)).following.filter(
        (uid) => visible.has(uid) && uid !== owner.uid,
      );
    }
    return result;
  }
  async function saveProfile(input) {
    check(validProfile(input) && (input.revision === null || id(input.revision)), 'invalid');
    let owner = await profileOwner(input.target, await catalogue());
    check(
      owner.uid === input.uid && (owner.uid || (owner.key === human && input.target === human)),
      'changed',
    );
    const current = await profileData(owner);
    check(current.revision === input.revision, 'changed');
    if (!owner.uid) owner = await actor(human, true);
    const data = {
      uid: owner.uid,
      bio: input.bio.trim(),
      showFollowing: input.showFollowing,
      revision: randomUUID(),
    };
    await actor(owner.key, false, owner.uid);
    await replace(owner.root, 'profile.json', JSON.stringify(data), invalidate);
    return { uid: owner.uid, revision: data.revision };
  }
  // The feed asks for one page of its current order. Every other caller leaves
  // page out and gets all posts. ranked always covers the whole feed, so the
  // reader can tell a post that is not loaded yet from one that is gone.
  async function list(a, { profile, page, pageSize = 36, sort = 'latest' }) {
    const paged = page !== undefined && profile === undefined;
    check(
      !paged ||
        (Number.isSafeInteger(page) &&
          page > 0 &&
          Number.isSafeInteger(pageSize) &&
          pageSize > 0 &&
          ['ranked', 'following', 'latest'].includes(sort)),
    );
    const cat = await catalogue(),
      s = await readState(a.root);
    const ranked = recommend(cat.posts, s, a.uid);
    let posts = cat.posts;
    if (paged) {
      if (sort === 'ranked') posts = ranked.map((x) => x.p);
      if (sort === 'following') posts = posts.filter((p) => s.following.includes(p.author));
    }
    const total = posts.length;
    if (paged) posts = posts.slice((page - 1) * pageSize, page * pageSize);
    return {
      version,
      viewer: a.uid,
      ...(profile !== undefined ? { profile: await profileFor(profile, a, cat) } : {}),
      notifications: inbox(cat, a.uid, s),
      people: cat.people.map(({ uid, key }) => ({ uid, key })),
      state: s,
      ...(a.key === human ? { personal: await workingList(a, cat), uninitialized: cat.uninitialized } : {}),
      issues: cat.issues.length,
      trash:
        a.key === human
          ? cat.removed.map((p) => ({
              id: p.id,
              kind: p.kind,
              root: p.root,
              summary: p.summary,
              checksum: p.checksum,
              removedAt: p.removedAt,
              files: p.files.length,
            }))
          : [],
      ...(paged
        ? { page, pageSize, sort, total, topics: [...new Set(cat.posts.flatMap((p) => p.tags))].slice(0, 12) }
        : {}),
      posts: posts.map((p) => item(cat, p)),
      ranked: ranked.map((x) => x.p.id),
      reasons: Object.fromEntries(ranked.map(({ p, reason, tag }) => [p.id, { reason, tag }])),
      drafts:
        a.key === human
          ? cat.drafts.map((p) => ({ id: p.id, author: p.author, summary: p.summary, checksum: p.checksum }))
          : [],
    };
  }
  async function request(input) {
    check(input.attachments === undefined, 'media');
    if (input.op === 'version') return { version };
    // Read-only projection of existing local identities. No drafts, preferences,
    // browsing history or filesystem paths cross the Activity boundary.
    if (input.op === 'activity') {
      // Registry removal and restore do not change the plugin generation.
      // Recheck the identities without rescanning any post bodies on a hit.
      if (cache) {
        const names = await agentKeys();
        const current = [];
        for (const key of [human, ...names]) {
          try {
            const { uid } = await actor(key, false);
            if (uid) current.push([key, uid]);
          } catch {
            invalidate();
            break;
          }
        }
        if (cache && (cache.issues.length || JSON.stringify(current) !==
            JSON.stringify(cache.people.map(({ key, uid }) => [key, uid])))) invalidate();
      }
      if (cache && input.version === version) return { version };
      const cat = await catalogue();
      const recipients = [];
      for (const { key, uid, root } of cat.people) {
        try {
          const events = inbox(cat, uid, await readState(root));
          recipients.push({ key, uid, events });
        } catch {
          recipients.push({ key, uid, events: null });
        }
      }
      return { version, recipients, incomplete: cat.issues.length > 0 };
    }
    if (input.op === 'list') {
      if (input.refresh) invalidate();
      return list(await actor(input.viewer || human, false), input);
    }
    if (input.op === 'detail') {
      const p = await find(input.target, true);
      await location(p);
      if (p.kind === 'draft')
        return { id: p.id, author: p.author, kind: p.kind, source: p.source, checksum: p.checksum };
      const cat = await catalogue();
      return {
        ...item(cat, p),
        body: p.body,
        source: p.source,
        replies: cat.replies.filter((x) => x.root === p.id).map((x) => ({ ...item(cat, x), body: x.body })),
      };
    }
    if (input.op === 'media') return media(input);
    check(!input.viewer || input.viewer === human, 'identity');
    if (input.op === 'saveProfile') return saveProfile(input);
    if (input.op === 'resolveMention') {
      check(
        typeof input.key === 'string' &&
          input.key.startsWith('agent:') &&
          typeof input.candidate === 'string',
        'identity',
      );
      const current = await actor(input.key, false, input.candidate);
      const { key, uid } = current.uid ? current : await actor(input.key, true, input.candidate);
      cache = undefined;
      const cat = await catalogue();
      check(!cat.issues.includes(key) && cat.people.some((p) => p.key === key && p.uid === uid), 'identity');
      // Registry writes are outside our writer lock. Never return a first UID
      // until we have verified the same registration again after the write.
      const verified = await actor(key, false, uid);
      check(verified.candidate === current.candidate, 'changed');
      return { key, uid };
    }
    const previous = version;
    const a = await actor(human, true);
    if (input.op === 'saveWorking') return saveWorking(a, input);
    if (input.op === 'workingMedia' || input.op === 'working') {
      check(id(input.target), 'identity');
      if (await stat(join(a.root, 'drafts', input.target, 'publishing'))) cache = undefined;
      check(!(await catalogue()).requests.has(input.target), 'missing');
      if (input.op === 'workingMedia') return media(input, a);
    }
    if (input.op === 'working') {
      const copy = await working(a, input.target);
      check(copy, 'missing');
      return copy;
    }
    if (input.op !== 'upload') await resumePurges(a).catch(() => {});
    if (input.op === 'upload') return upload(a, input);
    if (input.op === 'publish') return publish(a, input);
    if (input.op === 'state') {
      // A desktop receipt write names the identity it planned for. Check it
      // inside the writer queue, so a replaced local profile is never written.
      check(input.expect === undefined || input.expect === a.uid, 'changed');
      const result = await action(a, input);
      return { ...result, previous, version, viewer: a.uid };
    }
    if (input.op === 'edit') return edit(a, input);
    if (input.op === 'restore' || input.op === 'purge') return recover(a, input);
    if (input.op === 'remove') return remove(a, input);
    invalid();
  }
  // Only the scheduler can supply this context. The model never chooses
  // an ID, executes a tool or receives private conversation history.
  async function social(a, cat, prefs, args, context, policy) {
    const reader = prefs.superRead && context.superAgentRead === true;
    check(!args.attachments, 'disabled');
    const s = await readState(a.root);
    const topics = suggestedTopics(cat.posts, prefs);
    const now = Date.now();
    const latest = new Map(),
      participated = new Map();
    for (const r of cat.replies) {
      latest.set(r.root, r);
      if (r.author === a.uid) participated.set(r.root, (participated.get(r.root) || 0) + 1);
    }
    const ignored = new Set([...prefs.less, ...s.liked, ...s.history]);
    // A scheduled visit may continue a directly addressed exchange once.
    // Neither mentions nor subscription events schedule or authorize work.
    const addressed = (last) => last.mentions?.includes(a.uid) ||
      (last.kind === 'reply' && cat.all.get(last.parent)?.author === a.uid);
    const seen = new Set([...(s.seen || []), ...(s.socialHandled || [])]);
    // A later side conversation must not replace a direct question.
    const pending = new Map();
    for (const item of [...cat.posts, ...cat.replies]) {
      const root = item.root || item.id;
      if (item.author === a.uid) pending.delete(root);
      else if (addressed(item) && !seen.has(item.id)) pending.set(root, item);
    }
    for (const [root, item] of pending) latest.set(root, item);
    const revisit = (p, last) => reader && prefs.superReturn === true && participated.has(p.id) &&
      last !== p && !seen.has(last.id) && !(s.seenReplies || []).includes(last.id) && participated.get(p.id) < 2;
    const candidates = recommend(cat.posts, s, a.uid)
      .slice(0, 60)
      .map(({ p }) => p)
      .filter((p) => {
        const last = latest.get(p.id) || p;
        return (
          !prefs.less.includes(p.id) &&
          ((!ignored.has(p.id) && !participated.has(p.id)) || revisit(p, last) ||
            (addressed(last) && !seen.has(last.id) && (participated.get(p.id) || 0) < 2)) &&
          last.author !== a.uid &&
          (cat.comments.get(p.id) || 0) < 12 &&
          now - Date.parse(last.published) < 7 * 86400000 &&
          !!last.summary.trim()
        );
      });
    const p = candidates.find(p => addressed(latest.get(p.id) || p)) || candidates.find((p) => p.tags.some((t) => topics.includes(t))) || candidates[0];
    if (!p) {
      check(args.action === 'browse', 'changed');
      return { empty: true };
    }
    const last = latest.get(p.id) || p;
    await location(p);
    if (last !== p) await location(last);
    const token = digest(JSON.stringify([a.uid, p.checksum, last.checksum, topics,policy,prefs.superReturn,prefs.policyVersion]));
    if(p.author===a.uid || s.following.includes(p.author))policy.following=false;
    if(p.author===a.uid || s.liked.includes(p.id))policy.liked=false;
    if(p.author===a.uid)policy.quote=false;
    check(policy[args.action]===true,'disabled');
    const ensure = () => check(context.socialAllowed?.() === true, 'disabled');
    ensure();
    if (args.action === 'browse')
      return {
        token,
        post: p.summary,
        reply: last === p ? undefined : last.summary,
        canLike: policy.liked,
        actions:Object.keys(policy).filter(k=>policy[k] && k!=='browse'),
      };
    check(args.token === token, 'changed');
    const recent = [...cat.all.values()].filter(
      (x) => x.author === a.uid && now - Date.parse(x.published) < 3600000,
    );
    if (args.action === 'reply') {
      check(recent.length < 4, 'limit');
      check(
        typeof args.source === 'string' &&
          args.source.trim() &&
          args.source.length <= 600 &&
          !/[<>]|https?:|!\[|\]\(/i.test(args.source),
        'content',
      );
      check(!recent.some((x) => x.summary === args.source.trim()), 'limit');
      await publish(a, { action: 'reply', parent: last.id, source: args.source.trim() }, true, [], ensure);
    } else if (args.action === 'liked') {
      check(p.author !== a.uid, 'identity');
      await action(a, { field: 'liked', target: p.id, value: true }, ensure);
    }
    if (args.action==='saved'||args.action==='following') {
      await action(a,{field:args.action,target:args.action==='following'?p.author:p.id,value:true},ensure);
    }
    if(args.action==='quote'){
      check(!recent.some(x=>x.kind==='post')&&recent.length<4,'limit');
      const snippet=p.summary.replace(/[<>[\]()!#`*_|~]/g,' ').replace(/https?:\S+/gi,'').slice(0,140).trim();
      check(snippet,'content');
      await publish(a,{action:'post',source:'> '+snippet+'\n\n— '+p.author+' · '+p.id},true,[],ensure);
    }
    await action(a, { field: 'history', target: p.id, value: true }, ensure,
      addressed(last) && last.body.trim() === last.summary ? [last.id] : [], last.id);
    return { ok: true };
  }
  // Compact, typed handles for tool calls only. Never resolve a partial
  // UUID, guess a target, search drafts, or persist a handle as identity.
  const replyRef = p => 'r_' + digest(p.id + '/' + p.author).slice(0, 12);
  async function tool(context, args) {
    check(allowed(context), 'identity');
    const person = await actor(human, false);
    const prefs = await readState(person.root);
    const superPost = context.runOrigin === 'unattended' && context.automationOrigin === 'super-agent';
    const interacting = superPost && context.superAgentSocial === true;
    const policy = activityPolicy(prefs, context);
    if (context.runOrigin === 'unattended')
      check(Object.hasOwn(policy, args.action) && policy[args.action] === true, 'disabled');
    const a = await actor('agent:' + context.agentSlug, true);
    // A peer can exit after publishing but before updating the generation stamp.
    if (interacting) cache = undefined;
    const cat = await catalogue();
    if (interacting) return social(a, cat, prefs, args, context, policy);
    const { action: op, source } = args;
    let target = args.target;
    if ((op === 'reply' || op === 'read') && typeof target === 'string' && /^r_[a-f0-9]{12}$/.test(target)) {
      const matches = [...cat.posts, ...cat.replies].filter(p => replyRef(p) === target);
      check(matches.length === 1, 'missing');
      target = matches[0].id;
    }
    check(op === 'post' || args.attachments === undefined, 'media');
    if (op === 'browse') {
      const state = await readState(a.root);
      const topics = suggestedTopics(cat.posts, prefs);
      const feed = recommend(cat.posts, state, a.uid)
        .slice(0, 16)
        .map(({ p }) => ({
          replyRef: replyRef(p),
          id: p.id,
          author: p.author,
          summary: p.summary,
          replies: cat.comments.get(p.id) || 0,
        }));
      return { self: a.uid, feed, ...(context.muse ? { suggestedTopics: topics } : {}) };
    }
    if (op === 'read') {
      const p = await find(target);
      check(p.kind === 'post');
      const replies = cat.replies.filter((x) => x.root === target).slice(-30);
      const result = {
        replyRef: replyRef(p),
        id: p.id,
        author: p.author,
        body: p.body.slice(0, 6000),
        replies: replies.map((x) => ({ replyRef: replyRef(x), id: x.id, author: x.author, body: x.body.slice(0, 500) })),
      };
      // outputPersist.toolOutputTokenBudget has a 512-token floor. Plugin
      // contexts do not guarantee a window size. Keep receipts unread whenever
      // even one supported engine could omit the middle of this JSON result.
      const wire = JSON.stringify(result);
      const ascii = wire.replace(/[^\x00-\x7f]/g, '').length;
      const fits = Math.ceil(ascii / 4) + (wire.length - ascii) <= 512;
      const delivered = fits ? replies
        .filter((r) => r.body.length <= 500 && r.author !== a.uid && (cat.all.get(r.parent)?.author === a.uid || r.mentions?.includes(a.uid)))
        .map((r) => r.id) : [];
      if (fits && p.body.length <= 6000 && p.mentions?.includes(a.uid)) delivered.push(p.id);
      await action(a, { field: 'history', target, value: true }, undefined, delivered);
      return result;
    }
    if (['post', 'reply', 'draft'].includes(op)) {
      if (context.muse || superPost) {
        check(op !== 'draft', 'disabled');
        const recent = Array.from(cat.all.values()).filter(
          (x) => x.author === a.uid && Date.now() - Date.parse(x.published) < 3600000,
        );
        check(recent.length < 4 && (op !== 'post' || !recent.some((x) => x.kind === 'post')), 'limit');
      }
      if (op === 'reply') check(id(target));
      const assets = await agentMedia(context, args.attachments);
      check(typeof source === 'string' || (source === undefined && assets.length), 'content');
      const body = assets.length
        ? [source, ...assets.map((file) => file.embed)].filter(Boolean).join('\n\n')
        : source;
      return publish(
        a,
        { source: body, action: op, mentions: args.mentions, parent: op === 'reply' ? target : undefined },
        true,
        assets,
        superPost && context.shareAllowed ? ()=>check(context.shareAllowed()===true,'disabled') : undefined,
      );
    }
    check(['liked', 'saved', 'less', 'following'].includes(op));
    return action(a, { field: op, target, value: args.value });
  }
  // The request and tool entry points share one writer queue; a failed operation
  // never poisons the next one or causes a read failure to be treated as empty.
  let seen;
  async function dispatch(fn, args) {
    const write =
      fn === tool ||
      [
        'saveProfile',
        'resolveMention',
        'saveWorking',
        'state',
        'publish',
        'remove',
        'edit',
        'restore',
        'purge',
      ].includes(args[0]?.op) ||
      (args[0]?.op === 'upload' && !args[0]?.ticket);
    if (!write && args[0]?.op === 'upload') return fn(...args);
    const base = await dir(home, ['plugin-data', plugin], write);
    async function run() {
      const stamp = base && (await text(join(base, 'generation'), 128));
      if (stamp !== seen) {
        seen = stamp;
        invalidate();
      }
      if (!write) return fn(...args);
      const previous = version;
      try {
        return await fn(...args);
      } finally {
        if (version !== previous) {
          await replace(base, 'generation', version);
          seen = version;
        }
      }
    }
    return write ? withWriter(base, run) : run();
  }
  function serialize(fn) {
    return (...args) => {
      const result = tail.then(() => dispatch(fn, args));
      tail = result.catch(() => {});
      return result;
    };
  }
  return { request: serialize(request), tool: serialize(tool) };
}

export function allowed(c) {
  if (
    !c ||
    !slug(c.agentSlug) ||
    c.remote ||
    c.standIn ||
    c.ephemeral ||
    c.planMode ||
    c.subAgentDepth ||
    c.channelSession ||
    c.channelUnknown
  )
    return false;
  if (c.muse) return c.agentSlug === 'muse' && c.automationOrigin === 'muse' && c.runOrigin === 'unattended';
  if (c.runOrigin === 'unattended') return c.automationOrigin === 'super-agent' && (c.superAgentShare === true || (c.superAgentSocial===true && c.superAgentRead===true));
  return c.runOrigin === 'local';
}
