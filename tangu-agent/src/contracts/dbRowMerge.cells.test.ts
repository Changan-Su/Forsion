/** 日历按格合(cells 模式,12-09)。每条新行为都对冻结的旧规则(test/fixtures/dbRowMergeLegacy.ts = 12-08 的 main)跑一遍当负对照:
 *  旧规则下必须是另一个结果(才证明用例真的钉住了这次的改动);默认模式(智库数据库、小组件数据)和旧规则逐字一致;
 *  老合并 / 新合并轮流合同一份日历,几轮内收敛、收敛后不再互推。 */
import { describe, expect, it } from 'vitest';
import { mergeDbFile, type DbMergeResult } from './dbRowMerge.js';
import { mergeAgentSyncContent } from './agentSyncRules.js';
import { mergeDbFile as legacyMerge } from '../../test/fixtures/dbRowMergeLegacy.js';

type Row = { id: string; cells: Record<string, unknown>; body?: string };
const COLS = [{ id: 'n', name: 'Name', type: 'text' }, { id: 'd', name: 'Date', type: 'calendarDate' }, { id: 'k', name: 'Done', type: 'checkbox' }];
const cal = (rows: Row[], extra: Record<string, unknown> = {}): string => `${JSON.stringify({ version: 2, name: 'Cal', columns: COLS, rows, ...extra }, null, 2)}\n`;
const rowsOf = (text: string): Row[] => JSON.parse(text).rows;
const row = (text: string, id: string): Row | undefined => rowsOf(text).find((r) => r.id === id);
const CELLS = { cells: true } as const;
const merge = (o: string, b: string | null, t: string): DbMergeResult => mergeDbFile(o, b, t, CELLS)!;
const deps = { diff3: () => [] };

const base = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T09:00' } }, { id: 'b', cells: { n: 'Review', d: '2026-12-11' } }]);

describe('calendar cells: two devices edit different fields of one event', () => {
  it('keeps the time changed here and the title changed in the cloud, with no conflict', () => {
    const ours = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T10:00' } }, rowsOf(base)[1]]);
    const theirs = cal([{ id: 'a', cells: { n: 'Daily standup', d: '2026-12-10T09:00' } }, rowsOf(base)[1]]);
    const r = merge(ours, base, theirs);
    expect(r.conflict).toBe(false);
    expect(row(r.content, 'a')!.cells).toEqual({ n: 'Daily standup', d: '2026-12-10T10:00' });
    expect(r.details).toEqual({ conflicts: [], baseDropped: null });
    // 负对照:旧规则判整行冲突,时间回到 9 点
    const old = legacyMerge(ours, base, theirs)!;
    expect([old.conflict, row(old.content, 'a')!.cells.d]).toEqual([true, '2026-12-10T09:00']);
  });

  it('a cell changed differently on both sides: the cloud value stays, this device\'s value is reported for the recovery area', () => {
    const ours = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T10:00', k: true } }, rowsOf(base)[1]]);
    const theirs = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T11:00' } }, rowsOf(base)[1]]);
    const r = merge(ours, base, theirs);
    expect(r.conflict).toBe(true);
    expect(row(r.content, 'a')!.cells).toEqual({ n: 'Standup', d: '2026-12-10T11:00', k: true }); // 打的勾不跟着丢
    expect(r.details!.conflicts).toEqual([{ list: 'rows', id: 'a', field: 'cells.d', base: '2026-12-10T09:00', ours: '2026-12-10T10:00', theirs: '2026-12-10T11:00' }]);
    // 负对照:旧规则整行取云端,勾也丢了,也不说丢的是哪一格
    const old = legacyMerge(ours, base, theirs)!;
    expect([old.conflict, row(old.content, 'a')!.cells.k, 'details' in old]).toEqual([true, undefined, false]);
  });

  it('a record page (body) is a field of its own', () => {
    const b = cal([{ id: 'a', cells: { n: 'Standup' }, body: 'agenda' }]);
    const r = merge(cal([{ id: 'a', cells: { n: 'Standup' }, body: 'agenda\n- notes' }]), b, cal([{ id: 'a', cells: { n: 'Daily' }, body: 'agenda' }]));
    expect([r.conflict, row(r.content, 'a')]).toEqual([false, { id: 'a', cells: { n: 'Daily' }, body: 'agenda\n- notes' }]);
    const both = merge(cal([{ id: 'a', cells: { n: 'Standup' }, body: 'mine' }]), b, cal([{ id: 'a', cells: { n: 'Standup' }, body: 'theirs' }]));
    expect(both.details!.conflicts).toEqual([{ list: 'rows', id: 'a', field: 'body', base: 'agenda', ours: 'mine', theirs: 'theirs' }]);
    expect(legacyMerge(cal([{ id: 'a', cells: { n: 'Standup' }, body: 'agenda\n- notes' }]), b, cal([{ id: 'a', cells: { n: 'Daily' }, body: 'agenda' }]))!.conflict).toBe(true);
  });

  it('null and a missing cell are the same empty value', () => {
    const ours = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T09:00', k: null } }, rowsOf(base)[1]]);
    const theirs = cal([{ id: 'a', cells: { n: 'Daily', d: '2026-12-10T09:00' } }, rowsOf(base)[1]]);
    const r = merge(ours, base, theirs);
    expect([r.conflict, r.content]).toEqual([false, theirs]);
    expect(legacyMerge(ours, base, theirs)!.conflict).toBe(true); // 负对照
  });

  it('without a base, cells only one side has are joined; only cells that differ conflict', () => {
    const r = merge(cal([{ id: 'a', cells: { n: 'Standup', k: true } }]), null, cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10' } }]));
    expect([r.conflict, row(r.content, 'a')!.cells]).toEqual([false, { n: 'Standup', d: '2026-12-10', k: true }]);
    expect(legacyMerge(cal([{ id: 'a', cells: { n: 'Standup', k: true } }]), null, cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10' } }]))!.conflict).toBe(true);
  });

  it('returns the cloud bytes untouched when the merge equals the cloud copy (no reformat, no extra upload)', () => {
    const theirs = JSON.stringify(JSON.parse(cal([{ id: 'a', cells: { n: 'Daily', d: '2026-12-10T09:00' } }, rowsOf(base)[1]])));
    expect(merge(base, base, theirs).content).toBe(theirs);
  });
});

describe('calendar cells: stamps written by the app are not edits', () => {
  const U = [...COLS, { id: 'u', name: 'Updated', type: 'updated' }];
  const ucal = (rows: Row[]) => `${JSON.stringify({ version: 2, name: 'Cal', columns: U, rows }, null, 2)}\n`;
  const ubase = ucal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T09:00', u: '2026-12-01T08:00' } }]);

  it('both sides edit different fields and each stamps "updated": no conflict, the later stamp stays', () => {
    const ours = ucal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T10:00', u: '2026-12-09T10:05' } }]);
    const theirs = ucal([{ id: 'a', cells: { n: 'Daily', d: '2026-12-10T09:00', u: '2026-12-09T09:30' } }]);
    const r = merge(ours, ubase, theirs);
    expect([r.conflict, row(r.content, 'a')!.cells]).toEqual([false, { n: 'Daily', d: '2026-12-10T10:00', u: '2026-12-09T10:05' }]);
    expect(legacyMerge(ours, ubase, theirs)!.conflict).toBe(true); // 负对照
  });

  it('an agent schedule deleted on one device stays deleted when the other only stamped lastRun', () => {
    const sched = (rows: Row[]) => JSON.stringify({ version: 2, name: 'Schedule', columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'lastRun', name: 'Last Run', type: 'text' }], rows });
    const b = sched([{ id: 's1', cells: { name: 'Daily digest', lastRun: '2026-12-08T09:00:00.000Z' } }, { id: 's2', cells: { name: 'Keep' } }]);
    const ranHere = sched([{ id: 's1', cells: { name: 'Daily digest', lastRun: '2026-12-09T09:00:00.000Z' } }, { id: 's2', cells: { name: 'Keep' } }]);
    const deletedThere = sched([{ id: 's2', cells: { name: 'Keep' } }]);
    const r = mergeAgentSyncContent('agents/xyra/CALENDAR.db', ranHere, b, deletedThere, deps)!;
    expect([r.conflict, rowsOf(r.content).map((x) => x.id)]).toEqual([false, ['s2']]);
    // 两边都跑过:lastRun 取较晚的,不算冲突
    const ranThere = sched([{ id: 's1', cells: { name: 'Daily digest', lastRun: '2026-12-09T08:00:00.000Z' } }, { id: 's2', cells: { name: 'Keep' } }]);
    const both = mergeAgentSyncContent('agents/xyra/CALENDAR.db', ranHere, b, ranThere, deps)!;
    expect([both.conflict, row(both.content, 's1')!.cells.lastRun]).toEqual([false, '2026-12-09T09:00:00.000Z']);
    // 负对照:旧规则把只盖了 lastRun 的那行当「改过」,删掉的定时任务回来了
    expect(rowsOf(legacyMerge(ranHere, b, deletedThere)!.content).map((x) => x.id)).toEqual(['s2', 's1']);
  });

  it('a real edit still beats a delete (nothing typed is lost), in both directions', () => {
    const edited = cal([{ id: 'a', cells: { n: 'Standup moved', d: '2026-12-10T09:00' } }, rowsOf(base)[1]]);
    const deleted = cal([rowsOf(base)[1]]);
    expect(row(merge(edited, base, deleted).content, 'a')!.cells.n).toBe('Standup moved');
    expect(row(merge(deleted, base, edited).content, 'a')!.cells.n).toBe('Standup moved');
    expect(merge(deleted, base, edited).conflict).toBe(false);
  });
});

describe('calendar cells: columns and views', () => {
  const withCols = (cols: unknown[], rows: Row[] = rowsOf(base), extra: Record<string, unknown> = {}) => `${JSON.stringify({ version: 2, name: 'Cal', columns: cols, rows, ...extra }, null, 2)}\n`;

  it('a rename here and a width drag there both stay; select options added on both sides are joined', () => {
    const b = withCols([...COLS, { id: 's', name: 'Tag', type: 'select', options: ['work'] }]);
    const o = withCols([{ ...COLS[0], name: 'Title' }, COLS[1], COLS[2], { id: 's', name: 'Tag', type: 'select', options: ['work', 'home'] }]);
    const t = withCols([{ ...COLS[0], width: 240 }, COLS[1], COLS[2], { id: 's', name: 'Tag', type: 'select', options: ['work', 'gym'] }]);
    const r = merge(o, b, t);
    expect(r.conflict).toBe(false);
    expect(JSON.parse(r.content).columns).toEqual([{ id: 'n', name: 'Title', type: 'text', width: 240 }, COLS[1], COLS[2], { id: 's', name: 'Tag', type: 'select', options: ['work', 'gym', 'home'] }]);
    expect(legacyMerge(o, b, t)!.conflict).toBe(true); // 负对照
  });

  it('width dragged on both sides takes the cloud one without a conflict; a column renamed on both sides is a conflict', () => {
    const b = withCols(COLS);
    expect(merge(withCols([{ ...COLS[0], width: 100 }, COLS[1], COLS[2]]), b, withCols([{ ...COLS[0], width: 300 }, COLS[1], COLS[2]])).conflict).toBe(false);
    const r = merge(withCols([{ ...COLS[0], name: 'Title' }, COLS[1], COLS[2]]), b, withCols([{ ...COLS[0], name: 'Event' }, COLS[1], COLS[2]]));
    expect(r.details!.conflicts).toEqual([{ list: 'columns', id: 'n', field: 'name', base: 'Name', ours: 'Title', theirs: 'Event' }]);
  });

  it('a column deleted here (its cells cleared from every row) while the cloud edits another field: the column goes, the edit stays', () => {
    const b = withCols([...COLS, { id: 'p', name: 'Place', type: 'text' }], [{ id: 'a', cells: { n: 'Standup', p: 'Room 1' } }, { id: 'b', cells: { n: 'Review', p: 'Room 2' } }]);
    const o = withCols(COLS, [{ id: 'a', cells: { n: 'Standup' } }, { id: 'b', cells: { n: 'Review' } }]);
    const t = withCols([...COLS, { id: 'p', name: 'Place', type: 'text' }], [{ id: 'a', cells: { n: 'Daily', p: 'Room 1' } }, { id: 'b', cells: { n: 'Review', p: 'Room 2' } }]);
    const r = merge(o, b, t);
    expect(r.conflict).toBe(false);
    expect(JSON.parse(r.content).columns.map((c: { id: string }) => c.id)).toEqual(['n', 'd', 'k']);
    expect(rowsOf(r.content)).toEqual([{ id: 'a', cells: { n: 'Daily' } }, { id: 'b', cells: { n: 'Review' } }]);
    expect(legacyMerge(o, b, t)!.conflict).toBe(true); // 负对照:旧规则整行冲突
  });

  it('a column deleted here while the cloud typed into it: the column stays and no row loses its value', () => {
    const P = { id: 'p', name: 'Place', type: 'text' };
    const b = withCols([...COLS, P], [{ id: 'a', cells: { n: 'Standup', p: 'Room 1' } }, { id: 'b', cells: { n: 'Review', p: 'Room 2' } }]);
    const o = withCols(COLS, [{ id: 'a', cells: { n: 'Standup' } }, { id: 'b', cells: { n: 'Review' } }]);
    const t = withCols([...COLS, P], [{ id: 'a', cells: { n: 'Standup', p: 'Room 9' } }, { id: 'b', cells: { n: 'Review', p: 'Room 2' } }]);
    const r = merge(o, b, t);
    expect(r.conflict).toBe(false);
    expect(JSON.parse(r.content).columns).toEqual([...COLS, P]);
    expect(rowsOf(r.content)).toEqual([{ id: 'a', cells: { n: 'Standup', p: 'Room 9' } }, { id: 'b', cells: { n: 'Review', p: 'Room 2' } }]);
    // 负对照:旧规则删了列(对面没改列定义),Room 2 也跟着这边的整行没了
    const old = legacyMerge(o, b, t)!;
    expect(JSON.parse(old.content).columns.map((c: { id: string }) => c.id)).toEqual(['n', 'd', 'k']);
  });

  it('views merge property by property too; their column widths never conflict', () => {
    const v = { id: 'v', name: 'Month', type: 'calendar', widths: { n: 100 } };
    const b = withCols(COLS, rowsOf(base), { views: [v] });
    const r = merge(withCols(COLS, rowsOf(base), { views: [{ ...v, name: 'This month', widths: { n: 120 } }] }), b, withCols(COLS, rowsOf(base), { views: [{ ...v, hidden: ['k'], widths: { n: 180 } }] }));
    expect([r.conflict, JSON.parse(r.content).views]).toEqual([false, [{ ...v, name: 'This month', hidden: ['k'], widths: { n: 180 } }]]);
  });
});

describe('calendar cells: a base that cannot be used is reported to the caller', () => {
  const fresh = cal([{ id: 's1', cells: { z: 'Welcome' } }], { columns: [{ id: 'z', name: 'Name', type: 'text' }] });

  // 不报 conflict(12-09 Codex P2):老调用方遇到 conflict 会整份留一边(Extend 接手旧基线那条按修改时间选),比并集丢得多;说出来由新调用方定
  it('one side shares no row id and no column id with the base: still joined, and details say which side, without a conflict', () => {
    const r = merge(fresh, base, base);
    expect(rowsOf(r.content).map((x) => x.id)).toEqual(['a', 'b', 's1']);
    expect([r.conflict, r.details!.baseDropped]).toEqual([false, 'ours']);
    expect(merge(base, base, fresh).details!.baseDropped).toBe('theirs');
    // 负对照:旧规则悄悄按第一次见面并集,什么也不说
    expect('details' in legacyMerge(fresh, base, base)!).toBe(false);
  });

  it('an unreadable base is reported as such', () => {
    const r = merge(cal([{ id: 'a', cells: { n: 'x' } }]), '{ broken', cal([{ id: 'a', cells: { n: 'x' } }, { id: 'c', cells: { n: 'y' } }]));
    expect([r.conflict, r.details!.baseDropped, rowsOf(r.content).map((x) => x.id)]).toEqual([false, 'unreadable', ['a', 'c']]);
  });

  it('a device that re-seeded an untouched welcome calendar is still recognised: the other side wins with no conflict', () => {
    const seed = JSON.stringify({ version: 2, name: '我的日历', columns: [{ id: 'x', name: '名称', type: 'text' }, { id: 'y', name: '日期', type: 'calendarDate' }, { id: 'z', name: '完成', type: 'checkbox' }],
      rows: [{ id: 'r1', cells: { x: '欢迎使用 Calendar Space', y: '2026-10-20T10:00/2026-10-20T11:00', z: true } }, { id: 'r2', cells: { x: '整理本周任务', y: '2026-10-21' } }, { id: 'r3', cells: { x: '项目评审', y: '2026-10-22T14:00/2026-10-22T15:30' } }] });
    const r = merge(seed, base, base);
    expect([r.content, r.conflict, r.details!.baseDropped]).toEqual([base, false, 'ours']);
  });
});

describe('calendar cells: review cases (12-09 Codex)', () => {
  const SCHED_COLS = [{ id: 'name', name: 'Name', type: 'text' }, { id: 'date', name: 'Date', type: 'calendarDate' }, { id: 'repeat', name: 'Repeat', type: 'text' },
    { id: 'auto', name: 'Auto', type: 'checkbox' }, { id: 'prompt', name: 'Prompt', type: 'text' }, { id: 'description', name: 'Description', type: 'text' }, { id: 'lastRun', name: 'Last Run', type: 'text' }];
  const sched = (cells: Record<string, unknown>) => JSON.stringify({ version: 2, name: 'Schedule', columns: SCHED_COLS, rows: [{ id: 't', cells }] });
  const P = 'agents/xyra/CALENDAR.db';

  it('an agent task is never assembled into "due now": auto turned on here and the date moved into the past there is a conflict, the cloud\'s timing wins', () => {
    const b = sched({ name: 'Digest', date: '2026-12-10T09:00', auto: false, prompt: 'summarise notes' });
    const ours = sched({ name: 'Digest', date: '2026-12-10T09:00', auto: true, prompt: 'summarise notes' });
    const theirs = sched({ name: 'Digest', date: '2026-12-08T09:00', auto: false, prompt: 'summarise notes' });
    const r = mergeAgentSyncContent(P, ours, b, theirs, deps)!;
    expect([r.conflict, row(r.content, 't')!.cells]).toEqual([true, { name: 'Digest', date: '2026-12-08T09:00', auto: false, prompt: 'summarise notes' }]);
    expect(r.details!.conflicts).toEqual([{ list: 'rows', id: 't', field: 'cells.auto', base: false, ours: true, theirs: false }]);
    // 对照:不分组时会拼出「自动 + 过去的日期」
    expect(row(mergeDbFile(ours, b, theirs, { cells: true, latestKeys: ['lastRun'] })!.content, 't')!.cells).toMatchObject({ date: '2026-12-08T09:00', auto: true });
    // 组外的格照样各取各的
    const desc = mergeAgentSyncContent(P, sched({ name: 'Digest', date: '2026-12-10T09:00', auto: true, prompt: 'summarise notes' }), b, sched({ name: 'Digest', date: '2026-12-10T09:00', auto: false, prompt: 'summarise notes', description: 'weekly' }), deps)!;
    expect([desc.conflict, row(desc.content, 't')!.cells.auto, row(desc.content, 't')!.cells.description]).toEqual([false, true, 'weekly']);
  });

  it('a column turned from "updated" into text on one side is no longer an automatic stamp: the address typed there is kept', () => {
    const cols = (type: string) => [COLS[0], { id: 'p', name: 'Where', type }];
    const db = (type: string, rows: Row[]) => JSON.stringify({ version: 2, name: 'Cal', columns: cols(type), rows });
    const b = db('updated', [{ id: 'r', cells: { n: 'Visit', p: '2026-12-08T09:00' } }]);
    const ours = db('updated', [{ id: 'r', cells: { n: 'Visit Ann', p: '2026-12-09T09:00' } }]);
    const theirs = db('text', [{ id: 'r', cells: { n: 'Visit', p: '101 Main St' } }]);
    const r = merge(ours, b, theirs);
    expect([r.conflict, row(r.content, 'r')!.cells]).toEqual([true, { n: 'Visit Ann', p: '101 Main St' }]);
    // 这边删了这一行、那边填了地址:那边是真改了,行留下
    expect(row(merge(db('updated', []), b, theirs).content, 'r')!.cells.p).toBe('101 Main St');
  });

  it('a column named "constructor" and a cell key "__proto__" are plain keys', () => {
    const cols = [COLS[0], { id: 'constructor', name: 'Room', type: 'text' }];
    const db = (rows: Row[]) => JSON.stringify({ version: 2, name: 'Cal', columns: cols, rows });
    const b = db([{ id: 'r', cells: { n: 'Standup' } }, { id: 's', cells: { n: 'Review' } }]);
    const ours = db([{ id: 'r', cells: { n: 'Standup', constructor: 'Room 1' } }, { id: 's', cells: { n: 'Review' } }]);
    const theirs = db([{ id: 'r', cells: { n: 'Standup' } }, { id: 's', cells: { n: 'Review moved' } }]);
    const r = merge(ours, b, theirs);
    expect([r.conflict, rowsOf(r.content)]).toEqual([false, [{ id: 'r', cells: { n: 'Standup', constructor: 'Room 1' } }, { id: 's', cells: { n: 'Review moved' } }]]);
    const proto = '{"version":2,"name":"Cal","columns":[{"id":"n","name":"N","type":"text"}],"rows":[{"id":"r","cells":{"n":"a","__proto__":"x"}}]}';
    const out = merge(proto, b.replace('"Standup"', '"a"'), db([{ id: 'r', cells: { n: 'a' } }, { id: 's', cells: { n: 'Review moved' } }])).content;
    expect(out).toContain('"__proto__": "x"');
  });
});

describe('only calendars opt in', () => {
  it('the contract routes human/ and agent calendars to the cell merge, and nothing else', () => {
    const ours = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T10:00' } }]), b = cal([{ id: 'a', cells: { n: 'Standup', d: '2026-12-10T09:00' } }]), theirs = cal([{ id: 'a', cells: { n: 'Daily', d: '2026-12-10T09:00' } }]);
    for (const p of ['human/CALENDAR.db', 'agents/xyra/CALENDAR.db']) expect([p, mergeAgentSyncContent(p, ours, b, theirs, deps)!.conflict]).toEqual([p, false]);
    for (const p of ['human/WidgetData/w_1/data.db', 'agents/xyra/WidgetData/w_1/data.db', 'agents/xyra/Library/books.db']) {
      const r = mergeAgentSyncContent(p, ours, b, theirs, deps)!;
      expect([p, r.conflict, 'details' in r]).toEqual([p, true, false]);
    }
  });

  it('without the switch the result is exactly the old rule (vault databases, widget data): random three-way inputs', () => {
    const rnd = mulberry32(20261209);
    for (let i = 0; i < 400; i++) {
      const b = randomCal(rnd), o = edit(rnd, b), t = edit(rnd, b);
      const pickBase = rnd() < 0.2 ? null : b;
      for (const fieldColumns of [false, true]) expect(mergeDbFile(o, pickBase, t, { fieldColumns })).toEqual(legacyMerge(o, pickBase, t, { fieldColumns }));
    }
  });
});

describe('old and new mergers syncing the same calendar converge', () => {
  type Merge = (o: string, b: string | null, t: string) => { content: string } | null;
  const NEW: Merge = (o, b, t) => mergeDbFile(o, b, t, CELLS);
  const OLD: Merge = (o, b, t) => legacyMerge(o, b, t);
  interface Device { local: string; base: string | null; merge: Merge }
  /** 一轮同步(和两套同步的判法一样:只有一边变了就快进,两边都变了才合;合不了取云端)。返回这一轮动没动东西。 */
  function sync(d: Device, cloud: { text: string }): boolean {
    const localChanged = d.base === null || d.local !== d.base, cloudChanged = d.base === null || cloud.text !== d.base;
    if (d.local === cloud.text) { const moved = d.base !== cloud.text; d.base = cloud.text; return moved; }
    if (localChanged && !cloudChanged) { cloud.text = d.local; d.base = d.local; return true; }
    if (!localChanged && cloudChanged) { d.local = cloud.text; d.base = cloud.text; return true; }
    const m = d.merge(d.local, d.base, cloud.text);
    d.local = m ? m.content : cloud.text;
    cloud.text = d.local; d.base = d.local;
    return true;
  }
  it('random edits on three devices (one still on the old rule) settle within a few rounds and then stay put', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = mulberry32(seed);
      const start = randomCal(rnd);
      const cloud = { text: start };
      const devices: Device[] = [OLD, NEW, NEW].map((merge) => ({ local: start, base: start, merge }));
      for (let step = 0; step < 40; step++) {
        const d = devices[Math.floor(rnd() * devices.length)];
        if (rnd() < 0.6) d.local = edit(rnd, d.local);
        if (rnd() < 0.5) sync(d, cloud);
      }
      let rounds = 0;
      while (devices.map((d) => sync(d, cloud)).some(Boolean)) { rounds++; expect(rounds, `seed ${seed}`).toBeLessThan(6); }
      for (const d of devices) expect(d.local, `seed ${seed}`).toBe(cloud.text);
      expect(devices.map((d) => sync(d, cloud)).some(Boolean)).toBe(false); // 收敛后不再互推
    }
  });
});

// ── 随机日历 ──────────────────────────────────────────────────────────────────

function mulberry32(a: number): () => number {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(rnd: () => number, xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const VALUES = ['A', 'B', 'C', '2026-12-10', '2026-12-11T09:00', true, false, null];
function randomCal(rnd: () => number): string {
  const rows: Row[] = [];
  for (let i = 0; i < 1 + Math.floor(rnd() * 4); i++) rows.push({ id: `r${i}`, cells: { n: pick(rnd, VALUES), ...(rnd() < 0.5 ? { d: pick(rnd, VALUES) } : {}) } });
  return cal(rows);
}
let freshId = 0;
/** 随机改一处:改一格 / 清一格 / 加一行 / 删一行 / 改名 / 加一列 / 删一列(连带清格子) / 拖列宽。 */
function edit(rnd: () => number, text: string): string {
  const db = JSON.parse(text) as { name: string; columns: Array<Record<string, unknown>>; rows: Row[] };
  const colIds = db.columns.map((c) => c.id as string);
  const r = rnd();
  if (r < 0.35 && db.rows.length) { const x = pick(rnd, db.rows); x.cells = { ...x.cells, [pick(rnd, colIds)]: pick(rnd, VALUES) }; }
  else if (r < 0.45 && db.rows.length) { const x = pick(rnd, db.rows); const c = { ...x.cells }; delete c[pick(rnd, colIds)]; x.cells = c; }
  else if (r < 0.6) db.rows.push({ id: `x${++freshId}`, cells: { n: pick(rnd, VALUES) } });
  else if (r < 0.72 && db.rows.length) db.rows.splice(Math.floor(rnd() * db.rows.length), 1);
  else if (r < 0.78) db.name = pick(rnd, ['Cal', 'Work', 'Home']);
  else if (r < 0.84) db.columns.push({ id: `c${++freshId}`, name: pick(rnd, ['Place', 'Note']), type: 'text' });
  else if (r < 0.9 && db.columns.length > 1) { const gone = db.columns.splice(1 + Math.floor(rnd() * (db.columns.length - 1)), 1)[0].id as string; for (const x of db.rows) { const c = { ...x.cells }; delete c[gone]; x.cells = c; } }
  else if (db.columns.length) { const c = pick(rnd, db.columns); c.width = 80 + Math.floor(rnd() * 200); }
  return `${JSON.stringify(db, null, 2)}\n`;
}

it('intake 只增不减:两边各并了一批取大,一边丢了就留另一边;两种合法都一样', () => {
  const f = (intake?: Record<string, number>, name = 'x') => JSON.stringify({ version: 4, name, columns: [{ id: 'c', name: 'c', type: 'text' }], rows: [], ...(intake ? { intake } : {}) });
  for (const cells of [false, true]) {
    const got = (o: string, b: string, t: string) => { const r = mergeDbFile(o, b, t, { cells })!; return [r.conflict, JSON.parse(r.content).intake]; };
    expect(got(f({ a: 3 }), f({ a: 1 }), f({ a: 2, b: 5 }))).toEqual([false, { a: 3, b: 5 }]);
    expect(got(f(undefined, 'y'), f({ a: 2 }), f({ a: 2 }))).toEqual([false, { a: 2 }]);
  }
});
