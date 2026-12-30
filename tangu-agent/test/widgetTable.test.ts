/**
 * A widget that records into one of the user's tables (contracts/widgetLink.ts, services/widgetTables.ts,
 * tools/builtin/widgetTable.ts). Real files. Pins: records go to the table or nowhere; the link survives syncing and stops an
 * app that does not know it; moving can be cut off anywhere without a lost or doubled record; a widget that was never linked
 * is byte for byte as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { agentsDir } from '../src/core/tanguHome.js';
import { mergeDbFile } from '../src/contracts/dbRowMerge.js';
import { documentEnv, documentRecordFields, MISSING_FIELD } from '../src/contracts/intelligentUiExpr.js';
import { readUIDocument } from '../src/contracts/intelligentUi.js';
import { linkedRecords, viewDefaults, type WidgetTableLink } from '../src/contracts/widgetLink.js';
import type { DbFile } from '../src/contracts/db/types.js';
import type { TableChange } from '../src/contracts/tableChange.js';
import { changeWidgetData, createWidget, deleteRecord, purgeExpiredWidgets, readRecords, readWidgetData, setRecord, type WidgetInfo } from '../src/services/widgetStore.js';
import * as tableStore from '../src/services/tableStore.js';
import { findLinkedTable, lastMove, linkWidget, moveRecords, planMove, undoMove, unlinkWidget } from '../src/services/widgetTables.js';
import { kindOf, shownCell } from '../src/services/tableQuery.js';
import { manageWidgetProvider, placeOf } from '../src/tools/builtin/manageWidget.js';
import { columnUsesOutside } from '../src/services/tableSetupFacts.js';
import { widgetTableGate } from '../src/tools/builtin/widgetTable.js';

const T = 'Money/Bills.db';
const PLACE = { agentSlug: 'tester' };
const doc = JSON.stringify({ version: 2, id: 'ledger', title: 'Ledger', inputs: [], resources: [], derived: [{ id: 'food', expr: "filter(records,'x',x.Category=='Food')" }], blocks: [
  { id: 's', kind: 'stats', items: [{ label: 'Total', value: "sum(each(records,'r',r.Amount))" }, { label: 'n', value: '{{count(food)}}' }] },
  { id: 't', kind: 'table', columns: ['a', 'b'], rows: "each(food,'r',[r.Day,format(r.Amount,'number',2)])" },
] });
let tmp = '', vault = '';
const src = () => ({ kind: 'local' as const, root: vault });
const bills = (): DbFile => ({
  version: 3, name: 'Bills', tableId: 'table-1',
  columns: [{ id: 'c1', name: 'Item', type: 'text' }, { id: 'c2', name: 'Category', type: 'select', options: ['Food', 'Transit'] }, { id: 'c3', name: 'Amount', type: 'number' }, { id: 'c4', name: 'Day', type: 'date' }],
  rows: [{ id: 'r1', cells: { c1: 'Tea', c2: 'Food', c3: 4, c4: '2026-12-01' } }, { id: 'r2', cells: { c1: 'Bus', c2: 'Transit', c4: '2026-12-02' } }],
  views: [{ id: 'v1', name: 'All', type: 'table' }, { id: 'v2', name: 'Food', type: 'table', filters: [{ colId: 'c2', op: 'eq', value: 'Food' }, { colId: 'c4', op: 'gte', value: '2026-12-01' }] }],
});
const put = (db: DbFile, rel = T, root = vault) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), `${JSON.stringify(db, null, 2)}\n`); };
const get = (rel = T, root = vault): DbFile => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
const dataFile = (w: WidgetInfo) => path.join(agentsDir(), 'tester', 'WidgetData', w.manifest.id, 'data.db');
const widget = async (content = doc, name = 'ledger') => (await createWidget(PLACE, { name, title: 'Ledger', entry: 'widget.json', content })).widget;
const linked = async (view?: string) => { const w = await widget(); await linkWidget(w, src(), T, { view }); return w; };

let notes: Array<{ tableChange?: TableChange; widgetLink?: { id: string } }> = [];
const tool = manageWidgetProvider.tools!()[0]!;
const call = (args: object, extra: object = {}) => tool.execute(args as any, {
  sessionId: 's1', runId: 'run1', execMode: 'host', agentSlug: 'tester', clientCapabilities: ['widget.v1'], cwd: tmp,
  amadeusVault: { kind: 'local', root: vault, managed: false, protectedRoots: [], generation: 'g' }, noteTableResult: (d: any) => { notes.push(d); }, ...extra,
} as any) as Promise<string>;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'tangu-widget-table-'));
  vault = path.join(tmp, 'Main');
  process.env.TANGU_HOME = path.join(tmp, 'home');
  process.env.FORSION_AMADEUS_VAULT = vault;
  configureTangu({ host: createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' }).host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  notes = [];
  put(bills());
});
afterEach(() => { vi.restoreAllMocks(); delete process.env.TANGU_HOME; delete process.env.FORSION_AMADEUS_VAULT; rmSync(tmp, { recursive: true, force: true }); });

describe('the link', () => {
  it('matches fields to columns by name, and lists the ones the document uses', async () => {
    expect(documentRecordFields(readUIDocument(JSON.parse(doc))).sort()).toEqual(['Amount', 'Category', 'Day']);
    const w = await linked();
    const { link } = readWidgetData(w);
    expect(link).toMatchObject({ t: 'table-1', db: T, name: 'Bills', vaultName: 'Main', view: 'v1' });
    expect(link!.fields.map((x) => [x.f, x.c]).sort()).toEqual([['Amount', 'c3'], ['Category', 'c2'], ['Day', 'c4']]);
    expect(JSON.stringify(link)).not.toContain(vault); // the file syncs: no path of this computer
  });
  it('counts as a use of the columns it reads, for a column that is about to be deleted', async () => {
    await linked();
    expect(await columnUsesOutside(src(), T, get(), 'c3')).toEqual({ uses: [{ k: 'widget', name: 'Ledger' }], complete: true });
    expect(await columnUsesOutside(src(), T, get(), 'c1')).toEqual({ uses: [], complete: true });
  });
  it('gives a table without an id one, and changes nothing else in it', async () => {
    const { tableId: _gone, ...plain } = bills();
    put(plain as DbFile);
    await linked();
    const { tableId, ...now } = get();
    expect(tableId).toMatch(/^[0-9a-f-]{36}$/);
    expect(now).toEqual(plain);
  });
  it('stops an app that does not know links from recording into the private file', async () => {
    const w = await linked();
    const db = JSON.parse(readFileSync(dataFile(w), 'utf8'));
    // The check every shipped version runs before it writes (widgetStore.parseData).
    expect(db.rows.some((r: any) => typeof r?.id !== 'string' || !r.cells || typeof r.cells !== 'object')).toBe(true);
  });
  it('survives syncing, also when two copies meet for the first time, and stays off after unlinking', async () => {
    const w = await widget();
    await setRecord(PLACE, w.manifest.id, { Amount: 1 });
    const before = readFileSync(dataFile(w), 'utf8');
    await linkWidget(w, src(), T);
    const after = readFileSync(dataFile(w), 'utf8');
    const hasLink = (r: ReturnType<typeof mergeDbFile>) => JSON.parse(r!.content).rows.some((x: any) => x.id === 'link');
    for (const [a, b] of [[after, before], [before, after]]) {
      expect(hasLink(mergeDbFile(a!, null, b!, { fieldColumns: true }))).toBe(true);
      expect(hasLink(mergeDbFile(a!, before, b!, { fieldColumns: true }))).toBe(true);
    }
    // Never had a record of its own: rows are empty after unlinking, which must not read as "another file".
    const w2 = await widget(doc, 'empty');
    await linkWidget(w2, src(), T);
    const on = readFileSync(dataFile(w2), 'utf8');
    await unlinkWidget(w2);
    expect(hasLink(mergeDbFile(readFileSync(dataFile(w2), 'utf8'), on, on, { fieldColumns: true }))).toBe(false);
  });
  it('that cannot be read is an error, never "not linked"', async () => {
    const w = await linked();
    const db = JSON.parse(readFileSync(dataFile(w), 'utf8'));
    db.rows.find((r: any) => r.id === 'link').link = { v: 9 };
    writeFileSync(dataFile(w), JSON.stringify(db));
    const text = readFileSync(dataFile(w), 'utf8');
    expect(await call({ action: 'set_record', id: w.manifest.id, fields: { Amount: 3 } })).toMatch(/^Error: .*nothing was recorded/);
    await expect(setRecord(PLACE, w.manifest.id, { Amount: 3 })).rejects.toThrow(/nothing was recorded/);
    expect(readFileSync(dataFile(w), 'utf8')).toBe(text);
  });
});

describe('set_record on a linked widget', () => {
  it('adds a row to the table, with a change card, and nothing to the card file', async () => {
    const w = await linked();
    const own = readFileSync(dataFile(w), 'utf8');
    const out = await call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'Lunch', Category: 'food', Amount: 38 } });
    expect(out).toMatch(/^Recorded in the table/);
    expect(get().rows.at(-1)!.cells).toEqual({ c1: 'Lunch', c2: 'Food', c3: 38 });
    expect(notes.at(-1)!.tableChange).toMatchObject({ db: T, counts: { added: 1, edited: 0, deleted: 0 } });
    expect(readFileSync(dataFile(w), 'utf8')).toBe(own);
    const id = get().rows.at(-1)!.id;
    expect(await call({ action: 'set_record', id: w.manifest.id, record_id: id, fields: { Amount: 40 } })).toMatch(/1 edited/);
    expect((await tableStore.undoChanges('s1', [notes[0]!.tableChange!.changeId, notes[1]!.tableChange!.changeId]))).toMatchObject({ ok: true, result: { removed: 1 } });
    expect(get()).toEqual(bills());
  });
  it('fills in the conditions of the view, so the new row shows up in it', async () => {
    const w = await linked('Food');
    await call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'Soup', Amount: 9 } });
    const c = get().rows.at(-1)!.cells;
    expect(c.c2).toBe('Food');
    expect(String(c.c4)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const db = bills();
    expect(viewDefaults(db, db.views![1] as any, { c2: 'Transit', c4: '2020-01-01' }, kindOf)).toEqual({}); // what was given wins
  });
  it('follows renames and moves', async () => {
    const w = await linked();
    const db = get(); db.name = 'Family'; db.columns[2]!.name = 'Cost'; put(db);
    mkdirSync(path.join(vault, 'Old')); renameSync(path.join(vault, T), path.join(vault, 'Old/Home.db'));
    expect(await call({ action: 'set_record', id: w.manifest.id, fields: { Amount: 5 } })).toMatch(/^Recorded/);
    expect(get('Old/Home.db').rows.at(-1)!.cells).toEqual({ c3: 5 });
  });
  it('says why nothing was recorded: column gone, table deleted, other library, not found', async () => {
    const w = await linked();
    const own = readFileSync(dataFile(w), 'utf8');
    const set = () => call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'x', Amount: 5 } });
    const db = get(); db.columns = db.columns.filter((c) => c.id !== 'c3'); put(db);
    expect(await set()).toMatch(/^Error: Not recorded: The column this field goes into is no longer in the table[\s\S]*Nothing was saved anywhere/);
    expect(get()).toEqual(db);
    mkdirSync(path.join(vault, '.trash')); renameSync(path.join(vault, T), path.join(vault, '.trash/abc'));
    expect(await set()).toMatch(/was deleted; it is in the trash/);
    rmSync(path.join(vault, '.trash'), { recursive: true });
    const lost = await set();
    expect(lost).toMatch(/cannot be read right now/); expect(lost).toContain('Do not say it was deleted');
    const other = path.join(tmp, 'Work'); mkdirSync(other);
    expect(await call({ action: 'set_record', id: w.manifest.id, fields: { Amount: 5 } }, { amadeusVault: { kind: 'local', root: other, managed: false, protectedRoots: [], generation: 'g' } })).toMatch(/is not in the library that is open/);
    // Another table that now has the old path is not the linked one.
    put({ ...bills(), tableId: 'table-2' });
    expect(await set()).toMatch(/cannot be read right now/);
    expect(get()).toEqual({ ...bills(), tableId: 'table-2' });
    expect(readFileSync(dataFile(w), 'utf8')).toBe(own);
  });
  it('deleting a record is deleting a row: the gate asks every time, and the tool refuses without the answer', async () => {
    const w = await linked();
    const args = { action: 'delete_record', id: w.manifest.id, record_id: 'r1' };
    const gate = await widgetTableGate(args, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE });
    expect(gate).toMatchObject({ deletes: true });
    const asked = await (gate as any).preview();
    expect(asked).toMatchObject({ ok: true, approval: { action: 'delete', deleted: [{ id: 'r1' }] } });
    expect(await call(args)).toMatch(/needs the user to confirm/);
    expect(get()).toEqual(bills());
    expect(await call(args, { userConfirmedCall: true })).toMatch(/changed after the user was asked/); // a yes that names no row
    expect(await call(args, { userConfirmedCall: true, approvedChange: asked.approved })).toMatch(/1 deleted/);
    expect(get().rows.map((r) => r.id)).toEqual(['r2']);
  });
  const ask = async (args: object) => ({ userConfirmedCall: true, approvedChange: (await (await widgetTableGate(args, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE }) as any).preview()).approved });
  it('a yes holds for the rows as they were shown, and only while the widget records there', async () => {
    const w = await linked();
    const del = { action: 'delete_record', id: w.manifest.id, record_id: 'r1' }, edit = { action: 'set_record', id: w.manifest.id, record_id: 'r1', fields: { Amount: 1 } };
    const yes = await ask(del), yesEdit = await ask(edit);
    const db = get(); db.rows[0]!.cells.c3 = 777; put(db);
    expect(await call(del, yes)).toMatch(/Not recorded/); // edited while the question was open
    expect(await call(edit, yesEdit)).toMatch(/Not recorded/);
    expect(await call(del, await ask(edit))).toMatch(/Not recorded/); // a yes to an edit is not one to a deletion
    expect(get()).toEqual(db);
    // The user takes the link off while the question is open: nothing goes into the card's own file either.
    const add = { action: 'set_record', id: w.manifest.id, fields: { Item: 'x', Amount: 3 } }, yesAdd = await ask(add);
    await unlinkWidget(w);
    expect(await call(add, yesAdd)).toMatch(/changed after the user was asked/);
    expect(readWidgetData(w).rows).toEqual([]);
    expect(get()).toEqual(db);
  });
  it('the card never shows the rows of another table that took the place of the linked one', async () => {
    const w = await linked();
    const gate = await widgetTableGate({ action: 'delete_record', id: w.manifest.id, record_id: 'r1' }, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE });
    put({ ...bills(), tableId: 'table-2' });
    expect(await (gate as any).preview()).toMatchObject({ ok: false });
  });
  it('changing the link while the write waits its turn stops it', async () => {
    const w = await linked();
    const real = tableStore.changeTable;
    vi.spyOn(tableStore, 'changeTable').mockImplementationOnce(async (...a) => { await unlinkWidget(w); return real(...a); });
    expect(await call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'x', Amount: 3 } })).toMatch(/Not recorded/);
    expect(get()).toEqual(bills());
  });
  it('an emptied field does not undo what the view asks for', async () => {
    const w = await linked('Food');
    await call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'Soup', Amount: 9, Category: null } });
    expect(get().rows.at(-1)!.cells.c2).toBe('Food');
  });
  it('another view keeps the columns: a new one with the old name is not taken for the one that was deleted', async () => {
    const w = await linked();
    const db = get(); db.columns = [...db.columns.filter((c) => c.id !== 'c3'), { id: 'c9', name: 'Amount', type: 'number' }]; put(db);
    const r = await linkWidget(w, src(), T, { view: 'Food' });
    expect(r.link.fields.find((x) => x.f === 'Amount')!.c).toBe('c3');
    await expect(linkWidget(w, src(), T, { strict: true })).rejects.toMatchObject({ unmatched: ['Amount'] });
    expect((await linkWidget(w, src(), T, { fields: { Amount: 'c9' } })).link.fields.find((x) => x.f === 'Amount')!.c).toBe('c9');
  });
  it('a yes to one table does not reach another one, or a call nobody was asked about', async () => {
    const w = await linked();
    const args = { action: 'delete_record', id: w.manifest.id, record_id: 'r1' };
    const yes = await ask(args);
    const other = { ...bills(), name: 'Other', tableId: 'table-2' };
    writeFileSync(path.join(vault, 'Other.db'), JSON.stringify(other));
    await linkWidget(w, src(), 'Other.db');
    expect(await call(args, yes)).toMatch(/Not recorded/);
    expect(JSON.parse(readFileSync(path.join(vault, 'Other.db'), 'utf8'))).toEqual(other);
    expect(get()).toEqual(bills());
    expect(await call({ ...args, record_id: 'r2' }, { userConfirmedCall: true })).toMatch(/Not recorded/);
    expect(await widgetTableGate(args, { sessionId: 's1', runId: 'run1' })).toBeNull(); // no place: not asked, so not done
  });
  it('a widget of a project is asked about like any other, with the rows it would delete', async () => {
    const dir = path.join(tmp, 'project'), place = { agentSlug: 'tester', projectDir: dir };
    mkdirSync(dir, { recursive: true });
    const w = (await createWidget(place, { name: 'ledger', title: 'Ledger', entry: 'widget.json', content: doc })).widget;
    expect(w.scope).toBe('project');
    await linkWidget(w, src(), T);
    const args = { action: 'delete_record', id: w.manifest.id, record_id: 'r1' };
    expect(await widgetTableGate(args, { sessionId: 's1', runId: 'run1', widgetPlace: placeOf({ agentSlug: 'tester', projectPath: dir, projectScoped: true } as any) })).toMatchObject({ deletes: true });
    // Asked without the project: it is not found there, and a general yes does not count for the table.
    expect(await widgetTableGate({ ...args, record_id: 'r2' }, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE })).toBeNull();
    expect(await call({ ...args, record_id: 'r2' }, { projectPath: dir, projectScoped: true, userConfirmedCall: true })).toMatch(/Not recorded/);
    expect(get()).toEqual(bills());
  });
  it('counts towards the rows of the reply, together with the table tools', async () => {
    const w = await linked();
    vi.spyOn(tableStore, 'rowsTouched').mockResolvedValue(20);
    expect(await widgetTableGate({ action: 'set_record', id: w.manifest.id, fields: { Amount: 1 } }, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE })).toMatchObject({ overLimit: true });
    const plain = await widget(doc, 'plain');
    expect(await widgetTableGate({ action: 'set_record', id: plain.manifest.id, fields: { Amount: 1 } }, { sessionId: 's1', runId: 'run1', widgetPlace: PLACE })).toBeNull();
  });
});

describe('link_table', () => {
  it('links by path or name, and asks for the fields it cannot place', async () => {
    const w = await widget(doc.replaceAll('r.Amount', 'r.cost'));
    const no = await call({ action: 'link_table', id: w.manifest.id, table: 'Bills' });
    expect(no).toMatch(/^Error: Not linked/); expect(no).toContain('"cost"');
    expect(readWidgetData(w).link).toBeNull();
    expect(await call({ action: 'link_table', id: w.manifest.id, table: 'Bills', view: 'food', fields_to_columns: { cost: 'Amount' } })).toMatch(/^Linked widget/);
    expect(readWidgetData(w).link).toMatchObject({ view: 'v2', viewName: 'Food' });
    expect(notes.at(-1)!.widgetLink).toMatchObject({ id: w.manifest.id });
  });
  it('makes a new table, never over an existing file, and none when the fields do not fit', async () => {
    const w = await widget();
    const columns = [{ name: 'Day', type: 'date' }, { name: 'Category', type: 'select', options: ['Food'] }, { name: 'Amount', type: 'number' }];
    expect(await call({ action: 'link_table', id: w.manifest.id, new_table: { name: 'Fresh', columns: columns.slice(0, 2) } })).toContain('"Amount"');
    expect(() => get('Fresh.db')).toThrow();
    put(bills(), 'Taken.db');
    expect(await call({ action: 'link_table', id: w.manifest.id, new_table: { name: 'Taken', columns } })).toMatch(/already a file with that name/);
    expect(get('Taken.db')).toEqual(bills());
    expect(await call({ action: 'link_table', id: w.manifest.id, new_table: { name: 'Fresh', columns } })).toMatch(/to a new table/);
    expect(get('Fresh.db')).toMatchObject({ name: 'Fresh', rows: [], tableId: readWidgetData(w).link!.t });
  });
  it('an HTML widget cannot be linked', async () => {
    const w = (await createWidget(PLACE, { name: 'page', entry: 'widget.html', content: '<b>x</b>' })).widget;
    expect(await call({ action: 'link_table', id: w.manifest.id, table: T })).toMatch(/only a native widget/);
  });
  it('reads the rows of the table inside the fence', async () => {
    const w = await linked('Food');
    const out = await call({ action: 'read', id: w.manifest.id });
    expect(out).toContain('1 rows');
    expect(out.slice(0, out.indexOf('<web_data'))).not.toContain('Tea');
  });
});

describe('moving the card\'s own records', () => {
  const start = async () => {
    const w = await widget();
    for (const [i, a] of [[1, 10], [2, 20], [3, 30]]) await setRecord(PLACE, w.manifest.id, { Item: `old ${i}`, Category: i === 3 ? 'Books' : 'Food', Amount: a });
    await linkWidget(w, src(), T);
    return w;
  };
  it('moves nothing on its own; then all, once, with new options, and undo puts everything back', async () => {
    const w = await start();
    expect(get()).toEqual(bills());
    expect(await planMove(w, src())).toMatchObject({ records: 3, empty: ['Day'], unfit: null, fields: [{ f: 'Item', c: 'c1' }, { f: 'Category', c: 'c2' }, { f: 'Amount', c: 'c3' }] });
    expect(get()).toEqual(bills());
    const r = await moveRecords(w, src());
    expect(r).toMatchObject({ moved: 3, left: 0, changes: [{ counts: { added: 3 }, newOptions: [{ values: ['Books'] }] }] });
    expect(get().rows).toHaveLength(5);
    expect(readWidgetData(w).moved).toHaveLength(3); // the originals are still here
    expect(await moveRecords(w, src())).toMatchObject({ moved: 0, left: 0 });
    expect(get().rows).toHaveLength(5);
    expect(await undoMove(w)).toMatchObject({ ok: true, result: { removed: 3 } });
    expect(get()).toEqual(bills());
    expect(readWidgetData(w)).toMatchObject({ rows: [{}, {}, {}], moved: [], link: { keep: true } });
    expect((await lastMove(w))!.undone).toMatchObject({ removed: 3 });
  });
  it('cut off after the rows were written: the next try adds nothing twice, and undo covers both tries', async () => {
    const w = await start();
    const real = tableStore.readTable;
    let n = 0;
    vi.spyOn(tableStore, 'readTable').mockImplementation(async (...a) => { if (++n === 2 && get().rows.length > 2) throw new Error('power cut'); return real(...a); });
    await expect(moveRecords(w, src())).rejects.toThrow('power cut');
    vi.restoreAllMocks();
    expect(get().rows).toHaveLength(5);
    expect(readWidgetData(w).rows).toHaveLength(3); // not confirmed, so still the card's own
    expect(await moveRecords(w, src())).toMatchObject({ moved: 3, left: 0, changes: [{ counts: { added: 3 } }] });
    expect(get().rows).toHaveLength(5);
    expect(await undoMove(w)).toMatchObject({ ok: true });
    expect(get()).toEqual(bills());
  });
  it('leaves a record that does not fit in the card, whole, and says which field', async () => {
    const w = await widget();
    await setRecord(PLACE, w.manifest.id, { Item: 'ok', Amount: 1 });
    await setRecord(PLACE, w.manifest.id, { Item: 'bad', Amount: 'lots', Category: 'Rare' });
    await linkWidget(w, src(), T);
    expect((await planMove(w, src())).unfit).toEqual({ n: 1, field: 'Amount', column: 'Amount' });
    expect(await moveRecords(w, src())).toMatchObject({ moved: 1, left: 1 });
    expect(readWidgetData(w).rows.map((r) => r.cells.Item)).toEqual(['bad']);
    expect(get().columns[1]!.options).toEqual(['Food', 'Transit']); // no option from a record that stayed
  });
  it('the originals stay for good, whatever happens to the rows', async () => {
    const w = await widget();
    await setRecord(PLACE, w.manifest.id, { Item: 'whole', Amount: 1 });
    await setRecord(PLACE, w.manifest.id, { Item: 'part', Amount: 2, Shop: 'corner' });
    await linkWidget(w, src(), T);
    expect((await planMove(w, src())).fields.find((x) => x.f === 'Shop')).toEqual({ f: 'Shop', c: null });
    await moveRecords(w, src());
    await purgeExpiredWidgets(Date.now() + 400 * 86400_000);
    expect(readWidgetData(w).moved.map((r) => r.cells.Item)).toEqual(['whole', 'part']);
    expect(get().rows).toHaveLength(4);
  });
  it('undo leaves a row whose record was deleted from the card: it is the only copy', async () => {
    const w = await start();
    await moveRecords(w, src());
    await unlinkWidget(w);
    const gone = readRecords(w).rows[0]!;
    await deleteRecord(PLACE, w.manifest.id, gone.id);
    await linkWidget(w, src(), T);
    await moveRecords(w, src());
    expect(await undoMove(w)).toMatchObject({ ok: true });
    expect(get().rows.some((r) => r.cells.c1 === gone.cells.Item)).toBe(true);
    expect(get().rows).toHaveLength(3);
    expect(readWidgetData(w).rows).toHaveLength(2);
  });
  it('an undo that cannot be done leaves the marks as they were', async () => {
    const w = await start();
    await moveRecords(w, src());
    vi.spyOn(tableStore, 'undoChanges').mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await undoMove(w)).toEqual({ ok: false, reason: 'unavailable' });
    expect(readWidgetData(w).moved).toHaveLength(3);
  });
  it('an undo note that cannot be read just now: nothing is taken out', async () => {
    const w = await start();
    await moveRecords(w, src());
    vi.spyOn(tableStore, 'allJournals').mockResolvedValue([]);
    expect(await undoMove(w)).toEqual({ ok: false, reason: 'not_found' });
    expect(get().rows).toHaveLength(5);
    expect(readWidgetData(w).moved).toHaveLength(3);
  });
  it('another table is in its place when the rows are read back: no record counts as moved', async () => {
    const w = await start();
    const real = tableStore.changeTable;
    vi.spyOn(tableStore, 'changeTable').mockImplementation(async (...a) => { await real(...a); put({ ...get(), tableId: 'table-2' }); });
    await expect(moveRecords(w, src())).rejects.toThrow(/also stay in the card/);
    expect(readWidgetData(w).rows).toHaveLength(3);
  });
  it('a click made while another table was linked does nothing', async () => {
    const w = await start();
    await expect(moveRecords(w, src(), {}, { t: 'another' })).rejects.toThrow(/changed meanwhile/);
    await moveRecords(w, src());
    await expect(undoMove(w, undefined, { at: 'an earlier move' })).rejects.toThrow(/changed meanwhile/);
    expect(get().rows).toHaveLength(5);
  });
  it('undo takes the marks off before the rows, so a purge can never take the last copy', async () => {
    const w = await start();
    await moveRecords(w, src());
    vi.spyOn(tableStore, 'undoChanges').mockRejectedValue(new Error('power cut'));
    await expect(undoMove(w)).rejects.toThrow('power cut');
    await purgeExpiredWidgets(Date.now() + 31 * 86400_000);
    expect(readWidgetData(w).rows).toHaveLength(3);
  });
  it('unlinking gives the card its originals back; the table keeps its rows', async () => {
    const w = await start();
    await moveRecords(w, src());
    await unlinkWidget(w);
    expect(readRecords(w).rows).toHaveLength(3);
    expect(get().rows).toHaveLength(5);
    expect(await call({ action: 'set_record', id: w.manifest.id, fields: { Item: 'mine' } })).toMatch(/^Added record/);
    expect(get().rows).toHaveLength(5);
    await linkWidget(w, src(), T);
    expect(await moveRecords(w, src())).toMatchObject({ moved: 4, left: 0 });
    expect(get().rows).toHaveLength(6);
  });
  it('a record edited while it was being moved stays the card\'s own', async () => {
    const w = await start();
    const real = tableStore.changeTable;
    vi.spyOn(tableStore, 'changeTable').mockImplementation(async (...a) => { await real(...a); await changeWidgetData(w, ({ link, rows }) => { rows[0]!.cells.Amount = 99; return { link }; }); });
    expect(await moveRecords(w, src())).toMatchObject({ moved: 2, left: 1 });
    vi.restoreAllMocks();
    // Its row is already there with the old value: neither is written over, and the record stays on the card.
    expect(await planMove(w, src())).toMatchObject({ records: 1, differ: 1 });
    expect(await moveRecords(w, src())).toMatchObject({ moved: 0, left: 1 });
    expect(readWidgetData(w).rows.map((r) => r.cells.Amount)).toEqual([99]);
    expect(get().rows).toHaveLength(5);
  });
  it('undo takes back only the last move, also after the table was renamed', async () => {
    const w = await start();
    const real = tableStore.changeTable;
    vi.spyOn(tableStore, 'changeTable').mockImplementationOnce(async (...a) => { await real(...a); await changeWidgetData(w, ({ link, rows }) => { rows[0]!.cells.Amount = 99; return { link }; }); });
    expect(await moveRecords(w, src())).toMatchObject({ moved: 2, left: 1 });
    await changeWidgetData(w, ({ link, rows }) => { rows.find((x) => !x.moved)!.cells.Amount = 10; return { link }; });
    await new Promise((r) => setTimeout(r, 5)); // the two moves have different times
    expect(await moveRecords(w, src())).toMatchObject({ moved: 1, left: 0 });
    renameSync(path.join(vault, T), path.join(vault, 'Home.db'));
    expect(await undoMove(w)).toMatchObject({ ok: true, result: { removed: 1 } });
    expect(readWidgetData(w)).toMatchObject({ rows: [{ cells: { Item: 'old 1' } }], moved: [{}, {}] });
    expect(get('Home.db').rows.map((r) => r.cells.c1)).toEqual([...bills().rows.map((r) => r.cells.c1), 'old 2', 'old 3']);
  });
  it('a move whose undo note cannot be read back marks nothing', async () => {
    const w = await start();
    vi.spyOn(tableStore, 'allJournals').mockResolvedValueOnce([]);
    await expect(moveRecords(w, src())).rejects.toThrow(/cannot be read back/);
    expect(readWidgetData(w)).toMatchObject({ rows: [{}, {}, {}], moved: [] });
    expect(await moveRecords(w, src())).toMatchObject({ moved: 3 });
    expect(await undoMove(w)).toMatchObject({ ok: true, result: { removed: 3 } });
  });
  it('counts what cannot go, and a move of nothing leaves the question open', async () => {
    const w = await widget();
    await setRecord(PLACE, w.manifest.id, { Item: 'a', Done: false });
    await setRecord(PLACE, w.manifest.id, { Done: false });
    await linkWidget(w, src(), T);
    expect(await planMove(w, src(), { Item: null })).toMatchObject({ records: 2, bare: 2, fields: [{ f: 'Item', c: null }, { f: 'Done', c: null }] });
    expect(await moveRecords(w, src(), { Item: null })).toMatchObject({ moved: 0, left: 2 });
    expect(readWidgetData(w).link!.keep).toBeUndefined();
    expect(await moveRecords(w, src())).toMatchObject({ moved: 1, left: 1 });
  });
});

describe('what the card computes', () => {
  const link: WidgetTableLink = { v: 1, t: 'table-1', db: T, name: 'Bills', at: '', fields: [{ f: 'Amount', c: 'c3', n: 'Amount' }, { f: 'Category', c: 'c2', n: 'Category' }, { f: 'Day', c: 'c4', n: 'Day' }] };
  const env = (db: DbFile, rows = db.rows) => {
    const r = linkedRecords(db, rows, link, ['Amount', 'Category', 'Day'], (c, v) => shownCell(c, v, new Map()), kindOf);
    return { r, env: documentEnv(readUIDocument(JSON.parse(doc)), {}, new Map(), 'en', r.rows as any, true) };
  };
  it('skips blank numbers, reads long tables, and shows a dash where a column is gone', () => {
    const db = bills();
    expect(env(db).env.text("sum(each(records,'r',r.Amount))")).toBe('4');
    const many = Array.from({ length: 900 }, (_, i) => ({ id: `x${i}`, cells: { c2: 'Food', c3: 1 } }));
    expect(env(db, many).env.text("sum(each(records,'r',r.Amount))")).toBe('900');
    expect(env(db, many).env.text('{{count(food)}}')).toBe('900');
    db.columns = db.columns.filter((c) => c.id !== 'c3');
    const gone = env(db);
    expect(gone.r.gone.map((x) => x.n)).toEqual(['Amount']);
    expect(gone.env.text("sum(each(records,'r',r.Amount))")).toBe('—');
    expect(gone.env.text('count(records)')).toBe('2');
    expect(gone.env.text("¥{{sum(each(records,'r',r.Amount))}}")).toBe('—');
    const cell = gone.env.cell("each(food,'r',[r.Day,format(r.Amount,'number',2)])");
    expect(cell).toEqual({ ok: true, value: [['2026-12-01', MISSING_FIELD]] });
    db.columns = db.columns.filter((c) => c.id !== 'c2');
    expect(env(db).env.text('{{count(food)}}')).toBe('—'); // a filter on a missing column is not "no rows"
    expect(env(db).env.text("sum(each(records,'r',r.Category ? 1 : 0))")).toBe('—');
    expect(env(db).env.text("{{count(filter(records,'r',r.Category))}}")).toBe('—');
    expect(env(db).env.text("{{count(filter(records,'r',includes(r.Category,'foo')))}}")).toBe('—');
  });
  it('a widget with records of its own computes exactly as before', () => {
    const own = documentEnv(readUIDocument(JSON.parse(doc)), {}, new Map(), 'en', [{ id: 'a', cells: { Amount: null } }] as any);
    expect(own.text("sum(each(records,'r',r.Amount))")).toBe('—');
  });
});
