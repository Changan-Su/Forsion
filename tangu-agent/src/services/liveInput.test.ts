import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as approvals from './approvals.js';
import * as relay from '../llm/quotaRelay.js';
import { DeliveryTracker } from './delivery.js';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { query } from '../core/db.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { runMigration } from '../db/migrate.js';
import { registerToolProvider, unregisterToolProvider } from '../tools/toolRegistry.js';
import type { ToolContext } from '../tools/toolTypes.js';
import runs from '../routes/runs.js';
import { createRun, getRun } from './runStore.js';
import { abortRun, cancelSteer, enqueueRun, enqueueSteer, waitForRunSettlement } from './agentLoop.js';
import { subscribe, type AgentEvent } from './eventBus.js';
import { effectiveRemote } from './remoteOrigin.js';
import { noteWorkspaceUpload } from './workspaceUploads.js';
import { markRecoveryHost } from './runProgress.js';
import { bindLiveInput, LiveInputRun, spokenAppRequest } from './liveInput.js';
import { resolveApproval } from './approvals.js';

let home: string, close: () => void, id: string;
let events: AgentEvent[], second: AgentEvent[], requests: any[][], modelCalls: number;
let sequence = 0;
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const users = (stream = events) => stream.filter(e => e.type === 'turn_boundary').flatMap(e => e.payload.userMessages);
const toolResult = () => events.find(e => e.type === 'tool_result')?.payload.result;
const rows = () => query<any[]>('SELECT * FROM chat_messages ORDER BY timestamp, rowid');

// Exercise the router and its authentication middleware without opening a socket.
function post(path: string, body: object, remote = false, token = 'fixture') {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const headers = { authorization: 'Bearer ' + token, ...(remote && { 'x-forsion-remote': 'lan' }) };
    let status = 200;
    runs({ method: 'POST', url: '/agent/runs/' + id + '/' + path, headers, body } as any, {
      status(code: number) { status = code; return this; },
      json(data: any) { resolve({ status, body: data }); },
    } as any, (err: any) => err ? reject(err) : resolve({ status: 404, body: {} }));
  });
}
const partial = (text: string, seq: number, remote = false) => post('partial', { text, seq, readerId: readerId(), utteranceId: 'item-' + users().length }, remote);

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'live-input-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_PLUGIN_MODES', '1');
  id = 'input-' + ++sequence;
  events = []; second = []; requests = []; modelCalls = 0;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'u' });
  close = () => db.close();
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'm' }, apiKey: 'test', baseUrl: 'test', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ tools: o.tools, messages: structuredClone(o.messages) }),
      streamProviderCompletion: async (o: any) => {
        const usage = { prompt_tokens: 10, completion_tokens: 5 };
        const done = { content: 'Done.', reasoning: '', toolCalls: [], usage, finishReason: 'stop' };
        if (!o.onToken) return done;
        if (!o.payload.tools) { modelCalls++; return done; }
        requests.push(o.payload.messages);
        if (requests.length > 1 || o.payload.tools.some((t: any) => t.function.name === 'live_session')) return done;
        return { content: '', reasoning: '', usage, finishReason: 'tool_calls',
          toolCalls: [{ id: 'c1', type: 'function', function: { name: 'fixture_input', arguments: '{}' } }] };
      },
    },
    users: { getUserById: async () => ({ id: 'u', username: 'fixture' }) },
    memory: { getMemory: async () => ({ content: '' }) },
    models: { hasDirectModel: () => false },
  };
  configureTangu({ host, brain, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['fixture_input', 'live_session', 'load_tools'] }),
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({}), calculateCost: async () => 0, logApiUsage: async () => {} } as any });
  await runMigration();
  await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S','u','tangu','test','m','user')");
});
afterEach(() => {
  markRecoveryHost(false);
  vi.restoreAllMocks();
  unregisterToolProvider('test:input');
  close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function run(execute: (ctx: ToolContext) => Promise<string>, caps: { liveInput: boolean; defaultTimeoutMs: number; hostModel?: boolean; persistPlaceholder?: string } = { liveInput: true, defaultTimeoutMs: 1_800_000 }, stopped = false, input: object = {}) {
  let called = false, failure: unknown;
  registerToolProvider({ id: 'test:input', origin: 'plugin', tools: () => [{
    name: 'fixture_input', mode: 'host', capabilities: { sideEffect: 'read', ...caps },
    definition: { type: 'function', function: { name: 'fixture_input', description: 'Read input', parameters: { type: 'object', properties: {} } } },
    isEnabledFor: (_p, ctx) => {
      if (ctx.liveInputRun || ctx.liveInput || ctx.say) failure = new Error('Capability exposed during discovery');
      return true;
    },
    execute: async (_args, ctx) => {
      called = true;
      try {
        expect(ctx.liveInputRun).toBeUndefined();
        if (caps.liveInput) expect(ctx.liveInput).toBeDefined();
        return await execute(ctx);
      } catch (e) { failure = e; throw e; }
    },
  }] });
  await createRun({ id, sessionId: 'S', userId: 'u', appId: 'tangu', modelId: 'm', assistantMessageId: id + '-a',
    input: { message: 'Start', ...input, origin: 'client', userMessageId: id + '-u', attachments: [],
      agentConfig: { cwd: home, execMode: 'host', approvalMode: 'full-auto', visionMode: 'off', compaction: { enabled: false } } } });
  const off = subscribe(id, ev => events.push(ev)), off2 = subscribe(id, ev => second.push(ev));
  try {
    enqueueRun('S', id);
    if (!await waitForRunSettlement(id, 25_000)) {
      abortRun(id);
      await waitForRunSettlement(id, 3000);
      throw new Error('The fixture run did not settle.');
    }
    if (failure) throw failure;
    const saved = await getRun(id);
    expect(saved?.status, saved?.error || undefined).toBe(stopped ? 'aborted' : 'done');
    expect(called).toBe(true);
  } finally { off(); off2(); }
}

it('keeps the final words verbatim and leaves questions, alternatives and sensitive text to normal routing', () => {
  for (const [first, app] of [
    ['在 Chatter 里给好友 Sakura 依次发三条消息，到了，在楼下，你慢慢来。', 'Chatter'],
    ['打开 Melody 的每日推荐，播放第三首歌。', 'Melody'],
    ['In Chat, send “Hi” to Sam.', 'Chat'], ['Open Music and find Yesterday', 'Music'],
  ]) expect(spokenAppRequest(first)).toEqual({ app, first });
  for (const text of ['在 Chat 里怎么给 Sam 发消息', '打开 Music 或者 Chat', '在 Chat 里给 Sam 发消息吗？',
    'In Chat, do not send it', 'Open Notes.txt and find this', 'In Chat, send this if ready',
    'In Chat, send ghp_' + 'T'.repeat(32), 'In Chat, send ' + 'a'.repeat(4000), 'Stop']) {
    expect(spokenAppRequest(text), text).toBeUndefined();
  }
});

it('keeps simple playback requests verbatim across a dictation break or a counted button press', () => {
  for (const [first, app] of [
    ['打开 Melody 的每日推荐。播放第，三首歌。', 'Melody'],
    ['帮我打开 Music 的歌单。播放第 24 首。', 'Music'],
    ['打开 Music 的播放列表。播放第二十四首。', 'Music'],
    ['在 Melody 里连按两次下一首。', 'Melody'],
    ['请在 Player 中连按2次底栏的下一首', 'Player'],
    ['In Player, press Next Track twice.', 'Player'],
  ]) expect(spokenAppRequest(first)).toEqual({ app, first });
  for (const first of [
    '在 Player 中不要连按两次下一首', '在 Player 里连按两次下一首吗', '在 Player 里连按两次发送',
    '在 Player 中连按两次下一首，再点击删除。', '打开 Music 的歌单。播放第，几首？',
    '打开 Music 的歌单。播放第三首，然后付款', '打开 Player 的付款。播放第三首。',
    '打开 Music 的歌单或专辑。播放第三首。', '打开 Music 的歌单并分享歌单。播放第三首。',
    '打开 Music 的删除列表并打开歌单。播放第三首。', '打开 Music 的歌单。播放第零首。',
    '打开 Music 的朋友发私信。播放第三首。', '打开 Music 的删除歌单。播放第三首。',
    'In Player, press next track twice if ready', 'In Player, press Pay twice.',
    '在 Player 里连按两次下一首。\n继续', '在 Player 里连按两次下一首或停止',
  ]) expect(spokenAppRequest(first), first).toBeUndefined();
});

it.each(['voice', 'typed', 'disabled', 'other owner', 'reject', 'unclear', 'unlisted', 'retry', 'steer'])(
  'routes only an enabled voice command through normal tool execution (%s)', async mode => {
    const message = mode === 'unclear' ? 'What is Chat?' : '在 Chat 里给 Sam 发一条消息，到了。';
    const calls: unknown[] = [];
    registerToolProvider({ id: 'test:input', origin: 'plugin', ownerPlugin: mode === 'other owner' ? 'other' : 'computer-use',
      tools: () => [{
        name: 'live_session', mode: 'host',
        capabilities: { directVoice: mode !== 'disabled', liveInput: true, hostModel: true, approval: 'command',
          sideEffect: 'system', concurrencyKey: 'computer-use', parallel: false },
        definition: { type: 'function', function: { name: 'live_session', description: 'Listen', parameters: {
          type: 'object', required: ['first'], properties: { app: { type: 'string' }, first: { type: 'string' } } } } },
        execute: async (args, ctx) => {
          calls.push([args, requests.length, ctx.liveInput?.voice]);
          const input = ctx.liveInput!.open();
          ctx.say!('Ready.');
          input.close();
          return 'finished';
        },
      }] });
    await createRun({ id, sessionId: 'S', userId: 'u', appId: 'tangu', modelId: 'm', assistantMessageId: id + '-a',
      input: { message, origin: 'client', userMessageId: id + '-u', attachments: [],
        ...(mode === 'retry' && { retryOf: 'prior' }),
        ...(mode !== 'typed' && { ephemeralHint: 'Voice call: speak briefly.', voiceCall: true }),
        agentConfig: { cwd: home, execMode: 'host', approvalMode: mode === 'reject' ? 'auto-edit' : 'full-auto',
          toolsStrict: true, toolsMode: 'allow', toolsList: mode === 'unlisted' ? ['load_tools'] : ['live_session', 'load_tools'],
          visionMode: 'off', compaction: { enabled: false } } } });
    let steered = false;
    const off = subscribe(id, e => {
      events.push(e);
      if (mode === 'steer' && !steered && e.type === 'status' && e.payload.iteration === 0) {
        steered = enqueueSteer(id, { id: 'stop', content: 'stop' });
      }
      if (e.type === 'approval_request') resolveApproval(e.payload.approvalId, { action: 'reject' });
    });
    try {
      enqueueRun('S', id);
      expect(await waitForRunSettlement(id, 10_000)).toBe(true);
      const saved = await getRun(id);
      expect(saved?.status, saved?.error || undefined).toBe('done');
      expect(steered).toBe(mode === 'steer');
      expect(calls).toEqual(mode === 'voice' ? [[{ app: 'Chat', first: message }, 0, true]] : []);
      expect(events.filter(e => e.type === 'approval_request')).toHaveLength(mode === 'reject' ? 1 : 0);
      if (mode === 'voice') {
        expect(events.filter(e => e.type === 'tool_call')).toHaveLength(1);
        expect(events.filter(e => e.type === 'usage')).toHaveLength(1);
        expect(requests).toHaveLength(1);
        expect(requests[0].find(m => m.role === 'tool')?.content).toBe('finished\n\nReady.');
      } else if (mode !== 'reject') expect(requests[0].some(m => m.role === 'tool')).toBe(false);
    } finally { off(); abortRun(id); }
  });

it('persists before delivery, publishes once and places finals after the result in both histories', async () => {
  markRecoveryHost();
  let retained!: ToolContext;
  const ids: string[] = [];
  await run(async ctx => {
    retained = ctx;
    const input = ctx.liveInput!.open();
    expect(() => ctx.liveInput!.open()).toThrow();
    const waiting = input.next(ctx.signal);
    const r = await post('steer', { message: 'first' });
    expect(r.body).toMatchObject({ ok: true, delivered: 'tool', userMessageId: expect.any(String) });
    ids.push(r.body.userMessageId);
    const first = await waiting;
    expect(first).toEqual({ text: 'first', final: true, seq: expect.any(Number) });
    expect((await rows()).at(-1)).toMatchObject({ id: ids[0], role: 'user', content: 'first' });
    expect(users()).toEqual([{ id: ids[0], content: 'first' }]);
    expect(users(second)).toEqual(users());
    expect(cancelSteer(id, ids[0])).toBe(false);
    expect((await post('steer', { flush: true })).body).toEqual({ ok: true });
    expect(ctx.userTurnSignal?.aborted).toBe(false);
    expect(ctx.signal?.aborted).toBe(false);
    expect(enqueueSteer(id, { id: 'second-id', content: 'second' })).toBe(true);
    ids.push('second-id');
    const next = await input.next();
    expect(next).toMatchObject({ text: 'second', final: true });
    expect(next.seq).toBeGreaterThan(first.seq);
    ids.push((await post('steer', { message: 'unread' })).body.userMessageId);
    input.close();
    expect(ctx.userTurnSignal?.aborted).toBe(true);
    const reopened = ctx.liveInput!.open();
    ids.push((await post('steer', { message: 'reopened' })).body.userMessageId);
    expect((await reopened.next()).text).toBe('reopened');
    expect(enqueueSteer(id, { id: 'last-id', content: 'last' })).toBe(true);
    ids.push('last-id');
    return 'handled';
  });
  expect(users().map(m => m.id)).toEqual(ids);
  expect(users(second)).toEqual(users());
  const tail = requests[1].slice(requests[1].findIndex(m => m.tool_call_id === 'c1'));
  expect(tail.map(m => [m.role, m.content])).toEqual([
    ['tool', 'handled'], ['user', 'first'], ['user', 'second'], ['user', 'unread'], ['user', 'reopened'], ['user', 'last'],
  ]);
  const saved = await rows();
  expect(saved.slice(1, -1).map(m => m.id)).toEqual([id + '-a', ...ids]);
  expect(JSON.parse(saved[1].tool_results)[0].content).toBe('handled');
  expect(() => retained.liveInput!.open()).toThrow();
  expect(() => retained.say!('late')).toThrow();
  expect((await partial('late', 99)).body).toEqual({ accepted: false });
});

it('keeps only the newest partial, rejects stale, oversized or malformed input and never records drafts', async () => {
  const draft = 'temporary-draft';
  await run(async ctx => {
    expect((await partial(draft, 0)).body).toEqual({ accepted: false });
    const input = ctx.liveInput!.open();
    expect((await partial(draft, 1)).body.accepted).toBe(true);
    expect((await partial('x'.repeat(2000), 3)).body.accepted).toBe(true);
    expect((await partial(draft, 2)).body.accepted).toBe(false);
    expect((await partial('x'.repeat(2001), 4)).status).toBe(400);
    expect((await partial(' ', 4)).status).toBe(400);
    expect((await partial(draft, 1.2)).status).toBe(400);
    expect((await post('partial', { text: draft, seq: 4, attachments: [{}] })).status).toBe(400);
    expect(await input.next()).toEqual({ text: 'x'.repeat(2000), seq: 3, final: false });
    await partial(draft, 4);
    await post('steer', { message: 'final' });
    expect(await input.next()).toMatchObject({ text: 'final', final: true });
    const waiting = input.next();
    input.close();
    await expect(waiting).rejects.toThrow();
    await expect(input.next()).rejects.toThrow();
    expect((await partial(draft, 6, true)).body.accepted).toBe(false);
    expect(effectiveRemote({ runId: id })).toBeUndefined();
    return 'ok';
  });
  expect(JSON.stringify([events, requests, await rows(), await query('SELECT * FROM agent_run_events')])).not.toContain(draft);
});

it.each(['steer', 'partial'])('checks authentication, ownership and unknown modes for %s', async path => {
  const body = { text: 'received', message: 'received', seq: 1 };
  expect((await post(path, body, true, 'invalid')).status).toBe(401);
  expect((await post(path, body, true)).status).toBe(404);
  vi.spyOn(deps().state, 'getRunForUser').mockResolvedValue({ session_id: 'S' } as any);
  vi.spyOn(deps().state, 'getAgentConfig').mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce({ mode: 'plugin:missing/mode' });
  expect((await post(path, body, true)).body.code).toBe('session_unreadable');
  expect((await post(path, body, true)).body.code).toBe('mode_unavailable');
  expect(effectiveRemote({ runId: id })).toBeUndefined();
});

it.each(['steer', 'partial'])('taints the run before a remote %s reaches a waiting reader', async path => {
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    const body = { text: 'received', message: 'received', seq: 1, readerId: readerId(), utteranceId: 'first' };
    const waiting = input.next().then(m => [m.text, effectiveRemote({ runId: id })?.via]);
    expect((await post(path, body, true)).status).toBe(200);
    expect(await waiting).toEqual(['received', 'lan']);
    return 'ok';
  });
});

it('does not expose capabilities or change ordinary steering when not declared', async () => {
  await run(async ctx => {
    expect(ctx.liveInput).toBeUndefined();
    expect(ctx.say).toBeUndefined();
    expect((await partial('unused', 1)).body).toEqual({ accepted: false });
    const r = await post('steer', { message: 'ordinary' });
    expect(r.body).toEqual({ ok: true, userMessageId: expect.any(String) });
    expect(ctx.userTurnSignal?.aborted).toBe(true);
    expect(users()).toEqual([]);
    return 'ok';
  }, { liveInput: false, defaultTimeoutMs: 0 });
  expect(users().map(m => m.content)).toEqual(['ordinary']);
});

it('routes attachments, separate images and pending workspace uploads through normal steering', async () => {
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    for (const extra of [{ attachments: [{ name: 'file.txt' }] }, { images: [{ name: 'photo.png' }] }, {}]) {
      if (!Object.keys(extra).length) noteWorkspaceUpload('S', join(home, 'file.txt'), { remote: false });
      expect((await post('steer', { message: 'ordinary', ...extra })).body.delivered).toBeUndefined();
    }
    expect(ctx.userTurnSignal?.aborted).toBe(true);
    expect(users()).toEqual([]);
    const waiting = input.next();
    input.close();
    await expect(waiting).rejects.toThrow();
    return 'ok';
  });
  expect(users()).toHaveLength(3);
  expect((await rows()).filter(m => m.role === 'user' && m.attachments)).toHaveLength(2);
});

it('rejects a pending read immediately on run abort', async () => {
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    const pending = input.next();
    abortRun(id);
    await expect(pending).rejects.toThrow();
    return 'stopped';
  }, undefined, true);
});

it('cancels one wait without consuming a final and closes the reader on return', async () => {
  let after!: Promise<unknown>;
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    const ac = new AbortController();
    const pending = input.next(ac.signal);
    await expect(input.next()).rejects.toThrow();
    ac.abort();
    await expect(pending).rejects.toThrow();
    vi.spyOn(deps().state, 'insertUserMessage').mockRejectedValueOnce(new Error('unavailable'));
    expect((await post('steer', { message: 'failed' })).status).toBe(500);
    expect(users()).toEqual([]);
    await post('steer', { message: 'preserved' });
    await expect(input.next(ac.signal)).rejects.toThrow();
    expect((await input.next()).text).toBe('preserved');
    after = input.next().catch(e => e);
    return 'ok';
  });
  expect(await after).toBeInstanceOf(Error);
});

it('masks speech before publishing, enforces both limits and appends once to the result', async () => {
  const secret = 'ghp_' + 'T'.repeat(32);
  await run(async ctx => {
    expect(() => ctx.say!('x'.repeat(401))).toThrow();
    ctx.say!('value ' + secret);
    ctx.say!('x'.repeat(400));
    for (let i = 2; i < 60; i++) ctx.say!(('line-' + i).padEnd(400, '界'));
    expect(() => ctx.say!('overflow')).toThrow();
    return 'result';
  });
  const said = events.filter(e => e.type === 'tool_say').map(e => e.payload);
  expect(said).toHaveLength(60);
  expect(said[0]).toEqual({ callId: 'c1', text: expect.stringMatching(/^value \{\{API_KEY_/) });
  expect(JSON.stringify([events, requests, await rows()])).not.toContain(secret);
  const text = said.map(s => s.text).join('\n');
  expect(toolResult()).toBe('result\n\n' + text);
  expect(requests[1].find(m => m.tool_call_id === 'c1').content).toBe(toolResult());
});

it('renews the model allowance only on reading a final and stops at 600', async () => {
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    const ask = () => ctx.askModel!({ instructions: '', text: 'check' });
    for (let n = 0; n < 10; n++) {
      for (let i = 0; i < 60; i++) await ask();
      await expect(ask()).rejects.toThrow('60');
      await partial('hint', n * 3 + 1);
      expect((await input.next()).final).toBe(false);
      await expect(ask()).rejects.toThrow('60');
      await post('steer', { message: 'turn-' + n });
      await expect(ask()).rejects.toThrow('60');
      expect((await input.next()).final).toBe(true);
    }
    await expect(ask()).rejects.toThrow('600');
    input.close();
    await expect(ask()).rejects.toThrow();
    return 'ok';
  }, { liveInput: true, hostModel: true, defaultTimeoutMs: 1_800_000 });
  expect(modelCalls).toBe(600);
});

it('shares only delivered finals with the listening tool, in order and without drafts', async () => {
  const live = new LiveInputRun(async () => {}, () => false, true);
  live.heard('first');
  const signal = new AbortController().signal;
  const owner = bindLiveInput(live, 'owner', signal).liveInput;
  const other = bindLiveInput(live, 'other', signal).liveInput;
  const reader = owner.open();
  live.partial('draft', 1, live.readerId!, 'one');
  expect((await reader.next()).final).toBe(false);
  await live.offer('second', async () => {}, () => {}, () => {});
  await live.offer('third', async () => {}, () => {}, () => {});
  expect(owner.said).toEqual(['first']);
  expect((await reader.next()).text).toBe('second');
  expect(owner.said).toEqual(['first', 'second']);
  expect((await reader.next()).text).toBe('third');
  expect(owner.said).toEqual(['first', 'second', 'third']);
  expect(other.said).toEqual(['first']);
  reader.close();
});

it('releases the reader and requeues in-flight writes in order on timeout', async () => {
  const run = new LiveInputRun(async () => {}, () => false);
  const stop = new AbortController();
  const a = bindLiveInput(run, 'a', stop.signal);
  const b = bindLiveInput(run, 'b', new AbortController().signal);
  const input = a.liveInput.open();
  expect(() => b.liveInput.open()).toThrow();
  const pending = input.next();
  const order: string[] = [];
  for (const text of ['one', 'two']) {
    run.offer(text, async () => { order.push('write ' + text); }, () => order.push('taken'), () => order.push('queue ' + text));
  }
  stop.abort(new Error('timeout'));
  const other = b.liveInput.open();
  await expect(pending).rejects.toThrow('timeout');
  await a.settle();
  expect(order).toEqual(['write one', 'queue one', 'write two', 'queue two']);
  expect(() => a.say('late')).toThrow();
  expect(run.partial('new reader', 1, run.readerId!, 'other')).toBe(true);
  expect((await other.next()).text).toBe('new reader');
  other.close();
});

it('uses the declared tool timeout to interrupt next and preserves speech on failure', async () => {
  await run(async ctx => {
    const input = ctx.liveInput!.open();
    ctx.say!('waiting');
    await expect(input.next()).rejects.toThrow();
    expect(ctx.signal?.aborted).toBe(true);
    return 'timeout observed';
  }, { liveInput: true, defaultTimeoutMs: 40 });
  expect(toolResult()).toBe('timeout observed\n\nwaiting');
});

it('1 revokes the approval and turn of sibling actions on direct delivery', async () => {
  const gate = vi.spyOn(approvals, 'gateToolCall');
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    const [, , context, approval] = gate.mock.calls.find(([, call]) => call.id === 'c1')!;
    expect(context.approvalTurnIsCurrent?.()).toBe(true);
    const waiting = reader.next();
    await post('steer', { message: 'Do not send it' });
    await waiting;
    expect(approval?.aborted).toBe(true);
    expect(context.approvalTurnIsCurrent?.()).toBe(false);
    expect(ctx.userTurnSignal?.aborted).toBe(false);
    return 'ok';
  });
});

it.each([{ newTopic: true }, { make: { kind: 'picture', picture: { count: 2 } } }])('2 hands structured steering to the model (%j)', async extra => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    const response = await post('steer', { message: 'A new task', ...extra });
    expect(response.body.delivered).toBeUndefined();
    expect(ctx.userTurnSignal?.aborted).toBe(true);
    await expect(reader.next()).rejects.toThrow();
    return 'ok';
  });
  expect(users()[0]).toMatchObject({ content: 'A new task', ...('make' in extra ? extra : {}) });
  if ('newTopic' in extra) expect(JSON.stringify(requests[1])).toContain('<new_topic>');
});

it('3 a file releases an unbounded reader without aborting the tool', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    let closed = false;
    const pending = reader.next(ctx.signal).catch(() => { closed = true; });
    await post('steer', { message: 'use this', attachments: [{ name: 'note.txt' }] });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(closed).toBe(true);
    await pending;
    expect(ctx.signal?.aborted).toBe(false);
    return 'ok';
  });
});

it('25 keeps consumed, unread, attached and subsequent text in user order', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    await post('steer', { message: 'one' });
    await reader.next();
    await post('steer', { message: 'two' });
    await post('steer', { message: 'three', attachments: [{ name: 'note.txt' }] });
    await post('steer', { message: 'four' });
    return 'ok';
  });
  const ordered = ['one', 'two', 'three', 'four'];
  expect(users().map(m => m.content)).toEqual(ordered);
  expect(requests[1].filter(m => m.role === 'user').slice(-4).map(m => m.content)).toEqual(ordered);
  expect((await rows()).filter(m => m.role === 'user').slice(-4).map(m => m.content)).toEqual(ordered);
});

it('26 updates delivery intent even when the reader consumed every final', async () => {
  const request = vi.spyOn(DeliveryTracker.prototype, 'request');
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    await post('steer', { message: 'Forget the image, just answer in text.' });
    await reader.next();
    return 'ok';
  });
  expect(request.mock.calls.filter(([s]) => s === 'Forget the image, just answer in text.')).toHaveLength(1);
});

it('9 suppresses private speech in events and stored results', async () => {
  await run(async ctx => { ctx.say!('personal excerpt'); return 'private'; },
    { liveInput: true, defaultTimeoutMs: 0, persistPlaceholder: '[private]' });
  expect(toolResult()).toBe('[private]');
  expect(JSON.stringify([events, second, await rows(), await query('SELECT * FROM agent_run_events')])).not.toContain('personal excerpt');
});

it('12 sends the tool request through the active quota fallback', async () => {
  vi.spyOn(relay, 'relaySettings').mockReturnValue({ fallback: 'backup', ask: false });
  const resolve = vi.spyOn(deps().brain.llm, 'resolveModelAndKey');
  await run(async ctx => {
    resolve.mockClear();
    await ctx.askModel!({ instructions: '', text: 'look' });
    expect(resolve.mock.calls[0][0]).toBe('backup');
    return 'ok';
  }, { liveInput: true, hostModel: true, defaultTimeoutMs: 0 }, false, { quotaFallbackNow: true });
});

const readerId = () => events.filter(e => e.payload?.phase === 'live_input').at(-1)?.payload.readerId;
it('8 rejects a later draft of a finalized utterance, even with a larger sequence', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    await new Promise<void>(r => setImmediate(r));
    const address = { readerId: readerId(), utteranceId: 'first' };
    await post('steer', { message: 'finished', ...address });
    await reader.next();
    expect((await post('partial', { ...address, text: 'too late', seq: 150 })).body.accepted).toBe(false);
    return 'ok';
  });
});

it('23 a reopened reader cannot receive a draft sent to its predecessor', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    await new Promise<void>(r => setImmediate(r));
    const first = readerId();
    reader.close();
    ctx.liveInput!.open();
    expect((await post('partial', { readerId: first, utteranceId: 'old', text: 'old', seq: 88 })).body.accepted).toBe(false);
    return 'ok';
  });
});

it('35 publishes the optional voice flag and distinguishes background hints from spoken input', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    expect(ctx.liveInput!.voice).toBe(false);
    const before = ctx.liveInput!.said;
    // The first message only. The reader below hands over what comes later.
    expect(before).toHaveLength(1);
    await post('steer', { message: 'spoken', voice_call: true });
    expect(ctx.liveInput!.said).toEqual(before);
    await reader.next();
    expect(ctx.liveInput!.said).toEqual([...before!, 'spoken']);
    expect(ctx.liveInput!.voice).toBe(true);
    return 'ok';
  }, undefined, false, { ephemeralHint: 'background' });
  const api = readFileSync('plugin-api/tangu-agent.d.ts', 'utf8');
  expect(api).toMatch(/liveInput\?: \{[^}]*voice\?: boolean/);
  for (const path of ['forsion-sample-plugin', 'forsion-sample-bundle/tangu-plugins/sample-bundle-tool']) {
    expect(readFileSync('skills/forsion-plugin/samples/' + path + '/types/tangu-agent.d.ts', 'utf8')).toBe(api);
  }
});

it('36 describes warning mode and private speech in each guide', () => {
  for (const path of ['skills/forsion-plugin/references/live-input.md', '../docs/customization/plugin-development.en.md', '../docs/customization/plugin-development.md']) {
    const guide = readFileSync(path, 'utf8').split('`ctx.say(text)`')[1].split('\n')[0];
    expect(guide).toMatch(/Warn|只提醒/);
    expect(guide).toContain('persistPlaceholder');
  }
  expect(readFileSync('skills/forsion-plugin/SKILL.md', 'utf8').length).toBeLessThan(60_000);
});

it('21 withdraws a draft without leaving its text for a waiting reader', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    const address = { readerId: readerId(), utteranceId: 'discard' };
    await post('partial', { ...address, text: 'unfinished', seq: 3 });
    expect((await post('partial', { ...address, withdraw: true, seq: 4 })).body.accepted).toBe(true);
    expect((await post('partial', { ...address, text: 'late', seq: 5 })).body.accepted).toBe(false);
    const pending = reader.next();
    await post('steer', { message: 'kept' });
    expect((await pending).text).toBe('kept');
    return 'ok';
  });
});

it('6 cancels only the matching voice start even if the stop reaches the engine first', async () => {
  const request = (url: string, body: object) => new Promise<any>((resolve, reject) => {
    runs({ method: 'POST', url, headers: { authorization: 'Bearer fixture' }, body } as any, {
      status() { return this; }, json: resolve, sendStatus: resolve,
    } as any, reject);
  });
  const body = { session_id: 'S', client_request_id: 'voice-0000000000000001' };
  expect(await request('/agent/runs/voice-start/abort', body)).toEqual({ settled: false });
  const start = await request('/agent/runs', { ...body, voice_call: true, model_id: 'm', app_id: 'tangu', message: 'start' });
  expect(start).toMatchObject({ reason: 'cancelled' });
  expect(await query('SELECT id FROM agent_runs')).toEqual([]);
});

it('17 tags tool speech with the specific consumed final', async () => {
  await run(async ctx => {
    const reader = ctx.liveInput!.open();
    const final = await post('steer', { message: 'Thursday' });
    await reader.next();
    ctx.say!('Thursday.');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events.find(e => e.type === 'tool_say')?.payload.userMessageId).toBe(final.body.userMessageId);
    return 'ok';
  });
});

it('5 and 18 keep the running task and its event cursor when five newer tasks are queued', async () => {
  for (let n = 0; n <= 5; n++) {
    await createRun({ id: 'task-' + n, sessionId: 'S', userId: 'u', appId: 'tangu', modelId: 'm',
      assistantMessageId: 'reply-' + n, input: { message: 'test' } });
  }
  await query("UPDATE agent_runs SET status = 'running', updated_at = 1 WHERE id = 'task-0'");
  await deps().state.appendEvent('task-0', 'token', { delta: 'old' });
  const result = await new Promise<any>((resolve, reject) => {
    runs({ method: 'GET', url: '/agent/runs?session_id=S&voice=1', query: { session_id: 'S', voice: '1' },
      headers: { authorization: 'Bearer fixture' } } as any, {
      status() { return this; }, json: resolve,
    } as any, reject);
  });
  expect(result.runs[0]).toMatchObject({ id: 'task-0', status: 'running', lastSeq: 1 });
});
