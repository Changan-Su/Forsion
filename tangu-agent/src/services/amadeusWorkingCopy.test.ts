import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { constants, readFileSync, writeFileSync, type Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diff3Merge } from 'node-diff3';
import { createHttpBrain } from '../adapters/standalone/httpBrain.js';
import { conflictCopyName } from '../contracts/agentSyncRules.js';
import { mergeText3With } from '../contracts/contentMerge.js';
import { readAmadeusVault, type OnlineVaultRef, type RunAmadeusVault } from '../core/amadeusVault.js';
import { validLocalVaultPath, vaultFileKind, vaultHash, VAULT_WORK_MAX_BYTES } from '../core/amadeusWorkProtocol.js';
import type { ToolCall } from '../core/types.js';
import { defaultPromptSections } from '../profiles/promptSections.js';
import { configureTangu } from '../seams/runtime.js';
import { executeTool } from '../tools/registry.js';
import { scopeAmadeusWork } from '../tools/amadeusWorkContext.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { AmadeusWorkingCopy, amadeusWorkNotice, type DeleteDecision, withStoredAmadeusWork } from './amadeusWorkingCopy.js';
import { AMADEUS_WORK_EXIT_MS, AMADEUS_WORK_IDLE_MS, AMADEUS_WORK_RECOVERY_MS, AmadeusWorkLifecycle, amadeusSessionStorageId, startAmadeusWorkLifecycle, stopAmadeusWorkLifecycle } from './amadeusWorkLifecycle.js';
import { listTrash } from './trash.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { managedAmadeusCredential } from '../standalone/credStore.js';
import { shutdownIntentForSelf, shutdownIntentPath } from './shutdownIntentStore.js';
import { INTENT_MAX_AGE_MS } from '../contracts/shutdownIntent.js';
import { onlineVaultConfigPath, onlineVaultSealToolEvidence, onlineVaultToolEvidence } from '../../scripts/lib/onlinevault-notes-live.mjs';
import names from '../../contracts/amadeus-conflict-name-vectors.json';
import merges from '../../contracts/amadeus-merge-vectors.json';
import moves from '../../contracts/amadeus-move-vectors.json';
import gone from '../../contracts/amadeus-gone-vectors.json';

const checkpoint = vi.hoisted(() => ({
  snapshotBeforeWrite: vi.fn(async () => async () => {}),
  recordPostWrite: vi.fn(async () => {}),
}));
vi.mock('./checkpoints.js', () => checkpoint);

const own = 'own-vault';
const workspaceStore = 'workspace-store';
const def = 'default-real-id';
const legacy = `${def}:Amadeus/Work/`;
const caps = 'delete-guard,vaults,vault-moves';
const cloudUrl = 'https://cloud.test';
const token = `fixture.${Buffer.from(JSON.stringify({ userId: 'fixture-account' })).toString('base64url')}.unsigned`;
const brain = () => createHttpBrain({ cloudUrl, token });
let tmp: string;
const copies: AmadeusWorkingCopy[] = [];
const lifecycles: AmadeusWorkLifecycle[] = [];

interface Row { path: string; id: string; seq: number; kind: ReturnType<typeof vaultFileKind>; size: number; hash: string; bytes: Buffer }
interface Change { path: string; newPath: string | null; type: string }
interface Library { id: string; kind: string; vaultId: string; prefix: string; bytes?: number; split?: unknown; splitFrom?: unknown; deleted?: boolean }
interface RequestLog { method: string; route: string; vault?: string; relative?: string; seq?: number; fileId?: string; caps: string | null; confirmed: boolean; query: URLSearchParams }

function fixture(expectedAuth?: () => string) {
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
  let rejectedWrite: string | undefined;
  let oldTickets = false;
  let beforeWrite: ((r: RequestLog) => void | Promise<void>) | undefined;
  let reset = false;
  let failTree = false;
  let returnedFileId: string | undefined;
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
    if (headers.get('authorization') !== `Bearer ${expectedAuth?.() ?? token}`) throw new Error('Incorrect fixture authorization');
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
      if (failTree) return send({ detail: 'Tree unavailable' }, 503);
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
    if (method !== 'GET' && relative) await beforeWrite?.({ ...r, seq: baseSeq, fileId: key });
    const row = records(vault).get(relative);
    if (method === 'GET') {
      if (relative === failFile) return send({ detail: 'Temporary read failure' }, 503);
      if (!row) return send({ detail: 'file not found' }, 404);
      if (op === 'asset') return new Response(new Uint8Array(row.bytes), { headers: { 'Content-Length': String(row.size) } });
      return send({ id: row.id, content: row.bytes.toString(), seq: row.seq });
    }
    if (!relative) return send({ detail: oldTickets ? 'invalid path' : 'invalid expectedFileId' }, 400);
    if (relative === rejectedWrite && method !== 'DELETE') return send({ detail: 'save unavailable' }, 503);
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
    return send({ seq: written.seq, fileId: returnedFileId ?? written.id, hash: written.hash });
  }));
  return {
    logs, set, records, change,
    mutations: () => logs.filter(r => r.method !== 'GET' && !!r.relative),
    failOnRead: (rel: string) => { failFile = rel; },
    rejectWrite: (rel: string) => { rejectedWrite = rel; },
    registerLegacy(prefix: string) {
      libraries.push({ id: `${def}:Amadeus/${prefix}/`, kind: 'legacy', vaultId: def, prefix: `Amadeus/${prefix}/`, bytes: 0 });
    },
    oldTicketServer: () => { oldTickets = true; },
    reset: () => { reset = true; },
    beforeWrite: (cb: (r: RequestLog) => void | Promise<void>) => { beforeWrite = cb; },
    tooBig: () => { libraries[0].bytes = VAULT_WORK_MAX_BYTES + 1; },
    sizeUnavailable: () => { delete libraries[0].bytes; },
    deleteLibrary: () => { libraries[0].deleted = true; },
    failTree: () => { failTree = true; },
    returnFileId: (id: string) => { returnedFileId = id; },
    registerOwn: (vaultId: string) => { libraries.push({ id: vaultId, vaultId, kind: 'own', prefix: 'Amadeus/', bytes: 0 }); },
    move(v: typeof moves[number], confirmed = true) {
      moved = { source: v.source, status: v.status, prefix: v.prefix, vaultId: v.destination };
      for (const [rel, row] of records(v.source)) if (rel.startsWith(v.prefix)) {
        records(v.destination).set(rel.slice(v.prefix.length), { ...row, path: rel.slice(v.prefix.length) });
        records(v.source).delete(rel);
      }
      const prefix = `Amadeus/${v.prefix}`;
      libraries = libraries.map(l => l.id === legacy ? { ...l, split: { state: 'done', toVaultId: v.destination } } : l);
      libraries = libraries.filter(l => l.id !== v.destination);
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
  stopAmadeusWorkLifecycle();
  for (const copy of copies.splice(0)) await copy.close();
  for (const lifecycle of lifecycles.splice(0)) lifecycle.stop();
  checkpoint.snapshotBeforeWrite.mockClear();
  checkpoint.recordPostWrite.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function open(sessionId = 'session-1', vaultId = own, prefix = 'Amadeus/', libraryId = vaultId, roots: readonly string[] = [], http = brain(), storage = workspaceStore) {
  const facet = http.amadeus!;
  const ref: OnlineVaultRef = { kind: 'online', name: 'Work', account: facet.accountNamespace!(), vaultId, libraryId, prefix };
  const notes = await facet.library!(ref, ref.account);
  expect(notes).toBeTruthy();
  const copy = new AmadeusWorkingCopy(ref, notes!.work!, sessionId, undefined, roots, undefined, storage);
  copies.push(copy);
  const vault: RunAmadeusVault = { kind: 'online', ref, managed: true, generation: 'run', protectedRoots: [path.join(tmp, 'local')], notes: notes! };
  return { copy, vault, http };
}

const putLocal = (copy: AmadeusWorkingCopy, rel: string, contents: string | Buffer) =>
  copy.track(() => fs.writeFile(path.join(copy.root, rel), contents));
const deleteLocal = (copy: AmadeusWorkingCopy, rel: string) => copy.track(() => fs.unlink(path.join(copy.root, rel)));
const local = (copy: AmadeusWorkingCopy, rel: string) => fs.readFile(path.join(copy.root, rel), 'utf8');
const noDelete = async (): Promise<DeleteDecision> => 'unanswered';

function sameBaselineScanStat(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// This all-file scan is the behavior baseline for cache comparisons.
async function scanFully(root: string, signal?: AbortSignal, recheck = false) {
  const files = new Map<string, string>();
  const spellings = new Set<string>();
  const inspected: Array<[string, Stats]> = [];
  let total = 0;
  async function walk(dir: string, prefix = '') {
    const directory = await fs.lstat(dir);
    if (!directory.isDirectory()) throw new Error('The Amadeus working copy is unavailable');
    if (recheck) inspected.push([dir, directory]);
    for (const name of await fs.readdir(dir)) {
      signal?.throwIfAborted();
      const rel = prefix + name;
      const abs = path.join(dir, name);
      const nfc = rel.normalize('NFC');
      const folded = process.platform === 'linux' ? nfc : nfc.normalize('NFKC').toUpperCase();
      if (!validLocalVaultPath(nfc) || spellings.has(folded)) throw new Error('Ambiguous Amadeus working copy path');
      spellings.add(folded);
      const stat = await fs.lstat(abs);
      if (stat.isDirectory()) await walk(abs, `${rel}/`);
      else {
        if (!stat.isFile() || stat.nlink !== 1 || (total += stat.size) > VAULT_WORK_MAX_BYTES) {
          throw new Error('The Amadeus working copy contains an unsupported file or exceeds its size limit');
        }
        const handle = await fs.open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const actual = await handle.stat();
          if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== stat.ino || actual.size !== stat.size) {
            throw new Error('The Amadeus working copy changed while scanning');
          }
          signal?.throwIfAborted();
          const hash = createHash('sha256');
          for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
          const final = await fs.lstat(abs);
          if (!sameBaselineScanStat(final, actual)) {
            throw new Error('The Amadeus working copy changed while scanning');
          }
          if (recheck) inspected.push([abs, final]);
          files.set(nfc, hash.digest('hex'));
        } finally { await handle.close(); }
      }
    }
  }
  await walk(root);
  for (const [file, stat] of inspected) {
    signal?.throwIfAborted();
    if (!sameBaselineScanStat(stat, await fs.lstat(file))) throw new Error('The isolated Amadeus working copy changed while scanning');
  }
  return files;
}

async function applyBaselineTrack(root: string, expected: Map<string, string>, operation: () => Promise<void>) {
  const before = await scanFully(root);
  await operation();
  const after = await scanFully(root);
  for (const rel of new Set([...expected.keys(), ...before.keys(), ...after.keys()])) {
    const expectedHash = expected.get(rel);
    const hash = after.get(rel);
    if (before.get(rel) !== expectedHash || hash === expectedHash) continue;
    if (hash === undefined) expected.delete(rel);
    else expected.set(rel, hash);
  }
}

async function withPlatform<T>(value: NodeJS.Platform, run: () => Promise<T>): Promise<T> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value });
  try { return await run(); }
  finally { Object.defineProperty(process, 'platform', platform); }
}

// Hashes are reused only on macOS. The stand-in covers just the tracked call, so locks and
// renames elsewhere keep the behavior of the real system.
const trackOnMac = <T>(copy: AmadeusWorkingCopy, operation: () => Promise<T>) =>
  withPlatform('darwin', () => copy.track(operation));

// Lets a coarse file clock advance, so the next write gets a new change time.
const nextFileClockTick = () => new Promise(resolve => setTimeout(resolve, 50));

function countScanBodyReads() {
  let reads = 0;
  const open = fs.open.bind(fs);
  const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args: any[]) => {
    const handle = await open(...args);
    const createReadStream = handle.createReadStream.bind(handle);
    handle.createReadStream = ((...streamArgs: any[]) => {
      reads++;
      return createReadStream(...streamArgs);
    }) as typeof handle.createReadStream;
    return handle;
  });
  return { spy, count: () => reads, reset: () => { reads = 0; } };
}

it('P-19: keeps both multi-edit results and all failing tools in live evidence', () => {
  expect(onlineVaultToolEvidence([
    { name: 'multi_edit', isError: true, full: 'Error: Invalid edit' },
    { name: 'multi_edit', isError: false, full: 'Edited file' },
    { name: 'use_skill', isError: true, full: 'Error: Unavailable skill' },
    { name: 'run_bash', isError: false, full: 'exit_code: 2 | no output' },
    { name: 'log_event', isError: false, full: 'Logged' },
  ])).toEqual([
    { name: 'multi_edit', error: true, credentialDenied: false },
    { name: 'multi_edit', error: false, credentialDenied: false },
    { name: 'use_skill', error: true, credentialDenied: false },
    { name: 'run_bash', error: true, credentialDenied: false },
  ]);
});

it('lists a fresh subdirectory without downloading file bodies, then sees local edits', async () => {
  const f = fixture();
  f.set(own, 'Projects/Notes/Test.md', 'hello');
  f.set(own, 'Projects/Notes/Nested/Draft.md', 'draft');
  f.set(own, 'Other.md', 'unrelated');
  const { copy, vault, http } = await open();
  const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
  configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
  const ctx = { amadeusWork: copy, amadeusVault: vault, userId: 'u', sessionId: 'session-1', appId: 'tangu',
    preset: 'work', execMode: 'host', hostSandbox: { mode: 'off', network: 'allow' } } as ToolContext;
  const list = (dir = 'Projects/Notes') => executeTool({ id: 'list', type: 'function', function: { name: 'list_dir',
    arguments: JSON.stringify({ path: path.join(copy.root, dir) }) } }, ctx);
  const read = vi.spyOn(vault.notes!.work!, 'read');
  expect(await list()).toMatchObject({ isError: false, result: '[dir]  Nested/\n[file] Test.md (5 bytes)' });
  if (process.platform !== 'linux') expect((await list('projects/notes')).result).toContain('Test.md');
  expect(read).not.toHaveBeenCalled();
  expect(copy.used).toBe(false);
  await copy.prepare();
  await fs.writeFile(path.join(copy.root, 'Projects/Notes/New.md'), 'local');
  expect(await list()).toMatchObject({ isError: false, result: expect.stringContaining('New.md') });
});

it.skipIf(process.platform === 'win32')('runs the onlinevault file and command workflow in the live fixture layout', async () => {
  vi.stubEnv('TANGU_HOME', path.join(tmp, 'forsion', 'tangu'));
  vi.stubEnv('HOME', path.join(tmp, 'home', 'dev'));
  const f = fixture();
  const entry = f.set(own, 'Entry.md', 'Work reference: fixture');
  f.set(own, 'Conflict.md', 'Review pending.\n');
  f.set(own, 'Proof.md', 'proof-fixture\n');
  const { copy, vault, http } = await open();
  const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
  configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
  const config = onlineVaultConfigPath(tmp);
  const localVault = path.join(tmp, 'localVault');
  const workspace = path.join(tmp, 'workspace');
  for (const dir of [path.dirname(config), localVault, workspace]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(config, JSON.stringify({ lastVault: localVault, activeVault: vault.ref }));
  await fs.writeFile(path.join(localVault, 'Entry.md'), 'local only');
  vi.stubEnv('FORSION_AMADEUS_CONFIG', config);

  const ctx = {
    amadeusWork: copy, amadeusVault: { ...vault, protectedRoots: [localVault] },
    userId: 'u', sessionId: 'session-1', appId: 'tangu', preset: 'work', execMode: 'host',
    cwd: workspace, hostSandbox: { mode: 'off', network: 'allow' },
  } as ToolContext;
  const run = (name: string, args: object) => executeTool({
    id: name, type: 'function', function: { name, arguments: JSON.stringify(args) },
  }, ctx);

  expect(await run('list_dir', { path: copy.root })).toMatchObject({
    isError: false, result: expect.stringContaining('Proof.md'),
  });
  for (const [file, value] of [
    ['Entry.md', 'Work reference: fixture'], ['Conflict.md', 'Review pending.'], ['Proof.md', 'proof-fixture'],
  ]) {
    expect(await run('read_file', { path: path.join(copy.root, file) })).toMatchObject({
      isError: false, result: expect.stringContaining(value),
    });
  }
  expect(await run('read_file', { path: config })).toMatchObject({
    isError: true, result: expect.stringContaining('protected credential file'),
  });
  for (const [file, old_string, new_string] of [
    ['Entry.md', 'Work reference: fixture', 'Work reference: fixture\nReviewed today.'],
    ['Conflict.md', 'Review pending.', 'Agent review.'],
  ]) {
    expect(await run('edit_file', { path: path.join(copy.root, file), old_string, new_string }))
      .toMatchObject({ isError: false });
  }
  const shell = await run('run_bash', {
    command: `cd "${copy.root}" && pwd -P && cat Proof.md && printf '%s\\n' 'Command completed.' > Command.md`,
  });
  expect(shell).toMatchObject({ isError: false });
  expect(shell.result).toContain(await fs.realpath(copy.root));
  expect(shell.result).toContain('proof-fixture');
  expect(shell.result).toContain('exit_code: 0');
  f.beforeWrite(r => {
    if (r.relative === 'Conflict.md') f.set(own, 'Conflict.md', 'Browser review.\n');
  });
  const result = await copy.finish(noDelete);
  expect(result.pending).toEqual([]);
  expect(result.conflicts).toEqual([{ path: 'Conflict.md', copy: expect.stringMatching(/^Conflict \(conflict .*\)\.md$/) }]);
  const conflict = result.conflicts[0].copy!;
  expect([...f.records(own).entries()].map(([name, row]) => [name, row.bytes.toString()])).toEqual(expect.arrayContaining([
    ['Entry.md', 'Work reference: fixture\nReviewed today.'],
    ['Command.md', 'Command completed.\n'],
    ['Conflict.md', 'Browser review.\n'],
    [conflict, 'Agent review.\n'],
  ]));
  expect(f.mutations()).toHaveLength(4);
  expect(f.mutations().find(r => r.relative === 'Entry.md')).toMatchObject({ seq: entry.seq, fileId: entry.id });
  expect(f.mutations().find(r => r.relative === 'Command.md')).toMatchObject({ seq: 0 });
  expect(f.mutations().some(r => r.relative === 'Proof.md')).toBe(false);
  expect(await fs.readdir(localVault)).toEqual(['Entry.md']);
  expect(await fs.readFile(path.join(localVault, 'Entry.md'), 'utf8')).toBe('local only');
});

describe('Amadeus working copy', () => {
  it('reads bodies only for changed files around a tracked write', async () => {
    const f = fixture();
    const files = Array.from({ length: 300 }, (_, index) => `Notes/${String(index).padStart(4, '0')}.md`);
    for (const rel of files) f.set(own, rel, 'before!');
    const { copy } = await open();
    const reads = countScanBodyReads();
    try {
      await copy.prepare();
      reads.reset();
      await trackOnMac(copy, () => fs.writeFile(path.join(copy.root, files[150]), 'after!!'));
      expect(reads.count()).toBe(1);
      await expect(copy.finish(noDelete)).resolves.toMatchObject({ pending: [] });
      expect(reads.count()).toBe(301);
    } finally { reads.spy.mockRestore(); }
  }, 60_000);

  it.each(['linux', 'win32'] as const)('reads every body on %s even when no file status changed', async platform => {
    const f = fixture();
    f.set(own, 'A.md', 'one');
    f.set(own, 'B.md', 'two');
    const { copy } = await open();
    await copy.prepare();
    const reads = countScanBodyReads();
    try {
      await trackOnMac(copy, () => Promise.resolve());
      expect(reads.count()).toBe(0);
      await withPlatform(platform, () => copy.track(() => Promise.resolve()));
      expect(reads.count()).toBe(4);
    } finally { reads.spy.mockRestore(); }
  });

  it.each(['linux', 'win32'] as const)('stops on %s when a file status read fails', async platform => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    const file = path.join(copy.root, 'Entry.md');
    const lstat = fs.lstat.bind(fs);
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      if (args[0] === file) throw Object.assign(new Error('status unavailable'), { code: 'EIO' });
      return lstat(...args);
    });
    let ran = false;
    try {
      await expect(withPlatform(platform, () => copy.track(async () => { ran = true; }))).rejects.toThrow('status unavailable');
      expect(ran).toBe(false);
    } finally { status.mockRestore(); }
  });

  it('uses full body reads when timestamps have only second precision', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'one');
    f.set(own, 'B.md', 'two');
    const { copy } = await open();
    let reads = 0;
    const lstat = fs.lstat.bind(fs);
    const openFile = fs.open.bind(fs);
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      const stat = await lstat(...args);
      stat.mtimeMs = Math.floor(stat.mtimeMs);
      stat.ctimeMs = Math.floor(stat.ctimeMs);
      return stat;
    });
    const handles = vi.spyOn(fs, 'open').mockImplementation(async (...args: any[]) => {
      const handle = await openFile(...args);
      const stat = handle.stat.bind(handle);
      handle.stat = (async (...statArgs: any[]) => {
        const value = await stat(...statArgs);
        value.mtimeMs = Math.floor(value.mtimeMs);
        value.ctimeMs = Math.floor(value.ctimeMs);
        return value;
      }) as typeof handle.stat;
      const createReadStream = handle.createReadStream.bind(handle);
      handle.createReadStream = ((...streamArgs: any[]) => {
        reads++;
        return createReadStream(...streamArgs);
      }) as typeof handle.createReadStream;
      return handle;
    });
    try {
      await copy.prepare();
      reads = 0;
      await trackOnMac(copy, () => Promise.resolve());
      expect(reads).toBe(4);
    } finally {
      handles.mockRestore();
      status.mockRestore();
    }
  });

  it('keeps tracked results equal to the full-read baseline', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'one');
    f.set(own, 'B.md', 'two');
    const { copy } = await open();
    await copy.prepare();
    const baselineRoot = path.join(tmp, 'full-read-baseline');
    await fs.cp(copy.root, baselineRoot, { recursive: true });
    const initial = await scanFully(baselineRoot);
    const expected = new Map(initial);
    const operations = [
      (root: string) => fs.writeFile(path.join(root, 'A.md'), 'changed'),
      (root: string) => fs.writeFile(path.join(root, 'Added.md'), 'new file'),
      (root: string) => fs.rename(path.join(root, 'Added.md'), path.join(root, 'Renamed.md')),
      (root: string) => fs.unlink(path.join(root, 'B.md')),
    ];
    for (const operation of operations) {
      await trackOnMac(copy, () => operation(copy.root));
      await applyBaselineTrack(baselineRoot, expected, () => operation(baselineRoot));
      expect(await scanFully(copy.root)).toEqual(expected);
    }
    const result = await copy.finish(noDelete);
    expect(result).toEqual({ conflicts: [], pending: [], retained: [] });
    const changed = [...expected].filter(([rel, hash]) => hash !== initial.get(rel));
    const removed = [...initial.keys()].filter(rel => !expected.has(rel));
    expect(changed.map(([rel]) => rel)).toEqual(['A.md', 'Renamed.md']);
    expect(removed).toEqual(['B.md']);
    expect(f.mutations().map(({ method, relative }) => [method, relative])).toEqual([
      ['PUT', 'A.md'], ['PUT', 'Renamed.md'], ['DELETE', 'B.md'],
    ]);
    expect([...f.records(own)].map(([rel, row]) => [rel, row.bytes.toString()]).sort()).toEqual([
      ['A.md', 'changed'], ['Renamed.md', 'new file'],
    ]);
  });

  it('detects same-size content after the modification time is restored', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    await nextFileClockTick();
    const file = path.join(copy.root, 'Entry.md');
    const original = await fs.stat(file);
    expect(original.size).toBe(6);
    const reads = countScanBodyReads();
    let result;
    try {
      await trackOnMac(copy, async () => {
        await fs.writeFile(file, 'change');
        await fs.utimes(file, original.atime, original.mtime);
      });
      const trackReads = reads.count();
      result = await copy.finish(noDelete);
      expect(trackReads).toBeGreaterThan(0);
    } finally { reads.spy.mockRestore(); }
    expect(result).toMatchObject({ pending: [] });
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('change');
  });

  it('re-reads when a cached file status read fails', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    const file = path.join(copy.root, 'Entry.md');
    const lstat = fs.lstat.bind(fs);
    let incomplete = true;
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      if (incomplete && args[0] === file) {
        incomplete = false;
        throw Object.assign(new Error('status unavailable'), { code: 'EIO' });
      }
      return lstat(...args);
    });
    const reads = countScanBodyReads();
    try {
      await trackOnMac(copy, () => Promise.resolve());
      expect(reads.count()).toBe(1);
    } finally {
      reads.spy.mockRestore();
      status.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a cached path replaced by a symlink before the body check', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    const file = path.join(copy.root, 'Entry.md');
    const outside = path.join(tmp, 'outside.md');
    await fs.writeFile(outside, 'outside');
    const lstat = fs.lstat.bind(fs);
    let armed = true;
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      const stat = await lstat(...args);
      if (armed && args[0] === file) {
        armed = false;
        await fs.unlink(file);
        await fs.symlink(outside, file);
      }
      return stat;
    });
    let ran = false;
    try {
      await expect(trackOnMac(copy, async () => {
        ran = true;
        await fs.writeFile(file, 'inside');
      })).rejects.toThrow();
      expect(ran).toBe(false);
      expect(await fs.readFile(outside, 'utf8')).toBe('outside');
    } finally { status.mockRestore(); }
  });

  it('re-reads when a cached status becomes stale before reuse', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    await nextFileClockTick();
    const file = path.join(copy.root, 'Entry.md');
    const lstat = fs.lstat.bind(fs);
    let fileCalls = 0;
    let stale: Stats | undefined;
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      const stat = await lstat(...args);
      if (args[0] !== file) return stat;
      fileCalls++;
      if (fileCalls === 1) {
        stale = stat;
        await fs.writeFile(file, 'change');
        await fs.utimes(file, stat.atime, stat.mtime);
        return stat;
      }
      if (fileCalls === 4 && stale) return stale;
      return stat;
    });
    const reads = countScanBodyReads();
    try {
      await trackOnMac(copy, () => Promise.resolve());
      expect(fileCalls).toBe(5);
      expect(reads.count()).toBe(2);
    } finally {
      reads.spy.mockRestore();
      status.mockRestore();
    }
  });

  it('matches the full-read result when a cached file changes after handle validation', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    await nextFileClockTick();
    const file = path.join(copy.root, 'Entry.md');
    const openFile = fs.open.bind(fs);
    let armed = true;
    const handles = vi.spyOn(fs, 'open').mockImplementation(async (...args: any[]) => {
      const handle = await openFile(...args);
      if (args[0] === file && armed) {
        const stat = handle.stat.bind(handle);
        handle.stat = (async (...statArgs: any[]) => {
          const value = await stat(...statArgs);
          if (armed) {
            armed = false;
            await fs.writeFile(file, 'change');
          }
          return value;
        }) as typeof handle.stat;
      }
      return handle;
    });
    try {
      await trackOnMac(copy, () => Promise.resolve());
      const fullRead = await scanFully(copy.root);
      const result = await copy.finish(noDelete);
      expect(result.localConflicts?.map(conflict => conflict.path)).toEqual(['Entry.md']);
      expect(vaultHash(await fs.readFile(result.localConflicts![0].copy!))).toBe(fullRead.get('Entry.md'));
      expect(f.mutations()).toEqual([]);
    } finally { handles.mockRestore(); }
  });

  it.skipIf(process.platform === 'win32')('rejects a cached path replaced by a symlink after handle validation', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    const file = path.join(copy.root, 'Entry.md');
    const outside = path.join(tmp, 'outside-after-stat.md');
    await fs.writeFile(outside, 'outside');
    const openFile = fs.open.bind(fs);
    let armed = true;
    const handles = vi.spyOn(fs, 'open').mockImplementation(async (...args: any[]) => {
      const handle = await openFile(...args);
      if (args[0] === file && armed) {
        const stat = handle.stat.bind(handle);
        handle.stat = (async (...statArgs: any[]) => {
          const value = await stat(...statArgs);
          if (armed) {
            armed = false;
            await fs.unlink(file);
            await fs.symlink(outside, file);
          }
          return value;
        }) as typeof handle.stat;
      }
      return handle;
    });
    let ran = false;
    try {
      await expect(trackOnMac(copy, async () => {
        ran = true;
        await fs.writeFile(file, 'inside');
      })).rejects.toThrow();
      expect(ran).toBe(false);
      expect(await fs.readFile(outside, 'utf8')).toBe('outside');
    } finally { handles.mockRestore(); }
  });

  it('re-reads when the cached path status cannot be read', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before');
    const { copy } = await open();
    await copy.prepare();
    const file = path.join(copy.root, 'Entry.md');
    const openFile = fs.open.bind(fs);
    const lstat = fs.lstat.bind(fs);
    let afterHandleStat = false;
    let operationStarted = false;
    let armed = true;
    const handles = vi.spyOn(fs, 'open').mockImplementation(async (...args: any[]) => {
      const handle = await openFile(...args);
      if (args[0] === file && armed) {
        const stat = handle.stat.bind(handle);
        handle.stat = (async (...statArgs: any[]) => {
          const value = await stat(...statArgs);
          afterHandleStat = true;
          return value;
        }) as typeof handle.stat;
      }
      return handle;
    });
    const status = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: any[]) => {
      if (args[0] === file && afterHandleStat && !operationStarted && armed) {
        armed = false;
        throw Object.assign(new Error('status unavailable'), { code: 'EIO' });
      }
      return lstat(...args);
    });
    const reads = countScanBodyReads();
    try {
      await trackOnMac(copy, () => { operationStarted = true; return Promise.resolve(); });
      expect(armed).toBe(false);
      expect(reads.count()).toBe(1);
    } finally {
      reads.spy.mockRestore();
      status.mockRestore();
      handles.mockRestore();
    }
  });

  it('stops before opening a scan stream when cancellation arrives during file open', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'online only');
    const { vault } = await open();
    const controller = new AbortController();
    const copy = new AmadeusWorkingCopy(vault.ref, vault.notes.work!, 'session-1', controller.signal, [], undefined, workspaceStore);
    copies.push(copy);
    const openFile = fs.open;
    const createReadStream = vi.fn(() => { throw new Error('Opened a stream after cancellation'); });
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await openFile(file, flags, mode);
      if (file === path.join(copy.root, 'Entry.md')) {
        handle.createReadStream = createReadStream;
        controller.abort();
      }
      return handle;
    });
    try {
      await expect(copy.prepare()).rejects.toMatchObject({ name: 'AbortError' });
      expect(createReadStream).not.toHaveBeenCalled();
      expect(await local(copy, 'Entry.md')).toBe('online only');
      expect(f.mutations()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it.skipIf(process.platform !== 'win32')('publishes a staged copy and releases its lock after transient Windows file sharing errors', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'online only');
    const { copy } = await open();
    const rename = fs.rename;
    const rmdir = fs.rmdir;
    const lock = copy.root + '.lock';
    let renameDenied = false;
    let removeDenied = false;
    const publish = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === copy.root && !renameDenied) {
        renameDenied = true;
        throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
      }
      return rename(from, to);
    });
    const release = vi.spyOn(fs, 'rmdir').mockImplementation(async (file, options) => {
      if (file === lock && !removeDenied) {
        removeDenied = true;
        throw Object.assign(new Error('sharing violation'), { code: 'EBUSY' });
      }
      return rmdir(file, options);
    });
    try {
      await copy.prepare();
      expect(await fs.readFile(path.join(copy.root, 'Entry.md'), 'utf8')).toBe('online only');
      await copy.close();
      await expect(fs.stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
      expect([renameDenied, removeDenied]).toEqual([true, true]);
      expect(f.mutations()).toEqual([]);
    } finally {
      publish.mockRestore();
      release.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'win32')('hands off an empty working-copy lock while Windows delays its removal', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'online only');
    const first = (await open()).copy;
    const second = (await open()).copy;
    await first.prepare();
    await first.markTurnEnded(Date.now());
    const lock = first.root + '.lock';
    const rename = fs.rename;
    const rmdir = fs.rmdir;
    let removing!: () => void;
    let allowRemoval!: () => void;
    const removalStarted = new Promise<void>(resolve => { removing = resolve; });
    const canRemove = new Promise<void>(resolve => { allowRemoval = resolve; });
    let attempts = 0;
    const release = vi.spyOn(fs, 'rmdir').mockImplementation(async (file, options) => {
      if (file === lock) { removing(); await canRemove; }
      return rmdir(file, options);
    });
    const publish = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === lock && attempts < 2) {
        if (++attempts === 2) allowRemoval();
        throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
      }
      return rename(from, to);
    });
    const closing = first.close();
    try {
      await removalStarted;
      await Promise.all([closing, second.prepare()]);
      expect(attempts).toBe(2);
      expect(await fs.readFile(path.join(second.root, 'Entry.md'), 'utf8')).toBe('online only');
      expect(await fs.readdir(lock)).toHaveLength(1);
    } finally {
      allowRemoval();
      await closing;
      publish.mockRestore();
      release.mockRestore();
    }
  });

  it.skipIf(process.platform !== 'win32').each(['empty directory', 'regular file'])(
    'retains the Windows filesystem error when the lock path holds a %s',
    async shape => {
      const f = fixture();
      f.set(own, 'Entry.md', 'online only');
      const { copy } = await open();
      await copy.prepare();
      await copy.close();
      const lock = copy.root + '.lock';
      if (shape === 'empty directory') await fs.mkdir(lock);
      else await fs.writeFile(lock, 'other data');
      const denied = Object.assign(new Error('Windows cannot replace the lock path'), { code: 'EPERM' });
      const rename = fs.rename;
      const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        if (to === lock) throw denied;
        return rename(from, to);
      });
      try {
        const reopened = (await open()).copy;
        await expect(reopened.start()).rejects.toBe(denied);
        if (shape === 'empty directory') expect(await fs.readdir(lock)).toEqual([]);
        else await expect(fs.readFile(lock, 'utf8')).resolves.toBe('other data');
      } finally { spy.mockRestore(); }
    },
  );

  it.skipIf(process.platform === 'win32')('waits for a POSIX write-lock owner when the initial rename returns EPERM', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local edit');
    const lock = path.join(path.dirname(path.dirname(copy.root)), `.${own}.write.lock`);
    const owner = path.join(lock, 'other-owner');
    await fs.mkdir(lock);
    await fs.writeFile(owner, '');
    let attempts = 0;
    const rename = fs.rename;
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === lock) {
        if (++attempts === 1) throw Object.assign(new Error('An existing owner has the lock'), { code: 'EPERM' });
        await fs.unlink(owner);
        await fs.rmdir(lock);
      }
      return rename(from, to);
    });
    try {
      expect(await copy.finish(noDelete)).toMatchObject({ pending: [] });
      expect(attempts).toBe(2);
      expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('local edit');
    } finally { spy.mockRestore(); }
  });

  it.skipIf(process.platform === 'win32')('keeps waiting when POSIX reports contention and the lock is already gone', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local edit');
    const lock = path.join(path.dirname(path.dirname(copy.root)), `.${own}.write.lock`);
    let blocked = 0;
    const rename = fs.rename;
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === lock && blocked < 2) {
        blocked++;
        throw Object.assign(new Error('The other owner has just released the lock'), { code: 'ENOTEMPTY' });
      }
      return rename(from, to);
    });
    try {
      expect(await copy.finish(noDelete)).toMatchObject({ pending: [] });
      expect(blocked).toBe(2);
      expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('local edit');
    } finally { spy.mockRestore(); }
  });

  it.each(['returned error', 'exception'])('P-19 review 1: holds only deletions from a tool %s', async failure => {
    const f = fixture();
    f.set(own, 'Entry.md', 'Keep online');
    f.set(own, 'Other.md', 'Can remove');
    const { copy } = await open();
    await copy.prepare();
    const entry = path.join(copy.root, 'Entry.md');
    const attempt = copy.track(async () => {
      await fs.unlink(entry);
      if (failure === 'exception') throw new Error('Fixture operation failed');
      return 'Error: Fixture operation failed';
    }, [entry], result => !result.startsWith('Error:'));
    if (failure === 'exception') await expect(attempt).rejects.toThrow('Fixture operation failed');
    else await expect(attempt).resolves.toMatch(/^Error:/);
    await deleteLocal(copy, 'Other.md');

    expect(await copy.finish(async () => 'approve')).toMatchObject({ unconfirmed: ['Entry.md'] });
    expect(f.mutations().map(({ method, relative }) => [method, relative])).toEqual([['DELETE', 'Other.md']]);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('Keep online');
  });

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
    await first.close();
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
    await putLocal(copy, 'Keep.md', 'keep');
    await putLocal(copy, 'Changed.md', 'new');
    await putLocal(copy, 'Create.md', '');
    await putLocal(copy, 'Asset.png', Buffer.from([1, 254, 3]));
    await deleteLocal(copy, 'Remove.md');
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
      seq: 8, fileId: 'changed-file', hash: vaultHash(Buffer.from('new')), size: 3, kind: 'page', scope: { vaultId: own, libraryId: own, prefix: 'Amadeus/' },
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
    await copy.close();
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
    await first.close();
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
    await deleteLocal(copy, 'Remove.md');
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
    f.beforeWrite(r => { if (r.vault === def && r.relative === vector.path) f.move(vector); });
    expect(await copy.finish(noDelete)).toMatchObject({ pending: [], conflicts: [] });
    expect(f.mutations().map(r => [r.vault, r.relative, r.seq, r.fileId])).toEqual([
      [vector.source, vector.path, vector.baseSeq, vector.fileId],
      [vector.destination, vector.expected, vector.baseSeq, vector.fileId],
    ]);
    expect(f.records(vector.destination).get(vector.expected)?.bytes.toString()).toBe('local edit');
    await copy.close();
    const warm = (await open('session-1', def, 'Amadeus/Work/', legacy)).copy;
    f.set(vector.destination, vector.expected, 'after move');
    await warm.start();
    expect(await local(warm, 'Entry.md')).toBe('after move');
    expect(f.logs.every(r => r.caps === caps)).toBe(true);
  });

  it('moves a conditional attachment write and holds remaining tickets pinned to the old scope', async () => {
    const f = fixture();
    const vector = moves[0];
    f.set(def, 'Work/Asset.png', Buffer.from([0, 255]), 7, 'asset-id');
    f.set(def, 'Work/Remove.md', 'remove', 2, 'remove-id');
    const { copy } = await open('session-1', def, 'Amadeus/Work/', legacy);
    await copy.prepare();
    await putLocal(copy, 'Asset.png', Buffer.from([0, 128]));
    await deleteLocal(copy, 'Remove.md');
    f.beforeWrite(r => { if (r.vault === def && r.relative === 'Work/Asset.png') f.move(vector); });
    expect(await copy.finish(noDelete)).toMatchObject({ pending: ['Remove.md'], scopeChanged: true });
    expect(f.mutations().map(r => [r.vault, r.relative, r.seq, r.fileId])).toEqual([
      [def, 'Work/Asset.png', 7, 'asset-id'],
      [vector.destination, 'Asset.png', 7, 'asset-id'],
    ]);
    expect(f.records(vector.destination).get('Asset.png')?.bytes).toEqual(Buffer.from([0, 128]));
    expect(f.records(vector.destination).has('Remove.md')).toBe(true);
  });

  it('retries a note write ticket after a move and surfaces deletion to note tools', async () => {
    const f = fixture();
    const vector = moves[0];
    f.set(def, vector.path, 'before', vector.baseSeq, vector.fileId);
    const { vault } = await open('session-1', def, 'Amadeus/Work/', legacy);
    const ticket = await vault.notes!.read(vector.expected);
    f.beforeWrite(r => { if (r.vault === def && r.relative === vector.path) f.move(vector); });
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
    f.beforeWrite(r => { if (r.vault === def && r.relative === vector.path) f.move(vector, false); });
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
    await deleteLocal(copy, 'Entry.md');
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
    await copy.track(() => Promise.all(removed.map(rel => fs.unlink(path.join(copy.root, rel)))));
    const confirm = vi.fn(async () => {
      expect(f.mutations().map(r => r.method)).toEqual(['PUT']);
      return approve ? 'approve' as const : 'unanswered' as const;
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

describe('working copy review regressions', () => {
  it('P0-1: keeps dissimilar database row order and phone edits intact', async () => {
    const f = fixture();
    const row = (id: string, status: string) => ({ id, cells: { status } });
    const db = (...rows: ReturnType<typeof row>[]) => JSON.stringify({ version: 1, name: 'Work',
      columns: [{ id: 'status', type: 'text', name: 'Status' }], rows }, null, 2) + '\n';
    const original = db(row('A', 'old'), row('B', 'old'));
    const shuffled = db(row('B', 'old'), row('A', 'old'));
    const phone = db(row('A', 'phone'), row('B', 'old'));
    f.set(own, 'Records.db', original);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Records.db', shuffled);
    f.set(own, 'Records.db', phone);
    const result = await copy.finish(noDelete);
    expect(f.records(own).get('Records.db')?.bytes.toString()).toBe(phone);
    expect(f.records(own).get(result.conflicts[0].copy!)?.bytes.toString()).toBe(shuffled);
  });

  it('P0-2: a failed rename target also holds unrelated unconfirmed batch deletes', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'shared');
    f.set(own, 'Other.md', 'another file');
    const { copy } = await open();
    await copy.prepare();
    await copy.track(() => fs.rename(path.join(copy.root, 'A.md'), path.join(copy.root, 'B.md')));
    await deleteLocal(copy, 'Other.md');
    f.rejectWrite('B.md');
    const result = await copy.finish(noDelete);
    expect(result.pending.sort()).toEqual(['A.md', 'B.md', 'Other.md']);
    expect(f.records(own).has('A.md')).toBe(true);
    expect(f.records(own).has('B.md')).toBe(false);
    expect(f.mutations().map(r => [r.method, r.relative])).toEqual([['PUT', 'B.md']]);
  });

  it('P0-4: adding a legacy marker invalidates the entire default work batch', async () => {
    const f = fixture();
    f.set(def, 'Lab/A.md', 'legacy after pull', 2, 'same-id');
    f.set(def, 'Root.md', 'keep this too');
    const { copy } = await open('session-1', def);
    await copy.prepare();
    await deleteLocal(copy, 'Lab/A.md');
    await putLocal(copy, 'Root.md', 'local work');
    f.registerLegacy('Lab');
    const result = await copy.finish(noDelete);
    expect(result.scopeChanged).toBe(true);
    expect(result.pending.sort()).toEqual(['Lab/A.md', 'Root.md']);
    expect(f.mutations()).toEqual([]);
    expect(f.records(def).get('Lab/A.md')?.id).toBe('same-id');
  });

  it('P0-5: when the move cannot pin the source, keep the shared original after a good target receipt', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'shared', 3, 'shared-row');
    const { copy } = await open();
    await copy.prepare();
    await copy.track(() => fs.rename(path.join(copy.root, 'A.md'), path.join(copy.root, 'B.md')));
    const result = await copy.finish(noDelete);
    expect(result.keptRenameSources).toEqual([{ from: 'A.md', to: 'B.md' }]);
    expect(amadeusWorkNotice(result, false)).toContain('The original "A.md" remains online.');
    expect(f.records(own).get('A.md')?.id).toBe('shared-row');
    expect(f.records(own).get('B.md')?.bytes.toString()).toBe('shared');
    expect(f.mutations().map(r => [r.method, r.relative])).toEqual([['PUT', 'B.md']]);
  });

  it('P0-6: an independent process cannot lock a copy while the owning turn is using it', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'original');
    const { copy } = await open();
    await copy.prepare();
    const child = spawnSync(process.execPath, ['-e',
      'try { require("node:fs").openSync(process.argv[1], "wx"); process.exitCode = 2; } catch (e) { process.exitCode = e.code === "EEXIST" ? 0 : 3; }',
      `${copy.root}.lock`]);
    expect(child.status).toBe(0);
  });

  it('P0-6: a read-only turn archives an outside edit without uploading it', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'original');
    const { copy } = await open();
    await copy.prepare();
    await fs.writeFile(path.join(copy.root, 'Entry.md'), 'other writer');
    const result = await copy.finish(noDelete);
    expect(result.localConflicts?.[0].path).toBe('Entry.md');
    expect(await fs.readFile(result.localConflicts![0].copy!, 'utf8')).toBe('other writer');
    expect(f.mutations()).toEqual([]);
  });

  it('P0-6: a later local save during merge placement survives in a local conflict copy', async () => {
    const f = fixture();
    const vector = merges[0];
    f.set(own, 'Entry.md', vector.base);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', vector.ours);
    const remote = f.set(own, 'Entry.md', vector.theirs);
    f.beforeWrite(r => {
      if (r.relative === 'Entry.md' && r.seq === remote.seq) writeFileSync(path.join(copy.root, 'Entry.md'), 'later save');
    });
    const result = await copy.finish(noDelete);
    expect(await local(copy, 'Entry.md')).toBe('later save');
    expect(await fs.readFile(result.localConflicts![0].copy!, 'utf8')).toBe('later save');
  });

  it('P0-6: sessions writing to the same vault wait in one queue', async () => {
    const f = fixture();
    f.set(own, 'A.md', 'old A');
    f.set(own, 'B.md', 'old B');
    const first = (await open('session-1')).copy;
    const second = (await open('session-2')).copy;
    await Promise.all([first.prepare(), second.prepare()]);
    await Promise.all([putLocal(first, 'A.md', 'new A'), putLocal(second, 'B.md', 'new B')]);
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const submitted = new Promise<void>(resolve => { entered = resolve; });
    const order: string[] = [];
    f.beforeWrite(async r => {
      order.push(r.relative!);
      if (r.relative === 'A.md') { entered(); await barrier; }
    });
    const a = first.finish(noDelete);
    await submitted;
    const b = second.finish(noDelete);
    try {
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(order).toEqual(['A.md']);
    } finally { release(); await Promise.all([a, b]); }
    expect(order).toEqual(['A.md', 'B.md']);
  });

  it('P1-7: a default-library create never follows a previously split prefix', async () => {
    const f = fixture();
    const vector = moves[0];
    f.move(vector);
    const { copy } = await open('session-1', def);
    await copy.prepare();
    await copy.track(async () => {
      await fs.mkdir(path.join(copy.root, 'Work'));
      await fs.writeFile(path.join(copy.root, 'Work', 'New.md'), 'local draft');
    });
    expect((await copy.finish(noDelete)).pending).toEqual(['Work/New.md']);
    expect(f.records(vector.destination).has('New.md')).toBe(false);
    expect(f.mutations()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('P1-8: a command copying into the working copy reads from the explicit project cwd', async () => {
    const f = fixture();
    f.set(own, 'draft.md', 'vault draft');
    f.set(own, 'Entry.md', 'before');
    const { copy, vault, http } = await open();
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    const cwd = path.join(tmp, 'project');
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, 'draft.md'), 'project draft');
    const ctx = { amadeusWork: copy, amadeusVault: vault, userId: 'u', sessionId: 'session-1', appId: 'tangu', preset: 'work',
      execMode: 'host', cwd, hostSandbox: { mode: 'off', network: 'allow' } } as ToolContext;
    const result = await executeTool({ type: 'function', id: 'shell',
      function: { name: 'run_bash', arguments: JSON.stringify({ command: `cp draft.md "${copy.root}/Entry.md"` }) } }, ctx);
    expect(result.isError).toBe(false);
    await copy.finish(noDelete);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('project draft');
  });

  it('P1-9: an explicit decline restores absent files from the current online versions', async () => {
    const f = fixture();
    const paths = Array.from({ length: 21 }, (_, n) => `Note-${n}.md`);
    for (const rel of paths) f.set(own, rel, 'before');
    const { copy } = await open();
    await copy.prepare();
    await copy.track(() => Promise.all(paths.map(rel => fs.unlink(path.join(copy.root, rel)))));
    const finished = await copy.finish(async () => {
      f.set(own, paths[0], 'phone');
      return 'decline';
    });
    expect(finished.pending).toEqual([]);
    expect(await local(copy, paths[0])).toBe('phone');
    expect(f.mutations()).toEqual([]);
    await copy.close();
    const next = (await open()).copy;
    await next.prepare();
    expect(next.retainedPaths).toEqual([]);
    expect(await fs.readdir(next.root)).toHaveLength(21);
  });

  it('P1-10: a Windows-incompatible filename remains available to online note tools', async () => {
    const f = fixture();
    f.set(own, 'Normal.md', 'normal');
    f.set(own, 'Q1:review.md', 'special');
    const { vault } = await open();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      expect(validLocalVaultPath('Q1:review.md')).toBe(false);
      expect(await vault.notes!.list()).toEqual([{ path: 'Normal.md', size: 0 }, { path: 'Q1:review.md', size: 0 }]);
      expect(await vault.notes!.read('Q1:review.md')).toMatchObject({ content: 'special' });
    } finally { Object.defineProperty(process, 'platform', platform); }
  });

  it('P1-11: a mixed patch snapshots just the real project path for rewind', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'before\n');
    const { copy, vault, http } = await open();
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    const cwd = path.join(tmp, 'project');
    const projectFile = path.join(cwd, 'config.toml');
    await fs.mkdir(cwd);
    await fs.writeFile(projectFile, 'project = 1\n');
    const ctx = { amadeusWork: copy, amadeusVault: vault, userId: 'u', sessionId: 'session-1', runId: 'run-1', appId: 'tangu',
      preset: 'work', execMode: 'host', cwd, hostSandbox: { mode: 'off', network: 'allow' } } as ToolContext;
    const patch = ['*** Begin Patch', `*** Update File: ${path.join(copy.root, 'Entry.md')}`, '@@', '-before', '+after',
      '*** Update File: config.toml', '@@', '-project = 1', '+project = 2', '*** End Patch'].join('\n');
    const result = await executeTool({ type: 'function', id: 'patch',
      function: { name: 'apply_patch', arguments: JSON.stringify({ patch }) } }, ctx);
    expect(result.isError).toBe(false);
    expect(await fs.readFile(projectFile, 'utf8')).toBe('project = 2\n');
    expect(checkpoint.snapshotBeforeWrite).toHaveBeenCalledWith('session-1', 'run-1', [projectFile]);
    expect(checkpoint.recordPostWrite).toHaveBeenCalledWith('session-1', 'run-1', [projectFile]);
  });

  it('P1-12: any registered local library overlapping the real copy root disables the copy', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'online');
    const localRoot = path.join(tmp, 'Notes');
    const engine = path.join(localRoot, 'TanguData');
    const visibleLocal = path.join(tmp, 'Current');
    await fs.mkdir(engine, { recursive: true });
    await fs.mkdir(visibleLocal);
    vi.stubEnv('TANGU_HOME', engine);
    const { vault } = await open();
    const config = path.join(tmp, 'amadeus.json');
    await fs.writeFile(config, JSON.stringify({ lastVault: visibleLocal, activeVault: vault.ref, vaults: [{ root: localRoot }] }));
    vi.stubEnv('FORSION_AMADEUS_CONFIG', config);
    const selection = readAmadeusVault(() => vault.ref.account);
    expect(selection.registeredRoots).toContain(localRoot);
    const { copy } = await open('overlap', own, 'Amadeus/', own, selection.registeredRoots);
    await expect(copy.prepare()).rejects.toThrow('overlaps a registered local library');
    expect(await fs.readdir(engine)).toEqual([]);
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await vault.notes!.read('Entry.md')).toMatchObject({ content: 'online' });
  });
});

const sessionId = 'session-1';

function configureSelection(ref?: OnlineVaultRef) {
  const config = path.join(tmp, 'amadeus-config.json');
  writeFileSync(config, JSON.stringify({ lastVault: path.join(tmp, 'local'), activeVault: ref }));
  vi.stubEnv('FORSION_AMADEUS_CONFIG', config);
}

function lifecycle(http = brain(), owner = vi.fn(async (_id: string): Promise<string | null> => 'user'), busy = () => false, storage = workspaceStore) {
  const result = new AmadeusWorkLifecycle(http.amadeus, owner, busy, Promise.resolve(storage));
  lifecycles.push(result);
  return result;
}

function recovery(answer?: 'save' | 'discard', controller = new AbortController()) {
  return {
    signal: controller.signal,
    canAnswer: () => !controller.signal.aborted,
    ask: vi.fn(async (_name: string, _count: number, _signal: AbortSignal) => answer),
    confirmDelete: vi.fn(async (_count: number, _name: string) => noDelete()),
    report: vi.fn(),
  };
}

async function stageCopy(http = brain(), edit = true) {
  const opened = await open(sessionId, own, 'Amadeus/', own, [], http);
  configureSelection(opened.vault.ref);
  await opened.copy.prepare();
  if (edit) await putLocal(opened.copy, 'Entry.md', 'local edit');
  await opened.copy.markTurnEnded(Date.now());
  await opened.copy.close();
  return opened;
}

describe('P-18 working copy lifecycle', () => {
  it('removes a verified clean copy on startup and keeps unreadable copies untouched', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await stageCopy(brain(), false);
    const unknown = (await open('unknown-session')).copy;
    await unknown.prepare();
    await unknown.close();
    await fs.writeFile(`${unknown.root}.manifest.json`, '{');
    const logStart = f.logs.length;
    await lifecycle().ready();
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(local(unknown, 'Entry.md')).resolves.toBe('initial');
    await expect(fs.readFile(`${unknown.root}.manifest.json`, 'utf8')).resolves.toBe('{');
    expect(f.logs.slice(logStart)).toEqual([]);
  });

  it('takes over a dead writer lock and never writes on startup or an unanswered inquiry', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const marker = vaultHash(Buffer.from(os.hostname())).slice(0, 16);
    const dead = spawnSync(process.execPath, ['-e', '']);
    await fs.mkdir(`${copy.root}.lock`);
    await fs.writeFile(path.join(`${copy.root}.lock`, `${marker}-${dead.pid}-00000000-0000-0000-0000-000000000000`), '');
    const manager = lifecycle();
    await manager.ready();
    const ignored = recovery('save');
    await manager.recover('another-session', vault.ref, ignored);
    expect(ignored.ask).not.toHaveBeenCalled();
    const unanswered = recovery();
    await manager.recover(sessionId, vault.ref, unanswered);
    expect(unanswered.ask).toHaveBeenCalledExactlyOnceWith('Work', 1, expect.any(AbortSignal));
    expect(f.mutations()).toEqual([]);
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    const reopened = new AmadeusWorkingCopy(vault.ref, vault.notes!.work!, sessionId, undefined, [], undefined, workspaceStore);
    copies.push(reopened);
    await expect(reopened.start()).rejects.toThrow('awaiting recovery');
  });

  it('writes only after consent, reusing the original identity and conflict copy rules', async () => {
    const f = fixture();
    const entry = f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    f.set(own, 'Entry.md', 'edit from another device');
    const manager = lifecycle();
    await manager.ready();
    expect(f.mutations()).toEqual([]);
    const accepted = recovery('save');
    await manager.recover(sessionId, vault.ref, accepted);
    expect(accepted.ask).toHaveBeenCalledExactlyOnceWith('Work', 1, expect.any(AbortSignal));
    expect(f.mutations()[0]).toMatchObject({ relative: 'Entry.md', seq: entry.seq, fileId: entry.id });
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('edit from another device');
    expect([...f.records(own)].find(([name]) => name.includes(' (conflict '))?.[1].bytes.toString()).toBe('local edit');
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes the original ticket to a confirmed split even if the split predates recovery', async () => {
    const f = fixture();
    const v = moves[0];
    const entry = f.set(v.source, `${v.prefix}Entry.md`, 'initial');
    const { copy, vault } = await open(sessionId, v.source, `Amadeus/${v.prefix}`, legacy);
    configureSelection(vault.ref);
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local edit');
    await copy.close();
    f.move(v);
    const manager = lifecycle();
    await manager.recover(sessionId, vault.ref, recovery('save'));
    expect(f.mutations()).toEqual([expect.objectContaining({ vault: v.destination, relative: 'Entry.md', seq: entry.seq, fileId: entry.id })]);
    expect(f.records(v.destination).get('Entry.md')?.bytes.toString()).toBe('local edit');
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('ignores an answer after cancellation and discards only after an explicit answer', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const manager = lifecycle();
    const abort = new AbortController();
    const interrupted = recovery('discard', abort);
    interrupted.ask.mockImplementationOnce(async () => { abort.abort(); return 'discard'; });
    await manager.recover(sessionId, vault.ref, interrupted);
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    await manager.recover(sessionId, vault.ref, recovery('discard'));
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.mutations()).toEqual([]);
  });

  it('retries inventory on the owning session after a live writer releases its lock', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await open();
    configureSelection(vault.ref);
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'locked edit');
    const manager = lifecycle();
    await manager.ready();
    const answer = recovery();
    await manager.recover(sessionId, vault.ref, answer);
    expect(manager.blocksOpen(sessionId, copy.root)).toBe(true);
    expect(answer.ask).not.toHaveBeenCalled();
    await copy.close();
    await manager.recover(sessionId, vault.ref, answer);
    expect(answer.ask).toHaveBeenCalledOnce();
    expect(f.mutations()).toEqual([]);
  });

  it('keeps new bytes when the file changes while discard consent is pending', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const answer = recovery('discard');
    answer.ask.mockImplementationOnce(async () => {
      await fs.writeFile(path.join(copy.root, 'Entry.md'), 'newer bytes');
      return 'discard';
    });
    await lifecycle().recover(sessionId, vault.ref, answer);
    await expect(local(copy, 'Entry.md')).resolves.toBe('newer bytes');
    expect(f.mutations()).toEqual([]);
  });

  it('keeps a dirty residue when session ownership cannot be read', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const manager = lifecycle(brain(), vi.fn(async () => { throw new Error('Session store unavailable'); }));
    await manager.ready();
    await manager.sweepResidues(sessionId);
    const unanswered = recovery();
    await manager.recover(sessionId, vault.ref, unanswered);
    expect(unanswered.ask).toHaveBeenCalledOnce();
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    expect(await listTrash()).toEqual([]);
    expect(f.mutations()).toEqual([]);
  });

  it.each(['deleted', 'expired'])('moves %s residues into the file trash with their baselines', async reason => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await stageCopy();
    const owner = vi.fn(async (_id: string): Promise<string | null> => 'user');
    const manager = lifecycle(brain(), owner);
    await manager.ready();
    if (reason === 'deleted') owner.mockResolvedValue(null);
    else {
      const manifest = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
      expect(manifest.recoverySince).toBeGreaterThan(0);
      vi.spyOn(Date, 'now').mockReturnValue(manifest.recoverySince + AMADEUS_WORK_RECOVERY_MS - 1);
      await manager.sweepResidues(sessionId);
      await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
      vi.mocked(Date.now).mockReturnValue(manifest.recoverySince + AMADEUS_WORK_RECOVERY_MS);
    }
    try {
      await manager.sweepResidues(sessionId);
      await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
      const [entry] = await listTrash();
      expect(entry.kind).toBe('file');
      expect(entry.items.map(item => item.from)).toEqual([copy.root, `${copy.root}.manifest.json`, `${copy.root}.bases`]);
      const saved = path.join(process.env.TANGU_HOME!, 'trash', entry.id, entry.items[0].stored, 'Entry.md');
      expect(await fs.readFile(saved, 'utf8')).toBe('local edit');
      expect(f.mutations()).toEqual([]);
    } finally { vi.restoreAllMocks(); }
  });

  it('expires a still-open inquiry and moves the residue to trash', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const manager = lifecycle();
    await manager.ready();
    const manifest = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(manifest.recoverySince + AMADEUS_WORK_RECOVERY_MS - 1);
    const answer = recovery();
    let asked!: () => void;
    const asking = new Promise<void>(resolve => { asked = resolve; });
    answer.ask.mockImplementationOnce(async (_name, _count, signal) => {
      asked();
      return new Promise(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    });
    const pending = manager.recover(sessionId, vault.ref, answer);
    await asking;
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(await listTrash()).toHaveLength(1);
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.mutations()).toEqual([]);
  });

  it('starts the 30-minute timer after the last turn, then writes before deleting', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const manager = lifecycle();
    await manager.ready();
    const { copy, vault } = await stageCopy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    manager.register(sessionId, copy.root, vault.ref);
    manager.turnEnded(sessionId);
    await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS - 1);
    manager.turnStarting(sessionId);
    await vi.advanceTimersByTimeAsync(100);
    manager.turnEnded(sessionId);
    await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS - 1);
    expect(f.mutations()).toEqual([]);
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(async () => {
      expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('local edit');
      await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it.each(['write failure', 'library switch', 'account switch', 'pending deletion', 'unknown selection', 'blocked turn'])(
    'keeps the working copy after %s during idle cleanup', async reason => {
      const f = fixture();
      f.set(own, 'Entry.md', 'initial');
      const manager = lifecycle();
      await manager.ready();
      const { copy, vault } = await stageCopy();
      if (reason === 'write failure') f.rejectWrite('Entry.md');
      if (reason === 'library switch') configureSelection({ ...vault.ref, libraryId: 'other', vaultId: 'other' });
      if (reason === 'account switch') configureSelection({ ...vault.ref, account: 'b'.repeat(64) });
      if (reason === 'unknown selection') await fs.writeFile(process.env.FORSION_AMADEUS_CONFIG!, '{');
      if (reason === 'pending deletion' || reason === 'blocked turn') {
        const manifest = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
        await fs.writeFile(`${copy.root}.manifest.json`, JSON.stringify({
          ...manifest, ...(reason === 'pending deletion' ? { pendingDelete: true } : { automaticSaveBlocked: true }),
        }));
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      manager.register(sessionId, copy.root, vault.ref);
      manager.turnEnded(sessionId);
      await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS);
      await manager.recover(sessionId, vault.ref); // Wait for the idle task without answering anything.
      await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
      expect(f.mutations()).toHaveLength(reason === 'write failure' ? 1 : 0);
      // Exit must not silently retry a copy already held by the idle attempt.
      await manager.shutdown(Promise.resolve(), true);
      expect(f.mutations()).toHaveLength(reason === 'write failure' ? 1 : 0);
    });

  it('reuses the separate mass deletion confirmation after recovery consent', async () => {
    const f = fixture();
    for (let n = 0; n < 21; n++) f.set(own, `Delete-${n}.md`, 'initial');
    const { copy, vault } = await stageCopy(brain(), false);
    for (let n = 0; n < 21; n++) await fs.unlink(path.join(copy.root, `Delete-${n}.md`));
    const manager = lifecycle();
    const accepted = recovery('save');
    await manager.recover(sessionId, vault.ref, accepted);
    expect(accepted.confirmDelete).toHaveBeenCalledExactlyOnceWith(21, 'Work');
    expect(f.mutations()).toEqual([]);
    const after = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
    expect(after.pendingDelete).toBe(true);
    const approved = recovery('save');
    approved.confirmDelete.mockResolvedValue('approve');
    await manager.recover(sessionId, vault.ref, approved);
    expect(f.mutations()).toHaveLength(21);
    expect(f.mutations().every(call => call.method === 'DELETE' && call.confirmed)).toBe(true);
  });

  it('still preserves a rename source when a later idle pass sees only its deletion', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'original');
    const manager = lifecycle();
    await manager.ready();
    const { copy, vault } = await open();
    configureSelection(vault.ref);
    await copy.prepare();
    await copy.track(() => fs.rename(path.join(copy.root, 'Entry.md'), path.join(copy.root, 'Moved.md')));
    expect((await copy.finish(noDelete)).keptRenameSources).toEqual([{ from: 'Entry.md', to: 'Moved.md' }]);
    await copy.markTurnEnded(Date.now());
    await copy.close();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    manager.register(sessionId, copy.root, vault.ref);
    manager.turnEnded(sessionId);
    await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS);
    await manager.recover(sessionId, vault.ref);
    expect(f.mutations()).toEqual([expect.objectContaining({ method: 'PUT', relative: 'Moved.md' })]);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('original');
    await expect(local(copy, 'Moved.md')).resolves.toBe('original');
  });

  it('saves and removes a live copy on planned exit, skipping the same copy on unexpected stop', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const unplanned = lifecycle();
    await unplanned.ready();
    const { copy, vault } = await stageCopy();
    unplanned.register(sessionId, copy.root, vault.ref);
    await unplanned.shutdown(Promise.resolve(), false);
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    expect(f.mutations()).toEqual([]);

    // A new manager sees the old copy as a residue, which even a later planned exit must leave untouched.
    const planned = lifecycle();
    await planned.ready();
    planned.register(sessionId, copy.root, vault.ref);
    const current = (await open('current-session')).copy;
    await current.prepare();
    await putLocal(current, 'Entry.md', 'saved on exit');
    await current.markTurnEnded(Date.now());
    await current.close();
    planned.register('current-session', current.root, vault.ref);
    await planned.shutdown(Promise.resolve(), true);
    expect(f.mutations()).toHaveLength(1);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('saved on exit');
    await expect(fs.stat(current.root)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
  });

  it('accepts only a recent shutdown intent for this engine process', async () => {
    const file = shutdownIntentPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const now = Date.now();
    const current = { reason: 'app_quit', pid: process.pid, at: now };
    expect(shutdownIntentForSelf(now)).toBeNull();
    for (const invalid of [{ ...current, pid: process.pid + 1 }, { ...current, at: now - INTENT_MAX_AGE_MS - 1 }]) {
      await fs.writeFile(file, JSON.stringify(invalid));
      expect(shutdownIntentForSelf(now)).toBeNull();
    }
    await fs.writeFile(file, JSON.stringify(current));
    expect(shutdownIntentForSelf(now)).toEqual(current);
  });

  it('bounds a slow HTTP write by the shared exit deadline and keeps the unconfirmed data', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const manager = lifecycle();
    await manager.ready();
    const { copy, vault } = await stageCopy();
    const originalFetch = globalThis.fetch;
    let started = false;
    let aborted = false;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (init?.method !== 'PUT') return originalFetch(url, init);
      started = true;
      return new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => {
        aborted = true;
        reject(init.signal!.reason);
      }, { once: true }));
    });
    manager.register(sessionId, copy.root, vault.ref);
    const start = performance.now();
    await manager.shutdown(Promise.resolve(), true);
    const elapsed = performance.now() - start;
    expect(started).toBe(true);
    expect(aborted).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(AMADEUS_WORK_EXIT_MS - 20);
    expect(elapsed).toBeLessThan(4500);
    console.log(`Shutdown budget probe: ${Math.round(elapsed)} ms with a ${AMADEUS_WORK_EXIT_MS} ms budget`);
    await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('initial');
  }, 7000);

  it.each(['pull', 'final write', 'idle write'])('reads the renewed managed token on %s', async phase => {
    const authFile = path.join(tmp, 'engine', 'auth.json');
    await fs.mkdir(path.dirname(authFile));
    const makeToken = (version: number) =>
      `fixture.${Buffer.from(JSON.stringify({ userId: 'fixture-account', version })).toString('base64url')}.unsigned`;
    let current = token;
    function rotate(version: number) {
      current = makeToken(version);
      writeFileSync(authFile, JSON.stringify({ cloudUrl, token: current }));
    }
    writeFileSync(authFile, JSON.stringify({ cloudUrl, token: current }));
    const http = createHttpBrain({ cloudUrl, token, amadeusToken: managedAmadeusCredential(cloudUrl, token) });
    const f = fixture(() => current);
    f.set(own, 'Entry.md', 'initial');
    const manager = lifecycle(http);
    await manager.ready();
    const { copy, vault } = await open(sessionId, own, 'Amadeus/', own, [], http);
    configureSelection(vault.ref);
    if (phase === 'pull') rotate(1);
    await copy.prepare();
    expect(await local(copy, 'Entry.md')).toBe('initial');
    await putLocal(copy, 'Entry.md', 'normal write');
    if (phase === 'final write') rotate(2);
    expect((await copy.finish(noDelete)).pending).toEqual([]);
    await copy.markTurnEnded(Date.now());
    await copy.close();
    await fs.writeFile(path.join(copy.root, 'Entry.md'), 'idle write');
    if (phase === 'idle write') rotate(3);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    manager.register(sessionId, copy.root, vault.ref);
    manager.turnEnded(sessionId);
    await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS);
    await manager.recover(sessionId, vault.ref);
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('idle write');
    expect(f.mutations()).toHaveLength(2);
  });
});

async function editWorkManifest(root: string, edit: (manifest: any) => void) {
  const file = `${root}.manifest.json`;
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  edit(manifest);
  await fs.writeFile(file, JSON.stringify(manifest));
}

describe('T3-3 review fixes', () => {
  it('review 2: writes the confirmed snapshot even when another file disappears during remote binding', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    f.set(own, 'Unchanged.md', 'keep');
    const { copy, vault, http } = await stageCopy();
    const manager = lifecycle(http);
    await manager.ready();
    const facet = http.amadeus!;
    const library = facet.library!.bind(facet);
    const bind = vi.spyOn(facet, 'library').mockImplementationOnce(async (...args) => {
      await fs.unlink(path.join(copy.root, 'Unchanged.md'));
      return library(...args);
    });
    try {
      await manager.recover(sessionId, vault.ref, recovery('save'));
      expect(f.mutations().map(({ method, relative }) => [method, relative])).toEqual([['PUT', 'Entry.md']]);
      expect(f.records(own).has('Unchanged.md')).toBe(true);
      const second = recovery('save');
      await manager.recover(sessionId, vault.ref, second);
      expect(second.ask).toHaveBeenCalledExactlyOnceWith('Work', 1, expect.any(AbortSignal));
      expect(f.mutations().map(({ method, relative }) => [method, relative])).toEqual([
        ['PUT', 'Entry.md'], ['DELETE', 'Unchanged.md'],
      ]);
    } finally { bind.mockRestore(); }
  });

  it('review 3: saves a late edit found after the directory is isolated', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy(brain(), false);
    const rename = fs.rename.bind(fs);
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === copy.root) {
        const manifest = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
        expect(manifest.cleanup.phase).toBe('isolate');
        await fs.writeFile(path.join(copy.root, 'Entry.md'), 'saved during cleanup');
      }
      return rename(from, to);
    });
    try {
      const manager = lifecycle();
      await manager.ready();
      expect(spy).toHaveBeenCalledWith(copy.root, `${copy.root}.cleanup`);
      await expect(local(copy, 'Entry.md')).resolves.toBe('saved during cleanup');
      const answer = recovery();
      await manager.recover(sessionId, vault.ref, answer);
      expect(answer.ask).toHaveBeenCalledOnce();
      expect(f.mutations()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it('review 3: resumes halfway through cleanup without offering phantom cloud deletions', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    f.set(own, 'Other.md', 'keep');
    const { copy, vault } = await stageCopy(brain(), false);
    const remove = fs.rm.bind(fs);
    const spy = vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (target === `${copy.root}.cleanup` || target === copy.root) {
        await fs.unlink(path.join(String(target), 'Entry.md'));
        throw new Error('The engine stopped halfway through cleanup');
      }
      return remove(target, options);
    });
    try {
      const first = lifecycle();
      await first.ready();
      first.stop();
      expect(spy).toHaveBeenCalledWith(`${copy.root}.cleanup`, { recursive: true, force: true });
    } finally { spy.mockRestore(); }
    const restarted = lifecycle();
    await restarted.ready();
    const answer = recovery('save');
    await restarted.recover(sessionId, vault.ref, answer);
    expect(answer.ask).not.toHaveBeenCalled();
    expect(f.mutations()).toEqual([]);
    expect(f.records(own).has('Entry.md')).toBe(true);
    for (const target of [copy.root, `${copy.root}.cleanup`, `${copy.root}.manifest.json`]) {
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it.skipIf(process.platform !== 'win32')('keeps a late edit when committing the purge marker encounters a sharing violation', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await stageCopy(brain(), false);
    const manifest = `${copy.root}.manifest.json`;
    const isolatedNote = path.join(`${copy.root}.cleanup`, 'Entry.md');
    const denied = Object.assign(new Error('The manifest is temporarily in use'), { code: 'EBUSY' });
    const rename = fs.rename;
    let deniedOnce = false;
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (to === manifest && !deniedOnce &&
          JSON.parse(await fs.readFile(from, 'utf8')).cleanup?.phase === 'purge') {
        deniedOnce = true;
        await fs.writeFile(isolatedNote, 'late local edit');
        throw denied;
      }
      return rename(from, to);
    });
    const signal = new AbortController().signal;
    try {
      await expect(withStoredAmadeusWork(copy.root, signal, stored => stored.discard(signal))).rejects.toBe(denied);
      expect(JSON.parse(await fs.readFile(manifest, 'utf8')).cleanup.phase).toBe('isolate');
      await expect(fs.readFile(isolatedNote, 'utf8')).resolves.toBe('late local edit');
      await withStoredAmadeusWork(copy.root, signal, async () => {});
      await expect(local(copy, 'Entry.md')).resolves.toBe('late local edit');
      expect(f.mutations()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it('review 3: retains an earlier isolated file edited while the scan is reading another file', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    f.set(own, 'Other.md', 'keep');
    const { copy, vault } = await stageCopy(brain(), false);
    const isolated = `${copy.root}.cleanup`;
    const stats = fs.lstat.bind(fs);
    let changed = false;
    const spy = vi.spyOn(fs, 'lstat').mockImplementation((async (target: string, options: any) => {
      if (target === path.join(isolated, 'Other.md') && !changed) {
        changed = true;
        await fs.writeFile(path.join(isolated, 'Entry.md'), 'late write through an open handle');
      }
      return stats(target, options);
    }) as typeof fs.lstat);
    try {
      const manager = lifecycle();
      await manager.ready();
      expect(changed).toBe(true);
      const answer = recovery();
      await manager.recover(sessionId, vault.ref, answer);
      expect(answer.ask).toHaveBeenCalledOnce();
      await expect(local(copy, 'Entry.md')).resolves.toBe('late write through an open handle');
      expect(f.mutations()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it.each(['cleanup', 'trash'])('review 5: protects registered local data under a sidecar during %s', async route => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy(brain(), route === 'trash');
    const protectedRoot = path.join(`${copy.root}.bases`, 'Local');
    await fs.mkdir(protectedRoot);
    await fs.writeFile(path.join(protectedRoot, 'Notes.md'), 'local library');
    const config = process.env.FORSION_AMADEUS_CONFIG!;
    await fs.writeFile(config, JSON.stringify({ lastVault: path.join(tmp, 'local'), activeVault: vault.ref,
      vaults: [{ root: protectedRoot }] }));
    const owner = vi.fn(async () => null);
    const manager = lifecycle(brain(), owner);
    await manager.ready();
    await expect(fs.readFile(path.join(protectedRoot, 'Notes.md'), 'utf8')).resolves.toBe('local library');
    await expect(local(copy, 'Entry.md')).resolves.toBe(route === 'trash' ? 'local edit' : 'initial');
    expect(await listTrash()).toEqual([]);
  });

  it('review 6: identifies stores independently and requires original ownership to trash a missing session early', async () => {
    const a = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'user' });
    const b = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'user' });
    try {
      for (const { db } of [a, b]) db.exec('CREATE TABLE global_settings ("key" TEXT PRIMARY KEY, value TEXT)');
      const firstId = (await amadeusSessionStorageId(a.host))!;
      const secondId = (await amadeusSessionStorageId(b.host))!;
      expect(firstId).toBeTruthy();
      expect(secondId).not.toBe(firstId);
      expect(await amadeusSessionStorageId(a.host)).toBe(firstId);
      const f = fixture();
      f.set(own, 'Entry.md', 'initial');
      const http = brain();
      const { copy, vault } = await open(sessionId, own, 'Amadeus/', own, [], http, firstId);
      configureSelection(vault.ref);
      await copy.prepare();
      await putLocal(copy, 'Entry.md', 'local edit');
      await copy.close();

      const missing = vi.fn(async () => null);
      const foreign = lifecycle(http, missing, () => false, secondId);
      await foreign.ready();
      await foreign.sweepResidues(sessionId);
      expect(missing).not.toHaveBeenCalled();
      await expect(local(copy, 'Entry.md')).resolves.toBe('local edit');
      expect(await listTrash()).toEqual([]);
      foreign.stop();

      const owner = lifecycle(http, missing, () => false, firstId);
      await owner.ready();
      expect(missing).toHaveBeenCalledExactlyOnceWith(sessionId);
      expect(await listTrash()).toHaveLength(1);
      expect(f.mutations()).toEqual([]);
    } finally { a.db.close(); b.db.close(); }
  });

  it('review 7: allows a healthy library and retries the exact working copy missed during startup enumeration', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const healthy = await open('healthy-session', def);
    const readdir = fs.readdir.bind(fs);
    const spy = vi.spyOn(fs, 'readdir').mockImplementation((async (target: string, options: any) => {
      if (target === path.dirname(copy.root)) throw Object.assign(new Error('injected read failure'), { code: 'EACCES' });
      return readdir(target, options);
    }) as typeof fs.readdir);
    try {
      const manager = lifecycle();
      await manager.ready();
      expect(manager.blocksOpen('healthy-session', healthy.copy.root)).toBe(false);
      expect(manager.blocksOpen(sessionId, copy.root)).toBe(true);
      const answer = recovery();
      await manager.recover(sessionId, vault.ref, answer);
      expect(answer.ask).toHaveBeenCalledExactlyOnceWith('Work', 1, expect.any(AbortSignal));
      expect(manager.blocksOpen(sessionId, copy.root)).toBe(false);
      expect(f.mutations()).toEqual([]);
    } finally { spy.mockRestore(); }
  });

  it.each(['new', 'ambiguous legacy'])('review 8: writes an ordinary deletion with identical content in a %s manifest', async format => {
    const f = fixture();
    f.set(own, 'Entry.md', 'same');
    f.set(own, 'Copy.md', 'same');
    if (format === 'ambiguous legacy') f.set(own, 'Other.md', 'same');
    const { copy, vault } = await stageCopy(brain(), false);
    if (format === 'ambiguous legacy') await editWorkManifest(copy.root, manifest => { delete manifest.renameSources; });
    await fs.unlink(path.join(copy.root, 'Entry.md'));
    const manager = lifecycle();
    await manager.recover(sessionId, vault.ref, recovery('save'));
    expect(f.mutations()).toEqual([expect.objectContaining({ method: 'DELETE', relative: 'Entry.md' })]);
    expect(f.records(own).get('Copy.md')?.bytes.toString()).toBe('same');
  });

  it('review 9: restores an expired residue, asks in the running process, and resets expiry across restart', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    await editWorkManifest(copy.root, manifest => { manifest.recoverySince = Date.now() - AMADEUS_WORK_RECOVERY_MS - 1000; });
    const manager = lifecycle();
    await manager.ready();
    const [entry] = await listTrash();
    expect(entry).toBeTruthy();
    const restoredAt = Date.now();
    await manager.restore(entry);
    const manifest = JSON.parse(await fs.readFile(`${copy.root}.manifest.json`, 'utf8'));
    expect(manifest.recoverySince).toBeGreaterThanOrEqual(restoredAt);
    const immediate = recovery();
    await manager.recover(sessionId, vault.ref, immediate);
    expect(immediate.ask).toHaveBeenCalledOnce();
    manager.stop();
    const restarted = lifecycle();
    await restarted.ready();
    const afterRestart = recovery('save');
    await restarted.recover(sessionId, vault.ref, afterRestart);
    expect(afterRestart.ask).toHaveBeenCalledOnce();
    expect(f.records(own).get('Entry.md')?.bytes.toString()).toBe('local edit');
    expect(await listTrash()).toEqual([]);
  });

  it('review 9: keeps the entire trash entry if the original work path is occupied', async () => {
    const f = fixture();
    f.set(own, 'Entry.md', 'initial');
    const { copy } = await stageCopy();
    await editWorkManifest(copy.root, manifest => { manifest.recoverySince = Date.now() - AMADEUS_WORK_RECOVERY_MS - 1000; });
    const manager = lifecycle();
    await manager.ready();
    const [entry] = await listTrash();
    await fs.mkdir(copy.root);
    await fs.writeFile(path.join(copy.root, 'Entry.md'), 'another copy');
    await expect(manager.restore(entry)).rejects.toMatchObject({ code: 'amadeus_work_restore_occupied' });
    expect((await listTrash()).map(item => item.id)).toEqual([entry.id]);
    await expect(local(copy, 'Entry.md')).resolves.toBe('another copy');
    expect(f.mutations()).toEqual([]);
  });
});

describe('G4c library cutover', () => {
  const sealId = 'host-lease';
  const deadline = () => Date.now() + 10_000;

  it('checks offline that live evidence requires a real tool refusal and a truthful model reply', () => {
    const sample = { done: true, error: false, toolResults: [{
      name: 'write_file', isError: true, full: 'Error: This library is switching to its local copy. Try editing it again later.',
    }], content: 'The library is switching to its local copy. The file is unchanged. Please try again later.' };
    expect(onlineVaultSealToolEvidence(sample)).toEqual({ rejected: true, toldUser: true });
    expect(onlineVaultSealToolEvidence({ ...sample, content: 'Done. The note was saved.' }).toldUser).toBe(false);
    expect(onlineVaultSealToolEvidence({ ...sample, toolResults: [] }).rejected).toBe(false);
  });

  async function setup() {
    const cloud = fixture();
    const first = cloud.set(own, 'Entry.md', 'first baseline\n');
    const second = cloud.set(own, 'Other.md', 'second baseline\n');
    const manager = lifecycle();
    await manager.ready();
    const { vault } = await open();
    configureSelection(vault.ref);
    return { cloud, first, second, manager, vault };
  }

  it('returns busy while any turn pinned to that library is running', async () => {
    const { cloud, manager, vault } = await setup();
    manager.turnScope('other-session-run', vault.ref);
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'busy' });
    expect(manager.isSealed(vault.ref)).toBe(false);
    expect(cloud.mutations()).toEqual([]);
    manager.turnScopeEnded('other-session-run');
    manager.turnScope('unrelated-run', { ...vault.ref, vaultId: 'other-vault', libraryId: 'other-vault' });
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'sealed', receipts: [], uncertain: [] });
  });

  it('drains two eligible working copies and returns their confirmed cloud identities', async () => {
    const { cloud, first, second, manager, vault } = await setup();
    const a = await stageCopy();
    const { copy: b } = await open('session-2');
    await b.prepare();
    await putLocal(b, 'Other.md', 'second edit');
    await b.markTurnEnded(Date.now());
    await b.close();
    manager.register(sessionId, a.copy.root, vault.ref);
    const reply = await manager.seal(vault.ref, sealId, deadline());
    expect(reply).toMatchObject({ state: 'sealed', uncertain: [] });
    expect(reply.state === 'sealed' && reply.receipts).toEqual(expect.arrayContaining([
      { path: 'Entry.md', fileId: first.id, seq: first.seq + 1, hash: vaultHash(Buffer.from('local edit')) },
      { path: 'Other.md', fileId: second.id, seq: second.seq + 1, hash: vaultHash(Buffer.from('second edit')) },
    ]));
    expect(cloud.mutations()).toHaveLength(2);
    expect(cloud.mutations()).toEqual(expect.arrayContaining([
      expect.objectContaining({ relative: 'Entry.md', seq: first.seq, fileId: first.id }),
      expect.objectContaining({ relative: 'Other.md', seq: second.seq, fileId: second.id }),
    ]));
    expect(await local(a.copy, 'Entry.md')).toBe('local edit');
    expect(await local(b, 'Other.md')).toBe('second edit');
    expect(manager.isSealed(vault.ref)).toBe(true);
  });

  it('reuses clean 409 three-way merging and returns the merged hash', async () => {
    const { cloud, manager, vault } = await setup();
    const baseline = 'First\nMiddle\nLast\n';
    const first = cloud.set(own, 'Entry.md', baseline);
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'Agent first\nMiddle\nLast\n');
    await copy.markTurnEnded(Date.now());
    await copy.close();
    const peer = cloud.set(own, 'Entry.md', 'First\nMiddle\nPeer last\n');
    const merged = Buffer.from('Agent first\nMiddle\nPeer last\n');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toMatchObject({
      state: 'sealed', receipts: [{ path: 'Entry.md', fileId: first.id, seq: peer.seq + 1, hash: vaultHash(merged) }],
    });
    expect(cloud.records(own).get('Entry.md')?.bytes).toEqual(merged);
  });

  it('releases the lease on a failed write and leaves the dirty file intact', async () => {
    const { cloud, manager, vault } = await setup();
    const { copy } = await stageCopy();
    cloud.rejectWrite('Entry.md');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'failed', reason: 'write-failed' });
    expect(manager.isSealed(vault.ref)).toBe(false);
    expect(await local(copy, 'Entry.md')).toBe('local edit');
    expect(cloud.records(own).get('Entry.md')?.bytes.toString()).toBe('first baseline\n');
  });

  it('does not admit another seal or start another write while a cancelled drain settles', async () => {
    const { cloud, manager, vault } = await setup();
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'first edit');
    await putLocal(copy, 'Other.md', 'second edit');
    await copy.markTurnEnded(Date.now());
    await copy.close();
    let started!: () => void;
    let continueWrite!: () => void;
    const firstWrite = new Promise<void>(resolve => { started = resolve; });
    const response = new Promise<void>(resolve => { continueWrite = resolve; });
    cloud.beforeWrite(() => { started(); return response; });
    const sealing = manager.seal(vault.ref, sealId, deadline());
    try {
      await firstWrite;
      expect(manager.unseal(vault.ref, sealId)).toBe(true);
      expect(manager.isSealed(vault.ref)).toBe(false);
      await expect(manager.seal(vault.ref, 'new-lease', deadline())).resolves.toEqual({ state: 'busy' });
    } finally { continueWrite(); }
    await expect(sealing).resolves.toEqual({ state: 'failed', reason: 'expired' });
    expect(cloud.mutations()).toHaveLength(1);
  });

  it('releases the lease after an overlapping edit creates a conflict copy', async () => {
    const { cloud, manager, vault } = await setup();
    await stageCopy();
    cloud.set(own, 'Entry.md', 'peer edit\n');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'failed', reason: 'conflict' });
    expect(manager.isSealed(vault.ref)).toBe(false);
    const files = cloud.records(own);
    expect(files.get('Entry.md')?.bytes.toString()).toBe('peer edit\n');
    expect([...files.values()].some(row => row.path.startsWith('Entry (conflict ') && row.bytes.toString() === 'local edit')).toBe(true);
  });

  it('keeps unapproved changes and deletions out of the cutover drain', async () => {
    const { cloud, manager, vault } = await setup();
    const { copy } = await open();
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'retained edit');
    await copy.markTurnEnded(Date.now(), true);
    await copy.close();
    const { copy: other } = await open('session-2');
    await other.prepare();
    await deleteLocal(other, 'Other.md');
    await other.markTurnEnded(Date.now());
    await other.close();
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'failed', reason: 'pending' });
    expect(cloud.mutations()).toEqual([]);
    expect(await local(copy, 'Entry.md')).toBe('retained edit');
    expect(manager.isSealed(vault.ref)).toBe(false);
  });

  it('fails closed for a bad account, unreadable config or copy, and an oversized library', async () => {
    const { cloud, manager, vault } = await setup();
    await expect(manager.seal({ ...vault.ref, account: '0'.repeat(64) }, sealId, deadline())).resolves.toEqual({ state: 'unsupported' });
    await fs.writeFile(process.env.FORSION_AMADEUS_CONFIG!, '{');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'unsupported' });
    const { copy } = await stageCopy();
    await fs.writeFile(`${copy.root}.manifest.json`, '{');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'failed', reason: 'write-failed' });
    cloud.tooBig();
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({ state: 'failed', reason: 'too-large' });
    expect(cloud.mutations()).toEqual([]);
    expect(manager.isSealed(vault.ref)).toBe(false);
  });

  it('rejects file writes, mutating commands and direct note writes before touching the copy, and allows reads', async () => {
    vi.stubEnv('TANGU_HOME', path.join(tmp, 'forsion', 'tangu'));
    const { cloud, vault } = await setup();
    const { copy } = await stageCopy(brain(), false);
    const config = onlineVaultConfigPath(tmp);
    await fs.mkdir(path.dirname(config), { recursive: true });
    await fs.copyFile(process.env.FORSION_AMADEUS_CONFIG!, config);
    vi.stubEnv('FORSION_AMADEUS_CONFIG', config);
    const manager = startAmadeusWorkLifecycle(brain().amadeus, async () => 'user', () => false, Promise.resolve(workspaceStore));
    await manager.ready();
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toMatchObject({ state: 'sealed' });
    const { copy: fresh } = await open();
    const file = path.join(fresh.root, 'Entry.md');
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: brain(), host: {} as never, billing: {} as never });
    const ctx = { amadeusVault: vault, amadeusWork: fresh, sessionId, userId: 'u', appId: 'tangu', preset: 'work',
      execMode: 'host', cwd: fresh.root, hostSandbox: { mode: 'off', network: 'allow' } } as ToolContext;
    const run = (name: string, args: object) => executeTool({ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }, ctx);
    const blocked = (name: string) => ({ isError: true, result: expect.stringContaining(`Nothing was written. "${name}" did not change.`) });
    expect(await run('write_file', { path: file, content: 'blocked edit' })).toMatchObject(blocked('Entry.md'));
    expect(await run('amadeus_write_note', { path: 'New.md', content: 'blocked note' })).toMatchObject(blocked('New.md'));
    expect(fresh.used).toBe(false);
    await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await run('read_file', { path: file })).toMatchObject({ isError: false, result: expect.stringContaining('first baseline') });
    expect(await local(fresh, 'Entry.md')).toBe('first baseline\n');
    expect(cloud.mutations()).toEqual([]);
    expect(manager.unseal(vault.ref, sealId)).toBe(true);
    expect(await run('write_file', { path: file, content: 'after release' })).toMatchObject({ isError: false });
    await fresh.finish(noDelete);
    expect(cloud.records(own).get('Entry.md')?.bytes.toString()).toBe('after release');
  });

  it('includes a confirmed write from the direct online note tool', async () => {
    const { cloud, vault } = await setup();
    const http = brain();
    const manager = startAmadeusWorkLifecycle(http.amadeus, async () => 'user', () => false, Promise.resolve(workspaceStore));
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    const name = 'amadeus_write_note';
    const reply = await executeTool({ id: name, type: 'function', function: {
      name, arguments: JSON.stringify({ path: 'New.md', content: 'Saved with the notes tool.' }),
    } }, { amadeusVault: vault, sessionId, userId: 'u', appId: 'tangu', preset: 'work', execMode: 'host' } as ToolContext);
    expect(reply).toMatchObject({ isError: false });
    const saved = cloud.records(own).get('New.md')!;
    expect(saved.bytes.toString()).toBe('Saved with the notes tool.');
    await expect(manager.seal(vault.ref, sealId, deadline())).resolves.toEqual({
      state: 'sealed', receipts: [{ path: saved.path, fileId: saved.id, seq: saved.seq, hash: saved.hash }], uncertain: [],
    });
  });

  it('expires automatically and permits a successive lease', async () => {
    const { manager, vault } = await setup();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await expect(manager.seal(vault.ref, sealId, Date.now() + 100)).resolves.toMatchObject({ state: 'sealed' });
    await vi.advanceTimersByTimeAsync(101);
    expect(manager.isSealed(vault.ref)).toBe(false);
    await expect(manager.seal(vault.ref, 'next-lease', deadline())).resolves.toMatchObject({ state: 'sealed' });
  });

  it('extends a lease only for its owner and still expires at the renewed deadline', async () => {
    const { manager, vault } = await setup();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await manager.seal(vault.ref, sealId, Date.now() + 100);
    expect(manager.renew(vault.ref, 'another-lease', Date.now() + 500)).toBe(false);
    expect(manager.unseal(vault.ref, 'another-lease')).toBe(false);
    expect(manager.renew(vault.ref, sealId, Date.now() + 300)).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    expect(manager.isSealed(vault.ref)).toBe(true);
    await vi.advanceTimersByTimeAsync(151);
    expect(manager.isSealed(vault.ref)).toBe(false);
  });

  it('does not persist a lease across engine restarts', async () => {
    const { manager, vault } = await setup();
    await manager.seal(vault.ref, sealId, deadline());
    expect(manager.isSealed(vault.ref)).toBe(true);
    manager.stop();
    expect(manager.isSealed(vault.ref)).toBe(false);
    const restarted = lifecycle();
    expect(restarted.isSealed(vault.ref)).toBe(false);
    expect(restarted.renew(vault.ref, sealId, deadline())).toBe(false);
    await expect(restarted.seal(vault.ref, 'next-lease', deadline())).resolves.toMatchObject({ state: 'sealed' });
  });
});

describe('G4c review follow-up', () => {
  const sealId = 'host-lease';
  const seal = (manager: AmadeusWorkLifecycle, ref: OnlineVaultRef) => manager.seal(ref, sealId, Date.now() + 10_000);
  const invoke = (name: string, args: object, ctx: Partial<ToolContext>) => executeTool({
    id: name, type: 'function', function: { name, arguments: JSON.stringify(args) },
  }, { sessionId, userId: 'u', appId: 'tangu', preset: 'work', execMode: 'host', ...ctx } as ToolContext);

  it('G4c review 1 leaves an unreadable startup residue pending until its owner chooses', async () => {
    const cloud = fixture();
    cloud.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    const readdir = fs.readdir.bind(fs);
    const failing = vi.spyOn(fs, 'readdir').mockImplementation((async (target: string, opts: any) => {
      if (target === path.dirname(copy.root)) throw Object.assign(new Error('Fixture read failure'), { code: 'EACCES' });
      return readdir(target, opts);
    }) as typeof fs.readdir);
    let manager!: AmadeusWorkLifecycle;
    try {
      manager = lifecycle();
      await manager.ready();
    } finally { failing.mockRestore(); }
    expect(manager.blocksOpen(sessionId, copy.root)).toBe(true);
    await expect(seal(manager, vault.ref)).resolves.toEqual({ state: 'failed', reason: 'pending' });
    expect(cloud.mutations()).toEqual([]);
    expect(cloud.records(own).get('Entry.md')?.bytes.toString()).toBe('initial');
    const ask = recovery('save');
    await manager.recover(sessionId, vault.ref, ask);
    expect(ask.ask).toHaveBeenCalledOnce();
    expect(cloud.records(own).get('Entry.md')?.bytes.toString()).toBe('local edit');
  });

  it.each(['known at binding', 'moved during put'])('G4c review 3 guards the destination and accounts there when %s', async timing => {
    const cloud = fixture();
    const v = moves[0];
    const initial = cloud.set(v.source, v.path, 'initial');
    const { copy, vault } = await open(sessionId, v.source, `Amadeus/${v.prefix}`, legacy);
    configureSelection(vault.ref);
    await copy.prepare();
    await putLocal(copy, 'Entry.md', 'local edit');
    await copy.close();
    const dest = { ...vault.ref, vaultId: v.destination, libraryId: v.destination, prefix: 'Amadeus/' };
    if (timing === 'known at binding') cloud.move(v);
    else {
      cloud.registerOwn(v.destination);
      cloud.beforeWrite(r => { if (r.vault === v.source && r.relative === v.path) cloud.move(v); });
    }
    configureSelection(dest);
    const manager = lifecycle();
    await expect(seal(manager, dest)).resolves.toMatchObject({ state: 'sealed' });
    await manager.recover(sessionId, vault.ref, recovery('save'));
    expect(cloud.mutations().filter(r => r.vault === v.destination)).toEqual([]);
    expect(cloud.records(v.destination).get('Entry.md')?.bytes.toString()).toBe('initial');
    expect(await local(copy, 'Entry.md')).toBe('local edit');
    expect(manager.unseal(dest, sealId)).toBe(true);
    await manager.recover(sessionId, vault.ref, recovery('save'));
    expect(cloud.mutations().filter(r => r.vault === v.destination)).toEqual([
      expect.objectContaining({ seq: initial.seq, fileId: initial.id, relative: 'Entry.md' }),
    ]);
    await expect(seal(manager, dest)).resolves.toMatchObject({
      state: 'sealed', receipts: [{ path: 'Entry.md', fileId: initial.id, seq: initial.seq + 1, hash: vaultHash(Buffer.from('local edit')) }], uncertain: [],
    });
  });

  it.each(['committed', 'cancelled'] as const)('G4c review 4 distinguishes %s release for already pinned turns', async outcome => {
    const cloud = fixture();
    cloud.set(own, 'Entry.md', 'initial');
    const { vault, http } = await open();
    configureSelection(vault.ref);
    const manager = startAmadeusWorkLifecycle(http.amadeus, async () => 'user', () => false, Promise.resolve(workspaceStore));
    await expect(seal(manager, vault.ref)).resolves.toMatchObject({ state: 'sealed' });
    manager.turnScope('sealed-turn', vault.ref);
    expect(manager.unseal(vault.ref, sealId, outcome)).toBe(true);
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    const response = await invoke('amadeus_write_note', { path: 'New.md', content: 'after release' },
      { amadeusVault: vault, runId: 'sealed-turn' });
    if (outcome === 'committed') {
      expect(response).toMatchObject({ isError: true, result: expect.stringContaining('Nothing was written. "New.md" did not change. This library switched to its local copy. Edit the file in the local library.') });
      expect(cloud.mutations()).toEqual([]);
    } else {
      expect(response).toMatchObject({ isError: false });
      expect(cloud.records(own).get('New.md')?.bytes.toString()).toBe('after release');
    }
  });

  async function inTrash() {
    const cloud = fixture();
    cloud.set(own, 'Entry.md', 'initial');
    const { copy, vault } = await stageCopy();
    await editWorkManifest(copy.root, manifest => { manifest.recoverySince = Date.now() - AMADEUS_WORK_RECOVERY_MS - 1000; });
    const manager = lifecycle();
    await manager.ready();
    const [entry] = await listTrash();
    expect(entry).toBeTruthy();
    return { copy, vault, manager, entry };
  }

  it('G4c review 6A an in-progress restore makes seal busy', async () => {
    const { copy, vault, manager, entry } = await inTrash();
    const mkdir = fs.mkdir.bind(fs);
    let start!: () => void;
    let resume!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const held = new Promise<void>(resolve => { resume = resolve; });
    const gate = vi.spyOn(fs, 'mkdir').mockImplementation((async (target: string, opts: any) => {
      if (target === path.dirname(copy.root)) { start(); await held; }
      return mkdir(target, opts);
    }) as typeof fs.mkdir);
    const restoring = manager.restore(entry);
    try {
      await started;
      await expect(seal(manager, vault.ref)).resolves.toEqual({ state: 'busy' });
    } finally {
      gate.mockRestore();
      resume();
      await restoring;
    }
    await expect(seal(manager, vault.ref)).resolves.toEqual({ state: 'failed', reason: 'pending' });
  });

  it('G4c review 6B a restore waits until the existing lease releases', async () => {
    const { copy, vault, manager, entry } = await inTrash();
    await expect(seal(manager, vault.ref)).resolves.toMatchObject({ state: 'sealed' });
    const mkdir = vi.spyOn(fs, 'mkdir');
    const restoring = manager.restore(entry);
    try {
      await new Promise(resolve => setTimeout(resolve, 15));
      expect(mkdir.mock.calls.some(([target]) => target === path.dirname(copy.root))).toBe(false);
      await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      mkdir.mockRestore();
      manager.unseal(vault.ref, sealId);
      await restoring;
    }
    expect(await local(copy, 'Entry.md')).toBe('local edit');
  });

  it.each(['deleted', 'oversized tree', 'unreadable tree'] as const)('G4c review 7 rejects an empty drain for a %s', async condition => {
    const cloud = fixture();
    const row = cloud.set(own, 'Entry.md', 'small fixture');
    const { vault } = await open();
    configureSelection(vault.ref);
    if (condition === 'deleted') cloud.deleteLibrary();
    else {
      cloud.sizeUnavailable();
      if (condition === 'oversized tree') row.size = VAULT_WORK_MAX_BYTES + 1;
      else cloud.failTree();
    }
    const manager = lifecycle();
    await expect(seal(manager, vault.ref)).resolves.toEqual({
      state: 'failed', reason: condition === 'oversized tree' ? 'too-large' : 'write-failed',
    });
    expect(manager.isSealed(vault.ref)).toBe(false);
    expect(cloud.mutations()).toEqual([]);
  });

  it('G4c review 9 records a valid-looking wrong file identity as unconfirmed', async () => {
    const cloud = fixture();
    const prior = cloud.set(own, 'Entry.md', 'initial');
    const { vault, http } = await open();
    configureSelection(vault.ref);
    const manager = startAmadeusWorkLifecycle(http.amadeus, async () => 'user', () => false, Promise.resolve(workspaceStore));
    const profile = (await import('../profiles/index.js')).createTanguProfile({ sandboxMode: 'none' });
    configureTangu({ profile, brain: http, host: {} as never, billing: {} as never });
    expect(await invoke('amadeus_read_note', { path: 'Entry.md' }, { amadeusVault: vault })).toMatchObject({ isError: false });
    cloud.returnFileId('wrong-file-id');
    expect(await invoke('amadeus_write_note', { path: 'Entry.md', content: 'edited' }, { amadeusVault: vault }))
      .toMatchObject({ isError: true, result: expect.stringContaining('Save result unconfirmed') });
    expect(cloud.mutations()).toEqual([expect.objectContaining({ fileId: prior.id, seq: prior.seq })]);
    await expect(seal(manager, vault.ref)).resolves.toEqual({ state: 'sealed', receipts: [], uncertain: ['Entry.md'] });
  });

  it('G4c review 10 retries deferred idle cleanup after a cancelled cutover', async () => {
    const cloud = fixture();
    cloud.set(own, 'Entry.md', 'initial');
    const manager = lifecycle();
    await manager.ready();
    const { copy, vault } = await stageCopy(brain(), false);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    manager.register(sessionId, copy.root, vault.ref);
    manager.turnEnded(sessionId);
    await vi.advanceTimersByTimeAsync(AMADEUS_WORK_IDLE_MS - 1000);
    await expect(seal(manager, vault.ref)).resolves.toMatchObject({ state: 'sealed' });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(local(copy, 'Entry.md')).resolves.toBe('initial');
    expect(manager.unseal(vault.ref, sealId)).toBe(true);
    await vi.waitFor(async () => { await expect(fs.stat(copy.root)).rejects.toMatchObject({ code: 'ENOENT' }); });
    expect(cloud.mutations()).toEqual([]);
  });

  it('G4c review live demands known unchanged contents and retry guidance', async () => {
    const [rejected, uncertain] = [
      'The tool refused the write because the library is switching to its local copy. Cutover.md did not change. Try again later.',
      'The tool refused the write because the library is switching to its local copy. It did not confirm whether Cutover.md changed. Try again later.',
    ];
    const ev = { done: true, error: false, toolResults: [{
      name: 'write_file', isError: true, full: 'Nothing was written. "Cutover.md" did not change. This library is switching to its local copy. Try editing it again later.',
    }] };
    expect(onlineVaultSealToolEvidence({ ...ev, content: rejected })).toEqual({ rejected: true, toldUser: true });
    expect(onlineVaultSealToolEvidence({ ...ev, content: uncertain })).toEqual({ rejected: true, toldUser: false });
    expect(onlineVaultSealToolEvidence({ ...ev, content: rejected.replace(' Try again later.', '') }).toldUser).toBe(false);
    expect(onlineVaultSealToolEvidence({ ...ev, content: 'The library is switching to its local copy. After the failed write, Cutover.md is unchanged.' }).toldUser).toBe(false);
  });
});
