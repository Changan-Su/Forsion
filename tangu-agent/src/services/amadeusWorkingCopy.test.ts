import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diff3Merge } from 'node-diff3';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { conflictCopyName } from '../contracts/agentSyncRules.js';
import { mergeText3With } from '../contracts/contentMerge.js';
import type { OnlineVaultRef, RunAmadeusVault } from '../core/amadeusVault.js';
import { vaultFileKind, vaultHash, VAULT_WORK_MAX_BYTES } from '../core/amadeusWorkProtocol.js';
import type { ToolCall } from '../core/types.js';
import { defaultPromptSections } from '../profiles/promptSections.js';
import { configureTangu } from '../seams/runtime.js';
import { executeTool } from '../tools/registry.js';
import { scopeAmadeusWork } from '../tools/amadeusWorkContext.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { AmadeusWorkingCopy, amadeusWorkNotice } from './amadeusWorkingCopy.js';
import names from '../../contracts/amadeus-conflict-name-vectors.json';
import merges from '../../contracts/amadeus-merge-vectors.json';
import moves from '../../contracts/amadeus-move-vectors.json';
import gone from '../../contracts/amadeus-gone-vectors.json';

const own = 'own-vault';
const def = 'default-real-id';
const legacy = `${def}:Amadeus/Work/`;
const caps = 'delete-guard,vaults,vault-moves';
const cloudUrl = 'https://cloud.test';
const token = `fixture.${Buffer.from(JSON.stringify({ userId: 'fixture-account' })).toString('base64url')}.unsigned`;
const brain = () => createHttpBrain({ cloudUrl, token });
let tmp: string;
const copies: AmadeusWorkingCopy[] = [];

interface Row { path: string; id: string; seq: number; kind: ReturnType<typeof vaultFileKind>; size: number; hash: string; bytes: Buffer }
interface Change { path: string; newPath: string | null; type: string }
interface Library { id: string; kind: string; vaultId: string; prefix: string; bytes: number; split?: unknown; splitFrom?: unknown }
interface RequestLog { method: string; route: string; vault?: string; relative?: string; seq?: number; fileId?: string; caps: string | null; confirmed: boolean; query: URLSearchParams }

function fixture() {
  let cursor = 1;
  let libraries: Library[] = [
    { id: own, kind: 'own', vaultId: own, prefix: 'Amadeus/', bytes: 0 },
    { id: def, kind: 'default', vaultId: def, prefix: 'Amadeus/', bytes: 0 },
    { id: legacy, kind: 'legacy', vaultId: def, prefix: 'Amadeus/Work/', bytes: 0 },
  ];
  const rows = new Map<string, Map<string, Row>>();
  const logs: RequestLog[] = [];
  const events: Array<Change & { seq: number; vault: string }> = [];
  let moved: { source: string; prefix: string; vaultId: string; status: number } | undefined;
  let goneResponse: { vaultId: string; status: number; body: object; writesOnly?: boolean } | undefined;
  let failFile: string | undefined;
  let oldTickets = false;
  let beforeWrite: ((r: RequestLog) => void) | undefined;
  let reset = false;
  const records = (vault: string) => {
    if (!rows.has(vault)) rows.set(vault, new Map());
    return rows.get(vault)!;
  };
  const change = (vault: string, rel: string, type = vaultFileKind(rel), newPath: string | null = null) =>
    events.push({ vault, path: rel, newPath, type, seq: ++cursor });
  const set = (vault: string, rel: string, value: string | Buffer, seq?: number, id?: string) => {
    const prev = records(vault).get(rel);
    const bytes = Buffer.from(value);
    const row = {
      path: rel, seq: seq ?? (prev?.seq ?? 0) + 1, id: id ?? prev?.id ?? `file-${cursor}-${records(vault).size}`,
      kind: vaultFileKind(rel), size: bytes.length, hash: vaultHash(bytes), bytes,
    };
    records(vault).set(rel, row);
    change(vault, rel);
    return row;
  };
  const send = (body: unknown, status = 200) => Response.json(body, { status });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    expect(url.origin).toBe(cloudUrl);
    const headers = new Headers(init.headers);
    const method = init.method ?? 'GET';
    if (headers.get('authorization') !== `Bearer ${token}`) throw new Error('Incorrect fixture authorization');
    const r: RequestLog = { method, route: url.pathname, caps: headers.get('x-content-caps'),
      confirmed: headers.get('x-amadeus-delete-confirmed') === '1', query: url.searchParams };
    logs.push(r);
    if (url.pathname === '/api/amadeus/libraries') return send({ libraries });
    if (url.pathname.startsWith('/api/remotesync/content/')) {
      const ns = url.pathname.split('/').pop()!;
      const vault = ns === 'default' ? def : ns.slice('vault-'.length);
      const nodes = [...records(vault).values()].map(row => ({
        kind: 'file', deleted: false, busy: false, path: `Amadeus/${row.path}`,
        version: `${row.seq}:${row.hash}`, size: row.size, file: row.id,
      }));
      return send({ nodes });
    }
    const match = /^\/api\/amadeus\/vaults\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (!match) return send({}, 404);
    const [, vault, op] = match;
    r.vault = vault;
    if (goneResponse?.vaultId === vault && (!goneResponse.writesOnly || method !== 'GET')) return send(goneResponse.body, goneResponse.status);
    if (op === 'tree') {
      const entries = [...records(vault).values()].map(({ bytes, id, ...meta }) => meta);
      return send({ seq: cursor, entries, pages: entries.filter(e => e.kind === 'page').map(e => e.path),
        files: entries.filter(e => e.kind !== 'page'), ...(moved?.source === vault ? { moved: [moved] } : {}) });
    }
    if (op === 'changes') {
      const since = Number(url.searchParams.get('since'));
      return send({ seq: cursor, changes: events.filter(e => e.vault === vault && e.seq > since), reset });
    }
    const inputJson = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const form = init.body instanceof FormData ? init.body : undefined;
    const relative = String(inputJson?.path ?? form?.get('path') ?? url.searchParams.get('path') ?? url.searchParams.get('ref'));
    r.relative = relative;
    const key = inputJson?.expectedFileId ?? form?.get('expectedFileId') ?? url.searchParams.get('expectedFileId') ?? undefined;
    const baseSeq = Number(inputJson?.baseSeq ?? form?.get('baseSeq') ?? url.searchParams.get('baseSeq'));
    if (method !== 'GET' && relative) beforeWrite?.({ ...r, seq: baseSeq, fileId: key });
    const row = records(vault).get(relative);
    if (method === 'GET') {
      if (relative === failFile) return send({ detail: 'Temporary read failure' }, 503);
      if (!row) return send({ detail: 'file not found' }, 404);
      if (op === 'asset') return new Response(new Uint8Array(row.bytes), { headers: { 'Content-Length': String(row.size) } });
      return send({ id: row.id, content: row.bytes.toString(), seq: row.seq });
    }
    if (!relative) return send({ detail: oldTickets ? 'invalid path' : 'invalid expectedFileId' }, 400);
    r.seq = baseSeq;
    r.fileId = key;
    if (moved?.source === vault && relative.startsWith(moved.prefix)) {
      return send({ code: 'VAULT_MOVED', vaultId: moved.vaultId, prefix: moved.prefix }, moved.status);
    }
    if (key !== undefined && !oldTickets && key !== row?.id) return send({ code: 'CONFLICT' }, 409);
    if (baseSeq !== (row?.seq ?? 0)) return send({ code: row && baseSeq === 0 ? 'EXISTS' : 'CONFLICT', seq: row?.seq ?? 0 }, 409);
    if (method === 'DELETE') {
      records(vault).delete(relative);
      change(vault, relative);
      return send({});
    }
    const bytes = form ? Buffer.from(await (form.get('file') as Blob).arrayBuffer()) : Buffer.from(inputJson.content);
    const written = set(vault, relative, bytes);
    return send({ seq: written.seq, fileId: written.id, hash: written.hash });
  }));
  return {
    logs, set, records, change,
    mutations: () => logs.filter(r => r.method !== 'GET' && !!r.relative),
    failOnRead: (rel: string) => { failFile = rel; },
    oldTicketServer: () => { oldTickets = true; },
    reset: () => { reset = true; },
    beforeWrite: (cb: (r: RequestLog) => void) => { beforeWrite = cb; },
    tooBig: () => { libraries[0].bytes = VAULT_WORK_MAX_BYTES + 1; },
    move(v: typeof moves[number], confirmed = true) {
      moved = { source: v.source, status: v.status, prefix: v.prefix, vaultId: v.destination };
      for (const [rel, row] of records(v.source)) if (rel.startsWith(v.prefix)) {
        records(v.destination).set(rel.slice(v.prefix.length), { ...row, path: rel.slice(v.prefix.length) });
        records(v.source).delete(rel);
      }
      const prefix = `Amadeus/${v.prefix}`;
      libraries = libraries.map(l => l.id === legacy ? { ...l, split: { state: 'done', toVaultId: v.destination } } : l);
      libraries.push({ id: v.destination, kind: 'own', vaultId: v.destination, prefix: 'Amadeus/', bytes: 0,
        splitFrom: { vaultId: v.source, prefix: confirmed ? prefix : 'Amadeus/Other/' } });
    },
    gone(vaultId: string, v: typeof gone[number], writesOnly = false) { goneResponse = { ...v, vaultId, writesOnly }; },
  };
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'amadeus-work-test-'));
  vi.stubEnv('TANGU_HOME', path.join(tmp, 'engine'));
});
afterEach(async () => {
  for (const copy of copies.splice(0)) copy.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function open(sessionId = 'session-1', vaultId = own, prefix = 'Amadeus/', libraryId = vaultId) {
  const http = brain();
  const facet = http.amadeus!;
  const ref: OnlineVaultRef = { kind: 'online', name: 'Work', account: facet.accountNamespace!(), vaultId, libraryId, prefix };
  const notes = await facet.library!(ref, ref.account);
  expect(notes).toBeTruthy();
  const copy = new AmadeusWorkingCopy(ref, notes!.work!, sessionId);
  copies.push(copy);
  const vault: RunAmadeusVault = { kind: 'online', ref, managed: true, generation: 'run', protectedRoots: [path.join(tmp, 'local')], notes: notes! };
  return { copy, vault, http };
}

const putLocal = (copy: AmadeusWorkingCopy, rel: string, contents: string | Buffer) => fs.writeFile(path.join(copy.root, rel), contents);
const local = (copy: AmadeusWorkingCopy, rel: string) => fs.readFile(path.join(copy.root, rel), 'utf8');
const noDelete = async () => false;

describe('Amadeus working copy', () => {
  it('keeps note tools lazy and materializes via the ordinary file tool in a separate session directory', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'online only');
    const { copy, vault, http } = await open();
    const other = (await open('session-2')).copy;
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    const cwd = path.join(tmp, 'local');
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, 'Entry.md'), 'local only');
    const ctx = { amadeusWork: copy, amadeusVault: vault, userId: 'u', sessionId: 'session-1',
      appId: 'tangu', preset: 'work', execMode: 'host', cwd, hostSandbox: { mode: 'off', network: 'allow' } } as ToolContext;
    const call = (name: string, args: unknown): ToolCall => ({ type: 'function', id: name,
      function: { name, arguments: JSON.stringify(args) } });
    await copy.start();
    expect(await vault.notes!.read('Entry.md')).toMatchObject({ content: 'online only' });
    expect(f.logs.some(r => r.route.endsWith('/tree') || r.route.endsWith('/changes'))).toBe(false);
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    const read = call('read_file', { path: 'Entry.md' });
    expect(scopeAmadeusWork(read, ctx).cwd).toBe(copy.root);
    expect(scopeAmadeusWork(call('run_bash', { command: 'cat Entry.md' }), ctx).cwd).toBe(copy.root);
    const localRead = await executeTool(read, ctx);
    expect(localRead).toMatchObject({ isError: false, result: expect.stringContaining('online only') });
    if (process.platform !== 'win32') {
      expect(await executeTool(call('run_bash', { command: 'cat Entry.md' }), ctx))
        .toMatchObject({ isError: false, result: expect.stringContaining('online only') });
    }
    const delegated = await executeTool(read, { ...ctx, subAgentDepth: 1 });
    expect(delegated).toMatchObject({ isError: true, result: expect.stringContaining('unavailable') });
    const linked = path.join(copy.root, 'Local');
    await fs.symlink(cwd, linked, 'junction');
    expect(await executeTool(call('read_file', { path: path.join(linked, 'Entry.md') }), ctx))
      .toMatchObject({ isError: true, result: expect.stringContaining('leaves the Amadeus working copy') });
    await fs.rm(linked, { recursive: true });
    expect(await fs.readFile(path.join(cwd, 'Entry.md'), 'utf8')).toBe('local only');
    const prompt = defaultPromptSections({ execMode: 'host', cwd, amadeusVault: vault, amadeusWorkRoot: copy.root }).environment.join('\n');
    expect(prompt).toContain(copy.root);
    expect(prompt).not.toContain(cwd);
    await other.prepare();
    await putLocal(copy, 'Entry.md', 'first session');
    expect(await local(other, 'Entry.md')).toBe('online only');
    expect(f.logs.every(r => r.caps === caps)).toBe(true);
  });

  it('keeps explicit project cwd and blocks falling back to the prior local library when offline', async () => {
    fixture();
    const { copy, vault } = await open();
    const project = path.join(tmp, 'project');
    const tool = { type: 'function', id: 'shell', function: { name: 'run_bash', arguments: '{"command":"cat Entry.md"}' } } as ToolCall;
    const ctx = { execMode: 'host', amadeusVault: vault, amadeusWork: copy, cwd: project } as ToolContext;
    expect(scopeAmadeusWork(tool, ctx)).toBe(ctx);
    const fallback = scopeAmadeusWork(tool, { ...ctx, amadeusWork: undefined, cwd: vault.protectedRoots[0] });
    expect(fallback.amadeusWorkAccess).toBe(true);
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('pulls a note saved through the note facet before first using a warm copy', async () => {
    const f = fixture();
    const entry = f.set(own, 'Entry.md', 'before');
    const first = (await open()).copy;
    await first.prepare();
    first.close();
    const { copy, vault } = await open();
    await copy.start();
    await vault.notes!.write('Entry.md', 'from note tool', { baseSeq: entry.seq, expectedFileId: entry.id });
    copy.noteSaved();
    await copy.prepare();
    expect(await local(copy, 'Entry.md')).toBe('from note tool');
    await copy.finish(noDelete);
    expect(f.mutations()).toHaveLength(1);
  });

  it('rejects a symlink in the working copy without reading or writing its target', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'safe');
    const { copy } = await open();
    await copy.prepare();
    const outside = path.join(tmp, 'Outside.md');
    await fs.writeFile(outside, 'outside');
    await fs.symlink(tmp, path.join(copy.root, 'Outside'), 'junction');
    await expect(copy.finish(noDelete)).rejects.toThrow('unsupported file');
    expect(f.mutations()).toEqual([]);
    expect(await fs.readFile(outside, 'utf8')).toBe('outside');
  });

  it('uses sha256 and sends identity and sequence only for changed files, creates and deletes', async () => {
    const f = fixture();
    f.set(own, 'Changed.md', 'old', 7, 'changed-file');
    f.set(own, 'Keep.md', 'keep');
    f.set(own, 'Remove.md', 'remove', 3, 'remove-file');
    f.set(own, 'Asset.png', Buffer.from([0, 255, 2]), 6, 'asset-file');
    const { copy } = await open();
    await copy.prepare();
    expect(await fs.readFile(path.join(copy.root, 'Asset.png'))).toEqual(Buffer.from([0, 255, 2]));
    await Promise.all([
      putLocal(copy, 'Keep.md', 'keep'), putLocal(copy, 'Changed.md', 'new'), putLocal(copy, 'Create.md', ''),
      putLocal(copy, 'Asset.png', Buffer.from([1, 254, 3])), fs.unlink(path.join(copy.root, 'Remove.md')),
    ]);
    expect(await copy.finish(noDelete)).toMatchObject({ pending: [], conflicts: [] });
    const writes = f.mutations().map(({ method, relative, seq, fileId }) => ({ method, relative, seq, fileId }));
    expect(writes).toEqual(expect.arrayContaining([
      { method: 'PUT', relative: 'Changed.md', seq: 7, fileId: 'changed-file' },
      { method: 'PUT', relative: 'Create.md', seq: 0, fileId: undefined },
      { method: 'POST', relative: 'Asset.png', seq: 6, fileId: 'asset-file' },
      { method: 'DELETE', relative: 'Remove.md', seq: 3, fileId: 'remove-file' },
    ]));
    expect(writes).toHaveLength(4);
    expect(f.records(own).get('Asset.png')?.bytes).toEqual(Buffer.from([1, 254, 3]));
    const manifest = JSON.parse(readFileSync(`${copy.root}.manifest.json`, 'utf8'));
    expect(manifest.files['Changed.md']).toEqual({
      seq: 8, fileId: 'changed-file', hash: vaultHash(Buffer.from('new')), size: 3, kind: 'page',
    });
  });

  it('refreshes clean files before the next tool and leaves pre-existing edits unuploaded', async () => {
    const f = fixture();
    f.set(own, 'Clean.md', 'one');
    f.set(own, 'Dirty.md', 'before');
    f.set(own, 'Removed.md', 'gone');
    const { copy } = await open();
    await copy.prepare();
    const cursor = f.logs.length;
    await putLocal(copy, 'Dirty.md', 'carried');
    copy.close();
    f.set(own, 'Clean.md', 'two');
    f.set(own, 'Dirty.md', 'remote');
    f.records(own).delete('Removed.md');
    f.change(own, 'Removed.md');
    const warm = (await open()).copy;
    await warm.start();
    expect(f.logs.slice(cursor).some(r => r.route.endsWith('/changes') && Number(r.query.get('since')) > 0)).toBe(true);
    await expect(local(warm, 'Clean.md')).resolves.toBe('two');
    await expect(local(warm, 'Dirty.md')).resolves.toBe('carried');
    await expect(local(warm, 'Removed.md')).rejects.toMatchObject({ code: 'ENOENT' });
    await warm.prepare();
    expect(await warm.finish(noDelete)).toMatchObject({ retained: ['Dirty.md'], pending: [] });
    expect(f.mutations()).toEqual([]);
  });

  it('reconciles same-hash identity replacements after a change-feed reset', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'same', 1, 'old-identity');
    const first = (await open()).copy;
    await first.prepare();
    first.close();
    f.set(own, 'Entry.md', 'same', 1, 'new-identity');
    f.reset();
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'updated');
    await copy.finish(noDelete);
    expect(f.mutations().at(-1)).toMatchObject({ seq: 1, fileId: 'new-identity' });
  });

  it('blocks writeback to an old server that has no binary or deletion identity guard', async () => {
    const f = fixture();
    f.set(own, 'Remove.md', 'keep on server');
    f.set(own, 'Asset.png', Buffer.from([0, 1, 2]));
    const { copy } = await open();
    await copy.prepare();
    await fs.unlink(path.join(copy.root, 'Remove.md'));
    await putLocal(copy, 'Asset.png', Buffer.from([1, 2, 3]));
    await putLocal(copy, 'New.png', Buffer.from([2, 3, 4]));
    f.oldTicketServer();
    expect((await copy.finish(noDelete)).pending.sort()).toEqual(['Asset.png', 'New.png', 'Remove.md']);
    expect(f.mutations()).toEqual([]);
  });

  it('rejects the large library before downloading any contents', async () => {
    const f = fixture();
    f.tooBig();
    const { copy } = await open();
    await expect(copy.prepare()).rejects.toThrow('too large to download');
    expect(f.logs.map(r => r.route)).toEqual(['/api/amadeus/libraries']);
  });

  it('treats failed reads as unknown and does not let a partial download become a writable copy', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'unchanged');
    f.set(own, 'Other.md', 'also unchanged');
    f.failOnRead('Other.md');
    const { copy } = await open();
    await expect(copy.prepare()).rejects.toThrow('http 503');
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.mutations()).toEqual([]);
  });

  it('does not turn an unavailable local directory into a deletion batch', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'keep');
    const { copy } = await open();
    await copy.prepare();
    await fs.rename(copy.root, `${copy.root}.detached`);
    await expect(copy.finish(noDelete)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.mutations()).toEqual([]);
  });

  it.each(merges)('applies the shared three-way merge vector for $name', async ({ base, ours, theirs, expected }) => {
    expect(mergeText3With(ours, base, theirs, diff3Merge)).toBe(expected);
    const f = fixture();
    f.set(own, 'Entry.md', base);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', ours);
    f.set(own, 'Entry.md', theirs);
    const result = await copy.finish(noDelete);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe(expected ?? theirs);
    if (expected === null) {
      expect(result.conflicts).toEqual([{ path: 'Entry.md', copy: expect.stringMatching(/^Entry \(conflict .*\)\.md$/) }]);
      expect(f.records(own).get(result.conflicts[0].copy!)?.bytes.toString()).toBe(ours);
    } else expect(result.conflicts).toEqual([]);
  });

  it('saves the local copy when the server changes again during the merge retry', async () => {
    const f = fixture();
    const vector = merges[0];
    f.set(own, 'Entry.md', vector.base);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', vector.ours);
    const remote = f.set(own, 'Entry.md', vector.theirs);
    f.beforeWrite(r => {
      if (r.relative === 'Entry.md' && r.seq === remote.seq) f.set(own, 'Entry.md', 'another remote version');
    });
    const result = await copy.finish(noDelete);
    expect(result.pending).toEqual([]);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('another remote version');
    expect(f.records(own).get(result.conflicts[0].copy!)?.bytes.toString()).toBe(vector.ours);
  });

  it('does not merge into a replacement with the same sequence and saves a collision-safe conflict copy', async () => {
    const f = fixture();
    const when = new Date(2026, 10, 28, 9, 5);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(when);
    f.set(own, 'Entry.md', 'first\nkeep\nlast\n', 7, 'first-id');
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local\nkeep\nlast\n');
    f.set(own, 'Entry.md', 'first\nkeep\nremote\n', 7, 'new-id');
    f.set(own, 'Entry (conflict 2026-11-28 0905).md', 'existing conflict');
    const result = await copy.finish(noDelete);
    expect(result.conflicts).toEqual([{ path: 'Entry.md', copy: 'Entry (conflict 2026-11-28 0905)-2.md' }]);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('first\nkeep\nremote\n');
    expect(f.records(own).get('Entry (conflict 2026-11-28 0905)-2.md')?.bytes.toString()).toBe('local\nkeep\nlast\n');
  });

  it('saves a binary conflict copy and keeps the remote attachment intact', async () => {
    const f = fixture();
    f.set(own, 'Asset.png', Buffer.from([1, 2]));
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Asset.png', Buffer.from([3, 4]));
    f.set(own, 'Asset.png', Buffer.from([5, 6]));
    const result = await copy.finish(noDelete);
    expect(result.conflicts[0].copy).toMatch(/^Asset \(conflict .*\)\.png$/);
    expect(f.records(own).get('Asset.png')?.bytes).toEqual(Buffer.from([5, 6]));
    expect(f.records(own).get(result.conflicts[0].copy!)?.bytes).toEqual(Buffer.from([3, 4]));
  });

  it.each(moves)('re-resolves a $status move and retries the original identity and sequence', async vector => {
    const f = fixture();
    f.set(def, vector.path, 'original', vector.baseSeq, vector.fileId);
    f.set(def, 'Unrelated.md', 'other library');
    const { copy, vault } = await open('session-1', def, 'Amadeus/Work/', legacy);
    await copy.prepare();
    await expect(local(copy, 'Unrelated.md')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await vault.notes!.list()).toEqual([{ path: 'Entry.md', size: 0 }]);
    await putLocal(copy, 'Entry.md', 'local edit');
    f.move(vector);
    expect(await copy.finish(noDelete)).toMatchObject({ pending: [], conflicts: [] });
    expect(f.mutations().map(r => [r.vault, r.relative, r.seq, r.fileId])).toEqual([
      [vector.source, vector.path, vector.baseSeq, vector.fileId],
      [vector.destination, vector.expected, vector.baseSeq, vector.fileId],
    ]);
    expect(f.records(vector.destination).get(vector.expected)?.bytes.toString()).toBe('local edit');
    copy.close();
    const warm = (await open('session-1', def, 'Amadeus/Work/', legacy)).copy;
    f.set(vector.destination, vector.expected, 'after move');
    await warm.start();
    expect(await local(warm, 'Entry.md')).toBe('after move');
    expect(f.logs.every(r => r.caps === caps)).toBe(true);
  });

  it('moves a conditional attachment write and deletion with their original file ids', async () => {
    const f = fixture();
    const vector = moves[0];
    f.set(def, 'Work/Asset.png', Buffer.from([0, 255]), 7, 'asset-id');
    f.set(def, 'Work/Remove.md', 'remove', 2, 'remove-id');
    const { copy } = await open('session-1', def, 'Amadeus/Work/', legacy);
    await copy.prepare();
    await putLocal(copy, 'Asset.png', Buffer.from([0, 128]));
    await fs.unlink(path.join(copy.root, 'Remove.md'));
    f.move(vector);
    expect(await copy.finish(noDelete)).toMatchObject({ pending: [], conflicts: [] });
    expect(f.mutations().map(r => [r.vault, r.relative, r.seq, r.fileId])).toEqual([
      [def, 'Work/Asset.png', 7, 'asset-id'],
      [vector.destination, 'Asset.png', 7, 'asset-id'],
      [vector.destination, 'Remove.md', 2, 'remove-id'],
    ]);
    expect(f.records(vector.destination).get('Asset.png')?.bytes).toEqual(Buffer.from([0, 128]));
    expect(f.records(vector.destination).has('Remove.md')).toBe(false);
  });

  it('retries a note write ticket after a move and surfaces deletion to note tools', async () => {
    const f = fixture();
    const vector = moves[0];
    f.set(def, vector.path, 'before', vector.baseSeq, vector.fileId);
    const { vault } = await open('session-1', def, 'Amadeus/Work/', legacy);
    const ticket = await vault.notes!.read(vector.expected);
    f.move(vector);
    await vault.notes!.write(vector.expected, 'edited', { baseSeq: ticket.seq, expectedFileId: ticket.fileId });
    expect(f.mutations().map(r => [r.vault, r.relative, r.seq, r.fileId])).toEqual([
      [def, vector.path, vector.baseSeq, vector.fileId],
      [vector.destination, vector.expected, vector.baseSeq, vector.fileId],
    ]);
    f.gone(vector.destination, gone[0]);
    await expect(vault.notes!.read(vector.expected)).rejects.toThrow('library was deleted');
  });

  it('holds bytes when libraries does not confirm the write redirect', async () => {
    const f = fixture();
    const vector = moves[0];
    f.set(def, vector.path, 'original', vector.baseSeq, vector.fileId);
    const { copy } = await open('session-1', def, 'Amadeus/Work/', legacy);
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local edit');
    f.move(vector, false);
    expect((await copy.finish(noDelete)).pending).toEqual(['Entry.md']);
    expect(f.mutations().map(r => r.vault)).toEqual([def]);
    expect(await local(copy, 'Entry.md')).toBe('local edit');
  });

  it('scopes the default copy to files outside active legacy libraries', async () => {
    const f = fixture();
    f.set(def, 'Work/Private.md', 'legacy notes');
    f.set(def, 'Default.md', 'default notes');
    const { copy, vault } = await open('session-1', def);
    await copy.prepare();
    expect(await fs.readdir(copy.root)).toEqual(['Default.md']);
    expect(await vault.notes!.list()).toEqual([{ path: 'Default.md', size: 0 }]);
  });

  it.each(gone)('stops all subsequent mutations and preserves the local copy for $body', async vector => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    f.set(own, 'Other.md', 'also before');
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local one');
    await putLocal(copy, 'Other.md', 'local two');
    f.gone(own, vector, true);
    const result = await copy.finish(noDelete);
    expect(result).toMatchObject(vector.reverted ? { reverted: true } : { deleted: true });
    expect(amadeusWorkNotice(result, false)).toMatch(vector.reverted ? /split was reverted/ : /library was deleted/);
    expect(f.logs.filter(r => r.method === 'PUT')).toHaveLength(1);
    expect(await local(copy, 'Entry.md')).toBe('local one');
    expect(await local(copy, 'Other.md')).toBe('local two');
  });

  it('keeps a delete conflict local and does not delete a replacement with a reused sequence', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'original', 2, 'original-id');
    const { copy } = await open();
    await copy.prepare();
    await fs.unlink(path.join(copy.root, 'Entry.md'));
    f.set(own, 'Entry.md', 'replacement', 2, 'replacement-id');
    const result = await copy.finish(noDelete);
    expect(result.conflicts).toEqual([{ path: 'Entry.md' }]);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('replacement');
  });

  it.each([false, true])('asks before deleting more than the threshold (approval %s)', async approve => {
    const f = fixture();
    f.set(own, 'Keep.md', 'before');
    const removed = Array.from({ length: 21 }, (_, n) => `Note-${n}.md`);
    for (const rel of removed) f.set(own, rel, rel);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Keep.md', 'edited');
    await Promise.all(removed.map(rel => fs.unlink(path.join(copy.root, rel))));
    const confirm = vi.fn(async () => {
      expect(f.mutations().map(r => r.method)).toEqual(['PUT']);
      return approve;
    });
    const result = await copy.finish(confirm);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(21);
    expect(result.pending).toHaveLength(approve ? 0 : 21);
    expect(f.records(own).size).toBe(approve ? 1 : 22);
    expect(f.mutations().filter(r => r.method === 'DELETE').every(r => r.confirmed)).toBe(true);
  });

  it.each(names)('matches the shared conflict name for $path, variant $index', vector => {
    const [year, month, day, hour, minute] = vector.localTime;
    expect(conflictCopyName(vector.path, new Date(year, month - 1, day, hour, minute), vector.index)).toBe(vector.expected);
  });
});
