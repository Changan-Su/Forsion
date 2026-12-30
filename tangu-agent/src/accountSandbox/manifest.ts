/**
 * The list of files of one saved revision: one JSON array per line, sorted by the UTF-8 bytes of the path, every line
 * ending in \n.
 *   ["f", path, executable 0|1, size, sha256, md5]   ["l", path, link text]   ["d", path] (empty folders only)
 * The account server parses the same format; change both sides together.
 *
 * The text comes from a machine its user controls. One bad line rejects the whole list: a partial list would look like
 * deletions, and a path outside the folder, or below a link, would write somewhere else when it is restored.
 */
import { createHash } from 'node:crypto';

export const MAX_FILE_BYTES = 200 * 1024 ** 2;
export const MAX_TOTAL_BYTES = 2 * 1024 ** 3;
export const MAX_FILES = 20_000;
export const MAX_ENTRIES = 40_000;
export const MAX_MANIFEST_BYTES = 16 * 1024 ** 2;
const MAX_PATH_BYTES = 4096;

export type ManifestEntry =
  | { kind: 'f'; path: string; exec: boolean; size: number; sha256: string; md5: string }
  | { kind: 'l'; path: string; target: string }
  | { kind: 'd'; path: string };
export interface Manifest { text: string; digest: string; entries: ManifestEntry[]; files: number; bytes: number }

export class ManifestError extends Error { constructor(readonly code: 'incomplete' | 'invalid' | 'too-many' | 'too-large', message: string) { super(message); this.name = 'ManifestError'; } }

export const contentKey = (e: { sha256: string; md5: string; size: number }): string => `${e.sha256}-${e.md5}-${e.size}`;
export const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');
export const EMPTY_DIGEST = digestOf('');

export function validPath(path: unknown): path is string {
  return typeof path === 'string' && !!path && !path.includes('\0') && Buffer.byteLength(path) <= MAX_PATH_BYTES
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

const line = (e: ManifestEntry): string => `${JSON.stringify(e.kind === 'f' ? ['f', e.path, e.exec ? 1 : 0, e.size, e.sha256, e.md5] : e.kind === 'l' ? ['l', e.path, e.target] : ['d', e.path])}\n`;

function entry(raw: unknown): ManifestEntry {
  const bad = (): never => { throw new ManifestError('invalid', 'The file list contains an entry that is not valid'); };
  if (!Array.isArray(raw) || !validPath(raw[1])) return bad();
  const [kind, path] = raw;
  if (kind === 'f' && raw.length === 6) {
    const [, , exec, size, sha256, md5] = raw;
    if ((exec !== 0 && exec !== 1) || !Number.isSafeInteger(size) || size < 0 || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) || typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5)) return bad();
    if (size > MAX_FILE_BYTES) throw new ManifestError('too-large', 'The file list contains a file that is too large');
    return { kind, path, exec: exec === 1, size, sha256, md5 };
  }
  if (kind === 'l' && raw.length === 3 && typeof raw[2] === 'string' && raw[2] && !raw[2].includes('\0') && Buffer.byteLength(raw[2]) <= MAX_PATH_BYTES) return { kind, path, target: raw[2] };
  if (kind === 'd' && raw.length === 2) return { kind, path };
  return bad();
}

/** `declared` is what the sender says it sent. Both numbers must match, or the list was cut off on the way. */
export function parseManifest(text: string, declared: { entries: unknown; digest: unknown }): Manifest {
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES) throw new ManifestError('too-many', 'The file list is too large');
  const digest = digestOf(text);
  const lines = text.split('\n');
  if (digest !== declared.digest || lines.pop() !== '' || lines.length !== declared.entries) throw new ManifestError('incomplete', 'The file list is incomplete');
  if (lines.length > MAX_ENTRIES) throw new ManifestError('too-many', `At most ${MAX_ENTRIES} files and folders can be saved, this has ${lines.length}`);
  const entries: ManifestEntry[] = [];
  const leaves = new Set<string>();
  let previous: Buffer | null = null, files = 0, bytes = 0;
  for (const raw of lines) {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new ManifestError('invalid', 'The file list contains a line that cannot be read'); }
    const e = entry(parsed);
    // Written again the same way, or the digests on the two sides would describe different lists.
    if (line(e) !== `${raw}\n`) throw new ManifestError('invalid', 'The file list is not in its standard form');
    const name = Buffer.from(e.path);
    if (previous && Buffer.compare(previous, name) >= 0) throw new ManifestError('invalid', 'The file list is not sorted, or names a path twice');
    previous = name;
    for (let at = e.path.indexOf('/'); at > 0; at = e.path.indexOf('/', at + 1)) if (leaves.has(e.path.slice(0, at))) throw new ManifestError('invalid', 'The file list places an entry inside a file or a link');
    leaves.add(e.path);
    if (e.kind === 'f') { files++; bytes += e.size; }
    entries.push(e);
  }
  if (files > MAX_FILES) throw new ManifestError('too-many', `At most ${MAX_FILES} files can be saved, this has ${files}`);
  if (bytes > MAX_TOTAL_BYTES) throw new ManifestError('too-large', `At most ${MAX_TOTAL_BYTES} bytes can be saved, this has ${bytes}`);
  return { text, digest, entries, files, bytes };
}

/**
 * Something that is still in the folder but not in the new list must not look deleted: a file that could not be read this
 * time (`files`), or a folder that is left out from now on (`folders`). Both keep what the revision before had of them.
 */
export function keepEarlier(now: Manifest, before: Manifest, files: string[], folders: string[]): Manifest {
  const exact = new Set(files), below = new Set(folders), have = new Set(now.entries.map((e) => e.path));
  const parents = (path: string): string[] => { const out: string[] = []; for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) out.push(path.slice(0, at)); return out; };
  const kept = before.entries.filter((e) => !have.has(e.path) && ((e.kind !== 'd' && exact.has(e.path)) || parents(e.path).some((p) => below.has(p))));
  if (!kept.length) return now;
  const filled = new Set(kept.flatMap((e) => parents(e.path))); // these are not empty folders any more
  const entries = [...now.entries.filter((e) => e.kind !== 'd' || !filled.has(e.path)), ...kept].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const text = entries.map(line).join('');
  return parseManifest(text, { entries: entries.length, digest: digestOf(text) });
}
