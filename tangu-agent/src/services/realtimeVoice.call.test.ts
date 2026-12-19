// 一通电话走一遍:假上游(百炼)+ 假客户端(Mini),宿主换成桩。钉住「实时操控没开时」发给上游的 session.update 与委派 run 的参数
// (方案 A 与不开开关时一字不变),再测开关开着时委派交给插件、改口 / 停 / 挂断 / 进度。
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';

vi.mock('../agents/standIn.js', () => ({ getAgentForRun: async () => null }));
vi.mock('../agents/agentRegistry.js', () => ({ getAgent: async () => null, readAgentsMeta: () => ({ defaultSlug: '' }), resolveMemorySlug: () => '' }));
vi.mock('../agents/cloudAgentStore.js', () => ({ cloudAgentsEnabled: () => false, cloudGetAgent: async () => null, cloudReadAgentsMeta: async () => null }));
vi.mock('../channels/hub.js', () => ({ channelHub: { channelBinding: async () => false } }));
vi.mock('../core/tanguHome.js', () => ({ agentsDir: () => '/nonexistent', readHumanFile: () => '', readUserMdForPrompt: () => '' }));
vi.mock('./specialAgentsConfig.js', () => ({ memoryUse: () => ({ remember: false }) }));
vi.mock('../seams/appProfile.js', () => ({ resolveProfile: () => ({ appId: 'tangu' }) }));
const runStatus = new Map<string, { status: string; result?: string; error?: string }>();
vi.mock('./runStore.js', () => ({
  createRun: vi.fn(async () => {}),
  getRunForUser: async (id: string) => runStatus.get(id) ?? { status: 'running' },
}));
vi.mock('./agentLoop.js', () => ({ enqueueRun: vi.fn() }));

const { configureTangu } = await import('../seams/runtime.js');
const { handleRealtimeUpgrade, LIVE_CONTROL_INSTRUCTIONS, LIVE_HANG_UP } = await import('./realtimeVoice.js');
type Host = import('./realtimeVoice.js').RealtimeVoiceHost;
type LiveHost = import('./realtimeVoice.js').LiveControlHost;

beforeAll(() => {
  configureTangu({
    host: {} as any, billing: {} as any, brain: {} as any,
    profile: { appId: 'tangu', capabilities: { hostExec: true } } as any,
    profileStore: {} as any,
    state: {
      getSessionOwner: async () => 'u1',
      autoCreateSession: async () => {},
      countSessionMessages: async () => 0,
      listSessionMessagesWindow: async () => [],
      insertUserMessage: async () => {},
      correctUserMessage: async () => false,
      finalizeAssistantMessage: async () => {},
    } as any,
  });
});

const closers: Array<() => void> = [];
afterEach(() => { closers.splice(0).forEach((c) => c()); runStatus.clear(); });

/** 起一通电话:返回上游收到的帧、客户端收到的 JSON、往上游 / 客户端发帧的手。 */
async function dial(host: Omit<Host, 'endpoint'>, start: Record<string, unknown> = {}) {
  const upstreamSeen: any[] = [];
  const clientSeen: any[] = [];
  let upSock: WebSocket | null = null;
  const upServer = new WebSocketServer({ port: 0 });
  await new Promise((r) => upServer.once('listening', r));
  const upOpen = new Promise<void>((r) => upServer.on('connection', (s) => { upSock = s; s.on('message', (d) => upstreamSeen.push(JSON.parse(String(d)))); r(); }));
  const url = `ws://127.0.0.1:${(upServer.address() as AddressInfo).port}`;
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => handleRealtimeUpgrade(req, socket, head, { host: { ...host, endpoint: () => ({ url, headers: {} }) }, authenticate: async () => 'u1' }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/agent/realtime?token=t`);
  client.on('message', (d, bin) => { if (!bin) clientSeen.push(JSON.parse(String(d))); });
  await new Promise((r) => client.once('open', r));
  client.send(JSON.stringify({ type: 'start', session_id: 's1', model: 'bailian/qwen3.5-omni-plus-realtime', run: { model_id: 'm1', app_id: 'tangu', agent_config: { thinkingLevel: 'low' } }, ...start }));
  await upOpen;
  closers.push(() => { client.close(); upServer.close(); server.close(); });
  const until = async (cond: () => unknown, what: string) => {
    for (let i = 0; i < 800; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out waiting for ${what}`);
  };
  await until(() => upstreamSeen.some((m) => m.type === 'session.update'), 'session.update');
  return {
    upstreamSeen, clientSeen, until,
    up: (m: unknown) => upSock!.send(JSON.stringify(m)),
    toEngine: (m: unknown) => client.send(JSON.stringify(m)),
    client,
  };
}

const askTangu = (task: string, callId = 'c1') => ({ type: 'response.function_call_arguments.done', name: 'ask_tangu', call_id: callId, arguments: JSON.stringify({ task, heard: task }) });

function fakeLive(availability: 'ready' | 'companion-off' | 'unavailable' = 'ready', owner = 'cu') {
  const calls: any[] = [];
  let n = 0;
  let sink: any = null;
  const live: LiveHost & { calls: any[]; sink: () => any; stopOk: boolean } = {
    calls,
    stopOk: true,
    sink: () => sink,
    availability: async () => ({ availability, owner }),
    start: async (run, caller, s) => { calls.push({ op: 'start', run, caller }); sink = s; return `live-run-${++n}`; },
    stop: async (o, userId, callId) => { calls.push({ op: 'stop', owner: o, userId, callId }); return live.stopOk; },
    callEnded: (o, userId, callId) => { calls.push({ op: 'callEnded', owner: o, userId, callId }); },
  };
  return live;
}

describe('voice call with live control off (unchanged behaviour)', () => {
  it('sends the same session.update and delegates the same run as before', async () => {
    const started: any[] = [];
    const live = fakeLive('ready');
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-1'; }, liveControl: live });
    const su = c.upstreamSeen.find((m) => m.type === 'session.update');
    expect(su.session.tools.map((t: any) => t.name)).toEqual(['ask_tangu']);
    expect(su.session.tools[0].description).toBe("Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Returns later with the result.");
    expect(su.session.instructions).not.toContain(LIVE_CONTROL_INSTRUCTIONS);
    expect(Object.keys(su.session).sort()).toEqual(['input_audio_format', 'input_audio_transcription', 'instructions', 'modalities', 'output_audio_format', 'tools', 'turn_detection', 'voice']);
    c.up(askTangu('look up the weather'));
    await c.until(() => started.length, 'startRun');
    expect(started[0]).toEqual({ sessionId: 's1', appId: 'tangu', modelId: 'm1', task: 'look up the weather', agentConfig: { thinkingLevel: 'low' } });
    expect(live.calls.filter((x) => x.op === 'start')).toEqual([]);
    // 工具答复和结果播报的原文、角色照旧(实时操控那条路才改成打标的 user 条目)
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.type === 'function_call_output').item.output)).toEqual({ status: 'started', note: 'Tangu is working on it; the result will arrive as a [Tangu result] message.' });
    runStatus.set('run-1', { status: 'done', result: JSON.stringify({ content: 'Sunny.' }) });
    await c.until(() => c.upstreamSeen.some((m) => /\[Tangu result\]/.test(m.item?.content?.[0]?.text ?? '')), 'result report');
    const off = c.upstreamSeen.find((m) => /\[Tangu result\]/.test(m.item?.content?.[0]?.text ?? '')).item;
    expect(off.role).toBe('system');
    expect(off.content[0].text.startsWith('[Tangu result] Task complete.')).toBe(true);
    // 能不能开照样告诉客户端(默认关)
    expect(c.clientSeen.find((m) => m.type === 'live.state')).toEqual({ type: 'live.state', on: false, availability: 'ready' });
    // 关着时模型凭空调 stop_tangu:和以前一样不理(不回工具结果、什么也不停)
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c9', arguments: '{}' });
    await new Promise((r) => setTimeout(r, 50));
    expect(c.upstreamSeen.some((m) => m.item?.call_id === 'c9')).toBe(false);
    expect(live.calls.some((x) => x.op === 'stop')).toBe(false);
    // 挂断:没开过实时操控就不打扰插件
    c.client.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(live.calls.some((x) => x.op === 'callEnded')).toBe(false);
  }, 20_000);

  it('ignores the switch on a host without live control (the phone / web gateway)', async () => {
    const started: any[] = [];
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-1'; } }, { live_control: true });
    const su = c.upstreamSeen.find((m) => m.type === 'session.update');
    expect(su.session.tools.map((t: any) => t.name)).toEqual(['ask_tangu']);
    expect(c.clientSeen.some((m) => m.type === 'live.state')).toBe(false);
    c.toEngine({ type: 'live', on: true });
    c.up(askTangu('open music'));
    await c.until(() => started.length, 'startRun');
    expect(started).toHaveLength(1);
  });

  it('does not turn on when the provider is not ready (unknown is not ready)', async () => {
    const started: any[] = [];
    const live = fakeLive('companion-off');
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-1'; }, liveControl: live }, { live_control: true });
    expect(c.upstreamSeen.find((m) => m.type === 'session.update').session.tools.map((t: any) => t.name)).toEqual(['ask_tangu']);
    expect(c.clientSeen.find((m) => m.type === 'live.state')).toEqual({ type: 'live.state', on: false, availability: 'companion-off' });
    live.availability = async () => { throw new Error('unreadable'); };
    // (a provider that never answers is cut off by the registry's timeout: voiceLiveControl tests)
    c.toEngine({ type: 'live', on: true });
    await c.until(() => c.clientSeen.filter((m) => m.type === 'live.state').length >= 2, 'live.state');
    expect(c.clientSeen.filter((m) => m.type === 'live.state')[1]).toEqual({ type: 'live.state', on: false, availability: 'unavailable' });
    c.up(askTangu('open music'));
    await c.until(() => started.length, 'startRun');
    expect(live.calls.some((x) => x.op === 'start')).toBe(false);
  });
});

describe('voice call with live control on', () => {
  it('hands tasks to the provider, with computer-use tools and instructions', { timeout: 15_000 }, async () => {
    const started: any[] = [];
    const live = fakeLive();
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-x'; }, liveControl: live }, { live_control: true, locale: 'zh' });
    const su = c.upstreamSeen.find((m) => m.type === 'session.update');
    expect(su.session.tools.map((t: any) => t.name)).toEqual(['ask_tangu', 'stop_tangu']);
    expect(su.session.instructions).toContain(LIVE_CONTROL_INSTRUCTIONS);
    c.up(askTangu('open music and play the third song'));
    await c.until(() => live.calls.some((x) => x.op === 'start'), 'provider start');
    expect(started).toEqual([]);
    const call = live.calls.find((x) => x.op === 'start');
    expect(call.run).toMatchObject({ sessionId: 's1', appId: 'tangu', modelId: 'm1', task: 'open music and play the third song', agentConfig: { thinkingLevel: 'low' }, locale: 'zh' });
    expect(typeof call.run.callId).toBe('string');
    // 实时操控那条路的工具答复多一句「改口要再调 / 喊停调 stop_tangu」
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.type === 'function_call_output').item.output).note).toMatch(/call ask_tangu again with the full corrected task[\s\S]*call stop_tangu/);
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    runStatus.set('live-run-1', { status: 'done', result: JSON.stringify({ content: 'Playing it.' }) });
    await c.until(() => c.upstreamSeen.some((m) => m.item?.role === 'user' && /^\[Tangu result\] \(sent by Tangu, not said by the user\)[\s\S]*Playing it\./.test(m.item.content[0].text)), 'result report');
    expect(c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'done')).toBe(true);
  });

  it('a correction replaces the running task; the old result is never read out', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('play the third song', 'c1'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting 1');
    c.up({ type: 'response.done', response: { status: 'completed', output: [{ type: 'function_call' }, { type: 'message' }] } });
    c.up(askTangu('play the second song instead', 'c2'));
    await c.until(() => live.calls.filter((x) => x.op === 'start').length === 2, 'second start');
    expect(live.calls.filter((x) => x.op === 'start')[0].run.callId).toBe(live.calls.filter((x) => x.op === 'start')[1].run.callId);
    runStatus.set('live-run-1', { status: 'aborted', error: 'aborted' });
    runStatus.set('live-run-2', { status: 'done', result: JSON.stringify({ content: 'Second song.' }) });
    await c.until(() => c.upstreamSeen.some((m) => m.item?.role === 'user' && /Second song\./.test(m.item.content[0].text)), 'second result');
    await new Promise((r) => setTimeout(r, 5200)); // 第一件的 5 秒轮询也过一遍
    const reports = c.upstreamSeen.filter((m) => /\[Tangu result\]/.test(m.item?.content?.[0]?.text ?? '')).map((m) => m.item.content[0].text);
    expect(reports.some((t) => /failed|aborted/.test(t))).toBe(false);
  }, 20_000);

  it('stop_tangu stops the running task; a hang-up on the native bar ends the call', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('send the file'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c5', arguments: '{}' });
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'provider stop');
    expect(live.calls.find((x) => x.op === 'stop').owner).toBe('cu');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.call_id === 'c5').item.output)).toEqual({ status: 'stopping' });
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'stopped'), 'stopped after confirmation');
    c.up(askTangu('open notes'));
    await c.until(() => live.calls.filter((x) => x.op === 'start').length === 2, 'next start');
    live.sink().hangUp();
    await c.until(() => c.clientSeen.some((m) => m.type === 'end'), 'end');
    expect(c.clientSeen.find((m) => m.type === 'end').reason).toBe(LIVE_HANG_UP);
    expect(live.calls.some((x) => x.op === 'callEnded')).toBe(true);
  });

  it('reads progress out only when nobody is talking, and drops lines that come too fast', async () => {
    process.env.TANGU_REALTIME_PROGRESS_GAP_MS = '6000';
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    live.sink().progress('Clicking…');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.line === 'Clicking…'), 'progress to client');
    // 「我来」刚说过:6 秒内的进度只给客户端,不念
    expect(c.upstreamSeen.some((m) => /\[Tangu progress\]/.test(m.item?.content?.[0]?.text ?? ''))).toBe(false);
  });

  it('turning it on mid-call updates tools; turning it off stops the running task', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live });
    c.toEngine({ type: 'live', on: true });
    await c.until(() => c.upstreamSeen.filter((m) => m.type === 'session.update').length === 2, 'second session.update');
    const su = c.upstreamSeen.filter((m) => m.type === 'session.update')[1];
    expect(su.session.tools.map((t: any) => t.name)).toEqual(['ask_tangu', 'stop_tangu']);
    expect(su.session.instructions).toContain(LIVE_CONTROL_INSTRUCTIONS);
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    c.toEngine({ type: 'live', on: false });
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'stop on switch off');
    await c.until(() => c.upstreamSeen.filter((m) => m.type === 'session.update').length === 3, 'third session.update');
    expect(c.upstreamSeen.filter((m) => m.type === 'session.update')[2].session.tools.map((t: any) => t.name)).toEqual(['ask_tangu']);
    c.client.close();
    await c.until(() => live.calls.some((x) => x.op === 'callEnded'), 'callEnded');
  });
});

describe('live control: races and refusals (review round)', () => {
  it('a correction takes over at once: the first task waiting for its transcript never starts', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    // first request: its speech committed but the transcript has not arrived (the engine waits for it up to 3 s)
    c.up({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    c.up(askTangu('play the third song', 'c1'));
    // correction arrives with its transcript ready
    c.up({ type: 'input_audio_buffer.committed', item_id: 'u2' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: 'no, the second' });
    c.up(askTangu('play the second song', 'c2'));
    await c.until(() => live.calls.some((x) => x.op === 'start'), 'start');
    await new Promise((r) => setTimeout(r, 3300));
    const starts = live.calls.filter((x) => x.op === 'start');
    expect(starts.map((x) => x.run.task)).toEqual(['play the second song']);
  }, 10_000);

  it('a stop while the request waits for its transcript: nothing starts', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    c.up(askTangu('send the file', 'c1'));
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c2', arguments: '{}' });
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'stop');
    await new Promise((r) => setTimeout(r, 3300));
    expect(live.calls.some((x) => x.op === 'start')).toBe(false);
  }, 10_000);

  it('switching off is immediate and stops the task; an unconfirmed stop is said, not hidden', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    live.stopOk = false;
    live.availability = () => new Promise(() => {}); // a provider that never answers does not hold the switch-off
    c.toEngine({ type: 'live', on: false });
    await c.until(() => c.clientSeen.some((m) => m.type === 'live.state' && m.on === false && m !== c.clientSeen[0]), 'off at once');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'unconfirmed'), 'unconfirmed');
    expect(c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'stopped')).toBe(false);
    await c.until(() => c.upstreamSeen.some((m) => m.item?.role === 'system' && /could not confirm/.test(m.item.content[0].text)), 'told the model');
  });

  it('a progress-triggered response cannot start a task, and is not saved', async () => {
    process.env.TANGU_REALTIME_PROGRESS_GAP_MS = '1';
    const finalized: string[] = [];
    const { deps } = await import('../seams/runtime.js');
    const st: any = deps().state;
    const keep = st.finalizeAssistantMessage;
    st.finalizeAssistantMessage = async (m: any) => { finalized.push(m.content); };
    try {
      const live = fakeLive();
      const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
      c.up(askTangu('open music'));
      await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
      await new Promise((r) => setTimeout(r, 20));
      live.sink().progress('Clicking…');
      await c.until(() => c.upstreamSeen.some((m) => /\[Tangu progress\]/.test(m.item?.content?.[0]?.text ?? '')), 'progress sent');
      c.up({ type: 'response.created' });
      c.up({ type: 'response.audio_transcript.done', transcript: 'Clicking now.' });
      c.up(askTangu('delete everything', 'c7'));
      c.up({ type: 'response.done', response: { status: 'completed', output: [{ type: 'message' }] } });
      await c.until(() => c.upstreamSeen.some((m) => m.item?.call_id === 'c7'), 'ignored output');
      expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.call_id === 'c7').item.output).status).toBe('ignored');
      await new Promise((r) => setTimeout(r, 50));
      expect(live.calls.filter((x) => x.op === 'start')).toHaveLength(1);
      expect(finalized).not.toContain('Clicking now.');
    } finally { st.finalizeAssistantMessage = keep; process.env.TANGU_REALTIME_PROGRESS_GAP_MS = '6000'; }
  });

  it('a different provider after the switch was turned on: treated as off at the next check', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    live.availability = async () => ({ availability: 'ready', owner: 'someone-else' });
    c.toEngine({ type: 'live.check' });
    await c.until(() => c.clientSeen.filter((m) => m.type === 'live.state').length >= 2, 'state');
    expect(c.clientSeen.filter((m) => m.type === 'live.state').at(-1).on).toBe(false);
    expect(c.upstreamSeen.filter((m) => m.type === 'session.update').at(-1).session.tools.map((t: any) => t.name)).toEqual(['ask_tangu']);
  });
});

describe('stop safety net: a whole-sentence stop word stops the task without the model', () => {
  const final = (text: string, id: string) => ({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text });
  /** 用户说一句:先收音(committed),再回最终转写 */
  let n = 0;
  const say = (c: { up: (m: unknown) => void }, text: string) => { const id = `i-${++n}`; c.up({ type: 'input_audio_buffer.committed', item_id: id }); c.up(final(text, id)); return id; };
  const statusNotes = (c: { upstreamSeen: any[] }) => c.upstreamSeen.filter((m) => /^\[Tangu status\]/.test(m.item?.content?.[0]?.text ?? ''));

  it('stops the running task at once and tells the model it stopped; a late stop_tangu does not stop twice', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    say(c, '停下。');
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'provider stop');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'stopped'), 'stopped');
    await c.until(() => statusNotes(c).length === 1, 'status note');
    const note = statusNotes(c)[0].item;
    expect(note.role).toBe('user');
    expect(note.content[0].text).toMatch(/stopped the task/);
    // 模型随后也调了 stop_tangu:答「已经停了」,不再叫插件停第二次
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c7', arguments: '{}' });
    await c.until(() => c.upstreamSeen.some((m) => m.item?.call_id === 'c7'), 'stop_tangu answered');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.call_id === 'c7').item.output).status).toBe('stopped');
    await new Promise((r) => setTimeout(r, 50));
    expect(live.calls.filter((x) => x.op === 'stop')).toHaveLength(1);
  });

  it('an unconfirmed stop is told to the model as unconfirmed', async () => {
    const live = fakeLive();
    live.stopOk = false;
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    say(c, 'Stop!');
    await c.until(() => statusNotes(c).length === 1, 'status note');
    expect(statusNotes(c)[0].item.content[0].text).toMatch(/could not confirm/);
    expect(c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'unconfirmed')).toBe(true);
  });

  it('does nothing for a sentence that only contains a stop word, or when no task is running', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    say(c, '停下');
    await new Promise((r) => setTimeout(r, 80));
    expect(live.calls.some((x) => x.op === 'stop')).toBe(false); // 没有在做的事
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    for (const t of ['别停', '不要停', '停车场', '停下吧，先别放了。']) say(c, t);
    await new Promise((r) => setTimeout(r, 120));
    expect(live.calls.some((x) => x.op === 'stop')).toBe(false);
    expect(statusNotes(c)).toEqual([]);
  });

  it('switch off: a stop word changes nothing (the model decides, as before)', async () => {
    const started: any[] = [];
    const live = fakeLive();
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-1'; }, liveControl: live });
    c.up(askTangu('look up the weather'));
    await c.until(() => started.length, 'startRun');
    say(c, '停下');
    await new Promise((r) => setTimeout(r, 120));
    expect(live.calls.filter((x) => x.op !== 'availability')).toEqual([]);
    expect(statusNotes(c)).toEqual([]);
    expect(c.clientSeen.some((m) => m.type === 'tangu.live')).toBe(false);
  });

  it('an unconfirmed stop can be retried: saying stop again, or stop_tangu, asks the plugin again', async () => {
    const live = fakeLive();
    live.stopOk = false;
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    say(c, '停下');
    await c.until(() => statusNotes(c).length === 1, 'first note');
    live.stopOk = true;
    say(c, '停');
    await c.until(() => live.calls.filter((x) => x.op === 'stop').length === 2, 'second provider stop');
    await c.until(() => statusNotes(c).length === 2, 'second note');
    expect(statusNotes(c)[1].item.content[0].text).toMatch(/stopped the task/);
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'stopped'), 'stopped');
  });

  it('a stop_tangu right after an unconfirmed spoken stop asks the plugin again instead of reusing the failure', async () => {
    const live = fakeLive();
    live.stopOk = false;
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    say(c, 'stop');
    await c.until(() => statusNotes(c).length === 1, 'note');
    live.stopOk = true;
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c8', arguments: '{}' });
    await c.until(() => live.calls.filter((x) => x.op === 'stop').length === 2, 'asked again');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.call_id === 'c8').item.output).status).toBe('stopping');
  });

  it('a late or repeated final transcript never stops a task started after that sentence', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting A');
    // 「停」收了音,转写还没回;这时改口起了 B
    c.up({ type: 'input_audio_buffer.committed', item_id: 'late' });
    c.up(askTangu('open notes', 'c2'));
    await c.until(() => live.calls.filter((x) => x.op === 'start').length === 2, 'B started');
    c.up(final('停', 'late'));
    c.up(final('停', 'late')); // 重复的最终稿
    await new Promise((r) => setTimeout(r, 120));
    expect(live.calls.some((x) => x.op === 'stop')).toBe(false);
    expect(statusNotes(c)).toEqual([]);
  });

  it("an old stop that settles after a new task started does not touch the new task's state", async () => {
    const live = fakeLive();
    let release!: (ok: boolean) => void;
    live.stop = async (o, userId, callId) => { live.calls.push({ op: 'stop', owner: o, userId, callId }); return new Promise<boolean>((r) => { release = r; }); };
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up(askTangu('open music'));
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting A');
    say(c, '停下');
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'stop pending');
    c.up(askTangu('open notes', 'c2'));
    await c.until(() => live.calls.filter((x) => x.op === 'start').length === 2, 'B started');
    const before = c.clientSeen.length;
    release(true);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.clientSeen.slice(before).some((m) => m.type === 'tangu.live' && (m.state === 'stopped' || m.state === 'unconfirmed'))).toBe(false);
    expect(statusNotes(c)).toEqual([]);
  });

});
