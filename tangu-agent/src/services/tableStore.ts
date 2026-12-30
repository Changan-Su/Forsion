/**
 * Where the table tools read and write: the local vault through amadeusDb.mutateDb (re-read, cross-process lock, atomic
 * write), an online library through its versioned API (on a conflict the change is applied once more to the newest
 * content). Every write leaves a journal entry first, so it can be taken back cell by cell; the file checkpoints
 * (services/checkpoints.ts) never see these writes, because restoring a whole table would undo what the user typed later.
 *
 * Journal: <checkpoints>/<sessionId>/tables/<runId>/<changeId>.json. It goes away with the session.
 */
import { promises as fs, readFileSync } from 'node:fs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { checkpointsDir } from '../core/tanguHome.js';
import { VaultCutoverWriteError, validVaultPath } from '../core/amadeusWorkProtocol.js';
import { parseOnlineVaultRef, type AmadeusVault, type OnlineVaultRef } from '../core/amadeusVault.js';
import { AmadeusConflictError, AmadeusNotFoundError, type AmadeusBrain, type AmadeusNotes } from '../seams/cloudBrain.js';
import type { DbFile } from '../contracts/db/types.js';
import type { TableChange, TableExposure, TableUndoResult } from '../contracts/tableChange.js';
import { amadeusWorkLifecycle } from './amadeusWorkLifecycle.js';
import { inVaultDb, mutateDb, readDb, serializeDb, withDbLock } from './amadeusDb.js';
import { TABLE_JOURNALS } from './checkpoints.js';
import { sameTable } from './tableDesign.js';
import { exposures, publishInfo, type Exposures } from './tablePublish.js';
import { linkedPaths, TableInputError, type LinkedTables } from './tableQuery.js';
import type { PublishInfo } from './tableSetup.js';
import { moveToTrash } from './trash.js';
import { changeLanded, foldInto, leftover, touchedRows, setupsMeet, undoParts, type SetupPart, type TableOps, type UndoPart } from './tableChanges.js';

export type TableSource =
  | { kind: 'local'; root: string }
  | { kind: 'online'; ref: OnlineVaultRef; notes: AmadeusNotes };
type StoredSource = { kind: 'local'; root: string } | { kind: 'online'; ref: OnlineVaultRef };

export function tableSource(vault: AmadeusVault): TableSource | null {
  if (vault.kind === 'local') return { kind: 'local', root: vault.root };
  return vault.kind === 'online' && vault.notes ? { kind: 'online', ref: vault.ref, notes: vault.notes } : null;
}

export class TableGoneError extends Error {
  constructor() { super('The table is no longer there.'); }
}

/** A table that parses but was written by a newer app, or has rows / columns without ids, is not one to rewrite. */
const NEWEST_DB_VERSION = 4;
export function parseTable(text: string): DbFile {
  let db: DbFile;
  try { db = JSON.parse(text) as DbFile; } catch { throw new Error('The table file is damaged (not valid JSON). Nothing was changed.'); }
  return checkTable(db);
}
function checkTable(db: DbFile): DbFile {
  if (!isTable(db)) throw new Error('The file is not a valid table. Nothing was changed.');
  if (typeof db.version === 'number' && db.version > NEWEST_DB_VERSION) throw new Error('This table was saved by a newer version of the app. Update the app first.');
  return db;
}

export function isTable(db: unknown): db is DbFile {
  const d = db as DbFile | null;
  const ids = (list: unknown): boolean => Array.isArray(list) && list.every((x) => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string');
  return !!d && typeof d === 'object' && !Array.isArray(d) && ids(d.columns) && ids(d.rows) &&
    d.columns.every((c) => typeof c.type === 'string') && d.rows.every((r) => !!r.cells && typeof r.cells === 'object' && !Array.isArray(r.cells));
}

const tableName = (db: DbFile, rel: string): DbFile => (typeof db.name === 'string' && db.name ? db : { ...db, name: path.posix.basename(rel).replace(/\.db$/i, '') });

/** Vault-relative table path as both back ends spell it; anything that could leave the vault is refused. */
export function tablePath(raw: unknown): string {
  const rel = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').normalize('NFC');
  if (!validVaultPath(rel) || !/\.db$/i.test(rel)) throw new TableInputError('A table path is relative to the vault and ends in .db.', { asked: String(raw ?? '') });
  return rel;
}

interface ReadTable { db: DbFile; ticket?: { seq: number; fileId?: string; scope?: Awaited<ReturnType<AmadeusNotes['read']>>['scope'] } }

export async function readTable(src: TableSource, rel: string): Promise<ReadTable> {
  if (src.kind === 'local') {
    let raw: string;
    // The path on disk may be spelled in NFD; opening it by the NFC name works on macOS and is what the app does.
    try { raw = (await readDb(rel, src.root)).raw; } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') throw new TableGoneError();
      throw e;
    }
    return { db: tableName(parseTable(raw), rel) };
  }
  try {
    const { content, seq, fileId, scope } = await src.notes.read(rel);
    return { db: tableName(parseTable(content), rel), ticket: { seq, fileId, scope } };
  } catch (e) {
    if (e instanceof AmadeusNotFoundError) throw new TableGoneError();
    throw e;
  }
}

/** Every .db file of the vault; `unreadable` = folders that could not be opened. */
export async function listDbFiles(src: TableSource): Promise<{ paths: string[]; unreadable: string[] }> {
  if (src.kind === 'online') return { paths: (await src.notes.list()).map((f) => f.path).filter((p) => /\.db$/i.test(p)).sort(), unreadable: [] };
  const paths: string[] = [], unreadable: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (e) {
      if (dir === src.root) throw new Error(`The library folder could not be opened (${(e as NodeJS.ErrnoException)?.code ?? 'unknown error'}).`);
      unreadable.push(`${path.relative(src.root, dir).split(path.sep).join('/')}/`);
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile() && /\.db$/i.test(e.name)) paths.push(path.relative(src.root, abs).split(path.sep).join('/'));
    }
  };
  await walk(src.root);
  return { paths: paths.sort(), unreadable };
}

/** Tables linked from this one. One that cannot be read is null: callers must not treat it as empty. */
export async function readLinked(src: TableSource, db: DbFile): Promise<LinkedTables> {
  const out = new Map<string, DbFile | null>();
  await Promise.all(linkedPaths(db).map(async (p) => {
    try { out.set(p, (await readTable(src, tablePath(p))).db); } catch { out.set(p, null); }
  }));
  return out;
}

/**
 * Read, change, write. `apply` runs on the newest content and may run a second time after a conflict; it returns false
 * when there is nothing to write. `beforeWrite` runs after `apply` and before anything is saved: throwing there leaves the
 * table untouched. `landed` tells whether the change is in the given content: asked after an online save that got no clear
 * answer, so that a save that went through is not reported as failed (and then repeated).
 */
export async function changeTable(
  src: TableSource, rel: string, apply: (db: DbFile) => boolean, beforeWrite?: () => Promise<void>, runId?: string, landed?: (db: DbFile) => boolean,
): Promise<void> {
  if (src.kind === 'local') {
    try {
      // The write replaces the directory entry: through a link that would leave the real table as it was.
      if ((await fs.lstat(path.join(src.root, rel))).isSymbolicLink()) throw new Error('This table is a link to another file and cannot be changed here. Use the path of the real table.');
      await mutateDb(rel, (db) => apply(checkTable(db)), src.root, beforeWrite);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') throw new TableGoneError();
      throw e;
    }
    return;
  }
  const lifecycle = amadeusWorkLifecycle();
  const observe = lifecycle?.observeWrite(src.ref);
  const publish = lifecycle?.writeBarrier(src.ref, undefined, runId);
  for (let replayed = false; ; replayed = true) {
    const { content, seq, fileId, scope } = await src.notes.read(rel).catch((e) => { throw e instanceof AmadeusNotFoundError ? new TableGoneError() : e; });
    const db = parseTable(content);
    if (!apply(db)) return;
    await beforeWrite?.();
    let observed = false;
    try {
      const done = await src.notes.write(rel, serializeDb(db), {
        baseSeq: seq, ...(fileId ? { expectedFileId: fileId } : {}), ...(scope ? { expectedScope: scope } : {}),
        ...(publish ? { publish } : {}),
        ...(observe ? { observe: (...args: Parameters<typeof observe>) => { observed = true; observe(...args); } } : {}),
      });
      if (!observed) observe?.(rel, done.receipt ? { seq: done.seq, ...done.receipt } : null);
      return;
    } catch (e) {
      if (e instanceof AmadeusConflictError) {
        if (!replayed) continue;
        throw new Error('The table keeps changing in the online library, so nothing was written. Try again in a moment.');
      }
      if (e instanceof VaultCutoverWriteError) throw new VaultCutoverWriteError(e.committed, [rel]);
      if (!observed) observe?.(rel, null);
      const now = landed && await src.notes.read(rel).then((r) => parseTable(r.content)).catch(() => null);
      if (now === null) throw new UnconfirmedWriteError();
      if (now && landed!(now)) return;
      throw e;
    }
  }
}

/** A new table file. Never over an existing one: the name is taken → TableInputError. */
export async function createTableFile(src: TableSource, rel: string, db: DbFile, runId?: string): Promise<void> {
  const taken = (): TableInputError => new TableInputError('There is already a file with that name. Use another name, or link that table.', { path: rel });
  if (src.kind === 'local') {
    const abs = await inVaultDb(rel, src.root);
    const tmp = `${abs}.tmp-${process.pid}-${Date.now()}-${randomInt(1e9)}`; // digits only: the desktop's file watcher knows such names as temporary
    await fs.writeFile(tmp, serializeDb(db), { encoding: 'utf8', flag: 'wx' });
    // link() fails when the name exists, also when it appeared a moment ago; a volume without hard links falls back to wx.
    try { await fs.link(tmp, abs); } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') throw taken();
      const fh = await fs.open(abs, 'wx').catch((x) => { throw x?.code === 'EEXIST' ? taken() : x; });
      // Half a table (disk full) must not stay: the name was free, so the file is ours.
      try { try { await fh.writeFile(serializeDb(db), 'utf8'); } finally { await fh.close(); } } catch (x) { await fs.rm(abs, { force: true }).catch(() => {}); throw x; }
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}); } // a leftover temporary file does not undo a table that is there
    return;
  }
  const lifecycle = amadeusWorkLifecycle();
  const observe = lifecycle?.observeWrite(src.ref);
  const publish = lifecycle?.writeBarrier(src.ref, undefined, runId);
  let observed = false;
  try {
    const done = await src.notes.write(rel, serializeDb(db), { baseSeq: 0, ...(publish ? { publish } : {}), ...(observe ? { observe: (...args: Parameters<typeof observe>) => { observed = true; observe(...args); } } : {}) });
    if (!observed) observe?.(rel, done.receipt ? { seq: done.seq, ...done.receipt } : null);
  } catch (e) {
    if (e instanceof AmadeusConflictError) throw taken();
    if (e instanceof VaultCutoverWriteError || !db.tableId) throw e;
    // The answer may have been lost on the way back: the table's own id tells whether it is there.
    if (!observed) observe?.(rel, null);
    const now = await src.notes.read(rel).then((r) => parseTable(r.content).tableId ?? '').catch((x) => (x instanceof AmadeusNotFoundError ? null : undefined));
    if (now === undefined) throw new UnconfirmedWriteError();
    if (now !== db.tableId) throw e;
  }
}

/** A folder of the library a new table may go into. Online there are only files, so a folder without any does not count. */
export async function folderExists(src: TableSource, folder: string): Promise<boolean> {
  if (src.kind === 'online') return (await src.notes.list()).some((f) => f.path.startsWith(`${folder}/`));
  return fs.stat(path.join(src.root, folder)).then((s) => s.isDirectory(), (e) => { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return false; throw e; });
}

/** Whether undo can take a new table away again. Some online libraries cannot confirm the removal of a single file. */
export const canRemoveTable = (src: TableSource, rel: string): boolean => src.kind === 'local' || !!src.notes.work?.removable?.(rel);

/** Move a table to the trash if it is still exactly what was made. Local: checked and moved under the table's write lock.
 *  Online: the server compares the version it was read with; it keeps its own trash. */
async function removeUntouched(src: TableSource, rel: string, made: DbFile): Promise<'removed' | 'changed' | 'table_replaced'> {
  const differs = (now: DbFile): 'changed' | 'table_replaced' | null => (now.tableId !== made.tableId ? 'table_replaced' : sameTable(now, made) ? null : 'changed');
  if (src.kind === 'local') {
    const abs = await inVaultDb(rel, src.root);
    const gone = (e: unknown): never => { throw (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? new TableGoneError() : e; };
    await fs.lstat(abs).catch(gone);
    return withDbLock(abs, async () => {
      if ((await fs.lstat(abs).catch(gone)).isSymbolicLink()) return 'changed';
      const { raw } = await readDb(rel, src.root).catch(gone);
      const why = differs(parseTable(raw));
      if (why) return why;
      const name = path.basename(abs);
      // The lock binds only our own programs: look once more right before the move.
      let swapped = false;
      const beforeMove = (): void => { try { swapped = readFileSync(abs, 'utf8') !== raw; } catch { swapped = true; } if (swapped) throw new Error('The table changed just now.'); };
      try { if (!await moveToTrash({ kind: 'file', ref: name, name, paths: [{ path: abs }], beforeMove })) throw new TableGoneError(); } catch (e) { if (swapped) return 'changed'; throw e; }
      return 'removed';
    });
  }
  const work = src.notes.work;
  const file = work && await work.read(rel);
  if (!work) throw new Error('This online library cannot remove a table from here.');
  if (!file) throw new TableGoneError();
  const why = differs(parseTable(file.bytes.toString('utf8')));
  if (why) return why;
  const lifecycle = amadeusWorkLifecycle();
  const publish = lifecycle?.writeBarrier(src.ref), observe = lifecycle?.observeWrite(src.ref);
  const { bytes: _bytes, ...ticket } = file;
  try {
    await work.remove(rel, ticket, false, { check: async () => {}, atDestination: (_scope, write) => write(), ...(publish ? { publish } : {}), ...(observe ? { observe } : {}) });
  } catch (e) {
    const now = await work.read(rel);
    if (now?.fileId === ticket.fileId) { if (now.seq !== ticket.seq) return 'changed'; throw e; }
    if (now) return 'table_replaced';
  }
  // The server also says yes when nothing was at that path any more: renamed on another device a moment ago, the table is still there.
  const hash = createHash('sha256').update(file.bytes).digest('hex');
  const tree = await work.tree({ metadataOnly: true }).catch(() => null);
  if (tree && [...tree.files].some(([p, f]) => p !== rel && f.hash === hash)) return 'changed';
  return 'removed';
}

/** The save got no answer and the table could not be read back: it may or may not have gone through. */
export class UnconfirmedWriteError extends Error {
  constructor() { super('The online library did not confirm this change, so it may or may not have been saved. Do not repeat the call: look at the table first and see whether it is already as asked.'); }
}

// ── Journal ────────────────────────────────────────────────────────────────

export interface TableJournal {
  /** 2 = the table was made (`created`). 3 = its setup was changed (`setup`), or something is `carried`. An engine that does not
   *  know the number takes the entry as unknown, not as an empty change. */
  v: 1 | 2 | 3;
  id: string;
  at: number;
  runId: string;
  source: StoredSource;
  db: string;
  tableId?: string;
  /** Rows counted towards the per-reply limit. */
  rows: number;
  ops: TableOps;
  /** What the call did to columns, options, views and forms, line by line. */
  setup?: SetupPart[];
  /** What an older change, taken back since, could not put back because this one sat on top. Tried again after this one is. */
  carried?: UndoPart[];
  /** The new table as written; undo compares with it. */
  created?: DbFile;
  undone?: TableUndoResult & { at: number };
  /** What the change card shows, for a change that is in no message (records moved out of a widget). */
  change?: TableChange;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const seg = (s: string): string => (s || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128) || 'unknown';
const tablesDir = (sessionId: string): string => path.join(checkpointsDir(), seg(sessionId), TABLE_JOURNALS);
const runDir = (sessionId: string, runId: string): string => path.join(tablesDir(sessionId), seg(runId));

export const newChangeId = (): string => `tc_${randomUUID().replace(/-/g, '')}`;
export const storedSource = (src: TableSource): StoredSource => (src.kind === 'local' ? { kind: 'local', root: src.root } : { kind: 'online', ref: src.ref });

export async function saveJournal(sessionId: string, j: TableJournal): Promise<void> {
  const dir = runDir(sessionId, j.runId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${j.id}.json`);
  const tmp = `${file}.tmp-${process.pid}`;
  const fh = await fs.open(tmp, 'w', 0o600);
  // On disk before the table is written, also after a power cut.
  try { await fh.writeFile(JSON.stringify(j), 'utf8'); await fh.sync(); } finally { await fh.close(); }
  await fs.rename(tmp, file);
}
/** The write that this entry was for did not happen. */
export async function dropJournal(sessionId: string, runId: string, id: string): Promise<void> {
  await fs.rm(path.join(runDir(sessionId, runId), `${id}.json`), { force: true });
}

const setupOk = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.every((x) => !!x && Array.isArray(x.patch)));
/** Everything an entry stands for, in the order it is taken back. */
const partsOf = (j: TableJournal, ops: TableOps = j.ops): UndoPart[] => [{ ops, setup: j.setup }, ...(j.carried ?? [])];

function parseJournal(text: string): TableJournal | null {
  try {
    const j = JSON.parse(text) as TableJournal;
    const ok = (j?.v === 1 ? j.created === undefined && !j.setup && !j.carried : j?.v === 2 ? isTable(j.created) : j?.v === 3 && setupOk(j.setup) && (j.carried === undefined || (Array.isArray(j.carried) && j.carried.every((p) => !!p && setupOk(p.setup))))) && typeof j.id === 'string' && typeof j.db === 'string' && !!j.ops && Array.isArray(j.ops.added) && Array.isArray(j.ops.cells) &&
      Array.isArray(j.ops.deleted) && Array.isArray(j.ops.options) && (j.source?.kind === 'local' ? typeof j.source.root === 'string' : !!parseOnlineVaultRef(j.source?.ref));
    return ok ? j : null;
  } catch { return null; }
}

const runsWithTables = (sessionId: string): Promise<string[]> =>
  fs.readdir(tablesDir(sessionId)).catch((e) => { if (e?.code === 'ENOENT') return [] as string[]; throw e; });

/** Every readable entry of the session, for finding later changes. What cannot be read is left out, or with `strict` an error:
 *  before a table is removed, unknown is not none. */
export async function allJournals(sessionId: string, strict = false): Promise<TableJournal[]> {
  const out: TableJournal[] = [];
  for (const run of await runsWithTables(sessionId)) {
    const dir = path.join(tablesDir(sessionId), run);
    for (const f of (await fs.readdir(dir).catch((e) => { if (strict) throw e; return [] as string[]; })).filter((x) => x.endsWith('.json'))) {
      const j = parseJournal(await fs.readFile(path.join(dir, f), 'utf8').catch((e) => { if (strict) throw e; return ''; }));
      if (j) out.push(j);
      else if (strict) throw new Error('An undo record of this conversation cannot be read.');
    }
  }
  return out;
}

async function findJournal(sessionId: string, id: string): Promise<TableJournal | null> {
  if (!SAFE_ID.test(id)) return null;
  for (const run of await runsWithTables(sessionId)) {
    const text = await fs.readFile(path.join(tablesDir(sessionId), run, `${id}.json`), 'utf8').catch((e) => { if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null; throw e; });
    if (text !== null) return parseJournal(text);
  }
  return null;
}

/** Rows this reply has already added, edited or deleted. Kept on disk so a resumed reply does not start from zero.
 *  An entry that cannot be read counts as over the limit: unknown is not none. */
export async function rowsTouched(sessionId: string, runId: string): Promise<number> {
  const dir = runDir(sessionId, runId);
  const files = await fs.readdir(dir).catch((e) => { if (e?.code === 'ENOENT') return [] as string[]; throw e; });
  let n = 0;
  for (const f of files.filter((x) => x.endsWith('.json'))) {
    const j = parseJournal(await fs.readFile(path.join(dir, f), 'utf8'));
    n += j ? (Number.isFinite(j.rows) ? j.rows : touchedRows(j.ops)) : Number.POSITIVE_INFINITY;
  }
  return n;
}

// One change at a time per reply: the row count must include the call before this one, wherever it came from.
const chains = new Map<string, Promise<unknown>>();
export function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = next.then(() => undefined, () => undefined);
  chains.set(key, tail);
  void tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return next;
}

// ── Undo ───────────────────────────────────────────────────────────────────

class StaleUndoError extends Error {}

export type UndoFailure = 'not_found' | 'table_gone' | 'table_replaced' | 'table_unread' | 'unavailable' | 'table_changed' | 'later_changes';
export type UndoReply = { ok: true; result: TableUndoResult } | { ok: false; reason: UndoFailure }
  /** Nothing was written: the user has to agree first that this is seen by others again. `confirm` goes back with the next call. */
  | { ok: false; reason: 'needs_confirm'; confirm: string; exposes: TableExposure[] };

/** State of the changes behind a card: all known here, and whether they were taken back. */
export async function changesStatus(sessionId: string, ids: string[]): Promise<{ known: boolean; undone?: TableUndoResult }> {
  const list = await Promise.all(ids.map((id) => findJournal(sessionId, id)));
  if (!list.length || list.some((j) => !j)) return { known: false };
  return list.every((j) => j!.undone) ? { known: true, undone: sum(list.map((j) => j!.undone!)) } : { known: true };
}
const sum = (list: TableUndoResult[]): TableUndoResult => list.reduce((a, b) => ({
  restored: a.restored + b.restored, removed: a.removed + b.removed, reinserted: a.reinserted + b.reinserted, kept: a.kept + b.kept,
  ...(a.table ?? b.table ? { table: a.table ?? b.table } : {}),
}), { restored: 0, removed: 0, reinserted: 0, kept: 0 });

/** Take back the changes one card stands for (one reply, one table). `library` opens the online library again. */
export function undoChanges(
  sessionId: string, ids: string[], library?: (ref: OnlineVaultRef) => Promise<AmadeusNotes | null | undefined>,
  only: {
    /** Which added rows may be taken out again. */
    mayRemove?: (rowId: string) => boolean;
    /** Where the table is now, by its id, for changes whose table may have been renamed since. */
    find?: (src: TableSource, tableId: string, last: string) => Promise<{ rel: string } | 'gone' | 'unread'>;
    /** The user agreed to what this stands for (UndoReply). */
    confirm?: string;
  } = {},
): Promise<UndoReply> {
  return oneAtATime(`undo:${sessionId}`, async () => {
    // Later calls first; two calls in the same millisecond keep the order the message has them in.
    const order = new Map(ids.map((id, i) => [id, i]));
    const all = await Promise.all([...new Set(ids)].map((id) => findJournal(sessionId, id)));
    if (!all.length || all.some((j) => !j)) return { ok: false, reason: 'not_found' };
    const list = (all as TableJournal[]).sort((a, b) => b.at - a.at || order.get(b.id)! - order.get(a.id)!);
    const [first] = list;
    const { mayRemove, find, confirm } = only;
    const same = (j: TableJournal): boolean => (find && first.tableId ? j.tableId === first.tableId : j.db === first.db) && JSON.stringify(j.source) === JSON.stringify(first.source);
    if (!list.every(same)) return { ok: false, reason: 'not_found' };
    const open = list.filter((j) => !j.undone);
    if (!open.length) return { ok: true, result: sum(list.map((j) => j.undone!)) };
    let src: TableSource;
    if (first.source.kind === 'local') src = first.source;
    else {
      const notes = await library?.(first.source.ref).catch(() => null);
      if (!notes) return { ok: false, reason: 'unavailable' };
      src = { kind: 'online', ref: first.source.ref, notes };
    }
    let at = first.db;
    if (find && first.tableId) {
      const now = await find(src, first.tableId, list[0]!.db);
      if (typeof now === 'string') return { ok: false, reason: now === 'gone' ? 'table_gone' : 'table_unread' };
      at = now.rel;
    }
    const made = open.find((j) => j.created), rows = open.filter((j) => !j.created);
    const done = new Set(list.map((j) => j.id));
    const laterOf = async (strict = false): Promise<TableJournal[]> => (await allJournals(sessionId, strict).catch((e) => { if (strict) throw e; return [] as TableJournal[]; })).filter((j) => !j.undone && !done.has(j.id) && same(j) && j.at >= open[open.length - 1].at).sort((a, b) => a.at - b.at);
    // The table itself goes only when nothing else of the agent's is left in it.
    if (made && !rows.length && (await laterOf(true)).length) return { ok: false, reason: 'later_changes' };
    // Two changes of the same setting: only the newer one can be taken back cleanly while both stand.
    if (open.some((j) => j.setup) && (await laterOf(true)).some((l) => l.setup && open.some((j) => j.setup && j.at <= l.at && setupsMeet(j.setup, l.setup!)))) return { ok: false, reason: 'later_changes' };
    const opsOf = (j: TableJournal): TableJournal['ops'] => (mayRemove ? { ...j.ops, added: j.ops.added.filter((r) => mayRemove(r.id)) } : j.ops);
    let result: TableUndoResult = { restored: 0, removed: 0, reinserted: 0, kept: 0 };
    let replaced = false;
    let undone: DbFile | undefined;
    const takeBack = (db: DbFile): ReturnType<typeof undoParts> => undoParts(db, rows.flatMap((j) => partsOf(j, opsOf(j))));
    // Taking back rows alone never asks, also where it would show a row to visitors again: writing rows does not ask either.
    const setup = rows.some((j) => j.setup || j.carried?.some((p) => p.setup));
    let ask: Exposures | undefined;
    // A yes holds for these changes of this table only.
    const tokenOf = (x: Exposures): string => createHash('sha256').update(JSON.stringify([x.token, first.source, at, first.tableId, rows.map((j) => j.id)])).digest('hex');
    const attempt = async (): Promise<void> => {
      const facts = new Map<string, PublishInfo>();
      const outside = (db: DbFile): Exposures => { const then = structuredClone(db); takeBack(then); return exposures(db, then, at, new Date(), facts); };
      if (setup) {
        const { db } = await readTable(src, at);
        if (!first.tableId || db.tableId === first.tableId) await Promise.all(outside(db).missing.map(async (id) => { facts.set(id, await publishInfo(src, at, id)); }));
      }
      let ran = false;
      await changeTable(src, at, (db) => {
        // Again after a conflict: someone else wrote in between, so the views are looked up again as well.
        if (setup && ran) throw new StaleUndoError();
        ran = true;
        replaced = !!first.tableId && db.tableId !== first.tableId;
        if (replaced) return false;
        const now = setup ? outside(db) : undefined;
        // Filled in since the lookup, and in a view that was not looked up.
        if (now?.missing.length) throw new StaleUndoError();
        ask = now?.list.length && tokenOf(now) !== confirm ? now : undefined;
        if (ask) return false;
        const { changed, ...counts } = takeBack(db);
        result = counts;
        undone = db;
        return changed;
        // A save whose answer was lost went through if this is the same table, nothing is left to take back, and nothing more
        // had to be left alone than when it was sent.
      }, undefined, undefined, (db) => { if (first.tableId && db.tableId !== first.tableId) return false; const left = takeBack(db); return !left.changed && left.kept <= result.kept; });
    };
    try {
      for (let left = 2; rows.length; left--) {
        try { await attempt(); break; } catch (e) {
          if (!(e instanceof StaleUndoError)) throw e;
          if (!left) throw new Error('The table keeps changing, so nothing was written. Try again in a moment.');
        }
      }
    } catch (e) {
      if (e instanceof TableGoneError) return { ok: false, reason: 'table_gone' };
      throw e;
    }
    if (ask) return { ok: false, reason: 'needs_confirm', confirm: tokenOf(ask), exposes: ask.list };
    if (replaced) return { ok: false, reason: 'table_replaced' };
    // Undo may be tried again for the table alone when what stopped it can pass.
    let retry = false;
    if (made) {
      let gone: 'removed' | 'changed' | 'table_replaced' | 'later' | 'failed' = 'failed';
      try { gone = (await laterOf(true)).length ? 'later' : await removeUntouched(src, at, made.created!); } catch (e) {
        // The rows are taken back by now: say so, and keep the table.
        if (!rows.length) { if (e instanceof TableGoneError) return { ok: false, reason: 'table_gone' }; throw e; }
        console.warn('[tables] could not remove a new table:', e instanceof Error ? e.message : e);
      }
      if (!rows.length && gone !== 'removed') return { ok: false, reason: gone === 'table_replaced' ? gone : gone === 'later' ? 'later_changes' : 'table_changed' };
      retry = gone === 'later' || gone === 'failed';
      result = { ...result, table: gone === 'removed' ? 'removed' : retry ? 'failed' : 'kept' };
    }
    // A later change of the agent may sit on top of these: it now starts from what was there before them, so taking that
    // one back too leaves nothing of the agent's behind.
    const later = await laterOf();
    let carried = true;
    const structural = (j: TableJournal): boolean => !!j.setup || !!j.carried;
    for (const l of undone ? later : []) {
      const under = rows.filter((j) => j.at <= l.at).map((j) => {
        if (!structural(l) && !structural(j)) return foldInto(l.ops, j.ops, undone!.columns);
        const rest = partsOf(j).flatMap((p) => leftover(undone!, p) ?? []);
        if (!rest.length) return false;
        l.v = 3; l.carried = [...(l.carried ?? []), ...rest];
        return true;
      });
      if (under.some(Boolean)) await saveJournal(sessionId, l).catch((e) => { carried = false; console.warn('[tables] could not update a later undo record:', e instanceof Error ? e.message : e); });
    }
    // The table is already back. If this note cannot be saved the card offers undo again; that pass compares cell by cell too.
    // The same when a later record could not be told what is left: undo is offered again and passes it on then.
    const when = Date.now();
    if (!carried) return { ok: true, result };
    for (const [i, j] of open.filter((x) => !(retry && x === made)).entries()) {
      await saveJournal(sessionId, { ...j, undone: { at: when, ...(i === 0 ? result : { restored: 0, removed: 0, reinserted: 0, kept: 0 }) } })
        .catch((e) => console.warn('[tables] could not record the undo:', e instanceof Error ? e.message : e));
    }
    return { ok: true, result };
  });
}

/** Reopen the library a journal entry was written to, with the account signed in now. */
export const libraryOpener = (brain: AmadeusBrain | undefined) => (ref: OnlineVaultRef): Promise<AmadeusNotes | null | undefined> =>
  brain?.accountNamespace?.() === ref.account && brain.library ? brain.library(ref, ref.account) : Promise.resolve(null);
