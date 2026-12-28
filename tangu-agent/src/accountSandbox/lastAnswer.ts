/**
 * The last time the host clearly said that an account is not on its list, kept so that such an account can go on with the
 * files of this machine while the host cannot be asked, also after a restart.
 *
 * Only "no" is written down; "yes" removes it. Missing = never answered, or answered "yes". Missing, unreadable and
 * damaged all mean the same: not known. It lies outside the account's folder, so no backup carries an old answer along.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { accountHome, engineRoot } from '../core/accountScope.js';

const fileOf = (account: string): string => join(engineRoot(), 'account-sandbox-unlisted', `${account}.json`);

export function saidNo(account: string): boolean {
  try { const a = JSON.parse(readFileSync(fileOf(account), 'utf8')); return a?.version === 1 && a.account === account && a.enrolled === false; }
  catch { return false; }
}

/** Throws when an old "no" cannot be removed: with it in place the next failure to ask would send the account to the wrong files. */
export function noteAnswer(account: string, enrolled: boolean, log: (m: string) => void): void {
  const file = fileOf(account);
  if (enrolled) return rmSync(file, { force: true });
  if (saidNo(account) || !existsSync(accountHome(account))) return; // nothing is kept for an account that was never opened here
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, account, enrolled: false, at: Date.now() }), { mode: 0o600, flush: true });
    renameSync(tmp, file);
  } catch (e: any) { log(`[account-sandbox] the answer for ${account} could not be written down (${e?.code ?? e})`); }
}
