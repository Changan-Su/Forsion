import { createHash } from 'node:crypto';
import { openSync, closeSync, constants, readSync, realpathSync, fstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { State } from './superAgent.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function projectScope(root: string | null, rel: string) {
  if (
    !root ||
    !rel.endsWith('.md') ||
    rel.length > 400 ||
    rel.split('/').some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]/.test(p))
  )
    throw Error('Invalid note');
  const vault = realpathSync(root);
  const file = join(vault, rel);
  if (realpathSync(file) !== file) throw Error('Linked note');
  const info = statSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > 65536) throw Error('Unsupported note');
  return {
    file,
    scope: hash(vault),
    stamp: hash([vault, rel, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('|')),
    info,
  };
}
export function readProject(root: string | null, rel: string, scope: string, stamp: string, focus = '', skill = '') {
  const item = projectScope(root, rel);
  if (item.scope !== scope || taskKey(item.stamp, focus, skill) !== stamp) throw Error('Changed note');
  const fd = openSync(item.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.ino !== item.info.ino || info.dev !== item.info.dev || info.nlink !== 1)
      throw Error('Changed file');
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    if (n !== info.size || taskKey(projectScope(root, rel).stamp, focus, skill) !== stamp) throw Error('Unstable note');
    return buf.subarray(0, n).toString().slice(0, 3600);
  } finally {
    closeSync(fd);
  }
}
const taskKey = (stamp: string, focus: string, skill = '') =>
  skill
    ? hash(JSON.stringify([stamp, focus.trim(), skill]))
    : focus.trim()
      ? hash(JSON.stringify([stamp, focus.trim()]))
      : stamp;
// Collect metadata only. Wait until saves settle and coalesce identical work.
export function projectEvents(s: State, names: string[], root: string | null, now: number, includeAlternates = false) {
  const events = new Map<string, string>();
  for (const name of names) {
    const p = s.profiles[name],
      m = s.minds[name];
    if (!p?.enabled || !p.project || !m?.scope) continue;
    try {
      const item = projectScope(root, p.project);
      if (item.scope !== m.scope || now - item.info.mtimeMs < 15000) continue;
      const key = taskKey(item.stamp, p.focus, p.reviewSkill);
      if (
        key === m.reviewed ||
        (!includeAlternates && [...events.values()].includes(key)) ||
        s.entries.some((e) => e.event === key)
      )
        continue;
      events.set(name, key);
    } catch {
      /* Missing, moved or unreadable is never interpreted as an empty note. */
    }
  }
  return events;
}
