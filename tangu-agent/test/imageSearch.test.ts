import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchPublic = vi.hoisted(() => vi.fn());
vi.mock('../src/core/util/publicHttp.js', async (orig) => ({ ...(await orig<object>()), fetchPublic }));

import { Readable } from 'node:stream';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { imageSearchProvider } from '../src/tools/builtin/imageSearch.js';
import { imageSearchReady } from '../src/services/imageSearch.js';
import { listDeferredTools } from '../src/tools/registry.js';

const gif = (n: number) => Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, n]), Buffer.from([0x3b])]);
const pages: Record<string, { status?: number; body?: Buffer; length?: number }> = {};
const hit = (n: number, over: object = {}) => ({ title: `图 ${n}`, pageUrl: `https://site${n}.com/p`, site: `站${n}`, imageUrl: `https://tmp/${n}`, originalUrl: `https://site${n}.com/${n}.gif`, thumbnailUrl: `https://tmp/t${n}`, ...over });
let hits: any[] = [];
let can: any;
const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
const profile = createTanguProfile({ sandboxMode: 'none' });
const searchImages = vi.fn(async () => ({ provider: 'deepseek', images: hits }));
const tool = imageSearchProvider.tools()[0]!;
const shown: any[] = [];
const ctx = (over: object = {}): any => ({ userId: 'u', sessionId: 's', appId: 'tangu', profile, execMode: 'host', cwd: '/tmp', unlockTools: () => {}, imageSearch: true, displayFile: (f: any) => shown.push(f), ...over });

beforeEach(() => {
  for (const k of Object.keys(pages)) delete pages[k];
  shown.length = 0; hits = []; can = async () => true;
  searchImages.mockClear(); fetchPublic.mockReset();
  fetchPublic.mockImplementation(async (url: string) => {
    const p = pages[url];
    if (!p) throw new Error('unreachable');
    const body = Readable.from(p.body?.length ? [p.body] : []);
    return { status: p.status ?? 200, headers: p.length ? { 'content-length': String(p.length) } : {}, body, raw: { complete: true, destroyed: false }, destroy: () => body.destroy(), finalUrl: new URL(url) };
  });
  configureTangu({ host: stub, billing: stub, profile, brain: { search: { runSearch: vi.fn(), searchImages, canSearchImages: () => can() } } as any });
});

describe('image_search', () => {
  it('没有能搜图的源就不进工具目录;有才进', () => {
    const names = (c: any) => listDeferredTools(c, { canUnlock: true }).map((t) => t.name);
    expect(names(ctx({ imageSearch: undefined }))).not.toContain('image_search');
    expect(names(ctx())).toContain('image_search');
  });

  it('imageSearchReady:源说有才有;抛错、卡住、没这个方法都当没有', async () => {
    expect(await imageSearchReady()).toBe(true);
    can = async () => { throw new Error('offline'); };
    expect(await imageSearchReady()).toBe(false);
    can = () => new Promise(() => {});
    expect(await imageSearchReady()).toBe(false);
    configureTangu({ host: stub, billing: stub, profile, brain: { search: { runSearch: vi.fn() } } as any });
    expect(await imageSearchReady()).toBe(false);
  });

  it('按名次摆图,取不回来 / 不是图 / 太大 / 重复的跳过,用后面的补;字节随消息走,带来源网页', async () => {
    hits = [hit(1), hit(2), hit(3), hit(4), hit(5), hit(6)];
    pages['https://tmp/1'] = { body: Buffer.from('<html>不是图</html>') };
    pages['https://site1.com/1.gif'] = { body: gif(1) };           // 临时外链坏了 → 退到原站
    pages['https://tmp/2'] = { length: 50_000_000, body: gif(2) };  // 太大 → 退到缩略图
    pages['https://tmp/t2'] = { body: gif(2) };
    pages['https://tmp/4'] = { body: gif(1) };                      // 3 全取不到、4 与 1 重复
    pages['https://tmp/5'] = { body: gif(5) };
    const out = await tool.execute({ query: '海报', count: 3 }, ctx());
    expect(shown.map((f) => f.pageUrl)).toEqual(['https://site1.com/p', 'https://site2.com/p', 'https://site5.com/p']);
    expect(shown[0]).toMatchObject({ source: 'image_search', mime: 'image/gif', site: '站1', dataUrl: `data:image/gif;base64,${gif(1).toString('base64')}` });
    expect(shown[0].path).toBeUndefined();
    expect(shown[0].name).toMatch(/^图 1-[0-9a-f]{6}\.gif$/);
    expect(out).toContain('3 picture(s) are now shown');
    expect(out).not.toContain('That is all');
    expect(out).toMatch(/<web_data_[0-9a-f]+>\n1\. 图 1/); // 网页写的标题在围栏里
    expect(out).not.toContain('https://tmp/');              // 会过期的外链不给模型
  });

  it('一次搜索的总字节封顶', async () => {
    const big = (n: number) => Buffer.concat([gif(n).subarray(0, 13), Buffer.alloc(1_400_000, n), Buffer.from([0x3b])]);
    hits = [1, 2, 3, 4, 5, 6].map((n) => hit(n));
    for (const n of [1, 2, 3, 4, 5, 6]) pages[`https://tmp/${n}`] = { body: big(n) };
    await tool.execute({ query: 'a', count: 6 }, ctx());
    expect(shown).toHaveLength(4);
  });

  it('同一个 run 换个词再搜:摆过的不再摆,没新的就叫它收手;别的 run 不受影响', async () => {
    hits = [hit(1), hit(2)];
    pages['https://tmp/1'] = { body: gif(1) };
    expect(await tool.execute({ query: 'a' }, ctx({ runId: 'r1' }))).toContain('That is all that could be loaded');
    expect(await tool.execute({ query: 'b' }, ctx({ runId: 'r1' }))).toContain('Nothing new was found');
    expect(shown).toHaveLength(1);
    await tool.execute({ query: 'b' }, ctx({ runId: 'r2' }));
    expect(shown).toHaveLength(2);
  });

  it('show:false 只给取得到的原站 https 地址,不展示', async () => {
    hits = [hit(1, { originalUrl: 'http://site1.com/1.gif' }), hit(2), hit(3)];
    pages['https://tmp/1'] = { body: gif(1) };
    pages['https://tmp/2'] = { body: gif(2) };
    pages['https://site3.com/3.gif'] = { body: gif(3) };
    const out = await tool.execute({ query: 'x', show: false }, ctx());
    expect(shown).toEqual([]);
    expect(out).toContain('image: https://site3.com/3.gif');
    expect(out).not.toContain('tmp/');
    expect(out).not.toContain('site1.com/1.gif');
  });

  it('一张都没有时说清楚,不编地址;搜索失败抛错并给退路', async () => {
    hits = [hit(1)];
    expect(await tool.execute({ query: 'x' }, ctx())).toContain('No usable picture was found');
    searchImages.mockRejectedValueOnce(new Error('DeepSeek HTTP 429'));
    await expect(tool.execute({ query: 'x' }, ctx())).rejects.toThrow(/429[\s\S]*Do not retry/);
  });
});
