/**
 * Changing the setup of a table for the agent (amadeus_change_table): columns, options, views, form questions. Pure.
 *
 * `planSetup` is the one place that knows what a call does. The approval gate runs it to see whether to ask and what the card
 * lists, the write runs it again under the lock on the newest content, and both compare what comes out (services/tableChanges.ts
 * `withinApproved`). It throws when any change is wrong, so a call is written whole or not at all.
 *
 * What it cannot know by itself (is a view published, who else uses a column) is asked for with `NeedsFacts`: the caller looks it
 * up outside the lock and runs it again.
 *
 * Every change goes through the functions the app itself uses (contracts/db). They leave alone what they do not know, and so
 * does this file: nothing is parsed and rebuilt.
 */
import { deleteColumn, insertColumn, moveColumn, renameKeepingTitles } from '../contracts/db/columnOps.js';
import { convertColumn, previewConvert, splitLabels, type ConvertTarget } from '../contracts/db/convert.js';
import { closeFill, mapView, setWhen, settleWhen } from '../contracts/db/formSetup.js';
import { fillCols, formColumns, formFields, formLabel, isFillable, keepNewColumnsOut, pinFields, publicForm, submitterCols, whenOf, withFields, withKeep, type FormKeep } from '../contracts/db/formView.js';
import { addOptions, mergeOption, optionUsage, removeOption, renameOption } from '../contracts/db/options.js';
import { projectView } from '../contracts/db/publishView.js';
import { stampUpdatedRows } from '../contracts/db/stamp.js';
import { patchDbView, selectorForView, viewsOf, type CellValue, type DbColumn, type DbFile, type DbView } from '../contracts/db/types.js';
import { diffDb, type UndoPatch } from '../contracts/db/undo.js';
import { orderColumns } from '../contracts/db/viewCols.js';
import type { DesignLine, DesignLoss, DesignUse, TableSetupApproval } from '../contracts/tableChange.js';
import {
  absent, addDesignedView, designColumn, DESIGN_COLUMN_TYPES, fail, flag, freshId, items, low, MAX_OPTIONS, oddOption, openFills, optionOf, record, spoken, STORED, text, texts, unwrapJson, VIEW_KEYS, viewHead, viewLook, viewRows,
} from './tableDesign.js';
import type { ApprovedChange } from './tableChanges.js';
import { columnUses, optionInViews } from './tableUses.js';
import { baseType, findColumn, findView, rowTitle, shownCell, type LinkedTables } from './tableQuery.js';

export const SETUP_MAX_CHANGES = 50;
export const SETUP_OPS = [
  'add_column', 'edit_column', 'move_column', 'delete_column', 'edit_options', 'add_view', 'edit_view', 'delete_view', 'edit_form', 'set_question', 'remove_question', 'move_question',
] as const;
/** Column types a filled column can be changed to; the others are set up when the column is made. */
const CONVERT_TO = ['text', 'number', 'checkbox', 'date', 'select', 'multiselect', 'url'];
const VALUE_TYPES = new Set(['text', 'number', 'checkbox', 'todo', 'date', 'calendarDate', 'select', 'multiselect', 'url']);
/** Rows of cells an approval card carries; its totals are always the real ones. */
const LOSS_ROWS = 500;

/** Whether a view is open to other people. `keep`: the settings of a published form the server holds, for a table that lost them. */
export interface PublishInfo { state: 'none' | 'live' | 'unknown'; keep?: FormKeep }
export interface ColumnUses { uses: DesignUse[]; /** Every place was read. */ complete: boolean }
export interface SetupFacts {
  /** View id → what is known. */
  publish: Map<string, PublishInfo>;
  /** Column id → uses outside this table. */
  uses: Map<string, ColumnUses>;
}
export interface SetupContext {
  /** The same id for the same key, however often the plan runs: a replay after a conflict must not make a second column. */
  newId(key: string): string;
  locale?: string;
  /** links_to as given → the table it names. */
  linked: ReadonlyMap<string, { rel: string; db: DbFile }>;
  links: LinkedTables;
  /** Path of this table in the library. */
  self: string;
  facts: SetupFacts;
  now?: Date;
}
/** Look these up and run the plan again. */
export class NeedsFacts extends Error {
  constructor(readonly views: string[], readonly columns: string[]) { super('More has to be known about the table first.'); }
}

/** One thing that was done: the line it belongs to on the card, and where it touched the table. */
export interface SetupStep { line: number; patch: UndoPatch }
export type SetupAsk = 'delete_column' | 'convert' | 'remove_option' | 'merge_option' | 'delete_view' | 'published';
export interface SetupPlan {
  /** The table afterwards. */
  db: DbFile;
  lines: DesignLine[];
  steps: SetupStep[];
  /** Why the user has to agree, whatever the approval mode. */
  asks: SetupAsk[];
  loss: DesignLoss[];
  uses: DesignUse[];
  unchecked: boolean;
  published?: TableSetupApproval['published'];
  /** Rows with a changed cell. */
  rows: number;
  /** Selector of the form that was changed last. */
  form?: string;
  /** What the user would agree to, for `withinApproved`. */
  seen: string[];
}

type Obj = Record<string, unknown>;
const blank = (v: CellValue | undefined): boolean => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length);
const has = (o: Obj, k: string): boolean => Object.hasOwn(o, k) && o[k] !== undefined;
const uniqueIds = (list: Array<{ id: string }> | undefined): boolean => new Set((list ?? []).map((x) => x.id)).size === (list ?? []).length;
const target = (type: string): ConvertTarget => ({ type, base: baseType(type) });
/** An unticked box counts as empty only in a checkbox column; anywhere else false is a value. */
const holds = (c: DbColumn, v: CellValue | undefined): boolean => !blank(v) || (v === false && c.type !== 'checkbox' && c.type !== 'todo');
const filled = (db: DbFile, col: DbColumn): number => db.rows.filter((r) => holds(col, r.cells[col.id])).length;
const chipOf = (c: DbColumn, option: string): string | number => c.optionColors?.[option] ?? c.options?.indexOf(option) ?? -1;

export function planSetup(input: DbFile, raw: unknown, ctx: SetupContext): SetupPlan {
  if (input.source) fail('The columns of this table are properties of notes, so its setup cannot be changed here. Ask the user to change it in the app.');
  // Undo finds rows, columns and views by id.
  if (![input.rows, input.columns, input.views].every(uniqueIds)) fail('Two rows, columns or views of this table share an id, so a change could not be taken back. Nothing was changed; ask the user to repair the table in the app.');
  const changes = items(raw, 'changes') ?? [];
  if (!changes.length) fail(`changes needs at least one change: a list of objects with op (${SETUP_OPS.join(', ')}).`);
  if (changes.length > SETUP_MAX_CHANGES) fail(`At most ${SETUP_MAX_CHANGES} changes in one call.`);
  // An old file has no views and shows a default one. Write that down first: a view added next to nothing would replace it.
  const start: DbFile = input.views?.length ? input : { ...input, views: viewsOf(input).map((v) => ({ ...v })) };
  const p = new Planner(start, ctx);
  changes.forEach((c, i) => p.run(c, i));
  return p.finish(input);
}

class Planner {
  db: DbFile;
  lines: Array<DesignLine | null> = [];
  steps: SetupStep[] = [];
  asks = new Set<SetupAsk>();
  loss: DesignLoss[] = [];
  uses: DesignUse[] = [];
  unchecked = false;
  form?: string;
  seen = new Set<string>();
  /** Column made by this call → its line: a question about it takes that line over. */
  private made = new Map<string, number>();
  /** Ids given out here → a name that is the same on every run, for what the user agreed to. */
  private fresh = new Map<string, string>();
  private pinned = new Set<string>();
  private where = '';
  private op = '';

  constructor(readonly start: DbFile, readonly ctx: SetupContext) { this.db = start; }

  run(raw: unknown, i: number): void {
    this.where = `changes[${i}]`;
    const v = unwrapJson(raw) as Obj;
    this.op = v && typeof v === 'object' && !Array.isArray(v) ? String(v.op ?? '') : '';
    const keys = (...k: string[]): Obj => record(v, this.where, ['op', ...k]);
    const ids = (() => { let n = 0; return () => { const key = `${i}.${n++}`, id = this.ctx.newId(key); this.fresh.set(id, `<new ${key}>`); return id; }; })();
    const before = this.steps.length;
    switch (this.op) {
      case 'add_column': this.addColumn(keys('name', 'type', 'options', 'links_to', 'multiple', 'after'), ids); break;
      case 'edit_column': this.editColumn(keys('column', 'name', 'type', 'split', 'precision', 'unit_prefix', 'unit_suffix')); break;
      case 'move_column': this.moveColumn(keys('column', 'after', 'view')); break;
      case 'delete_column': this.deleteColumn(keys('column')); break;
      case 'edit_options': this.editOptions(keys('column', 'add', 'rename', 'merge', 'remove', 'order')); break;
      case 'add_view': this.addView(v, ids); break;
      case 'edit_view': this.editView(v); break;
      case 'delete_view': this.deleteView(keys('view')); break;
      case 'edit_form': this.editForm(keys('view', 'title', 'intro', 'submit_text')); break;
      case 'set_question': this.setQuestion(keys('view', 'column', 'label', 'required', 'show_if', 'ask_more', 'after'), ids); break;
      case 'remove_question': this.removeQuestion(keys('view', 'column')); break;
      case 'move_question': this.moveQuestion(keys('view', 'column', 'after')); break;
      default: fail(`${this.where}: op is one of ${SETUP_OPS.join(', ')}.`, { op: v?.op });
    }
    if (this.steps.length === before) fail(`${this.where} (${this.op}) would change nothing: the table is already like that. Leave it out.`);
  }

  /** Take the result of one of the app's functions. They return the same object when there was nothing to do. */
  private step(next: DbFile, line: DesignLine, onto?: number): void {
    if (next === this.db) return;
    next = keepNewColumnsOut(this.db, next);
    const patch = diffDb(this.db, next);
    if (!patch.length) return;
    let at = onto;
    if (at === undefined) at = this.lines.push(line) - 1;
    this.steps.push({ line: at, patch });
    // What the user agrees to: each place the change touches, as it is now.
    for (const s of patch) {
      if (s.t === 'cell') this.see([s.row, s.col, s.was ?? null]);
      else if (s.t === 'colKey') this.see(['col', s.col, s.key, s.was ?? null]);
      else if (s.t === 'viewKey') this.see(['view', s.view, s.key, s.was ?? null]);
      else if (s.t === 'col' && !s.on) this.see(['drop', s.column]);
    }
    this.db = next;
  }
  private see(x: unknown): void {
    let s = JSON.stringify(x);
    for (const [id, name] of this.fresh) s = s.replaceAll(id, name);
    this.seen.add(s);
  }
  private ask(what: SetupAsk, ...seen: unknown[]): void {
    this.asks.add(what);
    this.see(['ask', what, this.where]);
    for (const x of seen) this.see(x);
  }

  // ── Columns ──────────────────────────────────────────────────────────────

  private column(o: Obj, key = 'column'): DbColumn {
    return findColumn(this.db, text(o[key], `${this.where}.${key}`) ?? fail(`${this.where} needs ${key}, the name of the column.`));
  }
  /** Columns are found by id first, then by name: a new name must not equal either of another column. */
  private freeName(name: string, self?: string): void {
    const taken = this.db.columns.find((c) => c.id !== self && (low(String(c.name ?? '')) === low(name) || low(c.id) === low(name)));
    if (taken) fail(`${this.where}: there is already a column with that name.`, { column: name });
  }

  private addColumn(o: Obj, newId: () => string): void {
    const { op: _op, after, ...spec } = o;
    const col = designColumn(spec, this.where, this.ctx, DESIGN_COLUMN_TYPES, false);
    this.freeName(col.name);
    const next = absent(after) ? this.db.columns[this.db.columns.length - 1]! : this.column(o, 'after');
    col.id = freshId(newId, [...this.db.columns, col]);
    this.made.set(col.id, this.lines.length);
    this.step(insertColumn(this.db, '', col, next.id, 'right'), { k: 'col+', name: col.name, type: spoken(col.type) });
  }

  private editColumn(o: Obj): void {
    let col = this.column(o);
    const name = text(o.name, `${this.where}.name`), type = text(o.type, `${this.where}.type`);
    if (name && name !== col.name) {
      this.freeName(name, col.id);
      const next = renameKeepingTitles(this.db, col.id, name);
      const n = next.columns.filter((c, i) => c.id !== col.id && c.formula !== this.db.columns[i]?.formula).length;
      this.step(next, { k: 'colname', name: col.name, to: name, ...(n ? { n } : {}) });
      col = this.db.columns.find((c) => c.id === col.id)!;
    }
    const want = type && spoken(type);
    if (want && want !== spoken(col.type)) this.convert(col, want, flag(o.split, `${this.where}.split`));
    else if (flag(o.split, `${this.where}.split`)) fail(`${this.where}: split is for changing a text column to multiselect.`);
    this.format(this.db.columns.find((c) => c.id === col.id)!, o);
  }

  private convert(col: DbColumn, want: string, split: boolean): void {
    if (!CONVERT_TO.includes(want)) fail(`${this.where}: a column can be changed to ${CONVERT_TO.join(', ')}. For another type add a new column.`, { column: col.name, type: want });
    if (!VALUE_TYPES.has(col.type)) fail(`${this.where}: the type of this column cannot be changed here.`, { column: col.name, type: spoken(col.type) });
    if (col.id === this.db.columns[0]!.id) fail(`${this.where}: the first column is the title of each row; its type stays.`, { column: col.name });
    if (split && (want !== 'multiselect' || col.type !== 'text')) fail(`${this.where}: split is for changing a text column to multiselect.`);
    const to = target(STORED[want] ?? want), look = previewConvert(this.db.rows, col, to, { split }, 0);
    if (look.newOptions.length > MAX_OPTIONS) fail(`${this.where}: that would make ${look.newOptions.length} options out of the text in this column, ${MAX_OPTIONS} at most. It reads more like free text.`, { column: col.name });
    if (look.newOptions.some(oddOption)) fail(`${this.where}: some text in this column cannot be the name of an option.`, { column: col.name });
    // Splitting writes the cells anew: a word that is there twice comes out once. 007 is no longer 007 as a number, and of a very
    // long one the last digits change.
    const bare = (x: string): string => x.replace(/[,，、\s]/g, '');
    if (split || want === 'number') for (const r of this.db.rows) {
      const v = r.cells[col.id];
      if (typeof v !== 'string' || look.affected.some((x) => x.rowId === r.id)) continue;
      const out = split ? splitLabels(v) : Number(v), other = Array.isArray(out) ? out.length > 0 && bare(out.join('')) !== bare(v) : /^\s*[-+]?0\d/.test(v) || v.replace(/\D/g, '').length > 15;
      if (other) look.affected.push({ rowId: r.id, from: v, to: out, fit: 'part' });
    }
    const line: DesignLine = { k: 'coltype', name: col.name, from: spoken(col.type), to: want, n: look.filled - look.affected.length };
    if (look.affected.length) {
      const byId = new Map(this.db.rows.map((r) => [r.id, r]));
      this.ask('convert', ...look.affected.map((c) => ['convert', c.rowId, col.id, c.from]));
      this.loss.push({
        k: 'convert', col: col.name, from: line.from!, to: want, head: this.db.columns[0]!.name, total: look.affected.length, whole: look.filled - look.affected.length,
        rows: look.affected.slice(0, LOSS_ROWS).map((c) => ({ title: rowTitle(this.db, byId.get(c.rowId)!), before: clip(c.from), ...(c.fit === 'none' ? {} : { after: clip(c.to) }) })),
      });
    }
    this.step(convertColumn(this.db, col.id, to, { split }), line);
  }

  private format(col: DbColumn, o: Obj): void {
    if (!['precision', 'unit_prefix', 'unit_suffix'].some((k) => has(o, k))) return;
    if (!['number', 'formula', 'lookup'].includes(col.type)) fail(`${this.where}: precision, unit_prefix and unit_suffix are for number columns.`, { column: col.name, type: spoken(col.type) });
    const next = { ...col };
    if (has(o, 'precision')) {
      const n = o.precision === null ? undefined : Number(o.precision);
      if (n !== undefined && !(Number.isInteger(n) && n >= 0 && n <= 6)) fail(`${this.where}.precision is a whole number from 0 to 6, or null for as many digits as the value has.`);
      if (n === undefined) delete next.precision; else next.precision = n;
    }
    for (const [k, key] of [['unit_prefix', 'unitPrefix'], ['unit_suffix', 'unitSuffix']] as const) if (has(o, k)) {
      const v = text(o[k], `${this.where}.${k}`, 20);
      if (v === undefined) delete next[key]; else next[key] = v;
    }
    this.step({ ...this.db, columns: this.db.columns.map((c) => (c.id === col.id ? next : c)) }, { k: 'colformat', name: col.name });
  }

  private moveColumn(o: Obj): void {
    const col = this.column(o), after = this.column(o, 'after'), title = this.db.columns[0]!.id;
    if (col.id === title) fail(`${this.where}: the first column is the title of each row; it cannot be moved.`, { column: col.name });
    if (col.id === after.id) fail(`${this.where}: a column cannot follow itself.`, { column: col.name });
    const line: DesignLine = { k: 'colmove', name: col.name, by: after.name };
    if (absent(o.view)) { this.see(['move', col.id, after.id]); this.step({ ...this.db, columns: moveColumn(this.db.columns, col.id, after.id, true) }, line); return; }
    const view = this.view(o);
    const own = view.order?.length ? view.order : fail(`${this.where}: this view has no column order of its own; it follows the table. Leave view out.`, { view: view.name });
    // Ids of columns that are not there right now keep their entry.
    const order = [...moveColumn(orderColumns(this.db.columns, own), col.id, after.id, true).map((c) => c.id), ...own.filter((id) => !this.db.columns.some((c) => c.id === id))];
    this.step(mapView(this.db, view.id, (v) => ({ ...v, order })), { ...line, to: view.name });
  }

  private deleteColumn(o: Obj): void {
    const col = this.column(o);
    if (col.id === this.db.columns[0]!.id) fail(`${this.where}: the first column is the title of each row; it cannot be deleted.`, { column: col.name });
    const n = filled(this.db, col), known = this.start.columns.some((c) => c.id === col.id);
    const outside = this.ctx.facts.uses.get(col.id);
    if (known && !outside) throw new NeedsFacts([], [col.id]);
    const uses = [...columnUses(this.db, col, this.ctx.self), ...(outside?.uses ?? [])];
    if (n) {
      this.loss.push({
        k: 'delete', col: col.name, head: this.db.columns[0]!.name, total: n,
        rows: this.db.rows.filter((r) => holds(col, r.cells[col.id])).slice(0, LOSS_ROWS).map((r) => ({ title: rowTitle(this.db, r), before: clip(shownCell(col, r.cells[col.id], this.ctx.links)) })),
      });
    }
    if (outside && !outside.complete) this.unchecked = true;
    if (n || uses.length || (outside && !outside.complete)) this.ask('delete_column', ...uses.map((u) => ['use', col.id, u]));
    this.uses.push(...uses.map((u) => ({ ...u, col: col.name })));
    this.step(deleteColumn(this.db, col.id), { k: 'col-', name: col.name, n });
  }

  // ── Options ──────────────────────────────────────────────────────────────

  private editOptions(o: Obj): void {
    const col = (): DbColumn => this.db.columns.find((c) => c.id === id)!, id = this.column(o).id, name = col().name;
    if (col().type !== 'select' && col().type !== 'multiselect') fail(`${this.where}: only select and multiselect columns have options.`, { column: name, type: spoken(col().type) });
    const pairs = (key: 'rename' | 'merge'): Array<[string, string]> => {
      const v = unwrapJson(o[key]);
      if (absent(v)) return [];
      if (typeof v !== 'object' || Array.isArray(v)) return fail(`${this.where}.${key} is an object: { "option now": "${key === 'rename' ? 'new name' : 'option it goes into'}" }.`);
      return Object.entries(v as Obj).map(([from, to]) => [from, text(to, `${this.where}.${key}`) ?? fail(`${this.where}.${key}: every option needs a target.`, { option: from })]);
    };
    const taken = (label: string, but?: string): boolean => (col().options ?? []).some((x) => x !== but && low(x) === low(label));
    const rowsWith = (option: string): number => optionUsage(this.db, id).get(option) ?? 0;
    for (const [ref, to] of pairs('rename')) {
      const from = optionOf(col(), ref, `${this.where}.rename`);
      if (oddOption(to)) fail(`${this.where}: this option cannot be stored. Write it as one line of plain text.`, { column: name, option: to });
      if (taken(to, from)) fail(`${this.where}: there is already an option with that name. To put two options together use merge.`, { column: name, option: to });
      if (to !== from && rowsWith(to)) fail(`${this.where}: some rows still hold that text, from an option that is gone. They would become one with the renamed one. To put them together add it as an option, then use merge.`, { column: name, option: to });
      this.step(renameOption(this.db, id, from, to), { k: 'optname', name, from, to, n: rowsWith(from), chips: { [from]: chipOf(col(), from) } });
    }
    for (const [ref, ref2] of pairs('merge')) {
      const from = optionOf(col(), ref, `${this.where}.merge`), into = optionOf(col(), ref2, `${this.where}.merge`);
      if (from === into) fail(`${this.where}.merge: an option cannot go into itself.`, { column: name, option: from });
      this.ask('merge_option', ['merge', id, from, into]);
      this.step(mergeOption(this.db, id, from, into), { k: 'optmerge', name, from, to: into, n: rowsWith(from), chips: { [from]: chipOf(col(), from), [into]: chipOf(col(), into) } });
    }
    for (const ref of texts(o.remove, `${this.where}.remove`) ?? []) {
      const option = optionOf(col(), ref, `${this.where}.remove`), n = rowsWith(option), set = optionInViews(this.db, col(), option);
      if (n || set) this.ask('remove_option', ...this.db.rows.filter((r) => { const v = r.cells[id]; return Array.isArray(v) ? v.includes(option) : v === option || (typeof v === 'number' && String(v) === option); }).map((r) => ['option', r.id, id, option]));
      const next = removeOption(this.db, id, option), open: string[] = [];
      for (const v of viewsOf(this.db)) for (const q of Object.keys(v.form?.when ?? {})) {
        const now = next.views?.find((x) => x.id === v.id), c = this.db.columns.find((x) => x.id === q);
        if (c && now && v.form!.fields?.includes(q) && whenOf(this.db.columns, v, q) && !whenOf(next.columns, now, q)) open.push(formLabel(v, c));
      }
      this.step(next, { k: 'opt-', name, values: [option], n, ...(set && next.views !== this.db.views ? { what: ['settings'] } : {}), ...(open.length ? { open } : {}), chips: { [option]: chipOf(col(), option) } });
    }
    const add = texts(o.add, `${this.where}.add`) ?? [];
    if (new Set(add.map(low)).size !== add.length) fail(`${this.where}.add names an option twice.`, { column: name, add });
    for (const label of add) {
      if (oddOption(label)) fail(`${this.where}: this option cannot be stored. Write it as one line of plain text.`, { column: name, option: label });
      if (taken(label)) fail(`${this.where}: there is already an option with that name.`, { column: name, option: label });
    }
    if ((col().options?.length ?? 0) + add.length > Math.max(MAX_OPTIONS, col().options?.length ?? 0)) fail(`${this.where}: at most ${MAX_OPTIONS} options.`, { column: name });
    if (add.length) {
      const next = addOptions(this.db, id, add), made = next.columns.find((c) => c.id === id)!, shown = add.slice(0, 20);
      this.step(next, { k: 'opt+', name, values: shown, n: add.length, chips: Object.fromEntries(shown.map((x) => [x, chipOf(made, x)])) });
    }
    const order = texts(o.order, `${this.where}.order`)?.map((x) => optionOf(col(), x, `${this.where}.order`));
    if (order) {
      const now = col().options ?? [];
      if (new Set(order).size !== order.length || order.length !== now.length) fail(`${this.where}.order lists every option of the column once, in the new order.`, { column: name, options: now });
      this.step({ ...this.db, columns: this.db.columns.map((c) => (c.id === id ? { ...c, options: order } : c)) }, { k: 'optorder', name });
    }
  }

  // ── Views ────────────────────────────────────────────────────────────────

  private view(o: Obj): DbView { return findView(this.db, text(o.view, `${this.where}.view`) ?? fail(`${this.where} needs view, the name of the view.`)); }
  private freeView(name: string, self?: string): void {
    if (viewsOf(this.db).some((v) => v.id !== self && low(String(v.name ?? '')) === low(name))) fail(`${this.where}: there is already a view with that name.`, { view: name });
  }

  private addView(v: Obj, newId: () => string): void {
    const h = viewHead(v, this.where, ['op']);
    if (h.name) this.freeView(h.name);
    const had = new Set(viewsOf(this.db).map((x) => x.id)), used = new Set(viewsOf(this.db).flatMap((x) => [...fillCols(x)]));
    const next = addDesignedView(this.db, h, {
      newId: () => { for (;;) { const id = newId(); if (!this.db.columns.some((c) => c.id === id)) return id; } }, locale: this.ctx.locale, links: this.ctx.links,
      taken: new Set(viewsOf(this.db).map((x) => low(String(x.name ?? '')))), listed: formColumns(this.db).filter((c) => !used.has(c.id) && !this.fresh.has(c.id)),
    });
    const view = next.views!.find((x) => !had.has(x.id))!;
    this.noSecret([...(view.form?.fields ?? []), ...fillCols(view)]);
    if (h.type === 'form') this.form = view.id;
    const by = next.columns.find((c) => c.id === (view.groupBy ?? view.dateCol ?? view.gantt?.startCol))?.name;
    this.step(next, { k: 'view+', name: view.name, type: h.type, ...(by ? { by } : {}), ...(h.type === 'form' ? { n: view.form?.fields?.length ?? 0 } : {}) });
  }

  private editView(v: Obj): void {
    const now = this.view(record(v, this.where, ['op', 'view', 'name', ...new Set(Object.values(VIEW_KEYS).flat())])), type = spoken(now.type ?? 'table');
    const takes = (VIEW_KEYS[type] ?? []).filter((k) => k !== 'form'), wrong = Object.keys(v).filter((k) => !['op', 'view', 'name', ...takes].includes(k));
    if (wrong.length) fail(`${this.where}: a ${type} view does not take ${wrong.join(', ')}. It takes: ${['name', ...takes].join(', ')}.${type === 'form' ? ' For its text use edit_form, for its questions set_question.' : ''}`);
    const name = text(v.name, `${this.where}.name`);
    if (name && name !== now.name) {
      this.freeView(name, now.id);
      this.step({ ...this.db, views: patchDbView(viewsOf(this.db), now.id, { name }) }, { k: 'viewname', name: now.name, to: name });
    }
    const given = takes.filter((k) => has(v, k)), patch: Partial<DbView> = {};
    if (given.some((k) => LOOK_KEYS[k])) {
      const g = now.gantt, cur: Obj = { group_by: now.groupBy, date_column: now.dateCol ?? g?.startCol, end_column: g?.endCol, chart: now.chartKind, sum: now.agg === 'sum' ? now.valueCol : undefined };
      const look = viewLook(this.db, type, { ...cur, ...Object.fromEntries(given.map((k) => [k, v[k]])) }, this.where);
      for (const key of given.flatMap((k) => LOOK_KEYS[k]?.(type) ?? [])) (patch as Obj)[key] = (look as Obj)[key];
      if ('gantt' in patch && g) { const { startCol: _s, endCol: _e, ...rest } = g, left = { ...rest, ...patch.gantt }; patch.gantt = Object.keys(left).length ? left : undefined; }
      // The order and the hidden groups name values of the old column.
      if ('groupBy' in patch && patch.groupBy !== now.groupBy) Object.assign(patch, { groupOrder: undefined, groupHidden: undefined });
    }
    if (has(v, 'filters')) patch.filters = viewRows(this.db, { filters: v.filters }, this.where, this.ctx.links).filters;
    if (has(v, 'match')) { const m = text(v.match, `${this.where}.match`); if (m && m !== 'and' && m !== 'or') fail(`${this.where}.match: use "and" or "or".`); patch.filterMode = m === 'or' ? 'or' : undefined; }
    if (has(v, 'sort')) { const s = viewRows(this.db, { sort: v.sort }, this.where, this.ctx.links); patch.sort = s.sort; patch.sorts = s.sorts; }
    if (has(v, 'hidden')) patch.hidden = viewRows(this.db, { hidden: v.hidden }, this.where, this.ctx.links).hidden;
    if (Object.keys(patch).length) {
      const title = this.db.views!.find((x) => x.id === now.id)!.name;
      const clean = (x: DbView): DbView => Object.fromEntries(Object.entries({ ...x, ...patch }).filter(([, y]) => y !== undefined)) as unknown as DbView;
      this.step(mapView(this.db, now.id, clean), { k: 'view~', name: title, what: given.map((k) => { const x = unwrapJson(v[k]); return x === null || (Array.isArray(x) && !x.length) ? `no_${k}` : k; }) });
    }
  }

  private deleteView(o: Obj): void {
    const view = this.view(o);
    if (viewsOf(this.db).length < 2) fail(`${this.where}: this is the only view of the table; it cannot be deleted.`, { view: view.name });
    this.ask('delete_view', ['view', view]);
    this.step({ ...this.db, views: this.db.views!.filter((v) => v.id !== view.id) }, { k: 'view-', name: view.name, type: spoken(view.type ?? 'table') });
  }

  // ── Forms ────────────────────────────────────────────────────────────────

  /** The form a change is about, with its list of questions written down first. Without that list the app takes every column that
   *  is not hidden, so writing down a guess could put an internal column on a public form: a published form is repaired from the
   *  copy the server keeps, and where that cannot be asked nothing is changed. */
  private formOf(o: Obj): DbView {
    const forms = viewsOf(this.db).filter((v) => v.type === 'form');
    const view = absent(o.view) && forms.length === 1 ? forms[0]! : this.view(o);
    if (view.type !== 'form') fail(`${this.where}: that view is not a form.`, { view: view.name, forms: forms.map((v) => v.name) });
    this.form = view.id;
    if (this.pinned.has(view.id) || !this.start.views!.some((v) => v.id === view.id)) return view;
    const info = this.ctx.facts.publish.get(view.id);
    if (!info) throw new NeedsFacts([view.id], []);
    const lost = !view.form?.fields;
    if (info.state === 'unknown' && lost) fail('The list of questions of this form is missing from the table, and it could not be found out whether the form is published. Nothing was changed. Tell the user to try again when the app is online.', { view: view.name });
    if (info.state === 'live' && lost && !info.keep) fail('The list of questions of this published form is missing. Nothing was changed. Ask the user to open the form in the app once.', { view: view.name });
    this.pinned.add(view.id);
    // Not a change of the user's request: it has no line, and undo leaves it.
    if (lost || withKeep(view, info.keep) !== view) this.db = mapView(this.db, view.id, (v) => pinFields(formColumns(this.db), v, info.keep));
    return this.db.views!.find((v) => v.id === view.id)!;
  }
  /** Writing the first condition or follow-up of a form whose own may have been lost would drop the lost ones for good. */
  private knowsPart(view: DbView, part: 'fills' | 'when'): void {
    if (!view.form?.[part] && this.ctx.facts.publish.get(view.id)?.state === 'unknown') {
      fail(`${this.where}: it could not be found out whether this form is published, and its ${part === 'when' ? 'conditions' : 'follow-ups'} may be missing from the table. Nothing was changed. Tell the user to try again when the app is online.`, { view: view.name });
    }
  }
  /** Place of a question from 1. The list may still name columns that are gone. */
  private at(list: string[], id: string): number { return list.filter((x) => this.db.columns.some((c) => c.id === x)).indexOf(id) + 1; }
  private noSecret(ids: string[]): void {
    // Also the one of a form this call deleted.
    const secret = new Set([...submitterCols(this.start), ...submitterCols(this.db)]), hit = ids.find((id) => secret.has(id));
    if (hit) fail(`${this.where}: this column takes the name of the person who fills in the form, so it cannot be a question.`, { column: this.db.columns.find((c) => c.id === hit)?.name });
  }
  private question(o: Obj, view: DbView): DbColumn {
    const col = this.column(o);
    if (!view.form?.fields?.includes(col.id)) fail(`${this.where}: this column is not a question of the form.`, { column: col.name, questions: formFields(formColumns(this.db), view).map((c) => c.name) });
    return col;
  }
  /** Conditions this change broke are taken out with it, as the form editor does; `open` names the questions now always asked. */
  private formStep(view: DbView, next: DbFile, line: (open: string[]) => DesignLine, onto?: number): void {
    const { db, lost } = settleWhen(this.db, next, view.id), after = db.views!.find((v) => v.id === view.id)!;
    const l = line(lost.map((id) => formLabel(after, db.columns.find((c) => c.id === id)!)));
    this.step(db, l, onto);
    if (onto !== undefined) this.lines[onto] = l;
  }

  private editForm(o: Obj): void {
    const view = this.formOf(o), form = { ...view.form }, what: string[] = [];
    for (const [key, k, max] of [['title', 'title', 200], ['intro', 'intro', 5000], ['submit_text', 'submitText', 200]] as const) if (has(o, key)) {
      const v = text(o[key], `${this.where}.${key}`, max);
      if (v === (form[k] || undefined)) continue;
      if (v === undefined) delete form[k]; else form[k] = v;
      what.push(key);
    }
    if (what.length) this.step(mapView(this.db, view.id, (v) => ({ ...v, form })), { k: 'form~', name: view.name, form: view.name, what });
  }

  /** Where a question goes: after the named one, first when `after` is null, else `rest`. */
  private place(o: Obj, view: DbView, col: DbColumn, others: string[], rest: number): number {
    if (!Object.hasOwn(o, 'after') || o.after === undefined) return rest;
    if (o.after === null || o.after === '') return 0;
    const after = this.question({ ...o, column: o.after }, view);
    if (after.id === col.id) fail(`${this.where}: a question cannot follow itself.`, { column: col.name });
    return others.indexOf(after.id) + 1;
  }

  private setQuestion(o: Obj, newId: () => string): void {
    const view = this.formOf(o), col = this.column(o), fields = view.form!.fields!, isNew = !fields.includes(col.id);
    if (isNew) {
      if (!isFillable(col.type)) fail(`${this.where}: the app fills this column in by itself, so it cannot be a question.`, { column: col.name });
      this.noSecret([col.id]);
      if (fillCols(view).has(col.id)) fail(`${this.where}: this column already takes the text of an option in this form (ask_more), so it cannot be a question too.`, { column: col.name });
    }
    if ((col.type === 'select' || col.type === 'multiselect') && !col.options?.length) fail(`${this.where}: this question has no options to choose from. Give the column options first.`, { column: col.name });
    const others = fields.filter((x) => x !== col.id), at = this.place(o, view, col, others, isNew ? others.length : fields.indexOf(col.id));
    const list = [...others.slice(0, at), col.id, ...others.slice(at)], moved = !isNew && list.some((x, i) => x !== fields[i]), what: string[] = [];
    const was = formLabel(view, col), form = { ...view.form };
    if (has(o, 'label')) {
      const label = text(o.label, `${this.where}.label`, 1000), { [col.id]: _was, ...rest } = form.labels ?? {};
      const labels = label === undefined || (label === col.name && _was === undefined) ? rest : { ...rest, [col.id]: label };
      if ((labels[col.id] ?? undefined) !== _was) { what.push('label'); form.labels = labels; }
    }
    if (has(o, 'required')) {
      const on = flag(o.required, `${this.where}.required`), had = !!form.required?.includes(col.id);
      if (on !== had) { what.push(on ? 'required' : 'optional'); form.required = on ? [...(form.required ?? []), col.id] : form.required!.filter((x) => x !== col.id); }
    }
    let next = mapView(this.db, view.id, (v) => withFields(this.db.columns, { ...v, form }, list));
    if (Object.hasOwn(o, 'show_if') && o.show_if !== undefined) {
      this.knowsPart(view, 'when');
      const had = JSON.stringify(view.form?.when?.[col.id] ?? null), when = o.show_if === null ? null : this.condition(o.show_if, col, next, view.id);
      if (JSON.stringify(when) !== had) { what.push(when ? 'show_if' : 'always'); next = setWhen(next, view.id, col.id, when); }
    }
    if (Object.hasOwn(o, 'ask_more') && o.ask_more !== undefined) {
      this.knowsPart(view, 'fills');
      const with_ = this.followUps(o.ask_more, col, next, view.id, newId);
      if (with_ !== next) { what.push('ask_more'); next = with_; }
      this.noSecret([...fillCols(next.views!.find((v) => v.id === view.id)!)]);
    }
    if (!isNew && !what.length && !moved) return;
    const label = (db: DbFile): string => formLabel(db.views!.find((v) => v.id === view.id)!, col), required = !!next.views!.find((v) => v.id === view.id)!.form?.required?.includes(col.id);
    this.formStep(view, next, (open) => {
      const more = open.length ? { open } : {};
      if (isNew) return { k: 'q+', name: label(next), form: view.name, n: this.at(list, col.id), what: [...(required ? ['required'] : []), ...what.filter((x) => x === 'show_if' || x === 'ask_more')], ...more };
      if (!what.length) return { k: 'qmove', name: was, form: view.name, n: this.at(list, col.id), ...more };
      return { k: 'q~', name: was, ...(what.includes('label') ? { to: label(next) } : {}), form: view.name, what: moved ? [...what, 'moved'] : what, ...more };
    }, isNew ? this.takeLine(col.id) : undefined);
  }
  /** «Add a column, then ask it» is one change to the user: the question takes over the line of the column. */
  private takeLine(colId: string): number | undefined { const at = this.made.get(colId); this.made.delete(colId); return at; }

  private condition(raw: unknown, col: DbColumn, db: DbFile, viewId: string): { col: string; in: string[] } {
    const at = `${this.where}.show_if`, w = record(raw, at, ['column', 'any_of']);
    const on = findColumn(db, text(w.column, `${at}.column`)), fields = db.views!.find((v) => v.id === viewId)!.form!.fields!;
    if (on.type !== 'select' && on.type !== 'multiselect') fail(`${at}: only a select or multiselect question can be a condition.`, { column: on.name });
    const i = fields.indexOf(on.id);
    if (i < 0 || i >= fields.indexOf(col.id)) fail(`${at}: the question it depends on must come earlier in the form.`, { question: col.name, dependsOn: on.name });
    const picks = texts(typeof unwrapJson(w.any_of) === 'string' ? [w.any_of] : w.any_of, `${at}.any_of`) ?? [];
    if (!picks.length) fail(`${at} needs any_of, the options that make the question appear. For a question that is always asked, show_if is null.`);
    return { ...db.views!.find((v) => v.id === viewId)!.form!.when?.[col.id], col: on.id, in: [...new Set(picks.map((p) => optionOf(on, p, at)))] };
  }

  /** `ask_more` is the whole list of follow-ups of a question. One that is left out is closed; its column stays in the table. */
  private followUps(raw: unknown, col: DbColumn, db: DbFile, viewId: string, newId: () => string): DbFile {
    const list = (items(raw, `${this.where}.ask_more`) ?? []).map((x, i) => {
      const at = `${this.where}.ask_more[${i}]`, m = record(x, at, ['option', 'column']);
      if (col.type !== 'select' && col.type !== 'multiselect') fail(`${at}: only a select or multiselect question can ask for more.`, { column: col.name });
      return { at, col, option: optionOf(col, text(m.option, `${at}.option`) ?? fail(`${at} needs option.`), at), name: text(m.column, `${at}.column`) ?? fail(`${at} needs column, the name of the text column for the answer.`) };
    });
    // As saved: one whose column has another type right now is not shown, and would be back when the type is.
    const now = Object.entries(db.views!.find((v) => v.id === viewId)!.form?.fills?.[col.id] ?? {}).map(([option, f]) => ({ option, id: f.col })), nameOf = (id: string): string => db.columns.find((c) => c.id === id)?.name ?? '';
    const same = (f: { option: string; id: string }): boolean => list.some((x) => x.option === f.option && low(x.name) === low(nameOf(f.id)));
    let next = db;
    for (const f of now) if (!same(f)) next = closeFill(next, viewId, col.id, f.option);
    const more = list.filter((x) => !now.some((f) => f.option === x.option && low(nameOf(f.id)) === low(x.name)));
    return more.length ? openFills(next, viewId, more, newId) : next;
  }

  private removeQuestion(o: Obj): void {
    const view = this.formOf(o), col = this.question(o, view), left = view.form!.fields!.filter((x) => x !== col.id);
    if (!left.some((x) => this.at(left, x))) fail(`${this.where}: a form needs at least one question. To take the form away use delete_view.`, { view: view.name });
    const n = filled(this.db, col);
    this.formStep(view, mapView(this.db, view.id, (v) => withFields(this.db.columns, v, left)), (open) => ({ k: 'q-', name: formLabel(view, col), form: view.name, n, ...(open.length ? { open } : {}) }));
  }

  private moveQuestion(o: Obj): void {
    if (!Object.hasOwn(o, 'after')) fail(`${this.where} needs after: the question it goes behind, or null to make it the first.`);
    const view = this.formOf(o), col = this.question(o, view), others = view.form!.fields!.filter((x) => x !== col.id), at = this.place(o, view, col, others, 0);
    const list = [...others.slice(0, at), col.id, ...others.slice(at)];
    if (list.every((x, i) => x === view.form!.fields![i])) return;
    this.formStep(view, mapView(this.db, view.id, (v) => withFields(this.db.columns, v, list)), (open) => ({ k: 'qmove', name: formLabel(view, col), form: view.name, n: this.at(list, col.id), ...(open.length ? { open } : {}) }));
  }

  // ── The end ──────────────────────────────────────────────────────────────

  finish(input: DbFile): SetupPlan {
    const now = this.ctx.now ?? new Date();
    const db = stampUpdatedRows(this.start, this.db, now);
    const published = this.publishedViews(db, now);
    // Nothing about views changed: leave an old file without them as it is.
    const out: DbFile = !input.views?.length && db.views === this.start.views ? { ...db, ...(input.views ? { views: input.views } : {}) } : db;
    if (!input.views && out.views === this.start.views) delete out.views;
    // Everything the card says is agreed to, but for the counts: fewer rows than shown are fine, other ones are caught cell by cell.
    const forms = viewsOf(this.db).filter((v) => v.type === 'form').length;
    for (const l of this.lines) if (l) { this.see(['line', { ...l, n: undefined }]); if (forms > 1 && l.k.startsWith('q')) l.by = l.form; }
    const shown = viewsOf(out).find((v) => v.id === this.form);
    const rows = new Set(this.steps.flatMap((s) => s.patch.flatMap((x) => (x.t === 'cell' ? [x.row] : []))));
    return {
      db: out, lines: this.lines as DesignLine[], steps: this.steps, asks: [...this.asks], loss: this.loss, uses: this.uses, unchecked: this.unchecked, ...(published ? { published } : {}),
      rows: rows.size, ...(shown ? { form: selectorForView(viewsOf(out), shown) } : {}), seen: [...this.seen],
    };
  }

  /** Views whose visitors would see something else afterwards, and whether they have visitors. */
  private publishedViews(after: DbFile, now: Date): SetupPlan['published'] {
    const { publish } = this.ctx.facts, before = this.start, need: string[] = [];
    const hit: Array<{ v: DbView; state: 'live' | 'unknown' }> = [];
    for (const v of before.views!) {
      const lost = v.type === 'form' && !v.form?.fields;
      // Without its list of questions the form in this file is not the one visitors see: the server has to be asked first.
      if (lost && !publish.has(v.id)) { need.push(v.id); continue; }
      const keep = publish.get(v.id)?.keep, now2 = after.views!.find((x) => x.id === v.id);
      if (now2 && !(lost && publish.get(v.id)?.state !== 'none' && !keep) && visitorSees(before, withKeep(v, keep), this.ctx.self, now) === visitorSees(after, withKeep(now2, keep), this.ctx.self, now)) continue;
      const info = publish.get(v.id);
      if (!info) { need.push(v.id); continue; }
      if (info.state === 'none') continue;
      this.ask('published', ['published', v.id, 'unknown'], ...(info.state === 'live' ? [['published', v.id, 'live']] : []));
      hit.push({ v, state: info.state });
      // Cells nobody outside could see before: a yes covers these, not what is filled in later.
      if (now2 && v.type !== 'form') { const was = new Set(cellsOut(before, v, this.ctx.self, now)); for (const x of cellsOut(after, now2, this.ctx.self, now)) if (!was.has(x)) this.see(['out', v.id, x]); }
    }
    if (need.length) throw new NeedsFacts(need, []);
    if (!hit.length) return undefined;
    // A form that goes away takes along which column holds the names of the people who filled it in, and with that what keeps
    // that column out of published views.
    const names = submitterCols(after), bare = [...submitterCols(before)].find((id) => !names.has(id) && after.columns.some((c) => c.id === id));
    if (bare && hit.some(({ v }) => v.type !== 'form' && after.views!.some((x) => x.id === v.id))) fail('Deleting this form would show the names of the people who filled it in to visitors of a published view. Delete that column in the same call, or ask the user to stop publishing the view first.', { column: after.columns.find((c) => c.id === bare)?.name });
    const live = hit.filter((x) => x.state === 'live'), told = live.length ? live : hit;
    return { state: live.length ? 'live' : 'unknown', form: told.every(({ v }) => v.type === 'form'), views: told.map(({ v }) => String(v.name ?? '')), ...(live.length && live.length < hit.length ? { maybe: hit.filter((x) => x.state === 'unknown').map(({ v }) => String(v.name ?? '')) } : {}) };
  }
}

const LOOK_KEYS: Record<string, (type: string) => string[]> = {
  group_by: () => ['groupBy'], date_column: (type) => (type === 'gantt' ? ['gantt'] : ['dateCol']), end_column: () => ['gantt'], chart: () => ['chartKind'], sum: () => ['agg', 'valueCol'],
};

/** Everything the public page of a view gets. A view that cannot be shown there has nothing to compare. */
function visitorSees(db: DbFile, view: DbView, self: string, now: Date): string {
  if (view.type === 'form') return JSON.stringify(publicForm(db, view));
  const r = projectView(db, view, self, now);
  return r.ok ? JSON.stringify([r.db, r.files]) : `closed:${r.reason}`;
}

/** The cells the public page of a view shows. */
function cellsOut(db: DbFile, view: DbView, self: string, now: Date): string[] {
  const r = projectView(db, view, self, now);
  return r.ok ? r.db.rows.flatMap((row) => Object.entries(row.cells).filter(([k, v]) => v != null && v !== '' && r.db.columns.find((c) => c.id === k)?.type !== 'updated').map(([k, v]) => JSON.stringify([row.id, k, v]))) : [];
}

const CELL_CHARS = 160;
function clip(v: CellValue): CellValue {
  const cut = (s: string): string => (s.length > CELL_CHARS ? `${s.slice(0, CELL_CHARS)}…` : s);
  return typeof v === 'string' ? cut(v) : Array.isArray(v) ? [...v.slice(0, 12).map(cut), ...(v.length > 12 ? ['…'] : [])] : v;
}

/** Tables the new link columns point at, as written. */
export function setupLinkRefs(changes: unknown): string[] {
  const list = unwrapJson(changes);
  return Array.isArray(list) ? [...new Set(list.flatMap((c) => { const v = unwrapJson(c) as Obj | null; return v && typeof v === 'object' && v.op === 'add_column' && typeof v.links_to === 'string' && v.links_to.trim() ? [v.links_to.trim()] : []; }))] : [];
}

/** `library`: which library the table is in; the one that is open may change while the card waits. */
export const approvedSetup = (library: string, db: DbFile, rel: string, changes: unknown, plan: SetupPlan): ApprovedChange => ({ table: JSON.stringify([library, rel, db.tableId ?? null]), action: JSON.stringify(unwrapJson(changes)), seen: plan.seen });

/** The approval card. */
export const setupCard = (db: DbFile, rel: string, plan: SetupPlan): TableSetupApproval => ({
  v: 1, action: 'design', name: String(db.name ?? ''), db: rel, lines: plan.lines, loss: plan.loss, uses: plan.uses, ...(plan.unchecked ? { unchecked: true } : {}), ...(plan.published ? { published: plan.published } : {}),
});
