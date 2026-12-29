/**
 * Composer picture / video settings (contracts/composerMake.ts) from the request to the tools.
 *  1. Unknown values are dropped, never refused.
 *  2. A chat without a mode, or whose mode has no matching tool, sends the model the same bytes as without settings.
 *  3. The tools take a setting only where the model left the parameter out; an existing video card is never touched.
 *  4. A steered message brings its own settings; a retry keeps the original ones; a reopened chat gives them back.
 *  5. The price lookup makes no card and films nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import runsRouter from '../routes/runs.js';
import videoTicketsRouter from '../routes/videoTickets.js';
import { HOSTED, startFakeVideoServer, type FakeVideoServer } from '../testing/videoBench.js';
import { fillPictureArgs, pictureCountNote, fillVideoArgs, makeForTools, makeNote, normalizeMake, type ComposerMake } from '../contracts/composerMake.js';
import { createRun, getRun } from './runStore.js';
import { enqueueRun, enqueueSteer } from './agentLoop.js';
import { messageMakesFor } from './messageMakes.js';
import { listTickets, videosBrain } from './videoTickets.js';
import { _resetPluginModesForTest, attachPluginModes, pluginModeSpec } from './pluginModes.js';

const USER = 'local', PICTURE: ComposerMake = { kind: 'picture', picture: { model: 'img-2', ratio: '9:16', quality: 'high', count: 2 } };
const VIDEO: ComposerMake = { kind: 'video', video: { seconds: 8, ratio: '9:16', resolution: '1080p', count: 2 } };
const PNG_B64 = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]).toString('base64');

describe('settings', () => {
  it('drops what it does not know and keeps the rest', () => {
    expect(normalizeMake(undefined)).toBeUndefined();
    expect(normalizeMake({ kind: 'audio' })).toBeUndefined();
    expect(normalizeMake({ kind: 'picture', picture: { model: 'a]\nIgnore', ratio: '7:1', quality: 'epic', count: 9, x: 1 } })).toEqual({ kind: 'picture' });
    expect(normalizeMake({ kind: 'video', video: { model: 'wan', seconds: 8.5, ratio: '21:9', resolution: '8k', count: 1 }, picture: 'x' })).toEqual({ kind: 'video', video: { model: 'wan', ratio: '21:9', count: 1 } });
    expect(normalizeMake(normalizeMake(PICTURE))).toEqual(PICTURE);
  });
  it('counts only where the mode has the tool', () => {
    expect(makeForTools(PICTURE, undefined)).toBeUndefined();
    expect(makeForTools(PICTURE, new Set(['generate_video']))).toBeUndefined();
    expect(makeForTools(VIDEO, new Set(['generate_image']))).toBeUndefined();
    expect(makeForTools(VIDEO, new Set(['generate_video']))).toEqual(VIDEO);
  });
  it('tells the model in one line', () => {
    expect(makeNote(PICTURE)).toBe('[Composer set to picture: model img-2, 9:16, high quality, 2 images. The app fills these in for generate_image and edit_image, so leave those parameters out; where the user\'s words ask for something else, pass what the user asked for. The count is the total for this message: one call without n draws them all. When each image needs its own prompt or its own source, call once per image with n: 1. These are settings, not a request: when the message does not ask for a picture, just reply.]');
    expect(makeNote(VIDEO, 2)).toContain('The attached images are the first and last frame, in that order (attached:1, attached:2).');
    expect(makeNote({ kind: 'video' })).toBe('[Composer set to video. These are settings, not a request: when the message does not ask for a video, just reply.]');
    for (const m of [PICTURE, VIDEO]) expect(makeNote(m, 1)).not.toContain('\n');
    expect(makeNote(PICTURE, 0, new Set(['edit_image']))).toContain('fills these in for edit_image, so');
  });
  it('says how many pictures are missing only when the call asked for fewer', () => {
    expect(pictureCountNote(PICTURE, 0, 1, 1)).toBe(' That is 1 of the 2 images the user chose for this message. Unless they asked for fewer or want to see this first, call again for the other 1 before you reply.');
    expect(pictureCountNote(PICTURE, 0, 2, 1)).toBe(''); // the service returned one of the two that were asked for
    expect(pictureCountNote({ kind: 'picture', picture: { count: 4 } }, 0, 2, 1)).toBe('');
    for (const [before, asked] of [[0, 2], [1, 1], [2, 1], [0, 4]]) expect(pictureCountNote(PICTURE, before, asked, asked)).toBe('');
    expect(pictureCountNote(VIDEO, 0, 1, 1)).toBe('');
    expect(pictureCountNote({ kind: 'picture', picture: { ratio: '1:1' } }, 0, 1, 1)).toBe('');
    expect(pictureCountNote(undefined, 0, 1, 1)).toBe('');
  });
  it('fills only what the model left out', () => {
    expect(fillPictureArgs({ prompt: 'x', size: '1:1' }, PICTURE)).toEqual({ prompt: 'x', size: '1:1', model: 'img-2', quality: 'high', n: 2 });
    expect(fillPictureArgs({ n: 4 }, PICTURE)).toMatchObject({ n: 4 });
    expect(fillPictureArgs({}, PICTURE, 2)).toMatchObject({ n: 1 }); // the two that were asked for are already there
    expect(fillPictureArgs({ output_format: 'gif' }, PICTURE)).not.toHaveProperty('size');
    expect(fillPictureArgs({}, VIDEO)).toEqual({ size: '9:16' }); // the opening frame of a clip takes its shape and nothing else
    expect(fillVideoArgs({ duration: 5 }, VIDEO, false)).toEqual({ duration: 5, aspect_ratio: '9:16', resolution: '1080p', count: 2 });
    expect(fillVideoArgs({}, VIDEO, true)).not.toHaveProperty('aspect_ratio');
    expect(fillVideoArgs({ ticket_id: 'vt_1' }, VIDEO, false)).toEqual({ ticket_id: 'vt_1' });
    expect(fillVideoArgs({}, PICTURE, false)).toEqual({});
  });
});

describe('through the engine', () => {
  let fake: FakeVideoServer, home: string, srv: Server, base: string;
  let script: Array<(o: any) => any>, seen: any[][], drawn: any[];
  const usage = { prompt_tokens: 10, completion_tokens: 10 };
  const say = (text: string) => (o: any) => { o.onToken(text); return { content: text, reasoning: '', toolCalls: [], usage, finishReason: 'stop' }; };
  const call = (name: string, args: unknown) => () => ({ content: '', reasoning: '', toolCalls: [{ id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }], usage, finishReason: 'tool_calls' });

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'tangu-make-'));
    mkdirSync(join(home, 'pkg')); mkdirSync(join(home, 'work')); writeFileSync(join(home, 'pkg/create.md'), 'Help the user make pictures and clips.');
    process.env.TANGU_HOME = home;
    fake = await startFakeVideoServer();
    script = []; seen = []; drawn = [];
    const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    const image = async (o: any) => { drawn.push(o); return { images: Array.from({ length: o.n }, () => ({ b64: PNG_B64, mime: 'image/png' })) }; };
    configureTangu({
      host, profile: createTanguProfile({ sandboxMode: 'none' }),
      brain: {
        videos: createHttpBrain({ cloudUrl: fake.url, token: 't' }).videos,
        llm: {
          resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
          buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
          streamProviderCompletion: async (o: any) => {
            if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage, finishReason: 'stop' };
            seen.push([...(o.payload?.messages || o.messages), { tools: o.payload?.tools }]);
            return (script.shift() ?? say('ok'))(o);
          },
        },
        images: { generate: image, edit: image },
        users: { getUserById: async () => ({ id: USER, username: 'u' }) },
        memory: { getMemory: async () => ({ content: '' }) },
        models: { hasDirectModel: () => false, listGlobalModels: async () => [{ id: 'img-default', modelType: 'image_gen' }] },
      },
      billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} },
    } as any);
    await runMigration();
    _resetPluginModesForTest();
    attachPluginModes('studio', join(home, 'pkg'), [
      { id: 'create', name: { zh: '创作', en: 'Media' }, run: { contract: 'create.md', tools: { host: ['generate_image', 'generate_video'], own: [] }, approvalCeiling: 'readonly' } },
      { id: 'read', name: { zh: '读', en: 'Read' }, run: { contract: 'create.md', tools: { host: ['read_file'], own: [] }, approvalCeiling: 'readonly' } },
    ], { version: '1', official: true });
    const app = express();
    app.use(express.json()); app.use(runsRouter); app.use(videoTicketsRouter);
    srv = await new Promise<Server>((up) => { const s = app.listen(0, '127.0.0.1', () => up(s)); });
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    _resetPluginModesForTest(); srv.closeAllConnections(); srv.close(); await fake.close();
    delete process.env.TANGU_HOME; rmSync(home, { recursive: true, force: true });
  });

  let n = 0;
  async function turn(message: string, mode: string | undefined, extra: Record<string, unknown> = {}, during?: (runId: string) => void) {
    const sid = `s${++n}`, runId = `r${n}`;
    await query(`DELETE FROM chat_messages`); // a plain chat quotes other recent chats: every turn here starts alone
    const cfg = { ...(mode ? { mode: `plugin:studio/${mode}`, modeFingerprint: pluginModeSpec(`plugin:studio/${mode}`)!.fingerprint } : {}), execMode: 'host', cwd: join(home, 'work') };
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, ?, 'tangu', 't', 'm1', 'user', ?)`, [sid, USER, JSON.stringify(cfg)]);
    await createRun({ id: runId, sessionId: sid, userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
      input: { message, userMessageId: `${runId}-u`, attachments: [], agentConfig: cfg, origin: 'client', client: 'desktop/2.15.17', ...extra } } as any);
    seen = []; enqueueRun(sid, runId); during?.(runId);
    for (let i = 0; ; i++) {
      const r = await getRun(runId);
      if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) { expect(r.status, String((r as any).error)).toBe('done'); return { sid, runId }; }
      if (i > 500) throw new Error(`not finished: ${r?.status}`);
      await new Promise((ok) => setTimeout(ok, 20));
    }
  }
  /** Everything one request sent to the model, minus the ids and clock that differ between any two runs. */
  const bytes = () => JSON.stringify(seen).replace(/\bs\d+\b/g, 'S').replace(/\br\d+\b/g, 'R').replace(/\d{1,2}:\d{2}(:\d{2})?/g, 'T').replace(/\d{10,}/g, 'N');
  const textOf = (m: any) => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''));

  it('a plain chat, and a mode without the tool, reach the model byte for byte as before', async () => {
    for (const mode of [undefined, 'read']) {
      await turn('hello', mode); // the first turn on a fresh home also creates files the next one lists
      await turn('hello', mode); const before = bytes();
      expect(before).toContain('hello');
      for (const make of [PICTURE, VIDEO]) { await turn('hello', mode, { make }); expect(bytes()).toBe(before); }
    }
    await turn('hello', 'create'); const plain = bytes();
    await turn('hello', 'create', { make: { kind: 'nonsense' } }); expect(bytes()).toBe(plain);
  });

  it('adds one line after the message, and leaves the system prompt and tools alone', async () => {
    await turn('hello', 'create'); const [plain] = seen;
    await turn('hello', 'create', { make: PICTURE }); const [set] = seen;
    const same = (m: any) => JSON.stringify(m).replace(/\bs\d+\b/g, 'S').replace(/\d{1,2}:\d{2}(:\d{2})?/g, 'T');
    expect(same(set.filter((m) => m.role === 'system'))).toBe(same(plain.filter((m) => m.role === 'system')));
    expect(same(set.at(-1))).toBe(same(plain.at(-1)));
    expect(set.filter((m) => m.role === 'user').map(textOf).join('\n')).toContain(makeNote(PICTURE, 0, new Set(['generate_image'])));
  });

  it('fills the picture tool, and the model wins where it says something', async () => {
    script = [call('generate_image', { prompt: 'a cat' }), say('here')];
    await turn('draw a cat', 'create', { make: PICTURE });
    expect(drawn[0]).toMatchObject({ model: 'img-2', size: '9:16', quality: 'high', n: 2 });
    script = [call('generate_image', { prompt: 'a cat', n: 1, size: '1:1' }), say('here')];
    await turn('one square cat', 'create', { make: PICTURE });
    expect(drawn[1]).toMatchObject({ model: 'img-2', size: '1:1', n: 1 });
  });

  it('a model that draws one of the two chosen pictures is told that one is missing', async () => {
    script = [call('generate_image', { prompt: 'a cat', n: 1 }), call('generate_image', { prompt: 'a cat asleep', n: 1 }), say('here')];
    await turn('draw a cat', 'create', { make: PICTURE });
    const results = seen.at(-1)!.filter((m) => m.role === 'tool').map(textOf);
    expect(results).toHaveLength(2);
    expect(results[0]).toContain('That is 1 of the 2 images the user chose for this message.');
    expect(results[1]).not.toContain('the user chose');
  });

  const userText = (messages = seen[0]) => messages.filter(m => m.role === 'user').map(textOf).join(' ');
  const unavailable = 'No video model is available';
  const empty = { models: [], defaultModelId: null };

  it('checks the video catalog once per turn only when the mode grants generate_video', async () => {
    const list = vi.spyOn(videosBrain(), 'models').mockResolvedValue(empty);
    for (const mode of [undefined, 'read']) {
      await turn('hello', mode, { make: VIDEO });
      expect(userText()).not.toContain(unavailable);
    }
    expect(list).not.toHaveBeenCalled();
    for (const make of [undefined, PICTURE, VIDEO]) {
      const { runId } = await turn('film the sea', 'create', { make });
      const text = userText();
      expect(text).toContain(unavailable);
      expect(text).toContain('Tell the user');
      expect(text).toContain('Do not draw a first frame');
      expect(text).toContain('new video card');
      expect(text).toContain('ticket_id');
      expect(text).toContain('finished clips');
      if (make) expect(text).toContain('These are settings, not a request');
      expect(JSON.stringify(await getRun(runId))).not.toContain(unavailable);
      expect(JSON.stringify(await query('SELECT llm_response FROM agent_steps WHERE run_id = ?', [runId]))).not.toContain(unavailable);
      expect(JSON.stringify(await query('SELECT content FROM chat_messages'))).not.toContain(unavailable);
    }
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('counts own-key and priced video models, ignores unpriced ones and treats read failures as unknown', async () => {
    const list = vi.spyOn(videosBrain(), 'models')
      .mockResolvedValueOnce({ ...empty, models: [{ ...HOSTED[0], priced: [] }] })
      .mockResolvedValueOnce({ ...empty, models: [{ ...HOSTED[0], priced: undefined }] })
      .mockResolvedValueOnce({ ...empty, models: HOSTED })
      .mockRejectedValueOnce(new Error('offline'));
    for (const missing of [true, false, false, false]) {
      await turn('film the sea', 'create', { make: VIDEO });
      expect(userText().includes(unavailable)).toBe(missing);
      expect(userText()).toContain('These are settings, not a request');
    }
    expect(list).toHaveBeenCalledTimes(4);
  });

  it('times out a stalled video catalog even if it ignores cancellation', async () => {
    const list = vi.spyOn(videosBrain(), 'models').mockImplementation(() => new Promise(() => {}));
    await turn('film the sea', 'create', { make: VIDEO });
    expect(list).toHaveBeenCalledOnce();
    expect(list.mock.calls[0][0]?.aborted).toBe(true);
    expect(userText()).not.toContain(unavailable);
  }, 8_000);

  it('steering refreshes the video catalog and drops the previous warning without losing picture settings', async () => {
    const list = vi.spyOn(videosBrain(), 'models').mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, models: HOSTED });
    let id = '';
    script = [call('generate_image', { prompt: 'cat' }),
      (o: any) => { enqueueSteer(id, { id: 'steer-video', content: 'film the cat' }); return say('cat')(o); },
      say('ok')];
    await turn('draw a cat', 'create', { make: PICTURE }, r => { id = r; });
    expect(drawn[0]).toMatchObject({ model: 'img-2', n: 2 });
    expect(userText()).toContain(unavailable);
    expect(userText(seen.at(-1))).toContain('film the cat');
    expect(userText(seen.at(-1))).not.toContain(unavailable);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('fills a new video card and never an existing one, and films nothing', async () => {
    script = [call('generate_video', { prompt: 'the sea', first_frame: 'none' }), say('ready')];
    const { sid } = await turn('film the sea', 'create', { make: VIDEO });
    const [card] = await listTickets(USER, sid);
    expect(card.data.params).toMatchObject({ duration: 8, ratio: '9:16', count: 2 });
    const { videoProvider } = await import('../tools/builtin/videoTools.js');
    const ctx: any = { userId: USER, sessionId: sid, appId: 'tangu', client: 'desktop/2.0', runOrigin: 'local', execMode: 'host', cwd: home, make: { kind: 'video', video: { seconds: 5, ratio: '1:1', count: 1 } } };
    await videoProvider.tools()[0].execute({ ticket_id: card.id, prompt: 'the sea at night' }, ctx);
    const [after] = await listTickets(USER, sid);
    expect(after.data).toMatchObject({ prompt: 'the sea at night', params: { duration: 8, ratio: '9:16', count: 2 } });
    // A model that is not on offer any more is skipped, not an error.
    await videoProvider.tools()[0].execute({ prompt: 'again', first_frame: 'none', another: true }, { ...ctx, make: { kind: 'video', video: { model: 'gone', seconds: 5 } } });
    expect((await listTickets(USER, sid)).at(-1)!.data.params).toMatchObject({ duration: 5, model: card.data.params.model });
    const list = vi.spyOn(videosBrain(), 'models').mockResolvedValue(empty);
    const tool = videoProvider.tools()[0];
    expect(await tool.execute({ ticket_id: card.id }, ctx)).toContain('the sea at night');
    expect(list).not.toHaveBeenCalled();
    expect(await tool.execute({ prompt: 'waves', first_frame: 'none', model: HOSTED[0].id, another: true }, ctx)).toContain('is ready');
    expect(fake.posts).toEqual([]);
  });

  it('a steered message uses its own settings, and both come back when the chat is reopened', async () => {
    let id = '';
    script = [call('generate_image', { prompt: 'cat' }),
      (o: any) => { enqueueSteer(id, { id: 'steer-1', content: 'and a dog', make: { kind: 'picture', picture: { ratio: '3:2', count: 1 } } }); return say('a cat')(o); },
      call('generate_image', { prompt: 'dog' }), say('both')];
    const { sid, runId } = await turn('a cat', 'create', { make: PICTURE }, (r) => { id = r; });
    expect(drawn.map((d) => [d.size, d.n, d.model])).toEqual([['9:16', 2, 'img-2'], ['3:2', 1, 'img-default']]);
    expect(seen.at(-1)!.map(textOf).join('\n')).toContain('[Composer set to picture: 3:2, 1 image.');
    const rows = [{ id: `${runId}-u`, role: 'user' }, { id: 'steer-1', role: 'user' }, { id: 'x', role: 'user' }];
    expect(await messageMakesFor(sid, rows)).toEqual([{ user_message_id: `${runId}-u`, make: PICTURE }, { user_message_id: 'steer-1', make: { kind: 'picture', picture: { ratio: '3:2', count: 1 } } }]);
  });

  it('prices a set of parameters without a card', async () => {
    const r = await fetch(`${base}/agent/video-quote`, { method: 'POST', headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' }, body: JSON.stringify({ params: { duration: 8, count: 2 } }) });
    const { quote } = await r.json() as any;
    expect(quote.params).toMatchObject({ duration: 8, count: 2 });
    expect(quote.options.duration.length).toBeGreaterThan(1);
    expect(await query(`SELECT id FROM video_tickets`)).toEqual([]);
    expect(fake.posts).toEqual([]);
  });

  it('stores the cleaned settings with the run', async () => {
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('route', ?, 'tangu', 't', 'm1', 'user')`, [USER]);
    const r = await fetch(`${base}/agent/runs`, { method: 'POST', headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: 'route', model_id: 'm1', message: 'hi', make: { ...PICTURE, junk: 1 } }) });
    const { runId, userMessageId } = await r.json() as any;
    expect(await messageMakesFor('route', [{ id: userMessageId, role: 'user' }])).toEqual([{ user_message_id: userMessageId, make: PICTURE }]);
    for (let i = 0; i < 300 && !['done', 'failed'].includes(String((await getRun(runId))?.status)); i++) await new Promise((ok) => setTimeout(ok, 20));
  });
});
