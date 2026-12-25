/**
 * The git side of a workspace task.
 *
 * Three repositories take part:
 *   - the owner's repository, with their remotes and credentials;
 *   - `copy`, where the task works. Commands of the task can write all of it, `.git` included, so its configuration, hooks
 *     and attributes belong to whoever steers the task;
 *   - `import.git`, a bare repository only the engine writes.
 *
 * git run by the engine never opens `copy` once the task has started. The commits leave it as one bundle file, written by a git
 * inside the sandbox, and are checked into `import.git`. Numbers shown to the owner come from there, and only a commit pinned
 * there reaches the owner's repository.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { gitExecutable, GIT_SCRUBBED_ENV } from '../services/gitExec.js';
import { readGit, runWithRemoteCredentials } from '../services/gitActions.js';
import { runBoundedProcess, type BoundedProcessResult } from '../utils/boundedProcess.js';
import type { WorkspaceSandbox } from '../sandbox/workspaceSandbox.js';

export interface GitCopy { copy: string; base: string; /** The owner's branch at that moment; empty when detached. */ branch: string }
export interface WorkspaceChange { files: number; added: number; removed: number; /** Relative paths, at most 50. */ names: string[] }

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MAX_BUNDLE_BYTES = 512 * 1024 * 1024;
/** Applies to every git call here, whatever the repository says. */
const SAFE_CONFIG = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'submodule.recurse=false', 'fetch.recurseSubmodules=false', 'push.recurseSubmodules=no',
  'gc.auto=0', 'maintenance.auto=false', 'protocol.ext.allow=never'];
export const importRepo = (dir: string): string => path.join(dir, 'import.git');

/** Local git without the owner's global settings: no filters, templates, signing or aliases take part. */
async function plainGit(args: string[], opts: { cwd: string; timeoutMs?: number; signal?: AbortSignal; maxOutputBytes?: number; input?: string }): Promise<BoundedProcessResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ATTR_NOSYSTEM: '1', LANGUAGE: 'en' };
  for (const key of Object.keys(env)) if (GIT_SCRUBBED_ENV.includes(key) || /^GIT_(CONFIG_(COUNT|KEY_|VALUE_|PARAMETERS)|EXTERNAL_DIFF|SSH|ASKPASS|TEMPLATE_DIR|TRACE)/.test(key)) delete env[key];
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
export async function isGitDirty(folder: string): Promise<boolean | undefined> {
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
  for (const [key, value] of [['user.name', input.author.replace(/[\r\n<>]/g, ' ').trim() || 'Agent'], ['user.email', 'agent@workspace.invalid'], ['commit.gpgSign', 'false'], ['core.hooksPath', '/dev/null']]) {
    await git('set up the copy', ['config', key, value], { cwd: copy });
  }
  await git('check out the files', ['checkout', '--quiet', '--force', '-B', input.branch, base], { ...long, cwd: copy });
  await copyDependencies(source, copy, signal);
  return { copy, base, branch: head.code === 0 ? head.stdout.trim() : '' };
}

/** `node_modules` folders of the project and its packages, copy-on-write where the disk can. Missing ones are no error: installing asks the owner. */
async function copyDependencies(source: string, copy: string, signal?: AbortSignal): Promise<void> {
  const found: string[] = [];
  const walk = async (rel: string, depth: number): Promise<void> => {
    for (const e of await fs.readdir(path.join(source, rel), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || found.length >= 40) continue; // a linked node_modules is not followed
      if (e.name === 'node_modules') found.push(path.join(rel, e.name));
      else if (depth < 3 && !e.name.startsWith('.')) await walk(path.join(rel, e.name), depth + 1);
    }
  };
  await walk('', 0);
  for (const rel of found) {
    const parent = path.join(copy, path.dirname(rel));
    if (!(await fs.stat(parent).catch(() => null))?.isDirectory() || await fs.lstat(path.join(copy, rel)).catch(() => null)) continue;
    const args = process.platform === 'darwin' ? ['-c', '-R'] : ['--reflink=auto', '-R'];
    if (process.platform === 'win32') { await fs.cp(path.join(source, rel), path.join(copy, rel), { recursive: true, verbatimSymlinks: true }).catch(() => {}); continue; }
    const r = await runBoundedProcess('/bin/cp', [...args, path.join(source, rel), path.join(copy, rel)], { timeoutMs: 5 * 60_000, signal });
    if (r.code !== 0) await fs.rm(path.join(copy, rel), { recursive: true, force: true }); // half a folder is worse than none
  }
}

async function collect(child: ChildProcess, timeoutMs: number): Promise<{ code: number | null; text: string }> {
  let text = '';
  child.stdin?.end();
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (d) => { if (text.length < 64 * 1024) text += d; });
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } } reject(new Error('Reading the commits took too long')); }, timeoutMs);
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, text }); });
  });
}

/**
 * Brings the commits of the copy into `import.git`. Everything that reads the copy runs in the sandbox; what comes back is one
 * commit id and one file, both checked here. Returns null when the task has not committed anything.
 */
export async function importCommits(input: { sandbox: WorkspaceSandbox | null; dir: string; base: string }): Promise<string | null> {
  const { sandbox, dir, base } = input;
  if (!sandbox) return importUntouched(dir, base);
  const head = await collect(sandbox.spawn(['git', 'rev-parse', '--verify', 'HEAD^{commit}']), 60_000);
  const sha = head.text.trim().split('\n').pop() ?? '';
  if (head.code !== 0 || !SHA.test(sha)) throw new Error('The workspace has no readable commit');
  if (sha === base) return null;
  const inside = path.join(sandbox.scratch, `commits-${sha.slice(0, 12)}.bundle`);
  const made = await collect(sandbox.spawn(['git', 'bundle', 'create', '--quiet', inside, 'HEAD', `^${base}`]), 5 * 60_000);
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
    await git('check the commits', ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', bundle, `+HEAD:${ref}`], { cwd: inner, timeoutMs: 5 * 60_000 });
  } finally { await fs.rm(bundle, { force: true }); }
  if (await git('check the commits', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd: inner }) !== sha) throw new Error('The commits changed while they were being read');
  if ((await plainGit(['merge-base', '--is-ancestor', base, sha], { cwd: inner })).code !== 0) throw new Error('The commits do not build on the version this task started from. Rebase them onto it first.');
  // Fetching from a bundle does not check objects. A malformed tree or a .gitmodules that carries a command stops here, before the owner is asked.
  const pack = path.join(dir, 'checked');
  try {
    const name = await git('check the commits', ['pack-objects', '--quiet', '--revs', pack], { cwd: inner, input: `${sha}\n^${base}\n`, timeoutMs: 5 * 60_000 });
    await git('accept these commits', ['index-pack', '--strict', '-o', `${pack}.idx`, `${pack}-${name}.pack`], { cwd: inner, timeoutMs: 5 * 60_000 });
  } finally {
    for (const f of await fs.readdir(dir)) if (f.startsWith('checked')) await fs.rm(path.join(dir, f), { force: true });
  }
  return sha;
}

/**
 * For a task without a command line. Nothing of the task ever ran, and the file tools refuse `.git`, so the repository in the copy is
 * still the one the engine made and its git can be used directly.
 */
async function importUntouched(dir: string, base: string): Promise<string | null> {
  const copy = path.join(dir, 'copy');
  const sha = await git('read the commit', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: copy });
  if (sha === base) return null;
  await git('check the commits', ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', copy, `+HEAD:refs/task/${sha}`], { cwd: importRepo(dir), timeoutMs: 5 * 60_000 });
  return sha;
}

/** Commits what the task left in its files. Without a sandbox see importUntouched. */
export async function commitLeftovers(input: { sandbox: WorkspaceSandbox | null; dir: string; message: string }): Promise<void> {
  const copy = path.join(input.dir, 'copy');
  const commit = ['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', input.message.trim() || 'Changes'];
  if (!input.sandbox) {
    await git('collect the changes', ['add', '-A'], { cwd: copy, timeoutMs: 5 * 60_000 });
    if ((await plainGit(['diff', '--cached', '--quiet', '--no-ext-diff'], { cwd: copy })).code !== 0) await git('commit the changes', commit, { cwd: copy });
    return;
  }
  const inside = async (args: string[]): Promise<{ code: number | null; text: string }> => collect(input.sandbox!.spawn(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]), 5 * 60_000);
  const added = await inside(['add', '-A']);
  if (added.code !== 0) throw new Error(`The changes could not be collected: ${added.text.trim().slice(-400)}`);
  if ((await inside(['diff', '--cached', '--quiet', '--no-ext-diff'])).code === 0) return;
  const made = await inside(commit);
  if (made.code !== 0) throw new Error(`The changes could not be committed: ${made.text.trim().slice(-400)}`);
}

/** What differs from the start, for the model. Without a sandbox see importUntouched. */
export async function showChanges(input: { sandbox: WorkspaceSandbox | null; dir: string; base: string; path?: string }): Promise<string> {
  const only = input.path ? ['--', `:(literal)${input.path}`] : [];
  const status = ['status', '--short', '--untracked-files=all', ...only];
  const diff = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', input.base, ...only];
  const out: string[] = [];
  for (const args of [status, diff]) {
    const r = input.sandbox ? await collect(input.sandbox.spawn(['git', '--no-pager', '-c', 'core.fsmonitor=false', ...args]), 120_000)
      : await plainGit(args, { cwd: path.join(input.dir, 'copy'), timeoutMs: 120_000, maxOutputBytes: 4 * 1024 * 1024 }).then((p) => ({ code: p.code, text: p.stdout || p.stderr }));
    if (r.code !== 0) throw new Error(`git could not compare the versions: ${r.text.trim().slice(-400)}`);
    out.push(r.text.trim());
  }
  return out[0] || out[1] ? `Files not committed yet:
${out[0] || '(none)'}

All changes since the start:
${out[1] || '(none)'}` : 'Nothing has changed.';
}

export const commitTree = (dir: string, sha: string): Promise<string> => git('read the commit', ['rev-parse', '--verify', `${sha}^{tree}`], { cwd: importRepo(dir) });

/** What a push would change, counted by the engine. Files that run on their own elsewhere come first, so a cut list still shows them. */
export async function describeChange(dir: string, base: string, sha: string): Promise<WorkspaceChange> {
  const out = await git('compare the versions', ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, sha], { cwd: importRepo(dir), maxOutputBytes: 8 * 1024 * 1024, timeoutMs: 120_000 });
  const rows = out.split('\0').filter(Boolean).map((line) => { const [added, removed, ...name] = line.split('\t'); return { added: Number(added) || 0, removed: Number(removed) || 0, name: name.join('\t') }; });
  const rank = (name: string): number => (/^(\.github|\.gitlab|\.circleci|\.husky)\/|(^|\/)(\.gitlab-ci\.yml|\.gitmodules|\.gitattributes|package\.json|Makefile)$/.test(name) ? 0 : 1);
  return {
    files: rows.length, added: rows.reduce((n, r) => n + r.added, 0), removed: rows.reduce((n, r) => n + r.removed, 0),
    names: rows.map((r) => r.name).sort((a, b) => rank(a) - rank(b)).slice(0, 50),
  };
}

/** null = usable. The remote's own default branch is checked again at push time, when the remote is asked. */
export function branchNameProblem(name: string, ownerBranch: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) || /\.\.|\/\/|\/\.|\.lock(\/|$)|[./]$/.test(name)) return 'Use letters, digits, ".", "_", "-" and "/" in the branch name.';
  if (/^(main|master|trunk|develop|HEAD)$/i.test(name) || name.toLowerCase() === ownerBranch.toLowerCase()) return `"${name}" is a shared branch. Choose a new branch name for this work.`;
  return null;
}

/** Remote URLs can carry a password, and git repeats them in errors. */
const redactUrl = (text: string): string => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1');

/**
 * Runs after the owner approved exactly this commit and this branch. The commit is taken from `import.git` into a ref of its own in
 * the owner's repository and pushed from there, with the owner's own remote and credentials. The branch must not exist yet.
 */
export async function pushCommit(input: { source: string; dir: string; id: string; sha: string; branch: string; ownerBranch: string }): Promise<{ remote: string }> {
  const { source, dir, id, sha, branch } = input;
  const problem = !SHA.test(sha) ? 'Invalid commit' : branchNameProblem(branch, input.ownerBranch);
  if (problem) throw new Error(problem);
  const ask = async (...args: string[]): Promise<string> => { const r = await readGit(source, args, { timeoutMs: 10_000 }); return r.code === 0 ? r.stdout.trim() : ''; };
  const remotes = (await ask('remote')).split('\n').filter(Boolean);
  const preferred = [input.ownerBranch && await ask('config', '--get', `branch.${input.ownerBranch}.pushRemote`), await ask('config', '--get', 'remote.pushDefault'), input.ownerBranch && await ask('config', '--get', `branch.${input.ownerBranch}.remote`), 'origin', remotes.length === 1 ? remotes[0] : ''];
  const remote = preferred.find((r): r is string => !!r && remotes.includes(r) && !r.startsWith('-'));
  if (!remote) throw new Error('The repository has no remote to push to');
  const url = (await ask('remote', 'get-url', '--push', remote)).split('\n')[0] ?? '';

  const listed = await runWithRemoteCredentials(source, url, 'push', ['ls-remote', '--symref', url || remote, 'HEAD', `refs/heads/${branch}`], 60_000, undefined, SAFE_CONFIG);
  if (listed.code !== 0 || listed.reason) throw new Error(`The remote could not be reached: ${redactUrl(listed.stderr).trim().slice(-300)}`);
  if (listed.stdout.split('\n').some((l) => l === `ref: refs/heads/${branch}\tHEAD`)) throw new Error(`"${branch}" is the default branch of the remote and cannot be pushed to`);
  if (listed.stdout.split('\n').some((l) => l.endsWith(`\trefs/heads/${branch}`))) throw new Error(`The branch "${branch}" already exists on the remote. Choose another name.`);

  const ref = workspaceRef(id);
  const fetched = await readGit(source, [...SAFE_CONFIG.flatMap((c) => ['-c', c]), '-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', importRepo(dir), `+refs/task/${sha}:${ref}`], { timeoutMs: 5 * 60_000 });
  if (fetched.code !== 0 || await ask('rev-parse', '--verify', `${ref}^{commit}`) !== sha) throw new Error('The approved commit could not be taken over');
  // An empty expected value means "must not exist": a branch someone created since the check above is refused by the remote.
  const pushed = await runWithRemoteCredentials(source, url, 'push', ['push', '--porcelain', '--no-verify', '--no-follow-tags', '--no-recurse-submodules', '--no-signed', `--force-with-lease=refs/heads/${branch}:`, remote, `${sha}:refs/heads/${branch}`], 5 * 60_000, undefined, SAFE_CONFIG);
  if (pushed.code !== 0 || pushed.reason) throw new Error(`The push was refused: ${redactUrl(pushed.stderr || pushed.stdout).trim().slice(-300)}`);
  return { remote };
}
/** Where the pushed commits of a task stay in the owner's repository until the task is cleaned up. */
export const workspaceRef = (id: string): string => `refs/tangu/workspace/${id}`;
export async function dropWorkspaceRef(source: string, id: string): Promise<void> {
  await readGit(source, ['update-ref', '-d', workspaceRef(id)], { timeoutMs: 10_000 }).catch(() => {});
}
