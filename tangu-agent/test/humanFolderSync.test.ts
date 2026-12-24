/**
 * human/ 整个上云(第 2 步,10-20)的双设备台架:两个 TANGU_HOME 共用一个内存云端(seq / hash / CAS 和服务端一致),
 * 各自「断网」改日历和 MEMORY.md,再轮流同步,看合并后有没有丢行、两边和旧位置(USER.md、笔记库 Calendar.db)是否收敛。
 * 日历照今天的界面走:改的是默认笔记库里的 Calendar.db,由镜像带进 human/CALENDAR.db。
 * 第 3 步(10-20)加:服务端说「没有旧客户端在用 USER.md」时镜像停、旧客户端再出现就恢复;Agent 的日历(原 SCHEDULE.db)跟着 Agent 上云,
 * 两台的行按 id 合并,到点执行只在排它的那台。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { drainHumanSync, runAgentFilesSync } from '../src/services/agentFileSync.js';
import { agentSyncScope, contentSyncOwnership, registerAgentSyncIdentity, settingsAccountKey, setAgentSyncDefault, setAgentSyncPermission, setContentSyncOwnership } from '../src/services/cloudSyncAccount.js';
import { listAgents, saveAgent } from '../src/agents/agentRegistry.js';
import { readHuman, writeHuman } from '../src/agents/humanStore.js';
import { markHumanLibrary, mirrorLegacyHuman } from '../src/agents/humanFolder.js';
import { withDbLock } from '../src/services/amadeusDb.js';
import { DEFAULT_AGENT_SLUG, humanDir, USER_MD_TEMPLATE, userMdFile } from '../src/core/tanguHome.js';
import { AgentFileConflictError, type AgentFilesBrain } from '../src/seams/cloudBrain.js';
import { dueHere, entriesOf, loadSchedule, markEntryFired, removeEntry, saveSchedule, upsertEntry, validateEntryInput } from '../src/services/agentSchedule.js';
import { agentSyncDir } from '../src/services/agentSyncPaths.js';
import { getSyncStatus, setSyncSources, syncNow } from '../src/services/memorySyncService.js';
// 这里测的是 Agents 同步放开时的行为:封着(AGENT_SYNC_SEALED,2026-11-27 智库同步统一方案第 0 步)的效果在 test/agentSyncSeal.test.ts
vi.mock('../src/services/cloudSyncAccount.js', async (original) => ({ ...(await original<typeof import('../src/services/cloudSyncAccount.js')>()), AGENT_SYNC_SEALED: false }));

// 同一进程里轮流扮演两台:设备号跟着当前扮演的那台走(生产里一个进程只有一个家目录)
vi.mock('../src/core/deviceId.js', () => ({ getDeviceId: () => process.env.TANGU_TEST_DEVICE ?? 'x' }));

function fakeCloud(paths?: string[]) {
  const rows = new Map<string, any>();
  const key = (s: string, p: string) => `${s}\0${p}`;
  const brain: AgentFilesBrain & { _rows: typeof rows; legacy?: string[] } = {
    _rows: rows,
    async getManifest() {
      const bySlug = new Map<string, any[]>();
      for (const [k, r] of rows) {
        const [slug, relPath] = k.split('\0');
        bySlug.set(slug, [...(bySlug.get(slug) ?? []), { relPath, mtimeMs: r.mtimeMs, size: 0, isBinary: !!r.isBinary, deleted: !!r.deleted, seq: r.seq, hash: r.hash }]);
      }
      return Object.assign([...bySlug.entries()].map(([slug, files]) => ({ slug, files })), paths ? { paths } : {},
        brain.legacy ? { legacy: brain.legacy, legacySeenAt: 1 } : {}); // 服务端对「还有没有旧客户端在用 USER.md」的回答
    },
    async getFile(_u, slug, relPath) {
      const r = rows.get(key(slug, relPath));
      if (!r) return null;
      if (r.deleted) return { isBinary: false, mtimeMs: r.mtimeMs, deleted: true, seq: r.seq, hash: null };
      return { content: r.content, isBinary: false, mtimeMs: r.mtimeMs, deleted: false, seq: r.seq, hash: r.hash };
    },
    async putFile(_u, slug, relPath, body) {
      if (body.isBinary) throw new Error(`human files travel as text: ${slug}/${relPath}`);
      const ex = rows.get(key(slug, relPath));
      const seq = ex && !ex.deleted ? ex.seq : 0;
      if (body.baseSeq !== undefined && body.baseSeq !== seq) throw new AgentFileConflictError({ code: body.baseSeq === 0 ? 'EXISTS' : 'CONFLICT', seq, hash: ex?.hash ?? null, mtimeMs: ex?.mtimeMs ?? 0, deleted: !!ex?.deleted });
      const hash = createHash('sha256').update(body.content ?? '').digest('hex');
      const next = { ...body, seq: (ex?.seq ?? 0) + 1, hash, deleted: false };
      rows.set(key(slug, relPath), next);
      return { mtimeMs: next.mtimeMs, seq: next.seq, hash };
    },
    async deleteFile(_u, slug, relPath, mtimeMs, _device, baseSeq) {
      const ex = rows.get(key(slug, relPath));
      if (baseSeq !== undefined && ex && !ex.deleted && baseSeq !== ex.seq) throw new AgentFileConflictError({ code: 'CONFLICT', seq: ex.seq, hash: ex.hash, mtimeMs: ex.mtimeMs, deleted: false });
      rows.set(key(slug, relPath), { mtimeMs, deleted: true, seq: (ex?.seq ?? 0) + 1, hash: null });
    },
  };
  return brain;
}
const cloudText = (cloud: ReturnType<typeof fakeCloud>, slug: string, p: string): string | undefined => cloud._rows.get(`${slug}\0${p}`)?.content;

/** 默认日历;列 id 可以给不同的(两台各自首启播种时列 id 是随机的)。 */
const CAL = (rows: Array<[string, string]>, n = 'n', d = 'd') =>
  `${JSON.stringify({ version: 2, name: '我的日历', columns: [{ id: n, name: '名称', type: 'text' }, { id: d, name: '日期', type: 'calendarDate' }], rows: rows.map(([id, name]) => ({ id, cells: { [n]: name, [d]: '2026-10-21' } })) }, null, 2)}\n`;
/** 行 = id:名称;按第一列(名称列)取,合并后列 id 没对齐的话这里会读出 undefined。 */
const rowNames = (text: string) => { const db = JSON.parse(text); const n = db.columns[0].id; return db.rows.map((r: any) => `${r.id}:${r.cells[n]}`).sort(); };

/** 一台设备 = 一个引擎家目录 + 一个默认笔记库。use() 切到它(同一进程里轮流扮演两台)。 */
function device(name: string) {
  const root = mkdtempSync(join(tmpdir(), `tangu-human-${name}-`));
  const home = join(root, 'tangu'); const vault = join(root, 'Amadeus');
  mkdirSync(home, { recursive: true }); mkdirSync(vault, { recursive: true });
  const d = {
    root, home, vault, calendar: join(vault, 'Calendar.db'),
    use() { process.env.TANGU_HOME = home; process.env.FORSION_DEFAULT_CALENDAR = d.calendar; process.env.TANGU_TEST_DEVICE = name; return d; },
    async enroll(cloud: AgentFilesBrain) {
      d.use();
      await saveAgent({ slug: `agent-${name}`, name, systemPrompt: 'fixture', cloudSync: true });
      setAgentSyncPermission(`agent-${name}`, agentSyncScope(cloud, 'u')!, true, true); // shared:账号级数据(USER.md / human/)跟着同步
    },
    async sync(cloud: AgentFilesBrain) { d.use(); const r = await runAgentFilesSync(cloud, 'u'); expect(r.error ?? '').toBe(''); return r; },
    human: (f: string) => readFileSync(join(home, 'human', f), 'utf8'),
    conflictCopies: () => readdirSync(join(home, 'human')).filter((f) => f.includes('(conflict')),
    async editMemory(next: (s: string) => string) {
      d.use();
      const doc = await readHuman({ kind: 'human', file: 'MEMORY.md' });
      await writeHuman({ kind: 'human', file: 'MEMORY.md' }, { content: next(doc.content), summary: 'Edit', expectedVersion: doc.version }, 'user');
    },
    editCalendar(next: (rows: any[]) => any[]) { const db = JSON.parse(readFileSync(d.calendar, 'utf8')); db.rows = next(db.rows); writeFileSync(d.calendar, `${JSON.stringify(db, null, 2)}\n`); },
  };
  return d;
}
const row = (id: string, name: string) => ({ id, cells: { n: name, d: '2026-10-22' } });
/** 下一次推 __human__/CALENDAR.db 失败一次:landed = 云端已经收下、只是回执丢了;否则请求根本没到服务端。
 *  返回「迟到落下」:断掉的请求还在服务端排着,之后才按原样(同一个 baseSeq)执行。 */
function failNextCalendarPut(cloud: ReturnType<typeof fakeCloud>, landed: boolean): () => Promise<unknown> {
  const put = cloud.putFile.bind(cloud);
  let late: () => Promise<unknown> = async () => {};
  cloud.putFile = async (...args: Parameters<typeof put>) => {
    if (args[1] !== '__human__' || args[2] !== 'CALENDAR.db') return put(...args);
    cloud.putFile = put;
    if (landed) await put(...args); else late = () => put(...args);
    throw new Error('socket hang up');
  };
  return () => late();
}

const settingsCloud = (): AgentFilesBrain => {
  const cloud = {} as AgentFilesBrain;
  registerAgentSyncIdentity(cloud, 'https://cloud.test', `h.${Buffer.from(JSON.stringify({ userId: 'u' })).toString('base64url')}.s`);
  return cloud;
};

let made: Array<ReturnType<typeof device>> = [];
const prevHome = process.env.TANGU_HOME;
beforeEach(() => { made = []; });
afterEach(() => {
  if (prevHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prevHome;
  delete process.env.FORSION_DEFAULT_CALENDAR;
  delete process.env.TANGU_TEST_DEVICE;
  for (const d of made) rmSync(d.root, { recursive: true, force: true });
});
const two = () => { const a = device('a'); const b = device('b'); made.push(a, b); return [a, b] as const; };

describe('a host that keeps this engine out of account sync (FORSION_ACCOUNT_SYNC=off)', () => {
  afterEach(() => { delete process.env.FORSION_ACCOUNT_SYNC; });
  it('same account, both switches on: nothing crosses in either direction, and it does once the variable is gone', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const personal = device('personal'); const org = device('org'); made.push(personal, org);
    writeFileSync(join(personal.home, 'USER.md'), 'PERSONAL-MARK');
    await personal.enroll(cloud);
    await personal.sync(cloud);
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toBe('PERSONAL-MARK');
    const before = JSON.stringify([...cloud._rows]);

    writeFileSync(join(org.home, 'USER.md'), 'ORG-MARK');
    await org.enroll(cloud); // consent recorded for this account: the variable has to win over it
    process.env.FORSION_ACCOUNT_SYNC = 'off';
    org.use();
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r).toMatchObject({ pushed: 0, pulled: 0, deleted: 0 });
    expect(JSON.stringify([...cloud._rows])).toBe(before);
    expect(readFileSync(join(org.home, 'USER.md'), 'utf8')).toBe('ORG-MARK');
    expect(existsSync(join(org.home, 'agents', 'agent-personal'))).toBe(false);
    expect(agentSyncScope(cloud, 'u')).toBeNull();
    expect(settingsAccountKey(settingsCloud(), 'u')).toMatch(/./); // the local per-account settings folder is not sync

    delete process.env.FORSION_ACCOUNT_SYNC; // control: the same setup does mix the two
    await org.sync(cloud);
    expect(org.human('MEMORY.md')).toContain('PERSONAL-MARK');
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toContain('ORG-MARK');
  });
});

describe('human/ in the cloud — two devices', () => {
  it('one edits the calendar, the other MEMORY.md (and both edit both), offline, then merge without losing a line', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin\nLikes: tea\nGoal: ship');
    writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
    await a.enroll(cloud);
    await a.sync(cloud); // 第一台新版设备搬家:human/ 上云,写搬家标记
    expect(cloudText(cloud, '__human__', '.layout')).toBe('2\n');
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist', 'r2:Review']);

    writeFileSync(b.calendar, readFileSync(a.calendar, 'utf8')); // B 用云端笔记库:默认日历和 A 是同一份
    await b.enroll(cloud);
    await b.sync(cloud);
    expect(b.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\nGoal: ship');
    expect(b.conflictCopies()).toEqual([]);

    // —— 断网:A 加一条日程、改 MEMORY 第一行;B 删一条、加一条、改 MEMORY 最后一行 ——
    a.use(); a.editCalendar((rows) => [...rows, row('r3', 'Gym')]);
    await a.editMemory((s) => s.replace('Name: Lin', 'Name: Lin Xia'));
    b.use(); b.editCalendar((rows) => [...rows.filter((r) => r.id !== 'r2'), row('r4', 'Flight')]);
    await b.editMemory((s) => s.replace('Goal: ship', 'Goal: ship the phone app'));

    for (const d of [a, b, a, b, a]) await d.sync(cloud);

    const memory = 'Name: Lin Xia\nLikes: tea\nGoal: ship the phone app';
    for (const d of [a, b]) {
      d.use();
      expect(d.human('MEMORY.md')).toBe(memory);
      expect(readFileSync(userMdFile(), 'utf8')).toBe(memory); // 旧版设备读的旧位置也跟上了
      expect(rowNames(d.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r3:Gym', 'r4:Flight']);
      expect(rowNames(readFileSync(d.calendar, 'utf8'))).toEqual(['r1:Dentist', 'r3:Gym', 'r4:Flight']);
      expect(d.conflictCopies()).toEqual([]);
    }
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toBe(memory);
    expect(cloudText(cloud, '__user__', 'USER.md')).toBe(memory);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist', 'r3:Gym', 'r4:Flight']);
  });

  it('the same event changed on both devices keeps one version in the calendar and the other in a conflict copy', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    writeFileSync(b.calendar, CAL([['r1', 'Dentist']]));
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    a.use(); a.editCalendar(() => [row('r1', 'Dentist 9:00')]);
    b.use(); b.editCalendar(() => [row('r1', 'Dentist 10:00')]);
    await a.sync(cloud); await b.sync(cloud);
    b.use();
    const kept = rowNames(b.human('CALENDAR.db'));
    expect(kept).toEqual(['r1:Dentist 9:00']); // 先到云端的那份留在日历里
    const copies = b.conflictCopies();
    expect(copies).toHaveLength(1);
    expect(rowNames(readFileSync(join(humanDir(), copies[0]), 'utf8'))).toEqual(['r1:Dentist 10:00']); // 另一份没丢
  });

  it('calendars that started apart on two devices are joined on first contact, never deleted', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(a.calendar, CAL([['a1', 'Seeded on A'], ['a2', 'Meeting']], 'na', 'da'));
    writeFileSync(b.calendar, CAL([['b1', 'Seeded on B'], ['b2', 'Gym']], 'nb', 'db')); // 两台各用本机笔记库:各自首启播种,列 id 也不同
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud); await a.sync(cloud);
    for (const d of [a, b]) {
      d.use();
      expect(rowNames(d.human('CALENDAR.db'))).toEqual(['a1:Seeded on A', 'a2:Meeting', 'b1:Seeded on B', 'b2:Gym']);
      expect(rowNames(readFileSync(d.calendar, 'utf8'))).toEqual(['a1:Seeded on A', 'a2:Meeting', 'b1:Seeded on B', 'b2:Gym']);
      expect(JSON.parse(d.human('CALENDAR.db')).columns).toHaveLength(2); // 一套列,不是两套叠在一起(日历视图只认一个日期列)
      expect(JSON.parse(d.human('CALENDAR.db')).rows.every((r: any) => r.cells.da === '2026-10-21')).toBe(true);
    }
  });

  it('two profiles that never met are joined line by line, and a fresh device\'s empty template never leaks in', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin\nLikes: tea');
    writeFileSync(join(b.home, 'USER.md'), 'Name: Lin\nGoal: ship'); // B 之前没开账号同步:两份各写各的
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud); await a.sync(cloud); await b.sync(cloud);
    for (const d of [a, b]) {
      d.use();
      expect(d.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\nGoal: ship');
      expect(readFileSync(userMdFile(), 'utf8')).toBe('Name: Lin\nLikes: tea\nGoal: ship');
    }
    const c = device('c'); made.push(c);
    writeFileSync(join(c.home, 'USER.md'), USER_MD_TEMPLATE); // 新装机:引擎启动时播了空模板(同一进程里只播一次,这里手动补)
    await c.enroll(cloud);
    await c.sync(cloud);
    expect(c.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\nGoal: ship');
    expect(c.conflictCopies()).toEqual([]);
  });

  it('a USER.md deleted in the cloud by an old device never empties MEMORY.md; the old location is rebuilt', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin');
    await a.enroll(cloud); await a.sync(cloud);
    const seq = cloud._rows.get('__user__\0USER.md').seq;
    await cloud.deleteFile('u', '__user__', 'USER.md', Date.now(), 'old-device', seq);
    await a.sync(cloud); // 同步按「云端删了、本机没动」删掉本机 USER.md,随后镜像从 MEMORY.md 重建
    a.use();
    expect(a.human('MEMORY.md')).toBe('Name: Lin');
    expect(readFileSync(userMdFile(), 'utf8')).toBe('Name: Lin');
    await a.sync(cloud);
    expect(cloudText(cloud, '__user__', 'USER.md')).toBe('Name: Lin');
  });

  it('a vault calendar deleted and re-seeded later never wipes the rows kept in human/', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
    await a.enroll(cloud); await a.sync(cloud);
    rmSync(a.calendar); await a.sync(cloud); // 用户在笔记库里删了 Calendar.db:不传删除
    a.use(); expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review']);
    writeFileSync(a.calendar, CAL([['s1', 'Welcome']], 'n2', 'd2')); // 桌面重新播种(行 id、列 id 都是新的)
    await a.sync(cloud);
    a.use(); expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review', 's1:Welcome']);
    rmSync(a.calendar); writeFileSync(a.calendar, CAL([['t1', 'Again']], 'n3', 'd3')); // 这次删了马上重播,中间没跑同步
    await a.sync(cloud);
    a.use(); expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review', 's1:Welcome', 't1:Again']);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist', 'r2:Review', 's1:Welcome', 't1:Again']);
  });

  it('an upload the cloud took but never acknowledged does not make the next merge delete what another device restored', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
    writeFileSync(b.calendar, readFileSync(a.calendar, 'utf8'));
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    // A 删了 r2;推 CALENDAR.db 时云端收下了,回执在路上丢了(断网 / 进程被杀)
    a.use(); a.editCalendar((rows) => rows.filter((r) => r.id !== 'r2'));
    failNextCalendarPut(cloud, true);
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist']);
    // B 收到删除,又把 r2 原样加回来(撤销删除),另加一条 r3
    const r2 = JSON.parse(readFileSync(b.calendar, 'utf8')).rows.find((r: any) => r.id === 'r2');
    await b.sync(cloud);
    b.use(); b.editCalendar((rows) => [...rows, r2, row('r3', 'Gym')]);
    await b.sync(cloud);
    // A 再同步:旧原文 {r1,r2} 当基线会把 B 加回来的 r2 当成「A 这边删了」再删一次
    await a.sync(cloud);
    for (const d of [a, b]) { await d.sync(cloud); d.use(); expect(rowNames(d.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review', 'r3:Gym']); }
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist', 'r2:Review', 'r3:Gym']);
  });

  it('after an unacknowledged upload, undoing the change locally is not mistaken for "untouched" and overwritten by the cloud', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    const original = CAL([['r1', 'Dentist'], ['r2', 'Review']]);
    writeFileSync(a.calendar, original);
    await a.enroll(cloud); await a.sync(cloud);
    a.use(); a.editCalendar((rows) => rows.filter((r) => r.id !== 'r2'));
    failNextCalendarPut(cloud, true); // 删除上了云,回执丢了
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/);
    writeFileSync(a.calendar, original); // 撤销删除:本机又回到上次同步一致时的样子(和旧影子哈希一样)
    await a.sync(cloud);
    a.use();
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review']);
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist', 'r2:Review']);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist', 'r2:Review']);
  });

  it('an upload that never reached the server keeps the old baseline, so a deleted row does not come back', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
    writeFileSync(b.calendar, readFileSync(a.calendar, 'utf8'));
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    a.use(); a.editCalendar((rows) => rows.filter((r) => r.id !== 'r2'));
    failNextCalendarPut(cloud, false); // 网络抖了一下,请求没到服务端
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/);
    b.use(); b.editCalendar((rows) => [...rows, row('r3', 'Gym')]); await b.sync(cloud); // 期间 B 加了一条
    for (const d of [a, b, a]) await d.sync(cloud);
    for (const d of [a, b]) { d.use(); expect(rowNames(d.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r3:Gym']); }
  });

  it('an upload still queued on the server when the next sync runs cannot later overwrite a local undo', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    const original = CAL([['r1', 'Dentist'], ['r2', 'Review']]);
    writeFileSync(a.calendar, original);
    await a.enroll(cloud); await a.sync(cloud);
    a.use(); a.editCalendar((rows) => rows.filter((r) => r.id !== 'r2'));
    const land = failNextCalendarPut(cloud, false); // 连接断了,请求还在服务端排着
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/);
    writeFileSync(a.calendar, original); // 撤销删除
    await a.sync(cloud); // 云端 seq 还没动
    await land(); // 那次删除迟到落下
    await a.sync(cloud); await a.sync(cloud);
    a.use();
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review']);
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist', 'r2:Review']);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist', 'r2:Review']);
  });

  it('waits for the desktop\'s write lock on the vault calendar instead of writing under it', async () => {
    const [a] = two();
    a.use();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    await mirrorLegacyHuman(); // 搬家:human/ 里有了一份,基线记下
    writeFileSync(join(humanDir(), 'CALENDAR.db'), CAL([['r1', 'Dentist'], ['r2', 'From the cloud']])); // 同步拉下来一条新的
    let mirrored: Promise<unknown> | undefined;
    await withDbLock(a.calendar, async () => { // 桌面的比对交换写:读 → 比对 → 写,整段拿着这把锁
      mirrored = mirrorLegacyHuman();
      await new Promise((r) => setTimeout(r, 150));
      expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist']); // 持锁期间镜像没动库里那份
      a.editCalendar((rows) => [...rows, row('r3', 'Typed in the calendar')]);
    });
    await mirrored;
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist', 'r2:From the cloud', 'r3:Typed in the calendar']);
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:From the cloud', 'r3:Typed in the calendar']);
  });

  it('after upgrading, both devices editing USER.md before their first sync still merge line by line, not as a union', async () => {
    const cloud = fakeCloud(['human']); // 老服务端:只有 USER.md 在同步,和升级前一样
    const [a, b] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin\nLikes: tea\nGoal: ship');
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    for (const d of [a, b]) { // 升级前的引擎写的影子只有哈希、没有原文
      const f = readdirSync(d.home).find((n) => n.startsWith('.cloudsync-'))!;
      const state = JSON.parse(readFileSync(join(d.home, f), 'utf8'));
      delete state.files['USER.md'].base;
      writeFileSync(join(d.home, f), JSON.stringify(state));
    }
    for (const d of [a, b]) { d.use(); await mirrorLegacyHuman(); } // 升级后第一次启动
    // 在设置里改画像:保存路由写完 MEMORY.md 当场镜像一遍,第一次同步前 USER.md 就已经变了
    await a.editMemory((s) => s.replace('Name: Lin', 'Name: Lin Xia')); await mirrorLegacyHuman();
    await b.editMemory((s) => s.replace('Goal: ship', 'Goal: ship the app')); await mirrorLegacyHuman();
    for (const d of [a, b, a, b, a]) await d.sync(cloud);
    for (const d of [a, b]) { d.use(); expect(d.human('MEMORY.md')).toBe('Name: Lin Xia\nLikes: tea\nGoal: ship the app'); }
  });

  it('a corrupt vault Calendar.db is not copied into human/, where it would take the default calendar down with it', async () => {
    const [a] = two();
    a.use();
    writeFileSync(a.calendar, '{broken');
    await mirrorLegacyHuman();
    expect(existsSync(join(humanDir(), 'CALENDAR.db'))).toBe(false);
    expect(readFileSync(a.calendar, 'utf8')).toBe('{broken');
  });

  it('a corrupt human/CALENDAR.db never overwrites the vault calendar', async () => {
    const [a] = two();
    a.use();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    await mirrorLegacyHuman();
    writeFileSync(join(humanDir(), 'CALENDAR.db'), '{ half written');
    expect((await mirrorLegacyHuman()).conflicts).toBe(1);
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist']);
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']);
    expect(a.conflictCopies()).toHaveLength(1); // 坏的那份留着
  });

  it('the account switch alone puts human/ in the cloud, even when the default agent was turned off on its own earlier', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    a.use();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    const scope = agentSyncScope(cloud, 'u')!;
    await saveAgent({ slug: DEFAULT_AGENT_SLUG, name: 'Default', systemPrompt: 'fixture' });
    setAgentSyncPermission(DEFAULT_AGENT_SLUG, scope, false); // 09-20 那台的样子:默认 Agent 单独关过,没有一个 Agent 共享记忆
    await a.sync(cloud);
    expect(cloudText(cloud, '__human__', 'CALENDAR.db')).toBeUndefined(); // 总闸没点过:照旧不传
    setAgentSyncDefault(scope, true);
    await a.sync(cloud);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist']);
    setAgentSyncDefault(scope, false);
    a.editCalendar((rows) => [...rows, row('r2', 'Gym')]);
    await a.sync(cloud);
    expect(rowNames(cloudText(cloud, '__human__', 'CALENDAR.db')!)).toEqual(['r1:Dentist']); // 总闸关了就不再推
  });

  it('turning the account switch off cancels an upload of human/ that only it allowed, not just marks it failed afterwards', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    a.use();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    const scope = agentSyncScope(cloud, 'u')!;
    await saveAgent({ slug: DEFAULT_AGENT_SLUG, name: 'Default', systemPrompt: 'fixture' });
    // 每个 Agent 都单独关着 = 只有总闸同意:没有哪个 Agent 的同意信号能顺带取消这一轮
    for (const ag of await listAgents()) setAgentSyncPermission(ag.slug, scope, false);
    setAgentSyncDefault(scope, true);
    const put = cloud.putFile.bind(cloud);
    let seen: AbortSignal | undefined;
    cloud.putFile = async (...args: Parameters<typeof put>) => {
      if (args[1] === '__human__' && !seen) { seen = args[4]?.signal; setAgentSyncDefault(scope, false); } // 上传在途时用户关掉总闸
      return put(...args);
    };
    await runAgentFilesSync(cloud, 'u');
    expect(seen?.aborted).toBe(true);
  });

  it('against a server without the human slot it only mirrors locally and never writes __human__', async () => {
    const cloud = fakeCloud(['human']);
    const [a] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin');
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    await a.enroll(cloud); await a.sync(cloud);
    expect([...cloud._rows.keys()].some((k) => k.startsWith('__human__'))).toBe(false);
    a.use();
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']); // 默认日历照样搬进 human/(只复制,库里那份不动)
    expect(existsSync(a.calendar)).toBe(true);
  });

  it('stops mirroring USER.md only when the server says no old client uses it, and resumes with a three-way merge', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    writeFileSync(join(a.home, 'USER.md'), 'Name: Lin\nLikes: tea\nCity: Hangzhou\n');
    await a.enroll(cloud);
    await a.sync(cloud); // 服务端没回答 = 不知道:照旧镜像
    expect(a.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\nCity: Hangzhou\n');

    cloud.legacy = []; // 30 天里没见过旧版桌面、账户中心、Echo
    await a.editMemory((s) => `${s}Goal: ship\n`);
    await a.sync(cloud);
    expect(readFileSync(join(a.home, 'USER.md'), 'utf8')).toBe('Name: Lin\nLikes: tea\nCity: Hangzhou\n'); // 停着:旧位置是不再更新的快照
    expect(cloudText(cloud, '__user__', 'USER.md')).toBe('Name: Lin\nLikes: tea\nCity: Hangzhou\n');
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toBe('Name: Lin\nLikes: tea\nCity: Hangzhou\nGoal: ship\n');
    a.use(); await mirrorLegacyHuman(); // 启动 / 改画像这些不经过同步的镜像也认上次的回答
    expect(readFileSync(join(a.home, 'USER.md'), 'utf8')).toBe('Name: Lin\nLikes: tea\nCity: Hangzhou\n');

    // 一台旧版设备又出现,改了云端 USER.md;服务端看到了它
    const base = cloud._rows.get('__user__\0USER.md');
    await cloud.putFile('u', '__user__', 'USER.md', { content: 'Name: Lin Xia\nLikes: tea\nCity: Hangzhou\n', isBinary: false, size: 0, mtimeMs: Date.now(), baseSeq: base.seq });
    cloud.legacy = ['user-md'];
    await a.sync(cloud); // 拉下旧设备的改动,镜像恢复:拿停之前的基线三方合并,两边的改动都在
    const merged = 'Name: Lin Xia\nLikes: tea\nCity: Hangzhou\nGoal: ship\n';
    expect(a.human('MEMORY.md')).toBe(merged);
    expect(readFileSync(join(a.home, 'USER.md'), 'utf8')).toBe(merged);
    await a.sync(cloud);
    expect(cloudText(cloud, '__user__', 'USER.md')).toBe(merged); // 旧设备下次同步就拿到新的
    expect(a.conflictCopies()).toEqual([]);

    cloud.legacy = undefined; // 服务端不再回答(回滚到老版本 / 查失败):照旧镜像
    await a.editMemory((s) => `${s}Tz: +8\n`);
    await a.sync(cloud);
    expect(readFileSync(join(a.home, 'USER.md'), 'utf8')).toBe(`${merged}Tz: +8\n`);
  });

  it('an agent\'s calendar travels with the agent: SCHEDULE.db is renamed, rows from two devices merge, auto entries run only where scheduled', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const [a, b] = two();
    const sched = (rows: Array<[string, string]>) => `${JSON.stringify({ version: 1, name: 'Shared Schedule', columns: [{ id: 'name', name: 'Name', type: 'text' }, { id: 'date', name: 'Date', type: 'calendarDate' }, { id: 'repeat', name: 'Repeat', type: 'text' }, { id: 'auto', name: 'Auto', type: 'checkbox' }, { id: 'prompt', name: 'Prompt', type: 'text' }], rows: rows.map(([id, name]) => ({ id, cells: { name, date: '2026-10-20T09:00', repeat: '1d', auto: true, prompt: name } })) }, null, 2)}\n`;
    // 升级前两台都有这个 Agent,各自一份本机日程(2.13.4 不同步它)
    for (const [d, rows] of [[a, [['s-a1', 'Brief A']]], [b, [['s-b1', 'Brief B']]]] as const) {
      await d.enroll(cloud);
      await saveAgent({ slug: 'shared', name: 'Shared', systemPrompt: 'fixture', cloudSync: true });
      setAgentSyncPermission('shared', agentSyncScope(cloud, 'u')!, true, false);
      writeFileSync(join(d.home, 'agents', 'shared', 'SCHEDULE.db'), sched(rows as any));
    }
    await a.sync(cloud);
    await b.sync(cloud); // B 改名后第一次见到云端那份:按行并集,不整份二选一
    await a.sync(cloud);
    for (const d of [a, b]) {
      d.use();
      expect(existsSync(join(d.home, 'agents', 'shared', 'SCHEDULE.db'))).toBe(false);
      expect(entriesOf((await loadSchedule('shared'))!).map((e) => `${e.id}@${e.device}`).sort()).toEqual(['s-a1@a', 's-b1@b']);
      expect(readdirSync(join(d.home, 'agents', 'shared')).filter((f) => f.startsWith('CALENDAR (conflict'))).toEqual([]); // config 的副本是两台各自建 Agent 的夹具痕迹
    }

    // 断网各加一条,再同步:两条都在,归属各是新建它的那台
    for (const d of [a, b]) {
      d.use();
      const v = validateEntryInput({ name: `Note ${d === a ? 'A' : 'B'}`, date: '2026-10-21' });
      expect((await upsertEntry('shared', (v as any).value)).ok).toBe(true);
    }
    await a.sync(cloud); await b.sync(cloud); await a.sync(cloud);
    a.use(); const onA = entriesOf((await loadSchedule('shared'))!);
    b.use(); const onB = entriesOf((await loadSchedule('shared'))!);
    expect(onA.map((e) => `${e.name}@${e.device}`).sort()).toEqual(['Brief A@a', 'Brief B@b', 'Note A@a', 'Note B@b']);
    expect(onB.map((e) => e.id).sort()).toEqual(onA.map((e) => e.id).sort());
    expect(JSON.parse(cloudText(cloud, 'shared', 'CALENDAR.db')!).rows).toHaveLength(4);

    // 到点:两台都看得见两条自动条目,但各只跑自己排的那条(上云前就是这样)
    const nine = new Date(2026, 9, 22, 9, 30);
    a.use(); expect(dueHere(onA, nine).map((e) => e.name)).toEqual(['Brief A']);
    b.use(); expect(dueHere(onB, nine).map((e) => e.name)).toEqual(['Brief B']);
  });

  it('against a server that does not know agent-calendar it neither pushes nor shadows the agent calendar, then catches up', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    await a.enroll(cloud);
    const v = validateEntryInput({ name: 'Plan', date: '2026-10-21' });
    a.use(); expect((await upsertEntry('agent-a', (v as any).value)).ok).toBe(true);
    await a.sync(cloud);
    expect(cloud._rows.has('agent-a\0CALENDAR.db')).toBe(false);
    const shadow = readdirSync(join(a.home, 'agents', 'agent-a')).find((f) => f.startsWith('.cloudsync-') && f !== '.cloudsync-accounts.json')!;
    expect(Object.keys(JSON.parse(readFileSync(join(a.home, 'agents', 'agent-a', shadow), 'utf8')).files)).not.toContain('CALENDAR.db');
    const upgraded = Object.assign(cloud, { getManifest: async () => Object.assign(await fakeCloud().getManifest.call(cloud), { paths: ['human', 'human-folder', 'agent-calendar'] }) });
    await a.sync(upgraded);
    expect(entriesOf(JSON.parse(cloudText(cloud, 'agent-a', 'CALENDAR.db')!)).map((e) => e.name)).toEqual(['Plan']);
  });

  it('a schedule write waits for the agent folder lock the sync commits under, instead of writing beside it', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const [a] = two();
    await a.enroll(cloud);
    const lock = join(a.home, 'agents', 'agent-a', '.memory.lock');
    writeFileSync(lock, JSON.stringify({ pid: 0, createdAt: Date.now() })); // 别的写入方(同步落盘)正拿着锁
    let done = false;
    const v = validateEntryInput({ name: 'Plan', date: '2026-10-21' });
    a.use(); const pending = upsertEntry('agent-a', (v as any).value).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 150));
    expect(done).toBe(false);
    expect(existsSync(join(a.home, 'agents', 'agent-a', 'CALENDAR.db'))).toBe(false);
    rmSync(lock);
    expect((await pending).ok).toBe(true);
    expect(entriesOf((await loadSchedule('agent-a'))!).map((e) => e.name)).toEqual(['Plan']);
  });

  it('a first new device on an account last used by an old desktop still imports USER.md before any pause', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    // 旧版桌面 40 天前最后一次同步:云端只有 __user__/USER.md,没有 human/
    await cloud.putFile('u', '__user__', 'USER.md', { content: 'Name: Lin\nLikes: tea\n', isBinary: false, size: 0, mtimeMs: 1, baseSeq: 0 });
    cloud.legacy = []; // 服务端:30 天里没见过旧客户端
    const [a] = two();
    await a.enroll(cloud);
    await a.sync(cloud);
    expect(a.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\n'); // 云端还没有 human/ 时不停:先搬进来
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toBe('Name: Lin\nLikes: tea\n');
    expect(cloudText(cloud, '__human__', '.layout')).toBe('2\n');
  });

  it('an auto entry fired on its own device is not run again after another device edited the same row', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const [a, b] = two();
    for (const d of [a, b]) {
      await d.enroll(cloud);
      await saveAgent({ slug: 'shared', name: 'Shared', systemPrompt: 'fixture', cloudSync: true });
      setAgentSyncPermission('shared', agentSyncScope(cloud, 'u')!, true, false);
    }
    a.use();
    const v = validateEntryInput({ name: 'Brief', date: '2026-10-20T09:00', repeat: '1d', auto: true, prompt: 'brief' });
    const created = await upsertEntry('shared', (v as any).value);
    const id = (created as any).entry.id as string;
    await a.sync(cloud); await b.sync(cloud);
    const nine = new Date(2026, 9, 22, 9, 30);
    a.use(); await markEntryFired('shared', id, nine); // A 到点跑了这一次
    b.use(); // B 断网时拿旧的那份改了描述,先推上去
    const edit = validateEntryInput({ name: 'Brief', date: '2026-10-20T09:00', repeat: '1d', auto: true, prompt: 'brief', description: 'from B' });
    expect((await upsertEntry('shared', (edit as any).value, id)).ok).toBe(true);
    await b.sync(cloud);
    await a.sync(cloud); // 同一行两边都改了:整行取 B 的,lastRun 不能跟着回到空
    a.use(); const onA = entriesOf((await loadSchedule('shared'))!);
    expect(onA.find((e) => e.id === id)!.lastRun).toBe(nine.toISOString());
    expect(dueHere(onA, new Date(2026, 9, 22, 9, 35))).toEqual([]);
  });

  it('a USER.md download that failed on the first sync is still imported later, even with the mirror paused', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    await cloud.putFile('u', '__user__', 'USER.md', { content: 'Name: Lin\nLikes: tea\n', isBinary: false, size: 0, mtimeMs: 1, baseSeq: 0 });
    cloud.legacy = [];
    const [a] = two();
    await a.enroll(cloud);
    const get = cloud.getFile.bind(cloud);
    cloud.getFile = async (...args: Parameters<typeof get>) => { if (args[1] === '__user__') { cloud.getFile = get; throw new Error('socket hang up'); } return get(...args); };
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/); // 第一次没拉成:human/ 先带着空模板上云、写了搬家标记
    expect(cloudText(cloud, '__human__', '.layout')).toBe('2\n');
    await a.sync(cloud); // 这次拉到了:旧位置变了,停着也并进 human/
    expect(a.human('MEMORY.md')).toBe('Name: Lin\nLikes: tea\n');
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).toBe('Name: Lin\nLikes: tea\n');
  });

  it('an agent calendar upload the cloud took but never acknowledged does not make the next merge delete a row another device restored', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const [a, b] = two();
    for (const d of [a, b]) {
      await d.enroll(cloud);
      await saveAgent({ slug: 'shared', name: 'Shared', systemPrompt: 'fixture', cloudSync: true });
      setAgentSyncPermission('shared', agentSyncScope(cloud, 'u')!, true, false);
    }
    a.use();
    for (const name of ['One', 'Two']) await upsertEntry('shared', (validateEntryInput({ name, date: '2026-10-21' }) as any).value);
    await a.sync(cloud); await b.sync(cloud);
    a.use(); const two_ = entriesOf((await loadSchedule('shared'))!).find((e) => e.name === 'Two')!;
    await removeEntry('shared', two_.id);
    // 推 CALENDAR.db 时云端收下了,回执在路上丢了
    const put = cloud.putFile.bind(cloud);
    cloud.putFile = async (...args: Parameters<typeof put>) => { if (args[1] === 'shared' && args[2] === 'CALENDAR.db') { cloud.putFile = put; await put(...args); throw new Error('socket hang up'); } return put(...args); };
    a.use(); expect((await runAgentFilesSync(cloud, 'u')).error).toMatch(/socket hang up/);
    // B 收到删除,又把那一行原样加回来,另加一条
    await b.sync(cloud);
    b.use();
    expect(JSON.parse(cloudText(cloud, 'shared', 'CALENDAR.db')!).rows).toHaveLength(1);
    const onB = (await loadSchedule('shared'))!;
    const same = { id: two_.id, cells: { name: 'Two', date: '2026-10-21', repeat: '', auto: false, prompt: '', description: '', todo: false, lastRun: '', device: 'a' } };
    await saveSchedule('shared', { ...onB, rows: [...onB.rows, same] });
    await upsertEntry('shared', (validateEntryInput({ name: 'Three', date: '2026-10-22' }) as any).value);
    await b.sync(cloud);
    await a.sync(cloud); // 拿旧基线合并会把 B 加回来的那行当成「A 这边删了」再删一次
    for (const d of [a, b]) { await d.sync(cloud); d.use(); expect(entriesOf((await loadSchedule('shared'))!).map((e) => e.name).sort()).toEqual(['One', 'Three', 'Two']); }
  });
});

// 10-28 用户报「本地删除被云端覆盖」时查的 human/ 那半:整份删 HUMAN / SOUL / AGENT.md 会传到云端;
// MEMORY.md、CALENDAR.db 由旧位置(USER.md、笔记库 Calendar.db)镜像重建 —— 设计如此(整份删除不跨镜像传),不是云端盖回来。
describe('human/ deletes (10-28)', () => {
  it('whole-file deletes: three docs stay deleted, the two mirrored files are rebuilt locally', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const a = device('a'); await a.enroll(cloud);
    mkdirSync(join(a.home, 'human'), { recursive: true });
    for (const f of ['HUMAN.md', 'SOUL.md', 'AGENT.md']) writeFileSync(join(a.home, 'human', f), `${f} body\n`);
    writeFileSync(a.calendar, CAL([['r1', 'one']]));
    await a.editMemory(() => '- likes tea\n');
    await a.sync(cloud); await a.sync(cloud);
    const after: Record<string, boolean> = {};
    for (const f of ['HUMAN.md', 'SOUL.md', 'AGENT.md', 'MEMORY.md', 'CALENDAR.db']) {
      const p = join(a.home, 'human', f);
      expect(existsSync(p)).toBe(true);
      rmSync(p); await a.sync(cloud);
      after[f] = existsSync(p);
    }
    expect(after).toEqual({ 'HUMAN.md': false, 'SOUL.md': false, 'AGENT.md': false, 'MEMORY.md': true, 'CALENDAR.db': true });
    for (const f of ['HUMAN.md', 'SOUL.md', 'AGENT.md']) expect(cloud._rows.get(`__human__\0${f}`)?.deleted).toBe(true);
    rmSync(a.root, { recursive: true, force: true });
  });

  it('a line deleted on one device stays deleted on both, in human/, USER.md and the cloud', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const a = device('a'); await a.enroll(cloud);
    await a.editMemory(() => '- likes tea\n- lives in Hangzhou\n- plays piano\n');
    await a.sync(cloud); await a.sync(cloud);
    const b = device('b'); await b.enroll(cloud); await b.sync(cloud); await b.sync(cloud);
    expect(b.human('MEMORY.md')).toContain('Hangzhou');
    a.use(); await a.editMemory((s) => s.replace('- lives in Hangzhou\n', ''));
    for (let i = 0; i < 3; i++) { await a.sync(cloud); await b.sync(cloud); }
    for (const d of [a, b]) {
      expect(d.human('MEMORY.md')).not.toContain('Hangzhou');
      expect(readFileSync(join(d.home, 'USER.md'), 'utf8')).not.toContain('Hangzhou');
    }
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).not.toContain('Hangzhou');
    expect(cloudText(cloud, '__user__', 'USER.md')).not.toContain('Hangzhou');
    rmSync(a.root, { recursive: true, force: true }); rmSync(b.root, { recursive: true, force: true });
  });
});

// 10-29 画像写入:两台各往画像里记一条,按行三方合并合不拢 —— 条目行按集合合,不出冲突副本;正文两边都改了照旧出副本
describe('human/SOUL.md (the portrait) on two devices', () => {
  const START = '# Lin\n\nShe wrote this.\n\n## Recently learned\n\n- one\n';
  const entries = (t: string) => t.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)).sort();
  async function editSoul(d: ReturnType<typeof device>, next: (s: string) => string) {
    d.use();
    const doc = await readHuman({ kind: 'human', file: 'SOUL.md' });
    await writeHuman({ kind: 'human', file: 'SOUL.md' }, { content: next(doc.content), summary: 'Edit', expectedVersion: doc.version }, 'user');
  }
  async function pair() {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    await a.enroll(cloud); await editSoul(a, () => START); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    expect(b.human('SOUL.md')).toBe(START);
    return { cloud, a, b };
  }
  const settle = async (cloud: any, a: any, b: any) => { await a.sync(cloud); await b.sync(cloud); await a.sync(cloud); await b.sync(cloud); };

  it('each device adds an entry offline: both stay and no conflict copy appears', async () => {
    const { cloud, a, b } = await pair();
    await editSoul(a, (s) => `${s}- from a\n`);
    await editSoul(b, (s) => `${s}- from b\n`);
    await settle(cloud, a, b);
    for (const d of [a, b]) {
      expect(entries(d.human('SOUL.md'))).toEqual(['from a', 'from b', 'one']);
      expect(d.human('SOUL.md')).toContain('She wrote this.');
      expect(d.conflictCopies()).toEqual([]);
    }
    expect(a.human('SOUL.md')).toBe(b.human('SOUL.md'));
  });

  it('one device deletes an entry while the other adds one', async () => {
    const { cloud, a, b } = await pair();
    await editSoul(a, (s) => s.replace('- one\n', '- two\n- three\n').replace('- two\n', ''));
    await a.sync(cloud); await b.sync(cloud);
    await editSoul(a, (s) => s.replace('- three\n', ''));
    await editSoul(b, (s) => `${s}- four\n`);
    await settle(cloud, a, b);
    for (const d of [a, b]) { expect(entries(d.human('SOUL.md'))).toEqual(['four']); expect(d.conflictCopies()).toEqual([]); }
  });

  it('both devices rewrite the same paragraph: one version wins and the other is kept as a conflict copy, as before', async () => {
    const { cloud, a, b } = await pair();
    await editSoul(a, (s) => s.replace('She wrote this.', 'She wrote this on A.'));
    await editSoul(b, (s) => s.replace('She wrote this.', 'She wrote this on B.'));
    await settle(cloud, a, b);
    expect(a.human('SOUL.md')).toBe(b.human('SOUL.md'));
    expect(a.human('SOUL.md')).toContain('She wrote this on A.');
    expect(b.conflictCopies()).toHaveLength(1);
  });
});


// 12-08:镜像记录 human/.legacy-mirror.json 在、但读不懂时,这一轮整个不镜像、不写回。原来当成「还没有」:按第一次见面取并集,
// 把旧位置删掉的行从 human/ 并回来,再用新记录盖掉坏的那份。负对照(换回旧的 humanFolder.ts)这几条都红在「删掉的行又回来了」。
describe('human/ mirror record unreadable (12-08)', () => {
  const RECORD = '.legacy-mirror.json';
  type Damage = 'truncated JSON' | 'zero bytes' | 'not valid UTF-8' | 'an array' | 'a non-string baseline' | 'a directory (read fails)';
  const damages: Damage[] = ['truncated JSON', 'zero bytes', 'not valid UTF-8', 'an array', 'a non-string baseline', 'a directory (read fails)'];
  const damage = (path: string, kind: Damage): void => {
    const good = readFileSync(path, 'utf8');
    if (kind === 'a directory (read fails)') { rmSync(path); mkdirSync(path); return; }
    // 坏字节落在基线字符串里:宽松解码换成 U+FFFD 后 JSON 照样解析得出
    if (kind === 'not valid UTF-8') { const at = good.indexOf('Hangzhou'); writeFileSync(path, Buffer.concat([Buffer.from(good.slice(0, at)), Buffer.from([0xff]), Buffer.from(good.slice(at + 1))])); return; }
    writeFileSync(path, kind === 'truncated JSON' ? good.slice(0, Math.floor(good.length / 2))
      : kind === 'zero bytes' ? ''
      : kind === 'an array' ? JSON.stringify([good])
      : JSON.stringify({ ...JSON.parse(good), 'USER.md': 42 }));
  };
  const restore = (path: string, good: string): void => { rmSync(path, { recursive: true, force: true }); writeFileSync(path, good); };
  /** 文件现在的样子:目录记成 <dir>,不存在记成 <missing>。 */
  const snap = (path: string): string => { if (!existsSync(path)) return '<missing>'; try { return readFileSync(path, 'utf8'); } catch { return '<dir>'; } };

  it.each(damages)('a USER.md line deleted by an old client is not merged back when the record is %s', async (kind) => {
    const [a] = two(); a.use();
    writeFileSync(userMdFile(), '- likes tea\n- lives in Hangzhou\n- plays piano\n');
    await mirrorLegacyHuman(); // 基线:两边都是这三行
    const record = join(humanDir(), RECORD);
    expect(a.human('MEMORY.md')).toContain('Hangzhou');
    const good = readFileSync(record, 'utf8');
    expect(JSON.parse(good)['USER.md']).toContain('Hangzhou');

    writeFileSync(userMdFile(), '- likes tea\n- plays piano\n'); // 旧版客户端 / 账户中心删掉一行
    // 升级前的 USER.md 同步影子:只记哈希、等着回填原文。跳过的那一轮也不该动它
    const shadow = join(a.home, `.cloudsync-${'a'.repeat(64)}.json`);
    writeFileSync(shadow, JSON.stringify({ files: { 'USER.md': { seq: 1, hash: createHash('sha256').update(readFileSync(userMdFile())).digest('hex') } } }));
    damage(record, kind);
    const before = { user: snap(userMdFile()), memory: snap(join(humanDir(), 'MEMORY.md')), record: snap(record), shadow: snap(shadow) };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let results: unknown[] = []; let warned = false;
    try {
      results = [await mirrorLegacyHuman(), await mirrorLegacyHuman({ legacy: { families: [], seenAt: 1 } })]; // 启动 / 改画像那条路,和同步那条路
    } catch { /* 旧行为在「目录」那一种会在写记录时抛,但合并已经落盘了;下面照样看两边 */ } finally {
      warned = warn.mock.calls.some((c) => String(c[0]).includes('[human mirror] skipped')); warn.mockRestore();
    }
    // 先看数据(负对照红在这里):删掉的行没回来,两边和记录都没动
    expect(readFileSync(userMdFile(), 'utf8')).not.toContain('Hangzhou');
    expect({ user: snap(userMdFile()), memory: snap(join(humanDir(), 'MEMORY.md')), record: snap(record), shadow: snap(shadow) }).toEqual(before);
    expect(results).toEqual([{ conflicts: 0, skipped: true }, { conflicts: 0, skipped: true }]);
    expect(warned).toBe(true);

    // 记录读得出了:按原来的基线三方合并,删除传到 human/,而不是并回来
    restore(record, good);
    expect(await mirrorLegacyHuman()).toEqual({ conflicts: 0 });
    expect(a.human('MEMORY.md')).not.toContain('Hangzhou');
    expect(readFileSync(userMdFile(), 'utf8')).not.toContain('Hangzhou');
  });

  it('a calendar row deleted in the vault is not merged back when the record is unreadable', async () => {
    const [a] = two(); a.use();
    writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
    await mirrorLegacyHuman();
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r2:Review']);
    const record = join(humanDir(), RECORD);
    const good = readFileSync(record, 'utf8');

    a.editCalendar((rows) => rows.filter((r: any) => r.id !== 'r2'));
    writeFileSync(record, good.slice(0, 20));
    const before = { vault: readFileSync(a.calendar, 'utf8'), human: a.human('CALENDAR.db'), record: readFileSync(record, 'utf8') };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let result: unknown;
    try { result = await mirrorLegacyHuman(); } finally { warn.mockRestore(); }
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist']); // 负对照红在这里:r2 又回到库里的日历
    expect({ vault: readFileSync(a.calendar, 'utf8'), human: a.human('CALENDAR.db'), record: readFileSync(record, 'utf8') }).toEqual(before);
    expect(result).toEqual({ conflicts: 0, skipped: true });

    restore(record, good);
    await mirrorLegacyHuman();
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']);
    expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist']);
  });

  it('a record that does not exist yet still means first contact', async () => {
    const [a] = two(); a.use();
    writeFileSync(userMdFile(), '- likes tea\n');
    writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
    const r = await mirrorLegacyHuman();
    expect(r).toEqual({ conflicts: 0 });
    expect(existsSync(join(humanDir(), RECORD))).toBe(true);
    expect(a.human('MEMORY.md')).toContain('likes tea');
    expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']);
  });
});

// 12-09:同步影子(.cloudsync-<账号>.json)读不懂 = 这个槽这一轮整个跳过、不写回,和上面的镜像记录同一口径。原来当成空:没有基线就按第一次见面取并集,
// 别的设备删掉的行从这台并回来再推上云,坏的影子也被 persist() 盖掉。负对照(换回 main 的 agentFileSync.ts)红在「删掉的行又回到云端」。
describe('sync shadow unreadable (12-09)', () => {
  type Damage = 'truncated JSON' | 'zero bytes' | 'not valid UTF-8' | 'files is an array' | 'a hash that is not a SHA-256' | 'a directory (read fails)';
  const damages: Damage[] = ['truncated JSON', 'zero bytes', 'not valid UTF-8', 'files is an array', 'a hash that is not a SHA-256', 'a directory (read fails)'];
  const shadowIn = (dir: string): string => join(dir, readdirSync(dir).find((n) => /^\.cloudsync-[a-f0-9]{64}\.json$/.test(n))!);
  const damage = (path: string, kind: Damage): void => {
    const good = readFileSync(path, 'utf8');
    if (kind === 'a directory (read fails)') { rmSync(path); mkdirSync(path); return; }
    // 坏字节落在基线原文里:宽松解码换成 U+FFFD 后结构照样通过,只是基线和哈希对不上、按第一次见面合
    if (kind === 'not valid UTF-8') { const at = good.indexOf('two'); writeFileSync(path, Buffer.concat([Buffer.from(good.slice(0, at)), Buffer.from([0xff]), Buffer.from(good.slice(at + 1))])); return; }
    const value = JSON.parse(good);
    writeFileSync(path, kind === 'truncated JSON' ? good.slice(0, Math.floor(good.length / 2))
      : kind === 'zero bytes' ? ''
      : kind === 'files is an array' ? JSON.stringify({ files: Object.values(value.files) })
      : JSON.stringify({ files: Object.fromEntries(Object.entries(value.files).map(([k, e]: [string, any]) => [k, { ...e, hash: 'broken' }])) }));
  };
  const snap = (path: string): string => { if (!existsSync(path)) return '<missing>'; try { return readFileSync(path, 'utf8'); } catch { return '<dir>'; } };
  const restore = (path: string, good: string): void => { rmSync(path, { recursive: true, force: true }); writeFileSync(path, good); };
  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => { const w = vi.spyOn(console, 'warn').mockImplementation(() => {}); try { return await fn(); } finally { w.mockRestore(); } };
  /** 不走 d.sync():旧行为在「目录」那一种会报错,先看数据再看报错 */
  const syncRaw = async (d: ReturnType<typeof device>, cloud: AgentFilesBrain) => { d.use(); return quiet(() => runAgentFilesSync(cloud, 'u')); };

  it.each([
    ['human/', '__human__', 'AGENT.md'],
    ['USER.md', '__user__', 'USER.md'],
    ['agents/agent-a/', 'agent-a', 'HARNESS.md'],
  ])('%s skips a corrupt shadow without any writes, but syncs a missing shadow', async (slot, slug, file) => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    await a.enroll(cloud);
    await a.sync(cloud);
    const dir = slot === 'USER.md' ? a.home : join(a.home, slot);
    const shadow = join(dir, `.cloudsync-${agentSyncScope(cloud, 'u')}.json`);
    const broken = Buffer.from('{"files":');
    writeFileSync(join(dir, file), 'local edit\n');
    writeFileSync(shadow, broken);
    const put = vi.spyOn(cloud, 'putFile'), del = vi.spyOn(cloud, 'deleteFile');
    const result = await syncRaw(a, cloud);
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(readFileSync(shadow)).toEqual(broken);
    expect(result).toMatchObject({ ok: true, unreadable: [slot] });

    rmSync(shadow);
    expect((await a.sync(cloud)).unreadable).toBeUndefined();
    expect(cloudText(cloud, slug, file)).toBe('local edit\n');
    expect(JSON.parse(readFileSync(shadow, 'utf8')).files[file]).toBeDefined();
  });

  it.each(damages)('human/: a line deleted on another device is not merged back when the shadow is %s', async (kind) => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    await a.enroll(cloud); mkdirSync(join(a.home, 'human'), { recursive: true });
    writeFileSync(join(a.home, 'human', 'AGENT.md'), '- one\n- two\n- three\n');
    await a.sync(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    expect(b.human('AGENT.md')).toContain('two');
    writeFileSync(join(b.home, 'human', 'AGENT.md'), '- one\n- three\n'); await b.sync(cloud); // 另一台删了一行
    expect(cloudText(cloud, '__human__', 'AGENT.md')).toBe('- one\n- three\n');
    const shadow = shadowIn(join(a.home, 'human')), good = readFileSync(shadow, 'utf8');
    damage(shadow, kind);
    const before = { agentMd: a.human('AGENT.md'), shadow: snap(shadow) };
    const r = await syncRaw(a, cloud);
    expect(cloudText(cloud, '__human__', 'AGENT.md')).toBe('- one\n- three\n'); // 负对照红在这里:two 被并回来又推上云
    expect({ agentMd: a.human('AGENT.md'), shadow: snap(shadow) }).toEqual(before);
    expect(r.error ?? '').toBe('');
    expect(r.unreadable).toEqual(['human/']);
    // 影子读得出了:按原基线三方合并,删除传到这台
    restore(shadow, good);
    const after = await a.sync(cloud);
    expect(after.unreadable).toBeUndefined();
    expect(a.human('AGENT.md')).toBe('- one\n- three\n');
  });

  it('USER.md and human/ are held together: an unreadable USER.md shadow does not let human/ meet the cloud as a stranger and push a deleted line back', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    a.use(); writeFileSync(userMdFile(), '- one\n- two\n- three\n');
    await a.enroll(cloud); await a.sync(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud); await b.sync(cloud);
    b.use(); writeFileSync(userMdFile(), '- one\n- three\n'); await b.sync(cloud); await b.sync(cloud); // 另一台删了一行:两个云端槽都没了它
    expect(cloudText(cloud, '__user__', 'USER.md')).not.toContain('two');
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).not.toContain('two');
    const userShadow = shadowIn(a.home), humanShadow = shadowIn(join(a.home, 'human'));
    damage(userShadow, 'truncated JSON');
    rmSync(humanShadow); // 这台的 human/ 还没同步过:没有影子 = 第一次见面
    const before = { user: snap(userShadow), mem: a.human('MEMORY.md'), legacy: readFileSync(join(a.home, 'USER.md'), 'utf8') };
    const r = await syncRaw(a, cloud);
    expect(cloudText(cloud, '__human__', 'MEMORY.md')).not.toContain('two'); // 负对照(不成组按住)红在这里
    expect(cloudText(cloud, '__user__', 'USER.md')).not.toContain('two');
    expect({ user: snap(userShadow), mem: a.human('MEMORY.md'), legacy: readFileSync(join(a.home, 'USER.md'), 'utf8') }).toEqual(before);
    expect(existsSync(humanShadow)).toBe(false);
    expect(r.error ?? '').toBe('');
    expect(r.unreadable).toEqual(['USER.md']);
  });

  it('every shadow format older versions wrote is still readable', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    await a.enroll(cloud); mkdirSync(join(a.home, 'human'), { recursive: true });
    writeFileSync(join(a.home, 'human', 'AGENT.md'), '- one\n');
    await a.sync(cloud);
    const shadow = shadowIn(join(a.home, 'human')), h = createHash('sha256').update('- one\n').digest('hex');
    const formats = [
      { files: { 'AGENT.md': { lastCloudMtimeMs: 1 } }, lastSyncAt: 1 }, // 07 月:只记水位
      { files: { 'AGENT.md': { seq: 1, hash: h, size: 6, mtimeMs: 1, lastCloudMtimeMs: 1 } }, lastSyncAt: 1 }, // 09 月:seq + hash
      { files: { 'AGENT.md': { seq: 1, hash: h, lastCloudMtimeMs: 1, base: '- one\n', pending: { push: [h] } } } }, // 10-20 起:基线原文 + pending
      { files: { 'AGENT.md': { seq: 1, lastCloudMtimeMs: 1 }, 'WidgetData/x/data.db': { seq: 2, hash: null, pending: {} } } }, // 没有 hash 的行(老服务端的二进制行)
      { files: {} },
    ];
    for (const f of formats) {
      writeFileSync(shadow, JSON.stringify(f));
      const r = await syncRaw(a, cloud);
      expect(r.unreadable, JSON.stringify(f)).toBeUndefined();
    }
  });

  it('a skipped human/ does not create the layout marker in the cloud either', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    await a.enroll(cloud); mkdirSync(join(a.home, 'human'), { recursive: true });
    writeFileSync(join(a.home, 'human', 'AGENT.md'), '- one\n');
    await a.sync(cloud);
    cloud._rows.delete('__human__\0.layout');
    damage(shadowIn(join(a.home, 'human')), 'zero bytes');
    const r = await syncRaw(a, cloud);
    expect(r.unreadable).toEqual(['human/']);
    expect(cloud._rows.has('__human__\0.layout')).toBe(false);
  });

  it('USER.md: an unreadable shadow skips the USER.md slot instead of pushing a deleted line back to the cloud', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a, b] = two();
    a.use(); writeFileSync(userMdFile(), '- one\n- two\n- three\n');
    await a.enroll(cloud); await a.sync(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud); await b.sync(cloud);
    b.use(); writeFileSync(userMdFile(), '- one\n- three\n'); await b.sync(cloud); // 旧版客户端在另一台删了一行
    expect(cloudText(cloud, '__user__', 'USER.md')).not.toContain('two');
    const shadow = shadowIn(a.home);
    damage(shadow, 'truncated JSON');
    const before = snap(shadow);
    const r = await syncRaw(a, cloud);
    expect(cloudText(cloud, '__user__', 'USER.md')).not.toContain('two'); // 负对照红在这里
    expect(snap(shadow)).toBe(before);
    expect(r.error ?? '').toBe('');
    expect(r.unreadable).toEqual(['USER.md']);
  });

  // Agent 的普通文件没有基线时不取并集,而是整份出冲突副本、换成云端那份(旧行为红在本机那份被换掉、多出一份副本、坏影子被盖掉)
  it('an agent: an unreadable shadow skips the whole agent instead of meeting the cloud as a stranger (conflict copy, shadow overwritten)', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'agent-calendar']);
    const [a, b] = two();
    for (const d of [a, b]) {
      await d.enroll(cloud);
      await saveAgent({ slug: 'shared', name: 'Shared', systemPrompt: 'fixture', cloudSync: true });
      setAgentSyncPermission('shared', agentSyncScope(cloud, 'u')!, true, false);
    }
    a.use(); writeFileSync(join(agentSyncDir('shared'), 'HARNESS.md'), '- one\n- two\n- three\n');
    await a.sync(cloud); await b.sync(cloud);
    b.use(); writeFileSync(join(agentSyncDir('shared'), 'HARNESS.md'), '- one\n- three\n'); await b.sync(cloud);
    expect(cloudText(cloud, 'shared', 'HARNESS.md')).toBe('- one\n- three\n');
    a.use(); const shadow = shadowIn(agentSyncDir('shared'));
    damage(shadow, 'zero bytes');
    writeFileSync(join(agentSyncDir('shared'), 'SCHEDULE.db'), '{"version":2,"rows":[]}\n'); // 旧名的日程:跳过的这一轮也不改名
    const r = await syncRaw(a, cloud);
    a.use(); expect(existsSync(join(agentSyncDir('shared'), 'SCHEDULE.db'))).toBe(true);
    expect(existsSync(join(agentSyncDir('shared'), 'CALENDAR.db'))).toBe(false);
    expect(cloudText(cloud, 'shared', 'HARNESS.md')).toBe('- one\n- three\n');
    a.use(); expect(readFileSync(join(agentSyncDir('shared'), 'HARNESS.md'), 'utf8')).toBe('- one\n- two\n- three\n'); // 负对照红在这里
    expect(readdirSync(agentSyncDir('shared')).filter((f) => f.includes('(conflict'))).toEqual([]);
    expect(snap(shadow)).toBe('');
    expect(r.error ?? '').toBe('');
    expect(r.unreadable).toEqual(['agents/shared/']);
  });

  it('a skipped mirror shows in the sync result and in /agent/sync/status', async () => {
    const cloud = fakeCloud(['human', 'human-folder']);
    const [a] = two();
    a.use(); writeFileSync(userMdFile(), '- one\n');
    await a.enroll(cloud); await a.sync(cloud);
    writeFileSync(join(humanDir(), '.legacy-mirror.json'), '{"USER.md":');
    expect((await syncRaw(a, cloud)).unreadable).toEqual(['human/.legacy-mirror.json']); // 同步前后各镜像一遍,只记一次
    setSyncSources({ brain: { agentFiles: cloud } as any });
    try {
      const run = await quiet(() => syncNow('u'));
      expect(run.ok).toBe(true);
      expect(getSyncStatus('u').lastResult?.unreadable).toEqual(['human/.legacy-mirror.json']);
      writeFileSync(join(humanDir(), '.legacy-mirror.json'), '{}');
      await syncNow('u');
      expect(getSyncStatus('u').lastResult).not.toHaveProperty('unreadable');
    } finally { setSyncSources({ brain: null as any }); }
  });
});

// 卡三(12-09):human/ 交给新同步的 Human 库。交接翻 owner 位但不中止在途请求(§6.2 D1),发出了写云请求、影子没跟上的路径报成 uncertain;
// 交接之后镜像对库里的日历换规矩(§6.7):不补种、没有可验证的共同版本就不并,旧库那份留成原稿。
describe('card 3: handing human/ to the Human library (12-09)', () => {
  it('files kept in human/.legacy-held/ never reach the cloud: one engine round sends no request for them', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'human-widgets']);
    const a = device('held'); made.push(a);
    await a.enroll(cloud);
    mkdirSync(join(a.home, 'human', '.legacy-held'), { recursive: true });
    writeFileSync(join(a.home, 'human', '.legacy-held', 'Calendar-0123456789abcdef.db'), JSON.stringify(CAL([['r1', 'kept aside']])));
    writeFileSync(join(a.home, 'human', 'HUMAN.md'), '# Me\n');
    const sent: string[] = [];
    const put = cloud.putFile.bind(cloud), del = cloud.deleteFile.bind(cloud);
    cloud.putFile = async (...args: Parameters<typeof put>) => { sent.push(`put ${args[1]}/${args[2]}`); return put(...args); };
    cloud.deleteFile = async (...args: Parameters<typeof del>) => { sent.push(`delete ${args[1]}/${args[2]}`); return del(...args); };
    await a.sync(cloud);
    expect(sent.some((x) => x.includes('HUMAN.md')), JSON.stringify(sent)).toBe(true); // the round did upload human/
    expect(sent.filter((x) => x.includes('.legacy-held'))).toEqual([]);
    expect([...cloud._rows.keys()].filter((k) => k.includes('.legacy-held'))).toEqual([]);
  });
  const WIDGET = 'WidgetData/w_1/data.db';
  const WIDGET_KEY = `__human__\0${WIDGET}`;
  const WDB = (ids: string[]) => JSON.stringify({ version: 2, name: 'Ledger', columns: [{ id: 'n', name: 'n', type: 'text' }], rows: ids.map((id) => ({ id, cells: { n: id } })) });
  /** 一台同步过一份小组件数据,然后本机删了它:下一轮旧通道要发删除。deleteFile 卡在 gate 上,放行前不落云。 */
  async function deletingWidget() {
    const cloud = fakeCloud(['human', 'human-folder', 'widget-data']);
    const a = device('a'); made.push(a); await a.enroll(cloud);
    mkdirSync(join(a.home, 'human', 'WidgetData', 'w_1'), { recursive: true });
    writeFileSync(join(a.home, 'human', WIDGET), WDB(['x']));
    await a.sync(cloud);
    expect(cloud._rows.get(`__human__\0${WIDGET}`)?.deleted).toBe(false);
    rmSync(join(a.home, 'human', WIDGET));
    const scope = agentSyncScope(cloud, 'u')!;
    const shadowFile = join(a.home, 'human', `.cloudsync-${scope}.json`);
    let release!: () => void; let issued!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const started = new Promise<void>((r) => { issued = r; });
    const del = cloud.deleteFile.bind(cloud); let signal: AbortSignal | undefined; const calls: string[] = [];
    cloud.deleteFile = async (...args: Parameters<typeof del>) => { calls.push(`delete ${args[2]}`); signal = args[6]?.signal; issued(); await gate; return del(...args); };
    const put = cloud.putFile.bind(cloud);
    cloud.putFile = async (...args: Parameters<typeof put>) => { calls.push(`put ${args[2]}`); return put(...args); };
    return { cloud, a, scope, shadowFile, release, started, calls, signal: () => signal };
  }

  it.each(['tombstone', 'absent row'])('a delete accepted just before a crash is pending after restart and settles on %s', async (remote) => {
    const t = await deletingWidget();
    const round = runAgentFilesSync(t.cloud, 'u', {
      assertActive() { if (t.cloud._rows.get(WIDGET_KEY)?.deleted) throw new Error('crash after delete'); },
    });
    await t.started;
    const inFlight = readFileSync(t.shadowFile);
    t.release();
    expect((await round).error).toContain('crash after delete');
    expect(t.cloud._rows.get(WIDGET_KEY)?.deleted).toBe(true);
    expect((await drainHumanSync(t.scope, 0)).uncertain).toEqual([`human/${WIDGET}`]);

    vi.resetModules();
    const fresh = await import('../src/services/agentFileSync.js');
    const { parseSyncShadow, syncShadowVersionOf, humanShadowKeyUsed } = await import('../src/contracts/agentSyncShadow.js');
    expect((await fresh.drainHumanSync(t.scope, 0)).uncertain).toEqual([]);
    const bytes = readFileSync(t.shadowFile);
    expect(bytes).toEqual(inFlight);
    const parsed = parseSyncShadow(bytes);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(humanShadowKeyUsed(WIDGET, 'human')).toBe(true);
    expect(syncShadowVersionOf(parsed.files[WIDGET])).toMatchObject({ seq: 1, pending: true });

    // The manifest may omit the tombstone. Neither case should recreate either copy.
    if (remote === 'absent row') t.cloud._rows.delete(WIDGET_KEY);
    const afterDelete = t.cloud._rows.get(WIDGET_KEY);
    expect((await fresh.runAgentFilesSync(t.cloud, 'u')).ok).toBe(true);
    expect(JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET]).toBeUndefined();
    expect(existsSync(join(t.a.home, 'human', WIDGET))).toBe(false);
    expect(t.cloud._rows.get(WIDGET_KEY)).toEqual(afterDelete);
    expect(t.calls.filter((call) => call.endsWith(` ${WIDGET}`))).toEqual([`delete ${WIDGET}`]);
  });

  it.each([false, true])('an unacknowledged delete reconciles a live cloud file (edited=%s)', async (edited) => {
    const t = await deletingWidget();
    t.release();
    vi.spyOn(t.cloud, 'deleteFile').mockRejectedValueOnce(new Error('socket hang up'));
    expect((await runAgentFilesSync(t.cloud, 'u')).error).toContain('socket hang up');
    const entry = () => JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET];
    expect(entry().pending).toBeDefined();
    expect((await drainHumanSync(t.scope, 0)).uncertain).toEqual([`human/${WIDGET}`]);
    const old = t.cloud._rows.get(WIDGET_KEY);
    const content = WDB(['new']);
    if (edited) await t.cloud.putFile('u', '__human__', WIDGET, { ...old, baseSeq: old.seq, content });
    t.calls.length = 0;
    await t.a.sync(t.cloud);
    if (edited) {
      expect(t.a.human(WIDGET)).toBe(content);
      expect(entry()).toMatchObject({ seq: old.seq + 1 });
      expect(entry().pending).toBeUndefined();
      expect(t.calls).toEqual([]);
    } else {
      expect(existsSync(join(t.a.home, 'human', WIDGET))).toBe(false);
      expect(t.cloud._rows.get(WIDGET_KEY)?.deleted).toBe(true);
      expect(entry()).toBeUndefined();
      expect(t.calls).toEqual([`delete ${WIDGET}`]);
    }
    expect((await drainHumanSync(t.scope, 0)).uncertain).toEqual([]);
  });

  it('a tombstone settles a lost delete reply for handover without another write', async () => {
    const t = await deletingWidget();
    t.release();
    const del = t.cloud.deleteFile;
    vi.spyOn(t.cloud, 'deleteFile').mockImplementationOnce(async (...args) => {
      await del(...args);
      throw new Error('lost delete reply');
    });
    expect((await runAgentFilesSync(t.cloud, 'u')).error).toContain('lost delete reply');
    expect(t.cloud._rows.get(WIDGET_KEY)?.deleted).toBe(true);
    expect((await drainHumanSync(t.scope, 0)).uncertain).toEqual([`human/${WIDGET}`]);
    t.calls.length = 0;
    await t.a.sync(t.cloud);
    expect(t.calls).toEqual([]);
    expect(JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET]).toBeUndefined();
    expect((await drainHumanSync(t.scope, 0)).uncertain).toEqual([]);
  });

  it('drops a pending legacy shadow without a hash when both copies are absent', async () => {
    const t = await deletingWidget();
    t.release();
    t.cloud._rows.delete(WIDGET_KEY);
    const shadow = JSON.parse(readFileSync(t.shadowFile, 'utf8'));
    shadow.files[WIDGET] = { seq: 1, pending: {} };
    writeFileSync(t.shadowFile, JSON.stringify(shadow));
    expect((await t.a.sync(t.cloud)).unreadable).toBeUndefined();
    expect(t.calls).toEqual([]);
    expect(existsSync(join(t.a.home, 'human', WIDGET))).toBe(false);
    expect(JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET]).toBeUndefined();
  });

  it.each([false, true])('a rejected delete restores the previous shadow on a CAS conflict (prior pending=%s)', async (prior) => {
    const t = await deletingWidget();
    if (prior) {
      const shadow = JSON.parse(readFileSync(t.shadowFile, 'utf8'));
      shadow.files[WIDGET].pending = { push: ['a'.repeat(64)] };
      writeFileSync(t.shadowFile, JSON.stringify(shadow));
    }
    const before = readFileSync(t.shadowFile);
    const round = runAgentFilesSync(t.cloud, 'u');
    await t.started;
    const pending = JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET].pending;
    const old = t.cloud._rows.get(WIDGET_KEY);
    await t.cloud.putFile('u', '__human__', WIDGET, { ...old, baseSeq: old.seq, content: WDB(['new']) });
    t.release();
    expect((await round).ok).toBe(false);
    expect(pending).toBeDefined();
    expect(readFileSync(t.shadowFile)).toEqual(before);
  });

  it('the delete that lands after the owner bit flips is reported uncertain, not aborted, and nothing new is sent', async () => {
    const t = await deletingWidget();
    const round = runAgentFilesSync(t.cloud, 'u');
    await t.started;
    setContentSyncOwnership(t.scope, { human: true }, { abort: false });
    // 上限到了它还在路上:没等完,路径在里面
    expect(await drainHumanSync(t.scope, 20)).toEqual({ drained: false, uncertain: [`human/${WIDGET}`] });
    expect(t.signal()?.aborted).toBe(false); // 不中止:中止了服务端照样可能收下,结果反而不明
    const before = t.calls.length;
    t.release(); await round;
    expect(t.cloud._rows.get(`__human__\0${WIDGET}`)?.deleted).toBe(true); // 落了云
    expect(JSON.parse(readFileSync(t.shadowFile, 'utf8')).files[WIDGET]).toBeTruthy(); // 影子却还写着「有」
    expect(t.calls.slice(before)).toEqual([]); // 翻位之后一个新请求都没发
    // 等完了也照样报(落了云、影子没跟上);重试回同一批
    expect(await drainHumanSync(t.scope, 1000)).toEqual({ drained: true, uncertain: [`human/${WIDGET}`] });
    expect(await drainHumanSync(t.scope, 0)).toEqual({ drained: true, uncertain: [`human/${WIDGET}`] });
    // 交接之后的轮次不碰 human/
    await runAgentFilesSync(t.cloud, 'u');
    expect(t.calls.slice(before)).toEqual([]);
  });

  it('a delete that returns inside the wait is still uncertain: its shadow never caught up', async () => {
    const t = await deletingWidget();
    const round = runAgentFilesSync(t.cloud, 'u');
    await t.started;
    setContentSyncOwnership(t.scope, { human: true }, { abort: false });
    setTimeout(() => t.release(), 10);
    expect(await drainHumanSync(t.scope, 5000)).toEqual({ drained: true, uncertain: [`human/${WIDGET}`] });
    await round;
  });

  it('a path whose next round settles normally drops out; a round with no human writes reports nothing', async () => {
    const t = await deletingWidget();
    t.release();
    expect(await drainHumanSync(t.scope, 0)).toEqual({ drained: true, uncertain: [] });
    await runAgentFilesSync(t.cloud, 'u');
    expect(t.cloud._rows.get(`__human__\0${WIDGET}`)?.deleted).toBe(true);
    expect(await drainHumanSync(t.scope, 1000)).toEqual({ drained: true, uncertain: [] });
  });

  it('a no-op round keeps the path uncertain while the lost delete may still land', async () => {
    const t = await deletingWidget();
    t.release();
    // 第一次删除:服务端排着、回执丢了(这一刻还没落下)
    const del = t.cloud.deleteFile; let late: () => Promise<unknown> = async () => {};
    t.cloud.deleteFile = async (...args: Parameters<typeof del>) => { t.cloud.deleteFile = del; late = () => del(...args); throw new Error('socket hang up'); };
    await runAgentFilesSync(t.cloud, 'u');
    expect(await drainHumanSync(t.scope, 0)).toEqual({ drained: true, uncertain: [`human/${WIDGET}`] });
    // 本机恢复成原样:下一轮两边都没动,一个请求都不发 —— 不能因此当成对齐了
    writeFileSync(join(t.a.home, 'human', WIDGET), WDB(['x']));
    const before = t.calls.length;
    await runAgentFilesSync(t.cloud, 'u');
    expect(t.calls.slice(before)).toEqual([]);
    expect(await drainHumanSync(t.scope, 0)).toEqual({ drained: true, uncertain: [`human/${WIDGET}`] }); // 负对照红在这里
    await late();
    expect(t.cloud._rows.get(`__human__\0${WIDGET}`)?.deleted).toBe(true);
  });

  it('the old setter still aborts in-flight requests; only the handover keeps them', async () => {
    const t = await deletingWidget();
    const round = runAgentFilesSync(t.cloud, 'u');
    await t.started;
    setContentSyncOwnership(t.scope, { human: true });
    expect(t.signal()?.aborted).toBe(true);
    expect(contentSyncOwnership(t.scope).human).toBe(true);
    t.release(); await round;
  });

  describe('the mirror once human/ belongs to the Human library', () => {
    const held = (a: ReturnType<typeof device>) => { const dir = join(a.home, 'human', '.legacy-held'); return existsSync(dir) ? readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')) : []; };
    it('does not seed a missing human/CALENDAR.db from the vault (the new sync pulls it from the cloud)', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
      await markHumanLibrary();
      await mirrorLegacyHuman();
      expect(existsSync(join(a.home, 'human', 'CALENDAR.db'))).toBe(false);
      expect(rowNames(readFileSync(a.calendar, 'utf8'))).toEqual(['r1:Dentist']);
    });
    it('a swapped-in old vault holding a deleted row is not merged without a common version: the vault copy is held, human/ wins (D6)', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist'], ['r2', 'Review']]));
      await mirrorLegacyHuman();
      a.editCalendar((rows) => rows.filter((r: any) => r.id !== 'r2')); await mirrorLegacyHuman(); // r2 删掉,两边都没了
      expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']);
      await markHumanLibrary();
      // 换进一个别处来的旧库(新路径 = 查不到基线),里面还有 r2
      const old = join(a.root, 'OldVault'); mkdirSync(old); const oldCal = join(old, 'Calendar.db');
      const stale = CAL([['r1', 'Dentist'], ['r2', 'Review']]); writeFileSync(oldCal, stale);
      process.env.FORSION_DEFAULT_CALENDAR = oldCal;
      expect((await mirrorLegacyHuman()).conflicts).toBe(1);
      expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']); // 负对照红在这里:r2 回到 human/
      expect(readFileSync(oldCal, 'utf8')).toBe(a.human('CALENDAR.db')); // human → 旧库那一向照旧
      expect(held(a)).toEqual([stale]);
      // 同一份旧内容再出现一次:原稿不重复存
      writeFileSync(oldCal, stale); await mirrorLegacyHuman();
      expect(held(a)).toEqual([stale]);
    });
    it('with a verifiable common version a vault edit still comes in', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
      await mirrorLegacyHuman();
      await markHumanLibrary();
      a.editCalendar((rows) => [...rows, row('r3', 'Lunch')]);
      expect((await mirrorLegacyHuman()).conflicts).toBe(0);
      expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist', 'r3:Lunch']);
      expect(held(a)).toEqual([]);
    });
    it('a vault calendar replaced wholesale (the base is dropped) is not unioned in: held instead', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
      await mirrorLegacyHuman();
      await markHumanLibrary();
      const reseeded = CAL([['s1', 'Seed']], 'n2', 'd2'); writeFileSync(a.calendar, reseeded); // 删了又重新播种:行、列 id 全新
      await mirrorLegacyHuman();
      expect(rowNames(a.human('CALENDAR.db'))).toEqual(['r1:Dentist']);
      expect(held(a)).toEqual([reseeded]);
    });
    it('a mirror waiting for the vault calendar lock picks up a marker written meanwhile, and does not seed (Codex review)', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
      let mirrored: Promise<unknown> | undefined;
      await withDbLock(a.calendar, async () => {
        mirrored = mirrorLegacyHuman(); // 在等库里日历那把锁
        await new Promise((r) => setTimeout(r, 50));
        await markHumanLibrary(); // 交接这时候写了标记
      });
      await mirrored;
      expect(existsSync(join(a.home, 'human', 'CALENDAR.db'))).toBe(false); // 负对照红在这里:锁外读的标记是旧的,补种了
    });
    it('an unreadable marker still means the Human library rules', async () => {
      const [a] = two(); a.use();
      writeFileSync(a.calendar, CAL([['r1', 'Dentist']]));
      mkdirSync(join(a.home, 'human'), { recursive: true }); writeFileSync(join(a.home, 'human', '.human-library.json'), '{');
      await mirrorLegacyHuman();
      expect(existsSync(join(a.home, 'human', 'CALENDAR.db'))).toBe(false);
    });
  });
});

// Kept last: vi.resetModules() leaves the earlier module instance holding this test's in-memory path.
describe('cutover §C5: durable human write tickets (G1)', () => {
  const WDB = (ids: string[]) => JSON.stringify({ version: 2, name: 'Ledger', columns: [{ id: 'n', name: 'n', type: 'text' }], rows: ids.map((id) => ({ id, cells: { n: id } })) });
  // Cutover §C5 (G1): a first-time create has no shadow entry, so `pending` cannot mark it. Only the durable ticket survives a restart.
  it('a first-time create accepted just before a crash stays at risk after restart through its durable ticket', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'widget-data']);
    const a = device('ticket'); made.push(a); await a.enroll(cloud);
    await a.sync(cloud);
    const scope = agentSyncScope(cloud, 'u')!;
    const NEW = 'WidgetData/w_2/data.db', NEW_KEY = `__human__\0${NEW}`;
    mkdirSync(join(a.home, 'human', 'WidgetData', 'w_2'), { recursive: true });
    writeFileSync(join(a.home, 'human', NEW), WDB(['fresh']));
    const round = runAgentFilesSync(cloud, 'u', { assertActive() { if (cloud._rows.get(NEW_KEY)) throw new Error('crash after create'); } });
    expect((await round).error).toContain('crash after create');
    expect(cloud._rows.get(NEW_KEY)?.deleted).toBe(false);
    const shadowFile = join(a.home, 'human', `.cloudsync-${scope}.json`);
    expect(existsSync(shadowFile) ? JSON.parse(readFileSync(shadowFile, 'utf8')).files[NEW] : undefined).toBeUndefined(); // no shadow says anything about it

    vi.resetModules();
    const fresh = await import('../src/services/agentFileSync.js');
    const { collectHumanRisk } = await import('../src/services/humanHandover.js');
    const memory = (await fresh.drainHumanSync(scope, 0)).uncertain;
    expect(memory).toEqual([]); // the in-memory set is gone after the restart
    const risk = collectHumanRisk(scope, undefined, memory);
    expect(risk.map((t) => t.path)).toEqual([`human/${NEW}`]);
    expect(risk[0].sources).toEqual(['ticket']);

    // The next full round reconciles the path; the ticket settles and the risk list is empty again.
    a.use(); expect((await fresh.runAgentFilesSync(cloud, 'u')).error ?? '').toBe('');
    expect(collectHumanRisk(scope, undefined, (await fresh.drainHumanSync(scope, 0)).uncertain)).toEqual([]);
  });

  it('without a ticket trail after a legacy round, the handover risk widens to all of human/ instead of reading empty', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'widget-data']);
    const a = device('untracked'); made.push(a); await a.enroll(cloud);
    await a.sync(cloud);
    const scope = agentSyncScope(cloud, 'u')!;
    const { collectHumanRisk } = await import('../src/services/humanHandover.js');
    expect(collectHumanRisk(scope, undefined, [])).toEqual([]);
    rmSync(join(a.home, 'agents', `.human-write-tickets-${scope}.json`)); // as if only an older engine had run the rounds
    expect(collectHumanRisk(scope, undefined, [])).toEqual([{ path: 'human/', prefix: true, sources: ['untracked-history'] }]);
    // A first ticket-capable round that does not finish cleanly keeps the trail incomplete: still widened, never empty.
    const NEW = 'WidgetData/w_3/data.db';
    mkdirSync(join(a.home, 'human', 'WidgetData', 'w_3'), { recursive: true });
    writeFileSync(join(a.home, 'human', NEW), WDB(['x']));
    a.use(); expect((await runAgentFilesSync(cloud, 'u', { assertActive() { if (cloud._rows.get(`__human__\0${NEW}`)) throw new Error('aborted'); } })).error).toContain('aborted');
    expect(collectHumanRisk(scope, undefined, []).map((t) => t.path)).toEqual(['human/', `human/${NEW}`]);
    writeFileSync(join(a.home, 'agents', `.human-write-tickets-${scope}.json`), '{"version":1');
    expect(() => collectHumanRisk(scope, undefined, [])).toThrow(); // unreadable is not empty
  });

  it('a ledger that cannot be written does not skip the human/ pull; the trail stays incomplete (widened), never marked complete', async () => {
    const cloud = fakeCloud(['human', 'human-folder', 'widget-data']);
    const [a, b] = [device('ro-a'), device('ro-b')]; made.push(a, b);
    await a.enroll(cloud); await a.sync(cloud);
    await b.enroll(cloud); await b.sync(cloud);
    const scope = agentSyncScope(cloud, 'u')!;
    const ledger = join(a.home, 'agents', `.human-write-tickets-${scope}.json`);
    a.use(); rmSync(ledger); // only an older engine ran here: no ledger yet
    await b.editMemory((s) => `${s}\n- written on b while a cannot write its ledger`); await b.sync(cloud);
    chmodSync(join(a.home, 'agents'), 0o555); // agents/ readable but not writable: the ledger cannot be created
    try { await a.sync(cloud); } finally { chmodSync(join(a.home, 'agents'), 0o755); }
    expect(a.human('MEMORY.md')).toContain('written on b while a cannot write its ledger'); // the pull still happened
    expect(existsSync(ledger)).toBe(false); // nothing claimed a complete trail
    const { collectHumanRisk } = await import('../src/services/humanHandover.js');
    expect(collectHumanRisk(scope, undefined, [])).toEqual([{ path: 'human/', prefix: true, sources: ['untracked-history'] }]);
  });
});
