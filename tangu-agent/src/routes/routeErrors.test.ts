import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Router } from 'express';
import { setUiLocale } from '../tui/i18n.js';
import assets from './assets.js';
import browser from './browserExtension.js';
import commands from './commands.js';
import engines from './engines.js';
import links from './linkPreview.js';
import memory from './memory.js';
import plugins from './plugins.js';
import projects from './projectContext.js';
import runs from './runs.js';
import sessions from './sessions.js';
import special from './special.js';
import teams from './teams.js';

const stub = vi.hoisted(() => {
  vi.stubEnv('TANGU_HOME', `${process.cwd()}/route-fixture-${process.pid}`);
  const fail = () => { throw new Error('Unavailable'); };
  const reject = async (): Promise<unknown> => fail();
  return {
    query: vi.fn(reject), hold: vi.fn(reject), getTeam: vi.fn(reject),
    getRunForUser: vi.fn(reject), listEventsFrom: vi.fn(), reviewRequests: vi.fn(reject), deleteTeam: vi.fn(),
    setContentSyncOwnership: vi.fn(), contentSyncOwnership: vi.fn(), probe: vi.fn(reject),
    listSiteGrants: vi.fn(reject), listCustomCommands: vi.fn(fail), getCustomCommand: vi.fn(fail),
    linkPreview: vi.fn(reject), markHumanLibrary: vi.fn(), drainHumanSync: vi.fn(reject),
    agentSyncDefault: vi.fn(fail), pluginRuntime: vi.fn(fail), suggestNextPrompt: vi.fn(reject),
    kickMuse: vi.fn(fail), listTriggerSources: vi.fn<() => unknown[]>(fail), appendMuseFeedback: vi.fn(reject),
    loadTriggers: vi.fn(reject), isEnabledFor: vi.fn(() => { throw new Error('Notes/Work'); }),
  };
});
afterAll(() => { setUiLocale(null); vi.unstubAllEnvs(); });
beforeEach(() => {
  setUiLocale('en');
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: {
      capabilities: { hostExec: true },
      toolLoadout: {
        builtins: [],
        providers: [{ id: 'test', origin: 'plugin', tools: () => [{
          name: 'hidden_tool', capabilities: { externalMcp: false }, isEnabledFor: stub.isEnabledFor,
          definition: { type: 'function', function: { name: 'hidden_tool', description: 'Test', parameters: { type: 'object', properties: {} } } },
          execute: vi.fn(),
        }] }],
      },
    },
    brain: {}, host: { query: stub.query, authMiddleware: (_req: unknown, _res: unknown, next: () => void) => next() },
    state: { getRunForUser: stub.getRunForUser, listEventsFrom: stub.listEventsFrom }, mcp: { probe: stub.probe },
  }),
}));
vi.mock('../services/agentLoop.js', () => ({}));
vi.mock('../services/browserSiteGrants.js', () => ({ listSiteGrants: stub.listSiteGrants }));
vi.mock('../services/customCommands.js', () => ({ listCustomCommands: stub.listCustomCommands, getCustomCommand: stub.getCustomCommand }));
vi.mock('../engines/residentHold.js', () => ({ holdEngineConversation: stub.hold }));
vi.mock('../services/linkPreview.js', () => ({ linkPreview: stub.linkPreview }));
vi.mock('../agents/humanFolder.js', async (original) => ({
  ...await original<typeof import('../agents/humanFolder.js')>(), markHumanLibrary: stub.markHumanLibrary,
}));
vi.mock('../services/cloudSyncAccount.js', () => ({
  agentSyncIdentity: () => ({ scope: 'local' }), agentSyncScope: () => 'local', agentSyncDefault: stub.agentSyncDefault,
  setContentSyncOwnership: stub.setContentSyncOwnership, contentSyncOwnership: stub.contentSyncOwnership,
}));
vi.mock('../services/agentFileSync.js', () => ({ drainHumanSync: stub.drainHumanSync }));
vi.mock('../tools/registry.js', () => ({ executeTool: vi.fn() }));
vi.mock('../plugins/bootstrap.js', () => ({ pluginRuntime: stub.pluginRuntime }));
vi.mock('../services/projectContext.js', () => ({ canonicalProjectPath: async () => 'Work' }));
vi.mock('../services/forsionGit.js', () => ({ forsionGit: () => ({ reviewRequests: stub.reviewRequests }) }));
vi.mock('../services/promptSuggestion.js', () => ({ suggestNextPrompt: stub.suggestNextPrompt }));
vi.mock('../services/muse.js', () => ({ kickMuse: stub.kickMuse }));
vi.mock('../services/museTriggers.js', async (original) => ({
  ...await original<typeof import('../services/museTriggers.js')>(), loadTriggers: stub.loadTriggers,
}));
vi.mock('../services/triggerRegistry.js', async (original) => ({
  ...await original<typeof import('../services/triggerRegistry.js')>(), listTriggerSources: stub.listTriggerSources,
}));
vi.mock('../services/museCards.js', () => ({ appendMuseFeedback: stub.appendMuseFeedback }));
vi.mock('../agents/teamRegistry.js', () => ({ getTeam: stub.getTeam, deleteTeam: stub.deleteTeam }));

// Run the registered auth middleware to establish request origin, and await the handler without a socket.
async function invoke(router: Router, method: string, path: string, request = {}, state: { headersSent?: boolean; writableEnded?: boolean } = {}) {
  const route = router.stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method])!.route!;
  const req = { user: { userId: 'reader' }, params: { id: 'item', name: 'note', slug: 'team' }, headers: {}, query: {}, body: {}, on: vi.fn(), ...request };
  const res = {
    status: vi.fn().mockReturnThis(), json: vi.fn((body: unknown) => JSON.stringify(body)), set: vi.fn().mockReturnThis(),
    setHeader: vi.fn(), write: vi.fn(), end: vi.fn(), on: vi.fn(), ...state,
  };
  const [auth, handler] = route.stack;
  await auth.handle(req as never, res as never, () => handler.handle(req as never, res as never, vi.fn()));
  return res;
}

const reviews = '/agent/project-context/git/reviews';
const project = { query: { sessionId: 'session' } };
const events = '/agent/runs/:id/events';
const hold = { body: { sessionId: 'session' } };
const probe = { body: { config: { url: 'https://example.com' } } };
const handover = '/agent/sync/human-handover';
const feedback = '/agent/special/muse/feedback';
const suggest = '/agent/sessions/:id/suggest';
const link = { query: { url: 'https://example.com' } };
const cases: [method: string, path: string, router: Router, target: Mock, args: unknown[], fallback: string, request?: object, fixed?: boolean][] = [
  ['post', '/agent/mcp/probe', assets, stub.probe, [probe.body.config], 'MCP probe failed', probe, true],
  ['get', '/agent/browser-extension/sites', browser, stub.listSiteGrants, [], 'Failed to read site permissions'],
  ['get', '/agent/commands', commands, stub.listCustomCommands, [], 'Failed to list commands'],
  ['post', '/agent/commands/:name/expand', commands, stub.getCustomCommand, ['note'], 'Failed to expand command'],
  ['post', '/agent/engines/:id/hold', engines, stub.hold, ['item', 'session', 'reader'], 'Failed to hold conversation', hold],
  ['get', '/agent/link-preview', links, stub.linkPreview, ['reader', link.query.url], 'Link preview failed', link],
  ['post', handover, memory, stub.drainHumanSync, ['local', 30_000], 'Content sync handover failed', {}, true],
  ['get', '/agent/sync/default', memory, stub.agentSyncDefault, ['local'], 'Content sync settings unreadable', {}, true],
  ['get', '/agent/plugins/external-tools', plugins, stub.isEnabledFor,
    [expect.any(Object), expect.objectContaining({ userId: 'reader', execMode: 'host' })], 'Failed to list plugin tools', {}, true],
  ['get', '/agent/plugins/:id/runtime', plugins, stub.pluginRuntime, ['item'], 'Failed to read plugin runtime'],
  ['get', reviews, projects, stub.query, [expect.stringContaining('FROM chat_sessions'), ['session']], 'Git review lookup failed', project],
  ['get', events, runs, stub.getRunForUser, ['item', 'reader'], 'Failed to get run'],
  ['post', suggest, sessions, stub.suggestNextPrompt,
    [expect.objectContaining({ sessionId: 'item', userId: 'reader' })], 'Prompt suggestion failed'],
  ['post', '/agent/special/automation/kick', special, stub.kickMuse, [], 'Failed to start automation check'],
  ['get', '/agent/special/automation/sources', special, stub.listTriggerSources, [], 'Failed to list trigger sources'],
  ['post', feedback, special, stub.appendMuseFeedback, ['reader', '[feedback] Feedback'], 'Failed to save feedback', { body: { text: '  Feedback  ' } }],
  ['get', '/agent/teams/:slug', teams, stub.getTeam, ['team'], 'Failed to get team'],
  ['delete', '/agent/teams/:slug', teams, stub.getTeam, ['team'], 'delete team failed'],
];

describe.each(cases)('%s %s', (method, path, router, target, args, fallback, request, fixed) => {
  async function expectFailure(detail: string) {
    if (router === sessions) stub.query.mockResolvedValueOnce([{ id: 'item', user_id: 'reader' }]);
    const res = await invoke(router, method, path, request);
    expect(target).toHaveBeenCalledExactlyOnceWith(...args);
    expect(res.status).toHaveBeenCalledExactlyOnceWith(500);
    expect(res.json).toHaveBeenCalledExactlyOnceWith(router === browser ? { detail, unreadable: true } : { detail });
    if (path === events) {
      expect(res.setHeader).not.toHaveBeenCalled();
      expect(res.write).not.toHaveBeenCalled();
    }
    if (router === teams) expect(stub.deleteTeam).not.toHaveBeenCalled();
    if (path === handover) {
      expect(stub.setContentSyncOwnership).toHaveBeenCalledTimes(1);
      expect(stub.contentSyncOwnership).not.toHaveBeenCalled();
    }
  }

  it('responds once with 500 when the downstream call fails', async () => {
    await expectFailure(fixed ? fallback : 'Unavailable');
  });

  if (!fixed) {
    it('returns a serializable 500 when the error message is a bigint', async () => {
      target.mockImplementationOnce(() => { throw { message: 1n }; });
      await expectFailure(fallback);
    });
  }
});

describe('Request origin', () => {
  const message = 'connect ENOENT /Notes/Work';

  it.each([
    { origin: 'remote', headers: { 'x-forsion-remote': 'tunnel' }, detail: 'Failed to get run' },
    { origin: 'local', headers: {}, detail: message },
  ])('returns the appropriate run lookup error to a $origin caller', async ({ headers, detail }) => {
    stub.getRunForUser.mockRejectedValueOnce(new Error(message));
    const res = await invoke(runs, 'get', events, { headers });
    expect(stub.getRunForUser).toHaveBeenCalledExactlyOnceWith('item', 'reader');
    expect(res.status).toHaveBeenCalledExactlyOnceWith(500);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail });
    expect(res.write).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.flat()).toContain(message);
  });

  it('hides trigger serialization errors even when the remote header is empty', async () => {
    const toJSON = vi.fn(() => { throw new Error(message); });
    stub.listTriggerSources.mockReturnValueOnce([{ id: 'test', params: { toJSON } }]);
    const res = await invoke(special, 'get', '/agent/special/automation/sources', { headers: { 'x-forsion-remote': '' } });
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledExactlyOnceWith(500);
    expect(res.json).toHaveLastReturnedWith(JSON.stringify({ detail: 'Failed to list trigger sources' }));
    expect(vi.mocked(console.error).mock.calls.flat()).toContain(message);
  });

  it('still sends a fixed remote error if the local logger throws', async () => {
    vi.mocked(console.error).mockImplementationOnce(() => { throw new Error('Log unavailable'); });
    const res = await invoke(commands, 'get', '/agent/commands', { headers: { 'x-forsion-remote': 'lan' } });
    expect(stub.listCustomCommands).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledExactlyOnceWith(500);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: 'Failed to list commands' });
  });
});

describe('Request parameter conversion', () => {
  const nested = { toString: 0 };

  it('resumes after sequence 7 for fromSeq[]=7', async () => {
    stub.getRunForUser.mockResolvedValueOnce({ status: 'running' });
    const done = { seq: 8, type: 'done', payload: {} };
    stub.listEventsFrom.mockResolvedValueOnce([{ seq: 7, type: 'delta' }, done]);
    const res = await invoke(runs, 'get', events, { query: { fromSeq: ['7'] } });
    expect(stub.listEventsFrom).toHaveBeenCalledExactlyOnceWith('item', 7);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.write).toHaveBeenCalledTimes(2);
    expect(res.write).toHaveBeenLastCalledWith(`data: ${JSON.stringify(done)}\n\n`);
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it.each([
    { waitMs: null, expected: 0 },
    { waitMs: '150000', expected: 120_000 },
  ])('waits $expected ms for a handover with waitMs=$waitMs', async ({ waitMs, expected }) => {
    stub.drainHumanSync.mockResolvedValueOnce({ drained: true, uncertain: [] });
    stub.contentSyncOwnership.mockReturnValueOnce({ human: true, agents: false });
    const res = await invoke(memory, 'post', handover, { body: { waitMs } });
    expect(stub.drainHumanSync).toHaveBeenCalledExactlyOnceWith('local', expected);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true, human: true, agents: false, drained: true, uncertain: [] });
  });

  it('appends numeric feedback as text', async () => {
    stub.appendMuseFeedback.mockResolvedValueOnce(undefined);
    const res = await invoke(special, 'post', feedback, { body: { text: 42 } });
    expect(stub.appendMuseFeedback).toHaveBeenCalledExactlyOnceWith('reader', '[feedback] 42');
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true });
  });

  it('rejects a nested fromSeq before looking up the run or opening the stream', async () => {
    const res = await invoke(runs, 'get', events, { query: { fromSeq: nested } });
    expect(res.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: expect.stringMatching(/fromSeq/) });
    expect(stub.getRunForUser).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
    expect(res.write).not.toHaveBeenCalled();
  });

  it('rejects a nested waitMs before marking the library or changing ownership', async () => {
    const res = await invoke(memory, 'post', handover, { body: { waitMs: nested } });
    expect(res.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: expect.stringMatching(/waitMs/) });
    expect(stub.markHumanLibrary).not.toHaveBeenCalled();
    expect(stub.setContentSyncOwnership).not.toHaveBeenCalled();
    expect(stub.drainHumanSync).not.toHaveBeenCalled();
  });

  it('rejects nested feedback text before writing it', async () => {
    const res = await invoke(special, 'post', feedback, { body: { text: nested } });
    expect(res.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: 'text required' });
    expect(stub.appendMuseFeedback).not.toHaveBeenCalled();
  });
});

describe('Handled responses', () => {
  it.each([
    ['missing', null],
    ['blank', { message: '  ' }],
    ['unreadable', { get message() { throw new Error('Unreadable'); } }],
  ] as const)('uses a localized detail when the error message is %s', async (_, error) => {
    setUiLocale('zh');
    stub.query.mockRejectedValueOnce(error);
    const res = await invoke(projects, 'get', reviews, project);
    expect(stub.query).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledExactlyOnceWith(500);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: '无法读取待处理的合并请求' });
  });

  it('does not send a second response after headers were sent', async () => {
    const res = await invoke(projects, 'get', reviews, project, { headersSent: true });
    expect(stub.query).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('does not write a late error to a finished suggestion response', async () => {
    stub.query.mockResolvedValueOnce([{ id: 'item', user_id: 'reader' }]);
    const res = await invoke(sessions, 'post', suggest, {}, { writableEnded: true });
    expect(stub.suggestNextPrompt).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('keeps a failed suggestion session lookup at 404', async () => {
    const res = await invoke(sessions, 'post', suggest);
    expect(stub.query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('FROM chat_sessions'), ['item']);
    expect(stub.suggestNextPrompt).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledExactlyOnceWith(404);
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ detail: 'Session not found' });
  });

  it('keeps an empty suggestion when the service has no prediction', async () => {
    stub.query.mockResolvedValueOnce([{ id: 'item', user_id: 'reader' }]);
    stub.suggestNextPrompt.mockResolvedValueOnce({ suggestion: '' });
    const res = await invoke(sessions, 'post', suggest);
    expect(stub.suggestNextPrompt).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ suggestion: '' });
  });

  it('keeps a null preview when no preview is available', async () => {
    stub.linkPreview.mockResolvedValueOnce(null);
    const res = await invoke(links, 'get', '/agent/link-preview', link);
    expect(stub.linkPreview).toHaveBeenCalledExactlyOnceWith('reader', link.query.url);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ preview: null });
  });

  it('skips a computer check when the rules list is empty', async () => {
    stub.loadTriggers.mockResolvedValueOnce([]);
    const res = await invoke(special, 'post', '/agent/special/automation/kick', { body: { scope: 'computer' } });
    expect(stub.loadTriggers).toHaveBeenCalledTimes(1);
    expect(stub.kickMuse).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledExactlyOnceWith({ ok: true, skipped: true });
  });

  it('keeps a missing run at 404 without opening an event stream', async () => {
    stub.getRunForUser.mockResolvedValueOnce(null);
    const res = await invoke(runs, 'get', events, { query: { fromSeq: '7' } });
    expect(stub.getRunForUser).toHaveBeenCalledExactlyOnceWith('item', 'reader');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ detail: 'Run not found' });
    expect(res.write).not.toHaveBeenCalled();
  });

  it('keeps a missing session id at 400 without a lookup', async () => {
    const res = await invoke(projects, 'get', reviews);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(stub.query).not.toHaveBeenCalled();
  });

  it('stops at 404 for a different owner', async () => {
    stub.query.mockResolvedValueOnce([{ user_id: 'other', project_path: 'Work' }]);
    const res = await invoke(projects, 'get', reviews, project);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(stub.reviewRequests).not.toHaveBeenCalled();
  });

  it('keeps null for an unavailable review list after the ownership check', async () => {
    stub.query.mockResolvedValueOnce([{ user_id: 'reader', project_path: 'Work' }]);
    const res = await invoke(projects, 'get', reviews, project);
    expect(stub.reviewRequests).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ reviews: null });
  });

  it('denies a remote probe before contacting the service', async () => {
    const res = await invoke(assets, 'post', '/agent/mcp/probe', { ...probe, headers: { 'x-forsion-remote': 'tunnel' } });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(stub.probe).not.toHaveBeenCalled();
  });

  it('denies a remote tool list request before enumerating plugins', async () => {
    const res = await invoke(plugins, 'get', '/agent/plugins/external-tools', { headers: { 'x-forsion-remote': 'tunnel' } });
    expect(res.status).toHaveBeenCalledExactlyOnceWith(403);
    expect(stub.isEnabledFor).not.toHaveBeenCalled();
  });

  it('preserves an engine conflict and its code', async () => {
    stub.hold.mockResolvedValueOnce({ ok: false, status: 409, detail: 'Busy', code: 'busy' });
    const res = await invoke(engines, 'post', '/agent/engines/:id/hold', hold);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ detail: 'Busy', code: 'busy' });
  });
});
