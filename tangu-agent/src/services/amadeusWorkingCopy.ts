import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { diff3Merge } from 'node-diff3';
import { conflictCopyName } from '../contracts/agentSyncRules.js';
import { mergeText3With } from '../contracts/contentMerge.js';
import type { OnlineVaultRef } from '../core/amadeusVault.js';
import { tanguHome } from '../core/tanguHome.js';
import {
  isVaultSeq, readVaultText, validVaultFileId, validVaultPath, vaultFileKind, vaultHash,
  VAULT_WORK_MAX_BYTES, VaultWorkHttpError, VaultWorkTooLargeError, type VaultFileData, type VaultFileTicket, type VaultWorkRemote,
} from '../core/amadeusWorkProtocol.js';

interface Manifest {
  account: string;
  libraryId: string;
  location: string;
  cursor: number;
  pulledAt: number;
  files: Record<string, VaultFileTicket>;
}
export interface WorkResult {
  conflicts: Array<{ path: string; copy?: string }>;
  pending: string[];
  retained: string[];
  deleted?: boolean;
  reverted?: boolean;
}
type ConfirmDelete = (count: number) => Promise<boolean>;
const active = new Set<string>();

export const vaultWorkDirectory = () => path.join(tanguHome(), 'vault-work');

async function statIfPresent(file: string) {
  try { return await fs.lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function checkedPath(root: string, relative: string, createParents = false) {
  if (!validVaultPath(relative)) throw new Error('Invalid Amadeus working copy path');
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
      if (!validVaultPath(nfc) || spellings.has(folded)) throw new Error('Ambiguous Amadeus working copy path');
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
          files.set(nfc, hash.digest('hex'));
        } finally { await handle.close(); }
      }
    }
  }
  await walk(root);
  return files;
}

function parseManifest(text: string, ref: OnlineVaultRef): Manifest {
  const m = JSON.parse(text);
  if (!m || m.account !== ref.account || m.libraryId !== ref.libraryId || typeof m.location !== 'string' ||
      !isVaultSeq(m.cursor) || !isVaultSeq(m.pulledAt) || !m.files || typeof m.files !== 'object' || Array.isArray(m.files)) {
    throw new Error('Invalid Amadeus working copy manifest');
  }
  const files: Manifest['files'] = Object.create(null);
  for (const [rel, raw] of Object.entries(m.files)) {
    const f = raw as VaultFileTicket | undefined;
    if (!validVaultPath(rel) || !f || f.kind !== vaultFileKind(rel) || !isVaultSeq(f.seq) || f.seq === 0 ||
        !isVaultSeq(f.size) || !validVaultFileId(f.fileId) || !/^[a-f0-9]{64}$/.test(f.hash)) throw new Error('Invalid Amadeus file baseline');
    files[rel] = f;
  }
  return { ...m, files };
}

const cleanupConflict = (error: unknown) => error instanceof VaultWorkHttpError && error.status === 409 &&
  ['CONFLICT', 'EXISTS'].includes(String(error.body.code));

export class AmadeusWorkingCopy {
  readonly root: string;
  readonly #manifestFile: string;
  readonly #bases: string;
  readonly #ref: OnlineVaultRef;
  readonly #remote: VaultWorkRemote;
  readonly #signal?: AbortSignal;
  #manifest?: Manifest;
  #opening?: Promise<void>;
  #ready?: Promise<void>;
  #before?: Map<string, string>;
  #carried = new Set<string>();
  #owns = false;
  #noteSaved = false;

  constructor(ref: OnlineVaultRef, remote: VaultWorkRemote, sessionId: string, signal?: AbortSignal) {
    if (!validVaultFileId(sessionId) || !validVaultFileId(ref.vaultId) ||
        !/^[a-f0-9]{64}$/.test(ref.account)) throw new Error('Invalid Amadeus working copy scope');
    const key = ref.prefix === 'Amadeus/' ? ref.vaultId : `${ref.vaultId}-${vaultHash(Buffer.from(ref.prefix)).slice(0, 8)}`;
    this.root = path.resolve(vaultWorkDirectory(), ref.account.slice(0, 8), key, sessionId);
    this.#manifestFile = `${this.root}.manifest.json`;
    this.#bases = `${this.root}.bases`;
    this.#ref = ref;
    this.#remote = remote;
    this.#signal = signal;
  }

  /** Refresh existing copies at the start of each turn. The first download is lazy. */
  start(): Promise<void> {
    return this.#opening ??= this.#open();
  }

  prepare(): Promise<void> {
    return this.#ready ??= this.#prepare().catch(error => {
      this.#ready = undefined;
      throw error;
    });
  }

  noteSaved(): void { this.#noteSaved = true; }

  close(): void {
    if (this.#owns) active.delete(this.root);
    this.#owns = false;
  }

  get used(): boolean { return !!this.#before; }

  async #open() {
    if (active.has(this.root)) throw new Error('The Amadeus working copy is already in use');
    active.add(this.root);
    this.#owns = true;
    // Never follow a symlink out of the engine-owned working area.
    for (const dir of [vaultWorkDirectory(), path.dirname(path.dirname(this.root)), path.dirname(this.root)]) {
      const stat = await statIfPresent(dir);
      if (!stat) break;
      if (!stat.isDirectory()) throw new Error('Invalid Amadeus working copy directory');
    }
    const [manifest, root] = await Promise.all([statIfPresent(this.#manifestFile), statIfPresent(this.root)]);
    if (!manifest && !root) return;
    if (!manifest?.isFile() || !root?.isDirectory()) throw new Error('Incomplete Amadeus working copy. Its files were kept.');
    this.#manifest = parseManifest((await readRegular(this.#manifestFile)).toString('utf8'), this.#ref);
    await this.#refresh();
  }

  async #prepare() {
    await this.start();
    if (!this.#manifest) await this.#pull();
    else if (this.#noteSaved) await this.#refresh();
    this.#before = await scan(this.root, this.#signal);
    for (const rel of new Set([...this.#before.keys(), ...Object.keys(this.#manifest!.files)])) {
      if (this.#before.get(rel) !== this.#manifest!.files[rel]?.hash) this.#carried.add(rel);
    }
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

  async #setFile(root: string, rel: string, file: VaultFileData) {
    await this.#base(file);
    const abs = await checkedPath(root, rel, true);
    await atomicWrite(abs!, file.bytes);
    const { seq, fileId, size, kind, hash } = file;
    this.#manifest!.files[rel] = { seq, fileId, size, kind, hash };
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
      account: this.#ref.account, libraryId: this.#ref.libraryId, location: this.#remote.location,
      cursor, pulledAt: Date.now(), files: Object.create(null),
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
        await this.#setFile(staging, rel, file);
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
    const changed = m.location === this.#remote.location ? await this.#remote.changes(m.cursor) : null;
    if (changed && !changed.reset && !changed.paths.size) {
      if (changed.cursor !== m.cursor) { m.cursor = changed.cursor; await this.#save(); }
      return;
    }
    const current = await scan(this.root, this.#signal);
    const tree = await this.#remote.tree();
    const sameLocation = m.location === this.#remote.location;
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
          const file = await checkedPath(this.root, rel);
          if (!file || vaultHash(await readRegular(file)) !== local) throw new Error('The Amadeus working copy changed while refreshing');
          await fs.unlink(file);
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
      await this.#setFile(this.root, rel, file);
      await this.#save();
    }
    m.pulledAt = Date.now();
    m.cursor = full ? tree.cursor : changed.cursor;
    m.location = this.#remote.location;
    await this.#save();
  }

  async #update(rel: string, bytes: Buffer, base: VaultFileTicket | undefined, result: WorkResult) {
    try {
      const receipt = await this.#remote.write(rel, bytes, base);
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
      const content = mergeText3With(readVaultText(bytes), readVaultText(original), readVaultText(latest.bytes), diff3Merge);
      if (content !== null) merged = Buffer.from(content);
    }
    const abs = await checkedPath(this.root, rel);
    if (!abs || vaultHash(await readRegular(abs)) !== vaultHash(bytes)) throw new Error('The Amadeus working copy changed while saving');
    if (latest && merged) {
      try {
        const receipt = merged.equals(latest.bytes) ? latest : await this.#remote.write(rel, merged, latest);
        if (vaultHash(await readRegular(abs)) !== vaultHash(bytes)) throw new Error('The Amadeus working copy changed while saving');
        await this.#setFile(this.root, rel, { ...receipt, bytes: merged });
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
      try { await this.#remote.write(copy, bytes); }
      catch (error) { if (cleanupConflict(error)) continue; throw error; }
      result.conflicts.push({ path: rel, copy });
      if (vaultHash(await readRegular(abs)) !== vaultHash(bytes)) throw new Error('The Amadeus working copy changed while saving');
      if (latest) await this.#setFile(this.root, rel, latest);
      else {
        await fs.unlink(abs);
        delete this.#manifest!.files[rel];
      }
      await this.#save();
      return;
    }
    throw new Error('No available Amadeus conflict copy name');
  }

  async finish(confirm: ConfirmDelete): Promise<WorkResult> {
    const result: WorkResult = { conflicts: [], pending: [], retained: [...this.#carried] };
    if (!this.#before || !this.#manifest) return result;
    const before = this.#before;
    this.#before = undefined;
    const m = this.#manifest;
    const now = await scan(this.root, this.#signal);
    const changed = [...now].filter(([rel, hash]) => hash !== before.get(rel) && !this.#carried.has(rel));
    const removed = [...before.keys()].filter(rel => !now.has(rel) && !this.#carried.has(rel) && m.files[rel]);
    const hold = (rel: string, error: unknown): boolean => {
      result.pending.push(rel);
      if (error instanceof VaultWorkHttpError && error.status === 410) {
        if (error.body.reverted === true) result.reverted = true;
        else result.deleted = true;
      }
      return !!(result.deleted || result.reverted || this.#signal?.aborted);
    };
    const massDelete = removed.length > Math.max(20, Object.keys(m.files).length / 10);
    for (const [rel, hash] of changed) {
      try {
        this.#signal?.throwIfAborted();
        const abs = await checkedPath(this.root, rel);
        const bytes = abs && await readRegular(abs);
        if (!bytes || vaultHash(bytes) !== hash) throw new Error('The Amadeus working copy changed while saving');
        await this.#update(rel, bytes, m.files[rel], result);
      } catch (error) { if (hold(rel, error)) break; }
    }
    if (result.deleted || result.reverted) return result;
    const confirmed = massDelete && !this.#signal?.aborted ? await confirm(removed.length) : false;
    if (massDelete && !confirmed) { result.pending.push(...removed); return result; }
    for (const rel of removed) {
      try {
        this.#signal?.throwIfAborted();
        const abs = await checkedPath(this.root, rel);
        if (abs && await statIfPresent(abs)) throw new Error('The Amadeus working copy changed while confirming deletion');
        await this.#remote.remove(rel, m.files[rel], confirmed);
        delete m.files[rel];
        await this.#save();
      } catch (error) {
        if (cleanupConflict(error)) result.conflicts.push({ path: rel });
        if (hold(rel, error)) break;
      }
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
