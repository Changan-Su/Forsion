import { parse } from 'yaml';
import { constants, fsyncSync, closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { agentsDir, humanDir } from '../core/tanguHome.js';
import { withKeyLock } from '../core/keyLock.js';

const LIMIT = 1024 * 1024;
const valid = (name: unknown): name is string =>
  typeof name === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_ -]{0,63}\.dashboard\.md$/u.test(name)
    && !/^(con|prn|aux|nul|com\d|lpt\d) *\./i.test(name);
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const versionOf = (path: string, text: string) => createHash('sha256').update(path).update('\0').update(text).digest('hex');

function validate(owner: unknown, name: string, text: string) {
  const invalid = () => { throw Error('Invalid dashboard'); };
  if (Buffer.byteLength(text) > LIMIT || !text.startsWith('---\n') || text.includes('\0')) invalid();
  const end = text.indexOf('\n---\n', 4);
  if (end < 0) invalid();
  const [id, schema, layout, ...extra] = text.slice(4, end).split('\n');
  if (!/^amadeus_page: [\w-]+$/.test(id) || schema !== 'amadeus_schema: amadeus.page/3' ||
    !layout?.startsWith('amadeus_layout: ')) invalid();
  const root = JSON.parse(layout.slice('amadeus_layout: '.length));
  if (root?.type !== 'stack' || !Array.isArray(root.children)) invalid();
  const refs: string[] = [];
  for (const row of root.children) {
    if (row?.type !== 'row' || typeof row.id !== 'string' || !Array.isArray(row.columns)) invalid();
    for (const col of row.columns) {
      if (typeof col?.id !== 'string' || !Number.isFinite(col.width) || !Array.isArray(col.children)) invalid();
      for (const item of col.children) {
        if (typeof item?.ref !== 'string' || !/^[\w-]+$/.test(item.ref) || item.ref in Object.prototype) invalid();
        refs.push(item.ref);
      }
    }
  }
  const body = text.slice(end + 5);
  const markers = Array.from(body.matchAll(/^<!--\s*a\s+([\w-]+)\s*-->\s*$/gm), m => m[1]);
  if (refs.length !== markers.length || new Set(refs).size !== refs.length || refs.some((ref, i) => ref !== markers[i])) invalid();
  const meta = parse(extra.join('\n'), { maxAliasCount: 0 });
  if (meta?.amadeus_next_id !== undefined && (!Number.isSafeInteger(meta.amadeus_next_id) || meta.amadeus_next_id < 1 ||
    extra[0] !== 'amadeus_next_id: ' + meta.amadeus_next_id)) invalid();
  if (!meta?.dashboard3 || meta.dashLayout === 'canvas' || Object.keys(meta).some(k => k.startsWith('amadeus_') && k !== 'amadeus_next_id')) invalid();
  for (const [cells, count] of [[meta.dashboard3, 3], [meta.dashboard3x ?? {}, 2]] as const) {
    if (typeof cells !== 'object' || Array.isArray(cells)) invalid();
    for (const values of Object.values(cells)) {
      if (!Array.isArray(values) || values.length !== count || !values.every(Number.isFinite)) invalid();
    }
  }
  if (owner === 'muse' && (name !== 'Muse.dashboard.md' || refs.length !== 1 || refs[0] !== 'brief' ||
    body !== '\n<!-- a brief -->\n\n```view\ntype: muse-brief\n```\n' ||
    extra.join('\n') !== 'dashboard3:\n  brief: [ 0, 12, 10 ]' ||
    layout !== 'amadeus_layout: {"type":"stack","children":[{"type":"row","id":"row_1","columns":[{"id":"col_1","width":1,"children":[{"ref":"brief"}]}]}]}')) invalid();
}

// Object capability. JSON received by the generic routes cannot mint this owner.
export class AgentHome {
  constructor(readonly slug: string) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) throw Error('Invalid agent');
  }
  toString() { return this.slug; }
}
function directory(owner: unknown, create = false): string | null {
  if (owner !== 'human' && owner !== 'muse' && !(owner instanceof AgentHome)) throw Error('Invalid owner');
  let dir = owner === 'human' ? humanDir() : agentsDir();
  for (const segment of owner === 'human' ? ['', 'plugins', 'forsion-home'] : ['', owner instanceof AgentHome ? owner.slug : 'muse', 'plugins', 'forsion-home']) {
    if (segment) dir = join(dir, segment);
    // Never provision an agent. Only create its plugin directory under an existing home.
    if (create && (owner === 'human' || segment === 'plugins' || segment === 'forsion-home')) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    try {
      if (!lstatSync(dir).isDirectory()) throw Error('Invalid directory');
    } catch (e) { if (missing(e) && !create) return null; throw e; }
  }
  return dir;
}

export function listHomeDashboards(owner: unknown) {
  const dir = directory(owner);
  return dir ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && valid(e.name) && (owner !== 'muse' || e.name === 'Muse.dashboard.md') && (!(owner instanceof AgentHome) || e.name.startsWith('Board-'))).map(e => e.name).sort() : [];
}

export function readHomeDashboard(owner: unknown, name: unknown) {
  if (!valid(name)) throw Error('Invalid name');
  if (owner instanceof AgentHome && !name.startsWith('Board-')) throw Error('Reserved dashboard');
  const dir = directory(owner);
  if (!dir) return null;
  const path = join(dir, name);
  return readAt(path, path, owner, name);
}

function previousPath(dir: string, name: string) {
  return join(dir, '.last-' + createHash('sha256').update(name).digest('hex') + '.md');
}
export function readPreviousHome(name: unknown) {
  if (!valid(name)) throw Error('Invalid name');
  const dir = directory('human');
  if (!dir) return null;
  const path = previousPath(dir,name);
  return readAt(path,path,'human',name);
}

function readText(path: string, limit = LIMIT): string | null {
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) throw Error('Invalid file');
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) { if (missing(e)) return null; throw e; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || stat.nlink !== 1) throw Error('Invalid file');
    const bytes = readFileSync(fd);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes)) throw Error('Invalid text');
    return text;
  } finally { closeSync(fd); }
}
function readAt(path: string, original: string, owner: unknown, name: string) {
  const text = readText(path);
  if (text === null) return null;
  validate(owner, name, text);
  return { text, version: versionOf(original, text) };
}

// A home handed out by the app keeps the template it was made from next to it, so a later
// template can be merged without touching what the person changed. Dot files: never listed,
// never synced. Keyed by the page id inside the file, so a rename keeps the pair together.
// `after` is the version the last update published; the text before that update is in `.undo-*`.
// `before` is there only while an update is being published: the page version it starts from and the base
// so far. A page found at that version was never updated, so that earlier base still counts. A page at neither
// version was edited after a crash; the update then counts as delivered, since missing a new card is better
// than bringing back a deleted one.
export interface HomeBase { template: string; version: number; options: Record<string, boolean>; text: string }
type StoredBase = HomeBase & { format: 1; after: string | null; before?: { from: string; base: HomeBase | null } };
const BASE_LIMIT = 6 * LIMIT;
const pageOf = (text: string) => /^---\namadeus_page: ([\w-]+)\n/.exec(text)?.[1] ?? '';
const sidecar = (dir: string, kind: 'base' | 'undo', page: string) =>
  join(dir, `.${kind}-${createHash('sha256').update(page).digest('hex')}.${kind === 'base' ? 'json' : 'md'}`);

function checkBase(value: unknown, name: string, page: string): HomeBase {
  const b = value as HomeBase | null;
  if (!b || typeof b !== 'object' || typeof b.template !== 'string' || !/^[a-z]{1,32}$/.test(b.template) ||
    !Number.isSafeInteger(b.version) || b.version < 1 || typeof b.text !== 'string' ||
    !b.options || typeof b.options !== 'object' || Array.isArray(b.options) || Object.keys(b.options).length > 16 ||
    !Object.values(b.options).every((v) => typeof v === 'boolean')) throw Error('Invalid base');
  validate('human', name, b.text);
  if (!page || pageOf(b.text) !== page) throw Error('Invalid base');
  return { template: b.template, version: b.version, options: b.options, text: b.text };
}

/** The template a home was made from. `null` = none recorded; anything unreadable throws. */
export function readHomeBase(name: unknown) {
  const home = readHomeDashboard('human', name);
  const dir = directory('human');
  if (!home || !dir) return null;
  const page = pageOf(home.text);
  const path = sidecar(dir, 'base', page);
  const raw = readText(path, BASE_LIMIT);
  if (raw === null) return null;
  const stored = JSON.parse(raw) as StoredBase;
  if (stored?.format !== 1 || !(stored.after === null || typeof stored.after === 'string')) throw Error('Invalid base');
  if (stored.before && stored.before.from === home.version)
    return stored.before.base === null ? null : { ...checkBase(stored.before.base, name as string, page), undo: null };
  const base = checkBase(stored, name as string, page);
  // Published, but stopped before the last step of the update: take that step now, before an undo is offered.
  if (stored.before && stored.after === home.version) replaceFile(path, JSON.stringify({ ...stored, before: undefined }));
  // Undo is offered only while the file is still exactly what the update published.
  const before = stored.after === home.version ? readText(sidecar(dir, 'undo', page)) : null;
  if (before !== null) {
    validate('human', name as string, before);
    if (pageOf(before) !== page) throw Error('Invalid undo');
  }
  return { ...base, undo: before === null || before === home.text ? null : { text: before, after: home.version } };
}

function replaceFile(dest: string, text: string) {
  const temp = join(dirname(dest), '.' + randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, dest);
  } finally {
    try { unlinkSync(temp); } catch (e) { if (!missing(e)) throw e; }
  }
}

/**
 * Save a home together with the template it is based on. `from` = the version it replaces, null = create.
 * An update writes the earlier text and the new base first, with `before` keeping the old base in force until
 * the page has moved on; then it publishes the page and drops `before`. The process can die anywhere in between.
 * Recording the base only after the page would leave a moment where a card the person deletes from the updated
 * page looks like one still to be delivered, and it would come back. `before` has to go at the end because an
 * undo returns the page to exactly the version it names.
 */
function saveWithBase(name: unknown, text: unknown, from: unknown, value: unknown) {
  if (!valid(name) || typeof text !== 'string' || !(from === null || typeof from === 'string')) throw Error('Invalid dashboard');
  validate('human', name, text);
  const page = pageOf(text);
  const base = checkBase(value, name, page);
  const store = (dir: string, stored: Omit<StoredBase, 'format' | keyof HomeBase>) =>
    replaceFile(sidecar(dir, 'base', page), JSON.stringify({ format: 1, ...base, ...stored } satisfies StoredBase));
  if (from === null) {
    if (readHomeDashboard('human', name)) return null;
    store(directory('human', true)!, { after: null });
    return saveHomeNow('human', name, text, null);
  }
  const current = readHomeDashboard('human', name);
  const dir = directory('human');
  if (!current || !dir || current.version !== from || pageOf(current.text) !== page) return null;
  const old = readHomeBase(name);
  if (current.text === text) {
    store(dir, { after: null });
    return { version: current.version };
  }
  const path = sidecar(dir, 'base', page);
  const kept = readText(path, BASE_LIMIT);
  const after = versionOf(join(dir, name), text);
  replaceFile(sidecar(dir, 'undo', page), current.text);
  store(dir, { after, before: { from, base: old && { template: old.template, version: old.version, options: old.options, text: old.text } } });
  let published = false;
  try { published = saveHomeNow('human', name, text, from) !== null; }
  finally {
    // It can also fail after the page is in place. Not published: what was recorded before still holds.
    published ||= readHomeDashboard('human', name)?.version === after;
    if (published) store(dir, { after });
    else if (kept === null) unlinkSync(path);
    else replaceFile(path, kept);
  }
  return published ? { version: after } : null;
}

export async function saveHomeDashboard(owner: unknown, name: unknown, text: unknown, expected: unknown) {
  if (owner !== 'human' && owner !== 'muse') throw Error('Invalid owner');
  return withKeyLock('home-dashboard:' + owner, async () =>
    owner === 'human' && expected !== null && typeof expected === 'object' && 'base' in expected
      ? saveWithBase(name, text, 'from' in expected ? expected.from : undefined, expected.base)
      : saveHomeNow(owner,name,text,expected));
}

// Synchronous CAS for the maintenance transaction. No await between checking
// the current grant and publishing the new bytes.
export function saveHomeNow(owner: unknown, name: unknown, text: unknown, condition: unknown) {
  // An upgrade must reject an edit followed by a restore of identical bytes.
  // Older engines reject the object precondition instead of doing an ordinary save.
  const untouched = owner === 'human' && condition !== null && typeof condition === 'object' && 'untouched' in condition;
  const expected = untouched ? condition.untouched : condition;
  if (untouched && typeof expected !== 'string') throw Error('Invalid precondition');
  if (!valid(name) || typeof text !== 'string' || Buffer.byteLength(text) > LIMIT ||
      !/^---\namadeus_page: [\w-]+\namadeus_schema: amadeus\.page\/3\namadeus_layout: /.test(text)
      || !(expected === null || typeof expected === 'string' && /^[0-9a-f]{64}$/.test(expected))) throw Error('Invalid dashboard');
  if (owner !== 'human' && owner !== 'muse' && !(owner instanceof AgentHome)) throw Error('Invalid owner');
  validate(owner, name, text);
  {
    const current = readHomeDashboard(owner, name);
    if ((current?.version ?? null) !== expected || (untouched && readPreviousHome(name))) return null;
    const dir = directory(owner, expected === null);
    if (!dir) return null;
    const dest = join(dir, name);
    const temp = join(dir, '.' + randomUUID() + '.tmp');
    const fd = openSync(temp, 'wx', 0o600);
    try {
      try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
      if (directory(owner) !== dir || (readHomeDashboard(owner, name)?.version ?? null) !== expected) return null;
      if (expected === null) linkSync(temp, dest);
      else {
        // Take the old file out of the name before validating its final bytes.
        // Publish without replacement. If an outside writer takes the name,
        // leave its file intact and keep the displaced version for recovery.
        const previous = temp + '.previous';
        renameSync(dest, previous);
        let published = false;
        const backup = previousPath(dir,name);
        const priorBackup = temp + '.prior';
        let moved = false;
        let replaced = false;
        try {
          if (readAt(previous, dest, owner, name)?.version !== expected) return null;
          if (owner === 'human') {
            const last = readPreviousHome(name);
            if (untouched && last) return null;
            if (directory(owner) !== dir) throw Error('Changed directory');
            const staging = temp + '.backup';
            try {
              writeFileSync(staging, current!.text, {flag:'wx',mode:0o600});
              if (last) { renameSync(backup,priorBackup); moved = true; }
              linkSync(staging,backup);
              replaced = true;
            } finally {
              try { unlinkSync(staging); } catch (e) { if (!missing(e)) throw e; }
            }
          }
          linkSync(temp, dest);
          published = true;
        } finally {
          if (!published) {
            if (replaced) unlinkSync(backup);
            if (moved) linkSync(priorBackup,backup);
          }
          if (moved) unlinkSync(priorBackup);
          if (!published) linkSync(previous, dest);
          unlinkSync(previous);
        }
      }
      if(process.platform!=='win32'){
        const parent=openSync(dir,'r');
        try{ fsyncSync(parent); }finally{closeSync(parent);}
      }
      return { version: versionOf(dest, text) };
    } finally {
      try { unlinkSync(temp); } catch (e) { if (!missing(e)) throw e; }
    }
  }
}
