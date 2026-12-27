import { constants, type Stats } from 'node:fs';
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
import { restoreTrashItems, trashDir, type TrashEntry } from './trash.js';
import {
  isVaultSeq, readVaultText, validVaultFileId, validLocalVaultPath, vaultFileKind, vaultHash, vaultScopeKey,
  VAULT_WORK_MAX_BYTES, VaultWorkHttpError, VaultWorkScopeChangedError, VaultWorkTooLargeError, type VaultWriteGuard, type VaultFileData, type VaultFileTicket, type VaultWorkRemote, type VaultWriteBarrier, type VaultWriteObserver,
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
  renameSources?: string[];
  sessionStorage?: string;
  turnInProgress?: boolean;
  restoring?: boolean;
  cleanup?: { phase: 'isolate' | 'purge' | 'restore' | 'hold'; files: Array<[string, string]> };
}
export interface WorkSnapshot {
  files: Map<string, string>;
  changes: Map<string, string | null>;
}
export interface WorkResult {
  conflicts: Array<{ path: string; copy?: string }>;
  pending: string[];
  retained: string[];
  unconfirmed?: string[];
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

const isWindowsSharingViolation = (error: unknown): boolean =>
  process.platform === 'win32' && ['EACCES', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException)?.code ?? '');

class LockInUseError extends Error {
  readonly code = 'EEXIST';
}

/** Retry the original operation while a Windows reader briefly holds the path. */
async function retryWindowsSharingViolation(operation: () => Promise<void>): Promise<void> {
  const delays = [20, 50, 100, 200];
  for (let attempt = 0; ; attempt++) {
    try { await operation(); return; }
    catch (error) {
      if (!isWindowsSharingViolation(error) || attempt >= delays.length) throw error;
      await delay(delays[attempt]);
    }
  }
}

async function lockFile(file: string) {
  const staged = await fs.mkdtemp(`${file}.stage-`);
  const owner = `${lockHost}-${process.pid}-${randomUUID()}`;
  const busy = new LockInUseError('The Amadeus working copy lock is in use');
  // POSIX can return EPERM when another user owns the destination in a sticky directory.
  const mayBeOccupied = (error: unknown): boolean => isWindowsSharingViolation(error) ||
    ['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM'].includes((error as NodeJS.ErrnoException)?.code ?? '');
  const readOwners = async (): Promise<string[] | null> => {
    try {
      const stat = await statIfPresent(file);
      if (!stat) return [];
      return stat.isDirectory() ? await fs.readdir(file) : null;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
    }
  };
  const removeOwner = async (name: string) => {
    // Only the caller that unlinks this unique owner may remove the empty
    // directory. A concurrent acquisition installs a nonempty directory.
    await fs.unlink(path.join(file, name));
    await retryWindowsSharingViolation(() => fs.rmdir(file)).catch((error: NodeJS.ErrnoException) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error;
    });
  };
  try {
    await fs.writeFile(path.join(staged, owner), '', { flag: 'wx', mode: 0o600 });
    try { await fs.rename(staged, file); }
    catch (error) {
      if (!mayBeOccupied(error)) throw error;
      const entries = await readOwners();
      if (!entries) throw error;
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
      try { await retryWindowsSharingViolation(() => fs.rename(staged, file)); }
      catch (race) {
        if (mayBeOccupied(race)) {
          const entries = await readOwners();
          // POSIX rename can replace an empty directory. ENOTEMPTY/EEXIST
          // establish contention even if the owner leaves before this probe.
          const wasOccupied = process.platform !== 'win32' &&
            ['ENOTEMPTY', 'EEXIST'].includes((race as NodeJS.ErrnoException).code ?? '');
          if (entries && (entries.length || wasOccupied)) throw busy;
        }
        throw race;
      }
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

async function atomicWrite(file: string, bytes: Buffer | string,
  { flush = false, retrySharing = true }: { flush?: boolean; retrySharing?: boolean } = {}) {
  const temp = path.join(path.dirname(file), `.vault-work-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush });
    if (retrySharing) await retryWindowsSharingViolation(() => fs.rename(temp, file));
    else await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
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

function readableScanStat(stat: Stats): boolean {
  return [stat.dev, stat.ino, stat.size, stat.nlink, stat.mtimeMs, stat.ctimeMs]
    .every(value => typeof value === 'number' && Number.isFinite(value));
}

function sameScanStat(a: Stats, b: Stats): boolean {
  return readableScanStat(a) && readableScanStat(b) &&
    a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function hasSubsecondScanTimestamp(stat: Stats): boolean {
  return readableScanStat(stat) && !Number.isInteger(stat.mtimeMs) && !Number.isInteger(stat.ctimeMs);
}

interface ScanCacheEntry { stat: Stats; hash: string }
interface ScanCache { files: Map<string, ScanCacheEntry>; preciseDevices: Set<number> }
interface ScanOptions { cache?: ScanCache; reuseCache?: boolean }
interface ScannedFile { stat: Stats; hash: string; size: number }

function scanPathMatches(actual: Stats, observed: Stats, allowChanged = false): boolean {
  if (!observed.isFile() || observed.nlink !== 1) throw new Error('The Amadeus working copy changed while scanning');
  if (!sameScanStat(observed, actual)) {
    if (allowChanged) return false;
    throw new Error('The Amadeus working copy changed while scanning');
  }
  return true;
}

async function readScannedFile(file: string, signal?: AbortSignal, expected?: Stats): Promise<ScannedFile> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.nlink !== 1 ||
        (expected !== undefined && typeof expected.ino === 'number' && Number.isFinite(expected.ino) && actual.ino !== expected.ino) ||
        (expected !== undefined && typeof expected.size === 'number' && Number.isFinite(expected.size) && actual.size !== expected.size)) {
      throw new Error('The Amadeus working copy changed while scanning');
    }
    if (!Number.isFinite(actual.size) || actual.size > VAULT_WORK_MAX_BYTES) {
      throw new Error('The Amadeus working copy contains an unsupported file or exceeds its size limit');
    }
    signal?.throwIfAborted();
    const digest = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) digest.update(chunk);
    const observed = await fs.lstat(file);
    scanPathMatches(actual, observed);
    return { stat: observed, hash: digest.digest('hex'), size: actual.size };
  } finally { await handle.close(); }
}

async function scan(root: string, signal?: AbortSignal, recheck = false, options?: ScanOptions) {
  const files = new Map<string, string>();
  const spellings = new Set<string>();
  const inspected: Array<[string, Stats]> = [];
  const cache = options?.cache;
  const nextCache = cache ? new Map<string, ScanCacheEntry>() : undefined;
  const preciseDevices = cache ? new Set(cache.preciseDevices) : undefined;
  // Only macOS reuses hashes. Elsewhere files may be stamped from a coarse clock, so a same-size
  // rewrite within one tick can leave every compared status field unchanged.
  const reuseCache = process.platform === 'darwin' && options?.reuseCache === true;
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
      let stat: Stats | undefined;
      try { stat = await fs.lstat(abs); }
      catch (error) {
        if (!reuseCache) throw error;
      }
      if (stat?.isDirectory()) await walk(abs, `${rel}/`);
      else {
        const statSize = stat && typeof stat.size === 'number' && Number.isFinite(stat.size) ? stat.size : undefined;
        if (stat && (!stat.isFile() || (stat.nlink !== undefined && stat.nlink !== 1))) {
          throw new Error('The Amadeus working copy contains an unsupported file or exceeds its size limit');
        }
        if (statSize !== undefined) {
          total += statSize;
          if (total > VAULT_WORK_MAX_BYTES) {
            throw new Error('The Amadeus working copy contains an unsupported file or exceeds its size limit');
          }
        }
        signal?.throwIfAborted();
        const cached = reuseCache ? cache?.files.get(nfc) : undefined;
        let hash = cached && stat && preciseDevices?.has(stat.dev) && sameScanStat(cached.stat, stat)
          ? cached.hash : undefined;
        let observed = stat;
        let rereadExpected = stat;
        let sizeCounted = statSize !== undefined;
        if (hash !== undefined && cached !== undefined) {
          const handle = await fs.open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
          let reuse = false;
          try {
            const actual = await handle.stat();
            if (!actual.isFile() || actual.nlink !== 1) {
              throw new Error('The Amadeus working copy changed while scanning');
            }
            let pathStat: Stats | undefined;
            try { pathStat = await fs.lstat(abs); }
            catch { /* A status read failure falls through to a fresh body read. */ }
            if (pathStat && scanPathMatches(actual, pathStat, true) && sameScanStat(pathStat, cached.stat)) {
              observed = pathStat;
              reuse = true;
            }
          } finally { await handle.close(); }
          if (!reuse) {
            hash = undefined;
            rereadExpected = undefined;
            if (sizeCounted) {
              total -= statSize!;
              sizeCounted = false;
            }
          }
        }
        if (hash === undefined) {
          const scanned = await readScannedFile(abs, signal, rereadExpected);
          if (!sizeCounted) {
            total += scanned.size;
            if (total > VAULT_WORK_MAX_BYTES) {
              throw new Error('The Amadeus working copy contains an unsupported file or exceeds its size limit');
            }
          }
          observed = scanned.stat;
          hash = scanned.hash;
        }
        if (hash === undefined) {
          throw new Error('The Amadeus working copy could not be hashed');
        }
        if (!observed) throw new Error('The Amadeus working copy could not be hashed');
        if (preciseDevices && hasSubsecondScanTimestamp(observed)) preciseDevices.add(observed.dev);
        if (recheck) inspected.push([abs, observed]);
        files.set(nfc, hash);
        nextCache?.set(nfc, { stat: observed, hash });
      }
    }
  }
  await walk(root);
  for (const [file, stat] of inspected) {
    signal?.throwIfAborted();
    if (!sameScanStat(stat, await fs.lstat(file))) throw new Error('The isolated Amadeus working copy changed while scanning');
  }
  if (cache && nextCache) {
    cache.files.clear();
    for (const [rel, entry] of nextCache) cache.files.set(rel, entry);
    cache.preciseDevices.clear();
    for (const dev of preciseDevices ?? []) cache.preciseDevices.add(dev);
  }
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
      (m.turnInProgress !== undefined && typeof m.turnInProgress !== 'boolean') ||
      (m.restoring !== undefined && typeof m.restoring !== 'boolean') ||
      (m.sessionStorage !== undefined && !validVaultFileId(m.sessionStorage)) ||
      (m.renameSources !== undefined && (!Array.isArray(m.renameSources) || !m.renameSources.every((p: unknown) => validLocalVaultPath(p)))) ||
      (m.keptPaths !== undefined && (!Array.isArray(m.keptPaths) || !m.keptPaths.every((p: unknown) => validLocalVaultPath(p))))) {
    throw new Error('Invalid Amadeus working copy lifecycle state');
  }
  if (m.cleanup !== undefined && (!m.cleanup || !['isolate', 'purge', 'restore', 'hold'].includes(m.cleanup.phase) ||
      !Array.isArray(m.cleanup.files) || !m.cleanup.files.every((file: unknown) => Array.isArray(file) && file.length === 2 &&
        validLocalVaultPath(file[0]) && typeof file[1] === 'string' && /^[a-f0-9]{64}$/.test(file[1])))) {
    throw new Error('Invalid Amadeus cleanup state');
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

function checkLocalRoots(root: string, account: string, registeredRoots: readonly string[] = [], paths = [root]) {
  const registeredNow = process.env.FORSION_AMADEUS_CONFIG
    ? readAmadeusVault(() => account).registeredRoots
    : [];
  if (!registeredNow) throw new Error('The local Amadeus library registry is unavailable.');
  const area = canonicalFuturePath(vaultWorkDirectory());
  const targets = paths.map(canonicalFuturePath);
  if ([...registeredRoots, ...registeredNow].some(local => {
    const real = canonicalFuturePath(local);
    return pathWithin(area, real) || targets.some(target => pathWithin(target, real) || pathWithin(real, target));
  })) throw new Error('The Amadeus working copy overlaps a registered local library.');
}

export class StoredAmadeusWork {
  readonly sessionId: string;
  readonly manifestFile: string;
  readonly bases: string;
  readonly isolated: string;
  constructor(readonly root: string, readonly manifest: Manifest) {
    this.sessionId = path.basename(root);
    this.manifestFile = `${root}.manifest.json`;
    this.bases = `${root}.bases`;
    this.isolated = `${root}.cleanup`;
    if (manifest.ref && vaultWorkRoot(manifest.ref, this.sessionId) !== root) throw new Error('Invalid Amadeus copy directory');
    if (path.basename(path.dirname(path.dirname(root))) !== manifest.account.slice(0, 8)) throw new Error('Invalid Amadeus copy account');
  }

  save() { return atomicWrite(this.manifestFile, JSON.stringify(this.manifest), { flush: !!this.manifest.cleanup }); }

  async changes(signal?: AbortSignal): Promise<WorkSnapshot> {
    const files = await scan(this.root, signal);
    const changes = new Map<string, string | null>();
    for (const rel of new Set([...files.keys(), ...Object.keys(this.manifest.files)])) {
      const hash = files.get(rel);
      if (hash !== this.manifest.files[rel]?.hash) changes.set(rel, hash ?? null);
    }
    return { files, changes };
  }

  checkRemovalPaths() {
    checkLocalRoots(this.root, this.manifest.account, [], [this.root, this.manifestFile, this.bases, this.isolated]);
  }

  async discard(signal: AbortSignal, approved?: WorkSnapshot): Promise<boolean> {
    this.checkRemovalPaths();
    signal.throwIfAborted();
    const files = approved ? [...approved.files] : Object.entries(this.manifest.files).map(([rel, file]): [string, string] => [rel, file.hash]);
    this.manifest.cleanup = { phase: 'isolate', files };
    await this.save();
    return this.resumeCleanup(signal);
  }

  /** A persisted cleanup is resumed before inventory ever compares the active path to cloud tickets. */
  async resumeCleanup(signal: AbortSignal): Promise<boolean> {
    const cleanup = this.manifest.cleanup;
    if (!cleanup) return false;
    this.checkRemovalPaths();
    signal.throwIfAborted();
    const [active, isolated] = await Promise.all([statIfPresent(this.root), statIfPresent(this.isolated)]);
    let isolatedPresent = !!isolated;
    if ((active && !active.isDirectory()) || (isolated && !isolated.isDirectory()) ||
        (active && isolated) || cleanup.phase === 'hold') {
      throw new Error('The isolated Amadeus working copy was kept for recovery.');
    }
    if (cleanup.phase === 'isolate') {
      if (active) {
        this.checkRemovalPaths();
        signal.throwIfAborted();
        await fs.rename(this.root, this.isolated);
        isolatedPresent = true;
      } else if (!isolated) throw new Error('The Amadeus cleanup directory is unavailable.');
    }
    if (cleanup.phase === 'isolate' || cleanup.phase === 'purge') {
      const actual = isolatedPresent ? await scan(this.isolated, signal, true) : new Map<string, string>();
      const expected = new Map(cleanup.files);
      const changed = [...actual].some(([rel, hash]) => expected.get(rel) !== hash) ||
        (cleanup.phase === 'isolate' && actual.size !== expected.size);
      if (changed || (cleanup.phase === 'purge' && active)) {
        cleanup.phase = cleanup.phase === 'isolate' ? 'restore' : 'hold';
        this.manifest.recoverySince ??= Date.now();
        await this.save();
      } else {
        if (cleanup.phase === 'isolate') {
          // The decision to purge comes from the scan above. After a sharing failure,
          // keep the isolate marker so recovery checks the bytes again.
          await atomicWrite(this.manifestFile, JSON.stringify({ ...this.manifest, cleanup: { ...cleanup, phase: 'purge' } }),
            { flush: true, retrySharing: false });
          cleanup.phase = 'purge';
        }
        this.checkRemovalPaths();
        signal.throwIfAborted();
        if (await statIfPresent(this.root)) throw new Error('The Amadeus work path was recreated during cleanup.');
        await fs.rm(this.isolated, { recursive: true, force: true });
        this.checkRemovalPaths();
        signal.throwIfAborted();
        await fs.rm(this.bases, { recursive: true, force: true });
        this.checkRemovalPaths();
        await fs.rm(this.manifestFile);
        return true;
      }
    }
    if (cleanup.phase !== 'restore') throw new Error('The isolated Amadeus working copy was kept for recovery.');
    this.checkRemovalPaths();
    signal.throwIfAborted();
    if (await statIfPresent(this.isolated)) {
      if (await statIfPresent(this.root)) throw new Error('The Amadeus work path is occupied.');
      await fs.rename(this.isolated, this.root);
    } else if (!(await statIfPresent(this.root))?.isDirectory()) throw new Error('The Amadeus cleanup directory is unavailable.');
    delete this.manifest.cleanup;
    await this.save();
    return false;
  }
}

/** Acquire the same per-copy lock as a turn, without verifying or refreshing any remote data. */
export async function withStoredAmadeusWork<T>(root: string, signal: AbortSignal, task: (copy: StoredAmadeusWork) => Promise<T>, resumeCleanup = true) {
  signal.throwIfAborted();
  await checkWorkPath(root);
  if (!(await statIfPresent(`${root}.manifest.json`))?.isFile()) return;
  const unlock = await lockFile(`${root}.lock`);
  try {
    signal.throwIfAborted();
    const manifest = parseManifest((await readRegular(`${root}.manifest.json`)).toString('utf8'));
    checkLocalRoots(root, manifest.account);
    if (manifest.restoring) throw new Error('The Amadeus working copy is still being restored.');
    const copy = new StoredAmadeusWork(root, manifest);
    if (manifest.cleanup) {
      if (!resumeCleanup) throw new Error('The Amadeus working copy is awaiting cleanup.');
      if (await copy.resumeCleanup(signal)) return;
    }
    if (!(await statIfPresent(root))?.isDirectory()) throw new Error('The Amadeus working copy directory is unavailable.');
    return await task(copy);
  } finally { await unlock(); }
}

export async function listAmadeusLibraryCopies(ref: OnlineVaultRef): Promise<string[]> {
  const sample = vaultWorkRoot(ref, 'session');
  await checkWorkPath(sample);
  const dir = path.dirname(sample);
  if (!await statIfPresent(dir)) return [];
  const roots = new Set<string>();
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const id = /^([A-Za-z0-9_-]{1,64})\.(?:manifest\.json|cleanup)$/.exec(entry.name)?.[1] ??
      (validVaultFileId(entry.name) ? entry.name : undefined);
    if (id) roots.add(path.join(dir, id));
  }
  return [...roots];
}

export async function listStoredAmadeusRoots(): Promise<{ roots: Set<string>; unreadable: Set<string> }> {
  const area = path.resolve(vaultWorkDirectory());
  const roots = new Set<string>();
  const unreadable = new Set<string>();
  const entries = async (dir: string) => {
    try {
      const stat = await statIfPresent(dir);
      if (!stat) return [];
      if (!stat.isDirectory()) throw new Error('Invalid Amadeus working copy directory');
      return await fs.readdir(dir, { withFileTypes: true });
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.add(dir);
      return [];
    }
  };
  for (const account of await entries(area)) {
    if (!account.isDirectory() || !/^[a-f0-9]{8}$/.test(account.name)) continue;
    for (const library of await entries(path.join(area, account.name))) {
      if (!library.isDirectory() || !/^[A-Za-z0-9_-]{1,73}$/.test(library.name)) continue;
      const dir = path.join(area, account.name, library.name);
      for (const copy of await entries(dir)) {
        if (copy.isDirectory() && validVaultFileId(copy.name)) roots.add(path.join(dir, copy.name));
        const manifest = /^([A-Za-z0-9_-]{1,64})\.manifest\.json$/.exec(copy.name);
        if (manifest && copy.isFile()) roots.add(path.join(dir, manifest[1]));
      }
    }
  }
  return { roots, unreadable };
}

export async function storedAmadeusWorkAbsent(root: string): Promise<boolean> {
  await checkWorkPath(root);
  const paths = [root, `${root}.manifest.json`, `${root}.cleanup`];
  return !(await Promise.all(paths.map(statIfPresent))).some(Boolean);
}

export function trashedAmadeusWorkRoot(entry: TrashEntry): string | undefined {
  if (entry.kind !== 'file') return;
  const area = path.resolve(vaultWorkDirectory());
  const root = entry.extra?.amadeusWork ?? entry.items[0]?.from;
  if (typeof root !== 'string' || path.resolve(root) !== root) return;
  const [account, library, session, ...extra] = path.relative(area, root).split(path.sep);
  if (!/^[a-f0-9]{8}$/.test(account) || !/^[A-Za-z0-9_-]{1,73}$/.test(library) ||
      !validVaultFileId(session) || extra.length) return;
  const sources = new Set(entry.items.map(item => item.from));
  if (!sources.has(root) || !sources.has(`${root}.manifest.json`) ||
      [...sources].some(file => ![root, `${root}.manifest.json`, `${root}.bases`].includes(file))) return;
  return root;
}

export async function restoreStoredAmadeusWork(entry: TrashEntry) {
  const root = trashedAmadeusWorkRoot(entry);
  if (!root) throw new Error('Invalid Amadeus working copy trash entry.');
  await checkWorkPath(root);
  await fs.mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
  const unlock = await lockFile(`${root}.lock`);
  try {
    if (await statIfPresent(`${root}.cleanup`)) throw new Error('The Amadeus work path has an isolated copy.');
    const item = entry.items.find(item => item.from === `${root}.manifest.json`)!;
    const trash = path.join(trashDir(), entry.id);
    for (const item of entry.items) {
      if (!/^items\/\d+$/.test(item.stored) || (item.placed && item.placed !== item.from)) {
        throw new Error('Invalid Amadeus working copy restore path.');
      }
      const target = await statIfPresent(item.from);
      if (target && item.placed !== item.from) {
        throw Object.assign(new Error('The Amadeus work path is occupied.'), { code: 'amadeus_work_restore_occupied' });
      }
      if (!target && !await statIfPresent(path.join(trash, item.stored))) throw new Error('A working copy trash item is unavailable.');
    }
    const manifestPath = item.placed || path.join(trash, item.stored);
    const manifest = parseManifest((await readRegular(manifestPath)).toString('utf8'));
    if (manifest.cleanup) throw new Error('The Amadeus working copy has interrupted cleanup.');
    const copy = new StoredAmadeusWork(root, manifest);
    copy.checkRemovalPaths();
    manifest.restoring = true;
    await atomicWrite(manifestPath, JSON.stringify(manifest));
    const placed = await restoreTrashItems(entry, async paths => {
      if (entry.items.some(item => paths.get(item.from) !== item.from)) throw new Error('An Amadeus restore path changed.');
      manifest.recoverySince = Date.now();
      delete manifest.restoring;
      await copy.save();
    }, true);
    return { placed, root, sessionId: copy.sessionId };
  } finally { await unlock(); }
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
  readonly #sessionStorage?: string;
  readonly #observeWrite?: VaultWriteObserver;
  readonly #writeBarrier?: VaultWriteBarrier;
  #manifest?: Manifest;
  #opening?: Promise<void>;
  #ready?: Promise<void>;
  #before?: Map<string, string>;
  // This cache is process-local. The final publish scan deliberately omits it.
  #scanCache: ScanCache = { files: new Map(), preciseDevices: new Set() };
  #carried = new Set<string>();
  readonly #registeredRoots: readonly string[];
  #unlock?: () => Promise<void>;
  #expected = new Map<string, string>();
  #raced = new Set<string>();
  #unconfirmed = new Set<string>();
  #tracking = 0;
  #noteSaved = false;
  #failed = false;

  constructor(ref: OnlineVaultRef, remote: VaultWorkRemote, sessionId: string, signal?: AbortSignal, registeredRoots: readonly string[] = [],
    checkMaintenanceScope?: () => Promise<void>, sessionStorage?: string, observeWrite?: VaultWriteObserver, writeBarrier?: VaultWriteBarrier) {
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
    this.#sessionStorage = sessionStorage;
    this.#observeWrite = observeWrite;
    this.#writeBarrier = writeBarrier;
  }

  /** Refresh existing copies at the start of each turn. The first download is lazy. */
  start(blocked = false): Promise<void> {
    return this.#opening ??= (blocked
      ? Promise.reject(new Error('The Amadeus working copy could not be classified. Its files were kept.'))
      : this.#open()).catch(error => { this.#failed = true; throw error; });
  }

  prepare(): Promise<void> {
    return this.#ready ??= this.#prepare().catch(error => {
      this.#failed = true;
      this.#ready = undefined;
      throw error;
    });
  }

  /** A fresh copy has no local edits. Listing a directory needs only the scoped file tree. */
  async listFreshDirectory(abs: string, signal?: AbortSignal): Promise<string | undefined> {
    const rel = path.relative(this.root, abs).split(path.sep).join('/');
    if (rel && !validLocalVaultPath(rel)) return;
    await this.start();
    if (this.#ready || this.#manifest) return;
    this.#checkLocalRoots();
    signal?.throwIfAborted();
    const { files } = await this.#remote.tree({ signal, metadataOnly: true });
    signal?.throwIfAborted();
    if (this.#ready || this.#manifest) return;
    const children = new Map<string, string>();
    const segments = rel ? rel.split('/') : [];
    const fold = (s: string) => process.platform === 'linux' ? s : s.normalize('NFKC').toUpperCase();
    const prefix = segments.map(fold);
    for (const [file, entry] of files) {
      if (!validLocalVaultPath(file)) throw new Error('Invalid Amadeus working copy path');
      const parts = file.split('/');
      if (parts.length <= prefix.length || prefix.some((part, i) => fold(parts[i]) !== part)) continue;
      const tail = parts.slice(prefix.length).join('/');
      const slash = tail.indexOf('/');
      const child = slash < 0 ? tail : tail.slice(0, slash);
      children.set(child, slash < 0 ? '[file] ' + child + ' (' + entry.size + ' bytes)' : '[dir]  ' + child + '/');
    }
    if (!children.size) return rel ? 'Error: directory not found: ' + rel : '(empty directory)';
    return [...children.values()].sort().join('\n');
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
    delete this.#manifest.turnInProgress;
    await this.#save();
  }

  get used(): boolean { return !!this.#before; }
  get failed(): boolean { return this.#failed; }
  get retainedPaths(): string[] { return [...this.#carried].sort(); }
  get hasUnconfirmedChanges(): boolean {
    return [...this.#unconfirmed].some(rel => this.#expected.get(rel) !== this.#before?.get(rel));
  }

  #checkLocalRoots() {
    checkLocalRoots(this.root, this.#ref.account, this.#registeredRoots, [this.root, this.#manifestFile, this.#bases]);
  }

  async #lockCopy() {
    this.#checkLocalRoots();
    await fs.mkdir(path.dirname(this.root), { recursive: true, mode: 0o700 });
    try { this.#unlock = await lockFile(`${this.root}.lock`); }
    catch (error) {
      if (error instanceof LockInUseError) throw new Error('The Amadeus working copy is already in use');
      throw error;
    }
  }

  async #open() {
    this.#checkLocalRoots();
    await checkWorkPath(this.root);
    const [manifest, root] = await Promise.all([statIfPresent(this.#manifestFile), statIfPresent(this.root)]);
    if (await statIfPresent(`${this.root}.cleanup`)) throw new Error('The Amadeus working copy is being cleaned up.');
    if (!manifest && !root) return;
    if (!manifest?.isFile() || !root?.isDirectory()) throw new Error('Incomplete Amadeus working copy. Its files were kept.');
    await this.#lockCopy();
    const m = parseManifest((await readRegular(this.#manifestFile)).toString('utf8'));
    if (m.account !== this.#ref.account || m.libraryId !== this.#ref.libraryId ||
        (m.sessionStorage !== undefined && m.sessionStorage !== this.#sessionStorage) ||
        (m.ref && vaultWorkRoot(m.ref, path.basename(this.root)) !== this.root)) throw new Error('Invalid Amadeus working copy identity');
    if (m.recoverySince !== undefined || m.cleanup || m.restoring) throw new Error('The Amadeus working copy is awaiting recovery.');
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
    this.#before = await scan(this.root, this.#signal, false, { cache: this.#scanCache });
    this.#rememberCarried(this.#before);
    this.#expected = new Map(this.#before);
    // A crash or failed end-of-turn stamp cannot make unapproved bytes eligible for automatic publication.
    this.#manifest!.turnInProgress = true;
    await this.#save();
  }

  #rememberCarried(files: Map<string, string>) {
    for (const rel of new Set([...files.keys(), ...Object.keys(this.#manifest!.files)])) {
      if (files.get(rel) !== this.#manifest!.files[rel]?.hash) this.#carried.add(rel);
    }
  }

  async track<T>(operation: () => Promise<T>, writeTargets?: string[], succeeded?: (result: T) => boolean): Promise<T> {
    if (!this.#before) throw new Error('The Amadeus working copy is unavailable');
    this.#tracking++;
    const readCopy = () => scan(this.root, this.#signal, false, { cache: this.#scanCache, reuseCache: true }).catch(error => {
      this.#failed = true;
      throw error;
    });
    try {
      const before = await readCopy();
      let ok = false;
      try {
        const result = await operation();
        ok = succeeded?.(result) ?? true;
        return result;
      } finally {
        const after = await readCopy();
        for (const rel of new Set([...this.#expected.keys(), ...before.keys(), ...after.keys()])) {
          const expected = this.#expected.get(rel);
          const hash = after.get(rel);
          if (before.get(rel) !== expected || (hash !== expected && writeTargets &&
              !writeTargets.some(target => pathWithin(canonicalFuturePath(path.join(this.root, rel)), canonicalFuturePath(target))))) {
            this.#raced.add(rel);
            continue;
          }
          if (hash === expected) continue;
          if (ok) this.#unconfirmed.delete(rel);
          else this.#unconfirmed.add(rel);
          if (hash === undefined) this.#expected.delete(rel);
          else this.#expected.set(rel, hash);
        }
      }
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
          if (!(error instanceof LockInUseError) || Date.now() >= deadline) throw error;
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
      sessionStorage: this.#sessionStorage, renameSources: [],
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
      await retryWindowsSharingViolation(async () => {
        if (await statIfPresent(this.root)) throw new Error('The Amadeus working copy already exists');
        await fs.rename(staging, this.root);
      });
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

  #guard(rel: string, hash?: string): VaultWriteGuard & { confirm: VaultWriteObserver } {
    const observed = new Set<string>();
    return {
      check: () => this.#assertLocal(rel, hash),
      atDestination: (scope, write) => this.#queued(write, scope.vaultId),
      publish: this.#writeBarrier,
      observe: this.#observeWrite && ((path, ticket, scope) => {
        observed.add(path);
        this.#observeWrite!(path, ticket, scope);
      }),
      confirm: (path, ticket, scope) => {
        if (!observed.has(path)) this.#observeWrite?.(path, ticket, scope);
      },
    };
  }

  async #update(rel: string, bytes: Buffer, base: VaultFileTicket | undefined, result: WorkResult) {
    const hash = vaultHash(bytes);
    const guard = this.#guard(rel, hash);
    try {
      const receipt = await this.#remote.write(rel, bytes, base, guard);
      guard.confirm(rel, receipt);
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
        const receipt = mergedBytes.equals(current.bytes) ? current : await this.#remote.write(rel, mergedBytes, current, guard);
        guard.confirm(rel, receipt);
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
      try {
        const receipt = await this.#remote.write(copy, bytes, undefined, guard);
        guard.confirm(copy, receipt);
      }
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
    const unconfirmed = [...this.#unconfirmed].filter(rel => now.get(rel) !== before.get(rel)).sort();
    if (unconfirmed.length) result.unconfirmed = unconfirmed;
    const eligible = (rel: string) => !this.#carried.has(rel) && !raced.has(rel) && !this.#unconfirmed.has(rel);
    const changed = [...now].filter(([rel, hash]) => hash !== before.get(rel) && eligible(rel));
    const removed = [...before.keys()].filter(rel => !now.has(rel) && eligible(rel) && m.files[rel]);
    return this.#publish(result, changed, removed, confirm);
  }

  /** Commit a locked snapshot against its persisted tickets, without pulling or refreshing it first. */
  async finishStored(copy: StoredAmadeusWork, snapshot: WorkSnapshot, confirm: ConfirmDelete): Promise<WorkResult> {
    const m = copy.manifest;
    if (copy.root !== this.root || m.account !== this.#ref.account || m.libraryId !== this.#ref.libraryId) {
      throw new VaultWorkScopeChangedError();
    }
    this.#manifest = m;
    const { files, changes } = snapshot;
    const result: WorkResult = { conflicts: [], pending: [], retained: [] };
    const kept = new Set([...(m.keptPaths ?? []), ...(m.renameSources ?? []).filter(rel => changes.get(rel) === null)]);
    if (m.renameSources === undefined) {
      // Only old copies lack rename provenance. An ambiguous hash is an ordinary deletion.
      const published = new Map<string, number>();
      const missing = new Map<string, number>();
      for (const [rel, hash] of files) {
        if (m.files[rel]?.hash === hash) published.set(hash, (published.get(hash) ?? 0) + 1);
      }
      for (const [rel, hash] of changes) {
        if (hash !== null || !m.files[rel]) continue;
        const base = m.files[rel].hash;
        missing.set(base, (missing.get(base) ?? 0) + 1);
      }
      for (const [rel, hash] of changes) {
        if (hash === null && m.files[rel] && missing.get(m.files[rel].hash) === 1 && published.get(m.files[rel].hash) === 1) kept.add(rel);
      }
    }
    const changed: Array<[string, string]> = [];
    const removed: string[] = [];
    for (const [rel, hash] of changes) {
      if (kept.has(rel)) result.retained.push(rel);
      else if (hash === null) removed.push(rel);
      else changed.push([rel, hash]);
    }
    return this.#publish(result, changed, removed, confirm, true);
  }

  async #keepPaths(paths: string[]) {
    if (!paths.length) return;
    const m = this.#manifest!;
    m.keptPaths = [...new Set([...(m.keptPaths ?? []), ...paths])];
    await this.#save();
  }

  async #publish(result: WorkResult, changed: Array<[string, string]>, removed: string[], confirm: ConfirmDelete, stored = false): Promise<WorkResult> {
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
    if (renameSources.size) {
      if (m.renameSources === undefined) await this.#keepPaths([...renameSources]);
      else {
        m.renameSources = [...new Set([...m.renameSources, ...renameSources])];
        await this.#save();
      }
    }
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
        if (error instanceof LocalWorkRace && !stored) {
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
        await this.#assertLocal(rel, undefined);
        const guard = this.#guard(rel);
        await this.#remote.remove(rel, m.files[rel], decision === 'approve', guard);
        guard.confirm(rel, null, this.#remote.scope);
        delete m.files[rel];
        await this.#save();
      } catch (error) {
        result.pending.push(rel);
        if (error instanceof LocalWorkRace && !stored) {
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
  if (result.unconfirmed?.length) {
    const paths = result.unconfirmed.map(rel => JSON.stringify(rel)).join(zh ? '、' : ', ');
    lines.push(zh
      ? `失败的工具操作留下了未确认的改动，以下路径本轮未写回：${paths}。`
      : `A failed tool left unconfirmed changes. These paths were not saved online: ${paths}.`);
  }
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
