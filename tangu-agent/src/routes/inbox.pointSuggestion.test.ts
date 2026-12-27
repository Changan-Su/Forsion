import { describe, expect, it, vi } from 'vitest';
import { parseAddonPointSuggestion } from '../contracts/addonPointSuggestion.js';
import inbox from './inbox.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('../core/db.js', () => ({ query }));
vi.mock('../core/accountScope.js', () => ({ isMultiAccount: () => false }));
vi.mock('../core/http.js', () => ({ authMiddleware: vi.fn() }));
vi.mock('../seams/runtime.js', () => ({ deps: () => ({ profile: { capabilities: { hostExec: true } } }) }));
vi.mock('../services/inboxPull.js', () => ({ pullBroadcastsOnce: vi.fn() }));
vi.mock('../services/agentMailbox.js', () => ({ localMail: vi.fn() }));
vi.mock('../channels/forward.js', () => ({ forwardInboxToChannels: vi.fn() }));

const suggestion = {
  kind: 'addon-point-suggestion', parent: { id: 'board', name: 'Sample board' }, parentId: 'board', parentVersion: '1.0.0',
  viewId: 'board', point: { kind: 'mount', name: 'toolbar' }, count: 3, source: 'device', selfReported: true,
  reportCount: 2, sampleLine: "ctx.ext.mount('toolbar', toolbarEl)",
};

// Exercise the registered handlers without a listening socket. Authentication supplies the user, never the sender kind.
async function invoke(method: 'get' | 'post', body = {}) {
  const route = inbox.stack.find((layer: any) => layer.route?.path === '/agent/inbox' && layer.route.methods[method])!.route!;
  const json = vi.fn();
  await route.stack.at(-1)!.handle({ query: {}, body, headers: {}, user: { userId: 'reader' } } as never, { json } as never, vi.fn());
  return json.mock.calls[0][0];
}

describe('addon point suggestions in the inbox', () => {
  it('rebuilds only server reports and leaves malformed, local and legacy letters readable', async () => {
    query.mockReset();
    const thread = JSON.stringify({ ...suggestion, extra: 'ignore' });
    const rows = [
      { sender_kind: 'server', thread }, { sender_kind: 'system', thread }, { sender_kind: 'agent', thread },
      { sender_kind: 'server', thread: '{' }, { sender_kind: 'server', thread: null },
      { sender_kind: 'server', thread: JSON.stringify({ ...suggestion, sampleLine: 'run()' }) },
    ].map((r, i) => ({ ...r, id: String(i), title: 'Suggestion', body: 'Three add-ons used this toolbar.' }));
    query.mockResolvedValueOnce([]).mockResolvedValueOnce(rows);
    const { messages } = await invoke('get');
    expect(messages.map((m: any) => m.thread)).toEqual([suggestion, null, null, null, null, null]);
    expect(messages.map((m: any) => m.body)).toEqual(rows.map(m => m.body));
    expect(query.mock.calls[1][1][0]).toBe('reader');
  });

  it.each([undefined, 'notice-1'])('local messages cannot choose server provenance or store a thread (%s)', async idempotencyKey => {
    query.mockReset().mockResolvedValue([{ id: 'inserted' }]);
    const result = await invoke('post', {
      title: 'Suggestion', sender_kind: 'server', sender_id: 'forsion', thread: suggestion, origin_broadcast_id: 'fake', idempotencyKey,
    });
    expect(result.ok).toBe(true);
    expect(query.mock.calls[0][0]).toContain("'system'");
    expect(query.mock.calls[0][0]).not.toMatch(/thread|origin_broadcast_id|'server'/);
    expect(query.mock.calls[0][1]).not.toContain(suggestion);
  });

  it('rejects mismatched identity, unsafe examples, invalid counts and unsupported origins', () => {
    for (const patch of [
      { parentId: 'other' }, { parent: { id: 'board', name: 'A\nB' } }, { parentVersion: 'name' }, { viewId: 'A@B' },
      { count: 2 }, { count: 100 }, { count: 3.5 }, { reportCount: 0 }, { reportCount: '3' }, { selfReported: false },
      { source: 'market' }, { sampleLine: suggestion.sampleLine + '\nrun()' }, { point: { kind: 'unsupported', name: 'toolbar' } },
    ]) expect(parseAddonPointSuggestion({ ...suggestion, ...patch })).toBeNull();
    for (const name of ['123', 'a@b', '.tools', 'unknown', 'a'.repeat(33)]) {
      expect(parseAddonPointSuggestion({ ...suggestion, point: { kind: 'selector', name }, sampleLine: `ctx.ext.mount('${name}', element)` })).toBeNull();
    }
  });

  it.each([
    ['mount', "ctx.ext.mount('tools', element)"], ['selector', "ctx.ext.mount('tools', element)"],
    ['menu', "ctx.ui.contextMenu(at, items, { point: 'tools' })"], ['collection', "ctx.ext.collection('tools')"],
    ['data', "ctx.ext.data('tools', readData)"],
  ])('accepts the fixed %s example without an unverified view', (kind, sampleLine) => {
    const parsed = parseAddonPointSuggestion({ ...suggestion, viewId: undefined, point: { kind, name: 'tools' }, sampleLine });
    expect(parsed?.sampleLine).toBe(sampleLine);
    expect(parsed).not.toHaveProperty('viewId');
  });
});
