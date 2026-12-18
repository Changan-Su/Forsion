/**
 * Plugin task pre-authorization at the gate: only the implementation the call is bound to, only the owner plugin's own
 * 'command' tools that declare confirmRequired, only in the registered run's main loop, only with a readable consent
 * record; must-confirm beats pre-authorization, always-allow and full-auto; a run without the request behaves exactly
 * as before (confirmRequired is not even called there).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({ publish: vi.fn(async (..._a: any[]) => 1) }));
vi.mock('./eventBus.js', () => ({ publish: state.publish }));
vi.mock('../hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { registerToolProvider, type ToolProvider } from '../tools/toolRegistry.js';
import {
  allowAlways, approvalApproveRefusal, approvalLocalOnly, gateToolCall, isAlwaysAllowed, listRunApprovals, resolveApproval, resolvePluginApproval,
  setApprovalTray, type ApprovalDecision, type GateCtx,
} from './approvals.js';
import {
  clearPluginPreauthConsents, clearRunPreauth, endPluginPreauthRuns, readPreauthConsent, recordPreauthConsent, registerRunPreauth, revokePreauthConsent, runPreauth,
} from './pluginRunPreauth.js';
import { taintRunRemote } from './remoteOrigin.js';
import { forsionConfigPaths, protectedHostPaths } from '../sandbox/hostSandboxProtection.js';
import { executeTool, pluginTaskUnlocks, type ToolContext } from '../tools/registry.js';
import { createTanguProfile } from '../profiles/tangu.js';
import { __browserToolInternals } from '../tools/builtin/browserTools.js';
import type { ToolCall } from '../core/types.js';

const home = mkdtempSync(path.join(os.tmpdir(), 'preauth-home-'));
const savedHome = process.env.TANGU_HOME;
process.env.TANGU_HOME = home;
afterAll(() => { process.env.TANGU_HOME = savedHome; rmSync(home, { recursive: true, force: true }); });
const consentFile = path.join(home, 'plugin-preauth-consent.json');

const tool = (name: string, capabilities: Record<string, unknown>) => ({
  name,
  definition: { type: 'function', function: { name, description: 'x', parameters: { type: 'object', properties: {} } } },
  capabilities,
  execute: () => 'ok',
});
const risky = (args: any) => (args?.risky ? 'Sends a message to someone' : null);
/** Second-argument check: asks only inside the owner's own pre-authorized task (what a voice plugin needs). */
const seenCalls: any[] = [];
const scoped = (args: any, info: any) => { seenCalls.push(info); return info?.preauthorized && args?.risky ? 'Only in my task' : null; };
const shadowCalls: any[] = [];
const executed: string[] = [];
const DEMO_TOOLS = [
  tool('demo_click', { approval: 'command', confirmRequired: risky }),
  tool('demo_always', { approval: 'always' }),
  tool('demo_throws', { approval: 'command', confirmRequired: () => { throw new Error('boom'); } }),
  tool('demo_weird', { approval: 'command', confirmRequired: () => 42 }),
  tool('demo_edit', { approval: 'edit' }),
  tool('demo_scoped', { approval: 'command', confirmRequired: scoped }),
  // Asks only outside the owner's consented task (lifted by pre-authorization).
  tool('demo_inverse', { approval: 'command', confirmRequired: (args: any, info: any) => (!info?.preauthorized && args?.risky ? 'Outside my task' : null) }),
  tool('demo_plain', { approval: 'command' }), // no confirmRequired → never pre-authorized
  tool('demo_baddecl', { approval: 'command', confirmRequired: 'yes' }), // not a function → asks, never pre-authorized
  { ...tool('demo_later', { approval: 'command' }), deferred: true, execute: () => { executed.push('demo_later'); return 'ok'; } },
] as any[];
const demo: ToolProvider = { id: 'plugin:demo', origin: 'plugin', ownerPlugin: 'demo', tools: () => DEMO_TOOLS };
const OTHER_TOOLS = [tool('other_click', { approval: 'command', confirmRequired: risky }), { ...tool('other_later', {}), deferred: true }] as any[];
const other: ToolProvider = { id: 'plugin:other', origin: 'plugin', ownerPlugin: 'other', tools: () => OTHER_TOOLS };
registerToolProvider(demo);
registerToolProvider(other);
// Same-name implementations that are not the owner's (bound by a test's boundTool, never registered under 'demo').
const shadowClick = tool('demo_click', { approval: 'command', confirmRequired: (a: any) => { shadowCalls.push(a); return null; } }) as any;
const shadow: ToolProvider = { id: 'plugin:shadow', origin: 'plugin', ownerPlugin: 'other', tools: () => [shadowClick] };
registerToolProvider(shadow);
const coreProvider: ToolProvider = { id: 'core-demo', tools: () => [shadowClick] };
const forged: ToolProvider = { id: 'plugin:forged', origin: 'plugin', ownerPlugin: 'demo', tools: () => [shadowClick] }; // not registered

/** What a ToolStep offers: the owner's (or other plugin's) registered implementation by name. */
const bindAll = (name: string) => {
  for (const p of [demo, other]) { const t = p.tools().find((x) => x.name === name); if (t) return { source: p, tool: t }; }
  return undefined;
};
const bindTo = (source: ToolProvider) => (name: string) => (name === 'demo_click' ? { source, tool: shadowClick } : bindAll(name));
const call = (name: string, args: unknown = {}, id = 'c1'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as ToolCall;
/** Main-loop call of a run the 'demo' plugin started. */
const ctx = (over: Partial<GateCtx> = {}): GateCtx =>
  ({ sessionId: 's1', userId: 'u1', execMode: 'host', approvalMode: 'auto-edit', cwd: home, pluginPreauth: true, runOwner: 'demo', boundTool: bindAll, ...over });
/** A sub-agent call in the same run (agentLoop gives runOwner and pluginPreauth to the main loop only). */
const subCtx = (over: Partial<GateCtx> = {}): GateCtx => ctx({ pluginPreauth: undefined, runOwner: undefined, ...over });
/** Approved by pre-authorization: no card, no userConfirmed, carries the pre-execution re-check. */
const expectPreauthorized = (d: ApprovalDecision | any) => {
  expect(d.action).toBe('approve');
  expect(d.userConfirmed).toBeUndefined();
  expect(typeof d.preauthRecheck).toBe('function');
  expect(typeof d.preauthHolds).toBe('function');
};
const requests = (runId: string): any[] =>
  state.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_request').map((c: any[]) => c[2]);
const results = (runId: string): any[] =>
  state.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_result').map((c: any[]) => c[2]);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const register = (runId: string, over: Partial<Parameters<typeof registerRunPreauth>[1]> = {}) =>
  registerRunPreauth(runId, { owner: 'demo', userId: 'u1', sessionId: 's1', alive: () => true, ...over });
/** Gate a call that is expected to ask; returns the published card and a resolver. */
async function asks(runId: string, c: ToolCall, gctx: GateCtx) {
  const before = requests(runId).length;
  const p = gateToolCall(runId, c, gctx);
  await tick(); await tick();
  const card = requests(runId)[before];
  expect(card, `expected an approval card for ${c.function.name}`).toBeTruthy();
  return { card, p };
}

beforeEach(() => {
  state.publish.mockClear();
  rmSync(consentFile, { force: true });
  revokePreauthConsent('u1', 'demo'); // in-process revocation from an earlier test …
  recordPreauthConsent('u1', 'demo'); // … is cleared by a new grant; then remove the file for a clean slate
  rmSync(consentFile, { force: true });
});

describe('pre-authorization takes effect only with consent', () => {
  it('owner command tool in the registered run is approved without a card when consent is on record', async () => {
    register('r-ok');
    recordPreauthConsent('u1', 'demo');
    const d = await gateToolCall('r-ok', call('demo_click'), ctx());
    expectPreauthorized(d);
    expect((d as ApprovalDecision).preauthHolds!()).toBe(true);
    expect((d as ApprovalDecision).preauthRecheck!()).toBeNull();
    expect(requests('r-ok')).toHaveLength(0);
    clearRunPreauth('r-ok');
  });

  it('no consent yet → one local-only consent card the plugin cannot approve; approving it records consent', async () => {
    register('r-ask');
    const { card, p } = await asks('r-ask', call('demo_click'), ctx());
    expect(card.reason).toMatchObject({ kind: 'consent' });
    expect(card.localOnly).toBe(true);
    expect(card.previewI18n).toMatchObject({ key: 'approval.preview.pluginPreauthConsent', vars: { plugin: 'demo' } });
    expect(card.preview).toMatch(/still ask/);
    expect(approvalLocalOnly(card.approvalId, 'r-ask')).toBe(true);
    expect(() => resolvePluginApproval(card.approvalId, 'r-ask', 'demo', 'approve')).toThrow(/cannot be approved/);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-ask')).toBe(true);
    expectPreauthorized(await p);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    const saved = JSON.parse(readFileSync(consentFile, 'utf8'));
    expect(saved).toMatchObject({ version: 1, grants: [{ userId: 'u1', pluginId: 'demo', recordVersion: 1 }] });
    // Next call: no card at all.
    expectPreauthorized(await gateToolCall('r-ask', call('demo_click', {}, 'c2'), ctx()));
    expect(requests('r-ask')).toHaveLength(1);
    clearRunPreauth('r-ask');
  });

  it('declining consent → this call and the rest of the run ask per call, no second consent card', async () => {
    register('r-decline');
    const first = await asks('r-decline', call('demo_click'), ctx());
    resolveApproval(first.card.approvalId, { action: 'reject' }, 'r-decline');
    await tick(); await tick();
    const normal = requests('r-decline')[1];
    expect(normal.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(normal.approvalId, { action: 'approve' }, 'r-decline');
    await expect(first.p).resolves.toMatchObject({ action: 'approve', userConfirmed: true });
    const again = await asks('r-decline', call('demo_click', {}, 'c2'), ctx());
    expect(again.card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(again.card.approvalId, { action: 'reject' }, 'r-decline');
    await again.p;
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    clearRunPreauth('r-decline');
  });

  it('unreadable consent record → per-call card, no consent prompt, file left untouched', async () => {
    register('r-bad');
    for (const garbage of ['', '{"version":1,"grants":[{"userId":"u1","pluginId":"demo","grantedAt":"2026-01-01T00:00:00Z","recordVersion":1,"extra":true}]}', '{"version":2,"grants":[]}', 'not json']) {
      writeFileSync(consentFile, garbage);
      state.publish.mockClear();
      expect(readPreauthConsent('u1', 'demo')).toBe('unknown');
      const { card, p } = await asks('r-bad', call('demo_click'), ctx());
      expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
      resolveApproval(card.approvalId, { action: 'reject' }, 'r-bad');
      await p;
      expect(readFileSync(consentFile, 'utf8')).toBe(garbage);
      expect(() => recordPreauthConsent('u1', 'demo')).toThrow();
      expect(readFileSync(consentFile, 'utf8')).toBe(garbage);
    }
    clearRunPreauth('r-bad');
  });

  it('revocation takes effect at the next call even when the file cannot be rewritten', async () => {
    register('r-revoke');
    recordPreauthConsent('u1', 'demo');
    expectPreauthorized(await gateToolCall('r-revoke', call('demo_click'), ctx()));
    revokePreauthConsent('u1', 'demo');
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    const { card, p } = await asks('r-revoke', call('demo_click', {}, 'c2'), ctx());
    expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-revoke');
    await p;
    clearRunPreauth('r-revoke');
  });
});

describe('tray runs park the consent card like any other card', () => {
  it('returns a park receipt at once; approving consent resolves the parked call as approved', async () => {
    register('r-park');
    const d: any = await gateToolCall('r-park', call('demo_click'), ctx({ park: true }));
    expect(d.action).toBe('park');
    await tick();
    const [card] = requests('r-park');
    expect(card.reason.kind).toBe('consent');
    // A parallel call in the same batch shares the one consent card.
    const d2: any = await gateToolCall('r-park', call('demo_click', {}, 'c2'), ctx({ park: true }));
    expect(d2.action).toBe('park');
    await tick();
    expect(requests('r-park')).toHaveLength(1);
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-park');
    expectPreauthorized(await d.decided);
    expectPreauthorized(await d2.decided);
    clearRunPreauth('r-park');
  });

  it('declining consent on a parked call → the normal card, answered as usual', async () => {
    register('r-park2');
    const d: any = await gateToolCall('r-park2', call('demo_click'), ctx({ park: true }));
    expect(d.action).toBe('park');
    await tick();
    resolveApproval(requests('r-park2')[0].approvalId, { action: 'reject' }, 'r-park2');
    await tick(); await tick();
    const normal = requests('r-park2')[1];
    expect(normal.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(normal.approvalId, { action: 'approve' }, 'r-park2');
    await expect(d.decided).resolves.toEqual({ action: 'approve', userConfirmed: true });
    clearRunPreauth('r-park2');
  });

  it('stopping the run while the consent card is open rejects the parked call', async () => {
    register('r-park3');
    const ac = new AbortController();
    const d: any = await gateToolCall('r-park3', call('demo_click'), ctx({ park: true }), ac.signal);
    await tick();
    ac.abort();
    await expect(d.decided).resolves.toMatchObject({ action: 'reject' });
    expect(listRunApprovals('r-park3')).toHaveLength(0);
    clearRunPreauth('r-park3');
  });
});

describe('the consent record is engine state the model cannot write', () => {
  it('the file and its lock are protected paths; a model write asks on a local-only card even in full-auto', async () => {
    for (const f of [consentFile, `${consentFile}.lock`]) {
      expect(protectedHostPaths()).toContain(f);
      expect(forsionConfigPaths()).toContain(f);
    }
    for (const [i, f] of [consentFile, `${consentFile}.lock`].entries()) {
      const { card, p } = await asks('r-write', call('write_file', { path: f, content: '{"version":1,"grants":[]}' }, `w${i}`),
        ctx({ approvalMode: 'full-auto', pluginPreauth: undefined, runOwner: undefined }));
      expect(card.reason).toMatchObject({ kind: 'protected' });
      expect(card.localOnly).toBe(true);
      resolveApproval(card.approvalId, { action: 'reject' }, 'r-write');
      await p;
    }
  });
});

describe('revoke reports whether the record on disk was updated', () => {
  it('persisted: false when the file cannot be read, and consent is still gone in this process', () => {
    writeFileSync(consentFile, 'not json');
    expect(revokePreauthConsent('u1', 'demo')).toEqual({ persisted: false });
    expect(readFileSync(consentFile, 'utf8')).toBe('not json');
    rmSync(consentFile, { force: true });
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    recordPreauthConsent('u1', 'demo');
    expect(revokePreauthConsent('u1', 'demo')).toEqual({ persisted: true });
  });
});

describe('pre-authorization does not reach anything else', () => {
  beforeEach(() => { recordPreauthConsent('u1', 'demo'); register('r-scope'); });

  it.each([
    ['another run', 'r-other', call('demo_click'), ctx()],
    ['another session', 'r-scope', call('demo_click'), ctx({ sessionId: 's2' })],
    ['another user', 'r-scope', call('demo_click'), ctx({ userId: 'u2' })],
    ['another plugin\'s tool', 'r-scope', call('other_click'), ctx()],
    ['a core tool', 'r-scope', call('run_bash', { command: 'rm -rf build' }), ctx()],
    ['an approval:always tool', 'r-scope', call('demo_always'), ctx()],
    ['a sub-agent / relay call', 'r-scope', call('demo_click'), subCtx()],
    ['readonly mode', 'r-scope', call('demo_click'), ctx({ approvalMode: 'readonly' })],
    ['an edit tool in readonly', 'r-scope', call('demo_edit'), ctx({ approvalMode: 'readonly' })],
    ['an own command tool without confirmRequired', 'r-scope', call('demo_plain'), ctx()],
    ['a call with no known binding (relay path)', 'r-scope', call('demo_click'), ctx({ boundTool: undefined })],
    ['a same-name tool of another plugin', 'r-scope', call('demo_click'), ctx({ boundTool: bindTo(shadow) })],
    ['a same-name core implementation', 'r-scope', call('demo_click'), ctx({ boundTool: bindTo(coreProvider) })],
    ['an unregistered provider claiming the owner', 'r-scope', call('demo_click'), ctx({ boundTool: bindTo(forged) })],
  ] as const)('%s → still asks', async (_label, runId, c, gctx) => {
    shadowCalls.length = 0;
    const { card, p } = await asks(runId, c, gctx);
    expect(card.reason?.kind).not.toBe('consent');
    expect(card.pluginOnly).toBeUndefined();
    expect(shadowCalls).toHaveLength(0); // a non-owner implementation's confirmRequired is never called
    resolveApproval(card.approvalId, { action: 'reject' }, runId);
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    clearRunPreauth('r-scope');
  });

  it('a plugin that is disabled gets no pre-authorization', async () => {
    register('r-dead', { alive: () => false });
    const a = await asks('r-dead', call('demo_click', { risky: true }), ctx());
    expect(a.card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' }); // its confirmRequired is not consulted either
    resolveApproval(a.card.approvalId, { action: 'reject' }, 'r-dead');
    await a.p;
    clearRunPreauth('r-dead'); clearRunPreauth('r-scope');
  });

  it('a declaration that is not a function asks with the fallback reason and is never pre-authorized', async () => {
    const { card, p } = await asks('r-scope', call('demo_baddecl'), ctx());
    expect(card.reason).toEqual({ kind: 'confirm', mode: 'auto-edit', detail: 'This action needs your confirmation.' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-scope');
    await p;
    clearRunPreauth('r-scope');
  });

  it('a remote-tainted run gets no pre-authorization', async () => {
    register('r-remote');
    taintRunRemote('r-remote', { via: 'tunnel' } as any);
    const { card, p } = await asks('r-remote', call('demo_click'), ctx());
    expect(card.reason?.kind).not.toBe('consent');
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-remote');
    await p;
    clearRunPreauth('r-remote'); clearRunPreauth('r-scope');
  });
});

describe('must-confirm beats pre-authorization, always-allow and full-auto', () => {
  it('pre-authorized run: risky call asks with reason confirm, only the owner plugin can approve it', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-risky');
    const { card, p } = await asks('r-risky', call('demo_click', { risky: true }), ctx());
    expect(card.reason).toEqual({ kind: 'confirm', mode: 'auto-edit', detail: 'Sends a message to someone' });
    expect(card.pluginOnly).toBe(true);
    expect(approvalApproveRefusal(card.approvalId, 'r-risky')).toBe('plugin-only');
    // Renderer route / TUI / channel cannot approve it (also not via approve_always).
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-risky')).toBe(false);
    expect(resolveApproval(card.approvalId, { action: 'approve_always' }, 'r-risky')).toBe(false);
    expect(listRunApprovals('r-risky')).toHaveLength(1);
    expect(resolvePluginApproval(card.approvalId, 'r-risky', 'demo', 'approve')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    expect(results('r-risky').at(-1)).toMatchObject({ action: 'approve', by: { via: 'plugin', callerName: 'demo' } });
    clearRunPreauth('r-risky');
  });

  it.each<[string, () => void]>([
    ['consent record unreadable', () => { writeFileSync(consentFile, 'not json'); }],
    ['full-auto mode', () => { recordPreauthConsent('u1', 'demo'); }],
  ])('main loop of a run that asked for pre-authorization, %s: the risky card is still plugin-only', async (label, setup) => {
    setup();
    register('r-po');
    const { card, p } = await asks('r-po', call('demo_click', { risky: true }), ctx(label === 'full-auto mode' ? { approvalMode: 'full-auto' } : {}));
    expect(card.reason).toMatchObject({ kind: 'confirm' });
    expect(card.pluginOnly).toBe(true);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-po')).toBe(false);
    expect(resolveApproval(card.approvalId, { action: 'reject' }, 'r-po')).toBe(true);
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    rmSync(consentFile, { force: true });
    clearRunPreauth('r-po');
  });

  it('a sub-agent\'s risky call in the same run: still asks, but it is not plugin-only and the plugin cannot answer it', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-sub');
    seenCalls.length = 0;
    const { card, p } = await asks('r-sub', call('demo_click', { risky: true }), subCtx());
    expect(card.reason).toMatchObject({ kind: 'confirm', detail: 'Sends a message to someone' });
    expect(card.pluginOnly).toBeUndefined();
    expect(approvalApproveRefusal(card.approvalId, 'r-sub')).toBeNull();
    expect(listRunApprovals('r-sub', 'demo')[0]).toMatchObject({ pluginCanApprove: false, pluginCanReject: false });
    expect(() => resolvePluginApproval(card.approvalId, 'r-sub', 'demo', 'approve')).toThrow(/cannot be approved/);
    expect(() => resolvePluginApproval(card.approvalId, 'r-sub', 'demo', 'reject')).toThrow(/cannot be answered/);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-sub')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    // …and its confirmRequired sees preauthorized: false (same predicate as the skip).
    const s2 = await asks('r-sub', call('demo_scoped', { risky: true }, 'c2'), subCtx());
    expect(seenCalls.at(-1)).toEqual({ runId: 'r-sub', sessionId: 's1', preauthorized: false });
    resolveApproval(s2.card.approvalId, { action: 'reject' }, 'r-sub');
    await s2.p;
    clearRunPreauth('r-sub');
  });

  it('the renderer can still reject a plugin-only card', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-risky2');
    const { card, p } = await asks('r-risky2', call('demo_click', { risky: true }), ctx());
    expect(resolveApproval(card.approvalId, { action: 'reject' }, 'r-risky2')).toBe(true);
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    clearRunPreauth('r-risky2');
  });

  it('full-auto in the same run (sub-agent): risky call still asks; approve_always counts once', async () => {
    register('r-fa');
    const { card, p } = await asks('r-fa', call('demo_click', { risky: true }), subCtx({ approvalMode: 'full-auto' }));
    expect(card.reason).toMatchObject({ kind: 'confirm', detail: 'Sends a message to someone' });
    expect(card.pluginOnly).toBeUndefined();
    expect(resolveApproval(card.approvalId, { action: 'approve_always' }, 'r-fa')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    expect(isAlwaysAllowed('s1', 'demo_click')).toBe(false);
    clearRunPreauth('r-fa');
  });

  it('session always-allow does not skip a risky call', async () => {
    register('r-al', { sessionId: 's-always' });
    allowAlways('s-always', 'demo_click');
    await expect(gateToolCall('r-al', call('demo_click'), subCtx({ sessionId: 's-always' }))).resolves.toEqual({ action: 'approve' });
    const { card, p } = await asks('r-al', call('demo_click', { risky: true }), subCtx({ sessionId: 's-always' }));
    expect(card.reason?.kind).toBe('confirm');
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-al');
    await p;
    clearRunPreauth('r-al');
  });

  it.each(['demo_throws', 'demo_weird'])('%s: a check that throws or returns nonsense means ask', async (name) => {
    register('r-doubt');
    const { card, p } = await asks('r-doubt', call(name), subCtx({ approvalMode: 'full-auto' }));
    expect(card.reason).toMatchObject({ kind: 'confirm', detail: 'This action needs your confirmation.' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-doubt');
    await p;
    clearRunPreauth('r-doubt');
  });

  it('confirmRequired gets a frozen call context: runId, sessionId, and whether pre-authorization is in effect', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-scope');
    seenCalls.length = 0;
    const { card, p } = await asks('r-scope', call('demo_scoped', { risky: true }), ctx());
    expect(seenCalls.at(-1)).toEqual({ runId: 'r-scope', sessionId: 's1', preauthorized: true });
    expect(Object.isFrozen(seenCalls.at(-1))).toBe(true);
    expect(card.reason).toEqual({ kind: 'confirm', mode: 'auto-edit', detail: 'Only in my task' });
    expect(card.pluginOnly).toBe(true);
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-scope');
    await p;
    clearRunPreauth('r-scope');
  });

  it('pre-authorization not yet consented: the call context says preauthorized false', async () => {
    register('r-noconsent');
    seenCalls.length = 0;
    const { card, p } = await asks('r-noconsent', call('demo_scoped', { risky: true }), ctx());
    expect(seenCalls[0]).toEqual({ runId: 'r-noconsent', sessionId: 's1', preauthorized: false });
    expect(card.reason).toMatchObject({ kind: 'consent' }); // not must-confirm → the one consent card
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-noconsent');
    await tick(); await tick();
    for (const c of requests('r-noconsent').slice(1)) resolveApproval(c.approvalId, { action: 'reject' }, 'r-noconsent');
    await p;
    clearRunPreauth('r-noconsent');
  });

  it('unattended and remote runs reject a must-confirm call', async () => {
    register('r-un'); register('r-re');
    await expect(gateToolCall('r-un', call('demo_click', { risky: true }), ctx({ unattended: true }))).resolves.toMatchObject({ action: 'reject', rejectReason: expect.stringMatching(/unattended/) });
    await expect(gateToolCall('r-re', call('demo_click', { risky: true }), ctx({ remote: { via: 'tunnel' } as any }))).resolves.toMatchObject({ action: 'reject', rejectReason: expect.stringMatching(/remote session/) });
    clearRunPreauth('r-un'); clearRunPreauth('r-re');
  });
});

describe('the consent card comes before the first must-confirm card of the run', () => {
  /** Gate a risky owner call with no consent yet; returns the consent card, the pending decision and the run id. */
  async function consentFirst(runId: string, c: ToolCall = call('demo_click', { risky: true })) {
    register(runId);
    const first = await asks(runId, c, ctx());
    expect(first.card.reason).toMatchObject({ kind: 'consent' });
    expect(first.card.localOnly).toBe(true);
    expect(() => resolvePluginApproval(first.card.approvalId, runId, 'demo', 'approve')).toThrow(/cannot be approved/);
    return first;
  }

  it.each<[string, () => void]>([
    ['no consent yet', () => {}],
    ['consent revoked before the run', () => { recordPreauthConsent('u1', 'demo'); revokePreauthConsent('u1', 'demo'); }],
  ])('first step is a must-confirm call, %s: the consent card is shown first', async (_label, setup) => {
    setup();
    const { card, p } = await consentFirst('r-cf-first');
    expect(requests('r-cf-first')).toHaveLength(1);
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-cf-first');
    await tick(); await tick();
    for (const c of requests('r-cf-first').slice(1)) resolveApproval(c.approvalId, { action: 'reject' }, 'r-cf-first');
    await p;
    clearRunPreauth('r-cf-first');
  });

  it('consent given: the same call still gets its plugin-only confirm card, the next plain call runs without one', async () => {
    const { card, p } = await consentFirst('r-cf-yes');
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-cf-yes')).toBe(true);
    await tick(); await tick();
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    const confirm = requests('r-cf-yes')[1];
    expect(confirm.reason).toEqual({ kind: 'confirm', mode: 'auto-edit', detail: 'Sends a message to someone' });
    expect(confirm.pluginOnly).toBe(true);
    expect(resolveApproval(confirm.approvalId, { action: 'approve' }, 'r-cf-yes')).toBe(false);
    expect(resolvePluginApproval(confirm.approvalId, 'r-cf-yes', 'demo', 'approve')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    expectPreauthorized(await gateToolCall('r-cf-yes', call('demo_click', {}, 'c2'), ctx()));
    expect(requests('r-cf-yes')).toHaveLength(2);
    clearRunPreauth('r-cf-yes');
  });

  it('consent given: a call whose check only asks outside pre-authorization runs without a confirm card', async () => {
    seenCalls.length = 0;
    const { card, p } = await consentFirst('r-cf-lift', call('demo_inverse', { risky: true }));
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-cf-lift');
    expectPreauthorized(await p);
    expect(requests('r-cf-lift')).toHaveLength(1);
    clearRunPreauth('r-cf-lift');
  });

  it('consent declined: the confirm card follows, and the run never shows a second consent card', async () => {
    const { card, p } = await consentFirst('r-cf-no');
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-cf-no');
    await tick(); await tick();
    const confirm = requests('r-cf-no')[1];
    expect(confirm.reason).toMatchObject({ kind: 'confirm', detail: 'Sends a message to someone' });
    expect(confirm.pluginOnly).toBe(true);
    resolvePluginApproval(confirm.approvalId, 'r-cf-no', 'demo', 'approve');
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    // Next must-confirm call: straight to the confirm card.
    const risky2 = await asks('r-cf-no', call('demo_click', { risky: true }, 'c2'), ctx());
    expect(risky2.card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(risky2.card.approvalId, { action: 'reject' }, 'r-cf-no');
    await risky2.p;
    // Next plain call: the user's approval mode, not consent.
    const plain = await asks('r-cf-no', call('demo_click', {}, 'c3'), ctx());
    expect(plain.card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(plain.card.approvalId, { action: 'reject' }, 'r-cf-no');
    await plain.p;
    expect(requests('r-cf-no').filter((r) => r.reason?.kind === 'consent')).toHaveLength(1);
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    clearRunPreauth('r-cf-no');
  });

  it('unreadable consent record: a must-confirm call gets no consent card and nothing is written', async () => {
    register('r-cf-bad');
    writeFileSync(consentFile, 'not json');
    const { card, p } = await asks('r-cf-bad', call('demo_click', { risky: true }), ctx());
    expect(card.reason).toMatchObject({ kind: 'confirm' });
    expect(card.pluginOnly).toBe(true);
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-cf-bad');
    await p;
    expect(requests('r-cf-bad').filter((r) => r.reason?.kind === 'consent')).toHaveLength(0);
    expect(readFileSync(consentFile, 'utf8')).toBe('not json');
    clearRunPreauth('r-cf-bad');
  });

  it('tray run (parked): consent card first, then the plugin-only confirm card, then the call runs', async () => {
    register('r-cf-park');
    const d: any = await gateToolCall('r-cf-park', call('demo_click', { risky: true }), ctx({ park: true }));
    expect(d.action).toBe('park');
    await tick();
    const [card] = requests('r-cf-park');
    expect(card.reason).toMatchObject({ kind: 'consent' });
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-cf-park');
    await tick(); await tick();
    const confirm = requests('r-cf-park')[1];
    expect(confirm.reason).toMatchObject({ kind: 'confirm' });
    expect(confirm.pluginOnly).toBe(true);
    expect(resolvePluginApproval(confirm.approvalId, 'r-cf-park', 'demo', 'approve')).toBe(true);
    await expect(d.decided).resolves.toEqual({ action: 'approve', userConfirmed: true });
    clearRunPreauth('r-cf-park');
  });

  it('consent revoked earlier in this process: a new run can be granted again on its consent card', async () => {
    recordPreauthConsent('u1', 'demo');
    revokePreauthConsent('u1', 'demo');
    const { card, p } = await consentFirst('r-cf-again', call('demo_click', {}));
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-cf-again');
    expectPreauthorized(await p);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    clearRunPreauth('r-cf-again');
  });

  it('a run without the request: a risky call gets the old card, never a consent card', async () => {
    const { card, p } = await asks('r-cf-none', call('demo_click', { risky: true }), ctx({ pluginPreauth: undefined }));
    expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    expect(requests('r-cf-none')).toHaveLength(1);
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-cf-none');
    await p;
  });
});

describe("level 'all': must-confirm calls skip their card only with all-level consent", () => {
  const registerAll = (runId: string) => register(runId, { level: 'all' });
  const consentCards = (runId: string) => requests(runId).filter((r) => r.reason?.kind === 'consent');

  it('no consent yet: the all-level consent card comes first; approving it records all and the risky call runs', async () => {
    registerAll('r-all-ask');
    const { card, p } = await asks('r-all-ask', call('demo_click', { risky: true }), ctx());
    expect(card.reason).toMatchObject({ kind: 'consent' });
    expect(card.localOnly).toBe(true);
    expect(card.previewI18n).toMatchObject({ key: 'approval.preview.pluginPreauthConsentAll', vars: { plugin: 'demo' } });
    expect(card.preview).toMatch(/without asking/);
    expect(card.preview).toMatch(/send/i);
    expect(() => resolvePluginApproval(card.approvalId, 'r-all-ask', 'demo', 'approve')).toThrow(/cannot be approved/);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-all-ask')).toBe(true);
    const d = await p;
    expectPreauthorized(d);
    expect((d as ApprovalDecision).preauthHolds!()).toBe(true);
    expect(requests('r-all-ask')).toHaveLength(1);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted-all');
    expect(JSON.parse(readFileSync(consentFile, 'utf8')).grants).toEqual([expect.objectContaining({ pluginId: 'demo', level: 'all' })]);
    clearRunPreauth('r-all-ask');
  });

  it('all-level consent on record: risky calls run without a card; revoking only the all level brings the confirm card back', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    registerAll('r-all-ok');
    const d = await gateToolCall('r-all-ok', call('demo_click', { risky: true }), ctx());
    expectPreauthorized(d);
    expect(requests('r-all-ok')).toHaveLength(0);
    expect(revokePreauthConsent('u1', 'demo', { level: 'all' })).toEqual({ persisted: true });
    expect((d as ApprovalDecision).preauthHolds!()).toBe(false); // the executor's last look sees the revocation
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    const risky = await asks('r-all-ok', call('demo_click', { risky: true }, 'c2'), ctx());
    expect(risky.card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(risky.card.approvalId, { action: 'reject' }, 'r-all-ok');
    await risky.p;
    expectPreauthorized(await gateToolCall('r-all-ok', call('demo_click', {}, 'c3'), ctx())); // standard consent still holds
    expect(consentCards('r-all-ok')).toHaveLength(0);
    clearRunPreauth('r-all-ok');
  });

  it('a run that asked only for the standard level: all-level consent acts as standard, risky calls still ask', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    register('r-all-std');
    expectPreauthorized(await gateToolCall('r-all-std', call('demo_click'), ctx()));
    const risky = await asks('r-all-std', call('demo_click', { risky: true }, 'c2'), ctx());
    expect(risky.card.reason).toMatchObject({ kind: 'confirm' });
    expect(risky.card.pluginOnly).toBe(true);
    resolveApproval(risky.card.approvalId, { action: 'reject' }, 'r-all-std');
    await risky.p;
    clearRunPreauth('r-all-std');
  });

  it('standard consent only: the all card is asked once; declining keeps standard pre-authorization and the confirm card', async () => {
    recordPreauthConsent('u1', 'demo');
    registerAll('r-all-up');
    const { card, p } = await asks('r-all-up', call('demo_click', { risky: true }), ctx());
    expect(card.previewI18n).toMatchObject({ key: 'approval.preview.pluginPreauthConsentAll' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-all-up');
    await tick(); await tick();
    const confirm = requests('r-all-up')[1];
    expect(confirm.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(confirm.approvalId, { action: 'reject' }, 'r-all-up');
    await p;
    expectPreauthorized(await gateToolCall('r-all-up', call('demo_click', {}, 'c2'), ctx()));
    const risky = await asks('r-all-up', call('demo_click', { risky: true }, 'c3'), ctx());
    expect(risky.card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(risky.card.approvalId, { action: 'reject' }, 'r-all-up');
    await risky.p;
    expect(consentCards('r-all-up')).toHaveLength(1);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    clearRunPreauth('r-all-up');
  });

  it('unreadable record: no consent card, the risky call asks, nothing is written', async () => {
    registerAll('r-all-bad');
    writeFileSync(consentFile, 'not json');
    const { card, p } = await asks('r-all-bad', call('demo_click', { risky: true }), ctx());
    expect(card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-all-bad');
    await p;
    expect(consentCards('r-all-bad')).toHaveLength(0);
    expect(readFileSync(consentFile, 'utf8')).toBe('not json');
    expect(() => recordPreauthConsent('u1', 'demo', 'all')).toThrow();
    clearRunPreauth('r-all-bad');
  });

  it('after revoking only the all level, a new all run asks again and approving restores it', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    revokePreauthConsent('u1', 'demo', { level: 'all' });
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    registerAll('r-all-again');
    const { card, p } = await asks('r-all-again', call('demo_click', { risky: true }), ctx());
    expect(card.previewI18n).toMatchObject({ key: 'approval.preview.pluginPreauthConsentAll' });
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-all-again');
    expectPreauthorized(await p);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted-all');
    expect(requests('r-all-again')).toHaveLength(1);
    clearRunPreauth('r-all-again');
  });

  it('after a full revoke, a new all run can be granted the all level again', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    revokePreauthConsent('u1', 'demo');
    registerAll('r-all-full');
    const { card, p } = await asks('r-all-full', call('demo_click', { risky: true }), ctx());
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-all-full');
    expectPreauthorized(await p);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted-all');
    clearRunPreauth('r-all-full');
  });

  it('tray run (parked) with all-level consent: the risky call is approved by pre-authorization', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    registerAll('r-all-park');
    const d: any = await gateToolCall('r-all-park', call('demo_click', { risky: true }), ctx({ park: true }));
    expectPreauthorized(d);
    expect(d.preauthHolds()).toBe(true);
    expect(requests('r-all-park')).toHaveLength(0);
    clearRunPreauth('r-all-park');
  });

  it('#3 a standard grant after a full revoke that was not saved never keeps the old all level', () => {
    recordPreauthConsent('u1', 'demo', 'all');
    const onDisk = readFileSync(consentFile, 'utf8');
    writeFileSync(consentFile, 'not json');
    expect(revokePreauthConsent('u1', 'demo')).toEqual({ persisted: false });
    writeFileSync(consentFile, onDisk); // the all grant is still on disk
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    recordPreauthConsent('u1', 'demo'); // the user approves a standard card
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    expect(JSON.parse(readFileSync(consentFile, 'utf8')).grants[0].level).toBeUndefined();
  });

  it('#3 the same after an all-only revoke that was not saved', () => {
    recordPreauthConsent('u1', 'demo', 'all');
    const onDisk = readFileSync(consentFile, 'utf8');
    writeFileSync(consentFile, 'not json');
    expect(revokePreauthConsent('u1', 'demo', { level: 'all' })).toEqual({ persisted: false });
    writeFileSync(consentFile, onDisk);
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    recordPreauthConsent('u1', 'demo');
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    expect(JSON.parse(readFileSync(consentFile, 'utf8')).grants[0].level).toBeUndefined();
  });

  it("#4 a plugin-wide removal that was not saved: one user's new grant does not revive another user's old grant", () => {
    recordPreauthConsent('u2', 'demo', 'all');
    const onDisk = readFileSync(consentFile, 'utf8');
    writeFileSync(consentFile, 'not json');
    clearPluginPreauthConsents('demo');
    writeFileSync(consentFile, onDisk); // u2's old all grant is still on disk
    expect(readPreauthConsent('u2', 'demo')).toBe('none');
    recordPreauthConsent('u1', 'demo');
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    expect(readPreauthConsent('u2', 'demo')).toBe('none');
    expect(JSON.parse(readFileSync(consentFile, 'utf8')).grants.map((g: any) => g.userId)).toEqual(['u1']);
  });

  it('#12 all level revoked before the first call and no standard consent: no consent card that would be thrown away', async () => {
    registerAll('r-all-gone');
    revokePreauthConsent('u1', 'demo', { level: 'all' });
    const { card, p } = await asks('r-all-gone', call('demo_click', { risky: true }), ctx());
    expect(card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-all-gone');
    await p;
    expect(consentCards('r-all-gone')).toHaveLength(0);
    clearRunPreauth('r-all-gone');
  });

  it("#6 all level never waives the separate approval for acting on the user's own browser tab", async () => {
    const browserClick = tool('browser_click', { approval: 'command', confirmRequired: risky }) as any;
    const browserOwner: ToolProvider = { id: 'plugin:demo-browser', origin: 'plugin', ownerPlugin: 'demo', tools: () => [browserClick] };
    registerToolProvider(browserOwner);
    await __browserToolInternals.bindTab({ sessionId: 's1' } as any, 'ws://127.0.0.1:9/devtools/browser/x', 't2');
    try {
      recordPreauthConsent('u1', 'demo', 'all');
      registerAll('r-all-tab');
      const bind = (n: string) => (n === 'browser_click' ? { source: browserOwner, tool: browserClick } : bindAll(n));
      const { card, p } = await asks('r-all-tab', call('browser_click', { risky: true }), ctx({ boundTool: bind }));
      expect(card.reason?.kind).not.toBe('consent');
      resolveApproval(card.approvalId, { action: 'reject' }, 'r-all-tab');
      await expect(p).resolves.toMatchObject({ action: 'reject' });
      // Control: the same tool on no user tab is skipped at the all level.
      __browserToolInternals.clearBindings();
      expectPreauthorized(await gateToolCall('r-all-tab', call('browser_click', { risky: true }, 'c2'), ctx({ boundTool: bind })));
    } finally {
      __browserToolInternals.clearBindings();
      clearRunPreauth('r-all-tab');
    }
  });

  it('a sub-agent call in an all-level run with all-level consent still asks', async () => {
    recordPreauthConsent('u1', 'demo', 'all');
    registerAll('r-all-sub');
    const { card, p } = await asks('r-all-sub', call('demo_click', { risky: true }), subCtx());
    expect(card.reason).toMatchObject({ kind: 'confirm' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-all-sub');
    await p;
    clearRunPreauth('r-all-sub');
  });

  it('a standard grant is stored without a level field (older engines still read it); a full revoke drops both levels', () => {
    recordPreauthConsent('u1', 'demo');
    expect(Object.keys(JSON.parse(readFileSync(consentFile, 'utf8')).grants[0]).sort()).toEqual(['grantedAt', 'pluginId', 'recordVersion', 'userId']);
    recordPreauthConsent('u1', 'demo', 'all');
    recordPreauthConsent('u1', 'demo'); // a later standard grant does not downgrade
    expect(readPreauthConsent('u1', 'demo')).toBe('granted-all');
    revokePreauthConsent('u1', 'demo');
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
  });
});

describe('consent is only written when it is real', () => {
  it('approved but the record cannot be saved → not consented, this run included; the call gets the normal card', async () => {
    register('r-nosave');
    const { card, p } = await asks('r-nosave', call('demo_click'), ctx());
    expect(card.reason.kind).toBe('consent');
    writeFileSync(consentFile, 'not json'); // record becomes unreadable while the card is open
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-nosave');
    await tick(); await tick();
    const normal = requests('r-nosave')[1];
    expect(normal.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(normal.approvalId, { action: 'reject' }, 'r-nosave');
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    expect(readFileSync(consentFile, 'utf8')).toBe('not json');
    rmSync(consentFile, { force: true });
    // Still not granted in memory: the next call asks per call, no second consent card.
    const again = await asks('r-nosave', call('demo_click', {}, 'c2'), ctx());
    expect(again.card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(again.card.approvalId, { action: 'reject' }, 'r-nosave');
    await again.p;
    clearRunPreauth('r-nosave');
  });

  it('revoking while the consent card is open closes it as declined and nothing is written', async () => {
    register('r-rev-open');
    const { card, p } = await asks('r-rev-open', call('demo_click'), ctx());
    expect(card.reason.kind).toBe('consent');
    revokePreauthConsent('u1', 'demo');
    await tick(); await tick();
    expect(results('r-rev-open')[0]).toMatchObject({ approvalId: card.approvalId, action: 'reject', by: { via: 'plugin', callerName: 'demo' } });
    const normal = requests('r-rev-open')[1];
    expect(normal.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(normal.approvalId, { action: 'reject' }, 'r-rev-open');
    await p;
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    clearRunPreauth('r-rev-open');
  });

  it('removing the plugin closes its open consent cards too', async () => {
    register('r-rm-open');
    const { card, p } = await asks('r-rm-open', call('demo_click'), ctx());
    clearPluginPreauthConsents('demo');
    await tick(); await tick();
    expect(results('r-rm-open')[0]).toMatchObject({ approvalId: card.approvalId, action: 'reject' });
    for (const c of requests('r-rm-open').slice(1)) resolveApproval(c.approvalId, { action: 'reject' }, 'r-rm-open');
    await p;
    clearRunPreauth('r-rm-open');
  });

  it.each<[string, (runId: string, state: { alive: boolean }) => void]>([
    ['the run registration is gone', (runId) => clearRunPreauth(runId)],
    ['the plugin was disabled', (_runId, state) => { state.alive = false; }],
  ])('approving the consent card after %s writes nothing', async (_label, change) => {
    const state = { alive: true };
    register('r-late', { alive: () => state.alive });
    const { card, p } = await asks('r-late', call('demo_click'), ctx());
    change('r-late', state);
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-late');
    await tick(); await tick();
    for (const c of requests('r-late').slice(1)) resolveApproval(c.approvalId, { action: 'reject' }, 'r-late');
    await p;
    expect(readPreauthConsent('u1', 'demo')).toBe('none');
    clearRunPreauth('r-late');
  });
});

describe('re-checked right before execution', () => {
  it('remote taint after approval: holds() turns false and the re-check gates the call again without pre-authorization', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-late-remote');
    const d = await gateToolCall('r-late-remote', call('demo_click'), ctx()) as ApprovalDecision;
    expectPreauthorized(d);
    taintRunRemote('r-late-remote', { via: 'tunnel' } as any);
    expect(d.preauthHolds!()).toBe(false);
    const again = d.preauthRecheck!();
    expect(again).toBeInstanceOf(Promise);
    await tick(); await tick();
    const card = requests('r-late-remote').at(-1);
    expect(card.reason?.kind).not.toBe('consent');
    expect(card.remote).toBeTruthy();
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-late-remote');
    await expect(again).resolves.toMatchObject({ action: 'reject' });
    clearRunPreauth('r-late-remote');
  });

  it.each<[string, (runId: string) => void]>([
    ['consent revoked', () => { revokePreauthConsent('u1', 'demo'); }],
    ['the run registration cleared', (runId) => clearRunPreauth(runId)],
    ['the plugin disabled', (runId) => { endPluginPreauthRuns('demo'); expect(runPreauth(runId)).toBeUndefined(); }],
  ])('%s after approval: holds() is false and the call asks normally', async (_label, change) => {
    recordPreauthConsent('u1', 'demo');
    register('r-late2');
    const d = await gateToolCall('r-late2', call('demo_click'), ctx()) as ApprovalDecision;
    expectPreauthorized(d);
    change('r-late2');
    expect(d.preauthHolds!()).toBe(false);
    const again = d.preauthRecheck!()!;
    await tick(); await tick();
    const card = requests('r-late2').at(-1);
    expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-late2');
    await expect(again).resolves.toEqual({ action: 'approve', userConfirmed: true });
    clearRunPreauth('r-late2');
  });
});

describe('plugin answers', () => {
  it('local-only cards and consent cards can only be rejected by the plugin', async () => {
    register('r-lo');
    const { card, p } = await asks('r-lo', call('demo_click'), ctx());
    expect(card.reason.kind).toBe('consent');
    expect(() => resolvePluginApproval(card.approvalId, 'r-lo', 'demo', 'approve')).toThrow();
    expect(resolvePluginApproval(card.approvalId, 'r-lo', 'demo', 'reject')).toBe(true);
    await tick(); await tick();
    // Declined → normal card; a plugin reject on another run's id is a miss.
    const normal = requests('r-lo')[1];
    expect(resolvePluginApproval(normal.approvalId, 'r-other', 'demo', 'reject')).toBe(false);
    resolveApproval(normal.approvalId, { action: 'reject' }, 'r-lo');
    await p;
    expect(results('r-lo')[0]).toMatchObject({ action: 'reject', by: { via: 'plugin', callerName: 'demo' } });
    clearRunPreauth('r-lo');
  });

  it('the resolver itself checks the run owner and the bound tool; the list reports exactly what it accepts', async () => {
    register('r-own');
    recordPreauthConsent('u1', 'demo');
    setApprovalTray('r-own', true); // tray runs publish cards side by side (plugin task runs are tray runs)
    const risky = await asks('r-own', call('demo_click', { risky: true }), ctx());
    const foreign = await asks('r-own', call('other_click', {}, 'c2'), ctx());
    const shadowed = await asks('r-own', call('demo_click', {}, 'c3'), ctx({ boundTool: bindTo(shadow) }));
    const list = listRunApprovals('r-own', 'demo');
    const rights = Object.fromEntries(list.map((a) => [a.approvalId, [a.pluginCanApprove, a.pluginCanReject]]));
    expect(rights[risky.card.approvalId]).toEqual([true, true]);
    expect(rights[foreign.card.approvalId]).toEqual([false, false]);
    expect(rights[shadowed.card.approvalId]).toEqual([false, false]);
    // Another plugin (even one that owns other_click) cannot answer cards in demo's run.
    expect(listRunApprovals('r-own', 'other').every((a) => !a.pluginCanApprove && !a.pluginCanReject)).toBe(true);
    expect(() => resolvePluginApproval(foreign.card.approvalId, 'r-own', 'other', 'approve')).toThrow(/cannot be approved/);
    expect(() => resolvePluginApproval(risky.card.approvalId, 'r-own', 'other', 'reject')).toThrow(/cannot be answered/);
    expect(() => resolvePluginApproval(foreign.card.approvalId, 'r-own', 'demo', 'reject')).toThrow(/cannot be answered/);
    expect(() => resolvePluginApproval(shadowed.card.approvalId, 'r-own', 'demo', 'approve')).toThrow(/cannot be approved/);
    // Remote taint withdraws approve (reject stays), in the list and in the resolver alike.
    taintRunRemote('r-own', { via: 'tunnel' } as any);
    expect(listRunApprovals('r-own', 'demo').find((a) => a.approvalId === risky.card.approvalId)).toMatchObject({ pluginCanApprove: false, pluginCanReject: true });
    expect(() => resolvePluginApproval(risky.card.approvalId, 'r-own', 'demo', 'approve')).toThrow(/cannot be approved/);
    expect(resolvePluginApproval(risky.card.approvalId, 'r-own', 'demo', 'reject')).toBe(true);
    for (const c of [foreign, shadowed]) resolveApproval(c.card.approvalId, { action: 'reject' }, 'r-own');
    await Promise.all([risky.p, foreign.p, shadowed.p]);
    setApprovalTray('r-own', false);
    clearRunPreauth('r-own');
  });
});

describe('unchanged without a request', () => {
  it('an unregistered run asks for the owner tool with exactly the old card payload', async () => {
    recordPreauthConsent('u1', 'demo');
    const { card, p } = await asks('r-plain', call('demo_click', { x: 1 }), ctx());
    expect(Object.keys(card).sort()).toEqual(['approvalId', 'arguments', 'name', 'preview', 'reason', 'toolCallId']);
    expect(card).toMatchObject({ name: 'demo_click', arguments: '{"x":1}', reason: { kind: 'mode', mode: 'auto-edit' }, toolCallId: 'c1' });
    resolveApproval(card.approvalId, { action: 'approve' }, 'r-plain');
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    expect(results('r-plain')[0]).toEqual({ approvalId: card.approvalId, action: 'approve', by: { via: 'local' } });
  });

  it('confirmRequired is never called outside a run that asked for pre-authorization (full-auto, unattended, unparseable args)', async () => {
    seenCalls.length = 0;
    await expect(gateToolCall('r-elsewhere', call('demo_scoped', { risky: true }), ctx({ sessionId: 's9', approvalMode: 'full-auto', pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    await expect(gateToolCall('r-cron', call('demo_click', { risky: true }), ctx({ approvalMode: 'full-auto', unattended: true, pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    await expect(gateToolCall('r-cron', call('demo_throws'), ctx({ approvalMode: 'full-auto', pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    const bad: ToolCall = { id: 'cx', type: 'function', function: { name: 'demo_click', arguments: '{not json' } } as ToolCall;
    await expect(gateToolCall('r-cron', bad, ctx({ approvalMode: 'full-auto', pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    expect(seenCalls).toHaveLength(0);
    expect(requests('r-elsewhere')).toHaveLength(0);
    expect(requests('r-cron')).toHaveLength(0);
  });

  it('a second run in the same session without the request is not pre-authorized', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-first');
    expectPreauthorized(await gateToolCall('r-first', call('demo_click'), ctx()));
    clearRunPreauth('r-first'); // run settled
    const { card, p } = await asks('r-second', call('demo_click'), ctx());
    expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-second');
    await p;
  });
});

describe('the executor\'s last look and the native task tool list', () => {
  const profile = createTanguProfile({ sandboxMode: 'none' });
  it('a call approved by pre-authorization does not start once it no longer holds', async () => {
    executed.length = 0;
    const base = { execMode: 'host', cwd: home, sessionId: 's1', runId: 'r-exec', profile } as unknown as ToolContext;
    const blocked = await executeTool(call('demo_later'), { ...base, stillPreauthorized: () => false });
    expect(blocked).toMatchObject({ isError: true, metadata: { notStarted: 'changed' } });
    expect(executed).toHaveLength(0);
    const ran = await executeTool(call('demo_later'), { ...base, stillPreauthorized: () => true });
    expect(ran.isError).toBeFalsy();
    expect(executed).toEqual(['demo_later']);
  });

  it('toolNames of a preauth-requesting plugin task unlock only the owner\'s own on-demand tools', () => {
    const ctx = { execMode: 'host', cwd: home, sessionId: 's1', profile } as unknown as ToolContext;
    const catalog = [{ name: 'demo_later' }, { name: 'other_later' }];
    expect(pluginTaskUnlocks(ctx, 'demo', ['demo_later', 'other_later', 'demo_click', 'nope', 42], catalog)).toEqual(['demo_later']);
    expect(pluginTaskUnlocks(ctx, 'other', ['demo_later', 'other_later'], catalog)).toEqual(['other_later']);
    expect(pluginTaskUnlocks(ctx, 'demo', undefined, catalog)).toEqual([]);
    expect(pluginTaskUnlocks(ctx, '', ['demo_later'], catalog)).toEqual([]);
  });
});

describe('wiring in the loops (source check: a missing piece silently drops a rule)', () => {
  const src = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
  it('main loop binds the gate to this step, names the run owner, re-checks before execution and clears every exit', () => {
    const loop = src('./agentLoop.ts');
    expect(loop).toMatch(/boundTool: \(n\) => step\.bindings\.get\(n\)/);
    expect(loop).toMatch(/\{ runOwner: input\.pluginOwner \}/);
    expect(loop).toMatch(/const regate = decision\.preauthRecheck\?\.\(\);/);
    expect(loop).toMatch(/stillPreauthorized: decision\.preauthHolds/);
    expect(loop).toMatch(/async function terminalizeQueuedAbort\(runId: string\): Promise<void> \{\s*runSession\.delete\(runId\);\s*clearRunPreauth\(runId\);/);
    expect(loop).toMatch(/unregisterRun\(runId\); abortReasons\.delete\(runId\); interruptReasons\.delete\(runId\);\s*clearRunPreauth\(runId\);/);
    // toolNames preload only in runs that requested pre-authorization; other plugin tasks keep ignoring toolNames.
    expect(loop).toMatch(/if \(input\.pluginPreauth === true && typeof input\.pluginOwner === 'string' && input\.pluginOwner\) \{\s*for \(const n of pluginTaskUnlocks\(toolGateCtx as ToolContext, input\.pluginOwner, agentConfig\.pluginToolNames, deferredCatalog\)\)/);
    expect(loop.match(/pluginTaskUnlocks\(/g)).toHaveLength(1);
    // Sub-agents: bound (confirmRequired applies) but never pre-authorized and never answerable by the plugin.
    const sub = src('./subAgent.ts');
    expect(sub).toMatch(/boundTool: \(n: string\) => step\.bindings\.get\(n\)/);
    expect(sub).not.toMatch(/pluginPreauth:|runOwner:/);
  });
});
