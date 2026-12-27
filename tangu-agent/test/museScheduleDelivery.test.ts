import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { __museTickForTests, markMuseEntriesFired, museDueSchedules } from '../src/services/muse.js';
import { entriesOf, loadSchedule, removeEntry, saveSchedule } from '../src/services/agentSchedule.js';
import { listExecutions, runActions } from '../src/services/automation.js';
import { museReceipt, occurrenceKey, scheduleKey, type MuseReceipt } from '../src/services/agentScheduleExecution.js';
import { pendingMuseEntries, commitMuseCycle, museOccurrences } from '../src/services/museSchedule.js';
import { deliverScheduledFile, pendingFileRetries } from '../src/services/museScheduleDelivery.js';
import { manageScheduleProvider } from '../src/tools/builtin/manageSchedule.js';
import { manageAutomationProvider } from '../src/tools/builtin/manageAutomation.js';
import { getToolDefinitions, executeTool } from '../src/tools/registry.js';
import { enqueueRun } from '../src/services/agentLoop.js';
import { loadTriggers } from '../src/services/museTriggers.js';
import type { ToolContext } from '../src/tools/toolTypes.js';

vi.mock('../src/services/agentLoop.js', async orig => ({
  ...await orig<typeof import('../src/services/agentLoop.js')>(), enqueueRun: vi.fn(),
}));
vi.mock('../src/channels/forward.js', () => ({ forwardInboxToChannels: vi.fn() }));
vi.mock('../src/services/specialAgentsConfig.js', async orig => {
  const config = await orig<typeof import('../src/services/specialAgentsConfig.js')>();
  const base = config.SPECIAL_AGENTS_DEFAULTS;
  return { ...config, resolveBackgroundModelId: async () => 'synthetic',
    loadSpecialAgentsConfig: () => ({ ...base, muse: { ...base.muse, enabled: true, modelId: 'synthetic',
      activeHours: null, heartbeatMinutes: 120, notify: 'off', cacheKeepalive: false, maxRestartsPerWindow: 20 } }) };
});

const home = mkdtempSync(join(tmpdir(), 'muse-delivery-'));
const lib = join(home, 'agents', 'muse', 'Library');
const profile = createTanguProfile({ sandboxMode: 'none' });
const user = 'local';
const schedule = manageScheduleProvider.tools()[0];
const ctx = { userId: user, appId: 'tangu', agentSlug: 'muse', timeZone: 'UTC', runId: 'setup', profile, execMode: 'host' } as ToolContext;
const clock = new Date('2026-12-14T02:00Z');
let db: ReturnType<typeof createSqliteHost>['db'];
beforeAll(async () => {
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_USER_ID', user);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock);
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, '..', 'config.toml'), 'name = "Muse"\n');
  writeFileSync(join(lib, '..', '.seeded-loadout-review-v1'), 'test');
  const local = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: user });
  db = local.db;
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host: local.host, brain: {} as any, billing: {} as any, profile });
  await runMigration();
});
afterAll(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const setup = (name: string, extra = {}) => schedule.execute({ action: 'set', auto: true, name,
  date: '2026-12-14T00:15@Asia/Tokyo', prompt: `Prepare ${name}.md and deliver it to the inbox`, ...extra }, ctx);
const list = () => schedule.execute({ action: 'list' }, ctx);
const read = async () => entriesOf((await loadSchedule('muse'))!);
const tool = 'deliver_scheduled_file';
const sent = () => query<any[]>("SELECT id,title,body FROM inbox_messages WHERE sender_id='muse' AND body LIKE '%<!-- schedule:%'");
const dmCount = async () => (await query<any[]>("SELECT id FROM chat_messages WHERE origin LIKE 'proactive%'")).length;

it('runs two overdue slots once, verifies a real file and retries only the missing inbox delivery', async () => {
  expect(await setup('A')).toContain('2026-12-13T15:15:00.000Z');
  expect(await setup('A')).toContain('Found existing');
  expect(await setup('B')).toContain('Expected work/output');
  expect(await read()).toHaveLength(2);
  const before = (await loadSchedule('muse'))!;
  await __museTickForTests();
  expect(enqueueRun).toHaveBeenCalledOnce();
  const [sessionId, runId] = vi.mocked(enqueueRun).mock.calls[0];
  const [run] = await query<any[]>('SELECT input FROM agent_runs WHERE id=?', [runId]);
  const input = JSON.parse(run.input);
  const slots: MuseReceipt[] = input.scheduleOccurrences;
  expect(slots).toHaveLength(2);
  expect(slots[0].occurrenceId).not.toBe(slots[1].occurrenceId);
  for (const s of slots) {
    expect(s).toMatchObject({ owner: 'muse', executionRunId: runId, originRunId: 'setup', dueAt: '2026-12-13T15:15:00.000Z' });
    expect(input.ephemeralHint).toContain(s.occurrenceId);
  }
  expect(await list()).toContain('Muse cycle queued');
  await query("UPDATE agent_runs SET status='running' WHERE id=?", [runId]);
  const cycle = { ...ctx, muse: true, runId, sessionId };
  const offered = (c: ToolContext) => getToolDefinitions(c).map(t => t.function.name);
  expect(offered(cycle)).toContain(tool);
  expect(offered({ ...cycle, subAgentDepth: 1 })).not.toContain(tool);
  expect(offered(ctx)).not.toContain(tool);
  const deliver = async (n: number, path?: string, c = cycle) => (await executeTool({ id: 'f'+n, type: 'function',
    function: { name: tool, arguments: JSON.stringify({ occurrence_id: slots[n].occurrenceId, path }) } }, c)).result;
  writeFileSync(join(lib, 'A.md'), 'Result A');
  writeFileSync(join(lib, 'B.md'), 'Result B');
  expect(await deliver(0, '../A.md')).toMatch(/Error/);
  expect(await deliver(0, 'missing.md')).toMatch(/Error/);
  const wrongUser = { ...cycle, userId: 'other' };
  expect(offered(wrongUser)).not.toContain(tool);
  expect(await deliver(0, 'A.md', wrongUser)).toContain('is not available in this session');
  expect(await deliverScheduledFile({ occurrence_id: slots[0].occurrenceId, path: 'A.md' }, wrongUser)).toMatch(/Error/);
  expect(await sent()).toHaveLength(0);
  const dm = await dmCount();
  await Promise.all([deliver(0, 'A.md'), deliver(0, 'A.md')]);
  expect(await sent()).toHaveLength(1);
  expect(await deliver(0, 'A.md')).toContain('Already delivered');
  db.exec("CREATE TRIGGER reject_b BEFORE INSERT ON inbox_messages WHEN NEW.title='B' BEGIN SELECT RAISE(ABORT, 'delivery failed'); END");
  try { expect(await deliver(1, 'B.md')).toContain('delivery failed'); }
  finally { db.exec('DROP TRIGGER reject_b'); }
  await query("UPDATE agent_runs SET status='done' WHERE id=?", [runId]);
  expect(await pendingFileRetries(user)).toEqual([slots[1].occurrenceId]);
  expect(await list()).toContain('file delivery failed');
  // Repair both missing lastRun writes. Adding a third task must not revive A or B.
  await saveSchedule('muse', before);
  await setup('C');
  await __museTickForTests();
  expect(enqueueRun).toHaveBeenCalledTimes(2);
  const [sid, rid] = vi.mocked(enqueueRun).mock.calls[1];
  const [retry] = await query<any[]>('SELECT input FROM agent_runs WHERE id=?', [rid]);
  expect(JSON.parse(retry.input).scheduleOccurrences).toHaveLength(1);
  expect(JSON.parse(retry.input).scheduleRetries).toEqual([slots[1].occurrenceId]);
  await query("UPDATE agent_runs SET status='running' WHERE id=?", [rid]);
  const later = { ...cycle, sessionId: sid, runId: rid };
  expect(await deliver(0, undefined, later)).toMatch(/Error/);
  expect(await deliver(1, 'A.md', later)).toMatch(/Error/);
  writeFileSync(join(lib, 'B.md'), 'changed');
  expect(await deliver(1, undefined, later)).toMatch(/Error/);
  writeFileSync(join(lib, 'B.md'), 'Result B');
  expect(await deliver(1, undefined, later)).toContain('delivered');
  expect(await pendingFileRetries(user)).toEqual([]);
  const messages = await sent();
  expect(messages.map(m => m.title).sort()).toEqual(['A', 'B']);
  for (const m of messages) {
    expect(m.body).not.toMatch(/file:|\]\(/);
    expect(m.body).toContain('\n' + join(lib, m.title + '.md') + '\n');
  }
  expect(await list()).toContain('local file path delivered to inbox');
  for (const [i, slot] of slots.entries()) {
    const row = (await museReceipt(slot.occurrenceId, user))!.step;
    expect(row.file).toMatchObject({ attempts: i + 1, state: 'sent', messageId: messages.find(m => m.body.includes(slot.occurrenceId)).id });
  }
  expect(await dmCount()).toBe(dm);
  await query("UPDATE agent_runs SET status='failed' WHERE id=?", [rid]);
  expect(await list()).toContain('Muse cycle failed, delivery unverified');
  expect((await listExecutions(scheduleKey('muse', JSON.parse(retry.input).scheduleOccurrences[0].entryId)))[0].steps[0].executionStatus).toBe('failed');
  expect(await museDueSchedules(clock)).toEqual([]);
}, 30000);

it('rolls back all calendar claims when the carrier insert fails, and rejects an overlapping second carrier', async () => {
  await setup('rollback');
  const [entry] = (await read()).filter(e => e.name === 'rollback');
  const carrier = (id: string) => ({ id, userId: user, appId: 'tangu', sessionId: 'carrier-s', modelId: 'm',
    assistantMessageId: 'msg-'+id, input: { background: 'muse' } });
  await query("INSERT INTO chat_sessions (id,user_id,app_id,title,kind) VALUES ('carrier-s',?,'tangu','test','muse')", [user]);
  const slots = museOccurrences(user, [entry], clock, 'carrier-a');
  db.exec("CREATE TRIGGER reject_run BEFORE INSERT ON agent_runs BEGIN SELECT RAISE(ABORT, 'cannot start'); END");
  try { await expect(commitMuseCycle(carrier('carrier-a'), slots)).rejects.toThrow('cannot start'); }
  finally { db.exec('DROP TRIGGER reject_run'); }
  expect(await museReceipt(slots[0].occurrenceId, user)).toBeUndefined();
  expect(await pendingMuseEntries(user, [entry], clock)).toEqual([entry]);
  await commitMuseCycle(carrier('carrier-a'), slots);
  await expect(commitMuseCycle(carrier('carrier-b'), museOccurrences(user, [entry], clock, 'carrier-b'))).rejects.toThrow();
  expect(await query("SELECT id FROM agent_runs WHERE session_id='carrier-s'")).toEqual([{ id: 'carrier-a' }]);
  await query("UPDATE agent_runs SET status='failed' WHERE id='carrier-a'");
  expect(await pendingMuseEntries(user, [entry], clock)).toEqual([]);
  expect((await read()).find(e => e.id === entry.id)?.lastRun).toBe(clock.toISOString());
  expect(await list()).toContain('Muse cycle failed, delivery unverified');
});

it('never marks a replacement or cancelled item from a stale Muse tick, and skips ambiguous receipts', async () => {
  await setup('move');
  await setup('cancel');
  const stale = (await read()).filter(e => e.name === 'move' || e.name === 'cancel');
  expect(stale).toHaveLength(2);
  await setup('move', { id: stale[0].id, date: '2026-12-16T00:15@Asia/Tokyo' });
  await removeEntry('muse', stale[1].id);
  await markMuseEntriesFired('obsolete', stale, clock);
  expect((await read()).find(e => e.id === stale[0].id)?.lastRun).toBe('');
  expect((await read()).some(e => e.id === stale[1].id)).toBe(false);
  expect(await pendingMuseEntries(user, [{ ...stale[0], lastRun: 'invalid' }], clock)).toEqual([]);
  expect((await museDueSchedules(clock)).some(e => e.id === stale[0].id)).toBe(false);
  expect((await museDueSchedules(new Date('2026-12-15T15:15Z'))).map(e => e.id)).toContain(stale[0].id);
});

it('deduplicates concurrent rule creation from one request only and preserves explicit independent requests', async () => {
  const tool = manageAutomationProvider.tools()[0];
  const rule = { action: 'set', desc: 'Synthetic reminder', cond_type: 'at', datetime: '2026-12-15T00:15@Asia/Tokyo',
    actions: [{ type: 'remind', title: 'Reminder' }] };
  const results = await Promise.all([tool.execute(rule, ctx), tool.execute(rule, ctx)]);
  expect(results.filter(x => x.includes('Created automation'))).toHaveLength(1);
  expect(results.filter(x => x.includes('Found existing'))).toHaveLength(1);
  expect(results[0]).toContain('2026-12-14T15:15:00.000Z');
  expect(await loadTriggers()).toHaveLength(1);
  await tool.execute(rule, { ...ctx, runId: 'separate-request' });
  expect(await loadTriggers()).toHaveLength(2);
});

it('does not notify after mere queue acceptance, and links a real failed run to its trigger', async () => {
  const agents = await import('../src/agents/agentRegistry.js');
  const get = vi.spyOn(agents, 'getAgent').mockResolvedValue({ slug: 'writer', name: 'Writer', model: 'fixture' } as any);
  try {
    const actions = [{ type: 'agent_run', agentSlug: 'writer', prompt: 'Write a report' }, { type: 'notify', title: 'Report complete' }];
    const set = await manageAutomationProvider.tools()[0].execute({ action: 'set', desc: 'Brief', cond_type: 'daily_at', time: '09:00', actions }, ctx);
    expect(set).toContain('agent_run only queues work');
    const rule = { id: 'w-legacy', desc: 'Brief', enabled: true, cond: { type: 'daily_at', time: '09:00' }, actions };
    const result = await runActions(rule as any, 'auto');
    expect(result.steps).toMatchObject([{ type: 'agent_run', executionRunId: expect.any(String) }, { type: 'notify', ok: false, skipped: true }]);
    await query("UPDATE agent_runs SET status='failed' WHERE id=?", [result.steps[0].executionRunId]);
    expect((await listExecutions(rule.id))[0].steps[0].executionStatus).toBe('failed');
    expect(await query("SELECT id FROM inbox_messages WHERE sender_id='automation:w-legacy'")).toEqual([]);
  } finally { get.mockRestore(); }
});

it('does not replay a timed reminder when the lastFiredAt write was lost, but the next slot still runs', async () => {
  const t = { id: 'w-clock', enabled: true, lastFiredAt: null, createdAt: '2026-12-12T00:00:00.000Z',
    cooldownHours: 1, desc: 'Reminder', cond: { type: 'every', interval: '2h' },
    actions: [{ type: 'remind', title: 'Synthetic clock reminder' }] } as const;
  const fire = () => runActions({ ...t, actions: [...t.actions] }, 'auto');
  const messages = () => query("SELECT id FROM inbox_messages WHERE sender_id='automation:w-clock'");
  const before = await dmCount();
  const first = await fire();
  expect(first.status).toBe('done');
  expect((await fire()).execId).toBe(first.execId);
  expect(await messages()).toHaveLength(1);
  expect(await dmCount()).toBe(before + 1);
  try {
    vi.setSystemTime(new Date(+clock + 2 * 3600_000));
    expect((await fire()).execId).not.toBe(first.execId);
    expect(await messages()).toHaveLength(2);
    expect(await dmCount()).toBe(before + 2);
  } finally { vi.setSystemTime(clock); }
  expect(await listExecutions(t.id)).toHaveLength(2);
});

it('records a queue admission error, repairs the tick receipt and never replays it', async () => {
  const priorCalls = vi.mocked(enqueueRun).mock.calls.length;
  await setup('admission');
  const entry = (await read()).find(e => e.name === 'admission')!;
  vi.mocked(enqueueRun).mockImplementationOnce(() => { throw new Error('synthetic admission failure'); });
  await __museTickForTests();
  const [execution] = await listExecutions(scheduleKey('muse', entry.id));
  expect(execution.steps[0].executionStatus).toBe('failed');
  await __museTickForTests();
  expect(enqueueRun).toHaveBeenCalledTimes(priorCalls + 1);
  expect((await read()).find(e => e.id === entry.id)?.lastRun).toBe(clock.toISOString());
  expect(await query("SELECT id FROM inbox_messages WHERE title='admission'")).toEqual([]);
});

const storedCycle = (id: string, input = {}) => ({
  id, userId: user, sessionId: 'recovery-' + id, appId: profile.appId, modelId: 'synthetic',
  assistantMessageId: 'msg-' + id, input: { background: 'muse', ...input },
});
async function queueWithoutCatalog(id: string, slots: MuseReceipt[], input = {}) {
  const run = storedCycle(id, input);
  await query("INSERT INTO chat_sessions (id,user_id,app_id,title,kind) VALUES (?,?,?,'test','muse')",
    [run.sessionId, user, profile.appId]);
  await commitMuseCycle(run, slots);
  return { ...ctx, sessionId: run.sessionId, runId: id, muse: true };
}
const offered = (c: ToolContext) => getToolDefinitions(c).some(t => t.function.name === tool);
const send = async (c: ToolContext, slot: MuseReceipt, path?: string) => (await executeTool({
  id: 'send-' + c.runId, type: 'function', function: { name: tool,
    arguments: JSON.stringify({ occurrence_id: slot.occurrenceId, path }) },
}, c)).result;

it('recovers a queued schedule and a retry-only cycle from durable input, never from unrelated Muse runs', async () => {
  await setup('recover');
  const entry = (await read()).find(e => e.name === 'recover')!;
  const [slot] = museOccurrences(user, [entry], clock, 'cold');
  const cold = await queueWithoutCatalog('cold', [slot]);
  expect(offered(cold)).toBe(false);
  await query("UPDATE agent_runs SET status='running' WHERE id='cold'");
  expect(offered({ ...cold, userId: 'other' })).toBe(false);
  expect(offered({ ...cold, sessionId: 'wrong' })).toBe(false);
  expect(offered({ ...cold, subAgentDepth: 1 })).toBe(false);
  expect(offered(cold)).toBe(true);
  const path = 'Brief [初稿] (2) #1.md';
  writeFileSync(join(lib, path), 'Synthetic report');
  db.exec("CREATE TRIGGER reject_cold BEFORE INSERT ON inbox_messages BEGIN SELECT RAISE(ABORT, 'offline'); END");
  try { expect(await send(cold, slot, path)).toContain('delivery failed'); }
  finally { db.exec('DROP TRIGGER reject_cold'); }
  await query("UPDATE agent_runs SET status='done' WHERE id='cold'");
  expect(await send(cold, slot)).toMatch(/Error/);
  const other = await queueWithoutCatalog('other-cycle', []);
  await query("UPDATE agent_runs SET status='running' WHERE id='other-cycle'");
  expect(offered(other)).toBe(false);
  expect(await send(other, slot)).toContain('is not available in this session');
  await query("UPDATE agent_runs SET status='done' WHERE id='other-cycle'");
  const retry = await queueWithoutCatalog('cold-retry', [], { scheduleRetries: [slot.occurrenceId] });
  await query("UPDATE agent_runs SET status='running' WHERE id='cold-retry'");
  expect(offered(retry)).toBe(true);
  expect(await send(retry, slot)).toContain('delivered its local path');
  expect(await send(retry, slot)).toContain('Already delivered');
  const mail = (await sent()).filter(m => m.body.includes(slot.occurrenceId));
  expect(mail).toHaveLength(1);
  expect(mail[0].body).toContain('\n' + join(lib, path) + '\n');
  expect(mail[0].body).not.toContain('file:');
  await query("UPDATE agent_runs SET status='done' WHERE id='cold-retry'");
  expect(await pendingMuseEntries(user, [entry], clock)).toEqual([]);
});

it('admits a same-time replacement once after a missed lastRun, denying stale delivery and rename replay', async () => {
  await setup('rewrite');
  const original = (await read()).find(e => e.name === 'rewrite')!;
  const [old] = museOccurrences(user, [original], clock, 'obsolete');
  const stale = await queueWithoutCatalog('obsolete', [old]);
  await query("UPDATE agent_runs SET status='running' WHERE id='obsolete'");
  await setup('rewrite', { id: original.id, prompt: 'Deliver the revised file' });
  await markMuseEntriesFired('obsolete', [original], clock);
  const edited = (await read()).find(e => e.id === original.id)!;
  expect(edited.lastRun).toBe('');
  expect(await pendingMuseEntries(user, [edited], clock)).toEqual([edited]);
  writeFileSync(join(lib, 'revised.md'), 'New work');
  expect(offered(stale)).toBe(true);
  expect(await send(stale, old, 'revised.md')).toMatch(/Error/);
  expect((await museReceipt(old.occurrenceId, user))?.step.file).toBeUndefined();
  await query("UPDATE agent_runs SET status='failed' WHERE id='obsolete'");
  const [fresh] = museOccurrences(user, [edited], clock, 'replacement');
  expect(fresh.dueAt).toBe(old.dueAt);
  expect(fresh.occurrenceId).not.toBe(old.occurrenceId);
  const current = await queueWithoutCatalog('replacement', [fresh]);
  await query("UPDATE agent_runs SET status='running' WHERE id='replacement'");
  expect(await send(current, old, 'revised.md')).toMatch(/Error/);
  expect(await send(current, fresh, 'revised.md')).toContain('delivered its local path');
  await setup('renamed', { id: edited.id, prompt: edited.prompt });
  const renamed = (await read()).find(e => e.id === original.id)!;
  expect(await pendingMuseEntries(user, [renamed], clock)).toEqual([]);
  expect((await read()).find(e => e.id === original.id)?.lastRun).toBe(clock.toISOString());
  expect((await list()).split('\n').find(l => l.includes('renamed'))).toContain('Muse cycle running, local file path delivered');
  expect((await sent()).filter(m => m.body.includes(fresh.occurrenceId))).toHaveLength(1);
  await query("UPDATE agent_runs SET status='done' WHERE id='replacement'");
});

it('repairs a legacy occurrence without treating an old file URL as delivery or consuming a new revision', async () => {
  await setup('legacy');
  const entry = (await read()).find(e => e.name === 'legacy')!;
  const [slot] = museOccurrences(user, [entry], clock, 'legacy-run');
  const old: MuseReceipt = { ...slot, occurrenceId: occurrenceKey(user, profile.appId, slot),
    file: { state: 'sent', attempts: 1, path: 'legacy.md', digest: 'fixture', messageId: 'old-link' } };
  await queueWithoutCatalog('legacy-run', [old]);
  await query("UPDATE agent_runs SET status='done' WHERE id='legacy-run'");
  const revised = { ...entry, prompt: 'New task at the same time' };
  expect(await pendingMuseEntries(user, [revised], clock)).toEqual([revised]);
  expect((await read()).find(e => e.id === entry.id)?.lastRun).toBe('');
  expect(await pendingMuseEntries(user, [entry], clock)).toEqual([]);
  expect((await list()).split('\n').find(l => l.includes('legacy'))).toContain('Muse cycle done, delivery unverified');
  expect(await pendingFileRetries(user)).not.toContain(old.occurrenceId);
});
