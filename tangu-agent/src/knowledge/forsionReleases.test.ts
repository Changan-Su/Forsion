/**
 * forsion_guide whats_new 的纯逻辑与取数(12-18,仓谷查用户文档第 2 期):
 *   ① 每次返回都在落盘阈值以内(第 1 期 ④ 卡在整份更新动态落盘后只看到头尾预览);命中在超长小节后半也要看得到;
 *   ② 读失败 ≠ 没有:没连上 / 非 2xx / 解析不了 / 结构不对都回「couldn't reach」+ 链接 + 别猜;命中 0 条才说没找到;
 *   ③ 只 GET 固定地址,不带账号头;query 不出站;缓存只在内存、带过期、失败不缓存。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';

const fetchPublicMock = vi.hoisted(() => vi.fn());
vi.mock('../core/util/publicHttp.js', async (orig) => ({ ...(await orig<typeof import('../core/util/publicHttp.js')>()), fetchPublic: fetchPublicMock }));

import {
  parseReleases, splitSections, renderIndex, renderQuery, renderVersion, searchSections, fitBlocks, whatsNew, loadReleases,
  releasesSource, clearReleasesCache, defaultFetchReleases, RELEASES_API, RELEASES_PAGE, SANDBOX_NO_FETCH, CACHE_TTL_MS, type Release,
} from './forsionReleases.js';
import { estimateTokensRough } from '../services/contextBudget.js';

const filler = (n: number, word: string): string => Array.from({ length: n }, (_, i) => `> - **${word} ${i}**：这是一条和问题无关的更新说明，写得足够长，好把这一节撑过落盘阈值。`).join('\n');
const WECHAT_LINE = '> - **账号与额度**：在 **账号 → 安全** 里可以直接扫码绑定微信。';

/** 仿真接口:2.14.3 的「更多」一节远超阈值,微信那条在最后;更老的几版也各提一次微信。 */
function fixtureJson(): unknown {
  const rel = (version: string, date: string, zh: string, en: string) => ({ version, date, scope: { zh: '桌面版与 Android', en: 'Desktop and\nAndroid' }, markdown: { zh, en }, publishedAt: date });
  return {
    template: 'x',
    releases: [
      rel('2.15.1', '2026-12-18', '# Forsion 2.15.1\n\n总述。\n\n## 重点更新\n\n新的东西。', '# Forsion 2.15.1\n\nSummary.\n\n## Highlights\n\nNew things.'),
      rel('2.14.3', '2026-11-30', `# Forsion 2.14.3\n\n总述。\n\n## 整个智库同步\n\n${filler(30, '同步')}\n\n## 更多\n\n> [!note]- 其他更新\n>\n${filler(80, '对话')}\n${WECHAT_LINE}\n> - **界面**：命令面板列出全部命令。`, '# Forsion 2.14.3\n\n## More\n\n> - **Account and quota**: link WeChat by scanning a code right on **Account → Security**.'),
      ...Array.from({ length: 12 }, (_, i) => rel(`2.13.${12 - i}`, `2026-10-${String(20 - i).padStart(2, '0')}`, `## 第 ${i} 节\n\n${filler(20, `旧${i}`)}\n> - 插件可以把 Tangu 接到企业微信里（第 ${i} 版）。`, '')),
    ],
  };
}
const R = (): Release[] => parseReleases(fixtureJson())!;
const BUDGETS = [1700, 1000, 435]; // 2000 / 512 token 阈值 × 0.85,外加一档中间值

describe('解析与切节', () => {
  it('结构不对 → null(当没连上,不当没有更新);缺字段的条目跳过;适用端压成一行', () => {
    expect(parseReleases(null)).toBeNull();
    expect(parseReleases({ releases: 'x' })).toBeNull();
    expect(parseReleases({ releases: [] })).toBeNull();
    expect(parseReleases({ releases: [{ version: '1', markdown: {} }] })).toBeNull();
    const r = R();
    expect(r.map((x) => x.version).slice(0, 2)).toEqual(['2.15.1', '2.14.3']);
    expect(r[0].scope.en).toBe('Desktop and Android');
  });
  it('代码块里的 ## 不切', () => {
    expect(splitSections('## A\n```md\n## 不是小节\n```\n## B\nz').map((x) => x.title)).toEqual(['A', 'B']);
  });
  it('按 ## 切,### 不切,第一个 ## 之前是无标题的总述', () => {
    const s = splitSections('# T\n\n总述\n\n## A\n\nx\n### A.1\ny\n## B\nz');
    expect(s.map((x) => x.title)).toEqual(['', 'A', 'B']);
    expect(s[1].text).toContain('### A.1');
  });
});

describe('每次返回都在阈值以内(第 1 期 ④ 的直接原因)', () => {
  it('索引 / 按版本 / 按关键词,三种都 ≤ budget', () => {
    const r = R();
    for (const b of BUDGETS) {
      for (const lang of ['zh', 'en'] as const) {
        for (const t of [renderIndex(r, lang, b), renderVersion(r, '2.14.3', lang, b), renderQuery(r, '微信', lang, b), renderQuery(r, '对话', lang, b), renderQuery(r, 'x y', lang, b)]) {
          expect(estimateTokensRough(t)).toBeLessThanOrEqual(b);
        }
      }
    }
    const whole = JSON.stringify(fixtureJson());
    expect(estimateTokensRough(whole)).toBeGreaterThan(5000); // 夹具本身确实远超阈值
  });

  it('命中在超阈值小节的后半:只回标题 + 命中的那一行,答案看得到', () => {
    const t = renderQuery(R(), '微信', 'zh', 1700);
    expect(t).toContain('账号 → 安全');
    expect(t).toContain('### 2.14.3 (2026-11-30; 桌面版与 Android)\n## 更多');
    expect(t).toContain('excerpt: only the matching lines');
    expect(t).not.toContain('对话 79'); // 前面 80 行无关的没塞进来
    expect(t.indexOf('2.14.3')).toBeLessThan(t.indexOf('2.13.12')); // 新到旧
  });

  it('放不下的按小节截,写明还有几节、怎么再取', () => {
    const t = renderQuery(R(), '微信', 'zh', 435);
    expect(t).toContain('账号 → 安全'); // 最新那条总在
    expect(t).toMatch(/…\d+ more matching sections? not shown\. Call again with a narrower `query`, or with `version`/);
    const v = renderVersion(R(), '2.14.3', 'zh', 435);
    expect(v).toMatch(/more sections? of this release not shown: .*更多/);
    expect(v).toContain('`version` plus a `query`');
  });

  it('索引放不下时少列几版,说明还有更老的', () => {
    const t = renderIndex(R(), 'zh', 200);
    expect(estimateTokensRough(t)).toBeLessThanOrEqual(200);
    expect(t).toMatch(/older releases? not listed/);
    expect(renderIndex(R(), 'zh', 1700)).toContain('- 2.14.3 (2026-11-30; 桌面版与 Android): 整个智库同步 · 更多');
  });

  it('没找到 / 没这一版 / 没连上:接口给的元数据再长也 ≤ budget(Codex 评审)', async () => {
    const long = 'v'.repeat(3000);
    const huge = parseReleases({ releases: [{ version: long, date: 'd'.repeat(3000), scope: { zh: '端'.repeat(3000), en: '' }, markdown: { zh: `## ${'题'.repeat(3000)}\n正文`, en: '' } }] })!;
    for (const b of [435, 1700]) {
      for (const t of [renderQuery(huge, '没有的词', 'zh', b), renderVersion(huge, long, 'zh', b), renderVersion(huge, 'x'.repeat(500), 'zh', b), renderIndex(huge, 'zh', b)]) {
        expect(estimateTokensRough(t)).toBeLessThanOrEqual(b);
      }
      releasesSource.fetch = async () => huge;
      clearReleasesCache();
      for (const args of [{ query: '没有的词' }, { version: 'x'.repeat(40) }, {}, { query: '题' }]) {
        const t = await whatsNew(args, { sandboxed: false, budget: b, clientNote: 'note '.repeat(20) });
        expect(estimateTokensRough(t)).toBeLessThanOrEqual(b);
        expect(t.endsWith('note '.repeat(20).trimEnd()) || t.endsWith('note ')).toBe(true);
      }
    }
    releasesSource.fetch = defaultFetchReleases;
    clearReleasesCache();
  });

  it('fitBlocks 一块都放不下时按字符截,仍 ≤ budget', () => {
    const t = fitBlocks('# h', ['字'.repeat(5000)], 300, (n) => `…${n} more`);
    expect(estimateTokensRough(t)).toBeLessThanOrEqual(300);
    expect(t).toContain('the rest of this section is cut');
    expect(estimateTokensRough(fitBlocks('#'.repeat(100), ['x'], 5, () => 'more'))).toBeLessThanOrEqual(5);
  });
});

describe('匹配', () => {
  it('不分大小写、中英都搜;请求的语言没中就回另一种并注明', () => {
    const en = renderQuery(R(), 'WECHAT', 'en', 1700);
    expect(en).toContain('Account → Security');
    const zhOnly = renderQuery(R(), 'wechat', 'zh', 1700);
    expect(zhOnly).toContain('[English text]');
    const fb = searchSections(R(), '企业微信', 'en').hits; // 英文缺 → 中文
    expect(fb.length).toBe(12);
    expect(fb.every((h) => h.lang === 'zh')).toBe(true);
  });
  it('多个词:先要同一节都有,没有再退成任一词', () => {
    expect(searchSections(R(), '账号 微信', 'zh').mode).toBe('all');
    const any = searchSections(R(), '账号 不存在的词', 'zh');
    expect(any.mode).toBe('any');
    expect(any.hits.length).toBeGreaterThan(0);
  });
  it('version + query 只在那一版里搜', () => {
    const t = renderQuery(R(), '微信', 'zh', 1700, '2.14.3');
    expect(t).toContain('in release 2.14.3');
    expect(t).not.toContain('2.13.');
  });
  it('命中 0 条说「没找到」,和没连上分开', () => {
    const t = renderQuery(R(), '护眼模式', 'zh', 1700);
    expect(t).toContain('nothing found for "护眼模式"');
    expect(t).toContain('What\'s new was fetched');
    expect(t).not.toContain("couldn't reach");
  });
  it('没有的版本:说没有这一版,列最近几版,不当没连上', () => {
    const t = renderVersion(R(), '9.9.9', 'zh', 1700);
    expect(t).toContain('no release "9.9.9"');
    expect(t).toContain('2.15.1, 2.14.3');
    expect(renderVersion(R(), 'v2.14.3', 'en', 1700)).toContain('# Forsion What\'s new 2.14.3');
  });
  it('那一版没有英文:回中文并注明', () => {
    expect(renderVersion(R(), '2.13.12', 'en', 1700)).toContain('this release has no English text; showing Chinese');
  });
});

describe('取数、失败与缓存', () => {
  const page = (status: number, body: string) => {
    const stream = Readable.from([Buffer.from(body)]);
    return { status, statusText: '', headers: {}, body: stream, raw: { complete: true, destroyed: false }, destroy: () => stream.destroy(), finalUrl: new URL(RELEASES_API) };
  };
  beforeEach(() => { clearReleasesCache(); fetchPublicMock.mockReset(); });
  afterEach(() => { releasesSource.fetch = defaultFetchReleases; releasesSource.now = () => Date.now(); clearReleasesCache(); });

  it('只 GET 固定地址,通用 UA,不带账号头', async () => {
    fetchPublicMock.mockResolvedValue(page(200, JSON.stringify(fixtureJson())));
    const t = await whatsNew({ query: '绑定微信' }, { sandboxed: false, budget: 1700 });
    expect(t).toContain('账号 → 安全');
    expect(fetchPublicMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchPublicMock.mock.calls[0];
    expect(url).toBe(RELEASES_API);
    expect(JSON.stringify(init)).not.toContain('绑定微信'); // query 不出站
    expect(Object.keys(init.headers).sort()).toEqual(['Accept', 'User-Agent']);
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.maxRedirects).toBe(0); // 不跟跳转:只取这一个地址
  });

  it('没连上 / 超时 / 非 2xx / 不是 JSON / 结构不对:都是 couldn\'t reach + 链接 + 别猜,不是「没有」', async () => {
    const cases: Array<[() => unknown, RegExp]> = [
      [() => { throw Object.assign(new Error('getaddrinfo ENOTFOUND forsion.net'), { code: 'ENOTFOUND' }); }, /could not connect, ENOTFOUND/],
      [() => page(503, 'busy'), /HTTP 503/],
      [() => page(200, '<html>'), /not valid JSON/],
      [() => page(200, '{"releases":[]}'), /unexpected response format/],
      [() => page(200, '{"items":[1]}'), /unexpected response format/],
    ];
    for (const [impl, why] of cases) {
      clearReleasesCache();
      fetchPublicMock.mockReset().mockImplementation(async () => impl());
      for (const args of [{}, { query: '微信' }, { version: '2.14.3' }]) {
        const t = await whatsNew(args, { sandboxed: false, budget: 1700 });
        expect(t).toContain("couldn't reach What's new");
        expect(t).toMatch(why);
        expect(t).toContain('do not guess');
        expect(t).toContain(RELEASES_PAGE);
        expect(t).not.toContain('nothing found');
        expect(t.trim().length).toBeGreaterThan(80);
      }
    }
  });

  it('宿主沙箱:一次都不取,回查不了 + 链接', async () => {
    const spy = vi.fn(async () => R());
    releasesSource.fetch = spy;
    const t = await whatsNew({ query: '微信' }, { sandboxed: true, budget: 1700 });
    expect(t).toBe(SANDBOX_NO_FETCH);
    expect(t).toContain(RELEASES_PAGE);
    expect(spy).not.toHaveBeenCalled();
  });

  it('缓存在内存:过期前不再取,过期后再取;失败不缓存;并发共用一个请求', async () => {
    let now = 1_000_000;
    releasesSource.now = () => now;
    const spy = vi.fn(async () => R());
    releasesSource.fetch = spy;
    await Promise.all([loadReleases(), loadReleases()]);
    expect(spy).toHaveBeenCalledTimes(1);
    now += CACHE_TTL_MS - 1;
    await loadReleases();
    expect(spy).toHaveBeenCalledTimes(1);
    now += 2;
    await loadReleases();
    expect(spy).toHaveBeenCalledTimes(2);
    clearReleasesCache();
    const bad = vi.fn(async () => { throw new Error('could not connect'); });
    releasesSource.fetch = bad;
    await expect(loadReleases()).rejects.toThrow();
    releasesSource.fetch = spy;
    await loadReleases();
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('清缓存之后,旧请求回来不写回缓存', async () => {
    let finishOld!: (r: Release[]) => void;
    releasesSource.fetch = vi.fn(() => new Promise<Release[]>((res) => { finishOld = res; }));
    const old = loadReleases();
    clearReleasesCache();
    const fresh = R().slice(0, 1);
    releasesSource.fetch = vi.fn(async () => fresh);
    await loadReleases();
    finishOld(R());
    await old;
    expect((await loadReleases()).length).toBe(1);
  });

  it('调用方取消只退自己的等待,不连累共用的请求', async () => {
    let release!: (r: Release[]) => void;
    releasesSource.fetch = vi.fn(() => new Promise<Release[]>((res) => { release = res; }));
    const ac = new AbortController();
    const a = loadReleases(ac.signal);
    const b = loadReleases();
    ac.abort();
    await expect(a).rejects.toThrow('cancelled');
    release(R());
    expect((await b).length).toBeGreaterThan(0);
  });
});
