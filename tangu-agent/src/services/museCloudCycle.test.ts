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
import { __museAliveBeatForTests, __museTickForTests, museStatus, stopMuseSupervisor, seedLoadoutReviewOnce, tokensInWindow } from './muse.js';
import { setMuseSleep } from './museState.js';
import { fixedStillAllowed } from './museHeartbeat.js';
import { cloudProposal, confirmedCloudPatch, ProposalChanged } from './museCloudProposal.js';
import { updateMuseConfig, applySpecialAgentEnableMigration, loadSpecialAgentsConfig, saveSpecialAgentsConfig } from './specialAgentsConfig.js';

import { heartbeatLease } from '../core/heartbeatContext.js';
it('uses separate leases for real Muse runs and keepalives, without storing them', async () => {
  const home = mkdtempSync(join(tmpdir(), 'muse-cache-cycle-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_USER_ID', 'local');
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 't', userId: 'local' });
  const main: any[] = [];
  const refresh: any[] = [];
  const owner = 'a'.repeat(64);
  const starts:string[]=[],finishes:boolean[]=[],leases:string[]=[];
  const brain = {
    cloud:{accountBinding:()=>owner, request:async({path,body}:any)=>{
      const advice={newAccounts:true,minutes:60,cacheMinutes:20,active:true,binding:'mock-binding',version:2,reason:'steady'};
      if(path.endsWith('/finish'))finishes.push(body.completed);
      if(path.endsWith('/start'))starts.push(body.kind);
      return {status:200,json:{...advice,cycle:'cycle-'+body.kind}};
    }},
    amadeus: { accountNamespace: () => owner },
    llm: {
      resolveModelAndKey: async () => ({ model: { id: 'm', provider: 'test', name: 'test' }, apiKey: 'mock', baseUrl: 'https://example.invalid', apiModelId: 'm' }),
      buildProviderPayload: async (opts: any) => buildOpenAiCompatPayload(opts),
      streamProviderCompletion: async ({ payload, onToken }: any) => {
        if(onToken)leases.push(heartbeatLease()?.cycle??'missing');
        if (onToken && payload.max_tokens !== 8) main.push(structuredClone(payload));
        if (payload.max_tokens === 8) refresh.push(structuredClone(payload));
        onToken?.('Nothing to report.');
        return { content: 'Nothing to report.', reasoning: '', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 1000, cached_tokens: 900, completion_tokens: 2 } };
      },
    },
    models: { hasDirectModel: () => false },
    users: { getUserById: async () => ({ id: 'local', username: 'local' }) },
    memory: { getMemory: async () => ({ content: '' }) },
  };
  const billing = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  try {
    db.exec(toSqliteDDL(STANDALONE_SCHEMA));
    configureTangu({ host, brain: brain as any, billing: billing as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
    await runMigration();
    // 播种在两天后:下面把时钟拨快 20 分钟,可能跨过本地零点。播种在明天的话那时它就到期,
    // Muse 会起正式周期,不发保活。
    await seedLoadoutReviewOnce(new Date(Date.now() + 2 * 86_400_000));
    expect(applySpecialAgentEnableMigration().muse.heartbeatFirstRun).toBe(true);
    saveSpecialAgentsConfig({ muse: { enabled: true, modelId: 'm',activeHours: null } });
    expect(fixedStillAllowed(120)).toBe(true);
    await __museTickForTests();
    expect(fixedStillAllowed(120)).toBe(false);
    expect(loadSpecialAgentsConfig().muse).toMatchObject({heartbeatMode:'cloud',cacheMode:'cloud',heartbeatMinutes:120});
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
    expect(starts).toEqual(['heartbeat','cache']);
    await vi.waitFor(()=>expect(finishes).toEqual([true,true]));
    expect(leases).toEqual(['cycle-heartbeat','cycle-cache']);
    const input=JSON.stringify(db.prepare('SELECT input FROM agent_runs').all());
    expect(input).not.toContain('cycle-heartbeat');
    expect(input).not.toContain('mock-binding');
    const fixed=saveSpecialAgentsConfig({muse:{heartbeatMinutes:90}});
    expect(fixed.muse.heartbeatMode).toBe('fixed');
    expect((await museStatus()).heartbeatMinutes).toBe(90);
    const off=saveSpecialAgentsConfig({muse:{heartbeatMinutes:0}});
    expect(off.muse.heartbeatMode).toBe('off');
    expect(off.muse.heartbeatFixedMinutes).toBe(90);
    expect(saveSpecialAgentsConfig({muse:{heartbeatMode:'fixed'}}).muse.heartbeatMinutes).toBe(90);
    const proposal = cloudProposal(loadSpecialAgentsConfig().muse, 'aria', { heartbeat_mode: 'cloud', cache_mode: 'cloud' });
    expect(proposal.payload).toBeDefined();
    const confirm = () => updateMuseConfig(cur => confirmedCloudPatch(cur, proposal.payload!));
    confirm();
    const applied = loadSpecialAgentsConfig().muse;
    expect(applied).toMatchObject({ heartbeatOwner: owner, heartbeatMode: 'cloud', heartbeatMinutes: 90, cacheMode: 'cloud' });
    expect(applied).not.toHaveProperty('cloudProposal');
    expect(confirm).toThrow(ProposalChanged);
  } finally {
    stopMuseSupervisor();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 15_000);
