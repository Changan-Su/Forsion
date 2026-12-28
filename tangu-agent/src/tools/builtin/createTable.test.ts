import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { DbFile } from '../../contracts/db/types.js';
import { formFields, publicForm } from '../../contracts/db/formView.js';
import { tableResultMeta, type DbCardParams, type TableChange, type TableDesign } from '../../contracts/tableChange.js';
import { AmadeusConflictError, AmadeusNotFoundError, type AmadeusNotes } from '../../seams/cloudBrain.js';
import { gateToolCall, resolveApproval } from '../../services/approvals.js';
import { changesStatus, undoChanges } from '../../services/tableStore.js';
import { listTrash } from '../../services/trash.js';
import { createTanguProfile } from '../../profiles/index.js';
import '../registry.js';
import { hostExecProvider } from '../hostExec.js';
import type { ToolContext } from '../toolTypes.js';
import { applyPatchProvider } from './applyPatch.js';
import { tablesProvider } from './tables.js';

const published = vi.hoisted(() => [] as Array<{ type: string; payload: any }>);
vi.mock('../../services/eventBus.js', async (orig) => ({ ...(await orig<object>()), publish: async (_run: string, type: string, payload: any) => { published.push({ type, payload }); } }));
const swap = vi.hoisted(() => ({ before: undefined as undefined | (() => void) }));
vi.mock('../../services/trash.js', async (orig) => { const m = await orig<typeof import('../../services/trash.js')>(); return { ...m, moveToTrash: (i: Parameters<typeof m.moveToTrash>[0]) => { swap.before?.(); return m.moveToTrash(i); } }; });

let tmp: string, vault: string, env: Record<string, string | undefined>;
const ENV = ['TANGU_HOME', 'FORSION_AMADEUS_VAULT', 'FORSION_AMADEUS_CONFIG'];
const profile = createTanguProfile({ sandboxMode: 'none' });
let results: Array<{ tableChange?: TableChange; tableDesign?: TableDesign; dbCard?: DbCardParams }>;
const file = (rel: string): string => path.join(vault, rel);
const get = (rel: string): DbFile => JSON.parse(readFileSync(file(rel), 'utf8'));
const put = (rel: string, db: unknown): void => { mkdirSync(path.dirname(file(rel)), { recursive: true }); writeFileSync(file(rel), JSON.stringify(db)); };
const ctx = (over: object = {}): ToolContext => ({
  sessionId: 's1', runId: 'run1', userId: 'u', appId: 'a', execMode: 'host', profile, uiLocale: 'zh',
  amadeusVault: { kind: 'local', root: vault, protectedRoots: [vault], managed: false, generation: 'g' }, noteTableResult: (d: any) => { results.push(d); }, ...over,
} as unknown as ToolContext);
const run = (name: string, args: object, over: object = {}): Promise<string> => Promise.resolve(tablesProvider.tools().find((t) => t.name === name)!.execute(args as any, ctx(over))) as Promise<string>;
const create = (args: object, over: object = {}): Promise<string> => run('amadeus_create_table', args, over);
/** What is inside the untrusted-data fence. */
const inside = (out: string): any => { const s = out.slice(out.indexOf('<web_data')); return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); };
const journals = (): string[] => { const d = path.join(tmp, 'home'); return existsSync(d) ? (readdirSync(d, { recursive: true }) as string[]).filter((f) => /tc_\w+\.json$/.test(String(f))) : []; };
const madeId = (): string => results.find((r) => r.tableDesign)!.tableDesign!.changeId!;
const rowIds = (): string[] => results.flatMap((r) => r.tableChange?.changeId ?? []);

const FORM = {
  name: '活动报名问卷',
  columns: [
    { name: '怎么称呼你', type: 'text' },
    { name: '想参加哪场', type: 'select', options: ['读书会', '放映', '其他'] },
    { name: '带几个人', type: 'number' },
    { name: '登记时间', type: 'created' },
  ],
  views: [
    { name: '回答', type: 'table' },
    { name: '报名表', type: 'form', form: {
      title: '活动报名', intro: '周五前填完', submit_text: '报名',
      questions: [
        { column: '怎么称呼你', required: true },
        { column: '想参加哪场', label: '你想参加哪一场？', required: true, ask_more: [{ option: '其他', column: '其他活动' }] },
        { column: '带几个人', show_if: { column: '想参加哪场', any_of: ['读书会'] } },
      ],
    } },
  ],
};

beforeEach(() => {
  env = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  tmp = mkdtempSync(path.join(os.tmpdir(), 'create-table-'));
  vault = path.join(tmp, 'vault'); mkdirSync(vault);
  process.env.TANGU_HOME = path.join(tmp, 'home'); process.env.FORSION_AMADEUS_VAULT = vault; delete process.env.FORSION_AMADEUS_CONFIG;
  results = []; published.length = 0;
});
afterEach(() => {
  for (const k of ENV) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  rmSync(tmp, { recursive: true, force: true });
});

describe('making a table', () => {
  it('writes columns, views and the form as asked, read back the way the app reads them', async () => {
    const out = await create(FORM);
    const db = get('活动报名问卷.db');
    expect(db).toMatchObject({ version: 2, name: '活动报名问卷', rows: [] });
    expect(db.tableId).toMatch(/^[0-9a-f-]{36}$/);
    // The follow-up column goes right after its question and is not a question itself.
    expect(db.columns.map((c) => [c.name, c.type])).toEqual([['怎么称呼你', 'text'], ['想参加哪场', 'select'], ['其他活动', 'text'], ['带几个人', 'number'], ['登记时间', 'created']]);
    const form = db.views![1]!, id = (n: string): string => db.columns.find((c) => c.name === n)!.id;
    expect(formFields(db.columns, form).map((c) => c.name)).toEqual(['怎么称呼你', '想参加哪场', '带几个人']);
    const pub = publicForm(db, form);
    expect(pub).toMatchObject({ title: '活动报名', intro: '周五前填完', submitText: '报名' });
    expect(pub.questions).toEqual([
      { id: id('怎么称呼你'), label: '怎么称呼你', type: 'text', required: true },
      { id: id('想参加哪场'), label: '你想参加哪一场？', type: 'select', required: true, options: ['读书会', '放映', '其他'], layout: 'tiles', fill: [{ option: '其他', id: id('其他活动'), required: true }] },
      { id: id('带几个人'), label: '带几个人', type: 'number', when: { id: id('想参加哪场'), in: ['读书会'] } },
    ]);
    // The answer opens on the form, and the names stay inside the fence.
    expect(out).toContain('already sees this form');
    expect(out.slice(0, out.indexOf('<web_data'))).not.toContain('活动');
    expect(results.at(-1)).toMatchObject({ tableDesign: { v: 1, action: 'create', db: '活动报名问卷.db', name: '活动报名问卷', columns: 5, views: 2 }, dbCard: { db: '活动报名问卷.db', view: form.id, t: db.tableId } });
    expect(tableResultMeta('amadeus_create_table', results.at(-1))).toEqual(results.at(-1));
    expect(tableResultMeta('some_plugin_tool', results.at(-1))).toEqual({});
  });

  it('without views gives one table view, named in the language of the app', async () => {
    await create({ name: '开销', columns: [{ name: '项目', type: 'text' }, { name: '日期', type: 'date' }] });
    await create({ name: 'Spending', columns: [{ name: 'Item', type: 'text' }] }, { uiLocale: 'en' });
    expect(get('开销.db').views).toMatchObject([{ name: '表格', type: 'table' }]);
    expect(get('开销.db').columns[1]!.type).toBe('calendarDate');
    expect(get('Spending.db').views).toMatchObject([{ name: 'Table' }]);
    expect(results.at(-1)!.dbCard!.view).toBe(get('Spending.db').views![0]!.id);
  });

  it('sets up every kind of view', async () => {
    put('Shops.db', { version: 2, name: 'Shops', columns: [{ id: 's', name: 'Shop', type: 'text' }], rows: [{ id: 'r1', cells: { s: 'Corner' } }] });
    const out = await create({
      name: 'Plan', columns: [{ name: 'Task', type: 'text' }, { name: 'State', type: 'select', options: ['Todo', 'Done'] }, { name: 'From', type: 'date' }, { name: 'To', type: 'date' }, { name: 'Cost', type: 'number' }, { name: 'Shop', type: 'link', links_to: 'Shops', multiple: true }],
      views: [
        { type: 'table', group_by: 'State', filters: [{ column: 'Cost', op: 'gt', value: '5' }, { column: 'Shop', op: 'has', value: 'Corner' }], match: 'or', sort: [{ column: 'Cost', dir: 'desc' }, { column: 'Task' }], hidden: ['To'] },
        { type: 'board', group_by: 'State' }, { type: 'calendar', date_column: 'From' }, { type: 'gantt', date_column: 'From', end_column: 'To' },
        { type: 'chart', group_by: 'State', chart: 'donut', sum: 'Cost' }, { type: 'gallery' }, { type: 'list' }, { type: 'form' },
      ],
    });
    expect(out).toMatch(/^Created/);
    const db = get('Plan.db'), id = (n: string): string => db.columns.find((c) => c.name === n)!.id;
    expect(db.columns.at(-1)).toMatchObject({ type: 'rowlink', refDb: 'Shops.db', multiple: true });
    expect(db.views).toMatchObject([
      { type: 'table', groupBy: id('State'), filters: [{ colId: id('Cost'), op: 'gt', value: 5 }, { colId: id('Shop'), op: 'has', value: 'r1' }], filterMode: 'or', sort: { colId: id('Cost'), dir: 'desc' }, sorts: [{ colId: id('Cost'), dir: 'desc' }, { colId: id('Task'), dir: 'asc' }], hidden: [id('To')] },
      { type: 'kanban', groupBy: id('State') }, { type: 'calendar', dateCol: id('From') }, { type: 'gantt', gantt: { startCol: id('From'), endCol: id('To') } },
      { type: 'chart', groupBy: id('State'), chartKind: 'donut', agg: 'sum', valueCol: id('Cost') }, { type: 'gallery' }, { type: 'list' }, { type: 'form' },
    ]);
  });

  it('says when answers only arrive once the app is open', async () => {
    expect(await create({ name: 'N', columns: [{ name: 'A', type: 'text' }, { name: 'No', type: 'autonumber' }], views: [{ type: 'form' }] })).toContain('once the user opens the app');
    expect(await create({ name: 'M', columns: [{ name: 'A', type: 'text' }], views: [{ type: 'form' }] })).not.toContain('once the user opens the app');
  });

  const T = { name: 'A', type: 'text' }, S = { name: 'S', type: 'select', options: ['x', 'y'] };
  const form = (questions: object[], more: object = {}) => ({ name: 'Bad', columns: [T, S, { name: 'B', type: 'text' }], views: [{ type: 'form', form: { questions, ...more } }] });
  it.each<[string, object, RegExp]>([
    ['a key nobody knows', { name: 'Bad', columns: [T], note: 1 }, /keys that are not known/],
    ['an unknown key of a column', { name: 'Bad', columns: [{ ...T, formula: '1' }] }, /keys that are not known/],
    ['an unknown column type', { name: 'Bad', columns: [{ name: 'A', type: 'formula' }] }, /column types are/],
    ['two columns of one name', { name: 'Bad', columns: [T, { name: ' a ', type: 'number' }] }, /same name/],
    ['options on a text column', { name: 'Bad', columns: [{ ...T, options: ['x'] }] }, /only select/],
    ['an option twice', { name: 'Bad', columns: [{ name: 'S', type: 'select', options: ['x', 'X'] }] }, /listed twice/],
    ['no columns', { name: 'Bad', columns: [] }, /1 to 30/],
    ['too many columns', { name: 'Bad', columns: Array.from({ length: 31 }, (_, i) => ({ name: `c${i}`, type: 'text' })) }, /1 to 30/],
    ['a link without a target', { name: 'Bad', columns: [T, { name: 'L', type: 'link' }] }, /links_to/],
    ['a link to nothing', { name: 'Bad', columns: [T, { name: 'L', type: 'link', links_to: 'gone.db' }] }, /no table at that path/],
    ['a name that is no file name', { name: 'a/b', columns: [T] }, /file name/],
    ['a folder that is not there', { name: 'Bad', folder: 'nowhere', columns: [T] }, /no such folder/],
    ['a way out of the library', { name: 'Bad', folder: '../x', columns: [T] }, /relative to the vault/],
    ['an unknown view type', { name: 'Bad', columns: [T], views: [{ type: 'pivot' }] }, /view types are/],
    ['a key of another view type', { name: 'Bad', columns: [T, S], views: [{ type: 'gallery', group_by: 'S' }] }, /does not take group_by/],
    ['a board without a select column', { name: 'Bad', columns: [T], views: [{ type: 'board' }] }, /needs a select column/],
    ['two views of one name', { name: 'Bad', columns: [T], views: [{ name: 'V', type: 'table' }, { name: 'v', type: 'list' }] }, /same name/],
    ['a filter that cannot work', { name: 'Bad', columns: [T, S], views: [{ type: 'table', filters: [{ column: 'S', op: 'eq', value: 'z' }] }] }, /not one of the options/],
    ['hiding the title', { name: 'Bad', columns: [T, S], views: [{ type: 'table', hidden: ['A'] }] }, /cannot be hidden/],
    ['a condition on a later question', form([{ column: 'B', show_if: { column: 'S', any_of: ['x'] } }, { column: 'S' }]), /must come earlier/],
    ['a condition on a text question', form([{ column: 'A' }, { column: 'B', show_if: { column: 'A', any_of: ['x'] } }]), /select or multiselect/],
    ['a condition on an option that is not there', form([{ column: 'S' }, { column: 'B', show_if: { column: 'S', any_of: ['z'] } }]), /not one of the options/],
    ['the same question twice', form([{ column: 'A' }, { column: 'a' }]), /already a question/],
    ['a question without a column', form([{ column: 'Z' }]), /no such column/],
    ['a follow-up that is itself a question', form([{ column: 'S', ask_more: [{ option: 'x', column: 'B' }] }, { column: 'B' }]), /name of its own/],
    ['two follow-ups into one column', form([{ column: 'S', ask_more: [{ option: 'x', column: 'M' }, { option: 'y', column: 'M' }] }]), /column of its own/],
    ['a column without a type', { name: 'Bad', columns: [{ name: 'A' }] }, /needs a type/],
    ['a view without a type', { name: 'Bad', columns: [T], views: [{ name: 'V' }] }, /needs a type/],
    ['an empty list of questions', form([]), /is empty/],
    ['an option that cannot be stored', { name: 'Bad', columns: [{ name: 'S', type: 'select', options: ['__proto__'] }] }, /cannot be stored/],
    ['a name Windows keeps for itself', { name: 'CON.list', columns: [T] }, /file name/],
    ['a folder the app skips', { name: 'Bad', folder: 'node_modules', columns: [T] }, /not one for tables/],
    ['a form key nobody knows', form([{ column: 'A' }], { theme: 'dark' }), /keys that are not known/],
  ])('makes nothing for %s', async (_what, args, why) => {
    const out = await create(args);
    expect(out).toMatch(/^Error: /); expect(out).toMatch(why);
    expect(readdirSync(vault)).toEqual([]); expect(results).toEqual([]); expect(journals()).toEqual([]);
  });

  it('a second form without questions does not ask for the follow-up of the first, nor for a link', async () => {
    put('To.db', { version: 2, name: 'To', columns: [{ id: 't', name: 'T', type: 'text' }], rows: [], tableId: 'to' });
    expect(await create({ name: 'Two', columns: [T, S, { name: 'L', type: 'link', links_to: 'To.db' }], views: [
      { name: 'one', type: 'form', form: { questions: [{ column: 'S', ask_more: [{ option: 'x', column: 'More' }] }] } }, { name: 'two', type: 'form' }] })).toMatch(/^Created/);
    const db = get('Two.db');
    expect(formFields(db.columns, db.views![1]!).map((c) => c.name)).toEqual(['A', 'S']);
  });
  it('a follow-up column that was also listed as a column is used, not made twice', async () => {
    expect(await create(form([{ column: 'S', ask_more: [{ option: 'x', column: 'B' }] }]))).toMatch(/^Created/);
    expect(get('Bad.db').columns.map((c) => c.name)).toEqual(['A', 'S', 'B']);
  });

  it('never replaces a file of that name', async () => {
    put('Money/Bills.db', { version: 2, name: 'Bills', columns: [], rows: [] }); writeFileSync(file('app.db'), 'SQLite format 3\0rest');
    const before = readFileSync(file('Money/Bills.db'), 'utf8');
    expect(await create({ name: 'Bills', folder: 'Money', columns: [T] })).toMatch(/already a table/);
    await expect(create({ name: 'app', columns: [T] })).rejects.toThrow();
    expect(readFileSync(file('Money/Bills.db'), 'utf8')).toBe(before); expect(readFileSync(file('app.db'), 'utf8')).toContain('SQLite');
    expect(journals()).toEqual([]);
    expect(await create({ name: 'Other', folder: 'Money/', columns: [T] })).toMatch(/^Created/);
    expect(existsSync(file('Money/Other.db'))).toBe(true);
  });

  it('does not count towards the rows of a reply', async () => {
    await create({ name: 'A', columns: [T] });
    expect(await run('amadeus_add_rows', { table: 'A.db', rows: Array.from({ length: 20 }, (_, i) => ({ A: `x${i}` })) })).toMatch(/20 added/);
  });

  it('points at this tool when a table is not there', async () => {
    expect(await run('amadeus_add_rows', { table: 'none.db', rows: [{ A: 'x' }] })).toMatch(/no table at that path.*amadeus_create_table/);
    expect(await run('amadeus_add_rows', { table: 'none', rows: [{ A: 'x' }] })).toMatch(/no table with that name.*amadeus_create_table/);
  });
});

describe('the setup of one table', () => {
  it('comes inside the fence and makes the same table again', async () => {
    await create(FORM);
    const out = await run('amadeus_list_tables', { table: '活动报名问卷' });
    expect(out.slice(0, out.indexOf('<web_data'))).not.toContain('活动');
    const strip = (v: unknown): unknown => (Array.isArray(v) ? v.map(strip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !['id', 'readOnly', 'settings'].includes(k)).map(([k, x]) => [k, strip(x)])) : v);
    const { columns, views } = strip(inside(out)) as { columns: object[]; views: any[] };
    expect(views[1].form.questions[1]).toEqual({ column: '想参加哪场', label: '你想参加哪一场？', required: true, ask_more: [{ option: '其他', column: '其他活动' }] });
    expect(await create({ name: 'Again', columns, views })).toMatch(/^Created/);
    const plain = (db: DbFile): string => { let s = JSON.stringify({ c: db.columns, v: db.views }); [...db.columns, ...db.views!].forEach((x, i) => { s = s.replaceAll(x.id, `#${i}`); }); return s; };
    expect(plain(get('Again.db'))).toBe(plain(get('活动报名问卷.db')));
    expect(get('Again.db').tableId).not.toBe(get('活动报名问卷.db').tableId);
  });
  it('keeps what the create tool has no word for under settings', async () => {
    put('F.db', { version: 2, name: 'F', columns: [{ id: 'a', name: 'A', type: 'number', unitPrefix: '¥' }, { id: 'f', name: 'F', type: 'formula', formula: '1+1' }], rows: [], views: [{ id: 'v', name: 'V', type: 'table', stats: { a: 'sum' } }] });
    const v = inside(await run('amadeus_list_tables', { table: 'F.db' }));
    expect(v.columns).toEqual([{ id: 'a', name: 'A', type: 'number', settings: { unitPrefix: '¥' } }, { id: 'f', name: 'F', type: 'formula', readOnly: true, settings: { formula: '1+1' } }]);
    expect(v.views).toEqual([{ id: 'v', name: 'V', type: 'table', settings: { stats: { a: 'sum' } } }]);
  });
});

describe('taking a new table back', () => {
  const SMALL = { name: 'New', columns: [{ name: 'A', type: 'text' }, { name: 'S', type: 'select', options: ['x'] }] };
  it('moves it to the trash when nobody touched it, also after an app saved it unchanged', async () => {
    await create(SMALL);
    const db = get('New.db');
    writeFileSync(file('New.db'), JSON.stringify(Object.fromEntries(Object.entries(db).reverse())));
    expect(await undoChanges('s1', [madeId()])).toEqual({ ok: true, result: { restored: 0, removed: 0, reinserted: 0, kept: 0, table: 'removed' } });
    expect(readdirSync(vault)).toEqual([]);
    expect((await listTrash()).map((t) => t.name)).toEqual(['New.db']);
    expect(await changesStatus('s1', [madeId()])).toMatchObject({ known: true, undone: { table: 'removed' } });
  });
  it.each<[string, (db: DbFile) => void]>([
    ['a row was filled in', (db) => { db.rows.push({ id: 'u', cells: {} }); }],
    ['a view was renamed', (db) => { db.views![0]!.name = 'Mine'; }],
    ['a key this version does not know was added', (db) => { (db as any).later = 1; }],
  ])('leaves it when %s', async (_what, change) => {
    await create(SMALL);
    const db = get('New.db'); change(db); put('New.db', db);
    expect(await undoChanges('s1', [madeId()])).toEqual({ ok: false, reason: 'table_changed' });
    expect(get('New.db')).toEqual(db); expect(await listTrash()).toEqual([]);
    expect(await changesStatus('s1', [madeId()])).toEqual({ known: true });
  });
  it('with rows added in the same reply: rows first, then the table', async () => {
    await create(SMALL);
    await run('amadeus_add_rows', { table: 'New.db', rows: [{ A: 'one', S: 'fresh' }], allow_new_options: true });
    await run('amadeus_add_rows', { table: 'New.db', rows: [{ A: 'two' }] });
    expect(await undoChanges('s1', [madeId()])).toEqual({ ok: false, reason: 'later_changes' });
    expect(get('New.db').rows).toHaveLength(2);
    expect(await undoChanges('s1', [madeId(), ...rowIds()])).toMatchObject({ ok: true, result: { removed: 2, table: 'removed' } });
    expect(readdirSync(vault)).toEqual([]);
  });
  it('keeps the table when a row of it was edited since, and says so', async () => {
    await create(SMALL);
    await run('amadeus_add_rows', { table: 'New.db', rows: [{ A: 'one' }, { A: 'two' }] });
    const db = get('New.db'); db.rows[0]!.cells[db.columns[0]!.id] = 'mine'; put('New.db', db);
    expect(await undoChanges('s1', [madeId(), ...rowIds()])).toMatchObject({ ok: true, result: { removed: 1, kept: 1, table: 'kept' } });
    expect(get('New.db').rows).toHaveLength(1);
  });
  it('leaves a file that another program put there after the comparison', async () => {
    await create(SMALL);
    swap.before = () => writeFileSync(file('New.db'), '{"mine":true}');
    try { expect(await undoChanges('s1', [madeId()])).toEqual({ ok: false, reason: 'table_changed' }); } finally { swap.before = undefined; }
    expect(readFileSync(file('New.db'), 'utf8')).toBe('{"mine":true}'); expect(await listTrash()).toEqual([]);
  });
  it('keeps a row that got a field this version does not know', async () => {
    await create(SMALL);
    await run('amadeus_add_rows', { table: 'New.db', rows: [{ A: 'one' }] });
    const db = get('New.db'); (db.rows[0] as any).comments = ['hi']; put('New.db', db);
    expect(await undoChanges('s1', [madeId(), ...rowIds()])).toMatchObject({ ok: true, result: { removed: 0, kept: 1, table: 'kept' } });
    expect(get('New.db')).toEqual(db);
  });
  it('keeps the table while an undo record of the conversation cannot be read', async () => {
    await create(SMALL);
    const one = journals()[0]!, dir = path.dirname(path.join(tmp, 'home', one));
    writeFileSync(path.join(dir, 'tc_broken.json'), '{');
    await expect(undoChanges('s1', [madeId()])).rejects.toThrow(/cannot be read/);
    expect(existsSync(file('New.db'))).toBe(true);
  });
  it('does not touch another table at the same place, or one that is gone', async () => {
    await create(SMALL);
    const other = { ...get('New.db'), tableId: 'another' }; put('New.db', other);
    expect(await undoChanges('s1', [madeId()])).toEqual({ ok: false, reason: 'table_replaced' });
    rmSync(file('New.db'));
    expect(await undoChanges('s1', [madeId()])).toEqual({ ok: false, reason: 'table_gone' });
    put('real.db', other); symlinkSync(file('real.db'), file('New.db'));
    expect(await undoChanges('s1', [madeId()])).toMatchObject({ ok: false });
    expect(existsSync(file('real.db'))).toBe(true);
  });
});

describe('the online library', () => {
  const online = (removable = true) => {
    const files = new Map<string, { content: string; seq: number; fileId: string }>();
    const scope = { vaultId: 'v1', libraryId: 'lib', prefix: 'Amadeus/x/' };
    const notes = {
      list: async () => [...files].map(([p]) => ({ path: p, size: 1 })),
      read: async (p: string) => { const f = files.get(p); if (!f) throw new AmadeusNotFoundError(p); return { ...f }; },
      write: async (p: string, content: string, o?: { baseSeq?: number }) => {
        const f = files.get(p); if ((f?.seq ?? 0) !== o?.baseSeq) throw new AmadeusConflictError(f?.seq ?? 0, f?.content ?? '');
        files.set(p, { content, seq: (f?.seq ?? 0) + 1, fileId: f?.fileId ?? `f${files.size}` }); return { seq: files.get(p)!.seq };
      },
      work: {
        removable: () => removable,
        read: async (p: string) => { const f = files.get(p); return f ? { seq: f.seq, fileId: f.fileId, bytes: Buffer.from(f.content), hash: 'h', size: 1, kind: 'db', scope } : null; },
        tree: async () => ({ cursor: 1, files: new Map([...files].map(([p, f]) => [p, { seq: f.seq, hash: createHash('sha256').update(f.content).digest('hex'), size: 1, kind: 'db' }])) }),
        remove: async (p: string, base: { seq: number; fileId: string }) => { const f = files.get(p); if (!f || f.seq !== base.seq || f.fileId !== base.fileId) throw new Error('409'); files.delete(p); },
      },
    } as unknown as AmadeusNotes;
    const ref = { kind: 'online' as const, account: 'a'.repeat(64), libraryId: 'lib', vaultId: 'v1', prefix: 'Amadeus/x/', name: 'Online' };
    return { files, notes, over: { amadeusVault: { kind: 'online', ref, notes, protectedRoots: [], managed: true, generation: 'g' } } };
  };
  const SMALL = { name: 'New', columns: [{ name: 'A', type: 'text' }] };
  it('makes a table and takes it back, unless it changed', async () => {
    const o = online();
    await create(SMALL, o.over);
    expect(results.at(-1)).toMatchObject({ tableDesign: { vault: 'v1' }, dbCard: { vault: 'v1' } });
    expect(await create(SMALL, o.over)).toMatch(/already a table/);
    const f = o.files.get('New.db')!; const was = f.content;
    f.content = was.replace('"rows": []', '"rows": [{"id":"u","cells":{}}]'); f.seq++;
    expect(await undoChanges('s1', [madeId()], async () => o.notes)).toEqual({ ok: false, reason: 'table_changed' });
    f.content = was; f.seq++;
    expect(await undoChanges('s1', [madeId()], async () => o.notes)).toMatchObject({ ok: true, result: { table: 'removed' } });
    expect(o.files.size).toBe(0);
  });
  it('a table renamed on another device in between is not reported as removed', async () => {
    const o = online();
    await create(SMALL, o.over);
    // The server answers yes for a path with nothing at it.
    o.notes.work!.remove = async (p) => { o.files.set('Renamed.db', o.files.get(p)!); o.files.delete(p); };
    expect(await undoChanges('s1', [madeId()], async () => o.notes)).toEqual({ ok: false, reason: 'table_changed' });
    expect([...o.files.keys()]).toEqual(['Renamed.db']);
    expect(await changesStatus('s1', [madeId()])).toEqual({ known: true });
  });
  it('rows undone but the table not removed: the table can be undone again', async () => {
    const o = online();
    await create(SMALL, o.over);
    await run('amadeus_add_rows', { table: 'New.db', rows: [{ A: 'one' }] }, o.over);
    const { remove } = o.notes.work!, ids = [madeId(), ...rowIds()];
    o.notes.work!.remove = async () => { throw new Error('offline'); };
    expect(await undoChanges('s1', ids, async () => o.notes)).toMatchObject({ ok: true, result: { removed: 1, table: 'failed' } });
    expect(await changesStatus('s1', ids)).toEqual({ known: true });
    o.notes.work!.remove = remove;
    expect(await undoChanges('s1', ids, async () => o.notes)).toMatchObject({ ok: true, result: { table: 'removed' } });
    expect(o.files.size).toBe(0);
  });
  it('a save whose answer was lost and that reads back as something else keeps the undo record', async () => {
    const o = online(), { read } = o.notes;
    o.notes.write = async () => { o.notes.read = async (p) => ({ ...(await read(p).catch(() => ({ seq: 1, fileId: 'f' }))), content: '<html>' }) as any; throw new Error('socket hang up'); };
    await expect(create(SMALL, o.over)).rejects.toThrow(/may or may not/);
    expect(journals()).toHaveLength(1);
  });
  it('offers no undo where a single file cannot be removed', async () => {
    const o = online(false);
    await create(SMALL, o.over);
    expect(results.at(-1)!.tableDesign!.changeId).toBeUndefined(); expect(journals()).toEqual([]);
  });
  it('a save whose answer was lost: reads back, and says so only when it cannot tell', async () => {
    const o = online(), { write, read } = o.notes;
    o.notes.write = async (...a) => { await write(...a); throw new Error('socket hang up'); };
    expect(await create(SMALL, o.over)).toMatch(/^Created/);
    o.notes.write = async () => { throw new Error('socket hang up'); };
    await expect(create({ ...SMALL, name: 'B' }, o.over)).rejects.toThrow('socket hang up');
    o.notes.write = async () => { o.notes.read = async () => { throw new Error('offline'); }; throw new Error('socket hang up'); };
    await expect(create({ ...SMALL, name: 'C' }, o.over)).rejects.toThrow(/may or may not/);
    o.notes.read = read;
  });
});

describe('when to ask', () => {
  const gate = (args: object, over: object = {}) => gateToolCall('run1', { id: 'c', type: 'function', function: { name: 'amadeus_create_table', arguments: JSON.stringify(args) } } as any,
    { sessionId: 's1', execMode: 'host', cwd: tmp, profile, disableHooks: true, ...over } as any);
  it('follows the approval mode, like a new note', async () => {
    expect((await gate(FORM, { approvalMode: 'full-auto' })).action).toBe('approve');
    expect((await gate(FORM, { approvalMode: 'auto-edit' })).action).toBe('approve');
    const asked = gate(FORM, { approvalMode: 'readonly' });
    await vi.waitFor(() => expect(published.some((e) => e.type === 'approval_request')).toBe(true));
    const { payload } = published.find((e) => e.type === 'approval_request')!;
    expect(payload.preview).toContain('create table 活动报名问卷.db'); expect(payload.preview).toContain('想参加哪场 · select: 读书会, 放映, 其他'); expect(payload.preview).toContain('2. 你想参加哪一场？ → 想参加哪场 (required) (其他: fill in 其他活动)\n  3. 带几个人 (only if 想参加哪场: 读书会)');
    resolveApproval(payload.approvalId, { action: 'approve' });
    expect((await asked).action).toBe('approve');
  });
  it('does not ask about a table that cannot be made', async () => {
    expect(await gate({ name: 'x', columns: [] }, { approvalMode: 'readonly' })).toMatchObject({ action: 'reject', invalidArgs: true });
    expect(published).toEqual([]);
  });
});

describe('file tools do not make tables', () => {
  const TABLE = JSON.stringify({ version: 2, name: 'x', columns: [{ id: 'a', name: 'A', type: 'text' }], rows: [], views: [] });
  const write = (p: string, content: string, over: object = {}) => hostExecProvider.tools().find((t) => t.name === 'write_file')!.execute({ path: p, content }, ctx({ cwd: tmp, approvalMode: 'full-auto', unlockTools: () => {}, ...over })) as Promise<string>;
  const patch = (text: string) => applyPatchProvider.tools()[0]!.execute({ patch: text }, ctx({ cwd: vault, approvalMode: 'full-auto', unlockTools: () => {} })) as Promise<string>;
  const REFUSED = /^Error: File tools do not make tables.*amadeus_create_table/;
  it('in the library, also half right, over another kind of file, and as the new name in a patch', async () => {
    expect(await write(file('new.db'), TABLE)).toMatch(REFUSED);
    expect(await write(file('new.db'), '{"columns":[{"name":"A"}],"rows":[{"A":1}]}')).toMatch(REFUSED);
    writeFileSync(file('empty.db'), ''); expect(await write(file('empty.db'), TABLE)).toMatch(REFUSED);
    expect(await patch(`*** Begin Patch\n*** Add File: new.db\n+${TABLE}\n*** End Patch`)).toMatch(REFUSED);
    writeFileSync(file('draft.json'), `${TABLE}\nx\n`);
    expect(await patch('*** Begin Patch\n*** Update File: draft.json\n*** Move to: new.db\n@@\n-x\n*** End Patch')).toMatch(REFUSED);
    expect(existsSync(file('new.db'))).toBe(false); expect(existsSync(file('draft.json'))).toBe(true);
  });
  it('also through a link whose name is no .db', async () => {
    put('real.db', JSON.parse(TABLE)); symlinkSync(file('real.db'), file('notes.txt'));
    expect(await write(file('notes.txt'), 'x')).toMatch(/^Error: This file is one of the user's tables/);
    expect(get('real.db').name).toBe('x');
  });
  it('but other .db files, other folders, widget data and runs without the tool are left alone', async () => {
    expect(await write(file('app.db'), 'SQLite')).not.toMatch(/^Error/);
    expect(await write(file('conf.db'), '{"port":1}')).not.toMatch(/^Error/);
    mkdirSync(path.join(tmp, 'project')); expect(await write(path.join(tmp, 'project', 'x.db'), TABLE)).not.toMatch(/^Error/);
    mkdirSync(file('WidgetData/w1'), { recursive: true }); expect(await write(file('WidgetData/w1/data.db'), TABLE)).not.toMatch(/^Error/);
    expect(await write(file('locked.db'), TABLE, { unlockTools: undefined })).not.toMatch(/^Error/);
    const other = path.join(tmp, 'second'); mkdirSync(other);
    expect(await write(path.join(other, 'x.db'), TABLE, { amadeusVault: { kind: 'local', root: vault, protectedRoots: [vault], registeredRoots: [vault, other], managed: false, generation: 'g' } })).not.toMatch(/^Error/);
    expect(await write(file('strict.db'), TABLE, { toolsStrict: true, toolsList: ['write_file'], toolsMode: 'allow' })).not.toMatch(/^Error/);
  });
});
