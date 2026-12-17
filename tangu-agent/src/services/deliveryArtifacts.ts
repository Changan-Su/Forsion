import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { ToolContext } from '../tools/toolTypes.js';

// Installed only on the selected built-in's execution context. Neither tool
// arguments nor text returned from an executor can create a capture receipt.
export const deliveryHooks = Symbol('delivery');
export type Capture = { source: 'browser_capture' | 'desk_preview'; digest: string; target: string; path?: string };
type Hooks = { [deliveryHooks]?: { capture?: (frame: Capture) => void; digest?: boolean } };
export const deliveryHook = (ctx: ToolContext) => (ctx as ToolContext & Hooks)[deliveryHooks];
export const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

const MAX_BYTES = 16 * 1024 * 1024;
// Bound reads even when a file grows after stat. Never reopen a path supplied
// by a history record or tool response.
export async function openedDigest(file: FileHandle, expected?: string): Promise<string | undefined> {
  const before = await file.stat();
  if (!before.isFile() || !before.size || before.size > MAX_BYTES) return;
  const buf = Buffer.allocUnsafe(Math.min(before.size, 65536));
  const hash = createHash('sha256');
  const known = expected && createHash('sha1');
  for (let at = 0; at < before.size;) {
    const { bytesRead } = await file.read(buf, 0, Math.min(buf.length, before.size - at), at);
    if (!bytesRead) return;
    hash.update(buf.subarray(0, bytesRead));
    if (known) known.update(buf.subarray(0, bytesRead));
    at += bytesRead;
  }
  const after = await file.stat();
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) return;
  if (known && known.digest('hex') !== expected) return;
  return hash.digest('hex');
}

export async function localDigest(path: string, expected?: string): Promise<string | undefined> {
  try {
    const st = await fs.lstat(path);
    if (!st.isFile() || st.nlink !== 1) return;
    const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const actual = await file.stat();
      if (actual.dev === st.dev && actual.ino === st.ino) return await openedDigest(file, expected);
    } finally { await file.close(); }
  } catch { /* unavailable means no evidence */ }
}

export function imageDigest(url?: string): string | undefined {
  if (!url || url.length > 24_000_000 || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(url)) return;
  const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  if (bytes.length) return digest(bytes);
}
