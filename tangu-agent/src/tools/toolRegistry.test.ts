/**
 * resolveTools 的每-agent 内置工具黑白名单(tools_mode/tools_list)+ listLoadoutTools 目录范围。
 * 铁律:名单只约束「无门禁、非豁免」的内置工具——门禁工具/exit_plan_mode/ask_user/非内置(MCP/app)
 * 一律不受名单影响(allow 模式不得饿死 Muse/inbox 系)。
 */
import { describe, it, expect } from 'vitest';
import { registerToolProvider, resolveTools, listLoadoutTools, declaredApproval, type ToolDef, type ToolProvider } from './toolRegistry.js';
import { toolNeedsApproval } from '../services/approvals.js';
import type { ToolContext } from './toolTypes.js';
import type { AppProfile } from '../seams/appProfile.js';

const mk = (name: string, extra?: Partial<ToolDef>): ToolDef => ({
  name,
  definition: { type: 'function', function: { name, description: `${name} desc`, parameters: {} } },
  execute: () => '',
  ...extra,
});

// 本文件独立模块环境(vitest isolate):注册假 provider 不污染其他测试
registerToolProvider({
  id: 'test:loadout',
  tools: () => [
    mk('plain_a'),
    mk('plain_b'),
    mk('gated_x', { isEnabledFor: () => true }),
    mk('exit_plan_mode'),
  ],
});

const appProvider: ToolProvider = { id: 'test:app', tools: () => [mk('app_tool')] };
const profile = (withApp = false): AppProfile =>
  ({ toolLoadout: { builtins: 'all', providers: withApp ? [appProvider] : [] } }) as unknown as AppProfile;
const ctx = (over?: Partial<ToolContext>): ToolContext =>
  ({ userId: 'u', sessionId: 's', appId: 'a', ...over }) as ToolContext;

describe('resolveTools tools_mode/tools_list', () => {
  it('无名单:全部可见', () => {
    const names = [...resolveTools(profile(), ctx()).keys()];
    expect(names).toEqual(['plain_a', 'plain_b', 'gated_x', 'exit_plan_mode']);
  });

  it('deny:名单内的普通工具被砍,其余保留', () => {
    const names = [...resolveTools(profile(), ctx({ toolsMode: 'deny', toolsList: ['plain_a'] })).keys()];
    expect(names).toEqual(['plain_b', 'gated_x', 'exit_plan_mode']);
  });

  it('allow:仅名单内的普通工具保留;门禁/豁免工具不受影响(空名单不饿死它们)', () => {
    const names = [...resolveTools(profile(), ctx({ toolsMode: 'allow', toolsList: [] })).keys()];
    expect(names).toEqual(['gated_x', 'exit_plan_mode']);
    const names2 = [...resolveTools(profile(), ctx({ toolsMode: 'allow', toolsList: ['plain_b'] })).keys()];
    expect(names2).toEqual(['plain_b', 'gated_x', 'exit_plan_mode']);
  });

  it('deny 砍不动门禁与豁免工具;非内置(app/MCP)工具不受 allow 约束', () => {
    const names = [...resolveTools(profile(true), ctx({ toolsMode: 'deny', toolsList: ['gated_x', 'exit_plan_mode', 'app_tool'] })).keys()];
    expect(names).toContain('gated_x');
    expect(names).toContain('exit_plan_mode');
    expect(names).toContain('app_tool');
    const allowNames = [...resolveTools(profile(true), ctx({ toolsMode: 'allow', toolsList: [] })).keys()];
    expect(allowNames).toContain('app_tool');
  });
});

describe('listLoadoutTools', () => {
  it('目录=无门禁、非豁免的内置工具(与名单约束范围严格一致)', () => {
    const names = listLoadoutTools().map((t) => t.name);
    expect(names).toEqual(['plain_a', 'plain_b']);
    expect(listLoadoutTools()[0].description).toBe('plain_a desc');
  });
});

// 插件工具审批:capabilities.approval:'command' 自声明并入 run_bash 档。门禁用 () => false 让 resolveTools
// 滤掉这俩桩工具(不污染上面的全局可见性/目录断言);declaredApproval 不看门禁,仍能读到声明——这正是要点:
// 工具当前是否可见与它声明的审批档无关(CU act_ui 是门禁工具带 approval 的真实形态)。
registerToolProvider({
  id: 'test:approval',
  tools: () => [
    mk('cmd_tool', { isEnabledFor: () => false, capabilities: { approval: 'command' } }),
    mk('read_tool', { isEnabledFor: () => false }),
  ],
});

describe('declaredApproval + toolNeedsApproval 联动', () => {
  it('声明 approval:command 的工具被 declaredApproval 认出;未声明返回 undefined', () => {
    expect(declaredApproval('cmd_tool')).toBe('command');
    expect(declaredApproval('read_tool')).toBeUndefined();
    expect(declaredApproval('plain_a')).toBeUndefined();
    expect(declaredApproval('nonexistent')).toBeUndefined();
  });

  it('toolNeedsApproval 把声明工具并入命令档(readonly/auto-edit 需批,full-auto 放行)', () => {
    expect(toolNeedsApproval('cmd_tool', 'readonly')).toBe(true);
    expect(toolNeedsApproval('cmd_tool', 'auto-edit')).toBe(true);
    expect(toolNeedsApproval('cmd_tool', 'full-auto')).toBe(false);
    // 未声明的工具维持免审(存量行为零变化)
    expect(toolNeedsApproval('read_tool', 'auto-edit')).toBe(false);
    expect(toolNeedsApproval('read_tool', 'readonly')).toBe(false);
    expect(toolNeedsApproval('plain_a', 'readonly')).toBe(false);
  });
});

// Config-only strict mode is opt-in and covers gated, exempt, app and plugin tools.
describe('strict agent tool surface', () => {
  it('applies an exact allowlist to every provider without changing default semantics', () => {
    const names = [...resolveTools(profile(true), ctx({toolsStrict:true, toolsMode:'allow', toolsList:['gated_x', 'app_tool']})).keys()];
    expect(names).toEqual(['gated_x', 'app_tool']);
    expect([...resolveTools(profile(true), ctx({toolsStrict:true, toolsList:[]})).keys()]).toEqual([]);
  });
});

it('isolates a throwing plugin but propagates cancellation and required provider failures', () => {
  const p = profile(true)
  const broken: ToolProvider = { id: 'broken', origin: 'plugin', tools: () => { throw new Error('failure') } }
  p.toolLoadout.providers = [broken, appProvider]
  expect(resolveTools(p, ctx()).get('app_tool')?.name).toBe('app_tool')
  expect(resolveTools(p, ctx()).get('plain_a')?.name).toBe('plain_a')
  broken.origin = undefined
  expect(() => resolveTools(p, ctx())).toThrow('failure')
  broken.origin = 'plugin'
  broken.tools = () => { throw new DOMException('cancel', 'AbortError') }
  expect(() => resolveTools(p, ctx())).toThrow('cancel')
})

describe('resolved prompt routes', () => {
  it('withdraws plugin guidance, including on same-name replacement, and preserves the winning source', async () => {
    const { resolvePromptTools, unregisterToolProvider } = await import('./toolRegistry.js');
    const sources = new Map<string, ToolProvider>();
    const plugin: ToolProvider = { id: 'test:browser', ownerPlugin: 'demo', origin: 'plugin',
      tools: () => [mk('browser_tabs', { capabilities: { concurrencyKey: 'computer-use' } })] };
    registerToolProvider(plugin);
    try {
      const view = resolvePromptTools(profile(), ctx());
      resolveTools(profile(), ctx(), undefined, undefined, sources);
      expect(sources.get('browser_tabs')).toBe(plugin);
      expect(view.computerUse).toBe(true);
      expect(view.has('browser_tabs')).toBe(false);
      expect(view.pluginAvailable('demo')).toBe(true);
      expect(view.forStep(new Map([['browser_tabs', { source: plugin }]])).computerUse).toBe(true);
      const revoked = view.forStep(new Map([['browser_tabs', { source: { ...plugin } }]]));
      expect(revoked.pluginAvailable('demo')).toBe(false);
      expect(revoked.computerUse).toBe(false);
      expect(resolvePromptTools(profile(), ctx({ remote: true })).pluginAvailable('demo')).toBe(false);
      expect(resolvePromptTools(profile(), ctx({ computerUseUnavailable: 'always-transcribe' })).computerUse).toBe(false);
    } finally { unregisterToolProvider(plugin.id); }
  });

  it('distinguishes direct, deferred and unreachable tools even across unlock and revocation', async () => {
    const { resolvePromptTools, unregisterToolProvider } = await import('./toolRegistry.js');
    const provider = { id: 'test:prompt', tools: () => [mk('load_tools'), mk('display_file'), mk('use_skill')] };
    registerToolProvider(provider);
    try {
      const view = resolvePromptTools(profile(), ctx({ preset: 'coding', enabledSkillIds: [] }));
      expect(view.route('display_file')).toBe('deferred');
      expect(view.route('use_skill')).toBe('unavailable');
      expect(resolvePromptTools(profile(), ctx({ preset: 'coding', toolsStrict: true, toolsList: ['display_file'] })).route('display_file')).toBe('unavailable');
      const bindings = new Map([['load_tools', { source: provider }]]);
      expect(view.forStep(bindings, new Set(['display_file'])).route('display_file')).toBe('deferred');
      bindings.set('display_file', { source: provider });
      expect(view.forStep(bindings).route('display_file')).toBe('direct');
      expect(view.forStep(new Map(), new Set()).route('display_file')).toBe('unavailable');
      expect(resolvePromptTools(profile(), ctx({ planMode: true })).has('display_file')).toBe(false);
    } finally { unregisterToolProvider(provider.id); }
  });
});
