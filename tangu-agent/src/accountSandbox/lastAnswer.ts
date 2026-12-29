/**
 * Whether the host's last clear answer about an account was that it is not on the list. The answer is on disk, so that such
 * an account can go on with the files of this machine while the host cannot be asked, also after a restart.
 *
 * Only "no" is written down; "yes" removes it. A file that is missing, unreadable or not in this form is no "no". The
 * files lie outside the accounts' folders, so no backup of an account carries an old answer along.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { engineRoot } from '../core/accountScope.js';

const fileOf = (account: string): string => join(engineRoot(), 'account-sandbox-unlisted', `${account}.json`);

export function saidNo(account: string): boolean {
  try { const a = JSON.parse(readFileSync(fileOf(account), 'utf8')); return a?.version === 1 && a.account === account && a.enrolled === false; }
  catch { return false; }
}

/** Throws when an old "no" cannot be removed. A "no" that cannot be written is only logged: the account then counts as never asked about. */
export function noteAnswer(account: string, enrolled: boolean, log: (m: string) => void): void {
  const file = fileOf(account);
  if (enrolled) return rmSync(file, { force: true });
  if (saidNo(account)) return;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, account, enrolled: false }), { mode: 0o600, flush: true });
    renameSync(tmp, file);
  } catch (e: any) { log(`[account-sandbox] the answer for ${account} could not be written down (${e?.code ?? e})`); }
}
