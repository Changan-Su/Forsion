/**
 * Structured data the table tools (tools/builtin/tables.ts) attach to a tool result as `metadata`. It never reaches the
 * model: clients draw cards from it, on any device that has the message.
 *  - `metadata.tableChange`: what one add / edit / delete call did. The change card is a record of that moment.
 *  - `metadata.tableDesign`: a table one call made, or what one call changed in the setup of a table. Kept apart from
 *    tableChange, which older clients draw as rows.
 *  - `metadata.dbCard`: where a query looked, ready to be used as the table widget's params.
 * Every name and value here comes from the user's table (possibly typed by someone else): draw it as plain text.
 */
import type { CellValue } from './db/types.js';
import { parseWidgetCardLink, type WidgetCardLink } from './widgetLink.js';

export interface TableColumnInfo {
  id: string;
  name: string;
  type: string;
  prefix?: string;
  precision?: number;
  unitPrefix?: string;
  unitSuffix?: string;
  /** Chip colour of each option that appears in the rows: a colour name the user picked, else its place in the option list. */
  chips?: Record<string, string | number>;
}

export interface TableRowInfo {
  id: string;
  /** Column id → value to show. Linked rows are already titles. */
  cells: Record<string, CellValue>;
}

export interface TableRowEdit extends TableRowInfo {
  /** `cells` holds the row after the edit; these are the cells that changed. */
  changed: Array<{ col: string; before: CellValue; after: CellValue }>;
}

export interface TableRows {
  /** The columns worth showing, in table order (the first column of the table is always there). */
  columns: TableColumnInfo[];
  added: TableRowInfo[];
  edited: TableRowEdit[];
  deleted: TableRowInfo[];
  /** Real totals: the lists above may be cut. */
  counts: { added: number; edited: number; deleted: number };
  /** Options this change adds to a select column. */
  newOptions?: Array<{ col: string; name: string; values: string[] }>;
}

export interface TableChange extends TableRows {
  v: 1;
  /** Journal entry on the device that made the change; POST /agent/sessions/:id/table-changes/undo takes it. */
  changeId: string;
  /** Vault-relative path. */
  db: string;
  /** Online library id; absent for a local vault. */
  vault?: string;
  /** Table name at that moment. */
  name: string;
  tableId?: string;
}

/** The rows an approval card lists before the user agrees (approval_request.table). */
export interface TableApproval extends TableRows {
  v: 1;
  action: 'add' | 'edit' | 'delete';
  name: string;
  db: string;
  /** Rows where the edit replaces something already written. */
  overwrites: number;
}

export interface TableUndoResult {
  /** Cells put back. */
  restored: number;
  /** Added rows taken out again. */
  removed: number;
  /** Deleted rows put back in place. */
  reinserted: number;
  /** Cells and rows left alone because they changed after the agent wrote them. */
  kept: number;
  /** The undo included making the table: it is removed now, it stayed because it had changed since, or it could not be removed
   *  this time and undo can be tried again. */
  table?: 'removed' | 'kept' | 'failed';
}

/** What undo would show to visitors of a published view again. */
export interface TableExposure {
  view: string;
  form?: boolean;
  /** `unknown`: it could not be found out whether the view is published. */
  state: 'live' | 'unknown';
  /** Columns, or for a form questions, that come back into sight. */
  cols: string[];
  /** Rows that come back into sight, and the columns they have something in. */
  rows: number;
  rowCols: string[];
}

/** `metadata.tableDesign`: a table the agent made. Next to it comes a `dbCard` that opens the new table. */
export interface TableDesign {
  v: 1;
  action: 'create';
  /** Journal entry, taken by the same undo call as a row change. Absent: this library cannot take the table back from here. */
  changeId?: string;
  db: string;
  vault?: string;
  name: string;
  columns: number;
  views: number;
}

/** One thing a call changed in the setup of a table, as one line of a card. Names are the user's: draw them as plain text. */
export interface DesignLine {
  k: 'col+' | 'colname' | 'coltype' | 'colformat' | 'colmove' | 'col-'
    | 'opt+' | 'optname' | 'optmerge' | 'opt-' | 'optorder'
    | 'view+' | 'viewname' | 'view~' | 'view-'
    | 'form~' | 'q+' | 'q~' | 'qmove' | 'q-';
  /** The column, view or question it is about. */
  name: string;
  /** New name, option or question text; for coltype the new type. */
  to?: string;
  /** The option, or for coltype the old type. */
  from?: string;
  /** Column or view type, as the agent's tools call it. */
  type?: string;
  /** Options. */
  values?: string[];
  /** Colour of `from` and `values` (see TableColumnInfo.chips). */
  chips?: Record<string, string | number>;
  /** colname: formulas that changed along. coltype: cells that carry over whole. col-: rows with content. opt-, optname, optmerge: rows
   *  that use the option. q-: answers that stay in the table. q+, qmove: place in the form, from 1. */
  n?: number;
  /** view+: the column it is grouped by. colmove: the column it now follows (`to`: only in this view). Lines about a question: the
   *  form, when the table has several. */
  by?: string;
  /** Which settings changed. q+: `required`, `show_if`, `ask_more`. */
  what?: string[];
  /** The form a question or its settings belong to. */
  form?: string;
  /** Questions that lost their condition through this and are now always asked. */
  open?: string[];
}
export const DESIGN_LINE_KINDS: ReadonlySet<string> = new Set<DesignLine['k']>(['col+', 'colname', 'coltype', 'colformat', 'colmove', 'col-', 'opt+', 'optname', 'optmerge', 'opt-', 'optorder', 'view+', 'viewname', 'view~', 'view-', 'form~', 'q+', 'q~', 'qmove', 'q-']);

/** `metadata.tableDesign` of a call that changed a table's setup. Rows it changed along the way are counted in its lines. */
export interface TableSetupChange {
  v: 1;
  action: 'change';
  changeId: string;
  db: string;
  vault?: string;
  name: string;
  tableId?: string;
  lines: DesignLine[];
  /** Selector of the form that was changed: what the open button leads to. */
  form?: string;
}

/** Cells that go away or do not carry over whole. */
export interface DesignLoss {
  k: 'delete' | 'convert';
  /** Column name. */
  col: string;
  /** convert: the types, as the agent's tools call them. */
  from?: string;
  to?: string;
  /** Name of the first column: `title` below is its value. */
  head: string;
  /** `after` is absent when nothing is shown any more; the text stays in the file. */
  rows: Array<{ title: string; before: CellValue; after?: CellValue }>;
  /** Real total: `rows` may be cut. */
  total: number;
  /** convert: cells that carry over whole. */
  whole?: number;
}
/** Something that uses a column that is about to be deleted. */
export interface DesignUse {
  k: 'question' | 'formula' | 'lookup' | 'view' | 'table' | 'widget' | 'automation';
  /** The formula or lookup column, view, form, other table, widget or automation. */
  name: string;
  /** question: its place in the form. */
  n?: number;
  /** The column, when the call deletes several. */
  col?: string;
}
/** What an approval card shows for a change of a table's setup (approval_request.table). An older client does not know the
 *  action and shows the text preview, which lists the same. */
export interface TableSetupApproval {
  v: 1;
  action: 'design';
  name: string;
  db: string;
  lines: DesignLine[];
  loss: DesignLoss[];
  uses: DesignUse[];
  /** Some places that may use the column could not be read. */
  unchecked?: true;
  /** People outside see the change at once (`live`), or that could not be found out (`unknown`). `views`: which ones; `form`: all of them are forms.
   *  `maybe`: next to live ones, those it could not be found out for. */
  published?: { state: 'live' | 'unknown'; form: boolean; views: string[]; maybe?: string[] };
}
export type TableCardApproval = TableApproval | TableSetupApproval;

/** Params of the table widget (core-database-views). Kept flat: component params allow 1 KB and 4 levels. */
export interface DbCardParams {
  v: 1;
  db: string;
  vault?: string;
  /** The query named this saved view and added nothing to it; then f / m / s are absent. */
  view?: string;
  f?: Array<{ c: string; o: string; v?: string | number | boolean | string[] }>;
  m?: 'and' | 'or';
  s?: Array<{ c: string; d: 'asc' | 'desc' }>;
  /** line = a chart whose groups are days. */
  as?: 'table' | 'chart' | 'line' | 'calendar' | 'board';
  by?: string;
  sum?: string;
  was?: { n: number; sum?: number };
  /** The table's own id (DbFile.tableId), when it has one: another table at the same path is not drawn. */
  t?: string;
  /** The query worked, but its conditions do not fit a card: no card for this table, not an earlier one either. */
  none?: true;
}

export const DB_CARD_MAX_BYTES = 1024;

/** Rows one reply may add or edit before every further change to a table has to be confirmed. */
export const TABLE_FREE_ROWS = 20;
/** Rows one call may touch. */
export const TABLE_CALL_MAX_ROWS = 200;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `metadata.tableChange` as read back from a stored message; anything malformed → null. */
export function parseTableChange(raw: unknown): TableChange | null {
  if (!isObj(raw) || raw.v !== 1 || typeof raw.changeId !== 'string' || typeof raw.db !== 'string' || typeof raw.name !== 'string') return null;
  return rowsOk(raw) ? (raw as unknown as TableChange) : null;
}

export function parseTableDesign(raw: unknown): TableDesign | null {
  if (!isObj(raw) || raw.v !== 1 || raw.action !== 'create' || typeof raw.db !== 'string' || typeof raw.name !== 'string' ||
    typeof raw.columns !== 'number' || typeof raw.views !== 'number' || !['undefined', 'string'].includes(typeof raw.changeId) || !['undefined', 'string'].includes(typeof raw.vault)) return null;
  return raw as unknown as TableDesign;
}

const texts = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
const maybe = (v: unknown, ok: (v: unknown) => boolean): boolean => v === undefined || ok(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number';
const lineOk = (x: unknown): boolean => isObj(x) && isText(x.k) && DESIGN_LINE_KINDS.has(x.k) && isText(x.name) && ['to', 'from', 'type', 'by', 'form'].every((k) => maybe(x[k], isText)) &&
  maybe(x.n, isNum) && ['values', 'what', 'open'].every((k) => maybe(x[k], texts)) && maybe(x.chips, isObj);

export function parseTableSetupChange(raw: unknown): TableSetupChange | null {
  if (!isObj(raw) || raw.v !== 1 || raw.action !== 'change' || !isText(raw.changeId) || !isText(raw.db) || !isText(raw.name) || !maybe(raw.vault, isText) || !maybe(raw.form, isText) ||
    !Array.isArray(raw.lines) || !raw.lines.length || !raw.lines.every(lineOk)) return null;
  return raw as unknown as TableSetupChange;
}

function parseSetupApproval(raw: Record<string, unknown>): TableSetupApproval | null {
  const loss = (x: unknown): boolean => isObj(x) && (x.k === 'delete' || x.k === 'convert') && isText(x.col) && isText(x.head) && isNum(x.total) && maybe(x.from, isText) && maybe(x.to, isText) && maybe(x.whole, isNum) &&
    Array.isArray(x.rows) && x.rows.every((r) => isObj(r) && isText(r.title));
  const use = (x: unknown): boolean => isObj(x) && isText(x.k) && isText(x.name) && maybe(x.n, isNum) && maybe(x.col, isText);
  const pub = (x: unknown): boolean => isObj(x) && (x.state === 'live' || x.state === 'unknown') && texts(x.views) && maybe(x.maybe, texts);
  return isText(raw.name) && Array.isArray(raw.lines) && raw.lines.length && raw.lines.every(lineOk) && Array.isArray(raw.loss) && raw.loss.every(loss) &&
    Array.isArray(raw.uses) && raw.uses.every(use) && maybe(raw.published, pub) ? (raw as unknown as TableSetupApproval) : null;
}

export function parseTableApproval(raw: unknown): TableCardApproval | null {
  if (isObj(raw) && raw.v === 1 && raw.action === 'design') return parseSetupApproval(raw);
  if (!isObj(raw) || raw.v !== 1 || typeof raw.name !== 'string' || !['add', 'edit', 'delete'].includes(String(raw.action))) return null;
  return rowsOk(raw) ? (raw as unknown as TableApproval) : null;
}

function rowsOk(raw: Record<string, unknown>): boolean {
  const list = (v: unknown, extra: (row: Record<string, unknown>) => boolean = () => true): boolean =>
    Array.isArray(v) && v.every((r) => isObj(r) && typeof r.id === 'string' && isObj(r.cells) && extra(r));
  return isObj(raw.counts) && [raw.counts.added, raw.counts.edited, raw.counts.deleted].every((n) => typeof n === 'number') &&
    Array.isArray(raw.columns) && raw.columns.every((c) => isObj(c) && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.type === 'string') &&
    (raw.newOptions === undefined || (Array.isArray(raw.newOptions) && raw.newOptions.every((o) => isObj(o) && typeof o.name === 'string' && Array.isArray(o.values)))) &&
    list(raw.added) && list(raw.deleted) &&
    list(raw.edited, (r) => Array.isArray(r.changed) && r.changed.every((c) => isObj(c) && typeof c.col === 'string'));
}

export const TABLE_WRITE_TOOLS: ReadonlySet<string> = new Set(['amadeus_add_rows', 'amadeus_edit_rows', 'amadeus_delete_rows']);
/** Tools of a widget that can record into a table (contracts/widgetLink.ts). */
export const WIDGET_LINK_TOOLS: ReadonlySet<string> = new Set(['manage_widget', 'intelligent_ui']);
export const TABLE_QUERY_TOOL = 'amadeus_query_table';
export const TABLE_CREATE_TOOL = 'amadeus_create_table';
export const TABLE_SETUP_TOOL = 'amadeus_change_table';

/** Added to a turn that asks for a visual: figures from the user's own table are drawn by the table card. */
export const TABLE_CHART_NOTE = 'Exception: a chart, calendar or board of rows in one of the user\'s tables is drawn by `amadeus_query_table` with show_as (load the table tools if needed). That card is the visual that was asked for: do not add another one for the same figures.';

/** The chat ends up with a table drawn as a chart, calendar or board. Same rule as the client (tableCardPlan.ts): one card per
 *  table, the last query wins, and a table that was also changed has its change card instead. */
export function tableChartShown(results: Array<{ name?: string; isError?: boolean; metadata?: unknown }>): boolean {
  const last = new Map<string, DbCardParams['as']>();
  const changed = new Set<string>();
  for (const r of results) {
    if (!r?.name || r.isError) continue;
    const { dbCard, tableChange: rows, tableSetup } = tableResultMeta(r.name, r.metadata), tableChange = rows ?? tableSetup;
    if (dbCard) last.set(`${dbCard.vault ?? ''}|${dbCard.db}`, dbCard.none ? undefined : dbCard.as);
    if (tableChange) changed.add(`${tableChange.vault ?? ''}|${tableChange.db}`);
  }
  return [...last].some(([key, as]) => !!as && as !== 'table' && !changed.has(key));
}

/** What a client keeps of a table tool's result metadata. Only the table tools are read: any other tool (a plugin, an MCP
 *  server) naming its metadata the same way gets nothing. */
export function tableResultMeta(tool: string, metadata: unknown): { tableChange?: TableChange; tableDesign?: TableDesign; tableSetup?: TableSetupChange; dbCard?: DbCardParams; widgetLink?: WidgetCardLink } {
  if (!isObj(metadata)) return {};
  if (WIDGET_LINK_TOOLS.has(tool)) {
    const widgetLink = parseWidgetCardLink(metadata.widgetLink), change = tool === 'manage_widget' ? parseTableChange(metadata.tableChange) : null;
    return { ...(widgetLink ? { widgetLink } : {}), ...(change ? { tableChange: change } : {}) };
  }
  if (TABLE_WRITE_TOOLS.has(tool)) {
    const tableChange = parseTableChange(metadata.tableChange);
    return tableChange ? { tableChange } : {};
  }
  if (tool === TABLE_SETUP_TOOL) {
    const tableSetup = parseTableSetupChange(metadata.tableDesign);
    return tableSetup ? { tableSetup } : {};
  }
  if (tool !== TABLE_QUERY_TOOL && tool !== TABLE_CREATE_TOOL) return {};
  const design = tool === TABLE_CREATE_TOOL ? parseTableDesign(metadata.tableDesign) : null;
  const card = metadata.dbCard;
  const fits = isObj(card) && card.v === 1 && typeof card.db === 'string' && JSON.stringify(card).length <= DB_CARD_MAX_BYTES;
  return { ...(design ? { tableDesign: design } : {}), ...(fits ? { dbCard: card as unknown as DbCardParams } : {}) };
}
