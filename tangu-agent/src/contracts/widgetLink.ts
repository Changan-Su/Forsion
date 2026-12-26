/**
 * A widget that records into one of the user's tables: the link kept in its `data.db`, and how the table's rows read
 * as the widget's `records`. Pure, shared by the engine (services/widgetTables.ts) and the app (blocks/database/linkedTable.ts).
 *
 * The link is the row `link` of `data.db`, and it has no `cells`:
 *  - rows merge by id in every version of `mergeDbFile`, also on first contact, so syncing keeps it;
 *  - `parseData` of an app that does not know links refuses a row without cells, so that app cannot record into the private
 *    file behind the user's back. It shows the card and says the records cannot be read.
 * `LINK_COLUMN` stays in `columns` for good: without it, removing the link from a file with no other rows looks like a
 * replaced file to `mergeDbFile`, which would bring the link back.
 */
import type { CellValue, ColumnType, DbColumn, DbFile, DbRow, DbViewFilter } from './db/types.js';
import { MISSING_FIELD } from './intelligentUiExpr.js';
import { FILTER_OPS, localDayKey, matchFilter, resolveDateBound } from './db/viewQuery.js';

export const LINK_ROW = 'link';
export const LINK_COLUMN = '_link';

/** field of the card → column of the table. `n` = the column's name when last seen, for telling the user which one is gone. */
export interface WidgetLinkField { f: string; c: string; n: string }
export interface WidgetTableLink {
  v: 1;
  /** DbFile.tableId: this is the table. */
  t: string;
  /** Where it was last seen, vault-relative. Only a hint. */
  db: string;
  name: string;
  /** Online library id; absent for a local vault. */
  vault?: string;
  /** Name of the vault, to tell the user where the table is. Never a path of this computer: the file syncs. */
  vaultName?: string;
  /** Saved view: the card shows its rows. Absent = every row (a table without saved views). */
  view?: string;
  viewName?: string;
  fields: WidgetLinkField[];
  /** The user chose to leave the older records in the card, or took a move back: do not ask again. */
  keep?: true;
  /** The last move of records into the table: journal entries on the device that made it. */
  move?: { ids: string[]; at: string };
  at: string;
}
/** On a record of `data.db` that was copied into the table `t` and found there. The record itself stays for good: its row lives in
 *  another file that syncs on its own, so nothing here can tell that the row is still there when the record would be removed. */
export interface MovedMark { t: string; at: string }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 1024): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** null = this is not a link this version understands. Callers must not take that for "not linked". */
export function parseWidgetLink(raw: unknown): WidgetTableLink | null {
  if (!isObj(raw) || raw.v !== 1 || !text(raw.t, 200) || !text(raw.db) || typeof raw.name !== 'string' || !Array.isArray(raw.fields)) return null;
  if (!raw.fields.every((x) => isObj(x) && text(x.f, 80) && text(x.c, 200) && typeof x.n === 'string')) return null;
  if ([raw.vault, raw.vaultName, raw.view, raw.viewName].some((x) => x !== undefined && typeof x !== 'string')) return null;
  if (raw.move !== undefined && !(isObj(raw.move) && Array.isArray(raw.move.ids) && raw.move.ids.every((x) => typeof x === 'string'))) return null;
  return raw as unknown as WidgetTableLink;
}

const norm = (s: unknown): string => String(s ?? '').trim().toLowerCase();
/** Column by id, else by a name only one column has. */
export function columnFor(db: Pick<DbFile, 'columns'>, ref: string): DbColumn | null {
  const byId = db.columns.find((c) => c.id === ref);
  if (byId) return byId;
  const hits = db.columns.filter((c) => norm(c.name) === norm(ref));
  return hits.length === 1 ? hits[0]! : null;
}

/** Fields → columns: what was given, else the column the field already had, else the same name, else the name that column had.
 *  A column of this table that is gone (`before` with an id) stays gone until someone picks another: a new column of the same
 *  name is not the one the user chose. `before` without ids comes from another table, where only the names mean anything. */
export function matchFields(db: Pick<DbFile, 'columns'>, fields: readonly string[], given: Readonly<Record<string, string>> = {}, before: readonly WidgetLinkField[] = []): { fields: WidgetLinkField[]; unmatched: string[]; gone: string[] } {
  const out: WidgetLinkField[] = [], unmatched: string[] = [], gone: string[] = [];
  for (const f of new Set([...Object.keys(given), ...fields])) {
    const ref = Object.hasOwn(given, f) ? given[f]! : null;
    const old = before.find((x) => x.f === f);
    if (ref === null && old?.c && !db.columns.some((c) => c.id === old.c)) { out.push(old); gone.push(f); continue; }
    const col = ref !== null ? columnFor(db, ref) : (old && db.columns.find((c) => c.id === old.c)) || columnFor(db, f) || (old ? columnFor(db, old.n) : null);
    if (col) out.push({ f, c: col.id, n: col.name }); else unmatched.push(f);
  }
  return { fields: out, unmatched, gone };
}

export interface LinkedRecords {
  rows: Array<{ id: string; cells: Record<string, CellValue> }>;
  /** Fields whose column is no longer in the table. */
  gone: WidgetLinkField[];
  /** Fields the card reads that have no column yet. */
  unmatched: string[];
}

/** The table's rows as the card's `records`. `rows` are already filtered and hold the computed columns. */
export function linkedRecords(db: DbFile, rows: readonly DbRow[], link: WidgetTableLink, used: readonly string[], show: (c: DbColumn, v: CellValue | undefined) => CellValue, kindOf: (c: DbColumn) => ColumnType): LinkedRecords {
  const byId = new Map(db.columns.map((c) => [c.id, c]));
  const gone = link.fields.filter((x) => !byId.has(x.c));
  const known = new Set(link.fields.map((x) => x.f));
  const extra = matchFields(db, used.filter((f) => !known.has(f)));
  // What the card reads comes first: `records` keeps a limited number of fields (uiRecords).
  const read = new Set(used);
  const cols = [...link.fields.filter((x) => byId.has(x.c)), ...extra.fields].sort((a, b) => Number(read.has(b.f)) - Number(read.has(a.f))).map((x) => ({ f: x.f, c: byId.get(x.c)! }));
  const blank = (c: DbColumn): CellValue => { const k = kindOf(c); return k === 'number' ? null : k === 'checkbox' ? false : k === 'multiselect' ? [] : ''; };
  // A field without a column is not a blank one: whatever is computed from it shows a dash (MISSING_FIELD in intelligentUiExpr).
  const none = [...gone.map((x) => x.f), ...extra.unmatched];
  const value = (c: DbColumn, v: CellValue): CellValue => (v === null || v === undefined || v === '' ? blank(c) : v);
  return {
    rows: rows.map((r) => ({ id: r.id, cells: Object.fromEntries([...cols.map(({ f, c }) => [f, value(c, show(c, r.cells[c.id]))] as const), ...none.map((f) => [f, MISSING_FIELD] as const)]) })),
    gone, unmatched: extra.unmatched,
  };
}

interface ViewLike { filters?: DbViewFilter[]; filterMode?: string }
/**
 * Cells a new row needs to show up in the view it is added from: column id → value. Only plain conditions can be turned into a
 * value (a contains or a number range cannot), and what the caller gives always wins. Read-only columns are left alone.
 */
export function viewDefaults(db: DbFile, view: ViewLike | undefined, given: Readonly<Record<string, CellValue>>, kindOf: (c: DbColumn) => ColumnType, now: Date = new Date()): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  const cell = (id: string): CellValue | undefined => (Object.hasOwn(given, id) ? given[id] : out[id]);
  const live = (view?.filters ?? []).flatMap((f) => { const c = db.columns.find((x) => x.id === f.colId); return c && FILTER_OPS[kindOf(c)].includes(f.op) ? [{ f, c, kind: kindOf(c) }] : []; });
  const fill = ({ f, c, kind }: typeof live[number]): boolean => {
    if (Object.hasOwn(given, c.id) || out[c.id] !== undefined || READ_ONLY.has(c.type)) return false;
    const v = candidate(f, c, kind, now);
    if (v === null || !matchFilter(v, f, kind, now)) return false;
    out[c.id] = v;
    return true;
  };
  const hit = (x: typeof live[number]): boolean => matchFilter(cell(x.c.id), x.f, x.kind, now);
  if (view?.filterMode === 'or') { if (live.length && !live.some(hit)) live.some(fill); }
  else for (const x of live) if (!hit(x)) fill(x);
  return out;
}
const READ_ONLY = new Set(['formula', 'lookup', 'autonumber', 'created', 'updated', 'page']);
function candidate(f: DbViewFilter, c: DbColumn, kind: ColumnType, now: Date): CellValue {
  if (f.op === 'checked') return true;
  const one = Array.isArray(f.value) ? null : f.value ?? null;
  if (kind === 'date') {
    const today = localDayKey(now);
    if (matchFilter(today, f, kind, now)) return today;
    const bound = Array.isArray(f.value) ? f.value[0] : f.value;
    return ['on', 'gte', 'lte', 'between'].includes(f.op) ? resolveDateBound(bound, now) || null : null;
  }
  const text = one === null ? '' : String(one).trim();
  if (!text) return null;
  if (f.op === 'has') return c.type === 'rowlink' || c.options?.includes(text) ? [text] : null;
  if (f.op !== 'eq') return null;
  if (kind === 'number') return Number.isFinite(Number(text)) ? Number(text) : null;
  if (c.type === 'select') return c.options?.find((o) => o.toLowerCase() === text.toLowerCase()) ?? null;
  return text;
}

/** `metadata.widgetLink` of a tool result: which widget records into which table; null = it was just taken off. */
export interface WidgetCardLink { id: string; link: WidgetTableLink | null }
export function parseWidgetCardLink(raw: unknown): WidgetCardLink | null {
  if (!isObj(raw) || !text(raw.id, 64)) return null;
  if (raw.link === null) return { id: raw.id, link: null };
  const link = parseWidgetLink(raw.link);
  return link ? { id: raw.id, link } : null;
}
