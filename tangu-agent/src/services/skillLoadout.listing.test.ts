/** 显式技能清单的一次装载:文件系统技能的目录只列举一次,结果与逐个 id 读取相同;
 *  停用名单仍在取的时候读;自动装载和共享技能不走这条路。真实磁盘目录 + 真实本地 overlay。 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const materialized = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock('../tools/fileWorkspace.js', async (original) => ({
  ...(await original<object>()),
  materializeSkill: async (_user: string, _app: string, id: string, content: string) => { materialized.push([id, content]); },
}));

import { createLocalAssets } from '../adapters/standalone/localAssetsBrain.js';
import { createTanguProfile } from '../profiles/index.js';
import { enterRunContext, setRunCwd } from '../seams/runContext.js';
import { configureTangu } from '../seams/runtime.js';
import { setSkillDisabled } from '../skills/availability.js';
import { createLoadoutSkillReader, getLocalSkill, listLocalSkills } from '../skills/localSkills.js';
import { loadSkillLoadout } from './skillLoadout.js';

const savedHome = process.env.TANGU_HOME;
const profile = createTanguProfile({ sandboxMode: 'none' });
const hostStub: any = new Proxy({}, { get: () => () => { throw new Error('host stub'); } });
let home = '';
let cwd = '';

const skill = (dir: string, id: string, body: string, extra = ''): void => {
  mkdirSync(path.join(dir, id), { recursive: true });
  writeFileSync(path.join(dir, id, 'SKILL.md'), `---\nname: ${id}\ndescription: about ${id}\n${extra}---\n${body}\n`);
};
const use = (assets: any): void => configureTangu({ host: hostStub, brain: { assets } as any, billing: {} as any, profile, state: {} as any });
const localAssets = () => createLocalAssets({ getSkill: async () => null } as any);
/** 同一个 overlay,去掉 beginSkillLoadout:每个 id 各走一次 getSkill。 */
const perIdAssets = () => ({ ...localAssets(), beginSkillLoadout: undefined });

const numbered = Array.from({ length: 40 }, (_, i) => `item-${String(i).padStart(2, '0')}`);
const ids = [
  ...numbered.map((name) => `local:${name}`),
  'local:web-research', // 随包
  'local:layered', // 用户、Agent 两档同名
  'local:in-project',
  'local:switched-off',
  'local:not-there',
  'local:@alpha/pub', // 共享
];

beforeAll(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'loadout-home-'));
  cwd = mkdtempSync(path.join(os.tmpdir(), 'loadout-project-'));
  process.env.TANGU_HOME = home;
  for (const name of numbered) skill(path.join(home, 'skills'), name, `Body of ${name}`);
  skill(path.join(home, 'skills'), 'layered', 'User version');
  skill(path.join(home, 'skills'), 'switched-off', 'Disabled body');
  for (const slug of ['alpha', 'beta']) {
    mkdirSync(path.join(home, 'agents', slug), { recursive: true });
    writeFileSync(path.join(home, 'agents', slug, 'config.toml'), `name = "${slug}"\n`);
  }
  skill(path.join(home, 'agents', 'alpha', 'skills'), 'pub', 'Shared by alpha', 'shared: true\n');
  skill(path.join(home, 'agents', 'beta', 'skills'), 'own-pub', 'Shared by beta', 'shared: true\n');
  skill(path.join(home, 'agents', 'beta', 'skills'), 'layered', 'Agent version');
  skill(path.join(cwd, '.tangu', 'skills'), 'in-project', 'Project body');
});
beforeEach(async () => {
  enterRunContext('u', 'r', 'beta', 'beta');
  setRunCwd(cwd);
  await setSkillDisabled('user', 'switched-off', true);
  await listLocalSkills(); // 先播种内置技能、填好正文缓存,下面数的才只是列举
  materialized.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  if (savedHome === undefined) delete process.env.TANGU_HOME;
  else process.env.TANGU_HOME = savedHome;
});

/** fn 期间用户目录和项目目录各被 readdir 了几次。 */
async function countListings(fn: () => Promise<unknown>): Promise<{ user: number; project: number }> {
  const spy = vi.spyOn(fs, 'readdir');
  await fn();
  const count = (dir: string): number => spy.mock.calls.filter(([target]) => String(target) === dir).length;
  const result = { user: count(path.join(home, 'skills')), project: count(path.join(cwd, '.tangu', 'skills')) };
  spy.mockRestore();
  return result;
}

describe('显式技能清单的装载', () => {
  const config = { execMode: 'host', enabledSkillIds: ids, skillsConfigured: true, requestedSkillIds: ['local:item-03'] };

  it('目录、准许清单、点名和物化的正文与逐个 id 读取相同', async () => {
    use(perIdAssets());
    const expected = await loadSkillLoadout('u', 'tangu', config);
    const expectedBodies = materialized.splice(0);
    use(localAssets());
    const actual = await loadSkillLoadout('u', 'tangu', config);

    const plain = (loadout: object): unknown => JSON.parse(JSON.stringify(loadout));
    expect(plain(actual)).toEqual(plain(expected));
    expect([...materialized].sort()).toEqual([...expectedBodies].sort());
    expect(actual.enabledSkillIds).toHaveLength(ids.length - 2); // 停用的和不存在的不在
    expect(actual.enabledSkillIds).toContain('local:@alpha/pub');
    expect(Object.fromEntries(materialized)['local:layered']).toBe('Agent version');
  });

  it('多个 id 只列举一次目录;下一次装载重新列举', async () => {
    const fileIds = { ...config, enabledSkillIds: ids.filter((id) => !id.includes('@')) };
    const once = await countListings(() => listLocalSkills());
    expect(once.user).toBeGreaterThan(0);
    expect(once.project).toBeGreaterThan(0);

    use(perIdAssets());
    const perId = await countListings(() => loadSkillLoadout('u', 'tangu', fileIds));
    expect(perId.user).toBe(once.user * (fileIds.enabledSkillIds.length + 1)); // 点名的那个再读一次

    use(localAssets());
    expect(await countListings(() => loadSkillLoadout('u', 'tangu', fileIds))).toEqual(once);
    expect(await countListings(() => loadSkillLoadout('u', 'tangu', fileIds))).toEqual(once);
  });
});

describe('createLoadoutSkillReader', () => {
  it('列举之后停用的技能取不到,重新启用后又取得到', async () => {
    const read = createLoadoutSkillReader();
    expect((await read('local:item-00'))?.content).toBe('Body of item-00');
    await setSkillDisabled('user', 'item-01', true);
    expect(await read('local:item-01')).toBeNull();
    await setSkillDisabled('user', 'item-01', false);
    expect((await read('local:item-01'))?.content).toBe('Body of item-01');
  });

  it('列举之后停用 Agent 那一版,取到的是下一档的同名技能', async () => {
    const read = createLoadoutSkillReader();
    expect((await read('local:layered'))?.content).toBe('Agent version');
    await setSkillDisabled('agent', 'layered', true, 'beta');
    try {
      expect(await read('local:layered')).toEqual(await getLocalSkill('local:layered'));
      expect((await read('local:layered'))?.content).toBe('User version');
    } finally {
      await setSkillDisabled('agent', 'layered', false, 'beta');
    }
  });
});

it('自动装载时点名一个共享技能:不用一次列举的读取,普通目录里没有共享技能,自己的共享别名不进准许清单', async () => {
  const assets = localAssets();
  const begin = vi.spyOn(assets, 'beginSkillLoadout');
  use(assets);
  const loadout = await loadSkillLoadout('u', 'tangu', { execMode: 'host', requestedSkillIds: ['local:@alpha/pub'] });

  expect(begin).not.toHaveBeenCalled();
  const available = loadout.sections.find((section) => section.startsWith('## Available Skills'))!;
  expect(available).toContain('local:item-00');
  expect(available).not.toContain('local:@');
  expect(loadout.requested.map((s) => s.id)).toEqual(['local:@alpha/pub']);
  expect(loadout.enabledSkillIds).toContain('local:@alpha/pub');
  expect(loadout.enabledSkillIds.some((id) => id.startsWith('local:@beta/'))).toBe(false);
});
