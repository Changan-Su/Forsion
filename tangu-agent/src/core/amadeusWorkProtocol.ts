import { createHash } from 'node:crypto';

export const VAULT_WORK_MAX_BYTES = 1024 ** 3;

export interface VaultFile {
  seq: number;
  hash: string;
  size: number;
  kind: 'page' | 'db' | 'binary';
}

export interface VaultLibraryScope {
  vaultId: string;
  libraryId: string;
  prefix: string;
}

export const vaultScopeKey = ({ vaultId, libraryId, prefix }: VaultLibraryScope): string =>
  JSON.stringify([vaultId, libraryId, prefix]);

export interface VaultFileData extends VaultFileTicket {
  bytes: Buffer;
}

export interface VaultWriteGuard {
  check(): Promise<void>;
  atDestination<T>(scope: VaultLibraryScope, write: () => Promise<T>): Promise<T>;
  publish?: VaultWriteBarrier;
  observe?: VaultWriteObserver;
}

export interface VaultWorkRemote {
  readonly bytes?: number;
  readonly scope: VaultLibraryScope;
  verifiedMoveFrom?(location: string): boolean;
  checkWriteScope(): Promise<void>;
  tree(options?: { signal?: AbortSignal; metadataOnly?: boolean }): Promise<{ cursor: number; files: Map<string, VaultFile> }>;
  changes(since: number): Promise<{ cursor: number; paths: Set<string>; reset: boolean }>;
  read(path: string, entry?: VaultFile): Promise<VaultFileData | null>;
  write(path: string, bytes: Buffer, base?: VaultFileTicket, guard?: VaultWriteGuard): Promise<VaultFileTicket>;
  /** This library lets a single file be removed safely (`remove` refuses it otherwise). Absent = unknown, taken as no. */
  removable?(path: string): boolean;
  remove(path: string, base: VaultFileTicket, confirmed: boolean, guard?: VaultWriteGuard): Promise<void>;
}

export type VaultFileTicket = VaultFile & { fileId: string; scope: VaultLibraryScope };

export type VaultWriteReceipt = Pick<VaultFileTicket, 'fileId' | 'seq' | 'hash'> & { path: string };
export type VaultWriteObserver = (path: string, ticket: (Omit<VaultWriteReceipt, 'path'> & { scope: VaultLibraryScope }) | null, scope?: VaultLibraryScope) => void;
export type VaultWriteBarrier = <T>(scope: VaultLibraryScope, write: () => Promise<T>) => Promise<T>;
export type VaultSealOutcome = 'cancelled' | 'committed';
export type VaultSealReply =
  | { state: 'sealed'; receipts: VaultWriteReceipt[]; uncertain: string[] }
  | { state: 'busy' | 'unsupported' }
  | { state: 'failed'; reason: 'pending' | 'conflict' | 'too-large' | 'scope-changed' | 'write-failed' | 'expired' };

export function vaultSealMessage(zh: boolean, paths: string[] = [], committed = false): string {
  const files = paths.map(p => JSON.stringify(p)).join(zh ? '、' : ', ');
  const unchanged = files ? (zh ? ` ${files} 没有改动。` : ` ${files} did not change.`) : '';
  if (zh) return `什么都没有写入。${unchanged}${committed ? '这个库已经换成本机那份。请在本机库里重新编辑。' : '这个库正在切到本机那份，请在切换完成后或稍后再改。'}`;
  return `Nothing was written.${unchanged} ${committed ? 'This library switched to its local copy. Edit the file in the local library.' : 'This library is switching to its local copy. Try editing it again later, after the switch finishes.'}`;
}

export class VaultCutoverWriteError extends Error {
  constructor(readonly committed = false, paths: string[] = []) { super(vaultSealMessage(false, paths, committed)); }
}

/** 命令的输出像不像被只读的工作副本挡下。 */
export const vaultCutoverDenied = (output: string): boolean => /permission denied|operation not permitted|read-only file system/i.test(output);
export const vaultCutoverShellMessage = (zh: boolean): string => zh
  ? '受保护的在线工作副本是只读的，这个命令没有写入该副本。切换完成后，请在当前库里编辑。'
  : 'The protected online working copy was read-only for this command. Nothing was written to that copy. Edit in the active library after the switch.';

export class VaultWorkScopeChangedError extends Error {
  constructor() { super('The Amadeus library scope changed. The working copy was kept.'); }
}

export class VaultWorkHttpError extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown> = {}) {
    super(status === 410 ? (body.reverted === true ? 'The Amadeus library split was reverted.' : 'The Amadeus library was deleted.') : `Amadeus http ${status}`);
  }
}

export const vaultWorkSizeMessage = (zh: boolean): string => zh
  ? '这个库太大，在线时不能整库交给 Tangu。请先将库落盘到这台设备。'
  : 'This library is too large to download as a working copy. Download it to this device to use it with Tangu.';

export class VaultWorkTooLargeError extends Error {
  constructor() {
    super(vaultWorkSizeMessage(false));
  }
}

export const vaultHash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const validVaultFileId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
export const isVaultSeq = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
export const vaultFileKind = (rel: string): VaultFile['kind'] =>
  /\.md$/i.test(rel) ? 'page' : /\.db$/i.test(rel) ? 'db' : 'binary';

export function validVaultPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && value === value.trim().normalize('NFC') &&
    value.split('/').every(segment => segment && segment !== '.' && segment !== '..' && !/[\\\x00-\x1f\x7f]/.test(segment));
}

export function validLocalVaultPath(value: unknown, platform = process.platform): value is string {
  return validVaultPath(value) && (platform !== 'win32' || value.split('/').every(segment =>
    !/[<>:"|?*]|[ .]$/.test(segment) && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)));
}

export function readVaultText(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes) || text.includes('\0')) throw new Error('Invalid utf-8 text');
  return text;
}
