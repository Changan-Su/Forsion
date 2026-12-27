/**
 * manage_widget on a widget that records into one of the user's tables (contracts/widgetLink.ts): the record becomes a row,
 * written by the table tools' writer, so approval, the count per reply, undo and the change card are the same. When the table
 * or a column cannot be used, nothing is recorded anywhere and the result says why.
 */
import { randomUUID } from 'node:crypto';
import { columnFor, matchFields, parseWidgetLink, viewDefaults, type WidgetTableLink } from '../../contracts/widgetLink.js';
import type { CellValue, DbFile } from '../../contracts/db/types.js';
import type { ToolContext } from '../toolTypes.js';
import { createTableFile, readLinked, TableGoneError, tablePath, tableSource } from '../../services/tableStore.js';
import { computedRows, inViewOrder, isComputedCol, kindOf, savedViews, shownCell, TableInputError } from '../../services/tableQuery.js';
import { applyFilters } from '../../contracts/db/viewQuery.js';
import type { DbViewFilter } from '../../contracts/db/types.js';
import { FieldsError, findLinkedTable, linkWidget, widgetFields, type LinkedTable } from '../../services/widgetTables.js';
import { readWidget, readWidgetData, WidgetError, type WidgetInfo, type WidgetPlace } from '../../services/widgetStore.js';
import type { TableAction } from '../../services/tableChanges.js';
import { selectedVault } from './amadeus.js';
import { failText, fence, gateAction, isDefaultCalendarCopy, resolveTable, sourceFor, writeRows, type TableGate } from './tables.js';

type Args = Record<string, any>;
const LINKED_WRITES = new Set(['set_record', 'delete_record']);

const why = (t: Exclude<LinkedTable, { status: 'ok' }>, link: WidgetTableLink): string => {
  const table = fence({ table: link.name, ...(link.vaultName ? { vault: link.vaultName } : {}) });
  return t.status === 'gone' ? `the table this widget records into was deleted; it is in the trash of the user's library, and they can restore it there or link another table.\n${table}`
    : t.status === 'elsewhere' ? `the table this widget records into is not in the library that is open; it was linked in another one, named below. Do not say it was deleted. The user can open that library.\n${table}`
    : `the table this widget records into cannot be read right now: it may not have synced to this computer yet. Do not say it was deleted.\n${table}`;
};
const NOT = 'Error: Not recorded: ';
const TELL = 'Nothing was saved anywhere, also not in the card. Tell the user it was not recorded and why.';

const CHANGED = `${NOT}where this widget records was changed after the user was asked. Call this tool again; the user will see the current rows.\n${TELL}`;
const viewOf = (db: DbFile, link: WidgetTableLink) => (link.view ? savedViews(db).find((v) => v.id === link.view) : undefined);

/** set_record / delete_record → what happens to the table. */
function actionFor(args: Args, db: DbFile, link: WidgetTableLink): TableAction {
  if (args.action === 'delete_record') return { action: 'delete', ids: [String(args.record_id ?? '')] };
  const fields = args.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) throw new TableInputError('A record needs at least one field.');
  const set: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(fields as Record<string, unknown>)) {
    const known = link.fields.find((x) => x.f === f);
    const col = known ? db.columns.find((c) => c.id === known.c) : columnFor(db, f);
    if (!col) {
      throw new TableInputError(known ? 'The column this field goes into is no longer in the table. The user can choose another one on the card.' : 'This field has no column in the table.',
        { field: f, ...(known ? { column: known.n } : { columns: db.columns.map((c) => c.name) }) });
    }
    if (Object.hasOwn(set, col.id)) throw new TableInputError('Two fields go into the same column.', { column: col.name });
    set[col.id] = v;
  }
  if (args.record_id !== undefined) return { action: 'edit', edits: [{ ids: [String(args.record_id)], set }], newOptions: args.allow_new_options === true };
  const given = Object.fromEntries(Object.entries(set).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length))) as Record<string, CellValue>;
  return { action: 'add', rows: [{ ...set, ...viewDefaults(db, viewOf(db, link) as { filters?: DbViewFilter[] } | undefined, given, kindOf) }], newOptions: args.allow_new_options === true };
}

/** Linked, and this call would write: the gate. null = nothing to do with a table; the tool itself refuses what it cannot do. */
export async function widgetTableGate(args: Args, ctx: { sessionId: string; runId: string; widgetPlace?: WidgetPlace }): Promise<TableGate | { error: string } | null> {
  if (!args || !LINKED_WRITES.has(String(args.action))) return null;
  let link: WidgetTableLink | null;
  // The same lookup as when the call runs. Without a place nothing is asked here, and the call is then refused as not confirmed.
  if (!ctx.widgetPlace) return null;
  try { link = readWidgetData(readWidget(ctx.widgetPlace, String(args.id ?? '').trim())).link; } catch { return null; }
  if (!link) return null;
  const found = await findLinkedTable(tableSource(selectedVault()), link);
  if (found.status !== 'ok') return { error: `${NOT}${why(found, link)}\n${TELL}` };
  try {
    return await gateAction(actionFor({ ...args, fields: unwrap(args.fields) }, found.db, link), async () => found, ctx, link.t);
  } catch (e) { return { error: notRecorded(e) }; }
}
function unwrap(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}
const notRecorded = (e: unknown): string => {
  if (e instanceof TableInputError || e instanceof TableGoneError) return `${failText(e).replace(/^Error: /, NOT)}\n${TELL}`;
  throw e;
};

/** null = not linked: the caller records in the card as before. */
export async function writeLinked(w: WidgetInfo, args: Args, ctx: ToolContext): Promise<string | null> {
  const { link } = readWidgetData(w);
  // The user said yes to a row of a table; it must not end up in the card instead.
  if (!link) return ctx.approvedChange ? CHANGED : null;
  if (w.manifest.deletedAt) throw new WidgetError(`widget "${w.manifest.name}" is deleted; restore it first`);
  const found = await findLinkedTable(tableSource(selectedVault(ctx)), link);
  if (found.status !== 'ok') return `${NOT}${why(found, link)}\n${TELL}`;
  try {
    const action = actionFor({ ...args, fields: unwrap(args.fields) }, found.db, link);
    if (ctx.userConfirmedCall && !ctx.approvedChange) return CHANGED; // linked after the user was asked
    const same = JSON.stringify([link.t, link.view, link.fields]);
    const text = await writeRows(found.src, found.rel, action, ctx, { tableId: link.t, check: () => {
      const now = readWidgetData(w).link;
      if (JSON.stringify([now?.t, now?.view, now?.fields]) !== same) throw new TableInputError('The table this widget records into, or the column a field goes into, changed meanwhile. Call this tool again.');
    } });
    return text.startsWith('Error') ? `${text.replace(/^Error: /, NOT)}\n${TELL}` : text.startsWith('Table change') ? `Recorded in the table this widget is linked to.\n${text}` : text;
  } catch (e) { return notRecorded(e); }
}

/** The rows a linked card shows, for `read`. */
export async function readLinkedRecords(w: WidgetInfo, ctx: ToolContext, most: number): Promise<string | null> {
  const { link, rows: own } = readWidgetData(w);
  if (!link) return null;
  const extra = own.length ? `\n${own.length} older record(s) are still only in the card; the user can move them from the card's menu.` : '';
  const found = await findLinkedTable(tableSource(selectedVault(ctx)), link);
  if (found.status !== 'ok') return `This widget records into a table, but ${why(found, link)}${extra}`;
  const { db } = found;
  const links = await readLinked(found.src, db);
  const { rows, unknown } = computedRows(db, links);
  const view = viewOf(db, link) as { filters?: DbViewFilter[]; filterMode?: string } | undefined;
  const kinds = (id: string) => { const c = db.columns.find((x) => x.id === id); return c ? kindOf(c) : null; };
  // The same rows in the same order as on the card: the first ones of a sorted view, else the newest.
  const { rows: hit, sorted } = inViewOrder(db, viewOf(db, link), applyFilters(rows, view?.filters, kinds, view?.filterMode), links);
  const cols = db.columns.filter((c) => !unknown.has(c.id));
  const lost = link.view && !view ? ' The view it showed was deleted, so these are all rows of the table.' : '';
  return `This widget records into a table (records are its rows; set_record adds one there). ${hit.length} rows, in ${sorted ? 'the order of the view' : 'table order'}${hit.length > most ? `, ${sorted ? 'first' : 'last'} ${most}` : ''}.${lost}${extra}\n${fence({
    table: link.name, path: found.rel, ...(link.viewName ? { view: link.viewName } : {}),
    fields: link.fields.map((x) => ({ field: x.f, column: db.columns.find((c) => c.id === x.c)?.name ?? null })),
    columns: cols.map((c) => ({ name: c.name, type: c.type, ...(c.options?.length ? { options: c.options.slice(0, 40) } : {}), ...(isComputedCol(c) ? { readOnly: true } : {}) })),
    rows: (sorted ? hit.slice(0, most) : hit.slice(-most)).map((r) => ({ id: r.id, cells: Object.fromEntries(cols.map((c) => [c.name, shownCell(c, r.cells[c.id], links)] as const).filter(([, v]) => v !== null && v !== '')) })),
  })}`;
}

/** link_table: an existing table, or a new one. */
export async function linkTable(w: WidgetInfo, args: Args, ctx: ToolContext): Promise<string> {
  const fields = unwrap(args.fields_to_columns);
  if (fields !== undefined && fields !== null && (typeof fields !== 'object' || Array.isArray(fields) || Object.values(fields).some((x) => typeof x !== 'string'))) return 'Error: fields_to_columns must be an object of field → column name.';
  const made = args.new_table != null && args.new_table !== '';
  if (w.manifest.deletedAt) throw new WidgetError(`widget "${w.manifest.name}" is deleted; restore it first`);
  if (made === !!args.table) return 'Error: link_table needs either table (an existing one) or new_table.';
  const unmatched = (e: FieldsError, table: Record<string, unknown>): string => `Error: Not linked: some fields of this card have no column of the same name. If it is clear which column each one means, call link_table again with fields_to_columns; otherwise ask the user once.\n${fence({ ...table, fieldsWithoutColumn: e.unmatched, columns: e.columns.map((c) => ({ name: c.name, type: c.type })) })}`;
  try {
    const src = sourceFor(ctx);
    let rel: string;
    if (made) {
      if (w.manifest.entry !== 'widget.json') throw new WidgetError('only a native widget (made with intelligent_ui) can record into a table; an HTML widget cannot');
      const db = newTable(unwrap(args.new_table));
      // Checked before the file exists: a refusal must not leave an empty table behind.
      const match = matchFields(db, widgetFields(w), (fields ?? {}) as Record<string, string>);
      if (match.unmatched.length) return unmatched(new FieldsError(match.unmatched, db.columns), { newTable: db.name });
      rel = tablePath(`${db.name}.db`);
      if (!parseWidgetLink({ v: 1, t: db.tableId, db: rel, name: db.name, fields: match.fields, at: '' })) throw new TableInputError('A field name is too long (80 characters at most).');
      if (await isDefaultCalendarCopy(src, rel)) throw new TableInputError('That name belongs to the default calendar; choose another.');
      await createTableFile(src, rel, db, ctx.runId);
    } else rel = await resolveTable(src, args.table);
    try {
      const r = await linkWidget(w, src, rel, { view: made || args.view === undefined ? undefined : String(args.view), fields: (fields ?? undefined) as Record<string, string> | undefined, strict: true });
      const got = r.link.fields.map((x) => ({ field: x.f, column: x.n }));
      return [
        `Linked widget (id ${w.manifest.id}) to ${made ? 'a new table' : 'the table'}. From now on its records are the rows of that table: set_record adds a row there.`,
        r.own ? `${r.own} older record(s) stay in the card for now. The card itself asks the user whether to move them; do not move or re-enter them.` : '',
        fence({ table: r.link.name, path: rel, ...(r.link.viewName ? { view: r.link.viewName } : {}), fields: got }),
      ].filter(Boolean).join('\n');
    } catch (e) {
      if (e instanceof FieldsError) return unmatched(e, { path: rel });
      if (made) return `${failText(e)}\nThe new table was created but the widget is not linked to it. To try again, link the table at this path instead of making another one.\n${fence({ path: rel })}`;
      throw e;
    }
  } catch (e) {
    if (e instanceof WidgetError) throw e;
    return failText(e);
  }
}

const COLUMN_TYPES = ['text', 'number', 'date', 'select', 'multiselect', 'checkbox', 'url'];
function newTable(raw: unknown): DbFile {
  const spec = raw as { name?: unknown; columns?: unknown } | null;
  const name = String(spec?.name ?? '').trim();
  if (!name || name.length > 80 || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || name.startsWith('.')) throw new TableInputError('new_table needs a name that can be a file name.');
  const cols = Array.isArray(spec?.columns) ? spec.columns as Array<Record<string, unknown>> : [];
  if (!cols.length || cols.length > 30) throw new TableInputError('new_table needs 1 to 30 columns.');
  const columns = cols.map((c) => {
    const type = String(c?.type ?? 'text'), label = String(c?.name ?? '').trim();
    if (!label) throw new TableInputError('Every column needs a name.');
    if (!COLUMN_TYPES.includes(type)) throw new TableInputError(`Column types: ${COLUMN_TYPES.join(', ')}.`, { column: label, type });
    const options = Array.isArray(c.options) ? [...new Set(c.options.map((o) => String(o).trim()).filter(Boolean))].slice(0, 100) : [];
    return { id: randomUUID().replace(/-/g, '').slice(0, 8), name: label, type, ...(type === 'select' || type === 'multiselect' ? { options } : {}) };
  });
  if (new Set(columns.map((c) => c.name.toLowerCase())).size !== columns.length) throw new TableInputError('Two columns have the same name.');
  return { version: 2, name, columns, rows: [], tableId: randomUUID() };
}
