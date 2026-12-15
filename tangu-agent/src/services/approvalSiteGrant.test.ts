/**
 * 按网站放行(12-07,services/browserSiteGrants.ts):Tangu 在用户自己的标签上点击 / 输入 / 按键 / 后退时,
 * 审批卡带网站栏和「允许这个网站」;点了之后这个网站上这几样动作不再问。走真实的 gateToolCall + 冒充的扩展,
 * 只 mock 事件总线与 hook。钉住:网址现读(用户自己点到别的网站去了就不认)、页内执行 JS 不在内、远端不认、
 * 没给 browserSessionId 的调用方不认、名单读不了时不放行也不覆盖。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ publish: vi.fn(async (..._args: any[]) => 1) }));
vi.mock('./eventBus.js', () => ({ publish: state.publish }));
vi.mock('../hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { gateToolCall, resolveApproval } from './approvals.js';
import { EXTENSION_ID, extensionStatus, extensionToken, startBrowserExtensionBridge, stopBrowserExtensionBridge } from './browserExtension.js';
import { grantSite, isSiteGranted, listSiteGrants, revokeSite, siteOf } from './browserSiteGrants.js';
import { browserTabsProvider, browserToolsProvider } from '../tools/builtin/browserTools.js';
import { forsionConfigPaths, protectedHostPaths } from '../sandbox/hostSandboxProtection.js';
import { createTanguProfile } from '../profiles/index.js';
import type { ToolCall } from '../core/types.js';
import type { ToolContext } from '../tools/toolTypes.js';

const profile = createTanguProfile({ sandboxMode: 'none' });
const freePort = (): Promise<number> => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
const saved = { home: process.env.TANGU_HOME, port: process.env.TANGU_BROWSER_EXTENSION_PORT, on: process.env.TANGU_BROWSER_EXTENSION };

let ws: WebSocket | null = null;
let home = '';
/** 用户的标签 2 此刻的网址(测试中途改它 = 用户自己把那个标签点到了别的网站)。 */
let tab2Url = 'https://www.bilibili.com/video/BV1';
/** 扩展真正收到的点击(执行前核网站对不上时不该有)。 */
const clicks: number[] = [];

function handle(m: any): any {
  switch (m.method) {
    case 'tabs.list':
      return { tabs: [
        { id: 1, title: 'Inbox', url: 'https://mail.example/', active: true, focused: true, tangu: false },
        { id: 2, title: 'Video', url: tab2Url, active: false, focused: false, tangu: false },
      ] };
    case 'page.read': return { ok: true, title: 'Video', url: tab2Url, text: 'x', snapshot: '- button "Like" [ref=e1]', refCount: 1 };
    case 'page.click': clicks.push(m.params?.tabId); return { url: tab2Url, title: 'Video' };
    default: throw new Error(`unexpected ${m.method}`);
  }
}

async function connectFake(): Promise<WebSocket> {
  const port = Number(process.env.TANGU_BROWSER_EXTENSION_PORT);
  const sock = new WebSocket(`ws://127.0.0.1:${port}/tangu-browser`, { origin: `chrome-extension://${EXTENSION_ID}` });
  const hmac = (msg: string): string => createHmac('sha256', extensionToken()).update(msg).digest('hex');
  const welcomed = new Promise((r) => sock.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type === 'challenge') { sock.send(JSON.stringify({ type: 'auth', proof: hmac(`client:${m.nonce}`) })); return; }
    if (m.type === 'welcome') { r(m); return; }
    if (m.id != null) { try { sock.send(JSON.stringify({ id: m.id, result: handle(m) })); } catch (e: any) { sock.send(JSON.stringify({ id: m.id, error: e.message })); } }
  }));
  await new Promise((r) => sock.on('open', r));
  sock.send(JSON.stringify({ type: 'hello', nonce: 'ab'.repeat(16), version: 'test' }));
  await welcomed;
  return sock;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-site-grant-'));
  process.env.TANGU_HOME = home;
  process.env.TANGU_BROWSER_EXTENSION_PORT = String(await freePort());
  process.env.TANGU_BROWSER_EXTENSION = '1';
  startBrowserExtensionBridge();
  for (let i = 0; i < 50 && !extensionStatus().listening; i++) await new Promise((r) => setTimeout(r, 20));
  ws = await connectFake();
  tab2Url = 'https://www.bilibili.com/video/BV1';
  clicks.length = 0;
  state.publish.mockClear();
});
afterEach(() => {
  try { ws?.close(); } catch { /* ignore */ }
  stopBrowserExtensionBridge();
  for (const [k, v] of [['TANGU_HOME', saved.home], ['TANGU_BROWSER_EXTENSION_PORT', saved.port], ['TANGU_BROWSER_EXTENSION', saved.on]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const call = (name: string, args: Record<string, unknown> = { ref: 'e1' }): ToolCall =>
  ({ id: `c-${Math.random()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as ToolCall;

/** 新会话选中用户的标签 2(之后点按就落在它上面,要批)。 */
async function pickUserTab(): Promise<ToolContext> {
  const ctx: ToolContext = { userId: 'u1', sessionId: `s-${Math.random()}`, appId: profile.appId, profile, execMode: 'host', approvalMode: 'auto-edit' };
  const tabs = browserTabsProvider.tools()[0];
  await tabs.execute({ select: 't2' }, ctx);
  return ctx;
}
const gateCtx = (ctx: ToolContext, extra: Record<string, unknown> = {}): any =>
  ({ sessionId: ctx.sessionId, execMode: 'host', approvalMode: 'auto-edit', cwd: '/tmp', browserSessionId: ctx.sessionId, ...extra });

/** 过闸;要问就把卡的 payload 交给 answer 决定怎么答。返回决定和卡(没问则 card = null)。 */
async function gate(runId: string, c: ToolCall, g: any, answer: 'approve' | 'approve_site' | 'reject' = 'reject'): Promise<{ decision: any; card: any }> {
  state.publish.mockClear();
  const pending = gateToolCall(runId, c, g);
  const asked = await Promise.race([
    vi.waitFor(() => { const hit = state.publish.mock.calls.find((a: any[]) => a[0] === runId && a[1] === 'approval_request'); if (!hit) throw new Error('not yet'); return hit; }, { timeout: 2000 }).then((hit: any) => hit[2]),
    pending.then(() => null),
  ]);
  if (asked) resolveApproval(asked.approvalId, { action: answer });
  return { decision: await pending, card: asked };
}

describe('siteOf', () => {
  it('keeps scheme + host + port; refuses non-web and credentialed URLs', () => {
    expect(siteOf('https://Mail.Example.com/inbox?x=1#y')).toBe('https://mail.example.com');
    expect(siteOf('http://localhost:8080/a')).toBe('http://localhost:8080');
    expect(siteOf('chrome://extensions')).toBeNull();
    expect(siteOf('file:///etc/passwd')).toBeNull();
    expect(siteOf('https://user:pw@example.com/')).toBeNull();
    expect(siteOf('not a url')).toBeNull();
    expect(siteOf(42)).toBeNull();
  });
});

describe('按网站放行 × 审批闸', () => {
  it('the card names the site and offers it; after approve_site the same site stops asking', async () => {
    const ctx = await pickUserTab();
    const first = await gate('sg1', call('browser_click'), gateCtx(ctx), 'approve_site');
    expect(first.card.browser).toEqual({ site: 'https://www.bilibili.com', siteGrant: true });
    expect(first.decision).toMatchObject({ action: 'approve', userConfirmed: true, expectSite: 'https://www.bilibili.com' }); // 执行前要再核的网站跟着决定走
    expect(await isSiteGranted('https://www.bilibili.com')).toBe(true);
    for (const name of ['browser_click', 'browser_type', 'browser_press', 'browser_back']) {
      const again = await gate(`sg2-${name}`, call(name, name === 'browser_type' ? { ref: 'e1', text: 'hi' } : name === 'browser_press' ? { key: 'Enter' } : { ref: 'e1' }), gateCtx(ctx));
      expect(again.card).toBeNull();
      expect(again.decision).toEqual({ action: 'approve', expectSite: 'https://www.bilibili.com' });
    }
    // 另一个会话选中同一个网站的标签:放行是按网站记的,一样不问
    const other = await pickUserTab();
    expect((await gate('sg3', call('browser_click'), gateCtx(other))).card).toBeNull();
  });

  it('running JS in the page is not covered: still asks, and the card offers no site button', async () => {
    const ctx = await pickUserTab();
    await grantSite('https://www.bilibili.com');
    const r = await gate('sg4', call('browser_console', { expression: 'document.cookie' }), gateCtx(ctx));
    expect(r.card.browser).toEqual({ site: 'https://www.bilibili.com', siteGrant: false });
    expect(r.decision.action).toBe('reject');
    // 卡上没给按钮:就算有人发 approve_site,也只算这一次,不往名单里加
    await revokeSite('https://www.bilibili.com');
    await gate('sg5', call('browser_console', { expression: '1' }), gateCtx(ctx), 'approve_site');
    expect(await isSiteGranted('https://www.bilibili.com')).toBe(false);
  });

  it('the site is read live: if the user navigates that tab to another site, the grant does not carry over', async () => {
    const ctx = await pickUserTab();
    await grantSite('https://www.bilibili.com');
    tab2Url = 'https://bank.example/transfer';
    const r = await gate('sg6', call('browser_click'), gateCtx(ctx));
    expect(r.card.browser).toEqual({ site: 'https://bank.example', siteGrant: true });
  });

  it('remote-tainted runs and callers that do not say which session the browser tools use are not covered', async () => {
    const ctx = await pickUserTab();
    await grantSite('https://www.bilibili.com');
    const remote = await gate('sg7', call('browser_click'), gateCtx(ctx, { remote: { via: 'tunnel', marked: true } }));
    expect(remote.card).not.toBeNull();
    const noSession = await gate('sg8', call('browser_click'), gateCtx(ctx, { browserSessionId: undefined }));
    expect(noSession.card.browser).toEqual({ siteGrant: false });
  });

  it('a revoked site asks again', async () => {
    const ctx = await pickUserTab();
    await grantSite('https://www.bilibili.com');
    expect((await gate('sg9', call('browser_click'), gateCtx(ctx))).card).toBeNull();
    expect(await revokeSite('https://www.bilibili.com')).toBe(true);
    expect((await gate('sg10', call('browser_click'), gateCtx(ctx))).card).not.toBeNull();
  });

  it('an unreadable grant file means "unknown": nothing is allowed, and approve_site does not overwrite it', async () => {
    const ctx = await pickUserTab();
    const file = join(home, 'browser-sites.json');
    writeFileSync(file, '{"version":1,"sites":[{"origin":"https://www.bilibili.com","grantedAt":"x"}'); // 半截(断电)
    const r = await gate('sg11', call('browser_click'), gateCtx(ctx), 'approve_site');
    expect(r.card).not.toBeNull();
    expect(r.decision.action).toBe('approve'); // 这一次照样批准
    expect(readFileSync(file, 'utf8')).toBe('{"version":1,"sites":[{"origin":"https://www.bilibili.com","grantedAt":"x"}');
    expect(await listSiteGrants()).toMatchObject({ ok: false });
    await expect(revokeSite('https://www.bilibili.com')).rejects.toThrow(/not valid JSON/);
  });

  it("Tangu's own tab never asks, so it carries no browser info", async () => {
    const ctx: ToolContext = { userId: 'u1', sessionId: `s-${Math.random()}`, appId: profile.appId, profile, execMode: 'host', approvalMode: 'auto-edit' };
    expect((await gate('sg12', call('browser_click'), gateCtx(ctx))).card).toBeNull(); // 没选标签 = 执行侧会拒,闸门也不问
  });

  it('"always allow" on a user-tab card counts once: the engine does not remember it (the card offers "Allow <site>" instead)', async () => {
    const ctx = await pickUserTab();
    const first = await gate('sg13', call('browser_console', { expression: '1' }), gateCtx(ctx), 'approve_always' as any);
    expect(first.decision.action).toBe('approve');
    expect((await gate('sg14', call('browser_console', { expression: '2' }), gateCtx(ctx))).card).not.toBeNull(); // 运行 JS 照旧每次问
  });

  it('does not persist a site grant if the turn changes before the answer settles', async () => {
    const ctx = await pickUserTab();
    let current = true;
    const pending = gateToolCall('sg-stale', call('browser_click'), gateCtx(ctx, { approvalTurnIsCurrent: () => current }));
    const card = await vi.waitFor(() => {
      const hit = state.publish.mock.calls.find((a: any[]) => a[0] === 'sg-stale' && a[1] === 'approval_request');
      if (!hit) throw new Error('missing approval');
      return hit[2];
    });
    expect(card.browser.siteGrant).toBe(true);
    expect(resolveApproval(card.approvalId, { action: 'approve_site' }, 'sg-stale')).toBe(true);
    current = false;
    expect(await pending).toMatchObject({ userConfirmed: true, expectSite: card.browser.site });
    expect(await isSiteGranted(card.browser.site)).toBe(false);
    expect((await gate('sg-fresh', call('browser_click'), gateCtx(ctx))).card.browser.site).toBe(card.browser.site);
  });

  it('an approval edited on the card does not remember the site', async () => {
    const ctx = await pickUserTab();
    state.publish.mockClear();
    const c = call('browser_click');
    const pending = gateToolCall('sg15', c, gateCtx(ctx));
    const card: any = await vi.waitFor(() => { const hit = state.publish.mock.calls.find((a: any[]) => a[0] === 'sg15' && a[1] === 'approval_request'); if (!hit) throw new Error('not yet'); return hit[2]; });
    resolveApproval(card.approvalId, { action: 'approve_site', argsOverride: { ref: 'e1' } } as any);
    expect((await pending).action).toBe('approve');
    expect(await isSiteGranted('https://www.bilibili.com')).toBe(false);
  });

  it('the approved site is checked again right before acting: if the tab moved to another site, nothing is clicked', async () => {
    const ctx = await pickUserTab();
    await grantSite('https://www.bilibili.com');
    const click = browserToolsProvider.tools().find((t) => t.name === 'browser_click')!;
    const d1 = await gate('sg16', call('browser_click'), gateCtx(ctx));
    expect(d1.card).toBeNull();
    expect(String(await click.execute({ ref: 'e1' }, { ...ctx, expectSite: d1.decision.expectSite }))).not.toMatch(/Nothing was done/);
    expect(clicks).toHaveLength(1);
    const d2 = await gate('sg17', call('browser_click'), gateCtx(ctx));
    expect(d2.card).toBeNull(); // 过闸时还在 bilibili
    tab2Url = 'https://bank.example/transfer'; // 执行前用户把标签点到了别的网站
    const out = String(await click.execute({ ref: 'e1' }, { ...ctx, expectSite: d2.decision.expectSite }));
    expect(out).toMatch(/now on bank\.example.*Nothing was done/s);
    expect(clicks).toHaveLength(1);
  });

  it('the main loop (both the direct and the parked path) and sub-agents hand the decision\'s site to the tool, so the re-check is not skipped', () => {
    const src = (f: string): string => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    // 少了哪一处,执行前现核在那一路就静默跳过(子代理的 ctx 从父 run 展开而来,不能靠继承)
    const loop = src('./agentLoop.ts');
    expect(loop).toMatch(/return runApprovedCall\(call, withArgsOverride\(effCall, decision\), [^\n]*step, decision, ptc\);/);
    expect(loop).toMatch(/done = await runApprovedCall\(e\.call, withArgsOverride\(e\.effCall, d\), [^\n]*e\.step, d\);/);
    expect(loop).toMatch(/const runApprovedCall = async \([^\n]*decision: ApprovalDecision[^\n]*\{\s*const \{[^}]*\bexpectSite\b[^}]*\} = decision;/);
    expect(loop).toMatch(/const executionContext = \{[^\n]*toolCallId: call\.id, expectSite,/);
    expect(src('./subAgent.ts')).toMatch(/const execCtx = \{\s*\.\.\.subCtx,\s*toolCallId: call\.id,\s*expectSite: decision\?\.expectSite,/);
  });

  it('the grant file is a protected config path, and a link to a missing file reads as "unknown", not empty', async () => {
    const file = join(home, 'browser-sites.json');
    expect(protectedHostPaths()).toContain(file);
    expect(forsionConfigPaths()).toContain(file);
    symlinkSync(join(home, 'gone', 'sites.json'), file);
    expect(await listSiteGrants()).toMatchObject({ ok: false });
    await expect(grantSite('https://www.bilibili.com')).rejects.toThrow(/missing file/);
    await expect(revokeSite('https://www.bilibili.com')).rejects.toThrow(/missing file/);
  });
});
