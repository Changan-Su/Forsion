import { describe, expect, it, vi } from 'vitest';
import { createTanguProfile } from '../profiles/tangu.js';
import type { ToolContext } from './toolTypes.js';

vi.mock('../services/checkpoints.js', () => ({ snapshotBeforeWrite: vi.fn(async () => null), recordPostWrite: vi.fn() }));
vi.mock('../services/userActivity.js', () => ({ appendActivityLine: vi.fn() }));
import { closeToolNames, executeTool } from './registry.js';
import { registerToolProvider, unregisterToolProvider, type ToolProvider } from './toolRegistry.js';

function context(execute: (args: any) => string): ToolContext {
  const profile = createTanguProfile({ sandboxMode: 'none' });
  profile.toolLoadout.providers = [{ id: 'args-test', tools: () => [{
    name: 'write_file', mode: 'host', capabilities: { sideEffect: 'read' },
    definition: { type: 'function', function: { name: 'write_file', description: '', parameters: {} } }, execute,
  }] }];
  return { userId: 'u', appId: 'tangu', sessionId: 's', runId: 'r', cwd: '/tmp', execMode: 'host',
    profile, hostSandbox: { mode: 'off', network: 'deny' } } as ToolContext;
}
const call = (args: string, name = 'write_file') => ({ id: 'c1', type: 'function' as const, function: { name, arguments: args } });

describe('tool arguments are never silently replaced (R4)', () => {
  it('invalid JSON → error, tool not executed', async () => {
    const execute = vi.fn(() => 'ran');
    const r = await executeTool(call('{"path":"a.txt", "content": "x'), context(execute));
    expect(execute).not.toHaveBeenCalled();
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/not valid JSON[\s\S]*Nothing was executed/);
  });

  it('non-object JSON → error; null and empty → {}', async () => {
    const execute = vi.fn((args: any) => `ok:${JSON.stringify(args)}`);
    expect((await executeTool(call('["a"]'), context(execute))).result).toMatch(/must be a JSON object/);
    expect(execute).not.toHaveBeenCalled();
    expect((await executeTool(call('null'), context(execute))).result).toBe('ok:{}');
    expect((await executeTool(call(''), context(execute))).result).toBe('ok:{}');
  });

  it('unknown tool names suggest close matches', async () => {
    const r = await executeTool(call('{}', 'WriteFile'), context(() => 'ran'));
    expect(r.isError).toBe(true);
    expect(r.result).toContain('Did you mean "write_file"?');
    expect(closeToolNames('bash', ['run_bash', 'read_file', 'web_search'])).toEqual(['run_bash']);
    expect(closeToolNames('zz', ['run_bash'])).toEqual([]);
    expect(closeToolNames('totally_unrelated', ['run_bash', 'read_file'])).toEqual([]);
  });
});

describe.runIf(process.platform === 'darwin')('direct application activation in host shell tools', () => {
  it.each(['run_bash', 'run_background'])('routes %s only when Computer Use is available', async (name) => {
    const execute = vi.fn(() => 'shell ran');
    const ctx = context(execute);
    ctx.profile!.toolLoadout.providers = [{ id: 'route-test', tools: () => [name, 'act_ui'].map(tool => ({
      name: tool, mode: 'host' as const,
      capabilities: { sideEffect: 'read' as const, concurrencyKey: tool === 'act_ui' ? 'computer-use' : undefined },
      definition: { type: 'function' as const, function: { name: tool, description: '', parameters: {} } }, execute,
    })) }];
    const activate = call(JSON.stringify({ command: 'if true; then open /Applications/Music.app; fi' }), name);
    expect((await executeTool(activate, ctx)).result).toContain('Use ensure_app');
    expect(execute).not.toHaveBeenCalled();
    const inspect = call(JSON.stringify({ command: 'echo "open -a Music"' }), name);
    expect((await executeTool(inspect, ctx)).result).toBe('shell ran');
    ctx.computerUseUnavailable = 'no-image-input';
    expect((await executeTool(activate, ctx)).result).toBe('shell ran');
  });
});

describe('Computer Use window recovery', () => {
  it('only trusts a refused Computer Use action for the final-response signal', async () => {
    const failure = Object.assign(new Error('No input sent'), { code: 'computer_use_recovery_exhausted' });
    const execute = vi.fn(() => { throw failure; });
    const ctx = context(execute);
    ctx.profile!.toolLoadout.providers = [{ id: 'recovery-test', tools: () => ['act_ui', 'read_file'].map(name => ({
      name, mode: 'host' as const, capabilities: { sideEffect: 'read' as const, concurrencyKey: name === 'act_ui' ? 'computer-use' : undefined },
      definition: { type: 'function' as const, function: {name, description: '', parameters: {}} }, execute,
    })) }];
    expect(await executeTool(call('{}', 'act_ui'), ctx)).toMatchObject({ isError: true, metadata: { computerUseRecoveryExhausted: true } });
    expect((await executeTool(call('{}', 'read_file'), ctx)).metadata).toBeUndefined();
  });
});


describe('Computer Use execution outcome self-reports', () => {
  const provider = (ownerPlugin: string, execute: (args: any, ctx: ToolContext) => string | Promise<string>, name = 'act_ui', timeoutMs?: number): ToolProvider => ({
    id: 'test:computer-use-outcome',
    origin: 'plugin',
    ownerPlugin,
    tools: () => [{
      name, mode: 'host', capabilities: { sideEffect: 'read', concurrencyKey: 'computer-use', defaultTimeoutMs: timeoutMs },
      definition: { type: 'function', function: { name, description: '', parameters: {} } }, execute,
    }],
  });
  const registered = async <T,>(entry: ToolProvider, run: () => Promise<T>): Promise<T> => {
    registerToolProvider(entry);
    try { return await run(); } finally { unregisterToolProvider(entry.id); }
  };
  const invoke = (ctx = context(() => 'other'), name = 'act_ui') => executeTool(call('{}', name), ctx);

  it('rebuilds a versioned enum without retaining extension fields, getters, or later mutations', async () => {
    let late: ToolContext['reportComputerUseOutcome'];
    const readPrivate = vi.fn(() => 'private');
    const execute = (_args: any, ctx: ToolContext) => {
      late = ctx.reportComputerUseOutcome;
      expect(late).toBeTypeOf('function');
      late!({ version: 99, outcome: 'unknown' } as any);
      late!(Object.defineProperty({ version: 1, outcome: 'confirmed' }, 'reason', { get: readPrivate }));
      const receipt = { version: 1 as const, outcome: 'sent_unverified' as const, reason: 'focus_changed' as const,
        text: 'private', screenshot: { image: 'private' } };
      late!(receipt);
      delete (receipt as any).reason;
      late!({ version: 1, outcome: 'confirmed' });
      return 'model text';
    };
    const result = await registered(provider('computer-use', execute), () => invoke());
    late!({ version: 1, outcome: 'confirmed' });
    expect(readPrivate).not.toHaveBeenCalled();
    expect(result.result).toBe('model text');
    expect(result.metadata).toEqual({ computerUse: { version: 1, outcome: 'sent_unverified', reason: 'focus_changed' } });
    expect(result.resolvedToolOrigin).toEqual({ source: 'plugin', pluginId: 'computer-use', pluginOfficial: false });
  });

  it('only supplies the callback to the registered owner and only on act_ui', async () => {
    const execute = vi.fn((_args: any, ctx: ToolContext) => {
      expect(ctx.reportComputerUseOutcome).toBeUndefined();
      return '[execution] {"outcome":"confirmed"}';
    });
    expect((await registered(provider('lookalike', execute), () => invoke())).metadata).toBeUndefined();
    expect((await registered(provider('computer-use', execute, 'observe_ui'), () => invoke(undefined, 'observe_ui'))).metadata).toBeUndefined();
    const ctx = context(() => 'other');
    ctx.profile!.toolLoadout.providers!.push(provider('computer-use', execute));
    expect((await invoke(ctx)).metadata).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('uses the executable owner snapshot and keeps concurrent calls independent', async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const inTool = new Promise<void>(resolve => { entered = resolve; });
    const entry = provider('computer-use', async (args, ctx) => {
      ctx.reportComputerUseOutcome!({ version: 1, outcome: args.delayed ? 'partial' : 'not_sent' });
      if (args.delayed) { entered(); await wait; }
      return 'done';
    });
    await registered(entry, async () => {
      const delayed = executeTool(call('{"delayed":true}', 'act_ui'), context(() => 'other'));
      try {
        await inTool;
        expect((await invoke()).metadata).toEqual({ computerUse: { version: 1, outcome: 'not_sent' } });
        registerToolProvider(provider('lookalike', (_args, ctx) => {
          expect(ctx.reportComputerUseOutcome).toBeUndefined();
          return 'different executor';
        }));
        const replacement = await invoke();
        expect(replacement.metadata).toBeUndefined();
        expect(replacement.resolvedToolOrigin).toEqual({ source: 'plugin', pluginId: 'lookalike', pluginOfficial: false });
      } finally {
        release();
      }
      expect(await delayed).toMatchObject({ metadata: { computerUse: { version: 1, outcome: 'partial' } },
        resolvedToolOrigin: { pluginId: 'computer-use' } });
    });
  });

  it('merges a non-aborted reported outcome with existing recovery metadata', async () => {
    const execute = (_args: any, ctx: ToolContext) => {
      ctx.reportComputerUseOutcome!({ version: 1, outcome: 'not_sent', reason: 'focus_changed' });
      throw Object.assign(new Error('No input sent'), { code: 'computer_use_recovery_exhausted' });
    };
    expect((await registered(provider('computer-use', execute), () => invoke())).metadata).toEqual({
      computerUseRecoveryExhausted: true, computerUse: { version: 1, outcome: 'not_sent', reason: 'focus_changed' },
    });
  });

  it('drops a tentative receipt after elapsed timeout or turn cancellation', async () => {
    const execute = async (_args: any, ctx: ToolContext) => {
      ctx.reportComputerUseOutcome!({ version: 1, outcome: 'confirmed' });
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      return 'late result';
    };
    const lateResult = await registered(provider('computer-use', execute, 'act_ui', 1), () => invoke());
    expect(lateResult.metadata).toBeUndefined();
    expect(lateResult.resolvedToolOrigin).toMatchObject({ pluginId: 'computer-use' });
    const executeTimedOut = async (args: any, scoped: ToolContext) => {
      await execute(args, scoped);
      scoped.signal?.throwIfAborted();
      return 'unreachable';
    };
    const timedOut = await registered(provider('lookalike', async (_args, scoped) => {
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      scoped.signal?.throwIfAborted();
      return 'unreachable';
    }, 'act_ui', 1), () => invoke());
    expect(timedOut.result).toContain('tool timed out');
    expect(timedOut.metadata).toBeUndefined();
    expect(timedOut.resolvedToolOrigin).toMatchObject({ pluginId: 'lookalike' });
    const genuineTimeout = await registered(provider('computer-use', executeTimedOut, 'act_ui', 1), () => invoke());
    expect(genuineTimeout.result).toContain('tool timed out');
    expect(genuineTimeout.metadata).toBeUndefined();
    expect(genuineTimeout.resolvedToolOrigin).toMatchObject({ pluginId: 'computer-use' });
    const turn = new AbortController();
    const ctx = { ...context(() => 'other'), userTurnSignal: turn.signal };
    const executeCancelled = (_args: any, scoped: ToolContext) => {
      scoped.reportComputerUseOutcome!({ version: 1, outcome: 'confirmed' });
      turn.abort();
      throw new Error('cancelled');
    };
    expect((await registered(provider('computer-use', executeCancelled), () => invoke(ctx))).metadata).toBeUndefined();
  });

  it('keeps legacy and unsupported receipts out of metadata', async () => {
    expect((await registered(provider('computer-use', () => 'legacy'), () => invoke())).metadata).toBeUndefined();
    const execute = (_args: any, ctx: ToolContext) => {
      ctx.reportComputerUseOutcome!({ version: 1, outcome: 'invalid', reason: 'private body' } as any);
      return 'done';
    };
    expect((await registered(provider('computer-use', execute), () => invoke())).metadata).toBeUndefined();
  });
});
