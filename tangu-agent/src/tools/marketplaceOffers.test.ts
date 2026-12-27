import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), hostExec: true, installed: new Set<string>() as Set<string> | null, blocked: null as string | null, recorded: [] as string[], on: true, needs: [] as string[] }));
vi.mock('../seams/runtime.js', () => ({ isConfigured: () => true, deps: () => ({ profile: { capabilities: { hostExec: h.hostExec } }, brain: { marketplace: { list: h.list, detail: h.detail } } }) }));
vi.mock('../plugins/installedStoreEntries.js', () => ({ installedStoreSlugs: () => h.installed }));
vi.mock('../services/storeOffers.js', () => ({ reserveOffer: async (_u: string, _s: string, id: string) => { if (h.blocked === 'throw') throw new Error('locked'); if (!h.blocked) h.recorded.push(id); return h.blocked; } }));
vi.mock('../services/storeSettings.js', () => ({ storeSuggestionsOn: () => h.on }));
vi.mock('../services/storePicks.js', () => ({ noteNeed: async (_u: string, s: string, need: string) => { h.needs.push(`${s}:${need}`); }, needMet: async (_u: string, s: string) => { h.needs = h.needs.filter((n) => !n.startsWith(`${s}:`)); } }));
import { marketplaceProvider } from './builtin/marketplace.js';
import { marketplaceItemsOf } from '../shared/marketplace.js';

const item = (id: string, en: string, zh: string, more = {}) => ({ id, name: id.toUpperCase(), type: 'amadeus-plugin', source: 'zip', author: 'A', summary: '', tags: [], installSlug: `market-${id}`, storefront: { zh, en }, ...more });
const CARDS = item('cards', 'Turn notes into flashcards', '把笔记做成闪卡');
const ctx = { userId: 'u', sessionId: 's', client: 'desktop/2.15.14' } as any;
const tools = async () => await marketplaceProvider.tools({} as any) as any[];
beforeEach(() => { h.list.mockResolvedValue([CARDS, item('phone', 'Phone only', '手机', { platforms: ['android'] }), item('theme', 'A theme', '主题', { type: 'theme' })]); h.detail.mockResolvedValue(CARDS); h.hostExec = true; h.installed = new Set(); h.blocked = null; h.recorded = []; h.on = true; h.needs = []; });

describe('搜索', () => {
  it('结果弱时附精简目录:只有装得了的插件', async () => {
    const r = JSON.parse(await (await tools())[0].execute({ query: '翻译合同' }, ctx));
    expect(r.items).toEqual([]);
    expect(r.directory).toEqual(['cards | CARDS | Turn notes into flashcards']);
  });
  it('日常说法对得上用途就搜得到;字面没命中,目录照附,让模型再按意思看一遍', async () => {
    const r = JSON.parse(await (await tools())[0].execute({ query: '背单词' }, ctx));
    expect(marketplaceItemsOf(r).map((i) => i.id)).toEqual(['cards']);
    expect(r.directory).toEqual(['cards | CARDS | Turn notes into flashcards']);
  });
  it('命中够好、只搜技能、空查询时不附;运营写的用途参与匹配', async () => {
    const [search] = await tools();
    const hit = JSON.parse(await search.execute({ query: '闪卡 笔记' }, ctx));
    expect(marketplaceItemsOf(hit).map((i) => i.id)).toEqual(['cards']);
    expect(hit.directory).toBeUndefined();
    expect(JSON.parse(await search.execute({ query: '背单词', type: 'skill' }, ctx)).directory).toBeUndefined();
    expect(JSON.parse(await search.execute({ query: '' }, ctx)).directory).toBeUndefined();
  });
});

describe('没找到的需求', () => {
  const search = async (args: object, more: object = {}) => (await tools())[0].execute(args, { ...ctx, ...more });
  it('用户找插件而商店里没有:记下搜的词;有像的、只搜技能、Muse / 子代理 / 自动化 / 远端搜的都不记', async () => {
    await search({ query: '翻译合同' });
    expect(h.needs).toEqual(['s:翻译合同']);
    await search({ query: '背单词' }); await search({ query: '翻译合同', type: 'skill' }); await search({ query: '' });
    for (const more of [{ muse: true }, { subAgentDepth: 1 }, { automationOrigin: 'rule' }, { remote: { via: 'account' } }]) await search({ query: '查天气' }, more);
    h.hostExec = false; await search({ query: '查天气' });
    expect(h.needs).toEqual(['s:翻译合同']);
  });
  it('同一条对话后来找到了:划掉', async () => {
    await search({ query: '翻译合同' });
    await (await tools())[2].execute({ id: 'cards', asked: true }, ctx);
    expect(h.needs).toEqual([]);
  });
});

describe('推荐', () => {
  const recommend = async (args: object) => (await tools())[2].execute({ id: 'cards', ...args }, ctx);
  it('自己想到的:放行并记一笔;装过的或被闸住的不出卡', async () => {
    const shown = await recommend({});
    expect(marketplaceItemsOf(shown).map((i) => i.id)).toEqual(['cards']);
    expect(JSON.parse(shown).offer).toBe(true);
    expect(h.recorded).toEqual(['cards']);
    h.installed = new Set(['market-cards']);
    await expect(recommend({})).rejects.toThrow('already installed');
    h.installed = null; // 读不到装了什么:不主动推荐
    await expect(recommend({})).rejects.toThrow('could not be checked');
    h.installed = new Set(); h.blocked = 'enough.';
    await expect(recommend({})).rejects.toThrow('Not shown: enough.');
    h.blocked = 'throw';
    await expect(recommend({})).rejects.toThrow('could not be checked');
    h.blocked = null; h.on = false; // 用户关掉了推荐
    await expect(recommend({})).rejects.toThrow('turned plugin suggestions off');
    expect(h.recorded).toEqual(['cards']);
  });
  it('用户开口要的不过闸也不记,关了推荐也照给;云端引擎同样', async () => {
    h.on = false; h.blocked = 'enough.'; h.installed = new Set(['market-cards']);
    const asked = await recommend({ asked: true });
    expect(marketplaceItemsOf(asked)).toHaveLength(1);
    expect(JSON.parse(asked).offer).toBeUndefined();
    h.hostExec = false;
    expect(marketplaceItemsOf(await recommend({}))).toHaveLength(1);
    expect(h.recorded).toEqual([]);
  });
});
