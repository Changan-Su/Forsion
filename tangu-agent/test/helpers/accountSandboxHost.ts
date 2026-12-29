/** An in-memory host for account sandboxes on top of the local sandbox service, plus the file storage its addresses point to. */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { HostError, type AccountSandboxHost, type Budget, type Opened, type SaveRequest } from '../../src/accountSandbox/host.js';
import { contentKey, parseManifest, type Manifest } from '../../src/accountSandbox/manifest.js';

export async function startObjects() {
  const objects = new Map<string, Buffer>();
  const state = { failPuts: 0, failGets: 0, corruptGets: false, puts: 0, gets: 0, /** Nothing of this account can be stored. */ refuse: null as string | null };
  const server = http.createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const body = Buffer.concat(parts), key = decodeURIComponent(new URL(req.url!, 'http://x').pathname.slice(1));
    const reply = (status: number, data?: Buffer) => { res.writeHead(status); res.end(data); };
    if (req.method === 'PUT') {
      state.puts++;
      if (state.failPuts > 0) { state.failPuts--; return reply(500); }
      if (state.refuse && key.startsWith(`${state.refuse}/`)) return reply(500);
      if (createHash('md5').update(body).digest('base64') !== req.headers['content-md5']) return reply(400);
      objects.set(key, body); return reply(200);
    }
    state.gets++;
    if (state.failGets > 0) { state.failGets--; return reply(500); }
    const found = objects.get(key);
    return found ? reply(200, state.corruptGets ? Buffer.concat([found, Buffer.from('x')]) : found) : reply(404);
  });
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => r()); });
  return { objects, state, url: (key: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${encodeURIComponent(key)}`,
    stop: async () => { server.closeAllConnections(); await new Promise((r) => { server.close(r); }); } };
}
export type Objects = Awaited<ReturnType<typeof startObjects>>;

interface Account { opener?: { engine: string; startedAt: number; attempt: number }; ended?: string; enrolled: boolean; enrollment: number; seq: number; latest: number; restored: number | null; box: { id: string; openedAt: number } | null; revisions: Map<number, Manifest>; saves: Map<string, any>; savedAt: number | null }
/** `now` = the clock of the host; it has to go with the one of the engine under test. */
export function memoryHost(fake: any, storage: Objects, now: () => number = Date.now) {
  const accounts = new Map<string, Account>();
  const budget: Budget = { reached: null, dayLeftSec: 7200, monthLeftSec: 99_999, dailyMinutes: 120 };
  const state = { budget, loseCommitAnswers: 0, down: false, calls: [] as string[], extends: [] as string[], opens: [] as any[], namesEngine: true };
  const account = (user: string): Account => { let a = accounts.get(user); if (!a) accounts.set(user, a = { enrolled: true, enrollment: 1, seq: 0, latest: 0, restored: null, box: null, revisions: new Map(), saves: new Map(), savedAt: null }); return a; };
  const objectKey = (user: string, key: string) => `${user}/${key}`;
  const control = (method: string, path: string, body?: object) => fetch(`${fake.apiUrl}${path}`, { method, headers: { 'X-API-KEY': fake.apiKey, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const note = (name: string) => { state.calls.push(name); if (state.down) throw new HostError('UNREACHABLE', 'down'); };
  const stale = (a: Account) => new HostError('SANDBOX_STALE', 'stale', 409, a.opener && state.namesEngine ? { engine: a.opener.engine } : {});
  const current = (user: string, seq: number): Account => {
    const a = account(user);
    if (a.seq !== seq) throw stale(a);
    if (!a.box) throw new HostError('SANDBOX_GONE', 'gone', 410, { ended: a.ended });
    return a;
  };
  const host: AccountSandboxHost = {
    async status(user) { note('status'); const a = account(user); return a.enrolled ? { enrolled: true, seq: a.seq, enrollment: a.enrollment, open: !!a.box, latestRevision: a.latest, savedAt: a.savedAt ? new Date(a.savedAt).toISOString() : null, budget: { ...state.budget } } : { enrolled: false }; },
    async open(user, by?: any): Promise<Opened> {
      note('open'); state.opens.push(by);
      const a = account(user);
      if (!a.enrolled) throw new HostError('SANDBOX_NOT_AVAILABLE', 'no', 404);
      if (by && a.opener) {
        if (by.engine === a.opener.engine ? by.attempt <= a.opener.attempt : false) throw new HostError('OPEN_SUPERSEDED', 'an older request', 409);
        if (by.engine !== a.opener.engine && by.startedAt < a.opener.startedAt && a.box) throw stale(a);
      }
      const reattached = !!a.box && fake.sandboxes.has(a.box.id);
      if (!reattached) {
        if (state.budget.reached) throw new HostError('SANDBOX_LIMIT', 'limit', 429, { reason: state.budget.reached, dailyMinutes: 120 });
        const made: any = await (await control('POST', '/sandboxes', { templateID: 't', timeout: 1800, network: { allowPublicTraffic: false } })).json();
        a.box = { id: made.sandboxID, openedAt: now() }; a.restored = null;
      }
      a.seq++; if (by) a.opener = by;
      const box = fake.sandboxes.get(a.box!.id);
      return { seq: a.seq, enrollment: a.enrollment, reattached, restoredRevision: a.restored, latestRevision: a.latest, savedAt: a.savedAt ? new Date(a.savedAt).toISOString() : null,
        openedAt: new Date(a.box!.openedAt).toISOString(), expiresAt: new Date(now() + 1800_000).toISOString(), budget: { ...state.budget },
        machine: { sandboxId: box.id, domain: fake.domain, accessToken: box.token, trafficToken: box.trafficToken, sandboxUrl: fake.sandboxUrl } };
    },
    async restored(user, seq, revision) { note('restored'); const a = current(user, seq); if (revision !== a.latest) throw new HostError('REVISION_CONFLICT', 'x', 409); a.restored = revision; },
    async extend(user, seq, purpose) { note('extend'); state.extends.push(purpose); const a = current(user, seq); if (!fake.sandboxes.has(a.box!.id)) { a.box = null; a.ended = 'missing'; throw new HostError('SANDBOX_GONE', 'gone', 410, { ended: a.ended }); } return { now: new Date(now()).toISOString(), expiresAt: new Date(now() + 1800_000).toISOString(), stopAt: null, budget: { ...state.budget } }; },
    async manifest(user, revision) { note('manifest'); const a = account(user), m = a.revisions.get(revision ?? a.latest)!; return { revision: revision ?? a.latest, entries: m.entries.length, digest: m.digest, manifest: m.text }; },
    async downloads(user, keys) { note('downloads'); return keys.map((key) => ({ key, url: storage.url(objectKey(user, key)) })); },
    async beginSave(user, seq, save: SaveRequest) {
      note('save');
      const a = current(user, seq);
      if (a.restored === null) throw new HostError('NOT_RESTORED', 'not restored', 409);
      if (save.base !== a.latest) throw new HostError('REVISION_CONFLICT', 'conflict', 409);
      const m = parseManifest(save.manifest, save);
      for (const s of a.saves.values()) if (!s.revision) s.seq = -1; // a new save voids those that were never committed
      a.saves.set(save.saveId, { m, seq, base: save.base, report: save.report, reason: save.reason });
      return { missing: [...new Set(m.entries.flatMap((e) => (e.kind === 'f' ? [contentKey(e)] : [])))].filter((k) => !storage.objects.has(objectKey(user, k))) };
    },
    async uploads(user, seq, _id, keys) { note('uploads'); current(user, seq); return keys.map((key) => ({ key, url: storage.url(objectKey(user, key)), headers: { 'Content-Type': 'application/octet-stream', 'Content-MD5': Buffer.from(key.split('-')[1], 'hex').toString('base64') } })); },
    async commit(user, seq, id) {
      note('commit');
      const a = current(user, seq), s = a.saves.get(id);
      if (!s || s.seq !== seq) throw new HostError('SAVE_NOT_FOUND', 'no such save', 404);
      if (!s.revision) {
        if (s.base !== a.latest) throw new HostError('REVISION_CONFLICT', 'conflict', 409);
        for (const e of (s.m as Manifest).entries) if (e.kind === 'f' && !storage.objects.has(objectKey(user, contentKey(e)))) throw new HostError('CONTENT_MISSING', 'missing', 409);
        s.revision = ++a.latest; a.restored = a.latest; a.revisions.set(a.latest, s.m); a.savedAt = now();
      }
      if (state.loseCommitAnswers > 0) { state.loseCommitAnswers--; throw new HostError('UNREACHABLE', 'the answer was lost'); }
      return { revision: s.revision, savedAt: new Date(a.savedAt!).toISOString(), removed: 0 };
    },
    async close(user, seq, revision, until) { note('close'); const a = current(user, seq); if (Number.isNaN(Date.parse(until))) throw new HostError('CLOSE_INVALID', 'until is required', 400); if (now() >= Date.parse(until)) throw new HostError('CLOSE_TOO_LATE', 'too late', 409); if (revision !== a.latest) throw new HostError('REVISION_CONFLICT', 'conflict', 409); await control('DELETE', `/sandboxes/${a.box!.id}`); a.box = null; a.restored = null; a.ended = 'closed'; },
  };
  return { host, state, account,
    /** The saved files of an account, straight from the storage. */
    saved(user: string, revision?: number): Record<string, string> {
      const a = account(user), m = a.revisions.get(revision ?? a.latest);
      return Object.fromEntries((m?.entries ?? []).map((e) => [e.path, e.kind === 'f' ? storage.objects.get(objectKey(user, contentKey(e)))!.toString() : e.kind === 'l' ? `-> ${e.target}` : '/']));
    } };
}
export type MemoryHost = ReturnType<typeof memoryHost>;
export const newUser = (): string => `u${randomUUID().slice(0, 8)}`;
