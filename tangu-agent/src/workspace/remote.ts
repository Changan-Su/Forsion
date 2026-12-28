/**
 * Work on another computer (ChannelWorkspaceGrant.remote): the tools that stand in for the file tools of this one. They are built from the
 * commands and the single-file read and write of a RemoteWorkspace, so no path a model names is ever opened here.
 */
import path from 'node:path';
import type { RemoteWorkspace, RemoteWorkspaceReason } from '../channels/types.js';
import type { WorkspaceHandle } from './runs.js';
import { remoteSentence } from './taskText.js';

const REASONS: ReadonlySet<string> = new Set<RemoteWorkspaceReason>(['no_room', 'hours_used_up', 'offline', 'outdated', 'network_unavailable', 'not_approved', 'too_large', 'not_found', 'removed', 'failed']);
const MAX_LINES = 2000;
const MAX_HAND_OVER = 10;
const MAX_HAND_OVER_BYTES = 50 * 2 ** 20;
/** In the workspace: the files as they were when the task started, as a bare repository of its own. */
const BASE = '.workspace-base';
const PATCH = '.workspace-patch';

/** What went wrong over there, without anything the connection said about itself: that may hold an address or a credential. */
export class RemoteFailure extends Error {
  constructor(readonly reason: RemoteWorkspaceReason) { super(remoteSentence('en', reason)); }
}
const failure = (e: any): RemoteFailure => (e instanceof RemoteFailure ? e : new RemoteFailure(REASONS.has(e?.reason) ? e.reason : 'failed'));

/** The driver's object with every failure turned into a RemoteFailure. */
export function guardRemote(open: () => RemoteWorkspace): RemoteWorkspace {
  const safe = <A extends unknown[], T>(fn: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => { try { return await fn(...a); } catch (e) { throw failure(e); } };
  try {
    const r = open();
    if (!r?.id || typeof r.id !== 'string' || typeof r.root !== 'string' || !/^\/[^/]/.test(r.root)) throw new RemoteFailure('failed');
    const chat = r.chatFiles;
    return {
      id: r.id, root: path.posix.normalize(r.root).replace(/\/$/, ''),
      ensure: safe((s) => r.ensure(s)), exec: safe((i, on, s) => r.exec(i, on, s)), stop: safe((id) => r.stop(id)), read: safe((p, s) => r.read(p, s)), write: safe((p, d, s) => r.write(p, d, s)),
      openNetwork: safe((id, s) => r.openNetwork(id, s)), closeNetwork: safe(() => r.closeNetwork()), sleep: safe(() => r.sleep()),
      ...(chat ? { chatFiles: { list: safe((s) => chat.list(s)), get: safe((id, s) => chat.get(id, s)), post: safe((f, s) => chat.post(f, s)) } } : {}),
    };
  } catch (e) { throw failure(e); }
}

/** A path inside the workspace, absolute there. Links are resolved over there and cannot leave that computer. */
export function remotePath(root: string, given: string): string {
  const full = path.posix.resolve(root, given || '.');
  if (given.includes('\0') || (full !== root && !full.startsWith(`${root}/`))) throw new Error(`${given} is outside the workspace. Only ${root} is available`);
  return full;
}

export interface RemoteContext {
  remote: RemoteWorkspace;
  /** Runs argv in the workspace folder and keeps the books about it (tasks.ts). */
  command(argv: string[], opts: { timeoutMs: number; signal?: AbortSignal }): Promise<{ code: number | null; out: string; truncated: boolean; stopped?: string }>;
  /** Ends with the task. */
  signal: AbortSignal;
  /** The start and the end of a long text. */
  clip(text: string): string;
  handedPatch(): void;
}

const GIT = `git --git-dir=${BASE} --work-tree=. -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.quotePath=false -c user.name=workspace -c user.email=workspace@localhost`;
/** Remembers the files as they are now, for workspace_changes. Without git over there, or when it takes too long, there is simply nothing to compare with. */
export async function rememberFiles(c: RemoteContext): Promise<void> {
  const script = `rm -rf ${BASE} ${PATCH}; git init -q --bare ${BASE} && printf '%s\\n' /${BASE} /${PATCH} node_modules .venv __pycache__ > ${BASE}/info/exclude && ${GIT} add -A && ${GIT} commit -q --allow-empty -m start`;
  const r = await c.command(['/bin/sh', '-c', script], { timeoutMs: 120_000 });
  if (r.code !== 0) await c.command(['rm', '-rf', BASE], { timeoutMs: 60_000 });
}

export function remoteFileTools(c: RemoteContext): Omit<NonNullable<WorkspaceHandle['remote']>, 'runOnline'> & Required<Pick<WorkspaceHandle, 'changes'>> {
  const { remote } = c;
  const both = (s?: AbortSignal): AbortSignal => (s ? AbortSignal.any([c.signal, s]) : c.signal);
  const at = (p: string): string => remotePath(remote.root, p);
  const shown = (full: string): string => path.posix.relative(remote.root, full) || '.';
  const text = async (full: string, signal?: AbortSignal): Promise<string> => {
    const data = Buffer.from(await remote.read(full, both(signal)));
    if (data.includes(0)) throw new Error(`${shown(full)} is not a text file. Use a command to work with it`);
    return data.toString('utf8');
  };
  const command = async (argv: string[], signal?: AbortSignal, ok = [0]): Promise<string> => {
    const r = await c.command(argv, { timeoutMs: 120_000, signal });
    if (r.stopped || r.code === null || !ok.includes(r.code)) throw new Error(r.out.trim().slice(0, 1000) || `the command ended with ${r.code ?? r.stopped}`);
    return `${c.clip(r.out.trimEnd())}${r.truncated ? '\n[The output was too long. The rest is missing.]' : ''}`;
  };
  return {
    read: async ({ path: p, offset, limit, signal }) => {
      const lines = (await text(at(p), signal)).split('\n');
      const from = Math.max(1, Math.floor(offset ?? 1));
      const part = lines.slice(from - 1, from - 1 + Math.min(MAX_LINES, Math.max(1, Math.floor(limit ?? MAX_LINES))));
      const last = from - 1 + part.length;
      return `${c.clip(part.map((line, i) => `${from + i}\t${line}`).join('\n'))}${last < lines.length ? `\n[Lines ${from} to ${last} of ${lines.length}]` : ''}`;
    },
    write: async ({ path: p, content, signal }) => {
      const full = at(p);
      await remote.write(full, Buffer.from(content, 'utf8'), both(signal));
      return `Wrote ${shown(full)}.`;
    },
    edit: async ({ path: p, oldText, newText, all, signal }) => {
      const full = at(p);
      const before = await text(full, signal);
      const found = oldText ? before.split(oldText).length - 1 : 0;
      if (!found) return `Error: that text is not in ${shown(full)}. Read the file and copy it exactly.`;
      if (found > 1 && !all) return `Error: that text is ${found} times in ${shown(full)}. Give more of the lines around it, or set replace_all.`;
      await remote.write(full, Buffer.from(before.split(oldText).join(newText), 'utf8'), both(signal));
      return `Changed ${shown(full)}${found > 1 ? ` in ${found} places` : ''}.`;
    },
    list: async ({ path: p, signal }) => (await command(['ls', '-lAp', '--', at(p)], signal)) || 'The folder is empty.',
    search: async ({ pattern, path: p, signal }) => (await command(['grep', '-rnIE', '--exclude-dir=.git', `--exclude-dir=${BASE}`, '--exclude-dir=node_modules', '-e', pattern, '--', at(p)], signal, [0, 1])) || 'Nothing found.',
    changes: async ({ path: p, signal }) => {
      const r = await c.command(['/bin/sh', '-c', `[ -d ${BASE} ] || exit 3; ${GIT} add -A -N && ${GIT} diff --no-ext-diff --stat HEAD -- "$1" && ${GIT} diff --no-ext-diff HEAD -- "$1"`, 'sh', at(p || '.')], { timeoutMs: 120_000, signal });
      if (r.code === 3) return 'Changes cannot be shown in this workspace. Look at the files themselves.';
      if (r.code !== 0) return `Error: ${c.clip(r.out.trim()) || 'the changes could not be read'}`;
      return c.clip(r.out.trimEnd()) || 'Nothing has changed since this task started.';
    },
    chatFiles: async ({ signal }) => {
      if (!remote.chatFiles) return 'The files of this chat cannot be reached from here. Say so in the result.';
      const files = await remote.chatFiles.list(both(signal));
      return files.length ? files.slice(0, 200).map((f) => `${f.id}\t${f.size} bytes\t${f.name.replace(/\s+/g, ' ')}`).join('\n') : 'There are no files in this chat.';
    },
    take: async ({ id, path: p, signal }) => {
      if (!remote.chatFiles) return 'Error: the files of this chat cannot be reached from here. Say so in the result.';
      const file = (await remote.chatFiles.list(both(signal))).find((f) => f.id === id); // only what the list shows, whatever id the model writes
      if (!file) return 'Error: this chat has no file with that id. Take an id from workspace_chat_files.';
      const name = file.name.split(/[/\\]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '');
      const full = p ? at(p) : at(name && name !== '.' && name !== '..' ? `./${name}` : 'file');
      const data = await remote.chatFiles.get(file.id, both(signal));
      await remote.write(full, data, both(signal));
      return `Copied to ${shown(full)} (${data.byteLength} bytes).`;
    },
    handOver: async ({ paths, patch, signal }) => {
      if (!remote.chatFiles) return 'Error: files cannot be posted in this chat from here. Say so in the result and describe what you made.';
      const wanted = [...new Set(paths.map(at))];
      if (!wanted.length && !patch) return 'Error: name at least one file, or set patch.';
      if (wanted.length > MAX_HAND_OVER) return `Error: at most ${MAX_HAND_OVER} files at once. Pack them into an archive with a command.`;
      const files: Array<{ name: string; data: Uint8Array }> = [];
      let bytes = 0;
      const add = (name: string, data: Uint8Array): void => {
        if (files.some((f) => f.name === name)) throw new Error(`two files are called ${name}. Rename one of them`);
        bytes += data.byteLength;
        if (bytes > MAX_HAND_OVER_BYTES) throw new Error('these files are more than 50 MB together. Hand over fewer');
        files.push({ name, data });
      };
      for (const full of wanted) add(path.posix.basename(full), await remote.read(full, both(signal)));
      if (patch) {
        const r = await c.command(['/bin/sh', '-c', `[ -d ${BASE} ] || exit 3; ${GIT} add -A -N && ${GIT} diff --no-ext-diff --binary HEAD > ${PATCH}`], { timeoutMs: 120_000, signal });
        if (r.code !== 0) return 'Error: a patch cannot be made in this workspace. Hand over the files themselves.';
        const data = await remote.read(at(PATCH), both(signal));
        if (!data.byteLength) return 'Error: nothing has changed since this task started, so there is no patch.';
        add('changes.patch', data);
      }
      await remote.chatFiles.post(files, both(signal));
      if (patch) c.handedPatch();
      return `Posted in the chat: ${files.map((f) => f.name).join(', ')}.`;
    },
  };
}
