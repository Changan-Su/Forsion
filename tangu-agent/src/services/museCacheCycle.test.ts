/** 真调度、Agent 循环、SQLite 记账，仅替换模型接缝，快进时钟。 */
import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { buildOpenAiCompatPayload } from '../llm/openaiCompat.js';
import { createTanguProfile } from '../profiles/index.js';
import { configureTangu } from '../seams/runtime.js';
import { __museAliveBeatForTests, __museTickForTests, museStatus, museRuntimeLog, stopMuseSupervisor, tokensInWindow } from './muse.js';
import { setMuseSleep } from './museState.js';
import { saveSpecialAgentsConfig } from './specialAgentsConfig.js';

it('a cache refresh goes through Muse gates, shares the last real prefix and budget, and never creates a run or message', async () => {
  const home = mkdtempSync(join(tmpdir(), 'muse-cache-cycle-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_USER_ID', 'local');
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 't', userId: 'local' });
  const main: any[] = [];
  const refresh: any[] = [];
  const owner = 'a'.repeat(64);
  const brain = {
    amadeus: { accountNamespace: () => owner },
    llm: {
      resolveModelAndKey: async () => ({ model: { id: 'm', provider: 'test', name: 'test' }, apiKey: 'mock', baseUrl: 'https://example.invalid', apiModelId: 'm' }),
      buildProviderPayload: async (opts: any) => buildOpenAiCompatPayload(opts),
      streamProviderCompletion: async ({ payload, onToken }: any) => {
        if (onToken && payload.max_tokens !== 8) main.push(structuredClone(payload));
        if (payload.max_tokens === 8) refresh.push(structuredClone(payload));
        onToken?.('Nothing to report.');
        return { content: 'Nothing to report.', reasoning: '', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 1000, cached_tokens: 900, completion_tokens: 2 } };
      },
    },
    models: { hasDirectModel: () => true },
    users: { getUserById: async () => ({ id: 'local', username: 'local' }) },
    memory: { getMemory: async () => ({ content: '' }) },
  };
  const billing = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  try {
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    configureTangu({ host, brain: brain as any, billing: billing as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await runMigration();
    saveSpecialAgentsConfig({ muse: { enabled: true, modelId: 'm', cacheKeepalive: true, activeHours: null } });
    await __museTickForTests();
    await vi.waitFor(() => expect(db.prepare('SELECT status FROM agent_runs').all()).toEqual([{ status: 'done' }]), { timeout: 6000 });
    await __museTickForTests();
    const before = await museStatus();
    const budget = await tokensInWindow('local', 5);
    const rows = () => db.prepare('SELECT (SELECT count(*) FROM agent_runs) runs, (SELECT count(*) FROM chat_messages) messages').get();
    const counts = rows();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let sec = 5; sec <= 1200; sec += 5) __museAliveBeatForTests(now + sec * 1000);
    vi.setSystemTime(now + 1200_000);
    await setMuseSleep({ setAt: Date.now(), minuteLines: 0, until: Date.now() + 60_000, reason: 'test' });
    await __museTickForTests();
    expect(refresh).toHaveLength(0);
    await setMuseSleep(null);
    saveSpecialAgentsConfig({ muse: { maxTokensPerWindow: 1 } });
    await __museTickForTests();
    expect(refresh).toHaveLength(0);
    saveSpecialAgentsConfig({ muse: { maxTokensPerWindow: 1_000_000 } });
    await __museTickForTests();
    await vi.waitFor(() => expect(refresh).toHaveLength(1));
    expect(refresh[0].tools).toEqual(main[0].tools);
    expect(refresh[0].messages).toHaveLength(2);
    expect(refresh[0].messages[0].role).toBe('system');
    const head = refresh[0].messages[0].content;
    expect(head.length).toBeGreaterThan(0);
    expect(head.length).toBeLessThan(main[0].messages[0].content.length);
    expect(main[0].messages[0].content.startsWith(head)).toBe(true);
    expect(refresh[0].messages.at(-1).content).toContain('Reply OK');
    expect(rows()).toEqual(counts);
    expect(await museStatus()).toMatchObject({ lastCycleAt: before.lastCycleAt, restartsThisWindow: before.restartsThisWindow });
    await vi.waitFor(async () => expect(await tokensInWindow('local', 5)).toEqual({ billable: budget.billable + 102, gross: budget.gross + 1000 }));
    const log = await museRuntimeLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      model: 'm', status: 'done', trigger: expect.stringMatching(/^(heartbeat|schedule)$/),
      settings: { heartbeatMinutes: 120, cacheKeepalive: true, cacheKeepaliveMinutes: 20 },
      run: { input: 1000, output: 2, reportedInput: 1000, cached: 900, calls: 1 },
      keepalive: { input: 1000, output: 2, reportedInput: 1000, cached: 900, calls: 1 },
    });
    expect(JSON.stringify(log)).not.toContain(head);
    const stored = db.prepare('SELECT input FROM agent_runs').get() as { input: string };
    expect(JSON.parse(stored.input).museOwner).toBe(owner);
    expect(JSON.stringify({ log, main, refresh })).not.toContain(owner);
    await vi.waitFor(() => {
      const ledger = db.prepare("SELECT field, SUM(n) AS n FROM telemetry_ledger WHERE event = 'daily_muse' GROUP BY field").all() as any[];
      expect(Object.fromEntries(ledger.map(x => [x.field, x.n]))).toMatchObject({
        runCalls: 1, runInputTokens: 1000, runOutputTokens: 2, runReportedInputTokens: 1000, runCachedTokens: 900,
        keepaliveCalls: 1, keepaliveInputTokens: 1000, keepaliveOutputTokens: 2, keepaliveReportedInputTokens: 1000, keepaliveCachedTokens: 900,
      });
    });
  } finally {
    stopMuseSupervisor();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 15_000);
