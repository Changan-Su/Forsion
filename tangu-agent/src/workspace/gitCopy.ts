/**
 * The git side of a workspace task.
 *
 * Three repositories take part:
 *   - the owner's repository, with their remotes and credentials;
 *   - `copy`, where the task works. Commands of the task can write all of it, `.git` included, so its configuration, hooks
 *     and attributes belong to whoever steers the task;
 *   - `import.git`, a bare repository only the engine writes.
 *
 * git run by the engine never opens the repository in `copy` once the task has started. The commits leave it as one bundle file,
 * written by a git inside the sandbox, and are checked into `import.git`. On a computer without a sandbox the engine compares the
 * files of `copy` with an index and a repository of its own, so what `copy/.git` says does not matter there either. Numbers shown
 * to the owner come from `import.git`, and only a commit pinned there reaches the owner's repository.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { gitExecutable, GIT_SCRUBBED_ENV } from '../services/gitExec.js';
import { readGit, runWithRemoteCredentials } from '../services/gitActions.js';
import { runBoundedProcess, type BoundedProcessResult } from '../utils/boundedProcess.js';
import { diskUse, type WorkspaceSandbox } from '../sandbox/workspaceSandbox.js';
import { untrustedRisks } from '../services/gitTrust.js';
import { isGitName } from './runs.js';
import { clip, visible } from './taskText.js';

export interface GitCopy { copy: string; base: string; /** The owner's branch at that moment; empty when detached. */ branch: string }
export interface WorkspaceChange { files: number; added: number; removed: number; /** Relative paths, at most 50. */ names: string[] }

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MAX_BUNDLE_BYTES = 512 * 1024 * 1024;
/** Applies to every git call here, whatever the repository says. */
const SAFE_CONFIG = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'submodule.recurse=false', 'fetch.recurseSubmodules=false', 'push.recurseSubmodules=no',
  'gc.auto=0', 'maintenance.auto=false', 'protocol.ext.allow=never'];
export const importRepo = (dir: string): string => path.join(dir, 'import.git');

/** Local git without the owner's global settings: no filters, templates, signing or aliases take part. */
async function plainGit(args: string[], opts: { cwd: string; timeoutMs?: number; signal?: AbortSignal; maxOutputBytes?: number; input?: string; env?: Record<string, string> }): Promise<BoundedProcessResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ATTR_NOSYSTEM: '1', LANGUAGE: 'en' };
  for (const key of Object.keys(env)) if (GIT_SCRUBBED_ENV.includes(key) || /^GIT_(CONFIG_(COUNT|KEY_|VALUE_|PARAMETERS)|EXTERNAL_DIFF|SSH|ASKPASS|TEMPLATE_DIR|TRACE)/.test(key)) delete env[key];
  Object.assign(env, opts.env);
  return runBoundedProcess(gitExecutable(), ['--no-pager', ...SAFE_CONFIG.flatMap((c) => ['-c', c]), ...args], {
    cwd: opts.cwd, env, timeoutMs: opts.timeoutMs ?? 60_000, signal: opts.signal, input: opts.input, maxOutputBytes: opts.maxOutputBytes ?? 256 * 1024,
  });
}
async function git(what: string, args: string[], opts: Parameters<typeof plainGit>[1]): Promise<string> {
  const r = await plainGit(args, opts);
  if (r.code !== 0 || r.reason) throw new Error(`git could not ${what}${r.reason ? ` (${r.reason})` : ''}: ${r.stderr.trim().slice(-400)}`);
  return r.stdout.trim();
}

/** The root of a repository, not a folder inside one. */
export async function isGitRoot(folder: string): Promise<boolean> {
  if (!(await fs.lstat(path.join(folder, '.git')).catch(() => null))) return false;
  const r = await readGit(folder, ['rev-parse', '--verify', 'HEAD^{commit}'], { timeoutMs: 10_000 }).catch(() => null);
  return r?.code === 0;
}
/** undefined = not known. Looking at the files can run programs the repository names (filters, fsmonitor); that waits until the owner trusted it. */
export async function isGitDirty(folder: string): Promise<boolean | undefined> {
  if (await untrustedRisks(folder, 'read').catch(() => true)) return undefined;
  const r = await readGit(folder, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all'], { timeoutMs: 20_000 }).catch(() => null);
  return r && r.code === 0 && !r.reason ? r.stdout.trim() !== '' : undefined;
}

/**
 * A separate clone of the last commit: no shared objects, no remote, no credentials, no uncommitted work. Installed
 * dependencies are copied next to it, because the task has no network to install them.
 */
export async function prepareGitCopy(input: { source: string; dir: string; author: string; branch: string; signal?: AbortSignal }): Promise<GitCopy> {
  const { source, dir, signal } = input;
  const long = { cwd: dir, timeoutMs: 10 * 60_000, signal };
  const inner = importRepo(dir);
  const copy = path.join(dir, 'copy');
  // --no-local goes through the transport, so nothing is hard-linked or borrowed from the source.
  const clone = ['clone', '--quiet', '--no-local', '--single-branch', '--no-tags', '--no-recurse-submodules', '--template='];
  await git('read the repository', [...clone, '--bare', '--', source, inner], long);
  await git('forget the source', ['remote', 'remove', 'origin'], { cwd: inner });
  const base = await git('find the last commit', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: inner });
  const head = await plainGit(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: inner });
  await git('make the copy', [...clone, '--no-checkout', '--', inner, copy], long);
  await git('forget the source', ['remote', 'remove', 'origin'], { cwd: copy });
  const who = [['user.name', input.author.replace(/[\r\n<>]/g, ' ').trim() || 'Agent'], ['user.email', 'agent@workspace.invalid'], ['commit.gpgSign', 'false'], ['core.hooksPath', '/dev/null']];
  for (const cwd of [copy, inner]) for (const [key, value] of who) await git('set up the copy', ['config', key, value], { cwd });
  await git('check out the files', ['checkout', '--quiet', '--force', '-B', input.branch, base], { ...long, cwd: copy });
  // Files that were copied next to the commit are no change of the task, also where the repository does not ignore them.
  const extra = (await copyDependencies(source, copy, signal)).map((rel) => `/${rel.split(path.sep).join('/').replace(/[\\*?[\] ]/g, '\\$&')}/\n`).join('');
  for (const info of [path.join(copy, '.git', 'info'), path.join(inner, 'info')]) { await fs.mkdir(info, { recursive: true }); await fs.writeFile(path.join(info, 'exclude'), extra); }
  return { copy, base, branch: head.code === 0 ? head.stdout.trim() : '' };
}

async function dependencyFolders(source: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    for (const e of await fs.readdir(path.join(source, rel), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || found.length >= 40) continue; // a linked node_modules is not followed
      if (e.name === 'node_modules') found.push(path.join(rel, e.name));
      else if (depth < 3 && !e.name.startsWith('.')) await walk(path.join(rel, e.name), depth + 1);
    }
  };
  await walk('', 0);
  return found;
}
/** Bytes below the folders. Throws when that cannot be told: a copy of unknown size is not started. */
export async function folderBytes(dirs: string[]): Promise<number> {
  if (!dirs.length) return 0;
  const measured = process.platform === 'win32' ? null : await diskUse(dirs);
  if (measured !== null) return measured;
  let sum = 0;
  const queue = [...dirs];
  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) queue.push(at); else sum += (await fs.lstat(at)).size;
    }
  }
  return sum;
}
/** What a copy will take, before anything is copied: the history twice (import.git and the copy), the files of the last commit, the dependencies. */
export async function copyBytes(source: string): Promise<number> {
  const [counted, listed] = [await readGit(source, ['count-objects', '-v'], { timeoutMs: 20_000 }), await readGit(source, ['ls-tree', '-r', '-l', '-z', '--full-tree', 'HEAD'], { timeoutMs: 60_000, maxOutputBytes: 128 * 1024 * 1024 })];
  if (counted.code !== 0 || listed.code !== 0 || listed.reason) throw new Error('The size of the repository could not be measured');
  const history = [...counted.stdout.matchAll(/^size(?:-pack)?: (\d+)$/gm)].reduce((n, m) => n + Number(m[1]) * 1024, 0);
  const files = listed.stdout.split('\0').reduce((n, line) => n + (Number(/^\S+ blob \S+ +(\d+)\t/.exec(line)?.[1]) || 0), 0);
  return history * 2 + files + await folderBytes((await dependencyFolders(source)).map((rel) => path.join(source, rel)));
}

/** `node_modules` folders of the project and its packages, copy-on-write where the disk can. Missing ones are no error: installing asks the owner. */
async function copyDependencies(source: string, copy: string, signal?: AbortSignal): Promise<string[]> {
  const copied: string[] = [];
  for (const rel of await dependencyFolders(source)) {
    if (signal?.aborted) break;
    const parent = path.join(copy, path.dirname(rel));
    if (!(await fs.stat(parent).catch(() => null))?.isDirectory() || await fs.lstat(path.join(copy, rel)).catch(() => null)) continue;
    const args = process.platform === 'darwin' ? ['-c', '-R'] : ['--reflink=auto', '-R'];
    if (process.platform === 'win32') { await fs.cp(path.join(source, rel), path.join(copy, rel), { recursive: true, verbatimSymlinks: true }).catch(() => {}); copied.push(rel); continue; }
    const r = await runBoundedProcess('/bin/cp', [...args, path.join(source, rel), path.join(copy, rel)], { timeoutMs: 5 * 60_000, signal });
    if (r.code !== 0) await fs.rm(path.join(copy, rel), { recursive: true, force: true }); // half a folder is worse than none
    else copied.push(rel);
  }
  return copied;
}

/** A git inside the sandbox. A stop ends it and rejects; the sandbox takes care of what it started. */
async function collect(child: ChildProcess, timeoutMs: number, signal: AbortSignal | undefined): Promise<{ code: number | null; text: string }> {
  let text = '';
  child.stdin?.end();
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (d) => { if (text.length < 64 * 1024) text += d; });
  return await new Promise((resolve, reject) => {
    const give = (why: string): void => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } } reject(new Error(why)); };
    const timer = setTimeout(() => give('Reading the commits took too long'), timeoutMs);
    const onAbort = (): void => give('The task was stopped');
    const over = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    child.once('error', (e) => { over(); reject(e); });
    child.once('close', (code) => { over(); resolve({ code, text }); });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

/**
 * Brings the commits of the copy into `import.git`. Everything that reads the copy runs in the sandbox; what comes back is one
 * commit id and one file, both checked here. Returns null when the task has not committed anything.
 */
export async function importCommits(input: { sandbox: WorkspaceSandbox; dir: string; base: string; signal?: AbortSignal }): Promise<string | null> {
  const { sandbox, dir, base, signal } = input;
  const head = await collect(sandbox.spawn(['git', 'rev-parse', '--verify', 'HEAD^{commit}']), 60_000, signal);
  const sha = head.text.trim().split('\n').pop() ?? '';
  if (head.code !== 0 || !SHA.test(sha)) throw new Error('The workspace has no readable commit');
  if (sha === base) return null;
  const inside = path.join(sandbox.scratch, `commits-${sha.slice(0, 12)}.bundle`);
  const made = await collect(sandbox.spawn(['git', 'bundle', 'create', '--quiet', inside, 'HEAD', `^${base}`]), 5 * 60_000, signal);
  if (made.code !== 0) throw new Error(`The commits could not be read: ${made.text.trim().slice(-400)}`);
  await sandbox.stopCommands(); // nothing of the task may still be writing while the file is taken over
  const bundle = path.join(dir, 'incoming.bundle');
  const file = await fs.open(inside, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1) throw new Error('The commits could not be read');
    if (st.size > MAX_BUNDLE_BYTES) throw new Error('The commits are too large to hand over');
    await fs.writeFile(bundle, await file.readFile());
  } finally { await file.close(); await fs.rm(inside, { force: true }).catch(() => {}); }
  const inner = importRepo(dir);
  const ref = `refs/task/${sha}`;
  try {
    await git('check the commits', ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', bundle, `+HEAD:${ref}`], { cwd: inner, signal, timeoutMs: 5 * 60_000 });
  } finally { await fs.rm(bundle, { force: true }); }
  if (await git('check the commits', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: inner, signal }) !== sha) throw new Error('The commits changed while they were being read');
  if ((await plainGit(['merge-base', '--is-ancestor', base, sha], { cwd: inner, signal })).code !== 0) throw new Error('The commits do not build on the version this task started from. Rebase them onto it first.');
  // Fetching from a bundle does not check objects. A malformed tree or a .gitmodules that carries a command stops here, before the owner is asked.
  const pack = path.join(dir, 'checked');
  try {
    const name = await git('check the commits', ['pack-objects', '--quiet', '--revs', pack], { cwd: inner, signal, input: `${sha}\n^${base}\n`, timeoutMs: 5 * 60_000 });
    await git('accept these commits', ['index-pack', '--strict', '-o', `${pack}.idx`, `${pack}-${name}.pack`], { cwd: inner, signal, timeoutMs: 5 * 60_000 });
  } finally {
    for (const f of await fs.readdir(dir)) if (f.startsWith('checked')) await fs.rm(path.join(dir, f), { force: true });
  }
  return sha;
}

/**
 * The files of the copy, seen by a repository and an index of the engine. The repository in the copy is not opened: neither its
 * configuration nor what that includes has a say. `.gitattributes` in the files may still name a filter, but none is defined here.
 */
async function withEngineIndex<T>(dir: string, from: string, signal: AbortSignal | undefined, use: (run: (what: string, args: string[], maxOutputBytes?: number) => Promise<string>, tree: string) => Promise<T>): Promise<T> {
  const index = path.join(dir, `index-${randomUUID()}`);
  const env = { GIT_DIR: importRepo(dir), GIT_WORK_TREE: path.join(dir, 'copy'), GIT_INDEX_FILE: index };
  const run = (what: string, args: string[], maxOutputBytes?: number): Promise<string> => git(what, args, { cwd: env.GIT_WORK_TREE, env, signal, timeoutMs: 5 * 60_000, maxOutputBytes });
  try {
    await run('read the start', ['read-tree', from]);
    await run('collect the changes', ['add', '-A']);
    return await use(run, await run('collect the changes', ['write-tree']));
  } finally { for (const f of [index, `${index}.lock`]) await fs.rm(f, { force: true }); }
}

/** For a task without a command line: commits its files on top of `from` straight into `import.git`. */
export async function commitFiles(input: { dir: string; base: string; from: string; message: string; signal?: AbortSignal }): Promise<string | null> {
  const { dir, base, from, signal } = input;
  return withEngineIndex(dir, from, signal, async (run, tree) => {
    if (tree === await run('read the start', ['rev-parse', '--verify', `${from}^{tree}`])) return from === base ? null : from;
    const sha = await run('commit the changes', ['commit-tree', '-p', from, '-m', input.message.trim() || 'Changes', tree]);
    await run('commit the changes', ['update-ref', `refs/task/${sha}`, sha]);
    return sha;
  });
}

/** Commits what the task left in its files, inside the sandbox. */
export async function commitLeftovers(input: { sandbox: WorkspaceSandbox; message: string; signal?: AbortSignal }): Promise<void> {
  const inside = async (args: string[]): Promise<{ code: number | null; text: string }> => collect(input.sandbox.spawn(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]), 5 * 60_000, input.signal);
  const added = await inside(['add', '-A']);
  if (added.code !== 0) throw new Error(`The changes could not be collected: ${added.text.trim().slice(-400)}`);
  if ((await inside(['diff', '--cached', '--quiet', '--no-ext-diff'])).code === 0) return;
  const made = await inside(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', input.message.trim() || 'Changes']);
  if (made.code !== 0) throw new Error(`The changes could not be committed: ${made.text.trim().slice(-400)}`);
}

/** Does the copy hold anything that is not in commit `sha`? For a task that is over. Whatever cannot be told counts as yes. */
export async function differsFrom(dir: string, sha: string): Promise<boolean> {
  try {
    // git looks into a repository inside the copy with that repository's own configuration, so such a copy is not compared.
    const queue = [path.join(dir, 'copy')];
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      for (const e of await fs.readdir(at, { withFileTypes: true })) {
        if (isGitName(e.name)) { if (at === path.join(dir, 'copy') && e.name === '.git') continue; return true; }
        if (e.isDirectory()) queue.push(path.join(at, e.name));
      }
    }
    return await withEngineIndex(dir, sha, undefined, async (run, tree) => tree !== await run('read the commit', ['rev-parse', '--verify', `${sha}^{tree}`]));
  } catch { return true; }
}

/** What differs from the start, for the model. `head` = what was committed so far. */
export async function showChanges(input: { sandbox: WorkspaceSandbox | null; dir: string; base: string; head?: string; path?: string; signal?: AbortSignal }): Promise<string> {
  const { sandbox, dir, base, signal } = input;
  const only = input.path ? ['--', `:(literal)${input.path}`] : [];
  const plain = ['--no-color', '--no-ext-diff', '--no-textconv'];
  const out: string[] = [];
  if (sandbox) {
    for (const args of [['status', '--short', '--untracked-files=all', ...only], ['diff', ...plain, base, ...only]]) {
      const r = await collect(sandbox.spawn(['git', '--no-pager', '-c', 'core.fsmonitor=false', ...args]), 120_000, signal);
      if (r.code !== 0) throw new Error(`git could not compare the versions: ${r.text.trim().slice(-400)}`);
      out.push(r.text.trim());
    }
  } else {
    await withEngineIndex(dir, input.head ?? base, signal, async (run) => {
      for (const args of [['diff', '--cached', '--name-status', ...plain, input.head ?? base, ...only], ['diff', '--cached', ...plain, base, ...only]]) out.push(await run('compare the versions', args, 4 * 1024 * 1024));
    });
  }
  return out[0] || out[1] ? `Files not committed yet:\n${out[0] || '(none)'}\n\nAll changes since the start:\n${out[1] || '(none)'}` : 'Nothing has changed.';
}

export const commitTree = (dir: string, sha: string, signal?: AbortSignal): Promise<string> => git('read the commit', ['rev-parse', '--verify', `${sha}^{tree}`], { cwd: importRepo(dir), signal });

/** What a push would change, counted by the engine. Files that run on their own elsewhere come first, so a cut list still shows them. */
export async function describeChange(dir: string, base: string, sha: string, signal?: AbortSignal): Promise<WorkspaceChange> {
  const out = await git('compare the versions', ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, sha], { cwd: importRepo(dir), signal, maxOutputBytes: 8 * 1024 * 1024, timeoutMs: 120_000 });
  const rows = out.split('\0').filter(Boolean).map((line) => { const [added, removed, ...name] = line.split('\t'); return { added: Number(added) || 0, removed: Number(removed) || 0, name: name.join('\t') }; });
  const rank = (name: string): number => (/^(\.github|\.gitlab|\.circleci|\.husky)\/|(^|\/)(\.gitlab-ci\.yml|\.gitmodules|\.gitattributes|package\.json|Makefile)$/.test(name) ? 0 : 1);
  return {
    files: rows.length, added: rows.reduce((n, r) => n + r.added, 0), removed: rows.reduce((n, r) => n + r.removed, 0),
    names: rows.map((r) => r.name).sort((a, b) => rank(a) - rank(b)).slice(0, 50).map((name) => visible(name)),
  };
}
/** The message of the commit, or one line per commit when there are several. They were written by the task. */
export async function describeCommits(dir: string, base: string, sha: string, signal?: AbortSignal): Promise<string> {
  const log = (...args: string[]): Promise<string> => git('read the commits', ['log', '--no-color', '--no-decorate', '--no-show-signature', '--no-notes', '--no-mailmap', ...args, `${base}..${sha}`], { cwd: importRepo(dir), signal });
  const count = Number(await git('read the commits', ['rev-list', '--count', `${base}..${sha}`], { cwd: importRepo(dir), signal }));
  if (count === 1) return clip(visible(await log('--format=%B'), true).trim(), 1000);
  const lines = (await log('--max-count=20', '--format=%h %s')).split('\n').map((l) => clip(visible(l), 200));
  return [...lines, ...(count > lines.length ? [`… +${count - lines.length}`] : [])].join('\n');
}

/** null = usable. The remote's own default branch is checked again at push time, when the remote is asked. */
export function branchNameProblem(name: string, ownerBranch: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) || /\.\.|\/\/|\/\.|\.lock(\/|$)|[./]$/.test(name)) return 'Use letters, digits, ".", "_", "-" and "/" in the branch name.';
  if (/^(main|master|trunk|develop|HEAD)$/i.test(name) || name.toLowerCase() === ownerBranch.toLowerCase()) return `"${name}" is a shared branch. Choose a new branch name for this work.`;
  return null;
}

/** Remote URLs can carry a password, and git repeats them in errors. */
const redactUrl = (text: string): string => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1');

export interface PushTarget { remote: string; /** What git will use. May carry a password: only compared, never shown. */ url: string; /** For the owner. */ shown: string }
/** Where a push from the owner's repository would go right now. Asks for no credentials. */
export async function pushTarget(source: string, ownerBranch: string): Promise<PushTarget> {
  const ask = async (...args: string[]): Promise<string> => { const r = await readGit(source, args, { timeoutMs: 10_000 }); return r.code === 0 ? r.stdout.trim() : ''; };
  const remotes = (await ask('remote')).split('\n').filter(Boolean);
  const preferred = [ownerBranch && await ask('config', '--get', `branch.${ownerBranch}.pushRemote`), await ask('config', '--get', 'remote.pushDefault'), ownerBranch && await ask('config', '--get', `branch.${ownerBranch}.remote`), 'origin', remotes.length === 1 ? remotes[0] : ''];
  const remote = preferred.find((r): r is string => !!r && remotes.includes(r) && !r.startsWith('-'));
  if (!remote) throw new Error('The repository has no remote to push to');
  const urls = (await ask('remote', 'get-url', '--push', '--all', remote)).split('\n').filter(Boolean);
  if (urls.length !== 1) throw new Error(urls.length ? 'The remote has more than one push address, so one approval cannot cover them' : 'The address of the remote could not be read');
  const plain = /^[a-z][a-z0-9+.-]*:\/\//i.test(urls[0]) ? redactUrl(urls[0]).replace(/[?#].*$/, '') : urls[0];
  return { remote, url: urls[0], shown: clip(visible(plain.startsWith(os.homedir() + path.sep) ? `~${plain.slice(os.homedir().length)}` : plain), 300) };
}
/** What the owner approved is no longer what would happen. Nothing was pushed. */
export class PushChanged extends Error {}

/**
 * Runs after the owner approved exactly this commit, branch and address. The commit is taken from `import.git` into a ref of its own in
 * the owner's repository and pushed from there, with the owner's own remote and credentials. The branch must not exist yet.
 */
export async function pushCommit(input: { source: string; dir: string; id: string; sha: string; branch: string; ownerBranch: string; target: PushTarget; signal?: AbortSignal }): Promise<void> {
  const { source, dir, id, sha, branch, signal } = input;
  const { remote, url } = input.target;
  const problem = !SHA.test(sha) ? 'Invalid commit' : branchNameProblem(branch, input.ownerBranch);
  if (problem) throw new Error(problem);
  const same = async (): Promise<void> => {
    signal?.throwIfAborted();
    const now = await pushTarget(source, input.ownerBranch);
    if (now.remote !== remote || now.url !== url) throw new PushChanged('The address of the remote changed');
  };
  await same(); // before anything asks for credentials
  const listed = await runWithRemoteCredentials(source, url, 'push', ['ls-remote', '--symref', url, 'HEAD', `refs/heads/${branch}`], 60_000, undefined, SAFE_CONFIG);
  if (listed.code !== 0 || listed.reason) throw new Error(`The remote could not be reached: ${redactUrl(listed.stderr).trim().slice(-300)}`);
  if (listed.stdout.split('\n').some((l) => l === `ref: refs/heads/${branch}\tHEAD`)) throw new Error(`"${branch}" is the default branch of the remote and cannot be pushed to`);
  if (listed.stdout.split('\n').some((l) => l.endsWith(`\trefs/heads/${branch}`))) throw new Error(`The branch "${branch}" already exists on the remote. Choose another name.`);

  const ref = workspaceRef(id);
  const ask = async (...args: string[]): Promise<string> => { const r = await readGit(source, args, { timeoutMs: 10_000 }); return r.code === 0 ? r.stdout.trim() : ''; };
  const fetched = await readGit(source, [...SAFE_CONFIG.flatMap((c) => ['-c', c]), '-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', importRepo(dir), `+refs/task/${sha}:${ref}`], { timeoutMs: 5 * 60_000 });
  if (fetched.code !== 0 || await ask('rev-parse', '--verify', `${ref}^{commit}`) !== sha) throw new Error('The approved commit could not be taken over');
  await same();
  // An empty expected value means "must not exist": a branch someone created since the check above is refused by the remote.
  // From here on a stop waits for the answer of the remote, so that the outcome says truthfully whether the branch is there.
  const pushed = await runWithRemoteCredentials(source, url, 'push', ['push', '--porcelain', '--no-verify', '--no-follow-tags', '--no-recurse-submodules', '--no-signed', `--force-with-lease=refs/heads/${branch}:`, remote, `${sha}:refs/heads/${branch}`], 5 * 60_000, undefined, SAFE_CONFIG);
  if (pushed.code !== 0 || pushed.reason) throw new Error(`The push was refused: ${redactUrl(pushed.stderr || pushed.stdout).trim().slice(-300)}`);
}
/** Where the pushed commits of a task stay in the owner's repository until the task is cleaned up. */
export const workspaceRef = (id: string): string => `refs/tangu/workspace/${id}`;
export async function dropWorkspaceRef(source: string, id: string): Promise<void> {
  await readGit(source, ['update-ref', '-d', workspaceRef(id)], { timeoutMs: 10_000 }).catch(() => {});
}
