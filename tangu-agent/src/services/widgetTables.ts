/**
 * Widgets that record into one of the user's tables: finding the table a link points at, making and changing the link, and
 * moving a card's own records into the table. Rows written for the agent go through tools/builtin/widgetTable.ts, which uses the
 * writer of the table tools; the move below is started by the user on the card and uses the same journal and undo.
 *
 * Moving is safe to break off and repeat: a record's row id in the table is computed from the widget, the record and the table,
 * so a row that is already there is recognised. A record is marked as moved only after the table was read again and has the row.
 * Undo takes the marks off first. The original is purged 30 days after the mark (widgetStore.purgeExpiredWidgets), so at every
 * point at least one copy is safe.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CellValue, DbColumn, DbFile } from '../contracts/db/types.js';
import { documentRecordFields } from '../contracts/intelligentUiExpr.js';
import { readUIDocument } from '../contracts/intelligentUi.js';
import { columnFor, matchFields, type WidgetTableLink } from '../contracts/widgetLink.js';
import type { TableChange, TableUndoResult } from '../contracts/tableChange.js';
import type { AmadeusNotes } from '../seams/cloudBrain.js';
import type { OnlineVaultRef } from '../core/amadeusVault.js';
import { applyTableAction, changeLanded, describeOps, emptyOps, touchedRows, type TableOps } from './tableChanges.js';
import { allJournals, changeTable, changesStatus, dropJournal, isTable, listDbFiles, newChangeId, oneAtATime, readLinked, readTable, saveJournal, storedSource, TableGoneError, UnconfirmedWriteError, undoChanges, type TableSource, type UndoReply } from './tableStore.js';
import { savedViews, TableInputError } from './tableQuery.js';
import { changeWidgetData, readWidgetContent, readWidgetData, WidgetError, type WidgetInfo, type WidgetRecord } from './widgetStore.js';

export type LinkedTable =
  | { status: 'ok'; src: TableSource; rel: string; db: DbFile }
  /** It is in the vault's trash. Only said with that proof. */
  | { status: 'gone' }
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
    try { const db = await at(rel); if (db) hits.push({ rel, db }); } catch { unsure = true; }
  }
  // Two files with this id (someone copied the table) and neither where the link says: not ours to pick.
  if (hits.length === 1) return { status: 'ok', src, ...hits[0]! };
  if (hits.length) return { status: 'unread' };
  if (src.kind === 'local' && await inTrash(src.root, link.t)) return { status: 'gone' };
  if (unsure) return { status: 'unread' };
  return link.vaultName && link.vaultName !== vaultNameOf(src) ? { status: 'elsewhere' } : { status: 'unread' };
}
/** A trashed table keeps its content, so its id proves it. A folder in the trash is looked through too. */
async function inTrash(root: string, tableId: string): Promise<boolean> {
  const has = async (dir: string, depth: number): Promise<boolean> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 6 && await has(abs, depth + 1)) return true; continue; }
      if (!e.isFile() || e.name.startsWith('.meta.json')) continue;
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || stat.size > 20 * 1024 * 1024) continue;
      const text = await fs.readFile(abs, 'utf8').catch(() => '');
      if (!text.includes(tableId)) continue;
      try { const db = JSON.parse(text) as DbFile; if (isTable(db) && db.tableId === tableId) return true; } catch { /* not a table */ }
    }
    return false;
  };
  return has(path.join(root, '.trash'), 0);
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
  const { fields, unmatched } = matchFields(db, widgetFields(w), opts.fields, data.link?.fields);
  if (unmatched.length && opts.strict) throw new FieldsError(unmatched, db.columns);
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
export const keepRecords = (w: WidgetInfo): Promise<void> => changeWidgetData(w, ({ link }) => (link && !link.keep ? { link: { ...link, keep: true } } : false));

// ── Moving the card's own records ──────────────────────────────────────────

export const moveJournalKey = (widgetId: string): string => `widget-${widgetId}`;
const rowIdFor = (widgetId: string, recordId: string, tableId: string): string => `w${createHash('sha256').update(`${widgetId}\n${recordId}\n${tableId}`).digest('hex').slice(0, 15)}`;
const empty = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
/** Nothing a table would store: it keeps an unticked box as no value. */
const blank = (v: CellValue | undefined): boolean => v === false || empty(v);

export interface MovePlan {
  /** Records still in the card. */
  records: number;
  fields: Array<{ f: string; /** column id, null = no column: this field stays behind */ c: string | null }>;
  /** Columns of the table that nothing goes into. */
  empty: string[];
  /** Records that cannot go: a value does not fit its column. Named with the field and one example. */
  unfit: { n: number; field: string; column: string } | null;
  columns: Array<{ id: string; name: string; type: string }>;
}
export type FieldChoice = Record<string, string | null>;

function choose(db: DbFile, link: WidgetTableLink, rows: WidgetRecord[], choice: FieldChoice): Array<{ f: string; c: DbColumn | null }> {
  const fields = [...new Set(rows.flatMap((r) => Object.keys(r.cells).filter((k) => !blank(r.cells[k]))))];
  const auto = matchFields(db, fields, {}, link.fields).fields;
  return fields.map((f) => {
    if (Object.hasOwn(choice, f)) return { f, c: choice[f] === null ? null : columnFor(db, choice[f]!) };
    const c = link.fields.find((x) => x.f === f)?.c ?? auto.find((x) => x.f === f)?.c;
    return { f, c: db.columns.find((x) => x.id === c) ?? null };
  });
}
interface Copied { ops: TableOps; ids: string[]; sent: WidgetRecord[]; /** Already in the table with other values: the original is kept for good. */ differs: Set<string>; unfit: Array<{ r: WidgetRecord; field: string; column: string }> }
/** Add the records to `db` in place, one by one: a record that does not fit is left out whole. */
function copyRecords(db: DbFile, rows: WidgetRecord[], map: ReturnType<typeof choose>, links: Awaited<ReturnType<typeof readLinked>>, rel: string, id: (r: WidgetRecord) => string): Copied {
  const out: Copied = { ops: emptyOps(), ids: [], sent: [], differs: new Set(), unfit: [] };
  const seen = new Map(db.rows.map((r) => [r.id, r]));
  const same = (a: unknown, b: unknown): boolean => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
  for (const r of rows) {
    const cells = Object.fromEntries(map.filter((m) => m.c && !blank(r.cells[m.f])).map((m) => [m.c!.id, r.cells[m.f]]));
    if (!Object.keys(cells).length) continue; // nothing to move: it stays in the card
    const there = seen.get(id(r));
    if (there) {
      out.ids.push(id(r)); out.sent.push(r);
      if (Object.entries(cells).some(([c, v]) => !same(there.cells[c], v))) out.differs.add(r.id);
      continue;
    }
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

function needLink(w: WidgetInfo): { link: WidgetTableLink; rows: WidgetRecord[] } {
  const { link, rows } = readWidgetData(w);
  if (!link) throw new WidgetError('this widget is not linked to a table');
  return { link, rows };
}
export class LinkedTableError extends Error { constructor(readonly status: Exclude<LinkedTable['status'], 'ok'>) { super(`The table cannot be used right now (${status}).`); } }
async function needTable(src: TableSource | null, link: WidgetTableLink): Promise<Extract<LinkedTable, { status: 'ok' }>> {
  const t = await findLinkedTable(src, link);
  if (t.status !== 'ok') throw new LinkedTableError(t.status);
  return t;
}

/** What moving would do, without writing anything. */
export async function planMove(w: WidgetInfo, source: TableSource | null, choice: FieldChoice = {}): Promise<MovePlan> {
  const { link, rows } = needLink(w);
  const { src, rel, db } = await needTable(source, link);
  const map = choose(db, link, rows, choice);
  const used = new Set(map.map((m) => m.c?.id));
  const { unfit } = copyRecords(structuredClone(db), rows, map, await readLinked(src, db), rel, (r) => rowIdFor(w.manifest.id, r.id, link.t));
  const writable = db.columns.filter((c) => !['formula', 'lookup', 'autonumber', 'created', 'updated', 'page'].includes(c.type));
  return {
    records: rows.length, fields: map.map((m) => ({ f: m.f, c: m.c?.id ?? null })),
    empty: writable.filter((c) => !used.has(c.id)).map((c) => c.name),
    unfit: unfit.length ? { n: unfit.length, field: unfit[0]!.field, column: unfit[0]!.column } : null,
    columns: writable.map((c) => ({ id: c.id, name: c.name, type: c.type })),
  };
}

export interface MoveResult { moved: number; /** Records still in the card. */ left: number; changes: TableChange[] }

export function moveRecords(w: WidgetInfo, source: TableSource | null, choice: FieldChoice = {}): Promise<MoveResult> {
  const id = w.manifest.id, session = moveJournalKey(id);
  return oneAtATime(`move:${id}`, async () => {
    const { link, rows } = needLink(w);
    const { src, rel, db: first } = await needTable(source, link);
    const map = choose(first, link, rows, choice);
    const twice = map.filter((m) => m.c && map.some((x) => x !== m && x.c?.id === m.c!.id)).map((m) => m.c!.name);
    if (twice.length) throw new TableInputError('Two fields go into the same column.', { column: twice[0] });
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
    const now = new Set((await readTable(src, rel)).db.rows.map((r) => r.id));
    if (!done.ids.every((x) => now.has(x))) throw new Error('The table does not have all of the rows yet, so the records also stay in the card. Moving again adds only what is missing.');
    const dropped = new Set(map.filter((m) => !m.c).map((m) => m.f));
    const sent = new Map(done.sent.map((r) => [r.id, JSON.stringify(r.cells)]));
    // An earlier try may have been cut off after its rows were in the table: undo has to cover those too.
    const mine = new Set(done.ids);
    const journals = (await allJournals(session)).filter((j) => !j.undone && j.change && j.tableId === link.t && j.ops.added.some((x) => mine.has(x.id))).sort((a, b) => a.at - b.at);
    const ids = journals.map((j) => j.id);
    const at = new Date().toISOString();
    let moved = 0;
    await changeWidgetData(w, (cur) => {
      if (cur.link?.t !== link.t) return false; // switched meanwhile: the records stay the card's own
      moved = 0;
      for (const r of cur.rows) {
        if (r.moved || sent.get(r.id) !== JSON.stringify(r.cells)) continue; // changed since it was copied
        const partial = done.differs.has(r.id) || Object.keys(r.cells).some((f) => dropped.has(f) && !empty(r.cells[f]));
        r.moved = { t: link.t, at, ...(partial ? { partial: true as const } : {}) };
        moved++;
      }
      const fields = [...cur.link.fields, ...map.filter((m) => m.c && !cur.link!.fields.some((x) => x.f === m.f)).map((m) => ({ f: m.f, c: m.c!.id, n: m.c!.name }))];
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
export function undoMove(w: WidgetInfo, library?: (ref: OnlineVaultRef) => Promise<AmadeusNotes | null | undefined>): Promise<UndoReply> {
  return oneAtATime(`move:${w.manifest.id}`, async () => {
    const { link } = needLink(w);
    const session = moveJournalKey(w.manifest.id);
    const ids = link.move?.ids ?? [];
    if (!ids.length || !(await changesStatus(session, ids)).known) return { ok: false, reason: 'not_found' };
    const rows = new Set((await allJournals(session)).filter((j) => ids.includes(j.id)).flatMap((j) => j.ops.added.map((x) => x.id)));
    // Marks first. Stopped right here, a record is in both places and moving again recognises it; the other way round the
    // table would lose the rows while the originals still count as moved, and be purged.
    await changeWidgetData(w, ({ link: cur, rows: records }) => {
      for (const r of records) if (r.moved && rows.has(rowIdFor(w.manifest.id, r.id, r.moved.t))) delete r.moved;
      return { link: cur && { ...cur, keep: true } };
    });
    return undoChanges(session, ids, library);
  });
}
