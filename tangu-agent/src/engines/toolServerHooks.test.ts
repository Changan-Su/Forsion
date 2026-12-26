import { EventEmitter } from 'node:events';
import { Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as hooks from '../hooks/index.js';
import * as hookConfig from '../hooks/config.js';
import * as processes from '../utils/boundedProcess.js';
import * as approvals from '../services/approvals.js';
import { appendActivityLine, readActivityLines, settleActivityWrites } from '../services/userActivity.js';
import { mergeBridgeCalls } from '../services/engineHandoff.js';
import * as runtime from '../seams/runtime.js';
import * as registry from '../tools/registry.js';
import * as tools from '../tools/toolRegistry.js';
import { BRIDGE_CALL_BUDGET_MS, createRunToolServer, WAIT_TOOL } from './toolServer.js';

const profile = { capabilities: { hostExec: true } };
const ctx = { userId: 'u', appId: 'app', sessionId: 'session', runId: 'run', execMode: 'host', cwd: 'Work' } as const;
const empty = { additionalContext: [], systemMessages: [], runs: [] };
const runHooks = hooks.runHooks;
const blocked = 'Blocked by a PreToolUse hook. This tool call was not run.';
let http: HttpServer;
let bridge: Awaited<ReturnType<typeof createRunToolServer>>;
let provider: tools.ToolProvider;

function offered(name: string): tools.ToolDef {
  return {
    name, definition: { type: 'function', function: { name, description: 'Test tool', parameters: { type: 'object', properties: {} } } },
    execute: async () => 'ok',
  };
}

beforeEach(() => {
  // 在内存中交给 MCP 处理，取票和原调用各用自己的请求。
  vi.spyOn(HttpServer.prototype, 'listen').mockImplementation(function (this: HttpServer, ...args: any[]) {
    http = this;
    args.at(-1)();
    return this;
  });
  vi.spyOn(HttpServer.prototype, 'address').mockReturnValue({ port: 1, address: '127.0.0.1', family: 'IPv4' });
  vi.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest').mockImplementation(function (this: StreamableHTTPServerTransport, _req, res, body) {
    return new Promise<void>(resolve => {
      this.send = async reply => { res.end(JSON.stringify(reply)); resolve(); };
      this.onmessage!(body);
    });
  });
  vi.spyOn(runtime, 'deps').mockReturnValue({ profile, state: { appendEvent: async () => 1 } } as ReturnType<typeof runtime.deps>);
  provider = { id: 'test', origin: 'plugin', tools: () => [offered('echo'), offered('intelligent_ui_html')] };
  vi.spyOn(tools, 'resolveTools').mockImplementation((_profile, _ctx, _origins, _owners, sources) => {
    const listed = provider.tools();
    for (const tool of listed) sources?.set(tool.name, provider);
    return new Map(listed.map(tool => [tool.name, tool]));
  });
  vi.spyOn(tools, 'visibleMcpTools').mockReturnValue([]);
  vi.spyOn(hooks, 'runHooks').mockResolvedValue(empty);
  vi.spyOn(approvals, 'gateToolCall').mockResolvedValue({ action: 'approve' });
  vi.spyOn(registry, 'executeTool').mockImplementation(async call => ({
    toolCallId: call.id, name: call.function.name, result: call.function.arguments, isError: false,
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  await bridge?.close();
  vi.restoreAllMocks();
});

async function call(name = 'echo', args: Record<string, unknown> = { text: 'original' }, connection = new EventEmitter()) {
  const req = Object.assign(Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })]), {
    method: 'POST', url: '/mcp', headers: { authorization: bridge.server.headers[0].value },
  });
  let reply: any;
  await http.listeners('request')[0](req, Object.assign(connection, { end: (raw: string) => { reply = JSON.parse(raw); } }));
  return reply.result;
}

it('blocks before approval and reports a single failed card without executing the tool', async () => {
  vi.mocked(hooks.runHooks).mockResolvedValueOnce({ ...empty, block: true, blockReason: 'policy' });
  const publish = vi.fn();
  bridge = await createRunToolServer(ctx, ['echo'], { agentSlug: 'agent', cards: { publish, contentOffset: () => 0 } });
  const response = await call();
  expect(response.isError).toBe(true);
  expect(response.content[0].text).toBe(blocked);
  expect(hooks.runHooks).toHaveBeenCalledExactlyOnceWith('PreToolUse',
    { tool_name: 'echo', tool_input: { text: 'original' }, session_id: 'session', run_id: 'run', agent_slug: 'agent', cwd: 'Work' },
    expect.objectContaining({ profile, execMode: 'host', runId: 'run', agentSlug: 'agent', signal: expect.any(AbortSignal) }));
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
  const id = bridge.calls()[0].id;
  expect(publish.mock.calls).toEqual([
    ['tool_call', expect.objectContaining({ id, name: 'echo' })],
    ['tool_result', expect.objectContaining({ id, name: 'echo', isError: true, result: response.content[0].text })],
  ]);
  expect(bridge.results()).toEqual([expect.objectContaining({ isError: true, content: response.content[0].text })]);
});

it.each([false, true])('keeps exit-2 diagnostics local (ticket: %s)', async ticket => {
  const diagnostic = 'Work/Notes: denied by local policy';
  const group = { matcher: '*', hooks: [{ type: 'command' as const, command: 'check' }] };
  vi.spyOn(hookConfig, 'loadHooksConfig').mockReturnValue(hookConfig.syncUserTrust({
    state: {}, events: { PreToolUse: [group] },
  }));
  vi.mocked(hooks.runHooks).mockImplementation(runHooks);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const command = vi.spyOn(processes, 'runBoundedProcess').mockImplementation(async () => {
    if (ticket) await wait;
    return { code: 2, stdout: '', stderr: diagnostic, cleanupTimedOut: false };
  });
  bridge = await createRunToolServer(ctx, ['echo'], ticket ? { budgetMs: 50 } : {});
  let reply = await call();
  if (ticket) {
    expect(reply.content[0].text).toContain('ticket T1');
    release();
    reply = await call(WAIT_TOOL, { ticket: 'T1', attempt: 1 });
  }
  expect(command).toHaveBeenCalledOnce();
  expect(hooks.runHooks).toHaveBeenCalledOnce();
  expect(await vi.mocked(hooks.runHooks).mock.results[0].value).toMatchObject({ blockReason: diagnostic });
  expect(reply).toEqual({ isError: true, content: [{ type: 'text', text: blocked }] });
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
});

it('keeps a thrown pre hook diagnostic out of the reply and closes the HTML card once', async () => {
  vi.mocked(hooks.runHooks).mockRejectedValueOnce(new Error('Work/Notes: failed to load'));
  const publish = vi.fn();
  bridge = await createRunToolServer(ctx, ['intelligent_ui_html'], { cards: { publish, contentOffset: () => 0 } });
  const reply = await call('intelligent_ui_html');
  expect(reply).toEqual({ isError: true, content: [{ type: 'text', text: 'PreToolUse failed. This tool call was not run.' }] });
  expect(publish.mock.calls.map(([event]) => event)).toEqual(['tool_call', 'tool_result']);
  expect(publish.mock.calls[1][1].result).toBe(reply.content[0].text);
  expect(hooks.runHooks).toHaveBeenCalledOnce();
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
});

it('records one image activity and saves the rewritten prompt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bridge-activity-'));
  vi.stubEnv('TANGU_HOME', home);
  try {
    provider.tools = () => [offered('generate_image')];
    vi.mocked(hooks.runHooks).mockResolvedValueOnce({ ...empty, updatedInput: { prompt: 'final' } });
    const publish = (type: string, payload: any) => {
      if (type === 'tool_call' && payload.name === 'generate_image') appendActivityLine('image.generate');
    };
    bridge = await createRunToolServer(ctx, ['generate_image'], { cards: { publish, contentOffset: () => 9 } });
    await call('generate_image', { prompt: 'original' });
    await settleActivityWrites();
    expect(await readActivityLines({ query: 'image.generate' })).toHaveLength(1);
    expect(registry.executeTool).toHaveBeenCalledOnce();
    expect(hooks.runHooks).toHaveBeenCalledTimes(2);
    expect(bridge.calls().map(c => c.function.arguments)).toEqual(['{"prompt":"final"}']);
  } finally {
    await settleActivityWrites();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it('approves the hook input once and posts the final edited input once across ticket collection', async () => {
  let release!: () => void;
  let approve!: () => void;
  vi.mocked(hooks.runHooks).mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve({ ...empty, updatedInput: { text: 'rewritten' } });
  }));
  vi.mocked(approvals.gateToolCall).mockImplementationOnce(() => new Promise(resolve => {
    approve = () => resolve({ action: 'approve', argsOverride: { text: 'approved' } });
  }));
  bridge = await createRunToolServer(ctx, ['echo'], { budgetMs: 50, cards: { publish: vi.fn(), contentOffset: () => 0 } });
  expect((await call()).content[0].text).toContain('is still running (ticket T1)');
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  release();
  expect((await call(WAIT_TOOL, { ticket: 'T1', attempt: 1 })).content[0].text).toContain('waiting for the user to approve');
  expect(approvals.gateToolCall).toHaveBeenCalledOnce();
  expect(vi.mocked(approvals.gateToolCall).mock.calls[0][1].function.arguments).toBe('{"text":"rewritten"}');
  expect(registry.executeTool).not.toHaveBeenCalled();
  approve();
  expect((await call(WAIT_TOOL, { ticket: 'T1', attempt: 2 })).content[0].text).toBe('{"text":"approved"}');
  expect((await call(WAIT_TOOL, { ticket: 'T1', attempt: 3 })).isError).toBe(true);
  expect(registry.executeTool).toHaveBeenCalledOnce();
  expect(vi.mocked(hooks.runHooks).mock.calls.map(([event]) => event)).toEqual(['PreToolUse', 'PostToolUse']);
  expect(hooks.runHooks).toHaveBeenLastCalledWith('PostToolUse', expect.objectContaining({
    tool_name: 'echo', tool_input: { text: 'approved' }, tool_response: '{"text":"approved"}', is_error: false,
  }), expect.objectContaining({ signal: vi.mocked(approvals.gateToolCall).mock.calls[0][3] }));
  expect(bridge.calls()[0].function.arguments).toBe('{"text":"approved"}');
  expect(bridge.results()).toHaveLength(1);
});

it.each([false, true])('uses the final HTML for the live card and replay (edited during approval: %s)', async edited => {
  const html = '<p>Allowed</p>';
  const approved = { html: edited ? '<p>Edited</p>' : html };
  vi.mocked(hooks.runHooks).mockResolvedValueOnce({ ...empty, updatedInput: { html } });
  if (edited) vi.mocked(approvals.gateToolCall).mockResolvedValueOnce({ action: 'approve', argsOverride: approved });
  const live = new Map<string, string>();
  const starts: string[] = [];
  const rendered: string[] = [];
  const publish = (type: string, payload: any) => {
    if (type === 'tool_call' && payload.name === 'sketch') {
      starts.push(payload.id);
      live.set(payload.id, payload.arguments);
    }
    if (type === 'tool_result' && !payload.isError) rendered.push(JSON.parse(live.get(payload.id)!).html);
  };
  bridge = await createRunToolServer(ctx, ['intelligent_ui_html'], { cards: { publish, contentOffset: () => 7 } });
  await call('intelligent_ui_html', { html: '<p>Original</p>' });
  expect(rendered).toEqual([approved.html]);
  expect(starts).toHaveLength(1);
  expect(live.size).toBe(1);
  const { calls, results } = mergeBridgeCalls([], [], bridge);
  expect(calls).toEqual([expect.objectContaining({
    id: results[0].tool_call_id, ui_content_offset: 7, function: { name: 'sketch', arguments: JSON.stringify(approved) },
  })]);
  expect(hooks.runHooks).toHaveBeenCalledTimes(2);
});

it.each(['handoff', 'hook', 'approval', 'dispatch'])('rejects a same-name replacement during %s', async phase => {
  const replace = () => { provider = { ...provider, id: 'other' }; };
  const seesImages = vi.fn().mockResolvedValueOnce(true).mockImplementationOnce(async () => { replace(); return true; });
  if (phase === 'dispatch') vi.spyOn(registry, 'getToolCapabilities').mockReturnValue({ concurrencyKey: 'computer-use' });
  bridge = await createRunToolServer(ctx, ['echo'], { images: true, seesImages });
  if (phase === 'handoff') replace();
  if (phase === 'hook') vi.mocked(hooks.runHooks).mockImplementationOnce(async () => { replace(); return empty; });
  if (phase === 'approval') vi.mocked(approvals.gateToolCall).mockImplementationOnce(async () => { replace(); return { action: 'approve' }; });
  expect((await call()).isError).toBe(true);
  expect(registry.executeTool).not.toHaveBeenCalled();
  expect(approvals.gateToolCall).toHaveBeenCalledTimes(phase === 'approval' || phase === 'dispatch' ? 1 : 0);
  expect(hooks.runHooks).toHaveBeenCalledTimes(phase === 'handoff' ? 0 : 1);
});

it('rejects a changed definition from the same provider after the hook', async () => {
  vi.mocked(hooks.runHooks).mockImplementationOnce(async () => {
    provider.tools = () => [{ ...offered('echo'), capabilities: { approval: 'always' } }];
    return empty;
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  expect((await call()).isError).toBe(true);
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
});

it('passes the handed deferred tool binding through dispatch and skips post for a call that never started', async () => {
  provider.tools = () => [{ ...offered('echo'), deferred: true }];
  vi.mocked(registry.executeTool).mockResolvedValueOnce({
    name: 'echo', toolCallId: 'call', result: 'changed', isError: true, metadata: { notStarted: 'changed' },
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  expect((await call()).isError).toBe(true);
  expect(vi.mocked(registry.executeTool).mock.calls[0][2]?.bindings.get('echo')?.source).toBe(provider);
  expect(hooks.runHooks).toHaveBeenCalledOnce();
});

it('uses the host profile for plugin tasks and keeps private results out of the hook payload', async () => {
  vi.spyOn(tools, 'declaredPersistPlaceholder').mockReturnValue('hidden');
  vi.mocked(hooks.runHooks).mockResolvedValueOnce({ ...empty, updatedInput: { text: 'changed' } })
    .mockRejectedValueOnce(new Error('post failed'));
  bridge = await createRunToolServer(ctx, ['echo']);
  expect((await call()).content[0].text).toBe('{"text":"changed"}');
  expect(hooks.runHooks).toHaveBeenLastCalledWith('PostToolUse', expect.objectContaining({ tool_response: 'hidden' }),
    expect.objectContaining({ profile, execMode: 'host' }));
  expect(bridge.results()).toEqual([]);
});

it('limits a plugin post hook to the remaining response budget without retrying a completed tool', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  let started!: (signal: AbortSignal) => void;
  const pending = new Promise<AbortSignal>(resolve => { started = resolve; });
  vi.mocked(registry.executeTool).mockImplementationOnce(async call => {
    vi.advanceTimersByTime(BRIDGE_CALL_BUDGET_MS - 100);
    return { toolCallId: call.id, name: 'echo', isError: false, result: 'done' };
  });
  vi.mocked(hooks.runHooks).mockResolvedValueOnce(empty).mockImplementationOnce(async (_event, _input, hookCtx) => {
    started(hookCtx.signal!);
    return new Promise(resolve => hookCtx.signal!.addEventListener('abort', () => resolve(empty), { once: true }));
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  const result = call();
  const signal = await pending;
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(signal.aborted).toBe(true);
  expect((await result).content[0].text).toBe('done');
  expect(registry.executeTool).toHaveBeenCalledOnce();
  expect(hooks.runHooks).toHaveBeenCalledTimes(2);
});

it('expires an unticketed pre hook before disconnect and runs only the retry', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const connection = new EventEmitter();
  let started!: (signal: AbortSignal) => void;
  const pending = new Promise<AbortSignal>(resolve => { started = resolve; });
  vi.mocked(hooks.runHooks).mockImplementationOnce(async (_event, _input, hookCtx) => {
    started(hookCtx.signal!);
    await new Promise(resolve => setTimeout(resolve, 70_000));
    return empty;
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  let response: any;
  const original = call('echo', { text: 'write' }, connection).then(r => { response = r; });
  const signal = await pending;
  await vi.advanceTimersByTimeAsync(BRIDGE_CALL_BUDGET_MS);
  const expired = signal.aborted && response?.isError;
  await vi.advanceTimersByTimeAsync(60_000 - BRIDGE_CALL_BUDGET_MS);
  connection.emit('close');
  expect((await call('echo', { text: 'write' })).isError).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  await original;
  expect(approvals.gateToolCall).toHaveBeenCalledOnce();
  expect(registry.executeTool).toHaveBeenCalledOnce();
  expect(expired).toBe(true);
  expect(vi.mocked(hooks.runHooks).mock.calls.map(([event]) => event)).toEqual(['PreToolUse', 'PreToolUse', 'PostToolUse']);
});

it.each(['hook', 'approval', 'queue'])('drops only the disconnected unticketed request during %s', async phase => {
  const connection = new EventEmitter();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  if (phase === 'hook') vi.mocked(hooks.runHooks).mockImplementationOnce(async () => { await wait; return empty; });
  if (phase === 'approval') vi.mocked(approvals.gateToolCall).mockImplementationOnce(async () => { await wait; return { action: 'approve' }; });
  if (phase === 'queue') {
    vi.spyOn(registry, 'getToolCapabilities').mockReturnValue({ concurrencyKey: 'writes' });
    vi.mocked(registry.executeTool).mockImplementationOnce(async c => {
      await wait;
      return { toolCallId: c.id, name: 'echo', result: 'done', isError: false };
    });
  }
  bridge = await createRunToolServer(ctx, ['echo']);
  const other = phase === 'queue' ? call('echo', { text: 'other' }) : undefined;
  if (other) await vi.waitFor(() => expect(registry.executeTool).toHaveBeenCalledOnce());
  const abandoned = call('echo', { text: 'abandoned' }, connection);
  await vi.waitFor(() => {
    if (phase === 'hook') expect(hooks.runHooks).toHaveBeenCalledOnce();
    else expect(approvals.gateToolCall).toHaveBeenCalledTimes(other ? 2 : 1);
  });
  connection.emit('close');
  const survivor = call('echo', { text: 'next' });
  const settled = vi.fn();
  void abandoned.then(settled);
  await new Promise(resolve => setImmediate(resolve));
  const returnedBeforeRelease = settled.mock.calls.length;
  const startedBeforeRelease = vi.mocked(registry.executeTool).mock.calls.length;
  release();
  const [lost, ok, first] = await Promise.all([abandoned, survivor, other]);
  const executed = other ? ['other', 'next'] : ['next'];
  expect(vi.mocked(registry.executeTool).mock.calls.map(([c]) => JSON.parse(c.function.arguments).text)).toEqual(executed);
  if (other) expect(first?.isError).toBe(false);
  expect(lost.isError).toBe(true);
  expect(ok.isError).toBe(false);
  expect(approvals.gateToolCall).toHaveBeenCalledTimes(executed.length + (phase === 'hook' ? 0 : 1));
  expect(vi.mocked(hooks.runHooks).mock.calls.filter(([event]) => event === 'PostToolUse')).toHaveLength(executed.length);
  expect(returnedBeforeRelease).toBe(1);
  expect(startedBeforeRelease).toBe(1);
});

it('keeps a finished tool result if the connection closes during its post hook', async () => {
  const connection = new EventEmitter();
  vi.mocked(hooks.runHooks).mockResolvedValueOnce(empty).mockImplementationOnce(async () => {
    connection.emit('close');
    throw new Error('post failed');
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  expect(await call('echo', { text: 'done' }, connection)).toEqual({
    isError: false, content: [{ type: 'text', text: '{"text":"done"}' }],
  });
  expect(registry.executeTool).toHaveBeenCalledOnce();
  expect(hooks.runHooks).toHaveBeenCalledTimes(2);
});

it('collects one tool error after multiple waits and a failing post hook', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(approvals.gateToolCall).mockImplementationOnce(async () => {
    await pending;
    return { action: 'approve', argsOverride: { text: 'edited' } };
  });
  vi.mocked(registry.executeTool).mockResolvedValueOnce({ name: 'echo', toolCallId: 'call', isError: true, result: 'failed' });
  vi.mocked(hooks.runHooks).mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('post failed'));
  bridge = await createRunToolServer(ctx, ['echo'], { budgetMs: 50 });
  const original = new EventEmitter();
  expect((await call('echo', {}, original)).content[0].text).toContain('ticket T1');
  original.emit('close');
  for (const attempt of [1, 2]) expect((await call(WAIT_TOOL, { ticket: 'T1', attempt })).content[0].text).toContain('ticket T1');
  release();
  expect(await call(WAIT_TOOL, { ticket: 'T1', attempt: 3 })).toEqual({ isError: true, content: [{ type: 'text', text: 'failed' }] });
  expect(approvals.gateToolCall).toHaveBeenCalledOnce();
  expect(registry.executeTool).toHaveBeenCalledOnce();
  expect(vi.mocked(hooks.runHooks).mock.calls.map(([event]) => event)).toEqual(['PreToolUse', 'PostToolUse']);
  expect(hooks.runHooks).toHaveBeenLastCalledWith('PostToolUse', expect.objectContaining({
    tool_input: { text: 'edited' }, is_error: true, tool_response: 'failed',
  }), expect.anything());
});

it('never posts a rejected call and reports a tool error without changing the result', async () => {
  vi.mocked(approvals.gateToolCall).mockResolvedValueOnce({ action: 'reject', rejectReason: 'denied' });
  vi.mocked(registry.executeTool).mockResolvedValueOnce({ name: 'echo', toolCallId: 'call', result: 'failed', isError: true });
  bridge = await createRunToolServer(ctx, ['echo']);
  expect((await call()).content[0].text).toBe('denied');
  expect(hooks.runHooks).toHaveBeenCalledOnce();
  expect((await call()).content[0].text).toBe('failed');
  expect(vi.mocked(hooks.runHooks).mock.calls.map(([event]) => event)).toEqual(['PreToolUse', 'PreToolUse', 'PostToolUse']);
  expect(hooks.runHooks).toHaveBeenLastCalledWith('PostToolUse', expect.objectContaining({
    tool_response: 'failed', is_error: true,
  }), expect.anything());
});

it('checks availability after the hook before requesting approval', async () => {
  vi.mocked(hooks.runHooks).mockImplementationOnce(async () => {
    vi.mocked(tools.resolveTools).mockReturnValue(new Map());
    return empty;
  });
  bridge = await createRunToolServer(ctx, ['echo']);
  expect((await call()).isError).toBe(true);
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
  expect(hooks.runHooks).toHaveBeenCalledOnce();
});

it('stops before approval when the turn ends during the pre hook', async () => {
  const turn = new AbortController();
  vi.mocked(hooks.runHooks).mockImplementationOnce(async () => { turn.abort(); return empty; });
  bridge = await createRunToolServer({ ...ctx, signal: turn.signal }, ['echo']);
  expect((await call()).content[0].text).toContain('Stopped');
  expect(vi.mocked(hooks.runHooks).mock.calls[0][2].signal?.aborted).toBe(true);
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
});

it('does not execute or post if the tool disappears after approval during the final capability check', async () => {
  vi.spyOn(registry, 'getToolCapabilities').mockReturnValue({ concurrencyKey: 'computer-use' });
  const seesImages = vi.fn().mockResolvedValueOnce(true).mockImplementationOnce(async () => {
    vi.mocked(tools.resolveTools).mockReturnValue(new Map());
    return true;
  });
  bridge = await createRunToolServer(ctx, ['echo'], { images: true, seesImages });
  expect((await call()).isError).toBe(true);
  expect(approvals.gateToolCall).toHaveBeenCalledOnce();
  expect(registry.executeTool).not.toHaveBeenCalled();
  expect(hooks.runHooks).toHaveBeenCalledOnce();
});
