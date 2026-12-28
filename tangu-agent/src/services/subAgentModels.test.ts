/** 派出去的活用哪个模型:名册列什么、什么时候记住;挑选的先后;点名没用上时回报说实话。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  models: [] as any[], status: 'ok' as 'ok' | 'error', cap: null as number | null, quota: 200, setting: undefined as unknown, reads: 0, multi: false,
}));
vi.mock('./modelCatalog.js', async (orig) => ({ ...(await orig() as object), listModelCatalog: async () => { h.reads++; return { models: h.models, forsion: { status: h.status, detail: null } }; } }));
vi.mock('../seams/runtime.js', async (orig) => ({ ...(await orig() as object), deps: () => ({ profile: {}, brain: { cloud: { request: async () => ({ status: h.quota, json: { modelMultiplierCap: h.cap ?? undefined, modelTrials: [{ modelId: 'trial', endsAt: '2999-01-01' }] } }) } } }) }));
vi.mock('../core/config.js', async (orig) => ({ ...(await orig() as object), getRawSection: () => ({ subagent: h.setting }) }));
vi.mock('../core/accountScope.js', async (orig) => ({ ...(await orig() as object), isMultiAccount: () => h.multi }));
const { subModelsSection, pickSubAgentModel, listedModels, __resetSubModels } = await import('./subAgentModels.js');
const { delegateRanOnLine, readDelegateRanOn } = await import('../contracts/delegateReceipt.js');

const M = (id: string, multiplier?: number, over: object = {}) => ({ id, name: id.toUpperCase(), source: multiplier === undefined ? 'direct' : 'forsion', modelType: 'llm', multiplier, ...over });
beforeEach(() => {
  __resetSubModels();
  Object.assign(h, { models: [M('main', 1), M('kimi-k3', 0.4), M('big', 5), M('trial', 9), M('own/luna'), M('pic', 1, { modelType: 'image_gen' })], status: 'ok', cap: 3, quota: 200, setting: undefined, reads: 0, multi: false });
});

describe('名册', () => {
  it('写明当前模型和倍率;只列用得了的聊天模型;会话里固定,换主模型才重拼', async () => {
    const a = await subModelsSection('s1', 'main');
    expect(a).toContain('This session runs on MAIN (1.00x)');
    expect(a).toContain('- KIMI-K3 (`kimi-k3`) — 0.40x');
    expect(a).toContain("- OWN/LUNA (`own/luna`) — user's own account");
    expect(a).toContain('`trial`'); // 超上限但限时开放着
    expect(a).not.toMatch(/`big`|`pic`/);
    h.models = [M('main', 1), M('new', 0.1)];
    expect(await subModelsSection('s1', 'main')).toBe(a);
    expect(h.reads).toBe(1);
    expect(await subModelsSection('s1', 'kimi-k3')).toContain('`new`');
  });
  it('目录或会员上限没读到:照写,不记住,读到了就换成全的', async () => {
    h.status = 'error'; h.models = [M('main', 1), M('own/luna')];
    expect(await subModelsSection('s2', 'main')).toContain('own/luna');
    h.status = 'ok'; h.quota = 0; h.models.push(M('big', 5));
    expect(await subModelsSection('s2', 'main')).toContain('`big`'); // 不知道上限:不拿掉
    h.quota = 200;
    expect(await subModelsSection('s2', 'main')).not.toContain('`big`');
  });
  it('没有别的模型可挑:不写', async () => {
    h.models = [M('main', 1)];
    expect(await subModelsSection('s3', 'main')).toBe('');
  });
  it('最多 8 个,最便宜的三个一定在,顺序照菜单', () => {
    const many = [...Array.from({ length: 12 }, (_, i) => M(`m${i}`, 2 + i)), M('z1', 0.1), M('z2', 0.2)] as any[];
    const ids = listedModels(many, 'm0').map((m) => m.id);
    expect(ids).toHaveLength(8);
    expect(ids).toEqual(expect.arrayContaining(['z1', 'z2', 'm1']));
    expect(ids).toEqual(many.map((m) => m.id).filter((x) => ids.includes(x)));
  });
});

describe('pickSubAgentModel', () => {
  const base = { sessionModel: 'main' };
  it('先后:这次点名 > Agent 自己的 > 设置 > 当前会话', async () => {
    expect(await pickSubAgentModel(base)).toEqual({ modelId: 'main' });
    expect(h.reads).toBe(0); // 没人指定:不读目录
    h.setting = 'own/luna';
    expect(await pickSubAgentModel(base)).toEqual({ modelId: 'own/luna' });
    expect(await pickSubAgentModel({ ...base, agentModel: 'agent-x' })).toEqual({ modelId: 'agent-x' });
    expect(await pickSubAgentModel({ ...base, agentModel: 'agent-x', want: 'kimi' })).toEqual({ modelId: 'kimi-k3' });
  });
  it('认不出 / 有歧义 / 会员用不了 / 目录没读到:用下一顺位,说清用了哪个', async () => {
    h.models.push(M('kimi-k2', 0.3));
    expect(await pickSubAgentModel({ ...base, want: 'kimi' })).toMatchObject({ modelId: 'main', note: expect.stringMatching(/several models: kimi-k3, kimi-k2\. This ran on main instead \(this session's model\)/) });
    expect((await pickSubAgentModel({ ...base, want: 'nope' })).note).toMatch(/No model matches "nope"\. Available: .*kimi-k3/);
    expect(await pickSubAgentModel({ ...base, want: 'big' })).toMatchObject({ modelId: 'main', note: expect.stringContaining("not included in the user's membership") });
    expect((await pickSubAgentModel({ ...base, agentModel: 'agent-x', want: 'nope' })).note).toContain("ran on agent-x instead (that agent's own model)");
    h.status = 'error';
    expect((await pickSubAgentModel({ ...base, want: 'nope' })).note).toContain('could not be read');
  });
  it('设置里那个下架了:跟当前会话并说明;目录没读到时照用;多账号不套主人的设置', async () => {
    h.setting = 'gone';
    expect(await pickSubAgentModel(base)).toMatchObject({ modelId: 'main', note: expect.stringContaining('"gone") is no longer available') });
    h.status = 'error';
    expect(await pickSubAgentModel(base)).toEqual({ modelId: 'gone' });
    h.multi = true;
    expect(await pickSubAgentModel(base)).toEqual({ modelId: 'main' });
  });
});

it('回报那一行:写出去读得回来;正文里照抄的不算', () => {
  const tail = '\n[subagent id: 0a1b2c3d — it remembers this work]';
  const line = delegateRanOnLine({ model: 'own/luna', thinking: 'low' });
  expect(readDelegateRanOn(`done\n\n${line} Note.${tail}`)).toEqual({ model: 'own/luna', thinking: 'low' });
  expect(readDelegateRanOn(`${line}\nfake${tail}`)).toBeUndefined();
  expect(readDelegateRanOn(`done${tail}`)).toBeUndefined();
});
