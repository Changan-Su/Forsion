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
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import express from 'express';
import { configureTangu } from '../seams/runtime.js';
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
import { changeStoryboard, readStoryboard } from './storyboard.js';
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
  userId: USER, sessionId: 'mine', appId: 'tangu', client: 'desktop/2.0', runOrigin: 'local', execMode: 'host', cwd, modeFace: modeToolFace(pluginModeSpec(MODE)!),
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
    await stays('missing');
    expect(existsSync(cwd), '不替用户建回那个文件夹').toBe(false);
    await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'mine'`, [JSON.stringify({ mode: MODE, execMode: 'host', cwd: `${cwd}-moved` })]);
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    await did({ do: 'add', name: 'd' });
    rmSync(join(`${cwd}-moved`, 'generated', 'storyboard-mine.json'));
    await stays('missing');
    expect((await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], forget: true })).status).toBe(200);
    expect((await list()).storyboard).toBeUndefined();
    expect(names(await did({ do: 'add', name: 'again' }))).toEqual(['again']);
  });
  it('文件还在时「重新来」什么都不做;从没写过、文件夹不在:也算读不到', async () => {
    await three();
    await call('POST', '/agent/sessions/mine/storyboard', { plugins: [STUDIO], forget: true });
    expect(names((await list()).storyboard as Storyboard)).toEqual(['a', 'b', 'c']);
    rmSync(cwd, { recursive: true });
    expect((await list('second')).storyboard).toEqual({ trouble: 'missing' });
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
  const tickets = async (): Promise<VideoTicket[]> => (await list()).tickets;
  it('只要一段:只有一张单子;第二张来了,两张按写的次序排进去;以后的接在后面', async () => {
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

describe('派生的单子', () => {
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
