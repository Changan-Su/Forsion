/**
 * 审批卡写明工具来自哪个拓展(插件二次拓展第 5 期第 4 步):approval_request 多一个 addon 字段(只加字段、只作展示)。
 * 钉住:① 归属只认本次 run 解析出来的那一份(会话自带的同名工具、MCP、普通插件的工具都不带);
 *       ② gateToolCall 拿到归属才带 addon,没有就和今天逐字一样;改参重闸照样带着。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ publish: vi.fn(async (..._args: any[]) => 1) }));
vi.mock('./eventBus.js', () => ({ publish: state.publish }));
vi.mock('../hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { gateToolCall, resolveApproval } from './approvals.js';
import { registerToolProvider, unregisterToolProvider, type ToolDef, type ToolProvider } from '../tools/toolRegistry.js';
import { toolAddonOf } from '../tools/registry.js';
import type { ToolCall } from '../core/types.js';
import type { ToolContext } from '../tools/toolTypes.js';
import type { AppProfile } from '../seams/appProfile.js';
import { createTanguProfile } from '../profiles/index.js';

const mk = (name: string, extra?: Partial<ToolDef>): ToolDef => ({
  name,
  definition: { type: 'function', function: { name, description: `${name} desc`, parameters: { type: 'object', properties: {} } } },
  execute: () => '',
  ...extra,
});
const tangu = createTanguProfile({ sandboxMode: 'none' });
const profile = (): AppProfile => tangu;
const ctx = (over?: Partial<ToolContext>): ToolContext => ({ userId: 'u', sessionId: 's', appId: 'a', execMode: 'host', profile: profile(), ...over }) as ToolContext;
const call = (name: string, args = '{}'): ToolCall => ({ id: `c-${name}`, type: 'function', function: { name, arguments: args } }) as ToolCall;

const attribution = { package: 'Kit-addon', id: 'kit-addon', extends: ['flashcards'] };
const addonProvider: ToolProvider = {
  id: 'addon:Kit-addon:kit-engine:kit', origin: 'plugin', ownerPlugin: 'kit-engine', addon: attribution,
  tools: () => [mk('kit_push', { capabilities: { approval: 'always' } }), mk('kit_read')],
};
const plainPlugin: ToolProvider = { id: 'plain-plugin', origin: 'plugin', ownerPlugin: 'plain', tools: () => [mk('plain_push', { capabilities: { approval: 'always' } })] };

afterEach(() => {
  unregisterToolProvider(addonProvider.id);
  unregisterToolProvider(plainPlugin.id);
  state.publish.mockClear();
});

async function requestOf(name: string, over: Record<string, unknown>): Promise<Record<string, any>> {
  const p = gateToolCall('run-1', call(name), { sessionId: 's', execMode: 'host', approvalMode: 'full', profile: profile(), ...over } as any);
  await vi.waitFor(() => expect(state.publish.mock.calls.some((c) => c[1] === 'approval_request')).toBe(true));
  const ev = state.publish.mock.calls.find((c) => c[1] === 'approval_request')![2] as Record<string, any>;
  resolveApproval(ev.approvalId, { action: 'reject' });
  await p;
  return ev;
}

describe('toolAddonOf:只认本次 run 会执行的那一份', () => {
  it('拓展的工具 → 包的目录名 / 生效 id / 原插件;普通插件、没有的工具、MCP → 不带', () => {
    registerToolProvider(addonProvider);
    registerToolProvider(plainPlugin);
    expect(toolAddonOf('kit_read', ctx())).toEqual(attribution);
    expect(toolAddonOf('plain_push', ctx())).toBeUndefined();
    expect(toolAddonOf('nope', ctx())).toBeUndefined();
    expect(toolAddonOf('mcp__kit__x', ctx())).toBeUndefined();
  });
  it('会话自带的同名工具(自定义工具)把拓展的那件顶掉 → 不带', () => {
    registerToolProvider(addonProvider);
    const customTools = new Map([['kit_read', mk('kit_read')]]);
    expect(toolAddonOf('kit_read', ctx({ customTools } as any))).toBeUndefined();
    expect(toolAddonOf('kit_push', ctx({ customTools } as any))).toEqual(attribution);
  });
  it('返回的是拷贝:改了不动注册表里的标', () => {
    registerToolProvider(addonProvider);
    const a = toolAddonOf('kit_read', ctx())!;
    a.extends.push('x');
    expect(addonProvider.addon!.extends).toEqual(['flashcards']);
  });
});

describe('approval_request.addon', () => {
  it('调用方给了归属 → 事件带 addon(目录名 / id / 原插件)', async () => {
    registerToolProvider(addonProvider);
    const ev = await requestOf('kit_push', { addon: attribution });
    expect(ev.addon).toEqual({ package: 'Kit-addon', id: 'kit-addon', extends: ['flashcards'] });
    expect(ev.name).toBe('kit_push');
  });
  it('生效 id 为空时不带 id 键', async () => {
    registerToolProvider(addonProvider);
    const ev = await requestOf('kit_push', { addon: { package: 'Kit-addon', id: null, extends: ['flashcards'] } });
    expect(ev.addon).toEqual({ package: 'Kit-addon', extends: ['flashcards'] });
  });
  it('没有归属 → 事件里没有 addon 这个键(和今天一样)', async () => {
    registerToolProvider(plainPlugin);
    const ev = await requestOf('plain_push', {});
    expect('addon' in ev).toBe(false);
  });
});
