/**
 * An account's sandbox as one stretch of work uses it: the task on the machine begins with the first tool that needs it and
 * ends with the last user, and what the model has to be told about its files is told once.
 */
import { BoxError, BoxRefusal, BoxUnknown, type AccountBox } from './box.js';
import { AccountSandboxError, type AccountMachine, type SandboxView } from './machine.js';

const at = (iso: string | null): string => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'never');
const names = (v: SandboxView): string => `${v.leftOut.slice(0, 10).map((f) => `${f.path} (${f.why})`).join(', ')}${v.leftOutCount > 10 ? `, and ${v.leftOutCount - 10} more` : ''}`;

export class SandboxAccess {
  private task: Promise<() => Promise<void>> | null = null;
  private told = new Set<string>();

  constructor(readonly machine: AccountMachine) {}

  /** `changes` = the work may change files. */
  async use<T>(work: (box: AccountBox) => Promise<T>, opts: { changes: boolean }): Promise<T> {
    if (!this.task) {
      const task = this.task = this.machine.beginTask();
      task.catch(() => { if (this.task === task) this.task = null; }); // the next tool tries again
    }
    await this.task;
    return this.machine.use(work, opts);
  }
  /** Saves what changed. The caller does not wait for it. */
  async finish(): Promise<void> {
    const task = this.task;
    this.task = null;
    const end = await task?.catch(() => null);
    await end?.();
  }

  /** What is wrong with the files right now, in words for the model. Each thing once. `all` = everything, for the prompt; tool results still say it once, where it is noticed. */
  news(all = false): string[] {
    const v = this.machine.view(), out: string[] = [];
    const say = (key: string, text: string): void => { if (all || !this.told.has(key)) out.push(text); if (!all) this.told.add(key); };
    if (v.lost) say(`lost ${v.lost.since}`, `The cloud computer ended unexpectedly and was replaced. Changes made to files after ${at(v.lost.since)} were lost; everything saved until ${at(v.lost.savedAt)} is there. Tell the user this, with the time, and which work it affects. Look which files are there (list_dir) before you call one lost or build on it.`);
    if (v.failure) say(`failure ${v.failure.since}`, `Files could not be saved since ${at(v.failure.since)}. They still exist on the running cloud computer, and saving is tried again every minute. Do not tell the user that their files are saved.`);
    if (v.leftOutCount) say(`left ${v.leftOutCount} ${names(v)}`, `These files are NOT saved and will be gone when the cloud computer is switched off: ${names(v)}. Tell the user if any of them matters.`);
    return out;
  }

  /** An error of the sandbox in words for the model. */
  explain(e: unknown): string {
    if (e instanceof BoxRefusal) return `Error: ${e.message}`;
    if (e instanceof BoxUnknown) return `Error: ${e.message}`;
    if (e instanceof BoxError) return e.kind === 'gone' ? 'Error: the connection to the cloud computer broke, so it is not known whether this was done. Look at the current state before doing it again.' : `Error: ${e.message}`;
    if (!(e instanceof AccountSandboxError)) return `Error: ${String((e as Error)?.message || e)}`;
    const files = this.machine.saved ? 'All files are saved.' : 'Not everything is saved yet, so do not say that it is.';
    if (e.problem === 'limit') {
      const b = e.budget;
      const why = b?.reached === 'monthly' ? "this month's time for cloud computers is used up" : b?.reached === 'stopped' ? 'cloud computers are switched off at the moment'
        : `today's time on the cloud computer is used up${b?.dailyMinutes ? ` (${b.dailyMinutes} minutes a day). It is available again after midnight, China time` : ''}`;
      return `Error: ${why}. ${files} Do not try again. Tell the user this, and also when it is available again if that is known. You can still talk with them and use memory.`;
    }
    if (e.problem === 'busy') return 'Error: all cloud computers are in use right now. Nothing was done. Tell the user to try again in a few minutes; do not keep trying.';
    if (e.problem === 'lost') return 'Error: the cloud computer ended, so it is not known whether this was done. The next command or file operation starts a new one with the saved files. Look at the current state before doing it again.';
    if (e.problem === 'unknown' || e.problem === 'open-failed') return `Error: the cloud computer cannot be reached right now (${e.message}). Nothing was done, and the files were not looked at: this says nothing about whether they exist. Tell the user and suggest trying again in a few minutes.`;
    return `Error: ${e.message}. Nothing was done. ${files}`;
  }
}
/** When it could not even be asked whether the account has a sandbox. */
export const UNKNOWN_PLACE = 'Error: it cannot be checked right now where the files of this account are, so nothing was read or changed. This says nothing about whether a file exists. Tell the user and suggest trying again in a few minutes. Conversation and memory still work.';
