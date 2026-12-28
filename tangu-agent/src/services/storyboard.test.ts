/**
 * 分镜(services/storyboard.ts):一条对话一份文件,只由引擎写。
 *  ① 写:改动套在盘上最新的一份上;旧值对不上不写、给回最新的;别的进程占着锁就等;断电留旧。
 *  ② 读不到不等于没有:文件不见了、文件夹不在、坏文件、版本太新,都不写回任何东西。
 *  ③ 谁能动:只有这个插件自己模式的会话;工具只在点了名的官方插件模式里有,只读上限下不弹审批卡。
 *  ④ Agent 写的单子怎么变成镜头;派生的单子跟着源头进同一个镜头。
 *  ⑤ 只问价不动单子。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import express from 'express';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import videoTicketsRouter from '../routes/videoTickets.js';
import { startFakeVideoServer, type FakeVideoServer } from '../testing/videoBench.js';
import { getToolDefinitions } from '../tools/registry.js';
import { videoProvider } from '../tools/builtin/videoTools.js';
import { storyboardProvider } from '../tools/builtin/storyboardTool.js';
import type { Storyboard, StoryboardChange } from '../contracts/storyboard.js';
import type { VideoTicket, VideoTicketList } from '../contracts/videoTickets.js';
import { gateToolCall, toolNeedsApproval } from './approvals.js';
import { _resetPluginModesForTest, attachPluginModes, modeToolFace, pluginModeSpec } from './pluginModes.js';
import { deleteSessionCascade } from './sessionCleanup.js';
import { changeStoryboard, joinDerived, placeAgentCard, readStoryboard } from './storyboard.js';
import { createTicket, editTicket, getTicket, resumeVideoTickets, stopVideoTickets, videoTiming } from './videoTickets.js';

const USER = 'local', STUDIO = 'studio-engine', MODE = `plugin:${STUDIO}/create`;
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]).toString('base64')}`;
let fake: FakeVideoServer, home: string, cwd: string, srv: Server, base: string;
const saved = { ...videoTiming };
const attach = (host: string[], official = true) => attachPluginModes(STUDIO, join(home, 'pkg'), [{ id: 'create', name: { zh: '创作', en: 'Media' }, run: { contract: 'create.md', tools: { host, own: [] }, approvalCeiling: 'readonly' } }], { version: '1', official });
const session = (id: string, cfg: unknown) => query(`INSERT INTO chat_sessions (id, user_id, app_id, title, kind, agent_config) VALUES (?, ?, 'tangu', ?, 'user', ?)`, [id, USER, id, typeof cfg === 'string' ? cfg : JSON.stringify(cfg)]);

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-board-'));
  cwd = join(home, 'project');
  mkdirSync(cwd); mkdirSync(join(home, 'pkg'));
  writeFileSync(join(home, 'pkg/create.md'), 'Help the user make a film.');
  process.env.TANGU_HOME = home;
  process.env.TANGU_REMOTE_MARK_SECRET = 'mark-for-tests';
  Object.assign(videoTiming, { pollMs: 10, maxWaitMs: 40, answerMs: 2_000 });
  fake = await startFakeVideoServer();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: createHttpBrain({ cloudUrl: fake.url, token: 't' }), billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
  await runMigration();
  await resumeVideoTickets();
  _resetPluginModesForTest();
  attach(['read_file', 'generate_video', 'edit_storyboard']);
  await session('mine', { mode: MODE, execMode: 'host', cwd });
  await session('second', { mode: MODE, execMode: 'host', cwd });
  await session('nofolder', { mode: MODE, execMode: 'host' });
  await session('theirs', { mode: 'plugin:someone/create', execMode: 'host', cwd });
  await session('task', { execMode: 'host', cwd });
  const app = express();
  app.use(express.json({ limit: '25mb' })); app.use(videoTicketsRouter);
  srv = await new Promise<Server>((up) => { const s = app.listen(0, '127.0.0.1', () => up(s)); }); // 只听本机地址:听全部地址时,别的程序可能正占着 127.0.0.1 上同一个端口号,请求会到它那里
  srv.keepAliveTimeout = 60_000;
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterEach(async () => {
  stopVideoTickets(); _resetPluginModesForTest(); Object.assign(videoTiming, saved);
  srv.closeAllConnections(); srv.close();
  await fake.close();
  await new Promise((r) => setTimeout(r, 30));
  rmSync(home, { recursive: true, force: true });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const raw = await r.text(); try { return { status: r.status, body: JSON.parse(raw) as any }; } catch { return { status: r.status, body: { raw, port: base, head: Object.fromEntries(r.headers) } as any }; }
};
const post = (change: unknown, sid = 'mine', headers?: Record<string, string>) => call('POST', `/agent/sessions/${sid}/storyboard`, { plugins: [STUDIO], change }, headers);
const did = async (change: StoryboardChange, sid = 'mine'): Promise<Storyboard> => { const r = await post(change, sid); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.storyboard; };
const list = async (sid = 'mine') => (await call('GET', `/agent/sessions/${sid}/video-tickets?plugins=${STUDIO}`)).body as VideoTicketList;
const file = (sid = 'mine') => join(cwd, 'generated', `storyboard-${sid}.json`);
const onDisk = (sid = 'mine') => JSON.parse(readFileSync(file(sid), 'utf8'));
const tickets = async (): Promise<VideoTicket[]> => (await list()).tickets;
const names = (b: Storyboard) => b.shots.map((s) => s.name);
const three = async () => { for (const name of ['a', 'b', 'c']) await did({ do: 'add', name }); return readStoryboard(USER, 'mine'); };
const film = async (id: string) => {
  const q = (await call('POST', `/agent/video-tickets/${id}/quote`, {})).body;
  await call('POST', `/agent/video-tickets/${id}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote.id });
  for (let i = 0; i < 300; i++) { const t = (await list()).tickets.find((x) => x.id === id)!; if (t.state === 'done') return t; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('not filmed');
};
const write = (id: string, prompt: string) => editTicket(USER, id, { prompt });
const [video] = videoProvider.tools(), [board] = storyboardProvider.tools();
const ctxOf = (over: Record<string, unknown> = {}): any => ({
  userId: USER, sessionId: 'mine', runId: 'run', userTurnId: 'turn-1', appId: 'tangu', client: 'desktop/2.0', runOrigin: 'local', execMode: 'host', cwd, modeFace: modeToolFace(pluginModeSpec(MODE)!),
  listDisplayFiles: async () => [{ name: 'image-a.png', mime: 'image/png', dataUrl: PNG, source: 'generate_image' }], ...over,
});
const say = async (args: Record<string, unknown>, over?: Record<string, unknown>) => String(await video.execute({ first_frame: 'none', ...args }, ctxOf(over)));
const arrange = async (args: Record<string, unknown>) => String(await board.execute(args, ctxOf()));

describe('写', () => {
  it('没写过:列表里没有这一项,盘上也没有文件;第一步写出来的只有次序和引用', async () => {
    expect((await list()).storyboard).toBeUndefined();
    const b = await did({ do: 'add', name: ' 海面\n远景 ' });
    expect(b).toMatchObject({ rev: 1, film: { model: 'wan-hosted', ratio: '16:9', resolution: '720p' }, shots: [{ name: '海面 远景' }] });
    const [t] = (await list()).tickets;
    expect(b.shots[0].cards).toEqual([t.id]);
    expect(onDisk()).toEqual({ kind: 'forsion-storyboard', version: 1, rev: 1, session: 'mine', film: b.film, shots: b.shots });
    expect((await list()).storyboard).toEqual(b);
    expect(readdirSync(join(cwd, 'generated')), '临时文件和锁不留在项目里').toEqual(['storyboard-mine.json']);
  });
  it('同一个文件夹的两条对话各有各的;没有文件夹的对话写在引擎自己那里,删对话时一起删', async () => {
    await did({ do: 'add', name: 'x' }); await did({ do: 'add', name: 'y' }, 'second'); await did({ do: 'add', name: 'z' }, 'nofolder');
    expect([names((await list()).storyboard as Storyboard), names((await list('second')).storyboard as Storyboard), names((await list('nofolder')).storyboard as Storyboard)]).toEqual([['x'], ['y'], ['z']]);
    const own = join(home, 'storyboards', 'storyboard-nofolder.json');
    expect(existsSync(own)).toBe(true);
    await deleteSessionCascade('nofolder'); await deleteSessionCascade('mine');
    expect([existsSync(own), existsSync(file())]).toEqual([false, true]);
  });
  it('挪、改名、删、选条、整片设置各改各的', async () => {
    const [a, b, c] = (await three()).shots;
    expect(names(await did({ do: 'move', shot: c.id, after: null }))).toEqual(['c', 'a', 'b']);
    expect(names(await did({ do: 'move', shot: c.id, after: a.id }))).toEqual(['a', 'c', 'b']);
    expect(names(await did({ do: 'order', order: [b.id, a.id, c.id], was: [a.id, c.id, b.id] }))).toEqual(['b', 'a', 'c']);
    expect(names(await did({ do: 'rename', shot: a.id, name: '展厅', was: 'a' }))).toEqual(['b', '展厅', 'c']);
    expect(names(await did({ do: 'remove', shot: c.id, cards: c.cards }))).toEqual(['b', '展厅']);
    expect((await getTicket(USER, c.cards[0]))!.state, '没拍的单子收起来').toBe('dismissed');
    expect(names(await did({ do: 'add', card: c.cards[0], name: 'c', after: b.id })), '删错了能放回来').toEqual(['b', 'c', '展厅']);
    expect((await getTicket(USER, c.cards[0]))!.state).toBe('draft');
  });
  it('删掉的镜头整个放回来:每一条都在,没拍的单子也回来;有一张已经在别处就整个不放', async () => {
    const [a, b] = (await three()).shots;
    await write(a.cards[0], 'waves'); await film(a.cards[0]);
    const again = (await call('POST', `/agent/video-tickets/${a.cards[0]}/derive`, { kind: 'again' })).body.ticket.id, cards = [a.cards[0], again], pick = `video:${a.cards[0]}/0`;
    await did({ do: 'remove', shot: a.id, cards });
    expect((await getTicket(USER, again))!.state).toBe('dismissed');
    const back = await did({ do: 'add', cards, name: 'a', pick, after: null });
    expect(back.shots[0]).toMatchObject({ name: 'a', cards, pick });
    expect([(await getTicket(USER, again))!.state, (await getTicket(USER, a.cards[0]))!.state]).toEqual(['draft', 'done']);
    expect((await post({ do: 'add', cards: [again, b.cards[0]] })).body.code).toBe('already_in');
  });
  it('同时来的二十步一步不少', async () => {
    await did({ do: 'add', name: '0' });
    const got = await Promise.all(Array.from({ length: 20 }, (_, i) => post({ do: 'add', name: String(i + 1) })));
    expect(got.every((r) => r.status === 200)).toBe(true);
    const b = await readStoryboard(USER, 'mine');
    expect(b.rev).toBe(21);
    expect([...names(b)].sort((x, y) => +x - +y)).toEqual(Array.from({ length: 21 }, (_, i) => String(i)));
  });
  it('旧值对不上:一个字都不写,给回最新的', async () => {
    const [a, b] = (await three()).shots;
    await did({ do: 'rename', shot: a.id, name: 'Agent 起的', was: 'a' });
    const before = readFileSync(file(), 'utf8');
    for (const change of [
      { do: 'rename', shot: a.id, name: '我起的', was: 'a' }, { do: 'remove', shot: b.id, cards: ['vt_00000000000000000000'] }, { do: 'move', shot: a.id, after: 'sh_000000000000' },
      { do: 'order', order: [b.id, a.id], was: [a.id, b.id] }, { do: 'film', set: { resolution: '1080p' }, was: { model: 'wan-hosted', ratio: '16:9', resolution: '480p' } },
    ]) {
      const r = await post(change);
      expect([r.status, r.body.code, r.body.storyboard?.shots[0].name], change.do).toEqual([409, 'changed', 'Agent 起的']);
    }
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });
  it('不认识的键原样留着', async () => {
    await three();
    const raw = onDisk(); raw.note = 'by hand'; raw.shots[0].color = 'red'; writeFileSync(file(), JSON.stringify(raw));
    await did({ do: 'move', shot: raw.shots[2].id, after: null });
    expect([onDisk().note, onDisk().shots[1].color]).toEqual(['by hand', 'red']);
  });
  it('别的进程正占着锁写:等它写完,套在它那一份上', async () => {
    const [a] = (await three()).shots;
    const lock = join(home, 'storyboards', 'storyboard-mine.json.lock');
    const child = spawn(process.execPath, ['-e', `
      const fs = require('fs'), [lock, file] = process.argv.slice(1);
      fs.writeFileSync(lock, 'other', { flag: 'wx' }); console.log('held');
      setTimeout(() => { const b = JSON.parse(fs.readFileSync(file)); b.rev++; b.shots[1].name = 'other process'; fs.writeFileSync(file, JSON.stringify(b)); fs.rmSync(lock); }, 250);`, lock, file()]);
    await new Promise((r) => child.stdout.once('data', r));
    expect(names(await did({ do: 'rename', shot: a.id, name: 'mine', was: 'a' }))).toEqual(['mine', 'other process', 'c']);
  });
  it('换上去的是新文件,旧的那份一直完整;写不进去时原样留着', async () => {
    await three();
    const old = readFileSync(file(), 'utf8'), fd = openSync(file(), 'r');
    await did({ do: 'add', name: 'd' });
    const buf = Buffer.alloc(old.length * 2);
    expect(buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString(), '不是在原文件上改').toBe(old);
    closeSync(fd);
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const now = readFileSync(file(), 'utf8'), cards = (await list()).tickets.length;
    chmodSync(join(cwd, 'generated'), 0o500);
    try {
      expect((await post({ do: 'add', name: 'e' })).status).toBe(500);
      expect(readFileSync(file(), 'utf8')).toBe(now);
      expect((await list()).tickets.filter((t) => t.state === 'draft'), '没排进去的空白单子不留着').toHaveLength(4);
      expect((await list()).tickets.length).toBe(cards + 1);
    } finally { chmodSync(join(cwd, 'generated'), 0o700); }
  });
});

describe('读不到不等于没有', () => {
  const stays = async (trouble: string) => {
    expect((await list()).storyboard).toEqual({ trouble });
    const cards = (await list()).tickets.length;
    for (const change of [{ do: 'add', name: 'new' }, { do: 'film', set: { resolution: '1080p' }, was: {} }]) expect((await post(change)).body.code).toBe(`storyboard_${trouble}`);
    expect((await list()).tickets, '不多建单子').toHaveLength(cards);
    expect(await say({ prompt: 'a new clip', another: true })).toMatch(/is ready.*It is not in the storyboard/);
  };
  it('空文件、半截、换了内容、别的对话的', async () => {
    await three();
    const good = readFileSync(file(), 'utf8'), raw = JSON.parse(good);
    for (const bad of ['', good.slice(0, 80), '[]', JSON.stringify({ ...raw, session: 'other' }), JSON.stringify({ ...raw, shots: undefined }), JSON.stringify({ ...raw, shots: [{ ...raw.shots[0], cards: ['../../etc'] }] }), JSON.stringify({ ...raw, shots: [raw.shots[0], raw.shots[0]] })]) {
      writeFileSync(file(), bad);
      await stays('damaged');
      expect(readFileSync(file(), 'utf8')).toBe(bad);
    }
    writeFileSync(file(), good);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
  });
  it('以后的版本写的', async () => {
    await three();
    const later = JSON.stringify({ ...onDisk(), version: 2 });
    writeFileSync(file(), later);
    await stays('too_new');
    expect(readFileSync(file(), 'utf8')).toBe(later);
  });
  it('文件不见了、文件夹不见了:都不另建一份;文件夹改名后重新指过去就找得到;用户说重新来才忘掉', async () => {
    await three();
    renameSync(cwd, `${cwd}-moved`);
    await stays('no_folder');
    expect(await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], settle: true }), '文件夹不在时没有「重新来」').toMatchObject({ status: 409, body: { code: 'storyboard_no_folder' } });
    expect(existsSync(cwd), '不替用户建回那个文件夹').toBe(false);
    await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'mine'`, [JSON.stringify({ mode: MODE, execMode: 'host', cwd: `${cwd}-moved` })]);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    await did({ do: 'add', name: 'd' });
    rmSync(join(`${cwd}-moved`, 'generated', 'storyboard-mine.json'));
    await stays('missing');
    expect((await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], settle: true })).status).toBe(200);
    expect((await list()).storyboard).toBeUndefined();
    expect(names(await did({ do: 'add', name: 'again' }))).toEqual(['again']);
  });
  it('文件还在时「重新来」什么都不做;从没写过、文件夹不在:也算读不到', async () => {
    await three();
    await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], settle: true });
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    rmSync(cwd, { recursive: true });
    expect((await list('second')).storyboard).toEqual({ trouble: 'no_folder' });
  });
  it('单子不在了、片子的文件没了:镜头留着', async () => {
    const [a, b] = (await three()).shots;
    await write(a.cards[0], 'waves');
    const t = await film(a.cards[0]);
    rmSync(t.clips[0].file!.path);
    await query(`DELETE FROM video_tickets WHERE id = ?`, [b.cards[0]]);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    expect(await arrange({ action: 'list' })).toMatch(/2\. sh_\w+ "b": its video card is gone/);
  });
});

describe('谁能动', () => {
  it('别的模式、别家的会话、远程、没说替谁:拒,不留文件', async () => {
    for (const sid of ['task', 'theirs']) expect((await post({ do: 'add' }, sid)).body.code).toBe('not_your_mode');
    expect((await call('POST', '/agent/sessions/mine/storyboard', { change: { do: 'add' } })).status).toBe(400);
    for (const via of ['tunnel', 'lan']) expect((await post({ do: 'add' }, 'mine', { 'x-forsion-remote': via, 'x-forsion-remote-mark': 'mark-for-tests' })).status).toBe(403);
    expect(existsSync(join(cwd, 'generated'))).toBe(false);
  });
  it('别的会话的单子排不进来;一张单子只在一个镜头里;选的必须是这个镜头的', async () => {
    const [a, b] = (await three()).shots;
    const other = await createTicket({ userId: USER, sessionId: 'second', sourceSessionId: 'second', cwd }, { prompt: 'x', params: { model: 'wan-hosted' } });
    expect((await post({ do: 'add', card: other.row.id })).body.code).toBe('ticket_not_found');
    expect((await post({ do: 'add', card: a.cards[0] })).body.code).toBe('already_in');
    await write(a.cards[0], 'waves'); await film(a.cards[0]);
    const clip = `video:${a.cards[0]}/0`;
    expect((await post({ do: 'pick', shot: b.id, clip })).body.code).toBe('changed');
    expect((await post({ do: 'pick', shot: a.id, clip: `video:${a.cards[0]}/7` })).status).toBe(400);
    expect((await did({ do: 'pick', shot: a.id, clip })).shots[0].pick).toBe(clip);
  });
  it('写法不对的改动不收', async () => {
    for (const bad of [null, {}, { do: 'constructor' }, { do: 'add', name: 3 }, { do: 'add', pick: 'video:x/0' }, { do: 'move', shot: 'x' }, { do: 'remove', shot: 'x', cards: 'y' }, { do: 'film', set: { model: 1 }, was: {} }]) expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
  });
  it('工具只在点了名的官方插件模式里有;别处的 generate_video 没有 shot', async () => {
    const tools = (over: Record<string, unknown>) => getToolDefinitions({ ...ctxOf(over), unlockedTools: new Set(['generate_video']) } as any);
    const shotIn = (over: Record<string, unknown>) => { const t = tools(over).find((x) => x.function.name === 'generate_video'); return t && 'shot' in (t.function.parameters as any).properties; };
    const has = (over: Record<string, unknown>) => tools(over).some((x) => x.function.name === 'edit_storyboard');
    expect([has({}), shotIn({})]).toEqual([true, true]);
    expect([has({ modeFace: undefined }), shotIn({ modeFace: undefined })]).toEqual([false, false]);
    expect([has({ modeFace: { plugin: STUDIO, host: new Set(['generate_video']), own: new Set() } }), has({ planMode: true }), has({ subAgentDepth: 1 }), has({ client: 'cli/1' })]).toEqual([false, false, false, false]);
    expect(await board.execute({ action: 'list' }, ctxOf({ modeFace: undefined }))).toMatch(/^Error/);
    _resetPluginModesForTest(); attach(['read_file', 'edit_storyboard'], false);
    expect(pluginModeSpec(MODE), '没签名的点不了名').toBeUndefined();
  });
  it('只读上限下直接执行,不弹审批卡', async () => {
    for (const name of ['edit_storyboard', 'generate_video']) {
      expect(toolNeedsApproval(name, 'readonly'), name).toBe(false);
      const tool = { id: 'c', type: 'function', function: { name, arguments: '{"action":"list"}' } } as any;
      expect(await gateToolCall('run', tool, { ...ctxOf(), approvalMode: 'readonly' } as any)).toMatchObject({ action: 'approve' });
    }
    expect(toolNeedsApproval('write_file', 'readonly')).toBe(true);
  });
});

describe('Agent', () => {
  it('只要一段:只有一张单子;回同一句话时又写一张,两张按写的次序排进去;有了分镜,新镜头接在后面', async () => {
    expect(await say({ prompt: 'one' })).not.toContain('storyboard');
    expect((await list()).storyboard).toBeUndefined();
    expect(await say({ prompt: 'two' })).toContain('already waiting');
    const text = await say({ prompt: 'two', another: true });
    expect(text).toContain('This chat now has a storyboard');
    expect(text).toMatch(/1\. sh_\w+: not filmed.*one\n2\. sh_\w+: not filmed.*two/s);
    expect(await say({ prompt: 'three', shot: '展名' })).toContain('It is shot 3 of the storyboard');
    const b = (await list()).storyboard as Storyboard;
    expect([names(b), b.shots.map((s) => s.cards[0])]).toEqual([['', '', '展名'], (await tickets()).map((t) => t.id)]);
    expect(fake.posts, '没有开拍').toHaveLength(0);
  });
  it('回更早的话时写的单子不收进新分镜,一个字不动(同一次运行里插的话也算);Agent 用 add 放得进来,排得到最前面', async () => {
    await say({ prompt: 'old' }); const [old] = await tickets();
    for (const over of [{ userTurnId: 'turn-2' }, { userTurnId: undefined }, { userTurnId: undefined }]) {
      expect(await say({ prompt: 'apart', another: true }, over), '没起名字的也只是另一张单子').not.toContain('storyboard');
      expect((await list()).storyboard).toBeUndefined();
    }
    for (const shot of ['a', 'b', 'c']) await say({ prompt: shot, shot }, { userTurnId: 'turn-3' });
    expect(names(await readStoryboard(USER, 'mine'))).toEqual(['a', 'b', 'c']);
    expect((await tickets()).find((t) => t.id === old.id)).toEqual(old);
    expect(await arrange({ action: 'add', card: old.id, name: '开头' })).toMatch(/^Added at the end/);
    const ids = (await readStoryboard(USER, 'mine')).shots.map((s) => s.id);
    expect(await arrange({ action: 'order', order: [ids[3], ...ids.slice(0, 3)] })).toMatch(/^Reordered/);
    expect((await readStoryboard(USER, 'mine')).shots[0].cards).toEqual([old.id]);
  });
  it('还没有分镜时,Agent 先把更早的单子放进来,再写下一个镜头', async () => {
    const fresh = { sessionId: 'second', userTurnId: 'turn-2' }; // 这条对话里 Agent 还没看过分镜
    await say({ prompt: 'old' }, { ...fresh, userTurnId: 'turn-1' }); const [old] = (await list('second')).tickets;
    expect(await board.execute({ action: 'add', card: old.id, name: '海面' }, ctxOf(fresh))).toMatch(/^Added at the end/);
    expect(await say({ prompt: 'next', shot: '展厅' }, fresh)).toContain('It is shot 2 of the storyboard');
    expect(names(await readStoryboard(USER, 'second'))).toEqual(['海面', '展厅']);
  });
  it('起了名字的第一张就开始排;"none" 不进;用户自己写的单子不会被拉进来', async () => {
    await createTicket({ userId: USER, sessionId: 'mine', sourceSessionId: 'mine', cwd }, { prompt: '用户写的', params: { model: 'wan-hosted' } });
    await say({ prompt: 'one', shot: '海面' });
    await say({ prompt: 'aside', shot: 'none', another: true });
    expect(names((await list()).storyboard as Storyboard)).toEqual(['海面']);
    expect(await tickets()).toHaveLength(3);
  });
  it('没拍的镜头改它那张单子,不另写;拍过的再来一条;没有的镜头 id 退回去', async () => {
    await say({ prompt: 'one', shot: '海面' });
    const [s] = ((await list()).storyboard as Storyboard).shots;
    for (const shot of ['海面', s.id]) expect(await say({ prompt: 'again', shot })).toContain(`ticket_id "${s.cards[0]}"`);
    expect(await say({ prompt: 'x', shot: 'sh_ffffffffffff' })).toMatch(/^Error: There is no shot/);
    expect(await tickets()).toHaveLength(1);
    await film(s.cards[0]);
    expect(await say({ prompt: 'again', shot: '海面' })).toContain('another take of shot 1');
    expect(((await list()).storyboard as Storyboard).shots[0].cards).toHaveLength(2);
  });
  it('新单子用整片的设置;点名了别的就照点名的', async () => {
    await say({ prompt: 'one', shot: 'a', resolution: '1080p', aspect_ratio: '9:16' });
    await say({ prompt: 'two', shot: 'b' }); await say({ prompt: 'three', shot: 'c', resolution: '480p' });
    expect((await tickets()).map((t) => [t.params.ratio, t.params.resolution])).toEqual([['9:16', '1080p'], ['9:16', '1080p'], ['9:16', '480p']]);
  });
  it('换次序、改名、删没拍的;拍过的不删;没有「选哪一条」', async () => {
    for (const shot of ['a', 'b', 'c']) await say({ prompt: shot, shot });
    const [a, b, c] = ((await list()).storyboard as Storyboard).shots;
    expect(await arrange({ action: 'order', order: [c.id, a.id, b.id] })).toMatch(/^Reordered\. Nothing was filmed\./);
    expect(await arrange({ action: 'order', order: [c.id, a.id] })).toMatch(/^Error: order/);
    expect(await arrange({ action: 'rename', shot: b.id, name: '展厅' })).toMatch(/^Renamed/);
    expect(await arrange({ action: 'remove', shot: c.id })).toMatch(/^Removed/);
    await film(a.cards[0]);
    expect(await arrange({ action: 'remove', shot: a.id })).toMatch(/^Error: This shot has been filmed/);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', '展厅']);
    expect((board.definition.function.parameters as any).properties.action.enum).not.toContain('pick');
  });
  it('用户动过以后,Agent 照旧样子发来的改动不做,先看到现在的', async () => {
    for (const shot of ['a', 'b']) await say({ prompt: shot, shot });
    const [a, b] = ((await list()).storyboard as Storyboard).shots;
    await did({ do: 'rename', shot: a.id, name: '用户起的', was: 'a' });
    const first = await arrange({ action: 'rename', shot: a.id, name: 'Agent 起的' });
    expect(first).toMatch(/^Not changed: the storyboard is different.*用户起的/s);
    expect(names(await readStoryboard(USER, 'mine'))).toEqual(['用户起的', 'b']);
    expect(await arrange({ action: 'order', order: [b.id, a.id] }), '看过以后就能改').toMatch(/^Reordered/);
  });
  it('整片设置:没拍的、原来一致的跟着换;自己定过的不动;拍过的不动', async () => {
    for (const shot of ['a', 'b', 'c']) await say({ prompt: shot, shot });
    const ids = ((await list()).storyboard as Storyboard).shots.map((s) => s.cards[0]);
    await editTicket(USER, ids[1], { params: { resolution: '480p' } });
    await film(ids[2]);
    expect(await arrange({ action: 'settings', resolution: '1080p' })).toMatch(/^Film settings changed.*1080p/s);
    const by = new Map((await tickets()).map((t) => [t.id, t]));
    expect(ids.map((id) => by.get(id)!.params.resolution)).toEqual(['1080p', '480p', '720p']);
    expect(by.get(ids[0])!.revised, '卡上写得出改了什么').toEqual(['resolution']);
  });
});

describe('写到一半、隔着别的事情', () => {
  const repoint = (to: string) => query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'mine'`, [JSON.stringify({ mode: MODE, execMode: 'host', cwd: to })]);
  const settle = async () => (await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], settle: true })).status;
  /** 云端问价那一步换成这个;传进来的是真的那个。 */
  const pricing = (fn: (real: (p: any, s?: any) => Promise<any>, p: any, s: any) => Promise<any>): (() => void) => {
    const videos = deps().brain.videos as any, real = videos.quote.bind(videos);
    videos.quote = (p: any, s: any) => fn(real, p, s);
    return () => { videos.quote = real; };
  };
  const card = async (over: object = {}) => (await createTicket({ userId: USER, sessionId: 'mine', sourceSessionId: 'mine', cwd, ...over }, { prompt: 'p', params: { model: 'wan-hosted' } })).row;

  it('新的那份没了、只剩复制出来的旧副本:说是旧的,不往上写;用户说就用它,版本号接着数', async () => {
    await three();
    cpSync(cwd, `${cwd}-copy`, { recursive: true });
    await did({ do: 'add', name: 'd' }); await did({ do: 'add', name: 'e' });
    await repoint(`${cwd}-copy`); rmSync(cwd, { recursive: true });
    expect((await list()).storyboard).toEqual({ trouble: 'older' });
    expect(await post({ do: 'add', name: 'f' })).toMatchObject({ status: 409, body: { code: 'storyboard_older' } });
    const copy = () => JSON.parse(readFileSync(join(`${cwd}-copy`, 'generated/storyboard-mine.json'), 'utf8'));
    expect(copy().rev, '一个字没写').toBe(3);
    expect(await settle()).toBe(200);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    expect(copy().rev).toBe(6);
  });
  it('对话换了文件夹:下一次写就写进现在的文件夹,原来那份留在原处;原来的文件夹删掉也不丢', async () => {
    await three();
    const other = `${cwd}-other`; mkdirSync(other); await repoint(other);
    expect(names((await list()).storyboard as Storyboard), '还没写之前用原来那份').toEqual(['a', 'b', 'c']);
    await did({ do: 'add', name: 'd' });
    expect([JSON.parse(readFileSync(join(other, 'generated/storyboard-mine.json'), 'utf8')).rev, onDisk().rev]).toEqual([4, 3]);
    await did({ do: 'add', name: 'e' });
    rmSync(cwd, { recursive: true });
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('两处都有旧的:用版本高的那份;只有一处坏了:用好的那份,不盖坏的', async () => {
    await three();
    const other = `${cwd}-other`; mkdirSync(join(other, 'generated'), { recursive: true });
    const there = join(other, 'generated/storyboard-mine.json');
    writeFileSync(there, readFileSync(file())); // 第 3 版
    const raw = onDisk(); writeFileSync(file(), JSON.stringify({ ...raw, rev: 2, shots: raw.shots.slice(0, 2) }));
    await query(`UPDATE storyboards SET rev = 9`); await repoint(other);
    expect((await list()).storyboard).toEqual({ trouble: 'older' });
    expect(await settle()).toBe(200);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    writeFileSync(file(), JSON.stringify({ ...onDisk(), rev: 20 })); writeFileSync(there, 'broken');
    await query(`UPDATE storyboards SET path = ?, rev = 20`, [file()]);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b']);
    await did({ do: 'add', name: 'x' });
    expect([readFileSync(there, 'utf8'), onDisk().rev]).toEqual(['broken', 21]);
  });
  it('第一次写的同时换了文件夹:两步都在', async () => {
    const other = `${cwd}-other`; mkdirSync(other);
    const host = deps().host as any, real = host.query.bind(host);
    let second: Promise<unknown> | undefined;
    host.query = async (sql: string, p: any[]) => {
      if (!second && /INSERT INTO storyboards/.test(sql)) { second = Promise.resolve(); await repoint(other); second = did({ do: 'add', name: 'two' }); await new Promise((done) => setTimeout(done, 30)); }
      return real(sql, p);
    };
    await did({ do: 'add', name: 'one' }); await second; host.query = real;
    expect(names((await list()).storyboard as Storyboard)).toEqual(['one', 'two']);
  });
  it('读不懂的那份:用户说重新来就改名留着;旁边有一份旧的好的,先停下来等用户再定', async () => {
    await three(); writeFileSync(file(), 'broken');
    expect(await settle()).toBe(200);
    expect((await list()).storyboard).toBeUndefined();
    const kept = readdirSync(join(cwd, 'generated')).filter((f) => /^storyboard-mine\.damaged-\d+\.json$/.test(f));
    expect(kept.map((f) => readFileSync(join(cwd, 'generated', f), 'utf8'))).toEqual(['broken']);
    expect((await did({ do: 'add', name: 'again' })).rev, '版本号接着数').toBe(4);
    const other = `${cwd}-other`; cpSync(cwd, other, { recursive: true });
    await did({ do: 'add', name: 'more' });
    writeFileSync(file(), 'broken'); await repoint(other);
    expect((await list()).storyboard).toEqual({ trouble: 'damaged' });
    expect(await settle()).toBe(200);
    expect((await list()).storyboard, '坏的让开了,还有一份旧的').toEqual({ trouble: 'older' });
    expect(await settle()).toBe(200);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['again']);
  });
  it('写的时候对话正好被删:库里和引擎文件夹里都不留', async () => {
    await did({ do: 'add', name: 'z' }, 'nofolder');
    const host = deps().host as any, real = host.query.bind(host);
    let armed = true;
    host.query = async (sql: string, p: any[]) => { if (armed && /INSERT INTO storyboards/.test(sql)) { armed = false; await deleteSessionCascade('nofolder'); } return real(sql, p); };
    await post({ do: 'add', name: 'y' }, 'nofolder'); host.query = real;
    expect(armed).toBe(false);
    expect([await query(`SELECT 1 FROM storyboards WHERE session_id = 'nofolder'`), existsSync(join(home, 'storyboards/storyboard-nofolder.json'))]).toEqual([[], false]);
  });
  it('第一次写完就断、库里没记上版本:换了文件夹也找得到;记账失败不说成没写成', async () => {
    await did({ do: 'add', name: 'a' });
    await query(`UPDATE storyboards SET rev = 0`);
    const other = `${cwd}-other`; mkdirSync(other); await repoint(other);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a']);
    expect((await query<any[]>(`SELECT rev FROM storyboards`))[0].rev, '读到时补上').toBe(1);
    await query(`CREATE TRIGGER full BEFORE UPDATE ON storyboards BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
    expect(names(await did({ do: 'add', name: 'b' }))).toEqual(['a', 'b']);
    expect((await list()).tickets.map((t) => t.state)).toEqual(['draft', 'draft']);
    await query(`DROP TRIGGER full`);
  });
  it('位置没记下就不写文件', async () => {
    await query(`CREATE TRIGGER full BEFORE INSERT ON storyboards BEGIN SELECT RAISE(FAIL, 'disk full'); END`);
    expect((await post({ do: 'add', name: 'a' })).status).toBe(500);
    expect([existsSync(file()), (await list()).storyboard]).toEqual([false, undefined]);
  });
  it('「重新来」以后版本号接着数,Agent 不会把新的一份当成看过的', async () => {
    await three(); await arrange({ action: 'list' });
    rmSync(file()); expect(await settle()).toBe(200);
    for (const name of ['x', 'y', 'z']) await did({ do: 'add', name });
    expect(onDisk().rev).toBe(6);
    expect(await arrange({ action: 'settings', resolution: '1080p' })).toMatch(/^Not changed: the storyboard is different/);
  });
  it('整片设置逐张问价时用户自己改了一张:那张留着用户的;两次挨着发,单子跟着后一次', async () => {
    const b = await three(), last = b.shots[2].cards[0], res = async () => (await tickets()).map((t) => t.params.resolution);
    let n = 0;
    let back = pricing(async (real, p, s) => { const q = await real(p, s); if (++n === 2) { back(); await editTicket(USER, last, { params: { resolution: '480p' } }); } return q; });
    const mid = await changeStoryboard(USER, 'mine', { do: 'film', set: { resolution: '1080p' }, was: b.film }, 'agent');
    expect(await res()).toEqual(['1080p', '1080p', '480p']);
    back = pricing(async (real, p, s) => { await new Promise((r) => setTimeout(r, 30)); return real(p, s); });
    const one = changeStoryboard(USER, 'mine', { do: 'film', set: { resolution: '720p' }, was: mid.film });
    while (onDisk().film.resolution !== '720p') await new Promise((r) => setTimeout(r, 2)); // 整片换好了,单子还在一张张跟
    await Promise.all([one, changeStoryboard(USER, 'mine', { do: 'film', set: { resolution: '1080p' }, was: (await readStoryboard(USER, 'mine')).film })]);
    back();
    expect([(await readStoryboard(USER, 'mine')).film.resolution, await res()]).toEqual(['1080p', ['1080p', '1080p', '480p']]);
  });
  it('写出来自己读不回来的,一个字都不写;以后才有的清晰度读得回来', async () => {
    const back = pricing(async (real, p, s) => { const q = await real(p, s); return { ...q, params: { ...q.params, resolution: '1440p' } }; });
    await did({ do: 'add', name: 'a' }); back();
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a']);
    const before = readFileSync(file(), 'utf8'), row = await card();
    await query(`UPDATE video_tickets SET id = 'vt_odd' WHERE id = ?`, [row.id]);
    expect(await post({ do: 'add', card: 'vt_odd' })).toMatchObject({ status: 409, body: { code: 'storyboard_invalid' } });
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });
  it('建单之后、进分镜之前用户先放进去了:不放第二次', async () => {
    const [a] = (await three()).shots, row = await card(), made = await card();
    await did({ do: 'add', card: row.id }); await did({ do: 'add', card: made.id });
    expect((await placeAgentCard(row, 'x'))!.board.shots).toHaveLength(5);
    await joinDerived(USER, a.cards[0], made, 'again');
    expect((await readStoryboard(USER, 'mine')).shots.map((s) => s.cards.length)).toEqual([1, 1, 1, 1, 1]);
  });
  it('认完镜头 id 之后用户删了它:不拿 id 当新镜头的名字', async () => {
    const [a] = (await three()).shots, row = await card();
    await did({ do: 'remove', shot: a.id, cards: a.cards });
    await expect(placeAgentCard(row, a.id)).rejects.toMatchObject({ code: 'changed' });
    expect(names(await readStoryboard(USER, 'mine'))).toEqual(['b', 'c']);
  });
  it('Agent 删镜头时用户抢先点了开拍:镜头留着;单子不在了的镜头它也删不了', async () => {
    const [a, b] = (await three()).shots;
    await write(a.cards[0], 'waves');
    const q = (await call('POST', `/agent/video-tickets/${a.cards[0]}/quote`, {})).body;
    const host = deps().host as any, real = host.query.bind(host);
    let armed = true;
    host.query = async (sql: string, p: any[]) => { const r = await real(sql, p); if (armed && /t\.id IN/.test(sql)) { armed = false; await call('POST', `/agent/video-tickets/${a.cards[0]}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote.id }); } return r; };
    await expect(changeStoryboard(USER, 'mine', { do: 'remove', shot: a.id, cards: a.cards }, 'agent')).rejects.toMatchObject({ code: 'already_filmed' });
    host.query = real;
    await query(`DELETE FROM video_tickets WHERE id = ?`, [b.cards[0]]);
    await expect(changeStoryboard(USER, 'mine', { do: 'remove', shot: b.id, cards: b.cards }, 'agent')).rejects.toMatchObject({ code: 'already_filmed' });
    expect(names(await readStoryboard(USER, 'mine'))).toEqual(['a', 'b', 'c']);
    // 分镜没写成:先收起来的单子放回去
    const [, , c] = (await readStoryboard(USER, 'mine')).shots;
    await expect(changeStoryboard(USER, 'mine', { do: 'remove', shot: 'sh_000000000000', cards: c.cards }, 'agent')).rejects.toMatchObject({ code: 'changed' });
    expect((await getTicket(USER, c.cards[0]))!.state).toBe('draft');
  });
  it('用户收起来的,Agent 不能放回来;说了不进分镜的,以后也不会被一起排进去', async () => {
    await say({ prompt: 'aside', shot: 'none' }); await say({ prompt: 'two', another: true });
    expect((await list()).storyboard, '只有一张算数,还排不成分镜').toBeUndefined();
    for (const shot of ['a', 'b']) await say({ prompt: shot, shot });
    const b = (await readStoryboard(USER, 'mine')).shots.at(-1)!;
    await did({ do: 'remove', shot: b.id, cards: b.cards });
    expect(await arrange({ action: 'add', card: b.cards[0] }), '先看到用户改过').toMatch(/^Not changed/);
    expect(await arrange({ action: 'add', card: b.cards[0] })).toMatch(/^Error: The user put this card aside/);
    expect((await getTicket(USER, b.cards[0]))!.state).toBe('dismissed');
  });
  it('早过最近 200 张的单子,分镜里的照样给', async () => {
    const [a] = (await three()).shots;
    await query(`UPDATE video_tickets SET created_at = 1 WHERE id = ?`, [a.cards[0]]);
    for (let i = 0; i < 200; i++) await query(`INSERT INTO video_tickets (id, user_id, session_id, source_session_id, state, rev, data, created_at, updated_at) SELECT ?, user_id, session_id, source_session_id, 'dismissed', 1, data, ?, 1 FROM video_tickets WHERE id = ?`, [`vt_${String(i).padStart(20, '0')}`, Date.now() + i, a.cards[0]]);
    const got = await list();
    expect([got.tickets.length, got.tickets[0].id]).toEqual([203, a.cards[0]]);
  });
  it('分镜只给这台电脑上的界面;别的设备上照样能看单子、能再来一条', async () => {
    const [a] = (await three()).shots;
    await write(a.cards[0], 'waves'); await film(a.cards[0]);
    const tunnel = { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'mark-for-tests' };
    const got = await call('GET', '/agent/sessions/mine/video-tickets', undefined, tunnel);
    expect([got.status, got.body.storyboard, got.body.tickets.length]).toEqual([200, undefined, 3]);
    expect((await call('POST', `/agent/video-tickets/${a.cards[0]}/derive`, { kind: 'again' }, tunnel)).status).toBe(200);
    expect((await readStoryboard(USER, 'mine')).shots[0].cards).toHaveLength(2);
  });
});

describe('文件里写着别的对话的单子', () => {
  it('不给 Agent 看,跟着整片换设置、删镜头都不碰它', async () => {
    const [a] = (await three()).shots;
    const { row } = await createTicket({ userId: USER, sessionId: 'second', sourceSessionId: 'second', cwd }, { prompt: 'a private note', params: { model: 'wan-hosted' } });
    writeFileSync(file(), JSON.stringify({ ...onDisk(), shots: onDisk().shots.map((s: any) => (s.id === a.id ? { ...s, cards: [row.id] } : s)) }));
    expect(await arrange({ action: 'list' })).not.toContain('private');
    await did({ do: 'film', set: { resolution: '1080p' }, was: (await readStoryboard(USER, 'mine')).film });
    await did({ do: 'remove', shot: a.id, cards: [row.id] });
    expect(await getTicket(USER, row.id)).toEqual(row);
  });
});

describe('Agent 和用户同时动', () => {
  it('读不到分镜时:已经有一张在等,不给同一个镜头再写一张', async () => {
    await three(); writeFileSync(file(), 'broken');
    await say({ prompt: 'one', shot: 'a', another: true });
    const before = (await tickets()).length;
    expect(await say({ prompt: 'two', shot: 'a' })).toMatch(/^Error: A video card is already waiting/);
    expect(await tickets()).toHaveLength(before);
  });
  it('用户刚写了字的单子,Agent 先看到再说,不直接收走;它自己刚改的不算', async () => {
    const [a, b] = (await three()).shots;
    await arrange({ action: 'list' });
    await write(a.cards[0], 'my own words');
    expect(await arrange({ action: 'remove', shot: a.id })).toMatch(/^Not changed: the card of this shot is different[^]*my own words/);
    expect((await getTicket(USER, a.cards[0]))!.state).toBe('draft');
    await say({ ticket_id: b.cards[0], prompt: 'by the agent' });
    expect(await arrange({ action: 'remove', shot: b.id })).toMatch(/^Removed/);
  });
  it('「选用哪一条」只有用户能定', async () => {
    const [a] = (await three()).shots;
    await write(a.cards[0], 'waves'); const clip = `video:${(await film(a.cards[0])).id}/0`;
    await expect(changeStoryboard(USER, 'mine', { do: 'pick', shot: a.id, clip }, 'agent')).rejects.toMatchObject({ code: 'not_allowed' });
    await did({ do: 'remove', shot: a.id, cards: a.cards });
    await expect(changeStoryboard(USER, 'mine', { do: 'add', card: a.cards[0], pick: clip }, 'agent')).rejects.toMatchObject({ code: 'not_allowed' });
    expect((await did({ do: 'add', card: a.cards[0], pick: clip })).shots.at(-1)!.pick).toBe(clip);
  });
  it('没拍成的片子选不了', async () => {
    const [a] = (await three()).shots;
    await write(a.cards[0], 'waves'); const t = await film(a.cards[0]);
    for (const state of ['failed', 'cancelled']) {
      const { data } = (await getTicket(USER, t.id))!;
      await query(`UPDATE video_tickets SET data = ? WHERE id = ?`, [JSON.stringify({ ...data, shot: { ...data.shot, shoot: { ...data.shot!.shoot, clips: [{ index: 0, state }] } } }), t.id]);
      expect((await post({ do: 'pick', shot: a.id, clip: `video:${t.id}/0` })).status, state).toBe(400);
    }
  });
  it('「删」还没收完单子,「放回来」就到了:镜头在,单子也是没收起来的', async () => {
    const [a] = (await three()).shots;
    const host = deps().host as any, real = host.query.bind(host);
    let back: Promise<unknown> | undefined;
    host.query = async (sql: string, p: any[]) => {
      if (!back && /UPDATE video_tickets/.test(sql)) { back = did({ do: 'add', cards: a.cards, name: 'a' }); await new Promise((done) => setTimeout(done, 30)); }
      return real(sql, p);
    };
    await did({ do: 'remove', shot: a.id, cards: a.cards }); await back; host.query = real;
    expect(names(await readStoryboard(USER, 'mine'))).toEqual(['b', 'c', 'a']);
    expect((await getTicket(USER, a.cards[0]))!.state).toBe('draft');
  });
  it('整片换设置:单子上「Agent 改了什么」的提示留着;整片设置里不认识的键留着', async () => {
    const [a] = (await three()).shots;
    await say({ ticket_id: a.cards[0], prompt: 'by the agent' });
    const before = (await getTicket(USER, a.cards[0]))!.data.revised;
    expect(before?.length).toBeGreaterThan(0);
    writeFileSync(file(), JSON.stringify({ ...onDisk(), film: { ...onDisk().film, grade: 'warm' } }));
    await did({ do: 'film', set: { resolution: '1080p' }, was: (await readStoryboard(USER, 'mine')).film });
    const after = (await getTicket(USER, a.cards[0]))!.data;
    expect([after.params.resolution, after.revised, onDisk().film.grade]).toEqual(['1080p', before, 'warm']);
  });
});

describe('派生的单子', () => {
  it('会话的设置读不出来:照普通对话给单子,照样能再来一条', async () => {
    for (const [id, cfg] of [['wx:1', ''], ['odd', '{']] as const) {
      await session(id, cfg);
      const { row } = await createTicket({ userId: USER, sessionId: id, sourceSessionId: id, cwd }, { prompt: 'p', params: { model: 'wan-hosted' } });
      const got = await call('GET', `/agent/sessions/${encodeURIComponent(id)}/video-tickets`);
      expect([got.status, got.body.tickets?.length, got.body.storyboard], id).toEqual([200, 1, undefined]);
      expect((await call('POST', `/agent/video-tickets/${row.id}/derive`, { kind: 'again' })).status, id).toBe(200);
    }
  });
  it('不是插件模式的对话(会话 id 也不一定能当文件名):照样能再来一条', async () => {
    await session('muse:dm', { execMode: 'host', cwd });
    const { row } = await createTicket({ userId: USER, sessionId: 'muse:dm', sourceSessionId: 'muse:dm', cwd }, { prompt: 'p', params: { model: 'wan-hosted' } });
    expect((await call('POST', `/agent/video-tickets/${row.id}/derive`, { kind: 'again' })).status).toBe(200);
  });
  it('再来一条进同一个镜头;接着拍是后面的新镜头;不在分镜里的不进;排不进去就不留单子', async () => {
    const [a] = (await three()).shots;
    await write(a.cards[0], 'waves'); await film(a.cards[0]);
    const derive = (id: string, body: object) => call('POST', `/agent/video-tickets/${id}/derive`, body);
    const again = (await derive(a.cards[0], { kind: 'again' })).body.ticket.id, next = (await derive(a.cards[0], { kind: 'next', last_frame: PNG })).body.ticket.id;
    const b = await readStoryboard(USER, 'mine');
    expect(b.shots.map((s) => s.cards.length)).toEqual([2, 1, 1, 1]);
    expect([b.shots[0].cards[1], b.shots[1].cards[0]]).toEqual([again, next]);
    const { row } = await createTicket({ userId: USER, sessionId: 'mine', sourceSessionId: 'mine', cwd }, { prompt: 'loose', params: { model: 'wan-hosted' } });
    await derive(row.id, { kind: 'again' });
    expect((await readStoryboard(USER, 'mine')).rev).toBe(b.rev);
    writeFileSync(file(), 'broken');
    expect((await derive(a.cards[0], { kind: 'again' })).status, '分镜坏了,对话里照样能再来一条').toBe(200);
  });
});

describe('只问价', () => {
  it('问多少次都不动单子,也不清掉 Agent 改动的提示', async () => {
    const { row } = await createTicket({ userId: USER, sessionId: 'mine', sourceSessionId: 'mine', cwd }, { prompt: 'x', params: { model: 'wan-hosted' } });
    await editTicket(USER, row.id, { params: { duration: 8 } }, 'agent');
    const before = await getTicket(USER, row.id);
    const look = () => call('POST', `/agent/video-tickets/${row.id}/quote`, { look: true, prompt: '夹带的改动', params: { duration: 3 } });
    for (let i = 0; i < 5; i++) expect((await look()).body).toMatchObject({ ticket: { rev: before!.rev, revised: ['duration'] }, quote: { estimate: { source: 'quota' } } });
    expect(await getTicket(USER, row.id)).toEqual(before);
    // 模型少了一档:单子上写的已经拍不了,不替用户改
    await query(`UPDATE video_tickets SET data = ? WHERE id = ?`, [JSON.stringify({ ...before!.data, params: { ...before!.data.params, resolution: '4k' } }), row.id]);
    expect((await look()).body.quote).toBeNull();
    expect((await getTicket(USER, row.id))!.data.params.resolution).toBe('4k');
  });
});

it('changeStoryboard 的 Agent 一侧不能删拍过的', async () => {
  const [a] = (await three()).shots;
  await write(a.cards[0], 'waves'); await film(a.cards[0]);
  await expect(changeStoryboard(USER, 'mine', { do: 'remove', shot: a.id, cards: a.cards }, 'agent')).rejects.toMatchObject({ code: 'already_filmed' });
});
