/**
 * Reading a table for the agent: computed cells, filters, sorting, grouping and totals, with the same code the app's
 * table view uses (contracts/db). Pure: linked tables come in already loaded.
 *
 * `applyFilters` drops conditions it does not understand, which is right for a view on screen and wrong for an answer:
 * a dropped condition would total the whole table. So every condition is checked here first and a bad one is an error.
 */
import { coerceForDisplay } from '../contracts/db/coerce.js';
import { isBackLookup, computeRowsLookups } from '../contracts/db/lookup.js';
import { isLinksProjection } from '../contracts/db/backlink.js';
import { evalRowFormulas, isErrorValue, nowStr, todayStr } from '../contracts/db/formula.js';
import { FILTER_OPS, STAT_LABEL, UNARY_OPS, applyFilters, applySorts, computeStat, resolveDateBound } from '../contracts/db/viewQuery.js';
import type { CellValue, ColumnType, DbColumn, DbFile, DbRow, DbViewFilter } from '../contracts/db/types.js';
import { DB_CARD_MAX_BYTES, type DbCardParams } from '../contracts/tableChange.js';

/** The message is the engine's own words; anything from the table goes in `data`, which the tool fences. */
export class TableInputError extends Error {
  constructor(message: string, readonly data?: Record<string, unknown>) {
    super(message);
    this.name = 'TableInputError';
  }
}

/** Linked table path → its content; null = it could not be read. */
export type LinkedTables = ReadonlyMap<string, DbFile | null>;

const PRIMITIVES = new Set(['text', 'number', 'checkbox', 'date', 'select', 'multiselect', 'url', 'page']);

/** Same answers as resolveBaseType in the app's propertyTypes for the built-in types. A type a plugin registered is not
 *  known here and counts as text, as in the app without that plugin. */
export function baseType(type: string): ColumnType {
  if (PRIMITIVES.has(type)) return type as ColumnType;
  return type === 'todo' ? 'checkbox' : type === 'autonumber' ? 'number' : 'text';
}
export const isDateish = (c: DbColumn): boolean => c.type === 'date' || c.type === 'calendarDate' || c.type === 'created';
export const isLinkCol = (c: DbColumn): boolean => c.type === 'rowlink' || isLinksProjection(c);
export const isComputedCol = (c: DbColumn): boolean => c.type === 'formula' || c.type === 'lookup';

/** How a column is filtered and totalled: DatabaseEmbed's kindOfIn. */
export function kindOf(c: DbColumn): ColumnType {
  if (c.type === 'rowlink') return c.multiple ? 'multiselect' : 'select';
  if (isLinksProjection(c)) return 'multiselect';
  return isDateish(c) ? 'date' : baseType(c.type);
}
const kindById = (db: DbFile) => (id: string): ColumnType | null => {
  const c = db.columns.find((x) => x.id === id);
  return c ? kindOf(c) : null;
};

export const linkIds = (v: CellValue | undefined): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string' && !!x) : typeof v === 'string' && v ? [v] : [];

const plain = (v: CellValue | undefined): string => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));

/** Title of a row as the app shows it in a link chip; '' when it has none. */
export function rowTitle(db: DbFile, row: DbRow, titleCol?: string): string {
  const wanted = titleCol ? db.columns.find((c) => c.id === titleCol && !isComputedCol(c)) : undefined;
  const c = wanted ?? db.columns[0];
  if (!c) return '';
  const raw = row.cells[c.id];
  if (c.type === 'autonumber' && typeof raw === 'number') return `${c.prefix ?? ''}${raw}`;
  return plain(coerceForDisplay(raw, baseType(c.type))).trim();
}

/** Paths of every table this one reads from: link targets and the sources of lookup columns. */
export function linkedPaths(db: DbFile): string[] {
  return [...new Set(db.columns.filter((c) => (c.type === 'rowlink' || isBackLookup(c)) && c.refDb).map((c) => c.refDb as string))];
}

/** Find a column by id, else by name (case and outer spaces ignored). */
export function findColumn(db: DbFile, ref: unknown): DbColumn {
  const want = String(ref ?? '').trim();
  const byId = db.columns.find((c) => c.id === want);
  if (byId) return byId;
  const hits = db.columns.filter((c) => String(c.name ?? '').trim().toLowerCase() === want.toLowerCase());
  if (hits.length === 1) return hits[0];
  throw new TableInputError(
    hits.length ? 'Several columns share that name; use the column id.' : 'There is no such column.',
    { asked: want, columns: (hits.length ? hits : db.columns).map((c) => ({ id: c.id, name: c.name, type: c.type })) },
  );
}

/** Rows with lookup and formula cells filled in. `unknown` = columns whose source table could not be read (and formulas,
 *  which may depend on them): their values here are not to be trusted. */
export function computedRows(db: DbFile, links: LinkedTables): { rows: DbRow[]; unknown: Set<string> } {
  const lookups = db.columns.filter((c) => c.type === 'lookup');
  const formulas = db.columns.filter((c) => c.type === 'formula');
  if (!lookups.length && !formulas.length) return { rows: db.rows, unknown: new Set() };
  const unknown = new Set<string>();
  for (const c of lookups) {
    const from = isBackLookup(c) ? c.refDb : db.columns.find((x) => x.id === c.lookupRel && x.type === 'rowlink')?.refDb;
    if (from && !links.get(from)) unknown.add(c.id);
  }
  if (unknown.size) for (const c of formulas) unknown.add(c.id);
  const opts = { today: todayStr(), now: nowStr() };
  const looked = lookups.length ? computeRowsLookups(db, db.rows, (p) => links.get(p) ?? null, opts) : null;
  const rows = db.rows.map((r, i) => {
    const cells = { ...r.cells, ...looked?.[i] };
    return { ...r, cells: { ...cells, ...evalRowFormulas(db.columns, cells, opts) } };
  });
  return { rows, unknown };
}

const linkTarget = (c: DbColumn, links: LinkedTables): DbFile | null => (c.refDb ? links.get(c.refDb) ?? null : null);

/** A cell as shown to people and to the model: linked rows become titles, booleans stay booleans. */
export function shownCell(c: DbColumn, v: CellValue | undefined, links: LinkedTables): CellValue {
  if (isLinkCol(c)) {
    const target = linkTarget(c, links);
    return linkIds(v).map((id) => {
      const hit = target?.rows.find((r) => r.id === id);
      return (hit && rowTitle(target!, hit, c.titleCol)) || id;
    });
  }
  if (v === undefined || v === null) return kindOf(c) === 'checkbox' ? false : null;
  return v;
}

/** One link given as a row id or as the exact, unique title of a row in the linked table. */
export function resolveLink(c: DbColumn, ref: string, links: LinkedTables): string {
  const target = linkTarget(c, links);
  if (!target) throw new TableInputError('The table this column links to could not be read.', { column: c.name });
  if (target.rows.some((r) => r.id === ref)) return ref;
  const hits = target.rows.filter((r) => rowTitle(target, r, c.titleCol) === ref.trim());
  if (hits.length === 1) return hits[0].id;
  throw new TableInputError(
    hits.length ? 'Several rows in the linked table have that title; use the row id.' : 'No row in the linked table has that id or title.',
    { column: c.name, asked: ref, ...(hits.length ? { rowIds: hits.map((r) => r.id) } : {}) },
  );
}

export interface TableQueryInput {
  view?: string;
  filters?: Array<{ column: string; op: string; value?: unknown }>;
  match?: 'and' | 'or';
  sort?: Array<{ column: string; dir?: string }>;
  columns?: string[];
  stats?: Array<{ column: string; stat: string }>;
  groupBy?: string;
  groupUnit?: 'day' | 'month';
  /** How the card in the chat should draw the result (CARD_LOOKS). */
  showAs?: string;
  limit?: number;
  offset?: number;
}

export const QUERY_ROW_LIMIT = 50;
const GROUP_LIMIT = 100;

interface SavedView {
  id: string; name: string; type?: string; combined?: unknown;
  filters?: DbViewFilter[]; filterMode?: string;
  sort?: { colId: string; dir: 'asc' | 'desc' }; sorts?: Array<{ colId: string; dir: 'asc' | 'desc' }>;
  hidden?: string[]; order?: string[]; dateCol?: string;
}
export const savedViews = (db: DbFile): SavedView[] =>
  (Array.isArray(db.views) ? db.views : []).filter((v): v is SavedView => !!v && typeof v === 'object' && typeof (v as SavedView).id === 'string');
const sortsOf = (v: SavedView): Array<{ colId: string; dir: 'asc' | 'desc' }> => (v.sorts?.length ? v.sorts : v.sort ? [v.sort] : []);

/** Rows in the order a saved view shows them; sorts on columns that are gone are left out, as the app does. */
export function inViewOrder(db: DbFile, view: SavedView | undefined, rows: DbRow[], links: LinkedTables): { rows: DbRow[]; sorted: boolean } {
  const byId = new Map(db.columns.map((c) => [c.id, c]));
  const sorts = view ? sortsOf(view).filter((s) => byId.has(s.colId)) : [];
  return { rows: applySorts(rows, sorts, (r, id) => sortKey(byId.get(id)!, r.cells[id], links)), sorted: sorts.length > 0 };
}

function findView(db: DbFile, ref: string): SavedView {
  const views = savedViews(db);
  const want = ref.trim();
  const hits = views.filter((v) => v.id === want);
  const named = hits.length ? hits : views.filter((v) => String(v.name ?? '').trim().toLowerCase() === want.toLowerCase());
  if (named.length !== 1) {
    throw new TableInputError(named.length ? 'Several views share that name; use the view id.' : 'This table has no such view.',
      { asked: want, views: views.map((v) => ({ id: v.id, name: v.name })) });
  }
  if (named[0].combined) throw new TableInputError('That view combines several tables and cannot be read here. Query the tables one by one.');
  return named[0];
}

function checkFilter(db: DbFile, raw: { column: string; op: string; value?: unknown }, links: LinkedTables): DbViewFilter {
  const col = findColumn(db, raw?.column);
  const kind = kindOf(col);
  const op = String(raw?.op ?? '').trim();
  if (!FILTER_OPS[kind].includes(op)) {
    throw new TableInputError(`That condition does not work on a ${kind} column. Use one of: ${FILTER_OPS[kind].join(', ')}.`, { column: col.name, asked: op });
  }
  if (UNARY_OPS.has(op)) return { colId: col.id, op };
  const given = raw.value;
  const bad = (what: string): never => { throw new TableInputError(what, { column: col.name, value: given ?? null }); };
  if (given === undefined || given === null || (typeof given === 'object' && !Array.isArray(given))) bad(`"${op}" needs a value.`);
  if (op === 'between') {
    const pair = Array.isArray(given) ? given.map((x) => String(x).trim()) : String(given).split('..').map((x) => x.trim());
    if (pair.length !== 2) bad('"between" needs two values, as [from, to].');
    const ends = kind === 'number' ? pair.map(Number) : pair.map((x) => resolveDateBound(x));
    if (kind === 'number' ? pair.some((x) => x === '') || ends.some((n) => !Number.isFinite(n)) : ends.some((d) => !d)) {
      bad(kind === 'number' ? '"between" needs two numbers.' : 'Dates are YYYY-MM-DD, today, yesterday, tomorrow, or an offset such as -7d or +2w.');
    }
    if (ends[0] > ends[1]) bad('"between" needs the smaller value first.');
    return { colId: col.id, op, value: pair };
  }
  if (Array.isArray(given)) bad(`"${op}" takes one value; add one condition per value.`);
  if (kind === 'number') {
    const n = typeof given === 'number' ? given : String(given).trim() === '' ? NaN : Number(given);
    if (!Number.isFinite(n)) bad('This column needs a number.');
    return { colId: col.id, op, value: n };
  }
  const text = String(given).trim();
  if (kind === 'date') {
    if (!resolveDateBound(text)) bad('Dates are YYYY-MM-DD, today, yesterday, tomorrow, or an offset such as -7d or +2w.');
    return { colId: col.id, op, value: text };
  }
  if (isLinkCol(col)) return { colId: col.id, op, value: resolveLink(col, text, links) };
  // Exact comparisons on an option column with a value that is not an option can only ever give a wrong-looking zero.
  if ((kind === 'select' && (op === 'eq' || op === 'ne')) || kind === 'multiselect') {
    return { colId: col.id, op, value: matchOption(col, text) ?? noOption(col, text) };
  }
  if (text === '') bad(`"${op}" needs a value; use "empty" for blank cells.`);
  return { colId: col.id, op, value: text };
}

/** The option this text names: exact value, then its display name, then ignoring case. */
export function matchOption(col: DbColumn, text: string): string | undefined {
  const options = col.options ?? [];
  const want = text.trim();
  const low = want.toLowerCase();
  return options.find((o) => o === want)
    ?? options.find((o) => col.optionLabels?.[o] === want)
    ?? options.find((o) => o.trim().toLowerCase() === low || col.optionLabels?.[o]?.trim().toLowerCase() === low);
}
export function noOption(col: DbColumn, text: string): never {
  throw new TableInputError('That is not one of the options of this column.', { column: col.name, asked: text, options: col.options ?? [] });
}

/** Sort key of a cell: DatabaseEmbed's keyOf, for the types the engine knows. */
function sortKey(col: DbColumn, v: CellValue | undefined, links: LinkedTables): string | number {
  if (isLinkCol(col)) return (shownCell(col, v, links) as string[]).join(', ');
  if (isComputedCol(col)) return typeof v === 'number' ? v : plain(v);
  const base = baseType(col.type);
  const shown = coerceForDisplay(v, base);
  if (base === 'number') return typeof shown === 'number' ? shown : Number.NEGATIVE_INFINITY;
  if (base === 'checkbox') return shown === true ? 1 : 0;
  return plain(shown);
}

/** Group keys of a cell: rowGroupValues in desktop/shared/amadeus/db/groupRows.ts. null = nothing filled in. */
function groupKeys(col: DbColumn, v: CellValue | undefined, unit: 'day' | 'month', links: LinkedTables): Array<string | number | boolean | null> {
  if (isLinkCol(col)) { const titles = shownCell(col, v, links) as string[]; return titles.length ? [...new Set(titles)] : [null]; }
  const kind = kindOf(col);
  if (kind === 'date') {
    const day = typeof v === 'string' ? v.slice(0, 10) : '';
    return [/^\d{4}-\d{2}-\d{2}$/.test(day) ? (unit === 'month' ? day.slice(0, 7) : day) : null];
  }
  if (kind === 'checkbox') return [v === true];
  if (kind === 'multiselect') { const a = Array.isArray(v) ? [...new Set(v.filter(Boolean))] : []; return a.length ? a : [null]; }
  if (v === null || v === undefined || v === '' || (kind === 'number' && coerceForDisplay(v, 'number') === null)) return [null];
  return [typeof v === 'number' ? v : plain(v)];
}

export interface TableQueryResult {
  /** Rows that match, all of them. */
  total: number;
  offset: number;
  rows: DbRow[];
  columns: DbColumn[];
  stats: Array<{ col: DbColumn; stat: string; value: string }>;
  groups?: { col: DbColumn; unit?: 'day' | 'month'; total: number; items: Array<{ key: string | number | boolean | null; count: number; stats: string[] }> };
  /** Columns left out because the table they read from could not be opened. */
  unknown: DbColumn[];
  card: DbCardParams;
  /** What the card shows instead, and why, when it does not have the look or the saved view that was asked for. A whole sentence. */
  cardNote?: string;
}

export const CARD_LOOKS = ['table', 'chart', 'calendar', 'board'] as const;
export type CardLook = typeof CARD_LOOKS[number];

/** The look the card can really have. A look that would draw something else than the numbers in the answer is refused with a
 *  reason, and the card stays a table: the query itself is fine, so this is never an error. */
function lookOf(db: DbFile, look: CardLook | undefined, group: { col?: DbColumn; unit: 'day' | 'month' }, stats: Array<{ col: DbColumn; stat: string }>, dates: string[]): { as?: DbCardParams['as']; by?: DbColumn; note?: string } {
  const plain = (c: DbColumn): boolean => !isLinkCol(c) && !isComputedCol(c);
  if (!look || look === 'table') return look ? { as: 'table' } : {};
  if (look === 'calendar') {
    const all = db.columns.filter((c) => kindOf(c) === 'date' && plain(c));
    const named = [group.col?.id, ...dates].map((id) => all.find((c) => c.id === id)).find(Boolean);
    const by = named ?? (all.length === 1 ? all[0] : undefined);
    return by ? { as: 'calendar', by } : { as: 'table', note: all.length ? 'the table has several date columns: name the one for the calendar in group_by' : 'a calendar needs a date column' };
  }
  const col = group.col;
  if (look === 'board') return col && kindOf(col) === 'select' && plain(col) ? { as: 'board', by: col } : { as: 'table', note: 'a board needs group_by on a select column' };
  if (!col) return { as: 'table', note: 'a chart needs group_by' };
  if (!plain(col) || kindOf(col) === 'multiselect') return { as: 'table', note: 'a chart cannot group by this kind of column' };
  if (kindOf(col) === 'date' && (col.type !== 'date' || group.unit !== 'day')) return { as: 'table', note: 'a chart over dates shows one point per day: use a date column and group_unit day' };
  const sums = stats.filter((s) => s.stat === 'sum' && kindOf(s.col) === 'number');
  if (sums.length > 1 || stats.some((s) => !sums.includes(s) && s.stat !== 'count')) return { as: 'table', note: 'a chart shows one thing: the sum of one number column, or the number of rows' };
  return { as: kindOf(col) === 'date' ? 'line' : 'chart', by: col };
}

/** Values the app's chart reads differently from the totals here, so its bars would not be the numbers in the answer. */
function chartMisreads(rows: DbRow[], by: DbColumn, stats: Array<{ col: DbColumn; stat: string }>): string | undefined {
  const sum = stats.find((s) => s.stat === 'sum');
  const blank = (v: CellValue | undefined): boolean => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
  if (kindOf(by) === 'date' && rows.some((r) => { const v = r.cells[by.id]; return typeof v === 'string' && v.length > 10; })) return 'some of the dates carry a time';
  if (sum && rows.some((r) => { const v = r.cells[sum.col.id]; return typeof v === 'string' && !blank(v) && coerceForDisplay(v, 'number') !== Number(v); })) return 'some of the amounts are text';
  // The chart counts rows; this count leaves out the empty cells of its column.
  if (!sum && stats.some((s) => rows.some((r) => blank(r.cells[s.col.id])))) return 'the counted column has empty cells and a chart counts rows: leave stats out to chart the number of rows';
  return undefined;
}

export function queryTable(
  db: DbFile, input: TableQueryInput, links: LinkedTables, where: { db: string; vault?: string }, now: Date = new Date(),
): TableQueryResult {
  const view = input.view ? findView(db, String(input.view)) : undefined;
  const kinds = kindById(db);
  // A saved view may hold conditions the app ignores (a deleted column, a changed type): ignore the same ones.
  const viewFilters = (view?.filters ?? []).filter((f) => { const k = kinds(f.colId); return !!k && FILTER_OPS[k].includes(f.op); });
  const own = (input.filters ?? []).map((f) => checkFilter(db, f, links));
  const match = input.match === 'or' ? 'or' : 'and';
  const viewMatch = view?.filterMode === 'or' ? 'or' : 'and';
  const sorts = input.sort?.length
    ? input.sort.map((s) => ({ colId: findColumn(db, s?.column).id, dir: String(s?.dir ?? 'asc').toLowerCase() === 'desc' ? 'desc' as const : 'asc' as const }))
    : view ? sortsOf(view).filter((s) => kinds(s.colId)) : [];
  const stats = (input.stats ?? []).map((s) => ({ col: findColumn(db, s?.column), stat: String(s?.stat ?? '').trim() }));
  const groupCol = input.groupBy ? findColumn(db, input.groupBy) : undefined;
  const look = CARD_LOOKS.find((l) => l === String(input.showAs ?? '').trim().toLowerCase());
  // A chart over dates has one point per day, so that is the default there: the groups the model reads are the points the user sees.
  const unit = input.groupUnit === 'day' || (look === 'chart' && !input.groupUnit) ? 'day' as const : 'month' as const;
  const dates = [...(view?.type === 'calendar' && view.dateCol ? [view.dateCol] : []), ...own.map((f) => f.colId), ...sorts.map((s) => s.colId)];
  let shape = lookOf(db, look, { col: groupCol, unit }, stats, dates);

  const { rows, unknown } = computedRows(db, links);
  const used = [...viewFilters.map((f) => f.colId), ...own.map((f) => f.colId), ...sorts.map((s) => s.colId), ...stats.map((s) => s.col.id), ...(groupCol ? [groupCol.id] : [])];
  const missing = db.columns.filter((c) => unknown.has(c.id) && used.includes(c.id));
  if (missing.length) {
    throw new TableInputError('A column this query needs is computed from another table that could not be read, so there is no reliable answer.', { columns: missing.map((c) => c.name) });
  }
  for (const s of stats) {
    if (!(s.stat in STAT_LABEL)) throw new TableInputError(`Unknown stat. Use one of: ${Object.keys(STAT_LABEL).join(', ')}.`, { asked: s.stat });
    const numeric = ['sum', 'avg', 'min', 'max'].includes(s.stat);
    if (numeric && kindOf(s.col) !== 'number' && !isComputedCol(s.col)) throw new TableInputError(`"${s.stat}" needs a number column.`, { column: s.col.name });
    if ((s.stat === 'checked' || s.stat === 'unchecked') && kindOf(s.col) !== 'checkbox') throw new TableInputError(`"${s.stat}" needs a checkbox column.`, { column: s.col.name });
  }

  let hits = applyFilters(rows, viewFilters, kinds, viewMatch, now);
  hits = applyFilters(hits, own, kinds, match, now);
  const byId = new Map(db.columns.map((c) => [c.id, c]));
  hits = applySorts(hits, sorts, (r, id) => sortKey(byId.get(id)!, r.cells[id], links));

  // A computed total counts only cells that hold a number: a formula that failed is '#错误', not zero.
  const stat = (list: DbRow[], s: { col: DbColumn; stat: string }): string => {
    const counted = isComputedCol(s.col) ? list.filter((r) => !isErrorValue(r.cells[s.col.id])) : list;
    // The page footer rounds to two decimals. Finer data (rates, weights) keeps its digits here: the model reports this number.
    if (['sum', 'avg', 'min', 'max'].includes(s.stat)) {
      const nums = counted.map((r) => coerceForDisplay(r.cells[s.col.id], 'number')).filter((n): n is number => typeof n === 'number');
      if (nums.some((n) => Math.abs(n * 100 - Math.round(n * 100)) > 1e-6)) {
        const n = s.stat === 'min' ? Math.min(...nums) : s.stat === 'max' ? Math.max(...nums) : nums.reduce((a, b) => a + b, 0) / (s.stat === 'avg' ? nums.length : 1);
        return String(Number(n.toPrecision(15)));
      }
    }
    return computeStat(counted, s.col.id, kindOf(s.col), s.stat);
  };

  let groups: TableQueryResult['groups'];
  if (groupCol) {
    const by = new Map<string | number | boolean | null, DbRow[]>();
    for (const r of hits) for (const k of groupKeys(groupCol, r.cells[groupCol.id], unit, links)) { const a = by.get(k); if (a) a.push(r); else by.set(k, [r]); }
    const order = groupCol.options ?? [];
    const keys = [...by.keys()].sort((a, b) => {
      if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
      if (order.length) { const [x, y] = [order.indexOf(String(a)), order.indexOf(String(b))]; if (x !== y) return (x < 0 ? 1e9 : x) - (y < 0 ? 1e9 : y); }
      return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'zh');
    });
    groups = {
      col: groupCol, ...(kindOf(groupCol) === 'date' ? { unit } : {}), total: keys.length,
      items: keys.slice(0, GROUP_LIMIT).map((key) => ({ key, count: by.get(key)!.length, stats: stats.map((s) => stat(by.get(key)!, s)) })),
    };
  }

  const wanted = input.columns?.length ? input.columns.map((c) => findColumn(db, c)) : db.columns;
  const columns = [...new Set([db.columns[0], ...wanted])].filter((c): c is DbColumn => !!c && !unknown.has(c.id));
  const offset = Math.max(0, Math.floor(Number(input.offset) || 0));
  const limit = Math.min(QUERY_ROW_LIMIT, Math.max(0, Math.floor(input.limit === undefined || input.limit === null ? QUERY_ROW_LIMIT : Number(input.limit) || 0)));
  const misread = (shape.as === 'chart' || shape.as === 'line') && shape.by ? chartMisreads(hits, shape.by, stats) : undefined;
  if (misread) shape = { as: 'table', note: misread };
  const statValues = stats.map((s) => ({ ...s, value: stat(hits, s) }));
  const card = cardOf(db, where, { view, viewFilters, viewMatch, own, match, sorts, total: hits.length, stats: statValues, groupCol, shape });
  const cardNote = shape.note ? `The card shows a plain table: ${shape.note}.` : view ? viewNote(view, card, own.length > 0) : undefined;
  return {
    total: hits.length, offset, rows: hits.slice(offset, offset + limit), columns, stats: statValues, ...(groups ? { groups } : {}),
    unknown: db.columns.filter((c) => unknown.has(c.id)),
    card,
    ...(cardNote ? { cardNote } : {}),
  };
}

const LOOK_TYPE: Record<string, string> = { chart: 'chart', line: 'chart', calendar: 'calendar', board: 'kanban', table: 'table' };
/** Why the card is not on the saved view the query named. undefined = it is, or it draws the same kind of view anyway. */
function viewNote(view: SavedView, card: DbCardParams, narrowed: boolean): string | undefined {
  if (card.view) return undefined;
  const form = view.type === 'form';
  if (card.none) return form ? 'There is no card for this query, so the user does not see the form.' : undefined;
  if (card.as && (form || LOOK_TYPE[card.as] !== (view.type || 'table'))) {
    return `The card does not show the saved view: show_as asked for another look. Leave show_as out to show the ${form ? 'form' : 'view'}.`;
  }
  if (card.as && card.as !== 'table') return undefined;
  if (form) return 'The card shows the matching rows as a table, not the form: a form shows its questions, whatever the filters and sorting. Pass only table and view to show the form.';
  return `The card shows the rows of this query as a table, not the saved view: ${narrowed ? 'filters were added' : 'the sorting was changed'}.`;
}

const canonFilters = (list: DbViewFilter[], mode: string, sorts: Array<{ colId: string; dir: string }>): string =>
  JSON.stringify([list.map((f) => JSON.stringify([f.colId, f.op, f.value ?? null])).sort(), list.length > 1 ? mode : '', sorts.map((s) => [s.colId, s.dir])]);

function cardOf(db: DbFile, where: { db: string; vault?: string }, q: {
  view?: SavedView; viewFilters: DbViewFilter[]; viewMatch: 'and' | 'or'; own: DbViewFilter[]; match: 'and' | 'or';
  sorts: Array<{ colId: string; dir: 'asc' | 'desc' }>; total: number; stats: Array<{ col: DbColumn; stat: string; value: string }>; groupCol?: DbColumn; shape: { as?: DbCardParams['as']; by?: DbColumn };
}): DbCardParams {
  const sum = q.stats.find((s) => s.stat === 'sum' && kindOf(s.col) === 'number');
  const card: DbCardParams = { v: 1, db: where.db, ...(where.vault ? { vault: where.vault } : {}) };
  const none: DbCardParams = { ...card, none: true };
  if (typeof db.tableId === 'string' && db.tableId) card.t = db.tableId;
  // One flat list has one and / or, so two lists fit only when both are "and" (or one of them has a single condition).
  const both = q.viewFilters.length > 0 && q.own.length > 0;
  const single = (n: number, mode: string): boolean => mode === 'and' || n < 2;
  if (both && !(single(q.viewFilters.length, q.viewMatch) && single(q.own.length, q.match))) return none;
  // "contains" with nothing typed in lets every row through. Next to other "and" conditions it can go; the card takes no condition without a value.
  const empty = (f: DbViewFilter): boolean => !UNARY_OPS.has(f.op) && (f.value === undefined || f.value === null || f.value === '' || (Array.isArray(f.value) && !f.value.length));
  const all = [...q.viewFilters, ...q.own];
  const mode = both ? 'and' : q.own.length ? q.match : q.viewMatch;
  const filters = mode === 'and' ? all.filter((f) => !(empty(f) && ['contains', 'notcontains'].includes(f.op))) : all;
  // Only a view the query named is sent as that view. Otherwise the conditions go along as they were asked, so a view edited later
  // does not change what this card shows; the card itself finds a saved view that is the same.
  const v = q.view;
  const kinds = kindById(db);
  const named = v && !v.combined && (!q.shape.as || (q.shape.as === 'table' && (!v.type || v.type === 'table')))
    && canonFilters((v.filters ?? []).filter((f) => { const k = kinds(f.colId); return !!k && FILTER_OPS[k].includes(f.op); }), v.filterMode === 'or' ? 'or' : 'and', sortsOf(v).filter((s) => kinds(s.colId))) === canonFilters(all, mode, q.sorts);
  if (named) card.view = v.id;
  else {
    if (filters.some(empty)) return none;
    if (filters.length) card.f = filters.map((f) => ({ c: f.colId, o: f.op, ...(f.value !== undefined && f.value !== null ? { v: f.value } : {}) }));
    if (filters.length > 1 && mode === 'or') card.m = 'or';
    if (q.sorts.length) card.s = q.sorts.map((s) => ({ c: s.colId, d: s.dir }));
  }
  if (q.shape.as) card.as = q.shape.as;
  const by = q.shape.by ?? q.groupCol;
  if (by) card.by = by.id;
  if (sum) card.sum = sum.col.id;
  card.was = { n: q.total, ...(sum && Number.isFinite(Number(sum.value)) ? { sum: Number(sum.value) } : {}) };
  // As the widget reference writes it (desktop shared/amadeus/componentRef.ts): backticks and line separators take six bytes.
  const text = JSON.stringify(card).replace(/[`\u2028\u2029]/g, '\\uXXXX');
  return Buffer.byteLength(text, 'utf8') <= DB_CARD_MAX_BYTES ? card : none;
}
