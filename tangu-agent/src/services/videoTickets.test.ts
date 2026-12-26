/** 视频单子:内存 SQLite + 真迁移 + 真路由 + 真 httpBrain / multiBrain,对面是假云端和假厂商(src/testing/videoBench.ts)。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import express from 'express';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { createMultiBrain } from '../adapters/standalone/multiBrain.js';
import { createProviderRegistry } from '../llm/providerRegistry.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import videoTicketsRouter from '../routes/videoTickets.js';
import { videoProvider } from '../tools/builtin/videoTools.js';
import { FAKE_MP4, startFakeVideoServer, type FakeVideoServer } from '../testing/videoBench.js';
import { createTicket, deleteSessionVideoTickets, resumeVideoTickets, stopVideoTickets, videoTiming } from './videoTickets.js';
import { setCloudTokenSource } from './cloudAccount.js';
import { SHOOT_PERMIT_MS, shootPermitText, type ShootClaim } from '../contracts/shootPermit.js';
import { createHmac, randomBytes } from 'node:crypto';
import { startHostChannel } from '../core/hostChannel.js';
import { refuseShoot, resetShootPermitsForTests } from './shootPermit.js';
import { PassThrough } from 'node:stream';
import type { VideoTicket, VideoTicketList } from '../contracts/videoTickets.js';

const USER = 'local';
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]).toString('base64')}`;
let fake: FakeVideoServer, home: string, cwd: string, srv: Server, base: string;
const saved = { ...videoTiming };

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-video-'));
  cwd = join(home, 'project');
  mkdirSync(cwd);
  process.env.TANGU_HOME = home;
  process.env.TANGU_REMOTE_MARK_SECRET = 'mark-for-tests';
  Object.assign(videoTiming, { pollMs: 10, maxWaitMs: 40, answerMs: 2_000 });
  fake = await startFakeVideoServer();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain = createMultiBrain(createHttpBrain({ cloudUrl: fake.url, token: 't' }), createProviderRegistry([
    { providerId: 'bailian', baseUrl: fake.url, apiKey: 'own', videoModelIds: ['wan3.0-video', 'mystery-video'] },
  ]));
  configureTangu({ host, brain, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) } as any);
  await runMigration();
  await resumeVideoTickets();
  for (const [id, parent] of [['main', null], ['child', 'main'], ['other', null]] as const) {
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, kind, parent_session_id) VALUES (?, ?, 'tangu', ?, 'user', ?)`, [id, USER, `title of ${id}`, parent]);
  }
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(videoTicketsRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterEach(async () => {
  stopVideoTickets();
  resetShootPermitsForTests();
  setCloudTokenSource(null);
  Object.assign(videoTiming, saved);
  srv.closeAllConnections(); srv.close();
  await fake.close();
  await new Promise((r) => setTimeout(r, 30));
  rmSync(home, { recursive: true, force: true });
});

const tool = videoProvider.tools({} as any)[0];
const ctxOf = (over: Record<string, unknown> = {}): any => ({
  userId: USER, sessionId: 'main', appId: 'tangu', client: 'desktop/2.0', runOrigin: 'local', execMode: 'host', cwd,
  listDisplayFiles: async () => [{ name: 'image-a.png', mime: 'image/png', dataUrl: PNG, source: 'generate_image' }], ...over,
});
const say = async (args: Record<string, unknown>, over?: Record<string, unknown>): Promise<string> => String(await tool.execute(args, ctxOf(over)));
const idIn = (text: string) => /vt_[0-9a-f]{20}/.exec(text)![0];
const card = async (args: Record<string, unknown> = {}, over?: Record<string, unknown>) => idIn(await say({ prompt: 'a cat walks', first_frame: 'image-a.png', ...args }, over));
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() as any };
};
const list = async (sid = 'main', headers?: Record<string, string>) => (await call('GET', `/agent/sessions/${sid}/video-tickets`, undefined, headers)).body as VideoTicketList;
const one = async (id: string) => (await list()).tickets.find((t) => t.id === id)!;
const quote = (id: string, body: unknown = {}, headers?: Record<string, string>) => call('POST', `/agent/video-tickets/${id}/quote`, body, headers);
const shoot = async (id: string, headers?: Record<string, string>) => {
  const q = (await quote(id)).body;
  return call('POST', `/agent/video-tickets/${id}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote?.id ?? null }, headers);
};
const until = async (id: string, ok: (t: VideoTicket) => boolean) => {
  for (let i = 0; i < 300; i++) { const t = await one(id); if (ok(t)) return t; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out: ${JSON.stringify(await one(id))}`);
};

const own = { model: 'bailian/wan3.0-video' };

describe('桌面拉起的引擎:开拍要一张凭证', () => {
  const KEY = 'c3'.repeat(32);
  const tunnel = { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'mark-for-tests' };
  /** 照桌面的样子接上 stdin 通道;key = null 是钥匙没到。 */
  const managed = async (key: string | null = KEY) => {
    const stdin = new PassThrough();
    expect(startHostChannel(stdin as any, { FORSION_HOST_STDIN: '1' })).toBe(true);
    if (key) { stdin.write(`${JSON.stringify({ shootKey: key })}\n`); await new Promise((r) => setImmediate(r)); }
  };
  const sign = (claim: ShootClaim, key = KEY, now = Date.now()) => {
    const exp = now + SHOOT_PERMIT_MS, nonce = randomBytes(16).toString('hex');
    return `${exp}.${nonce}.${createHmac('sha256', Buffer.from(key, 'hex')).update(shootPermitText(claim, exp, nonce)).digest('hex')}`;
  };
  const send = async (id: string, permit?: string, headers?: Record<string, string>) => {
    const q = (await quote(id, { look: true })).body;
    return call('POST', `/agent/video-tickets/${id}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote.id, permit }, headers);
  };
  const refused = { status: 403, body: { code: 'press_required' } };

  it('没有凭证、钥匙没到:不拍,单子还是没开拍的样子', async () => {
    const id = await card();
    await managed(null);
    expect(await send(id), '桌面太旧,不会交钥匙').toMatchObject({ status: 403, body: { code: 'app_outdated' } });
    await managed();
    expect(await send(id)).toMatchObject(refused);
    expect(await send(id, undefined, tunnel)).toMatchObject(refused);
    expect((await one(id)).state).toBe('draft');
    expect(fake.posts).toHaveLength(0);
  });
  it('凭证要对得上这张单子、这个版本、这份报价,没过期,是这把钥匙签的', async () => {
    await managed();
    const id = await card(), other = await card({ another: true });
    const { ticket: { rev }, quote: { quote: { id: quoteId } } } = (await quote(id, { look: true })).body;
    const good = { kind: 'press' as const, id, rev, quoteId };
    const press = (permit: unknown) => call('POST', `/agent/video-tickets/${id}/shoot`, { rev, quote_id: quoteId, permit });
    for (const permit of [
      sign({ ...good, id: other }), sign({ ...good, rev: rev + 1 }), sign({ ...good, quoteId: 'another' }), sign({ ...good, quoteId: null }),
      sign(good, 'd4'.repeat(32)), sign(good, KEY, Date.now() - 61_000), sign({ kind: 'relay', id }), 'junk', 7, null,
    ]) expect(await press(permit), String(permit)).toMatchObject(refused);
    expect(fake.posts).toHaveLength(0);
    const permit = sign(good);
    expect((await press(permit)).body.ticket.state).toBe('shooting');
    expect(await press(permit), '重发同一个请求:答在拍的那一次').toMatchObject({ status: 200, body: { ticket: { id } } });
    await until(id, (t) => t.state === 'done');
    expect(await press(permit), '拍完了再重发:答拍好的那一张,不说没拍').toMatchObject({ status: 200, body: { ticket: { id, state: 'done' } } });
    const again = sign(good), take = () => refuseShoot({}, { id, rev, quoteId }, again);
    expect([take(), take()], '一张只能用一次').toEqual([null, 'press_required']);
    expect(fake.posts).toHaveLength(1);
  });
  it('别的设备来的认请求头里的那一种,两种不能互相顶替', async () => {
    await managed();
    const id = await card();
    const { ticket: { rev }, quote: { quote: { id: quoteId } } } = (await quote(id, { look: true })).body;
    const relay = sign({ kind: 'relay', id }), press = sign({ kind: 'press', id, rev, quoteId });
    expect(await send(id, relay, tunnel)).toMatchObject(refused);
    expect(await send(id, press, { ...tunnel, 'x-forsion-shoot-permit': press })).toMatchObject(refused);
    expect(await send(id, undefined, { 'x-forsion-shoot-permit': relay })).toMatchObject(refused);
    expect(await send(id, undefined, { ...tunnel, 'x-forsion-shoot-permit': sign({ kind: 'relay', id: await card({ another: true }) }) })).toMatchObject(refused);
    expect(fake.posts).toHaveLength(0);
    expect((await send(id, undefined, { ...tunnel, 'x-forsion-shoot-permit': relay })).body.ticket.state).toBe('shooting');
  });
});

describe('generate_video 只写单', () => {
  it('写好一张卡就返回,没有碰过开拍接口', async () => {
    const text = await say({ prompt: 'a cat walks', first_frame: 'image-a.png', duration: 8 });
    expect(text).toMatch(/^Video card vt_[0-9a-f]{20} is ready: Wan 3\.0, 8s/);
    expect(text).toContain('Nothing has been filmed');
    const [t] = (await list()).tickets;
    expect(t).toMatchObject({ state: 'draft', prompt: 'a cat walks', params: { duration: 8, ratio: 'adaptive', firstFrame: true }, frames: { first: { name: 'image-a.png' } }, clips: [] });
    expect(fake.posts).toHaveLength(0);
  });
  it('没给首帧先退回去画;说了不要就照出卡', async () => {
    expect(await say({ prompt: 'x' })).toMatch(/^Error: No first_frame/);
    expect((await list()).tickets).toHaveLength(0);
    expect(await say({ prompt: 'x', first_frame: 'none', aspect_ratio: '9:16' })).toContain('no first frame');
    expect((await list()).tickets[0].params).toMatchObject({ firstFrame: false, ratio: '9:16' });
  });
  it('改参数改的是同一张;已有没拍的又不说明,不会多出一张', async () => {
    const id = await card();
    expect(await say({ prompt: 'another one', first_frame: 'none' })).toContain('already waiting');
    expect(await say({ ticket_id: id, duration: 10 })).toMatch(/^Updated video card/);
    expect((await list()).tickets.map((t) => [t.id, t.params.duration, t.prompt])).toEqual([[id, 10, 'a cat walks']]);
    await card({ another: true });
    expect((await list()).tickets).toHaveLength(2);
  });
  it('插件界面里那张空白单子不算「已经有一张在等」;写了字就算', async () => {
    const { row } = await createTicket({ userId: USER, sessionId: 'main', sourceSessionId: 'main', cwd: null }, { prompt: '', params: own });
    expect(await say({ prompt: 'a cat walks', first_frame: 'none' })).toMatch(/^Video card vt_/);
    expect((await list()).tickets).toHaveLength(2);
    const id = (await list()).tickets.find((t) => t.id !== row.id)!.id;
    await query(`DELETE FROM video_tickets WHERE id = ?`, [id]);
    await call('POST', `/agent/video-tickets/${row.id}/quote`, { prompt: 'my own words' });
    expect(await say({ prompt: 'another one', first_frame: 'none' })).toContain('already waiting');
  });
  it('记下 Agent 改了哪几项;只看预计不动它,用户自己一改就清掉', async () => {
    const id = await card();
    const revised = async () => (await call('GET', '/agent/sessions/main/video-tickets')).body.tickets.find((t: VideoTicket) => t.id === id).revised;
    expect(await revised(), '刚出的卡').toBeUndefined();
    await say({ ticket_id: id, duration: 8, prompt: 'a cat stops and looks back' });
    expect(await revised()).toEqual(['duration', 'prompt']);
    await call('POST', `/agent/video-tickets/${id}/quote`, {});
    expect(await revised(), '重新报价').toEqual(['duration', 'prompt']);
    await say({ ticket_id: id, count: 2 });
    expect(await revised(), '写最近那次').toEqual(['count']);
    await call('POST', `/agent/video-tickets/${id}/quote`, { params: { duration: 5 } });
    expect(await revised(), '用户自己改过').toBeUndefined();
  });
  it('超出模型能力的值收进来并告诉模型', async () => {
    const id = await card();
    expect(await say({ ticket_id: id, duration: 99 })).toContain('duration (now 30)');
  });
  it('不认别的会话的单子;带 ticket_id 不改东西 = 查状态', async () => {
    const id = await card();
    expect(await say({ ticket_id: id, duration: 9 }, { sessionId: 'other' })).toMatch(/^Error: There is no video card/);
    expect(await say({ ticket_id: id })).toContain('waiting for the user');
  });
  it('子会话要的卡摆在主会话里,写明是谁要的;两边都看得到', async () => {
    const id = await card({}, { sessionId: 'child' });
    expect((await list('main')).tickets[0]).toMatchObject({ id, sessionId: 'main', from: { sessionId: 'child', title: 'title of child' } });
    expect((await list('child')).tickets[0].from).toBeUndefined();
    expect((await list('other')).tickets).toEqual([]);
  });
  it('没人在看的时候留卡、发一条通知;有人看着不发', async () => {
    await card();
    expect(await query<any[]>('SELECT * FROM inbox_messages')).toHaveLength(0);
    await card({}, { sessionId: 'other', client: undefined, runOrigin: 'unattended' });
    const letters = await query<any[]>('SELECT * FROM inbox_messages');
    expect(letters).toHaveLength(1);
    expect(fake.posts).toHaveLength(0);
  });
  it('终端、子代理、计划模式、没接视频服务时没有这个工具', () => {
    const shown = (over: Record<string, unknown>) => tool.isEnabledFor!({} as any, ctxOf(over));
    expect(shown({})).toBe(true);
    expect(shown({ client: 'tui/2.0' })).toBe(false);
    expect(shown({ subAgentDepth: 1 })).toBe(false);
    expect(shown({ planMode: true })).toBe(false);
  });
});

describe('开拍', () => {
  it('点了才拍:交上去、等、下载、核对、放进 generated/', async () => {
    const id = await card({ count: 2 });
    const r = await shoot(id);
    expect(r.body.ticket.state).toBe('shooting');
    const t = await until(id, (x) => x.state === 'done');
    expect(t.clips.map((c) => c.state)).toEqual(['ready', 'ready']);
    expect(readFileSync(t.clips[0].file!.path)).toEqual(FAKE_MP4);
    expect(t.clips[0].file!.path.startsWith(join(cwd, 'generated'))).toBe(true);
    expect(readdirSync(join(cwd, 'generated')).every((n) => n.endsWith('.mp4'))).toBe(true);
    expect(fake.jobs.size).toBe(1);
    expect([...fake.jobs.values()][0].first).toBe(PNG);
    expect(await say({ ticket_id: id })).toContain(t.clips[1].file!.path);
    const bytes = await fetch(`${base}/agent/video-tickets/${id}/clips/0`, { headers: { Authorization: 'Bearer x', Range: 'bytes=4-7' } });
    expect([bytes.status, await bytes.text()]).toEqual([206, 'ftyp']);
  });
  it('连点两下只有一次拍摄', async () => {
    const id = await card();
    const q = (await quote(id)).body;
    const press = () => call('POST', `/agent/video-tickets/${id}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote.id });
    const both = await Promise.all([press(), press()]);
    expect(both.map((b) => b.body.ticket.state)).toEqual(['shooting', 'shooting']);
    await until(id, (x) => x.state === 'done');
    expect(fake.jobs.size).toBe(1);
    expect((await press()).body.code).toBe('not_draft');
  });
  it('点的时候卡已经变了:不拍,要再看一眼', async () => {
    const id = await card();
    const q = (await quote(id)).body;
    await say({ ticket_id: id, duration: 12 });
    expect(await call('POST', `/agent/video-tickets/${id}/shoot`, { rev: q.ticket.rev, quote_id: q.quote.quote.id })).toMatchObject({ status: 409, body: { code: 'changed' } });
    expect(fake.posts).toHaveLength(0);
  });
  it('云端收下了但回音丢了:用同一个请求键接上,只有一次拍摄', async () => {
    fake.behave.onPost = (_b, nth) => (nth === 1 ? 'drop' : undefined);
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    expect(fake.posts.length).toBeGreaterThan(1);
    expect(new Set(fake.posts.map((p) => p.request_id)).size).toBe(1);
    expect(fake.jobs.size).toBe(1);
  });
  it('云端拒了(报价过期、不够):退回可以开拍的卡,写上原因,给新报价;再点是新的一次', async () => {
    fake.behave.onPost = (_b, nth) => (nth === 1 ? { status: 402, body: { code: 'insufficient', error: 'Not enough quota.' } } : undefined);
    const id = await card();
    const r = await shoot(id);
    expect(r.body.ticket).toMatchObject({ state: 'draft', notice: { code: 'insufficient' }, clips: [] });
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    expect(fake.posts.map((p) => p.request_id)).toEqual([`${id}-1`, `${id}-2`]);
  });
  it('云端建好任务以后才报 503:不当成没收下,同一个请求键接着问', async () => {
    let first = true;
    fake.behave.onPost = () => (first ? (first = false, { status: 503, body: { code: 'server_error', error: 'try later' } }) : undefined);
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    expect([new Set(fake.posts.map((p) => p.request_id)).size, fake.posts.length, fake.jobs.size]).toEqual([1, 2, 1]);
  });

  it('交出去过、不知道收没收:后来登录失效也不退回卡片', async () => {
    let n = 0;
    fake.behave.onPost = () => (++n === 1 ? 'drop' : n < 4 ? { status: 401, body: { code: 'unauthorized', error: 'sign in' } } : undefined);
    const id = await card();
    await shoot(id);
    expect((await until(id, (x) => x.state !== 'shooting')).state).toBe('done');
    expect([new Set(fake.posts.map((p) => p.request_id)).size, fake.jobs.size]).toEqual([1, 1]);
  });

  it('连不上云端时点取消:没交出去过,直接收掉,网好了也不会再拍', async () => {
    const id = await card();
    const { body } = await call('POST', `/agent/video-tickets/${id}/quote`, {});
    const spare = fake; // 地址不变,先关掉
    await spare.close();
    await call('POST', `/agent/video-tickets/${id}/shoot`, { rev: body.ticket.rev, quote_id: body.quote.quote.id });
    const { body: after } = await call('POST', `/agent/video-tickets/${id}/cancel`, {});
    expect([after.ticket.state, after.ticket.clips.map((c: any) => c.state)]).toEqual(['dismissed', ['cancelled']]);
    expect(spare.posts).toEqual([]);
  });

  it('没拍成写原因;能回到卡片再来', async () => {
    fake.behave.clip = () => ({ state: 'failed', error: { code: 'content_rejected', message: '审核没过' } });
    const id = await card();
    await shoot(id);
    const t = await until(id, (x) => x.state === 'failed');
    expect(t.clips[0].error).toEqual({ code: 'content_rejected', message: '审核没过' });
    expect((await call('POST', `/agent/video-tickets/${id}/reopen`, {})).body.ticket).toMatchObject({ state: 'draft', clips: [] });
  });
  it('还在排队的能取消;已经在拍的「不等了」,拍完照样存', async () => {
    fake.behave.clip = () => ({ state: 'queued' });
    const a = await card();
    await shoot(a);
    await call('POST', `/agent/video-tickets/${a}/cancel`, {});
    expect(await until(a, (x) => x.state === 'dismissed')).toMatchObject({ clips: [{ state: 'cancelled' }] });
    let release = false;
    fake.behave.clip = () => ({ state: release ? 'ready' : 'running' });
    const b = await card();
    await shoot(b);
    await until(b, (x) => x.clips[0].state === 'running');
    expect((await call('POST', `/agent/video-tickets/${b}/cancel`, {})).body.ticket).toMatchObject({ state: 'shooting', notWaiting: true });
    release = true;
    expect(existsSync((await until(b, (x) => x.state === 'done')).clips[0].file!.path)).toBe(true);
  });
  it('引擎重启后接着等', async () => {
    let release = false;
    fake.behave.clip = () => ({ state: release ? 'ready' : 'running' });
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.clips[0].state === 'running');
    stopVideoTickets();
    await new Promise((r) => setTimeout(r, 60));
    release = true;
    expect((await one(id)).state).toBe('shooting');
    await resumeVideoTickets();
    await until(id, (x) => x.state === 'done');
    expect(fake.posts).toHaveLength(1);
  });
  it('下载到的不是视频:不落盘、不当拍好,接着重试', async () => {
    fake.behave.download = Buffer.from('<html>not a video at all</html>');
    const id = await card(own); // 自带 Key 的厂商不给校验值,只能看文件本身
    await shoot(id);
    await until(id, (x) => x.clips[0]?.state === 'saving' && !!x.trouble);
    fake.behave.download = FAKE_MP4.subarray(0, FAKE_MP4.length - 1);
    await new Promise((r) => setTimeout(r, 120));
    expect((await one(id)).clips[0].state).toBe('saving');
    expect(readdirSync(join(cwd, 'generated')).filter((n) => !n.startsWith('.'))).toEqual([]);
    fake.behave.download = undefined;
    await until(id, (x) => x.state === 'done');
  });
  it('同名文件已经在、内容不同:换个名字,不覆盖', async () => {
    const id = await card();
    mkdirSync(join(cwd, 'generated'));
    const taken = join(cwd, 'generated', `video-${id.slice(3, 11)}-1-1.mp4`);
    writeFileSync(taken, 'mine');
    await shoot(id);
    const t = await until(id, (x) => x.state === 'done');
    expect(readFileSync(taken, 'utf8')).toBe('mine');
    expect(t.clips[0].file!.name).toMatch(/-2\.mp4$/);
  });
  it('换了云端账号:不去查别人账号下的任务,换回来接着等', async () => {
    const jwt = (id: string) => `h.${Buffer.from(JSON.stringify({ userId: id })).toString('base64url')}.s`;
    let who = 'ann';
    setCloudTokenSource(() => jwt(who));
    fake.behave.clip = () => ({ state: 'running' });
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.clips[0].state === 'running');
    who = 'bob';
    await until(id, (x) => /different account/.test(x.trouble || ''));
    const polls = [...fake.jobs.values()][0].polls;
    await new Promise((r) => setTimeout(r, 100));
    expect([...fake.jobs.values()][0].polls).toBe(polls);
    fake.behave.clip = () => ({ state: 'ready' });
    who = 'ann';
    await until(id, (x) => x.state === 'done');
  });
});

describe('自带 Key', () => {
  it('不报价、不经过云端,照样要点开拍', async () => {
    const id = await card(own);
    const q = (await quote(id)).body.quote;
    expect([q.estimate, q.quote]).toEqual([{ source: 'own_key' }, null]);
    expect(q.options.model.map((o: any) => [o.value, o.estimate?.source])).toEqual([['wan-hosted', 'quota'], ['seed-hosted', 'quota'], ['bailian/wan3.0-video', 'own_key']]);
    expect(fake.vendorPosts).toHaveLength(0);
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    expect(fake.posts).toHaveLength(0);
    expect(fake.vendorPosts).toHaveLength(1);
    expect(fake.vendorPosts[0]).toMatchObject({ model: 'wan3.0-video', input: { media: [{ type: 'first_frame', url: PNG }] }, parameters: { ratio: 'adaptive', duration: 5, resolution: '720P' } });
  });
  it('厂商断了线不知道收没收:不重发,记没拍成', async () => {
    fake.behave.onVendorPost = () => 'drop';
    const id = await card(own);
    await shoot(id);
    const t = await until(id, (x) => x.state === 'failed');
    expect(t.clips[0].error?.code).toBe('submit_unknown');
    expect(fake.vendorPosts).toHaveLength(1);
  });
  it('厂商说忙(429):等一等再交,只成一条', async () => {
    fake.behave.onVendorPost = (_b, nth) => (nth < 3 ? { status: 429, body: { code: 'Throttling', message: 'busy' } } : undefined);
    const id = await card(own);
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    expect(fake.vendorTasks.size).toBe(1);
  });
  it('厂商审核没过:写成内容没过审', async () => {
    fake.behave.vendor = () => 'FAILED';
    const id = await card(own);
    await shoot(id);
    expect((await until(id, (x) => x.state === 'failed')).clips[0].error?.code).toBe('content_rejected');
  });
});

describe('卡片', () => {
  it('改描述、改参数会存下来;不够拍时没有报价 id', async () => {
    const id = await card();
    const r = await quote(id, { prompt: 'a dog walks', params: { duration: 8, resolution: '1080p', firstFrame: false } });
    expect(r.body.ticket).toMatchObject({ prompt: 'a dog walks', params: { duration: 8, resolution: '1080p', firstFrame: true } });
    fake.behave.estimate = () => ({ source: 'insufficient', canEnablePoints: true });
    expect((await quote(id)).body.quote).toMatchObject({ estimate: { source: 'insufficient', canEnablePoints: true }, quote: null });
  });
  it('只重新报价不动版本号(不会把另一端刚看到的卡顶掉)', async () => {
    const id = await card();
    const a = (await quote(id)).body.ticket.rev, b = (await quote(id)).body.ticket.rev;
    expect(b).toBe(a);
  });
  it('收起来、再拿回来', async () => {
    const id = await card();
    expect((await call('POST', `/agent/video-tickets/${id}/dismiss`, {})).body.ticket.state).toBe('dismissed');
    expect((await call('POST', `/agent/video-tickets/${id}/reopen`, {})).body.ticket.state).toBe('draft');
  });
  it('再来一条 / 接着拍:都是新的卡,跟在原来那条后面,不直接拍', async () => {
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.state === 'done');
    const again = (await call('POST', `/agent/video-tickets/${id}/derive`, { kind: 'again' })).body.ticket;
    expect(again).toMatchObject({ state: 'draft', anchorId: id, prompt: 'a cat walks', frames: { first: { name: 'image-a.png' } } });
    const next = (await call('POST', `/agent/video-tickets/${id}/derive`, { kind: 'next', last_frame: PNG })).body.ticket;
    expect(next).toMatchObject({ state: 'draft', anchorId: id, prompt: '', params: { firstFrame: true } });
    expect((await shoot(next.id)).body.code).toBe('prompt_missing');
    expect(fake.jobs.size).toBe(1);
  });
  it('正在拍的时候删会话:等它存进项目文件夹,再删单子', async () => {
    fake.behave.clip = (_i, polls) => ({ state: polls < 6 ? 'running' : 'ready' });
    const id = await card();
    await shoot(id);
    await until(id, (x) => x.clips[0].state === 'running');
    await deleteSessionVideoTickets('main');
    await query(`DELETE FROM chat_sessions WHERE id = 'main'`);
    // 先删单子、后删它的文件夹,两样都等
    const left = async () => (await query<any[]>(`SELECT id FROM video_tickets`)).length > 0 || existsSync(join(home, 'video-tickets', id));
    for (let i = 0; i < 200 && await left(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(await query<any[]>(`SELECT id FROM video_tickets`)).toEqual([]);
    expect([readdirSync(join(cwd, 'generated')).filter((f) => f.endsWith('.mp4')).length, existsSync(join(home, 'video-tickets', id))]).toEqual([1, false]);
  });

  it('厂商报错里的地址不给界面和模型看', async () => {
    fake.behave.clip = () => ({ state: 'failed', error: { code: 'upstream_failed', message: 'see https://bucket.example/x.mp4?Signature=abc for details' } });
    const id = await card();
    await shoot(id);
    expect((await until(id, (x) => x.state === 'failed')).clips[0].error!.message).toBe('see … for details');
    expect(await say({ ticket_id: id })).not.toContain('Signature');
  });

  it('删会话连单子一起删,成片留着', async () => {
    const id = await card();
    await shoot(id);
    const file = (await until(id, (x) => x.state === 'done')).clips[0].file!.path;
    await deleteSessionVideoTickets('main');
    expect((await list()).tickets).toEqual([]);
    expect([existsSync(file), existsSync(join(home, 'video-tickets', id))]).toEqual([true, false]);
  });
});
