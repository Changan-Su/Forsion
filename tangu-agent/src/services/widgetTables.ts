/**
 * Widgets that record into one of the user's tables: finding the table a link points at, making and changing the link, and
 * moving a card's own records into the table. Rows written for the agent go through tools/builtin/widgetTable.ts, which uses the
 * writer of the table tools; the move below is started by the user on the card and uses the same journal and undo.
 *
 * Moving is safe to break off and repeat: a record's row id in the table is computed from the widget, the record and the table,
 * so a row that is already there is recognised. A record is marked as moved only after the table was read again and its row holds
 * what the record holds; one whose row says something else stays in the card.
 * Undo takes the marks off first. The originals are kept as long as the widget is: the row is in another file that syncs on its
 * own, so nothing here could prove that it still exists when an original is removed. They go when the widget is deleted and its
 * 30 days are over, like every record of a widget (widgetStore.purgeExpiredWidgets).
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CellValue, DbColumn, DbFile, DbRow } from '../contracts/db/types.js';
import { documentRecordFields } from '../contracts/intelligentUiExpr.js';
import { readUIDocument } from '../contracts/intelligentUi.js';
import { columnFor, matchFields, parseWidgetLink, type MovedMark, type WidgetTableLink } from '../contracts/widgetLink.js';
import type { TableChange, TableUndoResult } from '../contracts/tableChange.js';
import type { AmadeusNotes } from '../seams/cloudBrain.js';
import type { OnlineVaultRef } from '../core/amadeusVault.js';
import { applyTableAction, changeLanded, describeOps, emptyOps, touchedRows, type TableOps } from './tableChanges.js';
import { allJournals, changeTable, changesStatus, dropJournal, isTable, listDbFiles, newChangeId, oneAtATime, readLinked, readTable, saveJournal, storedSource, TableGoneError, UnconfirmedWriteError, undoChanges, type TableSource, type UndoReply } from './tableStore.js';
import { savedViews, TableInputError } from './tableQuery.js';
import { changeWidgetData, readWidgetContent, readWidgetData, roomForMarks, WidgetError, type WidgetInfo, type WidgetRecord } from './widgetStore.js';

export type LinkedTable =
  | { status: 'ok'; src: TableSource; rel: string; db: DbFile }
  /** It is in the vault's trash. Only said with that proof. */
  | { status: 'gone'; /** entry of the trash that holds it */ trash: string }
  /** Not in the vault that is open, and the link names another one. */
  | { status: 'elsewhere' }
  /** Not found, not synced yet, or some files could not be read. */
  | { status: 'unread' };

const vaultNameOf = (src: TableSource): string => (src.kind === 'local' ? path.basename(src.root) : src.ref.name);

/** The table a link points at, by its id. Where it was last seen is only tried first. */
export async function findLinkedTable(src: TableSource | null, link: WidgetTableLink): Promise<LinkedTable> {
  if (!src) return { status: 'unread' };
  if (link.vault && src.kind === 'online' && src.ref.vaultId !== link.vault) return { status: 'elsewhere' };
  const at = async (rel: string): Promise<DbFile | null> => { const { db } = await readTable(src, rel); return db.tableId === link.t ? db : null; };
  const hint = await at(link.db).catch(() => null);
  if (hint) return { status: 'ok', src, rel: link.db, db: hint };
  let files: Awaited<ReturnType<typeof listDbFiles>>;
  try { files = await listDbFiles(src); } catch { return { status: 'unread' }; }
  let unsure = files.unreadable.length > 0;
  const hits: Array<{ rel: string; db: DbFile }> = [];
  for (const rel of files.paths) {
    try { const db = await at(rel); if (db) hits.push({ rel, db }); } catch { unsure ||= !(await surelyOther(src, rel, link.t)); }
  }
  // Two files with this id (someone copied the table) and neither where the link says: not ours to pick.
  if (hits.length === 1) return { status: 'ok', src, ...hits[0]! };
  if (hits.length) return { status: 'unread' };
  // A copy in the trash proves nothing while a file that may be the table itself cannot be read.
  if (unsure) return { status: 'unread' };
  const trash = src.kind === 'local' ? await inTrash(src.root, link.t) : null;
  if (trash) return { status: 'gone', trash };
  return link.vaultName && link.vaultName !== vaultNameOf(src) ? { status: 'elsewhere' } : { status: 'unread' };
}
/** Not a table, or a broken one: its text still tells whether the id is in it. */
const surelyOther = async (src: TableSource, rel: string, tableId: string): Promise<boolean> =>
  src.kind === 'local' && fs.readFile(path.join(src.root, rel), 'utf8').then((text) => text.length > 0 && !text.includes(tableId), () => false);
/** The trash entry that holds this table. A trashed table keeps its content, so its id proves it. A folder in the trash is looked through too. */
async function inTrash(root: string, tableId: string): Promise<string | null> {
  const has = async (abs: string, depth: number): Promise<boolean> => {
    const stat = await fs.lstat(abs).catch(() => null);
    if (stat?.isDirectory()) {
      if (depth > 6) return false;
      for (const e of await fs.readdir(abs).catch(() => [] as string[])) if (await has(path.join(abs, e), depth + 1)) return true;
      return false;
    }
    if (!stat?.isFile() || path.basename(abs).startsWith('.meta.json') || stat.size > 20 * 1024 * 1024) return false;
    const text = await fs.readFile(abs, 'utf8').catch(() => '');
    if (!text.includes(tableId)) return false;
    try { const db = JSON.parse(text) as DbFile; return isTable(db) && db.tableId === tableId; } catch { return false; }
  };
  const trash = path.join(root, '.trash');
  for (const e of await fs.readdir(trash).catch(() => [] as string[])) if (await has(path.join(trash, e), 1)) return e;
  return null;
}

/** Fields this card records or reads: what its document uses, and what its own records hold. */
export function widgetFields(w: WidgetInfo): string[] {
  let used: string[] = [];
  if (w.manifest.entry === 'widget.json') { try { used = documentRecordFields(readUIDocument(JSON.parse(readWidgetContent(w)))); } catch { /* an unreadable card is reported where it is drawn */ } }
  const data = readWidgetData(w);
  const held = new Set(data.rows.flatMap((r) => Object.keys(r.cells)));
  return [...new Set([...used, ...held])];
}

export class FieldsError extends Error {
  constructor(readonly unmatched: string[], readonly columns: DbColumn[]) { super('Some fields have no matching column.'); }
}

/** Which saved view: by id or name; none given = the first one. */
function pickView(db: DbFile, ref: string | undefined): { view?: string; viewName?: string } {
  const views = savedViews(db).filter((v) => !v.combined);
  if (!ref) return views[0] ? { view: views[0].id, viewName: String(views[0].name ?? '') } : {};
  const low = ref.trim().toLowerCase();
  const hits = views.filter((v) => v.id === ref);
  const named = hits.length ? hits : views.filter((v) => String(v.name ?? '').trim().toLowerCase() === low);
  if (named.length !== 1) throw new TableInputError(named.length ? 'Several views share that name; use the view id.' : 'This table has no such view.', { asked: ref, views: views.map((v) => ({ id: v.id, name: v.name })) });
  return { view: named[0]!.id, viewName: String(named[0]!.name ?? '') };
}

/**
 * Link the widget to the table at `rel`. A table without an id gets one. `strict`: fields without a column are an error
 * (the agent is told and can name them); otherwise the card shows them as not matched yet.
 */
export async function linkWidget(w: WidgetInfo, src: TableSource, rel: string, opts: { view?: string; fields?: Record<string, string>; strict?: boolean; before?: () => Promise<void> } = {}): Promise<{ link: WidgetTableLink; own: number; unmatched: string[] }> {
  if (w.manifest.deletedAt) throw new WidgetError(`widget "${w.manifest.name}" is deleted; restore it first`);
  if (w.manifest.entry !== 'widget.json') throw new WidgetError('only a native widget (made with intelligent_ui) can record into a table; an HTML widget cannot');
  const { db } = await readTable(src, rel);
  if (db.source) throw new TableInputError('The rows of this table are notes, so a widget cannot record into it.');
  const view = pickView(db, opts.view);
  const data = readWidgetData(w);
  for (const [f, c] of Object.entries(opts.fields ?? {})) if (!columnFor(db, c)) throw new TableInputError('There is no such column.', { field: f, asked: c, columns: db.columns.map((x) => ({ id: x.id, name: x.name, type: x.type })) });
  // Column ids mean something only inside the same table.
  const before = data.link && data.link.t !== db.tableId ? data.link.fields.map((x) => ({ ...x, c: '' })) : data.link?.fields;
  const { fields, unmatched, gone } = matchFields(db, widgetFields(w), opts.fields, before);
  if (unmatched.length + gone.length && opts.strict) throw new FieldsError([...unmatched, ...gone], db.columns);
  let t = db.tableId;
  if (!t) {
    const id = randomUUID();
    await changeTable(src, rel, (cur) => { if (cur.tableId) return false; cur.tableId = id; return true; });
    t = (await readTable(src, rel)).db.tableId;
    if (!t) throw new Error('The table could not be given an id, so the widget was not linked.');
  }
  const link: WidgetTableLink = {
    v: 1, t, db: rel, name: String(db.name || path.posix.basename(rel).replace(/\.db$/i, '')), vaultName: vaultNameOf(src),
    ...(src.kind === 'online' ? { vault: src.ref.vaultId } : {}), ...view, fields, at: new Date().toISOString(),
  };
  if (!parseWidgetLink(link)) throw new TableInputError('This table cannot be linked: its id, its path or a field name is too long.');
  // Same table again (another view, another column): what the user decided about the old records stays decided.
  await changeWidgetData(w, (cur) => ({ link: cur.link?.t === t ? { ...link, ...(cur.link.keep ? { keep: true as const } : {}), ...(cur.link.move ? { move: cur.link.move } : {}) } : link }));
  return { link, own: readWidgetData(w).rows.length, unmatched };
}

/** Back to recording in the card. Originals of moved records count as the card's own again; the rows in the table stay. */
export async function unlinkWidget(w: WidgetInfo): Promise<boolean> {
  let was = false;
  await changeWidgetData(w, ({ link, rows }) => {
    if (!link) return false;
    was = true;
    for (const r of rows) delete r.moved;
    return { link: null };
  });
  return was;
}
export const keepRecords = (w: WidgetInfo, expect: LinkExpect = {}): Promise<void> => changeWidgetData(w, ({ link }) => (link && !link.keep && (!expect.t || expect.t === link.t) ? { link: { ...link, keep: true } } : false));

// ── Moving the card's own records ──────────────────────────────────────────

export const moveJournalKey = (widgetId: string): string => `widget-${widgetId}`;
const rowIdFor = (widgetId: string, recordId: string, tableId: string): string => `w${createHash('sha256').update(`${widgetId}\n${recordId}\n${tableId}`).digest('hex').slice(0, 15)}`;
const empty = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

export interface MovePlan {
  /** Records still in the card. */
  records: number;
  fields: Array<{ f: string; /** column id, null = no column: this field stays behind */ c: string | null }>;
  /** Columns of the table that nothing goes into. */
  empty: string[];
  /** Records that cannot go: a value does not fit its column. Named with the field and one example. */
  unfit: { n: number; field: string; column: string } | null;
  /** Records whose row is already in the table (an earlier try) but holds something else now: neither is written over. */
  differ: number;
  /** Records with nothing in the fields that have a column. */
  bare: number;
  columns: Array<{ id: string; name: string; type: string }>;
}
export type FieldChoice = Record<string, string | null>;

function choose(db: DbFile, link: WidgetTableLink, rows: WidgetRecord[], choice: FieldChoice): Array<{ f: string; c: DbColumn | null }> {
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r.cells).filter((k) => !empty(r.cells[k]))))];
  const auto = matchFields(db, fields, {}, link.fields).fields;
  return fields.map((f) => {
    if (Object.hasOwn(choice, f)) return { f, c: choice[f] === null ? null : columnFor(db, choice[f]!) };
    const c = link.fields.find((x) => x.f === f)?.c ?? auto.find((x) => x.f === f)?.c;
    return { f, c: db.columns.find((x) => x.id === c) ?? null };
  });
}
/** Whether the row says what these cells would say once written: the writer turns text into numbers, options and so on. */
function holds(db: DbFile, row: DbRow, cells: Record<string, CellValue | undefined>, links: Awaited<ReturnType<typeof readLinked>>, rel: string): boolean {
  try {
    const [want] = applyTableAction({ ...db, columns: structuredClone(db.columns), rows: [] }, { action: 'add', rows: [cells], ids: [row.id], newOptions: true }, links, rel).ops.added;
    const key = (v: CellValue | undefined): string => JSON.stringify(v === false ? null : v ?? null);
    return !!want && Object.keys(cells).every((c) => key(want.cells[c]) === key(row.cells[c]));
  } catch (e) { if (e instanceof TableInputError) return false; throw e; }
}
interface Copied { ops: TableOps; ids: string[]; sent: WidgetRecord[]; unfit: Array<{ r: WidgetRecord; field: string; column: string }>; differ: WidgetRecord[]; bare: number }
/** Add the records to `db` in place, one by one: a record that does not fit is left out whole. */
function copyRecords(db: DbFile, rows: WidgetRecord[], map: ReturnType<typeof choose>, links: Awaited<ReturnType<typeof readLinked>>, rel: string, id: (r: WidgetRecord) => string): Copied {
  const out: Copied = { ops: emptyOps(), ids: [], sent: [], unfit: [], differ: [], bare: 0 };
  const seen = new Map(db.rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const cells = Object.fromEntries(map.filter((m) => m.c && !empty(r.cells[m.f])).map((m) => [m.c!.id, r.cells[m.f]]));
    if (!Object.keys(cells).length) { out.bare++; continue; } // nothing to move: it stays in the card
    const there = seen.get(id(r)); // from an earlier try: never written over
    if (there) { if (holds(db, there, cells, links, rel)) { out.ids.push(id(r)); out.sent.push(r); } else out.differ.push(r); continue; }
    const options = db.columns.map((c) => c.options);
    try {
      const { ops } = applyTableAction(db, { action: 'add', rows: [cells], ids: [id(r)], newOptions: true }, links, rel);
      out.ops.added.push(...ops.added);
      for (const o of ops.options) { const e = out.ops.options.find((x) => x.col === o.col); if (e) e.values.push(...o.values); else out.ops.options.push(o); }
      out.ids.push(id(r)); out.sent.push(r);
    } catch (e) {
      if (!(e instanceof TableInputError)) throw e;
      db.columns.forEach((c, i) => { if (options[i]) c.options = options[i]; else delete c.options; });
      const column = String(e.data?.column ?? '');
      out.unfit.push({ r, field: map.find((m) => m.c?.name === column)?.f ?? '', column });
    }
  }
  return out;
}

/** `expect` = the table (and the move) the user was looking at when they clicked. */
export interface LinkExpect { t?: string; at?: string }
export class LinkChangedError extends Error { constructor() { super('The table this widget records into changed meanwhile, so nothing was done.'); } }
function needLink(w: WidgetInfo, expect: LinkExpect = {}): { link: WidgetTableLink; rows: WidgetRecord[] } {
  const { link, rows } = readWidgetData(w);
  if (!link) throw new WidgetError('this widget is not linked to a table');
  if ((expect.t !== undefined && expect.t !== link.t) || (expect.at !== undefined && expect.at !== link.move?.at)) throw new LinkChangedError();
  return { link, rows };
}
export class LinkedTableError extends Error { constructor(readonly status: Exclude<LinkedTable['status'], 'ok'>, readonly trash?: string) { super(`The table cannot be used right now (${status}).`); } }
async function needTable(src: TableSource | null, link: WidgetTableLink): Promise<Extract<LinkedTable, { status: 'ok' }>> {
  const t = await findLinkedTable(src, link);
  if (t.status !== 'ok') throw new LinkedTableError(t.status, t.status === 'gone' ? t.trash : undefined);
  return t;
}

/** What moving would do, without writing anything. */
export async function planMove(w: WidgetInfo, source: TableSource | null, choice: FieldChoice = {}, expect?: LinkExpect): Promise<MovePlan> {
  const { link, rows } = needLink(w, expect);
  const { src, rel, db } = await needTable(source, link);
  const map = choose(db, link, rows, choice);
  const used = new Set(map.map((m) => m.c?.id));
  const { unfit, differ, bare } = copyRecords(structuredClone(db), rows, map, await readLinked(src, db), rel, (r) => rowIdFor(w.manifest.id, r.id, link.t));
  const writable = db.columns.filter((c) => !['formula', 'lookup', 'autonumber', 'created', 'updated', 'page'].includes(c.type));
  return {
    records: rows.length, fields: map.map((m) => ({ f: m.f, c: m.c?.id ?? null })),
    empty: writable.filter((c) => !used.has(c.id)).map((c) => c.name),
    unfit: unfit.length ? { n: unfit.length, field: unfit[0]!.field, column: unfit[0]!.column } : null,
    differ: differ.length, bare,
    columns: writable.map((c) => ({ id: c.id, name: c.name, type: c.type })),
  };
}

export interface MoveResult { moved: number; /** Records still in the card. */ left: number; changes: TableChange[] }

export function moveRecords(w: WidgetInfo, source: TableSource | null, choice: FieldChoice = {}, expect?: LinkExpect): Promise<MoveResult> {
  const id = w.manifest.id, session = moveJournalKey(id);
  return oneAtATime(`move:${id}`, async () => {
    const { link, rows } = needLink(w, expect);
    const { src, rel, db: first } = await needTable(source, link);
    const map = choose(first, link, rows, choice);
    const twice = map.filter((m) => m.c && map.some((x) => x !== m && x.c?.id === m.c!.id)).map((m) => m.c!.name);
    if (twice.length) throw new TableInputError('Two fields go into the same column.', { column: twice[0] });
    if (!roomForMarks(w, rows.length)) throw new WidgetError('the file with the records of this widget is full, so nothing was moved');
    const links = await readLinked(src, first);
    const changeId = newChangeId();
    let copied: Copied | undefined, change: TableChange | null = null, journaled = false;
    try {
      await changeTable(src, rel, (db) => {
        change = null; // may be the second run, after a conflict
        if (db.tableId !== link.t) throw new TableGoneError();
        const before = structuredClone(db);
        copied = copyRecords(db, rows, map, links, rel, (r) => rowIdFor(id, r.id, link.t));
        if (!touchedRows(copied.ops)) return false;
        change = {
          v: 1, changeId, db: rel, ...(src.kind === 'online' ? { vault: src.ref.vaultId } : {}), name: String(db.name || first.name), tableId: link.t, ...describeOps(before, db, copied.ops, links),
          ...(copied.ops.options.length ? { newOptions: copied.ops.options.map((o) => ({ ...o, name: db.columns.find((c) => c.id === o.col)?.name ?? '' })) } : {}),
        };
        return true;
      }, async () => {
        await saveJournal(session, { v: 1, id: changeId, at: Date.now(), runId: 'move', source: storedSource(src), db: rel, tableId: link.t, rows: touchedRows(copied!.ops), ops: copied!.ops, change: change! });
        journaled = true;
      }, undefined, (db) => changeLanded(db, copied!.ops));
    } catch (e) {
      if (journaled && !(e instanceof UnconfirmedWriteError)) await dropJournal(session, 'move', changeId).catch(() => {});
      throw e;
    }
    const done = copied!;
    // The table as it is now, not as we think we wrote it.
    const there = (await readTable(src, rel)).db;
    const now = new Set(there.tableId === link.t ? there.rows.map((r) => r.id) : []);
    if (!done.sent.length) return { moved: 0, left: rows.length, changes: [] };
    if (!done.ids.every((x) => now.has(x))) throw new Error('The table does not have all of the rows yet, so the records also stay in the card. Moving again adds only what is missing.');
    const sent = new Map(done.sent.map((r) => [r.id, JSON.stringify(r.cells)]));
    // An earlier try may have been cut off after its rows were in the table: undo has to cover those too.
    const mine = new Set(done.ids);
    const journals = (await allJournals(session)).filter((j) => !j.undone && j.change && j.tableId === link.t && j.ops.added.some((x) => mine.has(x.id))).sort((a, b) => a.at - b.at);
    const ids = journals.map((j) => j.id);
    // Without its note this move could not be taken back. The rows are there, so trying again only has to find it.
    if (journaled && !ids.includes(changeId)) throw new Error('The note for undoing this move cannot be read back right now, so the records also stay in the card. Moving again adds nothing twice.');
    const at = new Date().toISOString();
    let moved = 0;
    await changeWidgetData(w, (cur) => {
      if (cur.link?.t !== link.t) return false; // switched meanwhile: the records stay the card's own
      moved = 0;
      for (const r of cur.rows) {
        if (r.moved || sent.get(r.id) !== JSON.stringify(r.cells)) continue; // changed since it was copied
        r.moved = { t: link.t, at };
        moved++;
      }
      // Where the user sent a field is where the card reads it from now on.
      const went = map.filter((m) => m.c).map((m) => ({ f: m.f, c: m.c!.id, n: m.c!.name }));
      const fields = [...cur.link.fields.filter((x) => !went.some((y) => y.f === x.f)), ...went];
      return { link: { ...cur.link, fields, keep: true, ...(ids.length ? { move: { ids, at } } : {}) } };
    });
    return { moved, left: readWidgetData(w).rows.length, changes: journals.map((j) => j.change!) };
  });
}

/** The last move, for the change card on the widget. null = not made on this computer. */
export async function lastMove(w: WidgetInfo): Promise<{ changes: TableChange[]; undone?: TableUndoResult } | null> {
  const { link } = readWidgetData(w);
  if (!link?.move) return null;
  const session = moveJournalKey(w.manifest.id), ids = link.move.ids;
  const status = await changesStatus(session, ids);
  if (!status.known) return null;
  const changes = (await allJournals(session)).filter((j) => ids.includes(j.id) && j.change).sort((a, b) => a.at - b.at).map((j) => j.change!);
  return changes.length ? { changes, ...(status.undone ? { undone: status.undone } : {}) } : null;
}
export function undoMove(w: WidgetInfo, library?: (ref: OnlineVaultRef) => Promise<AmadeusNotes | null | undefined>, expect?: LinkExpect): Promise<UndoReply> {
  return oneAtATime(`move:${w.manifest.id}`, async () => {
    const { link } = needLink(w, expect);
    const session = moveJournalKey(w.manifest.id);
    const ids = [...new Set(link.move?.ids ?? [])];
    if (!ids.length || !(await changesStatus(session, ids)).known) return { ok: false, reason: 'not_found' };
    const journals = (await allJournals(session)).filter((j) => ids.includes(j.id));
    if (journals.length !== ids.length) return { ok: false, reason: 'not_found' }; // one could not be read just now
    const rows = new Set(journals.flatMap((j) => j.ops.added.map((x) => x.id)));
    const before = link.move!.at;
    const cleared = new Map<string, MovedMark>(), kept = new Set<string>();
    // Marks first. Stopped right here, a record is in both places and moving again recognises it; the other way round the
    // table would lose the rows while the originals still count as moved.
    await changeWidgetData(w, ({ link: cur, rows: records }) => {
      cleared.clear(); kept.clear();
      for (const r of records) {
        const row = rowIdFor(w.manifest.id, r.id, link.t);
        if (r.moved && r.moved.at !== before) continue; // went over in another move, which stays
        kept.add(row);
        if (r.moved && rows.has(row)) { cleared.set(r.id, r.moved); delete r.moved; }
      }
      return { link: cur && { ...cur, keep: true } };
    });
    // A row whose record the user has deleted from the card is the only copy: it stays in the table.
    const done = await undoChanges(session, ids, library, {
      mayRemove: (row) => kept.has(row),
      find: async (src, t, last) => { const now = await findLinkedTable(src, { ...link, t, db: last }); return now.status === 'ok' ? { rel: now.rel } : now.status === 'gone' ? 'gone' : 'unread'; },
    });
    if (!done.ok) await changeWidgetData(w, ({ link: cur, rows: records }) => { for (const r of records) { const m = cleared.get(r.id); if (m && !r.moved) r.moved = m; } return { link: cur }; });
    return done;
  });
}
