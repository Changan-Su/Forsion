/**
 * skillLoadout — /skill 经 requestedSkillIds 的「加性」语义(回归「点选一个技能其它都不识别」的 bug):
 * 指定一个技能不会收窄目录(其它技能仍在 enabledSkillIds 与 deferred 目录里)。
 * 参考 Hermes:指定技能走「指针」(进 requested,**不内联正文进 system**),强指令由 agentLoop 拼到
 * 尾部 user 消息、正文经 use_skill 取回——故 /skill 不改 system 前缀,缓存照常命中。
 * 无网络:fake brain.assets 经 configureTangu 注入。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { loadSkillLoadout } from '../src/services/skillLoadout.js';
import { SHARED_SKILL_ID_RE } from '../src/skills/localSkills.js';

const profile = createTanguProfile({ sandboxMode: 'none' });
const hostStub: any = new Proxy({}, { get: () => () => { throw new Error('host stub'); } });

const CATALOG = [
  { id: 'local:foo', name: 'Foo', description: 'foo skill', content: 'FOO BODY' },
  { id: 'local:bar', name: 'Bar', description: 'bar skill', content: 'BAR BODY' },
  { id: 'local:baz', name: 'Baz', description: 'baz skill', content: 'BAZ BODY' },
];

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tangu-skill-'));
  process.env.TANGU_HOME = home;
  const assets: any = {
    listSkills: async () => CATALOG.map(({ id, name, description }) => ({ id, name, description })),
    getSkill: async (id: string) => CATALOG.find((s) => s.id === id) || null,
  };
  // materializeSkill 经 cloudStorageService(host)写盘——本测无 host,故其 promise 会 reject,
  // 但 skillLoadout 内 `void materializeSkill(...).catch(()=>{})` 已吞掉,返回值不受影响。
  configureTangu({ host: hostStub, brain: { assets } as any, billing: {} as any, profile, state: {} as any });
});

afterEach(() => {
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('loadSkillLoadout — requestedSkillIds 加性(指针,不内联正文进 system)', () => {
  it('host 默认(无显式技能):全部本地技能进 deferred 目录,无 requested', async () => {
    const { enabledSkillIds, sections, requested } = await loadSkillLoadout('u', 'tangu', { execMode: 'host' });
    // 09-22 起 host 默认目录还追加别的 agent 开了共享的技能(id `local:@owner/name`;coding 的包内置技能随包就开着共享,
    // 不看 TANGU_HOME)。自己的三个仍须一个不少,多出来的只许是借用池里的形状。
    const [own, borrowed] = [[...enabledSkillIds].filter((id) => !id.startsWith('local:@')).sort(), [...enabledSkillIds].filter((id) => id.startsWith('local:@'))];
    expect(own).toEqual(['local:bar', 'local:baz', 'local:foo']);
    expect(borrowed.every((id) => SHARED_SKILL_ID_RE.test(id))).toBe(true);
    expect(sections.join('\n')).toContain('Available Skills');
    expect(requested).toEqual([]);
  });

  it('指定 foo:不收窄目录;foo 进 requested(指针),正文不进 system;bar/baz 仍在 deferred', async () => {
    const { enabledSkillIds, sections, requested } = await loadSkillLoadout('u', 'tangu', {
      execMode: 'host',
      requestedSkillIds: ['local:foo'],
    });
    // 其它技能没被收窄掉:全部仍在可用集
    expect([...enabledSkillIds].sort()).toEqual(['local:bar', 'local:baz', 'local:foo']);
    // foo 走指针(requested),不再内联正文进 system(正文由 use_skill 取回、落尾部)
    expect(requested.map((r) => r.id)).toEqual(['local:foo']);
    const text = sections.join('\n');
    expect(text).not.toContain('FOO BODY');         // 不再内联正文进 system
    expect(text).not.toContain('用户本轮指定技能');   // 强指令改由 agentLoop 拼到尾部 user 消息
    expect(text).toContain('Available Skills');      // 其余技能仍在 deferred 目录
    expect(text).toContain('local:bar');
    expect(text).toContain('local:baz');
    expect(text).not.toContain('local:foo');         // foo 已从 deferred 摘除(避免与尾部指令重复)
  });

  it('cloud 会话(无默认目录):requestedSkillIds 仍并入可用集 + 进 requested(指针),不内联正文', async () => {
    const { enabledSkillIds, sections, requested } = await loadSkillLoadout('u', 'tangu', {
      execMode: 'sandbox',
      requestedSkillIds: ['local:foo'],
    });
    expect(enabledSkillIds).toContain('local:foo');
    expect(requested.map((r) => r.id)).toEqual(['local:foo']);
    expect(sections.join('\n')).not.toContain('FOO BODY');
  });
});

describe('loadSkillLoadout — 技能段不因单轮配置不完整而消失(host 兜底)', () => {
  it('execMode 缺失(未回填)→ 仍兜底列出全部本地技能(修「装完技能本轮技能段消失」)', async () => {
    const { enabledSkillIds, sections } = await loadSkillLoadout('u', 'tangu', {});
    expect([...enabledSkillIds].sort()).toEqual(['local:bar', 'local:baz', 'local:foo']);
    expect(sections.join('\n')).toContain('Available Skills');
  });

  it('enabledSkillIds 为空数组 → 按「未配置」处理,host 仍列全部(空列表不再清空技能段)', async () => {
    const { enabledSkillIds, sections } = await loadSkillLoadout('u', 'tangu', { execMode: 'host', enabledSkillIds: [] });
    expect([...enabledSkillIds].sort()).toEqual(['local:bar', 'local:baz', 'local:foo']);
    expect(sections.join('\n')).toContain('Available Skills');
  });

  it('云端沙箱(sandbox)无显式技能 → 不在此列本地技能段(仍走云端技能)', async () => {
    const { sections } = await loadSkillLoadout('u', 'tangu', { execMode: 'sandbox' });
    expect(sections.join('\n')).not.toContain('Available Skills');
  });

  it('显式非空 enabledSkillIds 仍精确生效(只列点名的)', async () => {
    const { enabledSkillIds } = await loadSkillLoadout('u', 'tangu', { execMode: 'host', enabledSkillIds: ['local:foo'] });
    expect(enabledSkillIds).toEqual(['local:foo']);
  });
});

describe('loadSkillLoadout — 指定清单与「全部」只差列哪些,列法一样(反馈 6a239e58:清单模式整篇内联 → system 164KB)', () => {
  const own = (sections: string[]) => sections.filter((s) => s.startsWith('## Available Skills'));

  it('同一批技能:指定清单产出的目录段与「全部」逐字节相同,正文一篇都不进 system', async () => {
    const auto = await loadSkillLoadout('u', 'tangu', { execMode: 'host' });
    const picked = await loadSkillLoadout('u', 'tangu', { execMode: 'host', enabledSkillIds: CATALOG.map((s) => s.id) });
    expect(own(picked.sections)).toEqual(own(auto.sections));
    expect(own(picked.sections)).toHaveLength(1);
    const text = picked.sections.join('\n');
    for (const body of ['FOO BODY', 'BAR BODY', 'BAZ BODY']) expect(text).not.toContain(body);
    expect(text).not.toContain('## Skill Instructions');
  });

  it('清单只收窄目录:没点名的不列、不放行', async () => {
    const { enabledSkillIds, sections } = await loadSkillLoadout('u', 'tangu', { execMode: 'host', enabledSkillIds: ['local:foo', 'local:gone'] });
    expect(enabledSkillIds).toEqual(['local:foo']); // missing records must not expose a loader
    expect(sections).toHaveLength(1);
    expect(sections[0]).toContain('- Foo (id: `local:foo`) — foo skill');
    expect(sections[0]).not.toContain('local:bar');
    expect(sections[0]).not.toContain('local:gone'); // 盘上已不存在的 id 不进目录
  });
});

describe('loadSkillLoadout — coding 预设技能目录降位(07-30:WB-Bench 80/80 反射式装载=错误路由)', () => {
  it('coding:目录带「last resort」降位行;非 coding 文本逐字节零变化', async () => {
    const coding = await loadSkillLoadout('u', 'tangu', { execMode: 'host', preset: 'coding' });
    expect(coding.sections.join('\n')).toContain('last resort');
    const normal = await loadSkillLoadout('u', 'tangu', { execMode: 'host' });
    expect(normal.sections.join('\n')).not.toContain('last resort');
    // 非 coding 的目录段与降位行无关的部分保持原措辞(回归防线)
    expect(normal.sections.join('\n')).toContain('No need to call it for unrelated simple questions.');
  });
});

// 11-23:frontmatter disable-model-invocation: true(Claude Code 的「只许用户点名」)。不进模型看到的目录、不进巡检 catalog;
// 准许清单照旧带着它(use_skill 对照用户这一轮点名的 requested 拒绝模型自己装载);/skill 点名照常进 requested。
describe('loadSkillLoadout — 只许用户点名的技能不进目录', () => {
  const FLAGGED = [...CATALOG, { id: 'local:setup', name: 'Setup', description: 'one-time setup', content: 'SETUP BODY', disableModelInvocation: true }];
  beforeEach(() => {
    const assets: any = {
      listSkills: async () => FLAGGED.map(({ content: _c, ...s }) => s),
      getSkill: async (id: string) => FLAGGED.find((s) => s.id === id) || null,
    };
    configureTangu({ host: hostStub, brain: { assets } as any, billing: {} as any, profile, state: {} as any });
  });

  it('全部模式与指定清单:目录与 catalog 里都没有它,准许清单里还在', async () => {
    for (const cfg of [{ execMode: 'host' }, { execMode: 'host', enabledSkillIds: FLAGGED.map((s) => s.id) }]) {
      const { enabledSkillIds, sections, catalog } = await loadSkillLoadout('u', 'tangu', cfg);
      expect(enabledSkillIds).toContain('local:setup');
      expect(sections.join('\n')).not.toContain('local:setup');
      expect(sections.join('\n')).toContain('local:foo');
      expect(catalog.map((c) => c.id)).not.toContain('local:setup');
    }
  });

  it('用户 /skill 点了它:进 requested(尾部强指令照常),仍不进目录', async () => {
    const { requested, sections } = await loadSkillLoadout('u', 'tangu', { execMode: 'host', requestedSkillIds: ['local:setup'] });
    expect(requested.map((r) => r.id)).toEqual(['local:setup']);
    expect(sections.join('\n')).not.toContain('local:setup');
  });
});

describe('私聊主对话只派活:工具只有后台任务有的技能', () => {
  const view = (...names: string[]): any => ({ has: (n: string) => names.includes(n), pluginAvailable: () => true });
  const DATA = { id: 'local:data-analysis-python', name: 'Data', description: 'analyze', content: 'BODY', is_builtin: true };
  const load = (extra: any, task?: any) => loadSkillLoadout('u', 'tangu', { execMode: 'host', ...extra }, undefined, view('use_skill'), task);
  beforeEach(() => { CATALOG.push(DATA as any); });
  afterEach(() => { CATALOG.splice(CATALOG.indexOf(DATA as any), 1); });

  it('目录里照列并标明交给后台任务;不给任务工具面时照旧不列', async () => {
    const assets: any = { listSkills: async () => CATALOG, getSkill: async (id: string) => CATALOG.find((s) => s.id === id) || null };
    configureTangu({ host: hostStub, brain: { assets } as any, billing: {} as any, profile, state: {} as any });
    const row = (r: any) => r.sections.join('\n').split('\n').find((l: string) => l.includes(DATA.id));
    expect(row(await load({}, view('use_skill', 'run_python')))).toContain('needs a background task');
    expect(row(await load({}))).toBeUndefined();
    expect(row(await load({}, view('use_skill')))).toBeUndefined();
  });

  it('点名时不报不可用:任务装得了的交给任务装,不在装备里的标明任务装不了', async () => {
    const asked = { requestedSkillIds: [DATA.id] };
    const own = await load({ ...asked, enabledSkillIds: [DATA.id] }, view('use_skill', 'run_python'));
    expect(own.requestedIssues).toBeUndefined();
    expect(own.requested).toMatchObject([{ id: DATA.id, taskOnly: true, taskLoads: true }]);
    const extra = await load({ ...asked, enabledSkillIds: ['local:foo'] }, view('use_skill', 'run_python'));
    expect(extra.requested).toMatchObject([{ id: DATA.id, taskOnly: true, taskLoads: false }]);
    expect((await load(asked)).requestedIssues).toEqual(['unavailable']);
  });
});
