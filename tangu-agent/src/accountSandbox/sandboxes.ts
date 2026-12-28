/**
 * The sandboxes of all accounts of one engine: who has one, one state machine each, and the clock that drives them.
 * Only assembled when the host offers it (hostFromEnv). An account that is not on the host's list never gets a machine
 * here, and everything else works for it as if this did not exist.
 */
import { join } from 'node:path';
import { accountHome, accountWorkspaceDir } from '../core/accountScope.js';
import { minutesMs, multiAccountLimits } from '../core/multiAccountLimits.js';
import type { AccountSandboxHost, HostStatus } from './host.js';
import { localFiles } from './localFiles.js';
import { AccountMachine, type MachineDeps, type SandboxView } from './machine.js';
import { fileStateStore } from './stateStore.js';

const STATUS_MS = 60_000;
const TICK_MS = 5000;

export interface AccountSandboxes {
  /** Asked of the host at most once a minute. Throws when it cannot be asked: unknown is not "no". */
  enrolled(account: string): Promise<boolean>;
  machine(account: string): AccountMachine;
  /** null = this account has no sandbox. */
  view(account: string): Promise<SandboxView | null>;
  dispose(): void;
}

export function createAccountSandboxes(opts: { host: AccountSandboxHost; log?: (m: string) => void; onLimit?: (account: string) => void; connect?: MachineDeps['connect'] }): AccountSandboxes {
  const log = opts.log ?? ((m: string) => console.log(m));
  const machines = new Map<string, AccountMachine>();
  const known = new Map<string, { at: number; answer: Promise<HostStatus> }>();
  const status = (account: string): Promise<HostStatus> => {
    const last = known.get(account);
    if (last && Date.now() - last.at < STATUS_MS) return last.answer;
    const answer = opts.host.status(account);
    known.set(account, { at: Date.now(), answer });
    answer.catch(() => { if (known.get(account)?.answer === answer) known.delete(account); }); // a failure is not remembered
    if (known.size > 1000) for (const [id, k] of known) if (Date.now() - k.at > STATUS_MS) known.delete(id);
    return answer;
  };
  const machine = (account: string): AccountMachine => {
    let m = machines.get(account);
    if (!m) {
      const idle = (): number => minutesMs(multiAccountLimits().sandboxIdleMinutes);
      m = new AccountMachine({ user: account, host: opts.host, log, connect: opts.connect, onLimit: () => opts.onLimit?.(account),
        store: fileStateStore(join(accountHome(account), 'account-sandbox.json'), log),
        local: localFiles([{ dir: accountWorkspaceDir(account), to: '' }, { dir: join(accountHome(account), 'uploads'), to: 'uploads' }]),
        times: () => ({ idleMs: idle(), idleUnusedMs: Math.min(minutesMs(3), idle()) }) });
      machines.set(account, m);
    }
    return m;
  };
  const timer = setInterval(() => { for (const m of machines.values()) void m.tick().catch((e) => log(`[account-sandbox] ${String(e?.message || e)}`)); }, TICK_MS);
  timer.unref?.();
  return {
    enrolled: async (account) => (await status(account)).enrolled,
    machine,
    async view(account) {
      const s = await status(account);
      if (!s.enrolled) return null;
      const v = machine(account).view();
      // Nothing opened by this engine yet: what the host knows is the better answer.
      return { ...v, revision: v.revision ?? s.latestRevision, savedAt: v.savedAt ?? s.savedAt, budget: v.phase === 'open' && v.budget ? v.budget : s.budget };
    },
    dispose() { clearInterval(timer); machines.clear(); }, // the sandboxes keep running: the next engine finds them
  };
}
