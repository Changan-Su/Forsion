/** 插件模式返修(PR ② 评审):续跑资格、以及主循环 / 路由里几处插件模式旁路的接线。
 *  接线类的几条照源码核顺序与条件(真跑 dispatchRun / 路由要整套台架,这里只钉住「判定在、且在分流之前」)。 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const PM = 'plugin:third-party-study/study';
let stored: unknown = null;
vi.mock('../src/seams/runtime.js', async (orig) => {
  const real = await orig<typeof import('../src/seams/runtime.js')>();
  return { ...real, deps: () => ({ state: { getAgentConfig: async () => stored } }) };
});

const src = (p: string) => readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');

describe('自动续跑:插件模式的会话不续', () => {
  beforeEach(() => { process.env.TANGU_PLUGIN_MODES = '1'; });
  afterEach(() => { delete process.env.TANGU_PLUGIN_MODES; stored = null; });
  it('存值是插件模式 → plugin_mode', async () => {
    const { staticResumeBlocker } = await import('../src/services/runResume.js');
    stored = JSON.stringify({ mode: PM });
    const run = { id: 'r', session_id: 's', user_id: 'u', app_id: 'a', model_id: null, assistant_message_id: null, input: { hostRecovery: true } };
    expect(await staticResumeBlocker(run as any, 'app_update' as any, 'user')).toBe('plugin_mode');
    stored = JSON.stringify({ soloAgentSlug: undefined });
    expect(await staticResumeBlocker(run as any, 'app_update' as any, 'user')).not.toBe('plugin_mode');
  });
});

describe('主循环接线', () => {
  const loop = src('services/agentLoop.ts');
  it('外部引擎分流之前拒插件模式(本轮 engineId / 绑外部引擎的 Agent / 引擎私聊)', () => {
    const start = loop.indexOf('const modeDenied = modeEntryDenied(storedForMode');
    const guard = loop.indexOf("refuseMode('mode_external_engine'");
    expect(start).toBeGreaterThan(0);
    expect(guard).toBeGreaterThan(start);
    expect(guard).toBeLessThan(loop.indexOf('if (facts.soloEngineId) {', start));
    expect(guard).toBeLessThan(loop.indexOf('return await externalEngineLoop(runId, ac, run, engineId)', start));
  });
  it('准入拒绝只把本机前台那一句写进历史', () => {
    expect(loop).toMatch(/if \(foreground && typeof input\?\.userMessageId === 'string'/);
  });
  it('插件模式不跑收尾验证命令', () => {
    expect(loop).toMatch(/const verifyCommand = !modeSpec && /);
  });
  it('起跑:指纹不一致拒、非 host 拒、登记在跑的模式 run 并在收尾撤', () => {
    expect(loop).toMatch(/storedModeFingerprint !== modeSpec\.fingerprint\) throw new Error\(MODE_UPDATED_DETAIL\)/);
    expect(loop).toMatch(/agentConfig\.execMode === 'host' && profile\.capabilities\.hostExec\)\) throw/);
    expect(loop).toContain('trackModeRun(runId, modeSpec.plugin');
    expect(loop).toContain('releaseModeRun(runId);');
  });
  it('存值读失败:闸开着或本轮带插件模式就让这条 run 失败,不删 mode 回落', () => {
    const i = loop.indexOf('if (!storedRead && (pluginModesEnabled() || parsePluginMode(agentConfig.mode)))');
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(loop.indexOf('if (!modeBound) delete agentConfig.mode;'));
  });
  it('不对着项目的插件模式会话给自己的空目录当 cwd', () => {
    expect(loop).toContain("if (modeSpec && execMode === 'host' && !cwd) {");
    expect(loop).toContain("'mode-work'");
  });
  it('收尾后的建议快照 / 窗口外检查点不给插件模式', () => {
    expect(loop).toMatch(/!safetyStopped && !modeSpec\) stashSuggestionSeed/);
    expect(loop).toMatch(/if \(!modeSpec\) \{ \/\/ 插件模式:收尾后另起的这次压缩/);
  });
});

describe('路由与其他入口接线', () => {
  it('远端的审批回执和 ask_user 回执过统一准入', () => {
    const a = src('routes/approvals.ts');
    expect(a.match(/const denied = await remoteModeDenied\(run\)/g)?.length).toBe(2);
  });
  it('HTTP 语音委派打上 voiceDelegate', () => {
    expect(src('routes/runs.ts')).toContain('...(voiceRow || voiceHint ? { voiceDelegate: true } : {})');
  });
  it('分支、子会话重试、建议:插件模式会话拒 / 空', () => {
    const s = src('routes/sessions.ts');
    expect(s.match(/rawConfigIsPluginMode\(s\.agent_config\)/g)?.length).toBe(3);
    expect(src('services/promptSuggestion.ts')).toContain('storedIsPluginMode(');
  });
  it('会话互发、子会话回报、Muse 待办、通道绑定与压缩、TUI 压缩', () => {
    const c = src('services/childSessions.ts');
    expect(c).toContain('if (rawConfigIsPluginMode(to.agent_config)) throw');
    expect(c).toContain('if (rawConfigIsPluginMode(parent.agent_config)) return;');
    const sp = src('routes/special.ts');
    const inject = sp.indexOf("'/agent/special/muse/todos/inject'");
    const guard = sp.indexOf('rawConfigIsPluginMode(s.agent_config)', inject);
    expect(guard).toBeGreaterThan(inject);
    expect(guard).toBeLessThan(sp.indexOf("SET status = 'injected'", inject));
    expect(guard).toBeLessThan(sp.indexOf('await createRun(', inject));
    const ch = src('channels/service.ts');
    expect(ch).toContain("if (rawConfigIsPluginMode(s.agent_config)) throw new Error('Chats in a mode added by a plugin cannot be connected");
    expect(ch).toContain("return { ok: false, reason: 'not available in this mode' }");
    expect(src('tui/app.tsx')).toContain('storedIsPluginMode(await deps().state.getAgentConfig(sessionIdRef.current)');
  });
});

describe('插件模式点名的宿主工具常驻', () => {
  it('read_document 在模式里不按需加载;不在模式里照旧', async () => {
    const { isDeferredIn } = await import('../src/tools/toolRegistry.js');
    const face = { plugin: 'p', host: new Set(['read_document']), own: new Set<string>() };
    expect(isDeferredIn({ modeFace: face } as any, 'read_document', true)).toBe(false);
    expect(isDeferredIn({} as any, 'read_document', true)).toBe(true);
  });
});
