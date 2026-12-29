/**
 * Changing a table for the agent, and taking a change back cell by cell. Pure: works on the DbFile the caller just read
 * under the write lock (or from the online library with its version), so before / after values are always the ones that
 * were really in the file, never those of an earlier query.
 *
 * Undo rule: a cell goes back only if it still holds what the agent wrote. Whatever was typed over it since stays, and
 * so does everything added since. An added row is taken out only if nobody touched it; a deleted row returns to its place.
 */
import { isLinksProjection } from '../contracts/db/backlink.js';
import { renameColumnAndFormulas } from '../contracts/db/formula.js';
import { optionUsage } from '../contracts/db/options.js';
import { isRealDate, parseCalDate, splitSide } from '../contracts/db/calDate.js';
import type { CellValue, DbColumn, DbFile, DbRow, DbView } from '../contracts/db/types.js';
import { applyUndo, type UndoPatch, type UndoStep } from '../contracts/db/undo.js';
import { TABLE_CALL_MAX_ROWS, type TableColumnInfo, type TableRowEdit, type TableRowInfo, type TableRows, type TableUndoResult } from '../contracts/tableChange.js';
import { dbRowId } from './amadeusDb.js';
import { emptyTouch, stampNewRow, stampUpdatedRow } from './automationDbAction.js';
import { columnUses, optionInViews } from './tableUses.js';
import { TableInputError, baseType, computedRows, findColumn, isComputedCol, isDateish, isLinkCol, kindOf, linkIds, matchOption, noOption, resolveLink, shownCell, type LinkedTables } from './tableQuery.js';

/** A cell the change wrote. A missing `before` / `after` = the cell was not there. */
export interface CellOp { row: string; col: string; before?: CellValue; after?: CellValue; /** Written by the table itself (modified time, links to a deleted row). */ auto?: true }
export interface DeletedRow { row: DbRow; prev: string | null; next: string | null; index: number }
export interface TableOps {
  added: DbRow[];
  cells: CellOp[];
  deleted: DeletedRow[];
  options: Array<{ col: string; values: string[] }>;
}
export const emptyOps = (): TableOps => ({ added: [], cells: [], deleted: [], options: [] });
/** Rows this change touched, for the per-reply count. */
export const touchedRows = (ops: TableOps): number =>
  ops.added.length + ops.deleted.length + new Set(ops.cells.filter((c) => !c.auto).map((c) => c.row)).size;

export type TableAction =
  /** `ids`: row ids decided by the caller, one per row; a row that is already in the table under its id is left as it is. */
  | { action: 'add'; rows: Array<Record<string, unknown>>; newOptions: boolean; ids?: string[] }
  | { action: 'edit'; edits: Array<{ ids: string[]; set: Record<string, unknown> }>; newOptions: boolean }
  | { action: 'delete'; ids: string[] };

export interface Applied {
  ops: TableOps;
  /** Asked for but no longer in the table (or its id is not unique). */
  missing: string[];
  /** Rows the edit named that already held these values; added rows that were already there. */
  unchanged: string[];
}

const cellSame = (a: CellValue | undefined, b: CellValue | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isBlank = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const copy = <T,>(v: T): T => structuredClone(v);

function writable(db: DbFile, ref: string): DbColumn {
  const col = findColumn(db, ref);
  if (isComputedCol(col) || isLinksProjection(col)) throw new TableInputError('This column is computed by the app and cannot be written.', { column: col.name });
  if (['autonumber', 'created', 'updated'].includes(col.type)) throw new TableInputError('The app fills this column in by itself; it cannot be written.', { column: col.name });
  if (col.type === 'page') throw new TableInputError('This column names a note and cannot be written here.', { column: col.name });
  return col;
}

/** What the model passed → what goes in the file. `undefined` = clear the cell. Wrong input is an error, never a guess. */
function cellValue(db: DbFile, col: DbColumn, raw: unknown, links: LinkedTables, newOptions: boolean, options: TableOps['options']): CellValue | undefined {
  const bad = (what: string): never => { throw new TableInputError(what, { column: col.name, value: raw ?? null }); };
  if (raw === null || raw === undefined) return undefined;
  const scalar = typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean';
  if (!scalar && !(Array.isArray(raw) && raw.every((x) => typeof x === 'string' || typeof x === 'number'))) bad('This value has the wrong shape.');
  const list = (): string[] => [...new Set((Array.isArray(raw) ? raw.map(String) : String(raw).split(',')).map((x) => x.trim()).filter(Boolean))];
  const option = (text: string): string => {
    const hit = matchOption(col, text);
    if (hit !== undefined) return hit;
    if (!newOptions) return noOption(col, text);
    const name = text.trim();
    col.options = [...(col.options ?? []), name];
    const entry = options.find((o) => o.col === col.id);
    if (entry) entry.values.push(name); else options.push({ col: col.id, values: [name] });
    return name;
  };
  if (isLinkCol(col)) {
    // Titles may contain commas: only an array lists several rows.
    const ids = (Array.isArray(raw) ? raw.map(String) : [String(raw)]).map((x) => x.trim()).filter(Boolean).map((x) => resolveLink(col, x, links));
    if (!col.multiple && ids.length > 1) bad('This column holds one linked row.');
    return ids.length ? (col.multiple ? [...new Set(ids)] : ids[0]) : undefined;
  }
  if (col.type === 'calendarDate' || (isDateish(col) && col.type !== 'date')) {
    const text = String(raw).trim();
    if (!text) return undefined;
    const d = parseCalDate(text);
    const ok = !!d && [d.start, ...(d.end ? [d.end] : [])].every((s) => isRealDate(s)) && text.split('/').length === (d.end ? 2 : 1);
    if (!ok || Array.isArray(raw)) bad('This column takes YYYY-MM-DD or YYYY-MM-DDTHH:mm, or start/end with a slash.');
    const time = (side: string): boolean => { const t = splitSide(side).time; return !t || /^([01]\d|2[0-3]):[0-5]\d$/.test(t); };
    if (![d!.start, ...(d!.end ? [d!.end] : [])].every(time)) bad('The time must be a real one, written HH:mm.');
    if (d!.end && d!.end < d!.start.slice(0, d!.end.length)) bad('The end is before the start.');
    return text;
  }
  switch (baseType(col.type)) {
    case 'number': {
      if (Array.isArray(raw) || typeof raw === 'boolean') bad('This column needs a number.');
      if (typeof raw === 'string' && !raw.trim()) return undefined;
      const n = Number(raw);
      if (!Number.isFinite(n)) bad('This column needs a plain number, without units or separators.');
      return n;
    }
    case 'checkbox': {
      if (raw === true || raw === 'true') return true;
      if (raw === false || raw === 'false' || raw === '') return undefined; // the app stores an unticked box as no value
      return bad('This column needs true or false.');
    }
    case 'date': {
      const text = String(raw).trim();
      if (!text) return undefined;
      if (Array.isArray(raw) || !/^\d{4}-\d{2}-\d{2}$/.test(text) || !isRealDate(text)) bad('This column needs a date written as YYYY-MM-DD.');
      return text;
    }
    case 'select': {
      if (Array.isArray(raw) && raw.length > 1) bad('This column holds one option.');
      const text = Array.isArray(raw) ? String(raw[0] ?? '') : String(raw);
      return text.trim() ? option(text) : undefined;
    }
    case 'multiselect': {
      const values = [...new Set(list().map(option))];
      return values.length ? values : undefined;
    }
    default: {
      if (Array.isArray(raw)) bad('This column takes one piece of text.');
      // A plugin's own column type may store numbers or booleans; keep whatever kind the column already holds.
      const known = ['text', 'url', 'relation', 'person', 'file'].includes(col.type);
      const sample = known ? undefined : db.rows.find((r) => !isBlank(r.cells[col.id]))?.cells[col.id];
      if (sample !== undefined && typeof sample !== typeof raw) bad(`This column holds ${Array.isArray(sample) ? 'lists' : `${typeof sample} values`}; pass the same kind.`);
      return raw === '' ? undefined : typeof sample === 'number' || typeof sample === 'boolean' ? (raw as CellValue) : String(raw);
    }
  }
}

const own = (o: unknown): Array<[string, unknown]> => (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o as Record<string, unknown>) : []);

/** Reject the call before anything is read or asked: wrong shape, nothing to do, too many rows. */
export function checkAction(a: TableAction): void {
  const n = a.action === 'add' ? a.rows.length : a.action === 'edit' ? new Set(a.edits.flatMap((e) => e.ids)).size : a.ids.length;
  if (!n) throw new TableInputError(a.action === 'add' ? 'No rows given.' : 'No row ids given.');
  if (n > TABLE_CALL_MAX_ROWS) throw new TableInputError(`One call takes at most ${TABLE_CALL_MAX_ROWS} rows; split the work into batches.`);
  if (a.action === 'add' && a.rows.some((r) => !own(r).length)) throw new TableInputError('Every row needs at least one column value.');
  if (a.action === 'edit') {
    if (a.edits.some((e) => !own(e.set).length)) throw new TableInputError('Every edit needs at least one column to set.');
    const ids = a.edits.flatMap((e) => [...new Set(e.ids)]);
    if (new Set(ids).size !== ids.length) throw new TableInputError('The same row appears in two edits; put all of its cells in one.');
  }
}

/** Apply to `db` in place. Throws before changing anything the caller will save (the caller drops `db` on a throw). */
export function applyTableAction(db: DbFile, a: TableAction, links: LinkedTables, selfPath: string, now: Date = new Date()): Applied {
  checkAction(a);
  if (db.source) throw new TableInputError('The rows of this table are notes, so rows cannot be added, edited or deleted here. Change the notes instead.');
  const ops = emptyOps();
  const seen = new Map<string, number>();
  for (const r of db.rows) seen.set(r.id, (seen.get(r.id) ?? 0) + 1);
  const missing: string[] = [];
  const unchanged: string[] = [];
  const pick = (id: string): DbRow | null => {
    if (seen.get(id) !== 1) { missing.push(id); return null; } // a repeated id could hit the wrong row
    return db.rows.find((r) => r.id === id)!;
  };

  if (a.action === 'add') {
    for (const [i, input] of a.rows.entries()) {
      const given = a.ids?.[i];
      if (given !== undefined && seen.has(given)) { unchanged.push(given); continue; }
      const cells: Record<string, CellValue> = stampNewRow(db, now);
      let filled = false;
      for (const [key, raw] of own(input)) {
        const col = writable(db, key);
        const v = cellValue(db, col, raw, links, a.newOptions, ops.options);
        if (v === undefined) continue;
        cells[col.id] = v;
        filled = true;
      }
      if (!filled) throw new TableInputError('Every row needs at least one value that is not blank.');
      const row: DbRow = { id: given ?? dbRowId(), cells };
      db.rows.push(row);
      ops.added.push(copy(row));
    }
  } else if (a.action === 'edit') {
    for (const e of a.edits) {
      // Checked once per edit, not per row: a new option is added once.
      const values = own(e.set).map(([key, raw]) => { const col = writable(db, key); return { col, v: cellValue(db, col, raw, links, a.newOptions, ops.options) }; });
      if (new Set(values.map((x) => x.col.id)).size !== values.length) throw new TableInputError('The same column is set twice in one edit.');
      for (const id of new Set(e.ids)) {
        const row = pick(id);
        if (!row) continue;
        const hit = values.filter(({ col, v }) => !(kindOf(col) === 'checkbox' ? (row.cells[col.id] === true) === (v === true) : cellSame(row.cells[col.id], v)));
        if (!hit.length) { unchanged.push(id); continue; }
        for (const { col, v } of hit) {
          const before = row.cells[col.id];
          ops.cells.push({ row: id, col: col.id, ...(before === undefined ? {} : { before: copy(before) }), ...(v === undefined ? {} : { after: copy(v) }) });
          if (v === undefined) delete row.cells[col.id]; else row.cells[col.id] = copy(v);
        }
        const stamps = db.columns.filter((c) => c.type === 'updated').map((c) => ({ c, before: row.cells[c.id] }));
        stampUpdatedRow(db, row, true, now, emptyTouch());
        for (const { c, before } of stamps) if (!cellSame(before, row.cells[c.id])) ops.cells.push({ row: id, col: c.id, ...(before === undefined ? {} : { before }), after: row.cells[c.id], auto: true });
      }
    }
  } else {
    const gone = new Set<string>();
    for (const id of new Set(a.ids)) if (pick(id)) gone.add(id);
    db.rows.forEach((row, index) => {
      if (gone.has(row.id)) ops.deleted.push({ row: copy(row), prev: db.rows[index - 1]?.id ?? null, next: db.rows[index + 1]?.id ?? null, index });
    });
    db.rows = db.rows.filter((r) => !gone.has(r.id));
    // Rows that point at a deleted row of the same table (parent tasks) let go of it, as when the app deletes a row.
    const norm = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '');
    for (const col of db.columns.filter((c) => c.type === 'rowlink' && c.refDb && norm(c.refDb) === norm(selfPath))) {
      for (const row of db.rows) {
        const before = row.cells[col.id];
        const ids = linkIds(before);
        if (!ids.some((x) => gone.has(x))) continue;
        const left = ids.filter((x) => !gone.has(x));
        const after = left.length ? (Array.isArray(before) ? left : left[0]) : undefined;
        ops.cells.push({ row: row.id, col: col.id, before: copy(before), ...(after === undefined ? {} : { after }), auto: true });
        if (after === undefined) delete row.cells[col.id]; else row.cells[col.id] = after;
      }
    }
  }
  return { ops, missing: [...new Set(missing)], unchanged };
}

/** What the user said yes to: which table, what to do, and the rows or cells it touches as they were on the approval card. */
export interface ApprovedChange { table: string; action: string; seen: string[] }
export function approvedChange(db: DbFile, rel: string, action: TableAction, ops: TableOps): ApprovedChange {
  return {
    table: db.tableId ?? `path:${rel}`, action: JSON.stringify(action),
    seen: [...ops.deleted.map((d) => JSON.stringify([d.row.id, Object.entries(d.row.cells).sort(([a], [b]) => (a < b ? -1 : 1)), d.row.body ?? null])),
      ...ops.cells.filter((c) => !c.auto).map((c) => JSON.stringify([c.row, c.col, c.before ?? null]))],
  };
}
/** Still inside what was approved. Rows that are gone by now only make it smaller. */
export const withinApproved = (now: ApprovedChange, yes: ApprovedChange): boolean => {
  const seen = new Set(yes.seen);
  return now.table === yes.table && now.action === yes.action && now.seen.every((x) => seen.has(x));
};

/** Columns the app stamps by itself: a new modified time is not an edit. */
const autoCols = (columns: DbColumn[]) => (id: string): boolean => columns.find((c) => c.id === id)?.type === 'updated';
/** The row still holds exactly what was written when it was added, and nothing next to it (a page, a field of a newer app). */
const rowUntouched = (row: DbRow, added: DbRow, auto: (id: string) => boolean): boolean =>
  !row.body && Object.entries(row).every(([k, v]) => ['id', 'cells', 'body'].includes(k) || v === undefined || JSON.stringify(v) === JSON.stringify((added as unknown as Record<string, unknown>)[k])) && [...new Set([...Object.keys(row.cells), ...Object.keys(added.cells)])].every((id) => auto(id) || cellSame(row.cells[id], added.cells[id]));

/**
 * Take changes back, newest first, in place. Returns false in `changed` when the file needs no write.
 * `kept` counts a cell or row once, however many changes touched it.
 */
export const undoTableOps = (db: DbFile, newestFirst: TableOps[]): TableUndoResult & { changed: boolean } => undoParts(db, newestFirst.map((ops) => ({ ops })));

/** One stretch of what a change did, for undo: rows (`ops`), or the setup of the table line by line. `again`: left over from an
 *  older change that was taken back while a newer one sat on top of it; tried once more, and not counted. */
export interface UndoPart { ops?: TableOps; setup?: SetupPart[]; again?: true }
export interface SetupPart { line: number; patch: UndoPatch }

/** The same for changes of both kinds, newest first. */
export function undoParts(db: DbFile, newestFirst: UndoPart[]): TableUndoResult & { changed: boolean } {
  const restored = new Set<string>(), kept = new Set<string>();
  let removed = 0, reinserted = 0, changed = false, setupDone = 0, setupKept = 0;
  // Nothing can be found by id in a table that names two things alike, and half an undo is worse than none.
  if (newestFirst.some((p) => p.setup) && !idsUnique(db)) {
    const lines = newestFirst.reduce((n, p) => n + (p.again ? 0 : new Set(p.setup?.map((x) => x.line)).size + (p.ops ? touchedRows(p.ops) : 0)), 0);
    return { restored: 0, removed: 0, reinserted: 0, kept: lines, changed: false };
  }
  for (const part of newestFirst) {
    if (part.setup) {
      const r = undoSetup(db, part.setup);
      changed ||= r.changed;
      if (!part.again) { setupDone += r.done; setupKept += r.kept; }
    }
    if (part.ops) undoRows(part.ops, !part.again);
  }
  return { restored: restored.size + setupDone, removed, reinserted, kept: kept.size + setupKept, changed };

  function undoRows(ops: TableOps, count: boolean): void {
    const cols = new Map(db.columns.map((c) => [c.id, c]));
    const auto = autoCols(db.columns);
    // Deleted rows first: the links that pointed at them are put back below. A row goes next to a neighbour that is there;
    // one whose neighbours are both missing waits for the others, and only then falls back to its old position.
    let waiting = ops.deleted.filter((d) => !db.rows.some((r) => r.id === d.row.id));
    while (waiting.length) {
      const spot = (d: TableOps['deleted'][number], last: boolean): number => {
        const prev = d.prev === null ? -1 : db.rows.findIndex((r) => r.id === d.prev);
        const next = d.next === null ? -1 : db.rows.findIndex((r) => r.id === d.next);
        return d.prev === null ? 0 : prev >= 0 ? prev + 1 : next >= 0 ? next : last ? Math.min(d.index, db.rows.length) : -1;
      };
      const ready = waiting.find((d) => spot(d, false) >= 0);
      const d = ready ?? waiting[0];
      db.rows.splice(spot(d, true), 0, copy(d.row));
      waiting = waiting.filter((x) => x !== d);
      reinserted++; changed = true;
    }
    const touchedByUser = new Set<string>();
    for (const c of ops.cells.filter((x) => !(x.auto && auto(x.col)))) {
      const row = db.rows.find((r) => r.id === c.row);
      const key = `${c.row}\n${c.col}`;
      if (row && cols.has(c.col) && cellSame(row.cells[c.col], c.before)) continue; // already as it was
      if (!row || !cols.has(c.col) || !cellSame(row.cells[c.col], c.after)) {
        if (!c.auto && count) { kept.add(row ? key : c.row); restored.delete(key); }
        touchedByUser.add(c.row);
        continue;
      }
      if (c.before === undefined) delete row.cells[c.col]; else row.cells[c.col] = copy(c.before);
      if (!c.auto && count) restored.add(key);
      changed = true;
    }
    // The modified time goes back only when the whole row did.
    for (const c of ops.cells.filter((x) => x.auto && auto(x.col))) {
      const row = db.rows.find((r) => r.id === c.row);
      if (!row || touchedByUser.has(c.row) || !cellSame(row.cells[c.col], c.after)) continue;
      if (c.before === undefined) delete row.cells[c.col]; else row.cells[c.col] = copy(c.before);
      changed = true;
    }
    for (const a of ops.added) {
      const i = db.rows.findIndex((r) => r.id === a.id);
      if (i < 0) continue;
      const row = db.rows[i];
      if (!rowUntouched(row, a, auto)) { if (count) kept.add(a.id); continue; }
      db.rows.splice(i, 1);
      if (count) removed++;
      changed = true;
    }
    // An option this change created goes too, unless something uses it by now.
    for (const o of ops.options) {
      const col = cols.get(o.col);
      if (!col?.options) continue;
      const views = JSON.stringify(db.views ?? []);
      const left = col.options.filter((v) => !o.values.includes(v) || col.optionColors?.[v] !== undefined || col.optionLabels?.[v] !== undefined || views.includes(JSON.stringify(v)) ||
        db.rows.some((r) => { const x = r.cells[col.id]; return Array.isArray(x) ? x.includes(v) : x === v; }));
      if (left.length !== col.options.length) { col.options = left; changed = true; }
    }
  }
}

// ── Setup of the table ─────────────────────────────────────────────────────
// The app's own undo (contracts/db/undo.ts) does the work. Options are handled here: it compares the whole list, which would
// take away one that rows use by now, and leave everything as soon as anybody added another.

const idsUnique = (db: DbFile): boolean => [db.rows, db.columns, db.views].every((l) => new Set(l?.map((x) => x.id)).size === (l?.length ?? 0));
const NO_OPTION_TYPES = new Set(['text', 'number', 'checkbox', 'todo', 'date', 'calendarDate', 'url']);
const OPTION_MAPS = new Set(['optionColors', 'optionLabels', 'optionWas']);
type ColKey = Extract<UndoStep, { t: 'colKey' }>;
const isOptions = (s: UndoStep): s is ColKey => s.t === 'colKey' && (s.key === 'options' || OPTION_MAPS.has(s.key));
const low = (x: unknown): string => String(x ?? '').trim().toLowerCase();
const textList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const inUse = (db: DbFile, col: DbColumn, option: string): boolean => !NO_OPTION_TYPES.has(col.type) && ((optionUsage(db, col.id).get(option) ?? 0) > 0 || optionInViews(db, col, option));

/** The list before the change, with what others did to it since. `stay`: options the change added that are used by now. */
function optionsBack(cur: string[], was: string[], now: string[], used: (o: string) => boolean): { list: string[]; stay: string[] } {
  const added = now.filter((o) => !was.includes(o)), stay = added.filter((o) => cur.includes(o) && used(o));
  if (!stay.length && cellSame(cur, now)) return { list: was, stay };
  let list = cur.filter((o) => !added.includes(o) || stay.includes(o));
  // Put in another order: back, when nobody moved them since. What was added since stays at its place.
  const both = now.filter((o) => was.includes(o)), held = list.filter((o) => both.includes(o));
  if (cellSame(held, both.filter((o) => held.includes(o)))) { const back = was.filter((o) => held.includes(o)); let i = 0; list = list.map((o) => (both.includes(o) ? back[i++]! : o)); }
  was.forEach((o, i) => {
    if (list.includes(o) || now.includes(o)) return; // there, or taken out by somebody else
    const prev = was.slice(0, i).reverse().find((x) => list.includes(x));
    list.splice(prev === undefined ? 0 : list.indexOf(prev) + 1, 0, o);
  });
  return { list, stay };
}
/** `kept`: an option the change added is in use by now and stays. */
function undoOptions(db: DbFile, s: ColKey, patch: UndoPatch): { changed: boolean; kept: boolean } {
  const col = db.columns.find((c) => c.id === s.col) as (DbColumn & Record<string, unknown>) | undefined;
  if (!col) return { changed: false, kept: true };
  let kept = false;
  const before = JSON.stringify(col[s.key]);
  // A colour or label somebody gave the option since is a use of it too.
  const styled = (o: string): boolean => ['optionColors', 'optionLabels'].some((key) => {
    const own = patch.find((x): x is ColKey => x.t === 'colKey' && x.col === s.col && x.key === key)?.now as Record<string, string> | undefined, cur = (col[key] as Record<string, string> | undefined)?.[o];
    return cur !== undefined && cur !== own?.[o];
  });
  if (s.key === 'options') {
    const { list, stay } = optionsBack(textList(col.options), textList(s.was), textList(s.now), (o) => inUse(db, col, o) || styled(o));
    kept = stay.length > 0;
    if (list.length || s.was !== undefined) col.options = list; else delete col.options;
  } else {
    // Entry by entry: a colour picked for another option since stays.
    const was = (s.was ?? {}) as Record<string, string>, now = (s.now ?? {}) as Record<string, string>, cur = { ...(col[s.key] as Record<string, string> | undefined) };
    for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) if (was[k] !== now[k] && cur[k] === now[k]) { if (was[k] === undefined) delete cur[k]; else cur[k] = was[k]!; }
    if (Object.keys(cur).length || s.was !== undefined) col[s.key] = cur; else delete col[s.key];
  }
  return { changed: JSON.stringify(col[s.key]) !== before, kept };
}

/** This place is already as it was before the change. */
function isBack(db: DbFile, s: UndoStep): boolean {
  const key = (o: object | undefined, k: string): unknown => (o as Record<string, unknown> | undefined)?.[k];
  const same = (a: unknown, b: unknown): boolean => sameValue(a, b);
  switch (s.t) {
    case 'cell': { const row = db.rows.find((r) => r.id === s.row); return !!row && db.columns.some((c) => c.id === s.col) && cellSame(row.cells[s.col], s.was); }
    case 'body': return db.rows.find((r) => r.id === s.row)?.body === s.was;
    case 'row': return db.rows.some((r) => r.id === s.row.id) !== s.on;
    case 'col': return db.columns.some((c) => c.id === s.column.id) !== s.on;
    case 'view': return !!db.views?.some((v) => v.id === s.view.id) !== s.on;
    case 'colKey': { const c = db.columns.find((x) => x.id === s.col); return !!c && same(key(c, s.key), s.was); }
    case 'viewKey': { const v = db.views?.find((x) => x.id === s.view), inner = s.key.startsWith('form.') ? s.key.slice(5) : null; return !!v && same((inner ? key(v.form, inner) : key(v, s.key)) ?? {}, s.was ?? {}); }
    case 'order': { const at = new Set(s.was); return same((s.of === 'rows' ? db.rows : db.columns).map((x) => x.id).filter((id) => at.has(id)), s.was); }
  }
}
/** Same content, whatever the order of keys; a key that is undefined counts as absent. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameValue(x[k], y[k]));
}

/** In place, last line first. A line counts as put back when any of it was, and as kept when any of it had changed since. */
function undoSetup(db: DbFile, parts: SetupPart[]): { done: number; kept: number; changed: boolean } {
  const done = new Set<number>(), kept = new Set<number>();
  let changed = false;
  for (const { line, patch } of [...parts].reverse()) {
    const hit = new Set<UndoStep>(), isNew = (s: UndoStep): boolean => s.t === 'col' && s.on;
    // A column that was added goes last, and only when nothing in the table uses it by now: a filter without its column lets
    // every row through.
    // The name of a column goes back with everything that calls it by that name, also a formula somebody wrote since.
    const isName = (s: UndoStep): s is ColKey => s.t === 'colKey' && s.key === 'name';
    const taken = (name: unknown, self: string): boolean => db.columns.some((c) => c.id !== self && [c.name, c.id].some((x) => low(x) === low(name)));
    // A form that was added and then given a condition keeps an empty list once that is taken back; without it, it is as it was
    // added. Only for the comparison: a form that stays keeps the list.
    const trimmed = new Map<string, { was: DbView; bare: DbView }>();
    const start: DbFile = { ...db, views: db.views?.map((v) => {
      const s = patch.find((x) => x.t === 'view' && x.on && x.view.id === v.id);
      if (s?.t !== 'view' || !v.form) return v;
      const form = { ...v.form }, spare = (['when', 'fills'] as const).filter((k) => form[k] && !Object.keys(form[k]!).length && !s.view.form?.[k]);
      if (!spare.length) return v;
      for (const k of spare) delete form[k];
      const bare = { ...v, form }; trimmed.set(v.id, { was: v, bare }); return bare;
    }) };
    if (!db.views) delete start.views;
    const undo = (skip: (s: UndoStep) => boolean): DbFile => {
      const a = applyUndo(start, patch.filter((s) => !isOptions(s) && !isName(s) && !isNew(s) && !skip(s)), 'undo');
      const b = applyUndo(a.db, patch.filter((s) => s.t === 'col' && s.on && !a.db.columns.some((c) => c.id === s.column.id && columnUses(a.db, c).length)), 'undo');
      hit.clear(); for (const s of [...a.applied, ...b.applied]) hit.add(s);
      return trimmed.size ? { ...b.db, views: b.db.views?.map((v) => { const t = trimmed.get(v.id); return t && sameValue(v, t.bare) ? t.was : v; }) } : b.db;
    };
    // A name that cannot go back, because another column has it by now: then what came with the new name stays as well.
    const stuck = patch.some((s) => isName(s) && taken(s.was, s.col));
    let next = undo(() => stuck);
    // It stays: then it also stays out of the forms it was kept out of.
    if (patch.some((s) => isNew(s) && !hit.has(s) && !isBack(next, s))) next = undo((s) => s.t === 'viewKey' && s.key === 'hidden');
    for (const s of patch) {
      // Somebody made a column of that name in the meantime: two of one name could not be told apart.
      if (s.t === 'col' && !s.on && hit.has(s) && taken(s.column.name, s.column.id)) { let n = 2; while (taken(`${s.column.name} ${n}`, s.column.id)) n++; next = { ...next, columns: next.columns.map((c) => (c.id === s.column.id ? { ...c, name: `${c.name} ${n}` } : c)) }; }
      if (!isName(s) || next.columns.find((c) => c.id === s.col)?.name !== s.now || typeof s.was !== 'string' || taken(s.was, s.col)) continue;
      next = { ...next, columns: renameColumnAndFormulas(next.columns, s.col, s.was) }; hit.add(s);
    }
    // A question that stays is not hidden, whatever the list was before it was added.
    if (patch.some((s) => s.t === 'viewKey' && s.key === 'hidden' && hit.has(s))) next = { ...next, views: next.views?.map((v) => (v.hidden && v.form?.fields?.some((id) => v.hidden!.includes(id)) && patch.some((s) => s.t === 'viewKey' && s.view === v.id && s.key === 'form.fields' && !hit.has(s)) ? { ...v, hidden: v.hidden.filter((id) => !v.form!.fields!.includes(id)) } : v)) };
    // Copied: a column that was put back is the object of the undo record.
    if (hit.size) { Object.assign(db, next, { columns: next.columns.map((c) => ({ ...c })) }); changed = true; done.add(line); }
    for (const s of patch) if (isOptions(s)) {
      const o = undoOptions(db, s, patch);
      if (o.changed) { changed = true; done.add(line); }
      if (o.kept) kept.add(line);
    }
    if (patch.some((s) => !hit.has(s) && !isOptions(s) && !isBack(db, s))) kept.add(line);
  }
  return { done: done.size, kept: kept.size, changed };
}

/** What is left of a change after it was taken back with a newer one of the agent on top (`db`: the table by now). It goes with
 *  that newer change: once that one is taken back too, this is tried again. Nothing that would put something back in is left:
 *  whoever took it out since meant it. */
export function leftover(db: DbFile, part: UndoPart): UndoPart | null {
  const ops = part.ops && ((): TableOps => {
    const cols = new Set(db.columns.map((c) => c.id)), rows = new Map(db.rows.map((r) => [r.id, r]));
    return { added: part.ops!.added.filter((r) => rows.has(r.id)), deleted: [], options: part.ops!.options.flatMap((o) => { const values = o.values.filter((v) => db.columns.find((c) => c.id === o.col)?.options?.includes(v)); return values.length ? [{ ...o, values }] : []; }), cells: part.ops!.cells.filter((c) => !(rows.has(c.row) && cols.has(c.col) && cellSame(rows.get(c.row)!.cells[c.col], c.before))) };
  })();
  const setup = part.setup?.map(({ line, patch }) => ({ line, patch: patch.flatMap((s): UndoStep[] => {
    if (s.t === 'order' || ((s.t === 'col' || s.t === 'view' || s.t === 'row') && !s.on)) return [];
    if (s.t === 'colKey' && s.key === 'options') { const now = textList(s.now), was = textList(s.was), here = textList(db.columns.find((c) => c.id === s.col)?.options), added = now.filter((o) => !was.includes(o) && here.includes(o)); return added.length ? [{ ...s, was: now.filter((o) => !added.includes(o)), now }] : []; }
    return !isBack(db, s) ? [s] : [];
  }) })).filter((x) => x.patch.length);
  const some = ops && (ops.added.length || ops.cells.length || ops.options.length);
  return some || setup?.length ? { ...(some ? { ops } : {}), ...(setup?.length ? { setup } : {}), again: true } : null;
}

/** Whether a change of the setup is in this content: every place holds what was written, none does, or something in between. */
export function setupLanded(db: DbFile, parts: SetupPart[]): 'yes' | 'no' | 'unclear' {
  const steps = parts.flatMap((p) => p.patch);
  if (steps.every((s) => isBack(db, s))) return 'no';
  // Later lines may write over earlier ones, so only the last word on each place counts.
  const last = new Map<string, UndoStep>();
  for (const s of steps) last.set(s.t === 'cell' ? `c|${s.row}|${s.col}` : s.t === 'colKey' ? `k|${s.col}|${s.key}` : s.t === 'viewKey' ? `v|${s.view}|${s.key}` : s.t === 'col' ? `C|${s.column.id}` : s.t === 'view' ? `V|${s.view.id}` : s.t === 'order' ? `o|${s.of}` : `x|${last.size}`, s);
  const dropped = new Set(steps.flatMap((s) => (s.t === 'col' && !s.on ? [s.column.id] : s.t === 'view' && !s.on ? [s.view.id] : [])));
  return [...last.values()].every((s) => gone(s, dropped) || isBack(db, turned(s))) ? 'yes' : 'unclear';
}
const turned = (s: UndoStep): UndoStep => (s.t === 'row' || s.t === 'col' || s.t === 'view' ? { ...s, on: !s.on } : { ...s, was: s.now, now: s.was } as UndoStep);
/** The column or view this step wrote into was deleted by a later line of the same call. */
const gone = (s: UndoStep, dropped: ReadonlySet<string>): boolean => (s.t === 'cell' || s.t === 'colKey' ? dropped.has(s.col) : s.t === 'viewKey' ? dropped.has(s.view) : false);

/** Two changes of the setup that touch the same place. Taking the older one back first could undo what the newer one is about. */
export function setupsMeet(a: SetupPart[], b: SetupPart[]): boolean {
  const places = (parts: SetupPart[]): { exact: Set<string>; whole: Set<string>; within: Set<string> } => {
    const exact = new Set<string>(), whole = new Set<string>(), within = new Set<string>();
    for (const s of parts.flatMap((p) => p.patch)) {
      if (s.t === 'order') exact.add(`o|${s.of}`);
      else if (s.t === 'col') whole.add(`c|${s.column.id}`);
      else if (s.t === 'view') whole.add(`v|${s.view.id}`);
      else if (s.t === 'colKey') { exact.add(`k|${s.col}|${s.key}`); within.add(`c|${s.col}`); }
      else if (s.t === 'viewKey') { exact.add(`k|${s.view}|${s.key}`); within.add(`v|${s.view}`); }
      else if (s.t === 'cell') { exact.add(`x|${s.row}|${s.col}`); within.add(`c|${s.col}`); }
    }
    return { exact, whole, within };
  };
  const x = places(a), y = places(b), meet = (p: Set<string>, q: Set<string>): boolean => [...p].some((k) => q.has(k));
  return meet(x.exact, y.exact) || meet(x.whole, y.whole) || meet(x.whole, y.within) || meet(x.within, y.whole);
}

/** The change is in this content: added rows are there, deleted ones are not, edited cells hold the new value. */
export function changeLanded(db: DbFile, ops: TableOps): boolean {
  const rows = new Map(db.rows.map((r) => [r.id, r]));
  return ops.added.every((r) => rows.has(r.id)) && ops.deleted.every((d) => !rows.has(d.row.id)) &&
    ops.cells.every((c) => c.auto || (rows.has(c.row) && cellSame(rows.get(c.row)!.cells[c.col], c.after)));
}

/**
 * `under` was taken back while `later` (a newer change of the agent to the same table) was not. Where `later` started from
 * what `under` wrote, it now starts from what was there before `under`. In place; true = `later` changed.
 */
export function foldInto(later: TableOps, under: TableOps, columns: DbColumn[]): boolean {
  const auto = autoCols(columns);
  let changed = false;
  for (const u of under.cells.filter((x) => !x.auto)) {
    const on = later.cells.find((c) => c.row === u.row && c.col === u.col);
    if (on && cellSame(on.before, u.after)) { if (u.before === undefined) delete on.before; else on.before = copy(u.before); changed = true; continue; }
    const gone = on ? undefined : later.deleted.find((d) => d.row.id === u.row);
    if (gone && cellSame(gone.row.cells[u.col], u.after)) { if (u.before === undefined) delete gone.row.cells[u.col]; else gone.row.cells[u.col] = copy(u.before); changed = true; }
  }
  for (const a of under.added) {
    const gone = later.deleted.find((d) => d.row.id === a.id);
    // Written into by the user before it was deleted: taking the deletion back must bring that text back too.
    if (gone) { if (rowUntouched(gone.row, a, auto)) { later.deleted = later.deleted.filter((d) => d !== gone); changed = true; } }
    else if (later.cells.some((c) => c.row === a.id)) { later.added.push(copy(a)); changed = true; }
  }
  // An option `under` created and `later` still uses goes with `later`.
  for (const o of under.options) {
    const has = (v: CellValue | undefined, name: string): boolean => (Array.isArray(v) ? v.includes(name) : v === name);
    const values = o.values.filter((v) => later.cells.some((c) => c.col === o.col && has(c.after, v)) || later.added.some((r) => has(r.cells[o.col], v)));
    if (values.length) { later.options.push({ ...o, values }); changed = true; }
  }
  return changed;
}

// ── What a card shows ──────────────────────────────────────────────────────

const CELL_CHARS = 160;
const CARD_BYTES = 48_000;
const clipCell = (v: CellValue): CellValue => {
  const cut = (s: string): string => (s.length > CELL_CHARS ? `${s.slice(0, CELL_CHARS)}…` : s);
  return typeof v === 'string' ? cut(v) : Array.isArray(v) ? v.slice(0, 12).map((x) => cut(String(x))) : v;
};

/** Rows for a change card or an approval card. `before` = the table before the change, `after` = after it.
 *  `whole` (approval): every row and column is there, because the user decides on what the card shows. */
export function describeOps(before: DbFile, after: DbFile, ops: TableOps, links: LinkedTables, whole = false): TableRows {
  // A computed column whose source table could not be read has no value to show.
  const unknown = computedRows({ ...after, rows: [] }, links).unknown;
  const cols = after.columns.filter((c) => !unknown.has(c.id));
  const rowIn = (db: DbFile): Map<string, DbRow> => new Map(computedRows(db, links).rows.map((r) => [r.id, r]));
  const oldRows = ops.deleted.length || ops.cells.length ? rowIn(before) : new Map<string, DbRow>();
  const newRows = ops.added.length || ops.cells.length ? rowIn(after) : new Map<string, DbRow>();
  const edits = ops.cells.filter((c) => !c.auto);
  const changedCols = new Set(edits.map((c) => c.col));
  const listed: DbRow[] = [
    ...ops.added.map((r) => newRows.get(r.id) ?? r),
    ...ops.deleted.map((d) => oldRows.get(d.row.id) ?? d.row),
  ];
  // Added / deleted rows: every column with something in it. Edited rows: the changed columns and one date to tell rows apart.
  const show = new Set<string>(cols.length ? [cols[0].id] : []);
  for (const c of cols) if (changedCols.has(c.id) || (c.type !== 'updated' && listed.some((r) => !isBlank(r.cells[c.id])))) show.add(c.id);
  if (!listed.length) { const day = cols.find((c) => isDateish(c) && c.type !== 'created'); if (day) show.add(day.id); }
  const all = cols.filter((c) => show.has(c.id));
  // The first column and the changed ones always; the others up to 12 in total.
  let room = 12 - all.filter((c, i) => i === 0 || changedCols.has(c.id)).length;
  const columns = all.filter((c, i) => whole || i === 0 || changedCols.has(c.id) || room-- > 0);
  const cellsOf = (r: DbRow): Record<string, CellValue> =>
    Object.fromEntries(columns.map((c) => [c.id, clipCell(shownCell(c, r.cells[c.id], links))] as const).filter(([, v]) => !isBlank(v)));
  const info = (r: DbRow): TableRowInfo => ({ id: r.id, cells: cellsOf(r) });
  const byRow = new Map<string, CellOp[]>();
  for (const c of edits) { const a = byRow.get(c.row); if (a) a.push(c); else byRow.set(c.row, [c]); }
  const colById = new Map(cols.map((c) => [c.id, c]));
  const out: TableRows = {
    columns: [],
    added: ops.added.map((r) => info(newRows.get(r.id) ?? r)),
    edited: [...byRow].map(([id, list]): TableRowEdit => ({
      ...info(newRows.get(id) ?? { id, cells: {} }),
      changed: list.map((c) => {
        const col = colById.get(c.col)!;
        return { col: c.col, before: clipCell(shownCell(col, c.before, links)), after: clipCell(shownCell(col, c.after, links)) };
      }),
    })),
    deleted: ops.deleted.map((d) => info(oldRows.get(d.row.id) ?? d.row)),
    counts: { added: ops.added.length, edited: byRow.size, deleted: ops.deleted.length },
  };
  // Stored with the message: cut rows from the end, never the counts.
  while (!whole && Buffer.byteLength(JSON.stringify([out.added, out.edited, out.deleted]), 'utf8') > CARD_BYTES) {
    const longest = [out.added, out.edited, out.deleted].sort((a, b) => b.length - a.length)[0];
    if (longest.length <= 1) break;
    longest.length = Math.ceil(longest.length / 2);
  }
  out.columns = columns.map((c) => columnInfo(c, out));
  return out;
}

function columnInfo(c: DbColumn, rows: TableRows): TableColumnInfo {
  const chips: Record<string, string | number> = {};
  if (kindOf(c) === 'select' || kindOf(c) === 'multiselect') {
    const values = [...rows.added, ...rows.deleted, ...rows.edited].map((r) => r.cells[c.id])
      .concat(rows.edited.flatMap((r) => r.changed.filter((x) => x.col === c.id).flatMap((x) => [x.before, x.after])));
    for (const v of values.flatMap((x) => (Array.isArray(x) ? x : typeof x === 'string' ? [x] : []))) {
      const at = c.options?.indexOf(v) ?? -1;
      const color = c.optionColors?.[v];
      if (color) chips[v] = color; else if (at >= 0) chips[v] = at;
    }
  }
  return {
    id: c.id, name: c.name, type: c.type,
    ...(c.prefix ? { prefix: c.prefix } : {}), ...(c.precision !== undefined ? { precision: c.precision } : {}),
    ...(c.unitPrefix ? { unitPrefix: c.unitPrefix } : {}), ...(c.unitSuffix ? { unitSuffix: c.unitSuffix } : {}),
    ...(Object.keys(chips).length ? { chips } : {}),
  };
}

/** Rows whose edit replaces something already written. */
export const overwrittenRows = (ops: TableOps): number => new Set(ops.cells.filter((c) => !c.auto && !isBlank(c.before)).map((c) => c.row)).size;
