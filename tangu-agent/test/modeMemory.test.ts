/** 记忆护栏(PR ③):插件模式写的条目带来源、旧客户端改写不丢来源、一键清按来源找、写入上限落盘计数。 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { markPluginFact, pluginSourceOf, pluginSourceTag } from '../src/contracts/modeProvenance.js';
import { splitMark, withMark, normalizeMemoryFact } from '../src/contracts/entryMark.js';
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
  it('旧客户端的改写路径(只认 pin / by / from / topic)保留来源', () => {
    const line = markPluginFact('Often mixes up forward and central differences.', 'forsion-study');
    const { body, meta } = splitMark(line);
    const rewritten = withMark(body, { ...meta, pin: true }); // 旧客户端钉住这一条
    expect(pluginSourceOf(rewritten)).toBe(pluginSourceTag('forsion-study'));
  });
  it('来源不进条目身份(去重、墓碑指纹照旧按正文)', () => {
    expect(normalizeMemoryFact(markPluginFact('A fact.', 'x'))).toBe(normalizeMemoryFact('A fact.'));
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
  it('计数文件坏了 = 不知道写过几次 → 拒写,不当零', async () => {
    await takeModeMemoryQuota('p', 's');
    const { tanguHome } = await import('../src/core/tanguHome.js');
    writeFileSync(path.join(tanguHome(), 'plugin-mode-memory-quota.json'), '{broken');
    expect(await takeModeMemoryQuota('p', 's')).toMatch(/could not be read/);
  });
});
