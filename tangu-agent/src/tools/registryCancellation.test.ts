import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTanguProfile } from '../profiles/tangu.js';
import type { ToolContext } from './toolTypes.js';
import { withWriteLock } from './writeLock.js';
import { DockerCleanupError } from '../sandbox/dockerLifecycle.js';

const effects = vi.hoisted(() => ({ snapshot: vi.fn(), activity: vi.fn(), postWrite: vi.fn() }));
vi.mock('../services/checkpoints.js', () => ({ snapshotBeforeWrite: effects.snapshot, recordPostWrite: effects.postWrite }));
vi.mock('../services/userActivity.js', () => ({ appendActivityLine: effects.activity }));
import { executeTool } from './registry.js';
import * as custom from './customTools.js';
import * as runtime from '../seams/runtime.js';

const call = { id: 'write1', type: 'function' as const, function: { name: 'write_file', arguments: '{"path":"audit.txt","content":"test"}' } };
function context(execute: (args: any, ctx: ToolContext) => Promise<string> | string, signal?: AbortSignal, timeoutMs = 1000): ToolContext {
  const profile = createTanguProfile({ sandboxMode: 'none' });
  profile.toolLoadout.providers = [{ id: 'cancellation-test', tools: () => [{
    name: 'write_file', mode: 'host', capabilities: { sideEffect: 'write', defaultTimeoutMs: timeoutMs },
    definition: { type: 'function', function: { name: 'write_file', description: '', parameters: {} } }, execute,
  }] }];
  return { userId: 'u', appId: 'tangu', sessionId: 's', runId: 'r', cwd: '/tmp', execMode: 'host',
    profile, signal, hostSandbox: { mode: 'off', network: 'deny' } } as ToolContext;
}

beforeEach(() => { vi.clearAllMocks(); effects.snapshot.mockResolvedValue(null); });

describe('tool cancellation lifecycle', () => {
  it('propagates unconfirmed Docker cleanup after cancellation without rolling back into a live mount', async () => {
    const ac = new AbortController();
    const undo = vi.fn();
    effects.snapshot.mockResolvedValueOnce(undo);
    const error = new DockerCleanupError('still-running', 'daemon unavailable');
    await expect(executeTool(call, context(() => { ac.abort(); throw error; }, ac.signal))).rejects.toBe(error);
    expect(undo).not.toHaveBeenCalled();
  });

  it('never starts an already cancelled tool, including implementations that ignore signals', async () => {
    const ac = new AbortController(); ac.abort();
    const execute = vi.fn(() => 'should never run');
    await expect(executeTool(call, context(execute, ac.signal))).rejects.toMatchObject({ name: 'AbortError' });
    expect(execute).not.toHaveBeenCalled();
    expect(effects.snapshot).not.toHaveBeenCalled();
  });

  it('a tool cancelled while waiting for the write lock does not revive when the lock opens', async () => {
    let release!: () => void;
    const held = withWriteLock(() => new Promise<void>((resolve) => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const ac = new AbortController();
    const execute = vi.fn(() => 'should never run');
    const pending = executeTool(call, context(execute, ac.signal));
    ac.abort();
    release();
    await held;
    expect((await pending).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(effects.snapshot).not.toHaveBeenCalled();
  });

  it('checks cancellation again after an asynchronous write checkpoint', async () => {
    const ac = new AbortController();
    effects.snapshot.mockImplementationOnce(async () => { ac.abort(); return null; });
    const execute = vi.fn(() => 'should never run');
    expect((await executeTool(call, context(execute, ac.signal))).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps the write lock until a non-cooperative timed-out operation actually settles', async () => {
    let release!: (value: string) => void;
    let scopedSignal: AbortSignal | undefined;
    let completed = false;
    const first = executeTool(call, context((_args, ctx) => {
      scopedSignal = ctx.signal;
      return new Promise<string>((resolve) => { release = resolve; });
    }, undefined, 30)).then((r) => { completed = true; return r; });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const secondExecute = vi.fn(() => 'second completed');
    const second = executeTool({ ...call, id: 'write2' }, context(secondExecute));
    try {
      await vi.waitFor(() => expect(scopedSignal?.aborted).toBe(true));
      expect(completed).toBe(false); // deadline 没有 Promise.race 掩盖仍在执行的副作用。
      expect(secondExecute).not.toHaveBeenCalled();
    } finally { release('first actually completed'); }
    await first;
    expect((await second).isError).toBe(false);
    expect(secondExecute).toHaveBeenCalledOnce();
  });
});

describe('bounded tool waits', () => {
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  it.each(['stop', 'timeout'] as const)('releases the caller on %s but keeps the writer and checkpoint isolated', async cause => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ac = new AbortController();
    let finish!: (value: string) => void;
    let scoped!: ToolContext;
    const undo = vi.fn();
    effects.snapshot.mockResolvedValueOnce(undo);
    const displayFile = vi.fn();
    const ctx = context((_args, value) => {
      scoped = value;
      return new Promise(resolve => { finish = resolve; });
    }, ac.signal, 25);
    const pending = executeTool(call, { ...ctx, displayFile }).catch(e => e.name);
    const next = vi.fn(async () => {});
    await turn();
    const queued = withWriteLock(next);
    try {
      if (cause === 'stop') ac.abort();
      else await vi.advanceTimersByTimeAsync(25);
      expect(scoped.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(2999);
      expect(await Promise.race([pending, 'pending'])).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
      const result = await Promise.race([pending, 'pending']);
      if (cause === 'stop') expect(result).toBe('AbortError');
      else expect(result).toMatchObject({ isError: true, result: expect.stringContaining('timed out') });
      expect(next).not.toHaveBeenCalled();
      expect(undo).not.toHaveBeenCalled();
      scoped.displayFile!({ name: 'late', path: 'late' });
      expect(displayFile).not.toHaveBeenCalled();
    } finally {
      finish('late');
      await Promise.all([pending, queued]);
      vi.useRealTimers();
    }
    expect(next).toHaveBeenCalledOnce();
    expect(effects.activity).not.toHaveBeenCalled();
    expect(effects.postWrite).not.toHaveBeenCalled();
  });

  it('Stop interrupts the soft timeout grace of a read and closes output channels', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const ac = new AbortController();
    const send = vi.fn();
    let ctx!: ToolContext;
    const base = context(() => '', ac.signal);
    const name = 'test_probe';
    base.profile!.toolLoadout.providers = [{ id: 'test:read', tools: () => [{
      name, mode: 'host', capabilities: { sideEffect: 'none', defaultTimeoutMs: 50 }, clientCapability: 'test.actions',
      definition: { type: 'function', function: { name, description: 'Read', parameters: { type: 'object' } } },
      execute: (_args, value) => { ctx = value; return new Promise<never>(() => {}); },
    }] }];
    const pending = executeTool({ ...call, function: { name, arguments: '{}' } }, {
      ...base, client: 'mobile/2.12.0', clientCapabilities: ['test.actions'], collectImage: send, displayFile: send, presentDesk: send, persistImageFiles: send, requestClientAction: send,
    }).catch(e => e.name);
    try {
      await vi.advanceTimersByTimeAsync(100);
      expect(ctx.signal?.aborted).toBe(true);
      expect(await Promise.race([pending, 'pending'])).toBe('pending');
      ac.abort();
      await turn();
      expect(await Promise.race([pending, 'pending'])).toBe('AbortError');
      expect(ctx.collectImage!({ url: 'late' })).toBe(false);
      ctx.presentDesk!({ views: [] });
      ctx.displayFile!({ name: 'late' });
      await expect(ctx.persistImageFiles!([])).rejects.toMatchObject({ name: 'AbortError' });
      expect(await ctx.requestClientAction!({ ns: 'test', op: 'late' })).toMatchObject({ ok: false });
      expect(send).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('stops waiting for the lock before the holder finishes', async () => {
    const ac = new AbortController();
    let release!: () => void;
    const held = withWriteLock(() => new Promise<void>(resolve => { release = resolve; }));
    const execute = vi.fn(() => 'unreachable');
    const pending = executeTool(call, context(execute, ac.signal)).catch(e => e.name);
    await turn();
    try {
      ac.abort();
      await turn();
      expect(await Promise.race([pending, 'pending'])).not.toBe('pending');
    } finally {
      release();
      await Promise.all([held, pending]);
    }
    expect(execute).not.toHaveBeenCalled();
  });
});

it.each(['custom', 'mcp'])('detaches an unresponsive %s call and observes its late rejection', async kind => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const ac = new AbortController();
  let fail!: () => void;
  const execute = vi.fn(() => new Promise<never>((_, reject) => { fail = () => reject(new Error('late')); }));
  vi.spyOn(custom, 'executeCustomTool').mockImplementation(execute);
  vi.spyOn(runtime, 'deps').mockReturnValue({ mcp: { callTool: execute } } as any);
  try {
    const name = 'slow_external';
    const tool = { name, serverName: 'test', definition: { type: 'function', function: { name, parameters: {} } } };
    const ctx = context(() => 'unused', ac.signal);
    ctx.preset = 'coding';
    ctx[kind === 'custom' ? 'customTools' : 'mcpTools'] = new Map([[name, tool as any]]);
    const pending = executeTool({ ...call, function: { name, arguments: '{}' } }, ctx).catch(e => e.name);
    expect(execute).toHaveBeenCalledOnce();
    ac.abort();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await Promise.race([pending, 'pending'])).toBe('AbortError');
  } finally {
    fail?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
