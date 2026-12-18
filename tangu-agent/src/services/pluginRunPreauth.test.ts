/**
 * Plugin task pre-authorization at the gate: only the owner plugin's own 'command' tools, only in the registered run,
 * only with a readable consent record; must-confirm beats pre-authorization, always-allow and full-auto;
 * a run without the request behaves exactly as before.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({ publish: vi.fn(async (..._a: any[]) => 1) }));
vi.mock('./eventBus.js', () => ({ publish: state.publish }));
vi.mock('../hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { registerToolProvider } from '../tools/toolRegistry.js';
import {
  allowAlways, approvalApproveRefusal, approvalLocalOnly, gateToolCall, isAlwaysAllowed, listRunApprovals, resolveApproval, resolvePluginApproval,
  type GateCtx,
} from './approvals.js';
import { clearRunPreauth, readPreauthConsent, recordPreauthConsent, registerRunPreauth, revokePreauthConsent } from './pluginRunPreauth.js';
import { taintRunRemote } from './remoteOrigin.js';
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
registerToolProvider({
  id: 'plugin:demo', origin: 'plugin',
  tools: () => [
    tool('demo_click', { approval: 'command', confirmRequired: risky }),
    tool('demo_always', { approval: 'always' }),
    tool('demo_throws', { approval: 'command', confirmRequired: () => { throw new Error('boom'); } }),
    tool('demo_weird', { approval: 'command', confirmRequired: () => 42 }),
    tool('demo_edit', { approval: 'edit' }),
    tool('demo_scoped', { approval: 'command', confirmRequired: scoped }),
  ] as any,
});
registerToolProvider({ id: 'plugin:other', origin: 'plugin', tools: () => [tool('other_click', { approval: 'command' })] as any });

const OWNED = ['demo_click', 'demo_always', 'demo_throws', 'demo_weird', 'demo_edit', 'demo_scoped'];
const call = (name: string, args: unknown = {}, id = 'c1'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }) as ToolCall;
const ctx = (over: Partial<GateCtx> = {}): GateCtx =>
  ({ sessionId: 's1', userId: 'u1', execMode: 'host', approvalMode: 'auto-edit', cwd: home, pluginPreauth: true, ...over });
const requests = (runId: string): any[] =>
  state.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_request').map((c: any[]) => c[2]);
const results = (runId: string): any[] =>
  state.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_result').map((c: any[]) => c[2]);
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const register = (runId: string, over: Partial<Parameters<typeof registerRunPreauth>[1]> = {}) =>
  registerRunPreauth(runId, { owner: 'demo', userId: 'u1', sessionId: 's1', ownedTools: () => OWNED, alive: () => true, ...over });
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
    await expect(gateToolCall('r-ok', call('demo_click'), ctx())).resolves.toEqual({ action: 'approve' });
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
    expect(() => resolvePluginApproval(card.approvalId, 'r-ask', 'demo', 'approve')).toThrow(/only be rejected/);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-ask')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve' });
    expect(readPreauthConsent('u1', 'demo')).toBe('granted');
    const saved = JSON.parse(readFileSync(consentFile, 'utf8'));
    expect(saved).toMatchObject({ version: 1, grants: [{ userId: 'u1', pluginId: 'demo', recordVersion: 1 }] });
    // Next call: no card at all.
    await expect(gateToolCall('r-ask', call('demo_click', {}, 'c2'), ctx())).resolves.toEqual({ action: 'approve' });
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
    await expect(gateToolCall('r-revoke', call('demo_click'), ctx())).resolves.toEqual({ action: 'approve' });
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
    await expect(d.decided).resolves.toEqual({ action: 'approve' });
    await expect(d2.decided).resolves.toEqual({ action: 'approve' });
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
    ['a sub-agent / relay call', 'r-scope', call('demo_click'), ctx({ pluginPreauth: undefined })],
    ['readonly mode', 'r-scope', call('demo_click'), ctx({ approvalMode: 'readonly' })],
    ['an edit tool in readonly', 'r-scope', call('demo_edit'), ctx({ approvalMode: 'readonly' })],
  ] as const)('%s → still asks', async (_label, runId, c, gctx) => {
    const { card, p } = await asks(runId, c, gctx);
    expect(card.reason?.kind).not.toBe('consent');
    resolveApproval(card.approvalId, { action: 'reject' }, runId);
    await expect(p).resolves.toMatchObject({ action: 'reject' });
    clearRunPreauth('r-scope');
  });

  it('a plugin that is disabled or no longer owns the tool gets no pre-authorization', async () => {
    register('r-dead', { alive: () => false });
    const a = await asks('r-dead', call('demo_click'), ctx());
    resolveApproval(a.card.approvalId, { action: 'reject' }, 'r-dead');
    await a.p;
    register('r-gone', { ownedTools: () => [] });
    const b = await asks('r-gone', call('demo_click'), ctx());
    resolveApproval(b.card.approvalId, { action: 'reject' }, 'r-gone');
    await b.p;
    clearRunPreauth('r-dead'); clearRunPreauth('r-gone'); clearRunPreauth('r-scope');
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

  it('a sub-agent\'s risky call in the same pre-authorized run is plugin-only too', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-sub');
    const { card, p } = await asks('r-sub', call('demo_click', { risky: true }), ctx({ pluginPreauth: undefined, sessionId: 's-child' }));
    expect(card.pluginOnly).toBe(true);
    expect(resolveApproval(card.approvalId, { action: 'approve' }, 'r-sub')).toBe(false);
    expect(resolvePluginApproval(card.approvalId, 'r-sub', 'demo', 'approve')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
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

  it.each([
    ['full-auto', ctx({ approvalMode: 'full-auto', pluginPreauth: undefined })],
    ['auto-edit, no pre-authorization', ctx({ pluginPreauth: undefined })],
  ] as const)('%s: risky call still asks; approve_always counts once', async (_label, gctx) => {
    const { card, p } = await asks('r-fa', call('demo_click', { risky: true }), gctx);
    expect(card.reason).toMatchObject({ kind: 'confirm', detail: 'Sends a message to someone' });
    expect(card.pluginOnly).toBeUndefined();
    expect(resolveApproval(card.approvalId, { action: 'approve_always' }, 'r-fa')).toBe(true);
    await expect(p).resolves.toEqual({ action: 'approve', userConfirmed: true });
    expect(isAlwaysAllowed('s1', 'demo_click')).toBe(false);
  });

  it('session always-allow does not skip a risky call', async () => {
    allowAlways('s-always', 'demo_click');
    await expect(gateToolCall('r-al', call('demo_click'), ctx({ sessionId: 's-always', pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    const { card, p } = await asks('r-al', call('demo_click', { risky: true }), ctx({ sessionId: 's-always', pluginPreauth: undefined }));
    expect(card.reason?.kind).toBe('confirm');
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-al');
    await p;
  });

  it.each(['demo_throws', 'demo_weird'])('%s: a check that throws or returns nonsense means ask', async (name) => {
    const { card, p } = await asks('r-doubt', call(name), ctx({ approvalMode: 'full-auto', pluginPreauth: undefined }));
    expect(card.reason).toMatchObject({ kind: 'confirm', detail: 'This action needs your confirmation.' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-doubt');
    await p;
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
    // Same tool in another conversation (no pre-authorization): the check sees that and does not ask;
    // full-auto and unattended runs are therefore not held up by the plugin's task.
    seenCalls.length = 0;
    await expect(gateToolCall('r-elsewhere', call('demo_scoped', { risky: true }), ctx({ sessionId: 's9', approvalMode: 'full-auto', pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    expect(seenCalls.at(-1)).toEqual({ runId: 'r-elsewhere', sessionId: 's9', preauthorized: false });
    await expect(gateToolCall('r-cron', call('demo_scoped', { risky: true }), ctx({ approvalMode: 'full-auto', unattended: true, pluginPreauth: undefined }))).resolves.toEqual({ action: 'approve' });
    expect(seenCalls.at(-1)).toMatchObject({ runId: 'r-cron', preauthorized: false });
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
    await expect(gateToolCall('r-un', call('demo_click', { risky: true }), ctx({ unattended: true }))).resolves.toMatchObject({ action: 'reject', rejectReason: expect.stringMatching(/unattended/) });
    await expect(gateToolCall('r-re', call('demo_click', { risky: true }), ctx({ remote: { via: 'tunnel' } as any }))).resolves.toMatchObject({ action: 'reject', rejectReason: expect.stringMatching(/remote session/) });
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

  it('a second run in the same session without the request is not pre-authorized', async () => {
    recordPreauthConsent('u1', 'demo');
    register('r-first');
    await expect(gateToolCall('r-first', call('demo_click'), ctx())).resolves.toEqual({ action: 'approve' });
    clearRunPreauth('r-first'); // run settled
    const { card, p } = await asks('r-second', call('demo_click'), ctx());
    expect(card.reason).toEqual({ kind: 'mode', mode: 'auto-edit' });
    resolveApproval(card.approvalId, { action: 'reject' }, 'r-second');
    await p;
  });
});
