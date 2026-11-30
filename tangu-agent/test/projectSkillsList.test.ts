/**
 * 输入框 `/` 技能选择器要看得到当前项目的技能(11-28):GET /agent/skills?sessionId= | ?projectPath=。
 * 不带参数 = 原来的全局清单(项目技能不在里面 —— 这正是用户看到的「项目技能没显示」);带本人会话 = 叠上那个项目的;
 * 别人的会话 / 没开过会话的文件夹 / 云端形态 / 远端设备指到家目录 都退回全局清单,不报错。
 * 列出来的 id 在 run(同一个 cwd)里 getLocalSkill 取得到 —— 选了才生效。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import express from 'express';
import { configureTangu, deps } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { createLocalMemoryBrain } from '../src/adapters/standalone/localMemoryBrain.js';
import { createLocalAssets } from '../src/adapters/standalone/localAssetsBrain.js';
import { query } from '../src/core/db.js';
import { runMigration } from '../src/db/migrate.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runWithRunCwd } from '../src/seams/runContext.js';
import { getLocalSkill } from '../src/skills/localSkills.js';
import assetsRouter from '../src/routes/assets.js';

let home: string, project: string, other: string, fresh: string, base: string, server: Server, database: { close(): void };
const previousHome = process.env.TANGU_HOME;
const SKILL_ID = 'local:proj-demo';

const skill = (root: string, name: string, description: string): void => {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody of ${name}.\n`);
};
const ids = async (qs = '', headers: Record<string, string> = {}): Promise<string[]> => {
  const r = await fetch(`${base}/agent/skills${qs}`, { headers: { Authorization: 'Bearer fixture', ...headers } });
  expect(r.status).toBe(200);
  return ((await r.json()).skills as Array<{ id: string }>).map((s) => s.id);
};

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'tangu-project-skills-'))); process.env.TANGU_HOME = home;
  project = join(home, 'project'); other = join(home, 'other'); fresh = join(home, 'fresh');
  for (const d of [project, other, fresh]) mkdirSync(d);
  skill(join(project, '.claude', 'skills'), 'proj-demo', 'Project only demo');
  skill(join(other, '.agents', 'skills'), 'other-demo', 'Belongs to another project');
  skill(join(fresh, '.claude', 'skills'), 'fresh-demo', 'Folder with no session yet');
  // 项目里一个技能文件夹是真的,SKILL.md 却软链到项目外(fresh 那个项目里)。整个文件夹是软链的扫描器本来就跳过。
  mkdirSync(join(project, '.claude', 'skills', 'linked-out'));
  symlinkSync(join(fresh, '.claude', 'skills', 'fresh-demo', 'SKILL.md'), join(project, '.claude', 'skills', 'linked-out', 'SKILL.md'));
  const { host, db } = createSqliteHost({ dataDir: join(home, 'db'), localToken: 'fixture', userId: 'owner' }); database = db;
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({
    host,
    brain: { memory: createLocalMemoryBrain({ deviceId: 'fixture' }), assets: createLocalAssets({} as any, false) } as any,
    billing: {} as any,
    profile: createTanguProfile({ sandboxMode: 'none' }),
  });
  await runMigration();
  const insert = (id: string, user: string, projectPath: string | null, cfg: Record<string, unknown> | null) => query(
    'INSERT INTO chat_sessions (id, user_id, app_id, kind, project_path, projectless, agent_config) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, user, 'tangu', 'user', projectPath, projectPath ? 0 : 1, cfg ? JSON.stringify(cfg) : null],
  );
  await insert('mine', 'owner', project, { execMode: 'host', cwd: project });
  await insert('mine-path-only', 'owner', project, null);
  await insert('mine-other', 'owner', other, { execMode: 'host', cwd: other });
  await insert('theirs', 'someone', fresh, { execMode: 'host', cwd: fresh });
  await insert('home-cwd', 'owner', null, { execMode: 'host', cwd: home.split('/').slice(0, 3).join('/') });
  const app = express(); app.use(express.json()); app.use(assetsRouter);
  server = app.listen(0, '127.0.0.1'); await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  database?.close(); rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = previousHome;
});

describe('GET /agent/skills 带项目', () => {
  it('不带参数:全局清单里没有项目技能(复现)', async () => {
    expect(await ids()).not.toContain(SKILL_ID);
  });

  it('带本人会话:叠上那个项目的技能,换会话就换成那个项目的', async () => {
    const mine = await ids('?sessionId=mine');
    expect(mine).toContain(SKILL_ID);
    expect(mine).not.toContain('local:other-demo');
    const switched = await ids('?sessionId=mine-other');
    expect(switched).toContain('local:other-demo');
    expect(switched).not.toContain(SKILL_ID);
    // 会话行没有 agent_config.cwd 时退 project_path
    expect(await ids('?sessionId=mine-path-only')).toContain(SKILL_ID);
    // 带 agentSlug 也照样叠上
    expect(await ids('?sessionId=mine&agentSlug=xyra')).toContain(SKILL_ID);
  });

  it('项目技能在清单里带 project: true(桌面据此把钉选芯片绑在项目上),全局的不带', async () => {
    const r = await fetch(`${base}/agent/skills?sessionId=mine`, { headers: { Authorization: 'Bearer fixture' } });
    const list = (await r.json()).skills as Array<{ id: string; project?: boolean }>;
    expect(list.find((x) => x.id === SKILL_ID)?.project).toBe(true);
    expect(list.filter((x) => x.id !== SKILL_ID && x.id !== 'local:linked-out').every((x) => x.project === undefined)).toBe(true);
  });

  it('列出来的 id 在同一 cwd 的 run 里取得到(选了才生效)', async () => {
    const got = await runWithRunCwd(project, () => getLocalSkill(SKILL_ID));
    expect(got?.name).toBe('proj-demo');
    // 带上项目来源标记:skillLoadout 据此不把它物化进账号云盘
    expect((got as { projectScoped?: boolean } | null)?.projectScoped).toBe(true);
  });

  it('别人的会话 / 不存在的会话 → 全局清单,不报错', async () => {
    expect(await ids('?sessionId=theirs')).not.toContain('local:fresh-demo');
    expect(await ids('?sessionId=nope')).not.toContain(SKILL_ID);
  });

  it('新对话页 projectPath:只认本人会话行上出现过的项目', async () => {
    expect(await ids(`?projectPath=${encodeURIComponent(project)}`)).toContain(SKILL_ID);
    // 只有别人的会话在这个文件夹里 / 从没开过会话 → 不认
    expect(await ids(`?projectPath=${encodeURIComponent(fresh)}`)).not.toContain('local:fresh-demo');
    expect(await ids('?projectPath=relative/path')).not.toContain(SKILL_ID);
    // 同时给了 sessionId,以会话为准
    expect(await ids(`?sessionId=mine-other&projectPath=${encodeURIComponent(project)}`)).not.toContain(SKILL_ID);
  });

  it('远端设备:会话目录过契约 C8(家目录这类不认),普通项目照常', async () => {
    const REMOTE = { 'x-forsion-remote': 'lan' };
    expect(await ids('?sessionId=mine', REMOTE)).toContain(SKILL_ID);
    expect(await ids('?sessionId=home-cwd', REMOTE)).not.toContain(SKILL_ID);
    // 软链指出项目目录的项目技能:本机照 run 的口径列,远端设备不给
    expect(await ids('?sessionId=mine')).toContain('local:linked-out');
    expect(await ids('?sessionId=mine', REMOTE)).not.toContain('local:linked-out');
  });

  it('云端形态(无 hostExec)不扫用户磁盘', async () => {
    const caps = deps().profile.capabilities as { hostExec: boolean };
    const was = caps.hostExec;
    caps.hostExec = false;
    try { expect(await ids('?sessionId=mine')).not.toContain(SKILL_ID); }
    finally { caps.hostExec = was; }
  });
});
