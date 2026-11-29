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
}

export interface VaultWorkRemote {
  readonly bytes?: number;
  readonly scope: VaultLibraryScope;
  verifiedMoveFrom?(location: string): boolean;
  checkWriteScope(): Promise<void>;
  tree(): Promise<{ cursor: number; files: Map<string, VaultFile> }>;
  changes(since: number): Promise<{ cursor: number; paths: Set<string>; reset: boolean }>;
  read(path: string, entry?: VaultFile): Promise<VaultFileData | null>;
  write(path: string, bytes: Buffer, base?: VaultFileTicket, guard?: VaultWriteGuard): Promise<VaultFileTicket>;
  remove(path: string, base: VaultFileTicket, confirmed: boolean, guard?: VaultWriteGuard): Promise<void>;
}

export type VaultFileTicket = VaultFile & { fileId: string; scope: VaultLibraryScope };

export type VaultWriteReceipt = Pick<VaultFileTicket, 'fileId' | 'seq' | 'hash'> & { path: string };
export type VaultWriteObserver = (path: string, ticket: (Omit<VaultWriteReceipt, 'path'> & { scope: VaultLibraryScope }) | null) => void;
export type VaultSealReply =
  | { state: 'sealed'; receipts: VaultWriteReceipt[]; uncertain: string[] }
  | { state: 'busy' | 'unsupported' }
  | { state: 'failed'; reason: 'pending' | 'conflict' | 'too-large' | 'scope-changed' | 'write-failed' | 'expired' };

export const vaultSealMessage = (zh: boolean): string => zh
  ? '这个库正在切到本机那份，请稍后再改。'
  : 'This library is switching to its local copy. Try editing it again later.';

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
