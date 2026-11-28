import { createHash } from 'node:crypto';

export const VAULT_WORK_MAX_BYTES = 1024 ** 3;

export interface VaultFile {
  seq: number;
  hash: string;
  size: number;
  kind: 'page' | 'db' | 'binary';
}

export interface VaultFileData extends VaultFile {
  fileId: string;
  bytes: Buffer;
}

export interface VaultWorkRemote {
  readonly bytes?: number;
  readonly location: string;
  tree(): Promise<{ cursor: number; files: Map<string, VaultFile> }>;
  changes(since: number): Promise<{ cursor: number; paths: Set<string>; reset: boolean }>;
  read(path: string, entry?: VaultFile): Promise<VaultFileData | null>;
  write(path: string, bytes: Buffer, base?: VaultFileTicket): Promise<VaultFileTicket>;
  remove(path: string, base: VaultFileTicket, confirmed: boolean): Promise<void>;
}

export type VaultFileTicket = VaultFile & { fileId: string };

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
    value.split('/').every(segment => segment && segment !== '.' && segment !== '..' &&
      !/[\\\x00-\x1f\x7f]/.test(segment) &&
      (process.platform !== 'win32' || (!/[<>:"|?*]|[ .]$/.test(segment) &&
        !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment))));
}

export function readVaultText(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes) || text.includes('\0')) throw new Error('Invalid utf-8 text');
  return text;
}
