/**
 * The few things that still run on this machine and need files of the sandbox, or the other way round: scripts of plugins,
 * transcription, skill folders. Files are copied for the one call and removed afterwards; nothing here is a second home.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { accountHome } from '../core/accountScope.js';
import type { SandboxAccess } from './access.js';
import { BoxRefusal, WORK_DIR, type AccountBox } from './box.js';
import { MAX_FILE_BYTES } from './manifest.js';
import { placeOf } from './paths.js';

const SKILL_BYTES = 20 << 20, SKILL_FILES = 500;
const digest = async (file: string): Promise<string> => { const h = createHash('sha256'); await pipeline(createReadStream(file), h); return h.digest('hex'); };
const plain = (name: string): string => name.replace(/[^\p{L}\p{N}._-]/gu, '_').replace(/^\.+/, '').slice(0, 100) || 'file';

/** Regular files below a folder; links are left out. */
function filesOf(root: string, limit: { files: number; bytes: number }): Array<{ rel: string; run: boolean }> {
  const out: Array<{ rel: string; run: boolean }> = [];
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!['.git', 'node_modules', '__pycache__'].includes(e.name)) walk(next); continue; }
      if (!e.isFile()) continue;
      const st = lstatSync(join(root, next));
      if ((limit.bytes -= st.size) < 0 || --limit.files < 0) throw new Error('the folder is too large to be copied');
      out.push({ rel: next, run: !!(st.mode & 0o111) });
    }
  };
  walk('');
  return out;
}

/** Copied again at every use: the original is here, and what was changed in the copy does not count. */
export async function stageSkill(access: SandboxAccess, dir: string, name: string, signal?: AbortSignal): Promise<string> {
  try {
    const files = filesOf(dir, { files: SKILL_FILES, bytes: SKILL_BYTES });
    if (!files.some((f) => f.rel !== 'SKILL.md')) return '(only this manual, no other files)';
    const target = `/opt/skills/${plain(name.replace(/^local:/, '').replace(/^plugin\//, ''))}`;
    await access.use((box) => box.tool('unpack', { path: target, files: files.map((f) => [f.rel, readFileSync(join(dir, f.rel)).toString('base64'), f.run]) }, { answerMs: 60_000, signal }), { changes: false });
    return `${target} (a copy on your cloud computer, made for this use; changes in it are not kept)`;
  } catch (e) {
    signal?.throwIfAborted();
    return `(not available: ${access.explain(e).replace(/^Error: /, '')} The scripts and references of this skill cannot be used now.)`;
  }
}

/** Fetches a file of the sandbox for one call of a tool that reads from this machine. `folder` belongs to the account. */
export async function withLocalCopy(access: SandboxAccess, folder: string, path: string, work: (file: string) => Promise<string>, signal?: AbortSignal): Promise<string> {
  const dir = join(folder, `copy-${randomUUID()}`), file = join(dir, plain(basename(path)));
  await mkdir(dir, { recursive: true });
  try {
    await access.use(async (box) => { await fetchFile(box, path, file, signal); }, { changes: false });
    return await work(file);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
async function fetchFile(box: AccountBox, path: string, file: string, signal?: AbortSignal): Promise<void> {
  const st = await box.tool<{ kind: string; size: number }>('stat', { path }, { signal });
  if (st.kind !== 'file') throw new BoxRefusal(`${path} is not a file`, 'FAILED');
  if (st.size > MAX_FILE_BYTES) throw new BoxRefusal(`${path} is too large (${Math.round(st.size / 1e6)} MB)`, 'TOO_LARGE');
  await box.download(path, file, MAX_FILE_BYTES, signal);
  if ((await stat(file)).size !== st.size) throw new BoxRefusal(`${path} changed while it was copied`, 'CHANGED');
}

/**
 * Runs a script of a plugin, which stays on this machine, with files of the sandbox. Arguments that name an existing file
 * there get a copy; other paths of the sandbox become places in a temporary folder. What is in that folder afterwards goes
 * to /work/plugin-output/, and the folder goes away.
 */
export async function withScriptFiles(access: SandboxAccess, account: string, cwd: string, args: string[], run: (cwd: string, args: string[]) => Promise<string>, signal?: AbortSignal): Promise<string> {
  const id = randomUUID().slice(0, 8), dir = join(accountHome(account), `.plugin-files-${id}`), given = join(dir, 'given'), made = join(dir, 'made');
  await mkdir(given, { recursive: true }); await mkdir(made, { recursive: true });
  try {
    const copies: Array<{ rel: string; file: string; was: string }> = [];
    const local = await access.use(async (box) => {
      const out: string[] = [];
      for (const [i, arg] of args.entries()) {
        const [, flag = '', value = arg] = /^(--?[A-Za-z0-9][\w-]*=)(.*)$/s.exec(arg) ?? [];
        const place = !value || value.startsWith('-') || value.length > 1000 || /[\n\0]|^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? null : placeOf(account, cwd, value);
        if (!place || !('box' in place)) { out.push(arg); continue; }
        const kind = await box.tool<{ kind: string }>('stat', { path: place.box }, { signal }).then((s) => s.kind, (e) => { if (e instanceof BoxRefusal && e.code !== 'FAILED') return null; throw e; });
        if (kind === 'file') {
          const copy = join(given, String(i), plain(posix.basename(place.box)));
          await mkdir(join(copy, '..'), { recursive: true });
          await fetchFile(box, place.box, copy, signal);
          copies.push({ rel: `${i}/${basename(copy)}`, file: copy, was: await digest(copy) });
          out.push(flag + copy);
        } else if (kind === null && !/^[~/]/.test(value)) out.push(arg); // a word, or a new file: the script starts in the temporary folder
        else {
          const rel = posix.relative(cwd, place.box), target = join(made, rel.startsWith('..') ? plain(posix.basename(place.box)) : rel);
          await mkdir(kind === 'dir' ? target : join(target, '..'), { recursive: true });
          out.push(flag + target);
        }
      }
      return out;
    }, { changes: false });
    const result = await run(made, local);
    // A script may also have changed a file it was given: that is a result too.
    for (const c of copies) if (await digest(c.file).catch(() => c.was) !== c.was) { const to = join(made, 'changed-input', c.rel); await mkdir(dirname(to), { recursive: true }); await rename(c.file, to); }
    const files = filesOf(made, { files: 2000, bytes: 1 << 30 });
    const target = `${WORK_DIR}/plugin-output/${id}`;
    if (files.length) await access.use(async (box) => { for (const f of files) await box.put(`plugin-output/${id}/${f.rel}`, join(made, f.rel)); }, { changes: true });
    // The script talks about the temporary folder; the model must only see where things are now.
    const text = result.split(made).join(target).split(given).join('(copy of the given file)');
    return files.length ? `${text}\n--- files ---\nThe script wrote ${files.length} file(s), now on your cloud computer:\n${files.slice(0, 50).map((f) => `${target}/${f.rel}`).join('\n')}${files.length > 50 ? `\n…and ${files.length - 50} more` : ''}` : text;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
