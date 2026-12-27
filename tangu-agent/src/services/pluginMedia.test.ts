/**
 * 插件替用户建单 / 改单(ctx.media 走的那几条路由),以及官方插件升级后的「用新版本继续」。
 * 内存 SQLite + 真路由 + 真 httpBrain,对面是假云端。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import sessionsRouter, { stampModeFingerprint } from '../routes/sessions.js';
import { startFakeVideoServer, type FakeVideoServer } from '../testing/videoBench.js';
import { stopVideoTickets } from './videoTickets.js';
import { _resetPluginModesForTest, attachPluginModes, modeEntryDenied, pluginModeSpec } from './pluginModes.js';

const USER = 'local', STUDIO = 'studio-engine', MODE = `plugin:${STUDIO}/create`, OTHER = 'plugin:someone/create';
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]).toString('base64')}`;
let fake: FakeVideoServer, home: string, srv: Server, base: string, detach: (() => void) | undefined;

const attach = (version: string, over: { host?: string[]; ceiling?: string; official?: boolean } = {}): void => {
  detach?.();
  detach = attachPluginModes(STUDIO, join(home, 'pkg'), [{
    id: 'create', name: { zh: '创作', en: 'Media' },
    run: { contract: 'create.md', tools: { host: over.host ?? ['read_file', 'generate_video'], own: [] }, approvalCeiling: over.ceiling ?? 'readonly' },
  }], { version, official: over.official ?? true });
};
const session = async (id: string, cfg: Record<string, unknown> | string | null, kind = 'user') => {
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, kind, agent_config) VALUES (?, ?, 'tangu', ?, ?, ?)`, [id, USER, id, kind, cfg && typeof cfg === 'object' ? JSON.stringify(cfg) : cfg]);
};
const config = async (id: string) => JSON.parse((await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ?`, [id]))[0].agent_config);

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-plugin-media-'));
  mkdirSync(join(home, 'pkg'));
  writeFileSync(join(home, 'pkg/create.md'), 'Help the user make a video.');
  process.env.TANGU_HOME = home;
  process.env.TANGU_REMOTE_MARK_SECRET = 'mark-for-tests';
  fake = await startFakeVideoServer();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: createHttpBrain({ cloudUrl: fake.url, token: 't' }), billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
  await runMigration();
  _resetPluginModesForTest();
  detach = undefined;
  attach('1.0.0');
  await session('mine', stampModeFingerprint({ mode: MODE, execMode: 'host', cwd: home }));
  await session('theirs', { mode: OTHER, execMode: 'host' });
  await session('task', { execMode: 'host' });
  await session('broken', '{not json');
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(videoTicketsRouter); app.use(sessionsRouter);
  srv = await new Promise<Server>((up) => { const s = app.listen(0, '127.0.0.1', () => up(s)); }); // 听全部地址时,别的程序可能正占着 127.0.0.1 上同一个端口号,请求会到它那里
  srv.keepAliveTimeout = 60_000; // 缺省 5 秒:机器忙时 fetch 会撞上刚被关掉的复用连接
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterEach(async () => {
  stopVideoTickets(); _resetPluginModesForTest();
  srv.closeAllConnections(); srv.close();
  await fake.close();
  rmSync(home, { recursive: true, force: true });
});
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};
const create = (sid: string, body: Record<string, unknown> = {}) => call('POST', `/agent/sessions/${sid}/video-tickets`, { plugins: [STUDIO], prompt: 'a cat walks', ...body });
const ids = async () => (await query<any[]>(`SELECT id, session_id FROM video_tickets`)).map((r) => r.session_id);

describe('插件建单', () => {
  it('在自己模式的会话里建出一张草稿,没有开拍;没点名模型用默认的', async () => {
    const r = await create('mine', { params: { duration: 8, nonsense: 1 }, first_frame: { data: PNG, name: 'opening.png' } });
    expect([r.status, r.body.ticket.state, r.body.ticket.prompt, r.body.ticket.params.duration, r.body.ticket.params.model]).toEqual([201, 'draft', 'a cat walks', 8, 'wan-hosted']);
    expect(r.body.ticket.frames.first.name).toBe('opening.png');
    expect(r.body.quote, '报价不在建单的回包里').toBeUndefined();
    const edited = await call('POST', `/agent/video-tickets/${r.body.ticket.id}/quote`, { plugins: [STUDIO], prompt: 'a dog runs', params: { count: 2 }, first_frame: null });
    expect([edited.body.ticket.prompt, edited.body.ticket.params.count, edited.body.ticket.frames]).toEqual(['a dog runs', 2, {}]);
    expect(fake.posts, '建单、改单都不会往外交').toHaveLength(0);
    expect(fake.jobs.size).toBe(0);
  });
  it.each([['theirs', 403], ['task', 403], ['broken', 403], ['nobody', 403]])('别的会话一律拒:%s', async (sid, status) => {
    const r = await create(sid);
    expect([r.status, r.body.code]).toEqual([status, 'not_your_mode']);
    expect((await call('GET', `/agent/sessions/${sid}/video-tickets?plugins=${STUDIO}`)).status).toBe(sid === 'nobody' ? 404 : 403);
    expect(await ids()).toEqual([]);
  });
  it('不说替哪个插件建:拒', async () => {
    expect((await create('mine', { plugins: undefined })).status).toBe(400);
    expect((await create('mine', { plugins: [] })).status).toBe(403);
  });
  it('别的会话里的单子:改、收、取图都拒', async () => {
    const { ticket } = (await create('mine', { first_frame: { data: PNG } })).body;
    await query(`UPDATE video_tickets SET session_id = 'task', source_session_id = 'task' WHERE id = ?`, [ticket.id]);
    expect((await call('POST', `/agent/video-tickets/${ticket.id}/quote`, { plugins: [STUDIO], prompt: 'mine now' })).status).toBe(403);
    expect((await call('POST', `/agent/video-tickets/${ticket.id}/dismiss`, { plugins: [STUDIO] })).status).toBe(403);
    expect((await call('GET', `/agent/video-tickets/${ticket.id}/frames/first?plugins=${STUDIO}`)).status).toBe(403);
    expect((await call('GET', `/agent/video-tickets/vt_00000000000000000000/frames/first?plugins=${STUDIO}`)).status).toBe(403);
    expect((await call('GET', '/agent/sessions/task/video-tickets')).body.tickets[0].prompt, '宿主自己的界面照旧').toBe('a cat walks');
  });
  it('远程来的请求不能替插件办事', async () => {
    const remote = { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'mark-for-tests' };
    const { ticket } = (await create('mine')).body;
    expect((await call('GET', `/agent/sessions/mine/video-tickets?plugins=${STUDIO}`, undefined, remote)).body.code).toBe('local_only');
    expect((await call('POST', `/agent/video-tickets/${ticket.id}/quote`, { plugins: [STUDIO], prompt: 'from afar' }, remote)).body.code).toBe('local_only');
    expect((await call('GET', '/agent/sessions/mine/video-tickets')).body.tickets[0].prompt).toBe('a cat walks');
  });
  it('坏图、超长描述拒,不留单子', async () => {
    expect((await create('mine', { first_frame: { data: 'https://example.com/a.png' } })).body.code).toBe('bad_frame');
    expect((await create('mine', { first_frame: 'a.png' })).body.code).toBe('bad_frame');
    expect((await create('mine', { prompt: 'x'.repeat(5001) })).body.code).toBe('prompt_too_long');
    expect(await ids()).toEqual([]);
  });
});

describe('对话里画过的图', () => {
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const drew = async (sid: string, id: string, files: unknown[], calls: unknown[] = [], results: unknown[] = [], at = 1000) => {
    await query(`INSERT INTO chat_messages (id, session_id, role, content, tool_calls, tool_results, display_files, timestamp) VALUES (?, ?, 'model', '', ?, ?, ?, ?)`,
      [id, sid, JSON.stringify(calls), JSON.stringify(results), JSON.stringify(files), at]);
  };
  const call1 = (id: string, name: string, args: Record<string, unknown>) => ({ id, function: { name, arguments: JSON.stringify(args) } });
  const list = (sid: string, plugin = STUDIO) => call('GET', `/agent/sessions/${sid}/pictures?plugins=${plugin}`);
  const file = async (sid: string, id: string) => { const r = await fetch(`${base}/agent/sessions/${sid}/pictures/${encodeURIComponent(id)}?plugins=${STUDIO}`, { headers: { Authorization: 'Bearer x' } }); return { status: r.status, type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) }; };

  it('一次画图调用一批,带描述和画幅;两条消息的调用编号一样也分得开;别的工具展示的文件不算', async () => {
    const at = (n: string) => join(home, n);
    for (const n of ['a1.png', 'a2.png', 'e1.png', 'mine.png']) writeFileSync(at(n), bytes);
    const f = (name: string, source?: string) => ({ name, mime: 'image/png', path: at(name), sha256: sha, ...(source ? { source } : {}) });
    await drew('mine', 'm2', [f('e1.png', 'edit_image')], [call1('call_0', 'edit_image', { prompt: '换成夜里' })], [{ tool_call_id: 'call_0', content: 'Edited 1 image(s), saved as e1.png.' }], 2000);
    await drew('mine', 'm1', [f('mine.png'), f('a1.png', 'generate_image'), f('a2.png', 'generate_image')], [call1('call_0', 'generate_image', { prompt: '潮水退下去', size: '16:9', n: 2, model: 'draw-1' })], [{ tool_call_id: 'call_0', content: 'Generated 2 image(s), shown in the chat (a1.png, a2.png).' }]);
    const { body } = await list('mine');
    expect(body.batches.map((b: any) => [b.id, b.prompt, b.ratio, b.model, b.edited, b.pictures.map((p: any) => p.name)])).toEqual([
      ['m1~call_0', '潮水退下去', '16:9', 'draw-1', false, ['a1.png', 'a2.png']], ['m2~call_0', '换成夜里', undefined, undefined, true, ['e1.png']],
    ]);
    const got = await file('mine', body.batches[0].pictures[0].id);
    expect([got.status, got.type, got.bytes.equals(bytes)]).toEqual([200, 'image/png', true]);
  });
  it('改过的、不在了的、没记校验值的、不是画图工具交的:不给字节', async () => {
    writeFileSync(join(home, 'changed.png'), Buffer.concat([bytes, Buffer.from('!')]));
    writeFileSync(join(home, 'secret.txt'), 'top secret');
    await drew('mine', 'm1', [
      { name: 'changed.png', path: join(home, 'changed.png'), sha256: sha, source: 'generate_image' }, { name: 'gone.png', path: join(home, 'gone.png'), sha256: sha, source: 'generate_image' },
      { name: 'secret.txt', path: join(home, 'secret.txt'), source: 'generate_image' }, { name: 'secret.txt', path: join(home, 'secret.txt'), sha256: createHash('sha256').update('top secret').digest('hex'), source: 'generate_image' },
      { name: 'shown.png', path: join(home, 'changed.png'), sha256: sha },
    ]);
    for (const i of [0, 1, 2, 3, 4, 9]) expect((await file('mine', `m1~${i}`)).status, `第 ${i} 个`).toBe(404);
  });
  it('别的会话、远程、没说替谁:拒;坏记录当没有', async () => {
    await drew('task', 'm1', [{ name: 'a.png', dataUrl: PNG, source: 'generate_image' }]);
    expect((await list('task')).body.code).toBe('not_your_mode');
    expect((await file('task', 'm1~0')).status).toBe(403);
    expect((await file('mine', 'm1~0')).status, '拿自己的会话号去取别的会话的消息').toBe(404);
    expect((await call('GET', '/agent/sessions/mine/pictures')).status).toBe(400);
    expect((await call('GET', `/agent/sessions/mine/pictures?plugins=${STUDIO}`, undefined, { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'mark-for-tests' })).body.code).toBe('local_only');
    await query(`INSERT INTO chat_messages (id, session_id, role, content, display_files, timestamp) VALUES ('bad', 'mine', 'model', '', '{oops', 1)`);
    await drew('mine', 'm3', [{ name: 'inline.png', dataUrl: PNG, source: 'generate_image' }]);
    const { body } = await list('mine');
    expect(body.batches.map((b: any) => [b.id, b.prompt])).toEqual([['m3', '']]);
    expect((await file('mine', body.batches[0].pictures[0].id)).type).toBe('image/png');
  });
});

describe('用新版本继续', () => {
  const go = (sid: string, fingerprint: unknown = pluginModeSpec(MODE)?.fingerprint, headers?: Record<string, string>) => call('POST', `/agent/sessions/${sid}/mode/continue`, { fingerprint }, headers);
  const denied = async () => modeEntryDenied(await config('mine'), 'turn');

  it('升级后不能发;点了之后能接着发,只换了指纹和给了哪些工具', async () => {
    const before = await config('mine');
    expect(before.modeGrant).toEqual({ host: ['generate_video', 'read_file'], own: [], approvalCeiling: 'readonly' });
    attach('2.0.0', { host: ['read_file', 'generate_video', 'generate_image'], ceiling: 'auto-edit' });
    expect(await denied()).toBe('mode_updated');
    const r = await go('mine');
    expect(r.status).toBe(200);
    const after = await config('mine');
    expect(await denied()).toBeNull();
    expect(after).toEqual({ ...before, modeFingerprint: pluginModeSpec(MODE)!.fingerprint, modeGrant: { host: ['generate_image', 'generate_video', 'read_file'], own: [], approvalCeiling: 'auto-edit' } });
    expect(r.body.agent_config).toEqual(after);
  });
  it('拒:远程、正在跑、排着队、用户看到的不是现在这份、不是插件模式', async () => {
    const seen = pluginModeSpec(MODE)!.fingerprint;
    attach('2.0.0');
    const before = await config('mine');
    expect((await go('mine', undefined, { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'mark-for-tests' })).body.code).toBe('local_only');
    expect((await go('mine', seen)).body.code).toBe('mode_changed');
    expect((await go('mine', null)).body.code).toBe('mode_changed');
    expect((await go('task')).body.code).toBe('not_a_plugin_mode');
    expect((await go('broken')).body.code).toBe('session_unreadable');
    expect((await go('nobody')).status).toBe(404);
    for (const status of ['running', 'queued']) {
      await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status) VALUES (?, 'mine', ?, 'tangu', ?)`, [status, USER, status]);
      expect((await go('mine')).body.code, status).toBe('running');
      await query(`DELETE FROM agent_runs WHERE id = ?`, [status]);
    }
    expect(await config('mine')).toEqual(before);
  });
  it('拒:不是官方、插件不在了', async () => {
    attach('2.0.0', { host: ['read_file'], official: false });
    expect((await go('mine')).body.code).toBe('not_official');
    detach!();
    expect((await go('mine', 'x')).body.code).toBe('mode_unavailable');
    expect((await go('theirs', 'x')).body.code).toBe('mode_unavailable');
  });
  it('普通的配置写口照旧改不了这几个键', async () => {
    const before = await config('mine');
    attach('2.0.0');
    const forged = { mode: OTHER, modeFingerprint: pluginModeSpec(MODE)!.fingerprint, modeGrant: { host: ['run_bash'], own: [], approvalCeiling: 'full-auto' }, notes: 'x' };
    for (const method of ['PATCH', 'PUT']) {
      await call(method, '/agent/sessions/mine/config', forged);
      const { mode, modeFingerprint, modeGrant } = await config('mine');
      expect({ mode, modeFingerprint, modeGrant }, method).toEqual({ mode: before.mode, modeFingerprint: before.modeFingerprint, modeGrant: before.modeGrant });
    }
    expect(await denied()).toBe('mode_updated');
  });
});
