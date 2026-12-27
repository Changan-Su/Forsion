import { deliveryIntent, requestedDelivery } from './delivery.js';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ToolCall } from '../core/types.js';
import { pathWithin } from '../sandbox/hostSandboxProtection.js';
import { comparableArgs } from './repeatedToolFailure.js';

type Result = {
  tool_call_id: string;
  name?: string;
  isError?: boolean;
  parked?: boolean;
  content?: unknown;
  truncated?: boolean;
  metadata?: { shellTimedOut?: boolean; truncated?: boolean; partial?: boolean };
};
const reads = new Set(['read_file', 'list_dir', 'search_files', 'glob_files', 'list_files', 'view_image', 'use_skill']);
const stages = [
  [4, 'Check whether the target and its existing examples already suffice. Prefer a minimal local edit and validation.'],
  [7, 'Before exploring further, identify the specific fact still missing for this edit. If none, apply the requested change and validate it.'],
  [10, 'Reassess the original request. Avoid unrelated examples or implementation research. Resolve only a concrete blocker.'],
  [15, 'Replan around the requested file. Use the smallest safe edit and verify it, or explain the unresolved blocker.'],
] as const;

function args(call: ToolCall): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(call.function.arguments);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* malformed calls are handled by the registry */ }
}

type ReadBatch = { key: string; versions: Map<string, string> };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
// Host/workspace pagination, search caps and outputPersist/contextBudget previews.
// These markers can only disqualify a result, never trigger a notice.
const incomplete = /…\[(?:line \d+ alone exceeds|\d+ (?:more line|chars omitted)|capped at|omitted |tool output too large:)|\b(?:scan capped at|hit cap) \d+|\[truncated\b/i;

// Scope is fixed for the lifetime of a guard. A batch must be wholly comparable.
function readBatch(calls: ToolCall[], byId: Map<string, Result>): ReadBatch | { unknown: string } | undefined {
  if (!calls.length || calls.length > 64 || byId.size !== calls.length) return;
  const seen = new Set<string>();
  const versions = new Map<string, string>();
  const entries: string[] = [];
  for (const call of calls) {
    const { name, arguments: raw } = call.function;
    const result = byId.get(call.id);
    if (!reads.has(name) || typeof raw !== 'string' || raw.length >= 4096 || !call.id || seen.has(call.id) ||
        result?.isError !== false || result.parked || (result.name !== undefined && result.name !== name) ||
        result.truncated || result.metadata?.truncated || result.metadata?.partial || result.metadata?.shellTimedOut) return;
    seen.add(call.id);
    const input = args(call);
    if (!input) return;
    const request = digest(JSON.stringify([name, comparableArgs(name, input)]));
    // Older callers only supply success. Never mix that signal with verified results.
    if (result.content === undefined) return calls.length === 1 ? { unknown: request } : undefined;
    // Image bytes travel separately and a skill load can stage files in the sandbox.
    if (name === 'view_image' || name === 'use_skill') return;
    const text = result.content;
    if (typeof text !== 'string' || !text.length || text.length > 65_536 || incomplete.test(text)) return;
    if (name === 'read_file' && text.includes('read_file returns text only.')) return;
    const version = digest(text);
    if (versions.has(request) && versions.get(request) !== version) return;
    versions.set(request, version);
    entries.push(request + version);
  }
  // Sorting preserves multiplicity even when completion order and call IDs change.
  return { key: digest(entries.sort().join('')), versions };
}

// Only explicit single-note edits. Never infer edit intent from the contents of a file or a tool response.
function editTarget(text: string, cwd: string): string | undefined {
  if (text.length > 1500) return;
  const links = [...text.matchAll(/\[\[([^\]|\n]+\.md)(?:\|[^\]\n]*)?\]\]/gi)];
  const request = text.replace(/\[\[[^\]]*\]\]/g, '');
  if (links.length > 1 || /讲解|解释|检查|看看|是否|调研|研究|分析|排查|对比|查找|搜索|源码|冲突|合并|跨库|多篇|不改|勿改|禁止|无需修改|不要|先别|只读|方案|如何|怎么|[?？]/.test(request)) return;
  if (/explain|review|inspect|verify|research|investigat|debug|analy[sz]|compar|read.only|without|do not|don't|merge|conflict|plan\b/i.test(request)) return;
  if (!/修改|改成|改为|改一下|分栏|并排|重排|调整|排版|替换|润色|重命名|\b(edit|rewrite|replace|reformat|rearrange|rename|update|arrange)\b/i.test(request)) return;
  const plain = [...request.matchAll(/(?:^|[\s"'])([^\s"']+\.md)(?=$|[\s"'，。,:])/gi)];
  if (links.length + plain.length !== 1) return;
  return path.resolve(cwd, (links[0] ?? plain[0])[1]);
}

// Heuristic for a nudge only. It never grants access, changes approvals or classifies a command as safe.
function probe(command: string): boolean {
  return /^(?:cd\s+[^;&\n]+&&\s*)?(?:ls|grep|rg|find|cat|head|tail|sed|wc|stat|pwd|du|fd|tree)\b/.test(command.trim());
}

export class TaskProgressGuard {
  private target?: string;
  private scope?: string;
  private rounds = 0;
  private stage = 0;
  private since = 0;
  private deferred = new Set<'probe' | 'scan' | 'tree'>();
  private warnedTimeout = false;
  private history: ReadBatch[] = [];
  private warnedReads = false;
  private unknownRead?: string;
  private unknownRepeats = 0;
  private awaitingDraft: boolean;
  private draftNotice?: string;
  private readNotice?: string;
  private noteNotice?: string;
  get notice(): string | undefined { return this.draftNotice ?? this.noteNotice ?? this.readNotice; }

  constructor(text: string, private cwd = process.cwd(), private vault?: string) {
    this.target = editTarget(text, cwd);
    const intent = deliveryIntent(text);
    this.awaitingDraft = !intent && requestedDelivery(text).includes('file');
    if (intent === 'draft') {
      this.draftNotice = 'The user wants the current draft. Stop optional expansion now. Finish in-flight saves and essential checks, share what opens, and list gaps. This adds no permissions.';
    } else if (intent === 'resume') {
      this.draftNotice = 'Before resuming, read back the current file revision and prior external effects. Preserve user edits, skip confirmed actions, and pause for verification of unknown outcomes. Never blindly repeat submissions, payments or writes.';
    }
  }

  // Defer the first unrelated directory probe and the first broad recursive scan separately.
  // The model can retry if actually needed. Only static, engine-authored text is returned.
  before(call: ToolCall): string | undefined {
    if (!this.scope || this.rounds < 2) return;
    const name = call.function.name;
    if (!reads.has(name) && name !== 'run_bash') return;
    const a = args(call) ?? {};
    let location: unknown;
    let scan = false;
    let tree = false;
    if (name === 'run_bash' && typeof a.command === 'string') {
      const command = a.command.trim();
      // A probe launched from a parent directory may be checking the named file itself.
      if (this.target && command.includes(path.basename(this.target))) return;
      scan = /\b(?:rg|find|grep\s+-[a-zA-Z]*[rR][a-zA-Z]*)\b/.test(command);
      tree = scan && /^cd\s+[^;&\n]+&&\s*for\s/.test(command);
      if (!probe(command) && !tree) return;
      location = /^(?:cd|ls)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(command)?.slice(1).find(Boolean);
    } else if (name === 'read_file' || name === 'list_dir') {
      location = a.path;
    } else if (name === 'search_files' || name === 'glob_files') {
      // Built-in search tools operate on cwd, with no path argument.
      location = this.cwd;
      scan = true;
    }
    if (typeof location !== 'string' || location.startsWith('-') || pathWithin(path.resolve(this.cwd, location), this.scope)) return;
    const kind = tree ? 'tree' : scan ? 'scan' : 'probe';
    if (this.deferred.has(kind)) return;
    this.deferred.add(kind);
    return 'Not run: this probe appears outside the note workspace. You already read the requested file. Reuse its structure and validate locally if sufficient. Retry only if a concrete dependency requires it.';
  }

  get editingNote(): boolean { return !!this.scope; }

  // For progress outside the tool batch, e.g. a background job changing state.
  resetReads(): void {
    this.history = [];
    this.warnedReads = false;
    this.unknownRead = undefined;
    this.unknownRepeats = 0;
    this.readNotice = undefined;
  }

  private recordReads(batch: ReturnType<typeof readBatch>): void {
    if (!batch) return this.resetReads();
    if ('unknown' in batch) {
      if (this.unknownRead !== batch.unknown) this.resetReads();
      this.unknownRead = batch.unknown;
      if ([3, 5, 8].includes(++this.unknownRepeats)) {
        this.readNotice = 'The same read succeeded ' + this.unknownRepeats + ' times in succession. Check its result before repeating it. Change approach or finish if sufficient.';
      }
      return;
    }
    // A changing result (even v1/v2/v1/v2) is progress, not a two-batch cycle.
    const recent = this.history.slice(0, 2);
    if (this.unknownRead || recent.some(prev => {
      for (const [request, version] of batch.versions) {
        if (prev.versions.has(request) && prev.versions.get(request) !== version) return true;
      }
      return false;
    })) this.resetReads();
    if (!recent.some(prev => prev.key === batch.key)) this.warnedReads = false;
    this.history.unshift(batch);
    if (this.history.length > 6) this.history.pop();
    if (this.warnedReads) return;
    const [a, b, c, d, e, f] = this.history;
    const same = a.key === b?.key && a.key === c?.key;
    const alternating = a.key === c?.key && a.key === e?.key && b.key === d?.key && b.key === f?.key;
    if (!same && !alternating) return;
    this.warnedReads = true;
    this.readNotice = (same && batch.versions.size === 1
      ? 'The same read succeeded three times with unchanged evidence.'
      : 'These reads returned the same evidence.') +
      ' Use it now, or check a specific missing fact that could change the result.';
  }

  // One batch = one decision. Count even successful repeated reads, but never force completion.
  record(calls: ToolCall[], results: Result[], now = Date.now()): void {
    this.draftNotice = this.noteNotice = this.readNotice = undefined;
    const byId = new Map(results.map(r => [r.tool_call_id, r]));
    if (this.awaitingDraft) {
      const succeeded = (name: string) => calls.some(c => {
        const r = byId.get(c.id);
        return c.function.name === name && !!c.id && r?.isError === false && !r.parked &&
          (!r.name || r.name === name) && !r.truncated && !r.metadata?.truncated &&
          !r.metadata?.partial && !r.metadata?.shellTimedOut &&
          results.filter(x => x.tool_call_id === c.id).length === 1 && calls.filter(x => x.id === c.id).length === 1;
      });
      if (succeeded('display_file')) this.awaitingDraft = false;
      else if (succeeded('write_file') || succeeded('edit_file')) {
        this.awaitingDraft = false;
        this.draftNotice = 'A file write succeeded. Reopen the requested artifact and check required sections and placeholders. Once usable, share this revision before optional expansion. A write alone does not prove delivery.';
      }
    }
    this.recordReads(results.length === calls.length ? readBatch(calls, byId) : undefined);
    if (!this.target) return;
    let exploring = false;
    for (const call of calls) {
      const result = byId.get(call.id);
      if (!result || result.parked || result.isError === undefined) continue;
      const name = call.function.name;
      const a = name === 'read_file' || name === 'run_bash' ? args(call) ?? {} : {};
      const targetRead = name === 'read_file' && typeof a.path === 'string' && path.resolve(this.cwd, a.path) === this.target;
      if (targetRead && !this.scope && !result.isError) {
        this.scope = this.vault && pathWithin(this.target, this.vault) ? this.vault : path.dirname(this.target);
        this.since = now;
        continue;
      }
      if (!this.scope || targetRead || name === 'use_skill') continue;
      if (name === 'run_bash' && result.metadata?.shellTimedOut && !this.warnedTimeout) {
        this.warnedTimeout = true;
        this.noteNotice = 'The shell command timed out. Reassess whether this search is necessary. Narrow it if needed. Check for partial effects before retrying.';
        continue;
      }
      if (reads.has(name) || (name === 'run_bash' && typeof a.command === 'string' && probe(a.command))) exploring = true;
      else if (!result.isError && name !== 'run_bash') {
        // Unknown shells (e.g. image inspection scripts) don't count as probes or confirm a write.
        this.noteNotice = this.scope = this.target = undefined;
        return;
      }
    }
    if (!exploring || !this.scope) return;
    this.rounds++;
    const next = stages[this.stage];
    if (!this.notice && next && (this.rounds >= next[0] || (this.stage === 0 && this.rounds >= 2 && now - this.since >= 45_000))) {
      this.noteNotice = next[1] + ' Preserve unrelated content and respect all permissions. Do not guess missing information.';
      this.stage++;
    }
  }
}
