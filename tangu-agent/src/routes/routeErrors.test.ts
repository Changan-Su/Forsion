import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
    fail, reject, query: vi.fn(reject), hold: vi.fn(reject), getTeam: vi.fn(reject),
    getRunForUser: vi.fn(reject), reviewRequests: vi.fn(reject), deleteTeam: vi.fn(),
    setContentSyncOwnership: vi.fn(), contentSyncOwnership: vi.fn(), probe: vi.fn(reject),
  };
});
afterAll(() => { setUiLocale(null); vi.unstubAllEnvs(); });
beforeEach(() => { setUiLocale('en'); vi.clearAllMocks(); });

vi.mock('../seams/runtime.js', () => ({
  deps: () => ({
    profile: { capabilities: { hostExec: true } }, brain: {}, host: { query: stub.query },
    state: { getRunForUser: stub.getRunForUser }, mcp: { probe: stub.probe },
  }),
}));
vi.mock('../services/agentLoop.js', () => ({}));
vi.mock('../services/browserSiteGrants.js', () => ({ listSiteGrants: stub.reject }));
vi.mock('../services/customCommands.js', () => ({ listCustomCommands: stub.fail, getCustomCommand: stub.fail }));
vi.mock('../engines/residentHold.js', () => ({ holdEngineConversation: stub.hold }));
vi.mock('../services/linkPreview.js', () => ({ linkPreview: stub.reject }));
vi.mock('../agents/humanFolder.js', async (original) => ({
  ...await original<typeof import('../agents/humanFolder.js')>(), markHumanLibrary: vi.fn(),
}));
vi.mock('../services/cloudSyncAccount.js', () => ({
  agentSyncIdentity: () => ({ scope: 'local' }), agentSyncScope: () => 'local', agentSyncDefault: stub.fail,
  setContentSyncOwnership: stub.setContentSyncOwnership, contentSyncOwnership: stub.contentSyncOwnership,
}));
vi.mock('../services/agentFileSync.js', () => ({ drainHumanSync: stub.reject }));
vi.mock('../plugins/externalTools.js', () => ({ pluginExternalTools: stub.fail }));
vi.mock('../plugins/bootstrap.js', () => ({ pluginRuntime: stub.fail }));
vi.mock('../services/projectContext.js', () => ({ canonicalProjectPath: async () => 'Work' }));
vi.mock('../services/forsionGit.js', () => ({ forsionGit: () => ({ reviewRequests: stub.reviewRequests }) }));
vi.mock('../services/promptSuggestion.js', () => ({ suggestNextPrompt: stub.reject }));
vi.mock('../services/muse.js', () => ({ kickMuse: stub.fail }));
vi.mock('../services/triggerRegistry.js', async (original) => ({
  ...await original<typeof import('../services/triggerRegistry.js')>(), listTriggerSources: stub.fail,
}));
vi.mock('../services/museCards.js', () => ({ appendMuseFeedback: stub.reject }));
vi.mock('../agents/teamRegistry.js', () => ({ getTeam: stub.getTeam, deleteTeam: stub.deleteTeam }));

// Await the registered handler directly so an escaped rejection fails the case without a socket timeout.
async function invoke(router: Router, method: string, path: string, request = {}, state: { headersSent?: boolean; writableEnded?: boolean } = {}) {
  const route = router.stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method])!.route!;
  const req = { user: { userId: 'reader' }, params: { id: 'item', name: 'note', slug: 'team' }, headers: {}, query: {}, body: {}, ...request };
  const res = {
    status: vi.fn().mockReturnThis(), json: vi.fn(), set: vi.fn().mockReturnThis(),
    setHeader: vi.fn(), write: vi.fn(), on: vi.fn(), ...state,
  };
  await route.stack.at(-1)!.handle(req as never, res as never, vi.fn());
  return res;
}

const reviews = '/agent/project-context/git/reviews';
const project = { query: { sessionId: 'session' } };
const events = '/agent/runs/:id/events';
const hold = { body: { sessionId: 'session' } };
const probe = { body: { config: { url: 'https://example.com' } } };
const cases: [string, string, Router, object?, object?][] = [
  ['post', '/agent/mcp/probe', assets, probe, { detail: 'MCP probe failed' }],
  ['get', '/agent/browser-extension/sites', browser, {}, { detail: 'Unavailable', unreadable: true }],
  ['get', '/agent/commands', commands],
  ['post', '/agent/commands/:name/expand', commands],
  ['post', '/agent/engines/:id/hold', engines, hold],
  ['get', '/agent/link-preview', links, { query: { url: 'https://example.com' } }],
  ['post', '/agent/sync/human-handover', memory, {}, { detail: 'Content sync handover failed' }],
  ['get', '/agent/sync/default', memory, {}, { detail: 'Content sync settings unreadable' }],
  ['get', '/agent/plugins/external-tools', plugins],
  ['get', '/agent/plugins/:id/runtime', plugins],
  ['get', reviews, projects, project],
  ['get', events, runs],
  ['post', '/agent/sessions/:id/suggest', sessions],
  ['post', '/agent/special/automation/kick', special],
  ['get', '/agent/special/automation/sources', special],
  ['post', '/agent/special/muse/feedback', special, { body: { text: 'Feedback' } }],
  ['get', '/agent/teams/:slug', teams],
  ['delete', '/agent/teams/:slug', teams],
];

describe('Unexpected downstream failures', () => {
  it.each(cases)('%s %s responds once with 500', async (method, path, router, request, body) => {
    if (router === sessions) stub.query.mockResolvedValueOnce([{ id: 'item', user_id: 'reader' }]);
    const res = await invoke(router, method, path, request);
    expect(res.status).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith(body ?? { detail: 'Unavailable' });
    if (path === events) {
      expect(res.setHeader).not.toHaveBeenCalled();
      expect(res.write).not.toHaveBeenCalled();
    }
    if (router === teams) expect(stub.deleteTeam).not.toHaveBeenCalled();
    if (path === '/agent/sync/human-handover') {
      expect(stub.setContentSyncOwnership).toHaveBeenCalledTimes(1);
      expect(stub.contentSyncOwnership).not.toHaveBeenCalled();
    }
  });
});

describe('Handled responses', () => {
  it('uses a localized detail when the lookup fails without a message', async () => {
    setUiLocale('zh');
    stub.query.mockRejectedValueOnce(null);
    const res = await invoke(projects, 'get', reviews, project);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ detail: '无法读取待处理的合并请求' });
  });

  it('does not send a second response after headers were sent', async () => {
    const res = await invoke(projects, 'get', reviews, project, { headersSent: true });
    expect(stub.query).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('does not write a late error to a finished suggestion response', async () => {
    stub.query.mockResolvedValueOnce([{ id: 'item', user_id: 'reader' }]);
    const res = await invoke(sessions, 'post', '/agent/sessions/:id/suggest', {}, { writableEnded: true });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('keeps a missing run at 404 without opening an event stream', async () => {
    stub.getRunForUser.mockResolvedValueOnce(null);
    const res = await invoke(runs, 'get', events);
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

  it('preserves an engine conflict and its code', async () => {
    stub.hold.mockResolvedValueOnce({ ok: false, status: 409, detail: 'Busy', code: 'busy' });
    const res = await invoke(engines, 'post', '/agent/engines/:id/hold', hold);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ detail: 'Busy', code: 'busy' });
  });
});
