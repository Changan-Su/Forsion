/**
 * A new table from the agent's description (amadeus_create_table), and the reverse: the structure of a table in the same
 * words (amadeus_list_tables with `table`). Pure: ids and linked tables come from the caller.
 *
 * The app skips what it cannot make sense of (a condition on a later question, a filter on a column that is gone). That is
 * right for a file on screen and wrong for a new one: here every such thing is an error, and so is a key nobody knows.
 */
import { addFill, fillsOf, formColumns, formFields, formLabel, isFillable, whenOf, withFields } from '../contracts/db/formView.js';
import { sortsOf, viewsOf, type DbColumn, type DbFile, type DbFormWhen, type DbView, type DbViewFilter } from '../contracts/db/types.js';
import { checkFilter, findColumn, isComputedCol, isDateish, isLinkCol, kindOf, matchOption, TableInputError, type LinkedTables } from './tableQuery.js';

export const DESIGN_COLUMN_TYPES = ['text', 'number', 'checkbox', 'date', 'select', 'multiselect', 'url', 'link', 'autonumber', 'created', 'updated'] as const;
export const DESIGN_VIEW_TYPES = ['table', 'list', 'board', 'calendar', 'gallery', 'chart', 'form', 'gantt'] as const;
export const DESIGN_MAX_COLUMNS = 30;
export const MAX_OPTIONS = 100;
const MAX_VIEWS = 20;

/** Word for the agent → type in the file. */
export const STORED: Record<string, string> = { date: 'calendarDate', link: 'rowlink', board: 'kanban' };
/** Type in the file → word for the agent. Also accepted as input: other table tools show the stored names. */
const SPOKEN: Record<string, string> = Object.fromEntries(Object.entries(STORED).map(([a, b]) => [b, a]));
export const spoken = (type: string): string => SPOKEN[type] ?? type;

export interface DesignContext {
  /** A new short id; asked again until it is unused. */
  newId(): string;
  tableId: string;
  locale?: string;
  /** links_to as given → the table it names. */
  linked: ReadonlyMap<string, { rel: string; db: DbFile }>;
}

type Obj = Record<string, unknown>;
export const fail = (message: string, data?: Obj): never => { throw new TableInputError(message, data); };
export const absent = (v: unknown): v is undefined | null => v === undefined || v === null;

/** Models sometimes pass a nested array or object as a JSON string. */
export function unwrapJson(v: unknown): unknown {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v;
  try { return JSON.parse(v); } catch { return v; }
}
/** An object with only these keys; the rest is an error, not ignored. */
export function record(raw: unknown, where: string, keys: readonly string[]): Obj {
  const v = unwrapJson(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(`${where} must be an object with: ${keys.join(', ')}.`);
  const extra = Object.keys(v).filter((k) => !keys.includes(k));
  if (extra.length) fail(`${where} has keys that are not known here. It takes: ${keys.join(', ')}.`, { unknown: extra });
  return v as Obj;
}
export function items(raw: unknown, where: string): unknown[] | undefined {
  const v = unwrapJson(raw);
  if (absent(v)) return undefined;
  return Array.isArray(v) ? v : fail(`${where} must be a list.`);
}
export function text(raw: unknown, where: string, max = 200): string | undefined {
  if (absent(raw)) return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') return fail(`${where} must be text.`);
  const s = String(raw).trim();
  if (s.length > max) fail(`${where} is too long (${max} characters at most).`);
  return s || undefined;
}
export function flag(raw: unknown, where: string): boolean {
  if (absent(raw)) return false;
  if (raw === true || raw === 'true') return true;
  return raw === false || raw === 'false' ? false : fail(`${where} must be true or false.`);
}
export function texts(raw: unknown, where: string, max?: number): string[] | undefined {
  return items(raw, where)?.map((x, i) => text(x, `${where}[${i}]`, max) ?? fail(`${where}[${i}] is empty.`));
}
export const low = (s: string): string => s.trim().toLowerCase();
const twice = (names: string[]): string | undefined => names.find((n, i) => names.findIndex((x) => low(x) === low(n)) !== i);

/** A table name that is also its file name. `where` = what the caller calls it. */
export function designName(raw: unknown, where: string): string {
  const name = (text(raw, where) ?? '').replace(/\.db$/i, '').trim();
  // 200 bytes: the temporary file next to it adds a suffix, and a file name holds 255.
  if (!name || name.length > 80 || Buffer.byteLength(name, 'utf8') > 200 || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || /^\.|\.$/.test(name) ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) fail(`${where} needs a name that can be a file name.`, { name });
  return name;
}

/** Tables the link columns point at, as written: the caller finds them first. */
export function linkRefs(columns: unknown): string[] {
  const list = unwrapJson(columns);
  return Array.isArray(list) ? list.flatMap((c) => { const v = unwrapJson(c) as Obj | null; return v && typeof v === 'object' && typeof v.links_to === 'string' && v.links_to.trim() ? [v.links_to.trim()] : []; }) : [];
}

/** The form page drops control characters, and this one name cannot be a key in a saved table. */
export const oddOption = (o: string): boolean => /[\u0000-\u001f]/.test(o) || o === '__proto__';

/** The columns of a new table. `types`: fewer than all, for a caller that does not offer the rest. */
export function designColumns(raw: unknown, ctx: Pick<DesignContext, 'newId' | 'linked'>, types: readonly string[] = DESIGN_COLUMN_TYPES): DbColumn[] {
  const list = items(raw, 'columns') ?? [];
  if (!list.length || list.length > DESIGN_MAX_COLUMNS) fail(`A new table needs 1 to ${DESIGN_MAX_COLUMNS} columns.`);
  const columns = list.map((x, i) => designColumn(x, `columns[${i}]`, ctx, types, i === 0));
  const same = twice(columns.map((c) => c.name));
  if (same !== undefined) fail('Two columns have the same name.', { column: same });
  for (const c of columns) c.id = freshId(ctx.newId, columns);
  return columns;
}
/** One column as described, without its id. `first`: it is the title of each row. */
export function designColumn(x: unknown, where: string, ctx: Pick<DesignContext, 'linked'>, types: readonly string[], first: boolean): DbColumn {
  const c = record(x, where, ['name', 'type', 'options', ...(types.includes('link') ? ['links_to', 'multiple'] : [])]);
  const name = text(c.name, `${where}.name`) ?? fail(`${where} needs a name.`);
  const type = spoken(text(c.type, `${where}.type`) ?? fail(`${where} needs a type: ${types.join(', ')}.`, { column: name }));
  if (!types.includes(type)) fail(`${where}: column types are ${types.join(', ')}.`, { column: name, type });
  const choice = type === 'select' || type === 'multiselect', link = type === 'link';
  const options = texts(c.options, `${where}.options`);
  if (options?.length && !choice) fail(`${where}: only select and multiselect columns have options.`, { column: name, type });
  if (options && options.length > MAX_OPTIONS) fail(`${where}: at most ${MAX_OPTIONS} options.`, { column: name });
  const odd = options?.find(oddOption);
  if (odd !== undefined) fail(`${where}: this option cannot be stored. Write it as one line of plain text.`, { column: name, option: odd });
  const same = options && twice(options);
  if (same !== undefined) fail(`${where}: an option is listed twice.`, { column: name, option: same });
  const to = text(c.links_to, `${where}.links_to`, 1000);
  if (!link && (to || flag(c.multiple, `${where}.multiple`))) fail(`${where}: links_to and multiple are for link columns. For several options use multiselect.`, { column: name, type });
  if (link && !to) fail(`${where}: a link column needs links_to, the path of the table it links to.`, { column: name });
  if (link && first) fail('The first column is the title of each row; it cannot be a link. Put a text column first.', { column: name });
  const target = link ? ctx.linked.get(to!) ?? fail(`${where}: the table it links to was not found.`, { links_to: to }) : undefined;
  return {
    id: '', name, type: STORED[type] ?? type,
    ...(choice ? { options: options ?? [] } : {}),
    ...(target ? { refDb: target.rel, ...(flag(c.multiple, `${where}.multiple`) ? { multiple: true } : {}) } : {}),
  };
}
/** Columns are found by id first, then by name: an id must not equal either. */
export function freshId(newId: () => string, columns: DbColumn[]): string {
  for (;;) {
    const id = newId();
    if (!columns.some((c) => c.id === id || low(c.name) === low(id))) return id;
  }
}

const VIEW_NAMES: Record<string, [zh: string, en: string]> = {
  table: ['表格', 'Table'], list: ['列表', 'List'], board: ['看板', 'Board'], calendar: ['日历', 'Calendar'],
  gallery: ['画廊', 'Gallery'], chart: ['图表', 'Chart'], form: ['表单', 'Form'], gantt: ['甘特', 'Gantt'],
};
const ROW_KEYS = ['filters', 'match', 'sort', 'hidden'];
export const VIEW_KEYS: Record<string, string[]> = {
  table: ['group_by', ...ROW_KEYS], list: ROW_KEYS, board: ['group_by', ...ROW_KEYS], calendar: ['date_column', ...ROW_KEYS], gallery: ROW_KEYS,
  chart: ['group_by', 'chart', 'sum', ...ROW_KEYS], gantt: ['date_column', 'end_column', ...ROW_KEYS], form: ['form'],
};
const ALL_VIEW_KEYS = [...new Set(Object.values(VIEW_KEYS).flat())];

export function designTable(spec: { name: string; columns: unknown; views?: unknown }, ctx: DesignContext): DbFile {
  let db: DbFile = { version: 2, name: spec.name, columns: designColumns(spec.columns, ctx), rows: [], views: [], tableId: ctx.tableId };
  const listed = db.columns;
  const given = items(spec.views, 'views');
  const list = given?.length ? given : [{ type: 'table' }];
  if (list.length > MAX_VIEWS) fail(`At most ${MAX_VIEWS} views.`);
  const heads = list.map((x, i) => viewHead(x, `views[${i}]`));
  const same = twice(heads.flatMap((h) => h.name ?? []));
  if (same !== undefined) fail('Two views have the same name.', { view: same });
  const taken = new Set(heads.flatMap((h) => (h.name ? [low(h.name)] : [])));
  const links: LinkedTables = new Map([...ctx.linked.values()].map((t) => [t.rel, t.db]));
  for (const h of heads) db = addDesignedView(db, h, { newId: ctx.newId, locale: ctx.locale, links, taken, listed });
  return db;
}

type ViewHead = { where: string; v: Obj; type: string; name?: string };
/** One view as described: known type, only keys that type takes. */
export function viewHead(x: unknown, where: string, extra: string[] = []): ViewHead {
  const v = record(x, where, ['name', 'type', ...ALL_VIEW_KEYS, ...extra]);
  const type = spoken(text(v.type, `${where}.type`) ?? fail(`${where} needs a type: ${DESIGN_VIEW_TYPES.join(', ')}.`));
  if (!Object.hasOwn(VIEW_KEYS, type)) fail(`${where}: view types are ${DESIGN_VIEW_TYPES.join(', ')}.`, { type });
  const wrong = Object.keys(v).filter((k) => !['name', 'type', ...VIEW_KEYS[type]!, ...extra].includes(k) && !absent(v[k]));
  if (wrong.length) fail(`${where}: a ${type} view does not take ${wrong.join(', ')}. Besides name and type it takes: ${VIEW_KEYS[type]!.join(', ')}.`);
  return { where, v, type, name: text(v.name, `${where}.name`) };
}
/** The table with that view at the end. `taken`: names in use, lower case; `listed`: columns a form without questions asks for. */
export function addDesignedView(db: DbFile, h: ViewHead, ctx: { newId(): string; locale?: string; links: LinkedTables; taken: Set<string>; listed: DbColumn[] }): DbFile {
  const base = VIEW_NAMES[h.type]![ctx.locale === 'zh' ? 0 : 1];
  let name = h.name ?? base;
  if (!h.name) for (let n = 2; ctx.taken.has(low(name)); n++) name = `${base} ${n}`;
  ctx.taken.add(low(name));
  const views = db.views ?? [];
  let id = `v-${ctx.newId()}`;
  while (views.some((v) => v.id === id)) id = `v-${ctx.newId()}`;
  const view: DbView = { id, name, type: STORED[h.type] ?? h.type };
  if (h.type === 'form') return designForm({ ...db, views: [...views, view] }, view, h.v.form, `${h.where}.form`, ctx.newId, ctx.listed);
  return { ...db, views: [...views, { ...view, ...viewLook(db, h.type, h.v, h.where), ...viewRows(db, h.v, h.where, ctx.links) }] };
}

/** A column named by a view. The table is new, so names are all there is to go by. */
const columnAt = (db: DbFile, raw: unknown, where: string): DbColumn | undefined => { const ref = text(raw, where); return ref === undefined ? undefined : findColumn(db, ref); };

export function viewLook(db: DbFile, type: string, v: Obj, where: string): Partial<DbView> {
  const by = columnAt(db, v.group_by, `${where}.group_by`), date = columnAt(db, v.date_column, `${where}.date_column`), end = columnAt(db, v.end_column, `${where}.end_column`);
  switch (type) {
    case 'table':
      if (by && isLinkCol(by)) fail(`${where}: a table cannot be grouped by a link column.`, { column: by.name });
      return by ? { groupBy: by.id } : {};
    case 'board':
      if (by && by.type !== 'select') fail(`${where}: a board is grouped by a select column.`, { column: by.name });
      if (!db.columns.some((c) => c.type === 'select')) fail(`${where}: a board needs a select column in the table.`);
      return by ? { groupBy: by.id } : {};
    case 'calendar':
      if (date && !isDateish(date)) fail(`${where}: date_column must be a date column.`, { column: date.name });
      if (!db.columns.some(isDateish)) fail(`${where}: a calendar needs a date column in the table.`);
      return date ? { dateCol: date.id } : {};
    case 'gantt': {
      const odd = [date, end].find((c) => c && c.type !== 'calendarDate');
      if (odd) fail(`${where}: date_column and end_column must be date columns.`, { column: odd.name });
      if (!db.columns.some((c) => c.type === 'calendarDate')) fail(`${where}: a gantt view needs a date column in the table.`);
      if (end && !date) fail(`${where}: end_column needs date_column, the start.`);
      return date ? { gantt: { startCol: date.id, ...(end ? { endCol: end.id } : {}) } } : {};
    }
    case 'chart': {
      const kind = text(v.chart, `${where}.chart`), sum = columnAt(db, v.sum, `${where}.sum`);
      if (!by) fail(`${where}: a chart needs group_by, the column it is split by.`);
      if (kind && !['bar', 'line', 'donut'].includes(kind)) fail(`${where}.chart is bar, line or donut.`, { chart: kind });
      if (sum && sum.type !== 'number') fail(`${where}: sum must be a number column. Leave it out to count rows.`, { column: sum.name });
      return { groupBy: by!.id, chartKind: kind ?? 'bar', ...(sum ? { agg: 'sum', valueCol: sum.id } : { agg: 'count' }) };
    }
    default: return {};
  }
}

export function viewRows(db: DbFile, v: Obj, where: string, links: LinkedTables): Partial<DbView> {
  const filters = items(v.filters, `${where}.filters`)?.map((x, i): DbViewFilter => {
    const f = record(x, `${where}.filters[${i}]`, ['column', 'op', 'value']);
    return checkFilter(db, f as { column: string; op: string }, links);
  });
  const match = text(v.match, `${where}.match`);
  if (match && match !== 'and' && match !== 'or') fail(`${where}.match: use "and" or "or".`, { match });
  const sorts = items(v.sort, `${where}.sort`)?.map((x, i) => {
    const s = record(x, `${where}.sort[${i}]`, ['column', 'dir']), dir = low(text(s.dir, `${where}.sort[${i}].dir`) ?? 'asc');
    if (dir !== 'asc' && dir !== 'desc') return fail(`${where}.sort[${i}].dir is asc or desc.`, { dir });
    return { colId: findColumn(db, s.column).id, dir: dir as 'asc' | 'desc' };
  });
  const hidden = texts(v.hidden, `${where}.hidden`)?.map((n) => findColumn(db, n));
  if (hidden?.some((c) => c.id === db.columns[0]!.id)) fail(`${where}: the first column is the title of each row and cannot be hidden.`);
  return {
    ...(filters?.length ? { filters, ...(match === 'or' ? { filterMode: 'or' } : {}) } : {}),
    // Older apps read only `sort`.
    ...(sorts?.length ? { sort: sorts[0], sorts } : {}),
    ...(hidden?.length ? { hidden: [...new Set(hidden.map((c) => c.id))] } : {}),
  };
}

/** Fill in the form of the last view. Every question, condition and follow-up is read back the way the app reads it.
 *  `listed`: the columns the call named. A column an earlier form made for its ask_more is no question of this one, and a link
 *  column becomes one only when asked for: the shared page of a form cannot show it. */
function designForm(db: DbFile, view: DbView, raw: unknown, where: string, newId: () => string, listed: DbColumn[]): DbFile {
  const f = absent(raw) ? {} : record(raw, where, ['title', 'intro', 'submit_text', 'questions']);
  const title = text(f.title, `${where}.title`), intro = text(f.intro, `${where}.intro`, 5000), submitText = text(f.submit_text, `${where}.submit_text`);
  const given = items(f.questions, `${where}.questions`);
  if (given && !given.length) fail(`${where}.questions is empty. Leave it out to ask for every column a person can fill in.`);
  const asked = given?.length ? given.map((x, i) => {
    const at = `${where}.questions[${i}]`;
    const q = record(x, at, ['column', 'label', 'required', 'show_if', 'ask_more']);
    const col = findColumn(db, text(q.column, `${at}.column`) ?? fail(`${at} needs column, the name of the column it fills in.`));
    if (!isFillable(col.type)) fail(`${at}: the app fills this column in by itself, so it cannot be a question.`, { column: col.name });
    return { at, q, col, label: text(q.label, `${at}.label`, 1000), required: flag(q.required, `${at}.required`) };
  }) : listed.filter((c) => isFillable(c.type) && !isLinkCol(c)).map((col) => ({ at: where, q: {} as Obj, col, label: undefined, required: false }));
  if (!asked.length) fail(`${where}: the table has no column a person can fill in.`);
  const same = asked.find((x, i) => asked.findIndex((y) => y.col.id === x.col.id) !== i);
  if (same) fail(`${same.at}: this column is already a question of the form.`, { column: same.col.name });
  for (const x of asked) if ((x.col.type === 'select' || x.col.type === 'multiselect') && !x.col.options?.length) fail(`${where}: this question has no options to choose from. Give the column options.`, { column: x.col.name });

  const when = Object.fromEntries(asked.flatMap((x, i) => {
    if (absent(x.q.show_if)) return [];
    const at = `${x.at}.show_if`, w = record(x.q.show_if, at, ['column', 'any_of']);
    const on = findColumn(db, text(w.column, `${at}.column`));
    if (on.type !== 'select' && on.type !== 'multiselect') fail(`${at}: only a select or multiselect question can be a condition.`, { column: on.name });
    if (!asked.slice(0, i).some((y) => y.col.id === on.id)) fail(`${at}: the question it depends on must come earlier in the form.`, { question: x.col.name, dependsOn: on.name });
    const picks = texts(typeof unwrapJson(w.any_of) === 'string' ? [w.any_of] : w.any_of, `${at}.any_of`) ?? [];
    if (!picks.length) fail(`${at} needs any_of, the options that make the question appear.`);
    return [[x.col.id, { col: on.id, in: [...new Set(picks.map((p) => optionOf(on, p, at)))] }] as [string, DbFormWhen]];
  }));
  const labels = Object.fromEntries(asked.flatMap((x) => (x.label ? [[x.col.id, x.label] as const] : [])));
  const required = asked.filter((x) => x.required).map((x) => x.col.id);
  const shaped = withFields(db.columns, {
    ...view,
    form: {
      ...(title ? { title } : {}), ...(intro ? { intro } : {}), ...(submitText ? { submitText } : {}),
      ...(Object.keys(labels).length ? { labels } : {}), ...(required.length ? { required } : {}), ...(Object.keys(when).length ? { when } : {}),
    },
  }, asked.map((x) => x.col.id));
  let next: DbFile = { ...db, views: db.views!.map((v) => (v.id === view.id ? shaped : v)) };

  const more = asked.flatMap((x) => (items(x.q.ask_more, `${x.at}.ask_more`) ?? []).map((raw2, i) => {
    const at = `${x.at}.ask_more[${i}]`, m = record(raw2, at, ['option', 'column']);
    if (x.col.type !== 'select' && x.col.type !== 'multiselect') fail(`${at}: only a select or multiselect question can ask for more.`, { column: x.col.name });
    return { at, col: x.col, option: optionOf(x.col, text(m.option, `${at}.option`) ?? fail(`${at} needs option.`), at), name: text(m.column, `${at}.column`) ?? fail(`${at} needs column, the name of the text column for the answer.`) };
  }));
  next = openFills(next, view.id, more, newId);
  const done = next.views!.find((v) => v.id === view.id)!;
  for (const id of Object.keys(when)) if (!whenOf(next.columns, done, id)) fail(`${where}: a show_if condition could not be set up.`, { column: next.columns.find((c) => c.id === id)?.name });
  return next;
}
/** Open a blank to fill in for each of these options, each in a text column of its own. */
export function openFills(db: DbFile, viewId: string, more: Array<{ at: string; col: DbColumn; option: string; name: string }>, newId: () => string): DbFile {
  let next = db;
  const fields = db.views!.find((v) => v.id === viewId)?.form?.fields ?? [];
  // Each new column goes right after its question, so the last one is added first.
  for (const m of more.reverse()) {
    const had = next.columns.find((c) => low(c.name) === low(m.name));
    if (next.columns.some((c) => low(c.id) === low(m.name))) fail(`${m.at}: give this column another name.`, { column: m.name });
    if (had && (had.type !== 'text' || fields.includes(had.id) || had.id === next.columns[0]!.id)) fail(`${m.at}: that column is already used for something else. Give the answer a column name of its own.`, { column: m.name });
    const id = had?.id ?? freshId(newId, [...next.columns, { id: '', name: m.name, type: 'text' }]);
    next = addFill(next, viewId, m.col.id, m.option, { id, name: had?.name ?? m.name });
    const now = next.views!.find((v) => v.id === viewId)!;
    if (!fillsOf(next.columns, now, m.col).some((x) => x.option === m.option && x.id === id) || next.columns.filter((c) => low(c.name) === low(m.name)).length !== 1) {
      fail(`${m.at}: every ask_more needs a column of its own.`, { column: m.name });
    }
  }
  return next;
}
export const optionOf = (col: DbColumn, ref: string, at: string): string => matchOption(col, ref) ?? fail(`${at}: that is not one of the options of the question.`, { column: col.name, asked: ref, options: col.options ?? [] });

// ── Reading a structure ────────────────────────────────────────────────────

const SHOWN_OPTIONS = 100;
/** Everything that is set up in a table, without its rows, in the words amadeus_create_table takes. What that tool has no word
 *  for is under `settings`, as stored. */
export function describeTable(db: DbFile): Obj {
  const name = (id: string): string => db.columns.find((c) => c.id === id)?.name ?? id;
  const rest = (o: object, known: string[]): Obj => { const left = Object.fromEntries(Object.entries(o).filter(([k, v]) => !known.includes(k) && v !== undefined)); return Object.keys(left).length ? { settings: left } : {}; };
  const columns = db.columns.map((c) => ({
    id: c.id, name: c.name, type: spoken(c.type),
    ...(c.options?.length ? { options: c.options.slice(0, SHOWN_OPTIONS), ...(c.options.length > SHOWN_OPTIONS ? { moreOptions: c.options.length - SHOWN_OPTIONS } : {}) } : {}),
    ...(c.type === 'rowlink' && c.refDb ? { links_to: c.refDb, ...(c.multiple ? { multiple: true } : {}) } : {}),
    ...(isComputedCol(c) || ['autonumber', 'created', 'updated'].includes(c.type) ? { readOnly: true } : {}),
    ...rest(c, ['id', 'name', 'type', 'options', 'width', ...(c.type === 'rowlink' ? ['refDb', 'multiple'] : [])]),
  }));
  const views = viewsOf(db).filter((v) => !!v && typeof v === 'object').map((v) => {
    const form = v.type === 'form', sorts = sortsOf(v);
    return {
      id: v.id, name: v.name, type: spoken(v.type ?? 'table'),
      ...(v.groupBy ? { group_by: name(v.groupBy) } : {}),
      ...(v.dateCol ?? v.gantt?.startCol ? { date_column: name((v.dateCol ?? v.gantt?.startCol)!) } : {}),
      ...(v.gantt?.endCol ? { end_column: name(v.gantt.endCol) } : {}),
      ...(v.chartKind ? { chart: v.chartKind } : {}),
      ...(v.agg === 'sum' && v.valueCol ? { sum: name(v.valueCol) } : {}),
      ...(v.filters?.length ? { filters: v.filters.map((f) => ({ column: name(f.colId), op: f.op, ...(f.value !== undefined ? { value: f.value } : {}) })), match: v.filterMode === 'or' ? 'or' : 'and' } : {}),
      ...(sorts.length ? { sort: sorts.map((s) => ({ column: name(s.colId), dir: s.dir })) } : {}),
      // A form hides what is not a question; its list of questions says the same.
      ...(!form && v.hidden?.length ? { hidden: v.hidden.map(name) } : {}),
      ...(form ? { form: describeForm(db, v, name) } : {}),
      ...rest({ ...v, scale: v.gantt?.scale }, ['id', 'name', 'type', 'groupBy', 'dateCol', 'gantt', 'chartKind', 'filters', 'filterMode', 'sort', 'sorts', 'hidden', 'form', 'previousNames', 'order', 'widths', 'autoSize',
        ...(v.agg === undefined || v.agg === 'count' || (v.agg === 'sum' && v.valueCol) ? ['agg', 'valueCol'] : [])]),
    };
  });
  return { columns, views };
}

function describeForm(db: DbFile, v: DbView, name: (id: string) => string): Obj {
  const f = v.form ?? {};
  return {
    ...(f.title ? { title: f.title } : {}), ...(f.intro ? { intro: f.intro } : {}), ...(f.submitText ? { submit_text: f.submitText } : {}),
    questions: formFields(formColumns(db), v).map((c) => {
      const label = formLabel(v, c), when = whenOf(db.columns, v, c.id), fills = fillsOf(db.columns, v, c);
      const more = { ...(f.desc?.[c.id] ? { desc: f.desc[c.id] } : {}), ...(f.defaults && Object.hasOwn(f.defaults, c.id) ? { default: f.defaults[c.id] } : {}), ...(f.layout?.[c.id] ? { layout: f.layout[c.id] } : {}) };
      return {
        column: c.name, ...(label !== c.name ? { label } : {}), ...(f.required?.includes(c.id) ? { required: true } : {}),
        ...(when ? { show_if: { column: name(when.id), any_of: when.in } } : {}),
        ...(fills.length ? { ask_more: fills.map((x) => ({ option: x.option, column: name(x.id), ...(x.required ? {} : { settings: { optional: true } }) })) } : {}),
        ...(Object.keys(more).length ? { settings: more } : {}),
      };
    }),
    ...(f.after || f.submitterCol ? { settings: { ...(f.after ? { after: f.after } : {}), ...(f.submitterCol ? { name_of_signed_in_person_goes_to: name(f.submitterCol) } : {}) } } : {}),
  };
}

/** The new table is still exactly as it was made: same content, whatever the order of keys or an app that saved it unchanged.
 *  Empty `fills` and `when` of a form count as absent: undo leaves them as {}. */
export function sameTable(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameTable(x, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
  const none = (k: string, v: unknown): unknown => ((k === 'fills' || k === 'when') && v && typeof v === 'object' && !Object.keys(v).length ? undefined : v);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => sameTable(none(k, (a as Obj)[k]), none(k, (b as Obj)[k])));
}
