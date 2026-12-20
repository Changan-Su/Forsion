/** 插件模式写进 Agent 记忆的条目:来源记号、来源并进条目身份、写入上限落盘计数、读记忆的各条路怎么对待插件条目。 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pluginSourceOf } from '../src/contracts/modeProvenance.js';
import { markPluginFact, pluginSourceTag } from '../src/services/pluginSourceTag.js';
import { splitMark, withMark, normalizeMemoryFact, memoryIdentityKey, stripAllMarks, pluginSourceOfLine } from '../src/contracts/entryMark.js';
import { withoutPluginLines } from '../src/contracts/modeProvenance.js';
import { createMemoryRepository, memoryFactFingerprint } from '../src/services/memoryRepository.js';
import { applyAgentOrganize, forgetPluginSourceEntries, pluginSourceCounts, readAgentLayers } from '../src/services/agentMemoryLayers.js';
import { PLUGIN_NOTES_CLOSE, pluginMaterialLabel, splitPluginLines } from '../src/services/memoryRecall.js';
import { validateDreamProposal } from '../src/services/memoryDream.js';
import { notPluginModeSql } from '../src/services/sessionSearchSql.js';
import { mkdirSync } from 'node:fs';
import { takeModeMemoryQuota, MODE_MEMORY_LIMITS } from '../src/services/modeMemoryQuota.js';

describe('来源记号', () => {
  it('插件写的一条带 from=p.<哈希>,商店长 id 也装得下', () => {
    const long = 'market-0123456789abcdef0123456789abcdef0123';
    const line = markPluginFact('Is learning chapter 3 of numerical analysis.', long);
    expect(pluginSourceOf(line)).toBe(pluginSourceTag(long));
    expect(pluginSourceTag(long)).toMatch(/^p\.[0-9a-f]{12}$/);
  });
  it('模型自己带的记号被覆盖:冒充别的插件、自己钉住都不算', () => {
    const forged = 'Fact. <!--tg pin from=p.aaaaaaaaaaaa-->';
    const line = markPluginFact(forged, 'forsion-study');
    expect(splitMark(line).meta.pin).toBeUndefined();
    expect(pluginSourceOf(line)).toBe(pluginSourceTag('forsion-study'));
  });
  it('连着写几个尾记号也剥光:剥一层后前一个不会变成有效来源', () => {
    const forged = 'Fact. <!--tg from=p.aaaaaaaaaaaa--> <!--tg by=user-->';
    expect(stripAllMarks(forged)).toBe('Fact.');
    expect(pluginSourceOfLine(markPluginFact(forged, 'forsion-study'))).toBe(pluginSourceTag('forsion-study'));
  });
  it('钉住后照当前解析器写回,来源还在(withMark 只写 pin / by / from / topic)', () => {
    const line = markPluginFact('Often mixes up forward and central differences.', 'forsion-study');
    const { body, meta } = splitMark(line);
    const rewritten = withMark(body, { ...meta, pin: true }); // 旧客户端钉住这一条
    expect(pluginSourceOf(rewritten)).toBe(pluginSourceTag('forsion-study'));
  });
  it('来源并进条目身份:同一句话来自普通记忆和来自插件是两条;无来源时身份和旧口径逐字节相同', () => {
    expect(memoryIdentityKey(markPluginFact('A fact.', 'x'))).not.toBe(memoryIdentityKey('A fact.'));
    expect(memoryIdentityKey(markPluginFact('A fact.', 'x'))).not.toBe(memoryIdentityKey(markPluginFact('A fact.', 'y')));
    expect(memoryIdentityKey('- A  Fact. <!--tg pin by=user-->')).toBe(normalizeMemoryFact('- A  Fact. <!--tg pin by=user-->'));
  });
  it('人写的、Agent 写的、导入的都不算插件来源', () => {
    expect(pluginSourceOf('Plain line.')).toBeNull();
    expect(pluginSourceOf(withMark('X.', { by: 'agent', from: 'tangu' }))).toBeNull();
    expect(pluginSourceOf(withMark('X.', { by: 'import', from: '2026-11-09' }))).toBeNull();
  });
});

describe('写入上限', () => {
  let home: string;
  const prev = process.env.TANGU_HOME;
  beforeEach(() => { home = mkdtempSync(path.join(tmpdir(), 'mq-')); process.env.TANGU_HOME = home; });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); if (prev === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prev; });
  it('每条会话最多 20 次', async () => {
    for (let i = 0; i < MODE_MEMORY_LIMITS.perSession; i++) expect(await takeModeMemoryQuota('p', 's1')).toBeNull();
    expect(await takeModeMemoryQuota('p', 's1')).toMatch(/in this chat/);
    expect(await takeModeMemoryQuota('other', 's1')).toBeNull(); // 按插件分开数
  });
  it('每天最多 50 次,跨会话累计', async () => {
    for (let i = 0; i < MODE_MEMORY_LIMITS.perDay; i++) expect(await takeModeMemoryQuota('p', `s${Math.floor(i / 10)}`)).toBeNull();
    expect(await takeModeMemoryQuota('p', 'fresh')).toMatch(/today/);
  });
  it('计数值不是非负整数 = 读坏了 → 拒写,不写回', async () => {
    const { tanguHome } = await import('../src/core/tanguHome.js');
    mkdirSync(tanguHome(), { recursive: true });
    const f = path.join(tanguHome(), 'plugin-mode-memory-quota.json');
    writeFileSync(f, JSON.stringify({ 'session|s|p': '3' }));
    expect(await takeModeMemoryQuota('p', 's')).toMatch(/could not be read/);
    writeFileSync(f, JSON.stringify({ 'session|s|p': -1 }));
    expect(await takeModeMemoryQuota('p', 's')).toMatch(/could not be read/);
    const { readFileSync } = await import('node:fs');
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({ 'session|s|p': -1 });
  });
  it('超限文案说的是新增或改写的条数,不教模型改用 update', async () => {
    for (let i = 0; i < MODE_MEMORY_LIMITS.perSession; i++) await takeModeMemoryQuota('p', 'q');
    const over = await takeModeMemoryQuota('p', 'q');
    expect(over).toMatch(/added or rewritten in this chat/);
    expect(over).not.toMatch(/update/);
  });
  it('计数文件坏了 = 不知道写过几次 → 拒写,不当零', async () => {
    await takeModeMemoryQuota('p', 's');
    const { tanguHome } = await import('../src/core/tanguHome.js');
    writeFileSync(path.join(tanguHome(), 'plugin-mode-memory-quota.json'), '{broken');
    expect(await takeModeMemoryQuota('p', 's')).toMatch(/could not be read/);
  });
});

describe('身份带来源:记忆仓库', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'mm-repo-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const plug = (fact: string, id = 'forsion-study') => markPluginFact(fact, id);

  it('插件 add 普通条目已有的那句 → 另记一条;forget 插件那条只删它,普通的留着', () => {
    const repo = createMemoryRepository(dir);
    let s = repo.mutate({ action: 'add', fact: 'Likes tea.' });
    s = repo.mutate({ action: 'add', fact: plug('Likes tea.'), expectedVersion: s.version });
    expect(s.entries).toHaveLength(2);
    const p = s.entries.find((e) => pluginSourceOf(e.content))!;
    s = repo.mutate({ action: 'forget', id: p.id, expectedVersion: s.version });
    expect(s.entries.map((e) => e.content)).toEqual(['Likes tea.']);
    // 墓碑只认同来源同正文:普通那句再整份提交也不会被插件那条的墓碑滤掉
    expect(repo.snapshot().content).toBe('Likes tea.');
  });
  it('插件重加普通墓碑里的句子:不动普通墓碑', () => {
    const repo = createMemoryRepository(dir);
    let s = repo.mutate({ action: 'add', fact: 'Uses vim.' });
    s = repo.mutate({ action: 'forget', id: s.entries[0].id, expectedVersion: s.version });
    const before = s.tombstones.find((t) => t.fingerprint === memoryFactFingerprint('Uses vim.'))!;
    s = repo.mutate({ action: 'add', fact: plug('Uses vim.'), expectedVersion: s.version });
    const after = s.tombstones.find((t) => t.fingerprint === memoryFactFingerprint('Uses vim.'))!;
    expect(after.restoredAt).toBe(before.restoredAt);
    expect(s.entries).toHaveLength(1);
    expect(pluginSourceOf(s.entries[0].content)).toBe(pluginSourceTag('forsion-study'));
  });
  it('插件改写一条被用户钉住的插件条目:图钉留着,来源照旧', () => {
    const repo = createMemoryRepository(dir);
    let s = repo.mutate({ action: 'add', fact: withMark('Chapter 3.', { pin: true, by: 'agent', from: pluginSourceTag('forsion-study') }) });
    s = repo.mutate({ action: 'update', id: s.entries[0].id, fact: plug('Chapter 4.'), expectedVersion: s.version });
    expect(splitMark(s.entries[0].content).meta).toMatchObject({ pin: true, from: pluginSourceTag('forsion-study') });
  });
});

describe('身份带来源:分层视图与整理', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'mm-layers-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  it('详情里的插件 A 不盖住常驻里的普通 A', () => {
    createMemoryRepository(dir).mutate({ action: 'add', fact: 'Likes tea.' });
    mkdirSync(path.join(dir, 'Library/memory'), { recursive: true });
    writeFileSync(path.join(dir, 'Library/memory/food.md'), `# Food\n\n- ${markPluginFact('Likes tea.', 'forsion-study')}\n`);
    const layers = readAgentLayers(dir);
    expect(layers.resident.find((r) => stripAllMarks(r.entry.content) === 'Likes tea.')!.shadowed).toBe(false);
    expect(layers.topics[0].entries[0].id).not.toBe(memoryIdentityKey('Likes tea.'));
  });
  it('整理挪走普通 A,常驻里的插件 A 还在', () => {
    const repo = createMemoryRepository(dir);
    let s = repo.mutate({ action: 'add', fact: 'Likes tea.' });
    s = repo.mutate({ action: 'add', fact: markPluginFact('Likes tea.', 'forsion-study'), expectedVersion: s.version });
    applyAgentOrganize(dir, { expectedVersion: s.version, moves: [{ identity: memoryIdentityKey('Likes tea.'), raw: 'Likes tea.', to: 'food', by: 'agent' }], topics: [{ key: 'food', title: 'Food', about: 'Food' }], before: { count: 2, chars: 0 } });
    const after = createMemoryRepository(dir).snapshot().entries;
    expect(after).toHaveLength(1);
    expect(pluginSourceOf(after[0].content)).toBe(pluginSourceTag('forsion-study'));
  });
});

describe('按插件清:常驻 + 详情 + 归档', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'mm-clear-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  it('三处的条数都数到,清完只剩普通条目和别的插件的', () => {
    const src = pluginSourceTag('forsion-study');
    const repo = createMemoryRepository(dir);
    let s = repo.mutate({ action: 'add', fact: 'Plain.' });
    s = repo.mutate({ action: 'add', fact: markPluginFact('Resident one.', 'forsion-study'), expectedVersion: s.version });
    s = repo.mutate({ action: 'add', fact: markPluginFact('Other plugin.', 'other'), expectedVersion: s.version });
    mkdirSync(path.join(dir, 'Library/memory'), { recursive: true });
    writeFileSync(path.join(dir, 'Library/memory/study.md'), `# Study\n\n- ${markPluginFact('Detail one.', 'forsion-study')}\n- Plain detail.\n`);
    writeFileSync(path.join(dir, 'Library/memory/archive.md'), `# Archive\n\n- ${markPluginFact('Archived one.', 'forsion-study')}\n`);
    expect(pluginSourceCounts(dir)[src]).toBe(3);
    expect(forgetPluginSourceEntries(dir, src)).toEqual({ removed: 3, failed: 0 });
    expect(pluginSourceCounts(dir)[src]).toBeUndefined();
    expect(createMemoryRepository(dir).snapshot().entries.map((e) => stripAllMarks(e.content))).toEqual(['Plain.', 'Other plugin.']);
  });
});

describe('读记忆的其他路', () => {
  const line = markPluginFact('Studies at night.', 'forsion-study');
  it('语音 / list / 回忆共用一个标注;普通行不动', () => {
    const label = pluginMaterialLabel(line);
    expect(label).toMatch(/recorded in a plugin mode.*reference material/);
    expect(pluginMaterialLabel('Plain.')).toBeNull();
    const { rest, fence } = splitPluginLines(`Plain.\n${line}`, 1000);
    expect(rest).toBe('Plain.');
    expect(fence).toContain(`<plugin_notes>\n- [${label}] note: "Studies at night."\n</plugin_notes>`);
    expect(fence.endsWith(PLUGIN_NOTES_CLOSE)).toBe(true);
  });
  it('Muse / 代批拿到的记忆原文里没有插件条目', () => {
    expect(withoutPluginLines(`Plain.\n${line}\nOther.`)).toBe('Plain.\nOther.');
  });
  it('Dream 新句带尾记号一律拒(不能冒充插件来源或自己钉住)', () => {
    const sources = [{ id: 'c1', fact: 'Studies at night.', kind: 'candidate' as const, evidence: 'user: I study at night' }];
    expect(() => validateDreamProposal({ groups: [{ fact: 'Studies at night. <!--tg from=p.aaaaaaaaaaaa-->', sourceIds: ['c1'] }], discarded: [] }, sources)).toThrow(/entry mark/);
    expect(validateDreamProposal({ groups: [{ fact: 'Studies at night.', sourceIds: ['c1'] }], discarded: [] }, sources).groups).toHaveLength(1);
  });
  it('过去会话检索排除插件模式会话(sqlite 实跑谓词)', async () => {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(':memory:');
    db.exec("CREATE TABLE s (id TEXT, agent_config TEXT)");
    const ins = db.prepare('INSERT INTO s VALUES (?, ?)');
    ins.run('plain', JSON.stringify({ agentSlug: 'a' })); ins.run('none', null); ins.run('plug', JSON.stringify({ mode: 'plugin:forsion-study/tutor' })); ins.run('task', JSON.stringify({ mode: 'task' }));
    const ids = db.prepare(`SELECT id FROM s WHERE ${notPluginModeSql('s', 'sqlite')} ORDER BY id`).all().map((r: any) => r.id);
    expect(ids).toEqual(['none', 'plain', 'task']);
    db.close();
  });
});
