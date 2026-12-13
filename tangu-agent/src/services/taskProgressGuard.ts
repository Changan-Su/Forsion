import path from 'node:path';
import type { ToolCall } from '../core/types.js';
import { pathWithin } from '../sandbox/hostSandboxProtection.js';
import { sortedJson } from './repeatedToolFailure.js';

type Result = { tool_call_id: string; isError?: boolean; metadata?: { shellTimedOut?: boolean } };
const reads = new Set(['read_file', 'list_dir', 'search_files', 'glob_files', 'list_files', 'view_image', 'use_skill']);
const stages = [
  [4, 'Check whether the target and its existing examples already suffice. Prefer a minimal local edit and validation.'],
  [7, 'Before exploring further, identify the specific fact still missing for this edit. If none, apply the requested change and validate it.'],
  [10, 'Reassess the original request. Avoid unrelated examples or implementation research. Resolve only a concrete blocker.'],
  [15, 'Replan around the requested file. Use the smallest safe edit and verify it, or explain the unresolved blocker.'],
] as const;

function args(call: ToolCall): Record<string, unknown> {
  try {
    const value = JSON.parse(call.function.arguments);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* malformed calls are handled by the registry */ }
  return {};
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
  private previous = '';
  private repeats = 0;
  notice?: string;

  constructor(text: string, private cwd = process.cwd(), private vault?: string) {
    this.target = editTarget(text, cwd);
  }

  // Defer the first unrelated directory probe and the first broad recursive scan separately.
  // The model can retry if actually needed. Only static, engine-authored text is returned.
  before(call: ToolCall): string | undefined {
    if (!this.scope || this.rounds < 2) return;
    const name = call.function.name;
    if (!reads.has(name) && name !== 'run_bash') return;
    const a = args(call);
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

  // One batch = one decision. Count even successful repeated reads, but never force completion.
  record(calls: ToolCall[], results: Result[], now = Date.now()): void {
    this.notice = undefined;
    const byId = new Map(results.map(r => [r.tool_call_id, r]));
    const single = calls.length === 1 && calls[0];
    const key = single && single.function.arguments.length < 4096 && reads.has(single.function.name) && byId.get(single.id)?.isError === false
      ? JSON.stringify([single.function.name, sortedJson(args(single))]) : '';
    this.repeats = key && key === this.previous ? this.repeats + 1 : 1;
    this.previous = key;
    if ([3, 5, 8].includes(this.repeats)) {
      this.notice = 'The same read succeeded ' + this.repeats + ' times in succession. Check its result before repeating it. Change approach or finish if sufficient.';
    }
    if (!this.target) return;
    let exploring = false;
    for (const call of calls) {
      const result = byId.get(call.id);
      if (!result || result.isError === undefined) continue;
      const name = call.function.name;
      const a = name === 'read_file' || name === 'run_bash' ? args(call) : {};
      const targetRead = name === 'read_file' && typeof a.path === 'string' && path.resolve(this.cwd, a.path) === this.target;
      if (targetRead && !this.scope && !result.isError) {
        this.scope = this.vault && pathWithin(this.target, this.vault) ? this.vault : path.dirname(this.target);
        this.since = now;
        continue;
      }
      if (!this.scope || targetRead || name === 'use_skill') continue;
      if (name === 'run_bash' && result.metadata?.shellTimedOut && !this.warnedTimeout) {
        this.warnedTimeout = true;
        this.notice = 'The shell command timed out. Reassess whether this search is necessary. Narrow it if needed. Check for partial effects before retrying.';
        continue;
      }
      if (reads.has(name) || (name === 'run_bash' && typeof a.command === 'string' && probe(a.command))) exploring = true;
      else if (!result.isError && name !== 'run_bash') {
        // Unknown shells (e.g. image inspection scripts) don't count as probes or confirm a write.
        this.notice = this.scope = this.target = undefined;
        return;
      }
    }
    if (!exploring || !this.scope) return;
    this.rounds++;
    const next = stages[this.stage];
    if (!this.notice && next && (this.rounds >= next[0] || (this.stage === 0 && this.rounds >= 2 && now - this.since >= 45_000))) {
      this.notice = next[1] + ' Preserve unrelated content and respect all permissions. Do not guess missing information.';
      this.stage++;
    }
  }
}
