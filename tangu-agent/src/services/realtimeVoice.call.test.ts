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
async function dial(host: Omit<Host, 'endpoint'>, start: Record<string, unknown> = {}, ep: { dialect?: 'doubao'; apiModel?: string } = {}) {
  const upstreamSeen: any[] = [];
  const clientSeen: any[] = [];
  let upSock: WebSocket | null = null;
  const upServer = new WebSocketServer({ port: 0 });
  await new Promise((r) => upServer.once('listening', r));
  const upOpen = new Promise<void>((r) => upServer.on('connection', (s) => { upSock = s; s.on('message', (d) => upstreamSeen.push(JSON.parse(String(d)))); r(); }));
  const url = `ws://127.0.0.1:${(upServer.address() as AddressInfo).port}`;
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => handleRealtimeUpgrade(req, socket, head, { host: { ...host, endpoint: () => ({ url, headers: {}, ...ep }) }, authenticate: async () => 'u1' }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/agent/realtime?token=t`);
  const clientAudio: Buffer[] = [];
  client.on('message', (d, bin) => { if (!bin) clientSeen.push(JSON.parse(String(d))); else clientAudio.push(Buffer.from(d as Buffer)); });
  await new Promise((r) => client.once('open', r));
  client.send(JSON.stringify({ type: 'start', session_id: 's1', model: 'bailian/qwen3.5-omni-plus-realtime', run: { model_id: 'm1', app_id: 'tangu', agent_config: { thinkingLevel: 'low' } }, ...start }));
  await upOpen;
  closers.push(() => { client.close(); upServer.close(); server.close(); });
  const until = async (cond: () => unknown, what: string) => {
    for (let i = 0; i < 800; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out waiting for ${what}`);
  };
  await until(() => upstreamSeen.some((m) => m.type === (ep.dialect === 'doubao' ? 'session.create' : 'session.update')), 'session.update');
  return {
    upstreamSeen, clientSeen, clientAudio, until,
    up: (m: unknown) => upSock!.send(JSON.stringify(m)),
    toEngine: (m: unknown) => client.send(JSON.stringify(m)),
    client,
  };
}

const askTangu = (task: string, callId = 'c1') => ({ type: 'response.function_call_arguments.done', name: 'ask_tangu', call_id: callId, arguments: JSON.stringify({ task, heard: task }) });

function spokenTask(c: { up: (m: unknown) => void }, task: string, callId = 'c1') {
  const item_id = 'utterance-' + callId;
  c.up({ type: 'input_audio_buffer.committed', item_id });
  c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id, transcript: task });
  c.up(askTangu(task, callId));
}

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
    spokenTask(c, 'open music and play the third song');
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
    spokenTask(c, 'play the third song', 'c1');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting 1');
    c.up({ type: 'response.done', response: { status: 'completed', output: [{ type: 'function_call' }, { type: 'message' }] } });
    spokenTask(c, 'play the second song instead', 'c2');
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
    spokenTask(c, 'send the file');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting');
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'c5', arguments: '{}' });
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'provider stop');
    expect(live.calls.find((x) => x.op === 'stop').owner).toBe('cu');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.item?.call_id === 'c5').item.output)).toEqual({ status: 'stopping' });
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'stopped'), 'stopped after confirmation');
    c.up({ type: 'input_audio_buffer.committed', item_id: 'notes' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'notes', transcript: '打开备忘录' });
    c.up(askTangu('open notes', 'c6'));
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
    spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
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
      spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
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
    say(c, '打开音乐');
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
    spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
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
    spokenTask(c, 'open music');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting A');
    // 「停」收了音,转写还没回;这时改口起了 B
    c.up({ type: 'input_audio_buffer.committed', item_id: 'late' });
    say(c, '打开备忘录');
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
    spokenTask(c, 'open music');
    await c.until(() => c.clientSeen.some((m) => m.type === 'tangu.live' && m.state === 'acting'), 'acting A');
    say(c, '停下');
    await c.until(() => live.calls.some((x) => x.op === 'stop'), 'stop pending');
    say(c, '打开备忘录');
    c.up(askTangu('open notes', 'c2'));
    await c.until(() => c.upstreamSeen.some(m => m.item?.call_id === 'c2'), 'new request');
    expect(live.calls.filter(x => x.op === 'start')).toHaveLength(1);
    const before = c.clientSeen.length;
    release(true);
    await c.until(() => live.calls.filter((x) => x.op === 'start').length === 2, 'B started');
    await new Promise((r) => setTimeout(r, 120));
    expect(c.clientSeen.slice(before).some((m) => m.type === 'tangu.live' && (m.state === 'stopped' || m.state === 'unconfirmed'))).toBe(false);
    expect(statusNotes(c)).toEqual([]);
  });

});

// 12-19 接豆包前钉住:千问那条路发给上游的帧逐字不变(session.update 全文、通话中途开关换的那份、两份工具定义、工具答复原文)。
describe('Qwen wire format stays byte-for-byte (pinned before the Doubao dialect)', () => {
  it('session.update with live control off, then on mid-call, and the tool replies', { timeout: 15_000 }, async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'run-1', liveControl: live });
    const first = c.upstreamSeen.find((m) => m.type === 'session.update');
    expect(JSON.stringify(first)).toMatchInlineSnapshot(`"{"type":"session.update","session":{"modalities":["text","audio"],"voice":"Tina","instructions":"You are Tangu, the user's assistant, now in a live voice call with them.\\n\\nTalk like a person on the phone: in the user's language, one to three short sentences, no markdown, lists, code or emoji. Never say you are Qwen, Tongyi or an Alibaba model; you are Tangu.\\n\\nYou cannot see the user's screen, files, notes, apps or the web yourself. Whenever the user wants something that needs them (looking something up, current information, reading or changing files, running a task), call ask_tangu with a complete, self-contained task and say in a few words that you're on it. Never make up results.\\n\\nWhen a \\"[Tangu result]\\" system message arrives, tell the user the gist conversationally. Summarize long output; never read out paths, code or long lists verbatim. If the user interrupts you, stop and listen.\\n\\nThe user may also type messages during the call; answer those by voice in the same way.","input_audio_format":"pcm","output_audio_format":"pcm","input_audio_transcription":{"model":"qwen3-asr-flash-realtime"},"turn_detection":{"type":"server_vad","threshold":0.5,"silence_duration_ms":600},"tools":[{"type":"function","name":"ask_tangu","description":"Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Returns later with the result.","parameters":{"type":"object","properties":{"task":{"type":"string","description":"The complete, self-contained task, written in the user's language."},"heard":{"type":"string","description":"The user's latest words, verbatim, exactly as you heard them, in their language. The on-screen transcript comes from a separate speech recognizer that can mishear; this corrects it."}},"required":["task","heard"]}}]}}"`);
    c.up(askTangu('look up the weather', 'p1'));
    await c.until(() => c.upstreamSeen.some((m) => m.item?.call_id === 'p1'), 'tool reply off');
    expect(JSON.stringify(c.upstreamSeen.find((m) => m.item?.call_id === 'p1'))).toMatchInlineSnapshot(`"{"type":"conversation.item.create","item":{"type":"function_call_output","call_id":"p1","output":"{\\"status\\":\\"started\\",\\"note\\":\\"Tangu is working on it; the result will arrive as a [Tangu result] message.\\"}"}}"`);
    c.toEngine({ type: 'live', on: true });
    await c.until(() => c.upstreamSeen.filter((m) => m.type === 'session.update').length >= 2, 'mid-call session.update');
    expect(JSON.stringify(c.upstreamSeen.filter((m) => m.type === 'session.update')[1])).toMatchInlineSnapshot(`"{"type":"session.update","session":{"instructions":"You are Tangu, the user's assistant, now in a live voice call with them.\\n\\nTalk like a person on the phone: in the user's language, one to three short sentences, no markdown, lists, code or emoji. Never say you are Qwen, Tongyi or an Alibaba model; you are Tangu.\\n\\nYou cannot see the user's screen, files, notes, apps or the web yourself. Whenever the user wants something that needs them (looking something up, current information, reading or changing files, running a task), call ask_tangu with a complete, self-contained task and say in a few words that you're on it. Never make up results.\\n\\nWhen a \\"[Tangu result]\\" system message arrives, tell the user the gist conversationally. Summarize long output; never read out paths, code or long lists verbatim. If the user interrupts you, stop and listen.\\n\\nThe user may also type messages during the call; answer those by voice in the same way.\\n\\nLive control is on: Tangu can operate the user's computer right now (open apps, click, type, send things). Hand each such request to ask_tangu with a complete task and say in a few words that you're on it; only an ask_tangu call makes Tangu act, saying so does nothing by itself. While Tangu works you may get short \\"[Tangu progress]\\" notes: say each in a few words, or stay silent if it adds nothing. A \\"[Tangu result]\\" is different: that task is over, so tell the user the outcome right away and never say it is still in progress. If the user corrects the request while Tangu is working, call ask_tangu again with the full corrected task; if they say stop, call stop_tangu. Steps that need the user's approval are confirmed on screen: when a note says a step needs their OK, tell them to check the screen.","tools":[{"type":"function","name":"ask_tangu","description":"Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Live control is on: Tangu can also operate this computer directly (open apps, click, type, send things in any app on the screen). While a task is running, calling this again replaces it with the new complete task. Returns later with the result.","parameters":{"type":"object","properties":{"task":{"type":"string","description":"The complete, self-contained task, written in the user's language."},"heard":{"type":"string","description":"The user's latest words, verbatim, exactly as you heard them, in their language. The on-screen transcript comes from a separate speech recognizer that can mishear; this corrects it."}},"required":["task","heard"]}},{"type":"function","name":"stop_tangu","description":"Stop the task Tangu is doing on the computer right now. Call it whenever the user tells you to stop, cancel or not go on (in any language), even if you are not sure a task is still running. Only this call stops Tangu; saying you stopped does nothing by itself.","parameters":{"type":"object","properties":{},"required":[]}}]}}"`);
    spokenTask(c, 'open music', 'p2');
    await c.until(() => c.upstreamSeen.some((m) => m.item?.call_id === 'p2'), 'tool reply on');
    expect(JSON.stringify(c.upstreamSeen.find((m) => m.item?.call_id === 'p2'))).toMatchInlineSnapshot(`"{"type":"conversation.item.create","item":{"type":"function_call_output","call_id":"p2","output":"{\\"status\\":\\"started\\",\\"note\\":\\"Tangu is working on it; the result will arrive as a [Tangu result] message. If the user changes or corrects this request, call ask_tangu again with the full corrected task (saying so does nothing by itself); if they say stop, call stop_tangu.\\"}"}}"`);
    c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', call_id: 'p3', arguments: '{}' });
    await c.until(() => c.upstreamSeen.some((m) => m.item?.call_id === 'p3'), 'stop reply');
    expect(JSON.stringify(c.upstreamSeen.find((m) => m.item?.call_id === 'p3'))).toMatchInlineSnapshot(`"{"type":"conversation.item.create","item":{"type":"function_call_output","call_id":"p3","output":"{\\"status\\":\\"stopping\\"}"}}"`);
  });

  it('session.update when dialled with live control on', async () => {
    const c = await dial({ startRun: async () => 'run-1', liveControl: fakeLive() }, { live_control: true, model: 'bailian/qwen-audio-3.1-realtime-plus' });
    expect(JSON.stringify(c.upstreamSeen.find((m) => m.type === 'session.update'))).toMatchInlineSnapshot(`"{"type":"session.update","session":{"modalities":["text","audio"],"voice":"longanqian","instructions":"You are Tangu, the user's assistant, now in a live voice call with them.\\n\\nTalk like a person on the phone: in the user's language, one to three short sentences, no markdown, lists, code or emoji. Never say you are Qwen, Tongyi or an Alibaba model; you are Tangu.\\n\\nYou cannot see the user's screen, files, notes, apps or the web yourself. Whenever the user wants something that needs them (looking something up, current information, reading or changing files, running a task), call ask_tangu with a complete, self-contained task and say in a few words that you're on it. Never make up results.\\n\\nWhen a \\"[Tangu result]\\" system message arrives, tell the user the gist conversationally. Summarize long output; never read out paths, code or long lists verbatim. If the user interrupts you, stop and listen.\\n\\nThe user may also type messages during the call; answer those by voice in the same way.\\n\\nLive control is on: Tangu can operate the user's computer right now (open apps, click, type, send things). Hand each such request to ask_tangu with a complete task and say in a few words that you're on it; only an ask_tangu call makes Tangu act, saying so does nothing by itself. While Tangu works you may get short \\"[Tangu progress]\\" notes: say each in a few words, or stay silent if it adds nothing. A \\"[Tangu result]\\" is different: that task is over, so tell the user the outcome right away and never say it is still in progress. If the user corrects the request while Tangu is working, call ask_tangu again with the full corrected task; if they say stop, call stop_tangu. Steps that need the user's approval are confirmed on screen: when a note says a step needs their OK, tell them to check the screen.","input_audio_format":"pcm","output_audio_format":"pcm","input_audio_transcription":{"model":"qwen3-asr-flash-realtime"},"turn_detection":{"type":"server_vad","threshold":0.5,"silence_duration_ms":600},"tools":[{"type":"function","name":"ask_tangu","description":"Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Live control is on: Tangu can also operate this computer directly (open apps, click, type, send things in any app on the screen). While a task is running, calling this again replaces it with the new complete task. Returns later with the result.","parameters":{"type":"object","properties":{"task":{"type":"string","description":"The complete, self-contained task, written in the user's language."},"heard":{"type":"string","description":"The user's latest words, verbatim, exactly as you heard them, in their language. The on-screen transcript comes from a separate speech recognizer that can mishear; this corrects it."}},"required":["task","heard"]}},{"type":"function","name":"stop_tangu","description":"Stop the task Tangu is doing on the computer right now. Call it whenever the user tells you to stop, cancel or not go on (in any language), even if you are not sure a task is still running. Only this call stops Tangu; saying you stopped does nothing by itself.","parameters":{"type":"object","properties":{},"required":[]}}]}}"`);
  });
});

// 12-19 豆包(Seeduplex)那条路:中继状态机照旧,上游帧经 realtimeDoubao 翻译(单元测试见 realtimeVoice.doubao.test.ts)。
describe('voice call on the Doubao dialect', () => {
  it('creates the session, delegates a tool call, answers it in items[], plays audio and closes the session', { timeout: 15_000 }, async () => {
    const started: any[] = [];
    const live = fakeLive();
    const c = await dial({ startRun: async (r) => { started.push(r); return 'run-d'; }, liveControl: live }, { model: 'volcengine/seeduplex' }, { dialect: 'doubao', apiModel: '1.2.6.1' });
    const create = c.upstreamSeen.find((m) => m.type === 'session.create');
    expect(create.session.model).toBe('1.2.6.1');
    expect(create.session.audio.output).toEqual({ format: { type: 'pcm_s16le', rate: 24000 }, voice: 'zh_female_vv_jupiter_bigtts' });
    expect(create.session.instructions).toContain('Never say you are Doubao or a ByteDance model');
    expect(create.session.instructions).not.toContain('Qwen');
    expect(c.upstreamSeen.some((m) => m.type === 'session.update')).toBe(false);
    // 用户一句 → 模型调 ask_tangu(豆包 items[])
    c.up({ type: 'conversation.item.input_audio_transcription.started' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', transcript: '查一下天气' });
    c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'd1', name: 'ask_tangu', arguments: JSON.stringify({ task: 'look up the weather', heard: '查一下天气' }) }] });
    await c.until(() => started.length, 'startRun');
    expect(started[0].task).toBe('look up the weather');
    await c.until(() => c.upstreamSeen.some((m) => m.items?.[0]?.call_id === 'd1'), 'tool reply');
    const reply = c.upstreamSeen.find((m) => m.items?.[0]?.call_id === 'd1');
    expect(reply.items[0].role).toBe('tool');
    expect(JSON.parse(reply.items[0].content[0].text).status).toBe('started');
    // 模型说话:声音以二进制帧到客户端
    c.up({ type: 'response.output_audio.delta', delta: Buffer.from([1, 2, 3, 4]).toString('base64') });
    c.up({ type: 'response.done' });
    await c.until(() => c.clientAudio.length, 'client audio');
    expect([...c.clientAudio[0]]).toEqual([1, 2, 3, 4]);
    // 麦克风:按 20ms 一包送上去
    c.client.send(Buffer.alloc(3200));
    await c.until(() => c.upstreamSeen.filter((m) => m.type === 'input_audio_buffer.append').length >= 5, 'audio packets');
    expect(c.upstreamSeen.some((m) => m.type === 'response.create')).toBe(false);
    // 通话中途开实时操控:整份 session 重发(音色还在)
    c.toEngine({ type: 'live', on: true });
    await c.until(() => c.upstreamSeen.some((m) => m.type === 'session.update'), 'live session.update');
    const upd = c.upstreamSeen.find((m) => m.type === 'session.update');
    expect(upd.session.audio.output.voice).toBe('zh_female_vv_jupiter_bigtts');
    expect(upd.session.tools.map((t: any) => t.name)).toEqual(['ask_tangu', 'stop_tangu']);
    // 挂断:先 session.close
    c.client.close();
    await c.until(() => c.upstreamSeen.some((m) => m.type === 'session.close'), 'session.close');
  });

  it('speaks a Tangu result with speech_text_buffer (the call model ignores mid-call text), then refreshes the session', { timeout: 15_000 }, async () => {
    const c = await dial({ startRun: async () => 'run-r' }, { model: 'volcengine/seeduplex', locale: 'zh' }, { dialect: 'doubao', apiModel: '1.2.6.1' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', text: '查一下天气' });
    c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'r1', name: 'ask_tangu', arguments: JSON.stringify({ task: 'weather', heard: '查一下天气' }) }] });
    c.up({ type: 'response.output_text.done', text: '好的，我去查。' });
    c.up({ type: 'response.done' });
    await c.until(() => c.upstreamSeen.some((m) => m.items?.[0]?.call_id === 'r1'), 'tool reply');
    runStatus.set('run-r', { status: 'done', result: JSON.stringify({ content: '## 天气\n- 明天**晴**，3 到 12 度。' }) });
    await c.until(() => c.upstreamSeen.some((m) => m.type === 'speech_text_buffer.commit'), 'spoken result', );
    expect(c.upstreamSeen.find((m) => m.type === 'speech_text_buffer.commit').text).toBe('天气 明天晴，3 到 12 度。');
    // 中途的文字条目、response.create 都不上豆包
    expect(c.upstreamSeen.some((m) => m.item?.type === 'message' || m.type === 'response.create')).toBe(false);
    const updatesBefore = c.upstreamSeen.filter((m) => m.type === 'session.update').length;
    c.up({ type: 'response.output_audio.done' });
    c.up({ type: 'response.done' });
    // 念完:当作助手这轮的话给客户端,并重发整份 session
    await c.until(() => c.clientSeen.some((m) => m.type === 'response.audio_transcript.done' && m.transcript === '天气 明天晴，3 到 12 度。'), 'transcript');
    await c.until(() => c.upstreamSeen.filter((m) => m.type === 'session.update').length > updatesBefore, 'session refresh');
    // 不认的工具也要答,别让那一轮挂着
    c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'x1', name: 'stop_tangu', arguments: '{}' }] });
    await c.until(() => c.upstreamSeen.some((m) => m.items?.[0]?.call_id === 'x1'), 'ignored reply');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.items?.[0]?.call_id === 'x1').items[0].content[0].text)).toEqual({ status: 'ignored' });
  });

  // 12-19 台架实测:进度那句还没念出来就被用户插话取消,上游只回 response.canceled;之后模型为用户新要求调的 ask_tangu 不能被当成「进度里冒出来的」忽略掉
  it('a progress line cancelled before it is heard does not swallow the user\'s next request', { timeout: 15_000 }, async () => {
    process.env.TANGU_REALTIME_PROGRESS_GAP_MS = '1';
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'run-p', liveControl: live }, { model: 'volcengine/seeduplex', live_control: true, locale: 'zh' }, { dialect: 'doubao', apiModel: '1.2.6.1' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', text: '打开音乐' });
    c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'm1', name: 'ask_tangu', arguments: JSON.stringify({ task: 'open music', heard: '打开音乐' }) }] });
    c.up({ type: 'response.output_text.done', text: '好。' });
    c.up({ type: 'response.done' });
    await c.until(() => live.calls.some((x) => x.op === 'start'), 'provider start');
    await new Promise((r) => setTimeout(r, 50));
    live.sink().progress('正在打开应用…');
    await c.until(() => c.upstreamSeen.some((m) => m.type === 'speech_text_buffer.commit'), 'progress spoken');
    // 用户插话 → 中继取消 → 上游只回 canceled
    c.up({ type: 'conversation.item.input_audio_transcription.started', item_id: 'u2' });
    await c.until(() => c.upstreamSeen.some((m) => m.type === 'response.cancel'), 'cancel');
    c.up({ type: 'response.canceled' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', text: '再把亮度调高' });
    c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'b1', name: 'ask_tangu', arguments: JSON.stringify({ task: 'raise brightness', heard: '再把亮度调高' }) }] });
    await c.until(() => c.upstreamSeen.some((m) => m.items?.[0]?.call_id === 'b1'), 'tool reply');
    expect(JSON.parse(c.upstreamSeen.find((m) => m.items?.[0]?.call_id === 'b1').items[0].content[0].text).status).toBe('started');
    await c.until(() => live.calls.filter((x) => x.op === 'start').length >= 2, 'second provider start');
    expect(live.calls.filter((x) => x.op === 'start')[1].run.task).toBe('raise brightness');
    process.env.TANGU_REALTIME_PROGRESS_GAP_MS = '6000';
  });
});

// A periodic fundamental with higher harmonics exercises the local speech
// detector without needing a device or a recorded voice in the repository.
function voicedPacket(length: number) {
  return Int16Array.from({ length }, (_, i) => {
    const t = (i + 0.00006 * i * i) * Math.PI / 40;
    return 1250 * (Math.sin(t) + 0.35 * Math.sin(8 * t) + 0.18 * Math.sin(13 * t));
  });
}

describe('local live interruption', () => {
  it('a renderer brake revokes only the current live task without audio or a transcript', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    spokenTask(c, 'play third');
    await c.until(() => live.calls.some(x => x.op === 'start'), 'started');
    c.client.send(JSON.stringify({ type: 'live.interrupt' }));
    await c.until(() => live.calls.some(x => x.op === 'stop'), 'local stop');
    c.client.send(JSON.stringify({ type: 'live.interrupt' }));
    c.up({ type: 'input_audio_buffer.committed', item_id: 'stale' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'stale', transcript: 'late' });
    c.up(askTangu('late', 'again'));
    await c.until(() => c.clientSeen.some(m => m.call_id === 'again'), 'late event processed');
    expect(live.calls.filter(x => x.op === 'stop')).toHaveLength(1);
    expect(live.calls.filter(x => x.op === 'start')).toHaveLength(1);
    expect(c.upstreamSeen.some(m => m.type === 'live.interrupt' || m.type === 'input_audio_buffer.append' || m.item?.call_id === 'again')).toBe(false);
    c.up({ type: 'input_audio_buffer.speech_started', item_id: 'utterance-fresh' });
    spokenTask(c, 'play fifth', 'fresh');
    await c.until(() => live.calls.filter(x => x.op === 'start').length === 2, 'fresh request');
  });

  it('preserves a single spoken request across a short mid-sentence pause', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.client.send(Buffer.from(voicedPacket(1120).buffer));
    await c.until(() => c.upstreamSeen.some(m => m.type === 'input_audio_buffer.append'), 'first word');
    c.up({ type: 'input_audio_buffer.speech_started', item_id: 'utterance-c1' });
    await c.until(() => c.clientSeen.some(m => m.type === 'input_audio_buffer.speech_started'), 'onset');
    c.client.send(Buffer.alloc(9600));
    c.client.send(Buffer.from(voicedPacket(1120).buffer));
    await c.until(() => c.upstreamSeen.filter(m => m.type === 'input_audio_buffer.append').length === 3, 'second word');
    spokenTask(c, 'play third');
    await c.until(() => live.calls.some(x => x.op === 'start'), 'one task');
  });

  it('revokes on PCM even if speech_started and the final transcript never arrive', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    c.up({ type: 'input_audio_buffer.committed', item_id: 'u1' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '第三首' });
    c.up({ type: 'response.created', response: { id: 'old' } });
    c.up(askTangu('play third'));
    await c.until(() => live.calls.some(x => x.op === 'start'), 'started');
    c.client.send(Buffer.from(voicedPacket(1120).buffer));
    c.up({ ...askTangu('late', 'again'), response_id: 'old' });
    await new Promise(r => setTimeout(r, 120));
    expect(live.calls.filter(x => x.op === 'stop')).toHaveLength(1);
    expect(live.calls.filter(x => x.op === 'start')).toHaveLength(1);
  });

  it('rejects a late ask from the same utterance as a direct stop', async () => {
    const live = fakeLive();
    const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
    spokenTask(c, 'play third');
    await c.until(() => live.calls.some(x => x.op === 'start'), 'started');
    c.up({ type: 'input_audio_buffer.committed', item_id: 's' });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 's', transcript: '停下' });
    c.up(askTangu('late', 'again'));
    await new Promise(r => setTimeout(r, 120));
    expect(live.calls.filter(x => x.op === 'start')).toHaveLength(1);
  });
});

it('a response id from the prior request cannot stop or replace the next task', async () => {
  const live = fakeLive();
  const c = await dial({ startRun: async () => 'x', liveControl: live }, { live_control: true });
  for (const id of ['first', 'second']) {
    c.up({ type: 'input_audio_buffer.committed', item_id: id });
    c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: id });
    c.up({ type: 'response.created', response: { id } });
    c.up({ ...askTangu(id, id), response_id: id });
    await c.until(() => live.calls.some(x => x.op === 'start' && x.run.task === id), 'start ' + id);
  }
  c.up({ ...askTangu('old', 'late'), response_id: 'first' });
  c.up({ type: 'response.function_call_arguments.done', name: 'stop_tangu', response_id: 'first', call_id: 'stale', arguments: '{}' });
  await new Promise(r => setTimeout(r, 120));
  expect(live.calls.filter(x => x.op === 'start')).toHaveLength(2);
  expect(live.calls.filter(x => x.op === 'stop')).toHaveLength(0);
});

it('the local brake handles packet boundaries, rejects DC and waits for silence before another onset', async () => {
  const { voiceActivity } = await import('../contracts/voiceActivity.js');
  const detect = voiceActivity();
  const tone = Int16Array.from({ length: 3200 }, (_, i) => 2200 * Math.sin(i / 12));
  expect(detect(tone)).toBe(false);
  const packet = voicedPacket(640);
  expect(detect(new Int16Array(640).fill(3000))).toBe(false);
  expect(detect(packet.subarray(0, 500))).toBe(false);
  expect(detect(packet.subarray(500))).toBe(true);
  expect(detect(packet)).toBe(false);
  expect(detect(new Int16Array(3200))).toBe(false);
  expect(detect(packet)).toBe(true);
});

it('Doubao drops an old response and unbound tools after a correction', async () => {
  const live = fakeLive();
  const c = await dial({ startRun: async () => 'x', liveControl: live }, { model: 'volcengine/seeduplex', live_control: true }, { dialect: 'doubao', apiModel: '1.2.6.1' });
  const say = (id: string) => c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, text: id });
  const ask = (id: string, text: string, response_id?: string) => c.up({ type: 'response.function_call_arguments.done', response_id, items: [askTangu(text, id)] });
  say('third');
  ask('call1', 'third', 'old');
  await c.until(() => live.calls.some(x => x.op === 'start'), 'first');
  c.up({ type: 'response.done' });
  say('fifth');
  ask('call2', 'fifth', 'new');
  await c.until(() => live.calls.filter(x => x.op === 'start').length === 2, 'second');
  ask('late', 'third', 'old');
  ask('unbound', 'third');
  c.up({ type: 'response.function_call_arguments.done', items: [{ call_id: 'late-stop', name: 'stop_tangu', arguments: '{}' }] });
  await c.until(() => c.upstreamSeen.some(m => m.items?.[0]?.call_id === 'late-stop'), 'late answer');
  expect(live.calls.filter(x => x.op === 'start')).toHaveLength(2);
  expect(live.calls.filter(x => x.op === 'stop')).toHaveLength(0);
});

it('requires a user utterance before a live action and keeps checking ownership after switch-off', async () => {
  const live = fakeLive();
  const ordinary: string[] = [];
  const c = await dial({ startRun: async () => { ordinary.push('run'); return 'x'; }, liveControl: live }, { model: 'volcengine/seeduplex', live_control: true }, { dialect: 'doubao', apiModel: '1.2.6.1' });
  const late = (id: string) => c.up({ type: 'response.function_call_arguments.done', items: [askTangu('third', id)] });
  late('orphan');
  await c.until(() => c.upstreamSeen.some(m => m.items?.[0]?.call_id === 'orphan'), 'orphan reply');
  c.toEngine({ type: 'live', on: false });
  await c.until(() => c.clientSeen.some(m => m.type === 'live.state' && !m.on), 'off');
  c.up({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'new', text: 'fifth' });
  late('old');
  await c.until(() => c.upstreamSeen.some(m => m.items?.[0]?.call_id === 'old'), 'late reply');
  expect(JSON.parse(c.upstreamSeen.find(m => m.items?.[0]?.call_id === 'old').items[0].content[0].text).status).toBe('ignored');
  expect(live.calls.filter(x => x.op === 'start')).toHaveLength(0);
  expect(ordinary).toEqual([]);
});
