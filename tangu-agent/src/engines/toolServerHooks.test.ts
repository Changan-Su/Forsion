import { Server as HttpServer } from 'node:http';
import { Readable } from 'node:stream';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as hooks from '../hooks/index.js';
import * as approvals from '../services/approvals.js';
import * as runtime from '../seams/runtime.js';
import * as registry from '../tools/registry.js';
import * as tools from '../tools/toolRegistry.js';
import { createRunToolServer, WAIT_TOOL } from './toolServer.js';

const profile = { capabilities: { hostExec: true } };
const ctx = { userId: 'u', appId: 'app', sessionId: 'session', runId: 'run', execMode: 'host', cwd: 'Work' } as const;
const empty = { additionalContext: [], systemMessages: [], runs: [] };
let http: HttpServer;
let bridge: Awaited<ReturnType<typeof createRunToolServer>>;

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
  vi.spyOn(runtime, 'deps').mockReturnValue({ profile } as ReturnType<typeof runtime.deps>);
  vi.spyOn(tools, 'resolveTools').mockReturnValue(new Map([['echo', { name: 'echo' } as tools.ToolDef]]));
  vi.spyOn(tools, 'visibleMcpTools').mockReturnValue([]);
  vi.spyOn(hooks, 'runHooks').mockResolvedValue(empty);
  vi.spyOn(approvals, 'gateToolCall').mockResolvedValue({ action: 'approve' });
  vi.spyOn(registry, 'executeTool').mockImplementation(async call => ({
    toolCallId: call.id, name: call.function.name, result: call.function.arguments, isError: false,
  }));
});

afterEach(async () => {
  await bridge?.close();
  vi.restoreAllMocks();
});

async function call(name = 'echo', args: Record<string, unknown> = { text: 'original' }) {
  const req = Object.assign(Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })]), {
    method: 'POST', url: '/mcp', headers: { authorization: bridge.server.headers[0].value },
  });
  let reply: any;
  await http.listeners('request')[0](req, { end: (raw: string) => { reply = JSON.parse(raw); } });
  return reply.result;
}

it('blocks before approval and reports a single failed card without executing the tool', async () => {
  vi.mocked(hooks.runHooks).mockResolvedValueOnce({ ...empty, block: true, blockReason: 'policy' });
  bridge = await createRunToolServer(ctx, ['echo'], { agentSlug: 'agent', cards: { publish: vi.fn(), contentOffset: () => 0 } });
  const response = await call();
  expect(response.isError).toBe(true);
  expect(response.content[0].text).toBe('Blocked by a PreToolUse hook, so this tool call was NOT run: policy');
  expect(hooks.runHooks).toHaveBeenCalledExactlyOnceWith('PreToolUse',
    { tool_name: 'echo', tool_input: { text: 'original' }, session_id: 'session', run_id: 'run', agent_slug: 'agent', cwd: 'Work' },
    expect.objectContaining({ profile, execMode: 'host', runId: 'run', agentSlug: 'agent', signal: expect.any(AbortSignal) }));
  expect(approvals.gateToolCall).not.toHaveBeenCalled();
  expect(registry.executeTool).not.toHaveBeenCalled();
  expect(bridge.results()).toEqual([expect.objectContaining({ isError: true, content: response.content[0].text })]);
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
  expect(bridge.calls()[0].function.arguments).toBe('{"text":"original"}');
  expect(bridge.results()).toHaveLength(1);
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
