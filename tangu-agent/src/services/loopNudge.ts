import { createHash } from 'node:crypto';
import type { ToolCall } from '../core/types.js';
import { comparableArgs } from './repeatedToolFailure.js';

/**
 * Notices when a run goes in circles and says so once. It never blocks a call or ends a run.
 *
 * Two signals, both independent of what the task is:
 *   repeat    the same call returned the same result again within a few steps
 *   looking   a long unbroken stretch of steps that only looked things up
 *
 * TaskProgressGuard covers consecutive identical reads and single-note edits;
 * RepeatedToolFailureGuard ends a run whose whole batch keeps failing identically.
 */
export type LoopNudge = { kind: 'repeat' | 'looking'; count: number; tool?: string; text: string };

type Result = { tool_call_id: string; isError?: boolean; parked?: boolean; content?: unknown; hasImage?: boolean };

/** A repeat further apart than this is a re-check, not a circle. */
export const REPEAT_WINDOW_STEPS = 12;
export const REPEAT_EVERY = 3;
export const LOOKING_STEPS: readonly number[] = [15, 30, 60];
const MAX_TRACKED = 200;

// Calling these again with the same arguments is how they are used: waiting, polling, or driving a UI.
const repeatable = /wait|poll|background|status|process|datetime|screenshot|observe|snapshot|press|click|scroll|swipe|tap|type|drag|undo|redo|navigate/i;
// The next identical check may be verifying this change.
const changes = /^(?!todo_)(?:.*_)?(?:write|edit|patch|update|create|delete|remove|move|rename|insert|append|save)(?:_|$)/i;
const looks = /(?:^|_)(?:read|list|search|glob|find|view|query|recall)_/; // Also amadeus_read_note and similar prefixed names.
// Time passes in these, so asking the same thing afterwards is a fresh question.
const waits = /wait|poll/i;
const sleeps = /\bsleep\s+\d/;
const lookCommand = /^(?:cd|ls|grep|rg|find|fd|cat|head|tail|sed|awk|wc|stat|pwd|du|tree|file|which|type|echo|printf|sort|uniq|cut|tr|jq|xargs|sqlite3|true|git\s+(?:log|show|diff|status|grep|blame|branch|ls-files))\b/;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
// run_bash ends its result with the elapsed time (hostExec.ts), which differs between otherwise identical runs.
const withoutElapsed = (name: string, content: string) => name === 'run_bash'
  ? content.replace(/^(exit_code: \S+ \| wall_time: )[\d.]+s/gm, '$1')
  : content;

function parse(call: ToolCall): unknown {
  try { return JSON.parse(call.function.arguments); } catch { return call.function.arguments; }
}

function commandOf(args: unknown): string {
  const command = (args as { command?: unknown } | null)?.command;
  return typeof command === 'string' ? command : '';
}

/** Heuristic for a reminder only. An unrecognized command counts as doing something. */
function onlyLooks(command: string): boolean {
  const raw = command.trim();
  if (!raw || raw.length > 4000 || /\$\(|`|<</.test(raw)) return false;
  if (/\bsed\s+(?:-\S+\s+)*-\w*i|\bfind\b.*\s-(?:delete|exec)|\bxargs\b(?!\s+(?:-\S+\s+)*(?:grep|cat|ls|wc|head|stat)\b)/.test(raw)) return false;
  if (/\bsqlite3\b/.test(raw) && /\b(?:insert|update|delete|drop|alter|create|replace|vacuum)\b/i.test(raw)) return false;
  const bare = raw.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'Q').replace(/\d?>&\d|\d?>\s*\/dev\/null/g, '');
  if (bare.includes('>')) return false;
  return bare.split(/&&|\|\||[;|\n]/).map(part => part.trim()).filter(Boolean).every(part => lookCommand.test(part));
}

export class LoopNudgeGuard {
  private step = 0;
  private lookingSteps = 0;
  private seen = new Map<string, { version: string; count: number; step: number }>();
  notice?: LoopNudge;

  /** countLooking is false where reading is the assignment, such as plan mode. */
  constructor(private countLooking = true) {}

  /** New input or an outside event can change what a repeated call would return. */
  reset(): void {
    this.seen.clear();
    this.lookingSteps = 0;
    this.notice = undefined;
  }

  /** One call per model step, after its tools have settled. */
  record(calls: ToolCall[], results: Result[]): void {
    this.step++;
    this.notice = undefined;
    const byId = new Map(results.map(result => [result.tool_call_id, result]));
    const ran = calls.filter(call => { const result = byId.get(call.id); return result && !result.parked; });
    if (!ran.length) { this.lookingSteps = 0; return; }

    const changed = (call: ToolCall) => changes.test(call.function.name) && byId.get(call.id)?.isError !== true;
    if (ran.some(call => changed(call) || waits.test(call.function.name) || sleeps.test(commandOf(parse(call))))) this.seen.clear();
    for (const [key, entry] of this.seen) if (this.step - entry.step > REPEAT_WINDOW_STEPS) this.seen.delete(key);

    let looking = this.countLooking;
    for (const call of ran) {
      const { name } = call.function;
      const result = byId.get(call.id)!;
      const args = parse(call);
      const command = commandOf(args);
      if (!(looks.test(name) && !repeatable.test(name) && !changes.test(name)) && !(name === 'run_bash' && onlyLooks(command))) looking = false;
      // The pixels are not part of the text, so equal text does not mean an equal image.
      if (repeatable.test(name) || changed(call) || name === 'view_image' || result.hasImage) continue;
      if (sleeps.test(command) || typeof result.content !== 'string') continue;

      const key = digest(JSON.stringify([name, comparableArgs(name, args)]));
      const version = digest(withoutElapsed(name, result.content));
      const prior = this.seen.get(key);
      // Two identical calls in one step are one decision.
      if (prior?.step === this.step && prior.version === version) continue;
      const count = prior?.version === version ? prior.count + 1 : 1;
      this.seen.delete(key);
      this.seen.set(key, { version, count, step: this.step });
      if (count % REPEAT_EVERY === 0 && !this.notice) this.notice = {
        kind: 'repeat', count, tool: name,
        text: 'You have now made the same ' + name.replace(/[^\w-]/g, '').slice(0, 64) + ' call ' + count +
          ' times and got the same result each time. Repeating it adds nothing unless something it depends on has changed.' +
          ' Use that result, take a different approach, or tell the user what is blocking you.',
      };
    }
    while (this.seen.size > MAX_TRACKED) this.seen.delete(this.seen.keys().next().value!);

    this.lookingSteps = looking ? this.lookingSteps + 1 : 0;
    if (!this.notice && LOOKING_STEPS.includes(this.lookingSteps)) this.notice = {
      kind: 'looking', count: this.lookingSteps,
      text: 'The last ' + this.lookingSteps + ' steps only looked things up. Nothing was changed or delivered.' +
        ' If the request needs this much reading, carry on and cover all of it.' +
        ' Otherwise act on what you have. If no available tool can do what was asked, tell the user that instead of searching for a workaround.',
    };
  }
}
