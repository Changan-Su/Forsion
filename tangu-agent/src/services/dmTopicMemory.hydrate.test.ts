/** 私聊话题记忆接进回放(hydrateHistory)的整条路:真 SQLite(迁移建表)+ 真线性检查点 + 真整理,摘要模型是桩。
 *  钉住:能用时话题段整段替换线性摘要、不放早先话题的原文;关掉就是老样子;run 内压缩前换回线性摘要;
 *  窗口没挪时前缀字节不变,换话题只变当前话题那一段。 */
import { summaryReply } from '../../test/summaryReply.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { checkpointRowsOutsideWindow, hydrateHistory, swapTopicSegmentForLinear } from './agentLoop.js';
import { __resetDmTopicMemoryForTests, organizeDmTopicMemory } from './dmTopicMemory.js';
import { DEFAULT_COMPACTION_SETTINGS } from './compactionSettings.js';

const TS = 1_795_000_000_000;
let home: string;
const S = DEFAULT_COMPACTION_SETTINGS;

/** 摘要桩:话题记忆的转写里能认出话题(focus 行),线性摘要就写「线性」 */
function fakeSummary(system: string, transcript: string): string {
  const topic = /The topic is: (.+)/.exec(system)?.[1];
  if (topic) return `<context_summary>${topic} 的记忆:${(transcript.match(/细节-\w+/g) || []).join(' ')}\n- 其余要点</context_summary>`;
  return summaryReply('线性摘要(揉在一起)');
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-dmtopic-'));
  process.env.TANGU_HOME = home;
  __resetDmTopicMemoryForTests();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: [] }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
        streamProviderCompletion: async ({ payload }: any) => ({
          content: fakeSummary(String(payload.messages[0].content), String(payload.messages[1].content)),
          toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop',
        }),
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) }, models: { hasDirectModel: () => false },
    } as any,
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} } as any,
  });
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES ('S', 'u1', 'tangu', 'S', 'm1', 'user', ?)`,
    [JSON.stringify({ soloAgentSlug: 'aria' })]);
  // 露营 10 对(0–19)、报销 10 对(20–39)、旅行 15 对(40–69):窗口外是露营全部 + 报销前一半
  let i = 0;
  for (const [topic, n] of [['露营', 10], ['报销', 10], ['旅行', 15]] as const) {
    for (let k = 0; k < n; k++, i++) {
      const ts = TS + i * 1000;
      await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, 'S', 'user', ?, ?)`, [`u${i}`, `${topic}问题 ${k} 细节-${topic === '露营' ? 'CAMP' : topic === '报销' ? 'FEE' : 'TRIP'}${k}`, ts]);
      await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, 'S', 'model', ?, ?)`, [`a${i}`, `${topic}回答 ${k}`, ts + 1]);
      for (const id of [`u${i}`, `a${i}`]) await query(`INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, 'S', ?, FALSE, 1)`, [id, topic]);
    }
  }
});
afterEach(() => { delete process.env.TANGU_HOME; rmSync(home, { recursive: true, force: true }); });

const text = (msgs: any[]) => msgs.map((m) => String(m.content)).join('\n');

describe('私聊话题记忆 × hydrateHistory', () => {
  it('整理好以后:目录 + 当前话题的记忆整段替换线性摘要,早先话题的原文不回放;关掉 = 老样子', async () => {
    await checkpointRowsOutsideWindow('S', 'm', 'tangu', S, 'off');
    const org = await organizeDmTopicMemory('S', 'm', 'tangu', S, 'off');
    expect(org.organized).toEqual(['露营', '报销']);

    const off = await hydrateHistory('S', 'none');
    expect(String(off.messages[0].content)).toContain('线性摘要');
    expect(off.topicReplay).toBeUndefined();

    const on = await hydrateHistory('S', 'none', undefined, undefined, undefined, true, undefined, undefined, true);
    expect(on.topicReplay?.mode).toBe('topic');
    expect(on.topicReplay?.currentTopic).toBe('旅行'); // 最后一条打过标的消息在旅行;旅行还在窗口里,没有记忆段
    expect(on.topicReplay?.segment).toHaveLength(1);
    expect(String(on.messages[0].content)).toMatch(/organized by topic[\s\S]*1\. 露营[\s\S]*2\. 报销/);
    expect(text(on.messages)).not.toContain('线性摘要'); // 不并存
    expect(text(on.messages)).not.toContain('露营问题'); // 早先话题的原文不回放
    expect(on.checkpointThrough).toEqual(off.checkpointThrough); // 丢哪些行仍由线性检查点定
    expect(on.messages.length).toBe(off.messages.length);

    // run 内压缩前换回线性摘要
    const candidate = on.messages.slice();
    swapTopicSegmentForLinear(candidate, on.topicReplay);
    expect(String(candidate[0].content)).toContain('线性摘要');
    expect(candidate.length).toBe(off.messages.length);
  });

  it('回到早先的话题:当前话题那段换成它的记忆,目录(前缀)字节不变', async () => {
    await checkpointRowsOutsideWindow('S', 'm', 'tangu', S, 'off');
    await organizeDmTopicMemory('S', 'm', 'tangu', S, 'off');
    const before = await hydrateHistory('S', 'none', undefined, undefined, undefined, true, undefined, undefined, true);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES ('back', 'S', 'user', '回到露营的事', ?)`, [TS + 999_000]);
    await query(`INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES ('back', 'S', '露营', FALSE, 1)`);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES ('now', 'S', 'user', '帐篷定的哪个?', ?)`, [TS + 999_500]);
    const after = await hydrateHistory('S', 'none', undefined, 'now', undefined, true, undefined, undefined, true);
    expect(after.topicReplay?.currentTopic).toBe('露营');
    expect(after.messages[0].content).toBe(before.messages[0].content);
    expect(String(after.messages[1].content)).toMatch(/Memory of the current topic: 露营[\s\S]*细节-CAMP0/);
    expect(after.currentUserIndex).toBe(after.messages.findIndex((m) => m.content === '帐篷定的哪个?'));
  });

  it('还没整理(或读不到)→ 这一轮整段走老路', async () => {
    await checkpointRowsOutsideWindow('S', 'm', 'tangu', S, 'off');
    const r = await hydrateHistory('S', 'none', undefined, undefined, undefined, true, undefined, undefined, true);
    expect(r.topicReplay).toMatchObject({ mode: 'linear', reason: 'topic not organized' });
    expect(String(r.messages[0].content)).toContain('线性摘要');
  });
});
