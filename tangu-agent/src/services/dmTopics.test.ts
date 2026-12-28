/** 私聊自动话题(services/dmTopics.ts):只给没分的消息写、手动改过的后台不动、读写只认本会话、坏回答不写。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE chat_messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp BIGINT, origin TEXT)`);
  h.db.exec(`CREATE TABLE global_settings ("key" TEXT PRIMARY KEY, value TEXT)`);
  h.db.exec(`CREATE TABLE dm_message_topics (message_id VARCHAR(36) PRIMARY KEY, session_id VARCHAR(36) NOT NULL, topic VARCHAR(80) NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE, updated_at BIGINT NOT NULL)`);
  // 改名 / 挪段在同一事务里顺带改话题记忆(services/dmTopicMemory.ts)
  h.db.exec(`CREATE TABLE dm_topic_memory (session_id VARCHAR(36) NOT NULL, topic VARCHAR(80) NOT NULL, summary TEXT NOT NULL, through_ts BIGINT, first_ts BIGINT NOT NULL, fingerprint VARCHAR(64), updated_at BIGINT NOT NULL, PRIMARY KEY (session_id, topic))`);
  return {
    messageTimeOrder: (dir: string) => `timestamp ${dir}, rowid ${dir}`,
    query: async (sql: string, params: any[] = []) => { const st = h.db.prepare(sql); return st.reader ? st.all(...params.map((p) => (typeof p === 'boolean' ? Number(p) : p))) : (st.run(...params.map((p) => (typeof p === 'boolean' ? Number(p) : p))), []); },
  };
});

vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ host: { transactionSync: (fn: any) => h.db.transaction(() => fn((sql: string, p: any[] = []) => {
    const st = h.db.prepare(sql); const c = p.map((x) => (typeof x === 'boolean' ? Number(x) : x));
    return st.reader ? st.all(...c) : (st.run(...c), []);
  }))() } }),
}));

import { applyDmTopics, cleanTopic, dmTopicInput, isAgentDmConfig, listDmTopics, moveDmMessages, renameDmTopic } from './dmTopics.js';

const msg = (id: string, role: string, content: string, ts: number, sid = 's', origin: string | null = null) =>
  h.db.prepare(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, origin) VALUES (?, ?, ?, ?, ?, ?)`).run(id, sid, role, content, ts, origin);

beforeEach(() => {
  h.db.exec('DELETE FROM chat_messages; DELETE FROM dm_message_topics; DELETE FROM global_settings');
  h.db.prepare(`INSERT INTO global_settings ("key", value) VALUES ('dm_topics_since', '1')`).run();
  msg('u1', 'user', '帮我把上周的报销整理成表', 1);
  msg('a1', 'model', '好，我来整理。', 2);
  msg('r1', 'user', '<child_sessions_update>…', 3);
  msg('u2', 'user', '明天组会带什么？', 4);
  msg('a2', 'model', '带电脑就行。', 5);
  msg('x1', 'user', '别的会话', 6, 'other');
});

describe('isAgentDmConfig', () => {
  it('Agent 私聊是,外部引擎私聊和普通会话不是', () => {
    expect(isAgentDmConfig({ soloAgentSlug: 'aria' })).toBe(true);
    expect(isAgentDmConfig(JSON.stringify({ soloAgentSlug: 'aria' }))).toBe(true);
    expect(isAgentDmConfig({ soloAgentSlug: 'aria', soloEngineId: 'codex' })).toBe(false);
    expect(isAgentDmConfig({})).toBe(false);
    expect(isAgentDmConfig('not json')).toBe(false);
  });
});

describe('打标', () => {
  it('只编号用户说的话(机器行不算),只看本会话', async () => {
    const inp = await dmTopicInput('s', ['周报']);
    expect(inp!.ids).toEqual(['u1', 'u2']);
    expect(inp!.block).toContain('1. 帮我把上周的报销整理成表');
    expect(inp!.block).toContain('- 周报');
    expect(inp!.block).not.toContain('child_sessions_update');
  });
  it('用户消息和它后面的回答一起归话题', async () => {
    const inp = await dmTopicInput('s');
    const n = await applyDmTopics('s', inp!.ids, [{ n: 1, topic: '上周报销' }, { n: 2, topic: '组会' }]);
    expect(n).toBe(4);
    const rows = Object.fromEntries((await listDmTopics('s')).map((r) => [r.messageId, r.topic]));
    expect(rows).toEqual({ u1: '上周报销', a1: '上周报销', u2: '组会', a2: '组会' });
    expect(await dmTopicInput('s')).toBeNull(); // 都分过了:下次不再问
  });
  it('坏回答不写:越界编号、空名、不是数组、布尔编号、对象名字', async () => {
    expect(await applyDmTopics('s', ['u1', 'u2'], 'nope')).toBe(0);
    expect(await applyDmTopics('s', ['u1', 'u2'], [{ n: 9, topic: 'x' }, { n: 1, topic: '  ' }, { n: 0, topic: 'y' }])).toBe(0);
    expect(await applyDmTopics('s', ['u1', 'u2'], [{ n: true, topic: 'x' }, { n: 1, topic: { toString() { throw new Error('boom'); } } }])).toBe(0);
    expect(await listDmTopics('s')).toEqual([]);
  });
  it('后台永远盖不掉手动挪过的段', async () => {
    await moveDmMessages('s', ['u1', 'a1'], '报销');
    await applyDmTopics('s', ['u1', 'u2'], [{ n: 1, topic: '别的名字' }, { n: 2, topic: '组会' }]);
    const rows = await listDmTopics('s');
    expect(rows.find((r) => r.messageId === 'u1')).toMatchObject({ topic: '报销', manual: true });
    expect(rows.find((r) => r.messageId === 'u2')).toMatchObject({ topic: '组会', manual: false });
  });
});

describe('不回填 / 不跟主动消息 / 读不到当不知道', () => {
  it('功能开始以前的消息不分', async () => {
    h.db.prepare(`UPDATE global_settings SET value = '4' WHERE "key" = 'dm_topics_since'`).run();
    expect((await dmTopicInput('s'))!.ids).toEqual(['u2']);
  });
  it('开始时刻以前的消息(连同它的回答)一条都不写,哪怕判官给了编号', async () => {
    h.db.prepare(`UPDATE global_settings SET value = '2' WHERE "key" = 'dm_topics_since'`).run();
    expect(await applyDmTopics('s', ['u1'], [{ n: 1, topic: '报销' }])).toBe(0);
    expect(await listDmTopics('s')).toEqual([]);
  });
  it('挪段不改别的会话留下的行', async () => {
    h.db.prepare(`INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES ('u2', 'other', '别人的', 1, 1)`).run();
    expect(await moveDmMessages('s', ['u2'], '组会')).toBe(0);
    expect(h.db.prepare(`SELECT topic FROM dm_message_topics WHERE message_id = 'u2'`).get().topic).toBe('别人的');
  });
  it('读不到开始时刻 = 这次不分', async () => {
    h.db.exec('DELETE FROM global_settings');
    expect(await dmTopicInput('s')).toBeNull();
  });
  it('答完之后来的主动消息不跟着这句话的话题', async () => {
    msg('p1', 'model', '提醒:报销截止', 6, 's', 'proactive');
    await applyDmTopics('s', ['u1', 'u2'], [{ n: 1, topic: '报销' }, { n: 2, topic: '组会' }]);
    expect((await listDmTopics('s')).some((r) => r.messageId === 'p1')).toBe(false);
  });
  it('已删消息的话题名不再给判官看', async () => {
    await applyDmTopics('s', ['u1', 'u2'], [{ n: 1, topic: '敏感的事' }]);
    h.db.exec(`DELETE FROM chat_messages WHERE id IN ('u1', 'a1')`);
    expect((await dmTopicInput('s'))!.block).not.toContain('敏感的事');
  });
  it('已经都分过时写入条数是 0', async () => {
    await moveDmMessages('s', ['u1', 'a1'], '报销');
    expect(await applyDmTopics('s', ['u1'], [{ n: 1, topic: '别的' }])).toBe(0);
  });
});

describe('改名 / 挪段', () => {
  it('改名改整个话题并标 manual', async () => {
    await applyDmTopics('s', ['u1', 'u2'], [{ n: 1, topic: '报销' }, { n: 2, topic: '报销' }]);
    expect(await renameDmTopic('s', '报销', '上周报销')).toBe(4);
    expect((await listDmTopics('s')).every((r) => r.topic === '上周报销' && r.manual)).toBe(true);
  });
  it('判官跑着时用户改了名:回来的旧名不在新消息上复活,新名和新话题照写', async () => {
    await applyDmTopics('s', ['u1'], [{ n: 1, topic: '报销' }]);
    msg('u3', 'user', '报销再加一笔', 7);
    msg('a3', 'model', '加上了。', 8);
    msg('u4', 'user', '周末去哪', 9);
    const inp = await dmTopicInput('s');
    expect(inp!.known).toEqual(['报销']);
    await renameDmTopic('s', '报销', '上周报销'); // 判官还没回来,用户改名
    const n = await applyDmTopics('s', inp!.ids, [{ n: 1, topic: '组会' }, { n: 2, topic: '报销' }, { n: 3, topic: '周末' }], 10, inp!.known);
    const rows = Object.fromEntries((await listDmTopics('s')).map((r) => [r.messageId, r.topic]));
    expect(rows.u3).toBeUndefined(); // 留着没分,下次判官看到的是「上周报销」
    expect(rows.a3).toBeUndefined();
    expect(rows.u4).toBe('周末');
    expect(rows.u2).toBe('组会');
    expect(n).toBe(3);
    expect(Object.values(rows)).not.toContain('报销');
    expect((await dmTopicInput('s'))!.block).toContain('- 上周报销');
  });
  it('判官跑着时这个话题的消息全删了:旧名不借孤儿行复活', async () => {
    await applyDmTopics('s', ['u1'], [{ n: 1, topic: '报销' }]);
    const inp = await dmTopicInput('s');
    h.db.exec(`DELETE FROM chat_messages WHERE id IN ('u1', 'a1')`); // 话题行还在,消息没了
    expect(await applyDmTopics('s', inp!.ids, [{ n: 1, topic: '报销' }], 10, inp!.known)).toBe(0);
  });
  it('旧名还在(没改名)照常沿用', async () => {
    await applyDmTopics('s', ['u1'], [{ n: 1, topic: '报销' }]);
    const inp = await dmTopicInput('s');
    expect(await applyDmTopics('s', inp!.ids, [{ n: 1, topic: '报销' }], 10, inp!.known)).toBe(2);
  });
  it('改名按存的原样找;找不到 = 0', async () => {
    await moveDmMessages('s', ['u1'], '报销');
    expect(await renameDmTopic('s', '不存在', '新名')).toBe(0);
  });
  it('挪段超过上限整个拒', async () => {
    await expect(moveDmMessages('s', Array.from({ length: 501 }, (_, i) => 'm' + i), '组会')).rejects.toThrow();
  });
  it('挪段只认本会话的消息', async () => {
    expect(await moveDmMessages('s', ['u2', 'x1', 'nope'], '组会')).toBe(1);
    expect((await listDmTopics('s')).map((r) => r.messageId)).toEqual(['u2']);
  });
  it('空名字拒绝', async () => {
    await expect(moveDmMessages('s', ['u1'], ' ')).rejects.toThrow();
    await expect(renameDmTopic('s', 'a', '')).rejects.toThrow();
    expect(cleanTopic('「组会」')).toBe('组会');
    expect(cleanTopic('NOTHING')).toBe('');
  });
});
