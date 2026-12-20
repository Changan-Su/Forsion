/**
 * forsion_guide(11-16,用户反馈「Tangu 不知道 Forsion Git 是什么」):
 *   ① 在哪些会话形态里能装载 —— 桌面 Work(host)、轻聊天(chat + sandbox)、云端项目 / 网页 / 手机(sandbox)、云端 profile 都得在目录里;
 *   ② Git 那节按形态改说法 —— 只有 host 且属于本机项目才叫模型用 git_* 工具,沙盒里不许许诺推送;
 *   ③ topic 只取一节。
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { configureTangu } from '../../seams/runtime.js';
import { createAiStudioProfile, createTanguProfile } from '../../profiles/index.js';
import { listDeferredTools, executeTool } from '../registry.js';
import type { ToolContext } from '../registry.js';
import { CHAT_PRESET_DEFERRED } from '../../core/presetTable.js';
import { forsionGuide, GUIDE_TOPICS, STATIC_GUIDE_TOPICS, DOCS_INDEX_API, DOCS_PAGE_API, RELEASES_API } from '../../knowledge/forsionProducts.js';
import { releasesSource, defaultFetchReleases, clearReleasesCache, parseReleases, RELEASES_PAGE } from '../../knowledge/forsionReleases.js';
import { clientKindOf, clientSection, CLIENT_FEATURES } from '../../knowledge/forsionClients.js';
import { toolOutputTokenBudget } from '../outputPersist.js';
import { estimateTokensRough } from '../../services/contextBudget.js';

const stub: any = new Proxy({}, { get: () => () => { throw new Error('stub'); } });
const desktop = createTanguProfile({ sandboxMode: 'none' });
const cloud = createAiStudioProfile();
const base: ToolContext = { userId: 'u1', sessionId: 's1', appId: desktop.appId, profile: desktop, execMode: 'host', cwd: '/tmp', unlockTools: () => {}, client: 'desktop/2.14.4' };
const listed = (ctx: ToolContext): boolean => listDeferredTools(ctx, { canUnlock: true }).some((d) => d.name === 'forsion_guide');

describe('forsion_guide 在哪些会话里能装载', () => {
  beforeAll(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));

  it('桌面 Work / 项目 Work / 轻聊天 / 云端项目都在按需目录里,目录说明点名 Forsion Git', () => {
    expect(listed(base)).toBe(true);
    expect(listed({ ...base, projectPath: '/tmp/proj' })).toBe(true);
    expect(listed({ ...base, execMode: 'sandbox', cwd: undefined, preset: 'chat' })).toBe(true);
    expect(listed({ ...base, execMode: 'sandbox', cwd: undefined, wsProject: 'Demo' })).toBe(true);
    const hint = listDeferredTools(base, { canUnlock: true }).find((d) => d.name === 'forsion_guide')?.hint ?? '';
    expect(hint).toContain('Forsion Git');
    expect(hint).toContain('load this before you answer'); // 「答之前先装载」不能丢(11-16 live:只写「是什么」时模型凭名字编流程)
    expect(hint).toContain('where to look up the docs');
    // 每轮常驻的就这一行,别让它长成第二份正文(12-18 补「速查没有时它会指去文档」那半句,200 → 240)
    expect(Buffer.byteLength(hint)).toBeLessThanOrEqual(240);
  });

  it('云端 profile(网页 / 手机的 Worker 形态)同样在', () => {
    expect(listed({ ...base, appId: cloud.appId, profile: cloud, execMode: 'sandbox', cwd: undefined })).toBe(true);
    expect(listed({ ...base, appId: cloud.appId, profile: cloud, execMode: 'sandbox', cwd: undefined, preset: 'chat' })).toBe(true);
  });

  it('开着宿主沙箱的桌面 Work、计划模式里也在(两张白名单都得有它 —— Codex 评审)', () => {
    expect(listed({ ...base, hostSandbox: { mode: 'workspace-write', network: 'deny' } as any })).toBe(true);
    expect(listed({ ...base, planMode: true })).toBe(true);
  });

  it('chat 按需面放行(D23 关的是技能体系,首方只读工具照放)', () => {
    expect(CHAT_PRESET_DEFERRED.has('forsion_guide')).toBe(true);
  });
});

describe('forsion_guide 正文按会话形态改说法', () => {
  beforeAll(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));
  const run = async (ctx: ToolContext, args: object = {}): Promise<string> => {
    const r = await executeTool({ id: 'g1', type: 'function', function: { name: 'forsion_guide', arguments: JSON.stringify(args) } } as any, ctx);
    expect(r.isError).toBe(false);
    return r.result;
  };

  it('host + 本机项目:先 git_status、要新建才 git_publish', async () => {
    const t = await run({ ...base, projectPath: '/tmp/proj' }, { topic: 'git' });
    expect(t).toContain('Call `git_status` first');
    expect(t).toContain('`git_publish`');
    expect(t).not.toContain('cloud sandbox');
  });

  it('host 但没有 git 工具(不在项目里):指去项目详情 › Git,不叫模型调 git 工具、不许许诺', async () => {
    const t = await run(base, { topic: 'git' });
    expect(t).toContain('git tools are not available');
    expect(t).toContain('must not offer');
    expect(t).toContain('Project details › Git');
    expect(t).not.toContain('Call `git_status` first');
  });

  it('沙盒(轻聊天 / 云端 / 网页 / 手机):跑不了 git、不许许诺推送,发布在桌面版里做', async () => {
    for (const ctx of [{ ...base, execMode: 'sandbox' as const, cwd: undefined, preset: 'chat' as const }, { ...base, execMode: 'sandbox' as const, cwd: undefined, projectPath: '/tmp/proj' }]) {
      const t = await run(ctx, { topic: 'git' });
      expect(t).toContain('cloud sandbox');
      expect(t).toContain('must not offer');
      expect(t).toContain('Forsion desktop app');
      expect(t).not.toContain('load_tools');
    }
  });

  it('describes the desktop selector in the Store guide without assuming a candidate is active', async () => {
    const store = await run(base, { topic: 'store' });
    for (const detail of ['Desktop command replacement requires both Plugin add-ons and command replacement',
      'The original runs by default', 'base plugin’s details › Add-ons', 'Who handles “<command>”',
      '交给谁', 'select the add-on', 'Original (原版)', 'on this device']) expect(store).toContain(detail);
    expect(await run(base, { topic: 'git' })).not.toContain('Who handles');
  });

  it('topic 只取那一节;不传 = 全部;非法值当不传', async () => {
    const penzor = await run(base, { topic: 'penzor_cloud' });
    expect(penzor).toContain('蓬洲云 › 同步 / Penzor Cloud › Sync');
    expect(penzor).not.toContain('## Forsion Git');
    const all = await run(base);
    for (const h of ['## Forsion Git', '## Penzor Cloud', '## Store', '## Creations', '## Forsion account', '## Other names']) expect(all).toContain(h);
    expect(await run(base, { topic: 'bogus' })).toBe(all);
    expect(GUIDE_TOPICS.length).toBe(7);
    expect(GUIDE_TOPICS).toContain('whats_new');
    expect(all).not.toContain("# Forsion What's new"); // 不传 topic = 固定小节,不联网
  });

  it('账号 / 商店工具不在的形态:不说「你可以用 X」,指去设置 / 商店', () => {
    const none = forsionGuide({ host: false, gitTools: false, account: false, accountAction: false, marketplace: false, webFetch: false });
    expect(none).not.toContain('`forsion_account`');
    expect(none).not.toContain('`search_marketplace`');
    expect(none).toContain('You cannot read or change the account from this conversation');
    const readOnly = forsionGuide({ host: true, gitTools: false, account: true, accountAction: false, marketplace: true, webFetch: true });
    expect(readOnly).toContain('`forsion_account` reads');
    expect(readOnly).not.toContain('forsion_account_action');
  });

  it('界面入口中英原文都在(改入口时这里会红,提醒同步正文)', () => {
    const all = forsionGuide({ host: true, gitTools: true, account: true, accountAction: true, marketplace: true, webFetch: true });
    for (const label of ['"添加远端…" / "Add remote…"', '"新建并推送" / "Create and push"', '"发布到 Forsion Git…" / "Publish to Forsion Git…"', '"从 Git 克隆…" / "Clone from Git…"', '"商店" / "Store"', 'Settings › Forsion 云端 › 我的网页 / Forsion Cloud › My web pages']) expect(all).toContain(label);
  });
});

describe('forsion_guide 速查答不了时指去文档(12-18 仓谷查用户文档第 1 期)', () => {
  beforeAll(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));
  const run = async (ctx: ToolContext, args: object = {}): Promise<string> => {
    const r = await executeTool({ id: 'g1', type: 'function', function: { name: 'forsion_guide', arguments: JSON.stringify(args) } } as any, ctx);
    expect(r.isError).toBe(false);
    return r.result;
  };
  const full = { host: true, gitTools: true, account: true, accountAction: true, marketplace: true };

  it('有 web_fetch:先取目录再取单页,新功能看更新动态,写明冲突顺序和没连上怎么办;指接口不指 /docs/ 网页', () => {
    const t = forsionGuide({ ...full, webFetch: true });
    expect(t).toContain(`\`web_fetch\` ${DOCS_INDEX_API} `);
    expect(t).toContain(`\`web_fetch\` ${DOCS_PAGE_API}<path>`);
    // 第 2 期:新功能那一步改成调 forsion_guide 的 whats_new(第 1 期 ④ 整份 JSON 落盘后只看到头尾预览)
    expect(t).not.toContain(`\`web_fetch\` ${RELEASES_API}`);
    expect(t).toContain('call `forsion_guide` with topic `whats_new` and `query`');
    expect(t).toContain('Do not `web_fetch` the releases API yourself');
    expect(DOCS_INDEX_API).toBe('https://forsion.net/api/website/docs');
    expect(DOCS_PAGE_API).toBe('https://forsion.net/api/website/docs/page?path=');
    expect(RELEASES_API).toBe('https://forsion.net/api/website/releases');
    expect(t).toContain("If sources disagree: this guide wins for UI labels (it matches this app version), then What's new (dated; a feature applies from the version it is listed under), then the docs");
    expect(t).toContain('publishedAt');
    expect(t).toContain('If the site cannot be reached, say you could not reach the Forsion docs, do not guess');
    expect(t).toContain('A page that is not found is not a connection problem'); // 404 ≠ 没连上(Codex 评审)
    expect(t).toContain('copied exactly from `pages[].path`');
    expect(t).toContain("never put the user's words into them"); // 出站只带文档路径
    expect(t).toContain('do not fetch the forsion.net/docs/ web pages');
    expect(t).toContain("you must also check What's new before you say you don't know"); // 12-18 台架:④ 读完账号页没写就停了(3 次里 2 次)
    expect(t).toContain('never add one from memory'); // 12-18 台架:③ 第 3 次凭印象加了「左下角」
    expect(t).toContain('`read_tool_output`, following `nextOffset`');
    // 示例路径别用台架问的那页(spaces/mini-panel),免得把答案递给模型
    expect(t).not.toContain('mini-panel');
    expect(t).not.toContain('cannot read the online Forsion docs');
    // 开头那句不再叫模型「没有就说没有」(基线 15 次都查完速查就停),改成照最后一节去取
    expect(t).not.toContain('say so instead of inventing it');
    expect(t).toContain(`follow the last section, "When this guide doesn't answer it"`);
  });

  it('没有 web_fetch(宿主沙箱):说查不了、不猜,只给链接,不提文档接口', () => {
    const t = forsionGuide({ ...full, webFetch: false });
    expect(t).toContain('This conversation cannot read the online Forsion docs');
    expect(t).toContain('do not guess menu paths or shortcuts');
    expect(t).toContain('https://forsion.net/docs/');
    expect(t).toContain('https://forsion.net/releases/');
    expect(t).not.toContain('/api/website/');
    expect(t).not.toContain('`web_fetch`');
  });

  it('不管查哪个 topic、还是不带 topic,指路那节都在最后(基线里模型只查 other / account 一个 topic)', () => {
    for (const webFetch of [true, false]) {
      for (const topic of [undefined, ...STATIC_GUIDE_TOPICS]) {
        const t = forsionGuide({ ...full, webFetch }, topic);
        const headings = t.match(/^## .+$/gm) ?? [];
        expect(headings[headings.length - 1]).toBe("## When this guide doesn't answer it");
        expect(headings.filter((h) => h === "## When this guide doesn't answer it").length).toBe(1);
        expect(t.slice(t.lastIndexOf('## When')).includes('https://forsion.net/docs/')).toBe(true);
      }
    }
  });

  it('没有 read_tool_output 的形态不教翻页;缺省当在', () => {
    expect(forsionGuide({ ...full, webFetch: true, readToolOutput: false })).not.toContain('read_tool_output');
    expect(forsionGuide({ ...full, webFetch: true })).toContain('read_tool_output');
  });

  it('按会话里真有没有 web_fetch 改说法:轻聊天 / 桌面 Work 指去接口,开着宿主沙箱的桌面 Work 只给链接', async () => {
    for (const ctx of [{ ...base, execMode: 'sandbox' as const, cwd: undefined, preset: 'chat' as const }, base]) {
      const t = await run(ctx, { topic: 'other' });
      expect(t).toContain(DOCS_INDEX_API);
    }
    const boxed = await run({ ...base, hostSandbox: { mode: 'workspace-write', network: 'deny' } as any }, { topic: 'account' });
    expect(boxed).toContain('This conversation cannot read the online Forsion docs');
    expect(boxed).not.toContain('/api/website/');
    expect(boxed).not.toContain('whats_new'); // 宿主沙箱里 whats_new 不联网,也就不叫模型去调
  });

  it('没有 web_fetch 但不在宿主沙箱(裁剪过的形态):文档读不了,更新动态仍可用 whats_new 查', () => {
    const t = forsionGuide({ ...full, webFetch: false, whatsNew: true });
    expect(t).toContain('This conversation cannot read the online Forsion docs');
    expect(t).toContain('topic `whats_new`');
    expect(forsionGuide({ ...full, webFetch: false, whatsNew: false })).not.toContain('whats_new');
  });
});

/** 仿真更新动态:2.14.3「更多」一节远超阈值,微信那条在最后(第 1 期 ④ 就卡在答案在中段)。 */
const RELEASES = parseReleases({
  releases: [
    { version: '2.15.1', date: '2026-12-18', scope: { zh: '桌面版', en: 'Desktop' }, markdown: { zh: '## 重点更新\n\n新东西。', en: '## Highlights\n\nNew.' } },
    { version: '2.14.3', date: '2026-11-30', scope: { zh: '桌面版与 Android', en: 'Desktop and Android' }, markdown: {
      zh: `# Forsion 2.14.3\n\n## 更多\n\n${Array.from({ length: 120 }, (_, i) => `> - **对话 ${i}**:一条和问题无关、写得足够长的更新说明,好把这一节撑过落盘阈值。`).join('\n')}\n> - **账号与额度**:在 **账号 → 安全** 里可以直接扫码绑定微信。`,
      en: '## More\n\n> - **Account and quota**: link WeChat by scanning a code right on **Account → Security**.' } },
  ],
})!;

describe('forsion_guide topic whats_new(12-18 第 2 期)', () => {
  beforeAll(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));
  afterEach(() => { releasesSource.fetch = defaultFetchReleases; clearReleasesCache(); });
  const run = async (ctx: ToolContext, args: object): Promise<string> => {
    const r = await executeTool({ id: 'g1', type: 'function', function: { name: 'forsion_guide', arguments: JSON.stringify(args) } } as any, ctx);
    expect(r.isError).toBe(false);
    return r.result;
  };

  it('走真执行路径也在落盘阈值以内:不落盘、不带 [Full output:],答案在', async () => {
    releasesSource.fetch = vi.fn(async () => RELEASES);
    for (const contextWindow of [undefined, 200_000, 64_000, 8_000]) {
      const ctx = { ...base, execMode: 'sandbox' as const, cwd: undefined, preset: 'chat' as const, contextWindow };
      for (const args of [{ query: '微信' }, { version: '2.14.3' }, {}, { query: 'wechat', lang: 'en' }]) {
        const t = await run(ctx, { topic: 'whats_new', ...args });
        expect(estimateTokensRough(t)).toBeLessThanOrEqual(Math.floor(toolOutputTokenBudget(ctx) * 0.85));
        expect(t).not.toContain('[Full output:');
        expect(t.startsWith("# Forsion What's new")).toBe(true);
      }
      expect(await run(ctx, { topic: 'whats_new', query: '微信' })).toContain('账号 → 安全');
    }
    expect(toolOutputTokenBudget({})).toBe(2000); // 阈值本身(200K 窗口的 1%,夹在 512~2000);改了这里要重看 85% 的余量
  });

  it('手机 / 网页上 whats_new 也带一句「更新动态多半讲桌面版,先对照这一端」,仍在阈值内;桌面不带', async () => {
    releasesSource.fetch = vi.fn(async () => RELEASES);
    const ctx = { ...base, execMode: 'sandbox' as const, cwd: undefined, preset: 'chat' as const, client: 'mobile/2.14.4', contextWindow: 8_000 };
    const t = await run(ctx, { topic: 'whats_new', query: '微信' });
    expect(t).toContain('This conversation is on the Forsion Android app');
    expect(estimateTokensRough(t)).toBeLessThanOrEqual(Math.floor(toolOutputTokenBudget(ctx) * 0.85));
    expect(await run({ ...ctx, client: 'desktop/2.14.4' }, { topic: 'whats_new', query: '微信' })).not.toContain('This conversation is on');
  });

  it('宿主沙箱:取数函数一次都没被调,回查不了 + 链接', async () => {
    const spy = vi.fn(async () => RELEASES);
    releasesSource.fetch = spy;
    const t = await run({ ...base, hostSandbox: { mode: 'workspace-write', network: 'deny' } as any }, { topic: 'whats_new', query: '微信' });
    expect(spy).not.toHaveBeenCalled();
    expect(t).toContain('not available in this conversation');
    expect(t).toContain(RELEASES_PAGE);
  });

  it('取数失败:说没连上、给链接、别猜,不回空也不说没有', async () => {
    releasesSource.fetch = vi.fn(async () => { throw new Error('timed out'); });
    const t = await run(base, { topic: 'whats_new', query: '微信' });
    expect(t).toContain("couldn't reach What's new");
    expect(t).toContain(`Could not load ${RELEASES_API} (timed out)`);
    expect(t).toContain('do not guess');
    expect(t).not.toContain('nothing found');
  });

  it('query 原样交给本地匹配,不进取数函数的参数', async () => {
    const spy = vi.fn(async (..._a: unknown[]) => RELEASES);
    releasesSource.fetch = spy;
    await run(base, { topic: 'whats_new', query: '绑定微信 secret-word' });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret-word');
  });
});

describe('forsion_guide「This client」:按客户端说这一端有什么没什么(12-18 第 2 期)', () => {
  beforeAll(() => configureTangu({ host: stub, brain: stub, billing: stub, profile: desktop }));
  const run = async (ctx: ToolContext, args: object = {}): Promise<string> => {
    const r = await executeTool({ id: 'g1', type: 'function', function: { name: 'forsion_guide', arguments: JSON.stringify(args) } } as any, ctx);
    expect(r.isError).toBe(false);
    return r.result;
  };
  const sbx = { ...base, execMode: 'sandbox' as const, cwd: undefined, preset: 'chat' as const };

  it('认客户端:desktop / web / mobile;远程来源的 desktop、没有 tag、cli 一律不知道', () => {
    expect(clientKindOf('desktop/2.14.4', undefined)).toBe('desktop');
    expect(clientKindOf('web/2.14.4', undefined)).toBe('web');
    expect(clientKindOf('mobile/2.14.4', undefined)).toBe('mobile');
    expect(clientKindOf('desktop/2.14.4', { via: 'unit-web' })).toBeUndefined();
    expect(clientKindOf(undefined, undefined)).toBeUndefined();
    expect(clientKindOf('cli/1', undefined)).toBeUndefined();
    expect(clientKindOf('muse/1', undefined)).toBeUndefined();
    expect(clientKindOf('desktop/', undefined)).toBeUndefined(); // 与 routes/runs.ts 白名单同一形态
    expect(clientKindOf('web/2.14.4', { via: 'unit-web' })).toBeUndefined(); // 连到用户自己的 Unit:引擎在那台电脑上,说不准
  });

  it('网页:Mini Panel 等桌面专属的列为这一端没有,手机专属的列为只在安卓;先对照再指入口', async () => {
    const t = await run({ ...sbx, client: 'web/2.14.4' }, { topic: 'other' });
    const sec = t.slice(t.indexOf('## This client'), t.indexOf('## Other names'));
    expect(sec).toContain('Forsion Web');
    expect(sec).toMatch(/Not on this client: Mini Panel[^;]*: only in the desktop app/);
    expect(sec).toContain('letting Tangu operate the phone');
    expect(sec).toContain('only in the Android app');
    expect(sec).toContain('Only partly on this client: automations');
    expect(sec).toContain('say so first and plainly');
    expect(sec).not.toContain('top bar'); // 手机的界面位置不给网页
  });

  it('手机:同样没有桌面专属;操作手机是这一端专属;给出手机上的界面位置', async () => {
    const t = await run({ ...sbx, client: 'mobile/2.14.4' }, { topic: 'account' });
    const sec = t.slice(t.indexOf('## This client'), t.indexOf('## Forsion account'));
    expect(sec).toContain('the Forsion Android app');
    expect(sec).toMatch(/Not on this client: Mini Panel/);
    expect(sec).toMatch(/Only on this client: letting Tangu operate the phone/);
    expect(sec).toContain('设置 → 高级 → 实验功能');
    expect(sec).toContain('only in conversations started on that phone');
    expect(sec).not.toContain('cloud mode'); // 手机也能连自己的 Unit / 本机引擎,只说界面这一端
    expect(sec).toContain('⋯ menu');
  });

  it('桌面:桌面专属的不列为没有,只列手机专属的', async () => {
    const t = await run({ ...base, client: 'desktop/2.14.4' }, { topic: 'git' });
    const sec = t.slice(t.indexOf('## This client'), t.indexOf('## Forsion Git'));
    expect(sec).toContain('the Forsion desktop app');
    expect(sec).not.toMatch(/Not on this client: Mini Panel/);
    expect(sec).toMatch(/Not on this client: letting Tangu operate the phone.*only in the Android app/);
    expect(sec).toMatch(/Only on this client: Mini Panel/);
  });

  it('认不出客户端就不输出这一节(不缺省成桌面);这一节排在正文最前', async () => {
    for (const client of [undefined, 'cli/1']) expect(await run({ ...base, client }, { topic: 'git' })).not.toContain('## This client');
    expect(await run({ ...base, client: 'desktop/2.14.4', remote: { via: 'x' } as any }, { topic: 'git' })).not.toContain('## This client');
    const t = forsionGuide({ host: false, gitTools: false, account: false, accountAction: false, marketplace: false, webFetch: true, client: 'web' });
    expect((t.match(/^## .+$/gm) ?? [])[0]).toBe('## This client');
    expect(clientSection(undefined)).toBe('');
  });

  it('能力清单每条都有出处', () => {
    for (const f of CLIENT_FEATURES) expect(f.source).toMatch(/docs\/|desktop\/|mobile\/|web\//);
  });
});
