/**
 * 末轮把工具调用写成正文(DSML 泄漏)时重做一次纯文字收尾,以及正文解析出来的调用的执行闸。
 *   (a) Computer Use 窗口恢复失败 → 不带工具的收尾轮写出 DSML 调用 → 那一发整个作废,重做一次得到散文:
 *       用户只看到散文、没有停止说明;act_ui 只执行一次;重做那发不带 tools、只有一条合并后的末轮说明;最后一条 agent_steps 是散文。
 *   (b) 重做又泄漏 → 落到原有的停止说明(中文 / 英文跟用户那句话);重做那发不带 tools,解析出的调用不执行。
 *   (g) 重做又泄漏且自己没写散文 → 垫上第一发去掉调用后的总结,再跟停止说明。
 *   (h) 重做又泄漏但写了散文 → 保留重做的散文,再跟停止说明。
 *   (c) maxIterations 用尽的收尾轮泄漏 → 重做得散文,耗尽提示照旧。
 *   (d) 正文里解析出来的调用写了本轮没有的工具 / 缺必填参数 → 不执行,走 toolcall_format_recovery 并把原因告诉模型。
 *   (e) 正文解析出来的 run_bash 与原生调用走同一套审批:auto-edit 下发 approval_request,拒绝后命令没跑。
 *   (f) 原生 + 文本兜底混批:逐条验文本兜底那条,不过就整批不执行(原生那条也不跑)。
 * 真内存 SQLite + 真 agentLoop + 脚本化 fake llm(套路同 agentLoop.safetyStop.test.ts);泄漏的那发用真实 DSML 串过
 * parseTextToolCalls(同 openaiCompat 的文本兜底)。
 */
import { settleActivityWrites } from './userActivity.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu, deps } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { parseTextToolCalls } from '../llm/textToolCalls.js';
import { resolveApproval } from './approvals.js';
import { subscribe } from './eventBus.js';
import { createRun, listEventsFrom } from './runStore.js';
import { abortRun, enqueueRun, waitForRunSettlement } from './agentLoop.js';

const USER = 'u1';
let home: string;
let closeDb: (() => void) | undefined;
let script: Array<(o: any) => Promise<any>>;
let streamCalls: number;
let payloads: Array<{ messages: Array<{ role: string; content: string }>; tools: unknown }>;
let act: ReturnType<typeof vi.fn>;
let runSeq = 0;
let runId = '';

const usage = { prompt_tokens: 10, completion_tokens: 10 };

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-final-redo-'));
  vi.stubEnv('TANGU_HOME', home);
  script = [];
  streamCalls = 0;
  payloads = [];
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  closeDb = () => db.close();
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const fakeBrain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
      streamProviderCompletion: async (o: any) => {
        if (!o.onToken) return { content: 'bg', reasoning: '', toolCalls: [], usage, finishReason: 'stop' };
        streamCalls++;
        payloads.push({
          messages: (o.payload?.messages || []).map((m: any) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) })),
          tools: o.payload?.tools,
        });
        const step = script.shift();
        if (!step) throw new Error(`脚本耗尽:第 ${streamCalls} 次流式调用没有出招`);
        return step(o);
      },
    },
    users: { getUserById: async () => ({ id: USER, username: 'u' }) },
    memory: { getMemory: async () => ({ content: '' }) },
    models: { hasDirectModel: () => false },
  };
  const fakeBilling: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  configureTangu({
    host, brain: fakeBrain, billing: fakeBilling,
    profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['read_file', 'run_bash'] }),
  } as any);
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 't', 'm1', 'user')`, [USER]);
  // Computer Use 夹具(同 agentLoop.amadeusVault.test.ts):执行器报窗口恢复失败 → 本段剩下的只能是不带工具的收尾轮。
  act = vi.fn(() => {
    throw Object.assign(new Error('Fixture window disappeared'), { code: 'computer_use_recovery_exhausted' });
  });
  deps().profile.toolLoadout.providers = [...deps().profile.toolLoadout.providers ?? [], {
    id: 'window-fixture',
    tools: () => [{
      name: 'act_ui', mode: 'host', capabilities: { sideEffect: 'read', concurrencyKey: 'computer-use' },
      definition: { type: 'function', function: { name: 'act_ui', description: 'Fixture UI actions', parameters: { type: 'object', properties: { actions: { type: 'array' } } } } },
      execute: act,
    }],
  }] as any;
  await deps().profileStore.refreshNow();
});

afterEach(async () => {
  abortRun(runId);
  await waitForRunSettlement(runId, 2000);
  closeDb?.();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await settleActivityWrites(); await rm(home, { recursive: true, force: true, maxRetries: 5 });
});

/** 原生工具调用的一发。 */
const native = (calls: Array<{ id: string; name: string; args: object }>) => async () => ({
  content: '', reasoning: '', usage, finishReason: 'tool_calls',
  toolCalls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
});
/** 把文本逐段流出去,再按 openaiCompat 的文本兜底解析(原生 tool_calls 为空时)。 */
const textReply = (text: string) => async (o: any) => {
  for (const piece of text.match(/.{1,8}/gsu) || []) o.onToken(piece);
  const parsed = parseTextToolCalls(text);
  return {
    content: parsed.toolCalls.length ? parsed.cleaned : text,
    reasoning: '', usage, finishReason: 'stop',
    toolCalls: parsed.toolCalls,
  };
};

const dsml = (name: string, params: Record<string, string>, preamble = 'Let me observe the window once more.') =>
  `${preamble}\n<｜DSML｜function_calls>\n<｜DSML｜invoke name="${name}">\n` +
  Object.entries(params).map(([k, v]) => `<｜DSML｜parameter name="${k}" string="false">${v}</｜DSML｜parameter>\n`).join('') +
  '</｜DSML｜invoke>\n</｜DSML｜function_calls>';
const DSML_OBSERVE = dsml('act_ui', { actions: '[{"type":"observe"}]' });
const PROSE = 'The window could not be recovered, so the form was not submitted. Please reopen the app and check the draft before trying again.';
const STOP_ZH = '(模型把工具调用写成了正文、未被执行,该段已丢弃。发送「继续」可让我接着操作。)';
const STOP_EN = '(The model wrote a tool call as text instead of running it, so that part was discarded. Send "continue" to let me resume.)';
const REDO_MARK = 'contained a tool call written as text';

async function runTurn(message: string, config: Record<string, unknown> = {}, onEvent?: (ev: any) => void): Promise<{ events: any[]; done: any; statuses: string[] }> {
  runId = `FR${++runSeq}`;
  const off = onEvent ? subscribe(runId, onEvent) : undefined;
  try {
    await createRun({
      id: runId, sessionId: 'S', userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
      input: { message, userMessageId: `${runId}-u`, attachments: [], agentConfig: {
        execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false }, visionMode: 'off', ...config,
      } },
    });
    enqueueRun('S', runId);
    expect(await waitForRunSettlement(runId, 10_000)).toBe(true);
  } finally { off?.(); }
  const events = await listEventsFrom(runId, 0);
  return {
    events,
    done: events.find((e: any) => e.type === 'done')?.payload,
    statuses: events.filter((e: any) => e.type === 'status').map((e: any) => String(e.payload?.phase || '')),
  };
}

const lastUserText = (p: { messages: Array<{ role: string; content: string }> }): string =>
  String([...p.messages].reverse().find((m) => m.role === 'user')?.content ?? '');
const steps = async (): Promise<Array<{ step_no: number; llm_response: string }>> =>
  query<any[]>('SELECT step_no, llm_response FROM agent_steps WHERE run_id = ? ORDER BY step_no', [runId]);

describe('final turn that writes a tool call as text', () => {
  it('(a) discards the leaked DSML final turn once and redoes it in plain prose', async () => {
    script = [native([{ id: 'c1', name: 'act_ui', args: { actions: [{ type: 'click' }] } }]), textReply(DSML_OBSERVE), textReply(PROSE)];
    const r = await runTurn('Submit the form in the app');
    expect(act).toHaveBeenCalledTimes(1);
    expect(streamCalls, '原生调用 + 泄漏的收尾 + 重做').toBe(3);
    expect(r.statuses).toContain('final_turn_redo');
    expect(r.done?.content).toBe(PROSE);
    expect(r.done?.content).not.toContain('DSML');
    expect(r.done?.content).not.toContain('Let me observe');
    expect(r.done?.content).not.toContain(STOP_EN);
    // 泄漏那发与重做那发都不带工具;重做那发只有一条末轮说明,原说明 + 纯文字后缀合在一起
    expect(payloads[1].tools).toBeUndefined();
    expect(payloads[2].tools).toBeUndefined();
    expect(lastUserText(payloads[1])).toContain('Tools are unavailable for this final response');
    expect(lastUserText(payloads[1])).not.toContain(REDO_MARK);
    const redoNote = lastUserText(payloads[2]);
    expect(redoNote).toContain('Computer Use refused further input');
    expect(redoNote).toContain(REDO_MARK);
    expect(payloads[2].messages.filter((m) => m.content.includes('Computer Use refused further input'))).toHaveLength(1);
    // 作废那发不进上下文
    expect(payloads[2].messages.some((m) => m.content.includes('Let me observe'))).toBe(false);
    // 作废那发不记步骤;最后一步是散文
    const rows = await steps();
    expect(rows.map((s) => s.step_no)).toEqual([0, 1]);
    expect(String(rows[rows.length - 1].llm_response)).toContain('The window could not be recovered');
    expect(JSON.stringify(rows)).not.toContain('Let me observe');
  }, 15_000);

  it.each([
    ['zh', '帮我把这个表单提交了', STOP_ZH],
    ['en', 'Submit the form in the app', STOP_EN],
  ])('(b) falls back to the stop sentence when the redo leaks again (%s)', async (_lang, message, stop) => {
    script = [native([{ id: 'c1', name: 'act_ui', args: {} }]), textReply(DSML_OBSERVE), textReply(DSML_OBSERVE)];
    const r = await runTurn(message);
    expect(act).toHaveBeenCalledTimes(1);
    expect(streamCalls, '只重做一次').toBe(3);
    expect(r.statuses.filter((s) => s === 'final_turn_redo')).toHaveLength(1);
    expect(String(r.done?.content).endsWith(stop)).toBe(true);
    expect(r.done?.content).not.toContain('DSML');
    expect(r.done?.content).not.toContain(stop === STOP_ZH ? STOP_EN : STOP_ZH);
    // 重做那发不带工具,它解析出来的调用也不执行:整轮只有第一发那条原生调用
    expect(payloads[2].tools).toBeUndefined();
    expect(r.events.filter((e: any) => e.type === 'tool_call')).toHaveLength(1);
  }, 15_000);

  it.each([
    ['a DSML call with no prose', dsml('act_ui', { actions: '[{"type":"observe"}]' }, '')],
    ['a Harmony-style call', ' to=act_ui code:\n{"actions":[{"type":"observe"}]}'],
  ])('(g) keeps the first attempt\'s prose when the redo leaks again as %s', async (_label, redo) => {
    const summary = 'The form was filled. Submit was refused.';
    script = [native([{ id: 'c1', name: 'act_ui', args: {} }]), textReply(dsml('act_ui', { actions: '[{"type":"observe"}]' }, summary)), textReply(redo)];
    const r = await runTurn('Submit the form in the app');
    expect(act).toHaveBeenCalledTimes(1);
    expect(streamCalls).toBe(3);
    expect(r.statuses.filter((s) => s === 'final_turn_redo')).toHaveLength(1);
    expect(r.done?.content).toBe(`${summary}\n\n${STOP_EN}`);
  }, 15_000);

  it('(h) redo with its own prose that also leaks keeps the redo prose', async () => {
    const firstProse = 'FIRST-ATTEMPT-PROSE';
    const redoProse = 'REDO-PROSE';
    script = [
      native([{ id: 'c1', name: 'act_ui', args: {} }]),
      textReply(dsml('act_ui', { actions: '[{"type":"observe"}]' }, firstProse)),
      textReply(dsml('act_ui', { actions: '[{"type":"observe"}]' }, redoProse)),
    ];
    const r = await runTurn('Submit the form in the app');
    expect(act).toHaveBeenCalledTimes(1);
    expect(streamCalls).toBe(3);
    expect(r.statuses.filter((s) => s === 'final_turn_redo')).toHaveLength(1);
    expect(r.done?.content).toBe(`${redoProse}\n\n${STOP_EN}`);
    expect(payloads[1].tools).toBeUndefined();
    expect(payloads[2].tools).toBeUndefined();
    expect(r.events.filter((e: any) => e.type === 'tool_call')).toHaveLength(1);
  }, 15_000);

  it('(c) redoes a leaked final turn at the iteration limit and keeps the exhaustion notice', async () => {
    writeFileSync(join(home, 'note.txt'), 'hello');
    script = [native([{ id: 'r1', name: 'read_file', args: { path: 'note.txt' } }]), textReply(dsml('read_file', { path: '"note.txt"' })), textReply(PROSE)];
    const r = await runTurn('Read note.txt and summarize it', { maxIterations: 2 });
    expect(streamCalls).toBe(3);
    expect(payloads[2].tools).toBeUndefined();
    const note = lastUserText(payloads[2]);
    expect(note).toContain('final iteration');
    expect(note).toContain(REDO_MARK);
    expect(payloads[2].messages.filter((m) => m.content.includes('This is the final iteration'))).toHaveLength(1);
    expect(String(r.done?.content).startsWith(PROSE)).toBe(true);
    expect(r.done?.content).toContain('已达到最大循环轮数(2 轮');
    expect(r.done?.content).not.toContain(STOP_EN);
    expect(r.done?.content).not.toContain(STOP_ZH);
    expect(r.statuses).toContain('loop_exhausted');
  }, 15_000);
});

describe('tool calls parsed out of prose', () => {
  it.each([
    ['a tool that is not offered', dsml('wipe_disk', { target: '"/"' }), /"wipe_disk" is not available/],
    ['a missing required argument', dsml('run_bash', {}), /missing the required argument "command"/],
  ])('(d) does not run %s and asks the model to retry', async (_label, leak, reason) => {
    script = [textReply(leak), textReply(PROSE)];
    const r = await runTurn('Clean up the project');
    expect(streamCalls).toBe(2);
    expect(r.statuses).toContain('toolcall_format_recovery');
    expect(r.events.some((e: any) => e.type === 'tool_call' || e.type === 'tool_result')).toBe(false);
    expect(lastUserText(payloads[1])).toMatch(reason);
    expect(payloads[1].tools, '纠错那发仍带工具').toBeDefined();
    expect(r.done?.content).toBe(PROSE);
  }, 15_000);

  it('(f) validates the text-parsed calls in a mixed batch and runs neither call when one is not offered', async () => {
    writeFileSync(join(home, 'note.txt'), 'hello');
    script = [native([{ id: 'n1', name: 'read_file', args: { path: 'note.txt' } }, { id: 'call_fb_0', name: 'wipe_disk', args: { target: '/' } }]), textReply(PROSE)];
    const r = await runTurn('Read note.txt');
    expect(streamCalls).toBe(2);
    expect(r.statuses).toContain('toolcall_format_recovery');
    expect(r.events.some((e: any) => e.type === 'tool_call' || e.type === 'tool_result'), '原生那条也不执行').toBe(false);
    expect(lastUserText(payloads[1])).toMatch(/"wipe_disk" is not available/);
    expect(r.done?.content).toBe(PROSE);
  }, 15_000);

  it('(e) sends a parsed run_bash through the same approval gate as native calls', async () => {
    const marker = join(home, 'marker.txt');
    script = [textReply(`<invoke name="run_bash"><parameter name="command">touch "${marker}"</parameter></invoke>`), textReply('OK, I did not run it.')];
    let asked: any = null;
    const r = await runTurn('Create the marker file', { approvalMode: 'auto-edit' }, (ev) => {
      if (ev.type !== 'approval_request') return;
      asked = ev.payload;
      resolveApproval(ev.payload.approvalId, { action: 'reject' });
    });
    expect(asked, '文本解析出的 run_bash 也要审批').not.toBeNull();
    expect(existsSync(marker)).toBe(false);
    expect(r.statuses).not.toContain('toolcall_format_recovery');
    expect(streamCalls).toBe(2);
  }, 15_000);
});
