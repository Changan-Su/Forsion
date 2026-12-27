/**
 * 每-agent 云文件镜像引擎(agentFileSync)。用 TANGU_HOME 临时目录 + 内存 fake AgentFilesBrain
 * (seq/hash/CAS 与当前服务端一致)验证 push/pull/LWW/墓碑/LOG 合并/共用记忆去重/5MB 跳过。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentFilesSync } from '../src/services/agentFileSync.js';
import { agentSyncScope, setAgentSyncDefault, setAgentSyncPermission } from '../src/services/cloudSyncAccount.js';
import { deleteAgent, listAgents, trashAgent, saveAgent } from '../src/agents/agentRegistry.js';
import { listTrash, trashDir } from '../src/services/trash.js';
import { restoreAgent } from '../src/services/agentUninstall.js';
import { agentsDir, humanDir } from '../src/core/tanguHome.js';
import { createWidget, deleteRecord, findWidgetByName, purgeExpiredWidgets, readRecords, restoreWidget, setRecord, softDeleteWidget, type WidgetPlace } from '../src/services/widgetStore.js';
import { createHash } from 'node:crypto';
import { AgentFileConflictError, type AgentFilesBrain } from '../src/seams/cloudBrain.js';
// 这里测的是 Agents 同步放开时的行为:封着(AGENT_SYNC_SEALED,2026-11-27 智库同步统一方案第 0 步)的效果在 test/agentSyncSeal.test.ts
vi.mock('../src/services/cloudSyncAccount.js', async (original) => ({ ...(await original<typeof import('../src/services/cloudSyncAccount.js')>()), AGENT_SYNC_SEALED: false }));

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'tangu-afs-')); process.env.TANGU_HOME = home; });
afterEach(() => { delete process.env.TANGU_HOME; try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } });

/** 内存 fake：行为镜像当前 server tanguAgentFilesService 的 CAS 和旧调用 mtime 守卫。 */
function fakeCloud(enabledSlugs: string[] = []) {
  const rows = new Map<string, any>();
  const puts = new Map<string, number>(); // 计数 putFile(键=slug/relPath),验证「去重一次」
  const gets: string[] = []; // 每次 getFile 的 slug/relPath,验证「没变的日志不取」
  const key = (s: string, p: string) => `${s}\0${p}`;
  const brain: AgentFilesBrain & { _rows: typeof rows; _puts: typeof puts; _gets: typeof gets; _paths?: string[] } = {
    _rows: rows, _puts: puts, _gets: gets, // _paths:服务端回带的可选路径族;不设 = 老服务端
    async getManifest() {
      const bySlug = new Map<string, any[]>();
      for (const [k, r] of rows) {
        const [slug, relPath] = k.split('\0');
        const arr = bySlug.get(slug) ?? [];
        arr.push({ relPath, mtimeMs: r.mtimeMs, size: r.size ?? 0, isBinary: !!r.isBinary, deleted: !!r.deleted, seq: r.seq, hash: r.hash });
        bySlug.set(slug, arr);
      }
      return Object.assign([...bySlug.entries()].map(([slug, files]) => ({ slug, files })), brain._paths ? { paths: brain._paths } : {});
    },
    async getFile(_u, slug, relPath) {
      gets.push(`${slug}/${relPath}`);
      const r = rows.get(key(slug, relPath));
      if (!r) return null;
      if (r.deleted) return { isBinary: false, mtimeMs: r.mtimeMs, deleted: true, seq: r.seq, hash: null };
      return r.isBinary
        ? { contentBase64: r.contentBase64, isBinary: true, mtimeMs: r.mtimeMs, deleted: false, seq: r.seq, hash: r.hash }
        : { content: r.content, isBinary: false, mtimeMs: r.mtimeMs, deleted: false, seq: r.seq, hash: r.hash };
    },
    async putFile(_u, slug, relPath, body) {
      const k = key(slug, relPath);
      puts.set(`${slug}/${relPath}`, (puts.get(`${slug}/${relPath}`) ?? 0) + 1);
      const ex = rows.get(k);
      const seq = ex && !ex.deleted ? ex.seq : 0;
      if (body.baseSeq !== undefined && body.baseSeq !== seq) throw new AgentFileConflictError({ code: 'CONFLICT', seq, hash: ex?.hash ?? null, mtimeMs: ex?.mtimeMs ?? 0, deleted: !!ex?.deleted });
      if (body.baseSeq !== undefined || !ex || ex.mtimeMs < body.mtimeMs) {
        const hash = createHash('sha256').update(body.isBinary ? Buffer.from(body.contentBase64 ?? '', 'base64') : body.content ?? '').digest('hex');
        const next = { ...body, seq: (ex?.seq ?? 0) + 1, hash, deleted: false };
        rows.set(k, next);
        return { mtimeMs: next.mtimeMs, seq: next.seq, hash };
      }
      return { mtimeMs: ex.mtimeMs, seq: ex.seq, hash: ex.hash };
    },
    async deleteFile(_u, slug, relPath, mtimeMs, _device, baseSeq) {
      const k = key(slug, relPath);
      const ex = rows.get(k);
      if (baseSeq !== undefined && ex && !ex.deleted && baseSeq !== ex.seq) throw new AgentFileConflictError({ code: 'CONFLICT', seq: ex.seq, hash: ex.hash, mtimeMs: ex.mtimeMs, deleted: false });
      if (baseSeq !== undefined || !ex || ex.mtimeMs < mtimeMs) rows.set(k, { isBinary: false, size: 0, mtimeMs, deleted: true, seq: (ex?.seq ?? 0) + 1, hash: null });
    },
  };
  // Mirror the account-specific consent recorded by the agent settings route.
  // A legacy config.toml cloud_sync bit alone does not enroll an existing local folder.
  for (const slug of enabledSlugs) setAgentSyncPermission(slug, agentSyncScope(brain, 'u')!, true, true);
  return brain;
}

const tDir = (slug: string) => join(agentsDir(), slug);
const future = () => Date.now() + 5_000_000;

describe('agentFileSync — push / pull', () => {
  // The first save and sync can take over five seconds on Windows packaging runners.
  it('pushes a cloudSync agent definition + memory to cloud', { timeout: process.platform === 'win32' ? 15_000 : undefined }, async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
    writeFileSync(join(tDir('tester'), 'MEMORY.md'), 'mem line');
    const cloud = fakeCloud(['tester']);
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.agents).toBe(1);
    expect((await cloud.getFile('u', 'tester', 'MEMORY.md'))!.content).toBe('mem line');
    expect((await cloud.getFile('u', 'tester', 'config.toml'))!.content).toContain('Tester');
    expect((await cloud.getFile('u', 'tester', 'SOUL.md'))).not.toBeNull();
  });

  it('pulls a cloud-only Library file down to local', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await cloud.putFile('u', 'tester', 'Library/notes.md', { content: 'cloud notes', isBinary: false, size: 11, mtimeMs: future() });
    await runAgentFilesSync(cloud, 'u');
    expect(readFileSync(join(tDir('tester'), 'Library', 'notes.md'), 'utf8')).toBe('cloud notes');
  });

  it('does not sync agents with cloudSync off', async () => {
    await saveAgent({ slug: 'local-only', name: 'Local', systemPrompt: 'x' }); // no cloudSync
    const cloud = fakeCloud();
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.agents).toBe(0);
    expect(cloud._rows.size).toBe(0);
  });

  it('does not adopt legacy cloudSync without this account’s explicit registration', async () => {
    await saveAgent({ slug: 'unregistered', name: 'Unregistered', systemPrompt: 'private local content', cloudSync: true });
    writeFileSync(join(tDir('unregistered'), 'SOUL.md'), 'private local content');
    const cloud = fakeCloud();
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.agents).toBe(0);
    expect(cloud._rows.size).toBe(0);
    expect(readFileSync(join(tDir('unregistered'), 'SOUL.md'), 'utf8')).toContain('private local content');
  });
});

describe('agentFileSync — LWW', () => {
  it('cloud newer wins (pull overwrites local)', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    writeFileSync(join(tDir('tester'), 'MEMORY.md'), 'old local');
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u'); // push old local
    await cloud.putFile('u', 'tester', 'MEMORY.md', { content: 'cloud wins', isBinary: false, size: 10, mtimeMs: future() });
    await runAgentFilesSync(cloud, 'u'); // pull
    expect(readFileSync(join(tDir('tester'), 'MEMORY.md'), 'utf8')).toBe('cloud wins');
  });
});

describe('agentFileSync — tombstones', () => {
  it('local delete propagates a tombstone to cloud', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    mkdirSync(join(tDir('tester'), 'Library'), { recursive: true });
    writeFileSync(join(tDir('tester'), 'Library/note.md'), 'mem');
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u'); // push → prev-state records it
    rmSync(join(tDir('tester'), 'Library/note.md'));
    const r = await runAgentFilesSync(cloud, 'u'); // local gone + prev exists → tombstone
    expect((await cloud.getFile('u', 'tester', 'Library/note.md'))!.deleted).toBe(true);
    expect(r.deleted).toBeGreaterThan(0);
  });

  it('cloud tombstone (newer) removes the local file', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    mkdirSync(join(tDir('tester'), 'Library'), { recursive: true });
    const mem = join(tDir('tester'), 'Library/note.md');
    writeFileSync(mem, 'mem');
    utimesSync(mem, new Date(1000), new Date(1000)); // 本地很旧
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u'); // establish a shared baseline before the cloud deletion
    await cloud.deleteFile('u', 'tester', 'Library/note.md', future()); // 云端墓碑更新
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(mem)).toBe(false);
  });
});

describe('agentFileSync — LOG block-merge (additive, not LWW)', () => {
  it('unions same-day entries from both sides', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    mkdirSync(join(tDir('tester'), 'LOG'), { recursive: true });
    writeFileSync(join(tDir('tester'), 'LOG', '2026-06-25.md'), '# 2026-06-25\n\n### 09:00\n@devLocal local-entry\n');
    const cloud = fakeCloud(['tester']);
    await cloud.putFile('u', 'tester', 'LOG/2026-06-25.md', { content: '# 2026-06-25\n\n### 08:00\n@devCloud cloud-entry\n', isBinary: false, size: 50, mtimeMs: Date.now() });
    await runAgentFilesSync(cloud, 'u');
    const localLog = readFileSync(join(tDir('tester'), 'LOG', '2026-06-25.md'), 'utf8');
    expect(localLog).toContain('@devLocal local-entry');
    expect(localLog).toContain('@devCloud cloud-entry');
    expect((await cloud.getFile('u', 'tester', 'LOG/2026-06-25.md'))!.content).toContain('@devLocal local-entry');
  });

  const logFile = (date: string) => join(tDir('tester'), 'LOG', `${date}.md`);
  const putsTotal = (cloud: ReturnType<typeof fakeCloud>) => [...cloud._puts.values()].reduce((a, b) => a + b, 0);
  const seedLog = async (date: string, text: string) => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    mkdirSync(join(tDir('tester'), 'LOG'), { recursive: true });
    writeFileSync(logFile(date), text);
  };

  it('keeps cloud-only text written above the first entry instead of overwriting it with the local copy', async () => {
    // 10-05 复现的丢数据:两边的块一样,云端在首个 ### 之前多一段手写文字 → 旧逻辑把本地那份整份推上去,云端和本地都不再有那段。
    const block = '### 10:00\n@dev entry\n';
    await seedLog('2026-10-05', `# 2026-10-05\n\n${block}`);
    const cloud = fakeCloud(['tester']);
    const cloudText = `# 2026-10-05\n\nCLOUD-ONLY NOTE\n\n${block}`;
    await cloud.putFile('u', 'tester', 'LOG/2026-10-05.md', { content: cloudText, isBinary: false, size: cloudText.length, mtimeMs: Date.now() });
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    expect(cloud._rows.get('tester\0LOG/2026-10-05.md').content).toBe(cloudText); // 云端原样,没被推
    expect(readFileSync(logFile('2026-10-05'), 'utf8')).toBe(cloudText); // 本地原样采用云端那份
    expect(cloud._puts.get('tester/LOG/2026-10-05.md')).toBe(1); // 只有上面那次播种
  });

  it('unions header lines when both sides wrote some, and pulls a log that has no entries at all', async () => {
    await seedLog('2026-10-05', '# 2026-10-05\n\nlocal note\n\n### 10:00\n@dev entry\n');
    const cloud = fakeCloud(['tester']);
    const put = (date: string, content: string) => cloud.putFile('u', 'tester', `LOG/${date}.md`, { content, isBinary: false, size: content.length, mtimeMs: Date.now() });
    await put('2026-10-05', '# 2026-10-05\n\ncloud note\n\n### 10:00\n@dev entry\n');
    await put('2026-10-04', '# 2026-10-04\n\nhand-written day, no entries\n');
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    const local = readFileSync(logFile('2026-10-05'), 'utf8');
    for (const text of [local, cloud._rows.get('tester\0LOG/2026-10-05.md').content]) {
      expect(text).toContain('local note'); expect(text).toContain('cloud note'); expect(text.match(/### 10:00/g)).toHaveLength(1);
    }
    expect(cloud._rows.get('tester\0LOG/2026-10-05.md').content).toBe(local);
    expect(readFileSync(logFile('2026-10-04'), 'utf8')).toBe('# 2026-10-04\n\nhand-written day, no entries\n'); // 旧逻辑:没有块就什么都不拉
  });

  it('refuses a union that would exceed the sync limit, leaving both sides as they were', async () => {
    const big = (tag: string) => `# 2026-10-05\n\n${`${tag} `.repeat(600_000)}\n`; // 各约 3 MiB,合起来超过 5 MiB 上限
    await seedLog('2026-10-05', big('local'));
    const cloud = fakeCloud(['tester']);
    await cloud.putFile('u', 'tester', 'LOG/2026-10-05.md', { content: big('cloud'), isBinary: false, size: big('cloud').length, mtimeMs: Date.now() });
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.ok).toBe(false); expect(r.error).toContain('merged log exceeds sync limit');
    expect(readFileSync(logFile('2026-10-05'), 'utf8')).toBe(big('local'));
    expect(cloud._rows.get('tester\0LOG/2026-10-05.md').content).toBe(big('cloud'));
    expect((await cloud.getFile('u', 'tester', 'config.toml'))).not.toBeNull(); // 别的文件照常同步
  });

  it('does not fetch log files whose content already matches the manifest hash', async () => {
    await seedLog('2026-10-01', '# 2026-10-01\n\n### 09:00\n@dev a\n');
    for (const d of ['2026-10-02', '2026-10-03']) writeFileSync(logFile(d), `# ${d}\n\n### 09:00\n@dev b\n`);
    const cloud = fakeCloud(['tester']);
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true); // 首次:全量推上去
    const puts = putsTotal(cloud); cloud._gets.length = 0;
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true); // 稳态:什么都没变
    expect(cloud._gets).toEqual(['tester/.memory-tombstones.json']); // 旧逻辑:每个日志文件再各取一次
    expect(putsTotal(cloud)).toBe(puts);
    // 云端变了(哈希对不上)才取那一个文件
    const next = '# 2026-10-02\n\n### 09:00\n@dev b\n\n### 11:00\n@other c\n';
    await cloud.putFile('u', 'tester', 'LOG/2026-10-02.md', { content: next, isBinary: false, size: next.length, mtimeMs: Date.now() });
    cloud._gets.length = 0;
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    expect(cloud._gets.filter((g) => g.includes('/LOG/'))).toEqual(['tester/LOG/2026-10-02.md']);
    expect(readFileSync(logFile('2026-10-02'), 'utf8')).toBe(next);
  });

  it('two devices with same-minute entries and their own header notes converge and then stop pushing', async () => {
    // 旧逻辑:同分钟的块各设备按「本地在前」排,页眉各用各的 → 两台设备轮流把自己的排法推上去,永远不停。
    const homeA = home, homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    const on = (h: string) => { process.env.TANGU_HOME = h; };
    try {
      await seedLog('2026-10-05', '# 2026-10-05\n\nnote A\n\n### 10:00\n@devA from A\n');
      const cloud = fakeCloud(['tester']);
      on(homeB);
      await seedLog('2026-10-05', '# 2026-10-05\n\nnote B\n\n### 10:00\n@devB from B\n');
      setAgentSyncPermission('tester', agentSyncScope(cloud, 'u')!, true, true);
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); expect((await runAgentFilesSync(cloud, 'u', { onlySlug: 'tester' })).ok).toBe(true); }
      const texts = [homeA, homeB].map((h) => { on(h); return readFileSync(logFile('2026-10-05'), 'utf8'); });
      expect(texts[0]).toBe(texts[1]);
      expect(texts[0]).toBe(cloud._rows.get('tester\0LOG/2026-10-05.md').content);
      for (const marker of ['note A', 'note B', 'from A', 'from B']) expect(texts[0]).toContain(marker);
      const puts = cloud._puts.get('tester/LOG/2026-10-05.md'); cloud._gets.length = 0;
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); expect((await runAgentFilesSync(cloud, 'u', { onlySlug: 'tester' })).ok).toBe(true); }
      expect(cloud._puts.get('tester/LOG/2026-10-05.md')).toBe(puts);
      expect(cloud._gets.filter((g) => g.includes('/LOG/'))).toEqual([]);
    } finally { on(homeA); rmSync(homeB, { recursive: true, force: true }); }
  });
});

describe('agentFileSync — shareDefaultMemory dedup', () => {
  it('two agents sharing xyra memory push the xyra MEMORY bucket once', async () => {
    await saveAgent({ slug: 'a1', name: 'A1', systemPrompt: 'x', cloudSync: true, shareDefaultMemory: true });
    await saveAgent({ slug: 'a2', name: 'A2', systemPrompt: 'x', cloudSync: true, shareDefaultMemory: true });
    mkdirSync(tDir('xyra'), { recursive: true });
    writeFileSync(join(tDir('xyra'), 'MEMORY.md'), 'shared mem'); // xyra 记忆桶(a1/a2 共用)
    const cloud = fakeCloud(['a1', 'a2']);
    await runAgentFilesSync(cloud, 'u');
    expect((await cloud.getFile('u', 'xyra', 'MEMORY.md'))!.content).toBe('shared mem');
    expect(cloud._puts.get('xyra/MEMORY.md')).toBe(1); // 只推一次(去重)
    // a1/a2 自己的 config 各推一次(DEF 桶),但它们 MEMORY 不落自己 slug
    expect(await cloud.getFile('u', 'a1', 'MEMORY.md')).toBeNull();
  });
});

describe('agentFileSync — HUMAN.md (agent 级协作手册)', () => {
  it('syncs with the owning agent, never with the shared memory bucket', async () => {
    await saveAgent({ slug: 'a1', name: 'A1', systemPrompt: 'x', cloudSync: true, shareDefaultMemory: true });
    writeFileSync(join(tDir('a1'), 'HUMAN.md'), '# Together\nShow options first.');
    const cloud = fakeCloud(['a1']); cloud._paths = ['human'];
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    expect((await cloud.getFile('u', 'a1', 'HUMAN.md'))!.content).toBe('# Together\nShow options first.');
    expect(await cloud.getFile('u', 'xyra', 'HUMAN.md')).toBeNull(); // 记忆共用默认桶,手册仍归 a1 自己
    // 别的设备改了 → 拉下来
    const base = cloud._rows.get('a1\0HUMAN.md').seq;
    await cloud.putFile('u', 'a1', 'HUMAN.md', { content: '# Together\nEdited elsewhere.', isBinary: false, size: 28, mtimeMs: future(), baseSeq: base });
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    expect(readFileSync(join(tDir('a1'), 'HUMAN.md'), 'utf8')).toBe('# Together\nEdited elsewhere.');
  });

  it('leaves it alone until the server says it accepts the path, then syncs it', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    writeFileSync(join(tDir('tester'), 'HUMAN.md'), '# Together');
    const cloud = fakeCloud(['tester']); // 老服务端:清单不回带 paths,推 HUMAN.md 只会 400
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.ok).toBe(true);
    expect(cloud._puts.has('tester/HUMAN.md')).toBe(false);
    expect((await cloud.getFile('u', 'tester', 'config.toml'))).not.toBeNull(); // 其余文件照常
    expect(readFileSync(join(tDir('tester'), 'HUMAN.md'), 'utf8')).toBe('# Together');
    cloud._paths = ['human']; // 服务端升级后
    expect((await runAgentFilesSync(cloud, 'u')).ok).toBe(true);
    expect((await cloud.getFile('u', 'tester', 'HUMAN.md'))!.content).toBe('# Together');
  });
});

describe('agentFileSync — size cap', () => {
  it('skips a Library file over 5MB', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    mkdirSync(join(tDir('tester'), 'Library'), { recursive: true });
    writeFileSync(join(tDir('tester'), 'Library', 'big.bin'), Buffer.alloc(6 * 1024 * 1024, 1));
    const cloud = fakeCloud(['tester']);
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.skipped).toBeGreaterThan(0);
    expect(await cloud.getFile('u', 'tester', 'Library/big.bin')).toBeNull();
  });
  it('names the file and its size when a cloud file is over the limit (it was just "cloud file exceeds sync limit")', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    const big = 'x'.repeat(6 * 1024 * 1024);
    await cloud.putFile('u', 'tester', 'Library/big.md', { content: big, isBinary: false, size: big.length, mtimeMs: Date.now() });
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('cloud file exceeds sync limit (6 MB > 5 MB): "agents/tester/Library/big.md"');
    expect(existsSync(join(tDir('tester'), 'Library', 'big.md'))).toBe(false);
  });
});

describe('agentFileSync — deleting an agent from the app (10-28)', () => {
  const live = (cloud: ReturnType<typeof fakeCloud>, slug: string) => [...cloud._rows].filter(([k, r]) => k.startsWith(`${slug}\0`) && !r.deleted).map(([k]) => k.split('\0')[1]);
  const listed = async (slug: string) => (await listAgents()).some((a) => a.slug === slug);
  // 11-05 Agent 逐个选:云端有、本机没有的 Agent 不再自动建出来;另一台要先自己开这个 Agent 的同步(目录 + 许可)才拉
  const optIn = (cloud: ReturnType<typeof fakeCloud>, slug: string) => { mkdirSync(join(agentsDir(), slug), { recursive: true }); setAgentSyncPermission(slug, agentSyncScope(cloud, 'u')!, true); };

  for (const [name, del] of [['deleteAgent', (s: string) => deleteAgent(s)], ['trashAgent', async (s: string) => (await trashAgent(s)).ok]] as const) {
    it(`${name}: the cloud copy is deleted and the agent is not pulled back`, async () => {
      await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
      writeFileSync(join(tDir('tester'), 'MEMORY.md'), 'mem line');
      const cloud = fakeCloud(['tester']);
      await runAgentFilesSync(cloud, 'u');
      expect(live(cloud, 'tester')).toContain('config.toml');
      expect((await del('tester')) ? true : false).toBe(true);
      const r = await runAgentFilesSync(cloud, 'u');
      expect(r.error ?? '').toBe('');
      expect(existsSync(tDir('tester'))).toBe(false);
      expect(await listed('tester')).toBe(false);
      expect(live(cloud, 'tester')).toEqual([]);
      expect(existsSync(join(agentsDir(), '.cloudsync-deleted', 'tester'))).toBe(false); // 记录用完就清
      await runAgentFilesSync(cloud, 'u');
      expect(existsSync(tDir('tester'))).toBe(false);
    });
  }

  it('account-wide switch (no per-agent consent file) is covered too', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x' });
    const cloud = fakeCloud();
    setAgentSyncDefault(agentSyncScope(cloud, 'u')!, true);
    await runAgentFilesSync(cloud, 'u');
    expect(live(cloud, 'tester')).toContain('config.toml');
    await deleteAgent('tester');
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(tDir('tester'))).toBe(false);
    expect(live(cloud, 'tester')).toEqual([]);
  });

  it('an agent that never synced (or has sync off) leaves no record and touches nothing', async () => {
    await saveAgent({ slug: 'local-only', name: 'Local', systemPrompt: 'x' });
    await deleteAgent('local-only');
    expect(existsSync(join(agentsDir(), '.cloudsync-deleted'))).toBe(false);
  });

  it('other devices drop the agent on their next sync', async () => {
    const homeA = home;
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    try {
      process.env.TANGU_HOME = homeB;
      optIn(cloud, 'tester');
      await runAgentFilesSync(cloud, 'u'); // B 自己开了这个 Agent,拉下来
      expect(await listed('tester')).toBe(true);
      process.env.TANGU_HOME = homeA;
      await deleteAgent('tester');
      await runAgentFilesSync(cloud, 'u');
      process.env.TANGU_HOME = homeB;
      const r = await runAgentFilesSync(cloud, 'u');
      expect(r.error ?? '').toBe('');
      expect(await listed('tester')).toBe(false);
    } finally { process.env.TANGU_HOME = homeA; rmSync(homeB, { recursive: true, force: true }); }
  });

  it('a new agent created under the same slug before the next sync is pushed, not overwritten by the old one', async () => {
    await saveAgent({ slug: 'tester', name: 'Old', systemPrompt: 'old prompt', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    await deleteAgent('tester');
    await saveAgent({ slug: 'tester', name: 'New', systemPrompt: 'new prompt', cloudSync: true });
    setAgentSyncPermission('tester', agentSyncScope(cloud, 'u')!, true, true);
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.error ?? '').toBe('');
    expect(readFileSync(join(tDir('tester'), 'config.toml'), 'utf8')).toContain('New');
    expect((await cloud.getFile('u', 'tester', 'config.toml'))!.content).toContain('New');
  });

  // 10-28 Codex 复核补的四条
  it('a failed local removal withdraws its record (no later cloud or local delete)', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const removed = trashDir();
    writeFileSync(removed, ''); // 回收站的位置被文件占着 = 挪不进去;chmod 在 Windows 上不生效
    try { expect((await trashAgent('tester')).ok).toBe(false); } finally { rmSync(removed); }
    expect(existsSync(join(agentsDir(), '.cloudsync-deleted', 'tester'))).toBe(false);
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(join(tDir('tester'), 'config.toml'))).toBe(true);
    expect(live(cloud, 'tester')).toContain('config.toml');
  });

  it('another device’s unpushed edit does not bring the agent back; that device keeps its copy in its trash', async () => {
    const homeA = home;
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    try {
      process.env.TANGU_HOME = homeB;
      optIn(cloud, 'tester');
      await runAgentFilesSync(cloud, 'u');
      writeFileSync(join(agentsDir(), 'tester', 'config.toml'), readFileSync(join(agentsDir(), 'tester', 'config.toml'), 'utf8').replace('Tester', 'Tester edited offline'));
      process.env.TANGU_HOME = homeA;
      await deleteAgent('tester'); await runAgentFilesSync(cloud, 'u');
      process.env.TANGU_HOME = homeB;
      expect((await runAgentFilesSync(cloud, 'u')).error ?? '').toBe('');
      expect(await listed('tester')).toBe(false);
      const kept = (await listTrash()).filter((e) => e.ref === 'tester');
      expect(readFileSync(join(trashDir(), kept[0].id, kept[0].items[0].stored, 'config.toml'), 'utf8')).toContain('edited offline');
      expect(existsSync(join(agentsDir(), '.cloudsync-deleted'))).toBe(false); // 收到的删除不再记(会误删之后同名新建的)
      process.env.TANGU_HOME = homeA;
      await runAgentFilesSync(cloud, 'u');
      expect(existsSync(tDir('tester'))).toBe(false);
      expect(live(cloud, 'tester')).toEqual([]);
    } finally { process.env.TANGU_HOME = homeA; rmSync(homeB, { recursive: true, force: true }); }
  });

  // 10-28 回收站:恢复 = 照原样接着同步(删除记录撤掉、影子丢掉,整份重新上传),不被「云端是删除标记」再踢回回收站
  it('restoring from the trash after the delete synced brings it back here and in the cloud', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    writeFileSync(join(tDir('tester'), 'MEMORY.md'), 'mem line');
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const { entry } = await trashAgent('tester');
    await runAgentFilesSync(cloud, 'u');
    expect(live(cloud, 'tester')).toEqual([]);
    expect(await restoreAgent('u', entry!)).toEqual({ slug: 'tester', renamed: false });
    expect(await listed('tester')).toBe(true);
    expect((await runAgentFilesSync(cloud, 'u')).error ?? '').toBe('');
    expect(existsSync(join(tDir('tester'), 'config.toml'))).toBe(true);
    expect(readFileSync(join(tDir('tester'), 'MEMORY.md'), 'utf8')).toBe('mem line');
    expect(live(cloud, 'tester')).toEqual(expect.arrayContaining(['config.toml', 'MEMORY.md']));
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(join(tDir('tester'), 'config.toml'))).toBe(true);
  });

  it('restoring before the next sync keeps the cloud copy', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const { entry } = await trashAgent('tester');
    await restoreAgent('u', entry!);
    expect(existsSync(join(agentsDir(), '.cloudsync-deleted', 'tester'))).toBe(false);
    expect((await runAgentFilesSync(cloud, 'u')).error ?? '').toBe('');
    expect(live(cloud, 'tester')).toContain('config.toml');
    expect(existsSync(join(tDir('tester'), 'config.toml'))).toBe(true);
  });

  // 11-05 起:删掉它的那台(A)本机已经没有目录,不会再自动拉回来——要用的话在 A 上重新开它的同步
  it('an agent restored on the device that received the delete goes back to the cloud, but not onto the device that deleted it', async () => {
    const homeA = home;
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    const homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    try {
      process.env.TANGU_HOME = homeB;
      optIn(cloud, 'tester');
      await runAgentFilesSync(cloud, 'u');
      process.env.TANGU_HOME = homeA;
      await deleteAgent('tester'); await runAgentFilesSync(cloud, 'u');
      process.env.TANGU_HOME = homeB;
      await runAgentFilesSync(cloud, 'u');
      const kept = (await listTrash()).find((e) => e.ref === 'tester')!;
      await restoreAgent('u', kept);
      await runAgentFilesSync(cloud, 'u');
      expect(live(cloud, 'tester')).toContain('config.toml');
      process.env.TANGU_HOME = homeA;
      await runAgentFilesSync(cloud, 'u');
      expect(await listed('tester')).toBe(false);
      expect(live(cloud, 'tester')).toContain('config.toml'); // A 不拉,也不把云端那份删掉
    } finally { process.env.TANGU_HOME = homeA; rmSync(homeB, { recursive: true, force: true }); }
  });

  it('deleting before the first sync finished (no shadow yet) still records it', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    const config = readFileSync(join(tDir('tester'), 'config.toml'), 'utf8');
    await cloud.putFile('u', 'tester', 'config.toml', { content: config, isBinary: false, size: config.length, mtimeMs: Date.now(), baseSeq: 0 }); // 上传了一半
    await deleteAgent('tester');
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(tDir('tester'))).toBe(false);
    expect(live(cloud, 'tester')).toEqual([]);
  });

  it('legacy rows without seq are deleted even when their mtime is ahead of this clock', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    await deleteAgent('tester');
    for (const [k, r] of cloud._rows) if (k.startsWith('tester\0')) cloud._rows.set(k, { ...r, seq: undefined, hash: undefined, mtimeMs: future() });
    await runAgentFilesSync(cloud, 'u');
    expect(live(cloud, 'tester')).toEqual([]);
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(tDir('tester'))).toBe(false);
  });

  it('a failed cloud delete keeps the record and still does not pull the agent back', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'x', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    await runAgentFilesSync(cloud, 'u');
    await deleteAgent('tester');
    const real = cloud.deleteFile;
    cloud.deleteFile = async () => { throw new Error('offline'); };
    const r = await runAgentFilesSync(cloud, 'u');
    expect(r.ok).toBe(false);
    expect(existsSync(tDir('tester'))).toBe(false);
    expect(existsSync(join(agentsDir(), '.cloudsync-deleted', 'tester'))).toBe(true);
    cloud.deleteFile = real;
    await runAgentFilesSync(cloud, 'u');
    expect(existsSync(tDir('tester'))).toBe(false);
    expect(live(cloud, 'tester')).toEqual([]);
  });
});

describe('agentFileSync — widget records', () => {
  const place: WidgetPlace = { agentSlug: 'tester' };
  const dataOf = (id: string) => join(tDir('tester'), 'WidgetData', id, 'data.db');
  const rowsOf = (id: string) => (JSON.parse(readFileSync(dataOf(id), 'utf8')).rows as Array<{ cells: { note?: string } }>).map((r) => r.cells.note).sort();
  const conflictCopies = (id: string) => readdirSync(join(tDir('tester'), 'WidgetData', id)).filter((f) => f.includes('conflict'));
  const sync = async (cloud: any) => { const r = await runAgentFilesSync(cloud, 'u', { onlySlug: 'tester' }); expect(r).toMatchObject({ ok: true }); return r; };
  const ledger = async () => (await createWidget(place, { name: 'ledger', entry: 'widget.html', content: '<p>ledger</p>' })).widget.manifest.id;
  /** 两台设备共用一个云:homeB 是第二台,定义和记录都从云端拉下来。 */
  async function twoDevices(cloud: any, id: string, run: (on: (h: string) => void, homeA: string, homeB: string) => Promise<void>) {
    const homeA = home, homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    const on = (h: string) => { process.env.TANGU_HOME = h; };
    try {
      await sync(cloud);
      on(homeB);
      await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
      setAgentSyncPermission('tester', agentSyncScope(cloud, 'u')!, true, true);
      await sync(cloud);
      expect(existsSync(dataOf(id))).toBe(true);
      await run(on, homeA, homeB);
    } finally { on(homeA); rmSync(homeB, { recursive: true, force: true }); }
  }
  async function cloudWithLedger() {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    cloud._paths = ['human', 'human-folder', 'agent-calendar', 'widget-data'];
    const id = await ledger();
    await setRecord(place, id, { note: 'base' });
    return { cloud, id };
  }

  it('keeps both rows when two devices record offline, with no conflict copy', async () => {
    const { cloud, id } = await cloudWithLedger();
    await twoDevices(cloud, id, async (on, homeA, homeB) => {
      on(homeA); await setRecord(place, id, { note: 'from A' });
      on(homeB); await setRecord(place, id, { note: 'from B' });
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); await sync(cloud); }
      for (const h of [homeA, homeB]) { on(h); expect(rowsOf(id)).toEqual(['base', 'from A', 'from B']); expect(conflictCopies(id)).toEqual([]); }
      expect(cloud._rows.get(`tester\0WidgetData/${id}/data.db`)).toMatchObject({ isBinary: false });
    });
  });

  it('lets a row deleted on one device stay deleted while the other device records', async () => {
    const { cloud, id } = await cloudWithLedger();
    const row = await setRecord(place, id, { note: 'typo' });
    await twoDevices(cloud, id, async (on, homeA, homeB) => {
      on(homeA); expect(await deleteRecord(place, id, row.id)).toBe(true);
      on(homeB); await setRecord(place, id, { note: 'from B' });
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); await sync(cloud); }
      for (const h of [homeA, homeB]) { on(h); expect(rowsOf(id)).toEqual(['base', 'from B']); }
    });
  });

  it('keeps the local row in a conflict copy when both devices change the same row', async () => {
    const { cloud, id } = await cloudWithLedger();
    const row = await setRecord(place, id, { note: 'shared' });
    await twoDevices(cloud, id, async (on, homeA, homeB) => {
      on(homeA); await setRecord(place, id, { note: 'A says' }, row.id); await sync(cloud);
      on(homeB); await setRecord(place, id, { note: 'B says' }, row.id); await sync(cloud);
      expect(rowsOf(id)).toEqual(['A says', 'base']);
      const [copy] = conflictCopies(id);
      expect(readFileSync(join(tDir('tester'), 'WidgetData', id, copy), 'utf8')).toContain('B says');
    });
  });

  it('never puts records on a server that does not declare widget-data, and keeps them locally', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    cloud._paths = ['human', 'human-folder', 'agent-calendar'];
    const id = await ledger();
    await setRecord(place, id, { note: 'stays here' });
    const r = await sync(cloud);
    expect(r.error).toBeUndefined();
    expect([...cloud._puts.keys()].filter((k) => k.includes('WidgetData'))).toEqual([]);
    expect([...cloud._puts.keys()]).toContain('tester/Library/Widgets/ledger/manifest.json'); // 定义照常走 Library
    expect(rowsOf(id)).toEqual(['stays here']);
  });

  it('merges by rows on first contact when the server starts declaring widget-data after both devices recorded', async () => {
    const { cloud, id } = await cloudWithLedger();
    await twoDevices(cloud, id, async (on, homeA, homeB) => {
      cloud._paths = ['human', 'human-folder', 'agent-calendar'];
      for (const h of [homeA, homeB]) { on(h); rmSync(join(tDir('tester'), `.cloudsync-${agentSyncScope(cloud, 'u')}.json`), { force: true }); }
      cloud._rows.delete(`tester\0WidgetData/${id}/data.db`);
      on(homeA); await setRecord(place, id, { note: 'from A', place: 'Tokyo' }); // 两边各多一列、类型相同:日历那条「按类型对列」会把 mood 的值记到 place 上
      on(homeB); await setRecord(place, id, { note: 'from B', mood: 'ok' });
      cloud._paths = ['human', 'human-folder', 'agent-calendar', 'widget-data'];
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); await sync(cloud); }
      const db = JSON.parse(readFileSync(dataOf(id), 'utf8'));
      expect(db.rows.map((r: any) => r.cells).sort((a: any, b: any) => String(a.note).localeCompare(String(b.note)))).toEqual([{ note: 'base' }, { note: 'from A', place: 'Tokyo' }, { note: 'from B', mood: 'ok' }]);
    });
  });

  it('syncs records of user and project widgets through the human slot, by rows', async () => {
    await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
    const cloud = fakeCloud(['tester']);
    cloud._paths = ['human', 'human-folder', 'agent-calendar', 'widget-data'];
    setAgentSyncDefault(agentSyncScope(cloud, 'u')!, true);
    const { widget } = await createWidget(place, { name: 'shared', scope: 'user', entry: 'widget.html', content: '<p>x</p>' });
    const id = widget.manifest.id, rel = `WidgetData/${id}/data.db`;
    await setRecord(place, id, { note: 'base' });
    await sync(cloud);
    expect(cloud._rows.get(`__human__\0${rel}`)).toMatchObject({ isBinary: false });
    const homeA = home, homeB = mkdtempSync(join(tmpdir(), 'tangu-afs-b-'));
    const on = (h: string) => { process.env.TANGU_HOME = h; };
    const rows = () => (JSON.parse(readFileSync(join(humanDir(), rel), 'utf8')).rows as any[]).map((r) => r.cells.note).sort();
    try {
      on(homeB);
      await saveAgent({ slug: 'tester', name: 'Tester', systemPrompt: 'be helpful', cloudSync: true });
      setAgentSyncPermission('tester', agentSyncScope(cloud, 'u')!, true, true);
      setAgentSyncDefault(agentSyncScope(cloud, 'u')!, true);
      await sync(cloud);
      expect(rows()).toEqual(['base']);
      const addOffline = (note: string) => { const db = JSON.parse(readFileSync(join(humanDir(), rel), 'utf8')); db.rows.push({ id: `r_${note}`, cells: { note } }); writeFileSync(join(humanDir(), rel), JSON.stringify(db)); };
      addOffline('from B');
      on(homeA); addOffline('from A');
      for (const h of [homeA, homeB, homeA, homeB]) { on(h); await sync(cloud); }
      for (const h of [homeA, homeB]) { on(h); expect(rows()).toEqual(['base', 'from A', 'from B']); }
    } finally { on(homeA); rmSync(homeB, { recursive: true, force: true }); }
  });

  it('a restore on one device beats a stale purge on another that never saw it', async () => {
    const { cloud, id } = await cloudWithLedger();
    await twoDevices(cloud, id, async (on, homeA, homeB) => {
      on(homeA); await softDeleteWidget(place, id); await sync(cloud);
      on(homeB); await sync(cloud);
      expect(findWidgetByName(place, 'ledger')?.manifest.deletedAt).toBeTruthy();
      on(homeA); await restoreWidget(place, id); await sync(cloud); // 这台在第 29 天恢复
      on(homeB); expect(await purgeExpiredWidgets(Date.now() + 31 * 24 * 3600_000)).toBe(1); // 那台离线,第 31 天清掉了
      expect(findWidgetByName(place, 'ledger')).toBeNull();
      await sync(cloud);
      for (const h of [homeA, homeB]) {
        on(h); await sync(cloud);
        const w = findWidgetByName(place, 'ledger')!;
        expect(w.manifest.deletedAt).toBeUndefined();
        expect(readFileSync(join(w.dir, 'widget.html'), 'utf8')).toContain('<p>ledger</p>');
        expect(readRecords(w).rows.map((r) => r.cells.note)).toEqual(['base']);
      }
    });
  });
});
