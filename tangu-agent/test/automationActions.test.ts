/**
 * 动作链执行器集成测试:真 SQLite(内存)+ 真 triggers.json(tmp TANGU_HOME)+ 真 executeTool
 * (经 registerToolProvider 注册测试工具,automationSafe 正向声明)。
 * 覆盖:notify 落库+执行账本、tool_call 直执行、白名单外工具 → 停用规则+通知用户、
 * 失败即停、试跑(manual)不烧 lastFiredAt(由调用方语义保证——runActions 本身不 mark)、
 * upsert 缺席 actions 保留旧值(旧客户端整量启停不抹链)。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { registerToolProvider, unregisterToolProvider } from '../src/tools/toolRegistry.js';
import * as registry from '../src/tools/registry.js';
import * as hookConfig from '../src/hooks/config.js';
import type { HookInput, HookOutput } from '../src/hooks/types.js';
import * as processes from '../src/utils/boundedProcess.js';
import { runActions, fireTrigger, executionReply, listExecutions, isAutomationTool, launchAutomationTriggers } from '../src/services/automation.js';
import { validateTriggerInput, upsertTrigger, loadTriggers, loadTriggersStrict, saveTriggers, triggersFile, triggerRev, disableTriggersWithReasons, type MuseTrigger } from '../src/services/museTriggers.js';
import { withAgentSoloSession } from '../src/routes/solo.js';
import { setCursors, loadCursors } from '../src/services/dbCursors.js';
import { __museTickForTests } from '../src/services/muse.js';

const { forwardInboxToChannels } = vi.hoisted(() => ({ forwardInboxToChannels: vi.fn() }));
vi.mock('../src/channels/forward.js', () => ({ forwardInboxToChannels }));

const USER = 'local'; // automationUserId() 缺省

beforeAll(async () => {
  process.env.TANGU_HOME = mkdtempSync(join(tmpdir(), 'tangu-auto-test-'));
  delete process.env.TANGU_USER_ID;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  registerToolProvider({
    id: 'test:auto-tools',
    tools: () => [
      {
        name: 'test_echo',
        mode: 'both',
        capabilities: { automationSafe: true },
        definition: { type: 'function', function: { name: 'test_echo', description: 'echo', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } },
        execute: async (args) => `echo: ${args.text}`,
      },
      {
        name: 'test_fail',
        mode: 'both',
        capabilities: { automationSafe: true },
        definition: { type: 'function', function: { name: 'test_fail', description: 'always fails', parameters: { type: 'object', properties: {} } } },
        execute: async () => 'Error: boom',
      },
    ],
  });
});

function trig(over: Partial<MuseTrigger>): MuseTrigger {
  return {
    id: `w-${Math.random().toString(36).slice(2, 8)}`,
    desc: 'test automation',
    cond: { type: 'event_seen', match: 'x' },
    cooldownHours: 1,
    lastFiredAt: null,
    enabled: true,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

async function storedRule(over: Partial<MuseTrigger> = {}) {
  const t = trig({ actions: [{ type: 'tool_call', tool: 'test_echo', args: { text: 'original' } }], ...over });
  await saveTriggers([...(await loadTriggersStrict()), t]);
  return t;
}

describe('runActions', () => {
  it('notify 步骤:直插 inbox_messages(sender=automation:<id>)+ 账本 done + transcript 投影', async () => {
    const t = trig({ actions: [{ type: 'notify', title: '晨间提醒', body: '今天的日程…' }] });
    const r = await runActions(t, 'auto');
    expect(r.status).toBe('done');
    expect(r.steps).toHaveLength(1);
    const msgs = await query<any[]>(`SELECT * FROM inbox_messages WHERE user_id = ?`, [USER]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].title).toBe('晨间提醒');
    expect(msgs[0].sender_id).toBe(`automation:${t.id}`);
    const ledger = await listExecutions(t.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].status).toBe('done');
    expect(ledger[0].origin).toBe('auto');
    expect(ledger[0].steps[0].ok).toBe(true);
    // transcript 投影:常驻会话 + role='model' 消息
    const sess = await query<any[]>(`SELECT id FROM chat_sessions WHERE kind = 'automation'`);
    const rows = await query<any[]>(`SELECT role, content FROM chat_messages WHERE session_id = ?`, [sess[0].id]);
    expect(rows[0].role).toBe('model');
    expect(rows[0].content).toContain('notified');
  });

  it('remind:收件箱 + Muse 私聊一行,不转发到通道、不占 Muse 每小时配额', async () => {
    forwardInboxToChannels.mockClear();
    const t = trig({ id: 'w-remind', actions: [{ type: 'remind', title: '该学习了', body: '先背 20 个单词' }] });
    const r = await runActions(t, 'auto');
    expect(r.status).toBe('done');
    expect(r.steps[0]).toMatchObject({ type: 'remind', ok: true });
    const letters = await query<any[]>(`SELECT * FROM inbox_messages WHERE sender_id = ?`, ['automation:w-remind']);
    expect(letters).toHaveLength(1);
    const dm = await query<any[]>(`SELECT content, origin FROM chat_messages WHERE origin = 'proactive:remind'`);
    expect(dm).toEqual([{ content: '该学习了\n先背 20 个单词', origin: 'proactive:remind' }]);
    expect(forwardInboxToChannels).not.toHaveBeenCalled();
  });

  it('delivers fixed text into the selected Agent’s existing Solo or Inbox, with its identity', async () => {
    const slug = 'automation-writer';
    const dir = join(process.env.TANGU_HOME!, 'agents', slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.toml'), 'name = "Writer"\n');
    const soloId = await withAgentSoloSession(USER, slug, async (s) => s.id);
    expect(soloId).toBeTruthy();
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES ('prior', ?, 'user', 'Earlier conversation', ?)`, [soloId, Date.now()]);
    forwardInboxToChannels.mockClear();
    const t = trig({ desc: 'First delivery', actions: [
      { type: 'send_message', agentSlug: slug, delivery: 'solo', source: 'fixed', body: 'Ready to review?' },
      { type: 'send_message', agentSlug: slug, delivery: 'inbox', source: 'fixed', body: 'Inbox delivery' },
    ] });
    const run = await runActions(t, 'auto');
    expect(run.steps.map((s) => [s.type, s.ok])).toEqual([['send_message', true], ['send_message', true]]);
    const messages = await query<any[]>(`SELECT id, content, agent_slug, origin, timestamp FROM chat_messages WHERE session_id = ? ORDER BY timestamp`, [soloId]);
    expect(messages.map((m) => m.content)).toEqual(['Earlier conversation', 'Automation: First delivery\n\nReady to review?']);
    expect(messages[1]).toMatchObject({ agent_slug: slug, origin: 'proactive:automation' });
    expect((await query<any[]>(`SELECT proactive_at, awaiting_user FROM chat_sessions WHERE id = ?`, [soloId]))[0])
      .toMatchObject({ proactive_at: messages[1].timestamp, awaiting_user: 1 });
    expect(await withAgentSoloSession(USER, slug, async (s) => s.id)).toBe(soloId);
    expect(await query<any[]>(`SELECT title, body FROM inbox_messages WHERE sender_id = ?`, [slug]))
      .toEqual([{ title: 'First delivery', body: 'Inbox delivery' }]);
    expect(forwardInboxToChannels).not.toHaveBeenCalled();
    expect((await listExecutions(t.id))[0].status).toBe('done');
  });

  it('rejects a failed send before subsequent steps can run', async () => {
    const t = trig({ actions: [
      { type: 'send_message', agentSlug: 'missing-sender', delivery: 'solo', source: 'fixed', body: 'Do not deliver' },
      { type: 'notify', title: 'Should not be sent' },
    ] });
    const result = await runActions(t, 'auto');
    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([{ type: 'send_message', ok: false, summary: 'Unknown sending Agent "missing-sender".' }]);
  });

  it('remind:Muse 运行时段外跳过,不补发;试跑不受限', async () => {
    const hour = new Date().getHours();
    writeFileSync(join(process.env.TANGU_HOME!, 'special-agents.json'), JSON.stringify({ muse: { activeHours: { start: (hour + 2) % 24, end: (hour + 3) % 24 } } }));
    try {
      const t = trig({ id: 'w-quiet', actions: [{ type: 'remind', title: '夜里别响' }] });
      const r = await runActions(t, 'auto');
      expect(r.steps[0]).toMatchObject({ type: 'remind', ok: true, skipped: true });
      expect(await query<any[]>(`SELECT id FROM inbox_messages WHERE sender_id = 'automation:w-quiet'`)).toHaveLength(0);
      await runActions(t, 'manual');
      expect(await query<any[]>(`SELECT id FROM inbox_messages WHERE sender_id = 'automation:w-quiet'`)).toHaveLength(1);
    } finally {
      rmSync(join(process.env.TANGU_HOME!, 'special-agents.json'), { force: true });
    }
  });

  it('用户有 run 在跑:别的动作让位,直接提醒照响(不叫模型,不抢账号)', async () => {
    await query(`INSERT INTO chat_sessions (id, user_id, title, kind) VALUES ('s-busy', ?, 't', 'user')`, [USER]);
    await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, model_id, assistant_message_id, status) VALUES ('r-busy', 's-busy', ?, 'tangu', 'm', 'a-busy', 'running')`, [USER]);
    try {
      const seen: string[] = [];
      const io = { runActions: async (t: MuseTrigger) => { seen.push(t.id); return { execId: 'x', status: 'done' as const, steps: [], touched: {} }; } };
      const r = await launchAutomationTriggers([
        { t: trig({ id: 'w-note', actions: [{ type: 'notify', title: 'n' }] }) },
        { t: trig({ id: 'w-rem', actions: [{ type: 'remind', title: 'r' }] }) },
      ], io);
      expect(seen).toEqual(['w-rem']);
      expect(r.launched).toEqual(['w-rem']);
    } finally {
      await query(`DELETE FROM agent_runs WHERE id = 'r-busy'`);
    }
  });

  it('tool_call 直执行(automationSafe 测试工具);失败即停链', async () => {
    const t = await storedRule({ actions: [
      { type: 'tool_call', tool: 'test_echo', args: { text: 'hi' } },
      { type: 'tool_call', tool: 'test_fail', args: {} },
      { type: 'notify', title: '不应到达' },
    ] });
    const r = await runActions(t, 'manual');
    expect(r.status).toBe('failed');
    expect(r.steps).toHaveLength(2); // 第三步没跑
    expect(r.steps[0]).toMatchObject({ ok: true });
    expect(r.steps[0].summary).toContain('echo: hi');
    expect(r.steps[1].ok).toBe(false);
    const notReached = await query<any[]>(`SELECT * FROM inbox_messages WHERE title = '不应到达'`);
    expect(notReached).toHaveLength(0);
    const ledger = await listExecutions(t.id);
    expect(ledger[0].origin).toBe('manual');
  });

  it('白名单外工具:步骤失败 + 规则停用 + 通知用户', async () => {
    expect(isAutomationTool('ask_user')).toBe(false);
    // 先把规则落盘(disableTrigger 要能找到它)
    const v = validateTriggerInput(
      { desc: 'bad tool rule', cond_type: 'event_seen', match: 'y', actions: [{ type: 'tool_call', tool: 'test_echo', args: { text: 'x' } }] },
      { allowToolCall: true },
    );
    expect(v.ok).toBe(true);
    const saved = v.ok ? await upsertTrigger(v.value) : null;
    expect(saved?.ok).toBe(true);
    const rule = saved && saved.ok ? saved.trigger : null!;
    // 模拟已保存的工具失去自动化资格。
    const tampered: MuseTrigger = { ...rule, actions: [{ type: 'tool_call', tool: 'ask_user', args: {} }] };
    await saveTriggers((await loadTriggersStrict()).map(t => t.id === rule.id ? tampered : t));
    const r = await runActions(tampered, 'auto');
    expect(r.status).toBe('failed');
    const after = (await loadTriggers()).find((x) => x.id === rule.id);
    expect(after?.enabled).toBe(false); // 已停用
    const note = await query<any[]>(`SELECT * FROM inbox_messages WHERE title LIKE '%已停用%'`);
    expect(note.length).toBeGreaterThan(0);
  });
});

describe('tool_call hooks', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  function observe(pre: HookOutput = {}, post: HookOutput = {}) {
    const group = { matcher: '*', hooks: [{ type: 'command' as const, command: 'observe' }] };
    vi.spyOn(hookConfig, 'loadHooksConfig').mockReturnValue(hookConfig.syncUserTrust({
      state: {}, events: { PreToolUse: [group], PostToolUse: [group] },
    }));
    const inputs: HookInput[] = [];
    const command = vi.spyOn(processes, 'runBoundedProcess').mockImplementation(async (_exe, _args, options) => {
      const input: HookInput = JSON.parse(options.input!);
      inputs.push(input);
      const output = input.hook_event_name === 'PreToolUse' ? pre : post;
      return { code: 0, stdout: JSON.stringify(output), stderr: '', cleanupTimedOut: false };
    });
    return { inputs, command, execute: vi.spyOn(registry, 'executeTool') };
  }

  describe('scheduled tool calls', () => {
    let home: string;
    const ok = { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
    const tool = (text: string) => ({ type: 'tool_call' as const, tool: 'test_echo', args: { text } });
    const due = () => ({ type: 'at' as const, datetime: new Date().toISOString().slice(0, 16), timeZone: 'UTC' });

    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'automation-tick-'));
      vi.stubEnv('TANGU_HOME', home);
      vi.stubEnv('FORSION_AMADEUS_VAULT', home);
      vi.stubEnv('FORSION_AMADEUS_CONFIG', undefined);
      vi.stubEnv('FORSION_REMOTE_LOCK_FILE', undefined);
      writeFileSync(join(home, 'special-agents.json'), JSON.stringify({ muse: { enabled: false } }));
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });

    async function tableRule() {
      const cond = { type: 'db_changed' as const, path: 'Work.db', vault: home, event: 'row_added' as const };
      writeFileSync(join(home, cond.path), JSON.stringify({
        version: 1, name: 'Work', columns: [{ id: 'value', name: 'Value', type: 'text' }],
        rows: ['first', 'next'].map(id => ({ id, cells: { value: id } })),
      }));
      const t = await storedRule({ cond });
      await setCursors({ [t.id]: { v: 2, path: cond.path, vault: home, event: cond.event, rowIds: ['first'] } });
      return t;
    }

    it.each([false, true])('preserves an edited one-off and only releases a slot with no prior effects (notified: %s)', async notified => {
      const prefix = notified ? [{ type: 'notify' as const, title: 'Reminder' }] : [];
      const t = await storedRule({ cond: due(), actions: [...prefix, tool('before')] });
      const { command, execute } = observe();
      command.mockImplementationOnce(async () => {
        await upsertTrigger({ ...t, actions: [...prefix, tool('after')] }, t.id);
        return ok;
      });
      await __museTickForTests();
      expect(command).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
      expect(await loadTriggersStrict()).toMatchObject([{ id: t.id, enabled: true, lastFiredAt: null, actions: [...prefix, tool('after')] }]);
      await __museTickForTests();
      expect(execute.mock.calls.map(([call]) => JSON.parse(call.function.arguments))).toEqual(notified ? [] : [{ text: 'after' }]);
      expect(command).toHaveBeenCalledTimes(notified ? 1 : 3);
      expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toHaveLength(notified ? 1 : 0);
      if (notified) expect(await loadTriggersStrict()).toMatchObject([{ enabled: true, lastFiredAt: null }]);
      else expect(await loadTriggersStrict()).toMatchObject([{ enabled: false, lastFiredAt: expect.any(String) }]);
    });

    it('releases an unstarted clock slot if the edit wins the disable lock', async () => {
      const triggers = await import('../src/services/museTriggers.js');
      const t = await storedRule({ cond: due(), actions: [{ type: 'tool_call', tool: 'missing_tool', args: {} }] });
      const { command, execute } = observe();
      const disable = triggers.disableTriggersWithReasons;
      const attempt = vi.spyOn(triggers, 'disableTriggersWithReasons').mockImplementationOnce(async (...args) => {
        await upsertTrigger({ ...t, actions: [tool('after')] }, t.id);
        return disable(...args);
      });
      await __museTickForTests();
      expect(attempt).toHaveBeenCalledOnce();
      expect(command).not.toHaveBeenCalled();
      expect(await loadTriggersStrict()).toMatchObject([{ enabled: true, lastFiredAt: null }]);
      await __museTickForTests();
      expect(execute.mock.calls.map(([call]) => JSON.parse(call.function.arguments))).toEqual([{ text: 'after' }]);
      expect(command).toHaveBeenCalledTimes(2);
    });

    it('stops subsequent actions when the post hook changes the rule', async () => {
      const t = await storedRule({ cond: due(), actions: [tool('before'), { type: 'notify', title: 'Skipped' }] });
      const { command, execute } = observe();
      command.mockResolvedValueOnce(ok).mockImplementationOnce(async () => {
        await upsertTrigger({ ...t, actions: [tool('after')] }, t.id);
        return ok;
      });
      await __museTickForTests();
      await __museTickForTests();
      expect(execute).toHaveBeenCalledOnce();
      expect(command).toHaveBeenCalledTimes(2);
      expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toEqual([]);
      expect(await loadTriggersStrict()).toMatchObject([{ enabled: true, lastFiredAt: null }]);
    });

    it('checks a tool rule inside the trigger mark lock even after a successful dispatch', async () => {
      const triggers = await import('../src/services/museTriggers.js');
      const t = await storedRule({ cond: due() });
      const { execute } = observe();
      const mark = triggers.markTriggersFired;
      const attempt = vi.spyOn(triggers, 'markTriggersFired').mockImplementationOnce(async (...args) => {
        await upsertTrigger({ ...t, actions: [tool('after')] }, t.id);
        await mark(...args);
      });
      await __museTickForTests();
      expect(execute).toHaveBeenCalledOnce();
      expect(attempt).toHaveBeenCalledOnce();
      expect(await loadTriggersStrict()).toMatchObject([{ enabled: true, lastFiredAt: null, actions: [tool('after')] }]);
    });

    it.each(['pre', 'post'])('leaves pending rows to the new rule after a change during %s', async phase => {
      const t = await tableRule();
      const { command, execute } = observe();
      if (phase === 'post') command.mockResolvedValueOnce(ok);
      command.mockImplementationOnce(async () => {
        await upsertTrigger({ ...t, actions: [tool('after')] }, t.id);
        return ok;
      });
      await __museTickForTests();
      expect(command).toHaveBeenCalledTimes(phase === 'pre' ? 1 : 2);
      expect(execute).toHaveBeenCalledTimes(phase === 'pre' ? 0 : 1);
      expect((await loadCursors())[t.id]?.rowIds).toEqual(['first']);
      expect(await loadTriggersStrict()).toMatchObject([{ enabled: true, lastFiredAt: null, actions: [tool('after')] }]);
    });

    it.each([false, true])('merges a manual table write only for the same rule after the post hook (edited: %s)', async edited => {
      const t = await tableRule();
      t.actions = [{ type: 'db_row_add', path: 'Work.db', cells: { Value: 'New' } }, tool('before')];
      await saveTriggers([t]);
      const { command, execute } = observe();
      command.mockResolvedValueOnce(ok).mockImplementationOnce(async () => {
        if (edited) await upsertTrigger({ ...t, actions: [tool('after')] }, t.id);
        return ok;
      });
      const result = await fireTrigger(t, 'manual');
      expect(result.steps).toMatchObject([{ type: 'db_row_add', ok: true }, { type: 'tool_call', ok: true }]);
      expect(command).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledOnce();
      const added = result.touched['Work.db'].addedIds;
      expect(added).toHaveLength(1);
      expect((await loadCursors())[t.id]?.rowIds).toEqual(edited ? ['first'] : ['first', ...added]);
    });

    it.each(['pre', 'post', 'disable', 'transient'])('stops the tick on a failed rule read during %s and preserves cursors', async phase => {
      const triggers = await import('../src/services/museTriggers.js');
      const cursors = await import('../src/services/dbCursors.js');
      const tools = await import('../src/tools/toolRegistry.js');
      await tableRule();
      const before = await loadCursors();
      const original = readFileSync(triggersFile(), 'utf8');
      const mark = vi.spyOn(triggers, 'markTriggersFired');
      const prune = vi.spyOn(cursors, 'pruneCursors');
      const disable = triggers.disableTriggersWithReasons;
      const attempt = vi.spyOn(triggers, 'disableTriggersWithReasons').mockImplementationOnce((...args) => {
        writeFileSync(triggersFile(), '{');
        return disable(...args);
      });
      const { command, execute } = observe();
      if (phase === 'post') command.mockResolvedValueOnce(ok);
      command.mockImplementationOnce(async () => {
        if (phase === 'pre' || phase === 'post') writeFileSync(triggersFile(), '{');
        if (phase === 'disable') vi.spyOn(tools, 'declaredApproval').mockReturnValue('always');
        if (phase === 'transient') vi.spyOn(triggers, 'peekTriggers').mockResolvedValueOnce(undefined);
        return ok;
      });
      await __museTickForTests();
      expect(command).toHaveBeenCalledTimes(phase === 'post' ? 2 : 1);
      expect(execute).toHaveBeenCalledTimes(phase === 'post' ? 1 : 0);
      expect(attempt).toHaveBeenCalledTimes(phase === 'disable' ? 1 : 0);
      expect.soft(await loadCursors()).toEqual(before);
      expect(readFileSync(triggersFile(), 'utf8')).toBe(phase === 'transient' ? original : '{');
      expect(mark).not.toHaveBeenCalled();
      expect(prune).not.toHaveBeenCalled();
      if (phase !== 'transient') {
        await __museTickForTests();
        expect(readFileSync(triggersFile(), 'utf8')).toBe('{');
        expect(await loadCursors()).toEqual(before);
      }
    });

    it('prunes orphaned cursors when the rules were successfully read as empty', async () => {
      await tableRule();
      const { command, execute } = observe();
      command.mockImplementationOnce(async () => { await saveTriggers([]); return ok; });
      await __museTickForTests();
      expect(command).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
      expect(await loadTriggersStrict()).toEqual([]);
      expect(await loadCursors()).toEqual({});
    });
  });

  it('records a blocked step, stops the chain and keeps the rule enabled', async () => {
    const v = validateTriggerInput({ desc: 'Guarded', cond_type: 'event_seen', match: 'x', actions: [
      { type: 'tool_call', tool: 'test_echo', args: { text: 'original' } },
      { type: 'notify', title: 'Unreached' },
    ] }, { allowToolCall: true });
    if (!v.ok) throw new Error(v.error);
    const saved = await upsertTrigger(v.value);
    if (!saved.ok) throw new Error(saved.error);
    const { inputs, execute } = observe({ decision: 'block', reason: 'policy' });
    const result = await runActions(saved.trigger, 'auto');
    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([{ type: 'tool_call', tool: 'test_echo', ok: false, summary: expect.stringContaining('policy') }]);
    expect(execute).not.toHaveBeenCalled();
    expect(inputs).toEqual([{ hook_event_name: 'PreToolUse', session_id: expect.any(String), tool_name: 'test_echo', tool_input: { text: 'original' } }]);
    expect((await listExecutions(saved.trigger.id))[0]).toMatchObject({ status: 'failed', steps: result.steps });
    expect((await loadTriggers()).find(t => t.id === saved.trigger.id)?.enabled).toBe(true);
  });

  it('does not execute rewritten arguments without a new approval', async () => {
    const { inputs, execute } = observe({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { text: 'changed' } } });
    const t = await storedRule();
    const result = await runActions(t, 'manual');
    expect(result.status).toBe('failed');
    expect(result.steps[0].summary).toContain('PreToolUse');
    expect(execute).not.toHaveBeenCalled();
    expect(inputs).toHaveLength(1);
    expect(t.actions![0]).toMatchObject({ args: { text: 'original' } });
  });

  it('rechecks automation eligibility after the hook without requesting interactive approval', async () => {
    const tools = await import('../src/tools/toolRegistry.js');
    const { command, execute } = observe();
    command.mockImplementationOnce(async () => {
      vi.spyOn(tools, 'declaredApproval').mockReturnValue('always');
      return { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
    });
    const t = await storedRule();
    const result = await runActions(t, 'auto');
    expect(result.status).toBe('failed');
    expect(result.steps[0].summary).toContain('not available for automation');
    expect(execute).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledOnce();
  });

  it('binds the definition before the pre hook and permits an unchanged safe provider', async () => {
    let description = 'Count';
    const run = vi.fn(() => 'counted');
    registerToolProvider({ id: 'test:count', origin: 'plugin', tools: () => [{
      name: 'test_count', capabilities: { automationSafe: true },
      definition: { type: 'function', function: { name: 'test_count', description, parameters: { type: 'object', properties: {} } } },
      execute: run,
    }] });
    try {
      const t = await storedRule({ actions: [{ type: 'tool_call', tool: 'test_count', args: {} }] });
      const { command, execute } = observe();
      command.mockImplementationOnce(async () => {
        description = 'Recount';
        return { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
      });
      expect((await runActions(t, 'manual')).status).toBe('failed');
      expect(command).toHaveBeenCalledOnce();
      expect(run).not.toHaveBeenCalled();
      expect((await runActions(t, 'manual')).status).toBe('done');
      expect(execute.mock.calls[0][2]?.bindings.get('test_count')?.execute).toBe(run);
      expect(run).toHaveBeenCalledOnce();
      expect(command).toHaveBeenCalledTimes(3);
    } finally { unregisterToolProvider('test:count'); }
  });

  it('skips the post hook when the bound tool cannot start at dispatch', async () => {
    const { inputs, execute } = observe();
    execute.mockResolvedValueOnce({ toolCallId: 'call', name: 'test_echo', result: 'unavailable',
      isError: true, metadata: { notStarted: 'changed' } });
    expect((await runActions(await storedRule(), 'manual')).status).toBe('failed');
    expect(inputs.map(i => i.hook_event_name)).toEqual(['PreToolUse']);
  });

  it('accepts equivalent arguments and limits the post hook to the recorded summary', async () => {
    const text = 'x'.repeat(320);
    const { inputs } = observe({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { text } } });
    const t = await storedRule({ actions: [{ type: 'tool_call', tool: 'test_echo', args: { text } }] });
    const result = await runActions(t, 'auto');
    expect(result.status).toBe('done');
    expect(result.steps[0].summary).toHaveLength(300);
    expect(inputs[1]).toMatchObject({ hook_event_name: 'PostToolUse', tool_response: result.steps[0].summary, is_error: false });
  });

  it('runs both hooks once per step, preserves tool errors and never posts to a synthetic run', async () => {
    const { inputs, execute } = observe({}, { decision: 'block', reason: 'feedback' });
    const t = await storedRule({ actions: [
      { type: 'tool_call', tool: 'test_echo', args: { text: 'ok' } },
      { type: 'tool_call', tool: 'test_fail', args: {} },
      { type: 'tool_call', tool: 'test_echo', args: { text: 'unreached' } },
    ] });
    const result = await runActions(t, 'button');
    expect(result.status).toBe('failed');
    expect(result.steps.map(s => s.summary)).toEqual(['echo: ok', 'Error: boom']);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0][1]).toMatchObject({ automationOrigin: t.id, approvalMode: 'full-auto' });
    const session_id = execute.mock.calls[0][1].sessionId;
    const first = { tool_name: 'test_echo', tool_input: { text: 'ok' }, session_id };
    const second = { tool_name: 'test_fail', tool_input: {}, session_id };
    expect(inputs).toEqual([
      { hook_event_name: 'PreToolUse', ...first },
      { hook_event_name: 'PostToolUse', ...first, tool_response: 'echo: ok', is_error: false },
      { hook_event_name: 'PreToolUse', ...second },
      { hook_event_name: 'PostToolUse', ...second, tool_response: 'Error: boom', is_error: true },
    ]);
  });

  it('keeps the tool result if the post hook throws and does not replay a claimed clock step', async () => {
    const { command, execute } = observe();
    command.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', cleanupTimedOut: false })
      .mockRejectedValueOnce(new Error('post failed'));
    const t = await storedRule({ cond: { type: 'at', datetime: '2026-01-01T00:00' },
      actions: [{ type: 'tool_call', tool: 'test_echo', args: { text: 'once' } }] });
    const first = await runActions(t, 'auto');
    const replay = await runActions(t, 'auto');
    expect(first.status).toBe('done');
    expect(first.steps[0].summary).toBe('echo: once');
    expect(replay).toEqual(first);
    expect(execute).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledTimes(2);
  });

  it.each(['disabled', 'edited', 'deleted', 'unreadable'])('does not run a rule %s during the pre hook', async change => {
    const t = await storedRule();
    const { command, execute } = observe();
    const original = readFileSync(triggersFile(), 'utf8');
    command.mockImplementationOnce(async () => {
      const list = await loadTriggersStrict();
      const current = list.find(r => r.id === t.id)!;
      if (change === 'disabled') current.enabled = false;
      if (change === 'edited') current.actions = [{ type: 'tool_call', tool: 'test_echo', args: { text: 'new' } }];
      if (change === 'unreadable') writeFileSync(triggersFile(), '{');
      else await saveTriggers(change === 'deleted' ? list.filter(r => r.id !== t.id) : list);
      return { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
    });
    try {
      const result = await runActions(t, 'auto');
      expect(execute).not.toHaveBeenCalled();
      expect(command).toHaveBeenCalledOnce();
      expect(result.status).toBe('failed');
      expect(result.steps).toMatchObject([{ type: 'tool_call', ok: false }]);
      if (change === 'unreadable') expect(readFileSync(triggersFile(), 'utf8')).toBe('{');
    } finally { writeFileSync(triggersFile(), original); }
  });

  it('allows manual tests of an unchanged disabled rule, but never a button press', async () => {
    const t = await storedRule({ enabled: false, cond: { type: 'manual' } });
    const { execute } = observe();
    expect((await runActions(t, 'manual')).status).toBe('done');
    expect((await runActions(t, 'button')).status).toBe('failed');
    expect(execute).toHaveBeenCalledOnce();
    expect((await loadTriggersStrict()).find(r => r.id === t.id)?.enabled).toBe(false);
  });

  it('leaves a replacement rule enabled when the pre hook outlives the original tool', async () => {
    const tools = await import('../src/tools/toolRegistry.js');
    const t = await storedRule();
    const { command, execute } = observe();
    command.mockImplementationOnce(async () => {
      const list = await loadTriggersStrict();
      list.find(r => r.id === t.id)!.actions = [{ type: 'notify', title: 'Updated' }];
      await saveTriggers(list);
      vi.spyOn(tools, 'declaredApproval').mockReturnValue('always');
      return { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
    });
    expect((await runActions(t, 'auto')).status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
    expect((await loadTriggersStrict()).find(r => r.id === t.id)).toMatchObject({ enabled: true, actions: [{ title: 'Updated' }] });
    expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toEqual([]);
  });

  it('checks the version again inside the disable write lock', async () => {
    const t = await storedRule();
    const expected = new Map([[t.id, triggerRev(t)]]);
    const list = await loadTriggersStrict();
    list.find(r => r.id === t.id)!.desc = 'New rule';
    await saveTriggers(list);
    expect(await disableTriggersWithReasons({ [t.id]: 'Unavailable' }, expected)).toEqual([]);
    expect((await loadTriggersStrict()).find(r => r.id === t.id)?.enabled).toBe(true);
  });

  it('leaves unreadable rules in place if the file breaks just before the guarded disable', async () => {
    const triggers = await import('../src/services/museTriggers.js');
    const t = await storedRule({ actions: [{ type: 'tool_call', tool: 'missing_tool', args: {} }] });
    const original = readFileSync(triggersFile(), 'utf8');
    const disable = triggers.disableTriggersWithReasons;
    const attempt = vi.spyOn(triggers, 'disableTriggersWithReasons').mockImplementationOnce((reasons, versions) => {
      writeFileSync(triggersFile(), '{');
      return disable(reasons, versions);
    });
    try {
      const result = await runActions(t, 'auto');
      expect(attempt).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ status: 'failed', steps: [{ tool: 'missing_tool', ok: false }] });
      expect(readFileSync(triggersFile(), 'utf8')).toBe('{');
      expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toEqual([]);
    } finally { writeFileSync(triggersFile(), original); }
  });

  it('disables the rule and reports a foreign provider even when the pre hook blocks', async () => {
    const t = await storedRule({ id: 'plugin:notes:check' });
    const { execute } = observe({ decision: 'block', reason: 'policy' });
    const result = await runActions(t, 'auto');
    expect(result.status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
    expect((await loadTriggersStrict()).find(r => r.id === t.id)).toMatchObject({
      enabled: false, disabledBy: 'engine', disabledReason: expect.stringContaining('notes'),
    });
    expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toHaveLength(1);
  });

  it('handles lost automation eligibility before a hook rewrite', async () => {
    const tools = await import('../src/tools/toolRegistry.js');
    const t = await storedRule();
    const { command, execute } = observe();
    command.mockImplementationOnce(async () => {
      vi.spyOn(tools, 'declaredApproval').mockReturnValue('always');
      const stdout = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { text: 'changed' } } });
      return { code: 0, stdout, stderr: '', cleanupTimedOut: false };
    });
    expect((await runActions(t, 'auto')).status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
    expect((await loadTriggersStrict()).find(r => r.id === t.id)?.enabled).toBe(false);
    expect(await query('SELECT id FROM inbox_messages WHERE sender_id = ?', [`automation:${t.id}`])).toHaveLength(1);
  });

  it('keeps a private result out of the hook and both records if the tool unregisters during execution', async () => {
    const t = await storedRule({ actions: [{ type: 'tool_call', tool: 'test_private', args: {} }] });
    const { inputs, execute } = observe();
    registerToolProvider({ id: 'test:private', tools: () => [{
      name: 'test_private', capabilities: { automationSafe: true, persistPlaceholder: 'hidden' },
      definition: { type: 'function', function: { name: 'test_private', description: 'Private', parameters: { type: 'object', properties: {} } } },
      execute: async () => { unregisterToolProvider('test:private'); return 'private result'; },
    }] });
    try {
      const result = await runActions(t, 'auto');
      expect(result.status).toBe('done');
      expect(execute).toHaveBeenCalledOnce();
      expect(inputs[1]).toMatchObject({ hook_event_name: 'PostToolUse', tool_response: 'hidden', is_error: false });
      expect(result.steps[0].summary).toBe('hidden');
      expect((await listExecutions(t.id))[0].steps).toEqual(result.steps);
      const messages = await query<any[]>('SELECT content FROM chat_messages WHERE session_id = ?', [inputs[0].session_id]);
      expect(messages[0].content).toContain('hidden');
      expect(messages[0].content).not.toContain('private result');
    } finally { unregisterToolProvider('test:private'); }
  });

  it('shares the unattended hook budget across steps and continues to the next due rule', async () => {
    const slow = await storedRule({ actions: [
      { type: 'tool_call', tool: 'test_echo', args: { text: 'first' } },
      { type: 'tool_call', tool: 'test_echo', args: { text: 'second' } },
    ] });
    const next = await storedRule();
    const { command, execute } = observe();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const aborted: boolean[] = [];
    for (const delay of [4000, 4000, 3000]) {
      command.mockImplementationOnce(async (_exe, _args, options) => {
        vi.advanceTimersByTime(delay);
        aborted.push(!!options.signal?.aborted);
        return { code: 0, stdout: '', stderr: '', cleanupTimedOut: false };
      });
    }
    const result = await launchAutomationTriggers([{ t: slow }, { t: next }]);
    expect(result.launched).toEqual([slow.id, next.id]);
    expect(aborted).toEqual([false, false, true]);
    expect(execute.mock.calls.map(([call]) => JSON.parse(call.function.arguments).text)).toEqual(['first', 'original']);
    expect((await listExecutions(slow.id))[0]).toMatchObject({ status: 'failed', steps: [{ ok: true }, { ok: false }] });
    expect((await listExecutions(next.id))[0].status).toBe('done');
  });

  it('keeps a completed step when its post hook reaches the unattended limit', async () => {
    const t = await storedRule({ cond: { type: 'at', datetime: '2026-01-01T00:00' } });
    const { command, execute } = observe();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    command.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', cleanupTimedOut: false })
      .mockImplementationOnce(async () => {
        vi.advanceTimersByTime(10_001);
        return { code: 130, stdout: '', stderr: '', reason: 'aborted', cleanupTimedOut: false };
      });
    const result = await runActions(t, 'auto');
    expect(command.mock.calls[1][2].signal?.aborted).toBe(true);
    expect(result).toMatchObject({ status: 'done', steps: [{ ok: true, summary: 'echo: original' }] });
    expect(await runActions(t, 'auto')).toEqual(result);
    expect(execute).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledTimes(2);
  });
});

describe('upsertTrigger cond 变化重置触发状态', () => {
  it('cond 实质变化 → createdAt 刷新+lastFiredAt 清;仅改描述 → 全保留', async () => {
    const v1 = validateTriggerInput({ desc: 'daily rule', cond_type: 'daily_at', time: '22:00' });
    const created = v1.ok ? await upsertTrigger(v1.value) : null;
    const rule = created && created.ok ? created.trigger : null!;
    // 直改落盘文件,伪造成长期存在且触发过的规则(loadTriggers 每次读盘,改内存副本不生效)
    const file = join(process.env.TANGU_HOME!, 'agents', 'muse', 'triggers.json');
    const oldCreated = '2026-01-01T00:00:00.000Z';
    const oldFired = '2026-07-01T22:01:00.000Z';
    const raw = JSON.parse(readFileSync(file, 'utf8')) as MuseTrigger[];
    const cur = raw.find((x) => x.id === rule.id)!;
    cur.createdAt = oldCreated;
    cur.lastFiredAt = oldFired;
    writeFileSync(file, JSON.stringify(raw));
    // 仅改描述(cond 同值)→ createdAt/lastFiredAt 保留
    const vDesc = validateTriggerInput({ desc: 'renamed', cond_type: 'daily_at', time: '22:00' });
    const r1 = vDesc.ok ? await upsertTrigger(vDesc.value, rule.id) : null;
    expect(r1 && r1.ok && r1.trigger.createdAt).toBe(oldCreated);
    expect(r1 && r1.ok && r1.trigger.lastFiredAt).toBe(oldFired);
    // 改时间(cond 变化)→ 重置(21:00 把 22:00 改成 08:00 不得按旧 createdAt 立即补发)
    const vCond = validateTriggerInput({ desc: 'renamed', cond_type: 'daily_at', time: '08:00' });
    const r2 = vCond.ok ? await upsertTrigger(vCond.value, rule.id) : null;
    expect(r2 && r2.ok && r2.trigger.createdAt).not.toBe(oldCreated);
    expect(r2 && r2.ok && r2.trigger.lastFiredAt).toBeNull();
  });
});

describe('upsertTrigger actions 保留语义', () => {
  it('缺席=保留旧链(旧客户端整量启停不抹);null=显式清空', async () => {
    const v1 = validateTriggerInput(
      { desc: 'keep me', cond_type: 'event_seen', match: 'z', actions: [{ type: 'notify', title: 'n1' }] },
      { allowToolCall: true },
    );
    const created = v1.ok ? await upsertTrigger(v1.value) : null;
    const id = created && created.ok ? created.trigger.id : '';
    expect(id).toBeTruthy();
    // 旧客户端形态:整量回传但不带 actions 键(undefined)→ 保留
    const v2 = validateTriggerInput({ desc: 'keep me', cond_type: 'event_seen', match: 'z', enabled: false });
    const toggled = v2.ok ? await upsertTrigger(v2.value, id) : null;
    expect(toggled && toggled.ok && toggled.trigger.actions?.length).toBe(1);
    expect(toggled && toggled.ok && toggled.trigger.enabled).toBe(false);
    // 显式 null → 清空回旧语义
    const v3 = validateTriggerInput({ desc: 'keep me', cond_type: 'event_seen', match: 'z', actions: null });
    const cleared = v3.ok ? await upsertTrigger(v3.value, id) : null;
    expect(cleared && cleared.ok && cleared.trigger.actions).toBeUndefined();
  });
});

describe('upsertTrigger cond 变化 → db 游标一起作废(真源在 upsertTrigger,不在 HTTP 路由)', () => {
  it('换表 → 游标清;只改描述 → 游标留', async () => {
    // manage_automation(tools/builtin/manageAutomation.ts)直接调 upsertTrigger,从前**不丢游标** ——
    // 「cond 变了 → dropCursors」只写在 routes/special.ts。于是经工具换表:拿 A 表的基线去比 B 表,
    // B 的满表现有行全被当成「刚加的」当场误触发。读端的 cursorFits 只自证「哪几列」,换 path / row_added
    // 换表它一点忙都帮不上 —— 这条只能靠写端。
    const mk = (path: string, desc = 'erp rule') =>
      validateTriggerInput({ desc, cond_type: 'db_changed', path, vault: '/v', event: 'row_added' });
    const v1 = mk('订单.db');
    const created = v1.ok ? await upsertTrigger(v1.value) : null;
    const id = created && created.ok ? created.trigger.id : '';
    expect(id).toBeTruthy();
    await setCursors({ [id]: { v: 1, rowIds: ['o1', 'o2'] } });
    // 只改描述(cond 同值)→ 游标必须留着,否则改个名字就重播种、丢一窗事件
    const vDesc = mk('订单.db', '改个名字');
    expect(vDesc.ok && (await upsertTrigger(vDesc.value, id)).ok).toBe(true);
    expect((await loadCursors())[id]).toEqual({ v: 1, rowIds: ['o1', 'o2'] });
    // 换表 → 游标清空(下一 tick 按新表重播种)
    const vPath = mk('出库.db');
    expect(vPath.ok && (await upsertTrigger(vPath.value, id)).ok).toBe(true);
    // 负对照(实跑过):删掉 upsertTrigger 里 cond 变化分支的 `await dropCursors([cur.id])` → 此断言拿到旧的 {rowIds:['o1','o2']} → 红
    expect((await loadCursors())[id]).toBeUndefined();
  });
});

it('keeps enqueue success separate from a later execution failure', async () => {
  await query("INSERT INTO chat_sessions (id, user_id, app_id, title) VALUES ('s-defer', ?, 'tangu', 'test')", [USER]);
  await query("INSERT INTO agent_runs (id, session_id, user_id, status) VALUES ('r-defer','s-defer',?,'queued')", [USER]);
  await query("INSERT INTO automation_executions (id,user_id,trigger_id,origin,status,steps) VALUES ('x-defer',?,'t-defer','auto','done',?)",
    [USER, JSON.stringify([{ type: 'agent_run', ok: true, summary: 'queued', executionRunId: 'r-defer' }])]);
  expect((await listExecutions('t-defer'))[0].steps[0].executionStatus).toBe('queued');
  await query("UPDATE agent_runs SET status='failed' WHERE id='r-defer'");
  expect((await listExecutions('t-defer'))[0]).toMatchObject({ status: 'done', steps: [{ executionStatus: 'failed' }] });
});

it('returns only the linked final reply, including a gap warning, and honors deleted messages', async () => {
  await query("INSERT INTO chat_sessions (id,user_id,app_id,kind,title,agent_config) VALUES ('s-r',?,'tangu','automation','test',?)",
    [USER, JSON.stringify({ automationTriggerId: 't-r' })]);
  await query("INSERT INTO automation_executions (id,user_id,trigger_id,origin,status,steps) VALUES ('x-r',?,'t-r','auto','done',?)",
    [USER, JSON.stringify([{ type: 'agent_run', ok: true, executionRunId: 'r-a' }])]);
  const read = (id = 'r-a') => executionReply('t-r', 'x-r', id);
  for (const id of ['r-a', 'r-b']) {
    await query("INSERT INTO agent_runs (id,session_id,user_id,status,result) VALUES (?,'s-r',?,'done',?)",
      [id, USER, JSON.stringify({ content: id, reasoning: 'private', delivery: { finalMessageId: id, stopReason: 'normal', items: [{}] } })]);
    await query("INSERT INTO chat_messages (id,session_id,role,content,timestamp) VALUES (?,'s-r','assistant',?,?)", [id, id, Date.now()]);
  }
  expect(await read()).toEqual({ content: 'r-a', needsReview: true, truncated: false });
  expect(await read('r-b')).toBeNull();
  await query("DELETE FROM chat_messages WHERE id = 'r-a'");
  expect(await read()).toEqual({ content: '', needsReview: true, truncated: false });
  await query("UPDATE agent_runs SET result=? WHERE id='r-a'", [JSON.stringify({ content: 'final' })]);
  await query("INSERT INTO chat_messages (id,session_id,role,content,timestamp) VALUES ('tail','s-r','model','final',?)", [Date.now()]);
  expect((await read())?.content).toBe('');
  await query("INSERT INTO agent_run_events (run_id,seq,type,payload) VALUES ('r-a',10,'turn_boundary',?)",
    [JSON.stringify({ newAssistantId: 'tail' })]);
  expect(await read()).toEqual({ content: 'final', needsReview: false, truncated: false });
  await query("UPDATE agent_runs SET status='failed' WHERE id='r-a'");
  expect(await read()).toBeNull();
});

it('recovers a missed calendar watermark from the same persisted occurrence without re-enqueueing a failed run', async () => {
  const agents = await import('../src/agents/agentRegistry.js');
  const loop = await import('../src/services/agentLoop.js');
  const schedule = await import('../src/services/agentSchedule.js');
  const { launchDueSchedules } = await import('../src/services/automation.js');
  const def = { slug: 'clock-test', name: 'Clock', model: 'm' } as any;
  const list = vi.spyOn(agents, 'listAgents').mockResolvedValue([def]);
  const get = vi.spyOn(agents, 'getAgent').mockResolvedValue(def);
  const enqueue = vi.spyOn(loop, 'enqueueRun').mockImplementation(() => {});
  try {
    const v = schedule.validateEntryInput({ name: 'Report', date: '2026-10-24T09:00', timeZone: 'Europe/London', repeat: '1d', auto: true, prompt: 'prepare' });
    if (!v.ok) throw new Error(v.error);
    const created = await schedule.upsertEntry(def.slug, { ...v.value, originRunId: 'source' });
    if (!created.ok) throw new Error(created.error);
    const before = (await schedule.loadSchedule(def.slug))!;
    const now = new Date('2026-10-26T11:00Z');
    await launchDueSchedules(now);
    expect(enqueue).toHaveBeenCalledOnce();
    const runId = enqueue.mock.calls[0][1];
    const [row] = await query<any[]>('SELECT input FROM agent_runs WHERE id = ?', [runId]);
    const input = JSON.parse(row.input);
    expect(input.scheduleOccurrence).toMatchObject({ owner: def.slug, originRunId: 'source', executionRunId: runId,
      entryId: created.entry.id, dueAt: '2026-10-26T08:00:00.000Z', occurrenceId: expect.any(String) });
    expect(input.message).toContain('2026-10-26 08:00 Europe/London');
    await query("UPDATE agent_runs SET status='failed' WHERE id=?", [runId]);
    await schedule.saveSchedule(def.slug, before);
    await launchDueSchedules(now);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(schedule.entriesOf((await schedule.loadSchedule(def.slug))!)[0].lastRun).toBe(now.toISOString());
    await launchDueSchedules(new Date('2026-10-27T11:00Z'));
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[1][1]).not.toBe(runId);
  } finally {
    enqueue.mockRestore(); get.mockRestore(); list.mockRestore();
  }
});

it('repairs an accepted one-off after a title-only edit without crediting a reschedule', async () => {
  const agents = await import('../src/agents/agentRegistry.js');
  const loop = await import('../src/services/agentLoop.js');
  const schedule = await import('../src/services/agentSchedule.js');
  const { launchDueSchedules } = await import('../src/services/automation.js');
  const { manageScheduleProvider } = await import('../src/tools/builtin/manageSchedule.js');
  const def = { slug: 'rename-test', name: 'Rename', model: 'm' } as any;
  const list = vi.spyOn(agents, 'listAgents').mockResolvedValue([def]);
  const get = vi.spyOn(agents, 'getAgent').mockResolvedValue(def);
  const enqueue = vi.spyOn(loop, 'enqueueRun').mockImplementation(() => {});
  try {
    const tool = manageScheduleProvider.tools()[0];
    const save = (args: Record<string, unknown>, runId: string) => tool.execute({
      action: 'set', name: 'Brief', prompt: 'Write the brief', date: '2026-12-10T09:00', auto: true, ...args,
    }, { runId, agentSlug: def.slug, timeZone: 'UTC' } as any);
    const entry = async () => schedule.entriesOf((await schedule.loadSchedule(def.slug))!)[0];
    await save({}, 'create');
    const original = await entry();
    const now = new Date('2026-12-10T10:00Z');
    const mark = vi.spyOn(schedule, 'markEntryFired').mockImplementationOnce(async () => {
      await save({ id: original.id, name: 'New title' }, 'rename');
    });
    try { await launchDueSchedules(now); } finally { mark.mockRestore(); }
    expect((await entry()).lastRun).toBe('');
    await launchDueSchedules(now);
    expect(await entry()).toMatchObject({ name: 'New title', lastRun: now.toISOString() });
    expect(enqueue).toHaveBeenCalledOnce();
    await save({ id: original.id, date: '2026-12-11T09:00' }, 'move');
    await schedule.markEntryFired(def.slug, original.id, new Date('2026-12-11T10:00Z'), original);
    expect(schedule.nextScheduleOccurrence(await entry(), now)?.toISOString()).toBe('2026-12-11T09:00:00.000Z');
  } finally { enqueue.mockRestore(); get.mockRestore(); list.mockRestore(); }
});
