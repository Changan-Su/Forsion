/**
 * 「设置 › 记忆」两个开关的工具面(12-05 记忆页第 2 步):
 *   ctx.memoryOff      → remember 不进工具表(本机 / 云端、各预设都一样),直调 execute(manage_human 走的那条路)也拒;
 *   ctx.pastSessionsOff → search_sessions / read_session 不进工具表,按需目录里也没有;
 *   两个工具因此成了门禁工具,但仍登记在 LOADOUT_GATED:Agent 编辑页的工具目录照旧列着、按 Agent 的黑白名单照旧管得到。
 * 开关的值由 agentLoop 在 run 起点读一次挂到 ctx 上(isEnabledFor 不读配置文件:tooldefs 快照测试不隔离 TANGU_HOME)。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { configureTangu } from '../src/seams/runtime.js';
import { createAiStudioProfile, createTanguProfile } from '../src/profiles/index.js';
import { getToolDefinitions, listDeferredTools } from '../src/tools/registry.js';
import { listLoadoutTools, resolveTools } from '../src/tools/toolRegistry.js';
import type { ToolContext } from '../src/tools/registry.js';
import { memoryLogProvider } from '../src/tools/builtin/memoryLog.js';

const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
const desktop = createTanguProfile({ sandboxMode: 'none' });
const cloud = createAiStudioProfile();
const PAST = ['search_sessions', 'read_session'];

const ctxFor = (profile: any, extra: Partial<ToolContext> = {}): ToolContext => ({
  userId: 'u1', sessionId: 's1', appId: profile.appId, profile, unlockTools: () => {},
  execMode: profile === desktop ? 'host' : 'sandbox', cwd: '/tmp', approvalMode: 'auto-edit', ...extra,
} as ToolContext);
const visible = (ctx: ToolContext) => [...resolveTools(ctx.profile!, ctx).keys()];

describe('记忆开关 × 工具面', () => {
  beforeEach(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));

  for (const [label, profile] of [['本机', desktop], ['云端', cloud]] as const) {
    it(`${label}:缺省三个都在;memoryOff 只拿掉 remember;pastSessionsOff 只拿掉过去会话两件`, () => {
      configureTangu({ host: stub, brain: stub, billing: stub, profile });
      const on = visible(ctxFor(profile));
      expect(on).toEqual(expect.arrayContaining(['remember', ...PAST]));
      const noMemory = visible(ctxFor(profile, { memoryOff: true }));
      expect(noMemory).not.toContain('remember');
      expect(noMemory).toEqual(expect.arrayContaining(PAST));
      expect(noMemory).toContain('log_event');
      const noPast = visible(ctxFor(profile, { pastSessionsOff: true }));
      expect(noPast).toContain('remember');
      for (const n of PAST) expect(noPast).not.toContain(n);
      // 别的工具一个不少
      expect(on.filter((n) => n !== 'remember' && !PAST.includes(n))).toEqual(visible(ctxFor(profile, { memoryOff: true, pastSessionsOff: true })));
    });
  }

  it('chat 预设(过去会话两件按需装载):关了按需目录里也没有;remember 常驻那份也拿掉', () => {
    configureTangu({ host: stub, brain: stub, billing: stub, profile: cloud });
    const base = ctxFor(cloud, { preset: 'chat' });
    const catalog = (ctx: ToolContext) => listDeferredTools(ctx, { builtins: true, canUnlock: true }).map((d: any) => d.name);
    expect(catalog(base)).toEqual(expect.arrayContaining(PAST));
    for (const n of PAST) expect(catalog({ ...base, pastSessionsOff: true })).not.toContain(n);
    expect(getToolDefinitions(base).map((t: any) => t.function.name)).toContain('remember');
    expect(getToolDefinitions({ ...base, memoryOff: true }).map((t: any) => t.function.name)).not.toContain('remember');
  });

  it('加了门禁之后仍在 Agent 编辑页的工具目录里,黑白名单照旧管得到;remember 照旧不在目录里', () => {
    const catalog = listLoadoutTools().map((t) => t.name);
    for (const n of PAST) expect(catalog).toContain(n);
    expect(catalog).not.toContain('remember');
    const denied = visible(ctxFor(desktop, { toolsMode: 'deny', toolsList: ['search_sessions'] }));
    expect(denied).not.toContain('search_sessions');
    expect(denied).toContain('read_session');
    const allowOnly = visible(ctxFor(desktop, { toolsMode: 'allow', toolsList: ['read_session'] }));
    expect(allowOnly).toContain('read_session');
    expect(allowOnly).not.toContain('search_sessions');
    // 开关关着时,白名单里点名了也不给
    expect(visible(ctxFor(desktop, { toolsMode: 'allow', toolsList: ['read_session'], pastSessionsOff: true }))).not.toContain('read_session');
  });

  it('remember.execute 直调(manage_human 那条路)在 memoryOff 时拒,Error 开头,不碰记忆后端', async () => {
    const remember = memoryLogProvider.tools().find((t) => t.name === 'remember')!;
    // brain 是 stub:一旦往下走去读写记忆就会抛(正对照:开关开着时确实往下走了)
    const out = await remember.execute({ action: 'add', fact: 'The user likes tea.' }, ctxFor(desktop, { memoryOff: true }));
    expect(out).toMatch(/^Error: Memory is turned off by the user in Settings › Memory\./);
    await expect(remember.execute({ action: 'add', fact: 'The user likes tea.' }, ctxFor(desktop))).rejects.toThrow();
  });
});
