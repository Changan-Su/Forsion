import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import { mergeDbFile } from '../contracts/dbRowMerge.js';
import { diff3Merge } from 'node-diff3';
import { conflictCopyName } from '../contracts/agentSyncRules.js';
import { mergeText3With } from '../contracts/contentMerge.js';
import { parseOnlineVaultRef, readAmadeusVault, type OnlineVaultRef } from '../core/amadeusVault.js';
import { tanguHome } from '../core/tanguHome.js';
import {
  isVaultSeq, readVaultText, validVaultFileId, validLocalVaultPath, vaultFileKind, vaultHash, vaultScopeKey,
  VAULT_WORK_MAX_BYTES, VaultWorkHttpError, VaultWorkScopeChangedError, VaultWorkTooLargeError, type VaultWriteGuard, type VaultFileData, type VaultFileTicket, type VaultWorkRemote,
} from '../core/amadeusWorkProtocol.js';

interface Manifest {
  account: string;
  libraryId: string;
  location: string;
  cursor: number;
  pulledAt: number;
  files: Record<string, VaultFileTicket>;
  ref?: OnlineVaultRef;
  lastActiveAt?: number;
  recoverySince?: number;
  pendingDelete?: boolean;
  automaticSaveBlocked?: boolean;
  keptPaths?: string[];
}
export interface WorkResult {
  conflicts: Array<{ path: string; copy?: string }>;
  pending: string[];
  retained: string[];
  localConflicts?: Array<{ path: string; copy?: string }>;
  keptRenameSources?: Array<{ from: string; to: string }>;
  scopeChanged?: boolean;
  deleted?: boolean;
  reverted?: boolean;
}
export type DeleteDecision = 'approve' | 'decline' | 'unanswered';
type ConfirmDelete = (count: number) => Promise<DeleteDecision>;
const vaultWrites = new Map<string, Promise<unknown>>();

const lockHost = vaultHash(Buffer.from(hostname())).slice(0, 16);

async function lockFile(file: string) {
  const staged = await fs.mkdtemp(`${file}.stage-`);
  const owner = `${lockHost}-${process.pid}-${randomUUID()}`;
  const removeOwner = async (name: string) => {
    // Only the caller that unlinks this unique owner may remove the empty
    // directory. A concurrent acquisition installs a nonempty directory.
    await fs.unlink(path.join(file, name));
    await fs.rmdir(file).catch((error: NodeJS.ErrnoException) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error;
    });
  };
  try {
    await fs.writeFile(path.join(staged, owner), '', { flag: 'wx', mode: 0o600 });
    try { await fs.rename(staged, file); }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      const busy = Object.assign(new Error('The Amadeus working copy lock is in use'), { code: 'EEXIST' });
      if (!(await statIfPresent(file))?.isDirectory()) throw busy;
      const entries = await fs.readdir(file);
      if (entries.length) {
        const match = entries.length === 1 && entries[0].match(/^([a-f0-9]{16})-([1-9]\d*)-[a-f0-9-]{36}$/);
        if (!match || match[1] !== lockHost) throw busy;
        const pid = Number(match[2]);
        if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) throw busy;
        try { process.kill(pid, 0); throw busy; }
        catch (probe) { if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw busy; }
        await removeOwner(entries[0]).catch((race: NodeJS.ErrnoException) => {
          if (race.code !== 'ENOENT') throw race;
        });
      }
      await fs.rename(staged, file);
    }
    return () => removeOwner(owner);
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}

export const vaultWorkDirectory = () => path.join(tanguHome(), 'vault-work');

export function vaultWorkRoot(ref: Pick<OnlineVaultRef, 'account' | 'vaultId' | 'prefix'>, sessionId: string): string {
  const key = ref.prefix === 'Amadeus/' ? ref.vaultId : `${ref.vaultId}-${vaultHash(Buffer.from(ref.prefix)).slice(0, 8)}`;
  return path.resolve(vaultWorkDirectory(), ref.account.slice(0, 8), key, sessionId);
}

async function statIfPresent(file: string) {
  try { return await fs.lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function checkedPath(root: string, relative: string, createParents = false) {
  if (!validLocalVaultPath(relative)) throw new Error('Invalid Amadeus working copy path');
  let at = root;
  if (!(await statIfPresent(at))?.isDirectory()) throw new Error('The Amadeus working copy directory is unavailable');
  const parts = relative.split('/');
  const leaf = parts.pop()!;
  for (const segment of parts) {
    at = path.join(at, segment);
    const stat = await statIfPresent(at);
    if (!stat) {
      if (!createParents) return;
      await fs.mkdir(at, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    if (!(await fs.lstat(at)).isDirectory()) throw new Error('An Amadeus copy path is not a directory');
  }
  const file = path.join(at, leaf);
  const stat = await statIfPresent(file);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('An Amadeus copy path is not a regular file');
  return file;
}

async function atomicWrite(file: string, bytes: Buffer | string) {
  const temp = path.join(path.dirname(file), `.vault-work-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function readRegular(file: string) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > VAULT_WORK_MAX_BYTES) throw new Error('Invalid working copy file');
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function scan(root: string, signal?: AbortSignal) {
  const files = new Map<string, string>();
  const spellings = new Set<string>();
  let total = 0;
  async function walk(dir: string, prefix = '') {
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('The Amadeus working copy is unavailable');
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
          const hash = createHash('sha256');
          for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
          const final = await fs.lstat(abs);
          if (final.ino !== actual.ino || final.size !== actual.size || final.mtimeMs !== actual.mtimeMs || final.ctimeMs !== actual.ctimeMs) {
            throw new Error('The Amadeus working copy changed while scanning');
          }
          files.set(nfc, hash.digest('hex'));
        } finally { await handle.close(); }
      }
    }
  }
  await walk(root);
  return files;
}

function parseManifest(text: string): Manifest {
  const m = JSON.parse(text);
  if (!m || typeof m.account !== 'string' || !/^[a-f0-9]{64}$/.test(m.account) ||
      typeof m.libraryId !== 'string' || typeof m.location !== 'string' ||
      !isVaultSeq(m.cursor) || !isVaultSeq(m.pulledAt) || !m.files || typeof m.files !== 'object' || Array.isArray(m.files)) {
    throw new Error('Invalid Amadeus working copy manifest');
  }
  const location = JSON.parse(m.location);
  if (!Array.isArray(location) || location.length !== 3 || !validVaultFileId(location[0]) ||
      typeof location[1] !== 'string' || typeof location[2] !== 'string') {
    throw new Error('Invalid Amadeus working copy location');
  }
  if ((m.lastActiveAt !== undefined && !isVaultSeq(m.lastActiveAt)) ||
      (m.recoverySince !== undefined && !isVaultSeq(m.recoverySince)) ||
      (m.pendingDelete !== undefined && typeof m.pendingDelete !== 'boolean') ||
      (m.automaticSaveBlocked !== undefined && typeof m.automaticSaveBlocked !== 'boolean') ||
      (m.keptPaths !== undefined && (!Array.isArray(m.keptPaths) || !m.keptPaths.every((p: unknown) => validLocalVaultPath(p))))) {
    throw new Error('Invalid Amadeus working copy lifecycle state');
  }
  if (m.ref !== undefined) {
    m.ref = parseOnlineVaultRef(m.ref);
    if (!m.ref || m.ref.account !== m.account || m.ref.libraryId !== m.libraryId || !validVaultFileId(m.ref.vaultId)) {
      throw new Error('Invalid Amadeus working copy identity');
    }
  }
  const files: Manifest['files'] = Object.create(null);
  for (const [rel, raw] of Object.entries(m.files)) {
    const f = raw as VaultFileTicket | undefined;
    if (!validLocalVaultPath(rel) || !f || f.kind !== vaultFileKind(rel) || !isVaultSeq(f.seq) || f.seq === 0 ||
        !isVaultSeq(f.size) || !validVaultFileId(f.fileId) || !/^[a-f0-9]{64}$/.test(f.hash) ||
        !f.scope || !validVaultFileId(f.scope.vaultId) || typeof f.scope.libraryId !== 'string' ||
        typeof f.scope.prefix !== 'string') throw new Error('Invalid Amadeus file baseline');
    files[rel] = f;
  }
  return { ...m, files };
}

async function checkWorkPath(root: string): Promise<void> {
  for (const dir of [vaultWorkDirectory(), path.dirname(path.dirname(root)), path.dirname(root)]) {
    const stat = await statIfPresent(dir);
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error('Invalid Amadeus working copy directory');
  }
}

function checkLocalRoots(root: string, account: string, registeredRoots: readonly string[] = []) {
  const registeredNow = process.env.FORSION_AMADEUS_CONFIG
    ? readAmadeusVault(() => account).registeredRoots
    : [];
  if (!registeredNow) throw new Error('The local Amadeus library registry is unavailable.');
  const area = canonicalFuturePath(vaultWorkDirectory());
  const copy = canonicalFuturePath(root);
  if ([...registeredRoots, ...registeredNow].some(local => {
    const real = canonicalFuturePath(local);
    return pathWithin(area, real) || pathWithin(copy, real) || pathWithin(real, copy);
  })) throw new Error('The Amadeus working copy overlaps a registered local library.');
}

export class StoredAmadeusWork {
  readonly sessionId: string;
  readonly manifestFile: string;
  readonly bases: string;
  constructor(readonly root: string, readonly manifest: Manifest) {
    this.sessionId = path.basename(root);
    this.manifestFile = `${root}.manifest.json`;
    this.bases = `${root}.bases`;
    if (manifest.ref && vaultWorkRoot(manifest.ref, this.sessionId) !== root) throw new Error('Invalid Amadeus copy directory');
    if (path.basename(path.dirname(path.dirname(root))) !== manifest.account.slice(0, 8)) throw new Error('Invalid Amadeus copy account');
  }

  save() { return atomicWrite(this.manifestFile, JSON.stringify(this.manifest)); }

  async changes(signal?: AbortSignal) {
    const files = await scan(this.root, signal);
    const paths = [...new Set([...files.keys(), ...Object.keys(this.manifest.files)])]
      .filter(rel => files.get(rel) !== this.manifest.files[rel]?.hash);
    return { files, paths };
  }

  async discard(signal: AbortSignal, allowChanges = false) {
    checkLocalRoots(this.root, this.manifest.account);
    if (!allowChanges && (await this.changes(signal)).paths.length) {
      throw new Error('The Amadeus working copy changed before removal.');
    }
    signal.throwIfAborted();
    await fs.rm(this.root, { recursive: true });
    await fs.rm(this.bases, { recursive: true, force: true });
    await fs.rm(this.manifestFile);
  }
}

/** Acquire the same per-copy lock as a turn, without verifying or refreshing any remote data. */
export async function withStoredAmadeusWork<T>(root: string, signal: AbortSignal, task: (copy: StoredAmadeusWork) => Promise<T>) {
  signal.throwIfAborted();
  await checkWorkPath(root);
  if (!(await statIfPresent(root))?.isDirectory() || !(await statIfPresent(`${root}.manifest.json`))?.isFile()) return;
  const unlock = await lockFile(`${root}.lock`);
  try {
    signal.throwIfAborted();
    const manifest = parseManifest((await readRegular(`${root}.manifest.json`)).toString('utf8'));
    checkLocalRoots(root, manifest.account);
    return await task(new StoredAmadeusWork(root, manifest));
  } finally { await unlock(); }
}

export async function listStoredAmadeusRoots(): Promise<string[]> {
  const area = path.resolve(vaultWorkDirectory());
  if (!(await statIfPresent(area))?.isDirectory()) return [];
  const roots: string[] = [];
  for (const account of await fs.readdir(area, { withFileTypes: true })) {
    if (!account.isDirectory() || !/^[a-f0-9]{8}$/.test(account.name)) continue;
    for (const library of await fs.readdir(path.join(area, account.name), { withFileTypes: true })) {
      if (!library.isDirectory() || !/^[A-Za-z0-9_-]{1,73}$/.test(library.name)) continue;
      const dir = path.join(area, account.name, library.name);
      for (const copy of await fs.readdir(dir, { withFileTypes: true })) {
        if (copy.isDirectory() && validVaultFileId(copy.name)) roots.push(path.join(dir, copy.name));
      }
    }
  }
  return roots;
}

/** A reorder or an identity/schema change cannot be preserved by the shared merge's ordering policy. */
function mergeWorkDb(ours: string, base: string, theirs: string): string | null {
  try {
    const docs = [ours, base, theirs].map(text => JSON.parse(text));
    for (const key of ['rows', 'columns', 'views']) {
      const ids = docs.map(doc => {
        if (key === 'views' && doc[key] === undefined) return undefined;
        if (!Array.isArray(doc[key]) || !doc[key].every((item: unknown) => item && typeof (item as { id?: unknown }).id === 'string')) {
          throw new Error('Invalid database identity');
        }
        return doc[key].map((item: { id: string }) => item.id);
      });
      if (new Set(ids.map(value => JSON.stringify(value))).size !== 1) return null;
    }
    const merged = mergeDbFile(ours, base, theirs, { fieldColumns: true });
    return merged && !merged.conflict ? merged.content : null;
  } catch { return null; }
}

class LocalWorkRace extends Error {}

const cleanupConflict = (error: unknown) => error instanceof VaultWorkHttpError && error.status === 409 &&
  ['CONFLICT', 'EXISTS'].includes(String(error.body.code));

export class AmadeusWorkingCopy {
  readonly root: string;
  readonly #manifestFile: string;
  readonly #bases: string;
  readonly #ref: OnlineVaultRef;
  readonly #remote: VaultWorkRemote;
  readonly #signal?: AbortSignal;
  readonly #checkMaintenanceScope?: () => Promise<void>;
  #manifest?: Manifest;
  #opening?: Promise<void>;
  #ready?: Promise<void>;
  #before?: Map<string, string>;
  #carried = new Set<string>();
  readonly #registeredRoots: readonly string[];
  #unlock?: () => Promise<void>;
  #expected = new Map<string, string>();
  #raced = new Set<string>();
  #tracking = 0;
  #noteSaved = false;

  constructor(ref: OnlineVaultRef, remote: VaultWorkRemote, sessionId: string, signal?: AbortSignal, registeredRoots: readonly string[] = [],
    checkMaintenanceScope?: () => Promise<void>) {
    if (!validVaultFileId(sessionId) || !validVaultFileId(ref.vaultId) ||
        !/^[a-f0-9]{64}$/.test(ref.account)) throw new Error('Invalid Amadeus working copy scope');
    this.root = vaultWorkRoot(ref, sessionId);
    this.#manifestFile = `${this.root}.manifest.json`;
    this.#bases = `${this.root}.bases`;
    this.#ref = ref;
    this.#remote = remote;
    this.#signal = signal;
    this.#registeredRoots = registeredRoots;
    this.#checkMaintenanceScope = checkMaintenanceScope;
  }

  /** Refresh existing copies at the start of each turn. The first download is lazy. */
  start(blocked = false): Promise<void> {
    return this.#opening ??= blocked
      ? Promise.reject(new Error('The Amadeus working copy could not be classified. Its files were kept.'))
      : this.#open();
  }

  prepare(): Promise<void> {
    return this.#ready ??= this.#prepare().catch(error => {
      this.#ready = undefined;
      throw error;
    });
  }

  noteSaved(): void { this.#noteSaved = true; }

  async close(): Promise<void> {
    await Promise.allSettled([this.#opening, this.#ready]);
    const unlock = this.#unlock;
    this.#unlock = undefined;
    await unlock?.();
  }

  async markTurnEnded(at: number, blockAutomaticSave = false): Promise<void> {
    if (!this.#manifest || !this.#unlock) return;
    this.#manifest.lastActiveAt = at;
    this.#manifest.ref ??= this.#ref;
    if (blockAutomaticSave) this.#manifest.automaticSaveBlocked = true;
    await this.#save();
  }

  get used(): boolean { return !!this.#before; }
  get retainedPaths(): string[] { return [...this.#carried].sort(); }

  #checkLocalRoots() { checkLocalRoots(this.root, this.#ref.account, this.#registeredRoots); }

  async #lockCopy() {
    this.#checkLocalRoots();
    await fs.mkdir(path.dirname(this.root), { recursive: true, mode: 0o700 });
    try { this.#unlock = await lockFile(`${this.root}.lock`); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('The Amadeus working copy is already in use');
      throw error;
    }
  }

  async #open() {
    this.#checkLocalRoots();
    await checkWorkPath(this.root);
    const [manifest, root] = await Promise.all([statIfPresent(this.#manifestFile), statIfPresent(this.root)]);
    if (!manifest && !root) return;
    if (!manifest?.isFile() || !root?.isDirectory()) throw new Error('Incomplete Amadeus working copy. Its files were kept.');
    await this.#lockCopy();
    const m = parseManifest((await readRegular(this.#manifestFile)).toString('utf8'));
    if (m.account !== this.#ref.account || m.libraryId !== this.#ref.libraryId ||
        (m.ref && vaultWorkRoot(m.ref, path.basename(this.root)) !== this.root)) throw new Error('Invalid Amadeus working copy identity');
    if (m.recoverySince !== undefined) throw new Error('The Amadeus working copy is awaiting recovery.');
    this.#manifest = m;
    await this.#refresh();
    this.#rememberCarried(await scan(this.root, this.#signal));
  }

  async #prepare() {
    await this.start();
    this.#checkLocalRoots();
    if (!this.#manifest) {
      if (!this.#unlock) await this.#lockCopy();
      if (await statIfPresent(this.#manifestFile) || await statIfPresent(this.root)) throw new Error('The Amadeus working copy already exists');
      await this.#pull();
    } else if (this.#noteSaved) await this.#refresh();
    this.#before = await scan(this.root, this.#signal);
    this.#rememberCarried(this.#before);
    this.#expected = new Map(this.#before);
  }

  #rememberCarried(files: Map<string, string>) {
    for (const rel of new Set([...files.keys(), ...Object.keys(this.#manifest!.files)])) {
      if (files.get(rel) !== this.#manifest!.files[rel]?.hash) this.#carried.add(rel);
    }
  }

  async track<T>(operation: () => Promise<T>, writeTargets?: string[]): Promise<T> {
    if (!this.#before) throw new Error('The Amadeus working copy is unavailable');
    this.#tracking++;
    try {
      const before = await scan(this.root, this.#signal);
      const result = await operation();
      const after = await scan(this.root, this.#signal);
      for (const rel of new Set([...this.#expected.keys(), ...before.keys(), ...after.keys()])) {
        const expected = this.#expected.get(rel);
        const hash = after.get(rel);
        if (before.get(rel) !== expected || (hash !== expected && writeTargets &&
            !writeTargets.some(target => pathWithin(canonicalFuturePath(path.join(this.root, rel)), canonicalFuturePath(target))))) {
          this.#raced.add(rel);
          continue;
        }
        if (hash === undefined) this.#expected.delete(rel);
        else this.#expected.set(rel, hash);
      }
      return result;
    } finally { this.#tracking--; }
  }

  async #queued<T>(write: () => Promise<T>, vaultId = this.#remote.scope.vaultId): Promise<T> {
    const key = path.join(vaultWorkDirectory(), this.#ref.account.slice(0, 8), `.${vaultId}.write.lock`);
    const task = (vaultWrites.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        this.#signal?.throwIfAborted();
        let unlock: () => Promise<void>;
        try { unlock = await lockFile(key); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw error;
          await delay(50, undefined, { signal: this.#signal });
          continue;
        }
        try { return await write(); }
        finally { await unlock(); }
      }
    });
    vaultWrites.set(key, task);
    try { return await task; }
    finally { if (vaultWrites.get(key) === task) vaultWrites.delete(key); }
  }

  async #save() {
    await atomicWrite(this.#manifestFile, JSON.stringify(this.#manifest));
  }

  async #base(file: VaultFileData) {
    if (file.kind === 'binary') return;
    await fs.mkdir(this.#bases, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const target = await checkedPath(this.#bases, file.hash);
    if (!target) throw new Error('The Amadeus merge baseline directory is unavailable');
    if (!(await statIfPresent(target))) await atomicWrite(target, file.bytes);
  }

  #rememberFile(rel: string, { seq, fileId, size, kind, hash, scope }: VaultFileTicket) {
    this.#manifest!.files[rel] = { seq, fileId, size, kind, hash, scope };
  }

  async #setFile(rel: string, file: VaultFileData, expected?: string) {
    await this.#base(file);
    await this.#replaceLocal(rel, expected, file.bytes);
    this.#rememberFile(rel, file);
  }

  async #conflictDir() {
    return fs.mkdtemp(`${this.root}.conflict-`);
  }

  // Create the replacement exclusively. A writer retaining an open descriptor
  // can still finish its save into the displaced inode, which remains on disk.
  async #replaceLocal(rel: string, expected: string | undefined, bytes?: Buffer) {
    const abs = await checkedPath(this.root, rel, bytes !== undefined);
    if (!abs) return;
    if (expected !== undefined) {
      const displaced = path.join(await this.#conflictDir(), path.basename(rel));
      await fs.rename(abs, displaced);
      if (vaultHash(await readRegular(displaced)) !== expected) {
        await fs.link(displaced, abs).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
        if ((await fs.lstat(displaced)).nlink > 1) await fs.unlink(displaced);
        throw new LocalWorkRace('The Amadeus working copy changed while saving');
      }
    }
    if (bytes !== undefined) {
      const dir = await fs.mkdtemp(`${this.root}.replace-`);
      const staged = path.join(dir, 'file');
      try {
        await fs.writeFile(staged, bytes, { flag: 'wx', mode: 0o600 });
        try { await fs.link(staged, abs); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new LocalWorkRace('The Amadeus working copy changed while saving');
          throw error;
        }
      } finally { await fs.rm(dir, { recursive: true, force: true }); }
    }
  }

  async #keepLocalConflict(rel: string, result: WorkResult) {
    let copy: string | undefined;
    const abs = await checkedPath(this.root, rel);
    if (abs && await statIfPresent(abs)) {
      copy = path.join(await this.#conflictDir(), conflictCopyName(path.basename(rel), new Date()));
      await atomicWrite(copy, await readRegular(abs));
    }
    (result.localConflicts ??= []).push({ path: rel, copy });
  }

  #checkSize() {
    if (this.#remote.bytes !== undefined && this.#remote.bytes > VAULT_WORK_MAX_BYTES) throw new VaultWorkTooLargeError();
  }

  async #pull() {
    this.#checkSize();
    const { files, cursor } = await this.#remote.tree();
    const parent = path.dirname(this.root);
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const staging = await fs.mkdtemp(path.join(parent, '.pull-'));
    this.#manifest = {
      account: this.#ref.account, libraryId: this.#ref.libraryId, location: vaultScopeKey(this.#remote.scope),
      cursor, pulledAt: Date.now(), files: Object.create(null), ref: this.#ref,
    };
    try {
      const spellings = new Set<string>();
      for (const [rel, entry] of files) {
        this.#signal?.throwIfAborted();
        const spelling = process.platform === 'linux' ? rel : rel.normalize('NFKC').toUpperCase();
        if (spellings.has(spelling)) throw new Error('Ambiguous Amadeus working copy path');
        spellings.add(spelling);
        const file = await this.#remote.read(rel, entry);
        if (!file || file.seq !== entry.seq || file.hash !== entry.hash || file.size !== entry.size) {
          throw new Error('Amadeus file changed during download');
        }
        const destination = await checkedPath(staging, rel, true);
        if (await statIfPresent(destination!)) throw new Error('Ambiguous Amadeus working copy path');
        await this.#base(file);
        await atomicWrite(destination!, file.bytes);
        this.#rememberFile(rel, file);
      }
      if (await statIfPresent(this.root)) throw new Error('The Amadeus working copy already exists');
      await fs.rename(staging, this.root);
      await this.#save();
    } catch (error) {
      this.#manifest = undefined;
      throw error;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  async #refresh() {
    const m = this.#manifest!;
    this.#checkSize();
    const changed = m.location === vaultScopeKey(this.#remote.scope) ? await this.#remote.changes(m.cursor) : null;
    if (changed && !changed.reset && !changed.paths.size) {
      if (changed.cursor !== m.cursor) { m.cursor = changed.cursor; await this.#save(); }
      return;
    }
    const current = await scan(this.root, this.#signal);
    const tree = await this.#remote.tree();
    const sameLocation = m.location === vaultScopeKey(this.#remote.scope);
    if (changed && sameLocation && tree.cursor < changed.cursor) throw new Error('The Amadeus tree is behind the change feed');
    const full = !changed || changed.reset || !sameLocation;
    const touched = new Set([...current.keys(), ...Object.keys(m.files), ...tree.files.keys()]);
    // Only consume the changes cursor, not a newer tree cursor. A later event can
    // describe an identity replacement with the exact same sequence and hash.
    for (const rel of touched) {
      if (!full && !changed.paths.has(rel)) continue;
      const base = m.files[rel];
      const local = current.get(rel);
      if (local !== base?.hash) continue;
      const entry = tree.files.get(rel);
      if (!entry) {
        if (base) {
          await this.#replaceLocal(rel, local);
          delete m.files[rel];
          await this.#save();
        }
        continue;
      }
      const file = await this.#remote.read(rel, entry);
      if (!file || file.seq !== entry.seq || file.hash !== entry.hash || file.size !== entry.size) throw new Error('Amadeus file changed during download');
      const abs = await checkedPath(this.root, rel);
      const actual = abs && await statIfPresent(abs) ? vaultHash(await readRegular(abs)) : undefined;
      if (actual !== local) throw new Error('The Amadeus working copy changed while refreshing');
      if (local === file.hash) this.#rememberFile(rel, file);
      else await this.#setFile(rel, file, local);
      await this.#save();
    }
    m.pulledAt = Date.now();
    m.cursor = full ? tree.cursor : changed.cursor;
    m.location = vaultScopeKey(this.#remote.scope);
    await this.#save();
  }

  async #assertLocal(rel: string, expected: string | undefined) {
    this.#signal?.throwIfAborted();
    await this.#checkMaintenanceScope?.();
    const abs = await checkedPath(this.root, rel);
    const actual = abs && await statIfPresent(abs) ? vaultHash(await readRegular(abs)) : undefined;
    if (actual !== expected) throw new LocalWorkRace('The Amadeus working copy changed while saving');
  }

  #guard(rel: string, hash?: string): VaultWriteGuard {
    return {
      check: () => this.#assertLocal(rel, hash),
      atDestination: (scope, write) => this.#queued(write, scope.vaultId),
    };
  }

  async #update(rel: string, bytes: Buffer, base: VaultFileTicket | undefined, result: WorkResult) {
    const hash = vaultHash(bytes);
    const guard = this.#guard(rel, hash);
    try {
      const receipt = await this.#queued(() => this.#remote.write(rel, bytes, base, guard));
      await this.#base({ ...receipt, bytes });
      this.#manifest!.files[rel] = receipt;
      await this.#save();
      return;
    } catch (error) {
      if (!cleanupConflict(error)) throw error;
    }
    let latest = await this.#remote.read(rel);
    const binary = vaultFileKind(rel) === 'binary';
    let merged: Buffer | undefined;
    if (base && latest?.fileId === base.fileId && !binary) {
      const baseline = await checkedPath(this.#bases, base.hash);
      const original = baseline && await readRegular(baseline);
      if (!original || vaultHash(original) !== base.hash) throw new Error('Amadeus merge baseline unavailable');
      const [ours, ancestor, theirs] = [bytes, original, latest.bytes].map(readVaultText);
      const content = latest.kind === 'db' ? mergeWorkDb(ours, ancestor, theirs) : mergeText3With(ours, ancestor, theirs, diff3Merge);
      if (content !== null) merged = Buffer.from(content);
    }
    const abs = await checkedPath(this.root, rel);
    if (!abs || vaultHash(await readRegular(abs)) !== vaultHash(bytes)) throw new LocalWorkRace('The Amadeus working copy changed while saving');
    if (latest && merged) {
      try {
        const current = latest;
        const mergedBytes = merged;
        const receipt = mergedBytes.equals(current.bytes) ? current : await this.#queued(() => this.#remote.write(rel, mergedBytes, current, guard));
        await this.#setFile(rel, { ...receipt, bytes: merged }, vaultHash(bytes));
        await this.#save();
        return;
      } catch (error) {
        // A second concurrent edit wins the original path. Keep the local edit as a create-only copy.
        if (!cleanupConflict(error)) throw error;
        latest = await this.#remote.read(rel);
      }
    }
    const now = new Date();
    for (let n = 1; n <= 100; n++) {
      const copy = conflictCopyName(rel, now, n);
      try { await this.#queued(() => this.#remote.write(copy, bytes, undefined, guard)); }
      catch (error) { if (cleanupConflict(error)) continue; throw error; }
      result.conflicts.push({ path: rel, copy });
      if (latest) await this.#setFile(rel, latest, vaultHash(bytes));
      else {
        await this.#replaceLocal(rel, vaultHash(bytes));
        delete this.#manifest!.files[rel];
      }
      await this.#save();
      return;
    }
    throw new Error('No available Amadeus conflict copy name');
  }

  async finish(confirm: ConfirmDelete): Promise<WorkResult> {
    const result: WorkResult = { conflicts: [], pending: [], retained: this.retainedPaths };
    if (!this.#before || !this.#manifest || this.#tracking || this.#signal?.aborted) return result;
    const before = this.#before;
    this.#before = undefined;
    const m = this.#manifest;
    const now = await scan(this.root, this.#signal);
    const raced = new Set([...this.#raced, ...[...new Set([...now.keys(), ...this.#expected.keys()])]
      .filter(rel => now.get(rel) !== this.#expected.get(rel))]);
    await this.#keepPaths([...raced]);
    for (const rel of raced) {
      if (!this.#carried.has(rel)) await this.#keepLocalConflict(rel, result);
    }
    const changed = [...now].filter(([rel, hash]) => hash !== before.get(rel) && !this.#carried.has(rel) && !raced.has(rel));
    const removed = [...before.keys()].filter(rel => !now.has(rel) && !this.#carried.has(rel) && !raced.has(rel) && m.files[rel]);
    return this.#publish(result, changed, removed, confirm);
  }

  /** Commit a locked snapshot against its persisted tickets, without pulling or refreshing it first. */
  async finishStored(copy: StoredAmadeusWork, confirm: ConfirmDelete): Promise<WorkResult> {
    const m = copy.manifest;
    if (copy.root !== this.root || m.account !== this.#ref.account || m.libraryId !== this.#ref.libraryId) {
      throw new VaultWorkScopeChangedError();
    }
    this.#manifest = m;
    const { files, paths } = await copy.changes(this.#signal);
    const result: WorkResult = { conflicts: [], pending: [], retained: [] };
    const kept = new Set(m.keptPaths);
    // Older manifests may already have recorded the new path of a rename.
    // With no move receipt, identical content is insufficient to delete the original.
    const publishedHashes = new Set([...files].filter(([rel, hash]) => m.files[rel]?.hash === hash).map(([, hash]) => hash));
    for (const rel of paths) {
      if (!files.has(rel) && m.files[rel] && publishedHashes.has(m.files[rel].hash)) kept.add(rel);
    }
    const differences = new Set(paths);
    const changed = [...files].filter(([rel]) => differences.has(rel) && !kept.has(rel));
    const removed = paths.filter(rel => !files.has(rel) && !kept.has(rel));
    result.retained = paths.filter(rel => kept.has(rel));
    return this.#publish(result, changed, removed, confirm);
  }

  async #keepPaths(paths: string[]) {
    if (!paths.length) return;
    const m = this.#manifest!;
    m.keptPaths = [...new Set([...(m.keptPaths ?? []), ...paths])];
    await this.#save();
  }

  async #publish(result: WorkResult, changed: Array<[string, string]>, removed: string[], confirm: ConfirmDelete): Promise<WorkResult> {
    const m = this.#manifest!;
    const addedByHash = new Map<string, string[]>();
    for (const [rel, hash] of changed) {
      if (m.files[rel]) continue;
      let matches = addedByHash.get(hash);
      if (!matches) addedByHash.set(hash, matches = []);
      matches.push(rel);
    }
    const renameSources = new Set<string>();
    const renameSourcesByTarget = new Map<string, string[]>();
    for (const from of removed) {
      for (const to of addedByHash.get(m.files[from].hash) ?? []) {
        renameSources.add(from);
        let sources = renameSourcesByTarget.get(to);
        if (!sources) renameSourcesByTarget.set(to, sources = []);
        sources.push(from);
      }
    }
    // The current HTTP move is unconditional. The content index move takes a
    // node revision, which does not pin the client's backing file identity.
    const deletions = removed.filter(rel => !renameSources.has(rel));
    const stop = (error: unknown): boolean => {
      if (error instanceof VaultWorkHttpError && error.status === 410) {
        if (error.body.reverted === true) result.reverted = true;
        else result.deleted = true;
      }
      if (error instanceof VaultWorkScopeChangedError) result.scopeChanged = true;
      return !!(result.deleted || result.reverted || result.scopeChanged || this.#signal?.aborted);
    };
    if (!changed.length && !removed.length) return result;
    const checkLocation = () => m.location === vaultScopeKey(this.#remote.scope) ||
      !!this.#checkMaintenanceScope && this.#remote.verifiedMoveFrom?.(m.location);
    try {
      await this.#checkMaintenanceScope?.();
      await this.#remote.checkWriteScope();
      if (!checkLocation()) throw new VaultWorkScopeChangedError();
    } catch (error) {
      stop(error);
      result.pending.push(...changed.map(([rel]) => rel), ...removed);
      return result;
    }
    const massDelete = deletions.length > 0 && (m.pendingDelete || deletions.length > Math.max(20, Object.keys(m.files).length / 10));
    if (massDelete && !m.pendingDelete) {
      m.pendingDelete = true;
      await this.#save();
    }
    await this.#keepPaths([...renameSources]);
    const confirmedRenameSources = new Set<string>();
    for (const [rel, hash] of changed) {
      try {
        this.#signal?.throwIfAborted();
        if (!checkLocation()) throw new VaultWorkScopeChangedError();
        const abs = await checkedPath(this.root, rel);
        const bytes = abs && await readRegular(abs);
        if (!bytes || vaultHash(bytes) !== hash) throw new LocalWorkRace('The Amadeus working copy changed while saving');
        await this.#update(rel, bytes, m.files[rel], result);
        const confirmedTarget = m.files[rel]?.hash === hash && !result.conflicts.some(c => c.path === rel);
        if (confirmedTarget) {
          for (const from of renameSourcesByTarget.get(rel) ?? []) {
            confirmedRenameSources.add(from);
            (result.keptRenameSources ??= []).push({ from, to: rel });
          }
        }
      } catch (error) {
        result.pending.push(rel);
        if (error instanceof LocalWorkRace) {
          await this.#keepPaths([rel]);
          await this.#keepLocalConflict(rel, result);
        }
        if (stop(error)) return result;
      }
    }
    for (const from of renameSources) {
      if (!confirmedRenameSources.has(from)) result.pending.push(from);
    }
    if (result.pending.length || result.localConflicts?.length || this.#signal?.aborted) {
      result.pending.push(...deletions);
      return result;
    }
    const decision = massDelete ? await confirm(deletions.length) : 'unanswered';
    if (massDelete && decision !== 'approve') {
      if (decision === 'decline' && !this.#signal?.aborted) {
        for (const rel of deletions) {
          try {
            await this.#remote.checkWriteScope();
            await this.#assertLocal(rel, undefined);
            const current = await this.#remote.read(rel);
            if (current) await this.#setFile(rel, current);
            else delete m.files[rel];
            await this.#save();
          } catch (error) {
            result.pending.push(rel);
            if (stop(error)) break;
          }
        }
        if (!result.pending.length && !this.#carried.size) {
          delete m.pendingDelete;
          await this.#save();
        }
      } else result.pending.push(...deletions);
      return result;
    }
    for (const rel of deletions) {
      try {
        this.#signal?.throwIfAborted();
        await this.#queued(() => this.#remote.remove(rel, m.files[rel], decision === 'approve', this.#guard(rel)));
        delete m.files[rel];
        await this.#save();
      } catch (error) {
        result.pending.push(rel);
        if (error instanceof LocalWorkRace) {
          await this.#keepPaths([rel]);
          await this.#keepLocalConflict(rel, result);
        }
        else if (cleanupConflict(error)) result.conflicts.push({ path: rel });
        if (stop(error)) break;
      }
    }
    if (massDelete && !result.pending.length && !this.#carried.size && !this.#signal?.aborted) {
      delete m.pendingDelete;
      await this.#save();
    }
    return result;
  }
}

export function amadeusWorkNotice(result: WorkResult, zh: boolean): string {
  const lines: string[] = [];
  if (result.deleted) lines.push(zh
    ? '在线库已删除，已停止写回并保留本机工作副本。'
    : 'The online library was deleted. Saving stopped and the local working copy was kept.');
  if (result.reverted) lines.push(zh
    ? '在线库已撤销分库，已停止写回并保留本机工作副本。'
    : 'The online library split was reverted. Saving stopped and the local working copy was kept.');
  if (result.scopeChanged) lines.push(zh
    ? '在线库归属已变化，已停止写回并保留工作副本。'
    : 'The online library scope changed. Saving stopped and the working copy was kept.');
  for (const { from, to } of result.keptRenameSources ?? []) lines.push(zh
    ? `已上传「${to}」，线上原件「${from}」留着，需要时请手动删除。`
    : `Saved ${JSON.stringify(to)}. The original ${JSON.stringify(from)} remains online. Delete it manually if needed.`);
  for (const { path, copy } of result.localConflicts ?? []) lines.push(zh
    ? `「${path}」被另一写入者修改，已保留在本机${copy ? `「${copy}」` : '工作副本'}。`
    : `${JSON.stringify(path)} changed outside this turn. It was kept locally${copy ? ` in ${JSON.stringify(copy)}` : ''}.`);
  for (const { path, copy } of result.conflicts) {
    lines.push(copy
      ? zh ? `「${path}」有冲突，已另存到「${copy}」。` : `${JSON.stringify(path)} conflicted. The changes were saved to ${JSON.stringify(copy)}.`
      : zh ? `「${path}」已在别处更改或替换，线上文件保留。` : `${JSON.stringify(path)} was changed or replaced elsewhere. The online file was kept.`);
  }
  if (result.pending.length && !result.deleted && !result.reverted) lines.push(zh
    ? `有 ${result.pending.length} 个文件未写回，本机工作副本已保留。`
    : `Changes to ${result.pending.length} files were not saved online. The local working copy was kept.`);
  if (result.retained.length) lines.push(zh
    ? `本轮开始前已有 ${result.retained.length} 个本机改动。这些改动仍保留在工作副本中。`
    : `The working copy still contains ${result.retained.length} changes from before this turn.`);
  return lines.join('\n');
}
