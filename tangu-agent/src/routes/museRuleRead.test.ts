import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Router } from 'express';

vi.mock('../seams/runtime.js', async (orig) => ({ ...await orig<typeof import('../seams/runtime.js')>(), deps: () => ({ profile: { appId: 'test', capabilities: { hostExec: true } } }) }));
vi.mock('../core/http.js', async (orig) => ({ ...await orig<typeof import('../core/http.js')>(), authMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../services/muse.js', async (orig) => ({ ...await orig<typeof import('../services/muse.js')>(), kickMuse: vi.fn() }));
vi.mock('../tools/builtin/amadeus.js', async (orig) => ({ ...await orig<typeof import('../tools/builtin/amadeus.js')>(), amadeusVaultPath: vi.fn(() => '/Notes') }));

let home: string;
let file: string;
let agents: Router;
let special: Router;
beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-rules-'));
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_REMOTE_MARK_SECRET', 'test');
  agents = (await import('./agents.js')).default;
  special = (await import('./special.js')).default;
  file = (await import('../services/museTriggers.js')).triggersFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
}, 60_000);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

function call(router: Router, method: string, url: string, body = {}, headers = {}) {
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    let status = 200;
    const req = { method, url, body, headers, query: {}, user: { userId: 'local' }, socket: { remoteAddress: '127.0.0.1' } };
    const res = { status(code: number) { status = code; return this; }, json(data: unknown) { resolve({ status, data }); } };
    router(req as never, res as never, (error) => reject(error ?? new Error('No matching route')));
  });
}

it.each(['EACCES', 'EIO'])('委托卸载遇到 %s 时不返回本机信息，也不移动目录、处理私聊或安排同步', async (code) => {
  const headers = { 'x-forsion-remote': 'tunnel', 'x-forsion-remote-mark': 'test', 'x-forsion-remote-role': 'delegated-admin' };
  expect((await import('../services/remoteOrigin.js')).remoteRole(headers)).toBe('delegated-admin');
  const registry = await import('../agents/agentRegistry.js');
  vi.spyOn(registry, 'getAgent').mockResolvedValue({ slug: 'work', name: 'Work' } as never);
  const trash = vi.spyOn(registry, 'trashAgent').mockResolvedValue({ ok: true });
  const teams = await import('../agents/teamRegistry.js');
  vi.spyOn(teams, 'listTeams').mockResolvedValue([{ slug: 'team', name: 'Team', members: [{ slug: 'work' }, { slug: 'notes' }] }] as never);
  const cleanup = await import('../services/sessionCleanup.js');
  vi.spyOn(cleanup, 'teamRunActive').mockResolvedValue(false);
  vi.spyOn(cleanup, 'soloSessionIds').mockResolvedValue(['chat']);
  const teamChats = vi.spyOn(cleanup, 'archiveTeamSessions').mockResolvedValue([]);
  const archive = vi.spyOn(cleanup, 'archiveSoloSessions').mockResolvedValue([]);
  const remove = vi.spyOn(cleanup, 'deleteSessionCascade').mockResolvedValue(undefined);
  const sync = vi.spyOn(await import('../services/agentFileSync.js'), 'scheduleAgentFilesSync').mockImplementation(() => {});
  const { readFile } = fs;
  vi.spyOn(fs, 'readFile').mockImplementation(async (src, options) => {
    if (src === file) throw Object.assign(new Error(`${code} /Work/Notes/triggers.json "Private reminder"`), { code });
    return readFile(src, options);
  });
  const result = await call(agents, 'DELETE', '/agent/agents/work', {}, headers);
  expect(result).toEqual({ status: 500, data: { detail: 'Automation rules file is unreadable' } });
  expect(await call(agents, 'GET', '/agent/agents/work/uninstall-preview')).toEqual(result);
  for (const spy of [trash, teamChats, archive, remove, sync]) expect(spy).not.toHaveBeenCalled();
});

const stored = {
  id: 'w-123456', desc: 'Notes', cond: { type: 'db_changed', path: 'Work.db', event: 'cell_changed', columnId: 'total', vault: '/Notes' },
  enabled: false, createdAt: '2026-08-01T00:00:00.000Z', cooldownHours: 0, lastFiredAt: null, actions: [{ type: 'notify', title: 'Notes' }],
};

async function recoverAfterFirstRead(rule: object) {
  const other = { ...stored, id: 'w-other' };
  const restored = JSON.stringify([rule, other]);
  await fs.writeFile(file, JSON.stringify([rule, { ...other, createdAt: undefined }]));
  const { readFile } = fs;
  const spy = vi.spyOn(fs, 'readFile').mockImplementation(async (src, options) => {
    const raw = await readFile(src, options);
    if (src === file) {
      spy.mockRestore();
      await fs.writeFile(file, restored);
    }
    return raw;
  });
  return restored;
}

it('停用的商店规则预读失败后即使文件恢复也不更新，重试仍检查库、启停和版本', async () => {
  const rules = await import('../services/museTriggers.js');
  const origin = { kind: 'market' as const, itemId: 'item-0001', version: '1.0.0', rev: 'abcdef012345' };
  const current = { ...stored, origin };
  const expectedRev = rules.triggerRev(current as Parameters<typeof rules.triggerRev>[0]);
  const save = () => call(special, 'POST', '/agent/special/muse/triggers', {
    id: stored.id, expectedRev, desc: 'Updated', cond_type: 'daily_at', time: '08:30', actions: stored.actions,
    actor: 'user', origin: { ...origin, version: '1.1.0', rev: '0123456789ab' },
  });
  const restored = await recoverAfterFirstRead(current);
  const write = vi.spyOn(rules, 'upsertTrigger');
  expect((await save()).status).toBe(500);
  expect(write).not.toHaveBeenCalled();
  expect(await fs.readFile(file, 'utf8')).toBe(restored);
  const { amadeusVaultPath } = await import('../tools/builtin/amadeus.js');
  vi.mocked(amadeusVaultPath).mockReturnValueOnce('/Work');
  expect(await save()).toMatchObject({ status: 409, data: { error: 'vault-mismatch' } });
  expect(await fs.readFile(file, 'utf8')).toBe(restored);
  expect(await save()).toMatchObject({ status: 200, data: { trigger: { desc: 'Updated', enabled: false } } });
  expect((await save()).status).toBe(409);
  expect((await rules.loadTriggersStrict())[0].enabled).toBe(false);
});

it.each(['sender', 'column'])('模板启用预读失败后终止，重试仍检查 %s', async (invalid) => {
  const origin = { kind: 'plugin-template', plugin: 'demo', key: 'notes', rev: 'aaaaaaaaaaaa' };
  const actions = invalid === 'sender' ? [{ type: 'send_message', agentSlug: 'absent', source: 'fixed', text: 'Work' }] : stored.actions;
  vi.spyOn(await import('../agents/agentRegistry.js'), 'getAgent').mockResolvedValue(null);
  const readDb = vi.spyOn(await import('../services/amadeusDb.js'), 'readDbOrNull').mockResolvedValue({ columns: [{ id: 'total', type: 'formula' }] } as never);
  const enable = () => call(special, 'POST', '/agent/special/automation/plugin-templates/set-enabled', {
    id: stored.id, plugin: origin.plugin, key: origin.key, enabled: true,
  });
  const toggle = vi.spyOn(await import('../services/museTriggers.js'), 'setTemplateInstanceEnabled');
  const restored = await recoverAfterFirstRead({ ...stored, origin, actions });
  expect((await enable()).status).toBe(500);
  expect(await fs.readFile(file, 'utf8')).toBe(restored);
  expect(await enable()).toMatchObject({ status: 400, data: { error: 'invalid-rule', detail: expect.stringContaining(invalid === 'sender' ? 'absent' : 'total') } });
  expect(readDb).toHaveBeenCalledTimes(invalid === 'sender' ? 0 : 1);
  expect(toggle).not.toHaveBeenCalled();
  expect(await fs.readFile(file, 'utf8')).toBe(restored);
});
