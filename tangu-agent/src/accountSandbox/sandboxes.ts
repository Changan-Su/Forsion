/**
 * The sandboxes of all accounts of one engine: who has one, one state machine each, and the clock that drives them.
 * Only assembled when the host offers it (hostFromEnv). An account that is not on the host's list never gets a machine
 * here, and everything else works for it as if this did not exist.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { accountHome, accountWorkspaceDir } from '../core/accountScope.js';
import { minutesMs, multiAccountLimits } from '../core/multiAccountLimits.js';
import { SandboxAccess } from './access.js';
import { setAccountSandboxGate, worksLocally, type Where } from './gate.js';
import type { AccountSandboxHost, HostStatus } from './host.js';
import { noteAnswer, saidNo } from './lastAnswer.js';
import { localFiles } from './localFiles.js';
import { AccountMachine, type MachineDeps, type SandboxView } from './machine.js';
import { fileStateStore } from './stateStore.js';
import { stageSkill } from './bridge.js';
import { SANDBOX_ONLY_TOOLS, toolFor } from './tools.js';

const STATUS_MS = 60_000;
const TICK_MS = 5000;
/** How long the last answer on disk stands in for the host before the host is asked again. */
const STAND_IN_MS = 5000;

export interface AccountSandboxes {
  /**
   * Asked of the host at most once a minute. When it cannot be asked, this throws: unknown is not "no". The exception is an
   * account whose last answer on disk is "not on the list", when this process never opened a sandbox for it and there is no
   * record of one: then the answer is false.
   */
  enrolled(account: string): Promise<boolean>;
  machine(account: string): AccountMachine;
  /** Starts it ahead of its first use. False = something still works with the files of this machine. */
  openAhead(account: string): boolean;
  /** null = this account has no sandbox. */
  view(account: string): Promise<SandboxView | null>;
  dispose(): void;
}

export function createAccountSandboxes(opts: { host: AccountSandboxHost; log?: (m: string) => void; onLimit?: (account: string) => void; connect?: MachineDeps['connect'] }): AccountSandboxes {
  const log = opts.log ?? ((m: string) => console.log(m));
  const machines = new Map<string, AccountMachine>();
  const known = new Map<string, { at: number; answer: Promise<HostStatus>; no?: boolean }>();
  const recordFile = (account: string): string => join(accountHome(account), 'account-sandbox.json');
  /** Accounts this process had a machine for, also after they were taken off the list, and those whose old "no" could not be removed. */
  const used = new Set<string>();
  /** A record that cannot be looked at counts as one. */
  const hadOne = (account: string): boolean => {
    if (used.has(account)) return true;
    try { lstatSync(recordFile(account)); return true; } catch (e: any) { return e?.code !== 'ENOENT'; }
  };
  const status = (account: string): Promise<HostStatus> => {
    const last = known.get(account);
    if (last && Date.now() - last.at < STATUS_MS) return last.answer;
    const answer = opts.host.status(account).then(
      (s) => { try { noteAnswer(account, s.enrolled, log); } catch (e) { used.add(account); throw e; } return s; },
      (e): HostStatus => { if (hadOne(account) || !saidNo(account)) throw e; entry.at = Date.now() - STATUS_MS + STAND_IN_MS; return { enrolled: false }; });
    const entry: { at: number; answer: Promise<HostStatus>; no?: boolean } = { at: Date.now(), answer };
    known.set(account, entry);
    answer.then((s) => { entry.no = !s.enrolled; }, () => {});
    answer.catch(() => { if (known.get(account)?.answer === answer) known.delete(account); }); // a failure is not remembered
    if (known.size > 1000) for (const [id, k] of known) if (Date.now() - k.at > STATUS_MS) known.delete(id);
    return answer;
  };
  const machine = (account: string): AccountMachine => {
    let m = machines.get(account);
    if (!m) {
      const idle = (): number => minutesMs(multiAccountLimits().sandboxIdleMinutes);
      m = new AccountMachine({ user: account, host: opts.host, log, connect: opts.connect, onLimit: () => opts.onLimit?.(account),
        store: fileStateStore(recordFile(account), log),
        local: localFiles([{ dir: accountWorkspaceDir(account), to: '' }, { dir: join(accountHome(account), 'uploads'), to: 'uploads' }]),
        times: () => ({ idleMs: idle(), idleUnusedMs: Math.min(minutesMs(3), idle()) }) });
      machines.set(account, m); used.add(account);
    }
    return m;
  };
  const timer = setInterval(() => { for (const m of machines.values()) void m.tick().catch((e) => log(`[account-sandbox] ${String(e?.message || e)}`)); }, TICK_MS);
  timer.unref?.();
  const where = async (account: string): Promise<Where> => {
    let yes: boolean;
    try { yes = (await status(account)).enrolled; } catch (e) { return { kind: 'unknown', why: String((e as Error)?.message || e) }; }
    if (yes) return { kind: 'sandbox', access: new SandboxAccess(machine(account)) };
    // Taken off the list while its sandbox is still there: what is in it is saved first, then the folders of this machine count again.
    const m = machines.get(account);
    if (m && !m.idle && !(await m.close('removed').catch(() => false))) return { kind: 'unknown', why: 'The files of the sandbox are still being saved.' };
    machines.delete(account);
    return { kind: 'local' };
  };
  setAccountSandboxGate({ where, tool: toolFor, extra: SANDBOX_ONLY_TOOLS, skill: stageSkill,
    may: (account) => machines.has(account) || (known.get(account)?.no !== true && hadOne(account)),
    left: (account, access) => { void access.finish().catch((e) => log(`[account-sandbox] ${account}: ${String(e?.message || e)}`)); } });
  return {
    openAhead(account) {
      if (worksLocally(account)) return false;
      machine(account).ensureOpen().catch(() => {}); // the state says how it went
      return true;
    },
    enrolled: async (account) => (await status(account)).enrolled,
    machine,
    async view(account) {
      const s = await status(account);
      if (!s.enrolled) return null;
      const v = machine(account).view();
      // Nothing opened by this engine yet: what the host knows is the better answer.
      return { ...v, revision: v.revision ?? s.latestRevision, savedAt: v.savedAt ?? s.savedAt, budget: v.phase === 'open' && v.budget ? v.budget : s.budget };
    },
    dispose() { clearInterval(timer); setAccountSandboxGate(null); machines.clear(); }, // the sandboxes keep running: the next engine finds them
  };
}
