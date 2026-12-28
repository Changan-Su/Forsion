/**
 * The tools of an account whose files and commands are in its sandbox: same names and parameters as on a machine of one's
 * own, on top of AccountBox. They never call the ones in src/tools/, which read the local disk in many places, except for
 * what belongs to the account's folder on this machine (agents, skills, memory).
 *
 * What the model reads is English. Nothing here says that files are saved; SandboxAccess.news says when they are not.
 */
import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Tool } from '../core/types.js';
import { requireAccountId } from '../core/accountScope.js';
import { minutesMs } from '../core/multiAccountLimits.js';
import { applyHunksToContent, parsePatch, replaceUnique } from '../tools/applyPatch.js';
import { globToRegExp } from '../tools/builtin/fileSearch.js';
import { grepPages, pageFilter, renderPages, type DocPage } from '../tools/documentPages.js';
import { paginate } from '../tools/hostExec.js';
import type { ToolContext } from '../tools/toolTypes.js';
import type { ToolDef } from '../tools/toolRegistry.js';
import { imageMimeFromBytes } from '../services/imageFormat.js';
import { headChars, tailChars } from '../core/util/textCut.js';
import { standInOf } from '../services/accessDomain.js';
import { runScratch } from '../services/pluginScripts.js';
import { UNKNOWN_PLACE, type SandboxAccess } from './access.js';
import { BoxRefusal, WORK_DIR, type AccountBox } from './box.js';
import { withLocalCopy, withScriptFiles } from './bridge.js';
import { sandboxWhere, type Where } from './gate.js';
import { inWork, placeOf, shownPath } from './paths.js';

type Args = Record<string, any>;
type Run = (args: Args, ctx: ToolContext, access: SandboxAccess, here: (args: Args, ctx?: ToolContext) => Promise<string>) => Promise<string>;

const TEXT_MAX = 5 << 20, IMAGE_MAX = 5 << 20, DOC_MAX = 50 << 20;
export const COMMAND_DEFAULT_MS = 120_000, COMMAND_MAX_MS = minutesMs(30);
/** Longer than the longest command with an opening before it. */
const CALL_MS = minutesMs(45);
const POLL_SEC = 5, SHOWN = 20_000;
const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why); };

// ── paths ──

const cwdOf = (ctx: ToolContext): string => { const p = placeOf(requireAccountId('sandbox tool'), undefined, ctx.cwd || WORK_DIR); return 'box' in p ? p.box : WORK_DIR; };
const place = (ctx: ToolContext, raw: unknown) => placeOf(requireAccountId('sandbox tool'), cwdOf(ctx), String(raw ?? ''));
/** Someone who answers for the account in front of other people gets the work folder and nothing else of the machine. */
function allowed(ctx: ToolContext, path: string): string {
  if (standInOf(ctx) && !inWork(path)) refuse(`you can only use files in ${WORK_DIR} here`);
  return path;
}
const isHere = (p: ReturnType<typeof placeOf>): p is { here: string } => 'here' in p;
function boxPath(ctx: ToolContext, raw: unknown, what = 'path'): string {
  if (!String(raw ?? '').trim()) refuse(`${what} is required`);
  const p = place(ctx, raw);
  if (isHere(p)) return refuse(`${p.here} is not on the cloud computer. It belongs to the account's agents, skills and memory; use read_file, write_file and edit_file for text there`);
  return allowed(ctx, p.box);
}
/** Hands a call about the account's own folder to the tool of this machine. */
const orHere = (run: Run): Run => (args, ctx, access, here) => {
  if (!String(args.path ?? '').trim()) return run(args, ctx, access, here);
  const p = place(ctx, args.path);
  return isHere(p) ? here({ ...args, path: p.here }) : run(args, ctx, access, here);
};

// ── what the model has seen ──

/** Conversation → path → sha256 of what it last read or wrote. A file that is not that any more is not overwritten as a whole. */
const seen = new Map<string, Map<string, string>>();
function known(ctx: ToolContext): Map<string, string> {
  const key = `${requireAccountId('sandbox tool')}\n${ctx.sessionId}`;
  const m = seen.get(key) ?? new Map<string, string>();
  seen.delete(key); seen.set(key, m);
  if (seen.size > 200) seen.delete(seen.keys().next().value as string);
  return m;
}
function note(ctx: ToolContext, path: string, sha: string | null): void {
  const m = known(ctx);
  m.delete(path);
  if (sha) m.set(path, sha);
  if (m.size > 2000) m.delete(m.keys().next().value as string);
}

// ── files ──

const missing = (e: unknown): boolean => e instanceof BoxRefusal && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const notFound = (raw: unknown): never => refuse(`file not found: ${raw} (check the path with list_dir or glob_files)`);
const signalOf = (ctx: ToolContext) => ({ signal: ctx.signal });

async function readBytes(box: AccountBox, path: string, limit: number, ctx: ToolContext): Promise<{ data: Buffer; sha: string }> {
  const r = await box.tool<{ data: string; sha256: string }>('read', { path, limit }, { answerMs: 60_000, maxBytes: Math.ceil(limit * 1.4) + 10_000, ...signalOf(ctx) });
  const data = Buffer.from(String(r.data), 'base64'), sha = sha256(data);
  if (sha !== r.sha256) refuse('the file did not arrive whole; read it again');
  return { data, sha };
}
async function writeText(box: AccountBox, path: string, text: string, expect: string | null | undefined): Promise<string> {
  const data = Buffer.from(text, 'utf8'), sha = sha256(data);
  // Not ended by a stop of the task: half a request is worse to know about than a file that was written.
  await box.tool('write', { path, data: data.toString('base64'), sha256: sha, parents: true, ...(expect === undefined ? {} : { expect }) }, { answerMs: 60_000 });
  return sha;
}
const shown = (ctx: ToolContext, path: string): string => shownPath(path, cwdOf(ctx));
const changedMeanwhile = (what: string): string => `${what} has changed since you last read it (the user, a command or another program changed it). Nothing was written, so those changes are not lost. ` +
  'Read it again and make your change on top of what it contains now; for a partial change prefer edit_file / multi_edit / apply_patch';

const readFile: Run = async (args, ctx, access) => {
  const path = boxPath(ctx, args.path), name = shown(ctx, path);
  if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(path)) return `${name} is an image file; read_file returns text only. To see it, call view_image with the same path.`;
  if (/\.(pdf|docx|xlsx|pptx)$/i.test(path)) return `${name} is a document; read_file returns text only. Call read_document with the same path.`;
  const num = (v: unknown, least: number): number | undefined => (Number.isFinite(Number(v)) && v !== null && v !== '' && Number(v) >= least ? Number(v) : undefined);
  return access.use(async (box) => {
    let got: Awaited<ReturnType<typeof readBytes>>;
    try { got = await readBytes(box, path, TEXT_MAX, ctx); }
    catch (e) {
      if (missing(e)) notFound(args.path);
      if (e instanceof BoxRefusal && e.code === 'TOO_LARGE') refuse(`${name} is larger than ${TEXT_MAX >> 20} MB. Look at parts of it with run_bash (head, tail, sed -n, grep)`);
      throw e;
    }
    if (got.data.subarray(0, 8000).includes(0)) return `${name} is a binary file (${got.data.length} bytes); read_file returns text only. Inspect it with run_bash.`;
    note(ctx, path, got.sha);
    return paginate(got.data.toString('utf8'), num(args.offset, 0), num(args.limit, 1), name);
  }, { changes: false });
};

const writeFile: Run = async (args, ctx, access) => {
  const path = boxPath(ctx, args.path), text = String(args.content ?? ''), sha = sha256(text);
  return access.use(async (box) => {
    let now: string | null = null;
    try { now = (await box.tool<{ sha256: string }>('sha', { path, limit: 1 << 30 }, signalOf(ctx))).sha256; } catch (e) { if (!missing(e)) throw e; }
    const last = known(ctx).get(path);
    if (now !== null && last !== undefined && last !== now) refuse(changedMeanwhile(shown(ctx, path)));
    if (now === sha) { note(ctx, path, sha); return `unchanged ${shown(ctx, path)} (already identical; no write performed)`; }
    try { await writeText(box, path, text, now); }
    catch (e) { if (e instanceof BoxRefusal && e.code === 'CHANGED') refuse(changedMeanwhile(shown(ctx, path))); throw e; }
    note(ctx, path, sha);
    return `wrote ${shown(ctx, path)} (${text.length} chars)`;
  }, { changes: true });
};

/** Reads, changes in memory, and writes only over exactly what was read. */
async function change(raw: unknown, ctx: ToolContext, access: SandboxAccess, next: (text: string) => string, done: (name: string) => string): Promise<string> {
  const path = boxPath(ctx, raw);
  return access.use(async (box) => {
    let got: Awaited<ReturnType<typeof readBytes>>;
    try { got = await readBytes(box, path, TEXT_MAX, ctx); }
    catch (e) { if (missing(e)) refuse(`file not found: ${raw} (check the path with list_dir, or use write_file to create it)`); throw e; }
    const text = got.data.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(got.data)) refuse(`${shown(ctx, path)} is not UTF-8 text; change it with a script through run_bash`);
    let sha: string;
    try { sha = await writeText(box, path, next(text), got.sha); }
    catch (e) { if (e instanceof BoxRefusal && e.code === 'CHANGED') refuse(changedMeanwhile(shown(ctx, path))); throw e; }
    const last = known(ctx).get(path);
    if (last === undefined || last === got.sha) note(ctx, path, sha); // otherwise the model still knows an older version as a whole
    return done(shown(ctx, path));
  }, { changes: true });
}
const editFile: Run = (args, ctx, access) => {
  const from = String(args.old_string ?? ''), to = String(args.new_string ?? '');
  if (!from) refuse('old_string is required (to create a new file, use write_file)');
  return change(args.path, ctx, access, (text) => {
    const r = replaceUnique(text, from, to);
    if (!r.count) refuse('old_string not found in the file. It must match the RAW text exactly, including whitespace and indentation, and without the "<number>\\t" line-number prefix that read_file shows. Re-read the exact region and retry; the file was not changed');
    return r.next ?? refuse(`old_string matches ${r.count} places in the file. Add surrounding lines to make it unique, or use multi_edit for several regions`);
  }, (name) => `edited ${name}`);
};
const multiEdit: Run = (args, ctx, access) => {
  const edits: Args[] = Array.isArray(args.edits) ? args.edits : [];
  if (!edits.length) refuse('edits must be a non-empty array');
  return change(args.path, ctx, access, (text) => edits.reduce<string>((now, edit, i) => {
    const from = String(edit?.old_string ?? '');
    if (!from) refuse(`edits[${i}].old_string is empty; file unchanged`);
    const r = replaceUnique(now, from, String(edit?.new_string ?? ''));
    if (!r.count) refuse(`edits[${i}].old_string not found (earlier edits of this call were already applied to the text it is looked up in; it must match exactly). File unchanged`);
    return r.next ?? refuse(`edits[${i}].old_string matches multiple places. Add surrounding lines to make it unique. File unchanged`);
  }, text), (name) => `applied ${edits.length} edit(s) to ${name}`);
};

const applyPatch: Run = async (args, ctx, access) => {
  const text = String(args.patch ?? args.input ?? '');
  if (!text.trim()) refuse('patch is required');
  let ops: ReturnType<typeof parsePatch>;
  try { ops = parsePatch(text); } catch (e) { return refuse(String((e as Error).message)); }
  return access.use(async (box) => {
    /** path → what it was (null = not there) and what it becomes (null = deleted) */
    const files = new Map<string, { sha: string | null; before: string | null; after: string | null }>(), said: string[] = [];
    const load = async (path: string) => {
      let f = files.get(path);
      if (!f) {
        try { const r = await readBytes(box, path, TEXT_MAX, ctx), t = r.data.toString('utf8'); if (!Buffer.from(t).equals(r.data)) refuse(`${shown(ctx, path)} is not UTF-8 text`); f = { sha: r.sha, before: t, after: t }; }
        catch (e) { if (!missing(e)) throw e; f = { sha: null, before: null, after: null }; }
        files.set(path, f);
      }
      return f;
    };
    for (const op of ops) {
      const path = boxPath(ctx, op.path), f = await load(path), name = shown(ctx, path);
      if (op.kind === 'add') {
        if (f.after !== null) refuse(`Add File: ${name} already exists (use Update File). No file in this patch was changed`);
        f.after = op.content; said.push(`added ${name}`);
        continue;
      }
      if (f.after === null) return refuse(`${op.kind === 'delete' ? 'Delete' : 'Update'} File: ${name} does not exist. No file in this patch was changed`);
      if (op.kind === 'delete') { f.after = null; said.push(`deleted ${name}`); continue; }
      let next: string;
      try { next = applyHunksToContent(f.after, op.hunks); } catch (e) { return refuse(`${(e as Error).message} (file: ${name}; no file in this patch was changed)`); }
      if (!op.movePath) { f.after = next; said.push(`updated ${name}`); continue; }
      const target = boxPath(ctx, op.movePath), t = await load(target);
      if (target !== path && t.after !== null) refuse(`Move to: ${shown(ctx, target)} already exists. No file in this patch was changed`);
      f.after = null; t.after = next; said.push(`moved ${name} → ${shown(ctx, target)}`);
    }
    const done: string[] = [];
    let working = '';
    try {
      // New contents first: if this stops halfway, nothing was deleted whose content is not somewhere else.
      for (const [path, f] of [...files].sort(([, a], [, b]) => Number(a.after === null) - Number(b.after === null))) {
        if (f.after === f.before) continue;
        working = shown(ctx, path);
        if (f.after === null) { await box.tool('delete', { path, work: WORK_DIR, expect: f.sha }); note(ctx, path, null); }
        else { const sha = await writeText(box, path, f.after, f.sha), last = known(ctx).get(path); if (last === undefined || last === f.sha) note(ctx, path, sha); }
        done.push(shown(ctx, path));
      }
    } catch (e) {
      const why = e instanceof BoxRefusal && e.code === 'CHANGED' ? 'a file changed while the patch was applied' : access.explain(e).replace(/^Error: /, '');
      return refuse(`${why}. ${done.length ? `Already changed: ${done.join(', ')}. ` : ''}${e instanceof BoxRefusal ? (done.length ? 'The rest was not.' : 'No file was changed.') : `It is not known whether ${working} was changed; the files after it were not.`} Read the files again before going on`);
    }
    return `applied patch: ${done.length} file(s) [${said.join('; ')}]`;
  }, { changes: true });
};

const listDir: Run = (args, ctx, access) => {
  const path = args.path ? boxPath(ctx, args.path) : allowed(ctx, cwdOf(ctx));
  return access.use(async (box) => {
    let entries: Array<{ name: string; kind: string; size: number }>;
    try { ({ entries } = await box.tool('readdir', { path }, signalOf(ctx))); } catch (e) { if (missing(e)) refuse(`directory not found: ${args.path ?? '.'}`); throw e; }
    const lines = entries.map((e) => (e.kind === 'dir' ? `[dir]  ${e.name}/` : e.kind === 'link' ? `[link] ${e.name}` : `[file] ${e.name} (${e.size} bytes)`));
    return lines.length ? lines.join('\n') + (lines.length >= 5000 ? '\n…[only the first 5000 entries]' : '') : '(empty directory)';
  }, { changes: false });
};

const searchFiles: Run = (args, ctx, access) => {
  const pattern = String(args.pattern ?? ''), include = args.include ? String(args.include) : '';
  if (!pattern) refuse('pattern is required');
  if (pattern.length > 4096 || include.length > 4096) refuse('pattern exceeds 4096 characters');
  try { new RegExp(pattern); } catch (e) { refuse(`invalid regular expression: ${(e as Error).message}`); }
  const path = allowed(ctx, cwdOf(ctx)), max = 200;
  return access.use(async (box) => {
    let r: { hits: Array<[string, number, string]>; capped: boolean; unread: number };
    try { r = await box.tool('search', { path, pattern, caseSensitive: !!args.case_sensitive, include: include ? globToRegExp(include).source : null, max, seconds: 60 }, { answerMs: 65_000, ...signalOf(ctx) }); }
    catch (e) { if (e instanceof BoxRefusal || ctx.signal?.aborted) throw e; return refuse('the search did not finish. Narrow it with include, or use grep through run_bash'); }
    const rest = r.unread ? `\nIncomplete: ${r.unread} file(s) could not be read.` : '';
    if (!r.hits.length) return `(no matches)${rest}`;
    return `${headChars(r.hits.map(([f, n, line]) => `${f}:${n}:${line}`).join('\n'), SHOWN)}\n${r.hits.length} matching line(s)${r.capped ? ` (stopped at ${max}; narrow the pattern)` : ''}${rest}`;
  }, { changes: false });
};
const globFiles: Run = (args, ctx, access) => {
  const pattern = String(args.pattern ?? '');
  if (!pattern) refuse('pattern is required');
  if (pattern.length > 4096) refuse('pattern exceeds 4096 characters');
  const path = allowed(ctx, cwdOf(ctx)), max = 500;
  return access.use(async (box) => {
    const { files } = await box.tool<{ files: string[] }>('glob', { path, include: globToRegExp(pattern).source, max }, { answerMs: 60_000, ...signalOf(ctx) });
    return files.length ? files.join('\n') + (files.length >= max ? `\n…[stopped at ${max}; narrow the pattern]` : '') : '(no matching files)';
  }, { changes: false });
};

const moving = (op: 'move' | 'copy'): Run => (args, ctx, access) => {
  const from = boxPath(ctx, args.from, 'from'), to = boxPath(ctx, args.to, 'to');
  return access.use(async (box) => {
    const r = await box.tool<{ from: string; to: string; folder: boolean }>(op, { from, to, work: WORK_DIR, overwrite: args.overwrite === true }, { answerMs: 120_000 });
    note(ctx, r.to, null); if (op === 'move') note(ctx, r.from, null);
    return `${op === 'move' ? 'Moved' : 'Copied'} ${shown(ctx, r.from)} → ${shown(ctx, r.to)}${r.folder ? ' (folder)' : ''}.`;
  }, { changes: true });
};
const deletePath: Run = (args, ctx, access) => {
  const path = boxPath(ctx, args.path);
  return access.use(async (box) => {
    const r = await box.tool<{ folder: boolean }>('delete', { path, work: WORK_DIR }, { answerMs: 120_000 });
    note(ctx, path, null);
    return `Deleted ${shown(ctx, path)}${r.folder ? ' (folder)' : ''}. There is no trash on the cloud computer.`;
  }, { changes: true });
};

const viewImage: Run = async (args, ctx, access) => {
  const path = boxPath(ctx, args.path);
  if (!ctx.collectImage) refuse('this runtime cannot display images (no image return channel)');
  const { data } = await access.use((box) => readBytes(box, path, IMAGE_MAX, ctx).catch((e) => {
    if (missing(e)) notFound(args.path);
    if (e instanceof BoxRefusal && e.code === 'TOO_LARGE') refuse('image too large (limit 5MB). Make a smaller copy first (python3 with Pillow), then view that');
    throw e;
  }), { changes: false });
  const mime = imageMimeFromBytes(data) ?? refuse(`unsupported or damaged image (only png/jpg/jpeg/gif/webp/bmp): ${args.path}`);
  ctx.signal?.throwIfAborted();
  ctx.collectImage!({ url: `data:${mime};base64,${data.toString('base64')}`, name: posix.basename(path) });
  return `Loaded image ${shown(ctx, path)} (${mime}, ${(data.length / 1024).toFixed(0)} KB). The image itself has been provided to you as content; answer from it directly.`;
};

const clip = (text: string, head: number, tail: number): string => (text.length <= head + tail ? text
  : `${headChars(text, head)}\n…[${text.length - head - tail} chars omitted]…\n${tailChars(text, tail)}`);
const readDocument: Run = async (args, ctx, access) => {
  const path = boxPath(ctx, args.path), name = shown(ctx, path), spec = String(args.pages ?? '').trim(), search = String(args.search ?? '').trim();
  const want = spec ? pageFilter(spec) ?? refuse(`pages must look like "12", "12-18" or "3,7,9-11" (got "${spec}")`) : null;
  const r = await access.use((box) => box.tool<{ unit: string; pages: Array<[number, string]> }>('document', { path, limit: DOC_MAX }, { answerMs: 110_000, maxBytes: 30_000_000, ...signalOf(ctx) }).catch((e) => {
    if (missing(e)) notFound(args.path);
    if (e instanceof BoxRefusal && e.code === 'NO_LIBRARY') refuse(`${e.message}. Install it with run_bash (pip install), then call this again`);
    throw e;
  }), { changes: false });
  const pages: DocPage[] = r.pages.map(([page, text]) => ({ page, text: String(text).trim() }));
  const head = `# ${posix.basename(path)} (${r.unit === 'document' ? 'plain text, no page layout' : `${pages.length} ${r.unit}${pages.length === 1 ? '' : 's'}`})\n\n`;
  if (!pages.some((p) => p.text)) return `Parsed but no text found: ${name} may only contain images. There is no OCR here; convert a page to an image with run_bash and call view_image.`;
  if (search) {
    const { hits, total } = grepPages(pages, search);
    return total ? `${head}${total} matching line(s) for "${search}"${hits.length < total ? `, first ${hits.length}` : ''}:\n\n${hits.join('\n')}\n\nRead one in context with pages:"<n>".` : `${head}No line contains "${search}". It is a literal match; try another wording, or read the pages.`;
  }
  const picked = want ? pages.filter((p) => want(p.page)) : pages;
  if (!picked.length) return `${head}No such ${r.unit} (it has 1-${pages[pages.length - 1].page}).`;
  return head + clip(renderPages(picked), want ? 16_000 : 4000, want ? 2000 : 1500);
};

// ── commands ──

interface CommandStatus { state: 'running' | 'exited' | 'lost'; code: number | null; elapsed: number; timedOut: boolean; stopped: boolean; leftover: boolean }
interface Stream { text: string; from: number; to: number; total: number; tail: string | null }
interface CommandAnswer { id: string; status: CommandStatus; sha256: string | null; logs: string[]; out?: Stream; err?: Stream }

function commandOf(args: Args): { command: string; sha: string } {
  const command = String(args.command ?? '').trim();
  if (!command) refuse('command is required');
  if (command.includes('\0')) refuse('the command contains a NUL character');
  return { command, sha: sha256(command) };
}
/** What ran is what was asked for, letter by letter. */
function sameCommand(r: CommandAnswer, sha: string): void {
  if (r.sha256 !== sha) refuse('the cloud computer reports a different command than the one that was sent. Do not trust its result');
}
const streamText = (name: string, s: Stream | undefined, file: string): string => {
  if (!s?.total) return '';
  const rest = s.tail === null ? '' : s.tail, whole = s.tail === null && !s.from ? s.text : null;
  const body = whole !== null ? (whole.length <= 5500 ? whole : `${headChars(whole, 4000)}\n…[shortened; everything is in ${file}]…\n${tailChars(whole, 1500)}`)
    : `${headChars(s.text, 4000)}\n…[shortened from ${s.total} bytes; the captured output is in ${file}]…\n${tailChars(rest || s.text, 1500)}`;
  return `${name}:\n${body}\n`;
};

const runBash: Run = async (args, ctx, access) => {
  const { command, sha } = commandOf(args), id = randomUUID(), session = ctx.sessionId;
  const asked = Number(args.timeout_ms), timeout = Math.min(Number.isFinite(asked) && asked > 0 ? asked : COMMAND_DEFAULT_MS, COMMAND_MAX_MS);
  const handoff = ctx.steerHandoff && ctx.runId && !ctx.subAgentDepth && !ctx.ptcRead ? ctx.steerHandoff : undefined;
  return access.use(async (box) => {
    const begun = Date.now();
    let wake: () => void = () => {};
    const nudge = (): void => wake();
    ctx.signal?.addEventListener('abort', nudge);
    const unwatch = handoff?.onSteer(nudge);
    const first = { id, command, sha256: sha, cwd: cwdOf(ctx), session, timeout: timeout / 1000, wait: 2 };
    try {
      ctx.signal?.throwIfAborted();
      let r: CommandAnswer = await box.tool('start', first, { answerMs: 15_000 });
      sameCommand(r, sha);
      while (r.status.state === 'running') {
        if (ctx.signal?.aborted) {
          const { gone } = await box.tool<{ gone: boolean }>('stop', { id, session }, { answerMs: 30_000 });
          return gone ? 'Error: the command was stopped before it finished.' : 'Error: the command was told to stop, but a part of it may still be running.';
        }
        if (handoff?.pending() && handoff.allowed() && Date.now() - begun > 1000) {
          handoff.claim();
          await box.tool('keep', { id, session });
          ctx.noteToolFailure?.({ reason: 'shell_still_running' });
          const out = await box.tool('output', { id, session, offset: null, limit: 3000 });
          return `${out.data.text ? `Output so far:\n${out.data.text}\n` : '(no output yet)\n'}Moved to the background because the user sent a new message while this command was running. It was not restarted or stopped: it keeps running as background process ${id}.\n` +
            `- Read the user's new message and respond to it now.\n- Do not run the command again. Look at it with read_process_output, or stop it with kill_process. It is stopped by itself when its time limit of ${Math.round(timeout / 1000)}s is reached.`;
        }
        const woken = new Promise<null>((resolve) => { wake = () => resolve(null); });
        if (ctx.signal?.aborted || (handoff?.pending() && Date.now() - begun <= 1000)) { await new Promise((next) => { setTimeout(next, 200); }); continue; }
        const next = box.tool<CommandAnswer>('wait', { id, wait: POLL_SEC }, { answerMs: POLL_SEC * 1000 + 15_000 });
        next.catch(() => {});
        r = (await Promise.race([next, woken])) ?? r;
      }
      sameCommand(r, sha);
      const s = r.status;
      const failed = s.state === 'lost' || s.code !== 0 || s.timedOut || s.stopped;
      if (failed) ctx.noteToolFailure?.({ reason: 'shell_exit_failed', timedOut: s.timedOut });
      let out = streamText('stdout', r.out, r.logs[0]) + streamText('stderr', r.err, r.logs[1]);
      if (s.state === 'lost') return `${out}It is not known how this command ended: the program that watched it was stopped. Look at the current state before running it again.`;
      out += `exit_code: ${s.code} | wall_time: ${Number(s.elapsed).toFixed(1)}s`;
      if (s.timedOut) out += ` (timed out after ${timeout}ms; ${s.leftover ? 'a part of it could not be stopped' : 'it and everything it started was stopped'})\nFor a longer command pass timeout_ms (at most ${COMMAND_MAX_MS}). Servers and watchers belong in run_background.`;
      else if (s.stopped) out += ' (stopped)';
      else if (s.leftover) out += '\nNote: it left a process running in the background. Start processes that must keep running with run_background instead, so that you can look at them and stop them.';
      return out;
    } finally { ctx.signal?.removeEventListener('abort', nudge); unwatch?.(); }
  }, { changes: true });
};

const runBackground: Run = async (args, ctx, access) => {
  const { command, sha } = commandOf(args), id = `p-${randomUUID().slice(0, 13)}`;
  return access.use(async (box) => {
    ctx.signal?.throwIfAborted();
    const r = await box.tool<CommandAnswer>('start', { id, command, sha256: sha, cwd: cwdOf(ctx), session: ctx.sessionId, background: true, merge: true, stdin: true, timeout: null, wait: 1 }, { answerMs: 15_000 });
    sameCommand(r, sha);
    const early = r.status.state === 'running' ? '' : `\nIt has already ended with exit code ${r.status.code}.${r.out?.text ? `\n${clip(r.out.text, 4000, 1500)}` : ''}`;
    return `started background process ${id}${early}\nUse read_process_output to see its output. It ends when the cloud computer is switched off, some minutes after the last task.`;
  }, { changes: true });
};
const noProcess = (id: unknown): never => refuse(`there is no process ${id} on this cloud computer. If it was started earlier, the computer was switched off or replaced since then and the process ended with it. Start it again if it is still needed`);
const process = async <T>(work: Promise<T>, id: unknown): Promise<T> => { try { return await work; } catch (e) { if (e instanceof BoxRefusal && e.code === 'NO_COMMAND') noProcess(id); throw e; } };
const stateText = (s: CommandStatus): string => (s.state === 'running' ? 'running' : s.state === 'lost' ? 'ended, nobody knows how' : `exited${s.code === null ? '' : ` exit=${s.code}`}${s.stopped ? ', stopped' : s.timedOut ? ', time limit' : ''}`);

const listProcesses: Run = (_args, ctx, access) => access.use(async (box) => {
  const { commands } = await box.tool<{ commands: Array<{ id: string; command: string; started: number; now: number; status: CommandStatus }> }>('list', { session: ctx.sessionId }, signalOf(ctx));
  return commands.length ? commands.map((c) => `${c.id} [${stateText(c.status)}] ${Math.round(c.status.elapsed)}s · ${c.command.length > 80 ? `${c.command.slice(0, 80)}…` : c.command}`).join('\n') : '(no background processes)';
}, { changes: false });

const outputText = (id: string, r: { status: CommandStatus; data: Stream }): string =>
  `[${id} ${stateText(r.status)} · bytes ${r.data.from}-${r.data.to} of ${r.data.total}]\n${r.data.text || '(no new output)'}`;
const readOutput: Run = (args, ctx, access) => {
  const id = String(args.process_id ?? ''), offset = Number.isFinite(Number(args.offset)) && args.offset != null && Number(args.offset) >= 0 ? Math.floor(Number(args.offset)) : null;
  return access.use(async (box) => outputText(id, await process(box.tool('output', { id, session: ctx.sessionId, offset, limit: SHOWN }, signalOf(ctx)), id)), { changes: false });
};
const killProcess: Run = (args, ctx, access) => {
  const id = String(args.process_id ?? '');
  return access.use(async (box) => {
    const { gone } = await process(box.tool<{ gone: boolean }>('stop', { id, session: ctx.sessionId }, { answerMs: 30_000 }), id);
    return gone ? `process ${id} was stopped, with everything it had started` : refuse(`process ${id} was told to stop, but a part of it is still running`);
  }, { changes: true });
};
const writeInput: Run = (args, ctx, access) => {
  const id = String(args.process_id ?? ''), session = ctx.sessionId, input = typeof args.input === 'string' ? args.input : '';
  const wait = Math.min(15_000, Math.max(250, Number(args.yield_ms) || 8000)) / 1000;
  return access.use(async (box) => {
    const before = await process(box.tool<{ data: Stream }>('output', { id, session, offset: null, limit: 1 }, signalOf(ctx)), id);
    const text = input === '\x03' || !input || args.append_newline === false ? input : `${input}\n`;
    if (text) await process(box.tool('stdin', { id, session, text }), id);
    return outputText(id, await box.tool('output', { id, session, offset: before.data.total, limit: SHOWN, wait }, { answerMs: wait * 1000 + 15_000, ...signalOf(ctx) }));
  }, { changes: true });
};

// ── what still runs on this machine ──

const pluginScript: Run = (args, ctx, access, here) => {
  if (args.args != null && !Array.isArray(args.args)) return here(args);
  const list = ((args.args ?? []) as unknown[]).map((a) => (typeof a === 'string' ? a : refuse('args must be a list of strings')));
  return withScriptFiles(access, requireAccountId('plugin script'), cwdOf(ctx), list, (cwd, local) => here({ ...args, args: local }, { ...ctx, cwd }), ctx.signal);
};
const transcribe: Run = (args, ctx, access, here) => {
  if (!String(args.path ?? '').trim()) return here(args);
  const p = place(ctx, args.path);
  if (isHere(p)) return here(args);
  if (!ctx.runId) refuse('this tool only works in a running task');
  return withLocalCopy(access, runScratch(requireAccountId('transcription'), ctx.runId!), allowed(ctx, p.box), async (file) => (await here({ ...args, path: file })).split(file).join(p.box), ctx.signal);
};

// ── the list ──

const BASH_TEXT = 'Run a shell command (bash) on your cloud computer: builds, tests, git, package managers, python3 and other command-line work. Returns stdout/stderr/exit_code; the working directory is the session cwd. ' +
  'Every call is a new shell: cd and variables do not carry over. The computer is online, and you may install software (sudo works without a password). ' +
  'To look at files prefer read_file / list_dir / search_files. For a multi-step job write a script file and run it. ' +
  'Long output is shortened in the result; the result names a file with the captured output. For servers and watchers use run_background.';
const RUNS: Record<string, Run> = {
  read_file: orHere(readFile), write_file: orHere(writeFile), edit_file: orHere(editFile), multi_edit: orHere(multiEdit), list_dir: orHere(listDir),
  search_files: searchFiles, glob_files: globFiles, apply_patch: applyPatch, move_path: moving('move'), copy_path: moving('copy'), delete_path: deletePath,
  view_image: viewImage, read_document: readDocument, run_bash: runBash, run_background: runBackground,
  run_plugin_script: pluginScript, transcribe_audio: transcribe,
  list_processes: listProcesses, read_process_output: readOutput, kill_process: killProcess, write_process_input: writeInput,
};
/** Not among the tools of an account without a sandbox. */
export const SANDBOX_ONLY_TOOLS: ReadonlySet<string> = new Set(['apply_patch', 'move_path', 'copy_path', 'delete_path', 'view_image', 'read_document', 'run_bash', 'run_background', 'list_processes', 'read_process_output', 'kill_process', 'write_process_input']);

/** The same tool, described for where it now works. */
function describe(name: string, definition: Tool): Tool {
  const f = definition.function;
  const text = name === 'run_bash' ? BASH_TEXT
    : name === 'read_file' ? 'Read the text of a file on your cloud computer (path relative to the working directory). Prefer this over cat/sed in run_bash. For large files, page by line with offset/limit. ' +
      'Output is cat -n style: every line starts with its line number and a tab. Leave that prefix out of old_string in edit_file/multi_edit.'
    : name === 'read_document' ? 'Extract the text of a PDF, docx, xlsx or pptx file on your cloud computer. Use this instead of read_file for such files. The text is split into numbered pages (sheets, slides). ' +
      'A long document comes back shortened: use search:"phrase" to find where something is (literal, case-insensitive), then pages:"12-18" to read that part in full.'
    : name === 'run_plugin_script' ? "Run a script that ships inside an installed plugin's skill folder, on the service that runs you rather than on your cloud computer. Use it when a skill tells you to. " +
      'Give the skill name and the script path inside that skill folder. Arguments are a list, passed exactly as given. A file of your cloud computer that is named in an argument is copied for the script, ' +
      'and files the script writes are put into /work/plugin-output/; the result says where. Only one script runs at a time, for a few minutes at most. Your own scripts run with run_bash.'
    : name === 'delete_path' ? 'Delete a file or folder on your cloud computer, for good: there is no trash.'
    : name === 'read_process_output' ? 'Read the output of a background process (stdout and stderr together). offset is a byte offset; omit it to read the end.'
    : String(f.description ?? '').replace(/(?:user's |this |the )machine/g, 'your cloud computer').replace(/on your your/g, 'on your').replace(/ The cloud workspace currently supports only Add\/Update\./, '')
      .replace(/; works the same on macOS, Windows and Linux \([^)]*\)/, '').replace(' Use this tool when you need to "look at / read an image"; do not use read_file (it only returns a text hint for images).', '');
  const parameters = JSON.parse(JSON.stringify(f.parameters ?? {}));
  const props = parameters.properties ?? {};
  if (name === 'multi_edit') delete props.note_columns;
  if (name === 'delete_path') delete props.permanent;
  if (name === 'read_document') { delete props.ocr; delete props.revisionDetails; }
  if (name === 'run_bash' && props.timeout_ms) props.timeout_ms.description = `Timeout in milliseconds (default ${COMMAND_DEFAULT_MS}, at most ${COMMAND_MAX_MS})`;
  if (name === 'read_process_output' && props.offset) props.offset.description = `Starting byte offset (default: the last ${SHOWN} bytes)`;
  return { ...definition, function: { ...f, description: text, parameters } } as Tool;
}
const described = new WeakMap<Tool, Tool>();
const forBox = (name: string, d: Tool): Tool => { let made = described.get(d); if (!made) described.set(d, made = describe(name, d)); return made; };

async function guarded(access: SandboxAccess, ctx: ToolContext, work: () => Promise<string>): Promise<string> {
  let text: string;
  try { text = await work(); }
  catch (e) {
    if (e instanceof Refused) text = `Error: ${e.message}.`;
    else { if (ctx.signal?.aborted && !(e instanceof BoxRefusal)) throw e; text = access.explain(e); }
  }
  const news = access.news();
  return news.length ? `${text}\n\n[Note about the files of the cloud computer]\n${news.join('\n')}` : text;
}

/** The version of a tool for a place that is not this machine. null = the tool has nothing to do with files. */
export function toolFor<T extends ToolDef>(tool: T, where: Exclude<Where, { kind: 'local' }>): T | null {
  const run = Object.hasOwn(RUNS, tool.name) ? RUNS[tool.name] : undefined;
  if (!run) return null;
  const here = async (args: Args, ctx: ToolContext): Promise<string> => String(await tool.execute(args, ctx));
  const execute = async (args: Args, ctx: ToolContext): Promise<string> => {
    const now = sandboxWhere(); // what is fixed for this account, not what was true when the list was made
    if (now.kind === 'sandbox') return guarded(now.access, ctx, () => run(args, ctx, now.access, (a, c) => here(a, c ?? ctx)));
    if (now.kind === 'local') return UNKNOWN_PLACE;
    const p = typeof args.path === 'string' && args.path.trim() && ['read_file', 'write_file', 'edit_file', 'multi_edit', 'list_dir'].includes(tool.name) ? place(ctx, args.path) : null;
    return p && isHere(p) ? here({ ...args, path: p.here }, ctx) : UNKNOWN_PLACE;
  };
  // The first one may have to wait until the sandbox is open and the files are back. Every request has a limit of its own.
  const capabilities = { ...tool.capabilities, defaultTimeoutMs: Math.max(tool.capabilities?.defaultTimeoutMs ?? 0, CALL_MS) } as ToolDef['capabilities'];
  if (where.kind === 'unknown') return { ...tool, execute, elsewhere: true };
  return { ...tool, execute, elsewhere: true, capabilities, definition: forBox(tool.name, tool.definition), ...(tool.definitionFor ? { definitionFor: (ctx: ToolContext) => forBox(tool.name, tool.definitionFor!(ctx)!) } : {}) };
}
