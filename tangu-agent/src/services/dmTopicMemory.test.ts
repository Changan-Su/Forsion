/** 私聊话题记忆(services/dmTopicMemory.ts;规矩 docs/ToBeImproved/私聊聊天化方案_2026-12-18/instrument/话题记忆规矩.md):
 *  读失败退回老路、改名时记忆跟着走、并名 / 挪段 / 删消息标过期、manual 行不动、检查点没前进时前缀字节不变。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ db: null as any, cp: null as any, failMemoryRead: false, summarize: null as any }));
const run = (sql: string, params: any[] = []) => {
  const st = h.db.prepare(sql);
  const p = params.map((x) => (typeof x === 'boolean' ? Number(x) : x));
  return st.reader ? st.all(...p) : (st.run(...p), []);
};
vi.mock('../core/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  h.db = new Database(':memory:');
  h.db.exec(`CREATE TABLE chat_messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp BIGINT, origin TEXT,
    tool_calls TEXT, tool_results TEXT, history_version INTEGER NOT NULL DEFAULT 0)`);
  h.db.exec(`CREATE TABLE global_settings ("key" TEXT PRIMARY KEY, value TEXT)`);
  h.db.exec(`CREATE TABLE dm_message_topics (message_id VARCHAR(36) PRIMARY KEY, session_id VARCHAR(36) NOT NULL, topic VARCHAR(80) NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE, updated_at BIGINT NOT NULL)`);
  h.db.exec(`CREATE TABLE dm_topic_memory (session_id VARCHAR(36) NOT NULL, topic VARCHAR(80) NOT NULL, summary TEXT NOT NULL, through_ts BIGINT,
    first_ts BIGINT NOT NULL, fingerprint VARCHAR(64), row_ids TEXT, updated_at BIGINT NOT NULL, PRIMARY KEY (session_id, topic))`);
  return {
    getDbType: () => 'sqlite',
    messageTimeOrder: (dir: string) => `timestamp ${dir}, rowid ${dir}`,
    query: async (sql: string, params: any[] = []) => {
      if (h.failMemoryRead && /FROM dm_topic_memory WHERE session_id = \?$/.test(sql.trim())) throw new Error('disk I/O error');
      return run(sql, params);
    },
  };
});
vi.mock('../seams/runtime.js', () => ({
  deps: () => ({ host: { transactionSync: (fn: any) => h.db.transaction(() => fn(run))() } }),
}));
vi.mock('./compaction.js', () => ({
  getLatestSummary: async () => h.cp,
  summarizeTopicRows: (...a: any[]) => h.summarize(...a),
  // 与 compaction.rowCoverage 逐字同一口径(有锚点:严格早于边界 / 锚点本身 / 记在 throughPeerIds 的同毫秒邻行;无锚点:<=)
  rowCoverage: (row: any, cp: any) => {
    if (!cp || !(cp.throughTimestamp > 0)) return 'uncovered';
    if (cp.throughMessageId && row.id === cp.throughMessageId) return cp.throughToolCallId ? 'partial' : 'covered';
    const ts = Number(row.timestamp);
    if (!Number.isFinite(ts) || ts <= 0) return 'uncovered';
    if (cp.throughMessageId) {
      if (ts < cp.throughTimestamp) return 'covered';
      return ts === cp.throughTimestamp && !!cp.throughPeerIds?.includes(row.id) ? 'covered' : 'uncovered';
    }
    return ts <= cp.throughTimestamp ? 'covered' : 'uncovered';
  },
}));

import { __resetDmTopicMemoryForTests, listDmTopicMemory, organizeDmTopicMemory, planDmTopicReplay, staleAllDmTopicMemory } from './dmTopicMemory.js';
import { moveDmMessages, renameDmTopic } from './dmTopics.js';
import { DEFAULT_COMPACTION_SETTINGS } from './compactionSettings.js';

const S = DEFAULT_COMPACTION_SETTINGS;
const msg = (id: string, role: string, content: string, ts: number) =>
  run(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, 's', ?, ?, ?)`, [id, role, content, ts]);
const tag = (id: string, topic: string, manual = false) =>
  run(`INSERT INTO dm_message_topics (message_id, session_id, topic, manual, updated_at) VALUES (?, 's', ?, ?, 1)`, [id, topic, manual ? 1 : 0]);
/** 一对问答,打上话题 */
const pair = (n: number, topic: string | null, ts: number) => {
  msg(`u${n}`, 'user', `问题 ${n}`, ts); msg(`a${n}`, 'model', `回答 ${n}`, ts + 1);
  if (topic) { tag(`u${n}`, topic); tag(`a${n}`, topic); }
};
const organize = () => organizeDmTopicMemory('s', 'm', 'tangu', S, 'off');

beforeEach(() => {
  h.db.exec('DELETE FROM chat_messages; DELETE FROM dm_message_topics; DELETE FROM dm_topic_memory');
  h.failMemoryRead = false;
  __resetDmTopicMemoryForTests();
  h.summarize = vi.fn(async (_sid: string, rows: any[], prev: string | null, ctx: any) => ({
    summary: `${ctx.topic} 一句话\n- 要点 ${rows.map((r) => r.id).join(',')}${prev ? ` | 接着 ${prev.split('\n')[1]}` : ''}`, calls: 1 }));
  // 露营(1–2)、报销(3)、露营(4)在窗口外;旅行(5)在窗口里
  pair(1, '露营', 100); pair(2, '露营', 110); pair(3, '报销', 120); pair(4, '露营', 130); pair(5, '旅行', 200);
  h.cp = { id: 'cp1', summary: '线性摘要', throughTimestamp: 131, throughMessageId: 'a4' };
});

describe('organizeDmTopicMemory', () => {
  it('窗口外的话题各整理一份,按第一次出现排;manual 行和打标一行都不动', async () => {
    tag('x', '不存在的消息', true); // 孤立的 manual 行照样留着
    const before = h.db.prepare('SELECT * FROM dm_message_topics ORDER BY message_id').all();
    const r = await organize();
    expect(r.organized).toEqual(['露营', '报销']);
    const mem = await listDmTopicMemory('s');
    expect(mem.find((m) => m.topic === '露营')!.summary).toContain('u1,a1,u2,a2,u4,a4');
    expect(mem.find((m) => m.topic === '露营')!.throughTs).toBe(131);
    expect(h.db.prepare('SELECT * FROM dm_message_topics ORDER BY message_id').all()).toEqual(before);
  });

  it('检查点没前进就不整理(不多花钱、不动前缀);前进了只增量整理新进来的行', async () => {
    await organize();
    expect((await organize()).skipped).toBe('checkpoint unchanged');
    expect(h.summarize).toHaveBeenCalledTimes(2);
    pair(6, '露营', 140);
    h.cp = { ...h.cp, id: 'cp2', throughTimestamp: 141, throughMessageId: 'a6' };
    const r = await organize();
    expect(r.organized).toEqual(['露营']);
    const call = h.summarize.mock.calls[2];
    expect(call[1].map((x: any) => x.id)).toEqual(['u6', 'a6']);
    expect(call[2]).toContain('露营 一句话');
  });

  it('关掉开关 = 原来的行为:不整理', async () => {
    expect((await organizeDmTopicMemory('s', 'm', 'tangu', { ...S, topicMemory: false }, 'off')).skipped).toBe('off');
    expect(h.summarize).not.toHaveBeenCalled();
  });

  it('读不到记忆表 = 不知道:不整理、不写', async () => {
    h.failMemoryRead = true;
    expect((await organize()).skipped).toBe('failed');
    expect(h.summarize).not.toHaveBeenCalled();
    h.failMemoryRead = false;
    expect(await listDmTopicMemory('s')).toEqual([]);
  });

  it('窗口外没分话题的行只进线性摘要,不进任何话题的记忆', async () => {
    pair(7, null, 125);
    await organize();
    for (const m of await listDmTopicMemory('s')) expect(m.summary).not.toMatch(/u7|a7/);
  });
});

describe('planDmTopicReplay', () => {
  it('都整理过 → 目录(按第一次出现排)+ 当前话题的记忆;当前话题 = 这一轮之前最后一条打过标的消息', async () => {
    await organize();
    pair(8, '露营', 300); // 窗口里又回到露营
    msg('now', 'user', '那帐篷呢', 310);
    const p: any = await planDmTopicReplay('s', h.cp, 'now');
    expect(p.topics).toEqual(['露营', '报销']);
    expect(p.currentTopic).toBe('露营');
    expect(String(p.directory.content)).toMatch(/1\. 露营[\s\S]*2\. 报销/);
    expect(String(p.current.content)).toContain('Memory of the current topic: 露营');
    expect(String(p.directory.content)).not.toContain('u3,a3'); // 目录只有每个话题一句,不放别的话题的全文
  });

  it('当前话题还在窗口里(没有记忆)→ 只有目录', async () => {
    await organize();
    const p: any = await planDmTopicReplay('s', h.cp, undefined);
    expect(p.currentTopic).toBe('旅行');
    expect(p.current).toBeUndefined();
  });

  it('读失败 / 没整理过 / 窗口外有没分话题的行 / 行内切点 → 整段走老路', async () => {
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('topic not organized');
    await organize();
    h.failMemoryRead = true;
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toMatch(/^read failed/);
    h.failMemoryRead = false;
    expect((await planDmTopicReplay('s', { ...h.cp, throughToolCallId: 'c1' }) as any).reason).toBe('partial checkpoint');
    pair(7, null, 125);
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('untagged rows outside the window');
  });

  it('机器行(主动消息 / 回报 + 它引起的回复)不挡话题路,只注一句;不进任何话题的记忆(12-19 用户定 B)', async () => {
    run(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, origin) VALUES ('p1', 's', 'model', '早上好,今天有雨', 105, 'proactive')`);
    msg('r1', 'user', '<child_sessions_update>报告</child_sessions_update>', 115);
    msg('r1a', 'model', '子会话做完了', 116);
    await organize();
    for (const m of await listDmTopicMemory('s')) expect(m.summary).not.toMatch(/p1|r1/);
    const p: any = await planDmTopicReplay('s', h.cp);
    expect(p.reason).toBeUndefined();
    expect(p.topics).toEqual(['露营', '报销']);
    expect(String(p.directory.content)).toContain('3 earlier automated message(s)');
    // 机器行之后用户自己说的话没打标 → 仍走老路
    msg('r2', 'user', '那我们说回报销', 117);
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('untagged rows outside the window');
  });

  it('检查点没前进时,窗口里多了几轮,前缀(目录)字节不变;换话题只变当前话题那段', async () => {
    await organize();
    const a: any = await planDmTopicReplay('s', h.cp);
    pair(9, '旅行', 400); pair(10, '报销', 410);
    await organize();
    const b: any = await planDmTopicReplay('s', h.cp);
    expect(b.directory.content).toBe(a.directory.content);
    expect(b.currentTopic).toBe('报销');
    expect(String(b.current.content)).toContain('报销');
  });
});

describe('同毫秒邻行、窗口前缺口、在飞整理撞上用户改动(Codex 12-19)', () => {
  it('同毫秒的邻行还在窗口里时不算进记忆;检查点把它记成邻行后,整理会把它补进去,之前回放走老路', async () => {
    msg('peer', 'user', '同一毫秒的插话', 131); tag('peer', '露营');
    await organize();
    expect((await planDmTopicReplay('s', h.cp)) as any).toHaveProperty('directory'); // 邻行没覆盖:原样回放,记忆不含它也对
    h.cp = { ...h.cp, id: 'cp2', throughPeerIds: ['peer'] }; // 线性检查点把它吞了
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
    await organize();
    expect(h.summarize.mock.calls.at(-1)[1].map((x: any) => x.id)).toEqual(['peer']); // 增量补的正是它
    expect(await planDmTopicReplay('s', h.cp)).toHaveProperty('directory');
  });

  it('窗口第一行之前有没被检查点覆盖的行 → 走老路(不把缺口藏起来)', async () => {
    await organize();
    expect(await planDmTopicReplay('s', h.cp, undefined, 'u5')).toHaveProperty('directory');
    pair(9, '旅行', 150); // 检查点之后、窗口之前
    expect((await planDmTopicReplay('s', h.cp, undefined, 'u5') as any).reason).toBe('gap before the window');
  });

  it('整理在飞时用户挪了段:提交前复核到改动,不把刚标的过期写回有效', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = h.summarize;
    h.summarize = vi.fn(async (...a: any[]) => { await gate; return orig(...a); });
    const p = organize();
    await new Promise((r) => setTimeout(r, 5));
    await moveDmMessages('s', ['u5'], '旅行'); // 窗口里的一行,记忆本身不受影响,但用户改动在先
    release();
    expect((await p).organized).toEqual([]);
  });

  it('当前话题只看这一轮那条消息之前的行', async () => {
    await organize();
    msg('now', 'user', '那帐篷呢', 300);
    pair(11, '报销', 310); // 排在这一轮之后已经打标的行
    expect(((await planDmTopicReplay('s', h.cp, 'now')) as any).currentTopic).toBe('旅行');
  });
});

describe('用户改名 / 挪段 / 删消息', () => {
  it('改名:记忆跟着改名,同一事务,不留旧名孤儿;改名后照样能用', async () => {
    await organize();
    expect(await renameDmTopic('s', '露营', '周末露营')).toBe(6);
    const names = (await listDmTopicMemory('s')).map((m) => m.topic).sort();
    expect(names).toEqual(['周末露营', '报销']);
    const p: any = await planDmTopicReplay('s', h.cp);
    expect(p.topics).toEqual(['周末露营', '报销']);
  });

  it('改名改成已有的名字 = 并进去:只留一行、标过期,这一轮走老路,下一次合成一份重新整理(不拼接)', async () => {
    await organize();
    expect(await renameDmTopic('s', '报销', '露营')).toBe(2);
    const mem = await listDmTopicMemory('s');
    expect(mem.map((m) => m.topic)).toEqual(['露营']);
    expect(mem[0].throughTs).toBeNull();
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
    h.cp = { ...h.cp, id: 'cp2', throughTimestamp: 201, throughMessageId: 'a5' }; // 下一次窗口挪动(旅行也挪出窗口)
    await organize();
    const call = h.summarize.mock.calls.find((c: any[]) => c[3].topic === '露营' && c !== h.summarize.mock.calls[0]);
    expect(call[2]).toBeNull(); // 整个话题重新整理,不带旧记忆
    expect(call[1].map((x: any) => x.id)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3', 'u4', 'a4']);
    expect(await planDmTopicReplay('s', h.cp)).toHaveProperty('directory');
  });

  it('挪段:挪出和挪入的话题都标过期', async () => {
    await organize();
    await moveDmMessages('s', ['u3', 'a3'], '露营');
    for (const m of await listDmTopicMemory('s')) expect(m.throughTs).toBeNull();
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
  });

  it('删消息:全部标过期;就算漏了标过期,指纹也对不上,不会把删掉的内容念出来', async () => {
    await organize();
    await staleAllDmTopicMemory('s');
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
    // 漏标的情形:记忆还在、消息没了
    h.cp = { ...h.cp, id: 'cp2', throughTimestamp: 201, throughMessageId: 'a5' };
    await organize();
    expect(await planDmTopicReplay('s', h.cp)).toHaveProperty('directory');
    run(`DELETE FROM chat_messages WHERE id = 'u2'`);
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
  });

  it('改过正文的行(版本变了)也当过期', async () => {
    await organize();
    run(`UPDATE chat_messages SET history_version = 42 WHERE id = 'a1'`);
    expect((await planDmTopicReplay('s', h.cp) as any).reason).toBe('stale topic memory');
  });
});
