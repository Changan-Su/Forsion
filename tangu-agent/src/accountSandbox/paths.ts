/**
 * Which computer a path is on, for an account that has a sandbox. Decided by the way it is written and nothing else:
 * looking a path up here first would already be a look at the wrong disk.
 *
 * - The two folders whose content moved, <account>/workspace and <account>/uploads, are the work folder now. Older
 *   conversations still name them.
 * - The rest of the account's folder (agents, skills, memory) stays on this machine.
 * - Everything else is a path of the sandbox, also one that names a folder of this machine. It is just not there.
 */
import { posix, resolve } from 'node:path';
import { accountHome, currentAccountId } from '../core/accountScope.js';
import { sandboxWhere } from './gate.js';

/** The folder of a sandbox that is saved. */
export const WORK_DIR = '/work';

export type Place = { here: string } | { box: string };
const below = (path: string, root: string): string | null => (path === root ? '' : path.startsWith(root + '/') ? path.slice(root.length + 1) : null);

export function placeOf(account: string, cwd: string | undefined, raw: string): Place {
  const home = resolve(accountHome(account)), base = cwd ? toBox(home, cwd) ?? cwd : WORK_DIR;
  const text = raw === '~' || raw.startsWith('~/') ? `/home/user${raw.slice(1)}` : raw;
  const full = posix.normalize(text.startsWith('/') ? text : `${base}/${text}`).replace(/(.)\/+$/, '$1');
  const box = toBox(home, full);
  return box === null ? { here: full } : { box };
}
function toBox(home: string, full: string): string | null {
  const path = posix.normalize(full).replace(/(.)\/+$/, '$1');
  const work = below(path, `${home}/workspace`), uploads = below(path, `${home}/uploads`);
  if (work !== null) return posix.join(WORK_DIR, work);
  if (uploads !== null) return posix.join(WORK_DIR, 'uploads', uploads);
  return below(path, home) === null ? path : null;
}
export const inWork = (path: string): boolean => below(path, WORK_DIR) !== null;
/** As the tools show it: short inside the working directory. */
export const shownPath = (path: string, cwd = WORK_DIR): string => below(path, cwd) || path;

/** The place of a path in the running context, or null while the account's files are on this machine. For whoever would look at the local disk next. */
export function sandboxPlace(raw: string, cwd?: string): Place | null {
  const account = currentAccountId();
  return account && sandboxWhere().kind !== 'local' ? placeOf(account, cwd, raw) : null;
}
/** Whether the text a tool writes goes to the sandbox, where the storage limit of this machine does not count. */
export function writesInSandbox(tool: string, args: Record<string, unknown>, cwd?: string): boolean {
  if (!['write_file', 'edit_file', 'multi_edit'].includes(tool)) return false;
  const place = sandboxPlace(String(args.path ?? ''), cwd);
  return !!place && 'box' in place;
}
