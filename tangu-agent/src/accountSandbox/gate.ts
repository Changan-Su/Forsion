/**
 * Where the files and commands of an account are at this moment: on this machine, in its own sandbox, or not known.
 *
 * This is the only place that says so. The answer is fixed for as long as anything works for the account (`enter`), so a
 * task that started in one place never ends in the other. Whoever needs it later reads the fixed answer.
 *
 * - No sandboxes assembled: always 'local', at once, and nothing else of src/accountSandbox/ is involved.
 * - 'unknown' is not 'local'. Files must not be touched here while it is not known whether they live somewhere else.
 *
 * A leaf on purpose: path rules, tools, routes and the task loop all ask here.
 */
import { currentAccountId } from '../core/accountScope.js';
import type { ToolDef } from '../tools/toolRegistry.js';
import type { SandboxAccess } from './access.js';

export type Where = { kind: 'local' } | { kind: 'sandbox'; access: SandboxAccess } | { kind: 'unknown'; why: string };
export interface GateBackend {
  /** Asks the host. Never throws: no answer is 'unknown'. */
  where(account: string): Promise<Where>;
  /** At once and without asking: false = this account certainly has no sandbox. */
  may(account: string): boolean;
  /** Nobody works for the account any more. */
  left(account: string, access: SandboxAccess): void;
  /** The version of a tool for this place, or null for a tool that is the same everywhere. */
  tool<T extends ToolDef>(tool: T, where: Exclude<Where, { kind: 'local' }>): T | null;
  /** Copies the folder of a skill into the sandbox and says where it is there. */
  skill(access: SandboxAccess, dir: string, name: string, signal?: AbortSignal): Promise<string>;
  /** Tools an account only has in a sandbox. */
  extra: ReadonlySet<string>;
}

const LOCAL: Where = { kind: 'local' };
interface Pin { count: number; where?: Where; ready: Promise<unknown> }
const pins = new Map<string, Pin>();
let backend: GateBackend | null = null;

export function setAccountSandboxGate(next: GateBackend | null): void { backend = next; pins.clear(); }
export const accountSandboxGate = (): GateBackend | null => backend;

/** For the account of the running context. Outside of `enter` it is not known, unless the account never had a sandbox. */
export function sandboxWhere(): Where {
  if (!backend) return LOCAL;
  const account = currentAccountId();
  if (!account) return LOCAL;
  const pin = pins.get(account);
  return pin?.where ?? (pin || backend.may(account) ? { kind: 'unknown', why: 'It was not checked where the files of this account are.' } : LOCAL);
}
export function sandboxAccess(): SandboxAccess | null { const w = sandboxWhere(); return w.kind === 'sandbox' ? w.access : null; }

/** Whether something works for this account with the files of this machine: no sandbox may be filled from them meanwhile. */
export const worksLocally = (account: string): boolean => pins.get(account)?.where?.kind === 'local';

/** Fixes the place until the returned function is called. Asked again only while the answer is 'unknown'. */
export async function enterAccountSandbox(): Promise<() => void> {
  const at = backend, account = currentAccountId();
  if (!at || !account) return () => {};
  let pin = pins.get(account);
  if (!pin) pins.set(account, pin = { count: 0, ready: Promise.resolve() });
  const mine = pin;
  if (!mine.count++ || mine.where?.kind === 'unknown') {
    const asked = mine.ready = at.where(account).catch((e): Where => ({ kind: 'unknown', why: String(e?.message || e) })).then((w) => { if (mine.ready === asked) mine.where = w; });
  }
  let left = false;
  const leave = (): void => {
    if (left) return;
    left = true;
    if (--mine.count) return;
    if (pins.get(account) === mine) pins.delete(account);
    if (mine.where?.kind === 'sandbox') at.left(account, mine.where.access);
  };
  // A second asking may have replaced the first one while this waited.
  for (let seen: unknown; seen !== mine.ready;) { seen = mine.ready; await mine.ready; }
  return leave;
}
export async function inAccountSandbox<T>(work: () => Promise<T>): Promise<T> {
  if (!backend) return work();
  const leave = await enterAccountSandbox();
  try { return await work(); } finally { leave(); }
}
