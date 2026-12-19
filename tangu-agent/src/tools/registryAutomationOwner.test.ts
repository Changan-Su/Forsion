/**
 * 评审 3:插件自动化规则的 tool_call,执行时这次真正解析到的实现必须出自规则所属插件的 provider;
 * 同名工具被别的 provider 接走时不执行,带回 automationToolNotOwned 让执行器停用规则。
 */
import { describe, expect, it, vi } from 'vitest';
import { createTanguProfile } from '../profiles/tangu.js';
import type { ToolContext } from './toolTypes.js';

vi.mock('../services/checkpoints.js', () => ({ snapshotBeforeWrite: vi.fn(async () => null), recordPostWrite: vi.fn() }));
vi.mock('../services/userActivity.js', () => ({ appendActivityLine: vi.fn() }));
import { executeTool } from './registry.js';

const call = { id: 'c1', type: 'function' as const, function: { name: 'demo_restock', arguments: '{"qty":3}' } };
function context(providerId: string, execute: () => string, owner?: (id: string | undefined) => boolean): ToolContext {
  const profile = createTanguProfile({ sandboxMode: 'none' });
  profile.toolLoadout.providers = [{ id: providerId, tools: () => [{
    name: 'demo_restock', mode: 'host', capabilities: { sideEffect: 'read' },
    definition: { type: 'function', function: { name: 'demo_restock', description: '', parameters: {} } }, execute,
  }] }];
  return { userId: 'u', appId: 'tangu', sessionId: 's', runId: 'r', cwd: '/tmp', execMode: 'host',
    profile, hostSandbox: { mode: 'off', network: 'deny' }, ...(owner ? { automationToolOwner: owner } : {}) } as ToolContext;
}

describe('automationToolOwner', () => {
  const owner = (id: string | undefined) => id === 'demo-shop-provider';
  it('解析到别的 provider 的同名工具 → 不执行,带 automationToolNotOwned', async () => {
    const execute = vi.fn(() => 'ran');
    const r = await executeTool(call, context('someone-else-provider', execute, owner));
    expect([r.isError, r.metadata?.automationToolNotOwned]).toEqual([true, true]);
    expect(execute).not.toHaveBeenCalled();
  });
  it('解析到本插件的 provider → 照常执行;没传 owner 的调用不受影响', async () => {
    const own = vi.fn(() => 'ran');
    expect((await executeTool(call, context('demo-shop-provider', own, owner))).result).toBe('ran');
    const plain = vi.fn(() => 'ran');
    expect((await executeTool(call, context('someone-else-provider', plain))).result).toBe('ran');
    expect([own, plain].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });
});
