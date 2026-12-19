/**
 * A call approved by plugin task pre-authorization is re-checked right before it runs: if the session's approval mode
 * changed in between (e.g. to readonly), the re-check must decide the same way a fresh gate would now.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({ publish: vi.fn(async (..._a: any[]) => 1), mode: 'auto-edit' as string }));
vi.mock('./eventBus.js', () => ({ publish: state.publish }));
vi.mock('../hooks/index.js', () => ({ runHooks: vi.fn(async () => ({})) }));

import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { registerToolProvider, type ToolProvider } from '../tools/toolRegistry.js';
import { gateToolCall, resolveApproval, type ApprovalDecision, type GateCtx } from './approvals.js';
import { clearRunPreauth, recordPreauthConsent, registerRunPreauth } from './pluginRunPreauth.js';
import type { HostServices } from '../seams/hostServices.js';
import type { StateStore } from '../seams/stateStore.js';
import type { ToolCall } from '../core/types.js';

const home = mkdtempSync(path.join(os.tmpdir(), 'preauth-mode-home-'));
const savedHome = process.env.TANGU_HOME;
process.env.TANGU_HOME = home;
afterAll(() => { process.env.TANGU_HOME = savedHome; rmSync(home, { recursive: true, force: true }); });

const stub = new Proxy({}, { get: () => () => { throw new Error('stub'); } }) as any;
const stateStore = new Proxy({
  getAgentConfig: async () => ({ approvalMode: state.mode }),
} as Record<string, any>, { get: (t, k) => (k in t ? t[k as string] : () => { throw new Error(`stub state.${String(k)}`); }) });
configureTangu({ host: stub as HostServices, brain: stub, billing: stub, profile: createTanguProfile({ sandboxMode: 'none' }), state: stateStore as unknown as StateStore });

const risky = (args: any) => (args?.risky ? 'Sends a message to someone' : null);
const click = {
  name: 'mode_click',
  definition: { type: 'function', function: { name: 'mode_click', description: 'x', parameters: { type: 'object', properties: {} } } },
  capabilities: { approval: 'command', confirmRequired: risky },
  execute: () => 'ok',
} as any;
const demo: ToolProvider = { id: 'plugin:mode-demo', origin: 'plugin', ownerPlugin: 'mode-demo', tools: () => [click] };
registerToolProvider(demo);

const call = (args: unknown = {}, id = 'c1'): ToolCall => ({ id, type: 'function', function: { name: 'mode_click', arguments: JSON.stringify(args) } }) as ToolCall;
const ctx = (): GateCtx => ({
  sessionId: 'ms1', userId: 'u1', execMode: 'host', approvalMode: 'auto-edit', modeSessionId: 'ms1', cwd: home,
  pluginPreauth: true, runOwner: 'mode-demo', boundTool: (n: string) => (n === 'mode_click' ? { source: demo, tool: click } : undefined),
});
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const requests = (runId: string): any[] =>
  state.publish.mock.calls.filter((c: any[]) => c[0] === runId && c[1] === 'approval_request').map((c: any[]) => c[2]);

beforeEach(() => { state.publish.mockClear(); state.mode = 'auto-edit'; });

describe('#10 the pre-execution re-check counts the current approval mode', () => {
  it.each<[string, 'standard' | 'all', unknown]>([
    ['standard level, plain call', 'standard', {}],
    ['all level, must-confirm call', 'all', { risky: true }],
  ])('%s: mode switched to readonly after approval → the call asks again', async (_label, level, args) => {
    recordPreauthConsent('u1', 'mode-demo', level);
    const runId = `r-mode-${level}`;
    registerRunPreauth(runId, { owner: 'mode-demo', userId: 'u1', sessionId: 'ms1', alive: () => true, ...(level === 'all' ? { level: 'all' as const } : {}) });
    const d = await gateToolCall(runId, call(args), ctx()) as ApprovalDecision;
    expect(d.action).toBe('approve');
    expect(typeof d.preauthRecheck).toBe('function');
    expect(requests(runId)).toHaveLength(0);
    state.mode = 'readonly';
    const again = d.preauthRecheck!();
    expect(again).toBeInstanceOf(Promise);
    await tick(); await tick(); await tick();
    const card = requests(runId).at(-1);
    expect(card, 'expected the re-check to raise a card').toBeTruthy();
    resolveApproval(card.approvalId, { action: 'reject' }, runId);
    await expect(again).resolves.toMatchObject({ action: 'reject' });
    clearRunPreauth(runId);
  });

  it('mode unchanged: the re-check raises no card and the call keeps its approval', async () => {
    recordPreauthConsent('u1', 'mode-demo', 'all');
    registerRunPreauth('r-mode-same', { owner: 'mode-demo', userId: 'u1', sessionId: 'ms1', alive: () => true, level: 'all' });
    const d = await gateToolCall('r-mode-same', call({ risky: true }), ctx()) as ApprovalDecision;
    expect(d.action).toBe('approve');
    const again = await d.preauthRecheck!();
    expect(again === null || again.action === 'approve').toBe(true);
    if (again) expect(again.preauthRecheck).toBeUndefined();
    expect(requests('r-mode-same')).toHaveLength(0);
    clearRunPreauth('r-mode-same');
  });
});
