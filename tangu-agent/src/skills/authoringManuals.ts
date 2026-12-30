import { createHash } from 'node:crypto';
import { lstatSync, promises as fs, readdirSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { compareReleaseVersions } from '../contracts/releaseVersion.mjs';
import { isMultiAccount } from '../core/accountScope.js';
import { withConfigLock, writeAtomic } from '../core/config.js';
import { tanguHome } from '../core/tanguHome.js';
import { fetchPublic, httpDeadline, readBodyCapped } from '../core/util/publicHttp.js';

const ENDPOINT = 'https://forsion.net/api/website/docs/manuals';
const MAX_FILE = 1024 * 1024;
const MAX_BYTES = 8 * MAX_FILE;
// Quoting JSON as a string can double its byte count. Leave room for the digest and client selections.
const MAX_CACHE = 2 * MAX_BYTES + 64 * 1024;
const SEGMENT = /^(?:0|[1-9]\d{0,8})$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface AuthoringManuals {
  schema: 1;
  edition: string;
  minClient: string;
  maxClient: string;
  files: Record<string, string>;
}

function version(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 48) return false;
  const parts = v.split('+build.');
  const core = parts[0].split('.');
  return core.length === 3 && core.every(n => SEGMENT.test(n)) &&
    (parts.length === 1 || (parts.length === 2 && SEGMENT.test(parts[1])));
}

function host() {
  const match = /^(?:desktop|mobile)\/(.+)$/.exec(process.env.TANGU_HOST_CLIENT ?? '');
  if (isMultiAccount() || !match || !version(match[1])) return null;
  const dir = join(tanguHome(), 'authoring-manuals');
  return { dir, client: match[1], key: join(dir, match[1]) };
}
type Host = NonNullable<ReturnType<typeof host>>;

function validFile(name: string, text: unknown): boolean {
  if (name.length > 160 || !name.endsWith('.md') ||
      typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_FILE) return false;
  const parts = name.replace(/(?:\.en)?\.md$/, '').split('/');
  if (parts.length < 2 || parts.length > 5 || parts.at(-1) === 'skill' || !parts.every(s => SLUG.test(s))) return false;
  return !(parts.length === 2 && parts[1] === 'guide' && /^\s*---[ \t]*[\r\n]/.test(text));
}

const covers = (min: string, client: string, max: string): boolean =>
  compareReleaseVersions(min, client) <= 0 && compareReleaseVersions(client, max) < 0;

// File names are derived solely from verified version bounds. Document names never become filesystem paths.
const canonical = (v: string): string => v.replace(/\+build\.0$/, '');
const fileName = (min: string, max: string): string => `${canonical(min)}--${canonical(max)}.json`;

function verify(body: unknown, etag: unknown, client: string): AuthoringManuals {
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_BYTES ||
      etag !== `"${createHash('sha256').update(body).digest('hex')}"`) throw new Error('Invalid manuals digest');
  const pack: AuthoringManuals = JSON.parse(body);
  if (pack?.schema !== 1 || typeof pack.edition !== 'string' || pack.edition.length > 48 || !SLUG.test(pack.edition) ||
      !version(pack.minClient) || !version(pack.maxClient) || !covers(pack.minClient, client, pack.maxClient) ||
      !pack.files || typeof pack.files !== 'object' || Array.isArray(pack.files)) throw new Error('Invalid manuals catalog');
  const files = Object.entries(pack.files);
  if (files.length > 256 || !files.every(([name, text]) => validFile(name, text)) ||
      !Object.hasOwn(pack.files, 'forsion-plugin/guide.md') ||
      !Object.hasOwn(pack.files, 'forsion-plugin/references/builtin-ui.md')) throw new Error('Invalid manuals content');
  return pack;
}

interface Snapshot {
  pack: AuthoringManuals;
  body: string;
  etag: string;
  priority: number;
  mtime: number;
}

interface Cache {
  best?: Snapshot;
  observed: Map<string, { stamp: string; confirmed: Record<string, number> }>;
}
const stamp = (s: Stats): string => [s.dev, s.ino, s.size, s.ctimeMs, s.mtimeMs].join(':');

// The website digest covers the text. A local checksum also binds the rollback choices to that text.
function selectionHash(etag: string, confirmed: Record<string, number>): string {
  return createHash('sha256').update(JSON.stringify([etag, confirmed])).digest('hex');
}

function matches(name: string, client: string): boolean {
  const [min, max] = name.slice(0, -5).split('--');
  return version(min) && version(max) && name === fileName(min, max) && covers(min, client, max);
}

async function cached({ dir, client }: Host): Promise<Cache> {
  const result: Cache = { observed: new Map() };
  const directory = await fs.lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (!directory) return result;
  if (!directory.isDirectory()) throw new Error('Invalid manuals directory');
  for (const name of await fs.readdir(dir)) {
    if (!matches(name, client)) continue;
    const file = join(dir, name);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MAX_CACHE) throw new Error('Invalid manuals cache');
    const { body, etag, confirmed, checksum } = JSON.parse(UTF8.decode(await fs.readFile(file)));
    const pack = verify(body, etag, client);
    if (fileName(pack.minClient, pack.maxClient) !== name) throw new Error('Invalid manuals range');
    if (!confirmed || typeof confirmed !== 'object' || Array.isArray(confirmed) ||
        !Object.entries(confirmed).every(([v, n]) => version(v) && canonical(v) === v && covers(pack.minClient, v, pack.maxClient) &&
          typeof n === 'number' && Number.isSafeInteger(n) && n > 0)) throw new Error('Invalid manuals selections');
    if (checksum !== selectionHash(etag, confirmed)) throw new Error('Invalid manuals selection checksum');
    result.observed.set(name, { stamp: stamp(stat), confirmed });
    // A rollback can select a lower minimum again. Only borrow by range for an unconfirmed client.
    const priority = confirmed[canonical(client)] ?? 0;
    const { best } = result;
    if (!best || (priority - best.priority || compareReleaseVersions(pack.minClient, best.pack.minClient) ||
        stat.mtimeMs - best.mtime) > 0) {
      result.best = { pack, body, etag, priority, mtime: stat.mtimeMs };
    }
  }
  return result;
}

const reading = new Map<string, Promise<Cache>>();
function read(h: Host): Promise<Cache> {
  const current = reading.get(h.key);
  if (current) return current;
  const pending = cached(h).finally(() => reading.delete(h.key));
  reading.set(h.key, pending);
  return pending;
}

/** Local only. A missing or unverifiable edition leaves the bundled documentation in use. */
export async function readAuthoringManuals(): Promise<AuthoringManuals | null> {
  const h = host();
  if (!h) return null;
  try {
    const pack = (await read(h)).best?.pack;
    // Readers must not mutate the range or text of a concurrent refresh.
    return pack ? { ...pack, files: { ...pack.files } } : null;
  } catch { return null; }
}

async function sync(h: Host): Promise<void> {
  const { best: prior, observed } = await read(h);
  const deadline = httpDeadline(undefined, 10_000);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (prior) headers['If-None-Match'] = prior.etag;
  let page;
  try {
    page = await fetchPublic(`${ENDPOINT}?client=${encodeURIComponent(h.client)}`, {
      method: 'GET', headers, maxRedirects: 0, signal: deadline.signal,
    });
    let etag = page.headers.etag;
    let body: string;
    let pack: AuthoringManuals;
    if (page.status === 304 && prior && (!etag || etag === prior.etag)) {
      ({ etag, body, pack } = prior);
    } else {
      if (page.status !== 200 || page.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
          !etag || !/^"[0-9a-f]{64}"$/.test(etag)) throw new Error('Invalid manuals response');
      const { buf, truncated } = await readBodyCapped(page, MAX_BYTES, deadline.signal);
      if (truncated) throw new Error('Manuals response too large');
      body = UTF8.decode(buf);
      pack = verify(body, etag, h.client);
    }
    if ((prior?.priority && etag === prior.etag) || host()?.key !== h.key) return;
    const name = fileName(pack.minClient, pack.maxClient);
    const next = (prior?.priority ?? 0) + 1;
    const confirmed = { ...observed.get(name)?.confirmed, [canonical(h.client)]: next };
    const text = JSON.stringify({ etag, body, confirmed, checksum: selectionHash(etag, confirmed) });
    if (!Number.isSafeInteger(next) || Buffer.byteLength(text) > MAX_CACHE) throw new Error('Invalid manuals cache');
    await fs.mkdir(h.dir, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(h.dir)).isDirectory()) return;
    // Serialize overlapping ranges and discard stale responses if any candidate changed since the read.
    withConfigLock(join(h.dir, '.catalog'), mine => {
      const names = readdirSync(h.dir).filter(n => matches(n, h.client));
      if (names.length !== observed.size || names.some(n => observed.get(n)?.stamp !== stamp(lstatSync(join(h.dir, n))))) return;
      writeAtomic(join(h.dir, name), text, mine);
    });
  } finally {
    deadline.dispose();
    page?.destroy();
  }
}

const refreshing = new Map<string, Promise<void>>();
const attempts = new Map<string, { at: number; wait: number }>();

/** The engine can run independently of the client. Only the host's version selects a manual. */
export function refreshAuthoringManuals(): Promise<void> {
  const h = host();
  if (!h) return Promise.resolve();
  const running = refreshing.get(h.key);
  if (running) return running;
  const now = Date.now();
  const last = attempts.get(h.key);
  if (last && now >= last.at && now - last.at < last.wait) return Promise.resolve();
  const task = sync(h).then(
    () => { attempts.set(h.key, { at: now, wait: 30 * 60_000 }); },
    () => { attempts.set(h.key, { at: now, wait: 5 * 60_000 }); },
  ).finally(() => refreshing.delete(h.key));
  refreshing.set(h.key, task);
  return task;
}
