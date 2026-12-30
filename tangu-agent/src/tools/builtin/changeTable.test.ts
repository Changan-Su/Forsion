import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DbFile } from '../../contracts/db/types.js';
import { formFields, publicForm } from '../../contracts/db/formView.js';
import { tableResultMeta, type TableSetupChange } from '../../contracts/tableChange.js';
import { configureTangu } from '../../seams/runtime.js';
import { AmadeusConflictError, AmadeusNotFoundError, type AmadeusNotes } from '../../seams/cloudBrain.js';
import { gateToolCall, resolveApproval } from '../../services/approvals.js';
import { undoChanges } from '../../services/tableStore.js';
import { createTanguProfile } from '../../profiles/index.js';
import '../registry.js';
import type { ToolContext } from '../toolTypes.js';
import { tablesProvider } from './tables.js';

const published = vi.hoisted(() => [] as Array<{ type: string; payload: any }>);
vi.mock('../../services/eventBus.js', async (orig) => ({ ...(await orig<object>()), publish: async (_run: string, type: string, payload: any) => { published.push({ type, payload }); } }));
const rules = vi.hoisted(() => ({ list: [] as any[], fail: false }));
vi.mock('../../services/museTriggers.js', async (orig) => ({ ...(await orig<object>()), loadTriggersStrict: async () => { if (rules.fail) throw new Error('x'); return rules.list; } }));

let tmp: string, vault: string, env: Record<string, string | undefined>, results: TableSetupChange[];
/** What the server says about published views; an Error = it cannot be reached. */
let links: any[] | null | Error, asked: string[];
const ENV = ['TANGU_HOME', 'FORSION_AMADEUS_VAULT', 'FORSION_AMADEUS_CONFIG'];
const profile = createTanguProfile({ sandboxMode: 'none' });
const T = 'Signup.db';
const file = (rel: string): string => path.join(vault, rel);
const get = (rel = T): any => JSON.parse(readFileSync(file(rel), 'utf8'));
const put = (db: unknown, rel = T): void => { mkdirSync(path.dirname(file(rel)), { recursive: true }); writeFileSync(file(rel), JSON.stringify(db)); };
const ctx = (over: object = {}): ToolContext => ({
  sessionId: 's1', runId: 'run1', userId: 'u', appId: 'a', execMode: 'host', profile, uiLocale: 'en',
  amadeusVault: { kind: 'local', root: vault, protectedRoots: [vault], managed: false, generation: 'g' },
  noteTableResult: (d: any) => { if (d.tableDesign) results.push(d.tableDesign); }, ...over,
} as unknown as ToolContext);
const run = (name: string, args: object, over: object = {}): Promise<string> => Promise.resolve(tablesProvider.tools().find((t) => t.name === name)!.execute(args as any, ctx(over))) as Promise<string>;
const change = (changes: unknown, over: object = {}): Promise<string> => run('amadeus_change_table', { table: T, changes }, over);
/** Write as if the user had said yes to exactly this. */
const yes = async (changes: unknown, over: object = {}): Promise<string> => { const d = await decide(changes, 'approve', { approvalMode: 'readonly' }); return change(changes, { userConfirmedCall: true, approvedChange: d.decision.approvedChange, ...over }); };
const undo = (...ids: string[]) => undoChanges('s1', ids.length ? ids : [results.at(-1)!.changeId!]);
const agree = (confirm: string) => undoChanges('s1', [results.at(-1)!.changeId!], undefined, { confirm });
const id = (name: string, db = get()): string => db.columns.find((c: any) => c.name === name)!.id;
const names = (db = get()): string[] => db.columns.map((c: any) => c.name);
const form = (db = get()): any => db.views.find((v: any) => v.type === 'form');
const questions = (db: DbFile = get()): string[] => formFields(db.columns, form(db)).map((c) => c.name);
const journals = (): any[] => { const d = path.join(tmp, 'home'); return existsSync(d) ? (readdirSync(d, { recursive: true }) as string[]).filter((f) => /tc_\w+\.json$/.test(String(f))).map((f) => JSON.parse(readFileSync(path.join(d, f), 'utf8'))) : []; };
const allowed = (over: object = {}) => ({ sessionId: 's1', execMode: 'host', approvalMode: 'full-auto', cwd: tmp, profile, disableHooks: true, ...over });
const gate = (changes: unknown, over: object = {}) => gateToolCall('run1', { id: 'c', type: 'function', function: { name: 'amadeus_change_table', arguments: JSON.stringify({ table: T, changes }) } } as any, allowed(over) as any);
const card = async (): Promise<any> => { await vi.waitFor(() => expect(published.some((e) => e.type === 'approval_request')).toBe(true)); const { payload } = published.find((e) => e.type === 'approval_request')!; published.length = 0; return payload; };
async function decide(changes: unknown, action: 'approve' | 'reject' = 'approve', over: object = {}): Promise<{ request: any; decision: any }> {
  const p = gate(changes, over), request = await card();
  resolveApproval(request.approvalId, { action });
  return { request, decision: await p };
}

/** With keys no version knows, everywhere. */
const signup = (): any => ({
  version: 2, name: 'Signup', tableId: '11111111-1111-4111-8111-111111111111', intake: { 'v-f': 3 }, future: { a: 1 },
  columns: [
    { id: 'n', name: 'Name', type: 'text', later: 'x' },
    { id: 'e', name: 'Event', type: 'select', options: ['Reading', 'Film', 'Other'], optionColors: { Film: 'red' } },
    { id: 'g', name: 'Guests', type: 'text' },
    { id: 'r', name: 'Remark', type: 'text', width: 200 },
    { id: 'x', name: 'Extra', type: 'text' },
  ],
  rows: [
    { id: 'r1', cells: { n: 'Ann', e: 'Reading', g: '2', r: 'late' }, note: 'keep' },
    { id: 'r2', cells: { n: 'Bo', e: 'Film', g: 'two', r: 'vegetarian' }, body: 'page' },
    { id: 'r3', cells: { n: 'Cy', e: 'Reading', g: '4' } },
  ],
  views: [
    { id: 'v-t', name: 'Answers', type: 'table', odd: [1], filters: [{ colId: 'e', op: 'eq', value: 'Reading' }] },
    { id: 'v-f', name: 'Form', type: 'form', form: { title: 'Join', fields: ['n', 'e', 'g'], required: ['n'], labels: { e: 'Which one?' }, when: { g: { col: 'e', in: ['Reading'] } }, fills: {}, other: true } },
  ],
});

beforeEach(() => {
  env = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  tmp = mkdtempSync(path.join(os.tmpdir(), 'change-table-'));
  vault = path.join(tmp, 'vault'); mkdirSync(vault);
  process.env.TANGU_HOME = path.join(tmp, 'home'); process.env.FORSION_AMADEUS_VAULT = vault; delete process.env.FORSION_AMADEUS_CONFIG;
  results = []; published.length = 0; links = null; asked = []; rules.list = []; rules.fail = false;
  configureTangu({ profile, brain: { amadeus: { viewPublishes: async (v: string) => { asked.push(v); if (links instanceof Error) throw links; return links; } } } } as any);
  put(signup());
});
afterEach(() => {
  for (const k of ENV) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
  rmSync(tmp, { recursive: true, force: true });
});

describe('undo of a change of the setup', () => {
  it('1. an old table without views: the first added view goes again, and the default one is still there', async () => {
    const { views: _v, ...old } = signup(); put(old);
    await change([{ op: 'add_view', type: 'board', name: 'By event', group_by: 'Event' }]);
    expect(get().views.map((v: any) => v.name)).toHaveLength(2);
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 1, kept: 0 } });
    expect(get().views ?? []).not.toContainEqual(expect.objectContaining({ name: 'By event' }));
    expect(get()).toMatchObject(old);
  });
  it.each([['rows', (d: any) => d.rows.push({ ...d.rows[0] })], ['columns', (d: any) => d.columns.push({ ...d.columns[3], name: 'Twin' })], ['views', (d: any) => d.views.push({ ...d.views[0], name: 'Twin' })]])('2. %s that share an id: refused, because it could not be taken back', async (_n, spoil) => {
    const db = signup(); spoil(db); put(db);
    const before = readFileSync(file(T), 'utf8');
    expect(await change([{ op: 'add_column', name: 'New', type: 'text' }])).toMatch(/^Error: .*share an id/);
    expect(readFileSync(file(T), 'utf8')).toBe(before); expect(journals()).toEqual([]);
  });
  it('3. an added option that a row uses by now stays; an unused one goes, and one the user added stays', async () => {
    await change([{ op: 'edit_options', column: 'Event', add: ['Walk', 'Dinner'] }]);
    const db = get(); db.rows[2].cells.e = 'Walk'; db.columns[1].options.push('Mine'); put(db);
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 1, kept: 1 } });
    expect(get().columns[1].options).toEqual(['Reading', 'Film', 'Other', 'Walk', 'Mine']);
  });
  it('4. setup first, then rows, in one reply: both go, newest first', async () => {
    const before = get();
    await change([{ op: 'add_column', name: 'Phone', type: 'text' }, { op: 'edit_options', column: 'Event', add: ['Walk'] }]);
    const rowIds: string[] = [];
    await run('amadeus_add_rows', { table: T, rows: [{ Name: 'Di', Phone: '1', Event: 'Walk' }] }, { noteTableResult: (d: any) => rowIds.push(d.tableChange.changeId) });
    expect(get().rows).toHaveLength(4);
    expect(await undo(results[0]!.changeId!, rowIds[0]!)).toMatchObject({ ok: true, result: { removed: 1, kept: 0 } });
    expect(get()).toEqual(before);
  });
  it('5. only the older change taken back, then the newer one: nothing of either is left', async () => {
    const before = get();
    await change([{ op: 'edit_options', column: 'Event', rename: { Reading: 'Book club' } }]);
    const first = results[0]!.changeId!, later: string[] = [];
    await run('amadeus_edit_rows', { table: T, edits: [{ ids: ['r1'], set: { Event: 'Film' } }] }, { noteTableResult: (d: any) => later.push(d.tableChange.changeId) });
    await undo(first);
    expect(get().rows[0].cells.e).toBe('Film');
    await undo(later[0]!);
    expect(get()).toEqual(before);
  });
  it('5b. a column added, rows written into it later, taken back in the old order', async () => {
    const before = get(), later: string[] = [];
    await change([{ op: 'add_column', name: 'Phone', type: 'text' }]);
    await run('amadeus_edit_rows', { table: T, edits: [{ ids: ['r1'], set: { Phone: '1' } }] }, { noteTableResult: (d: any) => later.push(d.tableChange.changeId) });
    await undo(results[0]!.changeId!);
    await undo(later[0]!);
    expect(get()).toEqual(before);
  });
  it('6. the record has a number older engines do not know, and holds the lines', async () => {
    await change([{ op: 'add_column', name: 'Phone', type: 'text' }]);
    expect(journals()).toMatchObject([{ v: 3, setup: [{ line: 0 }], ops: { added: [], cells: [] } }]);
  });
  it('a column the user changed since keeps that, the rest goes back', async () => {
    await change([{ op: 'edit_column', column: 'Remark', name: 'Notes' }, { op: 'edit_column', column: 'Extra', name: 'More' }]);
    const db = get(); db.columns[3].name = 'My own name'; put(db);
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 1, kept: 1 } });
    expect(names()).toEqual(['Name', 'Event', 'Guests', 'My own name', 'Extra']);
  });
  it('a deleted column comes back in its place with everything in it, next to rows added since', async () => {
    const before = get();
    await yes([{ op: 'delete_column', column: 'Remark' }]);
    expect(names()).toEqual(['Name', 'Event', 'Guests', 'Extra']); expect(JSON.stringify(get())).not.toContain('vegetarian');
    const db = get(); db.rows.push({ id: 'r4', cells: { n: 'Di' } }); put(db);
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 1, kept: 0 } });
    expect(get()).toEqual({ ...before, rows: [...before.rows, { id: 'r4', cells: { n: 'Di' } }] });
  });
  it('an older change of the same setting waits for the newer one, so nothing original goes missing', async () => {
    const before = get();
    await change([{ op: 'remove_question', column: 'Guests' }]); await change([{ op: 'set_question', column: 'Guests' }]);
    const [a, b] = results.map((r) => r.changeId!);
    expect(await undo(a!)).toEqual({ ok: false, reason: 'later_changes' });
    await undo(b!); await undo(a!);
    expect(get()).toEqual(before);
    await change([{ op: 'move_column', column: 'Extra', after: 'Name' }]); await change([{ op: 'move_column', column: 'Remark', after: 'Name' }]);
    expect(await undo(results.at(-2)!.changeId!)).toEqual({ ok: false, reason: 'later_changes' });
  });
  it('changes of different places do not wait for each other', async () => {
    const before = get();
    await change([{ op: 'edit_column', column: 'Extra', name: 'More' }]); await change([{ op: 'edit_form', title: 'Hi' }]);
    expect(await undo(results[0]!.changeId!)).toMatchObject({ ok: true }); expect(form().form.title).toBe('Hi');
    await undo(results[1]!.changeId!); expect(get()).toEqual(before);
  });
  it('an added column stays when a filter of the user needs it by now', async () => {
    await change([{ op: 'add_column', name: 'Private', type: 'text' }]);
    const db = get(); db.views[0].filters.push({ colId: id('Private'), op: 'notEmpty' }); put(db);
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 0, kept: 1 } }); expect(names()).toContain('Private');
  });
  it('an added option: used as a number or given a colour it stays, and a word that happens to be in a view does not keep it', async () => {
    await change([{ op: 'edit_options', column: 'Event', add: ['2', 'Pink', 'table'] }]);
    const db = get(); db.rows[0].cells.e = 2; db.columns[1].optionColors.Pink = 'magenta'; put(db);
    await undo(); expect(get().columns[1].options).toEqual(['Reading', 'Film', 'Other', '2', 'Pink']);
  });
  it('does nothing in a table that names two rows alike by now', async () => {
    await change([{ op: 'edit_options', column: 'Event', rename: { Film: 'Movie' } }]);
    const db = get(); db.rows.push({ ...db.rows[0] }); put(db); const was = readFileSync(file(T), 'utf8');
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 0, kept: 1 } }); expect(readFileSync(file(T), 'utf8')).toBe(was);
  });
  it('every kind of change goes back to exactly what was there', async () => {
    const all: unknown[][] = [
      [{ op: 'edit_column', column: 'Event', name: 'Activity' }, { op: 'move_column', column: 'Extra', after: 'Name' }],
      [{ op: 'edit_column', column: 'Guests', type: 'number' }, { op: 'edit_column', column: 'Guests', precision: 1, unit_suffix: ' p' }],
      [{ op: 'edit_options', column: 'Event', merge: { Film: 'Reading' }, remove: ['Other'], add: ['Walk'], order: ['Walk', 'Reading'] }],
      [{ op: 'add_view', type: 'board', name: 'Board', group_by: 'Event' }, { op: 'edit_view', view: 'Answers', name: 'All', filters: null, sort: [{ column: 'Name', dir: 'desc' }], hidden: ['Extra'] }],
      [{ op: 'delete_view', view: 'Form' }],
      [{ op: 'edit_form', title: 'Hello', submit_text: 'Go' }, { op: 'set_question', column: 'Event', label: 'Pick', ask_more: [{ option: 'Other', column: 'Which other' }] }, { op: 'set_question', column: 'Guests', show_if: null, required: true }],
      [{ op: 'remove_question', column: 'Event' }, { op: 'set_question', column: 'Remark', after: null }],
    ];
    for (const changes of all) {
      put(signup());
      expect(await yes(changes), JSON.stringify(changes)).toMatch(/^Table change/);
      expect(get()).not.toEqual(signup());
      expect(await undo(), JSON.stringify(changes)).toMatchObject({ ok: true, result: { kept: 0 } });
      expect(get(), JSON.stringify(changes)).toEqual(signup());
    }
  }, 30_000);
});

describe('what must not break', () => {
  it('leaves everything it was not told to change as it was, also what this version does not know', async () => {
    await change([{ op: 'edit_column', column: 'Remark', name: 'Notes' }]);
    const want = signup(); want.columns[3].name = 'Notes';
    expect(get()).toEqual(want);
  });
  it('writes all of a call or nothing', async () => {
    const before = readFileSync(file(T), 'utf8');
    expect(await change([{ op: 'add_column', name: 'Phone', type: 'text' }, { op: 'edit_column', column: 'Nope', name: 'x' }])).toMatch(/^Error/);
    expect(await change([{ op: 'add_column', name: 'Phone', type: 'text' }, { op: 'fly' }])).toMatch(/^Error: .*op is one of/);
    expect(readFileSync(file(T), 'utf8')).toBe(before); expect(journals()).toEqual([]); expect(results).toEqual([]);
  });
  it('writes nothing when the undo record cannot be saved', async () => {
    const before = readFileSync(file(T), 'utf8');
    mkdirSync(path.join(tmp, 'home')); writeFileSync(path.join(tmp, 'home', 'checkpoints'), 'in the way');
    await expect(change([{ op: 'add_column', name: 'Phone', type: 'text' }])).rejects.toThrow();
    expect(readFileSync(file(T), 'utf8')).toBe(before);
  });
  it('an added column is not a question by itself, also in a form that lost its list', async () => {
    await change([{ op: 'add_column', name: 'Phone', type: 'text' }]);
    expect(questions()).toEqual(['Name', 'Event', 'Guests']);
    const db = signup(); delete db.views[1].form.fields; put(db);
    const was = questions();
    await yes([{ op: 'add_column', name: 'Phone', type: 'text' }]);
    expect(questions()).toEqual(was);
  });
  it('clearing conditions and follow-ups leaves {} behind, not nothing', async () => {
    await change([{ op: 'set_question', column: 'Event', ask_more: [{ option: 'Other', column: 'Which other' }] }]);
    expect(names()).toContain('Which other');
    await change([{ op: 'set_question', column: 'Guests', show_if: null }, { op: 'set_question', column: 'Event', ask_more: [] }]);
    expect(form().form).toMatchObject({ when: {}, fills: {} });
    expect(names()).toContain('Which other'); // its answers stay in the table
  });
  it('leaves intake, tableId, the version and the name column alone, and that column is never a question', async () => {
    const db = signup(); db.columns.push({ id: 'who', name: 'Who', type: 'text' }); db.views[1].form.submitterCol = 'who'; put(db);
    expect(await change([{ op: 'set_question', column: 'Who' }])).toMatch(/^Error: .*name of the person/);
    await change([{ op: 'edit_form', title: 'Hi' }]);
    expect(get()).toMatchObject({ version: 2, intake: { 'v-f': 3 }, tableId: signup().tableId }); expect(form().form.submitterCol).toBe('who');
  });
  it('a new name equals neither the name nor the id of another column', async () => {
    for (const name of ['event', 'E', 'g']) {
      expect(await change([{ op: 'add_column', name, type: 'text' }])).toMatch(/^Error: .*already a column/);
      expect(await change([{ op: 'edit_column', column: 'Extra', name }])).toMatch(/^Error: .*already a column/);
    }
  });
  it('the first column is neither deleted nor moved nor converted, and nothing goes in front of it', async () => {
    expect(await change([{ op: 'delete_column', column: 'Name' }])).toMatch(/^Error: .*first column/);
    expect(await change([{ op: 'move_column', column: 'Name', after: 'Event' }])).toMatch(/^Error: .*first column/);
    expect(await change([{ op: 'edit_column', column: 'Name', type: 'number' }])).toMatch(/^Error: .*first column/);
  });
  it('taking a question out keeps the column and its answers, and says which question is always asked now', async () => {
    const out = await change([{ op: 'remove_question', column: 'Event' }]);
    expect(questions()).toEqual(['Name', 'Guests']); expect(get().columns).toEqual(signup().columns); expect(get().rows).toEqual(signup().rows);
    expect(out).toContain('stays in the table'); expect(form().form.when).toEqual({});
    expect(results[0]!.lines).toEqual([{ k: 'q-', name: 'Which one?', form: 'Form', n: 3, open: ['Guests'] }]);
  });
  it('renaming a column keeps the wording of its question', async () => {
    await change([{ op: 'edit_column', column: 'Guests', name: 'How many' }]);
    expect(publicForm(get(), form()).questions.map((q) => q.label)).toEqual(['Name', 'Which one?', 'Guests']);
  });
  it('renaming an option takes rows, filters and conditions along, and the rows count', async () => {
    await change([{ op: 'edit_options', column: 'Event', rename: { reading: 'Book club' } }]);
    const db = get();
    expect(db.rows.map((r: any) => r.cells.e)).toEqual(['Book club', 'Film', 'Book club']);
    expect(db.views[0].filters[0].value).toBe('Book club'); expect(form().form.when.g.in).toEqual(['Book club']);
    expect(journals()[0].rows).toBe(2);
  });
  it('a column that is added and asked in one call is one line', async () => {
    const out = await change([{ op: 'add_column', name: 'Diet', type: 'select', options: ['None', 'Vegan'], after: 'Guests' }, { op: 'set_question', column: 'Diet', label: 'Any diet?', required: true, after: 'Name' }]);
    expect(questions()).toEqual(['Name', 'Diet', 'Event', 'Guests']); expect(names()[3]).toBe('Diet');
    expect(results[0]).toMatchObject({ v: 1, action: 'change', db: T, form: 'Form', lines: [{ k: 'q+', name: 'Any diet?', n: 2, what: ['required'] }] });
    expect(tableResultMeta('amadeus_change_table', { tableDesign: results[0] } as any)).toEqual({ tableSetup: results[0] });
    expect(out).toContain('undo button'); expect(out).not.toContain('Diet');
  });
  it('a call that would change nothing is an error, not a card', async () => {
    expect(await change([{ op: 'edit_column', column: 'Extra', name: 'Extra' }])).toMatch(/^Error: .*would change nothing/);
  });
});

describe('when to ask', () => {
  const free: Array<[string, unknown[]]> = [
    ['add a column, an option, a view', [{ op: 'add_column', name: 'P', type: 'text' }, { op: 'edit_options', column: 'Event', add: ['Walk'] }, { op: 'add_view', type: 'table', name: 'V' }]],
    ['rename a column', [{ op: 'edit_column', column: 'Extra', name: 'More' }]],
    ['rename an option', [{ op: 'edit_options', column: 'Event', rename: { Film: 'Movie' } }]],
    ['take a question out', [{ op: 'remove_question', column: 'Guests' }]],
    ['remove an option nobody uses', [{ op: 'edit_options', column: 'Event', remove: ['Other'] }]],
    ['delete a column that is empty and unused', [{ op: 'delete_column', column: 'Extra' }]],
    ['convert when every cell carries over', [{ op: 'edit_column', column: 'Remark', type: 'select' }]],
  ];
  it.each(free)('%s: follows the mode', async (_n, changes) => {
    expect(await gate(changes)).toMatchObject({ action: 'approve' }); expect(published).toEqual([]);
    const { request } = await decide(changes, 'reject', { approvalMode: 'readonly' });
    expect(request.table.action).toBe('design'); expect(request.localOnly).toBeUndefined();
  });
  const always: Array<[string, unknown[]]> = [
    ['delete a column with content', [{ op: 'delete_column', column: 'Remark' }]],
    ['convert when a cell does not carry over', [{ op: 'edit_column', column: 'Guests', type: 'number' }]],
    ['remove an option in use', [{ op: 'edit_options', column: 'Event', remove: ['Film'] }]],
    ['merge options', [{ op: 'edit_options', column: 'Event', merge: { Film: 'Other' } }]],
    ['delete a view', [{ op: 'delete_view', view: 'Answers' }]],
    ['one of several', [{ op: 'add_column', name: 'P', type: 'text' }, { op: 'delete_column', column: 'Remark' }]],
  ];
  it.each(always)('%s: asks in full-auto, is refused where nobody can answer, and the tool refuses by itself', async (_n, changes) => {
    const before = readFileSync(file(T), 'utf8');
    const { request, decision } = await decide(changes, 'reject');
    expect(request).toMatchObject({ reason: { kind: 'always' }, localOnly: true }); expect(request.table.lines).toHaveLength(changes.length);
    expect(decision.action).toBe('reject');
    for (const over of [{ unattended: true }, { approvalDeferral: 'agent' }, { remote: { via: 'channel' } }]) {
      const d: any = await gate(changes, over);
      expect(d.action).toBe('reject'); expect(d.rejectReason).toMatch(/^Not run: .*Tell the user/s); expect(d.rejectReason).not.toMatch(/Remark|Guests|Film/);
    }
    expect(published.filter((e) => e.type === 'approval_request')).toEqual([]);
    expect(await change(changes)).toMatch(/^Error: Not run/);
    expect(readFileSync(file(T), 'utf8')).toBe(before);
  });
  it('the card of a deleted column shows what goes, who uses it, and the text version has it all', async () => {
    put({ version: 2, name: 'Other', columns: [{ id: 'a', name: 'A', type: 'text' }, { id: 'l', name: 'L', type: 'rowlink', refDb: T, titleCol: 'g' }], rows: [], views: [] }, 'Other.db');
    const rule = (desc: string, vaultPath: string): object => ({ desc, cond: { type: 'db_changed', event: 'cell_changed', path: T, vault: vaultPath, columnId: 'g' }, actions: [] });
    rules.list = [rule('Tell me', vault), rule('Of another library', '/elsewhere'), { desc: 'Writer', cond: { type: 'schedule' }, actions: [{ type: 'db_row_add', path: T, cells: { Guests: '1' } }] }];
    const { request } = await decide([{ op: 'delete_column', column: 'Guests' }]);
    expect(request.table.loss).toEqual([{ k: 'delete', col: 'Guests', head: 'Name', total: 3, rows: [{ title: 'Ann', before: '2' }, { title: 'Bo', before: 'two' }, { title: 'Cy', before: '4' }] }]);
    expect(request.table.uses).toEqual([{ k: 'question', name: 'Form', n: 3, col: 'Guests' }, { k: 'table', name: 'Other', col: 'Guests' }, { k: 'automation', name: 'Tell me', col: 'Guests' }, { k: 'automation', name: 'Writer', col: 'Guests' }]);
    for (const s of ['delete column "Guests"', 'Bo: two', 'used by question "Form", question 3', 'used by table "Other"', 'used by automation "Tell me"']) expect(request.preview).toContain(s);
  });
  it('says when not every place could be searched', async () => {
    rules.fail = true;
    const { request } = await decide([{ op: 'delete_column', column: 'Extra' }]);
    expect(request.table.unchecked).toBe(true); expect(request.preview).toContain('could not all be checked');
  });
  it('a yes covers only what the card showed', async () => {
    const changes = [{ op: 'delete_column', column: 'Remark' }];
    const { decision } = await decide(changes);
    const db = get(); db.rows[2].cells.r = 'new text'; put(db);
    const before = readFileSync(file(T), 'utf8');
    expect(await change(changes, { userConfirmedCall: true, approvedChange: decision.approvedChange })).toMatch(/^Error: The table changed after/);
    expect(await change([{ op: 'delete_column', column: 'Guests' }], { userConfirmedCall: true, approvedChange: decision.approvedChange })).toMatch(/^Error: The table changed after/);
    expect(readFileSync(file(T), 'utf8')).toBe(before); expect(journals()).toEqual([]);
  });
  it('a change that needed no question when the gate looked, but does now, is not written', async () => {
    const changes = [{ op: 'delete_column', column: 'Extra' }];
    expect((await gate(changes)).action).toBe('approve');
    const db = get(); db.rows[0].cells.x = 'filled'; put(db);
    expect(await change(changes)).toMatch(/^Error: Not run/); expect(names()).toContain('Extra');
  });
  it('rows that follow count towards the 20 of one reply', async () => {
    const db = signup(); db.rows = Array.from({ length: 21 }, (_, i) => ({ id: `r${i}`, cells: { n: `N${i}`, e: 'Film' } })); put(db);
    const changes = [{ op: 'edit_options', column: 'Event', rename: { Film: 'Movie' } }];
    expect((await decide(changes, 'reject')).request.localOnly).toBe(true);
    expect(await change(changes)).toMatch(/^Error: Not run: changing more than 20/);
  });
  it('a table that cannot be read is an error, not «no effect», and a wrong call shows no card', async () => {
    expect(await gate([{ op: 'delete_column', column: 'Nope' }])).toMatchObject({ action: 'reject', invalidArgs: true });
    writeFileSync(file(T), '{');
    const d: any = await gate([{ op: 'add_column', name: 'P', type: 'text' }]);
    expect(d).toMatchObject({ action: 'reject', invalidArgs: true }); expect(published).toEqual([]);
  });
  it('a card left waiting tells the model nothing from the table', async () => {
    const d: any = await gate([{ op: 'delete_column', column: 'Remark' }], { park: true });
    expect(d.preview).toBe('change the setup of a table');
    resolveApproval((await card()).approvalId, { action: 'reject' });
  });
});

describe('what else has to be asked, and what a yes is bound to', () => {
  it('an empty column that a formula names by its id, or a link of the table itself shows, is in use', async () => {
    const db = signup(); db.columns.push({ id: 'f', name: 'F', type: 'formula', formula: '{x} + 2' }, { id: 'l', name: 'L', type: 'rowlink', refDb: T, titleCol: 'x' }); put(db);
    const { request } = await decide([{ op: 'delete_column', column: 'Extra' }], 'reject');
    expect(request.table.uses).toEqual([{ k: 'formula', name: 'F', col: 'Extra' }, { k: 'lookup', name: 'L', col: 'Extra' }]);
  });
  it('an option no row uses but a form depends on asks, and says so', async () => {
    const db = signup(); db.rows = db.rows.filter((x: any) => x.cells.e !== 'Reading'); db.views[0].filters = []; put(db);
    const { request } = await decide([{ op: 'edit_options', column: 'Event', remove: ['Reading'] }], 'reject');
    expect(request.table.lines[0]).toMatchObject({ k: 'opt-', n: 0, what: ['settings'] }); expect(request.preview).toContain('lose that setting');
  });
  it('a yes does not carry over to a question that reads differently by now', async () => {
    links = [{ path: `Amadeus/x/${T}`, viewId: 'v-f' }];
    const changes = [{ op: 'set_question', column: 'Event', label: 'Pick' }], { decision } = await decide(changes);
    const db = get(); db.views[1].form.labels.e = 'Do you agree?'; put(db);
    expect(await change(changes, { userConfirmedCall: true, approvedChange: decision.approvedChange })).toMatch(/^Error: The table changed after/);
  });
  it('a yes to a call that makes a column and works on it holds when it is written', async () => {
    const changes = [{ op: 'add_column', name: 'Size', type: 'select', options: ['S', 'M'] }, { op: 'edit_options', column: 'Size', merge: { S: 'M' } }, { op: 'set_question', column: 'Size' }];
    expect(await yes(changes)).toMatch(/^Table change/);
  });
  it('says when conditions of a view are taken away', async () => {
    await change([{ op: 'edit_view', view: 'Answers', filters: null }]);
    expect(results[0]!.lines).toEqual([{ k: 'view~', name: 'Answers', what: ['no_filters'] }]);
  });
  it('splitting is for text, an option is not added twice, and a view without an order of its own is not given one', async () => {
    expect(await change([{ op: 'edit_column', column: 'Event', type: 'multiselect', split: true }])).toMatch(/^Error: .*split is for/);
    expect(await change([{ op: 'edit_options', column: 'Event', add: ['New', 'new'] }])).toMatch(/^Error: .*twice/);
    expect(await change([{ op: 'move_column', column: 'Extra', after: 'Name', view: 'Answers' }])).toMatch(/^Error: .*no column order of its own/);
  });
  it('keeps keys it does not know inside a setting it changes', async () => {
    const db = signup(); db.columns.push({ id: 'd1', name: 'From', type: 'calendarDate' }, { id: 'd2', name: 'To', type: 'calendarDate' });
    db.views.push({ id: 'v-g', name: 'Plan', type: 'gantt', gantt: { startCol: 'd1', scale: 'month', extra: 1 } }); db.views[1].form.when.g.note = 'x'; put(db);
    await change([{ op: 'edit_view', view: 'Plan', end_column: 'To' }, { op: 'set_question', column: 'Guests', show_if: { column: 'Event', any_of: ['Film'] } }]);
    expect(get().views[2].gantt).toEqual({ startCol: 'd1', endCol: 'd2', scale: 'month', extra: 1 }); expect(form().form.when.g).toEqual({ col: 'e', in: ['Film'], note: 'x' });
  });
});

describe('published views', () => {
  it('a form without its questions is looked up even when the change would look the same from here', async () => {
    const db = signup(); delete db.views[1].form.fields; db.views[1].hidden = ['r']; put(db);
    links = [{ path: `Amadeus/x/${T}`, viewId: 'v-f', keep: { fields: ['n', 'r'] } }];
    expect((await decide([{ op: 'edit_column', column: 'Remark', type: 'select' }], 'reject')).request.table.published).toMatchObject({ state: 'live', views: ['Form'] });
  });
  it('two published tables of the same name: live, and the settings of neither are taken', async () => {
    const db = signup(); delete db.views[1].form.fields; put(db);
    links = [{ path: `a/${T}`, vaultId: '1', viewId: 'v-f', keep: { fields: ['n'] } }, { path: `b/${T}`, vaultId: '2', viewId: 'v-f', keep: { fields: ['r'] } }];
    expect(await gate([{ op: 'edit_form', title: 'Hi' }])).toMatchObject({ action: 'reject', rejectReason: expect.stringContaining('missing') });
  });
  it('deleting the form that hides who filled it in is refused while a table view is published', async () => {
    const db = signup(); db.columns.push({ id: 'who', name: 'Who', type: 'text' }); db.rows[0].cells.who = 'Zed'; db.views[1].form.submitterCol = 'who'; put(db);
    links = [{ path: `a/${T}`, viewId: 'v-t' }];
    expect(await gate([{ op: 'delete_view', view: 'Form' }])).toMatchObject({ action: 'reject', rejectReason: expect.stringContaining('names of the people') });
  });
  const live = (over: object = {}) => [{ path: `Amadeus/x/${T}`, viewId: 'v-f', kind: 'form', ...over }];
  const reword = [{ op: 'set_question', column: 'Event', label: 'Pick one' }];
  it('live or not known: asks. Not published, or nobody signed in: does not', async () => {
    links = live();
    expect((await decide(reword)).request).toMatchObject({ table: { published: { state: 'live', form: true, views: ['Form'] } }, localOnly: true });
    links = new Error('offline');
    const { request } = await decide(reword);
    expect(request.table.published).toEqual({ state: 'unknown', form: true, views: ['Form'] }); expect(request.preview).toContain('could not be found out');
    for (const none of [[], null, live({ viewId: 'v-t' })]) { links = none; expect((await gate(reword)).action).toBe('approve'); }
  });
  it('a change visitors do not see asks nothing', async () => {
    links = live();
    expect((await gate([{ op: 'edit_column', column: 'Extra', name: 'More' }])).action).toBe('approve');
  });
  it('covers a table view too: a new column shows there', async () => {
    links = live({ viewId: 'v-t', kind: 'read' });
    expect((await decide([{ op: 'add_column', name: 'Phone', type: 'text' }], 'reject')).request.table.published).toEqual({ state: 'live', form: false, views: ['Answers'] });
  });
  it('a copy of the table under another name with the same view: not known, so it asks', async () => {
    links = live({ path: 'Amadeus/x/Copy.db' });
    expect((await decide(reword, 'reject')).request.table.published.state).toBe('unknown');
  });
  it('published after the user was not asked: nothing is written', async () => {
    links = [];
    expect((await gate(reword)).action).toBe('approve');
    links = live();
    expect(await change(reword)).toMatch(/^Error: Not run: changing something that is published/);
  });
  it('a form that lost its questions is repaired from the server copy, and refused when that cannot be asked', async () => {
    const db = signup(); delete db.views[1].form.fields; put(db);
    links = new Error('offline');
    expect(await gate(reword)).toMatchObject({ action: 'reject', rejectReason: expect.stringContaining('list of questions') });
    links = live();
    expect(await gate(reword)).toMatchObject({ action: 'reject' });
    links = live({ keep: { fields: ['n', 'e'] } });
    await yes(reword);
    expect(questions()).toEqual(['Name', 'Event']);
  });
});

describe('the online library', () => {
  const online = () => {
    const f = { content: JSON.stringify(signup()), seq: 1 }, hooks = { before: undefined as undefined | (() => void), lose: false, writes: 0 };
    const notes = {
      list: async () => [{ path: T, size: 1 }],
      read: async (p: string) => { if (p !== T) throw new AmadeusNotFoundError(p); return { ...f }; },
      write: async (_p: string, content: string, o?: { baseSeq?: number }) => {
        hooks.writes++; const b = hooks.before; hooks.before = undefined; b?.();
        if (f.seq !== o?.baseSeq) throw new AmadeusConflictError(f.seq, f.content);
        f.content = content; f.seq++;
        if (hooks.lose) { hooks.lose = false; throw new Error('socket hang up'); }
        return { seq: f.seq };
      },
    } as unknown as AmadeusNotes;
    const ref = { kind: 'online' as const, account: 'a'.repeat(64), libraryId: 'lib', vaultId: 'v1', prefix: 'Amadeus/x/', name: 'Online' };
    return { f, notes, hooks, db: () => JSON.parse(f.content), over: { amadeusVault: { kind: 'online', ref, notes, protectedRoots: [], managed: true, generation: 'g' } } };
  };
  const twice = [{ op: 'add_column', name: 'Phone', type: 'text' }, { op: 'add_view', type: 'board', name: 'Board', group_by: 'Event' }];
  it('done again after a conflict makes one column with one id, and undo takes it out', async () => {
    const o = online();
    o.hooks.before = () => { const d = o.db(); d.rows.push({ id: 'r9', cells: { n: 'Zoe' } }); o.f.content = JSON.stringify(d); o.f.seq++; };
    await change(twice, o.over);
    expect(o.hooks.writes).toBe(2);
    expect(o.db().columns.filter((c: any) => c.name === 'Phone')).toHaveLength(1); expect(o.db().rows).toHaveLength(4);
    expect(results.at(-1)).toMatchObject({ vault: 'v1' });
    expect(await undoChanges('s1', [results.at(-1)!.changeId!], async () => o.notes)).toMatchObject({ ok: true, result: { restored: 2, kept: 0 } });
    expect(o.db()).toEqual({ ...signup(), rows: [...signup().rows, { id: 'r9', cells: { n: 'Zoe' } }] });
  });
  it('a save whose answer was lost: read back, done once, and can be taken back', async () => {
    const o = online(); o.hooks.lose = true;
    expect(await change(twice, o.over)).toMatch(/^Table change/);
    expect(o.hooks.writes).toBe(1); expect(journals()).toHaveLength(1);
  });
  it('published between the first try and the one after a conflict: nothing is written', async () => {
    links = []; const o = online();
    o.hooks.before = () => { links = [{ path: `Amadeus/x/${T}`, vaultId: 'v1', viewId: 'v-f' }]; const d = o.db(); d.rows.push({ id: 'r9', cells: {} }); o.f.content = JSON.stringify(d); o.f.seq++; };
    expect(await change([{ op: 'edit_form', title: 'Hi' }], o.over)).toMatch(/^Error: Not run: changing something that is published/);
    expect(o.db().views[1].form.title).toBe('Join'); expect(journals()).toEqual([]);
  });
  it('undo whose save failed while someone else changed the same setting is not reported as done', async () => {
    links = []; const o = online();
    await change([{ op: 'edit_view', view: 'Answers', hidden: ['Remark'] }], o.over);
    const { write } = o.notes as any;
    (o.notes as any).write = async () => { const d = o.db(); d.views[0].hidden = ['r', 'g']; o.f.content = JSON.stringify(d); o.f.seq++; throw new Error('socket hang up'); };
    await expect(undoChanges('s1', [results.at(-1)!.changeId!], async () => o.notes)).rejects.toThrow('socket hang up');
    expect(journals().some((j) => j.undone)).toBe(false); (o.notes as any).write = write;
  });
  it('undo, published between the first try and the one after a conflict: asks, nothing is written', async () => {
    links = []; const o = online();
    await change([{ op: 'edit_view', view: 'Answers', hidden: ['Remark'] }], o.over);
    const undoIt = (confirm?: string): Promise<any> => undoChanges('s1', [results.at(-1)!.changeId!], async () => o.notes, confirm ? { confirm } : {});
    o.hooks.before = () => { links = [{ path: `Amadeus/x/${T}`, vaultId: 'v1', viewId: 'v-t' }]; const d = o.db(); d.rows.push({ id: 'r9', cells: {} }); o.f.content = JSON.stringify(d); o.f.seq++; };
    const r = await undoIt();
    expect(r).toMatchObject({ ok: false, reason: 'needs_confirm', exposes: [{ view: 'Answers', state: 'live', cols: ['Remark'] }] });
    expect(o.db().views[0].hidden).toEqual(['r']);
    expect(await undoIt(r.confirm)).toMatchObject({ ok: true }); expect(o.db().views[0].hidden ?? []).toEqual([]);
  });
  it('an answer that is lost and a table that cannot be read afterwards: not sure, and the undo record stays', async () => {
    const o = online(), { write } = o.notes as any;
    (o.notes as any).write = async (...a: any[]) => { await write(...a); o.f.content = '{'; throw new Error('socket hang up'); };
    await Promise.resolve(change(twice, o.over)).then((x) => expect(x).toMatch(/may or may not/), (e) => expect(String(e)).toMatch(/may or may not/));
    expect(journals()).toHaveLength(1);
  });
  it('a save that failed for sure leaves no undo record', async () => {
    const o = online(); (o.notes as any).write = async () => { throw new Error('500'); };
    await expect(Promise.resolve(change(twice, o.over)).then((x) => { if (x.startsWith('Error')) throw new Error(x); })).rejects.toThrow(/500/);
    expect(journals()).toEqual([]);
  });
});

describe('nothing is lost or shown without a word', () => {
  const edit = (f: (d: any) => void): void => { const d = get(); f(d); put(d); };
  it('a yes to showing a table outside covers the cells that were there, not those filled in since', async () => {
    links = [{ path: T, viewId: 'v-t' }];
    const more = [{ op: 'edit_view', view: 'Answers', filters: null }];
    const { decision } = await decide(more);
    const before = get(); edit((d) => { d.rows[1].cells.x = 'private'; });
    const now = readFileSync(file(T), 'utf8');
    expect(await change(more, { userConfirmedCall: true, approvedChange: decision.approvedChange })).toMatch(/^Error/);
    expect(readFileSync(file(T), 'utf8')).toBe(now);
    put(before);
    expect(await change(more, { userConfirmedCall: true, approvedChange: decision.approvedChange })).toMatch(/^Table change/);
  });
  it('a view that is live and one nobody could look up are both named', async () => {
    edit((d) => { d.views.push({ id: 'v-2', name: 'Second', type: 'table' }); });
    links = [{ path: T, viewId: 'v-t' }, { path: 'elsewhere/Copy.db', viewId: 'v-2' }];
    const { request } = await decide([{ op: 'add_column', name: 'Phone', type: 'text' }], 'reject');
    expect(JSON.stringify(request)).toContain('Second');
    expect(JSON.stringify(request)).toContain('could not be found out');
  });
  it('the settings of a published form are not taken from a file of that name in another folder', async () => {
    edit((d) => { delete d.views[1].form.fields; });
    links = [{ path: `Other/${T}`, viewId: 'v-f', keep: { fields: ['n', 'e'] } }];
    mkdirSync(path.join(vault, 'Mine')); put(get(), `Mine/${T}`);
    const out = await run('amadeus_change_table', { table: `Mine/${T}`, changes: [{ op: 'edit_form', title: 'Hi' }] }, { userConfirmedCall: true });
    expect(out).toMatch(/^Error/);
  });
  it('a file name that differs only in case is the same file', async () => {
    links = [{ path: T.toUpperCase().replace('.DB', '.db'), viewId: 'v-f' }];
    const { request } = await decide([{ op: 'edit_form', title: 'Hi' }], 'reject');
    expect(JSON.stringify(request)).toContain('published');
  });
  it('an option is not renamed to a text rows still hold', async () => {
    edit((d) => { d.rows[2].cells.e = 'Old'; });
    expect(await change([{ op: 'edit_options', column: 'Event', rename: { Film: 'Old' } }])).toMatch(/^Error: .*still hold/);
  });
  it('splitting text that names one thing twice asks first', async () => {
    edit((d) => { d.rows[0].cells.r = 'a, a, b'; });
    expect((await decide([{ op: 'edit_column', column: 'Remark', type: 'multiselect', split: true }], 'reject')).request).toBeTruthy();
  });
  it('text with zeros in front, or more digits than a number holds, asks before it becomes a number', async () => {
    for (const v of ['007', '12345678901234567890']) {
      edit((d) => { d.rows.forEach((r: any) => delete r.cells.r); d.rows[0].cells.r = v; });
      expect((await decide([{ op: 'edit_column', column: 'Remark', type: 'number' }], 'reject')).request).toBeTruthy();
    }
    edit((d) => { d.rows[0].cells.r = '0.5'; });
    expect(await gate([{ op: 'edit_column', column: 'Remark', type: 'number' }])).toMatchObject({ action: 'approve' });
  });
  it('false in a text column is content, in a checkbox column it is not', async () => {
    edit((d) => { d.rows[0].cells.x = false; });
    expect((await decide([{ op: 'delete_column', column: 'Extra' }], 'reject')).request).toBeTruthy();
    edit((d) => { d.columns[4].type = 'checkbox'; });
    expect(await gate([{ op: 'delete_column', column: 'Extra' }])).toMatchObject({ action: 'approve' });
  });
  it('the column that says who filled a form in never becomes a question, also when its form goes in the same call', async () => {
    edit((d) => { d.views[1].form.submitterCol = 'x'; d.views.push({ id: 'v-3', name: 'Other form', type: 'form', form: { fields: ['n'] } }); });
    const before = readFileSync(file(T), 'utf8');
    expect(await change([{ op: 'delete_view', view: 'Form' }, { op: 'edit_form', view: 'Other form', add_questions: ['Extra'] }], { userConfirmedCall: true })).toMatch(/^Error/);
    expect(readFileSync(file(T), 'utf8')).toBe(before);
  });
  it('a board without a grouping of its own uses the first select column', async () => {
    edit((d) => { d.rows.forEach((r: any) => delete r.cells.e); d.views = [{ id: 'v-k', name: 'Lanes', type: 'kanban' }]; });
    const { request } = await decide([{ op: 'delete_column', column: 'Event' }], 'reject');
    expect(JSON.stringify(request)).toContain('Lanes');
  });
});

describe('undo when the user went on working', () => {
  const edit = (f: (d: any) => void): void => { const d = get(); f(d); put(d); };
  it('ids that became double in between: nothing at all is changed, and it says so', async () => {
    await change([{ op: 'add_column', name: 'Phone', type: 'text' }]);
    edit((d) => { d.rows.push({ ...d.rows[0] }); });
    const before = readFileSync(file(T), 'utf8');
    expect(JSON.stringify(await undo())).toContain('"kept":1');
    expect(readFileSync(file(T), 'utf8')).toBe(before);
  });
  it('a formula written since follows the old name of a column', async () => {
    await change([{ op: 'edit_column', column: 'Guests', name: 'People' }]);
    edit((d) => { d.columns.push({ id: 'f', name: 'Twice', type: 'formula', formula: '{People} * 2' }); });
    expect(await undo()).toMatchObject({ result: { restored: 1, kept: 0 } });
    expect(names()).toContain('Guests'); expect(get().columns.at(-1).formula).toBe('{Guests} * 2');
  });
  it('a name somebody took since: a rename stays, a deleted column comes back under another name', async () => {
    await change([{ op: 'edit_column', column: 'Guests', name: 'People' }]);
    edit((d) => { d.columns.push({ id: 'z', name: 'Guests', type: 'text' }); });
    expect(await undo()).toMatchObject({ result: { restored: 0, kept: 1 } });
    put(signup()); await yes([{ op: 'delete_column', column: 'Remark' }]);
    edit((d) => { d.columns.push({ id: 'z', name: 'Remark', type: 'text' }); });
    expect(await undo()).toMatchObject({ ok: true, result: { restored: 1 } });
    expect(names().filter((n) => n.startsWith('Remark')).sort()).toEqual(['Remark', 'Remark 2']);
    expect(get().rows[0].cells.r).toBe('late');
  });
  it('the order of options goes back also when one was added since', async () => {
    await change([{ op: 'edit_options', column: 'Event', order: ['Other', 'Film', 'Reading'] }]);
    edit((d) => { d.columns[1].options.push('Mine'); });
    expect(await undo()).toMatchObject({ result: { kept: 0 } });
    expect(get().columns[1].options).toEqual(['Reading', 'Film', 'Other', 'Mine']);
  });
  it('a new form with a condition added and taken back in turn goes again', async () => {
    const before = get();
    await change([{ op: 'add_view', type: 'form', name: 'Second', form: { questions: [{ column: 'Name' }, { column: 'Event' }, { column: 'Guests' }] } }]);
    await change([{ op: 'set_question', view: 'Second', column: 'Guests', show_if: { column: 'Event', any_of: ['Film'] } }]);
    const [a, b] = results.map((r) => r.changeId!);
    await undo(b!); expect(await undo(a!)).toMatchObject({ result: { kept: 0 } });
    expect(get()).toEqual(before);
  });
  it('an added form the user has changed stays, with the empty list it has by now', async () => {
    await change([{ op: 'add_view', type: 'form', name: 'Second', form: { questions: [{ column: 'Name' }] } }, { op: 'edit_view', view: 'Answers', name: 'All' }]);
    edit((d) => { const v = d.views.find((x: any) => x.name === 'Second'); v.form.when = {}; v.form.title = 'Mine'; });
    expect(await undo()).toMatchObject({ result: { restored: 1, kept: 1 } });
    expect(get().views[0].name).toBe('Answers');
    expect(get().views.find((v: any) => v.name === 'Second').form).toMatchObject({ title: 'Mine', when: {} });
  });
  it('an option the user took out is not remembered for the next undo', async () => {
    await change([{ op: 'edit_options', column: 'Event', add: ['Walk', 'Dinner'] }]);
    const first = results.at(-1)!.changeId!, later: string[] = [];
    await run('amadeus_edit_rows', { table: T, edits: [{ ids: ['r1', 'r2'], set: { Event: 'Dinner' } }] }, { noteTableResult: (d: any) => later.push(d.tableChange.changeId) });
    edit((d) => { d.columns[1].options = d.columns[1].options.filter((o: string) => o !== 'Walk'); });
    await undo(first);
    edit((d) => { d.columns[1].options.push('Walk'); });
    await undo(later[0]!);
    expect(get().columns[1].options).toEqual(['Reading', 'Film', 'Other', 'Walk']);
  });
  it('a question the user still asks is not hidden by taking back that it was added', async () => {
    edit((d) => { d.views[1].hidden = ['x']; });
    await change([{ op: 'set_question', view: 'Form', column: 'Extra' }]);
    edit((d) => { const f = d.views[1].form; f.fields = [...f.fields.filter((c: string) => c !== 'x'), 'x', 'r']; });
    await undo();
    const v = form(); expect(v.form.fields.filter((c: string) => v.hidden?.includes(c))).toEqual([]);
  });
});

describe('what a card says', () => {
  const edit = (f: (d: any) => void): void => { const d = get(); f(d); put(d); };
  it('a form added next to a new column does not ask for that column unless told to', async () => {
    await change([{ op: 'add_column', name: 'Internal', type: 'text' }, { op: 'add_view', type: 'form', name: 'Second' }]);
    const v = get().views.find((x: any) => x.name === 'Second');
    expect(formFields(get().columns, v).map((c) => c.name)).not.toContain('Internal');
  });
  it('with two forms, a line about a question names its form; with one it does not', async () => {
    const more = [{ op: 'set_question', view: 'Form', column: 'Name', label: 'Who?' }];
    await change(more);
    expect(results.at(-1)!.lines[0]).toMatchObject({ k: 'q~', form: 'Form' }); expect(results.at(-1)!.lines[0].by).toBeUndefined();
    put(signup()); edit((d) => { d.views.push({ id: 'v-3', name: 'Second', type: 'form', form: { fields: ['n'] } }); });
    await change(more);
    expect(results.at(-1)!.lines[0]).toMatchObject({ k: 'q~', by: 'Form' });
  });
  it('taking out the option a question depended on says it is always asked from now on', async () => {
    const { request } = await decide([{ op: 'edit_options', column: 'Event', remove: ['Reading'] }], 'reject');
    expect(JSON.stringify(request)).toContain('always asked from now on: Guests');
  });
});

describe('undo that would show something to visitors again', () => {
  const edit = (f: (d: any) => void): void => { const d = get(); f(d); put(d); };
  const text = () => readFileSync(file(T), 'utf8');
  const live = (viewId = 'v-t') => { links = [{ path: T, viewId }]; };
  /** The agent hides Remark, then somebody writes into it. */
  const hidden = async (): Promise<void> => { live(); await yes([{ op: 'edit_view', view: 'Answers', hidden: ['Remark'] }]); edit((d) => { d.rows[2].cells.r = 'private'; }); asked = []; };
  const asks = async (): Promise<any> => { const before = text(), r: any = await undo(); expect(r).toMatchObject({ ok: false, reason: 'needs_confirm', confirm: expect.stringMatching(/^[0-9a-f]{64}$/) }); expect(text()).toBe(before); expect(journals().some((j) => j.undone)).toBe(false); return r; };

  it('asks first, names the column and the view, and writes nothing; agreed, it is taken back', async () => {
    await hidden();
    const r = await asks();
    expect(r.exposes).toEqual([{ view: 'Answers', state: 'live', cols: ['Remark'], rows: 0, rowCols: [] }]);
    expect(JSON.stringify(r)).not.toContain('private');
    expect(await agree(r.confirm)).toMatchObject({ ok: true, result: { restored: 1, kept: 0 } });
    expect(get().views[0].hidden ?? []).toEqual([]); expect(get().rows[2].cells.r).toBe('private');
  });
  it('written into after the question: asked again, nothing written', async () => {
    await hidden(); const r = await asks();
    edit((d) => { d.rows[2].cells.r = 'more private'; });
    const before = text(), again: any = await agree(r.confirm);
    expect(again).toMatchObject({ ok: false, reason: 'needs_confirm' }); expect(again.confirm).not.toBe(r.confirm); expect(text()).toBe(before);
    expect(await agree(again.confirm)).toMatchObject({ ok: true });
  });
  it('a change that has nothing to do with it does not ask again', async () => {
    await hidden(); const r = await asks();
    edit((d) => { d.rows[0].cells.n = 'Anna'; });
    expect(await agree(r.confirm)).toMatchObject({ ok: true });
  });
  it('not known whether it is published: asks and says so. Known by now to be published: asks again', async () => {
    await hidden(); links = new Error('down');
    const r = await asks(); expect(r.exposes).toMatchObject([{ state: 'unknown' }]);
    live(); expect(await agree(r.confirm)).toMatchObject({ reason: 'needs_confirm', exposes: [{ state: 'live' }] });
  });
  it.each([['not published', []], ['nobody signed in', null]])('%s: does not ask', async (_n, now) => {
    await hidden(); links = now as any;
    expect(await undo()).toMatchObject({ ok: true });
  });
  it('taking back what shows nothing new does not ask, and does not look it up', async () => {
    live();
    for (const c of [{ op: 'edit_column', column: 'Remark', name: 'Note' }, { op: 'edit_options', column: 'Event', rename: { Film: 'Cinema' } }, { op: 'add_column', name: 'Phone', type: 'text' }]) {
      await yes([c]); asked = [];
      expect(await undo()).toMatchObject({ ok: true }); expect(asked).toEqual([]);
    }
  });
  it('taking back rows only is left as it was', async () => {
    live(); const ids: string[] = [];
    await run('amadeus_edit_rows', { table: T, edits: [{ ids: ['r1'], set: { Event: 'Film' } }] }, { noteTableResult: (d: any) => ids.push(d.tableChange.changeId) });
    asked = [];
    expect(await undo(ids[0]!)).toMatchObject({ ok: true }); expect(asked).toEqual([]);
  });
  it('a filter that goes again: says how many rows come back into sight', async () => {
    edit((d) => { d.views[0].filters = []; }); live();
    await yes([{ op: 'edit_view', view: 'Answers', filters: [{ column: 'Event', op: 'eq', value: 'Reading' }] }]);
    expect((await asks()).exposes).toEqual([{ view: 'Answers', state: 'live', cols: [], rows: 1, rowCols: ['Name', 'Event', 'Guests', 'Remark'] }]);
  });
  it('a published view, or a column of one, that was deleted', async () => {
    live(); await yes([{ op: 'delete_view', view: 'Answers' }]);
    expect((await asks()).exposes).toMatchObject([{ view: 'Answers', cols: expect.arrayContaining(['Name', 'Remark']), rows: 2 }]);
    put(signup()); await yes([{ op: 'delete_column', column: 'Remark' }]);
    expect((await asks()).exposes).toEqual([{ view: 'Answers', state: 'live', cols: ['Remark'], rows: 0, rowCols: [] }]);
  });
  it('a question that comes back into a published form', async () => {
    live('v-f'); await yes([{ op: 'remove_question', view: 'Form', column: 'Guests' }]);
    const r = await asks();
    expect(r.exposes).toEqual([{ view: 'Form', form: true, state: 'live', cols: ['Guests'], rows: 0, rowCols: [] }]);
    expect(await agree(r.confirm)).toMatchObject({ ok: true }); expect(questions()).toContain('Guests');
  });
  it('a form without its list of questions: the server is asked which ones people see', async () => {
    const lose = (d: any): void => { delete d.views[1].form.fields; };
    edit(lose); await yes([{ op: 'delete_column', column: 'Guests' }]); if (form().form.fields) edit(lose);
    links = [{ path: T, viewId: 'v-f', keep: { fields: ['n', 'e', 'g'] } }];
    expect((await asks()).exposes).toMatchObject([{ view: 'Form', form: true, state: 'live', cols: ['Guests'] }]);
  });
  it('what an option asks to fill in counts, also when the question was there all along', async () => {
    edit((d) => { d.views[1].form.fills = { e: { Other: { col: 'x' } } }; }); live('v-f');
    await yes([{ op: 'set_question', view: 'Form', column: 'Event', ask_more: [] }]);
    expect((await asks()).exposes).toMatchObject([{ form: true, cols: ['Extra'] }]);
  });
  it('a question that reads differently by now needs a new yes', async () => {
    live('v-f'); await yes([{ op: 'remove_question', view: 'Form', column: 'Event' }]);
    const r = await asks(); edit((d) => { d.columns[1].options.push('Secret'); });
    expect(await agree(r.confirm)).toMatchObject({ reason: 'needs_confirm' });
  });
  it('a type that no form shows to people does not ask', async () => {
    edit((d) => { d.columns[4].type = 'file'; d.views[1].form.fields.push('x'); }); live('v-f');
    await yes([{ op: 'remove_question', view: 'Form', column: 'Extra' }]);
    expect(await undo()).toMatchObject({ ok: true });
  });
  it('a yes for one table does not count for a copy of it', async () => {
    const both = [T, 'Copy.db'], confirms: string[] = [], ids: string[] = [];
    put(signup(), 'Copy.db'); links = both.map((path) => ({ path, viewId: 'v-t' }));
    for (const table of both) {
      const args = { table, changes: [{ op: 'edit_view', view: 'Answers', hidden: ['Remark'] }] };
      links = []; await run('amadeus_change_table', args); links = both.map((p) => ({ path: p, viewId: 'v-t' }));
      ids.push(results.at(-1)!.changeId!); confirms.push(((await undo(ids.at(-1)!)) as any).confirm);
    }
    expect(await undoChanges('s1', [ids[1]!], undefined, { confirm: confirms[0] })).toMatchObject({ reason: 'needs_confirm' });
  });
  it('a row that is on the page but blank there is not a row that comes back; an empty list is nothing', async () => {
    edit((d) => { d.columns[4].type = 'file'; d.rows = [{ id: 'a', cells: { e: 'Reading' } }, { id: 'b', cells: { r: 'x', x: [] } }]; d.views[0].filters = []; d.views[0].hidden = ['g']; }); live();
    await yes([{ op: 'edit_view', view: 'Answers', hidden: ['Guests', 'Remark', 'Extra'] }]);
    expect((await asks()).exposes).toEqual([{ view: 'Answers', state: 'live', cols: ['Remark'], rows: 0, rowCols: [] }]);
  });
});
