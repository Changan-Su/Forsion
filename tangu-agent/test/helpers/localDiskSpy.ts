/**
 * Records every call of node:fs that names a folder this machine must not touch. Installed from a test file with
 *   vi.mock('node:fs', async (orig) => (await import('./helpers/localDiskSpy.js')).wrapFs(await orig()));
 * (and the same for 'fs', and with wrapPromises for 'node:fs/promises' and 'fs/promises'). The call is let through, so
 * what the engine would have done really happens; a test then finds it here.
 */
export interface DiskTouch { fn: string; path: string; stack: string }
interface State { log: DiskTouch[]; forbidden: Array<(path: string) => boolean>; paused: number }
const KEY = '__localDiskSpy__';
export function diskSpy(): State { return ((globalThis as any)[KEY] ??= { log: [], forbidden: [], paused: 0 }); }

const ONE = ['access', 'appendFile', 'chmod', 'chown', 'cp', 'createReadStream', 'createWriteStream', 'exists', 'lchown', 'link', 'lstat', 'lutimes', 'mkdir', 'mkdtemp', 'open', 'openAsBlob', 'opendir', 'readFile', 'readdir', 'readlink',
  'realpath', 'rename', 'rm', 'rmdir', 'stat', 'statfs', 'symlink', 'truncate', 'unlink', 'utimes', 'watch', 'watchFile', 'writeFile', 'copyFile'];
const NAMES = new Set(ONE.flatMap((n) => [n, `${n}Sync`]));

function look(fn: string, args: unknown[]): void {
  const s = diskSpy();
  if (s.paused || !s.forbidden.length) return;
  for (const a of args.slice(0, 2)) {
    const path = typeof a === 'string' ? a : a instanceof URL ? a.pathname : Buffer.isBuffer(a) ? a.toString() : null;
    if (path && s.forbidden.some((f) => f(path))) s.log.push({ fn, path, stack: String(new Error().stack).split('\n').slice(3).filter((l) => !l.includes('node:internal') && !l.includes('localDiskSpy')).slice(0, 8).join('\n') });
  }
}
function wrapAll(from: any): any {
  const out: any = { ...from };
  for (const name of Object.keys(out)) {
    const fn = out[name];
    if (!NAMES.has(name) || typeof fn !== 'function') continue;
    const wrapped: any = function (this: unknown, ...args: unknown[]) { look(name, args); return fn.apply(this, args); };
    for (const k of Reflect.ownKeys(fn)) if (!['length', 'name', 'prototype'].includes(String(k))) wrapped[k] = fn[k];
    if (typeof fn.native === 'function') wrapped.native = function (...args: unknown[]) { look(`${name}.native`, args); return fn.native(...args); };
    out[name] = wrapped;
  }
  return out;
}
export function wrapPromises(orig: any): any { const out = wrapAll(orig); out.default = wrapAll(orig.default ?? orig); return out; }
export function wrapFs(orig: any): any {
  const out = wrapAll(orig), def = wrapAll(orig.default ?? orig);
  out.promises = def.promises = wrapAll(orig.promises);
  out.default = def;
  return out;
}
