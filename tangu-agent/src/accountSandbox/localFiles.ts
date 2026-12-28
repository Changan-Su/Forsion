/** The files an account already has on this machine, read once when its sandbox is first filled. They are never changed here. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export interface LocalFile { path: string; file: string; size: number; stamp: string; sha256(): Promise<string> }
export interface LocalFiles { list(): Promise<LocalFile[]>; lateFolder(now: number): string }

async function sha256(file: string): Promise<string> { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); }

/** `roots` maps a folder here to where it goes. Links are not followed. A folder that cannot be read stops the copy. */
export function localFiles(roots: Array<{ dir: string; to: string }>): LocalFiles {
  return {
    async list() {
      const out: LocalFile[] = [];
      const walk = async (dir: string, to: string, top: boolean): Promise<void> => {
        let entries;
        try { entries = await readdir(dir, { withFileTypes: true }); }
        catch (e: any) { if (top && e?.code === 'ENOENT') return; throw e; }
        for (const e of entries) {
          const file = join(dir, e.name), path = to ? `${to}/${e.name}` : e.name;
          if (e.isDirectory()) await walk(file, path, false);
          else if (e.isFile()) { const s = await lstat(file, { bigint: true }); out.push({ path, file, size: Number(s.size), stamp: `${s.size}:${s.mtimeNs}`, sha256: () => sha256(file) }); }
        }
      };
      for (const r of roots) await walk(r.dir, r.to, true);
      return out;
    },
    // To the second: a second time on the same day must not write over files the account has worked on since.
    lateFolder: (now) => `Files changed while it was off ${new Date(now).toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.')}`,
  };
}
