/** The files an account already has on this machine, read once when its sandbox is first filled. They are never changed here. */
import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export interface LocalFile {
  path: string; size: number; stamp: string;
  /** Copies it to `target` and returns the sha256 of what was copied. Throws unless it still is the file that was listed. */
  take(target: string): Promise<string>;
}
export interface LocalFiles { list(): Promise<LocalFile[]>; lateFolder(now: number): string }

/** A path is only a name: between listing and reading, it or a folder above it may have become a link to someone else's file. */
async function take(file: string, id: { dev: bigint; ino: bigint }, target: string): Promise<string> {
  const h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const s = await h.stat({ bigint: true });
    if (!s.isFile() || s.dev !== id.dev || s.ino !== id.ino || await realpath(file) !== file) throw new Error('A file of this account was replaced while it was copied');
    const sum = createHash('sha256');
    await pipeline(h.createReadStream({ autoClose: false, start: 0 }), async function* (data) { for await (const c of data) { sum.update(c); yield c; } }, createWriteStream(target, { mode: 0o600 }));
    return sum.digest('hex');
  } finally { await h.close(); }
}

/** `roots` maps a folder here to where it goes. Links are not followed. A folder that cannot be read stops the copy. */
export function localFiles(roots: Array<{ dir: string; to: string }>): LocalFiles {
  return {
    async list() {
      const out: LocalFile[] = [];
      const walk = async (dir: string, to: string): Promise<void> => {
        const items = await readdir(dir, { withFileTypes: true });
        if (await realpath(dir) !== dir) throw new Error('A folder of this account was replaced while it was read');
        for (const e of items) {
          const file = join(dir, e.name), path = to ? `${to}/${e.name}` : e.name;
          if (e.isDirectory()) await walk(file, path);
          else if (e.isFile()) { const s = await lstat(file, { bigint: true }); out.push({ path, size: Number(s.size), stamp: `${s.size}:${s.mtimeNs}`, take: (target) => take(file, s, target) }); }
        }
      };
      for (const r of roots) {
        // The folder itself could be a link into another account. Missing is fine: the account never had one.
        const top = await lstat(r.dir).catch((e: any) => { if (e?.code === 'ENOENT') return null; throw e; });
        if (top && !top.isDirectory()) throw new Error('A folder of this account is not a real folder');
        if (!top) continue;
        const dir = join(await realpath(dirname(r.dir)), basename(r.dir));
        if (await realpath(r.dir) !== dir) throw new Error('A folder of this account is not a real folder');
        await walk(dir, r.to);
      }
      return out;
    },
    lateFolder: (now) => `Files changed while it was off ${new Date(now).toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.')}`,
  };
}
